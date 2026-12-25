//! Adds up the tracks of a file, in whole numbers: which worker adds what, and
//! when, makes no difference, and the same song always gives the same file.
use std::cell::RefCell;

/// Frames that are added at once.
const BLOCK: usize = 4096;
/// What counts as one. The steps are at -156 dB, and there is room for 30 dB
/// above full scale.
const UNIT: f32 = (1 << 26) as f32;

/// Two channels of sound, then their sums.
#[repr(C)]
struct Tally {
    sound: [[f32; BLOCK]; 2],
    sums: [[i32; BLOCK]; 2],
}
thread_local! {
    static TALLY: RefCell<Box<Tally>> = RefCell::new(Box::new(Tally {
        sound: [[0.; BLOCK]; 2],
        sums: [[0; BLOCK]; 2],
    }));
}

#[no_mangle]
pub extern "C" fn tally_open() -> *mut f32 {
    TALLY.with(|tally| tally.borrow_mut().sound.as_mut_ptr().cast())
}

/// Adds a sound. The gains are what each side gives to each side.
#[no_mangle]
pub extern "C" fn tally_add(count: usize, ll: f32, rl: f32, lr: f32, rr: f32) {
    TALLY.with(|tally| {
        let Tally { sound, sums } = &mut **tally.borrow_mut();
        let count = count.min(BLOCK);
        let (left, right) = (&sound[0][..count], &sound[1][..count]);
        for (sums, gains) in sums.iter_mut().zip([[ll, rl], [lr, rr]]) {
            let [near, far] = gains.map(|gain| gain * UNIT);
            for ((sum, l), r) in sums[..count].iter_mut().zip(left).zip(right) {
                *sum = sum.wrapping_add((near * l + far * r).round_ties_even() as i32);
            }
        }
    })
}

/// Adds other sums, which are in the place of the sound.
#[no_mangle]
pub extern "C" fn tally_join(count: usize) {
    TALLY.with(|tally| {
        let Tally { sound, sums } = &mut **tally.borrow_mut();
        let count = count.min(BLOCK);
        for (sums, others) in sums.iter_mut().zip(sound) {
            for (sum, other) in sums[..count].iter_mut().zip(others) {
                *sum = sum.wrapping_add(other.to_bits() as i32);
            }
        }
    })
}

/// The sums become sound again, in the place of the sound.
#[no_mangle]
pub extern "C" fn tally_read(count: usize) {
    TALLY.with(|tally| {
        let Tally { sound, sums } = &mut **tally.borrow_mut();
        let count = count.min(BLOCK);
        for (sound, sums) in sound.iter_mut().zip(sums) {
            for (x, sum) in sound[..count].iter_mut().zip(sums) {
                *x = *sum as f32 * (1. / UNIT);
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::Noise;

    fn add(left: &[f32], right: &[f32], gains: [f32; 4]) {
        TALLY.with(|tally| {
            let sound = &mut tally.borrow_mut().sound;
            sound[0][..left.len()].copy_from_slice(left);
            sound[1][..right.len()].copy_from_slice(right);
        });
        let [ll, rl, lr, rr] = gains;
        tally_add(left.len(), ll, rl, lr, rr);
    }
    fn sums() -> [Vec<i32>; 2] {
        TALLY.with(|tally| tally.borrow().sums.map(|side| side.to_vec()))
    }
    fn clear() {
        TALLY.with(|tally| tally.borrow_mut().sums = [[0; BLOCK]; 2]);
    }

    #[test]
    fn the_order_of_the_tracks_makes_no_difference() {
        let mut noise = Noise(7);
        let mut take =
            |level: f32| -> Vec<f32> { (0..BLOCK).map(|_| level * noise.next()).collect() };
        let tracks: Vec<_> = [1., 1e-3, 0.3, 7.]
            .map(|level| (take(level), take(level)))
            .to_vec();
        let gains = [0.7, 0.1, 0., 1.];
        clear();
        tracks.iter().for_each(|(l, r)| add(l, r, gains));
        let forward = sums();
        // Half of them in another worker, starting from the last.
        clear();
        tracks[..2].iter().rev().for_each(|(l, r)| add(l, r, gains));
        let half = sums();
        clear();
        tracks[2..].iter().rev().for_each(|(l, r)| add(l, r, gains));
        TALLY.with(|tally| {
            for (sound, sums) in tally.borrow_mut().sound.iter_mut().zip(&half) {
                for (x, sum) in sound.iter_mut().zip(sums) {
                    *x = f32::from_bits(*sum as u32);
                }
            }
        });
        tally_join(BLOCK);
        assert_eq!(sums(), forward);
        // And what comes out is the sum of the sounds.
        tally_read(BLOCK);
        let [left, right] = TALLY.with(|tally| tally.borrow().sound);
        for n in 0..BLOCK {
            let sum = |at: [f32; 2]| -> f32 {
                tracks
                    .iter()
                    .map(|(l, r)| at[0] * l[n] + at[1] * r[n])
                    .sum()
            };
            assert!((left[n] - sum([gains[0], gains[1]])).abs() < 2e-6);
            assert!((right[n] - sum([gains[2], gains[3]])).abs() < 2e-6);
        }
    }
}
