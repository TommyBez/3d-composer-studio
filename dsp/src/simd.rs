//! Four f32 lanes: one WASM register in the browser, a plain array in the
//! native tests. Both perform the same IEEE operations in the same order.
use std::ops::{Add, Mul, Sub};

#[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
compile_error!("Build with pnpm dsp, which enables simd128.");

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::*;
#[cfg(not(target_arch = "wasm32"))]
use native::*;

#[derive(Clone, Copy)]
#[repr(transparent)]
pub struct F4(v128);

impl F4 {
    #[inline(always)]
    pub fn new(x: [f32; 4]) -> Self {
        Self(f32x4(x[0], x[1], x[2], x[3]))
    }
    #[inline(always)]
    pub fn splat(x: f32) -> Self {
        Self(f32x4_splat(x))
    }
    // The first four values of a slice.
    #[inline(always)]
    pub fn load(x: &[f32]) -> Self {
        let x = &x[..4];
        // SAFETY: the slice holds 16 bytes and WASM accepts any alignment.
        Self(unsafe { v128_load(x.as_ptr().cast()) })
    }
    #[inline(always)]
    pub fn store(self, x: &mut [f32]) {
        let x = &mut x[..4];
        // SAFETY: as above, for an exclusive slice.
        unsafe { v128_store(x.as_mut_ptr().cast(), self.0) }
    }
    #[inline(always)]
    pub fn first(self) -> f32 {
        f32x4_extract_lane::<0>(self.0)
    }
    #[inline(always)]
    pub fn second(self) -> f32 {
        f32x4_extract_lane::<1>(self.0)
    }
    #[inline(always)]
    pub fn third(self) -> f32 {
        f32x4_extract_lane::<2>(self.0)
    }
    #[inline(always)]
    pub fn fourth(self) -> f32 {
        f32x4_extract_lane::<3>(self.0)
    }
    #[inline(always)]
    pub fn min(self, other: Self) -> Self {
        Self(f32x4_pmin(self.0, other.0))
    }
    #[inline(always)]
    pub fn max(self, other: Self) -> Self {
        Self(f32x4_pmax(self.0, other.0))
    }
    #[inline(always)]
    pub fn abs(self) -> Self {
        Self(f32x4_abs(self.0))
    }
    #[inline(always)]
    pub fn floor(self) -> Self {
        Self(f32x4_floor(self.0))
    }
    #[inline(always)]
    pub fn recip(self) -> Self {
        Self(f32x4_div(f32x4_splat(1.), self.0))
    }
    // Sums of two registers, side by side in the first two lanes.
    #[inline(always)]
    pub fn sums(self, other: Self) -> Self {
        let low = i32x4_shuffle::<0, 1, 4, 5>(self.0, other.0);
        let high = i32x4_shuffle::<2, 3, 6, 7>(self.0, other.0);
        let pairs = f32x4_add(low, high);
        Self(f32x4_add(
            i32x4_shuffle::<0, 2, 0, 2>(pairs, pairs),
            i32x4_shuffle::<1, 3, 1, 3>(pairs, pairs),
        ))
    }
    #[inline(always)]
    pub fn transpose([a, b, c, d]: [Self; 4]) -> [Self; 4] {
        let ab = i32x4_shuffle::<0, 4, 1, 5>(a.0, b.0);
        let cd = i32x4_shuffle::<0, 4, 1, 5>(c.0, d.0);
        let ef = i32x4_shuffle::<2, 6, 3, 7>(a.0, b.0);
        let gh = i32x4_shuffle::<2, 6, 3, 7>(c.0, d.0);
        [
            Self(i32x4_shuffle::<0, 1, 4, 5>(ab, cd)),
            Self(i32x4_shuffle::<2, 3, 6, 7>(ab, cd)),
            Self(i32x4_shuffle::<0, 1, 4, 5>(ef, gh)),
            Self(i32x4_shuffle::<2, 3, 6, 7>(ef, gh)),
        ]
    }
    // Advance phases measured in cycles and fold them below one.
    #[inline(always)]
    pub fn step(&mut self, dx: Self) -> Self {
        let next = f32x4_add(self.0, dx.0);
        let one = f32x4_splat(1.);
        self.0 = v128_bitselect(f32x4_sub(next, one), next, f32x4_ge(next, one));
        *self
    }
}
impl Add for F4 {
    type Output = Self;
    #[inline(always)]
    fn add(self, other: Self) -> Self {
        Self(f32x4_add(self.0, other.0))
    }
}
impl Sub for F4 {
    type Output = Self;
    #[inline(always)]
    fn sub(self, other: Self) -> Self {
        Self(f32x4_sub(self.0, other.0))
    }
}
impl Mul for F4 {
    type Output = Self;
    #[inline(always)]
    fn mul(self, other: Self) -> Self {
        Self(f32x4_mul(self.0, other.0))
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[allow(non_camel_case_types)]
mod native {
    use std::array::from_fn;
    pub type v128 = [f32; 4];
    pub fn f32x4(a: f32, b: f32, c: f32, d: f32) -> v128 {
        [a, b, c, d]
    }
    pub fn f32x4_splat(x: f32) -> v128 {
        [x; 4]
    }
    pub unsafe fn v128_load(x: *const v128) -> v128 {
        x.read_unaligned()
    }
    pub unsafe fn v128_store(x: *mut v128, value: v128) {
        x.write_unaligned(value)
    }
    pub fn f32x4_extract_lane<const N: usize>(x: v128) -> f32 {
        x[N]
    }
    pub fn f32x4_add(a: v128, b: v128) -> v128 {
        from_fn(|i| a[i] + b[i])
    }
    pub fn f32x4_sub(a: v128, b: v128) -> v128 {
        from_fn(|i| a[i] - b[i])
    }
    pub fn f32x4_mul(a: v128, b: v128) -> v128 {
        from_fn(|i| a[i] * b[i])
    }
    pub fn f32x4_div(a: v128, b: v128) -> v128 {
        from_fn(|i| a[i] / b[i])
    }
    pub fn f32x4_pmin(a: v128, b: v128) -> v128 {
        from_fn(|i| if b[i] < a[i] { b[i] } else { a[i] })
    }
    pub fn f32x4_pmax(a: v128, b: v128) -> v128 {
        from_fn(|i| if a[i] < b[i] { b[i] } else { a[i] })
    }
    pub fn f32x4_abs(x: v128) -> v128 {
        x.map(f32::abs)
    }
    pub fn f32x4_floor(x: v128) -> v128 {
        x.map(f32::floor)
    }
    pub fn f32x4_ge(a: v128, b: v128) -> [bool; 4] {
        from_fn(|i| a[i] >= b[i])
    }
    pub fn v128_bitselect(yes: v128, no: v128, mask: [bool; 4]) -> v128 {
        from_fn(|i| if mask[i] { yes[i] } else { no[i] })
    }
    pub fn i32x4_shuffle<const A: usize, const B: usize, const C: usize, const D: usize>(
        a: v128,
        b: v128,
    ) -> v128 {
        [A, B, C, D].map(|i| if i < 4 { a[i] } else { b[i - 4] })
    }
}
