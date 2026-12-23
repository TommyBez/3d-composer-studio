use crate::math::sine;
use crate::{Engine, Gesture, Note, Sound, SOUNDS};

// The written range of each instrument, as in src/music/catalog.ts.
const RANGES: [(u32, u32); 35] = [
    (55, 100), // violin
    (48, 88),
    (36, 76),
    (24, 60),
    (55, 100),
    (60, 93), // erhu
    (52, 87),
    (52, 87),
    (52, 84),
    (34, 74),
    (34, 77),
    (24, 60),
    (36, 86), // brass
    (72, 108),
    (65, 98),
    (55, 96),
    (55, 88),
    (67, 103),
    (60, 93), // ocarina
    (50, 91),
    (58, 91),
    (52, 81),
    (34, 74),
    (56, 88), // soprano
    (49, 81),
    (44, 76),
    (36, 69),
    (52, 81), // duduk
    (55, 84),
    (60, 96),
    (53, 89),
    (41, 96),
    (38, 91), // bandoneon
    (40, 84),
    (40, 84),
];

fn instruments() -> impl Iterator<Item = (Sound, [u32; 3])> {
    let sounds = SOUNDS
        .iter()
        .filter(|s| s.within(Sound::Violin, Sound::Diva));
    let ranges = RANGES.iter().chain(&[(57, 88)]);
    let pitches = ranges.map(|&(low, high)| [low, (low + high) / 2, high]);
    sounds.copied().zip(pitches)
}

fn note(sound: Sound, midi: u32, rate: f32) -> Note {
    Note {
        gesture: Gesture::default(),
        sound,
        midi,
        hz: 440. * ((midi as f32 - 69.) / 12.).exp2(),
        v: 0.8,
        rate,
        elapsed: 0.,
        gate: 1.5,
        glide: 0.,
        seed: 40503 * midi + 1,
        touch: 0.5,
        motion: 0.5,
        length: 1.,
    }
}

// The sum of both sides, without the board and the amplifier of a track.
fn render(n: Note, seconds: f32) -> Vec<f32> {
    let count = (seconds * n.rate) as usize;
    let mut engine = Engine::new(n.rate);
    engine.add(n, 0.5);
    let mut out = Vec::with_capacity(count + 128);
    while out.len() < count {
        engine.render(128);
        out.extend((0..128).map(|i| 0.5 * (engine.output[i] + engine.output[128 + i])));
    }
    out
}

fn rms(x: &[f32]) -> f32 {
    (x.iter().map(|x| x * x).sum::<f32>() / x.len() as f32).sqrt()
}

// Rotation of a partial against a steady reference, in cents. The window is
// long enough to leave the vibrato and the noise out.
fn cents(x: &[f32], hz: f32, rate: f32) -> (f32, f32) {
    let window = (0.06 * rate) as usize;
    let hop = (0.004 * rate) as usize;
    let at = |start: usize| {
        let (mut re, mut im) = (0., 0.);
        for i in 0..window {
            let phase = (hz as f64 * (start + i) as f64 / rate as f64).fract() as f32;
            let y = x[start + i] * (0.5 - 0.5 * sine(i as f32 / window as f32 + 0.25));
            re += y * sine(phase + 0.25);
            im -= y * sine(phase);
        }
        (re, im)
    };
    let (mut re, mut im) = (0., 0.);
    let mut last = at(0);
    for start in (hop..x.len() - window).step_by(hop) {
        let next = at(start);
        re += last.0 * next.0 + last.1 * next.1;
        im += last.0 * next.1 - last.1 * next.0;
        last = next;
    }
    let shift = im.atan2(re) / std::f32::consts::TAU * rate / hop as f32;
    (1200. * (1. + shift / hz).log2(), re.hypot(im))
}

#[test]
fn every_instrument_is_in_tune_over_its_range() {
    for rate in [44100., 48000.] {
        for (sound, pitches) in instruments() {
            for midi in pitches {
                let mut n = note(sound, midi, rate);
                n.motion = 0.;
                let hz = n.hz;
                let x = render(n, 1.5);
                let held = &x[(0.4 * rate) as usize..];
                // A low reed hides its fundamental: follow the strongest.
                let partials = [1., 2., 3.].map(|k| cents(held, k * hz, rate));
                let best = partials.iter().max_by(|a, b| a.1.total_cmp(&b.1)).unwrap();
                assert!(
                    best.0.abs() < 6.,
                    "{sound:?} {midi} {rate}: {} cents",
                    best.0
                );
            }
        }
    }
}

#[test]
fn levels_are_even_without_clipping_and_end_in_silence() {
    for (sound, pitches) in instruments() {
        let mut levels = [0.; 3];
        for (level, midi) in levels.iter_mut().zip(pitches) {
            let x = render(note(sound, midi, 48000.), 1.5);
            *level = rms(&x[14400..]);
            let mut forte = note(sound, midi, 48000.);
            (forte.v, forte.gate) = (1., 0.4);
            let x = render(forte, 1.6);
            let peak = x.iter().fold(0., |top: f32, x| top.max(x.abs()));
            assert!(
                (0.05..0.95).contains(&peak),
                "{sound:?} {midi}: peak {peak}"
            );
            assert_eq!(rms(&x[62400..]), 0., "{sound:?} {midi} does not end");
        }
        let [low, high] = [f32::min, f32::max].map(|f| levels.into_iter().reduce(f).unwrap());
        assert!(high / low < 2., "{sound:?}: {levels:?}");
        assert!((0.022..0.11).contains(&low), "{sound:?}: {levels:?}");
    }
}

// The same loudness with more partials: the slope between neighbouring
// samples follows the centroid of the spectrum.
#[test]
fn pressure_brightens_the_brass_more_than_the_ocarina() {
    let growth = |sound, midi| {
        let brightness = [0.3, 1.].map(|v| {
            let mut n = note(sound, midi, 48000.);
            (n.v, n.motion) = (v, 0.);
            let x = render(n, 1.4);
            let slope: Vec<_> = x.windows(2).map(|x| x[1] - x[0]).collect();
            rms(&slope[14400..]) / rms(&x[14400..])
        });
        brightness[1] / brightness[0]
    };
    assert!(growth(Sound::Trumpet, 62) > 1.4);
    assert!(growth(Sound::Trombone, 50) > 1.4);
    assert!(growth(Sound::Ocarina, 72) < 1.15);
}

#[test]
fn connected_notes_slide_from_the_previous_pitch() {
    for sound in [Sound::Erhu, Sound::Trombone, Sound::Diva] {
        let mut n = note(sound, 69, 48000.);
        (n.glide, n.motion) = (-2., 0.);
        let hz = n.hz;
        let x = render(n, 1.);
        let start = cents(&x[..3400], hz, 48000.).0;
        let end = cents(&x[14400..], hz, 48000.).0;
        assert!(start < -60. && end.abs() < 8., "{sound:?} {start} {end}");
    }
}

#[test]
fn a_sung_gesture_leads_pitch_and_pressure() {
    for sound in [Sound::Violin, Sound::Tenor, Sound::Diva] {
        let mut n = note(sound, 64, 48000.);
        for (pitch, pressure) in [(0., 20.), (100., 120.)] {
            n.gesture.push(pitch, pressure);
        }
        n.gesture.start(0., n.gate, n.rate);
        let hz = n.hz;
        let x = render(n, 1.5);
        let end = cents(&x[60000..], hz, 48000.).0;
        assert!((80. ..105.).contains(&end), "{sound:?} {end}");
        assert!(rms(&x[60000..]) > 2.5 * rms(&x[4800..12000]), "{sound:?}");
    }
}
