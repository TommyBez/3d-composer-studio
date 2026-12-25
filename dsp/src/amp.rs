//! The amplifier and speaker shared by all the voices of an electric guitar.
//! Distortion must act on the sum of the strings, never on one at a time:
//! a power chord is made of the tones that its notes create together.
use crate::math::{pole, saturate, saturates_between, sine, step, Bank, Filter};
use crate::simd::F4;
use crate::{Note, Sound};
use std::f32::consts::TAU;

// A door between a rate and its double. Two chains of all-pass sections, one
// for each of the two samples, agree in the lower half of the band and cancel
// in the upper one by 100 dB. The way up and the way down cost the same as one:
// their four chains advance in the lanes of a register.
struct Halfband<const N: usize> {
    poles: [F4; N],
    // What each section received last, and what the last one gave.
    inputs: [F4; N],
    output: F4,
}
impl<const N: usize> Halfband<N> {
    fn new(poles: [[f32; 2]; N]) -> Self {
        Self {
            poles: poles.map(|[a, b]| F4::new([a, b, a, b])),
            inputs: [F4::splat(0.); N],
            output: F4::splat(0.),
        }
    }
    #[inline(always)]
    fn tick(&mut self, up: f32, down: [f32; 2]) -> ([f32; 2], f32) {
        let mut x = F4::new([up, up, down[1], down[0]]);
        for i in 0..N {
            let before = self.inputs.get(i + 1).unwrap_or(&self.output);
            let y = self.inputs[i] + self.poles[i] * (x - *before);
            self.inputs[i] = x;
            x = y;
        }
        self.output = x;
        ([x.first(), x.second()], 0.5 * (x.third() + x.fourth()))
    }
}

// The character of each channel of the amplifier.
#[derive(Clone, Copy)]
struct Voicing {
    drive: f32,
    // Gain between the two tubes, their asymmetry and the final level.
    second: f32,
    bias: f32,
    level: f32,
    accent: f32,
    // What reaches the first tube: bass, middle and treble around a centre.
    tone: [f32; 3],
    center: f32,
    // Level under which the hiss and the last remains of a note close down.
    floor: f32,
    // Resonance of the box, scoop, presence and top of the speaker.
    box_level: f32,
    scoop: f32,
    presence: f32,
    top: f32,
    chorus: f32,
}

pub struct Amp {
    sound: Option<Sound>,
    voicing: Voicing,
    rate: f32,
    // Gain and volume move smoothly from one note to the next.
    drive: f32,
    volume: f32,
    target: [f32; 2],
    change: f32,
    depth: f32,
    follow: f32,
    attack: f32,
    recover: f32,
    input: Filter,
    tone: Filter,
    // The doors to twice and four times the rate, and what waits to go back.
    outer: Halfband<3>,
    inner: Halfband<2>,
    pair: [f32; 2],
    four: [f32; 4],
    // The last voltage on the grid of each tube.
    grids: [f32; 2],
    coupling: [f32; 2],
    coupling_change: f32,
    plate: f32,
    plate_change: f32,
    cone: Filter,
    middle: Filter,
    top: [Bank; 2],
    // A short line for the room around the speaker and for the chorus.
    line: Box<[f32]>,
    cursor: usize,
    swing: f32,
    // Samples of digital silence before the speaker is considered still.
    quiet: u32,
}

const LINE: usize = 4096;
// The first door stands close to the top of what can be heard, and needs to be
// steeper than the second.
const OUTER: [[f32; 2]; 3] = [
    [0.039151598, 0.1473771],
    [0.30264683, 0.48246854],
    [0.6746159, 0.883005],
];
const INNER: [[f32; 2]; 2] = [[0.049551035, 0.19357033], [0.42673669, 0.76707007]];

