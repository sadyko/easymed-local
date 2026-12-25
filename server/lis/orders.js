// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — EASY-MED ОТВЕЧАЕТ НА ВОПРОС ПРИБОРА
// (docs/specs/2026-12-23-lis-two-way-design.md, разделы 2.3–2.6).
//
// Вопрос приходит от переадресатора (ZQO^Z01, orders-wire.js) на порт
// анализаторов. Тесты пробирки — по ТЕМ ЖЕ правилам, по которым приём примет её
// результат (ingest.js worklistLines): одно правило, а не копия. Прибор здесь
// не заводится и не присваивается: вопрос — не результат. Имени пациента нет
// ни в строке «Последний вопрос», ни в журнале сообщений.
import { parseZqo, buildZro } from './orders-wire.js';
import { worklistLines } from './ingest.js';
import { normaliseProxyBarcode } from './lisproxy-form.js';
import { recordMessage, touchDevice } from './inbox.js';
import { AUTOLUMO } from './lisproxy.js';
import { dayList } from './orders-day.js';

/** Причина «заказов нет» словами — для строки журнала сообщений (экран переводит код сам). */
export const REASON_RU = Object.freeze({
  unknown: 'номер не найден', not_lab: 'услуга не лабораторная', unpaid: 'не оплачено',
  cancelled: 'отменено', refunded: 'возврат', released: 'результат уже выдан',
  no_codes: 'у панели нет подтверждённых полей этого прибора', short_number: 'короткий номер — не этикетка Easy-Med',
  ambiguous: 'на пробирке неоднозначно', switched_off: 'выключено «Отдавать заказы прибору»',
  device_unknown: 'прибор не найден, не добавлен или выключен', empty: 'ждущих проб нет',
  stale: 'номер старого или закрытого заказа', other: 'заказ не в работе лаборатории',
  // LAB_RERUN_V1 (решение владельца 2026-12-25) — посчитанную пробирку снова не гоним: повтор — «Повторить».
  done: 'все анализы пробирки уже выполнены — повтор: «Повторить анализ» в Easy-Med',
  // LAB_MERGE_TRAY_V1 — карты пациента объединили, номер напечатан для прежней карты: приём положит пробу в «Привязать».
  merged: 'карты пациента объединены — номер напечатан для прежней карты: пробу привяжите вручную («Привязать»)',
});

const appKey = (s) => String(s == null ? '' : s).trim().toLowerCase();
const SHORT_NUMBER = /^\d{1,7}$/;

/** Строка прибора, который спрашивает, — только поиск, без записи. */
export function findOrdersDevice(db, { peer = '', app = '' } = {}) {
  const ip = String(peer || '').replace(/^::ffff:/, '');
  if (!ip) return null;
  const rows = db.prepare('SELECT * FROM lab_devices WHERE host = ? AND via IS NULL ORDER BY id').all(ip);
  const key = appKey(app);
  const named = key ? rows.find((d) => appKey(d.sending_app) === key) : null;
  if (named) return named;
  const unnamed = rows.filter((d) => !appKey(d.sending_app));
  return rows.length === 1 && unnamed.length === 1 ? unnamed[0] : null;
}

function oneSample(db, device, number) {
  const bc = normaliseProxyBarcode(number, { autolumo: device.profile === AUTOLUMO });
  if (!bc.ok) return { samples: [], reason: SHORT_NUMBER.test(number) ? 'short_number' : 'unknown' };
  const w = worklistLines(db, { deviceId: device.id, orderId: bc.orderId, bare: bc.bare, shown: bc.barcode });
  if (!w.ok) return { samples: [], reason: w.reason || 'other' };
  return { samples: [{ number, patient: w.patient, specimen: w.specimen, codes: w.codes }] };
}

function journalText(n) {
  const head = n.mode === 'ONE' ? 'вопрос прибора о пробе ' + (n.number || '(без номера)') : n.mode === 'NEW' ? 'вопрос прибора: новые пробы дня' : 'вопрос прибора: список дня';
  if (n.samples) return head + (n.mode === 'ONE' ? ' — отдано тестов: ' + n.tests : ' — отдано проб: ' + n.samples);
  return head + ' — заказов нет: ' + (REASON_RU[n.reason] || n.reason);
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} text  ZQO^Z01 целиком
 * @param {{peer?:string, now?:Date}} [o]
 * @returns {{code:'AA', kind:'query', reply:string}}  reply — ZRO^Z02 без кадра MLLP
 */
export function answerOrderQuery(db, text, { peer = '', now = new Date() } = {}) {
  const q = parseZqo(text);
  if (!q.ok) return { code: 'AA', kind: 'query', reply: buildZro({ now, reason: 'unknown' }) };
  const device = findOrdersDevice(db, { peer, app: q.app });
  let res;
  if (!device || Number(device.added) !== 1 || Number(device.enabled) !== 1) res = { samples: [], reason: 'device_unknown' };
  else if (Number(device.orders_out) !== 1) res = { samples: [], reason: 'switched_off' };
  else if (q.mode === 'ONE') res = oneSample(db, device, q.number);
  else res = dayList(db, device, { onlyNew: q.mode === 'NEW' });
  const reply = buildZro({ queryId: q.controlId, app: q.app, now, ...res });
  const tests = res.samples.reduce((n, s) => n + s.codes.length, 0);
  const n = { mode: q.mode, number: q.mode === 'ONE' ? q.number : '', tests, samples: res.samples.length, reason: res.samples.length ? '' : res.reason || 'unknown' };
  if (device) {
    db.prepare('UPDATE lab_devices SET last_query_at = ?, last_query_note = ? WHERE id = ?')
      .run(now.toISOString().replace(/\.\d{3}Z$/, 'Z'), JSON.stringify(n), device.id);
  }
  recordMessage(db, { deviceId: device ? device.id : null, peer, raw: text, sampleId: n.number, visitServiceId: null,
    status: 'unmatched', detail: journalText(n), kind: 'query', resolved: true });
  if (device) touchDevice(db, device.id);
  return { code: 'AA', kind: 'query', reply };
}
