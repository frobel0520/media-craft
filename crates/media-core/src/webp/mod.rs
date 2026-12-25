//! Stores a picture as lossless WebP, written from the public specification of the format.
//!
//! Pixels are first made easier to store: a picture with few colours becomes positions in a list of colours, any other
//! picture becomes differences from a guess. Repeated parts are then copied from earlier pixels, and everything left is
//! prefix coded with codes that fit each part of the picture.

mod codes;
mod colors;
#[cfg(test)]
mod decode;
mod matches;

use codes::{BitWriter, SymbolWriter, put_code, sorted_places, split_value};
use colors::{Argb, Residuals, few_colors, minus, predict, separate, subtract_green, to_argb};
use matches::{Distances, Matches, Step};

const MAX_SIDE: usize = 1 << 14;
/// Green values, then lengths of copies, then positions in the list of recent colours.
const LENGTHS: usize = 256;
const RECENT: usize = LENGTHS + 24;
const DISTANCES: usize = 40;
/// Blocks in which red and blue follow the other channels in the same way are 32 pixels wide.
const SHARE_BITS: u32 = 5;

/// The picture part of a WebP file, without the file around it. Nothing when the size does not fit the format.
pub fn encode_lossless(rgba: &[u8], width: usize, height: usize) -> Option<Vec<u8>> {
    let (pixels, rest) = rgba.as_chunks::<4>();
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE || pixels.len() != width * height || !rest.is_empty() {
        return None;
    }
    let pixels: Vec<Argb> = pixels.iter().map(to_argb).collect();
    let mut writer = BitWriter::default();
    writer.put(0x2f, 8);
    writer.put(width as u32 - 1, 14);
    writer.put(height as u32 - 1, 14);
    writer.put(u32::from(pixels.iter().any(|pixel| pixel >> 24 != 255)), 1);
    writer.put(0, 3);
    let colors = few_colors(&pixels);
    let listed = colors.as_ref().map(|colors| listed(&pixels, width, colors));
    // Less than a bit for each pixel is hard to beat.
    let guessed = listed.as_ref().is_none_or(|listed| listed.size > pixels.len() as f32).then(|| guessed(&pixels, width));
    let plain = colors.is_none().then(|| plain(&pixels, width)).flatten();
    [listed, guessed, plain].into_iter().flatten().min_by(|a, b| a.size.total_cmp(&b.size))?.put(writer).into()
}

/// One way of storing the picture.
struct Attempt {
    /// Everything that has to be stored before the pixels.
    head: Vec<Head>,
    image: Image,
    /// About how many bits it takes.
    size: f32,
}

enum Head {
    Bits(u32, u32),
    Image(Vec<Argb>, usize),
}

impl Attempt {
    fn new(head: Vec<Head>, pixels: Vec<Argb>, width: usize) -> Self {
        let image = Image::new(pixels, width, true);
        // Lists of colours and guesses are small and hard to shorten.
        let extra: usize = head.iter().map(|part| if let Head::Image(pixels, _) = part { pixels.len() * 3 } else { 0 }).sum();
        let size = image.counts.bits() + extra as f32;
        Attempt { head, image, size }
    }

    fn put(self, mut writer: BitWriter) -> Vec<u8> {
        for part in self.head {
            match part {
                Head::Bits(value, count) => writer.put(value, count),
                Head::Image(pixels, width) => Image::new(pixels, width, false).put(&mut writer),
            }
        }
        writer.put(0, 1);
        self.image.put(&mut writer);
        writer.finish()
    }
}

/// Stores a list of the colours, and for every pixel its position in that list.
fn listed(pixels: &[Argb], width: usize, colors: &[Argb]) -> Attempt {
    let differences = (0..colors.len()).map(|at| if at > 0 { minus(colors[at], colors[at - 1]) } else { colors[0] }).collect();
    let bits = match colors.len() {
        0..=2 => 3,
        3..=4 => 2,
        5..=16 => 1,
        _ => 0,
    };
    let head = vec![Head::Bits(1 | 3 << 1, 3), Head::Bits(colors.len() as u32 - 1, 8), Head::Image(differences, colors.len())];
    Attempt::new(head, pack(pixels, width, colors, bits), width.div_ceil(1 << bits))
}

