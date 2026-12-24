//! What a track plays: its notes in order of time, lap after lap, and the
//! gate that its kicks open.
use super::{sane, EVENT};
use crate::gesture::Gesture;
use crate::{Stroke, SOUNDS};

/// The longest note, in seconds. A key held by hand asks for all of it.
pub const LONGEST: f32 = 600.;
/// The first kick of every kit.
const KICK: u32 = 36;

/// A part as the host writes it: the records of its notes, the points of their
/// expression, the frames of a lap and of a quarter note, and the first frame
/// of the song.
#[derive(Default)]
pub struct Letter<'a> {
    pub records: &'a [f64],
    pub points: &'a [f64],
    pub period: f64,
    pub beat: f64,
    pub origin: f64,
}

struct Event {
    frame: f64,
    stroke: Stroke,
    // Where its expression starts, and how many points it has.
    points: [usize; 2],
}
impl Event {
    /// Nothing without a time or a sound can be played.
    fn read(record: &[f64]) -> Option<Self> {
        let sound = *SOUNDS.get((record[1] >= 0.).then_some(record[1] as usize)?)?;
        let number = |at: usize, low, high, usual| sane(record[at], low, high, usual) as f32;
        let knob = |at| number(at, 0., 1., 0.5);
        record[0].is_finite().then_some(Self {
            frame: record[0],
            stroke: Stroke {
                sound,
                midi: number(2, 0., 127., 0.) as u32,
                velocity: number(3, 0., 1., 0.),
                duration: number(4, 0., LONGEST as f64, 0.),
                offset: number(5, 0., LONGEST as f64, 0.),
                glide: number(6, -127., 127., 0.),
                seed: record[7] as u32,
                attack: knob(8),
                release: knob(9),
                touch: knob(10),
                motion: knob(11),
            },
            points: [record[12] as usize, record[13] as usize],
        })
    }
}

/// A place in a part: a note, the lap it is played in, and its frame, which is
/// infinity after the last one.
#[derive(Clone, Copy)]
pub struct Cursor {
    note: usize,
    lap: f64,
    pub due: f64,
}

/// A list of notes.
#[derive(Default)]
pub struct Part {
    events: Vec<Event>,
    points: Vec<[f32; 2]>,
    // Frames in a lap, or zero for a list that is played once.
    period: f64,
    // The first frame of the song.
    origin: f64,
    /// What it plays in a lap, as a number. None if the laps are not alike.
    pub key: Option<u64>,
}
impl Part {
    pub fn read(&mut self, letter: &Letter) {
        let points = letter.points.chunks_exact(2);
        self.points.clear();
        self.points
            .extend(points.map(|p| [0, 1].map(|i| sane(p[i], -1e4, 1e4, 0.) as f32)));
        self.events.clear();
        let records = letter.records.chunks_exact(EVENT);
        self.events.extend(records.filter_map(Event::read));
        self.period = if letter.period >= 1. {
            letter.period
        } else {
            0.
        };
        self.origin = letter.origin;
        // More frames than this no tape could ever hold.
        let laps = (1.0..1e9).contains(&self.period);
        let whole = self.period.fract() == 0. && self.origin.fract() == 0.;
        self.key = (laps && whole).then(|| self.sum());
    }

    // The same notes at the same points of the lap give the same number, from
    // wherever the list starts.
    fn sum(&self) -> u64 {
        let mix = |sum: u64, x: u64| {
            let sum = (sum ^ x).wrapping_mul(0x9E37_79B9_7F4A_7C15);
            sum ^ sum >> 29
        };
        let whole = self.events.iter().filter(|e| e.stroke.offset == 0.);
        let notes = whole.map(|e| {
            let s = &e.stroke;
            let at = self.point((e.frame + 0.5).floor()) as u64;
            let name = (s.sound as u64) << 40 | (s.midi as u64) << 32 | s.seed as u64;
            let controls = [
                s.velocity, s.duration, s.glide, s.attack, s.release, s.touch, s.motion,
            ];
            let points = self.points_of(e).flatten();
            let numbers = controls.iter().chain(points).map(|x| x.to_bits() as u64);
            [at, name].into_iter().chain(numbers).fold(1, mix)
        });
        notes.fold(self.period.to_bits(), u64::wrapping_add)
    }

