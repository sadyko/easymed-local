# STAFF_HOURS_V1 — «Рабочие часы»: one screen for every employee's week, exceptions by date, night shifts, and a permission to change them

Date: 2026-11-30. Branch: `feat/staff-hours` (from main 8c520818, v3.29.1). Migration 301.

## Owner request

> we need to add a tab of the users and hours of working in the users section. fix the ui and make it useful, so admin or any user (setup roles too) can change the working hours of the doctors, nurses, across the departments.

Owner decisions (2026-11-30, all four recommended options + night shifts):

1. **Exceptions by date — yes.** Vacation, sick leave, a single day off, other hours on a date. The calendar and booking respect them.
2. **Who edits — role permission + heads.** New «Рабочие часы» permission in «Настройки → Роли» (Просмотр / Изменение), any role. A department head edits hours and exceptions of their own department without the permission.
3. **Bookings outside new hours — warn and list.** Saving is allowed; bookings stay for the registrar to move.
4. **Staff shown — everyone**, grouped by department.
5. **Night shifts — yes.** A day can run past midnight («20:00–08:00 (ночь)», «Сутки»).

## Facts (code as of 8c520818)

- `users.working_hours` (TEXT JSON, mig 019) — weekly template keyed `mon…sun`. Two writers, two shapes:
  employee card (`views/employee-editor.js`) writes `{enabled, from, to, lunchEnabled, lunchFrom, lunchTo}`; list screen (`views/employees.js`, `week-hours.js weekHoursGrid`) writes `{on, from, to}` without lunch. `slot-engine.js dayIsOn` reads both.
- Hours are changed only one person at a time inside the employee card (`PATCH /api/users/:id`, gate `settings.employees` edit). `working_hours` is not validated there (any string ≤ 4000).
- One engine decides free time: `server/services/rpc/slot-engine.js` (`dayWindow`, `clinicWindow`, `clampWindow`, `windowSegments`). Every caller goes through `calendar.js resourceWindow(db, {doctor, room, dayIso})` — `calendar_slots`, `calendar_book`, `calendar_windows` (room-calendar shading), `doctorDayWindows` (partner `/slots`). `to <= from` is treated as a typo → day off. No date exceptions exist anywhere.
- `branch-hours.js branchHoursImpact` already lists doctors who lose time when a building's hours change — the same idea is needed per employee.
- Departments: `users.department_id`, `departments.head_user_id` (mig 138).
- Permissions: `public/js/shared/permission-catalog.js` keys with levels, server `grantAllowsAdminOr(db, user, key, level)` (`server/services/grants.js`).
- Multi-building: staff travel main → branch on the catalogue channel (`branch-sync/catalogue.js`, `users` spec with `working_hours`, `mainOnly`, natural `username`, **no deletes travel**). In a branch, synced people (`is_local = 0`) are read-only.

## Design

### 1. Data

**Canonical day entry** (one shape from now on; the engine keeps reading the old `on` shape):

```json
{ "enabled": true, "from": "09:00", "to": "18:00",
  "lunchEnabled": true, "lunchFrom": "13:00", "lunchTo": "14:00",
  "overnight": false }
```

- `overnight: true` — the shift ends the next day: `20:00 → 08:00`. `from === to` with `overnight` = «Сутки» (24 h).
- Validator `shared/staff-hours-format.js dayEntryProblem(entry)` (used by browser and server): times `HH:MM`; not overnight → `to > from`; lunch inside the shift and not across midnight; overnight shift ≤ 24 h. `weekProblem(obj)` validates all seven keys. `/api/users` PATCH now validates `working_hours` with it too (bad JSON → 400 instead of silently stored).

**Migration 301 `staff_hours.sql`:**

```sql
CREATE TABLE staff_hours_exceptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  uid         TEXT NOT NULL UNIQUE,            -- natural key for the catalogue channel
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('vacation','sick','day_off','hours')),
  date_from   TEXT NOT NULL,                   -- 'YYYY-MM-DD', clinic-local, inclusive
  date_to     TEXT NOT NULL,
  hours       TEXT,                            -- canonical day entry, only kind = 'hours'
  note        TEXT,
  cancelled_at TEXT,                           -- soft delete: deletes do not travel to branches
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (date_to >= date_from),
  CHECK ((kind = 'hours') = (hours IS NOT NULL))
);
CREATE INDEX idx_staff_hours_exc_user ON staff_hours_exceptions(user_id, date_from, date_to);

CREATE TABLE staff_hours_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,   -- whose hours
  actor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,          -- who changed
  action     TEXT NOT NULL,   -- 'week' | 'exception_add' | 'exception_cancel'
  before     TEXT, after TEXT, -- JSON
  impact     INTEGER NOT NULL DEFAULT 0,   -- bookings outside the new hours at save time
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_staff_hours_log_user ON staff_hours_log(user_id, created_at);
```

