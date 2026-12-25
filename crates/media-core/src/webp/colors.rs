//! Turns pixels into numbers that are easier to store: positions in a list of colours, or differences from a guess.

use super::codes::sorted_places;

/// Alpha, red, green and blue, from the highest byte to the lowest.
pub type Argb = u32;
const BLACK: Argb = 0xff00_0000;

/// Joins the four channels; what a fully see-through pixel looks like does not matter.
pub fn to_argb(rgba: &[u8; 4]) -> Argb {
    let [red, green, blue, alpha] = *rgba;
    if alpha == 0 { 0 } else { u32::from_be_bytes([alpha, red, green, blue]) }
}

/// Subtracts each channel on its own.
pub fn minus(a: Argb, b: Argb) -> Argb {
    let odd = (a | 0x00ff_00ff).wrapping_sub(b & 0xff00_ff00) & 0xff00_ff00;
    let even = (a | 0xff00_ff00).wrapping_sub(b & 0x00ff_00ff) & 0x00ff_00ff;
    odd | even
}

/// Every colour of a picture in an order in which neighbours look alike, or nothing when there are more than 256.
pub fn few_colors(pixels: &[Argb]) -> Option<Vec<Argb>> {
    // Four times as many places as colours, so that most colours are found at once.
    let mut places = [(0, false); 1024];
    let mut colors: Vec<Argb> = Vec::new();
    let mut last = None;
    for &color in pixels {
        if last == Some(color) {
            continue;
        }
        last = Some(color);
        let mut at = (color.wrapping_mul(0x9e37_79b1) >> 22) as usize;
        loop {
            match places[at] {
                (_, false) => {
                    if colors.len() == 256 {
                        return None;
                    }
                    places[at] = (color, true);
                    colors.push(color);
                }
                (found, true) if found != color => {
                    at = (at + 1) % 1024;
                    continue;
                }
                _ => {}
            }
            break;
        }
    }
    let mut colors: Vec<Argb> = sorted_places(colors.into_iter().map(|color| (color, 0))).into_iter().map(|entry| entry.0).collect();
    // Always go on with the colour that is closest to the last one.
    for at in 1..colors.len() {
        let previous = colors[at - 1];
        let nearest = (at..colors.len()).min_by_key(|&other| distance(previous, colors[other])).unwrap_or(at);
        colors[at..=nearest].rotate_right(1);
    }
    Some(colors)
}

fn distance(a: Argb, b: Argb) -> u32 {
    minus(a, b).to_le_bytes().iter().map(|&part| u32::from(part.min(part.wrapping_neg()))).sum()
}

/// Red and blue usually follow green, so only what is different is kept.
pub fn subtract_green(pixels: &mut [Argb]) {
    for pixel in pixels {
        let green = (*pixel >> 8) & 255;
        *pixel = minus(*pixel, green << 16 | green);
    }
}

/// How many ways there are to guess a pixel from its neighbours.
const GUESSES: usize = 14;

fn each(a: Argb, b: Argb, join: impl Fn(i32, i32) -> i32) -> Argb {
    let (a, b) = (a.to_le_bytes(), b.to_le_bytes());
    u32::from_le_bytes(std::array::from_fn(|at| join(i32::from(a[at]), i32::from(b[at])).clamp(0, 255) as u8))
}

/// The average of each channel, rounded down.
fn middle(a: Argb, b: Argb) -> Argb {
    (a & b) + (((a ^ b) & 0xfefe_fefe) >> 1)
}

fn select(left: Argb, top: Argb, corner: Argb) -> Argb {
    let [l, t, c] = [left, top, corner].map(u32::to_le_bytes);
    let away = |from: [u8; 4]| (0..4).map(|at| i32::from(from[at]).abs_diff(i32::from(c[at]))).sum::<u32>();
    // The guess is left + top - corner: how far it is from the left equals how far the top is from the corner.
    if away(t) < away(l) { left } else { top }
}

pub fn guess(mode: usize, left: Argb, top: Argb, corner: Argb, right: Argb) -> Argb {
    match mode {
        1 => left,
        2 => top,
        3 => right,
        4 => corner,
        5 => middle(middle(left, right), top),
        6 => middle(left, corner),
        7 => middle(left, top),
        8 => middle(corner, top),
        9 => middle(top, right),
        10 => middle(middle(left, corner), middle(top, right)),
        11 => select(left, top, corner),
        12 => {
            let (l, t, c) = (left.to_le_bytes(), top.to_le_bytes(), corner.to_le_bytes());
            u32::from_le_bytes(std::array::from_fn(|at| (i32::from(l[at]) + i32::from(t[at]) - i32::from(c[at])).clamp(0, 255) as u8))
        }
        13 => each(middle(left, top), corner, |average, corner| average + (average - corner) / 2),
        _ => BLACK,
    }
}

