//! One engine for everything that is struck, shaken or scraped. A recipe in
//! kits.rs or hands.rs combines ringing partials, heads whose tension falls,
//! four colours of noise and a cluster of squares. Nothing is allocated.
use crate::math::{
    pole, saturate, saws, sine, step, Bank, Chunk, Filter, Lowpass, Modes, Noise, CHUNK, INAUDIBLE,
};
use crate::simd::F4;
use crate::Note;
use std::f32::consts::TAU;

const LANES: usize = 4;
const EVENTS: usize = 14;
// Noise this far below a stroke is lost under any other sound.
const HUSH: f32 = 1e-4;

#[derive(Clone, Copy)]
pub enum Color {
    Low(f32, f32),
    Band(f32, f32),
    High(f32, f32),
}
use Color::*;

// A frequency ratio that relaxes to one: a fast fall and a slow one.
#[derive(Clone, Copy, Default)]
struct Bend {
    depth: [f32; 2],
    decay: [f32; 2],
    pole: [f32; 2],
}
impl Bend {
    fn add(&mut self, depth: f32, decay: f32) {
        let slot = usize::from(self.decay[0] > 0.);
        (self.depth[slot], self.decay[slot]) = (depth, decay);
    }
    // Skip the elapsed time and return the cycles gained in the meantime.
    fn start(&mut self, rate: f32, elapsed: f32) -> f32 {
        let mut gained = 0.;
        for i in 0..2 {
            if self.decay[i] > 0. {
                let left = (-elapsed / self.decay[i]).exp();
                gained += self.depth[i] * self.decay[i] * (1. - left);
                self.depth[i] *= left;
                self.pole[i] = pole(self.decay[i], rate);
            }
        }
        gained
    }
    #[inline(always)]
    fn next(&mut self) -> f32 {
        let now = self.depth[0] + self.depth[1];
        self.depth[0] *= self.pole[0];
        self.depth[1] *= self.pole[1];
        now
    }
    fn settled(&self) -> bool {
        self.depth[0].abs() + self.depth[1].abs() < 1e-4
    }
}

#[derive(Clone, Copy, Default)]
pub struct Head {
    phase: f32,
    hz: f32,
    level: f32,
    decay: f32,
    pole: f32,
    grit: f32,
    bend: Bend,
    supple: f32,
}
impl Head {
    // Start sharp by this ratio and settle in so many seconds.
    pub fn fall(&mut self, depth: f32, seconds: f32) -> &mut Self {
        self.bend.add(depth * self.supple, seconds);
        self
    }
    // Flatten the crests of the sine towards a triangle and a square.
    pub fn grit(&mut self, amount: f32) -> &mut Self {
        self.grit = 1. + 3. * amount;
        self
    }
}

#[derive(Clone, Copy, Default)]
struct Event {
    at: f32,
    lane: usize,
    level: f32,
    decay: f32,
}

// One of the four noises while the recipe describes it.
pub struct Lane<'a> {
    strike: &'a mut Strike,
    at: usize,
}
impl Lane<'_> {
    pub fn wide(self, width: f32) -> Self {
        self.strike.width[self.at] = width * (0.55 + 0.9 * self.strike.motion);
        self
    }
    pub fn rise(self, seconds: f32) -> Self {
        self.strike.rise[self.at] = 1. - pole(seconds, self.strike.rate);
        self
    }
    // A further contact, as in the hands of a clap or the bounce of a stick.
    pub fn again(self, at: f32, level: f32, decay: f32) -> Self {
        let s = &mut *self.strike;
        let late = 1. + 0.22 * s.loose * s.random.next();
        s.event(at * late, self.at, level * s.gains[self.at], decay);
        self
    }
    // The gate of the eighties closes on a room that is still loud.
    pub fn cut(self, at: f32) -> Self {
        self.strike.event(at, self.at, 0., 0.004);
        self
    }
    // Take the squares instead of the noise.
    pub fn metal(self) -> Self {
        // The squares are as loud at any rate, unlike the noise per hertz.
        self.strike.metal[self.at] = (48000. / self.strike.rate).sqrt();
        self.strike.noise[self.at] = 0.;
        self
    }
    // Separate contacts: how many a second, how regular, how long each.
    pub fn grains(self, rate: f32, scatter: f32, contact: f32) -> Self {
        let s = &mut *self.strike;
        s.interval[self.at] = s.rate / rate;
        s.scatter[self.at] = scatter;
        s.contact[self.at] = pole(contact, s.rate);
        s.touching[self.at] = 0.;
        self
    }
}

