//! Two organs: the wind of a church and the wheels of a gospel choir.
use super::osc::Stack;
use super::{ease, fall, Key, Lanes};
use crate::math::{saturate, settle, sine, sines, step, Chunk, Filter, CHUNK};
use crate::simd::F4;
use crate::{Note, Sound};

// Eight ranks of flue pipes, each one a few cents from the others. Large pipes
// speak late. In all of them the overtones settle before the fundamental.
pub struct Church {
    ranks: Stack<2>,
    levels: [[F4; 2]; PARTIALS],
    // How far each pipe still is from its full speech, and the pace of it.
    silence: [F4; 2],
    pace: [F4; 2],
    chiff: Filter,
}
const PARTIALS: usize = 7;
// Interval, level and brightness of the bourdon, two principals, the octave,
// the quint, the fifteenth and the two ranks of the mixture.
const RANKS: [(f32, f32, f32); 8] = [
    (0.5, 0.3, 0.12),
    (1., 0.6, 0.6),
    (1., 0.34, 0.25),
    (2., 0.42, 0.55),
    (3., 0.15, 0.45),
    (4., 0.3, 0.55),
    (6., 0.19, 0.45),
    (8., 0.2, 0.45),
];
impl Church {
    pub fn new(key: &mut Key) -> Self {
        // A stronger touch draws the upper stops.
        let drawn = |i: usize| match i {
            0..=2 => 1.,
            3..=5 => 0.45 + 0.75 * key.energy,
            _ => 0.1 + 1.45 * key.energy,
        };
        let mut lanes = [(0., 0., 0.); 8];
        let (mut pace, mut silence) = ([0.; 8], [0.; 8]);
        let mut levels = [[0.; 8]; PARTIALS];
        for (i, (mut ratio, level, bright)) in RANKS.into_iter().enumerate() {
            // A mixture stays in the same bright octaves under the whole
            // keyboard, and breaks back before its pipes become too small.
            while i > 5 && key.hz * ratio < 1500. {
                ratio *= 2.;
            }
            while key.hz * ratio > 5600. {
                ratio *= 0.5;
            }
            let hz = key.hz * ratio;
            let detune = if i == 1 {
                0.
            } else {
                key.noise.next() * (0.5 + 2.6 * key.motion)
            };
            // The pipes stand in turn on the two sides of the case.
            let pan = [0., -0.35, 0.45, 0.5, -0.5, -0.6, 0.6, -0.4][i];
            lanes[i] = (ratio * crate::math::cents(detune), level * drawn(i), pan);
            let speech = 0.012 + 5.2 / (hz + 60.);
            pace[i] = (-(CHUNK as f32) / (speech * key.rate)).exp();
            silence[i] = fall(key.elapsed, speech);
            for (h, levels) in levels.iter_mut().enumerate() {
                let order = (h + 1) as f32;
                let audible = ((0.45 - hz * order / key.rate) * 20.).clamp(0., 1.);
                levels[i] = audible * bright.powi(h as i32) / (1. + 0.12 * (h * h) as f32);
            }
        }
        let pair = |x: [f32; 8]| [F4::load(&x), F4::load(&x[4..])];
        Self {
            ranks: Stack::new(key, 1., &lanes),
            levels: levels.map(pair),
            silence: pair(silence),
            pace: pair(pace),
            chiff: Filter::new((key.hz * 3.1).clamp(500., 6500.), 1.8, key.rate),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        // The bellows sag and recover. More motion also engages the tremulant.
        let shake = 0.09 * ease((key.motion - 0.55) * 2.6);
        let wind = |k: &Key, t: f32| {
            let slow = 0.6 * sine(t * 0.31 + k.sway) + 0.4 * sine(t * 0.83);
            slow * (0.008 + 0.03 * k.motion) + shake * sine(t * 4.7)
        };
        key.tune(|k, t| {
            // Released, the closing pallet starves the pipes.
            wind(k, t) - 0.12 * (1. - fall(t - k.end, 0.5)) + k.slide(t, 0.012)
        });
        let blow = key.line(|t| 1. + 1.6 * wind(key, t));
        let from = self.silence;
        let to = [0, 1].map(|k| settle(from[k] * self.pace[k]));
        let slope = [0, 1].map(|k| (to[k] - from[k]) * F4::splat(1. / CHUNK as f32));
        self.silence = to;
        let (levels, one) = (&self.levels, F4::splat(1.));
        self.ranks.render(&key.pitch, left, right, |i, k, p, _| {
            let silence = from[k] + slope[k] * F4::splat(i as f32);
            // Every harmonic comes from the two before it.
            let first = sines(p);
            let twice = sines(p + F4::splat(0.25)) * F4::splat(2.);
            let (mut before, mut now) = (first, twice * first);
            let mut upper = levels[1][k] * now;
            for level in &levels[2..] {
                (before, now) = (now, twice * now - before);
                upper = upper + level[k] * now;
            }
            let full = one - silence;
            full * (levels[0][k] * first + upper * (one + F4::splat(2.2) * silence))
        });
        let hiss = key.line(|t| 0.012 + 0.34 * key.energy * fall(t, 0.022) * (1. - fall(t, 0.004)));
        for i in 0..CHUNK {
            let air = self.chiff.tick(key.noise.next()).1 * hiss[i];
            left[i] = left[i] * blow[i] + air;
            right[i] = right[i] * blow[i] + 0.7 * air;
        }
    }
}

// Nine drawbars, the percussion on the third harmonic and two neighbours that
// leak from the wheels nearby. The contacts of a key never close together.
pub struct Gospel {
    wheels: Stack<3>,
    contacts: [f32; 12],
    closed: [Lanes; 3],
    click: Filter,
}
const WHEELS: [(f32, f32); 12] = [
    (0.5, 0.5),
    (1.4983, 0.26),
    (1., 0.75),
    (2., 0.4),
    (2.9966, 0.2),
    (4., 0.21),
    (5.0397, 0.07),
    (5.9932, 0.09),
    (8., 0.2),
    (2.9966, 0.62),
    (1.0595, 0.007),
    (1.8877, 0.007),
];
const PERCUSSION: usize = 9;
impl Gospel {
    pub fn new(key: &mut Key) -> Self {
        let voices: [_; 12] = std::array::from_fn(|i| {
            let (mut ratio, level) = WHEELS[i];
            // The generator ends at the 91st wheel and repeats its top octave.
            while key.hz * ratio > 5930. {
                ratio *= 0.5;
            }
            let pull = if ratio > 1.7 {
                0.3 + 1.25 * key.energy
            } else {
                1.
            };
            (ratio, level * pull, 0.)
        });
        Self {
            wheels: Stack::new(key, 1., &voices),
            closed: Default::default(),
            contacts: std::array::from_fn(|_| 0.0035 * key.noise.next().abs()),
            click: Filter::new(2700., 0.9, key.rate),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.012));
        let contacts = &self.contacts;
        let mut from = 0;
        let closed = self.closed.each_mut().map(|lanes| {
            let first = from;
            from += 4;
            lanes.follow(key, |t| {
                F4::new(std::array::from_fn(|i| {
                    let lane = first + i;
                    let on = if t >= contacts[lane] { 1. } else { 0. };
                    if lane == PERCUSSION {
                        // Only a detached note finds the percussion charged.
                        on * fall(t, 0.21) * if key.tied { 0. } else { 0.5 + key.touch }
                    } else {
                        on
                    }
                }))
            })
        });
        self.wheels.render(&key.pitch, left, right, |i, k, p, _| {
            sines(p) * closed[k][i]
        });
        let click = key.line(|t| {
            let up = if t >= key.end {
                fall(t - key.end, 0.003)
            } else {
                0.
            };
            (0.2 + 0.5 * key.energy) * (fall(t, 0.0035) + 0.7 * up)
        });
        for i in 0..CHUNK {
            if click[i] > 0.0001 {
                left[i] += self.click.tick(key.noise.next()).1 * click[i];
            }
        }
        *right = *left;
    }
}

