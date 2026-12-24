//! Controls that move without steps.
use super::QUANTUM;
use crate::math::pole;
use crate::simd::F4;

/// Time constant of every control, in seconds, and how many of them it takes
/// to call it arrived.
const PACE: f32 = 0.012;
const LONG: f32 = 16.;

/// What is left of a step after each frame of a block. One table serves every
/// control, and the way does not depend on how the stream is split.
pub struct Fade {
    table: [f32; QUANTUM],
    /// Frames until nothing is left.
    pub frames: usize,
}
impl Fade {
    pub fn new(rate: f32) -> Self {
        let keep = pole(PACE, rate) as f64;
        let mut left = 1.;
        Self {
            table: [0.; QUANTUM].map(|_| {
                left *= keep;
                left as f32
            }),
            frames: (LONG * PACE * rate) as usize,
        }
    }
    /// Four frames from the given one.
    #[inline(always)]
    pub fn load(&self, frame: usize) -> F4 {
        F4::load(&self.table[frame..])
    }
    #[inline(always)]
    pub fn at(&self, frame: usize) -> f32 {
        self.table[frame]
    }
}

/// A door that opens and closes in a few milliseconds. Its two equal poles set
/// off without a corner, which would be heard as a tick in a low note.
#[derive(Clone, Copy)]
pub struct Door {
    keep: f32,
    ahead: f32,
    pub level: f32,
}
impl Door {
    /// It has gone as far as a single pole of 6 ms after the same 6 ms.
    const PACE: f32 = 0.0028;
    pub fn new(rate: f32, level: f32) -> Self {
        Self {
            keep: pole(Self::PACE, rate),
            ahead: level,
            level,
        }
    }
    #[inline]
    pub fn next(&mut self, goal: f32) -> f32 {
        self.ahead = goal + (self.ahead - goal) * self.keep;
        self.level = self.ahead + (self.level - self.ahead) * self.keep;
        // At -130 dB it is shut.
        if self.level < 3e-7 {
            (self.ahead, self.level) = (0., 0.);
        }
        self.level
    }
}

/// Numbers on their way to a goal.
#[derive(Clone, Copy)]
pub struct Glide<const N: usize> {
    pub goal: [f32; N],
    /// What is left of the way. Kept apart from the goal it can shrink as far
    /// as it wants, while their sum would stop at its last digit.
    pub gap: [f32; N],
    // Frames before they arrive.
    left: usize,
}
impl<const N: usize> Glide<N> {
    pub const fn new(value: [f32; N]) -> Self {
        Self {
            goal: value,
            gap: [0.; N],
            left: 0,
        }
    }
    /// With no time to get there, they jump.
    pub fn set(&mut self, goal: [f32; N], frames: usize) {
        if goal != self.goal {
            for (gap, (old, new)) in self.gap.iter_mut().zip(self.goal.iter().zip(goal)) {
                *gap += old - new;
            }
            (self.goal, self.left) = (goal, frames);
        }
        if frames == 0 {
            self.arrive();
        }
    }
    fn arrive(&mut self) {
        (self.gap, self.left) = ([0.; N], 0);
    }
    pub fn moves(&self) -> bool {
        self.left > 0
    }
    /// Whether a number is zero, and stays there.
    pub fn off(&self, i: usize) -> bool {
        self.goal[i] == 0. && self.gap[i] == 0.
    }
    /// The way of a number: its goal and the distance from it.
    #[inline(always)]
    pub fn way(&self, i: usize) -> (F4, F4) {
        (F4::splat(self.goal[i]), F4::splat(self.gap[i]))
    }
    /// Its value at a frame of the block.
    #[inline(always)]
    pub fn at(&self, i: usize, frame: usize, fade: &Fade) -> f32 {
        self.goal[i] + self.gap[i] * fade.at(frame)
    }
    /// To the end of the block.
    pub fn pass(&mut self, count: usize, fade: &Fade) {
        if self.left <= count {
            return self.arrive();
        }
        self.left -= count;
        for gap in &mut self.gap {
            *gap *= fade.at(count - 1);
        }
    }
}