    /// Frames from the start of the lap.
    pub fn point(&self, frame: f64) -> usize {
        (frame - self.origin).rem_euclid(self.period) as usize
    }
    pub fn period(&self) -> usize {
        self.period as usize
    }

    pub fn first(&self) -> Cursor {
        self.cursor(0, 0.)
    }
    // Fractions of a frame are rounded only when a note is due, so that they
    // never add up from lap to lap.
    fn cursor(&self, note: usize, lap: f64) -> Cursor {
        let due = match self.events.get(note) {
            Some(e) => (e.frame + lap * self.period + 0.5).floor(),
            None => f64::INFINITY,
        };
        Cursor { note, lap, due }
    }

    pub fn after(&self, at: Cursor) -> Cursor {
        let Cursor { note, lap, .. } = at;
        let next = self.whole(note + 1, lap);
        if next < self.events.len() || self.period == 0. {
            self.cursor(next, lap)
        } else {
            self.cursor(self.whole(0, lap + 1.), lap + 1.)
        }
    }
    // Notes resumed in the middle belong only to the first lap.
    fn whole(&self, mut note: usize, lap: f64) -> usize {
        while lap > 0. && self.events.get(note).is_some_and(|e| e.stroke.offset > 0.) {
            note += 1;
        }
        note
    }

    /// Laps that ended before `frame` have nothing left to play.
    pub fn catch_up(&self, at: Cursor, frame: f64) -> Cursor {
        if self.period == 0. || at.due + self.period > frame {
            return at;
        }
        let lap = at.lap + ((frame - at.due) / self.period).floor();
        self.cursor(self.whole(at.note, lap), lap)
    }

    /// Whether a note has begun before the list.
    pub fn resumes(&self, at: &Cursor) -> bool {
        let event = self.events.get(at.note);
        event.is_some_and(|e| e.stroke.offset > 0.)
    }

    /// A note as it sounds from `frame` on: whole, or without what is already
    /// past. None if it is over by then.
    pub fn stroke(&self, at: &Cursor, frame: f64, rate: f32) -> Option<Stroke> {
        let mut stroke = self.events.get(at.note)?.stroke;
        let late = (frame - at.due) as f32 / rate;
        stroke.duration -= late;
        stroke.offset += late;
        (stroke.duration > 0.).then_some(stroke)
    }

    fn points_of(&self, event: &Event) -> impl Iterator<Item = &[f32; 2]> {
        let [from, count] = event.points;
        self.points.iter().skip(from).take(count)
    }
    /// The expression of a note.
    pub fn gesture(&self, at: &Cursor) -> Gesture {
        let mut gesture = Gesture::default();
        for [pitch, pressure] in self
            .events
            .get(at.note)
            .into_iter()
            .flat_map(|e| self.points_of(e))
        {
            gesture.push(*pitch, *pressure);
        }
        gesture
    }
}

/// How far the other tracks step back under a kick, from 0 to 1.
#[derive(Default)]
pub struct Gate {
    level: f64,
    depth: f64,
    hold: u32,
    attack: f64,
    release: f64,
    length: u32,
}
impl Gate {
    /// `beat` is a quarter note in frames: the gate follows the tempo.
    pub fn tune(&mut self, beat: f64, rate: f32) {
        let span = 0.086 * sane(beat, 1., 1e7, 0.5 * rate as f64);
        self.attack = 1. - (-1. / (0.003 * rate as f64)).exp();
        self.release = (-1. / span).exp();
        self.length = (span + 0.5) as u32;
    }
    pub fn strike(&mut self, stroke: &Stroke) {
        if stroke.midi == KICK {
            self.depth = stroke.velocity as f64;
            self.hold = self.length;
        }
    }
    pub fn closed(&self) -> bool {
        self.hold == 0 && self.level == 0.
    }
    #[inline]
    pub fn next(&mut self) -> f32 {
        if self.hold > 0 {
            self.level += self.attack * (self.depth - self.level);
            self.hold -= 1;
        } else {
            self.level *= self.release;
            if self.level < 1e-9 {
                self.level = 0.;
            }
        }
        self.level as f32
    }
}
