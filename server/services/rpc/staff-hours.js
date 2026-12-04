// STAFF_HOURS_V1 (2026-11-30) — «РАБОЧИЕ ЧАСЫ»: кто видит и меняет график сотрудников,
// исключения по датам (отпуск, больничный, выходной, другие часы), какие записи окажутся
// вне новых часов и журнал «Кто менял». Спецификация: docs/specs/2026-11-30-staff-hours-design.md §3.
//
// ДОСТУП — одна функция staffHoursAccess:
//   • «Рабочие часы: Изменение» (ключ settings.staff_hours) — меняет всех. Пока роль ключ
//     не настраивала — только администратор (adminDefault, grantAllowsAdminOr): так же,
//     как «Сотрудники». Своя роль клиники на основе администратора с «Нет» — «нет».
//   • «Рабочие часы: Просмотр» — видит всех, не меняет никого.
//   • Заведующий работающим отделом (departments.head_user_id) без всякого права видит и
//     меняет СВОЙ отдел (решение владельца №2).
//   • В филиале сотрудник из главной клиники (users.is_local = 0) — только чтение: его
//     график приезжает каналом справочника и следующая синхронизация перезаписала бы
//     правку молча (то же правило, что карточка сотрудника, routes/users.js mainClinicRow).
//
// Сообщения — статические фразы словаря (i18n-strings.js) или шаблоны rpcT: экран
// переводит их на узбекский и английский.
import { randomUUID } from 'node:crypto';
import { grantAllowsAdminOr } from '../grants.js';
import { rpcT } from '../server-message.js';
import { readIdentity } from '../branch-sync/identity.js';
import { bookableRole } from './branch-hours.js';
import { normalizeDay, weekProblem, exceptionProblem, WEEK_KEYS } from '../../../public/js/shared/staff-hours-format.js';
import { parseWorkingHours, parseHhmm, formatHhmm, DEFAULT_FROM_MIN, DEFAULT_TO_MIN } from './slot-engine.js';
import { dateWindow, clampWindow, clinicWindow, windowSegments, BUSY_STATUSES, DEFAULT_DURATION_MIN } from './slot-engine.js';   // шаг 8 — окно по дате, как календарь
import { patientDataRefusal } from '../../db/patient-data-gate.js';

export class RpcError extends Error {
  constructor(message, status = 400, code = null) { super(message); this.status = status; if (code) this.code = code; }
}

export const KEY = 'settings.staff_hours';
export const STAFF_HOURS_MESSAGES = Object.freeze({
  denied: 'Рабочие часы недоступны вашей роли. Право выдаёт администратор в «Настройки → Роли».',
  branchLock: 'Часы этого сотрудника меняются в главной клинике.',
  notYours: 'Менять часы этого сотрудника может администратор, заведующий его отделом или тот, кому выдано «Рабочие часы: Изменение».',
  badPeriod: 'Укажите даты «с» и «по».',
  noPeople: 'Выберите сотрудников.',
  tooMany: 'Не больше 500 сотрудников за раз.',
  notFound: 'Сотрудник не найден.',
  noDays: 'Не выбраны дни.',
  noPerson: 'Выберите сотрудника.',
  noDate: 'Такой даты нет — проверьте день и месяц.',
  badException: 'Исключение указано неверно.',
  noException: 'Исключение не найдено.',
});

/**
 * Что человеку можно в «Рабочих часах».
 * @returns {{view:boolean, viewAll:boolean, editAll:boolean, headOf:Set<number>}}
 *   view — открывает экран; viewAll — видит всех; editAll — меняет всех;
 *   headOf — работающие отделы, которыми он заведует (видит и меняет их людей).
 */
