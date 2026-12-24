use super::strip::param;
use super::*;
use crate::{Sound, Voice};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::f64::consts::{PI, TAU};

const RATE: f32 = 48000.;

// Counts what each thread takes from the memory and gives back to it.
struct Counter;
thread_local! {
    static CALLS: Cell<usize> = const { Cell::new(0) };
}
unsafe impl GlobalAlloc for Counter {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        CALLS.with(|calls| calls.set(calls.get() + 1));
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, memory: *mut u8, layout: Layout) {
        CALLS.with(|calls| calls.set(calls.get() + 1));
        System.dealloc(memory, layout)
    }
}
#[global_allocator]
static COUNTER: Counter = Counter;

type Event = [f64; EVENT];

fn note(frame: f64, sound: Sound, midi: u32, seconds: f64) -> Event {
    let seed = 7. * frame + midi as f64;
    let sound = sound as u32 as f64;
    let midi = midi as f64;
    [
        frame, sound, midi, 0.7, seconds, 0., 0., seed, 0.5, 0.5, 0.5, 0.5, 0., 0.,
    ]
}

fn key(sound: usize, midi: u32) -> Stroke {
    Stroke {
        sound: SOUNDS[sound],
        midi,
        velocity: 0.7,
        duration: part::LONGEST,
        offset: 0.,
        glide: 0.,
        seed: midi,
        attack: 0.5,
        release: 0.5,
        touch: 0.5,
        motion: 0.5,
    }
}

// A desk with its host.
struct Studio {
    desk: Desk,
    frame: f64,
    // Where we listen: at the output, or before the rooms and the finishing.
    ear: usize,
}
impl Studio {
    fn new() -> Self {
        Self {
            desk: Desk::new(RATE, 2),
            frame: 0.,
            ear: io::OUT,
        }
    }
    fn send(&mut self, slot: usize, frame: f64, period: f64, mode: Mode, events: &[Event]) {
        self.desk.events = events.len();
        self.desk.letter = events.concat();
        self.desk.part(slot, frame, period, 24000., mode);
    }
    fn set(&mut self, slot: usize, params: &[(usize, f32)]) -> &mut Self {
        for (at, value) in params {
            self.desk.params[GLOBAL + slot * STRIP + at] = *value;
        }
        self
    }
    fn mix(&mut self) -> &mut Self {
        self.desk.mix(0);
        self
    }
    // The voice input is a function of the frame.
    fn block(&mut self, count: usize, voice: impl Fn(f64) -> [f32; 2]) -> [Vec<f32>; 2] {
        for n in 0..count {
            let [left, right] = voice(self.frame + n as f64);
            self.desk.area[io::VOICE][n] = left;
            self.desk.area[io::VOICE + 1][n] = right;
        }
        self.desk.render(self.frame, count);
        self.desk.finish(self.frame, count);
        self.frame += count as f64;
        [0, 1].map(|side| self.desk.area[self.ear + side][..count].to_vec())
    }
    fn hear(&mut self, frames: usize, voice: impl Fn(f64) -> [f32; 2]) -> [Vec<f32>; 2] {
        let mut out = [vec![], vec![]];
        for start in (0..frames).step_by(QUANTUM) {
            let block = self.block(QUANTUM.min(frames - start), &voice);
            for (out, block) in out.iter_mut().zip(block) {
                out.extend(block);
            }
        }
        out
    }
    fn run(&mut self, frames: usize) -> [Vec<f32>; 2] {
        self.hear(frames, |_| [0.; 2])
    }
    // Of whoever has played on the first track for longest.
    fn voices(&self) -> &[Voice] {
        let player = &self.desk.tracks[0].players[0];
        &player.synth.as_ref().unwrap().voices
    }
    fn taped(&self) -> usize {
        let players = self.desk.tracks.iter().flat_map(|track| &track.players);
        players.filter(|player| player.taped).count()
    }
    // Synthesizers at work, out of all there are.
    fn busy(&self) -> [usize; 2] {
        let synths = &self.desk.crew.synths;
        [synths.count - synths.idle(), synths.count]
    }
}

fn peak(x: &[f32]) -> f32 {
    x.iter().fold(0., |peak, x| peak.max(x.abs()))
}
fn apart(a: &[f32], b: &[f32]) -> f32 {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).fold(0., |d, (a, b)| d.max((a - b).abs()))
}
fn db(x: f32) -> f32 {
    20. * x.log10()
}

// A voice through an open strip, whose input is what the test wants.
fn microphone(params: &[(usize, f32)]) -> Studio {
    let mut studio = Studio::new();
    studio.ear = io::MUSIC;
    studio.set(0, &[(param::GAIN, 1.), (param::SOURCE, 1.)]);
    studio.set(0, params).mix();
    studio.desk.tracks[0].admit(-9600., true);
    // Let the door open.
    studio.hear(9600, |_| [1e-9; 2]);
    studio
}

