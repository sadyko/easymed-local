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

// ─── ревью шагов 1–10: запись к отсутствующему врачу в обход calendar_book ─────────
const vacation = (db, uid, user, from, to = from) =>
  db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES (?, ?, 'vacation', ?, ?)").run(uid, user, from, to);
const ABSENT_TEMPLATE = 'Врач {doctor} в отпуске ({dates}) — выберите другой день или другого врача.';

test('ensure_visit с book (CRM «Сохранить и записать», мастер визита): отпуск — тот же отказ doctor_absent, визита не остаётся', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    vacation(db, 'v1', 10, D);
  });
  try {
    // CRM: date = начало записи, doctor_id = врач записи, 30 минут — как у визита по умолчанию
    const crm = await t.rpc('ensure_visit', 'cc', { patient_id: 77, date: at(D, 10), doctor_id: 10,
      book: { doctor_id: 10, service_id: 30, start: at(D, 10), duration_minutes: 30 } });
    assert.equal(crm.status, 409, crm.text);
    assert.equal(crm.json.error.code, 'doctor_absent');
    assert.equal(crm.json.error.template, ABSENT_TEMPLATE);
    // мастер визита: без duration_minutes (услуга 30 минут)
    const wiz = await t.rpc('ensure_visit', 'reg', { patient_id: 77, date: at(D, 10), doctor_id: 10,
      book: { doctor_id: 10, service_id: 30, start: at(D, 10) } });
    assert.equal(wiz.status, 409, wiz.text);
    assert.equal(wiz.json.error.code, 'doctor_absent');
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM visits').get().n, 0, 'свежий визит откатан');
  } finally { t.close(); }
});

test('ensure_visit без book: врач и время (живая очередь, стойка) — отказ; «на дату» и визит дня с врачом — как раньше', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    vacation(db, 'v1', 10, D);
    db.prepare("INSERT INTO patients (id, full_name, phone) VALUES (78, 'Пациент Второй', '+998 90 000 00 01')").run();
  });
  try {
    const timed = await t.rpc('ensure_visit', 'reg', { patient_id: 77, date: at(D, 10), doctor_id: 10 });
    assert.equal(timed.status, 409, timed.text);
    assert.equal(timed.json.error.code, 'doctor_absent');
    assert.equal(timed.json.error.template, ABSENT_TEMPLATE);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM visits').get().n, 0, 'визит не заведён');
    // «на дату» (местная полночь) — времени врача не держит
    const dated = await t.rpc('ensure_visit', 'reg', { patient_id: 78, date: at(D, 0), doctor_id: 10 });
    assert.equal(dated.status, 200, dated.text);
  } finally { t.close(); }
});

test('ensure_visit: врач на визит дня без врача (первый назначенный) — отпуск отказывает, визит остаётся без врача', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
  });
  try {
    const bare = await t.rpc('ensure_visit', 'reg', { patient_id: 77, date: at(D, 10) });
    assert.equal(bare.status, 200, bare.text);
    const visitId = bare.json.data.visit.id;
    vacation(t.db, 'v1', 10, D);
    const fill = await t.rpc('ensure_visit', 'reg', { patient_id: 77, date: at(D, 10), doctor_id: 10 });
    assert.equal(fill.status, 409, fill.text);
    assert.equal(fill.json.error.code, 'doctor_absent');
    assert.equal(t.db.prepare('SELECT doctor_id FROM visits WHERE id = ?').get(visitId).doctor_id, null);
  } finally { t.close(); }
});

test('отпуск после записи: визит дня с этим врачом ensure_visit отдаёт как есть (решение владельца №3)', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
  });
  try {
    const book = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: at(D, 10) });
    assert.equal(book.status, 200, book.text);
    vacation(t.db, 'v1', 10, D);
    const again = await t.rpc('ensure_visit', 'reg', { patient_id: 77, date: at(D, 10), doctor_id: 10 });
    assert.equal(again.status, 200, again.text);
    assert.equal(again.json.data.created, false);
    assert.equal(again.json.data.visit.id, book.json.data.visit.id);
  } finally { t.close(); }
});

test('booking_lines_add со временем к врачу в отпуске — тот же отказ doctor_absent, строки нет', async () => {
  const t = await startCrmApp((db) => {
    db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(allWeek);
    db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, working_hours) VALUES (11, 'doc2', 'x', 'Петров', 'doctor', 1, ?)").run(allWeek);
    db.prepare("INSERT INTO services (id, name, price, type, requires_doctor, duration_minutes) VALUES (31,'УЗИ',100000,'consultation',1,30)").run();
    vacation(db, 'v2', 11, D);
  });
  try {
    const b = await t.rpc('calendar_book', 'reg', { doctor_id: 10, patient_id: 77, service_id: 30, start: at(D, 10) });
    assert.equal(b.status, 200, b.text);
    const r = await t.rpc('booking_lines_add', 'reg', { visit_id: b.json.data.visit.id, lines: [{ service_id: 31, doctor_id: 11, scheduled_at: at(D, 11) }] });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'doctor_absent');
    assert.equal(r.json.error.template, ABSENT_TEMPLATE);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM visit_services WHERE doctor_id = 11').get().n, 0);
    // строка «на дату» времени врача не держит — проходит
    const dated = await t.rpc('booking_lines_add', 'reg', { visit_id: b.json.data.visit.id, lines: [{ service_id: 31, doctor_id: 11, scheduled_at: at(D, 0) }] });
    assert.equal(dated.status, 200, dated.text);
  } finally { t.close(); }
});

test('ночная смена: конец дня — «24:00» и в окнах партнёров (doctorDayWindows), и у последнего слота; обед ночи — в breaks', async () => {
  const { doctorDayWindows } = await import('./calendar.js');
  const night = JSON.stringify({ [weekdayKey(PREV)]: { enabled: true, from: '20:00', to: '08:00', overnight: true },
    [weekdayKey(D)]: { enabled: true, from: '20:00', to: '08:00', overnight: true } });
  const t = await startCrmApp((db) => { db.prepare('UPDATE users SET working_hours = ? WHERE id = 10').run(night); });
  try {
    assert.deepEqual(doctorDayWindows(t.db, { doctorId: 10, dayIso: PREV }).window, { from: '20:00', to: '24:00', breaks: [] });
    assert.deepEqual(doctorDayWindows(t.db, { doctorId: 10, dayIso: D }).window,
      { from: '00:00', to: '24:00', breaks: [{ from: '08:00', to: '20:00' }] }, 'утро вчерашней смены и вечер своей — с промежутком');
    const s = await t.rpc('calendar_slots', 'reg', { doctor_id: 10, date: PREV, service_id: 30 });
    assert.equal(s.status, 200, s.text);
    assert.deepEqual(s.json.data.slots.at(-1), { start: '23:30', end: '24:00', start_iso: new Date(at(PREV, 23, 30)).toISOString() });
  } finally { t.close(); }
});
