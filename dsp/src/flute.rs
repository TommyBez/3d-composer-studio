//! Breath-driven additive flute. The bore reinforces more partials in
//! the low register. Air pressure, edge turbulence and finger transitions
//! alter pitch and spectrum independently during a sustained note.
use crate::math::{saturate, sine, step, sweep, Bank, Chunk, Filter, Noise, CHUNK};
use crate::simd::F4;
use crate::{Driver, Gesture, Note};

pub(crate) struct Flute {
    gesture: Gesture,
    noise: Noise,
    phase: f32,
    increment: f32,
    vibrato: f32,
    vibrato_speed: f32,
    motion: f32,
    low: f32,
    level: f32,
    strength: [f32; 5],
    // Slow flow and radiated noise, then the resonances they excite.
    air: Bank,
    body: Bank,
    start: f32,
    start_step: f32,
    released: f32,
    release_step: f32,
    age: f32,
    age_step: f32,
    tongue: f32,
    drift: f32,
    tied: bool,
}

impl Flute {
    pub fn play(n: &Note) -> (Driver, f32, f32, f32) {
        let tied = n.glide != 0.;
        let mut rand = Noise(n.seed);
        let speed = (5.18 + 0.38 * rand.next()) / n.rate;
        let level = (n.touch * 0.52 + n.v * 0.48).clamp(0.01, 1.);
        let low = ((619. - n.hz) / 375.).clamp(0., 1.);
        let head = ((n.hz - 530.) / 435.).clamp(0., 1.);
        let inc = (n.hz / n.rate).min(0.432);
        let mut strength = [
            0.122 + 0.67 * low.powi(2),
            0.15 + 0.15 * low,
            0.121 + 0.083 * low,
            0.045 + 0.19 * low,
            0.022 + 0.117 * low,
        ];
        for (i, s) in strength.iter_mut().enumerate() {
            let k = (i + 2) as f32;
            let roll = ((0.47 - inc * k) * 18.).clamp(0., 1.);
            *s *= (1. - 0.65 * head) * roll * (1. + 0.103 * rand.next())
                / (1. + (k * n.hz / 3010.).powi(4));
        }
        let port = if tied {
            0.17 * n.glide
        } else {
            -0.24 - 0.18 * rand.next()
        };
        let onset = if tied {
            0.036
        } else {
            0.090 + 0.015 * rand.next()
        };
        let duration = n.gate + n.elapsed;
        let soften = (duration * 0.24).clamp(0.019, 0.17);
        let model = Flute {
            gesture: n.gesture,
            noise: rand,
            phase: (n.elapsed * n.hz).fract(),
            increment: inc,
            vibrato: 0.5 + rand.next() * 0.5,
            vibrato_speed: speed,
            motion: n.motion,
            low,
            level,
            strength,
            air: {
                let radiation = Filter::new((n.hz * 5.4).clamp(3600., 6200.), 0.69, n.rate);
                let flow = Filter::new(13.45, 0.74, n.rate);
                Bank::new([flow, radiation, radiation, radiation])
            },
            body: {
                let bore = Filter::new(n.hz * 1.022, 7.3, n.rate);
                let edge = Filter::new((n.hz * 2.88).clamp(1020., 3270.), 1.56, n.rate);
                let hiss = Filter::new((n.hz * 6.8).clamp(2380., 5800.), 1.26, n.rate);
                Bank::new([bore, edge, hiss, hiss])
            },
            start: (n.elapsed / onset).min(1.),
            start_step: 1. / (onset * n.rate),
            released: 1. - n.gate / soften,
            release_step: 1. / (soften * n.rate),
            age: n.elapsed / duration,
            age_step: 1. / (duration * n.rate),
            tongue: if tied { 0.27 } else { 1. },
            tied,
            drift: if n.gesture.present() {
                0.
            } else {
                (port / 12.).exp2() - 1.
            },
        };
        (
            Driver::Flute(model),
            if tied { 0.011 } else { 0.024 },
            if tied { 0.141 } else { 0.189 },
            0.15 * n.v,
        )
    }

