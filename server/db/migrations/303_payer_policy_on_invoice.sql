-- INSURANCE_POLICY_V1 — страховая программа на счёте плательщика.
--
-- Программа с процентом покрытия (payer_policies, мигр. 012) заводилась в настройках и
-- нигде не действовала. Решение владельца: покрытие 85 % — скидка 15 % для страховой на
-- услуги, которые платит она. Счёт помнит программу и её процент в миг выставления:
-- правка программы потом выставленных счетов не меняет. NULL — счёт без программы (все
-- прежние счета, счета пациентов, «Без программы»).
ALTER TABLE invoices ADD COLUMN payer_policy_id INTEGER REFERENCES payer_policies(id);
ALTER TABLE invoices ADD COLUMN policy_percent REAL;

-- PAYER_BILLS_V1 — страховая платит одним перечислением за много счетов, и касса отмечает
-- их оплаченными вместе. payer_doc — номер платёжного документа (или '') у платежа,
-- поставленного такой отметкой; NULL — обычный платёж. По нему же отметку снимают: обычный
-- платёж эта дверь не трогает.
ALTER TABLE payments ADD COLUMN payer_doc TEXT;

-- Счета плательщиков — малая часть счетов: список кассы ищет только их.
CREATE INDEX IF NOT EXISTS idx_invoices_payer ON invoices(payer_id, status) WHERE payer_id IS NOT NULL;
