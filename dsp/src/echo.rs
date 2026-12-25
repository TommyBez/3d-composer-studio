//! The delay that follows the tempo.
use crate::clock::Clock;
use crate::math::{pole, sines};
use crate::simd::F4;
use crate::space::{below, smooth, Band, Ring, Sides, Swing, FAINT, SPAN};
use std::array::from_fn;
use std::f32::consts::{FRAC_PI_2, PI, TAU};

// Seconds of two beats, and of one that an answer can wait, at 55 bpm.
const LONGEST: [f32; 2] = [2.2, 1.1];
// Where the repeats and their answers sound, and how loud.
const PLACES: [(f32, f32); 2] = [(0.38, 1.), (-0.64, 0.57)];
// The band of the first repeat, with the resonances of its two cuts.
const BAND: ([f32; 2], [f32; 2]) = ([250., 3800.], [0.794, 1.122]);
// What each passage takes away at the two ends of that band.
const LOSS: [f32; 2] = [140., 5500.];
// The tape runs up to so many seconds early and late, slowly and quickly. Both
// bend the pitch by a cent.
const TAPE: f32 = 0.00024;
const RATES: [f32; 2] = [0.6, 5.7];
// No repeat of a repeat is louder than this.
const CEILING: f32 = 0.7;

pub struct Echo {
    rate: f32,
    band: Band,
    ring: Ring,
    lines: [usize; 2],
    swing: Swing,
    gains: [[[f32; 2]; 2]; 2],
    // Frames of a repeat and of its answer: now, before and as wanted.
    times: [usize; 2],
    old: [usize; 2],
    wish: [usize; 2],
    // Frames it takes to change them, and those still to go.
    fade: usize,
    left: usize,
    // The share of a repeat that goes into the next, as wanted and now.
    repeats: f32,
    share: f32,
    glide: f32,
    loss: F4,
    low: F4,
    last: F4,
    // Frames since something worth hearing went into the memory.
    faint: usize,
    awake: bool,
}
impl Echo {
    /// Reserves the memory of the longest delay, of two beats at 55 bpm.
    pub fn new(rate: f32) -> Self {
        let mut ring = Ring::new(2. * TAPE * rate);
        let lines = [0; 2].map(|_| ring.room(((LONGEST[0] + LONGEST[1]) * rate) as usize));
        ring.reserve();
        let [low, high] = LOSS.map(|hz| {
            let g = (PI * hz / rate).tan();
            g / (1. + g)
        });
        let mut echo = Self {
            rate,
            band: Band::new(BAND.0, BAND.1, rate),
            ring,
            lines,
            swing: Swing::new(rate),
            gains: PLACES.map(|(side, gain)| lean(side).map(|x| x.map(|x| x * gain))),
            times: [0; 2],
            old: [0; 2],
            wish: [0; 2],
            fade: (0.04 * rate) as usize,
            left: 0,
            repeats: 0.,
            share: 0.,
            glide: 1. - pole(0.012, rate),
            loss: F4::new([high, high, low, low]),
            low: F4::splat(0.),
            last: F4::splat(0.),
            faint: 0,
            awake: false,
        };
        echo.set(0.4, 0.25, 0.34);
        echo
    }
    /// Seconds between two repeats, seconds from each of them to its answer
    /// on the other side and how much of a repeat goes into the next, from 0
    /// to 1.
    pub fn set(&mut self, seconds: f32, answer: f32, repeats: f32) {
        let frames = |x: f32| (x * self.rate).round() as usize;
        let repeat = frames(seconds.max(0.02).min(LONGEST[0]));
        self.wish = [repeat, repeat + frames(answer.max(0.).min(LONGEST[1]))];
        self.repeats = repeats.max(0.).min(1.);
    }
    /// Writes the repeats alone.
    pub fn render(&mut self, clock: &Clock, input: [&[f32]; 2], output: [&mut [f32]; 2]) {
        let [left, right] = output;
        let mut at = 0;
        while at < left.len() {
            if self.left == 0 && self.wish != self.times {
                self.old = self.times;
                self.times = self.wish;
                self.left = if self.awake { self.fade } else { 0 };
            }
            // Short enough for a cubic to follow the quick turns of the tape.
            let mut count = (left.len() - at).min(SPAN / 2);
            if self.left > 0 {
                count = count.min(self.left);
            }
            let clock = Clock {
                position: clock.position + at as f64,
                ..*clock
            };
            let mut sides = input.map(|x| {
                let mut side = [0.; SPAN];
                side[..count].copy_from_slice(&x[at..at + count]);
                side
            });
            self.span(&clock, &mut sides, count);
            left[at..at + count].copy_from_slice(&sides[0][..count]);
            right[at..at + count].copy_from_slice(&sides[1][..count]);
            at += count;
        }
    }
    /// Nothing is left above -120 dB.
    pub fn silent(&self) -> bool {
        !self.awake
    }

