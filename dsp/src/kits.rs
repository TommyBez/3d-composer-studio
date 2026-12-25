//! Drum kits of different rooms and decades. Every kit answers the whole
//! General MIDI map of the studio with its own circuit, sampler or shells.
use crate::math::Chunk;
use crate::strike::{Color, Color::*, Lane, Strike};
use crate::{Driver, Note, Sound};

pub(crate) struct Kits(Strike);

// The hits in the order of the levels below, and where other keys land.
const HITS: [u32; 14] = [36, 37, 38, 39, 41, 45, 48, 42, 44, 46, 49, 51, 53, 56];
fn hit(key: u32) -> u32 {
    match key {
        k if HITS.contains(&k) => k,
        0..=35 => 36,
        40 => 38,
        43 | 47 | 64 | 66 => 45,
        50 | 60..=63 | 65 => 48,
        54 | 69 | 70 | 80..=83 => 42,
        52 | 55 | 57 => 49,
        59 => 51,
        67 | 68 => 56,
        _ => 37,
    }
}

// Measured so that every lane sits where the two original kits have it. Their
// zeros are the lanes that kit.rs still plays.
#[rustfmt::skip]
fn levels(sound: Sound) -> [f32; 14] {
    use Sound::*;
    match sound {
        Acoustic => [0., 0., 0., 0.689, 0., 0., 0., 0., 0., 0., 0., 0.291, 0.142, 0.35],
        Machine => [0., 0., 0., 0.651, 0., 0., 0., 0., 0., 0., 0., 0.237, 0.169, 0.0643],
        Tr808 => [0.48, 0.425, 0.705, 0.687, 0.461, 0.449, 0.45, 0.283, 0.151, 0.12, 0.23, 0.167, 0.0825, 0.0571],
        Tr909 => [0.37, 0.583, 0.748, 0.812, 0.351, 0.352, 0.356, 0.193, 0.146, 0.0998, 0.288, 0.18, 0.144, 0.131],
        Linn => [0.606, 0.618, 0.573, 0.894, 0.449, 0.442, 0.445, 0.284, 0.217, 0.162, 0.421, 0.188, 0.165, 0.448],
        Electro => [0.414, 0.486, 0.66, 0.587, 0.297, 0.305, 0.297, 0.245, 0.132, 0.106, 0.34, 0.138, 0.0678, 0.151],
        Trapkit => [0.319, 0.571, 0.888, 0.705, 0.275, 0.261, 0.253, 0.337, 0.222, 0.117, 0.307, 0.196, 0.152, 0.087],
        Dusty => [0.455, 0.567, 0.819, 1.05, 0.602, 0.587, 0.602, 0.29, 0.226, 0.18, 0.586, 0.244, 0.177, 0.429],
        Rock => [0.348, 0.419, 0.457, 0.786, 0.422, 0.473, 0.443, 0.412, 0.35, 0.224, 0.551, 0.175, 0.13, 0.356],
        Brushes => [0.342, 0.694, 0.826, 0.655, 0.524, 0.516, 0.512, 0.449, 0.345, 0.21, 0.558, 0.325, 0.212, 0.593],
        Jazz => [0.32, 0.476, 0.582, 0.78, 0.439, 0.438, 0.437, 0.531, 0.446, 0.278, 0.501, 0.172, 0.135, 0.403],
        Orchestral => [0.309, 0.593, 0.852, 0.796, 0.399, 0.434, 0.427, 0.195, 0.154, 0.107, 0.225, 0.217, 0.127, 0.288],
        _ => [0.253, 0.153, 0.292, 0.41, 0.308, 0.296, 0.293, 0.0916, 0.0621, 0.047, 0.125, 0.0917, 0.0788, 0.183],
    }
}

// The first resonance and the size of the three toms, low to high.
fn tom(key: u32, pitches: [f32; 3]) -> (f32, f32, f32) {
    let i = [41, 45, 48].iter().position(|k| *k == key).unwrap_or(0);
    (pitches[i], [1., 0.82, 0.66][i], [0.26, 0.02, -0.22][i])
}

impl Kits {
    pub fn play(n: &Note) -> (Driver, f32, f32, f32) {
        use Sound::*;
        let electronic = !matches!(
            n.sound,
            Acoustic | Rock | Brushes | Jazz | Orchestral | Industrial
        );
        let mut s = Strike::new(n, electronic);
        let key = hit(n.midi);
        let recipe = match n.sound {
            Acoustic => acoustic,
            Machine => machine,
            Tr808 => tr808,
            Tr909 => tr909,
            Linn => linn,
            Electro => electro,
            Trapkit => trap,
            Dusty => dusty,
            Rock => rock,
            Brushes => brushes,
            Jazz => jazz,
            Orchestral => orchestral,
            _ => industrial,
        };
        recipe(&mut s, key);
        let level = levels(n.sound)[HITS.iter().position(|k| *k == key).unwrap_or(0)];
        let (model, tail) = s.close();
        let rise = if n.sound == Brushes { 0.0012 } else { 0.0004 };
        (Driver::Kits(Self(model)), rise, tail, level * n.v)
    }
    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        self.0.render(left, right)
    }
}

// The few milliseconds of a stick or a beater under a sound that lasts for
// seconds. An envelope left to fade that long turns into denormal numbers, a
// hundred times slower: this one stops 70 dB down and leaves with the others.
fn tap(s: &mut Strike, color: Color, level: f32, seconds: f32) -> Lane<'_> {
    s.hiss(color, level, seconds)
        .again(8. * seconds, 0., 25. * seconds)
}

// A plate of bronze has hundreds of modes. The strongest ring by themselves;
// the crowd between them is noise in registers of up to two octaves, as loud
// as the partials there and dying at their pace, so that none is left to
// whistle alone. It takes one of the four noises for each register.
fn cymbal(
    s: &mut Strike,
    metal: u32,
    count: u32,
    range: (f32, f32),
    level: f32,
    decay: (f32, f32),
    slope: f32,
) {
    s.plate(metal, count, range, 0.6 * level, decay, slope);
    let octaves = (range.1 / range.0).log2();
    let registers = (octaves / 2.).ceil() as u32;
    let size = octaves / registers as f32;
    // Force and touch brighten the crowd exactly as they do the partials, in
    // place of what the touch does to a noise.
    let tilt = 1.5 * (s.touch - 0.5) + 0.7 * (s.v - 0.8);
    let rms =
        0.8 * level * (0.23 * count as f32 / registers as f32).sqrt() / (0.72 + 0.56 * s.touch);
    for i in 0..registers {
        let low = range.0 * (size * i as f32).exp2();
        let hz = low * (0.5 * size).exp2();
        let color = if i + 1 < registers {
            Band(hz, 1.4 / size)
        } else {
            High(low, 0.7)
        };
        let time = decay.0 * (decay.1 / decay.0).powf((i as f32 + 0.5) / registers as f32);
        let bright = (hz / 3000.).powf(slope) * (hz / 1800.).max(0.25).powf(tilt);
        s.hiss(color, rms * bright, time).wide(0.35);
    }
}

