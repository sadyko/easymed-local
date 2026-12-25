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
import { worklistLines, mergeLineCodes } from './ingest.js';   // mergeLineCodes: LAB_PATIENT_BARCODE_V1
import { deviceProfiles } from './ingest.js';   // LAB_LATER_DRAW_V1 (ревью R7, F3) — модели приборов панелей, как у приёма
import { dayLabels, tubeDeviceMap, TUBE_STATUSES, patientDayKey } from '../../public/js/admin/views/lab-tube.js';   // patientDayKey: LAB_PATIENT_BARCODE_V1
import { drawnAt } from '../../public/js/shared/lab-draw.js';   // LAB_LATER_DRAW_V1 — момент забора строки, как у карточки и приёма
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
 *   • ревью P4, F3 — пробирки со своей этикеткой (lab-tube.js dayLabels own: повторный
 *     забор, моча + другой материал на одном приборе) — отдельными пробами списка, своим
 *     номером и своими строками; у номера дня — строки остальных его пробирок. Прежде
 *     список отдавал номер дня и на вечернюю пробирку повторного забора, а приём по нему
 *     отвечал «неоднозначно».
 *   • LAB_LATER_DRAW_V1 (решение владельца 2026-12-24) — и поздний забор (анализ, назначенный после
 *     того, как пробирку его прибора уже взяли) — отдельной пробой со своим номером; номер дня — без
 *     его строк. Моменты забора — и у выданных строк сегодняшнего дня (они читаются тоже, в пробы не
 *     идут: пробирки — только TUBE_STATUSES).
 * @returns {Array<{label:string, lineId:number, rowIds:number[]}>}  по возрастанию номера строки
 */
