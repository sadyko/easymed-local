// KEY_REPLACEMENT_V1 (2026-12-16) — a new key for an existing clinic: the same
// number, modules, paid date and unlock secret; the current computer keeps
// working until the key is entered, and only then goes dark.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';

import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/vendor-auth.js';
import { createEnrollmentCode, redeemEnrollmentCode } from '../services/enrollment.js';
import { createApp } from '../app.js';
import { listen } from '../test-helpers/listen.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-new-key-'));
test.after(() => { delete process.env.EASYMED_SIGNING_KEY; fs.rmSync(dir, { recursive: true, force: true }); });

async function harness(t) {
  const p = path.join(dir, 'key.pem');
  fs.writeFileSync(p, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
  process.env.EASYMED_SIGNING_KEY = p;
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO vendor_users (username, password_hash, full_name) VALUES (?,?,?)').run('vendor', hashPassword('secret123'), 'Vendor');
  const server = await listen(createApp(db));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/cp/v1`;
  const call = async (method, url, body, cookie) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json(), cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
  };
  const { cookie } = await call('POST', '/auth/login', { username: 'vendor', password: 'secret123' });
  return { db, call, admin: (m, u, b) => call(m, '/admin' + u, b, cookie) };
}
const row = (db, id) => db.prepare('SELECT * FROM clinics WHERE clinic_id = ?').get(id);

test('the clinic stays itself, and its old computer works until the new key is entered', async (t) => {
  const { db, call, admin } = await harness(t);
  const oldToken = redeemEnrollmentCode(db, { code: createEnrollmentCode(db, { clinicId: 'c-1', name: 'Clinic A' }) }).install_token;
  db.prepare("INSERT INTO clinic_modules (clinic_id, module_key) VALUES ('c-1','crm')").run();
  db.prepare("UPDATE clinics SET subscription_until = '2027-06-01' WHERE clinic_id = 'c-1'").run();
  const before = row(db, 'c-1');

  const made = await admin('POST', '/clinics/c-1/new-key');
  assert.equal(made.status, 201);
  assert.match(made.body.enrollment_code, /^EM-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal((await call('POST', '/checkin', { install_token: oldToken })).status, 200, 'a working clinic was cut off by the button alone');

  const detail = (await admin('GET', '/clinics/c-1')).body;
  assert.ok(detail.clinic.key_issued_at, 'the page must show that a key is waiting');
  assert.ok(!JSON.stringify(detail).includes(made.body.enrollment_code), 'the key is shown once and never again');

  const entered = await call('POST', '/enroll', { code: made.body.enrollment_code.toLowerCase() });
  assert.equal(entered.status, 200);
  assert.equal(entered.body.clinic_id, 'c-1');
  assert.equal(entered.body.unlock_secret, before.unlock_secret);
  assert.equal((await call('POST', '/checkin', { install_token: entered.body.install_token })).status, 200);
  assert.equal((await call('POST', '/checkin', { install_token: oldToken })).status, 401, 'two computers share one clinic');

  const after = row(db, 'c-1');
  assert.equal(after.subscription_until, '2027-06-01');
  assert.equal(after.key_issued_at, null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM clinics').get().n, 1, 'no second clinic');
  assert.deepEqual(db.prepare("SELECT module_key FROM clinic_modules WHERE clinic_id = 'c-1'").all(), [{ module_key: 'crm' }]);
  assert.equal((await call('POST', '/enroll', { code: made.body.enrollment_code })).status, 400, 'the key works once');
});

test('a second key cancels the first; a clinic that never started gets a fresh one too', async (t) => {
  const { db, call, admin } = await harness(t);
  const first = createEnrollmentCode(db, { clinicId: 'c-1', name: 'Clinic A' });
  const a = (await admin('POST', '/clinics/c-1/new-key')).body.enrollment_code;
  const b = (await admin('POST', '/clinics/c-1/new-key')).body.enrollment_code;
  for (const dead of [first, a]) assert.equal((await call('POST', '/enroll', { code: dead })).status, 400);
  assert.equal((await call('POST', '/enroll', { code: b })).status, 200);
});

test('refused for an unknown clinic, a retired one and a branch — nothing changes', async (t) => {
  const { db, admin } = await harness(t);
  for (const id of ['c-1', 'c-2', 'c-2-b1']) redeemEnrollmentCode(db, { code: createEnrollmentCode(db, { clinicId: id, name: id }) });
  db.prepare("UPDATE clinics SET active = 0 WHERE clinic_id = 'c-1'").run();
  db.prepare("UPDATE clinics SET parent_clinic_id = 'c-2' WHERE clinic_id = 'c-2-b1'").run();
  assert.equal((await admin('POST', '/clinics/c-9/new-key')).status, 404);
  const retired = await admin('POST', '/clinics/c-1/new-key');
  assert.equal(retired.status, 409);
  assert.match(retired.body.error.message, /retired/);
  const branch = await admin('POST', '/clinics/c-2-b1/new-key');
  assert.equal(branch.status, 409);
  assert.match(branch.body.error.message, /main clinic/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM clinics WHERE enrollment_code IS NOT NULL OR key_issued_at IS NOT NULL').get().n, 0);
});

test('a failed signing leaves the key usable and the old computer working', async (t) => {
  const { db, call, admin } = await harness(t);
  const oldToken = redeemEnrollmentCode(db, { code: createEnrollmentCode(db, { clinicId: 'c-1', name: 'A' }) }).install_token;
  const { enrollment_code: code } = (await admin('POST', '/clinics/c-1/new-key')).body;
  assert.throws(() => redeemEnrollmentCode(db, { code }, { beforeCommit: () => { throw new Error('no key'); } }));
  assert.equal(row(db, 'c-1').install_token, oldToken);
  assert.equal((await call('POST', '/enroll', { code })).status, 200);
});
