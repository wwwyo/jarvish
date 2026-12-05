//! The whole hearing: VAD, then the turn model, with barge-in judged while Jarvis talks.
//!
//! Feed it the microphone (16 kHz mono, any chunk size) and tell it when
//! Jarvis's voice starts and stops; it answers with [`Event`]s.

use crate::barge_in::{BargeIn, Verdict};
use crate::turn::{TurnDetector, TurnEnd, TurnStep};
use crate::vad::{Vad, VadState, WINDOW};
use crate::{Error, SAMPLE_RATE};

/// What the listener heard.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// The owner started talking.
    Started,
    /// The owner stopped talking; the turn may go on.
    Stopped,
    /// Talk between two pauses, ended by the [`Event::Stopped`] before it:
    /// transcribe it now, so its words can show while the turn goes on, as
    /// Pipecat's segmented speech-to-text does. A turn's phrases, with its
    /// [`TurnEnd::rest`], are all of it. Talk over Jarvis comes as a phrase
    /// only once it is known not to be a backchannel.
    Phrase { audio: Vec<f32> },
    /// Stop Jarvis's voice now: the owner is cutting in.
    Interrupt,
    /// The owner talked over Jarvis only to show they are listening: keep
    /// reading, and do not send what they said.
    Backchannel,
    /// Transcribe this short utterance and pass its words to [`Listener::words`]
    /// with the same `id`; until then nothing about it is decided.
    NeedWords { id: u64, audio: Vec<f32> },
    /// The turn model was asked about a pause and does not think the turn is
    /// over: it stays open. Nothing to do but keep a note of it.
    Unfinished { probability: f32, silence_secs: f32 },
    /// The owner finished their turn: transcribe it and send it to Jarvis.
    TurnEnded(TurnEnd),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Barge {
    /// Not talking over Jarvis.
    None,
    /// Talking over Jarvis, not decided yet.
    Judging { speech_ms: u32 },
    /// Decided: it stopped Jarvis, and the turn is an ordinary one.
    Interrupted,
    /// Waiting for the words of utterance `id`.
    AwaitingWords { id: u64, speech_ms: u32 },
}

pub struct Listener {
    vad: Vad,
    turn: TurnDetector,
    judge: Box<dyn BargeIn>,
    jarvis_speaking: bool,
    talking: bool,
    barge: Barge,
    next_id: u64,
    /// A turn that ended while its words were still awaited.
    held: Option<TurnEnd>,
}

const WINDOW_MS: u32 = (WINDOW * 1000 / SAMPLE_RATE) as u32;

impl Listener {
    pub fn new(vad: Vad, mut turn: TurnDetector, judge: Box<dyn BargeIn>) -> Self {
        turn.set_vad_start_secs(vad.params().start_secs);
        turn.set_vad_stop_secs(vad.params().stop_secs);
        Self {
            vad,
            turn,
            judge,
            jarvis_speaking: false,
            talking: false,
            barge: Barge::None,
            next_id: 0,
            held: None,
        }
    }

    /// The microphone's smoothed level, 0..1.
    pub fn level(&self) -> f32 {
        self.vad.volume()
    }

    /// Replaces the barge-in judge, for example when the owner picks another
    /// language. Anything it was deciding is decided again by the new one.
    pub fn set_judge(&mut self, judge: Box<dyn BargeIn>) {
        self.judge = judge;
    }

    /// Whether the owner is talking now.
    pub fn talking(&self) -> bool {
        self.talking
    }

    /// Tells the listener whether Jarvis's voice is playing.
    pub fn set_speaking(&mut self, speaking: bool) {
        self.jarvis_speaking = speaking;
        if !speaking && matches!(self.barge, Barge::Judging { .. }) {
            // Nothing left to interrupt: what they are saying is an ordinary turn.
            self.barge = Barge::None;
        }
    }