pub(crate) struct Strike {
    rate: f32,
    elapsed: f32,
    gate: f32,
    length: f32,
    stretch: f32,
    // Samples left before nothing can be heard any more.
    left: u32,
    pub v: f32,
    pub touch: f32,
    pub motion: f32,
    // How much one stroke differs from the next: a hand, or a circuit.
    loose: f32,
    // Slope of the partials with the touch and with the force.
    tilt: f32,
    // The first partial, where the slope starts.
    floor: f32,
    tuning: f32,
    longest: f32,
    pub random: Noise,

    modes: Modes,
    flex: Bend,
    heads: [Head; 3],
    head: usize,

    lane: usize,
    filters: [Filter; LANES],
    gains: [f32; LANES],
    width: [f32; LANES],
    rise: [f32; LANES],
    metal: [f32; LANES],
    noise: [f32; LANES],
    interval: [f32; LANES],
    scatter: [f32; LANES],
    contact: [f32; LANES],
    touching: [f32; LANES],
    timer: [f32; LANES],
    // The outputs of a filter that make up its colour.
    lows: [f32; LANES],
    bands: [f32; LANES],
    highs: [f32; LANES],
    banks: [Bank; 2],
    env: [f32; LANES],
    poles: [f32; LANES],
    smooth: F4,
    // The air and the microphone round off the top of the noise.
    air: F4,
    airs: [F4; 2],
    events: [Event; EVENTS],
    event: usize,
    due: u32,
    clock: u32,

    phases: [F4; 2],
    speeds: [F4; 2],
    volumes: [F4; 2],
    pitch: Bend,
    // Multiply the two halves of the cluster, or leave plain saws.
    ring: bool,
    sawtooth: bool,

    pub drive: f32,
    pub pan: f32,
    // Coarseness of a sampler: the size of its steps and its rate.
    crush: f32,
    hold: f32,
    beat: f32,
    held: (f32, f32),
    lid: Option<Lowpass>,
}

impl Strike {
    pub fn new(n: &Note, electronic: bool) -> Self {
        let mut random = Noise(n.seed.rotate_left(7) | 1);
        random.next();
        let loose = n.motion * if electronic { 0.22 } else { 1. };
        let silent = || Bank::new([Filter::new(1000., 1., n.rate); 4]);
        Self {
            rate: n.rate,
            elapsed: n.elapsed,
            gate: n.gate,
            length: n.length,
            left: 0,
            stretch: n.length.powf(0.6),
            v: n.v,
            touch: n.touch,
            motion: n.motion,
            loose,
            tilt: 1.5 * (n.touch - 0.5) + 0.7 * (n.v - 0.8),
            floor: 0.,
            tuning: 1. + 0.013 * loose * random.next(),
            longest: 0.,
            random,
            modes: Modes::new(n.rate, n.elapsed),
            flex: Bend::default(),
            heads: [Head::default(); 3],
            head: 0,
            lane: 0,
            filters: [Filter::new(1000., 1., n.rate); LANES],
            gains: [0.; LANES],
            width: [0.; LANES],
            rise: [1.; LANES],
            metal: [0.; LANES],
            noise: [1.; LANES],
            interval: [0.; LANES],
            scatter: [0.; LANES],
            contact: [1.; LANES],
            touching: [1.; LANES],
            timer: [0.; LANES],
            lows: [0.; LANES],
            bands: [0.; LANES],
            highs: [0.; LANES],
            banks: [silent(), silent()],
            env: [0.; LANES],
            poles: [0.; LANES],
            smooth: F4::splat(0.),
            air: F4::splat(1. - pole(1. / (TAU * if electronic { 12500. } else { 8500. }), n.rate)),
            airs: [F4::splat(0.); 2],
            events: [Event::default(); EVENTS],
            event: 0,
            due: u32::MAX,
            clock: 0,
            phases: [F4::splat(0.); 2],
            speeds: [F4::splat(0.); 2],
            volumes: [F4::splat(0.); 2],
            pitch: Bend::default(),
            ring: false,
            sawtooth: false,
            drive: 0.,
            pan: 0.,
            crush: 0.,
            hold: 0.,
            beat: 1.,
            held: (0., 0.),
            lid: None,
        }
    }

