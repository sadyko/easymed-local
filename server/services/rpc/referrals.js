// REFERRALS_CRM_V1 (2026-10-26) — данные экрана «Реферирование» под CRM
// (docs/specs/2026-10-26-referrals-crm-design.md).
//
// Владелец: «under the CRM build Реферирование block … Referal external doctors
// are in setting now and it should be bring here without process change in
// registration and other places». Поэтому здесь НЕТ своей модели данных:
// внешние и внутренние врачи — те же строки referral_sources, направления
// внутреннего врача — те же recommended_services и строки визитов с его источником
// (REFERRAL_LINE_V1, visit_services.referred_by_source_id), деньги — те же строки отчёта
// «Рефералы» (referralReportLines из reports.js: оплаченные позиции после
// скидки и возвратов, закрытые месяцы из записи). Экран только показывает их
// иначе: по представителям, по врачам, по активности.
//
// Права. Экран — свой пункт меню «Реферирование» со своим ключом `referrals`
// (REFERRALS_NAV_V1: владелец вынес его из CRM в «Операции»); этот ключ — ворота
// каждого чтения здесь, CRM его не открывает. Деньги («Получено», «Сумма», «Вознаграждение») — только
// с reports.referrals ≥ просмотр: иначе сервер их не считает и не отдаёт
// (money: false), а не полагается на то, что экран их спрячет. Закрепление
// врача за представителем — право «Список источников: Изменение», то же, что
// правит источник в справочнике.
import { isAdminUser } from '../grants.js';
import { tableWriteAllowed } from '../../db/write-grant.js';   // закрепление врача — по праву записи в referral_sources, ровно как /api/db
import { canViewSection } from '../roles.js';
import { representativeCodes, isRepresentative } from '../representative.js';   // REP_OWN_DOCTORS_V1
import { canSeeReportKey } from '../report-access.js';   // деньги — по группе отчётов reports.referrals (REPORT_GROUP), как у дашборда
import { referralReportLines, resolveRange, adjustmentLabelTemplate, referralBaseAmountOf } from './reports.js';   // adjustmentLabelTemplate: REFERRAL_ADJ_LABEL_I18N_V1
import { buildingContext } from '../domain/buildings.js';   // FIX_318_V1 (L5) — строкам отчёта — контекст зданий, как у run_report
import { today, localDate, localRangeWhere } from '../domain/day.js';
import { EXTERNAL_LINE_ADDS_TO_EXTERNAL_BASE } from '../domain/line-referral.js';   // REFERRAL_LINE_V1 (полировка, п. 11) — счёт визитов как деньги
import { activityCounters, normalizeWindow } from '../../../public/js/shared/referral-activity.js';

export class RpcError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// REP_OWN_DOCTORS_V1 — кто представитель, решает services/representative.js (одно
// определение и для компилятора запросов); здесь — прежние имена для импортёров.
export { REPRESENTATIVE_ROLE, representativeCodes } from '../representative.js';
const holes = (list) => list.map(() => '?').join(',');

function requireCrm(db, user) {   // имя историческое: раздел был подэкраном CRM полдня
  if (isAdminUser(user) || canViewSection(db, user, 'referrals')) return;
  throw new RpcError('Раздел «Реферирование» недоступен вашей роли. Права выдаёт администратор в «Настройки → Роли».', 403);
}
// REP_OWN_DOCTORS_V1 (2026-11-18) — владелец: «Med rep should not see internal doctors and
// they only have to see only their own doctors on their name, and even they shouldn't see
// other med rep's doctors». Номер представителя, чьими врачами ограничен этот человек, или
// null — ограничения нет. Тот же предикат снимает/накладывает ограничение строк
// referral_sources в /api/db (реестр, scope с lift 'not_representative'), так что вкладка
// «Врачи-источники», карточки и выпадающие списки ведут себя так же, как эти RPC.
function ownRepresentative(db, user) {
  return isRepresentative(db, user) ? Number(user.id) : null;
}
function refuseRepresentative(db, user) {
  if (ownRepresentative(db, user) != null) {
    throw new RpcError('Медпредставителю видны только закреплённые за ним внешние врачи.', 403);
  }
}
/** Ограничен ли экран своими врачами: вкладки спрашивают это до того, как рисоваться. */
export function referralsScope(db, _args, user) {
  requireCrm(db, user);
  return { own_only: ownRepresentative(db, user) != null };
}

