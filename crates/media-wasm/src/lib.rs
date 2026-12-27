//! Minimal, zero-dependency WebAssembly ABI for media-core.
//!
//! All calls run single-threaded inside a dedicated Web Worker; output buffers are stored
//! in a worker-local static buffer and read via `last_output_ptr()` / `last_output_len()`.

use std::cell::RefCell;

use media_core::ac3::{Ac3Decoder, FRAME_SAMPLES, parse_header};
use media_core::gif_build::{GifBuildOptions, GifBuilder};
use media_core::gif_edit::{GifArea, GifCover, GifEditOptions, GifFrames, GifLayer, GifOrder, GifTurn, edit_gif};
use media_core::mp3;
use media_core::photo_edit::{EditError, PhotoEdit, edit_photo};
use media_core::strip::strip_metadata;
use media_core::tiff::{self, Page, Problem};
use media_core::webp::encode_lossless;
use media_core::zip::{ZipEntry, build_zip};

const MAX_INPUT_BYTES: usize = 100 * 1024 * 1024; // 100 MiB safety guard

thread_local! {
    /// Several files can play at once; the position is the number given out by `ac3_open`.
    static AC3_DECODERS: RefCell<Vec<Option<Box<Ac3Decoder>>>> = const { RefCell::new(Vec::new()) };
    static MP3_ENCODER: RefCell<Option<Box<mp3::Encoder>>> = const { RefCell::new(None) };
    static OUTPUT_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static SVG_REPORT: RefCell<String> = const { RefCell::new(String::new()) };
    static SVG_ERROR: RefCell<u32> = const { RefCell::new(0) };
    static GIF_BUILDER: RefCell<Option<GifBuilder>> = const { RefCell::new(None) };
    static GIF_FRAMES: RefCell<Option<GifFrames<'static>>> = const { RefCell::new(None) };
    static GIF_LAYERS: RefCell<Vec<GifLayer>> = const { RefCell::new(Vec::new()) };
    static TIFF_PAGES: RefCell<Vec<Result<Page, Problem>>> = const { RefCell::new(Vec::new()) };
    static ZIP_ENTRIES: RefCell<Vec<(String, Vec<u8>)>> = const { RefCell::new(Vec::new()) };
}

fn set_output(bytes: Vec<u8>) -> usize {
    let len = bytes.len();
    OUTPUT_BUF.with(|cell| {
        *cell.borrow_mut() = bytes;
    });
    len
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 || len > MAX_INPUT_BYTES {
        return core::ptr::null_mut();
    }
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    core::mem::forget(buf);
    ptr
}

/// Frees a buffer previously allocated by [`alloc`].
///
/// # Safety
/// `ptr` must have been returned by `alloc(len)` and must not be freed more than once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    unsafe {
        let _ = Vec::from_raw_parts(ptr, 0, len);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn last_output_ptr() -> *const u8 {
    OUTPUT_BUF.with(|cell| cell.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn last_output_len() -> usize {
    OUTPUT_BUF.with(|cell| cell.borrow().len())
}

/// Inspects an image buffer and writes a UTF-8 JSON report into the output buffer.
/// Returns the byte length of the JSON report (0 on invalid pointer).
///
/// # Safety
/// `ptr` must point to a valid, readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn inspect_image_wasm(ptr: *const u8, len: usize) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let input = unsafe { core::slice::from_raw_parts(ptr, len) };
    let json = media_core::inspect_image_json(input);
    set_output(json.into_bytes())
}

/// Losslessly strips metadata (EXIF/GPS/XMP/IPTC/tEXt) from JPEG/PNG/WebP.
/// Returns output byte length, or 0 on unsupported/malformed input.
///
/// # Safety
/// `ptr` must point to a valid, readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn strip_metadata_wasm(ptr: *const u8, len: usize) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let input = unsafe { core::slice::from_raw_parts(ptr, len) };
    match strip_metadata(input) {
        Ok(res) => set_output(res.bytes),
        Err(_) => {
            set_output(Vec::new());
            0
        }
    }
}

