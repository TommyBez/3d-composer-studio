use std::f32::consts::TAU;

pub type Stereo = (f32, f32);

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

#[inline]
pub fn step(p: &mut f32, dx: f32) -> f32 {
    *p += dx;
    if *p >= 1.0 {
        *p -= 1.0;
    }
    *p
}

// Band-limit the discontinuities of the saw and pulse oscillators.
#[inline]
fn blep(x: f32, width: f32) -> f32 {
    if x < width {
        let v = x / width - 1.0;
        -v * v
    } else if x > 1.0 - width {
        let v = (x - 1.0) / width + 1.0;
        v * v
    } else {
        0.0
    }
}

#[inline]
pub fn saw(phase: f32, dx: f32) -> f32 {
    2.0 * phase - 1.0 - blep(phase, dx)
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
#[derive(Clone, Copy, Default)]
pub struct Filter {
    a1: f32,
    a2: f32,
    a3: f32,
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
            a1,
            a2: g * a1,
            a3: g * g * a1,
            k,
            ..Default::default()
        }
    }
    // Retune the integrators without resetting their state.
    pub fn tune(&mut self, freq: f32, q: f32, rate: f32) {
        let next = Self::new(freq, q, rate);
        self.a1 = next.a1;
        self.a2 = next.a2;
        self.a3 = next.a3;
        self.k = next.k;
    }
    #[inline]
    pub fn tick(&mut self, x: f32) -> (f32, f32, f32) {
        let dc = x - self.s2;
        let band = self.a1 * self.s1 + self.a2 * dc;
        let low = self.s2 + self.a2 * self.s1 + self.a3 * dc;
        self.s1 = 2.0 * band - self.s1;
        self.s2 = 2.0 * low - self.s2;
        (low, band, x - self.k * band - low)
    }
}

#[derive(Clone, Copy, Default)]
struct Partial {
    real: f32,
    imag: f32,
    cos: f32,
    sin: f32,
    pan: f32,
    omega: f32,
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
        self.partials[self.count] = Partial {
            real: re * volume,
            imag: im * volume,
            cos: cos * r,
            sin: sin * r,
            omega: TAU * hz / self.rate,
            pan,
        };
        self.count += 1;
    }
    // A small extra rotation follows string tension after a pluck.
    // The correction acts on every partial, keeping their relative phases.
    #[inline]
    pub fn bend(&mut self, ratio: f32) {
        for p in &mut self.partials[..self.count] {
            let x = (p.omega * ratio).clamp(-0.4, 0.4);
            let sin = x * (1. - x * x / 6.);
            let cos = 1.0 - x * x * (0.5 - x * x / 24.);
            let r = p.real;
            p.real = cos * r - sin * p.imag;
            p.imag = sin * r + cos * p.imag;
        }
    }

    #[inline]
    pub fn tick(&mut self) -> Stereo {
        let (mut center, mut side) = (0.0, 0.0);
        for m in &mut self.partials[..self.count] {
            let a = m.real;
            m.real = a * m.cos - m.imag * m.sin;
            m.imag = m.imag * m.cos + a * m.sin;
            center += m.imag;
            side += m.imag * m.pan;
        }
        (center - side, center + side)
    }
}
