// 309 — LAB_LATER_DRAW_V1 (ревью R7, F2, F2b, F2c): строка стала другим заказом или пришла в день
// пациента позже — «назначена» заново, по часам сервера.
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
// Местные часы дня по часам SQLite (date(…, 'localtime') — как day.js localDate): 10:00 и 11:00 сегодня, 10:00 завтра.
const LOCAL = (sec, day = 0) => `strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime', '${day >= 0 ? '+' : ''}${day} days'), '+${sec} seconds', 'utc')`;
const PINNED = '2026-12-24T03:00:00Z';   // закреплённый штамп — чтобы отличить от «сейчас»

function clinic(db) {
  db.exec(`INSERT INTO patients (id, full_name) VALUES (7, 'Пробный Пётр'), (8, 'Пробный Павел');
           INSERT INTO visits (id, patient_id, visit_date, status) VALUES (20, 7, ${LOCAL(36000)}, 'arrived'), (22, 7, ${LOCAL(36000, 1)}, 'scheduled');
           INSERT INTO services (id, name, is_lab) VALUES (41, 'Общий анализ крови', 1), (42, 'Биохимия', 1), (46, 'Ретикулоциты', 1);`);
  return db;
}
function fresh() { const db = openDb(':memory:'); migrate(db); return clinic(db); }
const row = (db, id) => db.prepare('SELECT service_id, status, lab_swapped_at, lab_ready_at, lab_drawn_at FROM visit_services WHERE id = ?').get(id);
// Секунд от «сейчас» базы до значения: штамп сервера — в пределах пары секунд.
const ago = (db, v) => db.prepare(`SELECT CAST(strftime('%s','now') AS INTEGER) - CAST(strftime('%s', ?) AS INTEGER) AS d`).get(v).d;
const fresh2s = (db, v) => v != null && Math.abs(ago(db, v)) <= 2;
const line = (db, id, visit, service, status = 'queued', extra = '', vals = '') =>
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, lab_ready_at${extra}) VALUES (${id}, ${visit}, ${service}, '${status}', '${PINNED}'${vals})`);

test('309: замена услуги — lab_swapped_at всегда, lab_ready_at — только в статусах забора; та же услуга — не замена; значение в том же запросе сохраняется', () => {
  const db = fresh();
  line(db, 101, 20, 42, 'queued');
  db.exec('UPDATE visit_services SET service_id = 46 WHERE id = 101');   // «Заменить услугу»: Биохимия → Ретикулоциты
  let r = row(db, 101);
  assert.ok(fresh2s(db, r.lab_swapped_at), 'замена не поставила lab_swapped_at: ' + r.lab_swapped_at);
  assert.ok(fresh2s(db, r.lab_ready_at), 'строка в работе: новый заказ — «отпущена» в момент замены, а не утренний: ' + r.lab_ready_at);
  // Не оплачена ('added'): «отпущена» поставит оплата (мигр. 308), замена — только свой момент.
  line(db, 102, 20, 42, 'added');
  db.exec('UPDATE visit_services SET service_id = 46 WHERE id = 102');
  r = row(db, 102);
  assert.ok(fresh2s(db, r.lab_swapped_at));
  assert.equal(r.lab_ready_at, PINNED, 'неоплаченная строка — «отпущена» не тронута');
  // Правка без смены услуги (исполнитель, цена; service_id тем же значением) — не замена.
  line(db, 103, 20, 41, 'queued');
  db.exec('UPDATE visit_services SET service_id = 41, unit_price = 10 WHERE id = 103');
  assert.deepEqual([row(db, 103).lab_swapped_at, row(db, 103).lab_ready_at], [null, PINNED]);
  // Вторая замена — новый момент (первый закреплён, чтобы отличить).
  db.exec(`UPDATE visit_services SET lab_swapped_at = '${PINNED}', lab_ready_at = '${PINNED}' WHERE id = 101`);
  db.exec('UPDATE visit_services SET service_id = 41 WHERE id = 101');
  assert.ok(fresh2s(db, row(db, 101).lab_swapped_at) && fresh2s(db, row(db, 101).lab_ready_at), 'вторая замена — без нового штампа');
  // Значения в том же запросе (так пишет только сервер — браузеру колонки не даны) — сохраняются.
  line(db, 104, 20, 42, 'queued');
  db.exec(`UPDATE visit_services SET service_id = 46, lab_swapped_at = '2026-12-24T05:00:00Z', lab_ready_at = '2026-12-24T05:00:01Z' WHERE id = 104`);
  assert.deepEqual([row(db, 104).lab_swapped_at, row(db, 104).lab_ready_at], ['2026-12-24T05:00:00Z', '2026-12-24T05:00:01Z']);
  // Каждый статус забора.
  for (const [i, s] of ['collected', 'in_progress', 'resulted', 'completed'].entries()) {
    line(db, 110 + i, 20, 42, s);
    db.exec(`UPDATE visit_services SET service_id = 46 WHERE id = ${110 + i}`);
    assert.ok(fresh2s(db, row(db, 110 + i).lab_ready_at), s + ': без штампа');
  }
  line(db, 120, 20, 42, 'cancelled');
  db.exec('UPDATE visit_services SET service_id = 46 WHERE id = 120');
  assert.equal(row(db, 120).lab_ready_at, PINNED, 'отменённая — не в работе');
  db.close();
});

test('309: визит сменил МЕСТНЫЙ день — «отпущена» у невзятых строк в статусах забора; время внутри дня — без штампа; взятые и неоплаченные — без штампа', () => {
  const db = fresh();
  line(db, 101, 22, 46, 'queued');                                                   // завтра, оплачена заранее, не взята
  line(db, 102, 22, 41, 'collected', ', sample_collected_at', `, ${NOW}`);           // «Проба взята» (браузер)
  line(db, 103, 22, 41, 'queued', ', lab_drawn_at', `, '2026-12-24T04:00:00Z'`);     // взята по часам сервера
  line(db, 104, 22, 41, 'resulted');                                                 // результат есть
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (104, 'WBC', '7.25')`);
  line(db, 105, 22, 42, 'added');                                                    // не оплачена
  line(db, 106, 20, 42, 'queued');                                                   // другой визит
  // Время внутри того же дня (завтра 10:00 → завтра 11:00) — день пациента прежний.
  db.exec(`UPDATE visits SET visit_date = ${LOCAL(39600, 1)} WHERE id = 22`);
  assert.equal(row(db, 101).lab_ready_at, PINNED, 'перенос времени внутри дня поставил штамп');
  // Пришёл сегодня — визит перенесли на сегодня (calendar.js).
  db.exec(`UPDATE visits SET visit_date = ${LOCAL(39600)} WHERE id = 22`);
  assert.ok(fresh2s(db, row(db, 101).lab_ready_at), 'невзятая строка перенесённого визита — без штампа: ' + row(db, 101).lab_ready_at);
  for (const id of [102, 103, 104, 105, 106]) assert.equal(row(db, id).lab_ready_at, PINNED, 'строка ' + id + ' получила штамп');
  // Обратно на завтра — снова новый день: снова штамп.
  db.exec(`UPDATE visit_services SET lab_ready_at = '${PINNED}' WHERE id = 101`);
  db.exec(`UPDATE visits SET visit_date = ${LOCAL(36000, 1)} WHERE id = 22`);
  assert.ok(fresh2s(db, row(db, 101).lab_ready_at));
  // Правка визита без даты (заметка) — без штампа.
  db.exec(`UPDATE visit_services SET lab_ready_at = '${PINNED}' WHERE id = 101`);
  db.exec(`UPDATE visits SET notes = 'перезвонить' WHERE id = 22`);
  assert.equal(row(db, 101).lab_ready_at, PINNED);
  db.close();
});

