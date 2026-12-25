//! Everybody who waits for something to do, and the memory they share.
use super::player::Player;
use super::tape::Store;
use crate::Engine;

/// Things too large to be made while a block is rendered. They are used again
/// and again, and coming back takes no memory.
pub struct Pool<T> {
    idle: Vec<Box<T>>,
    /// All of them, waiting or not.
    pub count: usize,
    make: Box<dyn Fn() -> T>,
}
impl<T> Pool<T> {
    fn new(make: impl Fn() -> T + 'static) -> Self {
        Self {
            idle: Vec::new(),
            count: 0,
            make: Box::new(make),
        }
    }
    /// Makes sure that so many are waiting.
    pub fn fill(&mut self, idle: usize) {
        while self.idle.len() < idle {
            self.count += 1;
            self.idle.reserve(self.count - self.idle.len());
            self.idle.push(Box::new((self.make)()));
        }
    }
    pub fn take(&mut self) -> Box<T> {
        self.fill(1);
        self.idle.pop().unwrap()
    }
    pub fn give(&mut self, thing: Box<T>) {
        self.idle.push(thing);
    }
    pub fn idle(&self) -> usize {
        self.idle.len()
    }
}

pub struct Crew {
    pub players: Pool<Player>,
    pub synths: Pool<Engine>,
    pub store: Store,
}
impl Crew {
    pub fn new(rate: f32) -> Self {
        Self {
            players: Pool::new(move || Player::new(rate)),
            synths: Pool::new(move || Engine::new(rate)),
            store: Store::default(),
        }
    }
    /// So many can start at once, without waiting for memory.
    pub fn fill(&mut self, count: usize) {
        self.players.fill(count);
        self.synths.fill(count);
    }
    /// Whoever has finished waits for the next part.
    pub fn dismiss(&mut self, mut player: Box<Player>) {
        if let Some(synth) = player.synth.take() {
            self.synths.give(synth);
        }
        self.players.give(player);
    }
}
