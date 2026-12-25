//! A small decoder that follows the standard word for word, so that tests can check the encoder's files.

use std::collections::HashMap;
use std::f64::consts::PI;

use super::filterbank::{alias, long_window, low_pass, Block, BANDS, GRANULE, SLOTS};
use super::tables::{BITRATES, BOOST, EXTRA_BITS, FACTOR_BITS, LONG_BANDS, PAIR_TABLES, QUADS, RATES, SHORT_BANDS};

/// Code words by length and value.
type Words<T> = HashMap<(usize, usize), T>;

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn take(&mut self, count: usize) -> usize {
        (0..count).fold(0, |value, _| {
            let bit = self.bytes.get(self.at / 8).map_or(0, |byte| byte >> (7 - self.at % 8) & 1);
            self.at += 1;
            value << 1 | usize::from(bit)
        })
    }

    fn word<T: Copy>(&mut self, words: &Words<T>) -> T {
        let (mut value, mut length) = (0, 0);
        loop {
            value = value << 1 | self.take(1);
            length += 1;
            if let Some(found) = words.get(&(length, value)) {
                return *found;
            }
            assert!(length < 24, "no such code");
        }
    }
}

#[derive(Default)]
struct Side {
    size: usize,
    pairs: usize,
    gain: i32,
    widths: usize,
    block: Block,
    tables: [usize; 3],
    regions: [usize; 2],
    window_gain: [i32; 3],
    boost: bool,
    coarse: bool,
    quad_table: usize,
}

pub struct Decoded {
    pub channels: Vec<Vec<f32>>,
    pub frames: usize,
    pub blocks: Vec<Block>,
    pub middle: usize,
}

