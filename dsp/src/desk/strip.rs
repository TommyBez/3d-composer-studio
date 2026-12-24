//! The channel strip, from the instrument to the buses: moving effects, tone,
//! dynamics, saturation, fader, pan and sends.
use super::glide::{Fade, Glide};
use super::{Block, QUANTUM, STRIP};
use crate::clock::Clock;
use crate::drive::Drive;
use crate::dynamics::{Compressor, Settings};
use crate::motion::{Ensemble, Rotary};
use crate::simd::F4;
use std::f32::consts::{PI, SQRT_2};

/// Positions in the parameters of a strip.
pub mod param {
    pub const GAIN: usize = 0;
    pub const PAN: usize = 1;
    pub const CUTOFF: usize = 2;
    pub const LOWCUT: usize = 3;
    pub const LOW: usize = 4;
    pub const LOW_HZ: usize = 5;
    pub const BODY: usize = 6;
    pub const BODY_HZ: usize = 7;
    pub const BODY_Q: usize = 8;
    pub const MID: usize = 9;
    pub const MID_HZ: usize = 10;
    pub const MID_Q: usize = 11;
    pub const HIGH: usize = 12;
    pub const HIGH_HZ: usize = 13;
    pub const THRESHOLD: usize = 14;
    pub const RATIO: usize = 15;
    pub const KNEE: usize = 16;
    pub const ATTACK: usize = 17;
    pub const RELEASE: usize = 18;
    pub const MAKEUP: usize = 19;
    pub const DRIVE: usize = 20;
    pub const CHORUS: usize = 21;
    pub const PHASER: usize = 22;
    pub const SPIN: usize = 23;
    pub const KICK: usize = 24;
    pub const VOICE: usize = 25;
    pub const LARGE: usize = 26;
    pub const SMALL: usize = 27;
    pub const ECHO: usize = 28;
    pub const BUS: usize = 29;
    pub const SHARE: usize = 30;
    pub const SOURCE: usize = 31;
}

/// Lowest and highest value of each parameter, and the one that stands in for
/// what is not a number. The last ones together are a closed, neutral strip.
pub const RANGES: [[f32; 3]; STRIP] = [
    [0., 16., 0.],
    [-1., 1., 0.],
    [20., 1e5, 1e5],
    [5., 2e4, 5.],
    [-24., 24., 0.],
    [20., 2e4, 110.],
    [-24., 24., 0.],
    [20., 2e4, 400.],
    [0.1, 20., 1.],
    [-24., 24., 0.],
    [20., 2e4, 1000.],
    [0.1, 20., 1.],
    [-24., 24., 0.],
    [20., 2e4, 6000.],
    [-80., 0., 0.],
    [1., 100., 1.],
    [0., 40., 6.],
    [1e-4, 1., 0.01],
    [1e-3, 5., 0.1],
    [-24., 24., 0.],
    [0., 1., 0.],
    [0., 2., 0.],
    [0., 2., 0.],
    [0., 1., 0.],
    [-4., 4., 0.],
    [-4., 4., 0.],
    [0., 4., 0.],
    [0., 4., 0.],
    [0., 4., 0.],
    [0., 1., 0.],
    [0., 4., 0.],
    [0., 1., 0.],
];

/// The filters of a strip, in this order.
#[derive(Clone, Copy)]
enum Shape {
    Lowpass,
    Highpass,
    LowShelf,
    Bell,
    HighShelf,
}
use Shape::*;
const STAGES: usize = 6;

/// How the integrators of a state variable filter move, then how much of the
/// input, of the band and of the low output make its response. Every mean of
/// two such filters is stable too: a glide can go straight from one to another.
type Curve = [f32; 6];
const FLAT: [f32; 3] = [1., 0., 0.];

// The same responses as the filters of the browser. Resonances are in dB for
// the first two, and both shelves have the gentlest slope without a bump.
fn curve(shape: Shape, hz: f32, q: f32, db: f32, rate: f32) -> Curve {
    let g = (PI * (hz / rate).min(0.46)).tan();
    let a = 10_f32.powf(db / 40.);
    let (g, k) = match shape {
        Lowpass | Highpass => (g, 10_f32.powf(-q / 20.)),
        Bell => (g, 1. / (q * a)),
        LowShelf => (g / a.sqrt(), SQRT_2),
        HighShelf => (g * a.sqrt(), SQRT_2),
    };
    let [direct, band, low] = match shape {
        Lowpass => [0., 0., 1.],
        Highpass => [1., -k, -1.],
        Bell => [1., k * (a * a - 1.), 0.],
        LowShelf => [1., k * (a - 1.), a * a - 1.],
        HighShelf => [a * a, k * (1. - a) * a, 1. - a * a],
    };
    let scale = 2. / (1. + g * (g + k));
    [
        scale - 1.,
        g * scale,
        g * g * scale,
        direct,
        0.5 * band,
        0.5 * low,
    ]
}