// The lanes the original acoustic kit did not have. The others stay in kit.rs.
fn acoustic(s: &mut Strike, key: u32) {
    match key {
        // Four people in a room, never quite together.
        39 => {
            s.hiss(Band(1250., 1.1), 0.3, 0.006)
                .wide(0.3)
                .again(0.007, 0.24, 0.005)
                .again(0.016, 0.3, 0.007)
                .again(0.024, 0.2, 0.012);
            s.hiss(Band(2900., 1.4), 0.12, 0.004)
                .wide(0.4)
                .again(0.009, 0.12, 0.004)
                .again(0.017, 0.1, 0.01);
            s.hiss(Band(1000., 0.6), 0.035, 0.07).rise(0.012).wide(0.8);
        }
        51 => {
            cymbal(s, 51, 26, (380., 12500.), 0.05, (0.62, 0.17), 0.1);
            s.modes(
                0.1,
                0.24,
                &[(2840., 1., 1.), (3790., 0.8, 0.8), (5120., 0.7, 0.6)],
            );
            tap(s, Band(5200., 1.), 0.2, 0.004);
            s.pan = 0.2;
        }
        53 => {
            s.modes(
                0.34,
                0.42,
                &[
                    (742., 0.55, 1.),
                    (1130., 0.5, 0.85),
                    (1874., 0.9, 0.8),
                    (2650., 0.7, 0.6),
                    (3920., 0.55, 0.45),
                    (5630., 0.4, 0.3),
                ],
            );
            cymbal(s, 51, 16, (380., 12500.), 0.03, (0.5, 0.15), 0.1);
            tap(s, Band(5000., 1.), 0.16, 0.003);
            s.pan = 0.2;
        }
        _ => {
            s.modes(
                0.5,
                0.06,
                &[
                    (563., 1., 1.),
                    (838., 0.95, 0.9),
                    (1490., 0.4, 0.5),
                    (2260., 0.5, 0.45),
                    (3370., 0.34, 0.35),
                    (4680., 0.2, 0.25),
                ],
            );
            s.hiss(Band(2600., 0.9), 0.3, 0.0025);
            s.pan = 0.12;
        }
    }
}

fn machine(s: &mut Strike, key: u32) {
    match key {
        39 => {
            s.hiss(Band(1180., 1.9), 0.3, 0.003)
                .again(0.0095, 0.3, 0.003)
                .again(0.019, 0.34, 0.034);
            s.hiss(High(2300., 0.8), 0.03, 0.05).wide(0.5);
            s.drive = 1.7;
        }
        51 => {
            s.squares(&[(411., 1.), (577., 1.), (729., 1.), (1009., 1.), (1361., 1.)]);
            s.hiss(Band(6100., 2.4), 0.12, 0.2).metal().wide(0.3);
            s.hiss(High(8800., 0.8), 0.2, 0.07).metal();
            s.hiss(High(7000., 0.7), 0.03, 0.12).wide(0.5);
        }
        53 => {
            s.modes(
                0.4,
                0.2,
                &[(1310., 1., 1.), (2093., 0.8, 0.8), (3470., 0.6, 0.6)],
            );
            s.hiss(High(6000., 0.7), 0.06, 0.02);
        }
        _ => {
            s.squares(&[(587., 1.), (881., 0.9)]);
            s.hiss(Band(1100., 1.2), 0.3, 0.016)
                .metal()
                .again(0.001, 0.12, 0.075);
        }
    }
}

// Six squares, bridged-T resonators and one noise: the circuit of 1980.
const SIX: [(f32, f32); 6] = [
    (205.3, 1.),
    (304.4, 1.),
    (369.6, 1.),
    (522.7, 1.),
    (540., 1.),
    (800., 1.),
];
fn tr808(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.drum(48.5, 1., 0.27).fall(1.25, 0.0055).fall(0.14, 0.075);
            s.hiss(Low(1900., 0.7), 0.1, 0.0016);
        }
        37 => {
            s.modes(0.7, 0.0062, &[(1667., 1., 1.), (455., 0.75, 1.2)]);
            s.hiss(High(3000., 0.8), 0.05, 0.002);
            s.drive = 2.2;
        }
        38 => {
            s.drum(178., 0.62, 0.036).fall(0.22, 0.007);
            s.drum(331., 0.34, 0.024).fall(0.12, 0.007);
            s.hiss(High(1900., 0.8), 0.17 + 0.1 * s.touch, 0.052);
            s.drive = 1.4;
        }
        39 => {
            s.hiss(Band(1020., 2.1), 0.34, 0.0042)
                .again(0.0105, 0.3, 0.0042)
                .again(0.021, 0.3, 0.004)
                .again(0.031, 0.26, 0.018);
            s.hiss(Band(1080., 1.2), 0., 0.02)
                .again(0.031, 0.085, 0.085)
                .wide(0.15);
            s.drive = 1.7;
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [84., 124., 170.]);
            s.drum(hz, 1., 0.135 * size).fall(0.34, 0.021);
            s.hiss(Low(900., 0.7), 0.035, 0.075 * size);
            s.pan = pan;
        }
        56 => {
            s.squares(&[(540., 1.), (800., 1.)]);
            s.hiss(Band(1250., 1.), 0.34, 0.011)
                .metal()
                .again(0.001, 0.17, 0.095);
        }
        51 => {
            // The machine had no ride: the cymbal with a tight lower band.
            s.squares(&SIX);
            s.hiss(Band(3440., 3.4), 0.12, 0.2).metal().wide(0.2);
            s.hiss(High(8200., 0.9), 0.24, 0.045).metal();
        }
        53 => {
            s.squares(&[(540., 1.), (800., 1.), (369.6, 0.3), (1080., 0.6)]);
            s.hiss(Band(3440., 3.), 0.3, 0.17).metal();
            s.hiss(Band(1600., 1.5), 0.12, 0.1).metal();
        }
        49 => {
            s.squares(&SIX);
            s.hiss(Band(3440., 1.6), 0.12, 0.36).metal().wide(0.25);
            s.hiss(High(7100., 0.9), 0.2, 0.13)
                .metal()
                .again(0.001, 0.1, 0.4);
            s.hiss(High(10500., 0.8), 0.14, 0.05).metal();
        }
        _ => {
            s.squares(&SIX);
            let (level, time) = match key {
                42 => (0.03, 0.0155),
                44 => (0.065, 0.034),
                _ => (0.045, 0.15),
            };
            // The original filters the squares twice: nothing hums below.
            s.hiss(High(8300., 1.), 0.3, time).metal().wide(0.1);
            s.hiss(High(7100., 2.2), level, time * 1.15).metal();
        }
    }
}

