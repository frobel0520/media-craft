//! 影片去雜訊。每一格和前一格對準之後，切成互相重疊的 8×8 小塊換成頻率（DCT）來比：
//! 差得和雜訊差不多就平均，差得多就是真的在動，用這一格自己的。平均不到的地方，再把和雜訊差不多大的頻率拿掉。
//!
//! 很大的畫面可以橫切成幾段，各用一個 [`VideoCleaner`]；量到的雜訊加起來再分給每一段，接縫才看不出來。

use crate::lanes::{Block, LANES, Lanes, turned};

/// 一塊的邊長。
const N: usize = LANES;
const FREQUENCIES: usize = N * N;
/// 相鄰兩塊差幾個像素。
const STEP: usize = 4;
/// 找位移時一塊的邊長（原尺寸）。
const BLOCK: usize = 16;
/// 亮度分成幾段，各有各的雜訊大小。
const SHADES: usize = 16;
const CHANNELS: usize = 3;
/// 最多當成平均了幾格。
const MOST: f32 = 12.0;
/// 差的平方是雜訊的幾倍以下，算是同一個畫面。
const SAME: f32 = 8.0;
/// 差比較小的一半平均起來會偏小，要補回來。
const LOWER_HALF: f32 = 1.15;

/// 量到的雜訊有幾個數字：每一段亮度、每個顏色、每個頻率的總和，最後是每一段亮度有幾塊。
pub const NOISE_LEN: usize = SHADES * CHANNELS * FREQUENCIES + SHADES;

const C1: f32 = 0.490_392_64;
const C2: f32 = 0.461_939_77;
const C3: f32 = 0.415_734_8;
const C4: f32 = 0.353_553_4;
const C5: f32 = 0.277_785_12;
const C6: f32 = 0.191_341_72;
const C7: f32 = 0.097_545_16;

/// 每一欄各 8 個值換成頻率；八欄一起算。
#[inline(always)]
fn to_frequencies(v: &Block) -> Block {
    let (s0, s1, s2, s3) = (v[0] + v[7], v[1] + v[6], v[2] + v[5], v[3] + v[4]);
    let (d0, d1, d2, d3) = (v[0] - v[7], v[1] - v[6], v[2] - v[5], v[3] - v[4]);
    let (e0, e1, e2, e3) = (s0 + s3, s1 + s2, s0 - s3, s1 - s2);
    [
        (e0 + e1) * C4,
        d0 * C1 + d1 * C3 + d2 * C5 + d3 * C7,
        e2 * C2 + e3 * C6,
        d0 * C3 - d1 * C7 - d2 * C1 - d3 * C5,
        (e0 - e1) * C4,
        d0 * C5 - d1 * C1 + d2 * C7 + d3 * C3,
        e2 * C6 - e3 * C2,
        d0 * C7 - d1 * C5 + d2 * C3 - d3 * C1,
    ]
}

/// 換回來。
#[inline(always)]
fn to_values(x: &Block) -> Block {
    let (p, q) = ((x[0] + x[4]) * C4, (x[0] - x[4]) * C4);
    let (r, s) = (x[2] * C2 + x[6] * C6, x[2] * C6 - x[6] * C2);
    let (e0, e1, e2, e3) = (p + r, q + s, q - s, p - r);
    let o0 = x[1] * C1 + x[3] * C3 + x[5] * C5 + x[7] * C7;
    let o1 = x[1] * C3 - x[3] * C7 - x[5] * C1 - x[7] * C5;
    let o2 = x[1] * C5 - x[3] * C1 + x[5] * C7 + x[7] * C3;
    let o3 = x[1] * C7 - x[3] * C5 + x[5] * C3 - x[7] * C1;
    [e0 + o0, e1 + o1, e2 + o2, e3 + o3, e3 - o3, e2 - o2, e1 - o1, e0 - o0]
}

/// 直的、橫的各換一次。結果的列與欄對調，換回來時會再對調一次。
#[inline(always)]
fn forward(v: &Block) -> Block {
    to_frequencies(&turned(&to_frequencies(v)))
}

#[inline(always)]
fn backward(v: &Block) -> Block {
    to_values(&turned(&to_values(v)))
}

#[inline(always)]
fn load(data: &[f32], at: usize) -> Lanes {
    Lanes::load(data[at..at + N].try_into().expect("一列 8 個"))
}

/// 一個顏色的整張畫面。
#[derive(Default)]
struct Plane {
    data: Vec<f32>,
    width: usize,
    height: usize,
}

impl Plane {
    fn new(width: usize, height: usize) -> Self {
        Self { data: vec![0.0; width * height], width, height }
    }

