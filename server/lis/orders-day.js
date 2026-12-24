// LIS_TWO_WAY_V1 (владелец, 2026-12-23, D3) — СПИСОК ДНЯ ДЛЯ ПРИБОРА
// (docs/specs/2026-12-23-lis-two-way-design.md, 2.4).
//
// Прибор без сканера спрашивает «все пробы дня» (DAY) или «новые с прошлого
// раза» (NEW). Номер пробы в списке — этикетка дня (LAB_ONE_BARCODE_V1; с
// LAB_PATIENT_BARCODE_V1 — дня ПАЦИЕНТА: все его визиты этого дня в этом здании),
// ТОТ ЖЕ номер, что печатает карточка лаборатории (todayLabels ниже): в режиме
// DAY пробирку ставят по нему. Каждая проба проверяется ТЕМ ЖЕ worklistLines,
// что и вопрос об одной пробирке: что приём не примет, в список не идёт (в том
// числе «неоднозначно» — пробирки повторного забора и мочи со своими этикетками).
import { worklistLines } from './ingest.js';
import { dayLabels, tubeDeviceMap, TUBE_STATUSES, patientDayKey } from '../../public/js/admin/views/lab-tube.js';   // patientDayKey: LAB_PATIENT_BARCODE_V1
import { isLabService, deptKindMap, typeNameMap } from '../../public/js/admin/views/lab-service.js';
import { refundedOpenLineIds } from '../services/domain/pay-releases.js';
import { labScopeOf, labScopeWhere } from '../services/domain/buildings.js';
import { today, localDate } from '../services/domain/day.js';

export const DAY_LIST_MAX = 100;
const KEEP_DAYS = 7;
const REFUND_CHUNK = 500;

/**
 * LIS_TWO_WAY_V1 (ревью) — номера этикеток дня визита на сегодня — ТЕ ЖЕ, что
 * печатает карточка лаборатории (laboratory.js visitDays → lab-tube.js
 * dayLabels): тот же модуль, те же строки. ДЕРЖАТЬ В НОГУ с lab-tube.js и
 * laboratory.js:
 *   • строки визита — лабораторные по isLabService (lab-service.js), как у
 *     очереди; граница здания — настройка лаборатории (scopeQuery ↔ labScopeWhere);
 *   • номер — dayLabels: самая старая открытая оплаченная строка дня
 *     (TUBE_STATUSES) без строк «услуга возвращена» (rpc refunded_lines ↔
 *     refundedOpenLineIds — skipIds карточки);
 *   • день строки — tubeDay: позднейшее из «создана», «записана», «день
 *     визита», не позже сегодня. Местные даты считает SQLite (localDate), как
 *     приём (ingest.js orderAge), — tubeDay получает уже 'YYYY-MM-DD'.
 *   • LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24, D1) — номер на ДЕНЬ
 *     ПАЦИЕНТА: строки группируются по ключу карточки lab-tube.js patientDayKey
 *     (пациент + здание строки; визит без пациента — сам визит), а не по визиту;
 *     строки — все открытые строки пациентов (и визитов), у которых сегодня есть
 *     строка; день каждой строки — день ЕЁ визита (visitDateOf). Приём разрешает
 *     номер в тот же набор (ingest.js patientDayLabSides).
 * @returns {Array<{label:string, lineId:number}>}  по возрастанию номера строки
 */
