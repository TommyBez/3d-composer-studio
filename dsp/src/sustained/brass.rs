//! Lips and a flared tube. The bell holds back the low partials and lets the
//! high ones out above a corner that depends on its size. A stronger breath
//! steepens the wave inside the tube: loud brass is bright, not only louder.
use super::{hump, Air, Cast, Vibrato, Voicing, BASS, ENSEMBLE, NONE, SOLO, WIND};
use crate::{Note, Sound};

const HORN: Voicing = Voicing {
    level: SOLO,
    rise: 0.012,
    tail: 0.2,
    phase: 0.05,
    bright: (0.04, 1.05),
    speak: 0.05,
    accent: (0.45, 0.055),
    hold: (0.86, 0.22),
    // The lips fall on the note from below and settle after a small rebound.
    scoop: (-38., 0.017),
    rebound: 1.3,
    slide: 0.03,
    sway: (3., 0.07),
    swell: 0.24,
    air: Air {
        level: 0.006,
        burst: 9.,
        fade: 0.014,
        puff: 0.8,
        pulse: 0.6,
        bands: [
            (500., 0.8, 0.8),
            (1300., 0.8, 0.8),
            (3000., 0.9, 0.5),
            (6000., 0.9, 0.2),
        ],
    },
    ..WIND
};

// Partials rise up to the corner of the bell and fall after it.
fn bell(f: f32, corner: f32, rise: f32, fall: f32) -> f32 {
    let x = f / corner;
    x.powf(rise) * (1. + x * x).powf(-0.5 * (rise + fall))
}

