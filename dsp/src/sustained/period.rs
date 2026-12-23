//! One period of a source, drawn from its spectrum when a note starts. Every
//! partial above the limit is simply absent, so reading it never aliases.
use crate::math::{sine, INAUDIBLE};
use crate::simd::F4;

const SIZE: usize = 1024;
pub const PARTIALS: usize = 240;
// Tubes and strings delay the higher partials a little more. A low note is
// softer on the converters than a perfect pulse, and no less bright.
const DISPERSION: f32 = 0.004;

// The soft and the loud wave of the same source, side by side: one complex
// transform draws the first in its real part, the second in the imaginary one.
// The first point is repeated at the end for the interpolation.
pub struct Period([[f32; 2]; SIZE + 1]);

impl Period {
    // Levels of the partials from the fundamental. Their phase is a quarter
    // of a cycle for the saw of a string, near zero for the pulse of a reed.
    pub fn new(partials: &[[f32; 2]], phase: f32) -> Self {
        let mut wave = [[0.; 2]; SIZE + 1];
        let slot = |k: usize| k.reverse_bits() >> (usize::BITS - SIZE.trailing_zeros());
        for (i, [soft, loud]) in partials.iter().enumerate() {
            if soft.max(*loud) > INAUDIBLE {
                let k = i + 1;
                let angle = phase + DISPERSION * (k * k) as f32;
                let (sin, cos) = (0.5 * sine(angle), 0.5 * sine(angle + 0.25));
                wave[slot(k)] = [soft * cos - loud * sin, soft * sin + loud * cos];
                wave[slot(SIZE - k)] = [soft * cos + loud * sin, loud * cos - soft * sin];
            }
        }
        let mut half = 1;
        while half < SIZE {
            for j in 0..half {
                let angle = j as f32 / (2 * half) as f32;
                let (s, c) = (sine(angle), sine(angle + 0.25));
                for a in (j..SIZE).step_by(2 * half) {
                    let ([x, y], [u, v]) = (wave[a], wave[a + half]);
                    let (u, v) = (u * c - v * s, u * s + v * c);
                    wave[a] = [x + u, y + v];
                    wave[a + half] = [x - u, y - v];
                }
            }
            half *= 2;
        }
        wave[SIZE] = wave[0];
        Self(wave)
    }

    #[inline(always)]
    pub fn read(&self, phase: f32, blend: f32) -> f32 {
        let at = phase * SIZE as f32;
        let i = at as usize;
        let x = at - i as f32;
        let (a, b) = (self.0[i % SIZE], self.0[i % SIZE + 1]);
        let soft = a[0] + x * (b[0] - a[0]);
        let loud = a[1] + x * (b[1] - a[1]);
        soft + blend * (loud - soft)
    }

    // Four players at different points of the period.
    #[inline(always)]
    pub fn chorus(&self, phase: F4, blend: F4) -> F4 {
        let at = phase * F4::splat(SIZE as f32);
        let x = at - at.floor();
        let points = [at.first(), at.second(), at.third(), at.fourth()];
        let points = points.map(|at| F4::load(&self.0.as_flattened()[at as usize % SIZE * 2..]));
        let [soft, loud, next_soft, next_loud] = F4::transpose(points);
        let soft = soft + x * (next_soft - soft);
        let loud = loud + x * (next_loud - loud);
        soft + blend * (loud - soft)
    }
}
