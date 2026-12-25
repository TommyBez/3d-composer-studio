//! The rooms behind the reverb faders.
use crate::clock::Clock;
use crate::math::{sines, Bank, Filter};
use crate::simd::F4;
use std::array::from_fn;
use std::f32::consts::{FRAC_1_SQRT_2, PI, TAU};

/// `Studio` is the short ambience that keeps a band together. The others are
/// the ones a song can choose for its long reverb.
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Place {
    Studio,
    Room,
    Plate,
    Hall,
    Cathedral,
}
impl Place {
    pub fn from(index: u32) -> Self {
        use Place::*;
        [Studio, Room, Plate, Hall, Cathedral][(index as usize).min(4)]
    }
}

const LINES: usize = 16;
/// Frames computed at once. The shortest loop holds more.
pub const SPAN: usize = 128;
pub type Sides = [[f32; SPAN]; 2];
type Lines = [[f32; SPAN]; LINES];

// How a place sounds: times in milliseconds, decays in seconds to -60 dB.
struct Design {
    // From a sound to its first reflection, and from there to the last one of
    // the walls.
    gap: f32,
    walls: f32,
    // How far the two steps of the cluster spread it.
    first: f32,
    second: f32,
    // The loops, from the shortest to the longest.
    lines: [f32; LINES],
    // Below, between and above the two crossover frequencies.
    decay: [f32; 3],
    cross: [f32; 2],
    band: [f32; 2],
    // Of the walls, of the cluster on the side of the source and on the other
    // one, and of the tail.
    levels: [f32; 4],
}

// The loops and the patterns below come from a search among thousands: these
// have the flattest thirds of an octave, the smoothest start and the resonances
// that stand out the least.
const PLACES: [Design; 5] = [
    Design {
        gap: 5.,
        walls: 18.,
        first: 5.,
        second: 9.,
        lines: [
            5.65, 10.05, 12.84, 13.66, 17.24, 18.74, 21.2, 24., 26.35, 31.18, 33.22, 36.38, 36.67,
            41.74, 43.56, 44.75,
        ],
        decay: [0.5, 0.45, 0.32],
        cross: [250., 5000.],
        band: [220., 8500.],
        levels: [0.442, 0.645, 0.387, 1.019],
    },
    Design {
        gap: 9.,
        walls: 28.,
        first: 7.,
        second: 12.,
        lines: [
            11.88, 15.83, 19.11, 26.54, 31., 31.8, 40.79, 45.9, 53.36, 59.09, 60.52, 66.05, 72.34,
            79.01, 83.97, 87.54,
        ],
        decay: [0.9, 0.8, 0.5],
        cross: [250., 5000.],
        band: [220., 9000.],
        levels: [0.358, 0.596, 0.357, 1.156],
    },
    Design {
        gap: 0.,
        walls: 0.,
        first: 3.,
        second: 8.03,
        lines: [
            9.38, 18.8, 29.85, 42.83, 53.34, 73.73, 84.82, 91.79, 101.6, 117.38, 125.15, 137.73,
            154.71, 160.94, 179.38, 185.14,
        ],
        decay: [1.9, 1.7, 1.],
        cross: [250., 5500.],
        band: [240., 11000.],
        levels: [0., 0.377, 0.345, 1.147],
    },
    Design {
        gap: 23.,
        walls: 40.,
        first: 10.,
        second: 20.,
        lines: [
            20., 34.62, 50.42, 60.58, 79.71, 86.6, 106.82, 120.59, 132.27, 140.87, 153.4, 167.45,
            188.98, 196.94, 206.5, 219.26,
        ],
        decay: [2.6, 2.3, 1.25],
        cross: [250., 4000.],
        band: [240., 7500.],
        levels: [0.333, 0.547, 0.274, 1.298],
    },
    Design {
        gap: 30.,
        walls: 42.,
        first: 12.9,
        second: 25.8,
        lines: [
            24.0, 42.49, 59.13, 83.76, 94.45, 125.12, 133.24, 152.28, 173.21, 190.77, 202.26,
            222.01, 246.93, 256.3, 277.69, 292.69,
        ],
        decay: [5.2, 4.5, 1.8],
        cross: [250., 3000.],
        band: [220., 5500.],
        levels: [0.271, 0.468, 0.26, 1.362],
    },
];

// Reflections of the walls, from the first (0) to the last (1), with the sign
// they are heard with. In order: left from left, left from right, right from
// left, right from right.
const WALLS: [[f32; 5]; 4] = [
    [-0.001, 0.275, 0.478, -0.662, 0.84],
    [-0.177, -0.505, -0.592, 0.652, 0.857],
    [0.208, -0.412, -0.602, -0.706, -0.804],
    [0.013, 0.28, -0.498, 0.676, 0.77],
];
// When each line of the cluster hears its side: even ones left, odd ones right.
const FIRST: [f32; LINES] = [
    0.0, 0.0, 0.145, 0.167, 0.267, 0.356, 0.443, 0.405, 0.572, 0.543, 0.644, 0.63, 0.869, 0.801,
    0.954, 0.956,
];
// Then the lines mix in pairs. The first becomes the sum and the second the
// difference of both, each at a moment of its own (the first two times), and
// what the first one held always comes later, by the third. So a pair keeps
// its energy at every frequency, and the tail starts without a colour.
const SECOND: [[f32; 3]; LINES / 2] = [
    [0.515, 0.374, 0.17],
    [0.681, 0.513, 0.14],
    [0.388, 0.18, 0.481],
    [0.249, 0.468, 0.324],
    [0.256, 0.034, 0.45],
    [0.09, 0.041, 0.499],
    [0.074, 0.31, 0.689],
    [0.036, 0.2, 0.799],
];

// Half of the lines sway, so that no resonance stays in one place. They go in
// pairs with the same rate, a quarter of a cycle apart.
const SWAY: f32 = 0.0005;
const RATES: [f32; 4] = [0.23, 0.47, 0.79, 1.19];

