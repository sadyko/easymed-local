// STAFF_HOURS_V1 — «какие записи окажутся вне новых часов»: тот же движок, что календарь.
// Спецификация: docs/specs/2026-11-30-staff-hours-design.md §3 (staff_hours_impact), решение владельца №3.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { staffHoursImpact, personDayWindow } from './staff-hours.js';
import { calendarWindows } from './calendar.js';
import { formatHhmm } from './slot-engine.js';
import { RPC } from './index.js';
import { isReadOnlyRpc } from '../control/gate.js';

const pad = (n) => String(n).padStart(2, '0');
/** Местный день со сдвигом от сегодня: 'YYYY-MM-DD'. */
function localDay(offset) {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** Местное время дня → ISO (UTC), как пишет запись. */
function at(dayIso, hh, mm = 0) {
  const [y, m, d] = dayIso.split('-').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).toISOString();
}
const KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const weekdayOf = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return KEYS[new Date(y, m - 1, d).getDay()]; };
const allWeek = JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, { enabled: true, from: '09:00', to: '18:00' }])));

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const D = localDay(3);

function clinic() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO departments (id, name, kind) VALUES (11, 'Терапия', 'clinical'), (12, 'Анализы', 'laboratory')").run();
  const u = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, department_id, working_hours) VALUES (?,?,?,?,?,?,?,?)');
  u.run(1, 'adm', 'x', 'Админ Тестов', 'admin', 0, null, '');
  u.run(10, 'doc', 'x', 'Врач Тестов', 'doctor', 1, 11, allWeek);
  u.run(11, 'doc2', 'x', 'Врач Без Графика', 'doctor', 1, 11, '');
  u.run(12, 'head', 'x', 'Заведующий Анализами', 'lab', 0, 12, '');
  u.run(13, 'inv', 'x', 'Кладовщик Тестов', 'inventory', 0, null, '');
  u.run(14, 'reg', 'x', 'Регистратор Тестов', 'registrar', 0, null, '');
  db.prepare('UPDATE departments SET head_user_id = 12 WHERE id = 12').run();
  db.prepare("INSERT INTO services (id, name, price, type, requires_doctor, duration_minutes) VALUES (30, 'Консультация терапевта', 100000, 'consultation', 1, 30)").run();
  db.prepare("INSERT INTO patients (id, full_name, phone) VALUES (77, 'Пациент Тестов', '+998 90 000 00 77')").run();
  const v = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status, service_id, duration_minutes) VALUES (77, ?, ?, ?, 30, 30)");
  v.run(10, at(D, 16), 'scheduled');
  v.run(10, at(D, 10), 'confirmed');
  v.run(10, at(D, 17), 'cancelled');                 // отменённая время не держит
  v.run(10, at(localDay(-1), 16), 'scheduled');     // прошедшая — не в списке
  v.run(11, at(D, 10), 'scheduled');
  return db;
}
function setGrants(db, role, grants) {
  const row = db.prepare('SELECT permissions FROM role_permissions WHERE role = ?').get(role);
  const perms = row && row.permissions ? JSON.parse(row.permissions) : { sections: [], levels: {} };
  perms.grants = { ...(perms.grants || {}), ...grants };
  if (row) db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run(JSON.stringify(perms), role);
  else db.prepare('INSERT INTO role_permissions (role, permissions) VALUES (?, ?)').run(role, JSON.stringify(perms));
}

test('impact: запись в 16:00, новые часы до 14:00 — одна запись в списке; отпуск на её день — обе', () => {
  const db = clinic();
  const wd = weekdayOf(D);
  const r = staffHoursImpact(db, { user_ids: [10], days: { [wd]: { enabled: true, from: '09:00', to: '14:00' } } }, ADMIN);
  assert.equal(r.count, 1);
  assert.deepEqual(r.items[0], { visit_id: 1, user_id: 10, person: 'Врач Тестов', date: D, time: '16:00', service: 'Консультация терапевта', patient: 'Пациент Тестов' });
  const v = staffHoursImpact(db, { user_ids: [10], exception: { kind: 'vacation', date_from: D, date_to: D } }, ADMIN);
  assert.equal(v.count, 2);
  assert.deepEqual(v.items.map((i) => i.time), ['10:00', '16:00'], 'по времени');
  // Без правки — всё в часах.
  assert.equal(staffHoursImpact(db, { user_ids: [10] }, ADMIN).count, 0);
  // «Другие часы» на день записи: 09:00–12:00 — 16:00 вне.
  assert.deepEqual(staffHoursImpact(db, { user_ids: [10], exception: { kind: 'hours', date_from: D, date_to: D, hours: { from: '09:00', to: '12:00' } } }, ADMIN)
    .items.map((i) => i.time), ['16:00']);
  // Обед 15:30–16:30 задевает запись 16:00–16:30.
  assert.equal(staffHoursImpact(db, { user_ids: [10], days: { [wd]: { enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '15:30', lunchTo: '16:30' } } }, ADMIN).count, 1);
  // Ничего не записано.
  assert.equal(db.prepare('SELECT working_hours FROM users WHERE id = 10').get().working_hours, allWeek);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_hours_exceptions').get().n, 0);
});

