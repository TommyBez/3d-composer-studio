//! Saturation without aliasing. The dry sound passes as it is, and what bends
//! its waves is worked out apart, at twice the rate. The gain at each point of
//! a wave is compared with the average of the last moments, so a sound gets
//! richer and not louder.
use crate::dynamics::Glide;
use crate::math::pole;
use crate::simd::F4;
use std::array::from_fn;
use std::f32::consts::TAU;

/// Every strip has this delay, in frames, with or without saturation, so that
/// the tracks stay together.
pub const LATENCY: usize = UP + DOWN - 1;

// Size of the filters to the double rate and back. They have four times as many
// numbers, less one.
const UP: usize = 3;
const DOWN: usize = 4;
// A line of frames, left and right, begins with the last ones of the block
// before. A register holds two frames.
const PAST: usize = 2 * DOWN;
const SPAN: usize = 128;
type Line = [[f32; 2]; PAST + SPAN + 1];
type Window = [[f32; 2]; PAST + 1];

// How steep the curve is at the full amount, and how deep a wave can bend.
const STEEP: f32 = 5.;
const DEPTH: f32 = 0.8;
// The two halves of a wave are never quite alike.
const EVEN: f32 = 0.03;
// How the average gain falls with the power of a sound.
const LOSS: f32 = 1.9;
const MEMORY: f32 = 0.02;
// Above this frequency a sound bends less, or the cymbals would tremble with
// every kick.
const MELLOW: f32 = 4200.;

#[inline(always)]
fn load(line: &[[f32; 2]], n: usize) -> F4 {
    F4::load(line[n..n + 2].as_flattened())
}
#[inline(always)]
fn store(x: F4, line: &mut [[f32; 2]], n: usize) {
    x.store(line[n..n + 2].as_flattened_mut());
}

// A low-pass filter of linear phase at the double rate, split into the numbers
// for the frames of the slow rate and those for the frames in between. Each
// part is symmetric: half of it is enough, with half of the middle number.
fn split<const PAIRS: usize>(cut: f32) -> [[F4; PAIRS]; 2] {
    let middle = 2 * PAIRS - 1;
    let tap = |n: usize| {
        let x = TAU * (n as f32 - middle as f32);
        let edge = x / (4 * PAIRS) as f32;
        let window = 0.42 + 0.5 * edge.cos() + 0.08 * (2. * edge).cos();
        let wave = if n == middle {
            cut
        } else {
            (cut * x).sin() / x
        };
        window * wave
    };
    let sum: f32 = (0..=2 * middle).map(tap).sum();
    [0, 1].map(|part| {
        from_fn(|i| {
            let n = 2 * i + part;
            let share = if n == middle { 1. } else { 2. };
            F4::splat(share * tap(n) / sum)
        })
    })
}
#[inline(always)]
fn window(line: &Line, n: usize) -> &Window {
    line[n..].first_chunk().unwrap()
}
// One part of a filter over the frames that end with the last two.
#[inline(always)]
fn convolve<const PAIRS: usize>(filter: &[F4; PAIRS], part: usize, x: &Window) -> F4 {
    let mut sum = F4::splat(0.);
    for (i, k) in filter.iter().enumerate() {
        let (new, old) = (PAST - 1 - i, PAST - 2 * PAIRS + part + i);
        sum = sum + *k * (load(x, new) + load(x, old));
    }
    sum
}

// A one-pole low-pass filter that advances two frames at a time.
#[derive(Clone, Copy)]
struct Smooth {
    pole: F4,
    square: F4,
    new: F4,
}
impl Smooth {
    fn new(seconds: f32, rate: f32) -> Self {
        let pole = pole(seconds, rate);
        Self {
            pole: F4::splat(pole),
            square: F4::splat(pole * pole),
            new: F4::splat(1. - pole),
        }
    }
    // The next two frames, from the last two and from two pairs of its input
    // in a row.
    #[inline(always)]
    fn tick(&self, last: F4, [a, b]: [F4; 2]) -> F4 {
        let before = F4::new([a.third(), a.fourth(), b.first(), b.second()]);
        self.square * last + self.new * (b + self.pole * before)
    }
}

