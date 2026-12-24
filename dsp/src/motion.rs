//! Chorus, phaser and rotary speaker: the moving part of a channel strip.
use crate::clock::Clock;
use crate::dynamics::Glide;
use crate::simd::F4;
use std::array::from_fn;
use std::f64::consts::{PI, SQRT_2, TAU};
use std::sync::OnceLock;

// The work goes on in short passes over a few frames. A processor keeps many
// frames of a short loop in flight, but hardly one of a long loop.
const SPAN: usize = 16;

// A moment between two samples is made of the twelve around it. A straight
// line from one to the next would take the air out of whatever moves.
const TAPS: usize = 12;
const STEPS: usize = 64;
// The weights at each step between two samples, and how they change there.
type Kernel = [[[f32; TAPS]; 2]; STEPS];
fn kernel() -> &'static Kernel {
    static KERNEL: OnceLock<Kernel> = OnceLock::new();
    KERNEL.get_or_init(|| {
        let weights = |step: f32| -> [f32; TAPS] {
            let weights: [f32; TAPS] = from_fn(|i| {
                let x = PI as f32 * (i as f32 - (TAPS / 2 - 1) as f32 - step / STEPS as f32);
                let window = (x / TAPS as f32).cos().powi(2);
                window * if x == 0. { 1. } else { x.sin() / x }
            });
            let sum: f32 = weights.iter().sum();
            weights.map(|w| w / sum)
        };
        from_fn(|step| {
            let [before, here, after] = [-1., 0., 1.].map(|x| weights(step as f32 + x));
            [here, from_fn(|i| 0.5 * (after[i] - before[i]))]
        })
    })
}
// Added to a small number, it leaves the nearest integer in the last bits.
const ROUND: f32 = 12_582_912.;

// A sine in step with the song. When the song jumps somewhere else, the swing
// slides there: a delay must never jump.
struct Swing {
    hz: f32,
    // Where it is in its cycle when the song starts, in radians.
    phase: f64,
    sine: (f64, f64),
    step: f64,
    slip: f64,
    fade: f64,
}
// The next frames of a swing, too few to tell them from a parabola.
struct Arc {
    start: f64,
    slope: f64,
    bend: f64,
}
impl Arc {
    #[inline(always)]
    fn at(&self, frame: usize) -> f32 {
        let n = frame as f32;
        self.start as f32 + n * (self.slope as f32 + n * self.bend as f32)
    }
}
impl Swing {
    fn new(hz: f32, phase: f64, rate: f32) -> Self {
        Self {
            hz,
            phase,
            sine: (0., 1.),
            step: 0.,
            slip: 0.,
            fade: 1. / (0.02 * rate as f64),
        }
    }
    // Once per block. Nobody hears a jump of an effect that is about to start.
    fn follow(&mut self, clock: &Clock, starting: bool) {
        let (start, step) = clock.cycle(self.hz);
        let sine = (TAU * start + self.phase).sin_cos();
        let jump = self.sine.0 - sine.0;
        if starting || self.slip.abs() < 1e-9 {
            self.slip = 0.;
        }
        if !starting && jump.abs() > 1e-6 {
            self.slip += jump;
        }
        (self.sine, self.step) = (sine, TAU * step);
    }
    fn next(&mut self, count: usize) -> Arc {
        let ((sin, cos), step) = (self.sine, self.step);
        let turn = count as f64 * step;
        let (s, c) = (turn - turn.powi(3) / 6., 1. - turn * turn / 2.);
        self.sine = (sin * c + cos * s, cos * c - sin * s);
        let slip = self.slip;
        self.slip -= slip * self.fade * count as f64;
        Arc {
            start: sin + slip,
            slope: step * cos - slip * self.fade,
            bend: -0.5 * step * step * sin,
        }
    }
}

