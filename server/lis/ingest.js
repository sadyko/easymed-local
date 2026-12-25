// LIS_INGEST_V1 — приём: найти заказ, применить ПОДТВЕРЖДЁННОЕ сопоставление,
// записать, продвинуть статус до «Проверить и выдать».
//
// Здесь держатся решения владельца и инварианты безопасности пациента. Менять
// поведение этого файла, не поправив
// docs/specs/2026-09-10-lis-analyzer-ingest-design.md, нельзя:
//
//   Инвариант 1  машина печатает, подписывает человек — verified_* не трогаем
//   Инвариант 2  ничего не теряется — сырое сообщение сохраняется всегда
//   Инвариант 3  референсы клиники бьют референсы прибора
//   Инвариант 4  имя и единица берутся из панели, а не из провода
//   D4           применяются ТОЛЬКО подтверждённые человеком сопоставления
//   D6           значение прибора замещает набранное руками в ЧЕРНОВИКЕ
//   D7           выданный результат молча не переписывается
//   LIS_MINDRAY_CODES_V1  код бланка сравнивается с компонентом 1 или 2 поля
//                         OBX-3; в лоток — только когда бланк не заполнен
//                         (решение владельца 2026-09-28; server/lis/match.js)
//   LAB_TUBE_ANCHOR_V1    номер пробы — заказ, который прибор не кормит: проба
//                         идёт в заказ того же визита, который он кормит
//                         (решение владельца 2026-10-20; tubeAnchor)
import { parseMessage, mshOf } from './hl7.js';
import { recordMessage, touchDevice, SERIES_PENDING_PREFIX } from './inbox.js';   // SERIES_PENDING_PREFIX: LIS_REAL_ANALYZERS_V1_SERIES
import { REATTACHED_NOTE } from './inbox.js';   // LIS_REAL_ANALYZERS_V1 — ревью R2, п. 2
import { planObservations, outcome } from './match.js';   // LIS_MINDRAY_CODES_V1 — правило сопоставления и лотка
import { planSeries, seriesOutcome, SERIES_WINDOW_MS } from './match.js';   // LIS_REAL_ANALYZERS_V1_SERIES — бланк по серии сообщений
import { SERIES_MAX_MESSAGES } from './match.js';   // LIS_REAL_ANALYZERS_V1 — ревью R2, п. 9
import { sameValue, SERIES_FORM_MAX_AGE_MS } from './match.js';   // LIS_REAL_ANALYZERS_V1 — ревью R3, пп. 6 и 10
import { disputeOf, sameDispute } from './match.js';   // LIS_REAL_ANALYZERS_V1 — ревью R4, п. D
import { guessProfile } from './discover.js';   // LIS_REAL_ANALYZERS_V1 — ревью R4, п. A: модель по имени сообщения и прибора панели
// CRM_REAL_BOOKING_V1 — работа над пациентом это доказательство его прихода.
import { crmServiceEvidence } from '../services/crm/visit-status.js';
// LIS_REAL_ANALYZERS_V1_SAMPLE — провод прибора: номер пробы и строки теста из
// нужных полей (wire.js); профиль называет провод.
import { readResult, pickMessageSample, wireFor, wireDecision } from './wire.js';   // pickMessageSample: LIS_REAL_ANALYZERS_V1, ревью R1, п. 1; wireDecision: ревью R2, п. 12
import { decimalPoint } from './wire.js';   // LIS_VENDOR_EXACT_V1 (D0) — десятичная запятая на любом проводе
import { readEnvelope } from './wire.js';
import { BARCODE_DIGITS, labelBarcodeNumber } from './wire.js';   // LAB_BARCODE_DIGITS_V1 — штрихкод этикетки: 8 цифр
import { forwarderLike } from './wire.js';   // LIS_PROXY_V1 (ревью I2/I3)   // LIS_VENDOR_EXACT_V1 (п. 6) — служебное сообщение к пациенту не идёт и при прямом вызове
import { planTube, tubeOutcome, heldChangeText, resentText } from './match.js';   // LIS_VENDOR_EXACT_V1 — D3 (пробирка — услуги визита) и N1 (повтор)
import { acceptedChangeText, requestedChangeText } from './match.js';   // LIS_HELD_ATTACH_V1 — «повтор» принят «Привязать»
import { getProfile } from './profiles/index.js';
import { PROXY_NOT_TUBE, PROXY_QUIET_PREFIX } from './lisproxy-form.js';   // LIS_PROXY_V1
import { unusedText } from './match.js';   // LIS_PROXY_V1 — справка гематологии
import { LAB_RESULT_STATUSES } from '../services/visit-status-guard.js';   // LIS_REAL_ANALYZERS_V1 — ревью R7, п. 1: ворота лаборатории, общие с ручным вводом
import { today, localDate } from '../services/domain/day.js';
import { refundedWithoutResult } from '../services/domain/pay-releases.js';   // REFUND_ANY_V1 — «по заказу возврат»
import { specimenKey } from '../../public/js/shared/specimen-key.js';   // LAB_TUBE_LABEL_V1 — одно правило материала для приёма и этикетки
import { BARE_ID_MAX_AGE_DAYS } from '../../public/js/shared/lab-label-age.js';   // LAB_TUBE_LABEL_V1 (ревью U11, L6) — один срок голого номера для приёма и этикетки
import { dayLabelLine, dayLabelValue } from '../../public/js/shared/lab-day-label.js';   // LAB_ONE_BARCODE_V1 — один номер на день визита
import { roundHalfUp2, labRoundOn, labReadingOf } from '../../public/js/shared/lab-round.js';   // LAB_ROUND_V1 — до 2 знаков, полное — в raw_value; labReadingOf — ревью S3, L-2
import { noReadSample } from '../../public/js/shared/lab-scan.js';   // LAB_SCAN_BIND_V1 — «Inv.…»: штрихкод не прочитан (общее с лотком)
import { dayDraws, dayLabels, tubeDeviceMap } from '../../public/js/admin/views/lab-tube.js';   // LAB_LATER_DRAW_V1 — пробирки и поздние заборы дня — те же, что у карточки
import { lineLabelCode } from '../../public/js/admin/views/lab-tube.js';   // LAB_MERGE_TRAY_V1 — какой номер карточка печатает для строки сейчас
import { cardMoveKey } from '../../public/js/shared/lab-draw.js';   // LAB_MERGE_TRAY_V1 — строка пришла с другой карты (мигр. 311)
import { drawnAt } from '../../public/js/shared/lab-draw.js';   // LAB_LATER_DRAW_V1 — момент забора строки
import { refundedOpenLineIds } from '../services/domain/pay-releases.js';   // LAB_LATER_DRAW_V1 — skipIds карточки (rpc refunded_lines)

/**
 * LIS_REAL_ANALYZERS_V1_SAMPLE — номер пробы БЕЗ «LAB-» (голые цифры)
 * принимается, только если заказ ОТКРЫТ и создан не раньше, чем
 * BARE_ID_MAX_AGE_DAYS дней назад по местному календарному дню клиники
 * (решение владельца 2026-10-01, вопрос 3 спецификации — изменён против её
 * рекомендации «только в работе лаборатории»).
 *
 * Открытый — не выдан, не отменён и не закрыт иначе: ровно статусы очереди
 * лаборатории («Открытые» + «Не оплачено», laboratory.js; мигр. 041). queued
 * здесь обязателен: лаборатория часто не нажимает «Забор пробы», и заказ стоит
 * в queued, когда пробирка уже в анализаторе.
 *
 * От чего защищает: номер места в штативе, порядковый номер прогона,
 * автоматический номер гематологии — маленькие числа, и они совпадают со
 * старыми заказами первых дней клиники, почти всегда выданными. Окно 7 дней и
 * открытый статус отсекают и их, и выданный чужой бланк (D7 его бы не
 * переписал, но сообщение легло бы рядом с чужим пациентом в ленте).
 * Этикетка LAB- этому правилу не подчиняется: её печатает только Easy-Med.
 *
 * LIS_REAL_ANALYZERS_V1 (ревью R7, п. 1) — «ожидает оплату» (added) правило
 * голых цифр пропускает как открытый, но дальше стоят ворота лаборатории
 * (gateRefusal): голый номер неоплаченного заказа отказывается той же
 * причиной, что и этикетка, — «заказ ещё не оплачен…», без привязки.
 *
 * LAB_TUBE_LABEL_V1 (ревью U11, L6) — само число (7) живёт в
 * public/js/shared/lab-label-age.js: по нему же карточка очереди не печатает
 * этикетку пробирки, чей номер здесь будет отказан. Экспорт отсюда оставлен.
 */
export { BARE_ID_MAX_AGE_DAYS };
const OPEN_LAB_STATUSES = new Set(['added', 'queued', 'collected', 'in_progress', 'resulted']);

// ═══ LIS_VENDOR_EXACT_V1 — ПРАВИЛО ГОЛОГО НОМЕРА: ТОЛЬКО НОМЕР С ЭТИКЕТКИ ═══════
// Решение владельца 2026-10-06, п. 4 (analyzer-research\fix\DECISIONS.md): «Label
// number only». Номер пробы без «LAB-» принимается, только если это номер с
// этикетки Easy-Med так, как он напечатан под штрихкодом: одни цифры, не меньше
// PLAIN_NUMBER_MIN_DIGITS («000123» — заказ 123, lab-doc.js labAccession).
// Короче — номер самого прибора, а не заказа: номера лаборатории на A1000
// (1, 2, 3…), номер контроля («3»), номер прогона BS-240/CL-900i в OBR-3 на
// строке «Другой анализатор (общий HL7)», автоприращение гематологии с «1» —
// раньше такие ложились в открытый свежий заказ ЧУЖОГО пациента. Такая проба
// идёт в «Необработанные», человек привязывает её кнопкой «Привязать».
// Лишние нули впереди («0000000021» — свой цифровой штрихкод пробирки, приёмка
// BS-200 T6b) — тоже не так, как напечатано: Easy-Med дополняет номер нулями
// ровно до 6 цифр. Исключение — переадресатор COM (провод forwarder): старая
// гематология Mindray дополняет номер нулями до ширины своего поля (8 знаков,
// analyzers\forwarder\protocols\mindray-legacy.js).
// Остальное правило прежнее (BARE_ID_MAX_AGE_DAYS выше): заказ открыт, оплачен
// и не старше 7 дней. Этикетка LAB- этим правилом не проверяется.
// Сменить порог — здесь, одной константой. Она равна числу цифр этикетки
// (wire.js LABEL_DIGITS: им узнаются этикетка LAB- и контроль A1000) — менять
// вместе.
export const PLAIN_NUMBER_MIN_DIGITS = 6;

/**
 * LIS_VENDOR_EXACT_V1 (решение владельца 2026-10-06, п. 4) — null: голые цифры
 * пробы — номер с этикетки (дальше — правило «открытый, оплаченный, 7 дней»);
 * иначе — причина словами для «Необработанных». Не цифры — не сюда (wire.js
 * pickSampleId их уже отказал: «не этикетка Easy-Med»).
 */
// LAB_BARCODE_DIGITS_V1 (решение владельца 2026-10-20) — штрихкод этикетки теперь
// одни цифры, 8 знаков («00000123», wire.js labelBarcodeNumber): так, как
// напечатано, — и 8 цифр, и прежние 6 («000123» — номер под штрихкодом прежней
// этикетки LAB-, его набирают руками). Порог PLAIN_NUMBER_MIN_DIGITS — прежний.
function plainNumberRefusal(value, wire) {
  const s = String(value == null ? '' : value).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = PLAIN_NUMBER_MIN_DIGITS;
  if (s.length < n) {
    return 'номер пробы «' + s + '» короче ' + n + ' цифр — на приборе вводите номер с этикетки Easy-Med (' + BARCODE_DIGITS
      + ' цифр под штрихкодом, например 00000123) или сканируйте её; эту пробу привяжите кнопкой «Привязать»';
  }
  const asPrinted = s === String(parseInt(s, 10)).padStart(n, '0') || labelBarcodeNumber(s) != null;
  if (!forwarderLike(wire) && !asPrinted) {   // forwarderLike: LIS_PROXY_V1 — и провода lisproxy*
    return 'номер пробы «' + s + '» — не номер с этикетки Easy-Med: на этикетке номер заказа из ' + BARCODE_DIGITS
      + ' цифр (например 00000123; на прежних этикетках — LAB- и ' + n + ' цифр), а это, возможно, свой штрихкод пробирки — на приборе'
      + ' вводите номер с этикетки Easy-Med или сканируйте её; эту пробу привяжите кнопкой «Привязать»';
  }
  return null;
}
/** LIS_REAL_ANALYZERS_V1 (ревью R5, п. 3) — куда «Привязать» может вернуть опустевший заказ: статусы лаборатории. */
const LAB_SIDE_STATUSES = new Set(['queued', 'collected', 'in_progress']);
/** LIS_REAL_ANALYZERS_V1 (ревью R6, п. 2) — и эти — как были: отменённый и возвращённый заказ таким и остаётся. */
const KEEP_STATUSES = new Set(['cancelled', 'canceled', 'refunded']);

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R6, п. 2) — касса отпустила строку заказа в
 * очередь: ровно то, после чего она переводит строку из «ожидает оплату» в
 * «ждёт забора» (billing.js). Ревью R7, п. 2 — все три пути кассы: счёт
 * оплачен, частично или в долг (record_payment, долг); счёт ПЛАТЕЛЬЩИКУ —
 * сам он остаётся 'unpaid' (createInvoiceForVisit, V3120_FIX FATAL-2); счёт на
 * ноль (FREE_SERVICE_V1, settleZeroTotal). Аннулированный и возвращённый счёт
 * не отпускает ничего.
 * RELEASE_SELECT_V1 (3.25.0) — правило по строке: частичная оплата и долг
 * отпускают только строки, отмеченные кассиром, а этот заказ к прибору пришёл
 * НЕОТПУЩЕННЫМ ('added') и отмечен быть уже не мог (касса отмечает строки в
 * смете). Значит отпустить его может только полная оплата, счёт плательщику или
 * счёт на ноль; частично оплаченный счёт и долг — нет.
 */
function linePaid(db, vsId) {
  const r = db.prepare(`SELECT i.status, i.payer_id, i.total_amount FROM visit_services vs
                          JOIN invoice_items ii ON ii.id = vs.invoice_item_id
                          JOIN invoices i ON i.id = ii.invoice_id
                         WHERE vs.id = ?`).get(vsId);
  if (!r || r.status === 'void' || r.status === 'refunded') return false;
  return r.status === 'paid' || r.payer_id != null || Math.round((Number(r.total_amount) || 0) * 100) <= 0;   // RELEASE_SELECT_V1 — без 'partial' / 'debt'
}

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R7, п. 1) — ворота лаборатории (INPATIENT_MONEY_FIX_V1,
 * правило владельца): прибор, как и ручной ввод (rpc/lab.js saveLabResults),
 * пишет только в заказ из LAB_RESULT_STATUSES. Остальное — в лоток, с
 * причиной словами; не пишется ничего.
 */
const GATE_DETAIL = {
  added: 'заказ ещё не оплачен — результат прибора можно «Привязать» после оплаты',
  cancelled: 'заказ отменён',
  canceled: 'заказ отменён',
  refunded: 'по заказу возврат',
};
// LAB_LATER_DRAW_V1 (ревью R6, находка 5, решение D-R6-4) — код анализа позднего забора пришёл по
// НОМЕРУ ДНЯ: у его пробирки своя этикетка, и номер дня в него не пишет. Было — молча «не
// использованы» (принято, лоток пуст). Теперь — в лоток с этой пометкой у его строки: если анализ
// всё же делали из пробирки номера дня — человек «Привязать». Текст журнала, как соседние, —
// по-русски (лоток показывает detail как есть).
const LATER_DRAW_DETAIL = 'анализ назначен после забора пробирки — у него своя этикетка; если его делали из этой пробирки — «Привязать»';
// LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25) — карты пациента объединили (rpc/patient-merge.js; след —
// мигр. 311). Строка набора пробирки взята на пробирку ПРЕЖНЕЙ карты до объединения — из этой пробирки
// значения не получает (как поздний забор: пометка у строки и лоток).
const MERGED_LINE_DETAIL = 'карты пациента объединены — этот анализ взят на пробирку прежней карты до объединения: из этой пробирки его значения не пишутся; если его делали из неё — «Привязать»';
/** LAB_MERGE_TRAY_V1 — номер напечатан для прежней карты: в лоток целиком (mergedNumberRefusal). */
export const MERGED_NUMBER_TEXT = (label) => 'карты пациента объединены — номер пробы «' + label + '» напечатан для прежней карты (до объединения)'
  + ' и теперь назвал бы и строки другой карты: значения не записаны; привяжите пробу вручную кнопкой «Привязать» (номером заказа)';
/** LAB_MERGE_TRAY_V1 — все строки набора пробирки взяты на пробирку прежней карты: в лоток целиком. */
const MERGED_TUBE_TEXT = (label) => 'карты пациента объединены — номер пробы «' + label + '»: анализы этой пробирки, которые кормит прибор,'
  + ' взяты на пробирку прежней карты до объединения — значения не записаны; привяжите пробу вручную кнопкой «Привязать» (номером заказа)';
// REFUND_ANY_V1 (2026-10-29) — и заказ, за который пациенту вернули деньги
// (касса отпустила строку со счёта с возвратом: pay_refund_releases 'out'), пока
// результата по нему нет: статус у такой строки прежний ('collected',
// 'in_progress'), и по одному статусу прибор её заполнял. Правило то же, что у
// ручного ввода (rpc/lab.js saveLabResults).
function gateRefusal(db, order) {
  if (refundedWithoutResult(db, order.id)) return GATE_DETAIL.refunded;
  if (LAB_RESULT_STATUSES.includes(order.status)) return null;
  return GATE_DETAIL[order.status] || 'заказ не в работе лаборатории (статус «' + (STATUS_WORDS[order.status] || order.status) + '»)';
}
// LIS_TWO_WAY_V1 — причина отказа кодом (спецификация, 2.5): прибору и строке
// «Последний вопрос». Тексты why — прежние, LIS Proxy пишет их в журнал.
const GATE_REASON = new Map([[GATE_DETAIL.added, 'unpaid'], [GATE_DETAIL.cancelled, 'cancelled'], [GATE_DETAIL.refunded, 'refunded']]);
const gateReason = (why) => GATE_REASON.get(why) || 'other';
// LIS_TWO_WAY_V1 (D2) — прибору нужно ФИО: поля фамилии, имени, отчества и full_name целиком.
const PATIENT_OF_VISIT = `SELECT p.date_of_birth, p.gender, p.full_name, p.last_name, p.first_name, p.middle_name
                            FROM visits v JOIN patients p ON p.id = v.patient_id WHERE v.id = ?`;
const NO_PATIENT = Object.freeze({ date_of_birth: null, gender: null, full_name: '', last_name: '', first_name: '', middle_name: '' });
const STATUS_WORDS = {
  added: 'ожидает оплату', queued: 'ждёт забора пробы', collected: 'проба взята',
  in_progress: 'в работе', resulted: 'результаты внесены', completed: 'выдан',
  cancelled: 'отменён', canceled: 'отменён', refunded: 'возвращён',
};
const dmy = (ymd) => (/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || '')) ? ymd.slice(8, 10) + '.' + ymd.slice(5, 7) + '.' + ymd.slice(0, 4) : 'неизвестного дня');

/**
 * null — заказ принимает голые цифры; иначе — причина отказа словами для
 * журнала лотка: закрыт и/или старше 7 дней, номер без LAB-, возможно, это
 * номер места в штативе.
 *
 * LIS_REAL_ANALYZERS_V1 (ревью R1, п. 4) — возраст заказа — от ПОЗДНЕЙШЕГО из:
 * создан (created_at), записан на время (scheduled_at), день визита
 * (visits.visit_date), всё по местному календарному дню. Запись колл-центра и
 * календаря создаёт строку заранее (booking-mirror.js): строка, созданная 10
 * дней назад на СЕГОДНЯШНИЙ визит, иначе отказывалась как «старше 7 дней».
 * Пустое не в счёт.
 *
 * LIS_REAL_ANALYZERS_V1 (ревью R2, п. 4) — день в БУДУЩЕМ (запись на завтра,
 * визит на следующей неделе) старый заказ свежим не делает: в «позднейшее из»
 * идут только дни не позже сегодняшнего. Все три — localDate (date(…,
 * 'localtime')), ровно как читает их остальной код (queue.js: день талона —
 * localDate(COALESCE(scheduled_at, visit_date))): запись колл-центра пишет
 * scheduled_at в ISO с «Z» (booking-lines.js toISOString), время без пояса
 * читается как UTC — как везде.
 */
function bareIdRefusal(db, order, number) {
  const { day, recent } = orderAge(db, order.id);
  const open = OPEN_LAB_STATUSES.has(order.status);
  if (open && recent) return null;
  const why = [];
  if (!open) why.push('закрыт (статус «' + (STATUS_WORDS[order.status] || order.status) + '»)');
  if (!recent) why.push('датирован ' + dmy(day) + ' (позднейшее из: создан, записан, визит) — старше ' + BARE_ID_MAX_AGE_DAYS + ' дней');
  return 'номер пробы «' + number + '» без префикса LAB- указывает на заказ № ' + order.id + ', который '
    + why.join(' и ') + ' — возможно, это номер места в штативе прибора, а не номер пробирки; '
    + 'если проба этого заказа — нажмите «Привязать»';
}

/**
 * День заказа и срок правила голых цифр (bareIdRefusal выше: ревью R1, п. 4;
 * R2, п. 4): day — позднейшее из «создан», «записан», «день визита», не позже
 * сегодняшнего местного дня ('' — не известен); recent — не старше
 * BARE_ID_MAX_AGE_DAYS дней. LAB_TUBE_ANCHOR_V1 (ревью выпуска 3.17.1, M1 и M2)
 * — вынесено из bareIdRefusal: тем же сроком при любом виде номера судятся
 * заказ номера и заказы визита, среди которых ищется пробирка.
 */
function orderAge(db, orderId) {
  const t = today(db);
  const row = db.prepare(`SELECT ${localDate('vs.created_at')} AS c, ${localDate('vs.scheduled_at')} AS s, ${localDate('v.visit_date')} AS v,
                                 date(?, ?) AS cutoff
                            FROM visit_services vs LEFT JOIN visits v ON v.id = vs.visit_id
                           WHERE vs.id = ?`)
    .get(t, '-' + BARE_ID_MAX_AGE_DAYS + ' days', orderId);
  const day = row ? [row.c, row.s, row.v].filter((d) => d && d <= t).sort().pop() || '' : '';
  return { day, recent: !!(row && day && day >= row.cutoff) };
}

/** Строка журнала у сообщения, прогнанного «Привязать» с номером человека. */
const MANUAL = 'привязано вручную';
// LAB_SCAN_BIND_V1 (решение владельца 2026-11-07) — строка журнала пробы, привязанной
// этикеткой, которую отсканировали в «Привязать»: номер — как будто его прислал прибор.
const SCANNED = 'привязано по этикетке пробирки';
// LAB_RERUN_V1 (решение владельца 2026-12-25) — вопрос прибора о пробирке, у которой все тесты посчитаны и
// повтор не заказан: «заказов нет». Повтор нарочно — «Повторить анализ» у анализа в лаборатории.
export const RERUN_DONE_TEXT = 'все анализы этой пробирки уже выполнены — повтор: «Повторить анализ» в Easy-Med';

