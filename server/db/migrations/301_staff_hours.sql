-- STAFF_HOURS_V1 — «РАБОЧИЕ ЧАСЫ»: ИСКЛЮЧЕНИЯ ГРАФИКА ПО ДАТАМ И ЖУРНАЛ «КТО МЕНЯЛ».
--
-- Владелец (2026-11-30): «вкладка сотрудников и часов работы в разделе пользователей…
-- чтобы админ или любой пользователь (с правом в ролях) мог менять рабочие часы врачей,
-- медсестёр по отделениям». Решения: исключения по датам — да (отпуск, больничный,
-- выходной, другие часы — календарь и запись их уважают); ночные смены — да.
-- Спецификация: docs/specs/2026-11-30-staff-hours-design.md.
--
-- Недельный график остаётся в users.working_hours (мигр. 019). Здесь — то, чего
-- день недели не знает: ДАТЫ. Окно врача на дату считает slot-engine.js dateWindow.
--
-- staff_hours_exceptions — одно исключение на человека и отрезок дат (включительно,
-- местные даты клиники 'YYYY-MM-DD'). hours — день графика в канонической форме
-- (public/js/shared/staff-hours-format.js), только у kind = 'hours'.
--   uid — естественный ключ для канала справочника (главная клиника → филиалы).
--   cancelled_at — МЯГКОЕ удаление: удаления по связи зданий не ездят, а правка
--   строки ездит. Отменённый отпуск обязан «отмениться» и в филиале — значит
--   отмена это UPDATE, а не DELETE.
CREATE TABLE staff_hours_exceptions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  uid          TEXT NOT NULL UNIQUE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('vacation','sick','day_off','hours')),
  date_from    TEXT NOT NULL,
  date_to      TEXT NOT NULL,
  hours        TEXT,
  note         TEXT,
  cancelled_at TEXT,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (date_to >= date_from),
  CHECK ((kind = 'hours') = (hours IS NOT NULL))
);
-- Календарь спрашивает исключения человека, задевающие день и канун (ночная смена накануне).
CREATE INDEX idx_staff_hours_exc_user ON staff_hours_exceptions(user_id, date_from, date_to);

-- staff_hours_log — «Кто менял»: чьи часы (user_id), кто менял (actor_id), что
-- (action: 'week' | 'exception_add' | 'exception_cancel'), было и стало (JSON) и
-- сколько записей оказалось вне новых часов в момент сохранения (impact).
-- Своя таблица здания: связь зданий её не возит (кто менял в главной — видно в главной).
CREATE TABLE staff_hours_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  before     TEXT,
  after      TEXT,
  impact     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_staff_hours_log_user ON staff_hours_log(user_id, created_at);
