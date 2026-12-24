//! A track of the song: whoever plays it, the voice input, and their strip.
use super::crew::Crew;
use super::glide::{Door, Fade};
use super::player::Player;
use super::strip::{param, Strip};
use super::tape::Tape;
use super::{within, QUANTUM};

pub struct Track {
    pub players: Vec<Box<Player>>,
    pub tape: Tape,
    pub strip: Strip,
    // Whether the voice input is let in, and from which frames that changes.
    open: bool,
    door: Door,
    changes: Vec<(f64, bool)>,
}
impl Track {
    pub fn new(rate: f32) -> Self {
        Self {
            players: Vec::new(),
            tape: Tape::default(),
            strip: Strip::new(rate),
            open: false,
            door: Door::new(rate, 0.),
            changes: Vec::new(),
        }
    }

    fn shut(&self) -> bool {
        !self.open && self.door.level == 0. && self.changes.is_empty()
    }

    /// Opens or closes the voice input. What was meant for later is forgotten.
    pub fn admit(&mut self, frame: f64, open: bool) {
        self.changes.retain(|(at, _)| *at < frame);
        self.changes.push((frame, open));
    }

    pub fn stop(&mut self, frame: f64) {
        for player in &mut self.players {
            player.leave(frame);
        }
        if !self.shut() {
            self.admit(frame, false);
        }
    }

    /// Whoever has finished goes back to the others.
    pub fn sweep(&mut self, crew: &mut Crew) {
        while let Some(over) = self.players.iter().position(|player| player.over()) {
            crew.dismiss(self.players.remove(over));
        }
    }

    /// Plays the next block into the strip, and the kicks of the track into
    /// those of the song.
    pub fn play(
        &mut self,
        frame: f64,
        voice: &[[f32; QUANTUM]],
        kicks: &mut [f32],
        fade: &Fade,
        crew: &mut Crew,
    ) {
        if self.strip.asleep && self.players.is_empty() && self.shut() {
            return;
        }
        let count = kicks.len();
        let mut gate = [0.; QUANTUM];
        self.strip.sound = [[0.; QUANTUM]; 2];
        let mut fed = false;
        let busy = self.players.iter().any(|player| player.taped);
        for player in &mut self.players {
            let sound = self.strip.sound.each_mut().map(|side| &mut side[..count]);
            let gate = &mut gate[..count];
            fed |= player.render(frame, sound, gate, &mut self.tape, busy, crew);
        }
        self.sweep(crew);
        if !self.shut() {
            for n in 0..count {
                while self
                    .changes
                    .first()
                    .is_some_and(|(at, _)| *at <= frame + n as f64)
                {
                    self.open = self.changes.remove(0).1;
                }
                let level = self.door.next(self.open as u32 as f32);
                let level = level * self.strip.params[param::SOURCE];
                for (side, voice) in self.strip.sound.iter_mut().zip(voice) {
                    let x = level * within(voice[n], [-8., 8., 0.]);
                    fed |= x != 0.;
                    side[n] += x;
                }
            }
        }
        self.strip.push(&gate, kicks, fade);
        self.strip.wake(fed, count);
    }
}
