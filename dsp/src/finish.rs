//! The finishing of the whole mix: tone, width, glue, warmth and loudness, and
//! the limiter that closes it.
use crate::master::{self, Delay, Limiter, Smooth};
use crate::math::pole;
use crate::simd::F4;
use std::array::from_fn;
use std::f64::consts::{PI, SQRT_2};

/// Frames in a block, at most.
const QUANTUM: usize = 128;
/// Every control glides with this time constant, in seconds.
const GLIDE: f32 = 0.012;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    /// Broad tone controls, in dB.
    pub low: f32,
    pub mid: f32,
    pub high: f32,
    /// Bus compression and saturation, from 0 to 1.
    pub glue: f32,
    pub warmth: f32,
    /// 0 is mono, 1 leaves the image as it is, 2 doubles the sides. The lows
    /// are always in the centre.
    pub width: f32,
    /// How hard the mix hits the limiter, and the main volume. Both are gains.
    pub loudness: f32,
    pub volume: f32,
    /// Highest true peak, as an amplitude. Zero takes the limiter out and
    /// leaves its delay.
    pub ceiling: f32,
}

/// The state of a filter after a block: below -300 dB it is silence, so that
/// a tail ends in exact zeros. Anything that is no number ends here as well.
pub fn settle(x: f32) -> f32 {
    if x.abs() > 1e-15 {
        x
    } else {
        0.
    }
}

/// Values on their way to a goal. The rest of the way is kept apart from the
/// goal, which is then reached exactly.
struct Glide<const N: usize> {
    goal: [F4; N],
    rest: [F4; N],
    moving: bool,
}
impl<const N: usize> Glide<N> {
    fn new(goal: [F4; N]) -> Self {
        Self {
            goal,
            rest: [F4::splat(0.); N],
            moving: false,
        }
    }
    fn set(&mut self, goal: [F4; N]) {
        self.rest = from_fn(|i| self.rest[i] + self.goal[i] - goal[i]);
        self.goal = goal;
        self.moving = true;
    }
    fn arrive(&mut self) {
        *self = Self::new(self.goal);
    }
    #[inline(always)]
    fn next(&mut self, keep: F4) -> [F4; N] {
        if !self.moving {
            return self.goal;
        }
        self.rest = self.rest.map(|rest| rest * keep);
        from_fn(|i| self.goal[i] + self.rest[i])
    }
    /// After a block: at -140 dB it has arrived.
    fn settle(&mut self) {
        let far = |rest: &F4| {
            let mut lanes = [0.; 4];
            rest.store(&mut lanes);
            lanes.iter().any(|x| x.abs() > 1e-7)
        };
        if self.moving && !self.rest.iter().any(far) {
            self.arrive();
        }
    }
}

/// Coefficients of a state variable filter: three that move its two states and
/// the gains of its direct, band and low outputs. Every way from one set to
/// another is stable.
pub type Design = [f32; 6];
pub fn design(g: f64, k: f64, [direct, band, low]: [f64; 3]) -> Design {
    let a = 2. / (1. + g * (g + k));
    [a - 1., g * a, g * g * a, direct, band, low].map(|x| x as f32)
}

/// Four filters side by side, one per lane.
pub struct Filters {
    design: Glide<6>,
    states: [F4; 2],
}
impl Filters {
    pub fn new(lanes: [Design; 4]) -> Self {
        Self {
            design: Glide::new(Self::pack(lanes)),
            states: [F4::splat(0.); 2],
        }
    }
    fn pack(lanes: [Design; 4]) -> [F4; 6] {
        from_fn(|i| F4::new(lanes.map(|lane| lane[i])))
    }
    #[inline(always)]
    pub fn tick(&mut self, x: F4, keep: F4) -> F4 {
        let [own, cross, drive, direct, band, low] = self.design.next(keep);
        let [s1, s2] = self.states;
        let rise = x - s2;
        let next = [own * s1 + cross * rise, s2 + cross * s1 + drive * rise];
        self.states = next;
        // Each output is the middle between the old state and the new one.
        let half = F4::splat(0.5);
        direct * x + half * (band * (s1 + next[0]) + low * (s2 + next[1]))
    }
    pub fn settle(&mut self) {
        self.design.settle();
        self.states = self.states.map(|state| {
            let mut lanes = [0.; 4];
            state.store(&mut lanes);
            F4::new(lanes.map(settle))
        });
    }
}