function todayLabels(db, t) {
  const holes = TUBE_STATUSES.map(() => '?').join(',');
  const scope = labScopeWhere(db, labScopeOf(db), 'visit_services', 'vs');
  // LAB_PATIENT_BARCODE_V1 — сегодняшний набор: визиты и ПАЦИЕНТЫ, у которых сегодня есть открытая строка.
  // Ревью P4, F4 — визиты набора — один раз (MATERIALIZED): визиты сегодняшних строк и все
  // визиты их пациентов (индекс visits.patient_id); строки — по индексу visit_services.visit_id.
  // Прежнее «visit_id IN … OR patient_id IN …» читало visit_services целиком и разворачивало
  // today_lines дважды (на 500 тыс. строк — 249 мс против 90 мс до номера на пациента; теперь 94).
  const rows = db.prepare(`WITH today_lines AS MATERIALIZED (
                             SELECT d.visit_id, dv.patient_id FROM visit_services d LEFT JOIN visits dv ON dv.id = d.visit_id
                              WHERE d.status IN (${holes})
                                AND (${localDate('d.created_at')} = ? OR ${localDate('d.scheduled_at')} = ? OR ${localDate('dv.visit_date')} = ?)),
                           day_visits AS MATERIALIZED (
                             SELECT visit_id AS id FROM today_lines WHERE visit_id IS NOT NULL
                             UNION
                             SELECT pv.id FROM visits pv WHERE pv.patient_id IN (SELECT patient_id FROM today_lines WHERE patient_id IS NOT NULL))
                           SELECT vs.id, vs.visit_id, vs.status, vs.service_id, vs.sample_collected_at, vs.sync_origin, v.patient_id,
                                  vs.lab_drawn_at, vs.lab_ready_at, vs.lab_swapped_at,
                                  vs.lab_card_moved_at, vs.lab_card_moved_from, vs.lab_card_moved_drawn,
                                  ${localDate('vs.created_at')} AS created_at, ${localDate('vs.scheduled_at')} AS scheduled_at,
                                  ${localDate('v.visit_date')} AS visit_day,
                                  vs.created_at AS created_ts,
                                  (SELECT MIN(lr.created_at) FROM lab_results lr WHERE lr.visit_service_id = vs.id) AS first_result_at,
                                  s.name, s.specimen, s.is_lab, s.type, s.department_id, s.type_id, s.tube_color
                             FROM visit_services vs
                             JOIN services s ON s.id = vs.service_id
                             LEFT JOIN visits v ON v.id = vs.visit_id
                            WHERE (vs.status IN (${holes})
                                   OR (vs.status = 'completed' AND (${localDate('vs.created_at')} = ? OR ${localDate('vs.scheduled_at')} = ? OR ${localDate('v.visit_date')} = ?)))${scope}
                              AND vs.visit_id IN (SELECT id FROM day_visits)
                            ORDER BY vs.id`).all(...TUBE_STATUSES, t, t, t, ...TUBE_STATUSES, t, t, t);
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
    const k = patientDayKey(r, patientMap, t);   // ревью P4, F2 — визит позже сегодня — свой ключ (визита)
    if (!byPatient.has(k)) byPatient.set(k, []);
    byPatient.get(k).push({ ...r, services: { name: r.name, specimen: r.specimen, is_lab: r.is_lab, tube_color: r.tube_color } });
  }
  // LAB_LATER_DRAW_V1 — поздний забор, как у карточки и приёма: создана — полный момент (created_at
  // здесь — местный день), взята — «Проба взята» или первый результат (MIN lab_results.created_at).
  // Ревью R6 (D-R6-1, D-R6-2) — «Проба взята» и «отпущена в лабораторию» — по часам сервера (мигр. 308).
  // Ревью R7 — «услугу заменили» — lab_swapped_at строки (мигр. 309, F2: dayDraws берёт его сам);
  // заборы и группы — по модели прибора (F3): profileOf — как у приёма (ingest.js deviceProfiles).
  const profiles = deviceProfiles(db, panels);
  const draw = { createdAtOf: (r) => r.created_ts, readyAtOf: (r) => r.lab_ready_at, drawnAtOf: (r) => drawnAt(r, r.first_result_at),
    profileOf: (id) => profiles.get(Number(id)) || null };
  const out = [];
  for (const list of byPatient.values()) {
    const d = dayLabels(list, { deviceByService, skipIds, visitDateOf: (r) => r.visit_day, today: t, ...draw }).find((x) => x.day === t);
    if (!d || !d.code) continue;
    // Ревью P4, F3 — пробирки со своей этикеткой — свои пробы списка; номеру дня — остальные строки.
    const own = d.own || [];
    const ownIds = new Set(own.flatMap((o) => o.rowIds));
    const dayRows = d.rowIds.filter((id) => !ownIds.has(id));
    if (dayRows.length) out.push({ label: d.code, lineId: d.lineId, rowIds: dayRows });
    for (const o of own) out.push({ label: o.code, lineId: Number(o.code), rowIds: o.rowIds.slice() });
  }
  return out.sort((a, b) => a.lineId - b.lineId || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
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
  // Отданные этому прибору сегодня (номер → строки заказа): учёт дописывает, а не множит (ревью: DAY множил строки).
  const sentToday = sentTodayOf(db, device.id, t);
  const samples = [];
  const given = [];   // LAB_PATIENT_BARCODE_V1 — строки заказа каждой пробы списка (для учёта)
  let more = false;
  for (const { label, rowIds } of keys) {
    // Ревью P4, F3 — своя этикетка пробирки (8 цифр не из ряда 9…) идёт путём этикетки
    // строки, как на приборе; номер дня — путём номера дня.
    const w = worklistLines(db, { deviceId: device.id, orderId: Number(label), bare: true, shown: label });
    if (!w.ok) continue;
    // LAB_PATIENT_BARCODE_V1 — номер на пациента в день: днём во втором визите добавляют
    // анализ того же прибора под тем же номером. Отдаются тесты прибора БЕЗ значения;
    // значения у всех тестов — номера в списке нет. Значений нет ни у одного — как
    // прежде: все тесты номера. LAB_RERUN_V1 — и тесты строк, отмеченных «Повторить»
    // (worklistLines отдаёт их в waiting, пока прибор не прислал значения после отметки).
    // Ревью P4b, G3 — «без значения» — по тесту (lineCodes[].waiting, ingest.js
    // analyteDue): «Биохимия» с глюкозой, но без креатинина отдаёт креатинин и не
    // выпадает из списка насовсем. Прежде — по строке (ревью P4, F1).
    // Ревью P4, F3 — и только строки этой пробы списка (rowIds): у номера дня — без
    // пробирок со своей этикеткой, у своей этикетки — строки её пробирки.
    const mine = new Set(rowIds);
    const waiting = w.lineCodes.filter((l) => mine.has(l.lineId) && l.waiting.length)
      .map((l) => ({ lineId: l.lineId, codes: l.waiting, specimen: l.specimen }));
    // NEW: номер сегодня не отдавали — все ждущие строки; отдавали — только ждущие
    // строки, которых в учёте ещё нет. Учёт до мигр. 306 строк не помнит (null): что
    // ушло, неизвестно — номер ещё раз со всеми ждущими строками (один раз: учёт
    // тут же запомнит строки).
    const sent = sentToday.get(label);
    const give = onlyNew && sent && sent.lines ? waiting.filter((l) => !sent.lines.has(l.lineId)) : waiting;
    if (!give.length) continue;
    if (samples.length >= max) { more = true; break; }
    samples.push({ number: label, patient: w.patient, specimen: give[0].specimen, codes: mergeLineCodes(give) });
    given.push(give.map((l) => l.lineId));
  }
  if (!samples.length) return { samples, more: false, reason: 'empty' };
  const add = db.prepare('INSERT INTO lab_device_orders_sent (device_id, barcode, line_ids) VALUES (?, ?, ?)');
  const set = db.prepare('UPDATE lab_device_orders_sent SET line_ids = ? WHERE id = ?');
  const drop = db.prepare('DELETE FROM lab_device_orders_sent WHERE id = ?');
  db.transaction(() => {
    samples.forEach((s, i) => {
      const sent = sentToday.get(s.number);
      if (!sent) { add.run(device.id, s.number, JSON.stringify(given[i])); return; }
      // LAB_PATIENT_BARCODE_V1 — одна строка учёта на прибор, номер и день: строки дописываются.
      if (sent.lines && !sent.extra.length && given[i].every((id) => sent.lines.has(id))) return;
      set.run(JSON.stringify([...new Set([...(sent.lines || []), ...given[i]])].sort((a, b) => a - b)), sent.id);
      for (const id of sent.extra) drop.run(id);
    });
    db.prepare("DELETE FROM lab_device_orders_sent WHERE device_id = ? AND sent_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)").run(device.id, '-' + KEEP_DAYS + ' days');
  })();
  return { samples, more };
}

