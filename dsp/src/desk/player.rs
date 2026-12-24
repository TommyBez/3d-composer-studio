//! Whoever plays a list of notes, from the first frame to the fade: on a
//! synthesizer, or from the tape of an earlier lap.
use super::crew::Crew;
use super::glide::Door;
use super::part::{Cursor, Gate, Letter, Part};
use super::tape::{Store, Tape};
use super::QUANTUM;
use crate::{Engine, Stroke, Voice, POLYPHONY};
use std::collections::VecDeque;

/// Keys held together by hand.
const KEYS: usize = 16;
/// Notes whose voices can be made before their time.
const AHEAD: usize = 8;

#[derive(Clone, Copy, PartialEq)]
pub enum Role {
    /// The part of the track: a new one takes its place.
    Part,
    /// A note tried on top of it.
    Extra,
    /// Keys held by hand.
    Hands,
}

pub struct Player {
    rate: f32,
    pub role: Role,
    /// Nobody, when only the kicks count or the tape plays the notes.
    pub synth: Option<Box<Engine>>,
    pub taped: bool,
    part: Part,
    next: Cursor,
    // The voices of the next notes, one for each that has any, and the first
    // note without.
    ready: VecDeque<Option<Voice>>,
    ahead: Cursor,
    // The same part after an edit, and the frame from which it counts.
    edited: Part,
    edited_at: f64,
    // The first frame, minus infinity once it has come, and the one where it
    // starts to leave.
    start: f64,
    end: f64,
    door: Door,
    gate: Gate,
}

impl Player {
    pub fn new(rate: f32) -> Self {
        let part = Part::default();
        Self {
            rate,
            role: Role::Part,
            synth: None,
            taped: false,
            next: part.first(),
            ready: VecDeque::with_capacity(AHEAD),
            ahead: part.first(),
            part,
            edited: Part::default(),
            edited_at: f64::INFINITY,
            start: 0.,
            end: f64::INFINITY,
            door: Door::new(rate, 1.),
            gate: Gate::default(),
        }
    }

    /// Starts at `frame`, as good as new and with nothing to play yet.
    pub fn enter(&mut self, role: Role, frame: f64, synth: Option<Box<Engine>>) {
        (self.role, self.start, self.end) = (role, frame, f64::INFINITY);
        (self.synth, self.taped) = (synth, false);
        if let Some(synth) = &mut self.synth {
            synth.reset(self.rate);
        }
        self.edited_at = f64::INFINITY;
        self.door = Door::new(self.rate, 1.);
        self.gate = Gate::default();
        self.play(&Letter::default());
    }

    pub fn play(&mut self, letter: &Letter) {
        self.part.read(letter);
        self.gate.tune(letter.beat, self.rate);
        self.look(self.part.first());
    }

    // Goes to a point of the part, where no voice is ready.
    fn look(&mut self, at: Cursor) {
        (self.next, self.ahead) = (at, at);
        self.ready.clear();
    }

    /// From `frame` on the notes change under the voices, which go on.
    pub fn edit(&mut self, frame: f64, letter: &Letter) {
        self.edited.read(letter);
        self.edited_at = frame;
        self.gate.tune(letter.beat, self.rate);
    }

    pub fn leave(&mut self, frame: f64) {
        self.end = self.end.min(frame);
    }
    pub fn stays(&self) -> bool {
        self.end == f64::INFINITY
    }
    /// How much of it is left.
    pub fn level(&self) -> f32 {
        self.door.level
    }
    /// Leaves at once and gives its synthesizer to somebody else.
    pub fn quit(&mut self) -> Option<Box<Engine>> {
        self.door.level = 0.;
        self.synth.take()
    }
    /// Whether voices are playing that an edit could go on with.
    pub fn plays(&self) -> bool {
        self.role == Role::Part
            && self.stays()
            && self.start == f64::NEG_INFINITY
            && self.synth.is_some()
    }
    /// Whether it has played all of its notes.
    pub fn ended(&self) -> bool {
        self.next.due == f64::INFINITY && self.edited_at == f64::INFINITY
    }
    /// Nothing sounds and nothing will.
    pub fn over(&self) -> bool {
        let left = self.door.level == 0. || self.end <= self.start;
        let done = self.ended() || self.door.level < 1.;
        let quiet = self.synth.as_ref().is_none_or(|synth| synth.rests());
        left || done && quiet && !self.taped && self.gate.closed()
    }

