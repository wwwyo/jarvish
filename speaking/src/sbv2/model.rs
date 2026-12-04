//! The two models on ONNX Runtime: BERT, which gives every character of the text features of its meaning, and a
//! voice, which turns phonemes, pitches and those features into sound.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use base64::Engine as _;
use ort::environment::Environment;
use ort::session::Session;
use ort::session::builder::GraphOptimizationLevel;
use ort::value::{DynValue, Tensor};

use super::text::Input;
use crate::Error;

impl From<ort::Error> for Error {
    fn from(e: ort::Error) -> Self {
        Error(format!("ONNX Runtime: {e}"))
    }
}

fn session(environment: &Environment, model: &Path) -> Result<Session, Error> {
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get().min(8));
    Session::builder(environment)?
        .with_optimization_level(GraphOptimizationLevel::All)
        .map_err(ort::Error::from)?
        .with_intra_threads(threads)
        .map_err(ort::Error::from)?
        .commit_from_file(model)
        .map_err(|e| Error(format!("cannot load {}: {e}", model.display())))
}

/// Floats out of a model, whether it gives them in single or half precision.
fn floats(value: &DynValue) -> Result<(Vec<usize>, Vec<f32>), Error> {
    if let Ok((shape, data)) = value.try_extract_tensor::<f32>() {
        return Ok((shape.iter().map(|d| *d as usize).collect(), data.to_vec()));
    }
    let (shape, data) = value.try_extract_tensor::<half::f16>()?;
    Ok((
        shape.iter().map(|d| *d as usize).collect(),
        data.iter().map(|h| h.to_f32()).collect(),
    ))
}

/// DeBERTa v2 (Japanese, a token a character), as Style-Bert-VITS2 uses it.
pub struct Bert {
    session: Session,
    vocabulary: HashMap<char, i64>,
    unknown: i64,
    start: i64,
    end: i64,
}

impl Bert {
    pub fn new(environment: &Environment, model: &Path, vocabulary: &Path) -> Result<Self, Error> {
        let words = fs::read_to_string(vocabulary)
            .map_err(|e| Error(format!("cannot read {}: {e}", vocabulary.display())))?;
        let (map, special) = read_vocabulary(&words);
        let token = |name: &str| {
            special
                .get(name)
                .copied()
                .ok_or_else(|| Error(format!("BERT's vocabulary has no {name}")))
        };
        Ok(Self {
            unknown: token("[UNK]")?,
            start: token("[CLS]")?,
            end: token("[SEP]")?,
            vocabulary: map,
            session: session(environment, model)?,
        })
    }

    /// The tokens of `text`: one a character, between the start and end tokens.
    pub fn tokens(&self, text: &str) -> Vec<i64> {
        tokens(&self.vocabulary, self.unknown, self.start, self.end, text)
    }

    /// The features of each token of `text`, `hidden` floats a token.
    pub fn features(&mut self, text: &str) -> Result<(usize, Vec<f32>), Error> {
        let ids = self.tokens(text);
        let n = ids.len();
        let outputs = self.session.run(ort::inputs![
            "input_ids" => Tensor::from_array(([1usize, n], ids))?,
            "attention_mask" => Tensor::from_array(([1usize, n], vec![1i64; n]))?,
        ])?;
        let (shape, data) = floats(&outputs[0])?;
        let hidden = shape.last().copied().unwrap_or(0);
        if hidden == 0 || data.len() != n * hidden {
            return Err(Error(format!("BERT gave {shape:?} for {n} tokens")));
        }
        Ok((hidden, data))
    }
}

/// The vocabulary a token a line (its id the line's number): characters, and the special tokens by name.
fn read_vocabulary(words: &str) -> (HashMap<char, i64>, HashMap<String, i64>) {
    let mut map = HashMap::new();
    let mut special = HashMap::new();
    for (id, word) in words.lines().enumerate() {
        let mut chars = word.chars();
        match (chars.next(), chars.next()) {
            (Some(c), None) => {
                map.entry(c).or_insert(id as i64);
            }
            _ if word.starts_with('[') && word.ends_with(']') => {
                special.insert(word.to_string(), id as i64);
            }
            _ => {}
        }
    }
    (map, special)
}

fn tokens(
    vocabulary: &HashMap<char, i64>,
    unknown: i64,
    start: i64,
    end: i64,
    text: &str,
) -> Vec<i64> {
    let mut ids = vec![start];
    ids.extend(
        text.chars()
            .map(|c| *vocabulary.get(&c).unwrap_or(&unknown)),
    );
    ids.push(end);
    ids
}