// The last moments of a sound. What is written goes to the end of a long
// strip, and from there back to the start with all that is still needed.
struct Line {
    data: Box<[f32]>,
    reach: usize,
    end: usize,
    kernel: &'static Kernel,
}
impl Line {
    fn new(longest: f32) -> Self {
        let reach = longest as usize + SPAN + TAPS;
        Self {
            data: vec![0.; 2 * reach].into_boxed_slice(),
            reach,
            end: reach,
            kernel: kernel(),
        }
    }
    fn clear(&mut self) {
        self.data.fill(0.);
    }
    fn write(&mut self, frames: &[f32]) {
        if self.end + frames.len() > self.data.len() {
            self.data.copy_within(self.end - self.reach..self.end, 0);
            self.end = self.reach;
        }
        for (to, x) in self.data[self.end..].iter_mut().zip(frames) {
            // Sounds much fainter than this would slow the processor down.
            *to = if x.abs() > 1e-20 { *x } else { 0. };
        }
        self.end += frames.len();
    }
    // The sound a while before each of the last `count` frames, a while that
    // swings by `reach` around `delay`.
    #[inline(always)]
    fn read(&self, count: usize, delay: f64, reach: f64, swing: &Arc) -> [f32; SPAN] {
        let from = (self.end - count) as f64 - delay - reach * swing.start;
        let first = from as usize;
        let scale = |x: f64| F4::splat((x * STEPS as f64) as f32);
        let near = scale(from - first as f64);
        let speed = scale(1. - reach * swing.slope);
        let bend = scale(reach * swing.bend);
        let mut frame = F4::new([0., 1., 2., 3.]);
        let mut out = [0.; SPAN];
        for out in out.chunks_exact_mut(4) {
            let at = near + frame * (speed - frame * bend);
            let step = at + F4::splat(ROUND);
            let part = at - (step - F4::splat(ROUND));
            frame = frame + F4::splat(4.);
            let row = |step: f32, part: f32| {
                let step = (step.to_bits() - ROUND.to_bits()) as usize;
                let [weights, slopes] = &self.kernel[step % STEPS];
                let x = &self.data[first + step / STEPS + 1 - TAPS / 2..][..TAPS];
                let part = F4::splat(part);
                let term = |i: usize| {
                    let weight = F4::load(&weights[i..]) + part * F4::load(&slopes[i..]);
                    weight * F4::load(&x[i..])
                };
                term(0) + term(4) + term(8)
            };
            let [a, b, c, d] = F4::transpose([
                row(step.first(), part.first()),
                row(step.second(), part.second()),
                row(step.third(), part.third()),
                row(step.fourth(), part.fourth()),
            ]);
            (a + b + c + d).store(out);
        }
        out
    }
}

// Parts a sound in two at a fixed frequency. Both parts share the feedback,
// on two past values that need double precision to describe the lows.
struct Split {
    low: f64,
    high: f64,
    feedback: [f64; 2],
    past: [f64; 2],
}
impl Split {
    fn new(hz: f64, damping: f64, rate: f64) -> Self {
        let g = (PI * hz / rate).tan();
        let high = 1. / (1. + g * (g + damping));
        Self {
            low: g * g * high,
            high,
            feedback: [2. * (g * g - 1.) * high, (1. + g * (g - damping)) * high],
            past: [0.; 2],
        }
    }
    #[inline(always)]
    fn tick(&mut self, x: f32) -> (f32, f32) {
        let ([a, b], [last, older]) = (self.feedback, self.past);
        let now = (x as f64 - b * older) - a * last;
        self.past = [now, last];
        let (even, odd) = (now + older, last + last);
        let (low, high) = (self.low * (even + odd), self.high * (even - odd));
        (low as f32, high as f32)
    }
    // A sound that has ended never quite reaches zero in a filter, and
    // processors are slow with what is left of it.
    fn settle(&mut self) {
        if self.past.iter().all(|x| x.abs() < 1e-15) {
            self.past = [0.; 2];
        }
    }
}

// An effect works as long as it is wanted, and then until it has let out what
// it holds.
struct Tail {
    length: usize,
    left: usize,
}
impl Tail {
    fn new(seconds: f32, rate: f32) -> Self {
        Self {
            length: (seconds * rate) as usize + 1,
            left: 0,
        }
    }
    // Whether there is work to do, and whether it is about to start.
    fn step(&mut self, wanted: bool, count: usize) -> (bool, bool) {
        let ringing = self.left > 0;
        self.left = if wanted {
            self.length
        } else {
            self.left.saturating_sub(count)
        };
        (wanted || ringing, wanted && !ringing)
    }
}

