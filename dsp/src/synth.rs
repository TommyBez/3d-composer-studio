use crate::math::{
    cents, harmonic, pole, saturate, saturates, sine, sines, step, travel, Chunk, Edges, Filter,
    Lowpass, Noise, CHUNK,
};
use crate::simd::F4;
use crate::{Driver, Note, Sound};

// Halves the rate of the organ: flat to 16 kHz, 41 dB down from 28. The middle
// coefficient is one half and every other one around it is zero.
const HALVE: [f32; 4] = [0.3125016, -0.0859847, 0.0367243, -0.0132413];
// The samples that this filter still needs from the last chunk.
const LATE: usize = 8;

pub(crate) struct Synth {
    gesture: crate::Gesture,
    sound: Sound,
    // Seven oscillators: phases, intervals and levels on the two sides. Some
    // have a second edge that moves on its own.
    phases: [f32; 7],
    seconds: [f32; 3],
    detune: [f32; 7],
    levels: [[f32; 2]; 7],
    edges: Edges,
    late: [[f32; LATE]; 2],
    lfo: f32,
    lfo_speed: f32,
    increment: f32,
    drift: f32,
    drift_rate: f32,
    slide: f32,
    slide_step: f32,
    decay: f32,
    decay_pole: f32,
    accent: f32,
    accent_pole: f32,
    fixed: f32,
    motion: f32,
    breath: Noise,
    filter: Lowpass,
    capacitor: Filter,
    color: Filter,
    rate: f32,
    cutoff: f32,
    wind: f32,
    wind_rate: f32,
    level: f32,
    mask: [f32; 6],
}

