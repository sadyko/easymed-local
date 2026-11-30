# STAFF_HOURS_V1 «Рабочие часы» Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One «Рабочие часы» screen where admins, anyone granted the new permission, and department heads see and change every employee's weekly hours, add vacations / sick leave / days off / other hours by date, and night shifts — and the booking engine respects all of it.

**Architecture:** A shared day-entry format and validator (`public/js/shared/staff-hours-format.js`) used by browser and server; a pure date-aware window function in the existing slot engine, plugged into the single choke point `calendar.js resourceWindow`; one RPC module `server/services/rpc/staff-hours.js` (access, list, save, exceptions, impact, log) over migration 301; one screen `views/staff-hours.js` with a reusable day editor that also replaces the two old hours grids in the employee screens.

**Tech Stack:** Node 24, Express 5, better-sqlite3, vanilla ES-module admin UI (`h()`, `Icon()`, `tr()`), `node:test`.

Spec: `docs/specs/2026-11-30-staff-hours-design.md`. Branch: `feat/staff-hours` (from main 8c520818).

**House rules for every task:** stage named files only (never `git add -A`); never `git stash` / `restore` / `checkout --` / `reset --hard`; commit messages in Russian via `git commit -F <file>` ending with the attribution line; fake names only in fixtures (public repo); ru/uz/en for every new UI string, no Cyrillic in uz/en; `Icon()` only, no emojis; run single test files with `node --test --test-concurrency=1 <file>`; never edit the tree while a suite runs.

---

## File map

| File | Responsibility |
|---|---|
| Create `public/js/shared/staff-hours-format.js` | Canonical day entry: `normalizeDay`, `normalizeWeek`, `dayEntryProblem`, `weekProblem`, `exceptionProblem`, `dayLabel`, `weekMinutes`. No DOM, no DB. |
| Modify `server/services/rpc/slot-engine.js` | `shiftSegments`, `dateWindow` (pure). |
| Create `server/db/migrations/301_staff_hours.sql` + `301.test.js` | `staff_hours_exceptions`, `staff_hours_log`. |
| Modify `server/services/rpc/calendar.js` | `resourceWindow` → `dateWindow` with exceptions; `calendar_windows` returns `absence`; `calendar_book` absence message. |
| Create `server/services/rpc/staff-hours.js` (+ tests) | Access, list, save, exceptions, impact, log RPCs. |
| Modify `server/services/rpc/index.js`, `server/services/control/gate.js` | Register RPCs; reads vs writes. |
| Modify `server/routes/users.js` | Validate `working_hours` with `weekProblem`. |
| Modify `server/routes/auth.js` | `/me` returns `staff_hours: { view, edit }`. |
| Modify `public/js/shared/permission-catalog.js` | Key `settings.staff_hours`. |
| Modify `server/services/branch-sync/catalogue.js`, `server/services/test-data-wipe-plan.js` | Exceptions travel main → branch; wipe keeps both tables. |
| Create `public/js/admin/views/staff-hours-logic.js` (+ test) | Pure screen helpers: kinds, filters, grouping, week dates, cell model. |
| Create `public/js/admin/views/staff-hours-day.js` (+ test) | Day editor popover and `weekEditor` (used by screen and employee screens). |
| Create `public/js/admin/views/staff-hours.js` (+ test) | The «Рабочие часы» screen. |
| Modify `public/js/admin.js`, `public/js/admin/permissions.js`, `public/js/admin/views/settings-hub.js`, `public/js/admin/views/employees.js`, `public/js/admin/views/employee-editor.js`, `public/js/admin/views/room-calendar.js`, `public/js/admin/i18n-strings.js` | Route, nav, tile, tab strip, unified editor, absence label, strings. |

---

### Task 1: Shared day-entry format and validator

**Files:**
- Create: `public/js/shared/staff-hours-format.js`
- Test: `public/js/shared/staff-hours-format.test.js`

- [ ] **Step 1: Write the failing test**

```js
// public/js/shared/staff-hours-format.test.js — STAFF_HOURS_V1: одна форма дня графика.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDay, normalizeWeek, dayEntryProblem, weekProblem, exceptionProblem, dayLabel, weekMinutes, WEEK_KEYS }
  from './staff-hours-format.js';

test('normalizeDay: старая форма экрана «Сотрудники» {on} и карточки {enabled} → одна форма', () => {
  assert.deepEqual(normalizeDay({ on: true, from: '08:00', to: '17:00' }),
    { enabled: true, from: '08:00', to: '17:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false });
  assert.deepEqual(normalizeDay({ enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' }),
    { enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00', overnight: false });
  assert.equal(normalizeDay(null).enabled, false);
  assert.equal(normalizeDay({ on: false }).enabled, false);
});

test('normalizeWeek: строка JSON, объект, пусто — семь ключей', () => {
  const w = normalizeWeek('{"mon":{"on":true,"from":"09:00","to":"18:00"}}');
  assert.deepEqual(Object.keys(w), WEEK_KEYS);
  assert.equal(w.mon.enabled, true);
  assert.equal(w.tue.enabled, false);
  assert.equal(normalizeWeek('').mon.enabled, false);
  assert.equal(normalizeWeek('мусор').mon.enabled, false);
});

test('dayEntryProblem: дневная смена, обед, ночная смена, сутки', () => {
  const day = (x) => ({ enabled: true, from: '09:00', to: '18:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false, ...x });
  assert.equal(dayEntryProblem(day({})), null);
  assert.equal(dayEntryProblem({ enabled: false }), null);
  assert.match(dayEntryProblem(day({ from: '18:00', to: '09:00' })), /Ночная смена/);
  assert.equal(dayEntryProblem(day({ from: '20:00', to: '08:00', overnight: true })), null);
  assert.equal(dayEntryProblem(day({ from: '08:00', to: '08:00', overnight: true })), null);   // сутки
  assert.match(dayEntryProblem(day({ from: '25:00' })), /время/i);
  assert.match(dayEntryProblem(day({ lunchEnabled: true, lunchFrom: '19:00', lunchTo: '20:00' })), /Обед/);
  assert.match(dayEntryProblem(day({ lunchEnabled: true, lunchFrom: '14:00', lunchTo: '13:00' })), /Обед/);
  // ночью обед не через полночь
  assert.match(dayEntryProblem(day({ from: '20:00', to: '08:00', overnight: true, lunchEnabled: true, lunchFrom: '23:30', lunchTo: '00:30' })), /Обед/);
  assert.equal(dayEntryProblem(day({ from: '20:00', to: '08:00', overnight: true, lunchEnabled: true, lunchFrom: '02:00', lunchTo: '02:30' })), null);
});

test('weekProblem: называет день', () => {
  assert.equal(weekProblem({ mon: { enabled: true, from: '09:00', to: '18:00' } }), null);
  assert.match(weekProblem({ fri: { enabled: true, from: '18:00', to: '09:00' } }), /^Пт: /);
  assert.match(weekProblem({ xyz: {} }), /день/);
  assert.match(weekProblem('[]'), /Часы работы/);
});

test('exceptionProblem: вид, даты, часы только у «Другие часы», не длиннее года', () => {
  assert.equal(exceptionProblem({ kind: 'vacation', date_from: '2026-12-01', date_to: '2026-12-10' }), null);
  assert.match(exceptionProblem({ kind: 'trip', date_from: '2026-12-01', date_to: '2026-12-01' }), /Вид/);
  assert.match(exceptionProblem({ kind: 'sick', date_from: '2026-12-10', date_to: '2026-12-01' }), /раньше/);
  assert.match(exceptionProblem({ kind: 'hours', date_from: '2026-12-01', date_to: '2026-12-01' }), /часы/);
  assert.equal(exceptionProblem({ kind: 'hours', date_from: '2026-12-01', date_to: '2026-12-01', hours: { enabled: true, from: '10:00', to: '14:00' } }), null);
  assert.match(exceptionProblem({ kind: 'vacation', date_from: '2026-01-01', date_to: '2027-06-01' }), /366/);
});

test('dayLabel и weekMinutes', () => {
  assert.equal(dayLabel({ enabled: false }), 'Выходной');
  assert.equal(dayLabel({ enabled: true, from: '09:00', to: '18:00' }), '09:00–18:00');
  assert.equal(dayLabel({ enabled: true, from: '20:00', to: '08:00', overnight: true }), '20:00–08:00');
  assert.equal(dayLabel({ enabled: true, from: '08:00', to: '08:00', overnight: true }), 'Сутки');
  const w = normalizeWeek({ mon: { enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' },
    tue: { enabled: true, from: '20:00', to: '08:00', overnight: true } });
  assert.equal(weekMinutes(w), 8 * 60 + 12 * 60);
});
```

- [ ] **Step 2: Run it — expect FAIL** (`Cannot find module ... staff-hours-format.js`)

Run: `node --test --test-concurrency=1 public/js/shared/staff-hours-format.test.js`

- [ ] **Step 3: Implement**