/// The pixel at a position guessed from the ones before it.
pub fn guess_at(pixels: &[Argb], width: usize, at: usize, mode: usize) -> Argb {
    let (x, y) = (at % width, at / width);
    match (x, y) {
        (0, 0) => BLACK,
        (_, 0) => pixels[at - 1],
        (0, _) => pixels[at - width],
        // Right of the last column comes the first pixel of the current row.
        _ => guess(mode, pixels[at - 1], pixels[at - width], pixels[at - width - 1], pixels[at - width + 1]),
    }
}

/// What the guesses left over, and the way of guessing for every block of 2^`bits` pixels.
pub struct Residuals {
    pub pixels: Vec<Argb>,
    pub modes: Vec<Argb>,
    pub mode_width: usize,
}

pub fn predict(pixels: &[Argb], width: usize, bits: u32) -> Residuals {
    let height = pixels.len() / width;
    let block = 1 << bits;
    let mode_width = width.div_ceil(block);
    let mut out = vec![0; pixels.len()];
    let mut modes: Vec<Argb> = Vec::with_capacity(mode_width * height.div_ceil(block));
    // Roughly how many bits a difference takes. What came up often before gets cheaper.
    let mut seen = [[1u32; 256]; 4];
    let mut costs = [[0f32; 256]; 4];
    let start: Vec<f32> = (0..256u32).map(|value| 1.0 + 1.6 * (1.0 + value.min(256 - value) as f32).log2()).collect();
    for cost in &mut costs {
        cost.copy_from_slice(&start);
    }
    let mut rest = [const { Vec::new() }; GUESSES];
    for top in (0..height).step_by(block) {
        for left in (0..width).step_by(block) {
            let (right, bottom) = ((left + block).min(width), (top + block).min(height));
            let above = if top > 0 { Some(modes[modes.len() - mode_width]) } else { None };
            let beside = if left > 0 { modes.last().copied() } else { None };
            let mut best = (f32::INFINITY, 0);
            for (mode, rest) in rest.iter_mut().enumerate() {
                rest.clear();
                // Keeping the same way of guessing makes the list of modes smaller.
                let stored = (mode as u32) << 8 | BLACK;
                let mut cost = if Some(stored) == above || Some(stored) == beside { 0.0 } else { 3.0 };
                for y in top..bottom {
                    for at in y * width + left..y * width + right {
                        let difference = minus(pixels[at], guess_at(pixels, width, at, mode));
                        rest.push(difference);
                        let parts = difference.to_le_bytes();
                        cost += costs[0][parts[0] as usize] + costs[1][parts[1] as usize] + costs[2][parts[2] as usize] + costs[3][parts[3] as usize];
                    }
                    if cost >= best.0 {
                        break;
                    }
                }
                if cost < best.0 {
                    best = (cost, mode);
                }
            }
            let mut from = rest[best.1].iter();
            for y in top..bottom {
                for (to, &difference) in out[y * width + left..y * width + right].iter_mut().zip(&mut from) {
                    *to = difference;
                    for (seen, part) in seen.iter_mut().zip(difference.to_le_bytes()) {
                        seen[part as usize] += 1;
                    }
                }
            }
            modes.push((best.1 as u32) << 8 | BLACK);
        }
        // Learn from the rows so far.
        for (seen, costs) in seen.iter().zip(&mut costs) {
            let total = (seen.iter().sum::<u32>() as f32).log2();
            for (count, cost) in seen.iter().zip(costs) {
                *cost = total - (*count as f32).log2();
            }
        }
    }
    Residuals { pixels: out, modes, mode_width }
}

/// A share of one channel, in steps of 1/32. Both numbers count as signed.
pub fn share(part: u8, value: u8) -> u8 {
    ((i32::from(part as i8) * i32::from(value as i8)) >> 5) as u8
}

