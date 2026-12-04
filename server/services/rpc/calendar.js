// CALENDAR_BOOKING_V1 — запись на приём: что свободно и кто куда записан.
//
// Два обработчика:
//   calendar_slots  — ЧИТАЕТ: свободные начала приёма у врача (или в кабинете)
//                     на день, с учётом графика, обеда, часов клиники и уже
//                     занятого. Стоит в READ_ONLY_RPCS (control/gate.js).
//   calendar_book   — ПИШЕТ: создаёт запись, а с visit_id — переносит или
//                     растягивает существующую. ОДИН вход на все три действия,
//                     потому что проверка у всех трёх одна и та же.
//
// ─── ЗАПРЕТ ДВОЙНОЙ ЗАПИСИ ──────────────────────────────────────────────────
//
// Правило владельца (2026-09-05): «Один пациент на врача на слот — жёсткий
// запрет». Жёсткий — значит на сервере: проверка, которую можно обойти,
// выключив JavaScript или послав тот же запрос curl'ом из соседнего кабинета,
// запретом не является.
//
// Отказ НАЗЫВАЕТ ЗАНЯТОЕ ВРЕМЯ, а не говорит «нельзя». Регистратура работает с
// человеком у стойки: «занято» без времени заставляет её тыкать в сетку
// наугад, «занято 14:30–15:00» — сразу предложить 15:00.
//
// ЭКСТРЕННАЯ ЗАПИСЬ — ОТДЕЛЬНОЕ ДЕЙСТВИЕ С ПРИЧИНОЙ, а не тихий обход.
// Поверх занятого времени записать можно, но только назвав, зачем; причина
// уходит в visits.notes, то есть остаётся в самой записи и уезжает филиалам
// вместе с ней (notes — в SHIPPED). Флаг без причины отвергается: «галочка,
// снимающая проверку» — это отсутствие проверки.
//
// ─── ЧЕГО ЗДЕСЬ НЕТ И ПОЧЕМУ ────────────────────────────────────────────────
//
// 1. Запрета на двойную занятость КАБИНЕТА. Правило владельца сформулировано
//    про врача, и только про врача. У кабинета есть capacity (миграция 082), в
//    процедурной одновременно бывает несколько человек, и запрет там означал бы
//    запрет того, что клиника делает каждый день. Ось кабинетов остаётся
//    показывающей, а не запрещающей.
// 2. Ограничения в самой базе. Разбор — в шапке миграции 099: ensure_visit
//    ставит визит-контейнер дня на 09:00, и ограничение уровня таблицы
//    отказало бы второму пациенту врача в регистрации вовсе. Именно так и
//    случилось в старшей системе (visits_no_overlap).
// 3. Отдельного правила для чужих зданий. Их записи проверяются ТЕМ ЖЕ loadBusy
//    и тем же условием: доехала — занимает время врача. Разбор — ниже.
//
// ═══ CROSS_BRANCH_CALENDAR_V1 — ЗАПИСЬ В ЛЮБОЙ ФИЛИАЛ ══════════════════════
//
// Решение владельца (2026-09-05): «видеть и записывать в любой». Цена названа
// ему вслух: здания обмениваются раз в час, поэтому внутри часа два оператора в
// двух зданиях физически могут занять один слот. Он выбрал это, приняв
// смягчение, которое здесь и сделано.
//
// ── ВРАЧ ЕДЕТ С ЗАПИСЬЮ ─────────────────────────────────────────────────────
// В этой шапке раньше стояло: «doctor_id между зданиями НЕ ЕЗДИТ, поэтому у
// приехавшей записи он NULL и в занятость врача она попасть не может
// физически». Теперь едет — ССЫЛКОЙ ПО ЛОГИНУ (branch-sync/journal.js,
// CODE_REFS.visits), как услуга едет кодом. Следствие для ЭТОГО файла ровно
// одно, и оно бесплатное: loadBusy никогда не фильтровал по sync_origin,
// поэтому доехавшая чужая запись занимает время врача сама собой. «Проверка
// двойной записи учитывает то, что прислало соседнее здание» — не новая ветка
// кода, а прямое следствие того, что врач наконец доезжает.
//
// ── ЧТО ЗНАЧИТ «ЗАПИСАТЬ В ЧУЖОЕ ЗДАНИЕ» ────────────────────────────────────
// Тот же вход и то же действие: calendar_book с branch_id того здания (или
// просто с врачом, который к нему приписан). Отличий три:
//
//   1. запись помечается cross_branch = буква того здания и cross_branch_seq =
//      номер её записи в журнале (миграция 100);
//   2. журнал выкладывается НЕМЕДЛЕННО (relay.js publishBookingNow), а не в
//      часовой такт: час задержки здесь означает второго человека на том же
//      приёме;
//   3. ответ несёт cross_branch.published — уехало или нет. Оператор обязан это
//      увидеть, потому что перед ним стоит человек.
//
// ── ЕСЛИ СВЯЗИ НЕТ: ДЕРЖИМ КАК НЕПОДТВЕРЖДЁННУЮ, А НЕ ОТКАЗЫВАЕМ ────────────
// Решение и его цена, названные прямо. Отказ был бы честнее только на словах:
// слот в том здании В САМОМ ДЕЛЕ свободен, и отказ означал бы потерянного
// пациента при живом свободном времени — а канал у клиники падает буднично
// (интернет в филиале, ночь, перезагрузка роутера). Поэтому запись СОЗДАЁТСЯ и
// слот держится здесь; но слова «записано» оператор не слышит: ответ говорит
// «не подтверждено, там об этом ещё не знают», и карточка носит ту же метку,
// пока не придёт квитанция. Пациенту, которому сказали «записано», а его никто
// не ждёт, хуже, чем тому, кому сказали «подтвердить сейчас не могу»; но и
// «мест нет» ему говорить нельзя — места есть. Невыложенная порция не
// теряется: срез журнала накопительный и уедет следующим тактом (шапка
// publishJournal).
//
// ── ЧТО ИЗ ЭТОГО НЕ РАБОТАЛО НА НАСТОЯЩИХ ДАННЫХ (исправлено) ───────────────
//
// Всё, что написано выше, было написано верно и не исполнялось. Разбор — по
// местам, потому что причины разные:
//
//   1. ЗДАНИЕ ВРАЧА БЫЛО НЕИЗВЕСТНО. И экран, и bookingTarget спрашивают
//      users.branch_id, а справочник её не вёз — у филиала все врачи главной
//      клиники стояли без приписки. Значит запись в чужой корпус считалась
//      своей: слот там не держался, «подтверждается» не появлялось, оператор
//      слышал обычное «Визит создан». Проверки этого не видели, потому что
//      ставили branch_id рукой — состояние, которого синхронизация произвести
//      не могла. Теперь приписка едет БУКВОЙ здания (catalogue.js
//      branchLetter), а проверка строит её настоящей синхронизацией.
//
//   2. ВЕРДИКТ СПОРА ЗАВИСЕЛ ОТ ПОРЯДКА СТРОК — при трёх пересечениях здания
//      называли разных победителей. Разбор и лечение — у resolveCollisions.
//
//   3. ЧУЖАЯ ЗАПИСЬ БЕЗ ВРАЧА НЕ ЗАНИМАЛА НИЧЕГО И МОЛЧАЛА. Разбор и решение —
//      у unassignedForeign: занять время она не может (неизвестно, у кого), но
//      обязана быть названа — и названа ДО записи, а не после.
//
//   4. ГРАФИК ЧУЖОГО ВРАЧА БЫЛ НЕИЗВЕСТЕН, и движок брал своё умолчание
//      09:00–18:00 — календарь предлагал время, в которое врач не принимает.
//      Решение: график ЕДЕТ (users.working_hours), и часы самого здания тоже
//      (roster). Отказывать в слотах не понадобилось: с приехавшей колонкой
//      «пусто» означает у нас ровно то же, что у автора, — умолчание одного и
//      того же slot-engine.js, — поэтому оба здания считают окно одинаково
//      даже тогда, когда график не заполнен вовсе.
//
//   5. НЕПОДТВЕРЖДЁННАЯ ЗАПИСЬ НЕ СТАРЕЛА. Разбор и порог — у
//      CONFIRMING_STALE_MIN.
//
// ── ЧЕГО ЭТО НЕ ЧИНИТ, И ЧТО СДЕЛАНО ВЗАМЕН ─────────────────────────────────
// Слот, занятый нами минуту назад, у соседа выглядит свободным до его
// ближайшего обмена. Внутри этой архитектуры это неустранимо: мы выкладываем
// немедленно, но ЗАБИРАЕТ он своим тактом, и заставить его забрать мы не можем.
// Значит остаётся предупреждать — и предупреждать ТОГО, КТО СОБИРАЕТСЯ
// записать, а не того, кто уже записал. Поэтому возраст картинки каждого здания
// и «время под вопросом» уезжают в calendar_windows.cross, а экран говорит их
// вслух в момент клика по чужой дорожке (room-calendar.js bookAt).
//
// ── НАСТОЯЩЕЕ СТОЛКНОВЕНИЕ ВНУТРИ ОКНА ──────────────────────────────────────
// Двое заняли один слот в разных зданиях в один и тот же час. Ни одна из
// записей не пропадает и не перетирает другую: это две РАЗНЫЕ строки с разными
// uid, обе доезжают, и после обмена ОБА здания видят обе. Кто «первый»,
// решается одним правилом на обеих сторонах (resolveCollisions ниже):
// booked_at, затем буква здания-автора, затем uid. Все три одинаковы у обеих
// сторон, поэтому и ответ одинаков — проигравшего называют оба здания, а не
// каждое своего. Дальше это работа человека, а не программы: календарь
// показывает обе карточки, метит проигравшую, регистратура звонит.

import { hasAnyRole } from '../roles.js';
import {
  BUSY_STATUSES, DEFAULT_DURATION_MIN,
  clampWindow, clinicWindow, dayWindow, formatHhmm,
  overlapsMs, serviceDurationMinutes, slotStarts, windowSegments,
  packedStarts, packMinStart, parseHhmm,   // SLOT_PACK_V1
  dateWindow,   // STAFF_HOURS_V1 — окно врача по дате: исключения и ночные смены
} from './slot-engine.js';
import { consultMinutes } from '../../../public/js/shared/consultation-price.js';   // DOCTOR_PROFILE_V1 — длительность вида консультации
import { WEEKDAY_KEYS } from './slot-engine.js';   // DOCTOR_PROFILE_V1
import { PUBLIC_SLOT_MIN } from '../../../public/js/shared/doctor-public.js';   // DOCTOR_PROFILE_V1 — окно для партнёров
// CROSS_BRANCH_CALENDAR_V1. Список зданий и возраст их картинки — один на всю
// систему (rpc/branch-sync.js networkBuildings); срочная выгрузка — та же
// машина, что и часовая (branch-sync/relay.js), а не второй канал.
import { networkBuildings } from './branch-sync.js';
import { publishBookingNow } from '../branch-sync/relay.js';
import { readIdentity } from '../branch-sync/identity.js';
import { getDataDir } from '../control/config.js';
// CRM_REAL_BOOKING_V1 — смена статуса визита это событие ЗАЯВКИ: пришёл,
// не пришёл, отменили. Правило живёт в crm/visit-status.js, здесь только дверь.
import { crmVisitStatus } from '../crm/visit-status.js';
// CRM_CALENDAR_MIRROR_V1 · CRM_ONE_WAY_V1 — запись календаря и карточка CRM: услуги записи живут
// только в визите; перенос ведёт за собой строки записи карточки (crm/one-way.js followVisitMove, O6).
import { dayVisitMovableFor, requestOfVisit } from '../crm/booking-mirror.js';
import { dayVisitOtherDoctor } from '../crm/booking-mirror.js';   // REPEAT_VISIT_V1 (поправка 2) — честные слова отказа
import { insertBookingLine, bookingLineRefusal } from '../crm/booking-mirror.js';   // REPEAT_VISIT_V1 — строка записи одной транзакцией с визитом
import { followVisitMove } from '../crm/one-way.js';
import { onVisitLinesAdded } from '../crm/one-way.js';   // REPEAT_VISIT_V1 — как у кассы и /api/db после новой строки
import { rpcT } from '../server-message.js';   // REPEAT_VISIT_V1 — отказы визита дня шаблоном
// REPEAT_VISIT_V1 (поправка 3) — новая строка записи проходит проверку повтора U9, как другие двери.
import { assertOrders, logRepeatOrders, repeatReasonArg } from '../domain/dup-order.js';
import { lineReferralStamp, canNameVisitSource } from '../domain/line-referral.js';   // REFERRAL_LINE_V1 (поправка 3) — направивший строки повторного визита; ревью полировки L-1 — источник визита
import { crmLinkVisit, crmBookingMoved } from '../crm/visit-link.js';   // CRM_UNIFY_V1 · CRM_ONE_WAY_V1 — crmBookingMoved (дата карточки при переносе)
// V3120_FIX — визит дня ищется по МЕСТНОМУ дню, тем же правилом, что у ensure_visit.
import { localDate } from '../domain/day.js';
// PUBLIC_API_V1 — время, удержанное онлайн-записью без карты, занимает врача
// там же, где визиты (loadBusy): одно правило занятости на весь продукт.
import { liveHolds } from '../api/holds.js';
import { dayStartFits, dayFrame } from '../../../public/js/shared/slot-pack.js';   // JOIN_EXTENDS_BOOKING_V1 — помещается ли продолжение записи

export class RpcError extends Error {
  constructor(msg, status = 400, code = null, params = null) {
    super(msg);
    this.status = status;
    if (code) this.code = code;
    if (params) this.params = params;
  }
}

// Кто записывает. Ровно те же роли, что уже могут вставлять и править visits
// через /api/db (schema-registry): RPC не должен быть ни щедрее, ни строже
// таблицы, иначе «через календарь нельзя, а через список можно».
//
// CRM_REAL_BOOKING_V1 (2026-09-21) — И КОЛЛ-ЦЕНТР. Запись из заявки перестала
// быть пожеланием на дату и стала настоящим слотом, а значит оператору нужны
// обе половины одной работы: calendar_slots — чтобы назвать пациенту свободное
// время, и calendar_book — чтобы это время занять. Обе живут на ЭТОМ списке
// (он же у calendar_windows), поэтому строка одна.
//
// Сам оператор ходит сюда через ensure_visit с `book:` — той же дверью, что и
// мастер визита. Прямой calendar_book ему открыт по той же причине, по которой
// открыт регистратуре: запрет двойной записи живёт ВНУТРИ этой двери, и
// закрытая дверь означала бы вторую, обходную.
const BOOK_ROLES = ['admin', 'registrar', 'doctor', 'callcenter'];

function requireRole(user, allowed) {
  if (!hasAnyRole(user, allowed)) {
    throw new RpcError('Вашей роли это действие не разрешено.', 403);   // V3120_FIX — по-русски
  }
}

const isPosInt = (v) => Number.isInteger(v) && v > 0;

function optId(v, name) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!isPosInt(n)) throw new RpcError('Неверный номер (' + name + ').', 400);
  return n;
}

// ─── ВРЕМЯ ──────────────────────────────────────────────────────────────────
//
// Единственное место во всём календаре, где существует часовой пояс. Сервер
// стоит в той же клинике, что и регистратура (easymed.local — коробка в
// здании), поэтому местное время процесса и есть местное время клиники, а
// график врача («09:00») — местное настенное время.
//
// Внутрь движка слотов уходят МИНУТЫ ДНЯ, наружу в базу — ISO в UTC.

