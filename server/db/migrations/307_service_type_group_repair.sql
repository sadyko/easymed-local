-- SERVICE_TYPE_GROUP_V1 (мигр. 307, 2026-12-24) — ТИП УСЛУГИ НЕ ИЗ ЧУЖОЙ ГРУППЫ
-- (docs/specs/2026-12-24-lab-tube-colors-design.md).
--
-- Группа услуги — одна из пяти (services.type), тип — слово клиники (service_types),
-- и стандартные типы названы как группы. В настройках услуг под группой
-- «Лаборатория» стояли анализы с типами «Консультации», «Диагностика», «Процедуры»
-- (правка руками), а ряд групп окна регистрации, который строится по типам,
-- показывал такой анализ под «Консультациями». Решение владельца: исправить при
-- обновлении и не допускать дальше (окно услуги, service_save и импорт — то же
-- правило, service-editor-logic.js GROUP_TYPE_WORDS).
--
-- Что делает: у услуги, чей тип назван словом ДРУГОЙ группы, тип переводится на тип
-- со словом её группы — если такой тип в справочнике есть (активный первым, затем
-- меньший id). Свои слова клиники («Лучевая диагностика», «Анализы крови») не
-- трогаются; справочник типов не меняется; тип своей группы не создаётся. Владелец
-- знает побочный эффект: процедура с типом «Хирургия» станет «Процедуры».
--
-- Сравнение: SQLite LOWER() не складывает регистр кириллицы — поэтому русские
-- слова перечислены и с заглавной, и строчными; латиница — через LOWER(). Слова —
-- те же, что GROUP_TYPE_WORDS (server/db/migrations/307.test.js сверяет).
-- Повторный запуск ничего не меняет. Данных пациента здесь нет.
WITH words(w, grp) AS (VALUES
  ('Консультация', 'consultation'), ('консультация', 'consultation'),
  ('Консультации', 'consultation'), ('консультации', 'consultation'),
  ('konsultatsiya', 'consultation'), ('konsultatsiyalar', 'consultation'),
  ('consultation', 'consultation'), ('consultations', 'consultation'),
  ('Лаборатория', 'lab'), ('лаборатория', 'lab'),
  ('laboratoriya', 'lab'), ('laboratory', 'lab'),
  ('Диагностика', 'imaging'), ('диагностика', 'imaging'),
  ('diagnostika', 'imaging'), ('diagnostics', 'imaging'),
  ('Процедура', 'procedure'), ('процедура', 'procedure'),
  ('Процедуры', 'procedure'), ('процедуры', 'procedure'),
  ('protsedura', 'procedure'), ('protseduralar', 'procedure'),
  ('procedure', 'procedure'), ('procedures', 'procedure'),
  ('Хирургия', 'other'), ('хирургия', 'other'),
  ('jarrohlik', 'other'), ('surgery', 'other')
),
typegrp AS (
  SELECT st.id, st.active, MIN(wd.grp) AS grp
    FROM service_types st
    JOIN words wd ON TRIM(st.name) = wd.w OR LOWER(TRIM(st.name)) = wd.w
   GROUP BY st.id
),
owntype AS (
  SELECT grp, COALESCE(MIN(CASE WHEN COALESCE(active, 1) <> 0 THEN id END), MIN(id)) AS id
    FROM typegrp
   GROUP BY grp
)
UPDATE services
   SET type_id = (SELECT o.id FROM owntype o
                   WHERE o.grp = CASE services.type WHEN 'radiology' THEN 'imaging' ELSE services.type END)
 WHERE type_id IN (SELECT id FROM typegrp)
   AND (SELECT t.grp FROM typegrp t WHERE t.id = services.type_id)
       <> CASE services.type WHEN 'radiology' THEN 'imaging' ELSE services.type END
   AND EXISTS (SELECT 1 FROM owntype o
                WHERE o.grp = CASE services.type WHEN 'radiology' THEN 'imaging' ELSE services.type END);