impl Synth {
    pub fn play(n: &Note) -> (Driver, f32, f32, f32) {
        use Sound::*;
        let mut rand = Noise(n.seed);
        let mut phases = [0.; 7];
        let mut detune = [1.; 7];
        let mut levels = [[0.; 2]; 7];
        let mut lfo_speed = 4.95;
        let mut scoop = 0.;
        let mut slide_time = 0.019;
        let mut slide: f32 = 0.;
        let v = n.v;
        let energy = (n.touch * 0.68 + 0.32 * v).clamp(0.01, 1.);
        let (rise, fall, gain, cutoff, decay, sustain, spread) = match n.sound {
            Organ => (0.017, 0.444, 0.049, 5050., 0.155, 0.87, 2.45),
            Poly => (0.033, 0.57, 0.083, 3370., 0.44, 0.78, 10.2),
            Pad => (0.123, 1.35, 0.092, 1710., 0.72, 0.80, 11.0),
            Strings => (0.093, 0.815, 0.09, 4640., 0.42, 0.86, 14.5),
            Lead | Pulse => {
                let lead = n.sound == Lead;
                // Portamento is reserved for a connected phrase. A detached
                // note has its own articulation, even at a large pitch jump.
                let connected = n.glide != 0.;
                if connected {
                    scoop = n.glide * 100.;
                    slide_time = 0.012 + 0.027 * n.motion;
                } else if n.gate > 0.67 && lead {
                    scoop = -925. * n.motion;
                    slide = 0.15 + 0.24 * n.motion;
                    slide_time = 0.086;
                }
                lfo_speed = 4.87 + rand.next() * 0.42;
                (
                    if connected {
                        0.017
                    } else if slide > 0. {
                        0.037
                    } else {
                        0.024
                    },
                    0.344,
                    if lead { 0.106 } else { 0.11 },
                    (n.hz * 5.0).clamp(1750., 5150.),
                    0.266,
                    if lead { 0.72 } else { 0.79 },
                    9.75,
                )
            }
            Analog => (
                0.0048,
                0.128,
                0.44,
                (n.hz * 6.4).clamp(279., 1350.),
                0.151,
                0.53,
                4.0,
            ),
            Sub => (0.0061, 0.115, 0.388, n.hz * 4., 0.17, 0.74, 0.0),
            _ => unreachable!(),
        };
        let width = (0.24 + n.motion * 1.52) * spread;
        let inc = n.hz.min(n.rate * 0.43) / n.rate;
        let mut mask = [0.; 6];
        for (i, m) in mask.iter_mut().enumerate() {
            *m = ((0.476 - (i as f32 + 1.) * inc) * 18.).clamp(0., 1.);
        }
        // The last two voices of an ensemble double it at the octaves.
        let (outer, upper, stage) = match n.sound {
            Poly => ([2., 0.5], 0.397 * mask[1], 0.51),
            Pad => ([0.5, 0.5], 0.237, 1.),
            _ => ([1., 1.], 0.237, 1.),
        };
        let lower = if n.sound == Poly { 0.189 } else { 0.237 };
        for i in 0..7 {
            let ratio = [0.0, -0.75, 0.81, -1.32, 1.18, 0.39, -0.28][i];
            let pan = [0., -0.77, 0.77, 0.57, -0.57, 0.24, -0.24][i] * stage;
            let level = [0.43, 0.345, 0.345, 0.345, 0.345, upper, lower][i];
            levels[i] = [level * (1. - pan), level * (1. + pan)];
            detune[i] = cents(width * ratio) * if i > 4 { outer[i - 5] } else { 1. };
            let initial = if matches!(n.sound, Pad | Poly | Strings | Organ) {
                rand.next().abs()
            } else {
                0.0
            };
            phases[i] = (n.elapsed * n.hz * detune[i] + initial).fract();
        }
        let edge = cutoff * (0.39 + energy * 1.12);
        let model = Synth {
            gesture: n.gesture,
            sound: n.sound,
            phases,
            seconds: [0.; 3],
            detune,
            levels,
            edges: Edges::new(),
            late: [[0.; LATE]; 2],
            increment: inc,
            lfo: (rand.next() + 1.) * 0.5,
            lfo_speed: lfo_speed / n.rate,
            drift: if n.elapsed > 0. || n.gesture.present() {
                0.
            } else {
                cents(scoop) - 1.0
            },
            drift_rate: pole(slide_time, n.rate),
            slide: if slide > 0. { 0. } else { 1. },
            slide_step: if slide > 0. {
                1. / (n.rate * slide)
            } else {
                0.
            },
            decay: (-n.elapsed / decay).exp(),
            decay_pole: pole(decay, n.rate),
            accent: (-n.elapsed / 0.039).exp(),
            accent_pole: pole(0.039, n.rate),
            fixed: sustain,
            motion: n.motion,
            breath: rand,
            rate: n.rate,
            cutoff: edge,
            wind: rand.next().abs(),
            wind_rate: (0.36 + rand.next() * 0.16) / n.rate,
            filter: Lowpass::new(Filter::new(edge, 0.68, n.rate)),
            capacitor: Filter::capacitor(n.rate),
            color: Filter::new(
                if n.sound == Organ { 2950. } else { n.hz * 3.4 },
                1.6,
                n.rate,
            ),
            level: energy,
            mask,
        };
        (Driver::Synth(model), rise, fall, gain * v)
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        use Sound::*;
        const ZERO: Chunk = [0.; CHUNK];
        let motion = self.motion;
        // Slow controls first, in parallel: each one only waits for itself.
        let (mut wind, mut vibrato) = (ZERO, ZERO);
        let (mut decay, mut accent) = (ZERO, ZERO);
        // Most chunks are too far from the end of either cycle to reach it.
        let wraps = self.wind.max(self.lfo) + CHUNK as f32 * self.lfo_speed >= 0.99;
        for i in 0..CHUNK {
            if wraps {
                step(&mut self.wind, self.wind_rate);
                step(&mut self.lfo, self.lfo_speed);
            } else {
                self.wind += self.wind_rate;
                self.lfo += self.lfo_speed;
            }
            wind[i] = self.wind;
            vibrato[i] = self.lfo;
            decay[i] = self.decay;
            accent[i] = self.accent;
            self.decay *= self.decay_pole;
            self.accent *= self.accent_pole;
        }
        for i in 0..CHUNK {
            wind[i] = sine(wind[i]);
            vibrato[i] = sine(vibrato[i]);
        }
        self.tune(wind[0], decay[0], accent[0]);
        let depth = match self.sound {
            Lead | Pulse => 0.016,
            Strings => 0.006,
            _ => 0.0014,
        };
        let vibrato_amount = if self.gesture.present() { 0.23 } else { 1.0 };
        let shift = self.glide();
        let (mut pitch, mut pressure) = ([1.; CHUNK], [1.; CHUNK]);
        if self.gesture.present() {
            for (pitch, pressure) in pitch.iter_mut().zip(&mut pressure) {
                (*pitch, *pressure) = self.gesture.tick();
            }
        }
        let mut rate = ZERO;
        let mut amp = ZERO;
        for i in 0..CHUNK {
            rate[i] = self.increment
                * pitch[i]
                * (1.0
                    + shift[i]
                    + (1.0 - decay[i]) * depth * vibrato[i] * motion * vibrato_amount);
            amp[i] = pressure[i] * (self.fixed + (1. - self.fixed) * decay[i]);
        }
        let way = travel(&rate);
        match self.sound {
            Organ => self.organ(&rate, &way, &accent, left),
            Analog | Sub => self.bass(&way, &wind, &decay, left),
            Lead | Pulse => self.lead(&way, &wind, &vibrato, &decay),
            _ => self.ensemble(&way, &wind, &vibrato),
        }
        if !matches!(self.sound, Organ | Analog | Sub) {
            self.edges.flush(left, right);
        }
        if matches!(self.sound, Organ | Analog | Sub) {
            *right = *left;
        }
        if self.sound == Lead && !self.gesture.present() {
            for i in 0..CHUNK {
                amp[i] *= 1.0 + motion * (1.0 - decay[i]) * (0.122 * vibrato[i] + 0.105 * wind[i]);
            }
        }
        if self.sound == Lead {
            for i in 0..CHUNK {
                let air = self.color.tick(self.breath.next()).1 * (0.016 + 0.19 * accent[i]);
                left[i] += air;
                right[i] += air;
            }
        }
        self.filter.render(left, right);
        for i in 0..CHUNK {
            left[i] *= amp[i];
            right[i] *= amp[i];
        }
    }