// The biquads of the Web Audio specification, run in double precision.
fn browser(kind: &str, hz: f64, q: f64, gain: f64, x: &[f64]) -> Vec<f64> {
    let w = TAU * hz / RATE as f64;
    let (sin, cos) = w.sin_cos();
    let a = 10_f64.powf(gain / 40.);
    let [b0, b1, b2, a0, a1, a2] = match kind {
        "lowpass" | "highpass" => {
            let alpha = sin / (2. * 10_f64.powf(q / 20.));
            let side = if kind == "lowpass" {
                1. - cos
            } else {
                -1. - cos
            };
            let edge = side.abs() / 2.;
            [edge, side, edge, 1. + alpha, -2. * cos, 1. - alpha]
        }
        "peaking" => {
            let alpha = sin / (2. * q);
            [
                1. + alpha * a,
                -2. * cos,
                1. - alpha * a,
                1. + alpha / a,
                -2. * cos,
                1. - alpha / a,
            ]
        }
        _ => {
            let s = if kind == "lowshelf" { 1. } else { -1. };
            let slope = 2. * a.sqrt() * sin / 2_f64.sqrt();
            let (up, down) = (a + 1., a - 1.);
            [
                a * (up - s * down * cos + slope),
                s * 2. * a * (down - s * up * cos),
                a * (up - s * down * cos - slope),
                up + s * down * cos + slope,
                s * -2. * (down + s * up * cos),
                up + s * down * cos - slope,
            ]
        }
    };
    let (mut x1, mut x2, mut y1, mut y2) = (0., 0., 0., 0.);
    x.iter()
        .map(|&x| {
            let y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
            (x2, x1, y2, y1) = (x1, x, y1, y);
            y
        })
        .collect()
}

#[test]
fn the_filters_of_a_strip_are_those_of_the_browser() {
    let mut studio = microphone(&[
        (param::CUTOFF, 3100.),
        (param::LOWCUT, 120.),
        (param::LOW, -4.),
        (param::LOW_HZ, 180.),
        (param::BODY, 3.5),
        (param::BODY_HZ, 420.),
        (param::BODY_Q, 0.8),
        (param::MID, -7.),
        (param::MID_HZ, 1300.),
        (param::MID_Q, 1.7),
        (param::HIGH, 5.),
        (param::HIGH_HZ, 5200.),
    ]);
    let start = studio.frame;
    let [left, right] = studio.hear(4800, |n| if n == start { [1., -0.5] } else { [0.; 2] });
    let mut y = vec![0.; 4800];
    y[LATENCY] = 1.;
    for (kind, hz, q, gain) in [
        ("lowpass", 3100., -0.25, 0.),
        ("highpass", 120., 1., 0.),
        ("lowshelf", 180., 0., -4.),
        ("peaking", 420., 0.8, 3.5),
        ("peaking", 1300., 1.7, -7.),
        ("highshelf", 5200., 0., 5.),
    ] {
        y = browser(kind, hz, q, gain, &y);
    }
    let y: Vec<f32> = y.into_iter().map(|x| x as f32).collect();
    let half: Vec<f32> = y.iter().map(|x| -0.5 * x).collect();
    let worst = apart(&left, &y).max(apart(&right, &half));
    assert!(worst < 2e-6, "{worst}");
}

#[test]
fn panorama_follows_the_browser() {
    for pan in [-1., -0.6, 0., 0.25, 1.] {
        let mut studio = microphone(&[(param::PAN, pan)]);
        let mut centre = microphone(&[]);
        let voice = |n: f64| [(n * 0.1).sin() as f32, 0.6 * (n * 0.17).cos() as f32];
        let [left, right] = studio.hear(960, voice);
        let [l, r] = centre.hear(960, voice);
        for n in 0..960 {
            let x = if pan <= 0. { pan + 1. } else { pan } as f64;
            let (sin, cos) = (x * PI / 2.).sin_cos();
            let (sin, cos) = (sin as f32, cos as f32);
            let (a, b) = if pan <= 0. {
                (l[n] + r[n] * cos, r[n] * sin)
            } else {
                (l[n] * cos, r[n] + l[n] * sin)
            };
            assert!((left[n] - a).abs() + (right[n] - b).abs() < 1e-6);
        }
    }
}

// The sum of two kicks on other tracks pushes a steady voice back.
#[test]
fn ducking_draws_the_same_curve_as_before() {
    let beat = 24000_f64;
    let kicks = [(1000., 0.9), (25000., 0.5), (26000., 1.)];
    let mut events = kicks.map(|(at, velocity)| {
        let mut kick = note(at, Sound::Acoustic, 36, 0.2);
        kick[3] = velocity;
        kick
    });
    let voice = |n: f64| [(n * 0.3).sin() as f32; 2];
    let [ducked, plain] = [0.6, 0.].map(|pump| {
        let mut studio = microphone(&[(param::KICK, 0.8)]);
        for slot in [1, 2] {
            studio.set(slot, &[(param::SHARE, 0.7)]);
        }
        studio.desk.params[global::PUMP] = pump;
        studio.mix();
        studio.frame = 0.;
        studio.send(1, 0., 0., Mode::Gate, &events);
        events[0][0] += 200.;
        studio.send(2, 0., 0., Mode::Gate, &events[..1]);
        events[0][0] -= 200.;
        studio.hear(48000, voice)[0].clone()
    });
    // As in the worklet that this desk replaces.
    let attack = 1. - (-1. / (0.003 * RATE as f64)).exp();
    let release = (-1. / (beat * 0.086)).exp();
    let hold = (beat * 0.086_f64).round();
    let mut gates = [(0., 0., 0.); 2];
    let mut worst = 0_f64;
    for n in 0..48000 {
        for (slot, (duck, depth, left)) in gates.iter_mut().enumerate() {
            for (at, velocity) in kicks.iter().take(if slot == 0 { 3 } else { 1 }) {
                if at + 200. * slot as f64 == n as f64 {
                    (*depth, *left) = (*velocity, hold);
                }
            }
            if *left > 0. {
                *duck += attack * (*depth - *duck);
                *left -= 1.;
            } else {
                *duck *= release;
            }
        }
        let pump = 0.6 * (0.7 * (gates[0].0 + gates[1].0)).min(1.);
        if let (Some(plain), Some(ducked)) = (plain.get(n + LATENCY), ducked.get(n + LATENCY)) {
            let expected = *plain as f64 * (1. - 0.8 * pump);
            worst = worst.max((*ducked as f64 - expected).abs());
        }
    }
    assert!(worst < 1e-6, "{worst}");
}