// A triangle bent hard by its envelope, and cymbals read from small ROMs.
fn tr909(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.drum(50., 1., 0.155)
                .fall(3.4, 0.0105)
                .fall(0.62, 0.036)
                .grit(0.28);
            s.hiss(Low(4200., 0.7), 0.16, 0.0028);
            s.drive = 1.5;
        }
        37 => {
            s.modes(
                0.6,
                0.0066,
                &[(506., 0.6, 1.), (1012., 0.9, 1.), (2260., 0.7, 0.7)],
            );
            s.hiss(High(5200., 0.8), 0.06, 0.002);
            s.drive = 1.8;
        }
        38 => {
            s.drum(161., 0.74, 0.045).fall(1.1, 0.0085).grit(0.2);
            s.drum(228., 0.36, 0.034).fall(0.9, 0.0085).grit(0.2);
            s.hiss(Low(7200., 0.7), 0.15, 0.032);
            s.hiss(High(3300., 0.8), 0.13 + 0.09 * s.touch, 0.085);
            s.drive = 1.2;
        }
        39 => {
            s.hiss(Band(1260., 1.6), 0.36, 0.0036)
                .again(0.0112, 0.32, 0.0036)
                .again(0.0215, 0.32, 0.0036)
                .again(0.0318, 0.26, 0.011);
            s.hiss(High(1700., 0.7), 0.05, 0.006)
                .again(0.031, 0.045, 0.062)
                .wide(0.35);
            s.drive = 1.7;
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [93., 131., 184.]);
            s.drum(hz, 1., 0.15 * size).fall(0.75, 0.027).grit(0.25);
            s.drum(hz * 1.5, 0.34, 0.085 * size)
                .fall(0.75, 0.027)
                .grit(0.25);
            s.drum(hz * 2.77, 0.16, 0.05 * size).fall(0.75, 0.027);
            s.hiss(Low(3000., 0.7), 0.09, 0.007);
            s.pan = pan;
        }
        56 => {
            s.squares(&[(562., 1.), (845., 0.8)]);
            s.hiss(Band(1900., 1.3), 0.3, 0.013)
                .metal()
                .again(0.001, 0.13, 0.06);
            s.sampler(7., 32000.);
        }
        49 => {
            cymbal(s, 909, 30, (480., 14500.), 0.055, (0.5, 0.24), 0.35);
            s.hiss(High(5600., 0.7), 0.16, 0.05)
                .wide(0.4)
                .again(0.001, 0.07, 0.4);
            s.sampler(7., 34000.);
        }
        51 => {
            cymbal(s, 910, 26, (700., 14000.), 0.05, (0.42, 0.26), 0.2);
            s.modes(0.2, 0.2, &[(3260., 1., 1.), (4870., 0.8, 0.9)]);
            s.hiss(High(7600., 0.7), 0.1, 0.012)
                .wide(0.3)
                .again(0.001, 0.028, 0.3);
            s.sampler(7., 34000.);
        }
        53 => {
            s.modes(
                0.35,
                0.3,
                &[
                    (990., 0.6, 1.),
                    (1630., 1., 0.9),
                    (2790., 0.9, 0.7),
                    (4870., 0.7, 0.5),
                ],
            );
            s.hiss(High(7600., 0.7), 0.06, 0.02);
            s.sampler(7., 34000.);
        }
        _ => {
            let time = match key {
                42 => 0.021,
                44 => 0.036,
                _ => 0.17,
            };
            let low = if key == 44 { 2900. } else { 3900. };
            cymbal(s, 908, 22, (low, 16500.), 0.08, (time * 1.3, time), 0.5);
            s.hiss(High(8200., 0.8), 0.13, time).wide(0.12);
            tap(s, Band(4800., 1.), 0.09, 0.003);
            s.sampler(6.5, 36000.);
        }
    }
}

// Tight samples of real drums, printed through a gated plate.
fn linn(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.drum(61., 1., 0.066).fall(1.5, 0.0095).fall(0.2, 0.04);
            s.mode(118., 0.3, 0.035, 0.);
            s.hiss(Band(3400., 1.1), 0.17, 0.0045);
            s.hiss(Band(230., 0.6), 0.06, 0.4)
                .rise(0.006)
                .wide(0.5)
                .cut(0.125);
        }
        37 => {
            s.modes(
                0.5,
                0.011,
                &[(1080., 1., 1.), (1730., 0.8, 0.8), (3120., 0.5, 0.6)],
            );
            s.hiss(Band(1700., 0.8), 0.05, 0.5).wide(0.5).cut(0.1);
        }
        38 => {
            s.drum(196., 0.75, 0.042).fall(0.34, 0.011);
            s.modes(
                0.26,
                0.036,
                &[(388., 1., 1.), (612., 0.7, 0.8), (1105., 0.5, 0.5)],
            );
            s.hiss(Band(3300., 0.6), 0.24, 0.026);
            // The plate stays at one level until the gate shuts.
            s.hiss(Band(1900., 0.42), 0.15, 0.75)
                .rise(0.005)
                .wide(0.75)
                .cut(0.185);
            s.drive = 1.2;
        }
        39 => {
            s.hiss(Band(1450., 1.1), 0.3, 0.005)
                .again(0.008, 0.26, 0.004)
                .again(0.0155, 0.32, 0.008);
            s.hiss(Band(1700., 0.6), 0.1, 0.6)
                .rise(0.008)
                .wide(0.7)
                .cut(0.16);
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [78., 109., 152.]);
            s.drum(hz, 1., 0.12 * size).fall(0.42, 0.055);
            s.modes(
                0.24,
                0.07 * size,
                &[(hz * 1.62, 1., 1.), (hz * 2.4, 0.6, 0.7)],
            );
            s.hiss(Band(2700., 0.8), 0.13, 0.006);
            s.hiss(Band(450., 0.5), 0.1, 0.8)
                .rise(0.008)
                .wide(0.7)
                .cut(0.23);
            s.pan = pan;
        }
        56 => {
            s.modes(
                0.45,
                0.05,
                &[
                    (610., 0.9, 1.),
                    (912., 1., 1.),
                    (2410., 0.4, 0.5),
                    (3830., 0.25, 0.4),
                ],
            );
            s.hiss(Band(3000., 1.), 0.12, 0.003);
            s.sampler(7.5, 28000.);
        }
        49 => {
            cymbal(s, 82, 32, (420., 12500.), 0.05, (0.42, 0.22), 0.4);
            s.hiss(High(4600., 0.7), 0.13, 0.32).rise(0.003).wide(0.5);
            s.sampler(7.5, 28000.);
        }
        51 => {
            cymbal(s, 83, 24, (600., 12000.), 0.042, (0.34, 0.2), 0.6);
            s.modes(
                0.24,
                0.16,
                &[(2480., 0.8, 1.), (3560., 1., 0.9), (5480., 0.7, 0.7)],
            );
            tap(s, High(6000., 0.7), 0.12, 0.007);
            s.sampler(7.5, 28000.);
        }
        53 => {
            s.modes(
                0.35,
                0.2,
                &[
                    (865., 0.8, 1.),
                    (1395., 0.8, 0.9),
                    (2480., 1., 0.8),
                    (4310., 0.7, 0.5),
                ],
            );
            s.hiss(High(5000., 0.7), 0.1, 0.005);
            s.sampler(7.5, 28000.);
        }
        _ => {
            let time = match key {
                42 => 0.019,
                44 => 0.028,
                _ => 0.125,
            };
            cymbal(s, 84, 18, (2900., 12500.), 0.07, (time * 1.5, time), 0.3);
            s.hiss(High(6800., 0.8), 0.15, time).wide(0.1);
            tap(
                s,
                Band(3600., 1.),
                if key == 44 { 0.16 } else { 0.07 },
                0.004,
            );
            s.sampler(7.5, 28000.);
        }
    }
}

