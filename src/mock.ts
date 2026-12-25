// A stand-in for the Rust commands when the screens run in a plain browser (design work and
// screen tests on a computer). It follows the Rust engine closely enough to exercise every
// screen; the app itself always uses the real one (crates/kept-core).
// ?sample=1 starts with six months of logs; ?today=YYYY-MM-DD pins the date.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Day = { flow: string | null; symptoms: string[]; mood: string | null; note: string };

function parse(s: string): number {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
}
function fmt(n: number): string {
  return new Date(n * 86400000).toISOString().slice(0, 10);
}

export function mockBackend(): (cmd: string, args?: Record<string, unknown>) => Promise<unknown> {
  const q = new URLSearchParams(location.search);
  if (q.get("today")) (window as any).__keptToday = q.get("today");
  const j: { days: Record<string, Day>; settings: any } = {
    days: {},
    settings: { cycleHint: 28, periodHint: 5, remindDays: 2, discreet: false, lock: null, lastBackup: null, onboarded: false },
  };
  if (q.get("sample")) {
    j.settings.onboarded = true;
    const starts = ["2026-06-18", "2026-07-15", "2026-08-13", "2026-09-13", "2026-10-10", "2026-11-07", "2026-12-04"];
    starts.forEach((s, i) => {
      for (let k = 0; k < 5; k++) {
        j.days[fmt(parse(s) + k)] = {
          flow: k < 2 ? "heavy" : k < 4 ? "medium" : "light",
          symptoms: k < 2 && i !== 3 ? ["cramps", ...(k === 0 ? ["tired"] : [])] : [],
          mood: k === 1 ? "low" : null,
          note: "",
        };
      }
    });
    j.days["2026-12-12"] = { flow: null, symptoms: ["headache"], mood: "calm", note: "" };
  }

  const periods = () => {
    const out: { start: string; end: string }[] = [];
    for (const d of Object.keys(j.days).sort()) {
      const f = j.days[d].flow;
      if (!f || f === "spotting") continue;
      const last = out[out.length - 1];
      if (last && parse(d) - parse(last.end) <= 2) last.end = d;
      else out.push({ start: d, end: d });
    }
    return out;
  };
  const view = (now: string) => {
    const ps = periods();
    const cycles = ps.slice(1).map((p, i) => ({ start: ps[i].start, length: parse(p.start) - parse(ps[i].start) }));
    const use = cycles.filter((c) => c.length >= 15 && c.length <= 60).slice(-6);
    const lens = use.map((c) => c.length);
    const mean = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
    const fin = ps.filter((p) => parse(now) - parse(p.end) >= 2).map((p) => parse(p.end) - parse(p.start) + 1).filter((d) => d <= 12);
    let prediction: any = null;
    const last = ps[ps.length - 1];
    if (last) {
      const cycle = lens.length ? mean(lens) : j.settings.cycleHint;
      const shortest = lens.length ? Math.min(...lens) : cycle;
      const longest = lens.length ? Math.max(...lens) : cycle;
      const based = lens.length;
      const spread = based === 0 ? 3 : based < 3 ? 2 : 1;
      const next = parse(last.start) + cycle;
      let e = parse(last.start) + shortest;
      let l = parse(last.start) + longest;
      if (next - e < spread) e = next - spread;
      if (l - next < spread) l = next + spread;
      prediction = { next: fmt(next), earliest: fmt(e), latest: fmt(l), cycle, period: fin.length ? mean(fin.slice(-6)) : j.settings.periodHint, basedOn: based, shortest, longest };
    }
    const lastBefore = [...ps].reverse().find((p) => p.start <= now);
    const inPeriod = !!lastBefore && parse(now) - parse(lastBefore.end) <= 1;
    const today = {
      date: now,
      cycleDay: lastBefore ? parse(now) - parse(lastBefore.start) + 1 : null,
      inPeriod,
      periodDay: inPeriod && lastBefore ? parse(now) - parse(lastBefore.start) + 1 : null,
      daysUntil: prediction ? parse(prediction.next) - parse(now) : null,
      lateBy: prediction && parse(now) > parse(prediction.latest) && !inPeriod ? parse(now) - parse(prediction.latest) : null,
    };
    const patterns: any[] = [];
    if (use.length >= 2) {
      for (const sym of ["cramps", "headache", "bloating", "tired"]) {
        const hist: number[] = Array(61).fill(0);
        let withN = 0;
        for (const c of use) {
          let any = false;
          for (let k = 0; k < c.length; k++) {
            const d = j.days[fmt(parse(c.start) + k)];
            if (d?.symptoms.includes(sym)) {
              hist[k + 1]++;
              any = true;
            }
          }
          if (any) withN++;
        }
        if (withN < 2) continue;
        const need = Math.max(2, Math.ceil(withN / 2));
        const days = hist.map((v, i) => (v >= need ? i : -1)).filter((i) => i > 0);
        if (days.length) patterns.push({ symptom: sym, cyclesWith: withN, cyclesTotal: use.length, fromDay: days[0], toDay: days[days.length - 1] });
      }
    }
    return {
      days: j.days,
      settings: { ...j.settings, lockOn: !!j.settings.lock, biometric: false, lock: undefined },
      periods: ps,
      prediction,
      today,
      insights: {
        cycles: use,
        average: lens.length ? mean(lens) : null,
        shortest: lens.length ? Math.min(...lens) : null,
        longest: lens.length ? Math.max(...lens) : null,
        period: fin.length ? mean(fin.slice(-6)) : null,
        patterns: patterns.slice(0, 3),
      },
    };
  };

  return async (cmd, a: any = {}) => {
    const now = a.now as string;
    switch (cmd) {
      case "state":
        break;
      case "save_day":
        if (a.day > now) throw new Error("You can't log a day that hasn't happened yet.");
        if (!a.entry.flow && !a.entry.symptoms.length && !a.entry.mood && !a.entry.note.trim()) delete j.days[a.day];
        else j.days[a.day] = a.entry;
        break;
      case "onboard":
        j.settings.periodHint = a.answers.periodDays;
        j.settings.cycleHint = a.answers.cycleDays;
        if (a.answers.lastStart) for (let k = 0; k < a.answers.periodDays; k++) {
          const d = fmt(parse(a.answers.lastStart) + k);
          if (d > now) break;
          j.days[d] = { flow: k < 2 ? "medium" : "light", symptoms: [], mood: null, note: "" };
        }
        j.settings.onboarded = true;
        break;
      case "set_settings":
        Object.assign(j.settings, Object.fromEntries(Object.entries(a.patch).filter(([, v]) => v !== undefined)));
        break;
      case "set_lock":
        j.settings.lock = a.pin ? { pin: a.pin } : null;
        break;
      case "set_biometric":
        break;
      case "check_pin":
        return j.settings.lock?.pin === a.pin;
      case "export_backup":
        j.settings.lastBackup = now;
        return "/tmp/kept-backup.json";
      case "restore":
        throw new Error("Restore works in the app");
      case "erase":
        j.days = {};
        j.settings = { cycleHint: 28, periodHint: 5, remindDays: 2, discreet: false, lock: null, lastBackup: null, onboarded: false };
        break;
      default:
        throw new Error(`unknown command ${cmd}`);
    }
    return view(now);
  };
}