/// A low shelf, a wide bell and a shelf for the air.
struct Tone {
    rate: f32,
    gains: [f32; 3],
    bands: [Filters; 3],
}
impl Tone {
    fn new(rate: f32) -> Self {
        Self {
            rate,
            gains: [0.; 3],
            bands: [0, 1, 2].map(|i| Filters::new([Self::band(i, 0., rate); 4])),
        }
    }
    fn band(i: usize, gain: f32, rate: f32) -> Design {
        // An analogue curve: its gain at DC, frequency and quality of its zeros
        // and of its poles, and the frequency in its middle.
        let a = 10_f64.powf(gain as f64 / 40.);
        let shelf = |hz: f64| [(hz / a.sqrt(), 0.7), (hz * a.sqrt(), 0.7)];
        let (start, zeros, poles, middle) = match i {
            0 => (a * a, shelf(100.)[1], shelf(100.)[0], 100.),
            1 => (1., (900., 0.45 / a), (900., 0.45 * a), 900.),
            _ => (1., shelf(9000.)[0], shelf(9000.)[1], 9000.),
        };
        let shape = |(own, q): (f64, f64), hz: f64| {
            let x = hz / own;
            (1. - x * x).powi(2) + (x / q).powi(2)
        };
        let power = |hz| start * start * shape(zeros, hz) / shape(poles, hz);
        // The same curve at any sample rate: poles that ring like the analogue
        // ones, and gains that are exact at DC, in the middle and at the end of
        // the spectrum. The bilinear transform would lose 0.6 dB of the air.
        let rate = rate as f64;
        let (w, damping) = (2. * PI * poles.0 / rate, 0.5 / poles.1);
        let (r, swing) = ((-w * damping).exp(), 1. - damping * damping);
        let swing = if swing > 0. {
            (w * swing.sqrt()).cos()
        } else {
            (w * (-swing).sqrt()).cosh()
        };
        let [below, above] = [-1., 1.].map(|sign| 1. + sign * 2. * r * swing + r * r);
        let g = (below / above).sqrt();
        let k = 2. * (1. - r * r) / (above * g);
        let end = power(0.5 * rate).sqrt();
        let t = (PI * middle / rate).tan() / g;
        let size = (1. - t * t).powi(2) + (k * t).powi(2);
        let band = power(middle) * size - (start - end * t * t).powi(2);
        let band = band.max(0.).sqrt() / t;
        let mut design = design(g, k, [end, band - end * k, start - end]);
        // Not a bit changes when a band is flat.
        if gain == 0. {
            design[3..].copy_from_slice(&[1., 0., 0.]);
        }
        design
    }
    fn set(&mut self, gains: [f32; 3]) {
        for (i, gain) in gains.into_iter().enumerate() {
            if gain != self.gains[i] {
                let lanes = [Self::band(i, gain, self.rate); 4];
                self.bands[i].design.set(Filters::pack(lanes));
            }
        }
        self.gains = gains;
    }
    fn render(&mut self, left: &mut [f32], right: &mut [f32], keep: F4) {
        for (band, gain) in self.bands.iter_mut().zip(self.gains) {
            if gain == 0. && !band.design.moving {
                band.states = [F4::splat(0.); 2];
                continue;
            }
            for (l, r) in left.iter_mut().zip(&mut *right) {
                let y = band.tick(F4::new([*l, *r, 0., 0.]), keep);
                (*l, *r) = (y.first(), y.second());
            }
            band.settle();
        }
    }
}

