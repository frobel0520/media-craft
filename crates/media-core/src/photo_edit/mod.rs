//! Changes the date a photo was taken and its print resolution without touching the picture.

mod block;
#[cfg(test)]
mod tests;
mod text;

pub use block::Moment;

use crate::crc32::crc32;
use crate::exif::EXIF_PREFIX;
use crate::format::{ImageFormat, detect_format, parse_dimensions};
use crate::heif::exif_range;
use block::{Block, scale};
use text::{PHOTOSHOP, set_photoshop_dpi, set_photoshop_moment, set_xmp_dpi, set_xmp_moment};

pub const XMP_PREFIX: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const PNG_XMP: &[u8] = b"XML:com.adobe.xmp\0";
/// Windows takes the date of a PNG from here.
const PNG_MOMENT: &[u8] = b"Creation Time\0";
const JFIF: &[u8] = b"JFIF\0";
/// 0.0254 m is one inch.
const INCHES_PER_METRE: f64 = 1.0 / 0.0254;

/// Name and content of a piece of a PNG or WebP file.
type Chunk = ([u8; 4], Vec<u8>);

#[derive(Debug, Clone, Copy, Default)]
pub struct PhotoEdit {
    pub moment: Option<Moment>,
    pub dpi: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditError {
    Unsupported,
    Damaged,
    /// The format allows no more notes, or this file has no field that could be changed in place.
    NoRoom,
}

pub fn edit_photo(data: &[u8], edit: &PhotoEdit) -> Result<Vec<u8>, EditError> {
    match detect_format(data) {
        ImageFormat::Jpeg => edit_jpeg(data, edit),
        ImageFormat::Png => edit_png(data, edit),
        ImageFormat::Webp => edit_webp(data, edit),
        ImageFormat::Tiff => edit_block(Some(data), edit, Role::File),
        ImageFormat::Heic | ImageFormat::Avif => edit_heif(data, edit),
        _ => Err(EditError::Unsupported),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    /// A TIFF file is built like one big EXIF block, with a table per page.
    File,
    /// The only place that states the resolution.
    Alone,
    /// The file states the resolution somewhere else; the block only has to agree if it says anything.
    Beside,
}

fn edit_block(old: Option<&[u8]>, edit: &PhotoEdit, role: Role) -> Result<Vec<u8>, EditError> {
    let mut block = match old {
        Some(old) => Block::open(old.to_vec(), true).ok_or(EditError::Damaged)?,
        None => Block::empty(),
    };
    if let Some(dpi) = edit.dpi {
        block.may_grow = role != Role::Beside;
        block.set_dpi(dpi, role == Role::File).ok_or(EditError::Damaged)?;
        block.may_grow = true;
    }
    if let Some(moment) = &edit.moment {
        block.set_moment(moment).ok_or(EditError::Damaged)?;
    }
    Ok(block.bytes)
}

/// Positions inside these containers are listed elsewhere in the file, so only fields that exist are changed.
fn edit_heif(data: &[u8], edit: &PhotoEdit) -> Result<Vec<u8>, EditError> {
    let (from, to) = exif_range(data).ok_or(EditError::NoRoom)?;
    let mut block = Block::open(data[from..to].to_vec(), false).ok_or(EditError::Damaged)?;
    let done = edit.dpi.is_none_or(|dpi| block.set_dpi(dpi, false) == Some(true)) && edit.moment.is_none_or(|moment| block.set_moment(&moment) == Some(true));
    if !done || block.bytes.len() != to - from {
        return Err(EditError::NoRoom);
    }
    Ok([&data[..from], &block.bytes, &data[to..]].concat())
}

fn edit_jpeg(data: &[u8], edit: &PhotoEdit) -> Result<Vec<u8>, EditError> {
    // Marker and content of everything in front of the first scan.
    let mut segments: Vec<(u8, Vec<u8>)> = Vec::new();
    let mut at = 2;
    let rest = loop {
        if data.get(at) != Some(&0xFF) {
            return Err(EditError::Damaged);
        }
        let Some(&marker) = data.get(at + 1) else { return Err(EditError::Damaged) };
        match marker {
            0xFF => at += 1,
            0xDA => break &data[at..],
            0xD8 | 0xD9 | 0x01 | 0xD0..=0xD7 => return Err(EditError::Damaged),
            _ => {
                let size = data.get(at + 2..at + 4).map(|size| usize::from(size[0]) << 8 | usize::from(size[1])).unwrap_or(0);
                let content = (size >= 2).then(|| data.get(at + 4..at + 2 + size)).flatten().ok_or(EditError::Damaged)?;
                segments.push((marker, content.to_vec()));
                at += 2 + size;
            }
        }
    };

    let has_jfif = segments.iter().any(|(marker, content)| *marker == 0xE0 && content.starts_with(JFIF) && content.len() >= 12);
    let exif = segments.iter().position(|(marker, content)| *marker == 0xE1 && content.starts_with(EXIF_PREFIX));
    for (marker, content) in &mut segments {
        match marker {
            0xE0 if has_jfif && content.starts_with(JFIF) => {
                if let Some(dpi) = edit.dpi {
                    let side = |at: usize| f64::from(u16::from_be_bytes([content[at], content[at + 1]]));
                    let other = scale(dpi, side(10) / side(8)).map_or(dpi, |hundredths| (hundredths + 50) / 100);
                    let [x, y] = [dpi, other].map(|side| (side.min(65_535) as u16).to_be_bytes());
                    content[7..12].copy_from_slice(&[1, x[0], x[1], y[0], y[1]]);
                }
            }
            0xE1 if content.starts_with(XMP_PREFIX) => {
                if let Some(moment) = &edit.moment {
                    set_xmp_moment(content, moment);
                }
                if let Some(dpi) = edit.dpi {
                    set_xmp_dpi(content, dpi);
                }
            }
            0xED if content.starts_with(PHOTOSHOP) => {
                if let Some(moment) = &edit.moment {
                    set_photoshop_moment(content, moment);
                }
                if let Some(dpi) = edit.dpi {
                    set_photoshop_dpi(content, dpi);
                }
            }
            _ => {}
        }
    }
    // The JFIF header alone is enough for the resolution. Adding one could change how the colours are read.
    if edit.moment.is_some() || exif.is_some() || !has_jfif {
        let block = edit_block(exif.map(|index| &segments[index].1[EXIF_PREFIX.len()..]), edit, if has_jfif { Role::Beside } else { Role::Alone })?;
        let content = [EXIF_PREFIX, &block].concat();
        match exif {
            Some(index) => segments[index].1 = content,
            None => {
                let index = segments.iter().position(|(marker, _)| *marker != 0xE0).unwrap_or(segments.len());
                segments.insert(index, (0xE1, content));
            }
        }
    }

    let mut out = Vec::with_capacity(data.len() + 512);
    out.extend_from_slice(&[0xFF, 0xD8]);
    for (marker, content) in segments {
        let size = u16::try_from(content.len() + 2).map_err(|_| EditError::NoRoom)?;
        out.extend_from_slice(&[0xFF, marker]);
        out.extend_from_slice(&size.to_be_bytes());
        out.extend_from_slice(&content);
    }
    out.extend_from_slice(rest);
    Ok(out)
}

fn edit_png(data: &[u8], edit: &PhotoEdit) -> Result<Vec<u8>, EditError> {
    let mut chunks: Vec<Chunk> = Vec::new();
    let mut at = 8;
    // The picture data itself is copied as it is.
    let rest = loop {
        let header: [u8; 8] = data.get(at..at + 8).and_then(|header| header.try_into().ok()).ok_or(EditError::Damaged)?;
        let kind = [header[4], header[5], header[6], header[7]];
        if &kind == b"IDAT" {
            break &data[at..];
        }
        let size = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
        let content = (at + 8).checked_add(size).filter(|end| end + 4 <= data.len()).map(|end| &data[at + 8..end]).ok_or(EditError::Damaged)?;
        chunks.push((kind, content.to_vec()));
        at += size + 12;
    };
    // Notes may also come after the picture.
    let (rest, mut after) = split_png_tail(rest);

    let mut has_dpi = false;
    let mut has_exif = false;
    let mut has_moment = false;
    for (kind, content) in chunks.iter_mut().chain(&mut after) {
        match &*kind {
            b"pHYs" if edit.dpi.is_some() && content.len() == 9 => {
                let side = |at: usize| f64::from(u32::from_be_bytes([content[at], content[at + 1], content[at + 2], content[at + 3]]));
                *content = resolution_chunk(edit.dpi.unwrap_or_default(), side(4) / side(0));
                has_dpi = true;
            }
            b"eXIf" if !has_exif => {
                *content = edit_block(Some(content), edit, Role::Beside)?;
                has_exif = true;
            }
            b"tEXt" if content.starts_with(PNG_MOMENT) => {
                if let Some(moment) = &edit.moment {
                    *content = [PNG_MOMENT, moment].concat();
                    has_moment = true;
                }
            }
            // The byte after the name says whether the text is packed.
            b"iTXt" if content.starts_with(PNG_XMP) && content.get(PNG_XMP.len()) == Some(&0) => {
                if let Some(moment) = &edit.moment {
                    set_xmp_moment(content, moment);
                }
                if let Some(dpi) = edit.dpi {
                    set_xmp_dpi(content, dpi);
                }
            }
            _ => {}
        }
    }
    if let Some(dpi) = edit.dpi.filter(|_| !has_dpi) {
        chunks.push((*b"pHYs", resolution_chunk(dpi, 1.0)));
    }
    if let Some(moment) = &edit.moment {
        if !has_exif {
            chunks.push((*b"eXIf", edit_block(None, edit, Role::Beside)?));
        }
        if !has_moment {
            chunks.push((*b"tEXt", [PNG_MOMENT, moment].concat()));
        }
    }

    let mut out = Vec::with_capacity(data.len() + 512);
    out.extend_from_slice(&data[..8]);
    let write = |out: &mut Vec<u8>, (kind, content): &Chunk| {
        out.extend_from_slice(&(content.len() as u32).to_be_bytes());
        let from = out.len();
        out.extend_from_slice(kind);
        out.extend_from_slice(content);
        let sum = crc32(&out[from..]);
        out.extend_from_slice(&sum.to_be_bytes());
    };
    chunks.iter().for_each(|chunk| write(&mut out, chunk));
    out.extend_from_slice(rest);
    after.iter().for_each(|chunk| write(&mut out, chunk));
    Ok(out)
}

/// Splits what follows the first picture chunk into the picture and the chunks behind it. A damaged tail stays with the picture.
fn split_png_tail(data: &[u8]) -> (&[u8], Vec<Chunk>) {
    let mut after = Vec::new();
    let mut at = 0;
    let mut picture_end = 0;
    while let Some(header) = data.get(at..at + 8) {
        let size = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
        let kind = [header[4], header[5], header[6], header[7]];
        let Some(end) = (at + 12).checked_add(size).filter(|&end| end <= data.len()) else { return (data, Vec::new()) };
        if matches!(&kind, b"IDAT" | b"fdAT" | b"fcTL") {
            if !after.is_empty() {
                // Notes between two pieces of the picture: nothing here is worth the risk.
                return (data, Vec::new());
            }
            picture_end = end;
        } else {
            after.push((kind, data[at + 8..end - 4].to_vec()));
        }
        at = end;
        if &kind == b"IEND" {
            return (&data[..picture_end], after);
        }
    }
    (data, Vec::new())
}

/// Pixels per metre.
fn resolution_chunk(dpi: u32, ratio: f64) -> Vec<u8> {
    let other = scale(dpi, ratio).map_or(f64::from(dpi), |hundredths| f64::from(hundredths) / 100.0);
    let [x, y] = [f64::from(dpi), other].map(|side| ((side * INCHES_PER_METRE).round() as u32).to_be_bytes());
    [&x[..], &y, &[1]].concat()
}

fn edit_webp(data: &[u8], edit: &PhotoEdit) -> Result<Vec<u8>, EditError> {
    const HAS_EXIF: u8 = 0x08;
    const HAS_ALPHA: u8 = 0x10;
    let mut chunks: Vec<Chunk> = Vec::new();
    let mut at = 12;
    while let Some(header) = data.get(at..at + 8) {
        let kind = [header[0], header[1], header[2], header[3]];
        let size = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        let content = (at + 8).checked_add(size).and_then(|end| data.get(at + 8..end)).ok_or(EditError::Damaged)?;
        chunks.push((kind, content.to_vec()));
        at += 8 + size.div_ceil(2) * 2;
    }

    let exif = chunks.iter().position(|(kind, _)| kind == b"EXIF");
    match exif {
        Some(index) => {
            // Some programs keep the JPEG prefix in front of the block.
            let content = &chunks[index].1;
            let prefix = if content.starts_with(EXIF_PREFIX) { EXIF_PREFIX } else { &[] };
            chunks[index].1 = [prefix, &edit_block(Some(&content[prefix.len()..]), edit, Role::Alone)?].concat();
        }
        None => {
            let index = chunks.iter().position(|(kind, _)| kind == b"XMP ").unwrap_or(chunks.len());
            chunks.insert(index, (*b"EXIF", edit_block(None, edit, Role::Alone)?));
        }
    }
    for (kind, content) in &mut chunks {
        if kind == b"XMP " {
            if let Some(moment) = &edit.moment {
                set_xmp_moment(content, moment);
            }
            if let Some(dpi) = edit.dpi {
                set_xmp_dpi(content, dpi);
            }
        }
    }
    match chunks.first_mut() {
        Some((kind, content)) if kind == b"VP8X" && content.len() >= 10 => content[0] |= HAS_EXIF,
        // The plain form has only the picture; notes need the longer header.
        Some((kind, content)) if matches!(&*kind, b"VP8 " | b"VP8L") => {
            let (width, height) = parse_dimensions(data, ImageFormat::Webp).ok_or(EditError::Damaged)?;
            let has_alpha = kind == b"VP8L" && content.get(4).is_some_and(|byte| byte & 0x10 != 0);
            let [w, h] = [width - 1, height - 1].map(u32::to_le_bytes);
            chunks.insert(0, (*b"VP8X", vec![HAS_EXIF | if has_alpha { HAS_ALPHA } else { 0 }, 0, 0, 0, w[0], w[1], w[2], h[0], h[1], h[2]]));
        }
        _ => return Err(EditError::Damaged),
    }

    let mut out = Vec::with_capacity(data.len() + 512);
    out.extend_from_slice(b"RIFF\0\0\0\0WEBP");
    for (kind, content) in chunks {
        out.extend_from_slice(&kind);
        out.extend_from_slice(&(content.len() as u32).to_le_bytes());
        out.extend_from_slice(&content);
        if content.len() % 2 == 1 {
            out.push(0);
        }
    }
    let size = u32::try_from(out.len() - 8).map_err(|_| EditError::NoRoom)?;
    out[4..8].copy_from_slice(&size.to_le_bytes());
    Ok(out)
}
