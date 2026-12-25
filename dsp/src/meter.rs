//! Loudness and true peak, as in ITU-R BS.1770 and EBU R 128.
use crate::finish::{design, settle, Filters};
use crate::master::{TruePeak, REACH};
use crate::simd::F4;
use crate::BLOCK;
use std::cell::RefCell;
use std::f64::consts::PI;

/// Frames that are looked at together.
const CHUNK: usize = 128;
/// Energies are added up over steps of 10 ms. The momentary loudness looks at
/// the last 400 ms of them, the short-term one at 3 s, and every 100 ms both go
/// into the statistics of the whole.
const STEP: f32 = 0.01;
const MOMENT: usize = 40;
const PASSAGE: usize = 300;
const PACE: usize = 10;

fn loudness(power: f64) -> f32 {
    (10. * power.log10() - 0.691) as f32
}
fn decibels(size: f32) -> f32 {
    20. * size.log10()
}

/// The K-weighting: a shelf that stands for the head, and a low cut. The cut
/// sits in the lanes beside the shelf and hears it one frame later, which does
/// not matter to an average.
fn weighting(rate: f32) -> Filters {
    let g = |hz: f64| (PI * hz / rate as f64).tan();
    let (shelf, k) = (g(1681.974450955533), 1. / 0.7071752369554196);
    let high = 10_f64.powf(3.999843853973347 / 20.);
    let band = high.powf(0.4996667741545416);
    let shelf = design(shelf, k, [high, k * (band - high), 1. - high]);
    let (cut, k) = (g(38.13547087602444), 1. / 0.5003270373238773);
    let gain = 1. + cut * (cut + k);
    let cut = design(cut, k, [gain, -k * gain, -gain]);
    Filters::new([shelf, shelf, cut, cut])
}

/// How often every loudness occurred, in steps of 0.1 LU from the absolute
/// gate on, and with how much power altogether. It never grows, and forgets
/// only the order.
struct Statistics([(u32, f64); 900]);
impl Statistics {
    const GATE: f32 = -70.;
    fn push(&mut self, power: f64) {
        let place = 10. * (loudness(power) - Self::GATE);
        if place >= 0. {
            let last = self.0.len() - 1;
            let (count, sum) = &mut self.0[last.min(place as usize)];
            *count += 1;
            *sum += power;
        }
    }
    fn mean(places: &[(u32, f64)]) -> f32 {
        let add = |(count, sum): (u32, f64), place: &(u32, f64)| (count + place.0, sum + place.1);
        let (count, sum) = places.iter().fold((0, 0.), add);
        loudness(sum / count.max(1) as f64)
    }
    /// All that is not further than this below the mean, in LU.
    fn gated(&self, depth: f32) -> &[(u32, f64)] {
        let place = 10. * (Self::mean(&self.0) - depth - Self::GATE);
        &self.0[self.0.len().min(place.round() as usize)..]
    }
}

pub struct Loudness {
    filters: Filters,
    /// The output of the shelves, on its way to the low cuts.
    shelved: [f32; 2],
    /// What the current step has so far: powers of left and right as they are,
    /// then K-weighted, and their product.
    powers: F4,
    product: f32,
    filled: usize,
    /// Frames in a step.
    frames: usize,
    /// The last 3 s: K-weighted power, left, right and product.
    steps: Vec<[f32; 4]>,
    next: usize,
    /// Steps since the reset.
    age: usize,
    moments: Statistics,
    passages: Statistics,
    detector: TruePeak,
    /// The end of the last chunk and the current one, per channel.
    lines: [[f32; 2 * REACH + CHUNK]; 2],
    true_peak: f32,
    peak: f32,
}
impl Loudness {
    pub fn new(rate: f32) -> Self {
        Self {
            filters: weighting(rate),
            shelved: [0.; 2],
            powers: F4::splat(0.),
            product: 0.,
            filled: 0,
            frames: (rate * STEP).round() as usize,
            steps: vec![[0.; 4]; PASSAGE],
            next: 0,
            age: 0,
            moments: Statistics([(0, 0.); 900]),
            passages: Statistics([(0, 0.); 900]),
            detector: TruePeak::new(),
            lines: [[0.; 2 * REACH + CHUNK]; 2],
            true_peak: 0.,
            peak: 0.,
        }
    }
    /// Start the integrated loudness, its range and the highest peak again.
    pub fn reset(&mut self) {
        self.age = 0;
        self.moments = Statistics([(0, 0.); 900]);
        self.passages = Statistics([(0, 0.); 900]);
        (self.true_peak, self.peak) = (0., 0.);
    }

