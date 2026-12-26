use super::*;
use crate::exif::{ICC_PREFIX, orientation_only_tiff};
use crate::inspect_image;
use crate::webp::encode_lossless;

const NEW: &Moment = b"2024:02:29 08:05:09";
const DATE: PhotoEdit = PhotoEdit { moment: Some(*NEW), dpi: None };
const DPI: PhotoEdit = PhotoEdit { moment: None, dpi: Some(300) };
const BOTH: PhotoEdit = PhotoEdit { moment: Some(*NEW), dpi: Some(300) };

/// One table; a value longer than four bytes goes behind it.
fn table(start: usize, le: bool, fields: &[(u16, u16, u32, Vec<u8>)], next: u32) -> Vec<u8> {
    let two = |value: u16| if le { value.to_le_bytes() } else { value.to_be_bytes() };
    let four = |value: u32| if le { value.to_le_bytes() } else { value.to_be_bytes() };
    let (mut out, mut extra) = (two(fields.len() as u16).to_vec(), Vec::new());
    for (tag, kind, count, bytes) in fields {
        out.extend([two(*tag), two(*kind)].concat());
        out.extend(four(*count));
        if bytes.len() <= 4 {
            out.extend([&bytes[..], &vec![0; 4 - bytes.len()]].concat());
        } else {
            out.extend(four((start + 2 + fields.len() * 12 + 4 + extra.len()) as u32));
            extra.extend(bytes);
        }
    }
    out.extend(four(next));
    [out, extra].concat()
}

/// What a phone writes: orientation, 72 dpi, dates, private data with a fixed position, and a small preview.
fn camera(le: bool, with_dates: bool) -> Vec<u8> {
    let two = |value: u16| if le { value.to_le_bytes() } else { value.to_be_bytes() }.to_vec();
    let four = |value: u32| if le { value.to_le_bytes() } else { value.to_be_bytes() }.to_vec();
    let fraction = |top: u32, bottom: u32| [four(top), four(bottom)].concat();
    let text = |value: &[u8]| (value.len() as u32, value.to_vec());
    let first = |shot: u32, next: u32| {
        let (count, date) = text(b"2020:01:01 00:00:00\0");
        let mut fields = vec![(0x0112, 3, 1, two(6)), (0x011A, 5, 1, fraction(72, 1)), (0x011B, 5, 1, fraction(72, 1)), (0x0128, 3, 1, two(2))];
        if with_dates {
            fields.push((0x0132, 2, count, date));
        }
        fields.push((0x8769, 4, 1, four(shot)));
        table(8, le, &fields, next)
    };
    let shot_at = 8 + first(0, 0).len();
    let (count, date) = text(b"2020:01:01 00:00:00\0");
    let mut fields = vec![(0x829A, 5, 1, fraction(1, 250))];
    if with_dates {
        fields.push((0x9003, 2, count, date.clone()));
        fields.push((0x9004, 2, count, date));
    }
    fields.push((0x927C, 7, 12, b"PRIVATE-DATA".to_vec()));
    let shot = table(shot_at, le, &fields, 0);
    let preview_at = shot_at + shot.len();
    let preview = table(preview_at, le, &[(0x0103, 3, 1, two(6)), (0x011A, 5, 1, fraction(72, 1))], 0);
    let header = if le { b"II*\0\x08\0\0\0".to_vec() } else { b"MM\0*\0\0\0\x08".to_vec() };
    [header, first(shot_at as u32, preview_at as u32), shot, preview].concat()
}

fn segment(marker: u8, content: &[u8]) -> Vec<u8> {
    [&[0xFF, marker], &(content.len() as u16 + 2).to_be_bytes()[..], content].concat()
}

const JFIF_72: &[u8] = b"JFIF\0\x01\x01\x01\0\x48\0\x48\0\0";
const SCAN: &[u8] = b"\xFF\xDA\0\x02picture\xFF\xD9 and a video behind it";

fn jpeg(segments: &[Vec<u8>]) -> Vec<u8> {
    [b"\xFF\xD8", &segments.concat()[..], &segment(0xDB, b"tables"), SCAN].concat()
}

fn exif(tiff: &[u8]) -> Vec<u8> {
    segment(0xE1, &[EXIF_PREFIX, tiff].concat())
}

