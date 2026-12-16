// 304 — CASHBACK_LIMIT_V1: ограничение траты кэшбэка и разметка прежних строк баланса.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { tmpDir } from '../../test-helpers/tmpdir.js';
import { cashbackLeft, walletBalance, outstandingCashback } from '../../services/domain/wallet.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));

function before304() {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig304-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 304)) {
    fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  }
  migrate(db, tmp);
  for (const id of [1, 2, 3, 4, 5]) db.prepare("INSERT INTO patients (id, mrn, full_name) VALUES (?,?,'Проба')").run(id, 'P-' + id);
  db.prepare("INSERT INTO cashback_rules (id, name, percent, active) VALUES (1,'Прежнее',5,1)").run();
  return db;
}
function row(db, pid, kind, amount, refund = null) {
  db.prepare('INSERT INTO ledger_write_token DEFAULT VALUES').run();
  const status = kind === 'spend' ? 'spent' : refund ? 'refunded' : 'received';
  const id = db.prepare('INSERT INTO patient_deposits (patient_id, amount, status, kind, refund_amount) VALUES (?,?,?,?,?)').run(pid, amount, status, kind, refund).lastInsertRowid;
  db.prepare('DELETE FROM ledger_write_token').run();
  return id;
}

test('304: прежнее правило живёт без ограничения; процент и сумма — в своих границах', () => {
  const db = before304();
  migrate(db);
  const r = db.prepare('SELECT * FROM cashback_rules WHERE id = 1').get();
  assert.equal(r.spend_percent, null);
  assert.equal(r.spend_max, null);
  assert.equal(r.percent, 5);
  assert.throws(() => db.prepare('UPDATE cashback_rules SET spend_percent = 150 WHERE id = 1').run(), /Ограничение кэшбэка/);
  assert.throws(() => db.prepare('UPDATE cashback_rules SET spend_max = -1 WHERE id = 1').run(), /Ограничение кэшбэка/);
  assert.throws(() => db.prepare("INSERT INTO cashback_rules (name, percent, spend_percent) VALUES ('x', 1, -5)").run(), /Ограничение кэшбэка/);
  db.prepare('UPDATE cashback_rules SET spend_percent = 30, spend_max = 50000 WHERE id = 1').run();
  db.close();
});

test('304: кэшбэк на балансе после перехода равен прежнему остатку, баланс не меняется', () => {
  const db = before304();
  // 1 — кэшбэк не тратили; 2 — потрачена часть (своих 10 000, кэшбэка 5 000, трата 12 000 → 2 000 кэшбэка);
  // 3 — потрачено всё двумя тратами; 4 — кэшбэка не было; 5 — кэшбэк потрачен, а оплату вернули (долг).
  row(db, 1, 'cashback', 4250);
  row(db, 2, 'deposit', 10000); row(db, 2, 'cashback', 5000); const s2 = row(db, 2, 'spend', 12000);
  row(db, 3, 'deposit', 1000); row(db, 3, 'cashback', 6000); const a3 = row(db, 3, 'spend', 3000); const b3 = row(db, 3, 'spend', 4000);
  row(db, 4, 'deposit', 9000); const s4 = row(db, 4, 'spend', 2000);
  row(db, 5, 'cashback', 5000, 5000); row(db, 5, 'spend', 5000);
  const was = [1, 2, 3, 4, 5].map((p) => walletBalance(db, p));
  const kept = [1, 2, 3, 4, 5].map((p) => Math.min(outstandingCashback(db, p), walletBalance(db, p)));

  migrate(db);

  assert.deepEqual([1, 2, 3, 4, 5].map((p) => walletBalance(db, p)), was);
  assert.deepEqual([1, 2, 3, 4, 5].map((p) => cashbackLeft(db, p)), kept);
  assert.deepEqual(kept, [4250, 3000, 0, 0, 0]);
  const delta = (id) => db.prepare('SELECT cashback_delta d FROM patient_deposits WHERE id = ?').get(id).d;
  assert.equal(delta(s2), -2000);
  assert.equal(delta(b3), -4000, 'новая трата — вся кэшбэком');
  assert.equal(delta(a3), -2000, 'остаток — на прежней');
  assert.equal(delta(s4), null, 'без кэшбэка строка не тронута');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  db.close();
});
