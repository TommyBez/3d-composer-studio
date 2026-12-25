//! Band-limited oscillators and the filters behind them.
use super::Key;
use crate::math::{crossings, folded, resume, travel, Chunk, Edges, Filter, Lowpass, CHUNK};
use crate::simd::F4;
use std::f32::consts::{PI, SQRT_2};

// One oscillator with sharp edges: its interval, its levels on the two sides,
// its phase and that of the wave inside it, if it has one.
#[derive(Clone, Copy)]
pub struct Voice {
    ratio: f32,
    pub levels: [f32; 2],
    pub phase: f32,
    pub inner: f32,
}

// A few of them on the same note, each drawn over a whole chunk at once.
pub struct Voices<const N: usize> {
    voices: [Voice; N],
    edges: Edges,
}
impl<const N: usize> Voices<N> {
    // Each voice is a ratio, a level and a pan. The starts are scattered over
    // a part of the cycle: zero gives the same attack to every note.
    pub fn new(key: &mut Key, scatter: f32, voices: [(f32, f32, f32); N]) -> Self {
        let voices = voices.map(|(ratio, level, pan)| {
            let start = key.noise.next().abs() * scatter;
            Voice {
                ratio,
                levels: [level * (1. - pan), level * (1. + pan)],
                phase: (key.elapsed * key.hz * ratio + start).fract(),
                inner: 0.,
            }
        });
        Self {
            voices,
            edges: Edges::new(),
        }
    }

    pub fn detune(&mut self, voice: usize, ratio: f32) {
        self.voices[voice].ratio = ratio;
    }

    // The wave receives the number of the voice, the voice and its phase, which
    // grows without folding over the chunk.
    #[inline(always)]
    pub fn render(
        &mut self,
        pitch: &Chunk,
        left: &mut Chunk,
        right: &mut Chunk,
        wave: impl Fn(usize, &mut Edges, &mut Voice, &Chunk),
    ) {
        let way = travel(pitch);
        // Nothing is left of a voice close to the rate itself.
        let highest = 0.9 * CHUNK as f32 / way[CHUNK - 1];
        for (i, voice) in self.voices.iter_mut().enumerate() {
            let ratio = voice.ratio.min(highest);
            let line = way.map(|x| voice.phase + ratio * x);
            wave(i, &mut self.edges, voice, &line);
        }
        self.edges.flush(left, right);
    }

    pub fn saws(&mut self, pitch: &Chunk, left: &mut Chunk, right: &mut Chunk) {
        self.render(pitch, left, right, |_, edges, voice, line| {
            edges.saw(&mut voice.phase, line, voice.levels)
        });
    }
}

// A saw silenced for the rest of the cycle beyond a moving width, around its
// own mean: the width can move without moving the whole wave.
#[inline(always)]
pub fn chopped(edges: &mut Edges, voice: &mut Voice, line: &Chunk, width: &Chunk) {
    let (one, levels) = (F4::splat(1.), voice.levels);
    let closing: Chunk = std::array::from_fn(|i| line[i] - width[i]);
    edges.draw(levels, |i| {
        let (p, w) = (F4::load(&line[i..]), F4::load(&width[i..]));
        let open = p.floor() - F4::load(&closing[i..]).floor();
        let p = folded(p);
        (p + p - one) * open - w * (w - one)
    });
    // Silence is flat: its two ends are also corners of the slope.
    let slope = levels.map(|x| x * 2. * (line[CHUNK - 1] - line[0]) / (CHUNK - 1) as f32);
    crossings(resume(&mut voice.phase, line), line, |i, since| {
        edges.jump(i, since, levels.map(|x| -x));
        edges.turn(i, since, slope);
    });
    crossings(resume(&mut voice.inner, &closing), &closing, |i, since| {
        edges.jump(i, since, levels.map(|x| x * (1. - 2. * width[i])));
        edges.turn(i, since, slope.map(|x| -x));
    });
}

// A saw restarted at every cycle of a slower one, around its own mean. The time
// of each edge follows from the phase of the master, before and after the
// restart.
#[inline(always)]
pub fn synced(edges: &mut Edges, voice: &mut Voice, line: &Chunk, ratio: &Chunk) {
    let levels = voice.levels;
    let mut wave = [0.; CHUNK];
    for i in 0..CHUNK {
        let phase = line[i] - line[i].floor();
        let (ratio, cycle) = (ratio[i], 1. / ratio[i]);
        let turns = phase * ratio;
        let whole = ratio.ceil() - 1.;
        let cut = ratio - whole;
        let restarted = phase < voice.phase;
        let speed = phase - voice.phase + if restarted { 1. } else { 0. };
        let mut fall = |at: f32, height: f32| {
            let since = ((phase - at) / speed).clamp(0., 1.);
            edges.jump(i, since, levels.map(|x| -height * x));
        };
        let mut next = voice.inner.floor() + 1.;
        if restarted {
            while next <= whole {
                fall(next * cycle - 1., 2.);
                next += 1.;
            }
            fall(0., 2. * cut);
            next = 1.;
        }
        while next <= turns {
            fall(next * cycle, 2.);
            next += 1.;
        }
        (voice.phase, voice.inner) = (phase, turns);
        wave[i] = 2. * (turns - turns.floor()) - 1. + cut * (1. - cut) * cycle;
    }
    edges.draw(levels, |i| F4::load(&wave[i..]));
}