```js
// public/js/shared/staff-hours-format.js — STAFF_HOURS_V1 (2026-11-30). ОДНА ФОРМА ДНЯ ГРАФИКА
// сотрудника для браузера и сервера:
//   { enabled, from, to, lunchEnabled, lunchFrom, lunchTo, overnight }
// overnight — смена кончается на следующий день (20:00 → 08:00); from === to при overnight — «Сутки».
// Старые формы в живых базах — {on,from,to} (экран «Сотрудники») и {enabled,…} без overnight
// (карточка) — читаются normalizeDay; движок (slot-engine.js) по-прежнему понимает обе.
export const WEEK_KEYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const WEEK_LABELS = Object.freeze({ mon: 'Пн', tue: 'Вт', wed: 'Ср', thu: 'Чт', fri: 'Пт', sat: 'Сб', sun: 'Вс' });
export const EXCEPTION_KINDS = Object.freeze(['vacation', 'sick', 'day_off', 'hours']);
export const EXCEPTION_LABELS = Object.freeze({ vacation: 'Отпуск', sick: 'Больничный', day_off: 'Выходной', hours: 'Другие часы' });
export const MAX_EXCEPTION_DAYS = 366;

const HHMM = /^(\d{1,2}):(\d{2})$/;
export function minutesOf(v) {
  const m = HHMM.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  const h = Number(m[1]); const mi = Number(m[2]);
  return h > 23 || mi > 59 ? null : h * 60 + mi;
}
const isOn = (e) => !!e && typeof e === 'object' && ('enabled' in e ? !!e.enabled : 'on' in e ? !!e.on : ('from' in e || 'to' in e));

export function normalizeDay(e) {
  const src = e && typeof e === 'object' ? e : {};
  return {
    enabled: isOn(src),
    from: typeof src.from === 'string' && src.from ? src.from : '09:00',
    to: typeof src.to === 'string' && src.to ? src.to : '18:00',
    lunchEnabled: !!src.lunchEnabled,
    lunchFrom: typeof src.lunchFrom === 'string' && src.lunchFrom ? src.lunchFrom : '13:00',
    lunchTo: typeof src.lunchTo === 'string' && src.lunchTo ? src.lunchTo : '14:00',
    overnight: !!src.overnight,
  };
}

export function parseWeek(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return Array.isArray(raw) ? null : raw;
  try { const p = JSON.parse(String(raw)); return p && typeof p === 'object' && !Array.isArray(p) ? p : null; } catch { return null; }
}

export function normalizeWeek(raw) {
  const w = parseWeek(raw) || {};
  const out = {};
  for (const k of WEEK_KEYS) out[k] = normalizeDay(w[k]);
  return out;
}

/** Длина смены в минутах (0 — выходной). Сутки = 1440. */
export function shiftMinutes(e) {
  const d = normalizeDay(e);
  if (!d.enabled) return 0;
  const f = minutesOf(d.from); const t = minutesOf(d.to);
  if (f == null || t == null) return 0;
  let len = d.overnight ? (t > f ? t - f : 1440 - f + t) : t - f;
  if (len <= 0) return 0;
  if (d.lunchEnabled) { const lf = minutesOf(d.lunchFrom); const lt = minutesOf(d.lunchTo); if (lf != null && lt != null && lt > lf) len -= lt - lf; }
  return len;
}

/** Текст или null. Сообщения — для заведующей, называют поле. */
export function dayEntryProblem(e) {
  if (!e || typeof e !== 'object') return 'День графика указан неверно.';
  const d = normalizeDay(e);
  if (!d.enabled) return null;
  const f = minutesOf(d.from); const t = minutesOf(d.to);
  if (f == null || t == null) return 'Укажите время в виде ЧЧ:ММ, например 09:00.';
  if (!d.overnight && t <= f) return 'Конец смены раньше начала — отметьте «Ночная смена», если смена кончается на следующий день.';
  if (d.lunchEnabled) {
    const lf = minutesOf(d.lunchFrom); const lt = minutesOf(d.lunchTo);
    if (lf == null || lt == null || lt <= lf) return 'Обед: конец раньше начала или время указано неверно (обед не переходит через полночь).';
    const inside = d.overnight
      ? (lf >= f && lt <= 1440) || (lf >= 0 && lt <= (t === f ? f : t))
      : lf >= f && lt <= t;
    if (!inside) return 'Обед должен быть внутри смены.';
  }
  return null;
}

export function weekProblem(raw) {
  const w = parseWeek(raw);
  if (w == null) return 'Часы работы указаны неверно.';
  for (const [k, v] of Object.entries(w)) {
    if (!WEEK_KEYS.includes(k)) return `Неизвестный день недели «${k}».`;
    const p = dayEntryProblem(v);
    if (p) return `${WEEK_LABELS[k]}: ${p}`;
  }
  return null;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export function daysBetweenYmd(a, b) {
  return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
}
export function exceptionProblem(x) {
  if (!x || typeof x !== 'object') return 'Исключение указано неверно.';
  if (!EXCEPTION_KINDS.includes(x.kind)) return 'Вид исключения: отпуск, больничный, выходной или другие часы.';
  if (!YMD.test(String(x.date_from || '')) || !YMD.test(String(x.date_to || ''))) return 'Укажите даты «с» и «по».';
  if (x.date_to < x.date_from) return 'Дата «по» раньше даты «с».';
  if (daysBetweenYmd(x.date_from, x.date_to) + 1 > MAX_EXCEPTION_DAYS) return `Исключение не длиннее ${MAX_EXCEPTION_DAYS} дней.`;
  if (x.kind === 'hours') {
    if (!x.hours || typeof x.hours !== 'object') return 'Для «Другие часы» укажите часы.';
    const p = dayEntryProblem({ ...x.hours, enabled: true });
    if (p) return p;
  }
  return null;
}

export function dayLabel(e) {
  const d = normalizeDay(e);
  if (!d.enabled) return 'Выходной';
  if (d.overnight && d.from === d.to) return 'Сутки';
  return `${d.from}–${d.to}`;
}

export function weekMinutes(week) {
  const w = normalizeWeek(week);
  return WEEK_KEYS.reduce((s, k) => s + shiftMinutes(w[k]), 0);
}
```

- [ ] **Step 4: Run — expect PASS** (6 tests). Fix the lunch-inside rule if the night-lunch case fails: for overnight, lunch must lie in `[from, 1440)` or in `[0, to)` (`to === from` → `[0, from)`).

- [ ] **Step 5: Commit** — `git add public/js/shared/staff-hours-format.js public/js/shared/staff-hours-format.test.js`, message «Рабочие часы: одна форма дня графика и проверка (STAFF_HOURS_V1, шаг 1)».

---

### Task 2: Engine — night shifts and exceptions by date

**Files:**
- Modify: `server/services/rpc/slot-engine.js` (append after `clampWindow`, ~line 203)
- Test: `server/services/rpc/slot-engine.staff-hours.test.js`

- [ ] **Step 1: Write the failing test**

```js
// STAFF_HOURS_V1 — окно дня по ДАТЕ: ночные смены переходят на следующий день, исключения бьют график.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shiftSegments, dateWindow, windowSegments, clampWindow } from './slot-engine.js';

const H = (h, m = 0) => h * 60 + m;
const week = (o) => JSON.stringify(o);
const day = (from, to, x = {}) => ({ enabled: true, from, to, ...x });
const seg = (w) => windowSegments(w).map((s) => [s.from, s.to]);
// 2026-12-07 — понедельник
const MON = '2026-12-07', TUE = '2026-12-08', SUN = '2026-12-06';

test('shiftSegments: день, обед, ночь, сутки', () => {
  assert.deepEqual(shiftSegments(day('09:00', '18:00')), { own: [[H(9), H(18)]], carry: [] });
  assert.deepEqual(shiftSegments(day('09:00', '18:00', { lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' })),
    { own: [[H(9), H(13)], [H(14), H(18)]], carry: [] });
  assert.deepEqual(shiftSegments(day('20:00', '08:00', { overnight: true })), { own: [[H(20), 1440]], carry: [[0, H(8)]] });
  assert.deepEqual(shiftSegments(day('08:00', '08:00', { overnight: true })), { own: [[H(8), 1440]], carry: [[0, H(8)]] });
  assert.deepEqual(shiftSegments({ on: false }), { own: [], carry: [] });
});

test('dateWindow: обычный день по графику, старая форма {on} тоже', () => {
  assert.deepEqual(seg(dateWindow({ hours: week({ mon: day('09:00', '18:00') }), exceptions: [], dayIso: MON })), [[H(9), H(18)]]);
  assert.deepEqual(seg(dateWindow({ hours: week({ mon: { on: true, from: '10:00', to: '12:00' } }), exceptions: [], dayIso: MON })), [[H(10), H(12)]]);
  assert.equal(dateWindow({ hours: week({ mon: day('09:00', '18:00') }), exceptions: [], dayIso: TUE }), null);
});

test('dateWindow: график не задан — 09:00–18:00, как раньше', () => {
  assert.deepEqual(seg(dateWindow({ hours: '', exceptions: [], dayIso: MON })), [[H(9), H(18)]]);
  assert.deepEqual(seg(dateWindow({ hours: '{}', exceptions: [], dayIso: MON })), [[H(9), H(18)]]);
});

test('dateWindow: ночная смена — вечер в свой день, утро на следующий', () => {
  const hours = week({ mon: day('20:00', '08:00', { overnight: true }) });
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [], dayIso: MON })), [[H(20), 1440]]);
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [], dayIso: TUE })), [[0, H(8)]]);
  // утро ночной смены + дневная смена во вторник
  const both = week({ mon: day('20:00', '08:00', { overnight: true }), tue: day('14:00', '18:00') });
  assert.deepEqual(seg(dateWindow({ hours: both, exceptions: [], dayIso: TUE })), [[0, H(8)], [H(14), H(18)]]);
});

test('dateWindow: отпуск, больничный, выходной — нет окна; absence называет вид', () => {
  const hours = week({ mon: day('09:00', '18:00') });
  for (const kind of ['vacation', 'sick', 'day_off']) {
    const w = dateWindow({ hours, exceptions: [{ kind, date_from: SUN, date_to: MON }], dayIso: MON });
    assert.equal(w.absence, kind);
    assert.deepEqual(seg(w), []);
  }
});

test('dateWindow: отпуск накануне гасит утро ночной смены; отпуск сегодня его не гасит', () => {
  const hours = week({ mon: day('20:00', '08:00', { overnight: true }) });
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [{ kind: 'vacation', date_from: MON, date_to: MON }], dayIso: TUE })), []);
  const w = dateWindow({ hours, exceptions: [{ kind: 'vacation', date_from: TUE, date_to: TUE }], dayIso: TUE });
  assert.deepEqual(seg(w), [[0, H(8)]], 'утро — конец понедельничной смены, отпуск со вторника');
  assert.equal(w.absence, 'vacation');
});

test('dateWindow: «Другие часы» заменяют день графика', () => {
  const hours = week({ mon: day('09:00', '18:00') });
  const w = dateWindow({ hours, exceptions: [{ kind: 'hours', date_from: MON, date_to: MON, hours: JSON.stringify(day('10:00', '14:00')) }], dayIso: MON });
  assert.deepEqual(seg(w), [[H(10), H(14)]]);
  assert.equal(w.absence, null);
});

test('dateWindow: отменённое исключение не действует', () => {
  const hours = week({ mon: day('09:00', '18:00') });
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [{ kind: 'vacation', date_from: MON, date_to: MON, cancelled_at: '2026-12-01T00:00:00Z' }], dayIso: MON })), [[H(9), H(18)]]);
});

test('dateWindow → clampWindow часами здания работает как прежде', () => {
  const w = dateWindow({ hours: week({ mon: day('08:00', '20:00') }), exceptions: [], dayIso: MON });
  assert.deepEqual(seg(clampWindow(w, { from: H(9), to: H(18) })), [[H(9), H(18)]]);
});
```