impl Amp {
    pub fn new(rate: f32) -> Self {
        let flat = Filter::new(1000., 0.7, rate);
        let bank = || Bank::new([flat; 4]);
        let mut amp = Self {
            sound: None,
            voicing: voicing(Sound::Clean),
            rate,
            drive: 0.,
            volume: 0.,
            target: [0.; 2],
            change: 1. - pole(0.012, rate),
            depth: 0.,
            follow: 0.,
            attack: 1. - pole(0.0008, rate),
            recover: 1. - pole(0.03, rate),
            input: flat,
            tone: flat,
            outer: Halfband::new(OUTER),
            inner: Halfband::new(INNER),
            pair: [0.; 2],
            four: [0.; 4],
            grids: [0.; 2],
            coupling: [0.; 2],
            coupling_change: 1. - (-TAU * 24. / (4. * rate)).exp(),
            plate: 0.,
            plate_change: 1. - (-TAU * 7200. / (4. * rate)).exp(),
            cone: flat,
            middle: flat,
            top: [bank(), bank()],
            line: vec![0.; LINE].into_boxed_slice(),
            cursor: 0,
            swing: 0.,
            quiet: u32::MAX,
        };
        amp.clear();
        amp
    }

    pub fn select(&mut self, n: &Note) {
        use Sound::*;
        if !matches!(n.sound, Clean | Muted | Crunch | Distortion) {
            self.sound = None;
            return;
        }
        if self.sound != Some(n.sound) {
            self.sound = Some(n.sound);
            self.voicing = voicing(n.sound);
            self.clear();
            self.quiet = u32::MAX;
        }
        // The touch of the player is also the hand on the gain knob.
        // The tubes level every stroke: the volume gives back some of it. A
        // clean channel gets louder with its gain, and has to be turned down.
        let gain = (3.2 * (n.touch - 0.5)).exp2();
        let v = &self.voicing;
        self.target = [
            v.drive * gain,
            v.level * (1. + v.accent * (n.v - 0.8)) / if v.floor > 0. { 1. } else { gain },
        ];
        self.depth = n.motion;
        if self.quiet == u32::MAX {
            [self.drive, self.volume] = self.target;
        }
    }