/** 'YYYY-MM-DD' → Date локальной полуночи этого дня. Бросает на мусоре. Экспорт — STAFF_HOURS_V1 (rpc/staff-hours.js). */
export function localMidnight(dayIso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayIso || '').trim());
  if (!m) throw new RpcError('Дата указана неверно (нужно ГГГГ-ММ-ДД).', 400);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  if (Number.isNaN(d.getTime())) throw new RpcError('Дата указана неверно (нужно ГГГГ-ММ-ДД).', 400);
  return d;
}

/** Момент времени → минуты от местной полуночи. */
const minutesOfLocal = (ms) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };

/** Момент времени → 'YYYY-MM-DD' местного дня. Экспорт — STAFF_HOURS_V1 (rpc/staff-hours.js). */
export function localDayIso(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Начало приёма из аргументов. Принимаются обе формы, потому что обе уже
 * ходят по этому коду:
 *   '2026-09-05T09:30:00.000Z' — абсолютное (Date#toISOString у клиента);
 *   '2026-09-05T09:30'         — местное настенное (input type=time + date).
 * Пустая строка и мусор — отказ, а не «сегодня в 00:00».
 */
function parseStart(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) throw new RpcError('Не указано время начала записи.', 400);
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new RpcError('Время начала записи указано неверно.', 400);
  return ms;
}

// ─── ЗАНЯТОСТЬ ──────────────────────────────────────────────────────────────

/**
 * Приёмы врача (или кабинета), пересекающие сутки вокруг дня. Границы берутся
 * с запасом в сутки, а точное попадание считается в АБСОЛЮТНЫХ миллисекундах:
 * сравнивать ISO-строки на границе суток — значит зависеть от того, написал
 * автор строки '…:00Z' или '…:00.000Z' (в базе есть обе формы: ensure_visit
 * пишет первую, мастер визита — вторую).
 *
 * Занято = статусы scheduled/confirmed/arrived. Отменённый и не пришедший
 * время НЕ занимают — иначе отменённая запись держала бы слот навсегда.
 *
 * SLOT_BUSY_LINES_V1 — у врача занятость — ещё и строки визитов со своим врачом и
 * временем (loadLineBusy ниже) и удержания онлайн-записи.
 */
function loadBusy(db, { doctorId, roomId, fromMs, toMs, excludeVisitId, excludeHoldId = null }) {   // PUBLIC_API_V1 — excludeHoldId
  const col = doctorId ? 'doctor_id' : 'room_id';
  const id = doctorId || roomId;
  if (!id) return [];
  const pad = 24 * 3600 * 1000;
  const rows = db.prepare(`
    SELECT v.id, v.visit_date, v.duration_minutes, v.status, v.patient_id, v.service_id,
           p.full_name AS patient_name
      FROM visits v
      LEFT JOIN patients p ON p.id = v.patient_id
     WHERE v.${col} = ?
       AND v.status IN (${BUSY_STATUSES.map(() => '?').join(',')})
       AND v.visit_date >= ? AND v.visit_date < ?
     ORDER BY v.visit_date
  `).all(id, ...BUSY_STATUSES, new Date(fromMs - pad).toISOString(), new Date(toMs + pad).toISOString());

  const out = [];
  for (const r of rows) {
    if (excludeVisitId && r.id === excludeVisitId) continue;   // переносим саму себя — она себе не мешает
    const startMs = Date.parse(r.visit_date);
    if (Number.isNaN(startMs)) continue;
    const dur = Math.max(1, Number(r.duration_minutes) || DEFAULT_DURATION_MIN);
    const endMs = startMs + dur * 60000;
    if (endMs <= fromMs || startMs >= toMs) continue;
    out.push({
      visit_id: r.id, startMs, endMs, durationMin: dur,
      status: r.status, patient_id: r.patient_id, patient_name: r.patient_name || '',
    });
  }
  // PUBLIC_API_V1 — УДЕРЖАНИЕ ОНЛАЙН-ЗАПИСИ ЗАНИМАЕТ ВРАЧА, КАК ВИЗИТ (решение
  // владельца 3: время держится без карты). Только у врача — кабинетов
  // удержание не касается. excludeHoldId — подтверждение этой же записи: своё
  // удержание ей не мешает (services/api/bookings.js confirmBooking).
  if (doctorId) {
    // SLOT_BUSY_LINES_V1 — и строка визита со своим врачом и временем (loadLineBusy ниже):
    // запись к врачу А с услугой врача Б на 15:00 держит 15:00 врача Б. Только у врача —
    // у строки нет кабинета. excludeVisitId снимает и строки своей записи.
    for (const g of loadLineBusy(db, { doctorIds: [doctorId], fromMs, toMs, excludeVisitId })) {
      out.push({
        visit_id: g.visit_id, line_ids: g.line_ids, startMs: g.startMs, endMs: g.endMs, durationMin: g.durationMin,
        status: g.status, patient_id: g.patient_id, patient_name: g.patient_name,
      });
    }
    for (const hd of liveHolds(db, { doctorId, fromMs, toMs, excludeHoldId })) {
      out.push({
        visit_id: null, hold_id: hd.hold_id, startMs: hd.startMs, endMs: hd.endMs, durationMin: hd.durationMin,
        status: 'held', patient_id: null, patient_name: '', held_for: hd.source, held_until: hd.until,
      });
    }
    out.sort((a, b) => a.startMs - b.startMs);
  }
  return out;
}

/**
 * ═══ SLOT_BUSY_LINES_V1 (3.25.0) — СТРОКА ВИЗИТА ДЕРЖИТ ВРЕМЯ СВОЕГО ВРАЧА ════
 *
 * Визит дня пациента несёт строки услуг С ДРУГИМ ВРАЧОМ И СВОИМ ВРЕМЕНЕМ:
 * «Добавить в этот визит» («Бронирование» BOOKING_DAY_JOIN_V1, калькулятор
 * календаря, CRM, колл-центр — booking_lines_add со scheduled_at). Занятость же
 * считалась только по visits.doctor_id и времени самого визита, поэтому 15:00
 * врача Б, взятое строкой визита пациента к врачу А, оставалось «Свободно» в
 * «Бронировании» и в календаре и записывалось второму пациенту — двойная запись,
 * которую правило владельца запрещает жёстко.
 *
 * СТРОКА ДЕРЖИТ [scheduled_at, + длительность) СВОЕГО ВРАЧА, ЕСЛИ:
 *   • её врач — НЕ врач самого визита. Время врача визита — это сам визит: его
 *     длину растит присоединение (JOIN_EXTENDS_BOOKING_V1), а перенос визита
 *     мышью строки не двигает (scheduled_at строки записи остаётся прежним) —
 *     считай мы строку врача визита, перенесённая запись держала бы и старое
 *     время. Строка врача визита за пределами визита (калькулятор: вторая услуга
 *     того же врача следом) поэтому не держит ничего — как и до этой правки;
 *   • визит держит время (BUSY_STATUSES: записан, подтверждён, пришёл);
 *   • строка не отменена, не товар (clinic_item_id), не возвращена кассой
 *     (pay_refund_releases 'out' без нового счёта — правило refundedOpenLineIds)
 *     и не «на дату»: строка на местную полночь времени врача не держит
 *     (LAB_NO_DOCTOR_V1, то же правило у booked-rows.js loadPatientBookings).
 *
 * ДЛИТЕЛЬНОСТЬ — правилом resolveDuration: услуга (её duration_minutes, пусто —
 * 15), иначе вид приёма (consultMinutes, по умолчанию 30), иначе 15. Строки ОДНОЙ
 * записи у одного врача на одну минуту — одна занятость подряд, длительности
 * складываются (как у присоединения к записи): консультация и ЭКГ на 15:00 —
 * это 15:00–15:45, а не две строки «15:00» в «Бронировании».
 *
 * СВОЯ ЗАПИСЬ СЕБЕ НЕ МЕШАЕТ: excludeVisitId снимает и визит, и его строки — перенос
 * и продление записи (exclude_visit_id), «своё время» пациента (EXCLUDE_OWN_VISIT_V1),
 * вторая услуга в ту же присоединённую запись (assertLineTimeFree).
 */
// Только «отменена»: других статусов «снята» у строки нет; возврат — отметкой кассы.
const LINE_FREE_STATUS = 'cancelled';

/**
 * Запрос строк, держащих время n врачей: параметры — n id врачей, затем «с» и
 * «по» (ISO). Константы правила вписаны литералами — это не данные. Экспорт — для
 * замера плана (EXPLAIN QUERY PLAN).
 */
export function lineBusySql(n) {
  const holes = Array.from({ length: Math.max(1, n) }, () => '?').join(',');
  return `
    SELECT vs.id AS line_id, vs.visit_id, vs.doctor_id, vs.scheduled_at,
           vs.service_id, vs.consultation_type_id,
           s.duration_minutes AS svc_min, s.name AS svc_name,
           ct.id AS ct_id, ct.duration_minutes AS ct_min, COALESCE(NULLIF(ct.name_ru, ''), ct.name) AS ct_name,
           v.status, v.patient_id, v.doctor_id AS visit_doctor_id, p.full_name AS patient_name
      FROM visit_services vs
      JOIN visits v ON v.id = vs.visit_id
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
      LEFT JOIN patients p ON p.id = v.patient_id
     WHERE vs.doctor_id IN (${holes})
       AND vs.scheduled_at >= ? AND vs.scheduled_at < ?
       AND vs.status <> '${LINE_FREE_STATUS}'
       AND vs.clinic_item_id IS NULL
       AND v.status IN (${BUSY_STATUSES.map((s) => `'${s}'`).join(',')})
       AND (v.doctor_id IS NULL OR v.doctor_id <> vs.doctor_id)
       AND NOT (vs.invoice_item_id IS NULL
                AND EXISTS (SELECT 1 FROM pay_refund_releases prr WHERE prr.kind = 'out' AND prr.line_id = vs.id))
     ORDER BY vs.doctor_id, vs.scheduled_at, vs.visit_id, vs.id`;
}

/** Строка «на дату» — местная полночь ровно (LAB_NO_DOCTOR_V1): времени врача не держит. */
const isDateOnly = (ms) => ms % 60000 === 0 && minutesOfLocal(ms) === 0;

/**
 * Занятость врачей doctorIds строками визитов в [fromMs, toMs) — по одной на (врач,
 * визит, минута начала). Границы — с запасом в сутки, попадание — в миллисекундах
 * (та же оговорка про две формы ISO, что у loadBusy). Сбой чтения — пусто и
 * предупреждение в журнал: старая база без колонок не роняет календарь.
 * Экспорт — STAFF_HOURS_V1 (ревью 3): «записи вне новых часов» (rpc/staff-hours.js
 * staff_hours_impact) считают строки визитов этим же правилом, без копии.
 * @returns {Array<{doctor_id:number, visit_id:number, line_ids:number[], startMs:number, endMs:number,
 *   durationMin:number, status:string, patient_id:number, patient_name:string, visit_doctor_id:number|null, names:string[]}>}
 */
export function loadLineBusy(db, { doctorIds, fromMs, toMs, excludeVisitId = null }) {
  const ids = [...new Set((doctorIds || []).map(Number).filter(isPosInt))];
  if (!ids.length) return [];
  const pad = 24 * 3600 * 1000;
  let rows = [];
  try {
    rows = db.prepare(lineBusySql(ids.length))
      .all(...ids, new Date(fromMs - pad).toISOString(), new Date(toMs + pad).toISOString());
  } catch (e) {
    console.warn('[calendar] visit lines are not counted as busy time:', e && e.message);
    return [];
  }
  const groups = new Map();
  for (const r of rows) {
    if (excludeVisitId && r.visit_id === excludeVisitId) continue;   // своя запись себе не мешает
    const startMs = Date.parse(r.scheduled_at);
    if (Number.isNaN(startMs) || isDateOnly(startMs)) continue;
    const minutes = r.service_id
      ? serviceDurationMinutes({ duration_minutes: r.svc_min }, DEFAULT_DURATION_MIN)
      : (r.ct_id ? consultMinutes({ duration_minutes: r.ct_min }) : DEFAULT_DURATION_MIN);
    const key = `${r.doctor_id}:${r.visit_id}:${Math.floor(startMs / 60000)}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        doctor_id: r.doctor_id, visit_id: r.visit_id, line_ids: [], startMs, endMs: startMs, durationMin: 0,
        status: r.status, patient_id: r.patient_id, patient_name: r.patient_name || '',
        visit_doctor_id: r.visit_doctor_id == null ? null : r.visit_doctor_id, names: [],
      };
      groups.set(key, g);
    }
    g.line_ids.push(r.line_id);
    g.durationMin += minutes;
    g.endMs = g.startMs + g.durationMin * 60000;
    const name = r.service_id ? (r.svc_name || '') : (r.ct_name || '');
    if (name && !g.names.includes(name)) g.names.push(name);
  }
  return [...groups.values()]
    .filter((g) => g.endMs > fromMs && g.startMs < toMs)
    .sort((a, b) => a.startMs - b.startMs || a.visit_id - b.visit_id);
}

/**
 * SLOT_BUSY_LINES_V1 — СВОБОДНО ЛИ ВРЕМЯ ВРАЧА ДЛЯ СТРОКИ ЗАПИСИ (booking_lines_add со
 * scheduled_at, в том числе «Добавить в этот визит» «Бронирования»). Та же занятость,
 * что у calendar_book (loadBusy: записи, удержания онлайн-записи, строки других
 * визитов); своя запись — визит и его строки — не мешает. Не проверяются строка
 * врача самой записи (её время — сама запись: её проверил calendar_book, а
 * экстренную записали с причиной) и строка «на дату». Занято — тот же отказ
 * slot_taken (409), что у calendar_book: экран переводит его по коду.
 */
export function assertLineTimeFree(db, { visit, doctorId, scheduledAt, serviceId = null, consultationTypeId = null }) {
  if (!doctorId || !scheduledAt) return;
  if (visit && visit.doctor_id != null && Number(visit.doctor_id) === Number(doctorId)) return;
  const startMs = Date.parse(scheduledAt);
  if (!Number.isFinite(startMs) || isDateOnly(startMs)) return;
  const durationMin = resolveDuration(db, { serviceId, consultationTypeId });
  // STAFF_HOURS_V1 (ревью) — врач строки в отпуске / на больничном / выходной: тот же отказ, что
  // у calendar_book, и в том же порядке (отсутствие раньше занятости).
  const absent = absenceRefusal(db, { doctorId, startMs, durationMin });
  if (absent) throw absent;
  const busy = loadBusy(db, {
    doctorId, roomId: null, fromMs: startMs, toMs: startMs + durationMin * 60000,
    excludeVisitId: visit ? Number(visit.id) : null,
  });
  const conflict = busy.find((b) => overlapsMs(startMs, durationMin, b.startMs, b.durationMin));
  if (!conflict) return;
  const doctorName = (db.prepare('SELECT full_name FROM users WHERE id = ?').get(doctorId) || {}).full_name || '';
  throw conflictError(doctorName, conflict);
}

/** Строка занятости для сетки «Записи» (calendar_windows.busy_lines): местные день и минуты. */
function lineBusyView(g) {
  const fromMin = minutesOfLocal(g.startMs);
  const toMin = Math.min(24 * 60, fromMin + g.durationMin + (g.startMs % 60000 ? 1 : 0));
  return {
    visit_id: g.visit_id, visit_service_ids: g.line_ids,
    patient_id: g.patient_id, patient_name: g.patient_name, visit_doctor_id: g.visit_doctor_id,
    service: g.names.join(', '), status: g.status,
    day: localDayIso(g.startMs), from_min: fromMin, to_min: toMin,
    from: formatHhmm(fromMin), to: formatHhmm(fromMin + g.durationMin),
    start_iso: new Date(g.startMs).toISOString(), duration_minutes: g.durationMin,
  };
}

/**
 * ═══ ЧУЖАЯ ЗАПИСЬ БЕЗ ВРАЧА (UNASSIGNED_FOREIGN) ═══════════════════════════
 *
 * Приехавшая запись, чей логин врача нам ещё не привезли, приземляется с
 * doctor_id = NULL — и это ПРАВИЛЬНО (branch-sync/records.js: врача не
 * выдумывают, справочник сотрудников едет своим тактом и обгон буднично
 * нормален). Но дальше она проваливалась в дыру: занятость читается по
 * doctor_id (loadBusy), спор за слот считается по doctor_id
 * (resolveCollisions) — значит такая запись не занимала НИЧЕГО и ни с кем не
 * спорила, а прежнее смягчение («отправитель поправит запись, и врач
 * доедет») требует, чтобы у соседа кто-то эту запись открыл и тронул. Никто
 * этого не делает. Пациент при этом едет.
 *
 * ЧТО ЗДЕСЬ РЕШЕНО, ПРЯМО И С ЦЕНОЙ.
 *
 *   ЗАНЯТЬ ВРЕМЯ ОНА НЕ МОЖЕТ. Не «мы решили не занимать» — мы не знаем, У
 *   КОГО занимать. Занять у всех врачей того здания значило бы закрыть весь
 *   корпус из-за одной строки; занять у случайного — соврать про конкретного
 *   человека. Оба хуже, чем не занимать.
 *
 *   ЗНАЧИТ, ЕЁ НАДО НАЗВАТЬ. Она возвращается календарю как `at_risk`: время,
 *   здание и «врач неизвестен». Экран показывает её в дорожке «Не назначено»
 *   с буквой здания и предупреждает ПЕРЕД записью в это здание на это время —
 *   то есть того, кто ещё только собирается занять слот, а не того, кто уже
 *   занял. Отказать нельзя: в том здании это, скорее всего, ДРУГОЙ врач, и
 *   отказ терял бы пациента при свободном времени.
 *
 * ЗДАНИЕ БЕРЁТСЯ ИЗ sync_origin, а не из приписки врача, — врача-то и нет.
 * Строка, заведённая в здании B, описывает приём в B: другого её смысла не
 * бывает, потому что записать В ТРЕТЬЕ здание из B можно только назвав врача
 * того здания (bookingTarget), и тогда логин у записи есть.
 */
function unassignedForeign(db, { letter, fromMs, toMs }) {
  if (!letter) return [];
  const pad = 24 * 3600 * 1000;
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT v.id, v.visit_date, v.duration_minutes, v.status
        FROM visits v
       WHERE v.doctor_id IS NULL
         AND v.sync_origin = ? COLLATE NOCASE
         AND v.status IN (${BUSY_STATUSES.map(() => '?').join(',')})
         AND v.visit_date >= ? AND v.visit_date < ?
       ORDER BY v.visit_date, v.id
    `).all(letter, ...BUSY_STATUSES,
      new Date(fromMs - pad).toISOString(), new Date(toMs + pad).toISOString());
  } catch { return []; }

  const out = [];
  for (const r of rows) {
    const startMs = Date.parse(r.visit_date);
    if (Number.isNaN(startMs)) continue;
    const dur = Math.max(1, Number(r.duration_minutes) || DEFAULT_DURATION_MIN);
    const endMs = startMs + dur * 60000;
    if (endMs <= fromMs || startMs >= toMs) continue;
    out.push({ visit_id: r.id, startMs, endMs, durationMin: dur, building: letter });
  }
  return out;
}