/**
 * LAB_SCAN_BIND_V1 — этикетка, отсканированная (или набранная) в «Привязать», —
 * номер пробы так, как его прочитал бы провод прибора: 8 цифр этикетки (строки или
 * дня визита) — голые цифры, прежняя «LAB-000123» (и «ДФИ-000123» с русской
 * раскладки) — этикетка LAB-. Иначе null.
 */
export function scannedLabel(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (labelBarcodeNumber(s) != null) return { sampleId: s, value: s, field: '', lab: false, conflict: false };
  const m = /^(?:LAB|ДФИ)-(\d{6,})$/iu.exec(s);
  if (m && Number(m[1]) > 0) return { sampleId: 'LAB-' + m[1], value: 'LAB-' + m[1], field: '', lab: true, conflict: false };
  return null;
}

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — в сообщении значения для строк
 * панели, подтверждённых для другого прибора (или до мигр. 233): в бланк они
 * не идут; что делать. Следом — какие строки. Экран «Панели» у таких строк
 * говорит «подтверждено для другого прибора — подтвердите заново».
 */
const STALE_DETAIL = 'подтверждено для другого прибора — подтвердите заново в «Лаборатория → Панели»: ';

/**
 * Спор о номере пробы — чья проба, не знает никто: номера нет, бланки не
 * трогаются. LIS_REAL_ANALYZERS_V1 (ревью R1, пп. 1 и 2) — и разные номера у
 * разных OBR одного сообщения, и разные этикетки в компонентах одного поля.
 */
const CONFLICT_DETAIL = {
  fields: 'в OBR-2 и OBR-3 разные номера LAB-… — проверьте настройку штрихкода на приборе',
  components: 'в одном поле OBR разные номера LAB-… — проверьте настройку штрихкода на приборе',
  obrs: 'в сообщении пробы с разными номерами — ничего не записано: значения одной пробы легли бы в бланк другой; проверьте настройку прибора',
};

/**
 * LIS_VENDOR_EXACT_V1 (N2) — прибор найден в сети, но ещё не добавлен (added =
 * 0): его модель — догадка по имени, а по модели читаются номер пробы и значения
 * (wire.js). Пробы находки в бланки не идут — и через правило «та же модель»
 * (приёмка BC-5300 N2; проба H проверяющего гематологии: находка «BC-5300»
 * заполнила ОАК). Что делать — словами экрана.
 */
const NOT_ADDED_DETAIL = 'прибор ещё не добавлен — «Анализаторы» → «Добавить прибор» → «Найдены в сети» → «Добавить»';

/** D7 — выданный бланк молча не переписывается (текст прежний). */
const SUPERSEDED_DETAIL = 'результат уже выдан; новый результат требует подтверждения человеком';

/**
 * LIS_VENDOR_EXACT_V1 (п. 6) — служебное сообщение прибора, поданное в приём
 * мимо receive.js (там оно не доходит до приёма): та же строка, что пишет
 * receive.js, — в бланки и лоток не идёт.
 */
const SERVICE_DETAIL = {
  qc: 'контроль качества — в бланки и «Необработанные» не идёт',
  calibration: 'калибровка — в бланки и «Необработанные» не идёт',
  query: 'запрос рабочего списка — к пробам пациентов не относится',
};

/**
 * LIS_VENDOR_EXACT_V1 (D3) — другие заказы визита: открытые и оплаченные —
 * пишутся; ещё не оплаченный и уже выданный — нет (человеку сказано почему);
 * отменённые и возвращённые — не заказы этой пробирки. Сколько заказов визита
 * читать (у стационарного визита их бывает много) — SIBLINGS_MAX.
 */
const OPEN_PAID_STATUSES = new Set(['queued', 'collected', 'in_progress', 'resulted']);
const SIBLINGS_MAX = 100;

/**
 * LIS_VENDOR_EXACT_V1 (п. 5) — сколько ранних строк лотка заказа с этого прибора
 * сверять, когда сообщение заполнило бланк.
 */
const STALE_SCAN_MAX = 20;
/** LIS_VENDOR_EXACT_V1 (п. 5) — строку лотка, закрытую заполненным бланком, разбирает не человек: в журнале — чем. */
const closedNote = (orderId, msgId) => 'закрыто: бланк заказа № ' + orderId + ' заполнен сообщением № ' + msgId;

// LIS_REAL_ANALYZERS_V1_SERIES — строки лотка, остановленные ДО бланка: у
// услуги нет панели или панель не привязана к анализатору (ниже в приёме). У
// них есть заказ и статус unmapped, но в бланк из них не легло ничего, и
// пересчёт по нынешней панели не должен делать вид, что легло.
const BEFORE_BLANK = /^(услуга|панель) «/;

/**
 * LIS_REAL_ANALYZERS_V1_SERIES — ранние сообщения серии заказа (раздел 3
 * спецификации): с приборов той же модели (правило «та же модель» ниже), по
 * этому заказу, за SERIES_WINDOW_MS, вида «результат», applied или unmapped, и
 * в каждом легло хотя бы одно значение. Серия пересчитывается из сырых
 * сообщений тем же проводом (инвариант 2: сырое лежит целиком) — новых колонок
 * и состояния в памяти не нужно. Строки, которых коснулся человек, в серию
 * входят (их значения в бланке), но серия их не переводит.
 * @returns {Array<{id:number, status:string, detail:string, resolved_at:string|null, observations:object[]}>}
 */
/**
 * LIS_REAL_ANALYZERS_V1 (ревью R2, п. 1) — чьи сообщения — «тот же прибор» для
 * серии: у профиля с codesPerInstrument (BS-200: номер теста свой у каждого
 * прибора) — только этот прибор, у прочих — та же модель.
 */
const senderClause = (perInstrument) => (perInstrument ? 'm.device_id = ?' : 'd.profile = ?');

/**
 * LIS_REAL_ANALYZERS_V1_SERIES — ранние сообщения серии заказа (раздел 3
 * спецификации) за SERIES_WINDOW_MS: вида «результат», applied или unmapped, и
 * в каждом легло хотя бы одно значение. Серия пересчитывается из сырых
 * сообщений тем же проводом (инвариант 2: сырое лежит целиком) — новых колонок
 * и состояния в памяти не нужно. Строки, которых коснулся человек, в серию
 * входят (их значения в бланке), но серия их не переводит.
 * LIS_REAL_ANALYZERS_V1 (ревью R2) — не входят строки, перепривязанные
 * человеком к другому заказу (п. 2: их значения сняты из этого бланка); их
 * не больше SERIES_MAX_MESSAGES (п. 9): сверх — overflow, без пересчёта.
 * @returns {{members: Array<{id:number, observations:object[]}>, overflow:boolean}}
 */
function seriesMembers(db, { orderId, deviceId, perInstrument, profileKey, profile, analytes }) {
  const where = `FROM lab_device_messages m
                  JOIN lab_devices d ON d.id = m.device_id
                 WHERE m.visit_service_id = ? AND m.kind = 'result'
                   AND m.status IN ('applied', 'unmapped')
                   AND ${senderClause(perInstrument)}
                   AND instr(COALESCE(m.detail, ''), ?) = 0
                   AND m.received_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)`;
  const args = [orderId, perInstrument ? deviceId : profileKey, REATTACHED_NOTE, '-' + Math.round(SERIES_WINDOW_MS / 1000) + ' seconds'];
  if (db.prepare('SELECT COUNT(*) AS n ' + where).get(...args).n >= SERIES_MAX_MESSAGES) return { members: [], overflow: true };
  const rows = db.prepare('SELECT m.id, m.raw, m.detail ' + where + ' ORDER BY m.id').all(...args);
  const members = [];
  for (const r of rows) {
    if (BEFORE_BLANK.test(String(r.detail || ''))) continue;
    const head = mshOf(r.raw);
    const { observations } = readObs(db, r.raw, wireFor({ profile, facility: head.facility, app: head.app }));   // LAB_ROUND_V1
    if (!planObservations(observations, analytes).fills.length) continue;
    members.push({ id: r.id, observations });
  }
  return { members, overflow: false };
}

/** «Не раньше, чем ms назад» — для SQL, в том же виде, что received_at и entered_at. */
const sinceArg = (ms) => '-' + Math.round(ms / 1000) + ' seconds';

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R2, п. 5) — строки «ждём» этого заказа (тот же
 * прибор или та же модель), которых не касался человек, — и раньше окна: бланк
 * полон — ожидание каждой кончилось.
 * Ревью R3, п. 6 — но не старше суток (SERIES_FORM_MAX_AGE_MS): строка, ждущая
 * с прошлой недели, — другой прогон; она остаётся «серия не дошла до конца».
 */
function waitingRows(db, { orderId, deviceId, perInstrument, profileKey }) {
  return db.prepare(`SELECT m.id, m.detail FROM lab_device_messages m JOIN lab_devices d ON d.id = m.device_id
                      WHERE m.visit_service_id = ? AND m.kind = 'result' AND m.status = 'unmapped' AND m.resolved_at IS NULL
                        AND substr(m.detail, 1, ?) = ? AND ${senderClause(perInstrument)}
                        AND m.received_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)`)
    .all(orderId, SERIES_PENDING_PREFIX.length, SERIES_PENDING_PREFIX, perInstrument ? deviceId : profileKey, sinceArg(SERIES_FORM_MAX_AGE_MS));
}

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R2, п. 6) — спор «повтор», который человек уже
 * разобрал («Отклонить», «Привязать»): тот же тест и те же два числа (в любом
 * порядке) второй раз не поднимаются.
 * Ревью R4, п. D — узнаётся по СТРУКТУРЕ спора у разобранных строк этого
 * заказа (lab_device_messages.disputes: код поля и два значения без хвостовых
 * нулей), а не по тексту журнала: текст — для человека, и подстроки в нём
 * путались («5.45» и «5.4», «12 (GLU)» и «2 (GLU)» — ревью R3, п. 5).
 */
function dismissedChange(db, orderId) {
  const seen = [];
  for (const r of db.prepare(`SELECT disputes FROM lab_device_messages
                               WHERE visit_service_id = ? AND kind = 'result' AND resolved_at IS NOT NULL
                                 AND disputes IS NOT NULL`).all(orderId)) {
    try {
      const list = JSON.parse(r.disputes);
      if (Array.isArray(list)) seen.push(...list);
    } catch { /* не JSON — не спор */ }
  }
  return (c) => seen.some((d) => sameDispute(d, disputeOf(c)));
}

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R2, п. 2) — человек «Привязал» строку лотка к
 * ДРУГОМУ заказу (rpc/lis.js lis_message_attach). Если строка уже положила
 * значения прибора в бланк первого заказа, они оттуда снимаются — иначе одна
 * проба лежала бы в двух бланках, а серия первого заказа считала бы её своей.
 * Снимается строка бланка, только если это всё ещё значение прибора из этой
 * строки и бланк — черновик. Остаётся (и сказано, почему):
 *   — выдан (verified_at, D7 — выданное не трогает и машина);
 *   — изменено после прибора (значение другое: правил человек или переписало
 *     следующее сообщение);
 *   — то же значение пришло в этот заказ другим сообщением (оно и останется).
 * Сама строка помечается REATTACHED_NOTE и в серию первого заказа больше не
 * входит: его бланк снова неполон, и следующее сообщение это скажет. Сырое
 * сообщение не трогается (инвариант 2).
 *
 * Ревью R3: rpc/lis.js снимает, лишь когда новый заказ пробу принял (п. 7);
 * «выдан» — по заказу (п. 8); числа сравниваются без хвостовых нулей (п. 10).
 *
 * Ревью R4, п. B — снимается ровно то, что записала ЭТА строка лотка
 * (lab_results.source_message_id, ставит приём), а не пересчёт сырого
 * сообщения нынешним сопоставлением: после перепривязки панели или снятых
 * подтверждений пересчёт не находил ничего, и значение оставалось в чужом
 * бланке молча. «Изменено после прибора» — значение в бланке не то, что эта
 * строка прислала для поля показателя (сырое читается по коду показателя, без
 * оглядки на подтверждения); не найти, что прислано (показатель переименован,
 * код сменён), — «не удалось сверить с сообщением», остаётся. Строка уходит
 * с прежнего заказа (visit_service_id = NULL), только когда её значений там не осталось;
 * выданное и изменённое остаются — и строка остаётся при заказе: её след
 * держит кассу (billing.js assertNotPerformed). Значения прибора без отметки
 * строки (записаны до мигр. 233) не снимаются — чьи они, не известно; строка
 * остаётся при заказе, а человеку сказано проверить бланк (legacy).
 * П. C — опустевший бланк (ни значения, ни примечания) возвращает заказ из
 * «результаты внесены» в статус до прибора (lis_status_before), если это
 * статус лаборатории, «отменён» или «возвращён»; «ожидает оплату» — в «ждёт
 * забора пробы», если счёт строки оплачен (иначе так и остаётся «ожидает
 * оплату»: ревью R5, п. 3; R6, п. 2); неизвестен или другой — «в работе».
 * Ревью R5, п. 1 — значение, оставленное потому, что то же прислала другая
 * строка этого заказа, переходит к ней (source_message_id); R6, п. 3 — только
 * к неразобранной: сперва к принятой (applied), иначе к той, что можно
 * «Привязать»; нет такой — снимается.
 * @returns {{fromOrderId:number|null, taken:string[], kept:Array<{name:string, why:string}>,
 *            legacy:boolean, unlinked:boolean, status:string|null, statusWord:string|null}}
 *   status — куда вернулся первый заказ, если его бланк опустел; statusWord — он же словами.
 */
export function takeBackValues(db, msg, toOrderId) {
  const out = { fromOrderId: null, taken: [], kept: [], legacy: false, unlinked: false, status: null, statusWord: null, others: [] };
  const fromId = msg && msg.visit_service_id;
  if (!fromId || Number(fromId) === Number(toOrderId)) return out;
  out.fromOrderId = fromId;
  let stays = 0;   // значения ЭТОЙ строки, оставшиеся в бланке (выдано, изменено, не сверить)

  // LIS_VENDOR_EXACT_V1 (D3) — строка пробирки пишет и в другие заказы визита
  // (source_message_id): снимается отовсюду, куда она писала, по тем же
  // правилам. В журнале у их показателей — номер заказа; куда вернулся
  // опустевший другой заказ — out.others (у первого — status, как прежде).
  const orders = [fromId, ...db.prepare(`SELECT DISTINCT visit_service_id AS v FROM lab_results
                                          WHERE source_message_id = ? AND visit_service_id <> ? ORDER BY visit_service_id`)
    .all(msg.id, fromId).map((r) => r.v).filter((v) => Number(v) !== Number(toOrderId))];
  for (const oid of orders) {
    const own = Number(oid) === Number(fromId);
    const suffix = own ? '' : ' (заказ № ' + oid + ')';
    const r = takeBackFrom(db, msg, oid, fromId);
    out.taken.push(...r.taken.map((n) => n + suffix));
    out.kept.push(...r.kept.map((k) => ({ name: k.name + suffix, why: k.why })));
    stays += r.stays;
    if (own) Object.assign(out, { status: r.status, statusWord: r.statusWord });
    else if (r.status) out.others.push({ orderId: oid, status: r.status, statusWord: r.statusWord });
  }
  out.legacy = ['applied', 'unmapped'].includes(msg.status) && !BEFORE_BLANK.test(String(msg.detail || ''))
    && db.prepare("SELECT COUNT(*) c FROM lab_results WHERE visit_service_id = ? AND source = 'analyzer' AND source_message_id IS NULL").get(fromId).c > 0;
  // Ревью R3, п. 9; R4, п. B — строка уходит с первого заказа, только когда её
  // значений там не осталось: иначе её след держал бы кассу зря («по услуге
  // уже пришли данные анализатора»), а лента показывала бы имя его пациента.
  // История — в журнале строки: куда перепривязана и откуда. Значение,
  // перешедшее к другой строке (п. 1 R5), — уже не её.
  out.unlinked = !stays && !out.legacy;
  const note = REATTACHED_NOTE + toOrderId + (out.unlinked ? ' (был заказ № ' + fromId + ')' : ' (значения остались в заказе № ' + fromId + ')');
  db.prepare(`UPDATE lab_device_messages SET visit_service_id = CASE WHEN ? THEN NULL ELSE visit_service_id END,
                detail = CASE WHEN COALESCE(detail, '') = '' THEN ? ELSE detail || '; ' || ? END WHERE id = ?`)
    .run(out.unlinked ? 1 : 0, note, note, msg.id);
  return out;
}

/**
 * Одна строка лотка снимает свои значения из бланка одного заказа (oid) —
 * правила takeBackValues выше. LIS_VENDOR_EXACT_V1 (D3) — вынесено из
 * takeBackValues, чтобы тем же правилом снимать и из других заказов визита;
 * наследник «то же значение» — строка этого заказа или заказа пробирки (fromId):
 * строка пробирки лежит при заказе пробирки, а пишет и в другие.
 * @returns {{taken:string[], kept:Array<{name:string, why:string}>, stays:number, status:string|null, statusWord:string|null}}
 */
function takeBackFrom(db, msg, oid, fromId) {
  const out = { taken: [], kept: [], stays: 0, status: null, statusWord: null };
  const mine = db.prepare('SELECT * FROM lab_results WHERE visit_service_id = ? AND source_message_id = ? ORDER BY id').all(oid, msg.id);
  if (mine.length) {
    // Ревью R3, п. 8 — «выдан» — по ЗАКАЗУ, как у правила выдачи (D7 в приёме):
    // выдан хоть один показатель — бланк заказа не трогается.
    const released = db.prepare('SELECT COUNT(*) c FROM lab_results WHERE visit_service_id = ? AND verified_at IS NOT NULL').get(oid).c > 0;
    const order = db.prepare('SELECT service_id FROM visit_services WHERE id = ?').get(oid);
    const panel = order && db.prepare('SELECT * FROM lab_panels WHERE service_id = ? AND active = 1 ORDER BY id LIMIT 1').get(order.service_id);
    const analytes = panel ? db.prepare('SELECT * FROM lab_panel_analytes WHERE panel_id = ? AND active = 1 ORDER BY sort_order, id').all(panel.id) : [];
    let others = null;
    const roundOn = labRoundSetting(db);   // ревью S3, L-2 — бланк и чтение сравниваются при одной настройке
    for (const row of mine) {
      if (released) { out.kept.push({ name: row.parameter, why: 'выдан' }); out.stays++; continue; }
      const a = analytes.find((x) => x.name === row.parameter);
      const sent = a ? deliveredValue(db, msg, a) : null;
      // Ревью R3, п. 10 — «390.10» и «390.1» — одно значение.
      if (row.source !== 'analyzer' || sent == null || !sameValue(labReadingOf(row.value, row.raw_value, roundOn), sent)) {   // labReadingOf: ревью S3, L-2
        out.kept.push({ name: row.parameter, why: sent == null && row.source === 'analyzer' ? 'не удалось сверить с сообщением' : 'изменено после прибора' });
        out.stays++;
        continue;
      }
      if (!others) {
        // Ревью R6, п. 3 — только строки, которые не разобраны человеком
        // («Отклонить», «Привязать» ставят resolved_at): отклонённую строку
        // «Привязать» уже нельзя, и значение, перешедшее к ней, застряло бы.
        // LIS_VENDOR_EXACT_V1 (D3) — строки этого заказа и заказа пробирки.
        others = db.prepare(`SELECT id, raw, device_id, detail, status FROM lab_device_messages
                              WHERE visit_service_id IN (?, ?) AND id <> ? AND kind = 'result' AND status IN ('applied', 'unmapped')
                                AND resolved_at IS NULL AND instr(COALESCE(detail, ''), ?) = 0
                              ORDER BY id DESC LIMIT ?`).all(oid, fromId, msg.id, REATTACHED_NOTE, SERIES_MAX_MESSAGES)
          .filter((r) => !BEFORE_BLANK.test(String(r.detail || '')));
      }
      // Ревью R5, п. 1 — то же значение прислала другая строка, всё ещё при
      // этом заказе: значение остаётся и ПЕРЕХОДИТ к ней (source_message_id).
      // Иначе, привязав потом и её, снимать было бы нечего: у неё «своих»
      // строк нет, и значение пациента другого заказа оставалось бы здесь
      // молча. Эта строка своих значений здесь больше не держит.
      // Ревью R6, п. 3 — сперва принятая (applied) строка этого заказа: это
      // его собственная проба с тем же значением, и значение остаётся по
      // праву; иначе строка, которую ещё можно «Привязать»; нет такой —
      // значение снимается, как обычно. В журнале — номер строки.
      const same = others.filter((o) => { const v = deliveredValue(db, o, a); return v != null && sameValue(v, sent); });
      const heir = same.find((o) => o.status === 'applied') || same[0];
      if (heir) {
        db.prepare('UPDATE lab_results SET source_message_id = ? WHERE id = ?').run(heir.id, row.id);
        out.kept.push({ name: row.parameter, why: 'то же значение пришло другим сообщением — теперь за строкой № ' + heir.id });
        continue;
      }
      db.prepare('DELETE FROM lab_results WHERE id = ?').run(row.id);
      out.taken.push(row.parameter);
    }
  }

  if (out.taken.length) {
    // Примечание без значения («гемолиз») — тоже содержимое бланка (п. C).
    const left = db.prepare(`SELECT COUNT(*) c FROM lab_results WHERE visit_service_id = ?
                               AND (TRIM(COALESCE(value, '')) <> '' OR TRIM(COALESCE(notes, '')) <> '')`).get(oid).c;
    const ord = db.prepare('SELECT status, lis_status_before FROM visit_services WHERE id = ?').get(oid);
    if (!left && ord && ord.status === 'resulted') {
      // Ревью R5, п. 3; R6, п. 2 — статусы лаборатории, «отменён» и
      // «возвращён» — как были. «Ожидает оплату» до прибора после оплаты
      // устарел (касса строку «результаты внесены» не трогает: billing.js) —
      // счёт строки оплачен, частично или в долг: «ждёт забора пробы»; иначе
      // снова «ожидает оплату»: «ждёт забора» открыл бы кассу — результат
      // неоплаченного анализа (rpc/lab.js saveLabResults). Неизвестен или
      // другой — «в работе».
      const was = ord.lis_status_before;
      if (LAB_SIDE_STATUSES.has(was) || KEEP_STATUSES.has(was)) out.status = was;
      else if (was === 'added') out.status = linePaid(db, oid) ? 'queued' : 'added';
      else out.status = 'in_progress';
      out.statusWord = STATUS_WORDS[out.status];
      db.prepare("UPDATE visit_services SET status = ?, lis_status_before = NULL WHERE id = ? AND status = 'resulted'").run(out.status, oid);
    }
  }
  return out;
}

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R4, п. B) — что строка лотка прислала для
 * показателя: сырое тем же проводом, по коду показателя, без оглядки на
 * подтверждение (здесь вопрос «что прислано», а не «что применять»). null —
 * не прислала или код у показателя пуст.
 */
function deliveredValue(db, row, analyte) {
  const dev = row.device_id ? db.prepare('SELECT profile FROM lab_devices WHERE id = ?').get(row.device_id) : null;
  const head = mshOf(row.raw);
  const wire = wireFor({ profile: dev ? getProfile(dev.profile) : null, facility: head.facility, app: head.app });
  const fill = planObservations(readObs(db, row.raw, wire).observations, [{ ...analyte, device_code_confirmed: 1 }]).fills[0];   // LAB_ROUND_V1 — как записано в бланк
  return fill ? fill.obs.value : null;
}