/// The features laid over the phonemes: each token's features repeated for each of its phonemes, as `hidden` rows
/// of a feature each phoneme (the model's layout).
pub fn over_phonemes(hidden: usize, features: &[f32], per_token: &[usize]) -> Vec<f32> {
    let phonemes: usize = per_token.iter().sum();
    let mut out = vec![0.0; hidden * phonemes];
    let mut at = 0;
    for (token, &count) in per_token.iter().enumerate() {
        let row = &features[token * hidden..(token + 1) * hidden];
        for _ in 0..count {
            for (h, value) in row.iter().enumerate() {
                out[h * phonemes + at] = *value;
            }
            at += 1;
        }
    }
    out
}

/// A Style-Bert-VITS2 voice from an AIVMX file: the model, with its styles and settings inside.
pub struct Voice {
    session: Session,
    /// A row a style, the first the average (the plain voice).
    styles: Vec<Vec<f32>>,
    pub sample_rate: u32,
    speaker: i64,
}

/// How the voice reads, as Style-Bert-VITS2 reads by default.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Reading {
    pub sdp_ratio: f32,
    pub noise: f32,
    pub noise_w: f32,
    /// Above 1 is slower.
    pub length: f32,
}

impl Default for Reading {
    fn default() -> Self {
        Self {
            sdp_ratio: 0.2,
            noise: 0.6,
            noise_w: 0.8,
            length: 1.0,
        }
    }
}

impl Voice {
    pub fn new(environment: &Environment, file: &Path) -> Result<Self, Error> {
        let session = session(environment, file)?;
        let (styles, sample_rate, speaker) = {
            let metadata = session.metadata()?;
            let styles = metadata
                .custom("aivm_style_vectors")
                .ok_or_else(|| Error::new("the voice file has no styles (not AIVMX)"))?;
            let styles = base64::engine::general_purpose::STANDARD
                .decode(styles.trim())
                .map_err(|e| Error(format!("the voice's styles are not base64: {e}")))?;
            let styles = read_npy(&styles)?;
            let settings = metadata
                .custom("aivm_hyper_parameters")
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
            let sample_rate = settings
                .as_ref()
                .and_then(|s| s["data"]["sampling_rate"].as_u64())
                .unwrap_or(44_100) as u32;
            let manifest = metadata
                .custom("aivm_manifest")
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
            let speaker = manifest
                .as_ref()
                .and_then(|m| m["speakers"][0]["local_id"].as_i64())
                .unwrap_or(0);
            (styles, sample_rate, speaker)
        };
        if styles.is_empty() {
            return Err(Error::new("the voice file has no styles"));
        }
        Ok(Self {
            session,
            styles,
            sample_rate,
            speaker,
        })
    }

    /// The sound of `input`, given BERT's features laid over its phonemes ([`over_phonemes`]).
    pub fn speak(
        &mut self,
        input: &Input,
        bert: Vec<f32>,
        reading: Reading,
    ) -> Result<Vec<f32>, Error> {
        let n = input.phonemes.len();
        let style = self.styles[0].clone();
        let hidden = bert.len() / n.max(1);
        let scalar = |v: f32| Tensor::from_array(([1usize], vec![v]));
        let outputs = self.session.run(ort::inputs![
            "x_tst" => Tensor::from_array(([1usize, n], input.phonemes.clone()))?,
            "x_tst_lengths" => Tensor::from_array(([1usize], vec![n as i64]))?,
            "sid" => Tensor::from_array(([1usize], vec![self.speaker]))?,
            "tones" => Tensor::from_array(([1usize, n], input.tones.clone()))?,
            "language" => Tensor::from_array(([1usize, n], input.languages.clone()))?,
            "bert" => Tensor::from_array(([1usize, hidden, n], bert))?,
            "style_vec" => Tensor::from_array(([1usize, style.len()], style))?,
            "sdp_ratio" => scalar(reading.sdp_ratio)?,
            "length_scale" => scalar(reading.length)?,
            "noise_scale" => scalar(reading.noise)?,
            "noise_scale_w" => scalar(reading.noise_w)?,
        ])?;
        let (_, audio) = floats(&outputs[0])?;
        Ok(audio)
    }
}

