//! Periods and cycles found in the journal, the next period as a range (never a single
//! promised date), and the patterns in logged symptoms.

use crate::date::Date;
use crate::journal::{Journal, SYMPTOMS};
use serde::Serialize;

/// Consecutive days with flow (one unlogged day in the middle is allowed).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
pub struct Period {
    pub start: Date,
    pub end: Date,
}

impl Period {
    pub fn days(&self) -> u32 {
        (self.end.since(self.start) + 1) as u32
    }
}

pub fn periods(j: &Journal) -> Vec<Period> {
    let mut out: Vec<Period> = Vec::new();
    for (&date, day) in &j.days {
        if !day.flow.map(|f| f.is_period()).unwrap_or(false) {
            continue;
        }
        match out.last_mut() {
            Some(p) if date.since(p.end) <= 2 => p.end = date,
            _ => out.push(Period { start: date, end: date }),
        }
    }
    out
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
pub struct Cycle {
    pub start: Date,
    pub length: u32,
}

/// Cycles between period starts. Very short or very long gaps (likely a missed log) are
/// left out of averages.
pub fn cycles(ps: &[Period]) -> Vec<Cycle> {
    ps.windows(2).map(|w| Cycle { start: w[0].start, length: w[1].start.since(w[0].start) as u32 }).collect()
}

fn usable(cs: &[Cycle]) -> Vec<Cycle> {
    let ok: Vec<Cycle> = cs.iter().copied().filter(|c| (15..=60).contains(&c.length)).collect();
    ok[ok.len().saturating_sub(6)..].to_vec()
}

#[derive(Clone, PartialEq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prediction {
    /// The most likely first day of the next period.
    pub next: Date,
    pub earliest: Date,
    pub latest: Date,
    pub cycle: u32,
    pub period: u32,
    /// How many of your own cycles this is based on (0: on what you told us at the start).
    pub based_on: u32,
    pub shortest: u32,
    pub longest: u32,
}

fn mean(xs: &[u32]) -> u32 {
    if xs.is_empty() {
        return 0;
    }
    ((xs.iter().sum::<u32>() as f64) / xs.len() as f64).round() as u32
}

pub fn predict(j: &Journal, ps: &[Period], today: Date) -> Option<Prediction> {
    let last = *ps.last()?;
    let cs = usable(&cycles(ps));
    let lens: Vec<u32> = cs.iter().map(|c| c.length).collect();
    // A period that may still be going (it touches today or yesterday) isn't measured yet.
    let finished: Vec<u32> = ps
        .iter()
        .filter(|p| today.since(p.end) >= 2)
        .map(|p| p.days())
        .filter(|&d| d <= 12)
        .collect();
    let period = if finished.is_empty() {
        j.settings.period_hint.clamp(1, 12)
    } else {
        mean(&finished[finished.len().saturating_sub(6)..])
    };
    let (cycle, shortest, longest, based_on) = if lens.is_empty() {
        let h = j.settings.cycle_hint.clamp(15, 60);
        (h, h, h, 0)
    } else {
        (mean(&lens), *lens.iter().min().unwrap(), *lens.iter().max().unwrap(), lens.len() as u32)
    };
    let next = last.start.add(cycle as i64);
    let mut earliest = last.start.add(shortest as i64);
    let mut latest = last.start.add(longest as i64);
    // With little history, say so with a wider range.
    let spread = match based_on {
        0 => 3,
        1 | 2 => 2,
        _ => 1,
    };
    if next.since(earliest) < spread {
        earliest = next.add(-spread);
    }
    if latest.since(next) < spread {
        latest = next.add(spread);
    }
    Some(Prediction { next, earliest, latest, cycle, period, based_on, shortest, longest })
}

#[derive(Clone, PartialEq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Today {
    pub date: Date,
    pub cycle_day: Option<u32>,
    pub in_period: bool,
    pub period_day: Option<u32>,
    /// Days until the most likely start (0 = today, negative once it has passed).
    pub days_until: Option<i64>,
    /// Days past the end of the likely range, when the period hasn't come yet.
    pub late_by: Option<i64>,
}

