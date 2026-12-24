//! Stereo-linked peak protection. Only the detector sees upsampling, so a
//! quiet passage comes out bit-identical, with a fixed six ms of delay.
//!
//! Two gains share the work. A slow one follows sustained loudness, and moves
//! too little within a cycle of a bass note to distort it. What a short peak
//! still needs is a dip of a few ms, over before it can be heard as pumping.
use crate::math::pole;
use crate::simd::F4;
use crate::BLOCK;
use std::array::from_fn;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::f32::consts::PI;

const CEILING: f32 = 0.855;
/// Peaks above the ceiling go 0.25 dB below it. No short filter reads what lies
/// next to the Nyquist frequency, and cymbals reach that far.
const MARGIN: f32 = 0.972;
/// How long the slow gain waits before it comes back, on top of the
/// look-ahead: together, half a cycle of the lowest notes.
const HOLD: f32 = 0.009;
const ATTACK: f32 = 0.03;
const RELEASE: f32 = 0.04;
/// The most that is left to the short dips, which is 2.5 dB, and their length.
const SPARE: f32 = 0.75;
const DIP: f32 = 0.0015;

/// Samples that the reading of a peak needs on each side.
pub const REACH: usize = 16;

/// Finds how high a waveform goes between its samples: three points in
/// between, and the top of the parabola through every three neighbours. Up to
/// 19 kHz, at 44.1 kHz, it is right within 0.05 dB.
pub struct TruePeak {
    // For the pairs of samples around the gap, nearest first: the weights of
    // sum and difference a quarter of the way, and of the sum half way.
    weights: [[F4; 3]; REACH],
    // No reading can exceed the samples by more than this.
    overshoot: f32,
}
impl TruePeak {
    pub fn new() -> Self {
        // Windowed sinc, normalized for unit gain at DC.
        let kernel = |phase: f32| {
            let weights: [f32; 2 * REACH] = from_fn(|i| {
                let x = PI * (i as f32 - (REACH - 1) as f32 - phase);
                x.sin() / x * (0.54 + 0.46 * (x / REACH as f32).cos())
            });
            let sum = weights.iter().sum::<f32>();
            weights.map(|w| w / sum)
        };
        let (quarter, half) = (kernel(0.25), kernel(0.5));
        let gain = |w: [f32; 2 * REACH]| w.iter().map(|w| w.abs()).sum::<f32>();
        Self {
            weights: from_fn(|i| {
                let (a, b) = (quarter[REACH - 1 - i], quarter[REACH + i]);
                [(a + b) / 2., (a - b) / 2., half[REACH + i]].map(F4::splat)
            }),
            // The parabola adds a quarter at most.
            overshoot: gain(quarter).max(gain(half)) * 1.2501,
        }
    }
    /// The highest that `peaks` could get from samples up to `loudest`.
    pub fn bound(&self, loudest: f32) -> f32 {
        loudest * self.overshoot
    }

    /// The points 1/4, 1/2 and 3/4 of the way from each of four consecutive
    /// samples to the next. The first one has `REACH - 1` others before it.
    #[inline(always)]
    fn between(&self, x: &[f32]) -> [F4; 3] {
        let x = &x[..2 * REACH + 3];
        let [mut even, mut odd, mut half] = [F4::splat(0.); 3];
        for (i, [e, o, h]) in self.weights.iter().enumerate() {
            let (a, b) = (F4::load(&x[REACH - 1 - i..]), F4::load(&x[REACH + i..]));
            even = even + *e * (a + b);
            odd = odd + *o * (a - b);
            half = half + *h * (a + b);
        }
        [even + odd, half, even - odd]
    }

    /// Raises every peak to that of the waveform from its sample to the next
    /// one. `x` starts `REACH` samples early and goes on `REACH` after the
    /// last. Peaks are found in fours, so their number is a multiple of four.
    pub fn raise(&self, x: &[f32], peaks: &mut [f32]) {
        let mut before = self.between(x)[2].first();
        for (i, peaks) in peaks.chunks_exact_mut(4).enumerate() {
            let x = &x[4 * i + 1..];
            let (start, end) = (F4::load(&x[REACH - 1..]), F4::load(&x[REACH..]));
            let [a, b, c] = self.between(x);
            let last = F4::new([before, c.first(), c.second(), c.third()]);
            before = c.fourth();
            F4::load(peaks)
                .max(crest(last, start, a))
                .max(crest(start, a, b))
                .max(crest(a, b, c))
                .max(crest(b, c, end))
                .store(peaks);
        }
    }
}