// The amplifier and the turning speakers, shared by all the keys: a chord
// drives the valves harder than a note and spins as one.
pub struct Rotary {
    on: bool,
    rate: f32,
    capacitor: Filter,
    split: Filter,
    // The horn moves towards the microphones and away from them.
    path: Box<[f32]>,
    cursor: usize,
    horn: f32,
    drum: f32,
    fast: f32,
    speed: f32,
    depth: f32,
    // Samples of digital silence before the speaker is considered still.
    quiet: u32,
}
impl Rotary {
    pub fn new(rate: f32) -> Self {
        Self {
            on: false,
            rate,
            capacitor: Filter::capacitor(rate),
            split: Filter::new(800., 0.6, rate),
            path: vec![0.; (rate * 0.002) as usize + 4].into_boxed_slice(),
            cursor: 0,
            horn: 0.,
            drum: 0.,
            fast: 0.,
            speed: 0.,
            depth: 0.,
            quiet: u32::MAX,
        }
    }
    pub fn select(&mut self, n: &Note) {
        self.on = n.sound == Sound::Gospel;
        // A pedal, not a knob: below the middle the horns turn slowly.
        self.fast = 0.72 + 5.9 * ease((n.motion - 0.3) * 5.);
        self.depth = 0.35 + 0.65 * n.motion;
        if self.speed == 0. {
            self.speed = self.fast;
        }
    }
    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        if !self.on {
            return;
        }
        let inertia = 1. / (0.7 * self.rate);
        let size = self.path.len();
        let rest = saturate(BIAS);
        for (l, r) in left.iter_mut().zip(right) {
            self.speed += (self.fast - self.speed) * inertia;
            let horn = step(&mut self.horn, self.speed / self.rate);
            let drum = step(&mut self.drum, 0.84 * self.speed / self.rate);
            if *l != 0. {
                self.quiet = 0;
            } else if self.quiet as f32 > 0.4 * self.rate {
                // The motors go on, but nothing is left to be heard, and the
                // filters would never quite reach zero by themselves.
                if self.quiet != u32::MAX {
                    self.quiet = u32::MAX;
                    self.path.fill(0.);
                    self.capacitor = Filter::capacitor(self.rate);
                    self.split = Filter::new(800., 0.6, self.rate);
                }
                continue;
            } else {
                self.quiet += 1;
            }
            let valve = saturate(*l * DRIVE + BIAS) - rest;
            let (low, band, high) = self.split.tick(self.capacitor.tick(valve).2);
            self.path[self.cursor] = high + band;
            let ear = |side: f32| {
                let near = sine(horn + side);
                let delay = self.rate * 0.00095 * (1. - 0.6 * self.depth * near);
                let whole = delay as usize;
                let part = delay - whole as f32;
                let tap = |k: usize| {
                    let at = self.cursor + size + 1 - whole - k;
                    self.path[if at >= size { at - size } else { at }]
                };
                // A cubic through four samples: a line between two of them
                // would dull the treble in time with the motion.
                let (a, b, c, d) = (tap(0), tap(1), tap(2), tap(3));
                let slope = 0.5 * (c - a);
                let (rise, bend) = (c - b, 0.5 * (d - b));
                let curve = 3. * rise - 2. * slope - bend;
                let cubic = slope + bend - 2. * rise;
                let treble = b + part * (slope + part * (curve + part * cubic));
                let bass = low * (1. + 0.22 * self.depth * sine(drum - side));
                (bass + treble * (1. + 0.42 * self.depth * near)) / DRIVE
            };
            (*l, *r) = (ear(0.), ear(0.31));
            self.cursor += 1;
            if self.cursor == size {
                self.cursor = 0;
            }
        }
    }
}
// The valves are not centred: the even harmonics are part of the growl.
const DRIVE: f32 = 9.;
const BIAS: f32 = 0.25;
