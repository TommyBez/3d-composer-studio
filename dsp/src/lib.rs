//! Stereo instruments for the browser worklet and export renderer.
//! No audio files, soundfonts or network imports are used by the kernel.
mod board;
mod flute;
mod gesture;
mod jingles;
mod kit;
use gesture::Gesture;
mod mallet;
mod master;
mod math;
mod piano;
mod resonance;
mod simd;
mod synth;
use math::{pole, powers, Chunk, CHUNK};
use std::cell::RefCell;

const BLOCK: usize = 512;
const POLYPHONY: usize = 48;

#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
enum Sound {
    Grand,
    House,
    Tine,
    Electric,
    Pluck,
    Bell,
    Organ,
    Poly,
    Pad,
    Strings,
    Lead,
    Pulse,
    Flute,
    Analog,
    Sub,
    Acoustic,
    Machine,
    Tambourine,
    Shaker,
}
const SOUNDS: [Sound; 19] = [
    Sound::Grand,
    Sound::House,
    Sound::Tine,
    Sound::Electric,
    Sound::Pluck,
    Sound::Bell,
    Sound::Organ,
    Sound::Poly,
    Sound::Pad,
    Sound::Strings,
    Sound::Lead,
    Sound::Pulse,
    Sound::Flute,
    Sound::Analog,
    Sound::Sub,
    Sound::Acoustic,
    Sound::Machine,
    Sound::Tambourine,
    Sound::Shaker,
];

struct Note {
    gesture: Gesture,
    sound: Sound,
    midi: u32,
    hz: f32,
    v: f32,
    rate: f32,
    elapsed: f32,
    gate: f32,
    glide: f32,
    seed: u32,
    touch: f32,
    motion: f32,
    length: f32,
}

// The maximum 48 voices occupy a single preallocated slab. Boxing here
// would allocate on the audio thread at every note-on.
#[expect(
    clippy::large_enum_variant,
    reason = "constant-size slots keep the render loop allocation-free"
)]
enum Driver {
    Strings(mallet::Mallet),
    Synth(synth::Synth),
    Flute(flute::Flute),
    Percussion(kit::Kit),
}

struct Voice {
    driver: Driver,
    open_hat: bool,
    remaining: u32,
    duration: u32,
    // The rendered chunk and the position of the next sample to mix. The
    // envelope starts with its value just before the chunk.
    left: Chunk,
    right: Chunk,
    envelope: [f32; CHUNK + 1],
    cursor: usize,
    attack_pole: f32,
    release: Chunk,
    gain: f32,
}
impl Voice {
    fn new(n: Note, attack: f32) -> Self {
        use Sound::*;
        let (driver, rise, decay, gain) = match n.sound {
            Grand | House | Tine | Electric | Pluck | Bell => mallet::Mallet::play(&n),
            Acoustic | Machine | Tambourine | Shaker => kit::Kit::play(&n),
            Flute => flute::Flute::play(&n),
            _ => synth::Synth::play(&n),
        };
        let duration = (n.gate * n.rate).round() as u32;
        // The middle position is the instrument's own attack. Beyond it,
        // smooth even a percussion transient into a bowed onset.
        let rise = if n.elapsed > 0.0 {
            0.003
        } else {
            rise * 2.0_f32.powf(3.0 * (attack - 0.5))
                + ((attack - 0.5).max(0.0) * 2.0).powi(3) * 0.46
        };
        let tail = decay * n.length;
        Self {
            driver,
            open_hat: n.midi == 46 && matches!(n.sound, Acoustic | Machine),
            duration,
            remaining: duration + (tail * n.rate).ceil() as u32,
            left: [0.; CHUNK],
            right: [0.; CHUNK],
            envelope: [0.; CHUNK + 1],
            cursor: CHUNK,
            attack_pole: pole(rise.max(0.00005), n.rate),
            release: powers(pole(tail * 0.154, n.rate)),
            gain,
        }
    }

    // Continue the envelope from the next sample to mix.
    fn shape(&mut self) {
        let attack = 1.0 - self.attack_pole;
        let mut env = self.envelope[self.cursor];
        let ahead = &mut self.envelope[self.cursor + 1..];
        let held = (self.duration as usize).min(ahead.len());
        let (hold, fade) = ahead.split_at_mut(held);
        for i in 0..held {
            let next = env + attack * (1.0 - env);
            // A settled attack stays on the same value up to the release.
            if next == env {
                hold[i..].fill(env);
                break;
            }
            env = next;
            hold[i] = env;
        }
        self.duration -= held as u32;
        for (slot, power) in fade.iter_mut().zip(&self.release) {
            *slot = env * power;
        }
    }