    fn lasting(&mut self, decay: f32) -> f32 {
        self.longest = self.longest.max(decay);
        decay * self.stretch
    }

    // A partial that rings at a fixed pitch. The touch tilts the partials
    // above the first, as a harder stick or a stroke nearer the edge does.
    pub fn mode(&mut self, hz: f32, level: f32, decay: f32, pan: f32) {
        let phase = 0.04 * self.random.next();
        self.partial(hz, level, decay, pan, phase);
    }

    fn partial(&mut self, hz: f32, level: f32, decay: f32, pan: f32, phase: f32) {
        if self.floor == 0. {
            self.floor = hz;
        }
        let color = (hz / self.floor).max(0.25).powf(self.tilt);
        let level = level * color * (1. + 0.24 * self.loose * self.random.next());
        let hz = hz * self.tuning * (1. + 0.002 * self.loose * self.random.next());
        let decay = self.lasting(decay);
        self.modes.add(hz, level, decay, pan, phase);
    }

    pub fn modes(&mut self, level: f32, decay: f32, partials: &[(f32, f32, f32)]) {
        for (i, &(hz, amp, time)) in partials.iter().enumerate() {
            let pan = if i == 0 {
                0.
            } else {
                0.12 * (1 - 2 * (i as i32 & 1)) as f32
            };
            self.mode(hz, level * amp, decay * time, pan);
        }
    }

    // The modes of a round skin. A stroke in the centre moves it whole; one
    // near the edge wakes the modes with nodal diameters.
    pub fn skin(&mut self, hz: f32, level: f32, decay: f32, edge: f32) {
        let edge = (edge + 0.5 * (self.touch - 0.5)).clamp(0., 1.);
        for (ratio, amp, time) in [
            (1., 1. - 0.4 * edge, 1.),
            (1.594, 0.08 + 0.62 * edge, 0.82),
            (2.136, 0.03 + 0.42 * edge, 0.6),
            (2.296, 0.24 - 0.08 * edge, 0.46),
            (2.653, 0.02 + 0.3 * edge, 0.42),
            (2.918, 0.04 + 0.24 * edge, 0.36),
            (3.5, 0.03 + 0.17 * edge, 0.28),
            (3.6, 0.1, 0.25),
            (4.23, 0.02 + 0.13 * edge, 0.2),
        ] {
            self.mode(hz * ratio, level * amp, decay * time, 0.);
        }
    }

    // The tension that a stroke adds to every partial of a skin.
    pub fn flex(&mut self, depth: f32, seconds: f32) {
        self.flex.add(depth * self.supple(), seconds);
    }

    // Cymbals and sheets: a dense, inharmonic crowd that belongs to the
    // object, not to the stroke, so `metal` fixes its tuning. The top fades
    // before the bottom.
    pub fn plate(
        &mut self,
        metal: u32,
        count: u32,
        range: (f32, f32),
        level: f32,
        decay: (f32, f32),
        slope: f32,
    ) {
        let mut cast = Noise(metal.wrapping_mul(0x9E37_79B9) | 1);
        for _ in 0..4 {
            cast.next();
        }
        self.floor = 1800.;
        for i in 0..count {
            let x = (i as f32 + 0.5 + 0.46 * cast.next()) / count as f32;
            let hz = range.0 * (range.1 / range.0).powf(x);
            let amp = level * (0.65 + 0.35 * cast.next()) * (hz / 3000.).powf(slope);
            let time = decay.0 * (decay.1 / decay.0).powf(x) * (1. + 0.25 * cast.next());
            let (pan, phase) = (0.55 * cast.next(), self.random.next());
            self.partial(hz, amp, time, pan, phase);
        }
    }

    fn supple(&self) -> f32 {
        (0.6 + 0.8 * self.motion) * (0.55 + 0.5 * self.v) * (0.75 + 0.5 * self.touch)
    }

    // A skin or an oscillator reduced to its fundamental.
    pub fn drum(&mut self, hz: f32, level: f32, decay: f32) -> &mut Head {
        let decay = self.lasting(decay);
        let head = Head {
            hz: hz * self.tuning,
            level,
            decay,
            supple: self.supple(),
            ..Default::default()
        };
        self.head += 1;
        self.heads[self.head - 1] = head;
        &mut self.heads[self.head - 1]
    }

