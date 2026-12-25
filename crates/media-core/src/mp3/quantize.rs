//! Turns frequency lines into whole numbers, with step sizes that keep the noise of all bands equally well hidden.

use super::filterbank::{Block, GRANULE};
use super::huffman::{Coder, Layout, Regions, LARGEST};
use super::tables::{BOOST, FACTOR_BITS};

/// `global_gain` at which a step is one.
const UNIT_GAIN: i32 = 210;
/// Added before rounding down; the standard's value, a bit under a half because the steps grow.
const ROUNDING: f32 = 0.4054;
/// Offsets are counted in quarter decibels.
pub const FINEST: i32 = -160;
pub const COARSEST: i32 = 400;
/// Close enough to the best offset; bits left over go to later frames.
const CLOSE: i32 = 2;
/// Share of a band's energy up to which noise grows freely.
const MOST_NOISE: f32 = 0.25;
/// Largest size of one granule of one channel; its length field has twelve bits.
pub const LARGEST_PART: u32 = 4095;

pub struct Powers {
    /// n^(4/3)
    grown: Vec<f32>,
    /// By gain: the step, and what a line to the power of 3/4 is multiplied with.
    steps: Vec<(f32, f32)>,
}

impl Powers {
    pub fn new() -> Self {
        Self {
            grown: (0..=u32::from(LARGEST) + 1).map(|value| f64::from(value).powf(4.0 / 3.0) as f32).collect(),
            steps: (0..256)
                .map(|gain| {
                    let power = f64::from(gain - UNIT_GAIN) / 4.0;
                    (power.exp2() as f32, (-0.75 * power).exp2() as f32)
                })
                .collect(),
        }
    }
}

/// One granule of one channel, ready to be written down.
pub struct Item {
    lines: [f32; GRANULE],
    /// Every line without its sign, to the power of 3/4.
    shrunk: [f32; GRANULE],
    /// First line of each band, then the end. Short blocks have three bands, one per window, for each width.
    pub edges: Vec<usize>,
    pub block: Block,
    pub regions: Regions,
    energy: Vec<f32>,
    allowed: Vec<f32>,
    /// Noise by band and gain, as far as it was needed.
    noise: Vec<f32>,
}

/// The step sizes of an item.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Steps {
    pub gain: u8,
    pub window_gain: [u8; 3],
    pub factors: Vec<u8>,
    pub coarse: bool,
    pub boost: bool,
    /// Position in `FACTOR_BITS`.
    pub widths: u8,
    pub factor_bits: u32,
    /// The gain that results for each band; none where the band is left out.
    gains: Vec<Option<u8>>,
}

/// An item with its numbers.
#[derive(Clone)]
pub struct Coded {
    pub steps: Steps,
    pub values: Box<[u16; GRANULE]>,
    pub layout: Layout,
}

impl Coded {
    pub fn bits(&self) -> u32 {
        self.steps.factor_bits + self.layout.bits
    }
}

impl Item {
    pub fn new(lines: [f32; GRANULE], edges: Vec<usize>, block: Block, regions: Regions, allowed: Vec<f32>) -> Self {
        let bands = edges.len() - 1;
        Self {
            shrunk: core::array::from_fn(|at| {
                let root = lines[at].abs().sqrt();
                root * root.sqrt()
            }),
            energy: edges.windows(2).map(|edge| lines[edge[0]..edge[1]].iter().map(|line| line * line).sum()).collect(),
            lines,
            edges,
            block,
            regions,
            allowed,
            noise: vec![f32::NAN; bands * 256],
        }
    }

    /// The same granule as what both channels share and how they differ.
    pub fn middle_and_side(left: &Self, right: &Self) -> [Self; 2] {
        let allowed: Vec<f32> = left.allowed.iter().zip(&right.allowed).map(|(a, b)| a.min(*b)).collect();
        let half = std::f32::consts::FRAC_1_SQRT_2;
        let mix = |sign: f32| core::array::from_fn(|at| (left.lines[at] + sign * right.lines[at]) * half);
        [mix(1.0), mix(-1.0)].map(|lines| Self::new(lines, left.edges.clone(), left.block, left.regions, allowed.clone()))
    }

    /// How many bands use the first of the two factor widths.
    pub fn low_bands(&self) -> usize {
        if self.block == Block::Short { 18 } else { 11 }
    }

