# Kept

A private period tracker for Android and iPhone. Log your period, symptoms, mood and notes;
Kept shows your cycle day and when the next period is likely, as an honest range worked out
from your own cycles, never a single promised date.

- **On your phone only:** no account and no server. Cloud backup is off on Android.
- **App lock:** a PIN, plus fingerprint or Face ID.
- **Discreet icon:** switch to a plain calendar icon ("Days" on Android).
- **Backup to a file** you choose, restore from one, and delete everything with one tap.
- **Insights:** cycle lengths, average period, and symptom patterns ("Cramps on days 1–2 in
  5 of your 6 cycles").
- **Reminders** a few days before the likely range; the notification only says "Kept".
- Free, with one non-personalised banner ad (AdMob). No tracking prompt.

Kept is not a medical device and not birth control.

## Layout

| Path | What |
| --- | --- |
| `crates/kept-core` | The day log, periods and cycles, the prediction range and symptom patterns (with tests) |
| `src-tauri` | Tauri 2 app: the commands the screens call, saved as one JSON file |
| `src` | The screens (TypeScript, no framework); `mock.ts` stands in for the commands in a browser |
| `plugins/mobilekit` | Native bits: AdMob banner (non-personalised), safe areas, share sheet, launcher icon switch |
| `scripts/smoke` | Emulator / simulator walkthroughs and store screenshots |

## Build

```
npm ci
npm run tauri android build -- --debug --apk --target aarch64
npm run ios:init && npm run tauri ios build -- --debug --target aarch64-sim
```

Tests: `cargo test --manifest-path crates/kept-core/Cargo.toml`.
Screens in a browser: `npm run dev`, then open `/?sample=1`.