    // Noise at the given RMS level, whatever its colour and the sample rate.
    pub fn hiss(&mut self, color: Color, level: f32, decay: f32) -> Lane<'_> {
        let at = self.lane;
        self.lane += 1;
        let tone = 2_f32.powf(self.touch - 0.5) * (1. + 0.06 * self.loose * self.random.next());
        let (hz, q, width) = match color {
            Low(hz, q) => (hz, q, hz * 1.1),
            Band(hz, q) => (hz, q, 1.57 * hz / q),
            High(hz, q) => (hz, q, (20000. - hz).max(2500.)),
        };
        self.filters[at] = Filter::new(hz * tone, q, self.rate);
        match color {
            Low(..) => self.lows[at] = 1.,
            Band(..) => self.bands[at] = 1. / q,
            High(..) => self.highs[at] = 1.,
        }
        self.gains[at] = (1.5 * self.rate / width.min(self.rate / 2.)).sqrt()
            * (0.72 + 0.56 * self.touch)
            * (1. + 0.16 * self.loose * self.random.next());
        self.event(0., at, level * self.gains[at], decay);
        Lane { strike: self, at }
    }

    fn event(&mut self, at: f32, lane: usize, level: f32, decay: f32) {
        let decay = if level > 0. {
            self.lasting(decay)
        } else {
            decay
        };
        self.longest = self.longest.max(at * 0.2);
        let mut slot = self.event;
        while slot > 0 && self.events[slot - 1].at > at {
            self.events[slot] = self.events[slot - 1];
            slot -= 1;
        }
        self.events[slot] = Event {
            at,
            lane,
            level,
            decay,
        };
        self.event += 1;
    }

    // Up to eight squares with their levels, free running as in a circuit.
    pub fn squares(&mut self, tones: &[(f32, f32)]) {
        let (mut phase, mut speed, mut volume) = ([0.; 8], [0.; 8], [0.; 8]);
        for (i, &(hz, level)) in tones.iter().enumerate() {
            let hz = hz * self.tuning * (1. + 0.004 * self.loose * self.random.next());
            phase[i] = 0.5 + 0.49 * self.random.next();
            speed[i] = hz / self.rate;
            volume[i] = level;
        }
        let load = |x: &[f32; 8]| [F4::load(x), F4::load(&x[4..])];
        (self.phases, self.speeds, self.volumes) = (load(&phase), load(&speed), load(&volume));
    }
    pub fn ringing(&mut self, tones: &[(f32, f32)]) {
        self.squares(tones);
        self.ring = true;
    }
    pub fn saw(&mut self, hz: f32) {
        self.squares(&[(hz, 1.)]);
        self.sawtooth = true;
    }
    pub fn slide(&mut self, depth: f32, seconds: f32) {
        self.pitch.add(depth * self.supple(), seconds);
    }

    // The steps, the rate and the output filter of an old sampler.
    pub fn sampler(&mut self, bits: f32, rate: f32) {
        self.crush = (1. - bits).exp2();
        self.hold = rate / self.rate;
    }
    pub fn lid(&mut self, hz: f32) {
        let hz = hz * 2_f32.powf(self.touch - 0.5);
        self.lid = Some(Lowpass::new(Filter::new(hz, 0.707, self.rate)));
    }

    // Close the recipe and skip the time already played. The tail outlives
    // the slowest component, since most hits are much shorter than their ring.
    pub fn close(mut self) -> (Self, f32) {
        let tail = (self.longest * 9.).clamp(0.09, 4.6);
        self.modes.arrange();
        // The voice envelope speeds the decay up after the gate. 80 dB below
        // the stroke there is nothing left to compute.
        let slow = self.longest * self.stretch;
        let release = 1. / (1. / slow + 1. / (0.154 * tail * self.length));
        let end = (9.2 * slow).min(self.gate + 9.2 * release);
        let late = self.events.iter().fold(0., |late: f32, e| late.max(e.at));
        self.left = ((end + late) * self.rate) as u32;
        self.flex.start(self.rate, self.elapsed);
        for head in &mut self.heads[..self.head] {
            let gained = head.bend.start(self.rate, self.elapsed);
            head.phase = (head.hz * (self.elapsed + gained)).fract();
            head.level *= (-self.elapsed / head.decay).exp();
            head.pole = pole(head.decay, self.rate);
        }
        self.pitch.start(self.rate, self.elapsed);
        self.banks = [Bank::new(self.filters), Bank::new(self.filters)];
        for (timer, interval) in self.timer.iter_mut().zip(self.interval) {
            *timer = interval * 0.3 * (1. + self.random.next());
        }
        self.clock = (self.elapsed * self.rate) as u32;
        self.due = 0;
        self.event = 0;
        let mut last = [(0., 1.); LANES];
        for event in self.events {
            if event.decay == 0. || event.at > self.elapsed {
                break;
            }
            let (at, decay) = last[event.lane];
            let env = &mut self.env[event.lane];
            *env = *env * (-(event.at - at) / decay).exp() + event.level;
            last[event.lane] = (event.at, event.decay);
            self.poles[event.lane] = pole(event.decay, self.rate);
            self.event += 1;
        }
        for (env, (at, decay)) in self.env.iter_mut().zip(last) {
            *env *= (-(self.elapsed - at) / decay).exp();
        }
        if self.elapsed > 0. {
            self.smooth = F4::load(&self.env);
        }
        self.schedule();
        (self, tail)
    }

    fn schedule(&mut self) {
        self.due = match self.events.get(self.event) {
            Some(event) if event.decay > 0. => (event.at * self.rate) as u32,
            _ => u32::MAX,
        };
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        if self.left == 0 {
            left.fill(0.);
            right.fill(0.);
            return;
        }
        self.left = self.left.saturating_sub(CHUNK as u32);
        if self.flex.settled() {
            self.modes.render(left, right);
        } else {
            let bend = [0.; CHUNK].map(|_| self.flex.next());
            self.modes.render_bent(&bend, left, right);
        }
        for head in &mut self.heads[..self.head] {
            if head.level > INAUDIBLE {
                strike_head(head, self.rate, left, right);
            }
        }
        let sounding = self
            .env
            .iter()
            .fold(self.smooth.sums(self.smooth).first(), |a, b| a + b);
        if self.due < u32::MAX || sounding > HUSH {
            if self.width.iter().any(|w| *w > 0.) {
                self.noises::<true>(left, right);
            } else {
                self.noises::<false>(left, right);
            }
        }
        if self.drive > 0. {
            for x in left.iter_mut().chain(right.iter_mut()) {
                *x = saturate(*x * self.drive);
            }
        }
        if self.hold > 0. {
            for (l, r) in left.iter_mut().zip(right.iter_mut()) {
                self.beat += self.hold;
                if self.beat >= 1. {
                    self.beat -= self.beat.floor();
                    self.held = (*l, *r);
                }
                let coarse = |x: f32| (x / self.crush).round() * self.crush;
                (*l, *r) = (coarse(self.held.0), coarse(self.held.1));
            }
        }
        if let Some(lid) = &mut self.lid {
            lid.render(left, right);
        }
        if self.pan != 0. {
            for (l, r) in left.iter_mut().zip(right) {
                (*l, *r) = (*l * (1. - self.pan), *r * (1. + self.pan));
            }
        }
    }

    fn noises<const WIDE: bool>(&mut self, left: &mut Chunk, right: &mut Chunk) {
        let all = F4::load;
        let (rise, metal, width) = (all(&self.rise), all(&self.metal), all(&self.width));
        let (lows, bands, highs) = (all(&self.lows), all(&self.bands), all(&self.highs));
        let contact = all(&self.contact);
        let noise = all(&self.noise);
        let circuit = self.metal.iter().any(|m| *m > 0.);
        let grainy = self.interval.iter().any(|i| *i > 0.);
        let (mut env, mut poles) = (all(&self.env), all(&self.poles));
        for (l, r) in left.iter_mut().zip(right) {
            while self.clock >= self.due {
                let event = self.events[self.event];
                env.store(&mut self.env);
                self.env[event.lane] += event.level;
                self.poles[event.lane] = pole(event.decay, self.rate);
                (env, poles) = (all(&self.env), all(&self.poles));
                self.event += 1;
                self.schedule();
            }
            self.clock += 1;
            self.smooth = self.smooth + rise * (env - self.smooth);
            env = env * poles;
            let mut push = self.smooth;
            if grainy {
                self.touch_down();
                let touching = all(&self.touching);
                push = push * touching;
                (touching * contact).store(&mut self.touching);
            }
            let (mut mid, mut side) = (self.hail(0) * noise, F4::splat(0.));
            if WIDE {
                side = self.hail(1) * noise;
            }
            if circuit {
                let (sum, difference) = self.cluster();
                mid = mid + F4::splat(sum) * metal;
                side = side + F4::splat(difference) * metal;
            }
            let color = |(low, band, high): (F4, F4, F4)| low * lows + band * bands + high * highs;
            let mid = color(self.banks[0].tick(mid * push));
            if WIDE {
                let side = color(self.banks[1].tick(side * push)) * width;
                let sums = mid.sums(side);
                *l += sums.first() - sums.second();
                *r += sums.first() + sums.second();
            } else {
                let sum = mid.sums(mid).first();
                *l += sum;
                *r += sum;
            }
        }
        env.store(&mut self.env);
    }

    #[inline(always)]
    fn hail(&mut self, side: usize) -> F4 {
        // Two independent halves of each number: 96 dB are plenty for noise.
        let mut pair = || {
            self.random.next();
            let (a, b) = (self.random.0 as i16, (self.random.0 >> 16) as i16);
            (a as f32 / 32768., b as f32 / 32768.)
        };
        let ((a, b), (c, d)) = (pair(), pair());
        let white = F4::new([a, b, c, d]);
        self.airs[side] = self.airs[side] + self.air * (white - self.airs[side]);
        self.airs[side]
    }

    #[inline(always)]
    fn touch_down(&mut self) {
        for i in 0..LANES {
            if self.interval[i] > 0. {
                self.timer[i] -= 1.;
                if self.timer[i] <= 0. {
                    self.timer[i] += self.interval[i] * (1. + self.scatter[i] * self.random.next());
                    let force = 1. + 0.6 * self.scatter[i] * self.random.next();
                    self.touching[i] = (self.touching[i] + force).min(1.8);
                }
            }
        }
    }

    // Every square crosses zero at its own time. The two sides hear the same
    // oscillators with opposite signs for half of them.
    #[inline(always)]
    fn cluster(&mut self) -> (f32, f32) {
        let bend = F4::splat(1. + self.pitch.next());
        let mut out = [F4::splat(0.); 2];
        for (i, out) in out.iter_mut().enumerate() {
            let speed = self.speeds[i] * bend;
            let phase = self.phases[i].step(speed);
            let speed = speed.max(F4::splat(1e-6));
            let mut wave = F4::splat(0.) - saws(phase, speed);
            if !self.sawtooth {
                let half = phase + F4::splat(0.5);
                wave = wave + saws(half - half.floor(), speed);
            }
            *out = wave * self.volumes[i];
        }
        let signs = F4::new([1., -1., 1., -1.]);
        if self.ring {
            let sums = out[0].sums(out[1]);
            let sides = (out[0] * signs).sums(out[1] * signs);
            (sums.first() * sums.second(), sides.first() * sides.second())
        } else {
            let sums = (out[0] + out[1]).sums((out[0] + out[1]) * signs);
            (sums.first(), sums.second())
        }
    }
}

