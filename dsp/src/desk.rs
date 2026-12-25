//! The whole studio in one place: every player, its channel strip, the buses,
//! the rooms and the finishing. One instance plays live in the audio thread,
//! others render the same song in the background.
mod crew;
mod glide;
mod metronome;
mod mixdown;
mod part;
mod player;
mod strip;
mod tape;
#[cfg(test)]
mod tests;
mod track;

use crate::clock::{Clock, Drift};
use crate::drive::LATENCY;
use crate::math::CHUNK;
use crate::{finish, Engine, Stroke, SOUNDS};
use crew::Crew;
use glide::{Fade, Glide};
use mixdown::Mixdown;
use part::Letter;
use player::{Player, Role};
use std::cell::RefCell;
use std::ptr::null_mut;
use strip::Strip;
use track::Track;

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

/// Numbers in front of those of the slots in the area of the meters.
const METERS: usize = 16;
/// More events than any song has, and more points: beyond, something is wrong.
const EVENTS: usize = 1 << 16;
const POINTS: usize = 1 << 20;
/// Synthesizers for three songs at once: two are fading while a third starts.
const CROWD: usize = 3 * SLOTS;
/// Notes begin all together, but their voices can be made earlier: so many in a
/// block, from so many seconds before.
const VOICES: usize = 2;
const EARLY: f32 = 0.2;

/// Positions in the parameters of the whole song.
mod global {
    pub const SUM: usize = 0;
    pub const PUMP: usize = 1;
    pub const KEY: usize = 2;
    pub const SPACE: usize = 3;
    pub const ECHO: usize = 4;
    pub const ANSWER: usize = 5;
    pub const REPEATS: usize = 6;
    pub const DRUM_GLUE: usize = 7;
    pub const LOW: usize = 8;
    pub const MID: usize = 9;
    pub const HIGH: usize = 10;
    pub const GLUE: usize = 11;
    pub const WARMTH: usize = 12;
    pub const WIDTH: usize = 13;
    pub const LOUDNESS: usize = 14;
    pub const VOLUME: usize = 15;
    pub const CEILING: usize = 16;
    pub const CLICK: usize = 17;
}
/// Lowest and highest value of each, and the one of a desk that does nothing.
const RANGES: [[f32; 3]; global::CLICK + 1] = [
    [0., 16., 1.],
    [0., 1., 0.],
    [0., 1., 0.],
    [0., 4., 3.],
    [0.01, 2.5, 0.375],
    [0.01, 2.5, 0.25],
    [0., 1., 0.],
    [0., 1., 0.],
    [-24., 24., 0.],
    [-24., 24., 0.],
    [-24., 24., 0.],
    [0., 1., 0.],
    [0., 1., 0.],
    [0., 2., 1.],
    [0., 32., 1.],
    [0., 16., 1.],
    [0., 4., 0.],
    [0., 1., 0.],
];

/// Nothing that the host writes can be trusted to be a number.
fn sane(x: f64, low: f64, high: f64, usual: f64) -> f64 {
    if x.is_finite() {
        x.clamp(low, high)
    } else {
        usual
    }
}
fn within(x: f32, [low, high, usual]: [f32; 3]) -> f32 {
    sane(x as f64, low as f64, high as f64, usual as f64) as f32
}

/// What the strips share during a block.
struct Block<'a> {
    count: usize,
    clock: &'a Clock,
    fade: &'a Fade,
    /// How far everybody steps back, under the kicks and under the voice.
    under: &'a [[f32; QUANTUM]; 2],
    /// From the music to the echo, as in the exchange area.
    buses: &'a mut [[f32; QUANTUM]],
}

/// A signal kept back for as long as the strips keep their sound.
struct Held([f32; QUANTUM + LATENCY]);
impl Held {
    fn pass(&mut self, block: &mut [f32]) {
        let count = block.len();
        self.0[LATENCY..LATENCY + count].copy_from_slice(block);
        block.copy_from_slice(&self.0[..count]);
        self.0.copy_within(count..count + LATENCY, 0);
    }
}

/// What to do with a new part.
#[derive(Clone, Copy, PartialEq)]
enum Mode {
    /// It takes the place of the old one.
    Replace,
    /// The same players go on with other notes.
    Blend,
    /// It joins the others, once.
    Overlay,
    /// It only pushes the other tracks back with its kicks.
    Gate,
}

