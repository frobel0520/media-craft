//! Finds the cheapest way to write down one granule of whole numbers, and writes it.

use super::filterbank::GRANULE;
use super::tables::{EXTRA_BITS, PAIR_TABLES, QUADS};

/// Largest number the format can hold.
pub const LARGEST: u16 = 15 + (1 << 13) - 1;
/// Numbers from here on need extra bits.
const ESCAPE: u16 = 15;
const TABLES: usize = PAIR_TABLES.len();

/// Collects bits, most significant first.
#[derive(Default)]
pub struct Bits {
    pub bytes: Vec<u8>,
    held: u64,
    count: u32,
}

impl Bits {
    pub fn put(&mut self, value: u32, count: u32) {
        self.held = self.held << count | u64::from(value);
        self.count += count;
        while self.count >= 8 {
            self.count -= 8;
            self.bytes.push((self.held >> self.count) as u8);
        }
    }

    /// Fills the last byte with zeros.
    pub fn align(&mut self) {
        if self.count > 0 {
            self.put(0, 8 - self.count);
        }
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.bytes.len() * 8 + self.count as usize
    }
}

/// How the numbers of a granule are divided over code tables.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Layout {
    pub bits: u32,
    /// Pairs written with the pair tables; after them come quads, then only zeros.
    pub pairs: usize,
    pub quads: usize,
    /// Bands in the first and second region, minus one.
    pub regions: [u8; 2],
    pub tables: [u8; 3],
    pub quad_table: u8,
}

/// Which bands the regions may be cut at.
#[derive(Clone, Copy)]
pub enum Regions {
    Free,
    /// Granules with other than plain long blocks: the first region ends at this line, the second takes the rest.
    Fixed(usize),
}

pub struct Coder {
    /// For each pair (capped at 15): its length in every table, 16 bits per table. The last lane counts the escapes.
    lengths: Vec<[u64; 4]>,
    first_escape: usize,
    /// For every largest number below 15: the range of tables made for it or for the next size up.
    fitting: [(usize, usize); ESCAPE as usize],
}

type Sums = [u64; 4];

fn lane(sums: &Sums, at: usize) -> u32 {
    (sums[at / 4] >> (16 * (at % 4)) & 0xffff) as u32
}

impl Coder {
    pub fn new() -> Self {
        let lengths = (0..256)
            .map(|pair| {
                let (x, y) = (pair >> 4, pair & 15);
                let mut lanes = [0u64; 4];
                for (at, (_, table)) in PAIR_TABLES.iter().enumerate() {
                    if x < table.size && y < table.size {
                        lanes[at / 4] |= u64::from(table.lengths[x * table.size + y]) << (16 * (at % 4));
                    }
                }
                lanes[TABLES / 4] |= (u64::from(x == 15) + u64::from(y == 15)) << (16 * (TABLES % 4));
                lanes
            })
            .collect();
        let first_escape = PAIR_TABLES.iter().position(|(number, _)| *number == 16).unwrap_or(TABLES);
        let fitting = core::array::from_fn(|largest| {
            let sizes = PAIR_TABLES[..first_escape].iter().map(|(_, table)| table.size);
            let first = sizes.clone().position(|size| size > largest).unwrap_or(0);
            let size = PAIR_TABLES[first].1.size;
            let next = sizes.clone().find(|other| *other > size).unwrap_or(size);
            (first, sizes.filter(|other| *other <= next).count())
        });
        Self { lengths, first_escape, fitting }
    }

    /// The cheapest table for a stretch of pairs with the given totals and largest number.
    fn best(&self, from: &Sums, to: &Sums, largest: u16) -> (u32, u8) {
        if largest == 0 {
            return (0, 0);
        }
        let cost = |at: usize| lane(to, at) - lane(from, at);
        let mut best = (u32::MAX, 0);
        if largest < ESCAPE {
            // Tables made for larger numbers than the next size up are never worth a look.
            for (at, (number, _)) in PAIR_TABLES.iter().enumerate().take(self.fitting[usize::from(largest)].1).skip(self.fitting[usize::from(largest)].0) {
                best = best.min((cost(at), *number));
            }
            return best;
        }
        let escapes = cost(TABLES);
        for (group, extra) in EXTRA_BITS.iter().enumerate() {
            let reach = |bits: u8| ESCAPE + ((1 << bits) - 1);
            if let Some(at) = extra.iter().position(|bits| reach(*bits) >= largest) {
                let bits = cost(self.first_escape + group) + escapes * u32::from(extra[at]);
                best = best.min((bits, 16 + 8 * group as u8 + at as u8));
            }
        }
        best
    }