    #[inline(always)]
    fn row(&self, x: usize, y: usize) -> Lanes {
        load(&self.data, y * self.width + x)
    }

    #[inline(always)]
    fn block(&self, x: usize, y: usize) -> Block {
        std::array::from_fn(|k| self.row(x, y + k))
    }

    fn nearest(&self, x: isize, y: isize) -> f32 {
        let x = x.clamp(0, self.width as isize - 1) as usize;
        let y = y.clamp(0, self.height as isize - 1) as usize;
        self.data[y * self.width + x]
    }

    /// 位移之後的一塊；`x`、`y` 是四分之一像素。
    #[inline(always)]
    fn moved(&self, x: isize, y: isize) -> Block {
        let (left, top) = (x >> 2, y >> 2);
        let (across, down) = ((x & 3) as usize, (y & 3) as usize);
        let inside = left >= 1 && top >= 1 && left + N as isize + 2 <= self.width as isize && top + N as isize + 2 <= self.height as isize;
        if !inside {
            return std::array::from_fn(|k| Lanes::load(&std::array::from_fn(|i| self.nearest(left + i as isize, top + k as isize))));
        }
        let (left, top) = (left as usize, top as usize);
        if across == 0 && down == 0 {
            return self.block(left, top);
        }
        let line = |y: usize| -> Lanes {
            if across == 0 {
                return self.row(left, y);
            }
            let [a, b, c, d] = CUBIC[across];
            self.row(left - 1, y) * a + self.row(left, y) * b + self.row(left + 1, y) * c + self.row(left + 2, y) * d
        };
        if down == 0 {
            return std::array::from_fn(|k| line(top + k));
        }
        let lines: [Lanes; N + 3] = std::array::from_fn(|k| line(top + k - 1));
        let [a, b, c, d] = CUBIC[down];
        std::array::from_fn(|k| lines[k] * a + lines[k + 1] * b + lines[k + 2] * c + lines[k + 3] * d)
    }

    /// 四點平均成一點。
    fn halve_into(&self, small: &mut Plane) {
        for (y, line) in small.data.chunks_exact_mut(small.width).enumerate() {
            let (a, b) = self.data[y * 2 * self.width..(y * 2 + 2) * self.width].split_at(self.width);
            for (x, value) in line.iter_mut().enumerate() {
                *value = (a[x * 2] + a[x * 2 + 1] + b[x * 2] + b[x * 2 + 1]) * 0.25;
            }
        }
    }
}

/// 四分之一像素的三次內插。
const CUBIC: [[f32; 4]; 4] = [
    [0.0, 1.0, 0.0, 0.0],
    [-0.070_312_5, 0.867_187_5, 0.226_562_5, -0.023_437_5],
    [-0.0625, 0.5625, 0.5625, -0.0625],
    [-0.023_437_5, 0.226_562_5, 0.867_187_5, -0.070_312_5],
];

#[derive(Clone, Copy, Default, PartialEq)]
struct Shift {
    x: i32,
    y: i32,
}

/// 兩塊差多少；超出畫面時很大。
#[inline(always)]
fn difference(now: &Plane, before: &Plane, x: usize, y: usize, width: usize, height: usize, by: Shift) -> f32 {
    let (left, top) = (x as i32 + by.x, y as i32 + by.y);
    if left < 0 || top < 0 || left as usize + width > now.width || top as usize + height > now.height {
        return f32::INFINITY;
    }
    let mut sum = Lanes::splat(0.0);
    for k in 0..height {
        let (a, b) = ((y + k) * now.width + x, (top as usize + k) * now.width + left as usize);
        for i in (0..width).step_by(N) {
            sum = sum + (load(&now.data, a + i) - load(&before.data, b + i)).abs();
        }
    }
    sum.sum()
}

/// 每一塊往哪裡移。
struct Motion {
    columns: usize,
    rows: usize,
    /// 四分之一像素。
    shifts: Vec<Shift>,
    /// 一半大小的亮度：這一格與前一格。
    small: [Plane; 2],
}

/// 位移和旁邊不同時，每差一點要多付的代價；太暗或太平的地方才不會亂跑。
const STRAY: f32 = 15.0;
const AROUND: [(i32, i32); 8] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)];

impl Motion {
    fn new(width: usize, height: usize) -> Self {
        let (columns, rows) = (width.div_ceil(BLOCK), height.div_ceil(BLOCK));
        let small = || Plane::new(width / 2, height / 2);
        Self { columns, rows, shifts: vec![Shift::default(); columns * rows], small: [small(), small()] }
    }

