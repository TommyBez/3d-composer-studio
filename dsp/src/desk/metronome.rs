//! The clicks that keep the time, higher on the first of four beats.
use crate::math::{pole, sine};

pub struct Metronome {
    rate: f32,
    // The click that rings: cycles, cycles in a frame, level and its decay.
    phase: f32,
    step: f32,
    level: f32,
    keep: f32,
}
impl Metronome {
    pub fn new(rate: f32) -> Self {
        Self {
            rate,
            phase: 0.,
            step: 0.,
            level: 0.,
            keep: pole(0.0073, rate),
        }
    }

    fn strike(&mut self, accent: bool) {
        self.step = if accent { 1320. } else { 880. } / self.rate;
        (self.phase, self.level) = (0., 1.);
    }

    /// The next frame of the click.
    pub fn next(&mut self) -> f32 {
        if self.level == 0. {
            return 0.;
        }
        let x = self.level * sine(self.phase);
        self.phase = (self.phase + self.step).fract();
        self.level *= self.keep;
        if self.level < 1e-6 {
            self.level = 0.;
        }
        x
    }

    /// Clicks if a beat falls on this frame, counted from the first one.
    pub fn follow(&mut self, position: f64, period: f64, beat: f64) {
        let beats = (period / beat).round().max(1.);
        let beat = period / beats;
        let count = ((position + 0.5) / beat).floor();
        if count >= 0. && position - count * beat < 0.5 {
            self.strike(count % beats % 4. == 0.);
        }
    }
}
