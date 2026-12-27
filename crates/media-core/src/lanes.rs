//! 一次算 8 個數字。有 SIMD 的 WebAssembly 直接用 SIMD 指令，其他地方是一般的迴圈，結果相同。

use core::ops::{Add, Div, Mul, Sub};

pub use imp::Lanes;

pub const LANES: usize = 8;

/// 8 列、每列 8 個。
pub type Block = [Lanes; LANES];

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod imp {
    use super::Block;
    use core::arch::wasm32::{f32x4, f32x4_abs, f32x4_add, f32x4_div, f32x4_extract_lane, f32x4_max, f32x4_mul, f32x4_splat, f32x4_sub, i32x4_shuffle, v128};

    #[derive(Clone, Copy)]
    pub struct Lanes(v128, v128);

    impl Lanes {
        #[inline(always)]
        pub fn load(v: &[f32; 8]) -> Self {
            Self(f32x4(v[0], v[1], v[2], v[3]), f32x4(v[4], v[5], v[6], v[7]))
        }

        #[inline(always)]
        pub fn splat(v: f32) -> Self {
            Self(f32x4_splat(v), f32x4_splat(v))
        }

        #[inline(always)]
        pub fn store(self) -> [f32; 8] {
            let (a, b) = (self.0, self.1);
            [
                f32x4_extract_lane::<0>(a), f32x4_extract_lane::<1>(a), f32x4_extract_lane::<2>(a), f32x4_extract_lane::<3>(a),
                f32x4_extract_lane::<0>(b), f32x4_extract_lane::<1>(b), f32x4_extract_lane::<2>(b), f32x4_extract_lane::<3>(b),
            ]
        }

        #[inline(always)]
        pub fn abs(self) -> Self {
            Self(f32x4_abs(self.0), f32x4_abs(self.1))
        }

        /// 負的變成 0。
        #[inline(always)]
        pub fn positive(self) -> Self {
            let zero = f32x4_splat(0.0);
            Self(f32x4_max(self.0, zero), f32x4_max(self.1, zero))
        }

        #[inline(always)]
        pub(super) fn zip(self, other: Self, with: impl Fn(v128, v128) -> v128) -> Self {
            Self(with(self.0, other.0), with(self.1, other.1))
        }

        #[inline(always)]
        pub(super) fn plus(self, other: Self) -> Self {
            self.zip(other, |a, b| f32x4_add(a, b))
        }

        #[inline(always)]
        pub(super) fn minus(self, other: Self) -> Self {
            self.zip(other, |a, b| f32x4_sub(a, b))
        }

        #[inline(always)]
        pub(super) fn times(self, other: Self) -> Self {
            self.zip(other, |a, b| f32x4_mul(a, b))
        }

        #[inline(always)]
        pub(super) fn over(self, other: Self) -> Self {
            self.zip(other, |a, b| f32x4_div(a, b))
        }
    }

    #[inline(always)]
    fn turn4(a: v128, b: v128, c: v128, d: v128) -> [v128; 4] {
        let (ab, cd) = (i32x4_shuffle::<0, 4, 1, 5>(a, b), i32x4_shuffle::<0, 4, 1, 5>(c, d));
        let (ef, gh) = (i32x4_shuffle::<2, 6, 3, 7>(a, b), i32x4_shuffle::<2, 6, 3, 7>(c, d));
        [
            i32x4_shuffle::<0, 1, 4, 5>(ab, cd), i32x4_shuffle::<2, 3, 6, 7>(ab, cd),
            i32x4_shuffle::<0, 1, 4, 5>(ef, gh), i32x4_shuffle::<2, 3, 6, 7>(ef, gh),
        ]
    }

    /// 列與欄對調。
    #[inline(always)]
    pub fn turned(v: &Block) -> Block {
        let a = turn4(v[0].0, v[1].0, v[2].0, v[3].0);
        let b = turn4(v[4].0, v[5].0, v[6].0, v[7].0);
        let c = turn4(v[0].1, v[1].1, v[2].1, v[3].1);
        let d = turn4(v[4].1, v[5].1, v[6].1, v[7].1);
        core::array::from_fn(|k| if k < 4 { Lanes(a[k], b[k]) } else { Lanes(c[k - 4], d[k - 4]) })
    }
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
mod imp {
    use super::Block;

    #[derive(Clone, Copy)]
    pub struct Lanes([f32; 8]);

    impl Lanes {
        #[inline(always)]
        pub fn load(v: &[f32; 8]) -> Self {
            Self(*v)
        }

        #[inline(always)]
        pub fn splat(v: f32) -> Self {
            Self([v; 8])
        }

        #[inline(always)]
        pub fn store(self) -> [f32; 8] {
            self.0
        }

        #[inline(always)]
        pub fn abs(self) -> Self {
            Self(self.0.map(f32::abs))
        }

        /// 負的變成 0。
        #[inline(always)]
        pub fn positive(self) -> Self {
            Self(self.0.map(|v| v.max(0.0)))
        }

        #[inline(always)]
        fn zip(self, other: Self, with: impl Fn(f32, f32) -> f32) -> Self {
            Self(core::array::from_fn(|i| with(self.0[i], other.0[i])))
        }

        #[inline(always)]
        pub(super) fn plus(self, other: Self) -> Self {
            self.zip(other, |a, b| a + b)
        }

        #[inline(always)]
        pub(super) fn minus(self, other: Self) -> Self {
            self.zip(other, |a, b| a - b)
        }

        #[inline(always)]
        pub(super) fn times(self, other: Self) -> Self {
            self.zip(other, |a, b| a * b)
        }

        #[inline(always)]
        pub(super) fn over(self, other: Self) -> Self {
            self.zip(other, |a, b| a / b)
        }
    }

    /// 列與欄對調。
    #[inline(always)]
    pub fn turned(v: &Block) -> Block {
        core::array::from_fn(|y| Lanes(core::array::from_fn(|x| v[x].0[y])))
    }
}

pub use imp::turned;

impl Lanes {
    #[inline(always)]
    pub fn sum(self) -> f32 {
        let v = self.store();
        (v[0] + v[4]) + (v[1] + v[5]) + ((v[2] + v[6]) + (v[3] + v[7]))
    }
}

impl Add for Lanes {
    type Output = Self;
    #[inline(always)]
    fn add(self, other: Self) -> Self {
        self.plus(other)
    }
}

impl Sub for Lanes {
    type Output = Self;
    #[inline(always)]
    fn sub(self, other: Self) -> Self {
        self.minus(other)
    }
}

impl Mul for Lanes {
    type Output = Self;
    #[inline(always)]
    fn mul(self, other: Self) -> Self {
        self.times(other)
    }
}

impl Mul<f32> for Lanes {
    type Output = Self;
    #[inline(always)]
    fn mul(self, other: f32) -> Self {
        self.times(Self::splat(other))
    }
}

impl Div for Lanes {
    type Output = Self;
    #[inline(always)]
    fn div(self, other: Self) -> Self {
        self.over(other)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn works_on_eight_numbers_at_once() {
        let a = Lanes::load(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0]);
        assert_eq!(((a + a) * 0.5 - Lanes::splat(4.0)).abs().store(), [3.0, 2.0, 1.0, 0.0, 1.0, 2.0, 3.0, 4.0]);
        assert_eq!((a - Lanes::splat(6.0)).positive().store(), [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 2.0]);
        assert_eq!((a / a).sum(), 8.0);
        let rows: Block = std::array::from_fn(|y| Lanes::load(&std::array::from_fn(|x| (y * 8 + x) as f32)));
        let columns = turned(&rows);
        for (x, column) in columns.iter().enumerate() {
            assert_eq!(column.store(), std::array::from_fn(|y| (y * 8 + x) as f32));
        }
    }
}
