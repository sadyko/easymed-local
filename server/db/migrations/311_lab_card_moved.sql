-- LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25) — ОБЪЕДИНЕНИЕ КАРТ: КАКИЕ СТРОКИ ПРИШЛИ
-- С ДРУГОЙ КАРТЫ, ПО ЧАСАМ СЕРВЕРА.
--
-- Номер дня пациента (LAB_PATIENT_BARCODE_V1) — самая старая строка ПАЦИЕНТА за день, и приём
-- по нему пишет в строки всех его визитов. Объединение карт (rpc/patient-merge.js mergeRows,
-- applyMergeHere — событие соседнего здания) переносит visits.patient_id: строки второй карты
-- входят в день первой. Пробирка, подписанная до объединения номером УДАЛЁННОЙ карты, вела
-- в день оставленной и заполняла её строки (утренний ОАК) кровью другой пробирки; номер
-- оставленной карты — наоборот, строки, пришедшие со второй карты и уже взятые на её
-- пробирку. Владелец: такую пробирку — в «Привязать».
--
-- Поэтому строки визита, сменившего карту, помнят это:
--
--   visit_services.lab_card_moved_at — когда визит строки перешёл к другой карте (patient_id
--       стал другим), по часам сервера. Только у строк, которые БЫЛИ у визита в этот момент:
--       строка, заведённая после объединения, — строка оставленной карты (NULL).
--   visit_services.lab_card_moved_from — прежняя карта (visits.patient_id до перехода).
--   visit_services.lab_card_moved_drawn — 1: строку уже взяли на пробирку прежней карты («Проба
--       взята» — lab_drawn_at или sample_collected_at, или есть строка результата), 0 — нет.
--       Тот же признак «взята», что у мигр. 309 (visits_lab_patient_moved ставит невзятым
--       строкам lab_ready_at), — тем же моментом.
--
-- Новый переход той же строки переписывает все три (важен последний). Пишет только база
-- (триггер); в реестре колонки только для чтения — браузер их не ставит и не снимает.
-- Как их читают приём, рабочий список и список дня — server/lis/ingest.js (LAB_MERGE_TRAY_V1),
-- карточка — public/js/admin/views/lab-tube.js, правило заборов — public/js/shared/lab-draw.js.
--
-- Синхронизация зданий: колонки местные, как lab_ready_at (мигр. 308/309). Журнал (мигр. 084:
-- строки журналят quantity, status, visit_id, service_id) их записи не видит. Объединение,
-- пришедшее от соседа (applyMergeHere), — тот же UPDATE visits, тот же триггер: моментом приёма.
-- Строки до миграции значений не имеют: прежних объединений база не помнит.
ALTER TABLE visit_services ADD COLUMN lab_card_moved_at TEXT;
ALTER TABLE visit_services ADD COLUMN lab_card_moved_from INTEGER;
ALTER TABLE visit_services ADD COLUMN lab_card_moved_drawn INTEGER;

CREATE TRIGGER visits_lab_card_moved AFTER UPDATE OF patient_id ON visits
  WHEN NEW.patient_id IS NOT OLD.patient_id
  BEGIN
    UPDATE visit_services
       SET lab_card_moved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
           lab_card_moved_from = OLD.patient_id,
           lab_card_moved_drawn = CASE WHEN lab_drawn_at IS NULL AND COALESCE(sample_collected_at, '') = ''
                                        AND NOT EXISTS (SELECT 1 FROM lab_results lr WHERE lr.visit_service_id = visit_services.id)
                                       THEN 0 ELSE 1 END
     WHERE visit_id = NEW.id;
  END;
