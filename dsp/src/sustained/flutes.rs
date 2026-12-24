//! A jet of air against an edge. Few partials, and how the noise of the jet
//! surrounds them: its colour follows the tube, so the bands move with the
//! note, and the chiff before the tube answers names the instrument.
use super::{knee, Air, Vibrato, Voicing, SOLO, WIND};
use crate::{Note, Sound};

const PIPE: Voicing = Voicing {
    level: SOLO,
    rise: 0.016,
    tail: 0.17,
    phase: 0.17,
    bright: (0.05, 1.),
    speak: 0.045,
    accent: (0.15, 0.05),
    hold: (0.94, 0.3),
    swell: 0.18,
    ..WIND
};

pub fn voicing(n: &Note) -> Voicing {
    let hz = n.hz;
    match n.sound {
        // Half a flute: almost a pure tone, sharpened by a shrill edge.
        Sound::Piccolo => Voicing {
            rise: 0.013,
            speak: 0.03,
            scoop: (-22., 0.018),
            slide: 0.012,
            source: |k, f, hz| {
                let low = knee(hz, 900., 3.);
                let k = k as usize;
                let s = [1., 0.05 + 0.3 * low, 0.06, 0.02, 0.012, 0.005];
                let l = [1., 0.3 + 0.5 * low, 0.22, 0.11, 0.06, 0.03];
                let i = (k - 1).min(6);
                let get = |x: &[f32; 6]| x.get(i).copied().unwrap_or(0.) * knee(f, 9000., 3.);
                [get(&s), get(&l)]
            },
            vibrato: Vibrato {
                speed: 6.1,
                cents: 10.,
                tremolo: 0.12,
                shimmer: 0.2,
                delay: 0.1,
                grow: 0.3,
            },
            air: Air {
                level: 0.03,
                burst: 5.,
                fade: 0.018,
                puff: 0.6,
                pulse: 0.3,
                bands: [
                    (hz * 1.02, 9., 0.5),
                    (hz * 2.4, 1.6, 0.8),
                    (5600., 1.2, 1.),
                    (9500., 1.2, 0.8),
                ],
            },
            ..PIPE
        },
        // A fixed windway: no dynamics to speak of, an exact chiff on the
        // fifth above the octave and hardly any vibrato.
        Sound::Recorder => Voicing {
            rise: 0.006,
            tail: 0.11,
            speak: 0.022,
            bright: (0.2, 0.75),
            accent: (0.1, 0.03),
            hold: (0.98, 0.3),
            scoop: (-30., 0.011),
            slide: 0.008,
            swell: 0.03,
            sway: (1.6, 0.03),
            source: |k, f, _| {
                let odd = k as usize % 2 == 1;
                let x = if odd { 0.95 } else { 0.32 };
                [
                    k.powf(-2.6) * x * knee(f, 4500., 3.),
                    k.powf(-1.55) * x * knee(f, 5000., 3.),
                ]
            },
            vibrato: Vibrato {
                speed: 4.7,
                cents: 3.,
                tremolo: 0.05,
                shimmer: 0.05,
                delay: 0.35,
                grow: 0.5,
            },
            air: Air {
                level: 0.014,
                burst: 16.,
                fade: 0.012,
                puff: 0.5,
                pulse: 0.2,
                bands: [
                    (hz * 1.01, 8., 0.4),
                    (hz * 3.02, 7., 1.),
                    (hz * 5., 4., 0.5),
                    (6800., 1., 0.4),
                ],
            },
            ..PIPE
        },
        // Closed tubes sound the odd partials. The breath reaches the tube
        // before the note does, and bends it as the player turns the pipes.
        Sound::Panflute => Voicing {
            rise: 0.02,
            tail: 0.2,
            speak: 0.075,
            accent: (0.3, 0.035),
            hold: (0.8, 0.35),
            scoop: (-70., 0.034),
            slide: 0.05,
            swell: 0.2,
            source: |k, f, _| {
                let odd = k as usize % 2 == 1;
                let x = if odd { 1. } else { 0.13 };
                [
                    k.powf(-3.1) * x * knee(f, 3500., 3.),
                    k.powf(-1.9) * x * knee(f, 3800., 3.),
                ]
            },
            vibrato: Vibrato {
                speed: 5.2,
                cents: 15.,
                tremolo: 0.16,
                shimmer: 0.2,
                delay: 0.18,
                grow: 0.45,
            },
            air: Air {
                level: 0.085,
                burst: 6.5,
                fade: 0.032,
                puff: 1.4,
                pulse: 0.2,
                bands: [
                    (hz * 1.01, 7., 0.9),
                    (hz * 3.03, 6., 0.9),
                    (hz * 5.05, 5., 0.45),
                    (3900., 0.8, 0.5),
                ],
            },
            ..PIPE
        },
        // The breath is half of the sound. A note is reached from below by
        // moving the chin, opens with a gust and trembles more as it lasts.
        Sound::Shakuhachi => Voicing {
            rise: 0.022,
            tail: 0.24,
            speak: 0.08,
            bright: (0.1, 1.15),
            accent: (0.7, 0.07),
            hold: (0.78, 0.5),
            scoop: (-150., 0.052),
            slide: 0.12,
            sway: (4.5, 0.14),
            swell: 0.4,
            source: |k, f, hz| {
                let low = knee(hz, 420., 4.);
                let i = (k as usize - 1).min(7);
                let l = [1., 0.72, 0.5, 0.22, 0.17, 0.09, 0.06, 0.];
                let cut = knee(f, 3600., 3.);
                [
                    k.powf(-2.3) * cut,
                    l[i] * cut * if k == 2. { 1. + 0.5 * low } else { 1. },
                ]
            },
            vibrato: Vibrato {
                speed: 4.3,
                cents: 26.,
                tremolo: 0.24,
                shimmer: 0.35,
                delay: 0.2,
                grow: 0.9,
            },
            air: Air {
                level: 0.11,
                burst: 2.4,
                fade: 0.055,
                puff: 1.2,
                pulse: 0.35,
                bands: [
                    (hz * 1.02, 5., 0.7),
                    (hz * 2.03, 4., 0.8),
                    (2300., 0.9, 0.9),
                    (5200., 0.8, 0.5),
                ],
            },
            ..PIPE
        },
        // Pursed lips: a pure tone inside a thin ring of its own noise. No
        // tongue and no holes, so one note always slides into the next.
        Sound::Whistle => Voicing {
            rise: 0.026,
            tail: 0.13,
            speak: 0.05,
            accent: (0.1, 0.05),
            hold: (0.96, 0.3),
            scoop: (-130., 0.034),
            slide: 0.085,
            sway: (5., 0.09),
            swell: 0.16,
            source: |k, _, _| match k as usize {
                1 => [1., 1.],
                2 => [0.004, 0.12],
                3 => [0.002, 0.03],
                _ => [0.; 2],
            },
            vibrato: Vibrato {
                speed: 5.9,
                cents: 27.,
                tremolo: 0.1,
                shimmer: 0.1,
                delay: 0.14,
                grow: 0.35,
            },
            air: Air {
                level: 0.055,
                burst: 1.6,
                fade: 0.05,
                puff: 0.9,
                pulse: 0.,
                bands: [
                    (hz, 14., 1.),
                    (hz * 1.5, 2.5, 0.35),
                    (3300., 1., 0.3),
                    (6500., 1., 0.25),
                ],
            },
            ..PIPE
        },
        // A closed vessel has one resonance and no overtones of its own. The
        // pitch rises with the breath: the note swells into tune.
        _ => Voicing {
            rise: 0.018,
            tail: 0.15,
            speak: 0.06,
            bright: (0.1, 0.9),
            accent: (0.12, 0.04),
            hold: (0.95, 0.3),
            scoop: (-52., 0.028),
            slide: 0.014,
            swell: 0.1,
            source: |k, _, _| match k as usize {
                1 => [1., 1.],
                2 => [0.02, 0.15],
                3 => [0.012, 0.085],
                4 => [0.002, 0.02],
                5 => [0.001, 0.012],
                _ => [0.; 2],
            },
            vibrato: Vibrato {
                speed: 5.,
                cents: 11.,
                tremolo: 0.13,
                shimmer: 0.12,
                delay: 0.2,
                grow: 0.4,
            },
            air: Air {
                level: 0.04,
                burst: 5.,
                fade: 0.024,
                puff: 0.8,
                pulse: 0.1,
                bands: [
                    (hz, 3., 0.7),
                    (1500., 1., 0.6),
                    (2600., 1., 0.6),
                    (5000., 1., 0.2),
                ],
            },
            ..PIPE
        },
    }
}
