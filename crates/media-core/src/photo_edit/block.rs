//! Changes single fields of an EXIF block, which is a small TIFF file, or of a real TIFF file.
//!
//! Cameras keep private data at absolute positions, so nothing that is already there moves:
//! a value of the same size is replaced where it is, anything else goes at the end.

use crate::exif::{read_u16, read_u32};

const TEXT: u16 = 2;
const SHORT: u16 = 3;
const LONG: u16 = 4;
const FRACTION: u16 = 5;
const RAW: u16 = 7;

const X_RESOLUTION: u16 = 0x011A;
const Y_RESOLUTION: u16 = 0x011B;
const RESOLUTION_UNIT: u16 = 0x0128;
const CHANGED: u16 = 0x0132;
const XMP: u16 = 0x02BC;
const EXIF_TABLE: u16 = 0x8769;
const EXIF_VERSION: u16 = 0x9000;
const TAKEN: u16 = 0x9003;
const DIGITIZED: u16 = 0x9004;

/// Where the position of the first table is written.
const FIRST_TABLE: usize = 4;
const MAX_FIELDS: usize = 4096;
/// A TIFF file has one table per page.
const MAX_PAGES: usize = 10_000;

/// `2026:12:25 14:03:22`
pub type Moment = [u8; 19];

pub struct Block {
    pub bytes: Vec<u8>,
    le: bool,
    /// Whether new data may be added at the end.
    pub may_grow: bool,
}

struct Field {
    tag: u16,
    kind: u16,
    count: u32,
    bytes: Vec<u8>,
}

impl Block {
    pub fn open(bytes: Vec<u8>, may_grow: bool) -> Option<Self> {
        let le = match bytes.get(..2)? {
            b"II" => true,
            b"MM" => false,
            _ => return None,
        };
        (read_u16(&bytes, 2, le)? == 42).then_some(Self { bytes, le, may_grow })
    }

    /// A block without any table yet.
    pub fn empty() -> Self {
        Self { bytes: b"II*\0\0\0\0\0".to_vec(), le: true, may_grow: true }
    }

    /// Writes the moment into all three places programs look at. False when it had to fit in place and could not.
    pub fn set_moment(&mut self, moment: &Moment) -> Option<bool> {
        let text = |tag| Field { tag, kind: TEXT, count: 20, bytes: [moment.as_slice(), b"\0"].concat() };
        let mut first = vec![text(CHANGED)];
        let is_new = self.find(FIRST_TABLE, EXIF_TABLE).is_none();
        if is_new {
            // Filled in below, once that table exists.
            first.push(Field { tag: EXIF_TABLE, kind: LONG, count: 1, bytes: vec![0; 4] });
        }
        self.set(FIRST_TABLE, first)?;
        let Some(link) = self.find(FIRST_TABLE, EXIF_TABLE) else {
            return Some(false);
        };
        let mut shot = vec![text(TAKEN), text(DIGITIZED)];
        if is_new {
            shot.push(Field { tag: EXIF_VERSION, kind: RAW, count: 4, bytes: b"0232".to_vec() });
        }
        self.set(link, shot)?;
        // The TIFF format has its own field for XMP.
        if let Some(entry) = self.find(FIRST_TABLE, XMP)
            && let Some(at) = self.long(entry)
            && let Some(size) = self.long(entry - 4)
            && let Some(xmp) = at.checked_add(size).and_then(|end| self.bytes.get_mut(at..end))
        {
            super::text::set_xmp_moment(xmp, moment);
        }
        let taken = self.find(link, TAKEN).and_then(|entry| self.long(entry));
        Some(taken.is_some_and(|at| self.bytes.get(at..at + moment.len()) == Some(moment)))
    }

    /// Writes the resolution, for every page of a TIFF file. False when it had to fit in place and could not.
    pub fn set_dpi(&mut self, dpi: u32, every_page: bool) -> Option<bool> {
        let mut link = FIRST_TABLE;
        let mut seen = Vec::new();
        for _ in 0..MAX_PAGES {
            let [x, y] = [X_RESOLUTION, Y_RESOLUTION].map(|tag| self.fraction(self.find(link, tag)?));
            let fields = vec![
                self.fraction_field(X_RESOLUTION, (dpi, 1)),
                self.fraction_field(Y_RESOLUTION, other_side(dpi, x.zip(y))),
                Field { tag: RESOLUTION_UNIT, kind: SHORT, count: 1, bytes: self.two(2).to_vec() },
            ];
            self.set(link, fields)?;
            let done = self.find(link, X_RESOLUTION).and_then(|entry| self.fraction(entry)) == Some((dpi, 1));
            if !done || !every_page {
                return Some(done);
            }
            let table = self.long(link)?;
            seen.push(table);
            link = table.checked_add(2 + self.count(table)? * 12)?;
            match self.long(link) {
                Some(next) if next != 0 && !seen.contains(&next) && self.count(next).is_some() => {}
                _ => return Some(true),
            }
        }
        None
    }

