//! Blown, bowed and sung instruments. A period of the source, brighter as the
//! pressure grows, is read by one or more players and excites the resonances
//! of a body or of a throat together with the noise of the breath or the bow.
//! Each instrument describes its own source, body, articulation and vibrato.
mod bowed;
mod brass;
mod flutes;
mod period;
mod reeds;
mod voices;

#[cfg(test)]
mod tests;

use crate::math::{sine, step, Bank, Chunk, Filter, Noise, CHUNK};
use crate::simd::F4;
use crate::{Driver, Gesture, Note, Sound};
use period::{Period, PARTIALS};

// Level of a note at full velocity, near that of the lead, of the string
// ensemble and of the basses already in the studio.
const SOLO: f32 = 0.073;
const ENSEMBLE: f32 = 0.047;
const BASS: f32 = 0.088;

// How the players share the resonances. A solo instrument has eight of them,
// a section four on each side, every pair of singers its own five formants.
#[derive(Clone, Copy, PartialEq)]
enum Cast {
    Solo,
    Section,
    Choir,
}

// Pitch relative to the note, cents of detuning, level, position, delay.
type Part = (f32, f32, f32, f32, f32);
// Frequency, Q, level at the peak, position.
type Formant = (f32, f32, f32, f32);

#[derive(Clone, Copy)]
struct Vibrato {
    speed: f32,
    cents: f32,
    // Variation of loudness and brightness together with the pitch.
    tremolo: f32,
    shimmer: f32,
    delay: f32,
    grow: f32,
}

#[derive(Clone, Copy)]
struct Air {
    // Level of the steady noise relative to the tone, height and length of
    // the burst that opens a detached note, puff of the release.
    level: f32,
    burst: f32,
    fade: f32,
    puff: f32,
    // How much each period opens and closes the flow.
    pulse: f32,
    bands: [(f32, f32, f32); 4],
}

#[derive(Clone, Copy)]
struct Voicing {
    level: f32,
    rise: f32,
    tail: f32,
    // Levels of a partial in the soft and in the loud source, given its
    // number, its frequency and the fundamental.
    source: fn(f32, f32, f32) -> [f32; 2],
    phase: f32,
    // Brightness of the lightest and of the strongest touch.
    bright: (f32, f32),
    // Seconds before the upper partials are complete.
    speak: f32,
    // Extra pressure of a detached attack, and its seconds.
    accent: (f32, f32),
    // Level of a held note after the attack, reached in some seconds.
    hold: (f32, f32),
    // Cents away from the pitch at the attack, and seconds to reach it.
    scoop: (f32, f32),
    // How far past the pitch the lips fall before they settle on it.
    rebound: f32,
    // Semitones of a grace note, for an instrument that cannot be tongued.
    grace: f32,
    // Seconds of a connected change of pitch.
    slide: f32,
    vibrato: Vibrato,
    // Irregularity of the pitch in cents and of the pressure.
    sway: (f32, f32),
    // Growth towards the middle of a long note.
    swell: f32,
    growl: f32,
    air: Air,
    cast: Cast,
    parts: &'static [Part],
    direct: f32,
    body: [Formant; 8],
}

const NONE: Formant = (1000., 1., 0., 0.);
const ONE: &[Part] = &[(1., 0., 1., 0., 0.)];

// A plain wind instrument. The others change what identifies them.
const WIND: Voicing = Voicing {
    level: SOLO,
    rise: 0.014,
    tail: 0.2,
    source: |k, _, _| [1. / (k * k), 1. / k],
    phase: 0.02,
    bright: (0.1, 0.95),
    speak: 0.04,
    accent: (0.25, 0.06),
    hold: (0.92, 0.3),
    scoop: (-15., 0.02),
    rebound: 0.,
    grace: 0.,
    slide: 0.02,
    vibrato: Vibrato {
        speed: 5.1,
        cents: 9.,
        tremolo: 0.05,
        shimmer: 0.08,
        delay: 0.25,
        grow: 0.4,
    },
    sway: (2.5, 0.05),
    swell: 0.12,
    growl: 0.,
    air: Air {
        level: 0.01,
        burst: 4.,
        fade: 0.025,
        puff: 0.5,
        pulse: 0.4,
        bands: [
            (700., 0.8, 0.5),
            (1900., 0.9, 0.7),
            (4200., 0.9, 0.6),
            (7600., 0.9, 0.3),
        ],
    },
    cast: Cast::Solo,
    parts: ONE,
    direct: 1.,
    body: [NONE; 8],
};

