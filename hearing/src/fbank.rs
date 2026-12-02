//! Kaldi's log-mel filterbank ("fbank"), the features SenseVoice was trained on.
//!
//! The steps are those of Kaldi's `compute-fbank-feats` as `kaldi-native-fbank`
//! runs them for SenseVoice: 25 ms frames every 10 ms that stop at the last
//! whole frame (`snip_edges`), the frame's mean removed, pre-emphasis 0.97, a
//! Hamming window, zero-padded to 512 for the FFT, the power spectrum, 80
//! triangular filters on Kaldi's mel scale from 20 Hz to 8 kHz, and the natural
//! log floored at `f32::EPSILON`. Samples are scaled to 16-bit range first, as
//! SenseVoice expects. `tests/reference.rs` checks the result against
//! `kaldi-native-fbank`.

use std::sync::Arc;

use realfft::num_complex::Complex;
use realfft::{RealFftPlanner, RealToComplex};

use crate::SAMPLE_RATE;

/// Samples per frame (25 ms).
pub const FRAME_LENGTH: usize = 400;
/// Samples between frames (10 ms).
pub const FRAME_SHIFT: usize = 160;
/// Mel bands.
pub const N_MELS: usize = 80;

const PADDED: usize = 512;
const PREEMPHASIS: f32 = 0.97;
const LOW_HZ: f32 = 20.0;

/// Computes fbank features. Building one plans the FFT and the filters once.
pub struct Fbank {
    window: Vec<f32>,
    /// For each band, the first FFT bin it covers and its weights.
    filters: Vec<(usize, Vec<f32>)>,
    fft: Arc<dyn RealToComplex<f32>>,
}

impl Default for Fbank {
    fn default() -> Self {
        Self::new()
    }
}

impl Fbank {
    pub fn new() -> Self {
        Self {
            window: (0..FRAME_LENGTH)
                .map(|i| {
                    let a = 2.0 * std::f64::consts::PI / (FRAME_LENGTH - 1) as f64;
                    (0.54 - 0.46 * (a * i as f64).cos()) as f32
                })
                .collect(),
            filters: kaldi_mel_filters(),
            fft: RealFftPlanner::<f32>::new().plan_fft_forward(PADDED),
        }
    }

    /// The features of `audio` (16 kHz mono, -1 to 1): one row of [`N_MELS`]
    /// values per frame, row after row.
    pub fn compute(&self, audio: &[f32]) -> Vec<f32> {
        if audio.len() < FRAME_LENGTH {
            return Vec::new();
        }
        let frames = 1 + (audio.len() - FRAME_LENGTH) / FRAME_SHIFT;
        let mut out = Vec::with_capacity(frames * N_MELS);
        let mut input = self.fft.make_input_vec();
        let mut spectrum: Vec<Complex<f32>> = self.fft.make_output_vec();
        let mut scratch = self.fft.make_scratch_vec();
        let mut power = vec![0.0f32; PADDED / 2 + 1];

        for t in 0..frames {
            let frame = &audio[t * FRAME_SHIFT..t * FRAME_SHIFT + FRAME_LENGTH];
            input.fill(0.0);
            for (slot, &s) in input.iter_mut().zip(frame) {
                *slot = s * 32768.0;
            }
            let x = &mut input[..FRAME_LENGTH];
            let mean = x.iter().sum::<f32>() / FRAME_LENGTH as f32;
            for v in x.iter_mut() {
                *v -= mean;
            }
            for i in (1..FRAME_LENGTH).rev() {
                x[i] -= PREEMPHASIS * x[i - 1];
            }
            x[0] -= PREEMPHASIS * x[0];
            for (v, w) in x.iter_mut().zip(&self.window) {
                *v *= w;
            }
            self.fft
                .process_with_scratch(&mut input, &mut spectrum, &mut scratch)
                .expect("buffers come from the same plan");
            for (p, c) in power.iter_mut().zip(&spectrum) {
                *p = c.norm_sqr();
            }
            for (first, weights) in &self.filters {
                let energy: f32 = weights
                    .iter()
                    .zip(&power[*first..])
                    .map(|(w, p)| w * p)
                    .sum();
                out.push(energy.max(f32::EPSILON).ln());
            }
        }
        out
    }
}

fn mel(hz: f32) -> f32 {
    1127.0 * (1.0 + hz / 700.0).ln()
}

/// Kaldi's triangular filters: equal steps on its mel scale, weights computed
/// on the mel scale, over the first 256 FFT bins.
fn kaldi_mel_filters() -> Vec<(usize, Vec<f32>)> {
    let bins = PADDED / 2;
    let bin_width = SAMPLE_RATE as f32 / PADDED as f32;
    let (low, high) = (mel(LOW_HZ), mel(SAMPLE_RATE as f32 / 2.0));
    let delta = (high - low) / (N_MELS + 1) as f32;
    (0..N_MELS)
        .map(|band| {
            let left = low + band as f32 * delta;
            let centre = low + (band + 1) as f32 * delta;
            let right = low + (band + 2) as f32 * delta;
            let weights: Vec<f32> = (0..bins)
                .map(|i| {
                    let m = mel(bin_width * i as f32);
                    if m > left && m < right {
                        if m <= centre {
                            (m - left) / (centre - left)
                        } else {
                            (right - m) / (right - centre)
                        }
                    } else {
                        0.0
                    }
                })
                .collect();
            let first = weights.iter().position(|&w| w > 0.0).unwrap_or(0);
            let last = weights.iter().rposition(|&w| w > 0.0).unwrap_or(0);
            (first, weights[first..=last].to_vec())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_stop_at_the_last_whole_one() {
        let f = Fbank::new();
        assert!(f.compute(&[0.0; 399]).is_empty());
        assert_eq!(f.compute(&[0.0; 400]).len(), N_MELS);
        assert_eq!(f.compute(&[0.0; 16_000]).len(), 98 * N_MELS);
    }

    #[test]
    fn silence_is_the_floor() {
        let out = Fbank::new().compute(&[0.0; 800]);
        assert!(out.iter().all(|&v| v == f32::EPSILON.ln()));
    }

    #[test]
    fn every_band_has_weights() {
        for (band, (_, w)) in kaldi_mel_filters().iter().enumerate() {
            assert!(w.iter().any(|&v| v > 0.0), "band {band}");
        }
    }
}
