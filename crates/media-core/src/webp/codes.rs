//! Bits and prefix codes, written the way a WebP lossless picture stores them.

/// Collects bits, lowest bit first.
#[derive(Default)]
pub struct BitWriter {
    out: Vec<u8>,
    held: u64,
    count: u32,
}

impl BitWriter {
    /// Adds the lowest `count` bits of `value`; at most 32.
    pub fn put(&mut self, value: u32, count: u32) {
        self.held |= u64::from(value) << self.count;
        self.count += count;
        while self.count >= 8 {
            self.out.push(self.held as u8);
            self.held >>= 8;
            self.count -= 8;
        }
    }

    pub fn finish(mut self) -> Vec<u8> {
        if self.count > 0 {
            self.out.push(self.held as u8);
        }
        self.out
    }
}

/// Sorts by value and then by place. Everything here is sorted this way, because every kind of sorting makes the program larger.
pub fn sorted_places(entries: impl Iterator<Item = (u32, usize)>) -> Vec<(u32, usize)> {
    let mut keys: Vec<u64> = entries.map(|(value, place)| u64::from(value) << 32 | place as u64).collect();
    keys.sort_unstable();
    keys.into_iter().map(|key| ((key >> 32) as u32, key as u32 as usize)).collect()
}

/// How many bits each symbol gets, so that common symbols are short. No symbol gets more than `limit` bits.
pub fn code_lengths(counts: &[u32], limit: u8) -> Vec<u8> {
    let mut lengths = vec![0u8; counts.len()];
    let used: Vec<usize> = (0..counts.len()).filter(|&symbol| counts[symbol] > 0).collect();
    if used.len() < 2 {
        for symbol in used {
            lengths[symbol] = 1;
        }
        return lengths;
    }
    // Rare symbols are counted as less rare until the longest code fits.
    let mut least = 1;
    loop {
        let leaves = sorted_places(used.iter().map(|&symbol| (counts[symbol].max(least), symbol)));
        let depths = tree_depths(&leaves);
        if depths.iter().all(|&depth| depth <= limit) {
            for (&(_, symbol), depth) in leaves.iter().zip(depths) {
                lengths[symbol] = depth;
            }
            return lengths;
        }
        least *= 2;
    }
}

/// Joins the two rarest nodes until one is left. New nodes appear in growing order, so two queues are enough.
fn tree_depths(leaves: &[(u32, usize)]) -> Vec<u8> {
    let total = leaves.len() * 2 - 1;
    let mut weight: Vec<u64> = leaves.iter().map(|&(count, _)| u64::from(count)).collect();
    let mut parent = vec![0usize; total];
    let (mut leaf, mut joined) = (0, leaves.len());
    for node in leaves.len()..total {
        let mut sum = 0;
        for _ in 0..2 {
            let take_leaf = leaf < leaves.len() && (joined >= node || weight[leaf] <= weight[joined]);
            let next = if take_leaf { &mut leaf } else { &mut joined };
            sum += weight[*next];
            parent[*next] = node;
            *next += 1;
        }
        weight.push(sum);
    }
    let mut depths = vec![0u8; total];
    for node in (0..total - 1).rev() {
        depths[node] = depths[parent[node]].saturating_add(1);
    }
    depths.truncate(leaves.len());
    depths
}

/// One prefix code: the bits and the length of every symbol.
pub struct Code {
    lengths: Vec<u8>,
    bits: Vec<u16>,
}

impl Code {
    pub fn new(counts: &[u32], limit: u8) -> Self {
        let lengths = code_lengths(counts, limit);
        let mut next = [0u32; 17];
        for &length in &lengths {
            next[length as usize + 1] += u32::from(length > 0);
        }
        for length in 1..17 {
            next[length] = (next[length] + next[length - 1]) << 1;
        }
        let bits = lengths
            .iter()
            .map(|&length| {
                if length == 0 {
                    return 0;
                }
                let value = next[length as usize] as u16;
                next[length as usize] += 1;
                // The first bit of a code is its highest one.
                value.reverse_bits() >> (16 - length)
            })
            .collect();
        let mut code = Code { lengths, bits };
        // With a single symbol there is nothing to tell apart.
        if code.lengths.iter().filter(|&&length| length > 0).count() == 1 {
            code.bits.fill(0);
        }
        code
    }

    fn is_single(&self) -> bool {
        self.lengths.iter().filter(|&&length| length > 0).count() < 2
    }

    /// Bits that each symbol takes; nothing when there is only one symbol.
    pub fn costs(&self) -> Vec<u8> {
        if self.is_single() { vec![0; self.lengths.len()] } else { self.lengths.clone() }
    }
}

/// The order in which the lengths of the code for code lengths are stored.
pub const LENGTH_ORDER: [usize; 19] = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

/// Shortens a list of code lengths: symbol, extra value and how many bits the extra value takes.
fn shorten(lengths: &[u8]) -> Vec<(u8, u32, u32)> {
    let mut out = Vec::new();
    let mut previous = 8;
    let mut at = 0;
    while at < lengths.len() {
        let value = lengths[at];
        let mut run = lengths[at..].iter().take_while(|&&next| next == value).count();
        at += run;
        if value == 0 {
            while run >= 11 {
                let part = run.min(138);
                out.push((18, part as u32 - 11, 7));
                run -= part;
            }
            if run >= 3 {
                out.push((17, run as u32 - 3, 3));
                run = 0;
            }
        } else {
            if value != previous {
                out.push((value, 0, 0));
                previous = value;
                run -= 1;
            }
            while run >= 3 {
                let part = run.min(6);
                out.push((16, part as u32 - 3, 2));
                run -= part;
            }
        }
        out.extend(std::iter::repeat_n((value, 0, 0), run));
    }
    out
}