/// Two copies of the sound, one on each side, that swing around their delay.
pub struct Ensemble {
    rate: f64,
    amount: Glide<1>,
    // The lows stay where they are.
    split: Split,
    line: Line,
    swings: [Swing; 2],
    tail: Tail,
}
impl Ensemble {
    pub fn new(rate: f32) -> Self {
        Self {
            rate: rate as f64,
            amount: Glide::new(rate),
            // With a resonance of 1 dB.
            split: Split::new(245., 0.891_250_9, rate as f64),
            line: Line::new(0.0252 * rate),
            swings: [Swing::new(0.515, 0., rate), Swing::new(0.864, 0., rate)],
            tail: Tail::new(0.1, rate),
        }
    }
    /// `amount` is the level of the chorus, 0 to leave the sound untouched. It
    /// glides from the last one.
    pub fn render(&mut self, clock: &Clock, amount: f32, left: &mut [f32], right: &mut [f32]) {
        self.amount.aim([amount]);
        let wanted = amount > 0. || !self.amount.settled();
        let (working, starting) = self.tail.step(wanted, left.len());
        if !working {
            return;
        }
        if starting {
            self.line.clear();
            self.split.past = [0.; 2];
        }
        for swing in &mut self.swings {
            swing.follow(clock, starting);
        }
        let mut at = 0;
        while at < left.len() {
            let (count, [amount], [slope]) = self.amount.span(SPAN.min(left.len() - at));
            let (l, r) = (&mut left[at..][..count], &mut right[at..][..count]);
            at += count;
            // The level acts on what enters the line, so that the copies fade
            // in from silence even when the effect has just been switched on.
            let mut bright = [0.; SPAN];
            for n in 0..count {
                let level = amount + n as f32 * slope;
                bright[n] = self.split.tick(level * (l[n] + r[n])).1;
            }
            self.line.write(&bright[..count]);
            let [a, b] = self.swings.each_mut().map(|swing| swing.next(count));
            let (delay, reach) = (0.0121 * self.rate, 0.0028 * self.rate);
            let a = self.line.read(count, delay, reach, &a);
            let (delay, reach) = (0.0232 * self.rate, -0.00191 * self.rate);
            let b = self.line.read(count, delay, reach, &b);
            for n in 0..count {
                let dry = 1. - 0.49 * (amount + n as f32 * slope);
                l[n] = dry * l[n] + a[n] + LEAK * b[n];
                r[n] = dry * r[n] + b[n] + LEAK * a[n];
            }
        }
        self.split.settle();
    }
}
// What a copy panned to 98 % leaves on the other side.
const LEAK: f32 = 0.0157;

// Where the sound goes in a rotary speaker, and how much of it.
const DIRECT: usize = 0;
const CONTOUR: usize = 1;
const CLEAN: usize = 2;
const PHASED: usize = 3;
const WET: usize = 4;
type Gains = [f32; 5];

// Left and right, in the double precision that the lows need in a filter.
type Frame = [f64; 2];

// All-pass filters of the second order, one after the other. A row of two keeps
// a processor busier than the same filters one by one, or all together.
#[derive(Clone, Copy)]
struct Row<const N: usize> {
    // The last two frames that entered the first filter and that left each.
    input: [Frame; 2],
    outputs: [[Frame; 2]; N],
    // Both coefficients of each filter at the next frame.
    designs: [[f64; 2]; N],
}
impl<const N: usize> Row<N> {
    fn new() -> Self {
        Self {
            input: [[0.; 2]; 2],
            outputs: [[[0.; 2]; 2]; N],
            designs: [[0.; 2]; N],
        }
    }
    // The coefficients move in straight lines to those of the frame that
    // follows the last one.
    #[inline(always)]
    fn render(&mut self, next: [[f64; 2]; N], frames: &mut [Frame]) {
        let share = 1. / frames.len() as f64;
        let (mut input, mut outputs, mut designs) = (self.input, self.outputs, self.designs);
        let slopes: [[f64; 2]; N] = from_fn(|k| from_fn(|i| share * (next[k][i] - designs[k][i])));
        for frame in frames {
            let mut x = *frame;
            let [mut x1, mut x2] = input;
            input = [x, x1];
            for k in 0..N {
                let [a, b] = designs[k];
                let [y1, y2] = outputs[k];
                let y = [0, 1].map(|c| x2[c] + b * (x[c] - y2[c]) + a * (x1[c] - y1[c]));
                outputs[k] = [y, y1];
                designs[k] = [a + slopes[k][0], b + slopes[k][1]];
                (x, x1, x2) = (y, y1, y2);
            }
            *frame = x;
        }
        (self.input, self.outputs, self.designs) = (input, outputs, next);
    }
    fn settle(&mut self) {
        let past = self.outputs.iter().chain([&self.input]).flatten().flatten();
        if past.fold(0., |sum, x| sum + x.abs()) < 1e-15 {
            *self = Self {
                designs: self.designs,
                ..Self::new()
            };
        }
    }
}