/// Changes when a photo was taken (local time; `year` 0 keeps it) and its print resolution (`dpi` 0 keeps it).
/// Returns 0 and leaves the file in the output buffer, or 1 for another format, 2 for a damaged file
/// and 3 when the file has no room for the note.
///
/// # Safety
/// `ptr` must point to a valid, readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn edit_photo_wasm(ptr: *const u8, len: usize, year: u32, month: u32, day: u32, hour: u32, minute: u32, second: u32, dpi: u32) -> u32 {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 1;
    }
    let input = unsafe { core::slice::from_raw_parts(ptr, len) };
    let moment = format!("{year:04}:{month:02}:{day:02} {hour:02}:{minute:02}:{second:02}").into_bytes().try_into().ok().filter(|_| year > 0);
    match edit_photo(input, &PhotoEdit { moment, dpi: (dpi > 0).then_some(dpi) }) {
        Ok(bytes) => {
            set_output(bytes);
            0
        }
        Err(problem) => {
            set_output(Vec::new());
            match problem {
                EditError::Unsupported => 1,
                EditError::Damaged => 2,
                EditError::NoRoom => 3,
            }
        }
    }
}

/// Resets the in-memory ZIP batch builder.
#[unsafe(no_mangle)]
pub extern "C" fn zip_begin() {
    ZIP_ENTRIES.with(|cell| cell.borrow_mut().clear());
}

/// Adds a file entry (UTF-8 name + raw bytes) to the ZIP batch builder.
/// Returns 1 on success, 0 on invalid arguments.
///
/// # Safety
/// `name_ptr` and `data_ptr` must point to valid, readable byte slices of lengths `name_len` and `data_len`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn zip_add_file(
    name_ptr: *const u8,
    name_len: usize,
    data_ptr: *const u8,
    data_len: usize,
) -> u32 {
    if name_ptr.is_null() || name_len == 0 || name_len > 512 || data_ptr.is_null() || data_len > MAX_INPUT_BYTES {
        return 0;
    }
    let name_bytes = unsafe { core::slice::from_raw_parts(name_ptr, name_len) };
    let data_bytes = unsafe { core::slice::from_raw_parts(data_ptr, data_len) };
    let name = String::from_utf8_lossy(name_bytes).into_owned();
    ZIP_ENTRIES.with(|cell| {
        cell.borrow_mut().push((name, data_bytes.to_vec()));
    });
    1
}

/// Finalizes the ZIP archive into the output buffer and clears staged entries.
/// Returns ZIP byte length.
#[unsafe(no_mangle)]
pub extern "C" fn zip_finish() -> usize {
    let zip_bytes = ZIP_ENTRIES.with(|cell| {
        let entries_owned = cell.borrow();
        let refs: Vec<ZipEntry<'_>> = entries_owned
            .iter()
            .map(|(name, data)| ZipEntry {
                name: name.as_str(),
                data: data.as_slice(),
            })
            .collect();
        build_zip(&refs)
    });
    ZIP_ENTRIES.with(|cell| cell.borrow_mut().clear());
    set_output(zip_bytes)
}

/// Encodes an RGBA8888 pixel buffer into a 24-bit Windows BMP.
/// Returns output byte length, or 0 on invalid arguments.
///
/// # Safety
/// `ptr` must point to a valid, readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn encode_bmp_wasm(
    ptr: *const u8,
    len: usize,
    width: u32,
    height: u32,
) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let rgba = unsafe { core::slice::from_raw_parts(ptr, len) };
    match media_core::encode::encode_bmp_rgba(rgba, width, height) {
        Ok(bytes) => set_output(bytes),
        Err(_) => {
            set_output(Vec::new());
            0
        }
    }
}

/// Wraps a PNG payload (<= 256x256) into a Windows `.ico` file.
/// Returns output byte length, or 0 on invalid arguments.
///
/// # Safety
/// `ptr` must point to a valid, readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn encode_ico_wasm(
    ptr: *const u8,
    len: usize,
    width: u32,
    height: u32,
) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let png = unsafe { core::slice::from_raw_parts(ptr, len) };
    match media_core::encode::encode_ico_from_png(png, width, height) {
        Ok(bytes) => set_output(bytes),
        Err(_) => {
            set_output(Vec::new());
            0
        }
    }
}

/// Encodes interleaved little-endian 16-bit PCM bytes into a standard RIFF/WAVE file.
/// Returns output byte length, or 0 on invalid arguments.
///
/// # Safety
/// `ptr` must point to a valid, readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn encode_wav_wasm(
    ptr: *const u8,
    len: usize,
    sample_rate: u32,
    channels: u16,
) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let pcm = unsafe { core::slice::from_raw_parts(ptr, len) };
    match media_core::encode::encode_wav_pcm16(pcm, sample_rate, channels) {
        Ok(bytes) => set_output(bytes),
        Err(_) => {
            set_output(Vec::new());
            0
        }
    }
}