pub struct Space {
    // The place that is heard, and the one that is being left.
    networks: [Network; 2],
    place: Place,
    wish: Place,
    // Frames it takes to leave a place, and those still to go.
    fade: usize,
    left: usize,
}
impl Space {
    /// Reserves the memory of the largest place: nothing else allocates.
    pub fn new(rate: f32, place: Place) -> Self {
        Self {
            networks: from_fn(|_| Network::new(rate, place)),
            place,
            wish: place,
            fade: (0.25 * rate) as usize,
            left: 0,
        }
    }
    /// Another place, without clicks even while the old one is ringing.
    pub fn set(&mut self, place: Place) {
        self.wish = place;
    }
    /// Writes the reverberated sound alone. White noise comes out as loud as
    /// it went in, whatever the place.
    pub fn render(&mut self, clock: &Clock, input: [&[f32]; 2], output: [&mut [f32]; 2]) {
        let [left, right] = output;
        let mut at = 0;
        while at < left.len() {
            if self.left == 0 && self.wish != self.place {
                self.place = self.wish;
                self.networks.swap(0, 1);
                self.networks[0].tune(&PLACES[self.place as usize]);
                if self.networks[1].awake {
                    self.left = self.fade;
                }
            }
            let mut count = (left.len() - at).min(SPAN);
            if self.left > 0 {
                count = count.min(self.left);
            }
            let clock = Clock {
                position: clock.position + at as f64,
                ..*clock
            };
            let mut sides = input.map(|x| {
                let mut side = [0.; SPAN];
                side[..count].copy_from_slice(&x[at..at + count]);
                side
            });
            if self.left > 0 {
                self.leave(&clock, &mut sides, count);
            } else {
                self.networks[0].render(&clock, &mut sides, count);
            }
            left[at..at + count].copy_from_slice(&sides[0][..count]);
            right[at..at + count].copy_from_slice(&sides[1][..count]);
            at += count;
        }
    }
    // New sounds go to the new place almost at once, and the old one fades.
    fn leave(&mut self, clock: &Clock, sides: &mut Sides, count: usize) {
        let gone = |i: usize| 1. - (self.left - i) as f32 / self.fade as f32;
        let mut old = *sides;
        for (new, old) in sides.iter_mut().zip(&mut old) {
            for i in 0..count {
                let share = smooth((16. * gone(i)).min(1.));
                (new[i], old[i]) = (new[i] * share, old[i] * (1. - share));
            }
        }
        self.networks[0].render(clock, sides, count);
        self.networks[1].render(clock, &mut old, count);
        for (new, old) in sides.iter_mut().zip(&old) {
            for i in 0..count {
                new[i] += smooth(1. - gone(i)) * old[i];
            }
        }
        self.left -= count;
        if self.left == 0 {
            self.networks[1].clear();
        }
    }
    /// Nothing is left above -120 dB: with a silent input, rendering can wait.
    pub fn silent(&self) -> bool {
        self.networks.iter().all(|network| !network.awake)
    }
}

// Sixteen delay lines that feed one another through a matrix without losses,
// and what comes before them.
struct Network {
    rate: f32,
    band: Band,
    ring: Ring,
    // Where things are written and read.
    inputs: [usize; 2],
    walls: [[(usize, f32); 5]; 4],
    first: [usize; LINES],
    second: [[usize; 3]; LINES],
    lines: [[usize; 2]; LINES],
    swings: [Swing; 2],
    loss: [Loss; 4],
    levels: [F4; 3],
    // Frames of the longest way through the network, and how many have passed
    // since something was worth hearing.
    longest: usize,
    faint: usize,
    awake: bool,
}
impl Network {
    fn new(rate: f32, place: Place) -> Self {
        let mut network = Self {
            rate,
            band: Band::new([1000.; 2], [1.; 2], rate),
            ring: Ring::new(SWAY * rate),
            inputs: [0; 2],
            walls: [[(0, 0.); 5]; 4],
            first: [0; LINES],
            second: [[0; 3]; LINES],
            lines: [[0; 2]; LINES],
            swings: [Swing::new(rate); 2],
            loss: [Loss::new(&PLACES[0], [0.; 4], rate); 4],
            levels: [F4::splat(0.); 3],
            longest: 0,
            faint: 0,
            awake: false,
        };
        // The cathedral is the largest.
        network.tune(&PLACES[Place::Cathedral as usize]);
        network.ring.reserve();
        network.tune(&PLACES[place as usize]);
        network
    }

    // Turns a silent network into another place.
    fn tune(&mut self, design: &Design) {
        let rate = self.rate;
        let frames = |ms: f32| (ms * 0.001 * rate).round() as usize;
        let ring = &mut self.ring;
        ring.size = 0;
        let reach = frames(design.gap + design.walls.max(design.first));
        self.inputs = from_fn(|_| ring.room(reach));
        self.first = from_fn(|k| self.inputs[k & 1] + frames(design.gap + design.first * FIRST[k]));
        let held = [0; LINES].map(|_| ring.room(frames(design.second)));
        self.second = from_fn(|k| {
            let times = SECOND[k / 4 * 2 + k % 2].map(|x| frames(design.second * x));
            let at = times[k / 2 % 2];
            [held[k], held[k & !2] + at + times[2], held[k | 2] + at]
        });
        let lines = design.lines.map(frames);
        self.lines = lines.map(|line| {
            let write = ring.room(line);
            [write, write + line]
        });
        self.longest = reach + frames(design.second) + lines[LINES - 1];
        let [walls, levels @ ..] = design.levels;
        self.levels = levels.map(F4::splat);
        self.walls = from_fn(|k| {
            // The other side of the room is further away.
            let near = if k == 0 || k == 3 { walls } else { 0.6 * walls };
            WALLS[k].map(|x| {
                let address = self.inputs[k & 1] + frames(design.gap + design.walls * x.abs());
                (address, (near * 10f32.powf(-0.5 * x.abs())).copysign(x))
            })
        });
        self.loss = from_fn(|g| {
            let seconds = from_fn(|k| lines[4 * g + k] as f32 / rate);
            Loss::new(design, seconds, rate)
        });
        self.band = Band::new(design.band, [FRAC_1_SQRT_2; 2], rate);
    }

    fn clear(&mut self) {
        self.band.clear();
        self.ring.clear();
        for loss in &mut self.loss {
            loss.s = [F4::splat(0.); 2];
        }
        (self.awake, self.faint) = (false, 0);
    }