    // Replaces what each side sends with what comes back.
    fn span(&mut self, clock: &Clock, sides: &mut Sides, count: usize) {
        let open = self.band.render(sides, count);
        if !self.awake {
            self.share = self.repeats;
            if !open {
                return;
            }
        }
        let curve = self.tape(clock, count);
        let repeat = self.heard(0, curve, count);
        let answer = self.heard(1, curve, count);
        self.left = self.left.saturating_sub(count);

        // The next repeats, without a little of both ends of the band.
        let mut next = [[0.; SPAN]; 2];
        for i in 0..count {
            self.share += self.glide * (self.repeats - self.share);
            let (l, r) = (self.share * repeat[0][i], self.share * repeat[1][i]);
            let x = F4::new([l, r, self.last.first(), self.last.second()]);
            let step = self.loss * (x - self.low);
            self.last = self.low + step;
            self.low = self.last + step;
            let rest = x - self.last;
            (next[0][i], next[1][i]) = (rest.third(), rest.fourth());
        }
        if (self.share - self.repeats).abs() < 1e-6 {
            self.share = self.repeats;
        }
        (self.low, self.last) = (settle(self.low), settle(self.last));
        for (side, next) in next.iter_mut().enumerate() {
            for t in (0..count).step_by(4) {
                let x = F4::load(&sides[side][t..]) + soften(F4::load(&next[t..]));
                settle(x).store(&mut next[t..]);
            }
            self.ring.write(self.lines[side], &next[..count]);
        }
        self.ring.turn(count);

        let [first, second] = self.gains;
        for (side, out) in sides.iter_mut().enumerate() {
            let gains = [
                first[side][0],
                first[side][1],
                second[side][0],
                second[side][1],
            ];
            for i in 0..count {
                out[i] = gains[0] * repeat[0][i]
                    + gains[1] * repeat[1][i]
                    + gains[2] * answer[0][i]
                    + gains[3] * answer[1][i];
            }
        }

        self.awake = true;
        self.faint = if open || !below(&next, FAINT, count) {
            0
        } else {
            self.faint + count
        };
        if self.faint > self.times[1] + SPAN && self.left == 0 {
            self.band.clear();
            self.ring.clear();
            (self.low, self.last) = (F4::splat(0.), F4::splat(0.));
            (self.awake, self.faint) = (false, 0);
        }
    }

    // How late the tape is over the next frames.
    fn tape(&mut self, clock: &Clock, count: usize) -> [f32; 4] {
        let [slow, quick] = RATES.map(|hz| clock.cycle(hz));
        let depth = F4::splat(TAPE * self.rate);
        let phase = F4::new([slow.0 as f32, quick.0 as f32, 0., 0.]);
        let turn = F4::splat(TAU) * F4::new([slow.1 as f32, quick.1 as f32, 0., 0.]);
        let value = depth * sines(phase);
        let slope = depth * sines(phase + F4::splat(0.25));
        let [a, b, ..] = self.swing.next(value, slope, turn, !self.awake, count);
        from_fn(|i| a[i] + b[i])
    }

    // One of the two playing heads. A new time takes over from the old one
    // in place, because a head that moved would bend the pitch.
    fn heard(&self, head: usize, curve: [f32; 4], count: usize) -> Sides {
        let read = |time: usize| {
            self.lines.map(|line| {
                let mut x = [0.; SPAN];
                // The filters on the way take a frame.
                self.ring.follow(line + time - 1, curve, &mut x, count);
                x
            })
        };
        let mut new = read(self.times[head]);
        if self.left > 0 {
            for (new, old) in new.iter_mut().zip(read(self.old[head])) {
                for i in 0..count {
                    let share = smooth((self.left - i) as f32 / self.fade as f32);
                    new[i] += share * (old[i] - new[i]);
                }
            }
        }
        new
    }
}

