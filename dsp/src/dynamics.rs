//! Compression that follows the body of a sound and not the shape of its
//! waves, without look-ahead.
use crate::math::pole;
use crate::simd::F4;
use std::array::from_fn;
use std::f32::consts::PI;

/// Numbers that move in a straight line to where they are sent, in the same
/// time whatever the distance.
#[derive(Clone, Copy)]
pub struct Glide<const N: usize> {
    now: [f32; N],
    slope: [f32; N],
    target: [f32; N],
    frames: usize,
    left: usize,
}
impl<const N: usize> Glide<N> {
    pub fn new(rate: f32) -> Self {
        Self {
            now: [0.; N],
            slope: [0.; N],
            target: [f32::NAN; N],
            frames: (0.024 * rate) as usize,
            left: 0,
        }
    }
    /// The first target is reached at once, because nothing has sounded yet.
    pub fn aim(&mut self, target: [f32; N]) {
        if target == self.target {
            return;
        }
        if self.target[0].is_nan() {
            self.now = target;
        } else {
            let share = 1. / self.frames as f32;
            self.slope = from_fn(|i| (target[i] - self.now[i]) * share);
            self.left = self.frames;
        }
        self.target = target;
    }
    pub fn settled(&self) -> bool {
        self.left == 0
    }
    /// The next frames on a straight line, at most `count`: how many they are,
    /// the values at the first one and their change from one to the next.
    #[inline(always)]
    pub fn span(&mut self, count: usize) -> (usize, [f32; N], [f32; N]) {
        if self.left == 0 {
            return (count, self.now, [0.; N]);
        }
        let count = count.min(self.left);
        let first = from_fn(|i| self.now[i] + self.slope[i]);
        self.left -= count;
        self.now = if self.left == 0 {
            self.target
        } else {
            from_fn(|i| self.now[i] + count as f32 * self.slope[i])
        };
        (count, first, self.slope)
    }
}

// The work goes on in short passes over a few frames, most of them on four
// frames at a time.
const SPAN: usize = 32;

// Levels are in octaves of power: their logarithm is the cheapest one.
const OCTAVE: f32 = 3.010_3;
#[inline(always)]
fn log2(x: f32) -> f32 {
    let bits = x.to_bits() as i32;
    let whole = (bits - 0x3f3504f3) >> 23;
    let x = f32::from_bits((bits - (whole << 23)) as u32) - 1.;
    whole as f32 + x * (1.4417614 + x * (-0.72490287 + x * (0.51749574 - 0.32962636 * x)))
}
// Exactly one for zero.
#[inline(always)]
fn exp2(x: f32) -> f32 {
    // Added to a small number, it leaves the nearest integer in the last bits.
    let whole = x + 12_582_912.;
    let part = x - (whole - 12_582_912.);
    let power = f32::from_bits((whole.to_bits() << 23).wrapping_add(0x3f800000));
    power * (1. + part * (0.69328287 + part * (0.2422092 + part * 0.055007674)))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    /// In dB. A ratio of 1 turns the compressor off.
    pub threshold: f32,
    pub ratio: f32,
    pub knee: f32,
    /// In seconds.
    pub attack: f32,
    pub release: f32,
    /// In dB.
    pub makeup: f32,
}

// Two chains of two all-pass filters, with these corners in Hz. What leaves
// them is a quarter of a cycle apart, so the sum of the squares is the level
// of a tone and not its wave: a low note comes out as clean as it went in.
// Above 300 Hz they part, but there the smoothing is enough.
const CORNERS: [[f32; 2]; 2] = [[16.2, 73.1], [319.2, 3647.3]];

// What the compressor remembers of the sound.
#[derive(Clone, Copy)]
struct Past {
    // The last input and output of each pair of filters, left and right.
    turned: [[F4; 2]; 2],
    power: F4,
    // By how much the level exceeds the threshold, once smoothed.
    depth: f32,
    falling: f32,
    average: f32,
}
impl Past {
    fn new() -> Self {
        Self {
            turned: [[F4::splat(0.); 2]; 2],
            power: F4::splat(0.),
            depth: 0.,
            falling: 0.,
            average: 0.,
        }
    }
}