test('impact: ночная смена накануне — утро дня записи рабочее (хвост смены)', () => {
  const db = clinic();
  db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status, service_id, duration_minutes) VALUES (77, 10, ?, 'scheduled', 30, 30)").run(at(D, 7));
  const prev = weekdayOf(localDay(2));
  const r = staffHoursImpact(db, { user_ids: [10], days: {
    [prev]: { enabled: true, from: '20:00', to: '08:00', overnight: true },
    [weekdayOf(D)]: { enabled: false },
  } }, ADMIN);
  assert.deepEqual(r.items.map((i) => i.time), ['10:00', '16:00'], '07:00 — внутри утра ночной смены');
});

test('impact: не заданный график — остальные дни остаются 09:00–18:00', () => {
  const db = clinic();
  const other = KEYS.find((k) => k !== weekdayOf(D));
  assert.equal(staffHoursImpact(db, { user_ids: [11], days: { [other]: { enabled: false } } }, ADMIN).count, 0,
    'закрыли другой день — запись дня D в силе');
  assert.equal(staffHoursImpact(db, { user_ids: [11], days: { [weekdayOf(D)]: { enabled: false } } }, ADMIN).count, 1);
});

test('impact: пациент — только тем, кому открыты данные пациентов', () => {
  const db = clinic();
  setGrants(db, 'inventory', { 'settings.staff_hours': 'edit' });
  const inv = { id: 13, role: 'inventory', extra_roles: [] };
  const r = staffHoursImpact(db, { user_ids: [10], exception: { kind: 'sick', date_from: D, date_to: D } }, inv);
  assert.equal(r.count, 2);
  assert.ok(r.items.every((i) => !('patient' in i)), 'складу пациентов не видно');
  assert.ok(r.items.every((i) => i.service && i.time), 'остальное — видно');
});

test('impact: права — как у правки: чужой отдел, просмотр и регистратура без права — 403', () => {
  const db = clinic();
  const ex = { user_ids: [10], exception: { kind: 'sick', date_from: D, date_to: D } };
  assert.throws(() => staffHoursImpact(db, ex, { id: 12, role: 'lab', extra_roles: [] }), (e) => e.status === 403, 'заведующий чужого отдела');
  assert.throws(() => staffHoursImpact(db, ex, { id: 14, role: 'registrar', extra_roles: [] }), (e) => e.status === 403);
  setGrants(db, 'registrar', { 'settings.staff_hours': 'view' });
  assert.throws(() => staffHoursImpact(db, ex, { id: 14, role: 'registrar', extra_roles: [] }), (e) => e.status === 403, 'просмотр');
});

test('impact: неверные дни и исключение — 400', () => {
  const db = clinic();
  assert.throws(() => staffHoursImpact(db, { user_ids: [10], days: { fri: { enabled: true, from: '18:00', to: '09:00' } } }, ADMIN), (e) => e.status === 400);
  assert.throws(() => staffHoursImpact(db, { user_ids: [10], exception: { kind: 'vacation', date_from: '2026-02-30', date_to: '2026-03-01' } }, ADMIN), (e) => e.status === 400);
  assert.throws(() => staffHoursImpact(db, { user_ids: [] }, ADMIN), (e) => e.status === 400);
});

// Окно, по которому impact решает «в часах ли запись», — ровно окно календаря.
const view = ({ win, absence }) => {
  const end = (m) => (m >= 24 * 60 ? '24:00' : formatHhmm(m));
  if (!win) return absence ? { closed: true, absence, from: '00:00', to: '00:00', breaks: [] } : null;
  const out = { from: formatHhmm(win.from), to: end(win.to), breaks: (win.breaks || []).map((b) => ({ from: formatHhmm(b.from), to: end(b.to) })) };
  if (absence) out.absence = absence;
  return out;
};

