//! From the buses to the speakers: rooms, sum, finishing, meters and clicks.
use super::glide::{Fade, Glide};
use super::metronome::Metronome;
use super::{global, io, QUANTUM};
use crate::clock::{Clock, Drift};
use crate::dynamics::{Compressor, Settings};
use crate::echo::Echo;
use crate::finish::{self, Finish};
use crate::meter::Loudness;
use crate::space::{Place, Space};

/// Whatever answers to a bus of its own, and sleeps when it has no more to say.
trait Room {
    fn silent(&self) -> bool;
    fn render(&mut self, clock: &Clock, input: [&[f32]; 2], output: [&mut [f32]; 2]);
}
impl Room for Space {
    fn silent(&self) -> bool {
        self.silent()
    }
    fn render(&mut self, clock: &Clock, input: [&[f32]; 2], output: [&mut [f32]; 2]) {
        self.render(clock, input, output)
    }
}
impl Room for Echo {
    fn silent(&self) -> bool {
        self.silent()
    }
    fn render(&mut self, clock: &Clock, input: [&[f32]; 2], output: [&mut [f32]; 2]) {
        self.render(clock, input, output)
    }
}

/// Seconds after the last sound when the finishing and the meters have nothing
/// left to show.
const EMPTY: f32 = 4.;

/// Positions in the levels: the whole band, the pressed drums, the clicks.
const SUM: usize = 0;
const PRESSED: usize = 1;
const CLICK: usize = 2;

/// The drums pressed flat, to be mixed with their own dry sound: what follows
/// a hit comes forward, peaks step back, and the loudness stays the same.
const FLAT: Settings = Settings {
    threshold: -30.,
    ratio: 4.,
    knee: 8.,
    attack: 0.0005,
    release: 0.05,
    makeup: 12.,
};

pub struct Mixdown {
    rate: f32,
    drift: Drift,
    large: Space,
    small: Space,
    echo: Echo,
    drums: Compressor,
    levels: Glide<3>,
    finish: Finish,
    metronome: Metronome,
    loudness: Loudness,
    pub measuring: bool,
    // Frames since the last sound that came in.
    still: usize,
    // Highest since the last look.
    peaks: [f32; 2],
    limiter: f32,
    glue: f32,
}

impl Mixdown {
    pub fn new(rate: f32) -> Self {
        let mut drums = Compressor::new(rate);
        drums.set(&FLAT);
        Self {
            rate,
            drift: Drift::default(),
            large: Space::new(rate, Place::Hall),
            small: Space::new(rate, Place::Studio),
            echo: Echo::new(rate),
            drums,
            levels: Glide::new([0.; 3]),
            finish: Finish::new(rate),
            metronome: Metronome::new(rate),
            loudness: Loudness::new(rate),
            measuring: true,
            still: usize::MAX,
            peaks: [0.; 2],
            limiter: 0.,
            glue: 0.,
        }
    }

    pub fn set(&mut self, p: &[f32], frames: usize) {
        use global::*;
        self.levels.set([p[SUM], p[DRUM_GLUE], p[CLICK]], frames);
        self.large.set(Place::from(p[SPACE] as u32));
        self.echo.set(p[ECHO], p[ANSWER], p[REPEATS]);
        self.finish.set(&finish::Settings {
            low: p[LOW],
            mid: p[MID],
            high: p[HIGH],
            glue: p[GLUE],
            warmth: p[WARMTH],
            width: p[WIDTH],
            loudness: p[LOUDNESS],
            volume: p[VOLUME],
            ceiling: p[CEILING],
        });
        if frames == 0 {
            self.finish.arrive();
        }
    }

