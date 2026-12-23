use super::*;
use crate::math::sine;

#[test]
fn pitch_and_phase_remain_stable() {
    for step in -300..300 {
        let x = step as f32 * 0.01;
        assert!((sine(x) - (std::f32::consts::TAU * x).sin()).abs() < 0.00001);
    }
}

#[test]
fn patches_have_attack_energy_and_reach_silence() {
    for rate in [44100., 48000.] {
        for (index, sound) in SOUNDS.iter().enumerate() {
            let pitches: &[u32] = match sound {
                s if s.is_kit() => &[36, 37, 38, 39, 41, 42, 44, 45, 46, 48, 49, 51, 53, 56],
                s if s.within(Sound::Congas, Sound::Taiko) => hands::strokes(*s),
                Sound::Tambourine => &[54],
                Sound::Shaker => &[70],
                Sound::Analog | Sound::Electric | Sound::Sub => &[28, 38, 53],
                _ => &[49, 66, 79, 91],
            };
            for &pitch in pitches {
                init(rate);
                note(
                    index as u32,
                    pitch,
                    0.8,
                    0.34,
                    0.,
                    0.,
                    714,
                    0.5,
                    0.5,
                    0.5,
                    0.5,
                );
                ENGINE.with(|state| {
                    let mut e = state.borrow_mut();
                    let mut energy = 0.;
                    let mut peak = 0.0_f32;
                    // Cymbals and large drums ring for up to five seconds.
                    for _ in 0..2000 {
                        if e.voices.is_empty() {
                            break;
                        }
                        e.render(128);
                        for s in &e.output[..256] {
                            assert!(s.is_finite(), "{sound:?} {pitch}");
                            peak = peak.max(s.abs());
                            energy += s * s;
                        }
                    }
                    assert!(e.voices.is_empty());
                    assert!(
                        energy > 0.1 && peak <= 1.5,
                        "{sound:?} {pitch} energy {energy} peak {peak}"
                    );
                });
            }
        }
    }
}

#[test]
fn resuming_skips_the_percussive_attack() {
    init(44100.);
    let render = |elapsed| {
        note(1, 63, 0.94, 0.4, elapsed, 0., 785, 0.5, 0.5, 0.5, 0.5);
        ENGINE.with(|state| {
            let mut e = state.borrow_mut();
            let mut energy = 0.;
            for _ in 0..25 {
                e.render(128);
                energy += e.output[..256].iter().map(|x| x * x).sum::<f32>();
            }
            e.voices.clear();
            energy
        })
    };
    assert!(render(1.0) < render(0.) * 0.25);
}