    /// Feeds microphone audio: 16 kHz, mono, -1 to 1.
    pub fn push(&mut self, samples: &[f32]) -> Result<Vec<Event>, Error> {
        let mut events = Vec::new();
        for (window, audio) in self.vad.push(samples)? {
            let was = self.talking;
            let now = window.state.talking();
            self.talking = now;

            if now && !was {
                events.push(Event::Started);
                self.started_over_jarvis();
            }
            if now && let Barge::Judging { speech_ms } = &mut self.barge {
                *speech_ms += WINDOW_MS;
                if self.judge.talking(*speech_ms) == Verdict::Interrupt {
                    self.barge = Barge::Interrupted;
                    events.push(Event::Interrupt);
                }
            }

            // A pause long enough to ask the model about, or silence that ends the turn.
            self.turn.set_resuming(window.state == VadState::Starting);
            let step = self.turn.append(&audio, now)?;

            if was && !now {
                events.push(Event::Stopped);
                if !self.stopped_over_jarvis(&mut events) {
                    continue;
                }
                if !matches!(self.barge, Barge::AwaitingWords { .. }) {
                    self.phrase(&mut events);
                }
                let step = self.turn.stopped()?;
                self.step(step, &mut events);
            }
            self.step(step, &mut events);
        }
        Ok(events)
    }

    fn started_over_jarvis(&mut self) {
        let start_ms = (self.vad.params().start_secs * 1000.0) as u32;
        self.barge = match self.barge {
            Barge::None if self.jarvis_speaking => Barge::Judging {
                speech_ms: start_ms,
            },
            // More talking before the words came back: judge it all together.
            Barge::AwaitingWords { speech_ms, .. } => Barge::Judging {
                speech_ms: speech_ms + start_ms,
            },
            other => other,
        };
    }

    /// Returns false when the utterance was dropped as a backchannel.
    fn stopped_over_jarvis(&mut self, events: &mut Vec<Event>) -> bool {
        let Barge::Judging { speech_ms } = self.barge else {
            return true;
        };
        match self.judge.stopped(speech_ms) {
            Verdict::Backchannel => {
                self.barge = Barge::None;
                self.turn.clear();
                events.push(Event::Backchannel);
                false
            }
            Verdict::NeedWords => {
                let id = self.next_id;
                self.next_id += 1;
                self.barge = Barge::AwaitingWords { id, speech_ms };
                events.push(Event::NeedWords {
                    id,
                    audio: self.turn.segment().to_vec(),
                });
                true
            }
            // Interrupt, or a judge that could not make up its mind.
            Verdict::Interrupt | Verdict::Wait => {
                self.barge = Barge::Interrupted;
                events.push(Event::Interrupt);
                true
            }
        }
    }

    fn phrase(&mut self, events: &mut Vec<Event>) {
        let audio = self.turn.take_phrase();
        if !audio.is_empty() {
            events.push(Event::Phrase { audio });
        }
    }

    fn step(&mut self, step: Option<TurnStep>, events: &mut Vec<Event>) {
        match step {
            None => {}
            Some(TurnStep::Unfinished {
                probability,
                silence_secs,
            }) => events.push(Event::Unfinished {
                probability,
                silence_secs,
            }),
            Some(TurnStep::Ended(end)) => self.turn_ended(end, events),
        }
    }

    fn turn_ended(&mut self, end: TurnEnd, events: &mut Vec<Event>) {
        if matches!(self.barge, Barge::AwaitingWords { .. }) {
            self.held = Some(end);
        } else {
            self.barge = Barge::None;
            events.push(Event::TurnEnded(end));
        }
    }

    /// The words of the utterance [`Event::NeedWords`] asked about. Words for an
    /// utterance that has since grown (the owner went on talking) are ignored.
    pub fn words(&mut self, id: u64, text: &str) -> Vec<Event> {
        let Barge::AwaitingWords { id: awaited, .. } = self.barge else {
            return Vec::new();
        };
        if awaited != id {
            return Vec::new();
        }
        match self.judge.words(text) {
            Verdict::Backchannel => {
                self.barge = Barge::None;
                self.held = None;
                self.turn.clear();
                vec![Event::Backchannel]
            }
            _ => {
                self.barge = Barge::Interrupted;
                let mut events = vec![Event::Interrupt];
                if let Some(end) = self.held.take() {
                    // Its last phrase comes as the turn's rest.
                    self.barge = Barge::None;
                    events.push(Event::TurnEnded(end));
                } else {
                    self.phrase(&mut events);
                }
                events
            }
        }
    }

