//! Electronic basses: the lowest octave stays pure and centred, the movement
//! happens above it.
use super::osc::{saws, Stack, Steep};
use super::{fall, Key, Lanes};
use crate::math::{saturate, sine, sines, step, Chunk, Filter, CHUNK};
use crate::simd::F4;

// Detuned saws beating slowly against each other behind a dark filter. The
// beat is measured in hertz, so low notes roll as calmly as high ones.
pub struct Reese {
    saws: Stack<1>,
    phase: f32,
    tone: Steep,
}
impl Reese {
    pub fn new(key: &mut Key) -> Self {
        let beat = (0.35 + 1.9 * key.motion) / key.hz;
        let voices = [
            (1. + beat, 0.55, -0.45),
            (1. - 1.6 * beat, 0.55, 0.45),
            (1. + 2.3 * beat, 0.3, 0.5),
            (2. - 1.4 * beat, 0.16, -0.5),
        ];
        Self {
            phase: (key.elapsed * key.hz).fract(),
            saws: Stack::new(key, 0.35, &voices),
            tone: Steep::new(),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.055));
        self.saws
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        let t = key.time();
        let roll = 0.45 * key.motion * sine(t * 0.37 + 0.1) + 0.7 * fall(t, 0.07);
        let cutoff = (260. + 4.2 * key.hz) * key.open(3.2) * roll.exp2();
        self.tone.render(cutoff, 1.3, key.rate, left, right);
        for i in 0..CHUNK {
            let sub = 0.5 * sine(step(&mut self.phase, key.pitch[i]));
            left[i] = saturate(1.9 * left[i] + sub);
            right[i] = saturate(1.9 * right[i] + sub);
        }
    }
}

// The long kick of a drum machine, tuned. A click and a falling pitch strike
// the note, the clipped sine adds the harmonics that a telephone can play.
pub struct Eight {
    phase: f32,
    click: Filter,
}
impl Eight {
    pub fn new(key: &mut Key) -> Self {
        Self {
            phase: (key.elapsed * key.hz).fract(),
            click: Filter::new(1900. + 1500. * key.energy, 0.8, key.rate),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| {
            let drop = if k.tied {
                0.
            } else {
                (6. + 16. * k.motion) * fall(t, 0.011) + (1. + 6. * k.motion) * fall(t, 0.042)
            };
            drop + k.slide(t, 0.075)
        });
        // The clipping thins out later than the level, then the key cuts both.
        let decay = 1.1 + 1.6 * key.motion;
        let drive = 1.3 + 4.6 * key.energy * key.energy;
        let level = key.line(|t| fall(t, decay));
        let strike = if key.tied { 0. } else { 1.6 * key.energy };
        let click = key.line(|t| strike * fall(t, 0.0045));
        let makeup = 1. / saturate(drive);
        for i in 0..CHUNK {
            let p = step(&mut self.phase, key.pitch[i]);
            let wave = (sine(p) + 0.16 * sine(2. * p + 0.2)) * (0.3 + 0.7 * level[i]);
            let mut out = saturate(wave * drive) * makeup * level[i];
            if click[i] > 0.00002 {
                out += self.click.tick(key.noise.next()).1 * click[i];
            }
            left[i] = out;
        }
        *right = *left;
    }
}

// Two operator pairs. One brings the growl, the other a hard, short tick at
// the seventh harmonic. The indices fall much sooner than the note.
pub struct Fmbass {
    stack: Stack<1>,
    depth: Lanes,
}
impl Fmbass {
    pub fn new(key: &mut Key) -> Self {
        let beat = (0.12 + 0.75 * key.motion) / key.hz;
        // Carriers first, then their modulators.
        let voices = [
            (1. - 0.4 * beat, 0.62, 0.),
            (1. + 0.6 * beat, 0.42, 0.),
            (1., 0., 0.),
            (7., 0., 0.),
        ];
        Self {
            stack: Stack::new(key, 0., &voices),
            depth: Lanes::default(),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.04));
        let force = key.open(3.);
        let depth = self.depth.follow(key, |t| {
            let growl = 0.045 * key.motion * sine(t * 3.1) + 0.05 * key.motion;
            let body = force * (0.17 + growl + 0.4 * fall(t, 0.19));
            let tick = force * (0.012 + 0.02 * key.motion + 0.2 * fall(t, 0.045));
            F4::new([body, tick, 0., 0.])
        });
        self.stack.render(&key.pitch, left, right, |i, _, p, _| {
            // A little feedback turns the first modulator towards a saw.
            let bent = p + F4::new([0., 0., 0.09, 0.]) * sines(p);
            let modulators = sines(bent);
            let crossed = F4::new([modulators.third(), modulators.fourth(), 0., 0.]);
            sines(p + crossed * depth[i])
        });
        let force = 0.7 + 0.5 * key.energy;
        let body = key.line(|t| force * (0.62 + 0.38 * fall(t, 0.4)));
        for i in 0..CHUNK {
            left[i] *= body[i];
        }
        *right = *left;
    }
}

// Saws talking through a resonant filter. The Note carries no tempo: each
// quarter of the motion doubles the rate, from one hertz to sixteen, with
// eighth notes at 120 beats a minute in the middle. The wave restarts open at
// every note, so equal notes always speak alike.
pub struct Wobble {
    saws: Stack<1>,
    phase: f32,
    tone: Steep,
}
impl Wobble {
    pub fn new(key: &mut Key) -> Self {
        let voices = [
            (1., 0.7, 0.),
            (1.0045, 0.4, -0.5),
            (0.9955, 0.4, 0.5),
            (2.006, 0.5, 0.),
        ];
        Self {
            phase: (key.elapsed * key.hz).fract(),
            saws: Stack::new(key, 0.2, &voices),
            tone: Steep::new(),
        }
    }
    pub fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
        key.tune(|k, t| k.slide(t, 0.05));
        self.saws
            .render(&key.pitch, left, right, |_, _, p, dx| saws(p, dx));
        let rate = (4. * key.motion).exp2();
        let mouth = 0.5 + 0.5 * sine(key.time() * rate + 0.25);
        let cutoff = (90. + 1.5 * key.hz) * ((2.6 + 2.6 * key.energy) * mouth).exp2();
        self.tone.render(cutoff, 3.2, key.rate, left, right);
        for i in 0..CHUNK {
            let sub = 0.6 * sine(step(&mut self.phase, key.pitch[i]));
            left[i] = saturate(3.2 * left[i] + sub);
            right[i] = saturate(3.2 * right[i] + sub);
        }
    }
}