- [ ] **Step 2: Run — expect FAIL** (`shiftSegments is not a function`).

Run: `node --test --test-concurrency=1 server/services/rpc/slot-engine.staff-hours.test.js`

- [ ] **Step 3: Implement** — append to `slot-engine.js` (after `clampWindow`), import at the top:

```js
import { normalizeDay, minutesOf } from '../../../public/js/shared/staff-hours-format.js';   // STAFF_HOURS_V1
```

```js
// ─── STAFF_HOURS_V1 (2026-11-30) — ОКНО ПО ДАТЕ ─────────────────────────────
// dayWindow отвечает про ДЕНЬ НЕДЕЛИ; dateWindow — про ДАТУ: исключения (отпуск, больничный,
// выходной, другие часы) и ночные смены, чьё утро принадлежит следующей дате. Ответ — та же форма
// окна {from,to,breaks}, что у dayWindow (части дня + «обеды» между ними), поэтому clampWindow,
// windowSegments и slotStarts не меняются. Плюс absence — вид исключения, если человек отсутствует.

/** Отрезки смены дня: own — в свой день, carry — утро следующего дня (ночная смена). */
export function shiftSegments(entry) {
  const d = normalizeDay(entry);
  if (!d.enabled) return { own: [], carry: [] };
  const f = minutesOf(d.from); const t = minutesOf(d.to);
  if (f == null || t == null) return { own: [], carry: [] };
  let own; let carry = [];
  if (d.overnight) { own = [[f, 1440]]; carry = [[0, t === f ? f : t]]; }
  else if (t > f) own = [[f, t]];
  else return { own: [], carry: [] };   // «18:00–09:00» без отметки ночи — опечатка, как раньше
  if (d.lunchEnabled) {
    const lf = minutesOf(d.lunchFrom); const lt = minutesOf(d.lunchTo);
    if (lf != null && lt != null && lt > lf) { own = cut(own, lf, lt); carry = cut(carry, lf, lt); }
  }
  return { own, carry };
}
function cut(list, a, b) {
  const out = [];
  for (const [x, y] of list) {
    if (b <= x || a >= y) { out.push([x, y]); continue; }
    if (a > x) out.push([x, a]);
    if (b < y) out.push([b, y]);
  }
  return out;
}

function ymdShift(ymd, days) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10) + days));
  return d.toISOString().slice(0, 10);
}
const ABSENCES = ['vacation', 'sick', 'day_off'];
function activeOn(exceptions, ymd) {
  return (exceptions || []).filter((x) => !x.cancelled_at && x.date_from <= ymd && ymd <= x.date_to);
}
/** Запись дня на дату: { entry, absence }. entry null — смены нет. */
function entryOn(hoursRaw, exceptions, ymd) {
  const act = activeOn(exceptions, ymd);
  const abs = act.find((x) => ABSENCES.includes(x.kind));
  if (abs) return { entry: null, absence: abs.kind };
  const other = act.filter((x) => x.kind === 'hours').sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
  if (other) return { entry: parseWorkingHours(other.hours) || null, absence: null };
  const hours = parseWorkingHours(hoursRaw);
  const wd = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10))).getUTCDay();
  // EMPTY_HOURS_DEFAULT_V1 — график не задан: 09:00–18:00, как dayWindow.
  if (!hours || !WEEKDAY_KEYS.some((k) => k in hours)) return { entry: { enabled: true, from: formatHhmm(DEFAULT_FROM_MIN), to: formatHhmm(DEFAULT_TO_MIN) }, absence: null };
  return { entry: hours[WEEKDAY_KEYS[wd]] || null, absence: null };
}

/**
 * @param {{hours: string|object|null, exceptions: object[], dayIso: string}} o  dayIso 'YYYY-MM-DD' (местная дата)
 * @returns {{from:number,to:number,breaks:{from:number,to:number}[],absence:string|null}|null}
 */
export function dateWindow({ hours, exceptions = [], dayIso }) {
  const ymd = String(dayIso).slice(0, 10);
  const today = entryOn(hours, exceptions, ymd);
  const yesterday = entryOn(hours, exceptions, ymdShift(ymd, -1));
  const parts = [...(today.entry ? shiftSegments(today.entry).own : []), ...(yesterday.entry ? shiftSegments(yesterday.entry).carry : [])]
    .sort((a, b) => a[0] - b[0]);
  if (!parts.length) return today.absence ? { from: 0, to: 0, breaks: [], absence: today.absence } : null;
  const from = parts[0][0];
  const to = Math.max(...parts.map((p) => p[1]));
  const breaks = [];
  let cursor = parts[0][1];
  for (const [x, y] of parts.slice(1)) { if (x > cursor) breaks.push({ from: cursor, to: x }); cursor = Math.max(cursor, y); }
  return { from, to, breaks, absence: today.absence };
}
```

Note: an absence with no carry returns a zero-length window `{from:0,to:0}` so callers can read `absence`; `windowSegments` of it is `[]` and `clampWindow` turns it into `null` — `resourceWindow` (Task 4) must read `absence` before clamping.

- [ ] **Step 4: Run — expect PASS**, then the old engine tests: `node --test --test-concurrency=1 server/services/rpc/slot-engine.test.js` — PASS (nothing existing changed).

- [ ] **Step 5: Commit** — files `server/services/rpc/slot-engine.js`, `server/services/rpc/slot-engine.staff-hours.test.js`; «Движок записи: окно по дате — ночные смены и исключения (STAFF_HOURS_V1, шаг 2)».

---

### Task 3: Migration 301

**Files:**
- Create: `server/db/migrations/301_staff_hours.sql`, `server/db/migrations/301.test.js`

- [ ] **Step 1: Write the failing test** (pattern of `300.test.js`):

```js
// 301 — STAFF_HOURS_V1: исключения графика и журнал «Кто менял».
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

test('301: таблицы, проверки, каскад', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (5, 'n1', 'x', 'nurse', 'Медсестра Тестова')").run();
  const ins = db.prepare('INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, hours) VALUES (?,?,?,?,?,?)');
  ins.run('u1', 5, 'vacation', '2026-12-01', '2026-12-10', null);
  assert.throws(() => ins.run('u2', 5, 'trip', '2026-12-01', '2026-12-01', null), /CHECK/);
  assert.throws(() => ins.run('u3', 5, 'sick', '2026-12-10', '2026-12-01', null), /CHECK/);
  assert.throws(() => ins.run('u4', 5, 'hours', '2026-12-01', '2026-12-01', null), /CHECK/);
  assert.throws(() => ins.run('u5', 5, 'vacation', '2026-12-01', '2026-12-01', '{}'), /CHECK/);
  assert.throws(() => ins.run('u1', 5, 'sick', '2026-12-20', '2026-12-21', null), /UNIQUE/);
  db.prepare("INSERT INTO staff_hours_log (user_id, actor_id, action, before, after) VALUES (5, NULL, 'week', '{}', '{}')").run();
  db.prepare('DELETE FROM users WHERE id = 5').run();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM staff_hours_exceptions').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM staff_hours_log').get().n, 0);
});
```

- [ ] **Step 2: Run — FAIL** (`no such table`). Run: `node --test --test-concurrency=1 server/db/migrations/301.test.js`

- [ ] **Step 3: Create `301_staff_hours.sql`** with exactly the two tables and two indexes from the spec, §1 (header comment in Russian: owner request, why soft delete — deletes do not travel to branches).

- [ ] **Step 4: Run — PASS.** Also `node --test --test-concurrency=1 server/db/schema-registry.test.js` (registry/schema consistency) — PASS.

- [ ] **Step 5: Commit** — «Миграция 301: исключения графика и журнал рабочих часов (STAFF_HOURS_V1, шаг 3)».

---

### Task 4: Calendar uses exceptions

**Files:**
- Modify: `server/services/rpc/calendar.js` (`resourceWindow` ~566, `calendar_windows` `put` ~1178, `calendar_book` window refusal)
- Test: `server/services/rpc/calendar.staff-hours.test.js`

- [ ] **Step 1: Find the booking refusal text**: `grep -n "вне рабочего\|не принимает\|не работает" server/services/rpc/calendar.js` — note the function and message used when `win` is null.

- [ ] **Step 2: Write the failing test** (uses `startCrmApp`, doctor 10, service 30):

```js
// STAFF_HOURS_V1 — календарь не предлагает и не записывает на отпуск; ночная смена — утро следующего дня.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startCrmApp, localDay } from '../../test-helpers/crm-unify-app.js';

const D = localDay(3);
const allWeek = JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map((k) => [k, { enabled: true, from: '09:00', to: '18:00' }])));

test('отпуск: свободных окон нет, запись отказывает словами «в отпуске»', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('x1', 10, 'vacation', ?, ?)").run(D, D);
  });
  try {
    const slots = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: D, service_id: 30 });
    assert.equal(slots.status, 200, slots.text);
    assert.equal((slots.json.data.slots || []).length, 0);
    const book = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: D + 'T10:00:00' });
    assert.notEqual(book.status, 200);
    assert.match(book.text, /отпуск/i);
    const win = await t.rpc('calendar_windows', 'reg', { doctor_ids: [10], from: D, to: D });
    assert.equal(win.json.data['d10'][D].absence, 'vacation');
  } finally { t.close(); }
});

test('отменённый отпуск снова даёт окна', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, cancelled_at) VALUES ('x2', 10, 'vacation', ?, ?, '2026-01-01T00:00:00Z')").run(D, D);
  });
  try {
    const slots = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: D, service_id: 30 });
    assert.ok(slots.json.data.slots.length > 0);
  } finally { t.close(); }
});
```

