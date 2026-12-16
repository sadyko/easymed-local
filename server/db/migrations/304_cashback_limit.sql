-- CASHBACK_LIMIT_V1 (владелец, 2026-12-16) — СКОЛЬКО КЭШБЭКА МОЖНО ПОТРАТИТЬ.
--
-- У правила кэшбэка — два ограничения траты:
--   spend_percent — не больше стольких процентов счёта;
--   spend_max     — не больше такой суммы за визит.
-- Пусто или 0 — ограничения нет: прежние правила действуют, как действовали.
-- Какое правило у пациента — то же, что и при начислении (cashbackRuleFor).
ALTER TABLE cashback_rules ADD COLUMN spend_percent REAL;
ALTER TABLE cashback_rules ADD COLUMN spend_max REAL;

CREATE TRIGGER cashback_rules_spend_ins
BEFORE INSERT ON cashback_rules
WHEN NEW.spend_percent < 0 OR NEW.spend_percent > 100 OR NEW.spend_max < 0
BEGIN
  SELECT RAISE(ABORT, 'Ограничение кэшбэка: процент счёта — от 0 до 100, сумма за визит — не меньше 0.');
END;

CREATE TRIGGER cashback_rules_spend_upd
BEFORE UPDATE OF spend_percent, spend_max ON cashback_rules
WHEN NEW.spend_percent < 0 OR NEW.spend_percent > 100 OR NEW.spend_max < 0
BEGIN
  SELECT RAISE(ABORT, 'Ограничение кэшбэка: процент счёта — от 0 до 100, сумма за визит — не меньше 0.');
END;

-- Ограничение — только на кэшбэк: свой депозит пациент тратит целиком. Баланс
-- один, поэтому каждая строка помнит, на сколько она изменила кэшбэк на балансе:
--   кэшбэк — плюс (минус откат), трата — минус (сначала тратятся свои деньги),
--   возврат траты на баланс — плюс. Кэшбэк на балансе = сумма cashback_delta.
ALTER TABLE patient_deposits ADD COLUMN cashback_delta REAL;

-- Прежние строки: кэшбэк считался потраченным последним (domain/wallet.js
-- realMoney). Остаток кэшбэка сейчас — не больше баланса; остальное потрачено и
-- раскладывается по тратам от новых к старым.
UPDATE patient_deposits
   SET cashback_delta = ROUND(amount - COALESCE(refund_amount, 0), 2)
 WHERE kind = 'cashback' AND status IN ('received', 'refunded');

WITH w AS (
  SELECT patient_id,
         SUM(CASE WHEN status IN ('received', 'refunded') THEN amount - COALESCE(refund_amount, 0)
                  WHEN status = 'spent' THEN -amount ELSE 0 END) AS bal,
         SUM(COALESCE(cashback_delta, 0)) AS cb
    FROM patient_deposits GROUP BY patient_id
), s AS (
  SELECT d.id, d.amount,
         w.cb - MIN(w.cb, MAX(0, w.bal)) AS gone,
         COALESCE(SUM(d.amount) OVER (PARTITION BY d.patient_id ORDER BY d.id DESC
                                      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer
    FROM patient_deposits d JOIN w ON w.patient_id = d.patient_id
   WHERE d.status = 'spent' AND w.cb > 0
)
UPDATE patient_deposits
   SET cashback_delta = (SELECT -ROUND(MIN(s.amount, s.gone - s.newer), 2) FROM s WHERE s.id = patient_deposits.id)
 WHERE id IN (SELECT id FROM s WHERE gone - newer > 0.004);
