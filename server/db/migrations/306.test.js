// 306 — LAB_PATIENT_BARCODE_V1: какие строки заказа ушли прибору списком дня (line_ids).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { tmpDir } from '../../test-helpers/tmpdir.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));

test('306: строка учёта до миграции остаётся, её строки заказа неизвестны (NULL); новая хранит JSON-список', () => {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig306-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 306)) {
    fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  }
  migrate(db, tmp);
  db.prepare("INSERT INTO lab_devices (id, name, profile) VALUES (1, 'BS-200', 'mindray-bs-200')").run();
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode) VALUES (1, '90000100')").run();
  migrate(db);
  const old = db.prepare('SELECT barcode, line_ids FROM lab_device_orders_sent').get();
  assert.deepEqual({ ...old }, { barcode: '90000100', line_ids: null }, 'прежняя строка — на месте, строки заказа неизвестны');
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode, line_ids) VALUES (1, '90000200', '[200,201]')").run();
  assert.deepEqual(JSON.parse(db.prepare("SELECT line_ids FROM lab_device_orders_sent WHERE barcode = '90000200'").get().line_ids), [200, 201]);
  db.close();
});
