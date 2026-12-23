//! Plucked and struck strings, bars, reeds, tines and bells. Every partial is
//! a damped phasor of its own, so that the place of the pluck, the material of
//! the string and the resonances of the body can shape it one by one.
use crate::math::{cents, pole, saturate, sine, sines, Chunk, Filter, Noise, CHUNK};
use crate::simd::F4;
use crate::{Driver, Gesture, Note, Sound};
use std::f32::consts::TAU;

const PARTIALS: usize = 128;
const QUADS: usize = PARTIALS / 4;
// Relative to a note of unit loudness, about 110 dB below a loud one.
const QUIET: f32 = 1e-5;

#[derive(Clone, Copy)]
struct Partial {
    hz: f32,
    level: f32,
    decay: f32,
    pan: f32,
    phase: f32,
    // Belongs to the second string of a course, reached a little later.
    late: bool,
}
impl Partial {
    fn life(&self) -> f32 {
        (self.level.abs() / QUIET).max(1.).ln() * self.decay
    }
}

// The partials of a note while it is being composed, before the first sample.
struct Spectrum {
    list: [Partial; PARTIALS],
    count: usize,
    top: f32,
    late: bool,
}
impl Spectrum {
    fn add(&mut self, hz: f32, level: f32, decay: f32, pan: f32, phase: f32) {
        if hz < self.top && self.count < PARTIALS && level != 0. {
            self.list[self.count] = Partial {
                hz,
                level,
                decay,
                pan,
                phase,
                late: self.late,
            };
            self.count += 1;
        }
    }
    // A partial that takes its energy from the others and swells after them.
    fn bloom(&mut self, hz: f32, level: f32, decay: f32, rise: f32, pan: f32, phase: f32) {
        self.add(hz, level, decay, pan, phase);
        self.add(hz, -level, decay * rise / (decay + rise), pan, phase);
    }
    // Level heard in the first third of a second, with the K weighting. Every
    // instrument is balanced on it, whatever its register and brightness.
    fn loudness(&self) -> f32 {
        let power: f32 = self.list[..self.count]
            .iter()
            .map(|p| {
                let shelf = 1. + 1.5 / (1. + (1500. / p.hz).powi(4));
                let ear = shelf / (1. + (38. / p.hz).powi(4));
                let held = p.decay / 0.7 * (1. - (-0.7 / p.decay).exp());
                0.5 * p.level * p.level * ear * held
            })
            .sum();
        power.sqrt().max(1e-6)
    }
}

// Four partials advancing together.
#[derive(Clone, Copy)]
struct Quad {
    re: F4,
    im: F4,
    cos: F4,
    sin: F4,
    omega: F4,
    pan: F4,
    chunks: u32,
}

// A denser bank than `Modes`: a quarter of its size for each partial, and a
// bend costs one rotation of the poles per chunk instead of one per sample.
struct Ring {
    quads: [Quad; QUADS],
    live: usize,
    count: usize,
    wait: u32,
}
impl Ring {
    fn new(spectrum: &mut Spectrum, scale: f32, delay: f32, n: &Note) -> Self {
        let zero = F4::splat(0.);
        let partials = &mut spectrum.list[..spectrum.count];
        for p in partials.iter_mut() {
            p.level *= scale;
        }
        // Partials ending together share a quad, which then leaves the loop.
        partials.sort_unstable_by(|a, b| a.late.cmp(&b.late).then(b.life().total_cmp(&a.life())));
        let mut ring = Self {
            quads: [Quad {
                re: zero,
                im: zero,
                cos: zero,
                sin: zero,
                omega: zero,
                pan: zero,
                chunks: 0,
            }; QUADS],
            live: 0,
            count: 0,
            wait: 0,
        };
        // The second string starts on a chunk, wherever the note is resumed.
        let start = (delay * n.rate / CHUNK as f32).ceil() * CHUNK as f32 / n.rate;
        let split = partials.partition_point(|p| !p.late);
        let (first, second) = partials.split_at(split);
        ring.load(first, n.elapsed, n.rate);
        ring.live = ring.count;
        ring.load(second, n.elapsed.max(start) - delay, n.rate);
        ring.wait = ((start - n.elapsed).max(0.) * n.rate / CHUNK as f32).round() as u32;
        ring
    }

    fn load(&mut self, partials: &[Partial], elapsed: f32, rate: f32) {
        for four in partials.chunks(4) {
            if self.count == QUADS {
                return;
            }
            let lanes = |get: &dyn Fn(&Partial) -> f32| {
                let mut x = [0.; 4];
                for (x, p) in x.iter_mut().zip(four) {
                    *x = get(p);
                }
                F4::new(x)
            };
            let turn = |p: &Partial| {
                (TAU * (p.phase as f64 + p.hz as f64 * elapsed as f64).fract() as f32).sin_cos()
            };
            let level = |p: &Partial| p.level * (-elapsed / p.decay).exp();
            let angle = |p: &Partial| (TAU * p.hz / rate).sin_cos();
            let life = four.iter().fold(0., |top: f32, p| top.max(p.life()));
            let chunks = ((life - elapsed) * rate / CHUNK as f32).max(0.).ceil() as u32;
            if chunks == 0 {
                continue;
            }
            self.quads[self.count] = Quad {
                re: lanes(&|p| turn(p).1 * level(p)),
                im: lanes(&|p| turn(p).0 * level(p)),
                cos: lanes(&|p| angle(p).1 * pole(p.decay, rate)),
                sin: lanes(&|p| angle(p).0 * pole(p.decay, rate)),
                omega: lanes(&|p| TAU * p.hz / rate),
                pan: lanes(&|p| p.pan),
                chunks,
            };
            self.count += 1;
        }
    }

    // `shift` is the relative deviation of the pitch over the whole chunk.
    fn render(&mut self, shift: f32, left: &mut Chunk, right: &mut Chunk) {
        if self.live < self.count {
            if self.wait == 0 {
                self.live = self.count;
            } else {
                self.wait -= 1;
            }
        }
        let mut bus = [(F4::splat(0.), F4::splat(0.)); CHUNK];
        let mut fours = self.quads[..self.live].chunks_exact_mut(4);
        for four in &mut fours {
            spin::<4>(four.try_into().unwrap(), shift, &mut bus);
        }
        for one in fours.into_remainder().chunks_exact_mut(1) {
            spin::<1>(one.try_into().unwrap(), shift, &mut bus);
        }
        for ((l, r), (mono, side)) in left.iter_mut().zip(right).zip(bus) {
            let sum = mono.sums(side);
            *l = sum.first() - sum.second();
            *r = sum.first() + sum.second();
        }
        let mut i = 0;
        while i < self.live {
            if self.quads[i].chunks == 0 {
                self.quads.copy_within(i + 1..self.count, i);
                self.live -= 1;
                self.count -= 1;
            } else {
                i += 1;
            }
        }
    }
}

#[inline(always)]
fn spin<const N: usize>(quads: &mut [Quad; N], shift: f32, bus: &mut [(F4, F4); CHUNK]) {
    let mut re = quads.each_ref().map(|q| q.re);
    let mut im = quads.each_ref().map(|q| q.im);
    let pan = quads.each_ref().map(|q| q.pan);
    let turn = quads.each_ref().map(|q| {
        if shift == 0. {
            return (q.cos, q.sin);
        }
        let one = F4::splat(1.);
        let limit = F4::splat(0.7);
        let x = (q.omega * F4::splat(shift)).min(limit).max(F4::splat(-0.7));
        let xx = x * x;
        let s = x * (one - xx * (F4::splat(1. / 6.) - xx * F4::splat(1. / 120.)));
        let c =
            one - xx * (F4::splat(0.5) - xx * (F4::splat(1. / 24.) - xx * F4::splat(1. / 720.)));
        (q.cos * c - q.sin * s, q.sin * c + q.cos * s)
    });
    for (mono, side) in bus {
        for k in 0..N {
            let (c, s) = turn[k];
            let x = c * re[k] - s * im[k];
            im[k] = s * re[k] + c * im[k];
            re[k] = x;
            *mono = *mono + im[k];
            *side = *side + pan[k] * im[k];
        }
    }
    for (k, q) in quads.iter_mut().enumerate() {
        (q.re, q.im) = (re[k], im[k]);
        q.chunks -= 1;
    }
}

// The brief noise of a finger, a plectrum, a hammer or a damper.
struct Burst {
    filter: Filter,
    level: f32,
    keep: f32,
}
impl Burst {
    fn new(b: Touch, elapsed: f32, rate: f32) -> Self {
        Self {
            filter: Filter::new(b.hz.min(0.42 * rate), b.q, rate),
            level: b.level * (-elapsed / b.seconds).exp(),
            keep: pole(b.seconds, rate),
        }
    }
    fn render(&mut self, noise: &mut Noise, left: &mut Chunk, right: &mut Chunk) {
        for (l, r) in left.iter_mut().zip(right) {
            let x = self.filter.tick(noise.next() * self.level).1;
            *l += x;
            *r += x;
            self.level *= self.keep;
        }
    }
}

#[derive(Clone, Copy)]
struct Touch {
    hz: f32,
    q: f32,
    level: f32,
    seconds: f32,
}
const fn touch(hz: f32, q: f32, level: f32, seconds: f32) -> Touch {
    Touch {
        hz,
        q,
        level,
        seconds,
    }
}

