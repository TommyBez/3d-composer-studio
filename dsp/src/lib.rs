//! The studio of the browser worklet and of the export renderer: instruments,
//! mixing desk, rooms and finishing. No audio files, soundfonts or network
//! imports are used by the kernel.
mod amp;
mod board;
mod clock;
mod desk;
mod drive;
mod dynamics;
mod echo;
mod electronic;
mod finish;
mod flute;
mod gesture;
mod hands;
mod jingles;
mod kit;
mod kits;
use gesture::Gesture;
mod mallet;
mod master;
mod math;
mod meter;
mod motion;
mod piano;
mod plucked;
mod resonance;
mod simd;
mod space;
mod strike;
mod sustained;
mod synth;
mod tally;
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
    Nylon,
    Steel,
    Twelve,
    Clean,
    Muted,
    Crunch,
    Distortion,
    Banjo,
    Mandolin,
    Ukulele,
    Harp,
    Sitar,
    Koto,
    Oud,
    Dulcimer,
    Pizzicato,
    Harpsichord,
    Clavinet,
    Honkytonk,
    Wurlitzer,
    Digital,
    Toy,
    Upright,
    Pick,
    Fretless,
    Slap,
    Kalimba,
    Marimba,
    Vibraphone,
    Xylophone,
    Glockenspiel,
    Celesta,
    Musicbox,
    Tubular,
    Steeldrum,
    Timpani,
    Violin,
    Viola,
    Cello,
    Contrabass,
    Fiddle,
    Erhu,
    Trumpet,
    Mutedtrumpet,
    Flugelhorn,
    Trombone,
    Horn,
    Tuba,
    Brass,
    Piccolo,
    Recorder,
    Panflute,
    Shakuhachi,
    Whistle,
    Ocarina,
    Clarinet,
    Oboe,
    Englishhorn,
    Bassoon,
    Soprano,
    Alto,
    Tenor,
    Baritone,
    Duduk,
    Bagpipe,
    Harmonica,
    Melodica,
    Accordion,
    Bandoneon,
    Aahs,
    Oohs,
    Diva,
    Church,
    Gospel,
    Supersaw,
    Acid,
    Sync,
    Hoover,
    Chip,
    Theremin,
    Stab,
    Synthbrass,
    Synthstrings,
    Glass,
    Sweep,
    Vox,
    Reese,
    Eight,
    Fmbass,
    Wobble,
    Tr808,
    Tr909,
    Linn,
    Electro,
    Trapkit,
    Dusty,
    Rock,
    Brushes,
    Jazz,
    Orchestral,
    Industrial,
    Congas,
    Bongos,
    Timbales,
    Cowbell,
    Claves,
    Woodblock,
    Guiro,
    Cabasa,
    Maracas,
    Agogo,
    Triangle,
    Castanets,
    Clap,
    Snap,
    Sleigh,
    Cuica,
    Surdo,
    Cajon,
    Djembe,
    Darbuka,
    Tabla,
    Taiko,
}
impl Sound {
    fn within(self, first: Sound, last: Sound) -> bool {
        (first as u32..=last as u32).contains(&(self as u32))
    }
    // Sounds played on the keys of a drummer's General MIDI map.
    fn is_kit(self) -> bool {
        matches!(self, Sound::Acoustic | Sound::Machine)
            || self.within(Sound::Tr808, Sound::Industrial)
    }
    // The open stroke that a key cuts short on the same object.
    fn damps(self, key: u32) -> Option<u32> {
        match (self, key) {
            (s, 42 | 44 | 46) if s.is_kit() => Some(46),
            (Sound::Congas, 62) => Some(63),
            (Sound::Triangle, 80) => Some(81),
            (Sound::Cuica, 78 | 79) => Some(79),
            (Sound::Surdo, 86) => Some(87),
            (Sound::Tabla, 99) => Some(99),
            _ => None,
        }
    }
}
// In the order of src/music/catalog.ts. Append only.
const SOUNDS: [Sound; 142] = [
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
    Sound::Nylon,
    Sound::Steel,
    Sound::Twelve,
    Sound::Clean,
    Sound::Muted,
    Sound::Crunch,
    Sound::Distortion,
    Sound::Banjo,
    Sound::Mandolin,
    Sound::Ukulele,
    Sound::Harp,
    Sound::Sitar,
    Sound::Koto,
    Sound::Oud,
    Sound::Dulcimer,
    Sound::Pizzicato,
    Sound::Harpsichord,
    Sound::Clavinet,
    Sound::Honkytonk,
    Sound::Wurlitzer,
    Sound::Digital,
    Sound::Toy,
    Sound::Upright,
    Sound::Pick,
    Sound::Fretless,
    Sound::Slap,
    Sound::Kalimba,
    Sound::Marimba,
    Sound::Vibraphone,
    Sound::Xylophone,
    Sound::Glockenspiel,
    Sound::Celesta,
    Sound::Musicbox,
    Sound::Tubular,
    Sound::Steeldrum,
    Sound::Timpani,
    Sound::Violin,
    Sound::Viola,
    Sound::Cello,
    Sound::Contrabass,
    Sound::Fiddle,
    Sound::Erhu,
    Sound::Trumpet,
    Sound::Mutedtrumpet,
    Sound::Flugelhorn,
    Sound::Trombone,
    Sound::Horn,
    Sound::Tuba,
    Sound::Brass,
    Sound::Piccolo,
    Sound::Recorder,
    Sound::Panflute,
    Sound::Shakuhachi,
    Sound::Whistle,
    Sound::Ocarina,
    Sound::Clarinet,
    Sound::Oboe,
    Sound::Englishhorn,
    Sound::Bassoon,
    Sound::Soprano,
    Sound::Alto,
    Sound::Tenor,
    Sound::Baritone,
    Sound::Duduk,
    Sound::Bagpipe,
    Sound::Harmonica,
    Sound::Melodica,
    Sound::Accordion,
    Sound::Bandoneon,
    Sound::Aahs,
    Sound::Oohs,
    Sound::Diva,
    Sound::Church,
    Sound::Gospel,
    Sound::Supersaw,
    Sound::Acid,
    Sound::Sync,
    Sound::Hoover,
    Sound::Chip,
    Sound::Theremin,
    Sound::Stab,
    Sound::Synthbrass,
    Sound::Synthstrings,
    Sound::Glass,
    Sound::Sweep,
    Sound::Vox,
    Sound::Reese,
    Sound::Eight,
    Sound::Fmbass,
    Sound::Wobble,
    Sound::Tr808,
    Sound::Tr909,
    Sound::Linn,
    Sound::Electro,
    Sound::Trapkit,
    Sound::Dusty,
    Sound::Rock,
    Sound::Brushes,
    Sound::Jazz,
    Sound::Orchestral,
    Sound::Industrial,
    Sound::Congas,
    Sound::Bongos,
    Sound::Timbales,
    Sound::Cowbell,
    Sound::Claves,
    Sound::Woodblock,
    Sound::Guiro,
    Sound::Cabasa,
    Sound::Maracas,
    Sound::Agogo,
    Sound::Triangle,
    Sound::Castanets,
    Sound::Clap,
    Sound::Snap,
    Sound::Sleigh,
    Sound::Cuica,
    Sound::Surdo,
    Sound::Cajon,
    Sound::Djembe,
    Sound::Darbuka,
    Sound::Tabla,
    Sound::Taiko,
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
    Plucked(plucked::Plucked),
    Sustained(sustained::Sustained),
    Electronic(electronic::Electronic),
    Kits(kits::Kits),
    Hands(hands::Hands),
}