// Hexagonal pads: every drum is an oscillator that dives, every metal a ring
// modulator.
fn electro(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.drum(52., 1., 0.12)
                .fall(5.5, 0.016)
                .fall(0.5, 0.05)
                .grit(0.45);
            s.hiss(Low(1500., 1.), 0.12, 0.006);
        }
        37 => {
            s.drum(820., 0.8, 0.011).fall(1.3, 0.0035).grit(0.4);
            s.hiss(Band(2600., 2.), 0.12, 0.004);
        }
        38 => {
            s.drum(186., 0.58, 0.066).fall(0.75, 0.03).grit(0.3);
            s.hiss(Band(3000., 0.7), 0.31, 0.055);
            s.hiss(Low(1700., 1.2), 0.11, 0.11);
        }
        39 => {
            s.hiss(Band(1700., 1.2), 0.34, 0.0028)
                .again(0.0075, 0.3, 0.0028)
                .again(0.015, 0.36, 0.026);
            s.ringing(&[(713., 1.), (0., 0.), (0., 0.), (0., 0.), (1207., 1.)]);
            s.hiss(Band(2200., 1.5), 0.06, 0.03).metal();
            s.drive = 1.6;
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [66., 98., 146.]);
            s.drum(hz, 1., 0.21 * size).fall(1.9, 0.075).grit(0.35);
            s.hiss(Low(2600., 0.9), 0.08, 0.045 * size);
            s.pan = pan * 1.5;
        }
        56 => {
            // The bell of an early digital box: two narrow pulses, no body.
            s.ringing(&[(661., 1.), (0., 0.), (0., 0.), (0., 0.), (241., 1.)]);
            s.hiss(Band(1750., 1.4), 0.3, 0.014)
                .metal()
                .again(0.001, 0.12, 0.05);
        }
        49 => {
            s.ringing(&[
                (317., 1.),
                (463., 1.),
                (0., 0.),
                (0., 0.),
                (1031., 1.),
                (1483., 1.),
            ]);
            s.hiss(High(5200., 0.8), 0.13, 0.3).metal().wide(0.4);
            s.hiss(High(6400., 0.7), 0.14, 0.14).wide(0.5);
        }
        51 | 53 => {
            let bell = key == 53;
            s.ringing(&[
                (433., 1.),
                (0., 0.),
                (0., 0.),
                (0., 0.),
                (1217., 1.),
                (1823., 0.6),
            ]);
            let color = if bell {
                Band(2300., 2.)
            } else {
                Band(5600., 1.8)
            };
            s.hiss(color, 0.24, 0.2).metal().wide(0.2);
            s.hiss(High(8000., 0.8), if bell { 0.02 } else { 0.07 }, 0.05);
        }
        _ => {
            s.ringing(&[
                (541., 1.),
                (817., 1.),
                (0., 0.),
                (0., 0.),
                (1187., 1.),
                (1801., 1.),
            ]);
            let time = match key {
                42 => 0.012,
                44 => 0.027,
                _ => 0.12,
            };
            s.hiss(High(6700., 0.9), 0.25, time).metal();
            s.hiss(High(9000., 0.8), 0.1, time * 0.8);
            s.hiss(Band(3500., 1.5), if key == 44 { 0.09 } else { 0.02 }, time)
                .metal();
        }
    }
}

// A sine that shakes the floor under very short, very bright metal.
fn trap(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.drum(45., 1., 0.24)
                .fall(5., 0.0068)
                .fall(0.42, 0.03)
                .grit(0.35);
            s.hiss(Band(4200., 0.9), 0.1, 0.0022);
            s.drive = 1.9;
        }
        37 => {
            s.modes(
                0.6,
                0.009,
                &[(1870., 1., 1.), (2790., 0.7, 0.8), (4350., 0.4, 0.6)],
            );
            s.hiss(Band(3200., 0.7), 0.06, 0.03).wide(0.9);
        }
        38 => {
            s.drum(212., 0.6, 0.026).fall(0.9, 0.006);
            s.hiss(Band(2500., 0.9), 0.3, 0.011);
            s.hiss(High(4600., 0.8), 0.17, 0.062).wide(0.25);
            s.hiss(Band(1500., 1.3), 0., 0.01)
                .again(0.009, 0.2, 0.005)
                .again(0.018, 0.14, 0.03);
            s.drive = 1.4;
        }
        39 => {
            s.hiss(Band(1620., 1.3), 0.32, 0.0024)
                .again(0.008, 0.28, 0.0024)
                .again(0.0165, 0.36, 0.015);
            s.hiss(High(3600., 0.8), 0.1, 0.0024)
                .again(0.0165, 0.13, 0.05)
                .wide(0.6);
            s.drive = 1.6;
        }
        41 | 45 | 48 => {
            // Tuned like the bass, for rolls that fall down the scale.
            let (hz, size, pan) = tom(key, [69.3, 92.5, 123.5]);
            s.drum(hz, 1., 0.19 * size)
                .fall(1.1, 0.011)
                .fall(0.2, 0.06)
                .grit(0.5);
            s.drive = 1.7;
            s.pan = pan;
        }
        56 => {
            s.squares(&[(622., 1.), (932., 1.)]);
            s.hiss(Band(1400., 0.8), 0.3, 0.14).metal().wide(0.1);
            s.drive = 2.4;
        }
        49 => {
            cymbal(s, 140, 28, (900., 15500.), 0.045, (0.42, 0.3), 0.6);
            s.hiss(High(6200., 0.7), 0.17, 0.34).wide(0.8);
        }
        51 => {
            cymbal(s, 141, 18, (1800., 15000.), 0.04, (0.26, 0.2), 0.3);
            s.modes(0.3, 0.12, &[(4180., 1., 1.), (6270., 0.7, 0.8)]);
            s.hiss(High(9800., 0.8), 0.08, 0.03).wide(0.4);
        }
        53 => {
            s.modes(
                0.4,
                0.24,
                &[(1760., 1., 1.), (2637., 0.8, 0.8), (5274., 0.5, 0.5)],
            );
            s.hiss(High(9000., 0.8), 0.07, 0.006);
        }
        _ => {
            let time = match key {
                42 => 0.0095,
                44 => 0.018,
                _ => 0.15,
            };
            cymbal(s, 142, 16, (5200., 15000.), 0.07, (time * 1.4, time), 0.3);
            s.hiss(High(8200., 0.9), 0.24, time).wide(0.08);
            s.hiss(Band(7600., 2.), if key == 42 { 0.03 } else { 0.09 }, time);
        }
    }
}