/// Takes the part of red and blue that follows from the other channels out of every block of 2^`bits` pixels.
/// Returns the shares for each block: of green in red, of green in blue and of red in blue, from the lowest byte.
pub fn separate(pixels: &mut [Argb], width: usize, bits: u32) -> Vec<Argb> {
    let height = pixels.len() / width;
    let block = 1 << bits;
    let mut shares: Vec<Argb> = Vec::with_capacity(width.div_ceil(block) * height.div_ceil(block));
    for top in (0..height).step_by(block) {
        for left in (0..width).step_by(block) {
            let rows = (top..(top + block).min(height)).map(|y| y * width + left..y * width + (left + block).min(width));
            let colors: Vec<[u8; 4]> = rows.clone().flat_map(|row| pixels[row].iter().map(|pixel| pixel.to_le_bytes())).collect();
            // What the block before used is the first guess, and free to use again.
            let [mut green_red, mut green_blue, mut red_blue, _] = shares.last().copied().unwrap_or(BLACK).to_le_bytes();
            green_red = best_share(green_red, |part| spread(colors.iter().map(|&[_, green, red, _]| red.wrapping_sub(share(part, green)))));
            for _ in 0..2 {
                green_blue = best_share(green_blue, |part| {
                    spread(colors.iter().map(|&[blue, green, red, _]| blue.wrapping_sub(share(part, green)).wrapping_sub(share(red_blue, red))))
                });
                red_blue = best_share(red_blue, |part| {
                    spread(colors.iter().map(|&[blue, green, red, _]| blue.wrapping_sub(share(green_blue, green)).wrapping_sub(share(part, red))))
                });
            }
            for pixel in rows.flat_map(|row| row.collect::<Vec<_>>()) {
                let [blue, green, red, alpha] = pixels[pixel].to_le_bytes();
                let blue_left = blue.wrapping_sub(share(green_blue, green)).wrapping_sub(share(red_blue, red));
                pixels[pixel] = Argb::from_le_bytes([blue_left, green, red.wrapping_sub(share(green_red, green)), alpha]);
            }
            shares.push(Argb::from_le_bytes([green_red, green_blue, red_blue, 255]));
        }
    }
    shares
}

/// How far values are from nothing, about as many bits as they would take.
fn spread(values: impl Iterator<Item = u8>) -> f32 {
    let mut counts = [0u32; 256];
    let mut total = 0u32;
    for value in values {
        counts[value as usize] += 1;
        total += 1;
    }
    let mut bits = 0.0;
    for (value, count) in (0u32..).zip(counts) {
        if count > 0 {
            // Half what is common in this block, half how close to nothing it is.
            let count = count as f32;
            bits += count * ((total as f32 / count).log2() + 1.6 * (1.0 + value.min(256 - value) as f32).log2());
        }
    }
    bits
}

/// Tries smaller and smaller steps away from the first guess.
fn best_share(first: u8, bits: impl Fn(u8) -> f32) -> u8 {
    let mut best = (bits(first), first);
    for part in [0, 32] {
        if part != first {
            let cost = bits(part) + 4.0;
            if cost < best.0 {
                best = (cost, part);
            }
        }
    }
    for step in [16u8, 8, 4, 2] {
        for part in [best.1.wrapping_add(step), best.1.wrapping_sub(step)] {
            let cost = bits(part) + 8.0;
            if cost < best.0 {
                best = (cost, part);
            }
        }
    }
    best.1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subtracts_channels_without_borrowing() {
        assert_eq!(minus(0x0102_0304, 0x0201_0403), 0xff01_ff01);
        assert_eq!(minus(0, 0xffff_ffff), 0x0101_0101);
    }

    #[test]
    fn lists_up_to_256_colors_once() {
        let pixels: Vec<Argb> = (0..2000).map(|at| (at % 256) * 0x0001_0101).collect();
        let colors = few_colors(&pixels).unwrap();
        assert_eq!(colors, (0..256).map(|at| at * 0x0001_0101).collect::<Vec<_>>());
        let many: Vec<Argb> = (0..257).collect();
        assert!(few_colors(&many).is_none());
    }

    #[test]
    fn guesses_follow_the_specification() {
        let [left, top, corner, right] = [0xff10_2030, 0xff20_4060, 0xff18_3048, 0xff00_0001];
        let expected = [
            0xff00_0000, left, top, right, corner, 0xff14_283c, 0xff14_283c, 0xff18_3048, 0xff1c_3854, 0xff10_2030, 0xff12_2436, top, 0xff18_3048, 0xff18_3048,
        ];
        for (mode, expected) in expected.into_iter().enumerate() {
            assert_eq!(guess(mode, left, top, corner, right), expected, "mode {mode}");
        }
        assert_eq!(guess(12, 0xffff_0000, 0xffff_0000, 0xff00_0000, 0), 0xffff_0000);
        // Halves are cut off towards zero.
        assert_eq!(guess(13, 0x05, 0x05, 0x08, 0), 0x04);
    }
}