pub struct Drive {
    steep: Glide<1>,
    up: [[F4; UP]; 2],
    down: [[F4; DOWN]; 2],
    mellow: Smooth,
    memory: Smooth,
    dry: Line,
    // What bends and its average power.
    soft: Line,
    power: Line,
    // By how much, in the frames and between them.
    bend: [Line; 2],
    // The same at the slow rate and its average.
    wet: Line,
    shift: Line,
    // Whether anything is left of these.
    bent: bool,
}
impl Drive {
    pub fn new(rate: f32) -> Self {
        // The filters between the rates do a part of this, the smaller the
        // higher the rate.
        let part = MELLOW / (0.11 * rate);
        let mellow = MELLOW / (1. - part * part).max(0.01).sqrt();
        let line = [[0.; 2]; PAST + SPAN + 1];
        Self {
            steep: Glide::new(rate),
            up: split(0.09),
            down: split(0.1),
            mellow: Smooth::new(1. / (TAU * mellow), rate),
            memory: Smooth::new(MEMORY, rate),
            dry: line,
            soft: line,
            power: line,
            bend: [line; 2],
            wet: line,
            shift: line,
            bent: false,
        }
    }
    /// `amount` goes from 0, which only delays, to 1. The loudness stays the
    /// same and the amount glides from the last one.
    pub fn render(&mut self, amount: f32, left: &mut [f32], right: &mut [f32]) {
        self.steep.aim([STEEP * amount]);
        let mut at = 0;
        while at < left.len() {
            let (count, [steep], [change]) = self.steep.span(SPAN.min(left.len() - at));
            let (l, r) = (&mut left[at..][..count], &mut right[at..][..count]);
            at += count;
            for (x, (l, r)) in self.dry[PAST..].iter_mut().zip(l.iter().zip(&*r)) {
                *x = [*l, *r];
            }
            if steep != 0. || change != 0. || self.bent {
                self.soften(count);
                self.saturate(count, steep, change);
                self.gather(l, r);
                carry(&mut self.soft, count);
                carry(&mut self.power, count);
                let [a, b] = &mut self.bend;
                let left = [a, b, &mut self.wet, &mut self.shift].map(|line| carry(line, count));
                self.bent = left.contains(&true);
            } else {
                // Turned on again it starts from rest.
                self.soft[..PAST].fill([0.; 2]);
                self.power[..PAST].fill([0.; 2]);
                let dry = self.dry[PAST - LATENCY..].iter();
                for (x, (l, r)) in dry.zip(l.iter_mut().zip(r)) {
                    [*l, *r] = *x;
                }
            }
            carry(&mut self.dry, count);
        }
    }
    fn soften(&mut self, count: usize) {
        // The square of a very faint sound would slow the processor down.
        let awake = F4::splat(1e-10);
        let mut soft = load(&self.soft, PAST - 2);
        let mut power = load(&self.power, PAST - 2);
        let mut dry = load(&self.dry, PAST - 2) + awake;
        let mut square = soft * soft;
        for n in (0..count).step_by(2) {
            let next = load(&self.dry[PAST..], n) + awake;
            soft = self.mellow.tick(soft, [dry, next]);
            dry = next;
            let next = soft * soft;
            power = self.memory.tick(power, [square, next]);
            square = next;
            store(soft, &mut self.soft[PAST..], n);
            store(power, &mut self.power[PAST..], n);
        }
    }
    fn saturate(&mut self, count: usize, steep: f32, change: f32) {
        let next = steep + change;
        let mut steep = F4::new([steep, steep, next, next]);
        let change = F4::splat(2. * change);
        let (one, loss) = (F4::splat(1.), F4::splat(LOSS));
        // Half of everything, because both parts of the filter add up.
        let (depth, even) = (F4::splat(0.5 * DEPTH), F4::splat(0.5 * EVEN));
        for n in (0..count).step_by(2) {
            let curve = steep * steep;
            let loud = curve * load(&self.power[PAST..], n);
            // Loud sounds bend in proportion, or only the middle of their waves
            // would, with a harsh edge.
            let room = one + loud;
            let mean = room * (room + loss * loud).recip();
            let (even, mean) = (even * steep * mean, depth * mean);
            for part in 0..2 {
                let x = convolve(&self.up[part], part, window(&self.soft, n + 1));
                let gain = room * (room + curve * x * x).recip();
                let y = x * (gain * (depth + even * x) - mean);
                store(y, &mut self.bend[part][PAST..], n);
            }
            steep = steep + change;
        }
    }
    // Back to the slow rate and to the dry sound. The average of the bend is
    // left out, since it would only shift the wave.
    fn gather(&mut self, left: &mut [f32], right: &mut [f32]) {
        let mut wet = load(&self.wet, PAST - 2);
        let mut shift = load(&self.shift, PAST - 2);
        let pairs = left.chunks_mut(2).zip(right.chunks_mut(2));
        for (n, (left, right)) in pairs.enumerate() {
            let n = 2 * n;
            let next = convolve(&self.down[0], 0, window(&self.bend[0], n + 1))
                + convolve(&self.down[1], 1, window(&self.bend[1], n));
            shift = self.memory.tick(shift, [wet, next]);
            wet = next;
            store(wet, &mut self.wet[PAST..], n);
            store(shift, &mut self.shift[PAST..], n);
            let y = load(&self.dry[PAST - LATENCY..], n) + (wet - shift);
            (left[0], right[0]) = (y.first(), y.second());
            if let ([_, left], [_, right]) = (left, right) {
                (*left, *right) = (y.third(), y.fourth());
            }
        }
    }
}
// The last frames of a line become its past. Returns whether they hold anything
// but numbers so small that they would only slow the processor down.
#[inline(always)]
fn carry(line: &mut Line, count: usize) -> bool {
    let mut top = F4::splat(0.);
    for n in (0..PAST).step_by(2) {
        let x = load(line, count + n);
        store(x, line, n);
        top = top.max(x.abs());
    }
    let sounds = top.sums(top).first() > 1e-15;
    if !sounds {
        line[..PAST].fill([0.; 2]);
    }
    sounds
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::{sine, Filter, Noise};
    use std::f64::consts::TAU;

    // Plays a sound in blocks of these sizes.
    fn play(on: &mut Drive, amount: f32, sizes: &[usize], left: &mut [f32], right: &mut [f32]) {
        let (mut at, mut sizes) = (0, sizes.iter().cycle());
        while at < left.len() {
            let end = (at + sizes.next().unwrap()).min(left.len());
            on.render(amount, &mut left[at..end], &mut right[at..end]);
            at = end;
        }
    }
    // What becomes of a sound in both channels, without the delay.
    fn driven(rate: f32, amount: f32, sound: &[f32]) -> Vec<f32> {
        let (mut left, mut right) = (sound.to_vec(), sound.to_vec());
        play(&mut Drive::new(rate), amount, &[128], &mut left, &mut right);
        assert!(left == right);
        left.split_off(LATENCY)
    }
    fn decibels(x: f64) -> f64 {
        20. * x.log10()
    }
    fn rms(sound: &[f32]) -> f64 {
        let power: f64 = sound.iter().map(|x| (*x as f64).powi(2)).sum();
        (power / sound.len() as f64).sqrt()
    }
    fn tone(hz: f64, peak: f64, rate: f32, frames: usize) -> Vec<f32> {
        let (turn, peak) = (TAU * hz / rate as f64, 10_f64.powf(peak / 20.));
        (0..frames)
            .map(|n| (peak * (turn * n as f64).sin()) as f32)
            .collect()
    }
    // One second of a sound that has settled and goes on.
    fn second(sound: &[f32], rate: f32) -> &[f32] {
        &sound[rate as usize / 2..][..rate as usize]
    }
    // The sine and the cosine of a frequency in one second of sound.
    fn partial(sound: &[f32], hz: f64) -> [f64; 2] {
        let turn = TAU * hz / sound.len() as f64;
        let sum = sound.iter().enumerate().fold([0.; 2], |sum, (n, x)| {
            let (sin, cos) = (turn * n as f64).sin_cos();
            [sum[0] + sin * *x as f64, sum[1] + cos * *x as f64]
        });
        sum.map(|x| 2. * x / sound.len() as f64)
    }
    // The levels of the first partials of a tone that has settled, in dB
    // against the lowest one.
    fn harmonics(rate: f32, amount: f32, hz: f64, peak: f64) -> Vec<f64> {
        let sound = driven(rate, amount, &tone(hz, peak, rate, 2 * rate as usize));
        let level = |k: usize| {
            let [sin, cos] = partial(second(&sound, rate), k as f64 * hz);
            decibels(sin.hypot(cos))
        };
        (1..8).map(|k| level(k) - level(1)).collect()
    }
    fn noise(frames: usize) -> Vec<f32> {
        let mut noise = Noise(77);
        (0..frames).map(|_| 0.5 * noise.next()).collect()
    }
    // Pink noise and a loop of drums at a usual level, 48 kHz.
    fn pink() -> Vec<f32> {
        let mut noise = Noise(5);
        let mut state = [0.; 3];
        let sound = (0..192000).map(|_| {
            let white = noise.next();
            state[0] = 0.99765 * state[0] + white * 0.099046;
            state[1] = 0.963 * state[1] + white * 0.2965164;
            state[2] = 0.57 * state[2] + white * 1.0526913;
            state.iter().sum::<f32>() + white * 0.1848
        });
        usual(sound.collect())
    }
    fn drums() -> Vec<f32> {
        let mut noise = Noise(9);
        let mut high = Filter::new(7000., 0.7, 48000.);
        let sound = (0..192000).map(|n| {
            let fade = |time: f32, seconds: f32| (-time / seconds).exp();
            let [beat, pair, half] = [24000, 48000, 12000].map(|x| (n % x) as f32 / 48000.);
            let kick = sine((45. * beat - 3.6 * fade(beat, 0.03) + 4.).fract());
            let snare = 0.6 * sine((190. * pair).fract()) + noise.next();
            0.9 * kick * fade(beat, 0.12)
                + 0.4 * snare * fade((pair + 0.5) % 1., 0.06)
                + 0.3 * high.tick(noise.next()).2 * fade(half, 0.02)
        });
        usual(sound.collect())
    }
    fn usual(mut sound: Vec<f32>) -> Vec<f32> {
        let gain = (10_f64.powf(-18. / 20.) / rms(&sound)) as f32;
        sound.iter_mut().for_each(|x| *x *= gain);
        sound
    }
    // Loudness as broadcasters measure it, at 48 kHz.
    fn loudness(sound: &[f32]) -> f64 {
        let mut sound: Vec<f64> = sound.iter().map(|x| *x as f64).collect();
        for [b0, b1, b2, a1, a2] in [
            [1.5351249, -2.6916962, 1.1983928, -1.6906593, 0.7324808],
            [1., -2., 1., -1.9900475, 0.9900723],
        ] {
            let mut state = [0.; 2];
            for x in &mut sound {
                let y = b0 * *x + state[0];
                state = [b1 * *x - a1 * y + state[1], b2 * *x - a2 * y];
                *x = y;
            }
        }
        let power: f64 = sound.iter().map(|x| x * x).sum();
        10. * (power / sound.len() as f64).log10()
    }

    #[test]
    fn a_high_tone_brings_no_false_notes() {
        for rate in [44100., 48000.] {
            for (hz, amount) in [(5003., 0.5), (9001., 1.), (13007., 1.), (16001., 1.)] {
                let sound = driven(rate, amount, &tone(hz, -6., rate, 2 * rate as usize));
                let mut rest = second(&sound, rate).to_vec();
                let own = (1..).map(|k| k as f64 * hz);
                for hz in own.take_while(|hz| *hz < 0.5 * rate as f64) {
                    let [sin, cos] = partial(&rest, hz);
                    let turn = TAU * hz / rate as f64;
                    for (n, x) in rest.iter_mut().enumerate() {
                        let (s, c) = (turn * n as f64).sin_cos();
                        *x -= (sin * s + cos * c) as f32;
                    }
                }
                let level = decibels(rms(&rest) / rms(&sound));
                assert!(level < -95., "{level} dB at {hz} Hz, {rate} Hz");
            }
        }
    }
    #[test]
    fn odd_harmonics_lead_and_even_ones_add_a_touch() {
        for (amount, third) in [(0.1, -57.), (0.2, -45.4), (0.5, -31.8), (1., -25.2)] {
            let level = harmonics(48000., amount, 1000., -15.);
            assert!((level[2] - third).abs() < 1., "{level:?}");
            assert!(level[1] < level[2] && level[1] > -62., "{level:?}");
            for (low, high) in [(1, 3), (2, 4), (3, 5), (4, 6)] {
                assert!(level[high] < level[low] - 15., "{level:?}");
            }
        }
    }
    #[test]
    fn the_loudness_stays() {
        for (name, sound) in [("noise", pink()), ("drums", drums())] {
            for amount in [0.05, 0.1, 0.2, 0.35, 0.5, 0.75, 1.] {
                let change = loudness(&driven(48000., amount, &sound)) - loudness(&sound);
                assert!(change.abs() < 0.3, "{change} dB, {name} at {amount}");
            }
        }
    }
    #[test]
    fn the_top_end_stays() {
        for amount in [0.2, 1.] {
            for (hz, peak) in [(30., -40.), (1000., -40.), (12000., -15.), (18000., -15.)] {
                let sound = tone(hz, peak, 44100., 88200);
                let [before, after] = [&sound, &driven(44100., amount, &sound)].map(|sound| {
                    let [sin, cos] = partial(second(sound, 44100.), hz);
                    sin.hypot(cos)
                });
                let change = decibels(after / before);
                assert!(change.abs() < 0.2, "{change} dB at {hz} Hz");
            }
        }
    }
    #[test]
    fn without_drive_it_is_a_pure_delay() {
        let sound = noise(48000);
        let mut drive = Drive::new(48000.);
        let mut before = [0.; LATENCY].to_vec();
        for amount in [0., 1., 0.3, 0.] {
            // It has a second to settle.
            for second in 0..2 {
                let (mut left, mut right) = (sound.clone(), sound.clone());
                right.reverse();
                play(&mut drive, amount, &[128, 31], &mut left, &mut right);
                before.extend(&sound);
                let same = left[..] == before[..48000];
                assert!(same == (amount == 0.) || second == 0, "{amount}");
                before.drain(..48000);
            }
        }
    }
    #[test]
    fn turned_on_again_it_starts_from_rest() {
        let mut used = Drive::new(48000.);
        play(&mut used, 1., &[128], &mut noise(4800), &mut noise(4800));
        play(&mut used, 0., &[128], &mut noise(48000), &mut noise(48000));
        let mut new = Drive::new(48000.);
        let [a, b] = [&mut used, &mut new].map(|drive| {
            play(drive, 0., &[128], &mut [0.; 128], &mut [0.; 128]);
            let mut sound = tone(440., -20., 48000., 4800);
            play(drive, 1., &[128], &mut sound, &mut [0.; 4800]);
            sound
        });
        assert!(a == b);
    }
    #[test]
    fn blocks_of_any_size_give_the_same_sound() {
        let sound = noise(48000);
        let render = |sizes: &[usize]| {
            let mut drive = Drive::new(48000.);
            let (mut left, mut right) = (sound.clone(), sound.clone());
            right.reverse();
            let parts = left.chunks_mut(8000).zip(right.chunks_mut(8000));
            for (amount, (left, right)) in [0.5, 0., 1., 0.2, 0.7, 0.1].into_iter().zip(parts) {
                play(&mut drive, amount, sizes, left, right);
            }
            left.extend(right);
            left
        };
        let (a, b) = (render(&[128]), render(&[1, 37, 128, 5, 90, 64, 3, 111]));
        let error = a
            .iter()
            .zip(&b)
            .fold(0_f32, |top, (a, b)| top.max((a - b).abs()));
        assert!(error < 5e-6, "{error}");
    }
    #[test]
    fn every_rate_gives_the_same_harmonics() {
        // Those of a tone, and how much a low note shakes a high one.
        let measure = |rate: f32| {
            let mut levels = harmonics(rate, 0.5, 700., -9.);
            levels.truncate(5);
            let frames = 2 * rate as usize;
            let low = tone(60., -8., rate, frames).into_iter();
            let both = low.zip(tone(5000., -26., rate, frames)).map(|(a, b)| a + b);
            let sound = driven(rate, 0.5, &both.collect::<Vec<_>>());
            let [shaken, high] = [5120., 5000.].map(|hz| {
                let [sin, cos] = partial(second(&sound, rate), hz);
                sin.hypot(cos)
            });
            levels.push(decibels(shaken / high));
            levels
        };
        let reference = measure(48000.);
        for rate in [44100., 96000., 192000.] {
            let levels = measure(rate);
            for (a, b) in reference.iter().zip(&levels) {
                assert!(
                    (a - b).abs() < 0.7,
                    "{levels:?} at {rate} Hz, {reference:?}"
                );
            }
        }
    }
    #[test]
    fn changes_never_click() {
        let mut left = tone(150., -6., 48000., 24000);
        let mut drive = Drive::new(48000.);
        for (k, block) in left.chunks_mut(96).enumerate() {
            drive.render([0., 1., 0.2, 0.6, 0.][k / 25 % 5], block, &mut [0.; 96]);
        }
        // What is left above 8 kHz of a tone at 150 Hz.
        for _ in 0..2 {
            let mut filter = Filter::new(8000., 0.7, 48000.);
            left.iter_mut().for_each(|x| *x = filter.tick(*x).2);
        }
        let click = left[100..].iter().fold(0_f32, |top, x| top.max(x.abs()));
        assert!(click < 3e-4, "{click}");
    }
    #[test]
    fn a_sound_that_ends_leaves_exact_silence() {
        for rate in [32000., 192000.] {
            let mut drive = Drive::new(rate);
            let frames = rate as usize;
            let mut quiet = vec![0.; frames];
            play(&mut drive, 1., &[128], &mut noise(frames), &mut quiet);
            // The channels know nothing of each other.
            assert!(quiet.iter().all(|x| *x == 0.));
            // First nothing follows, then a very faint sound.
            for level in [0., 1e-19] {
                let sound: Vec<f32> = noise(frames).iter().map(|x| level * x).collect();
                let mut left = sound.clone();
                for left in left.chunks_mut(128) {
                    drive.render(1., left, &mut quiet[..left.len()]);
                    // No numbers that slow a processor down.
                    let [a, b] = &drive.bend;
                    let state = [&drive.soft, &drive.power, a, b, &drive.wet, &drive.shift];
                    let mut state = state.into_iter().flatten().flatten();
                    assert!(state.all(|x| *x == 0. || x.abs() > 1e-30));
                }
                // In the end there is only the sound itself.
                assert!(!drive.bent);
                assert!(left[frames - 99..] == sound[frames - 99 - LATENCY..frames - LATENCY]);
            }
        }
    }
}
