//! Reads lossless WebP pictures, only to check the ones that are written. It follows the specification word for word.

use super::codes::LENGTH_ORDER;
use super::colors::{Argb, guess_at, share};
use super::matches::{NEAR, NEAR_OFFSETS};

struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn take(&mut self, count: usize) -> usize {
        (0..count).fold(0, |value, place| {
            let bit = self.bytes[self.at / 8] >> (self.at % 8) & 1;
            self.at += 1;
            value | usize::from(bit) << place
        })
    }

    /// The end of a length or distance whose first part was prefix coded.
    fn rest_of(&mut self, symbol: usize) -> usize {
        if symbol < 4 {
            return symbol + 1;
        }
        let extra_bits = (symbol - 2) >> 1;
        ((2 + (symbol & 1)) << extra_bits) + self.take(extra_bits) + 1
    }
}

/// Pairs of (length, code) and symbol, in the order of the codes.
struct Prefixes(Vec<((usize, usize), usize)>);

impl Prefixes {
    fn new(lengths: &[usize]) -> Self {
        let mut symbols: Vec<(usize, usize)> = lengths.iter().enumerate().filter(|(_, length)| **length > 0).map(|(symbol, length)| (*length, symbol)).collect();
        symbols.sort_unstable();
        if let [(_, only)] = symbols[..] {
            return Prefixes(vec![((0, 0), only)]);
        }
        let mut code = 0;
        let mut last = 0;
        let codes: Vec<_> = symbols
            .into_iter()
            .map(|(length, symbol)| {
                code <<= length - last;
                last = length;
                code += 1;
                ((length, code - 1), symbol)
            })
            .collect();
        assert_eq!(code, 1 << last, "every code must lead somewhere");
        Prefixes(codes)
    }

    fn take(&self, bits: &mut Bits) -> usize {
        let (mut length, mut code) = (0, 0);
        loop {
            if let Ok(found) = self.0.binary_search_by_key(&(length, code), |entry| entry.0) {
                return self.0[found].1;
            }
            code = code << 1 | bits.take(1);
            length += 1;
        }
    }
}

fn take_prefixes(bits: &mut Bits, symbols: usize) -> Prefixes {
    let mut lengths = vec![0; symbols];
    if bits.take(1) == 1 {
        let two = bits.take(1) == 1;
        let wide = bits.take(1);
        lengths[bits.take(1 + 7 * wide)] = 1;
        if two {
            lengths[bits.take(8)] = 1;
        }
        return Prefixes::new(&lengths);
    }
    let mut small = [0; 19];
    for at in 0..4 + bits.take(4) {
        small[LENGTH_ORDER[at]] = bits.take(3);
    }
    let small = Prefixes::new(&small);
    let mut parts = if bits.take(1) == 1 {
        let size = 2 + 2 * bits.take(3);
        2 + bits.take(size)
    } else {
        symbols
    };
    let (mut at, mut previous) = (0, 8);
    while at < symbols && parts > 0 {
        parts -= 1;
        let (value, run) = match small.take(bits) {
            16 => (previous, 3 + bits.take(2)),
            17 => (0, 3 + bits.take(3)),
            18 => (0, 11 + bits.take(7)),
            value => (value, 1),
        };
        if value > 0 {
            previous = value;
        }
        lengths[at..at + run].fill(value);
        at += run;
    }
    Prefixes::new(&lengths)
}

/// Which block of 2^`bits` pixels a pixel is in.
fn block_of(at: usize, width: usize, bits: usize) -> usize {
    let (x, y) = (at % width, at / width);
    (y >> bits) * width.div_ceil(1 << bits) + (x >> bits)
}

fn take_image(bits: &mut Bits, width: usize, height: usize, main: bool) -> Vec<Argb> {
    let recent_bits = if bits.take(1) == 1 { bits.take(4) } else { 0 };
    let mut recent = vec![0; if recent_bits > 0 { 1 << recent_bits } else { 0 }];
    let mut block_bits = 0;
    let mut choice = Vec::new();
    if main && bits.take(1) == 1 {
        block_bits = 2 + bits.take(3);
        choice = take_image(bits, width.div_ceil(1 << block_bits), height.div_ceil(1 << block_bits), false);
    }
    let sets = choice.iter().map(|set| set >> 8 & 0xffff).max().unwrap_or(0) + 1;
    let codes: Vec<[Prefixes; 5]> = (0..sets).map(|_| [280 + recent.len(), 256, 256, 256, 40].map(|symbols| take_prefixes(bits, symbols))).collect();
    let mut pixels: Vec<Argb> = Vec::with_capacity(width * height);
    while pixels.len() < width * height {
        let set = choice.get(block_of(pixels.len(), width, block_bits)).map_or(0, |set| set >> 8 & 0xffff);
        let codes = &codes[set as usize];
        let start = pixels.len();
        match codes[0].take(bits) {
            green @ 0..256 => {
                let [red, blue, alpha] = [1, 2, 3].map(|kind| codes[kind].take(bits) as u32);
                pixels.push(alpha << 24 | red << 16 | (green as u32) << 8 | blue);
            }
            symbol @ 256..280 => {
                let length = bits.rest_of(symbol - 256);
                let symbol = codes[4].take(bits);
                let code = bits.rest_of(symbol);
                let distance = match NEAR_OFFSETS.get(code - 1) {
                    Some(&(left, up)) => (isize::from(left) + isize::from(up) * width as isize).max(1) as usize,
                    None => code - NEAR,
                };
                for at in start..start + length {
                    pixels.push(pixels[at - distance]);
                }
            }
            symbol => pixels.push(recent[symbol - 280]),
        }
        if recent_bits > 0 {
            for &color in &pixels[start..] {
                recent[(color.wrapping_mul(0x1e35_a7bd) >> (32 - recent_bits)) as usize] = color;
            }
        }
    }
    assert_eq!(pixels.len(), width * height);
    pixels
}