/// A two-dimensional float32 array from a NumPy `.npy` file, a row at a time.
pub fn read_npy(bytes: &[u8]) -> Result<Vec<Vec<f32>>, Error> {
    let bad = |why: &str| Error(format!("the voice's styles cannot be read: {why}"));
    if bytes.len() < 10 || &bytes[..6] != b"\x93NUMPY" {
        return Err(bad("not a .npy file"));
    }
    let (header_len, start) = match bytes[6] {
        1 => (u16::from_le_bytes([bytes[8], bytes[9]]) as usize, 10),
        2 | 3 if bytes.len() >= 12 => (
            u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize,
            12,
        ),
        _ => return Err(bad("unknown version")),
    };
    let header = bytes
        .get(start..start + header_len)
        .and_then(|h| std::str::from_utf8(h).ok())
        .ok_or_else(|| bad("bad header"))?;
    if !header.contains("'<f4'") {
        return Err(bad("not little-endian float32"));
    }
    let fortran = header.contains("'fortran_order': True");
    let shape: Vec<usize> = header
        .split("'shape':")
        .nth(1)
        .and_then(|s| s.split(')').next())
        .map(|s| {
            s.trim_start()
                .trim_start_matches('(')
                .split(',')
                .filter_map(|d| d.trim().parse().ok())
                .collect()
        })
        .unwrap_or_default();
    let [rows, cols] = shape[..] else {
        return Err(bad("not two-dimensional"));
    };
    let data = &bytes[start + header_len..];
    if data.len() < rows * cols * 4 {
        return Err(bad("too short"));
    }
    let at = |i: usize| {
        f32::from_le_bytes([
            data[4 * i],
            data[4 * i + 1],
            data[4 * i + 2],
            data[4 * i + 3],
        ])
    };
    Ok((0..rows)
        .map(|r| {
            (0..cols)
                .map(|c| at(if fortran { c * rows + r } else { r * cols + c }))
                .collect()
        })
        .collect())
}

/// Sound as a 16-bit mono WAV file.
pub fn wav(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for s in samples {
        let v = (s.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn characters_become_tokens() {
        let (map, special) = read_vocabulary("[PAD]\n[CLS]\n[SEP]\n[UNK]\nあ\nい\n##う\n");
        assert_eq!(special["[CLS]"], 1);
        assert_eq!(tokens(&map, 3, 1, 2, "あいう"), vec![1, 4, 5, 3, 2]);
    }

    #[test]
    fn features_are_laid_over_phonemes() {
        // Two tokens of two features; the first has one phoneme, the second two.
        let out = over_phonemes(2, &[1.0, 2.0, 3.0, 4.0], &[1, 2]);
        assert_eq!(out, vec![1.0, 3.0, 3.0, 2.0, 4.0, 4.0]);
    }

    fn npy(header: &str, values: &[f32]) -> Vec<u8> {
        let mut header = header.to_string();
        while !(10 + header.len() + 1).is_multiple_of(64) {
            header.push(' ');
        }
        header.push('\n');
        let mut out = b"\x93NUMPY\x01\x00".to_vec();
        out.extend_from_slice(&(header.len() as u16).to_le_bytes());
        out.extend_from_slice(header.as_bytes());
        for v in values {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }

    #[test]
    fn styles_are_read_from_npy() {
        let c = npy(
            "{'descr': '<f4', 'fortran_order': False, 'shape': (2, 3), }",
            &[1., 2., 3., 4., 5., 6.],
        );
        assert_eq!(
            read_npy(&c).unwrap(),
            vec![vec![1., 2., 3.], vec![4., 5., 6.]]
        );
        let f = npy(
            "{'descr': '<f4', 'fortran_order': True, 'shape': (2, 3), }",
            &[1., 4., 2., 5., 3., 6.],
        );
        assert_eq!(
            read_npy(&f).unwrap(),
            vec![vec![1., 2., 3.], vec![4., 5., 6.]]
        );
        assert!(read_npy(b"nonsense").is_err());
        let wide = npy(
            "{'descr': '<f8', 'fortran_order': False, 'shape': (1, 1), }",
            &[1., 2.],
        );
        assert!(read_npy(&wide).is_err());
    }

    #[test]
    fn sound_is_written_as_wav() {
        let file = wav(&[0.0, 1.0, -1.0], 44_100);
        assert_eq!(&file[..4], b"RIFF");
        assert_eq!(file.len(), 44 + 6);
        assert_eq!(u32::from_le_bytes(file[24..28].try_into().unwrap()), 44_100);
        assert_eq!(i16::from_le_bytes([file[46], file[47]]), i16::MAX);
    }
}
