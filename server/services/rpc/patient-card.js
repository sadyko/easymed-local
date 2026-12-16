// PATIENT_TAB_ACCESS_V1 — ЕДИНСТВЕННАЯ ДВЕРЬ КАРТЫ ПАЦИЕНТА.
//
// Жалоба владельца: «we need to add a patients card tabs to the view/edit/delete
// option. the informations about the patients are available for anyone who has
// access to the patients section». Так и было: ключ `patients` открывал всю
// карту целиком — услуги, анализы, документы, СЧЕТА, визиты и анкету.
//
// ПОЧЕМУ RPC, А НЕ ПРОВЕРКА В /api/db. Данные вкладок лежат в таблицах, которые
// нужны половине приложения: visit_services читают кабинет врача, лаборатория,
// журнал визитов и касса; invoices и payments — касса и отчёты; visit_documents
// — кабинет врача. Закрыть таблицу значило бы погасить эти экраны. Поэтому
// закрыт не СТОЛ, а ДВЕРЬ: карта пациента больше не ходит в /api/db за
// содержимым вкладок, она спрашивает ЭТОТ обработчик, и он отдаёт ровно те
// вкладки, которые роли выданы. Спрятать вкладку в браузере — не защита:
// проверка живёт здесь, на сервере, и curl её не обойдёт.
//
// ЧТО ОСТАЁТСЯ ВНЕ ЭТОЙ ДВЕРИ (сказано прямо, чтобы никто не считал защиту
// шире, чем она есть): роль, которой реестр таблиц (schema-registry.js) и так
// разрешает читать visit_services или invoices, может прочитать их через
// /api/db — как читает их её собственный экран. Право вкладки сужает КАРТУ
// ПАЦИЕНТА, оно не переопределяет реестр. Внешняя граница — реестр, внутренняя
// — вкладки.
//
// ПО УМОЛЧАНИЮ НИКТО НИЧЕГО НЕ ТЕРЯЕТ: вкладка без явной настройки в роли —
// полный доступ (roles.js patientTabLevel), а сеяные роли (013/059/091)
// patient_tabs не содержат вовсе.

import {
  effectiveRoles, canViewSection,
  PATIENT_CARD_TABS, PATIENT_TAB_CAPS,
  patientTabLevel, canEditPatientTab, canDeletePatientTab,
} from '../roles.js';
import { canRead, canWrite, readableColumns, writableColumns } from '../../db/schema-registry.js';
import { RpcError } from './crm-config.js';
import { telegramPatientStatus } from './telegram.js';   // TELEGRAM_PATIENT_BADGE_V1
import { hasRates } from '../../../public/js/admin/discount-rates.js';   // ревью S5 L-3 — группа со ставками
import { patientVisitSummary } from '../domain/visit-summary.js';   // LAST_VISIT_TRUE_V1
import { walletParts, walletDebt, outstandingCashback } from '../domain/wallet.js';   // CASHBACK_LIMIT_V1
// PATIENT_FILE_ATTACH_V1
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../control/config.js';
import { hasColumn } from '../domain/buildings.js';   // DOCTOR_CARD_VIA_LINE_V1 — cabinetLineAccess
import { patientFileRefusal, refusalText } from '../../../public/js/shared/patient-file-limits.js';
import { refundedOpenLineIds } from '../domain/pay-releases.js';   // REFUND_ANY_V1 — «услуга возвращена»
import { REFUNDED_SIGN_REFUSAL } from '../../../public/js/shared/refunded-line.js';   // REFUND_ANY_V1
import { assertChangedOrder, logRepeatOrders, repeatReasonArg } from '../domain/dup-order.js';   // DUP_STOP_V1
import { isDeskActor, lineBeneficiaries } from '../domain/line-referral.js';   // SVC_REFERRER_COLUMN_V1 — кто правит направившего строки; REFERRAL_LINE_EXTERNAL_GUARD_V1 — кому платят за строку
import { actingActorName } from '../../../public/js/shared/act-as.js';   // REFERRAL_LINE_AUDIT_V1 — имя «от имени» в журнале пациента
import { localMonth } from '../domain/day.js';   // PAY_MONTH_LOCAL_V1 — закрытый месяц — местный, как у выплаты
import { refuseSignWhileActing, refuseDoctorDocWhileActing } from '../act-as-sign.js';   // ADMIN_ACT_AS_V1 (R3; ревью — документ врача в карте)
import { labDocIssued } from '../../../public/js/shared/lab-doc-batches.js';   // LAB_DOC_NOT_READY_V1 — «документ анализа выдан?»
import { ensureDocRevisionCurrent } from '../domain/doc-history.js';   // DOC_HISTORY_V1 — история документа догоняется подписью

const SECTION = 'patients';

// Русские подписи вкладок — ими сервер называет отказ. Текст один и тот же на
// сервере и на экране (i18n-strings.js переводит его целиком).
export const TAB_LABELS = Object.freeze({
  services: 'Услуги', labs: 'Лаборатория', docs: 'Документы',
  billing: 'Счёт', visits: 'Визиты', details: 'Деталь',
});

const label = (tab) => TAB_LABELS[tab] || tab;

// I18N_COVERAGE_V1 — ШАБЛОН + params, а не склейка. Сообщение уезжает в toast()
// клиента, который переводит его целиком по словарю и только потом подставляет
// значения; собранная на сервере фраза не нашлась бы в словаре ни на одном
// языке. Тот же приём, что у service_save и calendar_book.
function tabError(template, tab, status = 403) {
  const e = new RpcError(template, status);
  e.params = { tab: label(tab) };
  return e;
}

export const DENIED_TEMPLATE = 'Вкладка «{tab}» закрыта для вашей роли.'
  + ' Доступ открывает администратор клиники: «Настройки» → «Роли» → «Карта пациента — вкладки».';

/** Отказ, который НАЗЫВАЕТ вкладку и говорит, к кому идти. */
export function tabDeniedMessage(tab) {
  return DENIED_TEMPLATE.split('{tab}').join(label(tab));
}

function requireCard(db, user) {
  const roles = effectiveRoles(user);
  if (!canViewSection(db, user, SECTION) || !canRead('patients', roles)) {
    throw new RpcError('Раздел «Пациенты» вашей роли не выдан.', 403);
  }
  return roles;
}

/**
 * PASTE_SOURCES_V1 — та же дверь для «Вставить результаты» кабинета врача
 * (rpc/patient-doc-sources.js): раздел «Пациенты» и уровни вкладок карты.
 * Окно вставки показывает ровно то, что этой роли показала бы карта.
 */
export function patientCardAccess(db, user) {
  const roles = requireCard(db, user);
  const tabs = {};
  for (const t of PATIENT_CARD_TABS) tabs[t] = patientTabLevel(db, user, t);
  return { roles, tabs };
}

// DOCTOR_CARD_VIA_LINE_V1 — переехало сюда из rpc/patient-doc-sources.js без изменений.
const posInt = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const CABINET_SECTION = 'consultation';

/**
 * PASTE_SOURCES_V1 (ревью M3) — окно вставки по ТЕКУЩЕЙ строке кабинета.
 * Роль с кабинетом врача, но без раздела «Пациенты», видит документы пациента
 * той строки, которую кабинет ей открывает. PASTE_SOURCES_V1 (полировка 3.21.0,
 * п. 12; ревью R-L1) — что именно пускает:
 *   • строка — не товар, своего здания (vs.sync_origin пуст), не отменена, не снята
 *     и не возвращена (status 'cancelled' / 'removed' / 'refunded' и отметка возврата
 *     pay_refund_releases 'out' у строки без счёта — K5);
 *   • визит строки — своего здания (v.sync_origin пуст), не отменён и не «не пришёл»;
 *   • строка назначена этому человеку (у администратора — любая с исполнителем).
 * Лабораторные и процедурные строки самого человека пускаются тоже: это НЕ ровно
 * отбор «Мои услуги» (views/consultation.js loadServices), а его границы по зданию,
 * отмене и исполнителю — данных шире, чем роль и так читает, окно не открывает.
 * Пациент запроса — пациент строки; иначе null. Уровни вкладок и реестр таблиц — те
 * же, что у карты.
 */
