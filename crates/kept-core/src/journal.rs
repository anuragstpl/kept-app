//! The journal: one entry per logged day, plus settings. It is the only thing Kept stores,
//! as one JSON file on the phone.

use crate::date::Date;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Flow {
    Spotting,
    Light,
    Medium,
    Heavy,
}

impl Flow {
    /// Spotting is logged but does not start or continue a period on its own.
    pub fn is_period(self) -> bool {
        self != Flow::Spotting
    }
}

pub const SYMPTOMS: &[&str] = &[
    "cramps", "headache", "bloating", "tender_breasts", "back_pain", "acne", "tired", "nausea", "cravings",
    "trouble_sleeping",
];
pub const MOODS: &[&str] = &["happy", "calm", "low", "irritable", "anxious", "sensitive"];

#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Day {
    pub flow: Option<Flow>,
    pub symptoms: Vec<String>,
    pub mood: Option<String>,
    pub note: String,
}

impl Day {
    pub fn is_empty(&self) -> bool {
        self.flow.is_none() && self.symptoms.is_empty() && self.mood.is_none() && self.note.trim().is_empty()
    }

    /// Keeps only known symptoms and moods, each once, and a note of sensible length.
    pub fn cleaned(mut self) -> Day {
        let mut seen = Vec::new();
        for s in self.symptoms.drain(..) {
            if SYMPTOMS.contains(&s.as_str()) && !seen.contains(&s) {
                seen.push(s);
            }
        }
        self.symptoms = seen;
        if let Some(m) = &self.mood {
            if !MOODS.contains(&m.as_str()) {
                self.mood = None;
            }
        }
        self.note = self.note.trim().chars().take(500).collect();
        self
    }
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// What the person told us at the start, used until there are cycles to learn from.
    pub cycle_hint: u32,
    pub period_hint: u32,
    /// Remind this many days before the earliest likely start; 0 turns reminders off.
    pub remind_days: u32,
    pub discreet: bool,
    pub lock: Option<Lock>,
    pub last_backup: Option<Date>,
    pub onboarded: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            cycle_hint: 28,
            period_hint: 5,
            remind_days: 2,
            discreet: false,
            lock: None,
            last_backup: None,
            onboarded: false,
        }
    }
}

/// The app lock: a salted, stretched hash of the PIN (never the PIN itself), and whether the
/// phone's own fingerprint/face unlock may open the app too.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lock {
    pub salt: String,
    pub hash: String,
    pub biometric: bool,
}

const ROUNDS: u32 = 120_000;

fn stretch(salt: &str, pin: &str) -> String {
    let mut h = Sha256::digest(format!("{salt}:{pin}").as_bytes());
    for _ in 0..ROUNDS {
        let mut s = Sha256::new();
        s.update(h);
        s.update(salt.as_bytes());
        h = s.finalize();
    }
    h.iter().map(|b| format!("{b:02x}")).collect()
}

impl Lock {
    pub fn new(pin: &str, salt: &str, biometric: bool) -> Option<Lock> {
        if !(4..=8).contains(&pin.len()) || !pin.chars().all(|c| c.is_ascii_digit()) || salt.len() < 8 {
            return None;
        }
        Some(Lock { salt: salt.into(), hash: stretch(salt, pin), biometric })
    }

    pub fn check(&self, pin: &str) -> bool {
        // constant-time compare of the hex strings
        let a = stretch(&self.salt, pin);
        a.len() == self.hash.len() && a.bytes().zip(self.hash.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
    }
}

#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Journal {
    pub version: u32,
    pub days: BTreeMap<Date, Day>,
    pub settings: Settings,
}

impl Journal {
    pub fn new() -> Journal {
        Journal { version: 1, ..Default::default() }
    }

    pub fn set_day(&mut self, date: Date, day: Day) {
        let day = day.cleaned();
        if day.is_empty() {
            self.days.remove(&date);
        } else {
            self.days.insert(date, day);
        }
    }

    pub fn day(&self, date: Date) -> Option<&Day> {
        self.days.get(&date)
    }

