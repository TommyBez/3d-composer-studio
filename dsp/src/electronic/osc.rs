//! Band-limited oscillators and the filters behind them.
use super::Key;
use crate::math::{Chunk, Filter, Lowpass, CHUNK};
use crate::simd::F4;
use std::f32::consts::{PI, SQRT_2};

// What a cubic B-spline step of height two still misses `a` samples away from
// its edge. Four samples wide, it buries the images that two would let through.
#[inline(always)]
fn rest(a: F4) -> F4 {
    let square = |x: F4| x * x;
    let far = square(square((F4::splat(2.) - a).max(F4::splat(0.))));
    let near = square(square((F4::splat(1.) - a).max(F4::splat(0.))));
    (far - F4::splat(4.) * near) * F4::splat(1. / 12.)
}

// One where x is positive, zero elsewhere.
#[inline(always)]
fn positive(x: F4) -> F4 {
    (x * F4::splat(1e9)).max(F4::splat(0.)).min(F4::splat(1.))
}

#[inline(always)]
pub fn saws(p: F4, dx: F4) -> F4 {
    let (one, slope) = (F4::splat(1.), dx.recip());
    p + p - one + rest(p * slope) - rest((one - p) * slope)
}

#[inline(always)]
pub fn pulses(p: F4, dx: F4, width: F4) -> F4 {
    let q = p + F4::splat(1.) - width;
    saws(q - q.floor(), dx) - saws(p, dx)
}

// A saw silenced for the rest of the cycle beyond a moving width.
#[inline(always)]
pub fn chopped(p: F4, dx: F4, width: F4) -> F4 {
    let (one, half, slope) = (F4::splat(1.), F4::splat(0.5), dx.recip());
    let open = positive(width - p);
    let edge = rest((p - width).abs() * slope) * (open + open - one) * (half - width);
    (p + p - one) * open + half * (rest(p * slope) - rest((one - p) * slope)) + edge
}

// A saw restarted at every cycle of a slower one. All its edges are known
// from the phase of the master, on both sides of the restart.
#[inline(always)]
pub fn synced(p: F4, dx: F4, ratio: F4) -> F4 {
    let (zero, one, slope) = (F4::splat(0.), F4::splat(1.), dx.recip());
    let fast = (dx * ratio).recip();
    let turns = (p * ratio).floor();
    let phase = p * ratio - turns;
    let whole = ratio.floor();
    let cut = ratio - whole;
    let restart = cut * (rest(p * slope) - rest((one - p) * slope));
    let after = turns.min(one) * rest(phase * fast) + rest((p + cut * ratio.recip()) * slope);
    let before = (whole - turns).max(zero).min(one) * rest((one - phase) * fast);
    phase + phase - one + restart + after - before
}

// Groups of four oscillators, each with its interval, level and position.
pub struct Stack<const N: usize> {
    phases: [F4; N],
    ratios: [F4; N],
    left: [F4; N],
    right: [F4; N],
}
impl<const N: usize> Stack<N> {
    // Each voice is a ratio, a level and a pan. The starts are scattered over
    // a part of the cycle: zero gives the same attack to every note.
    pub fn new(key: &mut Key, scatter: f32, voices: &[(f32, f32, f32)]) -> Self {
        let voice = |i: usize| voices.get(i).copied().unwrap_or((1., 0., 0.));
        let pack = |f: &mut dyn FnMut(usize) -> f32| -> [F4; N] {
            std::array::from_fn(|k| F4::new(std::array::from_fn(|i| f(4 * k + i))))
        };
        Self {
            phases: pack(&mut |i| {
                let start = key.noise.next().abs() * scatter;
                (key.elapsed * key.hz * voice(i).0 + start).fract()
            }),
            ratios: pack(&mut |i| voice(i).0),
            left: pack(&mut |i| voice(i).1 * (1. - voice(i).2)),
            right: pack(&mut |i| voice(i).1 * (1. + voice(i).2)),
        }
    }

