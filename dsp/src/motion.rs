//! Chorus, phaser and rotary speaker: the moving part of a channel strip.
use crate::clock::Clock;

pub struct Ensemble {}
impl Ensemble {
    pub fn new(_rate: f32) -> Self {
        Self {}
    }
    /// `amount` is the level of the chorus, 0 to leave the sound untouched. It
    /// glides from the last one.
    pub fn render(&mut self, _clock: &Clock, _amount: f32, _left: &mut [f32], _right: &mut [f32]) {}
}

pub struct Rotary {}
impl Rotary {
    pub fn new(_rate: f32) -> Self {
        Self {}
    }
    /// `phaser` is the depth of the phaser, `spin` whether the horn turns. Both
    /// glide, and with neither the sound is untouched.
    pub fn render(
        &mut self,
        _clock: &Clock,
        _phaser: f32,
        _spin: bool,
        _left: &mut [f32],
        _right: &mut [f32],
    ) {
    }
}