    pub fn negative(&self, line: usize) -> bool {
        self.lines[line] < 0.0
    }

    /// Bits a plain estimate gives to these lines: more, the further they stick out over the allowed noise.
    pub fn effort(&self) -> f32 {
        let widths = self.edges.windows(2).map(|edge| (edge[1] - edge[0]) as f32);
        self.energy.iter().zip(&self.allowed).zip(widths).map(|((energy, allowed), width)| width * (1.0 + energy / allowed).log2()).sum()
    }

    fn noise(&mut self, powers: &Powers, band: usize, gain: u8) -> f32 {
        let slot = band * 256 + usize::from(gain);
        if self.noise[slot].is_nan() {
            let (step, shrink) = powers.steps[usize::from(gain)];
            let range = self.edges[band]..self.edges[band + 1];
            self.noise[slot] = self.lines[range.clone()]
                .iter()
                .zip(&self.shrunk[range])
                .map(|(line, shrunk)| {
                    let value = ((shrunk * shrink + ROUNDING) as usize).min(usize::from(LARGEST));
                    let gone = line.abs() - powers.grown[value] * step;
                    gone * gone
                })
                .sum();
        }
        self.noise[slot]
    }

    /// The coarsest gain that keeps the noise of a band within `limit`; none if the band can be left out.
    fn coarsest(&mut self, powers: &Powers, band: usize, limit: f32) -> Option<u8> {
        if self.energy[band] <= limit {
            return None;
        }
        // An even spread of the error over a step s gives s²/12 per line, for lines near one step.
        let width = (self.edges[band + 1] - self.edges[band]) as f32;
        let guess = UNIT_GAIN as f32 + 2.0 * (12.0 * limit / width).log2();
        let mut gain = guess.clamp(1.0, 254.0) as u8;
        if self.noise(powers, band, gain) > limit {
            while gain > 0 && self.noise(powers, band, gain) > limit {
                gain -= 1;
            }
        } else {
            while gain < 255 && self.noise(powers, band, gain + 1) <= limit {
                gain += 1;
            }
        }
        Some(gain)
    }

    /// Chooses the step sizes for noise that lies `offset` quarter decibels above what is allowed.
    fn steps(&mut self, powers: &Powers, offset: i32) -> Steps {
        let bands = self.energy.len();
        let factor = 10f32.powf(offset as f32 / 40.0);
        let mut wanted: Vec<Option<u8>> = Vec::with_capacity(bands);
        for band in 0..bands {
            let mut limit = self.allowed[band] * factor;
            let share = limit / self.energy[band];
            if share > MOST_NOISE && self.allowed[band] < self.energy[band] {
                // A band that can be heard should not vanish as soon as bits run short.
                limit = self.energy[band] * MOST_NOISE * (share / MOST_NOISE).sqrt().sqrt();
            }
            wanted.push(self.coarsest(powers, band, limit));
        }
        // The top band (or its three windows) has no factor and gets the common gain.
        let short = self.block == Block::Short;
        let own = bands - if short { 3 } else { 1 };
        let Some(gain) = wanted[..own].iter().flatten().max().or(wanted[own..].iter().flatten().min()).copied() else {
            return Steps { factors: vec![0; own], gains: vec![None; bands], ..Steps::default() };
        };
        let mut gain = i32::from(gain);
        let lead = |band: usize, gain: i32, windows: &[u8; 3]| {
            wanted[band].map(|wanted| gain - if short { 8 * i32::from(windows[band % 3]) } else { 0 } - i32::from(wanted))
        };
        let mut windows = [0u8; 3];
        if short {
            for (window, value) in windows.iter_mut().enumerate() {
                let highest = wanted[..own].iter().skip(window).step_by(3).flatten().max().map_or(gain, |wanted| i32::from(*wanted));
                *value = ((gain - highest) / 8).clamp(0, 7) as u8;
            }
        }
        let low = self.low_bands();
        let most = |band: usize| if band < low { 15 } else { 7 };
        let mut boost = false;
        let mut coarse = false;
        let factor_for = |lead: i32, size: i32| ((lead + size / 2) / size).max(0);
        if (0..own).any(|band| lead(band, gain, &windows).is_some_and(|lead| factor_for(lead, 2) > most(band))) {
            coarse = true;
            // Whatever even coarse factors cannot reach lowers the common gain.
            let over = (0..own).filter_map(|band| Some(factor_for(lead(band, gain, &windows)?, 4) - most(band))).max().unwrap_or(0);
            gain -= 4 * over.max(0);
        }
        let size = if coarse { 4 } else { 2 };
        let mut factors: Vec<u8> =
            (0..own).map(|band| lead(band, gain, &windows).map_or(0, |lead| factor_for(lead, size).min(most(band))) as u8).collect();
        if !short {
            let raised = |band: usize| factors[band] >= BOOST[band] || wanted[band].is_none();
            if (11..own).all(raised) && (11..own).any(|band| factors[band] > 0 && wanted[band].is_some()) {
                boost = true;
                for (factor, less) in factors.iter_mut().zip(BOOST) {
                    *factor = factor.saturating_sub(less);
                }
            }
        }
        let highest = |factors: &[u8]| factors.iter().copied().max().unwrap_or(0);
        let need = (highest(&factors[..low]), highest(&factors[low..]));
        let counts = (low as u32, (own - low) as u32);
        let (factor_bits, widths) = FACTOR_BITS
            .iter()
            .enumerate()
            .filter(|(_, bits)| need.0 < 1 << bits.0 && need.1 < 1 << bits.1)
            .map(|(at, bits)| (counts.0 * u32::from(bits.0) + counts.1 * u32::from(bits.1), at as u8))
            .min()
            .unwrap_or((u32::MAX, 0));
        let gains = (0..bands)
            .map(|band| {
                wanted[band]?;
                let window = if short { 8 * i32::from(windows[band % 3]) } else { 0 };
                let own = factors.get(band).map_or(0, |factor| i32::from(*factor) + if boost { i32::from(BOOST[band]) } else { 0 });
                Some((gain - window - size * own).clamp(0, 255) as u8)
            })
            .collect();
        Steps { gain: gain as u8, window_gain: windows, factors, coarse, boost, widths, factor_bits, gains }
    }