/// Writes a prefix code and returns what is needed to write its symbols.
pub fn put_code(writer: &mut BitWriter, counts: &[u32]) -> Code {
    let code = Code::new(counts, 15);
    let used: Vec<usize> = (0..counts.len()).filter(|&symbol| counts[symbol] > 0).take(3).collect();
    if used.len() <= 2 && used.iter().all(|&symbol| symbol < 256) {
        let first = used.first().copied().unwrap_or(0) as u32;
        writer.put(1, 1);
        writer.put(u32::from(used.len() == 2), 1);
        writer.put(u32::from(first > 1), 1);
        writer.put(first, if first > 1 { 8 } else { 1 });
        if let Some(&second) = used.get(1) {
            writer.put(second as u32, 8);
        }
        return code;
    }
    let mut parts = shorten(&code.lengths);
    let mut counts = [0u32; 19];
    for part in &parts {
        counts[part.0 as usize] += 1;
    }
    let small = Code::new(&counts, 7);
    let costs = small.costs();
    // Zeros at the end can be left out by storing how many parts there are.
    let kept = parts.iter().rposition(|part| !matches!(part.0, 0 | 17 | 18)).map_or(0, |last| last + 1);
    let saved: u32 = parts[kept..].iter().map(|part| u32::from(costs[part.0 as usize]) + part.2).sum();
    let size_bits = (32 - (kept.max(2) as u32 - 2).leading_zeros()).div_ceil(2).max(1) * 2;
    let trimmed = kept >= 2 && saved > size_bits + 3;

    let stored = LENGTH_ORDER.iter().rposition(|&symbol| small.lengths[symbol] > 0).map_or(4, |last| (last + 1).max(4));
    writer.put(0, 1);
    writer.put(stored as u32 - 4, 4);
    for &symbol in &LENGTH_ORDER[..stored] {
        writer.put(u32::from(small.lengths[symbol]), 3);
    }
    writer.put(u32::from(trimmed), 1);
    if trimmed {
        writer.put(size_bits / 2 - 1, 3);
        writer.put(kept as u32 - 2, size_bits);
        parts.truncate(kept);
    }
    for (symbol, extra, extra_bits) in parts {
        writer.put(u32::from(small.bits[symbol as usize]), u32::from(costs[symbol as usize]));
        writer.put(extra, extra_bits);
    }
    code
}

impl Code {
    /// Turns the code into something that writes symbols quickly.
    pub fn into_writer(self) -> SymbolWriter {
        let costs = self.costs();
        SymbolWriter(self.bits.into_iter().zip(costs).collect())
    }
}

pub struct SymbolWriter(Vec<(u16, u8)>);

impl SymbolWriter {
    pub fn put(&self, writer: &mut BitWriter, symbol: usize) {
        let (bits, count) = self.0[symbol];
        writer.put(u32::from(bits), u32::from(count));
    }
}

/// Splits a length or distance into the symbol that is prefix coded, the rest, and how many bits the rest takes.
pub fn split_value(value: u32) -> (usize, u32, u32) {
    if value <= 4 {
        return (value as usize - 1, 0, 0);
    }
    let value = value - 1;
    let top = 31 - value.leading_zeros();
    let second = (value >> (top - 1)) & 1;
    let extra_bits = top - 1;
    ((2 * top + second) as usize, value & ((1 << extra_bits) - 1), extra_bits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gives_common_symbols_short_codes_within_the_limit() {
        assert_eq!(code_lengths(&[8, 4, 2, 1, 1], 15), [1, 2, 3, 4, 4]);
        assert_eq!(code_lengths(&[0, 7, 0], 15), [0, 1, 0]);
        assert_eq!(code_lengths(&[0, 0], 15), [0, 0]);
        // Doubling counts would need 19 bits.
        let counts: Vec<u32> = (0..20).map(|at| 1 << at).collect();
        let lengths = code_lengths(&counts, 7);
        assert!(lengths.iter().all(|&length| (1..=7).contains(&length)));
        assert_eq!(lengths.iter().map(|&length| 1 << (7 - length)).sum::<u32>(), 1 << 7);
    }

    #[test]
    fn splits_values_like_the_specification() {
        for (value, expected) in [
            (1, (0, 0, 0)), (4, (3, 0, 0)), (5, (4, 0, 1)), (6, (4, 1, 1)), (8, (5, 1, 1)), (9, (6, 0, 2)), (16, (7, 3, 2)),
            (3073, (23, 0, 10)), (4096, (23, 1023, 10)), (524_289, (38, 0, 18)), (1_048_576, (39, 262_143, 18)),
        ] {
            assert_eq!(split_value(value), expected, "{value}");
        }
    }

    #[test]
    fn shortens_runs_of_lengths() {
        let mut lengths = vec![8u8; 5];
        lengths.extend([0; 150]);
        lengths.extend([3, 3, 3, 3, 0, 0]);
        // The first run of eights needs no start: eight is what a decoder assumes.
        assert_eq!(shorten(&lengths), [(16, 2, 2), (18, 127, 7), (18, 1, 7), (3, 0, 0), (16, 0, 2), (0, 0, 0), (0, 0, 0)]);
    }
}