/// Guesses every pixel from its neighbours and stores what is different.
fn guessed(pixels: &[Argb], width: usize) -> Attempt {
    let mut pixels = pixels.to_vec();
    subtract_green(&mut pixels);
    let block_bits = [3, 4].into_iter().find(|bits| pixels.len() <= 1 << (14 + 2 * bits)).unwrap_or(5);
    let Residuals { mut pixels, modes, mode_width } = predict(&pixels, width, block_bits);
    let mut head = vec![Head::Bits(1 | 2 << 1, 3), Head::Bits(1, 3), Head::Bits(block_bits - 2, 3), Head::Image(modes, mode_width)];
    // Nothing is left to take out when a picture is all grey.
    if pixels.iter().any(|pixel| pixel & 0x00ff_00ff > 0) {
        let shares = separate(&mut pixels, width, SHARE_BITS);
        head.extend([Head::Bits(1 | 1 << 1, 3), Head::Bits(SHARE_BITS - 2, 3), Head::Image(shares, width.div_ceil(1 << SHARE_BITS))]);
    }
    Attempt::new(head, pixels, width)
}

/// Stores the colours themselves. That only pays off when the same ones keep coming back.
fn plain(pixels: &[Argb], width: usize) -> Option<Attempt> {
    let mut recent = Recent::new(10);
    let found = pixels.iter().filter(|&&pixel| recent.find(pixel).is_some()).count();
    (found * 2 > pixels.len()).then(|| {
        let mut pixels = pixels.to_vec();
        subtract_green(&mut pixels);
        Attempt::new(vec![Head::Bits(1 | 2 << 1, 3)], pixels, width)
    })
}

/// Replaces colours by their positions; with few colours, several positions share a pixel.
fn pack(pixels: &[Argb], width: usize, colors: &[Argb], bits: u32) -> Vec<Argb> {
    let sorted = sorted_places(colors.iter().copied().zip(0..));
    let mut last = (colors[0], 0);
    let mut position = |color: Argb| {
        if last.0 != color {
            last = sorted[sorted.partition_point(|entry| entry.0 < color)];
        }
        last.1
    };
    let mut out = Vec::with_capacity(pixels.len().div_ceil(1 << bits));
    for row in pixels.chunks_exact(width) {
        for group in row.chunks(1 << bits) {
            let packed = group.iter().zip(0..).fold(0, |packed, (&color, at)| packed | (position(color) as u32) << (at * (8 >> bits)));
            out.push(0xff00_0000 | packed << 8);
        }
    }
    out
}

/// How often each symbol is used.
#[derive(Clone)]
struct Counts {
    /// Green, lengths and recent colours; red; blue; alpha; distances.
    kinds: [Vec<u32>; 5],
    /// Bits that follow the symbols of copies.
    extra: u32,
}

impl Counts {
    fn new(recent_bits: u32) -> Self {
        let recent = if recent_bits > 0 { 1 << recent_bits } else { 0 };
        Counts { kinds: [RECENT + recent, 256, 256, 256, DISTANCES].map(|size| vec![0; size]), extra: 0 }
    }

    fn add(&mut self, symbol: Symbol) {
        for (kind, symbol) in symbol.parts() {
            self.kinds[kind][symbol] += 1;
        }
        if let Symbol::Copy { length, distance } = symbol {
            self.extra += split_value(length).2 + split_value(distance).2;
        }
    }

    fn join(&mut self, other: &Counts) {
        for (counts, others) in self.kinds.iter_mut().zip(&other.kinds) {
            for (count, other) in counts.iter_mut().zip(others) {
                *count += other;
            }
        }
    }

    /// Roughly how many bits the symbols and their codes take.
    fn bits(&self) -> f32 {
        self.kinds.iter().map(|counts| bits_of(counts)).sum::<f32>() + self.extra as f32
    }

    /// Bits for each symbol, as if a code could take a part of a bit.
    fn costs(&self) -> [Vec<f32>; 5] {
        self.kinds.each_ref().map(|counts| {
            let total: u32 = counts.iter().sum();
            let used = counts.iter().filter(|&&count| count > 0).count();
            if used < 2 {
                // A symbol that never came up may still turn out to be useful.
                return counts.iter().map(|&count| if count > 0 { 0.0 } else { 12.0 }).collect();
            }
            let top = (total as f32).log2();
            counts.iter().map(|&count| if count > 0 { top - (count as f32).log2() } else { top + 1.0 }).collect()
        })
    }
}