// The top of the parabola through three readings, when the middle one is the
// highest. Otherwise one of the others stands for it.
#[inline(always)]
fn crest(left: F4, middle: F4, right: F4) -> F4 {
    let (left, middle, right) = (left.abs(), middle.abs(), right.abs());
    let bend = (middle + middle - left - right).max(F4::splat(1e-20));
    let lean = (right - left).abs().min(bend);
    middle + F4::splat(0.125) * lean * (lean * bend.recip())
}

/// Gives back what it got some frames before.
pub struct Delay<T> {
    history: Vec<T>,
    cursor: usize,
}
impl<T: Copy> Delay<T> {
    pub fn new(frames: usize, value: T) -> Self {
        Self {
            history: vec![value; frames],
            cursor: 0,
        }
    }
    #[inline]
    pub fn push(&mut self, value: T) -> T {
        let oldest = std::mem::replace(&mut self.history[self.cursor], value);
        self.cursor += 1;
        if self.cursor == self.history.len() {
            self.cursor = 0
        }
        oldest
    }
}

// Whole numbers, whose sum is exact: it does not drift over the hours, and
// comes back to zero after the last reduction.
struct Average {
    history: Delay<i32>,
    sum: i64,
    // One over the length, times 2^31.
    share: i64,
}
impl Average {
    const UNIT: f32 = (1 << 30) as f32;
    fn new(frames: usize) -> Self {
        Self {
            history: Delay::new(frames, 0),
            sum: 0,
            share: (1 << 31) / frames as i64,
        }
    }
    #[inline]
    fn push(&mut self, value: i32) -> i32 {
        self.sum += value as i64 - self.history.push(value) as i64;
        ((self.sum * self.share) >> 31) as i32
    }
}

/// Two averages in a row, for values up to 1. They turn a step into a slope
/// without corners, which is complete after `span` frames.
pub struct Smooth([Average; 2]);
impl Smooth {
    pub fn new(span: usize) -> Self {
        Self([span / 2, span - span / 2].map(Average::new))
    }
    #[inline]
    pub fn push(&mut self, value: f32) -> f32 {
        let [one, two] = &mut self.0;
        two.push(one.push((value * Average::UNIT) as i32)) as f32 / Average::UNIT
    }
}

/// The highest of the last frames. It only keeps those that can still count,
/// and no zeros.
struct Highest {
    frames: usize,
    queue: VecDeque<(usize, f32)>,
}
impl Highest {
    fn new(frames: usize) -> Self {
        Self {
            frames,
            queue: VecDeque::with_capacity(frames + 1),
        }
    }
    #[inline]
    fn push(&mut self, now: usize, value: f32) -> f32 {
        let old = |(born, _): &(usize, f32)| now.wrapping_sub(*born) >= self.frames;
        if self.queue.front().is_some_and(old) {
            self.queue.pop_front();
        }
        if value > 0. {
            while self.queue.back().is_some_and(|(_, other)| *other <= value) {
                self.queue.pop_back();
            }
            self.queue.push_back((now, value));
        }
        self.queue.front().map_or(0., |(_, highest)| *highest)
    }
}

pub struct Limiter {
    ceiling: f32,
    detector: TruePeak,
    // The delayed input followed by the block being processed.
    lines: [Vec<f32>; 2],
    delay: usize,
    now: usize,
    // Frames for which something may still remember a reduction.
    awake: usize,
    // The slow gain: from the peaks ahead, through an envelope.
    ahead: Highest,
    envelope: f32,
    attack: f32,
    release: f32,
    slow: Smooth,
    // The dips, for the same peaks when they reach the slow gain.
    peaks: Delay<f32>,
    rest: Highest,
    dip: Smooth,
    gains: Delay<f32>,
    lowest: f32,
}

/// Frames between the input and the output.
pub fn latency(rate: f32) -> usize {
    (rate * 0.006) as usize
}

impl Limiter {
    pub fn new(rate: f32) -> Self {
        let delay = latency(rate);
        // A slope that starts with its peak is complete `span - 2` frames
        // later. One frame more in the windows covers the gap between two
        // samples, whose peak is written on the first one.
        let short = (rate * DIP) as usize;
        let long = delay + 4 - REACH - short;
        Self {
            ceiling: CEILING,
            detector: TruePeak::new(),
            lines: [0; 2].map(|_| vec![0.; delay + BLOCK]),
            delay,
            now: 0,
            awake: 0,
            ahead: Highest::new(long + (rate * HOLD) as usize),
            envelope: 0.,
            attack: pole(ATTACK, rate),
            release: pole(RELEASE, rate),
            slow: Smooth::new(long),
            peaks: Delay::new(long - 2, 0.),
            rest: Highest::new(short),
            dip: Smooth::new(short),
            gains: Delay::new(short - 2, 1.),
            lowest: 1.,
        }
    }
    /// Highest true peak at the output, as an amplitude. Zero takes the
    /// limiter out and leaves its delay.
    pub fn set(&mut self, ceiling: f32) {
        self.ceiling = if ceiling > 0. { ceiling } else { f32::INFINITY };
    }
    /// The deepest reduction of the last block, in dB, zero or more.
    pub fn reduction(&self) -> f32 {
        20. * self.lowest.recip().log10()
    }

