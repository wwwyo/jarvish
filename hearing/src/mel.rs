//! Whisper's log-mel spectrogram: 80 mel bands, a 25 ms window every 10 ms, at 16 kHz.
//!
//! The steps are Whisper's own (the same in OpenAI's Whisper, whisper.cpp and
//! Hugging Face's `WhisperFeatureExtractor`): a periodic Hann window of 400
//! samples, centred frames with reflected edges, the power spectrum, Slaney mel
//! filters from 0 to 8 kHz, `log10` floored at `1e-10`, the last frame dropped,
//! everything clamped to 8 below the loudest value and scaled by `(x + 4) / 4`.
//! Smart Turn was trained on these features, so they must match to the last
//! digit that matters; `tests/reference.rs` checks them against the Python
//! implementation.

use std::sync::Arc;

use realfft::num_complex::Complex;
use realfft::{RealFftPlanner, RealToComplex};

use crate::SAMPLE_RATE;

/// Samples per analysis window.
pub const N_FFT: usize = 400;
/// Samples between frames (10 ms).
pub const HOP_LENGTH: usize = 160;
/// Mel bands.
pub const N_MELS: usize = 80;

const N_BINS: usize = N_FFT / 2 + 1;
const MEL_FLOOR: f64 = 1e-10;
const NORM_VARIANCE_EPS: f64 = 1e-7;

/// Log-mel features, `N_MELS` rows of `frames` values each.
#[derive(Debug, Clone, PartialEq)]
pub struct LogMel {
    pub frames: usize,
    /// Row-major: band `m`, frame `t` is `data[m * frames + t]`.
    pub data: Vec<f32>,
}

impl LogMel {
    pub fn get(&self, band: usize, frame: usize) -> f32 {
        self.data[band * self.frames + frame]
    }
}

/// Computes Whisper's log-mel features. Building one plans the FFT and the filters once.
pub struct MelSpectrogram {
    window: Vec<f64>,
    /// `N_MELS` rows of `N_BINS` weights.
    filters: Vec<f64>,
    fft: Arc<dyn RealToComplex<f64>>,
}

impl Default for MelSpectrogram {
    fn default() -> Self {
        Self::new()
    }
}

impl MelSpectrogram {
    pub fn new() -> Self {
        let fft = RealFftPlanner::<f64>::new().plan_fft_forward(N_FFT);
        Self {
            window: periodic_hann(N_FFT),
            filters: slaney_mel_filters(N_BINS, N_MELS, 0.0, SAMPLE_RATE as f64 / 2.0),
            fft,
        }
    }

    /// The features of `audio` (16 kHz, mono, -1 to 1): `audio.len() / 160` frames.
    ///
    /// With `normalize`, the waveform is first brought to zero mean and unit
    /// variance, as `WhisperFeatureExtractor(do_normalize=True)` does; Smart Turn
    /// expects that.
    pub fn compute(&self, audio: &[f32], normalize: bool) -> LogMel {
        let mut x: Vec<f64> = audio.iter().map(|&s| f64::from(s)).collect();
        if normalize && !x.is_empty() {
            let n = x.len() as f64;
            let mean = x.iter().sum::<f64>() / n;
            let var = x.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / n;
            let scale = (var + NORM_VARIANCE_EPS).sqrt();
            // The reference normalizes in float32.
            for v in &mut x {
                *v = f64::from(((*v - mean) / scale) as f32);
            }
        }

        let padded = reflect_pad(&x, N_FFT / 2);
        // One frame per hop over the padded signal, less the trailing one.
        let total_frames = if padded.len() >= N_FFT {
            (padded.len() - N_FFT) / HOP_LENGTH + 1
        } else {
            0
        };
        let frames = total_frames.saturating_sub(1);

        let mut input = self.fft.make_input_vec();
        let mut spectrum: Vec<Complex<f64>> = self.fft.make_output_vec();
        let mut scratch = self.fft.make_scratch_vec();
        let mut power = vec![0.0f64; N_BINS];
        let mut log_spec = vec![0.0f64; N_MELS * frames];
        let mut max = f64::NEG_INFINITY;

        for t in 0..frames {
            let start = t * HOP_LENGTH;
            for (i, slot) in input.iter_mut().enumerate() {
                *slot = padded[start + i] * self.window[i];
            }
            self.fft
                .process_with_scratch(&mut input, &mut spectrum, &mut scratch)
                .expect("buffers come from the same plan");
            for (p, c) in power.iter_mut().zip(&spectrum) {
                *p = c.norm_sqr();
            }
            for m in 0..N_MELS {
                let row = &self.filters[m * N_BINS..(m + 1) * N_BINS];
                let energy: f64 = row.iter().zip(&power).map(|(w, p)| w * p).sum();
                let value = energy.max(MEL_FLOOR).log10();
                max = max.max(value);
                log_spec[m * frames + t] = value;
            }
        }

        let floor = max - 8.0;
        let data = log_spec
            .into_iter()
            .map(|v| ((v.max(floor) + 4.0) / 4.0) as f32)
            .collect();
        LogMel { frames, data }
    }
}

/// `np.hanning(n + 1)[:-1]`, the same as `torch.hann_window(n)`.
fn periodic_hann(n: usize) -> Vec<f64> {
    (0..n)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / n as f64).cos())
        .collect()
}

