//! Japanese text as a Style-Bert-VITS2 (JP-Extra) model reads it: its phonemes, the pitch of each (low or high
//! within its accent phrase), and how many phonemes each character of the text gets, so the BERT features of a
//! character can be laid over its phonemes.
//!
//! The text is cleaned first ([`clean`]): only kana, kanji and a few punctuation marks are read, numbers are
//! written out in kanji. jpreprocess (Open JTalk's front end in Rust, with the NAIST Japanese dictionary) then
//! gives each word its reading, and the accent of every mora. The phonemes come from the readings, word by word,
//! and the pitches from the accents.

use std::path::Path;

use jlabel::Label;
use jpreprocess::{DefaultTokenizer, JPreprocess, SystemDictionaryConfig};

use crate::Error;

/// The punctuation the models know, each read as itself.
pub const PUNCTUATION: [char; 7] = ['!', '?', '…', ',', '.', '\'', '-'];

/// The models' phoneme table, in order: a phoneme's id is its place here. It is the same for every
/// Style-Bert-VITS2 model (the Chinese and English phonemes are there too, unused in Japanese).
#[rustfmt::skip]
pub const SYMBOLS: [&str; 112] = [
    "_", "AA", "E", "EE", "En", "N", "OO", "V", "a", "a:", "aa", "ae", "ah", "ai", "an", "ang", "ao", "aw", "ay",
    "b", "by", "c", "ch", "d", "dh", "dy", "e", "e:", "eh", "ei", "en", "eng", "er", "ey", "f", "g", "gy", "h", "hh",
    "hy", "i", "i0", "i:", "ia", "ian", "iang", "iao", "ie", "ih", "in", "ing", "iong", "ir", "iu", "iy", "j", "jh",
    "k", "ky", "l", "m", "my", "n", "ng", "ny", "o", "o:", "ong", "ou", "ow", "oy", "p", "py", "q", "r", "ry", "s",
    "sh", "t", "th", "ts", "ty", "u", "u:", "ua", "uai", "uan", "uang", "uh", "ui", "un", "uo", "uw", "v", "van",
    "ve", "vn", "w", "x", "y", "z", "zh", "zy", "!", "?", "…", ",", ".", "'", "-", "SP", "UNK",
];

/// Where Japanese tones start among the models' tones (the Chinese ones come first).
const TONE_START: i64 = 6;
/// Japanese among the models' languages.
pub const LANGUAGE: i64 = 1;

/// One phoneme's id.
pub fn symbol_id(phoneme: &str) -> i64 {
    SYMBOLS
        .iter()
        .position(|s| *s == phoneme)
        .or_else(|| SYMBOLS.iter().position(|s| *s == "UNK"))
        .unwrap_or(0) as i64
}

/// A text, read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reading {
    /// The cleaned text: what BERT reads, one token a character.
    pub text: String,
    /// The phonemes, with a pause (`_`) at each end.
    pub phonemes: Vec<String>,
    /// Each phoneme's pitch: 0 low, 1 high.
    pub tones: Vec<u8>,
    /// How many phonemes each character has, with one for BERT's start and end tokens.
    pub per_char: Vec<usize>,
}

/// What the model is given, with a blank between every two phonemes as it was trained.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Input {
    pub phonemes: Vec<i64>,
    pub tones: Vec<i64>,
    pub languages: Vec<i64>,
    /// Phonemes per BERT token, blanks counted.
    pub per_token: Vec<usize>,
}

impl Reading {
    pub fn input(&self) -> Input {
        let n = self.phonemes.len() * 2 + 1;
        let mut phonemes = vec![0; n];
        let mut tones = vec![0; n];
        let mut languages = vec![0; n];
        for (i, (phoneme, tone)) in self.phonemes.iter().zip(&self.tones).enumerate() {
            phonemes[2 * i + 1] = symbol_id(phoneme);
            tones[2 * i + 1] = i64::from(*tone) + TONE_START;
            languages[2 * i + 1] = LANGUAGE;
        }
        let mut per_token: Vec<usize> = self.per_char.iter().map(|n| n * 2).collect();
        if let Some(first) = per_token.first_mut() {
            *first += 1;
        }
        Input {
            phonemes,
            tones,
            languages,
            per_token,
        }
    }
}