/// Sanitizes and optimizes an SVG document (see `media_core::svg`).
/// `flags`: bit 0 = collapse whitespace between elements, bit 1 = drop the root size when a `viewBox`
/// exists, bit 2 = drop `<title>`/`<desc>`, bits 8–11 = decimals to keep plus one (0 = keep every digit).
/// Returns the cleaned SVG byte length, or 0 on failure (`svg_last_error` gives the reason).
///
/// # Safety
/// `ptr` must point to a valid, readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn clean_svg_wasm(ptr: *const u8, len: usize, flags: u32) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        SVG_ERROR.with(|cell| *cell.borrow_mut() = media_core::svg::SvgError::TooLarge.code());
        return 0;
    }
    let input = unsafe { core::slice::from_raw_parts(ptr, len) };
    let options = media_core::svg::SvgCleanOptions {
        collapse_whitespace: flags & 1 != 0,
        drop_root_size: flags & 2 != 0,
        drop_descriptions: flags & 4 != 0,
        decimals: ((flags >> 8) & 0xf).checked_sub(1).map(|decimals| decimals.min(6)),
    };
    match media_core::svg::clean_svg(input, options) {
        Ok(out) => {
            SVG_ERROR.with(|cell| *cell.borrow_mut() = 0);
            SVG_REPORT.with(|cell| *cell.borrow_mut() = media_core::svg::serialize_report_json(&out.report));
            set_output(out.svg.into_bytes())
        }
        Err(err) => {
            SVG_ERROR.with(|cell| *cell.borrow_mut() = err.code());
            SVG_REPORT.with(|cell| cell.borrow_mut().clear());
            set_output(Vec::new());
            0
        }
    }
}

/// Optimize a GIF's container without decoding or re-encoding the image data.
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn optimize_gif_wasm(ptr: *const u8, len: usize) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let input = unsafe { core::slice::from_raw_parts(ptr, len) };
    match media_core::gif::optimize_gif(input) {
        Some(bytes) => set_output(bytes),
        None => {
            set_output(Vec::new());
            0
        }
    }
}

/// Plays a GIF once and returns the JSON length of its size, frame count and duration (0 on failure).
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn inspect_gif_wasm(ptr: *const u8, len: usize) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let input = unsafe { core::slice::from_raw_parts(ptr, len) };
    let json = media_core::gif_compress::inspect_gif(input).map(|info| {
        format!(
            "{{\"width\":{},\"height\":{},\"frames\":{},\"durationMs\":{},\"transparent\":{}}}",
            info.width,
            info.height,
            info.frames,
            u64::from(info.duration) * 10,
            info.transparent
        )
    });
    set_output(json.unwrap_or_default().into_bytes())
}

/// Recompresses a GIF with fewer colours, frames or pixels. Returns the new byte length (0 on failure).
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn compress_gif_wasm(
    ptr: *const u8,
    len: usize,
    max_width: u32,
    colors: u32,
    frame_step: u32,
    tolerance: u32,
) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let input = unsafe { core::slice::from_raw_parts(ptr, len) };
    let options = media_core::gif_compress::GifCompressOptions {
        max_width: max_width as usize,
        colors: colors as usize,
        frame_step,
        tolerance: tolerance.min(255) as u8,
    };
    set_output(media_core::gif_compress::compress_gif(input, options).unwrap_or_default())
}

/// Starts an animated GIF that plays `plays` times, or forever when 0. Returns 1 on success, 0 when the size is not allowed.
#[unsafe(no_mangle)]
pub extern "C" fn gif_begin(width: u32, height: u32, transparent: u32, dither: u32, plays: u32) -> u32 {
    let options = GifBuildOptions { transparent: transparent != 0, dither: dither != 0, plays: plays.min(u32::from(u16::MAX)) as u16 };
    let builder = GifBuilder::new(width as usize, height as usize, options);
    let ready = builder.is_some();
    GIF_BUILDER.with(|cell| *cell.borrow_mut() = builder);
    u32::from(ready)
}