    pub fn detune(&mut self, group: usize, ratios: F4) {
        self.ratios[group] = ratios;
    }

    // The wave receives the sample, the group, its phases and its steps.
    #[inline(always)]
    pub fn render(
        &mut self,
        pitch: &Chunk,
        left: &mut Chunk,
        right: &mut Chunk,
        wave: impl Fn(usize, usize, F4, F4) -> F4,
    ) {
        for i in 0..CHUNK {
            let base = F4::splat(pitch[i]);
            let (mut l, mut r) = (F4::splat(0.), F4::splat(0.));
            for k in 0..N {
                let dx = (base * self.ratios[k]).min(F4::splat(0.45));
                let y = wave(i, k, self.phases[k].step(dx), dx);
                l = l + y * self.left[k];
                r = r + y * self.right[k];
            }
            let out = l.sums(r);
            left[i] += out.first();
            right[i] += out.second();
        }
    }
}

// Four poles, flat at a resonance of one.
pub struct Steep(Lowpass, Lowpass);
impl Steep {
    pub fn new() -> Self {
        let still = Filter::new(1000., 1., 44100.);
        Self(Lowpass::new(still), Lowpass::new(still))
    }
    pub fn render(
        &mut self,
        cutoff: f32,
        resonance: f32,
        rate: f32,
        left: &mut Chunk,
        right: &mut Chunk,
    ) {
        self.0.tune(Filter::new(cutoff, 0.541, rate));
        self.1.tune(Filter::new(cutoff, 1.307 * resonance, rate));
        self.0.render(left, right);
        self.1.render(left, right);
    }
}

// The diode ladder of a small silver box. Its four stages load each other, the
// first with half of the capacitance. The feedback clips and spares the lows.
pub struct Diode {
    state: F4,
    lows: f32,
}
impl Diode {
    pub fn new() -> Self {
        Self {
            state: F4::splat(0.),
            lows: 0.,
        }
    }
    // The loop reaches self-oscillation at a feedback of 17.
    pub fn render(&mut self, cutoff: f32, feedback: f32, rate: f32, x: &mut Chunk) {
        let g = (PI * (cutoff / rate).min(0.42)).tan() / SQRT_2;
        let spare = 1. - (-2. * PI * 38. / rate).exp();
        // The implicit step is a tridiagonal system. Its inverse, a column for
        // each stage, holds for the whole chunk.
        let whole = 1. + 2. * g;
        let first = 2. * g / whole;
        let pivot = 1. / (whole - g * first);
        let second = g * pivot;
        let third = g / (whole - g * second);
        let fourth = 1. / (whole - g * third);
        let column = |b: [f32; 4]| {
            let one = b[0] / whole;
            let two = (b[1] + g * one) * pivot;
            let three = (b[2] + g * two) * third / g;
            let four = (b[3] + g * three) * fourth;
            let three = three + third * four;
            let two = two + second * three;
            F4::new([one + first * two, two, three, four])
        };
        let a = column([1., 0., 0., 0.]);
        let b = column([0., 1., 0., 0.]);
        let c = column([0., 0., 1., 0.]);
        let d = column([0., 0., 0., 1.]);
        let entry = a * F4::splat(2. * g);
        let direct = entry.fourth();
        let solve = 1. / (1. + direct * feedback);
        let mut s = self.state;
        for x in x {
            let still = (a * F4::splat(s.first()) + b * F4::splat(s.second()))
                + (c * F4::splat(s.third()) + d * F4::splat(s.fourth()));
            let input = *x + feedback * self.lows;
            let back = clip((still.fourth() + direct * input) * solve);
            self.lows += spare * (back - self.lows);
            let y = still + entry * F4::splat(input - feedback * back);
            s = y + y - s;
            *x = y.fourth();
        }
        self.state = s;
    }
}

// Flat beyond one and a half, without the division of a hyperbolic tangent.
#[inline(always)]
fn clip(x: f32) -> f32 {
    let x = x.clamp(-1.5, 1.5);
    x - x * x * x * (4. / 27.)
}
