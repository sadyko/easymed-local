// STAFF_HOURS_V1 — /api/auth/me называет доступ к «Рабочим часам»: оболочка решает по нему,
// показывать ли пункт меню заведующему без «Настроек» (спецификация §5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';
import { licensedDataDir } from '../services/control/licensed-fixture.js';
import { listen } from '../../control-plane/server/test-helpers/listen.js';

test('/me: staff_hours — администратор и заведующий меняют, просмотр видит, регистратура — ничего', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const u = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, department_id) VALUES (?,?,?,?,?,?,?)');
  const pw = hashPassword('password1');
  db.prepare("INSERT INTO departments (id, name, kind) VALUES (11, 'Терапия', 'clinical')").run();
  u.run(1, 'boss', pw, 'Админ Тестов', 'admin', 0, null);
  u.run(2, 'head', pw, 'Врач Заведующий', 'doctor', 1, 11);
  u.run(3, 'reg', pw, 'Регистратор Тестов', 'registrar', 0, null);
  u.run(4, 'kassa', pw, 'Кассир Тестов', 'cashier', 0, null);
  db.prepare('UPDATE departments SET head_user_id = 2 WHERE id = 11').run();
  const row = db.prepare("SELECT permissions FROM role_permissions WHERE role = 'cashier'").get();
  const perms = JSON.parse(row.permissions);
  perms.grants = { ...(perms.grants || {}), 'settings.staff_hours': 'view' };
  db.prepare("UPDATE role_permissions SET permissions = ? WHERE role = 'cashier'").run(JSON.stringify(perms));
  const server = await listen(createApp(db, { dataDir: licensedDataDir() }));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const me = async (username) => {
      const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'password1' }),
      });
      assert.equal(login.status, 200, 'вход ' + username);
      const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const res = await fetch(base + '/api/auth/me', { headers: { Cookie: cookie } });
      assert.equal(res.status, 200);
      return (await res.json()).staff_hours;
    };
    assert.deepEqual(await me('boss'), { view: true, edit: true });
    assert.deepEqual(await me('head'), { view: true, edit: true }, 'заведующий отделом — свой отдел без права');
    assert.deepEqual(await me('reg'), { view: false, edit: false });
    assert.deepEqual(await me('kassa'), { view: true, edit: false }, '«Рабочие часы: Просмотр»');
  } finally { server.close(); db.close(); }
});
