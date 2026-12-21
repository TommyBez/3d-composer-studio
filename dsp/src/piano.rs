use crate::math::{cents, sine, Modes, Noise};
use crate::{Note, Sound};

pub fn excite(n: &Note, strings: &mut Modes, impact: &mut Modes, bite: f32, noise: &mut Noise) {
    let bright = n.sound == Sound::House;
    let f0 = n.hz;
    // The tuning and bridge position belong to a key, not to an attack.
    // Small differences of hammer placement vary from one stroke to the next.
    let mut key = Noise(n.midi.wrapping_mul(3767529413) | 1);
    let unison = key.next();
    let position = 0.124 + 0.006 * key.next() + 0.002 * noise.next() + 0.011 * (1. - bite);
    let stiffness = (0.000063 + 0.000174 * (f0 / 407.).powi(2)).min(0.003);
    let pan = ((n.midi as f32 - 61.) * 0.011).clamp(-0.3, 0.3);
    let width = n.motion * if bright { 0.78 } else { 0.36 };
    let treble = (f0 / 680.).clamp(0.12, 2.1);
    let base = cents(0.66 * unison + (n.midi as f32 - 64.).clamp(-42., 42.) * 0.053) * f0;
    let partial = |k: f32| base * k * ((1. + stiffness * k * k) / (1. + stiffness)).sqrt();
    let spectrum = if bright {
        [
            0.88, 0.414, 0.361, 0.38, 0.391, 0.292, 0.245, 0.262, 0.219, 0.257, 0.21, 0.22, 0.224,
            0.162, 0.131, 0.148,
        ]
    } else {
        [
            1.17, 0.674, 0.252, 0.191, 0.185, 0.194, 0.177, 0.16, 0.153, 0.126, 0.12, 0.11, 0.089,
            0.084, 0.08, 0.074,
        ]
    };
    // The bridge couples different registers to the soundboard with
    // different efficiencies. Lower strings radiate more of their upper
    // modes, while the top register is increasingly fundamental-dominant.
    let low = (1. - f0 / 230.).clamp(0., 1.);
    let middle = 1. / (1. + ((f0 - 237.) / 111.).powi(2));
    let high = 1. / (1. + (f0 / 447.).powi(6));
    let contact_angle = |k: f32| sine(k * position * 0.5).abs();
    for (i, factor) in spectrum.iter().enumerate() {
        let k = (i + 1) as f32;
        let f = partial(k);
        let contact = contact_angle(k);
        let touch = if bright {
            (bite * 1.08).powf(0.85 * (k - 1.).sqrt()).min(1.63)
        } else {
            // Hammer contact time limits bandwidth in Hz. Describing
            // this per harmonic would make low notes unnaturally dull.
            let pressure = (0.44 + 0.67 * bite).min(1.32);
            pressure
                .powf((0.2 * (k - 1.) + f / 2140.).min(4.))
                .min(2.03)
        };
        let bridge = if bright {
            (1. - 0.36 / (1. + ((f - 305.) / 95.).powi(2))) / (1. + (f / 8400.).powi(2))
        } else {
            // Differing radiation efficiency of the bridge and board, with
            // more overtones left on the longer bass strings.
            let rolloff = 1. / (1. + (f / 4400.).powi(3));
            let scale = match i {
                0 => 1.13 - 0.30 * low - 0.44 * middle,
                1 => (0.75 + 0.54 * middle) * (0.21 + 0.79 * high),
                2 => 0.70 + 0.68 * low,
                _ => 1. + (k - 1.).min(5.) * 0.138 * low,
            };
            (1. + 0.34 * key.next()) * scale * rolloff
        };
        let coupling = if bright {
            0.39 + 0.61 * contact
        } else if i == 0 {
            0.68
        } else {
            (0.14 + 0.86 * contact) * (1. + 0.33 * (k / 7.).min(1.))
        };
        let amp = factor * coupling * touch * bridge;
        let lifetime = if bright {
            1.04 / (1. + 0.127 * k + (f / 2810.).powi(2))
        } else {
            (1.48 - 0.42 * treble) * (1. + 0.12 * key.next())
                / (1. + 0.065 * k + (f / 2250.).powi(2))
        };
        // Faster initial loss into the board, then the quieter, longer
        // horizontal component. Their slight detuning produces beating.
        let phase = 0.055 * noise.next() + 0.013 * k + 0.072 * key.next();
        let fast = if bright { 0.77 } else { 0.319 };
        let spread = if bright {
            2.84 + 1.5 * unison + 4.1 * n.motion
        } else {
            0.87 + 0.73 * unison + 2.35 * n.motion
        };
        strings.add(f, amp * 0.66, lifetime * fast, pan + width, phase);
        strings.add(
            f * cents(spread),
            amp * 0.284,
            lifetime * if bright { 1.52 } else { 1.14 },
            pan - width,
            phase * 0.87,
        );
        if i < 8 {
            strings.add(
                f * cents(-0.79 * spread),
                amp * 0.257,
                lifetime * if bright { 1.29 } else { 0.92 },
                pan - width,
                phase + 0.073,
            );
        }
    }

    // Hammer force also excites the low modes of the case on high keys.
    // The plate response is the same for all keys, with spatially varying
    // amplitude and phase. A few milliseconds are enough for the knock.
    for (j, hz) in [
        93., 122., 163., 194., 232., 285., 341., 418., 486., 578., 724., 947., 1219., 1780.,
    ]
    .iter()
    .enumerate()
    {
        let level = if bright {
            0.058
        } else {
            0.147 + 0.063 * treble
        };
        let decay = (0.053 - 0.00185 * j as f32) * (1. + 0.32 * key.next());
        let force = level * (0.45 + 0.61 * key.next().abs()) * bite;
        impact.add(
            *hz,
            force,
            decay,
            0.31 * key.next(),
            0.12 * noise.next() + 0.06 * j as f32,
        );
    }
    if bright {
        // The free lengths beyond the bridge and a second group of very
        // high stretched string modes have separate decay rates.
        for j in 0..10 {
            let freq = base * (6.73 + 1.195 * j as f32) * cents(key.next() * 19.);
            let strength = 0.063 * bite.powi(2) / (1. + (freq / 8600.).powi(3));
            impact.add(
                freq,
                strength,
                0.055 + 0.016 * key.next(),
                noise.next() * 0.7,
                noise.next(),
            );
        }
        for j in 17..=32 {
            let f = partial(j as f32);
            let strength =
                0.033 * bite.powi(2) * (1. + 0.23 * key.next()) / (1. + (f / 9250.).powi(3));
            impact.add(
                f,
                strength,
                0.21 + 0.019 * key.next(),
                0.61 * key.next(),
                noise.next(),
            );
        }
    } else {
        for j in 1..=26 {
            // Reserve room for the high modes of long wound strings.
            let k = if j < 12 {
                j as f32
            } else {
                17.0 + (j - 12) as f32
            };
            let f = partial(k) * cents(4. + key.next() * 12.);
            let lower = j < 12;
            let response = if lower {
                0.106
            } else {
                0.038 * contact_angle(k) * (1. + 0.96 * low)
            };
            let strength =
                response * bite.powi(2) * (1. + 0.46 * key.next()) / (1. + (f / 3280.).powi(3));
            let life = if lower { 0.067 } else { 0.24 } / (1. + (f / 3490.).powi(2));
            impact.add(f, strength, life, pan + key.next() * 0.4, noise.next());
        }
    }
}
