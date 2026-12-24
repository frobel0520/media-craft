//! Lossy GIF recompression: resize, drop frames, reduce colours and store only what changed.
//!
//! The input is played twice. The first pass counts colours and checks whether pixels ever turn
//! transparent again; the second pass writes frames against one shared palette. Playing twice keeps
//! memory at a few canvases instead of the whole decoded animation.

use crate::gif_codec::{CLEAR, GifPlayer, LzwEncoder, Rgba};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GifInfo {
    pub width: usize,
    pub height: usize,
    pub frames: u32,
    /// Hundredths of a second.
    pub duration: u32,
    /// Some frame lets the page behind show through.
    pub transparent: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GifCompressOptions {
    /// Shrinks wider images to this width; 0 keeps the size. Images are never enlarged.
    pub max_width: usize,
    /// Palette size including the transparent entry, 4–256.
    pub colors: usize,
    /// Keeps one frame out of this many; the kept frame stays on screen longer to keep the speed.
    pub frame_step: u32,
    /// How far a pixel may drift from its true colour to repeat a neighbour or the previous frame.
    pub tolerance: u8,
}

pub fn inspect_gif(input: &[u8]) -> Option<GifInfo> {
    let mut player = GifPlayer::new(input)?;
    let mut info = GifInfo { width: player.width, height: player.height, frames: 0, duration: 0, transparent: false };
    while let Some(delay) = player.next_frame() {
        info.frames += 1;
        info.duration = info.duration.saturating_add(delay);
        info.transparent |= player.canvas.iter().any(|pixel| pixel[3] == 0);
    }
    (info.frames > 0).then_some(info)
}

pub fn compress_gif(input: &[u8], options: GifCompressOptions) -> Option<Vec<u8>> {
    let step = options.frame_step.max(1);
    let colors = options.colors.clamp(4, 256);
    let mut player = GifPlayer::new(input)?;
    let mut scaler = Scaler::new(player.width, player.height, options.max_width);
    let (width, height) = (scaler.width, scaler.height);

    // Pass 1: which colours appear, and does anything disappear again?
    let mut counts = ColorCounts::new();
    let mut previous = vec![CLEAR; width * height];
    let mut frames = 0u32;
    let mut kept = 0u32;
    let mut disappears = false;
    let mut has_clear_pixels = false;
    while player.next_frame().is_some() {
        if frames.is_multiple_of(step) {
            let view = scaler.scale(&player.canvas);
            for (now, before) in view.iter().zip(&previous) {
                if now[3] == 0 {
                    has_clear_pixels = true;
                    disappears |= before[3] != 0;
                } else if now != before || kept == 0 {
                    counts.add(*now); // unchanged pixels count once, so the moving part gets its share
                }
            }
            previous.copy_from_slice(view);
            kept += 1;
        }
        frames += 1;
    }
    if frames == 0 {
        return None;
    }

    let animated = kept > 1;
    let needs_clear_entry = animated || has_clear_pixels;
    let palette = build_palette(&counts, colors - usize::from(needs_clear_entry));
    let loops = player.loops;

    let mut out = Vec::with_capacity(input.len() / 2);
    let table_bits = bits_for(palette.len() + usize::from(needs_clear_entry));
    out.extend_from_slice(b"GIF89a");
    out.extend_from_slice(&(width as u16).to_le_bytes());
    out.extend_from_slice(&(height as u16).to_le_bytes());
    out.extend_from_slice(&[0xf0 | (table_bits as u8 - 1), 0, 0]);
    for slot in 0..1usize << table_bits {
        out.extend_from_slice(palette.get(slot).unwrap_or(&[0; 3]));
    }
    if let (true, Some(loops)) = (animated, loops) {
        out.extend_from_slice(b"\x21\xff\x0bNETSCAPE2.0\x03\x01");
        out.extend_from_slice(&loops.to_le_bytes());
        out.push(0);
    }

    // Pass 2: write the frames.
    let mut writer = FrameWriter {
        out,
        width,
        clear: palette.len() as u8,
        has_clear: needs_clear_entry,
        code_size: table_bits.max(2) as u8,
        mapper: ColorMapper::new(palette, options.tolerance),
        encoder: LzwEncoder::new(),
        shown: Vec::new(),
        changed: vec![false; width * height],
        crop: Vec::new(),
        delay_at: 0,
        delay: 0,
    };
    let mut player = GifPlayer::new(input)?;
    let mut index = 0u32;
    while let Some(delay) = player.next_frame() {
        if index.is_multiple_of(step) {
            let view = scaler.scale(&player.canvas);
            if disappears {
                writer.write_whole(view);
            } else {
                writer.write_changes(view);
            }
        }
        writer.delay = writer.delay.saturating_add(delay);
        index += 1;
    }
    writer.store_delay();
    writer.out.push(0x3b);
    Some(writer.out)
}

pub(crate) fn bits_for(entries: usize) -> usize {
    (1..8).find(|bits| 1usize << bits >= entries).unwrap_or(8)
}

/// Shrinks by averaging the covered area. Transparent pixels do not bleed into the average.
struct Scaler {
    source_width: usize,
    width: usize,
    height: usize,
    columns: Vec<Vec<(usize, f32)>>,
    rows: Vec<Vec<(usize, f32)>>,
    pixels: Vec<Rgba>,
}

impl Scaler {
    fn new(source_width: usize, source_height: usize, max_width: usize) -> Self {
        let width = if max_width == 0 { source_width } else { source_width.min(max_width) };
        let height = ((source_height * width + source_width / 2) / source_width).max(1);
        Scaler {
            source_width,
            width,
            height,
            columns: coverage(source_width, width),
            rows: coverage(source_height, height),
            pixels: Vec::new(),
        }
    }

    fn scale<'a>(&'a mut self, source: &'a [Rgba]) -> &'a [Rgba] {
        if self.width == self.source_width {
            return source;
        }
        self.pixels.clear();
        for row in &self.rows {
            for column in &self.columns {
                let mut sum = [0f32; 3];
                let mut opaque = 0f32;
                let mut total = 0f32;
                for &(y, row_weight) in row {
                    let line = &source[y * self.source_width..][..self.source_width];
                    for &(x, column_weight) in column {
                        let weight = row_weight * column_weight;
                        total += weight;
                        let [r, g, b, a] = line[x];
                        if a != 0 {
                            opaque += weight;
                            for (slot, value) in sum.iter_mut().zip([r, g, b]) {
                                *slot += weight * f32::from(value);
                            }
                        }
                    }
                }
                self.pixels.push(if opaque * 2.0 >= total {
                    let [r, g, b] = sum.map(|value| (value / opaque + 0.5) as u8);
                    [r, g, b, 255]
                } else {
                    CLEAR
                });
            }
        }
        &self.pixels
    }
}

/// For every target pixel: the source pixels it covers and how much of each.
fn coverage(source: usize, target: usize) -> Vec<Vec<(usize, f32)>> {
    let ratio = source as f64 / target as f64;
    (0..target)
        .map(|index| {
            let (start, end) = (index as f64 * ratio, (index + 1) as f64 * ratio);
            let last = (end.ceil() as usize).min(source);
            (start.floor() as usize..last)
                .filter_map(|at| {
                    let weight = end.min((at + 1) as f64) - start.max(at as f64);
                    (weight > 1e-6).then_some((at, weight as f32))
                })
                .collect()
        })
        .collect()
}

const COUNT_SLOTS: usize = 1 << 17;
const MAX_COUNTED: usize = 1 << 16;

fn pack([r, g, b, _]: Rgba) -> u32 {
    u32::from_be_bytes([0, r, g, b])
}

fn hash(color: u32, bits: u32) -> usize {
    (color.wrapping_mul(0x9e37_79b1) >> (32 - bits)) as usize
}

/// Counts exact colours. When there are too many, it merges neighbours by dropping low bits.
pub(crate) struct ColorCounts {
    /// Colour plus one, so zero marks an empty slot.
    keys: Vec<u32>,
    counts: Vec<u32>,
    used: usize,
    dropped_bits: u32,
}

impl ColorCounts {
    pub(crate) fn new() -> Self {
        ColorCounts { keys: vec![0; COUNT_SLOTS], counts: vec![0; COUNT_SLOTS], used: 0, dropped_bits: 0 }
    }

    /// How many different colours were added; an estimate once neighbours had to be merged.
    pub(crate) fn len(&self) -> usize {
        self.used
    }

    pub(crate) fn add(&mut self, color: Rgba) {
        self.insert(pack(color), 1);
        while self.used > MAX_COUNTED {
            // 5 bits per channel give at most 32,768 colours, so this ends after three rounds.
            let entries = self.entries();
            self.keys.fill(0);
            self.used = 0;
            self.dropped_bits += 1;
            for (color, count) in entries {
                self.insert(color, count);
            }
        }
    }

    fn insert(&mut self, color: u32, count: u32) {
        let color = match self.dropped_bits {
            0 => color,
            bits => {
                let low = (1u32 << bits) - 1;
                (color & !(low * 0x01_0101)) | ((1 << (bits - 1)) * 0x01_0101) // middle of the merged range
            }
        };
        let mut slot = hash(color, 17);
        while self.keys[slot] != 0 && self.keys[slot] != color + 1 {
            slot = (slot + 1) % COUNT_SLOTS;
        }
        if self.keys[slot] == 0 {
            self.keys[slot] = color + 1;
            self.counts[slot] = 0;
            self.used += 1;
        }
        self.counts[slot] = self.counts[slot].saturating_add(count);
    }

    fn entries(&self) -> Vec<(u32, u32)> {
        self.keys.iter().zip(&self.counts).filter(|(key, _)| **key != 0).map(|(key, count)| (key - 1, *count)).collect()
    }
}

struct ColorPoint {
    value: [f32; 3],
    weight: f32,
}

struct ColorBox {
    start: usize,
    end: usize,
    mean: [f32; 3],
    /// Weighted squared error along each axis.
    error: [f32; 3],
}

impl ColorBox {
    fn new(points: &[ColorPoint], start: usize, end: usize) -> Self {
        let mut weight = 0f64;
        let mut sum = [0f64; 3];
        let mut squares = [0f64; 3];
        for point in &points[start..end] {
            weight += f64::from(point.weight);
            for axis in 0..3 {
                let value = f64::from(point.value[axis]);
                sum[axis] += value * f64::from(point.weight);
                squares[axis] += value * value * f64::from(point.weight);
            }
        }
        let mean = sum.map(|value| value / weight);
        let error = core::array::from_fn(|axis| (squares[axis] - mean[axis] * sum[axis]).max(0.0) as f32);
        ColorBox { start, end, mean: mean.map(|value| value as f32), error }
    }

    fn total_error(&self) -> f32 {
        self.error.iter().sum()
    }
}

/// Splits the box with the largest error at its mean until the palette is full, then lets every
/// colour settle at the centre of the pixels that use it.
pub(crate) fn build_palette(counts: &ColorCounts, size: usize) -> Vec<[u8; 3]> {
    let entries = counts.entries();
    let unpack = |color: u32| {
        let [_, r, g, b] = color.to_be_bytes();
        [r, g, b]
    };
    if entries.len() <= size {
        return entries.iter().map(|&(color, _)| unpack(color)).collect();
    }
    let mut points: Vec<ColorPoint> =
        entries.iter().map(|&(color, count)| ColorPoint { value: unpack(color).map(f32::from), weight: count as f32 }).collect();
    let mut boxes = vec![ColorBox::new(&points, 0, points.len())];
    while boxes.len() < size {
        let candidates = boxes.iter().enumerate().filter(|(_, b)| b.end - b.start > 1);
        let Some((at, _)) = candidates.max_by(|a, b| a.1.total_error().total_cmp(&b.1.total_error())) else { break };
        let target = &boxes[at];
        let axis = (0..3).max_by(|a, b| target.error[*a].total_cmp(&target.error[*b])).unwrap_or(0);
        let (start, end) = (target.start, target.end);
        points[start..end].sort_unstable_by(|a, b| a.value[axis].total_cmp(&b.value[axis]));
        let below_mean = points[start..end].partition_point(|point| point.value[axis] <= target.mean[axis]);
        let middle = start + below_mean.clamp(1, end - start - 1);
        boxes[at] = ColorBox::new(&points, start, middle);
        boxes.push(ColorBox::new(&points, middle, end));
    }

    let mut centers: Vec<[f32; 3]> = boxes.iter().map(|b| b.mean).collect();
    for _ in 0..2 {
        let mut sums = vec![([0f32; 3], 0f32); centers.len()];
        for point in &points {
            let nearest = nearest_center(&centers, point.value);
            for (slot, value) in sums[nearest].0.iter_mut().zip(point.value) {
                *slot += value * point.weight;
            }
            sums[nearest].1 += point.weight;
        }
        for (center, (sum, weight)) in centers.iter_mut().zip(sums) {
            if weight > 0.0 {
                *center = sum.map(|value| value / weight);
            }
        }
    }
    centers.iter().map(|center| center.map(|value| (value + 0.5) as u8)).collect()
}

fn nearest_center(centers: &[[f32; 3]], value: [f32; 3]) -> usize {
    let mut best = (0, f32::MAX);
    for (index, center) in centers.iter().enumerate() {
        let (r, g, b) = (center[0] - value[0], center[1] - value[1], center[2] - value[2]);
        let distance = 2.0 * r * r + 4.0 * g * g + 3.0 * b * b;
        if distance < best.1 {
            best = (index, distance);
        }
    }
    best.0
}

/// Squared distance with rough weights for how sensitive the eye is to each channel.
fn distance(a: [u8; 3], b: Rgba) -> i32 {
    let [r, g, b] = [0, 1, 2].map(|axis| i32::from(a[axis]) - i32::from(b[axis]));
    2 * r * r + 4 * g * g + 3 * b * b
}

const CACHE_BITS: u32 = 16;

pub(crate) struct ColorMapper {
    pub(crate) palette: Vec<[u8; 3]>,
    /// Largest accepted `distance`; negative when every pixel must use its closest colour.
    limit: i32,
    cache: Vec<(u32, u8)>,
    /// The palette sorted by green, with the original index.
    by_green: Vec<([u8; 3], u8)>,
}

impl ColorMapper {
    pub(crate) fn new(palette: Vec<[u8; 3]>, tolerance: u8) -> Self {
        let limit = if tolerance == 0 { -1 } else { 9 * i32::from(tolerance).pow(2) };
        let mut by_green: Vec<_> = palette.iter().enumerate().map(|(index, entry)| (*entry, index as u8)).collect();
        by_green.sort_by_key(|(entry, _)| entry[1]);
        ColorMapper { palette, limit, cache: vec![(u32::MAX, 0); 1 << CACHE_BITS], by_green }
    }

    pub(crate) fn nearest(&mut self, color: Rgba) -> u8 {
        let key = pack(color);
        let slot = hash(key, CACHE_BITS);
        if self.cache[slot].0 != key {
            self.cache[slot] = (key, self.search(color));
        }
        self.cache[slot].1
    }

    /// Walks away from the wanted green in both directions. Green alone soon differs by more than the best
    /// colour so far, which leaves most of the palette unread. The lowest index wins a tie.
    fn search(&self, color: Rgba) -> u8 {
        let (mut best, mut best_distance) = (0, i32::MAX);
        let mut check = |(entry, index): &([u8; 3], u8)| {
            let far = 4 * (i32::from(entry[1]) - i32::from(color[1])).pow(2) > best_distance;
            let found = distance(*entry, color);
            if found < best_distance || (found == best_distance && *index < best) {
                (best, best_distance) = (*index, found);
            }
            !far
        };
        let (below, above) = self.by_green.split_at(self.by_green.partition_point(|(entry, _)| entry[1] < color[1]));
        let (mut below, mut above) = (below.iter().rev(), above.iter());
        let (mut down, mut up) = (true, true);
        while down || up {
            down = down && below.next().is_some_and(&mut check);
            up = up && above.next().is_some_and(&mut check);
        }
        best
    }

    fn close_enough(&self, index: u8, color: Rgba) -> bool {
        self.palette.get(usize::from(index)).is_some_and(|entry| distance(*entry, color) <= self.limit)
    }
}

#[derive(Clone, Copy)]
struct Area {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

struct FrameWriter {
    out: Vec<u8>,
    width: usize,
    /// Palette index of the transparent entry; it follows the last colour.
    clear: u8,
    has_clear: bool,
    code_size: u8,
    mapper: ColorMapper,
    encoder: LzwEncoder,
    /// Palette index currently on screen for every pixel.
    shown: Vec<u8>,
    changed: Vec<bool>,
    crop: Vec<u8>,
    /// Where the last frame stores its delay; frames that change nothing only extend it.
    delay_at: usize,
    delay: u32,
}

impl FrameWriter {
    /// Stores the pixels that differ from the screen and leaves the rest of the previous frame visible.
    fn write_changes(&mut self, view: &[Rgba]) {
        let first = self.shown.is_empty();
        if first {
            self.shown.resize(view.len(), self.clear);
        }
        self.update_shown(view, first);
        let Some(area) = self.bounds(|writer, at| writer.changed[at]) else {
            if !first {
                return;
            }
            // An empty first frame still has to exist to hold its delay.
            let pixel = Area { left: 0, top: 0, right: 1, bottom: 1 };
            self.write_frame(pixel, 1, |writer, at| writer.shown[at]);
            return;
        };

        let start = self.out.len();
        self.write_frame(area, 1, |writer, at| writer.shown[at]);
        if first || !self.has_clear {
            return;
        }
        // Hiding unchanged pixels usually compresses better, but not always; keep the smaller version.
        let delay_at = self.delay_at;
        let repeated = self.out.split_off(start);
        self.write_frame(area, 1, |writer, at| if writer.changed[at] { writer.shown[at] } else { writer.clear });
        if repeated.len() < self.out.len() - start {
            self.out.truncate(start);
            self.out.extend_from_slice(&repeated);
            self.delay_at = delay_at;
        }
    }

    /// Stores the complete picture and clears it afterwards, for animations where parts disappear.
    fn write_whole(&mut self, view: &[Rgba]) {
        self.shown.clear();
        self.shown.resize(view.len(), self.clear);
        self.update_shown(view, false);
        let area = self.bounds(|writer, at| writer.changed[at]).unwrap_or(Area { left: 0, top: 0, right: 1, bottom: 1 });
        self.write_frame(area, 2, |writer, at| writer.shown[at]);
    }

    /// Picks an index for every pixel and marks the ones that must be drawn.
    fn update_shown(&mut self, view: &[Rgba], draw_all: bool) {
        for (row, line) in view.chunks(self.width).enumerate() {
            let mut left = self.clear;
            for (x, &color) in line.iter().enumerate() {
                let at = row * self.width + x;
                let before = self.shown[at];
                if color[3] == 0 {
                    self.changed[at] = false;
                    left = before;
                    continue;
                }
                let nearest = self.mapper.nearest(color);
                let index = if before != self.clear && (nearest == before || self.mapper.close_enough(before, color)) {
                    before
                } else if left != self.clear && self.mapper.close_enough(left, color) {
                    left
                } else {
                    nearest
                };
                self.changed[at] = draw_all || index != before;
                self.shown[at] = index;
                left = index;
            }
        }
    }

    fn bounds(&self, included: impl Fn(&Self, usize) -> bool) -> Option<Area> {
        let mut area: Option<Area> = None;
        for at in (0..self.changed.len()).filter(|at| included(self, *at)) {
            let (x, y) = (at % self.width, at / self.width);
            let area = area.get_or_insert(Area { left: x, top: y, right: x + 1, bottom: y + 1 });
            area.left = area.left.min(x);
            area.right = area.right.max(x + 1);
            area.bottom = y + 1;
        }
        area
    }

    fn write_frame(&mut self, area: Area, disposal: u8, index_at: impl Fn(&Self, usize) -> u8) {
        self.store_delay();
        self.crop.clear();
        let mut crop = core::mem::take(&mut self.crop);
        for y in area.top..area.bottom {
            crop.extend((area.left..area.right).map(|x| index_at(self, y * self.width + x)));
        }
        self.out.extend_from_slice(&[0x21, 0xf9, 4, disposal << 2 | u8::from(self.has_clear)]);
        self.delay_at = self.out.len();
        self.out.extend_from_slice(&[0, 0, if self.has_clear { self.clear } else { 0 }, 0, 0x2c]);
        for value in [area.left, area.top, area.right - area.left, area.bottom - area.top] {
            self.out.extend_from_slice(&(value as u16).to_le_bytes());
        }
        self.out.push(0);
        self.encoder.encode(&crop, self.code_size, &mut self.out);
        self.crop = crop;
    }

    /// Writes the time collected so far into the latest frame. Longer than 655 s does not fit the format.
    fn store_delay(&mut self) {
        if self.delay_at > 0 && self.delay > 0 {
            let delay = self.delay.min(u32::from(u16::MAX)) as u16;
            self.out[self.delay_at..self.delay_at + 2].copy_from_slice(&delay.to_le_bytes());
            self.delay = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Palette indices and the delay of one frame.
    type SourceFrame = (Vec<u8>, u16);

    const KEEP: GifCompressOptions = GifCompressOptions { max_width: 0, colors: 256, frame_step: 1, tolerance: 0 };

    /// Builds a GIF from RGBA frames without using the code under test for anything but LZW.
    fn source(width: usize, height: usize, palette: &[[u8; 3]], frames: &[SourceFrame], disposal: u8) -> Vec<u8> {
        let mut out = b"GIF89a".to_vec();
        for value in [width as u16, height as u16] {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out.extend_from_slice(&[0xf7, 0, 0]);
        for index in 0..256 {
            out.extend_from_slice(palette.get(index).unwrap_or(&[0; 3]));
        }
        out.extend_from_slice(b"\x21\xff\x0bNETSCAPE2.0\x03\x01\x07\x00\x00");
        for (indices, delay) in frames {
            out.extend_from_slice(&[0x21, 0xf9, 4, disposal << 2 | 1]);
            out.extend_from_slice(&delay.to_le_bytes());
            out.extend_from_slice(&[255, 0, 0x2c, 0, 0, 0, 0]);
            for value in [width as u16, height as u16] {
                out.extend_from_slice(&value.to_le_bytes());
            }
            out.push(0);
            LzwEncoder::new().encode(indices, 8, &mut out);
        }
        out.push(0x3b);
        out
    }

    fn play(input: &[u8]) -> Vec<(Vec<Rgba>, u32)> {
        let mut player = GifPlayer::new(input).expect("valid GIF");
        let mut frames = Vec::new();
        while let Some(delay) = player.next_frame() {
            frames.push((player.canvas.clone(), delay));
        }
        frames
    }

    /// A square moves over a gradient.
    fn moving_square(frame_count: usize) -> (Vec<[u8; 3]>, Vec<SourceFrame>) {
        let palette: Vec<[u8; 3]> = (0..200).map(|i| [i as u8, (i * 3 % 251) as u8, 255 - i as u8]).collect();
        let frames = (0..frame_count)
            .map(|frame| {
                let pixels = (0..64 * 48)
                    .map(|at| {
                        let (x, y) = (at % 64, at / 64);
                        if (frame..frame + 10).contains(&x) && (5..15).contains(&y) { 199 } else { (x + y) as u8 }
                    })
                    .collect();
                (pixels, 4)
            })
            .collect();
        (palette, frames)
    }

    #[test]
    fn keeps_every_pixel_when_nothing_has_to_be_lost() {
        let (palette, frames) = moving_square(20);
        let input = source(64, 48, &palette, &frames, 1);
        let output = compress_gif(&input, KEEP).unwrap();
        assert_eq!(play(&output), play(&input));
        assert!(output.len() * 4 < input.len(), "{} -> {}", input.len(), output.len());
        assert_eq!(GifPlayer::new(&output).map(|mut p| (p.next_frame(), p.loops).1), Some(Some(7)));
    }

    #[test]
    fn keeps_animations_whose_parts_disappear() {
        let palette = [[250, 10, 10], [10, 250, 10]];
        let frames: Vec<SourceFrame> =
            (0..6).map(|frame| ((0..36).map(|at| if at / 6 == frame { (at % 2) as u8 } else { 255 }).collect(), 9)).collect();
        let input = source(6, 6, &palette, &frames, 2);
        assert_eq!(play(&compress_gif(&input, KEEP).unwrap()), play(&input));
    }

    #[test]
    fn dropped_and_repeated_frames_keep_the_total_time() {
        let (palette, mut frames) = moving_square(9);
        frames[8] = frames[6].clone();
        frames[3].1 = 50;
        let input = source(64, 48, &palette, &frames, 1);
        let output = compress_gif(&input, GifCompressOptions { frame_step: 2, ..KEEP }).unwrap();
        let (before, after) = (inspect_gif(&input).unwrap(), inspect_gif(&output).unwrap());
        assert_eq!(before.duration, 8 * 4 + 50);
        assert_eq!(after.duration, before.duration);
        assert_eq!(after.frames, 4, "frames 0, 2, 4 and 6; frame 8 repeats frame 6");
        assert_eq!(play(&output)[1], (play(&input)[2].0.clone(), 54));
    }

    #[test]
    fn fewer_colors_stay_close_and_use_a_smaller_table() {
        let (palette, frames) = moving_square(4);
        let input = source(64, 48, &palette, &frames, 1);
        let output = compress_gif(&input, GifCompressOptions { colors: 32, ..KEEP }).unwrap();
        assert_eq!(output[10] & 7, 4, "32 entries");
        let (before, after) = (play(&input), play(&output));
        let mut total = 0f64;
        for ((a, _), (b, _)) in before.iter().zip(&after) {
            total += a.iter().zip(b).map(|(a, b)| f64::from(distance([a[0], a[1], a[2]], *b))).sum::<f64>();
        }
        let mean = total / (before.len() * 64 * 48) as f64 / 9.0;
        assert!(mean.sqrt() < 14.0, "average error {}", mean.sqrt());
    }

    #[test]
    fn color_search_matches_checking_the_whole_palette() {
        let mut seed = 7u32;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            [(seed >> 24) as u8, (seed >> 16) as u8, (seed >> 11) as u8]
        };
        for size in [1, 2, 17, 256] {
            // Few distinct values give many ties.
            let palette: Vec<[u8; 3]> = (0..size).map(|at| if at % 2 == 0 { next() } else { next().map(|value| value & 0xc0) }).collect();
            let mut mapper = ColorMapper::new(palette.clone(), 0);
            for _ in 0..4000 {
                let [r, g, b] = next();
                let color = [r, g, b, 255];
                let expected = palette.iter().enumerate().min_by_key(|(_, entry)| distance(**entry, color)).unwrap().0;
                assert_eq!(usize::from(mapper.nearest(color)), expected);
            }
        }
    }

    #[test]
    fn tolerance_bounds_the_error_of_every_pixel() {
        let palette: Vec<[u8; 3]> = (0..=254).map(|i| [i; 3]).collect();
        let mut state = 7u32;
        let frames: Vec<SourceFrame> = (0..8)
            .map(|frame| {
                let pixels = (0..64 * 48).map(|at| {
                    state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                    ((at % 64) * 3 + frame + (state >> 16) as usize % 6) as u8
                });
                (pixels.collect(), 4)
            })
            .collect();
        let input = source(64, 48, &palette, &frames, 1);
        let exact = compress_gif(&input, KEEP).unwrap();
        let lossy = compress_gif(&input, GifCompressOptions { tolerance: 8, ..KEEP }).unwrap();
        assert!(lossy.len() * 2 < exact.len(), "{} -> {}", exact.len(), lossy.len());
        for ((a, _), (b, _)) in play(&input).iter().zip(&play(&lossy)) {
            assert!(a.iter().zip(b).all(|(a, b)| a[0].abs_diff(b[0]) <= 8));
        }
    }

    #[test]
    fn scales_down_with_the_aspect_ratio_and_never_up() {
        let palette = [[0, 0, 0], [200, 100, 50]];
        let checker = (0..80 * 40).map(|at| ((at % 80 + at / 80) % 2) as u8).collect();
        let input = source(80, 40, &palette, &[(checker, 4)], 1);
        let info = |width| inspect_gif(&compress_gif(&input, GifCompressOptions { max_width: width, ..KEEP }).unwrap()).unwrap();
        assert_eq!((info(20).width, info(20).height), (20, 10));
        assert_eq!((info(500).width, info(500).height), (80, 40));
        assert_eq!((info(1).width, info(1).height), (1, 1));
        let half = play(&compress_gif(&input, GifCompressOptions { max_width: 40, ..KEEP }).unwrap());
        assert!(half[0].0.iter().all(|p| *p == [100, 50, 25, 255]), "a checkerboard averages to its mean");
    }

    #[test]
    fn many_colors_fall_back_to_coarser_counting() {
        let mut counts = ColorCounts::new();
        for color in (0..1u32 << 24).step_by(97) {
            let [_, r, g, b] = color.to_be_bytes();
            counts.add([r, g, b, 255]);
        }
        assert!(counts.used <= MAX_COUNTED && counts.dropped_bits > 0);
        assert_eq!(build_palette(&counts, 255).len(), 255);
    }

    #[test]
    fn truncated_files_keep_the_frames_that_arrived() {
        let (palette, frames) = moving_square(3);
        let input = source(64, 48, &palette, &frames, 1);
        for end in (0..input.len()).step_by(7) {
            if let Some(output) = compress_gif(&input[..end], KEEP) {
                assert!(inspect_gif(&output).is_some());
            }
        }
        assert!(compress_gif(&input[..input.len() - 1], KEEP).is_some());
        assert!(compress_gif(b"GIF89a", KEEP).is_none());
    }
}
