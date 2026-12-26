//! Reads what a HEIF container (HEIC and AVIF) says about its main picture: size, rotation and EXIF block.

/// Boxes nested or repeated beyond this are not something a camera writes.
const MAX_BOXES: usize = 4096;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Heif<'a> {
    /// Stored size, before `quarter_turn` is applied.
    pub size: Option<(u32, u32)>,
    /// Shown rotated by 90° or 270°.
    pub quarter_turn: bool,
    /// The TIFF block, without the container's own header.
    pub exif: Option<&'a [u8]>,
    pub xmp: bool,
}

struct Boxes<'a> {
    data: &'a [u8],
    left: usize,
}

fn boxes(data: &[u8]) -> Boxes<'_> {
    Boxes { data, left: MAX_BOXES }
}

impl<'a> Iterator for Boxes<'a> {
    type Item = ([u8; 4], &'a [u8]);

    fn next(&mut self) -> Option<Self::Item> {
        self.left = self.left.checked_sub(1)?;
        let kind: [u8; 4] = self.data.get(4..8)?.try_into().ok()?;
        let (header, size) = match be(self.data, 0, 4)? {
            0 => (8, self.data.len()),
            1 => (16, be(self.data, 8, 8)?),
            size => (8, size),
        };
        let body = self.data.get(header..size)?;
        self.data = &self.data[size..];
        Some((kind, body))
    }
}

/// Big-endian number of 0 to 8 bytes.
fn be(data: &[u8], at: usize, bytes: usize) -> Option<usize> {
    let slice = data.get(at..at.checked_add(bytes)?)?;
    usize::try_from(slice.iter().fold(0u64, |value, &byte| (value << 8) | u64::from(byte))).ok()
}

fn child<'a>(data: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(data).find(|(found, _)| found == kind).map(|(_, body)| body)
}

pub fn read_heif(data: &[u8]) -> Option<Heif<'_>> {
    // `meta` starts with a version and flags.
    let meta = child(data, b"meta")?.get(4..)?;
    let mut heif = Heif::default();

    if let Some(main) = child(meta, b"pitm").and_then(primary_item)
        && let Some(properties) = child(meta, b"iprp")
        && let Some(values) = child(properties, b"ipco")
        && let Some(indices) = child(properties, b"ipma").and_then(|links| property_indices(links, main))
    {
        for index in indices {
            match index.checked_sub(1).and_then(|skip| boxes(values).nth(skip)) {
                Some((kind, body)) if &kind == b"ispe" => {
                    heif.size = be(body, 4, 4).zip(be(body, 8, 4)).map(|(w, h)| (w as u32, h as u32));
                }
                Some((kind, body)) if &kind == b"irot" => heif.quarter_turn = body.first().is_some_and(|turn| turn & 1 == 1),
                _ => {}
            }
        }
    }

    let items = child(meta, b"iinf");
    // A `mime` item describes the picture in XML; nothing else is stored that way.
    heif.xmp = items.and_then(|items| find_item(items, b"mime")).is_some();
    heif.exif = items
        .and_then(|items| find_item(items, b"Exif"))
        .and_then(|item| item_bytes(data, meta, item))
        // The first four bytes say how far away the TIFF block starts.
        .and_then(|bytes| bytes.get(be(bytes, 0, 4)?.checked_add(4)?..));
    Some(heif)
}

/// Where the TIFF block with the EXIF fields starts and ends in the file.
pub fn exif_range(data: &[u8]) -> Option<(usize, usize)> {
    let exif = read_heif(data)?.exif?;
    let from = exif.as_ptr() as usize - data.as_ptr() as usize;
    Some((from, from + exif.len()))
}

fn primary_item(pitm: &[u8]) -> Option<usize> {
    be(pitm, 4, if pitm.first()? == &0 { 2 } else { 4 })
}

/// 1-based positions in `ipco` of the properties that belong to `item`.
fn property_indices(ipma: &[u8], item: usize) -> Option<Vec<usize>> {
    let id_bytes = if ipma.first()? == &0 { 2 } else { 4 };
    let wide = ipma.get(3)? & 1 == 1;
    let mut at = 8;
    for _ in 0..be(ipma, 4, 4)?.min(MAX_BOXES) {
        let id = be(ipma, at, id_bytes)?;
        let count = be(ipma, at + id_bytes, 1)?;
        at += id_bytes + 1;
        let bytes = if wide { 2 } else { 1 };
        if id == item {
            // The top bit only says whether the property may be ignored.
            return (0..count).map(|k| Some(be(ipma, at + k * bytes, bytes)? & if wide { 0x7FFF } else { 0x7F })).collect();
        }
        at += count * bytes;
    }
    None
}

fn find_item(iinf: &[u8], wanted: &[u8; 4]) -> Option<usize> {
    let start = if iinf.first()? == &0 { 6 } else { 8 };
    boxes(iinf.get(start..)?).find_map(|(kind, body)| {
        let id_bytes = match (&kind, body.first()?) {
            (b"infe", 2) => 2,
            (b"infe", 3) => 4,
            _ => return None,
        };
        // Item number, protection index, then the type.
        (body.get(6 + id_bytes..10 + id_bytes)? == wanted).then(|| be(body, 4, id_bytes))?
    })
}