// The mouth of a speaker that opens and closes, then six all-pass filters.
struct Phaser {
    rate: f64,
    sweep: Swing,
    // What an all-pass filter turns around, and no more, is a band-pass one.
    mouth: Row<1>,
    stages: [Row<2>; 3],
}
impl Phaser {
    fn new(rate: f32) -> Self {
        Self {
            rate: rate as f64,
            sweep: Swing::new(0.635, 1.67, rate),
            mouth: Row::new(),
            stages: [Row::new(); 3],
        }
    }
    fn follow(&mut self, clock: &Clock, starting: bool) {
        self.sweep.follow(clock, starting);
        if starting {
            let (mouth, stages) = self.aim(self.sweep.sine.0);
            self.mouth = Row {
                designs: mouth,
                ..Row::new()
            };
            self.stages = stages.map(|designs| Row {
                designs,
                ..Row::new()
            });
        }
    }
    fn aim(&self, sweep: f64) -> ([[f64; 2]; 1], [[[f64; 2]; 2]; 3]) {
        let design = |hz: f64, damping: f64| {
            // The first terms of a tangent.
            let x = PI * hz / self.rate;
            let xx = x * x;
            let t = x * (1. + xx * (1. / 3. + xx * (2. / 15. + xx * 17. / 315.)));
            let share = 1. / (1. + t * (t + damping));
            [2. * (t * t - 1.) * share, (1. + t * (t - damping)) * share]
        };
        let mouth = 576. * (1770. / 1200. * sweep as f32).exp2() as f64;
        let stage = |hz: f64| design(hz * (1. - 0.68 * sweep), 1. / 0.81);
        let stages = [[260., 610.], [870., 1360.], [1820., 3300.]];
        ([design(mouth, 1. / 1.48)], stages.map(|row| row.map(stage)))
    }
    // Leaves the clean and the phased sound, and the sum of the channels for
    // the horn.
    #[inline(always)]
    fn render(
        &mut self,
        (now, slope): (&Gains, &Gains),
        l: &mut [f32],
        r: &mut [f32],
        mono: &mut [f32; SPAN],
    ) {
        let count = l.len();
        let sweep = self.sweep.next(count).at(count);
        let (mouth, stages) = self.aim(sweep as f64);
        let gain = |k: usize, n: usize| (now[k] + n as f32 * slope[k]) as f64;
        let mut keys = [[0.; 2]; SPAN];
        for n in 0..count {
            keys[n] = [l[n] as f64, r[n] as f64];
        }
        let mut turned = keys;
        self.mouth.render(mouth, &mut turned[..count]);
        for n in 0..count {
            let (direct, contour) = (gain(DIRECT, n), 0.5 * gain(CONTOUR, n));
            keys[n] = [0, 1].map(|c| direct * keys[n][c] + contour * (keys[n][c] - turned[n][c]));
        }
        let mut phased = keys;
        for (row, next) in self.stages.iter_mut().zip(stages) {
            row.render(next, &mut phased[..count]);
        }
        for n in 0..count {
            let (clean, wet) = (gain(CLEAN, n), gain(PHASED, n));
            let out = [0, 1].map(|c| (clean * keys[n][c] + wet * phased[n][c]) as f32);
            [l[n], r[n]] = out;
            mono[n] = (keys[n][0] + keys[n][1]) as f32;
        }
    }
    fn settle(&mut self) {
        self.mouth.settle();
        for row in &mut self.stages {
            row.settle();
        }
    }
}