    /// Up to `BLOCK` frames, in place.
    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        let (delay, count) = (self.delay, left.len());
        let mut loudest = 0_f32;
        for (line, side) in self.lines.iter_mut().zip([&*left, &*right]) {
            line[delay..delay + count].copy_from_slice(side);
            for x in &line[delay - 2 * REACH..delay + count] {
                loudest = loudest.max(x.abs());
            }
        }
        // Up to three frames after a short last group are never read.
        let mut peaks = [0.; BLOCK];
        if self.detector.bound(loudest) > self.ceiling {
            for line in &self.lines {
                let peaks = &mut peaks[..count.next_multiple_of(4)];
                self.detector.raise(&line[delay - 2 * REACH..], peaks);
            }
        }
        let peaks = &peaks[..count];
        left.copy_from_slice(&self.lines[0][..count]);
        right.copy_from_slice(&self.lines[1][..count]);
        self.lowest = 1.;
        if self.awake > 0 || peaks.iter().any(|peak| *peak > self.ceiling) {
            for ((l, r), peak) in left.iter_mut().zip(right).zip(peaks) {
                let gain = self.gain(*peak);
                self.lowest = self.lowest.min(gain);
                *l *= gain;
                *r *= gain;
            }
        }
        for line in &mut self.lines {
            line.copy_within(count..count + delay, 0);
        }
    }

    #[inline]
    fn gain(&mut self, peak: f32) -> f32 {
        let aim = self.ceiling * MARGIN;
        let excess = |peak: f32| (1. - aim / peak).max(0.);
        let peak = if peak > self.ceiling { peak } else { 0. };
        self.now = self.now.wrapping_add(1);

        let highest = self.ahead.push(self.now, peak);
        let need = excess(highest);
        self.envelope = if need > self.envelope {
            need + (self.envelope - need) * self.attack
        } else {
            need.max(self.envelope * self.release)
        };
        if self.envelope < 1e-8 {
            self.envelope = 0.
        }
        self.envelope = self.envelope.max(excess(highest * SPARE));
        let slow = 1. - self.slow.push(self.envelope);

        let rest = excess(self.peaks.push(peak) * slow);
        let dip = self.dip.push(self.rest.push(self.now, rest));
        self.awake = if need + self.envelope + rest > 0. {
            self.delay
        } else {
            self.awake.saturating_sub(1)
        };
        self.gains.push(slow) * (1. - dip)
    }
}

/// The limiter alone, for whoever has a mix without it. The two channels
/// follow each other in the buffer, `count` frames each.
struct Output {
    gain: f32,
    limiter: Limiter,
    buffer: [f32; BLOCK * 2],
}
thread_local! {
    static OUTPUT: RefCell<Option<Output>> = const { RefCell::new(None) };
}

