// LIS_TWO_WAY_V1 — Easy-Med отвечает на вопрос переадресатора об одной пробе.
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerOrderQuery, findOrdersDevice } from './orders.js';
import { freshDb, bindPanel } from '../test-helpers/lisproxy-clinic.js';
import { dayLabelValue } from '../../public/js/shared/lab-day-label.js';

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
const AT = new Date(2026, 11, 23, 10, 15, 0);
function clinic({ ordersOut = 1 } = {}) {
  const db = freshDb();
  db.exec(`
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (1, 'Тестова Анна Сергеевна', 'Тестова', 'Анна', 'Сергеевна', '1990-01-15', 'female');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES (10, 1, ${NOW}, 'scheduled'), (11, 1, ${NOW}, 'scheduled');
    INSERT INTO services (id, name, is_lab, specimen) VALUES (1, 'ОАК', 1, 'Кровь');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (100, 10, 1, 'collected', ${NOW}), (104, 11, 1, 'added', ${NOW});
  `);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app, orders_out)
              VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1, 'XN-350', ?)`).run(ordersOut);
  bindPanel(db, { id: 1, serviceId: 1, deviceId: 1, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['RBC', 'Эритроциты', 'RBC']] });
  return db;
}
const zqo = (number, { app = 'XN-350', mode = 'ONE' } = {}) => `MSH|^~\\&|${app}|LabPC|EasyMed||20261223101500||ZQO^Z01|Q7|P|2.3.1\rZQO|1|${mode}|${number}\r`;
const segs = (reply) => reply.split('\r').filter(Boolean);
const note = (db) => JSON.parse(db.prepare('SELECT last_query_note FROM lab_devices WHERE id = 1').get().last_query_note);
const lastMsg = (db) => db.prepare('SELECT * FROM lab_device_messages ORDER BY id DESC LIMIT 1').get();

test('этикетка дня: пациент и подтверждённые тесты; записан последний вопрос; журнал без имени', () => {
  const db = clinic();
  const label = dayLabelValue(100);
  const r = answerOrderQuery(db, zqo(label), { peer: '10.0.0.5', now: AT });
  assert.equal(r.code, 'AA');
  assert.equal(r.kind, 'query');
  assert.deepEqual(segs(r.reply).slice(1), ['MSA|AA|Q7', 'ZRS|1|FOUND|1|', `ZPT|1|${label}|Тестова^Анна^Сергеевна|F|19900115|Кровь`, 'ZTS|1|1|WBC', 'ZTS|2|1|RBC']);
  assert.deepEqual(note(db), { mode: 'ONE', number: label, tests: 2, samples: 1, reason: '' });
  assert.ok(db.prepare('SELECT last_query_at FROM lab_devices WHERE id = 1').get().last_query_at);
  const m = lastMsg(db);
  assert.deepEqual([m.kind, m.status, m.device_id, m.sample_id, !!m.resolved_at, m.visit_service_id], ['query', 'unmatched', 1, label, true, null]);
  assert.doesNotMatch(m.detail + m.raw + JSON.stringify(note(db)), /Тестова|Анна/);
  db.close();
});

test('восемь цифр этикетки строки и LAB-: тот же ответ', () => {
  const db = clinic();
  for (const n of ['00000100', 'LAB-000100']) {
    const s = segs(answerOrderQuery(db, zqo(n), { peer: '10.0.0.5', now: AT }).reply);
    assert.equal(s[2], 'ZRS|1|FOUND|1|', n);
    assert.equal(s[3].split('|')[2], n, 'номер — как спросил прибор');
  }
  db.close();
});

test('заказов нет: короткий номер, неоплаченный, чужой номер — с причиной', () => {
  const db = clinic();
  const reason = (n) => segs(answerOrderQuery(db, zqo(n), { peer: '10.0.0.5', now: AT }).reply)[2];
  assert.equal(reason('23'), 'ZRS|1|NONE|0|short_number');
  assert.deepEqual(note(db), { mode: 'ONE', number: '23', tests: 0, samples: 0, reason: 'short_number' });
  assert.equal(reason('00000104'), 'ZRS|1|NONE|0|unpaid');
  assert.equal(reason('ABC-1'), 'ZRS|1|NONE|0|unknown');
  assert.equal(reason(''), 'ZRS|1|NONE|0|unknown');
  db.close();
});

test('выключатель выключен — switched_off, тесты не ищутся; чужой адрес и чужое имя — device_unknown', () => {
  const db = clinic({ ordersOut: 0 });
  assert.equal(segs(answerOrderQuery(db, zqo('00000100'), { peer: '10.0.0.5', now: AT }).reply)[2], 'ZRS|1|NONE|0|switched_off');
  db.prepare('UPDATE lab_devices SET orders_out = 1').run();
  const before = db.prepare('SELECT COUNT(*) AS n FROM lab_devices').get().n;
  assert.equal(segs(answerOrderQuery(db, zqo('00000100'), { peer: '10.0.0.9', now: AT }).reply)[2], 'ZRS|1|NONE|0|device_unknown');
  assert.equal(segs(answerOrderQuery(db, zqo('00000100', { app: 'BS-200' }), { peer: '10.0.0.5', now: AT }).reply)[2], 'ZRS|1|NONE|0|device_unknown');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lab_devices').get().n, before, 'вопрос прибор не заводит');
  db.prepare('UPDATE lab_devices SET added = 0').run();
  assert.equal(segs(answerOrderQuery(db, zqo('00000100'), { peer: '10.0.0.5', now: AT }).reply)[2], 'ZRS|1|NONE|0|device_unknown');
  db.close();
});

test('findOrdersDevice: имя без регистра; единственная строка без имени на адресе; ::ffff:', () => {
  const db = clinic();
  assert.equal(findOrdersDevice(db, { peer: '::ffff:10.0.0.5', app: 'xn-350' }).id, 1);
  db.prepare("UPDATE lab_devices SET sending_app = ''").run();
  assert.equal(findOrdersDevice(db, { peer: '10.0.0.5', app: 'XN-350' }).id, 1);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, host, sending_app) VALUES (2, 'BS', 'mindray-bs-200', '10.0.0.5', '')`).run();
  assert.equal(findOrdersDevice(db, { peer: '10.0.0.5', app: 'XN-350' }), null, 'две строки без имени — не угадываем');
  db.close();
});

test('непонятный вопрос — ответ NONE unknown, без строки прибора', () => {
  const db = clinic();
  const r = answerOrderQuery(db, 'MSH|^~\\&|XN-350|LabPC|||1||ZQO^Z01|Q8|P|2.3.1\rZQO|1|ALL|1\r', { peer: '10.0.0.5', now: AT });
  assert.equal(segs(r.reply)[2], 'ZRS|1|NONE|0|unknown');
  db.close();
});

test('DAY через вопрос: список, «Последний вопрос» — число проб', () => {
  const db = clinic();
  const s = segs(answerOrderQuery(db, zqo('', { mode: 'DAY' }), { peer: '10.0.0.5', now: AT }).reply);
  assert.equal(s[2], 'ZRS|1|FOUND|1|');
  assert.deepEqual(note(db), { mode: 'DAY', number: '', tests: 2, samples: 1, reason: '' });
  db.close();
});
