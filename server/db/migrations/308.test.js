// 308 — LAB_LATER_DRAW_V1 (ревью R6, D-R6-1, D-R6-2): «Проба взята» и «отпущена в лабораторию» по часам сервера.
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
const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
// Часы браузера лаборатории на 2 минуты отстают — то, что ставил nowIso() («Проба взята»).
const SLOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now','-120 seconds')";

function clinic(db) {
  db.exec(`INSERT INTO patients (id, full_name) VALUES (7, 'Пробный Пётр');
           INSERT INTO visits (id, patient_id, visit_date, status) VALUES (20, 7, ${NOW}, 'arrived');
           INSERT INTO services (id, name, is_lab) VALUES (41, 'Общий анализ крови', 1);`);
  return db;
}
function fresh() { const db = openDb(':memory:'); migrate(db); return clinic(db); }
const row = (db, id) => db.prepare('SELECT status, sample_collected_at, lab_drawn_at, lab_ready_at FROM visit_services WHERE id = ?').get(id);
// Секунд от «сейчас» базы до значения: штамп сервера — в пределах пары секунд.
const ago = (db, v) => db.prepare(`SELECT CAST(strftime('%s','now') AS INTEGER) - CAST(strftime('%s', ?) AS INTEGER) AS d`).get(v).d;
const line = (db, id, status = 'queued', extra = '', vals = '') =>
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status${extra}) VALUES (${id}, 20, 41, '${status}'${vals})`);

test('308: «Проба взята» — lab_drawn_at по часам сервера, не браузера; повторная отметка его не трогает; снятие — снимает, новая — новый штамп', () => {
  const db = fresh();
  line(db, 101);
  assert.equal(row(db, 101).lab_drawn_at, null, 'до забора штампа нет');
  db.exec(`UPDATE visit_services SET status = 'collected', sample_collected_at = ${SLOW} WHERE id = 101`);
  const r = row(db, 101);
  assert.ok(r.lab_drawn_at, 'пусто → заполнено: штамп не поставлен');
  assert.ok(Math.abs(ago(db, r.lab_drawn_at)) <= 2, 'штамп — не «сейчас» сервера: ' + r.lab_drawn_at);
  assert.ok(ago(db, r.sample_collected_at) >= 118, 'время браузера на экране осталось как было');
  // Заполненное → другое заполненное (wsCollect поверх отметки): забор был при первой отметке.
  db.exec(`UPDATE visit_services SET lab_drawn_at = '2026-12-24T03:00:00Z' WHERE id = 101`);   // закрепить, чтобы отличить от «сейчас»
  db.exec(`UPDATE visit_services SET sample_collected_at = ${NOW} WHERE id = 101`);
  assert.equal(row(db, 101).lab_drawn_at, '2026-12-24T03:00:00Z', 'повторная отметка переписала момент забора');
  // «Вернуть на шаг назад»: sample_collected_at снят — снят и штамп.
  db.exec(`UPDATE visit_services SET status = 'queued', sample_collected_at = NULL WHERE id = 101`);
  assert.equal(row(db, 101).lab_drawn_at, null, 'снятая отметка оставила штамп');
  db.exec(`UPDATE visit_services SET sample_collected_at = '' WHERE id = 101`);
  assert.equal(row(db, 101).lab_drawn_at, null, 'пустая строка — не отметка');
  db.exec(`UPDATE visit_services SET status = 'collected', sample_collected_at = ${SLOW} WHERE id = 101`);
  assert.ok(Math.abs(ago(db, row(db, 101).lab_drawn_at)) <= 2, 'новая отметка после снятия — без нового штампа');
  db.close();
});

test('308: строка, вставленная сразу с «Проба взята», — штамп сервера; с самим lab_drawn_at — он сохраняется; без отметки — пусто', () => {
  const db = fresh();
  line(db, 101, 'collected', ', sample_collected_at', `, ${SLOW}`);
  assert.ok(Math.abs(ago(db, row(db, 101).lab_drawn_at)) <= 2);
  line(db, 102, 'collected', ', sample_collected_at, lab_drawn_at', `, ${SLOW}, '2026-12-24T03:30:00Z'`);
  assert.equal(row(db, 102).lab_drawn_at, '2026-12-24T03:30:00Z', 'значение, вставленное сервером, переписано');
  line(db, 103, 'queued');
  assert.equal(row(db, 103).lab_drawn_at, null);
  // Правка с самим значением (так пишет только сервер — браузеру колонка не дана) — сохраняется.
  db.exec(`UPDATE visit_services SET sample_collected_at = ${SLOW}, lab_drawn_at = '2026-12-24T04:00:00Z' WHERE id = 103`);
  assert.equal(row(db, 103).lab_drawn_at, '2026-12-24T04:00:00Z');
  db.close();
});

test('308: «отпущена в лабораторию» — lab_ready_at, когда статус входит в статусы забора; внутри них не меняется; вход заново — заново', () => {
  const db = fresh();
  line(db, 101, 'added');
  assert.equal(row(db, 101).lab_ready_at, null, 'не оплачена — не отпущена');
  db.exec(`UPDATE visit_services SET status = 'queued' WHERE id = 101`);   // оплатили
  const paid = row(db, 101).lab_ready_at;
  assert.ok(paid && Math.abs(ago(db, paid)) <= 2, 'оплата не поставила штамп: ' + paid);
  db.exec(`UPDATE visit_services SET lab_ready_at = '2026-12-24T07:00:00Z' WHERE id = 101`);   // закрепить
  for (const s of ['collected', 'in_progress', 'resulted', 'completed', 'queued']) {
    db.exec(`UPDATE visit_services SET status = '${s}' WHERE id = 101`);
    assert.equal(row(db, 101).lab_ready_at, '2026-12-24T07:00:00Z', 'шаг внутри статусов забора (' + s + ') переписал штамп');
  }
  db.exec(`UPDATE visit_services SET status = 'added' WHERE id = 101`);   // оплату сняли
  assert.equal(row(db, 101).lab_ready_at, '2026-12-24T07:00:00Z', 'выход из статусов забора — штамп прежний (его читают только у строк в работе)');
  db.exec(`UPDATE visit_services SET status = 'queued' WHERE id = 101`);   // оплатили снова
  assert.ok(Math.abs(ago(db, row(db, 101).lab_ready_at)) <= 2, 'вход заново не поставил новый штамп');
  // Отмена и возврат из отмены.
  line(db, 102, 'added');
  db.exec(`UPDATE visit_services SET status = 'cancelled' WHERE id = 102`);
  assert.equal(row(db, 102).lab_ready_at, null, 'отмена — не «отпущена»');
  db.exec(`UPDATE visit_services SET status = 'queued' WHERE id = 102`);
  assert.ok(row(db, 102).lab_ready_at, 'из отмены в работу — отпущена');
  // Вставлена сразу в статусе забора — назначена её created_at, штампа нет.
  line(db, 103, 'queued');
  assert.equal(row(db, 103).lab_ready_at, null);
  // Правка с самим значением — сохраняется.
  line(db, 104, 'added');
  db.exec(`UPDATE visit_services SET status = 'queued', lab_ready_at = '2026-12-24T08:00:00Z' WHERE id = 104`);
  assert.equal(row(db, 104).lab_ready_at, '2026-12-24T08:00:00Z');
  db.close();
});

test('308: штампы триггеров строк журнала синхронизации не дают; статус журналится, как прежде', () => {
  const db = fresh();
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, uid) VALUES (101, 20, 41, 'added', 'u-vs-101')`);
  const journal = () => db.prepare("SELECT op, cols FROM sync_journal WHERE tbl = 'visit_services' AND uid = 'u-vs-101' ORDER BY rowid").all();
  const before = journal().length;
  db.exec(`UPDATE visit_services SET status = 'queued' WHERE id = 101`);
  db.exec(`UPDATE visit_services SET sample_collected_at = ${SLOW} WHERE id = 101`);
  db.exec(`UPDATE visit_services SET sample_collected_at = NULL WHERE id = 101`);
  const added = journal().slice(before);
  assert.deepEqual(added.map((j) => j.cols), ['status'], 'в журнал попало лишнее: ' + JSON.stringify(added));
  const authored = db.prepare("SELECT col FROM sync_authored WHERE tbl = 'visit_services' AND uid = 'u-vs-101' ORDER BY col").all().map((r) => r.col);
  assert.ok(!authored.includes('lab_drawn_at') && !authored.includes('lab_ready_at'), JSON.stringify(authored));
  db.close();
});

test('308: строки до миграции — без штампов (заполнения задним числом нет); реестр — колонки только для чтения', () => {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig308-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 308)) fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  migrate(db, tmp);
  clinic(db);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, sample_collected_at) VALUES (101, 20, 41, 'collected', ${SLOW})`);
  migrate(db);
  assert.deepEqual([row(db, 101).lab_drawn_at, row(db, 101).lab_ready_at], [null, null]);
  db.close();
  const vs = REGISTRY.visit_services;
  for (const c of ['lab_drawn_at', 'lab_ready_at']) {
    assert.ok(vs.read.columns.includes(c), c + ' — не в чтении: карточка лаборатории его не получит');
    assert.ok(!vs.write.insert.columns.includes(c) && !vs.write.update.columns.includes(c), c + ' — в записи: браузер мог бы прислать свои часы');
  }
});