/// Reads Japanese text, with the NAIST Japanese dictionary in jpreprocess's form.
pub struct Frontend {
    jpreprocess: JPreprocess<DefaultTokenizer>,
}

impl Frontend {
    /// `dictionary` is the folder of jpreprocess's build of the dictionary (`naist-jdic`).
    pub fn new(dictionary: &Path) -> Result<Self, Error> {
        let dictionary = SystemDictionaryConfig::File(dictionary.to_path_buf())
            .load()
            .map_err(|e| Error(format!("cannot load the Japanese dictionary: {e}")))?;
        Ok(Self {
            jpreprocess: JPreprocess::with_dictionaries(dictionary, None),
        })
    }

    pub fn read(&self, text: &str) -> Result<Reading, Error> {
        let text = clean(text);
        if text.is_empty() {
            return Err(Error::new("nothing in the text can be read aloud"));
        }
        let mut njd = self
            .jpreprocess
            .text_to_njd(&text)
            .map_err(|e| Error(format!("cannot read the text: {e}")))?;
        njd.preprocess();
        let words: Vec<Word> = njd
            .nodes
            .iter()
            .flat_map(|node| Word::from_node(node.get_string(), &node.get_pron().to_string()))
            .collect();
        let labels = self.jpreprocess.make_label(njd.into());
        Ok(reading(&words, &pitches(&labels)))
    }
}

/// One word of the text: its characters as cleaned, and its phonemes.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Word {
    text: String,
    phonemes: Vec<String>,
}

impl Word {
    /// The words of one dictionary entry: its surface (written in full width by jpreprocess) and its reading.
    fn from_node(surface: &str, reading: &str) -> Vec<Word> {
        let text = punctuate(&nfkc(surface));
        if text.is_empty() {
            return Vec::new();
        }
        // Punctuation is a word a mark, each read as itself.
        if text.chars().all(|c| PUNCTUATION.contains(&c)) {
            return text
                .chars()
                .map(|c| Word {
                    text: c.to_string(),
                    phonemes: vec![c.to_string()],
                })
                .collect();
        }
        let kana: String = reading.chars().filter(|c| is_katakana(*c)).collect();
        vec![Word {
            text,
            phonemes: kana_phonemes(&kana),
        }]
    }
}

/// The reading put together: each word's phonemes, given the pitches found from the accents in order. A word's
/// phonemes are shared among its characters as evenly as they go, the earlier characters taking the extra ones.
fn reading(words: &[Word], pitched: &[(String, u8)]) -> Reading {
    let mut words = words.to_vec();
    // A long vowel mark at the start of a word lengthens the last sound of the word before it.
    for i in 1..words.len() {
        if words[i].phonemes.first().is_some_and(|p| p == "ー")
            && let Some(last) = words[i - 1].phonemes.last().cloned()
        {
            words[i].phonemes[0] = last;
        }
    }
    for word in &mut words {
        word.phonemes.retain(|p| p != "ー");
    }

    let mut phonemes = vec!["_".to_string()];
    let mut tones = vec![0];
    let mut per_char = vec![1];
    let mut text = String::new();
    let mut next = 0;
    for word in &words {
        text.push_str(&word.text);
        for phoneme in &word.phonemes {
            // The pitches are found for the same phonemes without the punctuation; a phoneme the two disagree on
            // is read low, and the pitches pick up again at the next one that agrees.
            let tone = match pitched.get(next) {
                Some((p, tone)) if p == phoneme => {
                    next += 1;
                    *tone
                }
                _ => 0,
            };
            phonemes.push(phoneme.clone());
            tones.push(tone);
        }
        per_char.extend(share(word.phonemes.len(), word.text.chars().count()));
    }
    phonemes.push("_".to_string());
    tones.push(0);
    per_char.push(1);
    Reading {
        text,
        phonemes,
        tones,
        per_char,
    }
}

/// `phonemes` shared among `chars` characters as evenly as they go, the earlier ones taking the extra.
fn share(phonemes: usize, chars: usize) -> Vec<usize> {
    if chars == 0 {
        return Vec::new();
    }
    (0..chars)
        .map(|i| phonemes / chars + usize::from(i < phonemes % chars))
        .collect()
}