/// `np.pad(x, (pad, pad), mode="reflect")`: the edge sample is not repeated.
fn reflect_pad(x: &[f64], pad: usize) -> Vec<f64> {
    let n = x.len();
    if n == 0 {
        return vec![0.0; 2 * pad];
    }
    let at = |i: isize| -> f64 {
        // Reflect without repeating the edge, folding as often as needed.
        let period = if n > 1 { 2 * (n as isize - 1) } else { 1 };
        let mut j = i.rem_euclid(period);
        if j >= n as isize {
            j = period - j;
        }
        x[j as usize]
    };
    (0..n + 2 * pad)
        .map(|k| at(k as isize - pad as isize))
        .collect()
}

fn hz_to_mel_slaney(hz: f64) -> f64 {
    let min_log_hz = 1000.0;
    let min_log_mel = 15.0;
    let logstep = 27.0 / 6.4f64.ln();
    if hz >= min_log_hz {
        min_log_mel + (hz / min_log_hz).ln() * logstep
    } else {
        3.0 * hz / 200.0
    }
}

fn mel_to_hz_slaney(mel: f64) -> f64 {
    let min_log_hz = 1000.0;
    let min_log_mel = 15.0;
    let logstep = 6.4f64.ln() / 27.0;
    if mel >= min_log_mel {
        min_log_hz * (logstep * (mel - min_log_mel)).exp()
    } else {
        200.0 * mel / 3.0
    }
}

/// Triangular filters on the Slaney mel scale with Slaney area normalization,
/// as `librosa.filters.mel(norm="slaney")`; `n_mels` rows of `n_bins` weights.
fn slaney_mel_filters(n_bins: usize, n_mels: usize, f_min: f64, f_max: f64) -> Vec<f64> {
    let mel_min = hz_to_mel_slaney(f_min);
    let mel_max = hz_to_mel_slaney(f_max);
    let points: Vec<f64> = (0..n_mels + 2)
        .map(|i| mel_to_hz_slaney(mel_min + (mel_max - mel_min) * i as f64 / (n_mels + 1) as f64))
        .collect();
    let nyquist = (SAMPLE_RATE / 2) as f64;
    let fft_freqs: Vec<f64> = (0..n_bins)
        .map(|k| nyquist * k as f64 / (n_bins - 1) as f64)
        .collect();

    let mut filters = vec![0.0; n_mels * n_bins];
    for m in 0..n_mels {
        let (lower, centre, upper) = (points[m], points[m + 1], points[m + 2]);
        let enorm = 2.0 / (upper - lower);
        for (k, &f) in fft_freqs.iter().enumerate() {
            let down = (f - lower) / (centre - lower);
            let up = (upper - f) / (upper - centre);
            filters[m * n_bins + k] = down.min(up).max(0.0) * enorm;
        }
    }
    filters
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_follow_the_length() {
        let mel = MelSpectrogram::new();
        let out = mel.compute(&vec![0.0; SAMPLE_RATE * 8], true);
        assert_eq!(out.frames, 800);
        assert_eq!(out.data.len(), N_MELS * 800);
    }

    #[test]
    fn silence_is_flat() {
        let mel = MelSpectrogram::new();
        let out = mel.compute(&vec![0.0; 1600], false);
        // log10(1e-10) = -10, clamped to itself, then (x + 4) / 4.
        assert!(out.data.iter().all(|&v| (v - (-1.5)).abs() < 1e-6));
    }

    #[test]
    fn a_tone_lights_its_band() {
        let mel = MelSpectrogram::new();
        let tone: Vec<f32> = (0..SAMPLE_RATE)
            .map(|i| {
                (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / SAMPLE_RATE as f32).sin() * 0.5
            })
            .collect();
        let out = mel.compute(&tone, false);
        let mid = out.frames / 2;
        let loudest = (0..N_MELS)
            .max_by(|&a, &b| out.get(a, mid).total_cmp(&out.get(b, mid)))
            .unwrap();
        let centre_hz = mel_to_hz_slaney(
            hz_to_mel_slaney(0.0)
                + (hz_to_mel_slaney(8000.0) - hz_to_mel_slaney(0.0)) * (loudest + 1) as f64 / 81.0,
        );
        assert!(
            (centre_hz - 1000.0).abs() < 80.0,
            "loudest band centred at {centre_hz} Hz"
        );
    }

    #[test]
    fn reflect_matches_numpy() {
        let x = [1.0, 2.0, 3.0, 4.0];
        assert_eq!(
            reflect_pad(&x, 2),
            vec![3.0, 2.0, 1.0, 2.0, 3.0, 4.0, 3.0, 2.0]
        );
    }

    #[test]
    fn filters_are_slaney_normalized() {
        let f = slaney_mel_filters(N_BINS, N_MELS, 0.0, 8000.0);
        // Each filter's area (in Hz, bin spacing 40 Hz) is about 1 after normalization.
        for m in 0..N_MELS {
            let area: f64 = f[m * N_BINS..(m + 1) * N_BINS].iter().sum::<f64>() * 40.0;
            assert!(area > 0.5 && area < 1.5, "band {m} area {area}");
        }
    }
}
