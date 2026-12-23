//! Strings held by a bow. The string sticks to the hair and slips once a
//! period, which is a saw at the bridge. The bridge and the box do the rest:
//! their modes scale with the size of the instrument, so a vibrato moves the
//! partials through them and every note has a colour of its own.
use super::{grain, hump, knee, Air, Vibrato, Voicing, BASS, SOLO, WIND};
use crate::{Note, Sound};

const BOW: Voicing = Voicing {
    rise: 0.024,
    tail: 0.3,
    phase: 0.25,
    bright: (0.12, 1.),
    speak: 0.05,
    accent: (0.35, 0.05),
    hold: (0.9, 0.25),
    scoop: (-10., 0.02),
    slide: 0.055,
    sway: (3., 0.09),
    swell: 0.22,
    direct: 0.3,
    air: Air {
        level: 0.03,
        burst: 5.,
        fade: 0.03,
        puff: 0.6,
        pulse: 0.7,
        bands: [
            (900., 0.8, 0.5),
            (2300., 0.8, 0.8),
            (4600., 0.9, 0.8),
            (8200., 0.9, 0.5),
        ],
    },
    ..WIND
};

pub fn voicing(n: &Note) -> Voicing {
    match n.sound {
        Sound::Violin => Voicing {
            source: |k, f, _| {
                let bridge = hump(f, 2700., 0.6, 0.9) * grain(f, 0.13, 0.35) / k;
                [
                    bridge * knee(f, 2100., 2.4),
                    bridge * k.powf(0.12) * knee(f, 5200., 3.2),
                ]
            },
            vibrato: Vibrato {
                speed: 5.8,
                cents: 17.,
                tremolo: 0.06,
                shimmer: 0.14,
                delay: 0.1,
                grow: 0.35,
            },
            body: [
                (276., 11., 0.9, -0.15),
                (457., 13., 1.2, 0.2),
                (546., 13., -1.1, -0.25),
                (705., 9., 0.7, 0.3),
                (1010., 8., -0.6, -0.35),
                (1480., 6., 0.45, 0.35),
                (2450., 2.6, 0.8, -0.2),
                (3350., 3., 0.6, 0.25),
            ],
            ..BOW
        },
        // Too small a box for its tuning: a hollow, veiled middle register.
        Sound::Viola => Voicing {
            rise: 0.031,
            speak: 0.065,
            source: |k, f, _| {
                let bridge = hump(f, 1150., 0.5, 0.75) * grain(f, 0.41, 0.35) / k;
                [
                    bridge * knee(f, 1500., 2.5),
                    bridge * k.powf(0.05) * knee(f, 3500., 3.),
                ]
            },
            vibrato: Vibrato {
                speed: 5.3,
                cents: 15.,
                tremolo: 0.06,
                shimmer: 0.12,
                delay: 0.14,
                grow: 0.4,
            },
            body: [
                (222., 11., 1., -0.15),
                (352., 12., 1.2, 0.2),
                (438., 12., -0.9, -0.25),
                (590., 9., 0.8, 0.25),
                (860., 6., -0.9, -0.3),
                (1180., 4., 0.8, 0.3),
                (1900., 2.8, 0.55, -0.2),
                (2700., 3., 0.35, 0.2),
            ],
            ..BOW
        },
        Sound::Cello => Voicing {
            rise: 0.034,
            tail: 0.36,
            speak: 0.075,
            swell: 0.28,
            slide: 0.07,
            source: |k, f, _| {
                let bridge = hump(f, 1250., 0.7, 0.8) * grain(f, 0.77, 0.38) / k;
                [
                    bridge * knee(f, 950., 2.2),
                    bridge * k.powf(0.14) * knee(f, 2700., 2.8),
                ]
            },
            vibrato: Vibrato {
                speed: 5.2,
                cents: 16.,
                tremolo: 0.07,
                shimmer: 0.14,
                delay: 0.14,
                grow: 0.45,
            },
            body: [
                (99., 10., 0.8, -0.1),
                (176., 12., 1.1, 0.15),
                (222., 12., -1., -0.2),
                (318., 9., 0.8, 0.25),
                (478., 7., -0.7, -0.3),
                (690., 6., 0.6, 0.3),
                (1150., 2.8, 0.8, -0.2),
                (2050., 3., 0.4, 0.2),
            ],
            air: Air {
                level: 0.034,
                fade: 0.04,
                bands: [
                    (500., 0.8, 0.5),
                    (1300., 0.8, 0.8),
                    (2900., 0.9, 0.7),
                    (5600., 0.9, 0.35),
                ],
                ..BOW.air
            },
            ..BOW
        },
        // A heavy string takes several periods to catch the bow.
        Sound::Contrabass => Voicing {
            level: BASS,
            rise: 0.04,
            tail: 0.42,
            speak: 0.11,
            accent: (0.3, 0.09),
            slide: 0.08,
            source: |k, f, _| {
                let bridge = hump(f, 680., 0.8, 0.9) * grain(f, 0.23, 0.35) / k;
                [
                    bridge * knee(f, 480., 2.),
                    bridge * k.powf(0.12) * knee(f, 1500., 2.4),
                ]
            },
            vibrato: Vibrato {
                speed: 4.6,
                cents: 10.,
                tremolo: 0.06,
                shimmer: 0.1,
                delay: 0.25,
                grow: 0.5,
            },
            body: [
                (62., 7., 0.8, 0.),
                (104., 9., 1.1, 0.08),
                (131., 9., -0.8, -0.1),
                (208., 8., 0.8, 0.15),
                (330., 6., -0.7, -0.2),
                (540., 5., 0.7, 0.2),
                (820., 2.6, 0.7, -0.15),
                (1450., 3., 0.35, 0.2),
            ],
            air: Air {
                level: 0.045,
                burst: 4.,
                fade: 0.07,
                puff: 0.8,
                pulse: 0.9,
                bands: [
                    (330., 0.8, 0.4),
                    (850., 0.8, 0.8),
                    (2100., 0.9, 0.7),
                    (4300., 0.9, 0.3),
                ],
            },
            ..BOW
        },
        // The same wood in other hands: short bows dug into steel strings,
        // slides into the note, little vibrato, a second string alongside.
        Sound::Fiddle => Voicing {
            level: SOLO * 1.25,
            rise: 0.009,
            tail: 0.2,
            speak: 0.024,
            bright: (0.35, 1.2),
            accent: (0.6, 0.075),
            hold: (0.66, 0.16),
            scoop: (-58., 0.036),
            slide: 0.04,
            swell: 0.06,
            sway: (4., 0.12),
            source: |k, f, _| {
                let bridge = hump(f, 3300., 0.7, 1.3) * grain(f, 0.61, 0.4) / k;
                [
                    bridge * knee(f, 3000., 2.2),
                    bridge * k.powf(0.22) * knee(f, 6800., 3.),
                ]
            },
            vibrato: Vibrato {
                speed: 6.3,
                cents: 6.,
                tremolo: 0.04,
                shimmer: 0.06,
                delay: 0.28,
                grow: 0.3,
            },
            parts: &[(1., 0., 1., 0., 0.), (1., 5.5, 0.3, 0., 0.015)],
            body: [
                (288., 9., 0.7, -0.15),
                (485., 11., 1., 0.2),
                (575., 11., -0.9, -0.25),
                (790., 8., 0.8, 0.3),
                (1120., 6., -0.9, -0.35),
                (1700., 5., 0.7, 0.35),
                (2900., 2.4, 1.1, -0.2),
                (4100., 3., 0.8, 0.25),
            ],
            air: Air {
                level: 0.055,
                burst: 5.,
                fade: 0.022,
                ..BOW.air
            },
            ..BOW
        },
        // Two strings on a small drum of snakeskin, without a fingerboard:
        // vowel-like peaks, a wide vibrato and slides between the notes.
        _ => Voicing {
            level: SOLO,
            rise: 0.028,
            tail: 0.26,
            speak: 0.055,
            bright: (0.2, 1.05),
            hold: (0.95, 0.3),
            scoop: (-95., 0.05),
            slide: 0.115,
            swell: 0.32,
            sway: (4., 0.08),
            direct: 0.16,
            source: |k, f, _| {
                let skin = grain(f, 0.9, 0.2) / k;
                [
                    skin * knee(f, 1900., 2.6),
                    skin * k.powf(0.2) * knee(f, 4200., 3.4),
                ]
            },
            vibrato: Vibrato {
                speed: 6.1,
                cents: 33.,
                tremolo: 0.1,
                shimmer: 0.22,
                delay: 0.07,
                grow: 0.3,
            },
            body: [
                (415., 6., 0.7, -0.05),
                (760., 5., 1.4, 0.06),
                (1230., 6., -1.2, -0.1),
                (1750., 5., 0.6, 0.1),
                (2650., 4., -1.1, -0.12),
                (3900., 4., 0.5, 0.12),
                (5400., 4., -0.2, 0.),
                super::NONE,
            ],
            air: Air {
                level: 0.04,
                pulse: 0.8,
                ..BOW.air
            },
            ..BOW
        },
    }
}