    // A separate timbral envelope follows the key, even when the
    // amplitude is sustained. The slow modulation stays free per voice.
    fn tune(&mut self, wind: f32, decay: f32, accent: f32) {
        use Sound::*;
        let motion = self.motion;
        let (amount, q) = match self.sound {
            Poly => (
                0.87 + 0.12 * motion * wind + 0.15 * decay - 0.39 * accent,
                0.83,
            ),
            Pad => (
                0.71 + 0.46 * motion * wind + 0.24 * (1. - decay),
                0.84 + 0.19 * motion,
            ),
            Strings => (
                0.85 + 0.14 * motion * wind + 0.18 * decay - 0.27 * accent,
                0.79,
            ),
            Analog => (
                0.45 + 0.81 * decay + 0.49 * accent + 0.17 * wind * motion,
                0.77 + 0.51 * motion,
            ),
            Lead | Pulse => (0.76 + 0.31 * decay + 0.14 * motion * wind, 0.76),
            _ => (0., 0.),
        };
        if amount > 0. {
            self.filter
                .tune(Filter::new(amount * self.cutoff, q, self.rate))
        }
    }

    // A wide upward bend starts gently, opens out, then settles just
    // above the new pitch. Short legato intervals use a faster glide.
    fn glide(&mut self) -> Chunk {
        let mut shift = [0.; CHUNK];
        if self.slide_step > 0. {
            for s in &mut shift {
                if self.slide >= 1. {
                    break;
                }
                let x = self.slide;
                self.slide += self.slide_step;
                *s = self.drift * (1. - x).powi(2) * (1. + 2. * x - 4.1 * x * x)
            }
        } else if self.drift != 0. {
            for s in &mut shift {
                *s = self.drift;
                self.drift *= self.drift_rate;
            }
            // Too small to change a pitch ratio near one.
            if self.drift.abs() < 1e-9 {
                self.drift = 0.
            }
        }
        shift
    }

