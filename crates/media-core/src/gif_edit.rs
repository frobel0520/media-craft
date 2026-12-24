//! Edits a GIF without lowering its quality: crop, turn, trim, change the speed, play backwards or back and
//! forth, and cover parts of it with a picture or a mosaic.
//!
//! `GifFrames` hands out the edited frames one by one. The same frames become a new GIF here,
//! or a video in the browser. Playing backwards decodes short runs from saved places, so only
//! about twice the square root of the frame count stays in memory.

use std::ops::Range;
use std::rc::Rc;

use crate::gif_codec::{CLEAR, GifPlayer, LzwEncoder, Rgba};
use crate::gif_compress::{ColorCounts, ColorMapper, bits_for, build_palette};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GifOrder {
    Forward,
    Backward,
    /// Forward, then backwards to the start; the first and last frames are not doubled.
    BackAndForth,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GifArea {
    pub left: usize,
    pub top: usize,
    pub width: usize,
    pub height: usize,
}

/// Which way up the picture goes: mirrored first, then turned to the right.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GifTurn {
    pub mirror_x: bool,
    pub mirror_y: bool,
    pub quarter_turns: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GifCover {
    /// One RGBA pixel for every pixel of the area.
    Picture(Vec<Rgba>),
    /// The average colour of each cell.
    Mosaic { columns: usize, rows: usize },
}

/// Something drawn over the frames. Layers are drawn in order, so the last one is on top.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GifLayer {
    /// Position inside the picture that is left after cropping and turning.
    pub area: GifArea,
    /// The source frames that show it, from `first` up to but not including `end`.
    pub first: usize,
    pub end: usize,
    pub cover: GifCover,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GifEditOptions {
    /// The part to keep, as it is in the source; `None` keeps the whole picture.
    pub area: Option<GifArea>,
    pub turn: GifTurn,
    /// The source frames to keep; `None` keeps all of them.
    pub frames: Option<Range<usize>>,
    pub order: GifOrder,
    /// 100 keeps the speed, 200 plays twice as fast.
    pub speed_percent: u32,
    pub layers: Rc<[GifLayer]>,
}

/// Browsers show anything shorter than this for 0.1 s instead.
const SHORTEST_DELAY: u64 = 2;

pub struct GifFrames<'a> {
    pub width: usize,
    pub height: usize,
    /// Repeat setting of the source, see `GifPlayer::loops`.
    pub loops: Option<u16>,
    source_width: usize,
    area: GifArea,
    turn: GifTurn,
    /// Which source frame to show and for how long, in hundredths of a second.
    plan: Vec<(usize, u32)>,
    next: usize,
    player: GifPlayer<'a>,
    /// Source frame that `player` decodes next.
    position: usize,
    /// Players that stopped right before every `run`-th frame; empty when only playing forward.
    places: Vec<GifPlayer<'a>>,
    run: usize,
    /// Decoded frames of one run, starting at source frame `kept_from`.
    kept: Vec<Vec<Rgba>>,
    kept_from: usize,
    layers: Rc<[GifLayer]>,
    pixels: Vec<Rgba>,
}

impl<'a> GifFrames<'a> {
    pub fn new(input: &'a [u8], options: GifEditOptions) -> Option<Self> {
        let start = GifPlayer::new(input)?;
        let area = options.area.unwrap_or(GifArea { left: 0, top: 0, width: start.width, height: start.height });
        let fits = |from: usize, size: usize, whole: usize| size > 0 && from.checked_add(size).is_some_and(|end| end <= whole);
        if !fits(area.left, area.width, start.width) || !fits(area.top, area.height, start.height) || options.speed_percent == 0 {
            return None;
        }
        let (width, height) = options.turn.size(area);
        if !options.layers.iter().all(|layer| layer.fits(width, height)) {
            return None;
        }
        let mut delays = Vec::new();
        let mut player = start.clone();
        while let Some(delay) = player.next_frame() {
            delays.push(delay);
        }
        let frames = options.frames.unwrap_or(0..delays.len());
        if frames.is_empty() || frames.end > delays.len() {
            return None;
        }
        let loops = player.loops;
        let run = delays.len().isqrt().max(1);
        let mut places = Vec::new();
        if options.order != GifOrder::Forward {
            let mut player = start.clone();
            for index in 0..delays.len() {
                if index.is_multiple_of(run) {
                    places.push(player.clone());
                }
                player.next_frame()?;
            }
        }
        Some(GifFrames {
            width,
            height,
            loops,
            source_width: start.width,
            area,
            turn: options.turn,
            plan: plan(&delays, frames, options.order, options.speed_percent),
            next: 0,
            player: start,
            position: 0,
            places,
            run,
            kept: Vec::new(),
            kept_from: usize::MAX,
            layers: options.layers,
            pixels: Vec::new(),
        })
    }

