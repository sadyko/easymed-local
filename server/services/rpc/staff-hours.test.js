// STAFF_HOURS_V1 — «Рабочие часы»: кто видит и кто меняет рабочие часы, список по отделам.
// Спецификация: docs/specs/2026-11-30-staff-hours-design.md §3.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { becomeSecondary } from '../branch-sync/identity.js';
import { staffHoursAccess, staffHoursList, engineWeek, staffHoursSave, staffHoursExceptionAdd, staffHoursExceptionCancel, staffHoursLog, staffHoursImpact } from './staff-hours.js';
import { catalogByKey } from '../../../public/js/shared/permission-catalog.js';
import { dateWindow } from './slot-engine.js';
import { RPC } from './index.js';
import { isReadOnlyRpc } from '../control/gate.js';

function clinic() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO departments (id, name, kind) VALUES (11, 'Терапия', 'clinical'), (12, 'Анализы', 'laboratory')").run();
  const u = db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, is_doctor, department_id, working_hours, is_active)
                        VALUES (?,?,?,?,?,?,?,?,1)`);
  u.run(1, 'adm', 'x', 'admin', 'Админ Тестов', 0, null, '');
  u.run(2, 'doc', 'x', 'doctor', 'Врач Первый', 1, 11, '{"mon":{"on":true,"from":"09:00","to":"18:00"}}');
  u.run(3, 'nurse', 'x', 'nurse', 'Медсестра Вторая', 0, 11, '');
  u.run(4, 'lab', 'x', 'lab', 'Лаборант Третий', 0, 12, '');
  u.run(5, 'reg', 'x', 'registrar', 'Регистратор Четвёртый', 0, null, '');
  db.prepare('UPDATE departments SET head_user_id = 2 WHERE id = 11').run();
  return db;
}
const as = (id, role, extra = {}) => ({ id, role, extra_roles: [], ...extra });
// Роль уже может иметь строку прав (миграции сеют встроенные роли) — дописываем grants в неё.
function setGrants(db, role, grants) {
  const row = db.prepare('SELECT permissions FROM role_permissions WHERE role = ?').get(role);
  const perms = row && row.permissions ? JSON.parse(row.permissions) : { sections: [], levels: {} };
  perms.grants = { ...(perms.grants || {}), ...grants };
  if (row) db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run(JSON.stringify(perms), role);
  else db.prepare('INSERT INTO role_permissions (role, permissions) VALUES (?, ?)').run(role, JSON.stringify(perms));
}

test('access: админ меняет всех; заведующий — свой отдел; остальные — ничего', () => {
  const db = clinic();
  const adm = staffHoursAccess(db, as(1, 'admin'));
  assert.equal(adm.editAll, true);
  assert.equal(adm.viewAll, true);
  const head = staffHoursAccess(db, as(2, 'doctor'));
  assert.equal(head.editAll, false);
  assert.equal(head.viewAll, false);
  assert.deepEqual([...head.headOf], [11]);
  assert.equal(head.view, true);
  const reg = staffHoursAccess(db, as(5, 'registrar'));
  assert.equal(reg.view, false);
  assert.equal(staffHoursAccess(db, null).view, false, 'без сессии — ничего');
});

test('access: заведующий отключённого отдела — не заведующий', () => {
  const db = clinic();
  db.prepare('UPDATE departments SET active = 0 WHERE id = 11').run();
  assert.equal(staffHoursAccess(db, as(2, 'doctor')).view, false);
});

test('list: заведующий видит только свой отдел, editable по правилу; неактивные не видны', () => {
  const db = clinic();
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name, department_id, is_active) VALUES (6, 'old', 'x', 'nurse', 'Уволенная Пятая', 11, 0)").run();
  const out = staffHoursList(db, {}, as(2, 'doctor'));
  assert.deepEqual(out.people.map((p) => p.id).sort(), [2, 3]);
  assert.ok(out.people.every((p) => p.editable));
  const doc = out.people.find((p) => p.id === 2);
  assert.equal(doc.week.mon.enabled, true, 'старая форма {on} прочитана');
  assert.equal(doc.week.mon.overnight, false, 'неделя — в одной форме');
  assert.equal(doc.week.tue.enabled, false, 'в заполненном графике дня нет — выходной');
  assert.equal(doc.hours_set, true);
  const nurse = out.people.find((p) => p.id === 3);
  assert.equal(nurse.hours_set, false, 'график не задан');
  assert.ok(Object.values(nurse.week).every((d) => d.enabled && d.from === '09:00' && d.to === '18:00'),
    'не заданный график — 09:00–18:00 каждый день, как у движка, а не «все выходные»');
  assert.equal(doc.is_head, true);
  assert.equal(doc.kind, 'doctor');
  assert.equal(doc.bookable, true);
  assert.equal(out.people.find((p) => p.id === 3).kind, 'nurse');
  assert.deepEqual(out.departments.map((d) => d.id), [11], 'отделы — только свои');
  assert.deepEqual(out.access, { editAll: false, viewAll: false, headOf: [11] });
  const all = staffHoursList(db, {}, as(1, 'admin'));
  assert.deepEqual(all.people.map((p) => p.id).sort(), [1, 2, 3, 4, 5]);
  assert.ok(all.people.every((p) => p.editable && p.locked_reason === null));
  assert.ok([11, 12].every((id) => all.departments.some((d) => d.id === id)), 'админ видит все отделы');
});

test('list: заведующий первым в своём отделе', () => {
  const db = clinic();
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name, department_id) VALUES (7, 'a', 'x', 'nurse', 'Аа Медсестра', 11)").run();
  const ids = staffHoursList(db, { department_id: 11 }, as(1, 'admin')).people.map((p) => p.id);
  assert.equal(ids[0], 2);
});

test('list: фильтры отдела, должности и поиска', () => {
  const db = clinic();
  assert.deepEqual(staffHoursList(db, { department_id: 12 }, as(1, 'admin')).people.map((p) => p.id), [4]);
  assert.deepEqual(staffHoursList(db, { kind: 'nurse' }, as(1, 'admin')).people.map((p) => p.id), [3]);
  assert.deepEqual(staffHoursList(db, { q: 'лаборант' }, as(1, 'admin')).people.map((p) => p.id), [4]);
});

test('list: без права — 403', () => {
  const db = clinic();
  assert.throws(() => staffHoursList(db, {}, as(5, 'registrar')), (e) => e.status === 403);
  assert.throws(() => staffHoursList(db, {}, as(3, 'nurse')), (e) => e.status === 403, 'медсестра отдела — не заведующая');
});

test('list: исключения в периоде приходят, отменённые — нет', () => {
  const db = clinic();
  db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('a', 3, 'sick', '2026-12-02', '2026-12-04')").run();
  db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, cancelled_at) VALUES ('b', 3, 'vacation', '2026-12-05', '2026-12-06', '2026-11-30T00:00:00Z')").run();
  db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, hours) VALUES ('c', 4, 'hours', '2026-12-01', '2026-12-01', '{\"from\":\"10:00\",\"to\":\"14:00\",\"enabled\":true}')").run();
  db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('d', 3, 'day_off', '2026-12-20', '2026-12-20')").run();
  const out = staffHoursList(db, { from: '2026-11-30', to: '2026-12-06' }, as(1, 'admin'));
  assert.deepEqual(out.exceptions.map((x) => x.kind), ['hours', 'sick']);
  assert.equal(out.exceptions[0].hours.from, '10:00');
  assert.equal(out.exceptions[0].hours.overnight, false, '«Другие часы» — в одной форме');
  // Заведующий терапии не видит исключений лаборатории.
  assert.deepEqual(staffHoursList(db, { from: '2026-11-30', to: '2026-12-06' }, as(2, 'doctor')).exceptions.map((x) => x.user_id), [3]);
  assert.throws(() => staffHoursList(db, { from: '2026-12-06', to: '2026-11-30' }, as(1, 'admin')), (e) => e.status === 400);
  assert.throws(() => staffHoursList(db, { from: 'вчера', to: '2026-11-30' }, as(1, 'admin')), (e) => e.status === 400);
});

test('право «Рабочие часы: Просмотр» — видит всех, ничего не меняет; «Изменение» — меняет всех', () => {
  const db = clinic();
  setGrants(db, 'registrar', { 'settings.staff_hours': 'view' });
  const v = staffHoursAccess(db, as(5, 'registrar'));
  assert.deepEqual([v.view, v.viewAll, v.editAll], [true, true, false]);
  const out = staffHoursList(db, {}, as(5, 'registrar'));
  assert.deepEqual(out.people.map((p) => p.id).sort(), [1, 2, 3, 4, 5]);
  assert.ok(out.people.every((p) => !p.editable && p.locked_reason), 'просмотр — ни одной правки');
  setGrants(db, 'registrar', { 'settings.staff_hours': 'edit' });
  const e = staffHoursAccess(db, as(5, 'registrar'));
  assert.deepEqual([e.view, e.viewAll, e.editAll], [true, true, true]);
  assert.ok(staffHoursList(db, {}, as(5, 'registrar')).people.every((p) => p.editable));
});

test('своя роль клиники на основе администратора с «Рабочие часы: Нет» — не видит', () => {
  const db = clinic();
  db.prepare("INSERT INTO custom_roles (code, name, base_role) VALUES ('deputy', 'Заместитель', 'admin')").run();
  setGrants(db, 'deputy', { 'settings.staff_hours': 'none' });
  assert.equal(staffHoursAccess(db, as(1, 'admin', { custom_role_code: 'deputy' })).view, false);
});

test('филиал: сотрудник из главной клиники (is_local = 0) — только чтение', () => {
  const db = clinic();
  becomeSecondary(db, { letter: 'C', name: 'Чиланзар' });
  db.prepare('UPDATE users SET is_local = 0 WHERE id IN (2, 3)').run();
  const out = staffHoursList(db, {}, as(1, 'admin'));
  const p3 = out.people.find((p) => p.id === 3);
  assert.equal(p3.editable, false);
  assert.match(p3.locked_reason, /главной клинике/);
  assert.equal(out.people.find((p) => p.id === 4).editable, true, 'свой сотрудник филиала — правится');
});

test('главная клиника: is_local = 0 не встречается, но и не запирает', () => {
  const db = clinic();
  db.prepare('UPDATE users SET is_local = 0 WHERE id = 3').run();
  assert.equal(staffHoursList(db, {}, as(1, 'admin')).people.find((p) => p.id === 3).editable, true);
});

test('RPC: staff_hours_list зарегистрирован и только читает; staff_hours_save — запись', () => {
  assert.equal(typeof RPC.staff_hours_list, 'function');
  assert.equal(isReadOnlyRpc('staff_hours_list'), true);
  assert.equal(typeof RPC.staff_hours_save, 'function');
  assert.equal(isReadOnlyRpc('staff_hours_save'), false, 'сохранение — запись: блокировка лицензии его закрывает');
});

test('неделя глазами движка: dateWindow по хранимому и по переведённому совпадают день в день', () => {
  const shapes = [
    '', '{}', 'мусор', '[1,2]', JSON.stringify({ sat: 1 }),
    JSON.stringify({ mon: {} }),
    JSON.stringify({ mon: { on: true, from: '18:00', to: '09:00' }, tue: { enabled: true, from: '09:00:00', to: '17:00' } }),
    JSON.stringify({ wed: { enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '17:30', lunchTo: '19:00' } }),
    JSON.stringify({ thu: { enabled: true, from: '20:00', to: '08:00', overnight: true, lunchEnabled: true, lunchFrom: '02:00', lunchTo: '03:00' } }),
    JSON.stringify({ fri: { enabled: true, from: '09:00', to: '18:00', overnight: true }, sat: ['09:00', '18:00'], sun: null }),
    JSON.stringify({ mon: { enabled: true, from: '08:00', to: '08:00', overnight: true }, tue: { enabled: false, from: '10:00', to: '12:00' } }),
    JSON.stringify({ mon: { on: false }, tue: { from: '7:5', to: '25:00' }, wed: { enabled: true, lunchEnabled: true, lunchFrom: '14:00', lunchTo: '13:00' } }),
  ];
  // Понедельник 07.12.2026 … понедельник 14.12.2026: семь дней и утро после ночной смены воскресенья.
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14'];
  for (const raw of shapes) {
    const canon = JSON.stringify(engineWeek(raw).week);
    for (const dayIso of days) {
      assert.deepEqual(dateWindow({ hours: canon, exceptions: [], dayIso }), dateWindow({ hours: raw, exceptions: [], dayIso }), `${raw} · ${dayIso}`);
    }
  }
  assert.equal(engineWeek('').set, false);
  assert.equal(engineWeek('{}').set, false);
  assert.equal(engineWeek('{"mon":{}}').set, true);
  assert.equal(engineWeek('{"mon":{}}').week.mon.enabled, true, 'день {} у движка — рабочий 09:00–18:00');
});

// ─── Шаг 6: сохранение недели ───────────────────────────────────────────────
const weekOf = (db, id) => JSON.parse(db.prepare('SELECT working_hours FROM users WHERE id = ?').get(id).working_hours);

test('save: только переданные дни меняются, журнал пишет до и после', () => {
  const db = clinic();
  const out = staffHoursSave(db, { user_ids: [2], days: { tue: { enabled: true, from: '10:00', to: '16:00' } }, impact_count: 3 }, as(1, 'admin'));
  assert.equal(out.saved, 1);
  const w = weekOf(db, 2);
  assert.deepEqual(Object.keys(w).sort(), ['fri', 'mon', 'sat', 'sun', 'thu', 'tue', 'wed'], 'все семь дней');
  assert.equal(w.mon.enabled, true, 'понедельник не тронут');
  assert.equal(w.mon.from, '09:00');
  assert.equal(w.wed.enabled, false, 'среды в графике не было — выходной, как и был');
  assert.equal(w.tue.from, '10:00');
  assert.equal(w.tue.overnight, false, 'записано в одной форме');
  assert.deepEqual(out.weeks[2], w, 'ответ несёт новую неделю');
  const log = db.prepare('SELECT * FROM staff_hours_log WHERE user_id = 2').all();
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'week');
  assert.equal(log[0].actor_id, 1);
  assert.equal(log[0].impact, 0, 'ревью 6: число считает сервер (записей у врача нет), impact_count экрана не пишется');
  assert.equal(JSON.parse(log[0].before).tue.enabled, false);
  assert.equal(JSON.parse(log[0].after).tue.from, '10:00');
});

test('save: не заданный график — остальные дни остаются 09:00–18:00, а не закрываются', () => {
  const db = clinic();
  // Медсестра без графика: движок читает её 09:00–18:00 каждый день.
  const before = dateWindow({ hours: '', exceptions: [], dayIso: '2026-12-08' });   // вторник
  staffHoursSave(db, { user_ids: [3], days: { mon: { enabled: true, from: '08:00', to: '14:00' } } }, as(1, 'admin'));
  const w = weekOf(db, 3);
  assert.equal(w.mon.from, '08:00');
  for (const k of ['tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
    assert.deepEqual([w[k].enabled, w[k].from, w[k].to], [true, '09:00', '18:00'], k + ' — прежнее умолчание');
  }
  assert.deepEqual(dateWindow({ hours: JSON.stringify(w), exceptions: [], dayIso: '2026-12-08' }), before, 'вторник у движка не изменился');
  // То же у '{}' — так экран «Сотрудники» заводит нового врача.
  db.prepare("UPDATE users SET working_hours = '{}' WHERE id = 4").run();
  staffHoursSave(db, { user_ids: [4], days: { sun: { enabled: false } } }, as(1, 'admin'));
  const w4 = weekOf(db, 4);
  assert.equal(w4.sun.enabled, false);
  assert.equal(w4.sat.enabled, true);
});

test('save: нетронутый день хранится в одной форме, а смысл у движка прежний', () => {
  const db = clinic();
  const raw = JSON.stringify({ mon: {}, tue: { on: true, from: '18:00', to: '09:00' }, wed: { enabled: true, from: '09:00:00', to: '17:00' } });
  db.prepare('UPDATE users SET working_hours = ? WHERE id = 3').run(raw);
  staffHoursSave(db, { user_ids: [3], days: { sun: { enabled: true, from: '10:00', to: '12:00' } } }, as(1, 'admin'));
  const saved = JSON.stringify(weekOf(db, 3));
  for (const dayIso of ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']) {
    assert.deepEqual(dateWindow({ hours: saved, exceptions: [], dayIso }), dateWindow({ hours: raw, exceptions: [], dayIso }), dayIso);
  }
});

test('save: ночная смена и «Сутки» сохраняются', () => {
  const db = clinic();
  staffHoursSave(db, { user_ids: [3], days: {
    fri: { enabled: true, from: '20:00', to: '08:00', overnight: true },
    sat: { enabled: true, from: '08:00', to: '08:00', overnight: true },
  } }, as(1, 'admin'));
  const w = weekOf(db, 3);
  assert.deepEqual([w.fri.from, w.fri.to, w.fri.overnight], ['20:00', '08:00', true]);
  assert.equal(w.sat.overnight, true);
});

test('save: всё или ничего — чужой отдел у заведующего отказывает целиком', () => {
  const db = clinic();
  assert.throws(() => staffHoursSave(db, { user_ids: [3, 4], days: { mon: { enabled: false } } }, as(2, 'doctor')),
    (e) => e.status === 403 && /Лаборант Третий/.test(e.message) && !!e.template);
  assert.equal(db.prepare('SELECT working_hours FROM users WHERE id = 3').get().working_hours, '', 'медсестру не тронули');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_hours_log').get().n, 0, 'журнал пуст');
  // Свой отдел — можно.
  staffHoursSave(db, { user_ids: [3], days: { mon: { enabled: false } } }, as(2, 'doctor'));
  assert.equal(weekOf(db, 3).mon.enabled, false);
});

test('save: просмотр и регистратура без права — 403, ничего не пишется', () => {
  const db = clinic();
  assert.throws(() => staffHoursSave(db, { user_ids: [3], days: { mon: { enabled: false } } }, as(5, 'registrar')), (e) => e.status === 403);
  setGrants(db, 'registrar', { 'settings.staff_hours': 'view' });
  assert.throws(() => staffHoursSave(db, { user_ids: [3], days: { mon: { enabled: false } } }, as(5, 'registrar')), (e) => e.status === 403);
  assert.equal(db.prepare('SELECT working_hours FROM users WHERE id = 3').get().working_hours, '');
  setGrants(db, 'registrar', { 'settings.staff_hours': 'edit' });
  staffHoursSave(db, { user_ids: [3, 4], days: { mon: { enabled: false } } }, as(5, 'registrar'));
  assert.equal(weekOf(db, 4).mon.enabled, false, '«Изменение» — любой отдел');
});

test('save: филиал — сотрудник главной клиники не правится, и вся пачка с ним', () => {
  const db = clinic();
  becomeSecondary(db, { letter: 'C', name: 'Чиланзар' });
  db.prepare('UPDATE users SET is_local = 0 WHERE id = 3').run();
  assert.throws(() => staffHoursSave(db, { user_ids: [4, 3], days: { mon: { enabled: false } } }, as(1, 'admin')),
    (e) => e.status === 403 && /Медсестра Вторая/.test(e.message) && /главной клинике/.test(e.message));
  assert.equal(db.prepare('SELECT working_hours FROM users WHERE id = 4').get().working_hours, '');
});

test('save: неверный день — 400 с названием дня; пусто и чужие ключи — 400; нет человека — 404', () => {
  const db = clinic();
  assert.throws(() => staffHoursSave(db, { user_ids: [3], days: { fri: { enabled: true, from: '18:00', to: '09:00' } } }, as(1, 'admin')),
    (e) => e.status === 400 && /^Пт: /.test(e.message));
  // ревью шагов 1–10: «Пт: …» — шаблон с ключами словаря, а не собранная фраза: экран переводит и день, и причину
  assert.throws(() => staffHoursSave(db, { user_ids: [3], days: { fri: { enabled: true, from: '18:00', to: '09:00' } } }, as(1, 'admin')),
    (e) => e.template === '{day}: {problem}' && e.params.day === 'Пт'
      && e.params.problem === 'Конец смены раньше начала — отметьте «Ночная смена», если смена кончается на следующий день.');
  assert.throws(() => staffHoursSave(db, { user_ids: [3], days: { monday: { enabled: false } } }, as(1, 'admin')),
    (e) => e.template === 'Неизвестный день недели «{day}».' && e.params.day === 'monday' && e.message === 'Неизвестный день недели «monday».');
  assert.throws(() => staffHoursSave(db, { user_ids: [3], days: {} }, as(1, 'admin')), (e) => e.status === 400);
  assert.throws(() => staffHoursSave(db, { user_ids: [3], days: { monday: { enabled: false } } }, as(1, 'admin')), (e) => e.status === 400);
  assert.throws(() => staffHoursSave(db, { user_ids: [], days: { mon: { enabled: false } } }, as(1, 'admin')), (e) => e.status === 400);
  assert.throws(() => staffHoursSave(db, { user_ids: [3, 999], days: { mon: { enabled: false } } }, as(1, 'admin')), (e) => e.status === 404);
  assert.equal(db.prepare('SELECT working_hours FROM users WHERE id = 3').get().working_hours, '');
});

// ─── Шаг 7: исключения по датам ─────────────────────────────────────────────
const excRow = (db, id) => db.prepare('SELECT * FROM staff_hours_exceptions WHERE id = ?').get(id);

test('исключение: добавить, пересечение отказывает, отмена — мягкая, журнал', () => {
  const db = clinic();
  const x = staffHoursExceptionAdd(db, { user_id: 3, kind: 'vacation', date_from: '2026-12-01', date_to: '2026-12-10', note: '  Ежегодный  ' }, as(1, 'admin'));
  assert.ok(x.id > 0 && x.uid);
  const row = excRow(db, x.id);
  assert.deepEqual([row.kind, row.date_from, row.date_to, row.hours, row.note, row.created_by], ['vacation', '2026-12-01', '2026-12-10', null, 'Ежегодный', 1]);
  assert.throws(() => staffHoursExceptionAdd(db, { user_id: 3, kind: 'sick', date_from: '2026-12-10', date_to: '2026-12-12' }, as(1, 'admin')),
    (e) => e.status === 409 && /«Отпуск»/.test(e.message) && /01\.12\.2026–10\.12\.2026/.test(e.message) && !!e.template);
  assert.throws(() => staffHoursExceptionAdd(db, { user_id: 3, kind: 'day_off', date_from: '2026-11-20', date_to: '2026-12-01' }, as(1, 'admin')),
    (e) => e.status === 409, 'пересечение краем');
  // У другого сотрудника те же даты — можно.
  staffHoursExceptionAdd(db, { user_id: 4, kind: 'vacation', date_from: '2026-12-01', date_to: '2026-12-10' }, as(1, 'admin'));
  assert.deepEqual(staffHoursExceptionCancel(db, { id: x.id }, as(1, 'admin')), { cancelled: true });
  assert.ok(excRow(db, x.id).cancelled_at, 'строка осталась, отмечена отменённой');
  assert.deepEqual(staffHoursExceptionCancel(db, { id: x.id }, as(1, 'admin')), { cancelled: false }, 'повторная отмена — без ошибки и без журнала');
  staffHoursExceptionAdd(db, { user_id: 3, kind: 'sick', date_from: '2026-12-10', date_to: '2026-12-12' }, as(1, 'admin'));   // после отмены — можно
  assert.deepEqual(db.prepare('SELECT action FROM staff_hours_log WHERE user_id = 3 ORDER BY id').all().map((r) => r.action),
    ['exception_add', 'exception_cancel', 'exception_add']);
  const add = db.prepare("SELECT * FROM staff_hours_log WHERE user_id = 3 AND action = 'exception_add' ORDER BY id LIMIT 1").get();
  assert.equal(add.actor_id, 1);
  assert.equal(JSON.parse(add.after).kind, 'vacation');
  assert.equal(JSON.parse(add.after).id, x.id);
});

test('исключение: календарь видит отпуск — тем же движком', () => {
  const db = clinic();
  staffHoursExceptionAdd(db, { user_id: 2, kind: 'vacation', date_from: '2026-12-07', date_to: '2026-12-07' }, as(1, 'admin'));
  const exceptions = db.prepare('SELECT * FROM staff_hours_exceptions WHERE user_id = 2').all();
  const hours = db.prepare('SELECT working_hours FROM users WHERE id = 2').get().working_hours;
  assert.equal(dateWindow({ hours, exceptions, dayIso: '2026-12-07' }).absence, 'vacation');   // понедельник — рабочий по графику
});

test('исключение: «Другие часы» хранят день в одной форме; заведующий — только свой отдел', () => {
  const db = clinic();
  const x = staffHoursExceptionAdd(db, { user_id: 3, kind: 'hours', date_from: '2026-12-03', date_to: '2026-12-03', hours: { enabled: false, from: '10:00', to: '14:00' } }, as(2, 'doctor'));
  const h = JSON.parse(excRow(db, x.id).hours);
  assert.deepEqual(h, { enabled: true, from: '10:00', to: '14:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false },
    'enabled принудительно: «Другие часы» — рабочий день');
  const n = staffHoursExceptionAdd(db, { user_id: 3, kind: 'hours', date_from: '2026-12-05', date_to: '2026-12-05', hours: { from: '20:00', to: '8:00', overnight: true } }, as(1, 'admin'));
  assert.deepEqual([JSON.parse(excRow(db, n.id).hours).to, JSON.parse(excRow(db, n.id).hours).overnight], ['08:00', true]);
  assert.throws(() => staffHoursExceptionAdd(db, { user_id: 4, kind: 'day_off', date_from: '2026-12-03', date_to: '2026-12-03' }, as(2, 'doctor')),
    (e) => e.status === 403 && /Лаборант Третий/.test(e.message));
  // Отменить исключение чужого отдела заведующий тоже не может.
  const y = staffHoursExceptionAdd(db, { user_id: 4, kind: 'day_off', date_from: '2026-12-03', date_to: '2026-12-03' }, as(1, 'admin'));
  assert.throws(() => staffHoursExceptionCancel(db, { id: y.id }, as(2, 'doctor')), (e) => e.status === 403);
  assert.equal(excRow(db, y.id).cancelled_at, null);
  // «Выходной» не несёт часов, даже если экран их прислал.
  assert.equal(excRow(db, y.id).hours, null);
});

test('исключение: неверные даты, вид и часы — 400; нет человека или исключения — 404', () => {
  const db = clinic();
  const add = (x) => () => staffHoursExceptionAdd(db, { user_id: 3, ...x }, as(1, 'admin'));
  assert.throws(add({ kind: 'vacation', date_from: '2026-02-30', date_to: '2026-03-02' }), (e) => e.status === 400, '30 февраля нет');
  assert.throws(add({ kind: 'vacation', date_from: '2026-12-01', date_to: '2026-11-31' }), (e) => e.status === 400, '31 ноября нет');
  assert.throws(add({ kind: 'vacation', date_from: '2026-12-10', date_to: '2026-12-01' }), (e) => e.status === 400);
  assert.throws(add({ kind: 'vacation', date_from: '2026-01-01', date_to: '2027-01-05' }), (e) => e.status === 400, 'длиннее 366 дней');
  assert.throws(add({ kind: 'holiday', date_from: '2026-12-01', date_to: '2026-12-01' }), (e) => e.status === 400);
  assert.throws(add({ kind: 'hours', date_from: '2026-12-01', date_to: '2026-12-01' }), (e) => e.status === 400, '«Другие часы» без часов');
  assert.throws(add({ kind: 'hours', date_from: '2026-12-01', date_to: '2026-12-01', hours: { from: '18:00', to: '09:00' } }), (e) => e.status === 400);
  assert.throws(() => staffHoursExceptionAdd(db, { user_id: 999, kind: 'sick', date_from: '2026-12-01', date_to: '2026-12-01' }, as(1, 'admin')), (e) => e.status === 404);
  assert.throws(() => staffHoursExceptionAdd(db, { kind: 'sick', date_from: '2026-12-01', date_to: '2026-12-01' }, as(1, 'admin')), (e) => e.status === 400);
  assert.throws(() => staffHoursExceptionCancel(db, { id: 999 }, as(1, 'admin')), (e) => e.status === 404);
  assert.throws(() => staffHoursExceptionCancel(db, {}, as(1, 'admin')), (e) => e.status === 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_hours_exceptions').get().n, 0);
  // 29 февраля високосного года — настоящая дата.
  staffHoursExceptionAdd(db, { user_id: 3, kind: 'sick', date_from: '2028-02-29', date_to: '2028-02-29' }, as(1, 'admin'));
});

test('исключение: без права — 403 на добавление и отмену; филиал — сотрудник главной только читается', () => {
  const db = clinic();
  const x = staffHoursExceptionAdd(db, { user_id: 3, kind: 'sick', date_from: '2026-12-01', date_to: '2026-12-02' }, as(1, 'admin'));
  assert.throws(() => staffHoursExceptionAdd(db, { user_id: 3, kind: 'day_off', date_from: '2026-12-05', date_to: '2026-12-05' }, as(5, 'registrar')), (e) => e.status === 403);
  assert.throws(() => staffHoursExceptionCancel(db, { id: x.id }, as(5, 'registrar')), (e) => e.status === 403);
  setGrants(db, 'registrar', { 'settings.staff_hours': 'view' });
  assert.throws(() => staffHoursExceptionCancel(db, { id: x.id }, as(5, 'registrar')), (e) => e.status === 403, 'просмотр — не отмена');
  becomeSecondary(db, { letter: 'C', name: 'Чиланзар' });
  db.prepare('UPDATE users SET is_local = 0 WHERE id = 3').run();
  assert.throws(() => staffHoursExceptionAdd(db, { user_id: 3, kind: 'day_off', date_from: '2026-12-05', date_to: '2026-12-05' }, as(1, 'admin')),
    (e) => e.status === 403 && /главной клинике/.test(e.message));
  assert.throws(() => staffHoursExceptionCancel(db, { id: x.id }, as(1, 'admin')), (e) => e.status === 403);
  assert.equal(excRow(db, x.id).cancelled_at, null);
});

// Ревью безопасности 4 — отключённый сотрудник для правки — как несуществующий: экран
// его не показывает, а запрос по номеру правил ему часы и заводил исключения. Ответ —
// тот же 404, что у несуществующего: по номеру не отличить отключённого от пустого.
// Отмену уже заведённого исключения оставляем (уборка): она только снимает отсутствие.
test('ревью 4: отключённый — 404 «Сотрудник не найден.» на неделю, исключение и проверку записей; отмена его исключения — можно', () => {
  const db = clinic();
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name, department_id, working_hours, is_active) VALUES (6, 'old', 'x', 'nurse', 'Уволенная Пятая', 11, '', 1)").run();
  const x = staffHoursExceptionAdd(db, { user_id: 6, kind: 'vacation', date_from: '2027-01-01', date_to: '2027-01-05' }, as(1, 'admin'));   // пока работала
  db.prepare('UPDATE users SET is_active = 0 WHERE id = 6').run();
  const WD = { mon: { enabled: true, from: '10:00', to: '12:00' } };
  const notFound = (e) => e.status === 404 && e.message === 'Сотрудник не найден.';
  for (const who of [as(1, 'admin'), as(2, 'doctor')]) {   // администратор и заведующий её отдела
    assert.throws(() => staffHoursSave(db, { user_ids: [6], days: WD }, who), notFound);
    assert.throws(() => staffHoursSave(db, { user_ids: [3, 6], days: WD }, who), notFound, 'и вся пачка с ней');
    assert.throws(() => staffHoursExceptionAdd(db, { user_id: 6, kind: 'sick', date_from: '2027-02-01', date_to: '2027-02-02' }, who), notFound);
    assert.throws(() => staffHoursImpact(db, { user_ids: [6] }, who), notFound);
  }
  const refusal = (ids) => { try { staffHoursSave(db, { user_ids: ids, days: WD }, as(1, 'admin')); } catch (e) { return [e.status, e.message, e.code]; } return null; };
  assert.deepEqual(refusal([6]), refusal([999]), 'отключённый и несуществующий неотличимы');
  assert.equal(db.prepare('SELECT working_hours FROM users WHERE id = 6').get().working_hours, '');
  assert.equal(db.prepare('SELECT working_hours FROM users WHERE id = 3').get().working_hours, '');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_hours_exceptions WHERE user_id = 6').get().n, 1);
  // Отмена: без права — нет; заведующий её отдела — да.
  assert.throws(() => staffHoursExceptionCancel(db, { id: x.id }, as(5, 'registrar')), (e) => e.status === 403);
  assert.deepEqual(staffHoursExceptionCancel(db, { id: x.id }, as(2, 'doctor')), { cancelled: true });
  assert.ok(excRow(db, x.id).cancelled_at);
  assert.deepEqual(db.prepare('SELECT action FROM staff_hours_log WHERE user_id = 6 ORDER BY id').all().map((r) => r.action), ['exception_add', 'exception_cancel']);
});

test('RPC: исключения зарегистрированы и это записи', () => {
  for (const n of ['staff_hours_exception_add', 'staff_hours_exception_cancel']) {
    assert.equal(typeof RPC[n], 'function', n);
    assert.equal(isReadOnlyRpc(n), false, n);
  }
});

// ─── Шаг 9: «Кто менял», строка в «Ролях» ───────────────────────────────────
test('log: новые сверху, имена; заведующий видит только свой отдел', () => {
  const db = clinic();
  staffHoursSave(db, { user_ids: [3], days: { mon: { enabled: false } } }, as(1, 'admin'));
  staffHoursSave(db, { user_ids: [4], days: { mon: { enabled: false } } }, as(1, 'admin'));
  staffHoursExceptionAdd(db, { user_id: 3, kind: 'sick', date_from: '2026-12-01', date_to: '2026-12-02' }, as(2, 'doctor'));
  const all = staffHoursLog(db, {}, as(1, 'admin')).rows;
  assert.deepEqual(all.map((r) => [r.person, r.action]), [['Медсестра Вторая', 'exception_add'], ['Лаборант Третий', 'week'], ['Медсестра Вторая', 'week']]);
  assert.equal(all[1].actor, 'Админ Тестов');
  assert.equal(all[0].actor, 'Врач Первый');
  assert.equal(all[1].after.mon.enabled, false, 'было и стало — объектами');
  assert.equal(all[1].before.mon.enabled, true);
  assert.deepEqual(staffHoursLog(db, {}, as(2, 'doctor')).rows.map((r) => r.person), ['Медсестра Вторая', 'Медсестра Вторая']);
  assert.deepEqual(staffHoursLog(db, { user_id: 4 }, as(2, 'doctor')).rows, [], 'чужой отдел и по номеру не виден');
  assert.deepEqual(staffHoursLog(db, { user_id: 4 }, as(1, 'admin')).rows.map((r) => r.user_id), [4]);
  assert.equal(staffHoursLog(db, { limit: 1 }, as(1, 'admin')).rows.length, 1);
  assert.throws(() => staffHoursLog(db, {}, as(5, 'registrar')), (e) => e.status === 403);
});

test('log: заведующий видит свои строки, даже если чужих сотни', () => {
  const db = clinic();
  staffHoursSave(db, { user_ids: [3], days: { mon: { enabled: false } } }, as(1, 'admin'));
  for (let i = 0; i < 300; i++) staffHoursSave(db, { user_ids: [4], days: { mon: { enabled: i % 2 === 0 } } }, as(1, 'admin'));
  assert.deepEqual(staffHoursLog(db, { limit: 50 }, as(2, 'doctor')).rows.map((r) => r.user_id), [3]);
});

test('справочник прав: «Рабочие часы» — Нет / Просмотр / Изменение, проверка — staff_hours_save', () => {
  const row = catalogByKey().get('settings.staff_hours');
  assert.ok(row, 'строка есть');
  assert.deepEqual(row.levels, ['none', 'view', 'edit']);
  assert.equal(row.group, 'Управление пользователями и сотрудниками');
  assert.equal(row.parent, 'settings');
  assert.equal(row.adminDefault, true, 'пока роль строку не настраивала — только администратор');
  assert.equal(row.enforced, 'rpc:staff_hours_save');
  assert.equal(typeof RPC.staff_hours_save, 'function', 'проверка, которую называет строка, существует');
  assert.equal(typeof RPC.staff_hours_log, 'function');
  assert.equal(isReadOnlyRpc('staff_hours_log'), true);
});