    pub fn code(&mut self, powers: &Powers, coder: &Coder, offset: i32) -> Coded {
        let steps = self.steps(powers, offset);
        let mut values = Box::new([0u16; GRANULE]);
        for (band, gain) in steps.gains.iter().enumerate() {
            if let Some(gain) = gain {
                let shrink = powers.steps[usize::from(*gain)].1;
                let range = self.edges[band]..self.edges[band + 1];
                for (value, shrunk) in values[range.clone()].iter_mut().zip(&self.shrunk[range]) {
                    *value = ((shrunk * shrink + ROUNDING) as u16).min(LARGEST);
                }
            }
        }
        let layout = coder.plan(&values, &self.edges, self.regions);
        Coded { steps, values, layout }
    }
}

/// Codes all items of a frame with the same offset, close to the lowest one that fits in `room` bits.
/// `first` is the result for the offset `guess`.
pub fn fit(items: &mut [Item], powers: &Powers, coder: &Coder, room: u32, guess: i32, first: Vec<Coded>) -> (Vec<Coded>, i32) {
    let judge = |coded: Vec<Coded>| -> (Vec<Coded>, bool) {
        let fits = coded.iter().map(Coded::bits).sum::<u32>() <= room && coded.iter().all(|part| part.bits() <= LARGEST_PART);
        (coded, fits)
    };
    let mut all = |offset: i32| judge(items.iter_mut().map(|item| item.code(powers, coder, offset)).collect());
    // Steps away from the guess grow until the answer lies between two tries.
    let mut best = judge(first);
    let mut at = guess;
    let mut stride = 4;
    if best.1 {
        let mut low = FINEST - 1;
        while at > FINEST {
            let next = (at - stride).max(FINEST);
            let tried = all(next);
            if !tried.1 {
                low = next;
                break;
            }
            (best, at) = (tried, next);
            stride *= 2;
        }
        while at - low > CLOSE {
            let next = low + (at - low) / 2;
            let tried = all(next);
            if tried.1 { (best, at) = (tried, next) } else { low = next }
        }
        return (best.0, at);
    }
    let mut low = at;
    loop {
        at = (low + stride).min(COARSEST);
        best = all(at);
        if best.1 || at == COARSEST {
            break;
        }
        low = at;
        stride *= 2;
    }
    while at - low > CLOSE {
        let next = low + (at - low) / 2;
        let tried = all(next);
        if tried.1 { (best, at) = (tried, next) } else { low = next }
    }
    (best.0, at)
}
