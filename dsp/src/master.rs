//! Stereo-linked peak protection. Only the detector sees upsampling, so a
//! quiet passage comes out bit-identical, with a fixed six ms of delay.
use crate::math::{pole, Stereo};
use crate::BLOCK;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::f32::consts::PI;

const TAPS: usize = 16;
const CENTER: usize = TAPS / 2;
const CEILING: f32 = 0.855;

fn kernel(phase: f32) -> [f32; TAPS] {
    let mut weights = [0.; TAPS];
    // Windowed sinc for the three in-between phases. Measured from the
    // newest sample, in reverse order. Normalize each phase for unit DC gain.
    for (i, w) in weights.iter_mut().enumerate() {
        let x = (i as f32 - CENTER as f32 + phase) * PI;
        let edge = x / CENTER as f32;
        let window = 0.42 + 0.5 * edge.cos() + 0.08 * (2. * edge).cos();
        *w = x.sin() / x * window;
    }
    let sum = weights.iter().sum::<f32>();
    for w in &mut weights {
        *w /= sum;
    }
    weights
}

struct Average {
    history: Vec<f32>,
    cursor: usize,
    sum: f64,
    scale: f64,
}
impl Average {
    fn new(frames: usize) -> Self {
        Self {
            history: vec![0.; frames],
            cursor: 0,
            sum: 0.,
            scale: 1. / frames as f64,
        }
    }
    #[inline]
    fn push(&mut self, value: f32) -> f32 {
        self.sum += value as f64 - self.history[self.cursor] as f64;
        self.history[self.cursor] = value;
        self.cursor += 1;
        if self.cursor == self.history.len() {
            self.cursor = 0
        }
        (self.sum * self.scale) as f32
    }
}

struct Master {
    filters: [[f32; TAPS]; 3],
    ring: Vec<Stereo>,
    cursor: usize,
    delay: usize,
    attenuation: f32,
    release: f32,
    pending: VecDeque<(usize, f32)>,
    frame: usize,
    smoothing: [Average; 2],
    buffer: [f32; BLOCK * 2],
}

impl Master {
    fn new(rate: f32) -> Self {
        // Keep enough time for two stages of control smoothing after
        // allowing for the group delay of the interpolation filter.
        let delay = ((rate * 0.006) as usize).max(TAPS + 2);
        let width = (delay - TAPS) / 2;
        Self {
            filters: [kernel(0.25), kernel(0.5), kernel(0.75)],
            ring: vec![(0., 0.); (delay + 1).next_power_of_two()],
            cursor: 0,
            delay,
            attenuation: 0.,
            release: pole(0.073, rate),
            pending: VecDeque::with_capacity(delay + TAPS + 1),
            frame: 0,
            smoothing: [Average::new(width), Average::new(width)],
            buffer: [0.; BLOCK * 2],
        }
    }

    #[inline]
    fn tick(&mut self, input: Stereo) -> Stereo {
        let mask = self.ring.len() - 1;
        let index = self.cursor;
        self.ring[index] = input;
        let out = self.ring[index.wrapping_sub(self.delay) & mask];
        self.cursor = (index + 1) & mask;
        let mut peak = input.0.abs().max(input.1.abs());
        // Detect peaks on the original timeline and at 1/4 sample spacing.
        for weights in &self.filters {
            let (mut l, mut r) = (0., 0.);
            for (i, &w) in weights.iter().enumerate() {
                let x = self.ring[index.wrapping_sub(i) & mask];
                l += w * x.0;
                r += w * x.1;
            }
            peak = peak.max(l.abs()).max(r.abs());
        }
        let needed = if peak > CEILING {
            1. - CEILING / peak
        } else {
            0.
        };
        // Keep the strongest pending peak at the front. A slightly weaker
        // hit can still require attenuation after the first one has left.
        if self
            .pending
            .front()
            .is_some_and(|(expiry, _)| *expiry == self.frame)
        {
            self.pending.pop_front();
        }
        if needed > 0. {
            while self
                .pending
                .back()
                .is_some_and(|(_, reduction)| *reduction <= needed)
            {
                self.pending.pop_back();
            }
            self.pending
                .push_back((self.frame.wrapping_add(self.delay + TAPS), needed));
        }
        self.frame = self.frame.wrapping_add(1);
        let target = self.pending.front().map_or(0., |entry| entry.1);
        self.attenuation = (self.attenuation * self.release).max(target);
        if self.attenuation < 1e-8 {
            self.attenuation = 0.
        }
        let ramp = self.smoothing[0].push(self.attenuation);
        let gain = 1. - self.smoothing[1].push(ramp);
        (out.0 * gain, out.1 * gain)
    }
}

thread_local! {
    static OUTPUT:RefCell<Option<Master>>=const{RefCell::new(None)};
}

#[no_mangle]
pub extern "C" fn prepare_master(rate: f32) -> *mut f32 {
    OUTPUT.with(|cell| {
        cell.borrow_mut()
            .insert(Master::new(rate))
            .buffer
            .as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn limit(count: usize) {
    OUTPUT.with(|cell| {
        let mut slot = cell.borrow_mut();
        let Some(master) = slot.as_mut() else { return };
        let count = count.min(BLOCK);
        for i in 0..count {
            let frame = master.tick((master.buffer[i], master.buffer[i + count]));
            master.buffer[i] = frame.0;
            master.buffer[i + count] = frame.1;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn below_ceiling_only_delays_the_input() {
        for rate in [32000., 44100., 48000., 96000., 192000.] {
            let mut master = Master::new(rate);
            let delay = (rate * 0.006) as usize;
            for n in 0..delay + 90 {
                let x = if n == 11 { (-0.74, 0.64) } else { (0., 0.) };
                let y = master.tick(x);
                assert_eq!(
                    y,
                    if n == 11 + delay {
                        (-0.74, 0.64)
                    } else {
                        (0., 0.)
                    }
                );
            }
        }
    }
    #[test]
    fn intersample_peaks_trigger_gain_reduction_on_both_channels() {
        let mut master = Master::new(48000.);
        // At Fs/4 and pi/4 phase, all four PCM values are below threshold.
        // The reconstructed sine is sqrt(2) times the sample peak.
        let mut sum = 0.;
        for n in 0..48000 {
            let s = if n % 4 < 2 { 0.82 } else { -0.82 };
            let y = master.tick((s, -0.5 * s));
            assert_eq!(y.1, -0.5 * y.0);
            if n > 1000 {
                sum += y.0.abs();
            }
        }
        let reconstructed = sum / 46999. * 2_f32.sqrt();
        assert!((reconstructed - CEILING).abs() < 0.01, "{reconstructed}");
    }
    #[test]
    fn almost_equal_transients_each_keep_their_own_deadline() {
        let mut master = Master::new(48000.);
        for n in 0..2000 {
            let input = match n {
                600 => 3.0,
                877 => 2.99,
                _ => 0.,
            };
            let y = master.tick((input, 0.));
            assert!(y.0.abs() <= CEILING + 1e-5);
        }
    }

    #[test]
    fn impulsive_peaks_do_not_clip_and_recover() {
        let mut master = Master::new(44100.);
        for n in 0..64000 {
            let x = if (1400..3600).contains(&n) && n % 97 == 0 {
                (2. + n as f32 / 1130., -5.)
            } else {
                (0.32, 0.)
            };
            let y = master.tick(x);
            assert!(y.0.abs().max(y.1.abs()) <= CEILING + 1e-5);
            if n > 61000 {
                assert!((y.0 - 0.32).abs() < 0.00001);
            }
        }
    }
}