fn bits_of(counts: &[u32]) -> f32 {
    let (mut total, mut used, mut sum) = (0u32, 0, 0f32);
    let mut changes = 0;
    let mut empty = true;
    for &count in counts {
        if count > 0 {
            total += count;
            used += 1;
            sum -= count as f32 * (count as f32).log2();
        }
        changes += u32::from(empty == (count > 0));
        empty = count == 0;
    }
    if used < 2 {
        return 12.0;
    }
    // The code itself: about three bits for each symbol, more when they lie apart.
    sum + total as f32 * (total as f32).log2() + 20.0 + 3.0 * used as f32 + 4.0 * changes as f32
}

/// What is stored for one step.
#[derive(Clone, Copy)]
enum Symbol {
    Pixel(Argb),
    Recent(u32),
    Copy { length: u32, distance: u32 },
}

impl Symbol {
    /// Which of the five codes is used for which symbol.
    fn parts(self) -> impl Iterator<Item = (usize, usize)> {
        let (parts, count) = match self {
            Symbol::Pixel(color) => {
                let [blue, green, red, alpha] = color.to_le_bytes().map(usize::from);
                ([(0, green), (1, red), (2, blue), (3, alpha)], 4)
            }
            Symbol::Recent(place) => ([(0, RECENT + place as usize), (0, 0), (0, 0), (0, 0)], 1),
            Symbol::Copy { length, distance } => ([(0, LENGTHS + split_value(length).0), (4, split_value(distance).0), (0, 0), (0, 0)], 2),
        };
        parts.into_iter().take(count)
    }
}

/// Remembers recent colours, each in a place that follows from the colour itself.
struct Recent {
    colors: Vec<Argb>,
    bits: u32,
}

impl Recent {
    fn new(bits: u32) -> Self {
        Recent { colors: vec![0; if bits > 0 { 1 << bits } else { 0 }], bits }
    }

    /// The place of a colour if it is still there. Remembers the colour either way.
    fn find(&mut self, color: Argb) -> Option<u32> {
        if self.bits == 0 {
            return None;
        }
        let place = color.wrapping_mul(0x1e35_a7bd) >> (32 - self.bits);
        let held = std::mem::replace(&mut self.colors[place as usize], color);
        (held == color).then_some(place)
    }
}

/// Turns steps into symbols and passes on where each one starts.
fn each_symbol(pixels: &[Argb], steps: &[Step], recent_bits: u32, distances: &Distances, mut handle: impl FnMut(usize, Symbol)) {
    let mut recent = Recent::new(recent_bits);
    let mut at = 0;
    for step in steps {
        let length = step.length();
        if step.distance() > 0 {
            handle(at, Symbol::Copy { length: length as u32, distance: distances.code(step.distance()) });
            if recent_bits > 0 {
                for &color in &pixels[at..at + length] {
                    recent.find(color);
                }
            }
        } else {
            handle(at, recent.find(pixels[at]).map_or(Symbol::Pixel(pixels[at]), Symbol::Recent));
        }
        at += length;
    }
}

/// Pixels to store, with a first idea of the steps that store them.
struct Image {
    pixels: Vec<Argb>,
    width: usize,
    /// Only the picture itself may use several sets of codes.
    main: bool,
    found: Matches,
    distances: Distances,
    steps: Vec<Step>,
    recent_bits: u32,
    counts: Counts,
}

impl Image {
    fn new(pixels: Vec<Argb>, width: usize, main: bool) -> Self {
        let distances = Distances::new(width);
        let found = Matches::find(&pixels, width, if pixels.len() > 1 << 20 { 24 } else { 48 });
        let mut image = Image { pixels, width, main, found, distances, steps: Vec::new(), recent_bits: 0, counts: Counts::new(0) };
        // Which copies are worth it depends on how well single pixels can be stored.
        let all = image.found.greedy(false);
        image.steps = image.found.greedy(true);
        let near = image.count_with(0).bits();
        let near_steps = std::mem::replace(&mut image.steps, all);
        if near < image.count_with(0).bits() {
            image.steps = near_steps;
        }
        image.count();
        image
    }