/**
 * 'LAB-000123' → 123. Голые цифры принимаются: сканер может передавать
 * префикс, а может нет, и номер часто набирают руками (решение D2).
 */
export function parseSampleId(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/^lab[-_ ]?/i, '');
  if (!/^\d+$/.test(s)) return null;
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Флаг прибора → наш словарь. LL/HH/AA намеренно ведут в 'critical': они
 * кормят существующий счётчик критических результатов на панели отчётов.
 *
 * LIS_VENDOR_EXACT_V1 (D0, D6) — null: у флага нет основания. Пустой флаг
 * прибора — не «норма» (A1000 OBX-8 не пишет вовсе; раньше любой его
 * результат без диапазона клиники выходил «Норма»). «N» — норма только по
 * диапазону самого прибора (OBX-7): CL-900i пишет «N» у каждого результата
 * («Fixed as N»), OBX-7 у него «-» — это не суждение о норме.
 */
function flagFromDevice(abnormal, deviceRange = '') {
  switch (String(abnormal || '').toUpperCase()) {
    case '': return null;
    case 'N': return hasDeviceRange(deviceRange) ? 'normal' : null;
    case 'L': return 'low';
    case 'H': return 'high';
    case 'LL': case 'HH': case 'AA': return 'critical';
    default: return 'abnormal';
  }
}

/** LIS_VENDOR_EXACT_V1 — OBX-7 с диапазоном: не пусто и не «-» (Mindray пишет «-», когда диапазона нет). */
const hasDeviceRange = (r) => !/^-*$/.test(String(r == null ? '' : r).trim());

/**
 * LAB_FLAG_SEX_RANGE_V1 — границы показателя для пола пациента: женские/мужские,
 * если клиника их задала, иначе общие. То же правило, что у листа ввода
 * (public/js/admin/views/laboratory.js refFor) — бланк и флаг обязаны
 * опираться на одну и ту же норму.
 * @returns {{ref_low:number|null, ref_high:number|null}}
 */
export function sexRange(a, gender) {
  const g = String(gender || '').toLowerCase();
  if (a && g === 'male' && (a.ref_low_m != null || a.ref_high_m != null)) return { ref_low: a.ref_low_m, ref_high: a.ref_high_m };
  if (a && g === 'female' && (a.ref_low_f != null || a.ref_high_f != null)) return { ref_low: a.ref_low_f, ref_high: a.ref_high_f };
  return { ref_low: a ? a.ref_low ?? null : null, ref_high: a ? a.ref_high ?? null : null };
}

/** Инвариант 3: диапазон клиники бьёт диапазон прибора. null — клиника молчит. */
function flagFromClinic(num, low, high) {
  if (num == null) return null;
  if (low == null && high == null) return null;
  if (low != null && num < low) return 'low';
  if (high != null && num > high) return 'high';
  return 'normal';
}

/**
 * LIS_VENDOR_EXACT_V1 (D0) — флаг строки бланка и его ОСНОВАНИЕ: диапазон
 * клиники (инвариант 3), иначе флаг прибора; null — основания нет.
 * null в базу не пишется: lab_results.flag NOT NULL DEFAULT 'normal' CHECK
 * (мигр. 006), и запись с NULL сорвалась бы целиком. Приём пишет умолчание
 * колонки — как ручной ввод (rpc/lab.js saveLabResults); печатный бланк
 * (lab-doc.js labFlagFor) и так рисует пустой флаг как «N».
 *
 * LIS_VENDOR_EXACT_V1 (D6) — качественный ответ прибора (OBX-9 CL-900i и химии
 * Mindray, wire.js qualitative) — основание сильнее OBX-8: «положительно» (и
 * слабо, и «реактивно») — «Отклонение», и диапазон клиники «нормой» его не
 * перекрывает (выше/ниже — перекрывает: направление точнее); «отрицательно» —
 * «Норма», если диапазон клиники не сказал иного (инвариант 3).
 * @param {{num?:number|null, refLow?:number|null, refHigh?:number|null, abnormal?:string, deviceRange?:string, qualitative?:string}} o
 * @returns {'normal'|'low'|'high'|'abnormal'|'critical'|null}
 */
export function resultFlag({ num = null, refLow = null, refHigh = null, abnormal = '', deviceRange = '', qualitative = '' } = {}) {
  const clinic = flagFromClinic(num, refLow, refHigh);
  if (qualitative === 'positive') return clinic && clinic !== 'normal' ? clinic : 'abnormal';
  if (qualitative === 'negative') return clinic || 'normal';
  return clinic || flagFromDevice(abnormal, deviceRange);
}

// ═══ LIS_VENDOR_EXACT_V1 (D3) — заказ, его панель и прибор; заказы визита ═════

/** LIS_REAL_ANALYZERS_V1 (ревью R2, п. 1) — у профиля номер теста свой у каждого прибора (BS-200). */
const perInstrumentOf = (p) => !!(p && p.codesPerInstrument);
/**
 * LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — модель узнана по имени, а строка
 * заведена другой моделью: человек правит модель в «Анализаторах» — тогда и
 * экран «Панели» покажет, что подтверждать.
 */
const misnamed = (row, p, pi) => '; в «Анализаторах» прибор «' + row.name + '» заведён как '
  + (p ? p.model : 'прибор без модели') + ', а называет себя ' + pi.model + ' — исправьте модель прибора';

/** D7 — у заказа выдан хоть один показатель (как у правила выдачи и takeBackValues). */
const isReleased = (db, orderId) => db.prepare('SELECT COUNT(*) c FROM lab_results WHERE visit_service_id = ? AND verified_at IS NOT NULL').get(orderId).c > 0;

/** Значение строки прибора так, как оно ложится в бланк: у числа одна десятичная запятая — точка (D0). */
const valueOf = (obs) => (obs.valueType === 'NM' ? decimalPoint(obs.value) : obs.value);

// ═══ LAB_ROUND_V1 (решение владельца 2026-11-07, п. 6) — ДО 2 ЗНАКОВ ══════════
// Настройка клиники «Округлять результаты анализаторов до 2 знаков»
// (doc_settings.lab_round_analyzer, мигр. 279; по умолчанию включена). Числа
// прибора (OBX-2 NM) округляются половиной вверх СРАЗУ после чтения провода —
// до сопоставления: тогда «повтор», «повторная передача», серия, «Привязать»
// (снять своё значение) и закрытие устаревших строк лотка сравнивают с бланком
// ровно то, что в него пишется. Полное значение — obs.rawValue, в бланк — в
// raw_value. Флаг и numeric_value — по округлённому (то, что видит врач).
// Текст и число с ≤ 2 знаками — как есть. Не прочиталась настройка — включено.
function labRoundSetting(db) {
  try {
    const r = db.prepare('SELECT lab_round_analyzer AS v FROM doc_settings WHERE id = 1').get();
    return labRoundOn(r ? r.v : 1);
  } catch {
    return true;
  }
}
function roundObs(o) {
  if (!o || o.valueType !== 'NM') return o;
  const dp = decimalPoint(o.value);
  if (!/^-?\d+\.\d{3,}$/.test(dp)) return o;
  return { ...o, value: roundHalfUp2(dp), rawValue: dp };
}
/** readResult провода, числа — по настройке округления клиники (LAB_ROUND_V1). */
function readObs(db, raw, wire) {
  const r = readResult(raw, wire);
  return labRoundSetting(db) ? { ...r, observations: r.observations.map(roundObs) } : r;
}

/**
 * Значения прибора в бланке заказа: имя строки бланка → значение. fresh —
 * только записанные не раньше суток назад (ревью R3, п. 6): ими судится «бланк
 * полон»; «повтор» — против любого значения прибора в бланке.
 */
function analyzerValuesOf(db, orderId, { fresh = false, reading = false } = {}) {
  // Ревью S3, L-2 — reading: значения так, как их прочитал бы приём при нынешней
  // настройке округления (labReadingOf) — для сравнения с новым чтением.
  const roundOn = reading ? labRoundSetting(db) : true;
  return new Map(db.prepare(`SELECT parameter, value, raw_value FROM lab_results
                              WHERE visit_service_id = ? AND source = 'analyzer' AND TRIM(COALESCE(value, '')) <> ''
                                AND (? = 0 OR entered_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?))
                              ORDER BY id`)   // LAB_PANEL_DEDUP_V1 (ревью L2) — у повторов имени в Map остаётся самая новая строка
    .all(orderId, fresh ? 1 : 0, sinceArg(SERIES_FORM_MAX_AGE_MS)).map((r) => [r.parameter, reading ? labReadingOf(r.value, r.raw_value, roundOn) : r.value]));
}

const codeKey = (s) => String(s == null ? '' : s).trim().toUpperCase();
/** У строки бланка есть подтверждённый код поля анализатора. */
const confirmedCode = (a) => !!a.device_code_confirmed && codeKey(a.device_code) !== '';

/**
 * LIS_VENDOR_EXACT_V1 (D3) — может ли прибор этого сообщения писать в заказ:
 * панель услуги, её прибор, правило «свой прибор / та же модель»,
 * подтверждения сопоставлений. Раньше — середина ingestMessage для одного
 * заказа; теперь тем же правилом проверяется и каждый другой заказ визита
 * пробирки. Тексты отказов прежние: у заказа пробирки они идут в лоток, другой
 * заказ визита с отказом просто не участвует.
 * @param {object} order  строка visit_services (+ is_lab, service_name)
 * @param {{deviceId:number|null, sender:object|null, profile:object|null, messageModel:object|null}} ctx
 * @returns {{ok:true, panel:object, panelDev:object|null, pi:object|null, mislabel:string, analytes:object[], stale:object[]}
 *          | {ok:false, status:string, detail:string}}
 */
function orderSide(db, order, { deviceId, sender, profile, messageModel }) {
  const panel = db.prepare('SELECT * FROM lab_panels WHERE service_id = ? AND active = 1 ORDER BY id LIMIT 1').get(order.service_id);
  if (!panel) {
    // Название услуги здесь обязательно. У клиники бывает несколько похоже
    // названных услуг («Общий анализ крови (CBC)», «(ОАК)», «(стационар)»), и
    // безымянное «у услуги нет панели» не отвечает на единственный вопрос,
    // который человек задаёт в этот момент: у КАКОЙ именно.
    return { ok: false, status: 'unmapped', detail: 'услуга «' + (order.service_name || order.service_id) + '» не привязана ни к одной панели' };
  }
  if (!panel.device_id) return { ok: false, status: 'unmapped', detail: 'панель «' + panel.name + '» не привязана к анализатору' };
  // Панель привязана к ОДНОМУ прибору, но в лаборатории обычное дело — два
  // одинаковых анализатора, и пробирку прогоняют на том, что свободен. Поэтому
  // сверяется МОДЕЛЬ, а не строка прибора: у одинаковых моделей одни и те же
  // коды каналов, и сопоставление панели верно для обеих. Отказ по номеру
  // строки означал бы, что результат теряется в зависимости от того, какая
  // машина оказалась свободна.
  //
  // Пустой профиль совпадением НЕ считается: иначе любой неопознанный прибор
  // писал бы в любую панель.
  // LIS_REAL_ANALYZERS_V1 (ревью R3, п. 1) — прибор сообщения неизвестен: его
  // строку удалили («Удалить» ставит device_id = NULL у его сообщений), потолок
  // находок, строку звонка удалили посреди кадра. Проверка «своя панель» ниже
  // такое пропускала, и после «Привязать» креатинин удалённого второго BS-200
  // ложился в «Глюкозу». Панель кормит прибор с номерами тестов, своими у
  // каждого прибора (codesPerInstrument), — ничего не пишется. У кодов
  // производителя (гематология и прочие) — как прежде.
  //
  // LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — номер теста свой у каждого
  // прибора, если codesPerInstrument у ЛЮБОГО из: профиль строки отправителя,
  // профиль строки прибора панели, модель, которой называет себя сообщение
  // (MSH-3/4), модель, которой называл себя прибор панели (sending_app и
  // sending_facility строки). По одному профилю строки правило обходилось:
  // строку BS-200 переименовали в BS-240, два BS-200 завели как BS-240,
  // неизвестный прибор при панели на строке BS-240. Тогда значения пишет только
  // прибор панели — и только в строки, подтверждённые для него (ниже).
  const panelDev = db.prepare('SELECT profile, name, sending_app, sending_facility, code_epoch FROM lab_devices WHERE id = ?').get(panel.device_id);   // code_epoch: ревью R6, п. 1
  const panelProfile = panelDev ? getProfile(panelDev.profile) : null;
  const panelModel = panelDev ? guessProfile({ app: panelDev.sending_app, facility: panelDev.sending_facility }) : null;
  const pi = [profile, panelProfile, messageModel, panelModel].find(perInstrumentOf) || null;
  let mislabel = '';
  if (pi && sender && perInstrumentOf(messageModel) && !perInstrumentOf(profile)) mislabel = misnamed(sender, profile, pi);
  else if (pi && panelDev && perInstrumentOf(panelModel) && !perInstrumentOf(panelProfile)) mislabel = misnamed(panelDev, panelProfile, pi);
  if (!deviceId && pi) {
    return { ok: false, status: 'unmatched',
      detail: 'прибор этого сообщения неизвестен (его строку удалили или он не заведён), а панель «' + panel.name + '» кормит '
        + pi.model + (panelDev && panelDev.name ? ' («' + panelDev.name + '»)' : '') + ': у ' + pi.model + ' номер теста свой у каждого прибора'
        + ' — значения не записаны; внесите их вручную или пришлите пробу с прибора ещё раз' + mislabel };
  }
  if (deviceId && panel.device_id !== deviceId) {
    const sameModel = sender && panelDev && sender.profile && sender.profile === panelDev.profile;
    if (!sameModel) {
      return { ok: false, status: 'unmatched',
        detail: 'панель «' + panel.name + '» кормится анализатором другой модели' + (panelDev && panelDev.name ? ' («' + panelDev.name + '»)' : '') };
    }
    // LIS_REAL_ANALYZERS_V1 (ревью R2, п. 1) — у BS-200 номер теста свой у
    // каждого прибора (ItemID.ini): «2» второго BS-200 бывает креатинином, и
    // подмена «та же модель» положила бы его в строку «Глюкоза» панели первого.
    // У такого профиля (codesPerInstrument) панель кормит только свой прибор.
    if (pi) {
      return { ok: false, status: 'unmatched',
        detail: 'панель «' + panel.name + '» привязана к другому анализатору той же модели'
          + (panelDev && panelDev.name ? ' («' + panelDev.name + '»)' : '')
          + ': у ' + pi.model + ' номер теста свой у каждого прибора — значения этого прибора в её бланк не идут;'
          // Ревью R3, пп. 2 и 3 — что делать: у услуги панель одна
          // (lab_panels.service_id UNIQUE), «заведите свою» было невозможно.
          + ' если это тот же анализатор с новым адресом — в «Лаборатория → Панели» выберите для панели этот прибор'
          + ' и заново подтвердите номера тестов, потом «Привязать»; если это второй ' + pi.model
          + ' — номера тестов у него свои: его результаты вносятся вручную или нужна отдельная услуга со своей панелью' + mislabel };
    }
  }
  // LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — у прибора с номерами тестов,
  // своими у каждого прибора (pi выше), подтверждение действует, только если
  // дано для прибора панели (device_code_confirmed_device_id, мигр. 233).
  // Данное для другого прибора — и до мигр. 233 (NULL) — здесь «не
  // подтверждено»: значение в бланк не идёт (D4), проба — в лоток с причиной.
  // У кодов производителя отметка не читается.
  // Ревью R6, п. 1 — и эпоха кодов прибора: подтверждение действует, только
  // если дано при нынешней эпохе прибора (lab_devices.code_epoch растёт со
  // сменой адреса строки BS-200). Вкладка, открытая до смены адреса,
  // сохраняет прежнюю эпоху — и не совпадает; NULL не совпадает никогда.
  const rawAnalytes = db.prepare('SELECT * FROM lab_panel_analytes WHERE panel_id = ? AND active = 1 ORDER BY sort_order, id').all(panel.id);
  const epochNow = panelDev ? panelDev.code_epoch : null;
  const stale = pi ? rawAnalytes.filter((a) => a.device_code_confirmed && String(a.device_code == null ? '' : a.device_code).trim()
    && (a.device_code_confirmed_device_id !== panel.device_id || a.device_code_confirmed_epoch == null
        || a.device_code_confirmed_epoch !== epochNow)) : [];
  const analytes = stale.length ? rawAnalytes.map((a) => (stale.includes(a) ? { ...a, device_code_confirmed: 0 } : a)) : rawAnalytes;
  return { ok: true, panel, panelDev, pi, mislabel, analytes, stale };
}

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — в сообщении значения для строк
 * панели, подтверждённых для другого прибора (или до мигр. 233): что делать и
 * какие строки. LIS_VENDOR_EXACT_V1 (D3) — у каждого заказа пробирки свой.
 */
function staleTextOf(side, plan) {
  const hit = side.stale.filter((a) => plan.unconfirmed.some((o) => codeKey(o.code) === codeKey(a.device_code) || codeKey(o.name) === codeKey(a.device_code)));
  return hit.length ? STALE_DETAIL + hit.map((a) => a.name + ' (' + String(a.device_code).trim() + ')').join(', ') + side.mislabel : '';
}

/**
 * LIS_PROXY_V1 (ревью C1) — материал услуги (services.specimen, свободный текст
 * «Материал (кровь, моча…)») для «одна пробирка — все услуги» (D3): моча,
 * плазма, сыворотка, кровь — по слову (плазма и сыворотка раньше крови:
 * «плазма крови», «сыворотка крови»); прочее — сам текст без регистра и лишних
 * пробелов; пусто — '' (не указан). Делят пробирку только заказы с одним
 * ключом: не указан у обоих — делят (клиника, которая поле не заполняет,
 * ничего не теряет); у одного — не делят (значение — «не использованы», его
 * видно). Кровь и сыворотка — разные пробирки (ЭДТА и сыворотка), хотя BS-200
 * обе называет serum (lisproxy-form.js biomaterialOf): HbA1c из цельной крови
 * не идёт в рабочий список пробирки сыворотки.
 */
// LAB_TUBE_LABEL_V1 — само правило живёт в public/js/shared/specimen-key.js:
// им же очередь лаборатории делит строки визита на пробирки (этикетка на
// пробирку, номер — самая старая строка), и делить они обязаны одинаково.
// Экспорт отсюда оставлен — его берут specimen-share.test.js и прочие.
export { specimenKey };

/**
 * LIS_VENDOR_EXACT_V1 (D3; решение владельца 2026-10-06, п. 2 — «Заполнить
 * все») — другие лабораторные заказы визита пробирки, которые кормит этот
 * прибор (orderSide — то же правило «свой прибор / та же модель») и у панели
 * которых есть подтверждённые коды. closed: '' — открыт и оплачен, пишется;
 * 'unpaid' — ещё не оплачен, 'released' — уже выдан: значения не получает, а
 * человеку сказано почему (если код пробирки — только его). Отменённые и
 * возвращённые — не заказы этой пробирки. Прибор сообщения неизвестен — других
 * заказов нет (вызывающий не спрашивает).
 */
function siblingSides(db, order, ctx) {
  // LAB_MERGE_TRAY_V1 — соседи, пришедшие с другой карты и взятые на её пробирку (или, у номера прежней карты,
  // — строки не с неё), значений этой пробирки не получают (mergeClose).
  return mergeClose(order, visitLabSides(db, order, ctx, { material: specimenKey(order.service_specimen) }));   // LIS_PROXY_V1 (ревью C1)
}

/**
 * Лабораторные заказы визита order (кроме него самого), которые кормит этот
 * прибор, с closed — как у siblingSides. material — ключ материала
 * (specimenKey): только заказы этого материала; null — любого.
 * LAB_TUBE_ANCHOR_V1 — вынесено из siblingSides: тот же отбор (статусы,
 * orderSide, подтверждённый код) ищет и пробирку визита (tubeAnchor ниже) — там
 * без материала заказа номера. repick (ревью выпуска 3.17.1, M1) — для неё же:
 * новейшие заказы первыми (у долгого стационарного визита в SIBLINGS_MAX
 * попадают свежие) и только не старше BARE_ID_MAX_AGE_DAYS дней (orderAge):
 * вчерашний черновик ОАК и анализ прошлой недели — не пробирка сегодняшнего
 * номера. D3 (siblingSides) — как прежде: по возрастанию номера, без срока.
 */
// LAB_ONE_BARCODE_V1 — day: только строки этого дня визита (orderAge — тот же
// день, что у карточки), новейшие SIBLINGS_MAX, результат — по возрастанию
// номера; includeSelf — и сама строка order (номер этикетки дня — лишь ключ дня).
// LAB_LATER_DRAW_V1 (ревью R5, находка 3) — и D3 (siblingSides) читает НОВЕЙШИЕ SIBLINGS_MAX
// строк визита (по возрастанию номера, как прежде): было — 100 СТАРЕЙШИХ, и у долгого
// стационарного визита сегодняшние соседи пробирки (ретикулоциты к вечернему ОАК) не находились.
function visitLabSides(db, order, ctx, { material = null, repick = false, day = null, includeSelf = false } = {}) {
  if (order.visit_id == null) return [];
  const out = [];
  const rows = db.prepare(`SELECT vs.*, s.is_lab, s.name AS service_name, s.specimen AS service_specimen FROM visit_services vs
                             JOIN services s ON s.id = vs.service_id
                            WHERE vs.visit_id = ? AND vs.id <> ? AND s.is_lab = 1
                            ORDER BY vs.id DESC LIMIT ?`).all(order.visit_id, includeSelf ? -1 : order.id, SIBLINGS_MAX);   // service_specimen: LIS_PROXY_V1 (ревью C1)
  if (!repick) rows.reverse();   // новейшие SIBLINGS_MAX, по возрастанию номера (repick — новейшие первыми)
  for (const o of rows) {
    if (day != null && orderAge(db, o.id).day !== day) continue;   // LAB_ONE_BARCODE_V1 — только этот день визита
    // LIS_PROXY_V1 (ревью C1) — одна пробирка — заказы ОДНОГО материала: проба
    // мочи не заполняет «Биохимию» сыворотки (и не переписывает её 5.1 своими
    // 0.3), а рабочий список пробирки мочи не велит гнать на ней глюкозу
    // сыворотки. И у своего порта, и у LIS Proxy. Материал не указан у обоих —
    // один (D3 как прежде); у одного — разные (specimenKey).
    if (material != null && specimenKey(o.service_specimen) !== material) continue;
    if (repick && !orderAge(db, o.id).recent) continue;   // LAB_TUBE_ANCHOR_V1 (ревью 3.17.1, M1)
    const side = labSideOf(db, o, ctx);   // LAB_PATIENT_BARCODE_V1 — проверки строки вынесены (общие с patientDayLabSides)
    if (side) out.push(side);
  }
  return out;
}

/**
 * LAB_PATIENT_BARCODE_V1 — проверки ОДНОЙ лабораторной строки для набора строк
 * пробирки или дня (вынесено из visitLabSides без изменений — им пользуются и
 * visitLabSides, и patientDayLabSides, чтобы правила не разошлись): статус →
 * closed ('' — открыта и оплачена, пишется; 'unpaid' — не оплачена; 'released' —
 * выдана; 'refunded' — возврат без результата), отменённая и прочие — не строка
 * набора; прибор строку кормит (orderSide) и у её панели есть подтверждённый код.
 * @returns {object|null}  { order, ...orderSide, closed } или null — не в наборе
 */
