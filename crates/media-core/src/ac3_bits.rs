//! How many bits each AC-3 frequency value was given (ATSC A/52, section 7.2).
//!
//! The encoder never sends this. Both sides work it out from the exponents with the same whole-number
//! model of hearing, so one wrong step makes the rest of the frame unreadable.

/// Bands follow the ear: single values at the bottom, up to 24 values at the top.
const BANDS: usize = 50;
const BAND_START: [usize; BANDS + 1] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 31, 34, 37, 40, 43, 46,
    49, 55, 61, 67, 73, 79, 85, 97, 109, 121, 133, 157, 181, 205, 229, 253,
];

const SLOW_DECAY: [i32; 4] = [0x0f, 0x11, 0x13, 0x15];
const FAST_DECAY: [i32; 4] = [0x3f, 0x53, 0x67, 0x7b];
const SLOW_GAIN: [i32; 4] = [0x540, 0x4d8, 0x478, 0x410];
const KNEE: [i32; 4] = [0x000, 0x700, 0x900, 0xb00];
const FLOOR: [i32; 8] = [0x2f0, 0x2b0, 0x270, 0x230, 0x1f0, 0x170, 0x0f0, -0x800];

/// Quietest sound people hear in each band, for 48, 44.1 and 32 kHz.
const HEARING: [[u16; BANDS]; 3] = [
    [
        0x4d0, 0x4d0, 0x440, 0x400, 0x3e0, 0x3c0, 0x3b0, 0x3b0, 0x3a0, 0x3a0, 0x3a0, 0x3a0, 0x3a0, 0x390, 0x390, 0x390, 0x380,
        0x380, 0x370, 0x370, 0x360, 0x360, 0x350, 0x350, 0x340, 0x340, 0x330, 0x320, 0x310, 0x300, 0x2f0, 0x2f0, 0x2f0, 0x2f0,
        0x300, 0x310, 0x340, 0x390, 0x3e0, 0x420, 0x460, 0x490, 0x4a0, 0x460, 0x440, 0x440, 0x520, 0x800, 0x840, 0x840,
    ],
    [
        0x4f0, 0x4f0, 0x460, 0x410, 0x3e0, 0x3d0, 0x3c0, 0x3b0, 0x3b0, 0x3a0, 0x3a0, 0x3a0, 0x3a0, 0x3a0, 0x390, 0x390, 0x390,
        0x380, 0x380, 0x380, 0x370, 0x370, 0x360, 0x360, 0x350, 0x350, 0x340, 0x340, 0x320, 0x310, 0x300, 0x2f0, 0x2f0, 0x2f0,
        0x2f0, 0x300, 0x320, 0x350, 0x390, 0x3e0, 0x420, 0x450, 0x4a0, 0x490, 0x460, 0x440, 0x480, 0x630, 0x840, 0x840,
    ],
    [
        0x580, 0x580, 0x4b0, 0x450, 0x420, 0x3f0, 0x3e0, 0x3d0, 0x3c0, 0x3b0, 0x3b0, 0x3b0, 0x3a0, 0x3a0, 0x3a0, 0x3a0, 0x3a0,
        0x3a0, 0x3a0, 0x3a0, 0x390, 0x390, 0x390, 0x390, 0x380, 0x380, 0x380, 0x370, 0x360, 0x350, 0x340, 0x330, 0x320, 0x310,
        0x300, 0x2f0, 0x2f0, 0x2f0, 0x300, 0x310, 0x330, 0x350, 0x3c0, 0x410, 0x470, 0x4a0, 0x460, 0x440, 0x450, 0x4e0,
    ],
];

/// Room above the mask, in steps of 1.5 dB, to the number of a quantizer.
const QUANTIZER: [u8; 64] = [
    0, 1, 1, 1, 1, 1, 2, 2, 3, 3, 3, 4, 4, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7, 8, 8, 8, 8, 9, 9, 9, 9, 10, 10, 10, 10, 11, 11, 11, 11, 12, 12,
    12, 12, 13, 13, 13, 13, 14, 14, 14, 14, 14, 14, 14, 14, 15, 15, 15, 15, 15, 15, 15, 15, 15,
];