    // Closing the hi-hat cuts an open one short, even inside a chunk.
    fn choke(&mut self, rate: f32) {
        self.duration = 0;
        self.release = powers(pole(0.004, rate));
        self.remaining = self.remaining.min((0.031 * rate) as u32);
        self.shape();
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        let count = (self.remaining as usize).min(left.len());
        let mut done = 0;
        while done < count {
            if self.cursor == CHUNK {
                match &mut self.driver {
                    Driver::Strings(model) => model.render(&mut self.left, &mut self.right),
                    Driver::Synth(model) => model.render(&mut self.left, &mut self.right),
                    Driver::Flute(model) => model.render(&mut self.left, &mut self.right),
                    Driver::Percussion(model) => model.render(&mut self.left, &mut self.right),
                }
                self.envelope[0] = self.envelope[CHUNK];
                self.cursor = 0;
                self.shape();
            }
            let size = (CHUNK - self.cursor).min(count - done);
            let from = self.cursor..self.cursor + size;
            let env = &self.envelope[self.cursor + 1..][..size];
            for (bus, chunk) in [(&mut *left, &self.left), (&mut *right, &self.right)] {
                let bus = &mut bus[done..done + size];
                for ((out, x), env) in bus.iter_mut().zip(&chunk[from.clone()]).zip(env) {
                    *out += x * (env * self.gain);
                }
            }
            self.cursor += size;
            done += size;
        }
        self.remaining -= count as u32;
    }
}

struct Engine {
    board: board::Board,
    gesture: Gesture,
    rate: f32,
    voices: Vec<Voice>,
    output: [f32; BLOCK * 2],
}
impl Engine {
    fn new(rate: f32) -> Self {
        Self {
            rate,
            board: board::Board::new(rate),
            voices: Vec::with_capacity(POLYPHONY),
            gesture: Gesture::default(),
            output: [0.0; BLOCK * 2],
        }
    }
    fn add(&mut self, n: Note, attack: f32) {
        if matches!(n.sound, Sound::Acoustic | Sound::Machine) && matches!(n.midi, 42 | 46) {
            for held in &mut self.voices {
                if held.open_hat {
                    held.choke(n.rate);
                }
            }
        }
        self.board.select(n.sound, n.length);
        let voice = Voice::new(n, attack);
        if self.voices.len() == POLYPHONY {
            let victim = self
                .voices
                .iter()
                .enumerate()
                .min_by_key(|(_, v)| v.remaining)
                .unwrap()
                .0;
            self.voices[victim] = voice;
        } else {
            self.voices.push(voice);
        }
    }
    fn render(&mut self, n: usize) {
        self.output[..n * 2].fill(0.0);
        let (l, r) = self.output[..n * 2].split_at_mut(n);
        for voice in &mut self.voices {
            voice.process(l, r);
        }
        self.board.render(l, r);
        self.voices.retain(|v| v.remaining > 0);
    }
}

// One WASM instance per track. Only init reserves heap storage.
thread_local! {
    static ENGINE:RefCell<Engine>=RefCell::new(Engine::new(44100.0));
}

#[no_mangle]
pub extern "C" fn init(rate: f32) -> *const f32 {
    ENGINE.with(|state| {
        let mut engine = state.borrow_mut();
        engine.rate = rate;
        engine.board = board::Board::new(rate);
        engine.voices.clear();
        engine.gesture = Gesture::default();
        engine.output.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn expression(pitch: f32, pressure: f32) {
    ENGINE.with(|state| state.borrow_mut().gesture.push(pitch, pressure));
}

#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn note(
    id: u32,
    midi: u32,
    velocity: f32,
    duration: f32,
    offset: f32,
    glide: f32,
    seed: u32,
    attack: f32,
    length: f32,
    touch: f32,
    motion: f32,
) {
    let Some(&sound) = SOUNDS.get(id as usize) else {
        return;
    };
    ENGINE.with(|state| {
        let mut engine = state.borrow_mut();
        let hz = 440.0 * ((midi as f32 - 69.0) / 12.0).exp2();
        let mut gesture = std::mem::take(&mut engine.gesture);
        gesture.start(offset, duration, engine.rate);
        let n = Note {
            gesture,
            sound,
            midi,
            hz,
            v: velocity.clamp(0.0, 1.0),
            rate: engine.rate,
            gate: duration.max(0.002),
            elapsed: offset.max(0.0),
            glide,
            seed: seed | 1,
            touch,
            motion,
            length: 2.0_f32.powf((length - 0.5) * 2.8),
        };
        engine.add(n, attack)
    })
}

#[no_mangle]
pub extern "C" fn process(frames: usize) {
    ENGINE.with(|state| state.borrow_mut().render(frames.min(BLOCK)))
}

#[cfg(test)]
mod tests;