/// The phonemes of the text without punctuation, each with its pitch, from the accents jpreprocess found.
///
/// Within an accent phrase the pitch rises after a rise mark and falls after its accent; a phrase that only falls
/// starts high. A pause, a phrase boundary or the end starts the next phrase low.
fn pitches(labels: &[Label]) -> Vec<(String, u8)> {
    let mut out = Vec::new();
    let mut phrase: Vec<(String, i32)> = Vec::new();
    let mut level = 0;
    for (n, label) in labels.iter().enumerate() {
        let Some(phoneme) = label.phoneme.c.as_deref() else {
            continue;
        };
        if phoneme == "sil" || phoneme == "pau" {
            flush(&mut phrase, &mut out);
            level = 0;
            continue;
        }
        phrase.push((spelled(phoneme), level));
        let (Some(mora), Some(accent)) = (&label.mora, &label.accent_phrase_curr) else {
            continue;
        };
        let next = labels
            .get(n + 1)
            .and_then(|l| l.mora.as_ref())
            .map(|m| m.position_forward);
        let at = mora.position_forward;
        if mora.position_backward == 1 && next == Some(1) && ends_mora(phoneme) {
            // The last mora of an accent phrase, before another.
            flush(&mut phrase, &mut out);
            level = 0;
        } else if mora.relative_accent_position == 0
            && next == Some(at + 1)
            && at != accent.mora_count
        {
            // The accent: the pitch falls after this mora.
            level -= 1;
        } else if at == 1 && next == Some(2) {
            // The pitch rises after the first mora.
            level += 1;
        }
    }
    flush(&mut phrase, &mut out);
    out
}

/// A finished accent phrase's phonemes with their pitches: high where it is above its lowest.
fn flush(phrase: &mut Vec<(String, i32)>, out: &mut Vec<(String, u8)>) {
    let low = phrase.iter().map(|(_, l)| *l).min().unwrap_or(0);
    out.extend(phrase.drain(..).map(|(p, l)| (p, u8::from(l > low))));
}

/// A phoneme that ends a mora: a vowel (voiced or not), the moraic nasal or the closure of a double consonant.
fn ends_mora(phoneme: &str) -> bool {
    matches!(
        phoneme,
        "a" | "i" | "u" | "e" | "o" | "A" | "I" | "U" | "E" | "O" | "N" | "cl"
    )
}

/// Open JTalk's phoneme as the models spell it: unvoiced vowels as vowels, the closure as `q`.
fn spelled(phoneme: &str) -> String {
    match phoneme {
        "cl" => "q".into(),
        "A" | "I" | "U" | "E" | "O" => phoneme.to_lowercase(),
        _ => phoneme.into(),
    }
}

fn is_katakana(c: char) -> bool {
    ('\u{30A1}'..='\u{30FA}').contains(&c) || c == 'ー'
}

/// The phonemes of a katakana reading, mora by mora; a long vowel mark stays as `ー` for the caller to resolve.
fn kana_phonemes(kana: &str) -> Vec<String> {
    let chars: Vec<char> = kana.chars().collect();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == 'ー' {
            match out.last().cloned() {
                Some(last) => out.push(last),
                None => out.push("ー".into()),
            }
            i += 1;
            continue;
        }
        let two: String = chars[i..(i + 2).min(chars.len())].iter().collect();
        let (taken, sounds) = match mora(&two) {
            Some(sounds) if two.chars().count() == 2 => (2, Some(sounds)),
            _ => (1, mora(&chars[i].to_string())),
        };
        if let Some((consonant, vowel)) = sounds {
            if let Some(consonant) = consonant {
                out.push(consonant.into());
            }
            out.push(vowel.into());
        }
        i += taken;
    }
    out
}

/// A mora's consonant (if any) and vowel.
fn mora(kana: &str) -> Option<(Option<&'static str>, &'static str)> {
    MORAS
        .iter()
        .find(|(k, _, _)| *k == kana)
        .map(|(_, c, v)| (*c, *v))
}