// Slope of a source above a corner: order 1 loses 6 dB for each octave.
fn knee(f: f32, corner: f32, order: f32) -> f32 {
    1. / (1. + (f / corner).powf(order))
}

// A broad resonance, as wide as the given octaves.
fn hump(f: f32, center: f32, octaves: f32, height: f32) -> f32 {
    1. + height * (-((f / center).log2() / octaves).powi(2)).exp()
}

// The many small resonances of a body colour each note in a different way.
fn grain(f: f32, key: f32, depth: f32) -> f32 {
    let x = f.log2();
    1. + depth * (0.6 * sine(4.3 * x + key) + 0.4 * sine(9.7 * x - 2.3 * key))
}

fn mix(a: f32, b: f32, x: f32) -> f32 {
    a + (b - a) * x
}

// From zero to one with a soft start and a soft end.
fn ease(x: f32) -> f32 {
    let x = x.clamp(0., 1.);
    x * x * (3. - 2. * x)
}

#[derive(Clone, Copy, Default)]
struct Player {
    phase: f32,
    dx: f32,
    gain: f32,
    ratio: f32,
    weight: f32,
    late: f32,
    vibrato: f32,
    speed: f32,
    drift: f32,
    pan: f32,
}

// Brightness, loudness and air at the end of a chunk.
#[derive(Clone, Copy, Default)]
struct Aim {
    blend: f32,
    level: f32,
    air: f32,
}

pub(crate) struct Sustained {
    gesture: Gesture,
    noise: Noise,
    voicing: Voicing,
    wave: Period,
    players: [Player; 8],
    body: [Bank; 5],
    left: [F4; 5],
    right: [F4; 5],
    banks: usize,
    direct: (F4, F4),
    breath: Bank,
    bands: F4,
    spray: F4,
    aim: Aim,
    increment: f32,
    span: f32,
    time: f32,
    length: f32,
    tail: f32,
    force: f32,
    motion: f32,
    glide: f32,
    fresh: f32,
    flow: f32,
    mood: f32,
    growl: f32,
}

