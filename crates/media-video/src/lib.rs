//! 影片去雜訊的 WebAssembly 介面。
//!
//! 和 `media-wasm` 分開建置，因為這裡用了 SIMD：能製作影片的瀏覽器都支援，其他工具不必跟著提高門檻。
//! 每個 Worker 處理一段畫面，像素與雜訊都直接寫在這裡準備好的空間。

use std::cell::RefCell;

use media_core::video_clean::{NOISE_LEN, VideoCleaner};

struct Work {
    cleaner: VideoCleaner,
    pixels: Vec<u8>,
    noise: Vec<f32>,
}

thread_local! {
    static WORK: RefCell<Option<Work>> = const { RefCell::new(None) };
}

/// 開始處理這麼大的一段畫面；大小不能用時回傳 0。
#[unsafe(no_mangle)]
pub extern "C" fn begin(width: u32, height: u32) -> u32 {
    let (width, height) = (width as usize, height as usize);
    WORK.with(|work| {
        // 先還掉前一次的記憶體。
        *work.borrow_mut() = None;
        *work.borrow_mut() = VideoCleaner::new(width, height)
            .map(|cleaner| Work { cleaner, pixels: vec![0; width * height * 4], noise: vec![0.0; NOISE_LEN] });
        u32::from(work.borrow().is_some())
    })
}

/// RGBA 像素放在哪裡；`look` 之前寫進去，`clean` 之後讀出來。
#[unsafe(no_mangle)]
pub extern "C" fn pixels() -> *const u8 {
    WORK.with(|work| work.borrow().as_ref().map_or(core::ptr::null(), |work| work.pixels.as_ptr()))
}

/// 雜訊放在哪裡，共 `noise_len` 個 f32；`look` 之後讀出來，和其他段加起來，再寫回去給 `clean`。
#[unsafe(no_mangle)]
pub extern "C" fn noise() -> *const f32 {
    WORK.with(|work| work.borrow().as_ref().map_or(core::ptr::null(), |work| work.noise.as_ptr()))
}

#[unsafe(no_mangle)]
pub extern "C" fn noise_len() -> usize {
    NOISE_LEN
}

/// 讀進下一格並量雜訊。
#[unsafe(no_mangle)]
pub extern "C" fn look() -> u32 {
    WORK.with(|work| {
        let mut work = work.borrow_mut();
        let Some(Work { cleaner, pixels, noise }) = work.as_mut() else { return 0 };
        let Some(sums) = cleaner.look(pixels) else { return 0 };
        noise.copy_from_slice(&sums);
        1
    })
}

/// 清掉剛才讀進來的那一格。
#[unsafe(no_mangle)]
pub extern "C" fn clean(strength: f32) -> u32 {
    WORK.with(|work| {
        let mut work = work.borrow_mut();
        let Some(Work { cleaner, pixels, noise }) = work.as_mut() else { return 0 };
        u32::from(cleaner.clean(noise, strength, pixels))
    })
}