    fn clear(&mut self) {
        let v = &self.voicing;
        let filter = |hz: f32, q: f32| Filter::new(hz, q, self.rate);
        self.input = filter(82., 0.7);
        self.tone = filter(v.center, 0.55);
        self.cone = filter(104., 1.25);
        self.middle = filter(470., 0.8);
        // Two microphones hear a slightly different cone.
        let (near, far) = (v.top, v.top * 0.91);
        self.top = [
            Bank::new([
                filter(near, 0.58),
                filter(far, 0.58),
                filter(2650., 1.1),
                filter(2350., 1.1),
            ]),
            Bank::new([
                filter(near, 1.25),
                filter(far, 1.25),
                filter(near, 1.25),
                filter(far, 1.25),
            ]),
        ];
        self.outer = Halfband::new(OUTER);
        self.inner = Halfband::new(INNER);
        self.pair = [0.; 2];
        self.four = [0.; 4];
        self.grids = [0.; 2];
        self.coupling = [0.; 2];
        self.plate = 0.;
        self.follow = 0.;
        self.line.fill(0.);
        self.cursor = 0;
        self.swing = 0.;
    }

    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        let Some(sound) = self.sound else {
            return;
        };
        let tubes = matches!(sound, Sound::Crunch | Sound::Distortion);
        for (l, r) in left.iter_mut().zip(right) {
            let x = 0.5 * (*l + *r);
            if x != 0. {
                self.quiet = 0;
            } else if self.quiet as f32 > 0.12 * self.rate {
                // By now it is 200 dB down and on its way to denormal numbers,
                // which cost ten times more. Counted in samples, so that it
                // falls on the same one whatever the size of the blocks.
                if self.quiet != u32::MAX {
                    self.clear();
                    self.quiet = u32::MAX;
                }
                continue;
            } else {
                self.quiet += 1;
            }
            self.drive += self.change * (self.target[0] - self.drive);
            self.volume += self.change * (self.target[1] - self.volume);
            let played = if tubes { self.tubes(x) } else { self.warm(x) };
            (*l, *r) = self.speaker(played);
        }
    }

    // What the preamplifier receives: no rumble, and the middle of the guitar
    // in front, so that the bass does not turn to mud when it is clipped.
    #[inline(always)]
    fn front(&mut self, x: f32) -> f32 {
        // Too small to be heard, enough to keep the filters out of the
        // slow range of the processor while they fall silent.
        let (_, _, x) = self.input.tick(x + 1e-20);
        let (low, band, high) = self.tone.tick(x);
        let [bass, middle, treble] = self.voicing.tone;
        bass * low + middle * band + treble * high
    }

    // An amplifier that is barely asked to work.
    #[inline(always)]
    fn warm(&mut self, x: f32) -> f32 {
        let x = self.front(x) * self.drive;
        let bias = self.voicing.bias;
        let y = saturate(x + bias) - saturate(bias);
        self.coupling[0] += 4. * self.coupling_change * (y - self.coupling[0]);
        (y - self.coupling[0]) * self.volume
    }

    // Two tubes in series at four times the rate. The first one clips a side
    // of the wave more than the other, the capacitor after it recentres what
    // is left, and the second one squares it.
    #[inline(always)]
    fn tubes(&mut self, x: f32) -> f32 {
        let size = x.abs();
        let speed = if size > self.follow {
            self.attack
        } else {
            self.recover
        };
        self.follow += speed * (size - self.follow);
        let open = (self.follow / self.voicing.floor).powi(2);
        let gate = open / (1. + open);
        let x = self.front(x) * self.drive;
        let ([early, late], y) = self.outer.tick(x, self.pair);
        let [e, f, g, h] = self.four;
        let ([a, b], first) = self.inner.tick(early, [e, f]);
        let ([c, d], last) = self.inner.tick(late, [g, h]);
        self.pair = [first, last];
        let Voicing { bias, second, .. } = self.voicing;
        let mut four = self.valve(0, [a, b, c, d], bias);
        for x in &mut four {
            self.coupling[0] += self.coupling_change * (*x - self.coupling[0]);
            self.plate += self.plate_change * (*x - self.coupling[0] - self.plate);
            *x = second * self.plate;
        }
        self.four = self.valve(1, four, -0.6 * bias);
        self.coupling[1] += 4. * self.coupling_change * (y - self.coupling[1]);
        (y - self.coupling[1]) * gate * self.volume
    }

    // A tube around its point of rest. The strings drive it so far that it
    // turns them into squares: the mean between two samples rounds their edges,
    // which would fold back even at this rate.
    #[inline(always)]
    fn valve(&mut self, stage: usize, x: [f32; 4], bias: f32) -> [f32; 4] {
        let from = F4::new([self.grids[stage], x[0], x[1], x[2]]);
        self.grids[stage] = x[3];
        let rest = F4::splat(saturate(bias));
        let bias = F4::splat(bias);
        let mut out = [0.; 4];
        (saturates_between(from + bias, F4::load(&x) + bias) - rest).store(&mut out);
        out
    }

    // A paper cone in a wooden box: nothing under its resonance, a hollow
    // middle, a bite, and a steep end to the treble.
    #[inline(always)]
    fn speaker(&mut self, x: f32) -> (f32, f32) {
        let v = self.voicing;
        let (_, bump, x) = self.cone.tick(x);
        let x = x + v.box_level * bump;
        let (_, hollow, _) = self.middle.tick(x);
        let x = x - v.scoop * hollow;
        let (low, band, _) = self.top[0].tick(F4::splat(x));
        let edge = v.presence;
        let bright = F4::new([
            low.first() + edge * band.third(),
            low.second() + edge * band.fourth(),
            0.,
            0.,
        ]);
        let out = self.top[1].tick(bright).0;
        let (near, far) = (out.first(), out.second());
        self.line[self.cursor] = 0.5 * (near + far);
        // Reflections of the room, or the two moving taps of a chorus.
        let swing = step(&mut self.swing, 0.62 / self.rate);
        let sweep = 0.0021 * v.chorus * self.depth;
        let a = self.tap(0.0083 + sweep * sine(swing));
        let b = self.tap(0.0127 - sweep * sine(swing + 0.25));
        self.cursor = (self.cursor + 1) % LINE;
        let wet = (0.12 + 0.34 * v.chorus) * (0.3 + 1.4 * self.depth);
        let dry = 1. - 0.3 * wet;
        (dry * near + wet * a, dry * far + wet * b)
    }

    #[inline(always)]
    fn tap(&self, seconds: f32) -> f32 {
        let at = (seconds * self.rate).min(LINE as f32 - 2.);
        let whole = at as usize;
        let part = at - whole as f32;
        let read = |back: usize| self.line[(self.cursor + LINE - back) % LINE];
        read(whole) + part * (read(whole + 1) - read(whole))
    }
}