// Three pairs of sine operators, as in the first digital pianos: a tine at a
// high harmonic and two detuned bodies whose brightness follows the key.
struct Operators {
    phase: [F4; 2],
    speed: [F4; 2],
    index: F4,
    index_keep: F4,
    level: F4,
    level_keep: F4,
    pan: F4,
}
impl Operators {
    fn new(n: &Note, bite: f32) -> Self {
        // The highest keys need a lower tine to stay below the audible limit.
        let tine = (17600. / n.hz - 1.).floor().clamp(3., 14.);
        let register = (n.hz / 261.6).powf(-0.35);
        let detune = 0.6 + 4.2 * n.motion;
        let ratio = [1., cents(detune), cents(-detune), 0.];
        let modulator = [tine, 1., cents(-1.4 * detune), 0.];
        let decay = [1.5, 1.9, 1.3, 1.].map(|t| t * register);
        let fall = [0.17, 0.62, 0.95, 1.].map(|t| t * register);
        let ring = |seconds: [f32; 4]| seconds.map(|t| (-n.elapsed / t).exp());
        let dull = (1500. / n.hz).min(1.);
        let index = [
            0.10 * bite * bite,
            0.31 * bite.powf(1.4) * dull,
            0.17 * bite * dull,
            0.,
        ];
        let level = [0.62, 0.56, 0.5, 0.];
        let start = |ratios: [f32; 4]| {
            F4::new(ratios.map(|r| (r as f64 * n.hz as f64 * n.elapsed as f64).fract() as f32))
        };
        let (faded, dulled) = (ring(decay), ring(fall));
        let speed = |ratios: [f32; 4]| F4::new(ratios.map(|r| r * n.hz / n.rate));
        Self {
            phase: [start(ratio), start(modulator)],
            speed: [speed(ratio), speed(modulator)],
            index: F4::new(std::array::from_fn(|i| index[i] * dulled[i])),
            index_keep: F4::new(fall.map(|t| pole(t, n.rate))),
            level: F4::new(std::array::from_fn(|i| level[i] * faded[i])),
            level_keep: F4::new(decay.map(|t| pole(t, n.rate))),
            pan: F4::new([0., 0.7 * n.motion, -0.7 * n.motion, 0.]),
        }
    }
    fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        for (l, r) in left.iter_mut().zip(right) {
            let modulator = sines(self.phase[1].step(self.speed[1])) * self.index;
            let tone = sines(self.phase[0].step(self.speed[0]) + modulator) * self.level;
            let sum = tone.sums(tone * self.pan);
            *l += sum.first() - sum.second();
            *r += sum.first() + sum.second();
            self.index = self.index * self.index_keep;
            self.level = self.level * self.level_keep;
        }
    }
}

// Everything an instrument decides about a note.
struct Design {
    spectrum: Spectrum,
    operators: Option<Operators>,
    // Attack and release times in seconds, and loudness.
    rise: f32,
    release: f32,
    gain: f32,
    click: Touch,
    stop: Touch,
    // Initial sharpness in cents and the time it takes to settle.
    bend: (f32, f32),
    // The pitch can follow a slide or a sung gesture. Keys and bars cannot.
    slides: bool,
    // Cents, cycles per second, seconds before it opens.
    vibrato: (f32, f32, f32),
    tremolo: (f32, f32),
    // Level of the signal in the pickup and its distance from the centre.
    drive: f32,
    skew: f32,
    // When the late strings start, and where the partials of the first one are.
    delay: f32,
    first: usize,
    // How hard, bright and close to the bridge the hand plays, 1 at rest.
    hard: f32,
    // Fixed character of this key, then of this single stroke.
    key: Noise,
    stroke: Noise,
}

// A string, described by what the ear recognises.
#[derive(Clone, Copy)]
struct Course {
    // Where it is excited and heard, as a fraction of its length.
    position: f32,
    pickup: f32,
    slope: f32,
    // Above this frequency the finger, plectrum or hammer is too wide.
    contact: f32,
    stiffness: f32,
    // Decay of the fundamental, and frequency that halves it.
    sustain: f32,
    loss: f32,
    top: f32,
    // Partials heard on both planes of vibration, and their beating.
    planes: usize,
    split: f32,
    width: f32,
    body: &'static [(f32, f32, f32)],
    floor: f32,
}

// Resonances of the bodies: frequency, sharpness and gain.
const CLASSICAL: &[(f32, f32, f32)] = &[
    (98., 9., 1.3),
    (204., 11., 1.7),
    (246., 14., 0.8),
    (408., 9., 0.8),
    (640., 6., 0.5),
    (1120., 3., 0.4),
];
const DREADNOUGHT: &[(f32, f32, f32)] = &[
    (104., 8., 1.4),
    (188., 10., 1.5),
    (223., 12., 0.7),
    (385., 8., 0.6),
    (710., 4., 0.45),
    (2700., 1.6, 0.9),
];
const HEAD: &[(f32, f32, f32)] = &[
    (270., 4., 0.8),
    (440., 5., 1.1),
    (790., 3.2, 1.6),
    (1230., 3.4, 1.4),
    (2350., 1.8, 1.3),
];
const TEARDROP: &[(f32, f32, f32)] = &[
    (196., 7., 0.9),
    (415., 8., 1.4),
    (560., 8., 0.9),
    (980., 4., 1.1),
    (2900., 1.7, 1.2),
];
const SOPRANO: &[(f32, f32, f32)] = &[
    (258., 7., 1.5),
    (412., 8., 1.6),
    (590., 7., 0.7),
    (1010., 4., 0.6),
];
const GOURD: &[(f32, f32, f32)] = &[
    (128., 6., 0.7),
    (270., 6., 0.9),
    (610., 4., 0.8),
    (1450., 2.4, 1.2),
    (2800., 2., 1.3),
];
const PAULOWNIA: &[(f32, f32, f32)] = &[
    (146., 6., 0.7),
    (292., 7., 1.3),
    (530., 5., 1.2),
    (1080., 3., 0.7),
];
const LUTE: &[(f32, f32, f32)] = &[
    (102., 6., 1.4),
    (168., 7., 1.5),
    (305., 7., 1.2),
    (480., 6., 0.7),
    (890., 4., 0.4),
];
const ZITHER: &[(f32, f32, f32)] = &[
    (210., 6., 0.9),
    (430., 6., 1.),
    (880., 4., 0.8),
    (2100., 2., 0.9),
];
const VIOLINS: &[(f32, f32, f32)] = &[
    (110., 5., 0.9),
    (278., 9., 1.4),
    (460., 9., 1.3),
    (560., 9., 0.9),
    (1100., 4., 0.5),
];
const SPINET: &[(f32, f32, f32)] = &[
    (150., 5., 0.4),
    (340., 5., 0.5),
    (1500., 2., 0.6),
    (3400., 1.4, 1.),
];
const SALOON: &[(f32, f32, f32)] = &[
    (118., 5., 0.4),
    (245., 5., 0.6),
    (520., 4., 0.8),
    (1300., 2., 0.9),
    (2600., 1.8, 0.7),
];
const DOUBLE: &[(f32, f32, f32)] = &[
    (61., 6., 0.9),
    (104., 8., 1.6),
    (152., 8., 0.9),
    (215., 7., 0.8),
    (520., 4., 0.5),
    (880., 3., 0.3),
];

fn radiated(body: &[(f32, f32, f32)], floor: f32, hz: f32) -> f32 {
    let Some(first) = body.first() else {
        return 1.;
    };
    let modes: f32 = body
        .iter()
        .map(|(f, q, g)| g / (1. + (q * (hz / f - f / hz)).powi(2)).sqrt())
        .sum();
    // A box cannot push air below its first resonance.
    (floor + modes) / (1. + (0.62 * first.0 / hz).powi(4))
}

impl Design {
    fn new(n: &Note) -> Self {
        let hard = (1.9 * (n.touch - 0.5) + 1.5 * (n.v - 0.8)).exp2();
        Self {
            spectrum: Spectrum {
                list: [Partial {
                    hz: 0.,
                    level: 0.,
                    decay: 1.,
                    pan: 0.,
                    phase: 0.,
                    late: false,
                }; PARTIALS],
                count: 0,
                top: 0.45 * n.rate,
                late: false,
            },
            operators: None,
            rise: 0.0012,
            release: 0.25,
            gain: 0.2,
            click: touch(1000., 0.7, 0., 0.004),
            stop: touch(700., 0.7, 0., 0.01),
            bend: (0., 0.05),
            slides: false,
            vibrato: (0., 5.3, 0.3),
            tremolo: (0., 5.),
            drive: 0.,
            skew: 0.,
            delay: 0.,
            first: 0,
            hard,
            key: Noise((n.midi + 1).wrapping_mul(3767529413) | 1),
            stroke: Noise(n.seed),
        }
    }

    // The case, struck by the same gesture that moves the string.
    fn knock(&mut self, body: &[(f32, f32, f32)], level: f32, ring: f32) {
        for (hz, q, gain) in body {
            let pan = 0.3 * self.key.next();
            let phase = 0.1 * self.stroke.next();
            self.spectrum
                .add(*hz, level * gain, ring * q / hz, pan, phase);
        }
    }