/** Длительность записи: явная, иначе из услуги, иначе из вида консультации (DOCTOR_PROFILE_V1), иначе 15. */
function resolveDuration(db, { serviceId, consultationTypeId = null, explicit }) {
  if (explicit !== undefined && explicit !== null && explicit !== '') {
    const n = Math.round(Number(explicit));
    if (!Number.isFinite(n) || n < 5) throw new RpcError('Длительность приёма — не меньше 5 минут.', 400);
    if (n > 24 * 60) throw new RpcError('Длительность приёма должна быть меньше суток.', 400);
    return n;
  }
  if (serviceId) {
    const svc = db.prepare('SELECT duration_minutes FROM services WHERE id = ?').get(serviceId);
    return serviceDurationMinutes(svc, DEFAULT_DURATION_MIN);
  }
  // DOCTOR_PROFILE_V1 (мигр. 243) — консультация по виду приёма: длительность
  // вида (по умолчанию 30 — столько окно записи ставило консультации). Раньше
  // здесь было 15 — консультация без услуги длилась как самая короткая услуга.
  if (consultationTypeId) {
    const ct = db.prepare('SELECT duration_minutes FROM consultation_types WHERE id = ?').get(consultationTypeId);
    if (ct) return consultMinutes(ct);
  }
  return DEFAULT_DURATION_MIN;
}

// ─── STAFF_HOURS_V1 (2026-11-30) — ОКНО ВРАЧА ПО ДАТЕ ───────────────────────
//
// Врач читается ПО ДАТЕ (slot-engine.js dateWindow): отпуск, больничный,
// выходной и «Другие часы» из staff_hours_exceptions (мигр. 301) и ночные
// смены, чьё утро принадлежит следующей дате. Кабинет — по дню недели, как
// раньше. Всё это — здесь, в одной точке: calendar_slots, calendar_windows,
// calendar_book, окна партнёров (doctorDayWindows) и онлайн-запись (slotIsFree)
// получают новое правило разом, своей арифметики ни у кого нет.
//
// resourceWindow сохраняет прежний договор (окно или null = не принимает);
// вид отсутствия отдаёт resourceDay — его читают те, кто называет причину
// словами (сетка календаря, отказ записи, ответ calendar_slots).

/** Исключения врача, задевающие дату и канун (утро ночной смены накануне). */
function staffExceptions(db, userId, midnight) {
  if (!userId) return [];
  const ymd = localDayIso(midnight.getTime());
  const prev = localDayIso(new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate() - 1).getTime());
  try {
    return db.prepare(`SELECT id, kind, date_from, date_to, hours, cancelled_at, created_at
                         FROM staff_hours_exceptions
                        WHERE user_id = ? AND cancelled_at IS NULL AND date_from <= ? AND date_to >= ?`).all(userId, ymd, prev);
  } catch (e) {
    // База, собранная до мигр. 301 (тесты старых миграций): исключений нет.
    if (/no such table/i.test(String(e && e.message))) return [];
    throw e;
  }
}

/**
 * Окно ресурса на день, уже суженное часами клиники, и отсутствие врача.
 *
 * hours / exceptions — ПОДСТАВИТЬ вместо хранимых (только врачу): «Рабочие часы» спрашивают
 * окно при ПРЕДЛАГАЕМОЙ неделе или исключении (rpc/staff-hours.js staff_hours_impact) — тем
 * же правилом, без своей копии. Не переданы — хранимые: users.working_hours и
 * staff_hours_exceptions врача.
 * @returns {{win: {from:number,to:number,breaks:object[]}|null, absence: string|null}}
 *          absence — 'vacation' | 'sick' | 'day_off', если врач в эту дату отсутствует;
 *          окно при этом может остаться — утро ночной смены накануне.
 */
export function resourceDay(db, { doctor, room, dayIso, hours, exceptions }) {
  const midnight = localMidnight(dayIso);
  const weekday = midnight.getDay();
  const res = doctor || room;
  if (!res) return { win: null, absence: null };
  let win;
  let absence = null;
  if (doctor) {
    const d = dateWindow({
      hours: hours === undefined ? doctor.working_hours : hours,
      exceptions: exceptions === undefined ? staffExceptions(db, doctor.id, midnight) : exceptions,
      dayIso: localDayIso(midnight.getTime()),
    });
    absence = (d && d.absence) || null;
    // Отсутствие без утреннего хвоста — окно нулевой длины: для записи это «не принимает».
    win = d && d.to > d.from ? { from: d.from, to: d.to, breaks: d.breaks } : null;
  } else {
    win = dayWindow(res.working_hours, weekday);
  }
  // WORKING_HOURS_CLINIC_BOUND_V1 — здание бьёт по графику ресурса: врач,
  // работающий до 20:00 в клинике, закрывающейся в 18:00, принимает до 18:00.
  const branchId = doctor ? doctor.branch_id : null;
  const branch = branchId
    ? db.prepare('SELECT id, working_hours, is_24_7 FROM branches WHERE id = ?').get(branchId)
    : null;
  return { win: clampWindow(win, clinicWindow(branch, weekday)), absence };
}

/** Окно ресурса на день, уже суженное часами клиники. null — в этот день не принимает. */
function resourceWindow(db, { doctor, room, dayIso }) {
  return resourceDay(db, { doctor, room, dayIso }).win;
}

/** Конец окна: ночная смена кончает день в 24:00 — '24:00', а не '00:00' (экраны читают его минутами). */
const hhmmEnd = (min) => (min >= 24 * 60 ? '24:00' : formatHhmm(min));

/**
 * Окно для экрана: { from, to, breaks } ЧЧ:ММ; absence — только когда врач отсутствует
 * (у сотрудника без исключений ответ прежний, байт в байт). Закрытый день отсутствия —
 * { closed: true, absence, from: '00:00', to: '00:00', breaks: [] }: сетка затеняет его
 * целиком и называет причину; закрытый день без причины — null, как раньше.
 */
function windowView(win, absence = null) {
  if (!win) return absence ? { closed: true, absence, from: '00:00', to: '00:00', breaks: [] } : null;
  const out = {
    from: formatHhmm(win.from),
    to: hhmmEnd(win.to),
    breaks: (win.breaks || []).map((b) => ({ from: formatHhmm(b.from), to: hhmmEnd(b.to) })),
  };
  if (absence) out.absence = absence;
  return out;
}

const ddmmyyyy = (ymd) => String(ymd).slice(0, 10).split('-').reverse().join('.');

/**
 * STAFF_HOURS_V1 — отказ записи к отсутствующему врачу (null — можно). Запись
 * помещается в окно — значит это утро вчерашней ночной смены, и отказа нет.
 * Отказ называет вид и даты исключения: регистратура говорит человеку у стойки
 * «врач в отпуске до 10.12», а не «время недоступно».
 *
 * ОДИН ОТКАЗ НА ВСЕ ДВЕРИ (ревью шагов 1–10): calendar_book, ensure_visit (визит
 * с врачом и временем — живая очередь, стойка; первый врач на визит дня без
 * врача) и booking_lines_add (строка к врачу со временем) зовут эту функцию и
 * говорят одними словами. Уже стоящую запись (подтвердил, пришёл, отмена) не
 * трогает никто из них — решение владельца №3.
 *
 * @param {{doctorId:number, startMs:number, durationMin?:number}} o
 * @returns {RpcError|null} 409 doctor_absent — бросить; null — врач на месте
 */
export function absenceRefusal(db, { doctorId, startMs, durationMin = DEFAULT_DURATION_MIN }) {
  if (!doctorId || !Number.isFinite(startMs)) return null;
  const doctor = db.prepare('SELECT id, full_name, working_hours, branch_id FROM users WHERE id = ?').get(doctorId);
  if (!doctor) return null;
  const dayIso = localDayIso(startMs);
  const { win, absence } = resourceDay(db, { doctor, room: null, dayIso });
  if (!absence) return null;
  const s = (startMs - localMidnight(dayIso).getTime()) / 60000;
  const e = s + Math.max(1, Number(durationMin) || DEFAULT_DURATION_MIN);
  if (windowSegments(win).some((seg) => seg.from <= s && e <= seg.to)) return null;
  const exc = staffExceptions(db, doctor.id, localMidnight(dayIso))
    .filter((x) => x.kind === absence && x.date_from <= dayIso && dayIso <= x.date_to)[0];
  const from = exc ? exc.date_from : dayIso;
  const to = exc ? exc.date_to : dayIso;
  const params = { doctor: doctor.full_name || '—', dates: from === to ? ddmmyyyy(from) : `${ddmmyyyy(from)}–${ddmmyyyy(to)}` };
  const err = absence === 'vacation'
    ? rpcT(RpcError, 'Врач {doctor} в отпуске ({dates}) — выберите другой день или другого врача.', params, 409)
    : absence === 'sick'
      ? rpcT(RpcError, 'Врач {doctor} на больничном ({dates}) — выберите другой день или другого врача.', params, 409)
      : rpcT(RpcError, 'У врача {doctor} выходной ({dates}) — выберите другой день или другого врача.', params, 409);
  err.code = 'doctor_absent';
  return err;
}

/**
 * DOCTOR_PROFILE_V1 — ОКНА ДЛЯ ПАРТНЁРОВ: день врача сеткой по 15 минут
 * (макет «Что увидят партнёры», документация API /slots). Тот же движок, что
 * calendar_slots: окно врача (график, обед), суженное часами здания
 * (resourceWindow), занятое — его визиты (loadBusy). free — можно ли НАЧАТЬ с
 * этого окна приём длиной durationMin (15 — свободно само окно; 30 — два
 * подряд). Прошедшее сегодня — не свободно. Ничего не пишет; читают превью
 * карточки сотрудника (rpc/doctor-public.js) и, в шаге 8, /slots API.
 */
export function doctorDayWindows(db, { doctorId, dayIso, durationMin = PUBLIC_SLOT_MIN, now = Date.now() }) {
  const midnight = localMidnight(dayIso);
  const dayStartMs = midnight.getTime();
  const dayEndMs = dayStartMs + 24 * 3600 * 1000;
  const out = { date: dayIso, weekday: WEEKDAY_KEYS[midnight.getDay()], window: null, windows: [] };
  const doctor = db.prepare('SELECT id, working_hours, branch_id FROM users WHERE id = ?').get(doctorId);
  if (!doctor) return out;
  const win = resourceWindow(db, { doctor, room: null, dayIso });
  if (!win) return out;
  // STAFF_HOURS_V1 (ревью) — та же форма, что у calendar_slots / calendar_windows (windowView): конец
  // ночной смены в свою дату — '24:00', а не '00:00'; промежутки (обед, разрыв между утром
  // вчерашней смены и вечером своей) — breaks. Партнёрам (/slots, превью) уходят только from и to.
  out.window = windowView(win);
  const segments = windowSegments(win);
  const clampMin = (ms) => Math.max(0, Math.min(24 * 60, Math.round((ms - dayStartMs) / 60000)));
  const busy = loadBusy(db, { doctorId, roomId: null, fromMs: dayStartMs, toMs: dayEndMs, excludeVisitId: null })
    .map((b) => ({ from: clampMin(b.startMs), to: clampMin(b.endMs) })).filter((b) => b.to > b.from);
  const minStartMin = (now >= dayStartMs && now < dayEndMs) ? minutesOfLocal(now) : null;
  const all = slotStarts({ segments, busy: [], durationMin: PUBLIC_SLOT_MIN, stepMin: PUBLIC_SLOT_MIN });
  const free = new Set(slotStarts({ segments, busy, durationMin, stepMin: PUBLIC_SLOT_MIN, minStartMin }));
  out.windows = all.map((t) => ({ start: formatHhmm(t), free: free.has(t) }));
  return out;
}