    pub fn push(&mut self, left: &[f32], right: &[f32]) {
        for (left, right) in left.chunks(CHUNK).zip(right.chunks(CHUNK)) {
            self.look(0, left);
            self.look(1, right);
            let mut at = 0;
            while at < left.len() {
                let end = left.len().min(at + self.frames - self.filled);
                self.listen(&left[at..end], &right[at..end]);
                self.filled += end - at;
                if self.filled == self.frames {
                    self.step();
                }
                at = end;
            }
            self.filters.settle();
        }
    }
    /// Peaks, `REACH` frames late.
    fn look(&mut self, side: usize, input: &[f32]) {
        let (line, count) = (&mut self.lines[side], input.len());
        line[2 * REACH..][..count].copy_from_slice(input);
        let top = |x: &[f32]| x.iter().fold(0_f32, |top, x| top.max(x.abs()));
        self.peak = self.peak.max(top(input));
        if self.detector.bound(top(&line[..2 * REACH + count])) > self.true_peak {
            let mut peaks = [0.; CHUNK];
            // Up to three readings after the last frame mean nothing.
            self.detector
                .raise(line, &mut peaks[..count.next_multiple_of(4)]);
            self.true_peak = self.true_peak.max(top(&peaks[..count]));
        }
        line.copy_within(count..count + 2 * REACH, 0);
    }
    fn listen(&mut self, left: &[f32], right: &[f32]) {
        let (mut powers, mut product) = (self.powers, self.product);
        let [mut l, mut r] = self.shelved;
        for (left, right) in left.iter().zip(right) {
            let x = F4::new([*left, *right, l, r]);
            let y = self.filters.tick(x, x);
            (l, r) = (y.first(), y.second());
            let heard = F4::new([*left, *right, y.third(), y.fourth()]);
            powers = powers + heard * heard;
            product += left * right;
        }
        self.shelved = [l, r];
        (self.powers, self.product) = (powers, product);
    }
    fn step(&mut self) {
        let mut powers = [0.; 4];
        self.powers.store(&mut powers);
        let [left, right, l, r] = powers;
        self.steps[self.next] = [l + r, left, right, self.product].map(settle);
        self.next = (self.next + 1) % PASSAGE;
        (self.powers, self.product, self.filled) = (F4::splat(0.), 0., 0);
        self.age += 1;
        if self.age % PACE == 0 {
            if self.age >= MOMENT {
                self.moments.push(self.power(MOMENT));
            }
            if self.age >= PASSAGE {
                self.passages.push(self.power(PASSAGE));
            }
        }
    }
    /// One of the sums over the last steps.
    fn sum(&self, steps: usize, which: usize) -> f64 {
        let step = |back| &self.steps[(self.next + PASSAGE - back) % PASSAGE];
        (1..=steps).map(|back| step(back)[which] as f64).sum()
    }
    fn power(&self, steps: usize) -> f64 {
        self.sum(steps, 0) / (steps * self.frames) as f64
    }

    /// LUFS over 400 ms, over 3 s and, gated, since the reset. Silence is
    /// minus infinity.
    pub fn momentary(&self) -> f32 {
        loudness(self.power(MOMENT))
    }
    pub fn short(&self) -> f32 {
        loudness(self.power(PASSAGE))
    }
    pub fn integrated(&self) -> f32 {
        Statistics::mean(self.moments.gated(10.))
    }
    /// Loudness range, in LU: how far the soft passages are from the loud ones.
    pub fn range(&self) -> f32 {
        let places = self.passages.gated(20.);
        let count: u32 = places.iter().map(|(count, _)| count).sum();
        let level = |share: f32| {
            let mut rank = (share * count.saturating_sub(1) as f32).round() as u32;
            let at = places.iter().find(|(count, _)| {
                let found = rank < *count;
                rank = rank.saturating_sub(*count);
                found
            });
            at.map_or(0., |place| Statistics::mean(&[*place]))
        };
        level(0.95) - level(0.1)
    }
    /// The highest since the reset, in dBTP.
    pub fn true_peak(&self) -> f32 {
        decibels(self.true_peak)
    }
    /// The highest sample since the reset, as an amplitude.
    pub fn peak(&self) -> f32 {
        self.peak
    }
    /// Of the last 400 ms, from -1 to 1. A single channel has nothing to
    /// correlate with, silence is in the centre.
    pub fn correlation(&self) -> f32 {
        let [left, right, product] = [1, 2, 3].map(|which| self.sum(MOMENT, which));
        if left + right == 0. {
            1.
        } else {
            (product / (left * right).sqrt().max(1e-20)) as f32
        }
    }
}