// Breaks lifted from worn vinyl into twelve bits, then filtered dark.
fn dusty(s: &mut Strike, key: u32) {
    s.sampler(5.6, 24000.);
    s.lid(match key {
        36 => 2600.,
        37..=41 | 45 | 48 => 5200.,
        _ => 7200.,
    });
    match key {
        36 => {
            s.drum(66., 1., 0.074).fall(0.62, 0.015).grit(0.3);
            s.mode(132., 0.2, 0.04, 0.);
            s.hiss(Low(700., 0.8), 0.13, 0.014);
            s.hiss(Band(150., 0.7), 0.06, 0.07).wide(0.4);
            s.drive = 1.6;
        }
        37 => {
            s.modes(
                0.5,
                0.017,
                &[(410., 0.8, 1.), (980., 1., 0.9), (1690., 0.7, 0.7)],
            );
            s.hiss(Band(1500., 0.7), 0.05, 0.04).wide(0.5);
        }
        38 => {
            s.drum(187., 0.5, 0.036).fall(0.3, 0.01);
            s.modes(
                0.22,
                0.042,
                &[
                    (334., 1., 1.),
                    (507., 0.8, 0.9),
                    (842., 0.8, 0.7),
                    (1290., 0.5, 0.5),
                ],
            );
            s.hiss(Band(2300., 0.7), 0.34, 0.03);
            s.hiss(High(3200., 0.7), 0.1, 0.075);
            s.hiss(Band(700., 0.5), 0.05, 0.1).rise(0.006).wide(0.5);
            s.drive = 1.7;
        }
        39 => {
            s.hiss(Band(1080., 1.), 0.3, 0.006)
                .again(0.011, 0.26, 0.006)
                .again(0.021, 0.28, 0.014);
            s.hiss(Band(900., 0.6), 0.06, 0.075).wide(0.5);
            s.drive = 1.4;
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [88., 121., 163.]);
            s.skin(hz, 0.8, 0.105 * size, 0.35);
            s.flex(0.2, 0.03);
            tap(s, Low(1400., 0.7), 0.1, 0.01);
            s.hiss(Band(190., 0.7), 0.05, 0.1).wide(0.5);
            s.drive = 1.3;
            s.pan = pan * 0.5;
        }
        56 => {
            s.modes(
                0.5,
                0.055,
                &[(528., 1., 1.), (791., 0.8, 0.9), (1720., 0.4, 0.5)],
            );
            s.hiss(Band(1800., 1.), 0.1, 0.004);
        }
        49 => {
            cymbal(s, 90, 28, (330., 8800.), 0.055, (0.46, 0.2), 0.);
            s.hiss(High(3000., 0.7), 0.13, 0.26).wide(0.3);
        }
        51 => {
            cymbal(s, 91, 22, (420., 8200.), 0.045, (0.4, 0.17), 0.);
            s.modes(
                0.2,
                0.15,
                &[(2310., 1., 1.), (3340., 0.9, 0.9), (4720., 0.6, 0.7)],
            );
            tap(s, Band(4200., 0.8), 0.14, 0.005);
        }
        53 => {
            s.modes(
                0.35,
                0.24,
                &[
                    (690., 0.8, 1.),
                    (1240., 1., 0.9),
                    (2210., 0.8, 0.7),
                    (3560., 0.5, 0.5),
                ],
            );
            s.hiss(Band(3800., 0.8), 0.1, 0.004);
        }
        _ => {
            let time = match key {
                42 => 0.024,
                44 => 0.034,
                _ => 0.13,
            };
            cymbal(s, 92, 16, (2300., 9500.), 0.08, (time * 1.5, time), 0.);
            s.hiss(Band(6000., 0.6), 0.2, time);
            tap(
                s,
                Band(2700., 1.),
                if key == 44 { 0.12 } else { 0.05 },
                0.006,
            );
            s.drive = 1.3;
        }
    }
}