struct Envelope {
    attack: f32,
    release: f32,
    level: f32,
}
impl Envelope {
    fn new(attack: f32, release: f32, rate: f32) -> Self {
        Self {
            attack: 1. - pole(attack, rate),
            release: 1. - pole(release, rate),
            level: 0.,
        }
    }
    #[inline(always)]
    fn follow(&mut self, x: f32) -> f32 {
        let rising = x > self.level;
        let pace = if rising { self.attack } else { self.release };
        self.level += pace * (x - self.level);
        self.level
    }
}

/// Splits the mix into its middle and its sides, and takes the lows out of the
/// sides. Averages over 3 ms find them without turning a phase: what plays on
/// the left stays there from 200 Hz on, and a mono mix passes as it is.
struct Image {
    /// Middle and side.
    late: Delay<[f32; 2]>,
    lows: Smooth,
}
impl Image {
    /// The averages take values up to 1, and the sides may be louder.
    const ROOM: f32 = 64.;
    fn delay(rate: f32) -> usize {
        (rate * 0.003) as usize
    }
    fn new(rate: f32) -> Self {
        let delay = Self::delay(rate);
        Self {
            late: Delay::new(delay, [0.; 2]),
            lows: Smooth::new(2 * delay + 2),
        }
    }
    #[inline(always)]
    fn split(&mut self, left: f32, right: f32) -> (f32, f32) {
        let (middle, side) = (0.5 * (left + right), 0.5 * (left - right));
        let low = Self::ROOM * self.lows.push(side / Self::ROOM);
        let [middle, side] = self.late.push([middle, side]);
        (middle, side - low)
    }
}

/// The compressor of the bus, and the width, which it hears as it will be.
struct Glue {
    image: Image,
    /// A kick moves the band only with what it has above the cut.
    cut: Filters,
    /// Depth, makeup and width.
    amounts: Glide<3>,
    pace: f32,
    power: f32,
    /// One envelope for the beats and one for the passages. The lower gain
    /// counts: short peaks are over soon, and dense music does not pump.
    beats: Envelope,
    passages: Envelope,
    lowest: f32,
}
impl Glue {
    /// The power in the middle of the knee: -20 dB.
    const KNEE: f32 = 0.01;
    /// The most that it takes off, which is 4 dB, and the share of it that a
    /// mix of -16 LUFS loses on average and gets back.
    const DEPTH: f32 = 0.37;
    const USUAL: f32 = 0.54;

    fn new(rate: f32) -> Self {
        let g = (PI * 160. / rate as f64).tan();
        let cut = design(g, SQRT_2, [1., -SQRT_2, -1.]);
        Self {
            image: Image::new(rate),
            cut: Filters::new([cut; 4]),
            amounts: Glide::new([0., 1., 1.].map(F4::splat)),
            pace: 1. - pole(0.008, rate),
            power: 0.,
            beats: Envelope::new(0.03, 0.12, rate),
            passages: Envelope::new(0.1, 0.6, rate),
            lowest: 1.,
        }
    }
    fn set(&mut self, glue: f32, width: f32) {
        let depth = Self::DEPTH * glue;
        let makeup = 1. / (1. - depth * Self::USUAL);
        self.amounts.set([depth, makeup, width].map(F4::splat));
    }
    fn render(&mut self, left: &mut [f32], right: &mut [f32], keep: F4) {
        self.lowest = 1.;
        for (l, r) in left.iter_mut().zip(right) {
            let [depth, makeup, width] = self.amounts.next(keep).map(F4::first);
            let (middle, side) = self.image.split(*l, *r);
            let side = width * side;
            let heard = self.cut.tick(F4::splat(middle), keep).first();
            self.power += self.pace * (heard * heard + side * side - self.power);
            // A soft knee with a ratio of two in its middle. It flattens out
            // where all is loud, which is for the limiter to handle.
            let short = Self::KNEE / self.power;
            let press = 1. / (1. + short * short);
            let press = self.beats.follow(press).max(self.passages.follow(press));
            let gain = 1. - depth * press;
            self.lowest = self.lowest.min(gain);
            *l = gain * makeup * (middle + side);
            *r = gain * makeup * (middle - side);
        }
        self.amounts.settle();
        self.cut.settle();
        let levels = [&mut self.beats.level, &mut self.passages.level];
        for x in levels.into_iter().chain([&mut self.power]) {
            *x = settle(*x);
        }
    }
}