/// The meter alone, for whoever has a finished mix. The two channels follow
/// each other in the buffer, `count` frames each.
struct Gauge {
    loudness: Loudness,
    input: [f32; BLOCK * 2],
    values: [f32; 7],
}
thread_local! {
    static GAUGE: RefCell<Option<Gauge>> = const { RefCell::new(None) };
}

#[no_mangle]
pub extern "C" fn meter_open(rate: f32) -> *mut f32 {
    GAUGE.with(|cell| {
        let gauge = Gauge {
            loudness: Loudness::new(rate),
            input: [0.; BLOCK * 2],
            values: [0.; 7],
        };
        cell.borrow_mut().insert(gauge).input.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn meter_push(count: usize) {
    GAUGE.with(|cell| {
        if let Some(Gauge {
            loudness, input, ..
        }) = cell.borrow_mut().as_mut()
        {
            let count = count.min(BLOCK);
            let (left, right) = input[..2 * count].split_at(count);
            loudness.push(left, right)
        }
    })
}
/// Momentary, short-term and integrated loudness, range, true peak in dBTP,
/// correlation, and the highest sample as an amplitude.
#[no_mangle]
pub extern "C" fn meter_read() -> *const f32 {
    GAUGE.with(|cell| {
        let mut slot = cell.borrow_mut();
        let Some(Gauge {
            loudness, values, ..
        }) = slot.as_mut()
        else {
            return std::ptr::null();
        };
        *values = [
            loudness.momentary(),
            loudness.short(),
            loudness.integrated(),
            loudness.range(),
            loudness.true_peak(),
            loudness.correlation(),
            loudness.peak(),
        ];
        values.as_ptr()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::master::tests::tones;
    const SILENCE: f32 = f32::NEG_INFINITY;

    /// Sines of 1 kHz one after the other, each with a level in dBFS and a
    /// length in seconds.
    fn sequence(rate: f32, parts: &[(f32, f32)]) -> Vec<f32> {
        let sizes = parts.iter().flat_map(|(level, seconds)| {
            let size = 10_f32.powf(level / 20.);
            std::iter::repeat_n(size, (rate * seconds).round() as usize)
        });
        let sizes: Vec<_> = sizes.collect();
        let sine = tones(rate, sizes.len() as f32 / rate + 0.001, &[(1000., 1.)]);
        sizes.iter().zip(sine).map(|(size, x)| size * x).collect()
    }
    /// The meter after a mono signal, and the highest momentary and short-term
    /// loudness on the way.
    fn heard(rate: f32, input: &[f32]) -> (Loudness, [f32; 2]) {
        let mut meter = Loudness::new(rate);
        let mut highest = [SILENCE; 2];
        for block in input.chunks((rate * STEP) as usize) {
            meter.push(block, block);
            highest = [
                highest[0].max(meter.momentary()),
                highest[1].max(meter.short()),
            ];
        }
        (meter, highest)
    }
    fn close(value: f32, wanted: f32, tolerance: f32) {
        assert!((value - wanted).abs() <= tolerance, "{value} for {wanted}");
    }

    #[test]
    fn a_sine_reads_its_own_level_at_every_rate() {
        for rate in [32000., 44100., 48000., 96000., 192000.] {
            for level in [-23., -33.] {
                let (meter, _) = heard(rate, &sequence(rate, &[(level, 4.)]));
                for value in [meter.momentary(), meter.short(), meter.integrated()] {
                    close(value, level, 0.03);
                }
                close(meter.true_peak(), level, 0.03);
                close(decibels(meter.peak()), level, 0.03);
                assert_eq!(meter.range(), 0.);
            }
        }
    }

    // Tech 3341, cases 3 to 5.
    #[test]
    fn soft_passages_do_not_count() {
        for parts in [
            &[(-36., 10.), (-23., 60.), (-36., 10.)][..],
            &[
                (-72., 10.),
                (-36., 10.),
                (-23., 60.),
                (-36., 10.),
                (-72., 10.),
            ],
            &[(-26., 20.), (-20., 20.1), (-26., 20.)],
        ] {
            close(
                heard(48000., &sequence(48000., parts)).0.integrated(),
                -23.,
                0.05,
            );
        }
    }

    // Tech 3341, cases 9 to 13.
    #[test]
    fn the_windows_last_three_seconds_and_four_tenths() {
        let rate = 44100.;
        let passages = [(-20., 1.34), (-30., 1.66)].repeat(5);
        close(
            heard(rate, &sequence(rate, &passages)).0.short(),
            -23.,
            0.05,
        );
        let beats = [(-20., 0.18), (-30., 0.22)].repeat(25);
        close(
            heard(rate, &sequence(rate, &beats)).0.momentary(),
            -23.,
            0.05,
        );
        for late in [0., 0.02, 0.15, 0.37] {
            let burst =
                |seconds| sequence(rate, &[(SILENCE, late), (-23., seconds), (SILENCE, 0.5)]);
            close(heard(rate, &burst(0.4)).1[0], -23., 0.05);
            close(heard(rate, &burst(3.)).1[1], -23., 0.05);
        }
    }

    // Tech 3342, cases 1 to 4.
    #[test]
    fn the_range_goes_from_the_soft_passages_to_the_loud_ones() {
        for (levels, range) in [
            (&[-20., -30.][..], 10.),
            (&[-20., -15.], 5.),
            (&[-40., -20.], 20.),
            (&[-50., -35., -20., -35., -50.], 15.),
        ] {
            let parts: Vec<_> = levels.iter().map(|level| (*level, 20.)).collect();
            close(
                heard(32000., &sequence(32000., &parts)).0.range(),
                range,
                0.1,
            );
        }
    }

    // Tech 3341, cases 15 to 19.
    #[test]
    fn peaks_between_the_samples_are_found() {
        for (part, phase, size) in [
            (4., 0., 0.5),
            (4., 45., 0.5),
            (6., 60., 0.5),
            (8., 67.5, 0.5),
            (4., 45., 1.41),
        ] {
            let wave = |i: usize| {
                let fade = (i.min(9999 - i) as f32 / 1000.).min(1.);
                size * fade
                    * (std::f32::consts::TAU * ((i as f32 / part).fract() + phase / 360.)).sin()
            };
            let input: Vec<_> = (0..10000).map(wave).collect();
            close(heard(48000., &input).0.true_peak(), decibels(size), 0.05);
        }
    }

    #[test]
    fn the_correlation_tells_the_centre_from_the_sides() {
        let sine = tones(48000., 1.1, &[(100., 0.5)]);
        let (now, later) = (&sine[..48000], &sine[120..48120]);
        let opposite: Vec<_> = now.iter().map(|x| -x).collect();
        let nothing = vec![0.; 48000];
        for (left, right, wanted) in [
            (now, now, 1.),
            (now, &opposite, -1.),
            (now, later, 0.),
            (now, &nothing, 0.),
            (&nothing, &nothing, 1.),
        ] {
            let mut meter = Loudness::new(48000.);
            meter.push(left, right);
            close(meter.correlation(), wanted, 0.001);
        }
    }

    #[test]
    fn silence_has_no_level_and_a_reset_starts_again() {
        let mut meter = Loudness::new(48000.);
        let levels = |meter: &Loudness| {
            let [m, s, i] = [meter.momentary(), meter.short(), meter.integrated()];
            [m, s, i, meter.true_peak(), decibels(meter.peak())]
        };
        assert_eq!(levels(&meter), [SILENCE; 5]);
        let sine = sequence(48000., &[(-20., 5.), (SILENCE, 4.)]);
        meter.push(&sine, &sine);
        assert_eq!([meter.momentary(), meter.short()], [SILENCE; 2]);
        close(meter.integrated(), -20., 0.3);
        meter.reset();
        meter.push(&sine[5 * 48000..], &sine[5 * 48000..]);
        assert_eq!(levels(&meter), [SILENCE; 5]);
        meter.push(&[f32::NAN; 100], &[0.; 100]);
        meter.push(&sine, &sine);
        close(meter.integrated(), -20., 0.3);
    }

    #[test]
    fn the_same_values_come_through_the_exports_in_blocks_of_any_size() {
        let left = sequence(48000., &[(-20., 3.), (-30., 3.)]);
        let right = tones(48000., 6., &[(321., 0.2)]);
        let mut meter = Loudness::new(48000.);
        meter.push(&left, &right);
        let buffer = meter_open(48000.);
        let (mut at, mut sizes) = (0, [1, 480, 77, 512].iter().cycle());
        while at < left.len() {
            let end = left.len().min(at + sizes.next().unwrap());
            let both = [&left[at..end], &right[at..end]].concat();
            unsafe { buffer.copy_from_nonoverlapping(both.as_ptr(), both.len()) };
            meter_push(end - at);
            at = end;
        }
        let values = unsafe { *(meter_read() as *const [f32; 7]) };
        let wanted = [
            meter.momentary(),
            meter.short(),
            meter.integrated(),
            meter.range(),
            meter.true_peak(),
            meter.correlation(),
            meter.peak(),
        ];
        assert_eq!(values, wanted);
        assert!(meter.range() > 0.5 && meter.correlation().abs() < 0.1);
    }
}