/// Where the song is. All of it is in frames.
struct Transport {
    epoch: f64,
    period: f64,
    beat: f64,
    playing: bool,
}

struct Desk {
    rate: f32,
    area: Box<[[f32; QUANTUM]; io::CHANNELS]>,
    params: Box<[f32; GLOBAL + SLOTS * STRIP]>,
    meters: Box<[f32; METERS + 2 * SLOTS]>,
    // The last part written by the host: so many events, then their points.
    letter: Vec<f64>,
    events: usize,

    transport: Transport,
    fade: Fade,
    tracks: Vec<Track>,
    crew: Crew,
    drift: Drift,
    // How far the tracks step back, under the kicks and under the voice.
    depths: Glide<2>,
    under: [Held; 2],
    mixdown: Mixdown,
}

impl Desk {
    fn new(rate: f32, players: usize) -> Self {
        let mut params = Box::new([0.; GLOBAL + SLOTS * STRIP]);
        let (globals, strips) = params.split_at_mut(GLOBAL);
        for (param, range) in globals.iter_mut().zip(RANGES) {
            *param = range[2];
        }
        for strip in strips.chunks_exact_mut(STRIP) {
            strip.copy_from_slice(&strip::RANGES.map(|range| range[2]));
        }
        let mut desk = Self {
            rate,
            area: Box::new([[0.; QUANTUM]; io::CHANNELS]),
            params,
            meters: Box::new([0.; METERS + 2 * SLOTS]),
            letter: Vec::new(),
            events: 0,
            transport: Transport {
                epoch: 0.,
                period: 4. * rate as f64,
                beat: 0.5 * rate as f64,
                playing: false,
            },
            fade: Fade::new(rate),
            tracks: (0..SLOTS).map(|_| Track::new(rate)).collect(),
            crew: Crew::new(rate),
            drift: Drift::default(),
            depths: Glide::new([0.; 2]),
            under: [0, 1].map(|_| Held([0.; QUANTUM + LATENCY])),
            mixdown: Mixdown::new(rate),
        };
        desk.crew.fill(players);
        desk.mix(0);
        desk
    }

    /// Plays a little of everything. A browser translates each function when it
    /// is first called: in the middle of a song that would be a gap.
    fn rehearse(mut self) {
        // With all the effects on.
        self.params.fill(2.);
        self.mix(0);
        for (i, sound) in SOUNDS.into_iter().enumerate() {
            let stroke = Stroke {
                sound,
                midi: 36 + i as u32 % 24,
                velocity: 1.,
                duration: 0.001,
                offset: 0.,
                glide: 0.,
                seed: 1,
                attack: 0.5,
                release: 0.5,
                touch: 0.5,
                motion: 0.5,
            };
            self.press(0, stroke);
            self.render((i * CHUNK) as f64, CHUNK);
            self.finish((i * CHUNK) as f64, CHUNK);
            let synths = self.tracks[0].players.iter_mut().flat_map(|p| &mut p.synth);
            synths.for_each(|synth| synth.voices.clear());
        }
    }

    /// Somebody else plays on the slot from `frame` on.
    fn enter(&mut self, slot: usize, role: Role, frame: f64, mute: bool) -> &mut Player {
        let synth = (!mute).then(|| self.synth());
        let mut player = self.crew.players.take();
        player.enter(role, frame, synth);
        let players = &mut self.tracks[slot].players;
        players.push(player);
        players.last_mut().unwrap()
    }

    // A chain of quick seeks leaves many players behind, each one fading. Once
    // they are too many, the one that has gone furthest makes room, or the
    // oldest of the notes tried on top.
    fn synth(&mut self) -> Box<Engine> {
        let synths = &mut self.crew.synths;
        if synths.idle() == 0 && synths.count >= CROWD {
            let players = self.tracks.iter_mut().flat_map(|track| &mut track.players);
            let spare = players.filter(|p| !p.stays() || p.role == Role::Extra);
            let spare = spare.filter(|p| p.synth.is_some());
            let last = spare.min_by(|a, b| a.level().total_cmp(&b.level()));
            if let Some(synth) = last.and_then(|player| player.quit()) {
                return synth;
            }
        }
        synths.take()
    }