// Groups of four oscillators, each with its interval, level and position.
pub struct Stack<const N: usize> {
    phases: [F4; N],
    ratios: [F4; N],
    left: [F4; N],
    right: [F4; N],
}
impl<const N: usize> Stack<N> {
    // Each voice is a ratio, a level and a pan. The starts are scattered over
    // a part of the cycle: zero gives the same attack to every note.
    pub fn new(key: &mut Key, scatter: f32, voices: &[(f32, f32, f32)]) -> Self {
        let voice = |i: usize| voices.get(i).copied().unwrap_or((1., 0., 0.));
        let pack = |f: &mut dyn FnMut(usize) -> f32| -> [F4; N] {
            std::array::from_fn(|k| F4::new(std::array::from_fn(|i| f(4 * k + i))))
        };
        Self {
            phases: pack(&mut |i| {
                let start = key.noise.next().abs() * scatter;
                (key.elapsed * key.hz * voice(i).0 + start).fract()
            }),
            ratios: pack(&mut |i| voice(i).0),
            left: pack(&mut |i| voice(i).1 * (1. - voice(i).2)),
            right: pack(&mut |i| voice(i).1 * (1. + voice(i).2)),
        }
    }

    // The wave receives the sample, the group, its phases and its steps.
    #[inline(always)]
    pub fn render(
        &mut self,
        pitch: &Chunk,
        left: &mut Chunk,
        right: &mut Chunk,
        wave: impl Fn(usize, usize, F4, F4) -> F4,
    ) {
        for i in 0..CHUNK {
            let base = F4::splat(pitch[i]);
            let (mut l, mut r) = (F4::splat(0.), F4::splat(0.));
            for k in 0..N {
                let dx = (base * self.ratios[k]).min(F4::splat(0.45));
                let y = wave(i, k, self.phases[k].step(dx), dx);
                l = l + y * self.left[k];
                r = r + y * self.right[k];
            }
            let out = l.sums(r);
            left[i] += out.first();
            right[i] += out.second();
        }
    }
}

// Four poles, flat at a resonance of one.
pub struct Steep(Lowpass, Lowpass);
impl Steep {
    pub fn new() -> Self {
        let still = Filter::new(1000., 1., 44100.);
        Self(Lowpass::new(still), Lowpass::new(still))
    }
    pub fn render(
        &mut self,
        cutoff: f32,
        resonance: f32,
        rate: f32,
        left: &mut Chunk,
        right: &mut Chunk,
    ) {
        self.0.tune(Filter::new(cutoff, 0.541, rate));
        self.1.tune(Filter::new(cutoff, 1.307 * resonance, rate));
        self.0.render(left, right);
        self.1.render(left, right);
    }
}

// The diode ladder of a small silver box. Its four stages load each other, the
// first with half of the capacitance. The feedback clips and spares the lows.
pub struct Diode {
    state: F4,
    lows: f32,
}
impl Diode {
    pub fn new() -> Self {
        Self {
            state: F4::splat(0.),
            lows: 0.,
        }
    }
    // The loop reaches self-oscillation at a feedback of 17.
    pub fn render(&mut self, cutoff: f32, feedback: f32, rate: f32, x: &mut Chunk) {
        let g = (PI * (cutoff / rate).min(0.42)).tan() / SQRT_2;
        let spare = 1. - (-2. * PI * 38. / rate).exp();
        // The implicit step is a tridiagonal system. Its inverse, a column for
        // each stage, holds for the whole chunk.
        let whole = 1. + 2. * g;
        let first = 2. * g / whole;
        let pivot = 1. / (whole - g * first);
        let second = g * pivot;
        let third = g / (whole - g * second);
        let fourth = 1. / (whole - g * third);
        let column = |b: [f32; 4]| {
            let one = b[0] / whole;
            let two = (b[1] + g * one) * pivot;
            let three = (b[2] + g * two) * third / g;
            let four = (b[3] + g * three) * fourth;
            let three = three + third * four;
            let two = two + second * three;
            F4::new([one + first * two, two, three, four])
        };
        let a = column([1., 0., 0., 0.]);
        let b = column([0., 1., 0., 0.]);
        let c = column([0., 0., 1., 0.]);
        let d = column([0., 0., 0., 1.]);
        let entry = a * F4::splat(2. * g);
        let direct = entry.fourth();
        let solve = 1. / (1. + direct * feedback);
        let mut s = self.state;
        for x in x {
            let still = (a * F4::splat(s.first()) + b * F4::splat(s.second()))
                + (c * F4::splat(s.third()) + d * F4::splat(s.fourth()));
            let input = *x + feedback * self.lows;
            let back = clip((still.fourth() + direct * input) * solve);
            self.lows += spare * (back - self.lows);
            let y = still + entry * F4::splat(input - feedback * back);
            s = y + y - s;
            *x = y.fourth();
        }
        self.state = s;
    }
}

// Flat beyond one and a half, without the division of a hyperbolic tangent.
#[inline(always)]
fn clip(x: f32) -> f32 {
    let x = x.clamp(-1.5, 1.5);
    x - x * x * x * (4. / 27.)
}