    /// Number of frames after editing.
    pub fn count(&self) -> usize {
        self.plan.len()
    }

    /// The next edited frame and how long it stays, in hundredths of a second.
    pub fn next_frame(&mut self) -> Option<(&[Rgba], u32)> {
        let &(index, delay) = self.plan.get(self.next)?;
        // Backwards: this frame comes before the one just shown, or it is the very first step from the end.
        let backwards = if self.next == 0 { index > 0 && !self.places.is_empty() } else { index < self.plan[self.next - 1].0 };
        self.next += 1;
        if backwards {
            self.go_back(index)?;
        } else {
            while self.position <= index {
                self.player.next_frame()?;
                self.position += 1;
            }
            self.pixels.clear();
            cut_out(&self.player.canvas, self.source_width, self.area, self.turn, &mut self.pixels);
        }
        for layer in self.layers.iter().filter(|layer| (layer.first..layer.end).contains(&index)) {
            layer.draw(&mut self.pixels, self.width);
        }
        Some((&self.pixels, delay))
    }

    fn go_back(&mut self, index: usize) -> Option<()> {
        let from = index - index % self.run;
        if self.kept_from != from {
            let mut player = self.places.get(from / self.run)?.clone();
            self.kept.clear();
            // Frames after `index` were already shown.
            for _ in from..=index {
                player.next_frame()?;
                let mut pixels = Vec::with_capacity(self.width * self.height);
                cut_out(&player.canvas, self.source_width, self.area, self.turn, &mut pixels);
                self.kept.push(pixels);
            }
            self.kept_from = from;
        }
        self.pixels.clone_from(self.kept.get(index - from)?);
        Some(())
    }
}

impl GifLayer {
    fn fits(&self, width: usize, height: usize) -> bool {
        let GifArea { left, top, width: across, height: down } = self.area;
        let inside = |from: usize, size: usize, whole: usize| size > 0 && from.checked_add(size).is_some_and(|end| end <= whole);
        inside(left, across, width)
            && inside(top, down, height)
            && match &self.cover {
                GifCover::Picture(pixels) => pixels.len() == across * down,
                GifCover::Mosaic { columns, rows } => (1..=across).contains(columns) && (1..=down).contains(rows),
            }
    }

    fn draw(&self, frame: &mut [Rgba], width: usize) {
        let GifArea { left, top, width: across, height: down } = self.area;
        match &self.cover {
            GifCover::Picture(pixels) => {
                for (line, over) in frame.chunks_mut(width).skip(top).zip(pixels.chunks(across)) {
                    line[left..left + across].iter_mut().zip(over).for_each(|(under, over)| blend(under, *over));
                }
            }
            GifCover::Mosaic { columns, rows } => {
                for row in 0..*rows {
                    for column in 0..*columns {
                        let lines = top + row * down / rows..top + (row + 1) * down / rows;
                        let cells = left + column * across / columns..left + (column + 1) * across / columns;
                        average(frame, width, lines, cells);
                    }
                }
            }
        }
    }
}

/// A GIF pixel is either solid or see-through, so a see-through pixel only takes a colour that covers most of it.
fn blend(under: &mut Rgba, over: Rgba) {
    let alpha = u32::from(over[3]);
    if under[3] == 0 {
        if alpha >= 128 {
            *under = [over[0], over[1], over[2], 255];
        }
        return;
    }
    for channel in 0..3 {
        under[channel] = ((u32::from(over[channel]) * alpha + u32::from(under[channel]) * (255 - alpha) + 127) / 255) as u8;
    }
}

