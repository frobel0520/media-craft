//! Splits sound into 576 frequency lines per granule: 32 bands first, then a cosine transform inside each band.

use std::f64::consts::PI;

use super::tables::{ALIAS, LOW_PASS};

pub const BANDS: usize = 32;
/// Samples each band gets per granule.
pub const SLOTS: usize = 18;
pub const GRANULE: usize = BANDS * SLOTS;
const TAPS: usize = 512;

/// How a granule is cut into transforms. `Start` and `Stop` join long and short ones without a gap.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Block {
    #[default]
    Long,
    Start,
    Short,
    Stop,
}

/// One granule of band samples, ordered by slot, then band.
pub type BandSamples = [[f32; BANDS]; SLOTS];

/// Shape of the window over the samples a long transform covers.
pub fn long_window(block: Block, at: usize) -> f64 {
    let wide = (PI / 36.0 * (at as f64 + 0.5)).sin();
    let steep = |at: usize| (PI / 12.0 * (at as f64 + 0.5)).sin();
    match (block, at) {
        (Block::Start, 0..18) | (Block::Stop, 18..36) | (Block::Long | Block::Short, _) => wide,
        (Block::Start, 18..24) | (Block::Stop, 12..18) => 1.0,
        (Block::Start, 24..30) => steep(at - 18),
        (Block::Stop, 6..12) => steep(at - 6),
        _ => 0.0,
    }
}

/// The coefficient of the low-pass filter at `at`, before the change of sign every 64 samples.
pub fn low_pass(at: usize) -> f64 {
    f64::from(LOW_PASS[at.min(TAPS - at)]) / 65536.0
}

/// Scale and cross share of the rotations between bands.
pub fn alias() -> [(f32, f32); 8] {
    ALIAS.map(|value| {
        let scale = 1.0 / (1.0 + value * value).sqrt();
        (scale as f32, (value * scale) as f32)
    })
}

/// The cosine and window tables, shared by all channels.
pub struct Tables {
    window: Vec<f32>,
    /// By input, then band; the first half for the even inputs, the second for the odd ones.
    matrix: [[f32; BANDS / 2]; BANDS],
    long_windows: [[f32; 2 * SLOTS]; 4],
    long: [[f32; SLOTS]; SLOTS],
    short_window: [f32; 12],
    short: [[f32; 6]; 6],
    alias: [(f32, f32); 8],
}

/// Cosine transform of type IV, scaled by 2 / size.
fn cosines<const N: usize>() -> [[f32; N]; N] {
    let size = N as f64;
    core::array::from_fn(|at| core::array::from_fn(|line| (2.0 / size * (PI / size * (at as f64 + 0.5) * (line as f64 + 0.5)).cos()) as f32))
}

/// Adds every row, multiplied by its input, so that all outputs grow side by side.
fn blend<const IN: usize, const OUT: usize>(inputs: &[f32; IN], rows: &[[f32; OUT]]) -> [f32; OUT] {
    let mut output = [0.0; OUT];
    for (input, row) in inputs.iter().zip(rows) {
        for (sum, weight) in output.iter_mut().zip(row) {
            *sum += input * weight;
        }
    }
    output
}

/// Cosine transform of `2 * N` windowed samples: the samples fold into `N`, because the cosines are symmetric.
fn fold<const N: usize>(rows: &[[f32; N]; N], sample: impl Fn(usize) -> f32) -> [f32; N] {
    let half = N / 2;
    let folded: [f32; N] = core::array::from_fn(|at| {
        if at < half { -sample(3 * half - 1 - at) - sample(3 * half + at) } else { sample(at - half) - sample(3 * half - 1 - at) }
    });
    blend(&folded, rows)
}

impl Tables {
    pub fn new() -> Self {
        Self {
            window: (0..TAPS).map(|at| (if (at / 64) % 2 == 0 { low_pass(at) } else { -low_pass(at) } / BANDS as f64) as f32).collect(),
            matrix: core::array::from_fn(|row| {
                let input = if row < BANDS / 2 { 2 * row } else { 2 * row - BANDS + 1 };
                core::array::from_fn(|band| (((2 * band + 1) * input) as f64 * PI / 64.0).cos() as f32)
            }),
            long_windows: [Block::Long, Block::Start, Block::Short, Block::Stop].map(|block| core::array::from_fn(|at| long_window(block, at) as f32)),
            long: cosines(),
            short_window: core::array::from_fn(|at| (PI / 12.0 * (at as f64 + 0.5)).sin() as f32),
            short: cosines(),
            alias: alias(),
        }
    }
}

/// The first step for one channel.
pub struct Polyphase {
    /// The samples still inside the filter, oldest first, with room for one more granule.
    history: Vec<f32>,
}