    fn string(&mut self, s: &Course, hz: f32, level: f32) {
        // The fundamental keeps the pitch of the key on a stiff string.
        let partial = |k: f32| hz * k * ((1. + s.stiffness * k * k) / (1. + s.stiffness)).sqrt();
        // A soft stroke is duller all along the spectrum, not only at its end.
        let contact = s.contact * self.hard;
        let slope = s.slope * self.hard.powf(-0.3);
        // The notes of a chord must not all push the bridge the same way.
        let start = 0.21 + 0.35 * self.key.next();
        if !self.spectrum.late {
            self.first = self.spectrum.count;
        }
        let mut k = 1.;
        let mut order = 0;
        let mut dense = 1.;
        loop {
            let f = partial(k);
            if f > s.top.min(self.spectrum.top) || self.spectrum.count >= PARTIALS - 1 {
                return;
            }
            // Partials on either side of a node of the pluck move oppositely.
            let comb = |at: f32| {
                let x = sine(0.5 * k * at);
                (x * x + 0.012).sqrt().copysign(x)
            };
            let mut amp = level * dense * comb(s.position) / k.powf(slope);
            if s.pickup > 0. {
                amp *= comb(s.pickup);
            }
            amp *= radiated(s.body, s.floor, f) / (1. + (f / contact).powi(2));
            let decay = s.sustain / (1. + f / s.loss + (f / (3. * s.loss)).powi(2));
            let pan = s.width * self.key.next();
            let mut phase = start + 0.11 * self.key.next() + 0.02 * self.stroke.next();
            if self.spectrum.late {
                phase = self.answer(f).unwrap_or(phase);
            }
            if order < s.planes {
                // The plane facing the bridge gives its energy to the body
                // at once, the other one holds the note.
                self.spectrum.add(f, 0.72 * amp, 0.55 * decay, pan, phase);
                self.spectrum.add(
                    f * cents(s.split),
                    0.36 * amp,
                    1.5 * decay,
                    -pan,
                    phase + 0.04,
                );
            } else {
                self.spectrum.add(f, amp, decay, pan, phase);
            }
            order += 1;
            // Far above the fundamental, irregular groups stand for all.
            let step = if k < 40. {
                1.
            } else {
                (3. + 1.49 * self.key.next()).round()
            };
            dense = f32::sqrt(step);
            k += step;
        }
    }

    // Phase of a late partial, a quarter turn behind the one it doubles. Strings
    // almost in unison would otherwise add on one key and cancel on the next.
    fn answer(&self, hz: f32) -> Option<f32> {
        let gap = |p: &Partial| (p.hz - hz).abs();
        self.spectrum.list[self.first..self.spectrum.count]
            .iter()
            .filter(|p| !p.late)
            .min_by(|a, b| gap(a).total_cmp(&gap(b)))
            .map(|p| p.phase - 0.25 + (hz * self.delay).fract())
    }

    // Ratio, level and decay of the modes of a bar, each split in two by the
    // small asymmetries of the metal or of the wood.
    fn bars(&mut self, hz: f32, modes: &[(f32, f32, f32)], contact: f32, split: f32, width: f32) {
        for (i, (ratio, level, decay)) in modes.iter().enumerate() {
            let f = hz * ratio;
            let soft = 1. / (1. + (f / (contact * self.hard)).powi(2));
            // The mallet is chosen for the instrument: it colours the
            // overtones, while the fundamental always speaks.
            let level = level
                * if i == 0 {
                    0.35 + 0.65 * soft
                } else {
                    soft * self.hard.powf(0.7)
                };
            let pan = width * self.key.next();
            let phase = 0.05 * self.stroke.next();
            self.spectrum.add(f, 0.7 * level, *decay, pan, phase);
            self.spectrum.add(
                f * cents(split * (1. + 0.3 * self.key.next())),
                0.3 * level,
                1.15 * decay,
                -pan,
                phase + 0.03,
            );
        }
    }
}

// Decay of a register that shortens towards the top: seconds at middle C.
fn lasting(seconds: f32, slope: f32, hz: f32) -> f32 {
    seconds * (hz / 261.63).powf(-slope)
}

// Pluck closer to the bridge with a firm touch. No two strokes fall on the
// same point, and an expressive hand wanders further.
fn reach(n: &Note, d: &mut Design, position: f32) -> f32 {
    (position * (1.25 - 0.5 * n.touch) + 0.05 * n.motion * d.stroke.next()).clamp(0.03, 0.5)
}

fn guitars(n: &Note, d: &mut Design) {
    use Sound::*;
    let hz = n.hz;
    d.slides = true;
    d.vibrato = (15. * n.motion * n.motion, 5.1 + 0.4 * d.stroke.next(), 0.42);
    // A finger high on the neck shortens the string, while the pickup and the
    // plectrum stay where they are: the note loses its edge and gains body.
    let fret = 1. + ((n.midi as f32 - 52.) / 40.).clamp(0., 1.);
    let electric = Course {
        position: reach(n, d, 0.17 * fret),
        pickup: 0.19 * fret,
        slope: 0.62,
        contact: 3900.,
        stiffness: 0.00006,
        sustain: lasting(2.3, 0.45, hz),
        loss: 1100.,
        top: 7200.,
        planes: 6,
        split: 0.5,
        width: 0.,
        body: &[],
        floor: 1.,
    };
    match n.sound {
        Nylon => {
            let s = Course {
                position: reach(n, d, 0.2),
                pickup: 0.,
                slope: 0.76,
                contact: 2700.,
                stiffness: 0.00003,
                sustain: lasting(0.72, 0.5, hz),
                loss: 520.,
                top: 6500.,
                planes: 8,
                split: 0.7,
                width: 0.12 + 0.1 * n.motion,
                body: CLASSICAL,
                floor: 0.34,
            };
            d.knock(CLASSICAL, 0.2, 0.32);
            d.string(&s, hz, 1.);
            (d.rise, d.release, d.gain) = (0.0021, 0.24, 0.0673);
            d.click = touch(1250. * d.hard, 0.7, 0.2 * d.hard, 0.0045);
            d.stop = touch(420., 0.8, 0.12, 0.012);
            d.bend = (5. * n.v, 0.05);
        }
        Steel | Twelve => {
            let twelve = n.sound == Twelve;
            let s = Course {
                position: reach(n, d, 0.14),
                pickup: 0.,
                slope: 0.66,
                contact: 4300.,
                stiffness: 0.00007,
                sustain: lasting(1.5, 0.55, hz),
                loss: if twelve { 1250. } else { 950. },
                top: if twelve { 8000. } else { 9500. },
                planes: if twelve { 0 } else { 8 },
                split: 0.5,
                width: 0.14 + 0.16 * n.motion,
                body: DREADNOUGHT,
                floor: 0.42,
            };
            d.knock(DREADNOUGHT, 0.12, 0.3);
            d.string(&s, hz, 1.);
            if twelve {
                // The lower courses pair a string with its octave, the upper
                // ones with a unison: never quite in tune, never together.
                let octave = n.midi < 59;
                d.spectrum.late = true;
                d.delay = 0.006 + 0.007 * n.motion + 0.002 * d.stroke.next();
                let sharp = cents(2. + 4. * n.motion + 0.8 * d.key.next());
                let pair = Course {
                    width: 0.4 * s.width - 0.2,
                    ..s
                };
                if octave {
                    d.string(&pair, 2. * hz * sharp, 0.72);
                } else {
                    d.string(&pair, hz * sharp, 0.85);
                }
                d.spectrum.late = false;
            }
            (d.rise, d.release) = (0.0009, 0.27);
            d.gain = if twelve { 0.077 } else { 0.0676 };
            d.click = touch(3300. * d.hard, 0.8, 0.3 * d.hard, 0.0032);
            d.stop = touch(900., 0.8, 0.09, 0.01);
            d.bend = (9. * n.v, 0.035);
        }
        Clean => {
            let s = Course {
                position: reach(n, d, 0.2 * fret),
                pickup: 0.23 * fret,
                ..electric
            };
            d.string(&s, hz, 1.);
            (d.rise, d.release, d.gain) = (0.0011, 0.22, 0.08);
            d.click = touch(2600. * d.hard, 0.8, 0.14 * d.hard, 0.003);
            d.stop = touch(1100., 0.8, 0.03, 0.008);
            d.bend = (8. * n.v, 0.04);
        }
        Muted => {
            let held = n.length.sqrt();
            // The palm rests on the bridge: every partial meets soft skin.
            let s = Course {
                position: reach(n, d, 0.12 * fret),
                pickup: 0.17 * fret,
                slope: 0.7,
                sustain: lasting(0.17, 0.35, hz) * (1.2 - 0.3 * n.touch) * held,
                loss: 900.,
                planes: 0,
                ..electric
            };
            d.string(&s, hz, 1.);
            d.knock(&[(92., 3., 1.), (178., 4., 0.8)], 0.5, 0.35);
            (d.rise, d.release, d.gain) = (0.0012, 0.09, 0.0971);
            d.gain *= (hz / 220.).powf(-0.12);
            d.click = touch(1900. * d.hard, 0.8, 0.36 * d.hard, 0.004);
            d.bend = (12. * n.v, 0.03);
        }
        _ => {
            // Short notes are palm muted, long ones are left to sing.
            let lead = n.sound == Distortion;
            let palm = ((0.2 - n.gate - n.elapsed) / 0.1).clamp(0., 1.);
            let open = lasting(if lead { 4.6 } else { 3.2 }, 0.3, hz);
            let s = Course {
                position: reach(n, d, 0.18 * fret),
                pickup: if lead { 0.17 } else { 0.22 } * fret,
                slope: if lead { 0.85 } else { 0.7 },
                // Light strings: a stiff one would beat against itself once
                // the tubes have multiplied its partials.
                stiffness: 0.000016,
                sustain: open + (0.12 - open) * palm,
                loss: 1500. - 700. * palm,
                ..electric
            };
            d.string(&s, hz, 1.);
            d.knock(&[(88., 3., 1.)], 0.6 * palm, 0.4);
            (d.rise, d.release, d.gain) = (0.0012, 0.16 - 0.07 * palm, 0.25);
            d.click = touch(2300. * d.hard, 0.8, 0.2 * d.hard, 0.004);
            d.bend = (11. * n.v, 0.045);
            d.vibrato = (34. * n.motion * n.motion, 5.4 + 0.4 * d.stroke.next(), 0.5);
        }
    }
}

