//! Fax compression (ITU-T T.4 and T.6), used by scanners and document systems for black and white pages.

/// Codes for runs of 0 to 63 and then 64, 128 … 1728 pixels. The leading 1 marks where the code starts.
#[rustfmt::skip]
const WHITE: [u16; 91] = [
    0x135, 0x47, 0x17, 0x18, 0x1b, 0x1c, 0x1e, 0x1f, 0x33, 0x34, 0x27, 0x28,
    0x48, 0x43, 0x74, 0x75, 0x6a, 0x6b, 0xa7, 0x8c, 0x88, 0x97, 0x83, 0x84,
    0xa8, 0xab, 0x93, 0xa4, 0x98, 0x102, 0x103, 0x11a, 0x11b, 0x112, 0x113, 0x114,
    0x115, 0x116, 0x117, 0x128, 0x129, 0x12a, 0x12b, 0x12c, 0x12d, 0x104, 0x105, 0x10a,
    0x10b, 0x152, 0x153, 0x154, 0x155, 0x124, 0x125, 0x158, 0x159, 0x15a, 0x15b, 0x14a,
    0x14b, 0x132, 0x133, 0x134, 0x3b, 0x32, 0x57, 0xb7, 0x136, 0x137, 0x164, 0x165,
    0x168, 0x167, 0x2cc, 0x2cd, 0x2d2, 0x2d3, 0x2d4, 0x2d5, 0x2d6, 0x2d7, 0x2d8, 0x2d9,
    0x2da, 0x2db, 0x298, 0x299, 0x29a, 0x58, 0x29b,
];

/// The same for black runs.
#[rustfmt::skip]
const BLACK: [u16; 91] = [
    0x437, 0xa, 0x7, 0x6, 0xb, 0x13, 0x12, 0x23, 0x45, 0x44, 0x84, 0x85,
    0x87, 0x104, 0x107, 0x218, 0x417, 0x418, 0x408, 0x867, 0x868, 0x86c, 0x837, 0x828,
    0x817, 0x818, 0x10ca, 0x10cb, 0x10cc, 0x10cd, 0x1068, 0x1069, 0x106a, 0x106b, 0x10d2, 0x10d3,
    0x10d4, 0x10d5, 0x10d6, 0x10d7, 0x106c, 0x106d, 0x10da, 0x10db, 0x1054, 0x1055, 0x1056, 0x1057,
    0x1064, 0x1065, 0x1052, 0x1053, 0x1024, 0x1037, 0x1038, 0x1027, 0x1028, 0x1058, 0x1059, 0x102b,
    0x102c, 0x105a, 0x1066, 0x1067, 0x40f, 0x10c8, 0x10c9, 0x105b, 0x1033, 0x1034, 0x1035, 0x206c,
    0x206d, 0x204a, 0x204b, 0x204c, 0x204d, 0x2072, 0x2073, 0x2074, 0x2075, 0x2076, 0x2077, 0x2052,
    0x2053, 0x2054, 0x2055, 0x205a, 0x205b, 0x2064, 0x2065,
];

/// Runs of 1792, 1856 … 2560 pixels of either colour.
#[rustfmt::skip]
const LONG: [u16; 13] = [
    0x808, 0x80c, 0x80d, 0x1012, 0x1013, 0x1014, 0x1015, 0x1016, 0x1017, 0x101c, 0x101d, 0x101e,
    0x101f,
];

/// How the rows of a strip are written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Scheme {
    /// Every row on its own, starting at a whole byte.
    Rle,
    /// Rows separated by end-of-line codes; some may refer to the row above.
    Group3,
    /// Every row refers to the row above.
    Group4,
}

const LONGEST_CODE: u32 = 13;

/// What the next 13 bits start with: the run length and how many bits it took. No bits means no such code.
struct Runs(Vec<(u16, u8)>);

