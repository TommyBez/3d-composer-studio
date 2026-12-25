use super::osc::{chopped, synced, Voice, Voices};
use super::*;
use crate::math::Edges;
use crate::{init, note, Engine, ENGINE, SOUNDS};

const RATES: [f32; 3] = [44100., 48000., 96000.];

fn mine() -> impl Iterator<Item = (u32, Sound)> {
    let all = SOUNDS.iter().enumerate();
    all.filter(|(_, s)| s.within(Sound::Church, Sound::Wobble))
        .map(|(id, s)| (id as u32, *s))
}

// The lowest, middle and highest note of the catalogue.
fn range(sound: Sound) -> [u32; 3] {
    use Sound::*;
    match sound {
        Church => [24, 60, 103],
        Acid => [24, 48, 84],
        Hoover => [30, 60, 88],
        Chip => [36, 72, 108],
        Theremin => [48, 72, 96],
        Reese | Eight | Wobble => [24, 38, 60],
        Fmbass => [24, 38, 64],
        _ => [36, 60, 90],
    }
}

struct Play {
    midi: u32,
    length: f32,
    offset: f32,
    glide: f32,
    seed: u32,
    touch: f32,
    motion: f32,
}
const PLAIN: Play = Play {
    midi: 60,
    length: 1.,
    offset: 0.,
    glide: 0.,
    seed: 714,
    touch: 0.5,
    motion: 0.5,
};

// Both channels of one note, rendered in blocks of the given size.
fn render(id: u32, rate: f32, p: &Play, seconds: f32, block: usize) -> [Vec<f32>; 2] {
    note(
        id, p.midi, 1., p.length, p.offset, p.glide, p.seed, 0.5, 0.5, p.touch, p.motion,
    );
    let mut out = [vec![], vec![]];
    ENGINE.with(|state| {
        let engine: &mut Engine = &mut state.borrow_mut();
        let mut left = (seconds * rate) as usize;
        while left > 0 {
            let size = block.min(left);
            engine.render(size);
            out[0].extend_from_slice(&engine.output[..size]);
            out[1].extend_from_slice(&engine.output[size..2 * size]);
            left -= size;
        }
    });
    out
}
fn fresh(id: u32, rate: f32, p: &Play, seconds: f32) -> [Vec<f32>; 2] {
    init(rate);
    render(id, rate, p, seconds, 128)
}

// The power of one frequency under a smooth window.
fn power(x: &[f32], cycles: f64) -> f32 {
    let turn = std::f64::consts::TAU;
    let (mut re, mut im) = (0., 0.);
    for (i, value) in x.iter().enumerate() {
        let at = turn * i as f64 / x.len() as f64;
        let window = 0.42 - 0.5 * at.cos() + 0.08 * (2. * at).cos();
        let angle = turn * (i as f64 * cycles).fract();
        re += *value as f64 * window * angle.cos();
        im += *value as f64 * window * angle.sin();
    }
    (re * re + im * im) as f32
}
const WINDOW: usize = 4096;

#[test]
fn every_control_stays_finite_and_below_full_scale() {
    for (id, sound) in mine() {
        for rate in RATES {
            for midi in range(sound) {
                for (touch, motion) in [(0., 0.), (0., 1.), (1., 0.), (1., 1.)] {
                    let play = Play {
                        midi,
                        length: 0.4,
                        touch,
                        motion,
                        ..PLAIN
                    };
                    let [l, r] = fresh(id, rate, &play, 0.6);
                    let peak = l.iter().chain(&r).fold(0., |top: f32, x| top.max(x.abs()));
                    let energy: f32 = l.iter().map(|x| x * x).sum::<f32>() / rate;
                    assert!(l.iter().chain(&r).all(|x| x.is_finite()));
                    assert!(
                        peak < 1. && energy > 1e-5,
                        "{sound:?} {midi} {peak} {energy}"
                    );
                }
            }
        }
    }
}

#[test]
fn the_highest_notes_survive_the_rate_of_a_headset() {
    for (id, sound) in mine() {
        for rate in [8000., 16000., 24000.] {
            for midi in [108, 114, 119] {
                let play = Play {
                    midi,
                    length: 0.1,
                    ..PLAIN
                };
                let out = fresh(id, rate, &play, 0.2);
                let peak = out
                    .iter()
                    .flatten()
                    .fold(0., |top: f32, x| top.max(x.abs()));
                assert!(peak < 1., "{sound:?} {midi} {rate} {peak}");
            }
        }
    }
}