fn plucked(n: &Note, d: &mut Design) {
    use Sound::*;
    let hz = n.hz;
    let motion = n.motion;
    match n.sound {
        Banjo => {
            // A membrane, not a board: loud, bright and soon over.
            let s = Course {
                position: reach(n, d, 0.11),
                pickup: 0.,
                slope: 0.42,
                contact: 5200.,
                stiffness: 0.00005,
                sustain: lasting(0.34, 0.5, hz),
                loss: 3400.,
                top: 10500.,
                planes: 8,
                split: 1.6 + 2.2 * motion,
                width: 0.1 + 0.2 * motion,
                body: HEAD,
                floor: 0.24,
            };
            d.knock(HEAD, 0.34, 0.45);
            d.string(&s, hz, 1.);
            // The open drones answer the partials they share with the note.
            for (ratio, level) in [(2., 0.1), (3., 0.075), (4., 0.06)] {
                let f = hz * ratio * cents(5. * d.key.next());
                let level = level * radiated(HEAD, 0.24, f);
                d.spectrum.bloom(f, level, 0.75, 0.07, 0.25, 0.);
            }
            (d.rise, d.release, d.gain) = (0.0006, 0.3, 0.0818);
            d.click = touch(3900. * d.hard, 1., 0.42 * d.hard, 0.0024);
            d.stop = touch(1500., 0.8, 0.08, 0.006);
            d.bend = (13. * n.v, 0.03);
            d.slides = true;
            d.vibrato = (8. * motion, 5.6, 0.3);
        }
        Mandolin => {
            let s = Course {
                position: reach(n, d, 0.13),
                pickup: 0.,
                slope: 0.5,
                contact: 5600.,
                stiffness: 0.00012,
                sustain: lasting(0.72, 0.62, hz),
                loss: 1900.,
                top: 11000.,
                planes: 0,
                split: 0.,
                width: 0.12 + 0.12 * motion,
                body: TEARDROP,
                floor: 0.34,
            };
            d.knock(TEARDROP, 0.2, 0.3);
            d.string(&s, hz, 1.);
            d.spectrum.late = true;
            d.delay = 0.0045 + 0.004 * motion;
            let apart = cents(3.4 + 5. * motion + 2. * d.key.next());
            d.string(&s, hz * apart, 0.9);
            d.spectrum.late = false;
            (d.rise, d.release, d.gain) = (0.0006, 0.24, 0.079);
            d.click = touch(4300. * d.hard, 0.9, 0.36 * d.hard, 0.0024);
            d.stop = touch(1300., 0.8, 0.07, 0.007);
            d.bend = (7. * n.v, 0.02);
            d.slides = true;
        }
        Ukulele => {
            let s = Course {
                position: reach(n, d, 0.27),
                pickup: 0.,
                slope: 0.85,
                contact: 2700.,
                stiffness: 0.00004,
                sustain: lasting(0.36, 0.6, hz) * n.length.powf(0.3),
                loss: 900.,
                top: 7000.,
                planes: 7,
                split: 1.4,
                width: 0.1 + 0.12 * motion,
                body: SOPRANO,
                floor: 0.26,
            };
            d.knock(SOPRANO, 0.24, 0.3);
            d.string(&s, hz, 1.);
            (d.rise, d.release, d.gain) = (0.0018, 0.17, 0.0705);
            d.click = touch(1700. * d.hard, 0.7, 0.24 * d.hard, 0.004);
            d.stop = touch(620., 0.8, 0.12, 0.01);
            d.bend = (8. * n.v, 0.03);
            d.slides = true;
            d.vibrato = (11. * motion, 5.7, 0.25);
        }
        Harp => {
            // Plucked near the middle, where the even partials are weak, and
            // never damped: the strings ring over the following notes.
            let s = Course {
                position: reach(n, d, 0.36),
                pickup: 0.,
                slope: 1.12,
                contact: 2500.,
                stiffness: 0.00003,
                sustain: lasting(1.35, 0.62, hz),
                loss: 850.,
                top: 7000.,
                planes: 9,
                split: 0.6 + motion,
                width: 0.1 + 0.26 * motion,
                body: ZITHER,
                floor: 1.1,
            };
            d.knock(ZITHER, 0.05, 0.4);
            d.string(&s, hz, 1.);
            let long = lasting(1.8, 0.3, hz).min(1.95);
            (d.rise, d.release, d.gain) = (0.0028, long, 0.0673);
            d.click = touch(900. * d.hard, 0.7, 0.1 * d.hard, 0.006);
        }
        Sitar => {
            // The curved bridge touches the string at every vibration: its
            // energy climbs to the upper partials, which rise one after the
            // other from the highest down and outlive the fundamental.
            let s = reach(n, d, 0.13);
            let decay = lasting(1.25, 0.45, hz);
            d.knock(GOURD, 0.12, 0.35);
            // The thin strings under the frets hum with the main one.
            for (ratio, level) in [(1., 0.12), (2., 0.17), (3., 0.12), (4., 0.12), (6., 0.07)] {
                let f = hz * ratio * cents((4. + 7. * motion) * d.key.next());
                d.spectrum
                    .bloom(f, level, 2.3, 0.22, 0.5 * d.key.next(), 0.);
            }
            for i in 1..=48 {
                let k = i as f32;
                let f = hz * k * (1. + 0.00002 * k * k).sqrt();
                if f > 9500. {
                    break;
                }
                let pluck = (sine(0.5 * k * s).powi(2) + 0.05).sqrt();
                let tone = radiated(GOURD, 0.4, f) / (1. + (f / (5200. * d.hard)).powi(2));
                let level = pluck * tone / k.powf(0.38);
                let (pan, phase) = (0.12 * d.key.next(), 0.5 * d.key.next());
                let life = decay / (1. + f / 6500.);
                // The immediate pluck, then the buzz.
                d.spectrum.add(f, 0.42 * level, 0.3 * life, pan, phase);
                if d.spectrum.count < PARTIALS - 3 {
                    let rise = 0.012 + 0.3 / (1. + (f / 700.).powi(2));
                    let buzz = level * (0.45 + 0.75 * n.touch);
                    d.spectrum.bloom(f, buzz, life, rise, pan, phase);
                }
            }
            (d.rise, d.release, d.gain) = (0.0007, 0.75, 0.0857);
            d.click = touch(3600. * d.hard, 1.2, 0.34 * d.hard, 0.003);
            d.bend = (16. * n.v, 0.06);
            d.slides = true;
            d.vibrato = (26. * motion * motion, 4.6, 0.55);
        }
        Koto => {
            // Ivory picks on taut silk: a hard, dry attack over a hollow
            // board. The left hand presses the string behind the bridge.
            let s = Course {
                position: reach(n, d, 0.085),
                pickup: 0.,
                slope: 0.72,
                contact: 4100.,
                stiffness: 0.00005,
                sustain: lasting(0.85, 0.5, hz),
                loss: 900.,
                top: 9000.,
                planes: 10,
                split: 1.1,
                width: 0.1 + 0.16 * motion,
                body: PAULOWNIA,
                floor: 0.3,
            };
            d.knock(PAULOWNIA, 0.26, 0.34);
            d.string(&s, hz, 1.);
            (d.rise, d.release, d.gain) = (0.0006, 0.6, 0.0681);
            d.click = touch(2700. * d.hard, 1.3, 0.5 * d.hard, 0.0035);
            d.bend = (14. * n.v + 20. * motion * motion, 0.075);
            d.slides = true;
            d.vibrato = (24. * motion * motion, 4.9, 0.4);
        }
        Oud => {
            // Paired gut strings over a deep bowl, without frets: dark,
            // short, and every note is found by sliding into it.
            let s = Course {
                position: reach(n, d, 0.17),
                pickup: 0.,
                slope: 0.82,
                contact: 2300.,
                stiffness: 0.00005,
                sustain: lasting(0.42, 0.5, hz),
                loss: 800.,
                top: 6500.,
                planes: 0,
                split: 0.,
                width: 0.08 + 0.1 * motion,
                body: LUTE,
                floor: 0.2,
            };
            d.knock(LUTE, 0.3, 0.36);
            d.string(&s, hz, 1.);
            d.spectrum.late = true;
            d.delay = 0.005 + 0.004 * motion;
            let apart = cents(2.6 + 4. * motion + 2. * d.key.next());
            d.string(&s, hz * apart, 0.85);
            d.spectrum.late = false;
            (d.rise, d.release, d.gain) = (0.0012, 0.22, 0.0705);
            d.click = touch(1500. * d.hard, 0.9, 0.5 * d.hard, 0.0055);
            d.stop = touch(380., 0.8, 0.12, 0.012);
            d.bend = (-34. * motion, 0.028);
            d.slides = true;
            d.vibrato = (17. * motion, 5., 0.22);
        }
        Dulcimer => {
            // Two courses struck by a light wooden hammer and left to ring.
            let s = Course {
                position: reach(n, d, 0.12),
                pickup: 0.,
                slope: 0.5,
                contact: 3600.,
                stiffness: 0.00016,
                sustain: lasting(1.3, 0.55, hz),
                loss: 1500.,
                top: 9500.,
                planes: 0,
                split: 0.,
                width: 0.12 + 0.2 * motion,
                body: ZITHER,
                floor: 0.55,
            };
            d.knock(ZITHER, 0.2, 0.3);
            let apart = 1.6 + 4.5 * motion;
            let first = cents(apart * (0.8 + 0.2 * d.key.next()));
            d.string(&s, hz * first, 1.);
            d.string(&s, hz * cents(-apart), 0.8);
            (d.rise, d.release, d.gain) = (0.0005, 1.5, 0.0857);
            d.click = touch(3000. * d.hard, 1.6, 0.6 * d.hard, 0.003);
        }
        _ => {
            // Pizzicato: a few players with the flesh of the finger. The
            // short string has no time to sing, the body says the note.
            let s = Course {
                position: reach(n, d, 0.25),
                pickup: 0.,
                slope: 0.95,
                contact: 1900.,
                stiffness: 0.00004,
                sustain: lasting(0.2, 0.42, hz) * n.length.powf(0.3),
                loss: 1300.,
                top: 6000.,
                planes: 0,
                split: 0.,
                width: 0.12,
                body: VIOLINS,
                floor: 0.4,
            };
            d.knock(VIOLINS, 0.2, 0.3);
            let apart = 2. + 7. * motion;
            let first = cents(apart * d.stroke.next());
            d.string(&s, hz * first, 1.);
            d.spectrum.late = true;
            d.delay = 0.004 + 0.012 * motion;
            let desk = Course { width: 0.5, ..s };
            d.string(&desk, hz * cents(apart), 0.6);
            d.string(&desk, hz * cents(-apart), 0.6);
            d.spectrum.late = false;
            (d.rise, d.release, d.gain) = (0.0026, 0.24, 0.098);
            d.click = touch(800. * d.hard, 0.7, 0.3 * d.hard, 0.006);
            d.bend = (10. * n.v, 0.025);
            d.slides = true;
        }
    }
}