/// Settings shared by every channel, as the codes in the stream.
#[derive(Clone, Copy, Default)]
pub struct Model {
    pub slow_decay: usize,
    pub fast_decay: usize,
    pub slow_gain: usize,
    pub knee: usize,
    pub floor: usize,
    /// 0, 1, 2 for 48, 44.1 and 32 kHz.
    pub rate: usize,
}

/// Corrections the encoder can send on top of the model: bands to skip, bands to change, and by how much.
#[derive(Clone, Copy, Default)]
pub struct Correction {
    pub count: usize,
    pub segments: [(u8, u8, u8); 8],
}

#[derive(Clone, Copy)]
pub struct Channel<'a> {
    pub exponents: &'a [u8],
    pub start: usize,
    pub end: usize,
    pub fast_gain: usize,
    /// Quality offset: higher leaves more bits above the mask.
    pub snr: i32,
    /// Where the two leaks start; only the coupling channel sends them.
    pub leaks: (i32, i32),
    pub correction: &'a Correction,
}

pub struct Allocator {
    band_of: [u8; 256],
    /// What adding two levels gives on top of the louder one, by half their distance.
    louder: [u8; 256],
}

impl Default for Allocator {
    fn default() -> Self {
        Self::new()
    }
}

impl Allocator {
    pub fn new() -> Self {
        // One step is 6/128 dB.
        let step = 6.0f64 / 128.0;
        Self {
            band_of: core::array::from_fn(|bin| BAND_START[1..BANDS].iter().filter(|start| **start <= bin).count() as u8),
            louder: core::array::from_fn(|half| (10.0 * (1.0 + 10f64.powf(-2.0 * half as f64 * step / 10.0)).log10() / step) as u8),
        }
    }

    fn add(&self, a: i32, b: i32) -> i32 {
        a.max(b) + i32::from(self.louder[((a - b).abs() >> 1).min(255) as usize])
    }

    /// Fills `out[start..end]` with the quantizer of every value.
    pub fn run(&self, model: Model, channel: Channel<'_>, out: &mut [u8]) {
        let Channel { exponents, start, end, correction, .. } = channel;
        let mut level = [0i32; 256];
        for (level, exponent) in level[start..end].iter_mut().zip(&exponents[start..end]) {
            *level = 3072 - (i32::from(*exponent) << 7);
        }
        let first = usize::from(self.band_of[start]);
        let last = usize::from(self.band_of[end - 1]) + 1;
        let mut bands = [0i32; BANDS + 1];
        for band in first..last {
            let values = &level[BAND_START[band].max(start)..BAND_START[band + 1].min(end)];
            bands[band] = values[1..].iter().fold(values[0], |sum, value| self.add(sum, *value));
        }

        let mut mask = excite(model, channel, &bands, first, last);
        let knee = KNEE[model.knee];
        for band in first..last {
            if bands[band] < knee {
                mask[band] += (knee - bands[band]) >> 2;
            }
            mask[band] = mask[band].max(i32::from(HEARING[model.rate][band]));
        }
        let mut band = first;
        for (skip, length, code) in &correction.segments[..correction.count] {
            band += usize::from(*skip);
            let change = (i32::from(*code) - if *code >= 4 { 3 } else { 4 }) * 128;
            for value in mask.iter_mut().skip(band).take(usize::from(*length)) {
                *value += change;
            }
            band += usize::from(*length);
        }

        let floor = FLOOR[model.floor];
        for band in first..last {
            let limit = ((mask[band] - channel.snr - floor).max(0) & 0x1fe0) + floor;
            for bin in BAND_START[band].max(start)..BAND_START[band + 1].min(end) {
                out[bin] = QUANTIZER[((level[bin] - limit) >> 5).clamp(0, 63) as usize];
            }
        }
    }
}