fn strike_head(head: &mut Head, rate: f32, left: &mut Chunk, right: &mut Chunk) {
    let delta = head.hz / rate;
    let crest = 1. / saturate(head.grit.max(1e-3));
    for (l, r) in left.iter_mut().zip(right) {
        let mut x = sine(step(&mut head.phase, delta * (1. + head.bend.next())));
        if head.grit > 0. {
            x = saturate(x * head.grit) * crest;
        }
        x *= head.level;
        head.level *= head.pole;
        *l += x;
        *r += x;
    }
}

#[cfg(test)]
mod tests {
    use crate::*;

    // Mono output of a few strokes, one every `step` seconds.
    fn play(sound: Sound, keys: &[u32], step: f32, seconds: f32, v: f32, rate: f32) -> Vec<f32> {
        init(rate);
        let id = SOUNDS.iter().position(|s| *s == sound).unwrap() as u32;
        let mut out = vec![];
        let blocks = (seconds * rate / 128.) as usize;
        let mut next = 0;
        for block in 0..blocks {
            if next < keys.len() && (block * 128) as f32 >= next as f32 * step * rate {
                note(id, keys[next], v, 0.15, 0., 0., 714, 0.5, 0.5, 0.5, 0.5);
                next += 1;
            }
            ENGINE.with(|state| {
                let mut e = state.borrow_mut();
                e.render(128);
                out.extend((0..128).map(|i| 0.5 * (e.output[i] + e.output[i + 128])));
            });
        }
        out
    }
    fn energy(x: &[f32]) -> f32 {
        x.iter().map(|x| x * x).sum()
    }

