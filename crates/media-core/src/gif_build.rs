//! Builds an animated GIF from separate pictures.
//!
//! The pictures can look nothing alike, so each one gets its own palette of up to 256 colours.
//! Dithering spreads the remaining colour error over nearby pixels, which hides bands in photos.
//! Pixels that stay the same are stored once, so the frames of another GIF stay small.
//! Pictures are added one at a time; only the finished bytes and the latest two pictures stay in memory.

use crate::gif_codec::{CLEAR, LzwEncoder, MAX_PIXELS, Rgba};
use crate::gif_compress::{ColorCounts, ColorMapper, bits_for, build_palette};
use crate::gif_edit::{GifArea, bounds};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GifBuildOptions {
    /// Keeps see-through pixels; otherwise every pixel is treated as solid.
    pub transparent: bool,
    pub dither: bool,
    /// How many times it plays; 0 is forever.
    pub plays: u16,
}

pub struct GifBuilder {
    width: usize,
    height: usize,
    options: GifBuildOptions,
    encoder: LzwEncoder,
    out: Vec<u8>,
    /// What is on screen before the waiting picture is drawn.
    canvas: Vec<Rgba>,
    /// The latest picture and its delay. How it is stored depends on what the next one needs.
    waiting: Option<(Vec<Rgba>, u16)>,
}

impl GifBuilder {
    pub fn new(width: usize, height: usize, options: GifBuildOptions) -> Option<Self> {
        if width == 0 || height == 0 || width > 0xffff || height > 0xffff || width * height > MAX_PIXELS {
            return None;
        }
        let mut out = b"GIF89a".to_vec();
        out.extend_from_slice(&(width as u16).to_le_bytes());
        out.extend_from_slice(&(height as u16).to_le_bytes());
        out.extend_from_slice(&[0x70, 0, 0]); // no shared palette
        if options.plays != 1 {
            // A GIF stores how often it starts again.
            out.extend_from_slice(b"\x21\xff\x0bNETSCAPE2.0\x03\x01");
            out.extend_from_slice(&options.plays.saturating_sub(1).to_le_bytes());
            out.push(0);
        }
        Some(GifBuilder { width, height, options, encoder: LzwEncoder::new(), out, canvas: vec![CLEAR; width * height], waiting: None })
    }

    /// Adds one picture shown for `delay` hundredths of a second. Returns false when the size does not match.
    pub fn add_frame(&mut self, rgba: &[u8], delay: u16) -> bool {
        let (pixels, rest) = rgba.as_chunks::<4>();
        if pixels.len() != self.width * self.height || !rest.is_empty() {
            return false;
        }
        let transparent = self.options.transparent;
        let picture: Vec<Rgba> =
            pixels.iter().map(|&[red, green, blue, alpha]| if transparent && alpha < 128 { CLEAR } else { [red, green, blue, 255] }).collect();
        if let Some((last, last_delay)) = self.waiting.take() {
            self.write(last, last_delay, |at| picture[at] == CLEAR);
        }
        self.waiting = Some((picture, delay));
        true
    }