Before running, confirm the argument names of `calendar_slots` / `calendar_book` / `calendar_windows` and the response keys with `grep -n "export function calendarSlots\|export function calendarBook\|export function calendarWindows" -A25 server/services/rpc/calendar.js` and adjust the test to them (keys of `calendar_windows` output: see `put(key, …)`).

- [ ] **Step 3: Run — FAIL** (slots offered on vacation).

- [ ] **Step 4: Implement** in `calendar.js`:

```js
import { dateWindow } from './slot-engine.js';   // STAFF_HOURS_V1

// STAFF_HOURS_V1 — исключения врача, задевающие день и канун (ночная смена накануне).
function staffExceptions(db, userId, dayIso) {
  const ymd = String(dayIso).slice(0, 10);
  const prev = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10) - 1)).toISOString().slice(0, 10);
  try {
    return db.prepare(`SELECT kind, date_from, date_to, hours, created_at FROM staff_hours_exceptions
                        WHERE user_id = ? AND cancelled_at IS NULL AND date_from <= ? AND date_to >= ?`).all(userId, ymd, prev);
  } catch { return []; }   // база без мигр. 301 (тесты старых миграций)
}

/** Окно ресурса на день, уже суженное часами клиники. absence — врач отсутствует (вид исключения). */
function resourceWindow(db, { doctor, room, dayIso }) {
  const weekday = localMidnight(dayIso).getDay();
  const res = doctor || room;
  if (!res) return null;
  const win = doctor
    ? dateWindow({ hours: doctor.working_hours, exceptions: staffExceptions(db, doctor.id, dayIso), dayIso })
    : dayWindow(res.working_hours, weekday);
  const branchId = doctor ? doctor.branch_id : null;
  const branch = branchId ? db.prepare('SELECT id, working_hours, is_24_7 FROM branches WHERE id = ?').get(branchId) : null;
  const clamped = clampWindow(win && win.to > win.from ? win : null, clinicWindow(branch, weekday));
  if (clamped && win && win.absence) clamped.absence = win.absence;
  if (!clamped && win && win.absence) return { from: 0, to: 0, breaks: [], absence: win.absence };
  return clamped;
}
```

Make sure every caller that tests `if (!win)` also treats `win.to <= win.from` as closed — add a helper `const open = (w) => !!w && w.to > w.from;` and replace `!win` checks in the four callers with `!open(win)`.

In `calendar_windows` `put`: `byDay[dayIso] = open(win) ? { from, to, breaks, absence: win.absence || null } : (win && win.absence ? { closed: true, absence: win.absence } : null);`

In `calendar_book`, where the window is missing, use the absence message:

```js
const ABSENCE_WORDS = { vacation: 'в отпуске', sick: 'на больничном', day_off: 'в этот день не работает' };
if (win && win.absence && !open(win)) throw new RpcError(`Врач ${ABSENCE_WORDS[win.absence]} — выберите другой день или врача.`, 409, 'conflict');
```

- [ ] **Step 5: Run the new test and all calendar tests** — `node --test --test-concurrency=2 server/services/rpc/calendar*.test.js server/services/rpc/doctor-public*.test.js` — PASS. Any existing assertion on `calendar_windows` shape that now sees `absence: null` must be widened deliberately (add `absence: null` to the expected object), not loosened.

- [ ] **Step 6: Commit** — «Календарь: отпуск, больничный и выходной закрывают запись, ночная смена — утро следующего дня (STAFF_HOURS_V1, шаг 4)».

---

### Task 5: Access + list RPC

**Files:**
- Create: `server/services/rpc/staff-hours.js`
- Modify: `server/services/rpc/branch-hours.js` (export `bookableRole`), `server/services/rpc/index.js`, `server/services/control/gate.js`
- Test: `server/services/rpc/staff-hours.test.js`

- [ ] **Step 1: Write the failing test**

```js
// STAFF_HOURS_V1 — кто видит и кто меняет рабочие часы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { staffHoursAccess, staffHoursList } from './staff-hours.js';

export function clinic() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO departments (id, name, kind) VALUES (1, 'Терапия', 'clinical'), (2, 'Лаборатория', 'laboratory')").run();
  const u = db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, is_doctor, department_id, working_hours, is_active)
                        VALUES (?,?,?,?,?,?,?,?,1)`);
  u.run(1, 'adm', 'x', 'admin', 'Админ Тестов', 0, null, '');
  u.run(2, 'doc', 'x', 'doctor', 'Врач Первый', 1, 1, '{"mon":{"on":true,"from":"09:00","to":"18:00"}}');
  u.run(3, 'nurse', 'x', 'nurse', 'Медсестра Вторая', 0, 1, '');
  u.run(4, 'lab', 'x', 'lab', 'Лаборант Третий', 0, 2, '');
  u.run(5, 'reg', 'x', 'registrar', 'Регистратор Четвёртый', 0, null, '');
  db.prepare('UPDATE departments SET head_user_id = 2 WHERE id = 1').run();
  return db;
}
const as = (id, role, extra = {}) => ({ id, role, extra_roles: [], ...extra });

test('access: админ меняет всех; заведующий — свой отдел; остальные — ничего', () => {
  const db = clinic();
  const adm = staffHoursAccess(db, as(1, 'admin'));
  assert.equal(adm.editAll, true);
  const head = staffHoursAccess(db, as(2, 'doctor'));
  assert.equal(head.editAll, false);
  assert.deepEqual([...head.headOf], [1]);
  assert.equal(head.view, true);
  const reg = staffHoursAccess(db, as(5, 'registrar'));
  assert.equal(reg.view, false);
});

test('list: заведующий видит только свой отдел, editable по правилу; неактивные не видны', () => {
  const db = clinic();
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name, department_id, is_active) VALUES (6, 'old', 'x', 'nurse', 'Уволенная', 1, 0)").run();
  const out = staffHoursList(db, {}, as(2, 'doctor'));
  assert.deepEqual(out.people.map((p) => p.id).sort(), [2, 3]);
  assert.ok(out.people.every((p) => p.editable));
  assert.equal(out.people.find((p) => p.id === 2).week.mon.enabled, true, 'старая форма {on} прочитана');
  assert.equal(out.people.find((p) => p.id === 2).is_head, true);
  const all = staffHoursList(db, {}, as(1, 'admin'));
  assert.deepEqual(all.people.map((p) => p.id).sort(), [1, 2, 3, 4, 5]);
});

test('list: без права — 403', () => {
  const db = clinic();
  assert.throws(() => staffHoursList(db, {}, as(5, 'registrar')), (e) => e.status === 403);
});

test('list: исключения в периоде приходят, отменённые — нет', () => {
  const db = clinic();
  db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('a', 3, 'sick', '2026-12-02', '2026-12-04')").run();
  db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, cancelled_at) VALUES ('b', 3, 'vacation', '2026-12-05', '2026-12-06', '2026-11-30T00:00:00Z')").run();
  const out = staffHoursList(db, { from: '2026-11-30', to: '2026-12-06' }, as(1, 'admin'));
  assert.deepEqual(out.exceptions.map((x) => x.kind), ['sick']);
});
```

Also add (grant path): insert a custom role / role_permissions row granting `settings.staff_hours` view/edit the way `server/services/rpc/departments*.test.js` grants `settings.departments` — find the helper with `grep -rn "settings.departments" server --include=*.test.js | head -3` and copy it into a test «право «Рабочие часы: Просмотр» — видит всех, ничего не меняет; «Изменение» — меняет всех».

- [ ] **Step 2: Run — FAIL** (module not found).

- [ ] **Step 3: Implement `staff-hours.js` (access + list)**

```js
// STAFF_HOURS_V1 (2026-11-30) — «Рабочие часы»: кто видит и меняет график сотрудников, исключения
// по датам, журнал «Кто менял». Спецификация: docs/specs/2026-11-30-staff-hours-design.md.
import { randomUUID } from 'node:crypto';
import { grantAllowsAdminOr, isAdminUser } from '../grants.js';
import { readIdentity } from '../branch-sync/identity.js';
import { patientDataRefusal } from '../../db/patient-data-gate.js';
import { bookableRole } from './branch-hours.js';
import { normalizeWeek, normalizeDay, weekProblem, exceptionProblem, WEEK_KEYS, EXCEPTION_LABELS } from '../../../public/js/shared/staff-hours-format.js';

export class RpcError extends Error {
  constructor(message, status = 400, code = null) { super(message); this.status = status; if (code) this.code = code; }
}
export const KEY = 'settings.staff_hours';
const DENIED = 'Рабочие часы недоступны вашей роли. Право выдаёт администратор в «Настройки → Роли».';
const BRANCH_LOCK = 'Часы этого сотрудника меняются в главной клинике.';

export function staffHoursAccess(db, user) {
  const admin = isAdminUser(user);
  const editAll = admin || grantAllowsAdminOr(db, user, KEY, 'edit');
  const viewAll = editAll || grantAllowsAdminOr(db, user, KEY, 'view');
  const headOf = new Set(user && user.id
    ? db.prepare('SELECT id FROM departments WHERE head_user_id = ? AND active = 1').all(user.id).map((r) => Number(r.id))
    : []);
  return { view: viewAll || headOf.size > 0, viewAll, editAll, headOf };
}

function isSecondary(db) {
  try { return readIdentity(db).role === 'secondary'; } catch { return false; }
}
function canEditPerson(db, access, person) {
  if (isSecondary(db) && Number(person.is_local) === 0) return { ok: false, reason: BRANCH_LOCK };
  if (access.editAll) return { ok: true };
  if (person.department_id != null && access.headOf.has(Number(person.department_id))) return { ok: true };
  return { ok: false, reason: 'Менять часы этого сотрудника может администратор, заведующий его отделом или тот, кому выдано «Рабочие часы: Изменение».' };
}
function requireView(db, user) {
  const access = staffHoursAccess(db, user);
  if (!access.view) throw new RpcError(DENIED, 403, 'forbidden');
  return access;
}

