use crate::Error;
use crate::turn::{TurnDetector, TurnEnd, TurnStep};
use crate::vad::{Vad, VadState};

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Started,
    Stopped,
    Phrase { audio: Vec<f32> },
    Unfinished { probability: f32, silence_secs: f32 },
    TurnEnded(TurnEnd),
}

pub struct Listener {
    vad: Vad,
    turn: TurnDetector,
    talking: bool,
}

impl Listener {
    pub fn new(vad: Vad, mut turn: TurnDetector) -> Self {
        turn.set_vad_start_secs(vad.params().start_secs);
        turn.set_vad_stop_secs(vad.params().stop_secs);
        Self {
            vad,
            turn,
            talking: false,
        }
    }

    pub fn level(&self) -> f32 {
        self.vad.volume()
    }

    pub fn push(&mut self, samples: &[f32]) -> Result<Vec<Event>, Error> {
        let mut events = Vec::new();
        for (window, audio) in self.vad.push(samples)? {
            let was = self.talking;
            let now = window.state.talking();
            self.talking = now;

            if now && !was {
                events.push(Event::Started);
            }

            self.turn.set_resuming(window.state == VadState::Starting);
            let step = self.turn.append(&audio, now)?;

            if was && !now {
                events.push(Event::Stopped);
                self.phrase(&mut events);
                let step = self.turn.stopped()?;
                self.step(step, &mut events);
            }
            self.step(step, &mut events);
        }
        Ok(events)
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
            Some(TurnStep::Ended(end)) => events.push(Event::TurnEnded(end)),
        }
    }

    pub fn reset(&mut self) {
        self.vad.reset();
        self.turn.clear();
        self.talking = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::turn::{TurnModel, TurnParams};
    use crate::vad::tests::{SignModel, silence, speech};
    use crate::vad::{VadParams, WINDOW};
    use std::sync::{Arc, Mutex};

    struct LongEnough {
        min: usize,
    }
    impl TurnModel for LongEnough {
        fn probability(&mut self, audio: &[f32]) -> Result<f32, Error> {
            Ok(if audio.len() > self.min { 0.9 } else { 0.1 })
        }
    }

    fn listener() -> Listener {
        listener_finished_after(24_000)
    }

    fn listener_finished_after(min: usize) -> Listener {
        let vad = Vad::new(
            Box::new(SignModel {
                resets: Arc::new(Mutex::new(0)),
            }),
            VadParams::default(),
        );
        let turn = TurnDetector::new(Box::new(LongEnough { min }), TurnParams::default());
        let mut l = Listener::new(vad, turn);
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
                Event::Unfinished { .. } => "unfinished",
                Event::TurnEnded(_) => "turn",
            })
            .collect()
    }

    #[test]
    fn an_ordinary_turn() {
        let mut l = listener();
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
        let mut l = listener();
        let events = l.push(&[speech(10), silence(8)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase"]);
        let events = l.push(&silence(100)).unwrap();
        assert_eq!(kinds(&events), ["turn"]);
    }

    #[test]
    fn a_pause_under_0_8_s_does_not_ask_the_model() {
        let mut l = listener();
        let events = l.push(&[speech(40), silence(19)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase"]);
        let events = l.push(&[speech(20), silence(26)].concat()).unwrap();
        assert_eq!(kinds(&events), ["started", "stopped", "phrase", "turn"]);
    }

    #[test]
    fn an_unfinished_pause_is_told_and_the_turn_goes_on() {
        let mut l = listener_finished_after(48_000);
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
        let mut l = listener();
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