    fn count_with(&self, recent_bits: u32) -> Counts {
        let mut counts = Counts::new(recent_bits);
        each_symbol(&self.pixels, &self.steps, recent_bits, &self.distances, |_, symbol| counts.add(symbol));
        counts
    }

    /// Chooses the number of recent colours that makes the picture smallest.
    fn count(&mut self) {
        let mut best = (0, self.count_with(0));
        // When only green differs, a recent colour is no shorter than the colour itself.
        let varied = best.1.kinds[1..4].iter().any(|counts| counts.iter().filter(|&&count| count > 0).count() > 1);
        if self.main && varied {
            let mut least = best.1.bits();
            for bits in [2, 4, 6, 8, 9, 10] {
                let counts = self.count_with(bits);
                let size = counts.bits();
                if size < least {
                    least = size;
                    best = (bits, counts);
                }
            }
        }
        (self.recent_bits, self.counts) = best;
    }

    /// What symbols cost depends on the steps, and which steps are best depends on what symbols cost.
    fn improve(&mut self) {
        let costs = self.counts.costs();
        let mut recent = Recent::new(self.recent_bits);
        let pixel_costs: Vec<f32> = self
            .pixels
            .iter()
            .map(|&pixel| recent.find(pixel).map_or(Symbol::Pixel(pixel), Symbol::Recent).parts().map(|(kind, symbol)| costs[kind][symbol]).sum())
            .collect();
        let price = |value: u32, costs: &[f32]| {
            let (symbol, _, extra_bits) = split_value(value);
            costs[symbol] + extra_bits as f32
        };
        let lengths: Vec<f32> = (0..=matches::MAX_LENGTH as u32).map(|length| price(length.max(1), &costs[0][LENGTHS..])).collect();
        self.steps = self.found.cheapest(&pixel_costs, &lengths, |distance| price(self.distances.code(distance), &costs[4]));
        self.count();
    }

    fn put(mut self, writer: &mut BitWriter) {
        for _ in 0..if self.main { 2 } else { 1 } {
            self.improve();
        }
        let Image { pixels, width, main, found, distances, steps, recent_bits, counts } = self;
        drop(found);
        writer.put(u32::from(recent_bits > 0), 1);
        if recent_bits > 0 {
            writer.put(recent_bits, 4);
        }
        let mut parts = Parts::whole(counts);
        if main {
            parts = Parts::split(&pixels, width, &steps, recent_bits, &distances, parts);
            writer.put(u32::from(parts.codes.len() > 1), 1);
            if parts.codes.len() > 1 {
                writer.put(parts.bits - 2, 3);
                let choice = parts.of_block.iter().map(|&code| 0xff00_0000 | u32::from(code) << 8).collect();
                Image::new(choice, parts.columns, false).put(writer);
            }
        }
        let codes: Vec<[SymbolWriter; 5]> = parts.codes.iter().map(|counts| counts.kinds.each_ref().map(|counts| put_code(writer, counts).into_writer())).collect();
        each_symbol(&pixels, &steps, recent_bits, &distances, |at, symbol| {
            let codes = &codes[parts.code_at(at, width)];
            let Symbol::Copy { length, distance } = symbol else {
                return symbol.parts().for_each(|(kind, symbol)| codes[kind].put(writer, symbol));
            };
            for (code, first, value) in [(&codes[0], LENGTHS, length), (&codes[4], 0, distance)] {
                let (symbol, extra, extra_bits) = split_value(value);
                code.put(writer, first + symbol);
                writer.put(extra, extra_bits);
            }
        });
    }
}

/// Which set of codes each square block of the picture uses.
struct Parts {
    codes: Vec<Counts>,
    /// Blocks are 2^`bits` pixels wide and high.
    bits: u32,
    columns: usize,
    of_block: Vec<u16>,
}

/// Sets of codes to start with; those that do not pay off are joined.
const MOST_CODES: usize = 24;

impl Parts {
    fn whole(counts: Counts) -> Self {
        Parts { codes: vec![counts], bits: 0, columns: 0, of_block: Vec::new() }
    }