    /// Reads the parameters: they arrive in so many frames.
    fn mix(&mut self, frames: usize) {
        let (globals, strips) = self.params.split_at(GLOBAL);
        let mut p = RANGES.map(|range| range[2]);
        for (p, (x, range)) in p.iter_mut().zip(globals.iter().zip(RANGES)) {
            *p = within(*x, range);
        }
        self.depths.set([p[global::PUMP], p[global::KEY]], frames);
        self.mixdown.set(&p, frames);
        for (track, params) in self.tracks.iter_mut().zip(strips.chunks_exact(STRIP)) {
            let mut p = [0.; STRIP];
            for (p, (x, range)) in p.iter_mut().zip(params.iter().zip(strip::RANGES)) {
                *p = within(*x, range);
            }
            track.strip.set(&p, frames);
        }
    }

    /// The slot plays what the host has written.
    fn part(&mut self, slot: usize, frame: f64, period: f64, beat: f64, mode: Mode) {
        let written = std::mem::take(&mut self.letter);
        let (records, points) = written.split_at(self.events * EVENT);
        let mut letter = Letter {
            records,
            points,
            period,
            beat,
            origin: self.transport.epoch,
        };
        let track = &mut self.tracks[slot];
        track.sweep(&mut self.crew);
        match mode {
            Mode::Overlay => {
                letter.period = 0.;
                // One is enough for all the notes tried one after the other.
                let free = |p: &&mut Box<Player>| p.role == Role::Extra && p.stays() && p.ended();
                let player = match track.players.iter_mut().find(free) {
                    Some(player) => player,
                    None => self.enter(slot, Role::Extra, frame, false),
                };
                player.play(&letter);
            }
            Mode::Blend if track.players.iter().any(|player| player.plays()) => {
                track.tape.reserve(period, &self.crew.store);
                for player in track.players.iter_mut().filter(|player| player.plays()) {
                    player.edit(frame, &letter);
                }
            }
            _ => {
                track.tape.reserve(period, &self.crew.store);
                for player in &mut track.players {
                    if player.role == Role::Part {
                        player.leave(frame);
                    }
                }
                self.enter(slot, Role::Part, frame, mode == Mode::Gate)
                    .play(&letter);
            }
        }
        self.letter = written;
    }

    fn press(&mut self, slot: usize, stroke: Stroke) {
        let mut players = self.tracks[slot].players.iter_mut();
        let player = match players.find(|p| p.role == Role::Hands && p.stays()) {
            Some(player) => player,
            None => self.enter(slot, Role::Hands, f64::NEG_INFINITY, false),
        };
        player.press(stroke);
    }

    /// Makes the next voices before their time. Those of a chord of the whole
    /// band would take too long for a single block.
    fn prepare(&mut self, frame: f64) {
        for _ in 0..VOICES {
            let players = self.tracks.iter_mut().flat_map(|track| &mut track.players);
            let players = players.map(|player| (player.pending(frame), player));
            let first = players.min_by(|(a, _), (b, _)| a.total_cmp(b));
            match first {
                Some((due, player)) if due < frame + (EARLY * self.rate) as f64 => player.prepare(),
                _ => return,
            }
        }
    }

    /// From the start of the song to a frame.
    fn clock(&self, frame: f64) -> Clock {
        Clock {
            rate: self.rate,
            position: frame - self.transport.epoch,
            period: self.transport.period,
        }
    }

    /// Players and strips, into the buses.
    fn render(&mut self, frame: f64, count: usize) {
        let free = self.tracks.iter().all(|track| track.strip.asleep);
        let clock = self.drift.follow(&self.clock(frame), count, free);
        let (inputs, buses) = self.area.split_at_mut(io::MUSIC);
        let mut under = [[0.; QUANTUM]; 2];
        let [kicks, key] = &mut under;
        for track in &mut self.tracks {
            let voice = &inputs[io::VOICE..io::KEY];
            let kicks = &mut kicks[..count];
            track.play(frame, voice, kicks, &self.fade, &mut self.crew);
        }
        for n in 0..count {
            // Two kicks on the same beat push as much as one.
            kicks[n] = kicks[n].min(1.) * self.depths.at(0, n, &self.fade);
            let back = within(-inputs[io::KEY][n], [0., 1., 0.]);
            key[n] = back * self.depths.at(1, n, &self.fade);
        }
        self.depths.pass(count, &self.fade);
        for (held, signal) in self.under.iter_mut().zip(&mut under) {
            held.pass(&mut signal[..count]);
        }
        // The host writes them only while there is a voice.
        inputs[io::VOICE..].as_flattened_mut().fill(0.);
        buses.as_flattened_mut().fill(0.);
        let mut block = Block {
            count,
            clock: &clock,
            fade: &self.fade,
            under: &under,
            buses,
        };
        let strips = self.tracks.iter_mut().map(|track| &mut track.strip);
        let mut awake = strips.filter(|strip| !strip.asleep);
        loop {
            let mut group: [Option<&mut Strip>; 4] = [0; 4].map(|_| awake.next());
            if group[0].is_none() {
                break;
            }
            strip::render(&mut group, &mut block);
        }
        self.prepare(frame + count as f64);
        if std::mem::take(&mut self.crew.store.short) {
            // Who is not playing needs the memory less than the others.
            for track in self.tracks.iter_mut().filter(|t| t.players.is_empty()) {
                track.tape.erase(&mut self.crew.store);
            }
        }
    }