/// Katakana moras and their phonemes, as Open JTalk spells them.
#[rustfmt::skip]
const MORAS: &[(&str, Option<&str>, &str)] = &[
    // Two-letter moras.
    ("キャ", Some("ky"), "a"), ("キュ", Some("ky"), "u"), ("キョ", Some("ky"), "o"), ("キェ", Some("ky"), "e"),
    ("ギャ", Some("gy"), "a"), ("ギュ", Some("gy"), "u"), ("ギョ", Some("gy"), "o"), ("ギェ", Some("gy"), "e"),
    ("シャ", Some("sh"), "a"), ("シュ", Some("sh"), "u"), ("ショ", Some("sh"), "o"), ("シェ", Some("sh"), "e"),
    ("ジャ", Some("j"), "a"), ("ジュ", Some("j"), "u"), ("ジョ", Some("j"), "o"), ("ジェ", Some("j"), "e"),
    ("チャ", Some("ch"), "a"), ("チュ", Some("ch"), "u"), ("チョ", Some("ch"), "o"), ("チェ", Some("ch"), "e"),
    ("ヂャ", Some("j"), "a"), ("ヂュ", Some("j"), "u"), ("ヂョ", Some("j"), "o"), ("ヂェ", Some("j"), "e"),
    ("ニャ", Some("ny"), "a"), ("ニュ", Some("ny"), "u"), ("ニョ", Some("ny"), "o"), ("ニェ", Some("ny"), "e"),
    ("ヒャ", Some("hy"), "a"), ("ヒュ", Some("hy"), "u"), ("ヒョ", Some("hy"), "o"), ("ヒェ", Some("hy"), "e"),
    ("ビャ", Some("by"), "a"), ("ビュ", Some("by"), "u"), ("ビョ", Some("by"), "o"), ("ビェ", Some("by"), "e"),
    ("ピャ", Some("py"), "a"), ("ピュ", Some("py"), "u"), ("ピョ", Some("py"), "o"), ("ピェ", Some("py"), "e"),
    ("ミャ", Some("my"), "a"), ("ミュ", Some("my"), "u"), ("ミョ", Some("my"), "o"), ("ミェ", Some("my"), "e"),
    ("リャ", Some("ry"), "a"), ("リュ", Some("ry"), "u"), ("リョ", Some("ry"), "o"), ("リェ", Some("ry"), "e"),
    ("ティ", Some("t"), "i"), ("トゥ", Some("t"), "u"), ("テュ", Some("ty"), "u"),
    ("ディ", Some("d"), "i"), ("ドゥ", Some("d"), "u"), ("デュ", Some("dy"), "u"),
    ("ツァ", Some("ts"), "a"), ("ツィ", Some("ts"), "i"), ("ツェ", Some("ts"), "e"), ("ツォ", Some("ts"), "o"),
    ("ファ", Some("f"), "a"), ("フィ", Some("f"), "i"), ("フェ", Some("f"), "e"), ("フォ", Some("f"), "o"),
    ("フュ", Some("hy"), "u"),
    ("ウィ", Some("w"), "i"), ("ウェ", Some("w"), "e"), ("ウォ", Some("w"), "o"),
    ("ヴァ", Some("v"), "a"), ("ヴィ", Some("v"), "i"), ("ヴェ", Some("v"), "e"), ("ヴォ", Some("v"), "o"),
    ("スィ", Some("s"), "i"), ("ズィ", Some("z"), "i"), ("イェ", Some("y"), "e"),
    // One-letter moras.
    ("ア", None, "a"), ("イ", None, "i"), ("ウ", None, "u"), ("エ", None, "e"), ("オ", None, "o"),
    ("カ", Some("k"), "a"), ("キ", Some("k"), "i"), ("ク", Some("k"), "u"), ("ケ", Some("k"), "e"), ("コ", Some("k"), "o"),
    ("ガ", Some("g"), "a"), ("ギ", Some("g"), "i"), ("グ", Some("g"), "u"), ("ゲ", Some("g"), "e"), ("ゴ", Some("g"), "o"),
    ("サ", Some("s"), "a"), ("シ", Some("sh"), "i"), ("ス", Some("s"), "u"), ("セ", Some("s"), "e"), ("ソ", Some("s"), "o"),
    ("ザ", Some("z"), "a"), ("ジ", Some("j"), "i"), ("ズ", Some("z"), "u"), ("ゼ", Some("z"), "e"), ("ゾ", Some("z"), "o"),
    ("タ", Some("t"), "a"), ("チ", Some("ch"), "i"), ("ツ", Some("ts"), "u"), ("テ", Some("t"), "e"), ("ト", Some("t"), "o"),
    ("ダ", Some("d"), "a"), ("ヂ", Some("j"), "i"), ("ヅ", Some("z"), "u"), ("デ", Some("d"), "e"), ("ド", Some("d"), "o"),
    ("ナ", Some("n"), "a"), ("ニ", Some("n"), "i"), ("ヌ", Some("n"), "u"), ("ネ", Some("n"), "e"), ("ノ", Some("n"), "o"),
    ("ハ", Some("h"), "a"), ("ヒ", Some("h"), "i"), ("フ", Some("f"), "u"), ("ヘ", Some("h"), "e"), ("ホ", Some("h"), "o"),
    ("バ", Some("b"), "a"), ("ビ", Some("b"), "i"), ("ブ", Some("b"), "u"), ("ベ", Some("b"), "e"), ("ボ", Some("b"), "o"),
    ("パ", Some("p"), "a"), ("ピ", Some("p"), "i"), ("プ", Some("p"), "u"), ("ペ", Some("p"), "e"), ("ポ", Some("p"), "o"),
    ("マ", Some("m"), "a"), ("ミ", Some("m"), "i"), ("ム", Some("m"), "u"), ("メ", Some("m"), "e"), ("モ", Some("m"), "o"),
    ("ヤ", Some("y"), "a"), ("ユ", Some("y"), "u"), ("ヨ", Some("y"), "o"),
    ("ラ", Some("r"), "a"), ("リ", Some("r"), "i"), ("ル", Some("r"), "u"), ("レ", Some("r"), "e"), ("ロ", Some("r"), "o"),
    ("ワ", Some("w"), "a"), ("ヰ", None, "i"), ("ヱ", None, "e"), ("ヲ", None, "o"),
    ("ン", None, "N"), ("ッ", None, "q"), ("ヴ", Some("v"), "u"),
    ("ァ", None, "a"), ("ィ", None, "i"), ("ゥ", None, "u"), ("ェ", None, "e"), ("ォ", None, "o"),
    ("ャ", Some("y"), "a"), ("ュ", Some("y"), "u"), ("ョ", Some("y"), "o"), ("ヮ", Some("w"), "a"),
    ("ヵ", Some("k"), "a"), ("ヶ", Some("k"), "e"),
];

