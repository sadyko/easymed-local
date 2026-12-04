// STAFF_HOURS_V1 — исключения графика едут из главной клиники в филиалы за сотрудником.
//
// Без этого календарь филиала предлагал бы пациенту врача, который в отпуске: неделя
// (users.working_hours) едет с сотрудником давно, а отпуск жил бы только в главной.
// Отмена — правка (cancelled_at), а не удаление: удаления этим каналом не ездят.
// Очистка тестовых данных оставляет и исключения, и журнал «Кто менял» — это настройка
// сотрудников (test-data-wipe-plan.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { exportCatalogue, applyCatalogue, commitCatalogue, SEALED_ONLY_TABLES, withoutSealedTables } from './catalogue.js';
import { becomeSecondary } from './identity.js';
import { staffHoursExceptionAdd, staffHoursExceptionCancel } from '../rpc/staff-hours.js';
import { calendarWindows } from '../rpc/calendar.js';
import { TABLE_PLAN } from '../test-data-wipe-plan.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };

function main() {
  const db = openDb(':memory:'); migrate(db);
  const u = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, working_hours) VALUES (?,?,?,?,?,?,?)');
  u.run(1, 'glav', 'x', 'Админ Тестов', 'admin', 0, '');
  u.run(2, 'doc1', 'x', 'Врач Тестов', 'doctor', 1, '');
  return db;
}
function branch() {
  const db = openDb(':memory:'); migrate(db);
  becomeSecondary(db, { letter: 'C', name: 'Чиланзар' });
  // Свои люди филиала занимают первые id: id приехавшего врача заведомо другой.
  const u = db.prepare('INSERT INTO users (username, password_hash, full_name, role, is_doctor) VALUES (?,?,?,?,?)');
  u.run('local1', 'x', 'Свой Первый', 'admin', 0);
  u.run('local2', 'x', 'Свой Второй', 'nurse', 0);
  u.run('local3', 'x', 'Свой Третий', 'doctor', 1);
  return db;
}
const rowsOf = (db) => db.prepare('SELECT * FROM staff_hours_exceptions ORDER BY uid').all();

test('исключение едет в филиал со СВОИМ id сотрудника, календарь филиала его видит; отмена доезжает', () => {
  const m = main();
  const b = branch();
  const vac = staffHoursExceptionAdd(m, { user_id: 2, kind: 'vacation', date_from: '2026-12-07', date_to: '2026-12-10', note: 'Ежегодный' }, ADMIN);
  const hrs = staffHoursExceptionAdd(m, { user_id: 2, kind: 'hours', date_from: '2026-12-12', date_to: '2026-12-12', hours: { from: '10:00', to: '14:00' } }, ADMIN);

  const s1 = commitCatalogue(b, exportCatalogue(m));
  assert.equal(s1.created.staff_hours_exceptions, 2);
  const docId = b.prepare("SELECT id FROM users WHERE username = 'doc1'").get().id;
  assert.notEqual(docId, 2, 'id врача в филиале свой');
  const got = rowsOf(b);
  assert.deepEqual(got.map((r) => r.user_id), [docId, docId], 'ссылка переведена в свой id');
  const v = got.find((r) => r.uid === vac.uid);
  assert.deepEqual([v.kind, v.date_from, v.date_to, v.note, v.cancelled_at], ['vacation', '2026-12-07', '2026-12-10', 'Ежегодный', null]);
  assert.equal(JSON.parse(got.find((r) => r.uid === hrs.uid).hours).from, '10:00');

  // Календарь филиала: врач в отпуске — день закрыт с причиной.
  const win = calendarWindows(b, { doctor_ids: [docId], date: '2026-12-08', days: 1 }, ADMIN).windows['doctor:' + docId]['2026-12-08'];
  assert.equal(win.absence, 'vacation');
  assert.equal(win.closed, true);

  // Повтор того же — ничего не меняется.
  const s2 = commitCatalogue(b, exportCatalogue(m));
  assert.equal((s2.created || {}).staff_hours_exceptions, undefined);
  assert.equal((s2.updated || {}).staff_hours_exceptions, undefined);

  // Отмена в главной — правкой доезжает в филиал.
  staffHoursExceptionCancel(m, { id: vac.id }, ADMIN);
  const s3 = commitCatalogue(b, exportCatalogue(m));
  assert.equal(s3.updated.staff_hours_exceptions, 1);
  assert.ok(b.prepare('SELECT cancelled_at FROM staff_hours_exceptions WHERE uid = ?').get(vac.uid).cancelled_at, 'отменённый отпуск отменён и в филиале');
  const after = calendarWindows(b, { doctor_ids: [docId], date: '2026-12-08', days: 1 }, ADMIN).windows['doctor:' + docId]['2026-12-08'];
  assert.equal(after && after.absence, undefined, 'запись к врачу снова открыта');
  m.close(); b.close();
});