/// Adds one RGBA picture shown for `delay` hundredths of a second. Returns 1 on success, 0 on invalid arguments.
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gif_add_frame(ptr: *const u8, len: usize, delay: u32) -> u32 {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let rgba = unsafe { core::slice::from_raw_parts(ptr, len) };
    let delay = delay.min(u32::from(u16::MAX)) as u16;
    GIF_BUILDER.with(|cell| u32::from(cell.borrow_mut().as_mut().is_some_and(|builder| builder.add_frame(rgba, delay))))
}

/// Finishes the GIF. Returns its byte length (0 when it has no frames).
#[unsafe(no_mangle)]
pub extern "C" fn gif_finish() -> usize {
    let builder = GIF_BUILDER.with(|cell| cell.borrow_mut().take());
    set_output(builder.and_then(GifBuilder::finish).unwrap_or_default())
}

/// Stores RGBA pixels as the picture part of a lossless WebP file. Returns its byte length (0 on invalid arguments).
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn encode_webp_wasm(ptr: *const u8, len: usize, width: usize) -> usize {
    if ptr.is_null() || width == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let rgba = unsafe { core::slice::from_raw_parts(ptr, len) };
    set_output(encode_lossless(rgba, width, len / 4 / width).unwrap_or_default())
}

fn gif_area(left: u32, top: u32, width: u32, height: u32) -> GifArea {
    GifArea { left: left as usize, top: top as usize, width: width as usize, height: height as usize }
}

/// Covers part of the next edited GIF; layers added later end up on top. `ptr` holds RGBA pixels, or is null
/// for a mosaic of `columns` by `rows`. The position is inside the cropped picture, and only the source
/// frames from `first` up to but not including `end` show it.
///
/// # Safety
/// When not null, `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn gif_add_layer(
    ptr: *const u8, len: usize, left: u32, top: u32, width: u32, height: u32, first: u32, end: u32, columns: u32, rows: u32,
) {
    let cover = if ptr.is_null() || len > MAX_INPUT_BYTES {
        GifCover::Mosaic { columns: columns as usize, rows: rows as usize }
    } else {
        GifCover::Picture(unsafe { core::slice::from_raw_parts(ptr, len) }.as_chunks().0.to_vec())
    };
    let layer = GifLayer { area: gif_area(left, top, width, height), first: first as usize, end: end as usize, cover };
    GIF_LAYERS.with(|cell| cell.borrow_mut().push(layer));
}

/// Uses up the layers added so far. A width of 0 keeps the whole picture and an `end` of 0 keeps every
/// frame. `turn`: quarter turns to the right, plus 4 to mirror left and right and 8 for top and bottom, both
/// before turning. `order`: 0 forward, 1 backward, 2 back and forth.
#[allow(clippy::too_many_arguments)]
fn gif_edit_options(left: u32, top: u32, width: u32, height: u32, turn: u32, first: u32, end: u32, order: u32, speed_percent: u32) -> GifEditOptions {
    GifEditOptions {
        area: (width > 0).then(|| gif_area(left, top, width, height)),
        turn: GifTurn { mirror_x: turn & 4 != 0, mirror_y: turn & 8 != 0, quarter_turns: (turn & 3) as u8 },
        frames: (end > 0).then_some(first as usize..end as usize),
        order: match order {
            1 => GifOrder::Backward,
            2 => GifOrder::BackAndForth,
            _ => GifOrder::Forward,
        },
        speed_percent,
        layers: GIF_LAYERS.with(|cell| cell.take()).into(),
    }
}

/// Crops a GIF, changes its speed or order, and draws the added layers. Returns the new byte length (0 on failure).
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn edit_gif_wasm(
    ptr: *const u8, len: usize, left: u32, top: u32, width: u32, height: u32, turn: u32, first: u32, end: u32, order: u32, speed_percent: u32,
) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let input = unsafe { core::slice::from_raw_parts(ptr, len) };
    set_output(edit_gif(input, gif_edit_options(left, top, width, height, turn, first, end, order, speed_percent)).unwrap_or_default())
}