    /// Adds up the buses, given from the music on, and writes the mix.
    pub fn render(
        &mut self,
        song: &Clock,
        buses: &[[f32; QUANTUM]],
        out: [&mut [f32]; 2],
        fade: &Fade,
    ) {
        let [left, right] = out;
        left.fill(0.);
        right.fill(0.);
        let count = left.len();
        let bus = |at: usize| [0, 1].map(|side| &buses[at - io::MUSIC + side][..count]);
        let sounds = |at| bus(at).iter().any(|side| side.iter().any(|x| *x != 0.));
        let mut rooms: [(usize, &mut dyn Room); 3] = [
            (io::LARGE, &mut self.large),
            (io::SMALL, &mut self.small),
            (io::ECHO, &mut self.echo),
        ];
        let ring = rooms.iter().any(|(_, room)| !room.silent());
        let clock = self.drift.follow(song, count, !ring);
        let fed = ring || (io::MUSIC..io::CHANNELS).step_by(2).any(sounds);
        self.still = if fed {
            0
        } else {
            self.still.saturating_add(count)
        };
        if self.still as f32 > EMPTY * self.rate {
            return;
        }
        let mut add = |sound: [&[f32]; 2]| {
            for (out, x) in [&mut *left, &mut *right].into_iter().zip(sound) {
                for (out, x) in out.iter_mut().zip(x) {
                    *out += x;
                }
            }
        };
        for (at, room) in &mut rooms {
            if !room.silent() || sounds(*at) {
                let mut wet = [[0.; QUANTUM]; 2];
                let sides = wet.each_mut().map(|side| &mut side[..count]);
                room.render(&clock, bus(*at), sides);
                add(wet.each_ref().map(|side| &side[..count]));
            }
        }
        add(bus(io::MUSIC));
        add(bus(io::DRUMS));
        if !self.levels.off(PRESSED) {
            let dry = bus(io::DRUMS);
            let mut flat = [[0.; QUANTUM]; 2];
            let [l, r] = flat.each_mut().map(|side| &mut side[..count]);
            l.copy_from_slice(dry[0]);
            r.copy_from_slice(dry[1]);
            self.drums.render(l, r);
            for n in 0..count {
                let share = self.levels.at(PRESSED, n, fade);
                left[n] += share * (l[n] - dry[0][n]);
                right[n] += share * (r[n] - dry[1][n]);
            }
        }
        for n in 0..count {
            let level = self.levels.at(SUM, n, fade);
            left[n] *= level;
            right[n] *= level;
        }
        self.finish.render(left, right);
        self.glue = self.glue.max(self.finish.glue());
        self.limiter = self.limiter.max(self.finish.limiter());
        for (peak, side) in self.peaks.iter_mut().zip([&*left, &*right]) {
            *peak = side.iter().fold(*peak, |peak, x| peak.max(x.abs()));
        }
        if self.measuring {
            self.loudness.push(left, right);
        }
    }

    /// Adds the clicks, whose first beat was at frame zero.
    pub fn click(&mut self, beats: Option<(f64, f64, f64)>, out: [&mut [f32]; 2], fade: &Fade) {
        let [left, right] = out;
        if !self.levels.off(CLICK) {
            for n in 0..left.len() {
                if let Some((position, period, beat)) = beats {
                    self.metronome.follow(position + n as f64, period, beat);
                }
                let click = self.metronome.next() * self.levels.at(CLICK, n, fade);
                left[n] += click;
                right[n] += click;
            }
        }
        self.levels.pass(left.len(), fade);
    }

    /// Writes the meters of the mix, and starts to look for peaks again.
    pub fn read(&mut self, meters: &mut [f32]) {
        let loudness = &self.loudness;
        meters[..9].copy_from_slice(&[
            self.peaks[0],
            self.peaks[1],
            self.limiter,
            self.glue,
            loudness.momentary(),
            loudness.short(),
            loudness.integrated(),
            loudness.true_peak(),
            loudness.correlation(),
        ]);
        (self.peaks, self.limiter, self.glue) = ([0.; 2], 0., 0.);
    }
    pub fn forget(&mut self) {
        self.loudness.reset();
    }
}