    /// Writes one picture. Pixels that `disappears` picks out have to be gone before the next one.
    fn write(&mut self, mut picture: Vec<Rgba>, delay: u16, disappears: impl Fn(usize) -> bool) {
        let changed = |at: usize| picture[at] != CLEAR && picture[at] != self.canvas[at];
        let gone = |at: usize| picture[at] != CLEAR && disappears(at);
        let wipes = (0..picture.len()).any(gone);
        // A picture that changes nothing still has to exist to hold its delay.
        let area = bounds(self.width, self.height, |at| changed(at) || gone(at)).unwrap_or(GifArea { left: 0, top: 0, width: 1, height: 1 });
        let mut drawn: Vec<Rgba> = positions(area, self.width).map(|at| if changed(at) { picture[at] } else { CLEAR }).collect();
        let mut counts = count_colors(&drawn);
        if counts.len() == 256 && drawn.contains(&CLEAR) {
            // Skipping pixels takes a palette entry. Drawing all of them keeps every colour exact, if they fit.
            let all: Vec<Rgba> = positions(area, self.width).map(|at| picture[at]).collect();
            let all_counts = count_colors(&all);
            if all_counts.len() == 256 && !all.contains(&CLEAR) {
                (drawn, counts) = (all, all_counts);
            }
        }
        let has_clear = drawn.contains(&CLEAR);
        let palette = build_palette(&counts, 256 - usize::from(has_clear));
        let clear = palette.len() as u8; // only used when there is room for it
        let table_bits = bits_for(palette.len() + usize::from(has_clear));
        let disposal = if wipes { 2u8 } else { 1 };

        self.out.extend_from_slice(&[0x21, 0xf9, 4, disposal << 2 | u8::from(has_clear)]);
        self.out.extend_from_slice(&delay.to_le_bytes());
        self.out.extend_from_slice(&[if has_clear { clear } else { 0 }, 0, 0x2c]);
        for value in [area.left, area.top, area.width, area.height] {
            self.out.extend_from_slice(&(value as u16).to_le_bytes());
        }
        self.out.push(0x80 | (table_bits as u8 - 1));
        for slot in 0..1usize << table_bits {
            self.out.extend_from_slice(palette.get(slot).unwrap_or(&[0; 3]));
        }

        let mut mapper = ColorMapper::new(palette, 0);
        let indices = if self.options.dither {
            dithered(&drawn, area.width, &mut mapper, clear)
        } else {
            drawn.iter().map(|pixel| if *pixel == CLEAR { clear } else { mapper.nearest(*pixel) }).collect()
        };
        self.encoder.encode(&indices, table_bits.max(2) as u8, &mut self.out);
        if wipes {
            positions(area, self.width).for_each(|at| picture[at] = CLEAR);
        }
        self.canvas = picture;
    }

    pub fn finish(mut self) -> Option<Vec<u8>> {
        let (last, delay) = self.waiting.take()?;
        // Some programs start again without wiping the screen.
        let see_through = last.contains(&CLEAR);
        self.write(last, delay, |_| see_through);
        self.out.push(0x3b);
        Some(self.out)
    }
}

/// Every pixel of an area, line by line, as its position in the whole picture.
fn positions(area: GifArea, width: usize) -> impl Iterator<Item = usize> {
    (area.top..area.top + area.height).flat_map(move |y| (area.left..area.left + area.width).map(move |x| y * width + x))
}

fn count_colors(pixels: &[Rgba]) -> ColorCounts {
    let mut counts = ColorCounts::new();
    pixels.iter().filter(|pixel| **pixel != CLEAR).for_each(|pixel| counts.add(*pixel));
    counts
}