    /// A key goes down by hand, and stays there until it is lifted.
    pub fn press(&mut self, stroke: Stroke) {
        self.lift(stroke.midi);
        let Some(synth) = &mut self.synth else { return };
        let mut held = synth.voices.iter_mut().filter(|v| v.held() > 0);
        let oldest = held.next();
        if held.count() + 1 >= KEYS {
            oldest.into_iter().for_each(|voice| voice.hold(0));
        }
        let note = stroke.note(Default::default(), self.rate);
        synth.add(note, stroke.attack);
    }
    /// 255 lifts every key.
    pub fn lift(&mut self, midi: u32) {
        let voices = self.synth.iter_mut().flat_map(|synth| &mut synth.voices);
        for voice in voices {
            if voice.held() > 0 && (voice.midi == midi || midi == 255) {
                voice.hold(0);
            }
        }
    }

    /// The frame of the first note whose voice could be made now, infinity if
    /// there is none.
    pub fn pending(&self, frame: f64) -> f64 {
        let able = self.synth.is_some()
            && self.stays()
            && self.edited_at == f64::INFINITY
            && self.ready.len() < AHEAD
            && self.ahead.due >= frame.max(self.start);
        if able {
            self.ahead.due
        } else {
            f64::INFINITY
        }
    }
    /// Makes that voice.
    pub fn prepare(&mut self) {
        let stroke = self.part.stroke(&self.ahead, self.ahead.due, self.rate);
        let voice = stroke.map(|stroke| {
            let note = stroke.note(self.part.gesture(&self.ahead), self.rate);
            Voice::new(&note, stroke.attack)
        });
        self.ready.push_back(voice);
        self.ahead = self.part.after(self.ahead);
    }

    /// Adds what it plays from `frame` on to both channels and its kicks to the
    /// gate, all as long as the block. Returns whether there was any sound. The
    /// tape of the track is `busy` while somebody listens to it.
    pub fn render(
        &mut self,
        frame: f64,
        [left, right]: [&mut [f32]; 2],
        gate: &mut [f32],
        tape: &mut Tape,
        busy: bool,
        crew: &mut Crew,
    ) -> bool {
        let end = frame + left.len() as f64;
        if self.start >= end {
            return false;
        }
        let mut now = self.start.max(frame);
        self.start = f64::NEG_INFINITY;
        let mut room = POLYPHONY;
        let (mut heard, mut learned) = (false, false);
        while now < end {
            let fading = self.end <= now;
            let mut until = end;
            if !fading {
                if self.edited_at <= now {
                    self.blend(now);
                }
                self.strike(now, &mut room);
                until = end.min(self.next.due).min(self.edited_at).min(self.end);
            }
            let span = (now - frame) as usize..(until - frame) as usize;
            let mut own = [[0.; QUANTUM]; 2];
            let [l, r] = own.each_mut().map(|side| &mut side[..span.len()]);
            let sounds = match &mut self.synth {
                Some(synth) if synth.rests() => false,
                Some(synth) => {
                    synth.mix(l, r);
                    true
                }
                None => self.taped && tape.play(self.part.point(now), [l, r]),
            };
            learned = !fading && self.record(now, [l, r], tape, busy, &mut crew.store);
            let mut gain = [1.; QUANTUM];
            if fading {
                for gain in &mut gain[..span.len()] {
                    *gain = self.door.next(0.);
                }
            }
            if sounds {
                heard = true;
                for (bus, own) in [&mut *left, &mut *right].into_iter().zip(&own) {
                    for ((out, x), gain) in bus[span.clone()].iter_mut().zip(own).zip(&gain) {
                        *out += x * gain;
                    }
                }
            }
            if !self.gate.closed() {
                for (out, gain) in gate[span].iter_mut().zip(&gain) {
                    *out += self.gate.next() * gain;
                }
            }
            now = until;
        }
        if learned && self.stays() && self.edited_at == f64::INFINITY {
            // From here on the tape knows what comes.
            self.taped = true;
            if let Some(synth) = self.synth.take() {
                crew.synths.give(synth);
            }
            self.look(self.next);
        }
        heard
    }

