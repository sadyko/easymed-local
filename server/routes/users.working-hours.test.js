// STAFF_HOURS_V1 — PATCH /api/users: working_hours — строка JSON-объекта или пусто.
//
// Сам день графика здесь НЕ проверяется (ревью шагов 1–4): в живых клиниках лежат
// формы, которые новая проверка дня отвергла бы (обед частью вне смены, 'ЧЧ:ММ:СС',
// перевёрнутые часы-опечатки), и один такой старый день не давал бы сохранить
// карточку сотрудника вовсе. Отказ — только когда это вообще не неделя: не JSON,
// массив, число.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';
import { licensedDataDir } from '../services/control/licensed-fixture.js';
import { listen } from '../../control-plane/server/test-helpers/listen.js';
import { normalizeWeek } from '../../public/js/shared/staff-hours-format.js';
import { staffHoursLog } from '../services/rpc/staff-hours.js';

async function start() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('boss', hashPassword('password1'), 'Админ Тестов', 'admin');
  const doc = Number(db.prepare("INSERT INTO users (username, password_hash, full_name, role, is_doctor) VALUES ('doc1', 'x', 'Врач Тестов', 'doctor', 1)").run().lastInsertRowid);
  const server = await listen(createApp(db, { dataDir: licensedDataDir() }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'boss', password: 'password1' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const patch = async (body) => {
    const res = await fetch(`${base}/api/users/${doc}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { db, server, doc, patch };
}

test('PATCH /api/users: working_hours не JSON-объект — 400 «Часы работы указаны неверно.», в базе прежнее', async () => {
  const t = await start();
  try {
    for (const bad of ['не json', '[1,2]', '42', 'null', '"строка"']) {
      const r = await t.patch({ working_hours: bad });
      assert.equal(r.status, 400, bad);
      assert.equal(r.json.error && r.json.error.message, 'Часы работы указаны неверно.', bad);
    }
    assert.equal(t.db.prepare('SELECT working_hours FROM users WHERE id = ?').get(t.doc).working_hours, '');
  } finally { t.server.close(); }
});

test('PATCH /api/users: старые формы дня и пустая строка сохраняются как раньше', async () => {
  const t = await start();
  try {
    const legacy = JSON.stringify({
      fri: { enabled: true, from: '18:00', to: '09:00' },                                             // опечатка — движок читает выходным
      mon: { enabled: true, from: '09:00:00', to: '18:00', lunchEnabled: true, lunchFrom: '17:30', lunchTo: '19:00' },
      tue: { on: true, from: '09:00', to: '18:00' },
    });
    let r = await t.patch({ working_hours: legacy });
    assert.equal(r.status, 200);
    assert.equal(t.db.prepare('SELECT working_hours FROM users WHERE id = ?').get(t.doc).working_hours, legacy);
    r = await t.patch({ working_hours: '' });
    assert.equal(r.status, 200, 'пусто — «график не задан»');
    assert.equal(t.db.prepare('SELECT working_hours FROM users WHERE id = ?').get(t.doc).working_hours, '');
  } finally { t.server.close(); }
});

// Ревью безопасности 7 — часы, изменённые карточкой сотрудника, тоже видны в «Кто менял»:
// строка 'week' с неделями «было / стало» в одной форме (normalizeWeek), кто менял —
// вошедший; та же запись, что и UPDATE. Неделя по смыслу та же — строки нет.
test('ревью 7: PATCH /api/users меняет часы — строка «Кто менял»; те же часы и другие поля — без строки', async () => {
  const t = await start();
  try {
    const bossId = t.db.prepare("SELECT id FROM users WHERE username = 'boss'").get().id;
    const rowsOf = () => t.db.prepare('SELECT * FROM staff_hours_log WHERE user_id = ? ORDER BY id').all(t.doc);
    const week = JSON.stringify({ mon: { enabled: true, from: '10:00', to: '14:00' }, tue: { on: true, from: '09:00', to: '18:00' } });
    let r = await t.patch({ working_hours: week });
    assert.equal(r.status, 200);
    let rows = rowsOf();
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].action, rows[0].actor_id, rows[0].impact], ['week', bossId, 0]);
    assert.deepEqual(JSON.parse(rows[0].before), normalizeWeek(''), 'было — не задано: 09:00–18:00 каждый день');
    assert.deepEqual(JSON.parse(rows[0].after), normalizeWeek(week), 'стало — в одной форме');
    // «Кто менял» на экране показывает её с именем администратора.
    const shown = staffHoursLog(t.db, { user_id: t.doc }, { id: bossId, role: 'admin', extra_roles: [] }).rows;
    assert.deepEqual(shown.map((x) => [x.action, x.actor]), [['week', 'Админ Тестов']]);

    // Та же строка, та же неделя другой записью ({on} → enabled) и правка другого поля — без строки.
    assert.equal((await t.patch({ working_hours: week })).status, 200);
    assert.equal((await t.patch({ working_hours: JSON.stringify({ mon: { enabled: true, from: '10:00', to: '14:00' }, tue: { enabled: true, from: '09:00', to: '18:00' } }) })).status, 200);
    assert.equal((await t.patch({ phone: '+998 90 000 00 01' })).status, 200);
    assert.equal(rowsOf().length, 1);

    // Снова «не задано» — строка с неделей по умолчанию.
    assert.equal((await t.patch({ working_hours: '' })).status, 200);
    rows = rowsOf();
    assert.equal(rows.length, 2);
    assert.deepEqual(JSON.parse(rows[1].before), normalizeWeek(week));
    assert.deepEqual(JSON.parse(rows[1].after), normalizeWeek(''));
  } finally { t.server.close(); }
});

test('ревью 7: отказ PATCH — ни часов, ни строки «Кто менял»', async () => {
  const t = await start();
  try {
    const r = await t.patch({ working_hours: JSON.stringify({ mon: { enabled: false } }), booking_days: 12345 });
    assert.equal(r.status, 400);
    assert.equal(t.db.prepare('SELECT working_hours FROM users WHERE id = ?').get(t.doc).working_hours, '');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM staff_hours_log').get().n, 0);
  } finally { t.server.close(); }
});

test('ревью 7: в строке карточки — число записей вне новых часов, посчитанное сервером', async () => {
  const t = await start();
  try {
    const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(16, 0, 0, 0);
    const keys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    t.db.prepare("INSERT INTO patients (id, full_name, phone) VALUES (77, 'Пациент Тестов', '+998 90 000 00 77')").run();
    t.db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status, duration_minutes) VALUES (77, ?, ?, 'scheduled', 30)").run(t.doc, d.toISOString());
    // День записи — до 14:00, остальные — как были (не задано: 09:00–18:00).
    const week = Object.fromEntries(keys.map((k) => [k, { enabled: true, from: '09:00', to: k === keys[d.getDay()] ? '14:00' : '18:00' }]));
    assert.equal((await t.patch({ working_hours: JSON.stringify(week), impact_count: 99 })).status, 200);
    assert.equal(t.db.prepare('SELECT impact FROM staff_hours_log WHERE user_id = ?').get(t.doc).impact, 1);
  } finally { t.server.close(); }
});
