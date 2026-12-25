import "@fontsource/figtree/400.css";
import "@fontsource/figtree/500.css";
import "@fontsource/figtree/600.css";
import "@fontsource/figtree/700.css";
import "@fontsource/figtree/800.css";
import "./styles.css";
import { cancel, isPermissionGranted, requestPermission, Schedule, sendNotification } from "@tauri-apps/plugin-notification";
import { authenticate, checkStatus } from "@tauri-apps/plugin-biometric";
import { call, inApp, onMobile, platform, setLauncher, setMock, setupChrome, share } from "./native";
import { askIfDue, noteGoodMoment } from "./review";

// ---- Types (mirror the Rust side) ------------------------------------------------------

type Flow = "spotting" | "light" | "medium" | "heavy";
interface Day {
  flow: Flow | null;
  symptoms: string[];
  mood: string | null;
  note: string;
}
interface Period {
  start: string;
  end: string;
}
interface Prediction {
  next: string;
  earliest: string;
  latest: string;
  cycle: number;
  period: number;
  basedOn: number;
  shortest: number;
  longest: number;
}
interface Today {
  date: string;
  cycleDay: number | null;
  inPeriod: boolean;
  periodDay: number | null;
  daysUntil: number | null;
  lateBy: number | null;
}
interface Cycle {
  start: string;
  length: number;
}
interface Pattern {
  symptom: string;
  cyclesWith: number;
  cyclesTotal: number;
  fromDay: number;
  toDay: number;
}
interface Insights {
  cycles: Cycle[];
  average: number | null;
  shortest: number | null;
  longest: number | null;
  period: number | null;
  patterns: Pattern[];
}
interface Settings {
  cycleHint: number;
  periodHint: number;
  remindDays: number;
  discreet: boolean;
  lockOn: boolean;
  biometric: boolean;
  lastBackup: string | null;
  onboarded: boolean;
}
export interface View {
  days: Record<string, Day>;
  settings: Settings;
  periods: Period[];
  prediction: Prediction | null;
  today: Today;
  insights: Insights;
}

// ---- Words -------------------------------------------------------------------------------