/**
 * LAB_PATIENT_BARCODE_V1 — учёт отданного этому прибору сегодня: номер →
 * { id — строка учёта, extra — лишние строки того же номера за день (их уберёт
 * запись), lines — Set строк заказа или null: строка учёта до мигр. 306, что ушло —
 * неизвестно }.
 */
function sentTodayOf(db, deviceId, t) {
  const out = new Map();
  for (const r of db.prepare(`SELECT id, barcode, line_ids FROM lab_device_orders_sent WHERE device_id = ? AND ${localDate('sent_at')} = ? ORDER BY id`).all(deviceId, t)) {
    const lines = lineIdsOf(r.line_ids);
    const prev = out.get(r.barcode);
    if (!prev) { out.set(r.barcode, { id: r.id, extra: [], lines }); continue; }
    prev.extra.push(r.id);
    if (prev.lines && lines) for (const id of lines) prev.lines.add(id);
    else prev.lines = null;
  }
  return out;
}

/** line_ids учёта (JSON-список номеров строк) → Set; пусто или не разобрать — null (неизвестно). */
function lineIdsOf(text) {
  if (text == null || text === '') return null;
  try {
    const a = JSON.parse(text);
    return Array.isArray(a) ? new Set(a.map(Number).filter(Number.isFinite)) : null;
  } catch { return null; }
}