impl Sustained {
    pub fn play(n: &Note) -> (Driver, f32, f32, f32) {
        use Sound::*;
        let mut v = match n.sound {
            Violin | Viola | Cello | Contrabass | Fiddle | Erhu => bowed::voicing(n),
            Trumpet | Mutedtrumpet | Flugelhorn | Trombone | Horn | Tuba | Brass => {
                brass::voicing(n)
            }
            Piccolo | Recorder | Panflute | Shakuhachi | Whistle | Ocarina => flutes::voicing(n),
            Aahs | Oohs | Diva => voices::voicing(n),
            _ => reeds::voicing(n),
        };
        // The first values of the generator follow the seed too closely.
        let mut noise = Noise(n.seed);
        for _ in 0..4 {
            noise.next();
        }
        let tied = n.glide != 0.;
        let sung = n.gesture.present();
        let width = 0.35 + 1.3 * n.motion;

        let mut players = [Player::default(); 8];
        let mut top: f32 = 1.;
        for (i, (p, part)) in players.iter_mut().zip(v.parts).enumerate() {
            let &(ratio, cents, weight, pan, late) = part;
            let pan = (pan * width).clamp(-1., 1.);
            top = top.max(ratio);
            *p = Player {
                ratio: ratio * crate::math::cents(cents * width),
                weight,
                late: if tied { 0. } else { late },
                vibrato: if i == 0 { 0. } else { noise.next().abs() },
                speed: 1. + 0.07 * noise.next(),
                pan,
                ..Default::default()
            };
            let start = if i == 0 { 0. } else { noise.next().abs() };
            p.phase = (n.elapsed * n.hz * p.ratio + start).fract();
        }

        let idle = Filter::new(1000., 1., n.rate);
        let mut model = Sustained {
            gesture: n.gesture,
            wave: Period::new(&[], 0.),
            players,
            body: std::array::from_fn(|_| Bank::new([idle; 4])),
            left: [F4::splat(0.); 5],
            right: [F4::splat(0.); 5],
            banks: 0,
            direct: (F4::splat(0.), F4::splat(0.)),
            breath: Bank::new(v.air.bands.map(|(hz, q, _)| Filter::new(hz, q, n.rate))),
            bands: F4::splat(0.),
            spray: F4::splat(1.),
            aim: Aim::default(),
            increment: n.hz / n.rate,
            span: CHUNK as f32 / n.rate,
            time: n.elapsed,
            length: n.elapsed + n.gate,
            tail: v.tail * n.length,
            force: (n.touch * 0.45 + n.v * 0.55).clamp(0.01, 1.),
            motion: n.motion,
            glide: if sung { 0. } else { n.glide * 100. },
            fresh: if tied { 0.25 } else { 1. },
            flow: 0.,
            mood: 0.,
            growl: noise.next().abs(),
            noise,
            voicing: v,
        };
        if sung {
            v.scoop.0 = 0.;
            v.grace = 0.;
            v.vibrato.cents *= 0.15;
        }
        if tied {
            v.rise = v.rise.min(0.012);
            v.speak *= 0.4;
            v.scoop.0 = 0.;
            v.grace = 0.;
        }
        // The hand does not repeat the same gesture twice.
        v.scoop.0 *= 1. + 0.35 * model.noise.next();
        model.voicing = v;
        model.shape(n, top * 1.16);
        model.aim = model.steer();
        (Driver::Sustained(model), v.rise, v.tail, v.level * n.v)
    }