#[derive(Clone, Copy)]
struct Stage {
    curve: Glide<6>,
    // Both integrators of each channel.
    state: [[f32; 2]; 2],
}
impl Stage {
    const IDLE: Self = Self {
        curve: Glide::new([0., 0., 0., FLAT[0], FLAT[1], FLAT[2]]),
        state: [[0.; 2]; 2],
    };
    fn flat(&self) -> bool {
        self.curve.goal[3..] == FLAT && self.curve.gap[3..] == [0.; 3]
    }
    fn set(&mut self, goal: Curve, frames: usize) {
        let flat = self.flat();
        self.curve.set(goal, frames);
        if flat {
            // Its integrators have not been running: they need no way to go.
            self.state = Self::IDLE.state;
            self.curve.gap[..3].fill(0.);
        }
    }
}

/// The same stage of four strips.
struct Lanes {
    goal: [F4; 6],
    gap: [F4; 6],
    state: [[F4; 2]; 2],
}
impl Lanes {
    fn gather(stages: [Stage; 4]) -> Self {
        let lanes = |get: &dyn Fn(&Stage) -> f32| F4::new(stages.each_ref().map(get));
        let index = [0, 1, 2, 3, 4, 5];
        Self {
            goal: index.map(|i| lanes(&|s| s.curve.goal[i])),
            gap: index.map(|i| lanes(&|s| s.curve.gap[i])),
            state: [0, 1].map(|side| [0, 1].map(|i| lanes(&|s| s.state[side][i]))),
        }
    }
    /// The state of one of the strips, without the numbers too small for the
    /// processor to handle quickly.
    fn state(&self, lane: usize) -> [[f32; 2]; 2] {
        self.state.map(|side| {
            side.map(|x| {
                let mut lanes = [0.; 4];
                x.store(&mut lanes);
                (lanes[lane] + 1e-8) - 1e-8
            })
        })
    }
}

/// A block of four strips, for each side.
type Sound = [[F4; QUANTUM]; 2];

// Two stages in a row hide the latency of each other's feedback.
#[inline(always)]
fn filter<const N: usize, const MOVING: bool>(
    stages: [&mut Lanes; N],
    [left, right]: &mut Sound,
    count: usize,
    fade: &Fade,
) {
    let mut state = stages.each_ref().map(|stage| stage.state);
    let sides = left[..count].iter_mut().zip(&mut right[..count]);
    for (n, (l, r)) in sides.enumerate() {
        for (stage, state) in stages.iter().zip(&mut state) {
            let mut c = stage.goal;
            if MOVING {
                let left = F4::splat(fade.at(n));
                for (c, gap) in c.iter_mut().zip(stage.gap) {
                    *c = *c + gap * left;
                }
            }
            for (x, [s1, s2]) in [&mut *l, &mut *r].into_iter().zip(state) {
                let dc = *x - *s2;
                let a = c[0] * *s1 + c[1] * dc;
                let b = *s2 + (c[1] * *s1 + c[2] * dc);
                *x = c[3] * *x + c[4] * (*s1 + a) + c[5] * (*s2 + b);
                (*s1, *s2) = (a, b);
            }
        }
    }
    for (stage, state) in stages.into_iter().zip(state) {
        stage.state = state;
    }
}

/// Positions in the gains of a strip: the fader, what each side gives to each
/// side, the buses in their order, how far it steps back under the kicks and
/// under the voice, and how hard its own kicks push the others.
const FADER: usize = 0;
const SIDES: usize = 1;
const SENDS: usize = 5;
const UNDER: usize = 10;
const PUSH: usize = 12;
const GAINS: usize = 13;

/// Seconds of silence that empty every delay of the strip.
const DRY: f32 = 0.25;
/// -160 dB.
const NOTHING: f32 = 1e-8;

pub struct Strip {
    rate: f32,
    /// The block that goes through it.
    pub sound: [[f32; QUANTUM]; 2],
    pub params: [f32; STRIP],
    stages: [Stage; STAGES],
    gains: Glide<GAINS>,
    rotary: Rotary,
    ensemble: Ensemble,
    compressor: Compressor,
    drive: Drive,
    // Frames since the last sound at the input. Asleep, nothing is left of it.
    still: usize,
    pub asleep: bool,
    /// Highest since the last look: the level after the fader, and how much
    /// the compressor has taken away, in dB.
    pub peak: f32,
    pub reduction: f32,
}

