// 311 — LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25): строки визита, сменившего карту, помнят это
// по часам сервера (lab_card_moved_at, прежняя карта, взята ли уже на её пробирку).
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
const COLS = ['lab_card_moved_at', 'lab_card_moved_from', 'lab_card_moved_drawn'];

function clinic(db) {
  db.exec(`INSERT INTO patients (id, full_name, uid) VALUES (7, 'Пробный Пётр Тестович', 'u-p-7'), (8, 'Пробный Пётр', 'u-p-8'), (9, 'Тестова Анна', 'u-p-9');
           INSERT INTO visits (id, patient_id, visit_date, status, uid) VALUES (30, 8, '2026-12-25T05:00:00Z', 'arrived', 'u-v-30');
           INSERT INTO services (id, name, is_lab) VALUES (41, 'Общий анализ крови', 1), (46, 'Ретикулоциты', 1), (50, 'Консультация', 0);`);
  return db;
}
const marks = (db, id) => db.prepare(`SELECT ${COLS.join(', ')} FROM visit_services WHERE id = ?`).get(id);

test('311: колонки; строки до миграции — без следа; прежние объединения база не помнит', () => {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig311-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 311)) fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  migrate(db, tmp);
  clinic(db);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, lab_drawn_at) VALUES (101, 30, 41, 'collected', '${PINNED}')`);
  const names = () => db.prepare('PRAGMA table_info(visit_services)').all().map((c) => c.name);
  assert.ok(!COLS.some((c) => names().includes(c)), 'колонки есть до миграции');
  migrate(db);
  assert.ok(COLS.every((c) => names().includes(c)));
  assert.deepEqual(marks(db, 101), { lab_card_moved_at: null, lab_card_moved_from: null, lab_card_moved_drawn: null });
  db.close();
});

test('311: визит перешёл к другой карте — след у строк, которые были у визита: момент сервера, прежняя карта, взята ли; новая строка — без следа; второй переход переписывает', () => {
  const db = openDb(':memory:');
  migrate(db);
  clinic(db);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, lab_drawn_at, sample_collected_at) VALUES
             (101, 30, 41, 'collected', '${PINNED}', '${PINNED}'),   -- «Проба взята»
             (102, 30, 46, 'queued', NULL, NULL),                     -- не взята
             (103, 30, 46, 'resulted', NULL, NULL),                   -- взята по результату
             (104, 30, 50, 'queued', NULL, NULL);                     -- не лабораторная — след тоже (безвреден)
           INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (103, 'Ретикулоциты', '1.5');`);
  const before = db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') AS t").get().t;
  db.exec('UPDATE visits SET patient_id = 7 WHERE id = 30');
  const m = marks(db, 101);
  assert.ok(m.lab_card_moved_at >= before && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(m.lab_card_moved_at), m.lab_card_moved_at);
  assert.deepEqual([101, 102, 103, 104].map((id) => [marks(db, id).lab_card_moved_from, marks(db, id).lab_card_moved_drawn]),
    [[8, 1], [8, 0], [8, 1], [8, 0]]);
  db.exec("INSERT INTO visit_services (id, visit_id, service_id, status) VALUES (105, 30, 41, 'queued')");
  assert.deepEqual(marks(db, 105), { lab_card_moved_at: null, lab_card_moved_from: null, lab_card_moved_drawn: null }, 'строка после перехода — строка новой карты');
  // Правка визита без смены карты — следа не трогает.
  db.exec("UPDATE visits SET notes = 'x', patient_id = 7 WHERE id = 30");
  assert.equal(marks(db, 105).lab_card_moved_at, null);
  // Второй переход (карту 7 влили в 9): важен последний — прежняя карта 7; взята — на тот момент.
  db.exec("UPDATE visit_services SET lab_drawn_at = '" + PINNED + "' WHERE id = 105");
  db.exec('UPDATE visits SET patient_id = 9 WHERE id = 30');
  assert.deepEqual([marks(db, 102).lab_card_moved_from, marks(db, 105).lab_card_moved_from, marks(db, 105).lab_card_moved_drawn], [7, 7, 1]);
  db.close();
});

test('311: след перехода строк журнала синхронизации (мигр. 084) и авторства у строк визита не даёт', () => {
  const db = openDb(':memory:');
  migrate(db);
  clinic(db);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, uid) VALUES (101, 30, 41, 'queued', 'u-vs-101')`);
  const journal = () => db.prepare("SELECT op, cols FROM sync_journal WHERE tbl = 'visit_services' AND uid = 'u-vs-101' ORDER BY rowid").all();
  const authored = () => db.prepare("SELECT col FROM sync_authored WHERE tbl = 'visit_services' AND uid = 'u-vs-101'").all().map((r) => r.col);
  const j0 = journal().length;
  const a0 = authored();
  db.exec('UPDATE visits SET patient_id = 7 WHERE id = 30');
  assert.ok(marks(db, 101).lab_card_moved_at);
  assert.equal(journal().length, j0, 'след перехода попал в журнал строк: ' + JSON.stringify(journal().slice(j0)));
  assert.deepEqual(authored(), a0);
  // Сам переход визита журналится, как прежде (patient_id визита) — это событие объединения.
  assert.ok(db.prepare("SELECT 1 FROM sync_journal WHERE tbl = 'visits' AND uid = 'u-v-30' AND cols LIKE '%patient_id%'").get());
  db.close();
});

test('311: реестр — колонки только для чтения (карточка их читает «*» очереди, браузер не пишет)', () => {
  const vs = REGISTRY.visit_services;
  for (const c of COLS) {
    assert.ok(vs.read.columns.includes(c), c + ' — не в чтении: карточка не узнает строки дубля');
    assert.ok(!vs.write.insert.columns.includes(c) && !vs.write.update.columns.includes(c), c + ' — в записи');
  }
});