    fn code_at(&self, at: usize, width: usize) -> usize {
        if self.of_block.is_empty() { 0 } else { usize::from(self.of_block[((at / width) >> self.bits) * self.columns + ((at % width) >> self.bits)]) }
    }

    /// Gives blocks that look alike a set of codes of their own, if that makes the picture smaller.
    fn split(pixels: &[Argb], width: usize, steps: &[Step], recent_bits: u32, distances: &Distances, whole: Parts) -> Self {
        let height = pixels.len() / width;
        // At most about two thousand blocks.
        let bits = (3..9).find(|bits| width.div_ceil(1 << bits) * height.div_ceil(1 << bits) <= 2000).unwrap_or(9);
        let columns = width.div_ceil(1 << bits);
        let blocks = columns * height.div_ceil(1 << bits);
        if blocks < 4 || steps.len() < 2000 {
            return whole;
        }
        let mut symbols: Vec<Vec<(u8, u16)>> = vec![Vec::new(); blocks];
        each_symbol(pixels, steps, recent_bits, distances, |at, symbol| {
            let block = ((at / width) >> bits) * columns + ((at % width) >> bits);
            symbols[block].extend(symbol.parts().map(|(kind, symbol)| (kind as u8, symbol as u16)));
        });
        let base = whole.codes[0].costs();
        let price = |symbols: &[(u8, u16)], costs: &[Vec<f32>; 5]| symbols.iter().map(|&(kind, symbol)| costs[usize::from(kind)][usize::from(symbol)]).sum::<f32>();
        // Start with blocks of the same kind together: sorted by how hard they are to store.
        let filled = symbols.iter().zip(0..).filter(|(symbols, _)| !symbols.is_empty());
        let order = sorted_places(filled.map(|(symbols, block)| ((price(symbols, &base) / symbols.len() as f32 * 1000.0) as u32, block)));
        let groups = MOST_CODES.min(steps.len() / 500).min(order.len());
        let mut of_block = vec![0u16; blocks];
        for (place, &(_, block)) in order.iter().enumerate() {
            of_block[block] = (place * groups / order.len()) as u16;
        }
        let gather = |of_block: &[u16], groups: usize| {
            let mut codes = vec![Counts::new(recent_bits); groups];
            for (symbols, &group) in symbols.iter().zip(of_block) {
                for &(kind, symbol) in symbols {
                    codes[usize::from(group)].kinds[usize::from(kind)][usize::from(symbol)] += 1;
                }
            }
            codes
        };
        let mut codes = gather(&of_block, groups);
        for round in 0..4 {
            let costs: Vec<[Vec<f32>; 5]> = codes.iter().map(Counts::costs).collect();
            for (block, symbols) in symbols.iter().enumerate() {
                let best = costs.iter().map(|costs| price(symbols, costs)).enumerate().min_by(|a, b| a.1.total_cmp(&b.1));
                of_block[block] = best.map_or(0, |best| best.0 as u16);
            }
            codes = gather(&of_block, codes.len());
            if round > 0 {
                join_alike(&mut codes, &mut of_block);
            }
        }
        // Each block also has to say which codes it uses.
        let choice = (codes.len() as f32).log2() * blocks as f32 * 0.8 + 60.0;
        let one = whole.codes[0].bits() - whole.codes[0].extra as f32;
        if codes.iter().map(Counts::bits).sum::<f32>() + choice >= one {
            return whole;
        }
        Parts { codes, bits, columns, of_block }
    }
}

