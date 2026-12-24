//! A lap of a part as its synthesizer has played it. A part repeats, so from
//! then on the strip can listen to the tape and the synthesizer can rest.
use std::iter::from_fn;
use std::ops::Range;

/// Frames of a piece of tape: 64 KB, a page of the memory of the browser.
const FRAMES: usize = 8192;
/// Below -120 dB two laps are the same.
const SAME: f32 = 1e-6;
/// Frames that must agree before the tape takes over in the middle of a lap.
const SURE: usize = 24000;
/// Laps, and frames on top of them for the longest tails, after which a part
/// that has not repeated never will: something in its sound runs free.
const LAPS: usize = 3;
const TAILS: usize = 1 << 21;

/// The left channel, then the right one.
type Piece = Box<[f32]>;

/// Memory for the tapes of all tracks. It is taken while they are recorded, a
/// piece at a time, because a whole lap at once would be heard.
#[derive(Default)]
pub struct Store {
    spare: Vec<Piece>,
    pieces: usize,
    limit: usize,
    /// Somebody has asked in vain.
    pub short: bool,
}
impl Store {
    pub fn allow(&mut self, bytes: usize) {
        self.limit = bytes / (FRAMES * 2 * size_of::<f32>());
        while self.pieces > self.limit && self.spare.pop().is_some() {
            self.pieces -= 1;
        }
    }
    /// Pieces with a sound on them.
    #[cfg(test)]
    pub fn used(&self) -> usize {
        self.pieces - self.spare.len()
    }
    fn take(&mut self) -> Option<Piece> {
        if let Some(mut piece) = self.spare.pop() {
            piece.fill(0.);
            return Some(piece);
        }
        let mut piece = Vec::new();
        let room = self.pieces < self.limit && piece.try_reserve_exact(2 * FRAMES).is_ok();
        self.short |= !room;
        room.then(|| {
            piece.resize(2 * FRAMES, 0.);
            self.pieces += 1;
            // Giving it back takes no memory.
            self.spare.reserve(self.pieces);
            piece.into_boxed_slice()
        })
    }
}

#[derive(Default)]
pub struct Tape {
    // Where there is no piece, the part is silent.
    pieces: Vec<Option<Piece>>,
    // The part it belongs to, and the frames of its lap.
    key: u64,
    period: usize,
    /// Whether it holds a whole lap that came out twice in a row.
    full: bool,
    // The next point of the lap, and how many frames before it were the same
    // as a lap earlier.
    next: usize,
    same: usize,
    // Frames recorded so far, and those to wait before it tries again.
    age: usize,
    pause: usize,
}
impl Tape {
    /// Makes room for the list of the pieces: taking memory for it would not
    /// be welcome later.
    pub fn reserve(&mut self, period: f64, store: &Store) {
        let count = ((period / FRAMES as f64) as usize + 1).min(store.limit);
        self.pieces.reserve(count.saturating_sub(self.pieces.len()));
    }

    pub fn holds(&self, key: u64) -> bool {
        self.key == key && self.period > 0
    }

    /// Forgets what it holds and belongs to another part. Returns whether a
    /// lap of so many frames could be recorded at all.
    pub fn load(&mut self, key: u64, period: usize, store: &mut Store) -> bool {
        let count = period.div_ceil(FRAMES);
        if count > store.limit {
            return false;
        }
        while self.pieces.len() > count {
            store.spare.extend(self.pieces.pop().flatten());
        }
        self.pieces.resize_with(count, || None);
        (self.key, self.period, self.full) = (key, period, false);
        (self.same, self.age, self.pause) = (0, 0, 0);
        true
    }

    // Others can use the memory for so many frames.
    fn rest(&mut self, frames: usize, store: &mut Store) {
        let (key, period) = (self.key, self.period);
        self.erase(store);
        self.load(key, period, store);
        self.pause = frames;
    }

    /// Gives all of its memory back.
    pub fn erase(&mut self, store: &mut Store) {
        store.spare.extend(self.pieces.drain(..).flatten());
        self.period = 0;
    }

    // Where a span lies: a piece, a frame in it, and the frames of the span.
    fn spans(&self, at: usize, count: usize) -> impl Iterator<Item = (usize, usize, Range<usize>)> {
        let (period, mut at, mut done) = (self.period, at, 0);
        from_fn(move || {
            let (piece, frame) = (at / FRAMES, at % FRAMES);
            let size = (FRAMES - frame).min(period - at).min(count - done);
            let span = done..done + size;
            (at, done) = ((at + size) % period, done + size);
            (size > 0).then_some((piece, frame, span))
        })
    }

    /// Takes what the synthesizer has played at a point of the lap. Returns
    /// whether the tape can go on alone from the next frame.
    pub fn record(&mut self, at: usize, sound: [&[f32]; 2], store: &mut Store) -> bool {
        let count = sound[0].len();
        if self.pause > 0 {
            self.pause = self.pause.saturating_sub(count);
            return false;
        }
        if at != self.next {
            self.same = 0;
        }
        self.next = (at + count) % self.period;
        let mut same = true;
        for (piece, frame, span) in self.spans(at, count) {
            let sound = sound.map(|side| &side[span.clone()]);
            if self.pieces[piece].is_none() {
                if sound.iter().all(|side| side.iter().all(|x| *x == 0.)) {
                    continue;
                }
                same = false;
                if self.full {
                    continue;
                }
                self.pieces[piece] = store.take();
            }
            let Some(piece) = &mut self.pieces[piece] else {
                self.rest(self.period, store);
                return false;
            };
            for (side, sound) in piece.chunks_exact_mut(FRAMES).zip(sound) {
                for (old, new) in side[frame..].iter_mut().zip(sound) {
                    same &= (*new - *old).abs() < SAME;
                    // A full tape has the tails of the lap before: those who
                    // have just started do not.
                    *old = if self.full { *old } else { *new };
                }
            }
        }
        self.same = if same { self.same + count } else { 0 };
        self.full |= self.same >= self.period;
        self.age += count;
        if !self.full && self.age > LAPS * self.period + TAILS {
            self.rest(usize::MAX, store);
        }
        self.full && self.same >= SURE
    }

    /// Writes the sound from a point of the lap on over silence. Returns
    /// whether there was any.
    pub fn play(&self, at: usize, sound: [&mut [f32]; 2]) -> bool {
        let mut heard = false;
        let [left, right] = sound;
        for (piece, frame, span) in self.spans(at, left.len()) {
            if let Some(piece) = &self.pieces[piece] {
                let from = |side: usize| &piece[side * FRAMES + frame..][..span.len()];
                left[span.clone()].copy_from_slice(from(0));
                right[span.clone()].copy_from_slice(from(1));
                heard = true;
            }
        }
        heard
    }
}