/**
 * PUBLIC_API_V1 — СВОБОДНО ЛИ НАЧАЛО ДЛЯ ОНЛАЙН-ЗАПИСИ: тот же ответ, что окна
 * для партнёров (doctorDayWindows) — окно врача, часы здания, занятое (визиты и
 * удержания), сетка по 15 минут от начала отрезка, прошедшее — не свободно.
 * Начало вне сетки — не свободно: партнёр получает только начала сетки.
 * excludeHoldId — своё удержание заявки (встречное предложение той же заявки).
 */
export function slotIsFree(db, { doctorId, startMs, durationMin, excludeHoldId = null, now = Date.now() }) {
  if (!Number.isFinite(startMs) || startMs < now) return false;
  const dayIso = localDayIso(startMs);
  const dayStartMs = localMidnight(dayIso).getTime();
  const dayEndMs = dayStartMs + 24 * 3600 * 1000;
  const doctor = db.prepare('SELECT id, working_hours, branch_id FROM users WHERE id = ?').get(doctorId);
  if (!doctor) return false;
  const win = resourceWindow(db, { doctor, room: null, dayIso });
  if (!win) return false;
  const clampMin = (ms) => Math.max(0, Math.min(24 * 60, Math.round((ms - dayStartMs) / 60000)));
  const busy = loadBusy(db, { doctorId, roomId: null, fromMs: dayStartMs, toMs: dayEndMs, excludeVisitId: null, excludeHoldId })
    .map((b) => ({ from: clampMin(b.startMs), to: clampMin(b.endMs) })).filter((b) => b.to > b.from);
  const minStartMin = (now >= dayStartMs && now < dayEndMs) ? minutesOfLocal(now) : null;
  const starts = slotStarts({ segments: windowSegments(win), busy, durationMin, stepMin: PUBLIC_SLOT_MIN, minStartMin });
  return starts.includes(Math.round((startMs - dayStartMs) / 60000));
}

// ═══════════════════════════════════════════════════════════════════════════
// CROSS_BRANCH_CALENDAR_V1 — здания, подтверждения, столкновения
// ═══════════════════════════════════════════════════════════════════════════

/**
 * СКОЛЬКО «ПОДТВЕРЖДАЕТСЯ» ЕЩЁ НОРМАЛЬНО — в минутах.
 *
 * Двести с лишним строк выше сказано, что подтверждение приходит квитанцией.
 * Не было сказано, СКОЛЬКО ЕЁ ЖДАТЬ, и без этого числа неподтверждённая запись
 * старела молча: здание, выключенное на сутки, показывало ровно ту же серую
 * надпись, что и запись пятиминутной давности, — оператор видел «идёт обмен»
 * там, где надо было звонить.
 *
 * 120 минут — это полный круг обмена, а не круглое число. Наша выгрузка уходит
 * немедленно (publishBookingNow), сосед забирает её своим часовым тактом (до
 * 60 мин), выкладывает квитанцию, мы забираем её своим (ещё до 60). Значит два
 * часа — верхняя граница ИСПРАВНОЙ работы, и всё, что дольше, исправной работой
 * уже не объясняется.
 *
 * Число живёт здесь, а не на экране, и уезжает в ответе (stale_after_minutes):
 * порог — часть правила «подтверждено ли», а правило считает сервер.
 */
export const CONFIRMING_STALE_MIN = 120;

/** Буква ЭТОГО здания; null — установка ещё не знает, кто она (не связана). */
function selfLetter(db) {
  try {
    const l = readIdentity(db).letter;
    return l ? String(l).trim().toUpperCase() : null;
  } catch { return null; }
}

/** Буква здания по его id. null — здания нет или буквы ему ещё не выдали. */
function letterOfBranch(db, branchId) {
  if (!branchId) return null;
  try {
    const row = db.prepare('SELECT letter FROM branches WHERE id = ?').get(branchId);
    const l = row && row.letter ? String(row.letter).trim().toUpperCase() : '';
    return l || null;
  } catch { return null; }
}

/**
 * В КАКОЕ ЗДАНИЕ ЗАПИСЫВАЕМ. null = в своё (обычный случай, ничего не меняется).
 *
 * ДВА ИСТОЧНИКА, И ПОРЯДОК МЕЖДУ НИМИ — РЕШЕНИЕ. Явный branch_id сильнее
 * приписки врача: оператор, выбравший здание в календаре, знает, что делает.
 *   1) сказали branch_id — верим ему;
 *   2) не сказали — берём приписку врача;
 *   3) не знаем ничего — считаем, что записываем к себе. Безопасный исход:
 *      слот держится здесь, ничего никуда не уезжает и никто ничего не обещает
 *      от имени соседа.
 *
 * ПУНКТ 2 ДОЛГО БЫЛ МЁРТВЫМ, и здесь же было написано почему: «у приехавшего
 * справочником сотрудника branch_id вовсе пуст». Написанное было правдой — и
 * означало, что на настоящих данных весь этот файл ниже не исполнялся никогда.
 * У филиала ВСЕ врачи главной клиники приезжали без приписки, значит любая
 * запись в главный корпус считалась своей: ни удержания слота, ни метки
 * «подтверждается», ни срочной выгрузки — обычное зелёное «Визит создан».
 * Теперь приписка ЕДЕТ, буквой здания (catalogue.js branchLetter), и пункт 2
 * работает у обеих сторон одинаково.
 */
function bookingTarget(db, { branchId, doctorId, mine }) {
  let letter = letterOfBranch(db, branchId);
  let id = branchId || null;
  if (!letter && doctorId) {
    try {
      const doc = db.prepare('SELECT branch_id FROM users WHERE id = ?').get(doctorId);
      if (doc && doc.branch_id) { letter = letterOfBranch(db, doc.branch_id); id = doc.branch_id; }
    } catch { /* нет колонки/строки — записываем к себе */ }
  }
  if (!letter || !mine || letter === mine) return null;
  return { letter, branch_id: id };
}

/**
 * НОМЕР В ЖУРНАЛЕ, КОТОРЫЙ ДОЛЖЕН ПОДТВЕРДИТЬ СОСЕД.
 *
 * Читается ПОСЛЕ записи в visits и в той же транзакции: журнальные триггеры
 * (084) уже отработали, и последний seq этой строки — это ровно та запись,
 * которую сосед и подтвердит своей квитанцией.
 *
 * 0 = «ждать нечего»: строка без uid (база до 083) или журнал по ней уже
 * вычищен, а чистится он только по МИНИМАЛЬНОМУ подтверждённому горизонту
 * (pruneJournal), то есть вычищен = подтверждён всеми. Ноль поэтому честно
 * значит «неподтверждённого нет», а не «неизвестно».
 */
function journalSeqOf(db, visitId) {
  try {
    const row = db.prepare('SELECT uid FROM visits WHERE id = ?').get(visitId);
    if (!row || !row.uid) return 0;
    const j = db.prepare("SELECT MAX(seq) AS s FROM sync_journal WHERE tbl = 'visits' AND uid = ?").get(row.uid);
    return j && j.s ? Number(j.s) : 0;
  } catch { return 0; }
}

/**
 * ПОДТВЕРДИЛО ЛИ ЗДАНИЕ ПРИЁМ ЗАПИСИ.
 *
 * ВТОРОГО МЕХАНИЗМА ЗДЕСЬ НЕТ И БЫТЬ НЕ ДОЛЖНО. sync_peers.sent_seq двигает
 * ТОЛЬКО квитанция соседа (markConfirmed, branch-sync/journal.js) — не наш
 * ответ 2xx от релея, не таймер, не флаг, который кто-то однажды забудет
 * снять. Поэтому «подтверждено» — это не колонка, а вопрос к горизонту, и
 * ответ на него не может разойтись с настоящим состоянием канала.
 *
 * Строки sync_peers нет — мы этому зданию ещё ни разу ничего не выкладывали:
 * НЕ подтверждено.
 */
function confirmedBy(db, letter, seq) {
  if (!letter || !seq) return true;
  try {
    const row = db.prepare('SELECT sent_seq FROM sync_peers WHERE node = ?').get(letter);
    return !!row && Number(row.sent_seq) >= Number(seq);
  } catch { return false; }
}

/**
 * КТО ИЗ ДВУХ ЗАПИСЕЙ ПЕРВЫЙ — правило, которое ОБА ЗДАНИЯ считают одинаково.
 *
 * Ключ из трёх частей, и каждая выбрана за то, что у обеих сторон она
 * буквально одна и та же:
 *
 *   1. booked_at — момент записи, поставленный тем, кто записал, и уехавший
 *      вместе с записью (SHIPPED.visits). Пусто у строк старше миграции 100 —
 *      они сортируются первыми и выигрывают, что верно: они и были раньше.
 *   2. буква здания-автора — sync_origin у приехавшей строки, наша буква у
 *      своей. В здании A запись из B несёт 'B'; в самом B у той же строки
 *      sync_origin пуст, но буква здания и есть 'B'. Совпадает.
 *   3. uid — одинаков везде по построению (миграция 083).
 *
 * Часы в двух зданиях могут разойтись на секунды, и тогда «первым» окажется не
 * тот, кто на самом деле нажал раньше. Это названо вслух и НЕ чинится
 * усложнением ключа: важно не «кто действительно был первым» (этого не знает
 * никто), а что оба здания назовут ОДНОГО И ТОГО ЖЕ — иначе каждое считает
 * победителем себя и оба ждут пациента.
 *
 * РАЗДЕЛИТЕЛЬ ПИШЕТСЯ ЭКРАНОМ '\0', А НЕ САМИМ БАЙТОМ. Раньше здесь стоял
 * настоящий U+0000, вписанный в исходник: работало безупречно и стоило файлу
 * поиска по нему. ripgrep на файл с нулевым байтом отвечает МОЛЧА — «совпадений
 * нет», не «двоичный файл», вообще ничем, — а GNU grep «Binary file matches»:
 * пятьсот с лишним строк ниже этой, то есть весь разбор столкновений,
 * переставали находиться по имени. git diff при этом показывает всё, поэтому
 * обзор по diff-у ничего и не замечал. В этом репозитории случай третий
 * (rpc/diet.js, crm/config.js), и оба прежних чинились так же: экраном плюс
 * проверкой самих байтов файла — она здесь тоже есть (calendar-bytes.test.js).
 */
const collisionKey = (r) => [r.booked_at || '', r.home || '', r.uid || ''].join('\0');

/**
 * Столкновения ВНУТРИ ОДНОГО ВРАЧА и МЕЖДУ РАЗНЫМИ ЗДАНИЯМИ.
 *
 * Пересечение записей одного здания сюда не попадает намеренно: его не бывает
 * случайно — calendar_book отказывает, а экстренная запись поверх занятого
 * времени сделана НАРОЧНО и с причиной, и метить её «столкновением» значило бы
 * пугать регистратуру собственным решением.
 *
 * ═══ ПОРЯДОК СТРОК НЕ ДОЛЖЕН РЕШАТЬ НИЧЕГО ═════════════════════════════════
 *
 * Ключ — полный порядок, и попарное сравнение симметрично; этого хватало ровно
 * до ТРЁХ пересекающихся записей. Дальше вердикт начинал зависеть от того, в
 * каком порядке строки пришли из базы: охрана «проигравший уже назван, не
 * переписываем» закрепляет ПЕРВОЕ найденное столкновение, а запрос за строками
 * ORDER BY не имел вовсе. Порядок строк у двух зданий разный (свои id, свои
 * времена приёма), поэтому здание A объявляло B1 победителем, а здание B —
 * проигравшим: ровно та беда, ради предотвращения которой ключ и заводился —
 * каждое здание ждёт своего пациента.
 *
 * Лечится не новой охраной, а тем, что список СОРТИРУЕТСЯ ПО ТОМУ ЖЕ КЛЮЧУ до
 * цикла. После сортировки внешний цикл идёт от самой ранней записи к самой
 * поздней, «первое найденное» столкновение у любой строки — это спор с самым
 * ранним из её соперников, и он один и тот же у обеих сторон, потому что ключ
 * у обеих сторон один и тот же. Результат зависит теперь только от МНОЖЕСТВА
 * записей, а не от порядка их перечисления (тест кормит одно и то же множество
 * в обоих порядках).
 *
 * @returns {Map<number, {with:number, building:string, loses:boolean}>}
 */
export function resolveCollisions(rows) {
  const out = new Map();
  const byDoctor = new Map();
  for (const r of rows) {
    if (!r.doctor_id) continue;
    if (!byDoctor.has(r.doctor_id)) byDoctor.set(r.doctor_id, []);
    byDoctor.get(r.doctor_id).push(r);
  }
  for (const list of byDoctor.values()) {
    // Сравнение строк, а не localeCompare: ключ — не текст на языке, а
    // склеенные ISO-время, буква и uid, и порядок обязан быть одинаковым на
    // любой машине с любой локалью.
    list.sort((x, y) => { const a = collisionKey(x), b = collisionKey(y); return a < b ? -1 : a > b ? 1 : 0; });
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (a.home === b.home) continue;                       // своё двойное — не сюда
        if (a.endMs <= b.startMs || b.endMs <= a.startMs) continue;
        // Список отсортирован, поэтому a ВСЕГДА первый; сравнение оставлено
        // явным, чтобы правило читалось здесь, а не выводилось из сортировки.
        const aFirst = collisionKey(a) <= collisionKey(b);
        const loser = aFirst ? b : a;
        const winner = aFirst ? a : b;
        // Проигравший уже отмечен другим столкновением — не переписываем:
        // первое названное и есть то, с кем он спорит. После сортировки это
        // «самый ранний из соперников», а не «кто попался первым в выборке».
        if (!out.has(loser.id)) out.set(loser.id, { with: winner.id, building: winner.building, loses: true });
        if (!out.has(winner.id)) out.set(winner.id, { with: loser.id, building: loser.building, loses: false });
      }
    }
  }
  return out;
}

/**
 * ВЕСЬ МЕЖФИЛИАЛЬНЫЙ КОНТЕКСТ ВИДИМОЙ СЕТКИ — одним ответом.
 *
 * ПОЧЕМУ НЕ ЧЕРЕЗ ОБЫЧНОЕ ЧТЕНИЕ ТАБЛИЦЫ. Ни одного из этих трёх фактов в
 * `visits` нет и быть не может: «подтверждено» живёт в горизонте sync_peers,
 * «данные на HH:MM» — в возрасте последнего блоба, «кто первый» — это правило,
 * а не колонка. Считать их в браузере значило бы завести вторую реализацию
 * каждого — ровно то, из-за чего появился slot-engine.js.
 *
 * ПОЧЕМУ ВМЕСТЕ С ОКНАМИ, А НЕ ОТДЕЛЬНЫМ ВЫЗОВОМ. По той же причине, по
 * которой окна отдаются пачкой: сетка перерисовывается на каждую смену дня,
 * шага, периода и после каждой записи, и второй запрос на ту же перерисовку —
 * это второй повод ей отстать от первого.
 */
