use crate::math::{pole, Filter, Noise, Stereo};

// A seeded sequence of contacts excites different pieces of metal. Slow
// movement controls the number of impacts. The resonances are independent
// of their rate, so an accented shake is brighter as well as louder.
pub struct Jingles {
    modes: [Filter; 7],
    rng: Noise,
    hits: [f32; 7],
    contact: f32,
    damping: f32,
    energy: f32,
    rate: f32,
    second: f32,
    time: f32,
    speed: f32,
    reversing: bool,
    gain: f32,
}

impl Jingles {
    pub fn new(key: u32, sr: f32, seed: u32, color: f32, velocity: f32) -> Self {
        let cymbal = matches!(key, 42 | 46 | 49);
        let snare = key == 38;
        let reversing = key == 54 || key == 70 || snare;
        let mut rng = Noise(seed.rotate_left(11) | 1);
        let freqs = if snare {
            [2890., 3270., 3690., 4251., 4540., 4710., 5390.]
        } else if cymbal {
            [3350., 4159., 4540., 4680., 5379., 6430., 8240.]
        } else if key == 54 {
            [3980., 5200., 7030., 8430., 9850., 10480., 12690.]
        } else {
            [2930., 4320., 5460., 5880., 6550., 8040., 11270.]
        };
        let modes = freqs.map(|f| {
            let q = if key == 70 {
                3.
            } else if cymbal {
                11.7
            } else if snare {
                7.5
            } else {
                18.
            };
            Filter::new(f * (0.89 + 0.22 * color + 0.016 * rng.next()), q, sr)
        });
        Self {
            modes,
            rng,
            hits: [0.; 7],
            contact: pole(if cymbal { 0.0039 } else { 0.0016 }, sr),
            damping: pole(
                if cymbal {
                    0.37
                } else if snare {
                    0.046
                } else {
                    0.031
                },
                sr,
            ),
            energy: if cymbal { 0.64 + velocity * 0.24 } else { 0.99 },
            rate: (if cymbal {
                1550.
            } else if key == 70 {
                6230.
            } else {
                2770.
            }) / sr,
            second: if snare {
                0.024 + 0.006 * rng.next()
            } else {
                0.028 + 0.014 * rng.next()
            },
            time: 0.,
            speed: 1.0 / sr,
            reversing,
            gain: if cymbal {
                0.073
            } else if snare {
                0.071
            } else {
                0.307
            },
        }
    }

    #[inline]
    pub fn tick(&mut self) -> Stereo {
        self.time += self.speed;
        self.energy *= self.damping;
        if self.reversing && self.time > self.second {
            self.energy += 0.45;
            self.reversing = false;
        }
        let probability = self.rate * (0.38 + 0.62 * self.energy);
        if self.rng.next() < 2. * probability - 1. {
            let bin = (self.rng.0.rotate_left(16) % 7) as usize;
            self.hits[bin] = (self.hits[bin] + 0.72 + self.rng.next() * 0.43).min(1.63);
        }
        let mut center = 0.;
        let mut side = 0.;
        let noise = self.rng.next();
        for (i, (mode, hit)) in self.modes.iter_mut().zip(self.hits.iter_mut()).enumerate() {
            let val = mode.tick(noise * (*hit)).1;
            center += val;
            side += val * (if i % 2 == 0 { 0.39 } else { -0.42 });
            *hit *= self.contact;
        }
        let amp = self.energy * self.gain;
        ((center - side) * amp, (center + side) * amp)
    }
}