fn keyboards(n: &Note, d: &mut Design) {
    use Sound::*;
    let hz = n.hz;
    let motion = n.motion;
    match n.sound {
        Harpsichord => {
            // Two choirs plucked by quills at different points. The key does
            // not control the force, only a little of the attack.
            let s = Course {
                position: 0.17 - 0.09 * n.touch,
                pickup: 0.,
                slope: 0.3,
                contact: 5200.,
                stiffness: 0.00003,
                sustain: lasting(1.15, 0.5, hz),
                loss: 2300.,
                top: 11500.,
                planes: 0,
                split: 0.,
                width: 0.1 + 0.2 * motion,
                body: SPINET,
                floor: 0.45,
            };
            d.knock(SPINET, 0.05, 0.3);
            d.string(&s, hz, 1.);
            d.spectrum.late = true;
            d.delay = 0.007;
            let second = Course {
                position: 0.27 - 0.09 * n.touch,
                ..s
            };
            let apart = cents(1.2 + 3. * motion + 0.8 * d.key.next());
            d.string(&second, hz * apart, 0.62);
            d.spectrum.late = false;
            (d.rise, d.release, d.gain) = (0.0004, 0.2, 0.0779);
            d.click = touch(4600., 0.9, 0.3, 0.0022);
            // The quill brushes the string again as the jack falls back.
            d.stop = touch(3100., 1.1, 0.13, 0.006);
        }
        Clavinet => {
            // A rubber tip nails the string to an anvil. Two pickups in
            // opposite phase leave the hollow, biting middle.
            let s = Course {
                position: 0.064,
                pickup: 0.09 + 0.05 * motion,
                slope: 0.36,
                contact: 4200.,
                stiffness: 0.00003,
                sustain: lasting(1.05, 0.5, hz),
                loss: 1700.,
                top: 9000.,
                planes: 5,
                split: 0.8,
                width: 0.,
                body: &[],
                floor: 1.,
            };
            d.string(&s, hz, 1.);
            (d.rise, d.release, d.gain) = (0.0005, 0.06, 0.0803);
            d.click = touch(2400. * d.hard, 1.1, 0.42 * d.hard, 0.0022);
            d.stop = touch(1700., 1., 0.24, 0.0045);
            d.bend = (18. * n.v, 0.012);
            d.slides = true;
            (d.drive, d.skew) = (0.5 + 0.5 * n.touch, 0.18);
            d.vibrato = (5. * motion, 5.4, 0.5);
        }
        Wurlitzer => {
            // A steel reed swings close to a charged plate. Soft notes are
            // nearly pure; a firm key brings the reed near and it barks.
            let decay = lasting(1.35, 0.5, hz);
            let ping = d.hard / (1. + (hz * 6.3 / 5200.).powi(2));
            for (ratio, level, life) in [
                (1., 1., 1.),
                (2.002, 0.05, 0.6),
                (6.27, 0.075 * ping, 0.075),
                (6.31, 0.05 * ping, 0.05),
                (17.5, 0.03 * ping, 0.025),
            ] {
                let phase = 0.02 * d.stroke.next();
                d.spectrum.add(hz * ratio, level, decay * life, 0., phase);
            }
            d.knock(&[(140., 4., 1.), (310., 5., 0.6)], 0.09, 0.3);
            (d.rise, d.release, d.gain) = (0.0018, 0.16, 0.0698);
            d.click = touch(1300. * d.hard, 0.8, 0.12 * d.hard, 0.004);
            d.stop = touch(480., 0.8, 0.05, 0.012);
            let high = 1. / (1. + (hz / 1300.).powi(2));
            d.drive = 0.62;
            d.skew = (0.30 + 0.62 * (n.touch * 0.75 + n.v * 0.6)) * (0.35 + 0.65 * high);
            d.tremolo = (0.52 * motion, 5.7);
        }
        Digital => {
            d.operators = Some(Operators::new(n, d.hard.sqrt() * (0.35 + 0.8 * n.v)));
            d.spectrum
                .add(hz * 2.0, 0.03, lasting(0.9, 0.4, hz), 0.3 * motion, 0.);
            (d.rise, d.release, d.gain) = (0.0014, 0.34, 0.1062);
            d.click = touch(3800., 0.8, 0.05 * d.hard, 0.003);
            // Equal operators leave a slow offset, stopped by the converter.
            d.drive = 0.2;
        }
        Toy => {
            // Steel rods screwed to a block and hit by plastic hammers in a
            // small wooden box, each key with its own idea of the pitch.
            let decay = lasting(0.62, 0.75, hz);
            let out = 1. + 7. * d.key.next() * motion;
            let f = hz * cents(out);
            d.bars(
                f,
                &[
                    (1., 1., decay),
                    (2.0, 0.16, 0.5 * decay),
                    (2.83, 0.34, 0.4 * decay),
                    (5.62, 0.42, 0.17 * decay),
                    (6.27, 0.5, 0.2 * decay),
                    (12.1, 0.2, 0.07 * decay),
                ],
                6500.,
                5. + 9. * motion,
                0.1 + 0.3 * motion,
            );
            d.knock(
                &[
                    (390., 5., 1.),
                    (720., 6., 0.9),
                    (1240., 6., 0.7),
                    (2150., 7., 0.5),
                ],
                0.4,
                0.35,
            );
            (d.rise, d.release, d.gain) = (0.0004, 0.3, 0.078);
            d.click = touch(3300. * d.hard, 1.4, 0.8 * d.hard, 0.0026);
            d.stop = touch(900., 1., 0.1, 0.006);
        }
        _ => {
            // An old upright: hard felt, a boxy case and three strings that
            // nobody has tuned for years.
            let low = n.midi < 45;
            let s = Course {
                position: 0.125,
                pickup: 0.,
                slope: 0.62,
                contact: 3600.,
                stiffness: 0.0002 + 0.0003 * (hz / 407.).powi(2).min(8.),
                sustain: lasting(1.15, 0.45, hz).min(2.4),
                loss: 1500.,
                top: if low { 4200. } else { 7500. },
                planes: 0,
                split: 0.,
                width: 0.12 + 0.2 * motion,
                body: SALOON,
                floor: 0.62,
            };
            d.knock(SALOON, 0.3, 0.3);
            let sour = 0.35 + 1.3 * motion;
            let first = -(5.5 + 3. * d.key.next()) * sour;
            let last = (7. + 3.5 * d.key.next()) * sour;
            if !low {
                let middle = cents(0.8 * d.key.next());
                d.string(&s, hz * middle, 0.9);
            }
            d.string(&s, hz * cents(first), 0.8);
            d.string(&s, hz * cents(last), 0.8);
            let undamped = ((n.midi as f32 - 86.) / 8.).clamp(0., 1.);
            (d.rise, d.release, d.gain) = (0.0009, 0.3 + undamped, 0.0795);
            d.click = touch(2300. * d.hard, 0.8, 0.4 * d.hard, 0.0045);
            d.stop = touch(420., 0.8, 0.07, 0.014);
        }
    }
}