    // The tape follows what the synthesizer plays. Returns whether it could go
    // on alone.
    fn record(
        &self,
        now: f64,
        [left, right]: [&[f32]; 2],
        tape: &mut Tape,
        busy: bool,
        store: &mut Store,
    ) -> bool {
        let Some(key) = self.part.key else {
            return false;
        };
        let ours = self.role == Role::Part && self.synth.is_some();
        ours && (tape.holds(key) || !busy && tape.load(key, self.part.period(), store))
            && tape.record(self.part.point(now), [left, right], store)
    }

    // Starts the notes due by now. More of them in a block than voices in the
    // synthesizer could not be heard anyway.
    fn strike(&mut self, now: f64, room: &mut usize) {
        let reached = self.part.catch_up(self.next, now);
        if reached.due != self.next.due {
            self.look(reached);
        }
        while self.next.due <= now {
            let ready = self.ready.pop_front();
            let alone = ready.is_none();
            if *room > 0 {
                *room -= 1;
                self.begin(self.next, now, ready.flatten());
            }
            self.next = self.part.after(self.next);
            if alone {
                self.ahead = self.next;
            }
        }
    }

    // The voice that is `ready` is the one of a note in time.
    fn begin(&mut self, at: Cursor, now: f64, ready: Option<Voice>) {
        let Some(stroke) = self.part.stroke(&at, now, self.rate) else {
            return;
        };
        self.gate.strike(&stroke);
        if let Some(synth) = &mut self.synth {
            let note = stroke.note(self.part.gesture(&at), self.rate);
            let ready = ready.filter(|_| at.due == now);
            let voice = ready.unwrap_or_else(|| Voice::new(&note, stroke.attack));
            synth.join(&note, voice);
        }
    }

    // The edited part says which notes are held at this point. The voices that
    // already play them go on, the others are released, and whatever is held
    // without a voice starts from where it would be.
    fn blend(&mut self, now: f64) {
        std::mem::swap(&mut self.part, &mut self.edited);
        self.edited_at = f64::INFINITY;
        let mut at = self.part.catch_up(self.part.first(), now);
        // Voices that no note has claimed yet, and notes without a voice.
        let mut free = 0_u64;
        let mut missing = [at; POLYPHONY];
        let mut count = 0;
        if let Some(synth) = &mut self.synth {
            for (i, voice) in synth.voices.iter().enumerate() {
                free |= ((voice.held() > 0) as u64) << i;
            }
            while at.due < now || at.due == now && self.part.resumes(&at) {
                if let Some(stroke) = self.part.stroke(&at, now, self.rate) {
                    let mut voices = synth.voices.iter_mut().enumerate();
                    let ours = |i: usize, seed: u32| free & 1 << i != 0 && seed == stroke.seed | 1;
                    if let Some((i, voice)) = voices.find(|(i, v)| ours(*i, v.seed)) {
                        free &= !(1 << i);
                        // An untouched note ends where it did, up to the rounding.
                        let left = (stroke.duration * self.rate).round() as u32;
                        if left.abs_diff(voice.held()) > 2 {
                            voice.hold(left);
                        }
                    } else if self.part.resumes(&at) && count < missing.len() {
                        missing[count] = at;
                        count += 1;
                    }
                }
                at = self.part.after(at);
            }
            for (i, voice) in synth.voices.iter_mut().enumerate() {
                if free & 1 << i != 0 {
                    voice.hold(0);
                }
            }
        }
        for at in &missing[..count] {
            self.begin(*at, now, None);
        }
        self.look(at);
    }
}