fn chunk(kind: &[u8; 4], content: &[u8]) -> Vec<u8> {
    let body = [kind, content].concat();
    [&(content.len() as u32).to_be_bytes()[..], &body, &crc32(&body).to_be_bytes()].concat()
}

fn png(before: &[Vec<u8>], after: &[Vec<u8>]) -> Vec<u8> {
    let header = chunk(b"IHDR", b"\0\0\0\x02\0\0\0\x03\x08\x02\0\0\0");
    [b"\x89PNG\r\n\x1a\n", &header[..], &before.concat(), &chunk(b"IDAT", b"one"), &chunk(b"IDAT", b"two"), &after.concat(), &chunk(b"IEND", b"")].concat()
}

fn read(data: &[u8]) -> (Option<String>, Option<u32>) {
    let report = inspect_image(data).metadata;
    (report.date_time, report.dpi)
}

fn date(text: &str) -> Option<String> {
    Some(text.into())
}

fn contains(data: &[u8], part: &[u8]) -> bool {
    data.windows(part.len()).any(|window| window == part)
}

#[test]
fn replaces_what_a_camera_wrote_without_moving_anything() {
    for le in [true, false] {
        let before = jpeg(&[exif(&camera(le, true)), segment(0xE2, &[ICC_PREFIX, b"colours"].concat())]);
        assert_eq!(read(&before), (date("2020:01:01 00:00:00"), Some(72)));
        let after = edit_photo(&before, &BOTH).expect("edit");
        assert_eq!(read(&after), (date("2024:02:29 08:05:09"), Some(300)));
        assert_eq!(after.len(), before.len());
        assert!(!contains(&after, b"2020:01:01"));
        // Three dates of 15 digits, two fractions and nothing else.
        assert!(before.iter().zip(&after).filter(|(old, new)| old != new).count() <= 3 * 14 + 2 * 2);
        assert!(inspect_image(&after).metadata.sideways);
    }
}

#[test]
fn adds_missing_fields_at_the_end_of_the_block() {
    for le in [true, false] {
        let old = camera(le, false);
        let after = edit_photo(&jpeg(&[exif(&old)]), &BOTH).expect("edit");
        assert_eq!(read(&after), (date("2024:02:29 08:05:09"), Some(300)));
        // Private data stays where the camera put it.
        let block = after.windows(old.len()).find(|part| part.starts_with(&old[..4])).expect("block");
        let at = old.windows(12).position(|part| part == b"PRIVATE-DATA").expect("private");
        assert_eq!(&block[at..at + 12], b"PRIVATE-DATA");
        assert!(inspect_image(&after).metadata.sideways);
        assert_eq!(inspect_image(&after).metadata.shot.exposure, Some((1, 250)));
        // Changing it again needs no more space.
        let again = edit_photo(&after, &PhotoEdit { moment: Some(*b"1999:12:31 23:59:59"), dpi: Some(72) }).expect("edit again");
        assert_eq!((again.len(), read(&again)), (after.len(), (date("1999:12:31 23:59:59"), Some(72))));
    }
}

#[test]
fn starts_a_block_in_a_jpeg_without_one() {
    let plain = jpeg(&[segment(0xE0, JFIF_72)]);
    let dated = edit_photo(&plain, &DATE).expect("date");
    assert_eq!(read(&dated), (date("2024:02:29 08:05:09"), Some(72)));
    // The JFIF header has to stay first.
    assert!(dated.starts_with(&[b"\xFF\xD8", &segment(0xE0, JFIF_72)[..], b"\xFF\xE1"].concat()));
    assert!(dated.ends_with(&[&segment(0xDB, b"tables"), SCAN].concat()));

    // For the resolution the JFIF header is enough, so nothing else is added.
    let printed = edit_photo(&plain, &DPI).expect("dpi");
    assert_eq!((printed.len(), read(&printed)), (plain.len(), (None, Some(300))));
    // Without one, adding it could change the colours; the note goes into a block instead.
    let bare = edit_photo(&jpeg(&[]), &DPI).expect("bare");
    assert!(!contains(&bare, b"JFIF"));
    assert_eq!(read(&bare), (None, Some(300)));
}