/// Gives a cell its average colour. See-through pixels have no colour, so they do not count.
fn average(frame: &mut [Rgba], width: usize, lines: Range<usize>, cells: Range<usize>) {
    let mut sum = [0u64; 3];
    let mut solid = 0u64;
    for y in lines.clone() {
        for pixel in frame[y * width..][cells.clone()].iter().filter(|pixel| pixel[3] != 0) {
            (0..3).for_each(|channel| sum[channel] += u64::from(pixel[channel]));
            solid += 1;
        }
    }
    let mostly_clear = solid * 2 < (lines.len() * cells.len()) as u64;
    let color = if mostly_clear { CLEAR } else {
        let [r, g, b] = sum.map(|total| ((total + solid / 2) / solid.max(1)) as u8);
        [r, g, b, 255]
    };
    for y in lines {
        frame[y * width..][cells.clone()].fill(color);
    }
}

impl GifTurn {
    /// Width and height of an area after turning it.
    fn size(self, area: GifArea) -> (usize, usize) {
        if self.quarter_turns.is_multiple_of(2) { (area.width, area.height) } else { (area.height, area.width) }
    }

    /// Where a pixel of the turned picture comes from, as column and row inside the area.
    fn source(self, area: GifArea, x: usize, y: usize) -> (usize, usize) {
        let (right, bottom) = (area.width - 1, area.height - 1);
        let (x, y) = match self.quarter_turns % 4 {
            0 => (x, y),
            1 => (y, bottom - x),
            2 => (right - x, bottom - y),
            _ => (right - y, x),
        };
        (if self.mirror_x { right - x } else { x }, if self.mirror_y { bottom - y } else { y })
    }
}

fn cut_out(canvas: &[Rgba], canvas_width: usize, area: GifArea, turn: GifTurn, out: &mut Vec<Rgba>) {
    if turn == GifTurn::default() {
        for line in canvas.chunks(canvas_width).skip(area.top).take(area.height) {
            out.extend_from_slice(&line[area.left..area.left + area.width]);
        }
        return;
    }
    let (width, height) = turn.size(area);
    for y in 0..height {
        out.extend((0..width).map(|x| {
            let (column, row) = turn.source(area, x, y);
            canvas[(area.top + row) * canvas_width + area.left + column]
        }));
    }
}

/// Every frame ends at its exact scaled time, so rounding never adds up. Frames that would be too
/// short are left out, and the next one appears in their place.
fn plan(delays: &[u32], forward: Range<usize>, order: GifOrder, speed_percent: u32) -> Vec<(usize, u32)> {
    let (first, last) = (forward.start, forward.end - 1);
    let order: Vec<usize> = match order {
        GifOrder::Forward => forward.collect(),
        GifOrder::Backward => forward.rev().collect(),
        GifOrder::BackAndForth => forward.chain((first + 1..last.max(first + 1)).rev()).collect(),
    };
    let speed = u64::from(speed_percent);
    let mut plan: Vec<(usize, u32)> = Vec::with_capacity(order.len());
    let (mut elapsed, mut shown) = (0u64, 0u64);
    for &index in &order {
        elapsed += u64::from(delays[index]) * 100;
        let end = (elapsed + speed / 2) / speed;
        if end - shown >= SHORTEST_DELAY {
            plan.push((index, (end - shown).min(u64::from(u32::MAX)) as u32));
            shown = end;
        }
    }
    match plan.last_mut() {
        Some(last) => last.1 = last.1.saturating_add((((elapsed + speed / 2) / speed) - shown) as u32),
        None => plan.push((order[0], SHORTEST_DELAY as u32)),
    }
    plan
}