/// Weights on each side of the filters that double and halve the sample rate,
/// and the delay of both together.
const PAIRS: usize = 6;
const LATE: usize = 2 * PAIRS - 1;
type Line = [f32; LATE + QUANTUM];

/// What a tape would add to the mix: odd harmonics, most of them from the mids.
/// Lows and highs hardly drive it, so that a bass does not make the rest rough
/// and cymbals stay clean.
struct Warmth {
    weights: [F4; PAIRS],
    amount: Glide<1>,
    /// One-pole filters: the lows to leave out, the highs to soften.
    paces: [f32; 2],
    states: [[f32; 2]; 2],
    /// Per channel: the mix, what drives the saturation, and the distortion
    /// in the middle between two frames.
    dry: [Line; 2],
    driven: [Line; 2],
    between: [Line; 2],
}
impl Warmth {
    const LOWS: f64 = 200.;
    const HIGHS: f64 = 4000.;
    const DRIVE: f32 = 2.8;

    fn new(rate: f32) -> Self {
        // A windowed sinc. All its other weights are zero, but the central one.
        let weights: [f64; PAIRS] = from_fn(|i| {
            let x = PI * (i as f64 + 0.5);
            x.sin() / x * (0.54 + 0.46 * (x / PAIRS as f64).cos())
        });
        let sum = 2. * weights.iter().sum::<f64>();
        let pace = |hz: f64| 1. - (-2. * PI * hz / rate as f64).exp();
        Self {
            weights: weights.map(|w| F4::splat((w / sum) as f32)),
            amount: Glide::new([F4::splat(0.)]),
            paces: [Self::LOWS, Self::HIGHS].map(|hz| pace(hz) as f32),
            states: [[0.; 2]; 2],
            dry: [[0.; LATE + QUANTUM]; 2],
            driven: [[0.; LATE + QUANTUM]; 2],
            between: [[0.; LATE + QUANTUM]; 2],
        }
    }
    /// The knob opens slowly, from colour to effect.
    fn set(&mut self, warmth: f32) {
        let amount = warmth * warmth.sqrt() / Self::DRIVE;
        self.amount.set([F4::splat(amount)]);
    }
    /// What bends a hyperbolic tangent away from a straight line.
    #[inline(always)]
    fn bend(x: F4) -> F4 {
        let xx = x * x;
        F4::splat(-8. / 9.) * x * xx * (F4::splat(3.) + xx).recip()
    }
    /// Values half a frame after the `PAIRS` - 1 first ones of the line.
    #[inline(always)]
    fn halfway(&self, line: &[f32]) -> F4 {
        let mut sum = F4::splat(0.);
        for (k, weight) in self.weights.iter().enumerate() {
            let (before, after) = (&line[PAIRS - 1 - k..], &line[PAIRS + k..]);
            sum = sum + *weight * (F4::load(before) + F4::load(after));
        }
        sum
    }
    fn render(&mut self, left: &mut [f32], right: &mut [f32], keep: F4) {
        let count = left.len();
        let mut added = [[0.; QUANTUM]; 2];
        for (i, channel) in [&*left, &*right].into_iter().enumerate() {
            self.dry[i][LATE..LATE + count].copy_from_slice(channel);
            let [low, high] = &mut self.states[i];
            for (y, x) in self.driven[i][LATE..].iter_mut().zip(channel) {
                *low += self.paces[0] * (x - *low);
                *high += self.paces[1] * (Self::DRIVE * (x - *low) - *high);
                *y = *high;
            }
            // The last group can go up to three frames too far, in vain.
            for n in (0..count).step_by(4) {
                let bent = Self::bend(self.halfway(&self.driven[i][n..]));
                bent.store(&mut self.between[i][LATE + n..]);
            }
            for n in (0..count).step_by(4) {
                let bent = Self::bend(F4::load(&self.driven[i][n..]));
                let bent = bent + self.halfway(&self.between[i][n..]);
                (F4::splat(0.5) * bent).store(&mut added[i][n..]);
            }
            self.states[i] = self.states[i].map(settle);
        }
        for n in 0..count {
            let [amount] = self.amount.next(keep).map(F4::first);
            left[n] = self.dry[0][n] + amount * added[0][n];
            right[n] = self.dry[1][n] + amount * added[1][n];
        }
        self.amount.settle();
        for lines in [&mut self.dry, &mut self.driven, &mut self.between] {
            for line in lines {
                line.copy_within(count..count + LATE, 0);
            }
        }
    }
}

