//! Slow synthesizers that breathe behind the other parts.
use super::osc::{saws, Stack, Steep};
use super::{ease, fall, Key, Lanes};
use crate::math::{sine, sines, Bank, Chunk, Filter};
use crate::simd::F4;
use std::f32::consts::TAU;

// The divide-down saws of a string machine, at two octaves, through three
// delay lines. Each line is swept by a slow and a fast wave, a third of a turn
// away from the others: the whole keyboard shimmers as one.
pub struct Synthstrings {
    lines: Stack<2>,
    shape: Bank,
    thin: [f32; 2],
}
impl Synthstrings {
    pub fn new(key: &mut Key) -> Self {
        let four = 0.2 + 0.36 * key.touch;
        let voices = [
            (1., 0.4, -0.8),
            (1., 0.4, 0.),
            (1., 0.4, 0.8),
            (0.5, 0.1, 0.),
            (2., four, 0.8),
            (2., four, -0.8),
            (2., four, 0.),
            (1., 0., 0.),
        ];
        let high = Filter::new(210. + 0.25 * key.hz, 0.6, key.rate);
        let low = Filter::new((3300. + key.hz) * key.open(2.8), 0.62, key.rate);
        Self {
            lines: Stack::new(key, 1., &voices),
            shape: Bank::new([high, high, low, low]),
            thin: [0.; 2],
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.05));
        // A moving delay shifts the pitch by its speed: milliseconds become
        // cents, and every partial of the chord bends together.
        let t = key.time();
        let depth = 0.35 + 1.3 * key.motion;
        let bend = |line: f32| {
            let slow = 0.00062 * 0.61 * sine(t * 0.61 + line / 3. + 0.25);
            let fast = 0.000052 * 5.9 * sine(t * 5.9 + line / 3. + 0.25);
            1. - TAU * depth * (slow + fast)
        };
        let (a, b, c) = (bend(0.), bend(1.), bend(2.));
        self.lines.detune(0, F4::new([a, b, c, 0.5]));
        self.lines.detune(1, F4::new([2. * a, 2. * b, 2. * c, 1.]));
        self.lines
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        // The highpass in the first lanes feeds the lowpass in the others.
        for (l, r) in left.iter_mut().zip(right) {
            let input = F4::new([*l, *r, self.thin[0], self.thin[1]]);
            let (low, _, high) = self.shape.tick(input);
            self.thin = [high.first(), high.second()];
            (*l, *r) = (low.third(), low.fourth());
        }
    }
}

// Wet fingers on glasses: every partial swells and flutters on its own, while
// a few inharmonic splinters ring at the first touch.
pub struct Glass {
    partials: Stack<3>,
    swells: [Lanes; 3],
    ratios: [f32; 12],
}
// Interval, level, seconds to rise, seconds to fall. No fall: it is held.
const GLASS: [(f32, f32, f32, f32); 12] = [
    (1., 0.85, 0.05, 0.),
    (1.0018, 0.4, 0.4, 0.),
    (2., 0.42, 0.16, 0.),
    (2.0035, 0.28, 0.6, 0.),
    (3.004, 0.22, 0.5, 0.),
    (4.012, 0.24, 0.9, 0.),
    (6.02, 0.16, 0.7, 0.),
    (8.05, 0.13, 1.1, 0.),
    (2.76, 0.24, 0.001, 0.55),
    (5.404, 0.28, 0.001, 0.42),
    (8.93, 0.23, 0.001, 0.3),
    (13.34, 0.16, 0.001, 0.2),
];
impl Glass {
    pub fn new(key: &mut Key) -> Self {
        let ratios = GLASS.map(|(ratio, ..)| ratio);
        let voices = GLASS.map(|(ratio, level, ..)| {
            let hz = key.hz * ratio;
            let audible = ((0.45 - hz / key.rate) * 20.).clamp(0., 1.);
            let bright = if ratio < 1.5 { 1. } else { key.open(2.4) };
            let soft = 1. / (1. + (hz / 7500.).powi(2));
            let pan = 0.7 * key.noise.next() * if ratio < 1.5 { 0.3 } else { 1. };
            (ratio, level * audible * bright * soft, pan)
        });
        Self {
            partials: Stack::new(key, 1., &voices),
            swells: Default::default(),
            ratios,
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.06) + k.vibrato(t, 4.3, 0.05 * k.motion, 0.6));
        let flutter = 0.06 + 0.5 * key.motion;
        let ratios = &self.ratios;
        let mut from = 0;
        let swell = self.swells.each_mut().map(|lanes| {
            let first = from;
            from += 4;
            lanes.follow(key, |t| {
                F4::new(std::array::from_fn(|i| {
                    let (_, _, rise, decay) = GLASS[first + i];
                    if decay > 0. {
                        return fall(t, decay);
                    }
                    let speed = 0.7 + 1.9 * (ratios[first + i] * 7.31).fract();
                    let wave = sine(t * speed + key.sway + 0.31 * i as f32);
                    (1. - fall(t, rise)) * (1. - flutter * (0.5 + 0.5 * wave))
                }))
            })
        });
        self.partials
            .render(&key.pitch, left, right, |i, k, p, _| sines(p) * swell[k][i]);
    }
}