    // Place the resonances, then draw the two sources so that both reach the
    // same loudness through them. A formant changes the colour of a note and
    // never how loud it is in the mix.
    fn shape(&mut self, n: &Note, top: f32) {
        let v = &self.voicing;
        let peak = |&(hz, q, gain, _): &Formant| (Filter::new(hz, q, n.rate), gain / q);
        let mut left = [[0.; 4]; 5];
        let mut right = left;
        let mut place = [[NONE; 4]; 5];
        let mut direct = ([0.; 4], [0.; 4]);
        match v.cast {
            Cast::Solo => {
                for (i, f) in v.body.iter().enumerate().filter(|(_, f)| f.2 != 0.) {
                    let (bank, lane) = (i / 4, i % 4);
                    place[bank][lane] = *f;
                    left[bank][lane] = 1. - f.3;
                    right[bank][lane] = 1. + f.3;
                    self.banks = bank + 1;
                }
                direct = ([v.direct, 0., 0., 0.], [v.direct, 0., 0., 0.]);
            }
            Cast::Section => {
                for (i, f) in v.body.iter().enumerate().filter(|(_, f)| f.2 != 0.) {
                    let (bank, lane) = (i / 2, 2 * (i % 2));
                    place[bank][lane] = *f;
                    place[bank][lane + 1] = *f;
                    left[bank][lane] = 1.;
                    right[bank][lane + 1] = 1.;
                    self.banks = bank + 1;
                }
                direct = ([v.direct, 0., 0., 0.], [0., v.direct, 0., 0.]);
            }
            Cast::Choir => {
                self.banks = 5;
                for lane in 0..4 {
                    // Each throat is longer or shorter than the others.
                    let throat = 1. + 0.045 * [-1., 0.7, 0.25, -0.4][lane];
                    let pan = v.parts[lane].3 * (0.35 + 1.3 * n.motion);
                    for bank in 0..5 {
                        let mut f = v.body[bank];
                        f.0 *= throat;
                        place[bank][lane] = f;
                        left[bank][lane] = 1. - pan;
                        right[bank][lane] = 1. + pan;
                    }
                    direct.0[lane] = v.direct * (1. - pan);
                    direct.1[lane] = v.direct * (1. + pan);
                }
            }
        }
        for bank in 0..self.banks {
            let lanes = place[bank].each_ref().map(peak);
            self.body[bank] = Bank::new(lanes.map(|x| x.0));
            for i in 0..4 {
                left[bank][i] *= lanes[i].1;
                right[bank][i] *= lanes[i].1;
            }
            (self.left[bank], self.right[bank]) = (F4::load(&left[bank]), F4::load(&right[bank]));
        }
        self.direct = (F4::load(&direct.0), F4::load(&direct.1));

        let pan = self.players[0].pan;
        let lane = match v.cast {
            Cast::Solo => [1.; 4],
            Cast::Section => [1. - pan, 1. + pan, 1. - pan, 1. + pan],
            Cast::Choir => [1., 0., 0., 0.],
        };
        let through = |f: f32| {
            let mut sum = [0.; 4];
            for i in (0..4).filter(|i| lane[*i] != 0.) {
                sum[0] += lane[i] * direct.0[i];
                sum[1] += lane[i] * direct.1[i];
                for bank in 0..self.banks {
                    // The band output of the filter, whose peak is its Q.
                    let (hz, q, ..) = place[bank][i];
                    let x = f / hz;
                    let y = 1. - x * x;
                    let size = lane[i] * x / (y * y + (x / q).powi(2));
                    for (ear, gain) in [left[bank][i], right[bank][i]].into_iter().enumerate() {
                        sum[ear] += gain * size * x / q;
                        sum[ear + 2] += gain * size * y;
                    }
                }
            }
            // The weighting of the loudness meters: no rumble, a brighter ear.
            let deep = f.max(30.).powi(2);
            let (low, high) = (deep / (deep + 1600.), (f / 1650.).powi(2));
            0.25 * sum.iter().map(|x| x * x).sum::<f32>() * low * low * (1. + 2.51 * high)
                / (1. + high)
        };
        let limit = (n.rate * 0.45 / top).min(15000.);
        let count = ((limit / n.hz) as usize).clamp(1, PARTIALS);
        let mut partials = [[0.; 2]; PARTIALS];
        let (mut loudness, mut power) = ([1e-12; 2], 1e-12);
        for (i, partial) in partials[..count].iter_mut().enumerate() {
            let k = (i + 1) as f32;
            *partial = (v.source)(k, k * n.hz, n.hz);
            // The high partials of a low note are closer than the resonances.
            let step = if i < 32 { 1 } else { 4 };
            if i % step == 0 {
                let gain = step as f32 * through(k * n.hz);
                loudness[0] += partial[0] * partial[0] * gain;
                loudness[1] += partial[1] * partial[1] * gain;
                power += partial[1] * partial[1] * 0.5 * step as f32;
            }
        }
        let players = self.players.iter().map(|p| p.weight * p.weight);
        let crowd = players.sum::<f32>() / self.players[0].weight.powi(2);
        // Far below its range an instrument fades, as a real one would.
        let scale = loudness.map(|x| 1. / (x.max(0.03 * power) * crowd).sqrt());
        for partial in &mut partials[..count] {
            partial[0] *= scale[0];
            partial[1] *= scale[1];
        }
        self.wave = Period::new(&partials[..count], v.phase);
        // Noise of the same power in any band and at any sample rate.
        let tone = (power * crowd).sqrt() * scale[1];
        let bands = v.air.bands.map(|(hz, q, gain)| {
            let width = 1.05 * hz.min(n.rate * 0.4) / (q * n.rate);
            tone * gain / (q * width.sqrt())
        });
        self.bands = F4::load(&bands);
        if v.cast != Cast::Solo {
            self.spray = F4::new([1., 0.55, 0.8, 1.]);
        }
    }