export function staffHoursAccess(db, user) {
  if (!user) return { view: false, viewAll: false, editAll: false, headOf: new Set() };
  const editAll = grantAllowsAdminOr(db, user, KEY, 'edit');
  const viewAll = editAll || grantAllowsAdminOr(db, user, KEY, 'view');
  const headOf = new Set(user.id
    ? db.prepare('SELECT id FROM departments WHERE head_user_id = ? AND active = 1').all(user.id).map((r) => Number(r.id))
    : []);
  return { view: viewAll || headOf.size > 0, viewAll, editAll, headOf };
}

/** Эта установка — филиал (вторичное здание)? Нет строки личности — не филиал. */
function isSecondary(db) {
  try { return readIdentity(db).role === 'secondary'; } catch { return false; }
}

/**
 * Можно ли менять часы этого человека. person — строка users (department_id, is_local).
 * branch — установка филиал (isSecondary), считается один раз на вызов.
 * @returns {{ok:true}|{ok:false, reason:string, why:'branch'|'access'}}
 */
function canEditPerson(access, person, branch) {
  if (branch && Number(person.is_local) === 0) return { ok: false, reason: STAFF_HOURS_MESSAGES.branchLock, why: 'branch' };
  if (access.editAll) return { ok: true };
  if (person.department_id != null && access.headOf.has(Number(person.department_id))) return { ok: true };
  return { ok: false, reason: STAFF_HOURS_MESSAGES.notYours, why: 'access' };
}

function requireView(db, user) {
  const access = staffHoursAccess(db, user);
  if (!access.view) throw new RpcError(STAFF_HOURS_MESSAGES.denied, 403, 'forbidden');
  return access;
}

/** Видит ли человек этого сотрудника: все — с правом, заведующий — свой отдел. */
function sees(access, person) {
  return access.viewAll || (person.department_id != null && access.headOf.has(Number(person.department_id)));
}

function rolesOf(u) {
  let extra = [];
  if (Array.isArray(u.extra_roles)) extra = u.extra_roles;
  else if (typeof u.extra_roles === 'string' && u.extra_roles.trim()) {
    try { const p = JSON.parse(u.extra_roles); if (Array.isArray(p)) extra = p; } catch { /* мусор — без дополнительных */ }
  }
  return [u.role, ...extra].filter((r) => typeof r === 'string');
}