#[test]
fn keeps_the_relation_between_two_densities() {
    // A fax: 204 dots across, 98 down.
    let fax = jpeg(&[segment(0xE0, b"JFIF\0\x01\x01\x01\0\xCC\0\x62\0\0")]);
    assert!(contains(&edit_photo(&fax, &DPI).expect("fax"), &[1, 1, 44, 0, 144, 0, 0]));
    let png = edit_photo(&png(&[chunk(b"pHYs", &[0, 0, 0x20, 0, 0, 0, 0x10, 0, 1])], &[]), &DPI).expect("png");
    assert!(contains(&png, &chunk(b"pHYs", &[&11_811u32.to_be_bytes()[..], &5_906u32.to_be_bytes(), &[1]].concat())));
}

#[test]
fn updates_the_copies_that_photo_editors_keep() {
    let xmp = [XMP_PREFIX, br#"<x exif:DateTimeOriginal="2020-01-01T00:00:00.25+08:00" photoshop:DateCreated='2020-01-01' tiff:XResolution="720000/10000" tiff:ResolutionUnit = "3" dc:title="xmp:CreateDate"><xmp:CreateDate>2020-01-01T00:00Z</xmp:CreateDate></x>"#].concat();
    let resource = |id: u16, content: &[u8]| [b"8BIM", &id.to_be_bytes()[..], b"\0\0", &(content.len() as u32).to_be_bytes(), content, &vec![0; content.len() % 2]].concat();
    let field = |set: u8, content: &[u8]| [&[0x1C, 2, set, 0, content.len() as u8], content].concat();
    let caption = [field(5, b"Title"), field(55, b"20200101"), field(60, b"000000+0800"), field(62, b"")].concat();
    let photoshop = [PHOTOSHOP, &resource(0x0404, &caption), &resource(0x03ED, &[0, 72, 0, 0, 0, 1, 0, 1, 0, 72, 0, 0, 0, 1, 0, 1])].concat();
    let after = edit_photo(&jpeg(&[segment(0xE0, JFIF_72), segment(0xE1, &xmp), segment(0xED, &photoshop)]), &BOTH).expect("edit");
    for part in [
        br#"exif:DateTimeOriginal="2024-02-29T08:05:09.25+08:00" photoshop:DateCreated='2024-02-29' tiff:XResolution="300/1" tiff:ResolutionUnit = "2" dc:title="xmp:CreateDate""#.as_slice(),
        b"<xmp:CreateDate>2024-02-29T08:05Z</xmp:CreateDate>",
        &[field(5, b"Title"), field(55, b"20240229"), field(60, b"080509+0800")].concat(),
        &[1, 44, 0, 0, 0, 1, 0, 1, 1, 44, 0, 0, 0, 1, 0, 1],
    ] {
        assert!(contains(&after, part), "{}", String::from_utf8_lossy(part));
    }
}

#[test]
fn writes_the_notes_of_a_png() {
    let plain = png(&[], &[]);
    let after = edit_photo(&plain, &BOTH).expect("png");
    assert_eq!(read(&after), (date("2024:02:29 08:05:09"), Some(300)));
    assert!(contains(&after, &chunk(b"tEXt", b"Creation Time\x002024:02:29 08:05:09")));
    assert!(after.ends_with(&[chunk(b"IDAT", b"one"), chunk(b"IDAT", b"two"), chunk(b"IEND", b"")].concat()));
    // Again: replaced, not repeated.
    let again = edit_photo(&after, &PhotoEdit { moment: Some(*b"1999:12:31 23:59:59"), dpi: Some(72) }).expect("again");
    assert_eq!((again.len(), read(&again)), (after.len(), (date("1999:12:31 23:59:59"), Some(72))));

    // Programs may put the block and the text behind the picture.
    let behind = png(&[], &[chunk(b"eXIf", &camera(false, true)), chunk(b"tEXt", b"Creation Time\0yesterday")]);
    let moved = edit_photo(&behind, &DATE).expect("behind");
    assert_eq!(read(&moved).0, date("2024:02:29 08:05:09"));
    assert!(!contains(&moved, b"yesterday") && !contains(&moved, b"pHYs"));
}

fn webp(pixels: &[u8]) -> Vec<u8> {
    let stream = encode_lossless(pixels, pixels.len() / 4, 1).expect("picture");
    let padding = vec![0; stream.len() % 2];
    let size = (12 + stream.len() + padding.len()) as u32;
    [b"RIFF", &size.to_le_bytes()[..], b"WEBPVP8L", &(stream.len() as u32).to_le_bytes(), &stream, &padding].concat()
}

#[test]
fn gives_a_plain_webp_the_header_that_notes_need() {
    for alpha in [255, 100] {
        let picture = webp(&[10, 20, 30, alpha, 50, 60, 70, 255]);
        let after = edit_photo(&picture, &BOTH).expect("webp");
        assert_eq!(read(&after), (date("2024:02:29 08:05:09"), Some(300)));
        assert_eq!((inspect_image(&after).width, inspect_image(&after).height), (Some(2), Some(1)));
        let header = &after[12..30];
        assert_eq!((&header[..4], header[8]), (b"VP8X".as_slice(), if alpha == 255 { 0x08 } else { 0x18 }));
        assert_eq!(u32::from_le_bytes([after[4], after[5], after[6], after[7]]) as usize, after.len() - 8);
        // The picture itself is the same.
        assert!(contains(&after, &picture[12..]));
        let again = edit_photo(&after, &DATE).expect("again");
        assert_eq!(again, after);
    }
}

#[test]
fn changes_every_page_of_a_tiff_file() {
    let page = |start: usize, next: u32| table(start, false, &[(0x0100, 3, 1, vec![0, 9]), (0x011A, 5, 1, vec![0, 0, 0, 200, 0, 0, 0, 1]), (0x011B, 5, 1, vec![0, 0, 0, 100, 0, 0, 0, 1])], next);
    let second = 8 + page(8, 0).len();
    let file = [b"MM\0*\0\0\0\x08", &page(8, second as u32)[..], &page(second, 0)].concat();
    let after = edit_photo(&file, &BOTH).expect("tiff");
    assert_eq!(read(&after), (date("2024:02:29 08:05:09"), Some(300)));
    assert_eq!(after.windows(8).filter(|part| part == &[0, 0, 1, 44, 0, 0, 0, 1]).count(), 2);
    // The other direction keeps half the density: 150.00.
    assert_eq!(after.windows(8).filter(|part| part == &[0, 0, 0x3A, 0x98, 0, 0, 0, 100]).count(), 2);
}

#[test]
fn says_why_a_file_cannot_be_changed() {
    assert_eq!(edit_photo(b"GIF89a\x01\0\x01\0\0\0\0", &DATE), Err(EditError::Unsupported));
    assert_eq!(edit_photo(&jpeg(&[exif(b"broken")]), &DATE), Err(EditError::Damaged));
    assert_eq!(edit_photo(b"\xFF\xD8\xFF\xE0", &DATE), Err(EditError::Damaged));
    let full = [camera(true, false), vec![0; 65_520]].concat();
    assert_eq!(edit_photo(&jpeg(&[exif(&full[..65_520])]), &DATE), Err(EditError::NoRoom));
    // A block that only turns the picture still takes a date.
    let turned = edit_photo(&jpeg(&[exif(&orientation_only_tiff(6))]), &DATE).expect("turned");
    assert!(inspect_image(&turned).metadata.sideways);
    assert_eq!(read(&turned).0, date("2024:02:29 08:05:09"));
}

#[test]
fn survives_every_truncation_and_flipped_byte() {
    let xmp = [XMP_PREFIX, br#"<x xmp:CreateDate="2020-01-01T00:00""#].concat();
    let picture = edit_photo(&webp(&[10, 20, 30, 255]), &BOTH).expect("webp");
    for file in [
        jpeg(&[segment(0xE0, JFIF_72), exif(&camera(true, true)), segment(0xE1, &xmp), segment(0xED, &[PHOTOSHOP, b"8BIM\x04\x04\0\0\0\0\0\x0D\x1C\x02\x37\0\x0820200101"].concat())]),
        png(&[chunk(b"pHYs", &[0, 0, 11, 19, 0, 0, 11, 19, 1])], &[chunk(b"eXIf", &camera(false, false))]),
        picture,
        camera(true, false),
    ] {
        for end in 0..file.len() {
            let _ = edit_photo(&file[..end], &BOTH);
        }
        for at in 0..file.len() {
            for value in [0, 1, 0x7F, 0xFF] {
                let mut broken = file.clone();
                broken[at] = value;
                let _ = edit_photo(&broken, &BOTH);
            }
        }
    }
}