/// Bytes of an item stored in one piece, either in the file or inside `meta`.
fn item_bytes<'a>(data: &'a [u8], meta: &'a [u8], item: usize) -> Option<&'a [u8]> {
    let iloc = child(meta, b"iloc")?;
    let version = *iloc.first()?;
    let sizes = be(iloc, 4, 2)?;
    let [offset_bytes, length_bytes, base_bytes, index_bytes] = [sizes >> 12, sizes >> 8 & 15, sizes >> 4 & 15, sizes & 15];
    if [offset_bytes, length_bytes, base_bytes, index_bytes].iter().any(|&bytes| bytes > 8) {
        return None;
    }
    let index_bytes = if version == 0 { 0 } else { index_bytes };
    let id_bytes = if version < 2 { 2 } else { 4 };
    let count = be(iloc, 6, id_bytes)?;
    let mut at = 6 + id_bytes;
    for _ in 0..count.min(MAX_BOXES) {
        let id = be(iloc, at, id_bytes)?;
        at += id_bytes;
        let inside_meta = version > 0 && {
            at += 2;
            be(iloc, at - 2, 2)? & 15 == 1
        };
        at += 2;
        let base = be(iloc, at, base_bytes)?;
        let extents = be(iloc, at + base_bytes, 2)?;
        at += base_bytes + 2;
        if id == item {
            let start = base.checked_add(be(iloc, at + index_bytes, offset_bytes)?)?;
            let length = be(iloc, at + index_bytes + offset_bytes, length_bytes)?;
            let source = if inside_meta { child(meta, b"idat")? } else { data };
            return (extents == 1).then(|| source.get(start..start.checked_add(length)?))?;
        }
        at += extents * (index_bytes + offset_bytes + length_bytes);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::photo_edit::{EditError, PhotoEdit, edit_photo};

    fn make(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
        let body = parts.concat();
        [&(body.len() as u32 + 8).to_be_bytes()[..], kind, &body].concat()
    }

    /// Item 1 is a 512 px tile, item 2 the 4032 × 3024 picture turned by 90°, item 3 the EXIF block.
    fn sample(exif: &[u8], inside_meta: bool) -> Vec<u8> {
        let ftyp = make(b"ftyp", &[b"heic\0\0\0\0mif1heic"]);
        let stored = [&6u32.to_be_bytes()[..], b"Exif\0\0", exif].concat();
        let item = |id: u16, kind: &[u8; 4]| make(b"infe", &[&[2, 0, 0, 0], &id.to_be_bytes(), &[0, 0], kind, b"\0"]);
        let ispe = |w: u32, h: u32| make(b"ispe", &[&[0; 4], &w.to_be_bytes(), &h.to_be_bytes()]);
        let build = |offset: u32| {
            make(b"meta", &[
                &[0; 4],
                &make(b"pitm", &[&[0; 4], &2u16.to_be_bytes()]),
                &make(b"iinf", &[&[0; 4], &4u16.to_be_bytes(), &item(1, b"hvc1"), &item(2, b"grid"), &item(3, b"Exif"), &item(4, b"mime")]),
                &make(b"iloc", &[
                    &[1, 0, 0, 0, 0x44, 0, 0, 1],
                    &3u16.to_be_bytes(), &[0, u8::from(inside_meta)], &[0, 0], &1u16.to_be_bytes(),
                    &offset.to_be_bytes(), &(stored.len() as u32).to_be_bytes(),
                ]),
                &make(b"iprp", &[
                    &make(b"ipco", &[&ispe(512, 512), &ispe(4032, 3024), &make(b"irot", &[&[1]])]),
                    &make(b"ipma", &[&[0; 4], &2u32.to_be_bytes(), &[0, 1, 1, 0x81], &[0, 2, 2, 2, 0x83]]),
                ]),
                &make(b"idat", &[if inside_meta { &stored } else { &[] }]),
            ])
        };
        let start = if inside_meta { 0 } else { ftyp.len() + build(0).len() + 8 };
        [ftyp, build(start as u32), make(b"mdat", &[if inside_meta { &[] } else { &stored }])].concat()
    }

    #[test]
    fn reads_the_main_picture_instead_of_a_tile() {
        for inside_meta in [false, true] {
            let data = sample(b"II*\0rest", inside_meta);
            let (from, to) = exif_range(&data).expect("exif");
            assert_eq!(&data[from..to], b"II*\0rest");
            assert_eq!(read_heif(&data), Some(Heif { size: Some((4032, 3024)), quarter_turn: true, exif: Some(b"II*\0rest"), xmp: true }));
        }
    }

    /// These files list positions elsewhere, so a note only changes where it already is.
    #[test]
    fn changes_the_date_in_place_or_not_at_all() {
        let edit = PhotoEdit { moment: Some(*b"2024:02:29 08:05:09"), dpi: None };
        let dates = |digits: &[u8]| {
            let entry = |tag: u16, at: u32| [&tag.to_be_bytes()[..], &[0, 2, 0, 0, 0, 20], &at.to_be_bytes()].concat();
            let first = [&[0, 2][..], &entry(0x0132, 80), &[0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38], &[0; 4]].concat();
            let shot = [&[0, 1][..], &entry(0x9003, 56), &[0; 4]].concat();
            [b"MM\0*\0\0\0\x08", &first[..], &shot, digits, b"\0\0\0\0\0", digits, b"\0"].concat()
        };
        for inside_meta in [false, true] {
            let after = edit_photo(&sample(&dates(b"2020:01:01 00:00:00"), inside_meta), &edit);
            assert_eq!(after, Ok(sample(&dates(b"2024:02:29 08:05:09"), inside_meta)));
            assert_eq!(edit_photo(&sample(b"MM\0*\0\0\0\x08\0\0\0\0\0\0", inside_meta), &edit), Err(EditError::NoRoom));
        }
    }

    #[test]
    fn survives_every_truncation_and_flipped_byte() {
        let data = sample(b"II*\0rest", false);
        for end in 0..data.len() {
            let _ = read_heif(&data[..end]);
        }
        for at in 0..data.len() {
            for value in [0, 1, 0x7F, 0xFF] {
                let mut broken = data.clone();
                broken[at] = value;
                let _ = read_heif(&broken);
            }
        }
    }
}