// A horn and the drum below it, which turn at their own speeds. Each is
// between two microphones: coming closer to one it leaves the other.
struct Horn {
    rate: f64,
    split: Split,
    lines: [Line; 2],
    turns: [Swing; 2],
}
struct Rotor {
    delay: f64,
    reach: f64,
    level: f32,
    beam: f32,
    // What a microphone leaves on the other side.
    leak: f32,
}
const ROTORS: [Rotor; 2] = [
    // Two microphones panned to 78 %, each with the whole sound.
    Rotor {
        delay: 0.0039,
        reach: 0.00174,
        level: 0.6114,
        beam: 0.3785,
        leak: 0.1745,
    },
    // To 98 %.
    Rotor {
        delay: 0.0057,
        reach: 0.00291,
        level: 0.77,
        beam: 0.46,
        leak: 0.0157,
    },
];
impl Horn {
    fn new(rate: f32) -> Self {
        Self {
            rate: rate as f64,
            split: Split::new(750., SQRT_2, rate as f64),
            lines: ROTORS.map(|rotor| Line::new((rotor.delay + rotor.reach) as f32 * rate)),
            turns: [Swing::new(0.76, 0., rate), Swing::new(0.639, 0., rate)],
        }
    }
    fn follow(&mut self, clock: &Clock, starting: bool) {
        for (turn, line) in self.turns.iter_mut().zip(&mut self.lines) {
            turn.follow(clock, starting);
            if starting {
                line.clear();
            }
        }
        if starting {
            self.split.past = [0.; 2];
        }
    }
    #[inline(always)]
    fn render(&mut self, mono: &[f32], l: &mut [f32], r: &mut [f32]) {
        let count = mono.len();
        let mut bands = [[0.; SPAN]; 2];
        for n in 0..count {
            (bands[0][n], bands[1][n]) = self.split.tick(mono[n]);
        }
        for (i, rotor) in ROTORS.iter().enumerate() {
            let line = &mut self.lines[i];
            line.write(&bands[i][..count]);
            let swing = self.turns[i].next(count);
            let (delay, reach) = (rotor.delay * self.rate, rotor.reach * self.rate);
            let a = line.read(count, delay, -reach, &swing);
            let b = line.read(count, delay, reach, &swing);
            for n in 0..count {
                let beam = rotor.beam * swing.at(n);
                let a = (rotor.level + beam) * a[n];
                let b = (rotor.level - beam) * b[n];
                l[n] += a + rotor.leak * b;
                r[n] += b + rotor.leak * a;
            }
        }
    }
}