// Deep shells hit hard, with the room microphones pushed up.
fn rock(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.drum(55., 1., 0.105).fall(0.75, 0.011).fall(0.12, 0.06);
            s.modes(
                0.24,
                0.06,
                &[(104., 1., 1.), (161., 0.8, 0.7), (236., 0.5, 0.5)],
            );
            tap(s, Band(3500., 1.2), 0.2, 0.0052);
            s.hiss(Band(110., 0.8), 0.1, 0.17).rise(0.014).wide(0.6);
            s.hiss(Band(800., 0.5), 0.035, 0.13).rise(0.012).wide(0.9);
        }
        37 => {
            s.modes(
                0.45,
                0.024,
                &[
                    (388., 0.8, 1.2),
                    (815., 1., 1.),
                    (1540., 0.9, 0.7),
                    (2720., 0.6, 0.5),
                ],
            );
            tap(s, Band(3000., 0.8), 0.16, 0.003);
            s.hiss(Band(1300., 0.5), 0.04, 0.15).rise(0.012).wide(0.9);
        }
        38 => {
            s.drum(192., 0.62, 0.05).fall(0.2, 0.012);
            s.modes(
                0.2,
                0.075,
                &[
                    (318., 1., 1.),
                    (431., 0.7, 1.3),
                    (596., 0.8, 0.8),
                    (782., 0.6, 0.9),
                    (1190., 0.6, 0.5),
                    (1730., 0.4, 0.35),
                ],
            );
            tap(s, Band(2400., 0.7), 0.34, 0.013);
            s.hiss(High(4000., 0.7), 0.15, 0.085)
                .again(0.012, 0.07, 0.07);
            s.hiss(Band(1100., 0.4), 0.085, 0.2).rise(0.014).wide(0.95);
            s.drive = 1.2;
        }
        39 => {
            s.hiss(Band(1100., 0.9), 0.3, 0.007)
                .again(0.012, 0.3, 0.007)
                .again(0.026, 0.3, 0.012)
                .again(0.13, 0., 0.15);
            s.hiss(Band(1300., 0.45), 0.08, 0.19).rise(0.014).wide(0.95);
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [67., 92., 124.]);
            s.skin(hz, 0.85, 0.23 * size, 0.3);
            s.flex(0.3, 0.04);
            tap(s, Band(3400., 0.9), 0.17, 0.0055);
            s.hiss(Band(hz * 2., 0.6), 0.12, 0.19).rise(0.014).wide(0.7);
            s.hiss(Band(1000., 0.5), 0.028, 0.16).rise(0.014).wide(0.95);
            s.pan = pan * 1.2;
        }
        56 => {
            s.modes(
                0.4,
                0.085,
                &[
                    (467., 1., 1.),
                    (702., 0.9, 0.95),
                    (1260., 0.6, 0.6),
                    (1980., 0.5, 0.5),
                    (3150., 0.4, 0.35),
                ],
            );
            tap(s, Band(2600., 0.8), 0.24, 0.003);
            s.hiss(Band(1100., 0.5), 0.03, 0.14).rise(0.012).wide(0.9);
        }
        49 => {
            cymbal(s, 180, 36, (240., 13500.), 0.055, (0.95, 0.28), 0.32);
            tap(s, Band(3800., 0.5), 0.2, 0.05).wide(0.5);
        }
        51 => {
            cymbal(s, 200, 30, (270., 12500.), 0.045, (0.9, 0.24), 0.);
            s.modes(
                0.2,
                0.3,
                &[(2570., 1., 1.), (3410., 0.8, 0.9), (4630., 0.8, 0.7)],
            );
            tap(s, Band(4400., 0.8), 0.26, 0.0045);
            s.pan = 0.18;
        }
        53 => {
            s.modes(
                0.32,
                0.55,
                &[
                    (588., 0.7, 1.),
                    (921., 0.8, 0.9),
                    (1530., 1., 0.8),
                    (2380., 0.8, 0.6),
                    (3610., 0.6, 0.45),
                ],
            );
            cymbal(s, 200, 16, (270., 12500.), 0.03, (0.8, 0.2), 0.);
            tap(s, Band(4400., 0.8), 0.2, 0.003);
            s.pan = 0.18;
        }
        _ => {
            let time = match key {
                42 => 0.03,
                44 => 0.042,
                _ => 0.24,
            };
            cymbal(s, 150, 28, (410., 13500.), 0.055, (time * 1.5, time), 0.6);
            tap(
                s,
                Band(3000., 0.8),
                if key == 44 { 0.05 } else { 0.18 },
                0.006,
            );
            s.pan = -0.2;
        }
    }
}

// Wire on coated heads. The hand never leaves the snare: strokes are slaps
// and short drags, and the clap lane holds the circular swirl.
fn brushes(s: &mut Strike, key: u32) {
    let bristles = 1500. + 900. * s.motion;
    match key {
        36 => {
            s.drum(63., 1., 0.13).fall(0.16, 0.022);
            s.modes(0.13, 0.08, &[(101., 1., 1.), (149., 0.6, 0.8)]);
            s.hiss(Low(520., 0.6), 0.1, 0.011).rise(0.002);
        }
        37 => {
            s.modes(
                0.4,
                0.019,
                &[(445., 0.8, 1.2), (902., 1., 1.), (1610., 0.6, 0.7)],
            );
            s.hiss(Band(2300., 0.8), 0.07, 0.003);
        }
        38 => {
            s.modes(
                0.2,
                0.034,
                &[(187., 1., 1.2), (302., 0.7, 1.), (468., 0.5, 0.8)],
            );
            s.hiss(Band(2000., 0.45), 0.24, 0.016)
                .rise(0.0015)
                .grains(bristles * 4., 0.95, 0.0004);
            s.hiss(High(4300., 0.6), 0.12, 0.045).rise(0.002);
            // The wires land, then drag across the coating.
            let drag = 0.05 * (1.2 - s.v * 0.5);
            s.hiss(Band(3400., 0.5), 0.02, 0.03)
                .again(0.045, drag, 0.05)
                .rise(0.018)
                .wide(0.4);
        }
        39 => {
            // One turn of the brush: louder and brighter as it crosses the head.
            s.hiss(Band(2600., 0.4), 0.13, 0.34)
                .rise(0.075)
                .grains(bristles * 2., 0.95, 0.0006)
                .again(0.21, 0.1, 0.3)
                .wide(0.55);
            s.hiss(High(5200., 0.6), 0.07, 0.24)
                .rise(0.11)
                .again(0.24, 0.04, 0.25)
                .wide(0.7);
            s.hiss(Band(750., 0.6), 0.03, 0.3).rise(0.09);
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [89., 119., 158.]);
            s.skin(hz, 0.8, 0.2 * size, 0.25);
            s.flex(0.07, 0.03);
            s.hiss(Band(2300., 0.5), 0.13, 0.013)
                .rise(0.0015)
                .grains(bristles * 4., 0.95, 0.0004);
            s.pan = pan;
        }
        56 => {
            s.modes(
                0.35,
                0.06,
                &[(604., 1., 1.), (897., 0.8, 0.9), (2040., 0.25, 0.5)],
            );
            s.hiss(Band(3000., 0.5), 0.1, 0.012)
                .grains(bristles * 3., 0.95, 0.0004);
        }
        49 => {
            cymbal(s, 16, 32, (300., 11500.), 0.05, (0.85, 0.24), -0.1);
            s.hiss(High(3600., 0.6), 0.1, 0.22).rise(0.02).wide(0.6);
        }
        51 => {
            cymbal(s, 20, 28, (330., 11000.), 0.05, (0.8, 0.22), -0.05);
            tap(s, Band(4600., 0.5), 0.12, 0.018)
                .rise(0.002)
                .grains(bristles * 4., 0.95, 0.0004)
                .wide(0.3);
            s.pan = 0.2;
        }
        53 => {
            s.modes(
                0.26,
                0.42,
                &[(812., 0.8, 1.), (1290., 1., 0.9), (2110., 0.6, 0.7)],
            );
            cymbal(s, 20, 18, (330., 11000.), 0.035, (0.7, 0.2), -0.05);
            tap(s, Band(4600., 0.5), 0.08, 0.012);
            s.pan = 0.2;
        }
        _ => {
            let time = match key {
                42 => 0.022,
                44 => 0.03,
                _ => 0.17,
            };
            cymbal(s, 14, 20, (900., 11500.), 0.05, (time * 1.5, time), 0.);
            s.hiss(High(5200., 0.6), 0.13, time)
                .rise(if key == 44 { 0.0008 } else { 0.003 })
                .grains(bristles * 4., 0.95, 0.0005)
                .wide(0.2);
            tap(
                s,
                Band(1500., 0.8),
                if key == 44 { 0.1 } else { 0.01 },
                0.008,
            );
            s.pan = -0.2;
        }
    }
}