export function canSeeReferralMoney(db, user) {
  // Та же проверка, что открывает отчёт «Рефералы»: группа отчётов, пока ключ не настроен —
  // «Отчёты» или администратор (report-access.js). Не grantAllowsAdminOr: у строки нет adminDefault.
  return canSeeReportKey(db, user, 'reports.referrals');
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = (v) => Math.round(num(v) * 100) / 100;
// Источник визита — как в отчётах: источник визита, иначе источник карточки пациента.
const SOURCE_OF_VISIT = 'COALESCE(v.referral_source_id, pt.referral_source_id)';
// Направлением считается визит, который не отменили и на который пришли или
// ещё придут; «не пришёл» — не направление.
const VISIT_LIVE = "v.status NOT IN ('cancelled', 'no_show')";

// REFERRAL_LINE_V1 · К3/К5 — возвращённая строка направления: отпущена со счёта с возвратом
// и не выставлена заново (pay_refund_releases 'out' на строке без позиции счёта — то же
// правило, что у журнала услуг и выплаты врачу). «Вернуть услугу» — направление не
// состоялось; «Вернуть и выставить новую» — направление продолжает НОВАЯ строка (billing.js
// переносит на неё направившего), прежняя второй раз не считается.
const LINE_NOT_REFUNDED = (vs) => `NOT (${vs}.invoice_item_id IS NULL
                AND EXISTS (SELECT 1 FROM pay_refund_releases prr WHERE prr.kind = 'out' AND prr.line_id = ${vs}.id))`;

// REFERRAL_LINE_V1 — визит «по источнику»: источник визита (иначе карточки пациента) ИЛИ
// источник живой строки этого визита (visit_services.referred_by_source_id — «Кто направил»
// стойки, направление врача; не отменённой и не возвращённой). Пара (визит, источник) — один
// раз. rangeSql — условие на v.visit_date (его параметры передаются ДВАЖДЫ: оно стоит в обеих
// ветках).
// REFERRAL_LINE_V1 (полировка, п. 11; ревью U10 LOW-E) — внешний источник строки на визите с
// внешним источником (визита, иначе карточки) — не направление этого партнёра: вариант «б»
// (EXTERNAL_LINE_ADDS_TO_EXTERNAL_BASE = false, domain/line-referral.js) платит за такую строку
// только партнёру визита, и «Представители» считают визиты так же, как деньги.
function sourceVisitsSql(rangeSql = '1=1') {
  const twoPartners = EXTERNAL_LINE_ADDS_TO_EXTERNAL_BASE ? ''
    : `AND NOT (lrs.id IS NOT NULL AND lrs.doctor_id IS NULL AND brs.id IS NOT NULL AND brs.doctor_id IS NULL)`;
  return `SELECT v.id AS visit_id, ${SOURCE_OF_VISIT} AS source_id
            FROM visits v JOIN patients pt ON pt.id = v.patient_id
           WHERE ${SOURCE_OF_VISIT} IS NOT NULL AND (${rangeSql})
          UNION
          SELECT v.id AS visit_id, vs.referred_by_source_id AS source_id
            FROM visit_services vs JOIN visits v ON v.id = vs.visit_id
            LEFT JOIN patients pt ON pt.id = v.patient_id
            LEFT JOIN referral_sources lrs ON lrs.id = vs.referred_by_source_id
            LEFT JOIN referral_sources brs ON brs.id = ${SOURCE_OF_VISIT}
           WHERE vs.referred_by_source_id IS NOT NULL AND vs.status NOT IN ('cancelled', 'removed')
             AND ${LINE_NOT_REFUNDED('vs')} AND (${rangeSql})
             ${twoPartners}`;
}

// REFERRAL_LINE_V1 — направления врача строками визита: строка с его внутренним источником,
// заведённая в период. Строка, которой закрыта рекомендация (recommended_services
// .visit_service_id), — та же рекомендация и второй раз не считается; возвращённая — не
// считается вовсе (отменённая — «Отменено»); строки отменённого визита и визита «не пришёл» —
// тоже не считаются, как визиты внешних врачей (VISIT_LIVE; ревью U10 LOW-9).
function lineReferrals(db, from, to, doctorId = null) {
  const lw = localRangeWhere('vs.created_at', from, to);
  return db.prepare(`
    SELECT rs.doctor_id AS doctor_id, v.patient_id, vs.status, ${localDate('vs.created_at')} AS date,
           pt.full_name AS patient, COALESCE(s.name, ct.name_ru, ct.name, '') AS service
      FROM visit_services vs
      JOIN referral_sources rs ON rs.id = vs.referred_by_source_id
      JOIN visits v ON v.id = vs.visit_id
      LEFT JOIN patients pt ON pt.id = v.patient_id
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
     WHERE rs.doctor_id IS NOT NULL${doctorId != null ? ' AND rs.doctor_id = ?' : ''}
       AND ${lw.sql}
       AND ${VISIT_LIVE}   -- ревью U10 LOW-9: строка отменённого визита и «не пришёл» — не направление (и не «Ожидает»)
       AND ${LINE_NOT_REFUNDED('vs')}
       AND NOT EXISTS (SELECT 1 FROM recommended_services rr WHERE rr.visit_service_id = vs.id)
     ORDER BY vs.created_at DESC, vs.id DESC`).all(...(doctorId != null ? [Number(doctorId)] : []), ...lw.params);
}
// Состояние строки направления словами рекомендации: выполнена — «Выполнено»,
// отменена — «Отменено», иначе «Ожидает».
const LINE_KIND = (s) => (s === 'completed' ? 'done' : (s === 'cancelled' || s === 'removed') ? 'cancelled' : 'waiting');
const KIND_STATUS = { done: 'done', waiting: 'pending', cancelled: 'cancelled' };
const REC_KIND = { done: 'done', pending: 'waiting', cancelled: 'cancelled' };

function listRepresentatives(db) {
  const codes = representativeCodes(db);   // FIX_318_V1 (L4)
  return db.prepare(`SELECT id, full_name FROM users
                      WHERE custom_role_code IN (${holes(codes)}) AND is_active = 1 ORDER BY full_name`).all(...codes);
}

function externalSources(db, { activeOnly = true } = {}) {
  return db.prepare(`SELECT rs.id, rs.code, rs.name, rs.phone, rs.workplace, rs.district, rs.specialty,
                            rs.category_id, rc.name AS category, rs.representative_id, rs.active
                       FROM referral_sources rs
                       LEFT JOIN referral_source_categories rc ON rc.id = rs.category_id
                      WHERE rs.doctor_id IS NULL${activeOnly ? ' AND rs.active = 1' : ''}
                      ORDER BY rs.name`).all();
}

/** Визиты за период по источникам: сколько визитов и разных пациентов. */
function visitAggregates(db, from, to) {
  const w = localRangeWhere('v.visit_date', from, to);
  // REFERRAL_LINE_V1 — и визиты, где источник только у строки.
  const rows = db.prepare(`
    SELECT sv.source_id AS source_id, COUNT(*) AS visits, COUNT(DISTINCT v.patient_id) AS patients
      FROM (${sourceVisitsSql(w.sql)}) sv
      JOIN visits v ON v.id = sv.visit_id
     WHERE ${VISIT_LIVE}
     GROUP BY sv.source_id`).all(...w.params, ...w.params);
  return new Map(rows.map((r) => [r.source_id, r]));
}

/**
 * Деньги за период из строк отчёта «Рефералы», сгруппированные по ключу:
 * внешние — по источнику, внутренние — по врачу-получателю. «Получено» —
 * оплаченная стоимость после скидки с учётом возвратов (та же доля, что
 * кормит вознаграждение), «Вознаграждение» — reward строки.
 */
function moneyBy(db, { from, to }, user, scope) {
  const out = new Map();
  // FIX_318_V1 (L5) — третий аргумент — контекст зданий отчёта (как у
  // run_report), а не пользователь: строки «Рефералов» и их корректировки
  // закрытых месяцев читают у него options/keyOf.
  for (const r of referralReportLines(db, { from, to, referrer: scope }, buildingContext(db))) {
    const key = scope === 'internal' ? r.beneficiary_doctor_id : r.referral_source_id;
    if (key == null) continue;
    const acc = out.get(key) || { received: 0, reward: 0, visits: new Map(), items: new Map() };
    const received = r.paid ? num(r.after_discount) * num(r.pay_factor) : 0;
    acc.received += received;
    acc.reward += num(r.reward);
    if (r.visit_id != null) {
      const v = acc.visits.get(r.visit_id) || { received: 0, reward: 0 };
      v.received += received; v.reward += num(r.reward);
      acc.visits.set(r.visit_id, v);
    }
    // REFERRAL_DETAIL_BY_SERVICE_V1 — и по строке счёта: «Подробнее» показывает
    // каждую услугу отдельной строкой со своими деньгами.
    // REFERRAL_DETAIL_SUM_V1 (3.22.0, ревью) — строка отчёта без строки счёта
    // визита тоже получает свой ключ: корректировка закрытого месяца (где «adj»,
    // ключ — строка выплаты и её месяц) и стационар (где «in»: строка счёта
    // госпитализации или фикс за госпитализацию). Прежде они попадали в шапку
    // окна, но не в его строки, и строки с шапкой не сходились.
    const k = r.invoice_item_id != null ? Number(r.invoice_item_id)
      : r.where === 'adj' ? 'adj:' + (r.line_key || '') + ':' + (r.for_month || '')
        : r.where === 'in' ? 'in:' + (r.line_kind === 'fixed' ? 'fix' + r.admission_id : r.item_id) + ':' + (r.beneficiary_key || '')
          : null;
    if (k != null) {
      const it = acc.items.get(k) || { received: 0, reward: 0, date: r.date || null, patient: r.patient || '', service: r.service || '',
        price: 0, discount: 0, tax: 0, base: 0, rate: undefined };
      it.received += received; it.reward += num(r.reward);
      // REFERRAL_NET_BASE_V1 (владелец 2026-11-24: «it should show sum after VAT and discount,
      // and then it should calculate %») — цепочка строки: цена − скидка − НДС = база, от неё
      // процент. База — по правилу строки (reports.js referralBaseAmountOf) и только оплаченная
      // (та же доля оплаты, что у вознаграждения): база × % = вознаграждение строки. Цена,
      // скидка и НДС — как в счёте. Корректировка закрытого месяца — не услуга: нули, без ставки.
      if (r.where !== 'adj' && r.line_kind !== 'fixed') {
        const after = num(r.amount) - num(r.discount);
        it.price += num(r.amount); it.discount += num(r.discount); it.tax += after * num(r.tax_rate) / 100;
        if (r.paid) it.base += referralBaseAmountOf(r, r.reward_base) * num(r.pay_factor);
      }
      // Ставка — одна на строку; две разные (строка и её корректировка) — не показывается.
      const rate = r.rate && r.where !== 'adj' ? { unit: r.rate.unit, value: num(r.rate.value) } : null;
      if (rate) it.rate = it.rate === undefined || (it.rate && it.rate.unit === rate.unit && it.rate.value === rate.value) ? rate : null;
      acc.items.set(k, it);
    }
    out.set(key, acc);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Представители
// ---------------------------------------------------------------------------
export function referralsRepresentatives(db, args, user) {
  requireCrm(db, user);
  const { from, to } = resolveRange(db, args);
  const money = canSeeReferralMoney(db, user);
  const mine = ownRepresentative(db, user);   // REP_OWN_DOCTORS_V1
  const representatives = listRepresentatives(db).filter((r) => mine == null || r.id === mine);
  const repIds = new Set(representatives.map((r) => r.id));
  const agg = visitAggregates(db, from, to);
  const cash = money ? moneyBy(db, { from, to }, user, 'external') : null;

  const sources = externalSources(db).filter((s) => mine == null || s.representative_id === mine).map((s) => {
    const a = agg.get(s.id);
    const m = cash ? cash.get(s.id) : null;
    const row = {
      id: s.id, code: s.code || '', name: s.name, phone: s.phone || '', workplace: s.workplace || '',
      district: s.district || '', specialty: s.specialty || '', category: s.category || '',
      // Представитель, которого уволили или лишили роли, для экрана — «без
      // представителя»: закрепление в базе остаётся до нового выбора.
      representative_id: s.representative_id != null && repIds.has(s.representative_id) ? s.representative_id : null,
      visits: a ? num(a.visits) : 0,
      patients: a ? num(a.patients) : 0,
    };
    if (money) { row.received = round2(m ? m.received : 0); row.reward = round2(m ? m.reward : 0); }
    return row;
  });

  const w = localRangeWhere('v.visit_date', from, to);
  const patients = db.prepare(`
    SELECT COUNT(DISTINCT v.patient_id) AS n
      FROM (${sourceVisitsSql(w.sql)}) sv
      JOIN visits v ON v.id = sv.visit_id
      JOIN referral_sources rs ON rs.id = sv.source_id
     WHERE rs.doctor_id IS NULL AND ${VISIT_LIVE}
       AND (? IS NULL OR rs.representative_id = ?)`).get(...w.params, ...w.params, mine, mine).n;   // REFERRAL_LINE_V1 · REP_OWN_DOCTORS_V1
  const assigned = sources.filter((s) => s.representative_id != null).length;
  const totals = {
    representatives: representatives.length,
    assigned,
    unassigned: sources.length - assigned,
    patients: num(patients),
  };
  if (money) totals.received = round2(sources.reduce((acc, s) => acc + num(s.received), 0));
  return { from, to, money, representatives, sources, totals, own_only: mine != null };
}

export function referralsAssignRepresentative(db, args, user) {
  // Та же дверь, что у UPDATE referral_sources через /api/db (db/write-grant.js
  // tableWriteAllowed): роль из реестра (администратор) или право плитки «Список
  // источников: Изменение». НЕ своя строка в gate-fallbacks.js: ключ плитки настроек
  // описан там правилом «пишет по праву», а новая строка карты разошлась бы с таблицей
  // стандартов миграции 230 (230.test.js сверяет их ключ в ключ) — так и вышло в полном
  // прогоне 2026-10-27, поэтому строка снята.
  //
  // REFERRAL_REP_ON_CREATE_V1 (2026-10-31) — владелец: «when referral doctor
  // creates it should be linked to medical representative». Источник заводит и
  // регистратура (реестр: insert — admin, registrar), а закреплять умел только
  // тот, кому открыто ИЗМЕНЕНИЕ, — новый врач регистратуры оставался бы без
  // представителя. Поэтому: кто вправе СОЗДАТЬ источник, вправе дать ему ПЕРВОГО
  // представителя (у источника его ещё нет). Сменить или снять уже стоящего —
  // по-прежнему только с правом изменения.
  const canUpdate = tableWriteAllowed('referral_sources', 'update', user, db);
  if (!canUpdate && !tableWriteAllowed('referral_sources', 'insert', user, db)) {
    throw new RpcError('Закреплять врача за представителем может роль с правом «Список источников: Изменение».', 403);
  }
  const sourceId = Number(args && args.source_id);
  if (!Number.isInteger(sourceId) || sourceId <= 0) throw new RpcError('Врач не выбран.', 400);
  const src = db.prepare('SELECT id, doctor_id, representative_id FROM referral_sources WHERE id = ?').get(sourceId);
  if (!src) throw new RpcError('Врач-источник не найден.', 404);
  // REP_OWN_DOCTORS_V1 — представитель чужого врача не видит, значит и не трогает (тот же
  // ответ, что у несуществующего); своего — только за собой, ни другому, ни «никому».
  const mine = ownRepresentative(db, user);
  if (mine != null && src.representative_id != null && src.representative_id !== mine) throw new RpcError('Врач-источник не найден.', 404);
  if (!canUpdate && src.representative_id != null) {
    throw new RpcError('Закреплять врача за представителем может роль с правом «Список источников: Изменение».', 403);
  }
  if (src.doctor_id != null) throw new RpcError('Врача клиники за представителем не закрепляют: представители ведут внешних врачей.', 400);

  let repId = null;
  const raw = args && args.user_id;
  if (raw !== undefined && raw !== null && raw !== '') {
    repId = Number(raw);
    const rep = Number.isInteger(repId) && repId > 0
      ? db.prepare(`SELECT id FROM users WHERE id = ? AND is_active = 1 AND custom_role_code IN (${holes(representativeCodes(db))})`)
        .get(repId, ...representativeCodes(db))   // FIX_318_V1 (L4)
      : null;
    if (!rep) throw new RpcError('Этот сотрудник не медпредставитель: роль «Медпредставитель» выдаётся в «Настройки → Сотрудники».', 400);
  }
  if (mine != null && repId !== mine) {
    throw new RpcError('Медпредставитель закрепляет врача только за собой.', 403);
  }
  if (!canUpdate && repId == null) {
    throw new RpcError('Закреплять врача за представителем может роль с правом «Список источников: Изменение».', 403);
  }
  db.prepare("UPDATE referral_sources SET representative_id = ? WHERE id = ?").run(repId, sourceId);
  return { source_id: sourceId, representative_id: repId };
}

/**
 * REFERRAL_REP_ON_CREATE_V1 — кого можно выбрать представителем в карточке
 * источника: только действующие сотрудники с ролью «Медпредставитель» — тот же
 * список, по которому referralsAssignRepresentative проверяет выбор. Отдельный
 * лёгкий вызов, а не referrals_representatives: карточка открывается и из
 * «Настроек», где раздела «Реферирование» у роли может не быть, и ей не нужны
 * ни деньги, ни счётчики экрана. Дверь — та же, что у самой карточки: право
 * создавать или изменять источник.
 */
export function referralsRepresentativeOptions(db, _args, user) {
  if (!tableWriteAllowed('referral_sources', 'insert', user, db) && !tableWriteAllowed('referral_sources', 'update', user, db)) {
    throw new RpcError('Список медпредставителей открыт тому, кто заводит врачей-источников.', 403);
  }
  const mine = ownRepresentative(db, user);   // REP_OWN_DOCTORS_V1 — выбрать можно только себя
  return { representatives: listRepresentatives(db).filter((r) => mine == null || r.id === mine) };
}

// ---------------------------------------------------------------------------
// Внутренние врачи
// ---------------------------------------------------------------------------
export function referralsInternal(db, args, user) {
  requireCrm(db, user);
  refuseRepresentative(db, user);   // REP_OWN_DOCTORS_V1 — врачи клиники представителю не показываются
  const { from, to } = resolveRange(db, args);
  const money = canSeeReferralMoney(db, user);
  const w = localRangeWhere('r.created_at', from, to);
  // REFERRAL_LINE_V1 — направления врача: рекомендации и строки визитов с его источником
  // (lineReferrals: строка, которой закрыта рекомендация, не считается второй раз).
  const counts = new Map();
  const bump = (doctorId, patientId, kind) => {
    if (doctorId == null) return;
    const c = counts.get(doctorId) || { referrals: 0, done: 0, waiting: 0, cancelled: 0, patients: new Set() };
    c.referrals += 1;
    if (kind) c[kind] += 1;
    if (patientId != null) c.patients.add(patientId);
    counts.set(doctorId, c);
  };
  for (const r of db.prepare(`SELECT r.recommended_by AS doctor_id, r.patient_id, r.status FROM recommended_services r
                               WHERE r.recommended_by IS NOT NULL AND ${w.sql}`).all(...w.params)) {
    bump(r.doctor_id, r.patient_id, REC_KIND[r.status] || null);
  }
  for (const l of lineReferrals(db, from, to)) bump(l.doctor_id, l.patient_id, LINE_KIND(l.status));
  const cash = money ? moneyBy(db, { from, to }, user, 'internal') : null;
  // FIX_318_V1 (M3, ревью 3.18.0) — КТО В СПИСКЕ. Был role = 'doctor': врачи-
  // администраторы (ADMIN_DOCTOR_V1, is_doctor = 1) пропадали, и итоги вкладки
  // расходились с отчётом «Рефералы». Теперь — действующие врачи по is_doctor
  // (и по роли «Врач», как booking-lines.js), а также ВСЕ, у кого за период есть
  // направления или деньги отчёта «Рефералы» (уволенный врач, медсестра,
  // записанная направившей): итоги — сумма строк, и она обязана сходиться с отчётом.
  const active = new Set([...counts.keys(), ...(cash ? cash.keys() : [])].filter((id) => id != null).map(Number));
  const doctors = db.prepare(`SELECT id, full_name, specialty FROM users
                               WHERE ((is_doctor = 1 OR role = 'doctor') AND is_active = 1)
                                  OR id IN (SELECT value FROM json_each(?))
                               ORDER BY full_name`).all(JSON.stringify([...active]));

  const rows = doctors.map((d) => {
    const c = counts.get(d.id);
    const m = cash ? cash.get(d.id) : null;
    const row = {
      id: d.id, full_name: d.full_name, specialty: d.specialty || '',
      referrals: c ? num(c.referrals) : 0, done: c ? num(c.done) : 0, waiting: c ? num(c.waiting) : 0,
      cancelled: c ? num(c.cancelled) : 0, patients: c ? c.patients.size : 0,   // REFERRAL_LINE_V1 — разные пациенты обоих видов
    };
    if (money) { row.amount = round2(m ? m.received : 0); row.reward = round2(m ? m.reward : 0); }
    return row;
  });
  const sum = (k) => rows.reduce((acc, r) => acc + num(r[k]), 0);
  const totals = {
    doctors_referring: rows.filter((r) => r.referrals > 0).length,
    referrals: sum('referrals'), done: sum('done'), waiting: sum('waiting'), cancelled: sum('cancelled'),
  };
  if (money) { totals.amount = round2(sum('amount')); totals.reward = round2(sum('reward')); }
  return { from, to, money, doctors: rows, totals };
}

// ---------------------------------------------------------------------------
// Активность внешних врачей
// ---------------------------------------------------------------------------
function botLinkedSourceIds(db) {
  // Таблица появляется миграцией 253 (бот врачей): до неё — никто не подключён.
  // FIX_318_V1 (M2) — подключён — только ПОДТВЕРЖДЁННЫЙ администратором (мигр. 257).
  try {
    return new Set(db.prepare("SELECT referral_source_id FROM doctor_bot_links WHERE revoked_at IS NULL AND status = 'confirmed'").all()
      .map((r) => r.referral_source_id));
  } catch { return new Set(); }
}

export function referralsActivity(db, args, user) {
  requireCrm(db, user);
  const days = normalizeWindow(args && args.days);
  const t = today(db);
  const repFilter = args && args.representative_id;
  const mine = ownRepresentative(db, user);   // REP_OWN_DOCTORS_V1
  const representatives = listRepresentatives(db).filter((r) => mine == null || r.id === mine);
  const repIds = new Set(representatives.map((r) => r.id));
  const linked = botLinkedSourceIds(db);

  const byDay = new Map();
  for (const r of db.prepare(`
      SELECT sv.source_id AS source_id, ${localDate('v.visit_date')} AS day
        FROM (${sourceVisitsSql()}) sv JOIN visits v ON v.id = sv.visit_id
       WHERE ${VISIT_LIVE}`).all()) {   // REFERRAL_LINE_V1 — и визиты, где источник только у строки
    if (!byDay.has(r.source_id)) byDay.set(r.source_id, []);
    byDay.get(r.source_id).push(r.day);
  }

  let sources = externalSources(db).filter((s) => mine == null || s.representative_id === mine).map((s) => {
    const c = activityCounters(byDay.get(s.id) || [], t, days);
    return {
      id: s.id, code: s.code || '', name: s.name, specialty: s.specialty || '', workplace: s.workplace || '',
      representative_id: s.representative_id != null && repIds.has(s.representative_id) ? s.representative_id : null,
      last_visit: c.last, current: c.cur, previous: c.prev, total: c.total, status: c.status,
      telegram: linked.has(s.id),
    };
  });
  if (repFilter === 'none') sources = sources.filter((s) => s.representative_id == null);
  else if (repFilter !== undefined && repFilter !== null && repFilter !== '' && repFilter !== 'all') {
    const id = Number(repFilter);
    sources = sources.filter((s) => s.representative_id === id);
  }
  const totals = { active: 0, fading: 0, passive: 0, never: 0 };
  for (const s of sources) totals[s.status] += 1;
  return { days, today: t, representatives, sources, totals, own_only: mine != null };
}

// ---------------------------------------------------------------------------
// «Подробнее» / «Печать»
// ---------------------------------------------------------------------------
export function referralsSourceDetail(db, args, user) {
  requireCrm(db, user);
  const sourceId = Number(args && args.source_id);
  if (!Number.isInteger(sourceId) || sourceId <= 0) throw new RpcError('Врач не выбран.', 400);
  const source = db.prepare(`SELECT rs.id, rs.code, rs.name, rs.phone, rs.workplace, rs.specialty, rc.name AS category,
                                    rs.representative_id
                               FROM referral_sources rs LEFT JOIN referral_source_categories rc ON rc.id = rs.category_id
                              WHERE rs.id = ?`).get(sourceId);
  // REP_OWN_DOCTORS_V1 — чужой, ничей и врач клиники для представителя — как несуществующий.
  const mine = ownRepresentative(db, user);
  if (!source || (mine != null && source.representative_id !== mine)) throw new RpcError('Врач-источник не найден.', 404);
  delete source.representative_id;
  const { from, to } = resolveRange(db, args);
  const money = canSeeReferralMoney(db, user);
  const w = localRangeWhere('v.visit_date', from, to);
  const visits = db.prepare(`
    SELECT v.id, ${localDate('v.visit_date')} AS day, v.status, pt.id AS patient_id, pt.full_name AS patient,
           (SELECT GROUP_CONCAT(COALESCE(s.name, ''), ', ')
              FROM visit_services vs LEFT JOIN services s ON s.id = vs.service_id
             WHERE vs.visit_id = v.id AND vs.status NOT IN ('cancelled', 'removed')) AS services
      FROM visits v JOIN patients pt ON pt.id = v.patient_id
     WHERE ${VISIT_LIVE} AND v.id IN (SELECT sv.visit_id FROM (${sourceVisitsSql(w.sql)}) sv WHERE sv.source_id = ?) AND ${w.sql}
     ORDER BY v.visit_date DESC`).all(...w.params, ...w.params, sourceId, ...w.params);   // REFERRAL_LINE_V1
  const cash = money ? (moneyBy(db, { from, to }, user, 'external').get(sourceId) || null) : null;
  const rows = visits.map((v) => {
    const row = { visit_id: v.id, date: v.day, status: v.status, patient_id: v.patient_id, patient: v.patient, services: v.services || '' };
    if (money) {
      const m = cash && cash.visits.get(v.id);
      row.received = round2(m ? m.received : 0); row.reward = round2(m ? m.reward : 0);
    }
    return row;
  });
  const out = { source, from, to, money, visits: rows, patients: new Set(visits.map((v) => v.patient_id)).size };
  if (money) { out.received = round2(cash ? cash.received : 0); out.reward = round2(cash ? cash.reward : 0); }
  out.lines = sourceDetailLines(db, sourceId, w, money, cash);
  // REFERRAL_NET_BASE_V1 — итог колонки «Сумма для процента» для шапки окна (REFERRAL_BASE_LABEL_V1).
  if (money) out.base = round2(out.lines.reduce((a, l) => a + num(l.base), 0));
  return out;
}

// REFERRAL_DETAIL_BY_SERVICE_V1 (владелец, 2026-11-07, по снимку «Подробнее»:
// «it shouldn't be by date, each service should be separately shown here») —
// строки окна «Подробнее» — УСЛУГИ, а не визиты: визит из трёх услуг давал одну
// строку со списком через запятую и одной суммой, и понять, за что именно
// начислено вознаграждение, было нельзя.
//
// Какие услуги — те же, что делают визит направлением этого врача
// (sourceVisitsSql): у визита, где он источник визита (иначе карточки
// пациента), — все живые услуги визита (партнёру платят за каждую строку
// визита); у визита, где он источник только СТРОКИ, — только эти строки.
// Отменённые, снятые и возвращённые строки не показываются — их и в
// направлениях нет.
//
// Деньги — из тех же строк отчёта «Рефералы», что и итоги окна (moneyBy), по
// строке счёта. Строка отчёта, которой нет среди показанных услуг (счёт за
// период выставлен по визиту другого периода — отчёт считает по дате СЧЁТА),
// добавляется своей строкой: иначе сумма строк окна не сходилась бы с «Получено»
// и «Вознаграждение» в его шапке.
const LINE_STATUS = Object.freeze({
  added: 'added', queued: 'queued', collected: 'collected', in_progress: 'in_progress',
  resulted: 'resulted', completed: 'completed',
});
// REFERRAL_NET_BASE_V1 — цена, скидка, НДС, база и ставка строки окна (нет денег — нули, без ставки).
function chainOf(m) {
  return {
    price: round2(m ? m.price : 0), discount: round2(m ? m.discount : 0), tax: round2(m ? m.tax : 0), base: round2(m ? m.base : 0),
    rate: m && m.rate ? m.rate : null,
  };
}
function sourceDetailLines(db, sourceId, w, money, cash) {
  const lines = db.prepare(`
    SELECT vs.id, vs.invoice_item_id, vs.status AS line_status, v.id AS visit_id,
           ${localDate('v.visit_date')} AS day, pt.id AS patient_id, pt.full_name AS patient,
           COALESCE(s.name, ct.name_ru, ct.name, pr.name, '') AS service
      FROM visit_services vs
      JOIN visits v ON v.id = vs.visit_id
      JOIN patients pt ON pt.id = v.patient_id
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
      LEFT JOIN products pr ON pr.id = vs.clinic_item_id
     WHERE ${VISIT_LIVE} AND ${w.sql}
       AND vs.status NOT IN ('cancelled', 'removed') AND ${LINE_NOT_REFUNDED('vs')}
       AND (${SOURCE_OF_VISIT} = ?
            OR (vs.referred_by_source_id = ?
                AND v.id IN (SELECT sv.visit_id FROM (${sourceVisitsSql(w.sql)}) sv WHERE sv.source_id = ?)))
     ORDER BY v.visit_date DESC, vs.id`).all(...w.params, sourceId, sourceId, ...w.params, ...w.params, sourceId);
  // Деньги видит не каждая роль (canSeeReferralMoney); у врача без счетов за
  // период cash пуст — тогда у строк нули, а не пропавшие поля.
  const items = money ? (cash ? cash.items : new Map()) : null;
  const shown = new Set();
  const out = lines.map((l) => {
    const row = { line_id: l.id, visit_id: l.visit_id, date: l.day, patient_id: l.patient_id, patient: l.patient || '',
      service: l.service || '', status: LINE_STATUS[l.line_status] || l.line_status };
    if (items) {
      const m = l.invoice_item_id != null ? items.get(Number(l.invoice_item_id)) : null;
      if (m) shown.add(Number(l.invoice_item_id));
      row.received = round2(m ? m.received : 0); row.reward = round2(m ? m.reward : 0);
      Object.assign(row, chainOf(m));   // REFERRAL_NET_BASE_V1
    }
    return row;
  });
  if (items) {
    for (const [k, m] of items) {
      if (shown.has(k)) continue;
      const line = { line_id: null, visit_id: null, date: m.date, patient_id: null, patient: m.patient, service: m.service,
        status: null, received: round2(m.received), reward: round2(m.reward), ...chainOf(m) };   // REFERRAL_NET_BASE_V1
      // REFERRAL_ADJ_LABEL_I18N_V1 (3.22.0, ревью) — «Корректировка за <месяц>»: рядом с
      // русским текстом — шаблон словаря (месяц ГГГГ-ММ словом пишет браузер), как у
      // ячейки отчёта (reports.js cells_t). Записанная подпись не меняется.
      const t = adjustmentLabelTemplate(m.service);
      if (t) line.service_t = t;
      out.push(line);
    }
    out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }
  return out;
}

export function referralsDoctorDetail(db, args, user) {
  requireCrm(db, user);
  refuseRepresentative(db, user);   // REP_OWN_DOCTORS_V1
  const doctorId = Number(args && args.doctor_id);
  if (!Number.isInteger(doctorId) || doctorId <= 0) throw new RpcError('Врач не выбран.', 400);
  const doctor = db.prepare('SELECT id, full_name, specialty FROM users WHERE id = ?').get(doctorId);
  if (!doctor) throw new RpcError('Врач не найден.', 404);
  const { from, to } = resolveRange(db, args);
  const money = canSeeReferralMoney(db, user);
  const w = localRangeWhere('r.created_at', from, to);
  const recRows = db.prepare(`
    SELECT ${localDate('r.created_at')} AS date, r.status, r.patient_id, pt.full_name AS patient,
           COALESCE(s.name, r.service_name, '') AS service
      FROM recommended_services r
      LEFT JOIN patients pt ON pt.id = r.patient_id
      LEFT JOIN services s ON s.id = r.service_id
     WHERE r.recommended_by = ? AND ${w.sql}
     ORDER BY r.created_at DESC`).all(doctorId, ...w.params);
  // REFERRAL_LINE_V1 — и строки визитов с источником врача; новые сначала (сортировка
  // устойчивая: в один день рекомендации идут раньше строк).
  const lineRows = lineReferrals(db, from, to, doctorId).map((l) => ({
    date: l.date, status: KIND_STATUS[LINE_KIND(l.status)], patient_id: l.patient_id, patient: l.patient, service: l.service,
  }));
  const referrals = [...recRows, ...lineRows].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const out = { doctor, from, to, money, referrals };
  if (money) {
    const lines = referralReportLines(db, { from, to, referrer: 'internal' }, buildingContext(db))   // FIX_318_V1 (L5)
      .filter((r) => r.beneficiary_doctor_id === doctorId)
      .map((r) => ({ date: r.date, patient: r.patient || '', service: r.service || '',
        amount: round2(r.after_discount), received: round2(r.paid ? num(r.after_discount) * num(r.pay_factor) : 0), reward: round2(r.reward) }));
    out.lines = lines;
    out.amount = round2(lines.reduce((a, r) => a + r.received, 0));
    out.reward = round2(lines.reduce((a, r) => a + r.reward, 0));
  }
  return out;
}