/// How far each band hides the ones above it: one leak that fades fast and one that fades slowly.
fn excite(model: Model, channel: Channel<'_>, bands: &[i32; BANDS + 1], first: usize, last: usize) -> [i32; BANDS] {
    let (fast_gain, slow_gain) = (((channel.fast_gain as i32) + 1) << 7, SLOW_GAIN[model.slow_gain]);
    let (fast_decay, slow_decay) = (FAST_DECAY[model.fast_decay], SLOW_DECAY[model.slow_decay]);
    let (mut fast, mut slow) = channel.leaks;
    let mut out = [0i32; BANDS];
    let mut begin = first;
    if first == 0 {
        // The low-frequency channel ends at band 7, so its last band has no neighbour to compare with.
        let has_next = |band: usize| last != 7 || band != 6;
        let mut low = 0;
        for band in 0..2 {
            low = steep_rise(low, bands[band], bands[band + 1], band);
            out[band] = bands[band] - fast_gain - low;
        }
        begin = 7;
        for band in 2..7 {
            if has_next(band) {
                low = steep_rise(low, bands[band], bands[band + 1], band);
            }
            fast = bands[band] - fast_gain;
            slow = bands[band] - slow_gain;
            out[band] = fast - low;
            if has_next(band) && bands[band] <= bands[band + 1] {
                begin = band + 1;
                break;
            }
        }
        for band in begin..last.min(22) {
            if has_next(band) {
                low = steep_rise(low, bands[band], bands[band + 1], band);
            }
            fast = (fast - fast_decay).max(bands[band] - fast_gain);
            slow = (slow - slow_decay).max(bands[band] - slow_gain);
            out[band] = (fast - low).max(slow);
        }
        begin = begin.max(22);
    }
    for band in begin..last {
        fast = (fast - fast_decay).max(bands[band] - fast_gain);
        slow = (slow - slow_decay).max(bands[band] - slow_gain);
        out[band] = fast.max(slow);
    }
    out
}

/// Extra accuracy at the bottom when the next band is exactly 12 dB louder.
fn steep_rise(low: i32, here: i32, next: i32, band: usize) -> i32 {
    if band >= 20 {
        return (low - 128).max(0);
    }
    if here + 256 == next {
        return if band < 7 { 384 } else { 320 };
    }
    if here > next { (low - 64).max(0) } else { low }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bands_and_level_table_follow_the_standard() {
        let allocator = Allocator::new();
        assert_eq!([0, 27, 28, 30, 31, 48, 49, 252].map(|bin: usize| allocator.band_of[bin]), [0, 27, 28, 28, 29, 34, 35, 49]);
        // Two equal levels are 3 dB louder together, which is 64 steps.
        assert_eq!(allocator.louder[..14], [64, 63, 62, 61, 60, 59, 58, 57, 56, 55, 54, 53, 52, 52]);
        assert_eq!([64, 128, 209, 210, 255].map(|half: usize| allocator.louder[half]), [20, 5, 1, 0, 0]);
    }

    #[test]
    fn a_loud_tone_gets_the_bits_and_hides_its_neighbours() {
        let mut exponents = [24u8; 256];
        exponents[40] = 0;
        let mut out = [0u8; 256];
        let model = Model { slow_decay: 2, fast_decay: 1, slow_gain: 1, knee: 2, floor: 7, rate: 0 };
        let channel =
            Channel { exponents: &exponents, start: 0, end: 253, fast_gain: 4, snr: 0, leaks: (0, 0), correction: &Correction::default() };
        Allocator::new().run(model, channel, &mut out);
        assert!(out[40] >= 6, "{}", out[40]);
        assert!(out[..253].iter().enumerate().all(|(bin, bits)| bin == 40 || *bits == 0));
    }
}