/** Вид сотрудника для фильтра «Должность»: doctor | nurse | lab | registrar | cashier | other. */
export function kindOf(u) {
  const roles = rolesOf(u);
  if (Number(u.is_doctor) === 1 || roles.includes('doctor') || roles.includes('head_doctor')) return 'doctor';
  if (roles.includes('nurse') || roles.includes('senior_nurse')) return 'nurse';
  if (roles.includes('lab')) return 'lab';
  if (roles.includes('registrar') || roles.includes('callcenter')) return 'registrar';
  if (roles.includes('cashier') || roles.includes('head_cashier')) return 'cashier';
  return 'other';
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
function periodArg(a) {
  if (a.from == null && a.to == null) return null;
  const from = String(a.from || ''); const to = String(a.to || '');
  if (!YMD.test(from) || !YMD.test(to) || to < from) throw new RpcError(STAFF_HOURS_MESSAGES.badPeriod, 400);
  return { from, to };
}

// ─── НЕДЕЛЯ ГЛАЗАМИ ДВИЖКА ──────────────────────────────────────────────────
//
// Экран показывает и сохраняет неделю в одной форме (staff-hours-format.js), но
// ЧИТАТЬ хранимое надо так, как читает движок записи (slot-engine.js), — иначе
// экран показал бы «Выходной» там, где календарь записывает:
//   • недели без единого дня ('', '{}', мусор) у движка — 09:00–18:00 КАЖДЫЙ день
//     (EMPTY_HOURS_DEFAULT_V1), а не «все выходные»; hours_set = false;
//   • день {} или день с мусором во времени — рабочий 09:00/18:00 (dayIsOn: ни
//     одного флага — включён; parseHhmm: мусор — умолчание);
//   • «18:00–09:00» без отметки ночи — опечатка, выходной; ночь длиннее суток —
//     дневная смена (shiftBounds); обед — только целый и не задом наперёд.
// Перевод хранимого в одну форму смысла не меняет: тест сверяет dateWindow по
// хранимому и по переведённому день в день.
const DEFAULT_DAY = Object.freeze({
  enabled: true, from: formatHhmm(DEFAULT_FROM_MIN), to: formatHhmm(DEFAULT_TO_MIN),
  lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false,
});
// dayIsOn движка (slot-engine.js, не экспортируется): enabled сильнее on; без флагов — включён.
const engineOn = (e) => ('enabled' in e ? !!e.enabled : 'on' in e ? !!e.on : true);

/** Один день хранимого графика → каноническая форма с тем же смыслом для движка. */
export function engineDay(entry) {
  if (!entry || typeof entry !== 'object') return { ...DEFAULT_DAY, enabled: false };   // дня нет — выходной
  const f0 = parseHhmm(entry.from); const t0 = parseHhmm(entry.to);
  const f = f0 == null ? DEFAULT_FROM_MIN : f0;
  const t = t0 == null ? DEFAULT_TO_MIN : t0;
  const overnight = !!entry.overnight && t <= f;
  const enabled = engineOn(entry) && (overnight || t > f);
  const lf = parseHhmm(entry.lunchFrom); const lt = parseHhmm(entry.lunchTo);
  return {
    enabled, from: formatHhmm(f), to: formatHhmm(t),
    lunchEnabled: !!entry.lunchEnabled && lf != null && lt != null && lt > lf,
    lunchFrom: lf == null ? DEFAULT_DAY.lunchFrom : formatHhmm(lf),
    lunchTo: lt == null ? DEFAULT_DAY.lunchTo : formatHhmm(lt),
    overnight: enabled && overnight,
  };
}

/**
 * Колонка users.working_hours → { set, week }: week — все семь дней в одной форме,
 * так, как их читает движок; set = false — график не задан (движок: 09:00–18:00 ежедневно).
 */
export function engineWeek(raw) {
  const w = parseWorkingHours(raw);
  if (!w || !WEEK_KEYS.some((k) => k in w)) {
    return { set: false, week: Object.fromEntries(WEEK_KEYS.map((k) => [k, { ...DEFAULT_DAY }])) };
  }
  return { set: true, week: Object.fromEntries(WEEK_KEYS.map((k) => [k, engineDay(w[k])])) };
}

// Заведующий первым в своём отделе, дальше по имени; люди без отдела — в конце.
const PEOPLE_SQL = `SELECT u.id, u.full_name, u.role, u.extra_roles, u.is_doctor, u.specialty, u.service_rates, u.working_hours,
                           u.department_id, u.is_local, d.name AS department, d.head_user_id
                      FROM users u LEFT JOIN departments d ON d.id = u.department_id
                     WHERE u.is_active = 1
                     ORDER BY (u.department_id IS NULL), COALESCE(d.name, ''), (d.head_user_id IS NOT NULL AND d.head_user_id = u.id) DESC,
                              u.full_name, u.id`;

/**
 * staff_hours_list({ department_id?, kind?, q?, from?, to? }) — люди, которых видит
 * зовущий, с неделей в одной форме; исключения, задевающие from…to; отделы; доступ.
 */
export function staffHoursList(db, args, user) {
  const access = requireView(db, user);
  const a = args && typeof args === 'object' ? args : {};
  const period = periodArg(a);
  const branch = isSecondary(db);
  const dept = a.department_id == null || a.department_id === '' ? null : Number(a.department_id);
  const kind = typeof a.kind === 'string' && a.kind ? a.kind : null;
  const q = typeof a.q === 'string' ? a.q.trim().toLowerCase() : '';
  const people = db.prepare(PEOPLE_SQL).all()
    .filter((r) => sees(access, r))
    .filter((r) => dept == null || Number(r.department_id) === dept)
    .filter((r) => !q || String(r.full_name || '').toLowerCase().includes(q))
    .map((r) => ({ r, kind: kindOf(r) }))
    .filter((x) => !kind || x.kind === kind)
    .map(({ r, kind: k }) => {
      const can = canEditPerson(access, r, branch);
      const ew = engineWeek(r.working_hours);
      return {
        id: r.id, name: r.full_name || '', role: r.role || '', kind: k, specialty: r.specialty || '',
        department_id: r.department_id ?? null, department: r.department || '',
        is_head: r.head_user_id != null && Number(r.head_user_id) === Number(r.id),
        // hours_set = false — график не задан: экран пишет «не задано — 09:00–18:00 по умолчанию».
        bookable: bookableRole(r) != null, week: ew.week, hours_set: ew.set,
        editable: can.ok, locked_reason: can.ok ? null : can.reason,
      };
    });
  const ids = people.map((p) => p.id);
  let exceptions = [];
  if (period && ids.length) {
    exceptions = db.prepare(`SELECT id, user_id, kind, date_from, date_to, hours, note FROM staff_hours_exceptions
                              WHERE cancelled_at IS NULL AND date_from <= ? AND date_to >= ?
                                AND user_id IN (${ids.map(() => '?').join(',')}) ORDER BY date_from, id`).all(period.to, period.from, ...ids)
      .map((x) => ({ ...x, hours: x.hours ? normalizeDay(safeJson(x.hours)) : null }));
  }
  const departments = db.prepare('SELECT id, name, head_user_id FROM departments WHERE active = 1 ORDER BY name, id').all()
    .filter((d) => access.viewAll || access.headOf.has(Number(d.id)));
  return { people, exceptions, departments, access: { editAll: access.editAll, viewAll: access.viewAll, headOf: [...access.headOf] } };
}

function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

// ─── ЗАПИСЬ ─────────────────────────────────────────────────────────────────

/** Один день, присланный экраном (уже проверенный), → каноническая форма с ведущими нулями. */
const canonDay = (d) => engineDay(normalizeDay(d));

function logRow(db, { userId, actorId, action, before, after, impact = 0 }) {
  db.prepare('INSERT INTO staff_hours_log (user_id, actor_id, action, before, after, impact) VALUES (?,?,?,?,?,?)')
    .run(userId, actorId ?? null, action, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), impact);
}