    fn mine() -> impl Iterator<Item = Sound> {
        SOUNDS
            .into_iter()
            .filter(|s| s.is_kit() || s.within(Sound::Congas, Sound::Taiko))
    }

    #[test]
    fn every_key_is_a_finite_stroke_below_full_scale() {
        for rate in [44100., 96000.] {
            for sound in mine() {
                for key in 0..128 {
                    let out = play(sound, &[key], 1., 0.3, 1., rate);
                    let peak = out.iter().fold(0_f32, |top, x| top.max(x.abs()));
                    assert!(out.iter().all(|x| x.is_finite()), "{sound:?} {key}");
                    assert!((0.02..=1.).contains(&peak), "{sound:?} {key} {peak}");
                }
            }
        }
    }

    #[test]
    fn strokes_have_the_pitch_of_the_real_object() {
        for (sound, key, hz) in [
            (Sound::Tr808, 36, 49.),
            (Sound::Tr808, 56, 800.),
            (Sound::Rock, 41, 67.),
            (Sound::Orchestral, 36, 41.),
            (Sound::Acoustic, 45, 136.),
            (Sound::Congas, 63, 212.),
            (Sound::Bongos, 60, 404.),
            (Sound::Cowbell, 56, 548.),
            (Sound::Claves, 75, 2460.),
            (Sound::Woodblock, 77, 742.),
            (Sound::Agogo, 67, 967.),
            (Sound::Surdo, 87, 62.),
            (Sound::Djembe, 94, 338.),
            (Sound::Tabla, 101, 587.),
        ] {
            let rate = 48000.;
            let out = play(sound, &[key], 1., 0.6, 0.8, rate);
            // After the fall of the skin, search two octaves around the pitch.
            let ring = &out[(0.05 * rate) as usize..];
            let level = |hz: f32| {
                let (mut re, mut im) = (0., 0.);
                for (i, x) in ring.iter().enumerate() {
                    let (s, c) = (std::f32::consts::TAU * hz * i as f32 / rate).sin_cos();
                    re += x * c;
                    im += x * s;
                }
                re * re + im * im
            };
            let found = (-120..=120)
                .map(|i| hz * (i as f32 / 120.).exp2())
                .max_by(|a, b| level(*a).total_cmp(&level(*b)))
                .unwrap();
            assert!(
                (found / hz - 1.).abs() < 0.04,
                "{sound:?} {key}: {found} Hz"
            );
        }
    }