impl Runs {
    fn new(own: &[u16]) -> Self {
        let mut table = vec![(0, 0); 1 << LONGEST_CODE];
        let lengths = (0..64).chain((64..=1728).step_by(64)).zip(own);
        for (run, &marked) in lengths.chain((1792..=2560).step_by(64).zip(&LONG)) {
            let bits = marked.ilog2();
            let first = usize::from(marked ^ (1 << bits)) << (LONGEST_CODE - bits);
            table[first..first + (1 << (LONGEST_CODE - bits))].fill((run, bits as u8));
        }
        Self(table)
    }
}

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    /// The next bits, with zeros after the end.
    fn peek(&self, count: u32) -> u32 {
        let from = self.at / 8;
        let window = (0..4).fold(0u32, |all, index| all << 8 | u32::from(self.data.get(from + index).copied().unwrap_or(0)));
        (window << (self.at % 8)) >> (32 - count)
    }

    fn ended(&self) -> bool {
        self.at >= self.data.len() * 8
    }

    /// A whole run: any number of long codes followed by one below 64.
    fn run(&mut self, runs: &Runs) -> Option<usize> {
        let mut total = 0;
        loop {
            let (run, bits) = runs.0[self.peek(LONGEST_CODE) as usize];
            if bits == 0 {
                return None;
            }
            self.at += usize::from(bits);
            total += usize::from(run);
            if run < 64 {
                return Some(total);
            }
        }
    }

    fn bit(&mut self) -> bool {
        self.at += 1;
        self.data.get((self.at - 1) / 8).is_some_and(|byte| byte >> (7 - (self.at - 1) % 8) & 1 == 1)
    }

    /// Passes an end-of-line code (eleven zeros and a one) and the zeros that fill up the byte before it.
    fn pass_line_end(&mut self) -> bool {
        if self.peek(11) != 0 {
            return false;
        }
        self.at += 11;
        while !self.ended() && !self.bit() {}
        true
    }

    fn find_line_end(&mut self) {
        while !self.ended() && self.peek(11) != 0 {
            self.at += 1;
        }
    }
}

/// Where the colour changes in a row, starting with the first black pixel.
type Changes = Vec<usize>;

/// Changing twice at the same place is no change.
fn change_at(row: &mut Changes, at: usize) {
    if row.last() == Some(&at) {
        row.pop();
    } else {
        row.push(at);
    }
}

fn read_row(bits: &mut Bits, tables: &[Runs; 2], width: usize, row: &mut Changes) -> bool {
    let mut at = 0;
    let mut black = false;
    while at < width {
        let Some(run) = bits.run(&tables[usize::from(black)]) else {
            return false;
        };
        at = (at + run).min(width);
        change_at(row, at);
        black = !black;
    }
    true
}

/// Reads a row that is described by its differences from the row above.
fn read_row_like(bits: &mut Bits, tables: &[Runs; 2], width: usize, above: &Changes, row: &mut Changes) -> bool {
    let mut at = 0;
    let mut black = false;
    let mut started = false;
    let mut near = 0;
    while at < width {
        // The next change above, past where this row is now.
        while near > 0 && above.get(near - 1).is_none_or(|&change| change > at) {
            near -= 1;
        }
        while above.get(near).is_some_and(|&change| change < at || (change == at && started)) {
            near += 1;
        }
        // It has to be a change to the other colour.
        if (near % 2 == 1) != black {
            near += 1;
        }
        let first = above.get(near).copied().unwrap_or(width);
        let second = above.get(near + 1).copied().unwrap_or(width);
        let next = bits.peek(7);
        let (length, offset) = match next {
            _ if next >> 6 == 0b1 => (1, 0),
            _ if next >> 4 == 0b011 => (3, 1),
            _ if next >> 4 == 0b010 => (3, -1),
            _ if next >> 4 == 0b001 => {
                bits.at += 3;
                for colour in [black, !black] {
                    let Some(run) = bits.run(&tables[usize::from(colour)]) else {
                        return false;
                    };
                    at = (at + run).min(width);
                    change_at(row, at);
                }
                started = true;
                continue;
            }
            _ if next >> 3 == 0b0001 => {
                bits.at += 4;
                at = second;
                started = true;
                continue;
            }
            _ if next >> 1 == 0b000011 => (6, 2),
            _ if next >> 1 == 0b000010 => (6, -2),
            0b0000011 => (7, 3),
            0b0000010 => (7, -3),
            _ => return false,
        };
        bits.at += length;
        let change = first.saturating_add_signed(offset).min(width);
        if change < at {
            return false;
        }
        at = change;
        change_at(row, at);
        black = !black;
        started = true;
    }
    true
}

/// Unpacks a strip into rows of one bit per pixel, 1 for black. Rows that cannot be read stay white.
pub(super) fn decode(data: &[u8], scheme: Scheme, mixed: bool, width: usize, height: usize) -> Vec<u8> {
    let stride = width.div_ceil(8);
    let mut output = vec![0u8; stride * height];
    let tables = [Runs::new(&WHITE), Runs::new(&BLACK)];
    let mut bits = Bits { data, at: 0 };
    let mut above = Changes::new();
    let mut row = Changes::new();
    for line in output.chunks_exact_mut(stride) {
        if bits.ended() {
            break;
        }
        row.clear();
        let read = match scheme {
            Scheme::Rle => {
                bits.at = bits.at.next_multiple_of(8);
                read_row(&mut bits, &tables, width, &mut row)
            }
            Scheme::Group4 => read_row_like(&mut bits, &tables, width, &above, &mut row),
            Scheme::Group3 => {
                let like_above = bits.pass_line_end() && mixed && !bits.bit();
                // Two in a row mark the end of the page.
                if bits.peek(11) == 0 {
                    break;
                }
                if like_above { read_row_like(&mut bits, &tables, width, &above, &mut row) } else { read_row(&mut bits, &tables, width, &mut row) }
            }
        };
        if !read && scheme == Scheme::Group3 {
            bits.find_line_end();
            // A damaged row looks best as a copy of the one above.
            row.clone_from(&above);
        }
        for pair in row.chunks(2) {
            fill(line, pair[0], pair.get(1).copied().unwrap_or(width));
        }
        // From here on every row depends on this one.
        if !read && scheme == Scheme::Group4 {
            break;
        }
        core::mem::swap(&mut above, &mut row);
    }
    output
}