// A bar of a small band, one part on each slot.
const LAP: f64 = 48000.;
fn band() -> [Vec<Event>; 4] {
    let mut drums: Vec<Event> = (0..4)
        .flat_map(|i| {
            let at = 12000. * i as f64;
            let key = [36, 38][i % 2];
            [
                note(at, Sound::Acoustic, key, 0.2),
                note(at + 6000., Sound::Acoustic, 42 + 4 * (i as u32 % 2), 0.1),
            ]
        })
        .collect();
    drums.sort_by(|a, b| a[0].total_cmp(&b[0]));
    // The last chord is longer than the bar.
    let chord = [0., 0., 0.].iter().zip([48, 55, 64]);
    let chord = chord.map(|(at, key)| note(*at, Sound::Strings, key, 1.3));
    let bass = (0..3).map(|i| note(16000. * i as f64 + 0.4, Sound::Fretless, 33 + i, 0.3));
    let melody = (0..5).map(|i| note(9600. * i as f64, Sound::Tine, 72 + 2 * i, 0.15));
    [drums, chord.collect(), bass.collect(), melody.collect()]
}
// Opens the faders, with some of every control.
fn band_studio() -> Studio {
    let mut studio = Studio::new();
    for slot in 0..4 {
        studio.set(
            slot,
            &[
                (param::GAIN, 0.7),
                (param::PAN, 0.3 * slot as f32 - 0.5),
                (param::CUTOFF, 9000. - 1500. * slot as f32),
                (param::LOWCUT, 40.),
                (param::BODY, 2.),
                (param::HIGH, 3. * slot as f32),
                (param::KICK, 0.3),
                (param::SHARE, (slot == 0) as u32 as f32),
                (param::BUS, (slot == 0) as u32 as f32),
            ],
        );
    }
    studio.desk.params[global::PUMP] = 0.5;
    studio.mix();
    studio.desk.transport.period = LAP;
    studio
}
fn play_band(studio: &mut Studio, start: f64) {
    for (slot, mut events) in band().into_iter().enumerate() {
        for event in &mut events {
            event[0] += start;
        }
        studio.send(slot, start, LAP, Mode::Replace, &events);
    }
}

#[test]
fn every_lap_is_the_same() {
    let mut studio = band_studio();
    play_band(&mut studio, 0.);
    studio.run(3 * LAP as usize);
    let [one, _] = studio.run(LAP as usize);
    studio.run(4 * LAP as usize);
    let [other, _] = studio.run(LAP as usize);
    assert!(peak(&one) > 0.2);
    let worst = db(apart(&one, &other) / peak(&one));
    assert!(worst < -120., "{worst} dB");
}

#[test]
fn blocks_of_any_size_sound_the_same() {
    let run = |sizes: &[usize]| {
        let mut studio = band_studio();
        play_band(&mut studio, 700.);
        let mut out = [vec![], vec![]];
        let mut sizes = sizes.iter().cycle();
        // The faders move once, on a frame that ends a block of either kind.
        for stage in 0..2 {
            let until = 40000 * (stage + 1);
            while out[0].len() < until {
                let left = until - out[0].len();
                let block = studio.block(left.min(*sizes.next().unwrap()), |_| [0.; 2]);
                for (out, block) in out.iter_mut().zip(block) {
                    out.extend(block);
                }
            }
            studio.set(
                1,
                &[(param::GAIN, 0.2), (param::PAN, 0.9), (param::CUTOFF, 700.)],
            );
            studio.desk.mix(studio.desk.fade.frames);
        }
        out
    };
    let whole = run(&[128]);
    for sizes in [&[1][..], &[7, 128, 1, 64, 33, 90], &[127]] {
        let split = run(sizes);
        for (a, b) in whole.iter().zip(&split) {
            let worst = db(apart(a, b) / peak(a));
            assert!(worst < -110., "{sizes:?}: {worst} dB");
        }
    }
}

// What `lapEvents` writes for a note already sounding.
fn resumed(mut event: Event, at: f64) -> Event {
    let late = (at - event[0]) / RATE as f64;
    event[0] = at;
    event[4] -= late;
    event[5] += late;
    event
}

