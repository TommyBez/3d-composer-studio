//! Saturation without aliasing.

/// Every strip has this delay, in frames, with or without saturation, so that
/// the tracks stay together.
pub const LATENCY: usize = 0;

pub struct Drive {}
impl Drive {
    pub fn new(_rate: f32) -> Self {
        Self {}
    }
    /// `amount` goes from 0, which only delays, to 1. The loudness stays the
    /// same and the amount glides from the last one.
    pub fn render(&mut self, _amount: f32, _left: &mut [f32], _right: &mut [f32]) {}
}
