// BRANCH_PROFILE_V1 — «КАКИМ ВРАЧАМ КАКОЕ ВРЕМЯ ЗАКРОЕТСЯ» до сохранения часов
// здания (спецификация, «Часы работы филиала»).
//
// Считает ТОТ ЖЕ движок, что слоты записи (slot-engine.js): окно врача на день
// (dateWindow без исключений — график, обед, ночные смены, умолчание 09:00–18:00), суженное
// часами здания (clinicWindow → clampWindow), минус обед (windowSegments).
// Было окно с прежними часами, стало с новыми — разница и есть потерянное время.
//
// Чьё время (ревью шага 4, #4): rpc/calendar.js resourceWindow сужает часами
// здания окно ЛЮБОГО сотрудника, у которого в «Сотрудниках» выбрано это здание
// (users.branch_id), — врача и не врача одинаково. Поэтому здесь — каждый
// работающий (is_active = 1) сотрудник здания, которого окно записи может
// спросить о свободном времени:
//   • врач — как колонка календаря (views/room-calendar.js: is_doctor, роль
//     doctor или специальность) → role 'doctor';
//   • исполнитель процедур — тем же правилом, что очередь процедур и окно
//     записи (rpc/procedures.js canPerformProcedures, PROC_PERFORMER_V1:
//     is_doctor или роль медсестры / врача, основная или дополнительная) →
//     role — эта роль ('nurse', 'senior_nurse', 'head_doctor', …);
//   • исполнитель услуг — назначен ставкой в users.service_rates (окно записи
//     предлагает его для этой услуги, SERVICE_NURSE_PROVIDER_V1) → role —
//     его основная роль.
// Сотрудники без выбранного здания часами здания не ограничиваются (решение
// владельца 2026-10-10, вариант A) — их здесь и нет. Ответ — прежний
// { doctors: [{ id, name, role, lost }] }: список зовётся doctors по истории,
// role говорит, кто это.
//
// Ничего не пишет. Ворота — право записи в branches (реестр + плитка «Филиалы»,
// db/write-grant.js tableWriteAllowed): кто не может сохранить часы, тому и
// считать незачем. В филиале — 409: часы правит главное здание.
import { WEEKDAY_KEYS, dateWindow, clinicWindow, clampWindow, windowSegments, formatHhmm } from './slot-engine.js';
import { tableWriteAllowed } from '../../db/write-grant.js';
import { readIdentity } from '../branch-sync/identity.js';
import { WEEK, storedHoursProblem } from '../../../public/js/shared/branch-hours.js';
import { BRANCH_MESSAGES } from '../../../public/js/shared/branch-profile.js';
import { canPerformProcedures } from './procedures.js';   // BRANCH_PROFILE_V1 (ревью #4) — то же правило исполнителя

function jsonArray(v) {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string' || !v.trim()) return [];
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
}
// Врач — как колонка календаря (views/room-calendar.js, ADMIN_DOCTOR_LIST_V1).
const calendarDoctor = (u) => Number(u.is_doctor) === 1 || String(u.role || '').toLowerCase() === 'doctor' || String(u.specialty || '').trim() !== '';
// Исполнитель услуги — назначен ставкой (users.service_rates: [{ service_id, … }]).
const servicePerformer = (u) => jsonArray(u.service_rates).some((r) => r && typeof r === 'object' && r.service_id != null);
/** Кого окно записи может спросить о времени — и кто это; null — никто не спросит. */
export function bookableRole(u) {   // export: STAFF_HOURS_V1 — «Рабочие часы» (rpc/staff-hours.js) отмечают принимающих
  if (calendarDoctor(u)) return 'doctor';
  if (canPerformProcedures(u)) {
    const roles = [u.role, ...jsonArray(u.extra_roles)].filter((r) => typeof r === 'string');
    return roles.find((r) => canPerformProcedures({ role: r })) || String(u.role || '');
  }
  return servicePerformer(u) ? String(u.role || '') : null;
}

export class RpcError extends Error {
  constructor(message, status = 400, code = null) { super(message); this.status = status; if (code) this.code = code; }
}

export const IMPACT_DENIED = 'Часы работы зданий меняет администратор или тот, кому выдано изменение «Филиалов».';

