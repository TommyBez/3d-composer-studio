use super::osc::{chopped, pulses, saws, synced};
use super::*;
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

type Wave = fn(F4, F4) -> F4;

#[test]
fn oscillators_do_not_fold_back() {
    // An exact number of cycles in the window leaves the harmonics apart from
    // everything that a jump between two samples would scatter around them.
    let cycle = 257. / WINDOW as f64;
    let dx = F4::splat(cycle as f32);
    let waves: [(&str, Wave); 4] = [
        ("saw", saws),
        ("pulse", |p, dx| pulses(p, dx, F4::splat(0.25))),
        ("chopped", |p, dx| chopped(p, dx, F4::splat(0.41))),
        ("sync", |p, dx| synced(p, dx, F4::splat(2.7))),
    ];
    for (name, wave) in waves {
        let x: Vec<f32> = (0..WINDOW)
            .map(|i| wave(F4::splat((i as f64 * cycle).fract() as f32), dx).first())
            .collect();
        let first = power(&x, cycle);
        for bin in (5..1100).filter(|bin| bin % 257 > 4 && bin % 257 < 253) {
            let stray = 10. * (power(&x, bin as f64 / WINDOW as f64) / first).log10();
            assert!(stray < -48., "{name} {bin} {stray}");
        }
    }
}