/// The text as the models read it: compatibility forms unified, numbers in kanji, punctuation in the few marks the
/// models know, and nothing else but kana and kanji.
pub fn clean(text: &str) -> String {
    let text = nfkc(text).replace('~', "ー");
    let text = numbers_in_kanji(&text);
    punctuate(&text)
        .chars()
        .filter(|c| !matches!(c, '\u{3099}' | '\u{309A}'))
        .collect()
}

fn nfkc(text: &str) -> String {
    icu_normalizer::ComposingNormalizerBorrowed::new_nfkc()
        .normalize(text)
        .into_owned()
}

/// Marks as the models know them, and what is neither kana, kanji nor such a mark dropped.
fn punctuate(text: &str) -> String {
    let text = text.replace("···", "...").replace("・・・", "...");
    text.chars()
        .filter_map(|c| {
            let c = match c {
                ':' | ';' | '·' | '・' | '、' | '，' => ',',
                '。' | '\n' | '$' | '．' => '.',
                '！' => '!',
                '？' => '?',
                '"' | '“' | '”' | '‘' | '’' | '(' | ')' | '（' | '）' | '《' | '》' | '【'
                | '】' | '[' | ']' | '「' | '」' | '『' | '』' => '\'',
                '\u{02D7}'
                | '\u{2010}'..='\u{2015}'
                | '\u{2043}'
                | '\u{2212}'
                | '\u{23AF}'
                | '\u{23E4}'
                | '\u{2500}'
                | '\u{2501}'
                | '\u{2E3A}'
                | '\u{2E3B}' => '-',
                c => c,
            };
            let kept = ('\u{3040}'..='\u{30FF}').contains(&c)
                || ('\u{4E00}'..='\u{9FFF}').contains(&c)
                || ('\u{3400}'..='\u{4DBF}').contains(&c)
                || c == '々'
                || PUNCTUATION.contains(&c);
            kept.then_some(c)
        })
        .collect()
}

