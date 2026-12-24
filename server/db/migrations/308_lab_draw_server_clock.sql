-- LAB_LATER_DRAW_V1 (ревью R6, решения владельца D-R6-1 и D-R6-2, 2026-12-24) — МОМЕНТЫ
-- ПОЗДНЕГО ЗАБОРА ПО ЧАСАМ СЕРВЕРА.
--
-- Правило позднего забора (public/js/shared/lab-draw.js) сравнивает моменты: когда строку
-- назначили и когда пробирку её прибора взяли. Ревью R6 нашло два способа, которыми эти
-- моменты врут:
--
--   1. ДВЕ ПАРЫ ЧАСОВ. «Проба взята» (sample_collected_at) ставил БРАУЗЕР лаборатории
--      (laboratory.js nowIso — «Проба взята», «Собрать образец»), а created_at строки и
--      lab_results.created_at — СЕРВЕР. ПК лаборатории отстаёт на 2 минуты — и каждая строка
--      «назначена после забора»: пробирка номера дня не кормила ничего и шла в лоток; отметка
--      между двумя созданиями молча теряла анализ («не использованы»).
--   2. ОПЛАЧЕНО ДНЁМ. Строку завели в 08:00 и не оплатили ('added'), пробирку её прибора взяли
--      в 08:30, оплатили в 12:00: по created_at она была «до забора» и делила номер дня с
--      утренней пробиркой — дневная пробирка писала в утренний ОАК.
--
-- Поэтому два момента ставит БАЗА, своими часами (strftime 'now' — те же часы, что у
-- created_at):
--
--   visit_services.lab_drawn_at — «Проба взята» по часам сервера: ставится, когда
--       sample_collected_at из пустого становится заполненным (и у строки, вставленной сразу
--       с ним); снимается, когда sample_collected_at снят («Вернуть на шаг назад»). Повторная
--       отметка поверх заполненного (заполненное → другое заполненное) его не трогает: забор
--       был при первой отметке. sample_collected_at браузера остаётся как был — это время на
--       экране и на этикетке.
--   visit_services.lab_ready_at — «отпущена в лабораторию»: ставится, когда статус ВХОДИТ в
--       статусы забора (queued, collected, in_progress, resulted, completed — lab-tube.js
--       DRAW_STATUSES) из статуса вне их ('added' — не оплачена, ждёт кассы; 'cancelled';
--       пусто). Вход заново (оплату сняли и оплатили снова) ставит его заново. Строка,
--       вставленная сразу в статусе забора, его не получает: назначена — её created_at.
--
-- Строка, которую вставили или правят С САМИМ значением (lab_drawn_at / lab_ready_at в том же
-- запросе), его сохраняет — как goods_vat_rate (мигр. 224). Писать их может только сервер:
-- в реестре (schema-registry.js) обе колонки — только чтение, браузер их не шлёт.
--
-- Строки до этой миграции значений не имеют (NULL): у них lab-draw.js берёт, как прежде,
-- sample_collected_at и created_at. Заполнения задним числом нет — прежние отметки браузера
-- часами сервера не станут.
--
-- МЕЖДУ ЗДАНИЯМИ (branch-sync/journal.js SHIPPED). Колонки местные и не ездят:
-- sample_collected_at у visit_services не ездит вовсе (lab_drawn_at — только этого здания),
-- а status ездит — его вход в статусы забора, приехавший от соседа, ставит lab_ready_at
-- временем ПРИЁМА (как и created_at приехавшей строки — время приёма). Журнал синхронизации
-- (мигр. 084, visit_services_journal_upd) пишет только quantity, status, visit_id и
-- service_id: запись этих колонок триггерами строк журнала не даёт.
ALTER TABLE visit_services ADD COLUMN lab_drawn_at TEXT;
ALTER TABLE visit_services ADD COLUMN lab_ready_at TEXT;

CREATE TRIGGER visit_services_lab_drawn_ins AFTER INSERT ON visit_services
  WHEN COALESCE(NEW.sample_collected_at, '') <> '' AND NEW.lab_drawn_at IS NULL
  BEGIN
    UPDATE visit_services SET lab_drawn_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = NEW.id;
  END;

CREATE TRIGGER visit_services_lab_drawn_set AFTER UPDATE OF sample_collected_at ON visit_services
  WHEN COALESCE(OLD.sample_collected_at, '') = '' AND COALESCE(NEW.sample_collected_at, '') <> ''
   AND NEW.lab_drawn_at IS OLD.lab_drawn_at
  BEGIN
    UPDATE visit_services SET lab_drawn_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = NEW.id;
  END;

CREATE TRIGGER visit_services_lab_drawn_clear AFTER UPDATE OF sample_collected_at ON visit_services
  WHEN COALESCE(NEW.sample_collected_at, '') = '' AND NEW.lab_drawn_at IS NOT NULL
  BEGIN
    UPDATE visit_services SET lab_drawn_at = NULL WHERE id = NEW.id;
  END;

CREATE TRIGGER visit_services_lab_ready AFTER UPDATE OF status ON visit_services
  WHEN NEW.status IN ('queued', 'collected', 'in_progress', 'resulted', 'completed')
   AND COALESCE(OLD.status, '') NOT IN ('queued', 'collected', 'in_progress', 'resulted', 'completed')
   AND NEW.lab_ready_at IS OLD.lab_ready_at
  BEGIN
    UPDATE visit_services SET lab_ready_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = NEW.id;
  END;