/// Writes the edited frames as a GIF. Colours stay exact unless one frame changes more than 255 of them.
pub fn edit_gif(input: &[u8], options: GifEditOptions) -> Option<Vec<u8>> {
    let mut frames = GifFrames::new(input, options.clone())?;
    let (width, height) = (frames.width, frames.height);

    // Pass 1: does one palette cover everything, and does anything disappear again?
    let mut counts = ColorCounts::new();
    let mut previous = vec![CLEAR; width * height];
    let mut disappears = false;
    while let Some((view, _)) = frames.next_frame() {
        for (now, before) in view.iter().zip(&previous) {
            if now[3] == 0 {
                disappears |= before[3] != 0;
            } else if now != before {
                counts.add(*now);
            }
        }
        previous.copy_from_slice(view);
    }
    let shared = build_palette(&counts, 256);
    let shared = (shared.len() < 256).then_some(shared);

    let mut out = Vec::with_capacity(input.len());
    out.extend_from_slice(b"GIF89a");
    out.extend_from_slice(&(width as u16).to_le_bytes());
    out.extend_from_slice(&(height as u16).to_le_bytes());
    match &shared {
        Some(palette) => {
            let bits = bits_for(palette.len() + 1);
            out.extend_from_slice(&[0xf0 | (bits as u8 - 1), 0, 0]);
            write_table(&mut out, palette, bits);
        }
        None => out.extend_from_slice(&[0x70, 0, 0]),
    }
    if let Some(loops) = frames.loops {
        out.extend_from_slice(b"\x21\xff\x0bNETSCAPE2.0\x03\x01");
        out.extend_from_slice(&loops.to_le_bytes());
        out.push(0);
    }

    // Pass 2: write only what changed, or whole pictures when parts disappear.
    let mut shared = shared.map(|palette| ColorMapper::new(palette, 0));
    let mut encoder = LzwEncoder::new();
    let mut indices = Vec::new();
    let mut frames = GifFrames::new(input, options)?;
    previous.fill(CLEAR);
    while let Some((view, delay)) = frames.next_frame() {
        let drawn = |at: usize| view[at][3] != 0 && (disappears || view[at] != previous[at]);
        // A frame that changes nothing still has to exist to hold its delay.
        let area = bounds(width, height, drawn).unwrap_or(GifArea { left: 0, top: 0, width: 1, height: 1 });
        let inside = || (area.top..area.top + area.height).flat_map(|y| (area.left..area.left + area.width).map(move |x| y * width + x));
        let mut own = None;
        if shared.is_none() {
            let mut counts = ColorCounts::new();
            inside().filter(|at| drawn(*at)).for_each(|at| counts.add(view[at]));
            own = Some(ColorMapper::new(build_palette(&counts, 255), 0));
        }
        let local = own.is_some();
        let mapper = own.as_mut().or(shared.as_mut())?;
        let clear = mapper.palette.len() as u8;
        let bits = bits_for(mapper.palette.len() + 1);
        indices.clear();
        indices.extend(inside().map(|at| if drawn(at) { mapper.nearest(view[at]) } else { clear }));

        let disposal = if disappears { 2u8 } else { 1 };
        out.extend_from_slice(&[0x21, 0xf9, 4, disposal << 2 | 1]);
        out.extend_from_slice(&(delay.min(u32::from(u16::MAX)) as u16).to_le_bytes());
        out.extend_from_slice(&[clear, 0, 0x2c]);
        for value in [area.left, area.top, area.width, area.height] {
            out.extend_from_slice(&(value as u16).to_le_bytes());
        }
        if local {
            out.push(0x80 | (bits as u8 - 1));
            write_table(&mut out, &mapper.palette, bits);
        } else {
            out.push(0);
        }
        encoder.encode(&indices, bits.max(2) as u8, &mut out);
        previous.copy_from_slice(view);
    }
    out.push(0x3b);
    Some(out)
}

fn write_table(out: &mut Vec<u8>, palette: &[[u8; 3]], bits: usize) {
    for slot in 0..1usize << bits {
        out.extend_from_slice(palette.get(slot).unwrap_or(&[0; 3]));
    }
}