const FLOWS: [Flow, string][] = [
  ["spotting", "Spotting"],
  ["light", "Light"],
  ["medium", "Medium"],
  ["heavy", "Heavy"],
];
const SYMPTOMS: [string, string][] = [
  ["cramps", "Cramps"],
  ["headache", "Headache"],
  ["bloating", "Bloating"],
  ["tender_breasts", "Tender breasts"],
  ["back_pain", "Back pain"],
  ["acne", "Acne"],
  ["tired", "Tired"],
  ["nausea", "Nausea"],
  ["cravings", "Cravings"],
  ["trouble_sleeping", "Trouble sleeping"],
];
const MOODS: [string, string][] = [
  ["happy", "Happy"],
  ["calm", "Calm"],
  ["low", "Low"],
  ["irritable", "Irritable"],
  ["anxious", "Anxious"],
  ["sensitive", "Sensitive"],
];
const word = (list: [string, string][], k: string) => list.find(([v]) => v === k)?.[1] ?? k;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---- Dates (always the phone's local calendar day) ---------------------------------------

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function parse(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}
function addDays(s: string, n: number): string {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return iso(d);
}
function diff(a: string, b: string): number {
  return Math.round((parse(a).getTime() - parse(b).getTime()) / 86400000);
}
function todayIso(): string {
  // Screen tests can pin "today" so screenshots are the same every run.
  const pinned = (window as unknown as { __keptToday?: string }).__keptToday;
  return pinned || iso(new Date());
}
function dm(s: string): string {
  const d = parse(s);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
function wdm(s: string): string {
  const d = parse(s);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
function range(a: string, b: string): string {
  const x = parse(a);
  const y = parse(b);
  if (x.getMonth() === y.getMonth()) return `${x.getDate()}–${y.getDate()} ${MONTHS[x.getMonth()]}`;
  return `${dm(a)} – ${dm(b)}`;
}
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// ---- State --------------------------------------------------------------------------------

let view: View;
let tab: "today" | "calendar" | "insights" = "today";
let calMonth = { y: 0, m: 0 };
let selDay: string | null = null;
let locked = false;
let hiddenAt = 0;

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

async function load(): Promise<void> {
  view = await call<View>("state", { now: todayIso() });
}

async function act(cmd: string, args: Record<string, unknown> = {}): Promise<boolean> {
  try {
    view = await call<View>(cmd, { now: todayIso(), ...args });
    render();
    void syncReminder();
    return true;
  } catch (e) {
    toast(String(e).replace(/^Error: /, ""));
    return false;
  }
}

function toast(text: string, ms = 2600): void {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout((toast as unknown as { h?: number }).h);
  (toast as unknown as { h?: number }).h = window.setTimeout(() => (t.hidden = true), ms);
}

// ---- Rendering ----------------------------------------------------------------------------

function render(): void {
  if (!view.settings.onboarded) {
    renderOnboarding();
    return;
  }
  $("onboard").hidden = true;
  $("btn-lock-now").hidden = !view.settings.lockOn;
  renderToday();
  renderCalendar();
  renderInsights();
}

const ARC = (cx: number, cy: number, r: number, a0: number, a1: number) => {
  const p = (a: number) => [cx + r * Math.sin((a * Math.PI) / 180), cy - r * Math.cos((a * Math.PI) / 180)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  return `M${x0.toFixed(2)},${y0.toFixed(2)} A${r},${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
};

function ringSvg(): string {
  const t = view.today;
  const p = view.prediction;
  const n = Math.max(15, Math.min(60, p?.cycle ?? view.settings.cycleHint));
  const day = t.cycleDay;
  const periodLen = p?.period ?? view.settings.periodHint;
  const gap = n > 40 ? 1.2 : 1.8;
  let segs = "";
  for (let i = 0; i < n; i++) {
    const a0 = (i * 360) / n + gap / 2;
    const a1 = ((i + 1) * 360) / n - gap / 2;
    const d = i + 1;
    let col = "#f3e6ea";
    if (day !== null) {
      if (d <= periodLen && d <= Math.max(day, periodLen)) col = "#b8324f";
      else if (d < day) col = "#e6c3cc";
    }
    segs += `<path d="${ARC(120, 120, 104, a0, a1)}" fill="none" stroke="${col}" stroke-width="20"/>`;
  }
  if (day !== null) {
    const a = ((Math.min(day, n) - 0.5) * 360) / n;
    const x = 120 + 104 * Math.sin((a * Math.PI) / 180);
    const y = 120 - 104 * Math.cos((a * Math.PI) / 180);
    segs += `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="15" fill="#fff" stroke="#2b1d2a" stroke-width="3"/><text x="${x.toFixed(2)}" y="${(y + 4.5).toFixed(2)}" text-anchor="middle" font-size="12" font-weight="800" fill="#2b1d2a" font-family="Figtree, sans-serif">${day}</text>`;
  }
  return `<svg width="240" height="240" viewBox="0 0 240 240" aria-hidden="true">${segs}</svg>`;
}

function ringWords(): { kicker: string; num: string; line: string; late: boolean; label: string } {
  const t = view.today;
  if (t.cycleDay === null) {
    return { kicker: "Welcome", num: "–", line: "Log your period to start", late: false, label: "No period logged yet" };
  }
  if (t.inPeriod && t.periodDay !== null) {
    return { kicker: "Period day", num: String(t.periodDay), line: `Cycle day ${t.cycleDay}`, late: false, label: `Period day ${t.periodDay}` };
  }
  let line = "";
  let late = false;
  if (t.lateBy !== null) {
    line = `${plural(t.lateBy, "day")} later than your usual range`;
    late = true;
  } else if (t.daysUntil !== null) {
    if (t.daysUntil > 1) line = `Period in about ${t.daysUntil} days`;
    else if (t.daysUntil === 1) line = "Period could start tomorrow";
    else if (t.daysUntil === 0) line = "Period could start today";
    else line = "Period could start any day";
  }
  return { kicker: "Cycle day", num: String(t.cycleDay), line, late, label: `Cycle day ${t.cycleDay}. ${line}` };
}

function renderToday(): void {
  const w = ringWords();
  $("ring").innerHTML = `${ringSvg()}<div class="ring-mid" role="img" aria-label="${esc(w.label)}"><div class="ring-kicker">${w.kicker}</div><div class="ring-num">${w.num}</div><div class="ring-line${w.late ? " late" : ""}">${esc(w.line)}</div></div>`;

  const p = view.prediction;
  const t = view.today;
  let card = "";
  if (t.inPeriod && t.periodDay !== null && p) {
    card = `<div class="card-head"><span class="card-title">Period day ${t.periodDay}</span><span class="card-side">usually ${plural(p.period, "day")}</span></div>
      <div class="card-text">Log each day's flow so Kept can learn how long your periods last. The next one is worked out from today's start.</div>`;
  } else if (p && t.lateBy !== null) {
    card = `<div class="card-head"><span class="card-title">Later than usual</span><span class="card-side">${plural(t.lateBy, "day")} past ${dm(p.latest)}</span></div>
      <div class="card-text">Kept expected your period ${range(p.earliest, p.latest)}. Cycles sometimes run long, from stress, travel or illness. Log the first day when it comes, and talk to a doctor if anything worries you.</div>`;
  } else if (p) {
    const span = diff(p.latest, p.earliest) + 1;
    const pos = Math.round((diff(p.next, p.earliest) / Math.max(1, span - 1)) * 4);
    const bars = [0, 1, 2, 3, 4].map((i) => `<span class="${i === pos ? "likely" : Math.abs(i - pos) === 1 ? "mid" : ""}"></span>`).join("");
    const why =
      p.basedOn >= 2
        ? `Your last ${p.basedOn} cycles ran ${p.shortest === p.longest ? p.shortest : `${p.shortest}–${p.longest}`} days, so Kept shows a range, not a promise.`
        : p.basedOn === 1
          ? "Based on your last cycle. The range narrows as you log more."
          : "Based on what you told Kept. It learns from your own cycles as you log them.";
    card = `<div class="card-head"><span class="card-title">Next period: ${range(p.earliest, p.latest)}</span><span class="card-side">most likely ${dm(p.next)}</span></div>
      <div class="range" aria-hidden="true">${bars}</div><div class="card-text">${why}</div>`;
  } else {
    card = `<div class="card-head"><span class="card-title">No prediction yet</span></div><div class="card-text">Log the first day of your period with the Period button. Kept works out the rest.</div>`;
  }
  $("next-card").innerHTML = card;

  const now = todayIso();
  $("today-label").textContent = wdm(now);
  const d = view.days[now];
  const flowWord = d?.flow ? word(FLOWS, d.flow) : "";
  const tile = (id: string, label: string, icon: string, on: boolean, done: boolean, sub = "") =>
    `<button id="${id}" class="tile${on ? " on" : ""}${done ? " done" : ""}">${icon}${label}${sub ? `<small>${esc(sub)}</small>` : ""}</button>`;
  $("log-tiles").innerHTML =
    tile("t-period", "Period", `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3C9 8 6 11.5 6 15a6 6 0 0 0 12 0c0-3.5-3-7-6-12z"/></svg>`, !!d?.flow && d.flow !== "spotting", false, flowWord) +
    tile("t-symptoms", "Symptoms", `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/></svg>`, false, !!d?.symptoms.length, d?.symptoms.length ? String(d.symptoms.length) : "") +
    tile("t-mood", "Mood", `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.2 1.8 3.5 1.8 3.5-1.8 3.5-1.8M9 9.5h.01M15 9.5h.01"/></svg>`, false, !!d?.mood, d?.mood ? word(MOODS, d.mood) : "") +
    tile("t-note", "Note", `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h11l3 3v13H5z"/><path d="M9 11h6M9 15h4"/></svg>`, false, !!d?.note, "");

  const s = view.settings;
  $("remind-card").innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#5c4a5a" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/></svg>
    <div class="grow"><div class="row-title">${s.remindDays > 0 ? `Remind me ${plural(s.remindDays, "day")} before` : "Reminder before your period"}</div><div class="row-sub">The notification just says "${s.discreet ? "Days" : "Kept"}"</div></div>
    <button id="remind-switch" class="switch" role="switch" aria-checked="${s.remindDays > 0}" aria-label="Period reminder"></button>`;
}

function renderCalendar(): void {
  const { y, m } = calMonth;
  $("cal-title").textContent = `${MONTHS_LONG[m]} ${y}`;
  const first = new Date(y, m, 1, 12);
  const offset = (first.getDay() + 6) % 7; // Monday first
  const start = iso(new Date(y, m, 1 - offset, 12));
  const now = todayIso();
  const p = view.prediction;
  // expected days: the likely range, and the likely period after the most likely start
  const expected = new Set<string>();
  const likely = new Set<string>();
  if (p && !view.today.inPeriod) {
    for (let d = p.earliest; d <= p.latest; d = addDays(d, 1)) expected.add(d);
    for (let k = 0; k < p.period; k++) expected.add(addDays(p.next, k));
    likely.add(p.next);
    // and the cycle after that, faintly
    const n2 = addDays(p.next, p.cycle);
    for (let k = 0; k < p.period; k++) expected.add(addDays(n2, k));
  } else if (p && view.today.inPeriod) {
    const n2 = p.next;
    for (let k = 0; k < p.period; k++) expected.add(addDays(n2, k));
  }
  let html = "";
  let cur = start;
  for (let w = 0; w < 6; w++) {
    if (w === 5 && parse(cur).getMonth() !== m) break;
    html += `<div class="cal-row">`;
    for (let i = 0; i < 7; i++) {
      const d = view.days[cur];
      const cls = ["cal-day"];
      const dt = parse(cur);
      if (dt.getMonth() !== m) cls.push("other");
      let label = wdm(cur);
      if (d?.flow && d.flow !== "spotting") {
        cls.push("period");
        label += `, period, ${word(FLOWS, d.flow).toLowerCase()} flow`;
      } else if (d?.flow === "spotting") {
        cls.push("spot");
        label += ", spotting";
      } else if (cur > now && expected.has(cur)) {
        cls.push("expected");
        if (likely.has(cur)) cls.push("likely");
        label += likely.has(cur) ? ", most likely start" : ", expected period";
      }
      if (cur === now) {
        cls.push("today");
        label += ", today";
      }
      if (d && (d.symptoms.length || d.mood || d.note)) {
        cls.push("logged");
        label += ", has notes";
      }
      if (cur === selDay) cls.push("sel");
      html += `<button class="${cls.join(" ")}" data-day="${cur}" aria-label="${label}"><span class="cal-num">${dt.getDate()}</span><span class="cal-dot"></span></button>`;
      cur = addDays(cur, 1);
    }
    html += `</div>`;
  }
  $("cal-grid").innerHTML = html;
  renderDayCard();
}

function cycleDayOf(date: string): number | null {
  const ps = view.periods.filter((p) => p.start <= date);
  const last = ps[ps.length - 1];
  return last ? diff(date, last.start) + 1 : null;
}

function renderDayCard(): void {
  const el = $("day-card");
  if (!selDay) {
    el.innerHTML = "";
    return;
  }
  const d = view.days[selDay];
  const now = todayIso();
  const cd = cycleDayOf(selDay);
  const head = `${wdm(selDay)}${cd && selDay <= now ? ` · day ${cd}` : ""}`;
  if (selDay > now) {
    const p = view.prediction;
    const inRange = p && selDay >= p.earliest && selDay <= p.latest;
    el.innerHTML = `<div class="card-head"><span class="card-title">${head}</span></div><div class="card-text">${
      inRange ? `Inside your likely range (${range(p!.earliest, p!.latest)}). You can log it once the day comes.` : "You can log this day once it comes."
    }</div>`;
    return;
  }
  let tags = "";
  if (d?.flow) tags += `<span class="tag flow">${word(FLOWS, d.flow)} flow</span>`;
  for (const s of d?.symptoms ?? []) tags += `<span class="tag">${word(SYMPTOMS, s)}</span>`;
  if (d?.mood) tags += `<span class="tag mood">Mood: ${word(MOODS, d.mood).toLowerCase()}</span>`;
  el.innerHTML = `<div class="card-head"><span class="card-title">${head}</span><button id="day-edit" class="small-btn">${d ? "Edit" : "Log this day"}</button></div>
    ${tags ? `<div class="tags">${tags}</div>` : `<div class="card-text">Nothing logged.</div>`}
    ${d?.note ? `<div class="note-text">${esc(d.note)}</div>` : ""}`;
}

function renderInsights(): void {
  const ins = view.insights;
  const n = ins.cycles.length;
  $("ins-sub").textContent = n ? `From your last ${plural(n, "cycle")}` : "Your patterns, as you log";
  let html = `<div class="stats3">
    <div class="stat"><b>${ins.average ?? "–"}<small> days</small></b><span>average cycle</span></div>
    <div class="stat"><b>${ins.shortest !== null ? (ins.shortest === ins.longest ? ins.shortest : `${ins.shortest}–${ins.longest}`) : "–"}</b><span>shortest–longest</span></div>
    <div class="stat"><b>${ins.period ?? "–"}<small> days</small></b><span>average period</span></div>
  </div>`;
  if (n >= 1) {
    const lo = Math.min(...ins.cycles.map((c) => c.length), ins.average ?? 99) - 4;
    const hi = Math.max(...ins.cycles.map((c) => c.length)) + 1;
    const H = 84;
    const h = (v: number) => Math.max(22, Math.round(((v - lo) / (hi - lo)) * H));
    const longest = Math.max(...ins.cycles.map((c) => c.length));
    const bars = ins.cycles
      .map((c) => `<div class="bar-col"><div class="bar${c.length === longest && n > 1 ? " long" : ""}" style="height:${h(c.length)}px">${c.length}</div></div>`)
      .join("");
    const labels = ins.cycles.map((c) => `<span>${MONTHS[parse(c.start).getMonth()]}</span>`).join("");
    const avgBottom = ins.average ? h(ins.average) : 0;
    html += `<div class="card"><div class="card-head"><span class="card-title" style="font-size:14px">Cycle length</span>${ins.average ? `<span class="muted">dashed line: your average</span>` : ""}</div>
      <div class="bars" role="img" aria-label="Cycle lengths: ${ins.cycles.map((c) => `${MONTHS_LONG[parse(c.start).getMonth()]} ${c.length} days`).join(", ")}">${bars}${ins.average ? `<div class="avg-line" style="bottom:${avgBottom}px"></div>` : ""}</div>
      <div class="bar-labels">${labels}</div></div>`;
  } else {
    html += `<div class="empty-note">Your cycle lengths appear here once you've logged the start of two periods. Until then Kept uses the cycle length you gave it (${view.settings.cycleHint} days).</div>`;
  }
  for (const p of ins.patterns) {
    const days = p.fromDay === p.toDay ? `day ${p.fromDay}` : `days ${p.fromDay}–${p.toDay}`;
    html += `<div class="pattern"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg><span>${word(SYMPTOMS, p.symptom)} on ${days} in ${p.cyclesWith} of your ${p.cyclesTotal} cycles</span></div>`;
  }
  $("ins-body").innerHTML = html;

  const s = view.settings;
  $("data-card").innerHTML = `
    <div class="list-row"><div class="grow"><div class="row-title">App lock</div><div class="row-sub">${s.lockOn ? (s.biometric ? "PIN, fingerprint or face" : "PIN") : "Ask for a PIN to open Kept"}</div></div><button id="lock-switch" class="switch" role="switch" aria-checked="${s.lockOn}" aria-label="App lock"></button></div>
    <div class="list-row"><div class="grow"><div class="row-title">Discreet icon</div><div class="row-sub">${platform === "ios" ? "Plain calendar icon" : 'Plain calendar icon named "Days"'}</div></div><button id="discreet-switch" class="switch" role="switch" aria-checked="${s.discreet}" aria-label="Discreet icon"></button></div>
    <button id="d-backup" class="list-row"><span class="grow"><span class="row-title" style="display:block">Back up to a file</span><span class="row-sub" style="display:block">${s.lastBackup ? `Last backup ${dm(s.lastBackup)}` : "No backup yet"} · you choose where it goes</span></span><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
    <button id="d-restore" class="list-row"><span class="grow"><span class="row-title" style="display:block">Restore from a file</span><span class="row-sub" style="display:block">Open a Kept backup</span></span><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
    <button id="d-erase" class="list-row danger">Delete everything</button>`;
}

// ---- Tabs ---------------------------------------------------------------------------------

function showTab(t: typeof tab): void {
  tab = t;
  for (const name of ["today", "calendar", "insights"]) $(`tab-${name}`).hidden = name !== t;
  document.querySelectorAll<HTMLButtonElement>(".nav-btn").forEach((b) => {
    if (b.dataset.tab === t) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
}

// ---- Sheets -------------------------------------------------------------------------------

function openSheet(html: string): HTMLElement {
  const s = $("sheet");
  s.innerHTML = html;
  s.hidden = false;
  $("scrim").hidden = false;
  return s;
}

function closeSheet(): void {
  $("sheet").hidden = true;
  $("scrim").hidden = true;
}

function dayEditor(date: string, focus: "flow" | "symptoms" | "mood" | "note" | null = null): void {
  const d: Day = structuredClone(view.days[date] ?? { flow: null, symptoms: [], mood: null, note: "" });
  if (focus === "flow" && !d.flow) d.flow = "medium";
  const cd = cycleDayOf(date);
  const flowChips = [["none", "None"], ...FLOWS]
    .map(([v, l]) => `<button class="chip flow" role="radio" id="d-flow-${v}" data-flow="${v}" aria-checked="${(d.flow ?? "none") === v}">${l}</button>`)
    .join("");
  const symChips = SYMPTOMS.map(([v, l]) => `<button class="chip" id="d-sym-${v}" data-sym="${v}" aria-pressed="${d.symptoms.includes(v)}">${l}</button>`).join("");
  const moodChips = MOODS.map(([v, l]) => `<button class="chip mood" role="radio" id="d-mood-${v}" data-mood="${v}" aria-checked="${d.mood === v}">${l}</button>`).join("");
  const s = openSheet(`<h3>${wdm(date)}</h3><p class="sub">${date === todayIso() ? "Today" : cd && cd > 0 ? `Cycle day ${cd}` : "Log this day"}</p>
    <h4 id="h-flow">Period flow</h4><div class="chips" role="radiogroup" aria-labelledby="h-flow">${flowChips}</div>
    <h4 id="h-sym">Symptoms</h4><div class="chips">${symChips}</div>
    <h4 id="h-mood">Mood</h4><div class="chips" role="radiogroup" aria-labelledby="h-mood">${moodChips}</div>
    <h4><label for="d-note">Note</label></h4><textarea id="d-note" class="note" maxlength="500" placeholder="Anything you want to remember">${esc(d.note)}</textarea>
    <div class="sheet-actions"><button id="d-cancel" class="ghost-btn">Cancel</button><button id="d-save" class="solid-btn">Save</button></div>`);
  s.querySelectorAll<HTMLButtonElement>("[data-flow]").forEach((b) =>
    b.addEventListener("click", () => {
      d.flow = b.dataset.flow === "none" ? null : (b.dataset.flow as Flow);
      s.querySelectorAll("[data-flow]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    }),
  );
  s.querySelectorAll<HTMLButtonElement>("[data-sym]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = b.dataset.sym!;
      d.symptoms = d.symptoms.includes(v) ? d.symptoms.filter((x) => x !== v) : [...d.symptoms, v];
      b.setAttribute("aria-pressed", String(d.symptoms.includes(v)));
    }),
  );
  s.querySelectorAll<HTMLButtonElement>("[data-mood]").forEach((b) =>
    b.addEventListener("click", () => {
      d.mood = d.mood === b.dataset.mood ? null : b.dataset.mood!;
      s.querySelectorAll("[data-mood]").forEach((x) => x.setAttribute("aria-checked", String(x === b && d.mood !== null)));
    }),
  );
  $("d-cancel").addEventListener("click", closeSheet);
  $("d-save").addEventListener("click", async () => {
    d.note = ($("d-note") as HTMLTextAreaElement).value;
    if (await act("save_day", { day: date, entry: d })) {
      closeSheet();
      toast(d.flow || d.symptoms.length || d.mood || d.note.trim() ? "Saved" : "Cleared");
      noteGoodMoment();
      askIfDue(8);
    }
  });
  const target = focus === "symptoms" ? "h-sym" : focus === "mood" ? "h-mood" : null;
  if (target) $(target).scrollIntoView({ block: "start" });
  if (focus === "note") window.setTimeout(() => $("d-note").focus(), 250);
}

function stepper(id: string, label: string, sub: string, value: number, unit: string): string {
  return `<div class="stepper"><div class="lbl">${label}${sub ? `<small>${sub}</small>` : ""}</div><div class="ctl"><button class="step-btn" data-step="${id}" data-by="-1" aria-label="Fewer">−</button><b id="${id}" data-unit="${unit}">${plural(value, unit)}</b><button class="step-btn" data-step="${id}" data-by="1" aria-label="More">+</button></div></div>`;
}

function wireSteppers(root: HTMLElement, values: Record<string, number>, limits: Record<string, [number, number]>): void {
  root.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((b) =>
    b.addEventListener("click", () => {
      const id = b.dataset.step!;
      const [lo, hi] = limits[id];
      values[id] = Math.max(lo, Math.min(hi, values[id] + Number(b.dataset.by)));
      const el = $(id);
      el.textContent = plural(values[id], el.dataset.unit!);
    }),
  );
}

function settingsSheet(): void {
  const s = view.settings;
  const v = { "s-cycle": s.cycleHint, "s-period": s.periodHint, "s-remind": s.remindDays };
  const sh = openSheet(`<h3>Settings</h3><p class="sub">Kept uses these until it has learned from your own cycles.</p>
    ${stepper("s-cycle", "Usual cycle length", "First day to first day", s.cycleHint, "day")}
    ${stepper("s-period", "Usual period length", "", s.periodHint, "day")}
    ${stepper("s-remind", "Reminder", "Days before your likely range · 0 is off", s.remindDays, "day")}
    <div class="sheet-actions"><button id="s-cancel" class="ghost-btn">Cancel</button><button id="s-save" class="solid-btn">Save</button></div>
    <p class="fine" style="margin-top:16px">Kept is not birth control and not a medical device: predictions are estimates from your own logs. Talk to a doctor about anything that worries you.</p>
    <p class="fine">Kept 1.0 · Privacy: everything you log stays on this phone. There is no account and no Kept server. <a href="#" id="s-privacy">Privacy policy</a></p>`);
  wireSteppers(sh, v, { "s-cycle": [15, 60], "s-period": [1, 12], "s-remind": [0, 7] });
  $("s-cancel").addEventListener("click", closeSheet);
  $("s-privacy").addEventListener("click", (e) => {
    e.preventDefault();
    window.open("https://anuragstpl.github.io/kept/privacy/", "_blank");
  });
  $("s-save").addEventListener("click", async () => {
    if (v["s-remind"] > 0 && s.remindDays === 0 && !(await askNotify())) v["s-remind"] = 0;
    if (await act("set_settings", { patch: { cycleHint: v["s-cycle"], periodHint: v["s-period"], remindDays: v["s-remind"] } })) {
      closeSheet();
      toast("Saved");
    }
  });
}

function confirmSheet(title: string, text: string, yes: string, danger: boolean, onYes: () => void): void {
  openSheet(`<h3>${title}</h3><p class="sub">${text}</p><div class="sheet-actions"><button id="c-no" class="ghost-btn">Cancel</button><button id="c-yes" class="solid-btn${danger ? " danger" : ""}">${yes}</button></div>`);
  $("c-no").addEventListener("click", closeSheet);
  $("c-yes").addEventListener("click", () => {
    closeSheet();
    onYes();
  });
}

// ---- First run ----------------------------------------------------------------------------

function renderOnboarding(step = 1): void {
  const el = $("onboard");
  el.hidden = false;
  const check = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>`;
  if (step === 1) {
    el.innerHTML = `<div class="ob-hero">
        <svg width="56" height="56" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="10" fill="none" stroke="#b8324f" stroke-width="5" stroke-dasharray="44 20" transform="rotate(-90 14 14)"/><circle cx="14" cy="14" r="10" fill="none" stroke="#e6c3cc" stroke-width="5" stroke-dasharray="18 46" stroke-dashoffset="-46" transform="rotate(-90 14 14)"/></svg>
        <h1>Your cycle, kept on your phone</h1>
        <p>Kept tracks your period and shows when the next one is likely, as an honest range.</p>
      </div>
      <ul class="ob-points">
        <li>${check}<span>No account, no sign-up. Kept has no server to send anything to.</span></li>
        <li>${check}<span>Lock it with a PIN, and switch to a plain calendar icon if you like.</span></li>
        <li>${check}<span>Back up to a file you choose, and delete everything with one tap.</span></li>
      </ul>
      <div class="grow-space"></div>
      <p class="fine" style="margin:0 0 12px">Kept is not birth control and not a medical device.</p>
      <button id="ob-start" class="solid-btn" style="flex:none">Get started</button>`;
    $("ob-start").addEventListener("click", () => renderOnboarding(2));
    return;
  }
  const v = { "ob-period": 5, "ob-cycle": 28 };
  const max = todayIso();
  const min = addDays(max, -120);
  el.innerHTML = `<div style="margin-top:12px"><button id="ob-back" class="text-btn">← Back</button></div>
    <h2 class="ob-q">When did your last period start?</h2>
    <label class="field">First day<input id="ob-date" type="date" min="${min}" max="${max}" /></label>
    <button id="ob-nodate" class="text-btn" style="align-self:flex-start;margin:-6px 0 10px">I don't remember: skip this</button>
    <h2 class="ob-q" style="font-size:18px;margin-top:6px">Usually…</h2>
    ${stepper("ob-period", "Your period lasts", "", 5, "day")}
    ${stepper("ob-cycle", "Your cycle is", "Not sure? 28 is a good start", 28, "day")}
    <div class="grow-space"></div>
    <button id="ob-done" class="solid-btn" style="flex:none">Done</button>`;
  wireSteppers(el, v, { "ob-period": [1, 12], "ob-cycle": [15, 60] });
  $("ob-back").addEventListener("click", () => renderOnboarding(1));
  $("ob-nodate").addEventListener("click", () => (($("ob-date") as HTMLInputElement).value = ""));
  $("ob-done").addEventListener("click", async () => {
    const date = ($("ob-date") as HTMLInputElement).value;
    await act("onboard", { answers: { lastStart: date || null, periodDays: v["ob-period"], cycleDays: v["ob-cycle"] } });
  });
}

// ---- Lock ---------------------------------------------------------------------------------

let bioKind = "";
async function biometricAvailable(): Promise<boolean> {
  if (!onMobile) return false;
  try {
    const st = await checkStatus();
    bioKind = platform === "ios" ? (String(st.biometryType) === "2" ? "Face ID" : "Touch ID") : "fingerprint or face";
    return st.isAvailable;
  } catch {
    return false;
  }
}

async function tryBiometric(): Promise<boolean> {
  try {
    await authenticate("Unlock Kept", { allowDeviceCredential: false, title: "Unlock Kept", cancelTitle: "Use PIN" });
    return true;
  } catch {
    return false;
  }
}

function keypad(prefix: string): string {
  const k = (v: string, label = v, cls = "") => `<button class="key${cls}" data-key="${v}" id="${prefix}-key-${v}" aria-label="${label === "⌫" ? "Delete" : label === "✓" ? "Done" : label}">${label}</button>`;
  return `<div class="keypad">${["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((n) => k(n)).join("")}${k("del", "⌫", " fn")}${k("0")}${k("ok", "✓", " ok")}</div>`;
}

function pinPad(root: HTMLElement, prefix: string, onDone: (pin: string) => void): { clear: () => void } {
  let pin = "";
  const dots = root.querySelector<HTMLElement>(".pin-dots")!;
  const draw = () => (dots.innerHTML = Array.from({ length: Math.max(4, pin.length) }, (_, i) => `<i class="${i < pin.length ? "on" : ""}"></i>`).join(""));
  draw();
  root.querySelectorAll<HTMLButtonElement>(`[id^="${prefix}-key-"]`).forEach((b) =>
    b.addEventListener("click", () => {
      const v = b.dataset.key!;
      if (v === "del") pin = pin.slice(0, -1);
      else if (v === "ok") {
        if (pin.length >= 4) onDone(pin);
      } else if (pin.length < 8) pin += v;
      draw();
    }),
  );
  return {
    clear: () => {
      pin = "";
      draw();
    },
  };
}

async function showLock(): Promise<void> {
  if (!view.settings.lockOn) return;
  locked = true;
  closeSheet();
  const el = $("lock");
  el.hidden = false;
  const bio = view.settings.biometric && (await biometricAvailable());
  el.innerHTML = `<div style="height:8vh"></div>
    <svg width="48" height="48" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="10" fill="none" stroke="#b8324f" stroke-width="5" stroke-dasharray="44 20" transform="rotate(-90 14 14)"/><circle cx="14" cy="14" r="10" fill="none" stroke="#e6c3cc" stroke-width="5" stroke-dasharray="18 46" stroke-dashoffset="-46" transform="rotate(-90 14 14)"/></svg>
    <h2>Enter your PIN</h2><div class="pin-dots"></div><div id="lock-msg" class="pin-msg" role="alert"></div>
    ${keypad("lk")}
    ${bio ? `<button id="lock-bio" class="text-btn" style="margin-top:14px">Use ${bioKind}</button>` : ""}`;
  const pad = pinPad(el, "lk", async (pin) => {
    if (await call<boolean>("check_pin", { pin })) unlock();
    else {
      $("lock-msg").textContent = "That PIN isn't right";
      pad.clear();
    }
  });
  if (bio) {
    $("lock-bio").addEventListener("click", async () => {
      if (await tryBiometric()) unlock();
    });
    if (await tryBiometric()) unlock();
  }
}

function unlock(): void {
  locked = false;
  $("lock").hidden = true;
  $("lock").innerHTML = "";
}

function setLockSheet(): void {
  let first = "";
  const sh = openSheet(`<h3 id="pl-title">Choose a PIN</h3><p class="sub" id="pl-sub">4 to 8 digits. You'll need it to open Kept.</p><div class="pin-dots"></div><div id="pl-msg" class="pin-msg"></div>${keypad("pl")}<div class="sheet-actions"><button id="pl-cancel" class="ghost-btn" style="flex:1">Cancel</button></div>`);
  $("pl-cancel").addEventListener("click", closeSheet);
  const pad = pinPad(sh, "pl", async (pin) => {
    if (!first) {
      first = pin;
      $("pl-title").textContent = "Enter it again";
      $("pl-sub").textContent = "To make sure it's the PIN you meant.";
      $("pl-msg").textContent = "";
      pad.clear();
      return;
    }
    if (pin !== first) {
      first = "";
      $("pl-title").textContent = "Choose a PIN";
      $("pl-msg").textContent = "Those didn't match. Try again.";
      pad.clear();
      return;
    }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const salt = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const bio = await biometricAvailable();
    if (await act("set_lock", { pin, salt, biometric: false })) {
      if (bio) {
        confirmSheet(`Also unlock with ${bioKind}?`, "You can always use your PIN instead.", `Use ${bioKind}`, false, async () => {
          if (await tryBiometric()) {
            await act("set_biometric", { on: true });
            toast("App lock is on");
          }
        });
      } else {
        closeSheet();
        toast("App lock is on");
      }
    }
  });
}

// ---- Reminders ----------------------------------------------------------------------------

const REMINDER_ID = 7101;

async function askNotify(): Promise<boolean> {
  if (!onMobile) return true;
  try {
    if (await isPermissionGranted()) return true;
    return (await requestPermission()) === "granted";
  } catch {
    return false;
  }
}

/** One reminder, a few days before the earliest likely start, at 9 in the morning. */
async function syncReminder(): Promise<void> {
  if (!onMobile) return;
  try {
    await cancel([REMINDER_ID]).catch(() => {});
    const s = view.settings;
    const p = view.prediction;
    if (!s.onboarded || s.remindDays <= 0 || !p || view.today.inPeriod) return;
    if (!(await isPermissionGranted())) return;
    const day = parse(addDays(p.earliest, -s.remindDays));
    day.setHours(9, 0, 0, 0);
    if (day.getTime() <= Date.now() + 60000) return;
    sendNotification({
      id: REMINDER_ID,
      title: s.discreet ? "Days" : "Kept",
      body: `Your reminder: about ${plural(s.remindDays, "day")} to go.`,
      schedule: Schedule.at(day, false, true),
    });
  } catch (e) {
    console.warn("reminder", e);
  }
}

// ---- Backup -------------------------------------------------------------------------------

async function backup(): Promise<void> {
  try {
    const path = await call<string>("export_backup", { now: todayIso() });
    await load();
    render();
    if (onMobile) await share([path], "application/json", "Kept backup");
    else toast("Backup written");
  } catch (e) {
    toast(String(e).replace(/^Error: /, ""));
  }
}

function restorePicked(file: File): void {
  file
    .text()
    .then((json) => {
      confirmSheet("Restore this backup?", "Everything Kept has on this phone now is replaced by what's in the file. Your app lock stays as it is.", "Restore", false, async () => {
        if (await act("restore", { json })) toast("Backup restored");
      });
    })
    .catch(() => toast("Couldn't read that file"));
}

// ---- Events -------------------------------------------------------------------------------

function wire(): void {
  document.querySelectorAll<HTMLButtonElement>(".nav-btn").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab as typeof tab)));
  $("scrim").addEventListener("click", closeSheet);
  $("btn-settings").addEventListener("click", settingsSheet);
  $("btn-lock-now").addEventListener("click", () => void showLock());
  $("cal-prev").addEventListener("click", () => {
    calMonth = calMonth.m === 0 ? { y: calMonth.y - 1, m: 11 } : { y: calMonth.y, m: calMonth.m - 1 };
    renderCalendar();
  });
  $("cal-next").addEventListener("click", () => {
    calMonth = calMonth.m === 11 ? { y: calMonth.y + 1, m: 0 } : { y: calMonth.y, m: calMonth.m + 1 };
    renderCalendar();
  });
  document.addEventListener("click", async (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("button, [data-day]");
    if (!t) return;
    const id = t.id;
    const now = todayIso();
    if (id === "t-period") dayEditor(now, "flow");
    else if (id === "t-symptoms") dayEditor(now, "symptoms");
    else if (id === "t-mood") dayEditor(now, "mood");
    else if (id === "t-note") dayEditor(now, "note");
    else if (id === "day-edit" && selDay) dayEditor(selDay);
    else if (t.dataset.day) {
      selDay = t.dataset.day;
      renderCalendar();
    } else if (id === "remind-switch") {
      const on = view.settings.remindDays === 0;
      if (on && !(await askNotify())) {
        toast("Notifications are off for Kept in your phone's settings");
        return;
      }
      await act("set_settings", { patch: { remindDays: on ? 2 : 0 } });
    } else if (id === "lock-switch") {
      if (view.settings.lockOn) {
        confirmSheet("Turn off the app lock?", "Kept will open without a PIN.", "Turn off", false, () => void act("set_lock", { pin: null, salt: "", biometric: false }));
      } else setLockSheet();
    } else if (id === "discreet-switch") {
      const on = !view.settings.discreet;
      try {
        if (onMobile) await setLauncher(on);
        await act("set_settings", { patch: { discreet: on } });
        toast(on ? "Icon changed to a plain calendar. It may take a moment to show." : "Kept's own icon is back");
      } catch (err) {
        toast(String(err).replace(/^Error: /, ""));
      }
    } else if (id === "d-backup") void backup();
    else if (id === "d-restore") ($("restore-file") as HTMLInputElement).click();
    else if (id === "d-erase") {
      confirmSheet("Delete everything?", "Every day you've logged and all your settings are removed from this phone. This can't be undone.", "Delete everything", true, async () => {
        if (view.settings.discreet && onMobile) await setLauncher(false).catch(() => {});
        if (onMobile) await cancel([REMINDER_ID]).catch(() => {});
        selDay = null;
        if (await act("erase")) {
          showTab("today");
          toast("Everything is deleted");
        }
      });
    }
  });
  $("restore-file").addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = "";
    if (f) restorePicked(f);
  });
  // Android back: close a sheet first, then go back to Today, then leave the app.
  history.replaceState({ root: true }, "");
  history.pushState({}, "");
  window.addEventListener("popstate", () => {
    if (!locked && !$("sheet").hidden) closeSheet();
    else if (!locked && view?.settings.onboarded && tab !== "today") showTab("today");
    else {
      history.back();
      return;
    }
    history.pushState({}, "");
  });
  // Lock again after Kept has been in the background for a minute, and cover the screen
  // straight away so the app switcher's snapshot shows the lock, not your calendar.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      if (view?.settings.lockOn && !locked) $("lock").hidden = false;
    } else if (view?.settings.lockOn) {
      if (!locked && Date.now() - hiddenAt < 60000) $("lock").hidden = true;
      else if (!locked) void showLock();
      void load().then(render);
    } else if (view) {
      // the date may have changed overnight
      void load().then(render);
    }
  });
}

// ---- Start --------------------------------------------------------------------------------

// Screen tests reload the view after filling in history straight through the commands.
(window as unknown as { __keptReload: () => Promise<void> }).__keptReload = async () => {
  await load();
  render();
};

async function start(): Promise<void> {
  if (!inApp) {
    const { mockBackend } = await import("./mock");
    setMock(mockBackend());
  }
  const now = parse(todayIso());
  calMonth = { y: now.getFullYear(), m: now.getMonth() };
  wire();
  await load();
  if (view.settings.lockOn) {
    $("lock").hidden = false;
    void showLock();
  }
  render();
  void setupChrome("#f1ebe7", false);
  void syncReminder();
}

void start();