    #[inline(always)]
    fn at(&self, x: usize, y: usize) -> Shift {
        self.shifts[(y / BLOCK).min(self.rows - 1) * self.columns + (x / BLOCK).min(self.columns - 1)]
    }

    fn find(&mut self, now: &Plane, before: &Plane) {
        now.halve_into(&mut self.small[0]);
        before.halve_into(&mut self.small[1]);
        let old = self.shifts.clone();
        for row in 0..self.rows {
            for column in 0..self.columns {
                // 邊緣不滿一塊時往內靠。
                let x = (column * BLOCK).min(now.width - BLOCK) & !1;
                let y = (row * BLOCK).min(now.height - BLOCK) & !1;
                let look = |list: &[Shift], dx: isize, dy: isize| {
                    let (c, r) = (column as isize + dx, row as isize + dy);
                    let inside = c >= 0 && r >= 0 && (c as usize) < self.columns && (r as usize) < self.rows;
                    // 換成一半大小的整數像素。
                    if inside { list[r as usize * self.columns + c as usize] } else { Shift::default() }
                };
                let coarse = |s: Shift| Shift { x: (s.x + 4) >> 3, y: (s.y + 4) >> 3 };
                let beside = coarse(look(&self.shifts, -1, 0));
                let guesses = [
                    beside, coarse(look(&self.shifts, 0, -1)), coarse(look(&self.shifts, 1, -1)),
                    coarse(look(&old, 0, 0)), coarse(look(&old, 1, 0)), coarse(look(&old, 0, 1)), coarse(look(&old, -1, 0)),
                ];
                let cost = |s: Shift| {
                    let stray = ((s.x - beside.x).abs() + (s.y - beside.y).abs()).min(8) as f32 * 2.0 * STRAY;
                    difference(&self.small[0], &self.small[1], x / 2, y / 2, BLOCK / 2, BLOCK / 2, s) + stray
                };
                let mut best = Shift::default();
                let mut least = cost(best);
                let mut tried = [Shift { x: i32::MAX, y: 0 }; 7];
                for (k, &guess) in guesses.iter().enumerate() {
                    if guess == Shift::default() || tried.contains(&guess) {
                        continue;
                    }
                    tried[k] = guess;
                    let total = cost(guess);
                    if total < least {
                        (best, least) = (guess, total);
                    }
                }
                for step in [8, 4, 2, 1] {
                    for _ in 0..2 {
                        let from = best;
                        for (dx, dy) in AROUND {
                            let next = Shift { x: from.x + dx * step, y: from.y + dy * step };
                            let total = cost(next);
                            if total < least {
                                (best, least) = (next, total);
                            }
                        }
                        if best == from {
                            break;
                        }
                    }
                }
                self.shifts[row * self.columns + column] = refine(now, before, x, y, Shift { x: best.x * 2, y: best.y * 2 });
            }
        }
    }
}

/// 在原尺寸對準到四分之一像素。
fn refine(now: &Plane, before: &Plane, x: usize, y: usize, from: Shift) -> Shift {
    let cost = |s: Shift| difference(now, before, x, y, BLOCK, BLOCK, s);
    let mut best = from;
    let mut least = cost(from);
    for (dx, dy) in AROUND {
        let next = Shift { x: from.x + dx, y: from.y + dy };
        let total = cost(next) + STRAY * 2.0;
        if total < least {
            (best, least) = (next, total);
        }
    }
    let middle = cost(best);
    // 左右各差多少，推算最低點在哪裡。
    let part = |before: f32, after: f32| {
        let steep = before.max(after) - middle;
        if steep > 0.0 && steep.is_finite() { ((before - after) / (2.0 * steep) * 4.0).round() as i32 } else { 0 }
    };
    Shift {
        x: best.x * 4 + part(cost(Shift { x: best.x - 1, ..best }), cost(Shift { x: best.x + 1, ..best })),
        y: best.y * 4 + part(cost(Shift { y: best.y - 1, ..best }), cost(Shift { y: best.y + 1, ..best })),
    }
}

#[inline(always)]
fn shade_of(first: f32) -> usize {
    // 一塊的第一個頻率是平均的 8 倍，亮度是三原色總和除以根號 3。
    ((first * (SHADES as f32 / (8.0 * 443.41))) as usize).min(SHADES - 1)
}

/// 每一塊靠中間的地方比較準，疊起來時份量多一點。
const WINDOW: [f32; N] = [0.342_02, 0.642_788, 0.866_025, 0.984_808, 0.984_808, 0.866_025, 0.642_788, 0.342_02];

