-- LAB_LATER_DRAW_V1 (ревью R7, находки F2, F2b, F2c, 2026-12-25) — СТРОКА СТАЛА ДРУГИМ
-- ЗАКАЗОМ ИЛИ ПРИШЛА В ДЕНЬ ПАЦИЕНТА ПОЗЖЕ — НАЗНАЧЕНА ЗАНОВО, ПО ЧАСАМ СЕРВЕРА.
--
-- Правило позднего забора (public/js/shared/lab-draw.js) считает строку «назначенной» по
-- created_at и lab_ready_at (мигр. 308: статус вошёл в статусы забора). Ревью R7 нашло, как
-- строка получает НОВЫЙ заказ, а эти моменты остаются утренними:
--
--   1. «ЗАМЕНИТЬ УСЛУГУ» (F2, F2b). Касса переписывает service_id строки на месте
--      (rpc/billing.js: cashier_line_swap_paid — оплаченный счёт; change_unpaid_service и
--      cashier_line_change_service — неоплаченная строка, и отпущенная в лабораторию тоже).
--      Утром «Биохимия» оплачена, ОАК взят и прогнан; днём «Биохимию» меняют на «Ретикулоциты»
--      (BC-780) — статус не выходил из статусов забора, триггер мигр. 308 молчит, и строка
--      «назначена утром», до забора: дневная пробирка RET шла с номером дня, и какая из двух
--      пробирок прогнана первой, та писала в заказ другой.
--   2. ВИЗИТ ПЕРЕНЕСЛИ НА ДРУГОЙ ДЕНЬ (F2c). Запись на завтра, «Ретикулоциты» оплачены заранее;
--      пациент пришёл сегодня, после утреннего забора ОАК, и визит перенесли на сегодня
--      (rpc/calendar.js — UPDATE visits SET visit_date). created_at строки — два дня назад:
--      «до забора», и снова номер дня утренней пробирки.
--   3. ОБЪЕДИНЕНИЕ КАРТ (тот же класс). rpc/patient-merge.js переносит visits.patient_id —
--      строки визита второй карты входят в день пациента первой, уже после её утреннего забора.
--
-- Поэтому:
--
--   visit_services.lab_swapped_at — когда строке ЗАМЕНИЛИ УСЛУГУ (service_id стал другим), по
--       часам сервера. Правило берёт его двояко (lab-draw.js): (а) назначена — не раньше замены;
--       (б) момент забора строки — только не раньше замены: «Проба взята» и результат до неё —
--       забор ПРЕЖНЕГО анализа, другой пробирки, и своим ограничением новому анализу он не
--       служит (иначе строка, взятая утром прежним анализом, осталась бы в утренней группе —
--       со старым номером). Своя этикетка — безвредна; общий номер — нет.
--   lab_ready_at (мигр. 308) — ставится и здесь, «сейчас» сервера:
--       • при замене услуги строки, которая В статусах забора (queued, collected, in_progress,
--         resulted, completed — lab-tube.js DRAW_STATUSES): новый заказ — в момент замены.
--         Строка 'added' (не оплачена) его не получает: его поставит оплата (мигр. 308);
--       • когда у визита меняется МЕСТНЫЙ день (date(visit_date, 'localtime') — то же
--         выражение, что day.js localDate) — у его строк в статусах забора, ещё не взятых: нет
--         lab_drawn_at, нет sample_collected_at, нет ни одной строки результата. Перенос
--         времени внутри того же дня — не штамп: день пациента прежний;
--       • когда визит переходит к другой карте (patient_id стал другим) — у тех же строк.
--       Взятые строки не трогаются: их счёт ограничен их же забором (lab-draw.js — раньшее из
--       «назначена» и «взята сама»), и новый «назначена» его не сдвинул бы.
--
-- Строка, которую правят С САМИМ значением (lab_swapped_at / lab_ready_at в том же запросе),
-- его сохраняет — как в мигр. 308. Писать их может только сервер: в реестре
-- (schema-registry.js) lab_swapped_at — только чтение, как lab_drawn_at и lab_ready_at.
--
-- Строки до этой миграции значений не имеют (lab_swapped_at NULL): прежних замен база не
-- помнит, заполнения задним числом нет.
--
-- МЕЖДУ ЗДАНИЯМИ (branch-sync/journal.js SHIPPED). lab_swapped_at и lab_ready_at местные и не
-- ездят. visit_services.service_id правкой не ездит вовсе (замена услуги в одном здании соседу
-- не видна — прежний предел), visits.visit_date ездит: перенос, приехавший от соседа, ставит
-- lab_ready_at временем ПРИЁМА (как и вход статуса в мигр. 308). visits.patient_id правкой не
-- ездит. Журнал синхронизации (мигр. 084, visit_services_journal_upd) пишет только quantity,
-- status, visit_id и service_id: запись этих колонок триггерами строк журнала не даёт (сама
-- замена service_id журналится, как прежде).
ALTER TABLE visit_services ADD COLUMN lab_swapped_at TEXT;

CREATE TRIGGER visit_services_lab_swapped AFTER UPDATE OF service_id ON visit_services
  WHEN NEW.service_id IS NOT OLD.service_id
  BEGIN
    UPDATE visit_services
       SET lab_swapped_at = CASE WHEN NEW.lab_swapped_at IS OLD.lab_swapped_at
                                 THEN strftime('%Y-%m-%dT%H:%M:%SZ','now') ELSE lab_swapped_at END,
           lab_ready_at = CASE WHEN NEW.status IN ('queued', 'collected', 'in_progress', 'resulted', 'completed')
                                AND NEW.lab_ready_at IS OLD.lab_ready_at
                               THEN strftime('%Y-%m-%dT%H:%M:%SZ','now') ELSE lab_ready_at END
     WHERE id = NEW.id;
  END;

CREATE TRIGGER visits_lab_day_moved AFTER UPDATE OF visit_date ON visits
  WHEN date(NEW.visit_date, 'localtime') IS NOT date(OLD.visit_date, 'localtime')
  BEGIN
    UPDATE visit_services SET lab_ready_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
     WHERE visit_id = NEW.id
       AND status IN ('queued', 'collected', 'in_progress', 'resulted', 'completed')
       AND lab_drawn_at IS NULL AND COALESCE(sample_collected_at, '') = ''
       AND NOT EXISTS (SELECT 1 FROM lab_results lr WHERE lr.visit_service_id = visit_services.id);
  END;

CREATE TRIGGER visits_lab_patient_moved AFTER UPDATE OF patient_id ON visits
  WHEN NEW.patient_id IS NOT OLD.patient_id
  BEGIN
    UPDATE visit_services SET lab_ready_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
     WHERE visit_id = NEW.id
       AND status IN ('queued', 'collected', 'in_progress', 'resulted', 'completed')
       AND lab_drawn_at IS NULL AND COALESCE(sample_collected_at, '') = ''
       AND NOT EXISTS (SELECT 1 FROM lab_results lr WHERE lr.visit_service_id = visit_services.id);
  END;