#[test]
fn an_edit_leaves_the_held_voices_alone() {
    let pad = [
        note(0., Sound::Strings, 60, 2.),
        note(200., Sound::Pad, 67, 2.),
    ];
    let later = note(48000., Sound::Bell, 84, 0.5);
    let start = || {
        let mut studio = Studio::new();
        studio.set(0, &[(param::GAIN, 1.)]).mix();
        let events = [pad[0], pad[1], later];
        studio.send(0, 0., 192000., Mode::Replace, &events);
        studio.run(20000);
        studio
    };
    let mut same = start();
    let mut edited = start();
    // The bell moves, a click and a note in the past are new.
    let moved = note(60000., Sound::Bell, 84, 0.5);
    let past = note(100., Sound::Bell, 90, 0.1);
    let mut events = vec![
        past,
        resumed(pad[0], 20500.),
        resumed(pad[1], 20500.),
        moved,
    ];
    edited.send(0, 20500., 192000., Mode::Blend, &events);
    let [a, _] = same.run(28000);
    let [b, _] = edited.run(28000);
    assert_eq!(a, b);
    let [a, _] = same.run(24000);
    let [b, _] = edited.run(24000);
    assert!(apart(&a[..11000], &b[..11000]) > 1e-2);
    assert!(apart(&b[..11000], &b[12000..23000]) > 1e-2);

    // Without its record a voice is released, with a shorter one it ends there.
    let mut edited = start();
    events = vec![resumed(pad[0], 20500.)];
    events[0][4] = 0.1;
    edited.send(0, 20500., 192000., Mode::Blend, &events);
    edited.run(501);
    let held: Vec<u32> = edited.voices().iter().map(|v| v.held()).collect();
    assert_eq!(held, [4799, 0]);
}

#[test]
fn a_reused_synthesizer_is_as_good_as_a_new_one() {
    let start = || {
        let mut studio = Studio::new();
        studio.ear = io::MUSIC;
        studio.set(0, &[(param::GAIN, 1.)]).mix();
        studio
    };
    let mut old = start();
    for sounds in SOUNDS.windows(2) {
        let mut new = start();
        new.frame = old.frame + 6400.;
        let [a, b] = [(&mut old, &sounds[..]), (&mut new, &sounds[1..])].map(|(studio, sounds)| {
            let mut out = vec![];
            for sound in sounds {
                let at = studio.frame;
                let notes = [(0., 60, 0.1), (2000., 57, 0.05), (2100., 64, 0.02)];
                let events = notes.map(|(late, midi, long)| {
                    let mut event = note(at + late, *sound, midi, long);
                    event[7] = midi as f64;
                    event
                });
                studio.send(0, at, 0., Mode::Replace, &events);
                out = studio.run(6400)[0].clone();
                // The strip forgets, and the synthesizer goes back.
                studio.desk.tracks[0].stop(0.);
                studio.run(128 * 20);
                studio.desk.tracks[0].strip = Strip::new(RATE);
                studio.mix();
            }
            out
        });
        assert!(peak(&a) > 0. && a == b, "{:?}", sounds[1]);
        assert_eq!(old.desk.crew.synths.count, 2);
    }
}

// The loudest thing above 9 kHz, where a low note has nothing of its own,
// after the high-pass of eight poles has forgotten how it started.
fn click(x: &[f32]) -> f32 {
    let mut y: Vec<f64> = x.iter().map(|x| *x as f64).collect();
    for q in [-4.9, -1.6, 4.0, 8.2] {
        y = browser("highpass", 9000., q, 0., &y);
    }
    y[1200..].iter().fold(0_f64, |peak, x| peak.max(x.abs())) as f32
}

#[test]
fn nothing_clicks_when_a_part_ends_or_starts_again() {
    let start = || {
        let mut studio = Studio::new();
        studio
            .set(0, &[(param::GAIN, 1.), (param::LOWCUT, 28.)])
            .mix();
        let events = [note(0., Sound::Sub, 36, 3.)];
        studio.send(0, 0., 0., Mode::Replace, &events);
        // The filter of the test needs a moment too.
        studio.run(24000);
        studio
    };
    let level = peak(&start().run(4800)[0]);
    let silence = [note(1e6, Sound::Sub, 36, 1.)];
    let mut worst = f32::NEG_INFINITY;
    for at in [0., 41., 97.3, 230., 555.] {
        let now = 24000. + 4800. + at;
        let mut stopped = start();
        let mut out = stopped.run(4800)[0].clone();
        stopped.desk.tracks[0].stop(now);
        out.extend(&stopped.run(24000)[0]);
        assert!(peak(&out[28000..]) == 0.);

        let mut replaced = start();
        let mut other = replaced.run(4800)[0].clone();
        replaced.send(0, now, 0., Mode::Replace, &silence);
        other.extend(&replaced.run(24000)[0]);
        assert_eq!(out, other);

        let ticks = db(click(&out) / level);
        assert!(ticks < -60., "{ticks} dB");
        worst = worst.max({
            out[(now - 24000.) as usize..].fill(0.);
            db(click(&out) / level)
        });
    }
    // The same note cut short would have been heard.
    assert!(worst > -40., "{worst} dB");
}

#[test]
fn a_part_changed_twice_during_its_fade_leaves_one_player() {
    let mut studio = Studio::new();
    studio.set(0, &[(param::GAIN, 1.)]).mix();
    let events = [note(0., Sound::Sub, 36, 3.)];
    studio.send(0, 0., 96000., Mode::Replace, &events);
    let before = studio.run(4800)[0].clone();
    for i in 0..6 {
        let at = 4800. + 500. * i as f64;
        let events = [resumed(events[0], at)];
        studio.send(0, at, 96000., Mode::Replace, &events);
        // This one is replaced before it has begun.
        studio.send(0, at + 9000., 96000., Mode::Replace, &events);
        studio.run(500);
    }
    studio.send(
        0,
        7800.,
        96000.,
        Mode::Replace,
        &[resumed(events[0], 7800.)],
    );
    studio.run(4800);
    assert_eq!(studio.desk.tracks[0].players.len(), 1);
    assert_eq!(studio.busy()[0], 1);
    let after = studio.run(4800)[0].clone();
    assert!((peak(&after) / peak(&before) - 1.).abs() < 0.2);
}