    /// `edges` holds the line where each band begins, then the end of the last one.
    pub fn plan(&self, values: &[u16; GRANULE], edges: &[usize], regions: Regions) -> Layout {
        let mut end = GRANULE;
        while end > 0 && values[end - 1] == 0 && values[end - 2] == 0 {
            end -= 2;
        }
        let stop = end;
        while end >= 4 && values[end - 4..end].iter().all(|value| *value <= 1) {
            end -= 4;
        }
        let mut layout = Layout { pairs: end / 2, quads: (stop - end) / 4, ..Layout::default() };
        layout.bits = values[..stop].iter().map(|value| u32::from(*value != 0)).sum();
        let mut quad_bits = [0u32; 2];
        for quad in values[end..stop].as_chunks::<4>().0 {
            let index = quad.iter().fold(0, |index, value| index << 1 | usize::from(*value));
            quad_bits[0] += u32::from(QUADS[0][index].1);
            quad_bits[1] += u32::from(QUADS[1][index].1);
        }
        layout.quad_table = u8::from(quad_bits[1] < quad_bits[0]);
        layout.bits += quad_bits[0].min(quad_bits[1]);
        if end == 0 {
            return layout;
        }

        let fixed;
        let edges = match regions {
            Regions::Free => edges,
            Regions::Fixed(first) => {
                fixed = [0, first, GRANULE];
                &fixed[..]
            }
        };
        let bands = edges.iter().position(|edge| *edge >= end).unwrap_or(edges.len() - 1);
        let mut sums = [Sums::default(); 24];
        let mut largest = [0u16; 24];
        for band in 0..bands {
            let mut total = sums[band];
            let mut top = 0;
            for pair in values[edges[band]..edges[band + 1].min(end)].as_chunks::<2>().0 {
                top = top.max(pair[0]).max(pair[1]);
                let lanes = &self.lengths[usize::from(pair[0].min(ESCAPE) << 4 | pair[1].min(ESCAPE))];
                for (sum, lane) in total.iter_mut().zip(lanes) {
                    *sum += lane;
                }
            }
            sums[band + 1] = total;
            largest[band] = top;
        }
        let top = |from: usize, to: usize| largest[from..to].iter().copied().max().unwrap_or(0);

        if let Regions::Fixed(_) = regions {
            for region in 0..bands {
                let (bits, table) = self.best(&sums[region], &sums[region + 1], largest[region]);
                layout.bits += bits;
                layout.tables[region] = table;
            }
            return layout;
        }

        let mut last = [(0u32, 0u8); 24];
        for (from, choice) in last.iter_mut().enumerate().take(bands) {
            *choice = self.best(&sums[from], &sums[bands], top(from, bands));
        }
        let mut cheapest = u32::MAX;
        for first in 1..=bands.min(16) {
            let begin = self.best(&sums[0], &sums[first], top(0, first));
            if begin.0 >= cheapest {
                break;
            }
            for second in first + 1..=(first + 8).min(bands.max(first + 1)) {
                let middle = if second <= bands { self.best(&sums[first], &sums[second], top(first, second)) } else { (0, 0) };
                let rest = last[second.min(23)];
                let bits = begin.0 + middle.0 + rest.0;
                if bits < cheapest {
                    cheapest = bits;
                    layout.regions = [first as u8 - 1, (second - first) as u8 - 1];
                    layout.tables = [begin.1, middle.1, rest.1];
                }
            }
        }
        layout.bits += cheapest;
        layout
    }

