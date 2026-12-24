//! Compression, with no look-ahead.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    /// In dB. A ratio of 1 turns the compressor off.
    pub threshold: f32,
    pub ratio: f32,
    pub knee: f32,
    /// In seconds.
    pub attack: f32,
    pub release: f32,
    /// In dB.
    pub makeup: f32,
}

pub struct Compressor {}
impl Compressor {
    pub fn new(_rate: f32) -> Self {
        Self {}
    }
    pub fn set(&mut self, _settings: &Settings) {}
    /// Returns the deepest reduction of the block, in dB, zero or more.
    pub fn render(&mut self, _left: &mut [f32], _right: &mut [f32]) -> f32 {
        0.
    }
}