function labSideOf(db, o, ctx) {
  let closed = '';
  if (o.status === 'added') closed = 'unpaid';
  else if (o.status === 'completed') closed = 'released';
  else if (!OPEN_PAID_STATUSES.has(o.status)) return null;
  else if (isReleased(db, o.id)) closed = 'released';
  // REFUND_ANY_V1 — по заказу визита вернули деньги, результата нет: значения
  // не получает, человеку сказано почему («по заказу возврат»).
  if (closed !== 'released' && refundedWithoutResult(db, o.id)) closed = 'refunded';
  const side = orderSide(db, o, ctx);
  if (!side.ok || !side.analytes.some(confirmedCode)) return null;
  return { order: o, ...side, closed };
}

/** LAB_PATIENT_BARCODE_V1 — здание строки: '' — это здание (sync_origin NULL), буква — строка другого здания. */
const originOf = (o) => (o && o.sync_origin != null ? String(o.sync_origin) : '');

/**
 * LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24, D1) — строки ДНЯ ПАЦИЕНТА
 * для номера этикетки дня (dayAnchor): лабораторные строки ВСЕХ визитов пациента
 * строки line (visits.patient_id) того же здания (visit_services.sync_origin, '' —
 * это здание), у которых orderAge — тот же день day, включая саму строку; новейшие
 * SIBLINGS_MAX лабораторных строк пациента этого здания, результат — по возрастанию
 * номера. Проверки каждой строки — labSideOf, те же, что у visitLabSides. Тот же
 * ключ у карточки (lab-tube.js patientDayKey) и у списка дня (orders-day.js).
 * У визита без пациента (визита нет) — как прежде: строки визита этого дня.
 * Ревью P4, F2 — визит позже сегодняшнего местного дня (запись на следующую неделю,
 * строку завели и оплатили заранее — её orderAge-день сегодня) в день пациента не
 * входит: строки ДРУГИХ таких визитов не в наборе, а у строки такого визита набор — её
 * визит, как прежде. Тот же ключ у карточки (lab-tube.js patientDayKey, today).
 * LAB_LATER_DRAW_V1 — lines: строки дня, уже прочитанные (patientDayLines; dayAnchor — без
 * строк позднего забора); по умолчанию — читаются здесь.
 */
function patientDayLabSides(db, line, ctx, day, lines = null) {
  const out = [];
  for (const o of lines || patientDayLines(db, line, day)) {
    const side = labSideOf(db, o, ctx);
    if (side) out.push(side);
  }
  return out;
}

/**
 * LAB_LATER_DRAW_V1 — строки дня пациента БЕЗ проверок строки (вынесено из patientDayLabSides
 * без изменений отбора): лабораторные строки всех визитов пациента строки line этого здания
 * (визит не позже сегодня), orderAge-день — day, новейшие SIBLINGS_MAX, по возрастанию номера;
 * у визита без пациента и у визита позже сегодня — строки его визита этого дня. Любой статус:
 * что строка пишется — решает labSideOf, что она пробирка или забор — lab-tube.js.
 */
function patientDayLines(db, line, day) {
  const t = today(db);
  const who = line.visit_id != null ? db.prepare(`SELECT patient_id, ${localDate('visit_date')} AS d FROM visits WHERE id = ?`).get(line.visit_id) : null;
  let rows;
  if (!who || who.patient_id == null || (who.d && who.d > t)) {
    if (line.visit_id == null) return [];
    rows = db.prepare(`SELECT vs.*, s.is_lab, s.name AS service_name, s.specimen AS service_specimen FROM visit_services vs
                         JOIN services s ON s.id = vs.service_id
                        WHERE vs.visit_id = ? AND s.is_lab = 1
                        ORDER BY vs.id DESC LIMIT ?`).all(line.visit_id, SIBLINGS_MAX);
  } else {
    rows = db.prepare(`SELECT vs.*, s.is_lab, s.name AS service_name, s.specimen AS service_specimen FROM visit_services vs
                         JOIN services s ON s.id = vs.service_id
                        WHERE vs.visit_id IN (SELECT id FROM visits WHERE patient_id = ? AND COALESCE(${localDate('visit_date')}, '') <= ?)
                          AND COALESCE(vs.sync_origin, '') = ? AND s.is_lab = 1
                        ORDER BY vs.id DESC LIMIT ?`).all(who.patient_id, t, originOf(line), SIBLINGS_MAX);
  }
  rows.reverse();   // новейшие SIBLINGS_MAX, по возрастанию номера
  return rows.filter((o) => orderAge(db, o.id).day === day);
}

/**
 * LAB_LATER_DRAW_V1 (решение владельца 2026-12-24, ревью R5) — день пациента глазами КАРТОЧКИ:
 * строки patientDayLines в виде строк очереди, и тем же модулем, что карточка (lab-tube.js),
 * — поздние заборы (dayDraws) и этикетки дня (dayLabels: номер дня, own — свои этикетки
 * пробирок). Прибор строки — панель услуги (tubeDeviceMap: первая активная по номеру), без
 * проверки «кормит ли прибор сообщения» — моментам забора нужен прибор панели. Момент
 * забора — «Проба взята» или первый результат (MIN lab_results.created_at: время записи строки
 * бланка; entered_at writeFills переписывает на каждом прогоне — момент «ехал» бы). Создана —
 * полный момент created_at. Пропуск — строки «услуга возвращена» (refundedOpenLineIds — skipIds
 * карточки, rpc refunded_lines). null — строк нет.
 * Ревью R6 (D-R6-1…3) — моменты по часам сервера: «Проба взята» — lab_drawn_at (мигр. 308; нет —
 * sample_collected_at), отпущена в лабораторию — lab_ready_at; строки «услуга возвращена» —
 * события забора и номера групп (dayDraws), в пробирки не идут (skip). phantom — номер строки не
 * в работе (отменена), напечатанный на пробирке: ей нужна лишь её группа (dayDraws phantomIds).
 * Ревью R7 — «услугу заменили» — lab_swapped_at (мигр. 309, F2); заборы и группы — по модели
 * прибора панели (lab_devices.profile, F3): тот же смысл «та же модель», что у orderSide выше.
 * @returns {{lines:object[], draws:Map<number,object>, days:object[], skip:Set<number>}|null}
 */
function patientDayDraws(db, line, day, { phantom = null } = {}) {
  const lines = patientDayLines(db, line, day);
  if (!lines.length) return null;
  const ids = lines.map((r) => r.id);
  const holes = ids.map(() => '?').join(',');
  const more = new Map(db.prepare(`SELECT vs.id, ${localDate('vs.created_at')} AS c, ${localDate('vs.scheduled_at')} AS s, ${localDate('v.visit_date')} AS v,
                                          sv.tube_color AS tube_color,
                                          (SELECT MIN(lr.created_at) FROM lab_results lr WHERE lr.visit_service_id = vs.id) AS first_result_at
                                     FROM visit_services vs JOIN services sv ON sv.id = vs.service_id LEFT JOIN visits v ON v.id = vs.visit_id
                                    WHERE vs.id IN (${holes})`).all(...ids).map((r) => [r.id, r]));
  const services = [...new Set(lines.map((r) => r.service_id).filter((x) => x != null))];
  const panels = services.length
    ? db.prepare(`SELECT id, service_id, device_id, active FROM lab_panels WHERE active = 1 AND service_id IN (${services.map(() => '?').join(',')})`).all(...services)
    : [];
  // Строки очереди: день — местными датами (как orders-day.js), полный момент создания — отдельно.
  const rows = lines.map((r) => {
    const m = more.get(r.id) || {};
    return { id: r.id, visit_id: r.visit_id, service_id: r.service_id, status: r.status, sync_origin: r.sync_origin,
      created_at: m.c || null, scheduled_at: m.s || null, visit_day: m.v || null, created_ts: r.created_at,
      sample_collected_at: r.sample_collected_at, first_result_at: m.first_result_at || null,
      lab_drawn_at: r.lab_drawn_at == null ? null : r.lab_drawn_at, lab_ready_at: r.lab_ready_at == null ? null : r.lab_ready_at,   // ревью R6, мигр. 308
      lab_swapped_at: r.lab_swapped_at == null ? null : r.lab_swapped_at,   // ревью R7 (F2), мигр. 309
      // LAB_MERGE_TRAY_V1 (мигр. 311) — след объединения карт: те же этикетки, что у карточки («*» очереди).
      lab_card_moved_at: r.lab_card_moved_at == null ? null : r.lab_card_moved_at,
      lab_card_moved_from: r.lab_card_moved_from == null ? null : r.lab_card_moved_from,
      lab_card_moved_drawn: r.lab_card_moved_drawn == null ? null : r.lab_card_moved_drawn,
      services: { name: r.service_name, specimen: r.service_specimen, is_lab: r.is_lab, tube_color: m.tube_color } };
  });
  const skip = new Set(refundedOpenLineIds(db, ids));
  const profiles = deviceProfiles(db, panels);   // ревью R7 (F3)
  const opts = {
    deviceByService: tubeDeviceMap(panels), skipIds: skip,
    visitDateOf: (r) => r.visit_day, today: today(db),
    createdAtOf: (r) => r.created_ts, readyAtOf: (r) => r.lab_ready_at, drawnAtOf: (r) => drawnAt(r, r.first_result_at),
    profileOf: (id) => profiles.get(Number(id)) || null,
    phantomIds: phantom != null ? new Set([Number(phantom)]) : null,
  };
  return { lines, draws: dayDraws(rows, opts), days: dayLabels(rows, { ...opts, phantomIds: null }), skip };
}

/**
 * LAB_LATER_DRAW_V1 (ревью R7, F3) — модели приборов панелей: lab_devices.id → profile (пустой —
 * не в карте: прибор сам себе модель). Те же приборы, что у tubeDeviceMap(panels).
 * @returns {Map<number, string>}
 */
export function deviceProfiles(db, panels) {
  const ids = [...new Set((panels || []).map((p) => p.device_id).filter((x) => x != null))];
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT id, profile FROM lab_devices WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  return new Map(rows.filter((r) => r.profile != null && String(r.profile).trim() !== '').map((r) => [Number(r.id), String(r.profile)]));
}

/**
 * LAB_LATER_DRAW_V1 (ревью R5, находки 1, 2, 5) — пробирка СВОЕЙ ЭТИКЕТКИ по номеру строки
 * (голый номер, LAB-…). Строка order — в дне пациента, и у карточки она своя этикетка:
 *   • поздний забор (dayDraws idx ≥ 1) — пробирка — строки дня пациента той же группы
 *     (прибор + номер забора + моча/не моча), из всех его визитов, и выданные (D7 скажет);
 *   • повторный забор (M-2) или моча + другой материал (M-3) у дня с номером — строки этой
 *     пробирки (own.rowIds: ключ tubeGroups — день, стадия, прибор, материал; все визиты).
 * Было: номер строки вёл siblingSides — визит строки и материал её услуги: соседи пробирки из
 * другого визита или с пустым «Материалом» не заполнялись, и в лоток ничего не уходило.
 * Прочие номера строк — прежним путём (siblingSides, tubeAnchor): старые этикетки 3.21 одного
 * визита строки другого визита не берут. Только строка не старше 7 дней (orderAge), как у
 * пробирки визита (ревью 3.17.1, M2). null — не своя этикетка.
 * @returns {{sides:object[], why:string, day:string}|null}  sides — строки пробирки, которые
 *          кормит прибор (labSideOf), по возрастанию номера; пусто — прибор не кормит ни одну
 *          (вызывающий идёт прежним путём)
 */
function ownLabelTube(db, order, ctx) {
  if (order.visit_id == null) return null;
  const { day, recent } = orderAge(db, order.id);
  if (!day || !recent) return null;
  const id = Number(order.id);
  // Ревью R6 (находка 3, D-R6-3) — номер на пробирке, а строку потом отменили или вернули: номер
  // по-прежнему называет СВОЮ группу (у отменённой — phantom: её забор не событие, номером группы
  // она не бывает), и пишутся живые строки группы. Было: отмена или возврат строки-номера — и
  // остальные строки пробирки (другой визит) не заполнялись ничем.
  const card = patientDayDraws(db, order, day, { phantom: id });
  if (!card) return null;
  let ids = null;
  let why = '';
  const e = card.draws.get(id);
  if (e && e.idx > 0) {
    // Пишутся — как прежде: строки группы в работе без «услуга возвращена» (D-R6-3: возвращённая —
    // событие забора и номер группы, но не строка, в которую пишут).
    ids = new Set([...card.draws].filter(([k, x]) => x.group === e.group && x.day === e.day && k !== id && !card.skip.has(k)).map(([k]) => k));
    if (!card.skip.has(id)) ids.add(id);
    why = 'later';
  } else {
    for (const d of card.days) {
      if (!d.code) continue;
      const own = (d.own || []).find((o) => o.why !== 'later' && o.rowIds.includes(id));
      if (own) { ids = new Set(own.rowIds); why = own.why; break; }
    }
  }
  if (!ids) return null;
  const sides = [];
  for (const o of card.lines) {
    if (!ids.has(Number(o.id))) continue;
    const side = labSideOf(db, o, ctx);
    if (side) sides.push(side);
  }
  return { sides: mergeClose(order, sides), why, day };   // LAB_MERGE_TRAY_V1
}

/** LAB_LATER_DRAW_V1 — «неоднозначно» у своей этикетки пробирки (общий код двух открытых строк пробирки). */
const OWN_OF = 'пробирки пациента';
function ownAmbiguousText(label, why, advice = BIND_ADVICE) {
  return 'неоднозначно: номер пробы «' + label + '» — своя этикетка пробирки пациента (отдельный забор), а ' + why
    + ': чья это пробирка, не понять; ' + advice;
}

// ═══ LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25: «yes send merged») — ОБЪЕДИНЕНИЕ КАРТ ═══════════
// Регистратура завела человеку вторую карту, анализы шли по обеим; администратор объединил карты
// (rpc/patient-merge.js mergeRows, applyMergeHere): визиты дубля перешли к оставленной, и номер дня
// пациента стал называть строки обеих карт. Пробирка, подписанная до объединения номером дубля,
// заполняла утренний ОАК оставленной карты кровью другой пробирки, номер оставленной — строки дубля,
// уже взятые на его пробирку. Строки перешедшего визита помнят переход (мигр. 311: lab_card_moved_at,
// прежняя карта, взята ли уже). Правила — одни для приёма и ответа прибору (worklistLines):
//   1. mergedNumberRefusal — строка номера пришла с дубля, а карточка теперь печатает для неё ДРУГОЙ
//      номер (lineLabelCode; строка не в пробирке — номер самой строки): номер напечатан для прежней
//      карты, и его смысл изменился — в «Привязать», ничего не пишется. Номер, который карточка печатает
//      и сейчас (у дня — только строки дубля), называет те же строки, что до объединения, — работает.
//      Карточка (lab-tube.js dayLabels, lab-draw.js laterDraws) номером дня и группы берёт строку
//      оставленной карты: номер, напечатанный после объединения, с номером дубля не совпадает.
//   2. mergeClose — в наборе пробирки чужие строки закрыты ('merged'): у номера оставленной карты —
//      строки, взятые на пробирку дубля до объединения (невзятые — как новые назначения: пишутся); у
//      номера дубля (п. 1 пропустил) — все строки не с того же перехода.
// Номер, названный человеком («Привязать» номером заказа), п. 1 не судит — решение человека.

/**
 * LAB_MERGE_TRAY_V1 — закрыть в наборе пробирки строки другой карты (п. 2 выше): ref — строка номера.
 * @returns {object[]}  те же стороны; чужие — closed 'merged'
 */
function mergeClose(ref, sides) {
  const mine = cardMoveKey(ref);
  return (sides || []).map((x) => {
    const k = cardMoveKey(x.order);
    const foreign = mine ? k !== mine : k !== '' && Number(x.order.lab_card_moved_drawn) === 1;
    return foreign && x.closed !== 'merged' ? { ...x, closed: 'merged' } : x;
  });
}

/**
 * LAB_MERGE_TRAY_V1 — номер напечатан для прежней карты (п. 1 выше): текст отказа или null.
 * order — строка номера (у номера дня — строка-ключ), number — номер числом, shown — как прислан.
 */
function mergedNumberRefusal(db, order, number, shown = '') {
  if (!order || cardMoveKey(order) === '' || order.visit_id == null || !Number(order.is_lab)) return null;
  const { day } = orderAge(db, order.id);
  const card = day ? patientDayDraws(db, order, day) : null;
  const printed = (card && lineLabelCode(order.id, card.days)) || String(order.id).padStart(8, '0');
  if (parseSampleId(printed) === Number(number)) return null;
  return MERGED_NUMBER_TEXT(String(shown || number));
}

// ═══ LAB_TUBE_ANCHOR_V1 (решение владельца 2026-10-20) — ПРОБИРКА ВИЗИТА ═══════
// Кнопка «Штрих-код» карточки очереди лаборатории печатает ОДНУ этикетку на
// весь визит — с номером ПЕРВОЙ услуги (laboratory.js printLabel(rows[0])), и
// карточка показывает «Проба LAB-<номер первой>» (lab-grouping.js). Первая
// услуга бывает без панели или с панелью другого прибора: у Пробного —
// «Время свертываемости крови (Корел)», а ОАК (панель на BC-20) — шестой. BC-20
// прислал ОАК с номером 000052: заказ № 52 не прошёл orderSide, проба легла в
// «Необработанные», бланк ОАК остался пустым — другие заказы визита (D3) приём
// искал, только когда заказ номера прибор кормит сам.
// Теперь: заказ номера этот прибор не кормит — пробирка ищется среди
// лабораторных заказов ТОГО ЖЕ визита, которые он кормит (тот же отбор, что у
// D3: orderSide и подтверждённый код; не оплаченный и выданный — тоже: почему не
// записано, скажут ворота). Материал заказа номера не в счёт — это заказ другого
// прибора, о пробирке он не говорит ничего. Материал один — его заказ;
// несколько — тот, чьи подтверждённые коды есть в сообщении (совпадение кода —
// planObservations, как у planTube); не выбрать — «неоднозначно», не пишется
// ничего: угадывать нельзя, моча легла бы в бланк сыворотки. Дальше приём идёт
// ровно так, как если бы номер указывал на найденный заказ. Заказ номера прибор
// кормит сам — всё как прежде (C1, D3, D7, серия).
// Ревью выпуска 3.17.1: M1 — пробирка ищется только среди заказов визита не
// старше 7 дней (срок правила голых цифр, orderAge), новейшие первыми; у
// одного материала одни и те же анализы этого прибора в двух открытых
// оплаченных заказах (вчерашний ОАК и сегодняшний) — «неоднозначно»: меньший
// номер дописывал бы вчерашний бланк. M2 — заказ номера старше 7 дней пробирку
// не ищет (старая пробирка долгого визита, прогнанная снова, не ложится в
// сегодняшний ОАК): у него прежний путь и прежние тексты.

/** LAB_TUBE_ANCHOR_V1 — материал словами для «неоднозначно» (ключи specimenKey; прочее — сам текст). */
const SPECIMEN_WORDS = { urine: 'моча', plasma: 'плазма', serum: 'сыворотка', blood: 'кровь', '': 'материал не указан' };

/** LAB_TUBE_ANCHOR_V1 — заказ визита словами: «услуга» (№ N). Списки — по возрастанию номера. */
const orderWords = (o) => '«' + (o.service_name || o.service_id) + '» (№ ' + o.id + ')';
const byId = (sides) => [...sides].sort((a, b) => a.order.id - b.order.id);

/**
 * LAB_TUBE_ANCHOR_V1 — пробирку визита не выбрать: почему (why — заказы по
 * материалам или одинаковые анализы) и что делать.
 */
// LAB_PATIENT_BARCODE_V1 (ревью P4, F6) — совет был «печатайте этикетку … («Печать
// этикетки»)», а значок строки теперь печатает номер дня пациента (решение D2) —
// совет вёл туда же. Теперь: «Привязать»; у одинаковых анализов — и снять лишний заказ.
const BIND_ADVICE = 'привяжите пробу к нужному заказу кнопкой «Привязать»';
const TWINS_ADVICE = 'если анализ выставлен дважды по ошибке — снимите лишний заказ; иначе ' + BIND_ADVICE;
function anchorAmbiguousText(order, why, advice = BIND_ADVICE) {
  return 'неоднозначно: номер пробы — заказ № ' + order.id + ' «' + (order.service_name || order.service_id) + '», его панель этот прибор не кормит,'
    + ' а ' + why + ': чья это пробирка, не понять; ' + advice;
}
// LAB_PATIENT_BARCODE_V1 — of: чьи заказы — «визита» (пробирка визита) или «дня
// пациента» (номер этикетки дня, dayAnchor).
const materialsWhy = (groups, of = 'визита') => 'заказы ' + of + ', которые он кормит, — из разного материала ('
  + [...groups].map(([k, sides]) => [k, byId(sides)]).sort((a, b) => a[1][0].order.id - b[1][0].order.id)
    .map(([k, sides]) => (SPECIMEN_WORDS[k] || k) + ': ' + sides.map((s) => orderWords(s.order)).join(', ')).join('; ') + ')';
/** Ревью 3.17.1, M1 (c) — одинаковые анализы в нескольких открытых заказах: какие. */
const twinsWhy = (sides, of = 'визита') => 'одни и те же анализы этого прибора — в нескольких открытых заказах ' + of + ' ('
  + byId(sides).map((s) => orderWords(s.order)).join(', ') + ')';

/** Подтверждённые коды бланка заказа (как их сравнивает приём). */
const confirmedCodes = (s) => new Set(s.analytes.filter(confirmedCode).map((a) => codeKey(a.device_code)));

/**
 * LAB_TUBE_ANCHOR_V1 — заказ визита, в который идёт проба, когда заказ её номера
 * (order) этот прибор не кормит. Вызывающий спрашивает, только если заказ
 * номера лабораторный, не старше 7 дней (ревью 3.17.1, M2), прибор известен, у
 * заказа есть визит и orderSide(order) — отказ.
 * Кандидаты — заказы визита не старше 7 дней (M1). Внутри материала:
 *   — одна строка сообщения подходит к подтверждённому коду двух и больше
 *     открытых оплаченных невыданных заказов (у рабочего списка — общий
 *     подтверждённый код): «неоднозначно» (M1), названы эти заказы;
 *   — иначе открытый оплаченный невыданный, к которому подходит сообщение
 *     (новейший первым; другие придут к нему заказами визита, D3);
 *   — иначе открытый оплаченный невыданный, потом не оплаченный, потом
 *     выданный; при равных — новейший.
 * @param {object[]|null} observations  строки прибора сообщения; null — сообщения
 *        нет (рабочий список): несколько материалов — «неоднозначно»
 * @returns {{order:object, side:object} | {ambiguous:string} | null}
 *   side — orderSide найденного заказа; null — кормить нечего (прежний отказ).
 */