/// Joins sets of codes as long as that saves bits.
fn join_alike(codes: &mut Vec<Counts>, of_block: &mut [u16]) {
    let mut sizes: Vec<f32> = codes.iter().map(Counts::bits).collect();
    let joined_size = |a: &Counts, b: &Counts| {
        let mut both = a.clone();
        both.join(b);
        both.bits()
    };
    let mut saved: Vec<Vec<f32>> = (0..codes.len()).map(|a| (0..a).map(|b| sizes[a] + sizes[b] - joined_size(&codes[a], &codes[b])).collect()).collect();
    loop {
        let best = saved.iter().enumerate().flat_map(|(a, row)| row.iter().enumerate().map(move |(b, &saving)| (saving, a, b))).max_by(|x, y| x.0.total_cmp(&y.0));
        let Some((saving, a, b)) = best else { return };
        if saving <= 0.0 {
            return;
        }
        // The last set moves into the place that becomes free.
        let last = codes.len() - 1;
        let gone = codes.swap_remove(a);
        sizes.swap_remove(a);
        codes[b].join(&gone);
        sizes[b] = codes[b].bits();
        for group in of_block.iter_mut() {
            if usize::from(*group) == a {
                *group = b as u16;
            } else if usize::from(*group) == last {
                *group = a as u16;
            }
        }
        saved = (0..codes.len())
            .map(|x| {
                (0..x)
                    .map(|y| {
                        // Only pairs with a changed set need to be measured again.
                        let old = |at: usize| if at == a { last } else { at };
                        let (p, q) = (old(x).max(old(y)), old(x).min(old(y)));
                        if x == b || y == b { sizes[x] + sizes[y] - joined_size(&codes[x], &codes[y]) } else { saved[p][q] }
                    })
                    .collect()
            })
            .collect();
    }
}

#[cfg(test)]
mod tests {
    use super::decode::decode;
    use super::*;

    fn check(rgba: &[u8], width: usize) -> usize {
        let height = rgba.len() / 4 / width;
        let file = encode_lossless(rgba, width, height).unwrap();
        let (size, pixels) = decode(&file);
        assert_eq!(size, (width, height));
        let expected: Vec<Argb> = rgba.as_chunks::<4>().0.iter().map(to_argb).collect();
        assert!(pixels == expected, "{width} x {height}");
        file.len()
    }

    /// Repeatable numbers that look random.
    fn noise(seed: &mut u32) -> u8 {
        *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (*seed >> 24) as u8
    }

    #[test]
    fn keeps_every_pixel_whatever_the_number_of_colors() {
        for colors in [1u32, 2, 3, 4, 5, 16, 17, 200, 256, 257, 5000] {
            for (width, height) in [(1, 1), (1, 9), (9, 1), (33, 20), (150, 70)] {
                let mut seed = colors;
                let rgba: Vec<u8> = (0..width * height)
                    .flat_map(|at| {
                        // Flat areas, repeated parts and noise.
                        let pick = if at % 90 < 30 { 0 } else if at % 7 < 3 { at / 11 } else { u32::from(noise(&mut seed)) * 23 } % colors;
                        [(pick % 251) as u8, (pick / 3) as u8, (pick * 7) as u8, 255]
                    })
                    .collect();
                check(&rgba, width as usize);
            }
        }
    }

    #[test]
    fn keeps_smooth_pictures_and_soft_edges() {
        let mut seed = 5;
        let (width, height) = (300, 200);
        let rgba: Vec<u8> = (0..width * height)
            .flat_map(|at| {
                let (x, y) = (at % width, at / width);
                let grain = noise(&mut seed) % 3;
                let alpha = (x * 2).min(255) as u8;
                [(x * 255 / width) as u8 + grain / 2, (y * 250 / height) as u8 + grain, ((x + y) / 2) as u8, alpha]
            })
            .collect();
        let size = check(&rgba, width);
        assert!(size < rgba.len() / 5, "{size}");
    }

    #[test]
    fn see_through_pixels_lose_their_color() {
        let file = encode_lossless(&[9, 8, 7, 0, 1, 2, 3, 128], 2, 1).unwrap();
        assert_eq!(decode(&file).1, [0, 0x8001_0203]);
    }

    #[test]
    fn repeats_take_almost_no_room() {
        let mut seed = 1;
        let tile: Vec<u8> = (0..64 * 64).flat_map(|_| [noise(&mut seed), noise(&mut seed), noise(&mut seed), 255]).collect();
        let rgba: Vec<u8> = tile.as_chunks::<256>().0.iter().cycle().take(64 * 6).flat_map(|row| row.repeat(3)).collect();
        let size = check(&rgba, 192);
        assert!(size < 64 * 64 * 3 + 1500, "{size}");
    }

    #[test]
    fn refuses_sizes_that_do_not_fit() {
        assert!(encode_lossless(&[], 0, 0).is_none());
        assert!(encode_lossless(&[0; 8], 1, 1).is_none());
        assert!(encode_lossless(&vec![0; 16385 * 4], 16385, 1).is_none());
    }
}