/** Отрезки a минус отрезки b (минуты от полуночи). */
function minus(a, b) {
  const out = [];
  for (const s of a) {
    let pieces = [{ from: s.from, to: s.to }];
    for (const t of b) {
      const next = [];
      for (const p of pieces) {
        if (t.to <= p.from || t.from >= p.to) { next.push(p); continue; }
        if (t.from > p.from) next.push({ from: p.from, to: t.from });
        if (t.to < p.to) next.push({ from: t.to, to: p.to });
      }
      pieces = next;
    }
    out.push(...pieces.filter((p) => p.to > p.from));
  }
  return out;
}

// STAFF_HOURS_V1 (ревью шагов 1–10) — ОКНО ДНЯ НЕДЕЛИ С НОЧНЫМИ СМЕНАМИ. dayWindow читает
// «20:00–08:00 (ночь)» как опечатку — выходной, и врач ночной смены не терял ничего, когда
// круглосуточное здание становилось 08:00–20:00. Окно дня — то, что считает календарь
// (dateWindow): своя смена дня и утро смены накануне. Дата — любая неделя (здесь — неделя с
// понедельника 2024-01-01): без исключений dateWindow зависит только от дня недели, а у
// дневного графика окно — ровно dayWindow (тест движка «= dayWindow, день в день»).
const REF_MONDAY = Date.UTC(2024, 0, 1);
const refDate = (day) => new Date(REF_MONDAY + WEEK.indexOf(day) * 86400000).toISOString().slice(0, 10);
function weekdayWindow(doctorHours, day) {
  const d = dateWindow({ hours: doctorHours, exceptions: [], dayIso: refDate(day) });
  return d && d.to > d.from ? { from: d.from, to: d.to, breaks: d.breaks } : null;
}
const hhmmEnd = (min) => (min >= 24 * 60 ? '24:00' : formatHhmm(min));   // конец суток — '24:00', как у календаря

/** Потерянное время врача по дням недели (пн → вс): [{ day, from, to }]. */
export function lostHours(doctorHours, before, after) {
  const lost = [];
  for (const day of WEEK) {
    const wd = WEEKDAY_KEYS.indexOf(day);
    const own = weekdayWindow(doctorHours, day);
    const was = windowSegments(clampWindow(own, clinicWindow(before, wd)));
    const now = windowSegments(clampWindow(own, clinicWindow(after, wd)));
    for (const p of minus(was, now)) lost.push({ day, from: formatHhmm(p.from), to: hhmmEnd(p.to) });
  }
  return lost;
}

export function branchHoursImpact(db, args, user) {
  const a = args || {};
  if (!tableWriteAllowed('branches', 'update', user, db)) throw new RpcError(IMPACT_DENIED, 403, 'forbidden');
  let secondary = false;
  try { secondary = readIdentity(db).role === 'secondary'; } catch { secondary = false; }
  if (secondary) throw new RpcError(BRANCH_MESSAGES.mainOnly, 409, 'conflict');
  const wh = a.working_hours == null ? '{}' : a.working_hours;
  const bad = storedHoursProblem(wh);
  if (bad) throw new RpcError(bad, 400, 'bad_request');
  const id = Number(a.branch_id);
  if (!Number.isInteger(id) || id <= 0) return { doctors: [] };   // новое здание — врачей у него ещё нет
  const before = db.prepare('SELECT working_hours, is_24_7 FROM branches WHERE id = ?').get(id);
  if (!before) return { doctors: [] };
  // Как пишет экран и /api/db: 0/1 или true/false; строка '0' — не «круглосуточно».
  const after = { working_hours: wh, is_24_7: a.is_24_7 === true || Number(a.is_24_7) === 1 ? 1 : 0 };
  const rows = db.prepare(`SELECT id, full_name, role, extra_roles, is_doctor, specialty, service_rates, working_hours FROM users
     WHERE branch_id = ? AND is_active = 1
     ORDER BY full_name, id`).all(id);
  const doctors = [];
  for (const u of rows) {
    const role = bookableRole(u);   // BRANCH_PROFILE_V1 (ревью #4) — врачи и исполнители
    if (role == null) continue;
    const lost = lostHours(u.working_hours, before, after);
    if (lost.length) doctors.push({ id: u.id, name: u.full_name || '', role, lost });
  }
  return { doctors };
}