pub struct Compressor {
    rate: f32,
    // Threshold, knee, what the gain loses for each octave above, makeup.
    goal: [f32; 4],
    curve: Glide<4>,
    turns: [F4; 2],
    // Shares of the past that are left after a frame.
    smooth: f32,
    attack: f32,
    release: [f32; 2],
    charge: f32,
    discharge: f32,
    past: Past,
}
impl Compressor {
    pub fn new(rate: f32) -> Self {
        let turn = |hz: f32| {
            let t = (PI * hz / rate).tan();
            (t - 1.) / (t + 1.)
        };
        Self {
            rate,
            goal: [0., 1., 0., 0.],
            curve: Glide::new(rate),
            turns: CORNERS.map(|[a, b]| F4::new([turn(a), turn(a), turn(b), turn(b)])),
            smooth: 0.,
            attack: 0.,
            release: [0.; 2],
            charge: pole(0.4, rate),
            discharge: pole(1., rate),
            past: Past::new(),
        }
    }
    pub fn set(&mut self, settings: &Settings) {
        // A gain has half the octaves of a power.
        let (slope, makeup) = if settings.ratio > 1. {
            (0.5 - 0.5 / settings.ratio, 0.5 * settings.makeup)
        } else {
            (0., 0.)
        };
        let knee = settings.knee.max(0.01);
        self.goal = [
            settings.threshold / OCTAVE,
            knee / OCTAVE,
            slope,
            makeup / OCTAVE,
        ];
        self.smooth = pole(0.25 * settings.attack, self.rate);
        self.attack = pole(settings.attack, self.rate);
        self.release = [0.2, 0.8].map(|share| pole(share * settings.release, self.rate));
    }
    /// Returns the deepest reduction of the block, in dB, zero or more.
    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) -> f32 {
        self.curve.aim(self.goal);
        if self.goal[2..] == [0.; 2] && self.curve.settled() {
            self.past = Past::new();
            return 0.;
        }
        let mut deepest = 0_f32;
        let mut at = 0;
        while at < left.len() {
            let (count, now, change) = self.curve.span(SPAN.min(left.len() - at));
            let (l, r) = (&mut left[at..][..count], &mut right[at..][..count]);
            at += count;
            deepest = deepest.max(self.span(&now, &change, l, r));
        }
        let past = &mut self.past;
        if past.depth.max(past.average) < 1e-6 {
            (past.depth, past.falling, past.average) = (0., 0., 0.);
        }
        2. * OCTAVE * deepest
    }
    #[inline(always)]
    fn span(
        &mut self,
        now: &[f32; 4],
        change: &[f32; 4],
        left: &mut [f32],
        right: &mut [f32],
    ) -> f32 {
        let at = |k: usize, n: usize| now[k] + n as f32 * change[k];
        let mut past = self.past;
        let mut level = [0.; SPAN];
        let (keep, new) = (F4::splat(self.smooth), F4::splat(1. - self.smooth));
        // Never let the filters fade to numbers that slow a processor down.
        let awake = F4::splat(1e-10);
        let fours = left.chunks(4).zip(right.chunks(4));
        for ((l, r), out) in fours.zip(level.chunks_exact_mut(4)) {
            let mut powers = [F4::splat(0.); 4];
            for ((l, r), out) in l.iter().zip(r).zip(&mut powers) {
                let mut x = awake + F4::new([*l, *r, *l, *r]);
                for (turn, [before, after]) in self.turns.iter().zip(&mut past.turned) {
                    let y = (*turn * x + *before) - *turn * *after;
                    (*before, *after) = (x, y);
                    x = y;
                }
                past.power = keep * past.power + (new * x) * x;
                *out = past.power;
            }
            let [a, b, c, d] = F4::transpose(powers);
            (a + c).max(b + d).store(out);
        }
        for (n, x) in level.iter_mut().enumerate() {
            let (threshold, knee) = (at(0, n), at(1, n));
            // From where the knee begins.
            let above = log2(*x + 1e-12) - threshold + 0.5 * knee;
            let above = if above > 0. { above } else { 0. };
            let bent = if above < knee { above } else { knee };
            *x = 0.5 * bent * bent / knee + (above - bent);
        }
        let mut depth = [0.; SPAN];
        for (x, out) in level.iter().zip(&mut depth).take(left.len()) {
            // A release has two stages. Half of the reduction ends at once, the
            // other half stays for as long as it has been needed.
            let held = 0.5 * past.average;
            let aim = if *x > held { *x } else { held };
            if aim > past.depth {
                past.depth = self.attack * past.depth + (1. - self.attack) * aim;
                past.falling = past.depth;
            } else {
                // It starts gently, or it would follow the waves of the lows.
                let [first, second] = self.release;
                past.falling = first * past.falling + (1. - first) * aim;
                past.depth = second * past.depth + (1. - second) * past.falling;
            }
            past.average = if past.depth > past.average {
                self.charge * past.average + (1. - self.charge) * past.depth
            } else {
                self.discharge * past.average
            };
            *out = past.depth;
        }
        self.past = past;
        for (n, (l, r)) in left.iter_mut().zip(right).enumerate() {
            let gain = exp2(at(3, n) - at(2, n) * depth[n]);
            *l *= gain;
            *r *= gain;
        }
        let top = depth
            .chunks_exact(4)
            .fold(F4::splat(0.), |top, x| top.max(F4::load(x)));
        let mut lanes = [0.; 4];
        top.store(&mut lanes);
        now[2] * lanes.into_iter().fold(0., f32::max)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::{sine, Filter, Noise};

    const USUAL: Settings = Settings {
        threshold: -20.,
        ratio: 3.,
        knee: 6.,
        attack: 0.01,
        release: 0.1,
        makeup: 0.,
    };
    fn compressor(rate: f32, settings: Settings) -> Compressor {
        let mut compressor = Compressor::new(rate);
        compressor.set(&settings);
        compressor
    }
    // Plays a sound in blocks of these sizes and returns the deepest reduction.
    fn play(on: &mut Compressor, sizes: &[usize], left: &mut [f32], right: &mut [f32]) -> f32 {
        let (mut at, mut deepest, mut sizes) = (0, 0_f32, sizes.iter().cycle());
        while at < left.len() {
            let end = (at + sizes.next().unwrap()).min(left.len());
            deepest = deepest.max(on.render(&mut left[at..end], &mut right[at..end]));
            at = end;
        }
        deepest
    }
    fn tone(hz: f64, rate: f32, frames: usize) -> Vec<f32> {
        let phase = |n: usize| (hz * n as f64 / rate as f64).fract() as f32;
        (0..frames).map(|n| sine(phase(n))).collect()
    }
    // The reduction at each frame of a tone that lasts for some seconds at one
    // level in dB, then at another.
    fn depths(rate: f32, settings: Settings, hz: f64, levels: &[(f32, f32)]) -> Vec<f32> {
        let mut compressor = compressor(rate, settings);
        let level = |&(seconds, db): &(f32, f32)| {
            let level = 10_f32.powf(db / 20.);
            std::iter::repeat_n(level, (seconds * rate) as usize)
        };
        let levels: Vec<f32> = levels.iter().flat_map(level).collect();
        let tone = tone(hz, rate, levels.len()).into_iter().zip(levels);
        tone.map(|(x, level)| compressor.render(&mut [level * x], &mut [level * x]))
            .collect()
    }
    fn noise(frames: usize) -> Vec<f32> {
        let mut noise = Noise(77);
        (0..frames).map(|_| 0.5 * noise.next()).collect()
    }

    #[test]
    fn a_steady_tone_follows_the_curve() {
        for (threshold, ratio, knee) in [(-20., 3., 6.), (-30., 1.5, 0.), (-12., 20., 12.)] {
            let settings = Settings {
                threshold,
                ratio,
                knee,
                ..USUAL
            };
            for (hz, level) in [(60., -40.), (60., -14.), (997., -21.), (997., -3.)] {
                let over: f32 = level - threshold;
                let over = if 2. * over.abs() < knee {
                    (over + 0.5 * knee).powi(2) / (2. * knee)
                } else {
                    over.max(0.)
                };
                let depth = depths(48000., settings, hz, &[(0.3, level)]).pop().unwrap();
                let ideal = over * (1. - 1. / ratio);
                assert!((depth - ideal).abs() < 0.1, "{depth} dB for {ideal}");
            }
        }
    }
    #[test]
    fn a_low_note_comes_out_clean() {
        for rate in [32000., 48000., 192000.] {
            for hz in [41., 60., 110.] {
                let mut left = tone(hz, rate, 2 * rate as usize);
                left.iter_mut().for_each(|x| *x *= 0.5);
                let mut right = left.clone();
                let settings = Settings {
                    threshold: -15.,
                    ..USUAL
                };
                let depth = play(
                    &mut compressor(rate, settings),
                    &[128],
                    &mut left,
                    &mut right,
                );
                assert!((depth - 6.).abs() < 0.1, "{depth}");
                let harmonic = |k: usize| {
                    let turn = std::f64::consts::TAU * k as f64 * hz / rate as f64;
                    let end = left[rate as usize..].iter().enumerate();
                    let (sin, cos) = end.fold((0., 0.), |(sin, cos), (n, x)| {
                        let (s, c) = (turn * n as f64).sin_cos();
                        (sin + s * *x as f64, cos + c * *x as f64)
                    });
                    sin * sin + cos * cos
                };
                let distortion = ((2..9).map(harmonic).sum::<f64>() / harmonic(1)).sqrt();
                assert!(distortion < 0.0002, "{distortion} at {hz} Hz");
            }
        }
    }
    #[test]
    fn the_waves_of_a_rich_bass_do_not_move_the_gain() {
        let rate = 48000.;
        let mut left = vec![0.; 96000];
        for k in 1..12 {
            for (sum, x) in left.iter_mut().zip(tone(55. * k as f64, rate, 96000)) {
                *sum += 0.35 * x / k as f32;
            }
        }
        let mut compressor = compressor(rate, USUAL);
        let depth = left.iter().map(|x| compressor.render(&mut [*x], &mut [*x]));
        let depth: Vec<f32> = depth.skip(48000).collect();
        let deepest = depth.iter().fold(0_f32, |a, x| a.max(*x));
        let least = depth.iter().fold(99_f32, |a, x| a.min(*x));
        assert!(least > 5. && deepest - least < 0.15, "{least} {deepest}");
    }
    #[test]
    fn the_attack_takes_its_time() {
        for rate in [32000., 48000., 192000.] {
            for attack in [0.003, 0.01, 0.03] {
                let settings = Settings { attack, ..USUAL };
                let depth = depths(rate, settings, 997., &[(0.1, -60.), (0.5, -6.)]);
                let end = 0.632 * depth[depth.len() - 1];
                let start = (0.1 * rate) as usize;
                let time = depth[start..].iter().position(|x| *x > end).unwrap() as f32 / rate;
                assert!((time / attack - 1.).abs() < 0.2, "{time} s for {attack}");
            }
        }
    }
    #[test]
    fn a_hit_is_forgotten_sooner_than_a_phrase() {
        // What is left of the reduction some seconds after a sound has ended.
        let left = |seconds: f32, later: f32| {
            let depth = depths(48000., USUAL, 220., &[(seconds, -6.), (9., -90.)]);
            let end = (seconds * 48000.) as usize;
            depth[end + (later * 48000.) as usize] / depth[end]
        };
        let hit = left(0.03, 0.12);
        assert!((0.3..0.45).contains(&hit), "{hit}");
        assert!(left(0.03, 0.5) < 0.1);
        // Between two notes of a phrase the gain hardly moves, so it does not pump.
        let phrase = left(3., 0.12);
        assert!((0.55..0.7).contains(&phrase), "{phrase}");
        assert!((0.25..0.4).contains(&left(3., 0.5)));
        assert!(left(3., 8.9) < 1e-4);
    }
    #[test]
    fn both_channels_move_together() {
        let (loud, quiet) = (noise(24000), tone(440., 48000., 24000));
        let (mut left, mut right) = (loud.clone(), quiet.clone());
        right.iter_mut().for_each(|x| *x *= 0.01);
        let input = right.clone();
        let deepest = play(
            &mut compressor(48000., USUAL),
            &[128],
            &mut left,
            &mut right,
        );
        assert!(deepest > 5., "{deepest}");
        for n in (0..24000).filter(|n| loud[*n].abs() > 0.01 && input[*n].abs() > 0.001) {
            let gains = (left[n] / loud[n], right[n] / input[n]);
            assert!((gains.0 / gains.1 - 1.).abs() < 1e-6, "{gains:?}");
        }
        // The other way round it is the same.
        let mut compressor = compressor(48000., USUAL);
        let (mut a, mut b) = (input, loud);
        play(&mut compressor, &[128], &mut a, &mut b);
        assert!(a == right && b == left);
    }
    #[test]
    fn a_ratio_of_one_and_a_quiet_sound_are_untouched() {
        let sound = noise(24000);
        let off = Settings {
            ratio: 1.,
            makeup: 5.,
            ..USUAL
        };
        let high = Settings {
            threshold: 6.,
            ..USUAL
        };
        for settings in [off, high] {
            let mut compressor = compressor(48000., settings);
            for _ in 0..2 {
                let (mut left, mut right) = (sound.clone(), sound.clone());
                assert_eq!(play(&mut compressor, &[128], &mut left, &mut right), 0.);
                assert!(left == sound && right == sound);
                // The same after it has worked for a while.
                compressor.set(&USUAL);
                assert!(play(&mut compressor, &[128], &mut left, &mut right) > 3.);
                compressor.set(&settings);
                play(
                    &mut compressor,
                    &[128],
                    &mut vec![0.; 960000],
                    &mut vec![0.; 960000],
                );
            }
        }
    }
    #[test]
    fn turned_on_again_it_starts_from_rest() {
        let mut compressor = compressor(48000., USUAL);
        let mut sound = noise(24000);
        play(&mut compressor, &[128], &mut sound, &mut vec![0.; 24000]);
        compressor.set(&Settings { ratio: 1., ..USUAL });
        play(&mut compressor, &[128], &mut [0.; 2400], &mut [0.; 2400]);
        compressor.set(&USUAL);
        let mut quiet = [0.001; 2400];
        assert_eq!(
            play(&mut compressor, &[128], &mut quiet, &mut [0.; 2400]),
            0.
        );
    }
    #[test]
    fn makeup_raises_everything() {
        let settings = Settings {
            threshold: 6.,
            makeup: 5.,
            ..USUAL
        };
        let sound = noise(4800);
        let (mut left, mut right) = (sound.clone(), sound.clone());
        play(
            &mut compressor(48000., settings),
            &[128],
            &mut left,
            &mut right,
        );
        for (y, x) in left.iter().chain(&right).zip(sound.iter().cycle()) {
            assert!((y - 1.778 * x).abs() < 0.001 * x.abs());
        }
    }
    #[test]
    fn blocks_of_any_size_give_the_same_sound() {
        let sound = noise(48000);
        let render = |sizes: &[usize]| {
            let mut compressor = compressor(48000., USUAL);
            let (mut left, mut right) = (sound.clone(), sound.clone());
            for (k, (l, r)) in left
                .chunks_mut(12000)
                .zip(right.chunks_mut(12000))
                .enumerate()
            {
                let ratio = 1. + 2. * (k % 3) as f32;
                compressor.set(&Settings { ratio, ..USUAL });
                play(&mut compressor, sizes, l, r);
            }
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
    fn every_rate_gives_the_same_gain() {
        let levels = [
            (0.1, -8.),
            (0.15, -50.),
            (0.4, -14.),
            (0.1, -3.),
            (0.3, -40.),
        ];
        let reference = depths(48000., USUAL, 220., &levels);
        for rate in [32000., 44100., 96000., 192000.] {
            let depth = depths(rate, USUAL, 220., &levels);
            for (n, a) in reference.iter().enumerate().step_by(480) {
                let b = depth[(n as f32 * rate / 48000.) as usize];
                assert!((a - b).abs() < 0.1, "{a} {b} at {rate} Hz, frame {n}");
            }
        }
    }
    #[test]
    fn changes_never_click() {
        let mut left = tone(150., 48000., 24000);
        let mut compressor = compressor(48000., Settings { ratio: 1., ..USUAL });
        for (k, block) in left.chunks_mut(96).enumerate() {
            let part = k / 25;
            compressor.set(&Settings {
                threshold: [-20., -40., -10., -50.][part % 4],
                ratio: [1., 8., 2.][part % 3],
                makeup: [0., 12., 3., 9., 0.][part % 5],
                ..USUAL
            });
            compressor.render(block, &mut [0.; 96]);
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
    fn nothing_fades_to_numbers_that_slow_a_processor_down() {
        for rate in [32000., 192000.] {
            let mut compressor = compressor(rate, USUAL);
            let mut sound = noise(rate as usize);
            play(
                &mut compressor,
                &[128],
                &mut sound,
                &mut vec![0.; rate as usize],
            );
            for _ in 0..(30. * rate / 128.) as usize {
                let (mut left, mut right) = ([0.; 128], [0.; 128]);
                compressor.render(&mut left, &mut right);
                assert!(left == [0.; 128] && right == [0.; 128]);
                let past = &compressor.past;
                let mut state = vec![past.depth, past.falling, past.average];
                for x in past.turned.iter().flatten().chain([&past.power]) {
                    state.extend([x.first(), x.second(), x.third(), x.fourth()]);
                }
                assert!(
                    state.iter().all(|x| *x == 0. || x.abs() > 1e-30),
                    "{state:?}"
                );
            }
            assert_eq!(compressor.past.depth, 0.);
        }
    }
}
