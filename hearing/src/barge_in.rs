//! Whether talking over Jarvis means "stop" or is only a backchannel.
//!
//! While Jarvis reads aloud, the owner may say 「うん」「なるほど」 to show they
//! are listening, which must not stop the voice, or 「ちょっと待って」, which must.
//! How to tell them apart is not settled, so the judgment is a trait with two
//! ways to start from:
//!
//! - [`ByLength`]: anything shorter than a backchannel's usual length is one.
//!   Needs no transcript and stops quickly, but a short 「待って」 does not stop.
//! - [`ByWords`]: a short utterance is transcribed and its words decide.
//!   Anything long, or anything that is not only backchannel words, stops.
//!
//! [`crate::Listener`] asks the judge at three moments: while the owner is
//! still talking, when they stop, and (if asked for) once the words are known.
//!
//! The words are judged in one language, the one the owner chose; it is not
//! detected. Transcription and the voice that reads aloud use the same one.

/// A judge's answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// Not decided yet; keep reading aloud.
    Wait,
    /// Stop reading aloud.
    Interrupt,
    /// Keep reading aloud and let the utterance go.
    Backchannel,
    /// Decide from the words: transcribe the utterance and pass them to [`BargeIn::words`].
    NeedWords,
}

/// Decides what talking over Jarvis means.
pub trait BargeIn: Send {
    /// While the owner talks over Jarvis, each window: `Wait` or `Interrupt`.
    fn talking(&mut self, speech_ms: u32) -> Verdict;
    /// When they stop: `Interrupt`, `Backchannel` or `NeedWords`.
    fn stopped(&mut self, speech_ms: u32) -> Verdict;
    /// With the words, when `stopped` asked for them: `Interrupt` or `Backchannel`.
    fn words(&mut self, text: &str) -> Verdict;
}

/// Short means backchannel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByLength {
    /// Talking for longer than this stops Jarvis.
    pub max_backchannel_ms: u32,
}

impl Default for ByLength {
    fn default() -> Self {
        // 「うん」「はい」「へえ」 take 200 to 500 ms; 「なるほど」 about 600 ms.
        Self {
            max_backchannel_ms: 700,
        }
    }
}

impl BargeIn for ByLength {
    fn talking(&mut self, speech_ms: u32) -> Verdict {
        if speech_ms > self.max_backchannel_ms {
            Verdict::Interrupt
        } else {
            Verdict::Wait
        }
    }

    fn stopped(&mut self, speech_ms: u32) -> Verdict {
        if speech_ms > self.max_backchannel_ms {
            Verdict::Interrupt
        } else {
            Verdict::Backchannel
        }
    }

    fn words(&mut self, _text: &str) -> Verdict {
        Verdict::Interrupt
    }
}

/// One language's words: backchannels that let Jarvis keep reading, and stop
/// words that always stop it, even inside a backchannel (「うん、待って」).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordRules {
    /// The language code, as Whisper takes it (`ja`, `en`).
    pub language: String,
    backchannels: Vec<String>,
    stop_words: Vec<String>,
}

impl WordRules {
    pub fn new(language: &str, backchannels: &[&str], stop_words: &[&str]) -> Self {
        let mut backchannels: Vec<String> = backchannels.iter().map(|w| normalize(w)).collect();
        // Longest first, so 「なるほどね」 is taken whole before 「ね」.
        backchannels.sort_by_key(|w| std::cmp::Reverse(w.chars().count()));
        Self {
            language: language.into(),
            backchannels,
            stop_words: stop_words.iter().map(|w| normalize(w)).collect(),
        }
    }

    /// The built-in rules for `language`: Japanese (`ja`) and English (`en`).
    /// Any other language has none yet, so every word stops Jarvis.
    pub fn for_language(language: &str) -> Self {
        match language {
            "ja" => Self::japanese(),
            "en" => Self::english(),
            other => Self::new(other, &[], &[]),
        }
    }

    /// Japanese. Backchannels alone or repeated (「うんうん」) keep Jarvis reading.
    pub fn japanese() -> Self {
        Self::new(
            "ja",
            &[
                "うん",
                "うむ",
                "ええ",
                "はい",
                "はーい",
                "へえ",
                "へー",
                "へぇ",
                "ほう",
                "ほー",
                "ふーん",
                "ふんふん",
                "ふむ",
                "おお",
                "おー",
                "ああ",
                "あー",
                "なるほど",
                "なるほどね",
                "そうなんだ",
                "そうなんですね",
                "そうなんですか",
                "そっか",
                "そうか",
                "そうですね",
                "そうだね",
                "そうね",
                "たしかに",
                "確かに",
                "いいね",
                "いいですね",
                "了解",
                "りょうかい",
                "オッケー",
                "ok",
                "ね",
                "よ",
            ],
            &[
                "待って",
                "まって",
                "待った",
                "ストップ",
                "止めて",
                "とめて",
                "止まって",
                "とまって",
                "黙って",
                "だまって",
                "静かに",
            ],
        )
    }

    /// English.
    pub fn english() -> Self {
        Self::new(
            "en",
            &[
                "yeah", "yes", "yep", "yup", "uh-huh", "mm-hmm", "mhm", "hmm", "mm", "right", "ok",
                "okay", "sure", "i see", "got it", "gotcha", "cool", "nice", "wow", "oh", "ah",
                "really", "true", "exactly", "indeed",
            ],
            &[
                "wait", "stop", "hold on", "hang on", "pause", "shut up", "be quiet", "quiet",
            ],
        )
    }