    fn organ(&mut self, rate: &Chunk, way: &Chunk, accent: &Chunk, out: &mut Chunk) {
        let (wheels, bass) = (self.line(0, 0.5, way), self.line(2, 1., way));
        self.phases[0] = wheels[CHUNK - 1].fract();
        self.phases[2] = bass[CHUNK - 1].fract();
        let mut click = [0.; CHUNK];
        // The square of this envelope is below -140 dB after the key click.
        if accent[0] > 0.0003 {
            for i in 0..CHUNK {
                let noise = self.breath.next();
                click[i] = accent[i] * accent[i] * 0.134 * self.color.tick(noise).1;
            }
        }
        let (energy, mask, all) = (self.level, self.mask, F4::splat);
        let (four_foot, percussion) = (all(0.426 * mask[1]), all(0.39 * energy * mask[2]));
        let (held, two_foot) = (all(0.222 * energy * mask[2]), all(1.32 * energy * mask[3]));
        let (top, upper) = (all(0.071 * energy * mask[5]), all(0.44 * energy * mask[3]));
        let detune = all(self.detune[2]);
        // Four samples, or what lies this part of a sample before them.
        let tone = |i: usize, part: f32| {
            let ago = all(part) * F4::load(&rate[i..]);
            let p = F4::load(&wheels[i..]) - all(0.5) * ago;
            let b = F4::load(&bass[i..]) - detune * ago;
            // Tonewheel drawbars referenced to the 16' rotor. Key percussion
            // uses the third harmonic, leaving the held tone softer.
            let one = (sines(p), sines(p + all(0.25)));
            let two = harmonic(one, one);
            let three = harmonic(one, two);
            let four = harmonic(two, two);
            let six = harmonic(three, three);
            let wheel = one.0 * all(0.12)
                + two.0 * all(0.72)
                + three.0 * all(0.085)
                + four.0 * four_foot
                + six.0 * (held + percussion * F4::load(&accent[i..]))
                + harmonic(four, four).0 * two_foot
                + harmonic(six, six).0 * top
                + F4::load(&click[i..]);
            let tone = wheel + sines(b) * all(0.205) + sines(all(4.) * b) * upper;
            all(0.65) * tone + all(0.62) * saturates(tone * all(0.65))
        };
        // The valve makes new harmonics. Only those of a high note reach half of
        // the rate and fold back: it is computed twice per sample.
        if self.increment < 0.025 {
            for i in (0..CHUNK).step_by(4) {
                tone(i, 0.).store(&mut out[i..]);
            }
            return;
        }
        let mut halves = [[0.; CHUNK + LATE]; 2];
        for ((line, late), part) in halves.iter_mut().zip(&mut self.late).zip([0., 0.5]) {
            line[..LATE].copy_from_slice(late);
            for i in (0..CHUNK).step_by(4) {
                tone(i, part).store(&mut line[LATE + i..]);
            }
            late.copy_from_slice(&line[CHUNK..]);
        }
        let [now, before] = halves;
        for i in (0..CHUNK).step_by(4) {
            let mut y = all(0.5) * F4::load(&now[i + 4..]);
            for (k, h) in HALVE.into_iter().enumerate() {
                let pair = F4::load(&before[i + 4 - k..]) + F4::load(&before[i + 5 + k..]);
                y = y + all(h) * pair;
            }
            y.store(&mut out[i..]);
        }
    }

    // The phase of a voice over the chunk, not folded.
    fn line(&self, voice: usize, bend: f32, way: &Chunk) -> Chunk {
        // Nothing is left of a voice close to the rate itself.
        let highest = 0.9 * CHUNK as f32 / way[CHUNK - 1];
        let ratio = (self.detune[voice] * bend).min(highest);
        way.map(|x| self.phases[voice] + ratio * x)
    }