    // Replaces what each side sends with what comes back.
    fn render(&mut self, clock: &Clock, sides: &mut Sides, count: usize) {
        let open = self.band.render(sides, count);
        if !open && !self.awake {
            return;
        }
        let ring = &mut self.ring;
        for (x, address) in sides.iter().zip(self.inputs) {
            ring.write(address, &x[..count]);
        }
        let mut out = [[0.; SPAN]; 2];
        for (k, walls) in self.walls.iter().enumerate() {
            for (address, gain) in walls.iter().filter(|wall| wall.1 != 0.) {
                for (y, x) in out[k >> 1].iter_mut().zip(ring.read(*address)) {
                    *y += gain * x;
                }
            }
        }

        // Eight reflections of each side become a hundred and twenty-eight.
        let eighth = F4::splat(0.125 * FRAC_1_SQRT_2);
        let mut near: Lines = [[0.; SPAN]; LINES];
        for side in 0..2 {
            let taps: [&[f32; SPAN]; 8] = from_fn(|k| ring.read(self.first[2 * k + side]));
            for t in (0..count).step_by(4) {
                let mut x = taps.map(|x| eighth * F4::load(&x[t..]));
                blend(&mut x);
                for (k, x) in x.into_iter().enumerate() {
                    x.store(&mut near[2 * k + side][t..]);
                }
            }
        }
        for (x, [write, ..]) in near.iter().zip(self.second) {
            ring.write(write, &x[..count]);
        }
        for (k, (x, [_, a, b])) in near.iter_mut().zip(self.second).enumerate() {
            let sign = if k & 2 == 0 { 1. } else { -1. };
            for (x, (a, b)) in x.iter_mut().zip(ring.read(a).iter().zip(ring.read(b))) {
                *x = a + sign * b;
            }
        }

        let mut tail: Lines = [[0.; SPAN]; LINES];
        let cycles = RATES.map(|hz| clock.cycle(hz));
        let phase = F4::new(cycles.map(|cycle| cycle.0 as f32));
        let turn = F4::splat(TAU) * F4::new(cycles.map(|cycle| cycle.1 as f32));
        let depth = F4::splat(SWAY * self.rate);
        let sin = depth * sines(phase);
        let cos = depth * sines(phase + F4::splat(0.25));
        let waves = [(sin, cos), (cos, F4::splat(0.) - sin)];
        for (half, (value, slope)) in waves.into_iter().enumerate() {
            let swing = &mut self.swings[half];
            let curves = swing.next(value, slope, turn, !self.awake, count);
            for (k, curve) in curves.into_iter().enumerate() {
                let line = 4 * k + 2 * half;
                ring.follow(self.lines[line][1], curve, &mut tail[line], count);
                tail[line + 1] = *ring.read(self.lines[line + 1][1]);
            }
        }

        let [same, other, late] = self.levels;
        let [left, right] = &mut out;
        for t in (0..count).step_by(4) {
            // Four lines side by side, four frames one after the other.
            let mut x: [[F4; 4]; 4] =
                from_fn(|g| F4::transpose(from_fn(|k| F4::load(&tail[4 * g + k][t..]))));
            for i in 0..(count - t).min(4) {
                let mut row: [F4; 4] = from_fn(|g| self.loss[g].tick(x[g][i]));
                blend(&mut row);
                for g in 0..4 {
                    x[g][i] = row[g];
                }
            }
            let mut x = x.map(F4::transpose);
            let mut y: [[F4; 4]; 4] = from_fn(|k| from_fn(|g| F4::load(&near[4 * g + k][t..])));
            for y in &mut y {
                blend(y);
            }
            // Halfway through the matrix, few sums hold all the lines.
            let l = late * ((x[0][0] + x[1][1]) + (x[2][2] + x[3][3]))
                + same * (y[0][0] + y[2][1])
                + other * (y[1][2] + y[3][3]);
            let r = late * ((x[1][0] - x[0][1]) - (x[3][2] - x[2][3]))
                + same * (y[1][0] + y[3][1])
                + other * (y[0][2] + y[2][3]);
            (F4::load(&left[t..]) + l).store(&mut left[t..]);
            (F4::load(&right[t..]) + r).store(&mut right[t..]);
            for g in 0..4 {
                for k in 0..4 {
                    x[g][k] = x[g][k] + y[k][g];
                }
                blend(&mut x[g]);
                for k in 0..4 {
                    x[g][k].store(&mut tail[4 * g + k][t..]);
                }
            }
        }
        for (x, [write, _]) in tail.iter().zip(self.lines) {
            ring.write(write, &x[..count]);
        }
        ring.turn(count);
        *sides = out;

        self.awake = true;
        self.faint = if open || !below(sides, FAINT, count) {
            0
        } else {
            self.faint + count
        };
        if self.faint > self.longest {
            self.clear();
        }
    }
}

/// From 0 to 1 without corners.
#[inline(always)]
pub fn smooth(x: f32) -> f32 {
    x * x * (3. - 2. * x)
}

// Each output is the sum of all the inputs with signs of its own (Hadamard).
#[inline(always)]
fn blend<const N: usize>(x: &mut [F4; N]) {
    let mut step = 1;
    while step < N {
        for i in (0..N).filter(|i| i & step == 0) {
            (x[i], x[i + step]) = (x[i] + x[i + step], x[i] - x[i + step]);
        }
        step *= 2;
    }
}

// What four lines lose at each passage, in three bands.
#[derive(Clone, Copy)]
struct Loss {
    gain: F4,
    b: [F4; 2],
    a: [F4; 2],
    s: [F4; 2],
}
impl Loss {
    fn new(design: &Design, seconds: [f32; 4], rate: f32) -> Self {
        let [low, mid, high] = design.decay.map(|t| seconds.map(|s| -60. * s / t));
        let shelves: [[[f32; 3]; 2]; 4] = from_fn(|k| {
            [
                shelf(low[k] - mid[k], design.cross[0], rate, false),
                shelf(high[k] - mid[k], design.cross[1], rate, true),
            ]
        });
        let lanes = |i: usize, j: usize| F4::new(from_fn(|k| shelves[k][i][j]));
        // The matrix makes everything four times louder.
        let gain = from_fn(|k| 0.25 * 10f32.powf(mid[k] / 20.));
        Self {
            gain: F4::new(gain) * lanes(0, 0) * lanes(1, 0),
            b: [lanes(0, 1), lanes(1, 1)],
            a: [lanes(0, 2), lanes(1, 2)],
            s: [F4::splat(0.); 2],
        }
    }
    #[inline(always)]
    fn tick(&mut self, x: F4) -> F4 {
        let x = x * self.gain;
        let y = x + self.s[0];
        self.s[0] = self.b[0] * x - self.a[0] * y;
        let z = y + self.s[1];
        self.s[1] = self.b[1] * y - self.a[1] * z;
        z
    }
}

