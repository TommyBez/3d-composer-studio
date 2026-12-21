use crate::math::{cents, pole, pulse, saturate, saw, sine, step, Filter, Noise, Stereo};
use crate::{Driver, Note, Sound};

pub(crate) struct Synth {
    gesture: crate::Gesture,
    sound: Sound,
    phases: [f32; 7],
    detune: [f32; 7],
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
    filter: [Filter; 3],
    rate: f32,
    cutoff: f32,
    filter_clock: u8,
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
        let mut detune = [0.; 7];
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
            filter_clock: 0,
            wind: rand.next().abs(),
            wind_rate: (0.36 + rand.next() * 0.16) / n.rate,
            filter: [
                Filter::new(edge, 0.68, n.rate),
                Filter::new(edge, 0.68, n.rate),
                Filter::new(
                    if n.sound == Organ { 2950. } else { n.hz * 3.4 },
                    1.6,
                    n.rate,
                ),
            ],
            level: energy,
            mask,
        };
        (Driver::Synth(model), rise, fall, gain * v)
    }

    #[inline]
    pub fn tick(&mut self) -> Stereo {
        use Sound::*;
        let motion = self.motion;
        let wind = sine(step(&mut self.wind, self.wind_rate));
        // A separate timbral envelope follows the key, even when the
        // amplitude is sustained. The slow modulation stays free per voice.
        if self.filter_clock == 0 {
            let (amount, q) = match self.sound {
                Poly => (
                    0.87 + 0.12 * motion * wind + 0.15 * self.decay - 0.39 * self.accent,
                    0.83,
                ),
                Pad => (
                    0.71 + 0.46 * motion * wind + 0.24 * (1. - self.decay),
                    0.84 + 0.19 * motion,
                ),
                Strings => (
                    0.85 + 0.14 * motion * wind + 0.18 * self.decay - 0.27 * self.accent,
                    0.79,
                ),
                Analog => (
                    0.45 + 0.81 * self.decay + 0.49 * self.accent + 0.17 * wind * motion,
                    0.77 + 0.51 * motion,
                ),
                Lead | Pulse => (0.76 + 0.31 * self.decay + 0.14 * motion * wind, 0.76),
                _ => (0., 0.),
            };
            if amount > 0. {
                for f in &mut self.filter[..2] {
                    f.tune(amount * self.cutoff, q, self.rate)
                }
            }
        }
        self.filter_clock = (self.filter_clock + 1) & 31;
        let lfo = step(&mut self.lfo, self.lfo_speed);
        let vibrato = sine(lfo);
        let late = 1.0 - self.decay;
        let depth = match self.sound {
            Lead | Pulse => 0.016,
            Strings => 0.006,
            _ => 0.0014,
        };
        let (pitch, pressure) = self.gesture.tick();
        let vibrato_amount = if self.gesture.present() { 0.23 } else { 1.0 };
        // A wide upward bend starts gently, opens out, then settles just
        // above the new pitch. Short legato intervals use a faster glide.
        let shift = if self.slide < 1. {
            let x = self.slide;
            self.slide += self.slide_step;
            self.drift * (1. - x).powi(2) * (1. + 2. * x - 4.1 * x * x)
        } else if self.slide_step > 0. {
            0.
        } else {
            let here = self.drift;
            self.drift *= self.drift_rate;
            here
        };
        let rate = self.increment
            * pitch
            * (1.0 + shift + late * depth * vibrato * motion * vibrato_amount);
        let energy = self.level;
        let attack = self.accent;
        let mask = self.mask;
        let (l, r) = match self.sound {
            Organ => {
                let p = step(&mut self.phases[0], rate * 0.5);
                let noise = self.breath.next();
                let click = attack * attack * 0.134 * self.filter[2].tick(noise).1;
                // Tonewheel drawbars referenced to the 16' rotor. Key percussion
                // uses the third harmonic, leaving the held tone softer.
                let wheel = sine(p) * 0.12
                    + 0.72 * sine(2. * p)
                    + 0.085 * sine(3. * p)
                    + 0.426 * sine(4. * p) * mask[1]
                    + (0.222 + attack * 0.39) * energy * sine(6. * p) * mask[2]
                    + 1.32 * energy * sine(8. * p) * mask[3]
                    + 0.071 * energy * sine(12. * p) * mask[5]
                    + click;
                let b = step(&mut self.phases[2], rate * self.detune[2]);
                let tone = wheel + sine(b) * 0.205 + energy * 0.44 * sine(4. * b) * mask[3];
                let blend = 0.65 * tone + 0.62 * saturate(tone * 0.65);
                (blend, blend)
            }
            Lead | Pulse => {
                let mut out = (0., 0.);
                let center = if self.sound == Lead { 0.94 } else { 0.77 };
                let spread = if self.sound == Lead { 0.296 } else { 0.45 };
                for i in 0..3 {
                    let step_size = rate * self.detune[i];
                    let p = step(&mut self.phases[i], step_size);
                    let wave = if self.sound == Pulse {
                        pulse(p, step_size, 0.40 + 0.082 * vibrato * motion)
                    } else {
                        sine(p)
                            + energy
                                * (0.273 + 0.38 * self.decay + 0.1 * motion * wind)
                                * sine(2. * p)
                                * mask[1]
                            + energy * 0.207 * sine(3. * p) * mask[2]
                            + energy * 0.147 * sine(4. * p) * mask[3]
                            - 0.30 * saw(p, step_size)
                    };
                    if i == 0 {
                        out.0 += wave * center;
                        out.1 += wave * center;
                    } else if i == 1 {
                        out.0 += wave * spread;
                        out.1 += wave * spread * 0.17;
                    } else {
                        out.1 += wave * spread;
                        out.0 += wave * spread * 0.17;
                    }
                }
                if self.sound == Lead {
                    let air = self.filter[2].tick(self.breath.next()).1 * (0.016 + 0.19 * attack);
                    out.0 += air;
                    out.1 += air;
                }
                out
            }
            Analog | Sub => {
                let p = step(&mut self.phases[0], rate);
                let b = step(&mut self.phases[1], rate * 0.5);
                let bass = if self.sound == Analog {
                    let p2 = step(&mut self.phases[2], rate * self.detune[2]);
                    -0.39 * saw(p, rate)
                        + 0.24 * pulse(p2, rate * self.detune[2], 0.41)
                        + 0.59 * sine(p)
                        + 0.27 * sine(b)
                        + 0.24 * sine(2. * p) * self.decay
                } else {
                    // Modulate the upper partials while leaving the sub's
                    // fundamental stable on the downbeat.
                    let bloom = motion * (0.41 * wind + 0.59 * self.decay);
                    0.93 * sine(p)
                        + (0.16 + 0.18 * bloom) * sine(2. * p)
                        + (0.04 + 0.06 * bloom) * sine(3. * p)
                };
                let x = saturate(bass * (0.94 + 0.59 * energy));
                (x, x)
            }
            _ => {
                let mut out = (0., 0.);
                let strings = self.sound == Strings;
                let poly = self.sound == Poly;
                for i in 0..7 {
                    let ratio = if i == 5 && poly {
                        2.
                    } else if i >= 5 && !strings {
                        0.5
                    } else {
                        1.0
                    };
                    let wander =
                        [0., -0.003, 0.003, -0.002, 0.002, 0.001, -0.001][i] * wind * motion;
                    let delta = (rate * self.detune[i] * ratio * (1. + wander)).min(0.47);
                    let p = step(&mut self.phases[i], delta);
                    let wave = if self.sound == Pad && (i == 1 || i == 4) {
                        sine(p - 0.055 * vibrato)
                    } else if poly && (i == 1 || i == 2) {
                        let width = 0.28 + 0.076 * wind * motion;
                        0.59 * saw(p, delta) + 0.48 * saw((p + width).fract(), delta)
                    } else {
                        saw(p, delta)
                    };
                    let gain = if poly && i == 5 {
                        0.397 * mask[1]
                    } else if poly && i == 6 {
                        0.189
                    } else if i == 0 {
                        0.43
                    } else if i < 5 {
                        0.345
                    } else {
                        0.237
                    };
                    let pan = [0., -0.77, 0.77, 0.57, -0.57, 0.24, -0.24][i]
                        * (if poly { 0.51 } else { 1. });
                    out.0 += gain * wave * (1.0 - pan);
                    out.1 += gain * wave * (1.0 + pan);
                }
                out
            }
        };
        let mut amp = pressure * (self.fixed + (1. - self.fixed) * self.decay);
        if self.sound == Lead && !self.gesture.present() {
            amp *= 1.0 + motion * late * (0.122 * vibrato + 0.105 * wind);
        }
        self.decay *= self.decay_pole;
        self.accent *= self.accent_pole;
        (
            amp * self.filter[0].tick(l).0,
            amp * self.filter[1].tick(r).0,
        )
    }
}