/// Reads a whole file of frames; panics on anything the standard forbids.
pub fn decode(file: &[u8]) -> Decoded {
    let pairs: Vec<(usize, Words<(i32, i32)>)> = PAIR_TABLES
        .iter()
        .map(|(number, table)| {
            let words = (0..table.lengths.len())
                .map(|at| ((usize::from(table.lengths[at]), usize::from(table.codes[at])), ((at / table.size) as i32, (at % table.size) as i32)));
            (usize::from(*number), words.collect())
        })
        .collect();
    let quads: Vec<Words<usize>> =
        QUADS.iter().map(|table| table.iter().enumerate().map(|(at, (code, length))| ((usize::from(*length), usize::from(*code)), at)).collect()).collect();
    let mut main: Vec<u8> = Vec::new();
    let mut granules: Vec<Vec<([f32; GRANULE], Block)>> = Vec::new();
    let (mut frames, mut middle, mut from) = (0, 0, 0);
    while from < file.len() {
        let mut head = Reader { bytes: &file[from..], at: 0 };
        assert_eq!(head.take(16), 0xfffb, "frame {frames}");
        let kbps = BITRATES[head.take(4) - 1] as usize;
        let rate_code = head.take(2);
        let rate = RATES[rate_code] as usize;
        let size = 144_000 * kbps / rate + head.take(1);
        head.take(1);
        let count = if head.take(2) == 3 { 1 } else { 2 };
        let shared = head.take(2) == 2;
        middle += usize::from(shared);
        assert_eq!(head.take(4), 0);
        granules.resize(count, Vec::new());
        let begin = head.take(9);
        head.take(if count == 1 { 5 } else { 3 });
        assert_eq!(head.take(4 * count), 0);
        let sides: Vec<Side> = (0..2 * count)
            .map(|_| {
                let mut side = Side { size: head.take(12), pairs: head.take(9), gain: head.take(8) as i32, widths: head.take(4), ..Side::default() };
                assert!(side.pairs <= GRANULE / 2);
                if head.take(1) == 1 {
                    side.block = [Block::Long, Block::Start, Block::Short, Block::Stop][head.take(2)];
                    assert_ne!(side.block, Block::Long);
                    assert_eq!(head.take(1), 0);
                    side.tables = [head.take(5), head.take(5), 0];
                    side.window_gain = core::array::from_fn(|_| head.take(3) as i32);
                } else {
                    side.tables = core::array::from_fn(|_| head.take(5));
                    side.regions = [head.take(4), head.take(3)];
                }
                side.boost = head.take(1) == 1;
                side.coarse = head.take(1) == 1;
                side.quad_table = head.take(1);
                side
            })
            .collect();
        assert_eq!(head.at % 8, 0);
        let start = main.len().checked_sub(begin).expect("reaches back too far");
        main.extend(&file[from + head.at / 8..from + size]);
        from += size;
        frames += 1;
        let mut reader = Reader { bytes: &main, at: start * 8 };
        let mut lines: Vec<[f32; GRANULE]> = Vec::new();
        for side in &sides {
            let end = reader.at + side.size;
            assert!(end <= main.len() * 8, "main data is missing");
            let short = side.block == Block::Short;
            let widths: Vec<usize> = if short {
                SHORT_BANDS[rate_code].iter().flat_map(|width| [usize::from(*width); 3]).collect()
            } else {
                LONG_BANDS[rate_code].iter().map(|width| usize::from(*width)).collect()
            };
            let (low, own) = if short { (18, 36) } else { (11, 21) };
            let bits = FACTOR_BITS[side.widths];
            let mut factors: Vec<i32> = (0..own).map(|band| reader.take(usize::from(if band < low { bits.0 } else { bits.1 })) as i32).collect();
            factors.resize(widths.len(), 0);

            let mut values = [0i32; GRANULE];
            let edge = |bands: usize| widths[..bands.min(widths.len())].iter().sum::<usize>();
            let cuts = if side.block == Block::Long { [edge(side.regions[0] + 1), edge(side.regions[0] + side.regions[1] + 2)] } else { [36, GRANULE] };
            let mut at = 0;
            while at < 2 * side.pairs {
                let table = side.tables[usize::from(at >= cuts[0]) + usize::from(at >= cuts[1])];
                if table > 0 {
                    let (code, extra) = if table < 16 { (table, 0) } else { (table / 8 * 8, usize::from(EXTRA_BITS[table / 8 - 2][table % 8])) };
                    let words = &pairs.iter().find(|(number, _)| *number == code).expect("table").1;
                    let pair = reader.word(words);
                    for (offset, mut value) in [pair.0, pair.1].into_iter().enumerate() {
                        if value == 15 {
                            value += reader.take(extra) as i32;
                        }
                        values[at + offset] = if value > 0 && reader.take(1) == 1 { -value } else { value };
                    }
                }
                at += 2;
            }
            while reader.at < end {
                let quad = reader.word(&quads[side.quad_table]);
                for offset in 0..4 {
                    if quad >> (3 - offset) & 1 == 1 {
                        values[at + offset] = if reader.take(1) == 1 { -1 } else { 1 };
                    }
                }
                at += 4;
            }
            assert_eq!(reader.at, end, "granule is longer than it says");

            let mut output = [0.0f32; GRANULE];
            let mut line = 0;
            for (band, width) in widths.iter().enumerate() {
                let boost = if side.boost { i32::from(BOOST[band]) } else { 0 };
                let window = if short { 8 * side.window_gain[band % 3] } else { 0 };
                let power = side.gain - 210 - window - (if side.coarse { 4 } else { 2 }) * (factors[band] + boost);
                let step = (f64::from(power) / 4.0).exp2();
                for offset in 0..*width {
                    let value = f64::from(values[line + offset]);
                    let at = if short { 3 * (edge(band / 3 * 3) / 3 + offset) + band % 3 } else { line + offset };
                    output[at] = (value.signum() * value.abs().powf(4.0 / 3.0) * step) as f32;
                }
                line += width;
            }
            lines.push(output);
        }
        if shared {
            for pair in lines.as_chunks_mut::<2>().0 {
                let (left, right) = pair.split_at_mut(1);
                for (a, b) in left[0].iter_mut().zip(&mut right[0]) {
                    (*a, *b) = ((*a + *b) * std::f32::consts::FRAC_1_SQRT_2, (*a - *b) * std::f32::consts::FRAC_1_SQRT_2);
                }
            }
        }
        for (at, (lines, side)) in lines.into_iter().zip(&sides).enumerate() {
            granules[at % count].push((lines, side.block));
        }
    }
    Decoded {
        channels: granules.iter().map(|granules| restore(granules)).collect(),
        frames,
        blocks: granules.first().map(|granules| granules.iter().map(|(_, block)| *block).collect()).unwrap_or_default(),
        middle,
    }
}

