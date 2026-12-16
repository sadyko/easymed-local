// TG_LAB_BATCH_V1 (владелец, 2026-12-16) — КАКИМИ ДОКУМЕНТАМИ АНАЛИЗЫ УХОДЯТ ПАЦИЕНТУ.
//
// Было: бот слал по документу на КАЖДЫЙ анализ — пять анализов, подтверждённых
// одним нажатием, приходили пятью файлами подряд. Правило владельца (2026-11-07,
// п. 8, и 2026-12-16) то же, что у карты пациента и «Документов»:
//   • подтверждены вместе — один документ;
//   • подтверждены порознь — каждый своим документом, пока заказ не готов;
//   • готов ВЕСЬ заказ — один общий документ со всеми анализами заказа.
//
// «Вместе» решает shared/lab-doc-batches.js — одно правило с экранами.
//
// ЗАКАЗ — лабораторные строки одного визита за один день, а не весь визит: у
// стационара визит один на недели, и «общий» документ рос бы с каждым днём.
// Заказ готов, когда в нём нет строки, которую лаборатория ещё делает. Не ждём:
// неоплаченные ('added' — в лабораторию не отпущены), отменённые и возвращённые
// кассой без результата — иначе общий документ не пришёл бы никогда. И УЗИ с
// полями измерений (панель у услуги группы «Диагностика»): его делает врач в
// кабинете, анализы пациента от него не зависят.
//
// Подтверждённость бот, как и раньше, судит по результатам
// (lab_results.verified_at): на бланк идут только подтверждённые показатели.
import { labDocBatches } from '../../../public/js/shared/lab-doc-batches.js';
import { hintedSql } from '../../../public/js/shared/service-route.js';
import { labRouteSql } from '../domain/lab-route-sql.js';
import { refundedOpenLineIds } from '../domain/pay-releases.js';

const IN_WORK = new Set(['queued', 'collected', 'in_progress', 'resulted']);   // laboratory.js LAB_OPEN_STATUSES

const ms = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? t : null; };

// Местный день строки: позднейшее из «создана», «записана», «день визита».
function orderDay(r) {
  let last = null;
  for (const v of [r.created_at, r.scheduled_at, r.visit_date]) {
    // «2026-12-16» без времени — местный день, а не полночь UTC.
    const t = ms(/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v + 'T00:00:00' : v);
    if (t != null && (last == null || t > last)) last = t;
  }
  if (last == null) return '';
  const d = new Date(last);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

/** Ссылка на документ по номерам его анализов; один анализ — прежняя 'lab:25'. */
export function labRef(ids) {
  return ids.length === 1 ? 'lab:' + ids[0] : 'labs:' + ids.join(',');
}

/** Номера анализов из 'lab:25' / 'labs:25,26'; не то — []. */
export function labRefIds(ref) {
  const m = /^labs?:(\d+(?:,\d+)*)$/.exec(String(ref || ''));
  return m ? m[1].split(',').map(Number).filter((n) => n > 0) : [];
}

/**
 * Документы анализов — пациента ({patientId}) или визитов, где что-то
 * подтверждено после since ({since}: ISO).
 * @returns {Array<{ref:string, orderIds:number[], names:string[], patientId:number, visitId:number,
 *                  complete:boolean, readyAt:string, lastAt:number|null}>}
 *   complete — заказ готов целиком; readyAt — когда подтверждён документ;
 *   lastAt — последнее подтверждение ЗАКАЗА (мс): по нему рассылка ждёт, пока
 *   лаборант закончит.
 */
export function labDocs(db, { patientId = null, since = null } = {}) {
  const lab = labRouteSql(db, 's');
  const scope = patientId != null
    ? { sql: 'v.patient_id = ?', params: [patientId] }
    : { sql: `vs.visit_id IN (SELECT x.visit_id FROM lab_results r JOIN visit_services x ON x.id = r.visit_service_id
                               WHERE r.verified_at IS NOT NULL AND r.verified_at > ?)`, params: [since || ''] };
  const rows = db.prepare(
    `SELECT vs.id, vs.visit_id, vs.status, vs.verified_at, vs.created_at, vs.scheduled_at, v.visit_date, v.patient_id,
            COALESCE(s.name, 'Лабораторное исследование') AS name,
            (SELECT MAX(lr.verified_at) FROM lab_results lr WHERE lr.visit_service_id = vs.id) AS confirmed_at,
            (${lab.sql} OR (${hintedSql('s')} AND EXISTS (SELECT 1 FROM lab_panels p WHERE p.service_id = vs.service_id AND p.active = 1))) AS is_lab_line
       FROM visit_services vs
       JOIN visits v ON v.id = vs.visit_id
       LEFT JOIN services s ON s.id = vs.service_id
      WHERE ${scope.sql}
      ORDER BY vs.id`).all(...lab.params, ...scope.params);

  const orders = new Map();
  for (const r of rows) {
    const working = !r.confirmed_at && r.is_lab_line && IN_WORK.has(r.status);
    if (!r.confirmed_at && !working) continue;
    const key = r.visit_id + '|' + orderDay(r);
    if (!orders.has(key)) orders.set(key, { done: [], working: [] });
    orders.get(key)[r.confirmed_at ? 'done' : 'working'].push(r);
  }

  const out = [];
  for (const [key, o] of orders) {
    if (!o.done.length) continue;
    let waiting = o.working.map((r) => r.id);
    if (waiting.length) {
      const refunded = new Set(refundedOpenLineIds(db, waiting, { withoutResult: true }));
      waiting = waiting.filter((id) => !refunded.has(id));
    }
    const byId = new Map(o.done.map((r) => [Number(r.id), r]));
    const stamp = (r) => r.verified_at || r.confirmed_at;
    const complete = waiting.length === 0;
    const sets = complete ? [[...byId.keys()]]
      : labDocBatches(o.done.map((r) => ({ id: r.id, visitId: key, status: 'completed', verifiedAt: stamp(r) }))).map((b) => b.orderIds);
    const lastOf = (list) => list.reduce((a, r) => (a == null || (ms(stamp(r)) || 0) > (ms(stamp(a)) || 0) ? r : a), null);
    const last = lastOf(o.done);
    for (const ids of sets) {
      const list = ids.map((id) => byId.get(id));
      out.push({
        ref: labRef(ids), orderIds: ids, names: list.map((r) => r.name),
        patientId: list[0].patient_id, visitId: list[0].visit_id,
        complete, readyAt: stamp(lastOf(list)), lastAt: ms(stamp(last)),
      });
    }
  }
  return out.sort((a, b) => (ms(a.readyAt) || 0) - (ms(b.readyAt) || 0) || a.orderIds[0] - b.orderIds[0]);
}