    /// Whether `text` holds a stop word.
    pub fn has_stop_word(&self, text: &str) -> bool {
        let said = normalize(text);
        self.stop_words.iter().any(|w| said.contains(w.as_str()))
    }

    /// Whether `text` is only backchannels (and no stop word).
    pub fn is_backchannel(&self, text: &str) -> bool {
        if self.has_stop_word(text) {
            return false;
        }
        let said = normalize(text);
        let mut rest = said.as_str();
        while !rest.is_empty() {
            match self
                .backchannels
                .iter()
                .find(|w| rest.starts_with(w.as_str()))
            {
                Some(w) => rest = &rest[w.len()..],
                None => return false,
            }
        }
        true
    }
}

/// The words decide: only backchannel words of the owner's language let
/// Jarvis keep reading.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ByWords {
    /// Talking for longer than this stops Jarvis without waiting for words.
    pub max_backchannel_ms: u32,
    pub rules: WordRules,
}

impl Default for ByWords {
    /// English, the default language.
    fn default() -> Self {
        Self::for_language(crate::DEFAULT_LANGUAGE)
    }
}

impl ByWords {
    pub fn new(max_backchannel_ms: u32, rules: WordRules) -> Self {
        Self {
            max_backchannel_ms,
            rules,
        }
    }

    /// The built-in rules for `language`, with backchannels up to 1.5 s.
    pub fn for_language(language: &str) -> Self {
        Self::new(1500, WordRules::for_language(language))
    }
}

impl BargeIn for ByWords {
    fn talking(&mut self, speech_ms: u32) -> Verdict {
        if speech_ms > self.max_backchannel_ms {
            Verdict::Interrupt
        } else {
            Verdict::Wait
        }
    }

    fn stopped(&mut self, speech_ms: u32) -> Verdict {
        if speech_ms > self.max_backchannel_ms {
            Verdict::Interrupt
        } else {
            Verdict::NeedWords
        }
    }

    fn words(&mut self, text: &str) -> Verdict {
        // Nothing heard (a cough, a breath) keeps Jarvis reading too.
        if self.rules.is_backchannel(text) {
            Verdict::Backchannel
        } else {
            Verdict::Interrupt
        }
    }
}

/// Folds full-width letters and case, and drops spaces and punctuation, the
/// way a transcript can vary (「うん、うん。」 and 「うんうん」 are the same).
pub fn normalize(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            // Full-width ASCII (！ to ～) to ASCII.
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            '\u{3000}' => ' ',
            _ => c,
        })
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backchannels_do_not_stop() {
        let mut j = ByWords::for_language("ja");
        for text in [
            "うん",
            "うん、うん。",
            "なるほど",
            "なるほどね",
            "へー",
            "はい。",
            "そうなんだ",
            "確かに！",
            "ＯＫ",
            "",
        ] {
            assert_eq!(j.words(text), Verdict::Backchannel, "{text}");
        }
    }

    #[test]
    fn wait_and_anything_else_stops() {
        let mut j = ByWords::for_language("ja");
        for text in [
            "ちょっと待って",
            "待って",
            "うん、待って",
            "ストップ",
            "それって何？",
            "ねえ",
            "うんこ",
            "ううん",
        ] {
            assert_eq!(j.words(text), Verdict::Interrupt, "{text}");
        }
    }

    #[test]
    fn english_is_the_default() {
        let mut j = ByWords::default();
        assert_eq!(j.rules.language, "en");
        for text in ["Yeah.", "Uh-huh", "Mm-hmm, right.", "I see", "OK"] {
            assert_eq!(j.words(text), Verdict::Backchannel, "{text}");
        }
        for text in [
            "Wait.",
            "Hold on a second",
            "Yeah, but what about Tuesday?",
            "Stop",
        ] {
            assert_eq!(j.words(text), Verdict::Interrupt, "{text}");
        }
    }

    #[test]
    fn only_the_chosen_language_counts() {
        assert_eq!(
            ByWords::for_language("en").words("なるほど"),
            Verdict::Interrupt
        );
        assert_eq!(
            ByWords::for_language("ja").words("yeah"),
            Verdict::Interrupt
        );
    }

    #[test]
    fn a_language_without_rules_stops_on_any_word() {
        let mut j = ByWords::for_language("fr");
        assert_eq!(j.words("oui"), Verdict::Interrupt);
        assert_eq!(j.words(""), Verdict::Backchannel);
        j.rules = WordRules::new("fr", &["oui", "d'accord", "ah bon"], &["attends", "arrête"]);
        assert_eq!(j.words("Oui, oui."), Verdict::Backchannel);
        assert_eq!(j.words("Attends !"), Verdict::Interrupt);
    }

    #[test]
    fn by_words_asks_for_words_when_short() {
        let mut j = ByWords::default();
        assert_eq!(j.talking(400), Verdict::Wait);
        assert_eq!(j.stopped(400), Verdict::NeedWords);
        assert_eq!(j.talking(1600), Verdict::Interrupt);
        assert_eq!(j.stopped(1600), Verdict::Interrupt);
    }

    #[test]
    fn by_length_needs_no_words() {
        let mut j = ByLength::default();
        assert_eq!(j.talking(300), Verdict::Wait);
        assert_eq!(j.stopped(300), Verdict::Backchannel);
        assert_eq!(j.talking(800), Verdict::Interrupt);
        assert_eq!(j.stopped(800), Verdict::Interrupt);
    }

    #[test]
    fn normalize_folds_width_and_punctuation() {
        assert_eq!(normalize("Ｏｋ、 うん！"), "okうん");
    }
}
