// 310 — LAB_RERUN_V1 (решение владельца 2026-12-25): отметка «Повторить анализ» по часам сервера.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { tmpDir } from '../../test-helpers/tmpdir.js';
import { REGISTRY } from '../schema-registry.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PINNED = '2026-12-24T03:00:00Z';

function clinic(db) {
  db.exec(`INSERT INTO patients (id, full_name) VALUES (7, 'Пробный Пётр');
           INSERT INTO visits (id, patient_id, visit_date, status, uid) VALUES (20, 7, '2026-12-25T05:00:00Z', 'arrived', 'u-v-20');
           INSERT INTO services (id, name, is_lab) VALUES (41, 'Общий анализ крови', 1);`);
  return db;
}

test('310: колонка lab_rerun_at; строки до миграции — без отметки; прочие отметки лаборатории не тронуты', () => {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig310-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 310)) fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  migrate(db, tmp);
  clinic(db);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, lab_ready_at, lab_drawn_at) VALUES (101, 20, 41, 'resulted', '${PINNED}', '${PINNED}')`);
  assert.ok(!db.prepare('PRAGMA table_info(visit_services)').all().some((c) => c.name === 'lab_rerun_at'), 'колонка есть до миграции');
  migrate(db);
  const row = db.prepare('SELECT lab_rerun_at, lab_ready_at, lab_drawn_at, status FROM visit_services WHERE id = 101').get();
  assert.deepEqual(row, { lab_rerun_at: null, lab_ready_at: PINNED, lab_drawn_at: PINNED, status: 'resulted' });
  db.close();
});

test('310: отметка и её снятие строк журнала синхронизации (мигр. 084) и авторства не дают', () => {
  const db = openDb(':memory:');
  migrate(db);
  clinic(db);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, uid, lab_ready_at) VALUES (101, 20, 41, 'resulted', 'u-vs-101', '${PINNED}')`);
  const journal = () => db.prepare("SELECT op, cols FROM sync_journal WHERE tbl = 'visit_services' AND uid = 'u-vs-101' ORDER BY rowid").all();
  const authored = () => db.prepare("SELECT col FROM sync_authored WHERE tbl = 'visit_services' AND uid = 'u-vs-101'").all().map((r) => r.col);
  const before = journal().length;
  const authoredBefore = authored();
  db.exec("UPDATE visit_services SET lab_rerun_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = 101");
  assert.ok(db.prepare('SELECT lab_rerun_at FROM visit_services WHERE id = 101').get().lab_rerun_at);
  db.exec('UPDATE visit_services SET lab_rerun_at = NULL WHERE id = 101');
  assert.equal(journal().length, before, 'отметка повтора попала в журнал синхронизации: ' + JSON.stringify(journal().slice(before)));
  assert.deepEqual(authored(), authoredBefore);
  assert.equal(db.prepare('SELECT lab_ready_at FROM visit_services WHERE id = 101').get().lab_ready_at, PINNED, 'триггер «отпущена» сработал на отметку');
  db.close();
});

test('310: реестр — колонка только для чтения (часы браузера отметку не ставят)', () => {
  const vs = REGISTRY.visit_services;
  assert.ok(vs.read.columns.includes('lab_rerun_at'), 'lab_rerun_at — не в чтении: кнопка лаборатории его не получит');
  assert.ok(!vs.write.insert.columns.includes('lab_rerun_at') && !vs.write.update.columns.includes('lab_rerun_at'), 'lab_rerun_at — в записи');
});
