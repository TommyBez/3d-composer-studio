//! Single, double and free reeds. The bore decides which partials exist, the
//! holes where they stop, and the reed how nasal the voice is: its resonances
//! stay in place while the melody moves.
use super::{hump, knee, mix, Air, Cast, Formant, Vibrato, Voicing, ENSEMBLE, NONE, SOLO, WIND};
use crate::{Note, Sound};

const REED: Voicing = Voicing {
    level: SOLO,
    rise: 0.011,
    tail: 0.17,
    phase: 0.02,
    speak: 0.032,
    direct: 0.6,
    ..WIND
};

// A conical tube overblows at the octave and has every partial. The size of
// the horn moves the resonances; growl, breath and a scoop are the player's.
const SAX: Voicing = Voicing {
    rise: 0.012,
    tail: 0.2,
    bright: (0.05, 1.1),
    speak: 0.042,
    accent: (0.4, 0.06),
    hold: (0.88, 0.25),
    scoop: (-48., 0.03),
    slide: 0.022,
    sway: (3.5, 0.08),
    swell: 0.24,
    growl: 0.55,
    vibrato: Vibrato {
        speed: 5.1,
        cents: 15.,
        tremolo: 0.1,
        shimmer: 0.16,
        delay: 0.2,
        grow: 0.4,
    },
    air: Air {
        level: 0.032,
        burst: 4.,
        fade: 0.03,
        puff: 1.,
        pulse: 0.6,
        ..WIND.air
    },
    direct: 0.35,
    ..REED
};

fn even(k: f32) -> bool {
    (k as usize).is_multiple_of(2)
}

// Few resonances: the other four are never computed.
const fn four(body: [Formant; 4]) -> [Formant; 8] {
    let [a, b, c, d] = body;
    [a, b, c, d, NONE, NONE, NONE, NONE]
}

