use crate::simd::F4;
use std::f32::consts::TAU;

pub type Stereo = (f32, f32);

// Voices always render whole chunks counted from their own first sample, so
// the output does not depend on how the host splits a quantum around events.
pub const CHUNK: usize = 32;
pub type Chunk = [f32; CHUNK];

#[inline]
pub fn cents(value: f32) -> f32 {
    (value / 1200.0).exp2()
}

#[inline]
pub fn pole(seconds: f32, rate: f32) -> f32 {
    (-1.0 / (seconds * rate)).exp()
}

// Phase is measured in cycles. One fold brings the argument of the sine
// polynomial into [-pi/2, pi/2]. No trigonometry in oscillator inner loops.
#[inline]
pub fn sine(phase: f32) -> f32 {
    let x = TAU * (0.25 - (phase - (phase + 0.25).floor() - 0.25).abs());
    let xx = x * x;
    x * (1.0 + xx * (-0.16666657 + xx * (0.00833296 + xx * (-0.00019809 + 0.000002606 * xx))))
}

#[inline(always)]
pub fn sines(phase: F4) -> F4 {
    let quarter = F4::splat(0.25);
    let fold = (phase - (phase + quarter).floor() - quarter).abs();
    let x = F4::splat(TAU) * (quarter - fold);
    let xx = x * x;
    let tail = F4::splat(-0.00019809) + F4::splat(0.000002606) * xx;
    let tail = F4::splat(-0.16666657) + xx * (F4::splat(0.00833296) + xx * tail);
    x * (F4::splat(1.) + xx * tail)
}

#[inline]
pub fn step(p: &mut f32, dx: f32) -> f32 {
    *p += dx;
    if *p >= 1.0 {
        *p -= 1.0;
    }
    *p
}

// Replace the speeds of a slow oscillator with its phases. A chunk is a tiny
// part of its cycle, so most of them need no check for the end of the cycle.
#[inline(always)]
pub fn sweep(p: &mut f32, speeds: &mut Chunk) {
    if *p < 0.9 && speeds.iter().all(|dx| *dx < 0.003) {
        for x in speeds {
            *p += *x;
            *x = *p;
        }
    } else {
        for x in speeds {
            *x = step(p, *x);
        }
    }
}

// Sine and cosine of an harmonic from those of two lower ones.
#[inline(always)]
pub fn harmonic(a: (f32, f32), b: (f32, f32)) -> (f32, f32) {
    (a.0 * b.1 + a.1 * b.0, a.1 * b.1 - a.0 * b.0)
}

// Band-limit the discontinuities of the saw and pulse oscillators. Both sides
// are evaluated without a branch: at most one of them is nonzero because the
// width never reaches half a cycle.
#[inline]
pub fn saw(phase: f32, dx: f32) -> f32 {
    let slope = 1.0 / dx;
    let after = phase * slope - 1.0;
    let before = (phase - 1.0) * slope + 1.0;
    let after = if after < 0.0 { after } else { 0.0 };
    let before = if before > 0.0 { before } else { 0.0 };
    2.0 * phase - 1.0 + after * after - before * before
}

// Four saws, or four samples of one.
#[inline(always)]
pub fn saws(phase: F4, dx: F4) -> F4 {
    let one = F4::splat(1.);
    let slope = dx.recip();
    let after = (phase * slope - one).min(F4::splat(0.));
    let before = ((phase - one) * slope + one).max(F4::splat(0.));
    phase + phase - one + after * after - before * before
}

#[inline]
pub fn pulse(phase: f32, dx: f32, width: f32) -> f32 {
    let second = if phase >= width {
        phase - width
    } else {
        phase + 1.0 - width
    };
    saw(second, dx) - saw(phase, dx)
}

#[inline]
pub fn saturate(x: f32) -> f32 {
    let x = x.clamp(-3.0, 3.0);
    let z = x * x;
    x * (27.0 + z) / (27.0 + 9.0 * z)
}

#[derive(Clone, Copy)]
pub struct Noise(pub u32);
impl Noise {
    #[inline]
    pub fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        (self.0 as i32 as f32) * (1.0 / 2147483648.0)
    }
}