    // Everything slower than a chunk: breath, hand and voice of the player.
    fn steer(&mut self) -> Aim {
        let v = &self.voicing;
        let t = self.time;
        let motion = 2. * self.motion;
        let (mut pitch, mut pressure) = (1., 1.);
        for _ in 0..CHUNK {
            (pitch, pressure) = self.gesture.tick();
        }
        // Two slow noises of unit size, near 7 and 1 Hz.
        for (slow, hz) in [(&mut self.flow, 7.), (&mut self.mood, 1.1)] {
            let speed = std::f32::consts::TAU * hz * self.span;
            *slow += speed * (self.noise.next() * (6. / speed).sqrt() - *slow);
        }
        let open = ease(t / v.speak);
        let fresh = self.fresh;
        let accent = v.accent.0 * fresh * (-t / v.accent.1).exp();
        let shut = ease((t - self.length) / (0.45 * self.tail));
        let settled = ease((t - v.vibrato.delay) / v.vibrato.grow);
        let long = (self.length - 0.25).clamp(0., 1.);
        let arc = long * sine(0.5 * (t / self.length).min(1.));

        let x = t / v.scoop.1;
        let mut cents = v.scoop.0 * (1. - v.rebound * x) * (-x).exp()
            + self.glide * (1. - ease(t / v.slide))
            + v.sway.0 * (0.55 * self.flow + 0.45 * self.mood) * (0.5 + 0.5 * motion)
            - 9. * shut;
        if v.grace != 0. && t < 0.03 {
            cents += 100. * v.grace;
        }
        let base = self.increment * pitch * (cents / 1200.).exp2();
        let depth = settled * motion;
        let crowd = v.cast != Cast::Solo;
        for p in &mut self.players {
            if p.weight == 0. {
                break;
            }
            step(
                &mut p.vibrato,
                v.vibrato.speed * p.speed * (1. + 0.09 * self.mood) * self.span,
            );
            let mut away = depth * v.vibrato.cents * sine(p.vibrato);
            if crowd {
                // Nobody follows the others exactly.
                let speed = 9. * self.span;
                p.drift += speed * (3.6 * self.noise.next() * (6. / speed).sqrt() - p.drift);
                away += p.drift * (0.4 + 0.6 * motion);
            }
            p.dx = (base * p.ratio * (1. + away * 0.00057779)).min(0.45);
            p.gain = p.weight * ease((t - p.late) / 0.02 + if p.late == 0. { 1. } else { 0. });
        }
        // The first player leads the common changes of pressure.
        let wave = depth * sine(self.players[0].vibrato);
        let steady = v.hold.0 + (1. - v.hold.0) * (-t / v.hold.1).exp();
        let swell = v.swell * arc * (0.4 + 0.6 * motion);
        let uneven = v.sway.1 * (0.5 * self.flow + 0.5 * self.mood) * (0.4 + 0.6 * motion);
        let mut level = (steady + 0.45 * accent)
            * (1. + swell + uneven)
            * (1. + v.vibrato.tremolo * wave)
            * pressure;
        if v.growl > 0. {
            // The throat sings against the reed while the pressure is high.
            step(&mut self.growl, (83. + 9. * self.flow) * self.span);
            let rough = v.growl * (self.force - 0.35).max(0.) * (0.25 + accent + swell);
            level *= 1. - rough.min(0.6) * (0.5 + 0.5 * sine(self.growl));
        }
        let blend = mix(v.bright.0, v.bright.1, self.force)
            * (0.15 + 0.85 * open)
            * (1. + accent + 1.3 * swell + 1.3 * uneven + v.vibrato.shimmer * wave)
            * (1. - 0.8 * shut)
            * pressure;
        let air = v.air.level
            * (1. + v.air.burst * fresh * (0.4 + 1.2 * self.force) * (-t / v.air.fade).exp())
            * (0.7 + 0.3 * motion + 0.3 * self.flow).max(0.1)
            + v.air.level * v.air.puff * 4. * shut * (1. - shut);
        self.time += self.span;
        Aim {
            blend: blend.clamp(0., 1.25),
            level,
            air,
        }
    }

    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        let before = self.players;
        let from = self.aim;
        self.aim = self.steer();
        let to = self.aim;
        let ramp = |a: f32, b: f32| {
            let step = (b - a) / CHUNK as f32;
            std::array::from_fn::<f32, CHUNK, _>(|i| a + step * (i + 1) as f32)
        };
        let blend = ramp(from.blend, to.blend);
        let level = ramp(from.level, to.level);
        let air = ramp(from.air, to.air);
        let mut flow = [0.; CHUNK];
        let mut bus = [F4::splat(0.); CHUNK];
        if self.voicing.cast == Cast::Solo {
            for (old, p) in before.iter().zip(&mut self.players).rev() {
                if p.weight == 0. {
                    continue;
                }
                let (dx, gain) = (ramp(old.dx, p.dx), ramp(old.gain, p.gain));
                for i in 0..CHUNK {
                    flow[i] = step(&mut p.phase, dx[i]);
                }
                for i in 0..CHUNK {
                    let x = self.wave.read(flow[i], blend[i]) * gain[i];
                    bus[i] = bus[i] + F4::splat(x);
                }
            }
        } else {
            self.crowd(&before, &blend, &mut flow, &mut bus);
        }
        // The reed, the lips or the bow let the noise through once a period.
        let pulse = self.voicing.air.pulse;
        for i in 0..CHUNK {
            let bands = self.breath.tick(F4::splat(self.noise.next())).1 * self.bands;
            let gate = 1. + pulse * (4. * (flow[i] - 0.5).abs() - 1.);
            let noise = bands.sums(bands).first() * air[i] * gate;
            bus[i] = (bus[i] + self.spray * F4::splat(noise)) * F4::splat(level[i]);
        }
        match self.banks {
            0 => self.radiate::<0>(&bus, left, right),
            1 => self.radiate::<1>(&bus, left, right),
            2 => self.radiate::<2>(&bus, left, right),
            _ => self.radiate::<5>(&bus, left, right),
        }
    }

    // Players side by side. Singers keep a throat each, a section goes to the
    // two sides of its resonances.
    fn crowd(
        &mut self,
        before: &[Player; 8],
        blend: &Chunk,
        flow: &mut Chunk,
        bus: &mut [F4; CHUNK],
    ) {
        let choir = self.voicing.cast == Cast::Choir;
        let slice = F4::splat(1. / CHUNK as f32);
        for (group, (old, new)) in before.chunks(4).zip(self.players.chunks_mut(4)).enumerate() {
            if new[0].weight == 0. {
                break;
            }
            let four = |x: &[Player], get: fn(&Player) -> f32| {
                F4::new([get(&x[0]), get(&x[1]), get(&x[2]), get(&x[3])])
            };
            let (mut dx, mut gain) = (four(old, |p| p.dx), four(old, |p| p.gain));
            let bend = (four(new, |p| p.dx) - dx) * slice;
            let fade = (four(new, |p| p.gain) - gain) * slice;
            let left = four(new, |p| 1. - p.pan);
            let right = four(new, |p| 1. + p.pan);
            let mut running = four(new, |p| p.phase);
            for i in 0..CHUNK {
                dx = dx + bend;
                gain = gain + fade;
                let phase = running.step(dx);
                let x = self.wave.chorus(phase, F4::splat(blend[i])) * gain;
                bus[i] = bus[i] + if choir { x } else { (x * left).sums(x * right) };
                if group == 0 {
                    flow[i] = phase.first();
                }
            }
            let mut phases = [0.; 4];
            running.store(&mut phases);
            for (p, phase) in new.iter_mut().zip(phases) {
                p.phase = phase;
            }
        }
    }

    fn radiate<const BANKS: usize>(
        &mut self,
        bus: &[F4; CHUNK],
        left: &mut Chunk,
        right: &mut Chunk,
    ) {
        for i in 0..CHUNK {
            let x = bus[i];
            let (mut l, mut r) = (x * self.direct.0, x * self.direct.1);
            for bank in 0..BANKS {
                let band = self.body[bank].tick(x).1;
                l = l + band * self.left[bank];
                r = r + band * self.right[bank];
            }
            let out = l.sums(r);
            left[i] = out.first();
            right[i] = out.second();
        }
    }
}
