-- REFERRAL_CODE_SELF_HEAL_V1 — занятый номер источника больше не держит запись.
--
-- Клиника (2026-12-11): «Сотрудники» → новый врач → «Ошибка сервера», и так каждый
-- раз. Врач при заведении получает свой источник направления (мигр. 122), источник —
-- номер из счётчика (мигр. 121), а номер уникален. Если счётчик отстал от занятых
-- номеров, триггер выдаёт ЗАНЯТЫЙ: вставка сотрудника падает целиком, вместе с ней
-- откатывается и сам счётчик — значит, следующая попытка упрётся в тот же номер, и
-- клиника не заведёт ни одного врача, пока базу не поправят руками.
--
-- Программа сама счётчик не сбивает (code закрыт для записи через /api/db), но базу
-- правят и мимо неё: загрузка списка, перенос из старой системы. Номер источника —
-- удобство, и он не вправе мешать завести врача или принять ростер главной клиники в
-- филиале (branch-sync вставляет врачей этим же путём).
--
-- Поэтому триггер теперь сначала приводит счётчик в порядок, потом выдаёт номер:
--   1) строки счётчика нет — заводит её;
--   2) следующий номер занят — переходит к первому свободному после него;
--   3) дальше как прежде: номер выдан, счётчик на один вперёд.
-- Исправный счётчик первые два шага не замечает: номер удалённого источника, как и
-- раньше, никому не возвращается.
--
-- Шаг 2 читается так: занятые номера от next_seq идут подряд, и первый из них, за
-- которым пусто, — конец этого ряда. Сравниваются только номера нашего вида (0007,
-- 10000): буквы и «7» без нулей с выданным номером совпасть не могут. WITH внутри
-- триггера SQLite не разрешает — отсюда подзапрос.
DROP TRIGGER IF EXISTS referral_sources_assign_code;

CREATE TRIGGER referral_sources_assign_code
AFTER INSERT ON referral_sources
FOR EACH ROW WHEN NEW.code IS NULL OR NEW.code = ''
BEGIN
  INSERT INTO referral_source_counter (id, next_seq)
  SELECT 1, 1 WHERE NOT EXISTS (SELECT 1 FROM referral_source_counter WHERE id = 1);

  UPDATE referral_source_counter
     SET next_seq = (
       SELECT MIN(CAST(r.code AS INTEGER)) + 1
         FROM referral_sources r
        WHERE r.code = printf('%04d', CAST(r.code AS INTEGER))
          AND CAST(r.code AS INTEGER) >= referral_source_counter.next_seq
          AND NOT EXISTS (SELECT 1 FROM referral_sources f
                           WHERE f.code = printf('%04d', CAST(r.code AS INTEGER) + 1)))
   WHERE id = 1
     AND EXISTS (SELECT 1 FROM referral_sources t
                  WHERE t.code = printf('%04d', referral_source_counter.next_seq));

  UPDATE referral_sources
     SET code = printf('%04d', (SELECT next_seq FROM referral_source_counter WHERE id = 1))
   WHERE id = NEW.id;
  UPDATE referral_source_counter SET next_seq = next_seq + 1 WHERE id = 1;
END;

-- Врачи, оставшиеся без источника: их обошли, заведя медсестрой и сменив роль, —
-- триггер мигр. 122 смотрит только на вставку. Без источника врача нет в списке «кто
-- направил». Тем же запросом, что в мигр. 122; номера раздаёт уже новый триггер.
INSERT INTO referral_sources (name, first_name, doctor_id, category_id, active)
SELECT COALESCE(NULLIF(TRIM(u.full_name), ''), u.username),
       COALESCE(NULLIF(TRIM(u.full_name), ''), u.username),
       u.id,
       (SELECT id FROM referral_source_categories WHERE is_internal = 1 ORDER BY id LIMIT 1),
       u.is_active
  FROM users u
 WHERE u.role = 'doctor'
   AND NOT EXISTS (SELECT 1 FROM referral_sources rs WHERE rs.doctor_id = u.id)
 ORDER BY u.id;