function idsArg(v) {
  const ids = [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) throw new RpcError(STAFF_HOURS_MESSAGES.noPeople, 400);
  if (ids.length > 500) throw new RpcError(STAFF_HOURS_MESSAGES.tooMany, 400);
  return ids;
}

function personRows(db, ids) {
  const rows = db.prepare(`SELECT id, full_name, department_id, is_local, working_hours, branch_id FROM users
                            WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  if (rows.length !== ids.length) throw new RpcError(STAFF_HOURS_MESSAGES.notFound, 404);
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  return ids.map((id) => byId.get(id));
}

/** Всё или ничего: первый, кого менять нельзя, отказывает всей пачке и назван по имени. */
function requireEditAll(db, access, rows) {
  const branch = isSecondary(db);
  for (const r of rows) {
    const can = canEditPerson(access, r, branch);
    if (can.ok) continue;
    const name = r.full_name || '—';
    const err = can.why === 'branch'
      ? rpcT(RpcError, '{name}: часы этого сотрудника меняются в главной клинике.', { name }, 403)
      : rpcT(RpcError, '{name}: менять его часы может администратор, заведующий его отделом или тот, кому выдано «Рабочие часы: Изменение».', { name }, 403);
    err.code = 'forbidden';
    throw err;
  }
}

/** Дни, которые меняются: объект «ключ дня → день»; проверка — та же, что у экрана. */
function daysArg(v) {
  const days = v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  if (!days || !Object.keys(days).length) throw new RpcError(STAFF_HOURS_MESSAGES.noDays, 400);
  const bad = weekProblem(days);
  if (bad) throw new RpcError(bad, 400);
  return days;
}

/**
 * Неделя после правки: хранимая (глазами движка — не заданная читается 09:00–18:00
 * каждый день, иначе сохранение одного понедельника молча закрыло бы вторник–воскресенье)
 * поверх неё — изменённые дни. Нужна и сохранению, и проверке записей (шаг 8).
 */
export function proposedWeek(storedRaw, days) {
  const week = { ...engineWeek(storedRaw).week };
  for (const k of Object.keys(days || {})) week[k] = canonDay(days[k]);
  return week;
}

/**
 * staff_hours_save({ user_ids, days, impact_count? }) — дни недели выбранным сотрудникам.
 * days — только меняющиеся дни (остальные как были). Всё или ничего: проверка дней,
 * права на каждого, запись и журнал (по строке на человека) — одной транзакцией.
 * impact_count — сколько записей вне новых часов показал экран (в журнал).
 */
export function staffHoursSave(db, args, user) {
  const access = requireView(db, user);
  const a = args && typeof args === 'object' ? args : {};
  const ids = idsArg(a.user_ids);
  const days = daysArg(a.days);
  const impact = Math.max(0, Math.floor(Number(a.impact_count) || 0));
  const run = db.transaction(() => {
    const rows = personRows(db, ids);
    requireEditAll(db, access, rows);
    const upd = db.prepare("UPDATE users SET working_hours = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?");
    const weeks = {};
    for (const r of rows) {
      const before = engineWeek(r.working_hours).week;
      const after = proposedWeek(r.working_hours, days);
      upd.run(JSON.stringify(after), r.id);
      logRow(db, { userId: r.id, actorId: user && user.id, action: 'week', before, after, impact });
      weeks[r.id] = after;
    }
    return { saved: rows.length, weeks };
  });
  return run();
}

// ─── ИСКЛЮЧЕНИЯ ПО ДАТАМ ────────────────────────────────────────────────────
//
// Отпуск, больничный, выходной, «Другие часы» на отрезок дат (включительно, местные
// даты клиники). Пересечение с действующим исключением того же человека — отказ:
// два исключения на один день движок решал бы по старшинству, а заведующая видела
// бы два чипа и не знала, какой в силе. Отмена — cancelled_at, а не DELETE: удаления
// между зданиями не ездят, правка ездит (шаг 10).

/** 'YYYY-MM-DD' — настоящая дата календаря (2026-02-30 — нет). */
function realDate(ymd) {
  const y = Number(ymd.slice(0, 4)); const m = Number(ymd.slice(5, 7)); const d = Number(ymd.slice(8, 10));
  const t = new Date(Date.UTC(y, m - 1, d));
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === ymd;
}
const ddmmyyyy = (ymd) => String(ymd).slice(0, 10).split('-').reverse().join('.');
const datesLabel = (from, to) => (from === to ? ddmmyyyy(from) : `${ddmmyyyy(from)}–${ddmmyyyy(to)}`);

function overlapRefusal(clash) {
  const params = { dates: datesLabel(clash.date_from, clash.date_to) };
  const err = clash.kind === 'vacation'
    ? rpcT(RpcError, 'На эти даты уже есть «Отпуск» {dates}.', params, 409)
    : clash.kind === 'sick'
      ? rpcT(RpcError, 'На эти даты уже есть «Больничный» {dates}.', params, 409)
      : clash.kind === 'day_off'
        ? rpcT(RpcError, 'На эти даты уже есть «Выходной» {dates}.', params, 409)
        : rpcT(RpcError, 'На эти даты уже есть «Другие часы» {dates}.', params, 409);
  err.code = 'conflict';
  return err;
}

/** Исключение из аргументов: проверенное, «Другие часы» — день в одной форме с enabled. */
function exceptionArg(a) {
  const x = { kind: a.kind, date_from: String(a.date_from || ''), date_to: String(a.date_to || ''), hours: a.hours };
  const bad = exceptionProblem(x);
  if (bad) throw new RpcError(bad, 400);
  if (!realDate(x.date_from) || !realDate(x.date_to)) throw new RpcError(STAFF_HOURS_MESSAGES.noDate, 400);
  const hours = x.kind === 'hours'
    ? canonDay({ ...(typeof x.hours === 'string' ? safeJson(x.hours) : x.hours), enabled: true })
    : null;
  return { kind: x.kind, date_from: x.date_from, date_to: x.date_to, hours };
}

/**
 * staff_hours_exception_add({ user_id, kind, date_from, date_to, hours?, note?, impact_count? })
 * → { id, uid }. Права — как у недели; пересечение с действующим исключением — 409.
 */
export function staffHoursExceptionAdd(db, args, user) {
  const access = requireView(db, user);
  const a = args && typeof args === 'object' ? args : {};
  const userId = Number(a.user_id);
  if (!Number.isInteger(userId) || userId <= 0) throw new RpcError(STAFF_HOURS_MESSAGES.noPerson, 400);
  const x = exceptionArg(a);
  const note = typeof a.note === 'string' ? a.note.trim().slice(0, 300) : '';
  const impact = Math.max(0, Math.floor(Number(a.impact_count) || 0));
  const run = db.transaction(() => {
    const [person] = personRows(db, [userId]);
    requireEditAll(db, access, [person]);
    const clash = db.prepare(`SELECT kind, date_from, date_to FROM staff_hours_exceptions
                               WHERE user_id = ? AND cancelled_at IS NULL AND date_from <= ? AND date_to >= ?
                               ORDER BY date_from, id LIMIT 1`).get(userId, x.date_to, x.date_from);
    if (clash) throw overlapRefusal(clash);
    const uid = randomUUID();
    const id = Number(db.prepare(`INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, hours, note, created_by)
                                  VALUES (?,?,?,?,?,?,?,?)`)
      .run(uid, userId, x.kind, x.date_from, x.date_to, x.hours ? JSON.stringify(x.hours) : null, note || null, (user && user.id) || null).lastInsertRowid);
    logRow(db, { userId, actorId: user && user.id, action: 'exception_add', before: null,
      after: { id, kind: x.kind, date_from: x.date_from, date_to: x.date_to, hours: x.hours, note: note || null }, impact });
    return { id, uid };
  });
  return run();
}

/** staff_hours_exception_cancel({ id }) → { cancelled }. Мягкая отмена; повторная — { cancelled: false }. */
export function staffHoursExceptionCancel(db, args, user) {
  const access = requireView(db, user);
  const id = Number(args && args.id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError(STAFF_HOURS_MESSAGES.badException, 400);
  const run = db.transaction(() => {
    const x = db.prepare('SELECT * FROM staff_hours_exceptions WHERE id = ?').get(id);
    if (!x) throw new RpcError(STAFF_HOURS_MESSAGES.noException, 404);
    const [person] = personRows(db, [Number(x.user_id)]);
    requireEditAll(db, access, [person]);
    if (x.cancelled_at) return { cancelled: false };
    db.prepare("UPDATE staff_hours_exceptions SET cancelled_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(id);
    logRow(db, { userId: x.user_id, actorId: user && user.id, action: 'exception_cancel',
      before: { id, kind: x.kind, date_from: x.date_from, date_to: x.date_to, hours: x.hours ? safeJson(x.hours) : null, note: x.note }, after: null });
    return { cancelled: true };
  });
  return run();
}

// ─── КАКИЕ ЗАПИСИ ОКАЖУТСЯ ВНЕ НОВЫХ ЧАСОВ ──────────────────────────────────
//
// Решение владельца №3: сохранять можно, записи остаются регистратуре — но
// прежде экран показывает, какие. «Вне часов» решает ТОТ ЖЕ движок, что
// календарь: окно на дату — slot-engine.js dateWindow (неделя, исключения,
// утро ночной смены накануне), суженное часами здания (clinicWindow →
// clampWindow), минус обеды (windowSegments); запись — минуты от местной
// полуночи её дня и длина, как её держит календарь (loadBusy). personDayWindow
// повторяет calendar.js resourceDay для врача строка в строку, а тест сверяет
// его с calendar_windows день в день — расхождение будет красным тестом.
//
// Время — как в calendar.js («ВРЕМЯ»): местное время процесса — время клиники.

/** 'YYYY-MM-DD' → Date местной полуночи (calendar.js localMidnight, без отказа на мусоре). */
function localMidnightOf(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}
/** Момент → 'YYYY-MM-DD' местного дня (calendar.js localDayIso). */
function localYmd(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Окно сотрудника на дату — calendar.js resourceDay для врача: dateWindow, затем часы
 * здания. hours/exceptions — свои (предлагаемые) вместо хранимых.
 * @returns {{win: {from:number,to:number,breaks:object[]}|null, absence: string|null}}
 */
export function personDayWindow(db, { branchId, hours, exceptions = [], dayIso }) {
  const midnight = localMidnightOf(dayIso);
  const d = dateWindow({ hours, exceptions, dayIso: localYmd(midnight.getTime()) });
  const absence = (d && d.absence) || null;
  const win = d && d.to > d.from ? { from: d.from, to: d.to, breaks: d.breaks } : null;
  const branch = branchId ? db.prepare('SELECT id, working_hours, is_24_7 FROM branches WHERE id = ?').get(branchId) : null;
  return { win: clampWindow(win, clinicWindow(branch, midnight.getDay())), absence };
}

const IMPACT_LIMIT = 200;
const IMPACT_SCAN = 5000;
// Услуга записи: своя услуга визита, иначе первая живая строка (услуга или вид приёма).
const VISITS_SQL = `
  SELECT v.id, v.visit_date, v.duration_minutes, p.full_name AS patient,
         COALESCE(NULLIF(s.name, ''),
                  (SELECT COALESCE(NULLIF(s2.name, ''), NULLIF(ct.name_ru, ''), ct.name)
                     FROM visit_services vs
                     LEFT JOIN services s2 ON s2.id = vs.service_id
                     LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
                    WHERE vs.visit_id = v.id AND vs.status <> 'cancelled'
                    ORDER BY vs.id LIMIT 1), '') AS service
    FROM visits v
    LEFT JOIN patients p ON p.id = v.patient_id
    LEFT JOIN services s ON s.id = v.service_id
   WHERE v.doctor_id = ? AND v.visit_date >= ? AND v.status IN (${BUSY_STATUSES.map(() => '?').join(',')})
   ORDER BY v.visit_date, v.id
   LIMIT ${IMPACT_SCAN}`;

/**
 * staff_hours_impact({ user_ids, days?, exception? }) → { count, items }.
 * Будущие записи (BUSY_STATUSES, начало не раньше «сейчас», врач — этот человек),
 * которые НЕ помещаются в окно при предлагаемой правке: days — дни недели (как у
 * staff_hours_save), exception — новое исключение (как у staff_hours_exception_add).
 * Без правки — записи вне нынешних часов. Записи, которые уже были вне часов, тоже
 * в списке: после сохранения они вне часов, которые будут в силе.
 * items: { visit_id, user_id, person, date, time, service, patient? } — patient только
 * тем, кому открыты данные пациентов (patientDataRefusal). Ничего не пишет; права — как
 * у правки этих людей (кто не может сохранить, тому и считать незачем).
 */
export function staffHoursImpact(db, args, user) {
  const access = requireView(db, user);
  const a = args && typeof args === 'object' ? args : {};
  const ids = idsArg(a.user_ids);
  const days = a.days == null ? null : daysArg(a.days);
  const proposed = a.exception == null ? null : exceptionArg(a.exception);
  const rows = personRows(db, ids);
  requireEditAll(db, access, rows);
  const showPatient = patientDataRefusal('patients', user, db) == null;
  const nowIso = new Date().toISOString();
  const items = [];
  for (const r of rows) {
    const hours = days ? JSON.stringify(proposedWeek(r.working_hours, days)) : r.working_hours;
    const exceptions = db.prepare(`SELECT id, kind, date_from, date_to, hours, cancelled_at, created_at FROM staff_hours_exceptions
                                    WHERE user_id = ? AND cancelled_at IS NULL`).all(r.id);
    // Новое исключение — младше всех («Другие часы»: последнее заведённое в силе).
    if (proposed) exceptions.push({ id: Number.MAX_SAFE_INTEGER, ...proposed, cancelled_at: null, created_at: '9999-12-31T23:59:59Z' });
    const byDay = new Map();
    for (const v of db.prepare(VISITS_SQL).all(r.id, nowIso, ...BUSY_STATUSES)) {
      const startMs = Date.parse(v.visit_date);
      if (!Number.isFinite(startMs)) continue;
      const dayIso = localYmd(startMs);
      if (!byDay.has(dayIso)) byDay.set(dayIso, windowSegments(personDayWindow(db, { branchId: r.branch_id, hours, exceptions, dayIso }).win));
      // Минуты от местной полуночи и длина — как календарь держит запись (calendar.js loadBusy / absenceRefusal).
      const s = (startMs - localMidnightOf(dayIso).getTime()) / 60000;
      const e = s + Math.max(1, Number(v.duration_minutes) || DEFAULT_DURATION_MIN);
      if (byDay.get(dayIso).some((seg) => seg.from <= s && e <= seg.to)) continue;
      const t = new Date(startMs);
      items.push({
        visit_id: v.id, user_id: r.id, person: r.full_name || '', date: dayIso,
        time: `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`,
        service: v.service || '',
        ...(showPatient ? { patient: v.patient || '' } : {}),
      });
    }
  }
  items.sort((x, y) => x.date.localeCompare(y.date) || x.time.localeCompare(y.time) || x.visit_id - y.visit_id);
  return { count: items.length, items: items.slice(0, IMPACT_LIMIT) };
}

// ─── «КТО МЕНЯЛ» ────────────────────────────────────────────────────────────

/**
 * staff_hours_log({ user_id?, limit? }) → { rows }: новые сверху, с именами человека и
 * того, кто менял; было и стало — объектами. Заведующий — только люди своих отделов
 * (по нынешнему отделу человека), отбор в запросе, а не после: иначе сотни чужих строк
 * вытеснили бы его собственные.
 */
export function staffHoursLog(db, args, user) {
  const access = requireView(db, user);
  const a = args && typeof args === 'object' ? args : {};
  const limit = Math.min(Math.max(Math.floor(Number(a.limit)) || 50, 1), 500);
  const where = [];
  const params = [];
  if (a.user_id != null && a.user_id !== '') { where.push('l.user_id = ?'); params.push(Number(a.user_id)); }
  if (!access.viewAll) {
    const depts = [...access.headOf];
    where.push(`p.department_id IN (${depts.map(() => '?').join(',')})`);
    params.push(...depts);
  }
  const rows = db.prepare(`SELECT l.id, l.user_id, l.action, l.before, l.after, l.impact, l.created_at,
                                  p.full_name AS person, ac.full_name AS actor
                             FROM staff_hours_log l
                             JOIN users p ON p.id = l.user_id
                             LEFT JOIN users ac ON ac.id = l.actor_id
                            ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                            ORDER BY l.id DESC LIMIT ?`).all(...params, limit);
  return {
    rows: rows.map((r) => ({
      id: r.id, user_id: r.user_id, person: r.person || '', actor: r.actor || '', action: r.action,
      before: r.before ? safeJson(r.before) : null, after: r.after ? safeJson(r.after) : null,
      impact: r.impact, created_at: r.created_at,
    })),
  };
}