// A first-order shelf as y = x + s, s = b x - a y, with its gain apart.
fn shelf(db: f32, hz: f32, rate: f32, high: bool) -> [f32; 3] {
    let half = 10f32.powf(db / 40.);
    let w = (PI * hz / rate).tan();
    let (b0, b1, a0, a1) = if high {
        (w + half, w - half, w + 1. / half, w - 1. / half)
    } else {
        (half * w + 1., half * w - 1., w / half + 1., w / half - 1.)
    };
    [b0 / a0, b1 / b0, a1 / a0]
}

/// What no ear can hear anymore, and what is so small that numbers which keep
/// shrinking would slow the processor down.
pub const FAINT: f32 = 5e-7;
const NOTHING: f32 = 1e-15;

pub fn below(sides: &Sides, level: f32, count: usize) -> bool {
    let quiet = |x: &[f32; SPAN]| x[..count].iter().all(|x| x.abs() < level);
    sides.iter().all(quiet)
}

/// The low cut and the high cut of both sides, a frame apart.
pub struct Band {
    filters: [Filter; 4],
    bank: Bank,
    last: F4,
    open: bool,
}
impl Band {
    pub fn new([low, high]: [f32; 2], [q, p]: [f32; 2], rate: f32) -> Self {
        let (cut, roof) = (Filter::new(low, q, rate), Filter::new(high, p, rate));
        let filters = [cut, cut, roof, roof];
        Self {
            filters,
            bank: Bank::new(filters),
            last: F4::splat(0.),
            open: false,
        }
    }
    pub fn clear(&mut self) {
        (self.bank, self.last) = (Bank::new(self.filters), F4::splat(0.));
        self.open = false;
    }
    /// Filters in place, and tells whether anything comes out.
    pub fn render(&mut self, sides: &mut Sides, count: usize) -> bool {
        let resting = below(sides, NOTHING, count);
        if self.open || !resting {
            let [left, right] = &mut *sides;
            let mut last = self.last;
            for (l, r) in left[..count].iter_mut().zip(&mut right[..count]) {
                let x = F4::new([*l, *r, last.first(), last.second()]);
                let (low, _, high) = self.bank.tick(x);
                (last, *l, *r) = (high, low.third(), low.fourth());
            }
            self.last = last;
            self.open = !(resting && below(sides, NOTHING, count));
        }
        if !self.open {
            self.clear();
            *sides = [[0.; SPAN]; 2];
        }
        self.open
    }
}

/// All the delays share one memory that turns under them: what is written at
/// an address is found, some frames later, as many places further on.
pub struct Ring {
    data: Vec<f32>,
    size: usize,
    head: usize,
    // Frames around a moving address that are read with it.
    edge: usize,
}
impl Ring {
    /// Addresses can move by this many frames, more or less.
    pub fn new(depth: f32) -> Self {
        Self {
            data: vec![],
            size: 0,
            head: 0,
            edge: depth.ceil() as usize + 2,
        }
    }
    // The start of the memory is repeated after its end: no span is split.
    fn guard(&self) -> usize {
        SPAN + 2 * self.edge + 4
    }
    /// The address of a new line of this length.
    pub fn room(&mut self, frames: usize) -> usize {
        let address = self.size;
        self.size += frames + self.guard();
        address
    }
    /// Takes the memory of the lines so far. Fewer or shorter ones can follow.
    pub fn reserve(&mut self) {
        self.data = vec![0.; self.size + self.guard()];
    }
    pub fn clear(&mut self) {
        self.data.fill(0.);
        self.head = 0;
    }
    #[inline(always)]
    fn place(&self, address: usize) -> usize {
        let at = self.head + self.size - address;
        if at < self.size {
            at
        } else {
            at - self.size
        }
    }
    #[inline(always)]
    pub fn write(&mut self, address: usize, x: &[f32]) {
        let (at, guard) = (self.place(address), self.guard());
        let end = at + x.len();
        self.data[at..end].copy_from_slice(x);
        if at < guard {
            self.data.copy_within(at..end.min(guard), at + self.size);
        } else if end > self.size {
            self.data.copy_within(self.size..end, 0);
        }
    }
    #[inline(always)]
    pub fn read(&self, address: usize) -> &[f32; SPAN] {
        let at = self.place(address);
        self.data[at..].first_chunk().unwrap_or(&[0.; SPAN])
    }
    /// Reads between the frames, at an address that moves along a curve.
    #[inline(always)]
    pub fn follow(&self, address: usize, curve: [f32; 4], out: &mut [f32; SPAN], count: usize) {
        let at = self.place(address + self.edge);
        let data = &self.data[at..at + SPAN + 2 * self.edge];
        let from = |whole: f32| (self.edge as f32 - 2. - whole) as usize;
        let [a, b, c, d] = curve.map(F4::splat);
        let delay = |t: usize| {
            let t = F4::splat(t as f32) + F4::new([0., 1., 2., 3.]);
            a + t * (b + t * (c + t * d))
        };
        // So slow an address hardly ever steps over a frame. On its way it goes
        // beyond the two ends by less than a hundredth of one.
        let (start, end) = (curve[0], delay(count).first());
        let whole = (start.min(end) - 0.01).floor();
        if whole == (start.max(end) + 0.01).floor() {
            let frames: [&[f32; SPAN]; 4] =
                from_fn(|k| data[from(whole) + k..].first_chunk().unwrap_or(&[0.; SPAN]));
            for t in (0..count).step_by(4) {
                let f = delay(t) - F4::splat(whole);
                cubic(f, frames.map(|x| F4::load(&x[t..]))).store(&mut out[t..]);
            }
        } else {
            for t in (0..count).step_by(4) {
                let whole = delay(t).floor();
                let f = delay(t) - whole;
                let whole = [whole.first(), whole.second(), whole.third(), whole.fourth()];
                let frames = from_fn(|k| F4::load(&data[from(whole[k]) + t + k..]));
                cubic(f, F4::transpose(frames)).store(&mut out[t..]);
            }
        }
    }
    pub fn turn(&mut self, count: usize) {
        self.head += count;
        if self.head >= self.size {
            self.head -= self.size;
        }
    }
}