fn basses(n: &Note, d: &mut Design) {
    use Sound::*;
    let hz = n.hz;
    let motion = n.motion;
    d.slides = true;
    let electric = Course {
        position: reach(n, d, 0.11),
        pickup: 0.13,
        slope: 0.72,
        contact: 2900.,
        stiffness: 0.00012,
        sustain: lasting(1.0, 0.45, hz),
        loss: 1100.,
        top: 6000.,
        planes: 5,
        split: 0.4,
        width: 0.,
        body: &[],
        floor: 1.,
    };
    match n.sound {
        Upright => {
            // The side of the finger pulls a thick string at the end of the
            // fingerboard: a woody thump, a little growl, then the box.
            let s = Course {
                position: reach(n, d, 0.27),
                pickup: 0.,
                slope: 0.92,
                contact: 1050.,
                stiffness: 0.00008,
                sustain: lasting(0.34, 0.42, hz),
                loss: 620.,
                top: 3600.,
                planes: 6,
                split: 1.2,
                width: 0.05 + 0.1 * motion,
                body: DOUBLE,
                floor: 0.5,
            };
            d.knock(DOUBLE, 0.16, 0.32);
            d.string(&s, hz, 1.);
            for k in 5..=14 {
                let f = hz * k as f32;
                let level = 0.075 * d.hard * radiated(DOUBLE, 0.5, f) / (1. + (f / 1300.).powi(2));
                let phase = 0.5 * d.key.next();
                d.spectrum.bloom(f, level, 0.16, 0.05, 0., phase);
            }
            (d.rise, d.release, d.gain) = (0.0048, 0.14, 0.1456);
            d.click = touch(620. * d.hard, 0.8, 0.2 * d.hard, 0.009);
            d.stop = touch(260., 0.8, 0.09, 0.014);
            d.bend = (-22. * motion + 6. * n.v, 0.04);
            d.vibrato = (13. * motion, 4.7, 0.28);
        }
        Pick => {
            d.string(&electric, hz, 1.);
            (d.rise, d.release, d.gain) = (0.0011, 0.11, 0.1751);
            d.click = touch(2500. * d.hard, 1., 0.3 * d.hard, 0.0042);
            d.stop = touch(900., 0.8, 0.05, 0.008);
            d.bend = (10. * n.v, 0.03);
            (d.drive, d.skew) = (0.55, 0.08);
            d.vibrato = (7. * motion, 5., 0.4);
        }
        Fretless => {
            // The string leans on bare wood and slaps it ever more gently.
            // The middle partials open after the attack, like a vowel.
            let s = Course {
                position: reach(n, d, 0.2),
                pickup: 0.16,
                slope: 1.25,
                contact: 900.,
                sustain: lasting(1.5, 0.4, hz),
                loss: 700.,
                top: 3000.,
                planes: 4,
                ..electric
            };
            d.string(&s, hz, 1.);
            for k in 2..=16 {
                let f = hz * k as f32;
                let vowel =
                    1. / (1. + ((f - 520.) / 330.).powi(2)) + 0.25 / (1. + (f / 1400.).powi(2));
                let level = 0.23 * vowel * (0.4 + 0.9 * n.touch) / (k as f32).powf(0.25);
                let phase = 0.21 + 0.1 * d.key.next();
                let rise = 0.055 + 0.13 * (f / 900.).min(1.);
                d.spectrum
                    .bloom(f, level, lasting(0.62, 0.3, hz), rise, 0., phase);
            }
            (d.rise, d.release, d.gain) = (0.0065, 0.15, 0.1615);
            d.click = touch(480. * d.hard, 0.7, 0.06 * d.hard, 0.008);
            d.bend = (-38. * motion, 0.045);
            d.vibrato = (22. * motion, 4.9, 0.2);
        }
        _ => {
            // The thumb throws the string against the frets. Hard and high
            // notes are pulled by a finger instead, and snap back.
            let pop = ((n.v - 0.72) * 5. + (n.midi as f32 - 45.) * 0.09).clamp(0., 1.);
            let s = Course {
                position: reach(n, d, 0.075 + 0.04 * pop),
                pickup: 0.11,
                slope: 0.42,
                contact: 4300. + 1500. * pop,
                sustain: lasting(0.75, 0.42, hz),
                loss: 1900.,
                top: 7800.,
                ..electric
            };
            d.string(&s, hz, 1.);
            // The rebound on the metal: brief, high and irregular.
            for i in 0..12 {
                let f = 1500. + 480. * i as f32 + 210. * d.stroke.next();
                let level = (0.07 + 0.13 * pop) * d.hard / (1. + (f / 5200.).powi(4));
                let phase = d.stroke.next();
                d.spectrum.add(f, level, 0.012 + 0.014 * pop, 0., phase);
            }
            // A firm bottom under a hollow middle.
            for p in &mut d.spectrum.list[..d.spectrum.count] {
                let low = 1. / (1. + (p.hz / 130.).powi(4));
                p.level *= 1. + low - 0.6 / (1. + ((p.hz - 560.) / 300.).powi(2));
            }
            (d.rise, d.release, d.gain) = (0.0007, 0.08, 0.1981);
            d.click = touch(3000. * d.hard, 1., (0.35 + 0.5 * pop) * d.hard, 0.0035);
            d.stop = touch(1400., 0.9, 0.12, 0.006);
            d.bend = (20. * n.v, 0.022);
            (d.drive, d.skew) = (0.7, 0.05);
            d.vibrato = (9. * motion, 5.2, 0.35);
        }
    }
}