    /// From the buses to the output. Returns whether there is anything to hear.
    fn finish(&mut self, frame: f64, count: usize) -> bool {
        let clock = self.clock(frame);
        let late = self.latency() as f64;
        let (front, buses) = self.area.split_at_mut(io::MUSIC);
        let [left, right] = &mut front[io::OUT..io::VOICE] else {
            return false;
        };
        let (left, right) = (&mut left[..count], &mut right[..count]);
        self.mixdown
            .render(&clock, buses, [left, right], &self.fade);
        let song = &self.transport;
        let beats = (clock.position - late, song.period, song.beat);
        self.mixdown
            .click(song.playing.then_some(beats), [left, right], &self.fade);
        left.iter().chain(&*right).any(|x| *x != 0.)
    }

    /// Frames between a note and its first sound at the output.
    fn latency(&self) -> usize {
        LATENCY + finish::latency(self.rate)
    }
}

thread_local! {
    static DESK: RefCell<Option<Box<Desk>>> = const { RefCell::new(None) };
}

// Before `desk_open` there is nobody to answer.
fn ask<T>(otherwise: T, question: impl FnOnce(&mut Desk) -> T) -> T {
    DESK.with(|desk| match desk.borrow_mut().as_mut() {
        Some(desk) => question(desk),
        None => otherwise,
    })
}
fn at_slot(slot: u32, act: impl FnOnce(&mut Desk, usize)) {
    if (slot as usize) < SLOTS {
        ask((), |desk| act(desk, slot as usize))
    }
}

/// Starts from nothing, with so many synthesizers ready. Returns the exchange
/// area.
#[no_mangle]
pub extern "C" fn desk_open(rate: f32, players: u32) -> *mut f32 {
    DESK.with(|desk| {
        let mut desk = desk.borrow_mut();
        // The old one gives back its memory first.
        *desk = None;
        let rate = within(rate, [8000., 384000., 48000.]);
        let desk = desk.insert(Box::new(Desk::new(rate, CROWD.min(players as usize))));
        desk.area.as_mut_ptr().cast()
    })
}

#[no_mangle]
pub extern "C" fn desk_params() -> *mut f32 {
    ask(null_mut(), |desk| desk.params.as_mut_ptr())
}

/// Before the first song that somebody listens to while it is played.
#[no_mangle]
pub extern "C" fn desk_rehearse(rate: f32) {
    Desk::new(within(rate, [8000., 384000., 48000.]), 1).rehearse();
}

#[no_mangle]
pub extern "C" fn desk_mix(immediate: u32) {
    ask((), |desk| {
        desk.mix(if immediate == 0 { desk.fade.frames } else { 0 })
    })
}

#[no_mangle]
pub extern "C" fn desk_reserve(players: u32) {
    ask((), |desk| desk.crew.fill(CROWD.min(players as usize)))
}

/// How much memory can be used to play the laps of the parts from a tape, once
/// they have been heard. Zero, the usual, leaves everything to the synthesizers.
#[no_mangle]
pub extern "C" fn desk_tape(bytes: u32) {
    ask((), |desk| desk.crew.store.allow(bytes as usize))
}

