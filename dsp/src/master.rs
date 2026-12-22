//! Stereo-linked peak protection. Only the detector sees upsampling, so a
//! quiet passage comes out bit-identical, with a fixed six ms of delay.
use crate::math::pole;
use crate::simd::F4;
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
    fn value(&self) -> f32 {
        (self.sum * self.scale) as f32
    }
    #[inline]
    fn push(&mut self, value: f32) -> f32 {
        self.sum += value as f64 - self.history[self.cursor] as f64;
        self.history[self.cursor] = value;
        self.cursor += 1;
        if self.cursor == self.history.len() {
            self.cursor = 0
        }
        self.value()
    }
}

struct Master {
    filters: [[f32; TAPS]; 3],
    // No interpolated value can exceed the sample peak by more than this.
    overshoot: f32,
    // The delayed input followed by the block being processed.
    lines: [Vec<f32>; 2],
    delay: usize,
    attenuation: f32,
    release: f32,
    pending: VecDeque<(usize, f32)>,
    frame: usize,
    smoothing: [Average; 2],
    // Frames since the last reduction, up to the memory of both averages.
    calm: usize,
    buffer: [f32; BLOCK * 2],
}

impl Master {
    fn new(rate: f32) -> Self {
        // Keep enough time for two stages of control smoothing after
        // allowing for the group delay of the interpolation filter.
        let delay = ((rate * 0.006) as usize).max(TAPS + 2);
        let width = (delay - TAPS) / 2;
        let filters = [kernel(0.25), kernel(0.5), kernel(0.75)];
        let gains = filters.map(|w| w.iter().map(|x| x.abs()).sum::<f32>());
        Self {
            filters,
            overshoot: gains.into_iter().fold(1., f32::max) * 1.0001,
            lines: [vec![0.; delay + BLOCK], vec![0.; delay + BLOCK]],
            delay,
            attenuation: 0.,
            release: pole(0.073, rate),
            pending: VecDeque::with_capacity(delay + TAPS + 1),
            frame: 0,
            smoothing: [Average::new(width), Average::new(width)],
            calm: 2 * width,
            buffer: [0.; BLOCK * 2],
        }
    }

    // Detect peaks on the original timeline and at 1/4 sample spacing, for
    // four consecutive frames.
    #[inline(always)]
    fn peaks(&self, frame: usize) -> F4 {
        let taps = self.lines.each_ref().map(|line| -> &[f32; TAPS + 3] {
            line[self.delay + frame - (TAPS - 1)..][..TAPS + 3]
                .try_into()
                .unwrap()
        });
        // Three phases of both channels, independent of each other.
        let mut sums = [[F4::splat(0.); 3]; 2];
        for i in 0..TAPS {
            for (sums, taps) in sums.iter_mut().zip(taps) {
                let x = F4::load(&taps[TAPS - 1 - i..]);
                for (sum, weights) in sums.iter_mut().zip(&self.filters) {
                    *sum = *sum + F4::splat(weights[i]) * x;
                }
            }
        }
        let samples = taps.map(|taps| F4::load(&taps[TAPS - 1..]).abs());
        let mut peak = samples[0].max(samples[1]);
        for sum in sums.into_iter().flatten() {
            peak = peak.max(sum.abs());
        }
        peak
    }

    fn render(&mut self, count: usize) {
        let delay = self.delay;
        let mut loudest = 0_f32;
        for (line, input) in self.lines.iter_mut().zip(self.buffer.chunks_exact(count)) {
            line[delay..delay + count].copy_from_slice(input);
            for x in &line[delay + 1 - TAPS..delay + count] {
                loudest = loudest.max(x.abs());
            }
        }
        // Up to three frames after a short last group are never read.
        let mut peaks = [0.; BLOCK];
        if loudest * self.overshoot > CEILING {
            for (i, group) in peaks[..count.next_multiple_of(4)]
                .chunks_exact_mut(4)
                .enumerate()
            {
                self.peaks(4 * i).store(group);
            }
        }
        let peaks = &peaks[..count];
        let quiet = peaks.iter().all(|peak| *peak <= CEILING);
        let (left, right) = self.buffer[..2 * count].split_at_mut(count);
        left.copy_from_slice(&self.lines[0][..count]);
        right.copy_from_slice(&self.lines[1][..count]);
        // Once both averages only contain equal values the gain is constant.
        if quiet && self.calm == 2 * self.smoothing[0].history.len() {
            let gain = 1. - self.smoothing[1].value();
            if gain != 1. {
                for x in left.iter_mut().chain(right) {
                    *x *= gain;
                }
            }
            self.frame = self.frame.wrapping_add(count);
        } else {
            for (i, peak) in peaks.iter().enumerate() {
                let gain = self.gain(*peak);
                self.buffer[i] *= gain;
                self.buffer[count + i] *= gain;
            }
        }
        for line in &mut self.lines {
            line.copy_within(count..count + delay, 0);
        }
    }

    #[inline]
    fn gain(&mut self, peak: f32) -> f32 {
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
        self.calm = if self.attenuation > 0. {
            0
        } else {
            (self.calm + 1).min(2 * self.smoothing[0].history.len())
        };
        let ramp = self.smoothing[0].push(self.attenuation);
        1. - self.smoothing[1].push(ramp)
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
        if count > 0 {
            master.render(count.min(BLOCK))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    impl Master {
        fn tick(&mut self, input: (f32, f32)) -> (f32, f32) {
            (self.buffer[0], self.buffer[1]) = input;
            self.render(1);
            (self.buffer[0], self.buffer[1])
        }
    }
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
