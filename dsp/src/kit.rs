use crate::math::{
    pole, saturate, sine, step, Bank, Chunk, Filter, Modes, Noise, Stereo, CHUNK, INAUDIBLE,
};
use crate::simd::F4;
use crate::{Driver, Note, Sound};

pub(crate) struct Kit {
    shell: Modes,
    jingles: Option<crate::jingles::Jingles>,
    // Two plates pressed together stop each other, whatever the gate.
    grip: f32,
    grip_pole: f32,
    // Band, high, side and snare-wire filters of the same stick noise. The
    // last one is the lower wash of a cymbal instead.
    colors: Bank,
    damping: Filter,
    skin: bool,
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
    wash: f32,
    wash_pole: f32,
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
        let (mut wash, mut wash_length, mut grip) = (0., 1., f32::INFINITY);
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
                    (sweep, glide) = (113. + 66. * v, 0.0098);
                    if electronic {
                        // A higher start falls sooner: whatever the drift, the
                        // sub lands on the same phase of the bass line.
                        let drift = 1. + 0.41 * variation;
                        (sweep, glide) = (125. * drift, 0.021 / drift);
                    }
                    head = if electronic { 0.125 } else { 0.05 };
                    shell.add(90. + 3. * variation, 0.27, 0.028, 0.0, 0.11);
                    shell.add(154. + 5. * variation, 0.355, 0.019, 0.0, 0.05);
                    shell.add(226., 0.088, 0.015, 0.0, 0.05);
                    shell.add(1760. * tone, 0.109 * v, 0.0043, 0.0, 0.00);
                    (
                        0.00052,
                        0.27,
                        if electronic { 0.6 } else { 0.531 },
                        0.42,
                        0.008,
                        0.46 * v,
                        0.0032,
                        2100.,
                        3100.,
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
                        0.00039,
                        0.23,
                        if electronic { 0.56 } else { 0.590 },
                        // The snappy of a machine is as loud as its two tones.
                        if electronic { 1.1 } else { 0.477 },
                        if electronic { 0.041 } else { 0.034 },
                        if electronic { 0.7 } else { 0.419 },
                        0.0076,
                        4610.,
                        6080.,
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
                    width = if crash { 0.7 } else { 0.39 };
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
                    // Close but non-harmonic modal pairs beat against each
                    // other, and the treble dies before the lower metal.
                    let brightness = 0.99 + 0.016 * variation;
                    for freq in [
                        1953., 3025., 3350., 4134., 4710., 5685., 6639., 7320., 9030., 10340.,
                        10660., 13750.,
                    ] {
                        let f = freq * brightness;
                        let amp = if f < 4500. { 0.019 } else { 0.042 };
                        let amp = if electronic { 0.65 * amp } else { amp };
                        let decay = sustain * (5200. / f).powf(0.4) * (0.72 + 0.23 * rng.next());
                        let pos = rng.next() * 0.51;
                        shell.add(f, amp, decay, pos, rng.next());
                        shell.add(f * 1.024, amp, decay * 1.31, -pos, rng.next());
                    }
                    (wash, wash_length) = if crash {
                        (0.36, sustain * 1.7)
                    } else if electronic {
                        (0.4, sustain * 0.9)
                    } else {
                        (0.22, sustain * 1.1)
                    };
                    if !open && !crash {
                        grip = 0.06;
                    }
                    let bright = if crash {
                        9100.
                    } else if foot {
                        6900.
                    } else {
                        13270.
                    };
                    let volume = if crash {
                        0.26
                    } else if open {
                        0.153
                    } else if electronic {
                        0.167
                    } else {
                        0.18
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
                        sustain * if crash { 0.6 } else { 0.7 },
                        if foot { 0.12 } else { 0.353 },
                        0.014,
                        bright,
                        if foot { 5100. } else { 0.735 * bright },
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
            grip: 1.,
            grip_pole: pole(grip * n.length, n.rate),
            skin: matches!(n.midi, 36 | 38),
            snare: n.midi == 38,
            colors: Bank::new([
                Filter::new(filter * tone, 1.15, n.rate),
                Filter::new(highpass * tone, 0.71, n.rate),
                Filter::new(highpass * tone * 1.25, 0.69, n.rate),
                if metallic {
                    let low = if electronic { 4100. } else { 2700. };
                    Filter::new(low * tone, 0.6, n.rate)
                } else {
                    Filter::new(1210. * tone, 1.17, n.rate)
                },
            ]),
            damping: Filter::new(5480. * tone, 0.83, n.rate),
            rng,
            sweep: sweep / n.rate,
            delta: delta / n.rate,
            sweep_pole: pole(glide, n.rate),
            phase: 0.0,
            pressure,
            head_pole: pole(head * n.length.sqrt(), n.rate),
            grain: grain * (0.66 + 0.34 * v),
            grain_pole: pole(grain_length * n.length, n.rate),
            edge: edge * tone,
            edge_pole: pole(edge_length, n.rate),
            wash,
            wash_pole: pole(wash_length * n.length, n.rate),
            width,
            metallic,
            pan,
            second_hit,
            roll,
        };
        (Driver::Percussion(model), attack, tail, gain * v)
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        // The short envelopes of a long stroke must reach zero: left to fade
        // they become denormal numbers, a hundred times slower.
        for level in [&mut self.edge, &mut self.grain, &mut self.wash] {
            if *level < 1e-9 {
                *level = 0.;
            }
        }
        self.shell.render(left, right);
        if let Some(jingles) = self.jingles.as_mut() {
            let (mut l, mut r) = ([0.; CHUNK], [0.; CHUNK]);
            jingles.render(&mut l, &mut r);
            for i in 0..CHUNK {
                left[i] += l[i] * self.grip;
                right[i] += r[i] * self.grip;
                self.grip *= self.grip_pole;
            }
            if jingles.is_silent() || self.grip < INAUDIBLE {
                self.jingles = None;
            }
        }
        // A long gate outlives most strikes: only the head, or nothing at all,
        // is left once the noise is below -140 dB.
        if self.second_hit > 0 || self.grain + self.edge + self.wash > INAUDIBLE {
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
        if self.metallic {
            center += self.wash * bands.fourth();
            self.wash *= self.wash_pole;
        }
        if self.snare {
            center += bands.fourth() * (1.33 * self.edge + 0.23 * self.grain);
        }
        // A skin gives way under the stick: no contact is as short as noise.
        if self.skin {
            center = self.damping.tick(center).0;
        }
        let side = (self.grain + self.edge) * stereo;
        self.grain *= self.grain_pole;
        self.edge *= self.edge_pole;
        (center, side)
    }
}

#[cfg(test)]
mod tests {
    use crate::{init, note, Sound, ENGINE, SOUNDS};

