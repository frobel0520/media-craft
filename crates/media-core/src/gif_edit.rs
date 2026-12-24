//! Edits a GIF without lowering its quality: crop, change the speed, play backwards or back and forth.
//!
//! `GifFrames` hands out the edited frames one by one. The same frames become a new GIF here,
//! or a video in the browser. Playing backwards decodes short runs from saved places, so only
//! about twice the square root of the frame count stays in memory.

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GifEditOptions {
    /// The part to keep; `None` keeps the whole picture.
    pub area: Option<GifArea>,
    pub order: GifOrder,
    /// 100 keeps the speed, 200 plays twice as fast.
    pub speed_percent: u32,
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
        let mut delays = Vec::new();
        let mut player = start.clone();
        while let Some(delay) = player.next_frame() {
            delays.push(delay);
        }
        if delays.is_empty() {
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
            width: area.width,
            height: area.height,
            loops,
            source_width: start.width,
            area,
            plan: plan(&delays, options),
            next: 0,
            player: start,
            position: 0,
            places,
            run,
            kept: Vec::new(),
            kept_from: usize::MAX,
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
            crop(&self.player.canvas, self.source_width, self.area, &mut self.pixels);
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
                crop(&player.canvas, self.source_width, self.area, &mut pixels);
                self.kept.push(pixels);
            }
            self.kept_from = from;
        }
        self.pixels.clone_from(self.kept.get(index - from)?);
        Some(())
    }
}

fn crop(canvas: &[Rgba], width: usize, area: GifArea, out: &mut Vec<Rgba>) {
    for line in canvas.chunks(width).skip(area.top).take(area.height) {
        out.extend_from_slice(&line[area.left..area.left + area.width]);
    }
}

/// Every frame ends at its exact scaled time, so rounding never adds up. Frames that would be too
/// short are left out, and the next one appears in their place.
fn plan(delays: &[u32], options: GifEditOptions) -> Vec<(usize, u32)> {
    let forward = 0..delays.len();
    let order: Vec<usize> = match options.order {
        GifOrder::Forward => forward.collect(),
        GifOrder::Backward => forward.rev().collect(),
        GifOrder::BackAndForth => forward.chain((1..delays.len().max(2) - 1).rev()).collect(),
    };
    let speed = u64::from(options.speed_percent);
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
    let mut frames = GifFrames::new(input, options)?;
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
fn bounds(width: usize, height: usize, included: impl Fn(usize) -> bool) -> Option<GifArea> {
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

    const AS_IS: GifEditOptions = GifEditOptions { area: None, order: GifOrder::Forward, speed_percent: 100 };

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
            assert_eq!(edited(&input, AS_IS), play(&input));
        }
    }

    #[test]
    fn plays_backwards_and_back_and_forth_for_every_length() {
        for frames in 1..12 {
            let input = source(frames, 4, false);
            let forward = play(&input);
            let mut backward = forward.clone();
            backward.reverse();
            assert_eq!(edited(&input, GifEditOptions { order: GifOrder::Backward, ..AS_IS }), backward, "{frames} frames");
            let mut both = forward.clone();
            both.extend(backward.into_iter().skip(1).take(frames.saturating_sub(2)));
            assert_eq!(edited(&input, GifEditOptions { order: GifOrder::BackAndForth, ..AS_IS }), both, "{frames} frames");
        }
    }

    #[test]
    fn crops_the_chosen_area_and_rejects_areas_outside() {
        let input = source(3, 4, false);
        let area = GifArea { left: 3, top: 2, width: 6, height: 5 };
        let out = edited(&input, GifEditOptions { area: Some(area), ..AS_IS });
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
            assert_eq!(edit_gif(&input, GifEditOptions { area: Some(area), ..AS_IS }), None);
        }
    }

    #[test]
    fn speed_keeps_the_total_time_and_drops_frames_that_are_too_short() {
        let input = source(10, 5, true);
        let total = |frames: &[(Vec<Rgba>, u32)]| frames.iter().map(|(_, delay)| delay).sum::<u32>();
        let at = |speed_percent| edited(&input, GifEditOptions { speed_percent, ..AS_IS });
        assert_eq!(at(50).iter().map(|(_, delay)| *delay).collect::<Vec<_>>(), vec![10; 10]);
        assert_eq!(at(200).len(), 10);
        assert_eq!(total(&at(200)), 25);
        let fast = at(400);
        assert_eq!(total(&fast), 13); // 12.5, rounded
        assert!(fast.len() < 10 && fast.iter().all(|(_, delay)| *delay >= 2));
        assert_eq!(edit_gif(&input, GifEditOptions { speed_percent: 0, ..AS_IS }), None);
        // One very short frame still gives a valid file.
        assert_eq!(edited(&source(1, 2, true), GifEditOptions { speed_percent: 400, ..AS_IS })[0].1, 2);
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
        let out = edit_gif(&input, GifEditOptions { order: GifOrder::Backward, ..AS_IS }).expect("edited");
        assert_eq!(play(&out), wanted);
        assert_eq!(GifFrames::new(&out, AS_IS).expect("frames").loops, None);
    }

    #[test]
    fn rejects_broken_input() {
        for input in [&b""[..], b"GIF89a", b"not a gif at all, really"] {
            assert_eq!(edit_gif(input, AS_IS), None);
        }
    }
}
