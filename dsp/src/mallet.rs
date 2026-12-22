use crate::math::{cents, pole, saturate, sine, sweep, Chunk, Filter, Modes, Noise, CHUNK};
use crate::{Driver, Note, Sound};

pub(crate) struct Mallet {
    modes: Modes,
    noise: Noise,
    felt: Filter,
    body: Filter,
    hammer: f32,
    hammer_pole: f32,
    drive: f32,
    ring: f32,
    phase: f32,
    speed: f32,
    motion: f32,
    bend: f32,
    bend_pole: f32,
    tension: f32,
    tension_pole: f32,
    mute_at: u32,
    finger: f32,
    fret: Modes,
    piano: bool,
    tap: f32,
    tap_step: f32,
}

impl Mallet {
    pub fn play(n: &Note) -> (Driver, f32, f32, f32) {
        use Sound::*;
        let mut modes = Modes::new(n.rate, n.elapsed);
        let mut noise = Noise(n.seed);
        let mut fret = Modes::new(n.rate, n.elapsed);
        let v = n.v;
        let bite = (n.touch * 0.9 + v * 0.55).clamp(0.08, 1.3);
        let random = noise.next();
        let short = ((0.177 - n.gate - n.elapsed) / 0.105).clamp(0., 1.);
        let muted = short * (1. - v * 0.52) + (0.60 - v).max(0.) * 0.68;
        let finger = random * n.motion;
        let hz = n.hz;
        let mut tremolo = 0.0;
        let (rise, fall, gain, hammer, impact, ring, drive) = match n.sound {
            Grand | House => {
                crate::piano::excite(n, &mut modes, &mut fret, bite, &mut noise);
                if n.sound == House {
                    (0.0012, 0.391, 0.067, 1.14 * bite, 0.012, 0.049, 0.125)
                } else {
                    // Dampers mute the middle register most quickly. The
                    // heaviest bass strings and the undamped top ring on.
                    let low = ((60. - n.midi as f32) / 23.).clamp(0., 1.);
                    let undamped = ((n.midi as f32 - 79.) / 12.).clamp(0., 1.);
                    let release = 0.61 + low * 0.45 + undamped * 1.1;
                    (
                        0.0026,
                        release,
                        0.154 + 0.038 * low,
                        0.434 * bite,
                        0.012,
                        0.078,
                        0.082,
                    )
                }
            }
            Electric => {
                // Pick position and the bridge pickup alter the same standing
                // waves. Finger damping shortens high modes much more rapidly.
                let p = 0.223 + finger * 0.038 + (1.0 - n.touch) * 0.042;
                let pickup = 0.151 + 0.024 * (hz / 100.0).ln() + finger * 0.012;
                // The higher frets shorten the sounding length. The pickup
                // moves closer to an antinode of the fundamental.
                let high = ((n.midi as f32 - 40.) / 13.).clamp(0., 1.);
                let partials = [
                    0.742 + 0.38 * high,
                    1.17 - 0.64 * high,
                    0.279 - 0.098 * high,
                    0.581 - 0.265 * high,
                    0.118,
                    0.058,
                    0.036,
                    0.028,
                    0.026,
                    0.026,
                    0.022,
                    0.018,
                    0.017,
                    0.013,
                ];
                for (i, weight) in partials.iter().enumerate() {
                    let h = (i + 1) as f32;
                    let position = (sine(0.5 * h * p) * sine(0.5 * h * pickup)).abs();
                    let freq = hz * h * (1.0 + 0.000087 * h * h).sqrt();
                    let amp = (0.24 + position) * weight;
                    let duration = if i < 2 {
                        0.98 + 0.03 * i as f32
                    } else if i == 2 {
                        0.241
                    } else if i == 3 {
                        0.147
                    } else {
                        0.146 / (1. + 0.27 * h)
                    };
                    let color = match i {
                        0 => 1. + finger * 0.082 - muted * 0.26,
                        1 => 1. - muted * 0.09,
                        2..=3 => (0.31 + 0.74 * bite) * (1. + 0.17 * finger),
                        _ => (0.58 + 1.6 * bite) * (1. + 0.42 * finger),
                    };
                    let age = duration * (0.78 + 0.48 * n.touch) * (1. - muted * 0.65);
                    modes.add(freq, amp * color, age, 0.0, 0.06 * random - h * 0.044);
                    modes.add(freq * 1.015, amp * 0.225 * v, 0.023, 0.0, -0.04 * h);
                }
                modes.add(680. + random * 55., 0.065 * bite, 0.012, 0.0, 0.1);
                (
                    0.0116 + 0.0059 * finger,
                    0.135 - 0.085 * muted,
                    (0.307 - 0.053 * high) * (1. - 0.046 * finger),
                    0.327 * bite,
                    0.015,
                    0.052,
                    0.29,
                )
            }
            Tine => {
                // A stretched bell transient, a soft fundamental, and a
                // velocity-dependent bark through the virtual pickup.
                tremolo = 0.25 * n.motion;
                for (mult, amp, tau) in [
                    (1.0, 0.84, 1.69),
                    (2.0, 0.51, 0.84),
                    (3.001, 0.19, 0.52),
                    (4.013, 0.049, 0.21),
                    (5.01, 0.095, 0.36),
                    (6.19, 0.227, 0.12),
                    (6.256, 0.107, 0.17),
                    (9.287, 0.057, 0.067),
                    (14.6, 0.056, 0.044),
                ] {
                    let level = if mult == 1.0 { amp } else { amp * bite.powi(2) };
                    let start = noise.next() * 0.13;
                    modes.add(hz * mult, level, tau, -0.23, start);
                    modes.add(
                        hz * mult * cents(6.6 * n.motion),
                        level * 0.57,
                        tau * 1.18,
                        0.46,
                        start - 0.049,
                    );
                }
                (0.0022, 0.314, 0.087, 0.072, 0.012, 0.044, 0.49)
            }
            Bell => {
                // A slightly asymmetric body splits each of the two lowest
                // modes. Control their beating without moving the main pitch.
                let split = (n.motion - 0.5) * 0.008;
                for (ratio, amp, time) in [
                    (1., 0.791, 0.266),
                    (1.004 + split, 0.158, 0.372),
                    (2.002, 0.426, 0.218),
                    (2.010 + 2. * split, 0.118, 0.167),
                    (2.72, 0.109, 0.119),
                    (2.996, 0.139, 0.155),
                    (4.008, 0.132, 0.124),
                    (5.425, 0.216, 0.053),
                    (5.482, 0.164, 0.057),
                    (8.941, 0.114, 0.051),
                    (9.235, 0.096, 0.048),
                ] {
                    let pan = noise.next() * (0.18 + 0.5 * n.motion);
                    modes.add(
                        hz * ratio,
                        amp * if ratio > 1.5 { bite } else { 1. },
                        time,
                        pan,
                        random * 0.1,
                    );
                }
                (0.0026, 0.468, 0.084, 0.062, 0.008, 0.0, 0.064)
            }
            Pluck => {
                let position = 0.195 + finger * 0.058;
                for h in 1..=20 {
                    let k = h as f32;
                    let amp = sine(k * position * 0.5) * (1.0 + 0.2 * noise.next()) / k.powf(1.13);
                    let tau = 0.53 / (1.0 + 0.38 * k);
                    modes.add(
                        hz * k * (1. + 0.000048 * k * k),
                        amp * bite.powf(k.sqrt() - 1.),
                        tau,
                        finger * 0.16,
                        0.03 * k,
                    );
                }
                (0.0019, 0.237, 0.211, 0.147, 0.014, 0.03, 0.17)
            }
            _ => unreachable!(),
        };
        let body = Filter::new((hz * 1.78).clamp(125., 670.), 2.3, n.rate);
        let felt = Filter::new(
            if n.sound == Electric {
                860.0
            } else {
                1460.0 + 2370.0 * bite
            },
            0.95,
            n.rate,
        );
        let electric = n.sound == Electric;
        let bend = if electric && n.elapsed == 0.0 {
            let drop = if random < -0.5 {
                -0.098
            } else {
                0.067 + random * 0.074
            };
            drop * (n.motion * 1.35 + 0.15)
        } else {
            0.0
        };
        // Secondary contact of the string with the next fret. The burst
        // follows the finger by a few ms and excites high, damped modes.
        if electric {
            for j in 0..15 {
                let k = (420. / hz).ceil() + j as f32;
                let f = k * hz * (1.0 + noise.next() * 0.03);
                let contact = (0.69 + 0.58 * finger) * (1. - 0.44 * muted);
                let amount =
                    (0.172 + 0.102 * noise.next()) * bite * contact / (1. + (f / 1220.).powi(3));
                fret.add(f, amount, 0.102, 0., noise.next());
            }
        }
        modes.arrange();
        fret.arrange();
        let piano = matches!(n.sound, Grand | House);
        let tap_time = if electric {
            0.050 + finger * 0.018
        } else {
            0.51
        };
        let model = Self {
            fret,
            piano,
            tap: if electric || piano {
                n.elapsed / tap_time
            } else {
                1.
            },
            tap_step: 1. / (n.rate * tap_time),
            bend,
            bend_pole: pole(if bend < 0.0 { 0.027 } else { 0.013 }, n.rate),
            tension: match n.sound {
                Electric => -0.016 * n.motion,
                Pluck => 0.015 * bite * n.motion * (-n.elapsed / 0.104).exp(),
                _ => 0.,
            },
            tension_pole: pole(0.104, n.rate),
            mute_at: if electric || piano {
                (n.gate * n.rate) as u32
            } else {
                0
            },
            finger: 0.0,
            modes,
            noise,
            felt,
            body,
            hammer: hammer * (-n.elapsed / impact).exp(),
            hammer_pole: pole(impact, n.rate),
            drive,
            ring,
            phase: random,
            speed: 4.29 / n.rate,
            motion: tremolo,
        };
        (
            Driver::Strings(model),
            rise,
            fall,
            gain * v * (0.66 + 0.4 * v),
        )
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        if self.tension.abs() + self.bend.abs() > 0.00006 {
            let mut bend = [0.; CHUNK];
            for ratio in &mut bend {
                if self.tension.abs() + self.bend.abs() <= 0.00006 {
                    break;
                }
                *ratio = self.bend + self.tension;
                self.bend *= self.bend_pole;
                self.tension *= self.tension_pole;
            }
            self.modes.render_bent(&bend, left, right);
        } else {
            self.modes.render(left, right);
        }
        if self.tap < 1. {
            let (mut l, mut r) = ([0.; CHUNK], [0.; CHUNK]);
            self.fret.render(&mut l, &mut r);
            let mut window = [0.; CHUNK];
            for x in &mut window {
                if self.tap >= 1. {
                    break;
                }
                *x = if self.piano {
                    1.0 - self.tap * self.tap
                } else {
                    sine(self.tap * 0.5)
                };
                self.tap += self.tap_step;
            }
            for i in 0..CHUNK {
                left[i] += l[i] * window[i] * window[i];
                right[i] += r[i] * window[i] * window[i];
            }
        }
        if self.mute_at > 0 || self.finger > 0.00001 || self.hammer > 0.000025 {
            for (l, r) in left.iter_mut().zip(right.iter_mut()) {
                let tick = self.contact();
                *l += tick;
                *r += tick;
            }
        }
        let level = 1. / self.drive;
        for side in [&mut *left, &mut *right] {
            for x in side {
                *x = saturate(*x * self.drive) * level;
            }
        }
        if self.motion > 0.0 {
            let mut phases = [self.speed; CHUNK];
            sweep(&mut self.phase, &mut phases);
            for i in 0..CHUNK {
                let pan = sine(phases[i]) * self.motion;
                left[i] *= 1.0 - pan;
                right[i] *= 1.0 + pan;
            }
        }
    }

    // Noise of the hammer on the string, then of the damper or the finger.
    #[inline]
    fn contact(&mut self) -> f32 {
        let mut out = 0.;
        if self.mute_at > 0 {
            self.mute_at -= 1;
            if self.mute_at == 0 {
                self.finger = if self.piano { 0.016 } else { 0.044 };
            }
        }
        if self.finger > 0.00001 {
            let contact = self.noise.next() * self.finger;
            out += self.body.tick(contact).1 * 0.8 + self.felt.tick(contact).1;
            self.finger *= self.hammer_pole;
        }
        if self.hammer > 0.000025 {
            let contact = self.noise.next() * self.hammer;
            let (_, felt, snap) = self.felt.tick(contact);
            out += felt
                + self.ring * self.body.tick(contact).0
                + if self.piano { snap * 0.254 } else { 0. };
            self.hammer *= self.hammer_pole;
        }
        out
    }
}