#[test]
fn no_circuit_leaves_an_offset() {
    for (id, sound) in mine() {
        for motion in [0.1, 0.9] {
            let play = Play {
                midi: range(sound)[1],
                length: 3.,
                motion,
                ..PLAIN
            };
            for x in fresh(id, 48000., &play, 2.) {
                let held = &x[24000..];
                let window = |i: usize| 1. - (std::f64::consts::TAU * i as f64 / 72000.).cos();
                let mean = held.iter().enumerate().map(|(i, x)| window(i) * *x as f64);
                let mean = mean.sum::<f64>() / 72000.;
                let power = held.iter().map(|x| (*x as f64).powi(2)).sum::<f64>() / 72000.;
                let offset = 20. * (mean.abs() / power.sqrt()).log10();
                assert!(offset < -55., "{sound:?} {motion} {offset}");
            }
        }
    }
}

#[test]
fn the_turning_speakers_come_to_rest() {
    let id = SOUNDS.iter().position(|s| *s == Sound::Gospel).unwrap() as u32;
    let play = Play {
        length: 0.3,
        ..PLAIN
    };
    let first = fresh(id, 48000., &play, 2.);
    assert!(first.iter().all(|x| x[72000..].iter().all(|x| *x == 0.)));
}

const POINTS: usize = 120;

#[test]
fn notes_are_in_tune_at_every_register_and_rate() {
    for (id, sound) in mine() {
        for rate in [44100., 96000.] {
            for midi in range(sound) {
                let hz = 440. * ((midi as f32 - 69.) / 12.).exp2();
                // Detuned voices beat: their pitch is the mean of a few notes.
                let mut sum = [0.; 2];
                for seed in 1..=6 {
                    let play = Play {
                        midi,
                        length: 2.1,
                        seed: seed * 7919,
                        motion: 0.2,
                        ..PLAIN
                    };
                    let [l, r] = fresh(id, rate, &play, 2.);
                    let x: Vec<f32> = l.iter().zip(&r).map(|(l, r)| l + r).collect();
                    // One second of the narrow band around the note. Eight
                    // cycles of it cancel the octaves on both sides.
                    let base = (0..=POINTS).map(|k| {
                        let from = (0.7 * rate) as usize + k * rate as usize / POINTS;
                        let span = from..from + (8. * rate / hz) as usize;
                        span.clone().zip(&x[span]).fold((0., 0.), |sum, (i, x)| {
                            let angle = i as f64 * hz as f64 / rate as f64;
                            let angle = std::f64::consts::TAU * angle.fract();
                            (
                                sum.0 + *x as f64 * angle.cos(),
                                sum.1 - *x as f64 * angle.sin(),
                            )
                        })
                    });
                    let base: Vec<(f64, f64)> = base.collect();
                    // The mean turn of the phasor, weighted by its power.
                    for pair in base.windows(2) {
                        let (a, b) = (pair[0], pair[1]);
                        sum[0] += a.0 * b.0 + a.1 * b.1;
                        sum[1] += a.0 * b.1 - a.1 * b.0;
                    }
                }
                let drift = sum[1].atan2(sum[0]) / std::f64::consts::TAU * POINTS as f64;
                let cents = 1200. * (1. + drift as f32 / hz).log2();
                assert!(cents.abs() < 6., "{sound:?} {midi} {rate} {cents}");
            }
        }
    }
}

#[test]
fn touch_and_motion_change_every_sound() {
    for (id, sound) in mine() {
        let midi = range(sound)[1];
        for motion in [false, true] {
            let play = |x| {
                let set = Play {
                    midi,
                    length: 0.31,
                    ..PLAIN
                };
                if motion {
                    Play { motion: x, ..set }
                } else {
                    Play { touch: x, ..set }
                }
            };
            let [a, b] = [0., 1.].map(|x| fresh(id, 44100., &play(x), 0.5));
            let (mut change, mut total) = (0., 0.);
            for (a, b) in a.iter().flatten().zip(b.iter().flatten()) {
                change += (a - b) * (a - b);
                total += a * a + b * b;
            }
            let residual = 10. * (change / total).log10();
            assert!(residual > -30., "{sound:?} motion {motion} {residual}");
        }
    }
}

#[test]
fn blocks_of_any_size_give_the_same_samples() {
    for (id, sound) in mine() {
        let midi = range(sound)[1];
        let play = Play {
            midi,
            length: 0.2,
            glide: 2.,
            ..PLAIN
        };
        let [a, b] = [1, 501].map(|block| {
            init(48000.);
            crate::expression(0., 90.);
            crate::expression(40., 60.);
            render(id, 48000., &play, 0.3, block)
        });
        assert!(a == b, "{sound:?}");
    }
}