// Small drums tuned high and left open, under a dark, endless ride.
fn jazz(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.skin(76., 0.9, 0.17, 0.12);
            s.flex(0.16, 0.024);
            s.hiss(Low(1100., 0.7), 0.09, 0.006);
        }
        37 => {
            s.modes(
                0.45,
                0.027,
                &[
                    (362., 0.7, 1.2),
                    (748., 1., 1.),
                    (1420., 0.7, 0.8),
                    (2510., 0.35, 0.5),
                ],
            );
            s.hiss(Band(2600., 1.), 0.09, 0.0025);
        }
        38 => {
            s.drum(226., 0.5, 0.055).fall(0.1, 0.014);
            s.modes(
                0.24,
                0.095,
                &[
                    (359., 1., 1.),
                    (482., 0.8, 1.1),
                    (675., 0.7, 0.8),
                    (927., 0.5, 0.7),
                    (1385., 0.5, 0.45),
                ],
            );
            s.hiss(Band(3100., 0.8), 0.2, 0.008);
            s.hiss(High(4700., 0.7), 0.13, 0.05)
                .again(0.014, 0.05, 0.055);
        }
        39 => {
            // Two hands on the off beat, close to the microphone.
            s.hiss(Band(1500., 1.5), 0.3, 0.0055)
                .again(0.006, 0.26, 0.007);
            s.hiss(Band(2700., 1.2), 0.1, 0.004)
                .again(0.006, 0.09, 0.004)
                .wide(0.4);
            s.drive = 1.4;
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [106., 142., 196.]);
            s.skin(hz, 0.85, 0.25 * size, 0.4);
            s.flex(0.1, 0.03);
            s.hiss(Band(2900., 0.9), 0.1, 0.004);
            s.pan = pan;
        }
        56 => {
            s.modes(
                0.42,
                0.075,
                &[
                    (655., 1., 1.),
                    (981., 0.85, 0.9),
                    (1715., 0.4, 0.6),
                    (2890., 0.3, 0.4),
                ],
            );
            s.hiss(Band(3200., 1.), 0.12, 0.0025);
        }
        49 => {
            cymbal(s, 18, 36, (280., 12000.), 0.055, (0.8, 0.22), 0.);
            s.hiss(High(5000., 0.7), 0.1, 0.18).rise(0.004).wide(0.6);
        }
        51 => {
            // A clear stick over a low wash that outlives several beats.
            cymbal(s, 22, 34, (250., 11500.), 0.042, (1.15, 0.3), -0.12);
            s.modes(
                0.17,
                0.36,
                &[
                    (1990., 0.8, 1.),
                    (2940., 1., 0.9),
                    (3870., 0.9, 0.75),
                    (5210., 0.7, 0.55),
                ],
            );
            tap(s, Band(4100., 1.1), 0.22, 0.0035);
            s.pan = 0.24;
        }
        53 => {
            s.modes(
                0.3,
                0.7,
                &[
                    (667., 0.7, 1.),
                    (1043., 0.8, 0.9),
                    (1688., 1., 0.75),
                    (2570., 0.7, 0.55),
                    (3870., 0.5, 0.4),
                ],
            );
            cymbal(s, 22, 20, (250., 11500.), 0.026, (1., 0.26), -0.12);
            tap(s, Band(4100., 1.1), 0.14, 0.003);
            s.pan = 0.24;
        }
        _ => {
            let time = match key {
                42 => 0.026,
                44 => 0.03,
                _ => 0.2,
            };
            cymbal(s, 13, 26, (560., 12500.), 0.055, (time * 1.5, time), 0.32);
            // Under the foot the two plates meet at once: a chick, no stick.
            let (color, level) = if key == 44 {
                (Band(1250., 1.2), 0.17)
            } else {
                (Band(4200., 1.), 0.09)
            };
            tap(s, color, level, 0.005);
            s.pan = -0.22;
        }
    }
}

// The back row of an orchestra in a hall.
fn orchestral(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.skin(41., 0.9, 0.42, 0.45);
            s.flex(0.12, 0.05);
            s.drum(82., 0.24, 0.2).fall(0.1, 0.05);
            tap(s, Low(260., 0.6), 0.16, 0.03).rise(0.004);
            s.hiss(Band(100., 0.8), 0.065, 0.4).rise(0.03).wide(0.7);
        }
        37 => {
            s.modes(
                0.5,
                0.014,
                &[(1240., 1., 1.), (2050., 0.7, 0.8), (3300., 0.5, 0.6)],
            );
            s.hiss(Band(1500., 0.5), 0.02, 0.2).rise(0.02).wide(0.9);
        }
        38 => {
            s.drum(204., 0.45, 0.03).fall(0.08, 0.012);
            s.modes(
                0.2,
                0.04,
                &[(347., 1., 1.), (521., 0.7, 0.8), (980., 0.5, 0.6)],
            );
            tap(s, Band(3600., 0.8), 0.2, 0.01);
            s.hiss(High(4600., 0.7), 0.13, 0.036)
                .again(0.01, 0.07, 0.036);
            s.hiss(Band(2700., 0.6), 0.085, 0.07);
            s.hiss(Band(1700., 0.4), 0.03, 0.28).rise(0.025).wide(0.9);
        }
        39 => {
            // Two hinged boards: the whip of the percussion section.
            s.modes(
                0.35,
                0.012,
                &[(760., 1., 1.), (1390., 0.9, 0.8), (2230., 0.7, 0.7)],
            );
            tap(s, Band(2100., 0.45), 0.42, 0.007);
            s.hiss(Band(1300., 0.4), 0.05, 0.3).rise(0.02).wide(0.95);
        }
        41 | 45 | 48 => {
            let (hz, size, pan) = tom(key, [82., 116., 165.]);
            s.skin(hz, 0.85, 0.27 * size, 0.55);
            s.flex(0.08, 0.04);
            tap(s, Low(900., 0.7), 0.08, 0.008);
            s.hiss(Band(240., 0.6), 0.04, 0.3).rise(0.03).wide(0.9);
            s.pan = pan;
        }
        56 => {
            // The herd bell of the mountain symphonies, hollow and low.
            s.modes(
                0.45,
                0.15,
                &[
                    (392., 1., 1.),
                    (618., 0.7, 0.8),
                    (1047., 0.6, 0.6),
                    (1893., 0.4, 0.4),
                    (2790., 0.2, 0.3),
                ],
            );
            tap(s, Band(1800., 0.9), 0.08, 0.003);
            s.hiss(Band(900., 0.5), 0.015, 0.25).rise(0.02).wide(0.9);
        }
        49 => {
            // A tam-tam speaks late: the low hum first, then the splash.
            s.plate(38, 38, (92., 9500.), 0.07, (1.9, 0.36), -0.35);
            s.hiss(Band(2700., 0.4), 0.13, 0.42).rise(0.055).wide(0.8);
            s.hiss(High(5200., 0.6), 0.05, 0.3).rise(0.09).wide(0.9);
            s.hiss(Low(190., 0.7), 0.12, 0.05).rise(0.004);
        }
        51 => {
            // A suspended cymbal under a yarn mallet.
            s.plate(19, 32, (240., 10500.), 0.055, (1., 0.3), -0.25);
            s.hiss(Band(3300., 0.5), 0.05, 0.32).rise(0.03).wide(0.7);
            tap(s, Low(700., 0.7), 0.05, 0.008);
        }
        53 => {
            // A crotale: two partials two octaves apart.
            s.modes(
                0.45,
                0.5,
                &[(2093., 1., 1.), (2101., 0.5, 0.9), (8330., 0.3, 0.35)],
            );
            s.hiss(High(6000., 0.8), 0.03, 0.003);
        }
        _ => {
            // Piatti: damped on the chest, brushed at the edge, or clashed.
            let (time, rise) = match key {
                42 => (0.05, 0.002),
                44 => (0.075, 0.016),
                _ => (0.42, 0.006),
            };
            s.plate(17, 34, (310., 13000.), 0.055, (time * 2., time * 0.8), 0.1);
            s.hiss(Band(4300., 0.45), 0.2, time * 0.8)
                .rise(rise)
                .again(0.012, 0.1, time)
                .wide(0.7);
            s.hiss(High(7000., 0.6), 0.07, time)
                .rise(rise * 2.)
                .wide(0.8);
        }
    }
}