    // Only the noise, the filters and the two phases depend on the previous
    // sample. Everything between them is evaluated for a chunk at a time.
    pub fn render(&mut self, left: &mut Chunk, right: &mut Chunk) {
        const ZERO: Chunk = [0.; CHUNK];
        let (mut bend, mut pressure) = (ZERO, ZERO);
        let (mut open, mut shut, mut age) = (ZERO, ZERO, ZERO);
        let (mut flow, mut body, mut edge, mut air) = (ZERO, ZERO, ZERO, ZERO);
        for i in 0..CHUNK {
            (bend[i], pressure[i]) = self.gesture.tick();
            open[i] = self.start;
            shut[i] = self.released.max(0.);
            age[i] = self.age;
            self.start = (self.start + self.start_step).min(1.);
            self.released = (self.released + self.release_step).min(1.);
            self.age = (self.age + self.age_step).min(1.);
            let slow = self.air.tick(F4::splat(self.noise.next())).0;
            flow[i] = slow.first();
            let bands = self.body.tick(F4::splat(slow.second())).1;
            body[i] = bands.first();
            edge[i] = bands.second();
            air[i] = bands.third();
        }
        let h = self.motion;
        let depth = if self.gesture.present() { 0.12 } else { 1. } * h;
        let mut expression = ZERO;
        let mut vibrato = ZERO;
        for i in 0..CHUNK {
            expression[i] = sine(age[i] * 0.5);
            vibrato[i] = self.vibrato_speed * (1. + 1.68 * flow[i] + 0.037 * expression[i]);
        }
        sweep(&mut self.vibrato, &mut vibrato);
        let (mut breath, mut over, mut phase) = (ZERO, ZERO, ZERO);
        for i in 0..CHUNK {
            vibrato[i] = depth * sine(vibrato[i]) * open[i] * (0.62 + 0.38 * expression[i]);
            breath[i] = (0.89 + 0.144 * expression[i] + 0.106 * vibrato[i] + flow[i] * (0.7 + h))
                * (1. - 0.16 * shut[i]);
            over[i] = (1. - open[i]) * (1. - open[i]);
            let drift =
                1. + self.drift * over[i] + vibrato[i] * 0.012 + flow[i] * 0.079 + edge[i] * 0.006
                    - 0.0037 * shut[i];
            phase[i] = (self.increment * bend[i] * drift).clamp(0., 0.452);
        }
        for p in &mut phase {
            *p = step(&mut self.phase, *p);
        }
        let s = &self.strength;
        for i in 0..CHUNK {
            let p = phase[i];
            // The jet can briefly overblow at a detached attack. A connected
            // change of fingering keeps the stream of air mostly intact.
            let opening = over[i] * self.tongue;
            let drive = ((self.level - 0.59) * 1.57
                + 0.78
                + 0.62 * opening
                + 0.41 * (breath[i] - 1.)
                + 0.146 * vibrato[i])
                .clamp(0.08, 1.52);
            let overtones = (s[0] * sine(2. * p + 0.13 + 0.02 * vibrato[i])
                + s[1] * sine(3. * p + 0.26))
                * drive
                + (s[2] * sine(4. * p + 0.51)
                    + s[3] * sine(5. * p + 0.79)
                    + s[4] * sine(6. * p + 0.47))
                    * drive
                    * drive;
            let lip = sine(p + 0.014 * body[i]) * (1. - 0.51 * opening - 0.14 * self.low * drive)
                + overtones;
            let wind = body[i] * 0.093
                + edge[i] * (0.108 + 0.52 * opening)
                + air[i] * (0.047 + 0.152 * opening);
            let swell = if self.tied { 1. } else { 0.65 + 0.35 * open[i] };
            let tone = saturate(lip * 0.62) * 1.77 * swell;
            let level = breath[i] * pressure[i];
            left[i] = level * (tone + wind + 0.016 * air[i]);
            right[i] = level * (tone + wind - 0.016 * air[i]);
        }
    }
}
