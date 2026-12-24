//! A shared, damped feedback delay network for the piano soundboard.
//! The hammer knock excites the same modes as the string bank. The eight
//! paths give nearby notes a common body, including after key release.
use crate::simd::F4;
use crate::Sound;

// Shorter than every path, so a span never reads what it has just written.
const SPAN: usize = 32;

struct Path {
    data: Box<[f32]>,
    cursor: usize,
    reflect: f32,
}

impl Path {
    fn new(rate: f32, ms: f32) -> Self {
        let delay = (rate * ms * 0.001).round().max(SPAN as f32) as usize;
        let length = delay as f32 / rate;
        Self {
            data: vec![0.0; delay].into_boxed_slice(),
            cursor: 0,
            reflect: (-6.91 * length / 0.254).exp(),
        }
    }

    fn read(&self, out: &mut [f32]) {
        let ahead = (self.data.len() - self.cursor).min(out.len());
        let (first, rest) = out.split_at_mut(ahead);
        first.copy_from_slice(&self.data[self.cursor..][..ahead]);
        rest.copy_from_slice(&self.data[..rest.len()]);
    }

    fn write(&mut self, values: &[f32]) {
        let ahead = (self.data.len() - self.cursor).min(values.len());
        let (first, rest) = values.split_at(ahead);
        self.data[self.cursor..][..ahead].copy_from_slice(first);
        self.data[..rest.len()].copy_from_slice(rest);
        self.cursor = (self.cursor + values.len()) % self.data.len();
    }
}

pub struct Board {
    paths: [Path; 8],
    // One-pole losses of the reflections, four paths per register.
    low: [F4; 2],
    reflect: [F4; 2],
    damping: f32,
    resonance: crate::resonance::Sympathetic,
    grand: bool,
    mix: f32,
}
impl Board {
    pub fn new(rate: f32) -> Self {
        let paths =
            [2.48, 3.795, 4.27, 5.47, 6.11, 7.815, 9.295, 10.31].map(|ms| Path::new(rate, ms));
        let reflect = paths.each_ref().map(|p| p.reflect);
        Self {
            paths,
            low: [F4::splat(0.); 2],
            reflect: [F4::load(&reflect), F4::load(&reflect[4..])],
            damping: 1. - (-std::f32::consts::TAU * 6950. / rate).exp(),
            mix: 0.,
            resonance: crate::resonance::Sympathetic::new(rate),
            grand: false,
        }
    }

    pub fn select(&mut self, sound: Sound, length: f32) {
        self.grand = sound == Sound::Grand;
        if self.grand {
            self.resonance.set_release(length);
        }
        self.mix = match sound {
            Sound::Grand => 0.39,
            Sound::House => 0.16,
            s if s.within(Sound::Nylon, Sound::Timpani) => crate::plucked::board(s),
            _ => 0.,
        };
    }

    pub fn render(&mut self, left: &mut [f32], right: &mut [f32]) {
        if self.mix == 0. {
            return;
        }
        if self.grand {
            self.resonance.render(left, right);
        }
        for (left, right) in left.chunks_mut(SPAN).zip(right.chunks_mut(SPAN)) {
            self.reflect(left, right)
        }
    }

    fn reflect(&mut self, left: &mut [f32], right: &mut [f32]) {
        let count = left.len();
        let mut lines = [[0.; SPAN]; 8];
        for (path, line) in self.paths.iter().zip(&mut lines) {
            path.read(&mut line[..count]);
        }
        let damping = F4::splat(self.damping);
        for ((lines, low), reflect) in lines
            .chunks_exact_mut(4)
            .zip(&mut self.low)
            .zip(self.reflect)
        {
            for at in (0..count).step_by(4) {
                let mut frames =
                    F4::transpose([0, 1, 2, 3].map(|i: usize| F4::load(&lines[i][at..])));
                for frame in frames.iter_mut().take(count - at) {
                    *low = *low + damping * (*frame - *low);
                    *frame = *low * reflect;
                }
                for (line, x) in lines.iter_mut().zip(F4::transpose(frames)) {
                    x.store(&mut line[at..]);
                }
            }
        }
        let (mut dry_l, mut dry_r) = ([0.; SPAN], [0.; SPAN]);
        dry_l[..count].copy_from_slice(left);
        dry_r[..count].copy_from_slice(right);
        let (half, dry) = (F4::splat(0.5), F4::splat(0.18));
        let (mix, scale) = (F4::splat(self.mix), F4::splat(0.35355338));
        for at in (0..count).step_by(4) {
            let (l, r) = (F4::load(&dry_l[at..]), F4::load(&dry_r[at..]));
            let mut y = lines.each_ref().map(|line| F4::load(&line[at..]));
            // Orthogonal stereo taps and a normalised Hadamard reflection.
            let a = (y[0] + y[2] - y[4] - y[6]) * half;
            let b = (y[1] - y[3] + y[5] - y[7]) * half;
            for step in [1, 2, 4] {
                for block in y.chunks_exact_mut(2 * step) {
                    for i in 0..step {
                        let (x, z) = (block[i], block[i + step]);
                        block[i] = x + z;
                        block[i + step] = x - z;
                    }
                }
            }
            let (send_l, send_r) = (F4::splat(0.375) * l, F4::splat(0.375) * r);
            let send = |y: F4, x: F4| scale * y + x;
            let back = |y: F4, x: F4| scale * y - x;
            let next = [
                send(y[0], send_l),
                send(y[1], send_r),
                back(y[2], send_l),
                send(y[3], send_r),
                send(y[4], send_r),
                back(y[5], send_l),
                send(y[6], send_r),
                send(y[7], send_l),
            ];
            for (line, x) in lines.iter_mut().zip(next) {
                x.store(&mut line[at..]);
            }
            (l + mix * (a - dry * l)).store(&mut dry_l[at..]);
            (r + mix * (b - dry * r)).store(&mut dry_r[at..]);
        }
        for (path, line) in self.paths.iter_mut().zip(&lines) {
            path.write(&line[..count]);
        }
        left.copy_from_slice(&dry_l[..count]);
        right.copy_from_slice(&dry_r[..count]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn knock_is_stereo_stable_and_decays() {
        for rate in [44100., 48000., 96000.] {
            let mut board = Board::new(rate);
            board.select(Sound::House, 1.);
            let mut l = vec![0.; rate as usize];
            let mut r = l.clone();
            l[0] = 1.;
            r[0] = 1.;
            board.render(&mut l, &mut r);
            let at = (rate * 0.5) as usize;
            assert!(l[1..at]
                .iter()
                .zip(&r[1..at])
                .any(|(x, y)| (x - y).abs() > 0.01));
            assert!(l[at..].iter().chain(&r[at..]).all(|s| s.abs() < 0.00001));
        }
    }
}