- Overlapping active exceptions of one person are refused («На эти даты уже есть «Отпуск» 3–10 декабря»).
- Exceptions travel main → branch like `users` (`mainOnly`, natural `uid`, `refs: { user_id: 'users' }`); cancelling is an update (`cancelled_at`), so it travels. Wipe plan (`test-data-wipe-plan.js`): exceptions and the log are staff settings → **kept**.

### 2. Engine — one new entry point

`slot-engine.js` gains pure functions (no DB):

- `shiftSegments(entry)` → own segments of that weekday: normal day `[from,to]` minus lunch; overnight `[from, 1440)` (minus lunch if inside) + `carry: [0, to)` for the next day.
- `dateWindow({ hours, exceptions, dayIso })` → `{from, to, breaks, absence}` or `null`:
  1. entry for D = active `hours` exception covering D, else weekly entry; an absence (`vacation|sick|day_off`) covering D → no own shift for D, `absence` = kind;
  2. carry from D−1 (D−1's entry by the same rule; an absence on D−1 → no carry);
  3. union of D's own segments and the carry → `{from: min, to: max, breaks: gaps}` (the existing window shape, so `clampWindow`, `windowSegments`, `slotStarts` are unchanged).
  Empty/unset weekly hours keep today's meaning (09:00–18:00 default, EMPTY_HOURS_DEFAULT_V1).
- `calendar.js resourceWindow` loads the doctor's active exceptions overlapping D−1…D (one indexed query) and calls `dateWindow`; rooms keep `dayWindow`. All four callers inherit it. `calendar_windows` returns `absence` per day so the room calendar labels the column «Отпуск» / «Больничный» / «Выходной».
- `calendar_book` already refuses outside the window — a vacation day now refuses with «Врач в отпуске 3–10 декабря» (message from `absence`).

### 3. Server — `server/services/rpc/staff-hours.js`

Access, one function `staffHoursAccess(db, user)` → `{ view, editAll, headOf: Set<deptId> }`:
- admin (`isAdminUser`) or grant `settings.staff_hours` edit → `editAll`;
- grant `settings.staff_hours` view → `view`;
- head of an active department (`departments.head_user_id = user.id`) → `view` (own departments only) + edit own departments;
- `canEditPerson(access, person)`: `editAll` or `headOf.has(person.department_id)`; never when this install is a branch and `person.is_local === 0` (message «Часы этого сотрудника меняются в главной клинике»).

RPCs (registered in `rpc/index.js`):

| RPC | Does |
|---|---|
| `staff_hours_list({ department_id?, kind?, q?, from?, to? })` | People visible to the caller (heads: own departments) with canonical week, department, `is_head`, `bookable`, `editable`; departments; active exceptions overlapping `from…to`; `access`. Inactive users excluded. |
| `staff_hours_impact({ user_ids, days?, exception? })` | Future bookings (`visits` with `BUSY_STATUSES`, start ≥ now, doctor = person) whose time no longer fits the window under the proposed change. `{ count, items: [{ visit_id, user_id, date, time, service, patient? }] }` — `patient` only when `patientDataRefusal('patients', user, db)` is null. |
| `staff_hours_save({ user_ids, days })` | `days` = only the weekday keys being changed (others untouched, like the card). Validates, checks `canEditPerson` for every id (all-or-nothing), writes `users.working_hours`, logs one row per person with `impact`. |
| `staff_hours_exception_add({ user_id, kind, date_from, date_to, hours?, note? })` | Validates, refuses overlap, `uid = randomUUID()`, logs. Range ≤ 366 days. |
| `staff_hours_exception_cancel({ id })` | Sets `cancelled_at`, logs. |
| `staff_hours_log({ user_id?, limit? })` | «Кто менял»: newest first, names of actor and person. Heads: own departments only. |

Gate (`control/gate.js`): list/impact/log = reads; save/add/cancel = writes (licence lock blocks writes like other settings).

### 4. Permission

`permission-catalog.js`, group «Управление пользователями и сотрудниками»:
`{ key: 'settings.staff_hours', label: 'Рабочие часы', desc: 'График работы сотрудников, отпуска и больничные.', levels: ['none','view','edit'], levelDesc: { view: 'Видит рабочие часы всех сотрудников.', edit: 'Меняет рабочие часы, отпуска и больничные любого сотрудника.' }, enforced: 'rpc:staff_hours_save' }`.
Independent of «Сотрудники» (a head nurse may have one without the other). The employee card keeps writing hours under «Сотрудники → Изменение» as today.

### 5. Screen — `#staff-hours` «Рабочие часы»

Entry points: a tab strip «Список · Рабочие часы» at the top of «Сотрудники»; a tile in «Настройки → Управление пользователями и сотрудниками»; for heads without Settings — the left-column item «Рабочие часы» (visible by `staffHoursAccess.view`, delivered in `/api/me` permissions).

Layout (`views/staff-hours.js`, pure helpers in `staff-hours-logic.js`):
- **Toolbar:** «Отдел» select, «Должность» select (Врачи · Медсёстры · Лаборатория · Регистратура · Касса · Прочие — from `staff_type`/role), search, mode switch «Обычный график | По датам», in «По датам» a week picker (‹ 1–7 декабря › «Сегодня»).
- **Table:** sticky first column (name + role chip), department group headers (head first, `Icon('Star')` mark), columns Пн…Вс, last column «Часов в неделю». Cell: `09:00–18:00` + small «обед 13:00–14:00»; `20:00–08:00` + «ночь» chip; «Сутки»; «Выходной» muted. In «По датам»: exception chips «Отпуск» / «Больничный» / «Выходной» / «Другие часы» (soft colours from the brand palette), today's column highlighted. Not editable rows are not clickable and show `Icon('Lock')` with the reason in a tooltip.
- **Day editor** (`views/staff-hours-day.js`, popover/modal, used also by the employee card): «Работает / Выходной», «С», «До», «Ночная смена (до следующего дня)», «Обед» with times, «Применить ко всем будням (Пн–Пт)», «Сохранить».
- **Bulk:** row checkboxes → bar «Выбрано: 3» with «Задать часы выбранным» (same day editor, per weekday) and «Скопировать график от…» (person picker).
- **Exceptions:** «Исключение» button on the bar / in a row menu: person(s), «Отпуск · Больничный · Выходной · Другие часы», dates «с — по», hours (for «Другие часы»), note. Row menu «Исключения» lists upcoming ones with «Отменить».
- **Impact warning:** every save that cuts time first calls `staff_hours_impact`; non-zero → modal «3 записи вне новых часов» with the list (date, time, service, patient if allowed) and «Сохранить всё равно» / «Отмена».
- **«Кто менял»:** collapsible panel under the table (last 50).
- Phone width: table scrolls inside its own `overflow-x:auto` box, toolbar wraps.
- Icons only via `Icon()`; ru/uz/en strings, no Cyrillic in uz/en.

**Employee screens unified:** `employees.js` (list detail) and `employee-editor.js` (card) replace their own hours grids with `staff-hours-day.js weekEditor` writing the canonical shape. `weekHoursGrid` stays for building hours only.

## Error handling

- Validation messages in Russian, named field («Пт: конец смены раньше начала — отметьте «Ночная смена»»).
- Save is all-or-nothing per request; a refused person names who and why.
- Impact query failure never blocks saving: the modal says «Не удалось проверить записи» and offers «Сохранить».

## Tests

- Engine (`slot-engine.staff-hours.test.js`): day, lunch, overnight evening + next-day carry, «Сутки», vacation over a weekday, vacation on D−1 kills carry, `hours` exception replaces weekly entry, empty template default unchanged, old `{on}` shape still read, `clampWindow` by building hours still applies.
- `calendar.staff-hours.test.js`: `calendar_slots` none on a vacation day, `calendar_book` refuses with the absence message, night nurse slots 00:00–08:00 next day, `calendar_windows.absence`.
- `staff-hours.test.js` (RPC): access matrix (admin, grant view, grant edit, head own/other dept, nobody), branch read-only for synced people, partial days merge, all-or-nothing refusal, overlap refused, cancel, log rows, impact list and patient-name hiding.
- `/api/users` PATCH refuses invalid `working_hours`.
- Sync: exception travels main → branch and its cancellation travels; wipe plan keeps both tables.
- UI (`staff-hours.test.mjs` with the stub DOM): table groups and cells, filters, mode switch, editor writes canonical shape, bulk apply, impact modal path, locked rows, i18n keys present.
- Permission catalogue test: new key listed, `enforced` resolvable.

## Out of scope

Attendance / timesheets (who actually came), shift swaps between staff, pay by hours, rooms' exceptions, notifying patients of moved bookings.
