//! A shared, damped feedback delay network for the piano soundboard.
//! The hammer knock excites the same modes as the string bank. The eight
//! paths give nearby notes a common body, including after key release.
use crate::Sound;

struct Path {
    data: Box<[f32]>,
    cursor: usize,
    reflect: f32,
    damping: f32,
    low: f32,
}

impl Path {
    fn new(rate: f32, ms: f32) -> Self {
        let delay = (rate * ms * 0.001).round().max(1.0) as usize;
        let length = delay as f32 / rate;
        Self {
            data: vec![0.0; delay].into_boxed_slice(),
            cursor: 0,
            reflect: (-6.91 * length / 0.254).exp(),
            damping: 1. - (-std::f32::consts::TAU * 6950. / rate).exp(),
            low: 0.,
        }
    }

    #[inline]
    fn read(&mut self) -> f32 {
        let signal = self.data[self.cursor];
        self.low += self.damping * (signal - self.low);
        self.low * self.reflect
    }

    #[inline]
    fn write(&mut self, value: f32) {
        self.data[self.cursor] = value;
        self.cursor += 1;
        if self.cursor == self.data.len() {
            self.cursor = 0;
        }
    }
}

pub struct Board {
    paths: [Path; 8],
    resonance: crate::resonance::Sympathetic,
    grand: bool,
    mix: f32,
}
impl Board {
    pub fn new(rate: f32) -> Self {
        Self {
            paths: [2.48, 3.795, 4.27, 5.47, 6.11, 7.815, 9.295, 10.31]
                .map(|ms| Path::new(rate, ms)),
            mix: 0.,
            resonance: crate::resonance::Sympathetic::new(rate),
            grand: false,
        }
    }

    pub fn select(&mut self, sound: Sound, length: f32) {
        self.grand = sound == Sound::Grand;
        if self.grand {
            self.resonance.set_release(length);
        }
        self.mix = match sound {
            Sound::Grand => 0.39,
            Sound::House => 0.16,
            _ => 0.,
        };
    }

    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        if self.mix == 0. {
            return;
        }
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            if self.grand {
                let (u, v) = self.resonance.tick((*l + *r) * 0.5);
                *l += u;
                *r += v;
            }
            let mut y = [0.; 8];
            for (p, s) in self.paths.iter_mut().zip(&mut y) {
                *s = p.read()
            }
            // Orthogonal stereo taps and a normalised Hadamard reflection.
            let a = (y[0] + y[2] - y[4] - y[6]) * 0.5;
            let b = (y[1] - y[3] + y[5] - y[7]) * 0.5;
            for step in [1, 2, 4] {
                for block in y.chunks_exact_mut(2 * step) {
                    for i in 0..step {
                        let (x, z) = (block[i], block[i + step]);
                        block[i] = x + z;
                        block[i + step] = x - z;
                    }
                }
            }
            let send = [*l, *r, -*l, *r, *r, -*l, *r, *l];
            for i in 0..8 {
                self.paths[i].write(0.35355338 * y[i] + 0.375 * send[i]);
            }
            *l += self.mix * (a - 0.18 * *l);
            *r += self.mix * (b - 0.18 * *r);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn knock_is_stereo_stable_and_decays() {
        for rate in [44100., 48000., 96000.] {
            let mut board = Board::new(rate);
            board.select(Sound::House, 1.);
            let mut l = vec![0.; rate as usize];
            let mut r = l.clone();
            l[0] = 1.;
            r[0] = 1.;
            board.render(&mut l, &mut r);
            let at = (rate * 0.5) as usize;
            assert!(l[1..at]
                .iter()
                .zip(&r[1..at])
                .any(|(x, y)| (x - y).abs() > 0.01));
            assert!(l[at..].iter().chain(&r[at..]).all(|s| s.abs() < 0.00001));
        }
    }
}