/// A phaser and a rotary speaker, alone or one into the other.
pub struct Rotary {
    gains: Glide<5>,
    phaser: Phaser,
    phasing: Tail,
    horn: Horn,
    turning: Tail,
}
impl Rotary {
    pub fn new(rate: f32) -> Self {
        Self {
            gains: Glide::new(rate),
            phaser: Phaser::new(rate),
            phasing: Tail::new(0., rate),
            horn: Horn::new(rate),
            turning: Tail::new(0.04, rate),
        }
    }
    /// `phaser` is the depth of the phaser, `spin` whether the horn turns. Both
    /// glide, and with neither the sound is untouched.
    pub fn render(
        &mut self,
        clock: &Clock,
        phaser: f32,
        spin: bool,
        left: &mut [f32],
        right: &mut [f32],
    ) {
        let phased = phaser > 0.;
        let mut gains = [1., 0., 1., 0., 0.];
        if phased {
            gains = [(1. - phaser).max(0.064), 1.94 * phaser, 0.6, 0.5, 0.];
        }
        if spin {
            (gains[CLEAN], gains[WET]) = (0.27, 0.88);
        }
        self.gains.aim(gains);
        let moving = !self.gains.settled();
        let (phasing, starting) = self.phasing.step(phased || moving, left.len());
        if phasing {
            self.phaser.follow(clock, starting);
        }
        let (turning, starting) = self.turning.step(spin || moving, left.len());
        if turning {
            self.horn.follow(clock, starting);
        }
        let mut at = 0;
        while at < left.len() && (phasing || turning) {
            let (count, now, slope) = self.gains.span(SPAN.min(left.len() - at));
            let (l, r) = (&mut left[at..][..count], &mut right[at..][..count]);
            at += count;
            let mut mono = [0.; SPAN];
            if phasing {
                self.phaser.render((&now, &slope), l, r, &mut mono);
            } else {
                for n in 0..count {
                    mono[n] = l[n] + r[n];
                    let clean = now[CLEAN] + n as f32 * slope[CLEAN];
                    (l[n], r[n]) = (clean * l[n], clean * r[n]);
                }
            }
            if turning {
                for (n, x) in mono.iter_mut().enumerate() {
                    *x *= now[WET] + n as f32 * slope[WET];
                }
                self.horn.render(&mono[..count], l, r);
            }
        }
        self.phaser.settle();
        self.horn.split.settle();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::{sine, Filter, Noise};
    type Sound = [Vec<f32>; 2];

    // One of the effects, always with the same settings.
    enum Effect {
        Chorus(Ensemble, f32),
        Rotary(Rotary, f32, bool),
    }
    impl Effect {
        fn chorus(rate: f32, amount: f32) -> Self {
            Self::Chorus(Ensemble::new(rate), amount)
        }
        fn rotary(rate: f32, phaser: f32, spin: bool) -> Self {
            Self::Rotary(Rotary::new(rate), phaser, spin)
        }
        // Plays a sound from a frame of the song, in blocks of these sizes. A
        // lap is eight seconds long.
        fn play(&mut self, rate: f32, from: usize, sizes: &[usize], sound: &Sound) -> Sound {
            let [mut left, mut right] = sound.clone();
            let (mut at, mut sizes) = (0, sizes.iter().cycle());
            while at < left.len() {
                let end = (at + sizes.next().unwrap()).min(left.len());
                let (l, r) = (&mut left[at..end], &mut right[at..end]);
                let clock = Clock {
                    rate,
                    position: (from + at) as f64,
                    period: 8. * rate as f64,
                };
                match self {
                    Self::Chorus(chorus, amount) => chorus.render(&clock, *amount, l, r),
                    Self::Rotary(rotary, phaser, spin) => {
                        rotary.render(&clock, *phaser, *spin, l, r)
                    }
                }
                at = end;
            }
            [left, right]
        }
    }
    fn noise(frames: usize) -> Sound {
        let mut noise = Noise(77);
        let left: Vec<f32> = (0..frames).map(|_| 0.3 * noise.next()).collect();
        [left.clone(), left]
    }
    fn tones(hz: impl Iterator<Item = f64>, rate: f32, frames: usize) -> Sound {
        let mut x = vec![0.; frames];
        for (k, hz) in hz.enumerate() {
            let phase = 0.37 * (k * k) as f64;
            for (n, x) in x.iter_mut().enumerate() {
                *x += sine((hz * n as f64 / rate as f64 + phase).fract() as f32);
            }
        }
        [x.clone(), x]
    }
    fn power(x: impl Iterator<Item = f32>) -> f32 {
        let (sum, count) = x.fold((0., 0.), |(sum, n), x| (sum + x as f64 * x as f64, n + 1.));
        (sum / count) as f32
    }
    fn db(x: f32) -> f32 {
        10. * x.max(1e-30).log10()
    }
    // The error between two sounds compared with their level.
    fn error(a: &Sound, b: &Sound) -> f32 {
        let pairs = || a.iter().flatten().zip(b.iter().flatten());
        db(power(pairs().map(|(a, b)| a - b)) / power(pairs().map(|(a, _)| *a)))
    }
    fn band(sound: &Sound, hz: f32, q: f32, rate: f32) -> Sound {
        sound.clone().map(|x| {
            let mut filter = Filter::new(hz, q, rate);
            x.into_iter().map(|x| filter.tick(x).1).collect()
        })
    }

    #[test]
    fn level_and_width_are_those_of_the_nodes_of_a_browser() {
        // Gain and share of the side signal over a lap, for a chord of 24 tones
        // from 200 to 4000 Hz in mono, measured on the biquads, delays and
        // panners that made these effects before.
        for rate in [32000., 44100., 48000., 96000., 192000.] {
            let (start, lap) = (rate as usize / 5, 8 * rate as usize);
            let chord = (0..24).map(|k| 200. * 20_f64.powf(k as f64 / 23.));
            let sound = tones(chord, rate, start + lap);
            for (mut effect, gain, width) in [
                (Effect::chorus(rate, 0.36), 1.11, -5.47),
                (Effect::rotary(rate, 1., false), -2.58, -300.),
                (Effect::rotary(rate, 0., true), 2.82, -1.6),
                (Effect::rotary(rate, 1.01, true), 3.4, -3.03),
            ] {
                let [l, r] = effect.play(rate, 0, &[128], &sound);
                let both = || l.iter().zip(&r).skip(start);
                let mid = power(both().map(|(l, r)| 0.5 * (l + r)));
                let side = power(both().map(|(l, r)| 0.5 * (l - r)));
                let level = db((mid + side) / power(sound[0].iter().skip(start).copied()));
                assert!((level - gain).abs() < 0.08, "{rate}: {level} for {gain} dB");
                let share = db(side / mid);
                assert!(
                    (share - width).abs() < 0.08,
                    "{rate}: {share} for {width} dB"
                );
            }
        }
    }
    #[test]
    fn a_moving_delay_keeps_the_top_end() {
        for (hz, loss, noise) in [
            (1000., 0.01, -65.),
            (10000., 0.05, -50.),
            (16000., 0.1, -40.),
        ] {
            let rate = 44100.;
            let mut line = Line::new(0.03 * rate);
            let mut wrong = 0.;
            let mut level = 0.;
            let [mut x, _] = tones([hz as f64].into_iter(), rate, 16 * 4000);
            // Also that of the end of a note, 120 dB down.
            x.iter_mut().for_each(|x| *x *= 1e-6);
            for (at, x) in x.chunks(16).enumerate() {
                line.write(x);
                // The fastest delay of the chorus goes by a hundredth of a
                // frame at each frame.
                let start = 0.0001 * (16 * at) as f64;
                let swing = Arc {
                    start,
                    slope: 0.0001,
                    bend: 0.,
                };
                let y = line.read(16, 300., 100., &swing);
                for (n, y) in y.into_iter().enumerate().filter(|_| at > 100) {
                    let time = (16 * at + n) as f64;
                    let time = time - 300. - 100. * (start + 0.0001 * n as f64);
                    let ideal = (TAU * hz as f64 * time / rate as f64).sin();
                    let y = 1e6 * y as f64;
                    level += (y * ideal) / 0.5 / (16. * 3899.);
                    wrong += (y - ideal).powi(2) / 0.5 / (16. * 3899.);
                }
            }
            let level = 2. * db(level as f32);
            assert!(level.abs() < loss, "{level} dB at {hz} Hz");
            assert!(db(wrong as f32) < noise, "{} at {hz}", db(wrong as f32));
        }
    }
    #[test]
    fn blocks_of_any_size_give_the_same_sound() {
        for rate in [32000., 48000.] {
            let sound = noise(2 * rate as usize);
            let effects = || {
                [
                    Effect::chorus(rate, 0.5),
                    Effect::rotary(rate, 1.3, false),
                    Effect::rotary(rate, 0.6, true),
                ]
            };
            for (mut a, mut b) in effects().into_iter().zip(effects()) {
                let a = a.play(rate, 0, &[128], &sound);
                let b = b.play(rate, 0, &[1, 37, 128, 5, 90, 64, 3, 111], &sound);
                assert!(error(&a, &b) < -100., "{}", error(&a, &b));
            }
        }
    }
    #[test]
    fn each_lap_sounds_like_the_one_before() {
        let rate = 44100.;
        let frames = 8 * rate as usize;
        let lap = noise(frames);
        for mut effect in [Effect::chorus(rate, 0.4), Effect::rotary(rate, 1.1, true)] {
            effect.play(rate, 0, &[128], &lap);
            let second = effect.play(rate, frames, &[128], &lap);
            let third = effect.play(rate, 2 * frames, &[128], &lap);
            assert!(error(&second, &third) < -110., "{}", error(&second, &third));
        }
    }
    #[test]
    fn without_effect_the_sound_is_untouched() {
        let rate = 48000.;
        let sound = noise(24000);
        for mut effect in [Effect::chorus(rate, 0.), Effect::rotary(rate, 0., false)] {
            assert!(effect.play(rate, 0, &[128], &sound) == sound);
            // The same after it has been on for a while.
            match &mut effect {
                Effect::Chorus(_, amount) => *amount = 0.7,
                Effect::Rotary(_, phaser, spin) => (*phaser, *spin) = (1., true),
            }
            assert!(effect.play(rate, 0, &[128], &sound) != sound);
            match &mut effect {
                Effect::Chorus(_, amount) => *amount = 0.,
                Effect::Rotary(_, phaser, spin) => (*phaser, *spin) = (0., false),
            }
            effect.play(rate, 0, &[128], &sound);
            assert!(effect.play(rate, 0, &[128], &sound) == sound);
        }
    }
    #[test]
    fn changes_and_jumps_of_the_song_never_click() {
        let rate = 48000.;
        let sound = tones([150.].into_iter(), rate, 12000);
        // The tone itself is 71 dB down up there.
        let clicks = |sound: &Sound| {
            let high = band(&band(sound, 8000., 0.7, rate), 8000., 0.7, rate);
            let loudest = high
                .iter()
                .flat_map(|x| &x[2400..])
                .fold(0_f32, |a, x| a.max(x.abs()));
            2. * db(loudest)
        };
        let mut chorus = Ensemble::new(rate);
        let mut rotary = Rotary::new(rate);
        let mut outputs = [sound.clone(), sound.clone()];
        for at in (0..12000).step_by(96) {
            let part = at / 1920;
            let clock = Clock {
                rate,
                // Somewhere else in the song at every change but the first.
                position: (at + 7001 * part) as f64,
                period: 3. * rate as f64,
            };
            let [[l, r], [left, right]] = &mut outputs;
            let amount = [0., 0.6, 0.6, 0.1, 0., 0.5, 0.][part];
            chorus.render(&clock, amount, &mut l[at..at + 96], &mut r[at..at + 96]);
            let (phaser, spin) = [
                (0., false),
                (1.2, false),
                (1.2, true),
                (0., true),
                (0.3, true),
                (0.3, false),
                (0., false),
            ][part];
            let (l, r) = (&mut left[at..at + 96], &mut right[at..at + 96]);
            rotary.render(&clock, phaser, spin, l, r);
        }
        for output in &outputs {
            assert!(clicks(output) < -64., "{}", clicks(output));
        }
    }
    #[test]
    fn a_sound_that_ends_leaves_exact_silence() {
        for rate in [32000., 192000.] {
            for mut effect in [Effect::chorus(rate, 1.), Effect::rotary(rate, 1.3, true)] {
                let quarter = rate as usize / 4;
                let sound = noise(quarter);
                effect.play(rate, 0, &[128], &sound);
                let silence = [vec![0.; 2 * quarter], vec![0.; 2 * quarter]];
                let end = effect.play(rate, quarter, &[128], &silence);
                assert!(end.iter().all(|x| x[quarter..].iter().all(|x| *x == 0.)));
                assert!(end.iter().flatten().all(|x| *x == 0. || x.abs() > 1e-30));
                // What has almost ended is over for the delays.
                let faint = sound.map(|x| x.into_iter().map(|x| 1e-30 * x).collect());
                effect.play(rate, 0, &[128], &faint);
                let lines = match &effect {
                    Effect::Chorus(chorus, _) => std::slice::from_ref(&chorus.line),
                    Effect::Rotary(rotary, ..) => &rotary.horn.lines,
                };
                assert!(lines.iter().all(|line| line.data.iter().all(|x| *x == 0.)));
            }
        }
    }
}
