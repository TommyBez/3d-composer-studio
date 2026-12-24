//! The whole studio in one place: every player, its channel strip, the buses,
//! the rooms and the finishing. One instance plays live in the audio thread,
//! others render the same song in the background.

/// Frames in a block. The host always asks for blocks of this size or less.
pub const QUANTUM: usize = 128;
/// Channels of the exchange area, `QUANTUM` frames each.
pub mod io {
    pub const OUT: usize = 0;
    pub const VOICE: usize = 2;
    pub const KEY: usize = 4;
    pub const MUSIC: usize = 5;
    pub const DRUMS: usize = 7;
    pub const LARGE: usize = 9;
    pub const SMALL: usize = 11;
    pub const ECHO: usize = 13;
    pub const CHANNELS: usize = 15;
}
/// Tracks of a song.
pub const SLOTS: usize = 32;
/// Numbers of the whole song, then of every slot, in the parameter area.
pub const GLOBAL: usize = 24;
pub const STRIP: usize = 32;
/// Numbers of an event.
pub const EVENT: usize = 14;