    /// Puts fields into the table that `link` points at.
    fn set(&mut self, link: usize, fields: Vec<Field>) -> Option<()> {
        let table = self.long(link)?;
        let count = if table == 0 { 0 } else { self.count(table)? };
        let mut entries: Vec<[u8; 12]> = self.bytes.get(table + 2..table + 2 + count * 12)?.as_chunks().0.to_vec();
        let mut has_more = false;
        for Field { tag, kind, count, bytes } in fields {
            let found = entries.iter().position(|entry| read_u16(entry, 0, self.le) == Some(tag));
            if found.is_none() && !self.may_grow {
                continue;
            }
            let mut value = [0; 4];
            if let Some(space) = value.get_mut(..bytes.len()) {
                space.copy_from_slice(&bytes);
            } else {
                let place = found.and_then(|index| {
                    let same = read_u16(&entries[index], 2, self.le)? == kind && read_u32(&entries[index], 4, self.le)? == count;
                    let at = read_u32(&entries[index], 8, self.le)? as usize;
                    (same && at >= 8 && at.checked_add(bytes.len())? <= self.bytes.len()).then_some(at)
                });
                let at = match place {
                    Some(at) => {
                        self.bytes[at..at + bytes.len()].copy_from_slice(&bytes);
                        at
                    }
                    None if self.may_grow => self.append(&bytes)?,
                    None => continue,
                };
                value = self.four(u32::try_from(at).ok()?);
            }
            let mut entry = [0; 12];
            entry[..2].copy_from_slice(&self.two(tag));
            entry[2..4].copy_from_slice(&self.two(kind));
            entry[4..8].copy_from_slice(&self.four(count));
            entry[8..].copy_from_slice(&value);
            match found {
                Some(index) => entries[index] = entry,
                None => {
                    // Tables are sorted by field number.
                    let index = entries.iter().position(|other| read_u16(other, 0, self.le) > Some(tag)).unwrap_or(entries.len());
                    entries.insert(index, entry);
                    has_more = true;
                }
            }
        }
        let table_bytes = entries.concat();
        if !has_more {
            self.bytes.get_mut(table + 2..table + 2 + table_bytes.len())?.copy_from_slice(&table_bytes);
            return Some(());
        }
        let next = if table == 0 { 0 } else { read_u32(&self.bytes, table + 2 + count * 12, self.le).unwrap_or(0) };
        let grown = [&self.two(u16::try_from(entries.len()).ok()?)[..], &table_bytes, &self.four(next)].concat();
        let at = u32::try_from(self.append(&grown)?).ok()?;
        let at = self.four(at);
        self.bytes.get_mut(link..link + 4)?.copy_from_slice(&at);
        Some(())
    }

    /// Everything starts at an even position.
    fn append(&mut self, bytes: &[u8]) -> Option<usize> {
        if self.bytes.len() % 2 == 1 {
            self.bytes.push(0);
        }
        let at = self.bytes.len();
        u32::try_from(at.checked_add(bytes.len())?).ok()?;
        self.bytes.extend_from_slice(bytes);
        Some(at)
    }

    /// Position of the value, or of the pointer to it, of a field in the table that `link` points at.
    fn find(&self, link: usize, tag: u16) -> Option<usize> {
        let table = self.long(link).filter(|&table| table != 0)?;
        (0..self.count(table)?).map(|index| table + 2 + index * 12).find(|&entry| read_u16(&self.bytes, entry, self.le) == Some(tag)).map(|entry| entry + 8)
    }

    /// Number of fields in a table that lies completely inside the block.
    fn count(&self, table: usize) -> Option<usize> {
        let count = read_u16(&self.bytes, table, self.le)? as usize;
        (count <= MAX_FIELDS && table + 2 + count * 12 <= self.bytes.len()).then_some(count)
    }

    fn long(&self, at: usize) -> Option<usize> {
        read_u32(&self.bytes, at, self.le).map(|value| value as usize)
    }

    fn fraction(&self, entry: usize) -> Option<(u32, u32)> {
        let at = self.long(entry)?;
        Some((read_u32(&self.bytes, at, self.le)?, read_u32(&self.bytes, at.checked_add(4)?, self.le)?))
    }

    fn fraction_field(&self, tag: u16, (top, bottom): (u32, u32)) -> Field {
        Field { tag, kind: FRACTION, count: 1, bytes: [self.four(top), self.four(bottom)].concat() }
    }

    fn two(&self, value: u16) -> [u8; 2] {
        if self.le { value.to_le_bytes() } else { value.to_be_bytes() }
    }

    fn four(&self, value: u32) -> [u8; 4] {
        if self.le { value.to_le_bytes() } else { value.to_be_bytes() }
    }
}

/// Faxes have a different density in each direction. Making them equal would squash the page, so the relation stays.
fn other_side(dpi: u32, old: Option<((u32, u32), (u32, u32))>) -> (u32, u32) {
    let ratio = old.map_or(1.0, |(x, y)| (f64::from(y.0) * f64::from(x.1)) / (f64::from(y.1) * f64::from(x.0)));
    match scale(dpi, ratio) {
        Some(hundredths) => (hundredths, 100),
        None => (dpi, 1),
    }
}

/// The density of the other direction in hundredths, or nothing when both are the same.
pub fn scale(dpi: u32, ratio: f64) -> Option<u32> {
    ((0.1..=10.0).contains(&ratio) && (ratio - 1.0).abs() > 0.005).then(|| (f64::from(dpi) * ratio * 100.0).round() as u32)
}