/// Every number in `text` written in kanji (`1,200.5` as `千二百点五`), and the dollar, pound, euro and yen signs
/// before a number read after it.
fn numbers_in_kanji(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let currency = match chars[i] {
            '$' => Some("ドル"),
            '¥' | '￥' => Some("円"),
            '£' => Some("ポンド"),
            '€' => Some("ユーロ"),
            _ => None,
        };
        let start = if currency.is_some() { i + 1 } else { i };
        if !chars.get(start).is_some_and(char::is_ascii_digit) {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        // The whole part, with thousands separators, then a decimal part.
        let mut end = start;
        let mut whole = String::new();
        while end < chars.len() {
            let c = chars[end];
            if c.is_ascii_digit() {
                whole.push(c);
                end += 1;
            } else if c == ','
                && chars
                    .get(end + 1..end + 4)
                    .is_some_and(|d| d.iter().all(char::is_ascii_digit))
                && !chars.get(end + 4).is_some_and(char::is_ascii_digit)
            {
                end += 1;
            } else {
                break;
            }
        }
        let mut fraction = String::new();
        if chars.get(end) == Some(&'.') && chars.get(end + 1).is_some_and(char::is_ascii_digit) {
            end += 1;
            while let Some(c) = chars.get(end).filter(|c| c.is_ascii_digit()) {
                fraction.push(*c);
                end += 1;
            }
        }
        out.push_str(&whole_in_kanji(&whole));
        if !fraction.is_empty() {
            out.push('点');
            out.extend(fraction.chars().map(digit_kanji));
        }
        if let Some(currency) = currency {
            out.push_str(currency);
        }
        i = end;
    }
    out
}

const DIGITS: [char; 10] = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

fn digit_kanji(c: char) -> char {
    DIGITS[c.to_digit(10).unwrap_or(0) as usize]
}

/// A whole number in kanji, by groups of four digits (万, 億, 兆, 京); one too long for that is read digit by digit.
fn whole_in_kanji(digits: &str) -> String {
    let digits = digits.trim_start_matches('0');
    if digits.is_empty() {
        return "零".into();
    }
    const GROUPS: [&str; 5] = ["", "万", "億", "兆", "京"];
    if digits.len() > GROUPS.len() * 4 {
        return digits.chars().map(digit_kanji).collect();
    }
    let chars: Vec<char> = digits.chars().collect();
    let mut groups: Vec<&[char]> = chars.rchunks(4).collect();
    groups.reverse();
    let mut out = String::new();
    let count = groups.len();
    for (g, group) in groups.iter().enumerate() {
        let value: u32 = group
            .iter()
            .fold(0, |n, c| n * 10 + c.to_digit(10).unwrap_or(0));
        if value == 0 {
            continue;
        }
        out.push_str(&under_ten_thousand(value));
        out.push_str(GROUPS[count - g - 1]);
    }
    out
}

