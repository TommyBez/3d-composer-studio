use crate::math::{
    cents, harmonic, pole, pulse, saturate, saw, saws, sine, sines, step, Chunk, Filter, Lowpass,
    Noise, CHUNK,
};
use crate::simd::F4;
use crate::{Driver, Note, Sound};

pub(crate) struct Synth {
    gesture: crate::Gesture,
    sound: Sound,
    // Seven oscillators. The last lane of an ensemble is muted.
    phases: [f32; 8],
    detune: [f32; 8],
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
        let mut phases = [0.; 8];
        let mut detune = [1.; 8];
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
        for i in 0..7 {
            let ratio = [0.0, -0.75, 0.81, -1.32, 1.18, 0.39, -0.28][i];
            detune[i] = cents(width * ratio);
            let initial = if matches!(n.sound, Pad | Poly | Strings | Organ) {
                rand.next().abs()
            } else {
                0.0
            };
            phases[i] = (n.elapsed * n.hz * detune[i] + initial).fract();
        }
        let edge = cutoff * (0.39 + energy * 1.12);
        let mut mask = [0.; 6];
        for (i, m) in mask.iter_mut().enumerate() {
            *m = ((0.476 - (i as f32 + 1.) * inc) * 18.).clamp(0., 1.);
        }
        let model = Synth {
            gesture: n.gesture,
            sound: n.sound,
            phases,
            detune,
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
        match self.sound {
            Organ => self.organ(&rate, &accent, left),
            Lead | Pulse => self.lead(&rate, &wind, &vibrato, &decay, left, right),
            Analog | Sub => self.bass(&rate, &wind, &decay, left),
            Pad => self.ensemble::<true, false>(&rate, &wind, &vibrato, left, right),
            Poly => self.ensemble::<false, true>(&rate, &wind, &vibrato, left, right),
            _ => self.ensemble::<false, false>(&rate, &wind, &vibrato, left, right),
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

    fn organ(&mut self, rate: &Chunk, accent: &Chunk, out: &mut Chunk) {
        let (mut wheel, mut bass) = ([0.; CHUNK], [0.; CHUNK]);
        for i in 0..CHUNK {
            wheel[i] = step(&mut self.phases[0], rate[i] * 0.5);
            bass[i] = step(&mut self.phases[2], rate[i] * self.detune[2]);
        }
        let mut click = [0.; CHUNK];
        // The square of this envelope is below -140 dB after the key click.
        if accent[0] > 0.0003 {
            for i in 0..CHUNK {
                let noise = self.breath.next();
                click[i] = accent[i] * accent[i] * 0.134 * self.color.tick(noise).1;
            }
        }
        let energy = self.level;
        let mask = self.mask;
        for i in 0..CHUNK {
            let (p, b) = (wheel[i], bass[i]);
            // Tonewheel drawbars referenced to the 16' rotor. Key percussion
            // uses the third harmonic, leaving the held tone softer.
            let one = (sine(p), sine(p + 0.25));
            let two = harmonic(one, one);
            let three = harmonic(one, two);
            let four = harmonic(two, two);
            let six = harmonic(three, three);
            let wheel = one.0 * 0.12
                + 0.72 * two.0
                + 0.085 * three.0
                + 0.426 * four.0 * mask[1]
                + (0.222 + accent[i] * 0.39) * energy * six.0 * mask[2]
                + 1.32 * energy * harmonic(four, four).0 * mask[3]
                + 0.071 * energy * harmonic(six, six).0 * mask[5]
                + click[i];
            let tone = wheel + sine(b) * 0.205 + energy * 0.44 * sine(4. * b) * mask[3];
            out[i] = 0.65 * tone + 0.62 * saturate(tone * 0.65);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn lead(
        &mut self,
        rate: &Chunk,
        wind: &Chunk,
        vibrato: &Chunk,
        decay: &Chunk,
        left: &mut Chunk,
        right: &mut Chunk,
    ) {
        let lead = self.sound == Sound::Lead;
        let center = if lead { 0.94 } else { 0.77 };
        let spread = if lead { 0.296 } else { 0.45 };
        let (motion, energy, mask) = (self.motion, self.level, self.mask);
        let mut phases = [[0.; CHUNK]; 3];
        let (mut running, detune) = (F4::load(&self.phases), F4::load(&self.detune));
        for i in 0..CHUNK {
            let phase = running.step(F4::splat(rate[i]) * detune);
            phases[0][i] = phase.first();
            phases[1][i] = phase.second();
            phases[2][i] = phase.third();
        }
        running.store(&mut self.phases);
        *left = [0.; CHUNK];
        *right = [0.; CHUNK];
        for (voice, (l, r)) in [
            (center, center),
            (spread, spread * 0.17),
            (spread * 0.17, spread),
        ]
        .into_iter()
        .enumerate()
        {
            let phase = &phases[voice];
            for i in 0..CHUNK {
                let (p, dx) = (phase[i], rate[i] * self.detune[voice]);
                let wave = if lead {
                    let one = (sine(p), sine(p + 0.25));
                    let two = harmonic(one, one);
                    let three = harmonic(one, two);
                    one.0
                        + energy
                            * (0.273 + 0.38 * decay[i] + 0.1 * motion * wind[i])
                            * two.0
                            * mask[1]
                        + energy * 0.207 * three.0 * mask[2]
                        + energy * 0.147 * harmonic(two, two).0 * mask[3]
                        - 0.30 * saw(p, dx)
                } else {
                    pulse(p, dx, 0.40 + 0.082 * vibrato[i] * motion)
                };
                left[i] += wave * l;
                right[i] += wave * r;
            }
        }
    }

    fn bass(&mut self, rate: &Chunk, wind: &Chunk, decay: &Chunk, out: &mut Chunk) {
        let (mut main, mut second) = ([0.; CHUNK], [0.; CHUNK]);
        let analog = self.sound == Sound::Analog;
        let level = 0.94 + 0.59 * self.level;
        for i in 0..CHUNK {
            main[i] = step(&mut self.phases[0], rate[i]);
        }
        if analog {
            let mut sub = [0.; CHUNK];
            for i in 0..CHUNK {
                sub[i] = step(&mut self.phases[1], rate[i] * 0.5);
                second[i] = step(&mut self.phases[2], rate[i] * self.detune[2]);
            }
            for i in 0..CHUNK {
                let p = main[i];
                let bass = -0.39 * saw(p, rate[i])
                    + 0.24 * pulse(second[i], rate[i] * self.detune[2], 0.41)
                    + 0.59 * sine(p)
                    + 0.27 * sine(sub[i])
                    + 0.24 * sine(2. * p) * decay[i];
                out[i] = saturate(bass * level);
            }
        } else {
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

    // Oscillators advance side by side and feed the stereo filter directly.
    fn ensemble<const PAD: bool, const POLY: bool>(
        &mut self,
        rate: &Chunk,
        wind: &Chunk,
        vibrato: &Chunk,
        left: &mut Chunk,
        right: &mut Chunk,
    ) {
        let mut pitch = self.detune;
        let mut gain = [0.43, 0.345, 0.345, 0.345, 0.345, 0.237, 0.237, 0.];
        if POLY {
            gain[5] = 0.397 * self.mask[1];
            gain[6] = 0.189;
            pitch[5] *= 2.;
            pitch[6] *= 0.5;
        } else if PAD {
            pitch[5] *= 0.5;
            pitch[6] *= 0.5;
        }
        let (mut gain_l, mut gain_r) = (gain, gain);
        for (i, pan) in [0., -0.77, 0.77, 0.57, -0.57, 0.24, -0.24, 0.]
            .into_iter()
            .enumerate()
        {
            let pan = pan * if POLY { 0.51 } else { 1. };
            gain_l[i] *= 1. - pan;
            gain_r[i] *= 1. + pan;
        }
        // Two voices of the pad are pure tones, of the poly double saws. Keep
        // both kinds in the second register, away from the five plain saws.
        const ORDER: [usize; 8] = [0, 3, 5, 6, 1, 2, 4, 7];
        let pair = |x: [f32; 8]| {
            let x = ORDER.map(|i| x[i]);
            [F4::load(&x), F4::load(&x[4..])]
        };
        let (pitch, gain_l, gain_r) = (pair(pitch), pair(gain_l), pair(gain_r));
        let wander = pair([0., -0.003, 0.003, -0.002, 0.002, 0.001, -0.001, 0.]);
        let mut phases = pair(self.phases);
        let doubles = F4::new([1., 1., 0., 0.]);
        let tones = F4::new([1., 0., 1., 0.]);
        let (one, limit) = (F4::splat(1.), F4::splat(0.47));
        for i in 0..CHUNK {
            let base = F4::splat(rate[i]);
            let (wind, motion) = (F4::splat(wind[i]), F4::splat(self.motion));
            let delta =
                [0, 1].map(|k| (base * pitch[k] * (one + wander[k] * wind * motion)).min(limit));
            let plain = saws(phases[0].step(delta[0]), delta[0]);
            let phase = phases[1].step(delta[1]);
            let mut other = saws(phase, delta[1]);
            if PAD {
                let tone = sines(phase - F4::splat(0.055 * vibrato[i]));
                other = other + (tone - other) * tones;
            } else if POLY {
                let moved = phase + F4::splat(0.28) + F4::splat(0.076) * wind * motion;
                let twin = saws(moved - moved.floor(), delta[1]);
                let double = F4::splat(0.59) * other + F4::splat(0.48) * twin;
                other = other + (double - other) * doubles;
            }
            let l = plain * gain_l[0] + other * gain_l[1];
            let r = plain * gain_r[0] + other * gain_r[1];
            let out = l.sums(r);
            left[i] = out.first();
            right[i] = out.second();
        }
        let mut stored = [0.; 8];
        phases[0].store(&mut stored);
        phases[1].store(&mut stored[4..]);
        for (from, to) in ORDER.into_iter().enumerate() {
            self.phases[to] = stored[from];
        }
    }
}