#[no_mangle]
pub extern "C" fn prepare_limiter(rate: f32, ceiling: f32, gain: f32) -> *mut f32 {
    OUTPUT.with(|cell| {
        let mut limiter = Limiter::new(rate);
        limiter.set(ceiling);
        let buffer = [0.; BLOCK * 2];
        cell.borrow_mut()
            .insert(Output {
                gain,
                limiter,
                buffer,
            })
            .buffer
            .as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn prepare_master(rate: f32) -> *mut f32 {
    prepare_limiter(rate, CEILING, 1.)
}

#[no_mangle]
pub extern "C" fn limit(count: usize) {
    OUTPUT.with(|cell| {
        let mut slot = cell.borrow_mut();
        let Some(Output {
            gain,
            limiter,
            buffer,
        }) = slot.as_mut()
        else {
            return;
        };
        let count = count.min(BLOCK);
        buffer.iter_mut().for_each(|x| *x *= *gain);
        let (left, right) = buffer[..2 * count].split_at_mut(count);
        limiter.render(left, right)
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::math::Noise;
    impl Limiter {
        fn tick(&mut self, (left, right): (f32, f32)) -> (f32, f32) {
            let mut frame = [left, right];
            let [left, right] = frame.each_mut().map(std::slice::from_mut);
            self.render(left, right);
            (frame[0], frame[1])
        }
        // The same signal in both channels, without the delay.
        fn run(&mut self, input: &[f32], blocks: &[usize]) -> Vec<f32> {
            let mut out = [input, &vec![0.; self.delay]].concat();
            let mut sizes = blocks.iter().cycle();
            let mut rest = &mut out[..];
            while !rest.is_empty() {
                let count = rest.len().min(*sizes.next().unwrap());
                let (block, next) = rest.split_at_mut(count);
                let mut other = block.to_vec();
                self.render(block, &mut other);
                assert_eq!(block, other);
                rest = next;
            }
            out.split_off(self.delay)
        }
    }
    pub fn tones(rate: f32, seconds: f32, parts: &[(f32, f32)]) -> Vec<f32> {
        (0..(rate * seconds) as usize)
            .map(|n| {
                let wave = |(hz, level): &(f32, f32)| {
                    let turns = n as f64 * *hz as f64 / rate as f64;
                    level * (2. * PI * turns.fract() as f32).sin()
                };
                parts.iter().map(wave).sum()
            })
            .collect()
    }
    // Amplitude of a frequency over a whole number of its cycles.
    pub fn line(x: &[f32], hz: f32, rate: f32) -> f64 {
        let turn = 2. * std::f64::consts::PI * hz as f64 / rate as f64;
        let (re, im) = x.iter().enumerate().fold((0., 0.), |(re, im), (n, x)| {
            let (sin, cos) = (turn * n as f64).sin_cos();
            (re + *x as f64 * cos, im + *x as f64 * sin)
        });
        2. * f64::hypot(re, im) / x.len() as f64
    }
    // Eight points per sample, through 128 taps.
    pub fn true_peak(x: &[f32]) -> f32 {
        let phases: Vec<[f64; 128]> = (1..8)
            .map(|phase| {
                let weights: [f64; 128] = from_fn(|i| {
                    let x = std::f64::consts::PI * (i as f64 - 63. - phase as f64 / 8.);
                    x.sin() / x * (0.54 + 0.46 * (x / 64.).cos())
                });
                let sum = weights.iter().sum::<f64>();
                weights.map(|w| w / sum)
            })
            .collect();
        let between = |x: &[f32], w: &[f64; 128]| -> f64 {
            x.iter().zip(w).map(|(x, w)| *x as f64 * w).sum::<f64>()
        };
        let mut highest = x.iter().fold(0_f32, |top, x| top.max(x.abs()));
        for x in x.windows(128) {
            // Only where the neighbours are high enough to matter.
            if x[63].abs().max(x[64].abs()) > 0.5 * highest {
                for w in &phases {
                    highest = highest.max(between(x, w).abs() as f32);
                }
            }
        }
        highest
    }

    #[test]
    fn below_ceiling_only_delays_the_input() {
        for rate in [32000., 44100., 48000., 96000., 192000.] {
            let mut limiter = Limiter::new(rate);
            let delay = latency(rate);
            assert_eq!(delay, (rate * 0.006) as usize);
            for n in 0..delay + 90 {
                let x = if n == 11 { (-0.74, 0.64) } else { (0., 0.) };
                let y = limiter.tick(x);
                let late = if n == 11 + delay {
                    (-0.74, 0.64)
                } else {
                    (0., 0.)
                };
                assert_eq!(y, late);
            }
        }
    }
    #[test]
    fn intersample_peaks_trigger_gain_reduction_on_both_channels() {
        let mut limiter = Limiter::new(48000.);
        // At Fs/4 and pi/4 phase, all four PCM values are below threshold.
        // The reconstructed sine is sqrt(2) times the sample peak.
        let mut sum = 0.;
        for n in 0..48000 {
            let s = if n % 4 < 2 { 0.82 } else { -0.82 };
            let y = limiter.tick((s, -0.5 * s));
            assert_eq!(y.1, -0.5 * y.0);
            if n > 1000 {
                sum += y.0.abs();
            }
        }
        let reconstructed = sum / 46999. * 2_f32.sqrt();
        assert!(
            (reconstructed - CEILING * MARGIN).abs() < 0.002,
            "{reconstructed}"
        );
    }
    #[test]
    fn almost_equal_transients_each_keep_their_own_deadline() {
        let mut limiter = Limiter::new(48000.);
        for n in 0..2000 {
            let input = match n {
                600 => 3.0,
                877 => 2.99,
                _ => 0.,
            };
            let y = limiter.tick((input, 0.));
            assert!(y.0.abs() <= CEILING + 1e-5);
        }
    }
    #[test]
    fn impulsive_peaks_do_not_clip_and_recover() {
        let mut limiter = Limiter::new(44100.);
        for n in 0..64000 {
            let x = if (1400..3600).contains(&n) && n % 97 == 0 {
                (2. + n as f32 / 1130., -5.)
            } else {
                (0.32, 0.)
            };
            let y = limiter.tick(x);
            assert!(y.0.abs().max(y.1.abs()) <= CEILING + 1e-5);
            if n > 61000 {
                assert!((y.0 - 0.32).abs() < 0.00001);
            }
        }
    }
    #[test]
    fn the_waveform_between_the_samples_stays_below_the_ceiling() {
        let ceiling = 10_f32.powf(-1. / 20.);
        for rate in [44100., 48000., 96000.] {
            // A dense chord up to 17 kHz with clicks on top.
            let chord = [
                55., 233., 991., 3301., 7001., 11003., 14009., 16001., 17011.,
            ];
            let mut x = tones(rate, 1.5, &chord.map(|hz| (hz, 0.3)));
            let mut noise = Noise(7);
            for x in &mut x {
                if noise.next() > 0.998 {
                    *x += 2. * noise.next();
                }
            }
            for gain in [0.6, 1., 2.] {
                let mut limiter = Limiter::new(rate);
                limiter.set(ceiling);
                let loud: Vec<f32> = x.iter().map(|x| gain * x).collect();
                let over = 20. * (true_peak(&limiter.run(&loud, &[128])) / ceiling).log10();
                assert!((-0.3..0.1).contains(&over), "{rate} {gain}: {over} dB");
            }
        }
    }
    #[test]
    fn the_blocks_of_the_stream_leave_no_trace() {
        let mut noise = Noise(3);
        let mut x = tones(44100., 1., &[(47., 0.9), (1310., 0.5)]);
        for (n, x) in x.iter_mut().enumerate() {
            // Loud and quiet passages, so that every path is taken.
            *x = if n % 9000 < 5000 { *x } else { 0.1 * *x } + 0.2 * noise.next();
        }
        let whole = Limiter::new(44100.).run(&x, &[512]);
        for blocks in [&[1][..], &[128], &[61, 1, 3, 200]] {
            assert!(Limiter::new(44100.).run(&x, blocks) == whole, "{blocks:?}");
        }
    }
    #[test]
    fn a_loud_bass_note_is_not_distorted() {
        for bass in [41., 50., 60.] {
            // Three and nine dB over the ceiling, with a note above that shows
            // whether the gain moves with every cycle of the bass.
            for level in [1.21, 2.41] {
                let chord = [(bass, 0.8 * level), (1000., 0.2 * level)];
                let x = tones(48000., 3., &chord);
                let y = &Limiter::new(48000.).run(&x, &[128])[48000..];
                let power = |lines: &mut dyn Iterator<Item = f32>| {
                    lines.map(|hz| line(y, hz, 48000.).powi(2)).sum::<f64>()
                };
                let sides = (-6..=6).filter(|k| *k != 0);
                let sides = power(&mut sides.map(|k| 1000. + k as f32 * bass));
                let harmonics = power(&mut (2..9).map(|k| k as f32 * bass));
                let tone = line(y, 1000., 48000.);
                let note = line(y, bass, 48000.);
                assert!(sides.sqrt() / tone < 0.002, "{bass} Hz: {sides} {tone}");
                assert!(harmonics.sqrt() / note < 0.002, "{bass} Hz: {harmonics}");
            }
        }
    }
    #[test]
    fn a_short_peak_leaves_the_music_alone() {
        // Two dB for 2 ms, over a steady note.
        let mut x = tones(48000., 1., &[(500., 0.3)]);
        for x in &mut x[24000..24096] {
            *x += 0.75;
        }
        let y = Limiter::new(48000.).run(&x, &[128]);
        let deepest = |range: std::ops::Range<usize>| {
            range
                .filter(|n| x[*n].abs() > 0.1)
                .fold(1_f32, |low, n| low.min(y[n] / x[n]))
        };
        assert!(deepest(24000..24096) < 0.85);
        // Less than one dB is left around the dip, and nothing 120 ms later.
        assert!(deepest(23000..23900) > 0.9 && deepest(24200..48000) > 0.9);
        assert!(deepest(30000..48000) > 0.99);
    }
    #[test]
    fn a_ceiling_of_zero_only_leaves_the_delay() {
        let mut limiter = Limiter::new(48000.);
        limiter.set(0.);
        let x = tones(48000., 0.1, &[(500., 7.)]);
        assert_eq!(limiter.run(&x, &[128]), x);
        assert_eq!(limiter.reduction(), 0.);
    }
}
