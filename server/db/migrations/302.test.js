// 302 — REFERRAL_CODE_SELF_HEAL_V1: занятый номер источника больше не держит запись.
//
// Клиника, 2026-12-11, 3.30.0: «Сотрудники» → новый врач → «Ошибка сервера». Врач при
// заведении получает свой источник направления (мигр. 122), источник — номер из счётчика
// (мигр. 121), а номер уникален. Счётчик, отставший от занятых номеров, выдавал занятый,
// вставка падала целиком, счётчик откатывался вместе с ней — и так каждый следующий раз.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { tmpDir } from '../../test-helpers/tmpdir.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));

function dbBefore302() {
  const db = openDb(':memory:');
  const tmp = tmpDir('em-mig302-');
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && parseInt(x, 10) < 302)) {
    fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  }
  migrate(db, tmp);
  return db;
}
const liveDb = () => { const db = openDb(':memory:'); migrate(db); return db; };

const source = (db, name, code) => db.prepare('INSERT INTO referral_sources (name, code) VALUES (?, ?)').run(name, code ?? null).lastInsertRowid;
const codeOf = (db, id) => db.prepare('SELECT code FROM referral_sources WHERE id = ?').get(id).code;
const counter = (db) => db.prepare('SELECT next_seq FROM referral_source_counter WHERE id = 1').get();
const setCounter = (db, n) => db.prepare('UPDATE referral_source_counter SET next_seq = ? WHERE id = 1').run(n);
let n = 0;
const doctor = (db, name, role = 'doctor') => db.prepare(
  "INSERT INTO users (username, password_hash, role, full_name) VALUES (?, 'x', ?, ?)").run('u302.' + (++n), role, name).lastInsertRowid;
const sourceOf = (db, userId) => db.prepare('SELECT * FROM referral_sources WHERE doctor_id = ?').get(userId);

test('302: база клиники — до миграции врач не заводится, после неё заводится', () => {
  const db = dbBefore302();
  try {
    for (let i = 0; i < 5; i++) source(db, 'Источник ' + i);
    setCounter(db, 3);
    assert.throws(() => doctor(db, 'Врач Тестов'), /UNIQUE constraint failed: referral_sources\.code/);
    assert.throws(() => doctor(db, 'Врач Тестов'), /UNIQUE/, 'вторая попытка падала так же: счётчик откатывался');
    migrate(db);
    const id = doctor(db, 'Врач Тестов');
    assert.equal(codeOf(db, sourceOf(db, id).id), '0006');
    assert.equal(codeOf(db, source(db, 'Следующий')), '0007', 'дальше номера идут подряд');
  } finally { db.close(); }
});

test('302: счётчик отстал уже после обновления — номер берётся первый свободный', () => {
  const db = liveDb();
  try {
    for (let i = 0; i < 4; i++) source(db, 'Источник ' + i);
    setCounter(db, 1);
    assert.equal(codeOf(db, source(db, 'Новый')), '0005');
    assert.equal(counter(db).next_seq, 6);
  } finally { db.close(); }
});

test('302: номера, загруженные мимо программы, обходятся, а не ломают запись', () => {
  const db = liveDb();
  try {
    source(db, 'Загружен', '0001'); source(db, 'Загружен', '0002'); source(db, 'Загружен', '0004');
    assert.equal(codeOf(db, source(db, 'а')), '0003', 'свободный между занятыми');
    assert.equal(codeOf(db, source(db, 'б')), '0005', 'занятый 0004 пропущен');
  } finally { db.close(); }
});

test('302: чужой вид номера (телефон, буквы, без нулей) счётчик не уводит', () => {
  const db = liveDb();
  try {
    source(db, 'Телефон вместо номера', '998000000000'); source(db, 'Буквы', 'A-1'); source(db, 'Без нулей', '1');
    assert.equal(codeOf(db, source(db, 'Новый')), '0001');
    assert.equal(counter(db).next_seq, 2);
  } finally { db.close(); }
});

test('302: строки счётчика нет — он заводится сам', () => {
  const db = liveDb();
  try {
    source(db, 'Первый'); source(db, 'Второй');
    db.prepare('DELETE FROM referral_source_counter').run();
    assert.equal(codeOf(db, source(db, 'Третий')), '0003');
    assert.equal(codeOf(db, source(db, 'Четвёртый')), '0004');
    assert.equal(counter(db).next_seq, 5);
  } finally { db.close(); }
});

test('302: исправный счётчик работает как прежде — номер удалённого не возвращается, свой номер не перебивается', () => {
  const db = liveDb();
  try {
    const a = source(db, 'Первый'); const b = source(db, 'Второй');
    db.prepare('DELETE FROM referral_sources WHERE id IN (?, ?)').run(a, b);
    assert.equal(codeOf(db, source(db, 'Третий')), '0003');
    assert.equal(codeOf(db, source(db, 'Со своим', '7777')), '7777');
    assert.equal(counter(db).next_seq, 4, 'свой номер счётчик не двигает');
    setCounter(db, 9999); source(db, 'x');
    assert.equal(codeOf(db, source(db, 'y')), '10000');
  } finally { db.close(); }
});

test('302: врач, оставшийся без источника, получает его при обновлении — один раз и со своим состоянием', () => {
  const db = dbBefore302();
  try {
    const kept = doctor(db, 'Врач Прежний');
    db.prepare("UPDATE referral_sources SET reward_mode = 'own', own_percent = 12 WHERE doctor_id = ?").run(kept);
    // Обходной путь клиники: завели медсестрой, потом сменили роль — источника нет.
    const viaNurse = doctor(db, 'Врач Обходной', 'nurse');
    const left = doctor(db, 'Врач Ушедший', 'nurse');
    const nurse = doctor(db, 'Медсестра Тестова', 'nurse');
    db.prepare("UPDATE users SET role = 'doctor' WHERE id IN (?, ?)").run(viaNurse, left);
    db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(left);
    assert.equal(sourceOf(db, viaNurse), undefined);
    migrate(db);
    const src = sourceOf(db, viaNurse);
    assert.equal(src.name, 'Врач Обходной');
    assert.equal(src.active, 1);
    assert.equal(src.category_id, db.prepare('SELECT id FROM referral_source_categories WHERE is_internal = 1').get().id);
    assert.match(src.code, /^\d{4,}$/);
    assert.equal(sourceOf(db, left).active, 0, 'отключённый врач регистратору не предлагается');
    assert.equal(sourceOf(db, nurse), undefined);
    assert.equal(sourceOf(db, kept).own_percent, 12, 'прежний источник и его ставка не тронуты');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM referral_sources WHERE doctor_id = ?').get(kept).n, 1);
  } finally { db.close(); }
});