/// 1 to 9999 in kanji: `千二百三十四`. A one before 十, 百 and 千 is not written.
fn under_ten_thousand(value: u32) -> String {
    let mut out = String::new();
    for (unit, place) in [('千', 1000), ('百', 100), ('十', 10)] {
        let d = value / place % 10;
        if d == 0 {
            continue;
        }
        if d > 1 {
            out.push(DIGITS[d as usize]);
        }
        out.push(unit);
    }
    let ones = value % 10;
    if ones > 0 {
        out.push(DIGITS[ones as usize]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_symbol_table_is_sorted_as_the_models_have_it() {
        let middle = &SYMBOLS[1..SYMBOLS.len() - 9];
        assert!(middle.windows(2).all(|w| w[0] < w[1]));
        assert_eq!(symbol_id("_"), 0);
        assert_eq!(symbol_id("N"), 5);
        assert_eq!(symbol_id("a"), 8);
        assert_eq!(symbol_id("UNK"), 111);
        assert_eq!(symbol_id("nonsense"), 111);
    }

    #[test]
    fn numbers_are_written_in_kanji() {
        assert_eq!(numbers_in_kanji("1"), "一");
        assert_eq!(numbers_in_kanji("10"), "十");
        assert_eq!(numbers_in_kanji("1234"), "千二百三十四");
        assert_eq!(numbers_in_kanji("10000"), "一万");
        assert_eq!(numbers_in_kanji("11000000"), "千百万");
        assert_eq!(numbers_in_kanji("1,200.5円"), "千二百点五円");
        assert_eq!(numbers_in_kanji("$30"), "三十ドル");
        assert_eq!(numbers_in_kanji("0"), "零");
        assert_eq!(numbers_in_kanji("3,14"), "三,十四");
        assert_eq!(numbers_in_kanji("100億"), "百億");
    }

    #[test]
    fn the_text_keeps_only_what_the_models_read() {
        assert_eq!(clean("こんにちは、世界！"), "こんにちは,世界!");
        assert_eq!(clean("「ＡＢＣ」と言った…"), "''と言った...");
        assert_eq!(clean("2026年12月4日"), "二千二十六年十二月四日");
        assert_eq!(clean("ﾃｽﾄ～です"), "テストーです");
        assert_eq!(clean("Hello"), "");
    }

    #[test]
    fn kana_become_phonemes() {
        let p = |k: &str| kana_phonemes(k).join(" ");
        assert_eq!(p("コンニチワ"), "k o N n i ch i w a");
        assert_eq!(p("キョート"), "ky o o t o");
        assert_eq!(p("ガッコー"), "g a q k o o");
        assert_eq!(p("ティーシャツ"), "t i i sh a ts u");
        assert_eq!(p("ー"), "ー");
    }

    #[test]
    fn phonemes_are_shared_among_characters() {
        assert_eq!(share(5, 2), vec![3, 2]);
        assert_eq!(share(1, 3), vec![1, 0, 0]);
        assert_eq!(share(0, 0), Vec::<usize>::new());
    }

    #[test]
    fn a_reading_is_put_together_from_its_words() {
        let words = vec![
            Word {
                text: "今日".into(),
                phonemes: kana_phonemes("キョー"),
            },
            Word {
                text: ",".into(),
                phonemes: vec![",".into()],
            },
            Word {
                text: "ー".into(),
                phonemes: kana_phonemes("ー"),
            },
        ];
        let pitched = vec![("ky".into(), 0), ("o".into(), 1), ("o".into(), 1)];
        let reading = reading(&words, &pitched);
        assert_eq!(reading.text, "今日,ー");
        assert_eq!(reading.phonemes, ["_", "ky", "o", "o", ",", ",", "_"]);
        assert_eq!(reading.tones, [0, 0, 1, 1, 0, 0, 0]);
        assert_eq!(reading.per_char, [1, 2, 1, 1, 1, 1]);

        let input = reading.input();
        assert_eq!(input.phonemes.len(), 15);
        assert_eq!(input.phonemes[..4], [0, symbol_id("_"), 0, symbol_id("ky")]);
        assert_eq!(input.tones[5], 7);
        assert_eq!(input.per_token, [3, 4, 2, 2, 2, 2]);
        assert_eq!(input.per_token.iter().sum::<usize>(), input.phonemes.len());
    }

    /// With jpreprocess's dictionary, when a test has one (`SBV2_DICTIONARY`, from `scripts/fetch-test-assets.sh`).
    fn frontend() -> Option<Frontend> {
        let dir = std::env::var_os("SBV2_DICTIONARY")?;
        Some(Frontend::new(Path::new(&dir)).expect("the dictionary loads"))
    }

    #[test]
    fn japanese_is_read_with_its_accents() {
        let Some(frontend) = frontend() else {
            eprintln!("skipped: set SBV2_DICTIONARY (scripts/fetch-test-assets.sh)");
            return;
        };
        let reading = frontend.read("こんにちは。").unwrap();
        assert_eq!(reading.text, "こんにちは.");
        assert_eq!(reading.phonemes.join(" "), "_ k o N n i ch i w a . _");
        // Flat (heiban): low on the first mora, high after.
        assert_eq!(reading.tones, [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0]);
        assert_eq!(
            reading.per_char.iter().sum::<usize>(),
            reading.phonemes.len()
        );
        assert_eq!(reading.per_char.len(), reading.text.chars().count() + 2);

        // 箸 (high then low) and 橋 (low then high).
        let chopsticks = frontend.read("箸").unwrap();
        assert_eq!(chopsticks.phonemes.join(" "), "_ h a sh i _");
        assert_eq!(chopsticks.tones, [0, 1, 1, 0, 0, 0]);

        let long = frontend.read("東京タワーへ行きます、12時に。").unwrap();
        assert_eq!(long.per_char.iter().sum::<usize>(), long.phonemes.len());
        assert_eq!(long.per_char.len(), long.text.chars().count() + 2);
        assert!(long.text.contains("十二時"));
    }
}