pub fn voicing(n: &Note) -> Voicing {
    match n.sound {
        Sound::Trumpet => Voicing {
            source: |_, f, _| {
                let cup = hump(f, 1250., 0.45, 0.5) * hump(f, 2400., 0.4, 0.35);
                [
                    bell(f, 900., 0.25, 4.6) * cup,
                    bell(f, 1600., 0.62, 2.1) * cup,
                ]
            },
            direct: 0.85,
            body: [
                (1180., 2.5, 0.3, -0.12),
                (2350., 3., 0.3, 0.15),
                (3500., 3., 0.2, -0.15),
                (560., 2., 0.15, 0.1),
                NONE,
                NONE,
                NONE,
                NONE,
            ],
            ..HORN
        },
        // A metal mute with its stem out closes the bell: the low partials
        // are trapped and a narrow band buzzes around the hole.
        Sound::Mutedtrumpet => Voicing {
            bright: (0.2, 0.95),
            hold: (0.8, 0.3),
            source: |_, f, _| {
                let hole = hump(f, 1900., 0.28, 3.4)
                    * hump(f, 4300., 0.35, 1.7)
                    * (1. - 0.75 * (hump(f, 1050., 0.3, 1.) - 1.));
                let shut = 0.16 + 0.84 / (1. + (1150. / f).powi(3));
                [
                    bell(f, 1300., 0.2, 3.2) * hole * shut,
                    bell(f, 2300., 0.4, 2.1) * hole * shut,
                ]
            },
            vibrato: Vibrato {
                speed: 5.3,
                cents: 12.,
                tremolo: 0.04,
                shimmer: 0.1,
                delay: 0.3,
                grow: 0.45,
            },
            direct: 0.5,
            body: [
                (1820., 7., 0.9, 0.1),
                (2480., 8., -0.6, -0.12),
                (4250., 6., 0.5, 0.15),
                (560., 5., 0.12, 0.),
                NONE,
                NONE,
                NONE,
                NONE,
            ],
            air: Air {
                level: 0.02,
                ..HORN.air
            },
            ..HORN
        },
        // A conical tube and a deep cup: round, with a slower tongue.
        Sound::Flugelhorn => Voicing {
            rise: 0.019,
            speak: 0.075,
            bright: (0.02, 0.8),
            accent: (0.2, 0.06),
            scoop: (-24., 0.024),
            swell: 0.28,
            source: |_, f, _| {
                let cup = hump(f, 780., 0.6, 0.4);
                [
                    bell(f, 520., 0.12, 4.4) * cup,
                    bell(f, 900., 0.3, 3.2) * cup,
                ]
            },
            vibrato: Vibrato {
                speed: 4.8,
                cents: 11.,
                tremolo: 0.06,
                shimmer: 0.1,
                delay: 0.22,
                grow: 0.4,
            },
            direct: 0.9,
            body: [
                (620., 2.2, 0.35, 0.1),
                (1250., 3., 0.2, -0.12),
                (330., 2., 0.2, -0.08),
                (2200., 3., 0.1, 0.1),
                NONE,
                NONE,
                NONE,
                NONE,
            ],
            air: Air {
                level: 0.014,
                burst: 5.,
                fade: 0.03,
                ..HORN.air
            },
            ..HORN
        },
        Sound::Trombone => Voicing {
            rise: 0.017,
            tail: 0.24,
            speak: 0.06,
            scoop: (-46., 0.026),
            slide: 0.11,
            source: |_, f, _| {
                let cup = hump(f, 560., 0.6, 0.45) * hump(f, 1500., 0.5, 0.35);
                [bell(f, 430., 0.3, 3.9) * cup, bell(f, 880., 0.55, 2.) * cup]
            },
            vibrato: Vibrato {
                speed: 4.9,
                cents: 11.,
                tremolo: 0.03,
                shimmer: 0.05,
                delay: 0.35,
                grow: 0.5,
            },
            direct: 0.85,
            body: [
                (520., 2.4, 0.3, 0.08),
                (1150., 3., 0.25, -0.12),
                (1900., 3., 0.25, 0.14),
                (250., 2., 0.15, -0.06),
                NONE,
                NONE,
                NONE,
                NONE,
            ],
            ..HORN
        },
        // Heard from behind, through the hand in the bell and off the wall.
        Sound::Horn => Voicing {
            rise: 0.022,
            tail: 0.34,
            speak: 0.085,
            bright: (0., 0.85),
            accent: (0.22, 0.07),
            scoop: (-30., 0.028),
            swell: 0.36,
            slide: 0.035,
            source: |_, f, _| {
                let hand = hump(f, 420., 0.55, 0.45);
                [
                    bell(f, 330., 0.35, 4.4) * hand,
                    bell(f, 720., 0.5, 2.6) * hand * hump(f, 1700., 0.6, 0.5),
                ]
            },
            vibrato: Vibrato {
                speed: 4.6,
                cents: 3.5,
                tremolo: 0.05,
                shimmer: 0.05,
                delay: 0.4,
                grow: 0.6,
            },
            direct: 0.6,
            body: [
                (340., 4., 0.5, -0.4),
                (510., 5., -0.45, 0.45),
                (740., 5., 0.4, -0.45),
                (1150., 5., -0.3, 0.45),
                NONE,
                NONE,
                NONE,
                NONE,
            ],
            air: Air {
                level: 0.008,
                burst: 5.,
                fade: 0.03,
                ..HORN.air
            },
            ..HORN
        },
        Sound::Tuba => Voicing {
            level: BASS,
            rise: 0.021,
            tail: 0.26,
            speak: 0.07,
            bright: (0.05, 0.95),
            accent: (0.4, 0.07),
            hold: (0.78, 0.25),
            scoop: (-42., 0.03),
            source: |k, f, _| {
                let cup = hump(f, 240., 0.7, 0.5);
                [
                    bell(f, 230., 0.5, 3.6) * cup,
                    bell(f, 400., 0.5, 2.7) * cup * k.powf(-0.1),
                ]
            },
            vibrato: Vibrato {
                speed: 4.4,
                cents: 5.,
                tremolo: 0.05,
                shimmer: 0.05,
                delay: 0.4,
                grow: 0.5,
            },
            direct: 0.8,
            body: [
                (118., 2., 0.3, 0.),
                (235., 2.4, 0.35, 0.08),
                (430., 3., 0.25, -0.12),
                (850., 3., 0.15, 0.12),
                NONE,
                NONE,
                NONE,
                NONE,
            ],
            air: Air {
                level: 0.012,
                burst: 7.,
                fade: 0.03,
                bands: [
                    (220., 0.8, 0.8),
                    (600., 0.8, 0.8),
                    (1500., 0.9, 0.4),
                    (3500., 0.9, 0.15),
                ],
                ..HORN.air
            },
            ..HORN
        },
        // Two trumpets, a saxophone's place and two trombones, one of them
        // an octave below. They punch together, never at the same instant.
        _ => Voicing {
            level: ENSEMBLE * 1.15,
            rise: 0.008,
            tail: 0.24,
            speak: 0.042,
            bright: (0.12, 1.2),
            accent: (0.6, 0.08),
            hold: (0.74, 0.2),
            scoop: (-62., 0.026),
            slide: 0.045,
            swell: 0.3,
            cast: Cast::Section,
            parts: &[
                (1., 0., 1., -0.12, 0.),
                (1., 7., 0.85, 0.6, 0.007),
                (1., -8., 0.8, -0.65, 0.011),
                (1., 3., 0.6, 0.35, 0.016),
                (0.5, -3., 0.5, 0.15, 0.005),
            ],
            source: |_, f, _| {
                let cup = hump(f, 1100., 0.7, 0.4) * hump(f, 2500., 0.5, 0.35);
                [
                    bell(f, 650., 0.25, 3.8) * cup,
                    bell(f, 1350., 0.5, 2.) * cup,
                ]
            },
            vibrato: Vibrato {
                speed: 5.,
                cents: 8.,
                tremolo: 0.03,
                shimmer: 0.05,
                delay: 0.35,
                grow: 0.5,
            },
            direct: 0.85,
            body: [
                (620., 2.5, 0.25, 0.),
                (1300., 3., 0.3, 0.),
                (2500., 3., 0.3, 0.),
                (3900., 3., 0.2, 0.),
                NONE,
                NONE,
                NONE,
                NONE,
            ],
            ..HORN
        },
    }
}