fn plus(a: Argb, b: Argb) -> Argb {
    let (a, b) = (a.to_le_bytes(), b.to_le_bytes());
    u32::from_le_bytes(std::array::from_fn(|at| a[at].wrapping_add(b[at])))
}

enum Change {
    Predict { block_bits: usize, modes: Vec<Argb> },
    Join { block_bits: usize, shares: Vec<Argb> },
    AddGreen,
    Colors { colors: Vec<Argb>, bits: usize },
}

pub fn decode(bytes: &[u8]) -> ((usize, usize), Vec<Argb>) {
    let mut bits = Bits { bytes, at: 0 };
    assert_eq!(bits.take(8), 0x2f);
    let (width, height) = (bits.take(14) + 1, bits.take(14) + 1);
    let has_alpha = bits.take(1) == 1;
    assert_eq!(bits.take(3), 0);
    let mut stored_width = width;
    let mut changes = Vec::new();
    while bits.take(1) == 1 {
        changes.push(match bits.take(2) {
            0 => {
                let block_bits = 2 + bits.take(3);
                Change::Predict { block_bits, modes: take_image(&mut bits, stored_width.div_ceil(1 << block_bits), height.div_ceil(1 << block_bits), false) }
            }
            1 => {
                let block_bits = 2 + bits.take(3);
                Change::Join { block_bits, shares: take_image(&mut bits, stored_width.div_ceil(1 << block_bits), height.div_ceil(1 << block_bits), false) }
            }
            2 => Change::AddGreen,
            _ => {
                let count = bits.take(8) + 1;
                let mut colors = take_image(&mut bits, count, 1, false);
                for at in 1..count {
                    colors[at] = plus(colors[at], colors[at - 1]);
                }
                let shared = [(2, 3), (4, 2), (16, 1), (256, 0)].into_iter().find(|&(most, _)| count <= most).unwrap().1;
                stored_width = width.div_ceil(1 << shared);
                Change::Colors { colors, bits: shared }
            }
        });
    }
    let mut pixels = take_image(&mut bits, stored_width, height, true);
    assert!(bits.at.div_ceil(8) == bytes.len());
    for change in changes.into_iter().rev() {
        match change {
            Change::AddGreen => {
                for pixel in &mut pixels {
                    let green = *pixel >> 8 & 255;
                    *pixel = plus(*pixel, green << 16 | green);
                }
            }
            Change::Predict { block_bits, modes } => {
                for at in 0..pixels.len() {
                    let block = block_of(at, stored_width, block_bits);
                    pixels[at] = plus(pixels[at], guess_at(&pixels, stored_width, at, (modes[block] >> 8 & 15) as usize));
                }
            }
            Change::Join { block_bits, shares } => {
                for (at, pixel) in pixels.iter_mut().enumerate() {
                    let block = block_of(at, stored_width, block_bits);
                    let [green_red, green_blue, red_blue, _] = shares[block].to_le_bytes();
                    let [blue, green, red, alpha] = pixel.to_le_bytes();
                    let red = red.wrapping_add(share(green_red, green));
                    *pixel = Argb::from_le_bytes([blue.wrapping_add(share(green_blue, green)).wrapping_add(share(red_blue, red)), green, red, alpha]);
                }
            }
            Change::Colors { colors, bits } => {
                pixels = (0..width * height)
                    .map(|at| {
                        let (x, y) = (at % width, at / width);
                        let packed = pixels[y * stored_width + (x >> bits)] >> 8 & 255;
                        let place = x & ((1 << bits) - 1);
                        colors[(packed >> (place * (8 >> bits)) & ((1 << (8 >> bits)) - 1)) as usize]
                    })
                    .collect();
            }
        }
    }
    if !has_alpha {
        assert!(pixels.iter().all(|pixel| pixel >> 24 == 255));
    }
    ((width, height), pixels)
}