/// Floyd–Steinberg: hands the error of every pixel to its right and lower neighbours, in sixteenths.
fn dithered(pixels: &[Rgba], width: usize, mapper: &mut ColorMapper, clear: u8) -> Vec<u8> {
    let mut indices = Vec::with_capacity(pixels.len());
    // One spare column on each side saves the edge checks.
    let mut current = vec![[0i32; 3]; width + 2];
    let mut below = current.clone();
    for line in pixels.chunks(width) {
        for (x, pixel) in line.iter().enumerate() {
            if *pixel == CLEAR {
                indices.push(clear);
                continue;
            }
            let wanted: [i32; 3] = core::array::from_fn(|axis| {
                (i32::from(pixel[axis]) + (current[x + 1][axis] + 8).div_euclid(16)).clamp(0, 255)
            });
            let index = mapper.nearest([wanted[0] as u8, wanted[1] as u8, wanted[2] as u8, 255]);
            let chosen = mapper.palette[usize::from(index)];
            for axis in 0..3 {
                let error = wanted[axis] - i32::from(chosen[axis]);
                current[x + 2][axis] += error * 7;
                below[x][axis] += error * 3;
                below[x + 1][axis] += error * 5;
                below[x + 2][axis] += error;
            }
            indices.push(index);
        }
        core::mem::swap(&mut current, &mut below);
        below.fill([0; 3]);
    }
    indices
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gif_codec::GifPlayer;

    const PLAIN: GifBuildOptions = GifBuildOptions { transparent: false, dither: false, plays: 0 };

    fn build(width: usize, height: usize, options: GifBuildOptions, frames: &[(Vec<Rgba>, u16)]) -> Vec<u8> {
        let mut builder = GifBuilder::new(width, height, options).unwrap();
        for (pixels, delay) in frames {
            assert!(builder.add_frame(pixels.as_flattened(), *delay));
        }
        builder.finish().unwrap()
    }

    fn play(input: &[u8]) -> Vec<(Vec<Rgba>, u32)> {
        let mut player = GifPlayer::new(input).unwrap();
        let mut frames = Vec::new();
        while let Some(delay) = player.next_frame() {
            frames.push((player.canvas.clone(), delay));
        }
        frames
    }

    /// Two smooth pictures that share no colours: warm and cold.
    fn gradient(width: usize, height: usize, cold: bool) -> Vec<Rgba> {
        (0..width * height)
            .map(|at| {
                let (x, y) = ((at % width * 255 / width) as u8, (at / width * 255 / height) as u8);
                if cold { [y / 3, x / 2, 255 - x / 4, 255] } else { [255 - x / 4, y / 2, x / 3, 255] }
            })
            .collect()
    }

    /// Average colour of blocks, which is what the eye sees from a distance.
    fn blocks(pixels: &[Rgba], width: usize, side: usize) -> Vec<[f32; 3]> {
        let height = pixels.len() / width;
        let mut out = Vec::new();
        for top in (0..height).step_by(side) {
            for left in (0..width).step_by(side) {
                let sum = (0..side * side).fold([0f32; 3], |mut sum, at| {
                    let pixel = pixels[(top + at / side) * width + left + at % side];
                    sum.iter_mut().zip(pixel).for_each(|(slot, value)| *slot += f32::from(value));
                    sum
                });
                out.push(sum.map(|value| value / (side * side) as f32));
            }
        }
        out
    }

    fn worst_block_error(a: &[Rgba], b: &[Rgba], width: usize) -> f32 {
        let (a, b) = (blocks(a, width, 8), blocks(b, width, 8));
        a.iter().zip(&b).flat_map(|(a, b)| (0..3).map(|axis| (a[axis] - b[axis]).abs())).fold(0.0, f32::max)
    }

    #[test]
    fn keeps_every_pixel_and_delay_when_colors_fit() {
        let picture = |shift: usize| (0..60 * 40).map(|at| [(at % 251) as u8, shift as u8, 9, 255]).collect::<Vec<Rgba>>();
        let frames = [(picture(3), 50), (picture(200), 7), (vec![[1, 2, 3, 255]; 60 * 40], 65535)];
        for dither in [false, true] {
            let output = build(60, 40, GifBuildOptions { dither, ..PLAIN }, &frames);
            let expected: Vec<_> = frames.iter().map(|(pixels, delay)| (pixels.clone(), u32::from(*delay))).collect();
            assert_eq!(play(&output), expected);
        }
    }

    #[test]
    fn stores_only_what_changed() {
        let still = gradient(160, 120, false);
        let mut moved = still.clone();
        moved[50 * 160 + 40..][..30].fill([1, 2, 3, 255]);
        let one = build(160, 120, PLAIN, &[(still.clone(), 5)]);
        let frames = [(still.clone(), 5), (still.clone(), 6), (moved, 7), (still, 8)];
        let all = build(160, 120, PLAIN, &frames);
        assert!(all.len() < one.len() + 1200, "{} -> {}", one.len(), all.len());
        let shown = play(&all);
        assert_eq!(shown.iter().map(|(_, delay)| *delay).collect::<Vec<_>>(), [5, 6, 7, 8]);
        assert_eq!(shown[0].0, shown[1].0);
        assert!((0..160 * 120).all(|at| shown[2].0[at] == if (8040..8070).contains(&at) { [1, 2, 3, 255] } else { shown[0].0[at] }));
    }

    #[test]
    fn keeps_a_full_palette_exact_next_to_unchanged_pixels() {
        // Every second pixel stays the same; the others use all 256 colours.
        let picture = |shift: usize| (0..64 * 16).map(|at| if at % 2 == 0 { [0, 9, 9, 255] } else { [(at / 2 + shift) as u8, 9, 9, 255] }).collect::<Vec<Rgba>>();
        let frames = [(picture(0), 5), (picture(1), 5)];
        let shown = play(&build(64, 16, GifBuildOptions { dither: true, ..PLAIN }, &frames));
        assert!(shown.iter().zip(&frames).all(|(shown, frame)| shown.0 == frame.0));
    }

    #[test]
    fn every_picture_gets_its_own_colors() {
        let (warm, cold) = (gradient(160, 120, false), gradient(160, 120, true));
        let frames = [(warm.clone(), 10), (cold.clone(), 10)];
        let plain = play(&build(160, 120, PLAIN, &frames));
        let smooth = play(&build(160, 120, GifBuildOptions { dither: true, ..PLAIN }, &frames));
        for (at, source) in [warm, cold].iter().enumerate() {
            assert!(plain[at].0.iter().zip(source).all(|(a, b)| (0..3).all(|axis| a[axis].abs_diff(b[axis]) < 24)));
            let (without, with) = (worst_block_error(&plain[at].0, source, 160), worst_block_error(&smooth[at].0, source, 160));
            assert!(with < 2.5 && with < without, "{without} -> {with}");
        }
    }

    #[test]
    fn transparent_pictures_do_not_show_the_previous_one() {
        let options = GifBuildOptions { transparent: true, dither: true, plays: 0 };
        let dot = |at: usize| (0..16).map(|i| if i == at { [200, 10, 10, 255] } else { [50, 60, 70, 100] }).collect::<Vec<Rgba>>();
        let frames = play(&build(4, 4, options, &[(dot(0), 5), (dot(9), 5)]));
        for (at, (pixels, _)) in [0, 9].into_iter().zip(&frames) {
            assert!(pixels.iter().enumerate().all(|(i, pixel)| *pixel == if i == at { [200, 10, 10, 255] } else { CLEAR }));
        }
        // The same picture without transparency is solid.
        assert!(play(&build(4, 4, PLAIN, &[(dot(0), 5)]))[0].0.iter().all(|pixel| pixel[3] == 255));
        // Nothing but transparent pixels is still a frame.
        assert_eq!(play(&build(2, 1, options, &[(vec![CLEAR; 2], 5)])), [(vec![CLEAR; 2], 5)]);
    }

    #[test]
    fn transparent_pictures_store_only_what_changed_too() {
        // A still figure on a transparent background with a small light that turns on, moves and turns off.
        let figure = |light: Option<usize>| {
            let inside = |at: usize| (20..80).contains(&(at % 100)) && (10..90).contains(&(at / 100));
            (0..100 * 100)
                .map(|at| match light {
                    Some(place) if (place..place + 6).contains(&at) => [255, 250, 0, 255],
                    _ if inside(at) => [(at * at % 13) as u8, (at / 1000) as u8, 90, 255],
                    _ => CLEAR,
                })
                .collect::<Vec<Rgba>>()
        };
        let options = GifBuildOptions { transparent: true, dither: false, plays: 3 };
        let one = build(100, 100, options, &[(figure(None), 5)]);
        // First on the figure, then partly and completely outside of it.
        let frames = [figure(None), figure(Some(3030)), figure(Some(3017)), figure(Some(505)), figure(Some(505)), figure(None)].map(|picture| (picture, 5));
        let all = build(100, 100, options, &frames);
        assert!(play(&all).iter().zip(&frames).all(|(shown, frame)| shown.0 == frame.0));
        assert!(all.len() < one.len() * 2, "{} -> {}", one.len(), all.len());
        assert_eq!(GifPlayer::new(&all).map(|mut player| (player.next_frame(), player.loops).1), Some(Some(2)));
    }

    #[test]
    fn full_palette_leaves_room_for_transparency() {
        let mut picture: Vec<Rgba> = (0..64 * 64).map(|at| [(at % 64 * 4) as u8, (at / 64 * 4) as u8, 128, 255]).collect();
        picture[5] = CLEAR;
        let options = GifBuildOptions { transparent: true, dither: false, plays: 1 };
        let output = build(64, 64, options, &[(picture, 5)]);
        let shown = &play(&output)[0].0;
        assert_eq!(shown.iter().filter(|pixel| pixel[3] == 0).count(), 1);
        assert_eq!(GifPlayer::new(&output).unwrap().loops, None);
    }

    #[test]
    fn rejects_sizes_that_do_not_match() {
        for (width, height) in [(0, 4), (4, 0), (70_000, 1), (4000, 4000)] {
            assert!(GifBuilder::new(width, height, PLAIN).is_none());
        }
        let mut builder = GifBuilder::new(4, 4, PLAIN).unwrap();
        assert!(!builder.add_frame(&[0; 60], 5) && !builder.add_frame(&[0; 65], 5));
        assert!(builder.finish().is_none(), "a GIF needs a frame");
    }
}
