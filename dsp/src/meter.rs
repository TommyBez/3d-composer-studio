//! Loudness and true peak, as in ITU-R BS.1770 and EBU R 128.

pub struct Loudness {}
impl Loudness {
    pub fn new(_rate: f32) -> Self {
        Self {}
    }
    /// Start the integrated loudness and the highest peak again.
    pub fn reset(&mut self) {}
    pub fn push(&mut self, _left: &[f32], _right: &[f32]) {}
    /// LUFS over 400 ms, over 3 s and, gated, since the reset. Silence is
    /// minus infinity.
    pub fn momentary(&self) -> f32 {
        f32::NEG_INFINITY
    }
    pub fn short(&self) -> f32 {
        f32::NEG_INFINITY
    }
    pub fn integrated(&self) -> f32 {
        f32::NEG_INFINITY
    }
    /// Loudness range, in LU.
    pub fn range(&self) -> f32 {
        0.
    }
    /// The highest since the reset, in dBTP.
    pub fn true_peak(&self) -> f32 {
        f32::NEG_INFINITY
    }
    /// Of the last 400 ms, from -1 to 1.
    pub fn correlation(&self) -> f32 {
        1.
    }
}