/// The smallest area that holds every included pixel.
pub(crate) fn bounds(width: usize, height: usize, included: impl Fn(usize) -> bool) -> Option<GifArea> {
    let (mut left, mut right, mut top, mut bottom) = (width, 0, height, 0);
    for y in 0..height {
        for x in (0..width).filter(|x| included(y * width + x)) {
            left = left.min(x);
            right = right.max(x + 1);
            top = top.min(y);
            bottom = y + 1;
        }
    }
    (right > 0).then(|| GifArea { left, top, width: right - left, height: bottom - top })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gif_build::{GifBuildOptions, GifBuilder};

    fn as_is() -> GifEditOptions {
        GifEditOptions { area: None, turn: GifTurn::default(), frames: None, order: GifOrder::Forward, speed_percent: 100, layers: Rc::new([]) }
    }

    /// Frame `n` is a gradient with 256 levels that shifts by `n`, or one colour when `flat`.
    fn source(frames: usize, delay: u16, flat: bool) -> Vec<u8> {
        let options = GifBuildOptions { transparent: false, dither: false, repeat: true };
        let mut builder = GifBuilder::new(20, 10, options).expect("size");
        for frame in 0..frames {
            let rgba: Vec<u8> = (0..200)
                .flat_map(|at| if flat { [frame as u8, 7, 9, 255] } else { [(at + frame) as u8, frame as u8, at as u8, 255] })
                .collect();
            assert!(builder.add_frame(&rgba, delay));
        }
        builder.finish().expect("frames")
    }

    fn play(input: &[u8]) -> Vec<(Vec<Rgba>, u32)> {
        let mut player = GifPlayer::new(input).expect("valid GIF");
        core::iter::from_fn(|| player.next_frame().map(|delay| (player.canvas.clone(), delay))).collect()
    }

    fn edited(input: &[u8], options: GifEditOptions) -> Vec<(Vec<Rgba>, u32)> {
        play(&edit_gif(input, options).expect("edited"))
    }

    #[test]
    fn keeps_every_pixel_when_nothing_changes() {
        for flat in [true, false] {
            let input = source(7, 5, flat);
            assert_eq!(edited(&input, as_is()), play(&input));
        }
    }

    #[test]
    fn plays_backwards_and_back_and_forth_for_every_length() {
        for frames in 1..12 {
            let input = source(frames, 4, false);
            let forward = play(&input);
            let mut backward = forward.clone();
            backward.reverse();
            assert_eq!(edited(&input, GifEditOptions { order: GifOrder::Backward, ..as_is() }), backward, "{frames} frames");
            let mut both = forward.clone();
            both.extend(backward.into_iter().skip(1).take(frames.saturating_sub(2)));
            assert_eq!(edited(&input, GifEditOptions { order: GifOrder::BackAndForth, ..as_is() }), both, "{frames} frames");
        }
    }

    #[test]
    fn crops_the_chosen_area_and_rejects_areas_outside() {
        let input = source(3, 4, false);
        let area = GifArea { left: 3, top: 2, width: 6, height: 5 };
        let out = edited(&input, GifEditOptions { area: Some(area), ..as_is() });
        for (frame, (pixels, _)) in out.iter().enumerate() {
            let whole = &play(&input)[frame].0;
            let wanted: Vec<Rgba> = (2..7).flat_map(|y| whole[y * 20 + 3..y * 20 + 9].to_vec()).collect();
            assert_eq!(*pixels, wanted);
        }
        for area in [
            GifArea { left: 15, ..area },
            GifArea { top: 6, ..area },
            GifArea { width: 0, ..area },
            GifArea { left: usize::MAX, ..area },
        ] {
            assert_eq!(edit_gif(&input, GifEditOptions { area: Some(area), ..as_is() }), None);
        }
    }

    /// Turns a picture one step at a time, the slow and obvious way.
    fn turned(picture: &[Rgba], width: usize, turn: GifTurn) -> Vec<Rgba> {
        let mut rows: Vec<Vec<Rgba>> = picture.chunks(width).map(<[Rgba]>::to_vec).collect();
        if turn.mirror_x {
            rows.iter_mut().for_each(|row| row.reverse());
        }
        if turn.mirror_y {
            rows.reverse();
        }
        for _ in 0..turn.quarter_turns {
            rows = (0..rows[0].len()).map(|x| rows.iter().rev().map(|row| row[x]).collect()).collect();
        }
        rows.concat()
    }

    #[test]
    fn turns_and_mirrors_the_part_that_is_kept() {
        let input = source(5, 4, true);
        let area = GifArea { left: 2, top: 1, width: 7, height: 4 };
        let cropped = edited(&input, GifEditOptions { area: Some(area), ..as_is() });
        for quarter_turns in 0..4 {
            for (mirror_x, mirror_y) in [(false, false), (true, false), (false, true), (true, true)] {
                let turn = GifTurn { mirror_x, mirror_y, quarter_turns };
                for order in [GifOrder::Forward, GifOrder::Backward] {
                    let options = GifEditOptions { area: Some(area), turn, order, ..as_is() };
                    let frames = GifFrames::new(&input, options.clone()).unwrap();
                    assert_eq!((frames.width, frames.height), if quarter_turns % 2 == 0 { (7, 4) } else { (4, 7) });
                    let mut expected: Vec<_> = cropped.iter().map(|(pixels, delay)| (turned(pixels, 7, turn), *delay)).collect();
                    if order == GifOrder::Backward {
                        expected.reverse();
                    }
                    assert_eq!(edited(&input, options), expected, "{turn:?} {order:?}");
                }
            }
        }
        // Layers are placed on the turned picture.
        let turn = GifTurn { quarter_turns: 1, ..GifTurn::default() };
        let layer = |width, height| GifLayer { area: GifArea { left: 0, top: 0, width, height }, first: 0, end: 5, cover: GifCover::Mosaic { columns: 1, rows: 1 } };
        assert!(edit_gif(&input, GifEditOptions { area: Some(area), turn, layers: [layer(4, 7)].into(), ..as_is() }).is_some());
        assert!(edit_gif(&input, GifEditOptions { area: Some(area), turn, layers: [layer(7, 4)].into(), ..as_is() }).is_none());
    }

    #[test]
    fn trims_to_the_chosen_frames_in_every_order() {
        let input = source(9, 4, false);
        let whole = play(&input);
        for range in [0..1, 2..3, 0..4, 3..9, 4..6, 0..9] {
            let at = |order| edited(&input, GifEditOptions { frames: Some(range.clone()), order, ..as_is() });
            let kept = whole[range.clone()].to_vec();
            assert_eq!(at(GifOrder::Forward), kept, "{range:?}");
            let backward: Vec<_> = kept.iter().rev().cloned().collect();
            assert_eq!(at(GifOrder::Backward), backward, "{range:?}");
            let mut both = kept.clone();
            both.extend(backward.into_iter().skip(1).take(kept.len().saturating_sub(2)));
            assert_eq!(at(GifOrder::BackAndForth), both, "{range:?}");
        }
        #[allow(clippy::reversed_empty_ranges)]
        for range in [3..3, 5..4, 0..10, 9..12] {
            assert_eq!(edit_gif(&input, GifEditOptions { frames: Some(range), ..as_is() }), None);
        }
    }

    #[test]
    fn speed_keeps_the_total_time_and_drops_frames_that_are_too_short() {
        let input = source(10, 5, true);
        let total = |frames: &[(Vec<Rgba>, u32)]| frames.iter().map(|(_, delay)| delay).sum::<u32>();
        let at = |speed_percent| edited(&input, GifEditOptions { speed_percent, ..as_is() });
        assert_eq!(at(50).iter().map(|(_, delay)| *delay).collect::<Vec<_>>(), vec![10; 10]);
        assert_eq!(at(200).len(), 10);
        assert_eq!(total(&at(200)), 25);
        let fast = at(400);
        assert_eq!(total(&fast), 13); // 12.5, rounded
        assert!(fast.len() < 10 && fast.iter().all(|(_, delay)| *delay >= 2));
        assert_eq!(edit_gif(&input, GifEditOptions { speed_percent: 0, ..as_is() }), None);
        // One very short frame still gives a valid file.
        assert_eq!(edited(&source(1, 2, true), GifEditOptions { speed_percent: 400, ..as_is() })[0].1, 2);
    }

    #[test]
    fn keeps_parts_that_disappear() {
        let options = GifBuildOptions { transparent: true, dither: false, repeat: false };
        let mut builder = GifBuilder::new(4, 1, options).expect("size");
        for frame in 0..4usize {
            let rgba: Vec<u8> = (0..4).flat_map(|x| if x == frame { [200, 10, 10, 255] } else { [0; 4] }).collect();
            assert!(builder.add_frame(&rgba, 5));
        }
        let input = builder.finish().expect("frames");
        let mut wanted = play(&input);
        wanted.reverse();
        let out = edit_gif(&input, GifEditOptions { order: GifOrder::Backward, ..as_is() }).expect("edited");
        assert_eq!(play(&out), wanted);
        assert_eq!(GifFrames::new(&out, as_is()).expect("frames").loops, None);
    }

    #[test]
    fn layers_cover_only_their_area_in_their_frames() {
        let input = source(4, 5, false);
        let area = GifArea { left: 2, top: 1, width: 3, height: 2 };
        let red = [200, 0, 0, 255];
        let picture = GifCover::Picture(vec![red, CLEAR, [0, 0, 0, 128], red, red, red]);
        let layers = Rc::new([GifLayer { area, first: 1, end: 3, cover: picture }]);
        let whole = GifArea { left: 5, top: 3, width: 12, height: 6 };
        // Backwards and cropped: the layer follows its source frames and sits inside what is left.
        let options = GifEditOptions { area: Some(whole), order: GifOrder::Backward, layers, ..as_is() };
        let plain = edited(&input, GifEditOptions { layers: Rc::new([]), ..options.clone() });
        for (at, ((covered, _), (mut wanted, _))) in edited(&input, options).into_iter().zip(plain).enumerate() {
            if at == 1 || at == 2 {
                for (x, y) in [(2, 1), (2, 2), (3, 2), (4, 2)] {
                    wanted[y * 12 + x] = red;
                }
                // Half black: every channel drops to about half.
                let mixed = &mut wanted[12 + 4];
                (0..3).for_each(|channel| mixed[channel] = ((u32::from(mixed[channel]) * 127 + 127) / 255) as u8);
            }
            assert_eq!(covered, wanted, "frame {at}");
        }
    }

    #[test]
    fn a_mosaic_keeps_one_average_colour_for_each_cell() {
        let input = source(2, 5, false);
        let area = GifArea { left: 1, top: 2, width: 7, height: 5 };
        let layers = Rc::new([GifLayer { area, first: 0, end: 2, cover: GifCover::Mosaic { columns: 2, rows: 1 } }]);
        let before = play(&input);
        for (frame, (pixels, _)) in edited(&input, GifEditOptions { layers, ..as_is() }).into_iter().enumerate() {
            for (at, pixel) in pixels.iter().enumerate() {
                let (x, y) = (at % 20, at / 20);
                let cell = match x {
                    _ if !(2..7).contains(&y) => None,
                    1..=3 => Some(1..4),
                    4..=7 => Some(4..8),
                    _ => None,
                };
                let Some(cell) = cell else {
                    assert_eq!(*pixel, before[frame].0[at]);
                    continue;
                };
                let inside: Vec<Rgba> = (2..7).flat_map(|y| before[frame].0[y * 20..][cell.clone()].to_vec()).collect();
                let mean = |channel: usize| {
                    let sum: usize = inside.iter().map(|pixel| usize::from(pixel[channel])).sum();
                    ((sum + inside.len() / 2) / inside.len()) as u8
                };
                assert_eq!(*pixel, [mean(0), mean(1), mean(2), 255]);
            }
        }
    }

    #[test]
    fn layers_on_see_through_pixels_are_solid_or_nothing() {
        let options = GifBuildOptions { transparent: true, dither: false, repeat: false };
        let mut builder = GifBuilder::new(4, 1, options).expect("size");
        assert!(builder.add_frame([[90, 0, 0, 255], [0; 4], [0; 4], [0; 4]].as_flattened(), 5));
        let input = builder.finish().expect("frames");
        let area = GifArea { left: 0, top: 0, width: 4, height: 1 };
        let covered = |cover| edited(&input, GifEditOptions { layers: Rc::new([GifLayer { area, first: 0, end: 1, cover }]), ..as_is() })[0].0.clone();
        let faint = [7, 8, 9, 127];
        assert_eq!(covered(GifCover::Picture(vec![CLEAR, faint, [7, 8, 9, 128], CLEAR])), [[90, 0, 0, 255], CLEAR, [7, 8, 9, 255], CLEAR]);
        // Half solid stays visible with the colour of the solid half; an empty cell stays empty.
        assert_eq!(covered(GifCover::Mosaic { columns: 2, rows: 1 }), [[90, 0, 0, 255], [90, 0, 0, 255], CLEAR, CLEAR]);
    }

    #[test]
    fn rejects_layers_that_do_not_fit() {
        let input = source(2, 5, true);
        let area = GifArea { left: 1, top: 1, width: 2, height: 2 };
        let outside = GifArea { left: 5, ..area };
        let kept = GifArea { left: 0, top: 0, width: 6, height: 6 };
        for (area, cover) in [
            (area, GifCover::Picture(vec![CLEAR; 3])),
            (area, GifCover::Mosaic { columns: 0, rows: 1 }),
            (area, GifCover::Mosaic { columns: 1, rows: 3 }),
            (outside, GifCover::Mosaic { columns: 1, rows: 1 }),
            (GifArea { width: 0, ..area }, GifCover::Picture(Vec::new())),
        ] {
            let layers = Rc::new([GifLayer { area, first: 0, end: 2, cover }]);
            assert_eq!(edit_gif(&input, GifEditOptions { area: Some(kept), layers, ..as_is() }), None);
        }
    }

    #[test]
    fn rejects_broken_input() {
        for input in [&b""[..], b"GIF89a", b"not a gif at all, really"] {
            assert_eq!(edit_gif(input, as_is()), None);
        }
    }
}
