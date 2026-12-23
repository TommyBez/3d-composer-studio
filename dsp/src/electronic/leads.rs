//! Lead synthesizers, from a silver box to a theremin.
use super::osc::{chopped, pulses, saws, synced, Diode, Stack, Steep};
use super::{ease, fall, Key, Lanes};
use crate::math::{saturate, sine, sines, Bank, Chunk, Filter, Lowpass, CHUNK};
use crate::simd::F4;

// The highpass that keeps detuned lows from rumbling below the note.
fn trim(hz: f32, rate: f32) -> Bank {
    Bank::new([Filter::new(hz, 0.7, rate); 4])
}
fn lift(filter: &mut Bank, left: &mut Chunk, right: &mut Chunk) {
    for (l, r) in left.iter_mut().zip(right) {
        let high = filter.tick(F4::new([*l, *r, 0., 0.])).2;
        (*l, *r) = (high.first(), high.second());
    }
}

// Seven saws, unevenly spread around the note as on the first digital synth
// that had them, with a thin octave that gives the hand its air.
pub struct Supersaw {
    saws: Stack<2>,
    trim: Bank,
    tone: Lowpass,
}
impl Supersaw {
    pub fn new(key: &mut Key) -> Self {
        let width = 0.045 + 0.24 * key.motion;
        let side = 0.36 + 0.34 * key.motion;
        let voice = |spread: f32, pan| (1. + spread * width, side, pan);
        let voices = [
            (1., 0.9, 0.),
            voice(-0.11, -0.85),
            voice(-0.0629, 0.6),
            voice(-0.0195, -0.35),
            voice(0.0199, 0.35),
            voice(0.0622, -0.6),
            voice(0.1075, 0.85),
            (2.002, 0.16, 0.),
        ];
        Self {
            saws: Stack::new(key, 1., &voices),
            trim: trim(key.hz * 0.8, key.rate),
            tone: Lowpass::new(Filter::new(1000., 0.7, key.rate)),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.034) + k.vibrato(t, 5.2, 0.14 * k.motion, 0.45));
        self.saws
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        lift(&mut self.trim, left, right);
        let opening = 0.72 + 0.5 * fall(key.time(), 0.16);
        let cutoff = (2600. + 4.5 * key.hz) * key.open(3.4) * opening;
        self.tone.tune(Filter::new(cutoff, 0.8, key.rate));
        self.tone.render(left, right);
    }
}

// One saw through the diode ladder. A strong note is an accent: the envelope
// opens further and closes sooner. A connected one slides, without a new
// attack of the filter.
pub struct Acid {
    saw: Stack<1>,
    ladder: Diode,
    accent: f32,
}
impl Acid {
    pub fn new(key: &mut Key) -> Self {
        Self {
            saw: Stack::new(key, 0., &[(1., 2.6, 0.)]),
            ladder: Diode::new(),
            accent: ease((key.velocity - 0.68) * 3.6),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.052));
        self.saw
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        let t = key.time();
        let decay = 0.26 - 0.13 * self.accent;
        let struck = if key.tied { 0.4 } else { 1. };
        let envelope = struck * fall(t, decay) * (2.1 + 1.1 * self.accent);
        // The box tracks the keyboard only a little: high notes speak less.
        let base = 380. * (key.hz / 130.8).sqrt() * (2.3 * (key.touch - 0.5)).exp2();
        let sweep = envelope * (0.55 + 0.9 * key.touch) + 0.14 * sine(t * 0.21) * key.motion;
        let cutoff = (base * sweep.exp2()).max(key.hz * 1.4).min(9000.);
        let squelch = 8. + 7. * key.motion + 1.1 * self.accent;
        self.ladder.render(cutoff, squelch, key.rate, left);
        let drive = 1.3 + 0.9 * self.accent + 0.8 * key.motion;
        let body = key.line(|t| 0.55 + 0.45 * fall(t, 0.9));
        for i in 0..CHUNK {
            left[i] = saturate(left[i] * drive) * body[i];
        }
        *right = *left;
    }
}

