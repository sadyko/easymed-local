// STAFF_HOURS_V1 — календарь не предлагает и не записывает на отпуск; ночная смена — утро следующего дня.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startCrmApp, localDay, at } from '../../test-helpers/crm-unify-app.js';

const KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const D = localDay(3);
const PREV = localDay(2);
const weekdayKey = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return KEYS[new Date(y, m - 1, d).getDay()]; };
const allWeek = JSON.stringify(Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((k) => [k, { enabled: true, from: '09:00', to: '18:00' }])));
const ddmmyyyy = (ymd) => ymd.split('-').reverse().join('.');

test('отпуск: свободных окон нет, запись отказывает словами «в отпуске», календарь называет вид', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('x1', 10, 'vacation', ?, ?)").run(D, D);
  });
  try {
    const slots = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: D, service_id: 30 });
    assert.equal(slots.status, 200, slots.text);
    assert.equal(slots.json.data.slots.length, 0);
    assert.equal(slots.json.data.window, null, 'окна нет — как у выходного');
    assert.equal(slots.json.data.absence, 'vacation');
    const book = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: D + 'T10:00' });
    assert.equal(book.status, 409, book.text);
    assert.equal(book.json.error.code, 'doctor_absent');
    assert.match(book.json.error.message, /в отпуске/);
    assert.match(book.json.error.message, new RegExp(ddmmyyyy(D).replace(/\./g, '\\.')));
    assert.equal(book.json.error.template, 'Врач {doctor} в отпуске ({dates}) — выберите другой день или другого врача.');
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM visits').get().n, 0, 'запись не заведена');
    const win = await t.rpc('calendar_windows', 'reg', { doctor_ids: [10], date: D, days: 1 });
    assert.equal(win.status, 200, win.text);
    assert.deepEqual(win.json.data.windows['doctor:10'][D], { closed: true, absence: 'vacation', from: '00:00', to: '00:00', breaks: [] });
  } finally { t.close(); }
});

test('больничный и выходной по исключению — свои слова; отпуск на несколько дней называет отрезок', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('s1', 10, 'sick', ?, ?)").run(PREV, D);
  });
  try {
    const book = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: D + 'T10:00' });
    assert.equal(book.status, 409, book.text);
    assert.match(book.json.error.message, /на больничном/);
    assert.equal(book.json.error.params.dates, `${ddmmyyyy(PREV)}–${ddmmyyyy(D)}`);
    t.db.prepare("UPDATE staff_hours_exceptions SET kind = 'day_off' WHERE uid = 's1'").run();
    const off = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: D + 'T10:00' });
    assert.equal(off.status, 409, off.text);
    assert.match(off.json.error.message, /выходной/);
  } finally { t.close(); }
});

test('отменённый отпуск снова даёт окна и запись', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, cancelled_at) VALUES ('x2', 10, 'vacation', ?, ?, '2026-01-01T00:00:00Z')").run(D, D);
  });
  try {
    const slots = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: D, service_id: 30 });
    assert.ok(slots.json.data.slots.length > 0);
    assert.equal('absence' in slots.json.data, false, 'без отсутствия ответ прежний');
    const book = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: D + 'T10:00' });
    assert.equal(book.status, 200, book.text);
    const win = await t.rpc('calendar_windows', 'reg', { doctor_ids: [10], date: D, days: 1 });
    assert.deepEqual(win.json.data.windows['doctor:10'][D], { from: '09:00', to: '18:00', breaks: [] }, 'форма окна без исключений не меняется');
  } finally { t.close(); }
});