    fn lead(&mut self, way: &Chunk, wind: &Chunk, vibrato: &Chunk, decay: &Chunk) {
        let lead = self.sound == Sound::Lead;
        let (center, spread) = if lead { (0.94, 0.296) } else { (0.77, 0.45) };
        let (motion, energy) = (self.motion, self.level);
        let [_, two, three, four, ..] = self.mask.map(|x| energy * x);
        let second: Chunk =
            std::array::from_fn(|i| two * (0.273 + 0.38 * decay[i] + 0.1 * motion * wind[i]));
        let (three, four) = (F4::splat(0.207 * three), F4::splat(0.147 * four));
        let width = vibrato.map(|x| 0.40 + 0.082 * x * motion);
        let sides = [
            [center, center],
            [spread, spread * 0.17],
            [spread * 0.17, spread],
        ];
        for (voice, levels) in sides.into_iter().enumerate() {
            let line = self.line(voice, 1., way);
            if lead {
                self.edges.draw(levels, |i| {
                    let p = F4::load(&line[i..]);
                    sines(p)
                        + F4::load(&second[i..]) * sines(p + p)
                        + three * sines(p + p + p)
                        + four * sines(F4::splat(4.) * p)
                });
                let quiet = levels.map(|x| -0.3 * x);
                self.edges.saw(&mut self.phases[voice], &line, quiet);
            } else {
                let last = [&mut self.phases[voice], &mut self.seconds[voice]];
                self.edges.pulse(last, &line, &width, &[1.; CHUNK], levels);
            }
        }
    }

    fn bass(&mut self, way: &Chunk, wind: &Chunk, decay: &Chunk, out: &mut Chunk) {
        let level = 0.94 + 0.59 * self.level;
        let main = self.line(0, 1., way);
        if self.sound == Sound::Analog {
            let sub = self.line(1, 0.5 / self.detune[1], way);
            let second = self.line(2, 1., way);
            self.edges.draw([1.; 2], |i| {
                let (p, sub) = (F4::load(&main[i..]), F4::load(&sub[i..]));
                F4::splat(0.59) * sines(p)
                    + F4::splat(0.27) * sines(sub)
                    + F4::splat(0.24) * sines(p + p) * F4::load(&decay[i..])
            });
            self.phases[1] = sub[CHUNK - 1].fract();
            self.edges.saw(&mut self.phases[0], &main, [-0.39; 2]);
            let last = [&mut self.phases[2], &mut self.seconds[0]];
            let (width, volume) = ([0.41; CHUNK], [1.; CHUNK]);
            self.edges.pulse(last, &second, &width, &volume, [0.24; 2]);
            self.edges.flush(out, &mut [0.; CHUNK]);
            for x in out {
                *x = self.capacitor.tick(saturate(*x * level)).2;
            }
        } else {
            self.phases[0] = main[CHUNK - 1].fract();
            for i in 0..CHUNK {
                let p = main[i];
                // Modulate the upper partials while leaving the sub's
                // fundamental stable on the downbeat.
                let bloom = self.motion * (0.41 * wind[i] + 0.59 * decay[i]);
                let bass = 0.93 * sine(p)
                    + (0.16 + 0.18 * bloom) * sine(2. * p)
                    + (0.04 + 0.06 * bloom) * sine(3. * p);
                out[i] = saturate(bass * level);
            }
        }
    }

    // Seven saws around the note. Two of them are pure tones in the pad and
    // double saws, half open, in the poly.
    fn ensemble(&mut self, way: &Chunk, wind: &Chunk, vibrato: &Chunk) {
        const WANDER: [f32; 7] = [0., -0.003, 0.003, -0.002, 0.002, 0.001, -0.001];
        for (i, wander) in WANDER.into_iter().enumerate() {
            let line = self.line(i, 1. + wander * wind[0] * self.motion, way);
            let levels = self.levels[i];
            match (self.sound, i) {
                (Sound::Pad, 1 | 4) => {
                    self.phases[i] = line[CHUNK - 1].fract();
                    self.edges.draw(levels, |i| {
                        let sway = F4::splat(0.055) * F4::load(&vibrato[i..]);
                        sines(F4::load(&line[i..]) - sway)
                    });
                }
                (Sound::Poly, 1 | 2) => {
                    let twin: Chunk =
                        std::array::from_fn(|k| line[k] + 0.28 + 0.076 * wind[k] * self.motion);
                    let (first, second) = (levels.map(|x| 0.59 * x), levels.map(|x| 0.48 * x));
                    self.edges.saw(&mut self.phases[i], &line, first);
                    self.edges.saw(&mut self.seconds[i], &twin, second);
                }
                _ => self.edges.saw(&mut self.phases[i], &line, levels),
            }
        }
    }
}