test('309: визит перешёл к другой карте (объединение карт) — «отпущена» у невзятых строк; та же карта — без штампа', () => {
  const db = fresh();
  db.exec(`INSERT INTO visits (id, patient_id, visit_date, status) VALUES (30, 8, ${LOCAL(36000)}, 'arrived')`);
  line(db, 101, 30, 46, 'queued');
  line(db, 102, 30, 41, 'collected', ', lab_drawn_at', `, '2026-12-24T04:00:00Z'`);
  db.exec('UPDATE visits SET patient_id = 8 WHERE id = 30');
  assert.equal(row(db, 101).lab_ready_at, PINNED, 'та же карта — не переход');
  db.exec('UPDATE visits SET patient_id = 7 WHERE id = 30');   // patient-merge.js: UPDATE visits SET patient_id = keep
  assert.ok(fresh2s(db, row(db, 101).lab_ready_at), 'строка визита второй карты — без штампа');
  assert.equal(row(db, 102).lab_ready_at, PINNED, 'взятая — не тронута');
  db.close();
});

test('309: штампы триггеров строк журнала синхронизации не дают; замена журналит service_id, перенос визита — свои колонки, как прежде', () => {
  const db = fresh();
  db.exec(`UPDATE visits SET uid = 'u-v-22' WHERE id = 22`);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, uid) VALUES (101, 22, 42, 'queued', 'u-vs-101')`);
  const journal = (tbl, uid) => db.prepare('SELECT op, cols FROM sync_journal WHERE tbl = ? AND uid = ? ORDER BY rowid').all(tbl, uid);
  const vsBefore = journal('visit_services', 'u-vs-101').length;
  const vBefore = journal('visits', 'u-v-22').length;
  db.exec('UPDATE visit_services SET service_id = 46 WHERE id = 101');
  db.exec(`UPDATE visits SET visit_date = ${LOCAL(39600)} WHERE id = 22`);
  db.exec('UPDATE visits SET patient_id = 8 WHERE id = 22');
  assert.ok(row(db, 101).lab_swapped_at && row(db, 101).lab_ready_at, 'триггеры не сработали');
  assert.deepEqual(journal('visit_services', 'u-vs-101').slice(vsBefore).map((j) => j.cols), ['service_id'], 'в журнал строки попало лишнее');
  assert.deepEqual(journal('visits', 'u-v-22').slice(vBefore).map((j) => j.cols), ['visit_date', 'patient_id'], 'журнал визита изменился');
  const authored = db.prepare("SELECT col FROM sync_authored WHERE tbl = 'visit_services' AND uid = 'u-vs-101' ORDER BY col").all().map((r) => r.col);
  assert.ok(!authored.includes('lab_swapped_at') && !authored.includes('lab_ready_at'), JSON.stringify(authored));
  db.close();
});

test('309: строки до миграции — без lab_swapped_at (заполнения задним числом нет); реестр — колонка только для чтения', () => {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig309-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 309)) fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  migrate(db, tmp);
  clinic(db);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, lab_ready_at) VALUES (101, 20, 42, 'queued', '${PINNED}')`);
  db.exec('UPDATE visit_services SET service_id = 46 WHERE id = 101');   // замена ДО миграции — база её не помнит
  migrate(db);
  assert.deepEqual([row(db, 101).lab_swapped_at, row(db, 101).lab_ready_at], [null, PINNED]);
  db.close();
  const vs = REGISTRY.visit_services;
  assert.ok(vs.read.columns.includes('lab_swapped_at'), 'lab_swapped_at — не в чтении: карточка лаборатории его не получит');
  assert.ok(!vs.write.insert.columns.includes('lab_swapped_at') && !vs.write.update.columns.includes('lab_swapped_at'), 'lab_swapped_at — в записи: браузер мог бы прислать свои часы');
  const v = REGISTRY.visits;
  assert.ok(!v.write.update.columns.includes('visit_date') && !v.write.update.columns.includes('patient_id'), 'день и карту визита браузер не пишет — переносы идут через сервер');
});