pub fn voicing(n: &Note) -> Voicing {
    match n.sound {
        // A cylinder closed by the reed: the even partials are missing in the
        // low register, and come back in the upper one and above the holes.
        Sound::Clarinet => Voicing {
            rise: 0.017,
            speak: 0.045,
            bright: (0.03, 0.95),
            accent: (0.12, 0.05),
            hold: (0.95, 0.3),
            scoop: (-8., 0.02),
            slide: 0.012,
            swell: 0.3,
            source: |k, f, hz| {
                let upper = 1. - knee(hz, 390., 7.);
                let hollow = if even(k) {
                    let near = mix(0.03, 0.3, upper);
                    near + (0.62 - near) * (1. - (-f / 2600.).exp())
                } else {
                    1.
                };
                [
                    hollow * k.powf(-0.8) * knee(f, 850., 2.8),
                    hollow * k.powf(-0.35) * knee(f, 1650., 2.7),
                ]
            },
            vibrato: Vibrato {
                speed: 4.6,
                cents: 2.5,
                tremolo: 0.05,
                shimmer: 0.06,
                delay: 0.3,
                grow: 0.5,
            },
            air: Air {
                level: 0.013,
                burst: 3.,
                ..REED.air
            },
            direct: 0.9,
            body: four([
                (1450., 3., 0.35, 0.12),
                (3100., 3.5, 0.3, -0.15),
                (240., 2., 0.15, -0.08),
                (720., 3., 0.12, 0.1),
            ]),
            ..REED
        },
        // A narrow cone and two small blades. The fundamental is weaker than
        // the partials around 1 and 3 kHz.
        Sound::Oboe => Voicing {
            rise: 0.009,
            speak: 0.025,
            bright: (0.2, 1.),
            scoop: (-12., 0.014),
            slide: 0.012,
            swell: 0.26,
            source: |_, f, _| {
                let low = 0.34 + 0.66 * (1. - knee(f, 760., 3.));
                [
                    low * knee(f, 1200., 3.4),
                    low * knee(f, 2700., 3.6) * hump(f, 1100., 0.4, 0.5),
                ]
            },
            vibrato: Vibrato {
                speed: 5.5,
                cents: 9.,
                tremolo: 0.14,
                shimmer: 0.18,
                delay: 0.16,
                grow: 0.35,
            },
            direct: 0.42,
            body: four([
                (1080., 3.2, 1., 0.08),
                (2950., 4.5, -0.9, -0.12),
                (4700., 4., 0.3, 0.12),
                (560., 3., 0.2, -0.06),
            ]),
            ..REED
        },
        // An oboe a fifth lower with a bulb for a bell: darker and closed.
        Sound::Englishhorn => Voicing {
            rise: 0.015,
            tail: 0.2,
            speak: 0.042,
            bright: (0.1, 0.9),
            scoop: (-16., 0.02),
            slide: 0.014,
            swell: 0.3,
            source: |_, f, _| {
                let low = 0.45 + 0.55 * (1. - knee(f, 560., 3.));
                [
                    low * knee(f, 820., 3.2),
                    low * knee(f, 1700., 3.3) * hump(f, 900., 0.45, 0.45),
                ]
            },
            vibrato: Vibrato {
                speed: 5.1,
                cents: 9.,
                tremolo: 0.13,
                shimmer: 0.15,
                delay: 0.18,
                grow: 0.4,
            },
            direct: 0.42,
            body: four([
                (640., 5., 0.8, -0.1),
                (950., 4., 1., 0.1),
                (2350., 4.5, -0.5, -0.12),
                (3700., 4., 0.15, 0.1),
            ]),
            ..REED
        },
        // Two and a half metres of folded wood that always say "o", whatever
        // the note. The low ones have almost no fundamental.
        Sound::Bassoon => Voicing {
            rise: 0.013,
            tail: 0.22,
            speak: 0.04,
            bright: (0.12, 0.95),
            accent: (0.3, 0.05),
            hold: (0.86, 0.2),
            scoop: (-18., 0.018),
            slide: 0.014,
            source: |_, f, _| {
                let low = 0.2 + 0.8 * (1. - knee(f, 330., 2.6));
                [
                    low * knee(f, 480., 2.8),
                    low * knee(f, 1150., 2.7) * hump(f, 480., 0.35, 0.8),
                ]
            },
            vibrato: Vibrato {
                speed: 4.9,
                cents: 8.,
                tremolo: 0.1,
                shimmer: 0.12,
                delay: 0.25,
                grow: 0.45,
            },
            air: Air {
                level: 0.014,
                pulse: 0.7,
                ..REED.air
            },
            direct: 0.42,
            body: four([
                (470., 4., 1.1, 0.08),
                (1180., 4.5, -0.7, -0.12),
                (2100., 4.5, 0.25, 0.12),
                (230., 2.5, 0.15, 0.),
            ]),
            ..REED
        },
        Sound::Soprano => Voicing {
            growl: 0.35,
            source: |_, f, hz| {
                let low = 0.7 + 0.3 * (1. - knee(f, 700., 2.));
                let soft = mix(1.7, 2.6, knee(hz, 500., 2.));
                [low * knee(f, 1300., soft + 0.6), low * knee(f, 3100., 3.)]
            },
            body: four([
                (1330., 3., 0.7, 0.08),
                (2850., 3.5, 0.6, -0.12),
                (740., 3., 0.35, -0.06),
                (4600., 4., 0.25, 0.12),
            ]),
            ..SAX
        },
        Sound::Alto => Voicing {
            source: |_, f, _| {
                let low = 0.6 + 0.4 * (1. - knee(f, 480., 2.));
                [
                    low * knee(f, 850., 2.7),
                    low * knee(f, 2300., 2.6) * hump(f, 1700., 0.5, 0.4),
                ]
            },
            body: four([
                (820., 3.2, 0.8, 0.08),
                (1560., 3.5, 0.55, -0.12),
                (3250., 3.5, 0.5, 0.14),
                (430., 3., 0.35, -0.06),
            ]),
            ..SAX
        },
        // The breath is audible under the low notes, the reed over the high.
        Sound::Tenor => Voicing {
            rise: 0.015,
            tail: 0.23,
            speak: 0.052,
            scoop: (-66., 0.038),
            slide: 0.03,
            growl: 0.75,
            source: |_, f, _| {
                let low = 0.55 + 0.45 * (1. - knee(f, 330., 2.));
                [
                    low * knee(f, 600., 2.4),
                    low * knee(f, 1700., 2.4) * hump(f, 1250., 0.5, 0.35),
                ]
            },
            vibrato: Vibrato {
                speed: 4.8,
                cents: 18.,
                tremolo: 0.12,
                shimmer: 0.18,
                delay: 0.22,
                grow: 0.45,
            },
            air: Air {
                level: 0.055,
                burst: 3.5,
                fade: 0.04,
                puff: 1.3,
                bands: [
                    (520., 0.8, 0.6),
                    (1500., 0.9, 0.8),
                    (3400., 0.9, 0.6),
                    (6500., 0.9, 0.3),
                ],
                ..SAX.air
            },
            body: four([
                (560., 3.2, 0.8, 0.07),
                (1180., 3.5, 0.6, -0.12),
                (2650., 3.5, 0.5, 0.14),
                (300., 3., 0.35, -0.05),
            ]),
            ..SAX
        },
        Sound::Baritone => Voicing {
            level: SOLO * 1.1,
            rise: 0.014,
            tail: 0.22,
            speak: 0.05,
            accent: (0.5, 0.07),
            hold: (0.8, 0.22),
            scoop: (-44., 0.034),
            growl: 0.6,
            source: |_, f, _| {
                let low = 0.4 + 0.6 * (1. - knee(f, 210., 2.));
                [
                    low * knee(f, 430., 2.2),
                    low * knee(f, 1350., 2.2) * hump(f, 850., 0.6, 0.45),
                ]
            },
            vibrato: Vibrato {
                speed: 4.6,
                cents: 10.,
                tremolo: 0.08,
                shimmer: 0.12,
                delay: 0.28,
                grow: 0.45,
            },
            air: Air {
                level: 0.036,
                pulse: 0.9,
                bands: [
                    (380., 0.8, 0.6),
                    (1100., 0.9, 0.8),
                    (2600., 0.9, 0.6),
                    (5500., 0.9, 0.3),
                ],
                ..SAX.air
            },
            body: four([
                (355., 3.2, 0.8, 0.05),
                (860., 3.5, 0.7, -0.1),
                (1950., 3.5, 0.5, 0.14),
                (190., 3., 0.3, 0.),
            ]),
            ..SAX
        },
        // Apricot wood and a very wide reed: a cylinder, but played so softly
        // that it sings with a closed mouth. Every note is bent into place.
        Sound::Duduk => Voicing {
            rise: 0.034,
            tail: 0.3,
            speak: 0.09,
            bright: (0., 0.8),
            accent: (0.1, 0.06),
            hold: (0.96, 0.4),
            scoop: (-85., 0.06),
            slide: 0.095,
            sway: (5., 0.1),
            swell: 0.42,
            source: |k, f, _| {
                let hollow = if even(k) { 0.4 } else { 1. };
                [
                    hollow * k.powf(-0.7) * knee(f, 620., 3.),
                    hollow * k.powf(-0.25) * knee(f, 1150., 3.),
                ]
            },
            vibrato: Vibrato {
                speed: 4.7,
                cents: 27.,
                tremolo: 0.16,
                shimmer: 0.24,
                delay: 0.26,
                grow: 0.7,
            },
            air: Air {
                level: 0.045,
                burst: 2.5,
                fade: 0.06,
                puff: 1.2,
                pulse: 0.5,
                bands: [
                    (480., 1., 0.9),
                    (1150., 1.1, 0.8),
                    (2600., 0.9, 0.4),
                    (5000., 0.9, 0.15),
                ],
            },
            direct: 0.45,
            body: four([
                (480., 3.5, 0.9, 0.06),
                (1120., 4.5, 0.6, -0.1),
                (2500., 4., 0.15, 0.1),
                (260., 3., 0.3, -0.04),
            ]),
            ..REED
        },
        // The bag never stops: no dynamics and no tongue. A grace note cuts
        // each one, and a second reed beats slowly against the first.
        Sound::Bagpipe => Voicing {
            level: SOLO * 0.92,
            rise: 0.004,
            tail: 0.09,
            speak: 0.008,
            bright: (0.55, 1.05),
            accent: (0., 0.05),
            hold: (1., 0.3),
            scoop: (0., 0.02),
            grace: 5.,
            slide: 0.006,
            sway: (1.6, 0.025),
            swell: 0.,
            source: |k, f, _| {
                let low = 0.24 + 0.76 * (1. - knee(f, 950., 3.));
                [
                    low * knee(f, 2600., 2.8),
                    low * knee(f, 4600., 3.) * if even(k) { 1.15 } else { 1. },
                ]
            },
            vibrato: Vibrato {
                speed: 5.6,
                cents: 3.,
                tremolo: 0.03,
                shimmer: 0.08,
                delay: 0.3,
                grow: 0.4,
            },
            parts: &[(1., 0., 1., 0., 0.), (1., 4.5, 0.6, 0., 0.)],
            air: Air {
                level: 0.016,
                burst: 0.,
                puff: 0.,
                pulse: 0.8,
                ..REED.air
            },
            direct: 0.4,
            body: four([
                (930., 4., 0.8, 0.1),
                (1750., 4.5, 1., -0.14),
                (3300., 4.5, -0.8, 0.16),
                (5400., 4., 0.3, -0.12),
            ]),
            ..REED
        },
        // Draw reeds bent from below, and two hands that open and close in
        // front of them: the vibrato is of colour more than of pitch.
        Sound::Harmonica => Voicing {
            rise: 0.012,
            tail: 0.15,
            speak: 0.03,
            bright: (0.2, 1.1),
            accent: (0.35, 0.05),
            hold: (0.9, 0.25),
            scoop: (-92., 0.042),
            slide: 0.05,
            sway: (3., 0.09),
            swell: 0.26,
            growl: 0.3,
            source: |k, f, _| {
                let hollow = if even(k) { 0.72 } else { 1. };
                let low = 0.5 + 0.5 * (1. - knee(f, 800., 2.));
                [
                    hollow * low * knee(f, 1700., 2.4),
                    hollow * low * knee(f, 3700., 2.6),
                ]
            },
            vibrato: Vibrato {
                speed: 5.4,
                cents: 11.,
                tremolo: 0.26,
                shimmer: 0.42,
                delay: 0.12,
                grow: 0.35,
            },
            air: Air {
                level: 0.045,
                burst: 3.,
                fade: 0.035,
                puff: 1.,
                pulse: 0.8,
                ..REED.air
            },
            direct: 0.4,
            body: four([
                (1250., 2.6, 0.8, 0.08),
                (2350., 3.2, 0.9, -0.12),
                (3900., 3.5, 0.4, 0.14),
                (620., 3., 0.35, -0.06),
            ]),
            ..REED
        },
        // One plate of reeds in a plastic box, blown through a short pipe.
        Sound::Melodica => Voicing {
            level: ENSEMBLE * 1.2,
            rise: 0.014,
            tail: 0.12,
            speak: 0.036,
            bright: (0.15, 0.85),
            accent: (0.15, 0.04),
            hold: (0.94, 0.3),
            scoop: (-26., 0.02),
            slide: 0.004,
            swell: 0.12,
            source: |k, f, _| {
                let hollow = if even(k) { 0.5 } else { 1. };
                [
                    hollow * k.powf(-0.4) * knee(f, 1500., 2.4),
                    hollow * k.powf(-0.1) * knee(f, 2900., 2.6),
                ]
            },
            vibrato: Vibrato {
                speed: 4.9,
                cents: 3.,
                tremolo: 0.17,
                shimmer: 0.14,
                delay: 0.25,
                grow: 0.45,
            },
            air: Air {
                level: 0.02,
                burst: 5.,
                fade: 0.012,
                ..REED.air
            },
            direct: 0.55,
            body: four([
                (780., 5., 0.7, 0.05),
                (1650., 6., 0.6, -0.1),
                (2900., 6., -0.5, 0.12),
                (430., 5., 0.4, -0.05),
            ]),
            ..REED
        },
        // Three reeds for a key: one in tune, one sharp for the musette, one
        // an octave below. Their beating is wider for the higher notes.
        Sound::Accordion => Voicing {
            level: ENSEMBLE,
            rise: 0.013,
            tail: 0.14,
            speak: 0.028,
            bright: (0.2, 0.95),
            accent: (0.16, 0.05),
            hold: (0.94, 0.3),
            scoop: (-7., 0.02),
            slide: 0.004,
            swell: 0.2,
            sway: (1.2, 0.045),
            cast: Cast::Section,
            parts: &[
                (1., 0., 1., -0.3, 0.),
                (1., 12.5, 0.8, 0.45, 0.),
                (0.5, 1.5, 0.4, 0., 0.004),
            ],
            source: |k, f, _| {
                let low = 0.6 + 0.4 * (1. - knee(f, 600., 2.));
                [
                    low * k.powf(-0.35) * knee(f, 1900., 2.4),
                    low * k.powf(-0.1) * knee(f, 3700., 2.7),
                ]
            },
            vibrato: Vibrato {
                speed: 4.4,
                cents: 0.8,
                tremolo: 0.07,
                shimmer: 0.06,
                delay: 0.3,
                grow: 0.5,
            },
            air: Air {
                level: 0.014,
                burst: 9.,
                fade: 0.009,
                puff: 1.5,
                ..REED.air
            },
            direct: 0.55,
            body: four([
                (640., 3.5, 0.45, 0.),
                (1350., 3.5, 0.5, 0.),
                (2700., 4., -0.5, 0.),
                (4300., 4., 0.25, 0.),
            ]),
            ..REED
        },
        // Two reeds exactly an octave apart, on zinc plates in a square box:
        // dry, sharp at the attack, then carried by the bellows.
        _ => Voicing {
            level: ENSEMBLE * 1.1,
            rise: 0.005,
            tail: 0.12,
            speak: 0.014,
            bright: (0.08, 1.),
            accent: (0.65, 0.06),
            hold: (0.7, 0.16),
            scoop: (-5., 0.02),
            slide: 0.004,
            swell: 0.42,
            sway: (1., 0.05),
            cast: Cast::Section,
            parts: &[(1., 0., 1., -0.22, 0.), (2., 0., 0.42, 0.3, 0.)],
            source: |k, f, _| {
                let low = 0.45 + 0.55 * (1. - knee(f, 420., 2.));
                [
                    low * k.powf(-0.4) * knee(f, 1100., 2.4),
                    low * k.powf(-0.15) * knee(f, 2500., 2.5),
                ]
            },
            vibrato: Vibrato {
                speed: 5.,
                cents: 0.8,
                tremolo: 0.06,
                shimmer: 0.1,
                delay: 0.3,
                grow: 0.5,
            },
            air: Air {
                level: 0.012,
                burst: 14.,
                fade: 0.007,
                puff: 1.5,
                ..REED.air
            },
            direct: 0.45,
            body: four([
                (510., 4., 0.75, 0.),
                (980., 4.5, 0.7, 0.),
                (2150., 4.5, -0.5, 0.),
                (3400., 4., 0.2, 0.),
            ]),
            ..REED
        },
    }
}