#[test]
fn a_resumed_note_is_as_loud_as_the_whole_one() {
    for (id, sound) in mine() {
        let midi = range(sound)[1];
        let whole = Play {
            midi,
            length: 1.8,
            ..PLAIN
        };
        let rest = Play {
            midi,
            length: 0.9,
            offset: 0.9,
            ..PLAIN
        };
        let whole = fresh(id, 44100., &whole, 1.8);
        let rest = fresh(id, 44100., &rest, 0.9);
        let level = |x: &[f32]| 10. * x.iter().map(|x| x * x).sum::<f32>().log10();
        let from = 44100;
        let gap = level(&whole[0][from..]) - level(&rest[0][from - 39690..]);
        assert!(gap.abs() < 2., "{sound:?} {gap}");
    }
}

#[test]
fn a_connected_note_starts_from_the_previous_pitch() {
    let hz = |midi: f64| 440. * ((midi - 69.) / 12.).exp2();
    for (id, sound) in mine() {
        if !matches!(sound, Sound::Acid | Sound::Eight | Sound::Theremin) {
            continue;
        }
        let play = Play {
            midi: 60,
            glide: 4.,
            ..PLAIN
        };
        let [x, _] = fresh(id, 48000., &play, 0.5);
        let heard = |from: usize, midi| power(&x[from..from + 2400], hz(midi) / 48000.);
        assert!(heard(0, 62.) > heard(0, 60.), "{sound:?}");
        assert!(heard(20000, 60.) > 100. * heard(20000, 64.), "{sound:?}");
    }
}

// A wave alone at an exact number of cycles in the window, which leaves its
// harmonics apart from everything that folds back.
const CYCLES: usize = 257;
fn wave(draw: impl Fn(usize, &mut Edges, &mut Voice, &Chunk)) -> Vec<f32> {
    let mut key = Key::new(&Note {
        gesture: Gesture::default(),
        sound: Sound::Supersaw,
        midi: 60,
        hz: 1.,
        v: 1.,
        rate: 1.,
        elapsed: 0.,
        gate: 1.,
        glide: 0.,
        seed: 1,
        touch: 0.5,
        motion: 0.5,
        length: 1.,
    });
    let mut voice = Voices::new(&mut key, 0., [(1., 1., 0.)]);
    let mut out = vec![];
    while out.len() < WINDOW + 64 {
        let (mut left, mut right) = ([0.; CHUNK], [0.; CHUNK]);
        let pitch = [CYCLES as f32 / WINDOW as f32; CHUNK];
        voice.render(&pitch, &mut left, &mut right, &draw);
        out.extend_from_slice(&left);
    }
    out.split_off(64)
}

#[test]
fn the_highest_notes_add_nothing_between_their_partials() {
    use Sound::*;
    // Half the note at the top of the keyboard, for the sounds that carry an
    // octave below it. At this rate what folds back falls between two partials.
    let half = 1046.5023;
    let rate = 42.5 * half;
    let play = Play {
        midi: 96,
        length: 2.,
        motion: 0.,
        ..PLAIN
    };
    for sound in [
        Organ,
        Poly,
        Pad,
        Strings,
        Pulse,
        Supersaw,
        Sync,
        Synthstrings,
    ] {
        let id = SOUNDS.iter().position(|s| *s == sound).unwrap();
        let [x, _] = fresh(id as u32, rate, &play, 1.);
        let x = &x[x.len() - WINDOW..];
        let strongest = (1..17)
            .map(|k| power(x, k as f64 / 42.5))
            .fold(0., f32::max);
        for k in 1..17 {
            let stray = power(x, (k as f64 + 0.5) / 42.5) / strongest;
            assert!(stray < 1e-9, "{sound:?} {k} {}", 10. * stray.log10());
        }
    }
}

#[test]
fn oscillators_do_not_fold_back() {
    let flat = |x: f32| [x; CHUNK];
    let waves = [
        ("saw", wave(|_, e, v, p| e.saw(&mut v.phase, p, v.levels))),
        ("chopped", wave(|_, e, v, p| chopped(e, v, p, &flat(0.41)))),
        ("sync", wave(|_, e, v, p| synced(e, v, p, &flat(2.7)))),
    ];
    for (name, x) in waves {
        // What the window makes of a tone as strong as the whole wave.
        let whole = x[..WINDOW].iter().map(|x| x * x).sum::<f32>() / WINDOW as f32;
        let whole = whole * 0.5 * (0.42 * WINDOW as f32).powi(2);
        // Up to 18 kHz at 44.1 kHz.
        for bin in (5..1670).filter(|bin| (5..CYCLES - 4).contains(&(bin % CYCLES))) {
            let stray = power(&x[..WINDOW], bin as f64 / WINDOW as f64) / whole;
            assert!(stray < 3e-9, "{name} {bin} {}", 10. * stray.log10());
        }
    }
}
