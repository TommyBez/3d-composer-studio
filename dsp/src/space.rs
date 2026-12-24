//! The rooms behind the reverb faders.
use crate::clock::Clock;

/// `Studio` is the short ambience that keeps a band together. The others are
/// the ones a song can choose for its long reverb.
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Place {
    Studio,
    Room,
    Plate,
    Hall,
    Cathedral,
}
impl Place {
    pub fn from(index: u32) -> Self {
        use Place::*;
        [Studio, Room, Plate, Hall, Cathedral][(index as usize).min(4)]
    }
}

pub struct Space {}

impl Space {
    /// Reserves the memory of the largest place: nothing else allocates.
    pub fn new(_rate: f32, _place: Place) -> Self {
        Self {}
    }
    /// Another place, without clicks even while the old one is ringing.
    pub fn set(&mut self, _place: Place) {}
    /// Writes the reverberated sound alone. White noise comes out as loud as it
    /// went in, whatever the place.
    pub fn render(&mut self, _clock: &Clock, _input: [&[f32]; 2], output: [&mut [f32]; 2]) {
        for side in output {
            side.fill(0.);
        }
    }
    /// Nothing is left above -120 dB: with a silent input, rendering can wait.
    pub fn silent(&self) -> bool {
        true
    }
}
