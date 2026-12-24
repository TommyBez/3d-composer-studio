//! The finishing of the whole mix: tone, glue, warmth, width and loudness, up
//! to the limiter.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    /// Broad tone controls, in dB.
    pub low: f32,
    pub mid: f32,
    pub high: f32,
    /// Bus compression and saturation, from 0 to 1.
    pub glue: f32,
    pub warmth: f32,
    /// 0 is mono, 1 leaves the image as it is, 2 doubles the sides. The lows
    /// stay in the centre anyway.
    pub width: f32,
    /// Gains, before and after which nothing else depends on the level: into
    /// the limiter, and the main fader.
    pub loudness: f32,
    pub volume: f32,
    /// Highest true peak, as an amplitude. Zero takes the limiter out, with the
    /// same delay, for whoever wants to limit later.
    pub ceiling: f32,
}

pub struct Finish {}
impl Finish {
    pub fn new(_rate: f32) -> Self {
        Self {}
    }
    /// Everything glides from the last settings.
    pub fn set(&mut self, _settings: &Settings) {}
    pub fn render(&mut self, _left: &mut [f32], _right: &mut [f32]) {}
    /// Deepest reductions of the last block in dB, zero or more.
    pub fn glue(&self) -> f32 {
        0.
    }
    pub fn limiter(&self) -> f32 {
        0.
    }
}
/// Frames between the input and the output.
pub fn latency(_rate: f32) -> usize {
    0
}
