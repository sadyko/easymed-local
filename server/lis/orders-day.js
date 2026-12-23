// LIS_TWO_WAY_V1 (владелец, 2026-12-23, D3) — СПИСОК ДНЯ ДЛЯ ПРИБОРА
// (docs/specs/2026-12-23-lis-two-way-design.md, 2.4).
//
// Прибор без сканера спрашивает «все пробы дня» (DAY) или «новые с прошлого
// раза» (NEW). Номер пробы в списке — этикетка дня визита (LAB_ONE_BARCODE_V1),
// и каждая проба проверяется ТЕМ ЖЕ worklistLines, что и вопрос об одной
// пробирке: что приём не примет, в список не идёт (в том числе «неоднозначно»
// — пробирки повторного забора и мочи со своими этикетками).
import { worklistLines } from './ingest.js';
import { dayLabelValue } from '../../public/js/shared/lab-day-label.js';
import { today, localDate } from '../services/domain/day.js';

export const DAY_LIST_MAX = 100;
/** Открытые оплаченные статусы — те же, по которым карточка выбирает строку этикетки дня. */
const DAY_KEY_STATUSES = Object.freeze(['queued', 'collected', 'in_progress', 'resulted']);
const KEEP_DAYS = 7;

/**
 * @param {import('better-sqlite3').Database} db
 * @param {object} device  строка lab_devices
 * @param {{onlyNew?:boolean, max?:number}} [o]
 * @returns {{samples:Array<{number:string, patient:object, specimen:string, codes:string[]}>, more:boolean, reason?:string}}
 */
export function dayList(db, device, { onlyNew = false, max = DAY_LIST_MAX } = {}) {
  const t = today(db);
  const holes = DAY_KEY_STATUSES.map(() => '?').join(',');
  const keys = db.prepare(`SELECT MIN(vs.id) AS id FROM visit_services vs
                             JOIN services s ON s.id = vs.service_id AND s.is_lab = 1
                             JOIN visits v ON v.id = vs.visit_id
                            WHERE vs.status IN (${holes})
                              AND (${localDate('v.visit_date')} = ? OR ${localDate('vs.created_at')} = ?)
                            GROUP BY vs.visit_id ORDER BY 1`).all(...DAY_KEY_STATUSES, t, t);
  const sentToday = onlyNew
    ? new Set(db.prepare(`SELECT barcode FROM lab_device_orders_sent WHERE device_id = ? AND ${localDate('sent_at')} = ?`).all(device.id, t).map((r) => r.barcode))
    : new Set();
  const hasValue = db.prepare("SELECT 1 FROM lab_results WHERE visit_service_id = ? AND TRIM(COALESCE(value, '')) <> '' LIMIT 1");
  const samples = [];
  let more = false;
  for (const { id } of keys) {
    const label = dayLabelValue(id);
    if (!label || sentToday.has(label)) continue;
    const w = worklistLines(db, { deviceId: device.id, orderId: Number(label), bare: true, shown: label });
    if (!w.ok || w.lineIds.some((lineId) => hasValue.get(lineId))) continue;
    if (samples.length >= max) { more = true; break; }
    samples.push({ number: label, patient: w.patient, specimen: w.specimen, codes: w.codes });
  }
  if (!samples.length) return { samples, more: false, reason: 'empty' };
  const mark = db.prepare('INSERT INTO lab_device_orders_sent (device_id, barcode) VALUES (?, ?)');
  db.transaction(() => {
    for (const s of samples) mark.run(device.id, s.number);
    db.prepare("DELETE FROM lab_device_orders_sent WHERE device_id = ? AND sent_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)").run(device.id, '-' + KEEP_DAYS + ' days');
  })();
  return { samples, more };
}
