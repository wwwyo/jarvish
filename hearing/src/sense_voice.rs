//! Transcription with SenseVoice Small on ONNX Runtime (Chinese, English,
//! Japanese, Korean and Cantonese).
//!
//! The model is the ONNX export by the sherpa-onnx project: `model.int8.onnx`
//! (or `model.onnx`) and `tokens.txt`. Its metadata carries what the model needs
//! besides the audio: the feature normalization, how frames are stacked, and
//! the ids of the languages. Steps: [`crate::fbank`] features, 7 frames
//! stacked every 6 ("low frame rate"), normalized, then the model and a greedy
//! CTC decode. The first four tokens are tags (language, emotion, event, text
//! normalization) and are dropped. SenseVoice takes no vocabulary.
//!
//! SenseVoice is licensed by FunAudioLLM (Alibaba); see `NOTICE.md`.

use std::collections::HashMap;
use std::path::Path;

use ort::session::Session;
use ort::value::Tensor;

use crate::Error;
use crate::fbank::{Fbank, N_MELS};
use crate::onnx::{Provider, session};
use crate::transcribe::Transcribe;

use crate::SENSE_VOICE_LANGUAGES as LANGUAGES;

/// SenseVoice tags the start of each result with this many tokens.
const TAGS: usize = 4;

pub struct SenseVoice {
    session: Session,
    fbank: Fbank,
    tokens: Vec<String>,
    window_size: usize,
    window_shift: usize,
    neg_mean: Vec<f32>,
    inv_stddev: Vec<f32>,
    language_ids: HashMap<String, i32>,
    without_itn: i32,
    blank: usize,
    language: String,
}

fn number<T: std::str::FromStr>(meta: &HashMap<String, String>, key: &str) -> Result<T, Error> {
    meta.get(key)
        .and_then(|v| v.trim().parse().ok())
        .ok_or_else(|| Error(format!("the SenseVoice model has no usable {key:?}")))
}

fn numbers(meta: &HashMap<String, String>, key: &str) -> Result<Vec<f32>, Error> {
    meta.get(key)
        .ok_or_else(|| Error(format!("the SenseVoice model has no {key:?}")))?
        .split(',')
        .map(|v| {
            v.trim()
                .parse()
                .map_err(|_| Error(format!("the SenseVoice model's {key:?} is not numbers")))
        })
        .collect()
}

/// `tokens.txt`: one `symbol id` per line.
pub fn read_tokens(text: &str) -> Result<Vec<String>, Error> {
    let mut pairs = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let (symbol, id) = line
            .rsplit_once(' ')
            .ok_or_else(|| Error(format!("bad line in tokens.txt: {line:?}")))?;
        let id: usize = id
            .trim()
            .parse()
            .map_err(|_| Error(format!("bad id in tokens.txt: {line:?}")))?;
        pairs.push((id, symbol.to_string()));
    }
    let mut tokens = vec![String::new(); pairs.iter().map(|(id, _)| id + 1).max().unwrap_or(0)];
    for (id, symbol) in pairs {
        tokens[id] = symbol;
    }
    Ok(tokens)
}

impl SenseVoice {
    /// Loads `model` (`model.int8.onnx`) and `tokens` (`tokens.txt`), to
    /// transcribe `language`. Needs [`crate::onnx::load_runtime`] first.
    pub fn new(
        model: impl AsRef<Path>,
        tokens: impl AsRef<Path>,
        language: &str,
        provider: Provider,
    ) -> Result<Self, Error> {
        let session = session(model.as_ref(), provider, 4)?;
        let meta = {
            let m = session.metadata()?;
            let mut map = HashMap::new();
            for key in m.custom_keys()? {
                if let Some(value) = m.custom(&key) {
                    map.insert(key, value);
                }
            }
            map
        };
        let tokens = std::fs::read_to_string(tokens.as_ref())
            .map_err(|e| Error(format!("cannot read {}: {e}", tokens.as_ref().display())))?;
        let tokens = read_tokens(&tokens)?;
        let mut language_ids = HashMap::new();
        for code in LANGUAGES {
            language_ids.insert(code.to_string(), number(&meta, &format!("lang_{code}"))?);
        }
        let normalize: i32 = number(&meta, "normalize_samples")?;
        if normalize != 0 {
            return Err(Error::new("this SenseVoice export expects other samples"));
        }
        let mut model = Self {
            session,
            fbank: Fbank::new(),
            tokens,
            window_size: number(&meta, "lfr_window_size")?,
            window_shift: number(&meta, "lfr_window_shift")?,
            neg_mean: numbers(&meta, "neg_mean")?,
            inv_stddev: numbers(&meta, "inv_stddev")?,
            language_ids,
            without_itn: number(&meta, "without_itn")?,
            blank: meta
                .get("blank_id")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0),
            language: String::new(),
        };
        if model.neg_mean.len() != N_MELS * model.window_size
            || model.inv_stddev.len() != model.neg_mean.len()
        {
            return Err(Error::new(
                "the SenseVoice model's normalization does not fit its features",
            ));
        }
        model.set_language(language)?;
        Ok(model)
    }

    /// The features the model is given: stacked, normalized, one row per output frame.
    pub fn features(&self, audio: &[f32]) -> (Vec<f32>, usize) {
        let frames = self.fbank.compute(audio);
        let mut x = low_frame_rate(&frames, N_MELS, self.window_size, self.window_shift);
        let dim = self.neg_mean.len();
        for row in x.chunks_mut(dim) {
            for ((v, m), s) in row.iter_mut().zip(&self.neg_mean).zip(&self.inv_stddev) {
                *v = (*v + m) * s;
            }
        }
        let rows = x.len() / dim;
        (x, rows)
    }
}

