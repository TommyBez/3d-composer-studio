//! Breath-driven additive flute. The bore reinforces more partials in
//! the low register. Air pressure, edge turbulence and finger transitions
//! alter pitch and spectrum independently during a sustained note.
use crate::math::{saturate, sine, step, Filter, Noise, Stereo};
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
    bore: Filter,
    edge: Filter,
    hiss: Filter,
    radiation: Filter,
    flow: Filter,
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
            bore: Filter::new(n.hz * 1.022, 7.3, n.rate),
            edge: Filter::new((n.hz * 2.88).clamp(1020., 3270.), 1.56, n.rate),
            hiss: Filter::new((n.hz * 6.8).clamp(2380., 5800.), 1.26, n.rate),
            flow: Filter::new(13.45, 0.74, n.rate),
            radiation: Filter::new((n.hz * 5.4).clamp(3600., 6200.), 0.69, n.rate),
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

    #[inline]
    pub fn tick(&mut self) -> Stereo {
        let (bend, pressure) = self.gesture.tick();
        let x = self.noise.next();
        let flow = self.flow.tick(x).0;
        let x = self.radiation.tick(x).0;
        let body = self.bore.tick(x).1;
        let edge = self.edge.tick(x).1;
        let air = self.hiss.tick(x).1;
        let open = self.start;
        let shut = self.released.max(0.);
        let over = (1. - open).powi(2);
        let expression = sine(self.age * 0.5);
        let h = self.motion;
        let v = sine(step(
            &mut self.vibrato,
            self.vibrato_speed * (1. + 1.68 * flow + 0.037 * expression),
        ));
        let vibrato = if self.gesture.present() { 0.12 } else { 1. }
            * h
            * v
            * open
            * (0.62 + 0.38 * expression);
        let breath =
            (0.89 + 0.144 * expression + 0.106 * vibrato + flow * (0.7 + h)) * (1. - 0.16 * shut);
        let drift =
            1. + self.drift * over + vibrato * 0.012 + flow * 0.079 + edge * 0.006 - 0.0037 * shut;
        let p = step(
            &mut self.phase,
            (self.increment * bend * drift).clamp(0., 0.452),
        );
        // The jet can briefly overblow at a detached attack. A connected
        // change of fingering keeps the stream of air mostly intact.
        let opening = over * self.tongue;
        let drive = ((self.level - 0.59) * 1.57
            + 0.78
            + 0.62 * opening
            + 0.41 * (breath - 1.)
            + 0.146 * vibrato)
            .clamp(0.08, 1.52);
        let s = &self.strength;
        let overtones = (s[0] * sine(2. * p + 0.13 + 0.02 * vibrato) + s[1] * sine(3. * p + 0.26))
            * drive
            + (s[2] * sine(4. * p + 0.51)
                + s[3] * sine(5. * p + 0.79)
                + s[4] * sine(6. * p + 0.47))
                * drive
                * drive;
        let lip =
            sine(p + 0.014 * body) * (1. - 0.51 * opening - 0.14 * self.low * drive) + overtones;
        let wind = body * 0.093 + edge * (0.108 + 0.52 * opening) + air * (0.047 + 0.152 * opening);
        let swell = if self.tied { 1. } else { 0.65 + 0.35 * open };
        let tone = saturate(lip * 0.62) * 1.77 * swell;
        let level = breath * pressure;
        self.start = (self.start + self.start_step).min(1.);
        self.released = (self.released + self.release_step).min(1.);
        self.age = (self.age + self.age_step).min(1.);
        (
            level * (tone + wind + 0.016 * air),
            level * (tone + wind - 0.016 * air),
        )
    }
}
