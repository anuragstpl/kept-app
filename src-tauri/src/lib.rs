//! Kept: the app's commands. The journal (logged days and settings) lives here and is saved
//! after every change; each command answers with a fresh view (days, periods, the next
//! period as a range, today's summary and insights), so the screens never count days
//! themselves. Nothing leaves the phone: there is no account and no server.

use kept_core::{insights, periods, predict, today, Date, Day, Insights, Journal, Lock, Period, Prediction, Today};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, State};

struct App {
    journal: Mutex<Journal>,
    data: PathBuf,
    cache: PathBuf,
}

type Res<T> = Result<T, String>;

impl App {
    fn path(&self) -> PathBuf {
        self.data.join("journal.json")
    }

    fn save(&self, j: &Journal) -> Res<()> {
        j.save(&self.path()).map_err(|e| format!("Could not save: {e}"))
    }
}

/// Settings as the screens see them: whether a lock is set, never its hash.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsView {
    cycle_hint: u32,
    period_hint: u32,
    remind_days: u32,
    discreet: bool,
    lock_on: bool,
    biometric: bool,
    last_backup: Option<Date>,
    onboarded: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    days: BTreeMap<Date, Day>,
    settings: SettingsView,
    periods: Vec<Period>,
    prediction: Option<Prediction>,
    today: Today,
    insights: Insights,
}

fn view(j: &Journal, now: Date) -> View {
    let ps = periods(j);
    let pred = predict(j, &ps, now);
    let s = &j.settings;
    View {
        days: j.days.clone(),
        settings: SettingsView {
            cycle_hint: s.cycle_hint,
            period_hint: s.period_hint,
            remind_days: s.remind_days,
            discreet: s.discreet,
            lock_on: s.lock.is_some(),
            biometric: s.lock.as_ref().map(|l| l.biometric).unwrap_or(false),
            last_backup: s.last_backup,
            onboarded: s.onboarded,
        },
        today: today(&ps, pred.as_ref(), now),
        insights: insights(j, &ps, now),
        prediction: pred,
        periods: ps,
    }
}

fn date(s: &str) -> Res<Date> {
    Date::parse(s).ok_or_else(|| format!("not a date: {s}"))
}

fn change(state: &State<App>, now: &str, f: impl FnOnce(&mut Journal, Date) -> Res<()>) -> Res<View> {
    let now = date(now)?;
    let mut j = state.journal.lock().unwrap();
    let mut next = j.clone();
    f(&mut next, now)?;
    state.save(&next)?;
    *j = next;
    Ok(view(&j, now))
}

#[tauri::command]
fn state(state: State<App>, now: String) -> Res<View> {
    let now = date(&now)?;
    let j = state.journal.lock().unwrap();
    Ok(view(&j, now))
}

#[tauri::command]
fn save_day(state: State<App>, now: String, day: String, entry: Day) -> Res<View> {
    change(&state, &now, |j, now| {
        let d = date(&day)?;
        if d > now {
            return Err("You can't log a day that hasn't happened yet.".into());
        }
        j.set_day(d, entry);
        Ok(())
    })
}

/// First run: what the person knows about their last period and usual cycle.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Onboard {
    last_start: Option<String>,
    period_days: u32,
    cycle_days: u32,
}