// A resonant filter that travels over the whole bed of saws and comes back,
// with two notches walking the other way.
pub struct Sweep {
    saws: Stack<2>,
    tone: Steep,
    notches: Bank,
    first: [f32; 2],
}
impl Sweep {
    pub fn new(key: &mut Key) -> Self {
        let voices = [
            (1., 0.55, 0.),
            (1.0062, 0.36, -0.85),
            (0.9941, 0.36, 0.85),
            (1.0029, 0.32, 0.5),
            (0.9968, 0.32, -0.5),
            (0.5008, 0.2, 0.2),
            (0.4994, 0.2, -0.2),
            (2.004, 0.14, 0.),
        ];
        Self {
            saws: Stack::new(key, 1., &voices),
            tone: Steep::new(),
            notches: Bank::new([Filter::new(1000., 1., key.rate); 4]),
            first: [0.; 2],
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.06));
        self.saws
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        // It starts on the way up, so that a short chord is not a dark one.
        let turn = 0.11 + key.time() * (0.1 + 0.16 * key.motion);
        let height = 0.5 - 0.5 * sine(turn + 0.25);
        let travel = (1.5 + 2.9 * key.motion) * height + 2.2 * (key.touch - 0.5);
        let cutoff = (330. + 1.1 * key.hz) * travel.exp2();
        self.tone
            .render(cutoff, 1.5 + 1.5 * key.motion, key.rate, left, right);
        let notch = |spread: f32| {
            let hz = (420. + 0.8 * key.hz) * (2.6 * (1. - height) + spread).exp2();
            Filter::new(hz, 0.9, key.rate)
        };
        let depth = F4::splat((0.4 + 0.5 * key.motion) / 0.9);
        self.notches
            .tune([notch(0.), notch(0.25), notch(1.5), notch(1.8)]);
        for (l, r) in left.iter_mut().zip(right) {
            let x = F4::new([*l, *r, self.first[0], self.first[1]]);
            let y = x - self.notches.tick(x).1 * depth;
            self.first = [y.first(), y.second()];
            (*l, *r) = (y.third(), y.fourth());
        }
    }
}

// A chorus of saws speaking through four formants, one mouth on each side.
// The vowel opens with the note, then wanders between "ah" and "ee".
pub struct Vox {
    saws: Stack<1>,
    mouths: [Bank; 2],
}
// Centre and level of the formants of "oh", "ah" and "ee".
const VOWELS: [[(f32, f32); 4]; 3] = [
    [(430., 1.), (820., 0.55), (2500., 0.1), (3300., 0.08)],
    [(740., 1.), (1180., 0.75), (2700., 0.26), (3500., 0.18)],
    [(330., 1.), (2050., 0.5), (2850., 0.45), (3650., 0.26)],
];
const WIDTHS: [f32; 4] = [5., 8., 13., 14.];
impl Vox {
    pub fn new(key: &mut Key) -> Self {
        let voices = [
            (1., 0.75, 0.),
            (1.0041, 0.38, -0.9),
            (0.9962, 0.38, 0.9),
            (1.0019, 0.26, 0.4),
        ];
        let closed = || Bank::new([Filter::new(1000., 1., key.rate); 4]);
        let mouths = [closed(), closed()];
        Self {
            saws: Stack::new(key, 1., &voices),
            mouths,
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| {
            k.slide(t, 0.06) - 0.3 * fall(t, 0.06) + k.vibrato(t, 5.1, 0.24 * k.motion, 0.35)
        });
        self.saws
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        let t = key.time();
        let breath = 0.05 + 0.12 * fall(t, 0.09) + 0.08 * (1. - key.touch);
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            *l += key.noise.next() * breath;
            *r += key.noise.next() * breath;
        }
        let open = ease(t * 4.5);
        let talk = key.motion * (0.5 - 0.5 * sine(t * 0.27 + 0.25));
        let formant = |i: usize, size: f32| {
            let mix = |f: fn((f32, f32)) -> f32| {
                let [oh, ah, ee] = VOWELS.map(|vowel| f(vowel[i]));
                let vowel = oh + (ah - oh) * open;
                vowel + (ee - vowel) * talk
            };
            // Above the first formant a singer moves it onto the note.
            let hz = mix(|f| f.0) * size;
            let hz = if i == 0 {
                hz.max(key.hz)
            } else {
                hz.max(key.hz * 1.6)
            };
            (hz, mix(|f| f.1))
        };
        let bright = [1., 1., key.open(3.), key.open(3.6)];
        for ((mouth, size), bus) in self
            .mouths
            .iter_mut()
            .zip([0.965, 1.035])
            .zip([left, right])
        {
            let shape: [_; 4] = std::array::from_fn(|i| formant(i, size));
            mouth.tune(std::array::from_fn(|i| {
                Filter::new(shape[i].0, WIDTHS[i], key.rate)
            }));
            // Alternate signs keep the valleys between two resonances shallow.
            let level = F4::new(std::array::from_fn(|i| {
                let sign = if i % 2 == 0 { 1. } else { -1. };
                sign * shape[i].1 * bright[i] / WIDTHS[i]
            }));
            for x in bus {
                let (low, band, _) = mouth.tick(F4::splat(*x));
                let voice = (band * level).sums(low);
                *x = voice.first() + 0.16 * low.first();
            }
        }
    }
}
