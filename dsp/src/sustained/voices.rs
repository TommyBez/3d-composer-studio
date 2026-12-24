//! Singers. The folds of the throat give a smooth source, the vowel is five
//! resonances that do not follow the melody. A high voice opens the mouth so
//! that the first of them is never below the note it sings.
use super::{knee, mix, Air, Cast, Formant, Part, Vibrato, Voicing, ENSEMBLE, NONE, SOLO, WIND};
use crate::{Note, Sound};

// Hz, bandwidth and level in dB of the resonances of a vowel.
type Vowel = [(f32, f32, f32); 5];

const MEN_AH: Vowel = [
    (640., 90., 0.),
    (1070., 105., -6.),
    (2550., 150., -13.),
    (2900., 160., -14.),
    (3400., 200., -20.),
];
const WOMEN_AH: Vowel = [
    (800., 100., 0.),
    (1180., 120., -5.),
    (2850., 190., -20.),
    (3700., 220., -23.),
    (4900., 280., -34.),
];
const MEN_OOH: Vowel = [
    (340., 60., 0.),
    (680., 80., -15.),
    (2350., 140., -30.),
    (2750., 160., -29.),
    (3300., 200., -36.),
];
const WOMEN_OOH: Vowel = [
    (390., 70., 0.),
    (780., 95., -15.),
    (2700., 180., -33.),
    (3500., 220., -37.),
    (4600., 280., -46.),
];
// The third and the fourth gather into the ring that carries over a hall.
const DIVA_AH: Vowel = [
    (820., 110., 0.),
    (1220., 130., -5.),
    (2850., 170., -12.),
    (3250., 190., -13.),
    (4700., 300., -24.),
];

// Eight singers, one pair for each throat. Two of them lead and the others
// surround them: equal voices would cancel each other now and then.
const CHOIR: &[Part] = &[
    (1., 0., 1., -0.5, 0.),
    (1., 5., 1., 0.5, 0.014),
    (1., -9., 0.6, -0.75, 0.022),
    (1., 12., 0.6, 0.75, 0.009),
    (1., -5., 0.45, 0., 0.035),
    (1., -13., 0.45, 0., 0.028),
    (1., 8., 0.45, 0., 0.045),
    (1., 16., 0.45, 0., 0.018),
];

const SINGERS: Voicing = Voicing {
    level: ENSEMBLE,
    rise: 0.052,
    tail: 0.5,
    phase: 0.12,
    bright: (0.05, 1.),
    speak: 0.1,
    accent: (0.08, 0.1),
    hold: (0.96, 0.5),
    scoop: (-34., 0.05),
    slide: 0.09,
    sway: (3., 0.05),
    swell: 0.3,
    vibrato: Vibrato {
        speed: 5.3,
        cents: 17.,
        tremolo: 0.02,
        shimmer: 0.03,
        delay: 0.1,
        grow: 0.5,
    },
    air: Air {
        level: 0.022,
        burst: 2.5,
        fade: 0.05,
        puff: 0.8,
        pulse: 0.5,
        bands: [
            (900., 0.7, 0.6),
            (2100., 0.8, 0.8),
            (4300., 0.8, 0.8),
            (7800., 0.9, 0.4),
        ],
    },
    cast: Cast::Choir,
    parts: CHOIR,
    direct: 0.05,
    ..WIND
};

// Resonances in parallel need alternate signs, or they cancel each other in
// the valleys. The level of each one includes the slope of the source.
fn throat(n: &Note, low: &Vowel, high: &Vowel) -> [Formant; 8] {
    let x = ((n.midi as f32 - 52.) / 14.).clamp(0., 1.);
    let mut body = [NONE; 8];
    for i in 0..5 {
        let (a, b) = (low[i], high[i]);
        let hz = mix(a.0, b.0, x).max(n.hz * [1.02, 1.9, 0., 0., 0.][i]);
        let level = (mix(a.2, b.2, x) / 6.02).exp2() * hz / mix(a.0, b.0, x);
        let slope = hz / mix(low[0].0, high[0].0, x);
        let sign = if i % 2 == 0 { 1. } else { -1. };
        body[i] = (hz, hz / mix(a.1, b.1, x), sign * level * slope, 0.);
    }
    body
}

pub fn voicing(n: &Note) -> Voicing {
    match n.sound {
        Sound::Aahs => Voicing {
            source: |k, f, _| [knee(f, 900., 1.4) / k, knee(f, 4200., 1.5) / k],
            body: throat(n, &MEN_AH, &WOMEN_AH),
            ..SINGERS
        },
        // Rounded lips: slower, darker, with the breath closer to the tone.
        Sound::Oohs => Voicing {
            rise: 0.058,
            speak: 0.115,
            scoop: (-26., 0.06),
            source: |k, f, _| [knee(f, 420., 2.4) / k, knee(f, 3400., 1.5) / k],
            body: throat(n, &MEN_OOH, &WOMEN_OOH),
            direct: 0.02,
            air: Air {
                level: 0.03,
                bands: [
                    (420., 0.9, 0.9),
                    (900., 0.9, 0.7),
                    (2600., 0.8, 0.5),
                    (5200., 0.8, 0.3),
                ],
                ..SINGERS.air
            },
            ..SINGERS
        },
        // One trained voice: a slow, wide vibrato that every partial carries
        // through the vowel, and a portamento from note to note.
        _ => Voicing {
            level: SOLO,
            rise: 0.034,
            tail: 0.34,
            speak: 0.075,
            bright: (0.1, 1.1),
            accent: (0.15, 0.09),
            scoop: (-75., 0.052),
            slide: 0.105,
            sway: (5., 0.07),
            swell: 0.42,
            source: |k, f, _| [knee(f, 1200., 1.5) / k, knee(f, 5200., 1.6) / k],
            body: throat(n, &DIVA_AH, &DIVA_AH),
            direct: 0.04,
            vibrato: Vibrato {
                speed: 5.7,
                cents: 62.,
                tremolo: 0.09,
                shimmer: 0.12,
                delay: 0.09,
                grow: 0.4,
            },
            air: Air {
                level: 0.016,
                ..SINGERS.air
            },
            cast: Cast::Solo,
            parts: super::ONE,
            ..SINGERS
        },
    }
}
