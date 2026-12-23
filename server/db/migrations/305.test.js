// 305 — LIS_TWO_WAY_V1: «Отдавать заказы прибору», последний вопрос прибора, учёт списка дня.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

test('305: у прежних приборов заказы выключены, вопроса не было; выключатель — только 0 или 1', () => {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO lab_devices (id, name, profile) VALUES (1, 'XN-350', 'sysmex-xn-350')").run();
  const d = db.prepare('SELECT orders_out, last_query_at, last_query_note FROM lab_devices WHERE id = 1').get();
  assert.deepEqual({ ...d }, { orders_out: 0, last_query_at: null, last_query_note: null });
  assert.throws(() => db.prepare('UPDATE lab_devices SET orders_out = 2 WHERE id = 1').run(), /CHECK/);
  db.prepare('UPDATE lab_devices SET orders_out = 1 WHERE id = 1').run();
  db.close();
});

test('305: учёт отданных списком проб уходит вместе с прибором', () => {
  const db = openDb(':memory:');
  migrate(db);
  db.pragma('foreign_keys = ON');
  db.prepare("INSERT INTO lab_devices (id, name, profile) VALUES (1, 'XN-350', 'sysmex-xn-350')").run();
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode) VALUES (1, '90000100')").run();
  const row = db.prepare('SELECT * FROM lab_device_orders_sent').get();
  assert.match(row.sent_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  db.prepare('DELETE FROM lab_devices WHERE id = 1').run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lab_device_orders_sent').get().n, 0);
  db.close();
});
