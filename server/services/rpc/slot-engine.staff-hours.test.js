// STAFF_HOURS_V1 — окно дня по ДАТЕ: ночные смены переходят на следующий день, исключения бьют график.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shiftSegments, dateWindow, dayWindow, windowSegments, clampWindow, WEEKDAY_KEYS } from './slot-engine.js';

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
  // обед ночью — в утренней части
  assert.deepEqual(shiftSegments(day('20:00', '08:00', { overnight: true, lunchEnabled: true, lunchFrom: '02:00', lunchTo: '02:30' })),
    { own: [[H(20), 1440]], carry: [[0, H(2)], [H(2, 30), H(8)]] });
  // «18:00–09:00» без отметки ночи — опечатка, как у dayWindow
  assert.deepEqual(shiftSegments(day('18:00', '09:00')), { own: [], carry: [] });
  // отметка ночи у дневных часов (длиннее суток — проверка такое не пропустит) — обычный день, без утра
  assert.deepEqual(shiftSegments(day('09:00', '18:00', { overnight: true })), { own: [[H(9), H(18)]], carry: [] });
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

// Главное обещание шага: у сотрудника без исключений и без ночных смен окно ровно то же,
// что давал dayWindow, — та же форма {from,to,breaks}, те же обеды (плюс absence: null).
test('dateWindow без исключений и ночных смен = dayWindow, день в день', () => {
  const templates = [
    null, '', '{}', 'мусор', '[]',
    week({ mon: day('09:00', '18:00') }),
    week({ mon: { on: true, from: '10:00', to: '12:00' }, tue: { on: false, from: '09:00', to: '18:00' } }),
    week({ wed: day('09:00', '18:00', { lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' }) }),
    week({ thu: day('09:00', '18:00', { lunchEnabled: true, lunchFrom: '19:00', lunchTo: '20:00' }) }),   // обед вне смены
    week({ fri: day('09:00', '18:00', { lunchEnabled: true, lunchFrom: '08:00', lunchTo: '10:00' }) }),   // обед задевает начало
    week({ sat: {} }),                                   // день без флага и часов — dayWindow считает рабочим
    week({ sun: { from: 'abc', to: '17:00' } }),         // мусор во времени — умолчание
    week({ mon: day('18:00', '09:00') }),                // опечатка — выходной
    { mon: day('08:00', '20:00'), tue: day('07:30', '15:45') },   // объект, а не строка
  ];
  // 2026-12-06 (вс) … 2026-12-12 (сб) — все дни недели
  const dates = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
  for (const hours of templates) {
    for (const [wd, dayIso] of dates.entries()) {
      const old = dayWindow(hours, wd);
      const now = dateWindow({ hours, exceptions: [], dayIso });
      const label = `${JSON.stringify(hours)} ${WEEKDAY_KEYS[wd]}`;
      if (old == null) assert.equal(now, null, label);
      else assert.deepEqual(now, { ...old, absence: null }, label);
    }
  }
});

test('dateWindow: ночная смена — вечер в свой день, утро на следующий', () => {
  const hours = week({ mon: day('20:00', '08:00', { overnight: true }) });
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [], dayIso: MON })), [[H(20), 1440]]);
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [], dayIso: TUE })), [[0, H(8)]]);
  // утро ночной смены + дневная смена во вторник
  const both = week({ mon: day('20:00', '08:00', { overnight: true }), tue: day('14:00', '18:00') });
  assert.deepEqual(seg(dateWindow({ hours: both, exceptions: [], dayIso: TUE })), [[0, H(8)], [H(14), H(18)]]);
  assert.deepEqual(dateWindow({ hours: both, exceptions: [], dayIso: TUE }),
    { from: 0, to: H(18), breaks: [{ from: H(8), to: H(14) }], absence: null });
});

test('dateWindow: «Сутки» — с начала смены до конца дня и утро следующего до того же часа', () => {
  const hours = week({ mon: day('08:00', '08:00', { overnight: true }), tue: day('08:00', '08:00', { overnight: true }) });
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [], dayIso: MON })), [[H(8), 1440]]);
  // вторник: утро понедельничных суток + свои сутки — весь день без разрыва
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [], dayIso: TUE })), [[0, 1440]]);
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
  // и в выходной по графику (вторник)
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [{ kind: 'hours', date_from: TUE, date_to: TUE, hours: day('11:00', '13:00') }], dayIso: TUE })), [[H(11), H(13)]]);
  // ночные «Другие часы» в понедельник дают утро вторника
  const night = [{ kind: 'hours', date_from: MON, date_to: MON, hours: day('22:00', '06:00', { overnight: true }) }];
  assert.deepEqual(seg(dateWindow({ hours, exceptions: night, dayIso: MON })), [[H(22), 1440]]);
  assert.deepEqual(seg(dateWindow({ hours, exceptions: night, dayIso: TUE })), [[0, H(6)]]);
});

test('dateWindow: отменённое исключение не действует', () => {
  const hours = week({ mon: day('09:00', '18:00') });
  assert.deepEqual(seg(dateWindow({ hours, exceptions: [{ kind: 'vacation', date_from: MON, date_to: MON, cancelled_at: '2026-12-01T00:00:00Z' }], dayIso: MON })), [[H(9), H(18)]]);
});

test('dateWindow: исключение вне даты не действует', () => {
  const hours = week({ mon: day('09:00', '18:00') });
  assert.deepEqual(dateWindow({ hours, exceptions: [{ kind: 'vacation', date_from: TUE, date_to: '2026-12-20' }], dayIso: MON }),
    { from: H(9), to: H(18), breaks: [], absence: null });
});

test('dateWindow → clampWindow часами здания работает как прежде', () => {
  const w = dateWindow({ hours: week({ mon: day('08:00', '20:00') }), exceptions: [], dayIso: MON });
  assert.deepEqual(seg(clampWindow(w, { from: H(9), to: H(18) })), [[H(9), H(18)]]);
});