// The slave oscillators start high and fall towards the master: the tearing
// vowel follows the envelope while the pitch stays on the note.
pub struct Sync {
    pair: Stack<1>,
    ratio: Lanes,
    tone: Lowpass,
}
impl Sync {
    pub fn new(key: &mut Key) -> Self {
        let apart = 1. + 0.0022 + 0.0024 * key.motion;
        let voices = [(1., 0.75, 0.), (apart, 0.34, -0.8), (1. / apart, 0.34, 0.8)];
        Self {
            pair: Stack::new(key, 0.3, &voices),
            ratio: Lanes::default(),
            tone: Lowpass::new(Filter::new(1000., 0.7, key.rate)),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.04) + k.vibrato(t, 5.6, 0.32 * k.motion, 0.3));
        // A note above a quarter of a low sample rate has room for no ratio but 1.
        let highest = (0.24 * key.rate / key.hz).clamp(1., 7.5);
        let ratio = self.ratio.follow(key, |t| {
            let sweep = (1.1 + 3.1 * key.energy) * fall(t, 0.34);
            let wave = 0.75 * key.motion * sine(t * 0.43 + 0.06) * ease(t * 3.);
            let at = |shift: f32| (1.62 + shift + sweep + wave).clamp(1., highest);
            F4::new([at(0.), at(0.09), at(-0.07), 1.])
        });
        self.pair.render(&key.pitch, left, right, |i, _, p, dx| {
            synced(p, dx, ratio[i])
        });
        let cutoff = (3400. + 3. * key.hz) * key.open(2.6);
        self.tone.tune(Filter::new(cutoff, 0.9, key.rate));
        self.tone.render(left, right);
    }
}

// Saws chopped by a width that never rests, in three octaves, swooping up into
// the note and falling away from it when the key is released.
pub struct Hoover {
    saws: Stack<2>,
    widths: [Lanes; 2],
    trim: Bank,
    tone: Lowpass,
}
impl Hoover {
    pub fn new(key: &mut Key) -> Self {
        let wide = 0.0045 + 0.009 * key.motion;
        let voices = [
            (1., 0.8, 0.),
            (1. + wide, 0.45, -0.8),
            (1. - wide, 0.45, 0.8),
            (2. + wide, 0.26, 0.5),
            (0.5, 0.3, 0.),
            (0.5 + 0.4 * wide, 0.22, 0.6),
            (0.5 - 0.4 * wide, 0.22, -0.6),
            (2. - wide, 0.26, -0.5),
        ];
        Self {
            saws: Stack::new(key, 1., &voices),
            widths: Default::default(),
            trim: trim((key.hz * 0.4).max(45.), key.rate),
            tone: Lowpass::new(Filter::new(1000., 0.7, key.rate)),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| {
            let swoop = if k.tied || k.gesture.present() {
                0.
            } else {
                (-3.2 - 5. * k.motion) * fall(t, 0.032) + 0.5 * k.motion * fall(t, 0.13)
            };
            let drop = 9. * k.motion * (1. - fall(t - k.end, 0.26));
            swoop - drop + k.slide(t, 0.06)
        });
        let depth = 0.09 + 0.23 * key.motion;
        let [low, high] = &mut self.widths;
        let width = [(low, 0.), (high, 0.37)].map(|(lanes, shift)| {
            lanes.follow(key, |t| {
                let lane = |i: f32| t * (5.3 + 0.41 * i) + shift + 0.27 * i;
                let turn = F4::new([lane(0.), lane(1.), lane(2.), lane(3.)]);
                F4::splat(0.56) + F4::splat(depth) * sines(turn)
            })
        });
        self.saws.render(&key.pitch, left, right, |i, k, p, dx| {
            chopped(p, dx, width[k][i])
        });
        lift(&mut self.trim, left, right);
        let cutoff = (2300. + 4. * key.hz) * key.open(3.);
        self.tone.tune(Filter::new(cutoff, 1.25, key.rate));
        self.tone.render(left, right);
        for side in [left, right] {
            for x in side {
                *x = saturate(*x * 1.3);
            }
        }
    }
}

