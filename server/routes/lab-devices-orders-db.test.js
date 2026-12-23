// LIS_TWO_WAY_V1 — «Отдавать заказы прибору» пишется через /api/db; «Последний вопрос» — только сервером.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';
import { licensedDataDir } from '../services/control/licensed-fixture.js';
import { listen } from '../../control-plane/server/test-helpers/listen.js';


async function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('laborant', hashPassword('password1'), 'Лаборант', 'lab');
  const server = await listen(createApp(db, { dataDir: licensedDataDir() }));
  return { db, server, base: `http://127.0.0.1:${server.address().port}` };
}

async function login(base) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'laborant', password: 'password1' }),
  });
  assert.equal(res.status, 200, 'вход лаборанта');
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function post(base, cookie, path, body) {
  const res = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const dbCall = (base, cookie, desc) => post(base, cookie, '/api/db', desc);
const update = (base, cookie, id, values) => dbCall(base, cookie, { table: 'lab_devices', op: 'update', values, filters: [{ col: 'id', op: 'eq', val: id }] });

test('LIS_TWO_WAY_V1: лаборант включает «Отдавать заказы прибору»; «Последний вопрос» с экрана не пишется', async () => {
  const { db, server, base } = await startServer();
  try {
    db.prepare("INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed) VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1)").run();
    const cookie = await login(base);
    const ok = await update(base, cookie, 1, { orders_out: 1 });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(db.prepare('SELECT orders_out FROM lab_devices WHERE id = 1').get().orders_out, 1);
    const bad = await update(base, cookie, 1, { last_query_note: '{"mode":"ONE"}' });
    assert.notEqual(bad.status, 200);
    assert.equal(db.prepare('SELECT last_query_note FROM lab_devices WHERE id = 1').get().last_query_note, null);
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
});
