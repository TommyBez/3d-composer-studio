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

// Round to multiples of about 1e-15, so that a number that only fades stops at
// zero or at a trace. WASM has no flush-to-zero: it would become denormal, and
// every operation on it a hundred times slower.
#[inline(always)]
pub fn settle(x: F4) -> F4 {
    let large = F4::splat(1e-8);
    x + large - large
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
pub fn harmonic(a: (F4, F4), b: (F4, F4)) -> (F4, F4) {
    (a.0 * b.1 + a.1 * b.0, a.1 * b.1 - a.0 * b.0)
}

// Where a wave jumps or turns it holds every frequency, and those above half of
// the rate fold back out of tune. The samples around each edge are moved to
// where a steep low-pass would have left them: sixteen, on 32 positions of the
// edge between two samples. The first table is the correction of a jump of one,
// the second that of a slope growing by one per sample.
const TAPS: usize = 16;
const ROWS: usize = 32;
static CORRECTIONS: [[[f32; TAPS]; ROWS + 1]; 2] = corrections();

// The impulse response of the low-pass, `t` samples from its centre: a sinc
// under a Kaiser window. Both are power series, summed by the compiler.
const fn impulse(t: f64) -> f64 {
    const CUTOFF: f64 = 0.45;
    const BETA: f64 = 7.;
    let x = std::f64::consts::TAU * CUTOFF * t;
    let u = 2. * t / TAPS as f64;
    let (mut sinc, mut window) = (0., 0.);
    let (mut a, mut b, mut k) = (1., 1., 1.);
    while k < 48. {
        sinc += a;
        window += b;
        a *= -x * x / (2. * k * (2. * k + 1.));
        b *= BETA * BETA * (1. - u * u) / (4. * k * k);
        k += 1.;
    }
    sinc * window
}

const fn corrections() -> [[[f32; TAPS]; ROWS + 1]; 2] {
    const ALL: usize = TAPS * ROWS;
    let mut step = [0.; ALL + 1];
    let mut i = 0;
    while i < ALL {
        let t = (i as f64 + 0.5) / ROWS as f64 - TAPS as f64 / 2.;
        step[i + 1] = step[i] + impulse(t);
        i += 1;
    }
    let mut out = [[[0.; TAPS]; ROWS + 1]; 2];
    let (mut tap, mut area) = (0, 0.);
    while tap < TAPS {
        let edge = if tap < TAPS / 2 { 0. } else { 1. };
        let mut row = 0;
        while row <= ROWS {
            let at = tap * ROWS + row;
            let rest = step[at] / step[ALL] - edge;
            if row > 0 {
                area += 0.5 * (rest + step[at - 1] / step[ALL] - edge) / ROWS as f64;
            }
            out[0][row][tap] = rest as f32;
            out[1][row][tap] = area as f32;
            row += 1;
        }
        tap += 1;
    }
    out
}

// Add up the steps of a chunk. The phases of all the voices of a note follow
// from this one sum.
#[inline(always)]
pub fn travel(steps: &Chunk) -> Chunk {
    let mut sum = 0.;
    steps.map(|dx| {
        sum += dx;
        sum
    })
}

// The part of a cycle that is left of a phase.
#[inline(always)]
pub fn folded(phase: F4) -> F4 {
    phase - phase.floor()
}

// Call back at the first sample after each whole number that a growing line
// passes, with the fraction of a sample since then.
#[inline(always)]
pub fn crossings(before: f32, line: &Chunk, mut passed: impl FnMut(usize, f32)) {
    let last = line[CHUNK - 1];
    let mut turn = before.floor() + 1.;
    while turn <= last {
        // The line is almost straight: the guess is at most a sample off.
        let guess = (turn - before) / (last - before) * CHUNK as f32;
        let mut i = (guess as usize).min(CHUNK - 1);
        while i > 0 && line[i - 1] >= turn {
            i -= 1;
        }
        while line[i] < turn {
            i += 1;
        }
        let from = if i > 0 { line[i - 1] } else { before };
        passed(i, (line[i] - turn) / (line[i] - from));
        turn += 1.;
    }
}

// Two channels on which waves are drawn with clean edges. They come out half
// of the correction late, so that it can begin before the edge. A wave costs
// little more than a naive one: the edges are found from the phase, without
// looking at every sample.
pub struct Edges {
    bus: [[f32; CHUNK + TAPS]; 2],
}
impl Edges {
    pub fn new() -> Self {
        Self {
            bus: [[0.; CHUNK + TAPS]; 2],
        }
    }

    // Add a wave at the given levels, four samples at a time.
    #[inline(always)]
    pub fn draw(&mut self, levels: [f32; 2], wave: impl Fn(usize) -> F4) {
        let [left, right] = &mut self.bus;
        let left = &mut left[TAPS / 2..][..CHUNK];
        let right = &mut right[TAPS / 2..][..CHUNK];
        let [a, b] = levels.map(F4::splat);
        for (i, (l, r)) in left
            .chunks_exact_mut(4)
            .zip(right.chunks_exact_mut(4))
            .enumerate()
        {
            let y = wave(4 * i);
            (F4::load(l) + y * a).store(l);
            (F4::load(r) + y * b).store(r);
        }
    }

    // Correct a jump that the wave made `since` samples before the given one.
    pub fn jump(&mut self, at: usize, since: f32, heights: [f32; 2]) {
        self.correct(&CORRECTIONS[0], at, since, heights);
    }

    // The same for a change of its slope.
    pub fn turn(&mut self, at: usize, since: f32, slopes: [f32; 2]) {
        self.correct(&CORRECTIONS[1], at, since, slopes);
    }

    fn correct(&mut self, table: &[[f32; TAPS]; ROWS + 1], at: usize, since: f32, sizes: [f32; 2]) {
        let row = since * ROWS as f32;
        let whole = (row as usize).min(ROWS - 1);
        let part = F4::splat(row - whole as f32);
        let (from, to) = (&table[whole], &table[whole + 1]);
        let mut shape = [F4::splat(0.); TAPS / 4];
        for (k, y) in shape.iter_mut().enumerate() {
            let a = F4::load(&from[4 * k..]);
            *y = a + (F4::load(&to[4 * k..]) - a) * part;
        }
        for (bus, size) in self.bus.iter_mut().zip(sizes) {
            for (out, y) in bus[at..at + TAPS].chunks_exact_mut(4).zip(shape) {
                (F4::load(out) + y * F4::splat(size)).store(out);
            }
        }
    }

    // A rising saw along a phase that is not folded. `last` is where it was at
    // the end of the previous chunk, within its cycle.
    pub fn saw(&mut self, last: &mut f32, line: &Chunk, levels: [f32; 2]) {
        self.draw(levels, |i| {
            let p = folded(F4::load(&line[i..]));
            p + p - F4::splat(1.)
        });
        let before = resume(last, line);
        crossings(before, line, |i, since| {
            self.jump(i, since, levels.map(|x| -2. * x))
        });
    }

    // A pulse open for a part of the cycle that may move, around its own mean.
    // Its second edge needs a memory of its own.
    pub fn pulse(
        &mut self,
        last: [&mut f32; 2],
        line: &Chunk,
        width: &Chunk,
        volume: &Chunk,
        levels: [f32; 2],
    ) {
        let two = F4::splat(2.);
        let closing: Chunk = std::array::from_fn(|i| line[i] - width[i]);
        self.draw(levels, |i| {
            let open = F4::load(&line[i..]).floor() - F4::load(&closing[i..]).floor();
            two * (open - F4::load(&width[i..])) * F4::load(&volume[i..])
        });
        for ((last, line), height) in last.into_iter().zip([line, &closing]).zip([2., -2.]) {
            crossings(resume(last, line), line, |i, since| {
                self.jump(i, since, levels.map(|x| height * volume[i] * x))
            });
        }
    }

    // Deliver a chunk and keep the corrections that reach into the next one.
    pub fn flush(&mut self, left: &mut Chunk, right: &mut Chunk) {
        for (bus, out) in self.bus.iter_mut().zip([left, right]) {
            out.copy_from_slice(&bus[..CHUNK]);
            bus.copy_within(CHUNK.., 0);
            bus[TAPS..].fill(0.);
        }
    }
}

// Where a line was just before a chunk, given its fold at that moment: rounding
// may move the line, but it can neither hide an edge nor repeat it.
#[inline(always)]
pub fn resume(last: &mut f32, line: &Chunk) -> f32 {
    let turn = line[0].floor();
    let before = turn + *last - if line[0] - turn < *last { 1. } else { 0. };
    *last = line[CHUNK - 1] - line[CHUNK - 1].floor();
    before
}

// The step of a saw spread over the seven samples around it, as powers of the
// distance from the middle of its reach. The treble falls as it does when a step
// is spread over two samples, 1.5 dB at 10 kHz, but what folds back is 36 dB
// lower for a square of 540 Hz.
const SPREAD: [f32; 7] = [
    -0.004685902,
    -0.04291948,
    0.04306715,
    0.03601024,
    -0.01077456,
    -0.008431571,
    0.002645409,
];

// Four saws, or four samples of one, up to a seventh of the rate.
#[inline(always)]
pub fn saws(phase: F4, dx: F4) -> F4 {
    let (one, reach) = (F4::splat(1.), F4::splat(3.5));
    let slope = dx.recip();
    // The way left to the end of the reach: above zero after a step, below it
    // before the next one.
    let way = ((one - phase) * slope).min(reach) - (phase * slope).min(reach);
    let size = way.abs();
    let at = size - F4::splat(1.75);
    let two = at * at;
    let [a, b, c, d, e, f, g] = SPREAD.map(F4::splat);
    let spread = a + b * at + two * (c + d * at + two * (e + f * at + two * g));
    phase + phase - one + way * size * spread
}

#[inline]
pub fn saturate(x: f32) -> f32 {
    let x = x.clamp(-3.0, 3.0);
    let z = x * x;
    x * (27.0 + z) / (27.0 + 9.0 * z)
}

#[inline(always)]
pub fn saturates(x: F4) -> F4 {
    let x = x.min(F4::splat(3.)).max(F4::splat(-3.));
    let (z, k) = (x * x, F4::splat(27.));
    x * (k + z) * (k + F4::splat(9.) * z).recip()
}

// The mean of the curve above on the straight way from one sample to the next.
// It smooths the edges of a wave that is squared, which would fold back even at
// a multiple of the rate, for a delay of half a sample. Written on the
// difference of two logarithms, it never divides by a small number.
#[inline(always)]
pub fn saturates_between(from: F4, to: F4) -> F4 {
    let (one, knee) = (F4::splat(1.), F4::splat(3.));
    let inner = |x: F4| x.min(knee).max(F4::splat(-3.));
    let (a, b) = (inner(from), inner(to));
    let scale = (a * a + b * b + F4::splat(6.)).recip();
    let q = (b - a) * (b + a) * scale;
    let z = q * q;
    // The inverse hyperbolic tangent of q, over q.
    let tail = F4::splat(0.0886244) + z * F4::splat(0.25957902);
    let bend = one + z * (F4::splat(0.33304634) + z * (F4::splat(0.20717839) + z * tail));
    let mean = (a + b) * (F4::splat(1. / 18.) + F4::splat(8. / 3.) * bend * scale);
    // Beyond the knees the curve is flat.
    let (before, after, way) = (from - a, to - b, to - from);
    let flat = after.abs() - before.abs() - mean * (after - before);
    mean + flat * way * (way * way + F4::splat(1e-20)).recip()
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
        let g = (0.5 * TAU * (freq / rate).clamp(0.00002, 0.458)).tan();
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
    // The capacitor behind a circuit that clips the two sides of a wave
    // unevenly: its high output has no offset, nor beats too slow to be heard.
    pub fn capacitor(rate: f32) -> Self {
        Self::new(12., 0.7, rate)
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
    pub fn render_bent(&mut self, bend: &Chunk, left: &mut Chunk, right: &mut Chunk) {
        self.forget();
        let partials = &mut self.partials[..self.count];
        let highest = partials.iter().fold(0., |top: f32, p| top.max(p.omega));
        let widest = bend.iter().fold(0., |top: f32, x| top.max(x.abs()));
        left.fill(0.);
        right.fill(0.);
        // Partials with the same position share a pass: a string has only one.
        for block in partials.chunk_by_mut(|a, b| a.pan == b.pan) {
            let pan = block[0].pan;
            // Below this angle the last term of the cosine is lost in rounding.
            let wave = if highest * widest < 0.01 {
                bent::<false>(block, bend)
            } else {
                bent::<true>(block, bend)
            };
            for ((l, r), x) in left.iter_mut().zip(right.iter_mut()).zip(wave) {
                *l += x * (1. - pan);
                *r += x * (1. + pan);
            }
        }
    }

    // Drop the partials that can no longer be heard.
    fn forget(&mut self) {
        let mut i = 0;
        while i < self.count {
            if self.partials[i].chunks == 0 {
                self.partials.copy_within(i + 1..self.count, i);
                self.count -= 1;
            } else {
                i += 1;
            }
        }
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        self.forget();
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

fn bent<const WIDE: bool>(partials: &mut [Partial], bend: &Chunk) -> Chunk {
    let mut bus = [F4::splat(0.); CHUNK];
    // Four groups per pass hide the latency of the chained rotations.
    for block in partials.chunks_mut(16) {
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
    let mut out = [0.; CHUNK];
    for (out, x) in out.chunks_exact_mut(4).zip(bus.chunks_exact(4)) {
        let [a, b, c, d] = F4::transpose([x[0], x[1], x[2], x[3]]);
        (a + b + c + d).store(out);
    }
    out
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mean_of_the_curve_is_its_integral() {
        let ends = [
            -40., -3.2, -2.9, -1., -0.02, 0., 1e-4, 0.4, 0.401, 2.5, 3.1, 90.,
        ];
        for from in ends {
            for to in ends {
                let steps = 20000;
                let at = |i: usize| from + (to - from) * (i as f64 + 0.5) / steps as f64;
                let curve = |x: f64| x.clamp(-3., 3.) * (27. + x * x) / (27. + 9. * x * x);
                let sum: f64 = (0..steps).map(|i| curve(at(i).clamp(-3., 3.))).sum();
                let mean = saturates_between(F4::splat(from as f32), F4::splat(to as f32));
                let error = mean.first() - (sum / steps as f64) as f32;
                assert!(error.abs() < 1e-5, "{from} {to} {error}");
            }
        }
    }

    #[test]
    fn the_squares_of_a_drum_machine_do_not_fold_back() {
        // Whole cycles in the window, 549 Hz at 44.1 kHz: what folds back falls
        // between the partials. Up to 18 kHz.
        const WINDOW: usize = 4096;
        const CYCLES: usize = 51;
        let speed = F4::splat(CYCLES as f32 / WINDOW as f32);
        let saw = |i: usize| {
            let phase = (i * CYCLES % WINDOW) as f32 / WINDOW as f32;
            let half = (phase + 0.5).fract();
            (saws(F4::splat(half), speed) - saws(F4::splat(phase), speed)).first()
        };
        let power = |bin: usize| {
            let (mut re, mut im) = (0., 0.);
            for i in 0..WINDOW {
                let turn = std::f64::consts::TAU * (i * bin % WINDOW) as f64 / WINDOW as f64;
                re += saw(i) as f64 * turn.cos();
                im += saw(i) as f64 * turn.sin();
            }
            re * re + im * im
        };
        let strays: f64 = (1..1672).filter(|bin| bin % CYCLES > 0).map(power).sum();
        let level = 10. * (strays / power(CYCLES)).log10();
        assert!(level < -75., "{level}");
    }

    #[test]
    fn partials_keep_their_places_while_they_bend() {
        let play = |bent: bool| {
            let mut modes = Modes::new(48000., 0.);
            modes.add(200., 0.5, 0.3, -0.4, 0.);
            modes.add(340., 0.5, 0.3, 0.6, 0.);
            let (mut left, mut right) = ([0.; CHUNK], [0.; CHUNK]);
            for _ in 0..20 {
                if bent {
                    modes.render_bent(&[0.; CHUNK], &mut left, &mut right);
                } else {
                    modes.render(&mut left, &mut right);
                }
            }
            [left, right].concat()
        };
        for (bent, straight) in play(true).iter().zip(play(false)) {
            assert!((bent - straight).abs() < 1e-5, "{bent} {straight}");
        }
    }

    #[test]
    fn what_fades_never_becomes_denormal() {
        for pole in [0.5, 0.99, 0.9999] {
            let mut x = F4::splat(0.7);
            for _ in 0..1_000_000 {
                x = settle(x * F4::splat(pole));
                assert!(x.first() == 0. || x.first().is_normal());
            }
            assert!(x.first() < 1e-11, "{pole} {}", x.first());
        }
        // What can be heard is not touched.
        assert_eq!(settle(F4::splat(0.3)).first(), 0.3);
    }
}