impl Strip {
    pub fn new(rate: f32) -> Self {
        let mut strip = Self {
            rate,
            sound: [[0.; QUANTUM]; 2],
            params: [f32::NAN; STRIP],
            stages: [Stage::IDLE; STAGES],
            gains: Glide::new([0.; GAINS]),
            rotary: Rotary::new(rate),
            ensemble: Ensemble::new(rate),
            compressor: Compressor::new(rate),
            drive: Drive::new(rate),
            still: 0,
            asleep: true,
            peak: 0.,
            reduction: 0.,
        };
        strip.set(&RANGES.map(|range| range[2]), 0);
        strip
    }

    /// The controls reach these values in so many frames.
    pub fn set(&mut self, params: &[f32; STRIP], frames: usize) {
        use param::*;
        let frames = if self.asleep { 0 } else { frames };
        if *params == self.params && frames > 0 {
            return;
        }
        self.params = *params;
        let p = &self.params;
        let curves = [
            (Lowpass, p[CUTOFF], -0.25, 0.),
            (Highpass, p[LOWCUT], 1., 0.),
            (LowShelf, p[LOW_HZ], 0., p[LOW]),
            (Bell, p[BODY_HZ], p[BODY_Q], p[BODY]),
            (Bell, p[MID_HZ], p[MID_Q], p[MID]),
            (HighShelf, p[HIGH_HZ], 0., p[HIGH]),
        ];
        for (stage, (shape, hz, q, db)) in self.stages.iter_mut().zip(curves) {
            stage.set(curve(shape, hz, q, db, self.rate), frames);
        }
        // The far side moves over to the near one, with equal power.
        let turn = std::f64::consts::FRAC_PI_2 * (1. - p[PAN].abs() as f64);
        let (stay, cross) = (turn.sin() as f32, turn.cos() as f32);
        let [ll, rl, lr, rr] = if p[PAN] > 0. {
            [stay, 0., cross, 1.]
        } else {
            [1., cross, 0., stay]
        };
        let gains = [
            p[GAIN],
            ll,
            rl,
            lr,
            rr,
            1. - p[BUS],
            p[BUS],
            p[LARGE],
            p[SMALL],
            p[ECHO],
            p[KICK].abs(),
            p[VOICE].abs(),
            p[SHARE],
        ];
        self.gains.set(gains, frames);
        self.compressor.set(&Settings {
            threshold: p[THRESHOLD],
            ratio: p[RATIO],
            knee: p[KNEE],
            attack: p[ATTACK],
            release: p[RELEASE],
            makeup: p[MAKEUP],
        });
    }

    /// Adds the kicks of this track to those that push the others back.
    pub fn push(&self, gate: &[f32], kicks: &mut [f32], fade: &Fade) {
        for (n, (kick, gate)) in kicks.iter_mut().zip(gate).enumerate() {
            *kick += gate * self.gains.at(PUSH, n, fade);
        }
    }

    /// A sound in the block wakes it up.
    pub fn wake(&mut self, fed: bool, count: usize) {
        self.still = if fed { 0 } else { self.still + count };
        self.asleep &= !fed;
    }

    fn motion(&mut self, clock: &Clock, count: usize) {
        let [left, right] = &mut self.sound;
        let (left, right) = (&mut left[..count], &mut right[..count]);
        let (phaser, spin) = (self.params[param::PHASER], self.params[param::SPIN]);
        self.rotary.render(clock, phaser, spin > 0.5, left, right);
        let chorus = self.params[param::CHORUS];
        self.ensemble.render(clock, chorus, left, right);
    }

    fn finish(&mut self, block: &mut Block) {
        let count = block.count;
        let [left, right] = self.sound.each_mut().map(|side| &mut side[..count]);
        let reduction = self.compressor.render(left, right);
        self.reduction = self.reduction.max(reduction);
        self.drive.render(self.params[param::DRIVE], left, right);
        if self.still as f32 > DRY * self.rate && reduction < 0.01 {
            let mut sides = self.sound.iter().flat_map(|side| &side[..count]);
            if sides.all(|x| x.abs() < NOTHING) {
                self.asleep = true;
                for stage in &mut self.stages {
                    stage.state = Stage::IDLE.state;
                }
            }
        }
        if self.gains.moves() {
            self.deliver::<true>(block);
        } else {
            self.deliver::<false>(block);
        }
        self.gains.pass(count, block.fade);
        for stage in &mut self.stages {
            stage.curve.pass(count, block.fade);
        }
    }