#[tauri::command]
fn onboard(state: State<App>, now: String, answers: Onboard) -> Res<View> {
    change(&state, &now, |j, now| {
        j.settings.period_hint = answers.period_days.clamp(1, 12);
        j.settings.cycle_hint = answers.cycle_days.clamp(15, 60);
        if let Some(s) = answers.last_start.as_deref().filter(|s| !s.is_empty()) {
            let start = date(s)?;
            if start > now || now.since(start) > 120 {
                return Err("Pick a start date in the last four months.".into());
            }
            for k in 0..j.settings.period_hint as i64 {
                let d = start.add(k);
                if d > now {
                    break;
                }
                let mut day = j.day(d).cloned().unwrap_or_default();
                if day.flow.is_none() {
                    day.flow = Some(if k < 2 { kept_core::Flow::Medium } else { kept_core::Flow::Light });
                }
                j.set_day(d, day);
            }
        }
        j.settings.onboarded = true;
        Ok(())
    })
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct SettingsPatch {
    cycle_hint: Option<u32>,
    period_hint: Option<u32>,
    remind_days: Option<u32>,
    discreet: Option<bool>,
}

#[tauri::command]
fn set_settings(state: State<App>, now: String, patch: SettingsPatch) -> Res<View> {
    change(&state, &now, |j, _| {
        let s = &mut j.settings;
        if let Some(v) = patch.cycle_hint {
            s.cycle_hint = v.clamp(15, 60);
        }
        if let Some(v) = patch.period_hint {
            s.period_hint = v.clamp(1, 12);
        }
        if let Some(v) = patch.remind_days {
            s.remind_days = v.min(7);
        }
        if let Some(v) = patch.discreet {
            s.discreet = v;
        }
        Ok(())
    })
}

/// Sets or clears the app lock. `salt` comes from the screens' secure random source.
#[tauri::command]
fn set_lock(state: State<App>, now: String, pin: Option<String>, salt: String, biometric: bool) -> Res<View> {
    change(&state, &now, |j, _| {
        j.settings.lock = match pin {
            None => None,
            Some(p) => Some(Lock::new(&p, &salt, biometric).ok_or("Use 4 to 8 digits.")?),
        };
        Ok(())
    })
}

#[tauri::command]
fn set_biometric(state: State<App>, now: String, on: bool) -> Res<View> {
    change(&state, &now, |j, _| {
        if let Some(l) = j.settings.lock.as_mut() {
            l.biometric = on;
        }
        Ok(())
    })
}

#[tauri::command]
fn check_pin(state: State<App>, pin: String) -> bool {
    let j = state.journal.lock().unwrap();
    j.settings.lock.as_ref().map(|l| l.check(&pin)).unwrap_or(true)
}

/// Writes a backup file for the share sheet (the person picks where it goes).
#[tauri::command]
fn export_backup(state: State<App>, now: String) -> Res<String> {
    let now_d = date(&now)?;
    let json = {
        let mut j = state.journal.lock().unwrap();
        let mut next = j.clone();
        next.settings.last_backup = Some(now_d);
        state.save(&next)?;
        *j = next;
        j.backup_json()
    };
    let dir = state.cache.join("share");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("kept-backup-{now_d}.json"));
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn restore(state: State<App>, now: String, json: String) -> Res<View> {
    if json.len() > 20_000_000 {
        return Err("That file is too big to be a Kept backup.".into());
    }
    change(&state, &now, |j, _| {
        *j = Journal::from_backup(&json, &j.settings)?;
        Ok(())
    })
}

/// Deletes every logged day and setting, and the lock.
#[tauri::command]
fn erase(state: State<App>, now: String) -> Res<View> {
    let _ = std::fs::remove_dir_all(state.cache.join("share"));
    change(&state, &now, |j, _| {
        *j = Journal::new();
        Ok(())
    })
}

fn app_dirs(app: &tauri::App) -> (PathBuf, PathBuf) {
    let p = app.path();
    let data = p.app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("kept"));
    let cache = p.app_cache_dir().unwrap_or_else(|_| data.join("cache"));
    (data, cache)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_mobilekit::init())
        .plugin(tauri_plugin_notification::init());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_biometric::init());
    builder
        .setup(|app| {
            let (data, cache) = app_dirs(app);
            let _ = std::fs::create_dir_all(&data);
            let _ = std::fs::create_dir_all(&cache);
            let journal = Journal::load(&data.join("journal.json"));
            app.manage(App { journal: Mutex::new(journal), data, cache });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            state,
            save_day,
            onboard,
            set_settings,
            set_lock,
            set_biometric,
            check_pin,
            export_backup,
            restore,
            erase,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kept");
}