function crossContext(db, { fromMs, toMs }) {
  const buildings = networkBuildings(db);
  const mine = selfLetter(db);
  const asOf = new Map(buildings.map((b) => [b.letter, b.as_of]));

  // Границы с запасом в сутки, точное попадание — в миллисекундах: в базе
  // лежат обе формы ISO ('…:00Z' и '…:00.000Z'), и сравнение строк на границе
  // суток зависело бы от того, кто написал строку (та же оговорка, что в
  // loadBusy).
  const pad = 24 * 3600 * 1000;
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT v.id, v.uid, v.doctor_id, v.visit_date, v.duration_minutes, v.status,
             v.sync_origin, v.cross_branch, v.cross_branch_seq, v.booked_at, v.created_at,
             u.branch_id AS doctor_branch_id
        FROM visits v
        LEFT JOIN users u ON u.id = v.doctor_id
       WHERE v.visit_date >= ? AND v.visit_date < ?
       -- ORDER BY НЕ КОСМЕТИКА. Ниже по этим строкам считается вердикт спора
       -- за слот, и он обязан зависеть только от МНОЖЕСТВА записей. Без явного
       -- порядка SQLite вправе вернуть их как угодно — а у двух зданий «как
       -- угодно» разное. resolveCollisions пересортирует список своим ключом,
       -- этот порядок — второй замок на той же двери: одинаковый ответ базы на
       -- одинаковый вопрос стоит дёшево и избавляет от «у меня не
       -- воспроизводится».
       ORDER BY v.visit_date, v.uid, v.id
    `).all(new Date(fromMs - pad).toISOString(), new Date(toMs + pad).toISOString());
  } catch (e) {
    // База без миграции 100 — сетка обязана рисоваться и без межфилиальных
    // подписей, а не падать целиком.
    console.warn('[calendar] could not read the cross-branch context:', e && e.message);
    return { self: mine, buildings, visits: {} };
  }

  // Буква здания по id — с памяткой: строк за неделю бывают сотни, а зданий у
  // клиники два-три, и спрашивать базу на каждую строку означало бы сотни
  // запросов на одну перерисовку сетки.
  const letterMemo = new Map();
  const letterCached = (id) => {
    if (!id) return '';
    if (!letterMemo.has(id)) letterMemo.set(id, letterOfBranch(db, id) || '');
    return letterMemo.get(id);
  };

  const live = [];
  for (const r of rows) {
    const startMs = Date.parse(r.visit_date);
    if (Number.isNaN(startMs)) continue;
    const dur = Math.max(1, Number(r.duration_minutes) || DEFAULT_DURATION_MIN);
    const endMs = startMs + dur * 60000;
    if (endMs <= fromMs || startMs >= toMs) continue;
    const home = (r.sync_origin ? String(r.sync_origin).trim().toUpperCase() : mine) || '';
    // ЗДАНИЕ ПРИЁМА — не то же самое, что здание автора: запись, сделанную
    // здесь в чужой филиал, ведёт ТОТ филиал. Приписка врача сильнее всего
    // (она и решала, куда записывать), затем наша пометка cross_branch, затем
    // автор строки.
    const building = letterCached(r.doctor_branch_id)
      || (r.cross_branch ? String(r.cross_branch).trim().toUpperCase() : '')
      || home;
    live.push({
      id: r.id, uid: r.uid || '', doctor_id: r.doctor_id, startMs, endMs,
      status: r.status, home, building,
      booked_at: r.booked_at || '',
      // Когда мы начали ждать квитанцию. booked_at — момент записи, и он же
      // начало ожидания; у строк старше миграции 100 его нет, и тогда честнее
      // всего created_at: строку завели тогда же.
      since: r.booked_at || r.created_at || '',
      foreign: r.sync_origin != null,
      cross: r.cross_branch ? String(r.cross_branch).trim().toUpperCase() : null,
      cross_seq: Number(r.cross_branch_seq) || 0,
    });
  }

  // Столкновения считаются ТОЛЬКО по времязанимающим статусам — по тем же
  // трём, что и запрет двойной записи: отменённая запись ни с кем не спорит.
  const collisions = resolveCollisions(live.filter((r) => BUSY_STATUSES.includes(r.status)));

  const nowMs = Date.now();
  const visits = {};
  for (const r of live) {
    const confirming = !!(r.cross && !confirmedBy(db, r.cross, r.cross_seq));
    const collision = collisions.get(r.id) || null;
    // ЧУЖАЯ ЗАПИСЬ БЕЗ ВРАЧА — самостоятельный повод попасть в этот ответ.
    // Разбор — у UNASSIGNED_FOREIGN ниже; коротко: она не занимает ничьего
    // времени и поэтому обязана быть хотя бы НАЗВАНА.
    const unassigned = !!(r.foreign && !r.doctor_id && BUSY_STATUSES.includes(r.status));
    // Карточка своего здания, никем не оспоренная и никого не ждущая, в этом
    // ответе не нужна: экран рисует её как рисовал.
    if (!r.foreign && !confirming && !collision && (!r.building || r.building === mine)) continue;
    // ВОЗРАСТ ОЖИДАНИЯ. Без него «подтверждается» на записи часовой давности и
    // на записи, висящей вторые сутки, выглядит одинаково — а это две разные
    // новости: первая нормальна, вторая означает, что канал стоит и в том
    // здании о пациенте не знают. Считает сервер, потому что это тот же ответ,
    // что и само «подтверждается»: экран не должен уметь вычислить одно без
    // другого и разойтись с ним.
    const sinceMs = confirming && r.since ? Date.parse(r.since) : NaN;
    const waitingMin = Number.isFinite(sinceMs) && sinceMs <= nowMs
      ? Math.floor((nowMs - sinceMs) / 60000) : null;
    visits[r.id] = {
      building: r.building || null,
      home: r.home || null,
      foreign: r.foreign,
      // Возраст картинки — только у ПРИЕХАВШЕЙ записи. У своей, даже сделанной
      // в чужое здание, данные наши и всегда свежие; про неё говорится другое —
      // подтверждена или нет.
      as_of: r.foreign ? (asOf.get(r.home) || null) : null,
      confirming,
      confirming_minutes: waitingMin,
      confirming_since: confirming ? (r.since || null) : null,
      // Порог перешёл — это уже не «идёт обмен», а «что-то не так», и слово на
      // экране меняется вместе с этим флагом.
      confirming_stale: !!(confirming && waitingMin != null && waitingMin >= CONFIRMING_STALE_MIN),
      unassigned,
      cross: r.cross,
      collision,
    };
  }
  return { self: mine, buildings, visits, stale_after_minutes: CONFIRMING_STALE_MIN };
}

// ═══════════════════════════════════════════════════════════════════════════
// calendar_slots — что свободно
// ═══════════════════════════════════════════════════════════════════════════

/**
 * args: { doctor_id? , room_id?, date:'YYYY-MM-DD', service_id?,
 *         duration_minutes?, step_minutes?, exclude_visit_id?,
 *         consultation_type_id?,   // DOCTOR_PROFILE_V1
 *         extra_busy?: [{from:'ЧЧ:ММ', to:'ЧЧ:ММ'}] }   // SLOT_PACK_EXTRA_BUSY_V1
 *
 * Возвращает окно дня, свободные начала и занятое — всё в местном настенном
 * времени ('09:30') плюс ISO для тех, кто будет записывать.
 *
 * SLOT_PACK_V1 (3.23.0) — БЕЗ step_minutes начала ВПЛОТНУЮ (packedStarts):
 * конец записи, дальше шагом длительности услуги; сегодня первое — «сейчас»
 * вверх до 5 минут (min_start в ответе — экран упаковывает по нему же).
 * С явным step_minutes — прежняя сетка от начала приёма: её просит партнёрский
 * API (шаг 15, crm-api-booking.js) — опубликованный договор не меняется.
 * extra_busy — время ещё не сохранённых строк той же сметы: в базе их нет, а
 * вторая новая услуга к тому же врачу обязана встать сразу за первой. В
 * список чужих записей (busy) они не попадают — это не записи.
 */
// PUBLIC_API_V1 — internal.excludeHoldId: только для вызова изнутри сервера
// (ensure_visit при подтверждении онлайн-записи). Маршрут /api/rpc зовёт
// обработчик тремя аргументами, поэтому из браузера чужое удержание не снять.
export function calendarSlots(db, args, user, internal = {}) {
  requireRole(user, BOOK_ROLES);
  const a = args || {};
  const doctorId = optId(a.doctor_id, 'doctor_id');
  const roomId = optId(a.room_id, 'room_id');
  if (!doctorId && !roomId) throw new RpcError('Выберите врача или кабинет.', 400);
  if (doctorId && roomId) throw new RpcError('Выберите что-то одно: врача или кабинет.', 400);

  const dayIso = String(a.date || '').slice(0, 10);
  const midnight = localMidnight(dayIso);
  const dayStartMs = midnight.getTime();
  const dayEndMs = dayStartMs + 24 * 3600 * 1000;

  const doctor = doctorId
    ? db.prepare('SELECT id, full_name, working_hours, branch_id, scheduling_mode FROM users WHERE id = ?').get(doctorId)
    : null;
  if (doctorId && !doctor) throw new RpcError('Врач не найден.', 400);
  const room = roomId
    ? db.prepare('SELECT id, name, code, working_hours FROM rooms WHERE id = ?').get(roomId)
    : null;
  if (roomId && !room) throw new RpcError('Кабинет не найден.', 400);

  const serviceId = optId(a.service_id, 'service_id');
  const consultationTypeId = optId(a.consultation_type_id, 'consultation_type_id');   // DOCTOR_PROFILE_V1
  const durationMin = resolveDuration(db, { serviceId, consultationTypeId, explicit: a.duration_minutes });
  // SLOT_PACK_V1 — явный шаг = сетка; без шага — вплотную.
  const gridStep = a.step_minutes ? Math.max(5, Math.round(Number(a.step_minutes))) : null;
  const stepMin = gridStep || durationMin;
  const excludeVisitId = optId(a.exclude_visit_id, 'exclude_visit_id');

  const { win, absence } = resourceDay(db, { doctor, room, dayIso });   // STAFF_HOURS_V1 — и отсутствие врача
  const busy = loadBusy(db, { doctorId, roomId, fromMs: dayStartMs, toMs: dayEndMs, excludeVisitId,
    excludeHoldId: (internal && internal.excludeHoldId) || null });   // PUBLIC_API_V1

  // Занятое переводится в минуты дня СМЕЩЕНИЕМ ОТ ПОЛУНОЧИ, а не часами начала:
  // приём, начавшийся вчера в 23:40 и кончающийся сегодня в 00:10, обязан
  // занять первые десять минут суток, а не 1420-ю минуту.
  // SLOT_PACK_V1 (ревью H1) — начало занятого ВНИЗ до минуты, конец ВВЕРХ: приход
  // «сейчас» в 10:07:20 занимает врача до 10:37:20, и 10:37 предлагать нельзя —
  // calendar_book (в миллисекундах) его откажет. Прежнее округление отдавало 10:37.
  const clampMin = (ms, up = false) => Math.max(0, Math.min(24 * 60, (up ? Math.ceil : Math.floor)((ms - dayStartMs) / 60000)));
  const busyMinutes = busy.map((b) => ({ from: clampMin(b.startMs), to: clampMin(b.endMs, true) }))
    .filter((b) => b.to > b.from);

  // «Сейчас» отсекает прошедшие слоты только СЕГОДНЯ: вчерашний день читают,
  // чтобы посмотреть, что было, а не чтобы записать.
  const now = Date.now();
  const isToday = now >= dayStartMs && now < dayEndMs;
  const minStartMin = isToday ? minutesOfLocal(now) : null;
  // SLOT_PACK_V1 — у упаковки первое начало сегодня — «сейчас» ВВЕРХ до 5 минут.
  const packMin = isToday ? packMinStart(now) : null;

  // SLOT_PACK_EXTRA_BUSY_V1 — несохранённые строки той же сметы. Мусор не
  // ломает ответ и ничего не занимает (экран шлёт только то, что сам поставил).
  const extraBusy = (Array.isArray(a.extra_busy) ? a.extra_busy : []).slice(0, 100)
    .map((b) => ({ from: parseHhmm(b && b.from), to: b && b.to === '24:00' ? 24 * 60 : parseHhmm(b && b.to) }))
    .filter((b) => b.from != null && b.to != null && b.to > b.from);
  const taken = extraBusy.length ? busyMinutes.concat(extraBusy) : busyMinutes;

  const segments = windowSegments(win);
  const starts = gridStep
    ? slotStarts({ segments, busy: taken, durationMin, stepMin, minStartMin })
    : packedStarts({ segments, busy: taken, durationMin, minStartMin: packMin });

  // ВРЕМЯ ПОД ВОПРОСОМ (UNASSIGNED_FOREIGN). Слоты остаются свободными — в том
  // здании это, скорее всего, другой врач, — но названы: спрашивающий обязан
  // узнать о приехавшем пациенте без врача ДО того, как посадит туда своего.
  const mine = selfLetter(db);
  const far = doctor ? letterOfBranch(db, doctor.branch_id) : null;
  const atRisk = far && mine && far !== mine
    ? unassignedForeign(db, { letter: far, fromMs: dayStartMs, toMs: dayEndMs })
    : [];

  return {
    date: dayIso,
    resource: doctor
      ? { kind: 'doctor', id: doctor.id, name: doctor.full_name || '', scheduling_mode: doctor.scheduling_mode || '' }
      : { kind: 'room', id: room.id, name: room.name || '', code: room.code || '' },
    duration_minutes: durationMin,
    step_minutes: stepMin,
    packed: !gridStep,   // SLOT_PACK_V1 — начала вплотную (false — сетка по явному шагу)
    // SLOT_PACK_V1 — первое допустимое начало сегодня ('24:00' — сегодня уже ничего), null — не сегодня.
    min_start: packMin == null ? null : (packMin >= 24 * 60 ? '24:00' : formatHhmm(packMin)),
    // STAFF_HOURS_V1 — та же форма, что у calendar_windows (windowView): затенение календаря и
    // окно мастера записи обязаны совпадать; закрытый день — null, как раньше.
    window: win ? windowView(win, absence) : null,
    // STAFF_HOURS_V1 — врач в отпуске / на больничном / в выходной по исключению: экран называет
    // причину вместо «нет свободного времени». Ключ есть только у отсутствия.
    ...(absence ? { absence } : {}),
    slots: starts.map((t) => ({
      start: formatHhmm(t),
      end: hhmmEnd(t + durationMin),   // STAFF_HOURS_V1 (ревью) — слот до конца суток кончается в '24:00'
      start_iso: new Date(dayStartMs + t * 60000).toISOString(),
    })),
    busy: busy.map((b) => ({
      visit_id: b.visit_id,
      // SLOT_PACK_V1 (ревью L6) — минуты ЭТОГО дня (вниз/вверх, зажатые сутками): по
      // ним экран пакует заново; ЧЧ:ММ приёма через полночь читалось бы «23:40–00:10».
      from_min: clampMin(b.startMs),
      to_min: clampMin(b.endMs, true),
      from: formatHhmm(minutesOfLocal(b.startMs)),
      // SLOT_PACK_V1 (ревью H1) — конец вверх до минуты (начало с секундами кончается с ними же).
      to: formatHhmm(minutesOfLocal(b.startMs) + b.durationMin + (b.startMs % 60000 ? 1 : 0)),
      duration_minutes: b.durationMin,
      status: b.status,
      patient_id: b.patient_id,
      patient_name: b.patient_name,
      // PUBLIC_API_V1 — удержанное онлайн-записью: чьё (подключение) и до какого мгновения.
      ...(b.hold_id ? { hold_id: b.hold_id, held_for: b.held_for, held_until: b.held_until } : {}),
      // SLOT_BUSY_LINES_V1 — время держит строка визита (visit_id — визит пациента у другого
      // врача): экран не предлагает её «отменить запись» — так отменился бы весь визит.
      ...(b.line_ids ? { visit_service_ids: b.line_ids } : {}),
    })),
    at_risk: atRisk.map((b) => ({
      visit_id: b.visit_id,
      from: formatHhmm(minutesOfLocal(b.startMs)),
      to: formatHhmm(minutesOfLocal(b.startMs) + b.durationMin),
      building: b.building,
    })),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// calendar_windows — рабочие окна пачкой
// ═══════════════════════════════════════════════════════════════════════════

/**
 * args: { doctor_ids?: number[], room_ids?: number[], date:'YYYY-MM-DD', days?: 1..14 }
 *
 * ЗАЧЕМ ОТДЕЛЬНЫЙ ОБРАБОТЧИК, А НЕ N ВЫЗОВОВ calendar_slots. Сетка календаря
 * затеняет нерабочие часы у КАЖДОЙ показанной дорожки: шесть врачей на неделю —
 * это 42 клетки «ресурс × день». Спрашивать их по одной значило бы 42 запроса
 * на каждую перерисовку; считать их в браузере значило бы завести ЧЕТВЁРТУЮ
 * реализацию правила о рабочем дне — ровно то, из-за чего этот движок и
 * появился (см. шапку slot-engine.js). Поэтому окна отдаются пачкой, одним
 * ответом, и экран не знает о графиках, обедах и часах клиники ничего.
 *
 * Возвращает { days: ['YYYY-MM-DD', …], windows: { 'doctor:7': { '2026-09-07':
 * {from:'09:00',to:'18:00',breaks:[…]} | null } } }. null = ресурс в этот день
 * не принимает.
 *
 * STAFF_HOURS_V1 — врач в отпуске / на больничном / в выходной по исключению:
 * { closed: true, absence, from: '00:00', to: '00:00', breaks: [] } (весь день
 * нерабочий, причина названа); утро ночной смены в такой день — обычное окно с
 * absence. Конец ночной смены в свою дату — '24:00'.
 */
export function calendarWindows(db, args, user) {
  requireRole(user, BOOK_ROLES);
  const a = args || {};
  const ids = (x, name) => (Array.isArray(x) ? x : []).map((v) => optId(v, name)).filter(Boolean);
  const doctorIds = ids(a.doctor_ids, 'doctor_ids');
  const roomIds = ids(a.room_ids, 'room_ids');
  // CROSS_BRANCH_CALENDAR_V1 — СПИСОК ЗДАНИЙ ОТДАЁТСЯ ДАЖЕ НА ПУСТОЙ ЗАПРОС.
  // Экран строит переключатель филиалов ДО того, как что-нибудь выбрано, и
  // отказ «выберите ресурсы» оставил бы его без переключателя навсегда.
  if (doctorIds.length + roomIds.length === 0) {
    return {
      days: [], windows: {},
      // Порог тот же и в пустом ответе: экран строит переключатель зданий до
      // всякого выбора, и правило не должно приезжать половиной.
      cross: {
        self: selfLetter(db), buildings: networkBuildings(db), visits: {},
        stale_after_minutes: CONFIRMING_STALE_MIN,
      },
      busy_lines: {},   // SLOT_BUSY_LINES_V1
    };
  }
  if (doctorIds.length + roomIds.length > 200) throw new RpcError('Слишком много врачей и кабинетов за один запрос.', 400);

  const days = Math.min(14, Math.max(1, Math.round(Number(a.days) || 1)));
  const first = localMidnight(String(a.date || '').slice(0, 10));
  const dayIsos = Array.from({ length: days }, (_, i) =>
    localDayIso(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i).getTime()));

  const doctors = doctorIds.length
    ? db.prepare(`SELECT id, working_hours, branch_id FROM users WHERE id IN (${doctorIds.map(() => '?').join(',')})`).all(...doctorIds)
    : [];
  const rooms = roomIds.length
    ? db.prepare(`SELECT id, working_hours FROM rooms WHERE id IN (${roomIds.map(() => '?').join(',')})`).all(...roomIds)
    : [];

  const out = {};
  const put = (key, res, isDoctor) => {
    const byDay = {};
    for (const dayIso of dayIsos) {
      // STAFF_HOURS_V1 — у отсутствующего врача день несёт absence (windowView): сетка
      // подписывает колонку «Отпуск» / «Больничный» / «Выходной».
      const { win, absence } = resourceDay(db, { doctor: isDoctor ? res : null, room: isDoctor ? null : res, dayIso });
      byDay[dayIso] = windowView(win, absence);
    }
    out[key] = byDay;
  };
  for (const d of doctors) put('doctor:' + d.id, d, true);
  for (const r of rooms) put('room:' + r.id, r, false);

  // Тот же диапазон, что и у сетки: с местной полуночи первого дня по местную
  // полуночь дня, следующего за последним.
  const fromMs = first.getTime();
  const last = localMidnight(dayIsos[dayIsos.length - 1]);
  const toMs = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1).getTime();
  // SLOT_BUSY_LINES_V1 — строки визитов, держащие время врачей сетки (loadLineBusy): визит
  // пациента стоит в колонке своего врача, а 15:00 врача Б, взятое его строкой, сетка
  // обязана показать занятым в колонке врача Б. Ключ — как у windows: 'doctor:<id>'.
  // Тем же правилом и тем же запросом, что занятость calendar_slots, — одним на всю сетку.
  const busyLines = {};
  for (const g of loadLineBusy(db, { doctorIds: doctors.map((d) => d.id), fromMs, toMs })) {
    const key = 'doctor:' + g.doctor_id;
    (busyLines[key] || (busyLines[key] = [])).push(lineBusyView(g));
  }
  return { days: dayIsos, windows: out, cross: crossContext(db, { fromMs, toMs }), busy_lines: busyLines };
}

// ═══════════════════════════════════════════════════════════════════════════
// calendar_book — записать, перенести, растянуть
// ═══════════════════════════════════════════════════════════════════════════

/** Текст отказа. Русский — как у остальных отказов RPC этого проекта. */
function conflictError(doctorName, conflict) {
  const from = formatHhmm(minutesOfLocal(conflict.startMs));
  const to = formatHhmm(minutesOfLocal(conflict.startMs) + conflict.durationMin);
  const params = { doctor: doctorName || '—', from, to };
  // i18n-exempt: сообщение сервера; экран переводит его по коду slot_taken
  // (шаблон в словаре, подстановка после перевода — см. rpcErrorTemplate).
  const message = `Это время занято: у врача ${params.doctor} уже есть приём ${from}–${to}. Выберите другое время.`;
  return new RpcError(message, 409, 'slot_taken', params);
}

// REPEAT_VISIT_V1 (2026-11-02) — ВИДЫ ВИЗИТА, которые знает окно визита
// (visit-modal.js «Visit type»). По умолчанию — 'first', как в миграции 003.
export const VISIT_KINDS = Object.freeze(['first', 'repeat', 'follow_up', 'secondary']);

// REPEAT_VISIT_V1 — у пациента в этот день уже есть визит. Запись с видом
// визита или строкой (повторный визит из кабинета врача) — ТОЛЬКО новый
// визит: ни перенос пустой записи под себя, ни «добавить в этот визит» —
// окно обязано сказать «записан» лишь тогда, когда время действительно занято.
function revisitDayTaken(db, dayVisit) {
  const doc = dayVisit.doctor_id ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(dayVisit.doctor_id) : null;
  const params = {
    visit_id: dayVisit.id,
    start: formatHhmm(minutesOfLocal(Date.parse(dayVisit.visit_date))),
    doctor: (doc && doc.full_name) || '—',
  };
  const err = rpcT(RpcError,
    'У пациента в этот день уже есть приём в {start} у {doctor} — выберите другой день или время.', params, 409);
  err.code = 'revisit_day_taken';
  return err;
}

// ═══════════════════════════════════════════════════════════════════════════
// CRM_JOIN_NOT_MOVE_V1 · JOIN_EXTENDS_BOOKING_V1 (3.23.0) — УСЛУГА В ЗАПИСЬ
// ═══════════════════════════════════════════════════════════════════════════
//
// Новая услуга к врачу, к которому пациент уже записан, на ТО ЖЕ время записи —
// это присоединение к записи, а не перенос: запись не двигается (решение
// владельца 2026-11-10). Узнают его обе двери — ensure_visit (rpc/visits.js:
// карточка CRM, мастер визита) и calendar_book (калькулятор, «Записать» в
// календаре), — одним правилом отсюда.

/**
 * Та же запись: визит того же врача на ту же минуту, ещё до прихода, и это
 * ЗАПИСЬ — время ему ставил calendar_book (booked_at, CROSS_BRANCH_CALENDAR_V1:
 * его пишет только запись). Визит дня без времени (ensure_visit без book: «на
 * дату», 09:00Z и 30 минут по умолчанию таблицы) записью не считается — запись
 * на его час остаётся обычным переносом.
 */
export function isSameBooking(visit, doctorId, startMs) {
  if (!visit || !['scheduled', 'confirmed'].includes(visit.status)) return false;
  if (!String(visit.booked_at || '').trim()) return false;
  if (!doctorId || Number(visit.doctor_id) !== Number(doctorId)) return false;
  const vMs = Date.parse(visit.visit_date);
  return Number.isFinite(vMs) && Math.floor(vMs / 60000) === Math.floor(Number(startMs) / 60000);
}

/**
 * JOIN_EXTENDS_BOOKING_V1 (ревью M2) — ДЛИНА ЗАПИСИ ПОСЛЕ ПРИСОЕДИНЕНИЯ — ИЗ ЕЁ СТРОК.
 *
 * Цель — сумма длительностей услуг этого врача в записи (строки визита того же
 * врача на время записи или без своего времени) вместе с присоединяемыми; те, что
 * уже в записи, второй раз не считаются. Так повтор, сбой сети, перещёлкнутый
 * выбор или замена услуги в карточке запись не растят (прежде каждый вызов
 * прибавлял свою длительность: 30 → 60 → 90). Запись короче цели удлиняется, если
 * время за ней свободно (внутри приёма врача, ни с кем не пересекается — правило
 * экрана, shared/slot-pack.js dayStartFits); длиннее — не укорачивается.
 * Не помещается — запись своей длины, а ответ называет ends (когда закончился бы
 * приём), next (следующая запись) или until (конец приёма врача). Удлиняет
 * calendarBook — та же дверь, что растягивает запись в календаре.
 *
 * @param {Array<{serviceId?:number|null, consultationTypeId?:number|null, minutes?:number}>} requested
 *   присоединяемые услуги; { minutes } — услуга без кода (длительность как есть)
 * @returns {Promise<{extended:boolean, ends:string, next:string|null, until:string|null, visit?:object}>}
 */
export async function extendBookingForJoin(db, user, visit, requested = [], deps = {}) {
  const startMs = Date.parse(visit.visit_date);
  const curMin = Math.max(5, Number(visit.duration_minutes) || DEFAULT_DURATION_MIN);
  const startMin = minutesOfLocal(startMs);
  const endMin = startMin + curMin;
  const keyOf = (x) => (x.serviceId ? 's' + x.serviceId : x.consultationTypeId ? 'c' + x.consultationTypeId : null);
  const minutesOf = (x) => (x.minutes ? Math.max(1, Math.round(x.minutes))
    : resolveDuration(db, { serviceId: x.serviceId || null, consultationTypeId: x.consultationTypeId || null }));
  const startMinute = Math.floor(startMs / 60000);
  let lines = [];
  try {
    lines = db.prepare(`SELECT service_id, consultation_type_id, scheduled_at FROM visit_services
                         WHERE visit_id = ? AND doctor_id = ? AND status <> 'cancelled' AND clinic_item_id IS NULL`)
      .all(visit.id, visit.doctor_id)
      .filter((l) => !l.scheduled_at || Math.floor(Date.parse(l.scheduled_at) / 60000) === startMinute)
      .map((l) => ({ serviceId: l.service_id || null, consultationTypeId: l.service_id ? null : (l.consultation_type_id || null) }));
  } catch { lines = []; }
  const seen = new Set();
  let target = 0;
  for (const x of [...lines, ...(requested || [])]) {
    const k = keyOf(x);
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    if (!k && !x.minutes) continue;
    target += minutesOf(x);
  }
  const want = Math.max(curMin, target);
  const add = want - curMin;
  const out = { extended: false, ends: formatHhmm(startMin + want), next: null, until: null };
  if (!add || !visit.doctor_id) return out;
  const day = calendarSlots(db, {
    doctor_id: visit.doctor_id, date: localDayIso(startMs), duration_minutes: add, exclude_visit_id: visit.id,
  }, user);
  if (endMin + add <= 24 * 60 && dayStartFits(day, add, endMin)) {
    try {
      const bk = await calendarBook(db, { visit_id: visit.id, start: visit.visit_date, duration_minutes: want }, user, deps);
      return { ...out, extended: true, visit: bk.visit };
    } catch {
      return out;   // время заняли в ту же секунду — запись остаётся своей длины
    }
  }
  const next = (day.busy || []).map((x) => (Number.isFinite(x.from_min) ? x.from_min : parseHhmm(x.from)))
    .filter((m) => m != null && m >= endMin && m < endMin + add).sort((x, y) => x - y)[0];
  if (next != null) return { ...out, next: formatHhmm(next) };
  // Конец приёма (или начало перерыва), в который упёрлось продолжение записи.
  const frame = dayFrame(day);
  const seg = ((frame && frame.segments) || []).find((g) => g.from <= endMin && endMin < g.to);
  return { ...out, until: formatHhmm(seg ? seg.to : endMin) };
}

// ─── BOOKING_CANCEL_GUARD_V1 (2026-11-17) — ОТМЕНА ЗАПИСИ, А НЕ ПРИЁМА ──────
//
// Отмена визита — calendar_book со status 'cancelled' — пропускала любой визит.
// «Бронирование» рисует корзину у строки «Записан»/«Подтверждён» и само не
// обновляется; пока экран стоял, пациент пришёл и заплатил, и корзина отменяла
// оплаченный приём (ревью, проба P3: визит «Отменён», счёт «Оплачен» 100 000).
// Той же дверью отменяют календарь «Записи» и окно визита, поэтому правило
// живёт здесь, а не в экране.
//
// Отменить можно только визит без работы и без денег. Отказ — 409, код
// cancel_refused (params.reason), слова для экрана — если
//   • строка визита ушла дальше сметы — в очереди, в работе, выполнена — или это
//     выданный товар; отменённая строка работой не считается;
//   • по счёту визита есть оплата (в т. ч. частичная) — сначала возврат в кассе;
//   • счёт в долг;
//   • выставлен неоплаченный счёт. РЕШЕНИЕ: отказ, сначала касса отменяет счёт
//     («Отменить счёт», void_invoice — неначатые услуги уходят вместе с ним).
//     Иначе визит «Отменён», а живой счёт висел бы в кассе к оплате.
// Отменённый кассой или полностью возвращённый счёт (void / refunded без денег)
// отмену не держит. Как хранятся прежние отмены — не меняется.
// RELEASE_SELECT_V1 (ревью, решение владельца) — отказа «пациент пришёл» больше
// нет: пациент пришёл и ушёл, ничего не сделано (все строки в смете или
// отменены), денег и долга нет — визит отменяется. Пришёл, а работа, деньги,
// долг или живой счёт есть — отказ по ним, как у записи до прихода.
const CANCEL_FREE_LINE = ['added', 'cancelled'];
function cancelRefusal(db, visit) {
  const worked = db.prepare(`SELECT 1 FROM visit_services
      WHERE visit_id = ? AND (status NOT IN (${CANCEL_FREE_LINE.map(() => '?').join(',')}) OR clinic_item_id IS NOT NULL)
      LIMIT 1`).get(visit.id, ...CANCEL_FREE_LINE);
  if (worked) {
    return new RpcError('По записи уже идёт работа — отменить её нельзя.', 409, 'cancel_refused', { reason: 'work' });
  }
  // Счёт визита — по visit_id и по строкам визита, попавшим в счёт.
  const invoices = db.prepare(`SELECT status, paid_amount FROM invoices
      WHERE visit_id = ?
         OR id IN (SELECT ii.invoice_id FROM invoice_items ii
                     JOIN visit_services vs ON vs.invoice_item_id = ii.id WHERE vs.visit_id = ?)`).all(visit.id, visit.id);
  if (invoices.some((i) => Number(i.paid_amount) > 0.005)) {
    return new RpcError('По записи есть оплата — отменить её нельзя. Сначала оформите возврат в кассе.', 409, 'cancel_refused', { reason: 'paid' });
  }
  const live = invoices.filter((i) => i.status !== 'void' && i.status !== 'refunded');
  if (live.some((i) => i.status === 'debt')) {
    return new RpcError('Счёт по записи в долг — отменить её нельзя. Сначала решите счёт в кассе.', 409, 'cancel_refused', { reason: 'debt' });
  }
  if (live.length) {
    return new RpcError('По записи выставлен счёт. Сначала отмените счёт в кассе, затем запись.', 409, 'cancel_refused', { reason: 'invoice' });
  }
  return null;
}

/**
 * args:
 *   { visit_id?, patient_id?, doctor_id?, room_id?, service_id?, branch_id?,
 *     start, duration_minutes?, status?, notes?,
 *     emergency?, emergency_reason?,
 *     consultation_type_id? }   // DOCTOR_PROFILE_V1
 *
 * Без visit_id — создаёт запись (нужен patient_id). С visit_id — переносит
 * и/или растягивает существующую: то же действие, та же проверка, тот же отказ.
 *
 * Возвращает { visit, created, emergency, cross_branch? }.
 *
 * cross_branch есть ТОЛЬКО у записи в чужое здание:
 *   { letter, name, published, reason, confirmed:false } — и `published: false`
 * означает «запись создана, слот держим здесь, но там о ней ещё не знают».
 * Экран обязан сказать это оператору словами (см. шапку файла).
 *
 * АСИНХРОННАЯ, и только из-за этого: запись в чужое здание выкладывается на
 * канал немедленно, и результат выгрузки — часть ответа, а не запись в логе,
 * которую никто не прочтёт. Запись в своё здание не ждёт ничего.
 *
 * deps — шов для тестов: publishImpl подменяет выгрузку, dataDir — папку
 * установки, onVisitLinesAdded — сверку карточки CRM после новой строки
 * (REPEAT_VISIT_V1, ревью). В бою всё берётся само (index.js зовёт вызов тремя
 * аргументами).
 */
export async function calendarBook(db, args, user, deps = {}) {
  requireRole(user, BOOK_ROLES);
  const a = args || {};

  const visitId = optId(a.visit_id, 'visit_id');
  const existing = visitId ? db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId) : null;
  if (visitId && !existing) throw new RpcError('Запись не найдена.', 400);

  const startMs = parseStart(a.start);
  const dayIso = localDayIso(startMs);

  // Врач/кабинет: не переданы — остаются прежними (перетаскивание по времени
  // внутри одной дорожки не должно требовать пересылки всей карточки).
  const doctorId = a.doctor_id === undefined && existing ? existing.doctor_id : optId(a.doctor_id, 'doctor_id');
  const roomId = a.room_id === undefined && existing ? existing.room_id : optId(a.room_id, 'room_id');
  const serviceId = a.service_id === undefined && existing ? existing.service_id : optId(a.service_id, 'service_id');

  if (doctorId && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(doctorId)) {
    throw new RpcError('Врач не найден.', 400);
  }
  if (roomId && !db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(roomId)) {
    throw new RpcError('Кабинет не найден.', 400);
  }
  if (serviceId && !db.prepare('SELECT 1 FROM services WHERE id = ?').get(serviceId)) {
    throw new RpcError('Услуга не найдена.', 400);
  }

  const consultationTypeId = optId(a.consultation_type_id, 'consultation_type_id');   // DOCTOR_PROFILE_V1
  const durationMin = a.duration_minutes === undefined && existing
    ? Math.max(5, Number(existing.duration_minutes) || DEFAULT_DURATION_MIN)
    : resolveDuration(db, { serviceId, consultationTypeId, explicit: a.duration_minutes });

  const patientId = existing ? existing.patient_id : optId(a.patient_id, 'patient_id');
  if (!existing) {
    if (!patientId) throw new RpcError('Не выбран пациент.', 400);
    if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(patientId)) {
      throw new RpcError('Пациент не найден.', 400);
    }
  }

  const status = typeof a.status === 'string' && a.status
    ? a.status
    : (existing ? existing.status : 'scheduled');

  // BOOKING_CANCEL_GUARD_V1 — отменяется запись, а не приём (cancelRefusal выше).
  // Уже отменённую запись повторно отменить можно: ничего не меняется.
  if (existing && status === 'cancelled' && existing.status !== 'cancelled') {
    const refusal = cancelRefusal(db, existing);
    if (refusal) throw refusal;
  }

  // (V3120_FIX: проверка поднята выше правила визита дня — отказ по
  // источнику не должен теряться за переносом.)
  // LIVE_AUDIT_FIX_V1 (A6) — источник направления НОВОЙ записи. Каталог записи
  // спрашивает «кто направил», а calendar_book его не принимал: выбор молча
  // терялся (строке услуги его тоже не написать — колонки там нет). Ставится
  // только при создании, как у ensure_visit; у существующей записи источник
  // правит вкладка «Детали» (visit_set_referral_source).
  // REFERRAL_LINE_V1 · DOCTOR_REFERRAL_DESK_V1 (ревью полировки L-1) — как у ensure_visit: источник
  // визита называют только стойка и колл-центр (canNameVisitSource); от врача, главного врача и
  // медсестры присланное не читается — направление врача платится строке (lineReferralStamp ниже).
  const referralSourceId = existing || !canNameVisitSource(user) ? null : optId(a.referral_source_id, 'referral_source_id');
  if (referralSourceId && !db.prepare('SELECT 1 FROM referral_sources WHERE id = ?').get(referralSourceId)) {
    throw new RpcError('Источник направления не найден.', 400);   // FINAL_ROLES_SYNC_FIX_V1 (M5) — по-русски
  }

  // ─── REPEAT_VISIT_V1 — ВИД ВИЗИТА И СТРОКА ЗАПИСИ ОДНИМ ВЫЗОВОМ ─────────────
  //
  // «Повторный визит» кабинета врача писал визит тремя запросами браузера:
  // calendar_book (всегда 'first'), правка visit_kind и вставка строки
  // консультации без времени (и только если у врача есть виды приёма). Обрыв
  // между ними оставлял «первичный» визит без услуги. Теперь calendar_book
  // принимает visit_kind и line ({ consultation_type_id } | { service_id }) и
  // пишет визит и строку в ОДНОЙ транзакции (insertBookingLine — та же дверь,
  // что у записи колл-центра: цена — по дню ВИЗИТА, строка 'added' в смете,
  // scheduled_at = начало приёма, врач строки — врач записи).
  const kindArg = a.visit_kind == null || a.visit_kind === '' ? null : String(a.visit_kind);
  const lineArg = a.line == null || a.line === '' ? null : a.line;
  if (kindArg !== null && !VISIT_KINDS.includes(kindArg)) throw new RpcError('Вид визита указан неверно.', 400);
  if ((kindArg !== null || lineArg !== null) && existing) {
    throw new RpcError('Вид визита и услугу записи задают только новой записи.', 400);
  }
  let lineSpec = null;
  if (lineArg !== null) {
    if (typeof lineArg !== 'object' || Array.isArray(lineArg)) throw new RpcError('Услуга указана неверно.', 400);
    const hasService = lineArg.service_id != null && lineArg.service_id !== '';
    const sId = hasService ? Number(lineArg.service_id) : null;
    const cId = !hasService && lineArg.consultation_type_id != null && lineArg.consultation_type_id !== ''
      ? Number(lineArg.consultation_type_id) : null;
    if (hasService ? !isPosInt(sId) : !isPosInt(cId)) throw new RpcError('Услуга указана неверно.', 400);
    const refusal = bookingLineRefusal(db, { serviceId: sId, consultationTypeId: cId });
    if (refusal) throw new RpcError(refusal, 400);
    if (!doctorId) throw new RpcError('Для записи с услугой выберите врача.', 400);
    if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND (is_doctor = 1 OR role = 'doctor')").get(doctorId)) {
      throw new RpcError('Врач строки не найден среди врачей клиники.', 400);
    }
    lineSpec = { serviceId: sId, consultationTypeId: cId };
  }
  const visitKind = kindArg || 'first';
  const atomic = !existing && (kindArg !== null || lineSpec !== null);

  // ─── V3120_FIX — ОДИН ПАЦИЕНТ, ОДИН ДЕНЬ, ОДИН ВИЗИТ (DAY_VISIT_V1) ─────────
  //
  // Новая запись без visit_id заводила ВТОРОЙ живой визит пациенту, у которого
  // в этот день визит уже есть (мастер каталога услуг, календарь): два визита,
  // два счёта, два талона. ensure_visit это правило держал, calendar_book — нет.
  // Теперь то же правило и те же два случая, что у ensure_visit:
  //   • визит дня ПУСТОЙ (запись до прихода, без счёта и работы) — это перенос:
  //     его время, врач и кабинет становятся новыми, строки едут с ним;
  //   • визит дня С РАБОТОЙ — отказ day_visit_busy словами: второй визит на день
  //     не заводится, услугу добавляют в этот. Экран может повторить запрос с
  //     add_to_day_visit: true — тогда ответом будет сам визит дня, без правок.
  // Отменяемые и неявочные записи (status не из BUSY_STATUSES) правило не
  // касается — они слот не держат.
  if (!existing && BUSY_STATUSES.includes(status)) {
    const dayVisit = db.prepare(`
      SELECT * FROM visits
       WHERE patient_id = ? AND ${localDate('visit_date')} = ?
         AND status NOT IN ('cancelled', 'no_show') AND sync_origin IS NULL
       ORDER BY id LIMIT 1`).get(patientId, dayIso);
    if (dayVisit) {
      if (atomic) throw revisitDayTaken(db, dayVisit);   // REPEAT_VISIT_V1 — ни переноса, ни «добавить в этот визит»
      if (a.add_to_day_visit === true || a.add_to_day_visit === 'true') {
        return { visit: dayVisit, created: false, added_to_day_visit: true, emergency: false, day: dayIso };
      }
      // V3120_FINAL (G3) — строки чужого врача в смете — это чужая запись, не «пустая».
      const bare = dayVisitMovableFor(db, dayVisit.id, a.doctor_id);
      // CRM_JOIN_NOT_MOVE_V1 — та же запись (тот же врач, то же время, до прихода):
      // калькулятор и «Записать» в календаре на время записи пациента. Не перенос —
      // визит дня как есть, а запись удлиняется на услугу (JOIN_EXTENDS_BOOKING_V1).
      if (bare && isSameBooking(dayVisit, doctorId, startMs)) {
        // ревью M2 — присоединяемая услуга по коду (повтор её не считает дважды); без кода — длительностью.
        const asked = serviceId || consultationTypeId ? [{ serviceId: serviceId || null, consultationTypeId: serviceId ? null : consultationTypeId }] : [{ minutes: durationMin }];
        const ext = await extendBookingForJoin(db, user, dayVisit, asked, deps);
        const visit = ext.visit || dayVisit;
        crmLinkVisit(db, visit.id, user, { requestId: a.crm_request_id ?? null });   // CRM_UNIFY_V1 — как у переноса ниже · CRM_BOOKING_OWN_CARD_V1
        return { visit, created: false, added_to_day_visit: true, joined: true, extended: ext.extended,
          ends: ext.ends, next: ext.next, until: ext.until, emergency: false, day: dayIso };
      }
      if (bare) {
        // Длительность — новой записи (из её услуги), а не прежней: иначе
        // пятиминутный забор, перенесённый под консультацию, так и остался бы
        // пятиминутным.
        // JOIN_EXTENDS_BOOKING_V1 (ревью M3) — перенос сохраняет полную длину записи:
        // запись, удлинённая присоединёнными услугами, при переносе не обрезается.
        const moved = await calendarBook(db, {
          ...a, visit_id: dayVisit.id, patient_id: undefined,
          duration_minutes: Math.max(durationMin, Number(dayVisit.duration_minutes) || 0),
        }, user, deps);
        // Как у ensure_visit после записи: связь с заявкой пациента
        // (crm/visit-link.js — одно правило), затем сверка.
        crmLinkVisit(db, moved.visit.id, user, { requestId: a.crm_request_id ?? null });   // CRM_UNIFY_V1 · CRM_ONE_WAY_V1 (O1) · CRM_BOOKING_OWN_CARD_V1 (F1)
        return { ...moved, moved: true };
      }
      const doc = dayVisit.doctor_id ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(dayVisit.doctor_id) : null;
      const params = {
        visit_id: dayVisit.id,
        start: formatHhmm(minutesOfLocal(Date.parse(dayVisit.visit_date))),
        doctor: (doc && doc.full_name) || '—',
      };
      // REPEAT_VISIT_V1 (поправка 2) — пустая запись к другому врачу: работы по ней нет,
      // и «по нему уже идёт работа» было бы неправдой. Свой код и свои слова; экран
      // предлагает то же «добавить в этот визит», что и при day_visit_busy.
      if (dayVisitOtherDoctor(db, dayVisit.id, a.doctor_id)) {
        const err = rpcT(RpcError,
          'У пациента в этот день уже есть запись к {doctor} в {start}. Перенесите её или выберите другой день.', params, 409);
        err.code = 'day_visit_other_doctor';
        throw err;
      }
      // i18n-exempt: сообщение сервера; экран переводит его по коду day_visit_busy.
      throw new RpcError(
        `У пациента на этот день уже есть визит (${params.start}, врач ${params.doctor}), и по нему уже идёт работа. Второй визит на день не заводится — добавьте услугу в этот визит.`,
        409, 'day_visit_busy', params,
      );
    }
  }

  // ─── STAFF_HOURS_V1 — ВРАЧ ОТСУТСТВУЕТ ────────────────────────────────────
  // Отпуск, больничный, выходной по исключению: на это время к врачу не
  // записывают — ни новой записью, ни переносом, ни возвратом отменённой
  // (экстренная запись тоже: она спорит с занятым временем, а не с отсутствием).
  // Правка уже стоящей записи БЕЗ смены врача и времени (отметка «подтвердил»,
  // «пришёл») не отказывается: записи, оказавшиеся внутри отпуска, остаются
  // регистратуре переносить (решение владельца №3, 2026-11-30), и отметить
  // пришедшего пациента она обязана мочь. Общего запрета «вне графика» здесь нет
  // и не появилось — только отсутствие.
  // Визит, заведённый этим же вызовом ensure_visit (deps.fresh), — новая запись, даже если
  // врач, время и 30 минут по умолчанию у него уже совпали с запрошенными (ревью шагов 1–10:
  // так CRM «Сохранить и записать» и мастер визита записывали на отпуск).
  if (doctorId && BUSY_STATUSES.includes(status)) {
    const takesNewTime = !existing
      || deps.fresh === true
      || Number(existing.doctor_id) !== Number(doctorId)
      || Date.parse(existing.visit_date) !== startMs
      || Math.max(5, Number(existing.duration_minutes) || DEFAULT_DURATION_MIN) !== durationMin
      || !BUSY_STATUSES.includes(existing.status);
    if (takesNewTime) {
      const refusal = absenceRefusal(db, { doctorId, startMs, durationMin });
      if (refusal) throw refusal;
    }
  }

  // ─── ПРОВЕРКА ───────────────────────────────────────────────────────────
  // Только для врача (см. шапку) и только для времязанимающих статусов:
  // перевод записи в «отменён» не обязан бороться за слот, который он же и
  // освобождает.
  const emergency = a.emergency === true || a.emergency === 'true';
  const reason = typeof a.emergency_reason === 'string' ? a.emergency_reason.trim() : '';
  let conflict = null;

  if (doctorId && BUSY_STATUSES.includes(status)) {
    const busy = loadBusy(db, {
      doctorId, roomId: null,
      fromMs: startMs, toMs: startMs + durationMin * 60000,
      excludeVisitId: visitId,
      excludeHoldId: deps.excludeHoldId || null,   // PUBLIC_API_V1 — подтверждение этой онлайн-записи (только изнутри сервера)
    });
    conflict = busy.find((b) => overlapsMs(startMs, durationMin, b.startMs, b.durationMin)) || null;
  }

  if (conflict) {
    const doctorName = (db.prepare('SELECT full_name FROM users WHERE id = ?').get(doctorId) || {}).full_name || '';
    if (!emergency) throw conflictError(doctorName, conflict);
    if (reason.length < 3) {
      throw new RpcError(
        // i18n-exempt: сообщение сервера; ключ словаря — тот же текст.
        'Экстренная запись поверх занятого времени требует причины — укажите её.',
        400, 'emergency_reason_required',
      );
    }
  }

  // Пометка экстренной записи живёт в самой записи, а не в отдельном журнале:
  // notes уезжает филиалам (SHIPPED.visits), то есть причина доедет туда же,
  // куда доедет запись, и переживёт любую выгрузку.
  let notes = existing ? (existing.notes || '') : (typeof a.notes === 'string' ? a.notes : '');
  if (conflict && emergency) {
    const from = formatHhmm(minutesOfLocal(conflict.startMs));
    const to = formatHhmm(minutesOfLocal(conflict.startMs) + conflict.durationMin);
    // i18n-exempt: строка ПИШЕТСЯ В БАЗУ (запись о причине), а не рисуется —
    // тот же случай, что примечания к платежам и записи журнала действий.
    const mark = `Экстренная запись поверх занятого времени ${from}–${to}: ${reason}`;
    notes = notes ? notes + '\n' + mark : mark;
  }

  const visitDate = new Date(startMs).toISOString();
  const branchId = a.branch_id === undefined && existing ? existing.branch_id : optId(a.branch_id, 'branch_id');

  // CROSS_BRANCH_CALENDAR_V1 — куда записываем и, если не к себе, чего ждём.
  const mine = selfLetter(db);
  const target = bookingTarget(db, { branchId, doctorId, mine });
  // booked_at ставится ОДИН РАЗ, при создании: это «когда записали», а не
  // «когда последний раз двигали». Перенос записи на другое время не делает её
  // моложе в споре за слот — иначе тот, кто чаще правит, всегда бы выигрывал.
  const bookedAt = existing ? (existing.booked_at || '') : new Date().toISOString();

  const run = db.transaction(() => {
    let id;
    let lineId = null;   // REPEAT_VISIT_V1
    if (existing) {
      // branch_id ОБНОВЛЯЕТСЯ, но только когда его назвали явно. Иначе перенос
      // карточки мышью внутри дня молча переселял бы приём в другое здание.
      const moveBranch = a.branch_id !== undefined;
      db.prepare(`
        UPDATE visits
           SET visit_date = ?, duration_minutes = ?, doctor_id = ?, room_id = ?,
               service_id = ?, status = ?, notes = ?,
               branch_id = CASE WHEN ? THEN ? ELSE branch_id END,
               -- ДОСТАВЛЯЕМ booked_at СТРОКЕ, КОТОРАЯ ЕГО НЕ ПОЛУЧИЛА, и берём
               -- его из created_at, а не из «сейчас». Так делают два разных
               -- случая, и оба важны: строка старше миграции 100 (created_at =
               -- день, когда её и записали) и строка, только что заведённая
               -- МАСТЕРОМ ВИЗИТА — а мастер это единственный способ записать
               -- пациента, и своего booked_at он не ставит. Поставь мы здесь
               -- «сейчас», прошлогодняя запись при первой же правке
               -- омолодилась бы до сегодняшнего дня и проиграла бы спор за
               -- слот записи, сделанной пять минут назад.
               --
               -- Только у СВОЕЙ строки: у приехавшей created_at означает «когда
               -- МЫ её приняли» и временем записи не является ни в каком смысле.
               booked_at = CASE WHEN booked_at = '' AND sync_origin IS NULL
                                THEN COALESCE(NULLIF(created_at, ''), ?) ELSE booked_at END,
               updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id = ?
      `).run(visitDate, durationMin, doctorId, roomId, serviceId, status, notes,
        moveBranch ? 1 : 0, branchId, new Date().toISOString(), existing.id);
      id = existing.id;
    } else {
      const info = db.prepare(`
        INSERT INTO visits (patient_id, doctor_id, room_id, service_id, branch_id, visit_date,
                            duration_minutes, visit_kind, visit_type, status, notes, created_by, booked_at,
                            referral_source_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'outpatient', ?, ?, ?, ?, ?)
      `).run(patientId, doctorId, roomId, serviceId, branchId, visitDate, durationMin, visitKind, status, notes,
        user && user.id, bookedAt, referralSourceId);   // REPEAT_VISIT_V1 — visitKind вместо зашитого 'first'
      id = Number(info.lastInsertRowid);
      // REPEAT_VISIT_V1 — строка записи в ТОЙ ЖЕ транзакции: отказ строки
      // откатывает и визит. День цены — местный день визита (SQLite
      // 'localtime', как у котировки), не сегодняшний.
      if (lineSpec) {
        const day = db.prepare(`SELECT ${localDate('?')} AS d`).get(visitDate).d;
        // REPEAT_VISIT_V1 (поправка 3) — проверка повтора U9 (DUP_STOP_V1), как у
        // остальных дверей строки визита: до вставки — отказ или обход с причиной,
        // после — журнал обхода. Визит новый, повтора здесь не бывает; дверь та же.
        const orders = assertOrders(db, [{ visit_id: id, service_id: lineSpec.serviceId, consultation_type_id: lineSpec.consultationTypeId, doctor_id: doctorId }], { user, reason: repeatReasonArg(a) });
        lineId = insertBookingLine(db, {
          visit: { id, patient_id: patientId, day },
          serviceId: lineSpec.serviceId, consultationTypeId: lineSpec.consultationTypeId,
          doctorId, createdBy: user && user.id, scheduledAt: visitDate,
        });
        // REFERRAL_LINE_V1 (поправка 3) — штамп направления новой строки: врач А записывает
        // пациента к врачу Б — это направление, и строка получает внутренний источник врача А
        // (то же правило, что у вставки через /api/db, domain/line-referral.js). Своя запись
        // врача и запись стойки (источника строки она здесь не присылает) — без направившего.
        const lineSrc = lineReferralStamp(db, user, { doctor_id: doctorId });
        if (lineSrc != null) db.prepare('UPDATE visit_services SET referred_by_source_id = ? WHERE id = ?').run(lineSrc, lineId);
        logRepeatOrders(db, orders, user);
      }
    }

    // ПОМЕТКА ОЖИДАНИЯ — ВТОРЫМ UPDATE, И ЭТО НАМЕРЕННО. cross_branch и
    // cross_branch_seq не перечислены ни в SHIPPED, ни в триггере
    // visits_journal_upd (миграция 100), поэтому правка ТОЛЬКО их не даёт в
    // журнале ни одной записи — а номер, который мы сюда кладём, берётся из
    // журнальной записи, которую только что сделала вставка выше. Сделай мы
    // это одним запросом — пришлось бы знать seq до того, как он появился.
    const seq = target ? journalSeqOf(db, id) : 0;
    db.prepare('UPDATE visits SET cross_branch = ?, cross_branch_seq = ? WHERE id = ?')
      .run(target ? target.letter : '', seq, id);

    return { visit: db.prepare('SELECT * FROM visits WHERE id = ?').get(id), created: !existing, seq, lineId };
  });

  const out = run();
  const seq = out.seq;
  delete out.seq;
  const lineId = out.lineId;   // REPEAT_VISIT_V1
  delete out.lineId;
  if (lineId) out.line = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(lineId);

  // CRM_REAL_BOOKING_V1 (2026-09-21) — ОТМЕТКА ПРИХОДА ЗАКРЫВАЕТ ЗАЯВКУ.
  //
  // «Пришёл» значит, что пациент ФИЗИЧЕСКИ пришёл (решение владельца), поэтому
  // конверсию объявляет смена статуса визита, а не его создание. Дверь для
  // этого одна: visits.status пишет ТОЛЬКО calendar_book (VISITS_ONE_DOOR_V1),
  // и через него идут все способы её нажать — плитка календаря, окно визита,
  // кабинет врача, мастер записи. Реестр таблиц статус визита браузеру не
  // отдаёт вовсе (schema-registry, visits.update), так что обойти эту строку
  // нечем.
  //
  // ЗА ТРАНЗАКЦИЕЙ, А НЕ В НЕЙ: заявка не вправе отменить запись. Хук молчит
  // при любой ошибке, но даже так его место — после того, как визит уже
  // сохранён.
  // CRM_LINK_ALL_V1 (повторное ревью воронки, F-6) — НОВАЯ запись: сначала связь с
  // карточкой (ниже), потом её статус. Запись, заведённая сразу «Подтверждён», шла в
  // правило статуса раньше, чем карточка её держала, — и карточка оставалась «Записан».
  if (existing) crmVisitStatus(db, { visitId: out.visit.id, from: existing.status, to: status, fromVisitDate: existing.visit_date });   // CRM_ONE_WAY_V1 (ревью r4, п. 7) — день до правки
  // CRM_ONE_WAY_V1 (O5) — ОШИБОЧНУЮ ОТМЕНУ ОТМЕНИЛИ: строки карточки уже снова указывают на
  // строки визита (crmVisitStatus → restoreReleased); ступень и дату карточки ставит шаг связи
  // — как при записи (шаг B находит карточку, шаг G двигает её вперёд). Только если визит держит
  // карточка: восстановление записи без карточки новой карточки не заводит (шаг E колл-центра).
  if (existing && existing.status === 'cancelled' && BUSY_STATUSES.includes(status)
      && requestOfVisit(db, out.visit.id, { display: true })) crmLinkVisit(db, out.visit.id, user);

  // CRM_CALENDAR_MIRROR_V1 (2026-09-27) — ЗАЯВКА ВИДИТ ТО ЖЕ, ЧТО КАЛЕНДАРЬ.
  //
  // Новая запись связывается с заявкой пациента (crm/visit-link.js — одно
  // правило на все двери, CRM_UNIFY_V1), перенос времени, дня или врача доезжает
  // до строк заявки. Обе вещи — только у записи до прихода и только своего
  // здания; правило — crm/booking-mirror.js. Тоже ЗА транзакцией и тоже молча:
  // заявка не вправе отказать в записи.
  if (!existing) {
    // CRM_BOOKING_OWN_CARD_V1 (3.23.0, F1) — запись называет карточку (crm_request_id): своя ли
    // она пациенту и живая ли — проверяет шаг связи (crm/visit-link.js bookingCardFor).
    crmLinkVisit(db, out.visit.id, user, { requestId: a.crm_request_id ?? null });   // CRM_UNIFY_V1
    crmVisitStatus(db, { visitId: out.visit.id, from: null, to: status });   // CRM_LINK_ALL_V1 (F-6) — после связи
    // REPEAT_VISIT_V1 — та же сверка карточки, что у новой строки /api/db.
    // REPEAT_VISIT_V1 (ревью, minor-4) — визит и строка уже сохранены: сбой
    // карточки — в лог (как у кассы, billing.js), а не 500 браузеру — окно
    // сказало бы «Не удалось записать», а повтор упёрся бы в revisit_day_taken.
    if (lineId) {
      try { (deps.onVisitLinesAdded || onVisitLinesAdded)(db, out.visit.id, [lineId]); }
      catch (e) { console.error('[crm] строка новой записи', lineId, 'визита', out.visit.id, 'не отражена в карточке:', e && e.message); }
    }
  } else if (BUSY_STATUSES.includes(status)
      && (existing.visit_date !== out.visit.visit_date || Number(existing.doctor_id || 0) !== Number(out.visit.doctor_id || 0))) {
    followVisitMove(db, out.visit.id, { oldDoctorId: existing.doctor_id });   // CRM_ONE_WAY_V1 (O6)
    crmBookingMoved(db, out.visit.id);   // CRM_LINK_ALL_V1 (ред. 2) · CRM_ONE_WAY_V1 — дата каждой карточки этой записи
  }
  // CRM_ONE_WAY_V1 — сверки зеркала (mirrorVisit) после записи больше нет: она удаляла строку
  // восстановленного визита (повтор ревью M8) и возила строки между визитами.

  out.emergency = !!(conflict && emergency);
  out.day = dayIso;
  if (!target) return out;

  // ЧУЖАЯ ЗАПИСЬ БЕЗ ВРАЧА НА ЭТО ЖЕ ВРЕМЯ (UNASSIGNED_FOREIGN). Отказать
  // нельзя — там почти наверняка другой врач, — но и промолчать нельзя:
  // регистратура должна знать, что в том здании на этот час уже кого-то ждут.
  // Экран предупреждает об этом ДО записи (room-calendar.js), этот ответ —
  // второй, последний рубеж для всех прочих способов позвать calendar_book.
  const risky = unassignedForeign(db, {
    letter: target.letter, fromMs: startMs, toMs: startMs + durationMin * 60000,
  });
  if (risky.length) {
    out.at_risk = risky.map((b) => ({
      visit_id: b.visit_id,
      from: formatHhmm(minutesOfLocal(b.startMs)),
      to: formatHhmm(minutesOfLocal(b.startMs) + b.durationMin),
      building: b.building,
    }));
  }

  // ─── СРОЧНАЯ ВЫГРУЗКА ───────────────────────────────────────────────────
  // Уже ПОСЛЕ транзакции: запись в базе, и что бы ни случилось с каналом, она
  // там останется. Выгрузка не бросает (publishBookingNow ловит всё сама), и
  // неудача не откатывает ничего — она НАЗЫВАЕТСЯ.
  const publishImpl = deps.publishImpl || publishBookingNow;
  let published = false;
  let publishReason = null;
  try {
    const res = await publishImpl(db, deps.dataDir || getDataDir(), {});
    published = !!(res && res.ok);
    if (!published) publishReason = (res && res.reason) || 'relay_offline';
  } catch (e) {
    publishReason = 'relay_offline';
    console.warn('[calendar] the booking could not be published to', target.letter, ':', e && e.message);
  }
  const building = networkBuildings(db).find((b) => b.letter === target.letter) || null;
  out.cross_branch = {
    letter: target.letter,
    name: building ? building.name : '',
    published,
    reason: publishReason,
    // ПОДТВЕРЖДЕНИЕ ЗДЕСЬ НЕВОЗМОЖНО В ПРИНЦИПЕ, и врать об этом нельзя:
    // sent_seq двигает квитанция соседа, а сосед ещё даже не забирал блоб.
    // Ответ всегда false; «подтверждено» появится на карточке позже, само.
    confirmed: false,
    seq,
  };
  return out;
}