function todayLabels(db, t) {
  const holes = TUBE_STATUSES.map(() => '?').join(',');
  const scope = labScopeWhere(db, labScopeOf(db), 'visit_services', 'vs');
  // LAB_PATIENT_BARCODE_V1 — сегодняшний набор: визиты и ПАЦИЕНТЫ, у которых сегодня есть открытая строка.
  const rows = db.prepare(`WITH today_lines AS (
                             SELECT d.visit_id, dv.patient_id FROM visit_services d LEFT JOIN visits dv ON dv.id = d.visit_id
                              WHERE d.status IN (${holes})
                                AND (${localDate('d.created_at')} = ? OR ${localDate('d.scheduled_at')} = ? OR ${localDate('dv.visit_date')} = ?))
                           SELECT vs.id, vs.visit_id, vs.status, vs.service_id, vs.sample_collected_at, vs.sync_origin, v.patient_id,
                                  ${localDate('vs.created_at')} AS created_at, ${localDate('vs.scheduled_at')} AS scheduled_at,
                                  ${localDate('v.visit_date')} AS visit_day,
                                  s.name, s.specimen, s.is_lab, s.type, s.department_id, s.type_id
                             FROM visit_services vs
                             JOIN services s ON s.id = vs.service_id
                             LEFT JOIN visits v ON v.id = vs.visit_id
                            WHERE vs.status IN (${holes})${scope}
                              AND (vs.visit_id IN (SELECT visit_id FROM today_lines)
                                   OR v.patient_id IN (SELECT patient_id FROM today_lines WHERE patient_id IS NOT NULL))
                            ORDER BY vs.id`).all(...TUBE_STATUSES, t, t, t, ...TUBE_STATUSES);
  if (!rows.length) return [];
  const panels = db.prepare('SELECT id, service_id, device_id, active FROM lab_panels WHERE active = 1').all();
  const withPanel = new Set(panels.map((p) => p.service_id));
  const lookups = {
    deptKindById: deptKindMap(db.prepare('SELECT id, kind FROM departments').all()),
    typeNameById: typeNameMap(db.prepare('SELECT id, name FROM service_types').all()),
    hasPanel: (id) => withPanel.has(id),
  };
  const lab = rows.filter((r) => isLabService({ id: r.service_id, type: r.type, is_lab: r.is_lab, department_id: r.department_id, type_id: r.type_id }, lookups));
  const skipIds = new Set();
  for (let i = 0; i < lab.length; i += REFUND_CHUNK) {
    for (const id of refundedOpenLineIds(db, lab.slice(i, i + REFUND_CHUNK).map((r) => r.id))) skipIds.add(id);
  }
  const deviceByService = tubeDeviceMap(panels);
  // LAB_PATIENT_BARCODE_V1 — тот же ключ, что у карточки: patientDayKey по карте visit_id → пациент.
  const patientMap = new Map();
  for (const r of lab) if (r.visit_id != null && !patientMap.has(r.visit_id)) patientMap.set(r.visit_id, { visit_date: r.visit_day, patient: { id: r.patient_id } });
  const byPatient = new Map();
  for (const r of lab) {
    const k = patientDayKey(r, patientMap);
    if (!byPatient.has(k)) byPatient.set(k, []);
    byPatient.get(k).push({ ...r, services: { name: r.name, specimen: r.specimen, is_lab: r.is_lab } });
  }
  const out = [];
  for (const list of byPatient.values()) {
    const d = dayLabels(list, { deviceByService, skipIds, visitDateOf: (r) => r.visit_day, today: t }).find((x) => x.day === t);
    if (d && d.code) out.push({ label: d.code, lineId: d.lineId });
  }
  return out.sort((a, b) => a.lineId - b.lineId);
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {object} device  строка lab_devices
 * @param {{onlyNew?:boolean, max?:number}} [o]
 * @returns {{samples:Array<{number:string, patient:object, specimen:string, codes:string[]}>, more:boolean, reason?:string}}
 */
export function dayList(db, device, { onlyNew = false, max = DAY_LIST_MAX } = {}) {
  const t = today(db);
  const keys = todayLabels(db, t);
  // Отданные этому прибору сегодня: NEW их пропускает; учёт дописывает только новые (ревью: DAY множил строки).
  const sentToday = new Set(db.prepare(`SELECT barcode FROM lab_device_orders_sent WHERE device_id = ? AND ${localDate('sent_at')} = ?`).all(device.id, t).map((r) => r.barcode));
  const hasValue = db.prepare("SELECT 1 FROM lab_results WHERE visit_service_id = ? AND TRIM(COALESCE(value, '')) <> '' LIMIT 1");
  const samples = [];
  let more = false;
  for (const { label } of keys) {
    if (onlyNew && sentToday.has(label)) continue;
    const w = worklistLines(db, { deviceId: device.id, orderId: Number(label), bare: true, shown: label });
    if (!w.ok || w.lineIds.some((lineId) => hasValue.get(lineId))) continue;
    if (samples.length >= max) { more = true; break; }
    samples.push({ number: label, patient: w.patient, specimen: w.specimen, codes: w.codes });
  }
  if (!samples.length) return { samples, more: false, reason: 'empty' };
  const mark = db.prepare('INSERT INTO lab_device_orders_sent (device_id, barcode) VALUES (?, ?)');
  db.transaction(() => {
    for (const s of samples) if (!sentToday.has(s.number)) mark.run(device.id, s.number);
    db.prepare("DELETE FROM lab_device_orders_sent WHERE device_id = ? AND sent_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)").run(device.id, '-' + KEEP_DAYS + ' days');
  })();
  return { samples, more };
}
