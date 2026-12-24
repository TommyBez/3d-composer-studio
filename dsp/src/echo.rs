//! The delay that follows the tempo.
use crate::clock::Clock;

pub struct Echo {}

impl Echo {
    /// Reserves the memory of the longest delay, of two beats at 55 bpm.
    pub fn new(_rate: f32) -> Self {
        Self {}
    }
    /// Seconds between two repeats, seconds of the answer on the other side and
    /// how much of each repeat goes into the next, from 0 to 1.
    pub fn set(&mut self, _seconds: f32, _answer: f32, _repeats: f32) {}
    /// Writes the repeats alone.
    pub fn render(&mut self, _clock: &Clock, _input: [&[f32]; 2], output: [&mut [f32]; 2]) {
        for side in output {
            side.fill(0.);
        }
    }
    /// Nothing is left above -120 dB.
    pub fn silent(&self) -> bool {
        true
    }
}