struct Voice {
    driver: Driver,
    midi: u32,
    seed: u32,
    // Samples left to play, and how many of them follow the release.
    remaining: u32,
    tail: u32,
    // Samples before the release, after the current chunk.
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
    fn new(n: &Note, attack: f32) -> Self {
        use Sound::*;
        let (driver, rise, decay, gain) = match n.sound {
            Grand | House | Tine | Electric | Pluck | Bell => mallet::Mallet::play(n),
            // The lanes added to the original kits have models of their own.
            Acoustic | Machine if matches!(n.midi, 39 | 51 | 53 | 56) => kits::Kits::play(n),
            Acoustic | Machine | Tambourine | Shaker => kit::Kit::play(n),
            Flute => flute::Flute::play(n),
            s if s.within(Nylon, Timpani) => plucked::Plucked::play(n),
            s if s.within(Violin, Diva) => sustained::Sustained::play(n),
            s if s.within(Church, Wobble) => electronic::Electronic::play(n),
            s if s.within(Tr808, Industrial) => kits::Kits::play(n),
            s if s.within(Congas, Taiko) => hands::Hands::play(n),
            _ => synth::Synth::play(n),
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
        let ring = decay * n.length;
        let tail = (ring * n.rate).ceil() as u32;
        Self {
            driver,
            midi: n.midi,
            seed: n.seed,
            duration,
            remaining: duration + tail,
            tail,
            left: [0.; CHUNK],
            right: [0.; CHUNK],
            envelope: [0.; CHUNK + 1],
            cursor: CHUNK,
            attack_pole: pole(rise.max(0.00005), n.rate),
            release: powers(pole(ring * 0.154, n.rate)),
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

    // Samples before the release, zero once the key is up.
    fn held(&self) -> u32 {
        self.remaining.saturating_sub(self.tail)
    }

    // The key goes up after so many samples from now, even inside a chunk.
    fn hold(&mut self, samples: u32) {
        self.duration = samples;
        self.remaining = samples + self.tail;
        self.shape();
    }

    // Closing the hi-hat cuts an open one short. So does the hand that stops a
    // triangle or a surdo.
    fn choke(&mut self, rate: f32) {
        self.release = powers(pole(0.004, rate));
        self.tail = self.remaining.min((0.031 * rate) as u32);
        self.hold(0);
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
                    Driver::Plucked(model) => model.render(&mut self.left, &mut self.right),
                    Driver::Sustained(model) => model.render(&mut self.left, &mut self.right),
                    Driver::Electronic(model) => model.render(&mut self.left, &mut self.right),
                    Driver::Kits(model) => model.render(&mut self.left, &mut self.right),
                    Driver::Hands(model) => model.render(&mut self.left, &mut self.right),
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

// Silence, in seconds, after which nothing is left of the last note: neither
// in the soundboard nor in the amplifier.
const REST: f32 = 0.35;

// A synthesizer, with everything that the notes of a track share.
struct Engine {
    board: board::Board,
    amp: amp::Amp,
    rotary: electronic::Rotary,
    gesture: Gesture,
    rate: f32,
    voices: Vec<Voice>,
    // Samples of silence so far, and how many of them are a rest.
    still: usize,
    rest: usize,
    output: [f32; BLOCK * 2],
}
impl Engine {
    fn new(rate: f32) -> Self {
        Self::over(Vec::with_capacity(POLYPHONY), rate)
    }
    fn over(voices: Vec<Voice>, rate: f32) -> Self {
        let rest = (REST * rate) as usize;
        Self {
            rate,
            board: board::Board::new(rate),
            amp: amp::Amp::new(rate),
            rotary: electronic::Rotary::new(rate),
            voices,
            gesture: Gesture::default(),
            still: rest,
            rest,
            output: [0.0; BLOCK * 2],
        }
    }
    // As good as new, with the same memory for the voices.
    fn reset(&mut self, rate: f32) {
        let mut voices = std::mem::take(&mut self.voices);
        voices.clear();
        *self = Self::over(voices, rate);
    }
    fn add(&mut self, n: Note, attack: f32) {
        let voice = Voice::new(&n, attack);
        self.join(&n, voice);
    }
    // The voice of a note, starting with the next sample.
    fn join(&mut self, n: &Note, voice: Voice) {
        if let Some(open) = n.sound.damps(n.midi) {
            for held in &mut self.voices {
                if held.midi == open {
                    held.choke(n.rate);
                }
            }
        }
        self.board.select(n.sound, n.length);
        self.amp.select(n);
        self.rotary.select(n);
        self.still = 0;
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
    // Whether the last note has died away.
    fn rests(&self) -> bool {
        self.voices.is_empty() && self.still >= self.rest
    }
    // Writes the next samples over two silent buses.
    fn mix(&mut self, left: &mut [f32], right: &mut [f32]) {
        let mut done = 0;
        while done < left.len() && !self.rests() {
            // The rest begins at the same sample however the stream is split,
            // because the rotary speaker stops turning there.
            let ringing = self.voices.iter().map(|v| v.remaining as usize).max();
            let rest = self.rest.saturating_sub(self.still);
            let size = rest.max(ringing.unwrap_or(0)).min(left.len() - done);
            let (l, r) = (&mut left[done..done + size], &mut right[done..done + size]);
            for voice in &mut self.voices {
                voice.process(l, r);
            }
            self.board.render(l, r);
            self.amp.render(l, r);
            self.rotary.render(l, r);
            self.voices.retain(|v| v.remaining > 0);
            let quiet = |(l, r): &(&f32, &f32)| l.abs().max(r.abs()) < 1e-9;
            let still = l.iter().zip(&*r).rev().take_while(quiet).count();
            self.still = if still == size {
                self.still + size
            } else {
                still
            };
            done += size;
        }
    }
    fn render(&mut self, n: usize) {
        let mut output = self.output;
        output[..n * 2].fill(0.0);
        let (l, r) = output[..n * 2].split_at_mut(n);
        self.mix(l, r);
        self.output = output;
    }
}

// The exports below drive a single synthesizer, for tests and dry renders.
thread_local! {
    static ENGINE:RefCell<Engine>=RefCell::new(Engine::new(44100.0));
}

#[no_mangle]
pub extern "C" fn init(rate: f32) -> *const f32 {
    ENGINE.with(|state| {
        let mut engine = state.borrow_mut();
        engine.reset(rate);
        engine.output.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn expression(pitch: f32, pressure: f32) {
    ENGINE.with(|state| state.borrow_mut().gesture.push(pitch, pressure));
}

// A note as a score writes it. Times are in seconds, the controls go from zero
// to one with the character of the instrument in the middle.
#[derive(Clone, Copy)]
struct Stroke {
    sound: Sound,
    midi: u32,
    velocity: f32,
    duration: f32,
    // How long ago it started, for one resumed in the middle.
    offset: f32,
    glide: f32,
    seed: u32,
    attack: f32,
    release: f32,
    touch: f32,
    motion: f32,
}
impl Stroke {
    fn note(&self, mut gesture: Gesture, rate: f32) -> Note {
        gesture.start(self.offset, self.duration, rate);
        Note {
            gesture,
            sound: self.sound,
            midi: self.midi,
            hz: 440.0 * ((self.midi as f32 - 69.0) / 12.0).exp2(),
            v: self.velocity.clamp(0.0, 1.0),
            rate,
            gate: self.duration.max(0.002),
            elapsed: self.offset.max(0.0),
            glide: self.glide,
            seed: self.seed | 1,
            touch: self.touch,
            motion: self.motion,
            length: 2.0_f32.powf((self.release - 0.5) * 2.8),
        }
    }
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
    release: f32,
    touch: f32,
    motion: f32,
) {
    let Some(&sound) = SOUNDS.get(id as usize) else {
        return;
    };
    let stroke = Stroke {
        sound,
        midi,
        velocity,
        duration,
        offset,
        glide,
        seed,
        attack,
        release,
        touch,
        motion,
    };
    ENGINE.with(|state| {
        let mut engine = state.borrow_mut();
        let gesture = std::mem::take(&mut engine.gesture);
        let n = stroke.note(gesture, engine.rate);
        engine.add(n, attack)
    })
}

#[no_mangle]
pub extern "C" fn process(frames: usize) {
    ENGINE.with(|state| state.borrow_mut().render(frames.min(BLOCK)))
}

#[cfg(test)]
mod tests;