pub struct Finish {
    keep: F4,
    settings: Option<Settings>,
    tone: Tone,
    glue: Glue,
    warmth: Warmth,
    gain: Glide<1>,
    limiter: Limiter,
}
impl Finish {
    pub fn new(rate: f32) -> Self {
        Self {
            keep: F4::splat(pole(GLIDE, rate)),
            settings: None,
            tone: Tone::new(rate),
            glue: Glue::new(rate),
            warmth: Warmth::new(rate),
            gain: Glide::new([F4::splat(1.)]),
            limiter: Limiter::new(rate),
        }
    }
    /// Everything glides from the last settings. The first ones hold at once.
    pub fn set(&mut self, settings: &Settings) {
        if self.settings == Some(*settings) {
            return;
        }
        self.tone.set([settings.low, settings.mid, settings.high]);
        self.glue.set(settings.glue, settings.width);
        self.warmth.set(settings.warmth);
        self.gain
            .set([F4::splat(settings.loudness * settings.volume)]);
        self.limiter.set(settings.ceiling);
        if self.settings.replace(*settings).is_none() {
            self.arrive();
        }
    }
    /// Ends all glides, for when nothing sounds yet.
    pub fn arrive(&mut self) {
        for band in &mut self.tone.bands {
            band.design.arrive();
        }
        self.glue.amounts.arrive();
        self.warmth.amount.arrive();
        self.gain.arrive();
    }
    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.tone.render(left, right, self.keep);
        self.glue.render(left, right, self.keep);
        self.warmth.render(left, right, self.keep);
        for (l, r) in left.iter_mut().zip(&mut *right) {
            let [gain] = self.gain.next(self.keep).map(F4::first);
            *l *= gain;
            *r *= gain;
        }
        self.gain.settle();
        self.limiter.render(left, right);
    }
    /// Deepest reductions of the last block in dB, zero or more.
    pub fn glue(&self) -> f32 {
        -20. * self.glue.lowest.log10()
    }
    pub fn limiter(&self) -> f32 {
        self.limiter.reduction()
    }
}
/// Frames between the input and the output.
pub fn latency(rate: f32) -> usize {
    Image::delay(rate) + LATE + master::latency(rate)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::master::tests::{line, tones, true_peak};
    use crate::math::Noise;
    const FLAT: Settings = Settings {
        low: 0.,
        mid: 0.,
        high: 0.,
        glue: 0.,
        warmth: 0.,
        width: 1.,
        loudness: 1.,
        volume: 1.,
        ceiling: 0.,
    };
    const USUAL: Settings = Settings {
        glue: 0.4,
        warmth: 0.25,
        loudness: 1.5,
        volume: 0.8,
        ceiling: 0.891,
        ..FLAT
    };
    impl Finish {
        fn with(settings: Settings, rate: f32) -> Self {
            let mut finish = Self::new(rate);
            finish.set(&settings);
            finish
        }
        // Both channels without the delay, and the reductions of the glue in
        // the second half.
        fn run(&mut self, input: [&[f32]; 2], blocks: &[usize]) -> ([Vec<f32>; 2], Vec<f32>) {
            let late = latency(self.tone.rate);
            let mut out = input.map(|x| [x, &vec![0.; late]].concat());
            let [left, right] = &mut out;
            let (mut at, mut reductions) = (0, vec![]);
            for size in blocks.iter().cycle() {
                let end = left.len().min(at + size);
                self.render(&mut left[at..end], &mut right[at..end]);
                if at > left.len() / 2 {
                    reductions.push(self.glue());
                }
                at = end;
                if at == left.len() {
                    break;
                }
            }
            (out.map(|mut x| x.split_off(late)), reductions)
        }
    }
    fn noise(size: f32, count: usize) -> Vec<f32> {
        let mut noise = Noise(7);
        (0..count).map(|_| size * noise.next()).collect()
    }
    fn db(x: f64) -> f64 {
        20. * x.log10()
    }

    #[test]
    fn flat_settings_only_delay_a_mono_mix() {
        for rate in [32000., 44100., 48000., 96000., 192000.] {
            let input = noise(0.3, 20000);
            let mut finish = Finish::with(FLAT, rate);
            let ([left, right], _) = finish.run([&input, &input], &[QUANTUM]);
            assert_eq!([&left, &right], [&input, &input], "{rate}");
            let parts = [rate * 0.003, 11., rate * 0.006];
            assert_eq!(latency(rate), parts.map(|x| x as usize).iter().sum());
        }
    }

    #[test]
    fn the_tone_controls_have_the_same_curve_at_every_rate() {
        let curves = [
            (
                Settings { low: 6., ..FLAT },
                [(30., 5.94), (100., 3.), (300., 0.09)],
            ),
            (
                Settings { mid: 6., ..FLAT },
                [(100., 0.38), (900., 6.), (9000., 0.29)],
            ),
            (
                Settings { high: 6., ..FLAT },
                [(3000., 0.07), (9000., 3.), (15000., 5.29)],
            ),
        ];
        for rate in [44100., 48000., 96000.] {
            for (up, points) in curves {
                let down = Settings {
                    low: -up.low,
                    mid: -up.mid,
                    high: -up.high,
                    ..FLAT
                };
                for (settings, sign) in [(up, 1.), (down, -1.)] {
                    let input = tones(rate, 2., &points.map(|(hz, _)| (hz, 0.1)));
                    let mut finish = Finish::with(settings, rate);
                    let ([left, _], _) = finish.run([&input, &input], &[QUANTUM]);
                    for (hz, gain) in points {
                        let measured = db(line(&left[rate as usize..], hz, rate) / 0.1);
                        assert!(
                            (measured - sign * gain).abs() < 0.1,
                            "{hz} Hz at {rate}: {measured}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn the_sides_get_wider_but_the_lows_stay_in_the_centre() {
        let rate = 48000.;
        let left = tones(rate, 2., &[(50., 0.1), (1000., 0.1)]);
        let right: Vec<_> = left.iter().map(|x| -x).collect();
        for width in [0., 1., 2.] {
            let mut finish = Finish::with(Settings { width, ..FLAT }, rate);
            let ([out, _], _) = finish.run([&left, &right], &[QUANTUM]);
            let [low, mid] = [50., 1000.].map(|hz| line(&out[48000..], hz, rate) / 0.1);
            assert!((mid - width as f64).abs() < 0.01, "{width}: {mid}");
            assert!(low < 0.08 * width as f64 + 1e-9, "{width}: {low}");
        }
    }

    #[test]
    fn what_plays_on_the_left_stays_there() {
        for rate in [44100., 96000.] {
            let input = tones(rate, 2., &[(300., 0.1), (500., 0.1), (2000., 0.1)]);
            let silence = vec![0.; input.len()];
            let mut finish = Finish::with(FLAT, rate);
            let (out, _) = finish.run([&input, &silence], &[QUANTUM]);
            for hz in [300., 500., 2000.] {
                let [left, right] = out.each_ref().map(|x| line(&x[rate as usize..], hz, rate));
                assert!(
                    db(right / left) < -30.,
                    "{hz} Hz at {rate}: {right} of {left}"
                );
            }
        }
    }

    #[test]
    fn the_glue_presses_gently_and_keeps_the_loudness() {
        let glue = Settings { glue: 1., ..FLAT };
        for (level, least, most) in [(-50., 0., 0.01), (-19., 1.8, 2.8), (-3., 3.8, 4.02)] {
            // Uniform noise is 4.8 dB below its peaks.
            let input = noise(10_f32.powf((level + 4.8) / 20.), 96000);
            let ([left, _], reductions) =
                Finish::with(glue, 48000.).run([&input, &input], &[QUANTUM]);
            for reduction in reductions {
                assert!(
                    reduction >= least && reduction <= most,
                    "{level}: {reduction}"
                );
            }
            if level == -19. {
                let power = |x: &[f32]| x[48000..].iter().map(|x| x * x).sum::<f32>();
                let change = 10. * (power(&left) / power(&input)).log10();
                assert!(change.abs() < 0.4, "{change}");
            }
        }
    }

    #[test]
    fn a_kick_does_not_pump_a_chord() {
        // It falls from 160 to 50 Hz twice a second, 12 dB above the chord.
        let rate = 48000.;
        let mut input = tones(
            rate,
            6.,
            &[(220., 0.08), (277., 0.08), (330., 0.08), (660., 0.04)],
        );
        for (i, x) in input.iter_mut().enumerate() {
            let t = (i % 24000) as f64 / 48000.;
            let turns = 50. * t + 3.3 * (1. - (-t / 0.03).exp());
            *x += (0.7 * (-t / 0.13).exp() * (2. * PI * turns).sin()) as f32;
        }
        for (glue, most) in [(0.4, 0.4), (1., 1.1)] {
            let mut finish = Finish::with(Settings { glue, ..FLAT }, rate);
            let (_, reductions) = finish.run([&input, &input], &[QUANTUM]);
            let [low, high] =
                [f32::min, f32::max].map(|f| reductions.iter().copied().reduce(f).unwrap());
            assert!(high - low < most, "{glue}: from {low} to {high}");
        }
    }

    #[test]
    fn warmth_adds_harmonics_to_the_mids_and_no_aliases() {
        let rate = 48000.;
        let distortion = |warmth, (hz, size), to| {
            let input = tones(rate, 2., &[(hz, size)]);
            let mut finish = Finish::with(Settings { warmth, ..FLAT }, rate);
            let ([left, _], _) = finish.run([&input, &input], &[QUANTUM]);
            db(line(&left[48000..], to, rate) / line(&left[48000..], hz, rate))
        };
        let third = distortion(0.25, (1000., 0.25), 3000.);
        assert!(third > -52. && third < -47., "{third}");
        let third = distortion(1., (1000., 0.25), 3000.);
        assert!(third > -34. && third < -29., "{third}");
        assert!(distortion(1., (1000., 0.25), 2000.) < -120.);
        // The bass stays clean, and what 11 kHz folds back does not sound.
        assert!(distortion(0.25, (50., 0.5), 150.) < -70.);
        assert!(distortion(0.25, (11000., 0.5), 15000.) < -95.);
    }

    #[test]
    fn a_loud_mix_stays_below_the_ceiling() {
        let input = noise(0.5, 96000);
        let input: Vec<_> = input.windows(2).map(|x| x[0] + x[1]).collect();
        let loud = Settings {
            loudness: 4.,
            high: 3.,
            ..USUAL
        };
        let ([left, _], _) = Finish::with(loud, 48000.).run([&input, &input], &[QUANTUM]);
        let peak = true_peak(&left) / loud.ceiling;
        assert!(peak < 1.012 && peak > 0.95, "{peak}");
        let free = Settings {
            ceiling: 0.,
            ..loud
        };
        let ([left, _], _) = Finish::with(free, 48000.).run([&input, &input], &[QUANTUM]);
        assert!(true_peak(&left) > 2.);
    }

    #[test]
    fn the_blocks_of_the_stream_leave_no_trace() {
        let settings = Settings {
            low: 4.,
            mid: -3.,
            high: 5.,
            warmth: 1.,
            glue: 1.,
            ..USUAL
        };
        let (left, right) = (noise(0.5, 48000), tones(48000., 1., &[(80., 0.5)]));
        let run = |blocks: &[usize]| {
            Finish::with(settings, 48000.)
                .run([&left, &right], blocks)
                .0
        };
        let whole = run(&[QUANTUM]);
        for blocks in [&[1][..], &[61, 1, 3, 128]] {
            for (a, b) in run(blocks).iter().zip(&whole) {
                let far = a
                    .iter()
                    .zip(b)
                    .fold(0_f32, |far, (a, b)| far.max((a - b).abs()));
                assert!(far < 1e-6, "{blocks:?}: {far}");
            }
        }
    }

    #[test]
    fn silence_ends_in_exact_zeros() {
        let settings = Settings {
            low: 6.,
            mid: 6.,
            high: 6.,
            ..USUAL
        };
        let mut finish = Finish::with(settings, 48000.);
        let mut input = noise(1., 48000);
        input.resize(48000 * 8, 0.);
        let other: Vec<_> = input.iter().map(|x| -0.5 * x).collect();
        let ([left, right], reductions) = finish.run([&input, &other], &[QUANTUM]);
        assert!(left[60000..]
            .iter()
            .chain(&right[60000..])
            .all(|x| *x == 0.));
        assert!(*reductions.last().unwrap() < 0.001 && finish.limiter() == 0.);
    }

    #[test]
    fn a_broken_frame_does_not_stay() {
        let mut input = noise(0.3, 96000);
        input[1000] = f32::NAN;
        input[2000] = f32::INFINITY;
        let settings = Settings {
            low: 6.,
            high: 6.,
            ..USUAL
        };
        let ([left, _], _) = Finish::with(settings, 48000.).run([&input, &input], &[QUANTUM]);
        assert!(left[48000..].iter().all(|x| x.is_finite()));
        assert!(left[48000..].iter().any(|x| x.abs() > 0.1));
    }

    #[test]
    fn controls_glide_without_clicks() {
        let settings = Settings {
            low: 6.,
            mid: -6.,
            high: 6.,
            glue: 1.,
            warmth: 1.,
            width: 0.,
            ..USUAL
        };
        let input = tones(48000., 1., &[(441., 0.2)]);
        let other: Vec<_> = input.iter().map(|x| -0.5 * x).collect();
        let mut finish = Finish::with(FLAT, 48000.);
        let mut last = [0.; 5];
        for (i, (left, right)) in input.chunks(100).zip(other.chunks(100)).enumerate() {
            if i % 100 == 50 {
                finish.set(if i < 100 { &settings } else { &FLAT });
            }
            let (mut left, mut right) = (left.to_vec(), right.to_vec());
            finish.render(&mut left, &mut right);
            for x in left {
                last = [last[1], last[2], last[3], last[4], x];
                // A step of the height of the wave would leave 1.2 here.
                let [a, b, c, d, e] = last;
                let edge = (a - 4. * b + 6. * c - 4. * d + e).abs();
                assert!(i < 10 || edge < 0.003, "{i}: {edge}");
            }
        }
    }

    #[test]
    fn the_first_settings_hold_at_once() {
        let input = noise(0.5, 10000);
        let mut finish = Finish::with(FLAT, 48000.);
        finish.set(&USUAL);
        finish.arrive();
        let ([late, _], _) = finish.run([&input, &input], &[QUANTUM]);
        let ([first, _], _) = Finish::with(USUAL, 48000.).run([&input, &input], &[QUANTUM]);
        assert_eq!(late, first);
    }
}