test('отпуск после записи: запись остаётся, отметка «пришёл» проходит, перенос на тот же день — отказ', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
  });
  try {
    const book = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: D + 'T10:00' });
    assert.equal(book.status, 200, book.text);
    const visitId = book.json.data.visit.id;
    t.db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('x3', 10, 'vacation', ?, ?)").run(D, D);
    // время то же — это не новая запись времени, а правка уже стоящей (решение владельца №3:
    // записи вне новых часов остаются регистратуре)
    const same = await t.rpc('calendar_book', 'reg', { visit_id: visitId, start: at(D, 10), status: 'confirmed' });
    assert.equal(same.status, 200, same.text);
    const moved = await t.rpc('calendar_book', 'reg', { visit_id: visitId, start: at(D, 11) });
    assert.equal(moved.status, 409, moved.text);
    assert.match(moved.json.error.message, /в отпуске/);
    // отмена — не спор за время
    const cancel = await t.rpc('calendar_book', 'reg', { visit_id: visitId, start: at(D, 10), status: 'cancelled' });
    assert.equal(cancel.status, 200, cancel.text);
  } finally { t.close(); }
});

test('ночная смена: вечер в свой день, утро — следующего; календарь видит оба', async () => {
  const night = JSON.stringify({ [weekdayKey(PREV)]: { enabled: true, from: '20:00', to: '08:00', overnight: true } });
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(night);
  });
  try {
    const morning = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: D, service_id: 30 });
    assert.equal(morning.status, 200, morning.text);
    const starts = morning.json.data.slots.map((s) => s.start);
    assert.equal(starts[0], '00:00');
    assert.equal(starts[starts.length - 1], '07:30');
    assert.deepEqual(morning.json.data.window, { from: '00:00', to: '08:00', breaks: [] });
    const evening = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: PREV, service_id: 30 });
    assert.deepEqual(evening.json.data.window, { from: '20:00', to: '24:00', breaks: [] }, 'конец дня — 24:00, а не 00:00');
    assert.equal(evening.json.data.slots.at(-1).start, '23:30');
    const win = await t.rpc('calendar_windows', 'reg', { doctor_ids: [10], date: PREV, days: 2 });
    assert.deepEqual(win.json.data.windows['doctor:10'][PREV], { from: '20:00', to: '24:00', breaks: [] });
    assert.deepEqual(win.json.data.windows['doctor:10'][D], { from: '00:00', to: '08:00', breaks: [] });
    const book = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: D + 'T06:00' });
    assert.equal(book.status, 200, book.text);
  } finally { t.close(); }
});

test('отпуск со дня после ночной смены: утро ещё рабочее, остальное — отказ', async () => {
  const night = JSON.stringify({ [weekdayKey(PREV)]: { enabled: true, from: '20:00', to: '08:00', overnight: true },
    [weekdayKey(D)]: { enabled: true, from: '14:00', to: '18:00' } });
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(night);
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('x4', 10, 'vacation', ?, ?)").run(D, D);
    db.prepare("INSERT INTO patients (id, full_name, phone) VALUES (78, 'Пациент Второй', '+998 90 000 00 01')").run();
  });
  try {
    const slots = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: D, service_id: 30 });
    assert.deepEqual(slots.json.data.window, { from: '00:00', to: '08:00', breaks: [], absence: 'vacation' });
    assert.equal(slots.json.data.slots.at(-1).start, '07:30');
    const win = await t.rpc('calendar_windows', 'reg', { doctor_ids: [10], date: D, days: 1 });
    assert.deepEqual(win.json.data.windows['doctor:10'][D], { from: '00:00', to: '08:00', breaks: [], absence: 'vacation' });
    const early = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: D + 'T07:00' });
    assert.equal(early.status, 200, early.text);
    const late = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 78, service_id: 30, start: D + 'T15:00' });
    assert.equal(late.status, 409, late.text);
    assert.match(late.json.error.message, /в отпуске/);
    // запись, задевающая конец утра, тоже не помещается
    const across = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 78, service_id: 30, start: D + 'T07:45' });
    assert.equal(across.status, 409, across.text);
  } finally { t.close(); }
});

test('«Другие часы» на дату заменяют график в слотах', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, hours) VALUES ('h1', 10, 'hours', ?, ?, ?)")
      .run(D, D, JSON.stringify({ enabled: true, from: '12:00', to: '13:00' }));
  });
  try {
    const slots = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: D, service_id: 30 });
    assert.deepEqual(slots.json.data.slots.map((s) => s.start), ['12:00', '12:30']);
  } finally { t.close(); }
});