// The cubic through four frames in a row, between the two in the middle.
#[inline(always)]
fn cubic(f: F4, [x3, x2, x1, x0]: [F4; 4]) -> F4 {
    let (one, two) = (F4::splat(1.), F4::splat(2.));
    let (half, sixth) = (F4::splat(0.5), F4::splat(1. / 6.));
    let (up, down, far) = (f + one, f - one, f - two);
    let outer = f * down * sixth * (up * x3 - far * x0);
    let inner = up * far * half * (down * x1 - f * x2);
    outer + inner
}

/// Four delays that swing, in frames, as slowly as the clock turns.
#[derive(Clone, Copy)]
pub struct Swing {
    now: F4,
    ease: F4,
}
impl Swing {
    pub fn new(rate: f32) -> Self {
        Self {
            now: F4::splat(0.),
            ease: F4::splat(3. / rate),
        }
    }
    /// The next frames, as the coefficients of a cubic each, of what a filter
    /// makes of four oscillations with this value, slope and turn per frame.
    /// So they never leave their range nor bend the pitch by more than a few
    /// cents, not even when the clock jumps or a short lap makes them quick:
    /// the quicker, the smaller. If nothing sounds they start in their place.
    pub fn next(
        &mut self,
        value: F4,
        slope: F4,
        turn: F4,
        free: bool,
        count: usize,
    ) -> [[f32; 4]; 4] {
        let (zero, one) = (F4::splat(0.), F4::splat(1.));
        let (ease, late) = (self.ease, turn * self.ease.recip());
        let share = (one + late * late).recip();
        let (value, slope) = (
            share * (value - late * slope),
            share * (slope + late * value),
        );
        let lag = if free { zero } else { self.now - value };
        let curve = [
            value + lag,
            turn * slope - ease * lag,
            F4::splat(0.5) * (ease * ease * lag - turn * turn * value),
            zero - F4::splat(1. / 6.) * (ease * ease * ease * lag + turn * turn * turn * slope),
        ];
        let end = F4::splat(count as f32);
        self.now = curve[0] + end * (curve[1] + end * (curve[2] + end * curve[3]));
        F4::transpose(curve).map(|x| [x.first(), x.second(), x.third(), x.fourth()])
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::math::Noise;

    pub const RATE: f32 = 48000.;
    pub type Sound = [Vec<f32>; 2];
    const ALL: [Place; 5] = [
        Place::Studio,
        Place::Room,
        Place::Plate,
        Place::Hall,
        Place::Cathedral,
    ];

    pub fn song(rate: f32, seconds: f64) -> Clock {
        Clock {
            rate,
            position: 0.,
            period: seconds * rate as f64,
        }
    }

    // Renders in blocks of these sizes, over and over, and moves the clock.
    pub fn play(
        clock: &mut Clock,
        input: &Sound,
        blocks: &[usize],
        mut render: impl FnMut(&Clock, [&[f32]; 2], [&mut [f32]; 2]),
    ) -> Sound {
        let mut out = input.clone();
        let [left, right] = &mut out;
        let mut at = 0;
        for block in blocks.iter().cycle() {
            let span = at..(at + block).min(left.len());
            if span.is_empty() {
                break;
            }
            let input = [&input[0][span.clone()], &input[1][span.clone()]];
            let output = [&mut left[span.clone()], &mut right[span.clone()]];
            render(clock, input, output);
            clock.position += span.len() as f64;
            at = span.end;
        }
        out
    }

    pub fn noise(seed: u32, frames: usize, level: f32) -> Sound {
        let mut noise = Noise(seed);
        [0; 2].map(|_| (0..frames).map(|_| level * noise.next()).collect())
    }

    pub fn click(sides: [f32; 2], frames: usize) -> Sound {
        sides.map(|x| {
            let mut side = vec![0.; frames];
            side[0] = x;
            side
        })
    }

    pub fn db(power: f64) -> f64 {
        10. * power.max(1e-30).log10()
    }

    pub fn power(x: &Sound) -> f64 {
        x.iter().flatten().map(|x| (*x as f64).powi(2)).sum()
    }

    // The largest difference between two sounds against the peak of the first.
    pub fn difference(a: &Sound, b: &Sound) -> f64 {
        let peak = a.iter().flatten().fold(0f32, |peak, x| peak.max(x.abs()));
        let pairs = a.iter().flatten().zip(b.iter().flatten());
        let most = pairs.fold(0f32, |most, (a, b)| most.max((a - b).abs()));
        2. * db((most / peak) as f64)
    }

    fn fourier(x: &mut [(f64, f64)]) {
        let size = x.len();
        for i in 0..size {
            let j = i.reverse_bits() >> (usize::BITS - size.ilog2());
            if i < j {
                x.swap(i, j);
            }
        }
        let mut half = 1;
        while half < size {
            let turns =
                (0..half).map(|k| (std::f64::consts::PI * k as f64 / half as f64).sin_cos());
            let turns: Vec<_> = turns.collect();
            for x in x.chunks_exact_mut(2 * half) {
                let (a, b) = x.split_at_mut(half);
                for ((a, b), (sin, cos)) in a.iter_mut().zip(b).zip(&turns) {
                    let c = (b.0 * cos + b.1 * sin, b.1 * cos - b.0 * sin);
                    *b = (a.0 - c.0, a.1 - c.1);
                    *a = (a.0 + c.0, a.1 + c.1);
                }
            }
            half *= 2;
        }
    }

    // A piece of a sound that comes and goes softly.
    pub fn window(x: &Sound, from: usize, frames: usize) -> Sound {
        let hann = |i: usize| 0.5 - 0.5 * (TAU * (i as f32 + 0.5) / frames as f32).cos();
        let piece = |x: &[f32]| x.iter().enumerate().map(|(i, x)| hann(i) * x).collect();
        from_fn(|side| piece(&x[side][from..from + frames]))
    }

    // At each frequency the power of the left, the power of the right and what
    // they have in common.
    pub struct Spectrum(Vec<[f64; 3]>, f64);
    impl Spectrum {
        pub fn new(x: &Sound, rate: f32) -> Self {
            let size = (x[0].len() * 5 / 4).next_power_of_two();
            let mut both = vec![(0., 0.); size];
            for (both, (l, r)) in both.iter_mut().zip(x[0].iter().zip(&x[1])) {
                *both = (*l as f64, *r as f64);
            }
            fourier(&mut both);
            let powers = (0..size / 2).map(|k| {
                let (a, b) = (both[k], both[(size - k) % size]);
                let left = (0.5 * (a.0 + b.0), 0.5 * (a.1 - b.1));
                let right = (0.5 * (a.1 + b.1), 0.5 * (b.0 - a.0));
                [
                    left.0 * left.0 + left.1 * left.1,
                    right.0 * right.0 + right.1 * right.1,
                    left.0 * right.0 + left.1 * right.1,
                ]
            });
            Self(powers.collect(), rate as f64 / size as f64)
        }
        // The mean between two frequencies: one for a click.
        pub fn band(&self, from: f64, to: f64) -> [f64; 3] {
            let lines = &self.0[(from / self.1) as usize..(to / self.1) as usize + 1];
            let sum = lines
                .iter()
                .fold([0.; 3], |sum, x| from_fn(|i| sum[i] + x[i]));
            sum.map(|x| x / lines.len() as f64)
        }
        // How far the loudest line stands out of the third octave around it.
        fn ring(&self, from: f64, to: f64) -> f64 {
            let mut sums = vec![0.];
            for x in &self.0 {
                sums.push(sums[sums.len() - 1] + x[0] + x[1]);
            }
            let line = |k: usize| {
                let (a, b) = (k * 1000 / 1122, (k * 1122 / 1000 + 1).min(self.0.len()));
                (sums[k + 1] - sums[k]) * (b - a) as f64 / (sums[b] - sums[a])
            };
            db(((from / self.1) as usize..(to / self.1) as usize)
                .map(line)
                .fold(0., f64::max))
        }
    }

    fn answer(rate: f32, place: Place, sides: [f32; 2], seconds: f32) -> Sound {
        let mut space = Space::new(rate, place);
        let input = click(sides, (seconds * rate) as usize);
        play(&mut song(rate, 8.), &input, &[128], |c, x, y| {
            space.render(c, x, y)
        })
    }

    // The decay a place is meant to have at a frequency.
    fn designed(place: Place, hz: f64) -> f64 {
        let design = &PLACES[place as usize];
        let [low, mid, high] = design.decay.map(|t| 1. / t as f64);
        let [below, above] = design.cross.map(|cross| (hz / cross as f64).powi(2));
        1. / (mid + (low - mid) / (1. + below) + (high - mid) * above / (1. + above))
    }

    // The decay it has, from the energy still to come 5 and 35 dB below all.
    fn measured(x: &Sound, rate: f32, hz: f64) -> f64 {
        let hop = 0.005 * rate as f64;
        let frames = (x[0].len() as f64 / hop) as usize - 11;
        let mut left = 0.;
        let mut energy: Vec<f64> = (0..frames)
            .rev()
            .map(|i| {
                let piece = window(x, (i as f64 * hop) as usize, (0.05 * rate) as usize);
                let [l, r, _] = Spectrum::new(&piece, rate).band(hz * 0.7071, hz * 1.4142);
                left += l + r;
                db(left)
            })
            .collect();
        energy.reverse();
        let points: Vec<(f64, f64)> = (0..frames)
            .map(|i| (0.005 * i as f64, energy[i] - energy[0]))
            .filter(|(_, y)| *y < -5. && *y > -35.)
            .collect();
        let count = points.len() as f64;
        let (x, y) = points
            .iter()
            .fold((0., 0.), |m, p| (m.0 + p.0 / count, m.1 + p.1 / count));
        let (xy, xx) = points.iter().fold((0., 0.), |s, p| {
            (s.0 + (p.0 - x) * (p.1 - y), s.1 + (p.0 - x) * (p.0 - x))
        });
        -60. * xx / xy
    }

    #[test]
    fn white_noise_comes_out_as_loud_as_it_went_in() {
        for place in ALL {
            let decay = PLACES[place as usize].decay[0];
            for rate in [44100., 48000., 96000.] {
                let warm = (1.5 * decay * rate) as usize;
                let input = noise(7, warm + 5 * rate as usize, 0.1);
                let mut space = Space::new(rate, place);
                let out = play(&mut song(rate, 8.), &input, &[128], |c, x, y| {
                    space.render(c, x, y)
                });
                let gain = db(power(&out.map(|x| x[warm..].to_vec()))
                    / power(&input.map(|x| x[warm..].to_vec())));
                // A place sounds the same at every rate: at the highest one,
                // half of a white noise lies where nobody hears it.
                let heard = db((48000. / rate as f64).min(1.));
                println!("{place:?} {rate} {:.2} dB", gain - heard);
                assert!((gain - heard).abs() < 0.5);
            }
        }
    }

    #[test]
    fn every_octave_decays_as_designed() {
        for place in ALL {
            let tail = answer(RATE, place, [1., 1.], 0.8 * PLACES[place as usize].decay[0]);
            for hz in [125., 250., 500., 1000., 2000., 4000., 8000.] {
                let (now, wanted) = (measured(&tail, RATE, hz), designed(place, hz));
                println!("{place:?} {hz} Hz {now:.2} s, designed {wanted:.2} s");
                assert!((now / wanted - 1.).abs() < 0.1);
            }
        }
    }

    // Abel and Huang: the share of a window beyond its standard deviation,
    // which is one for noise. Milliseconds from the input to the first window
    // of twenty that comes close.
    fn dense_from(x: &[f32], rate: f32) -> f32 {
        let frames = (0.02 * rate) as usize;
        let window = |i: usize| 1. - (TAU * (i as f32 + 0.5) / frames as f32).cos();
        let dense = |x: &[f32]| {
            let power = x.iter().enumerate().map(|(i, x)| window(i) * x * x);
            let power = power.sum::<f32>() / frames as f32;
            let beyond = x.iter().enumerate().filter(|(_, x)| *x * *x > power);
            let share = beyond.map(|(i, _)| window(i)).sum::<f32>() / frames as f32;
            power > 1e-12 && share > 0.9 * 0.3173
        };
        let hop = (0.001 * rate) as usize;
        let first = (0..).position(|k| dense(&x[k * hop..k * hop + frames]));
        first.unwrap() as f32 + 10.
    }

    #[test]
    fn echoes_are_soon_too_many_to_count() {
        for place in ALL {
            for rate in [32000., 44100., 48000., 88200., 96000., 192000.] {
                for sides in [[1., 0.], [0., 1.], [1., 1.]] {
                    let tail = answer(rate, place, sides, 0.2);
                    let [left, right] = tail.map(|x| dense_from(&x, rate));
                    println!("{place:?} {rate} {sides:?} dense from {left} and {right} ms");
                    let limit = if place == Place::Plate { 30. } else { 80. };
                    assert!(left < limit && right < limit);
                }
            }
        }
    }

    #[test]
    fn a_sound_starts_without_holes_or_bumps() {
        for place in ALL {
            let design = &PLACES[place as usize];
            let tail = answer(RATE, place, [1., 1.], 0.2);
            // Five milliseconds at a time, as if nothing decayed.
            let levels: [f64; 16] = from_fn(|k| {
                let (gap, since) = (0.001 * design.gap, 0.005 * k as f32);
                let piece = part(&tail, gap + since..gap + since + 0.005, RATE);
                db(power(&piece)) + (60. * since / design.decay[1]) as f64
            });
            let mean = levels.iter().sum::<f64>() / 16.;
            let apart = levels.map(|x| x - mean);
            println!("{place:?} {apart:.0?} dB");
            assert!(apart.iter().all(|x| x.abs() < 6.));
        }
    }

    #[test]
    fn no_mode_rings_in_the_late_tail() {
        for place in ALL {
            let decay = PLACES[place as usize].decay[1];
            let frames = ((0.45 * decay).min(1.) * RATE) as usize;
            for sides in [[1., 0.], [0., 1.]] {
                let mut tail = answer(RATE, place, sides, 1.3 * decay);
                for x in tail.iter_mut().flat_map(|x| x.iter_mut().enumerate()) {
                    *x.1 *= 10f32.powf(3. * x.0 as f32 / (decay * RATE));
                }
                for share in [0.25, 0.5, 0.75] {
                    let from = (share * decay * RATE) as usize;
                    let ring = Spectrum::new(&window(&tail, from, frames), RATE).ring(250., 7000.);
                    println!("{place:?} {sides:?} from {share} T60: {ring:.1} dB");
                    assert!(ring < 10.);
                }
            }
        }
    }

    #[test]
    fn a_source_in_the_middle_spreads_and_survives_in_mono() {
        for place in ALL {
            let tail = answer(RATE, place, [1., 1.], PLACES[place as usize].decay[0]);
            let whole = Spectrum::new(&tail, RATE);
            for (from, to) in [(300., 1000.), (1000., 4000.), (4000., 12000.)] {
                let [left, right, both] = whole.band(from, to);
                let same = both / (left * right).sqrt();
                println!("{place:?} {from}-{to} Hz: correlation {same:.2}");
                assert!(same.abs() < 0.25);
            }
            let sum = tail[0]
                .iter()
                .zip(&tail[1])
                .map(|(l, r)| (l + r) as f64 / 2.);
            let mono = db(2. * sum.map(|x| x * x).sum::<f64>() / power(&tail));
            println!("{place:?} in mono {mono:.2} dB");
            assert!(mono > -3.5);
        }
    }

    // What a steady tone does not explain: a click is all of it.
    pub fn beside(x: &[f32], hz: f32, rate: f32) -> f32 {
        let c = 2. * (TAU * hz / rate).cos();
        let once: Vec<f32> = x.windows(3).map(|x| x[0] - c * x[1] + x[2]).collect();
        let twice = once.windows(3).map(|x| (x[0] - c * x[1] + x[2]).abs());
        twice.fold(0., f32::max) / x.iter().fold(0., |peak: f32, x| peak.max(x.abs()))
    }

    // A tone that starts so softly that only the effect can click.
    pub fn tone(hz: f32, rate: f32, seconds: f32) -> Sound {
        let at = |i: usize| {
            let turns = (hz as f64 * i as f64 / rate as f64).fract() as f32;
            let start = (i as f32 / rate).min(0.5);
            (0.25 - 0.25 * (TAU * start).cos()) * (TAU * turns).sin()
        };
        [0; 2].map(|_| (0..(seconds * rate) as usize).map(at).collect())
    }

    pub fn part(x: &Sound, seconds: std::ops::Range<f32>, rate: f32) -> Sound {
        let at = |x: f32| (x * rate) as usize;
        from_fn(|side| x[side][at(seconds.start)..at(seconds.end)].to_vec())
    }

    #[test]
    fn another_place_and_another_time_come_without_a_click() {
        let mut space = Space::new(RATE, Place::Hall);
        let mut clock = song(RATE, 8.);
        let input = tone(600., RATE, 28.);
        let mut start = 0.;
        for place in [0, 3, 0, 4, 2, 1, 3] {
            // A place at a time, then the song jumps to another bar.
            for (jump, limit) in [(0., 1e-5), (12345., 3e-4)] {
                space.set(ALL[place]);
                clock.position += jump;
                let input = part(&input, start..start + 2., RATE);
                start += 2.;
                let out = play(&mut clock, &input, &[128], |c, x, y| space.render(c, x, y));
                let click = out
                    .iter()
                    .fold(0f32, |most, x| most.max(beside(x, 600., RATE)));
                let level = 2. * db(click as f64);
                println!("{:?}, jump {jump}: {level:.1} dB beside", ALL[place]);
                assert!(click < limit);
            }
        }
    }

    // Three sounds in a row, each with a setting of its own, whole and in
    // pieces of all sizes. The largest difference against the peak.
    pub fn split<E>(
        rate: f32,
        new: impl Fn() -> E,
        set: impl Fn(&mut E, usize),
        render: impl Fn(&mut E, &Clock, [&[f32]; 2], [&mut [f32]; 2]),
    ) -> f64 {
        let run = |blocks: &[usize]| {
            let (mut effect, mut clock) = (new(), song(rate, 8.));
            let mut whole: Sound = [vec![], vec![]];
            for n in 0..3 {
                set(&mut effect, n);
                let input = noise(n as u32 + 1, 30011, 0.3);
                let part = play(&mut clock, &input, blocks, |c, x, y| {
                    render(&mut effect, c, x, y)
                });
                for (whole, part) in whole.iter_mut().zip(part) {
                    whole.extend(part);
                }
            }
            whole
        };
        difference(&run(&[128]), &run(&[1, 90, 128, 17, 3, 64, 127]))
    }

    #[test]
    fn the_result_does_not_depend_on_the_size_of_the_blocks() {
        for rate in [32000., RATE] {
            let apart = split(
                rate,
                || Space::new(rate, Place::Hall),
                |space, n| space.set([Place::Hall, Place::Plate, Place::Studio][n]),
                |space, c, x, y| space.render(c, x, y),
            );
            println!("{rate} {apart:.1} dB");
            assert!(apart < -100.);
        }
    }

    #[test]
    fn each_lap_sounds_like_the_one_before() {
        for place in ALL {
            let mut space = Space::new(RATE, place);
            let mut clock = song(RATE, 2.);
            let mut lap = noise(5, 96000, 0.5);
            for x in &mut lap {
                x[20000..].fill(0.);
            }
            let mut render = || play(&mut clock, &lap, &[128], |c, x, y| space.render(c, x, y));
            // Two decays of the longest place and a little more.
            for _ in 0..6 {
                render();
            }
            let apart = difference(&render(), &render());
            println!("{place:?} {apart:.1} dB");
            assert!(apart < -90.);
        }
    }

    #[test]
    fn a_moving_address_never_takes_a_frame_for_the_next() {
        let mut ring = Ring::new(20.);
        let line = ring.room(300);
        ring.reserve();
        // On a ramp, what is read tells how late it is.
        for block in 0..6 {
            ring.turn(SPAN);
            let ramp: [f32; SPAN] = from_fn(|i| (block * SPAN + i) as f32);
            ring.write(line, &ramp);
        }
        let (mut out, mut noise) = ([0.; SPAN], Noise(4));
        // Slow turns right on a whole number of frames, and quick ones that step
        // over it.
        for (near, bend) in [(2e-6, 1e-8), (0.5, 1e-5)] {
            for n in 0..4000 {
                let top = (n % 40) as f32 - 20. + near * noise.next();
                let at = 64. + 60. * noise.next();
                let curve = [top - bend * at * at, 2. * bend * at, -bend, 0.];
                ring.follow(line + 200, curve, &mut out, SPAN);
                for (t, x) in out.iter().enumerate() {
                    let late = (5 * SPAN + t) as f32 - x - 200.;
                    let wanted = top - bend * (t as f32 - at).powi(2);
                    assert!((late - wanted).abs() < 0.01);
                }
            }
        }
    }

    #[test]
    fn a_swing_stays_in_its_range_wherever_the_clock_jumps() {
        let (mut swing, mut noise) = (Swing::new(32000.), Noise(9));
        for lap in [0.3, 1., 8.] {
            for _ in 0..20000 {
                let mut clock = song(32000., lap);
                clock.position = 1e6 * noise.next() as f64;
                let cycles = [0.23, 1.19, 5.7, 5.7].map(|hz| clock.cycle(hz));
                let phase = F4::new(cycles.map(|cycle| cycle.0 as f32));
                let turn = F4::splat(TAU) * F4::new(cycles.map(|cycle| cycle.1 as f32));
                let slope = sines(phase + F4::splat(0.25));
                for [a, b, c, d] in swing.next(sines(phase), slope, turn, false, 128) {
                    let at = |t: f32| a + t * (b + t * (c + t * d));
                    assert!((0..=128).all(|t| at(t as f32).abs() < 1.001));
                }
            }
        }
    }

    #[test]
    fn a_silent_place_gives_exact_zeros() {
        for place in ALL {
            for rate in [44100., 96000.] {
                let mut space = Space::new(rate, place);
                let mut clock = song(rate, 8.);
                let mut input = noise(3, (14. * rate) as usize, 1.);
                for x in &mut input {
                    x[rate as usize / 4..].fill(0.);
                }
                assert!(space.silent());
                let out = play(&mut clock, &input, &[128], |c, x, y| space.render(c, x, y));
                assert!(space.silent());
                let end = out[0].iter().rposition(|x| *x != 0.).unwrap() as f32 / rate;
                println!("{place:?} {rate} silent after {end:.2} s");
                assert!(end < 0.3 + 2.5 * PLACES[place as usize].decay[0]);
                assert!(out.iter().flatten().all(|x| *x == 0. || x.abs() > 1e-30));
                assert!(space.networks[0].ring.data.iter().all(|x| *x == 0.));
            }
        }
    }

    #[test]
    fn a_place_is_the_same_at_every_rate() {
        for place in ALL {
            let decay = PLACES[place as usize].decay[1];
            let look = |rate: f32| {
                let tail = answer(rate, place, [1., 1.], 1.2 * decay);
                let whole = Spectrum::new(&tail, rate);
                let [left, right, _] = whole.band(300., 6000.);
                (db(left + right), measured(&tail, rate, 1000.))
            };
            let (level, time) = look(RATE);
            for rate in [32000., 44100., 88200., 192000.] {
                let (l, t) = look(rate);
                println!("{place:?} {rate} {:.2} dB {:.2}", l - level, t / time);
                assert!((l - level).abs() < 0.6 && (t / time - 1.).abs() < 0.08);
            }
        }
    }
}