impl Polyphase {
    pub fn new() -> Self {
        Self { history: vec![0.0; TAPS - BANDS + GRANULE] }
    }

    pub fn run(&mut self, tables: &Tables, samples: &[f32]) -> BandSamples {
        let kept = TAPS - BANDS;
        self.history[kept..].copy_from_slice(&samples[..GRANULE]);
        let mut output = [[0.0; BANDS]; SLOTS];
        for (slot, row) in output.iter_mut().enumerate() {
            // Newest sample first.
            let recent = self.history[slot * BANDS..slot * BANDS + TAPS].rchunks_exact(2 * BANDS);
            let mut sums = [0.0f32; 2 * BANDS];
            for (part, weights) in recent.zip(tables.window.as_chunks::<{ 2 * BANDS }>().0) {
                for ((sum, sample), weight) in sums.iter_mut().zip(part.iter().rev()).zip(weights) {
                    *sum += sample * weight;
                }
            }
            // The cosines are symmetric around input 16 and, with the sign turned, around input 48.
            let folded = |at: usize| match at {
                0 => sums[16],
                1..=16 => sums[16 + at] + sums[16 - at],
                _ => sums[16 + at] - sums[80 - at],
            };
            let half = BANDS / 2;
            let even: [f32; BANDS / 2] = core::array::from_fn(|at| folded(2 * at));
            let odd: [f32; BANDS / 2] = core::array::from_fn(|at| folded(2 * at + 1));
            let (even, odd) = (blend(&even, &tables.matrix[..half]), blend(&odd, &tables.matrix[half..]));
            for band in 0..half {
                row[band] = even[band] + odd[band];
                row[BANDS - 1 - band] = even[band] - odd[band];
            }
            if slot % 2 == 1 {
                // Every other band comes out mirrored in frequency.
                row.iter_mut().skip(1).step_by(2).for_each(|value| *value = -*value);
            }
        }
        self.history.copy_within(GRANULE.., 0);
        output
    }
}

/// The second step: two neighbouring granules become 576 lines. Short blocks are ordered by line, then window.
pub fn transform(tables: &Tables, before: &BandSamples, now: &BandSamples, block: Block) -> [f32; GRANULE] {
    let mut lines = [0.0; GRANULE];
    for (band, output) in lines.as_chunks_mut::<SLOTS>().0.iter_mut().enumerate() {
        let samples: [f32; 2 * SLOTS] = core::array::from_fn(|at| if at < SLOTS { before[at][band] } else { now[at - SLOTS][band] });
        if block == Block::Short {
            for window in 0..3 {
                let part = fold(&tables.short, |at| samples[6 + 6 * window + at] * tables.short_window[at]);
                for (line, value) in part.into_iter().enumerate() {
                    output[3 * line + window] = value;
                }
            }
        } else {
            let window = &tables.long_windows[block as usize];
            output.copy_from_slice(&fold(&tables.long, |at| samples[at] * window[at]));
        }
    }
    if block != Block::Short {
        for edge in (SLOTS..GRANULE).step_by(SLOTS) {
            for (at, (scale, cross)) in tables.alias.iter().enumerate() {
                let (low, high) = (lines[edge - 1 - at], lines[edge + at]);
                lines[edge - 1 - at] = low * scale + high * cross;
                lines[edge + at] = high * scale - low * cross;
            }
        }
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::super::decode::restore;
    use super::*;

    #[test]
    fn gives_back_what_went_in() {
        use Block::{Long, Short, Start, Stop};
        let mut state = 1u32;
        let sound: Vec<f32> = (0..GRANULE * 14)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (state >> 16) as f32 / 65536.0 - 0.5
            })
            .collect();
        let tables = Tables::new();
        let mut filter = Polyphase::new();
        let mut before = [[0.0; BANDS]; SLOTS];
        let mut granules = Vec::new();
        for (part, block) in sound.chunks(GRANULE).zip([Long, Long, Start, Short, Short, Stop, Long, Start, Short, Stop, Start, Short, Stop, Long]) {
            let now = filter.run(&tables, part);
            granules.push((transform(&tables, &before, &now, block), block));
            before = now;
        }
        let restored = restore(&granules);
        const DELAY: usize = GRANULE + 481;
        let (mut noise, mut signal) = (0.0, 0.0);
        for (at, value) in restored.iter().enumerate().skip(DELAY) {
            noise += f64::from(value - sound[at - DELAY]).powi(2);
            signal += f64::from(sound[at - DELAY]).powi(2);
        }
        let ratio = 10.0 * (signal / noise).log10();
        // The filter in the standard allows no more than 84 dB for white noise, its values being rounded to 1/65536.
        assert!(ratio > 80.0, "{ratio} dB");
    }
}