fn mallets(n: &Note, d: &mut Design) {
    use Sound::*;
    let hz = n.hz;
    let motion = n.motion;
    let width = 0.06 + 0.34 * motion;
    match n.sound {
        Kalimba => {
            // A flat tongue released by the thumb nail over a hollow box.
            let decay = lasting(0.62, 0.7, hz);
            d.bars(
                hz,
                &[
                    (1., 1., decay),
                    (2., 0.045, 0.4 * decay),
                    (5.42, 0.3, 0.1 * decay),
                    (6.3, 0.16, 0.13 * decay),
                    (14.6, 0.12, 0.05 * decay),
                ],
                4200.,
                1.5 + 4. * motion,
                width,
            );
            d.knock(
                &[(174., 6., 1.), (365., 7., 0.9), (840., 6., 0.5)],
                0.17,
                0.4,
            );
            (d.rise, d.release, d.gain) = (0.0013, 0.55, 0.0671);
            d.click = touch(2500. * d.hard, 1.4, 0.32 * d.hard, 0.0032);
            d.tremolo = (0.16 * motion, 4.4);
        }
        Marimba => {
            // Rosewood tuned to 1, 4 and nearly 10, over long resonators.
            let decay = lasting(0.34, 0.95, hz).min(1.5);
            d.bars(
                hz,
                &[
                    (1., 1., decay),
                    (3.94, 0.27, 0.2 * decay),
                    (9.3, 0.13, 0.07 * decay),
                    (16.2, 0.05, 0.03 * decay),
                ],
                1500. + 0.7 * hz,
                0.8 + 2. * motion,
                width,
            );
            d.knock(&[(150., 4., 1.), (260., 5., 0.7)], 0.1, 0.4);
            (d.rise, d.release, d.gain) = (0.0016, 0.7, 0.0576);
            d.click = touch(700. * d.hard + 0.4 * hz, 0.9, 0.4 * d.hard, 0.0045);
        }
        Vibraphone => {
            // Aluminium rings for seconds. The motor opens and closes the
            // tubes: the fundamental breathes, the overtones hardly move.
            let decay = lasting(2.3, 0.75, hz);
            d.bars(
                hz,
                &[
                    (1., 1., decay),
                    (3.99, 0.2, 0.3 * decay),
                    (10.1, 0.12, 0.06 * decay),
                    (17.3, 0.04, 0.025 * decay),
                ],
                3300.,
                0.3 + motion,
                width,
            );
            (d.rise, d.release, d.gain) = (0.0014, 0.5, 0.0642);
            d.click = touch(1500. * d.hard, 0.9, 0.16 * d.hard, 0.004);
            d.stop = touch(1200., 0.8, 0.02, 0.01);
            d.tremolo = (0.62 * motion, 5.3);
        }
        Xylophone => {
            // Hard sticks on short wood, tuned to the twelfth.
            let decay = lasting(0.24, 0.8, hz) * n.length.sqrt();
            d.bars(
                hz,
                &[
                    (1., 1., decay),
                    (3., 0.46, 0.42 * decay),
                    (6.1, 0.26, 0.2 * decay),
                    (9.9, 0.15, 0.1 * decay),
                ],
                6500.,
                2. + 4. * motion,
                width,
            );
            (d.rise, d.release, d.gain) = (0.0004, 0.35, 0.0632);
            d.click = touch(2900. * d.hard, 1.6, 1.1 * d.hard, 0.0024);
        }
        Glockenspiel => {
            // Free steel bars, left as physics made them.
            let decay = lasting(4.2, 0.85, hz);
            d.bars(
                hz,
                &[
                    (1., 1., decay),
                    (2.756, 0.42, 0.42 * decay),
                    (5.404, 0.3, 0.17 * decay),
                    (8.93, 0.16, 0.08 * decay),
                ],
                9500.,
                0.6 + 2.2 * motion,
                width,
            );
            (d.rise, d.release, d.gain) = (0.0004, 1.3, 0.069);
            d.click = touch(6200. * d.hard, 1.3, 0.5 * d.hard, 0.0018);
        }
        Celesta => {
            // Small steel plates on wooden boxes, struck by felt.
            let decay = lasting(1.5, 0.6, hz);
            d.bars(
                hz,
                &[
                    (1., 1., decay),
                    (2., 0.07, 0.6 * decay),
                    (2.71, 0.055, 0.25 * decay),
                    (4.02, 0.16, 0.3 * decay),
                    (5.3, 0.06, 0.1 * decay),
                ],
                4300.,
                1. + 3. * motion,
                width,
            );
            d.knock(&[(220., 4., 1.), (470., 4., 0.7)], 0.07, 0.35);
            (d.rise, d.release, d.gain) = (0.0021, 0.5, 0.0737);
            d.click = touch(1300. * d.hard, 0.7, 0.13 * d.hard, 0.006);
            d.stop = touch(520., 0.8, 0.04, 0.014);
        }
        Musicbox => {
            // Teeth of a steel comb lifted by pins. No two agree perfectly.
            let decay = lasting(1.9, 0.7, hz);
            let f = hz * cents(3.5 * motion * d.key.next());
            d.bars(
                f,
                &[
                    (1., 1., decay),
                    (2., 0.12, 0.7 * decay),
                    (3.01, 0.05, 0.5 * decay),
                    (6.27, 0.34, 0.13 * decay),
                    (17.5, 0.12, 0.03 * decay),
                ],
                8000.,
                3. + 6. * motion,
                0.15 + 0.4 * motion,
            );
            d.knock(&[(640., 7., 1.), (1180., 8., 0.8)], 0.06, 0.5);
            (d.rise, d.release, d.gain) = (0.0005, 1.1, 0.0693);
            d.click = touch(5000. * d.hard, 1.8, 0.32 * d.hard, 0.002);
        }
        Tubular => {
            // The note is an illusion: the fourth, fifth and sixth modes are
            // almost 2, 3 and 4 times a fundamental that does not exist.
            let decay = lasting(3.4, 0.4, hz);
            d.bars(
                hz,
                &[
                    (2., 1., decay),
                    (0.617, 0.2, 1.3 * decay),
                    (1.21, 0.42, 1.2 * decay),
                    (2.988, 0.85, 0.72 * decay),
                    (4.173, 0.62, 0.48 * decay),
                    (5.556, 0.42, 0.3 * decay),
                    (7.136, 0.28, 0.19 * decay),
                    (8.91, 0.2, 0.13 * decay),
                    (10.88, 0.13, 0.08 * decay),
                ],
                4600.,
                0.8 + 1.8 * motion,
                width,
            );
            (d.rise, d.release, d.gain) = (0.0007, 1.9, 0.0649);
            d.click = touch(2600. * d.hard, 1.5, 0.45 * d.hard, 0.004);
        }
        Steeldrum => {
            // The dome passes its motion to the octave and to the twelfth,
            // tuned on the same note, then to the notes around it.
            let decay = lasting(0.46, 0.55, hz);
            let shine = 0.5 * d.hard + 0.35 * n.v;
            d.spectrum.add(hz, 0.75, decay, 0.05, 0.);
            d.spectrum
                .add(hz * cents(5. + 6. * motion), 0.3, 1.3 * decay, -width, 0.02);
            for (ratio, level, life, rise) in [
                (2.003, 0.85, 0.85, 0.028),
                (1.996, 0.3, 1., 0.05),
                (3.01, 0.42, 0.55, 0.02),
                (4.03, 0.4, 0.42, 0.014),
                (4.97, 0.2, 0.3, 0.009),
                (6.08, 0.2, 0.24, 0.006),
                (7.21, 0.13, 0.18, 0.004),
                (8.35, 0.1, 0.14, 0.003),
            ] {
                let f = hz * ratio;
                let level = level * shine / (1. + (f / 5200.).powi(2));
                let pan = width * d.key.next();
                d.spectrum.bloom(f, level, life * decay, rise, pan, 0.01);
            }
            d.knock(
                &[(310., 6., 1.), (690., 9., 0.8), (1010., 9., 0.6)],
                0.09,
                0.5,
            );
            (d.rise, d.release, d.gain) = (0.0011, 0.45, 0.0808);
            d.click = touch(1500. * d.hard, 1.1, 0.4 * d.hard, 0.004);
            d.bend = (15. * n.v, 0.03);
        }
        _ => {
            // Timpani: air loads the skin until its lopsided modes fall near
            // 1, 1.5, 2 and 2.5. The round ones only make the thud.
            let decay = lasting(0.5, 0.35, hz);
            for (ratio, level, life) in [
                (1., 1., 1.),
                (1.504, 0.62, 0.95),
                (1.99, 0.42, 0.75),
                (2.44, 0.26, 0.6),
                (2.9, 0.17, 0.5),
                (3.36, 0.1, 0.4),
                (0.85, 0.5, 0.1),
                (1.68, 0.4, 0.06),
                (2.25, 0.36, 0.05),
                (3.17, 0.3, 0.045),
                (4.3, 0.26, 0.035),
                (5.6, 0.2, 0.03),
            ] {
                let tone = 1. / (1. + (hz * ratio / (420. * d.hard)).powi(2));
                let level = level * (0.25 + 1.1 * tone);
                let pan = width * d.key.next();
                d.spectrum.add(hz * ratio, level, life * decay, pan, 0.);
                let twin = hz * ratio * cents(2. + 7. * motion);
                d.spectrum.add(twin, 0.3 * level, life * decay, -pan, 0.05);
            }
            (d.rise, d.release, d.gain) = (0.0021, 0.9, 0.077);
            d.click = touch(330. * d.hard, 0.7, 0.8 * d.hard, 0.011);
            d.bend = (13. * n.v * n.v, 0.06);
            d.slides = true;
        }
    }
}

pub(crate) struct Plucked {
    gesture: Gesture,
    ring: Ring,
    operators: Option<Operators>,
    noise: Noise,
    click: Burst,
    stop: Burst,
    // The second string of a course gets a click of its own.
    again: u32,
    second: f32,
    gate: u32,
    bend: f32,
    bend_keep: f32,
    slides: bool,
    vibrato: f32,
    vibrato_speed: f32,
    depth: f32,
    opening: f32,
    opening_keep: f32,
    tremolo: f32,
    tremolo_speed: f32,
    sway: f32,
    drive: f32,
    skew: f32,
    center: [f32; 2],
    leak: f32,
    mono: bool,
}

impl Plucked {
    pub fn play(n: &Note) -> (Driver, f32, f32, f32) {
        use Sound::*;
        let mut d = Design::new(n);
        match n.sound {
            s if s.within(Nylon, Distortion) => guitars(n, &mut d),
            s if s.within(Banjo, Pizzicato) => plucked(n, &mut d),
            s if s.within(Harpsichord, Toy) => keyboards(n, &mut d),
            s if s.within(Upright, Slap) => basses(n, &mut d),
            _ => mallets(n, &mut d),
        }
        // A connected note is reached by the hand that is already holding the
        // string: it slides there, with little left of the attack.
        let tied = d.slides && n.glide != 0.;
        if tied {
            d.bend = (100. * n.glide, 0.02);
            d.click.level *= 0.3;
            d.rise = d.rise.max(0.006);
        }
        // While the late strings wait, a slide turns the first one further.
        let turned = (cents(d.bend.0) - 1.) * d.bend.1 * (1. - (-d.delay / d.bend.1).exp());
        for p in &mut d.spectrum.list[..d.spectrum.count] {
            if p.late {
                p.phase += p.hz * turned;
            }
        }
        let scale = if d.operators.is_some() {
            1.
        } else {
            d.spectrum.loudness().recip()
        };
        let block = CHUNK as f32;
        let mono = d.operators.is_none()
            && d.spectrum.list[..d.spectrum.count]
                .iter()
                .all(|p| p.pan == 0.);
        let (cents_deep, speed, onset) = d.vibrato;
        let chunks = |seconds: f32| (seconds * n.rate / block) as u32;
        let model = Self {
            gesture: n.gesture,
            ring: Ring::new(&mut d.spectrum, scale, d.delay, n),
            operators: d.operators,
            noise: d.stroke,
            click: Burst::new(d.click, n.elapsed, n.rate),
            stop: Burst::new(d.stop, 0., n.rate),
            again: if d.delay > n.elapsed && d.click.level > 0. {
                chunks(d.delay - n.elapsed) + 1
            } else {
                0
            },
            second: 0.7 * d.click.level,
            gate: chunks(n.gate) + 1,
            bend: (cents(d.bend.0) - 1.) * (-n.elapsed / d.bend.1).exp(),
            bend_keep: pole(d.bend.1, n.rate / block),
            slides: d.slides,
            vibrato: (speed * n.elapsed).fract(),
            vibrato_speed: speed * block / n.rate,
            depth: cents(cents_deep) - 1.,
            opening: (-n.elapsed / onset).exp(),
            opening_keep: pole(onset, n.rate / block),
            tremolo: (d.tremolo.1 * n.elapsed).fract(),
            tremolo_speed: d.tremolo.1 / n.rate,
            sway: d.tremolo.0,
            drive: d.drive,
            skew: d.skew,
            center: [0.; 2],
            leak: 1. - pole(0.012, n.rate),
            mono,
        };
        let force = n.v * (0.66 + 0.4 * n.v);
        (Driver::Plucked(model), d.rise, d.release, d.gain * force)
    }