/// Starts reading edited frames as RGBA pictures. Returns the number of frames (0 on failure).
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory. It must stay
/// allocated and unchanged until `gif_frames_end` is called.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn gif_frames_begin(
    ptr: *const u8, len: usize, left: u32, top: u32, width: u32, height: u32, turn: u32, first: u32, end: u32, order: u32, speed_percent: u32,
) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let input: &'static [u8] = unsafe { core::slice::from_raw_parts(ptr, len) };
    let frames = GifFrames::new(input, gif_edit_options(left, top, width, height, turn, first, end, order, speed_percent));
    let count = frames.as_ref().map_or(0, GifFrames::count);
    GIF_FRAMES.with(|cell| *cell.borrow_mut() = frames);
    count
}

/// Copies the next frame into the output buffer. Returns how long it stays in hundredths of a second (0 at the end).
#[unsafe(no_mangle)]
pub extern "C" fn gif_frames_next() -> u32 {
    GIF_FRAMES.with(|cell| {
        let mut frames = cell.borrow_mut();
        let Some((pixels, delay)) = frames.as_mut().and_then(GifFrames::next_frame) else { return 0 };
        set_output(pixels.as_flattened().to_vec());
        delay
    })
}

/// Stops reading frames; the input may be freed afterwards.
#[unsafe(no_mangle)]
pub extern "C" fn gif_frames_end() {
    GIF_FRAMES.with(|cell| *cell.borrow_mut() = None);
}

/// Starts decoding one AC-3 track and returns its number.
#[unsafe(no_mangle)]
pub extern "C" fn ac3_open() -> usize {
    AC3_DECODERS.with(|cell| {
        let mut decoders = cell.borrow_mut();
        let free = decoders.iter().position(Option::is_none).unwrap_or(decoders.len());
        if free == decoders.len() {
            decoders.push(None);
        }
        decoders[free] = Some(Box::default());
        free
    })
}

/// Decodes one packet, usually a single frame, into 32-bit floats: all of the left channel, then all of the right
/// (or only one channel). Damaged frames become silence. Returns the sample rate with the number of channels in the
/// top 8 bits, or 0 when this is not AC-3.
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ac3_decode(decoder: usize, ptr: *const u8, len: usize) -> u32 {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return 0;
    }
    let mut packet = unsafe { core::slice::from_raw_parts(ptr, len) };
    AC3_DECODERS.with(|cell| {
        let mut decoders = cell.borrow_mut();
        let (Some(Some(decoder)), Ok(first)) = (decoders.get_mut(decoder), parse_header(packet)) else { return 0 };
        let mut sides = vec![Vec::new(); first.channels];
        let mut frame = Vec::new();
        while let Ok(header) = parse_header(packet) {
            if header.channels != first.channels || header.sample_rate != first.sample_rate {
                break;
            }
            let _ = decoder.decode(packet, &mut frame);
            for (side, samples) in sides.iter_mut().zip(frame.chunks(FRAME_SAMPLES)) {
                side.extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
            }
            packet = &packet[header.size.min(packet.len())..];
        }
        set_output(sides.concat());
        first.sample_rate | (first.channels as u32) << 24
    })
}

/// Stops decoding a track and frees its memory.
#[unsafe(no_mangle)]
pub extern "C" fn ac3_close(decoder: usize) {
    AC3_DECODERS.with(|cell| {
        if let Some(place) = cell.borrow_mut().get_mut(decoder) {
            *place = None;
        }
    });
}

/// Starts an MP3 file with a constant bitrate in kbit/s, dropping any unfinished one. Returns how many samples of
/// silence a decoder puts before the sound, or 0 if MP3 has no such rate, bitrate or number of channels.
#[unsafe(no_mangle)]
pub extern "C" fn mp3_begin(sample_rate: u32, kbps: u32, channels: usize) -> usize {
    let encoder = mp3::Encoder::new(sample_rate, kbps, channels);
    let delay = if encoder.is_some() { mp3::DELAY + mp3::DECODER_DELAY } else { 0 };
    MP3_ENCODER.with(|cell| *cell.borrow_mut() = encoder.map(Box::new));
    delay
}

/// Adds sound as 32-bit floats: all of the left channel, then all of the right (or only one channel).
/// Returns the length of the frames that are now complete; there may be none.
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mp3_add(ptr: *const u8, len: usize, channels: usize) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES || channels == 0 {
        return set_output(Vec::new());
    }
    let bytes = unsafe { core::slice::from_raw_parts(ptr, len) };
    let samples: Vec<f32> = bytes.as_chunks::<4>().0.iter().map(|part| f32::from_le_bytes(*part)).collect();
    MP3_ENCODER.with(|cell| {
        let mut encoder = cell.borrow_mut();
        let Some(encoder) = encoder.as_mut() else { return set_output(Vec::new()) };
        let sides: Vec<&[f32]> = samples.chunks_exact((samples.len() / channels).max(1)).take(channels).collect();
        encoder.push(&sides);
        set_output(encoder.take())
    })
}