/// What a decoder does with the lines, straight from the formulas in the standard.
pub fn restore(granules: &[([f32; GRANULE], Block)]) -> Vec<f32> {
    let turn = |size: usize, line: usize, at: usize| (PI / (4 * size) as f64 * (2 * at + 1 + size) as f64 * (2 * line + 1) as f64).cos();
    let long: Vec<Vec<Vec<f32>>> = [Block::Long, Block::Start, Block::Short, Block::Stop]
        .into_iter()
        .map(|block| (0..SLOTS).map(|line| (0..2 * SLOTS).map(|at| (long_window(block, at) * turn(SLOTS, line, at)) as f32).collect()).collect())
        .collect();
    let short: Vec<Vec<f32>> =
        (0..6).map(|line| (0..12).map(|at| ((PI / 12.0 * (at as f64 + 0.5)).sin() * turn(6, line, at)) as f32).collect()).collect();
    let spread: Vec<Vec<f32>> =
        (0..64).map(|at| (0..BANDS).map(|band| (((16 + at) * (2 * band + 1)) as f64 * PI / 64.0).cos() as f32).collect()).collect();
    let window = |at: usize| (if (at / 64).is_multiple_of(2) { low_pass(at) } else { -low_pass(at) }) as f32;
    let mut overlap = [[0.0f32; SLOTS]; BANDS];
    let mut line_up = vec![0.0f32; 1024];
    let mut sound = Vec::new();
    for (lines, block) in granules {
        let mut lines = *lines;
        if *block != Block::Short {
            for edge in (SLOTS..GRANULE).step_by(SLOTS) {
                for (at, (scale, cross)) in alias().iter().enumerate() {
                    let (low, high) = (lines[edge - 1 - at], lines[edge + at]);
                    lines[edge - 1 - at] = low * scale - high * cross;
                    lines[edge + at] = high * scale + low * cross;
                }
            }
        }
        let mut slots = [[0.0f32; BANDS]; SLOTS];
        for band in 0..BANDS {
            let input = &lines[band * SLOTS..(band + 1) * SLOTS];
            let mut output = [0.0f32; 2 * SLOTS];
            if *block == Block::Short {
                for (window, line) in (0..3).flat_map(|window| (0..6).map(move |line| (window, line))) {
                    for at in 0..12 {
                        output[6 + 6 * window + at] += short[line][at] * input[3 * line + window];
                    }
                }
            } else {
                for (weights, value) in long[*block as usize].iter().zip(input) {
                    for (sum, weight) in output.iter_mut().zip(weights) {
                        *sum += weight * value;
                    }
                }
            }
            for slot in 0..SLOTS {
                let value = output[slot] + overlap[band][slot];
                slots[slot][band] = if band % 2 == 1 && slot % 2 == 1 { -value } else { value };
                overlap[band][slot] = output[SLOTS + slot];
            }
        }
        for row in &slots {
            line_up.copy_within(..960, 64);
            for (value, weights) in line_up[..64].iter_mut().zip(&spread) {
                *value = weights.iter().zip(row).map(|(a, b)| a * b).sum();
            }
            for at in 0..BANDS {
                let parts = (0..8).map(|part| {
                    line_up[part * 128 + at] * window(part * 64 + at) + line_up[part * 128 + 96 + at] * window(part * 64 + 32 + at)
                });
                sound.push(parts.sum());
            }
        }
    }
    sound
}
