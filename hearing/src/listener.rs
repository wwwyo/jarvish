use crate::barge_in::{BargeIn, Verdict};
use crate::turn::{TurnDetector, TurnEnd, TurnStep};
use crate::vad::{Vad, VadState, WINDOW};
use crate::{Error, SAMPLE_RATE};

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Started,
    Stopped,
    Phrase { audio: Vec<f32> },
    Interrupt,
    Backchannel,
    NeedWords { id: u64, audio: Vec<f32> },
    Unfinished { probability: f32, silence_secs: f32 },
    TurnEnded(TurnEnd),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Barge {
    None,
    Judging { speech_ms: u32 },
    Interrupted,
    AwaitingWords { id: u64, speech_ms: u32 },
}

pub struct Listener {
    vad: Vad,
    turn: TurnDetector,
    judge: Box<dyn BargeIn>,
    jarvis_speaking: bool,
    talking: bool,
    talk_ms: u32,
    barge: Barge,
    next_id: u64,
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
            talk_ms: 0,
            barge: Barge::None,
            next_id: 0,
            held: None,
        }
    }

    pub fn level(&self) -> f32 {
        self.vad.volume()
    }

    pub fn set_judge(&mut self, judge: Box<dyn BargeIn>) {
        self.judge = judge;
    }

    pub fn talking(&self) -> bool {
        self.talking
    }

    pub fn talk_secs(&self) -> f32 {
        self.talk_ms as f32 / 1000.0
    }

    pub fn set_speaking(&mut self, speaking: bool) {
        let started = speaking && !self.jarvis_speaking;
        self.jarvis_speaking = speaking;
        if !speaking && matches!(self.barge, Barge::Judging { .. }) {
            self.barge = Barge::None;
        }
        if started && self.talking && self.barge == Barge::None {
            self.barge = Barge::Judging {
                speech_ms: self.talk_ms,
            };
        }
    }

    pub fn push(&mut self, samples: &[f32]) -> Result<Vec<Event>, Error> {
        let mut events = Vec::new();
        for (window, audio) in self.vad.push(samples)? {
            let was = self.talking;
            let now = window.state.talking();
            self.talking = now;

            if now && !was {
                self.talk_ms = (self.vad.params().start_secs * 1000.0) as u32;
                events.push(Event::Started);
                self.started_over_jarvis();
            }
            if now {
                self.talk_ms += WINDOW_MS;
            }
            if now && let Barge::Judging { speech_ms } = &mut self.barge {
                *speech_ms += WINDOW_MS;
                if self.judge.talking(*speech_ms) == Verdict::Interrupt {
                    self.barge = Barge::Interrupted;
                    events.push(Event::Interrupt);
                }
            }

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
            Barge::AwaitingWords { speech_ms, .. } => Barge::Judging {
                speech_ms: speech_ms + start_ms,
            },
            other => other,
        };
    }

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
                    self.barge = Barge::None;
                    events.push(Event::TurnEnded(end));
                } else {
                    self.phrase(&mut events);
                }
                events
            }
        }
    }

    pub fn reset(&mut self) {
        self.vad.reset();
        self.turn.clear();
        self.talking = false;
        self.talk_ms = 0;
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
        let events = l.push(&[speech(40), silence(26)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase", "turn"]);
        let Event::TurnEnded(end) = &events[3] else {
            unreachable!()
        };
        assert!(end.probability.is_some());
        assert!(end.rest.is_empty());
    }

    #[test]
    fn a_short_turn_waits_for_silence() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        let events = l.push(&[speech(10), silence(8)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase"]);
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
        let events = l.push(&[speech(40), silence(26)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "words?"]);
        let Event::NeedWords { id, .. } = events[2] else {
            unreachable!()
        };
        let events = l.words(id, "それは何？");
        assert_eq!(kinds(&events), ["interrupt", "turn"]);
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
        assert!(l.words(first, "うん").is_empty());
        assert_eq!(kinds(&l.words(second, "うん、うん")), ["backchannel"]);
    }

    #[test]
    fn jarvis_starting_while_the_owner_talks_is_judged_like_talk_over_it() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        assert_eq!(kinds(&l.push(&speech(10)).unwrap()), ["started"]);
        l.set_speaking(true);
        let events = l.push(&silence(8)).unwrap();
        assert_eq!(kinds(&events), ["stopped", "words?"]);
        let Event::NeedWords { id, .. } = events[1] else {
            unreachable!()
        };
        assert_eq!(kinds(&l.words(id, "あと明日も")), ["interrupt", "phrase"]);
    }

    #[test]
    fn jarvis_starting_after_long_owner_talk_is_cut_off_at_once() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        l.push(&speech(60)).unwrap();
        assert!(l.talk_secs() > 1.5);
        l.set_speaking(true);
        assert_eq!(kinds(&l.push(&speech(1)).unwrap()), ["interrupt"]);
    }

    #[test]
    fn jarvis_still_speaking_does_not_judge_the_same_talk_twice() {
        let mut l = listener(Box::new(ByWords::for_language("ja")));
        l.set_speaking(true);
        assert_eq!(
            kinds(&l.push(&speech(60)).unwrap()),
            ["started", "interrupt"]
        );
        l.set_speaking(true);
        assert!(l.push(&speech(10)).unwrap().is_empty());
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
        let events = l.push(&[speech(40), silence(19)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase"]);
        let events = l.push(&[speech(20), silence(26)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase", "turn"]);
    }

    #[test]
    fn an_unfinished_pause_is_told_and_the_turn_goes_on() {
        let mut l = listener_finished_after(Box::new(ByWords::for_language("ja")), 48_000);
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
        assert!(audio.len() < end.audio.len());
        assert!(end.audio.windows(audio.len()).any(|w| w == &audio[..]));
        assert!(end.rest.is_empty());
    }
}