/// 一段畫面的去雜訊。寬高至少 16，都是偶數。
pub struct VideoCleaner {
    width: usize,
    height: usize,
    /// 這一格；亮度是原尺寸，兩個色差是一半。
    now: [Plane; CHANNELS],
    /// 前一格處理好的結果。
    before: [Plane; CHANNELS],
    /// 前一格每一塊大約平均了幾格。
    counts: [Vec<f32>; CHANNELS],
    motion: Motion,
    noise: Option<Vec<f32>>,
    /// 已經有前一格。
    going: bool,
}

/// 一排有幾塊。
const fn blocks(length: usize) -> usize {
    (length - N).div_ceil(STEP) + 1
}

impl VideoCleaner {
    pub fn new(width: usize, height: usize) -> Option<Self> {
        if width < BLOCK || height < BLOCK || (width | height) & 1 == 1 || width.checked_mul(height)? > 1 << 26 {
            return None;
        }
        let planes = || [Plane::new(width, height), Plane::new(width / 2, height / 2), Plane::new(width / 2, height / 2)];
        let counts = planes().map(|p| vec![1.0; blocks(p.width) * blocks(p.height)]);
        Some(Self { width, height, now: planes(), before: planes(), counts, motion: Motion::new(width, height), noise: None, going: false })
    }

    /// 讀進下一格（RGBA），和前一格對準，回傳量到的雜訊。大小不對時回傳 `None`。
    pub fn look(&mut self, rgba: &[u8]) -> Option<Vec<f32>> {
        if rgba.len() != self.width * self.height * 4 {
            return None;
        }
        self.read(rgba);
        let mut sums = vec![0.0; NOISE_LEN];
        if self.going {
            self.motion.find(&self.now[0], &self.before[0]);
            self.measure(&mut sums);
        }
        Some(sums)
    }

    fn read(&mut self, rgba: &[u8]) {
        let [light, warm, tint] = &mut self.now;
        let (third, half, sixth) = (0.577_350_26, 0.707_106_77 * 0.25, 0.408_248_3 * 0.25);
        let width = self.width;
        for (y, lines) in rgba.chunks_exact(width * 8).enumerate() {
            let (top, bottom) = lines.split_at(width * 4);
            let (upper, lower) = light.data[y * 2 * width..(y * 2 + 2) * width].split_at_mut(width);
            for (line, out) in [(top, upper), (bottom, lower)] {
                for (p, out) in line.as_chunks::<4>().0.iter().zip(out) {
                    *out = f32::from(u16::from(p[0]) + u16::from(p[1]) + u16::from(p[2])) * third;
                }
            }
            let small = y * width / 2;
            let colors = warm.data[small..small + width / 2].iter_mut().zip(&mut tint.data[small..small + width / 2]);
            for ((a, b), (warm, tint)) in top.as_chunks::<8>().0.iter().zip(bottom.as_chunks::<8>().0.iter()).zip(colors) {
                let sum = |c: usize| i32::from(a[c]) + i32::from(a[c + 4]) + i32::from(b[c]) + i32::from(b[c + 4]);
                let (red, green, blue) = (sum(0), sum(1), sum(2));
                *warm = (red - blue) as f32 * half;
                *tint = (red - 2 * green + blue) as f32 * sixth;
            }
        }
    }

    /// 這一塊在前一格的樣子。
    #[inline(always)]
    fn earlier(&self, channel: usize, x: usize, y: usize) -> (Block, f32) {
        let scale = usize::from(channel > 0);
        let by = self.motion.at((x + N / 2) << scale, (y + N / 2) << scale);
        // 色差的畫面小一半，位移也要減半。
        let (dx, dy) = (by.x >> scale, by.y >> scale);
        let plane = &self.before[channel];
        let block = plane.moved(x as isize * 4 + dx as isize, y as isize * 4 + dy as isize);
        // 落在哪幾塊之間，取平均最少的。
        let (columns, rows) = (blocks(plane.width) as i32, blocks(plane.height) as i32);
        let (c, r) = ((x as i32 * 4 + dx) >> 4, (y as i32 * 4 + dy) >> 4);
        let mut count = f32::INFINITY;
        for (c, r) in [(c, r), (c + 1, r), (c, r + 1), (c + 1, r + 1)] {
            let at = r.clamp(0, rows - 1) * columns + c.clamp(0, columns - 1);
            count = count.min(self.counts[channel][at as usize]);
        }
        (block, count.clamp(0.01, MOST))
    }