fn voicing(sound: Sound) -> Voicing {
    match sound {
        Sound::Distortion => Voicing {
            drive: 62.,
            second: 5.2,
            bias: 0.32,
            level: 0.0515,
            accent: 0.75,
            tone: [0.42, 1.6, 1.],
            center: 820.,
            floor: 0.0026,
            box_level: 0.75,
            scoop: 0.5,
            presence: 0.75,
            top: 4700.,
            chorus: 0.,
        },
        Sound::Crunch => Voicing {
            drive: 10.5,
            second: 1.7,
            bias: 0.42,
            level: 0.0665,
            accent: 0.45,
            tone: [0.6, 1.3, 1.05],
            center: 700.,
            floor: 0.0012,
            box_level: 0.55,
            scoop: 0.22,
            presence: 0.7,
            top: 4900.,
            chorus: 0.,
        },
        Sound::Muted => Voicing {
            drive: 1.5,
            second: 1.,
            bias: 0.12,
            level: 0.9,
            accent: 0.,
            tone: [0.8, 1., 1.],
            center: 700.,
            floor: 0.,
            box_level: 0.35,
            scoop: 0.15,
            presence: 0.5,
            top: 5200.,
            chorus: 0.,
        },
        _ => Voicing {
            drive: 1.2,
            second: 1.,
            bias: 0.1,
            level: 0.9,
            accent: 0.,
            tone: [0.85, 1., 1.1],
            center: 700.,
            floor: 0.,
            box_level: 0.3,
            scoop: 0.3,
            presence: 0.6,
            top: 6400.,
            chorus: 1.,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{init, note, Gesture, ENGINE};

    fn play(sound: Sound, keys: &[u32], gate: f32, blocks: usize) -> Vec<f32> {
        init(48000.);
        go_on(sound, keys, gate, blocks)
    }

    fn go_on(sound: Sound, keys: &[u32], gate: f32, blocks: usize) -> Vec<f32> {
        for key in keys {
            note(
                sound as u32,
                *key,
                0.9,
                gate,
                0.,
                0.,
                191,
                0.5,
                0.5,
                0.5,
                0.5,
            );
        }
        let mut out = vec![];
        for _ in 0..blocks {
            ENGINE.with(|state| {
                let mut e = state.borrow_mut();
                e.render(128);
                out.extend_from_slice(&e.output[..128]);
            });
        }
        out
    }

    fn level(x: &[f32], hz: f32) -> f32 {
        let (mut re, mut im) = (0., 0.);
        for (i, x) in x.iter().enumerate() {
            let window = 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / 24000.).cos();
            let (s, c) = (std::f64::consts::TAU * hz as f64 * i as f64 / 48000.).sin_cos();
            re += window * x * c as f32;
            im += window * x * s as f32;
        }
        (re * re + im * im).sqrt() / 12000.
    }

    // The energy outside the harmonics of a pure tone, in decibels: `cycles`
    // of it fill the window exactly, and what folds falls between them.
    fn strays(sound: Sound, touch: f32, cycles: usize) -> f64 {
        const WINDOW: usize = 4096;
        let mut amp = Amp::new(44100.);
        amp.select(&Note {
            gesture: Gesture::default(),
            sound,
            midi: 72,
            hz: 1.,
            v: 0.8,
            rate: 44100.,
            elapsed: 0.,
            gate: 1.,
            glide: 0.,
            seed: 1,
            touch,
            motion: 0.,
            length: 1.,
        });
        let tone = |i: usize| {
            let phase = (i * cycles % WINDOW) as f64 / WINDOW as f64;
            0.5 * (std::f64::consts::TAU * phase).sin() as f32
        };
        let mut left: Vec<f32> = (0..8 * WINDOW).map(tone).collect();
        let mut right = left.clone();
        amp.render(&mut left, &mut right);
        let x = &left[7 * WINDOW..];
        let (mut harmonic, mut stray) = (0., 0.);
        for bin in 1..WINDOW / 2 {
            let (s, c) = (std::f64::consts::TAU * bin as f64 / WINDOW as f64).sin_cos();
            let (mut re, mut im) = (0., 0.);
            for x in x {
                (re, im) = (re * c - im * s + *x as f64, re * s + im * c);
            }
            let power = re * re + im * im;
            *(if bin % cycles == 0 {
                &mut harmonic
            } else {
                &mut stray
            }) += power;
        }
        10. * (stray / harmonic).log10()
    }

    #[test]
    fn distortion_adds_harmonics_and_nothing_else() {
        // From the middle of the neck to above its end, at the usual gain and
        // at the highest.
        for cycles in [49, 97, 195] {
            for sound in [Sound::Crunch, Sound::Distortion] {
                for (touch, limit) in [(0.5, -80.), (1., -64.)] {
                    let level = strays(sound, touch, cycles);
                    assert!(level < limit, "{sound:?} {touch} {cycles} {level}");
                }
            }
        }
    }

    #[test]
    fn the_strings_of_a_chord_distort_together() {
        // The sum of a fifth contains tones that neither note has alone.
        let sum = 82.407 + 123.471;
        let heard = |keys: &[u32]| level(&play(Sound::Distortion, keys, 2., 300)[9600..33600], sum);
        let chord = heard(&[40, 47]);
        let (root, fifth) = (heard(&[40]), heard(&[47]));
        assert!(chord > 8. * root.max(fifth), "{chord} {root} {fifth}");
    }

    #[test]
    fn the_amplifier_is_silent_without_strings_and_after_them() {
        for sound in [Sound::Clean, Sound::Muted, Sound::Crunch, Sound::Distortion] {
            let x = play(sound, &[52], 0.4, 1125);
            assert!(x[96000..].iter().all(|x| *x == 0.), "{sound:?}");
        }
    }

    #[test]
    fn a_rested_amplifier_plays_like_a_new_one() {
        for sound in [Sound::Clean, Sound::Muted, Sound::Crunch, Sound::Distortion] {
            let first = play(sound, &[52], 0.3, 400);
            assert!(first == go_on(sound, &[52], 0.3, 400), "{sound:?}");
        }
    }

    #[test]
    fn initialization_forgets_the_previous_sound() {
        let first = play(Sound::Distortion, &[45, 52], 0.5, 60);
        assert_eq!(first, play(Sound::Distortion, &[45, 52], 0.5, 60));
        let piano = play(Sound::Tine, &[60], 0.5, 60);
        play(Sound::Distortion, &[45], 0.5, 60);
        assert_eq!(piano, play(Sound::Tine, &[60], 0.5, 60));
    }
}