#[test]
fn a_silent_track_sleeps_and_wakes_up_without_a_step() {
    let mut studio = band_studio();
    let mut awake = band_studio();
    let hit = |at| [note(at, Sound::Grand, 48, 0.2)];
    studio.send(1, 0., 0., Mode::Replace, &hit(0.));
    awake.send(1, 0., 0., Mode::Replace, &hit(0.));
    assert!(!studio.desk.finish(0., 1));
    studio.run(480000);
    let desk = &studio.desk;
    assert!(desk.tracks.iter().all(|track| track.strip.asleep));
    assert!(desk.tracks.iter().all(|track| track.players.is_empty()));
    // Whoever never sleeps plays the next note in the same way.
    for _ in 0..480000 / QUANTUM {
        awake.desk.tracks[1].strip.wake(true, 0);
        awake.run(QUANTUM);
    }
    let [a, b] = [&mut studio, &mut awake].map(|studio| {
        studio.send(1, 480100., 0., Mode::Replace, &hit(480100.));
        studio.run(9600)[0].clone()
    });
    assert!(a[..100].iter().all(|x| *x == 0.));
    assert!(apart(&a, &b) / peak(&a) < 1e-6);
}

#[test]
fn thirty_two_full_tracks_take_no_memory_while_they_play() {
    let mut desk = Desk::new(RATE, 0);
    let mut most = 0;
    let mut events: Vec<Event> = vec![];
    for i in 0..96 {
        let sound = SOUNDS[(i * 3) % SOUNDS.len()];
        events.push(note(40. * i as f64, sound, 30 + i as u32 % 60, 0.4));
    }
    let letter = events.concat();
    let play = |desk: &mut Desk, frame: f64, mode| {
        for slot in 0..SLOTS {
            desk.events = events.len();
            desk.letter.clone_from(&letter);
            desk.part(slot, frame, 9000., 24000., mode);
            desk.press(slot, key(events[slot][1] as usize, 60));
        }
    };
    play(&mut desk, 0., Mode::Replace);
    let mut render = |desk: &mut Desk, blocks: std::ops::Range<usize>| {
        let before = CALLS.with(|calls| calls.get());
        for block in blocks {
            desk.render((block * QUANTUM) as f64, QUANTUM);
            desk.finish((block * QUANTUM) as f64, QUANTUM);
            let synths = desk.tracks[0].players.iter().flat_map(|p| &p.synth);
            most = synths.fold(most, |most, synth| most.max(synth.voices.len()));
        }
        assert_eq!(CALLS.with(|calls| calls.get()), before);
    };
    render(&mut desk, 0..80);
    // Old parts fade, held voices blend, everybody goes back to the pool.
    play(&mut desk, 10240., Mode::Replace);
    render(&mut desk, 80..160);
    play(&mut desk, 20480., Mode::Blend);
    render(&mut desk, 160..200);
    for track in &mut desk.tracks {
        track.stop(25600.);
    }
    render(&mut desk, 200..300);
    assert_eq!(most, 48);
    assert_eq!(desk.crew.synths.idle(), desk.crew.synths.count);
}

#[test]
fn voices_made_before_their_time_sound_like_the_others() {
    let lap = 60000.;
    // Sent long before the first chord, or a moment before.
    let [a, b] = [0, 47900].map(|sent| {
        let mut studio = Studio::new();
        for slot in 0..SLOTS {
            studio.set(slot, &[(param::GAIN, 0.1)]);
        }
        studio.mix().run(sent);
        for slot in 0..SLOTS {
            let chord = [48, 55, 60, 64].map(|midi| note(48000., SOUNDS[slot], midi, 0.2));
            studio.send(slot, sent as f64, lap, Mode::Replace, &chord);
        }
        let pending = |studio: &Studio, at: f64| {
            let players = studio.desk.tracks.iter().map(|track| &track.players[0]);
            let waits = players.filter(|player| player.pending(studio.frame) == at);
            waits.count()
        };
        studio.run(48000 - 80 - sent);
        assert_eq!(pending(&studio, 48000.), if sent == 0 { 0 } else { 32 });
        let mut out = studio.run(40000)[0].clone();
        // By the second lap both have had the time.
        studio.run(20000);
        assert_eq!(pending(&studio, 48000. + lap), 0);
        out.extend(&studio.run(9600)[0]);
        out
    });
    assert!(peak(&a) > 0. && a == b);
}