    #[test]
    fn a_muted_stroke_stops_the_open_one() {
        for (sound, open, muted) in [
            (Sound::Triangle, 81, 80),
            (Sound::Surdo, 87, 86),
            (Sound::Tr808, 46, 42),
            (Sound::Rock, 46, 44),
        ] {
            let after = |keys: &[u32]| energy(&play(sound, keys, 0.1, 0.9, 0.8, 48000.)[14400..]);
            assert!(after(&[open, muted]) < 0.1 * after(&[open]), "{sound:?}");
        }
    }

    #[test]
    fn a_resumed_stroke_continues_its_decay() {
        for sound in mine() {
            let key = if sound.is_kit() {
                49
            } else {
                hands::strokes(sound)[0]
            };
            let whole = energy(&play(sound, &[key], 1., 0.3, 0.8, 48000.)[4800..9600]);
            init(48000.);
            let id = SOUNDS.iter().position(|s| *s == sound).unwrap() as u32;
            note(id, key, 0.8, 0.05, 0.1, 0., 714, 0.5, 0.5, 0.5, 0.5);
            let resumed = ENGINE.with(|state| {
                let mut e = state.borrow_mut();
                (0..37).fold(0., |sum, _| {
                    e.render(128);
                    sum + (0..128)
                        .map(|i| (0.5 * (e.output[i] + e.output[i + 128])).powi(2))
                        .sum::<f32>()
                })
            });
            // Noise is new, so compare energies, not samples.
            assert!(
                resumed < 4. * whole + 1e-3 && resumed > 0.1 * whole - 1e-3,
                "{sound:?} {resumed} {whole}"
            );
        }
    }
}