// How much of each side goes to each side when a stereo sound leans away from
// the middle: the law of the pans.
fn lean(side: f32) -> [[f32; 2]; 2] {
    let (sin, cos) = (FRAC_PI_2 * (side - side.floor())).sin_cos();
    if side > 0. {
        [[cos, 0.], [sin, 1.]]
    } else {
        [[1., cos], [0., sin]]
    }
}

// Tape: what is faint goes through untouched, what is loud is held back.
#[inline(always)]
fn soften(x: F4) -> F4 {
    let most = F4::splat(3.);
    let x = (x * F4::splat(1. / CEILING))
        .min(most)
        .max(F4::splat(0.) - most);
    let (xx, a) = (x * x, F4::splat(27.));
    F4::splat(CEILING) * x * (a + xx) * (a + F4::splat(9.) * xx).recip()
}

// The edges of the repeats shrink each time. Before they become so small that
// they slow the processor down, they get lost in the rounding of this sum.
#[inline(always)]
fn settle(x: F4) -> F4 {
    let speck = F4::splat(1e-12);
    x + speck - speck
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::space::tests::*;

    const BEAT: f32 = 0.5;

    fn echo(rate: f32, repeats: f32) -> Echo {
        let mut echo = Echo::new(rate);
        echo.set(0.75 * BEAT, 0.5 * BEAT, repeats);
        echo
    }

    fn answer(rate: f32, sides: [f32; 2], repeats: f32, seconds: f32) -> Sound {
        let mut echo = echo(rate, repeats);
        let input = click(sides, (seconds * rate) as usize);
        play(&mut song(rate, 8.), &input, &[128], |c, x, y| {
            echo.render(c, x, y)
        })
    }

    // What arrives around a moment, as the power of each side in a band.
    fn arrival(x: &Sound, rate: f32, seconds: f32, from: f64, to: f64) -> [f64; 2] {
        let mut piece = part(x, seconds - 0.01..seconds + 0.05, rate);
        for x in &mut piece {
            x.resize(rate as usize, 0.);
        }
        let [left, right, _] = Spectrum::new(&piece, rate).band(from, to);
        [left, right]
    }

    #[test]
    fn the_first_repeat_and_its_answer_keep_their_level_band_and_sides() {
        // Second-order cuts at 250 Hz and 3.8 kHz, 2 dB below and 1 dB above
        // a flat resonance.
        let old = |hz: f64, rate: f64| {
            let warp = |hz: f64| (std::f64::consts::PI * hz / rate).tan();
            let (a, b) = (warp(250.) / warp(hz), warp(hz) / warp(3800.));
            let cut = |u: f64, q: f64| 1. / ((1. - u * u).powi(2) + (u / q).powi(2));
            cut(a, 0.7943) * cut(b, 1.122)
        };
        for rate in [32000., 44100., 48000., 192000.] {
            for (sides, first, second) in [
                ([1., 0.], [0.8271, 0.5621], [0.57, 0.]),
                ([0., 1.], [0., 1.], [0.57 * 0.8443, 0.57 * 0.5358]),
            ] {
                let out = answer(rate, sides, 0.34, 1.);
                for hz in [125., 250., 500., 1000., 2000., 3800., 6000.] {
                    for (time, gains) in [(0.75 * BEAT, first), (1.25 * BEAT, second)] {
                        let now = arrival(&out, rate, time, hz * 0.97, hz * 1.03);
                        for (now, gain) in now.into_iter().zip(gains) {
                            let wanted = gain as f64 * gain as f64 * old(hz, rate as f64);
                            println!("{rate} {hz} {time} {:.2} {:.2}", db(now), db(wanted));
                            assert!((db(now + 1e-6) - db(wanted + 1e-6)).abs() < 0.3);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn each_repeat_is_softer_and_a_little_darker() {
        let out = answer(RATE, [1., 1.], 0.34, 3.);
        let level = |n: usize, hz: f64| {
            let [left, right] = arrival(&out, RATE, n as f32 * 0.75 * BEAT, hz * 0.9, hz * 1.1);
            db(left + right)
        };
        for n in 1..6 {
            let lost = [300., 1000., 4000., 8000.].map(|hz| level(n, hz) - level(n + 1, hz));
            println!("from repeat {n}: {lost:.2?} dB");
            assert!(lost[1] > 9.3 && lost[1] < 9.8);
            assert!(lost[0] > lost[1] && lost[0] < lost[1] + 1.5);
            assert!(lost[2] > lost[1] + 1. && lost[2] < lost[1] + 3.);
            assert!(lost[3] > lost[2] + 2.);
        }
    }

    #[test]
    fn endless_repeats_stay_bounded_and_die_out() {
        let mut echo = echo(RATE, 1.);
        let mut clock = song(RATE, 8.);
        let mut go =
            |input: Sound| play(&mut clock, &input, &[128], |c, x, y| echo.render(c, x, y));
        let loud = go(noise(1, 20 * 48000, 1.));
        let peak = loud
            .iter()
            .flatten()
            .fold(0f32, |peak, x| peak.max(x.abs()));
        let rest = go(noise(1, 20 * 48000, 0.));
        let levels = [0, 5, 10, 15].map(|s| db(power(&window(&rest, s * 48000, 5 * 48000))));
        println!("peak {peak:.2}, then {levels:.1?} dB");
        assert!(peak < 2.5);
        assert!(levels
            .windows(2)
            .all(|x| x[1] < x[0] - 1. && x[1] > x[0] - 12.));
    }

    #[test]
    fn a_new_time_neither_clicks_nor_bends_the_pitch() {
        let mut echo = echo(RATE, 0.5);
        let mut clock = song(RATE, 8.);
        // Soft enough to go through the tape untouched.
        let input = tone(600., RATE, 18.).map(|x| x.iter().map(|x| 0.05 * x).collect());
        for (n, seconds) in [0.375, 0.2, 1.3, 0.31, 0.3105, 0.32]
            .into_iter()
            .enumerate()
        {
            echo.set(seconds, 0.5 * seconds, 0.5);
            // The song also jumps to another bar.
            clock.position += 54321.;
            let input = part(&input, 3. * n as f32..3. * n as f32 + 3., RATE);
            let out = play(&mut clock, &input, &[128], |c, x, y| echo.render(c, x, y));
            let click = out
                .iter()
                .fold(0f32, |most, x| most.max(beside(x, 600., RATE)));
            let turn = Spectrum::new(&window(&out, 0, 9600), RATE);
            let near = turn.band(560., 640.);
            let bent = [turn.band(100., 500.), turn.band(700., 1500.)]
                .map(|x| db((x[0] + x[1]) / (near[0] + near[1])));
            println!(
                "{seconds} s: {:.1} dB beside the tone, {bent:.1?} dB",
                2. * db(click as f64)
            );
            assert!(click < 1e-4);
            assert!(bent.iter().all(|x| *x < -50.));
        }
    }

    #[test]
    fn the_result_does_not_depend_on_the_size_of_the_blocks() {
        for rate in [32000., RATE] {
            let apart = split(
                rate,
                || echo(rate, 0.34),
                |echo, n| echo.set([0.375, 0.2, 0.4][n], 0.25, [0.34, 0.9, 0.5][n]),
                |echo, c, x, y| echo.render(c, x, y),
            );
            println!("{rate} {apart:.1} dB");
            assert!(apart < -100.);
        }
    }

    #[test]
    fn each_lap_sounds_like_the_one_before() {
        let mut echo = echo(RATE, 0.34);
        let mut clock = song(RATE, 2.);
        let lap = noise(5, 96000, 0.5);
        let mut render = || play(&mut clock, &lap, &[128], |c, x, y| echo.render(c, x, y));
        for _ in 0..3 {
            render();
        }
        let apart = difference(&render(), &render());
        println!("{apart:.1} dB");
        assert!(apart < -90.);
    }

    #[test]
    fn silence_comes_back_as_exact_zeros_after_any_setting() {
        for (seconds, repeats) in [(0.375, 0.34), (0., 0.), (99., 0.), (f32::NAN, 0.9)] {
            let mut echo = Echo::new(RATE);
            echo.set(seconds, seconds, repeats);
            let mut input = noise(3, 20 * 48000, 1.);
            for x in &mut input {
                x[12000..].fill(0.);
            }
            assert!(echo.silent());
            let out = play(&mut song(RATE, 8.), &input, &[128], |c, x, y| {
                echo.render(c, x, y)
            });
            let end = out[0].iter().rposition(|x| *x != 0.).unwrap() as f32 / RATE;
            println!("{seconds} s, {repeats}: silent after {end:.2} s");
            assert!(echo.silent() && end < 15.);
            assert!(out.iter().flatten().all(|x| *x == 0. || x.abs() > 1e-30));
        }
    }
}