    /// 前後兩格的差就是雜訊。真的在動的地方會差很多，所以只取差比較小的一半。
    fn measure(&self, sums: &mut [f32]) {
        let mut found: [Vec<(f32, usize, usize)>; SHADES] = Default::default();
        let compare = |channel: usize, x: usize, y: usize| {
            let now = forward(&self.now[channel].block(x, y));
            let (before, count) = self.earlier(channel, x, y);
            let before = forward(&before);
            let share = 1.0 / (1.0 + 1.0 / count);
            let power: [[f32; N]; N] = std::array::from_fn(|k| {
                let change = now[k] - before[k];
                (change * change * share).store()
            });
            (power, first_of(&now))
        };
        for y in (0..=self.height - BLOCK).step_by(BLOCK) {
            for x in (0..=self.width - BLOCK).step_by(BLOCK) {
                let (power, first) = compare(0, x + N / 2, y + N / 2);
                let total = power.iter().flatten().sum::<f32>() - power[0][0];
                // 完全沒變的是壓縮時直接沿用前一格，量不到雜訊。
                if total > 1.0 {
                    found[shade_of(first)].push((total, x, y));
                }
            }
        }
        let (spectra, counts) = sums.split_at_mut(SHADES * CHANNELS * FREQUENCIES);
        for (shade, list) in found.iter_mut().enumerate() {
            let half = list.len() / 2;
            if half == 0 {
                continue;
            }
            list.select_nth_unstable_by(half, |a, b| a.0.total_cmp(&b.0));
            counts[shade] = half as f32;
            let table = &mut spectra[shade * CHANNELS * FREQUENCIES..][..CHANNELS * FREQUENCIES];
            for &(_, x, y) in &list[..half] {
                for (channel, sums) in table.as_chunks_mut::<FREQUENCIES>().0.iter_mut().enumerate() {
                    let (power, _) = if channel == 0 {
                        compare(0, x + N / 2, y + N / 2)
                    } else {
                        let small = &self.now[channel];
                        compare(channel, (x / 2).min(small.width - N), (y / 2).min(small.height - N))
                    };
                    for (sum, value) in sums.iter_mut().zip(power.iter().flatten()) {
                        *sum += value;
                    }
                }
            }
        }
    }

    /// 把各段加起來的雜訊換成平均，和之前的混在一起。
    fn learn(&mut self, sums: &[f32]) {
        const TABLE: usize = CHANNELS * FREQUENCIES;
        let (spectra, counts) = sums.split_at(SHADES * TABLE);
        let mut fresh: Vec<f32> = spectra.as_chunks::<TABLE>().0.iter().zip(counts)
            .flat_map(|(table, &count)| table.iter().map(move |sum| (sum + 1.0) / count.max(1.0) * LOWER_HALF)).collect();
        let most = counts.iter().fold(0.0f32, |most, &count| most.max(count));
        if most == 0.0 {
            return;
        }
        // 太少的亮度用最接近的代替。
        let known: Vec<usize> = (0..SHADES).filter(|&s| counts[s] >= most.min(12.0)).collect();
        for shade in 0..SHADES {
            let near = *known.iter().min_by_key(|&&s| s.abs_diff(shade)).expect("至少有一段");
            if near != shade {
                fresh.copy_within(near * TABLE..(near + 1) * TABLE, shade * TABLE);
            }
        }
        match &mut self.noise {
            None => self.noise = Some(fresh),
            // 換場景時會量到很大的差，所以只能慢慢變大。
            Some(noise) => for (old, new) in noise.iter_mut().zip(fresh) {
                *old += if new > *old { (new.min(*old * 2.0) - *old) * 0.1 } else { (new - *old) * 0.2 };
            },
        }
    }

    /// 清掉 [`look`](Self::look) 讀進來的這一格，寫成 RGBA。`sums` 是各段量到的雜訊加起來；`strength` 越大清得越乾淨，1 是一般。
    pub fn clean(&mut self, sums: &[f32], strength: f32, rgba: &mut [u8]) -> bool {
        if sums.len() != NOISE_LEN || rgba.len() != self.width * self.height * 4 {
            return false;
        }
        if self.going {
            self.learn(sums);
        }
        match self.noise.take() {
            Some(noise) if self.going => {
                for channel in 0..CHANNELS {
                    self.filter(channel, &noise, strength);
                }
                self.noise = Some(noise);
            }
            _ => {}
        }
        self.going = true;
        std::mem::swap(&mut self.now, &mut self.before);
        self.write(rgba);
        true
    }

