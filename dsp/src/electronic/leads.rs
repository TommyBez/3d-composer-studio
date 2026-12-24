//! Lead synthesizers, from a silver box to a theremin.
use super::osc::{chopped, synced, Diode, Stack, Steep, Voice, Voices};
use super::{ease, fall, Key};
use crate::math::{
    crossings, folded, resume, saturate, sine, sines, Bank, Chunk, Edges, Filter, Lowpass, CHUNK,
};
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
    saws: Voices<8>,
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
            saws: Voices::new(key, 1., voices),
            trim: trim(key.hz * 0.8, key.rate),
            tone: Lowpass::new(Filter::new(1000., 0.7, key.rate)),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.034) + k.vibrato(t, 5.2, 0.14 * k.motion, 0.45));
        self.saws.saws(&key.pitch, left, right);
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
    saw: Voices<1>,
    ladder: Diode,
    accent: f32,
}
impl Acid {
    pub fn new(key: &mut Key) -> Self {
        Self {
            saw: Voices::new(key, 0., [(1., 2.6, 0.)]),
            ladder: Diode::new(),
            accent: ease((key.velocity - 0.68) * 3.6),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.052));
        self.saw.saws(&key.pitch, left, right);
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
    pair: Voices<3>,
    tone: Lowpass,
}
impl Sync {
    pub fn new(key: &mut Key) -> Self {
        let apart = 1. + 0.0022 + 0.0024 * key.motion;
        let voices = [(1., 0.75, 0.), (apart, 0.34, -0.8), (1. / apart, 0.34, 0.8)];
        Self {
            pair: Voices::new(key, 0.3, voices),
            tone: Lowpass::new(Filter::new(1000., 0.7, key.rate)),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.04) + k.vibrato(t, 5.6, 0.32 * k.motion, 0.3));
        // A note above a quarter of a low sample rate has room for no ratio but 1.
        let highest = (0.24 * key.rate / key.hz).clamp(1., 7.5);
        let ratio = key.line(|t| {
            let sweep = (1.1 + 3.1 * key.energy) * fall(t, 0.34);
            let wave = 0.75 * key.motion * sine(t * 0.43 + 0.06) * ease(t * 3.);
            1.62 + sweep + wave
        });
        self.pair
            .render(&key.pitch, left, right, |i, edges, voice, line| {
                let apart = [0., 0.09, -0.07][i];
                let ratio = ratio.map(|x| (x + apart).clamp(1., highest));
                synced(edges, voice, line, &ratio)
            });
        let cutoff = (3400. + 3. * key.hz) * key.open(2.6);
        self.tone.tune(Filter::new(cutoff, 0.9, key.rate));
        self.tone.render(left, right);
    }
}

// Saws chopped by a width that never rests, in three octaves, swooping up into
// the note and falling away from it when the key is released.
pub struct Hoover {
    saws: Voices<8>,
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
            saws: Voices::new(key, 1., voices),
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
        let width = |i: usize| {
            let (lane, shift) = ((i % 4) as f32, if i < 4 { 0. } else { 0.37 });
            key.line(|t| 0.56 + depth * sine(t * (5.3 + 0.41 * lane) + shift + 0.27 * lane))
        };
        self.saws
            .render(&key.pitch, left, right, |i, edges, voice, line| {
                chopped(edges, voice, line, &width(i))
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
    channels: Voices<3>,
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
            channels: Voices::new(key, 0., voices),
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
        self.channels.detune(1, octave);
        // A square opens the note, then a thinner pulse takes over.
        let duty = if frame < 2. {
            0.5
        } else if key.touch > 0.72 {
            0.125
        } else {
            0.25
        };
        let step = |t: f32, floor: f32, frames: f32| {
            let frame = (t * FRAMES).floor();
            (15. * (floor + (1. - floor) * fall(frame, frames))).round() / 15.
        };
        let volumes = [
            key.line(|t| step(t, 0.42 + 0.3 * key.touch, 9.)),
            key.line(|t| step(t, 0.2, 14.)),
        ];
        self.channels
            .render(&key.pitch, left, right, |i, edges, voice, line| match i {
                0 | 1 => {
                    let width = [if i == 0 { duty } else { 0.25 }; CHUNK];
                    let last = [&mut voice.phase, &mut voice.inner];
                    edges.pulse(last, line, &width, &volumes[i], voice.levels)
                }
                _ => triangle(edges, voice, line),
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

// The triangle of a console climbs and falls in sixteen stairs. At a pitch that
// makes them too fast to be heard, only its two corners are left.
fn triangle(edges: &mut Edges, voice: &mut Voice, line: &Chunk) {
    let levels = voice.levels;
    let speed = (line[CHUNK - 1] - line[0]) / (CHUNK - 1) as f32;
    let shape = |p: F4| F4::splat(1.) - F4::splat(4.) * (p - F4::splat(0.5)).abs();
    let before = resume(&mut voice.phase, line);
    if speed < 0.45 / 32. {
        let fine = line.map(|p| 32. * p);
        edges.draw(levels, |i| {
            let middle = F4::load(&fine[i..]).floor() + F4::splat(0.5);
            shape(folded(middle * F4::splat(1. / 32.)))
        });
        crossings(32. * before, &fine, |i, since| {
            let height = match fine[i] as u32 % 32 {
                0 | 16 => 0.,
                1..=15 => 0.125,
                _ => -0.125,
            };
            edges.jump(i, since, levels.map(|x| height * x))
        });
    } else {
        edges.draw(levels, |i| shape(folded(F4::load(&line[i..]))));
        for (shift, slope) in [(0., 8. * speed), (0.5, -8. * speed)] {
            crossings(before + shift, &line.map(|p| p + shift), |i, since| {
                edges.turn(i, since, levels.map(|x| slope * x))
            });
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
    saws: Voices<8>,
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
            saws: Voices::new(key, 1., voices),
            tone: Steep::new(),
            stretch: (key.hz / 261.6).powf(-0.35),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| 0.45 * k.motion * fall(t, 0.018) + k.slide(t, 0.03));
        self.saws.saws(&key.pitch, left, right);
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
    saws: Voices<4>,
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
            saws: Voices::new(key, 1., voices),
            tone: Steep::new(),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| {
            let scoop = if k.tied { 0. } else { -0.55 * fall(t, 0.028) };
            scoop + k.slide(t, 0.036) + k.vibrato(t, 5., 0.2 * k.motion, 0.5)
        });
        self.saws.saws(&key.pitch, left, right);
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
