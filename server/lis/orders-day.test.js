// LIS_TWO_WAY_V1 — список дня для прибора без сканера (DAY) и «только новые» (NEW).
import test from 'node:test';
import assert from 'node:assert/strict';
import { dayList } from './orders-day.js';
import { freshDb, bindPanel } from '../test-helpers/lisproxy-clinic.js';

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
function clinic() {
  const db = freshDb();
  db.exec(`
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (1, 'Тестова Анна Сергеевна', 'Тестова', 'Анна', 'Сергеевна', '1990-01-15', 'female'),
      (2, 'Пробный Борис', '', '', '', NULL, 'male');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES
      (10, 1, ${NOW}, 'scheduled'), (11, 2, ${NOW}, 'scheduled'), (12, 1, '2026-01-05', 'arrived'), (13, 2, ${NOW}, 'scheduled');
    INSERT INTO services (id, name, is_lab, specimen) VALUES (1, 'ОАК', 1, 'Кровь'), (2, 'Глюкоза', 1, 'Сыворотка');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (100, 10, 1, 'collected', ${NOW}), (101, 11, 1, 'collected', ${NOW}),
      (102, 12, 1, 'collected', '2026-01-05T08:00:00Z'), (103, 13, 2, 'collected', ${NOW});
  `);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app, orders_out)
              VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1, 'XN-350', 1)`).run();
  bindPanel(db, { id: 1, serviceId: 1, deviceId: 1, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['RBC', 'Эритроциты', 'RBC']] });
  return { db, device: db.prepare('SELECT * FROM lab_devices WHERE id = 1').get() };
}

test('DAY: сегодняшние пробы этого прибора от старой к новой; чужой прибор и вчерашние — нет', () => {
  const { db, device } = clinic();
  const r = dayList(db, device);
  assert.deepEqual(r.samples.map((s) => s.number), ['90000100', '90000101']);
  assert.equal(r.more, false);
  assert.deepEqual(r.samples[0].codes, ['WBC', 'RBC']);
  assert.equal(r.samples[1].patient.full_name, 'Пробный Борис');
  db.close();
});

test('DAY: проба с сохранённым значением не идёт', () => {
  const { db, device } = clinic();
  db.prepare("INSERT INTO lab_results (visit_service_id, value) VALUES (101, '5.1')").run();
  assert.deepEqual(dayList(db, device).samples.map((s) => s.number), ['90000100']);
  db.close();
});

test('NEW: второй раз — пусто; DAY по-прежнему отдаёт всё; учёт старше 7 дней удаляется', () => {
  const { db, device } = clinic();
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode, sent_at) VALUES (1, '90000999', '2026-01-01T00:00:00Z')").run();
  assert.equal(dayList(db, device, { onlyNew: true }).samples.length, 2);
  const again = dayList(db, device, { onlyNew: true });
  assert.deepEqual([again.samples.length, again.reason], [0, 'empty']);
  assert.equal(dayList(db, device).samples.length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lab_device_orders_sent WHERE barcode = '90000999'").get().n, 0);
  db.close();
});

test('предел: max проб и MORE', () => {
  const { db, device } = clinic();
  const r = dayList(db, device, { max: 1 });
  assert.deepEqual([r.samples.length, r.more], [1, true]);
  db.close();
});

test('нет ждущих проб — reason empty', () => {
  const { db, device } = clinic();
  db.prepare("UPDATE visit_services SET status = 'completed'").run();
  assert.deepEqual(dayList(db, device), { samples: [], more: false, reason: 'empty' });
  db.close();
});