#[test]
fn a_crowd_of_quick_seeks_never_grows() {
    let mut studio = band_studio();
    for turn in 0..60 {
        for slot in 0..SLOTS {
            let at = studio.frame + 100.;
            let events = [note(at, SOUNDS[slot], 50, 0.5)];
            studio.send(slot, at, LAP, Mode::Replace, &events);
            // Notes tried on top, some of them for a far future.
            let late = at + 1e6 * (turn % 2) as f64;
            studio.send(
                slot,
                at,
                0.,
                Mode::Overlay,
                &[note(late, SOUNDS[slot], 60, 0.1)],
            );
        }
        studio.run(QUANTUM);
    }
    assert_eq!(studio.busy()[1], CROWD);
    for track in &mut studio.desk.tracks {
        track.stop(studio.frame);
    }
    assert!(peak(&studio.run(4800)[0]) > 0.);
    assert_eq!(studio.busy(), [0, CROWD]);
}

// What the host sends to start from a point of the lap.
fn seek_band(studio: &mut Studio, point: f64) {
    let now = studio.frame;
    let epoch = now - point;
    studio.desk.transport.epoch = epoch;
    for (slot, events) in band().iter().enumerate() {
        let mut list = vec![];
        for event in events {
            let mut event = *event;
            event[0] += epoch;
            if event[0] < now {
                if event[0] + event[4] * RATE as f64 > now {
                    list.push(resumed(event, now));
                }
                event[0] += LAP;
            }
            list.push(event);
        }
        list.sort_by(|a, b| a[0].total_cmp(&b[0]));
        studio.send(slot, now, LAP, Mode::Replace, &list);
    }
}
// Two bands, with a tape and without, in front of the same listener.
fn two_bands(pieces: usize) -> [Studio; 2] {
    [pieces, 0].map(|pieces| {
        let mut studio = band_studio();
        studio.desk.crew.store.allow(pieces << 16);
        seek_band(&mut studio, 0.);
        studio
    })
}
fn sound_alike(bands: &mut [Studio; 2], frames: usize) {
    let [a, b] = bands.each_mut().map(|band| band.run(frames));
    for (a, b) in a.iter().zip(&b) {
        let worst = db(apart(a, b) / peak(b));
        assert!(worst < -100., "{worst} dB");
    }
}

#[test]
fn a_tape_takes_over_without_a_trace() {
    let mut bands = two_bands(1000);
    let lap = LAP as usize;
    sound_alike(&mut bands, 4 * lap);
    assert_eq!(bands.each_ref().map(|band| band.taped()), [4, 0]);
    assert_eq!(bands[0].busy()[0], 0);
    // A lap of 48000 frames takes six pieces, or less where it is silent.
    assert!(bands[0].desk.crew.store.used() <= 24);
    sound_alike(&mut bands, 2 * lap + 77);
    // The tape is still good after a stop, wherever the song starts again.
    for point in [0., 17011.] {
        for band in &mut bands {
            for track in &mut band.desk.tracks {
                track.stop(band.frame + 30.);
            }
        }
        sound_alike(&mut bands, 6000);
        bands.iter_mut().for_each(|band| seek_band(band, point));
        assert_eq!(bands[0].taped(), 0);
        sound_alike(&mut bands, lap);
        assert!(bands[0].taped() > 0);
        // The tail of the resumed chord is not the one on the tape.
        sound_alike(&mut bands, 2 * lap);
        assert_eq!(bands[0].taped(), 4);
    }
    // With other notes the synthesizer comes back, and then the tape again.
    for (band, mode) in bands.iter_mut().zip([Mode::Blend, Mode::Replace]) {
        let at = band.frame + 50.;
        let events = [note(at + 900., Sound::Tine, 80, 0.3)];
        band.send(3, at, LAP, mode, &events);
    }
    sound_alike(&mut bands, 4800);
    assert_eq!(bands[0].taped(), 3);
    sound_alike(&mut bands, 4 * lap);
    assert_eq!(bands[0].taped(), 4);
}

#[test]
fn a_tape_never_takes_more_than_it_is_given() {
    let mut bands = two_bands(12);
    let lap = LAP as usize;
    for _ in 0..8 {
        sound_alike(&mut bands, lap);
        assert!(bands[0].desk.crew.store.used() <= 12);
    }
    let taped = bands[0].taped();
    assert!((1..4).contains(&taped), "{taped}");
    // Whoever stops leaves its memory to the others.
    let on = |track: &Track| track.players.iter().any(|player| player.taped);
    let stops: Vec<bool> = bands[0].desk.tracks.iter().map(on).collect();
    for band in &mut bands {
        for (track, _) in band
            .desk
            .tracks
            .iter_mut()
            .zip(&stops)
            .filter(|(_, on)| **on)
        {
            // Away from the notes: those that begin under the fade are heard
            // only from the tape.
            track.stop(band.frame + 1000.);
        }
    }
    sound_alike(&mut bands, 8 * lap);
    assert!(bands[0].taped() > 0 && bands[0].desk.crew.store.used() <= 12);
}

#[test]
fn only_sounds_that_run_free_stay_off_the_tape() {
    let mut free = vec![];
    for sounds in SOUNDS.chunks(SLOTS) {
        let mut studio = Studio::new();
        studio.desk.crew.store.allow(1 << 24);
        for (slot, sound) in sounds.iter().enumerate() {
            let notes = [38, 46, 57].iter().enumerate();
            let notes = notes.map(|(i, midi)| note(7000. * i as f64, *sound, *midi, 0.1));
            studio.send(slot, 0., 24000., Mode::Replace, &Vec::from_iter(notes));
        }
        studio.run(480000);
        let tracks = studio.desk.tracks.iter().zip(sounds);
        let live = tracks.filter(|(track, _)| !track.players[0].taped);
        let live: Vec<Sound> = live.map(|(_, sound)| *sound).collect();
        if !live.is_empty() {
            // In the end they give their memory back.
            let used = studio.desk.crew.store.used();
            studio.run(1_800_000);
            assert!(studio.desk.crew.store.used() < used);
        }
        free.extend(live);
    }
    assert_eq!(free, [Sound::Clean, Sound::Gospel]);
}