pub fn today(ps: &[Period], pred: Option<&Prediction>, today: Date) -> Today {
    let last = ps.iter().rev().find(|p| p.start <= today).copied();
    // A period is "on" while today or yesterday has flow logged (people don't log every day).
    let in_period = last.map(|p| today.since(p.end) <= 1).unwrap_or(false);
    let cycle_day = last.map(|p| (today.since(p.start) + 1) as u32);
    let period_day = if in_period { last.map(|p| (today.since(p.start) + 1) as u32) } else { None };
    let days_until = pred.map(|p| p.next.since(today));
    let late_by = pred.and_then(|p| {
        let past = today.since(p.latest);
        (past > 0 && !in_period).then_some(past)
    });
    Today { date: today, cycle_day, in_period, period_day, days_until, late_by }
}

#[derive(Clone, PartialEq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pattern {
    pub symptom: String,
    pub cycles_with: u32,
    pub cycles_total: u32,
    pub from_day: u32,
    pub to_day: u32,
}

#[derive(Clone, PartialEq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Insights {
    pub cycles: Vec<Cycle>,
    pub average: Option<u32>,
    pub shortest: Option<u32>,
    pub longest: Option<u32>,
    pub period: Option<u32>,
    pub patterns: Vec<Pattern>,
}

pub fn insights(j: &Journal, ps: &[Period], today: Date) -> Insights {
    let cs = usable(&cycles(ps));
    let lens: Vec<u32> = cs.iter().map(|c| c.length).collect();
    let finished: Vec<u32> =
        ps.iter().filter(|p| today.since(p.end) >= 2).map(|p| p.days()).filter(|&d| d <= 12).collect();
    let mut patterns = Vec::new();
    let total = cs.len() as u32;
    if total >= 2 {
        for &sym in SYMPTOMS {
            // for each cycle, which of its days had this symptom
            let mut hist = vec![0u32; 61];
            let mut with = 0;
            for c in &cs {
                let mut any = false;
                for k in 0..c.length {
                    let date = c.start.add(k as i64);
                    if j.day(date).map(|d| d.symptoms.iter().any(|s| s == sym)).unwrap_or(false) {
                        hist[(k + 1) as usize] += 1;
                        any = true;
                    }
                }
                if any {
                    with += 1;
                }
            }
            if with < 2 {
                continue;
            }
            let need = ((with + 1) / 2).max(2);
            let days: Vec<u32> = (1..=60u32).filter(|&k| hist[k as usize] >= need).collect();
            if let (Some(&from), Some(&to)) = (days.first(), days.last()) {
                if to - from <= 10 {
                    patterns.push(Pattern { symptom: sym.into(), cycles_with: with, cycles_total: total, from_day: from, to_day: to });
                }
            }
        }
        patterns.sort_by(|a, b| b.cycles_with.cmp(&a.cycles_with).then(a.from_day.cmp(&b.from_day)));
        patterns.truncate(3);
    }
    Insights {
        average: (!lens.is_empty()).then(|| mean(&lens)),
        shortest: lens.iter().min().copied(),
        longest: lens.iter().max().copied(),
        period: (!finished.is_empty()).then(|| mean(&finished[finished.len().saturating_sub(6)..])),
        cycles: cs,
        patterns,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::{Day, Flow};

    fn d(s: &str) -> Date {
        Date::parse(s).unwrap()
    }

    fn log_period(j: &mut Journal, start: &str, days: i64, cramps: bool) {
        for k in 0..days {
            let flow = if k < 2 { Flow::Heavy } else { Flow::Light };
            let symptoms = if cramps && k < 2 { vec!["cramps".to_string()] } else { vec![] };
            j.set_day(d(start).add(k), Day { flow: Some(flow), symptoms, ..Default::default() });
        }
    }

    fn sample() -> Journal {
        let mut j = Journal::new();
        // cycles of 27, 29, 31, 27, 28, 27 days; cramps on days 1-2 in five of them
        let starts = ["2026-06-03", "2026-06-30", "2026-07-29", "2026-08-29", "2026-09-25", "2026-10-23", "2026-11-19"];
        for (i, s) in starts.iter().enumerate() {
            log_period(&mut j, s, 5, i != 3);
        }
        j
    }

    #[test]
    fn finds_periods_and_allows_one_gap_day() {
        let mut j = Journal::new();
        log_period(&mut j, "2026-12-14", 2, false);
        // the 16th is unlogged, the 17th has flow: still the same period
        j.set_day(d("2026-12-17"), Day { flow: Some(Flow::Light), ..Default::default() });
        // spotting alone does not start a period
        j.set_day(d("2026-12-25"), Day { flow: Some(Flow::Spotting), ..Default::default() });
        let ps = periods(&j);
        assert_eq!(ps, vec![Period { start: d("2026-12-14"), end: d("2026-12-17") }]);
        assert_eq!(ps[0].days(), 4);
    }

    #[test]
    fn predicts_a_range_from_your_cycles() {
        let j = sample();
        let ps = periods(&j);
        assert_eq!(cycles(&ps).iter().map(|c| c.length).collect::<Vec<_>>(), vec![27, 29, 31, 27, 28, 27]);
        let p = predict(&j, &ps, d("2026-11-30")).unwrap();
        assert_eq!(p.cycle, 28);
        assert_eq!(p.period, 5);
        assert_eq!(p.based_on, 6);
        assert_eq!(p.next, d("2026-12-17"));
        assert_eq!(p.earliest, d("2026-12-16"));
        assert_eq!(p.latest, d("2026-12-20"));
    }

    #[test]
    fn first_period_uses_what_you_told_us() {
        let mut j = Journal::new();
        j.settings.cycle_hint = 30;
        j.settings.period_hint = 4;
        log_period(&mut j, "2026-12-14", 5, false);
        let ps = periods(&j);
        let p = predict(&j, &ps, d("2026-12-25")).unwrap();
        assert_eq!(p.based_on, 0);
        assert_eq!(p.next, d("2027-01-13"));
        assert_eq!(p.earliest, d("2027-01-10"));
        assert_eq!(p.latest, d("2027-01-16"));
        assert_eq!(p.period, 5); // measured from the finished period
        let t = today(&ps, Some(&p), d("2026-12-25"));
        assert_eq!(t.cycle_day, Some(12));
        assert_eq!(t.days_until, Some(19));
        assert!(!t.in_period);
        assert!(predict(&Journal::new(), &[], d("2026-12-25")).is_none());
    }

    #[test]
    fn in_period_and_late() {
        let mut j = Journal::new();
        log_period(&mut j, "2026-12-14", 3, false);
        let ps = periods(&j);
        let t = today(&ps, None, d("2026-12-16"));
        assert!(t.in_period);
        assert_eq!(t.period_day, Some(3));
        let p = predict(&j, &ps, d("2027-01-20")).unwrap();
        let t = today(&ps, Some(&p), d("2027-01-20"));
        // next is 14 Dec + 28 days = 11 Jan, the range ends 14 Jan: 6 days later than that
        assert_eq!(p.latest, d("2027-01-14"));
        assert_eq!(t.late_by, Some(6));
    }

    #[test]
    fn symptom_patterns() {
        let j = sample();
        let ps = periods(&j);
        let ins = insights(&j, &ps, d("2026-11-30"));
        assert_eq!(ins.average, Some(28));
        assert_eq!(ins.shortest, Some(27));
        assert_eq!(ins.longest, Some(31));
        assert_eq!(ins.period, Some(5));
        assert_eq!(ins.patterns.len(), 1);
        let p = &ins.patterns[0];
        assert_eq!((p.symptom.as_str(), p.cycles_with, p.cycles_total, p.from_day, p.to_day), ("cramps", 5, 6, 1, 2));
    }
}
