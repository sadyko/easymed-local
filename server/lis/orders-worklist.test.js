// LIS_TWO_WAY_V1 — worklistLines говорит причину отказа кодом, называет строки
// заказа и отдаёт ФИО; правила отбора — прежние (ворота, коды прибора).
import test from 'node:test';
import assert from 'node:assert/strict';
import { worklistLines } from './ingest.js';
import { freshDb, bindPanel } from '../test-helpers/lisproxy-clinic.js';
import { dayLabelValue } from '../../public/js/shared/lab-day-label.js';

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
function clinic() {
  const db = freshDb();
  db.exec(`
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (1, 'Тестова Анна Сергеевна', 'Тестова', 'Анна', 'Сергеевна', '1990-01-15', 'female'),
      (2, 'Пробный Борис', '', '', '', NULL, 'male');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES
      (10, 1, ${NOW}, 'scheduled'), (11, 2, ${NOW}, 'scheduled'), (12, 1, '2026-01-05', 'arrived');
    INSERT INTO services (id, name, is_lab, specimen) VALUES
      (1, 'ОАК', 1, 'Кровь'), (2, 'Консультация', 0, '');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (100, 10, 1, 'collected', ${NOW}), (101, 11, 1, 'collected', ${NOW}),
      (102, 12, 1, 'collected', '2026-01-05T08:00:00Z'), (103, 10, 2, 'queued', ${NOW}),
      (104, 11, 1, 'added', ${NOW}), (105, 11, 1, 'cancelled', ${NOW});
  `);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app)
              VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1, 'XN-350')`).run();
  bindPanel(db, { id: 1, serviceId: 1, deviceId: 1, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['RBC', 'Эритроциты', 'RBC'], ['HGB', 'Гемоглобин', 'HGB', 0]] });
  return db;
}

test('нашлось: только подтверждённые коды, ФИО полями, строки заказа', () => {
  const db = clinic();
  const w = worklistLines(db, { deviceId: 1, orderId: 100, bare: true, shown: '00000100' });
  assert.equal(w.ok, true);
  assert.deepEqual(w.codes, ['WBC', 'RBC']);
  assert.deepEqual(w.lineIds, [100]);
  assert.equal(w.patient.last_name, 'Тестова');
  assert.equal(w.patient.first_name, 'Анна');
  assert.equal(w.patient.middle_name, 'Сергеевна');
  assert.equal(w.patient.full_name, 'Тестова Анна Сергеевна');
  assert.equal(w.patient.date_of_birth, '1990-01-15');
  assert.equal(w.specimen, 'Кровь');
  db.close();
});

test('этикетка дня: те же коды, строки дня', () => {
  const db = clinic();
  const label = dayLabelValue(100);
  const w = worklistLines(db, { deviceId: 1, orderId: Number(label), bare: true, shown: label });
  assert.equal(w.ok, true, w.why);
  assert.deepEqual(w.codes, ['WBC', 'RBC']);
  assert.deepEqual(w.lineIds, [100]);
  assert.equal(w.patient.last_name, 'Тестова');
  db.close();
});

test('причины отказа кодом', () => {
  const db = clinic();
  const why = (o) => worklistLines(db, { deviceId: 1, bare: false, ...o }).reason;
  assert.equal(why({ orderId: 999999 }), 'unknown');
  assert.equal(why({ orderId: 103 }), 'not_lab');
  assert.equal(why({ orderId: 104 }), 'unpaid');
  assert.equal(why({ orderId: 105 }), 'cancelled');
  assert.equal(worklistLines(db, { deviceId: 1, orderId: 102, bare: true, shown: '00000102' }).reason, 'stale');
  assert.equal(worklistLines(db, { deviceId: 99, orderId: 100 }).reason, 'device_unknown');
  db.prepare("UPDATE visit_services SET status = 'completed' WHERE id = 101").run();
  assert.equal(why({ orderId: 101 }), 'released');
  db.prepare('UPDATE lab_panel_analytes SET device_code_confirmed = 0').run();
  assert.equal(why({ orderId: 100 }), 'no_codes');
  db.close();
});

test('ok-ответ по-прежнему без reason; why у отказа — прежний текст', () => {
  const db = clinic();
  assert.equal(worklistLines(db, { deviceId: 1, orderId: 100 }).reason, undefined);
  assert.equal(worklistLines(db, { deviceId: 1, orderId: 999999 }).why, 'заказ по номеру пробы не найден');
  db.close();
});

// LAB_PATIENT_BARCODE_V1 — коды по строкам заказа (lineCodes): список дня отдаёт
// только тесты строк, у которых ещё нет значения (orders-day.js). Правила — те же,
// что у codes: подтверждённые коды прибора, без повторов внутри строки; codes —
// прежний ответ, по всем строкам. Ревью P4b: waiting — тесты строки без значения.
test('LAB_PATIENT_BARCODE_V1: lineCodes — коды и материал каждой строки, те же правила, что у codes; codes прежние', () => {
  const db = clinic();
  const line = worklistLines(db, { deviceId: 1, orderId: 100, bare: true, shown: '00000100' });
  assert.deepEqual(line.lineCodes, [{ lineId: 100, codes: ['WBC', 'RBC'], waiting: ['WBC', 'RBC'], specimen: 'Кровь' }]);
  // Второй визит той же пациентки сегодня — ОАК под тем же номером дня.
  db.exec(`INSERT INTO visits (id, patient_id, visit_date, status) VALUES (13, 1, ${NOW}, 'scheduled');
           INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (106, 13, 1, 'collected', ${NOW})`);
  const label = dayLabelValue(100);
  const day = worklistLines(db, { deviceId: 1, orderId: Number(label), bare: true, shown: label });
  assert.equal(day.ok, true, day.why);
  assert.deepEqual(day.codes, ['WBC', 'RBC'], 'codes — один раз на все строки, как прежде');
  assert.deepEqual(day.lineIds, [100, 106]);
  assert.deepEqual(day.lineCodes, [{ lineId: 100, codes: ['WBC', 'RBC'], waiting: ['WBC', 'RBC'], specimen: 'Кровь' }, { lineId: 106, codes: ['WBC', 'RBC'], waiting: ['WBC', 'RBC'], specimen: 'Кровь' }]);
  db.close();
});