test('impact и календарь не расходятся: окно на каждый день — как у calendar_windows', () => {
  const db = clinic();
  const week = {
    mon: { enabled: true, from: '08:00', to: '17:00', lunchEnabled: true, lunchFrom: '12:00', lunchTo: '13:00' },
    tue: { enabled: true, from: '20:00', to: '08:00', overnight: true },
    wed: { enabled: false },
    thu: { enabled: true, from: '07:00', to: '21:00' },
    fri: { enabled: true, from: '09:00', to: '09:00', overnight: true },
    sat: { on: true, from: '10:00', to: '14:00' },
  };
  db.prepare("INSERT INTO branches (id, name, working_hours) VALUES (5, 'Юнусабад', ?)").run(JSON.stringify(Object.fromEntries(
    KEYS.map((k) => [k, k === 'sun' ? { enabled: false } : { enabled: true, from: '07:30', to: '20:00' }]))));
  db.prepare('UPDATE users SET working_hours = ?, branch_id = 5 WHERE id = 10').run(JSON.stringify(week));
  const first = '2026-12-07';   // понедельник
  const ins = db.prepare('INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, hours) VALUES (?, 10, ?, ?, ?, ?)');
  ins.run('a', 'vacation', '2026-12-09', '2026-12-09', null);
  ins.run('b', 'hours', '2026-12-12', '2026-12-12', JSON.stringify({ enabled: true, from: '11:00', to: '13:00' }));
  ins.run('c', 'sick', '2026-12-15', '2026-12-16', null);
  const cal = calendarWindows(db, { doctor_ids: [10], date: first, days: 14 }, ADMIN).windows['doctor:10'];
  const row = db.prepare('SELECT working_hours, branch_id FROM users WHERE id = 10').get();
  const exceptions = db.prepare('SELECT * FROM staff_hours_exceptions WHERE user_id = 10').all();
  assert.equal(Object.keys(cal).length, 14);
  for (const [dayIso, expected] of Object.entries(cal)) {
    assert.deepEqual(view(personDayWindow(db, { branchId: row.branch_id, hours: row.working_hours, exceptions, dayIso })), expected, dayIso);
  }
});

test('ревью шагов 1–10: окно impact — сам calendar.js resourceDay (подставленные неделя и исключения), своей копии нет', async () => {
  const cal = await import('./calendar.js');
  assert.equal(typeof cal.resourceDay, 'function', 'resourceDay экспортирован');
  assert.equal(typeof cal.localMidnight, 'function', 'местная полночь — одна на сервер');
  assert.equal(typeof cal.localDayIso, 'function', 'местный день — один на сервер');
  const db = clinic();
  db.prepare("INSERT INTO branches (id, name, working_hours) VALUES (5, 'Юнусабад', ?)").run(JSON.stringify(Object.fromEntries(
    KEYS.map((k) => [k, { enabled: true, from: '10:00', to: '17:00' }]))));
  db.prepare('UPDATE users SET branch_id = 5 WHERE id = 10').run();
  // хранимое у врача — отпуск на D; подставленные неделя и исключения его заменяют
  db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('st', 10, 'vacation', ?, ?)").run(D, D);
  const hours = JSON.stringify({ [weekdayOf(D)]: { enabled: true, from: '08:00', to: '20:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' } });
  const doctor = { id: 10, working_hours: allWeek, branch_id: 5 };
  const viaCal = cal.resourceDay(db, { doctor, room: null, dayIso: D, hours, exceptions: [] });
  assert.deepEqual(viaCal, { win: { from: 600, to: 1020, breaks: [{ from: 780, to: 840 }] }, absence: null }, 'подстановка сильнее хранимого, часы здания сужают');
  assert.deepEqual(personDayWindow(db, { branchId: 5, hours, exceptions: [], dayIso: D }), viaCal);
  assert.equal(cal.resourceDay(db, { doctor, room: null, dayIso: D }).absence, 'vacation', 'без подстановки — хранимые исключения');
  assert.equal(cal.localDayIso(cal.localMidnight(D).getTime()), D);
});

test('RPC: staff_hours_impact зарегистрирован и только читает', () => {
  assert.equal(typeof RPC.staff_hours_impact, 'function');
  assert.equal(isReadOnlyRpc('staff_hours_impact'), true);
});