test('филиал исключений наверх не отдаёт; свои исключения своих людей приём не трогает', () => {
  const m = main();
  const b = branch();
  staffHoursExceptionAdd(m, { user_id: 2, kind: 'sick', date_from: '2026-12-01', date_to: '2026-12-02' }, ADMIN);
  const localNurse = b.prepare("SELECT id FROM users WHERE username = 'local2'").get().id;
  const own = staffHoursExceptionAdd(b, { user_id: localNurse, kind: 'day_off', date_from: '2026-12-03', date_to: '2026-12-03' },
    { id: b.prepare("SELECT id FROM users WHERE username = 'local1'").get().id, role: 'admin', extra_roles: [] });
  assert.deepEqual(exportCatalogue(b).staff_hours_exceptions, [], 'канал односторонний: филиал отдаёт пусто');
  commitCatalogue(b, exportCatalogue(m));
  assert.equal(rowsOf(b).length, 2);
  assert.ok(rowsOf(b).some((r) => r.uid === own.uid && r.cancelled_at === null), 'своё исключение филиала на месте');
  m.close(); b.close();
});

// Ревью безопасности (находки 1–2): исключение человека главной клиники, которого в
// выгрузке главной нет, — отменяется приёмом. Иначе оно оставалось в силе навсегда:
// править людей главной в филиале нельзя (is_local = 0), а главная о нём не знает.
const localAdmin = (b) => ({ id: b.prepare("SELECT id FROM users WHERE username = 'local1'").get().id, role: 'admin', extra_roles: [] });
const excOf = (b, id) => b.prepare('SELECT * FROM staff_hours_exceptions WHERE id = ?').get(id);
const windowOf = (b, docId, day) => calendarWindows(b, { doctor_ids: [docId], date: day, days: 1 }, ADMIN).windows['doctor:' + docId][day];

test('ревью 1: своё исключение филиала у человека, которого затем усыновила главная, — отменяется приёмом', () => {
  const m = main();
  const b = branch();
  // Филиал до связывания завёл своего «doc1» — тот же логин, что у врача главной.
  b.prepare("INSERT INTO users (username, password_hash, full_name, role, is_doctor) VALUES ('doc1', 'x', 'Врач Филиала', 'doctor', 1)").run();
  const docId = b.prepare("SELECT id FROM users WHERE username = 'doc1'").get().id;
  const own = staffHoursExceptionAdd(b, { user_id: docId, kind: 'vacation', date_from: '2027-01-10', date_to: '2027-01-20' }, localAdmin(b));
  // Своё исключение своего (is_local = 1) человека — его приём не трогает.
  const nurseId = b.prepare("SELECT id FROM users WHERE username = 'local2'").get().id;
  const nurseExc = staffHoursExceptionAdd(b, { user_id: nurseId, kind: 'day_off', date_from: '2027-01-12', date_to: '2027-01-12' }, localAdmin(b));

  // Холостой прогон тем же кодом видит отмену (dryRun ничего не пишет).
  const dry = applyCatalogue(b, exportCatalogue(m), { dryRun: true });
  assert.equal(dry.updated.staff_hours_exceptions, 1, 'холостой прогон называет отмену');
  assert.equal(excOf(b, own.id).cancelled_at, null, 'холостой прогон не пишет');

  const s = commitCatalogue(b, exportCatalogue(m));
  assert.equal(b.prepare('SELECT is_local FROM users WHERE id = ?').get(docId).is_local, 0, 'усыновлён главной');
  assert.equal(s.updated.staff_hours_exceptions, 1, 'отмена посчитана');
  assert.ok(excOf(b, own.id).cancelled_at, 'исключение, о котором главная не знает, отменено');
  assert.equal(windowOf(b, docId, '2027-01-12') && windowOf(b, docId, '2027-01-12').absence, undefined, 'календарь филиала снова открыт');
  assert.equal(excOf(b, nurseExc.id).cancelled_at, null, 'исключение своего человека филиала на месте');

  // Повтор — ничего не меняется; исключение главной на те же даты ложится без пересечения.
  const again = commitCatalogue(b, exportCatalogue(m));
  assert.equal((again.updated || {}).staff_hours_exceptions, undefined);
  staffHoursExceptionAdd(m, { user_id: 2, kind: 'sick', date_from: '2027-01-15', date_to: '2027-01-16' }, ADMIN);
  commitCatalogue(b, exportCatalogue(m));
  assert.deepEqual(b.prepare('SELECT kind FROM staff_hours_exceptions WHERE user_id = ? AND cancelled_at IS NULL').all(docId).map((r) => r.kind), ['sick'],
    'одно действующее исключение — то, что прислала главная');
  m.close(); b.close();
});