    // The mono output of one stroke at 48 kHz.
    fn stroke(sound: Sound, key: u32, gate: f32, seed: u32, seconds: f32) -> Vec<f32> {
        init(48000.);
        let id = SOUNDS.iter().position(|s| *s == sound).unwrap() as u32;
        note(id, key, 0.8, gate, 0., 0., seed, 0.5, 0.5, 0.5, 0.5);
        ENGINE.with(|state| {
            let mut e = state.borrow_mut();
            let mut out = vec![];
            while out.len() < (seconds * 48000.) as usize {
                e.render(128);
                out.extend((0..128).map(|i| 0.5 * (e.output[i] + e.output[i + 128])));
            }
            out
        })
    }
    fn product(a: &[f32], b: &[f32]) -> f32 {
        a.iter().zip(b).map(|(a, b)| a * b).sum()
    }

    #[test]
    fn a_closed_hat_stops_whatever_its_gate() {
        for sound in [Sound::Acoustic, Sound::Machine] {
            let tail = |key| {
                let out = stroke(sound, key, 0.5, 9, 0.6);
                product(&out[9600..], &out[9600..]) / product(&out, &out)
            };
            let (closed, open) = (tail(42), tail(46));
            assert!(closed < 1e-3 && open > 1e-2, "{sound:?} {closed} {open}");
        }
    }

    #[test]
    fn the_sub_of_every_stroke_has_the_same_phase() {
        // The bass line adds to one kick as much as to the next.
        let sub = |seed| stroke(Sound::Machine, 36, 0.3, seed, 0.3).split_off(2880);
        let first = sub(1);
        for seed in 2..12 {
            let other = sub(seed);
            let power = product(&first, &first) * product(&other, &other);
            let likeness = product(&first, &other) / power.sqrt();
            assert!(likeness > 0.95, "{seed} {likeness}");
        }
    }
}