    pub fn load(path: &Path) -> Journal {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<Journal>(&s).ok())
            .unwrap_or_else(Journal::new)
    }

    /// Writes to a temporary file first, so a crash mid-write never leaves half a journal.
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec(self)?)?;
        std::fs::rename(&tmp, path)
    }

    /// A backup file: the days and the cycle settings, never the lock (a backup opened on
    /// another phone should not need this phone's PIN, and the PIN hash stays here).
    pub fn backup_json(&self) -> String {
        let mut copy = self.clone();
        copy.settings.lock = None;
        serde_json::to_string_pretty(&Backup { app: "kept".into(), journal: copy }).unwrap_or_default()
    }

    /// Reads a backup file. The current lock and discreet-icon choice stay as they are.
    pub fn from_backup(json: &str, keep: &Settings) -> Result<Journal, String> {
        let b: Backup = serde_json::from_str(json).map_err(|_| "That file isn't a Kept backup.".to_string())?;
        if b.app != "kept" {
            return Err("That file isn't a Kept backup.".into());
        }
        let mut j = b.journal;
        j.days = j.days.into_iter().map(|(d, day)| (d, day.cleaned())).filter(|(_, d)| !d.is_empty()).collect();
        j.settings.lock = keep.lock.clone();
        j.settings.discreet = keep.discreet;
        j.settings.onboarded = true;
        j.settings.cycle_hint = j.settings.cycle_hint.clamp(15, 60);
        j.settings.period_hint = j.settings.period_hint.clamp(1, 12);
        j.version = 1;
        Ok(j)
    }
}

#[derive(Serialize, Deserialize)]
struct Backup {
    app: String,
    journal: Journal,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> Date {
        Date::parse(s).unwrap()
    }

    #[test]
    fn days_are_cleaned_and_empty_days_removed() {
        let mut j = Journal::new();
        j.set_day(
            d("2026-12-14"),
            Day {
                flow: Some(Flow::Heavy),
                symptoms: vec!["cramps".into(), "cramps".into(), "made_up".into()],
                mood: Some("nope".into()),
                note: "  hi  ".into(),
            },
        );
        let day = j.day(d("2026-12-14")).unwrap();
        assert_eq!(day.symptoms, vec!["cramps".to_string()]);
        assert_eq!(day.mood, None);
        assert_eq!(day.note, "hi");
        j.set_day(d("2026-12-14"), Day::default());
        assert!(j.days.is_empty());
    }

    #[test]
    fn pin_lock() {
        let l = Lock::new("2468", "salt-salt-1", true).unwrap();
        assert!(l.check("2468"));
        assert!(!l.check("2469"));
        assert!(Lock::new("12", "salt-salt-1", false).is_none());
        assert!(Lock::new("12ab", "salt-salt-1", false).is_none());
        assert!(!l.hash.contains("2468"));
    }

    #[test]
    fn backup_round_trip_without_the_lock() {
        let mut j = Journal::new();
        j.settings.onboarded = true;
        j.settings.lock = Lock::new("1234", "salty-salt", false);
        j.set_day(d("2026-11-16"), Day { flow: Some(Flow::Medium), ..Default::default() });
        let json = j.backup_json();
        assert!(!json.contains("salty-salt"));
        let keep = Settings::default();
        let back = Journal::from_backup(&json, &keep).unwrap();
        assert_eq!(back.days, j.days);
        assert!(back.settings.lock.is_none());
        assert!(Journal::from_backup("{\"app\":\"other\",\"journal\":{}}", &keep).is_err());
        assert!(Journal::from_backup("not json", &keep).is_err());
    }

    #[test]
    fn save_and_load() {
        let dir = std::env::temp_dir().join(format!("kept-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("journal.json");
        let mut j = Journal::new();
        j.set_day(d("2026-12-01"), Day { note: "x".into(), ..Default::default() });
        j.save(&p).unwrap();
        assert_eq!(Journal::load(&p), j);
        assert_eq!(Journal::load(&dir.join("missing.json")), Journal::new());
        std::fs::remove_dir_all(&dir).ok();
    }
}
