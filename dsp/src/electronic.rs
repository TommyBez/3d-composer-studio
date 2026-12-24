//! Oscillators, organs and electronic basses. Every envelope and slow movement
//! is a function of the time since the attack, so a note resumed in the middle
//! continues exactly where it would have been.
use crate::math::{sine, Bank, Chunk, Filter, Noise, CHUNK};
use crate::simd::F4;
use crate::{Driver, Gesture, Note, Sound};

mod basses;
mod leads;
mod organs;
mod osc;
mod pads;
pub use organs::Rotary;

pub(crate) struct Electronic {
    key: Key,
    model: Model,
    capacitor: Option<Bank>,
}

macro_rules! models {
    ($($name:ident in $family:ident),* $(,)?) => {
        enum Model {
            $($name($family::$name)),*
        }
        impl Model {
            fn new(sound: Sound, key: &mut Key) -> Self {
                match sound {
                    $(Sound::$name => Self::$name($family::$name::new(key)),)*
                    _ => unreachable!(),
                }
            }
            fn render(&mut self, key: &mut Key, left: &mut Chunk, right: &mut Chunk) {
                match self {
                    $(Self::$name(model) => model.render(key, left, right)),*
                }
            }
        }
    };
}
models! {
    Church in organs,
    Gospel in organs,
    Supersaw in leads,
    Acid in leads,
    Sync in leads,
    Hoover in leads,
    Chip in leads,
    Theremin in leads,
    Stab in leads,
    Synthbrass in leads,
    Synthstrings in pads,
    Glass in pads,
    Sweep in pads,
    Vox in pads,
    Reese in basses,
    Eight in basses,
    Fmbass in basses,
    Wobble in basses,
}

// What a player controls while a key is held, common to every patch.
struct Key {
    gesture: Gesture,
    noise: Noise,
    hz: f32,
    rate: f32,
    velocity: f32,
    // Velocity and touch together: how hard the note is played.
    energy: f32,
    touch: f32,
    motion: f32,
    // Semitones from the previous note of a connected phrase.
    tied: bool,
    glide: f32,
    elapsed: f32,
    // Seconds from the attack to the release.
    end: f32,
    chunks: u32,
    sway: f32,
    // Cycles per sample, bends included, and the pressure of a sung gesture.
    pitch: Chunk,
    pressure: Chunk,
    // Where the last chunk left the pitch.
    bent: Option<f32>,
}

impl Key {
    fn new(n: &Note) -> Self {
        let mut noise = Noise(n.seed);
        let sway = noise.next().abs();
        Self {
            gesture: n.gesture,
            noise,
            hz: n.hz,
            rate: n.rate,
            velocity: n.v,
            energy: (n.touch * 0.68 + 0.32 * n.v).clamp(0.01, 1.),
            touch: n.touch,
            motion: n.motion,
            tied: n.glide != 0.,
            glide: if n.gesture.present() { 0. } else { n.glide },
            elapsed: n.elapsed,
            end: n.elapsed + n.gate,
            chunks: 0,
            sway,
            pitch: [0.; CHUNK],
            pressure: [1.; CHUNK],
            bent: None,
        }
    }

    fn time(&self) -> f32 {
        self.elapsed + (self.chunks * CHUNK as u32) as f32 / self.rate
    }

    // One chunk later.
    fn next(&self) -> f32 {
        self.time() + CHUNK as f32 / self.rate
    }

    // The values of a slow control over the current chunk.
    #[inline(always)]
    fn line(&self, at: impl Fn(f32) -> f32) -> Chunk {
        ramp(at(self.time()), at(self.next()))
    }

    // Follow the gesture and a bend expressed in semitones.
    #[inline(always)]
    fn tune(&mut self, bend: impl Fn(&Self, f32) -> f32) {
        let cycle = self.hz / self.rate;
        let at = |t| cycle * (bend(self, t) / 12.).exp2();
        let to = at(self.next());
        self.pitch = ramp(self.bent.unwrap_or_else(|| at(self.time())), to);
        self.bent = Some(to);
        if self.gesture.present() {
            for (pitch, pressure) in self.pitch.iter_mut().zip(&mut self.pressure) {
                let (ratio, force) = self.gesture.tick();
                *pitch *= ratio;
                *pressure = force;
            }
        }
    }

    // The slide of a connected phrase, in semitones.
    fn slide(&self, t: f32, seconds: f32) -> f32 {
        if self.glide == 0. {
            0.
        } else {
            self.glide * fall(t, seconds)
        }
    }