/// Writes the last frames and frees the encoder. `total` is how many samples every channel got.
#[unsafe(no_mangle)]
pub extern "C" fn mp3_finish(total: usize) -> usize {
    MP3_ENCODER.with(|cell| {
        let Some(mut encoder) = cell.borrow_mut().take() else { return set_output(Vec::new()) };
        encoder.finish(total);
        set_output(encoder.take())
    })
}

/// Lists the pages of a TIFF file as JSON in the output buffer and remembers them for the two functions below.
/// Returns the JSON byte length.
///
/// # Safety
/// `ptr` must point to a readable byte slice of length `len` in WASM linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tiff_pages(ptr: *const u8, len: usize) -> usize {
    if ptr.is_null() || len == 0 || len > MAX_INPUT_BYTES {
        return set_output(b"[]".to_vec());
    }
    let pages = tiff::read_pages(unsafe { core::slice::from_raw_parts(ptr, len) });
    let listed: Vec<String> = pages.iter().map(describe_page).collect();
    TIFF_PAGES.with(|cell| *cell.borrow_mut() = pages);
    set_output(format!("[{}]", listed.join(",")).into_bytes())
}

fn describe_page(page: &Result<Page, Problem>) -> String {
    match page {
        Ok(page) => {
            let (piece_width, piece_height) = page.piece_size();
            let profile = page.profile.map_or("null".to_string(), |(at, length)| format!("[{at},{length}]"));
            format!(
                r#"{{"width":{},"height":{},"orientation":{},"stretchPermille":{},"profile":{profile},"cmyk":{},"inks":{},"jpegs":{},"piece":[{piece_width},{piece_height}]}}"#,
                page.width,
                page.height,
                page.orientation,
                (page.stretch * 1000.0).round() as u32,
                page.is_cmyk(),
                page.gives_inks(),
                page.jpeg_count(),
            )
        }
        Err(problem) => {
            let problem = match problem {
                Problem::Damaged => "damaged",
                Problem::TooLarge => "large",
                Problem::Packing => "packing",
                Problem::Colours => "colours",
            };
            format!(r#"{{"problem":"{problem}"}}"#)
        }
    }
}

/// Puts the pixels of a page in the output buffer, or nothing if it is made of JPEG files.
///
/// # Safety
/// `ptr` and `len` must be the same as for the last call to `tiff_pages`, with the same content.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tiff_page(ptr: *const u8, len: usize, page: usize) -> usize {
    let data = unsafe { core::slice::from_raw_parts(ptr, len) };
    let pixels = TIFF_PAGES.with(|cell| match cell.borrow().get(page) {
        Some(Ok(page)) if page.jpeg_count() == 0 => page.pixels(data),
        _ => Vec::new(),
    });
    set_output(pixels)
}

/// Puts one of the JPEG files a page is made of in the output buffer. Returns 0 if it is damaged.
///
/// # Safety
/// `ptr` and `len` must be the same as for the last call to `tiff_pages`, with the same content.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tiff_jpeg(ptr: *const u8, len: usize, page: usize, piece: usize) -> usize {
    let data = unsafe { core::slice::from_raw_parts(ptr, len) };
    let file = TIFF_PAGES.with(|cell| cell.borrow().get(page)?.as_ref().ok()?.jpeg(data, piece));
    set_output(file.unwrap_or_default())
}

/// Error code of the last `clean_svg_wasm` call (0 = success).
#[unsafe(no_mangle)]
pub extern "C" fn svg_last_error() -> u32 {
    SVG_ERROR.with(|cell| *cell.borrow())
}

/// Copies the JSON report of the last successful `clean_svg_wasm` call into the output buffer.
/// Returns the JSON byte length (0 if there is no report).
#[unsafe(no_mangle)]
pub extern "C" fn svg_last_report() -> usize {
    let json = SVG_REPORT.with(|cell| cell.borrow().clone());
    set_output(json.into_bytes())
}