// Sheet steel, oil drums and valves, all of them overloaded.
fn industrial(s: &mut Strike, key: u32) {
    match key {
        36 => {
            s.drum(47., 1., 0.12)
                .fall(3.8, 0.014)
                .fall(0.4, 0.05)
                .grit(0.8);
            s.modes(
                0.2,
                0.05,
                &[(173., 1., 1.), (389., 0.8, 0.8), (671., 0.6, 0.7)],
            );
            s.hiss(Band(1700., 0.6), 0.22, 0.012);
            s.drive = 4.;
        }
        37 => {
            s.modes(
                0.5,
                0.035,
                &[
                    (2310., 1., 1.),
                    (3570., 0.8, 0.8),
                    (5190., 0.7, 0.7),
                    (7430., 0.4, 0.5),
                ],
            );
            s.hiss(High(4000., 0.7), 0.1, 0.002);
            s.drive = 2.5;
        }
        38 => {
            s.drum(151., 0.8, 0.05).fall(0.9, 0.012).grit(0.7);
            s.plate(5, 20, (420., 6800.), 0.09, (0.1, 0.05), 0.);
            s.ringing(&[
                (283., 1.),
                (0., 0.),
                (0., 0.),
                (0., 0.),
                (1319., 1.),
                (1777., 1.),
            ]);
            s.hiss(Band(2400., 0.6), 0.3, 0.05);
            s.hiss(Band(3100., 0.8), 0.12, 0.09).metal().wide(0.4);
            s.drive = 3.2;
        }
        39 => {
            // A steel gate slams and shakes in its frame.
            s.plate(6, 22, (240., 5200.), 0.08, (0.12, 0.05), -0.2);
            s.hiss(Band(900., 0.5), 0.35, 0.009)
                .again(0.034, 0.2, 0.012)
                .again(0.061, 0.12, 0.012);
            s.drive = 2.6;
        }
        41 | 45 | 48 => {
            // Oil drums: a barrel of air behind a rattling lid.
            let (hz, size, pan) = tom(key, [71., 101., 143.]);
            s.drum(hz, 0.8, 0.11 * size).fall(0.3, 0.02).grit(0.5);
            s.modes(
                0.3,
                0.13 * size,
                &[
                    (hz * 2.76, 1., 1.),
                    (hz * 4.13, 0.9, 0.8),
                    (hz * 6.37, 0.7, 0.7),
                    (hz * 9.2, 0.6, 0.5),
                ],
            );
            s.hiss(Band(1500., 0.6), 0.2, 0.008);
            s.drive = 2.4;
            s.pan = pan;
        }
        56 => {
            // A length of pipe, hung by a wire: the ratios of a free tube.
            s.modes(
                0.4,
                0.3,
                &[
                    (312., 0.5, 1.),
                    (860., 1., 0.9),
                    (1686., 0.9, 0.7),
                    (2787., 0.7, 0.5),
                    (4160., 0.5, 0.35),
                ],
            );
            s.hiss(Band(3500., 1.), 0.14, 0.002);
        }
        49 => {
            s.plate(9, 38, (110., 11000.), 0.07, (0.75, 0.26), -0.15);
            s.ringing(&[
                (97., 1.),
                (151., 1.),
                (0., 0.),
                (0., 0.),
                (1693., 1.),
                (2411., 1.),
            ]);
            s.hiss(High(2600., 0.6), 0.12, 0.26).metal().wide(0.7);
            s.hiss(Band(1900., 0.4), 0.16, 0.2).rise(0.005).wide(0.8);
            s.drive = 2.2;
        }
        51 => {
            // A saw blade on a nail.
            s.plate(10, 16, (900., 12500.), 0.05, (0.4, 0.2), 0.);
            s.modes(
                0.3,
                0.32,
                &[(1735., 1., 1.), (3218., 0.9, 0.8), (5077., 0.7, 0.6)],
            );
            s.hiss(High(5000., 0.7), 0.12, 0.004);
            s.drive = 1.6;
        }
        53 => {
            // An anvil: nothing below the ring of the horn.
            s.modes(
                0.45,
                0.42,
                &[
                    (2417., 1., 1.),
                    (2436., 0.7, 0.9),
                    (4710., 0.8, 0.6),
                    (7690., 0.5, 0.4),
                ],
            );
            s.hiss(High(5000., 0.7), 0.12, 0.003);
            s.drive = 1.5;
        }
        _ => {
            // Steam through a valve, sharpened by a ring modulator.
            let time = match key {
                42 => 0.016,
                44 => 0.03,
                _ => 0.13,
            };
            s.ringing(&[
                (887., 1.),
                (1213., 1.),
                (0., 0.),
                (0., 0.),
                (2647., 1.),
                (3583., 1.),
            ]);
            s.hiss(High(4300., 0.8), 0.2, time).metal();
            s.hiss(Band(6300., 0.7), 0.2, time * 1.1)
                .rise(if key == 46 { 0.008 } else { 0.0005 });
            tap(
                s,
                Band(2200., 1.6),
                if key == 44 { 0.2 } else { 0.05 },
                0.01,
            );
            s.drive = 2.4;
        }
    }
}