    // Through the fader and the panorama into the buses.
    #[inline(always)]
    fn deliver<const MOVING: bool>(&mut self, block: &mut Block) {
        let gain = |i: usize| self.gains.way(i);
        let at = |(goal, gap): (F4, F4), left: F4| if MOVING { goal + gap * left } else { goal };
        let (fader, kick, voice) = (gain(FADER), gain(UNDER), gain(UNDER + 1));
        let pan = [0, 1, 2, 3].map(|i| gain(SIDES + i));
        let (zero, one) = (F4::splat(0.), F4::splat(1.));
        let mut peak = zero;
        let [left, right] = &mut self.sound;
        let sides = left.chunks_exact_mut(4).zip(right.chunks_exact_mut(4));
        let frames = (0..block.count).step_by(4);
        for (n, (l, r)) in frames.clone().zip(sides) {
            let fade = block.fade.load(n);
            let [kicks, key] = block.under.each_ref().map(|by| F4::load(&by[n..]));
            let back = at(kick, fade) * kicks + at(voice, fade) * key;
            let level = at(fader, fade) * (one - back).max(zero);
            let (x, y) = (F4::load(l) * level, F4::load(r) * level);
            peak = peak.max(x.abs()).max(y.abs());
            let [ll, rl, lr, rr] = pan.map(|gain| at(gain, fade));
            (ll * x + rl * y).store(l);
            (lr * x + rr * y).store(r);
        }
        let mut highest = [0.; 4];
        peak.store(&mut highest);
        self.peak = highest.into_iter().fold(self.peak, f32::max);
        for (i, bus) in block.buses.chunks_exact_mut(2).enumerate() {
            let send = gain(SENDS + i);
            if self.gains.off(SENDS + i) {
                continue;
            }
            for (bus, side) in bus.iter_mut().zip(&self.sound) {
                let fours = bus.chunks_exact_mut(4).zip(side.chunks_exact(4));
                for (n, (bus, x)) in frames.clone().zip(fours) {
                    (F4::load(bus) + F4::load(x) * at(send, block.fade.load(n))).store(bus);
                }
            }
        }
    }
}

/// Sends up to four strips through, side by side: their filters take as long
/// as those of one.
pub fn render(strips: &mut [Option<&mut Strip>; 4], block: &mut Block) {
    let (count, fade) = (block.count, block.fade);
    let mut sound: Sound = [[F4::splat(0.); QUANTUM]; 2];
    for strip in strips.iter_mut().flatten() {
        strip.motion(block.clock, count);
    }
    for (side, sound) in sound.iter_mut().enumerate() {
        for (n, frames) in sound.chunks_exact_mut(4).enumerate() {
            let lanes = strips.each_ref().map(|strip| match strip {
                Some(strip) => F4::load(&strip.sound[side][4 * n..]),
                None => F4::splat(0.),
            });
            frames.copy_from_slice(&F4::transpose(lanes));
        }
    }
    let moves = |strip: &&mut Strip| strip.stages.iter().any(|stage| stage.curve.moves());
    let moving = strips.iter().flatten().any(moves);
    let mut active = [0, 1, 2, 3, 4, 5].map(|i| {
        let stages = strips.each_ref().map(|strip| match strip {
            Some(strip) => strip.stages[i],
            None => Stage::IDLE,
        });
        (!stages.iter().all(Stage::flat)).then(|| Lanes::gather(stages))
    });
    let mut waiting = active.iter_mut().flatten();
    while let Some(first) = waiting.next() {
        match (waiting.next(), moving) {
            (Some(second), false) => filter::<2, false>([first, second], &mut sound, count, fade),
            (Some(second), true) => filter::<2, true>([first, second], &mut sound, count, fade),
            (None, false) => filter::<1, false>([first], &mut sound, count, fade),
            (None, true) => filter::<1, true>([first], &mut sound, count, fade),
        }
    }
    for (side, sound) in sound.iter().enumerate() {
        for (n, frames) in sound.chunks_exact(4).enumerate() {
            let lanes = F4::transpose([frames[0], frames[1], frames[2], frames[3]]);
            for (strip, x) in strips.iter_mut().zip(lanes) {
                if let Some(strip) = strip {
                    x.store(&mut strip.sound[side][4 * n..]);
                }
            }
        }
    }
    for (lane, strip) in strips.iter_mut().enumerate() {
        let Some(strip) = strip else { continue };
        for (stage, lanes) in strip.stages.iter_mut().zip(&active) {
            if let Some(lanes) = lanes {
                stage.state = lanes.state(lane);
            }
        }
        strip.finish(block);
    }
}
