// 307 — SERVICE_TYPE_GROUP_V1: тип услуги со словом другой группы переводится на тип её группы.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { tmpDir } from '../../test-helpers/tmpdir.js';
import { GROUP_TYPE_WORDS, typeGroupConflict } from '../../../public/js/admin/service-editor-logic.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));

function before307() {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig307-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 307)) {
    fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  }
  migrate(db, tmp);
  return db;
}
const typeId = (db, name) => {
  const hit = db.prepare('SELECT id FROM service_types WHERE name = ?').get(name);
  return hit ? hit.id : Number(db.prepare('INSERT INTO service_types (name) VALUES (?)').run(name).lastInsertRowid);
};
const svc = (db, name, type, tId) => Number(db.prepare(
  'INSERT INTO services (name, type, is_lab, price, type_id) VALUES (?, ?, ?, 1000, ?)').run(name, type, type === 'lab' ? 1 : 0, tId).lastInsertRowid);
const typeOf = (db, id) => db.prepare('SELECT st.name FROM services s LEFT JOIN service_types st ON st.id = s.type_id WHERE s.id = ?').get(id).name;

test('307: анализ с типом «Консультации» / «Процедуры» / «Диагностика» — тип «Лаборатория»; свои слова и верные типы не тронуты', () => {
  const db = before307();
  const t = Object.fromEntries(['Консультации', 'Лаборатория', 'Процедуры', 'Диагностика', 'Хирургия', 'Лучевая диагностика', 'Анализы крови']
    .map((n) => [n, typeId(db, n)]));
  const a = svc(db, 'CA 15-3', 'lab', t['Консультации']);
  const b = svc(db, 'CRP', 'lab', t['Диагностика']);
  const c = svc(db, 'АЛТ', 'lab', t['Процедуры']);
  const x = svc(db, 'Рентген', 'imaging', t['Консультации']);
  const r = svc(db, 'Старый рентген', 'radiology', t['Консультации']);
  const p = svc(db, 'Цистоскопия', 'procedure', t['Хирургия']);
  const keep1 = svc(db, 'ОАК', 'lab', t['Лаборатория']);
  const keep2 = svc(db, 'МРТ', 'imaging', t['Лучевая диагностика']);
  const keep3 = svc(db, 'Ферритин', 'lab', t['Анализы крови']);
  const keep4 = svc(db, 'Без типа', 'lab', null);
  const typesBefore = db.prepare('SELECT id, name FROM service_types ORDER BY id').all();
  migrate(db);
  for (const id of [a, b, c]) assert.equal(typeOf(db, id), 'Лаборатория');
  assert.equal(typeOf(db, x), 'Диагностика');
  assert.equal(typeOf(db, r), 'Диагностика', 'radiology — это диагностика');
  assert.equal(typeOf(db, p), 'Процедуры', 'побочный эффект, названный владельцу');
  assert.equal(typeOf(db, keep1), 'Лаборатория');
  assert.equal(typeOf(db, keep2), 'Лучевая диагностика');
  assert.equal(typeOf(db, keep3), 'Анализы крови');
  assert.equal(typeOf(db, keep4), null);
  assert.deepEqual(db.prepare('SELECT id, name FROM service_types ORDER BY id').all(), typesBefore, 'справочник типов изменился');
  db.close();
});

test('307: типа своей группы нет — услуга не тронута; регистр и пробелы; активный тип первым; повторный запуск ничего не меняет', () => {
  const db = before307();
  db.prepare('UPDATE services SET type_id = NULL').run();   // демо-каталог миграций — без типов
  db.prepare('DELETE FROM service_types').run();             // справочник — только то, что кладёт тест
  const consult = typeId(db, ' консультации ');
  const lab = svc(db, 'АЛТ', 'lab', consult);                 // «Лаборатория» в справочнике нет — оставить как есть
  const proc1 = Number(db.prepare("INSERT INTO service_types (name, active) VALUES ('Процедуры', 0)").run().lastInsertRowid);
  const proc2 = Number(db.prepare("INSERT INTO service_types (name, active) VALUES ('процедура', 1)").run().lastInsertRowid);
  const inj = svc(db, 'Инъекция', 'procedure', consult);
  const surgeryEn = typeId(db, 'Surgery');
  const inj2 = svc(db, 'Перевязка', 'procedure', surgeryEn);
  migrate(db);
  assert.equal(db.prepare('SELECT type_id FROM services WHERE id = ?').get(lab).type_id, consult, 'без типа своей группы — не трогать');
  assert.equal(db.prepare('SELECT type_id FROM services WHERE id = ?').get(inj).type_id, proc2, 'активный тип своей группы — первым');
  assert.equal(db.prepare('SELECT type_id FROM services WHERE id = ?').get(inj2).type_id, proc2, 'латиница через LOWER()');
  assert.ok(proc1 > 0);
  const snap = db.prepare('SELECT id, type_id FROM services ORDER BY id').all();
  db.exec(fs.readFileSync(path.join(DIR, '307_service_type_group_repair.sql'), 'utf8'));
  assert.deepEqual(db.prepare('SELECT id, type_id FROM services ORDER BY id').all(), snap, 'повторный запуск что-то изменил');
  db.close();
});

test('307: слова миграции — те же, что у правила окна услуги (GROUP_TYPE_WORDS)', () => {
  const sql = fs.readFileSync(path.join(DIR, '307_service_type_group_repair.sql'), 'utf8');
  const pairs = [...sql.matchAll(/\('([^']+)', '(consultation|lab|imaging|procedure|other)'\)/g)].map((m) => [m[1], m[2]]);
  for (const [g, words] of Object.entries(GROUP_TYPE_WORDS)) {
    for (const w of words) {
      assert.ok(pairs.some(([pw, pg]) => pg === g && (pw === w || pw === w.toLowerCase())), `слова «${w}» (${g}) нет в миграции`);
      assert.ok(pairs.some(([pw, pg]) => pg === g && pw === w.toLowerCase()), `строчного «${w.toLowerCase()}» (${g}) нет в миграции`);
    }
  }
  for (const [w, g] of pairs) assert.equal(typeGroupConflict(w, g), null, `«${w}» в миграции — не слово группы ${g} по правилу окна`);
});