// The two pulses, the stepped triangle and the noise of a console. Everything
// but the pitch moves in frames of a sixtieth of a second and in sixteen steps.
pub struct Chip {
    channels: Stack<1>,
    volume: Lanes,
    hold: f32,
    beat: f32,
}
const FRAMES: f32 = 60.;
impl Chip {
    pub fn new(key: &mut Key) -> Self {
        let voices = [
            (1., 0.44, 0.),
            (2., 0.12 + 0.2 * key.motion, 0.35),
            (1., 0.5, 0.),
        ];
        Self {
            channels: Stack::new(key, 0., &voices),
            volume: Lanes::default(),
            hold: 0.,
            beat: 0.,
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        let frame = (key.time() * FRAMES).floor();
        key.tune(|k, t| {
            let frame = (t * FRAMES).floor();
            let blip = if frame < 1. && !k.tied { 12. } else { 0. };
            blip + k.slide(frame / FRAMES, 0.03)
                + k.vibrato(frame / FRAMES, 7.5, 0.5 * k.motion, 0.16)
        });
        // The second channel runs up and down the octave, two frames a step.
        let octave = if frame as u32 % 4 < 2 { 2. } else { 1. };
        self.channels.detune(0, F4::new([1., octave, 1., 1.]));
        // A square opens the note, then a thinner pulse takes over.
        let duty = if frame < 2. {
            0.5
        } else if key.touch > 0.72 {
            0.125
        } else {
            0.25
        };
        let duty = F4::new([duty, 0.25, 0.5, 0.5]);
        let step = |t: f32, floor: f32, frames: f32| {
            let frame = (t * FRAMES).floor();
            (15. * (floor + (1. - floor) * fall(frame, frames))).round() / 15.
        };
        let volume = self.volume.follow(key, |t| {
            F4::new([
                step(t, 0.42 + 0.3 * key.touch, 9.),
                step(t, 0.2, 14.),
                1.,
                0.,
            ])
        });
        // The triangle climbs in sixteen stairs. The difference from a smooth
        // one is a small saw, drawn only while its edges can be band-limited.
        let ramp = 32. * key.hz / key.rate;
        let stairs = F4::splat(((0.25 - ramp) * 20.).clamp(0., 1.) / 16.);
        let kind = F4::new([0., 0., 1., 0.]);
        let (one, two, many) = (F4::splat(1.), F4::splat(2.), F4::splat(32.));
        self.channels
            .render(&key.pitch, left, right, |i, _, p, dx| {
                let pulse = pulses(p, dx, duty);
                let slope = p - F4::splat(0.5);
                let smooth = one - F4::splat(4.) * slope.abs();
                let fine = p * many - (p * many).floor();
                let side = (slope * F4::splat(-1e9)).max(F4::splat(-1.)).min(one);
                let stair = saws(fine, (dx * many).min(F4::splat(0.25)));
                let triangle = two * (smooth * F4::splat(0.5) - stairs * side * stair);
                (pulse + (triangle - pulse) * kind) * volume[i]
            });
        // The noise channel holds each value for a few samples of its clock.
        let burst = if key.tied {
            0.
        } else {
            step(key.time(), 0., 1.1)
        } * 0.5
            * key.energy;
        if burst > 0. {
            for (l, r) in left.iter_mut().zip(right) {
                self.beat += 14000. / key.rate;
                if self.beat >= 1. {
                    self.beat -= 1.;
                    self.hold = key.noise.next().signum();
                }
                *l += self.hold * burst;
                *r += self.hold * burst;
            }
        }
    }
}

// A nearly pure tone that is never quite still. The hand always travels to
// the note, then finds it with a wide vibrato of pitch and volume.
pub struct Theremin {
    partials: Stack<2>,
}
impl Theremin {
    pub fn new(key: &mut Key) -> Self {
        // The tubes add a reedy warmth, strongest around one kilohertz.
        let warm = 0.32 + 0.9 * key.touch;
        let voices = [1., 0.42, 0.27, 0.15, 0.085, 0.05, 0.028, 0.016];
        let voices: [_; 8] = std::array::from_fn(|i| {
            let hz = key.hz * (i + 1) as f32;
            let body = 1. / (1. + (hz / 2700.).powi(4)).sqrt();
            let level = if i == 0 { 1. } else { voices[i] * body * warm };
            let audible = ((0.45 - hz / key.rate) * 20.).clamp(0., 1.);
            ((i + 1) as f32, level * audible, 0.)
        });
        Self {
            partials: Stack::new(key, 0., &voices),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        const SPEED: f32 = 5.7;
        key.tune(|k, t| {
            let reach = if k.tied || k.gesture.present() {
                0.
            } else {
                (-0.7 - 1.6 * k.motion) * fall(t, 0.055)
            };
            // Two slow, unrelated waves are the tremble of an arm in the air.
            let tremble = 0.035 * (sine(t * 1.13 + k.sway) + 0.6 * sine(t * 2.71));
            reach + tremble + k.slide(t, 0.085) + k.vibrato(t, SPEED, 0.62 * k.motion, 0.12)
        });
        self.partials
            .render(&key.pitch, left, right, |_, _, p, _| sines(p));
        let swell = key.line(|t| {
            let shake = ease((t - 0.12) * 2.6) * sine(t * SPEED + key.sway + 0.12);
            0.86 + 0.14 * ease(t * 2.2) + 0.15 * key.motion * shake
        });
        for i in 0..CHUNK {
            left[i] *= swell[i];
        }
        *right = *left;
    }
}

// The orchestra hit of a sampler, without its third: octaves and fifths stand
// under any chord. A transposed sample shifts its colour and its length.
pub struct Stab {
    saws: Stack<2>,
    tone: Steep,
    stretch: f32,
}
impl Stab {
    pub fn new(key: &mut Key) -> Self {
        let loose = 0.003 + 0.008 * key.motion;
        let voices = [
            (1., 0.8, 0.),
            (1. + loose, 0.34, -0.7),
            (1. - loose, 0.34, 0.7),
            (1.4983, 0.36, 0.3),
            (2. - loose, 0.34, -0.4),
            (2.9966, 0.2, 0.5),
            (4. + loose, 0.13, -0.5),
            (1.4983 + loose, 0.24, -0.3),
        ];
        Self {
            saws: Stack::new(key, 1., &voices),
            tone: Steep::new(),
            stretch: (key.hz / 261.6).powf(-0.35),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| 0.45 * k.motion * fall(t, 0.018) + k.slide(t, 0.03));
        self.saws
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        let t = key.time();
        let hit = fall(t, 0.02) * (0.5 + 0.9 * key.energy);
        if hit > 0.0005 {
            for i in 0..CHUNK {
                left[i] += key.noise.next() * hit;
                right[i] += key.noise.next() * hit;
            }
        }
        // Everything passed through a converter that ends at eight kilohertz.
        let envelope = 0.24 + 0.95 * fall(t, 0.13 * self.stretch);
        let cutoff = 4300. * key.open(3.) * envelope / self.stretch;
        self.tone.render(
            cutoff.max(key.hz * 1.2).min(8200.),
            1.35,
            key.rate,
            left,
            right,
        );
        let body = key.line(|t| 0.24 + 0.76 * fall(t, 0.34 * self.stretch));
        for i in 0..CHUNK {
            left[i] = saturate(left[i] * 1.25) * body[i];
            right[i] = saturate(right[i] * 1.25) * body[i];
        }
    }
}

// Two banks of detuned saws. The filter opens after the key, like a lip that
// needs a moment, overshoots with the force of the hand and settles.
pub struct Synthbrass {
    saws: Stack<1>,
    tone: Steep,
}
impl Synthbrass {
    pub fn new(key: &mut Key) -> Self {
        let wide = 0.0016 + 0.0044 * key.motion;
        let voices = [
            (1., 0.7, 0.),
            (1. + wide, 0.4, -0.75),
            (1. - 0.9 * wide, 0.4, 0.75),
            (1. + 0.4 * wide, 0.22, 0.2),
        ];
        Self {
            saws: Stack::new(key, 1., &voices),
            tone: Steep::new(),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| {
            let scoop = if k.tied { 0. } else { -0.55 * fall(t, 0.028) };
            scoop + k.slide(t, 0.036) + k.vibrato(t, 5., 0.2 * k.motion, 0.5)
        });
        self.saws
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        let t = key.time();
        let lip = if key.tied { 1. } else { 1. - fall(t, 0.034) };
        let blast = 0.56 + (0.5 + 0.75 * key.energy) * fall(t, 0.34);
        let growl = 1. + 0.13 * key.motion * sine(t * 5. + key.sway);
        let cutoff = (950. + 4.2 * key.hz) * key.open(3.6) * lip * blast * growl;
        self.tone
            .render(cutoff.max(key.hz * 0.6), 1.22, key.rate, left, right);
        for side in [left, right] {
            for x in side {
                *x = saturate(*x);
            }
        }
    }
}
