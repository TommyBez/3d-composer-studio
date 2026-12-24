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

#[cfg(test)]
mod tests {
    use super::*;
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