    /// 處理一個顏色，結果放回 `now`。
    fn filter(&mut self, channel: usize, noise: &[f32], strength: f32) {
        let Plane { width, height, .. } = self.now[channel];
        let (columns, rows) = (blocks(width), blocks(height));
        let mut counts = vec![0.0; columns * rows];
        // 正在疊的 8 列與份量；疊完的往上移。
        let mut pile = vec![0.0f32; N * width];
        let mut weight = vec![0.0f32; N * width];
        let mut result = vec![0.0; width * height];
        let mut done = 0;
        for row in 0..rows {
            let y = (row * STEP).min(height - N);
            if y > done {
                flush(&mut pile, &mut weight, &mut result, width, done, y - done);
                done = y;
            }
            for column in 0..columns {
                let x = (column * STEP).min(width - N);
                let now = forward(&self.now[channel].block(x, y));
                let (before, count) = self.earlier(channel, x, y);
                let before = forward(&before);
                let light = if channel == 0 { first_of(&now) } else { self.light(x, y) };
                let table = &noise[(shade_of(light) * CHANNELS + channel) * FREQUENCIES..][..FREQUENCIES];
                let (block, kept, share) = merge(&now, &before, table, count, strength);
                counts[row * columns + column] = share;
                let block = backward(&block);
                let trust = 1.0 / (1.0 + kept);
                let window = Lanes::load(&WINDOW);
                for (k, line) in block.iter().enumerate() {
                    let at = k * width + x;
                    let share = window * (WINDOW[k] * trust);
                    let (sum, total) = (load(&pile, at) + *line * share, load(&weight, at) + share);
                    pile[at..at + N].copy_from_slice(&sum.store());
                    weight[at..at + N].copy_from_slice(&total.store());
                }
            }
        }
        flush(&mut pile, &mut weight, &mut result, width, done, height - done);
        self.counts[channel] = counts;
        self.now[channel].data = result;
    }

    /// 色差的一塊有多亮，單位和亮度的第一個頻率相同。
    #[inline(always)]
    fn light(&self, x: usize, y: usize) -> f32 {
        let line = self.before[0].width;
        let at = |dx: usize, dy: usize| self.before[0].data[((y + dy) * 2).min(self.height - 1) * line + ((x + dx) * 2).min(line - 1)];
        (at(2, 2) + at(5, 2) + at(2, 5) + at(5, 5)) * 2.0
    }

    fn write(&self, rgba: &mut [u8]) {
        let [light, warm, tint] = &self.before;
        let (wide, tall) = (warm.width, warm.height);
        let near = |at: usize, size: usize| if at & 1 == 1 { (at / 2 + 1).min(size - 1) } else { (at / 2).saturating_sub(1) };
        let mut lines = [vec![0.0f32; wide], vec![0.0f32; wide]];
        for (y, out) in rgba.chunks_exact_mut(self.width * 4).enumerate() {
            // 色差放大一倍：離得近的佔四分之三。
            let (a, b) = (y / 2 * wide, near(y, tall) * wide);
            for (line, plane) in lines.iter_mut().zip([warm, tint]) {
                for (x, value) in line.iter_mut().enumerate() {
                    *value = plane.data[a + x] * 0.75 + plane.data[b + x] * 0.25;
                }
            }
            let bright = &light.data[y * self.width..][..self.width];
            for (x, (pixel, light)) in out.as_chunks_mut::<4>().0.iter_mut().zip(bright).enumerate() {
                let (c, d) = (x / 2, near(x, wide));
                let mix = |line: &[f32]| line[c] * 0.75 + line[d] * 0.25;
                let (light, warm, tint) = (light * 0.577_350_26, mix(&lines[0]) * 0.707_106_77, mix(&lines[1]) * 0.408_248_3);
                let round = DITHER[(y & 3) * 4 + (x & 3)];
                pixel[0] = (light + warm + tint + round) as u8;
                pixel[1] = (light - 2.0 * tint + round) as u8;
                pixel[2] = (light - warm + tint + round) as u8;
                pixel[3] = 255;
            }
        }
    }
}

/// 進位的門檻輪流換，平滑的暗處才不會出現一圈一圈的色帶。
const DITHER: [f32; 16] = {
    let order = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    let mut out = [0.0; 16];
    let mut i = 0;
    while i < 16 {
        out[i] = (order[i] as f32 + 0.5) / 16.0;
        i += 1;
    }
    out
};

/// 疊完的幾列除以份量寫出去，剩下的往上移。
fn flush(pile: &mut [f32], weight: &mut [f32], result: &mut [f32], width: usize, from: usize, lines: usize) {
    let count = lines * width;
    for ((out, sum), weight) in result[from * width..][..count].iter_mut().zip(&*pile).zip(&*weight) {
        *out = sum / weight;
    }
    for list in [pile, weight] {
        list.copy_within(count.., 0);
        let left = list.len() - count;
        list[left..].fill(0.0);
    }
}

/// 整塊的平均，乘上 8。
#[inline(always)]
fn first_of(block: &Block) -> f32 {
    block[0].store()[0]
}

