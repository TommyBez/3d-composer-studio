use crate::math::{
    pole, saturate, sine, step, Bank, Chunk, Filter, Modes, Noise, Stereo, INAUDIBLE,
};
use crate::simd::F4;
use crate::{Driver, Note, Sound};

pub(crate) struct Kit {
    shell: Modes,
    jingles: Option<crate::jingles::Jingles>,
    // Band, high, side and snare-wire filters of the same stick noise.
    colors: Bank,
    damping: Filter,
    snare: bool,
    rng: Noise,
    sweep: f32,
    sweep_pole: f32,
    phase: f32,
    delta: f32,
    pressure: f32,
    head_pole: f32,
    grain: f32,
    grain_pole: f32,
    edge: f32,
    edge_pole: f32,
    width: f32,
    metallic: bool,
    pan: f32,
    second_hit: u32,
    roll: f32,
}

impl Kit {
    pub fn play(n: &Note) -> (Driver, f32, f32, f32) {
        let electronic = n.sound == Sound::Machine;
        let mut rng = Noise(n.seed);
        let mut shell = Modes::new(n.rate, n.elapsed);
        let v = n.v;
        let variation = if electronic {
            // Component drift is much smaller than the variation of a
            // stick strike. Keep the oscillator's final tuning and timing.
            Noise(n.seed.rotate_left(9) | 1).next() * n.motion * 0.29
        } else {
            rng.next() * n.motion
        };
        let tone = 0.73 + 0.54 * n.touch + if electronic { 0.32 * variation } else { 0. };
        let (mut width, mut pan) = (0.11, 0.0);
        let (mut pressure, mut delta, mut sweep, mut glide, mut head) =
            (0.0, 0.0, 0.0, 0.021, 0.05);
        let mut second_hit = 0;
        let mut roll = 0.;
        let mut metallic = false;
        let (attack, tail, gain, grain, grain_length, edge, edge_length, filter, highpass) =
            match n.midi {
                36 => {
                    // Impulse, batter head with tension fall, shell and beater.
                    delta = if electronic {
                        44.5
                    } else {
                        47.3 + variation * 1.52
                    };
                    pressure = if electronic { 1.08 } else { 0.787 };
                    sweep = if electronic { 125. } else { 113. + 66. * v };
                    glide = if electronic { 0.021 } else { 0.0098 };
                    head = if electronic { 0.125 } else { 0.05 };
                    shell.add(90. + 3. * variation, 0.27, 0.028, 0.0, 0.11);
                    shell.add(154. + 5. * variation, 0.355, 0.019, 0.0, 0.05);
                    shell.add(226., 0.088, 0.015, 0.0, 0.05);
                    shell.add(1760. * tone, 0.109 * v, 0.0043, 0.0, 0.00);
                    (
                        0.00052,
                        0.27,
                        if electronic { 0.6 } else { 0.531 },
                        0.36,
                        0.017,
                        0.32 * v,
                        0.0043,
                        1850.,
                        3640.,
                    )
                }
                38 => {
                    delta = if electronic {
                        184.
                    } else {
                        152.0 + variation * 3.7
                    };
                    // A quiet tap barely moves the centre of the head.
                    // More of a ghost stroke is wire and shell, while a
                    // backbeat has enough pressure to flex both heads.
                    let centre = if electronic {
                        1.
                    } else {
                        (v / 0.85).min(1.).powf(0.52)
                    };
                    pressure = if electronic {
                        1.52
                    } else {
                        (1.29 + 0.14 * variation) * centre
                    };
                    sweep = 34. + v * 19.;
                    glide = if electronic { 0.0058 } else { 0.0105 };
                    head = if electronic { 0.056 } else { 0.0171 };
                    // Two coupled heads and the characteristic rerattle of wires.
                    for (freq, amp, tau) in [
                        (224., 0.581, 0.012),
                        (285., 0.15, 0.015),
                        (329., 0.241, 0.018),
                        (411., 0.125, 0.015),
                        (491., 0.169, 0.012),
                        (731., 0.307, 0.0115),
                        (935., 0.21, 0.012),
                        (1094., 0.311, 0.011),
                        (1472., 0.242, 0.011),
                        (2194., 0.174, 0.007),
                    ] {
                        shell.add(
                            freq * (1. + variation * 0.047),
                            amp * centre * (1. + 0.19 * variation),
                            tau * (0.78 + 0.22 * centre),
                            0.03 * rng.next(),
                            0.05 * rng.next(),
                        );
                    }
                    width = if electronic {
                        0.23
                    } else {
                        0.29 + 0.06 * variation
                    };
                    second_hit = (n.rate
                        * if electronic {
                            0.013
                        } else {
                            0.0093 + 0.0023 * variation
                        }) as u32;
                    roll = if electronic { 0.82 } else { 0.615 * v };
                    (
                        0.00039, 0.23, 0.590, 0.477, 0.034, 0.419, 0.0076, 4610., 6080.,
                    )
                }
                37 => {
                    for (hz, amp) in [
                        (423., 0.49),
                        (660., 0.5),
                        (1180., 0.59),
                        (1850., 0.39),
                        (2930., 0.37),
                    ] {
                        shell.add(hz * (1. + variation * 0.034), amp, 0.029, -0.05, 0.05);
                    }
                    (0.00032, 0.17, 0.29, 0.65, 0.012, 0.83, 0.0035, 1120., 2450.)
                }
                41 | 45 | 48 => {
                    // Smaller toms are higher, shorter and further left.
                    let (size, ring, place) = match n.midi {
                        45 => (1.27 + 0.018 * variation, 0.86, 0.04),
                        48 => (1.61 + 0.022 * variation, 0.73, -0.2),
                        _ => (1., 1., 0.29),
                    };
                    pressure = 1.0;
                    delta = 104. * size;
                    sweep = 51. * size;
                    glide = 0.043;
                    head = 0.117 * ring;
                    for (hz, amp) in [(154., 0.34), (201., 0.32), (316., 0.25), (410., 0.13)] {
                        shell.add(hz * size, amp, 0.106 * ring, -0.07, 0.03);
                    }
                    pan = place;
                    (
                        0.001,
                        0.46 * ring,
                        0.464,
                        0.49,
                        0.027,
                        0.56,
                        0.008,
                        1750.,
                        3140.,
                    )
                }
                54 | 70 => {
                    let tamb = n.midi == 54;
                    // Each pair of jingles has a slightly different strike
                    // position. The counterstroke is delayed and decorrelated.
                    if tamb {
                        for i in 0..15 {
                            let f = (2740. + i as f32 * 592. + rng.next() * 125.) * tone;
                            let p = rng.next() * 0.49;
                            shell.add(f, 0.041, 0.041 + 0.018 * rng.next(), p, rng.next());
                            shell.add(f * 1.016, 0.031, 0.029, -p, rng.next());
                        }
                    }
                    width = 0.52;
                    pan = variation * 0.19;
                    second_hit =
                        (n.rate * (if tamb { 0.029 } else { 0.027 } + 0.022 * variation)) as u32;
                    roll = if tamb { 0.51 } else { 0.48 };
                    if tamb {
                        (0.0097, 0.30, 0.169, 0.52, 0.034, 0.28, 0.018, 10160., 6830.)
                    } else {
                        (0.0081, 0.20, 0.18, 0.44, 0.031, 0.21, 0.021, 6920., 4650.)
                    }
                }
                _ => {
                    let open = n.midi == 46;
                    // The foot closes the plates without the snap of a stick.
                    let foot = n.midi == 44;
                    let crash = n.midi == 49;
                    metallic = true;
                    width = if crash { 0.83 } else { 0.39 };
                    pan = if crash { 0.17 } else { -0.21 };
                    let sustain = if crash {
                        0.54
                    } else if open {
                        0.128
                    } else if foot {
                        0.046
                    } else {
                        0.032 + 0.009 * v
                    };
                    // Close but non-harmonic modal pairs beat against each other.
                    let brightness = 0.99 + 0.016 * variation;
                    for freq in [
                        1953., 3025., 3350., 4134., 4710., 5685., 6639., 7320., 9030., 10340.,
                        10660., 13750.,
                    ] {
                        let f = freq * brightness;
                        let amp = if f < 4500. { 0.031 } else { 0.053 };
                        let decay = sustain * (0.72 + 0.23 * rng.next());
                        let pos = rng.next() * 0.51;
                        shell.add(f, amp, decay, pos, rng.next());
                        shell.add(f * 1.024, amp, decay * 1.31, -pos, rng.next());
                    }
                    let volume = if crash {
                        0.231
                    } else if open {
                        0.136
                    } else {
                        0.144
                    };
                    (
                        0.00067,
                        if crash {
                            1.65
                        } else if open {
                            0.41
                        } else if electronic {
                            0.071
                        } else {
                            0.407
                        },
                        volume,
                        0.488,
                        sustain * 0.86,
                        if foot { 0.12 } else { 0.353 },
                        0.014,
                        if foot { 6900. } else { 13270. },
                        if foot { 5100. } else { 9770. },
                    )
                }
            };
        shell.arrange();
        let model = Self {
            shell,
            jingles: if !electronic && matches!(n.midi, 38 | 42 | 44 | 46 | 49 | 54 | 70) {
                let plates = if n.midi == 44 { 42 } else { n.midi };
                Some(crate::jingles::Jingles::new(
                    plates, n.rate, n.seed, n.touch, v,
                ))
            } else {
                None
            },
            snare: n.midi == 38,
            colors: Bank::new([
                Filter::new(filter * tone, 1.15, n.rate),
                Filter::new(highpass * tone, 0.71, n.rate),
                Filter::new(highpass * tone * 1.25, 0.69, n.rate),
                Filter::new(1210. * tone, 1.17, n.rate),
            ]),
            damping: Filter::new(5480. * tone, 0.83, n.rate),
            rng,
            sweep: sweep
                * if electronic {
                    1. + 0.41 * variation
                } else {
                    1.
                }
                / n.rate,
            delta: delta / n.rate,
            sweep_pole: pole(glide, n.rate),
            phase: 0.0,
            pressure,
            head_pole: pole(head * n.length.sqrt(), n.rate),
            grain: grain * (0.66 + 0.34 * v),
            grain_pole: pole(grain_length * n.length, n.rate),
            edge: edge * tone,
            edge_pole: pole(edge_length, n.rate),
            width,
            metallic,
            pan,
            second_hit,
            roll,
        };
        (Driver::Percussion(model), attack, tail, gain * v)
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        self.shell.render(left, right);
        if let Some(jingles) = self.jingles.as_mut() {
            jingles.render(left, right);
            if jingles.is_silent() {
                self.jingles = None;
            }
        }
        // A long gate outlives most strikes: only the head, or nothing at all,
        // is left once the noise is below -140 dB.
        if self.second_hit > 0 || self.grain + self.edge > INAUDIBLE {
            for (l, r) in left.iter_mut().zip(right.iter_mut()) {
                let (center, side) = self.hiss();
                *l += center - side;
                *r += center + side;
            }
        }
        if self.pressure > 0.00001 {
            for (l, r) in left.iter_mut().zip(right.iter_mut()) {
                if self.pressure <= 0.00001 {
                    break;
                }
                let head = sine(step(&mut self.phase, self.delta + self.sweep)) * self.pressure;
                *l += head;
                *r += head;
                self.pressure *= self.head_pole;
                self.sweep *= self.sweep_pole;
            }
        }
        for (side, gain) in [(left, 1.0 - self.pan), (right, 1.0 + self.pan)] {
            for x in side {
                *x = saturate(*x) * gain;
            }
        }
    }

    #[inline]
    fn hiss(&mut self) -> Stereo {
        if self.second_hit > 0 {
            self.second_hit -= 1;
            if self.second_hit == 0 {
                self.grain += self.roll * 0.314;
                self.edge += self.roll * 0.45;
            }
        }
        let noise = self.rng.next();
        let other = self.rng.next();
        let (_, bands, highs) = self.colors.tick(F4::new([noise, noise, other, noise]));
        let (band, high) = (bands.first(), highs.second());
        let stereo = highs.third() * self.width;
        let hiss = if self.metallic {
            0.38 * high + 0.95 * band
        } else {
            0.85 * band + 0.34 * high
        };
        let mut center = self.grain * hiss + self.edge * high;
        if self.snare {
            let transient = bands.fourth() * (1.33 * self.edge + 0.23 * self.grain);
            center = self.damping.tick(center + transient).0;
        }
        let side = (self.grain + self.edge) * stereo;
        self.grain *= self.grain_pole;
        self.edge *= self.edge_pole;
        (center, side)
    }
}
