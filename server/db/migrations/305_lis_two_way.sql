-- LIS_TWO_WAY_V1 (владелец, 2026-12-23) — ПРИБОР СПРАШИВАЕТ О ПРОБИРКЕ, EASY-MED ОТВЕЧАЕТ
-- (docs/specs/2026-12-23-lis-two-way-design.md, раздел 2.6).
--
-- orders_out — «Отдавать заказы прибору»: выключено у всех, включает человек,
-- по одному прибору. last_query_at / last_query_note — последний вопрос прибора:
-- время и что ответили, БЕЗ имени пациента (JSON: вид, номер, сколько тестов
-- или проб, причина). Пишет только сервер (server/lis/orders.js).
ALTER TABLE lab_devices ADD COLUMN orders_out INTEGER NOT NULL DEFAULT 0 CHECK (orders_out IN (0, 1));
ALTER TABLE lab_devices ADD COLUMN last_query_at TEXT;
ALTER TABLE lab_devices ADD COLUMN last_query_note TEXT;

-- Список дня «только новые» (NEW): какие пробы уже отданы этому прибору
-- списком. Записи старше 7 дней сервер удаляет при каждой записи.
CREATE TABLE lab_device_orders_sent (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id  INTEGER NOT NULL REFERENCES lab_devices(id) ON DELETE CASCADE,
  barcode    TEXT NOT NULL,
  sent_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_lab_device_orders_sent ON lab_device_orders_sent(device_id, barcode);