#[test]
fn the_voice_comes_in_and_goes_out_without_a_click() {
    let tone = |n: f64| [0.5 * (TAU * 55. * n / RATE as f64).sin() as f32; 2];
    let mut studio = Studio::new();
    studio.ear = io::MUSIC;
    let open = [(param::GAIN, 1.), (param::LOWCUT, 28.), (param::SOURCE, 1.)];
    studio.set(0, &open).set(1, &open[..2]).mix();
    studio.desk.tracks[0].admit(4911., true);
    studio.desk.tracks[0].admit(30011., false);
    // A later command takes the place of those meant for after it.
    studio.desk.tracks[0].admit(24011., false);
    studio.desk.tracks[1].admit(0., true);
    let [out, _] = studio.hear(48000, tone);
    let first = 4911 + LATENCY;
    assert!(peak(&out[..first]) == 0. && peak(&out[first..first + 300]) > 0.);
    // The low cut lifts what is close to it a little.
    assert!((0.5..0.6).contains(&peak(&out[12000..24000])));
    assert!(peak(&out[27000 + LATENCY..]) < 1e-3);
    assert!(db(click(&out)) < -60., "{} dB", db(click(&out)));
}

#[test]
fn a_key_sounds_until_it_is_lifted() {
    let mut studio = Studio::new();
    studio.set(0, &[(param::GAIN, 1.)]).mix();
    let organ = Sound::Organ as usize;
    for midi in 40..64 {
        studio.desk.press(0, key(organ, midi));
    }
    let held = |studio: &Studio| -> Vec<u32> {
        let voices = studio.voices().iter();
        voices.filter(|v| v.held() > 0).map(|v| v.midi).collect()
    };
    studio.run(480000);
    // No more than two hands with sixteen fingers: the first ones let go.
    assert_eq!(held(&studio), Vec::from_iter(48..64));
    studio.desk.tracks[0].players[0].lift(50);
    assert_eq!(held(&studio).len(), 15);
    // The same key again, and a part that comes and goes, touch nothing else.
    studio.desk.press(0, key(organ, 60));
    let at = studio.frame;
    studio.send(0, at, 0., Mode::Replace, &[note(at, Sound::Grand, 60, 0.1)]);
    studio.send(0, at + 100., 0., Mode::Replace, &[]);
    assert!(peak(&studio.run(4800)[0]) > 0.);
    assert_eq!(held(&studio).len(), 15);
    studio.desk.tracks[0].players[0].lift(255);
    studio.run(96000);
    assert!(studio.desk.tracks[0].players.is_empty());
    assert_eq!(peak(&studio.run(128)[0]), 0.);
}

#[test]
fn a_note_tried_on_top_changes_nothing_below() {
    let part = [note(0., Sound::Strings, 48, 1.4)];
    let [mut alone, mut tried, mut only] = [&part[..], &part, &[]].map(|part| {
        let mut studio = Studio::new();
        studio.set(0, &[(param::GAIN, 1.)]).mix();
        studio.send(0, 0., 96000., Mode::Replace, part);
        studio.run(9600);
        studio
    });
    // The second one starts while the first still rings.
    for (late, rest) in [(100., 0), (900., 20480), (40., 0)] {
        let at = tried.frame + late;
        let bell = [note(at, Sound::Bell, 90, 0.02)];
        tried.send(0, at, 0., Mode::Overlay, &bell);
        tried.send(0, at, 96000., Mode::Blend, &[resumed(part[0], at)]);
        assert_eq!(tried.desk.tracks[0].players.len(), 2);
        only.send(0, at, 0., Mode::Overlay, &bell);
        let studios = [&mut alone, &mut tried, &mut only];
        let [a, b, c] = studios.map(|studio| studio.run(3840 + rest)[0].clone());
        let sum: Vec<f32> = a.iter().zip(&c).map(|(a, c)| a + c).collect();
        assert!(peak(&c) > 1e-3 && apart(&b, &sum) < 1e-6);
    }
}

#[test]
fn a_part_that_only_pushes_makes_no_sound() {
    let kick = [note(0., Sound::Acoustic, 36, 0.2)];
    let [heard, silent] = [Mode::Replace, Mode::Gate].map(|mode| {
        let mut studio = microphone(&[(param::KICK, 1.)]);
        studio.set(1, &[(param::SHARE, 1.)]);
        studio.desk.params[global::PUMP] = 0.8;
        studio.mix();
        studio.frame = 0.;
        studio.send(1, 0., 24000., mode, &kick);
        studio.hear(60000, |_| [0.5; 2])[0].clone()
    });
    assert!(heard == silent);
    assert!(silent[2000] < 0.5 * silent[23990]);
}