    // The hand waits before it starts to shake. A sung line brings its own.
    fn vibrato(&self, t: f32, speed: f32, semitones: f32, delay: f32) -> f32 {
        let own = if self.gesture.present() { 0.2 } else { 1. };
        own * semitones * ease((t - delay) * 2.6) * sine(t * speed + self.sway)
    }

    // A factor that opens a filter with the force of the playing.
    fn open(&self, octaves: f32) -> f32 {
        ((self.energy - 0.6) * octaves).exp2()
    }
}

fn ramp(from: f32, to: f32) -> Chunk {
    let slope = (to - from) / CHUNK as f32;
    std::array::from_fn(|i| from + slope * i as f32)
}

// Four slow controls side by side, evaluated once per chunk.
#[derive(Default)]
struct Lanes(Option<F4>);
impl Lanes {
    #[inline(always)]
    fn follow(&mut self, key: &Key, at: impl Fn(f32) -> F4) -> [F4; CHUNK] {
        let to = at(key.next());
        let from = self.0.replace(to).unwrap_or_else(|| at(key.time()));
        let slope = (to - from) * F4::splat(1. / CHUNK as f32);
        std::array::from_fn(|i| from + slope * F4::splat(i as f32))
    }
}

// The exponential fall of an envelope.
fn fall(t: f32, seconds: f32) -> f32 {
    (-t.max(0.) / seconds).exp()
}

fn ease(x: f32) -> f32 {
    let x = x.clamp(0., 1.);
    x * x * (3. - 2. * x)
}

impl Electronic {
    pub fn play(n: &Note) -> (Driver, f32, f32, f32) {
        // Attack and release in seconds, level at middle C, and the decibels
        // that each octave above it adds to keep the loudness even.
        let (rise, release, level, tilt) = match n.sound {
            Sound::Church => (0.004, 1.15, 0.044, -0.7),
            Sound::Gospel => (0.0012, 0.09, 0.050, -0.1),
            Sound::Supersaw => (0.004, 0.42, 0.052, 0.1),
            Sound::Acid => (0.0022, 0.075, 0.272, -0.6),
            Sound::Sync => (0.004, 0.24, 0.115, 0.3),
            Sound::Hoover => (0.012, 0.5, 0.157, -0.3),
            Sound::Chip => (0.0008, 0.05, 0.193, 0.1),
            Sound::Theremin => (0.062, 0.3, 0.144, 0.1),
            Sound::Stab => (0.0012, 0.2, 0.106, 0.9),
            Sound::Synthbrass => (0.011, 0.3, 0.102, 0.),
            Sound::Synthstrings => (0.075, 0.95, 0.092, -0.4),
            Sound::Glass => (0.004, 1.6, 0.069, 0.1),
            Sound::Sweep => (0.11, 1.5, 0.086, 0.),
            Sound::Vox => (0.07, 0.8, 0.190, -2.6),
            Sound::Reese => (0.006, 0.14, 0.308, -0.4),
            Sound::Eight => (0.0012, 0.2, 0.223, -1.0),
            Sound::Fmbass => (0.0012, 0.13, 0.599, -0.2),
            Sound::Wobble => (0.004, 0.11, 0.236, -0.2),
            _ => unreachable!(),
        };
        let mut key = Key::new(n);
        let model = Model::new(n.sound, &mut key);
        let octaves = (n.hz / 261.6).log2();
        let gain = level * n.v * (tilt * octaves / 6.02).exp2();
        use Sound::*;
        let clips = matches!(
            n.sound,
            Acid | Hoover | Stab | Synthbrass | Reese | Eight | Fmbass | Wobble
        );
        let voice = Self {
            key,
            model,
            capacitor: clips.then(|| Bank::new([Filter::capacitor(n.rate); 4])),
        };
        (Driver::Electronic(voice), rise, release, gain)
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        *left = [0.; CHUNK];
        *right = [0.; CHUNK];
        self.model.render(&mut self.key, left, right);
        if let Some(capacitor) = &mut self.capacitor {
            for (l, r) in left.iter_mut().zip(right.iter_mut()) {
                let x = F4::new([*l, *r, 0., 0.]);
                let out = capacitor.tick(x).2;
                (*l, *r) = (out.first(), out.second());
            }
        }
        for i in 0..CHUNK {
            left[i] *= self.key.pressure[i];
            right[i] *= self.key.pressure[i];
        }
        self.key.chunks += 1;
    }
}

#[cfg(test)]
mod tests;