const LINE_GONE = ['cancelled', 'removed', 'refunded'];   // PASTE_SOURCES_V1 (полировка, п. 12)
export function cabinetLineAccess(db, user, pid, vsId) {
  if (!pid || !vsId || !user) return null;
  if (!canViewSection(db, user, CABINET_SECTION)) return null;
  const roles = effectiveRoles(user);
  if (!canRead('patients', roles)) return null;
  const vsOrigin = hasColumn(db, 'visit_services', 'sync_origin') ? 'vs.sync_origin' : 'NULL';
  const vOrigin = hasColumn(db, 'visits', 'sync_origin') ? 'v.sync_origin' : 'NULL';   // полировка, п. 12
  const refunded = hasColumn(db, 'pay_refund_releases', 'line_id')
    ? `(vs.invoice_item_id IS NULL AND EXISTS (SELECT 1 FROM pay_refund_releases prr WHERE prr.kind = 'out' AND prr.line_id = vs.id))`
    : '0';
  const line = db.prepare(`SELECT vs.doctor_id, vs.status, vs.clinic_item_id, ${vsOrigin} AS vs_origin, v.patient_id,
         v.status AS visit_status, ${vOrigin} AS v_origin, ${refunded} AS refunded
      FROM visit_services vs JOIN visits v ON v.id = vs.visit_id WHERE vs.id = ?`).get(vsId);
  if (!line || Number(line.patient_id) !== pid || LINE_GONE.includes(line.status) || line.clinic_item_id != null || line.vs_origin != null) return null;
  // PASTE_SOURCES_V1 (полировка, п. 12) — визит отменён / «не пришёл» / другого здания; строка возвращена.
  if (line.visit_status === 'cancelled' || line.visit_status === 'no_show' || line.v_origin != null || Number(line.refunded) === 1) return null;
  const me = posInt(user.id);
  const assigned = line.doctor_id != null && Number(line.doctor_id) === me;
  if (!assigned && !(roles.includes('admin') && line.doctor_id != null)) return null;
  const tabs = {};
  for (const t of PATIENT_CARD_TABS) tabs[t] = patientTabLevel(db, user, t);
  return { roles, tabs };
}