/// 這一格和前一格的同一塊合起來，再拿掉剩下的雜訊。回傳留下多少頻率，和相當於平均了幾格。
#[inline(always)]
fn merge(now: &Block, before: &Block, noise: &[f32], count: f32, strength: f32) -> (Block, f32, f32) {
    let one = Lanes::splat(1.0);
    let tiny = Lanes::splat(1e-6);
    let least = 1.0 / (count + 1.0);
    let same = SAME * (1.0 + 1.0 / count);
    let limit = strength * strength;
    let mut kept = Lanes::splat(0.0);
    let mut left = Lanes::splat(0.0);
    let mut first = 0.0;
    let mut out: Block = std::array::from_fn(|k| {
        let noise = load(noise, k * N);
        let change = now[k] - before[k];
        let power = change * change;
        let moved = ((power - noise * same) / (power + tiny)).positive();
        let gain = moved * (1.0 - least) + Lanes::splat(least);
        let value = before[k] + change * gain;
        if k == 0 {
            first = value.store()[0];
        }
        // 合起來之後雜訊剩幾成；沒有前一格可以平均的地方，要清得多一點。
        let stay = one - gain;
        let rest = gain * gain + stay * stay * (1.0 / count);
        let square = value * value;
        let keep = ((square - noise * rest * (one + rest * 2.0) * limit) / (square + tiny)).positive();
        left = left + rest;
        kept = kept + keep * keep;
        value * keep
    });
    // 整塊的平均不動，只有時間上的平均。
    let mut top = out[0].store();
    top[0] = first;
    out[0] = Lanes::load(&top);
    (out, kept.sum(), FREQUENCIES as f32 / left.sum())
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIDTH: usize = 192;
    const HEIGHT: usize = 144;

    /// 固定的假雜訊，大約是標準差 `size`。
    struct Grain(u32);

    impl Grain {
        fn next(&mut self, size: f32) -> f32 {
            let mut sum = 0.0;
            for _ in 0..6 {
                self.0 ^= self.0 << 13;
                self.0 ^= self.0 >> 17;
                self.0 ^= self.0 << 5;
                sum += (self.0 >> 8) as f32 / (1 << 24) as f32 - 0.5;
            }
            sum * size * std::f32::consts::SQRT_2
        }
    }

    /// 第 `t` 格：靜止的漸層與條紋，加上一塊往右移的亮方塊。
    fn scene(t: usize) -> Vec<u8> {
        (0..HEIGHT).flat_map(|y| (0..WIDTH).flat_map(move |x| {
            let square = (8 + t * 3..32 + t * 3).contains(&x) && (28..52).contains(&y);
            let light = if square { 190 } else { 60 + x / 8 + if (y / 6) % 2 == 0 { 18 } else { 0 } };
            [light as u8, (light - 8) as u8, (light - 20) as u8, 255]
        })).collect()
    }

    fn grainy(clean: &[u8], grain: &mut Grain, size: f32) -> Vec<u8> {
        clean.iter().enumerate().map(|(i, &v)| if i % 4 == 3 { 255 } else { (f32::from(v) + grain.next(size) + 0.5) as u8 }).collect()
    }

    fn error(a: &[u8], b: &[u8]) -> f64 {
        let sum: f64 = a.iter().zip(b).map(|(a, b)| (f64::from(*a) - f64::from(*b)).powi(2)).sum();
        (sum / (a.len() / 4 * 3) as f64).sqrt()
    }

    fn step(cleaner: &mut VideoCleaner, frame: &[u8], strength: f32) -> Vec<u8> {
        let sums = cleaner.look(frame).unwrap();
        let mut out = vec![0; frame.len()];
        assert!(cleaner.clean(&sums, strength, &mut out));
        out
    }

    #[test]
    fn frequencies_come_back_as_the_same_values() {
        let mut grain = Grain(7);
        let block: Block = std::array::from_fn(|_| Lanes::load(&std::array::from_fn(|_| grain.next(40.0))));
        let there = forward(&block);
        let back = backward(&there);
        let energy = |b: &Block| b.iter().map(|&row| (row * row).sum()).sum::<f32>();
        assert!((energy(&there) / energy(&block) - 1.0).abs() < 1e-4);
        for (a, b) in block.iter().zip(&back) {
            assert!((*a - *b).abs().sum() < 1e-2);
        }
        let flat = forward(&[Lanes::splat(3.0); 8]);
        assert!((first_of(&flat) - 24.0).abs() < 1e-3 && (energy(&flat) - 576.0).abs() < 0.1);
    }

    #[test]
    fn grain_goes_away_and_moving_things_leave_no_trail() {
        let mut cleaner = VideoCleaner::new(WIDTH, HEIGHT).unwrap();
        let mut grain = Grain(99);
        for t in 0..16 {
            let clean = scene(t);
            let noisy = grainy(&clean, &mut grain, 9.0);
            let out = step(&mut cleaner, &noisy, 0.8);
            if t >= 6 {
                assert!(error(&out, &clean) < error(&noisy, &clean) * 0.5, "第 {t} 格 {} {}", error(&out, &clean), error(&noisy, &clean));
                // 方塊剛離開的地方要露出原本的背景。
                let trail = |image: &[u8]| (30..50).map(|y| f64::from(image[(y * WIDTH + 8 + t * 3 - 3) * 4])).sum::<f64>() / 20.0;
                assert!((trail(&out) - trail(&clean)).abs() < 12.0, "第 {t} 格 {} {}", trail(&out), trail(&clean));
            }
        }
    }

    #[test]
    fn a_clean_video_stays_the_same() {
        let mut cleaner = VideoCleaner::new(WIDTH, HEIGHT).unwrap();
        for t in 0..8 {
            let clean = scene(t);
            assert!(error(&step(&mut cleaner, &clean, 0.8), &clean) < 1.5, "第 {t} 格");
        }
        // 完全不動時也一樣。
        let still = scene(8);
        for _ in 0..8 {
            assert!(error(&step(&mut cleaner, &still, 0.8), &still) < 1.5);
        }
    }

    #[test]
    fn a_new_scene_does_not_show_the_old_one() {
        let mut cleaner = VideoCleaner::new(WIDTH, HEIGHT).unwrap();
        let mut grain = Grain(5);
        for t in 0..8 {
            step(&mut cleaner, &grainy(&scene(t), &mut grain, 6.0), 0.8);
        }
        let next: Vec<u8> = scene(3).as_chunks::<{ WIDTH * 4 }>().0.iter().rev().flatten().map(|v| 255 - v / 2).collect();
        let noisy = grainy(&next, &mut grain, 6.0);
        let out = step(&mut cleaner, &noisy, 0.8);
        assert!(error(&out, &next) <= error(&noisy, &next) * 1.05, "{} {}", error(&out, &next), error(&noisy, &next));
    }

    #[test]
    fn bands_with_shared_noise_match_the_whole_picture() {
        let line = WIDTH * 4;
        let mut whole = VideoCleaner::new(WIDTH, HEIGHT).unwrap();
        // 上半 64 列、下半 80 列，各多看 32 列。
        let mut upper = VideoCleaner::new(WIDTH, 96).unwrap();
        let mut lower = VideoCleaner::new(WIDTH, 112).unwrap();
        let mut grain = Grain(21);
        for t in 0..10 {
            let clean = scene(t);
            let noisy = grainy(&clean, &mut grain, 8.0);
            let one = step(&mut whole, &noisy, 0.8);
            let (a, b) = (&noisy[..96 * line], &noisy[32 * line..]);
            let sums: Vec<f32> = upper.look(a).unwrap().iter().zip(lower.look(b).unwrap()).map(|(a, b)| a + b).collect();
            let (mut top, mut bottom) = (vec![0; a.len()], vec![0; b.len()]);
            assert!(upper.clean(&sums, 0.8, &mut top) && lower.clean(&sums, 0.8, &mut bottom));
            let two = [&top[..64 * line], &bottom[32 * line..]].concat();
            assert!(error(&one, &two) < 2.0, "第 {t} 格 {}", error(&one, &two));
        }
    }

    #[test]
    fn refuses_sizes_that_do_not_fit() {
        for (width, height) in [(8, 64), (64, 14), (33, 64), (64, 35), (1 << 20, 1 << 20)] {
            assert!(VideoCleaner::new(width, height).is_none());
        }
        let mut cleaner = VideoCleaner::new(16, 16).unwrap();
        assert!(cleaner.look(&[0; 12]).is_none());
        let sums = cleaner.look(&[120; 16 * 16 * 4]).unwrap();
        assert!(!cleaner.clean(&sums[1..], 1.0, &mut [0; 16 * 16 * 4]));
        // 最小的尺寸與不是 4 的倍數的尺寸也能處理。
        for (width, height) in [(16, 16), (18, 22), (50, 30)] {
            let mut cleaner = VideoCleaner::new(width, height).unwrap();
            let mut grain = Grain(3);
            for _ in 0..4 {
                let out = step(&mut cleaner, &grainy(&vec![120; width * height * 4], &mut grain, 5.0), 1.0);
                assert!(out.as_chunks::<4>().0.iter().all(|p| p[3] == 255 && p[0].abs_diff(120) < 20));
            }
        }
    }
}