/** Вид сотрудника для фильтра «Должность». */
export function kindOf(u) {
  const roles = [u.role, ...safeArr(u.extra_roles)];
  if (Number(u.is_doctor) === 1 || roles.includes('doctor')) return 'doctor';
  if (roles.some((r) => r === 'nurse' || r === 'head_nurse')) return 'nurse';
  if (roles.includes('lab')) return 'lab';
  if (roles.includes('registrar') || roles.includes('callcenter')) return 'registrar';
  if (roles.includes('cashier')) return 'cashier';
  return 'other';
}
function safeArr(v) { if (Array.isArray(v)) return v; try { const p = JSON.parse(v || '[]'); return Array.isArray(p) ? p : []; } catch { return []; } }

const PEOPLE_SQL = `SELECT u.id, u.full_name, u.role, u.extra_roles, u.is_doctor, u.specialty, u.service_rates, u.working_hours,
                           u.department_id, u.is_local, d.name AS department, d.head_user_id
                      FROM users u LEFT JOIN departments d ON d.id = u.department_id
                     WHERE u.is_active = 1`;

export function staffHoursList(db, args, user) {
  const access = requireView(db, user);
  const a = args || {};
  let rows = db.prepare(PEOPLE_SQL + ' ORDER BY COALESCE(d.name, \'\'), u.full_name, u.id').all();
  if (!access.viewAll) rows = rows.filter((r) => r.department_id != null && access.headOf.has(Number(r.department_id)));
  const people = rows.map((r) => {
    const can = canEditPerson(db, access, r);
    return {
      id: r.id, name: r.full_name || '', kind: kindOf(r), specialty: r.specialty || '',
      department_id: r.department_id ?? null, department: r.department || '',
      is_head: r.head_user_id != null && Number(r.head_user_id) === Number(r.id),
      bookable: bookableRole(r) != null, week: normalizeWeek(r.working_hours),
      editable: can.ok, locked_reason: can.ok ? null : can.reason,
    };
  });
  const ids = people.map((p) => p.id);
  let exceptions = [];
  if (a.from && a.to && ids.length) {
    exceptions = db.prepare(`SELECT id, user_id, kind, date_from, date_to, hours, note FROM staff_hours_exceptions
                              WHERE cancelled_at IS NULL AND date_from <= ? AND date_to >= ?
                                AND user_id IN (${ids.map(() => '?').join(',')}) ORDER BY date_from, id`).all(String(a.to), String(a.from), ...ids)
      .map((x) => ({ ...x, hours: x.hours ? normalizeDay(JSON.parse(x.hours)) : null }));
  }
  const departments = db.prepare('SELECT id, name, head_user_id FROM departments WHERE active = 1 ORDER BY name').all()
    .filter((d) => access.viewAll || access.headOf.has(Number(d.id)));
  return { people, exceptions, departments, access: { editAll: access.editAll, viewAll: access.viewAll, headOf: [...access.headOf] } };
}
```

Export `bookableRole` from `branch-hours.js` (`export function bookableRole(u)` — only the keyword changes).

Register in `rpc/index.js` next to `branch_hours_impact`:

```js
import { staffHoursList } from './staff-hours.js';   // STAFF_HOURS_V1
  staff_hours_list: (db, args, user) => staffHoursList(db, args, user),
```

Add `'staff_hours_list'` to `READ_ONLY_RPCS` in `control/gate.js`.

- [ ] **Step 4: Run — PASS.** Also `node --test --test-concurrency=1 server/services/rpc/branch-hours.test.js server/services/control/gate.test.js` — PASS (gate tests may assert every RPC is classified: keep them green).

- [ ] **Step 5: Commit** — «Рабочие часы: кто видит и меняет, список сотрудников по отделам (STAFF_HOURS_V1, шаг 5)».

---

### Task 6: Save the week + log + `/api/users` validation

**Files:**
- Modify: `server/services/rpc/staff-hours.js`, `server/services/rpc/index.js`, `server/services/control/gate.js` (write, not read-only), `server/routes/users.js:157-160`
- Test: append to `server/services/rpc/staff-hours.test.js`; `server/routes/users.working-hours.test.js`

- [ ] **Step 1: Failing tests**

```js
import { staffHoursSave } from './staff-hours.js';

test('save: только переданные дни меняются, журнал пишет до и после', () => {
  const db = clinic();
  staffHoursSave(db, { user_ids: [2], days: { tue: { enabled: true, from: '10:00', to: '16:00' } } }, as(1, 'admin'));
  const w = JSON.parse(db.prepare('SELECT working_hours FROM users WHERE id = 2').get().working_hours);
  assert.equal(w.mon.enabled, true, 'понедельник не тронут');
  assert.equal(w.tue.from, '10:00');
  assert.equal(w.tue.overnight, false, 'записано в одной форме');
  const log = db.prepare('SELECT * FROM staff_hours_log WHERE user_id = 2').all();
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'week');
  assert.equal(log[0].actor_id, 1);
});

test('save: всё или ничего — чужой отдел у заведующего отказывает целиком', () => {
  const db = clinic();
  assert.throws(() => staffHoursSave(db, { user_ids: [3, 4], days: { mon: { enabled: false } } }, as(2, 'doctor')),
    (e) => e.status === 403 && /Лаборант Третий/.test(e.message));
  assert.equal(db.prepare('SELECT working_hours FROM users WHERE id = 3').get().working_hours, '', 'медсестру не тронули');
});