#[test]
fn the_metronome_keeps_the_time() {
    let mut studio = Studio::new();
    studio.desk.transport = Transport {
        epoch: 1000.4,
        period: 8. * 24000.,
        beat: 24000.,
        playing: true,
    };
    assert_eq!(peak(&studio.run(4096)[0]), 0.);
    studio.desk.params[global::CLICK] = 0.5;
    studio.mix();
    let [out, _] = studio.run(400000);
    let late = LATENCY + finish::latency(RATE);
    let mut beats = vec![];
    for n in 1..out.len() {
        // The first sample of a sine is zero.
        if out[n] != 0. && (n < 1200 || peak(&out[n - 1200..n]) == 0.) {
            let turns = out[n..n + 480].windows(2);
            let turns = turns.filter(|x| x[0] < 0. && x[1] >= 0.).count();
            beats.push((4096 + n - 1 - late, turns > 10));
        }
    }
    let expected = (1..17).map(|beat| (1000 + 24000 * beat, beat % 4 == 0));
    assert_eq!(beats, Vec::from_iter(expected));
    assert!((0.4..0.5).contains(&peak(&out)));
    studio.desk.transport.playing = false;
    studio.run(4096);
    assert_eq!(peak(&studio.run(48000)[0]), 0.);
}

#[test]
fn the_meter_of_a_track_reads_after_its_fader() {
    let mut studio = microphone(&[(param::GAIN, 0.25), (param::PAN, 1.)]);
    let tone = |n: f64| [(n * 0.05).sin() as f32; 2];
    studio.hear(48000, tone);
    studio.desk.tracks[0].strip.peak = 0.;
    studio.hear(4800, tone);
    let peak = studio.desk.tracks[0].strip.peak;
    assert!((peak - 0.25).abs() < 1e-3, "{peak}");
}

// Everything the host could get wrong, thousands of times.
#[test]
fn no_call_can_stop_the_desk() {
    let mut seed = 1_u32;
    let mut dice = move |sides: u32| {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed % sides
    };
    let odd = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        -1.,
        0.,
        1e-300,
        1e300,
        1e9,
        0.5,
    ];
    // Before anything is open nobody answers.
    assert!(desk_params().is_null() && desk_events(1, 1).is_null());
    desk_part(0, 0., 0., 0., 0);
    assert_eq!(desk_render(0., 128), 0);
    desk_open(f32::NAN, 2);
    assert!(desk_events(u32::MAX, 0).is_null() && desk_events(0, u32::MAX).is_null());
    let mut frame = 0_f64;
    for turn in 0..1500 {
        let mut number = |usual: f64| match dice(12) {
            i @ 0..9 => odd[i as usize],
            _ => usual,
        };
        let (a, b, c) = (number(frame + 300.), number(5000.), number(24000.));
        let slot = dice(40);
        match dice(14) {
            0..4 => {
                let (events, points) = (dice(40), dice(9));
                let area = desk_events(events, points);
                let size = events as usize * EVENT + 2 * points as usize;
                let area = unsafe { std::slice::from_raw_parts_mut(area, size) };
                for (i, x) in area.iter_mut().enumerate() {
                    let events = events as usize * EVENT;
                    *x = match i % EVENT {
                        _ if dice(60) == 0 => odd[dice(9) as usize],
                        _ if i >= events => dice(300) as f64 - 100.,
                        0 => frame + 40. * (i / EVENT) as f64 - 200.,
                        1 => dice(144) as f64,
                        2 => dice(128) as f64,
                        4 | 5 => dice(100) as f64 / 400.,
                        7 => dice(5) as f64,
                        12 | 13 => dice(12) as f64,
                        _ => dice(100) as f64 / 100.,
                    };
                }
                desk_part(slot, a, b, c, dice(6));
            }
            4 => desk_stop(slot, a),
            5 => desk_voice(slot, a, dice(2)),
            6 => desk_transport(a, b, c, dice(2)),
            7 => {
                let k = [a, b, c].map(|x| x as f32);
                let (sound, midi) = (dice(150), dice(140));
                desk_press(slot, sound, midi, k[0], turn, k[1], k[2], k[0], k[1]);
            }
            8 => desk_lift(slot, [255, dice(140)][dice(2) as usize]),
            9 => {
                let all = GLOBAL + SLOTS * STRIP;
                let params = unsafe { std::slice::from_raw_parts_mut(desk_params(), all) };
                for _ in 0..20 {
                    params[dice(all as u32) as usize] = match dice(3) {
                        0 => odd[dice(9) as usize] as f32,
                        1 => dice(100) as f32 / 50.,
                        _ => dice(20000) as f32 - 100.,
                    };
                }
                desk_mix(dice(2));
            }
            10 => desk_measure(dice(2)),
            11 => desk_meters_reset(),
            _ => {
                let meters = desk_meters();
                let meters = unsafe { std::slice::from_raw_parts(meters, METERS + 2 * SLOTS) };
                assert!(meters.iter().all(|x| !x.is_nan()));
            }
        }
        // The voice arrives with noise that is not even a number.
        ask((), |desk| {
            desk.area[io::VOICE][5] = odd[dice(9) as usize] as f32;
            desk.area[io::KEY][9] = odd[dice(9) as usize] as f32;
        });
        let count = [0, 1, 77, 128, 999][dice(5) as usize];
        desk_render([frame, a][(dice(20) == 0) as usize], count);
        frame += count.min(128) as f64;
        ask((), |desk| {
            let (out, buses) = (&desk.area[..2], &desk.area[io::MUSIC..]);
            assert!(out.iter().chain(buses).flatten().all(|x| x.is_finite()));
        });
    }
}