function tubeAnchor(db, order, ctx, observations = null) {
  const groups = new Map();   // ключ материала → заказы визита, новейшие первыми
  // LAB_MERGE_TRAY_V1 — строки другой карты (mergeClose) пробиркой этого номера не бывают.
  for (const s of mergeClose(order, visitLabSides(db, order, ctx, { repick: true })).filter((x) => x.closed !== 'merged')) {
    const k = specimenKey(s.order.service_specimen);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  if (!groups.size) return null;
  const hitBy = (s) => !!observations && planObservations(observations, s.analytes).taken.length > 0;
  let pool = [...groups.values()];
  if (pool.length > 1) {
    const hit = pool.filter((g) => g.some(hitBy));
    if (hit.length !== 1) return { ambiguous: anchorAmbiguousText(order, materialsWhy(groups)) };
    pool = hit;
  }
  // Ревью 3.17.1, M1 (b) — одни и те же анализы в нескольких открытых заказах:
  // одна строка сообщения (у рабочего списка — один подтверждённый код)
  // подходит к двум и больше открытым оплаченным заказам материала. Разные
  // услуги одной пробирки (ТТГ, Т4 св., Т3 св. одним сообщением CL-900i; ОАК и
  // лейкоформула) — не «одни и те же»: их делит D3 (planTube), как прежде.
  const open = pool[0].filter((s) => s.closed === '');
  const lineHits = (obs, s) => planObservations([obs], s.analytes).taken.length > 0;
  const twins = observations
    ? open.filter((s) => observations.some((obs) => lineHits(obs, s) && open.some((o) => o !== s && lineHits(obs, o))))
    : open.filter((s) => open.some((o) => o !== s && [...confirmedCodes(o)].some((c) => confirmedCodes(s).has(c))));
  if (twins.length > 1) return { ambiguous: anchorAmbiguousText(order, twinsWhy(twins), TWINS_ADVICE) };   // ревью P4, F6
  const rank = (s) => (s.closed === '' ? 0 : s.closed === 'unpaid' ? 1 : 2);
  // Открытый оплаченный, к которому подходит сообщение, — новейший первым;
  // другие такие же придут к нему заказами визита (D3). Нет — по рангу; sort
  // устойчив: при равных — порядок отбора, новейший первым.
  const { order: anchor, closed, ...side } = open.find(hitBy) || [...pool[0]].sort((a, b) => rank(a) - rank(b))[0];
  return { order: anchor, side };
}

// ═══ LAB_ONE_BARCODE_V1 (решение владельца 2026-11-07, п. 10) — ЭТИКЕТКА ДНЯ ВИЗИТА ═══
// Карточка очереди печатает ОДИН номер на день визита (shared/lab-day-label.js:
// 90000000 + самая старая открытая оплаченная лабораторная строка дня) и одну и ту
// же этикетку на каждую пробирку. Номер называет не заказ, а день визита: проба
// идёт в КАЖДУЮ лабораторную строку этого дня визита, которую кормит прибор
// сообщения (orderSide и подтверждённый код — как у D3 и пробирки визита), в
// любом порядке заказа и при любом материале услуги.
//
// Жалоба клиники («ОАК второй в списке — значения не ставятся»): этикетка 3.21 —
// на пробирку по материалу, «СОЭ» (материал не указан) и «ОАК» («Кровь») одного
// BC-780 получали разные номера, лаборатория клеила первый, и D3 не делил пробирку
// между разными материалами. По номеру дня материал заказа номера ничего не решает.
//
// Что решает материал — только моча против остального на ОДНОМ приборе (BS-200):
// номер на обеих пробирках один, и глюкоза мочи легла бы в «Биохимию» сыворотки.
// Прибор называет материал пробы (OBR-15: serum / urine) — берутся строки этого
// материала (и без материала; у пробы мочи — только если строки мочи у дня нет:
// ревью S3, L-5); не называет, а у дня визита на этом приборе есть и
// моча, и другой материал — «неоднозначно», ничего не пишется.
// Одни и те же анализы в двух открытых строках дня (отдельный забор того же дня,
// дважды выставленный ОАК) — «неоднозначно», как у пробирки визита (ревью 3.17.1,
// M1): угадывать нельзя; этикетка строки ведёт точно (у пробирки повторного забора
// она своя — lab-tube.js dayLabels own; ревью P4, F6: совет журнала — «Привязать»).
// Ревью S3, M-2 — «неоднозначно» только ОБЩИЕ коды: строка прибора, которая
// подходит к двум и больше открытым строкам дня («ОАК» и отдельный «Гемоглобин»:
// HGB; «Биохимия» и отдельная «Глюкоза»: GLU), не пишется никуда и названа в
// журнале с обоими заказами; остальные строки сообщения ложатся как обычно (WBC
// того же ОАК больше не уходит в лоток из-за общего HGB). Первой строке общий код
// не отдаётся: утренняя пробирка, ещё не прогнанная, получила бы значение дневной.
// Общие ВСЕ строки сообщения (второй забор того же анализа, BS-200 по тесту) —
// отказ целиком, как прежде.
// Дальше приём идёт как с номером строки: ворота оплаты, возврат, выдано (D7),
// серия — у каждой строки свои; номер в журнале — как прислал прибор.
//
// LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24, D1) — ДЕНЬ ПАЦИЕНТА вместо дня
// визита: «почему штрих-коды … с разными номерами, даже у одного пациента?» — у
// пациента в один день бывает два визита (приём у врача и отдельный визит в
// лабораторию), и у каждого был свой номер дня. Теперь номер — самая старая
// открытая оплаченная строка ПАЦИЕНТА за день в этом здании (lab-tube.js
// patientDayKey), и проба идёт в строки ВСЕХ его визитов этого дня, которые кормит
// прибор (patientDayLabSides выше), — какой бы ни была строка номера и в каком бы
// визите ни стоял анализ прибора. Правила внутри набора (материал, общие коды,
// выбор строки) — прежние. Этикетки строк (8 цифр не из ряда 9…), LAB- и пробирка
// визита (tubeAnchor, siblingSides) — по визиту, как прежде.

/** Материал, который назвал прибор (OBR-15): 'urine', 'other' или '' — не назвал. */
function materialHint(obrs) {
  for (const o of obrs || []) {
    const s = String((o && o.specimen) || '').trim().toLowerCase();
    if (!s) continue;
    return /urine|моч/.test(s) ? 'urine' : 'other';
  }
  return '';
}
const urineSide = (s) => specimenKey(s.order.service_specimen) === 'urine';
const otherMaterialSide = (s) => { const k = specimenKey(s.order.service_specimen); return k !== '' && k !== 'urine'; };

/** Номер этикетки дня словами для журнала: как прислан, иначе — как напечатан. */
// LAB_PATIENT_BARCODE_V1 — номер называет день ПАЦИЕНТА (все его визиты этого дня), а не визита.
const dayWords = (label, day) => 'номер пробы «' + label + '» — этикетка дня пациента ' + dmy(day);
const DAY_OF = 'дня пациента';   // LAB_PATIENT_BARCODE_V1 — чьи заказы в materialsWhy / twinsWhy номера дня

// Ревью P4, F6 — совет «Привязать» (у одинаковых анализов — и снять лишний заказ), см. BIND_ADVICE.
function dayAmbiguousText(label, day, why, advice = BIND_ADVICE) {
  return 'неоднозначно: ' + dayWords(label, day) + ', а ' + why + ': чья это пробирка, не понять; ' + advice;
}
const dayAgeText = (label, day) => dayWords(label, day) + ' — старше ' + BARE_ID_MAX_AGE_DAYS
  + ' дней: возможно, это старая этикетка; если проба этого пациента — нажмите «Привязать»';
const dayNothingText = (label, day) => dayWords(label, day) + ': ни одну лабораторную строку этого дня пациента этот прибор не кормит'
  + ' (панель услуги не привязана к нему или коды не подтверждены) — проверьте «Лаборатория → Панели» или привяжите пробу кнопкой «Привязать»';
const DAY_NO_DEVICE = 'номер пробы — этикетка дня пациента, а прибор этого сообщения неизвестен (его строку удалили или он не заведён):'
  + ' по такому номеру строку пациента выбирает прибор — значения не записаны; пробу привяжите кнопкой «Привязать»';

/**
 * LAB_ONE_BARCODE_V1 (ревью S3, L-4) — строку номера дня потом удалили (счёт
 * аннулировали, строку сняли), а номер уже наклеен на пробирки. След удалённой
 * строки (мигр. 281, lab_line_gone: визит и даты; пишет триггер) называет визит и
 * день — так же, как orderAge у живой строки; ключом дня становится другая строка
 * того же визита и того же дня (лабораторная первой, по возрастанию номера).
 * LAB_PATIENT_BARCODE_V1 — у визита строк этого дня не осталось (номер дня пациента
 * мог стоять у единственной строки одного из его визитов): ключом становится строка
 * ДРУГОГО визита того же пациента этого дня и того же здания (здание — визита следа:
 * у следа своей буквы нет) — лабораторная первой, меньший номер.
 * null — следа нет (номер чужой или до мигр. 281) или у дня не осталось строк.
 */
function goneDayKey(db, lineId) {
  let g = null;
  try {
    g = db.prepare(`SELECT g.visit_id, v.patient_id, v.sync_origin, ${localDate('g.created_at')} AS c, ${localDate('g.scheduled_at')} AS s, ${localDate('v.visit_date')} AS v
                      FROM lab_line_gone g LEFT JOIN visits v ON v.id = g.visit_id WHERE g.line_id = ?`).get(lineId);
  } catch { return null; }   // таблицы нет (база старее мигр. 281)
  if (!g) return null;
  const t = today(db);
  const day = [g.c, g.s, g.v].filter((d) => d && d <= t).sort().pop() || '';
  if (!day) return null;
  // LAB_LATER_DRAW_V1 (ревью R5, находка 6) — НОВЕЙШИЕ SIBLINGS_MAX строк визита (было — 100 старейших:
  // у долгого стационарного визита сегодняшние строки в них не попадали, и номер дня с удалённой
  // строкой-ключом не находил ничего); порядок выбора прежний — лабораторная первой, меньший номер.
  const rows = db.prepare(`SELECT vs.*, s.is_lab, s.name AS service_name, s.specimen AS service_specimen FROM visit_services vs
                             JOIN services s ON s.id = vs.service_id
                            WHERE vs.visit_id = ? ORDER BY vs.id DESC LIMIT ?`).all(g.visit_id, SIBLINGS_MAX)
    .sort((a, b) => (Number(b.is_lab) || 0) - (Number(a.is_lab) || 0) || a.id - b.id);
  const same = rows.find((r) => orderAge(db, r.id).day === day);
  // Ревью P4, F2 — визит следа позже сегодня — в день пациента он не входил: только его строки.
  if (same || g.patient_id == null || (g.v && g.v > t)) return same || null;
  // LAB_PATIENT_BARCODE_V1 — другой визит того же пациента, тот же день и здание; новейшие SIBLINGS_MAX строк пациента.
  // Ревью P4, F2 — не визит позже сегодня (patientDayLabSides его в набор не берёт).
  const other = db.prepare(`SELECT vs.*, s.is_lab, s.name AS service_name, s.specimen AS service_specimen FROM visit_services vs
                              JOIN services s ON s.id = vs.service_id
                             WHERE vs.visit_id IN (SELECT id FROM visits WHERE patient_id = ? AND id <> ? AND COALESCE(${localDate('visit_date')}, '') <= ?)
                               AND COALESCE(vs.sync_origin, '') = ?
                             ORDER BY vs.id DESC LIMIT ?`).all(g.patient_id, g.visit_id, t, originOf(g), SIBLINGS_MAX)
    .filter((r) => orderAge(db, r.id).day === day)
    .sort((a, b) => (Number(b.is_lab) || 0) - (Number(a.is_lab) || 0) || a.id - b.id);
  return other[0] || null;
}

/**
 * LAB_ONE_BARCODE_V1 — строки дня, в которые идёт проба по номеру этикетки
 * дня. line — строка номера (ключ: LAB_PATIENT_BARCODE_V1 — пациент, здание и день, orderAge). observations — строки
 * прибора; null — сообщения нет (рабочий список). hint — materialHint.
 * @returns {{order:object, side:object, closed:string, rest:object[], shared:Array<{obs:object, orders:number[]}>} | {ambiguous:string} | null}
 *   order — строка, которая идёт первой (как заказ номера: открытая оплаченная, к
 *   которой подходит сообщение; иначе по рангу); rest — остальные строки дня этого
 *   прибора (как siblingSides); shared — строки сообщения, общие для нескольких
 *   открытых строк дня (ревью S3, M-2: не пишутся, «неоднозначно»); null — прибор
 *   не кормит ни одной строки дня.
 */
function dayAnchor(db, line, ctx, observations = null, hint = '', label = '') {
  const { day } = orderAge(db, line.id);
  if (!day) return null;
  // LAB_LATER_DRAW_V1 (решение владельца 2026-12-24, ревью R5, находка 1) — номер дня — только строки
  // ПЕРВОГО забора (idx 0): анализ, назначенный после того, как пробирку его прибора уже взяли, —
  // отдельная пробирка со своей этикеткой (карточка: lab-tube.js dayLabels own 'later'). Номер дня в
  // неё не пишет и её значения не берёт: дневная пробирка с номером дня (Ретикулоциты) иначе писала
  // в утренний ОАК, и наоборот — какую прогнали первой.
  const card = patientDayDraws(db, line, day);
  const isLate = (o) => ((card.draws.get(Number(o.id)) || {}).idx > 0);
  const first = card ? card.lines.filter((o) => !isLate(o)) : [];
  // LAB_MERGE_TRAY_V1 — строки другой карты в наборе закрыты (mergeClose: 'merged'), как поздний забор.
  let pool = mergeClose(line, patientDayLabSides(db, line, ctx, day, first));   // LAB_PATIENT_BARCODE_V1 — строки дня пациента (все его визиты, это здание)
  // Ревью R6 (находка 5, D-R6-4) — строки позднего забора идут вслед за строками номера дня, но
  // ЗАКРЫТЫМИ ('later'): значения не получают, а код, доставшийся только им, — не «не использованы»
  // молча, а пометка у их строки и лоток (LATER_DRAW_DETAIL). В выбор строки, общие коды и «моча и
  // другой материал» они не входят; рабочий список по номеру дня (dayWorklist) их не просит.
  let late = card ? mergeClose(line, patientDayLabSides(db, line, ctx, day, card.lines.filter((o) => isLate(o) && !card.skip.has(Number(o.id))))
    .map((s) => ({ ...s, closed: s.closed || 'later' }))) : [];   // LAB_MERGE_TRAY_V1 — пришедшая с другой карты — её пометка
  // Ревью S3, L-5 — проба мочи: есть строка мочи — только строки мочи (строка без
  // «Материала» — обычно биохимия, у которой его не заполнили: креатинин мочи лёг бы
  // в сывороточный бланк); строки мочи нет — и строки без материала, как прежде.
  // Ревью P4, F5 — проба мочи: выданная или возвращённая строка мочи здесь В СЧЁТ — повторный
  // прогон выданной мочи идёт к ней (D7: «требует подтверждения человеком»), а не в бланк
  // строки без материала (L-5 выше).
  if (hint === 'urine') pool = pool.some(urineSide) ? pool.filter(urineSide) : pool.filter((s) => !otherMaterialSide(s));
  else if (hint === 'other') pool = pool.filter((s) => !urineSide(s));
  if (hint === 'urine') late = late.filter(urineSide);
  else if (hint === 'other') late = late.filter((s) => !urineSide(s));
  if (!pool.length) return null;
  // LAB_MERGE_TRAY_V1 — все строки набора — другой карты: в «Привязать» целиком.
  if (pool.every((s) => s.closed === 'merged')) return { merged: MERGED_TUBE_TEXT(label || dayLabelValue(line.id)) };
  // Ревью P4, F5 — «моча и другой материал» решают только строки в работе: открытые
  // оплаченные и НЕ оплаченные (стаканчик мочи бывает на приборе до оплаты — как прежде
  // внутри визита). Выданная и возвращённая строка пробирки не ждёт: «Белок мочи»,
  // выданный утром в другом визите, делал номер дня сыворотки «неоднозначным», и
  // результат без материала (LIS Proxy) уходил в лоток, хотя карточка (только открытые
  // оплаченные пробирки) печатала номер дня без исключения.
  // Ревью P4b, G1 — но у пробы (сообщение есть) выданная и возвращённая строка снова в
  // счёте, если строки сообщения подходят к её анализам: стаканчик выданного «Креатинина
  // мочи», прогнанный снова без материала, иначе переписывал креатинин сыворотки. Без
  // сообщения (рабочий список) — только строки в работе, как в F5.
  const split = pool.filter((s) => s.closed !== 'merged' && (s.closed === '' || s.closed === 'unpaid'
    || (!!observations && planObservations(observations, s.analytes).taken.length > 0)));   // LAB_MERGE_TRAY_V1 — строки другой карты материал не решают
  if (split.some(urineSide) && split.some(otherMaterialSide)) {
    const groups = new Map();
    for (const s of split) {
      const k = specimenKey(s.order.service_specimen);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(s);
    }
    return { ambiguous: dayAmbiguousText(label, day, materialsWhy(groups, DAY_OF) + ', и материал пробы прибор не назвал') };
  }
  const a = tubeFill(pool, observations, (twins) => dayAmbiguousText(label, day, twinsWhy(twins, DAY_OF), TWINS_ADVICE));   // ревью P4, F6
  return a.ambiguous || !late.length ? a : { ...a, rest: [...a.rest, ...late] };
}

/**
 * LAB_LATER_DRAW_V1 — раскладка пробы по строкам одной пробирки (вынесено из dayAnchor без
 * изменений — им пользуются и номер дня, и своя этикетка пробирки, ownLabelTube): общие коды
 * (ревью S3, M-2 — строка прибора подходит к двум и больше открытым строкам: не пишется никуда;
 * общие ВСЕ — «неоднозначно», twinsText), строка, которая идёт первой (открытая, к которой
 * подходит сообщение; prefer — и она такая — она; иначе по рангу), остальные — rest.
 * @returns {{order:object, side:object, closed:string, rest:object[], shared:object[]}|{ambiguous:string}}
 */
function tubeFill(pool, observations, twinsText, prefer = null) {
  const open = pool.filter((s) => s.closed === '');
  const lineHits = (obs, s) => planObservations([obs], s.analytes).taken.length > 0;
  // Ревью S3, M-2 — общие коды: строка прибора подходит к двум и больше открытым строкам дня.
  const shared = [];
  let rest = observations;
  if (observations) {
    for (const obs of observations) {
      const to = open.filter((s) => lineHits(obs, s));
      if (to.length > 1) shared.push({ obs, orders: to.map((s) => s.order.id).sort((a, b) => a - b) });
    }
    if (shared.length) {
      if (shared.length === observations.length) {
        const twins = open.filter((s) => shared.some((a) => a.orders.includes(s.order.id)));
        return { ambiguous: twinsText(twins) };
      }
      const gone = new Set(shared.map((a) => a.obs));
      rest = observations.filter((o) => !gone.has(o));
    }
  }
  const hitBy = (s) => !!rest && planObservations(rest, s.analytes).taken.length > 0;
  const rank = (s) => (s.closed === '' ? 0 : s.closed === 'unpaid' ? 1 : s.closed === 'merged' ? 3 : 2);   // LAB_MERGE_TRAY_V1 — 'merged' последней
  const mine = prefer != null ? open.find((s) => Number(s.order.id) === Number(prefer) && hitBy(s)) : null;
  const pick = mine || open.find(hitBy) || [...pool].sort((a, b) => rank(a) - rank(b))[0];
  const { order, closed, ...side } = pick;
  return { order, side, closed, rest: pool.filter((s) => s !== pick), shared };
}

/**
 * Запись значений прибора в бланк заказа: D6 — в черновике машина побеждает
 * набранное руками (выданное отсеяно раньше). Возвращает номера записанных
 * строк бланка — им ставится номер строки лотка (ревью R4, п. B).
 */
function writeFills(db, orderId, fills) {
  const ids = [];
  // LAB_FLAG_SEX_RANGE_V1 (владелец 2026-11-27: ферритин 7.54 при норме 13–147 —
  // «Норма») — диапазон показателя по полу пациента, как у листа ввода
  // (laboratory.js refFor). Ферритин, гормоны заведены ТОЛЬКО с нормами
  // женщин/мужчин; общий ref_low/ref_high у них пуст, и приём ставил «Норму»
  // любому значению: оснований для флага не было.
  const pt = db.prepare(`SELECT p.gender FROM visit_services vs JOIN visits v ON v.id = vs.visit_id
                           JOIN patients p ON p.id = v.patient_id WHERE vs.id = ?`).get(orderId);
  const gender = String((pt && pt.gender) || '').toLowerCase();
  for (const { obs, analyte } of fills) {
    const a = { ...analyte, ...sexRange(analyte, gender) };
    // LIS_VENDOR_EXACT_V1 (D0) — одна десятичная запятая между цифрами у
    // числовой строки — точка, на любом проводе: в бланке «9.81», окно
    // результатов (<input type=number>) его показывает, numeric_value есть,
    // и диапазон клиники ставит флаг. Раньше «9,81» ложилось текстом.
    const value = valueOf(obs);
    const num = obs.valueType === 'NM' && /^-?\d+(\.\d+)?$/.test(value) ? parseFloat(value) : null;
    // LIS_VENDOR_EXACT_V1 (D0) — основание флага (resultFlag); без основания
    // — умолчание колонки 'normal': flag NOT NULL (мигр. 006), NULL сорвал бы запись.
    const flag = resultFlag({ num, refLow: a.ref_low, refHigh: a.ref_high, abnormal: obs.abnormal, deviceRange: obs.range,
      qualitative: obs.qualitative }) || 'normal';   // LIS_VENDOR_EXACT_V1 (D6) — ответ OBX-9
    // Инвариант 3 и 4: диапазон, имя и единица — из панели. Диапазон прибора
    // берётся только там, где клиника свой не задала.
    // LIS_VENDOR_EXACT_V1 (D6) — OBX-7 «-» (Mindray: диапазона нет) — пусто,
    // а не «-» в графе «Референс» бланка.
    const range = a.ref_text
      || (a.ref_low != null || a.ref_high != null ? `${a.ref_low == null ? '' : a.ref_low}-${a.ref_high == null ? '' : a.ref_high}`
        : (hasDeviceRange(obs.range) ? obs.range : ''));

    // LAB_PANEL_DEDUP_V1 (ревью L2) — строк с этим показателем у заказа может быть несколько
    // (время задвоенных панелей): обновляется САМАЯ НОВАЯ — её показывают лист ввода и бланк
    // (больший id побеждает). Без порядка SQLite отдавал самую старую, и значение прибора
    // на бланке не появлялось.
    const existing = db.prepare('SELECT id FROM lab_results WHERE visit_service_id = ? AND parameter = ? ORDER BY id DESC LIMIT 1').get(orderId, a.name);
    if (existing) {
      // D6 — машина побеждает в ЧЕРНОВИКЕ (выданное отсеяно выше).
      db.prepare(`UPDATE lab_results SET value = ?, numeric_value = ?, unit = ?, reference_range = ?,
                    ref_low = ?, ref_high = ?, flag = ?, source = 'analyzer', raw_value = ?,
                    entered_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                  WHERE id = ?`)
        .run(value, num, a.unit || '', range, a.ref_low, a.ref_high, flag, obs.rawValue || null, existing.id);   // LIS_VENDOR_EXACT_V1 (D0) — value с точкой; LAB_ROUND_V1 — raw_value
      ids.push(existing.id);
    } else {
      ids.push(db.prepare(`INSERT INTO lab_results
                    (visit_service_id, parameter, value, numeric_value, unit, reference_range, ref_low, ref_high, flag, entered_by, source, raw_value)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'analyzer', ?)`)
        .run(orderId, a.name, value, num, a.unit || '', range, a.ref_low, a.ref_high, flag, obs.rawValue || null).lastInsertRowid);   // LIS_VENDOR_EXACT_V1 (D0); LAB_ROUND_V1 — полное значение прибора
    }
  }
  return ids;
}

/**
 * Инвариант 1: до «resulted», и ни шагом дальше. verified_* не трогаем.
 * sample_collected_at не подставляем: времени забора мы не наблюдали, и
 * выдумать его значило бы записать в карту факт, которого не было.
 * LIS_REAL_ANALYZERS_V1 (ревью R4, п. C) — статус, из которого прибор перевёл
 * заказ в «результаты внесены», запоминается: «Привязать» к другому заказу,
 * опустошившее бланк, вернёт ровно его. Уже стоящий «результаты внесены» прибор
 * не переводил — запомненное не трогается.
 */
function markResulted(db, order) {
  if (order.status === 'completed') return;
  db.prepare(`UPDATE visit_services SET lis_status_before = CASE WHEN status = 'resulted' THEN lis_status_before ELSE status END,
                status = 'resulted' WHERE id = ?`).run(order.id);
  // CRM_REAL_BOOKING_V1 — прибор отдал результат по пробе, которую взяли у
  // человека здесь: для заявки колл-центра это доказательство прихода.
  crmServiceEvidence(db, [order.id]);
}

/** LIS_VENDOR_EXACT_V1 (п. 5) — каждая подтверждённая строка бланка заказа держит значение. */
function blankComplete(db, side) {
  const has = db.prepare("SELECT 1 FROM lab_results WHERE visit_service_id = ? AND parameter = ? AND TRIM(COALESCE(value, '')) <> ''");
  const expected = side.analytes.filter(confirmedCode);
  return expected.length > 0 && expected.every((a) => !!has.get(side.order.id, a.name));
}

/**
 * LIS_VENDOR_EXACT_V1 (п. 5) — сообщение заполнило бланк заказа (каждая
 * подтверждённая строка держит значение, и само сообщение для этого заказа
 * чистое): ранние строки лотка ЭТОГО заказа с ЭТОГО ЖЕ прибора, всё сказанное
 * которыми теперь в бланке, закрываются (resolved_at) с отметкой, каким
 * сообщением: проба до настройки («панель … не привязана к анализатору»),
 * частичная отправка («Отправить незавершенные пробы» CL-900i — «не пришли:
 * …»), проба до оплаты или до «Добавить» прибор.
 * Закрывается строка, только если её значения — те же, что в бланке
 * (пересчёт сырого нынешним сопоставлением: другой прогон с другими числами
 * сверяет человек), и в ней нет того, что разбирает человек: «повтор»,
 * «не подтверждено» (D4), «неоднозначно» (D3). Строки других заказов, другого
 * прибора, ждущие строки серии (их принимает серия) и разобранные человеком не
 * трогаются; статус и сырое — как были (инвариант 2).
 */
function closeStaleRows(db, { sides, k, deviceId, msgId, profile }) {
  const target = sides[k];
  const rows = db.prepare(`SELECT id, raw, detail FROM lab_device_messages
                            WHERE visit_service_id = ? AND device_id = ? AND id <> ? AND kind = 'result'
                              AND status IN ('unmapped', 'unmatched') AND resolved_at IS NULL AND disputes IS NULL
                            ORDER BY id DESC LIMIT ?`).all(target.order.id, deviceId, msgId, STALE_SCAN_MAX);
  if (!rows.length) return;
  // Заказы — как у самой пробы: этот первым, потом другие заказы визита.
  const order = [target, ...sides.filter((s, i) => i !== k)];
  const inBlank = db.prepare('SELECT value, raw_value FROM lab_results WHERE visit_service_id = ? AND parameter = ? ORDER BY id DESC LIMIT 1');   // LAB_PANEL_DEDUP_V1 (ревью L2) — та строка, что на бланке; raw_value — ревью S3, L-2
  const roundOn = labRoundSetting(db);
  for (const r of rows) {
    const d = String(r.detail || '');
    if (d.startsWith(SERIES_PENDING_PREFIX) || d.includes('повтор:') || d.includes('не подтверждено')
      || d.includes('неоднозначно') || d.includes(REATTACHED_NOTE)) continue;
    const head = mshOf(r.raw);
    const w = wireFor({ profile, facility: head.facility, app: head.app });
    if (readEnvelope(r.raw, w).service) continue;
    const t = planTube(readObs(db, r.raw, w).observations,   // LAB_ROUND_V1
                       order.map((s, i) => ({ analytes: s.analytes, tier: i === 0 ? 0 : (s.closed ? 2 : 1) })));
    const fills = t.plans.flatMap((p, i) => p.fills.map((f) => ({ orderId: order[i].order.id, f })));
    if (t.ambiguous.length || !fills.length) continue;
    const same = fills.every(({ orderId, f }) => {
      const b = inBlank.get(orderId, f.analyte.name);
      return !!b && String(b.value == null ? '' : b.value).trim() !== '' && sameValue(labReadingOf(b.value, b.raw_value, roundOn), valueOf(f.obs));
    });
    if (!same) continue;
    const note = closedNote(target.order.id, msgId);
    db.prepare(`UPDATE lab_device_messages SET resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
                  detail = CASE WHEN COALESCE(detail, '') = '' THEN ? ELSE detail || '; ' || ? END
                WHERE id = ? AND resolved_at IS NULL`).run(note, note, r.id);
  }
}

/**
 * Принимает ОДНО сообщение и возвращает 'AA' либо 'AE' — то, что уйдёт прибору.
 *
 * 'AA' означает «принято и сохранено», а не «применено»: сообщение, не нашедшее
 * заказ, лежит в лотке и ждёт человека, и повторять его прибору незачем. 'AE'
 * отдаётся только там, где повтор ИМЕЕТ смысл: мусор на входе и сорванная
 * запись.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} raw     сырой текст сообщения
 * @param {string} peer    адрес отправителя (для лотка)
 * @param {number|null} deviceId  устройство, если удалось определить
 * @param {{touch?: boolean, sampleIdOverride?: number, wire?: string}} [opts]
 *        touch: false — не отмечать прибор «на связи» (LIS_ANALYZER_LIST_V1,
 *        ревью M4): ручная привязка из лотка прогоняет СТАРОЕ сообщение, и
 *        нажатие человека — не голос анализатора.
 *        sampleIdOverride (LIS_REAL_ANALYZERS_V1_SAMPLE) — номер заказа назвал
 *        человек («Привязать»): поля OBR не читаются, правило голых цифр не
 *        действует, сырое сообщение не подменяется, в журнале — «привязано
 *        вручную». LIS_VENDOR_EXACT_V1 (N1) — и «повтор» не держит: человек
 *        принял новые значения.
 *        wire — провод назван явно (иначе — по MSH-4 и профилю прибора).
 *        acceptHeld (LIS_HELD_ATTACH_V1) — «Привязать» строки лотка, которую
 *        держал «повтор» (N1), сканом этикетки: { orderId, disputes } — заказ,
 *        к которому строка привязана, и её споры (lab_device_messages.disputes).
 *        Только при scanLabel: смотрите блок N1 ниже.
 *        receivedAt (LAB_RERUN_V1) — received_at строки лотка, которую прогоняет
 *        «Привязать»: заказанный «Повторить анализ» повтор — только сообщение, пришедшее не
 *        раньше отметки. Вживую — сейчас.
 */
export function ingestMessage(db, raw, peer = '', deviceId = null, opts = {}) {
  const manual = opts.sampleIdOverride != null;
  // LAB_SCAN_BIND_V1 — номер отсканировали с этикетки в «Привязать»: приём идёт так,
  // как будто его прислал прибор (правило голых цифр, срок, «повтор», ворота), а
  // строка журнала говорит, что номер — со сканера и что прислал сам прибор.
  const scan = !manual && opts.scanLabel != null ? scannedLabel(opts.scanLabel) : null;
  // LIS_REAL_ANALYZERS_V1_SAMPLE — у привязанного вручную каждая строка
  // журнала говорит об этом: номер выбрал человек, а не прибор.
  // LIS_REAL_ANALYZERS_V1 (ревью R3, п. 7) — opts.report: чем кончился приём
  // (статус строки, её номер, сколько строк бланка записано) — привязка из
  // лотка снимает значения из прежнего заказа, только если новый их принял.
  const scanNote = scan ? SCANNED + (opts.scanFrom ? ' (прибор прислал «' + String(opts.scanFrom) + '»)' : '') : '';   // LAB_SCAN_BIND_V1
  const record = (o) => {
    const note = manual ? MANUAL : scanNote;
    const row = note ? { ...o, detail: o.detail ? o.detail + '; ' + note : note } : o;
    // LIS_PROXY_V1 — запрос LIS Proxy уже в журнале (записан до разбора): приём дописывает ту же строку.
    const id = recordMessage(db, opts.journalId != null ? { ...row, id: opts.journalId } : row);
    // LIS_HELD_ATTACH_V1 — detail: причина приёма без пометки «привязано …» — отказ «Привязать» говорит её.
    if (opts.report) Object.assign(opts.report, { status: o.status, rowId: id, detail: o.detail || '' });
    return id;
  };

  try {
    parseMessage(raw);
  } catch (e) {
    record({ deviceId, peer, raw, status: 'rejected', detail: e.message });
    return 'AE';
  }

  // LIS_REAL_ANALYZERS_V1_SAMPLE — провод прибора: сообщения переадресателя
  // (MSH-4 = LabPC) — forwarder, иначе провод профиля, иначе default (прежние
  // профили и прибор без профиля читаются ровно как раньше).
  // LIS_VENDOR_EXACT_V1 (N2) — и added: находка, которую человек ещё не добавил.
  const device = deviceId ? db.prepare('SELECT profile, added, via FROM lab_devices WHERE id = ?').get(deviceId) : null;   // via: LIS_PROXY_V1
  // LIS_PROXY_V1 — прибор за LIS Proxy (мигр. 239): прокси шлёт по значению в запросе, номер — только этикетка.
  const proxy = !!(device && device.via === 'lisproxy');
  const profile = device ? getProfile(device.profile) : null;
  // LIS_REAL_ANALYZERS_V1 (ревью R1, п. 11) — и по тому, как сообщение называет
  // себя (MSH-3/4): BS-200 на строке без профиля или с чужим профилем не
  // читает OBR-3; при споре профиля и сообщения — безопасный провод.
  const head = mshOf(raw);
  // LIS_REAL_ANALYZERS_V1 (ревью R2, п. 12) — спор профиля и сообщения ниже
  // кладёт сообщение в лоток; безопасный провод — для номера человеку.
  const decision = opts.wire ? { wire: opts.wire, conflict: false } : wireDecision({ profile, facility: head.facility, app: head.app });
  const wire = decision.wire;

  // LIS_VENDOR_EXACT_V1 (п. 6) — служебное сообщение (контроль качества,
  // калибровка, запрос рабочего списка) к сопоставлению с пациентом не
  // доходит НИКОГДА: ни с номером прибора, ни с номером человека. receive.js
  // отводит его раньше приёма, «Привязать» (rpc/lis.js) отказывает; здесь —
  // последняя стена для любого другого пути. Вид — тем же проводом, что у
  // receive.js (wire.js readEnvelope: химия и ИХЛА Mindray — MSH-16;
  // гематология Mindray — MSH-11 и OBR-4 с 99MRC; A1000 — по правилу провода).
  const env = readEnvelope(raw, wire);
  if (env.service) {
    if (opts.touch !== false) touchDevice(db, deviceId);
    record({ deviceId, peer, raw, sampleId: env.kind === 'query' ? env.queryBarcode : '', status: 'unmatched',
      detail: SERVICE_DETAIL[env.kind] || SERVICE_DETAIL.query, kind: env.kind, resolved: true });
    return 'AA';
  }
  const { obrs, observations } = readObs(db, raw, wire);   // LAB_ROUND_V1 — числа прибора до 2 знаков, если так настроила клиника

  // Номер пробы — из поля провода: LAB- в OBR-2 или OBR-3 бьёт всё, иначе
  // основное поле, иначе запасное (wire.js pickSampleId). Номер, названный
  // человеком, — как есть.
  // LIS_REAL_ANALYZERS_V1 (ревью R1, пп. 1, 2, 5) — у КАЖДОГО OBR и во всех
  // компонентах поля; разные номера у разных OBR — номера нет; первый непустой.
  const pick = manual
    ? { sampleId: String(opts.sampleIdOverride), value: String(opts.sampleIdOverride), lab: false, conflict: false }
    : scan || pickMessageSample(obrs, wire);   // scan: LAB_SCAN_BIND_V1

  const base = { deviceId, peer, raw, sampleId: pick.sampleId };
  // LIS_ANALYZER_LIST_V1 — «на связи» на ЛЮБОМ разобранном сообщении известного
  // прибора. Раньше отметка ставилась, только когда проба ложилась в бланк:
  // прибор, чьи пробы не находили заказ, выглядел молчащим неделями («kjkj» —
  // «молчит с 10.09», а слал до 14.09). Мусор (rejected, выше) прибор не
  // отмечает: неразобранное не доказывает, что говорил анализатор.
  // Ревью M4: и повторный прогон из лотка — тоже нет (opts.touch = false).
  if (opts.touch !== false) touchDevice(db, deviceId);

  // LIS_REAL_ANALYZERS_V1 (ревью R2, п. 12) — строка прибора и само сообщение
  // называют РАЗНЫЕ модели с разными проводами (строка — BC-780, сообщение —
  // «Mindray|BS-200E»): где номер пробы, где код и значение, решает провод, и
  // выбрать наугад — значит, может быть, прочесть место в штативе как номер
  // или RLU как результат. Ничего не читается, в лоток; номер в sample_id — по
  // безопасному проводу (у BS-200 OBR-3 не читается и здесь), для человека.
  // И при ручной привязке: номер назвал человек, но провод он не выбирал.
  if (decision.conflict) {
    const said = [head.app, head.facility].filter(Boolean).join(' ');
    record({ ...base, status: 'unmatched', detail: 'прибор заведён как «' + decision.rowModel + '», а сообщение — от «' + said
      + '» (модель «' + decision.messageModel + '»): у этих моделей разные поля номера пробы и значений — значения не прочитаны;'
      + ' исправьте модель прибора в «Анализаторах»' });
    return 'AA';
  }

  // Две РАЗНЫЕ этикетки LAB- в OBR-2 и OBR-3 — чья проба, не знает никто:
  // номера нет, бланки не трогаются, в sample_id — оба номера.
  if (pick.conflict) {
    record({ ...base, status: 'unmatched', detail: CONFLICT_DETAIL[pick.why] || CONFLICT_DETAIL.fields });
    return 'AA';
  }
  // LIS_PROXY_V1 (решение владельца 2026-10-09, п. 3) — у прибора за LIS Proxy номер
  // пробы — только этикетка LAB-: тип BS-200 прокси кладёт в поле штрихкода номер
  // пациента (PID-2), и правило голых цифр ниже заполнило бы бланк ДРУГОГО
  // пациента. Вход прокси (lisproxy.js) такое сюда не пускает; это стена на
  // случай любого другого пути. Номер, названный человеком («Привязать»), — как прежде.
  // LAB_BARCODE_DIGITS_V1 (решение владельца 2026-10-20) — и штрихкод новой
  // этикетки: ровно 8 цифр, как напечатано («00000123», wire.js
  // labelBarcodeNumber); номер пациента без нулей впереди так не выглядит.
  // Дальше — правило голых цифр, как у прибора без прокси: заказ открыт и не
  // старше 7 дней (номер, набранный нулями до 8 цифр, отсекает только оно).
  if (proxy && !manual && !pick.lab && labelBarcodeNumber(pick.value) == null) {
    record({ ...base, status: 'unmatched', detail: PROXY_NOT_TUBE + ': ' + (pick.sampleId || '(пусто)') + ' — заказ не ищется; пробу привяжите кнопкой «Привязать»' });
    return 'AA';
  }
  // LIS_REAL_ANALYZERS_V1 (ревью R1, пп. 2 и 8) — в поле номера не этикетка
  // Easy-Med и не голые цифры («2^15», «QC1», «lab_2», «LAB-123»): номера нет.
  // Раньше «LAB2», «lab 2», «LAB-123» сходили за этикетку и обходили правило
  // голых цифр, а у «2^15» читался компонент 1.
  // LAB_SCAN_BIND_V1 — «Inv.…»: анализатор не прочитал штрихкод пробирки. Номер не
  // ищется; человеку — где пробирка и что сделать.
  const place = pick.foreign ? noReadSample(pick.sampleId) : null;
  if (place) {
    record({ ...base, status: 'unmatched', detail: 'анализатор не прочитал штрихкод пробирки (штатив ' + place.rack + ', место ' + place.pos
      + ') — нажмите «Привязать» и отсканируйте этикетку этой пробирки сканером (или наберите 8 цифр под штрихкодом)' });
    return 'AA';
  }
  if (pick.foreign) {
    record({ ...base, status: 'unmatched', detail: 'номер пробы «' + pick.sampleId + '» — не этикетка Easy-Med и не номер из одних цифр'
      + ' (этикетка — «LAB-» и не меньше 6 цифр) — проверьте настройку штрихкода на приборе; если проба вашего заказа — нажмите «Привязать»' });
    return 'AA';
  }
  // LIS_VENDOR_EXACT_V1 (решение владельца 2026-10-06, п. 4) — голые цифры —
  // только номер с этикетки (PLAIN_NUMBER_MIN_DIGITS выше): номер самого
  // прибора заказ даже не ищет — в лоток, без привязки к чьему-либо заказу.
  if (!pick.lab && !manual) {
    const plain = plainNumberRefusal(pick.value, wire);
    if (plain) {
      record({ ...base, status: 'unmatched', detail: plain });
      return 'AA';
    }
  }

  const vsId = parseSampleId(pick.value);
  // LAB_ONE_BARCODE_V1 — номер этикетки дня визита: по нему читается строка-ключ
  // (LAB_PATIENT_BARCODE_V1 — пациент, здание и день), а проба идёт в строки дня, которые кормит прибор (dayAnchor).
  const dayLine = dayLabelLine(vsId);

  // LAB_TUBE_ANCHOR_V1 — let: заказ номера прибор не кормит — дальше идёт заказ визита, который кормит (ниже).
  let order = vsId
    ? db.prepare(`SELECT vs.*, s.is_lab, s.name AS service_name, s.specimen AS service_specimen FROM visit_services vs
                    JOIN services s ON s.id = vs.service_id
                   WHERE vs.id = ?`).get(dayLine != null ? dayLine : vsId)   // service_specimen: LIS_PROXY_V1 (ревью C1) — материал пробирки для D3
    : null;
  // Ревью S3, L-4 — строку номера дня удалили: ключ дня — другая строка того же визита и дня (LAB_PATIENT_BARCODE_V1 — или другого визита пациента).
  if (!order && dayLine != null) order = goneDayKey(db, dayLine);

  if (!order) {
    record({ ...base, status: 'unmatched', detail: 'заказ по номеру пробы не найден' });
    return 'AA';
  }
  // LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25) — карты пациента объединили, а номер напечатан для
  // ПРЕЖНЕЙ карты (mergedNumberRefusal): в лоток, ничего не пишется, заказ не привязывается. Номер,
  // названный человеком («Привязать» номером заказа), — его решение; скан этикетки — как прибор.
  if (!manual) {
    const merged = mergedNumberRefusal(db, order, vsId, pick.value);
    if (merged) {
      record({ ...base, status: 'unmatched', detail: merged });
      return 'AA';
    }
  }
  // Панель, прибор, модель, подтверждения заказа пробирки — orderSide (выше).
  // LAB_TUBE_ANCHOR_V1 — читается ДО правила голых цифр и ворот (только
  // чтение): ворота заказа номера не должны держать пробирку визита —
  // неоплаченная первая услуга, которую этот прибор не кормит, не мешает
  // оплаченному ОАК; правило голых цифр судит заказ, куда ляжет результат.
  const sender = deviceId ? db.prepare('SELECT profile, name FROM lab_devices WHERE id = ?').get(deviceId) : null;
  const ctx = { deviceId, sender, profile, messageModel: guessProfile({ app: head.app, facility: head.facility }) };
  let x = orderSide(db, order, ctx);
  // LAB_ONE_BARCODE_V1 — этикетка дня визита: строка, которая пойдёт первой, и
  // остальные строки дня этого прибора (dayRest — вместо siblingSides ниже).
  // Прибор неизвестен или ещё не добавлен, день старше 7 дней (у номера,
  // названного человеком, срок не судится — как у голых цифр), прибор не кормит
  // ни одной строки дня, «неоднозначно» — в лоток сразу, строка не при заказе.
  let dayRest = null;
  let dayShared = [];   // ревью S3, M-2 — общие коды строк дня: не пишутся никуда, «неоднозначно»
  if (dayLine != null) {
    const { day, recent } = orderAge(db, order.id);
    const label = pick.value || dayLabelValue(dayLine);
    let refusal = '';
    let a = null;
    if (!deviceId) refusal = DAY_NO_DEVICE;
    else if (device && Number(device.added) === 0) refusal = NOT_ADDED_DETAIL;
    else if (!recent && !manual) refusal = dayAgeText(label, day);
    else {
      a = dayAnchor(db, order, ctx, observations, materialHint(obrs), label);
      if (!a) refusal = dayNothingText(label, day);
      else if (a.ambiguous) refusal = a.ambiguous;
      else if (a.merged) refusal = a.merged;   // LAB_MERGE_TRAY_V1
    }
    if (refusal) {
      record({ ...base, status: 'unmatched', detail: refusal });
      return 'AA';
    }
    order = a.order;
    x = a.side;
    dayRest = a.rest;
    dayShared = a.shared || [];
  }
  // LAB_LATER_DRAW_V1 (ревью R5, находки 1, 2, 5) — номер строки — СВОЯ ЭТИКЕТКА пробирки у карточки
  // (поздний забор, повторный забор, моча + другой материал): проба идёт в строки этой пробирки дня
  // пациента, из всех его визитов (ownLabelTube), и раскладывается, как по номеру дня (tubeFill: общие
  // коды — «неоднозначно»). Строка номера идёт первой, если сообщение к ней подходит. Прибор не кормит
  // ни одну строку пробирки (или неизвестен, не добавлен) — прежним путём (siblingSides, tubeAnchor).
  if (dayLine == null && deviceId && !(device && Number(device.added) === 0) && order.is_lab) {
    const own = ownLabelTube(db, order, ctx);
    if (own && own.sides.length) {
      const label = pick.value || String(vsId);
      // LAB_MERGE_TRAY_V1 — все строки пробирки — другой карты: в «Привязать» целиком.
      if (own.sides.every((s) => s.closed === 'merged')) {
        record({ ...base, status: 'unmatched', detail: MERGED_TUBE_TEXT(label) });
        return 'AA';
      }
      const a = tubeFill(own.sides, observations, (twins) => ownAmbiguousText(label, twinsWhy(twins, OWN_OF), TWINS_ADVICE), order.id);
      if (a.ambiguous) {
        record({ ...base, status: 'unmatched', detail: a.ambiguous });
        return 'AA';
      }
      order = a.order;
      x = a.side;
      dayRest = a.rest;
      dayShared = a.shared || [];
    }
  }
  // LAB_TUBE_ANCHOR_V1 (решение владельца 2026-10-20) — заказ номера этот прибор
  // не кормит, а одна этикетка визита несёт номер ПЕРВОЙ услуги: проба идёт в
  // заказ того же визита, который прибор кормит (tubeAnchor), и дальше всё —
  // правило голых цифр, ворота, N2, D3, D7, серия — как если бы номер указывал
  // на него; в журнале номер — как прислал прибор. «Лабораторная» ниже — у
  // заказа номера (нелабораторный заказ пробирку не ищет). Не выбрать —
  // «неоднозначно», не пишется ничего; строка при заказе номера — как у прочих
  // отказов (этикетка LAB- и номер человека). Кормить нечего — прежний отказ
  // ниже. «Привязать» — так же: человек набирает номер «Проба» карточки, а это
  // тоже номер первой услуги.
  // Ревью выпуска 3.17.1, M2 — только у заказа номера не старше 7 дней (orderAge),
  // при любом виде номера: старая пробирка долгого визита, прогнанная снова, не
  // ложится в сегодняшний ОАК — у неё прежний путь и прежние тексты.
  const anchor = dayRest == null && order.is_lab && !x.ok && deviceId && order.visit_id != null && orderAge(db, order.id).recent   // dayRest: LAB_ONE_BARCODE_V1 — строку дня уже выбрал dayAnchor
    ? tubeAnchor(db, order, ctx, observations) : null;
  const moved = anchor && anchor.order ? anchor : null;
  // Голые цифры — только для открытого заказа последних 7 дней (решение
  // владельца 2026-10-01). Отказ НЕ привязывает сообщение к найденному заказу
  // (visit_service_id = NULL): скорее всего это чужой пациент, и лента не
  // должна показывать его имя рядом с пробой. Лаборант может «Привязать».
  // LAB_TUBE_ANCHOR_V1 (решение владельца 2026-10-20) — судится заказ, в который
  // ляжет результат: при пробирке визита — найденный (выданная «Время
  // свертываемости» не держит открытый ОАК; выданный или старый ОАК —
  // отказ), иначе — заказ номера, как прежде. Номер в тексте — как прислан.
  if (!pick.lab && !manual) {
    const refusal = bareIdRefusal(db, moved ? moved.order : order, pick.value);
    if (refusal) {
      record({ ...base, status: 'unmatched', detail: refusal });
      return 'AA';
    }
  }
  // LIS_REAL_ANALYZERS_V1 (ревью R1, п. 3) — голый номер прибора (не этикетка
  // и не номер человека), отказанный дальше по приёму, заказ НЕ привязывает
  // (visit_service_id = NULL): иначе лента показала бы имя чужого пациента
  // рядом с пробой, а касса не смогла бы снять его неоплаченную строку
  // (billing.js assertNotPerformed, visit-lines.js). Этикетка LAB- и номер
  // человека привязывают, как прежде. D7 ниже — как прежде.
  let linkId = pick.lab || manual ? order.id : null;
  if (!order.is_lab) {
    record({ ...base, visitServiceId: linkId, status: 'unmatched',
      detail: 'услуга «' + (order.service_name || order.service_id) + '» не помечена как лабораторная' });
    return 'AA';
  }
  // LAB_TUBE_ANCHOR_V1 — пробирка визита (выше) найдена — дальше идёт она.
  // «Неоднозначно» — ниже, на месте отказа orderSide заказа номера.
  if (moved) {
    order = moved.order;
    x = moved.side;
    linkId = pick.lab || manual ? order.id : null;
  }
  // Ревью выпуска 3.17.1, L1 — какой заказ приём взял на деле: «Привязать»
  // (rpc/lis.js) судит по нему, а не по номеру, который набрал человек.
  if (opts.report) opts.report.orderId = order.id;
  // LIS_REAL_ANALYZERS_V1 (ревью R7, п. 1) — ворота лаборатории, те же, что у
  // ручного ввода: неоплаченный, отменённый, возвращённый заказ прибор не
  // заполняет и в «результаты внесены» не переводит (иначе после этого
  // открывался и ручной ввод). Строка лотка — с заказом, только если номер —
  // этикетка LAB- (или номер назвал человек), как у прочих отказов; голый
  // номер не привязывает. Оплатили — «Привязать» её к тому же заказу. Серия
  // такого заказа тоже ничего не переводит: до неё приём не доходит.
  const gate = gateRefusal(db, order);   // REFUND_ANY_V1 — db: отметка возврата
  // REFUND_ANY_V1 (ревью B4) — заказ этикетки возвращён, но пробирка может
  // кормить и другие (оплаченные) заказы визита (D3): тогда — как с выданным
  // заказом этикетки (D7 ниже): оплаченные заполняются, значения возвращённого
  // — в лоток «по заказу возврат». Только когда пробирку есть кому делить:
  // прибор известен и добавлен, заказ этикетки он кормит (orderSide), выбор
  // пробирки однозначен. Иначе — отказ ворот, как прежде (те же слова).
  const refundedTube = gate === GATE_DETAIL.refunded && !!deviceId && x.ok
    && !(device && Number(device.added) === 0) && !(anchor && anchor.ambiguous);
  if (gate && !refundedTube) {
    record({ ...base, visitServiceId: linkId, status: 'unmatched', detail: gate });
    return 'AA';
  }
  // LIS_VENDOR_EXACT_V1 (N2) — находка (added = 0) в бланки не пишет: ни в
  // свою панель, ни через «та же модель», ни по «Привязать» — её модель ещё
  // догадка, а по модели читаются номер пробы и значения (приёмка BC-5300 N2;
  // проба H проверяющего гематологии: находка «BC-5300» заполнила ОАК).
  // Сообщение сохранено (инвариант 2), в лотке — что сделать. Заказ — как у
  // прочих отказов: этикетка LAB- (её печатает только Easy-Med) и номер
  // человека привязывают, голый номер — нет. После «Добавить» та же проба,
  // присланная снова, ложится в бланк, а эта строка закрывается сама (п. 5).
  // Добавленные приборы — как прежде.
  if (device && Number(device.added) === 0) {
    record({ ...base, visitServiceId: linkId, status: 'unmatched', detail: NOT_ADDED_DETAIL });
    return 'AA';
  }

  // LAB_TUBE_ANCHOR_V1 (ревью выпуска 3.17.1, L2) — пробирку визита не выбрать:
  // «неоднозначно» — после ворот оплаты и N2 заказа номера (их тексты прежние),
  // вместо его отказа orderSide. Не пишется ничего.
  if (anchor && anchor.ambiguous) {
    record({ ...base, visitServiceId: linkId, status: 'unmatched', detail: anchor.ambiguous });
    return 'AA';
  }
  // Отказ orderSide (прочитан выше, до ворот) — в лоток, с прежними словами.
  if (!x.ok) {
    record({ ...base, visitServiceId: linkId, status: x.status, detail: x.detail });
    return 'AA';
  }

  // LIS_VENDOR_EXACT_V1 (D3; решение владельца 2026-10-06, п. 2 — «Заполнить
  // все») — пробирка заполняет и другие лабораторные заказы визита, которые
  // кормит этот прибор: ТТГ, Т4 св. и Т3 св. тремя услугами — одна пробирка.
  // Раньше их значения шли в «не использованы», а проба — «принята». Кому какая
  // строка прибора — match.js planTube: заказ пробирки первым; код у двух
  // других заказов — «неоднозначно» (не угадываем). Прибор неизвестен — других
  // заказов не ищем: чей это прибор, не знает никто.
  const sides = [{ order, ...x, closed: refundedTube ? 'refunded' : isReleased(db, order.id) ? 'released' : '' }];   // REFUND_ANY_V1 (ревью B4)
  if (deviceId) sides.push(...(dayRest || siblingSides(db, order, ctx)));   // dayRest: LAB_ONE_BARCODE_V1 — строки дня визита любого материала
  // LIS_HELD_ATTACH_V1 — «Привязать» строки лотка, которую держал «повтор» (N1), сканом
  // этикетки (rpc/lis.js): это та же пробирка, если среди её заказов — заказ, к которому
  // строка привязана; тогда спор, который человек видел в лотке (тот же код и те же два
  // числа), — его решение принять новые значения (блок N1 ниже). Этикетка ДРУГОЙ пробирки
  // (другой заказ, другой пациент) — все ворота, «повтор» тоже: принимать нечего.
  const held0 = scan && opts.acceptHeld && Array.isArray(opts.acceptHeld.disputes) ? opts.acceptHeld : null;
  const accepting = held0 && sides.some((s) => Number(s.order.id) === Number(held0.orderId)) ? held0.disputes : [];
  // Ревью S3, M-2 — общие коды строк дня до раскладки сняты: их значение не пишется никуда.
  const sharedObs = new Set(dayShared.map((a) => a.obs));
  const tube = planTube(sharedObs.size ? observations.filter((o) => !sharedObs.has(o)) : observations,
    sides.map((s, i) => ({ analytes: s.analytes, tier: i === 0 ? 0 : (s.closed ? 2 : 1) })));
  const fanned = dayShared.length > 0 || tube.ambiguous.length > 0 || tube.involved.some((v, i) => i > 0 && v);

  // D7 — выданный бланк молча не переписывается. Проверка ДО записи: замещать
  // черновик помощь, замещать выданный отчёт пациента — другое дело.
  // LIS_REAL_ANALYZERS_V1 (ревью R2, п. 14) — здесь заказ привязывается и у
  // голого номера: он уже прошёл правило «открытый заказ последних 7 дней» и
  // проверки панели и модели — это обычное совпадение, как у этикетки. Пункт
  // 3 R1 снимает привязку только у ОТКАЗАННЫХ голых номеров (выше).
  // LIS_VENDOR_EXACT_V1 (D3) — выдан заказ пробирки, а проба заполняет и другие
  // заказы визита: выданный не трогается (его часть — «уже выдан»), остальные
  // пишутся; сообщение — superseded (новое значение к выданному смотрит человек).
  // REFUND_ANY_V1 (ревью B4) — возвращённый заказ этикетки, а другим заказам
  // пробирки нечего взять: отказ ворот, как прежде (строка лотка — у заказа,
  // только если номер — этикетка LAB- или его назвал человек).
  if (sides[0].closed === 'refunded' && !fanned) {
    record({ ...base, visitServiceId: linkId, status: 'unmatched', detail: GATE_DETAIL.refunded });
    return 'AA';
  }
  if (sides[0].closed && !fanned) {
    record({ ...base, visitServiceId: order.id, status: 'superseded', detail: SUPERSEDED_DETAIL });
    return 'AA';
  }

  // LIS_REAL_ANALYZERS_V1_SERIES — прибор шлёт по тесту в сообщении.
  // LIS_PROXY_V1 — LIS Proxy шлёт одно значение в запросе при любой модели: серия всегда.
  const oneTest = proxy || !!(profile && profile.oneTestPerMessage);
  // LIS_PROXY_V1 (Р14) — гематология за LIS Proxy: лишний показатель — справка, а не лоток.
  const heme = !!(profile && profile.kind === 'hematology');
  // LIS_VENDOR_EXACT_V1 (D3) — о каком заказе говорит сообщение: о заказе
  // пробирки — всегда, если других нет; при других — если ему досталась
  // строка прибора, а у прибора без серии и тогда, когда его подтверждённые
  // строки не пришли (у CL-900i все тесты пробы — в одном сообщении). У
  // прибора «по тесту» тест другой услуги о заказе пробирки не говорит
  // ничего: его ожидание — в его собственных строках серии (приёмка BS-200 T8).
  const reported = sides.map((s, i) => (i > 0 ? tube.involved[i]
    : !fanned || tube.involved[0] || (!s.closed && !oneTest && s.analytes.some(confirmedCode))));

  let applied = 0;
  const run = db.transaction(() => {
    const writtenIds = [];   // ревью R4, п. B — строки бланка, записанные этим сообщением
    const accepted = [];     // ждущие строки серий, которые это сообщение закрыло
    const disputes = [];     // ревью R4, п. D; LIS_VENDOR_EXACT_V1 (N1)
    const reports = [];
    sides.forEach((s, k) => {
      if (!reported[k]) return;
      const O = s.order;
      const report = { k, orderId: O.id, name: O.service_name || String(O.service_id), status: 'unmapped', detail: '', pending: false, open: false };
      reports.push(report);
      if (s.closed) {
        // LIS_VENDOR_EXACT_V1 (D3) — заказ визита принять не может: значения не
        // пишутся, сказано почему (выдан — D7; не оплачен — ворота лаборатории).
        Object.assign(report, s.closed === 'released' ? { status: 'superseded', detail: SUPERSEDED_DETAIL }
          : { detail: s.closed === 'later' ? LATER_DRAW_DETAIL : s.closed === 'merged' ? MERGED_LINE_DETAIL   // LAB_MERGE_TRAY_V1
            : s.closed === 'refunded' ? GATE_DETAIL.refunded : GATE_DETAIL.added });   // REFUND_ANY_V1; 'later' — ревью R6, D-R6-4
        return;
      }
      const plan = tube.plans[k];
      const seriesOn = oneTest && plan.fills.length > 0;
      // LIS_PROXY_V1 (Р14) — гематология через LIS Proxy: значение, которое ничего не
      // заполнило и ни на что не претендует (не подтверждено, не повтор) — только
      // «не использованы». На своём порту такие строки — справка в принятом
      // сообщении (правило владельца 2026-09-28); по одному значению в запросе
      // каждая была бы строкой лотка на каждую пробирку. Строка — разрешённая
      // справка; бланк судит серия. BS-200 и AutoLumo — как свой порт: в лоток.
      if (proxy && heme && !fanned && k === 0 && !plan.fills.length && !plan.unconfirmed.length && !plan.repeats.length && plan.unused.length) {
        Object.assign(report, { status: 'unmapped', detail: PROXY_QUIET_PREFIX + unusedText(plan.unused), pending: false, open: true, quiet: true });
        return;
      }
      // LIS_VENDOR_EXACT_V1 (N1) — у прибора без серии новое сообщение МЕНЯЕТ
      // значение прибора в черновике заказа (приёмка: WBC 5.40 → 14.20
      // пробирки с чужим автономером — молча, без строки в лотке): в этот
      // заказ не пишется ничего — смешать в одном бланке два прогона нельзя;
      // сообщение — в лоток «повтор…», спор — структурой (disputes, как у
      // серии). Принять новые значения — «Привязать» (номер называет человек:
      // manual; LIS_HELD_ATTACH_V1 — или скан этикетки той же пробирки).
      // То же значение — повторная передача: не пишется, не спор;
      // пустая строка бланка заполняется. Набранное руками — D6, как прежде.
      // У серии (BS-200, A1000) — её правило «повтор» (match.js planSeries).
      // LIS_HELD_ATTACH_V1 — «повтор», принятый человеком (accepting выше): значение
      // пишется, в журнале — что на что заменено. Спор, которого человек не видел (бланк
      // изменился после той строки лотка, или код другой), держится, как прежде; заказ —
      // целиком: есть хоть один такой спор — в этот заказ не пишется ничего (два прогона в
      // одном бланке не смешиваются).
      // LAB_RERUN_V1 (решение владельца 2026-12-25) — строка отмечена «Повторить анализ», а сообщение
      // пришло после отметки (вживую — всегда; «Привязать» строки лотка — по её received_at:
      // прогон, пришедший ДО отметки, не заказанный повтор): тест, значение которого прибор не
      // писал после отметки (stale), — заказанный повтор: значение заменяется без «повтора» N1,
      // в журнале — что на что; то же значение тоже пишется заново (тест больше не ждёт). Тест,
      // уже пришедший после отметки, — правило N1, как у любой строки; серия — ниже, тем же
      // набором. Набранное руками — D6, как прежде. Есть спор, который держится, — заказ
      // держится целиком (два прогона в одном бланке не смешиваются), повтор по запросу тоже.
      const mark = rerunAskedMark(db, O.id, opts.receivedAt);
      const stale = mark ? notRerunSince(db, O.id, mark) : null;
      const held = [];
      const dupes = [];
      const taken = [];
      const redo = [];        // LAB_RERUN_V1 — заказанный повтор, значение изменилось
      let redoSame = 0;       // LAB_RERUN_V1 — заказанный повтор, то же значение
      if (!seriesOn && !manual) {
        const now = analyzerValuesOf(db, O.id);
        const read = analyzerValuesOf(db, O.id, { reading: true });   // ревью S3, L-2 — полное 3.21 против округлённого чтения
        for (const f of plan.fills) {
          if (!now.has(f.analyte.name)) continue;
          const was = now.get(f.analyte.name);
          const same = sameValue(read.get(f.analyte.name), valueOf(f.obs));
          const c = { obs: f.obs, analyte: f.analyte, was: String(was).trim(), now: valueOf(f.obs) };
          if (stale && stale.has(f.analyte.name)) { if (same) redoSame += 1; else redo.push(c); continue; }   // LAB_RERUN_V1
          if (same) { dupes.push(f); continue; }
          const seen = disputeOf({ analyte: c.analyte, was: [c.was], now: c.now });
          (accepting.some((d) => sameDispute(d, seen)) ? taken : held).push(c);
        }
        // LAB_RERUN_V1 (п. 9 поручения) — скан «Привязать» строки, которую держал «повтор», и та
        // же пробирка (accepting), а спор — новый: бланк изменился после той строки лотка (набрали
        // руками, пришёл другой прогон). Приём держит, как прежде; «Привязать» скажет простыми
        // словами, что делать (rpc/lis.js) — а не «принять новые значения — «Привязать»» по кругу.
        const after = accepting.length ? held.filter((c) => !accepting.some((d) => sameDispute(d, disputeOf({ analyte: c.analyte, was: [c.was], now: c.now })))) : [];
        if (after.length && opts.report) {
          (opts.report.blankChanged = opts.report.blankChanged || []).push({ orderId: O.id, changes: after.map((c) => c.analyte.name + ' ' + c.was + ' → ' + c.now) });
        }
        if (held.length) held.push(...taken.splice(0), ...redo.splice(0));   // redo: LAB_RERUN_V1
      }
      // LIS_REAL_ANALYZERS_V1 (ревью R2, п. 5) — значения прибора в бланке ДО
      // записи: против них судится «повтор» серии — в любом окне.
      const before = seriesOn ? analyzerValuesOf(db, O.id, { reading: true }) : null;   // reading: ревью S3, L-2
      // LIS_MINDRAY_CODES_V1 — какая строка прибора ложится в какую строку
      // бланка, решает planObservations (match.js): компонент 1 ИЛИ 2 поля
      // OBX-3, только подтверждённые сопоставления (D4), пустое значение — не
      // значение.
      const ids = held.length ? [] : writeFills(db, O.id, plan.fills.filter((f) => !dupes.includes(f)));
      writtenIds.push(...ids);
      applied += ids.length;
      if (ids.length) markResulted(db, O);
      // LAB_RERUN_V1 — отметка снимается, когда значения пришли: у каждого подтверждённого теста
      // строки — значение прибора после отметки (тест больше не ждёт). Не при отдаче заказа:
      // не набравший пробу прибор и повторный скан получают заказ снова. Пришла часть — отметка
      // стоит, следующий вопрос прибора получает только недошедшие тесты.
      const unmarked = ids.length > 0 && clearRerunIfDone(db, O.id, s.analytes);
      const markNote = unmarked && !mark ? ['отметка «Повторить анализ» снята: у всех тестов строки — значения прибора'] : [];
      if (held.length) disputes.push(...held.map((c) => disputeOf({ analyte: c.analyte, was: [c.was], now: c.now })));

      // Лоток (решение владельца 2026-09-28): проба принята, когда заполнена
      // каждая подтверждённая строка бланка; лишние строки прибора — справка.
      // LIS_VENDOR_EXACT_V1 (D3; приёмка BS-200 T8) — у прибора «по тесту»
      // сообщение без своих значений говорит «не пришли» по бланку: строки,
      // уже записанные ранними сообщениями той же пробирки, не «не пришли».
      // «Не использованы» при других заказах — у всего сообщения (tubeOutcome).
      let p = plan;
      if (oneTest && !seriesOn) {
        const filled = new Set(analyzerValuesOf(db, O.id, { fresh: true }).keys());
        p = { ...p, missing: p.missing.filter((m) => !filled.has(m.analyte.name)) };
      }
      if (fanned) p = { ...p, unused: [] };
      // Ревью S3, M-2 — общий код пришёл, но «неоднозначно»: это не «не пришли».
      if (sharedObs.size) p = { ...p, missing: p.missing.filter((m) => !dayShared.some((a) => planObservations([a.obs], [m.analyte]).taken.length > 0)) };
      const requested = !held.length && (redo.length || redoSame) ? [requestedChangeText(redo)] : [];   // LAB_RERUN_V1
      const core = outcome(p, { lead: held.length ? [heldChangeText(held)] : [],
        info: [...requested, ...(taken.length ? [acceptedChangeText(taken)] : []), ...(dupes.length ? [resentText(dupes)] : []), ...markNote] });   // taken: LIS_HELD_ATTACH_V1
      let status = held.length ? 'unmapped' : core.status;
      let detail = core.detail;
      let pending = false;

      // LIS_REAL_ANALYZERS_V1_SERIES — прибор шлёт по тесту в сообщении (профиль
      // oneTestPerMessage: BS-200, A1000): «бланк заполнен» судится по серии
      // сообщений этого заказа (match.js planSeries), а не по одному. То же
      // правило владельца: в лоток — если подтверждённой строки нет (пока
      // серия идёт — с отметкой «ждём»), если пришло значение для
      // неподтверждённой строки или второе, другое значение той же строки.
      // Сообщение, из которого в бланк не легло ничего, — правило одного
      // сообщения, как прежде, и в серию оно не входит.
      if (seriesOn) {
        const who = { orderId: O.id, deviceId, perInstrument: proxy || !!s.pi, profileKey: device.profile };   // ревью R2, п. 1; R4, п. A; LIS_PROXY_V1 — серия LIS Proxy — по строке прибора
        const { members, overflow } = seriesMembers(db, { ...who, profile, analytes: s.analytes });
        if (overflow) {
          // Ревью R2, п. 9 — серия не растёт без предела: сверх потолка она не
          // пересчитывается, а сообщение — в лоток, со своим журналом.
          status = 'unmapped';
          detail = 'больше ' + SERIES_MAX_MESSAGES + ' сообщений по этому заказу за ' + Math.round(SERIES_WINDOW_MS / 60000)
            + ' минут — серия не считается: проверьте прибор и бланк' + (detail ? '; ' + detail : '');
        } else {
          // Серия верит бланку (ревью R2, п. 5): «заполнено» — значение прибора
          // в бланке, в том числе пришедшее раньше окна; «повтор» — против
          // значения в бланке до записи; отклонённый человеком спор не
          // поднимается снова (п. 6). LIS_VENDOR_EXACT_V1 (D3) — строки
          // прибора этого заказа (у заказа пробирки — все, как прежде).
          const written = new Set(analyzerValuesOf(db, O.id, { fresh: true }).keys());   // ревью R3, п. 6
          const series = planSeries([...members.map((m) => m.observations), tube.routed[k]], s.analytes, { written, before });
          const seen = dismissedChange(db, O.id);
          // LAB_RERUN_V1 — заказанный повтор серии: новое значение теста, которого прибор не писал
          // после отметки «Повторить анализ», — не спор «повтор», а замена по запросу (значение серия уже
          // записала), в журнале — что на что.
          const asked = stale ? series.changed.filter((c) => stale.has(c.analyte.name)) : [];
          const askedSame = stale ? plan.fills.some((f) => stale.has(f.analyte.name) && before.has(f.analyte.name)) : false;   // пустой тест — не повтор
          series.changed = series.changed.filter((c) => !asked.includes(c) && !seen(c));
          // Ревью R4, п. D — спор этой строки структурой: по ней его узнают,
          // когда человек его разберёт.
          if (series.changed.length) disputes.push(...series.changed.map(disputeOf));
          if (fanned) series.unused = [];
          const r = seriesOutcome(series);
          status = r.status;
          detail = [r.detail, ...(asked.length || askedSame ? [requestedChangeText(asked)] : []), ...markNote].filter(Boolean).join('; ');   // LAB_RERUN_V1
          pending = r.pending;
          // Бланк полон — ожидание строк «ждём» этого заказа кончилось: они
          // становятся applied в этой же транзакции, в любом окне и даже если у
          // этого сообщения свой спор (он — в его строке). Строки, которых
          // коснулся человек («Привязать», «Отклонить» ставят resolved_at), не
          // трогаются. Сырое не трогается никогда.
          if (!series.missing.length && series.filled.length) accepted.push(...waitingRows(db, who));
        }
      }

      // Ревью R4, п. A — подтверждено для другого прибора: что делать.
      const staleText = staleTextOf(s, plan);
      if (staleText) detail = (detail ? detail + '; ' : '') + staleText;
      Object.assign(report, { status, detail, pending, open: true });
    });

    // LIS_VENDOR_EXACT_V1 (D3) — строка лотка одна на сообщение: при других
    // заказах — журнал по заказам (match.js tubeOutcome); при заказе пробирки,
    // а у теста другой услуги прибора «по тесту» — при той услуге, которую он
    // заполнил (её серия ищет свои сообщения по заказу).
    let status;
    let detail;
    if (!fanned) {
      ({ status, detail } = reports[0]);
      if (reports[0].pending) detail = SERIES_PENDING_PREFIX + detail;
    } else {
      const t = tubeOutcome(reports, {
        ambiguous: [...tube.ambiguous.map((a) => ({ obs: a.obs, orders: a.orders.map((i) => sides[i].order.id) })), ...dayShared],   // dayShared: ревью S3, M-2
        unused: tube.unused,
      });
      status = t.status;
      detail = t.pending ? SERIES_PENDING_PREFIX + t.detail : t.detail;
    }
    const linked = reports.length === 1 && reports[0].k > 0 ? reports[0].orderId : order.id;
    const quiet = !fanned && !!reports[0].quiet;   // LIS_PROXY_V1 (Р14) — справка разрешена сразу
    const id = record({ ...base, visitServiceId: linked, status, detail, disputes: disputes.length ? JSON.stringify(disputes) : null, resolved: quiet });
    // Ревью R4, п. B — у записанного — номер этой строки лотка.
    for (const rid of writtenIds) db.prepare('UPDATE lab_results SET source_message_id = ? WHERE id = ?').run(id, rid);
    for (const m of accepted) {
      db.prepare("UPDATE lab_device_messages SET status = 'applied', detail = ? WHERE id = ? AND status = 'unmapped' AND resolved_at IS NULL")
        .run('принято серией (сообщение № ' + id + ')' + (m.detail.endsWith(MANUAL) ? '; ' + MANUAL : ''), m.id);
    }
    // LIS_VENDOR_EXACT_V1 (п. 5) — заказ, который это сообщение заполнило
    // чисто, закрывает свои устаревшие строки лотка с этого прибора.
    if (deviceId) {
      for (const r of reports) {
        if (r.open && r.status === 'applied' && blankComplete(db, sides[r.k])) closeStaleRows(db, { sides, k: r.k, deviceId, msgId: id, profile });
      }
    }
  });

  try {
    run();
    if (opts.report) opts.report.written = applied;   // ревью R3, п. 7
  } catch (e) {
    // Транзакция откатилась целиком. NAK — прибор пришлёт снова, и это здесь
    // помощник, а не помеха.
    record({ ...base, visitServiceId: order.id, status: 'rejected', detail: 'ошибка записи: ' + e.message });
    return 'AE';
  }

  return 'AA';
}

// ═══ LIS_PROXY_V1 — РАБОЧИЙ СПИСОК ДЛЯ LIS PROXY (apiOrderGet) ═══════════════
// (docs/specs/2026-10-09-lis-proxy-endpoint-design.md, раздел 5; решение
// владельца 2026-10-09, п. 1 — отменяет «только результаты» 2026-10-01, §7.)
//
// Здесь, а не во входе прокси: тесты на пробирку отдаются по ТЕМ ЖЕ воротам,
// по которым приём потом примет результат, — одно правило, а не копия. Только
// чтение: ничего не пишет.
//   — заказ есть и лабораторный; ворота лаборатории (gateRefusal: не оплачен,
//     отменён, возврат); не выдан (D7: выданный приём всё равно не перепишет);
//   — orderSide: панель услуги привязана к этому прибору или к прибору той же
//     модели (у BS-200 — только к своему), подтверждения BS-200 — для этого
//     прибора и его эпохи;
//   — коды — только подтверждённые человеком (D4), по порядку панели; потом —
//     открытых оплаченных невыданных заказов того же визита, которые кормит этот
//     прибор (D3, решение владельца 2026-10-06, п. 2): без них анализатор не
//     прогонит тесты других услуг пробирки. Повторы кода — один раз.
// @returns {{ok:true, codes:string[], patient:{date_of_birth:string|null, gender:string|null, full_name:string, last_name:string, first_name:string, middle_name:string}, specimen:string, lineIds:number[]}
//          | {ok:false, why:string, reason:string}}
// LIS_TWO_WAY_V1: reason — код причины отказа, lineIds — строки заказа ответа, patient — и ФИО.
// LAB_PATIENT_BARCODE_V1: lineCodes — по строкам: {lineId, codes — что строка дала ответу,
// waiting — её тесты без значения, specimen}. Ревью P4, F1 и P4b, G3 — у номера дня codes —
// тесты БЕЗ значения (значения у всех — все: dayWorklist); P4b, G2 — у этикетки строки соседи
// дают только тесты без значения (P1e: значения у всех тестов набора — все). lineIds — строки,
// давшие хоть один тест.
// LAB_BARCODE_DIGITS_V1 (решение владельца 2026-10-20) — bare: номер пришёл
// штрихкодом из одних цифр (не этикеткой LAB-) — тесты отдаются только по
// правилу голых цифр приёма (bareIdRefusal: открытый заказ последних 7 дней):
// иначе анализатор получил бы тесты заказа, результат которого приём не примет.
// LAB_TUBE_ANCHOR_V1 (решение владельца 2026-10-20) — заказ номера этот прибор не
// кормит: тесты — заказа визита, который кормит (tubeAnchor), как у приёма.
// Сообщения ещё нет — материал по кодам не выбрать: несколько материалов —
// «неоднозначно». Правило голых цифр (bare), ворота и «выдан» — у найденного
// заказа; не найден — у заказа номера, как прежде.
export function worklistLines(db, { deviceId, orderId, bare = false, shown = '' } = {}) {
  const dayLine = dayLabelLine(orderId);   // LAB_ONE_BARCODE_V1 — номер этикетки дня (LAB_PATIENT_BARCODE_V1 — дня пациента)
  let order = orderId ? db.prepare(`SELECT vs.*, s.is_lab, s.name AS service_name, s.specimen AS service_specimen FROM visit_services vs
                                      JOIN services s ON s.id = vs.service_id WHERE vs.id = ?`).get(dayLine != null ? dayLine : orderId) : null;
  if (!order && dayLine != null) order = goneDayKey(db, dayLine);   // ревью S3, L-4 — строку номера дня удалили
  if (!order) return { ok: false, why: 'заказ по номеру пробы не найден', reason: 'unknown' };
  // LAB_MERGE_TRAY_V1 — номер прежней карты: «заказов нет» (merged) — приём положил бы пробу в «Привязать».
  const mergedWhy = mergedNumberRefusal(db, order, orderId, shown);
  if (mergedWhy) return { ok: false, why: mergedWhy, reason: 'merged' };
  // LAB_TUBE_ANCHOR_V1 — прибор, orderSide и пробирка визита — до правила голых
  // цифр и ворот (только чтение), как у приёма.
  const sender = deviceId ? db.prepare('SELECT profile, name FROM lab_devices WHERE id = ?').get(deviceId) : null;
  const ctx = sender ? { deviceId, sender, profile: getProfile(sender.profile), messageModel: null } : null;
  if (dayLine != null) return dayWorklist(db, order, ctx, { bare, label: shown || dayLabelValue(dayLine) });
  let own = ctx ? orderSide(db, order, ctx) : null;
  // LAB_LATER_DRAW_V1 — своя этикетка пробирки (поздний забор, M-2, M-3): тесты строк этой пробирки
  // дня пациента (ownLabelTube, как у приёма); строка номера — первой, если открыта и прибор её кормит.
  const tube = ctx && order.is_lab ? ownLabelTube(db, order, ctx) : null;
  const mates = tube && tube.sides.length ? tube.sides : null;
  if (mates) {
    // LAB_MERGE_TRAY_V1 — все строки пробирки — другой карты: «заказов нет», как у приёма; первой — не она.
    if (mates.every((s) => s.closed === 'merged')) return { ok: false, why: MERGED_TUBE_TEXT(shown || String(orderId)), reason: 'merged' };
    const first = mates.find((s) => Number(s.order.id) === Number(order.id) && s.closed === '') || mates.find((s) => s.closed === '')
      || mates.find((s) => s.closed !== 'merged') || mates[0];
    const { order: o, closed, ...side } = first;
    order = o;
    own = side;
  }
  // Ревью выпуска 3.17.1, M2 — только у заказа номера не старше 7 дней, как у приёма.
  const anchor = !mates && own && !own.ok && order.is_lab && order.visit_id != null && orderAge(db, order.id).recent ? tubeAnchor(db, order, ctx) : null;
  const moved = anchor && anchor.order ? anchor : null;
  // LAB_TUBE_ANCHOR_V1 — правило голых цифр судит заказ, тесты которого уйдут:
  // при пробирке визита — найденный, иначе — заказ номера, как прежде.
  if (bare) {
    const refusal = bareIdRefusal(db, moved ? moved.order : order, shown || String(orderId));
    if (refusal) return { ok: false, why: refusal, reason: 'stale' };
  }
  if (!order.is_lab) return { ok: false, why: 'услуга «' + (order.service_name || order.service_id) + '» не помечена как лабораторная', reason: 'not_lab' };
  if (moved) {
    order = moved.order;
    own = moved.side;
  }
  const gate = gateRefusal(db, order);   // REFUND_ANY_V1
  if (gate) return { ok: false, why: gate, reason: gateReason(gate) };
  if (order.status === 'completed' || isReleased(db, order.id)) return { ok: false, why: 'результат заказа уже выдан', reason: 'released' };
  if (!sender) return { ok: false, why: 'прибор не найден', reason: 'device_unknown' };
  // Ревью 3.17.1, L2 — «неоднозначно» — после ворот заказа номера, на месте его отказа orderSide.
  if (anchor && anchor.ambiguous) return { ok: false, why: anchor.ambiguous, reason: 'ambiguous' };
  if (!own.ok) return { ok: false, why: own.detail, reason: 'no_codes' };
  // LAB_PATIENT_BARCODE_V1 (ревью P4b, G2) — соседи по визиту (D3) — только тесты без значения
  // (G3). Утренние «Биохимия» и «Липидограмма» посчитаны, вечерняя «Биохимия» повторного забора —
  // со своей этикеткой: по ней прибор получал и CHOL, и вечерний холестерин переписывал утренний.
  // Путь РЕЗУЛЬТАТОВ этикетки строки — прежний.
  // LAB_RERUN_V1 (решение владельца 2026-12-25) — и строка номера тоже: тесты без значения и тесты
  // строк, отмеченных «Повторить анализ» (analyteDue). Прежде строка номера отдавала все свои тесты, а
  // значения у всех тестов набора — все тесты всех строк («повторный прогон — решение человека»):
  // посчитанная пробирка, поставленная снова, гналась целиком, и реагент уходил зря. Теперь
  // повтор — только по «Повторить анализ»; ждать нечего — «заказов нет» ('done').
  const due = analyteDue(db);
  // LAB_LATER_DRAW_V1 — соседи своей этикетки — строки её пробирки (mates), а не визита.
  const neighbours = mates ? mates.filter((s) => Number(s.order.id) !== Number(order.id)) : siblingSides(db, order, ctx);
  const lines = [{ s: own, lineId: order.id, specimen: order.service_specimen || '' },
    ...neighbours.filter((x) => !x.closed).map((s) => ({ s, lineId: s.order.id, specimen: s.order.service_specimen || '' }))]
    .map((l) => ({ ...l, all: lineCodesOf(l.s), waiting: waitingCodesOf(l.s, l.lineId, due) }));
  const lineCodes = lines.filter((l) => l.waiting.length).map((l) => ({ lineId: l.lineId, codes: l.waiting, waiting: l.waiting, specimen: l.specimen }));
  const codes = mergeLineCodes(lineCodes);   // по порядку строк и бланка, без повторов — как прежде
  if (!codes.length) return lines.some((l) => l.all.length) ? { ok: false, why: RERUN_DONE_TEXT, reason: 'done' }
    : { ok: false, why: 'у панели нет подтверждённых кодов этого прибора', reason: 'no_codes' };
  const patient = db.prepare(PATIENT_OF_VISIT).get(order.visit_id) || { ...NO_PATIENT };
  // LIS_TWO_WAY_V1 — строки заказа, тесты которых ушли (ревью P4b, G2; LAB_RERUN_V1 — и строка номера — только давшая тест).
  const lineIds = lineCodes.map((l) => l.lineId);
  return { ok: true, codes, patient, specimen: order.service_specimen || '', lineIds, lineCodes };
}

/**
 * LAB_PATIENT_BARCODE_V1 — подтверждённые коды прибора ОДНОЙ строки, без повторов
 * (те же правила, что у codes рабочего списка: confirmedCode, codeKey, порядок
 * бланка). lineCodes ответа — по строкам: список дня (orders-day.js) отдаёт прибору
 * только тесты строк, у которых ещё нет значения.
 */
function lineCodesOf(s) {
  return mergeLineCodes([{ codes: s.analytes.filter(confirmedCode).map((a) => String(a.device_code).trim()) }]);
}

/**
 * LAB_PATIENT_BARCODE_V1 — коды нескольких строк (lineCodes) одним списком, как
 * codes рабочего списка: по порядку строк и бланка, без повторов (codeKey).
 * Список дня (orders-day.js) собирает так тесты строк без значения.
 * @param {Array<{codes:string[]}>} lines
 * @returns {string[]}
 */
export function mergeLineCodes(lines) {
  const seen = new Set();
  const out = [];
  for (const l of lines || []) {
    for (const code of l.codes || []) {
      if (seen.has(codeKey(code))) continue;
      seen.add(codeKey(code));
      out.push(code);
    }
  }
  return out;
}

/**
 * LAB_RERUN_V1 (решение владельца 2026-12-25) — момент «Повторить анализ» строки (visit_services.lab_rerun_at,
 * часы сервера — мигр. 310) или null.
 */
export function rerunMarkOf(db, lineId) {
  const r = db.prepare('SELECT lab_rerun_at FROM visit_services WHERE id = ?').get(lineId);
  return r && r.lab_rerun_at ? String(r.lab_rerun_at) : null;
}

/**
 * LAB_RERUN_V1 — отметка «Повторить анализ» строки, если сообщение пришло не раньше неё (receivedAt —
 * received_at строки лотка при «Привязать»; вживую — сейчас по часам базы), иначе null: прогон,
 * пришедший до нажатия, — не заказанный повтор.
 */
function rerunAskedMark(db, lineId, receivedAt) {
  const mark = rerunMarkOf(db, lineId);
  if (!mark) return null;
  const at = receivedAt ? String(receivedAt) : db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') AS t").get().t;
  return at >= mark ? mark : null;
}

/**
 * LAB_RERUN_V1 — показатели строки, значение которых прибор не писал после отметки (самая новая
 * строка бланка с именем — не source 'analyzer' с entered_at не раньше отметки), — до записи
 * этого сообщения.
 * @returns {Set<string>}
 */
function notRerunSince(db, lineId, mark) {
  const latest = new Map();
  for (const r of db.prepare('SELECT parameter, source, entered_at FROM lab_results WHERE visit_service_id = ? ORDER BY id').all(lineId)) latest.set(r.parameter, r);
  return new Set([...latest].filter(([, r]) => !(r.source === 'analyzer' && String(r.entered_at) >= mark)).map(([name]) => name));
}

/**
 * LAB_RERUN_V1 — снять отметку «Повторить анализ», когда ждать нечего: ни один подтверждённый тест строки
 * не ждёт прибора (analyteDue). Условие на ту же отметку — гонки с новым нажатием нет.
 * @returns {boolean} отметка снята
 */
function clearRerunIfDone(db, lineId, analytes) {
  const mark = rerunMarkOf(db, lineId);
  if (!mark) return false;
  const due = analyteDue(db);
  if (analytes.some((a) => confirmedCode(a) && due(lineId, a))) return false;
  return db.prepare('UPDATE visit_services SET lab_rerun_at = NULL WHERE id = ? AND lab_rerun_at = ?').run(lineId, mark).changes > 0;
}

/**
 * LAB_PATIENT_BARCODE_V1 (ревью P4, F1; ревью P4b, G3 — по ТЕСТУ, а не по строке) — значения нет:
 * строки бланка с именем показателя (lab_panel_analytes.name = lab_results.parameter — так пишет
 * writeFills) нет, или самая новая (её показывают лист ввода и бланк) пуста / из одних пробелов. По
 * строке целиком «Биохимия» с глюкозой, но без креатинина считалась посчитанной, и креатинин прибору
 * больше не отдавался.
 * LAB_RERUN_V1 — тест ЖДЁТ прибора: значения нет, или строка отмечена «Повторить анализ»,
 * а значение по тесту — не прибора после отметки (самая новая строка бланка: source 'analyzer' и
 * entered_at не раньше lab_rerun_at — тот же формат времени, часы сервера). Повтор — по ТЕСТУ: прибор
 * прислал часть, а другой тест не дошёл — следующий вопрос получает только недошедший, а не всю
 * пробирку снова. Набранное руками после отметки — не ответ прибора: тест ждёт, D6 как прежде.
 * @returns {(lineId:number, analyte:object) => boolean}
 */
function analyteDue(db) {
  const st = db.prepare('SELECT value, source, entered_at FROM lab_results WHERE visit_service_id = ? AND parameter = ? ORDER BY id DESC LIMIT 1');
  const marks = new Map();
  const markOf = (id) => { if (!marks.has(id)) marks.set(id, rerunMarkOf(db, id)); return marks.get(id); };
  return (lineId, a) => {
    const r = st.get(lineId, a.name);
    if (!r || String(r.value == null ? '' : r.value).trim() === '') return true;
    const mark = markOf(lineId);
    return !!mark && !(r.source === 'analyzer' && String(r.entered_at) >= mark);
  };
}

/**
 * LAB_PATIENT_BARCODE_V1 (ревью P4b, G3) — подтверждённые коды строки, у показателя
 * которых ещё нет значения, без повторов — как lineCodesOf. LAB_RERUN_V1 — «ждёт прибора»
 * (analyteDue): и тесты строки, отмеченной «Повторить анализ», ещё не пришедшие после отметки.
 */
function waitingCodesOf(s, lineId, due) {
  return mergeLineCodes([{ codes: s.analytes.filter((a) => confirmedCode(a) && due(lineId, a)).map((a) => String(a.device_code).trim()) }]);
}

/**
 * LAB_ONE_BARCODE_V1 — рабочий список по номеру этикетки дня визита: тесты всех
 * открытых оплаченных невыданных строк этого дня, которые кормит прибор (dayAnchor
 * без сообщения: моча и другой материал на одном приборе — «неоднозначно»; одни и
 * те же тесты в двух строках — код один раз). Срок голого номера — у дня.
 * LAB_PATIENT_BARCODE_V1 (ревью P4, F1) — номер один на пациента в день: утром
 * «Биохимия» на BS-200 посчитана (значения в черновике), днём под тем же номером —
 * «Липидограмма» того же прибора. Ответ прибору был «GLU, CREA, CHOL»: прибор гнал
 * глюкозу на дневной пробирке, и она переписывала утреннюю. Теперь — только тесты БЕЗ
 * значения (ревью P4b, G3: по тесту — analyteDue, строка наполовину отдаёт свой
 * недостающий тест). LAB_RERUN_V1 — и тесты строк, отмеченных «Повторить анализ» (analyteDue); значения
 * у всех тестов, отметок нет — «заказов нет» ('done'): прежнее «значения у всех — все тесты»
 * гнало посчитанную пробирку снова. codes — эти тесты; lineIds — строки, которые дают хоть один; lineCodes —
 * по строкам: codes — что строка дала, waiting — её тесты без значения (список дня).
 */
function dayWorklist(db, line, ctx, { bare, label }) {
  if (!ctx) return { ok: false, why: 'прибор не найден', reason: 'device_unknown' };
  const { day, recent } = orderAge(db, line.id);
  if (bare && !recent) return { ok: false, why: dayAgeText(label, day), reason: 'stale' };
  const a = dayAnchor(db, line, ctx, null, '', label);
  if (!a) return { ok: false, why: dayNothingText(label, day), reason: 'no_codes' };
  if (a.ambiguous) return { ok: false, why: a.ambiguous, reason: 'ambiguous' };
  if (a.merged) return { ok: false, why: a.merged, reason: 'merged' };   // LAB_MERGE_TRAY_V1
  const open = [{ order: a.order, ...a.side, closed: a.closed }, ...a.rest].filter((s) => !s.closed);
  if (!open.length) {
    const gate = gateRefusal(db, a.order);
    return { ok: false, why: gate || 'результат заказа уже выдан', reason: gate ? gateReason(gate) : 'released' };
  }
  // Ревью P4, F1; ревью P4b, G3 — тесты без значения; LAB_RERUN_V1 — и отмеченные «Повторить анализ»;
  // ждать нечего — «заказов нет» ('done'), а не все тесты снова.
  const due = analyteDue(db);
  const lines = open.map((s) => ({ s, all: lineCodesOf(s), waiting: waitingCodesOf(s, s.order.id, due) }));
  const give = lines.filter((l) => l.waiting.length);
  const lineCodes = give.map((l) => ({ lineId: l.s.order.id, codes: l.waiting, waiting: l.waiting, specimen: l.s.order.service_specimen || '' }));   // LAB_PATIENT_BARCODE_V1
  const codes = mergeLineCodes(lineCodes);   // по порядку строк и бланка, без повторов — как прежде
  if (!codes.length) return lines.some((l) => l.all.length) ? { ok: false, why: RERUN_DONE_TEXT, reason: 'done' }
    : { ok: false, why: 'у панели нет подтверждённых кодов этого прибора', reason: 'no_codes' };
  const patient = db.prepare(PATIENT_OF_VISIT).get(a.order.visit_id) || { ...NO_PATIENT };
  return { ok: true, codes, patient, specimen: give[0].s.order.service_specimen || '', lineIds: give.map((l) => l.s.order.id), lineCodes };
}