    /// Forgets everything heard so far.
    pub fn reset(&mut self) {
        self.vad.reset();
        self.turn.clear();
        self.talking = false;
        self.barge = Barge::None;
        self.held = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::barge_in::{ByLength, ByWords};
    use crate::turn::{TurnModel, TurnParams};
    use crate::vad::VadParams;
    use crate::vad::tests::{SignModel, silence, speech};
    use std::sync::{Arc, Mutex};

    /// Finished when the turn has more than `min` samples (1.5 s).
    struct LongEnough {
        min: usize,
    }
    impl TurnModel for LongEnough {
        fn probability(&mut self, audio: &[f32]) -> Result<f32, Error> {
            Ok(if audio.len() > self.min { 0.9 } else { 0.1 })
        }
    }

    fn listener(judge: Box<dyn BargeIn>) -> Listener {
        listener_finished_after(judge, 24_000)
    }

    fn listener_finished_after(judge: Box<dyn BargeIn>, min: usize) -> Listener {
        let vad = Vad::new(
            Box::new(SignModel {
                resets: Arc::new(Mutex::new(0)),
            }),
            VadParams::default(),
        );
        let turn = TurnDetector::new(Box::new(LongEnough { min }), TurnParams::default());
        let mut l = Listener::new(vad, turn, judge);
        // Warm the volume meter with loud non-speech.
        let mut warm = speech(30);
        for s in warm.iter_mut().step_by(WINDOW) {
            *s = -0.5;
        }
        assert!(l.push(&warm).unwrap().is_empty());
        l
    }

    fn kinds(events: &[Event]) -> Vec<&'static str> {
        events
            .iter()
            .map(|e| match e {
                Event::Started => "started",
                Event::Stopped => "stopped",
                Event::Phrase { .. } => "phrase",
                Event::Interrupt => "interrupt",
                Event::Backchannel => "backchannel",
                Event::NeedWords { .. } => "words?",
                Event::Unfinished { .. } => "unfinished",
                Event::TurnEnded(_) => "turn",
            })
            .collect()
    }

    #[test]
    fn an_ordinary_turn() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        // The model is asked once the silence reaches 0.8 s (26 windows of 32 ms).
        let events = l.push(&[speech(40), silence(26)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase", "turn"]);
        let Event::TurnEnded(end) = &events[3] else {
            unreachable!()
        };
        assert!(end.probability.is_some());
        // The phrase was all of it.
        assert!(end.rest.is_empty());
    }

    #[test]
    fn a_short_turn_waits_for_silence() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        let events = l.push(&[speech(10), silence(8)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase"]);
        // The silence that follows ends it.
        let events = l.push(&silence(100)).unwrap();
        assert_eq!(kinds(&events), ["turn"]);
    }

    #[test]
    fn a_backchannel_by_words_keeps_jarvis_talking() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        l.set_speaking(true);
        let events = l.push(&[speech(10), silence(8)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "words?"]);
        let Event::NeedWords { id, audio } = &events[2] else {
            unreachable!()
        };
        assert!(!audio.is_empty());
        assert_eq!(kinds(&l.words(*id, "うんうん")), ["backchannel"]);
        // Nothing of it is left to end a turn.
        assert!(l.push(&silence(120)).unwrap().is_empty());
    }

    #[test]
    fn wait_by_words_stops_jarvis() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        l.set_speaking(true);
        let events = l.push(&[speech(12), silence(8)].concat()).unwrap();
        let Event::NeedWords { id, .. } = events[2] else {
            panic!("{events:?}")
        };
        // Known now not to be a backchannel, it comes as a phrase.
        assert_eq!(
            kinds(&l.words(id, "ちょっと待って")),
            ["interrupt", "phrase"]
        );
        assert_eq!(kinds(&l.push(&silence(100)).unwrap()), ["turn"]);
    }