/// Stacks `size` frames around every `shift`-th one, repeating the first frame
/// before the start and the last one past the end, as sherpa-onnx does.
pub fn low_frame_rate(input: &[f32], dim: usize, size: usize, shift: usize) -> Vec<f32> {
    if input.is_empty() {
        return Vec::new();
    }
    let frames = input.len() / dim;
    let out_frames = 1 + (frames - 1) / shift;
    let left = (size - 1) / 2;
    let mut out = Vec::with_capacity(out_frames * size * dim);
    for i in 0..out_frames {
        let centre = i * shift;
        for j in 0..size {
            let frame = (centre + j).saturating_sub(left).min(frames - 1);
            out.extend_from_slice(&input[frame * dim..(frame + 1) * dim]);
        }
    }
    out
}

impl Transcribe for SenseVoice {
    fn transcribe(&mut self, audio: &[f32], _vocabulary: &str) -> Result<String, Error> {
        let (x, rows) = self.features(audio);
        if rows == 0 {
            return Ok(String::new());
        }
        let dim = self.neg_mean.len();
        let language = self.language_ids[&self.language];
        let outputs = self.session.run(ort::inputs![
            "x" => Tensor::from_array(([1usize, rows, dim], x))?,
            "x_length" => Tensor::from_array(([1usize], vec![rows as i32]))?,
            "language" => Tensor::from_array(([1usize], vec![language]))?,
            "text_norm" => Tensor::from_array(([1usize], vec![self.without_itn]))?,
        ])?;
        let (shape, logits) = outputs[0].try_extract_tensor::<f32>()?;
        let vocab = shape[2] as usize;
        let frames = (rows + TAGS).min(shape[1] as usize);

        let mut ids = Vec::new();
        let mut previous = usize::MAX;
        for t in 0..frames {
            let row = &logits[t * vocab..(t + 1) * vocab];
            let best = row
                .iter()
                .enumerate()
                .max_by(|a, b| a.1.total_cmp(b.1))
                .map(|(i, _)| i)
                .unwrap_or(self.blank);
            if best != self.blank && best != previous {
                ids.push(best);
            }
            previous = best;
        }
        let text: String = ids
            .iter()
            .skip(TAGS)
            .filter_map(|&id| self.tokens.get(id))
            .map(|s| s.replace('\u{2581}', " "))
            .collect();
        Ok(text.trim().to_string())
    }

    fn set_language(&mut self, language: &str) -> Result<(), Error> {
        if !self.language_ids.contains_key(language) {
            return Err(Error(format!(
                "SenseVoice does not know the language {language:?} (it knows {})",
                LANGUAGES.join(", ")
            )));
        }
        self.language = language.into();
        Ok(())
    }

    fn language(&self) -> &str {
        &self.language
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stacking_repeats_the_edges() {
        // Five one-number frames, stacks of three every two.
        let out = low_frame_rate(&[1.0, 2.0, 3.0, 4.0, 5.0], 1, 3, 2);
        assert_eq!(out, vec![1.0, 1.0, 2.0, 2.0, 3.0, 4.0, 4.0, 5.0, 5.0]);
    }

    #[test]
    fn tokens_are_read_by_id() {
        let t = read_tokens("<blk> 0\n\u{2581}hi 2\n<s> 1\n").unwrap();
        assert_eq!(t, vec!["<blk>", "<s>", "\u{2581}hi"]);
    }
}
