//! Silero VAD and Smart Turn v3.2 on ONNX Runtime.
//!
//! ONNX Runtime is loaded at run time from a library file (`libonnxruntime.dylib`
//! on a Mac), so an app can ship the one it was tested with next to its binary;
//! [`load_runtime`] takes its path. With the `coreml` feature, the models can
//! run on Core ML through `Provider::CoreMl` (the runtime library must be built
//! with Core ML, as Microsoft's macOS builds are).
//!
//! The models are not part of this crate. Silero VAD is MIT-licensed (Silero
//! Team); Smart Turn is BSD-2-Clause (Daily). See `NOTICE.md`.

use std::path::Path;
use std::sync::OnceLock;

use ort::environment::Environment;
use ort::session::Session;
use ort::session::builder::GraphOptimizationLevel;
use ort::value::Tensor;

use crate::mel::{MelSpectrogram, N_MELS};
use crate::turn::TurnModel;
use crate::vad::{SpeechModel, WINDOW};
use crate::{Error, SAMPLE_RATE};

impl From<ort::Error> for Error {
    fn from(e: ort::Error) -> Self {
        Error(format!("ONNX Runtime: {e}"))
    }
}

static RUNTIME: OnceLock<Result<Environment, String>> = OnceLock::new();

/// Loads ONNX Runtime from `library` once per process. Later calls return the
/// first call's result, whatever path they give.
pub fn load_runtime(library: impl AsRef<Path>) -> Result<(), Error> {
    let path = library.as_ref().to_path_buf();
    RUNTIME
        .get_or_init(|| {
            ort::init_from(&path)
                .map_err(|e| e.to_string())?
                .with_name("hearing")
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map(|_| ())
        .map_err(|e| Error(format!("cannot load ONNX Runtime: {e}")))
}

/// The environment [`load_runtime`] made, for other models in the process to run on (ONNX Runtime has one per
/// process). `None` until it has loaded.
pub fn environment() -> Option<Environment> {
    RUNTIME.get()?.as_ref().ok().cloned()
}

/// Where a model runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Provider {
    /// The CPU, which is enough for both models (a few ms each).
    #[default]
    Cpu,
    /// Core ML (macOS): the Neural Engine or the GPU where it helps. Falls back
    /// to the CPU for parts Core ML cannot run.
    #[cfg(feature = "coreml")]
    CoreMl,
}

pub(crate) fn session(model: &Path, provider: Provider, threads: usize) -> Result<Session, Error> {
    let Some(Ok(environment)) = RUNTIME.get() else {
        return Err(Error::new(
            "load ONNX Runtime first (hearing::onnx::load_runtime)",
        ));
    };
    let mut builder = Session::builder(environment)?
        .with_optimization_level(GraphOptimizationLevel::All)
        .map_err(ort::Error::from)?
        .with_inter_threads(1)
        .map_err(ort::Error::from)?
        .with_intra_threads(threads)
        .map_err(ort::Error::from)?;
    if int8_kernels_saturate() {
        builder = builder.with_quant_qdq(false).map_err(ort::Error::from)?;
    }
    match provider {
        Provider::Cpu => {}
        #[cfg(feature = "coreml")]
        Provider::CoreMl => {
            builder = builder
                .with_execution_providers([ort::ep::CoreML::default().build().error_on_failure()])
                .map_err(ort::Error::from)?;
        }
    }
    builder
        .commit_from_file(model)
        .map_err(|e| Error(format!("cannot load the model {}: {e}", model.display())))
}

/// Whether ONNX Runtime's fused int8 kernels would round this CPU's answers
/// off. On x86 without VNNI they multiply with `VPMADDUBSW`, whose 16-bit sums
/// saturate for int8 weights that use the whole range, as Smart Turn's do: there
/// the model gives the same answer for very different audio. The models are
/// then run with their int8 layers unfused (dequantized to float), which agrees
/// with VNNI and Apple silicon to within the model's own rounding.
fn int8_kernels_saturate() -> bool {
    #[cfg(target_arch = "x86_64")]
    {
        !(std::arch::is_x86_feature_detected!("avx512vnni")
            || std::arch::is_x86_feature_detected!("avxvnni"))
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        false
    }
}

/// Silero VAD (v5, 16 kHz): 512 samples at a time, with the last 64 samples of
/// the previous window and the recurrent state carried over.
pub struct SileroVad {
    session: Session,
    state: Vec<f32>,
    context: Vec<f32>,
}

const SILERO_CONTEXT: usize = 64;
const SILERO_STATE: usize = 2 * 128;

impl SileroVad {
    pub fn new(model: impl AsRef<Path>, provider: Provider) -> Result<Self, Error> {
        Ok(Self {
            session: session(model.as_ref(), provider, 1)?,
            state: vec![0.0; SILERO_STATE],
            context: vec![0.0; SILERO_CONTEXT],
        })
    }
}

impl SpeechModel for SileroVad {
    fn probability(&mut self, window: &[f32]) -> Result<f32, Error> {
        if window.len() != WINDOW {
            return Err(Error(format!(
                "Silero VAD takes {WINDOW} samples, not {}",
                window.len()
            )));
        }
        let mut input = Vec::with_capacity(SILERO_CONTEXT + WINDOW);
        input.extend_from_slice(&self.context);
        input.extend_from_slice(window);
        self.context
            .copy_from_slice(&window[WINDOW - SILERO_CONTEXT..]);

        let outputs = self.session.run(ort::inputs![
            "input" => Tensor::from_array(([1usize, SILERO_CONTEXT + WINDOW], input))?,
            "state" => Tensor::from_array(([2usize, 1, 128], self.state.clone()))?,
            "sr" => Tensor::from_array(((), vec![SAMPLE_RATE as i64]))?,
        ])?;
        let (_, probability) = outputs["output"].try_extract_tensor::<f32>()?;
        let probability = probability[0];
        let (_, state) = outputs["stateN"].try_extract_tensor::<f32>()?;
        self.state.copy_from_slice(state);
        Ok(probability)
    }

    fn reset(&mut self) {
        self.state.fill(0.0);
        self.context.fill(0.0);
    }
}

/// Smart Turn v3.2: Whisper features of the last 8 s, left-padded with
/// silence, to the probability that the turn is finished.
pub struct SmartTurn {
    session: Session,
    mel: MelSpectrogram,
}

/// Seconds Smart Turn looks at.
pub const SMART_TURN_SECS: usize = 8;

impl SmartTurn {
    pub fn new(model: impl AsRef<Path>, provider: Provider) -> Result<Self, Error> {
        Ok(Self {
            session: session(model.as_ref(), provider, 1)?,
            mel: MelSpectrogram::new(),
        })
    }

    /// The features Smart Turn is given for `audio`: the last 8 s, padded at the front.
    pub fn features(&self, audio: &[f32]) -> Vec<f32> {
        self.mel
            .compute(&last_seconds(audio, SMART_TURN_SECS), true)
            .data
    }
}

/// The last `seconds` of `audio`, with silence before it if it is shorter.
pub fn last_seconds(audio: &[f32], seconds: usize) -> Vec<f32> {
    let n = seconds * SAMPLE_RATE;
    if audio.len() >= n {
        audio[audio.len() - n..].to_vec()
    } else {
        let mut out = vec![0.0; n - audio.len()];
        out.extend_from_slice(audio);
        out
    }
}

impl TurnModel for SmartTurn {
    fn probability(&mut self, audio: &[f32]) -> Result<f32, Error> {
        let features = self.features(audio);
        let frames = features.len() / N_MELS;
        let outputs = self.session.run(ort::inputs![
            "input_features" => Tensor::from_array(([1usize, N_MELS, frames], features))?,
        ])?;
        // The model ends in a sigmoid: this is already a probability.
        let (_, probability) = outputs[0].try_extract_tensor::<f32>()?;
        Ok(probability[0])
    }
}