test('ревью 2: сотрудника удалили в главной — его исключения в филиале отменяются; новый человек с тем же логином их не наследует', () => {
  const m = main();
  const b = branch();
  const sick = staffHoursExceptionAdd(m, { user_id: 2, kind: 'sick', date_from: '2027-04-01', date_to: '2027-04-30' }, ADMIN);
  commitCatalogue(b, exportCatalogue(m));
  const docId = b.prepare("SELECT id FROM users WHERE username = 'doc1'").get().id;
  assert.equal(b.prepare('SELECT cancelled_at FROM staff_hours_exceptions WHERE uid = ?').get(sick.uid).cancelled_at, null);

  m.prepare('DELETE FROM users WHERE id = 2').run();   // удаление сотрудника уносит его исключения (CASCADE)
  assert.equal(m.prepare('SELECT COUNT(*) AS n FROM staff_hours_exceptions').get().n, 0);
  commitCatalogue(b, exportCatalogue(m));
  assert.equal(b.prepare('SELECT is_active FROM users WHERE id = ?').get(docId).is_active, 0, 'в филиале отключён');
  assert.ok(b.prepare('SELECT cancelled_at FROM staff_hours_exceptions WHERE uid = ?').get(sick.uid).cancelled_at, 'и больничный отменён');

  // Главная заводит логин заново — филиал забирает ту же местную строку.
  m.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, working_hours) VALUES (5, 'doc1', 'x', 'Врач Новый', 'doctor', 1, '')").run();
  commitCatalogue(b, exportCatalogue(m));
  assert.equal(b.prepare("SELECT id FROM users WHERE username = 'doc1'").get().id, docId, 'та же местная строка');
  assert.equal(windowOf(b, docId, '2027-04-10') && windowOf(b, docId, '2027-04-10').absence, undefined, 'новый врач в филиале не «на больничном»');
  m.close(); b.close();
});

test('ревью 1–2: без таблицы в выгрузке (старая главная) и без людей (выгрузка филиала) — ничего не отменяется', () => {
  const m = main();
  const b = branch();
  const sick = staffHoursExceptionAdd(m, { user_id: 2, kind: 'sick', date_from: '2027-04-01', date_to: '2027-04-02' }, ADMIN);
  commitCatalogue(b, exportCatalogue(m));
  const active = () => b.prepare('SELECT cancelled_at FROM staff_hours_exceptions WHERE uid = ?').get(sick.uid).cancelled_at;
  const cat = exportCatalogue(m);
  const noKey = { ...cat }; delete noKey.staff_hours_exceptions;
  commitCatalogue(b, noKey);
  assert.equal(active(), null, 'ключа нет — главная старой версии: «не знаю», а не «нет исключений»');
  commitCatalogue(b, { ...cat, staff_hours_exceptions: 'мусор' });
  assert.equal(active(), null, 'не список — не трогаем');
  commitCatalogue(b, { ...cat, users: [], staff_hours_exceptions: [] });
  assert.equal(active(), null, 'пустой список людей — так отвечает филиал: никого не отключаем и ничего не отменяем');
  commitCatalogue(b, { ...cat, staff_hours_exceptions: [] });
  assert.ok(active(), 'главная прислала пустой список — исключение отменено');
  m.close(); b.close();
});

test('исключения едут только запечатанными — как сотрудники и права ролей', () => {
  assert.ok(SEALED_ONLY_TABLES.includes('staff_hours_exceptions'));
  const m = main();
  staffHoursExceptionAdd(m, { user_id: 2, kind: 'sick', date_from: '2026-12-01', date_to: '2026-12-02' }, ADMIN);
  const open = withoutSealedTables(exportCatalogue(m));
  assert.equal('staff_hours_exceptions' in open, false, 'в открытом теле ответа исключений нет');
  m.close();
});

test('очистка тестовых данных оставляет исключения и журнал «Кто менял»', () => {
  assert.equal(TABLE_PLAN.staff_hours_exceptions.how, 'keep');
  assert.equal(TABLE_PLAN.staff_hours_log.how, 'keep');
});