    /// Writes the numbers as `layout` says. `negative` tells which lines carry a minus sign.
    pub fn write(&self, bits: &mut Bits, values: &[u16; GRANULE], negative: impl Fn(usize) -> bool, edges: &[usize], regions: Regions, layout: &Layout) {
        let end = layout.pairs * 2;
        let ends = match regions {
            Regions::Free => {
                let first = usize::from(layout.regions[0]) + 1;
                let second = first + usize::from(layout.regions[1]) + 1;
                [edges[first.min(edges.len() - 1)], edges[second.min(edges.len() - 1)], end]
            }
            Regions::Fixed(first) => [first, GRANULE, end],
        };
        let mut from = 0;
        for (number, to) in layout.tables.iter().zip(ends) {
            let to = to.clamp(from, end);
            if *number > 0 {
                let (code, extra) = match number {
                    16.. => (16 + (number - 16) / 8 * 8, EXTRA_BITS[usize::from(number - 16) / 8][usize::from(number - 16) % 8]),
                    _ => (*number, 0),
                };
                if let Some((_, table)) = PAIR_TABLES.iter().find(|(number, _)| *number == code) {
                    for at in (from..to).step_by(2) {
                        let pair = [values[at], values[at + 1]];
                        let index = usize::from(pair[0].min(ESCAPE)) * table.size + usize::from(pair[1].min(ESCAPE));
                        bits.put(u32::from(table.codes[index]), u32::from(table.lengths[index]));
                        for (offset, value) in pair.into_iter().enumerate() {
                            if extra > 0 && value >= ESCAPE {
                                bits.put(u32::from(value - ESCAPE), u32::from(extra));
                            }
                            if value > 0 {
                                bits.put(u32::from(negative(at + offset)), 1);
                            }
                        }
                    }
                }
            }
            from = to;
        }
        for start in (end..end + 4 * layout.quads).step_by(4) {
            let index = values[start..start + 4].iter().fold(0, |index, value| index << 1 | usize::from(*value));
            let (code, length) = QUADS[usize::from(layout.quad_table)][index];
            bits.put(u32::from(code), u32::from(length));
            for (at, value) in values.iter().enumerate().skip(start).take(4) {
                if *value > 0 {
                    bits.put(u32::from(negative(at)), 1);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tables::LONG_BANDS;
    use super::*;

    fn edges() -> Vec<usize> {
        let mut edges = vec![0];
        for width in LONG_BANDS[0] {
            edges.push(edges[edges.len() - 1] + usize::from(width));
        }
        edges
    }

    #[test]
    fn every_table_is_a_complete_prefix_code() {
        for (number, table) in PAIR_TABLES {
            assert_eq!(table.lengths.len(), table.size * table.size);
            assert_eq!(table.codes.len(), table.lengths.len());
            let mut words: Vec<(u32, u32)> =
                table.codes.iter().zip(table.lengths).map(|(code, length)| (u32::from(*code) << (24 - length), 1 << (24 - length))).collect();
            words.sort_unstable();
            let mut next = 0;
            for (start, size) in words {
                assert_eq!(start, next, "table {number}");
                next += size;
            }
            assert_eq!(next, 1 << 24, "table {number}");
        }
    }

    #[test]
    fn writes_exactly_as_many_bits_as_planned() {
        let coder = Coder::new();
        let edges = edges();
        let mut state = 7u32;
        let mut random = || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            state >> 16
        };
        for round in 0..600 {
            let used = random() as usize % (GRANULE + 1);
            let largest = [1, 2, 3, 5, 7, 14, 15, 40, 700, u32::from(LARGEST)][round % 10];
            let values: [u16; GRANULE] = core::array::from_fn(|at| {
                let fade = 1 + (GRANULE - at) as u32 * largest / GRANULE as u32;
                if at < used { (random() % (fade + 1)).min(largest) as u16 } else { 0 }
            });
            for regions in [Regions::Free, Regions::Fixed(36)] {
                let layout = coder.plan(&values, &edges, regions);
                let mut bits = Bits::default();
                coder.write(&mut bits, &values, |at| at % 3 == 0, &edges, regions, &layout);
                assert_eq!(bits.len(), layout.bits as usize, "round {round} {layout:?}");
                assert!(layout.pairs <= 288 && layout.regions[0] < 16 && layout.regions[1] < 8);
            }
        }
    }

    #[test]
    fn silence_costs_nothing() {
        let layout = Coder::new().plan(&[0; GRANULE], &edges(), Regions::Free);
        assert_eq!(layout, Layout::default());
    }
}
