//! Where a block lies in the song. Every modulation is a function of it, so
//! that each lap sounds like the one before, and an export like the speakers.

#[derive(Clone, Copy, Debug)]
pub struct Clock {
    pub rate: f32,
    /// Frames from the start of the song to the first one of the block. It
    /// keeps growing lap after lap, and is negative before the first beat.
    pub position: f64,
    /// Frames in a lap.
    pub period: f64,
}

impl Clock {
    /// An oscillator close to `hz` that completes whole cycles in a lap: its
    /// phase at the first frame, in cycles from 0 to 1, and its step per frame.
    pub fn cycle(&self, hz: f32) -> (f64, f64) {
        let turns = (hz as f64 * self.period / self.rate as f64).round();
        let step = turns.max(1.) / self.period;
        ((self.position * step).rem_euclid(1.), step)
    }
}

/// How much faster or slower than the song a clock that is out of step goes.
const HASTE: f64 = 0.9;

/// The clock of what is already sounding. After a seek it hurries or waits
/// until it is back in time, because a jump would be a step in the delays of
/// every chorus and of every room.
#[derive(Default)]
pub struct Drift {
    position: f64,
    period: f64,
}
impl Drift {
    /// The clock of the next frames, given that of the song. With nothing left
    /// to disturb, it is `free` to jump.
    pub fn follow(&mut self, song: &Clock, count: usize, free: bool) -> Clock {
        let target = song.position.rem_euclid(song.period);
        // Two different laps only have their start in common.
        if free {
            (self.position, self.period) = (target, song.period);
        } else if self.period != song.period && self.position >= self.period {
            (self.position, self.period) = (0., song.period);
        }
        let count = count as f64;
        let ahead = if self.period == song.period {
            let half = 0.5 * song.period;
            (target - self.position + half).rem_euclid(song.period) - half
        } else {
            self.period - self.position - count
        };
        let speed = 1. + (ahead / count).clamp(-HASTE, HASTE);
        // A longer second and a longer lap slow every cycle down alike. The
        // rounding of the rate must not change how many of them are in a lap.
        let rate = (song.rate as f64 / speed) as f32;
        let speed = song.rate as f64 / rate as f64;
        let clock = Clock {
            rate,
            position: self.position / speed,
            period: self.period / speed,
        };
        self.position += speed * count;
        if self.period == song.period && self.position >= self.period {
            self.position -= self.period;
        }
        clock
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const HZ: [f32; 5] = [0.09, 0.515, 0.864, 3.7, 6.2];
    // Follows a song through a jump and returns the largest surprise, in
    // cycles: how far any oscillator is from where the last block left it.
    fn surprise(before: Clock, after: Clock, blocks: usize) -> (f64, f64) {
        let mut drift = Drift::default();
        let mut expected: Option<[f64; 5]> = None;
        let mut worst = 0_f64;
        let mut last = 0_f64;
        for i in 0..blocks + 100 {
            let song = if i < 100 { before } else { after };
            let position = song.position + 128. * i as f64;
            let song = Clock { position, ..song };
            let clock = drift.follow(&song, 128, i == 0);
            let now = HZ.map(|hz| clock.cycle(hz));
            let apart = |a: f64, b: f64| (a - b + 0.5).rem_euclid(1.) - 0.5;
            for (now, expected) in now.iter().zip(expected.iter().flatten()) {
                worst = worst.max(apart(now.0, *expected).abs());
            }
            expected = Some(now.map(|(phase, step)| phase + 128. * step));
            let exact = HZ.map(|hz| song.cycle(hz).0);
            last = (0..5).fold(0., |x: f64, k| x.max(apart(now[k].0, exact[k]).abs()));
        }
        (worst, last)
    }
    #[test]
    fn a_seek_never_makes_an_oscillator_jump() {
        let song = |position, period| Clock {
            rate: 48000.,
            position,
            period,
        };
        let start = song(-3000., 384000.);
        for after in [
            start,
            song(150000., 384000.),
            song(-150000.4, 384000.),
            song(-3000., 377704.),
            song(77777., 192000.),
        ] {
            let (worst, last) = surprise(start, after, 9000);
            assert!(worst < 2e-3, "{after:?}: {worst}");
            assert!(last < 1e-9, "{after:?}: {last}");
        }
    }
    #[test]
    fn a_modulation_starts_each_lap_from_the_same_phase() {
        let at = |position| Clock {
            rate: 48000.,
            position,
            period: 377704.918,
        };
        for hz in [0.01, 0.515, 0.864, 3.7] {
            let (first, step) = at(0.).cycle(hz);
            let (later, _) = at(5. * 377704.918).cycle(hz);
            assert_eq!(first, 0.);
            assert!(later.min(1. - later) < 1e-6);
            assert!((step * 48000. - hz as f64).abs() < 0.07 || step * 377704.918 > 0.999);
        }
        let (before, _) = at(-100.).cycle(1.);
        assert!(before > 0.99 && before < 1.);
    }
}