// Topology-preserving state variable filter. Coefficients are set outside
// the audio loop; high, band and low outputs share the same integrators.
// The update is written on the integrators themselves, because their feedback
// path is what limits the speed of the loop.
#[derive(Clone, Copy)]
pub struct Filter {
    keep: f32,
    cross: f32,
    drive: f32,
    k: f32,
    s1: f32,
    s2: f32,
}
impl Filter {
    pub fn new(freq: f32, q: f32, rate: f32) -> Self {
        let g = (0.5 * TAU * (freq / rate).clamp(0.0001, 0.458)).tan();
        let k = 1.0 / q;
        let a1 = 1.0 / (1.0 + g * (g + k));
        Self {
            keep: 2. * a1 - 1.,
            cross: 2. * (g * a1),
            drive: 2. * (g * g * a1),
            k,
            s1: 0.,
            s2: 0.,
        }
    }
    #[inline]
    pub fn tick(&mut self, x: f32) -> (f32, f32, f32) {
        let dc = x - self.s2;
        let s1 = self.keep * self.s1 + self.cross * dc;
        let s2 = self.s2 + (self.cross * self.s1 + self.drive * dc);
        let band = 0.5 * (self.s1 + s1);
        let low = 0.5 * (self.s2 + s2);
        (self.s1, self.s2) = (s1, s2);
        (low, band, x - self.k * band - low)
    }
}

// Four independent filters advancing together.
pub struct Bank {
    keep: F4,
    cross: F4,
    drive: F4,
    k: F4,
    s1: F4,
    s2: F4,
}
impl Bank {
    pub fn new(filters: [Filter; 4]) -> Self {
        let lanes = |get: fn(&Filter) -> f32| F4::new(filters.each_ref().map(get));
        Self {
            keep: lanes(|f| f.keep),
            cross: lanes(|f| f.cross),
            drive: lanes(|f| f.drive),
            k: lanes(|f| f.k),
            s1: F4::splat(0.),
            s2: F4::splat(0.),
        }
    }
    // Change the coefficients without resetting the state.
    pub fn tune(&mut self, filters: [Filter; 4]) {
        let (s1, s2) = (self.s1, self.s2);
        *self = Self {
            s1,
            s2,
            ..Self::new(filters)
        };
    }
    #[inline(always)]
    pub fn tick(&mut self, x: F4) -> (F4, F4, F4) {
        let half = F4::splat(0.5);
        let dc = x - self.s2;
        let s1 = self.keep * self.s1 + self.cross * dc;
        let s2 = self.s2 + (self.cross * self.s1 + self.drive * dc);
        let band = half * (self.s1 + s1);
        let low = half * (self.s2 + s2);
        (self.s1, self.s2) = (s1, s2);
        (low, band, x - self.k * band - low)
    }
}

// The low output of two equal filters, left and right in the first two lanes.
// Both integrators move by two samples at once. Their feedback, not the number
// of operations, limits the speed of a loop over single samples.
pub struct Lowpass {
    design: Filter,
    s1: F4,
    s2: F4,
}
impl Lowpass {
    pub fn new(design: Filter) -> Self {
        Self {
            design,
            s1: F4::splat(0.),
            s2: F4::splat(0.),
        }
    }
    // Change the coefficients without resetting the state.
    pub fn tune(&mut self, design: Filter) {
        self.design = design;
    }
    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        let Filter {
            keep, cross, drive, ..
        } = self.design;
        let (k, c, d) = (keep as f64, cross as f64, drive as f64);
        let wide = |x: f64| F4::splat(x as f32);
        // The square of [s1' = k s1 - c s2 + c x, s2' = s2 + c s1 - d s2 + d x].
        // Only the small change of s2 is rounded, as in the single step.
        let across = wide(c * (k + 1. - d));
        let same = wide(k * k - c * c);
        let back = wide(d + d - d * d + c * c);
        let (first, second) = (wide(c * (k - d)), wide(c * c + d - d * d));
        let (cross, drive) = (wide(c), wide(d));
        let half = F4::splat(0.5);
        let (mut s1, mut s2) = (self.s1, self.s2);
        for (l, r) in left.chunks_exact_mut(2).zip(right.chunks_exact_mut(2)) {
            let x = F4::new([l[0], r[0], 0., 0.]);
            let y = F4::new([l[1], r[1], 0., 0.]);
            let middle = s2 + (cross * s1 + drive * (x - s2));
            let end = (s2 + (second * x + drive * y)) + (across * s1 - back * s2);
            s1 = (same * s1 - across * s2) + (first * x + cross * y);
            let (a, b) = (half * (s2 + middle), half * (middle + end));
            s2 = end;
            (l[0], r[0]) = (a.first(), a.second());
            (l[1], r[1]) = (b.first(), b.second());
        }
        (self.s1, self.s2) = (s1, s2);
    }
}

