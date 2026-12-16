// 303 — INSURANCE_POLICY_V1 / PAYER_BILLS_V1: программа на счёте плательщика и отметка оплаты.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { tmpDir } from '../../test-helpers/tmpdir.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));

test('303: прежние счета и платежи не меняются, новые колонки пусты', () => {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig303-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 303)) {
    fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  }
  migrate(db, tmp);
  db.prepare("INSERT INTO patients (id, mrn, full_name) VALUES (1,'P-1','Проба')").run();
  db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (7,'Страховая','insurance',1)").run();
  db.prepare("INSERT INTO invoices (id, invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, payer_id) VALUES (5,'INV-5',1,50000,0,50000,50000,'paid',7)").run();
  db.prepare("INSERT INTO payments (id, invoice_id, amount, method) VALUES (9,5,50000,'transfer')").run();
  const before = db.prepare('SELECT * FROM invoices WHERE id = 5').get();

  migrate(db);

  const inv = db.prepare('SELECT * FROM invoices WHERE id = 5').get();
  assert.equal(inv.payer_policy_id, null);
  assert.equal(inv.policy_percent, null);
  for (const k of Object.keys(before)) assert.deepEqual(inv[k], before[k], k);
  assert.equal(db.prepare('SELECT payer_doc FROM payments WHERE id = 9').get().payer_doc, null, 'прежний платёж — обычный, не отметка');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  db.close();
});

test('303: список счетов плательщика идёт по своему индексу', () => {
  const db = openDb(':memory:');
  migrate(db);
  const plan = db.prepare('EXPLAIN QUERY PLAN SELECT id FROM invoices WHERE payer_id IS NOT NULL AND payer_id = 7').all().map((r) => r.detail).join(' ');
  assert.match(plan, /idx_invoices_payer/);
  db.close();
});