test('save: неверный день — 400 с названием дня', () => {
  const db = clinic();
  assert.throws(() => staffHoursSave(db, { user_ids: [3], days: { fri: { enabled: true, from: '18:00', to: '09:00' } } }, as(1, 'admin')),
    (e) => e.status === 400 && /^Пт: /.test(e.message));
});
```

`server/routes/users.working-hours.test.js`: start the app with `startCrmApp`, `PATCH /api/users/10` as `boss` with `working_hours: '{"fri":{"enabled":true,"from":"18:00","to":"09:00"}}'` → 400 and body mentions «Пт»; a valid week → 200. (Find the PATCH call helper: `grep -n "call(" server/test-helpers/crm-unify-app.js`.)

- [ ] **Step 2: Run — FAIL.**

- [ ] **Step 3: Implement**

```js
function logRow(db, { userId, actorId, action, before, after, impact = 0 }) {
  db.prepare('INSERT INTO staff_hours_log (user_id, actor_id, action, before, after, impact) VALUES (?,?,?,?,?,?)')
    .run(userId, actorId ?? null, action, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), impact);
}
function idsArg(v) {
  const ids = [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) throw new RpcError('Выберите сотрудников.', 400);
  if (ids.length > 500) throw new RpcError('Не больше 500 сотрудников за раз.', 400);
  return ids;
}
function personRows(db, ids) {
  const rows = db.prepare(`SELECT u.*, d.name AS department FROM users u LEFT JOIN departments d ON d.id = u.department_id
                            WHERE u.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  if (rows.length !== ids.length) throw new RpcError('Сотрудник не найден.', 404);
  return rows;
}
function requireEditAll(db, access, rows) {
  for (const r of rows) {
    const can = canEditPerson(db, access, r);
    if (!can.ok) throw new RpcError(`${r.full_name || 'Сотрудник'}: ${can.reason}`, 403, 'forbidden');
  }
}

export function staffHoursSave(db, args, user) {
  const access = requireView(db, user);
  const a = args || {};
  const ids = idsArg(a.user_ids);
  const days = a.days && typeof a.days === 'object' && !Array.isArray(a.days) ? a.days : null;
  if (!days || !Object.keys(days).length) throw new RpcError('Не выбраны дни.', 400);
  const bad = weekProblem(days);
  if (bad) throw new RpcError(bad, 400);
  const impact = Number(a.impact_count) || 0;   // экран сообщает, сколько записей он показал (для журнала)
  const run = db.transaction(() => {
    const rows = personRows(db, ids);
    requireEditAll(db, access, rows);
    const upd = db.prepare('UPDATE users SET working_hours = ? WHERE id = ?');
    for (const r of rows) {
      const before = normalizeWeek(r.working_hours);
      const after = { ...before };
      for (const k of Object.keys(days)) after[k] = normalizeDay(days[k]);
      upd.run(JSON.stringify(after), r.id);
      logRow(db, { userId: r.id, actorId: user && user.id, action: 'week', before, after, impact });
    }
    return { saved: rows.length };
  });
  return run();
}
```

Register `staff_hours_save` in `rpc/index.js`; NOT in `READ_ONLY_RPCS` (it is a write; licence lock applies).

In `routes/users.js` replace the `working_hours` block:

```js
  if (body.working_hours !== undefined) {
    if (typeof body.working_hours !== 'string') return { ok: false, message: 'Часы работы указаны неверно.' };
    // STAFF_HOURS_V1 — та же проверка, что у «Рабочих часов»: неверный день — отказ, а не тихая запись.
    const bad = body.working_hours.trim() ? weekProblem(body.working_hours) : null;
    if (bad) return { ok: false, message: bad };
    fields.working_hours = body.working_hours.slice(0, 4000);
  }
```

with `import { weekProblem } from '../../public/js/shared/staff-hours-format.js';` at the top.

- [ ] **Step 4: Run** the two test files and `node --test --test-concurrency=2 server/routes/users*.test.js` — PASS.

- [ ] **Step 5: Commit** — «Рабочие часы: сохранение графика выбранным сотрудникам и журнал; карточка сотрудника проверяет часы (STAFF_HOURS_V1, шаг 6)».

---

### Task 7: Exceptions add / cancel

**Files:** `server/services/rpc/staff-hours.js`, `rpc/index.js`; tests appended to `staff-hours.test.js`.

- [ ] **Step 1: Failing tests**

```js
import { staffHoursExceptionAdd, staffHoursExceptionCancel } from './staff-hours.js';

test('исключение: добавить, пересечение отказывает, отмена — мягкая, журнал', () => {
  const db = clinic();
  const x = staffHoursExceptionAdd(db, { user_id: 3, kind: 'vacation', date_from: '2026-12-01', date_to: '2026-12-10', note: 'Ежегодный' }, as(1, 'admin'));
  assert.ok(x.id > 0 && x.uid);
  assert.throws(() => staffHoursExceptionAdd(db, { user_id: 3, kind: 'sick', date_from: '2026-12-10', date_to: '2026-12-12' }, as(1, 'admin')),
    (e) => e.status === 409 && /Отпуск/.test(e.message));
  staffHoursExceptionCancel(db, { id: x.id }, as(1, 'admin'));
  assert.ok(db.prepare('SELECT cancelled_at FROM staff_hours_exceptions WHERE id = ?').get(x.id).cancelled_at);
  staffHoursExceptionAdd(db, { user_id: 3, kind: 'sick', date_from: '2026-12-10', date_to: '2026-12-12' }, as(1, 'admin'));   // после отмены — можно
  assert.deepEqual(db.prepare('SELECT action FROM staff_hours_log WHERE user_id = 3 ORDER BY id').all().map((r) => r.action),
    ['exception_add', 'exception_cancel', 'exception_add']);
});

test('исключение: «Другие часы» хранят день в одной форме; заведующий — только свой отдел', () => {
  const db = clinic();
  const x = staffHoursExceptionAdd(db, { user_id: 3, kind: 'hours', date_from: '2026-12-03', date_to: '2026-12-03', hours: { from: '10:00', to: '14:00' } }, as(2, 'doctor'));
  assert.equal(JSON.parse(db.prepare('SELECT hours FROM staff_hours_exceptions WHERE id = ?').get(x.id).hours).enabled, true);
  assert.throws(() => staffHoursExceptionAdd(db, { user_id: 4, kind: 'day_off', date_from: '2026-12-03', date_to: '2026-12-03' }, as(2, 'doctor')),
    (e) => e.status === 403);
});
```

- [ ] **Step 2: Run — FAIL.**

- [ ] **Step 3: Implement**

```js
const fmt = (ymd) => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}`;
export function staffHoursExceptionAdd(db, args, user) {
  const access = requireView(db, user);
  const a = args || {};
  const userId = Number(a.user_id);
  if (!Number.isInteger(userId) || userId <= 0) throw new RpcError('Выберите сотрудника.', 400);
  const x = { kind: a.kind, date_from: String(a.date_from || ''), date_to: String(a.date_to || ''), hours: a.hours };
  const bad = exceptionProblem(x);
  if (bad) throw new RpcError(bad, 400);
  const note = typeof a.note === 'string' ? a.note.trim().slice(0, 300) : '';
  const run = db.transaction(() => {
    const [person] = personRows(db, [userId]);
    requireEditAll(db, access, [person]);
    const clash = db.prepare(`SELECT kind, date_from, date_to FROM staff_hours_exceptions
                               WHERE user_id = ? AND cancelled_at IS NULL AND date_from <= ? AND date_to >= ? ORDER BY date_from LIMIT 1`)
      .get(userId, x.date_to, x.date_from);
    if (clash) throw new RpcError(`На эти даты уже есть «${EXCEPTION_LABELS[clash.kind]}» ${fmt(clash.date_from)}–${fmt(clash.date_to)}.`, 409, 'conflict');
    const hours = x.kind === 'hours' ? JSON.stringify(normalizeDay({ ...x.hours, enabled: true })) : null;
    const uid = randomUUID();
    const id = Number(db.prepare(`INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, hours, note, created_by)
                                  VALUES (?,?,?,?,?,?,?,?)`).run(uid, userId, x.kind, x.date_from, x.date_to, hours, note || null, user && user.id || null).lastInsertRowid);
    logRow(db, { userId, actorId: user && user.id, action: 'exception_add', before: null, after: { kind: x.kind, date_from: x.date_from, date_to: x.date_to, hours: hours && JSON.parse(hours), note } , impact: Number(a.impact_count) || 0 });
    return { id, uid };
  });
  return run();
}

export function staffHoursExceptionCancel(db, args, user) {
  const access = requireView(db, user);
  const id = Number(args && args.id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('Исключение указано неверно.', 400);
  const run = db.transaction(() => {
    const x = db.prepare('SELECT * FROM staff_hours_exceptions WHERE id = ?').get(id);
    if (!x) throw new RpcError('Исключение не найдено.', 404);
    if (x.cancelled_at) return { cancelled: false };
    const [person] = personRows(db, [x.user_id]);
    requireEditAll(db, access, [person]);
    db.prepare("UPDATE staff_hours_exceptions SET cancelled_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(id);
    logRow(db, { userId: x.user_id, actorId: user && user.id, action: 'exception_cancel', before: { kind: x.kind, date_from: x.date_from, date_to: x.date_to }, after: null });
    return { cancelled: true };
  });
  return run();
}
```

Register `staff_hours_exception_add`, `staff_hours_exception_cancel` (writes).

- [ ] **Step 4: Run — PASS.**
- [ ] **Step 5: Commit** — «Рабочие часы: отпуск, больничный, выходной и другие часы по датам (STAFF_HOURS_V1, шаг 7)».

---

### Task 8: Impact — bookings outside the new hours

**Files:** `server/services/rpc/staff-hours.js`, `rpc/index.js`, `control/gate.js` (read-only); test `server/services/rpc/staff-hours.impact.test.js`.

- [ ] **Step 1: Failing test** (uses `startCrmApp` so visits/services exist; doctor 10):

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { startCrmApp, localDay, at } from '../../test-helpers/crm-unify-app.js';
import { staffHoursImpact } from './staff-hours.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const allWeek = JSON.stringify(Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map((k) => [k, { enabled: true, from: '09:00', to: '18:00' }])));

test('impact: запись в 16:00, новые часы до 14:00 — одна запись в списке; отпуск на её день — тоже', async () => {
  const D = localDay(2);
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status, service_id, duration_minutes) VALUES (77, 10, ?, 'scheduled', 30, 30)").run(at(D, 16));
    db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status, service_id, duration_minutes) VALUES (77, 10, ?, 'scheduled', 30, 30)").run(at(D, 10));
  });
  try {
    const wd = ['sun','mon','tue','wed','thu','fri','sat'][new Date(D + 'T12:00:00').getDay()];
    const r = staffHoursImpact(t.db, { user_ids: [10], days: { [wd]: { enabled: true, from: '09:00', to: '14:00' } } }, ADMIN);
    assert.equal(r.count, 1);
    assert.equal(r.items[0].time, '16:00');
    assert.ok(r.items[0].patient, 'админ видит пациента');
    const v = staffHoursImpact(t.db, { user_ids: [10], exception: { kind: 'vacation', date_from: D, date_to: D } }, ADMIN);
    assert.equal(v.count, 2);
  } finally { t.close(); }
});
```

- [ ] **Step 2: Run — FAIL.**

- [ ] **Step 3: Implement**

```js
import { dateWindow, windowSegments, BUSY_STATUSES } from './slot-engine.js';
import { localDate } from '../domain/day.js';

const IMPACT_LIMIT = 200;
export function staffHoursImpact(db, args, user) {
  const access = requireView(db, user);
  const a = args || {};
  const ids = idsArg(a.user_ids);
  const rows = personRows(db, ids);
  requireEditAll(db, access, rows);
  if (a.days && weekProblem(a.days)) throw new RpcError(weekProblem(a.days), 400);
  if (a.exception && exceptionProblem(a.exception)) throw new RpcError(exceptionProblem(a.exception), 400);
  const showPatient = patientDataRefusal('patients', user, db) == null;
  const nowIso = new Date().toISOString();
  const items = [];
  for (const r of rows) {
    const week = normalizeWeek(r.working_hours);
    if (a.days) for (const k of Object.keys(a.days)) week[k] = normalizeDay(a.days[k]);
    const visits = db.prepare(`SELECT v.id, v.visit_date, COALESCE(v.duration_minutes, 30) AS dur, ${localDate('v.visit_date')} AS day,
                                      p.full_name AS patient, COALESCE(s.name, '') AS service
                                 FROM visits v LEFT JOIN patients p ON p.id = v.patient_id LEFT JOIN services s ON s.id = v.service_id
                                WHERE v.doctor_id = ? AND v.visit_date >= ? AND v.status IN (${BUSY_STATUSES.map(() => '?').join(',')})
                                ORDER BY v.visit_date LIMIT 2000`).all(r.id, nowIso, ...BUSY_STATUSES);
    const exc = db.prepare('SELECT kind, date_from, date_to, hours, created_at FROM staff_hours_exceptions WHERE user_id = ? AND cancelled_at IS NULL').all(r.id);
    if (a.exception) exc.push({ ...a.exception, hours: a.exception.hours ? JSON.stringify({ ...a.exception.hours, enabled: true }) : null, created_at: '9999' });
    for (const v of visits) {
      const win = dateWindow({ hours: JSON.stringify(week), exceptions: exc, dayIso: v.day });
      const start = new Date(v.visit_date); const startMin = start.getHours() * 60 + start.getMinutes();
      const endMin = startMin + Number(v.dur);
      const fits = windowSegments(win && win.to > win.from ? win : null).some((s) => s.from <= startMin && endMin <= s.to);
      if (!fits) items.push({ visit_id: v.id, user_id: r.id, person: r.full_name || '', date: v.day,
        time: String(start.getHours()).padStart(2, '0') + ':' + String(start.getMinutes()).padStart(2, '0'),
        service: v.service, ...(showPatient ? { patient: v.patient || '' } : {}) });
    }
  }
  return { count: items.length, items: items.slice(0, IMPACT_LIMIT) };
}
```

Visits whose current window already excluded them are still listed — correct: they are outside the hours that will be in force. Check the visits column names first (`grep -n "duration_minutes" server/db/migrations/*.sql | head`); if `visits.duration_minutes` does not exist, use the service duration via `serviceDurationMinutes`.

Register `staff_hours_impact`; add to `READ_ONLY_RPCS`.

- [ ] **Step 4: Run — PASS.**
- [ ] **Step 5: Commit** — «Рабочие часы: какие записи окажутся вне новых часов (STAFF_HOURS_V1, шаг 8)».

---

### Task 9: «Кто менял» log RPC + `/me` access + permission key

**Files:** `server/services/rpc/staff-hours.js`, `rpc/index.js`, `control/gate.js`, `server/routes/auth.js:119-129`, `public/js/shared/permission-catalog.js` (after the `settings.departments` entry); tests appended to `staff-hours.test.js`, and the permission catalogue test (`grep -rln "permission-catalog" public/js server --include=*.test.* | head -3`).

- [ ] **Step 1: Failing tests**

```js
import { staffHoursLog } from './staff-hours.js';
test('log: новые сверху, имена; заведующий видит только свой отдел', () => {
  const db = clinic();
  staffHoursSave(db, { user_ids: [3], days: { mon: { enabled: false } } }, as(1, 'admin'));
  staffHoursSave(db, { user_ids: [4], days: { mon: { enabled: false } } }, as(1, 'admin'));
  const all = staffHoursLog(db, {}, as(1, 'admin')).rows;
  assert.deepEqual(all.map((r) => r.person), ['Лаборант Третий', 'Медсестра Вторая']);
  assert.equal(all[0].actor, 'Админ Тестов');
  assert.deepEqual(staffHoursLog(db, {}, as(2, 'doctor')).rows.map((r) => r.person), ['Медсестра Вторая']);
});
```

Catalogue test: `assert.ok(findKey('settings.staff_hours'))` and its `levels` equal `['none','view','edit']`.

`/me`: in `server/routes/auth.test.js` (or the nearest `/me` test — `grep -rln "'/api/auth/me'" server --include=*.test.js`), assert a department head gets `staff_hours: { view: true, edit: true }` and a registrar `{ view: false, edit: false }`.

- [ ] **Step 2: Run — FAIL.**

- [ ] **Step 3: Implement**

```js
export function staffHoursLog(db, args, user) {
  const access = requireView(db, user);
  const a = args || {};
  const limit = Math.min(Math.max(Number(a.limit) || 50, 1), 500);
  const rows = db.prepare(`SELECT l.id, l.user_id, l.action, l.before, l.after, l.impact, l.created_at,
                                  p.full_name AS person, p.department_id, ac.full_name AS actor
                             FROM staff_hours_log l JOIN users p ON p.id = l.user_id LEFT JOIN users ac ON ac.id = l.actor_id
                            ${a.user_id ? 'WHERE l.user_id = ?' : ''} ORDER BY l.id DESC LIMIT ?`)
    .all(...(a.user_id ? [Number(a.user_id)] : []), limit * 4)
    .filter((r) => access.viewAll || (r.department_id != null && access.headOf.has(Number(r.department_id))))
    .slice(0, limit)
    .map((r) => ({ id: r.id, user_id: r.user_id, person: r.person || '', actor: r.actor || '', action: r.action,
      before: r.before ? JSON.parse(r.before) : null, after: r.after ? JSON.parse(r.after) : null, impact: r.impact, created_at: r.created_at }));
  return { rows };
}
```

Register `staff_hours_log` (read-only). In `auth.js` `/me`:

```js
import { staffHoursAccess } from '../services/rpc/staff-hours.js';   // STAFF_HOURS_V1
    let staffHours = { view: false, edit: false };
    try { const acc = staffHoursAccess(db, req.user); staffHours = { view: acc.view, edit: acc.editAll || acc.headOf.size > 0 }; } catch { /* база без отделов */ }
    res.json(ended ? { user: req.user, act_as_id: actAsId, act_as_ended: { reason: ended }, staff_hours: staffHours }
                   : { user: req.user, act_as_id: actAsId, staff_hours: staffHours });
```

Permission catalogue entry (spec §4), placed right after `settings.departments`:

```js
      // STAFF_HOURS_V1 — «Рабочие часы»: график, отпуска и больничные любого сотрудника. Независимо от «Сотрудников»:
      // старшей медсестре можно дать часы без учётных записей. Заведующий отделом меняет свой отдел и без этого права.
      { key: 'settings.staff_hours', group: 'Управление пользователями и сотрудниками', label: 'Рабочие часы', desc: 'График работы сотрудников, отпуска и больничные.', levels: ['none', 'view', 'edit'], levelDesc: { view: 'Видит рабочие часы всех сотрудников.', edit: 'Меняет рабочие часы, отпуска и больничные любого сотрудника.' }, enforced: 'rpc:staff_hours_save' },
```

- [ ] **Step 4: Run** the touched tests + `node --test --test-concurrency=2 public/js/shared/*.test.js public/js/admin/__tests__/role*.test.mjs` — PASS.
- [ ] **Step 5: Commit** — «Рабочие часы: журнал «Кто менял», право в «Ролях», доступ в /me (STAFF_HOURS_V1, шаг 9)».

---

### Task 10: Branches and test-data wipe

**Files:** `server/services/branch-sync/catalogue.js` (new spec after `users`), `server/services/test-data-wipe-plan.js`; tests in `server/services/branch-sync/catalogue.staff-hours.test.js` and the existing wipe-plan test.

- [ ] **Step 1: Failing test** — copy the harness of the nearest catalogue test that moves `users` main → branch (`grep -rln "name: 'users'\|catalogue" server/services/branch-sync/*.test.js | head`): main has user `doc` with an exception; export → import into a branch; branch has the exception with the branch's own `user_id` for `doc`; cancel it in main, sync again → branch row `cancelled_at` set. Wipe test: `staff_hours_exceptions` and `staff_hours_log` are in the KEEP list.

- [ ] **Step 2: Run — FAIL.**

- [ ] **Step 3: Implement** — after the `users` spec:

```js
  // STAFF_HOURS_V1 — исключения графика едут за сотрудником: иначе календарь филиала предлагал бы
  // пациенту врача в отпуске. Отмена — колонка cancelled_at (удаления по каналу не едут).
  {
    name: 'staff_hours_exceptions',
    mainOnly: true,
    columns: ['user_id', 'kind', 'date_from', 'date_to', 'hours', 'note', 'cancelled_at'],
    refs: { user_id: 'users' },
    natural: ['uid'],
  },
```

Check whether `natural` columns must also be listed in `columns` by reading how `users` handles `username` (it lists it in `columns`) — if so, add `'uid'` to `columns`. In `test-data-wipe-plan.js` add both tables to the kept/settings list with a one-line reason (follow the `referral_net_price_from` entry added in 3.29.0).

- [ ] **Step 4: Run — PASS** (+ `node --test --test-concurrency=2 server/services/branch-sync/*.test.js server/services/test-data-wipe*.test.js`).
- [ ] **Step 5: Commit** — «Рабочие часы: исключения едут в филиалы, очистка тестовых данных их сохраняет (STAFF_HOURS_V1, шаг 10)».

---

### Task 11: Screen logic helpers

**Files:** Create `public/js/admin/views/staff-hours-logic.js`, test `public/js/admin/__tests__/staff-hours-logic.test.mjs`.

- [ ] **Step 1: Failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { KIND_LABELS, filterPeople, groupByDepartment, weekDates, cellModel, hoursText } from '../views/staff-hours-logic.js';

const P = (id, name, dep, kind, extra = {}) => ({ id, name, department_id: dep, department: dep ? 'Отдел ' + dep : '', kind, is_head: false, week: {}, ...extra });

test('filterPeople: отдел, должность, поиск без регистра', () => {
  const ps = [P(1, 'Иванова Анна', 1, 'nurse'), P(2, 'Петров Олег', 1, 'doctor'), P(3, 'Сидорова', 2, 'lab')];
  assert.deepEqual(filterPeople(ps, { department_id: 1 }).map((p) => p.id), [1, 2]);
  assert.deepEqual(filterPeople(ps, { kind: 'lab' }).map((p) => p.id), [3]);
  assert.deepEqual(filterPeople(ps, { q: 'петр' }).map((p) => p.id), [2]);
});

test('groupByDepartment: заведующий первым, без отдела — в конце', () => {
  const g = groupByDepartment([P(1, 'Б', 1, 'nurse'), P(2, 'А', 1, 'doctor', { is_head: true }), P(3, 'В', null, 'other')]);
  assert.deepEqual(g.map((x) => x.title), ['Отдел 1', 'Без отдела']);
  assert.deepEqual(g[0].people.map((p) => p.id), [2, 1]);
});

test('weekDates: понедельник недели, 7 дат', () => {
  assert.deepEqual(weekDates('2026-12-03'), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
});

test('cellModel: исключение бьёт график; «Другие часы» показывают свои часы', () => {
  const p = P(1, 'А', 1, 'nurse', { week: { mon: { enabled: true, from: '09:00', to: '18:00' } } });
  assert.deepEqual(cellModel(p, 'mon', null, []), { text: '09:00–18:00', sub: '', chip: null, off: false });
  const exc = [{ user_id: 1, kind: 'vacation', date_from: '2026-11-30', date_to: '2026-11-30' }];
  assert.equal(cellModel(p, 'mon', '2026-11-30', exc).chip, 'vacation');
  const oth = [{ user_id: 1, kind: 'hours', date_from: '2026-11-30', date_to: '2026-11-30', hours: { enabled: true, from: '10:00', to: '14:00' } }];
  assert.equal(cellModel(p, 'mon', '2026-11-30', oth).text, '10:00–14:00');
  const night = P(2, 'Н', 1, 'nurse', { week: { mon: { enabled: true, from: '20:00', to: '08:00', overnight: true } } });
  assert.equal(cellModel(night, 'mon', null, []).sub, 'ночь');
});

test('hoursText: 2280 минут → «38 ч»', () => {
  assert.equal(hoursText(2280), '38 ч');
  assert.equal(hoursText(2310), '38,5 ч');
});
```

- [ ] **Step 2: Run — FAIL.**
- [ ] **Step 3: Implement** — pure ES module; `KIND_LABELS = { doctor: 'Врачи', nurse: 'Медсёстры', lab: 'Лаборатория', registrar: 'Регистратура', cashier: 'Касса', other: 'Прочие' }`; `cellModel` uses `normalizeDay`/`dayLabel` from `../../shared/staff-hours-format.js`, `sub` = `'обед HH:MM–HH:MM'` when lunch, `'ночь'` when overnight (not «Сутки»), `off` = not enabled; with a date: the first active exception for that person covering the date sets `chip` (`kind`), `hours` exceptions replace text. `weekDates(ymd)` from the Monday of that week. `groupByDepartment` sorts groups by title, heads first, then by name; `null` department → «Без отдела» last.
- [ ] **Step 4: Run — PASS.**
- [ ] **Step 5: Commit** — «Рабочие часы: логика экрана — фильтры, группы, недели, ячейки (STAFF_HOURS_V1, шаг 11)».

---

### Task 12: Day editor and week editor

**Files:** Create `public/js/admin/views/staff-hours-day.js`, test `public/js/admin/__tests__/staff-hours-day.test.mjs` (stub DOM copied from `procurement-filters.test.mjs` lines 1–90).

- [ ] **Step 1: Failing test** — `dayEditor({ value, onSave })` renders: checkbox «Работает», two `input[type=time]` «С»/«До», checkbox «Ночная смена (до следующего дня)», checkbox «Обед» with two times, button «Сохранить». Assertions: toggling «Работает» off disables the times; setting 18:00→09:00 without «Ночная смена» shows the validator message in a `role="alert"` element and does NOT call `onSave`; with «Ночная смена» calls `onSave({ enabled:true, from:'20:00', to:'08:00', overnight:true, lunchEnabled:false, lunchFrom:'13:00', lunchTo:'14:00' })`. `weekEditor({ week, onChange })` renders 7 rows (Пн…Вс), each row's summary uses `dayLabel`, «Применить ко всем будням» copies Monday to Tue–Fri and calls `onChange(key, entry)` for each.
- [ ] **Step 2: Run — FAIL.**
- [ ] **Step 3: Implement** with `h()`, `Icon()`, `tr()`; validation via `dayEntryProblem`; labels with `for`/`aria-label`; no inline colours except CSS variables; export `dayEditor`, `weekEditor`, `openDayEditor(anchor, opts)` (positions a popover via the existing modal helper — `grep -n "export function openModal\|export function popover" public/js/admin/ui.js` and use what exists).
- [ ] **Step 4: Run — PASS.**
- [ ] **Step 5: Commit** — «Рабочие часы: окно дня — смена, ночь, обед (STAFF_HOURS_V1, шаг 12)».

---

### Task 13: The «Рабочие часы» screen + route, nav, tile, tab strip

**Files:** Create `public/js/admin/views/staff-hours.js`; modify `public/js/admin.js` (import, `case 'staff-hours'`, breadcrumbs map ~368 `'staff-hours': ['Настройки', 'Рабочие часы']`, parent map ~886 `'staff-hours': 'settings'`), `public/js/admin/permissions.js` (~912 `'staff-hours': 'settings.staff_hours'` + head visibility from `/me` `staff_hours.view`), `public/js/admin/views/settings-hub.js` (tile in `staff` group: label «Рабочие часы», desc «График, отпуска и больничные сотрудников», icon `'Clock'`, `route: 'staff-hours'`), `public/js/admin/views/employees.js` (tab strip «Список · Рабочие часы» at the top of `paint`), `public/js/admin/auth.js` (store `me.staff_hours` — find where `/api/auth/me` is read: `grep -rn "auth/me" public/js/admin/*.js`); test `public/js/admin/__tests__/staff-hours.test.mjs`.

- [ ] **Step 1: Failing test** (stub DOM + fake `fetch` answering `/api/rpc/staff_hours_list` with two departments, a head, a night nurse, a locked person, and one vacation exception; `staff_hours_impact` → `{count: 1, items: [...]}`; `staff_hours_save` records its body):
  1. renders group headers «Терапия», «Лаборатория»; head row first with the star icon;
  2. cell texts «09:00–18:00», «20:00–08:00» + «ночь», «Выходной»;
  3. «Отдел» filter leaves one group; search filters by name;
  4. switching to «По датам» shows the «Отпуск» chip in the right column and week title «30 ноября – 6 декабря»;
  5. locked row: cell not clickable, `aria-disabled="true"`;
  6. click a cell → editor → change «До» to 14:00 → «Сохранить» → impact modal «1 запись вне новых часов» → «Сохранить всё равно» → `staff_hours_save` called with `{ user_ids: [id], days: { mon: {...} }, impact_count: 1 }`;
  7. select two rows → «Задать часы выбранным» → save sends both ids;
  8. «Исключение» → «Больничный», dates → `staff_hours_exception_add` body correct;
  9. every new Russian string is a key in `i18n-strings.js` with uz/en without Cyrillic (reuse the checker of `crm-bookings-tab.test.mjs`).
- [ ] **Step 2: Run — FAIL.**
- [ ] **Step 3: Implement** per spec §5: table inside `div.sh-scroll { overflow-x:auto }`, sticky first column, today column class `sh-today`, chips use `var(--...)` tokens from `public/css/admin-views.css` (add `.sh-*` rules there), toolbar wraps (`flex-wrap`). All RPCs via `supabase.rpc`. Impact failure → modal text «Не удалось проверить записи» with «Сохранить». «Кто менял» panel collapsed by default, lazy-loads `staff_hours_log`. Head without Settings sees «Рабочие часы» in the left column (permissions map + `me.staff_hours.view`).
- [ ] **Step 4: Run** the new test + `node --test --test-concurrency=2 public/js/admin/__tests__/employees*.test.mjs public/js/admin/__tests__/settings-hub*.test.mjs public/js/admin/nav-visibility-logic.test.js` — PASS.
- [ ] **Step 5: Commit** — «Рабочие часы: экран — неделя по отделам, ночные смены, исключения, массовое изменение, предупреждение о записях (STAFF_HOURS_V1, шаг 13)».

---

### Task 14: Employee screens use the same editor

**Files:** `public/js/admin/views/employees.js` (~1815 `weekHoursGrid` → `weekEditor`; `parseHours` ~538 → `normalizeWeek`), `public/js/admin/views/employee-editor.js` (~240 read, ~1224 write → `normalizeWeek` / `weekEditor`); tests: existing `employees*.test.mjs`, `employee-editor*.test.mjs` updated to the canonical shape (`{enabled,…,overnight:false}` instead of `{on,…}`).

- [ ] **Step 1:** Update the existing assertions that pin the old `{on}` shape to the canonical shape (they must fail first against the old code — run them).
- [ ] **Step 2:** Replace both grids; saving sends `JSON.stringify(normalizeWeek(...))`.
- [ ] **Step 3:** Run `node --test --test-concurrency=2 public/js/admin/__tests__/employee*.test.mjs public/js/admin/views/*employee*.test.js server/routes/users*.test.js` — PASS. Confirm `weekHoursGrid` is still used by `branch-hours-card.js` only: `grep -rn "weekHoursGrid" public/js --include=*.js | grep -v test`.
- [ ] **Step 4: Commit** — «Сотрудники: карточка и список правят часы тем же окном, что «Рабочие часы» (STAFF_HOURS_V1, шаг 14)».

---

### Task 15: Room calendar shows absences

**Files:** `public/js/admin/views/room-calendar.js` (where `calendar_windows` result is applied, ~546); test in the existing room-calendar test file (`grep -rln "room-calendar" public/js/admin/__tests__`).

- [ ] **Step 1: Failing test:** `calendar_windows` answers `{ closed: true, absence: 'vacation' }` for the doctor's day → the column header shows a chip «Отпуск» and the column is shaded as non-working.
- [ ] **Step 2: Implement:** when `byDay[day]` has `absence`, add `h('span', { class: 'chip sh-chip-' + absence }, tr(EXCEPTION_LABELS[absence]))` to the header; treat `closed` like `null` for shading.
- [ ] **Step 3: Run — PASS.**
- [ ] **Step 4: Commit** — «Календарь записи: отпуск, больничный и выходной врача видны в шапке колонки (STAFF_HOURS_V1, шаг 15)».

---

### Task 16: Strings, review, full suite

- [ ] **Step 1:** `i18n-strings.js` — every new key (screen, editor, exception labels, messages shown to staff) with ru/uz/en; run `node --test --test-concurrency=2 public/js/admin/__tests__/i18n*.test.mjs`.
- [ ] **Step 2:** Adversarial review by two independent reviewers (money/booking lens: can a vacation still be booked through any path — `calendar_book`, visit wizard, CRM booking, partner `/slots`, public API holds; permission lens: can a head edit another department, can a branch edit a synced person, can a registrar without the grant reach any write). Fix confirmed findings with tests.
- [ ] **Step 3:** Full suite, 4 workers: `node --experimental-vm-modules --test --test-concurrency=4` — 0 fail.
- [ ] **Step 4:** Deploy to easymed.local (:8000) with `scratchpad/inpt/deploy-8000.ps1 -SrcBranch feat/staff-hours` (DB backed up first), open «Рабочие часы» in a browser at 1366×768 and at phone width, try: night nurse, vacation, impact modal, head without Settings.
- [ ] **Step 5:** Report to the owner. Merge to main / tag only on the owner's word; release notes and `release-notes.test.mjs` are written in the release step, not here.

---

## Self-review

- Spec coverage: data §1 → Tasks 1, 3; engine §2 → 2, 4; server §3 → 5–9; permission §4 → 9; screen §5 → 11–13, 15; employee screens unified → 14; branches/wipe → 10; tests → every task; out of scope untouched.
- Names used across tasks: `normalizeDay`, `normalizeWeek`, `dayEntryProblem`, `weekProblem`, `exceptionProblem`, `dayLabel`, `weekMinutes`, `shiftSegments`, `dateWindow`, `staffHoursAccess`, `staffHoursList`, `staffHoursSave`, `staffHoursExceptionAdd`, `staffHoursExceptionCancel`, `staffHoursImpact`, `staffHoursLog`, RPC names `staff_hours_*`, permission `settings.staff_hours`, route `staff-hours` — consistent.
- Points to verify while executing (named in the steps, not guessed): exact argument/response names of `calendar_slots`/`calendar_book`/`calendar_windows`; `visits.duration_minutes`; catalogue `natural` columns rule; the modal/popover helper in `ui.js`; where `/me` is read in the browser.