// An exponential decay over the next chunk, relative to the current value.
// Tabulating the powers avoids one dependent product per sample.
pub fn powers(pole: f32) -> Chunk {
    let mut power = 1.;
    [0.; CHUNK].map(|_| {
        power *= pole as f64;
        power as f32
    })
}

// Below this level (-140 dBFS) a partial cannot reach the output.
pub const INAUDIBLE: f32 = 1e-7;
const LANES: usize = CHUNK / 4;

#[derive(Clone, Copy, Default)]
struct Partial {
    // The phasor before the current chunk and its rotation over one chunk.
    state: (f64, f64),
    turn: (f64, f64),
    // Damped rotations by one to eight samples.
    sin: [f32; 8],
    cos: [f32; 8],
    // y[n] = near * y[n - 4] - far * y[n - 8]
    near: f32,
    far: f32,
    pan: f32,
    omega: f32,
    chunks: u32,
}

// Complex poles rotate and decay independently. All storage is reserved at
// initialization. A voice never allocates memory on a note or an audio block.
pub struct Modes {
    partials: [Partial; 40],
    count: usize,
    rate: f32,
    elapsed: f32,
}
impl Modes {
    pub fn new(rate: f32, elapsed: f32) -> Self {
        Self {
            partials: [Partial::default(); 40],
            count: 0,
            rate,
            elapsed,
        }
    }
    pub fn add(&mut self, hz: f32, level: f32, decay: f32, pan: f32, phase: f32) {
        if hz > self.rate * 0.45 || self.count == self.partials.len() || level.abs() < 0.00005 {
            return;
        }
        let (sin, cos) = (TAU * hz / self.rate).sin_cos();
        let (im, re) = (TAU * (phase + hz * self.elapsed)).sin_cos();
        let r = pole(decay, self.rate);
        let volume = level * (-self.elapsed / decay).exp();
        let one = ((cos * r) as f64, (sin * r) as f64);
        let mut power = one;
        let mut p = Partial {
            state: ((re * volume) as f64, (im * volume) as f64),
            omega: TAU * hz / self.rate,
            pan,
            chunks: ((volume.abs() / INAUDIBLE).ln() * decay * self.rate / CHUNK as f32).ceil()
                as u32,
            ..Default::default()
        };
        for i in 0..8 {
            p.cos[i] = power.0 as f32;
            p.sin[i] = power.1 as f32;
            if i == 3 {
                p.near = 2. * power.0 as f32;
                p.far = (power.0 * power.0 + power.1 * power.1) as f32;
            }
            if i < 7 {
                power = rotate(power, one);
            }
        }
        let half = rotate(power, power);
        p.turn = rotate(half, half);
        self.partials[self.count] = p;
        self.count += 1;
    }
    // Partials with the same position share one pass over the stereo bus.
    pub fn arrange(&mut self) {
        self.partials[..self.count].sort_unstable_by(|a, b| a.pan.total_cmp(&b.pan));
    }

    // A small extra rotation follows string tension after a pluck.
    // The correction acts on every partial, keeping their relative phases.
    // Fretted and plucked strings radiate all partials from one position.
    pub fn render_bent(&mut self, bend: &Chunk, left: &mut Chunk, right: &mut Chunk) {
        let partials = &self.partials[..self.count];
        let highest = partials.iter().fold(0., |top: f32, p| top.max(p.omega));
        let widest = bend.iter().fold(0., |top: f32, x| top.max(x.abs()));
        // Below this angle the last term of the cosine is lost in rounding.
        if highest * widest < 0.01 {
            self.rotate::<false>(bend, left)
        } else {
            self.rotate::<true>(bend, left)
        }
        let pan = self.partials[0].pan;
        for (l, r) in left.iter_mut().zip(right) {
            (*l, *r) = (*l * (1. - pan), *l * (1. + pan));
        }
    }

