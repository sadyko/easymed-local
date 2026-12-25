// LAB_RERUN_V1 (решение владельца 2026-12-25) — «Повторить анализ» в лаборатории.
//
// Владелец: «когда прибор второй раз спрашивает заказ, он должен спросить, что делать, —
// чтобы не тратить реагенты». Посчитанную пробирку, поставленную снова, Easy-Med больше не
// отдаёт прибору (ingest.js worklistLines / dayWorklist: «заказов нет», причина 'done').
// Повторить нарочно — эта кнопка: отметка строки (visit_services.lab_rerun_at, мигр. 310) по
// часам СЕРВЕРА. Пока отметка стоит, тесты строки, не пришедшие от прибора после неё, «ждут»:
// вопрос прибора о пробирке их получает, а результат прибора заменяет прежние значения без
// «повтора» (N1), в журнале — что на что. Отметку снимает приём, когда пришло всё (не отдача
// заказа: не набравший пробу прибор и повторный скан получают заказ снова), или «Отменить».
//
// Пишет только сервер: колонки нет в записи реестра — часы браузера отметку не ставят.
import { hasAnyRole } from '../roles.js';
import { LAB_SECTION_ROLES } from '../../db/schema-registry.js';

export class LabRerunError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Те же роли, что у раздела «Лаборатория» (и у «Привязать»): повтор заказывает тот, кто ведёт пробу.
function guard(user) {
  if (!hasAnyRole(user, LAB_SECTION_ROLES)) throw new LabRerunError('Недостаточно прав', 403);
}

function lineOf(db, args) {
  const id = Number(args && args.visit_service_id);
  if (!Number.isInteger(id) || id <= 0) throw new LabRerunError('Не указан анализ.', 400);
  const line = db.prepare(`SELECT vs.id, vs.status, vs.lab_rerun_at, s.is_lab FROM visit_services vs
                             JOIN services s ON s.id = vs.service_id WHERE vs.id = ?`).get(id);
  if (!line) throw new LabRerunError('Анализ не найден.', 404);
  return line;
}

/**
 * «Повторить анализ»: { visit_service_id } → { ok, lab_rerun_at }.
 * Отказ: не лабораторная услуга; результат выдан (статус «выдан» или проверенная строка бланка —
 * выданное не трогает и прибор, D7); у строки нет ни одного значения прибора (повторять нечего:
 * тесты без значения прибор и так получит). Уже отмечена — та же отметка (повторное нажатие
 * второй вкладки не сдвигает момент).
 */
export function labRerunRequest(db, args, user) {
  guard(user);
  const line = lineOf(db, args);
  if (Number(line.is_lab) !== 1) throw new LabRerunError('Повторить можно только лабораторный анализ.', 409);
  const released = line.status === 'completed'
    || db.prepare('SELECT 1 FROM lab_results WHERE visit_service_id = ? AND verified_at IS NOT NULL LIMIT 1').get(line.id);
  if (released) throw new LabRerunError('Результат уже выдан — повтор прибором не заказывается.', 409);
  const valued = db.prepare(`SELECT 1 FROM lab_results WHERE visit_service_id = ? AND source = 'analyzer'
                               AND TRIM(COALESCE(value, '')) <> '' LIMIT 1`).get(line.id);
  if (!valued) throw new LabRerunError('У анализа нет значений прибора — повторять нечего: тесты без значения прибор получит и так.', 409);
  if (line.lab_rerun_at) return { ok: true, lab_rerun_at: line.lab_rerun_at };
  return db.transaction(() => {
    db.prepare("UPDATE visit_services SET lab_rerun_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ? AND lab_rerun_at IS NULL").run(line.id);
    // Список дня «новые пробы» (orders-day.js, NEW) отдаёт строку, которой нет в учёте отданного:
    // строка уходит из учёта — повтор попадёт в следующий список «новые» один раз (учёт тут же
    // запомнит её снова). Вопрос о пробирке (ONE) учёта не читает.
    const rows = db.prepare('SELECT id, line_ids FROM lab_device_orders_sent WHERE line_ids IS NOT NULL').all();
    const set = db.prepare('UPDATE lab_device_orders_sent SET line_ids = ? WHERE id = ?');
    for (const r of rows) {
      let ids;
      try { ids = JSON.parse(r.line_ids); } catch { continue; }
      if (!Array.isArray(ids) || !ids.map(Number).includes(line.id)) continue;
      set.run(JSON.stringify(ids.map(Number).filter((x) => x !== line.id)), r.id);
    }
    return { ok: true, lab_rerun_at: db.prepare('SELECT lab_rerun_at FROM visit_services WHERE id = ?').get(line.id).lab_rerun_at };
  })();
}

/** «Отменить» повтор: { visit_service_id } → { ok }. Отметки нет — ничего не меняется. */
export function labRerunCancel(db, args, user) {
  guard(user);
  const line = lineOf(db, args);
  db.prepare('UPDATE visit_services SET lab_rerun_at = NULL WHERE id = ? AND lab_rerun_at IS NOT NULL').run(line.id);
  return { ok: true };
}