    #[test]
    fn a_turn_that_ends_before_its_words_waits_for_them() {
        let mut l = listener(Box::new(ByWords::new(
            2000,
            crate::barge_in::WordRules::japanese(),
        )));
        l.set_speaking(true);
        // Long enough for the turn model, short enough to need words.
        let events = l.push(&[speech(40), silence(26)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "words?"]);
        let Event::NeedWords { id, .. } = events[2] else {
            unreachable!()
        };
        let events = l.words(id, "それは何？");
        assert_eq!(kinds(&events), ["interrupt", "turn"]);
        // Its only phrase comes as the turn's rest.
        let Event::TurnEnded(end) = &events[1] else {
            unreachable!()
        };
        assert_eq!(end.rest, end.audio);
    }

    #[test]
    fn long_talk_over_jarvis_interrupts_at_once() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        l.set_speaking(true);
        let events = l.push(&speech(60)).unwrap();
        assert_eq!(kinds(&events), ["started", "interrupt"]);
        let events = l.push(&silence(26)).unwrap();
        assert_eq!(kinds(&events), ["stopped", "phrase", "turn"]);
    }

    #[test]
    fn by_length_drops_short_talk_without_words() {
        let mut l = listener(Box::new(ByLength::default()));
        l.set_speaking(true);
        let events = l.push(&[speech(10), silence(8)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "backchannel"]);
        let events = l.push(&[speech(30), silence(8)].concat()).unwrap();
        assert_eq!(
            kinds(&events),
            ["started", "interrupt", "stopped", "phrase"]
        );
    }

    #[test]
    fn talking_again_before_the_words_judges_it_all() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        l.set_speaking(true);
        let events = l.push(&[speech(8), silence(8)].concat()).unwrap();
        let Event::NeedWords { id: first, .. } = events[2] else {
            unreachable!()
        };
        let events = l.push(&[speech(8), silence(8)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "words?"]);
        let Event::NeedWords { id: second, .. } = events[2] else {
            unreachable!()
        };
        // The first answer is stale.
        assert!(l.words(first, "うん").is_empty());
        assert_eq!(kinds(&l.words(second, "うん、うん")), ["backchannel"]);
    }

    #[test]
    fn when_jarvis_is_done_talking_is_a_turn() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        l.set_speaking(true);
        l.push(&speech(8)).unwrap();
        l.set_speaking(false);
        let events = l.push(&silence(8)).unwrap();
        assert_eq!(kinds(&events), ["stopped", "phrase"]);
    }

    #[test]
    fn a_pause_under_0_8_s_does_not_ask_the_model() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        // Long enough to sound finished, then 0.6 s of silence (19 windows) and more talk.
        let events = l.push(&[speech(40), silence(19)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase"]);
        let events = l.push(&[speech(20), silence(26)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase", "turn"]);
    }

    #[test]
    fn an_unfinished_pause_is_told_and_the_turn_goes_on() {
        let mut l = listener_finished_after(Box::new(ByWords::for_language("ja")), 48_000);
        // Too short to sound finished at 0.8 s: the model says so, the turn stays open.
        let events = l.push(&[speech(8), silence(26)].concat()).unwrap();
        assert_eq!(
            kinds(&events),
            ["started", "stopped", "phrase", "unfinished"]
        );
        let Event::Unfinished {
            probability,
            silence_secs,
        } = events[3]
        else {
            unreachable!()
        };
        assert_eq!(probability, 0.1);
        assert!((0.8..0.85).contains(&silence_secs));
    }

    #[test]
    fn each_pause_gives_a_phrase_and_the_turn_ends_once() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        // Too short for the turn model: a pause, not the end.
        let events = l.push(&[speech(10), silence(8)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase"]);
        let events = l.push(&[speech(40), silence(26)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase", "turn"]);
        let Event::Phrase { audio } = &events[2] else {
            unreachable!()
        };
        let Event::TurnEnded(end) = &events[3] else {
            unreachable!()
        };
        // The second phrase is only the second stretch of talk, and the turn is both
        // (with the silence the model was asked after).
        assert!(audio.len() < end.audio.len());
        assert!(end.audio.windows(audio.len()).any(|w| w == &audio[..]));
        assert!(end.rest.is_empty());
    }
}
