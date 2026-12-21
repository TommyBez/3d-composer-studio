//! Open strings respond to force transmitted by the bridge. Each damped
//! complex pole is tuned to one key or one of its stretched upper modes.
//! The bank is driven by the entire keyboard, independently of note gates.
use crate::math::{cents, pole, Noise, Stereo};
use std::f32::consts::TAU;

struct StringMode {
    x: f32,
    y: f32,
    c: f32,
    s: f32,
    excitation: f32,
    pan: f32,
}

impl StringMode {
    fn new(index: usize, rate: f32) -> Self {
        let mut key = Noise((index as u32 + 21).wrapping_mul(3767529413) | 1);
        let mode = if index < 60 { 1. } else { 3. };
        let midi = if index < 60 {
            index + 36
        } else {
            index - 60 + 32
        };
        let f0 = 440. * ((midi as f32 - 69.) / 12.).exp2();
        let stretching = if mode > 1. { 1.0012 } else { 1. };
        let hz = mode * f0 * stretching * cents(2.1 * key.next());
        let decay = (0.344 + 0.086 * key.next()) / (1. + hz / 1560.);
        let r = pole(decay, rate);
        let phi = TAU * hz / rate;
        let level = if mode > 1. { 0.39 } else { 1. };
        Self {
            x: 0.,
            y: 0.,
            c: phi.cos() * r,
            s: phi.sin() * r,
            excitation: 2. * (1. - r) * level,
            pan: 0.39 * key.next() + ((midi as f32 - 65.) * 0.012).clamp(-0.33, 0.33),
        }
    }
}

/// A parallel bank avoids a pitch-dependent change of gain when several
/// keys are held. No signal is fed back into the bridge or the envelopes.
pub struct Sympathetic {
    modes: [StringMode; 84],
    amount: f32,
    target: f32,
    change: f32,
}
impl Sympathetic {
    pub fn new(rate: f32) -> Self {
        Self {
            modes: std::array::from_fn(|i| StringMode::new(i, rate)),
            amount: 0.,
            target: 0.,
            change: 1. - pole(0.022, rate),
        }
    }

    pub fn set_release(&mut self, length: f32) {
        self.target = (0.39 * length).clamp(0.035, 0.84)
    }

    #[inline]
    pub fn tick(&mut self, sample: f32) -> Stereo {
        let mut mono = 0.;
        let mut width = 0.;
        for m in &mut self.modes {
            let x = m.c * m.x - m.s * m.y + m.excitation * sample;
            m.y = m.s * m.x + m.c * m.y;
            m.x = x;
            mono += x;
            width += m.pan * x;
        }
        self.amount += self.change * (self.target - self.amount);
        (self.amount * (mono - width), self.amount * (mono + width))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ring(hz: f32, release: f32) -> (f32, f32) {
        let rate = 44100.;
        let mut piano = Sympathetic::new(rate);
        piano.set_release(release);
        let mut energy = 0.;
        let mut last = 0.;
        for i in 0..132300 {
            let x = if i < 17640 {
                (TAU * hz * i as f32 / rate).sin()
            } else {
                0.
            };
            let (l, r) = piano.tick(x);
            let power = l * l + r * r;
            if (17640..22050).contains(&i) {
                energy += power;
            }
            if i >= 127890 {
                last += power;
            }
        }
        (energy, last)
    }
    #[test]
    fn resonance_is_tuned_and_damped() {
        let (energy, tail) = ring(440., 1.);
        assert!(energy > 20. * ring(453., 1.).0);
        assert!(energy > 3. * ring(440., 0.4).0);
        assert!(tail < 1e-6 * energy);
    }
}