/// Room for a part: the events, then the points of their expression.
#[no_mangle]
pub extern "C" fn desk_events(events: u32, points: u32) -> *mut f64 {
    let (events, points) = (events as usize, points as usize);
    if events > EVENTS || points > POINTS {
        return null_mut();
    }
    ask(null_mut(), |desk| {
        desk.events = events;
        desk.letter.resize(events * EVENT + 2 * points, 0.);
        desk.letter.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn desk_part(slot: u32, frame: f64, period: f64, beat: f64, mode: u32) {
    let modes = [Mode::Replace, Mode::Blend, Mode::Overlay, Mode::Gate];
    let mode = modes[mode.min(3) as usize];
    if frame.is_finite() {
        at_slot(slot, |desk, slot| {
            desk.part(slot, frame, period, beat, mode)
        })
    }
}

#[no_mangle]
pub extern "C" fn desk_stop(slot: u32, frame: f64) {
    if frame.is_finite() {
        at_slot(slot, |desk, slot| desk.tracks[slot].stop(frame))
    }
}

#[no_mangle]
pub extern "C" fn desk_voice(slot: u32, frame: f64, on: u32) {
    if frame.is_finite() {
        at_slot(slot, |desk, slot| desk.tracks[slot].admit(frame, on != 0))
    }
}

#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn desk_press(
    slot: u32,
    sound: u32,
    midi: u32,
    velocity: f32,
    seed: u32,
    attack: f32,
    release: f32,
    touch: f32,
    motion: f32,
) {
    let Some(&sound) = SOUNDS.get(sound as usize) else {
        return;
    };
    let knob = |x| within(x, [0., 1., 0.5]);
    let stroke = Stroke {
        sound,
        midi: midi.min(127),
        velocity: within(velocity, [0., 1., 0.]),
        duration: part::LONGEST,
        offset: 0.,
        glide: 0.,
        seed,
        attack: knob(attack),
        release: knob(release),
        touch: knob(touch),
        motion: knob(motion),
    };
    at_slot(slot, |desk, slot| desk.press(slot, stroke))
}

/// 255 lifts every key.
#[no_mangle]
pub extern "C" fn desk_lift(slot: u32, midi: u32) {
    at_slot(slot, |desk, slot| {
        let players = desk.tracks[slot].players.iter_mut();
        players
            .filter(|player| player.role == Role::Hands)
            .for_each(|player| player.lift(midi))
    })
}

#[no_mangle]
pub extern "C" fn desk_transport(epoch: f64, period: f64, beat: f64, playing: u32) {
    ask((), |desk| {
        let rate = desk.rate as f64;
        desk.transport = Transport {
            epoch: sane(epoch, -1e15, 1e15, 0.),
            period: if period >= 1. {
                period.min(1e12)
            } else {
                4. * rate
            },
            beat: if beat >= 1. {
                beat.min(1e12)
            } else {
                0.5 * rate
            },
            playing: playing != 0,
        }
    })
}

/// Players and strips of a block, into the buses of the exchange area.
#[no_mangle]
pub extern "C" fn desk_tracks(frame: f64, count: u32) {
    if frame.is_finite() && count > 0 {
        ask((), |desk| desk.render(frame, QUANTUM.min(count as usize)))
    }
}

/// The buses of a block, into the output. Returns zero when it is silent.
#[no_mangle]
pub extern "C" fn desk_finish(frame: f64, count: u32) -> u32 {
    if !frame.is_finite() || count == 0 {
        return 0;
    }
    ask(0, |desk| {
        desk.finish(frame, QUANTUM.min(count as usize)) as u32
    })
}

#[no_mangle]
pub extern "C" fn desk_render(frame: f64, count: u32) -> u32 {
    desk_tracks(frame, count);
    desk_finish(frame, count)
}

/// Peaks, reductions and loudness since the last look: 16 numbers for the mix,
/// then the level and the reduction of each slot.
#[no_mangle]
pub extern "C" fn desk_meters() -> *const f32 {
    ask(null_mut(), |desk| {
        let (mix, slots) = desk.meters.split_at_mut(METERS);
        desk.mixdown.read(mix);
        for (meters, track) in slots.chunks_exact_mut(2).zip(&mut desk.tracks) {
            let strip = &mut track.strip;
            meters.copy_from_slice(&[strip.peak, strip.reduction]);
            (strip.peak, strip.reduction) = (0., 0.);
        }
        desk.meters.as_mut_ptr()
    })
}

/// Integrated loudness and highest peak start again.
#[no_mangle]
pub extern "C" fn desk_meters_reset() {
    ask((), |desk| desk.mixdown.forget())
}

/// Nobody needs the loudness of a mix that nobody looks at.
#[no_mangle]
pub extern "C" fn desk_measure(on: u32) {
    ask((), |desk| desk.mixdown.measuring = on != 0)
}

#[no_mangle]
pub extern "C" fn desk_latency() -> u32 {
    ask(0, |desk| desk.latency() as u32)
}
