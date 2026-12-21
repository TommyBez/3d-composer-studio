use crate::math::cents;

#[derive(Clone, Copy)]
pub struct Gesture {
    values: [[f32; 2]; 64],
    count: usize,
    index: f32,
    increment: f32,
}
impl Default for Gesture {
    fn default() -> Self {
        Self {
            values: [[1., 1.]; 64],
            count: 0,
            index: 0.,
            increment: 0.,
        }
    }
}
impl Gesture {
    pub fn push(&mut self, pitch: f32, pressure: f32) {
        if self.count < self.values.len() {
            self.values[self.count] = [
                cents(pitch.clamp(-200., 200.)),
                (pressure / 100.).clamp(0., 1.4),
            ];
            self.count += 1;
        }
    }
    pub fn start(&mut self, elapsed: f32, duration: f32, rate: f32) {
        let span = self.count.saturating_sub(1) as f32;
        let per_second = span / (elapsed + duration).max(0.001);
        self.increment = per_second / rate;
        self.index = (elapsed * per_second).min(span);
    }
    pub fn present(&self) -> bool {
        self.count > 1
    }
    #[inline]
    pub fn tick(&mut self) -> (f32, f32) {
        if !self.present() {
            return (1., 1.);
        }
        let current = (self.index as usize).min(self.count - 2);
        let x = (self.index - current as f32).min(1.0);
        let a = self.values[current];
        let b = self.values[current + 1];
        self.index += self.increment;
        (a[0] + x * (b[0] - a[0]), a[1] + x * (b[1] - a[1]))
    }
}