function patientId(args) {
  const id = Number(args && args.patient_id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('Не указан пациент.', 400);
  return id;
}

// SELECT только по колонкам реестра: обработчик не может отдать больше, чем
// отдаёт /api/db той же роли.
const cols = (t, alias) => readableColumns(t).map((c) => alias + '."' + c + '"').join(', ');
const pick = (row, list) => { const out = {}; for (const c of list) out[c] = row[c] ?? null; return out; };

// «Деталь» закрыта → карта всё равно должна знать, ЧЬЯ она: имя, номер карты и
// пол показывает уже СПИСОК пациентов, из которого человек сюда и пришёл.
// Всё остальное — адрес, паспорт, почта, страховка, контакты, заметки — это
// содержимое закрытой вкладки, и его здесь нет.
// Телефон здесь тоже: он стоит в СПИСКЕ пациентов и в поиске, то есть закрытая
// «Деталь» его всё равно не спрятала бы, а без него нельзя записать визит с
// карты (мастер визита передаёт его дальше).
const IDENTITY_COLUMNS = Object.freeze([
  'id', 'mrn', 'full_name', 'first_name', 'last_name', 'middle_name',
  'gender', 'date_of_birth', 'phone', 'branch_id', 'active', 'registration_date',
]);

const inClause = (n) => Array(n).fill('?').join(',');

// ---------------------------------------------------------------------------
// PATIENT_FILE_ATTACH_V1 — ФАЙЛЫ ПАЦИЕНТА.
//
// ГДЕ ОНИ ЛЕЖАТ. <dataDir>/storage/clinic-docs/patients/<id>/docs/<ключ>, то
// есть внутри той же папки данных, что и easymed.db, — на компьютере клиники и
// нигде больше. Это оффлайн-продукт: облачного ведра нет и не будет.
//
// ИМЯ НА ДИСКЕ ОБЕЗЛИЧЕНО (<время>-<случайное>-<обеззараженное имя>): имя,
// которое дал файлу человек, живёт в БАЗЕ (file_name) и показывается в карте,
// а на диске стоит ключ, который нельзя угадать и который не столкнётся со
// вторым файлом того же имени.
//
// ЧТО СЧИТАЕТСЯ ПУТЁМ ДОКУМЕНТА ЭТОГО ПАЦИЕНТА. Ровно `patients/<id>/docs/<имя>`
// — та же форма, которую отдельно проверяет routes/storage.js. Проверяется
// ЗДЕСЬ ТОЖЕ, потому что строка в базе — это то, по чему файл потом читают:
// пустив в file_path чужой путь, можно было бы приделать к своему пациенту
// чужой скан.
const DOC_PREFIX = (patientId) => 'patients/' + patientId + '/docs/';

const storageRoot = () => path.join(getDataDir(), 'storage', 'clinic-docs');

/**
 * Лежит ли файл на ЭТОМ компьютере. Пустой file_path (заключение из кабинета
 * врача — оно в body, не в файле) считается «вопрос не про файл» и не
 * помечается недоступным.
 */
export function fileOnThisMachine(filePath) {   // PASTE_SOURCES_V1 — и для вкладки «Файлы» окна вставки
  if (!filePath) return true;
  const rel = String(filePath);
  if (rel.includes('..') || rel.includes('\\') || rel.includes('\0')) return false;
  const abs = path.resolve(storageRoot(), ...rel.split('/').filter(Boolean));
  const root = path.resolve(storageRoot());
  if (abs !== root && !abs.startsWith(root + path.sep)) return false;
  try { return fs.statSync(abs).isFile(); } catch { return false; }
}

function parseJson(v) {
  if (v == null || typeof v !== 'string') return v ?? null;
  try { return JSON.parse(v); } catch { return v; }
}

/**
 * Всё содержимое карты пациента одним ответом — по вкладкам, которые роли
 * выданы. Закрытая вкладка приходит как null, а её уровень — в `tabs`, чтобы
 * экран мог ОБЪЯСНИТЬ отказ, а не молча недосчитаться вкладки.
 */
export function patientCard(db, args, user) {
  // DOCTOR_CARD_VIA_LINE_V1 (2026-11-23, владелец: «if we close the patients in the doctors role in the
  // workplace there is button of the patient card. we need to open it for this doctor, and for this
  // patient even if patients list is not available for the doctors») — роль с кабинетом врача, но без
  // раздела «Пациенты», открывает карту ПАЦИЕНТА СВОЕЙ СТРОКИ: экран кабинета присылает via_line (строку,
  // которую кабинет ей открыл), и её проверяет то же правило, что окно «Вставить результаты»
  // (cabinetLineAccess: строка назначена ему, пациент тот же, не отменена и не возвращена, визит живой,
  // своё здание). Такая карта — ТОЛЬКО ДЛЯ ЧТЕНИЯ: вкладки не выше «просмотра», «Счёт» закрыт, долга
  // нет; правки карты (patient_card_save, документы, услуги) по-прежнему требуют раздела «Пациенты».
  let roles;
  let viaLine = false;
  let via = null;
  try {
    roles = requireCard(db, user);
  } catch (e) {
    if (!(e instanceof RpcError) || e.status !== 403) throw e;
    via = cabinetLineAccess(db, user, posInt(args && args.patient_id), posInt(args && args.via_line));
    if (!via) throw e;
    roles = via.roles;
    viaLine = true;
  }
  const id = patientId(args);

  const tabs = {};
  for (const t of PATIENT_CARD_TABS) {
    const lvl = patientTabLevel(db, user, t);
    tabs[t] = !viaLine ? lvl : (t === 'billing' || lvl === 'none' ? 'none' : 'view');
  }

  const full = db.prepare('SELECT ' + cols('patients', 'p') + ' FROM patients p WHERE p.id = ?').get(id);
  if (!full) throw new RpcError('Пациент не найден.', 404);

  const seeDetails = tabs.details !== 'none';
  const out = {
    tabs,
    caps: PATIENT_TAB_CAPS,
    via_line: viaLine,   // DOCTOR_CARD_VIA_LINE_V1 — карта открыта из кабинета, только для чтения
    patient: seeDetails ? full : pick(full, IDENTITY_COLUMNS),
    patient_limited: !seeDetails,
    payer_name: null,
    // CATEGORY_DISCOUNT_V1 — категория и её скидка приезжают ВМЕСТЕ с картой:
    // иначе экран спрашивал бы справочник отдельным запросом, мимо той двери,
    // которая решает, видно ли этому сотруднику саму карту.
    category: null,
    // TELEGRAM_PATIENT_BADGE_V1 — состояние Telegram у пациента едет ВМЕСТЕ с
    // картой, как и категория: отдельный запрос был бы вторым местом, где
    // решается «вправе ли этот сотрудник видеть этого пациента».
    telegram: null,
    // DEBT_FLOW_V1 — долг пациента (счета со статусом 'debt': «Оставить как
    // долг» на кассе или выписка из стационара с долгом) едет с картой, чтобы
    // красный бейдж стоял у имени ДО того, как кто-то откроет вкладку «Счёт».
    debt: null,
    visits: null, services: null, lab_orders: null, lab_results: null,
    invoices: null, invoice_items: null, payments: null,
    wallet: null,   // CASHBACK_LIMIT_V1 — баланс и кэшбэк для плиток шапки; null — вкладка «Счёт» закрыта
    docs: null, doc_notes: null,
    history: null,   // PATIENT_HISTORY_TAB_V1 — { admissions, case_files }
    visit_count: null, last_visit_date: null,
    next_visit_date: null,   // LAST_VISIT_TRUE_V1 — ближайшая запись, отдельно от последнего визита
  };
  // Дойдёт ли до человека результат — видно рядом с именем. Ошибку справочника
  // глушим: бейдж это справка, и из-за него карта открываться не перестанет.
  try { out.telegram = telegramPatientStatus(db, { patient_id: id }, user); }
  catch { out.telegram = null; }

  if (!viaLine && canRead('invoices', roles)) {   // DOCTOR_CARD_VIA_LINE_V1 — из кабинета денег карта не показывает
    const d = db.prepare(`
      SELECT COUNT(*) AS n, COALESCE(SUM(total_amount - paid_amount), 0) AS amount
        FROM invoices WHERE patient_id = ? AND status = 'debt'`).get(id);
    out.debt = { amount: Math.round((Number(d.amount) || 0) * 100) / 100, invoices: d.n || 0 };
  }

  if (seeDetails && full.category_id != null) {
    const c = db.prepare('SELECT id, name, discount_percent, active, discount_rates FROM patient_categories WHERE id = ?')
      .get(full.category_id);
    // Снятая с учёта категория показывается, но помечена: пациент в ней
    // числится, а скидки уже не получает — и это надо видеть, а не гадать.
    // Ревью S5 L-3 — rated: у группы ставки по услугам (мигр. 274) — шапка говорит «по
    // услугам»; сами ставки карта не получает.
    if (c) out.category = { id: c.id, name: c.name, discount_percent: Number(c.discount_percent) || 0, active: !!c.active, rated: hasRates(c.discount_rates) };
  }

  if (seeDetails && full.payer_id != null && canRead('payers', roles)) {
    const row = db.prepare('SELECT name FROM payers WHERE id = ?').get(full.payer_id);
    out.payer_name = (row && row.name) || null;
  }

  // Визиты пациента нужны СЕРВЕРУ для всех остальных вкладок (услуги и
  // документы живут под визитом), поэтому читаются всегда — а ОТДАЮТСЯ только
  // если вкладка «Визиты» выдана.
  const visitRows = canRead('visits', roles)
    ? db.prepare('SELECT ' + cols('visits', 'v') + ', du.full_name AS _doctor_name,'
        + ' pp.full_name AS _p_name, pp.mrn AS _p_mrn, pp.phone AS _p_phone'
        + ' FROM visits v'
        + ' LEFT JOIN users du ON du.id = v.doctor_id'
        + ' LEFT JOIN patients pp ON pp.id = v.patient_id'
        + ' WHERE v.patient_id = ? ORDER BY v.visit_date DESC LIMIT 200').all(id)
    : [];
  const visitIds = visitRows.map((v) => v.id);
  const visitDate = new Map(visitRows.map((v) => [v.id, v.visit_date]));

  if (tabs.visits !== 'none') {
    out.visits = visitRows.map((v) => {
      const { _doctor_name, _p_name, _p_mrn, _p_phone, ...rest } = v;
      return {
        ...rest,
        doctor: v.doctor_id ? { id: v.doctor_id, full_name: _doctor_name } : null,
        patients: { id: v.patient_id, full_name: _p_name, mrn: _p_mrn, phone: _p_phone },
      };
    });
    // LAST_VISIT_TRUE_V1 — шапка карты считает по СОСТОЯВШИМСЯ визитам (то же
    // правило, что картотека: domain/visit-summary.js). visits[0] — самая
    // поздняя строка вообще, и будущая запись (или отменённый визит) была
    // «последним визитом». Список вкладки «Визиты» остаётся полным.
    const sum = canRead('visits', roles) ? patientVisitSummary(db, [id]).get(Number(id)) : null;
    out.visit_count = sum ? sum.visit_count : 0;
    out.last_visit_date = sum ? sum.last_visit : null;
    out.next_visit_date = sum ? sum.next_visit : null;
  }

  // Строки услуг читают ТРИ вкладки — «Услуги» (сами строки), «Лаборатория»
  // (к какому заказу относится результат) и «Документы» (подписанные
  // заключения лежат в visit_services.notes).
  const needServices = tabs.services !== 'none' || tabs.labs !== 'none' || tabs.docs !== 'none';
  let vsRows = [];
  if (needServices && visitIds.length && canRead('visit_services', roles)) {
    // HOLDINGS_FIRST_V1 — ТОВАР ПРИЕЗЖАЕТ СО СВОИМ ИМЕНЕМ. Списанный на пациента
    // бинт — такая же строка визита, только с clinic_item_id вместо услуги, и
    // вкладка «Услуги» показывает её наравне с услугами. Без этого соединения
    // у неё нет НИКАКОГО имени: в таблице стоял прочерк, и подтверждение
    // спрашивало «Убрать услугу «—»?» — у строки, где убирают товар. Имя
    // отношения то же, которым его знает реестр (schema-registry.js: embed
    // products по clinic_item_id).
    vsRows = db.prepare('SELECT ' + cols('visit_services', 'vs') + ','
      + ' s.name AS _s_name, s.result_unit AS _s_unit, s.ref_low AS _s_low,'
      + ' s.ref_high AS _s_high, s.is_lab AS _s_is_lab, s.type AS _s_type,'
      + ' s.external_lab AS _s_ext,'   // EXTERNAL_LAB_V1 — подпись «Внешняя лаборатория»
      + ' pr.name AS _pr_name, pr.unit AS _pr_unit,'
      + ' du.full_name AS _d_name,'
      // SVC_REFERRER_COLUMN_V1 — «Направил» рядом с «Врач» во вкладке «Услуги».
      // Направивших ДВА (REFERRAL_LINE_V1): источник самой строки
      // (vs.referred_by_source_id — врач, направивший на ЭТУ услугу) и источник
      // визита (visits.referral_source_id — кто привёл пациента). Платятся оба
      // (domain/line-referral.js lineBeneficiaries), поэтому едут оба.
      + ' lrs.name AS _lref_name, lrs.code AS _lref_code,'
      + ' vv.referral_source_id AS _ref_id, rs.name AS _ref_name, rs.code AS _ref_code'
      + ' FROM visit_services vs'
      + ' LEFT JOIN services s ON s.id = vs.service_id'
      + ' LEFT JOIN products pr ON pr.id = vs.clinic_item_id'
      + ' LEFT JOIN users du ON du.id = vs.doctor_id'
      + ' LEFT JOIN referral_sources lrs ON lrs.id = vs.referred_by_source_id'
      + ' LEFT JOIN visits vv ON vv.id = vs.visit_id'
      + ' LEFT JOIN referral_sources rs ON rs.id = vv.referral_source_id'
      + ' WHERE vs.visit_id IN (' + inClause(visitIds.length) + ')').all(...visitIds);
  }
  const seeReferral = canRead('referral_sources', roles);
  const shapeVs = (r) => {
    const { _s_name, _s_unit, _s_low, _s_high, _s_is_lab, _s_type, _s_ext, _pr_name, _pr_unit, _d_name,
      _lref_name, _lref_code, _ref_id, _ref_name, _ref_code, ...rest } = r;
    return {
      ...rest,
      visit_date: visitDate.get(r.visit_id) || null,
      line_referral: seeReferral && r.referred_by_source_id != null
        ? { id: r.referred_by_source_id, name: _lref_name || '', code: _lref_code || '' } : null,
      visit_referral: seeReferral && _ref_id != null ? { id: _ref_id, name: _ref_name || '', code: _ref_code || '' } : null,
      services: { name: _s_name, result_unit: _s_unit, ref_low: _s_low, ref_high: _s_high, is_lab: _s_is_lab, type: _s_type, external_lab: _s_ext },
      products: r.clinic_item_id ? { name: _pr_name, unit: _pr_unit } : null,
      users: r.doctor_id ? { full_name: _d_name } : null,
    };
  };

  if (tabs.services !== 'none') out.services = vsRows.map(shapeVs);

  if (tabs.labs !== 'none' && vsRows.length && canRead('lab_results', roles)) {
    const vsIds = vsRows.map((r) => r.id);
    const withResults = new Set(db.prepare('SELECT DISTINCT visit_service_id AS id FROM lab_results'
      + ' WHERE visit_service_id IN (' + inClause(vsIds.length) + ')').all(...vsIds).map((x) => x.id));
    // LAB_DOC_NOT_READY_V1 (решение владельца, 3.25.0) — значения отдаются только у
    // ВЫДАННОГО анализа (shared/lab-doc-batches.js labDocIssued: строка подтверждена или
    // с отметкой проверки). Внесённый, но не подтверждённый: заказ в lab_orders есть —
    // вкладки «Лаборатория» и «Документы» называют его «Не готов», — а его строки
    // lab_results не читаются и в ответ не идут.
    const issuedIds = vsRows.filter((r) => withResults.has(r.id) && labDocIssued(r.status, r.verified_at)).map((r) => r.id);
    out.lab_results = issuedIds.length
      ? db.prepare('SELECT ' + cols('lab_results', 'lr') + ' FROM lab_results lr'
        + ' WHERE lr.visit_service_id IN (' + inClause(issuedIds.length) + ')').all(...issuedIds)
      : [];
    // Отдаём ТОЛЬКО те строки услуг, у которых есть результат: вкладка
    // «Лаборатория» — про анализы, а не про весь перечень услуг пациента.
    out.lab_orders = vsRows.filter((r) => withResults.has(r.id)).map(shapeVs);
  }

  if (tabs.billing !== 'none' && canRead('invoices', roles)) {
    const inv = db.prepare('SELECT ' + cols('invoices', 'i') + ' FROM invoices i'
      + ' WHERE i.patient_id = ? ORDER BY i.created_at DESC LIMIT 200').all(id);
    out.invoices = inv;
    const invIds = inv.map((i) => i.id);
    if (invIds.length && canRead('invoice_items', roles)) {
      // Врач строки счёта приезжает вместе со строкой: иначе экрану пришлось бы
      // делать три запроса в обход этой двери.
      out.invoice_items = db.prepare('SELECT ' + cols('invoice_items', 'it')
        + ', s.name AS _s_name, du.full_name AS _doctor_name'
        + ' FROM invoice_items it'
        + ' LEFT JOIN services s ON s.id = it.service_id'
        + ' LEFT JOIN visit_services vs ON vs.invoice_item_id = it.id'
        + ' LEFT JOIN users du ON du.id = vs.doctor_id'
        + ' WHERE it.invoice_id IN (' + inClause(invIds.length) + ') LIMIT 1000').all(...invIds)
        .map((r) => {
          const { _s_name, _doctor_name, ...rest } = r;
          return { ...rest, services: { name: _s_name }, doctor_name: _doctor_name || null };
        });
    }
    if (invIds.length && canRead('payments', roles)) {
      out.payments = db.prepare('SELECT ' + cols('payments', 'pay') + ' FROM payments pay'
        + ' WHERE pay.invoice_id IN (' + inClause(invIds.length) + ') LIMIT 1000').all(...invIds);
    }
  }

  // CASHBACK_LIMIT_V1 — деньги на балансе и кэшбэк: та же вкладка «Счёт», то же
  // правило, что у deposit_balance (patient-data-gate: patient_deposits → billing).
  if (tabs.billing !== 'none' && canRead('patient_deposits', roles)) {
    out.wallet = { ...walletParts(db, id), debt: walletDebt(db, id), cashback_earned: outstandingCashback(db, id) };
  }

  if (tabs.docs !== 'none' && canRead('visit_documents', roles)) {
    // PATIENT_FILE_ATTACH_V1 — к колонкам реестра добавлены свои:
    //   • кто и когда отозвал документ (миграция 105) — карта показывает
    //     отозванные серым, а не прячет: смысл отзыва в том, что запись
    //     остаётся;
    //   • имя того, кто приложил файл — иначе в колонке «Врач» у каждого
    //     загруженного файла стоял бы «—», и спросить «кто это принёс» было
    //     бы не у кого;
    //   • file_available — ЛЕЖИТ ЛИ ФАЙЛ НА ЭТОМ КОМПЬЮТЕРЕ. Ответ считается
    //     здесь, а не в браузере, и он не косметика: файлы не ездят между
    //     зданиями и не попадали в резервную копию до этой работы. Без него
    //     карта показывала бы обычную ссылку, которая молча открывает 404.
    out.docs = db.prepare('SELECT ' + cols('visit_documents', 'd')
      + ', d.voided_at, d.voided_by, d.void_reason'
      + ', au.full_name AS created_by_name, vu.full_name AS voided_by_name'
      + ' FROM visit_documents d'
      + ' LEFT JOIN users au ON au.id = d.created_by'
      + ' LEFT JOIN users vu ON vu.id = d.voided_by'
      + ' WHERE d.patient_id = ? ORDER BY d.created_at DESC LIMIT 300').all(id)
      .map((r) => ({ ...r, body: parseJson(r.body), file_available: fileOnThisMachine(r.file_path) }));
    // Подписанные заключения кабинета врача живут в visit_services.notes.
    // PRINT_VISIT_DATE_V1 (ревью-2) — день визита едет НА СТРОКЕ заключения: перепечатка
    // записи без архива датирует лист днём визита, а роль с «Документами», но без «Услуг»,
    // иначе его не знала (вкладка «Услуги» ей не приходит).
    out.doc_notes = vsRows
      .filter((r) => r.notes != null && r.notes !== '')
      .map((r) => ({
        id: r.id, notes: r.notes,
        doctor_id: r.doctor_id ?? null,   // DOC_HISTORY_V1 — врач строки: кому карта показывает «Историю изменений»
        visit_date: visitDate.get(r.visit_id) || null,
        services: { name: r._s_name },
        users: { full_name: r._d_name },
      }));
  }

  // PATIENT_HISTORY_TAB_V1 — «История»: госпитализации пациента и подшитые
  // истории болезни (visit_documents.doc_type = 'case_file', снимок целиком —
  // печать берёт ЕГО, а не собирает заново; см. admissionCaseFileSave).
  if (tabs.history !== 'none') {
    const admissions = db.prepare(`
      SELECT a.id, a.admission_no, a.status, a.admitted_at, a.discharged_at, a.department, a.discharge_outcome,
             w.name AS ward_name, b.code AS bed_code, doc.full_name AS attending_name
        FROM admissions a
        LEFT JOIN wards w ON w.id = a.ward_id
        LEFT JOIN beds b ON b.id = a.bed_id
        LEFT JOIN users doc ON doc.id = a.attending_doctor_id
       WHERE a.patient_id = ?
       ORDER BY COALESCE(a.admitted_at, a.created_at) DESC, a.id DESC
       LIMIT 100`).all(id);
    const caseFiles = db.prepare(`
      SELECT d.id, d.title, d.body, d.created_at, u.full_name AS created_by_name
        FROM visit_documents d
        LEFT JOIN users u ON u.id = d.created_by
       WHERE d.patient_id = ? AND d.doc_type = 'case_file' AND d.voided_at IS NULL
       ORDER BY d.created_at DESC
       LIMIT 100`).all(id).map((r) => {
      const body = parseJson(r.body);
      const cover = (body && body.cover) || {};
      return {
        id: r.id, title: r.title, created_at: r.created_at, created_by_name: r.created_by_name,
        admission_id: cover.id || null, admission_no: cover.admission_no || null,
        complete: body ? !!body.complete : null,
        gaps: body && Array.isArray(body.gaps) ? body.gaps.length : 0,
        body,
      };
    });
    out.history = { admissions, case_files: caseFiles };
  }

  return out;
}

// ---------------------------------------------------------------------------
// ЗАПИСЬ. Та же дверь и та же проверка, только уровнем выше: «Редактирование»
// для правки, «Удаление» для удаления. Реестр таблиц проверяется ВТОРЫМ шагом
// (canWrite + writableColumns), чтобы вкладка не могла выдать роли больше, чем
// ей вообще положено: право вкладки СУЖАЕТ, оно ничего не расширяет.
// ---------------------------------------------------------------------------

function requireView(db, user, tab) {
  if (patientTabLevel(db, user, tab) === 'none') throw tabError(DENIED_TEMPLATE, tab);
}

function requireEdit(db, user, tab) {
  requireView(db, user, tab);
  if (!canEditPatientTab(db, user, tab)) {
    throw tabError('У вас доступ «Только просмотр» на вкладке «{tab}».'
      + ' Изменение открывает администратор клиники в «Настройки» → «Роли».', tab);
  }
}

function requireDelete(db, user, tab) {
  requireEdit(db, user, tab);
  if (!PATIENT_TAB_CAPS[tab] || !PATIENT_TAB_CAPS[tab].del) {
    throw tabError('На вкладке «{tab}» удаление не предусмотрено.', tab, 400);
  }
  if (!canDeletePatientTab(db, user, tab)) {
    throw tabError('Удаление на вкладке «{tab}» вашей роли не выдано.'
      + ' Право «Удаление» открывает администратор клиники в «Настройки» → «Роли».', tab);
  }
}

/** Гарды для чужих RPC (index.js): строку услуги правит и удаляет вкладка «Услуги». */
export function requireServicesEdit(db, user)   { requireCard(db, user); requireEdit(db, user, 'services'); }
export function requireServicesDelete(db, user) { requireCard(db, user); requireDelete(db, user, 'services'); }

function assertWrite(table, op, roles) {
  if (!canWrite(table, op, roles)) throw new RpcError('Недостаточно прав для этого действия.', 403);
}

/** Правка анкеты/отметок/плательщика пациента — вкладка «Деталь». */
// EMPTY_ID_IS_NULL_V1 — является ли колонка ССЫЛКОЙ на другую таблицу.
// Спрашиваем базу (PRAGMA foreign_key_list) и запоминаем ответ: список внешних
// ключей меняют миграции, и вторая его копия в коде разошлась бы с первой.
const _fkCache = new Map();
function isForeignKeyColumn(db, table, col) {
  let set = _fkCache.get(table);
  if (set === undefined) {
    try {
      const rows = db.prepare(`PRAGMA foreign_key_list("${String(table).replace(/"/g, '')}")`).all();
      set = new Set((rows || []).map((r) => r.from));
    } catch { set = new Set(); }
    _fkCache.set(table, set);
  }
  return set.has(col);
}

export function patientCardSavePatient(db, args, user) {
  const roles = requireCard(db, user);
  requireEdit(db, user, 'details');
  const id = patientId(args);
  assertWrite('patients', 'update', roles);

  const allowed = new Set(writableColumns('patients', 'update'));
  const values = (args && args.values && typeof args.values === 'object') ? args.values : {};
  const set = [];
  const params = [];
  for (const [k, v] of Object.entries(values)) {
    if (!allowed.has(k)) continue;
    set.push('"' + k + '" = ?');
    // EMPTY_ID_IS_NULL_V1 — то же правило, что у компилятора запросов: пустой
    // выбор в ссылочной колонке это NULL, а не ссылка на строку с пустым id
    // (иначе «FOREIGN KEY constraint failed» при сохранении карты). Ссылки
    // спрашиваем у базы — `national_id` (ПИНФЛ) ссылкой не является.
    const empty = v === undefined || (v === '' && isForeignKeyColumn(db, 'patients', k));
    params.push(empty ? null : v);
  }
  if (!set.length) throw new RpcError('Нечего сохранять.', 400);
  params.push(id);
  db.prepare('UPDATE patients SET ' + set.join(', ') + ' WHERE id = ?').run(...params);
  return db.prepare('SELECT ' + cols('patients', 'p') + ' FROM patients p WHERE p.id = ?').get(id);
}

/**
 * Загрузка документа в карту — вкладка «Документы».
 *
 * PATIENT_FILE_ATTACH_V1 — сюда приходит строка ПОСЛЕ того, как байты уже
 * легли в хранилище (POST /api/storage). Поэтому здесь три вещи, которых
 * раньше не было, и каждая закрывает свой способ получить строку, которой
 * нельзя верить:
 *
 *   1. АВТОРА СТАВИТ СЕРВЕР. `created_by` брался из тела запроса, то есть
 *      подписаться под чужим именем можно было одним curl'ом. Кто приложил
 *      файл — это то, ради чего запись вообще ведётся; такое не спрашивают у
 *      клиента. Тот же довод, что у cashier_id в кассе.
 *   2. ФАЙЛ ДОЛЖЕН БЫТЬ ЭТОГО ПАЦИЕНТА И ДОЛЖЕН СУЩЕСТВОВАТЬ. Иначе в карте
 *      появлялась бы строка, которая либо открывает чужой скан, либо не
 *      открывает ничего.
 *   3. ПРЕДЕЛЫ ПРОВЕРЯЮТСЯ ЗАНОВО (размер и тип) — теми же правилами, по
 *      которым отказывает браузер и маршрут хранилища.
 */
export function patientCardAddDocument(db, args, user) {
  // ADMIN_ACT_AS_V1 (ревью безопасности, HIGH 2) — документ врача (заключение,
  // протокол …) от чужого имени в карту не кладут: его отдают пациенту с автором-врачом.
  // Ревью-2 (LOW 1) — и документ с текстом любого вида: карта открывает его бланком заключения.
  const docRow = args && args.row && typeof args.row === 'object' ? args.row : {};
  refuseDoctorDocWhileActing(user, docRow.doc_type, docRow.body);
  const roles = requireCard(db, user);
  requireEdit(db, user, 'docs');
  const id = patientId(args);
  assertWrite('visit_documents', 'insert', roles);

  const allowed = new Set(writableColumns('visit_documents', 'insert'));
  const row = (args && args.row && typeof args.row === 'object') ? args.row : {};

  const filePath = row.file_path == null ? '' : String(row.file_path);
  if (filePath) {
    if (!filePath.startsWith(DOC_PREFIX(id)) || filePath.slice(DOC_PREFIX(id).length).includes('/')) {
      throw new RpcError('Файл не относится к этому пациенту.', 400);
    }
    const bad = patientFileRefusal({ name: row.file_name || filePath, size: row.file_size });
    if (bad) {
      // Код обработчика важнее статусного: по нему экран узнаёт СВОЙ отказ
      // (routes/rpc.js кладёт e.code в ответ как есть).
      const err = new RpcError(refusalText(bad), bad.code === 'file_too_large' ? 413 : 415);
      err.code = bad.code;
      throw err;
    }
    if (!fileOnThisMachine(filePath)) {
      throw new RpcError('Файл не загрузился — попробуйте ещё раз.', 400);
    }
  }

  const keys = ['patient_id'];
  const params = [id];
  for (const [k, v] of Object.entries(row)) {
    // created_by приходит от сервера (ниже), а не из тела запроса.
    if (!allowed.has(k) || k === 'patient_id' || k === 'created_by') continue;
    keys.push(k);
    params.push(v === undefined ? null : (v !== null && typeof v === 'object' ? JSON.stringify(v) : v));
  }
  const uid = user && user.id != null ? Number(user.id) : null;
  keys.push('created_by');
  params.push(Number.isInteger(uid) && uid > 0 ? uid : null);

  const sql = 'INSERT INTO visit_documents (' + keys.map((k) => '"' + k + '"').join(', ') + ')'
    + ' VALUES (' + keys.map(() => '?').join(', ') + ')';
  const info = db.prepare(sql).run(...params);
  return { id: info.lastInsertRowid };
}

/**
 * ОТЗЫВ документа — вкладка «Документы», уровень «Удаление».
 *
 * PATIENT_FILE_ATTACH_V1 — РАНЬШЕ ЭТО БЫЛО НАСТОЯЩЕЕ УДАЛЕНИЕ: строка
 * исчезала из visit_documents, а карта следом звала DELETE /api/storage и
 * стирала файл. Клиническую запись в этом продукте не стирают нигде: отметку
 * медсестры гасит voided_at (093), счёт аннулируется в 'void', результат
 * анализа не удаляется вовсе. Скан направления — такая же запись, и вопрос
 * «а куда делся документ, который вчера был» должен иметь ответ.
 *
 * Поэтому: строка остаётся, помечается voided_at/voided_by/void_reason и
 * перестаёт открываться (routes/storage.js отвечает 410 на файл отозванного
 * документа). Файл на диске НЕ трогаем — отзыв это решение клиники, а не
 * команда уничтожить содержимое.
 *
 * Имя `patientCardDeleteDocument` сохранено: под ним RPC зарегистрирован и
 * его зовут уже установленные у клиник сборки.
 */
export function patientCardDeleteDocument(db, args, user) {
  const roles = requireCard(db, user);
  requireDelete(db, user, 'docs');
  // V3120_FIX (F2) — табличного удаления документа больше нет вовсе
  // (schema-registry: visit_documents.delete — никому). Отзыв — это действие
  // ЭТОГО обработчика, и роли у него свои: те же, что были у удаления.
  if (!roles.some((r) => DOC_VOID_ROLES.includes(r))) throw new RpcError('Недостаточно прав для этого действия.', 403);
  const docId = Number(args && args.document_id);
  if (!Number.isInteger(docId) || docId <= 0) throw new RpcError('Не указан документ.', 400);
  const row = db.prepare('SELECT id, patient_id, file_path, voided_at FROM visit_documents WHERE id = ?').get(docId);
  if (!row) throw new RpcError('Документ не найден.', 404);
  if (row.voided_at) return { id: docId, voided_at: row.voided_at, already: true };

  const reason = String((args && args.reason) || '').trim().slice(0, 500) || null;
  const uid = user && user.id != null ? Number(user.id) : null;
  db.prepare("UPDATE visit_documents SET voided_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),"
    + ' voided_by = ?, void_reason = ? WHERE id = ?')
    .run(Number.isInteger(uid) && uid > 0 ? uid : null, reason, docId);
  const after = db.prepare('SELECT voided_at FROM visit_documents WHERE id = ?').get(docId);
  return { id: docId, voided_at: after.voided_at, file_path: row.file_path || null };
}

/**
 * Смена врача в строке услуги — вкладка «Услуги».
 *
 * V3120_FIX (M2) — врач строки — это чьи-то деньги: по нему считается оплата
 * врача (reports.js). Поэтому, кроме права вкладки:
 *   • строку, уже попавшую в счёт, не трогаем — доля врача по ней посчитана
 *     от оплаты, и сменить исполнителя значит переписать начисление задним
 *     числом (снять строку со счёта можно в кассе);
 *   • строку месяца, начисления которого закрыты («Оплата врачей → Закрыть
 *     месяц», миграция 163), не трогаем тем более;
 *   • новый исполнитель — живой сотрудник, который услуги оказывает (врач,
 *     медсестра, лаборант), а не кассир и не номер, которого нет: раньше
 *     несуществующий id отвечал голой ошибкой внешнего ключа (500).
 * Это единственная дверь: /api/db колонку doctor_id больше не пишет.
 */
export function patientCardSetServiceDoctor(db, args, user) {
  const roles = requireCard(db, user);
  requireEdit(db, user, 'services');
  assertWrite('visit_services', 'update', roles);
  const vsId = Number(args && args.visit_service_id);
  if (!Number.isInteger(vsId) || vsId <= 0) throw new RpcError('Не указана строка услуги.', 400);
  const rawDoctor = args && args.doctor_id;
  const doctorId = rawDoctor != null && rawDoctor !== '' ? Number(rawDoctor) : null;
  if (doctorId !== null && (typeof rawDoctor === 'boolean' || !Number.isInteger(doctorId) || doctorId <= 0)) {
    throw new RpcError('Исполнитель указан неверно.', 400);
  }
  // PAY_MONTH_LOCAL_V1 (3.22.0, ревью) — месяц визита и строки — МЕСТНЫЙ (как
  // pay_periods.month и закрытие месяца), а не UTC-срез метки: визит в 02:00 по
  // местному 1-го числа в UTC ещё в прошлом месяце.
  const line = db.prepare(`SELECT vs.id, vs.invoice_item_id,
             ${localMonth('v.visit_date')} AS visit_month, ${localMonth('vs.created_at')} AS line_month
      FROM visit_services vs LEFT JOIN visits v ON v.id = vs.visit_id WHERE vs.id = ?`).get(vsId);
  if (!line) throw new RpcError('Строка услуги не найдена.', 404);
  if (line.invoice_item_id != null) {
    throw new RpcError('Услуга уже в счёте — исполнителя в ней не меняют: по ней начисляется оплата врача. Сначала уберите строку из счёта в кассе.', 409);
  }
  const months = [...new Set([line.visit_month, line.line_month].filter(Boolean))];
  for (const m of months) {
    if (db.prepare('SELECT 1 FROM pay_periods WHERE month = ?').get(m)) {
      throw new RpcError('Начисления врачам за этот месяц закрыты — исполнителя услуги уже не меняют.', 409);
    }
  }
  if (doctorId !== null) {
    const who = db.prepare('SELECT id, role, is_active, is_doctor, extra_roles FROM users WHERE id = ?').get(doctorId);
    if (!who) throw new RpcError('Такого сотрудника нет.', 400);
    if (!who.is_active) throw new RpcError('Этот сотрудник уволен или отключён — выберите работающего исполнителя.', 400);
    let extra = [];
    try { const p = JSON.parse(who.extra_roles || '[]'); if (Array.isArray(p)) extra = p; } catch { extra = []; }
    const theirRoles = effectiveRoles({ role: who.role, extra_roles: extra });
    if (!who.is_doctor && !theirRoles.some((r) => PERFORMER_ROLES.includes(r))) {
      throw new RpcError('Исполнителем услуги может быть врач, медсестра или лаборант.', 400);
    }
  }
  // DUP_STOP_V1 — консультация к врачу, у которого этот вид уже назначен в визите, — повтор.
  const vsNow = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
  const orders = assertChangedOrder(db, vsNow, { ...vsNow, doctor_id: doctorId }, { user, reason: repeatReasonArg(args) });
  db.prepare('UPDATE visit_services SET doctor_id = ? WHERE id = ?').run(doctorId, vsId);
  logRepeatOrders(db, orders, user);   // DUP_STOP_V1
  return { id: vsId, doctor_id: doctorId };
}

/**
 * SVC_REFERRER_COLUMN_V1 — «Направил» строки услуги, вкладка «Услуги» карты.
 *
 * Владелец (2026-11-07): «next to the doctor put referral doctor and when editing
 * button is pressed make possible to edit referral doctor too». Направивший строки
 * (visit_services.referred_by_source_id, REFERRAL_LINE_V1) ставился только при
 * ВСТАВКЕ строки (штамп реестра, domain/line-referral.js), и ошибку стойки — не тот
 * врач в «Кто направил» — поправить было негде: /api/db колонку не пишет. Это та
 * дверь. Правила — те же, что у штампа для стойки, плюс те, что у смены врача:
 *   • меняет только стойка (администратор, регистратура): источник строки платит
 *     деньги, и врач не назначает их себе или коллеге (lineReferralStamp читает у
 *     врача только его собственный источник);
 *   • источник существует и включён; пусто — «никто не направлял эту услугу»;
 *   • своя строка — врач не направляет сам к себе: штамп в этом случае молча
 *     ставит пусто, а здесь человек выбрал руками, и ответить надо словами;
 *   • месяц, начисления которого закрыты (pay_periods), не трогаем: бонус
 *     направившего-врача входит в «Зарплаты врачей», закрытое не переписывается.
 * Направивший ВИЗИТА (visits.referral_source_id) здесь не меняется — у него своя
 * дверь в окне визита (visit_set_referral_source).
 *
 * REFERRAL_LINE_EXTERNAL_GUARD_V1 (3.22.0, ревью) — источник, которому за эту строку
 * не заплатят, не ставится: внешний партнёр строки к внешнему направившему визита
 * (иначе карточки пациента) не добавляется (lineBeneficiaries,
 * EXTERNAL_LINE_ADDS_TO_EXTERNAL_BASE = false), и карта показала бы нового партнёра,
 * а «Рефералы» платили бы прежнему. Отказ 409 называет, где менять: окно визита.
 *
 * REFERRAL_LINE_AUDIT_V1 (3.22.0, ревью) — каждая смена пишет строку журнала
 * пациента (patient_activity_log): прежний и новый направивший, кто сменил; при
 * входе «от имени» — с именем администратора (actingActorName).
 */
export function patientCardSetLineReferrer(db, args, user) {
  requireCard(db, user);
  requireEdit(db, user, 'services');
  if (!isDeskActor(user)) {
    throw new RpcError('Направившего услуги меняют регистратура или администратор.', 403);
  }
  const vsId = Number(args && args.visit_service_id);
  if (!Number.isInteger(vsId) || vsId <= 0) throw new RpcError('Не указана строка услуги.', 400);
  const raw = args ? args.referral_source_id : undefined;
  if (raw === undefined) throw new RpcError('Не указан источник направления (пусто — никто не направлял).', 400);
  const sourceId = raw === null || raw === '' ? null : Number(raw);
  if (sourceId !== null && (typeof raw === 'boolean' || !Number.isInteger(sourceId) || sourceId <= 0)) {
    throw new RpcError('Источник направления указан неверно.', 400);
  }
  const run = db.transaction(() => {
    // REFERRAL_LINE_EXTERNAL_GUARD_V1 — и направивший визита (иначе карточки пациента),
    // тем же COALESCE, что у отчёта «Рефералы» (reports.js itemRowsQuery).
    // REFERRAL_LINE_AUDIT_V1 — пациент, визит и название строки — для журнала.
    // PAY_MONTH_LOCAL_V1 (3.22.0, ревью) — месяцы визита, строки и СЧЁТА строки —
    // местные, как у выплаты и закрытия месяца. Вознаграждение направившему
    // датируется счётом (reports.js: date — местный день счёта), а месяцы закрывают
    // и не по порядку: строка открытого месяца в счёте закрытого — тоже отказ.
    const line = db.prepare(`SELECT vs.id, vs.doctor_id, vs.referred_by_source_id,
               ${localMonth('v.visit_date')} AS visit_month, ${localMonth('vs.created_at')} AS line_month,
               ${localMonth('i.created_at')} AS invoice_month,
               v.id AS visit_id, v.patient_id,
               rs.id AS base_id, rs.name AS base_name, rs.doctor_id AS base_doctor_id,
               COALESCE(s.name, ct.name_ru, ct.name, pr.name, '') AS service
          FROM visit_services vs
          LEFT JOIN visits v ON v.id = vs.visit_id
          LEFT JOIN patients pt ON pt.id = v.patient_id
          LEFT JOIN referral_sources rs ON rs.id = COALESCE(v.referral_source_id, pt.referral_source_id)
          LEFT JOIN services s ON s.id = vs.service_id
          LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
          LEFT JOIN products pr ON pr.id = vs.clinic_item_id
          LEFT JOIN invoice_items ii ON ii.id = vs.invoice_item_id
          LEFT JOIN invoices i ON i.id = ii.invoice_id
         WHERE vs.id = ?`).get(vsId);
    if (!line) throw new RpcError('Строка услуги не найдена.', 404);
    if ((line.referred_by_source_id ?? null) === sourceId) return { id: vsId, referred_by_source_id: sourceId };
    const months = [...new Set([line.visit_month, line.line_month, line.invoice_month].filter(Boolean))];
    for (const m of months) {
      if (db.prepare('SELECT 1 FROM pay_periods WHERE month = ?').get(m)) {
        throw new RpcError('Начисления врачам за этот месяц закрыты — направившего услуги уже не меняют.', 409);
      }
    }
    if (sourceId !== null) {
      const src = db.prepare('SELECT id, doctor_id, active FROM referral_sources WHERE id = ?').get(sourceId);
      if (!src || Number(src.active) !== 1) {
        throw new RpcError('Источник направления не найден или выключен — выберите другой.', 400);
      }
      if (src.doctor_id != null && line.doctor_id != null && Number(src.doctor_id) === Number(line.doctor_id)) {
        throw new RpcError('Врач не направляет сам к себе — эту услугу он и выполняет.', 400);
      }
      // REFERRAL_LINE_EXTERNAL_GUARD_V1 — получит ли выбранный источник что-нибудь за
      // эту строку: то же правило, что у отчёта (lineBeneficiaries). Тот же источник
      // или тот же сотрудник, что у визита, получает — через визит.
      const base = line.base_id != null && String(line.base_name || '') !== ''
        ? { id: Number(line.base_id), doctor_id: line.base_doctor_id ?? null } : null;
      const chosen = { id: Number(src.id), doctor_id: src.doctor_id ?? null };
      const same = (a) => Number(a.id) === chosen.id
        || (a.doctor_id != null && chosen.doctor_id != null && Number(a.doctor_id) === Number(chosen.doctor_id));
      if (!lineBeneficiaries(base, chosen, line.doctor_id ?? null).some((b) => same(b.source))) {
        throw new RpcError('Направивший визита — внешний партнёр, и за эту услугу платят ему. Чтобы платить другому партнёру, смените направившего в окне визита.', 409);
      }
    }
    db.prepare('UPDATE visit_services SET referred_by_source_id = ? WHERE id = ?').run(sourceId, vsId);
    logLineReferrerChange(db, line, sourceId, user);   // REFERRAL_LINE_AUDIT_V1
    return { id: vsId, referred_by_source_id: sourceId };
  });
  return run();
}

// REFERRAL_LINE_AUDIT_V1 (3.22.0, ревью) — строка журнала пациента о смене направившего
// строки: прежний → новый (номер, имя, код источника), кто сменил. Номер сотрудника —
// как у сессии; имя при входе «от имени» — «сотрудник (от имени: адм. …)», как в
// журнале счёта. Сводка — хранимая запись журнала (по-русски, как у экранов).
function logLineReferrerChange(db, line, sourceId, user) {
  if (line.patient_id == null) return;
  const fromId = line.referred_by_source_id ?? null;
  const ids = [fromId, sourceId].filter((x) => x != null).map(Number);
  const byId = new Map(ids.length
    ? db.prepare(`SELECT id, name, code FROM referral_sources WHERE id IN (${ids.map(() => '?').join(', ')})`).all(...ids).map((r) => [Number(r.id), r])
    : []);
  const ref = (id) => {
    if (id == null) return null;
    const r = byId.get(Number(id));
    return { id: Number(id), name: r ? r.name : null, code: r ? (r.code || null) : null };
  };
  const from = ref(fromId);
  const to = ref(sourceId);
  const label = (x) => (x ? (x.name || '№ ' + x.id) : '—');
  const actor = user && user.id != null ? db.prepare('SELECT id, full_name, role FROM users WHERE id = ?').get(user.id) : null;
  db.prepare(`INSERT INTO patient_activity_log (patient_id, visit_id, entity_type, entity_id, entity_label, action, summary, detail,
                                               actor_user_id, actor_name, actor_role)
              VALUES (?, ?, 'service', ?, ?, 'referrer_changed', ?, ?, ?, ?, ?)`)
    .run(line.patient_id, line.visit_id ?? null, line.id, line.service || null,
      `Направил: ${label(from)} → ${label(to)}`,
      JSON.stringify({ visit_service_id: line.id, from, to }),
      actor ? actor.id : null,
      actingActorName(user, actor ? actor.full_name : ((user && user.full_name) || null)),
      actor ? actor.role : ((user && user.role) || null));
}

// V3120_FIX (M2) — кто оказывает услуги: те роли, чьё имя печатает чек как
// исполнителя (RECEIPT_DOB_PERFORMER_V1).
const PERFORMER_ROLES = Object.freeze(['doctor', 'head_doctor', 'nurse', 'senior_nurse', 'lab']);

// V3120_FIX (F2) — кто отзывает документ пациента и подписывает протокол в
// кабинете: роли, у которых было табличное удаление visit_documents.
const DOC_VOID_ROLES = Object.freeze(['admin', 'doctor', 'head_doctor']);
// V3121_ROLES — ПОДПИСЬ В КАБИНЕТЕ — ДЕЛО ИСПОЛНИТЕЛЯ, А НЕ ТОЛЬКО ВРАЧА.
// До 3.12 кабинет писал протокол в visit_documents сам, и вставку делали
// администратор, регистратура, врач и медсестра. Клиники дают «Кабинет врача»
// медсестре (массаж, процедуры) и лаборанту (УЗИ, ЭКГ): исполнитель строки —
// они, и в 3.12.0 их протокол молча перестал сохраняться (кабинет пишет отказ
// лишь в консоль). Теперь строку с исполнителем подписывает её исполнитель
// любой роли из PERFORMER_ROLES; строку без исполнителя — врач и медсестра
// (как до 3.12). Чужую строку по-прежнему не подписывает никто, кроме
// администратора; регистратура протоколов не подписывает.
const SIGN_FREE_LINE_ROLES = Object.freeze(['nurse', 'senior_nurse']);
const ARCHIVE_TYPES = Object.freeze(['protocol', 'diag']);

/**
 * V3120_FIX (F2) — ПОДПИСЬ ПРОТОКОЛА / ЗАКЛЮЧЕНИЯ В КАБИНЕТЕ ВРАЧА.
 *
 * Раньше кабинет перед повторной подписью СТИРАЛ прежний протокол строки
 * табличным DELETE (а заодно тем же DELETE любой врач стирал любой документ).
 * Теперь прежний протокол/заключение этой строки ОТЗЫВАЕТСЯ (voided_at,
 * voided_by, void_reason — как отзыв в карте, миграция 105), а новый
 * записывается рядом. Пациент и визит берутся со строки услуги, автор — из
 * сессии: браузер их не выбирает.
 *
 * Подписывает исполнитель строки (или строка без исполнителя) и администратор.
 * args: { visit_service_id, doc_type: 'protocol'|'diag', title, body }
 *
 * CABINET_FIX_V1_R1 (2026-10-02, ревью п. 2) — отзывается только документ ТОГО
 * ЖЕ вида. Раньше подпись отзывала и протокол, и заключение диагностики строки:
 * УЗИ, подписанное «Приёмом» и переподписанное бланком «Диагностика», теряло
 * текст приёма из архива. И пустая подпись (без текста, изображений и рецепта)
 * не отзывает прежний документ того же вида, в котором содержание есть.
 */
// CABINET_FIX_V1_R1 — «есть ли в снимке документа что-то, кроме шапки».
// CABINET_FIX_V1_R2 (ревью 2, п. 7) — не списком ключей текста: список считал
// images:[''] изображением, а текст под любым другим ключом (свой раздел врача,
// dxText, разметка) — пустотой, и такой документ отзывался пустой подписью.
// Теперь содержание — ЛЮБАЯ непустая строка тела (и вложенных списков и
// объектов), кроме шапки: пациент, врач, услуга, даты, порядок разделов,
// отметка подписи, направления из другого модуля. Пустые строки и разметка без
// текста (<br>, пустые <div>) — не содержание; числа и флаги — тоже.
const DOC_HEAD_KEYS = Object.freeze(new Set(['patientName', 'mrn', 'phone', 'dob', 'sex', 'doctorName', 'doctorSpec',
  'service', 'issueDate', 'title', 'radiologist', 'radiologistSpec', 'doctorPhone', 'showDoctor', '__editor',
  'activeFields', 'sectionOrder', 'meta', 'docNo', 'dateIn', 'dateOut', 'study', 'referrals', 'type', 'typeLabel', 'id']));
function docHasContent(body, depth = 0) {
  if (body == null || depth > 8) return false;
  // CABINET_FIX_V1_R3 (F6) — [^<>]*, а не [^>]*: тег не тянется через следующий «<»,
  // и разбор линеен (100 000 «<» без «>» были секундами, 2 МБ — минутами простоя сервера).
  if (typeof body === 'string') return body.replace(/<(?!img\b)[^<>]*>/gi, '').replace(/&nbsp;/g, ' ').trim() !== '';
  if (Array.isArray(body)) return body.some((x) => docHasContent(x, depth + 1));
  if (typeof body === 'object') return Object.keys(body).some((k) => !DOC_HEAD_KEYS.has(k) && docHasContent(body[k], depth + 1));
  return false;
}
export function visitDocumentArchive(db, args, user) {
  // ADMIN_ACT_AS_V1 (R3) — копия ПОДПИСАННОГО документа приёма (её пишет сама
  // подпись, после записи notes): от чужого имени документ не подписывают.
  refuseSignWhileActing(user);
  const roles = effectiveRoles(user);
  // V3121_ROLES — роль проверяется ПОСЛЕ того, как известна строка: подписывает
  // её исполнитель, кем бы он ни был (см. SIGN_FREE_LINE_ROLES ниже).
  if (!roles.some((r) => DOC_VOID_ROLES.includes(r) || SIGN_FREE_LINE_ROLES.includes(r) || PERFORMER_ROLES.includes(r))) {
    throw new RpcError('Подписать документ приёма может врач, который оказывает услугу.', 403);
  }
  const vsId = Number(args && args.visit_service_id);
  if (!Number.isInteger(vsId) || vsId <= 0) throw new RpcError('Не указана строка услуги.', 400);
  const docType = String((args && args.doc_type) || '');
  if (!ARCHIVE_TYPES.includes(docType)) throw new RpcError('Неизвестный вид документа.', 400);
  const title = String((args && args.title) || '').slice(0, 300) || null;
  const body = args && args.body;
  if (body == null || typeof body !== 'object') throw new RpcError('Документ пустой — подписывать нечего.', 400);
  const line = db.prepare(`SELECT vs.id, vs.visit_id, vs.doctor_id, v.patient_id
      FROM visit_services vs LEFT JOIN visits v ON v.id = vs.visit_id WHERE vs.id = ?`).get(vsId);
  if (!line) throw new RpcError('Строка услуги не найдена.', 404);
  const me = user && Number.isInteger(Number(user.id)) ? Number(user.id) : null;
  if (!roles.includes('admin') && line.doctor_id != null && Number(line.doctor_id) !== me) {
    throw new RpcError('Эту услугу оказывает другой врач — подписать её документ может только он.', 403);
  }
  // V3121_ROLES — строку без исполнителя подписывают те, кто и до 3.12 писал
  // протокол из кабинета (врач, медсестра); строку с исполнителем — он сам.
  const performer = line.doctor_id != null && Number(line.doctor_id) === me;
  if (!roles.includes('admin') && !performer && !roles.some((r) => DOC_VOID_ROLES.includes(r) || SIGN_FREE_LINE_ROLES.includes(r))) {
    throw new RpcError('Подписать документ приёма может врач, который оказывает услугу.', 403);
  }
  // REFUND_ANY_V1 — за строку пациенту вернули деньги: новый документ на неё не
  // подписывается (прежние остаются в карте — медицинская запись, и не
  // отзываются). Та же граница — у записи подписи в notes (routes/db.js).
  if (refundedOpenLineIds(db, [vsId]).length) {
    throw Object.assign(new RpcError(REFUNDED_SIGN_REFUSAL, 409), { code: 'refunded_line' });
  }
  const run = db.transaction(() => {
    // CABINET_FIX_V1_R1 — только тот же вид; пустая подпись не заменяет документ с содержанием.
    const prev = db.prepare(`SELECT id, body FROM visit_documents
      WHERE visit_service_id = ? AND doc_type = ? AND voided_at IS NULL`).all(vsId, docType);
    const replaceable = docHasContent(body) ? prev : prev.filter((r) => {
      let b = null;
      try { b = JSON.parse(r.body || 'null'); } catch { b = null; }
      return !docHasContent(b);
    });
    const voidOne = db.prepare(`UPDATE visit_documents SET voided_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), voided_by = ?,
        void_reason = 'Заменён новой подписью'
      WHERE id = ? AND voided_at IS NULL`);
    for (const r of replaceable) voidOne.run(me, r.id);
    const info = db.prepare(`INSERT INTO visit_documents (visit_service_id, visit_id, patient_id, doc_type, title, body, created_by)
      VALUES (?,?,?,?,?,?,?)`).run(vsId, line.visit_id, line.patient_id, docType, title, JSON.stringify(body), me);
    // DOC_HISTORY_V1 — подпись записала документ строки через /api/db (там и его версия);
    // если документ изменился мимо журнала, история догоняется здесь, той же транзакцией.
    ensureDocRevisionCurrent(db, vsId, user);
    return { id: Number(info.lastInsertRowid) };
  });
  return run();
}