    // Deviation of the pitch, constant over a chunk of less than a millisecond.
    fn pitch(&mut self, pressure: &mut Chunk) -> f32 {
        let mut ratio = 1.;
        if self.slides && self.gesture.present() {
            for x in pressure {
                (ratio, *x) = self.gesture.tick();
            }
        } else {
            let open = 1. - self.opening;
            ratio += self.depth * open * sine(self.vibrato);
            self.vibrato = (self.vibrato + self.vibrato_speed).fract();
            self.opening *= self.opening_keep;
        }
        ratio *= 1. + self.bend;
        self.bend *= self.bend_keep;
        if self.bend.abs() < 1e-6 {
            self.bend = 0.;
        }
        ratio - 1.
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        let mut pressure = [1.; CHUNK];
        let shift = self.pitch(&mut pressure);
        self.ring.render(shift, left, right);
        if let Some(operators) = &mut self.operators {
            operators.render(left, right);
        }
        if self.again > 0 {
            self.again -= 1;
            if self.again == 0 {
                self.click.level += self.second;
            }
        }
        if self.click.level > QUIET {
            self.click.render(&mut self.noise, left, right);
        }
        if self.gate > 0 {
            self.gate -= 1;
        } else if self.stop.level > QUIET {
            self.stop.render(&mut self.noise, left, right);
        }
        if self.drive > 0. {
            self.pickup(0, left);
            if self.mono {
                *right = *left;
            } else {
                self.pickup(1, right);
            }
        }
        if self.sway > 0. {
            for (l, r) in left.iter_mut().zip(right.iter_mut()) {
                self.tremolo += self.tremolo_speed;
                let wave = 1. - self.sway * (0.5 - 0.5 * sine(self.tremolo + 0.25));
                *l *= wave;
                *r *= wave;
            }
            self.tremolo = self.tremolo.fract();
        }
        if self.slides && self.gesture.present() {
            for ((l, r), p) in left.iter_mut().zip(right.iter_mut()).zip(pressure) {
                *l *= p;
                *r *= p;
            }
        }
    }

    // The signal grows faster on the side where the metal nears the pickup.
    // The slow part of the asymmetry does not pass the output capacitor.
    fn pickup(&mut self, side: usize, bus: &mut Chunk) {
        let level = 1. / self.drive;
        let mut center = self.center[side];
        for x in bus {
            let near = *x * self.drive;
            let y = 2. * saturate(0.5 * near / (1. - self.skew * near.clamp(-1., 1.)));
            center += self.leak * (y - center);
            *x = (y - center) * level;
        }
        self.center[side] = center;
    }
}

// How much of the common wooden body answers each instrument.
pub fn board(sound: Sound) -> f32 {
    use Sound::*;
    match sound {
        Honkytonk => 0.2,
        Harpsichord | Harp | Dulcimer => 0.14,
        Nylon | Steel | Twelve | Mandolin | Koto | Oud | Upright | Sitar => 0.1,
        Ukulele | Banjo | Pizzicato | Toy | Celesta => 0.12,
        _ => 0.,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{init, note, ENGINE, SOUNDS};

    // Lowest and highest notes of src/music/catalog.ts, from the nylon guitar.
    const RANGES: [(u32, u32); 36] = [
        (40, 88),
        (40, 88),
        (40, 88),
        (40, 90),
        (40, 90),
        (38, 90),
        (36, 90),
        (48, 90),
        (55, 96),
        (60, 93),
        (24, 103),
        (48, 86),
        (50, 91),
        (40, 81),
        (48, 93),
        (28, 96),
        (29, 89),
        (36, 96),
        (21, 108),
        (33, 96),
        (28, 103),
        (60, 100),
        (24, 62),
        (24, 62),
        (24, 62),
        (24, 62),
        (55, 93),
        (36, 96),
        (48, 96),
        (60, 108),
        (72, 108),
        (55, 108),
        (60, 103),
        (55, 84),
        (52, 93),
        (33, 60),
    ];

    fn sounds() -> impl Iterator<Item = (u32, Sound, [u32; 3])> {
        RANGES.iter().enumerate().map(|(i, (low, high))| {
            let id = Sound::Nylon as usize + i;
            (id as u32, SOUNDS[id], [*low, (low + high) / 2, *high])
        })
    }

    // Left and right, one after the other in each block.
    fn listen(seconds: f32, rate: f32) -> Vec<f32> {
        let mut out = vec![];
        for _ in 0..(seconds * rate / 128.) as usize {
            ENGINE.with(|state| {
                let mut e = state.borrow_mut();
                e.render(128);
                out.extend((0..128).map(|i| 0.5 * (e.output[i] + e.output[128 + i])));
            });
        }
        out
    }

    // Deviation in cents, from the advance of the phase between two windows.
    fn mistuning(x: &[f32], hz: f32, rate: f32) -> f32 {
        let size = (0.2 * rate) as usize;
        let hop = size / 2;
        let turn = std::f64::consts::TAU * hz as f64 / rate as f64;
        let phase = |at: usize| {
            let (mut re, mut im) = (0., 0.);
            for i in 0..size {
                let window = 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / size as f64).cos();
                let (s, c) = (turn * (at + i) as f64).sin_cos();
                re += window * c * x[at + i] as f64;
                im -= window * s * x[at + i] as f64;
            }
            im.atan2(re)
        };
        let start = (0.06 * rate) as usize;
        let tau = std::f64::consts::TAU;
        let drift = (phase(start + hop) - phase(start) + 0.5 * tau).rem_euclid(tau) - 0.5 * tau;
        (1200. * (1. + drift / (turn * hop as f64)).log2()) as f32
    }

    #[test]
    fn notes_are_in_tune_at_every_register_and_rate() {
        for rate in [44100., 96000.] {
            for (id, sound, pitches) in sounds() {
                for midi in pitches {
                    init(rate);
                    note(id, midi, 0.8, 0.6, 0., 0., 713, 0.5, 0.5, 0.5, 0.);
                    // The ear builds the note of a chime from its octave, and
                    // a small speaker hardly gives back the lowest notes.
                    let heard = match sound {
                        Sound::Tubular | Sound::Crunch | Sound::Distortion => 2.,
                        _ => 1.,
                    };
                    let hz = heard * 440. * ((midi as f32 - 69.) / 12.).exp2();
                    let off = mistuning(&listen(0.5, rate), hz, rate);
                    assert!(off.abs() < 6., "{sound:?} {midi} {rate}: {off} cents");
                }
            }
        }
    }

    // The two strings of a course, or the players of a desk, must not add up on
    // one key and cancel on the next.
    #[test]
    fn the_loudness_of_a_course_does_not_depend_on_the_key() {
        for (id, sound, [low, _, high]) in sounds() {
            if !matches!(
                sound,
                Sound::Pizzicato | Sound::Oud | Sound::Mandolin | Sound::Twelve
            ) {
                continue;
            }
            for (motion, glide) in [(0., 0.), (0.5, 0.), (1., 0.), (0.5, -2.), (0.5, 1.)] {
                let level = |midi| {
                    let strokes = (1..=4).map(|seed: u32| {
                        init(44100.);
                        let seed = seed.wrapping_mul(2654435761);
                        note(id, midi, 0.8, 0.5, 0., glide, seed, 0.5, 0.5, 0.5, motion);
                        let power: f32 = listen(0.5, 44100.).iter().map(|x| x * x).sum();
                        power
                    });
                    10. * strokes.sum::<f32>().log10()
                };
                let levels: Vec<f32> = (low..=high).map(level).collect();
                for (i, pair) in levels.windows(2).enumerate() {
                    let step = (pair[1] - pair[0]).abs();
                    let midi = low + 1 + i as u32;
                    assert!(step < 2., "{sound:?} {midi} {motion} {glide}: {step} dB");
                }
            }
        }
    }

    #[test]
    fn a_loud_note_keeps_its_headroom_and_ends_in_silence() {
        for (id, sound, pitches) in sounds() {
            for midi in pitches {
                init(48000.);
                note(id, midi, 1., 0.3, 0., 0., 90317, 0.5, 0.5, 0.5, 0.5);
                let x = listen(9., 48000.);
                let peak = x.iter().fold(0., |top: f32, x| top.max(x.abs()));
                assert!((0.05..1.).contains(&peak), "{sound:?} {midi}: {peak}");
                assert!(
                    x[x.len() - 4800..].iter().all(|x| x.abs() < 1e-6),
                    "{sound:?}"
                );
            }
        }
    }

    #[test]
    fn touch_and_motion_change_every_sound() {
        for (id, sound, [_, midi, _]) in sounds() {
            let render = |touch, motion| {
                init(44100.);
                note(id, midi, 0.8, 0.4, 0., 0., 5511, 0.5, 0.5, touch, motion);
                listen(0.6, 44100.)
            };
            for (a, b) in [
                (render(0., 0.5), render(1., 0.5)),
                (render(0.5, 0.), render(0.5, 1.)),
            ] {
                let power: f32 = a.iter().chain(&b).map(|x| x * x).sum();
                let change: f32 = a.iter().zip(&b).map(|(a, b)| (a - b).powi(2)).sum();
                assert!(change > 0.001 * power, "{sound:?} {}", change / power);
            }
        }
    }

    #[test]
    fn a_connected_note_slides_from_the_previous_one() {
        let start = |glide| {
            init(44100.);
            note(
                Sound::Fretless as u32,
                45,
                0.8,
                0.5,
                0.,
                glide,
                77,
                0.5,
                0.5,
                0.5,
                0.,
            );
            listen(0.5, 44100.)
        };
        let (tied, free) = (start(-4.), start(0.));
        let gap = |from: usize| -> f32 {
            let pairs = tied[from..from + 2000].iter().zip(&free[from..]);
            pairs.map(|(a, b)| (a - b).powi(2)).sum()
        };
        assert!(gap(0) > 1.);
        assert!(mistuning(&tied, 110., 44100.).abs() < 25.);
    }

    #[test]
    fn a_model_fits_in_the_slab() {
        assert!(size_of::<Plucked>() <= size_of::<crate::mallet::Mallet>());
    }
}