/// Sets the bits from `from` up to `to`.
fn fill(line: &mut [u8], from: usize, to: usize) {
    if from >= to {
        return;
    }
    let (first, last) = (from / 8, (to - 1) / 8);
    let head = 0xffu8 >> (from % 8);
    let tail = 0xffu8 << (7 - (to - 1) % 8);
    if first == last {
        line[first] |= head & tail;
        return;
    }
    line[first] |= head;
    line[first + 1..last].fill(0xff);
    line[last] |= tail;
}

#[cfg(test)]
mod tests {
    use super::*;

    const PICTURE: [&str; 9] = [
        "....##......####........",
        "...####....##..##.......",
        "..##..##...##..##.......",
        "..######....#####.......",
        "..##..##.......##.......",
        "..##..##....####........",
        "........................",
        "########################",
        "#......................#",
    ];

    // The same picture, packed by libtiff.
    const RLE: &str = "bf9cc0877bfe7df8dff072b3f07dfffc7dfb73503502e03540d0";
    const GROUP3_WHOLE_BYTES: &str = "0001bf9cc001877bfe00017df8dff00172b3f0017dfffc00017dfb7300015000013502e0013540d0";
    const GROUP3_MIXED: &str = "001dfce60024d022fc006fbf1bfe0028d8e0037dfffc005e094006a00044d40b800cd50340";
    const GROUP4: &str = "379e74d022fd022ffe363cef07f82511193502f281c0040040";

    fn bytes(hex: &str) -> Vec<u8> {
        hex.as_bytes().chunks(2).map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap()).collect()
    }

    fn drawn(rows: &[u8]) -> Vec<String> {
        rows.chunks(3).map(|row| row.iter().map(|byte| format!("{byte:08b}")).collect::<String>().replace('0', ".").replace('1', "#")).collect()
    }

    #[test]
    fn reads_every_way_of_writing_a_page() {
        for (packed, scheme, mixed) in
            [(RLE, Scheme::Rle, false), (GROUP3_WHOLE_BYTES, Scheme::Group3, false), (GROUP3_MIXED, Scheme::Group3, true), (GROUP4, Scheme::Group4, false)]
        {
            assert_eq!(drawn(&decode(&bytes(packed), scheme, mixed, 24, 9)), PICTURE, "{scheme:?} {mixed}");
        }
    }

    #[test]
    fn codes_cover_every_length() {
        for own in [&WHITE, &BLACK] {
            let Runs(table) = Runs::new(own);
            // Only what starts with eight zeros is left for the end of a line.
            assert!(table[1 << (LONGEST_CODE - 7)..].iter().all(|&(_, bits)| bits > 0));
            let mut runs: Vec<u16> = table.iter().filter(|entry| entry.1 > 0).map(|entry| entry.0).collect();
            runs.sort_unstable();
            runs.dedup();
            assert_eq!(runs, (0..64).chain((64..=2560).step_by(64)).collect::<Vec<u16>>());
        }
    }

    #[test]
    fn carries_on_after_a_damaged_row() {
        let mut packed = bytes(GROUP3_WHOLE_BYTES);
        // Zeros inside the third row.
        packed[14] = 0;
        let rows = drawn(&decode(&packed, Scheme::Group3, false, 24, 9));
        assert_eq!(rows[..2], PICTURE[..2]);
        assert_eq!(rows[rows.len() - 2..], PICTURE[7..], "{rows:#?}");
    }

    #[test]
    fn leaves_missing_rows_white() {
        for scheme in [Scheme::Rle, Scheme::Group3, Scheme::Group4] {
            assert_eq!(decode(&[], scheme, false, 24, 9), [0; 27]);
        }
        let rows = drawn(&decode(&bytes(GROUP4)[..6], Scheme::Group4, false, 24, 9));
        assert_eq!(rows[..2], PICTURE[..2]);
        assert_eq!(rows[8], PICTURE[6]);
    }
}