    fn rotate<const WIDE: bool>(&mut self, bend: &Chunk, out: &mut Chunk) {
        let mut bus = [F4::splat(0.); CHUNK];
        // Four groups per pass hide the latency of the chained rotations.
        for block in self.partials[..self.count].chunks_mut(16) {
            let mut lanes = [Partial::default(); 16];
            lanes[..block.len()].copy_from_slice(block);
            let get = |f: fn(&Partial) -> f32| {
                let x = lanes.each_ref().map(f);
                [0, 4, 8, 12].map(|i| F4::load(&x[i..]))
            };
            let (mut re, mut im) = (get(|p| p.state.0 as f32), get(|p| p.state.1 as f32));
            let (cos, sin) = (get(|p| p.cos[0]), get(|p| p.sin[0]));
            let omega = get(|p| p.omega);
            let (one, half) = (F4::splat(1.), F4::splat(0.5));
            for (&ratio, bus) in bend.iter().zip(&mut bus) {
                for k in 0..4 {
                    let mut x = omega[k] * F4::splat(ratio);
                    if WIDE {
                        x = x.max(F4::splat(-0.4)).min(F4::splat(0.4));
                    }
                    let xx = x * x;
                    let s = x * (one - xx * F4::splat(1. / 6.));
                    let c = one
                        - xx * if WIDE {
                            half - xx * F4::splat(1. / 24.)
                        } else {
                            half
                        };
                    let (a, b) = (c * re[k] - s * im[k], s * re[k] + c * im[k]);
                    re[k] = a * cos[k] - b * sin[k];
                    im[k] = b * cos[k] + a * sin[k];
                    *bus = *bus + im[k];
                }
            }
            let (mut x, mut y) = ([0.; 16], [0.; 16]);
            for k in 0..4 {
                re[k].store(&mut x[4 * k..]);
                im[k].store(&mut y[4 * k..]);
            }
            for (i, p) in block.iter_mut().enumerate() {
                p.state = (x[i] as f64, y[i] as f64);
                p.chunks = p.chunks.saturating_sub(1);
            }
        }
        for (out, x) in out.chunks_exact_mut(4).zip(bus.chunks_exact(4)) {
            let [a, b, c, d] = F4::transpose([x[0], x[1], x[2], x[3]]);
            (a + b + c + d).store(out);
        }
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        let mut i = 0;
        while i < self.count {
            if self.partials[i].chunks == 0 {
                self.partials.copy_within(i + 1..self.count, i);
                self.count -= 1;
            } else {
                i += 1;
            }
        }
        let mut bus = [(F4::splat(0.), F4::splat(0.)); LANES];
        let mut fours = self.partials[..self.count].chunks_exact_mut(4);
        for four in &mut fours {
            let four: &mut [Partial; 4] = four.try_into().unwrap();
            // Partials are sorted, so equal ends are four equal positions.
            if four[0].pan == four[3].pan {
                ring::<4, false>(four, &mut bus);
            } else {
                ring::<4, true>(four, &mut bus);
            }
        }
        for one in fours.into_remainder().chunks_exact_mut(1) {
            ring::<1, false>(one.try_into().unwrap(), &mut bus);
        }
        for (i, (center, side)) in bus.into_iter().enumerate() {
            (center - side).store(&mut left[4 * i..]);
            (center + side).store(&mut right[4 * i..]);
        }
    }
}

// Four samples at a time: the first two registers come from the phasor, the
// others from a recurrence too short to accumulate rounding errors.
#[inline(always)]
fn ring<const N: usize, const MIXED: bool>(
    partials: &mut [Partial; N],
    bus: &mut [(F4, F4); LANES],
) {
    let mut a = [F4::splat(0.); N];
    let mut b = a;
    for (i, p) in partials.iter_mut().enumerate() {
        let (re, im) = (F4::splat(p.state.0 as f32), F4::splat(p.state.1 as f32));
        a[i] = re * F4::load(&p.sin) + im * F4::load(&p.cos);
        b[i] = re * F4::load(&p.sin[4..]) + im * F4::load(&p.cos[4..]);
        p.state = rotate(p.state, p.turn);
        p.chunks -= 1;
    }
    let near = partials.each_ref().map(|p| F4::splat(p.near));
    let far = partials.each_ref().map(|p| F4::splat(p.far));
    let pan = partials.each_ref().map(|p| F4::splat(p.pan));
    let add = |(center, side): &mut (F4, F4), x: &[F4; N]| {
        let mut sum = x[0];
        let mut lean = pan[0] * x[0];
        for i in 1..N {
            sum = sum + x[i];
            lean = lean + pan[i] * x[i];
        }
        *center = *center + sum;
        *side = *side + if MIXED { lean } else { pan[0] * sum };
    };
    for pair in bus.chunks_exact_mut(2) {
        add(&mut pair[0], &a);
        add(&mut pair[1], &b);
        for i in 0..N {
            a[i] = near[i] * b[i] - far[i] * a[i];
            b[i] = near[i] * a[i] - far[i] * b[i];
        }
    }
}

#[inline(always)]
fn rotate(a: (f64, f64), b: (f64, f64)) -> (f64, f64) {
    (a.0 * b.0 - a.1 * b.1, a.0 * b.1 + a.1 * b.0)
}
