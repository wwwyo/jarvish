//! How loud the microphone is, from 0 (quiet) to 1 (loud).
//!
//! The level is the loudness of the last 0.4 s in LUFS (ITU-R BS.1770:
//! K-weighting, one 400 ms gating block, gated below -70 LUFS), mapped from
//! -110..-10 LUFS onto 0..1 and smoothed. The VAD needs it to ignore quiet
//! sounds the model calls speech, and the app can draw it.

use crate::SAMPLE_RATE;

/// Seconds of audio measured: one BS.1770 gating block.
pub const WINDOW_SECS: f64 = 0.4;
const ABSOLUTE_GATE_LUFS: f64 = -70.0;
const QUIETEST_LUFS: f64 = -110.0;
const LOUDEST_LUFS: f64 = -10.0;
/// Weight of the newest measurement against the running level.
pub const SMOOTHING: f32 = 0.2;

/// A second-order IIR filter, in transposed direct form II, starting from rest.
#[derive(Clone, Copy)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
}

impl Biquad {
    /// The two stages of BS.1770's K-weighting at `rate`, from the RBJ cookbook
    /// with the parameters pyloudnorm uses.
    fn k_weighting(rate: f64) -> [Biquad; 2] {
        // Stage 1: a high shelf, +4 dB above about 1.5 kHz (the head).
        let (g, q, fc) = (4.0f64, 1.0 / 2f64.sqrt(), 1500.0);
        let a = 10f64.powf(g / 40.0);
        let w0 = 2.0 * std::f64::consts::PI * fc / rate;
        let alpha = w0.sin() / (2.0 * q);
        let cos = w0.cos();
        let sqrt_a = a.sqrt();
        let b0 = a * ((a + 1.0) + (a - 1.0) * cos + 2.0 * sqrt_a * alpha);
        let b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos);
        let b2 = a * ((a + 1.0) + (a - 1.0) * cos - 2.0 * sqrt_a * alpha);
        let a0 = (a + 1.0) - (a - 1.0) * cos + 2.0 * sqrt_a * alpha;
        let a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos);
        let a2 = (a + 1.0) - (a - 1.0) * cos - 2.0 * sqrt_a * alpha;
        let shelf = Biquad {
            b: [b0 / a0, b1 / a0, b2 / a0],
            a: [a1 / a0, a2 / a0],
        };

        // Stage 2: a high pass at 38 Hz.
        let (q, fc) = (0.5f64, 38.0);
        let w0 = 2.0 * std::f64::consts::PI * fc / rate;
        let alpha = w0.sin() / (2.0 * q);
        let cos = w0.cos();
        let a0 = 1.0 + alpha;
        let pass = Biquad {
            b: [
                (1.0 + cos) / 2.0 / a0,
                -(1.0 + cos) / a0,
                (1.0 + cos) / 2.0 / a0,
            ],
            a: [-2.0 * cos / a0, (1.0 - alpha) / a0],
        };
        [shelf, pass]
    }

    fn filter(&self, x: &mut [f64]) {
        let (mut z1, mut z2) = (0.0, 0.0);
        for v in x.iter_mut() {
            let input = *v;
            let out = self.b[0] * input + z1;
            z1 = self.b[1] * input - self.a[0] * out + z2;
            z2 = self.b[2] * input - self.a[1] * out;
            *v = out;
        }
    }
}

/// The loudness of `samples` (one gating block at 16 kHz) as 0..1, unsmoothed.
pub fn level(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let mut x: Vec<f64> = samples.iter().map(|&s| f64::from(s)).collect();
    for stage in Biquad::k_weighting(SAMPLE_RATE as f64) {
        stage.filter(&mut x);
    }
    let mean_square = x.iter().map(|v| v * v).sum::<f64>() / x.len() as f64;
    let lufs = -0.691 + 10.0 * mean_square.log10();
    // One block: the relative gate (10 LU below the gated mean) always keeps it,
    // so only the absolute gate can drop it.
    if !lufs.is_finite() || lufs < ABSOLUTE_GATE_LUFS {
        return 0.0;
    }
    (((lufs - QUIETEST_LUFS) / (LOUDEST_LUFS - QUIETEST_LUFS)).clamp(0.0, 1.0)) as f32
}

/// The smoothed level of the last [`WINDOW_SECS`] of a stream.
#[derive(Debug, Clone)]
pub struct VolumeMeter {
    window: Vec<f32>,
    capacity: usize,
    smoothed: f32,
}

impl Default for VolumeMeter {
    fn default() -> Self {
        Self::new()
    }
}

impl VolumeMeter {
    pub fn new() -> Self {
        let capacity = (WINDOW_SECS * SAMPLE_RATE as f64) as usize;
        Self {
            window: Vec::with_capacity(capacity * 2),
            capacity,
            smoothed: 0.0,
        }
    }

    /// Adds audio and returns the new smoothed level. The level stays 0 until
    /// a whole window has been heard.
    pub fn update(&mut self, samples: &[f32]) -> f32 {
        self.window.extend_from_slice(samples);
        if self.window.len() > self.capacity {
            let extra = self.window.len() - self.capacity;
            self.window.drain(..extra);
        }
        let current = if self.window.len() == self.capacity {
            level(&self.window)
        } else {
            0.0
        };
        self.smoothed += SMOOTHING * (current - self.smoothed);
        self.smoothed
    }

    /// The last smoothed level.
    pub fn level(&self) -> f32 {
        self.smoothed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(amplitude: f32, hz: f32, len: usize) -> Vec<f32> {
        (0..len)
            .map(|i| {
                amplitude * (2.0 * std::f32::consts::PI * hz * i as f32 / SAMPLE_RATE as f32).sin()
            })
            .collect()
    }

    #[test]
    fn silence_is_zero() {
        assert_eq!(level(&vec![0.0; 6400]), 0.0);
    }

    #[test]
    fn louder_is_higher() {
        let soft = level(&tone(0.01, 440.0, 6400));
        let loud = level(&tone(0.5, 440.0, 6400));
        assert!(soft > 0.0 && loud > soft && loud <= 1.0, "{soft} {loud}");
    }

    #[test]
    fn a_full_scale_1khz_sine_is_about_minus_3_lufs() {
        // BS.1770's reference point: a 0 dBFS 1 kHz sine reads about -3.01 LUFS
        // (K-weighting adds a little at 1 kHz), so (−3 + 110) / 100 ≈ 1.07, clamped to 1.
        let half = level(&tone(0.5, 1000.0, 6400));
        // Half amplitude is 6 dB down: about -9 LUFS, so ≈ 1.0 still; a tenth is -23 LUFS.
        let tenth = level(&tone(0.1, 1000.0, 6400));
        assert!((half - 1.0).abs() < 0.02, "{half}");
        assert!((tenth - 0.87).abs() < 0.02, "{tenth}");
    }

    #[test]
    fn meter_waits_for_a_full_window_and_smooths() {
        let mut meter = VolumeMeter::new();
        assert_eq!(meter.update(&tone(0.5, 440.0, 512)), 0.0);
        let mut last = 0.0;
        for _ in 0..40 {
            last = meter.update(&tone(0.5, 440.0, 512));
        }
        assert!(last > 0.9, "{last}");
    }
}
