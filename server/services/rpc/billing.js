// Server-side billing RPCs. All money math (subtotals, balances, statuses)
// is computed here from DB rows — client-supplied amounts are never trusted.
// Both handlers run their DB work inside db.transaction(...)() for atomicity.

import { rpcT } from '../server-message.js';   // V3120_I18N — собранные фразы переводятся на экране
import { ensureOpenShift } from './cashier.js';   // SHIFT_AUTO_V2
// CRM_REAL_BOOKING_V1 — платёж на кассе это доказательство, что пациент
// здесь: заочно деньги у окна не появляются. См. шапку crm/visit-status.js.
import { crmInvoiceEvidence, crmVisitEvidence } from '../crm/visit-status.js';
// CRM_CALENDAR_MIRROR_V1 (разбор ревью M6, M1) — строки записи из заявки CRM.
import { pruneAutoLinesOnInvoice, syncLineFromVisit } from '../crm/booking-mirror.js';
import { onVisitLinesAdded, releaseVisitLine, autoTwinFor } from '../crm/one-way.js';   // CRM_ONE_WAY_V1 — касса и строки записи карточки · DUP_STOP_V1 (autoTwinFor)
import { assertOrders, assertChangedOrder, logRepeatOrders, repeatReasonArg } from '../domain/dup-order.js';   // DUP_STOP_V1
import { invoiceStatusFor, idemReplay, idemRemember } from '../domain/money.js';   // V3120_FIX — ключ повтора
// PAY_BASIS_PERFORMED_V1 — «what will the invoice charge for this line» is one
// function, shared with the doctor's pay (rpc/reports.js): own price over the
// catalog, and VISIT_TIER_PRICING_V1 — a line quoted as a second/repeat visit
// keeps that price at the till (the catalog price is the FIRST visit's price).
import { lineUnitPrice, consultationFor, legacyPackageOnlyOff } from '../domain/pricing.js';   // SERVICES_PACKAGES_V1 (ревью C1) — legacyPackageOnlyOff
import { packageLineMoney } from '../../../public/js/shared/package-price.js';   // SERVICES_PACKAGES_V1 — цена в пакете, записанная на строке
import { hasAnyRole, effectiveRoles } from '../roles.js';
import { localDate, localMonth, today } from '../domain/day.js';   // INVOICE_APPEND_V1 (ревью m2) — today
// CASHIER_HEAD_V1 — право кассы «Исправляет услуги в счёте» (cashier.lines).
import { grantAllowsAdminOr, grantAllowsOr, isAdminUser } from '../grants.js';
import { cashierDiscountByRole } from '../gate-fallbacks.js';   // CASHIER_DISCOUNT_V1 — прежнее правило строки «Кассир может давать скидку»
import { floorApplies, groupNote, patientGroupDiscount, resolveDiscountChoice, restDiscountOf } from '../domain/discount-choice.js';   // DISCOUNT_V2
import { ratedChoice, invoiceRateSource, rateInvoiceItems, invoiceFloorBase, deskPartOf, rerateChangedLine, rateReducesOf } from '../domain/discount-rates.js';   // DISCOUNT_RATES_V1; ревью S5 H-1; DISCOUNT_CHANGE_PAID_V1 — rateReducesOf
import { payerPolicyOf, policyDiscount } from '../domain/payer-policy.js';   // INSURANCE_POLICY_V1 — программа страховой на счёте плательщика
import { requireServicesEdit, requireServicesDelete } from './patient-card.js';   // CASHIER_HEAD_V1 (ревью I2) — вкладка «Услуги» у регистратуры/администратора
import { surgeryWithoutBedRefusal } from '../domain/surgery-bed.js';   // CASHIER_HEAD_V1 (ревью I4)
// BILLING_AUDIT_FIX_V1 (B3) — тариф заменённой услуги спрашивается заново.
import { servicePriceQuote, quoteServicePrices, billingTiers } from './service-price-quote.js';   // VISIT_TIER_ATTENDED_V1 — billingTiers: ярус строки решается заново при счёте
// HOLDINGS_FIRST_V1 — «вернуть КАЖДУЮ часть туда, откуда она пришла» живёт в
// одном месте на весь сервер (rpc/inventory.js): подотчёт сотрудника, кабинет,
// отдел, склад. Кольцо импортов здесь такое же, как у billing ↔ cashier строкой
// выше, и по той же причине: обе стороны — объявленные функции, ни одна не
// зовётся при загрузке модуля.
import { restoreSources } from './inventory.js';
import { voidReleasedDoseLines } from './treatment-orders.js';   // V3120_FINAL (S1)
import { issueQueueNumbers } from './queue.js';   // CASHIER_PAID_SWAP_V1 — номер очереди новому врачу сразу
// DEPOSIT_WALLET_V1 — баланс пациента: списание при оплате «с баланса» и
// зачисление при возврате «на баланс» — в той же транзакции, что платёж.
import { spendWallet, creditWallet, moneyDocRefusal, walletBalance, realMoney, walletPaymentParts, WalletError } from '../domain/wallet.js';
// Ревью I4 — возврат откатывает кэшбэк этого счёта.
// CASHBACK_SERVER_V2 — кэшбэк начисляет оплата, возврат его подстраивает.
import { creditCashbackOnPaid, adjustCashbackAfterRefund } from './cashback.js';
import { voidInvoice } from './cashier.js';   // ре-ревью п.9 — отмена после полного возврата на баланс
import { IN_BED_STATUSES } from '../../../public/js/shared/admission-status.js';
// CARD_BALANCE_V1 — подарочная карта / сертификат платит своим остатком.
import { spendCard, returnToCard, CardError, cardClosedByRefund } from '../domain/cards.js';
import { markRefundRelease, refundedLineIds, clearRefundRelease } from '../domain/pay-releases.js';   // PAY_REFUND_V1, FINAL_MONEY_FIX_V1
import { refundedOpenLineIds } from '../domain/pay-releases.js';
import { closeRecommendationsForLines } from '../domain/recommendation-close.js';   // REC_CLOSE_ON_BILL_V1   // REFUND_ANY_V1 — «услуга возвращена»
import { PERFORMED_LINE_STATUSES, lineHasWork } from '../domain/line-work.js';   // REFUND_ANY_V1 (ревью B4) — правило «есть работа», отдаётся дальше ниже
// INPATIENT_MONEY_FIX_V1 — строку проживания счёт узнаёт по той же метке, что
// акт и проживание (одна копия на сервер и браузер).
import { ACCOMMODATION_NOTE_PREFIX, ACCOMMODATION_LABEL } from '../../../public/js/shared/accommodation-line.js';
import { serviceRoute } from '../../../public/js/shared/service-route.js';   // CASHIER_LINE_EDIT_V1 — маршрут услуги у дверей кассы
import { actingActorName } from '../../../public/js/shared/act-as.js';   // ADMIN_ACT_AS_V1 — «сотрудник (от имени: адм. …)» в журнале счёта

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

const CREATE_INVOICE_ROLES = ['admin', 'registrar', 'cashier'];
// REFERRAL_BILL_V1 (2026-09-29) — СЧЁТ ПО ВИЗИТУ ВЫСТАВЛЯЕТ И ВРАЧ.
//
// Владелец: «While we are seeing the patient as a doctor and refer to another
// service or a doctor we cannot see them in the cashier's window. Which means
// flow is broken.» «Направить на услуги» из кабинета заводило строки без
// счёта (INVOICE_ROLE_HONEST_V1, 16.09: «врач счёта не выставляет»), а
// «Приём оплат» кассы строится из одних счетов — пациента касса не видела.
// Решение 29.09: направление врача сразу выставляет неоплаченный счёт.
//
// Только create_invoice_for_visit: счёт стационара и снятие строки из него
// остаются CREATE_INVOICE_ROLES, деньги принимает PAYMENT_ROLES. Врач без
// денежной роли (ни одной из CREATE_INVOICE_ROLES) — без ручной скидки и без
// плательщика (doctorInvoiceRefusal ниже); скидки группы, пакета и тариф
// визита считает сервер, как у всех. Врач-администратор и врач с ролью кассы
// или регистратуры выставляют по своей денежной роли — как раньше.
// Зеркало на экране — visit-wizard.js (DOCTOR_INVOICE_ROLES).
const DOCTOR_INVOICE_ROLES = ['doctor', 'head_doctor'];
const PAYMENT_ROLES = ['admin', 'cashier'];
// DEPOSIT_REVENUE_V1 — 'wallet' — оплата с депозитного баланса пациента. Это
// НЕ приход денег: они пришли раньше, когда касса приняла депозит. Способ
// исключён из выручки и из итога смены (см. shared/payment-methods.js).
// CARD_BALANCE_V1 — 'gift_card' — оплата остатком подарочной карты или
// сертификата (card_id обязателен); тоже не приход (shared/payment-methods.js).
const PAYMENT_METHODS = ['cash', 'card', 'transfer', 'acquiring', 'wallet', 'gift_card'];   // CASHIER_DESIGN_V2 — эквайринг (Payme/Click terminal)

function requireRole(user, allowed) {
  // MULTI_ROLE_SERVER_V1 — extras count too, not the primary role alone.
  if (!hasAnyRole(user, allowed)) {
    throw new RpcError('Вашей роли это действие недоступно.', 403);
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

// DEPOSIT_WALLET_V1 — отказ журнала баланса звучит как отказ этого модуля
// (тот же статус, тот же текст), чтобы экраны читали его одинаково.
function walletGuard(fn) {
  try { return fn(); } catch (e) {
    if (e instanceof WalletError || e instanceof CardError) {
      const r = new RpcError(e.message, e.status);
      if (e.template) { r.template = e.template; r.params = e.params; }   // V3120_I18N
      throw r;
    }
    throw e;
  }
}

// BRANCH_MONEY_NUMBER_V1 — буква ЭТОГО здания, та же, что стоит в номере карты
// пациента (миграция 080). Читается из branch_identity — одной строки, которая
// отвечает на вопрос «какое здание эта установка».
//
// ОТКАЗ, А НЕ МОЛЧАЛИВЫЙ ЗАПАСНОЙ ВАРИАНТ. Выписать номер без буквы значило бы
// вернуться к 'INV-26-00001' — тому самому номеру, который в этот же день
// чеканит соседнее здание; приехав туда, счёт был бы отвергнут UNIQUE-индексом
// и потерян молча, а обнаружилось бы это не здесь, а в чужом отчёте. То же
// решение и по той же причине принял триггер MRN в 080: он РАЗБИРАЕТ
// регистрацию пациента ('branch identity missing'), а не выдаёт карту без
// номера. Строка branch_identity создаётся миграцией 080 и есть у любой
// клиники; её отсутствие — не «старая база», а поломка, и говорить о ней надо
// вслух.
export function branchLetter(db) {
  const row = db.prepare('SELECT letter FROM branch_identity WHERE id = 1').get();
  const letter = row && row.letter ? String(row.letter).toUpperCase() : '';
  if (!/^[A-Z]{1,8}$/.test(letter)) {
    throw new RpcError(
      'Здание не определено: у этой установки нет буквы филиала. Без неё номер счёта'
      + ' совпал бы с номером соседнего здания. Обратитесь в поддержку.', 500);
  }
  return letter;
}

// INV-<буква здания>-<2-digit year>-<5-digit seq>, seq scoped to the current
// year via a dedicated per-year counter table (invoice_counters). This is
// monotonic even if invoices are later deleted or a number is otherwise
// skipped — unlike COUNT(*)+1, which would reuse a number after a deletion.
//
// БУКВА (миграция 088): счета теперь ездят между зданиями, а invoice_number
// объявлен UNIQUE. Два здания со своими счётчиками чеканят один и тот же
// 'INV-26-00001', и приехавший счёт соседа база отвергла бы навсегда. Старые
// номера не переписываются — они на чеках и в бумагах; буква появляется только
// у выданных с этого дня, а нумерация продолжается с того же места.
export function nextInvoiceNumber(db) {
  const year4 = db.prepare("SELECT strftime('%Y','now') AS y").get().y; // e.g. '2026'
  const yy = year4.slice(-2);
  const letter = branchLetter(db);
  db.prepare('INSERT INTO invoice_counters (year, next_seq) VALUES (?, 1) ON CONFLICT(year) DO NOTHING').run(year4);
  const seq = db.prepare('SELECT next_seq FROM invoice_counters WHERE year = ?').get(year4).next_seq;
  db.prepare('UPDATE invoice_counters SET next_seq = next_seq + 1 WHERE year = ?').run(year4);
  return `INV-${letter}-${yy}-${String(seq).padStart(5, '0')}`;
}

// BRANCH_MONEY_GUARD_V1 — ЧУЖИЕ ДЕНЬГИ ТОЛЬКО ДЛЯ ЧТЕНИЯ, и решается это на
// сервере, а не на экране.
//
// С миграции 087 счета, позиции и платежи ездят между зданиями, и в главной
// клинике теперь лежат строки филиала. Их видно — за этим они и едут, — но
// править их отсюда нельзя ни одним способом: сумма, статус и платежи чужого
// счёта живут в том здании, где стоит касса, которая эти деньги взяла. Приняв
// оплату по чужому счёту здесь, клиника получила бы две несовместимые правды об
// одной сумме, а удалив его — стёрла бы работу соседнего здания (тот же исход,
// что описан в f9615ab для строки визита).
//
// Экран кассы это уже запрещает (visit-bill.js, f9615ab), но экран — не
// граница: RPC вызывается по invoice_id, и запрет обязан стоять там, где
// пишется строка.
//
// Филиал НАЗЫВАЕТСЯ теми же словами, что и метки в списках: имя из справочника
// филиалов, если оно приехало, иначе одна буква.
function branchName(db, letter) {
  const tag = String(letter || '').toUpperCase();
  try {
    const row = db.prepare('SELECT name FROM branches WHERE letter = ? COLLATE NOCASE').get(tag);
    if (row && row.name) return `${row.name} (${tag})`;
  } catch { /* справочник филиалов ещё не приехал — хватит буквы */ }
  return tag || 'другого здания';
}

// row — любая строка с колонкой sync_origin (invoices, payments, invoice_items,
// visits, visit_services). what — о чём речь, в родительном падеже.
export function assertOwnBuilding(db, row, what) {
  if (!row || row.sync_origin == null) return;
  throw rpcT(RpcError, '{what} из филиала {branch} — изменить его можно только там.', { what, branch: branchName(db, row.sync_origin) }, 403);
}

/**
 * CATEGORY_DISCOUNT_V1 — процент скидки, закреплённый за категорией пациента.
 *
 * Связь по КЛЮЧУ (`patients.category_id`, миграция 107): переименование
 * категории не рассыпает связь, и сравнивать строки не приходится.
 *
 * Только ДЕЙСТВУЮЩИЕ категории: снятая с учёта категория перестаёт давать
 * скидку — иначе «выключить» её было бы нечем, кроме удаления.
 *
 * Возвращает 0 при любой неопределённости: нет пациента, категория не выбрана,
 * строка справочника удалена, испорченное число. Скидка, взятая из ничего, —
 * это молча потерянные деньги клиники.
 */
export function patientCategoryDiscount(db, patientId) {
  if (!isPositiveInt(patientId)) return 0;
  const cat = db.prepare(
    'SELECT c.discount_percent FROM patients p'
    + ' JOIN patient_categories c ON c.id = p.category_id AND c.active = 1'
    + ' WHERE p.id = ?'
  ).get(patientId);
  const pct = cat ? Number(cat.discount_percent) : 0;
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  // Скидка больше ста процентов — это не подарок, а испорченная строка
  // справочника; счёт от неё не должен уходить в минус.
  return Math.min(pct, 100);
}

// ДД.ММ.ГГГГ для текста отказа — владелец читает даты так.
function ruDay(ymd) {
  const s = String(ymd || '');
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4) : s;
}

/**
 * PACKAGES_V1 — пакет строки визита, проверенный на ЭТОМ визите.
 *
 * Срок пакета — окно ПРЕДЛОЖЕНИЯ (решение владельца 26.09): пакет, выбранный
 * при регистрации, выставляется со своей скидкой только если местный день
 * визита лежит в [valid_from, valid_until] (границы включительно, пустая —
 * без ограничения). Окно выбора на экране показывает только действующие
 * пакеты, но экран — не граница: проверка стоит здесь, где пишутся деньги.
 *
 * Услуга строки обязана входить в пакет — иначе пометка пакета дала бы его
 * скидку любой услуге. Снятый с учёта (active = 0) пакет не отказывает:
 * строка могла быть заведена, пока он был в списке, и снятие — это «больше не
 * предлагать», а не «отменить обещанное пациенту».
 *
 * Возвращает {id, name, pct} или null (у строки пакета нет / пакет удалён).
 */
function linePackage(db, row, visitDay, cache) {
  if (row.package_id == null) return null;
  let pkg = cache.get(row.package_id);
  if (pkg === undefined) {
    pkg = db.prepare('SELECT id, name, service_ids, discount_percent, valid_from, valid_until FROM service_templates WHERE id = ?')
      .get(row.package_id) || null;
    cache.set(row.package_id, pkg);
  }
  if (!pkg) return null;
  if ((pkg.valid_from && visitDay < pkg.valid_from) || (pkg.valid_until && visitDay > pkg.valid_until)) {
    const window = pkg.valid_from && pkg.valid_until ? `с ${ruDay(pkg.valid_from)} по ${ruDay(pkg.valid_until)}`
      : pkg.valid_from ? `с ${ruDay(pkg.valid_from)}` : `по ${ruDay(pkg.valid_until)}`;
    throw new RpcError(`Пакет «${pkg.name}» действует ${window}, а визит — ${ruDay(visitDay)}. `
      + 'Уберите услуги пакета из визита или выберите действующий пакет.', 400);
  }
  // SERVICES_PACKAGES_V1 (ревью шага 6, C3) — строка с ценой пакета, записанной
  // при записи (domain/package-lines.js), держит её (Р4): состав пакета,
  // поменянный после записи, счёт не запирает — доля врача и «Ждут счёта» берут
  // ту же записанную цену. Состав проверяется у строки без записанной цены и при
  // заведении строки (packageStampRefusal — строка там ещё без цены). Срок пакета
  // по дню визита — как прежде, выше.
  const stamped = row.package_price != null && row.package_full != null;
  let ids = [];
  try { ids = JSON.parse(pkg.service_ids || '[]'); } catch { ids = []; }
  if (!stamped && (!Array.isArray(ids) || !ids.some((id) => Number(id) === Number(row.service_id)))) {
    throw new RpcError(`Услуга строки ${row.id} не входит в пакет «${pkg.name}» — скидку пакета на неё дать нельзя.`, 400);
  }
  const pct = Number(pkg.discount_percent);
  return { id: pkg.id, name: pkg.name, pct: Number.isFinite(pct) ? Math.min(Math.max(pct, 0), 100) : 0 };
}

/**
 * PACKAGES_V1 (ревью I-3) — ОТКАЗ В МИГ, КОГДА НА СТРОКУ СТАВЯТ ПАКЕТ.
 *
 * Счёт по визиту отказывает целиком, если пакет строки не действует в местный
 * день визита (linePackage). Узнавать об этом у кассы — поздно: строка уже
 * записана, пациент ушёл от стойки. Поэтому то же правило проверяется при
 * заведении строки (routes/db.js, единственная дверь visit_services): визит
 * известен, день известен. Возвращает текст отказа или null.
 *
 * Правило одно — linePackage; здесь только собран его вход.
 */
export function packageStampRefusal(db, rows) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter((r) => r && r.package_id != null && r.package_id !== '');
  if (!list.length) return null;
  const cache = new Map();
  const days = new Map();
  for (const r of list) {
    const visitId = Number(r.visit_id);
    if (!Number.isFinite(visitId)) continue;
    if (!days.has(visitId)) {
      const v = db.prepare('SELECT visit_date FROM visits WHERE id = ?').get(visitId);
      days.set(visitId, v ? db.prepare(`SELECT ${localDate('?')} AS d`).get(v.visit_date).d : null);
    }
    const day = days.get(visitId);
    if (!day) continue;   // визита нет — ответит внешний ключ
    try {
      linePackage(db, { id: '—', service_id: r.service_id, package_id: Number(r.package_id) }, day, cache);
    } catch (e) {
      if (e instanceof RpcError) return e.message.replace('Услуга строки — не входит', 'Услуга не входит');
      throw e;
    }
  }
  return null;
}

export function createInvoiceForVisit(db, args, user) {
  // INVOICE_APPEND_V1 (ревью M1) — append: false — НОВЫЙ счёт, как в 3.20.0, даже
  // если у визита есть неоплаченный счёт, в который строки можно дописать.
  // Его просят мастер и калькулятор, когда сразу после выставления платят
  // балансом или подарочной картой: оплата «не больше сметы» в дописанном
  // счёте была бы частичной, и record_payment отпустил бы в очередь и прежние,
  // неоплаченные строки. Новый счёт ничего не открывает — можно любой роли.
  const append = !(args && args.append === false);
  // REFERRAL_BILL_V1 — денежные роли как прежде; врач — со своими границами.
  if (!hasAnyRole(user, CREATE_INVOICE_ROLES)) {
    requireRole(user, DOCTOR_INVOICE_ROLES);
    doctorInvoiceRefusal(db, args);
    return issueVisitInvoice(db, args, user, { doctorOnly: true, append });   // REFBILL_REVIEW_V1 — строки врача сверяются (doctorLinesRefusal)
  }
  return issueVisitInvoice(db, args, user, { append });
}

// REFERRAL_BILL_V1 — ЧЕГО ВРАЧ В СЧЁТ НЕ СТАВИТ. Отказ до транзакции: ни
// счёта, ни израсходованного номера. Ручная скидка — решение кассы,
// регистратуры или администратора (скидку группы пациента сервер даст сам);
// счёт страховой или организации — договор с ними, его выставляет стойка.
// Покрытые плательщиком строки мастер врача оставляет без счёта — их видит
// касса в «Ждут счёта» (cashier_unbilled).
//
// Дополнение владельца (29.09):
//   • возвращённую услугу заново выставляет только касса — своим явным
//     выбором (rebill_refunded); без флага сервер и так отказывает (409);
//   • «Leave for Касса» — у пациента в карте плательщик: врач счёта не
//     выставляет вовсе, строки ждут кассу в «Ждут счёта», а она выставит счёт
//     нужному плательщику (visitHasCardPayer ниже).
function doctorInvoiceRefusal(db, args) {
  const a = args || {};
  if (Number(a.discount_amount) > 0) {
    throw new RpcError('Скидку в счёт ставят касса, регистратура или администратор.', 403);
  }
  if (a.payer_id !== undefined && a.payer_id !== null) {
    throw new RpcError('Счёт организации или страховой выставляют касса, регистратура или администратор.', 403);
  }
  if (a.rebill_refunded === true || a.rebill_refunded === 1) {
    throw new RpcError('Возвращённые услуги заново выставляет касса.', 403);
  }
  if (visitHasCardPayer(db, a.visit_id)) {
    throw new RpcError('У пациента в карте указан плательщик — счёт выставляет касса.', 403);
  }
}

// REFERRAL_BILL_V1 (дополнение 29.09) — ПЛАТЕЛЬЩИК В КАРТЕ ПАЦИЕНТА ВИЗИТА:
// patients.payer_id, указывающий на ДЕЙСТВУЮЩЕГО плательщика. Выключенный —
// уже не плательщик: счёт ему не выставит никто («Плательщик №… выключен»), и
// Калькулятор подставляет из карты только действующих (service-picker-modal.js).
// Зеркало на экране — мастер визита (visit-wizard.js, cardPayerOnFile).
// Визита нет — ответит issueVisitInvoice своим отказом.
function visitHasCardPayer(db, visitId) {
  if (!isPositiveInt(visitId)) return false;
  return !!db.prepare(`
    SELECT 1 FROM visits v
      JOIN patients p ON p.id = v.patient_id
      JOIN payers py ON py.id = p.payer_id AND py.active = 1
     WHERE v.id = ?`).get(visitId);
}

// REFBILL_REVIEW_V1 (ревью C1, M4) — ЧТО ВРАЧ БЕЗ ДЕНЕЖНОЙ РОЛИ ВЫСТАВЛЯЕТ САМ.
//
// Счёт считает строку по колонкам самой строки (lineUnitPrice: тариф визита
// price_tier, врач doctor_id, количество), а врач пишет их сам через /api/db.
// Ревью: «повторный визит» (0 сум) первичному пациенту, которому сервер
// насчитал 200 000, давал счёт на ноль — «оплачен», строка в очереди, касса не
// видит ничего. И второе: врач выставлял ЛЮБОЙ визит — чужую запись
// регистратуры, отменённый и «не пришёл», визит закрытого месяца. Поэтому у
// врача без денежной роли:
//   • визит живой (не 'cancelled', не 'no_show') и его месяц в «Оплате
//     врачей» не закрыт;
//   • каждая строка — СВОЯ: created_by ставит сервер из сессии
//     (schema-registry, stamps), браузер его не пишет; строка без автора — не
//     своя (remove_own_visit_line и то смотрит в created_by);
//   • количество услуги — целое, не меньше одной (0,001 услуги за 200 000 —
//     счёт на 200 сум);
//   • исполнитель — тот, кому услугу оказывать можно (assertPerformer — то же
//     правило, что у кассы при смене врача): своя цена такого исполнителя
//     законна — это и есть направление к коллеге;
//   • тариф строки = расчёт сервера для ЭТОГО визита (quoteTier — котировка
//     service_price_quote: пациент, местный день визита, сам визит исключён).
// Товарную строку оценила выдача (RPC склада) — врач её не пишет, она не
// сверяется. Отказ — в транзакции и до номера счёта: ни счёта, ни номера.
// Зеркало на экране — мастер визита (visit-wizard.js): у врача тариф строк
// дня спрашивается у сервера теми же входами прямо перед записью.
function doctorLinesRefusal(db, visit, rows, user) {
  if (visit.status === 'cancelled' || visit.status === 'no_show') {
    throw new RpcError('Визит отменён или отмечен «Не пришёл» — счёт по нему врач не выставляет.', 403);
  }
  const month = db.prepare(`SELECT ${localMonth('?')} AS m`).get(visit.visit_date).m;
  if (month && db.prepare('SELECT 1 FROM pay_periods WHERE month = ?').get(month)) {
    throw new RpcError('Месяц этого визита закрыт в «Оплате врачей» — счёт по нему выставит касса.', 409);
  }
  const me = Number(user && user.id);
  for (const row of rows) {
    if (row.created_by == null || Number(row.created_by) !== me) {
      throw new RpcError('Врач выставляет счёт только за услуги, которые добавил сам. Остальное выставит касса.', 403);
    }
  }
  for (const row of rows) {
    if (row.clinic_item_id != null) continue;
    const name = doctorLineName(db, row);
    const qty = Number(row.quantity);
    if (!(Number.isInteger(qty) && qty >= 1)) {
      throw rpcT(RpcError, 'Количество услуги «{name}» — целое число, не меньше одной.', { name }, 403);
    }
    if (row.doctor_id != null) assertPerformer(db, row.doctor_id, row.service_id, row.consultation_type_id);
    if (row.service_id != null) {
      const stamped = row.price_tier === 'secondary' || row.price_tier === 'repeat' ? row.price_tier : 'primary';
      if (stamped !== quoteTier(db, visit, visit.id, row.service_id)) {
        throw rpcT(RpcError, 'Тариф визита в строке «{name}» не совпадает с расчётом сервера — счёт по ней выставит касса.', { name }, 403);
      }
    }
  }
}

// REFBILL_REVIEW_V1 — имя строки для отказа врачу: услуга или вид приёма.
function doctorLineName(db, row) {
  if (row.service_id != null) {
    const s = db.prepare('SELECT name FROM services WHERE id = ?').get(row.service_id);
    if (s && s.name) return s.name;
  } else if (row.consultation_type_id != null) {
    const c = consultationFor(db, row.consultation_type_id, row.doctor_id);
    if (c && c.name) return c.name;
  }
  return '№' + row.id;
}

// CASHIER_HEAD_V1 (ревью) — выставление без проверки роли: дверь кассы
// (addServiceToVisitInvoice) уже проверила СВОЁ право «Исправляет услуги в
// счёте», и своя роль клиники на другой основе, которой это право выдано,
// не должна упираться в список ролей выставления.
// REFBILL_REVIEW_V1 — doctorOnly: зовёт create_invoice_for_visit для врача без
// денежной роли — его строки сверяет doctorLinesRefusal.
// INVOICE_APPEND_V1 — append (по умолчанию да): строки дописываются в
// редактируемый счёт пациента визита (appendTargetInvoice), если он есть.
function issueVisitInvoice(db, args, user, { doctorOnly = false, append = true } = {}) {

  const visitId = args && args.visit_id;
  if (!isPositiveInt(visitId)) {
    throw new RpcError('Визит указан неверно.', 400);
  }
  const visit = db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId);
  if (!visit) {
    throw new RpcError('Визит не найден.', 400);
  }
  // BRANCH_MONEY_GUARD_V1 — счёт по визиту выставляют там, где визит сделан.
  // Здесь это тем важнее, что счёт СОСЕДА по этому визиту сюда уже приехал (087)
  // и второй счёт был бы вторым требованием денег за одну и ту же работу.
  assertOwnBuilding(db, visit, 'Визит');

  const ids = args && args.visit_service_ids;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isPositiveInt)) {
    throw new RpcError('Не выбрано ни одной услуги.', 400);
  }
  if (new Set(ids).size !== ids.length) {
    throw new RpcError('Одна и та же услуга выбрана дважды.', 400);
  }

  const run = db.transaction(() => {
    // CRM_CALENDAR_MIRROR_V1 (M6) — первый счёт записи: строка зеркала, у
    // которой есть двойник регистратуры, уходит (booking-mirror.js).
    pruneAutoLinesOnInvoice(db, visitId, ids);
    const rows = [];
    for (const id of ids) {
      const row = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(id);
      if (!row) {
        throw rpcT(RpcError, 'Строка услуги №{id} не найдена.', { id }, 400);
      }
      if (row.visit_id !== visitId) {
        throw rpcT(RpcError, 'Строка услуги №{id} относится к другому визиту.', { id }, 400);
      }
      if (row.invoice_item_id !== null) {
        throw rpcT(RpcError, 'Услуга №{id} уже в счёте.', { id }, 400);
      }
      // REFBILL_REVIEW_V1 (ревью M4) — ОТМЕНЁННУЮ СТРОКУ В СЧЁТ НЕ СТАВИТ
      // НИКТО. Отменённая услуга — не работа: «Ждут счёта» и окно визита её
      // не предлагают, но RPC по номеру строки выставлял и её.
      if (row.status === 'cancelled') {
        throw rpcT(RpcError, 'Услуга №{id} отменена — в счёт её не ставят.', { id }, 400);
      }
      rows.push(row);
    }
    if (doctorOnly) doctorLinesRefusal(db, visit, rows, user);   // REFBILL_REVIEW_V1 (ревью C1, M4)

    // FINAL_MONEY_FIX_V1 (I1) — УСЛУГУ, ЗА КОТОРУЮ ПАЦИЕНТУ ВЕРНУЛИ ДЕНЬГИ, СНОВА
    // НЕ ВЫСТАВЛЯЮТ МОЛЧА. Возврат строки (refund_invoice_line) и отмена счёта
    // после возврата оставляют сделанную работу в визите невыставленной — а
    // окно визита отмечает все невыставленные строки, и регистратор брал за
    // возвращённое второй раз (150 000 вместо 50 000, и доля врача вернулась).
    // Такую строку выставляют только явным выбором: rebill_refunded: true
    // (окно визита — галочкой у строки с пометкой «возвращено»).
    const refundedIds = refundedLineIds(db, 'out', ids);
    if (refundedIds.length && !(args.rebill_refunded === true || args.rebill_refunded === 1)) {
      throw new RpcError(refundedIds.length === 1
        ? 'За эту услугу пациенту уже вернули деньги — снова её выставляют только явным выбором («выставить заново»).'
        : 'За ' + refundedIds.length + ' из выбранных услуг пациенту уже вернули деньги — снова их выставляют только явным выбором («выставить заново»).', 409);
    }
    // DUP_STOP_V1 — возвращённая строка, выставленная заново, снова назначение: если та же
    // услуга уже назначена в визите (или выбрана дважды) — отказ. Журнал обхода — в этой же
    // транзакции: отказ ниже откатит и его. Стоит ДО ветки дописывания (INVOICE_APPEND_V1):
    // правило одно для нового счёта и для дописанного.
    if (refundedIds.length) {
      const back = new Set(refundedIds.map(Number));
      logRepeatOrders(db, assertOrders(db, rows.filter((r) => back.has(Number(r.id))), { user, reason: repeatReasonArg(args) }), user);
    }

    // The CATALOG is authoritative for a real service or a dispensed product —
    // never the client-supplied unit_price — except that a performing doctor
    // with their own price for that service overrides the catalog
    // (DOCTOR_OWN_PRICE_V1, see domain/pricing.js). A line with neither a
    // service nor a product (ad-hoc) keeps its stored price.
    const getService = db.prepare('SELECT price, name, price_secondary, secondary_days_from, secondary_days_to, price_repeat, repeat_days_from, repeat_days_to FROM services WHERE id = ?');
    const getProduct = db.prepare('SELECT sale_price, name FROM products WHERE id = ?');
    // PACKAGES_V1 — местный день визита: по нему проверяется срок пакета.
    const visitDay = db.prepare(`SELECT ${localDate('?')} AS d`).get(visit.visit_date).d;
    const packages = new Map();
    // VISIT_TIER_ATTENDED_V1 (3.25.0, правило владельца) — ЯРУС СТРОКИ («второй»
    // / «повторный» визит) РЕШАЕТСЯ ЗАНОВО В МИГ СЧЁТА, тем же расчётом, что
    // смета (service-price-quote.js billingTiers: прошлый визит — только тот, на
    // который пациент пришёл и который выставлен). Записанный при записи ярус
    // мог устареть — прошлую запись отменили, отметили «Не пришёл», перенесли,
    // вернули за неё деньги — или его прислал экран. Решённый ярус ложится в
    // строку вместе с ценой (syncVisitService ниже): строка говорит, почему
    // стоит столько. Сюда доходят только невыставленные строки (отказ «уже в
    // счёте» выше) — выставленные не меняются никогда. Доля врача за
    // выполненную, ещё не выставленную строку (reports.js, PAY_BASIS_PERFORMED_V1)
    // берёт ярус того же решения (VISIT_TIER_ATTENDED_V1 (доводка):
    // unbilledPayTiers → billingTiersMany), поэтому счёт её не сдвигает.
    const tiers = billingTiers(db, visit, rows);
    const priced = rows.map((stored) => {
      const row = tiers.has(stored.id) ? { ...stored, price_tier: tiers.get(stored.id) } : stored;
      let svcName = null;
      let svc = null, prod = null;
      if (row.service_id != null) {
        svc = getService.get(row.service_id);
        if (!svc) {
          throw rpcT(RpcError, 'Услуга №{id} не найдена.', { id: row.service_id }, 400);
        }
        svcName = svc.name;
      } else if (row.clinic_item_id != null) {
        prod = getProduct.get(row.clinic_item_id);
        if (!prod) {
          throw rpcT(RpcError, 'Товар №{id} не найден.', { id: row.clinic_item_id }, 400);
        }
        svcName = prod.name;
      } else if (row.consultation_type_id != null) {
        // BILLING_AUDIT_FIX_V1 (B7) — консультация: имя с сервера, не пустое.
        const c = consultationFor(db, row.consultation_type_id, row.doctor_id);
        if (c) svcName = c.name;
      }
      // PAY_BASIS_PERFORMED_V1 — the price rule lives in ONE place
      // (domain/pricing.js lineUnitPrice): VISIT_TIER_PRICING_V1 — the tier
      // recorded on the line wins over the catalog (this visit was quoted as
      // the second or a repeat); OWN_PRICE_TIER_RATIO_V1 — the doctor's own
      // price replaces the catalog and gets the same tier discount. The
      // doctor's pay for a performed line that
      // is not invoiced yet reads the same function, so issuing the invoice
      // never moves the doctor's share.
      const unit = lineUnitPrice(db, row, { service: svc, product: prod });
      const qty = row.quantity;
      if (!(Number.isFinite(qty) && qty > 0)) {
        throw rpcT(RpcError, 'Неверное количество в строке услуги №{id}.', { id: row.id }, 400);
      }
      const line = round2(unit * qty);
      const pkg = linePackage(db, row, visitDay, packages);
      // SERVICES_PACKAGES_V1 — деньги строки из пакета записаны на ней при
      // записи (domain/package-lines.js): цена без скидки — это unit
      // (lineUnitPrice), скидка — до цены в пакете. Сегодняшний процент пакета
      // их не меняет. Срок и состав пакета проверяет linePackage выше.
      const pm = packageLineMoney(row);
      return { row, unit, qty, line, svcName, pkg, pm };
    });

    const subtotal = round2(priced.reduce((sum, p) => sum + p.line, 0));
    // WIZARD_DISCOUNT_V1 — optional booking-time discount (loyalty % / promo
    // code, computed by the visit wizard). Clamped to [0, subtotal] so a
    // client can never produce a negative invoice.
    const discountRaw = (args && args.discount_amount !== undefined) ? args.discount_amount : 0;
    if (!(typeof discountRaw === 'number' && Number.isFinite(discountRaw) && discountRaw >= 0)) {
      throw new RpcError('Скидка должна быть неотрицательным числом.', 400);
    }
    // CATEGORY_DISCOUNT_V1 (2026-09-06) — СКИДКА ГРУППЫ СЧИТАЕТСЯ ЗДЕСЬ, НА
    // СЕРВЕРЕ, А НЕ ПРИСЫЛАЕТСЯ БРАУЗЕРОМ.
    //
    // Владелец: «when patient selected with the category discount should be
    // applied». «Применяется сама» и «её присылает экран» — разные вещи: во
    // втором случае скидка зависит от того, какая страница открыта у кассира и
    // не устарела ли она, а деньги от этого зависеть не должны. Присланная
    // скидка остаётся (ручная скидка и промокод — работа кассира), но пол
    // задаёт категория.
    //
    // ПОЛ, А НЕ ЗАМЕНА. Пациент своей группы не лишается никогда: если кассир
    // дал больше — действует большая скидка, если не дал ничего — действует
    // скидка группы. Взять меньшую значило бы молча отнять у VIP его условия,
    // а сложить — дать скидку дважды за одно и то же.
    //
    // BILLING_AUDIT_FIX_V1 (B5) — СЧЁТ ПЛАТЕЛЬЩИКУ СКИДКИ ГРУППЫ ПАЦИЕНТА НЕ
    // ПОЛУЧАЕТ. Группа — договорённость клиники с ПАЦИЕНТОМ (VIP, льготник);
    // страховая или организация платит по своему договору, и скидка пациента
    // на её счёт молча уменьшала сумму, которую клиника выставляет
    // контрагенту. Ручная скидка кассира и скидка пакета остаются.
    const payerSet = args && args.payer_id !== undefined && args.payer_id !== null;
    let categoryPercent = payerSet ? 0 : patientCategoryDiscount(db, visit.patient_id);
    // INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — программа страховой: покрытие 85 % —
    // скидка 15 % на строки ЭТОГО счёта (domain/payer-policy.js). Счёта пациента она не касается.
    // Без payer_policy_id — как раньше: прежние экраны денег молча не меняют.
    const policy = payerPolicyOf(db, { policyId: args && args.payer_policy_id, payerId: payerSet ? args.payer_id : null });
    // PACKAGES_V1 (2026-09-26) — СКИДКА ПАКЕТА ПОСТРОЧНО: строка пакета со
    // скидкой получает СВОЮ скидку (invoice_items.discount_amount).
    // SERVICES_PACKAGES_V1 (решение владельца 1, 2026-10-06) — ЦЕНА ПАКЕТА
    // ОКОНЧАТЕЛЬНАЯ: своя скидка строки — до цены в пакете, записанной при
    // записи; скидка группы пациента на неё не ложится (прежде — бо́льшая из
    // двух). Ручная скидка кассира и пол категории — только на строки без своей
    // скидки и зажаты их суммой, как прежде. Строка пакета, у которой в пакете
    // нет скидки (пакет без скидки), — обычная строка: так её видят и отчёты
    // (reports.js — своя скидка у строки с discount_amount > 0).
    // Ревью шага 6, C1 — строка до мигр. 244, чья цена несёт скидку группы
    // пациента (package_legacy — процент пакета на день обновления): плательщику —
    // только скидка пакета по этому проценту, как до 244 (domain/pricing.js
    // legacyPackageOnlyOff); сегодняшний процент пакета её не двигает.
    for (const p of priced) {
      const legacy = payerSet ? legacyPackageOnlyOff(p.row, p.line) : null;
      p.ownDiscount = legacy != null ? legacy
        : (p.pm && p.pm.discount > 0 ? round2(Math.min(p.pm.discount, p.line)) : 0);
    }
    let lineDiscounts = round2(priced.reduce((sum, p) => sum + p.ownDiscount, 0));
    let restSubtotal = round2(priced.reduce((sum, p) => sum + (p.ownDiscount > 0 ? 0 : p.line), 0));
    // DISCOUNT_V2 (решение владельца 2026-11-07, п. 4) — ОДНА СКИДКА, ВЫБРАННАЯ У СТОЙКИ.
    // discount_choice — что выбрал регистратор ('group' | 'manual' | 'none' | 'promo' +
    // discount_id); без него — правило 3.21 (пол группы, присланное — не меньше).
    // Сервер проверяет выбор и считает деньги сам (domain/discount-choice.js): «Без
    // скидки» и промокод снимают пол группы, промокод — не больше своей стоимости на
    // строках счёта без своей скидки. Врач скидку не выбирает (doctorInvoiceRefusal).
    const choice = resolveDiscountChoice(db, {
      choice: doctorOnly ? null : (args && args.discount_choice), discountId: args && args.discount_id,
      patientId: visit.patient_id, payerSet, today: today(db),
      restLines: priced.filter((p) => !(p.ownDiscount > 0)).map((p) => ({ service_id: p.row.service_id, total: p.line })),
    });
    // DISCOUNT_RATES_V1 — скидка со ставками по услугам (domain/discount-rates.js): каждая
    // строка без своей скидки пакета получает СВОЮ скидку своим процентом; скидки счёта
    // на остаток нет. Своя скидка «вручную» больше скидки по ставкам — прежнее правило
    // без пола группы (пол и так меньше присланного).
    // INSURANCE_POLICY_V1 — у счёта плательщику ставок группы нет (choice.group пуст), и на их
    // месте — процент программы: одна скидка на строку, присланная сумма сверх неё не берётся.
    const rated = policyDiscount(policy, priced) || ratedChoice(db, choice, {
      sent: discountRaw, discountId: args && args.discount_id,
      lines: priced.filter((p) => !(p.ownDiscount > 0)),
    });
    let appendPct = null;
    if (rated && rated.manualOver) choice.floorPct = 0;
    else if (rated) {
      for (const x of rated.per) { x.p.ownDiscount = x.off; x.p.rate = x.pct; x.p.rateShare = rated.src.reduces; }
      lineDiscounts = round2(priced.reduce((sum, p) => sum + p.ownDiscount, 0));
      restSubtotal = round2(priced.reduce((sum, p) => sum + (p.ownDiscount > 0 ? 0 : p.line), 0));
      appendPct = rated.src.pct;   // пол прежних строк счёта без ставок — процент группы
      choice.floorPct = 0;         // строки остатка — со ставкой 0 %: пола на них нет
    }
    categoryPercent = choice.floorPct;
    const categoryDiscount = round2(restSubtotal * categoryPercent / 100);
    const chosen = rated && !rated.manualOver
      ? { rest: 0, floor: 0, given: 0, share: 1, note: rated.note }
      : restDiscountOf(choice, discountRaw, restSubtotal);
    const restDiscount = chosen.rest;
    const discount = round2(lineDiscounts + restDiscount);
    const total = round2(subtotal - discount);
    // INVOICE_APPEND_V1 — номер счёта берётся ниже, после выбора «дописать или
    // новый»: дописывание в счёт номера не тратит.
    // A zero-balance invoice (all-free services or 100% discount) has nothing
    // to collect: mark it paid at creation so it doesn't get stuck 'unpaid'
    // forever (record_payment refuses payments against a balance <= 0).
    // Nothing paid yet, so this is the same ladder as everywhere else.
    const status = invoiceStatusFor(total, 0);

    // COVERAGE_SPLIT_V1 — кому выставлен счёт. null / отсутствует — пациенту
    // (обычный случай, касса принимает деньги). Иначе — id организации или
    // страховой из payers: визит делится на два счёта, и по этому полю касса
    // отличает «взять с пациента» от «выставлено контрагенту».
    const payerRaw = (args && args.payer_id !== undefined && args.payer_id !== null) ? args.payer_id : null;
    if (payerRaw !== null) {
      if (!isPositiveInt(payerRaw)) {
        throw new RpcError('Плательщик указан неверно.', 400);
      }
      const payer = db.prepare('SELECT id, active FROM payers WHERE id = ?').get(payerRaw);
      if (!payer) {
        throw rpcT(RpcError, 'Плательщик №{id} не найден.', { id: payerRaw }, 400);
      }
      if (!payer.active) {
        throw rpcT(RpcError, 'Плательщик №{id} выключен.', { id: payerRaw }, 400);
      }
    }

    // INVOICE_APPEND_V1 (решение владельца 2026-11-02) — у визита уже есть
    // неоплаченный счёт пациента, к которому не прикасались деньги: новые строки
    // ложатся В НЕГО (тот же номер, новая сумма), а не вторым счётом. Счёт
    // плательщику не дописывается никогда (payerRaw), бесплатная новая часть —
    // своим счётом, как прежде: она закрыта сразу и строки идут в очередь
    // (FREE_SERVICE_V1), а в чужом неоплаченном счёте ждали бы кассу.
    // append: false — «Добавить услугу» кассы (cashier_line_add): счёт она
    // выбирает своим правилом, и раз не выбрала — нужен новый, как прежде.
    // INVOICE_APPEND_V1 (ревью C1) — и только когда у новой части НЕТ скидки
    // сверх пола группы пациента: запрошенная скидка не больше её пола группы.
    // Остаток скидки счёта один на все его строки и делится по ним
    // пропорционально (возврат строки, удаление до оплаты, доля врача и
    // вознаграждение за направление — reports.js STAGE1_DISCOUNT_SQL): ручная
    // скидка одной части, слитая в общий остаток, переезжала бы на чужие строки.
    // Такая часть — своим счётом, как в 3.20.0. Прежнюю часть проверяет
    // appendTargetInvoice тем же правилом.
    // INVOICE_APPEND_V1 (ревью-2, пояснение; поведение то же) — у допуска два
    // известных следствия:
    //   • процент группы с дробью (12,5 %): дописанный счёт несёт сумму полов
    //     частей, а правка его строк кассой (repriceUnpaidInvoice) считает пол
    //     заново по общей базе — round2 общей базы и сумма round2 частей
    //     расходятся до 0,01;
    //   • мастер и калькулятор округляют скидку группы до целых сумов: при
    //     нецелом поле (33 333 × 15 % = 4 999,95) приходит 5 000 — это больше
    //     пола на 0,05, допуск не пускает, и выходит новый счёт, как в 3.20.0
    //     (безопасно: деньги — как у двух отдельных счетов).
    if (append && payerRaw === null && total > 0 && restDiscount <= categoryDiscount + 0.005 && (choice.choice !== 'promo')) {
      const target = appendTargetInvoice(db, visitId, appendPct != null ? appendPct : categoryPercent,
        { rated: !!(rated && !rated.manualOver) });   // DISCOUNT_RATES_V1; ревью S5 M-1
      if (target) {
        return appendToVisitInvoice(db, target, {
          visitId, priced, subtotal, restSubtotal,
          discount, given: chosen.given, restDiscount, share: chosen.share, note: chosen.note,
          ratedDiscount: rated && !rated.manualOver ? rated.total : 0,   // DISCOUNT_RATES_V1
        }, user);
      }
    }
    const invoiceNumber = nextInvoiceNumber(db);   // INVOICE_APPEND_V1 — только у нового счёта

    const insertInvoice = db.prepare(`
      INSERT INTO invoices
        (invoice_number, visit_id, patient_id, branch_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, paid_at, payer_id, manual_discount, manual_base,
         discount_source, discount_note, doctor_discount_share, payer_policy_id, policy_percent)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = insertInvoice.run(
      invoiceNumber,
      visitId,
      visit.patient_id,
      visit.branch_id,
      subtotal,
      discount,
      total,
      status,
      user.id,
      status === 'paid' ? db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n : null,
      payerRaw,
      // CASHIER_HEAD_V1 (ревью I3, мигр. 219) — ручная часть скидки, как её
      // дали: сумма и база строк без своей скидки (repriceUnpaidInvoice).
      chosen.given,
      restSubtotal,
      // DISCOUNT_V2 (мигр. 273) — какая скидка, почему и какая её доля уменьшает долю врача.
      choice.source,
      chosen.note,
      chosen.share,
      // INSURANCE_POLICY_V1 (мигр. 303) — программа и её процент в миг выставления.
      policy ? policy.id : null,
      policy ? policy.percent : null,
    );
    const invoiceId = info.lastInsertRowid;

    const insertItem = db.prepare(`
      INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total, discount_amount, discount_rate, discount_doctor_share)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const linkVisitService = db.prepare('UPDATE visit_services SET invoice_item_id = ? WHERE id = ?');
    // VISIT_TIER_ATTENDED_V1 — и ярус, решённый при счёте (у строки без ярусов — прежний).
    const syncVisitService = db.prepare('UPDATE visit_services SET unit_price = ?, total = ?, price_tier = ? WHERE id = ?');

    for (const { row, unit, qty, line, svcName, ownDiscount, rate, rateShare } of priced) {
      const description = svcName || '';
      // DISCOUNT_RATES_V1 — строка по ставкам скидки помнит свой процент и долю врача.
      const itemInfo = insertItem.run(invoiceId, row.service_id, description, qty, unit, line, ownDiscount, rate ?? null, rate != null ? rateShare : null);
      linkVisitService.run(itemInfo.lastInsertRowid, row.id);
      clearRefundRelease(db, 'out', [row.id]);   // FINAL_MONEY_FIX_V1 (M1) — отметка была про прежний счёт
      // Keep the visit line consistent with what was actually billed.
      syncVisitService.run(unit, line, row.price_tier ?? null, row.id);
    }
    closeRecommendationsForLines(db, priced.map((p) => p.row.id));   // REC_CLOSE_ON_BILL_V1 — оформленная рекомендация не идёт во второй счёт

    // FREE_SERVICE_V1 — счёт на ноль (бесплатная услуга или скидка 100%) выше
    // уже помечен 'paid': платить нечего. Но строки визита оставались в 'added'
    // — «номер выдан, счёт не оплачен», — потому что в 'queued' их переводит
    // ТОЛЬКО оплата (record_payment / split / debt), а оплаты здесь никогда не
    // будет: record_payment отказывает при остатке <= 0. В итоге бесплатная
    // консультация висела в очереди как «ожидает оплату» вечно, и снять её
    // оттуда было нечем. Ноль в счёте = расчёт закрыт, значит и очередь обычная.
    //
    // V3120_FIX (FATAL-2) — СЧЁТ ПЛАТЕЛЬЩИКУ (страховая / организация) ТОЖЕ
    // ОТПУСКАЕТ СТРОКИ В ОЧЕРЕДЬ. Денег на кассе по нему не будет никогда: он
    // исключён из «Приёма оплат» (COVERAGE_SPLIT_V1), а в 'queued' строки
    // переводила только оплата. Анализ по страховке висел «Не оплачен»:
    // save_lab_results отказывал «результат вносят после кассы», процедура —
    // так же, а выплата врачу не видела работы. Расчёт с плательщиком идёт по
    // акту и договору — для очереди это то же, что оплата или «в долг»
    // (mark_invoice_debt). Сам счёт остаётся 'unpaid': это долг плательщика.
    if (total === 0 || payerRaw !== null) {
      db.prepare(`
        UPDATE visit_services
        SET status = 'queued'
        WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
          AND status NOT IN ('in_progress', 'completed', 'collected', 'resulted')
      `).run(invoiceId);
    }

    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id').all(invoiceId);   // BILLING_AUDIT_FIX_V1 (A2) — порядок присланных строк
    // PACKAGES_V1 (ревью I-1) — rest_discount: сколько из присланной скидки
    // (ручная/лояльность/промокод, с полом категории) счёт реально применил —
    // без скидок пакета. Мастер переносит остаток своей скидки на счёт
    // следующего дня и вычитает именно это, а не invoice.discount_amount, в
    // котором теперь лежат и скидки пакета.
    // DISCOUNT_RATES_V1 — rated_discount: скидка по ставкам (своими скидками строк) — экраны
    // считают «применённое» как rest_discount + rated_discount, а скидку пакета — без неё.
    return { invoice, items, rest_discount: restDiscount, rated_discount: rated && !rated.manualOver ? rated.total : 0 };
  });

  const out = run();
  // CRM_REAL_BOOKING_V1 — СЧЁТ ПО АКТУ ЭТО САМО ПО СЕБЕ ДОКАЗАТЕЛЬСТВО.
  //
  // У консультации, выставленной контрагенту (COVERAGE_SPLIT_V1), денег на
  // кассе не будет НИКОГДА: такие счета из списка кассы исключены (строки их
  // услуг с V3120_FIX уходят в очередь сразу при выставлении, см. выше).
  // Ни одно из трёх доказательств прихода не наступало, и заявка по такому
  // пациенту висела вечно.
  //
  // Но акт подписывают С ЧЕЛОВЕКОМ: в тот миг, когда счёт по визиту
  // выставляется контрагенту, пациент стоит у стойки. Обычный счёт пациенту
  // доказательством не является и здесь не считается — его заводят заранее,
  // а приходом является оплата (crmInvoiceEvidence).
  if (out.invoice && out.invoice.payer_id) crmVisitEvidence(db, visitId);
  return out;
}

// INVOICE_APPEND_V1 — «РЕДАКТИРУЕМЫЙ СЧЁТ ПАЦИЕНТА» ВИЗИТА: куда дописываются
// новые строки вместо второго счёта. Правило то же, что у cashier_line_add
// (editableInvoiceRefusal), но строже: только 'unpaid' (бесплатный, закрытый
// при выставлении, не берётся — его строки уже в очереди), и без отказа словами
// — подходящего нет, значит будет новый счёт:
//   • пациенту (payer_id IS NULL) — счёт плательщику не сливается никогда;
//   • 'unpaid' и paid_amount = 0, и по нему НИКОГДА не было платежей (оплата и
//     возврат оставляют post_sale_discount и возвраты по строкам);
//   • своего здания (sync_origin IS NULL — BRANCH_MONEY_GUARD_V1);
//   • не госпитализация и не DEP-/CARD- (у них visit_id и так NULL — страж на
//     случай, если появится);
//   • (ревью m2) выставлен СЕГОДНЯ — местный день клиники (domain/day.js).
//     Отчёты считают строку по дню её счёта (i.created_at), и новая услуга,
//     дописанная во вчерашний счёт, ушла бы во вчерашний — может быть, уже
//     закрытый в «Оплате врачей» — месяц;
//   • (ревью C1, m1) остаток его скидки (ручная и пол группы на строки без
//     своей скидки) — РОВНО пол группы пациента по СЕГОДНЯШНЕМУ проценту
//     (`pct`, ±0,01): ни ручной скидки сверх пола, ни процента, который с тех
//     пор подняли или сняли. Тогда у обеих частей одна доля, и пропорциональный
//     раздел скидки по строкам даёт те же деньги, что два отдельных счёта; иначе
//     дописывание переложило бы ручную скидку на чужие строки, а новый процент
//     группы — на уже выставленную часть;
//   • (ревью-2) и ручная скидка, КАК ЕЁ ДАЛИ (manual_discount на manual_base,
//     мигр. 219), — не больше пола группы этой базы по сегодняшнему проценту
//     (±0,01). Нынешний остаток может совпасть с полом и при ручной скидке
//     сверх него: VIP 10 %, консультация 100 000 с ручными 20 000, касса
//     добавила строку 100 000 (или заменила услугу на 200 000) — остаток
//     20 000 = пол 20 000. Дописанная ЭКГ 50 000 сливала эти 20 000 с полом
//     новой части (appendToVisitInvoice: 25 000 на 250 000), и когда касса
//     убирала добавленное, repriceUnpaidInvoice(absolute) давал 135 000 к
//     оплате вместо 125 000 у двух счетов — пациент переплачивал 10 000.
// Самый новый — как у cashier_line_add; не годится он — новый счёт.
// Ревью S5 M-1 — `rated`: новая часть посчитана ставками. Часть БЕЗ ставок («Без
// скидки», «вручную» сверх ставок) в счёт со строками по ставкам не дописывается: у
// такого счёта остаток скидки и пол — 0, и «Без скидки» сливалась с ним, а счёт
// оставался «группа» — следующая правка кассы клала пол группы на её строки (ОАК
// 40 000 «Без скидки» → 32 000). Своим счётом, как без ставок.
function appendTargetInvoice(db, visitId, pct, { rated = false } = {}) {
  const target = db.prepare(`
    SELECT i.* FROM invoices i
     WHERE i.visit_id = ?
       AND i.payer_id IS NULL
       AND i.admission_id IS NULL
       AND i.status = 'unpaid'
       AND COALESCE(i.paid_amount, 0) = 0
       AND i.sync_origin IS NULL
       AND COALESCE(i.invoice_number, '') NOT LIKE 'DEP-%'
       AND COALESCE(i.invoice_number, '') NOT LIKE 'CARD-%'
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = i.id)
     ORDER BY i.id DESC
     LIMIT 1`).get(visitId) || null;
  if (!target) return null;
  if (db.prepare(`SELECT ${localDate('?')} AS d`).get(target.created_at).d !== today(db)) return null;   // ревью m2
  if (!rated && db.prepare('SELECT 1 FROM invoice_items WHERE invoice_id = ? AND discount_rate IS NOT NULL LIMIT 1').get(target.id)) return null;   // ревью S5 M-1
  const rest =Math.max(round2((Number(target.discount_amount) || 0) - invoiceOwnDiscount(db, target.id)), 0);
  // DISCOUNT_RATES_V1 — пол группы — только на строки без ставок (у строк по ставкам скидка своя).
  const floor = round2(invoiceFloorBase(db, target.id) * (Number(pct) || 0) / 100);
  if (Math.abs(rest - floor) > 0.01 + 1e-9) return null;   // ревью C1, m1
  const known = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
  if (known(target.manual_discount) && known(target.manual_base)) {   // ревью-2 — ручная, как её дали
    const gb = round2(Number(target.manual_base));
    if (gb > 0 && round2(Number(target.manual_discount)) > round2(gb * (Number(pct) || 0) / 100) + 0.01 + 1e-9) return null;
  }
  return target;
}

// INVOICE_APPEND_V1 — ДОПИСАТЬ ОЦЕНЁННЫЕ СТРОКИ В СЧЁТ. Строки оценены, как
// для нового счёта (issueVisitInvoice: цена, своя скидка пакета, пол группы —
// `discount` новой части, restDiscount — её остаток).
// Ревью C1 — дописывается только часть без скидки сверх пола группы в счёт без
// скидки сверх пола группы (issueVisitInvoice, appendTargetInvoice), поэтому
// дописанный счёт — ровно два счёта, сложенные вместе: сумма строк, скидка и
// итог — суммы частей, копейка в копейку (без пересчёта пола по общей базе).
// Ручная часть скидки, «как её дали» (manual_discount / manual_base, мигр. 219,
// repriceUnpaidInvoice), — тоже сумма: данное прежней части (на её нынешнюю
// базу) + данное новой, на сумму их баз. Обе не больше своего пола группы и
// сегодня итога не двигают; при правке строк кассой правило прежнее.
// rest_discount — скидка НОВОЙ части: мастер переносит остаток своей скидки на
// счёт следующего дня (DISCOUNT_CARRY_V1) и вычитает ровно её.
// items — позиции НОВОЙ части в порядке строк вызова (BILLING_AUDIT_FIX_V1 A2:
// быстрая регистрация сверяет их со своими строками по месту).
function appendToVisitInvoice(db, target, { visitId, priced, subtotal, restSubtotal, discount, given, restDiscount, share = 1, note = null, ratedDiscount = 0 }, user) {
  assertOwnBuilding(db, target, 'Счёт');
  const oldBase = invoiceRestBase(db, target.id);
  const known = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
  const gb = known(target.manual_base) ? Math.max(round2(Number(target.manual_base)), 0) : 0;
  const oldGiven = known(target.manual_discount) && gb > 0
    ? round2(Math.max(round2(Number(target.manual_discount)), 0) * Math.min(oldBase, gb) / gb) : 0;
  const insertItem = db.prepare(`
    INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total, discount_amount, discount_rate, discount_doctor_share)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const linkVisitService = db.prepare('UPDATE visit_services SET invoice_item_id = ? WHERE id = ?');
  const syncVisitService = db.prepare('UPDATE visit_services SET unit_price = ?, total = ?, price_tier = ? WHERE id = ?');   // VISIT_TIER_ATTENDED_V1 — ярус, решённый при счёте
  const itemIds = [];
  for (const { row, unit, qty, line, svcName, ownDiscount, rate, rateShare } of priced) {
    const itemInfo = insertItem.run(target.id, row.service_id, svcName || '', qty, unit, line, ownDiscount, rate ?? null, rate != null ? rateShare : null);   // DISCOUNT_RATES_V1
    itemIds.push(Number(itemInfo.lastInsertRowid));
    linkVisitService.run(itemInfo.lastInsertRowid, row.id);
    clearRefundRelease(db, 'out', [row.id]);   // FINAL_MONEY_FIX_V1 (M1) — как при новом счёте
    syncVisitService.run(unit, line, row.price_tier ?? null, row.id);
  }
  closeRecommendationsForLines(db, priced.map((p) => p.row.id));   // REC_CLOSE_ON_BILL_V1
  const sum = round2(db.prepare('SELECT COALESCE(SUM(total), 0) s FROM invoice_items WHERE invoice_id = ?').get(target.id).s);
  const off = Math.min(round2((Number(target.discount_amount) || 0) + discount), sum);
  db.prepare('UPDATE invoices SET subtotal = ?, discount_amount = ?, total_amount = ?, manual_discount = ?, manual_base = ? WHERE id = ?')
    .run(sum, off, round2(sum - off), round2(oldGiven + given), round2(oldBase + restSubtotal), target.id);
  // DISCOUNT_V2 — доля скидки, уменьшающая долю врача, — средняя по скидкам частей; причина — прежняя или новой части.
  // Прежний остаток скидки счёта: прежняя скидка минус прежние свои скидки строк (свои = после вставки − новых частей).
  const prevRest = Math.max(round2((Number(target.discount_amount) || 0) - invoiceOwnDiscount(db, target.id) + priced.reduce((a, p) => a + (Number(p.ownDiscount) || 0), 0)), 0);
  const oldShare = Number.isFinite(Number(target.doctor_discount_share)) ? Number(target.doctor_discount_share) : 1;
  const mixed = prevRest + restDiscount > 0 ? Math.min(1, Math.max(0, (prevRest * oldShare + restDiscount * share) / (prevRest + restDiscount))) : oldShare;
  db.prepare('UPDATE invoices SET doctor_discount_share = ?, discount_note = COALESCE(discount_note, ?) WHERE id = ?').run(mixed, note, target.id);
  settleZeroTotal(db, target.id);   // итог новой части > 0 — счёт остаётся «к оплате»; страж правила нуля
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(target.id);
  lineAudit(db, {
    inv: invoice, number: target.invoice_number, visitId, action: 'line_add',
    fromStatus: target.status, toStatus: invoice.status, amount: invoice.total_amount,
    notes: 'Добавлено в счёт: ' + priced.map((p) => lineLabel(db, p.row, { description: p.svcName })).join('; ') + ' · ' + moneyWords(subtotal),
  }, user);
  const items = db.prepare(`SELECT * FROM invoice_items WHERE id IN (${itemIds.map(() => '?').join(',')}) ORDER BY id`).all(...itemIds);
  return { invoice, items, rest_discount: restDiscount, rated_discount: ratedDiscount, appended: true };   // DISCOUNT_RATES_V1 — rated_discount
}

// ═══════════════════════════════════════════════════════════════════════════
// RELEASE_SELECT_V1 (3.25.0, решение владельца) — ЧТО КАССА ОТПУСКАЕТ В РАБОТУ,
// КОГДА ДЕНЕГ МЕНЬШЕ, ЧЕМ ДОЛЖНЫ.
// ═══════════════════════════════════════════════════════════════════════════
//
// Было (RT2_FIX_V1, «частично = отпущено»): ЛЮБАЯ оплата, даже часть, и
// «Оставить как долг» ставили в очередь ВСЕ строки счёта. С 3.21.0 новая услуга
// того же визита дописывается в неоплаченный счёт (INVOICE_APPEND_V1), и
// кассир, взявший названную раньше сумму, проводил частичную оплату — анализ,
// за который пациент не платил, уходил в лабораторию.
//
// Стало: частичная оплата и долг отпускают ТОЛЬКО строки, которые кассир
// отметил в окне оплаты («Что можно оказать сейчас», по умолчанию — ни одной).
// Аргумент `release_line_ids` (номера строк визита) у record_payment,
// record_payment_split и mark_invoice_debt; его нет — не отпускается НИЧЕГО
// (безопасное умолчание; окно кассы присылает его всегда, может быть пустым).
// Полная оплата (счёт стал 'paid') отпускает всё, как прежде. Счёт на ноль и
// счёт плательщику отпускают всё при выставлении: это не решение кассира, а
// закрытый расчёт (FREE_SERVICE_V1, V3120_FIX FATAL-2).
//
// Прежние строки не трогаются: старый частично оплаченный счёт уже отпустил свои
// строки в 'queued', и работа по ним идёт, как шла. Деньги — суммы, платежи,
// статусы счетов, отчёты — правило не меняет: только КАКИЕ строки идут в работу.
// Выбор кассира — строка журнала счёта 'release_unpaid': кто и какие услуги.
const RELEASE_MAX = 500;

// RELEASE_SELECT_V1 (ревью) — СЧЁТ СТАЛ ОПЛАЧЕННЫМ: В РАБОТУ УХОДИТ ТОЛЬКО ТО,
// ЧТО ЕЩЁ НЕ ОТПУЩЕНО ('added'). Отмеченный при части анализ лаборатория уже
// могла взять ('collected') или внести по нему результат ('resulted'): прежний
// запрос оплаты (NOT IN in_progress, completed) возвращал такую строку в
// 'queued' — «Забор» заново — и оживлял отменённую строку счёта. Одно правило
// для всех мест, где счёт становится оплаченным: оплата, оплата частями,
// возврат строки, счёт на ноль, замена и скидка.
export function releaseWholeInvoice(db, invoiceId) {
  db.prepare(`UPDATE visit_services SET status = 'queued'
               WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
                 AND status = 'added'`).run(invoiceId);
}

// RELEASE_SELECT_V1 (ревью) — СЧЁТ ИЗМЕНИЛСЯ, ПОКА ОКНО ОПЛАТЫ БЫЛО ОТКРЫТО.
// В неоплаченный счёт дописывают новую услугу того же визита (INVOICE_APPEND_V1),
// а окно оплаты держит остаток, который видело при открытии: кассир брал «всю»
// сумму, окно не спрашивало про услуги, а сервер проводил частичную оплату и не
// отпускал ничего. Окно присылает остаток, который видело (expected_balance);
// не совпал — отказ 409 с кодом invoice_changed ДО записи денег, и окно
// открывается заново с новым остатком и списком услуг. Без аргумента — как прежде.
function expectedBalanceArg(args) {
  const raw = args ? args.expected_balance : undefined;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new RpcError('Остаток счёта указан неверно — откройте оплату заново.', 400);
  }
  return round2(raw);
}
function assertExpectedBalance(balance, expected) {
  if (expected === null || Math.abs(round2(balance) - expected) <= 0.005) return;
  const e = new RpcError('Счёт изменился — откройте оплату заново.', 409);
  e.code = 'invoice_changed';
  throw e;
}

/** Аргумент release_line_ids: null — не прислан; иначе — номера строк без повторов. */
function releaseIdsArg(args) {
  const raw = args ? args.release_line_ids : undefined;
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length > RELEASE_MAX || !raw.every(isPositiveInt)) {
    throw new RpcError('Услуги для работы указаны неверно — обновите окно оплаты.', 400);
  }
  return [...new Set(raw.map(Number))];
}

/**
 * Неотпущенные строки счёта: строки визита в смете ('added') при позициях этого счёта.
 * RELEASE_SELECT_V1 (ревью, решение владельца) — `dispensed` у товарной строки: товар
 * уже у пациента — по строке есть списание со склада или полки (stock_movements
 * 'dispense' на reference 'visit' / id строки), и оно не вернулось отменой ('void').
 * Это то же, по чему restoreSources возвращает товар. Окно оплаты не предлагает
 * выданный товар к отметке; невыданный отмечается, как услуга.
 */
function unreleasedLines(db, invoiceId) {
  return db.prepare(`
    SELECT vs.id, vs.service_id, vs.consultation_type_id, vs.doctor_id, vs.clinic_item_id,
           ii.id AS invoice_item_id, ii.quantity, ii.total,
           COALESCE(NULLIF(ii.description, ''), s.name, ct.name_ru, ct.name, '') AS name,
           COALESCE(NULLIF(u.full_name, ''), u.username) AS doctor_name,
           CASE WHEN vs.clinic_item_id IS NULL THEN 0
                ELSE COALESCE((SELECT SUM(m.qty) FROM stock_movements m
                                WHERE m.reference_type = 'visit' AND m.reference_id = vs.id
                                  AND m.kind IN ('dispense', 'void')), 0) < 0 END AS dispensed
      FROM visit_services vs
      JOIN invoice_items ii ON ii.id = vs.invoice_item_id
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
      LEFT JOIN users u ON u.id = vs.doctor_id
     WHERE ii.invoice_id = ? AND vs.status = 'added'
     ORDER BY ii.id, vs.id`).all(invoiceId);
}

/** Каждая отмеченная строка — из ЭТОГО счёта, не возвращена, не отменена и ещё не отпущена. */
function assertReleasable(db, invoiceId, ids) {
  if (!ids || !ids.length) return;
  const one = db.prepare(`
    SELECT vs.id, vs.status, vs.service_id, vs.consultation_type_id, vs.doctor_id, ii.invoice_id, ii.description
      FROM visit_services vs LEFT JOIN invoice_items ii ON ii.id = vs.invoice_item_id
     WHERE vs.id = ?`);
  const refunded = new Set(refundedOpenLineIds(db, ids).map(Number));
  for (const id of ids) {
    const r = one.get(id);
    // Возвращённая строка ушла со счёта (invoice_item_id = NULL, pay_refund_releases) —
    // называем причину словами возврата, а не «не из этого счёта».
    if (r && refunded.has(id)) throw rpcT(RpcError, 'Услуга {name} возвращена — в работу её не передают.', { name: lineLabel(db, r) }, 400);
    if (!r || r.invoice_id == null || Number(r.invoice_id) !== Number(invoiceId)) {
      throw rpcT(RpcError, 'Строка услуги №{id} не из этого счёта — передать её в работу этим счётом нельзя.', { id }, 400);
    }
    const name = lineLabel(db, r, { description: r.description });
    if (r.status === 'cancelled') throw rpcT(RpcError, 'Услуга {name} отменена — в работу её не передают.', { name }, 400);
    if (r.status !== 'added') throw rpcT(RpcError, 'Услуга {name} уже передана в работу — обновите окно оплаты.', { name }, 400);
  }
}

/**
 * Отпустить отмеченные строки до полной оплаты и записать выбор в журнал счёта.
 * `before` — счёт до операции; `why` — 'partial' | 'debt' | 'debt_paid'. Статус строки — тот же
 * 'queued', что ставит любая оплата (свой переход у вида услуги дальше ведут
 * экраны). Возвращает, сколько строк отпущено.
 */
function releaseChosenLines(db, before, ids, user, why) {
  if (!ids || !ids.length) return 0;
  const pick = db.prepare(`SELECT vs.*, ii.description AS item_description, ii.total AS item_total
                             FROM visit_services vs JOIN invoice_items ii ON ii.id = vs.invoice_item_id WHERE vs.id = ?`);
  const rows = ids.map((id) => pick.get(id)).filter(Boolean);
  const upd = db.prepare("UPDATE visit_services SET status = 'queued' WHERE id = ? AND status = 'added'");
  let n = 0;
  for (const r of rows) n += upd.run(r.id).changes;
  if (!n) return 0;
  const after = db.prepare('SELECT * FROM invoices WHERE id = ?').get(before.id);
  const sum = round2(rows.reduce((a, r) => a + (Number(r.item_total) || 0), 0));
  // RELEASE_SELECT_V1 (ревью) — 'debt_paid': долг, при котором записана и часть денег
  // (одна операция mark_invoice_debt) — отпущено при долге, а не «частичной оплатой».
  // i18n-exempt: запись журнала счёта хранится в базе (как остальные lineAudit)
  const whyWords = why === 'debt_paid' ? 'Долг с частичной оплатой' : why === 'debt' ? 'Долг' : 'Частичная оплата';
  lineAudit(db, {
    inv: after, number: before.invoice_number, visitId: before.visit_id, action: 'release_unpaid',
    fromStatus: before.status, toStatus: after.status, amount: 0,
    notes: whyWords + ' — в работу до полной оплаты: '
      + rows.map((r) => lineLabel(db, r, { description: r.item_description })).join('; ') + ' · ' + moneyWords(sum),
  }, user);
  return n;
}

/**
 * invoice_release_lines({ invoice_id }) — неотпущенные строки счёта для окна
 * оплаты («Что можно оказать сейчас»): { invoice_id, lines: [{ id, name, doctor,
 * total, quantity, product, dispensed }] }. Только чтение; правило то же, по которому
 * assertReleasable проверит выбор. RELEASE_SELECT_V1 (ревью) — dispensed: товар
 * уже выдан (окно его не предлагает, release-select.js releasableLine).
 */
export function invoiceReleaseLines(db, args, user) {
  requireRole(user, PAYMENT_ROLES);
  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) throw new RpcError('Счёт указан неверно.', 400);
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv) throw new RpcError('Счёт не найден.', 400);
  assertOwnBuilding(db, inv, 'Счёт');
  return {
    invoice_id: invoiceId,
    lines: unreleasedLines(db, invoiceId).map((r) => ({
      id: r.id, name: r.name || null, doctor: r.doctor_name || null,
      total: round2(Number(r.total) || 0), quantity: Number(r.quantity) || 1, product: r.clinic_item_id != null,
      dispensed: r.clinic_item_id != null && Number(r.dispensed) === 1,   // RELEASE_SELECT_V1 (ревью)
    })),
  };
}

export function recordPayment(db, args, user) {
  requireRole(user, PAYMENT_ROLES);
  { const seen = idemReplay(db, 'record_payment', args); if (seen) return seen; }   // V3120_FIX — повтор той же формы
  const releaseIds = releaseIdsArg(args);   // RELEASE_SELECT_V1 — что кассир отпускает при частичной оплате
  const expected = expectedBalanceArg(args);   // RELEASE_SELECT_V1 (ревью) — остаток, который видело окно

  const amount = args && args.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new RpcError('Сумма должна быть положительным числом.', 400);
  }
  // Round exactly once and use this single value everywhere (the balance
  // check, the credited paid_amount, and the stored payments row) so the
  // ledger invariant sum(payments) === invoices.paid_amount always holds,
  // even for sub-cent input amounts.
  const amt = round2(amount);
  if (!(Number.isFinite(amt) && amt > 0)) {
    throw new RpcError('Сумма должна быть положительным числом.', 400);
  }
  const method = args && args.method !== undefined ? args.method : 'cash';
  if (!PAYMENT_METHODS.includes(method)) {
    throw rpcT(RpcError, 'Неизвестный способ оплаты: {method}.', { method }, 400);
  }

  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) {
    throw new RpcError('Счёт указан неверно.', 400);
  }

  const run = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!invoice) {
      throw new RpcError('Счёт не найден.', 400);
    }
    assertOwnBuilding(db, invoice, 'Счёт');   // BRANCH_MONEY_GUARD_V1
    { const refusal = moneyDocRefusal(db, invoice); if (refusal) throw new RpcError(refusal, 400); }   // ревью C1 + CARD_SALE_V1
    if (invoice.status === 'void' || invoice.status === 'refunded') {
      throw rpcT(RpcError, 'Счёт {status} — операция по нему недоступна.', { status: statusRu(invoice.status) }, 400);
    }

    const balance = round2(invoice.total_amount - invoice.paid_amount);
    if (balance <= 0) {
      throw new RpcError('Счёт уже оплачен — к оплате 0.', 400);
    }
    assertExpectedBalance(balance, expected);   // RELEASE_SELECT_V1 (ревью) — до записи денег
    if (amt > balance) {
      throw rpcT(RpcError, 'Сумма больше остатка к оплате ({balance}).', { balance }, 400);
    }
    assertReleasable(db, invoiceId, releaseIds);   // RELEASE_SELECT_V1 — до первой записи: отказ не оставит платежа

    const newPaid = round2(invoice.paid_amount + amt);
    const status = invoiceStatusFor(invoice.total_amount, newPaid, invoice.status);

    // Stamp shift_id from the paying cashier's own OPEN shift only — never
    // from any client-supplied field (args.shift_id is ignored entirely).
    // SHIFT_AUTO_V2 — первый платёж дня сам открывает смену (нулевой остаток).
    const shiftId = ensureOpenShift(db, user).id;

    // ACQ_PROVIDER_V1 — необязательная пометка (провайдер эквайринга и т.п.);
    // произвольная строка, обрезается до 200 символов, деньги не трогает.
    const payNotes = typeof (args && args.notes) === 'string' ? args.notes.slice(0, 200) : '';
    const payInfo = db.prepare(`
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(invoiceId, amt, method, user.id, shiftId, payNotes);
    // DEPOSIT_WALLET_V1 — «с баланса» СПИСЫВАЕТ баланс. Раньше способ 'wallet'
    // принимался, а баланс не трогался: счёт закрывался деньгами из воздуха.
    if (method === 'wallet') {
      walletGuard(() => spendWallet(db, { patientId: invoice.patient_id, invoice, paymentId: payInfo.lastInsertRowid, amount: amt, user }));
    }
    // CARD_BALANCE_V1 — картой: остаток карты уменьшается в той же транзакции.
    if (method === 'gift_card') {
      walletGuard(() => spendCard(db, { cardId: args.card_id, invoice, paymentId: payInfo.lastInsertRowid, amount: amt, user }));
    }

    if (status === 'paid') {
      db.prepare(`
        UPDATE invoices
        SET paid_amount = ?, status = ?, paid_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
        WHERE id = ?
      `).run(newPaid, status, invoiceId);
      // CASHBACK_SERVER_V2 — счёт стал оплаченным: кэшбэк, один раз за жизнь счёта.
      if (invoice.status !== 'paid') creditCashbackOnPaid(db, db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId), user);
    } else {
      db.prepare(`
        UPDATE invoices
        SET paid_amount = ?, status = ?
        WHERE id = ?
      `).run(newPaid, status, invoiceId);
    }

    // RELEASE_SELECT_V1 — счёт оплачен полностью: в работу всё неотпущенное
    // (ревью: начатое и отменённое не трогается). Оплачен частично (или это доля
    // долга) — только отмеченное кассиром.
    if (status === 'paid') {
      releaseWholeInvoice(db, invoiceId);
    } else {
      releaseChosenLines(db, invoice, releaseIds, user, 'partial');
    }

    return idemRemember(db, 'record_payment', args, user, { invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) });
  });

  // DEPOSIT_WALLET_V1 — IMMEDIATE: баланс читается и списывается под одной
  // блокировкой записи, второй кассир ждёт и видит строку первого.
  const out = run.immediate();
  // CRM_REAL_BOOKING_V1 — заявка колл-центра закрывается приходом, а кнопку
  // «Пришёл» в клинике не нажимает никто (разбор — в crm/visit-status.js).
  // Деньги у окна кассы заочно не появляются, поэтому платёж по счёту визита
  // — доказательство не хуже. За транзакцией: воронка не вправе отменить
  // платёж, и молчит она сама.
  crmInvoiceEvidence(db, invoiceId);
  return out;
}

// SPLIT_PAY_V1 — оплата одного счёта несколькими способами за один приём
// (например: часть наличными, часть картой/эквайрингом). Все части проводятся
// в ОДНОЙ транзакции по тем же правилам, что record_payment: сумма частей не
// может превысить остаток счёта, каждая часть становится отдельной строкой
// payments (итоги смены по способам считаются как обычно).
/** Части оплаты (SPLIT_PAY_V1): проверены и округлены; отказ — словами части. Чистая. */
function parseTenders(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 5) {
    throw new RpcError('Укажите от одной до пяти частей оплаты.', 400);
  }
  return raw.map((t, i) => {
    const amount = t && t.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      throw rpcT(RpcError, 'Часть {n}: сумма должна быть положительным числом.', { n: i + 1 }, 400);
    }
    const amt = round2(amount);
    const method = t && t.method !== undefined ? t.method : 'cash';
    if (!PAYMENT_METHODS.includes(method)) {
      throw rpcT(RpcError, 'Часть {n}: неизвестный способ оплаты {method}.', { n: i + 1, method }, 400);
    }
    const notes = typeof (t && t.notes) === 'string' ? t.notes.slice(0, 200) : '';
    return { amt, method, notes, cardId: t && t.card_id };   // CARD_BALANCE_V1
  });
}

export function recordPaymentSplit(db, args, user) {
  requireRole(user, PAYMENT_ROLES);
  { const seen = idemReplay(db, 'record_payment_split', args); if (seen) return seen; }   // V3120_FIX — повтор той же формы

  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) {
    throw new RpcError('Счёт указан неверно.', 400);
  }
  const tenders = parseTenders(args && args.tenders);
  const totalTendered = round2(tenders.reduce((s2, t) => s2 + t.amt, 0));
  const releaseIds = releaseIdsArg(args);   // RELEASE_SELECT_V1 — как у record_payment
  const expected = expectedBalanceArg(args);   // RELEASE_SELECT_V1 (ревью) — остаток, который видело окно

  const run = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!invoice) throw new RpcError('Счёт не найден.', 400);
    assertOwnBuilding(db, invoice, 'Счёт');   // BRANCH_MONEY_GUARD_V1
    { const refusal = moneyDocRefusal(db, invoice); if (refusal) throw new RpcError(refusal, 400); }   // ревью C1 + CARD_SALE_V1
    if (invoice.status === 'void' || invoice.status === 'refunded') {
      throw rpcT(RpcError, 'Счёт {status} — операция по нему недоступна.', { status: statusRu(invoice.status) }, 400);
    }
    const balance = round2(invoice.total_amount - invoice.paid_amount);
    if (balance <= 0) throw new RpcError('Счёт уже оплачен — к оплате 0.', 400);
    assertExpectedBalance(balance, expected);   // RELEASE_SELECT_V1 (ревью) — до первой части
    if (totalTendered > balance) {
      throw rpcT(RpcError, 'Сумма больше остатка к оплате ({balance}).', { balance }, 400);
    }
    assertReleasable(db, invoiceId, releaseIds);   // RELEASE_SELECT_V1 — до первой части
    // Ревью M2 — все части «с баланса» вместе против НАСТОЯЩЕГО баланса, до
    // первой записи: отказ называет баланс пациента, а не остаток после
    // первой части.
    const walletTotal = round2(tenders.filter((t) => t.method === 'wallet').reduce((s2, t) => s2 + t.amt, 0));
    if (walletTotal > 0) {
      if (!invoice.patient_id) throw new RpcError('У счёта нет пациента — оплатить с баланса нельзя.', 400);
      const have = walletBalance(db, invoice.patient_id);
      if (walletTotal > have) throw rpcT(RpcError, 'На балансе пациента только {have} — списать {amount} нельзя.', { have, amount: walletTotal }, 400);
      // CASHBACK_LIMIT_V1 — ограничение кэшбэка проверяет spendWallet на каждой
      // части: сумма кэшбэка по счёту копится, отказ откатывает всю оплату.
    }

    const shiftId = ensureOpenShift(db, user).id;
    const insertPay = db.prepare(`
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const t of tenders) {
      const info = insertPay.run(invoiceId, t.amt, t.method, user.id, shiftId, t.notes);
      // DEPOSIT_WALLET_V1 — часть «с баланса» списывает баланс, как record_payment.
      if (t.method === 'wallet') {
        walletGuard(() => spendWallet(db, { patientId: invoice.patient_id, invoice, paymentId: info.lastInsertRowid, amount: t.amt, user }));
      }
      if (t.method === 'gift_card') {   // CARD_BALANCE_V1
        walletGuard(() => spendCard(db, { cardId: t.cardId, invoice, paymentId: info.lastInsertRowid, amount: t.amt, user }));
      }
    }

    const newPaid = round2(invoice.paid_amount + totalTendered);
    const status = invoiceStatusFor(invoice.total_amount, newPaid, invoice.status);
    if (status === 'paid') {
      db.prepare(`UPDATE invoices SET paid_amount = ?, status = ?, paid_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
        .run(newPaid, status, invoiceId);
      // CASHBACK_SERVER_V2 — см. record_payment.
      if (invoice.status !== 'paid') creditCashbackOnPaid(db, db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId), user);
    } else {
      db.prepare('UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?').run(newPaid, status, invoiceId);
    }

    // RELEASE_SELECT_V1 — полная оплата отпускает всё неотпущенное, часть — отмеченное.
    if (status === 'paid') {
      releaseWholeInvoice(db, invoiceId);
    } else {
      releaseChosenLines(db, invoice, releaseIds, user, 'partial');
    }

    return idemRemember(db, 'record_payment_split', args, user, { invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) });
  });

  const out = run.immediate();   // DEPOSIT_WALLET_V1 — см. record_payment
  crmInvoiceEvidence(db, invoiceId);   // CRM_REAL_BOOKING_V1 — см. record_payment
  return out;
}

// DEBT_BTN_V1 — «Оставить как долг»: кассир фиксирует, что пациент заплатит
// позже. Счёт переводится в статус debt (частичная оплата, если была, уже
// записана обычными платежами).
// RELEASE_SELECT_V1 (3.25.0) — в работу уходят только услуги, которые кассир
// отметил («Что можно оказать сейчас», release_line_ids); без отметок — ни одна:
// неотмеченные ждут оплаты и в лабораторию / к врачу не попадают. Нажать долг
// ещё раз с новыми отметками можно — счёт остаётся долгом.
// RELEASE_SELECT_V1 (ревью) — ДОЛГ С ЧАСТЬЮ ДЕНЕГ — ОДНА ОПЕРАЦИЯ. Окно кассы
// проводило часть (record_payment), брало новый ключ повтора и только потом звало
// долг: упал долг — повторное нажатие писало ВТОРОЙ платёж. Теперь части оплаты
// приходят сюда же (`tenders`, как у record_payment_split) и проводятся тем же
// путём (смена, баланс, карта, кэшбэк) в ОДНОЙ транзакции с долгом: отказ где
// угодно — ни платежа, ни долга. Ключ повтора (`idempotency_key`) — на всю
// операцию: повтор той же формы отвечает прежней квитанцией, другая форма — 409.
// Отмеченное несёт долг — одна запись журнала «Долг с частичной оплатой».
// Сумма, покрывающая остаток, — это оплата, а не долг: отказ.
export function markInvoiceDebt(db, args, user) {
  requireRole(user, PAYMENT_ROLES);
  { const seen = idemReplay(db, 'mark_invoice_debt', args); if (seen) return seen; }   // RELEASE_SELECT_V1 (ревью)

  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) {
    throw new RpcError('Счёт указан неверно.', 400);
  }
  const releaseIds = releaseIdsArg(args);   // RELEASE_SELECT_V1
  const expected = expectedBalanceArg(args);   // RELEASE_SELECT_V1 (ревью)
  const rawTenders = args && args.tenders != null ? args.tenders : null;
  const tenders = rawTenders !== null ? parseTenders(rawTenders) : null;   // RELEASE_SELECT_V1 (ревью) — часть денег
  const tendered = tenders ? round2(tenders.reduce((s2, t) => s2 + t.amt, 0)) : 0;

  const run = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!invoice) throw new RpcError('Счёт не найден.', 400);
    assertOwnBuilding(db, invoice, 'Счёт');   // BRANCH_MONEY_GUARD_V1
    if (invoice.status === 'void' || invoice.status === 'refunded') {
      throw rpcT(RpcError, 'Счёт {status} — операция по нему недоступна.', { status: statusRu(invoice.status) }, 400);
    }
    const balance = round2(invoice.total_amount - invoice.paid_amount);
    if (balance <= 0) throw new RpcError('Счёт уже оплачен — к оплате 0.', 400);
    assertExpectedBalance(balance, expected);   // RELEASE_SELECT_V1 (ревью)
    if (tenders && tendered >= balance) {
      throw new RpcError('Сумма покрывает остаток счёта — примите её оплатой, а не долгом.', 400);
    }
    assertReleasable(db, invoiceId, releaseIds);   // RELEASE_SELECT_V1 — до записи

    // RELEASE_SELECT_V1 (ревью) — часть денег: тот же путь, что «Разделить оплату»
    // (вложенная транзакция — точка сохранения внутри этой). Списка нет — в работу
    // она не отпускает ничего; отмеченное отпускает долг ниже.
    if (tenders) recordPaymentSplit(db, { invoice_id: invoiceId, tenders: rawTenders }, user);

    db.prepare("UPDATE invoices SET status = 'debt' WHERE id = ?").run(invoiceId);
    releaseChosenLines(db, invoice, releaseIds, user, tenders ? 'debt_paid' : 'debt');   // RELEASE_SELECT_V1 — только отмеченное

    return idemRemember(db, 'mark_invoice_debt', args, user, { invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) });
  });

  const out = tenders ? run.immediate() : run();   // DEPOSIT_WALLET_V1 — с деньгами баланс читается под блокировкой записи
  // CRM_REAL_BOOKING_V1 — «Оставить как долг» нажимают ПЕРЕД ПАЦИЕНТОМ:
  // кассир договаривается с человеком, что тот заплатит позже. Денег при
  // этом не появилось, поэтому crmInvoiceEvidence (он требует оплаты) тут не
  // подходит — доказательством является сам факт разговора у окна.
  if (out.invoice && out.invoice.visit_id) crmVisitEvidence(db, out.invoice.visit_id);
  return out;
}

// SVC_UNPAID_REMOVE_V1 — remove a service line AND repair its invoice in one
// atomic action (patient card «Услуги» trash button). Allowed only while no
// money has moved: an unpaid invoice shrinks by the line (discount re-clamped),
// an emptied invoice is deleted outright; paid/partial/debt bills refuse.
// An un-invoiced line simply deletes.
//
// HOLDINGS_FIRST_V1 (23.09) — И ВОЗВРАЩАЕТ ТОВАР, ЕСЛИ СТРОКА ТОВАРНАЯ.
//
// Вкладка «Услуги» карточки пациента показывает ВСЕ строки визита, товарные в
// том числе (списанный бинт — такая же строка visit_services, только с
// clinic_item_id вместо услуги), и корзина стоит на каждой. Значит эта дверь
// удаляет и выдачи — а удаляла она их так, будто товара в них не было: строка
// исчезала, товар не возвращался НИКОМУ, и подотчёт медсестры, из которого его
// взяли, оставался пустым. В журнале при этом навсегда повисало движение
// расхода, у которого больше нет ни строки визита, ни пациента: карточка
// отдела считала его «расходом на пациентов», а на какого — сказать было уже
// нечем.
//
// ОТКАЗАТЬ БЫЛО НЕЛЬЗЯ: тогда регистратура видит в карточке строку с корзиной,
// которую корзина не убирает, и уходит искать «Отменить выдачу» на другом
// экране — где её ждёт своя защита, отказывающая по счёту (rpc/inventory.js
// voidDispense не трогает строку, попавшую в счёт, даже неоплаченный). Здесь же
// счёт чинится в той же транзакции, поэтому дверь остаётся одна.
//
// ЗАЩИТЫ ОСТАЛИСЬ ТЕ, ЧТО БЫЛИ. Оказанную строку не удалить, чужое здание не
// тронуть, счёт с деньгами — отказ. Возврат идёт ПО ИСТОЧНИКАМ движений
// (restoreSources), поэтому выдача, покрытая наполовину подотчётом и наполовину
// складом, возвращается двумя частями, каждая своему держателю.
const REMOVE_SERVICE_ROLES = ['admin', 'registrar'];

// PACKAGES_V1 (ревью I-2 / M-3) — сумма СОБСТВЕННЫХ скидок строк счёта
// (скидки пакета). Читается до правки строки: разница между скидкой счёта и
// этой суммой — ОСТАТОК (ручная / категорийная скидка на строки без своей).
function invoiceOwnDiscount(db, invoiceId) {
  return round2(db.prepare('SELECT COALESCE(SUM(discount_amount), 0) s FROM invoice_items WHERE invoice_id = ?').get(invoiceId).s);
}

// V3120_FIX (FATAL-1) — БАЗА ОСТАТКА СКИДКИ: сумма строк счёта без своей
// скидки. Читается ДО правки строки, как invoiceOwnDiscount, и уходит в
// repriceUnpaidInvoice как oldBase — остаток скидки (ручная / группа пациента)
// пересчитывается пропорционально новой базе. Без неё убранная строка VIP
// оставляла на счёте всю прежнюю скидку группы (38 250 вместо 33 000).
function invoiceRestBase(db, invoiceId) {
  return round2(db.prepare(`SELECT COALESCE(SUM(CASE WHEN COALESCE(discount_amount, 0) > 0 THEN 0 ELSE total END), 0) b
                              FROM invoice_items WHERE invoice_id = ?`).get(invoiceId).b);
}

// PACKAGES_V1 (ревью I-2 / M-3) — ИТОГИ НЕОПЛАЧЕННОГО СЧЁТА ПОСЛЕ ПРАВКИ СТРОКИ.
//
// Скидка счёта состоит из двух частей (createInvoiceForVisit): своих скидок
// строк пакета и остатка, который лежит только на строках без своей скидки и
// зажат их суммой. Прежде правка вычитала из скидки счёта лишь скидку самой
// строки, и остаток оставался прежним: убрали единственный анализ — ручные
// 30 000 висели на счёте без строки; убрали большой анализ — остаток ложился на
// маленький и уводил его в минус. Здесь обе части собираются заново:
//   своя   = SUM(discount_amount) оставшихся строк;
//   остаток = прежний остаток (не больше), но не меньше пола категории пациента
//            (тот же пол, что при выставлении) и не больше суммы строк без своей
//            скидки.
// Строка пакета, заменённая другой услугой, теряет скидку пакета и становится
// строкой «без своей» — пол категории ложится и на неё (ревью M-3).
//
// BILLING_AUDIT_FIX_V1 (B4) — ПОСЛЕ ПЕРЕСЧЁТА ДЕЙСТВУЕТ ТО ЖЕ ПРАВИЛО НУЛЯ, ЧТО
// ПРИ ВЫСТАВЛЕНИИ (settleZeroTotal ниже).
// (B5) — пол скидки группы пациента не ложится на счёт плательщика.
// (B1) — `oldBase`: возврат строки. Остаток скидки (ручная / категорийная на
// строки без своей) уменьшается пропорционально ушедшей базе, а не держится
// прежней суммой — иначе вся ручная скидка счёта легла бы на оставшиеся
// строки, и возврат одной услуги удешевлял бы другие.
// V3120_FIX (FATAL-1) — `oldBase` передают ВСЕ три двери (удалить, заменить,
// вернуть строку). Без него удаление ЭКГ у VIP 15 % держало прежние 38 250
// скидки на 220 000 (17,4 %) вместо 33 000: max(прежний остаток, пол группы)
// брал прежний остаток.
// CASHIER_HEAD_V1 (ревью I3, мигр. 219) — `absolute`: правка строк
// НЕОПЛАЧЕННОГО счёта (удалить, заменить, сменить врача, добавить). Ручная
// часть скидки считается от того, как её ДАЛИ (invoices.manual_discount —
// сумма, manual_base — база строк без своей скидки тогда): сумма ×
// min(база сейчас, база тогда) / база тогда. Меньше база — меньше скидка в
// той же доле (FATAL-1 и ревью I-2 пакетов — прежние решения); база
// вернулась — скидка вернулась; база выросла — не больше данной суммы. Прежде
// доля бралась от ПРЕДЫДУЩЕЙ правки и не возвращалась: 30 000 на 150 000,
// врач A→B→A — к оплате 130 000 вместо 120 000. У счёта до 219 (NULL) пара
// выводится один раз: остаток скидки сверх пола группы и прежняя база.
// Возврат строки (refund_invoice_line) остаётся при прежней доле — там деньги
// уже приняты, и это другое правило (B1).
function repriceUnpaidInvoice(db, inv, oldOwn, { oldBase = null, absolute = false } = {}) {
  const left = db.prepare(`SELECT COALESCE(SUM(total), 0) s,
                                  COALESCE(SUM(discount_amount), 0) own,
                                  COALESCE(SUM(CASE WHEN COALESCE(discount_amount, 0) > 0 THEN 0 ELSE total END), 0) base
                             FROM invoice_items WHERE invoice_id = ?`).get(inv.id);
  const subtotal = round2(left.s);
  const own = round2(left.own);
  const base = round2(left.base);
  // REFUND_ANY_V1 — и у счёта стационара пола группы нет: его собирает
  // buildAdmissionInvoice без скидки группы, и возврат одной строки иначе дарил
  // бы скидку оставшимся.
  // DISCOUNT_V2 — «Без скидки» и промокод пол группы не берут и при правке строк.
  const catPct = (inv.payer_id || inv.admission_id || !floorApplies(inv)) ? 0 : patientCategoryDiscount(db, inv.patient_id);
  // DISCOUNT_RATES_V1 — строки по ставкам несут скидку сами (у 0 % — нулевую): пол группы —
  // только на строки без ставок. Счёт без ставок — та же база, что прежде.
  const floor = round2(invoiceFloorBase(db, inv.id) * catPct / 100);
  let oldRest = Math.max(round2((Number(inv.discount_amount) || 0) - oldOwn), 0);
  let given = null; let givenBase = null;
  if (absolute) {
    const known = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
    if (known(inv.manual_discount) && known(inv.manual_base)) {
      given = Math.max(round2(Number(inv.manual_discount)), 0);
      givenBase = Math.max(round2(Number(inv.manual_base)), 0);
    } else {
      const was = oldBase !== null ? oldBase : base;
      const oldFloor = round2(was * catPct / 100);
      given = oldRest > oldFloor + 0.005 ? oldRest : 0;
      givenBase = was;
    }
    oldRest = givenBase > 0 ? round2(given * Math.min(base, givenBase) / givenBase) : 0;
  } else if (oldBase !== null) {
    oldRest = oldBase > 0 ? round2(oldRest * Math.min(base, oldBase) / oldBase) : 0;
  }
  const rest = round2(Math.min(Math.max(oldRest, floor), base));
  const discount = Math.min(round2(own + rest), subtotal);
  const total = round2(subtotal - discount);
  if (absolute) {
    db.prepare('UPDATE invoices SET subtotal = ?, discount_amount = ?, total_amount = ?, manual_discount = ?, manual_base = ? WHERE id = ?')
      .run(subtotal, discount, total, given, givenBase, inv.id);
  } else {
    db.prepare('UPDATE invoices SET subtotal = ?, discount_amount = ?, total_amount = ? WHERE id = ?')
      .run(subtotal, discount, total, inv.id);
  }
  settleZeroTotal(db, inv.id);
  return db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
}

// BILLING_AUDIT_FIX_V1 (B4) — СТАТУС СЧЁТА БЕЗ ДЕНЕГ ПОСЛЕ ПЕРЕСЧЁТА СУММЫ.
//
// Счёт, ставший нулевым (убрали платную услугу, заменили на бесплатную),
// оставался «Не оплачен» навсегда: record_payment отказывает при остатке 0, а
// строки висели «ожидает оплату». Теперь — как в createInvoiceForVisit
// (FREE_SERVICE_V1): ноль — это 'paid' с отметкой времени и строки в
// очередь. И обратно: бесплатный счёт, получивший платную строку, снова
// 'unpaid'. Касается только счёта, по которому денег нет (paid_amount 0).
function settleZeroTotal(db, invoiceId) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv || (Number(inv.paid_amount) || 0) !== 0) return;
  if (inv.status === 'void' || inv.status === 'refunded') return;
  const total = round2(Number(inv.total_amount) || 0);
  if (total <= 0 && inv.status !== 'paid') {
    db.prepare("UPDATE invoices SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(invoiceId);
    releaseWholeInvoice(db, invoiceId);   // RELEASE_SELECT_V1 (ревью) — и отменённая строка не оживает
  } else if (total > 0 && inv.status === 'paid') {
    db.prepare("UPDATE invoices SET status = 'unpaid', paid_at = NULL WHERE id = ?").run(invoiceId);
    // CASHIER_HEAD_V1 (ревью I1) — счёт снова к оплате, значит и его
    // неначатые строки снова ждут кассу: из очереди они уходят, номер
    // очереди снимается (его выдаст оплата). Иначе врач принимал и получал
    // долю по услуге, которую пациент не оплатил.
    db.prepare(`
      UPDATE visit_services SET status = 'added', queue_key = NULL, queue_no = NULL
       WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
         AND status NOT IN ('added', 'cancelled', 'in_progress', 'completed', 'collected', 'resulted')
    `).run(invoiceId);
  }
}

// BILLING_AUDIT_FIX_V1 (B-minor) — статус счёта словами кассы, а не кодом
// («счёт уже paid»).
const STATUS_RU = { paid: 'оплачен', partial: 'оплачен частично', debt: 'переведён в долг', void: 'отменён', refunded: 'возвращён', unpaid: 'не оплачен' };
function statusRu(st) { return STATUS_RU[st] || st; }

// Счёт, который ещё можно править строками: денег по нему нет, и он либо
// «Не оплачен», либо бесплатный (итог 0), закрытый при выставлении. Бесплатный
// раньше отказывал «счёт уже paid», и убрать из него строку было нечем.
function editableInvoiceRefusal(inv, db = null) {
  if (!inv) return null;
  const free = inv.status === 'paid' && !(Number(inv.paid_amount) > 0) && !(Number(inv.total_amount) > 0);
  if (!(inv.paid_amount > 0) && (inv.status === 'unpaid' || free)) {
    // CASHIER_HEAD_V1 (ревью) — счёт, по которому платежи УЖЕ БЫЛИ (оплатили и
    // вернули), денег не держит, но хранит скидку после продажи
    // (post_sale_discount) и возвраты по строкам: правка строк разошлась бы с
    // ними. Такой счёт отменяют и выставляют заново.
    if (db && db.prepare('SELECT 1 FROM payments WHERE invoice_id = ? LIMIT 1').get(inv.id)) {
      return 'по счёту уже проводились платежи (оплата или возврат) — строки в нём не правят: отмените счёт в кассе и выставьте заново.';
    }
    return null;
  }
  return 'счёт уже ' + (inv.paid_amount > 0 ? 'оплачен (частично)' : statusRu(inv.status))
    + ' — сначала оформите возврат или отмените его в кассе.';
}

// INPATIENT_MONEY_FIX_V1 — ВЫПОЛНЕННАЯ РАБОТА НЕ СНИМАЕТСЯ И НЕ ПОДМЕНЯЕТСЯ
// (PERFORMED_LINE_STATUSES) и REFUND_ANY_V1 (ревью B3) — ОДНО ПРАВИЛО «ПО
// СТРОКЕ ВИЗИТА ЕСТЬ РАБОТА» (lineHasWork): статус работы ИЛИ след —
// результат анализа, документ, сообщение анализатора. Ревью B4 (п. 9) —
// правило переехало без изменений в domain/line-work.js: им же судит перевод
// статуса (visit-status-guard.js) и отметка процедуры (rpc/procedures.js).
// Здесь оба имени отдаются дальше, как прежде (cashier.js, тесты); импорт — в
// шапке файла.
export { PERFORMED_LINE_STATUSES, lineHasWork };

// REFUND_SWAP_V1 — `code`: замена в оплаченном счёте отвечает кодом
// line_performed, и окно замены (cashier-line-fix.js openRefundSwap)
// предлагает «Вернуть эту услугу и выставить новую». Текст отказа прежний;
// остальные двери зовут без кода и отвечают, как раньше. «Работа начата» —
// то же правило lineHasWork, что у возврата строки и окна «Вернуть услугу».
function assertNotPerformed(db, vs, verb, code = null) {
  if (!lineHasWork(db, vs)) return;   // REFUND_ANY_V1 (ревью B3) — одно правило
  const e = new RpcError('услуга уже оказывается/оказана (взята проба, есть результат или документ) — ' + verb + ' нельзя.', 400);
  if (code) e.code = code;
  throw e;
}

export function removeUnpaidService(db, args, user, { rpc = 'remove_unpaid_service', cashier = false } = {}) {
  requireLineFix(db, user, 'delete');   // CASHIER_HEAD_V1 — право кассы или вкладка «Услуги: Удаление»

  const vsId = args && args.visit_service_id;
  if (!isPositiveInt(vsId)) {
    throw new RpcError('Строка услуги указана неверно.', 400);
  }
  { const seen = idemReplay(db, rpc, args); if (seen) return seen; }   // CASHIER_HEAD_V1 — ключ повтора
  let visitId = null;

  const run = db.transaction(() => {
    const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
    if (!vs) throw new RpcError('Строка услуги не найдена.', 400);
    // BRANCH_MONEY_GUARD_V1 — удаление здесь означает надгробие в журнале (084),
    // то есть строка исчезнет и в том здании, где её сделали.
    assertOwnBuilding(db, vs, 'Услуга');
    assertNotPerformed(db, vs, 'удалить');   // INPATIENT_MONEY_FIX_V1
    assertLineMonthOpen(db, vs);             // CASHIER_HEAD_V1 — закрытый месяц оплаты врачей заморожен

    // FK order: visit_services.invoice_item_id references invoice_items, so
    // the service LINE is deleted first, then its invoice item, then (if
    // emptied) the invoice itself. Guards run before anything is touched.
    const item = vs.invoice_item_id != null
      ? db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(vs.invoice_item_id)
      : null;
    const inv = item ? db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id) : null;
    if (item && !inv) throw new RpcError('Счёт не найден.', 500);
    if (inv) assertOwnBuilding(db, inv, 'Счёт');   // BRANCH_MONEY_GUARD_V1
    if (cashier) assertNotPayerInvoice(inv);        // CASHIER_HEAD_V1 (ревью)
    { const refusal = editableInvoiceRefusal(inv, db); if (refusal) throw new RpcError(refusal, 400); }   // BILLING_AUDIT_FIX_V1 (B-minor)
    visitId = vs.visit_id;

    // HOLDINGS_FIRST_V1 — товар возвращается ДО удаления строки: источники
    // читаются из движений ЭТОЙ строки (reference_id = vsId), а после DELETE
    // их не с чем было бы связать. Возврат пишет свои движения 'void', и
    // журнал сходится в ноль по этой строке — сироты не остаётся.
    const sources = vs.clinic_item_id != null
      ? restoreSources(db, 'visit', vsId, vs.clinic_item_id, vs.quantity, user)
      : [];

    db.prepare('DELETE FROM visit_services WHERE id = ?').run(vsId);
    // CASHIER_HEAD_V1 (ревью) · CRM_ONE_WAY_V1 (O3) — строка записи карточки, державшая
    // снятую строку, не снимается: она ждёт в карточке без дня (отпущенная) и сама в визит
    // не вернётся — записать снова может только оператор.
    try { releaseVisitLine(db, vsId, vs.visit_id); } catch { /* таблицы нет в этой сборке */ }

    let invoiceDeleted = false;
    let invoice = null;
    if (item) {
      const oldOwn = invoiceOwnDiscount(db, inv.id);   // PACKAGES_V1 — ДО удаления строки
      const oldBase = invoiceRestBase(db, inv.id);      // V3120_FIX (FATAL-1) — тоже ДО
      db.prepare('DELETE FROM invoice_items WHERE id = ?').run(item.id);
      const left = db.prepare('SELECT COUNT(*) n FROM invoice_items WHERE invoice_id = ?').get(inv.id);
      if (left.n === 0) {
        // CASHIER_HEAD_V1 — журнал правок этого счёта остаётся (с номером
        // счёта), но ссылку на удаляемый счёт отпускает: внешний ключ.
        db.prepare('UPDATE invoice_audit_log SET invoice_id = NULL WHERE invoice_id = ?').run(inv.id);
        db.prepare('DELETE FROM invoices WHERE id = ?').run(inv.id);
        invoiceDeleted = true;
      } else {
        invoice = repriceUnpaidInvoice(db, inv, oldOwn, { oldBase, absolute: true });   // V3120_FIX (FATAL-1); CASHIER_HEAD_V1 (I3)
      }
      // CASHIER_HEAD_V1 — журнал счёта: кто и что убрал. Счёт, оставшийся без
      // строк, удалён — запись остаётся с его номером, но без ссылки на него.
      lineAudit(db, {
        inv: invoiceDeleted ? null : invoice, number: inv.invoice_number, visitId: vs.visit_id,
        action: 'line_remove', fromStatus: inv.status, toStatus: invoiceDeleted ? 'deleted' : invoice.status,
        amount: invoiceDeleted ? 0 : invoice.total_amount,
        notes: 'Убрана услуга: ' + lineLabel(db, vs, item) + ' · ' + moneyWords(item.total)
          + (invoiceDeleted ? ' (счёт остался без услуг и удалён)' : ''),
      }, user);
    }
    return idemRemember(db, rpc, args, user, { removed: true, invoice_deleted: invoiceDeleted, invoice, sources });
  });

  const out = run();
  // CASHIER_HEAD_V1 (ревью) · CRM_ONE_WAY_V1 — карточка узнала о снятой строке в транзакции выше.
  return out;
}

// SVC_CHANGE_V1 — замена услуги в строке визита, пока по счёту не было денег.
// Строка получает новую услугу и цену из каталога; если строка уже в
// НЕОПЛАЧЕННОМ счёте — позиция счёта и итоги (subtotal/discount/total)
// пересчитываются в той же транзакции. Оплаченный/частично оплаченный счёт
// не трогаем — сначала возврат/отмена в кассе.
export function changeUnpaidService(db, args, user, { rpc = 'change_unpaid_service', cashier = false } = {}) {
  requireLineFix(db, user, 'edit');   // CASHIER_HEAD_V1 — право кассы или вкладка «Услуги: Изменение»

  const vsId = args && args.visit_service_id;
  const newServiceId = args && args.new_service_id;
  if (!isPositiveInt(vsId)) throw new RpcError('Строка услуги указана неверно.', 400);
  if (!isPositiveInt(newServiceId)) throw new RpcError('Новая услуга указана неверно.', 400);
  // CASHIER_LINE_EDIT_V1 — исполнитель новой услуги в той же двери: doctor_id — выбранный (его цена),
  // no_doctor — без исполнителя (анализ, процедура: врач прежней услуги на строке не остаётся). Ни
  // того ни другого — как прежде: исполнитель строки остаётся.
  const rawDoc = args ? args.doctor_id : undefined;
  const pickDoctor = rawDoc === undefined || rawDoc === null || rawDoc === '' ? null : rawDoc;
  if (pickDoctor !== null && !isPositiveInt(pickDoctor)) throw new RpcError('Исполнитель указан неверно.', 400);
  const dropDoctor = !!(args && (args.no_doctor === true || args.no_doctor === 1));
  if (dropDoctor && pickDoctor !== null) throw new RpcError('Укажите исполнителя или «Без врача» — не то и другое сразу.', 400);
  { const seen = idemReplay(db, rpc, args); if (seen) return seen; }   // CASHIER_HEAD_V1 — ключ повтора

  const run = db.transaction(() => {
    const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
    if (!vs) throw new RpcError('Строка услуги не найдена.', 400);
    assertOwnBuilding(db, vs, 'Услуга');   // BRANCH_MONEY_GUARD_V1
    assertNotPerformed(db, vs, 'заменить');   // INPATIENT_MONEY_FIX_V1
    assertLineMonthOpen(db, vs);              // CASHIER_HEAD_V1
    // HOLDINGS_FIRST_V1 — ТОВАРНУЮ СТРОКУ ЗАМЕНИТЬ НЕЛЬЗЯ.
    //
    // Вкладка «Услуги» карточки пациента показывает ВСЕ строки визита, товарные
    // в том числе (списанный бинт — та же visit_services, только с
    // clinic_item_id вместо услуги), и «Заменить услугу» стояла на них рядом с
    // корзиной. Промах мимо корзины давал химеру: строка начинала считаться
    // консультацией, три бинта оставались списанными, clinic_item_id — на
    // месте, и карточка отдела считала этот расход против строки с названием
    // услуги. Разобрать такую строку потом нечем: цена уже от услуги, товар уже
    // у пациента.
    //
    // Выхода два, и оба есть: убрать строку (removeUnpaidService вернёт товар
    // по источникам) или списать нужный товар заново. Кнопки на товарной строке
    // больше и нет (views/patient-card.js), но запрет стоит здесь — там, где
    // происходит подмена, а не там, где сегодня о ней известно.
    if (vs.clinic_item_id != null) {
      throw new RpcError('это списанный товар, а не услуга — уберите строку и спишите товар заново.', 400);
    }
    const svc = db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(newServiceId);
    if (!svc) throw new RpcError('новая услуга не найдена или неактивна.', 400);
    // CASHIER_HEAD_V1 (ревью I4) — хирургию без койки не подставить и заменой.
    { const r = surgeryWithoutBedRefusal(db, newServiceId, vs.visit_id); if (r) throw new RpcError(r, 400); }
    // CASHIER_LINE_EDIT_V1 — исполнитель строки после замены.
    const newDoctor = pickDoctor !== null ? Number(pickDoctor) : (dropDoctor ? null : vs.doctor_id);
    if (pickDoctor !== null) assertPerformer(db, newDoctor, newServiceId);
    else if (dropDoctor && cashierRequiresDoctor(db, svc)) throw new RpcError('Для этой услуги нужен врач — выберите исполнителя.', 400);
    // DUP_STOP_V1 — новая услуга уже назначена в этом визите — отказ (или обход с причиной).
    const orders = assertChangedOrder(db, vs, { ...vs, service_id: newServiceId, consultation_type_id: null, doctor_id: newDoctor }, { user, reason: repeatReasonArg(args) });

    const item = vs.invoice_item_id != null
      ? db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(vs.invoice_item_id)
      : null;
    const inv = item ? db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id) : null;
    if (item && !inv) throw new RpcError('Счёт не найден.', 500);
    if (inv) assertOwnBuilding(db, inv, 'Счёт');   // BRANCH_MONEY_GUARD_V1
    if (cashier) assertNotPayerInvoice(inv);        // CASHIER_HEAD_V1 (ревью)
    { const refusal = editableInvoiceRefusal(inv, db); if (refusal) throw new RpcError(refusal, 400); }   // BILLING_AUDIT_FIX_V1 (B-minor)

    const qty = vs.quantity || 1;
    // BILLING_AUDIT_FIX_V1 (B3) — НОВАЯ УСЛУГА ОЦЕНИВАЕТСЯ ТАК ЖЕ, КАК ПРИ
    // ВЫСТАВЛЕНИИ. Здесь стояла цена каталога и прежнее слово тарифа строки:
    // врач с личной ценой терял её, а тариф старой услуги («второй визит»)
    // оставался на строке новой. Теперь тариф спрашивается заново
    // (service_price_quote по дню ЭТОГО визита, сам визит исключён), а цена —
    // lineUnitPrice: тариф поверх каталога; личная цена врача строки — с той же
    // скидкой тарифа (OWN_PRICE_TIER_RATIO_V1). Одно правило с кассой и выплатой врачу.
    const visitRow = db.prepare('SELECT patient_id, visit_date FROM visits WHERE id = ?').get(vs.visit_id);
    const tier = quoteTier(db, visitRow, vs.visit_id, newServiceId, user);
    const unit = round2(lineUnitPrice(db, { ...vs, doctor_id: newDoctor, service_id: newServiceId, clinic_item_id: null, consultation_type_id: null, price_tier: tier, package_full: null, package_price: null }, { service: svc }));   // SERVICES_PACKAGES_V1 — у новой услуги цены пакета нет; CASHIER_LINE_EDIT_V1 — цена исполнителя после замены
    const lineTotal = round2(unit * qty);
    const before = item ? lineLabel(db, vs, item) + ' · ' + moneyWords(item.total) : null;   // CASHIER_HEAD_V1 — для журнала
    // PACKAGES_V1 — другая услуга уже не услуга пакета: строка теряет пакет и
    // его скидку (скидка счёта уменьшается на неё же ниже).
    // FINAL_MONEY_FIX_V1 (M5) — строка стала УСЛУГОЙ: вид приёма консультации с
    // неё снимается, иначе остаётся химера «услуга + вид приёма».
    // CASHIER_HEAD_V1 (ревью I5) — номер очереди прежней услуги снимается:
    // другая услуга — другая очередь; номер выдаст оплата.
    // SERVICES_PACKAGES_V1 — и цена пакета, записанная на строке, уходит с ним.
    db.prepare('UPDATE visit_services SET service_id = ?, doctor_id = ?, unit_price = ?, total = ?, package_id = NULL, package_full = NULL, package_price = NULL, price_tier = ?, consultation_type_id = NULL, queue_key = NULL, queue_no = NULL WHERE id = ?')
      .run(newServiceId, newDoctor, unit, lineTotal, tier, vsId);   // CASHIER_LINE_EDIT_V1 — и исполнитель
    logRepeatOrders(db, orders, user);   // DUP_STOP_V1

    let invoice = null;
    if (item) {
      const oldOwn = invoiceOwnDiscount(db, inv.id);   // PACKAGES_V1 — ДО правки строки
      const oldBase = invoiceRestBase(db, inv.id);      // V3120_FIX (FATAL-1) — тоже ДО
      const group = patientGroupDiscount(db, inv.patient_id);
      const rateSrc = invoiceRateSource(db, inv, group);   // ревью S5 M-2 — ДО сброса строки
      const desk = deskPartOf(db, inv, group, item);   // ревью S5 H-1 — часть кассы на строке, ДО сброса
      db.prepare('UPDATE invoice_items SET service_id = ?, description = ?, unit_price = ?, total = ?, discount_amount = 0, discount_rate = NULL, discount_doctor_share = NULL WHERE id = ?')
        .run(newServiceId, svc.name || '', unit, lineTotal, item.id);
      // DISCOUNT_RATES_V1 — ставка группы по НОВОЙ услуге (Консультации 100 % → УЗИ 20 %);
      // ревью S5 H-1 — и та же доля скидки кассы от нового остатка строки.
      rerateChangedLine(db, inv, group, item.id, desk, rateSrc);
      invoice = repriceUnpaidInvoice(db, inv, oldOwn, { oldBase, absolute: true });   // V3120_FIX (FATAL-1); CASHIER_HEAD_V1 (I3)
      lineAudit(db, {
        inv: invoice, number: inv.invoice_number, visitId: vs.visit_id, action: 'line_change_service',
        fromStatus: inv.status, toStatus: invoice.status, amount: invoice.total_amount,
        notes: 'Замена услуги: ' + before + ' → «' + (svc.name || '—') + '» · ' + moneyWords(lineTotal),
      }, user);
    }

    return idemRemember(db, rpc, args, user, { changed: true, line: db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId), invoice });
  });

  const out = run();
  if (out && out.repeated) return out;
  // CRM_CALENDAR_MIRROR_V1 (разбор ревью M1) — заявка CRM узнаёт о замене услуги
  // в записи; иначе зеркало приняло бы её за правку заявки и вернуло прежнюю.
  if (out && out.changed) syncLineFromVisit(db, vsId);
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// CASHIER_HEAD_V1 (2026-09-28) — КАССА ИСПРАВЛЯЕТ УСЛУГИ В НЕОПЛАЧЕННОМ СЧЁТЕ.
// ═══════════════════════════════════════════════════════════════════════════
//
// Владелец: «fix in the roles for the cashier, so it can change service and
// provider for appointed + add service, and if created invoice. It should be
// switchable in the roles so cashier either only accepts [payments] or accepts
// and makes small fixes».
//
// КТО. Две дороги, и у каждой своё право:
//   • касса — право «Исправляет услуги в счёте» (cashier.lines) в «Настройки →
//     Роли → Касса». Правило перехода у строки — «только администратор»
//     (permission-catalog.js `adminDefault`): роль, которая право не
//     настраивала, его НЕ имеет, и касса после обновления только принимает
//     оплату. Старшему кассиру (надстройка head_cashier) право выдано
//     миграцией 218;
//   • регистратура и администратор — по своей роли, но (ревью I2) с ТЕМ ЖЕ
//     правом вкладки «Услуги» карты пациента, что и прежние двери
//     change_unpaid_service / remove_unpaid_service: «Изменение» — заменить,
//     сменить врача, добавить; «Удаление» — убрать. Иначе закрытая вкладка
//     обходилась бы дверью кассы.
//
// ЧТО. Только строки, по которым ДЕНЕГ ЕЩЁ НЕТ и НЕ БЫЛО: счёт «Не оплачен»
// или бесплатный на ноль, без единого платежа в истории
// (editableInvoiceRefusal). Частично оплаченный — нет: возвраты, кэшбэк и
// доля врача от оплаты держатся на том, что строки счёта с деньгами задним
// числом не меняются; оплаченное снимает «Вернуть услугу». Счёт плательщику
// (страховой, организации) касса не правит. Всегда отказ: начатая работа,
// чужое здание, закрытый месяц оплаты врачей, хирургия без койки.
//
// ЖУРНАЛ. Каждое исправление по счёту — строка invoice_audit_log: кто, что
// было, что стало и итог счёта после. Ключ повтора (idempotency_key) — как у
// денежных дверей кассы: повтор той же формы ничего не двигает.

// Касса по своему праву. isAdminUser исключён намеренно: у администратора
// grantAllowsAdminOr отвечает «да» и без записи, а его дорога — вторая.
function cashierGrantPath(db, user) {
  return !isAdminUser(user) && grantAllowsAdminOr(db, user, 'cashier.lines', 'edit');
}

export function canFixInvoiceLines(db, user) {
  return cashierGrantPath(db, user) || hasAnyRole(user, REMOVE_SERVICE_ROLES);
}

function requireLineFix(db, user, need = 'edit') {
  if (cashierGrantPath(db, user)) return;
  if (hasAnyRole(user, REMOVE_SERVICE_ROLES)) {
    if (need === 'delete') requireServicesDelete(db, user); else requireServicesEdit(db, user);
    return;
  }
  throw new RpcError('Исправлять услуги в счёте — недоступно вашей роли: касса только принимает оплату. Право «Исправляет услуги в счёте» включает администратор в «Настройки → Роли» (раздел «Касса»).', 403);
}

function assertNotPayerInvoice(inv) {
  if (inv && inv.payer_id != null) {
    throw new RpcError('Счёт выставлен плательщику (страховой или организации) — его строки у кассы не правят.', 400);
  }
}

// Закрытый месяц оплаты врачей («Оплата врачей → Закрыть месяц», миграция 163)
// заморожен: строки его визитов не меняются ни услугой, ни врачом, ни
// составом — иначе закрытое начисление разошлось бы с визитами. Месяц —
// МЕСТНЫЙ месяц дня ВИЗИТА (ревью): отчёт оплаты врачей делит работу по
// местному дню визита, и визит 1 октября в 01:00 — октябрьский, хотя в UTC
// это ещё сентябрь.
function assertVisitMonthOpen(db, visitId) {
  const row = db.prepare(`SELECT ${localMonth('visit_date')} AS m FROM visits WHERE id = ?`).get(visitId);
  if (row && row.m && db.prepare('SELECT 1 FROM pay_periods WHERE month = ?').get(row.m)) {
    throw new RpcError('Начисления врачам за этот месяц закрыты — услуги визита этого месяца уже не меняют.', 409);
  }
}
function assertLineMonthOpen(db, vs) {
  assertVisitMonthOpen(db, vs.visit_id);
}

// Тариф строки («второй» / «повторный» визит) — по дню ЭТОГО визита, сам визит
// исключён (BILLING_AUDIT_FIX_V1 B3). Одно правило на замену и добавление.
// Расчёт — без проверки роли (quoteServicePrices): право проверила дверь.
function quoteTier(db, visitRow, visitId, serviceId) {
  if (!visitRow || !visitRow.patient_id) return 'primary';
  const visitDay = db.prepare(`SELECT ${localDate('?')} AS d`).get(visitRow.visit_date).d;
  const q = quoteServicePrices(db, { patient_id: visitRow.patient_id, service_ids: [serviceId], visit_id: visitId, date: visitDay }).quotes[serviceId];
  return q && (q.tier === 'secondary' || q.tier === 'repeat') ? q.tier : 'primary';
}

// «150 000» — сумма словами журнала (обычный пробел, не неразрывный).
function moneyWords(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

// «Приём терапевта», Врач Первый — строка услуги словами журнала.
function lineLabel(db, vs, item = null) {
  let name = item && item.description ? item.description : null;
  if (!name && vs.service_id != null) {
    const s = db.prepare('SELECT name FROM services WHERE id = ?').get(vs.service_id);
    name = s && s.name;
  }
  if (!name && vs.consultation_type_id != null) {
    const c = consultationFor(db, vs.consultation_type_id, vs.doctor_id);
    name = c && c.name;
  }
  const doc = vs.doctor_id != null ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(vs.doctor_id) : null;
  return '«' + (name || '—') + '»' + (doc && doc.full_name ? ', ' + doc.full_name : '');
}

export function lineAudit(db, { inv, number, visitId, action, fromStatus, toStatus, amount, notes, refundAmount = 0, reason = null }, user) {
  // Автор — только настоящий сотрудник: внешний ключ на users.
  const actor = user && user.id != null ? db.prepare('SELECT id, full_name, role FROM users WHERE id = ?').get(user.id) : null;
  db.prepare(`
    INSERT INTO invoice_audit_log (invoice_id, invoice_number, visit_id, action, from_status, to_status, amount, refund_amount, actor_user_id, actor_name, actor_role, reason, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(inv ? inv.id : null, number || (inv && inv.invoice_number) || null, visitId || null, action,
      fromStatus || null, toStatus || null, round2(Number(amount) || 0), round2(Number(refundAmount) || 0),   // CASHIER_PAID_SWAP_V1 — сколько вернули
      actor ? actor.id : null, actor ? actingActorName(user, actor.full_name || null) : null, actor ? actor.role || null : null, reason || null, notes || null);   // ADMIN_ACT_AS_V1 — номер сотрудника, имя «от имени»
}

// Кто оказывает услуги: те роли, чьё имя печатает чек как исполнителя
// (то же, что patient-card.js PERFORMER_ROLES).
const PERFORMER_ROLES = Object.freeze(['doctor', 'head_doctor', 'nurse', 'senior_nurse', 'lab']);
const DOCTOR_ROLES = Object.freeze(['doctor', 'head_doctor']);

function rolesOfRow(u) {
  let extra = [];
  try { const p = JSON.parse(u.extra_roles || '[]'); if (Array.isArray(p)) extra = p; } catch { extra = []; }
  return effectiveRoles({ role: u.role, extra_roles: extra });
}
function isPerformerRow(u) {
  return !!u && (Number(u.is_doctor) === 1 || rolesOfRow(u).some((r) => PERFORMER_ROLES.includes(r)));
}
function isDoctorRow(u) {
  return !!u && (Number(u.is_doctor) === 1 || rolesOfRow(u).some((r) => DOCTOR_ROLES.includes(r)));
}

// Кому услуга назначена в «Сотрудники → Услуги и ставки» (users.service_rates):
// по этому списку экран предлагает исполнителей ПЕРВЫМИ (views/doctor-pool.js).
// Ограничением он не служит (ревью): запись в нём — это и ставка, и личная
// цена, и одна личная цена одного врача не должна делать его единственным,
// кто может оказать услугу.
function assignedPerformerIds(db, serviceId) {
  if (!isPositiveInt(serviceId)) return [];
  return db.prepare(`
    SELECT DISTINCT u.id FROM users u, json_each(u.service_rates) j
     WHERE u.is_active = 1
       AND u.service_rates IS NOT NULL AND u.service_rates != '' AND json_valid(u.service_rates)
       AND json_type(u.service_rates) = 'array'
       AND CAST(json_extract(j.value, '$.service_id') AS INTEGER) = ?`).all(serviceId).map((r) => r.id);
}

// Консультация — работа врача: строка вида приёма (consultation_type_id) или
// услуга типа «Консультация».
function isConsultation(db, serviceId, consultTypeId) {
  if (consultTypeId != null && serviceId == null) return true;
  if (!isPositiveInt(serviceId)) return false;
  const s = db.prepare('SELECT type FROM services WHERE id = ?').get(serviceId);
  return !!s && s.type === 'consultation';
}

// CASHIER_LINE_EDIT_V1 (владелец, 2026-11-07) — МАРШРУТ УСЛУГИ У ДВЕРЕЙ КАССЫ: то же правило
// serviceRoute, что у записи и очереди (группа; у «Консультаций» и строки без группы — вид отделения
// и имя типа каталога). Анализ — окно забора, а не врач: врача ему касса не требует, даже с галочкой
// «Услугу оказывает специалист» («даже если меняю на анализ, требует врача»).
function cashierRouteOf(db, svc) {
  if (!svc) return 'cabinet';
  const d = svc.department_id != null ? db.prepare('SELECT kind FROM departments WHERE id = ?').get(svc.department_id) : null;
  const t = svc.type_id != null ? db.prepare('SELECT name FROM service_types WHERE id = ?').get(svc.type_id) : null;
  return serviceRoute({ ...svc, dept_kind: d ? d.kind : '', service_types: t ? { name: t.name } : null });
}
/** Касса требует врача у этой услуги: «специалист» (requires_doctor), кроме анализа. */
function cashierRequiresDoctor(db, svc) {
  return !!svc && Number(svc.requires_doctor) === 1 && cashierRouteOf(db, svc) !== 'lab';
}

function assertPerformer(db, doctorId, serviceId, consultTypeId = null) {
  const who = db.prepare('SELECT id, role, is_active, is_doctor, extra_roles FROM users WHERE id = ?').get(doctorId);
  if (!who) throw new RpcError('Такого сотрудника нет.', 400);
  if (!who.is_active) throw new RpcError('Этот сотрудник уволен или отключён — выберите работающего исполнителя.', 400);
  if (isConsultation(db, serviceId, consultTypeId)) {
    if (!isDoctorRow(who)) throw new RpcError('Консультацию проводит врач — выберите врача.', 400);
    return;
  }
  if (!isPerformerRow(who)) throw new RpcError('Исполнителем услуги может быть врач, медсестра или лаборант.', 400);
}

/**
 * cashier_line_set_doctor({ visit_service_id, doctor_id }) — сменить врача
 * (исполнителя) строки, пока по счёту нет денег.
 *
 * patient_card_set_doctor строку в счёте не трогает (V3120_FIX M2): по врачу
 * строки считается его доля. Здесь — дверь кассы для НЕОПЛАЧЕННОГО счёта:
 * строка переоценивается ценой нового врача (lineUnitPrice: его личная цена
 * поверх каталога, тариф строки сохраняется), своя скидка строки (пакет)
 * пересчитывается в той же доле, счёт — repriceUnpaidInvoice. Номер очереди
 * прежнего врача снимается (ревью I5): его выдаст оплата. Доля врача
 * считается позже, от выполненной и оплаченной строки, — уже новому врачу.
 */
export function setUnpaidLineDoctor(db, args, user, { rpc = 'cashier_line_set_doctor', cashier = true } = {}) {
  requireLineFix(db, user, 'edit');
  const vsId = args && args.visit_service_id;
  const doctorId = args && args.doctor_id;
  if (!isPositiveInt(vsId)) throw new RpcError('Строка услуги указана неверно.', 400);
  if (!isPositiveInt(doctorId)) throw new RpcError('Выберите исполнителя услуги.', 400);
  { const seen = idemReplay(db, rpc, args); if (seen) return seen; }

  const run = db.transaction(() => {
    const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
    if (!vs) throw new RpcError('Строка услуги не найдена.', 400);
    assertOwnBuilding(db, vs, 'Услуга');
    if (vs.clinic_item_id != null) throw new RpcError('Это списанный товар, а не услуга — исполнителя у него не меняют.', 400);
    assertNotPerformed(db, vs, 'сменить исполнителя');
    assertLineMonthOpen(db, vs);

    const item = vs.invoice_item_id != null ? db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(vs.invoice_item_id) : null;
    const inv = item ? db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id) : null;
    if (item && !inv) throw new RpcError('Счёт не найден.', 500);
    if (inv) assertOwnBuilding(db, inv, 'Счёт');
    if (cashier) assertNotPayerInvoice(inv);
    { const refusal = editableInvoiceRefusal(inv, db); if (refusal) throw new RpcError(refusal, 400); }

    assertPerformer(db, doctorId, vs.service_id, vs.consultation_type_id);
    if (Number(vs.doctor_id) === doctorId) return idemRemember(db, rpc, args, user, { changed: false, line: vs, invoice: inv });
    // DUP_STOP_V1 — консультация к врачу, у которого этот вид уже назначен в визите, — повтор.
    const orders = assertChangedOrder(db, vs, { ...vs, doctor_id: doctorId }, { user, reason: repeatReasonArg(args) });

    const svc = vs.service_id != null ? db.prepare('SELECT * FROM services WHERE id = ?').get(vs.service_id) : null;
    const before = lineLabel(db, vs, item) + ' · ' + moneyWords(item ? item.total : vs.total);
    const unit = round2(lineUnitPrice(db, { ...vs, doctor_id: doctorId }, { service: svc }));
    const lineTotal = round2(unit * (vs.quantity || 1));
    db.prepare('UPDATE visit_services SET doctor_id = ?, unit_price = ?, total = ?, queue_key = NULL, queue_no = NULL WHERE id = ?')
      .run(doctorId, unit, lineTotal, vsId);
    logRepeatOrders(db, orders, user);   // DUP_STOP_V1

    let invoice = null;
    if (item) {
      const oldOwn = invoiceOwnDiscount(db, inv.id);
      const oldBase = invoiceRestBase(db, inv.id);
      // Своя скидка строки (пакет) — в той же доле от новой цены.
      const own = Number(item.discount_amount) > 0 && Number(item.total) > 0
        ? round2(Number(item.discount_amount) * lineTotal / Number(item.total)) : 0;
      // У консультации имя — личное название вида приёма у НОВОГО врача.
      const c = vs.service_id == null && vs.consultation_type_id != null ? consultationFor(db, vs.consultation_type_id, doctorId) : null;
      const description = (c && c.name) || item.description;
      db.prepare('UPDATE invoice_items SET unit_price = ?, total = ?, discount_amount = ?, description = ? WHERE id = ?')
        .run(unit, lineTotal, Math.min(own, lineTotal), description, item.id);
      invoice = repriceUnpaidInvoice(db, inv, oldOwn, { oldBase, absolute: true });
      const after = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
      lineAudit(db, {
        inv: invoice, number: inv.invoice_number, visitId: vs.visit_id, action: 'line_change_doctor',
        fromStatus: inv.status, toStatus: invoice.status, amount: invoice.total_amount,
        notes: 'Смена врача: ' + before + ' → ' + lineLabel(db, after, { description }) + ' · ' + moneyWords(lineTotal),
      }, user);
    }
    return idemRemember(db, rpc, args, user, { changed: true, line: db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId), invoice });
  });
  const out = run();
  if (out && out.changed && !out.repeated) syncLineFromVisit(db, vsId);   // CRM — и врач строки заявки
  return out;
}

/**
 * cashier_line_add({ invoice_id | visit_id, service_id, doctor_id? }) —
 * добавить услугу к визиту у кассы.
 *
 * Строка визита заводится сервером (цена — как при выставлении: личная цена
 * врача, тариф визита), и в тот же миг ложится в счёт: в указанный счёт, если
 * по нему нет и не было денег; иначе — в другой такой счёт пациента по этому
 * визиту; нет такого (всё оплачено) — выставляется НОВЫЙ счёт (там же скидка
 * группы пациента). Скидка счёта пересчитывается repriceUnpaidInvoice: ручная
 * скидка остаётся суммой, пол группы ложится и на новую строку. В очередь
 * строка встаёт, как все, — после оплаты (или сразу, если счёт остаётся на
 * ноль). Пакетной скидки у строки, добавленной кассой, нет: пакет выбирают
 * при записи. Строка доходит до живой заявки CRM этой записи.
 */
export function addServiceToVisitInvoice(db, args, user, { rpc = 'cashier_line_add' } = {}) {
  requireLineFix(db, user, 'edit');
  const serviceId = args && args.service_id;
  if (!isPositiveInt(serviceId)) throw new RpcError('Услуга указана неверно.', 400);
  const rawDoc = args ? args.doctor_id : undefined;
  const doctorId = rawDoc === undefined || rawDoc === null || rawDoc === '' ? null : rawDoc;
  if (doctorId !== null && !isPositiveInt(doctorId)) throw new RpcError('Исполнитель указан неверно.', 400);

  let visitId = null;
  const invoiceArg = args && args.invoice_id;
  if (invoiceArg !== undefined && invoiceArg !== null) {
    if (!isPositiveInt(invoiceArg)) throw new RpcError('Счёт указан неверно.', 400);
    const i = db.prepare('SELECT id, visit_id, payer_id FROM invoices WHERE id = ?').get(invoiceArg);
    if (!i) throw new RpcError('Счёт не найден.', 400);
    if (!i.visit_id) throw new RpcError('Это счёт не по визиту (стационар, депозит или карта) — услугу к нему здесь не добавляют.', 400);
    assertNotPayerInvoice(i);
    visitId = i.visit_id;
  } else {
    visitId = args && args.visit_id;
    if (!isPositiveInt(visitId)) throw new RpcError('Визит указан неверно.', 400);
  }
  { const seen = idemReplay(db, rpc, args); if (seen) return seen; }

  const run = db.transaction(() => {
    const visit = db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId);
    if (!visit) throw new RpcError('Визит не найден.', 400);
    assertOwnBuilding(db, visit, 'Визит');
    assertVisitMonthOpen(db, visitId);
    const svc = db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(serviceId);
    if (!svc) throw new RpcError('Услуга не найдена или неактивна.', 400);
    { const r = surgeryWithoutBedRefusal(db, serviceId, visitId); if (r) throw new RpcError(r, 400); }   // ревью I4
    if (doctorId !== null) assertPerformer(db, doctorId, serviceId);
    else if (cashierRequiresDoctor(db, svc)) throw new RpcError('Для этой услуги нужен врач — выберите исполнителя.', 400);   // CASHIER_LINE_EDIT_V1 — анализу не нужен

    // DUP_STOP_V1 — та же услуга уже назначена в этом визите — отказ. Строка CRM, которая
    // уступит этой (onVisitLinesAdded ниже), повтором не считается.
    const orders = assertOrders(db, [{ visit_id: visitId, service_id: serviceId, doctor_id: doctorId }], {
      user, reason: repeatReasonArg(args), spare: (l) => { const a = autoTwinFor(db, l); return a ? [a.id] : []; },
    });

    const tier = quoteTier(db, visit, visitId, serviceId);
    const unit = round2(lineUnitPrice(db, { service_id: serviceId, doctor_id: doctorId, price_tier: tier, clinic_item_id: null, consultation_type_id: null }, { service: svc }));
    const vsId = Number(db.prepare(`
      INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by)
      VALUES (?, ?, ?, 1, ?, ?, 'added', ?, ?)`).run(visitId, serviceId, doctorId, unit, unit, tier, user.id).lastInsertRowid);
    logRepeatOrders(db, orders, user);   // DUP_STOP_V1

    // Куда положить: счёт этого визита, выставленный пациенту (не
    // плательщику), по которому нет и не было денег.
    const editable = (i) => !!i && i.visit_id === visitId && i.payer_id == null && !editableInvoiceRefusal(i, db);
    let target = null;
    if (isPositiveInt(invoiceArg)) {
      const i = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceArg);
      if (editable(i)) target = i;
    }
    if (!target) {
      const i = db.prepare(`SELECT * FROM invoices
        WHERE visit_id = ? AND payer_id IS NULL AND COALESCE(paid_amount, 0) = 0
          AND (status = 'unpaid' OR (status = 'paid' AND COALESCE(total_amount, 0) <= 0))
        ORDER BY id DESC LIMIT 1`).get(visitId);
      if (editable(i)) target = i;
    }

    let invoice;
    let created = false;
    if (target) {
      assertOwnBuilding(db, target, 'Счёт');
      const oldOwn = invoiceOwnDiscount(db, target.id);
      const oldBase = invoiceRestBase(db, target.id);
      const itemId = db.prepare(`INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total, discount_amount)
                                 VALUES (?, ?, ?, 1, ?, ?, 0)`).run(target.id, serviceId, svc.name || '', unit, unit).lastInsertRowid;
      db.prepare('UPDATE visit_services SET invoice_item_id = ? WHERE id = ?').run(itemId, vsId);
      closeRecommendationsForLines(db, [vsId]);   // REC_CLOSE_ON_BILL_V1
      // DISCOUNT_RATES_V1 — у группы пациента ставки по услугам: новая строка — своей ставкой.
      rateInvoiceItems(db, invoiceRateSource(db, target, patientGroupDiscount(db, target.patient_id)), [Number(itemId)]);
      invoice = repriceUnpaidInvoice(db, target, oldOwn, { oldBase, absolute: true });
      // Счёт так и остался на ноль (бесплатная услуга) — платить нечего,
      // строка встаёт в очередь сразу, как при выставлении (FREE_SERVICE_V1).
      if (invoice.status === 'paid') db.prepare("UPDATE visit_services SET status = 'queued' WHERE id = ? AND status = 'added'").run(vsId);
    } else {
      // Роль выставления не спрашиваем: право проверено выше (ревью).
      // INVOICE_APPEND_V1 — append: false: счёт касса выбрала своим правилом
      // выше; не выбрала — новый счёт, как прежде (а не более старый счёт,
      // о котором журнал написал бы «новым счётом»).
      invoice = issueVisitInvoice(db, { visit_id: visitId, visit_service_ids: [vsId] }, user, { append: false }).invoice;
      created = true;
    }
    const line = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
    lineAudit(db, {
      inv: invoice, number: invoice.invoice_number, visitId, action: 'line_add',
      fromStatus: target ? target.status : null, toStatus: invoice.status, amount: invoice.total_amount,
      notes: 'Добавлена услуга: ' + lineLabel(db, line, { description: svc.name }) + ' · ' + moneyWords(unit) + (created ? ' (новым счётом)' : ''),
    }, user);
    return idemRemember(db, rpc, args, user, { line, invoice, invoice_created: created });
  });
  const out = run();
  if (!out.repeated) {
    // CRM_ONE_WAY_V1 — строка кассы в карточку не копируется (O2); строка CRM той же услуги
    // уступает ей, сбывшееся желание карточки указывает на неё.
    onVisitLinesAdded(db, visitId, [out.line.id]);
  }
  return out;
}

/**
 * cashier_line_performers({ visit_service_id } | { service_id, visit_id? }) —
 * кого касса может поставить исполнителем и во сколько обойдётся строка у
 * каждого. Правило то же, что проверяет assertPerformer; назначенные услуге
 * в «Услугах и ставках» идут первыми (`assigned: true`). Только чтение.
 */
export function cashierLinePerformers(db, args, user) {
  requireLineFix(db, user, 'edit');
  let serviceId = null; let consultTypeId = null; let tier = 'primary'; let qty = 1;
  let stamp = null;   // SERVICES_PACKAGES_V1 (ревью C7) — цена пакета, записанная на строке
  const vsId = args && args.visit_service_id;
  if (vsId !== undefined && vsId !== null) {
    if (!isPositiveInt(vsId)) throw new RpcError('Строка услуги указана неверно.', 400);
    const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
    if (!vs) throw new RpcError('Строка услуги не найдена.', 400);
    serviceId = vs.service_id; consultTypeId = vs.service_id == null ? vs.consultation_type_id : null;
    tier = vs.price_tier || 'primary'; qty = vs.quantity || 1;
    if (vs.package_price != null && vs.package_full != null) stamp = { package_full: vs.package_full, package_price: vs.package_price };
  } else {
    serviceId = args && args.service_id;
    if (!isPositiveInt(serviceId)) throw new RpcError('Услуга указана неверно.', 400);
    const visitId = args && args.visit_id;
    if (isPositiveInt(visitId)) {
      const visit = db.prepare('SELECT patient_id, visit_date FROM visits WHERE id = ?').get(visitId);
      tier = quoteTier(db, visit, visitId, serviceId);
    }
  }
  const svc = serviceId != null ? db.prepare('SELECT * FROM services WHERE id = ?').get(serviceId) : null;
  if (serviceId != null && !svc) throw new RpcError('Услуга не найдена или неактивна.', 400);
  const consult = isConsultation(db, serviceId, consultTypeId);
  const assigned = new Set(serviceId != null ? assignedPerformerIds(db, serviceId) : []);
  const staff = db.prepare('SELECT id, full_name, specialty, role, is_doctor, extra_roles FROM users WHERE is_active = 1 ORDER BY full_name, id').all()
    .filter((u) => (consult ? isDoctorRow(u) : isPerformerRow(u)));
  staff.sort((a, b) => (assigned.has(b.id) ? 1 : 0) - (assigned.has(a.id) ? 1 : 0));
  // SERVICES_PACKAGES_V1 (ревью шага 6, C7) — строка пакета: цена, записанная
  // при записи, у любого исполнителя (смена врача её не меняет — Р4), — окно
  // называет ту, что останется после смены.
  const price = (doctorId) => round2(lineUnitPrice(db,
    { service_id: serviceId, consultation_type_id: consultTypeId, doctor_id: doctorId, price_tier: tier, clinic_item_id: null, unit_price: 0, ...(stamp || {}) },
    { service: svc }) * qty);
  const route = svc ? cashierRouteOf(db, svc) : 'cabinet';   // CASHIER_LINE_EDIT_V1
  return {
    performers: staff.map((u) => ({ id: u.id, full_name: u.full_name, specialty: u.specialty || null, role: u.role, assigned: assigned.has(u.id), unit_price: price(u.id) })),
    requires_doctor: !!(svc && Number(svc.requires_doctor) === 1) || (serviceId == null && consultTypeId != null),
    // CASHIER_LINE_EDIT_V1 — куда идёт услуга и нужен ли ей исполнитель у кассы: анализ и процедура —
    // нет (окно «Изменить» выбора исполнителя им не показывает), услуга кабинета и «специалист» — да.
    route,
    needs_performer: svc ? (route !== 'lab' && (Number(svc.requires_doctor) === 1 || route === 'cabinet')) : (consultTypeId != null),
    tier,
    catalog_price: price(null),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// CASHIER_PAID_SWAP_V1 (2026-09-28) — ЗАМЕНА В ОПЛАЧЕННОМ СЧЁТЕ С РАСЧЁТОМ РАЗНИЦЫ.
// ═══════════════════════════════════════════════════════════════════════════
//
// Владелец: «paid bills: we cannot change the service — [we need to] make a
// refund or bill more if the price is different».
//
// Неоплаченный счёт касса правит без денег (двери выше). У счёта, по которому
// деньги уже были, строка меняется ОДНОЙ транзакцией вместе с расчётом:
//   1. строка переоценивается так же, как при выставлении (lineUnitPrice:
//      личная цена врача, тариф визита; пакет при смене услуги снимается, при
//      смене врача его скидка — в той же доле), счёт — repriceUnpaidInvoice
//      (пол группы, ручная скидка от того, как её дали — мигр. 219), скидка
//      после продажи (post_sale_discount) ложится снова в той же доле от суммы
//      счёта, как при возврате строки;
//   2. новая сумма T против уже заплаченного P:
//        T < P — разница возвращается СРАЗУ: по платежам с последнего, каждый
//                своим способом (issueRefund: с баланса — на баланс, карта — на
//                ту же карту) или всё на баланс пациента по выбору кассира;
//                пометка REFUND#<платёж> SWAP#<позиция> — потолки, кэшбэк и
//                смена считают её как любой возврат; счёт остаётся оплаченным;
//        T > P — счёт «частично» (или «долг», если был долгом) с T − P к оплате;
//        T = P — деньги не двигаются;
//   3. строка остаётся выставленной и оплаченной работой: доля врача идёт за
//      новой услугой и новым врачом (отметки «отпущено с возвратом» нет,
//      коэффициент возврата счёта — чистые деньги / min(получено, сумма) — 1);
//   4. кэшбэк: откат в доле возвращённого (adjustCashbackAfterRefund); счёт,
//      ставший оплаченным, оценивается по обычному правилу — один раз за жизнь;
//   5. номер очереди прежней услуги/врача снимается и выдаётся заново, строка
//      талона прежней очереди (service_queue_tickets) удаляется (REFUND_SWAP_V1;
//      у «Вернуть эту услугу и выставить новую» — rebill — прежняя строка
//      держит свой талон, номер получает новая); заявка CRM узнаёт новую
//      услугу и врача; журнал счёта — line_swap_paid.
//
// КТО. Право «Исправляет услуги в счёте» (как у неоплаченных правок) И
// денежная роль — кассир или администратор: здесь двигаются деньги, поэтому
// регистратура, которая правит неоплаченное, оплаченное не меняет.
const SWAP_PAID_REASON = 'Замена услуги — возврат разницы';

function requireSwapRight(db, user) {
  requireLineFix(db, user, 'edit');
  if (!hasAnyRole(user, PAYMENT_ROLES)) {
    throw new RpcError('Замена услуги в оплаченном счёте двигает деньги (возврат разницы или доплата) — её делает касса: кассир или администратор.', 403);
  }
}

// Счёт, в котором строку меняют С РАСЧЁТОМ: деньги по нему были. Без денег —
// обычная правка (двери выше), счёт плательщику и документы денег — никогда.
function paidSwapRefusal(db, inv, item) {
  if (!inv) return 'Услуга ещё не в счёте — её меняют обычной правкой, без расчёта денег.';
  if (inv.status === 'void' || inv.status === 'refunded') return 'Счёт отменён — менять в нём нечего.';
  if (inv.payer_id != null) return 'Счёт выставлен плательщику (страховой или организации) — его строки у кассы не правят.';
  { const r = moneyDocRefusal(db, inv); if (r) return r; }
  if (!inv.visit_id || inv.admission_id || db.prepare('SELECT 1 FROM admission_services WHERE invoice_item_id = ? LIMIT 1').get(item.id)) {
    return 'Это счёт госпитализации — его строки правят в стационаре, а оплаченное возвращают через «Вернуть услугу».';
  }
  if (!editableInvoiceRefusal(inv, db)) return 'По счёту ещё не принято денег — услугу меняют обычной правкой, без расчёта.';
  return null;
}

class SwapPreview extends Error {
  constructor(result) { super('preview'); this.result = result; }
}

function methodsWords(plan) {
  const byMethod = new Map();
  for (const x of plan) {
    const key = x.to_card ? 'gift_card' : x.to_balance ? 'balance' : x.refund_method;
    byMethod.set(key, round2((byMethod.get(key) || 0) + x.amount));
  }
  const RU = { cash: 'наличными', card: 'на карту', transfer: 'переводом', acquiring: 'эквайрингом', gift_card: 'на подарочную карту', balance: 'на баланс пациента' };
  return [...byMethod.entries()].map(([k, v]) => (RU[k] || k) + ' ' + moneyWords(v)).join(', ');
}

// DISCOUNT_CHANGE_PAID_V1 — ВОЗВРАТ ПЕРЕПЛАТЫ ПО ПЛАТЕЖАМ СЧЁТА: общая часть «Заменить
// услугу» (swapPaidLineTx) и «Изменить скидку» (discountChangeTx), внутри транзакции
// вызывающего. Сумма счёта стала T, а оплачено P > T: разница P − T возвращается по
// платежам с последнего, каждый своим способом (issueRefund: с баланса — на баланс, картой —
// на ту же карту) или вся на баланс пациента по выбору кассира. `tag` — хвост пометки
// платежа возврата («SWAP#<позиция>», «DISC#<счёт>»): потолки возврата, кэшбэк и смена
// считают его как любой возврат (REFUND#<платёж>), а список «Возвраты и отмены» по нему
// называет вид возврата (cashier.js refundKind). Итоги счёта двигает вызывающий.
function refundOverpaid(db, inv, { P, T, toBalance, cardFallback, reason, tag }, user) {
  let left = round2(P - T);
  let paidNow = P;
  let refunded = 0;
  let anyBalance = false;
  const plan = [];
  const paysDesc = db.prepare('SELECT * FROM payments WHERE invoice_id = ? AND amount > 0 ORDER BY id DESC').all(inv.id);
  for (const p of paysDesc) {
    if (left <= 0) break;
    assertOwnBuilding(db, p, 'Платёж');
    const refundable = round2(Math.min(p.amount - refundedOfPayment(db, p.id), paidNow));
    if (refundable <= 0) continue;
    const take = round2(Math.min(left, refundable));
    const r = issueRefund(db, {
      invoice: inv, p, amt: take, refundable,
      toBalanceRaw: toBalance ? true : undefined, cardFallbackRaw: cardFallback, reason,
      noteTag: 'REFUND#' + p.id + ' ' + tag,
    }, user);
    plan.push({ payment_id: p.id, method: p.method, refund_method: r.method, amount: take, to_balance: !!r.toBalance, to_card: !!r.card });
    if (r.toBalance) anyBalance = true;
    left = round2(left - take);
    paidNow = round2(paidNow - take);
    refunded = round2(refunded + take);
  }
  if (left > 0.005) throw new RpcError('Платежей счёта не хватает на возврат разницы — проверьте платежи счёта.', 400);
  return { refunded, plan, anyBalance };
}

// Замена целиком, внутри транзакции вызывающего. `dryRun` — предпросмотр: всё
// то же самое, но без ключа повтора и без номера очереди (транзакция всё равно
// откатывается).
// REFUND_SWAP_V1 — `rebill`: «Вернуть эту услугу и выставить новую» (только
// для начатой работы). Прежняя строка остаётся в визите невыставленной и
// отпущенной с возвратом, позиция счёта переходит к НОВОЙ строке визита; цена,
// пересчёт счёта, расчёт с заплаченным, кэшбэк, журнал и очередь — те же.
function swapPaidLineTx(db, args, user, { rpc, dryRun = false, rebill = false }) {
  const vsId = args && args.visit_service_id;
  if (!isPositiveInt(vsId)) throw new RpcError('Строка услуги указана неверно.', 400);
  const newServiceId = args && args.new_service_id != null && args.new_service_id !== '' ? args.new_service_id : null;
  const newDoctorId = args && args.doctor_id != null && args.doctor_id !== '' ? args.doctor_id : null;
  if (newServiceId !== null && !isPositiveInt(newServiceId)) throw new RpcError('Новая услуга указана неверно.', 400);
  if (newDoctorId !== null && !isPositiveInt(newDoctorId)) throw new RpcError('Исполнитель указан неверно.', 400);
  // REFUND_SWAP_V1 — у возврата с новой услугой новая услуга обязательна.
  if (rebill && newServiceId === null) throw new RpcError('Выберите новую услугу.', 400);
  if (newServiceId === null && newDoctorId === null) throw new RpcError('Выберите новую услугу или нового врача.', 400);
  // REFUND_SWAP_V1 — «Без врача» — явный выбор окна замены: новой услуге
  // исполнитель не нужен. Пустой doctor_id по-прежнему значит «врач тот же».
  const noDoctor = !!(args && (args.no_doctor === true || args.no_doctor === 1));
  if (noDoctor && newDoctorId !== null) throw new RpcError('Укажите исполнителя или «Без врача» — не то и другое сразу.', 400);
  const toBalance = !!(args && (args.to_balance === true || args.to_balance === 1));
  const cardFallback = args && (args.card_fallback === 'cash' || args.card_fallback === 'balance') ? args.card_fallback : (toBalance ? 'balance' : undefined);
  const extraReason = String((args && args.reason) || '').trim().slice(0, 200);

  const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
  if (!vs) throw new RpcError('Строка услуги не найдена.', 400);
  assertOwnBuilding(db, vs, 'Услуга');
  if (vs.clinic_item_id != null) throw new RpcError('Это списанный товар, а не услуга — его возвращают через «Вернуть услугу».', 400);
  if (rebill) {
    // REFUND_SWAP_V1 — возврат с новой услугой — только для начатой работы
    // (то же правило lineHasWork): неначатую меняют обычной заменой (строка
    // та же, ничего не теряется).
    if (!lineHasWork(db, vs)) throw new RpcError('Работа по этой услуге ещё не начата — её меняют обычной заменой.', 400);
  } else {
    // REFUND_SWAP_V1 — начатую работу на другую услугу не переносят. Код
    // line_performed говорит окну замены (cashier-line-fix.js openRefundSwap)
    // предложить «Вернуть эту услугу и выставить новую»; текст отказа прежний.
    assertNotPerformed(db, vs, 'заменить', 'line_performed');
  }
  assertLineMonthOpen(db, vs);
  const item = vs.invoice_item_id != null ? db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(vs.invoice_item_id) : null;
  const inv = item ? db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id) : null;
  if (item && !inv) throw new RpcError('Счёт не найден.', 500);
  if (inv) assertOwnBuilding(db, inv, 'Счёт');
  { const r = paidSwapRefusal(db, inv, item); if (r) throw new RpcError(r, 400); }

  // REFUND_SWAP_V1 — у возврата с новой услугой строка всегда новая: цена и
  // тариф — как при смене услуги (та же услуга у другого врача — тоже).
  const serviceChanges = rebill || (newServiceId !== null && Number(newServiceId) !== Number(vs.service_id));
  if (noDoctor && !serviceChanges && vs.doctor_id != null) throw new RpcError('Убрать исполнителя можно только вместе с заменой услуги.', 400);
  const targetDoctor = noDoctor ? null : (newDoctorId !== null ? newDoctorId : vs.doctor_id);
  let svc = null;
  if (serviceChanges) {
    svc = db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(newServiceId);
    if (!svc) throw new RpcError('Услуга не найдена или неактивна.', 400);
    { const r = surgeryWithoutBedRefusal(db, newServiceId, vs.visit_id); if (r) throw new RpcError(r, 400); }
    // REFUND_SWAP_V1 — ИСПОЛНИТЕЛЬ НОВОЙ УСЛУГИ. Прежде замена услуги без
    // смены врача его не проверяла: УЗИ медсестры менялось на консультацию, и
    // консультацию «проводила» медсестра. Теперь исполнитель — выбранный или
    // оставшийся прежний — должен подходить НОВОЙ услуге (assertPerformer), а
    // услуге, которой нужен врач, без врача не быть (то же правило, что у
    // cashier_line_add).
    if (targetDoctor != null) assertPerformer(db, targetDoctor, newServiceId);
    else if (cashierRequiresDoctor(db, svc)) throw new RpcError('Для этой услуги нужен врач — выберите исполнителя.', 400);   // CASHIER_LINE_EDIT_V1 — анализу не нужен
  } else if (newDoctorId !== null) {
    assertPerformer(db, newDoctorId, vs.service_id, vs.consultation_type_id);
  }
  if (rebill && Number(newServiceId) === Number(vs.service_id) && Number(targetDoctor) === Number(vs.doctor_id)) {
    throw new RpcError('Новая услуга и исполнитель совпадают с прежними — выберите другую услугу или другого исполнителя.', 400);
  }
  if (!serviceChanges && Number(targetDoctor) === Number(vs.doctor_id)) {
    return { changed: false, refunded: 0, due: 0, refund_plan: [], invoice: inv, line: vs };
  }
  // DUP_STOP_V1 — новая услуга (у консультации — и новый врач) уже назначена в этом
  // визите — отказ, и в предпросмотре тоже. У возврата с новой услугой прежняя строка
  // уходит со счёта с возвратом — она не мешает (excludeIds через assertChangedOrder).
  // DUP_STOP_V1 (ревью, остаток 3) — у возврата строка НОВАЯ, и rebillPaidLine после зовёт
  // onVisitLinesAdded: свободная строка CRM той же услуги ей уступит — не повтор (как у
  // cashier_line_add; окно кассы visit_dup_check door 'cashier' показывает её свободной).
  const rebillSpare = rebill ? (l) => { const a = autoTwinFor(db, l); return a ? [a.id] : []; } : null;
  const orders = assertChangedOrder(db, rebill ? { ...vs, service_id: null, consultation_type_id: null } : vs,
    serviceChanges
      ? { ...vs, service_id: newServiceId, consultation_type_id: null, doctor_id: targetDoctor }
      : { ...vs, doctor_id: targetDoctor },
    { user, reason: repeatReasonArg(args), excludeIds: [vsId], spare: rebillSpare });

  // 1. Строка и позиция счёта.
  const visitRow = db.prepare('SELECT patient_id, visit_date FROM visits WHERE id = ?').get(vs.visit_id);
  const tier = serviceChanges ? quoteTier(db, visitRow, vs.visit_id, newServiceId) : (vs.price_tier || 'primary');
  const priced = serviceChanges
    ? { ...vs, service_id: newServiceId, doctor_id: targetDoctor, clinic_item_id: null, consultation_type_id: null, price_tier: tier, package_full: null, package_price: null }   // SERVICES_PACKAGES_V1
    : { ...vs, doctor_id: targetDoctor };
  const svcRow = priced.service_id != null ? (svc || db.prepare('SELECT * FROM services WHERE id = ?').get(priced.service_id)) : null;
  const unit = round2(lineUnitPrice(db, priced, { service: svcRow }));
  const lineTotal = round2(unit * (vs.quantity || 1));
  const before = lineLabel(db, vs, item) + ' · ' + moneyWords(item.total);
  const oldOwn = invoiceOwnDiscount(db, inv.id);
  const oldBase = invoiceRestBase(db, inv.id);
  let lineId = vsId;   // REFUND_SWAP_V1 — строка визита, которая теперь стоит в счёте
  if (rebill) {
    // REFUND_SWAP_V1 — «ВЕРНУТЬ ЭТУ УСЛУГУ И ВЫСТАВИТЬ НОВУЮ». Прежняя строка
    // с начатой работой остаётся в визите НЕВЫСТАВЛЕННОЙ со своим статусом,
    // результатами, документами и талоном — как у refund_invoice_line; она
    // отпущена со счёта с возвратом и врачу не оплачивается (PAY_REFUND_V1),
    // даже когда денег не вернули (та же цена или дороже — решение
    // владельца), пока её не выставят снова (rebill_refunded). Лаборатория,
    // прибор и кабинет врача видят её «Услуга возвращена» (REFUND_ANY_V1,
    // refundedOpenLineIds). Позиция счёта переходит к НОВОЙ строке визита, и
    // дальше всё — как у обычной замены.
    db.prepare('UPDATE visit_services SET invoice_item_id = NULL WHERE id = ?').run(vsId);
    markRefundRelease(db, { invoiceId: inv.id, kind: 'out', lineIds: [vsId], always: true });
    // Время строки (scheduled_at) — прежнее: у многодневного визита по нему
    // считаются день очереди (issueQueueNumbers) и слот календаря.
    // REFERRAL_LINE_V1 — направивший и рекомендация врача идут с позицией счёта к новой строке
    // (К3): вознаграждение платится по позиции счёта, а у прежней строки её больше нет.
    lineId = Number(db.prepare(`
      INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, invoice_item_id, scheduled_at, created_by,
                                  referred_by_source_id, referral_note)
      VALUES (?, ?, ?, ?, ?, ?, 'added', ?, ?, ?, ?, ?, ?)`)
      .run(vs.visit_id, newServiceId, targetDoctor, vs.quantity || 1, unit, lineTotal, tier, item.id, vs.scheduled_at || null, user.id,
        vs.referred_by_source_id ?? null, vs.referral_note ?? null).lastInsertRowid);
    // Ревью U10 LOW-5 — и связь закрытой рекомендации (recommended_services.visit_service_id,
    // DOCTOR_REFERRAL_DESK_V1): направление продолжает новая строка. Иначе «Внутренние врачи»
    // считали новую строку отдельным направлением («Ожидает») рядом с той же рекомендацией.
    // Обычная замена — та же строка, связь на месте.
    db.prepare('UPDATE recommended_services SET visit_service_id = ? WHERE visit_service_id = ?').run(lineId, vsId);
  } else {
    if (serviceChanges) {
      db.prepare('UPDATE visit_services SET service_id = ?, doctor_id = ?, unit_price = ?, total = ?, package_id = NULL, package_full = NULL, package_price = NULL, price_tier = ?, consultation_type_id = NULL, queue_key = NULL, queue_no = NULL WHERE id = ?')   // SERVICES_PACKAGES_V1
        .run(newServiceId, targetDoctor, unit, lineTotal, tier, vsId);
    } else {
      db.prepare('UPDATE visit_services SET doctor_id = ?, unit_price = ?, total = ?, queue_key = NULL, queue_no = NULL WHERE id = ?')
        .run(targetDoctor, unit, lineTotal, vsId);
    }
    // REFUND_SWAP_V1 — талон прежней очереди уходит вместе с номером, как у
    // refund_invoice_line: строка талона держала услугу, кабинет и номер,
    // которых у строки больше нет, — доска очереди и перепечатка чека звали
    // пациента туда, куда он уже не идёт. Новый номер выдаётся ниже. Только
    // у обычной замены: у возврата с новой прежняя строка держит свой талон.
    db.prepare('DELETE FROM service_queue_tickets WHERE visit_service_id = ?').run(vsId);
  }
  const consult = !serviceChanges && vs.service_id == null && vs.consultation_type_id != null
    ? consultationFor(db, vs.consultation_type_id, targetDoctor) : null;
  const description = serviceChanges ? (svc.name || '') : ((consult && consult.name) || item.description);
  const own = !serviceChanges && Number(item.discount_amount) > 0 && Number(item.total) > 0
    ? Math.min(round2(Number(item.discount_amount) * lineTotal / Number(item.total)), lineTotal) : 0;
  // Ревью S5 H-1 — часть скидки кассы на строке по ставкам, ДО сброса строки.
  const group = serviceChanges ? patientGroupDiscount(db, inv.patient_id) : null;
  const desk = serviceChanges ? deskPartOf(db, inv, group, item) : null;
  const rateSrc = serviceChanges ? invoiceRateSource(db, inv, group) : null;   // ревью S5 M-2 — ДО сброса строки
  db.prepare('UPDATE invoice_items SET service_id = ?, description = ?, unit_price = ?, total = ?, discount_amount = ? WHERE id = ?')
    .run(serviceChanges ? newServiceId : item.service_id, description, unit, lineTotal, own, item.id);
  // DISCOUNT_RATES_V1 — другая услуга — и ставка группы другая (своя скидка строки снята выше);
  // ревью S5 H-1 — часть кассы — той же долей от нового остатка (возврат 36 000, не 24 000).
  if (serviceChanges) {
    db.prepare('UPDATE invoice_items SET discount_rate = NULL, discount_doctor_share = NULL WHERE id = ?').run(item.id);
    rerateChangedLine(db, inv, group, item.id, desk, rateSrc);
  }

  // 2. Сумма счёта: без скидки после продажи, потом она ложится в той же доле
  // (как у refund_invoice_line). paid_amount в базе прежний — settleZeroTotal
  // счёт с деньгами не трогает.
  const oldTotal = round2(Number(inv.total_amount) || 0);
  const P = round2(Number(inv.paid_amount) || 0);
  const oldPostSale = round2(Number(inv.post_sale_discount) || 0);
  repriceUnpaidInvoice(db, { ...inv, discount_amount: round2((Number(inv.discount_amount) || 0) - oldPostSale), paid_amount: P }, oldOwn, { oldBase, absolute: true });
  if (oldPostSale > 0) {
    const r = db.prepare('SELECT discount_amount, total_amount FROM invoices WHERE id = ?').get(inv.id);
    const preTotal = round2(oldTotal + oldPostSale);
    const ps = preTotal > 0 ? round2(Math.min(oldPostSale * r.total_amount / preTotal, r.total_amount)) : 0;
    db.prepare('UPDATE invoices SET discount_amount = ?, total_amount = ?, post_sale_discount = ? WHERE id = ?')
      .run(round2(r.discount_amount + ps), round2(r.total_amount - ps), ps, inv.id);
  }
  const T = round2(db.prepare('SELECT total_amount t FROM invoices WHERE id = ?').get(inv.id).t);

  // 3. Расчёт с заплаченным.
  let refunded = 0;
  let due = 0;
  let plan = [];
  let anyBalance = false;
  if (T < P - 0.005) {
    // DISCOUNT_CHANGE_PAID_V1 — цикл возврата — общий с «Изменить скидку» (refundOverpaid).
    ({ refunded, plan, anyBalance } = refundOverpaid(db, inv, {
      P, T, toBalance, cardFallback, reason: SWAP_PAID_REASON + (extraReason ? ': ' + extraReason : ''), tag: 'SWAP#' + item.id,
    }, user));
    db.prepare("UPDATE invoices SET paid_amount = ?, status = 'paid', paid_at = COALESCE(paid_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')) WHERE id = ?").run(T, inv.id);
    // Кэшбэк следует за новыми деньгами счёта (новая сумма — потолок базы).
    adjustCashbackAfterRefund(db, db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id));
  } else if (T > P + 0.005) {
    due = round2(T - P);
    const status = invoiceStatusFor(T, P, inv.status);
    db.prepare('UPDATE invoices SET status = ?, paid_at = NULL WHERE id = ?').run(status, inv.id);
  } else if (P > 0) {
    db.prepare("UPDATE invoices SET status = 'paid', paid_at = COALESCE(paid_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')) WHERE id = ?").run(inv.id);
  }
  const final0 = db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
  if (final0.status === 'paid' && inv.status !== 'paid' && Number(final0.paid_amount) > 0) {
    // Счёт стал оплаченным (был частично / долгом, новая сумма покрыта) —
    // кэшбэк по обычному правилу: один раз за жизнь счёта.
    creditCashbackOnPaid(db, final0, user);
  }
  // RELEASE_SELECT_V1 (3.25.0) — замена не решает за кассира, что идёт в работу.
  // Счёт стал (остался) оплаченным — в работу всё неотпущенное, как прежде.
  // RELEASE_SELECT_V1 (ревью, решение владельца) — счёт НЕ оплачен полностью
  // (частично, долг): ДРУГАЯ услуга ждёт оплаты или отметки кассира, «отпущено»
  // прежней строки она не наследует. У «вернуть и выставить новую» новая строка
  // остаётся в смете ('added', как её вставили выше); у обычной замены на другую
  // услугу отпущенная, но не начатая строка ('queued' — начатую обычной заменой
  // не меняют) возвращается в смету без номера очереди. Смена только врача —
  // услуга та же, решение кассы о ней остаётся. Остальные строки не трогаются.
  if (final0.status === 'paid') {
    releaseWholeInvoice(db, inv.id);
  } else if (serviceChanges && !rebill) {
    db.prepare("UPDATE visit_services SET status = 'added', queue_key = NULL, queue_no = NULL WHERE id = ? AND status = 'queued'").run(lineId);
  }
  // Номер очереди — новый: прежний был у прежнего врача / услуги.
  const lineNow = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(lineId);
  if (!dryRun && lineNow.status === 'queued') {
    try { issueQueueNumbers(db, { p_ids: [lineId] }, user); } catch (e) { if (!(e && e.status)) throw e; }
  }

  if (!dryRun) logRepeatOrders(db, orders, user);   // DUP_STOP_V1
  // 4. Журнал.
  const after = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(lineId);
  const final = db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
  const afterLabel = lineLabel(db, after, { description }) + ' · ' + moneyWords(lineTotal);
  lineAudit(db, {
    inv: final, number: inv.invoice_number, visitId: vs.visit_id, action: 'line_swap_paid',
    fromStatus: inv.status, toStatus: final.status, amount: final.total_amount, refundAmount: refunded,
    notes: (rebill
      ? 'Возврат услуги с начатой работой и новая услуга: ' + before + ' (работа осталась в визите невыставленной, врачу не оплачивается) → ' + afterLabel
      : 'Замена в оплаченном счёте: ' + before + ' → ' + afterLabel)
      + (refunded > 0 ? ' · возвращено ' + moneyWords(refunded) + ' (' + methodsWords(plan) + ')'
        : due > 0 ? ' · к доплате ' + moneyWords(due) : ' · сумма счёта не изменилась'),
    reason: extraReason || null,
  }, user);

  const result = {
    changed: true, line: after, invoice: final,
    rebill, old_line_id: rebill ? vsId : null,   // REFUND_SWAP_V1
    total_before: oldTotal, total_after: T, paid_before: P,
    refunded, due, refund_plan: plan, to_balance: anyBalance,
    line_before: before, line_after: afterLabel,
  };
  return dryRun ? result : idemRemember(db, rpc, args, user, result);
}

/**
 * cashier_line_swap_paid({ visit_service_id, new_service_id?, doctor_id? |
 *   no_doctor?, to_balance?, card_fallback?, reason?, idempotency_key? }) —
 * заменить услугу и/или врача строки в счёте, по которому деньги уже были, с
 * расчётом разницы (см. шапку блока). doctor_id не указан — врач тот же;
 * no_doctor: true (REFUND_SWAP_V1) — новая услуга без исполнителя (только
 * вместе с заменой услуги и только если ей не нужен врач).
 */
export function swapPaidLine(db, args, user) {
  const rpc = 'cashier_line_swap_paid';
  requireSwapRight(db, user);
  { const seen = idemReplay(db, rpc, args); if (seen) return seen; }
  const run = db.transaction(() => swapPaidLineTx(db, args, user, { rpc }));
  // DEPOSIT_WALLET_V1 — IMMEDIATE: баланс и карта читаются и меняются под одной
  // блокировкой записи, как у всех возвратов.
  const out = run.immediate();
  if (out && out.changed && !out.repeated) syncLineFromVisit(db, args.visit_service_id);   // CRM — услуга и врач заявки
  return out;
}

/**
 * cashier_line_swap_quote(те же аргументы) — предпросмотр для окна
 * подтверждения: сколько вернуть и каким способом или сколько доплатить.
 * Считает ту же самую замену в транзакции, которая откатывается, — поэтому
 * предпросмотр не может разойтись с тем, что сделает касса.
 */
export function swapPaidLineQuote(db, args, user) {
  requireSwapRight(db, user);
  try {
    db.transaction(() => { throw new SwapPreview(swapPaidLineTx(db, args, user, { rpc: 'cashier_line_swap_quote', dryRun: true })); })();
  } catch (e) {
    if (e instanceof SwapPreview) return { ...e.result, preview: true };
    throw e;
  }
  return null;
}

/**
 * REFUND_SWAP_V1 (2026-10-29) — cashier_line_rebill_paid({ visit_service_id,
 *   new_service_id, doctor_id? | no_doctor?, to_balance?, card_fallback?,
 *   reason?, idempotency_key? }) — «ВЕРНУТЬ ЭТУ УСЛУГУ И ВЫСТАВИТЬ НОВУЮ».
 *
 * Владелец: по услуге уже начата работа (взята проба, есть результат,
 * документ, идёт приём) — перенести работу на другую услугу нельзя. Одна
 * операция: прежняя строка уходит из счёта (работа остаётся в карте, врачу не
 * оплачивается — markRefundRelease), в тот же визит и в ту же позицию счёта
 * встаёт новая услуга с исполнителем, разница — как у обычной замены
 * (swapPaidLineTx): дешевле — возврат сразу, каждым способом или на баланс;
 * дороже — счёт «частично» с разницей к доплате. Право — то же, что у замены
 * (requireSwapRight): «Исправляет услуги в счёте» и денежная роль.
 */
export function rebillPaidLine(db, args, user) {
  const rpc = 'cashier_line_rebill_paid';
  requireSwapRight(db, user);
  { const seen = idemReplay(db, rpc, args); if (seen) return seen; }
  const run = db.transaction(() => swapPaidLineTx(db, args, user, { rpc, rebill: true }));
  const out = run.immediate();   // IMMEDIATE — как у всех возвратов: баланс и карта под одной блокировкой
  if (out && out.changed && !out.repeated && out.line) {
    // CRM_ONE_WAY_V1 — новая строка кассы доходит до живой заявки этой записи,
    // как у cashier_line_add. Деньги уже проведены — сбой карточки их не отменяет.
    try { onVisitLinesAdded(db, out.line.visit_id, [out.line.id]); }
    catch (e) { console.error('[crm] новая строка возврата с заменой', out.line.id, 'не отражена в карточке:', e && e.message); }
  }
  return out;
}

/**
 * REFUND_SWAP_V1 — cashier_line_rebill_quote(те же аргументы) — предпросмотр
 * для окна замены: та же операция в транзакции, которая откатывается.
 * `line: null` — новая строка откатана вместе с транзакцией, её номера в базе
 * нет (ревью A2); окну хватает подписей line_before / line_after и сумм,
 * прежняя строка — old_line_id.
 */
export function rebillPaidLineQuote(db, args, user) {
  requireSwapRight(db, user);
  try {
    db.transaction(() => { throw new SwapPreview(swapPaidLineTx(db, args, user, { rpc: 'cashier_line_rebill_quote', dryRun: true, rebill: true })); })();
  } catch (e) {
    if (e instanceof SwapPreview) return { ...e.result, line: null, preview: true };
    throw e;
  }
  return null;
}

// CASHIER_REFUND_V1 — возврат оплаты. Inserts a NEGATIVE payments row (so the
// sum(payments) === invoices.paid_amount invariant — and every shift-drawer and
// report SUM built on payments — stays honest automatically) and rolls the
// invoice's paid_amount/status back. Partial refunds allowed; the refundable
// amount is capped by BOTH the original payment (minus refunds already made
// against it, tagged REFUND#<id> in notes) and the invoice's current
// paid_amount, so repeated refunds can never drive anything below zero.

// The tag must match on a BOUNDARY, not a bare prefix: `LIKE 'REFUND#1%'`
// also matches REFUND#10 / REFUND#123, so refunds of other payments were
// counted against this one and legitimate refunds got refused. A refund
// note is either exactly the tag or the tag followed by ' <something>'
// (' — <reason>', BILLING_AUDIT_FIX_V1: ' LINE#<item> — <reason>'), so those
// are the only two shapes to match.
function refundedOfPayment(db, paymentId) {
  const tag = 'REFUND#' + paymentId;
  return round2(db.prepare(
    "SELECT COALESCE(SUM(-amount),0) s FROM payments WHERE amount < 0 AND (notes = ? OR notes LIKE ?)"
  ).get(tag, tag + ' %').s);
}

// BILLING_AUDIT_FIX_V1 (B1) — ОДИН ВОЗВРАТ ПО ОДНОМУ ПЛАТЕЖУ, внутри
// транзакции вызывающего. Общая часть refund_payment и refund_invoice_line:
// куда (деньгами тем же способом / на баланс / на ту же карту), потолок
// наличных по оплате с баланса (кэшбэк наличными не выдаётся), отрицательная
// строка платежа в ОТКРЫТОЙ смене возвращающего кассира и запись журнала
// баланса или карты. `refundable` — сколько ещё можно вернуть по этому платежу
// (для потолка «настоящих денег»). Итоги счёта двигает вызывающий.
function issueRefund(db, { invoice, p, amt, refundable, toBalanceRaw, cardFallbackRaw, reason, noteTag }, user) {
  const shiftId = ensureOpenShift(db, user).id;

  // DEPOSIT_WALLET_V1 — КУДА ВОЗВРАЩАЕМ: деньгами или на баланс пациента.
  //
  // Владелец: «cashier cancels the payment and can actually refund or push
  // to the deposit so on the next service it can be paid». Невролог после
  // оплаты говорит «не мой пациент» — деньги пациенту не нужны на руки, они
  // нужны на следующую услугу.
  //
  //   to_balance = true  — отрицательный платёж способом 'wallet' (он не
  //     приход: выручка и ящик не меняются, наличные из кассы НЕ выходят) и
  //     строка зачисления в журнал баланса. Выручка остаётся — деньги в
  //     клинике, это теперь аванс пациента, как принятый депозит.
  //   to_balance = false — как прежде: тем же способом, каким взяли.
  //
  // Платёж «с баланса» по умолчанию возвращается НА БАЛАНС: наличными этих
  // денег в кассе за этот счёт не брали. Вернуть его деньгами кассир может
  // только явным выбором (to_balance: false) — и тогда это наличные из ящика.
  // CARD_BALANCE_V1 — платёж картой возвращается НА ТУ ЖЕ КАРТУ, всегда:
  // это её остаток, наличными его не выдают и на баланс пациента не переносят.
  //
  // FINAL_MONEY_FIX_V1 (I2) — КРОМЕ КАРТЫ, ЗАКРЫТОЙ ВОЗВРАТОМ ПРОДАЖИ. Её
  // остаток уже выдан покупателю, карта выключена: сумма на ней пропала бы —
  // погасить ею нельзя, второй раз вернуть остаток касса не даёт. Такой возврат
  // идёт деньгами из кассы или на баланс пациента, и только по явному выбору
  // кассира (card_fallback: 'cash' | 'balance'); без выбора — отказ словами.
  let toCard = p.method === 'gift_card';
  let fallback = null;
  if (toCard) {
    const dead = cardClosedByRefund(db, p.id);
    if (dead) {
      if (cardFallbackRaw !== 'cash' && cardFallbackRaw !== 'balance') {
        throw new RpcError('Остаток карты «' + (dead.name || 'карта') + '» уже возвращён покупателю, карта закрыта — вернуть на неё нельзя. Выберите, как вернуть: деньгами или на баланс пациента.', 409);
      }
      fallback = cardFallbackRaw;
      toCard = false;
    }
  }
  const toBalance = toCard ? false : fallback ? fallback === 'balance' : (toBalanceRaw === undefined || toBalanceRaw === null
    ? p.method === 'wallet'
    : (toBalanceRaw === true || toBalanceRaw === 1));
  if (toBalance && !invoice.patient_id) throw new RpcError('У счёта нет пациента — зачислить на баланс некому.', 400);
  const refundMethod = toCard ? 'gift_card' : toBalance ? 'wallet' : (p.method === 'wallet' || p.method === 'gift_card' ? 'cash' : p.method);

  // Третья проверка, I2 — КЭШБЭК НАЛИЧНЫМИ НЕ ВЫДАЁТСЯ. Оплату с баланса
  // вернуть деньгами можно только в пределах настоящих денег пациента на
  // балансе (баланс вместе со всей ещё возвращаемой частью этого платежа
  // минус не откаченный кэшбэк); остальное возвращается только на баланс.
  // Считается от всей возвращаемой части, а не от запрошенной суммы: иначе
  // потолок зависел бы от того, как кассир разбил возврат.
  if (p.method === 'wallet' && !toBalance) {
    const cap = realMoney(db, invoice.patient_id, refundable);   // одно правило с refund_deposit
    if (amt > cap) {
      throw rpcT(RpcError, 'Деньгами можно вернуть не больше {cap}: остальное на балансе — кэшбэк, его возвращают только на баланс.', { cap }, 400);
    }
    // CASHBACK_LIMIT_V1 — и не больше своих денег В ЭТОМ платеже: иначе кэшбэк
    // выходил бы наличными, а депозит на балансе оставался бы целым — обход
    // ограничения траты.
    const { ownLeft } = walletPaymentParts(db, p);
    if (amt > ownLeft) {
      throw rpcT(RpcError, 'Деньгами можно вернуть не больше {cap}: остальное оплачено кэшбэком, его возвращают только на баланс.', { cap: ownLeft }, 400);
    }
  }

  const refundInfo = db.prepare(`
    INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(invoice.id, -amt, refundMethod, user.id, shiftId,
    noteTag + (reason ? ' — ' + reason : ''));
  let card = null;
  if (toCard) {
    card = walletGuard(() => returnToCard(db, { paymentId: p.id, refundPaymentId: refundInfo.lastInsertRowid, invoice, amount: amt, user }));
  }
  if (toBalance) {
    walletGuard(() => creditWallet(db, { patientId: invoice.patient_id, invoice, paymentId: p.id, amount: amt, reason, user }));
  }
  return { toBalance, card, method: refundMethod };
}

// BILLING_AUDIT_FIX_V1 (B2) — ПОЛНЫЙ ВОЗВРАТ ЗАКРЫВАЕТ СЧЁТ.
//
// invoiceStatusFor никогда не отдаёт 'refunded': после возврата всех денег
// счёт возвращался в «Не оплачен» — пациент, которому вернули деньги за
// услугу, от которой он отказался, выглядел должником на всю сумму, в кассе,
// в долгах и в отчётах. Отмену при нуле касса предлагала только возврату «на
// баланс».
//
// Правило теперь одно на все способы возврата — денег на счёте не осталось:
//   • по умолчанию (void_when_zero не передан или true) счёт ОТМЕНЯЕТСЯ той
//     же дверью, что «Отменить счёт» (cashier.js voidInvoice): неначатые
//     услуги уходят с визита, если не отмечено keep_services; начатая и
//     сделанная работа остаётся в визите невыставленной, и раз по счёту был
//     возврат — врачу она не платится, пока её не выставят и не оплатят снова
//     (PAY_REFUND_V1, pay_refund_releases). Статус 'void', день отмены —
//     voided_at: отчёты (reports.js LIVE_INVOICE_SQL / REVENUE_INVOICE_SQL) и
//     касса (чипы «Отменён») считают его так же, как 'refunded';
//   • void_when_zero: false — ЯВНЫЙ выбор кассира «оставить счёт открытым»
//     (пациент переоформит оплату другим способом, счёт оплатят снова): счёт
//     остаётся «Не оплачен». Это единственный путь к открытому счёту после
//     полного возврата, и он назван словами, а не получается сам;
//   • пациент ещё на койке — счёт не отменяется (отмена его не выписывает):
//     он остаётся «Не оплачен», кассиру это сказано в void_note.
// REFUND_ANY_V1 (ревью B2) — `empty`: у счёта не осталось ни одной строки (их
// вернули по одной, refund_invoice_line). Такой счёт закрывается и у лежащего
// пациента: отпускать нечего, а открытый счёт 0/0 обещал бы «закроется при
// выписке» и при выписке с долгом стал бы долгом на 0 (markAdmissionDebt).
// Галочку «отменить счёт» окно лежащему пациенту не показывает — здесь она не
// читается.
function closeFullyRefunded(db, invoiceId, args, reason, user, { empty = false } = {}) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv || inv.paid_amount > 0 || inv.status === 'void' || inv.status === 'refunded') return { voided: false };
  const adm = inv.admission_id ? db.prepare('SELECT status FROM admissions WHERE id = ?').get(inv.admission_id) : null;
  const inBed = !!(adm && IN_BED_STATUSES.includes(adm.status));
  if (inBed && !empty) {
    return { voided: false, void_note: 'Пациент ещё в стационаре — счёт не отменён. Возврат проведён; счёт закроется при выписке или его отменяют в окне отмены с подтверждением.' };
  }
  if (!inBed) {
    const raw = args && args.void_when_zero;
    const voidWhenZero = raw === undefined || raw === null ? true : (raw === true || raw === 1);
    if (!voidWhenZero) return { voided: false };
  }
  voidInvoice(db, {
    invoice_id: invoiceId, keep_services: args && (args.keep_services === true || args.keep_services === 1), reason: reason || null,
    ...(inBed ? { in_bed_ack: true } : {}),   // REFUND_ANY_V1 — пустой счёт: строк, которые вернулись бы в невыставленные, нет
  }, user);
  return { voided: true };
}

export function refundPayment(db, args, user) {
  requireRole(user, PAYMENT_ROLES);
  { const seen = idemReplay(db, 'refund_payment', args); if (seen) return seen; }   // V3120_FIX — повтор той же формы

  const paymentId = args && args.payment_id;
  if (!isPositiveInt(paymentId)) {
    throw new RpcError('Платёж указан неверно.', 400);
  }
  const reason = String((args && args.reason) || '').slice(0, 300);

  const run = db.transaction(() => {
    const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
    if (!p) {
      throw new RpcError('Платёж не найден.', 400);
    }
    if (p.amount <= 0) {
      throw new RpcError('Это возврат — вернуть возврат нельзя.', 400);
    }
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(p.invoice_id);
    if (!invoice) {
      throw new RpcError('Счёт не найден.', 400);
    }
    // BRANCH_MONEY_GUARD_V1 — возврат делают там, где взяли деньги: из ЭТОГО
    // ящика они не выходили, и отрицательный платёж отсюда исказил бы и смену
    // соседа, и его выручку.
    assertOwnBuilding(db, p, 'Платёж');
    assertOwnBuilding(db, invoice, 'Счёт');
    // Ревью C1 — платёж счёта депозита возвращает только refund_deposit.
    { const refusal = moneyDocRefusal(db, invoice); if (refusal) throw new RpcError(refusal, 400); }   // ревью C1 + CARD_SALE_V1

    const refunded = refundedOfPayment(db, p.id);
    const refundable = round2(Math.min(p.amount - refunded, invoice.paid_amount));
    if (refundable <= 0) {
      throw new RpcError('По этому платежу уже всё возвращено.', 400);
    }

    const rawAmt = args && args.amount !== undefined && args.amount !== null ? args.amount : refundable;
    if (typeof rawAmt !== 'number' || !Number.isFinite(rawAmt) || rawAmt <= 0) {
      throw new RpcError('Сумма должна быть положительным числом.', 400);
    }
    const amt = round2(rawAmt);
    if (amt > refundable) {
      throw rpcT(RpcError, 'Максимум к возврату по этому платежу: {amount}.', { amount: refundable }, 400);
    }

    // The refund lands in the REFUNDER's own open shift (a cash refund must
    // come out of the drawer that is open now, not the historical one).
    // SHIFT_AUTO_V2, same rule as record_payment: a refund as the first action
    // of the day OPENS the day's shift rather than falling back to shift_id
    // NULL — a NULL-shift refund is invisible to the X-report and to the
    // expected-drawer maths, so the till reconciles short with no explanation.
    const { toBalance, card } = issueRefund(db, {
      invoice, p, amt, refundable, toBalanceRaw: args && args.to_balance, cardFallbackRaw: args && args.card_fallback, reason, noteTag: 'REFUND#' + p.id,
    }, user);

    const newPaid = round2(invoice.paid_amount - amt);
    // V3120_FIX (MAJOR) — ЧАСТИЧНЫЙ ВОЗВРАТ ПО ОПЛАЧЕННОМУ СЧЁТУ — СКИДКА ПОСЛЕ
    // ПРОДАЖИ, А НЕ ДОЛГ.
    //
    // Счёт на 140 000 оплачен, пациенту вернули 40 000 (уступка, «не всё
    // сделали») — счёт становился «оплачен частично» с долгом 40 000: касса
    // требовала с человека ровно то, что ему только что отдала, дашборд
    // считал это долгом, а «Отчёт по долгам» — должником. Теперь такой возврат
    // уменьшает сумму счёта: discount_amount += возвращённое, total = оплачено,
    // статус и дата оплаты прежние. Платежи (+140 000, −40 000) не трогаются —
    // выручка и смена по-прежнему считаются по ним; доля врача: скидка счёта
    // ложится на строки (ITEM_DISCOUNT_SQL), а коэффициент возврата
    // (PAY_REFUND_V1: чистые деньги / MIN(получено, сумма счёта)) равен 1 —
    // вместе ровно та же доля, что прежде (100/140). Кэшбэк откатывается по
    // новым деньгам, как при любом возврате.
    //
    // «Вернуть и взять снова другим способом» — ЯВНЫЙ выбор кассира:
    // reopen_balance: true оставляет сумму счёта, и он ждёт доплаты (прежнее
    // поведение). Какую именно услугу возвращают, если это не уступка, — дверь
    // refund_invoice_line (строкой): она пересчитывает счёт по правилам строк.
    // Полный возврат (денег не осталось) — как прежде, closeFullyRefunded.
    // Счёт пациента, который ещё лежит на койке, пересобирается при выписке —
    // у него прежнее правило (ждёт доплаты), скидку ставят при выписке.
    const admRow = invoice.admission_id ? db.prepare('SELECT status FROM admissions WHERE id = ?').get(invoice.admission_id) : null;
    const reopen = (args && (args.reopen_balance === true || args.reopen_balance === 1)) || !!(admRow && IN_BED_STATUSES.includes(admRow.status));
    // REFUND_ANY_V1 (ревью B5, повторное) — ОТМЕНЁННЫЙ СЧЁТ С ДЕНЬГАМИ. Отмена
    // до BILLING_AUDIT_FIX_V1 денег не трогала: бывают 'void' / 'refunded' с
    // оплатой на них, и окно визита даёт по ним «Возврат». Пересчёт статуса по
    // деньгам (invoiceStatusFor отмены не знает) делал такой счёт долгом:
    // частичный возврат — «оплачен частично», полный без «отменить счёт» — «не
    // оплачен» (OUTSTANDING_STATUSES); полный по умолчанию — отменял его
    // второй раз (closeFullyRefunded снова снимал строки с визита). Отменённый
    // счёт пациенту ничего не должен: меняется только «оплачено»; статус,
    // сумма, скидка, строки визита — как были. Сами деньги — как у любого
    // возврата: платёж возврата в смену, баланс или карта (issueRefund выше),
    // откат кэшбэка (он считает по платежам, не по статусу).
    const cancelled = invoice.status === 'void' || invoice.status === 'refunded';
    let postSaleDiscount = 0;
    if (cancelled) {
      db.prepare('UPDATE invoices SET paid_amount = ? WHERE id = ?').run(newPaid, invoice.id);
    } else if (invoice.status === 'paid' && newPaid > 0 && newPaid < invoice.total_amount && !reopen) {
      postSaleDiscount = round2(invoice.total_amount - newPaid);
      // V3120_FINAL (C1, мигр. 212) — эта часть скидки записывается ОТДЕЛЬНО
      // (post_sale_discount): отчёты делят её на все строки пропорционально
      // (пакета тоже) и умножают фикс врача и вознаграждения на оставшуюся
      // долю — те же деньги, что при возврате «с доплатой».
      const oldDiscount = Number(invoice.discount_amount) || 0;
      const newDiscount = round2(Math.min(oldDiscount + postSaleDiscount, Number(invoice.subtotal) || 0));
      db.prepare('UPDATE invoices SET paid_amount = ?, total_amount = ?, discount_amount = ?, post_sale_discount = ? WHERE id = ?')
        .run(newPaid, newPaid, newDiscount,
          round2((Number(invoice.post_sale_discount) || 0) + Math.max(0, newDiscount - oldDiscount)), invoice.id);
    } else {
      const status = invoiceStatusFor(invoice.total_amount, newPaid, invoice.status);
      if (status === 'paid') {
        db.prepare('UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?').run(newPaid, status, invoice.id);
      } else {
        // No longer fully paid — clear paid_at so reports don't count it as settled.
        db.prepare('UPDATE invoices SET paid_amount = ?, status = ?, paid_at = NULL WHERE id = ?').run(newPaid, status, invoice.id);
      }
    }
    // CASHBACK_SERVER_V2 — кэшбэк счёта следует за его новыми деньгами:
    // откат пропорционален возвращённому (сколько есть на балансе).
    adjustCashbackAfterRefund(db, invoice);

    // BILLING_AUDIT_FIX_V1 (B2) — денег на счёте не осталось: счёт закрыт
    // (отменён по умолчанию, см. closeFullyRefunded). Ре-ревью п.9 — в той же
    // транзакции, что возврат. REFUND_ANY_V1 (ревью B5) — уже отменённый счёт
    // второй раз не закрывается.
    const closed = !cancelled && newPaid <= 0 ? closeFullyRefunded(db, invoice.id, args, reason, user) : { voided: false };

    // REFUND_ANY_V1 (ревью B5) — ЖУРНАЛ СЧЁТА ПИШЕТ СЕРВЕР, как у
    // refund_invoice_line, в той же транзакции: сколько вернули, по какому
    // платежу, частичный или полный (по этому платежу), куда, кто. Прежде
    // строку 'refunded' дописывал браузер, и только окно отмены счёта визита:
    // возврат из окна «Платежи» кассы (и из окна визита) в «Invoice activity»
    // не попадал. Повтор той же формы (idemReplay) сюда не доходит — второй
    // строки нет. Деньги этот блок не трогает.
    const wholePayment = round2(refunded + amt) >= round2(p.amount);
    lineAudit(db, {
      inv: invoice, visitId: invoice.visit_id, action: 'refunded',
      fromStatus: invoice.status, toStatus: db.prepare('SELECT status FROM invoices WHERE id = ?').get(invoice.id).status,
      amount: p.amount, refundAmount: amt, reason,
      notes: 'Возврат по платежу #' + p.id + ': ' + moneyWords(amt) + ' из ' + moneyWords(p.amount) + ' сум — '
        + (wholePayment ? 'полный' : 'частичный')
        + (card ? ' · на подарочную карту' : toBalance ? ' · на баланс пациента' : ''),
    }, user);

    return idemRemember(db, 'refund_payment', args, user, { invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id), to_balance: toBalance, voided: !!closed.voided,
      ...(postSaleDiscount > 0 ? { post_sale_discount: postSaleDiscount } : {}),
      ...(closed.void_note ? { void_note: closed.void_note } : {}), ...(card ? { to_card: card } : {}) });
  });

  return run.immediate();
}

// ═══════════════════════════════════════════════════════════════════════════
// BILLING_AUDIT_FIX_V1 (B1) — refund_invoice_line: ВЕРНУТЬ ОДНУ УСЛУГУ СЧЁТА
// ═══════════════════════════════════════════════════════════════════════════
//
// Возврат был только «по платежу»: счёт на 900 000, оплачено 500 000, вернули
// 90 000 за услугу, от которой пациент отказался, — счёт оставался на
// 900 000 с оплатой 410 000, и пациент выглядел должником на 490 000 за
// услугу, которую ему не оказали и деньги за которую вернули.
//
// Теперь услугу возвращают строкой, одной транзакцией:
//   1. строка уходит со счёта (позиция удаляется), счёт пересчитывается по
//      тем же правилам, что при правке строк (repriceUnpaidInvoice: скидки
//      пакета оставшихся строк, остаток ручной скидки — пропорционально
//      оставшейся базе, пол группы пациента);
//   2. ВОЗВРАЩАЕТСЯ ПЕРЕПЛАТА: сколько пациент заплатил сверх НОВОЙ суммы
//      счёта — MAX(0, оплачено − новая сумма), не больше стоимости строки.
//      Оплата счёта не делится по строкам (её принимают на счёт целиком),
//      поэтому деньги ложатся сперва на оставшиеся услуги. Оплачен целиком —
//      возвращается вся стоимость строки; оплачен частично — ровно та часть,
//      которой больше нечего покрывать (в примере выше: счёт 810 000,
//      оплачено 500 000, возвращать нечего, долг 310 000 — а не 490 000).
//      Возвращается по платежам, начиная с последнего, каждый — своим
//      способом (или на баланс при to_balance, карта — на ту же карту), с
//      пометкой REFUND#<платёж> LINE#<позиция>: потолки возврата по платежу,
//      кэшбэк и смена считают его как любой возврат;
//   3. строка визита: неначатая уходит с визита (товар — обратно по
//      источникам, талон очереди снимается); начатая или сделанная работа
//      остаётся в визите НЕВЫСТАВЛЕННОЙ со своим статусом, и врачу она не
//      платится (pay_refund_releases, PAY_REFUND_V1), пока её не выставят и
//      не оплатят снова;
//   4. кэшбэк следует за новыми деньгами счёта (adjustCashbackAfterRefund,
//      откат пропорциональный); счёт, ставший этим оплаченным, получает
//      кэшбэк по обычному правилу (один раз за жизнь счёта);
//   5. последняя строка счёта и денег не осталось — счёт закрывается, как при
//      полном возврате (B2, closeFullyRefunded).
// REFUND_ANY_V1 (2026-10-29) — строка стационара возвращается так же: строка
// госпитализации освобождается со счёта (отметка 'in' — счёт выписки её не
// берёт), счёт пересчитывается без пола скидки группы (repriceUnpaidInvoice);
// вернули последнюю строку — пустой счёт закрывается сразу и у лежащего
// пациента (closeFullyRefunded, ревью B2).
export function refundInvoiceLine(db, args, user) {
  requireRole(user, PAYMENT_ROLES);
  const itemId = args && args.invoice_item_id;
  if (!isPositiveInt(itemId)) throw new RpcError('Строка счёта указана неверно.', 400);
  const reason = String((args && args.reason) || '').slice(0, 300);

  const run = db.transaction(() => {
    const item = db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(itemId);
    if (!item) throw new RpcError('Строка счёта не найдена.', 400);
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id);
    if (!inv) throw new RpcError('Счёт не найден.', 500);
    assertOwnBuilding(db, inv, 'Счёт');
    assertOwnBuilding(db, item, 'Строка счёта');
    { const refusal = moneyDocRefusal(db, inv); if (refusal) throw new RpcError(refusal, 400); }
    if (inv.status === 'void' || inv.status === 'refunded') throw new RpcError('Счёт уже отменён — возвращать по нему нечего.', 400);
    // Денег по счёту нет — это не возврат, а правка счёта: строку убирают из
    // визита (корзина в карте пациента, remove_unpaid_service).
    if (!(Number(inv.paid_amount) > 0)) throw new RpcError('По счёту ещё не принято денег — уберите услугу из визита, возвращать нечего.', 400);
    // REFUND_ANY_V1 — строка стационара возвращается так же, строкой (раньше —
    // отказ «возвращают оплатой по платежу»: строка оставалась в счёте, и
    // счёт выписки о возврате не знал). Что с ней — ниже, у «3.».
    const admLine = db.prepare('SELECT * FROM admission_services WHERE invoice_item_id = ? LIMIT 1').get(itemId) || null;
    const vs = db.prepare('SELECT * FROM visit_services WHERE invoice_item_id = ?').get(itemId) || null;
    if (vs) assertOwnBuilding(db, vs, 'Услуга');

    const oldTotal = round2(Number(inv.total_amount) || 0);
    const oldPaid = round2(Number(inv.paid_amount) || 0);
    const oldOwn = invoiceOwnDiscount(db, inv.id);
    const oldBase = invoiceRestBase(db, inv.id);

    // 3. Строка визита — до удаления позиции (внешний ключ).
    // REFUND_ANY_V1 — keep_services («Оставить услугу в визите»): неначатая
    // строка не уходит с визита, а остаётся невыставленной ('added', номер
    // очереди и талон сняты — номер без оплаченной услуги на доске лишний), с
    // отметкой «возвращено» ниже: выставляют её снова только явным выбором
    // (rebill_refunded). Товар остаётся у пациента — как у отмены счёта с той же
    // галочкой (voidInvoice). Без галочки — как прежде.
    const keepServices = !!(args && (args.keep_services === true || args.keep_services === 1));
    let performed = false;
    let kept = false;
    let lineName = item.description || '';
    let sources = [];
    if (vs) {
      performed = lineHasWork(db, vs);   // REFUND_ANY_V1 (ревью B3) — одно правило с окном «Вернуть услугу»
      if (performed) {
        db.prepare('UPDATE visit_services SET invoice_item_id = NULL WHERE id = ?').run(vs.id);
      } else if (keepServices) {
        db.prepare("UPDATE visit_services SET invoice_item_id = NULL, status = 'added', queue_key = NULL, queue_no = NULL WHERE id = ?").run(vs.id);
        db.prepare('DELETE FROM service_queue_tickets WHERE visit_service_id = ?').run(vs.id);
        kept = true;
      } else {
        sources = vs.clinic_item_id != null ? restoreSources(db, 'visit', vs.id, vs.clinic_item_id, vs.quantity, user) : [];
        db.prepare('DELETE FROM service_queue_tickets WHERE visit_service_id = ?').run(vs.id);
        db.prepare('DELETE FROM visit_services WHERE id = ?').run(vs.id);
      }
    }
    // REFUND_ANY_V1 — СТРОКА СТАЦИОНАРА ОСВОБОЖДАЕТСЯ СО СЧЁТА: ссылка снята,
    // работа сохраняет свою отметку (выполнена — 'done', иначе 'added'), а
    // pay_refund_releases 'in' говорит счёту выписки (generateAdmissionBill),
    // остатку и акту стационара: «возвращено — само не выставляется», и врачу
    // она не платится. Выставят её снова (buildAdmissionInvoice) — отметка
    // снимается. Доза отменённого введения уходит совсем (как при отмене счёта).
    if (admLine) {
      db.prepare("UPDATE admission_services SET invoice_item_id = NULL, status = CASE WHEN performed_at IS NOT NULL THEN 'done' ELSE 'added' END WHERE id = ?").run(admLine.id);
      markRefundRelease(db, { invoiceId: inv.id, kind: 'in', lineIds: [admLine.id], always: true });
      voidReleasedDoseLines(db, [admLine.id], user);
    }
    db.prepare('DELETE FROM invoice_items WHERE id = ?').run(itemId);

    // 1. Пересчёт суммы счёта.
    const leftN = db.prepare('SELECT COUNT(*) n FROM invoice_items WHERE invoice_id = ?').get(inv.id).n;
    // V3120_FINAL (C1) — скидка после продажи (частичный возврат по счёту,
    // мигр. 212) лежит на ВСЕХ строках пропорционально. Счёт пересчитывается
    // без неё, а потом она ложится снова — в той доле, что осталась от счёта:
    // строка стоит столько, сколько за неё осталось заплачено, а не прежнюю
    // цену (иначе возврат строки после уступки отдавал бы меньше или больше).
    const oldPostSale = round2(Number(inv.post_sale_discount) || 0);
    if (leftN === 0) {
      db.prepare('UPDATE invoices SET subtotal = 0, discount_amount = 0, total_amount = 0, post_sale_discount = 0 WHERE id = ?').run(inv.id);
    } else {
      // paid_amount пока прежний — settleZeroTotal внутри не тронет счёт с деньгами.
      repriceUnpaidInvoice(db, { ...inv, discount_amount: round2((Number(inv.discount_amount) || 0) - oldPostSale), paid_amount: oldPaid }, oldOwn, { oldBase });
      if (oldPostSale > 0) {
        const r = db.prepare('SELECT discount_amount, total_amount FROM invoices WHERE id = ?').get(inv.id);
        const preTotal = round2(oldTotal + oldPostSale);
        const ps = preTotal > 0 ? round2(Math.min(oldPostSale * r.total_amount / preTotal, r.total_amount)) : 0;
        db.prepare('UPDATE invoices SET discount_amount = ?, total_amount = ?, post_sale_discount = ? WHERE id = ?')
          .run(round2(r.discount_amount + ps), round2(r.total_amount - ps), ps, inv.id);
      }
    }
    const newTotal = round2(db.prepare('SELECT total_amount t FROM invoices WHERE id = ?').get(inv.id).t);
    const lineValue = round2(oldTotal - newTotal);

    // 2. Переплата — по платежам с последнего.
    const refundAmt = round2(Math.min(Math.max(0, oldPaid - newTotal), oldPaid));
    let left = refundAmt;
    let paidNow = oldPaid;
    let toBalanceAny = false;
    const cards = [];
    if (left > 0) {
      const pays = db.prepare('SELECT * FROM payments WHERE invoice_id = ? AND amount > 0 ORDER BY id DESC').all(inv.id);
      for (const p of pays) {
        if (left <= 0) break;
        assertOwnBuilding(db, p, 'Платёж');
        const refundable = round2(Math.min(p.amount - refundedOfPayment(db, p.id), paidNow));
        if (refundable <= 0) continue;
        const take = round2(Math.min(left, refundable));
        const r = issueRefund(db, {
          invoice: inv, p, amt: take, refundable, toBalanceRaw: args && args.to_balance, cardFallbackRaw: args && args.card_fallback, reason,
          noteTag: 'REFUND#' + p.id + ' LINE#' + itemId,
        }, user);
        if (r.toBalance) toBalanceAny = true;
        if (r.card) cards.push(r.card);
        left = round2(left - take);
        paidNow = round2(paidNow - take);
      }
      if (left > 0.005) throw new RpcError('Платежей счёта не хватает на возврат строки — проверьте платежи счёта.', 400);
    }
    const newPaid = round2(oldPaid - refundAmt);

    // PAY_REFUND_V1 — сделанная работа, возвращённая пациенту, врачу не
    // платится, пока её не выставят и не оплатят снова. Отметка ставится ВСЕГДА
    // (не только когда пациенту вернули деньги): строка ушла со счёта как
    // возвращённая, а не как «убрать до оплаты».
    if (vs && (performed || kept)) markRefundRelease(db, { invoiceId: inv.id, kind: 'out', lineIds: [vs.id], always: true });   // REFUND_ANY_V1 — и оставленная галочкой

    // Статус по новым деньгам.
    let closed = { voided: false };
    const after = db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    if (newTotal <= 0 && newPaid <= 0 && refundAmt > 0 && leftN > 0) {
      // FINAL_MONEY_FIX_V1 (M2) — В СЧЁТЕ ОСТАЛИСЬ ТОЛЬКО БЕСПЛАТНЫЕ УСЛУГИ.
      // Сумма ноль, денег ноль — но строки есть, и отменять счёт нельзя: отмена
      // снимала бы с визита неначатую бесплатную услугу и отпускала сделанную.
      // Такой счёт — как бесплатный при выставлении: 'paid' на ноль, строки в
      // очередь (settleZeroTotal). Отменяется счёт, только когда строк не
      // осталось вовсе.
      db.prepare("UPDATE invoices SET paid_amount = 0, paid_at = NULL, status = 'unpaid' WHERE id = ?").run(inv.id);
      adjustCashbackAfterRefund(db, inv);
      settleZeroTotal(db, inv.id);
    } else if (newTotal <= 0 && newPaid <= 0 && refundAmt > 0) {
      // Денег и строк не осталось: 'unpaid' — ступень, с которой счёт
      // закрывается отменой (жизненный цикл), как у полного возврата платежа.
      db.prepare("UPDATE invoices SET paid_amount = ?, paid_at = NULL, status = 'unpaid' WHERE id = ?").run(newPaid, inv.id);
      adjustCashbackAfterRefund(db, inv);
      closed = closeFullyRefunded(db, inv.id, args, reason, user, { empty: leftN === 0 });   // REFUND_ANY_V1 (ревью B2)
    } else {
      const status = invoiceStatusFor(newTotal, newPaid, inv.status);
      if (status === 'paid') {
        db.prepare("UPDATE invoices SET paid_amount = ?, status = 'paid', paid_at = COALESCE(paid_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')) WHERE id = ?").run(newPaid, inv.id);
        releaseWholeInvoice(db, inv.id);   // RELEASE_SELECT_V1 (ревью) — и отменённая строка не оживает
      } else {
        db.prepare('UPDATE invoices SET paid_amount = ?, status = ?, paid_at = NULL WHERE id = ?').run(newPaid, status, inv.id);
      }
      if (refundAmt > 0) adjustCashbackAfterRefund(db, inv);
      if (status === 'paid' && after.status !== 'paid' && newPaid > 0) {
        creditCashbackOnPaid(db, db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id), user);
      }
    }

    // Журнал счёта: что вернули и сколько денег вышло.
    const actor = db.prepare('SELECT full_name, role FROM users WHERE id = ?').get(user.id) || {};
    const final = db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    db.prepare(`
      INSERT INTO invoice_audit_log (invoice_id, invoice_number, visit_id, action, from_status, to_status, amount, refund_amount, actor_user_id, actor_name, actor_role, reason, notes)
      VALUES (?, ?, ?, 'refund_line', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(inv.id, inv.invoice_number || null, inv.visit_id || null, inv.status, final.status, lineValue, refundAmt,
        user.id, actingActorName(user, actor.full_name || null), actor.role || null, reason || null,   // ADMIN_ACT_AS_V1 — имя «от имени»
        'Возвращена услуга: ' + (lineName || '—') + (vs ? (performed ? ' (работа сделана — осталась в визите невыставленной)' : kept ? ' (оставлена в визите невыставленной)' : ' (снята с визита)') : '')
        + (admLine ? ' (строка стационара — освобождена, в счёт выписки не попадёт)' : ''));   // REFUND_ANY_V1

    return {
      invoice: final,
      refunded: refundAmt,
      line_value: lineValue,
      to_balance: toBalanceAny,
      line_kept: !!(vs && (performed || kept)),   // REFUND_ANY_V1 — и «Оставить услугу в визите»
      admission_line_released: !!admLine,   // REFUND_ANY_V1
      voided: !!closed.voided,
      sources,
      ...(closed.void_note ? { void_note: closed.void_note } : {}),
      ...(cards.length ? { to_card: cards[cards.length - 1] } : {}),
    };
  });

  const out = run.immediate();
  return out;
}

// BED_CONSOLE_V1 — счёт по госпитализации: выбранные небиллованные строки
// admission_services (услуги и товары) собираются в один invoice
// (admission_id, mig 040); строки получают invoice_item_id + status
// 'completed'. Цены авторитетны из каталога (services.price /
// products.sale_price), как в визитном биллинге.
export function createInvoiceForAdmission(db, args, user) {
  requireRole(user, CREATE_INVOICE_ROLES);

  const admissionId = args && args.admission_id;
  if (!isPositiveInt(admissionId)) throw new RpcError('Госпитализация указана неверно.', 400);
  const ids = args && args.admission_service_ids;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isPositiveInt)) {
    throw new RpcError('Не выбрано ни одной строки стационара.', 400);
  }
  if (new Set(ids).size !== ids.length) throw new RpcError('Одна и та же строка стационара выбрана дважды.', 400);

  return buildAdmissionInvoice(db, admissionId, ids, user);
}

// CASE_OVERVIEW_V1 — та же сборка счёта БЕЗ проверки роли кассы: её зовёт и
// касса (createInvoiceForAdmission выше, с ролью), и выписка врача
// (admission-bill.js — право там уже проверено заявкой на выписку).
// Строки проверены вызывающим: свои, не выставлены, «В счёт».
export function buildAdmissionInvoice(db, admissionId, ids, user) {
  const run = db.transaction(() => {
    const adm = db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId);
    if (!adm) throw new RpcError('Госпитализация не найдена.', 400);

    const getService = db.prepare('SELECT price, name FROM services WHERE id = ?');
    const getProduct = db.prepare('SELECT sale_price, name FROM products WHERE id = ?');
    const priced = ids.map((id) => {
      const row = db.prepare('SELECT * FROM admission_services WHERE id = ?').get(id);
      if (!row) throw rpcT(RpcError, 'Строка стационара №{id} не найдена.', { id }, 400);
      if (row.admission_id !== admissionId) throw rpcT(RpcError, 'Строка стационара №{id} относится к другой госпитализации.', { id }, 400);
      if (row.invoice_item_id !== null) throw rpcT(RpcError, 'Строка стационара №{id} уже в счёте.', { id }, 400);
      if (!row.billable) throw new RpcError('строка в учёте расходов — отметьте «В счёт», чтобы включить её в счёт пациента.', 400);
      let name = '', svc = null, prod = null;
      if (row.service_id != null) {
        svc = getService.get(row.service_id);
        if (!svc) throw rpcT(RpcError, 'Услуга №{id} не найдена.', { id: row.service_id }, 400);
        name = svc.name;
      } else if (row.clinic_item_id != null) {
        prod = getProduct.get(row.clinic_item_id);
        if (!prod) throw rpcT(RpcError, 'Товар №{id} не найден.', { id: row.clinic_item_id }, 400);
        name = prod.name;
      }
      // Same precedence as visit billing (the doctor's own price wins), with no
      // visit tier — PAY_BASIS_PERFORMED_V1: one rule, domain/pricing.js.
      const qty = row.quantity;
      if (!(Number.isFinite(qty) && qty > 0)) throw rpcT(RpcError, 'Неверное количество в строке стационара №{id}.', { id: row.id }, 400);
      // INPATIENT_MONEY_FIX_V1 — ПРОЖИВАНИЕ идёт в счёт своей СОХРАНЁННОЙ суммой:
      // в ней уже скидка на койку и ставки всех коек, на которых лежал пациент
      // (accommodation.js). «Ставка × сутки» здесь теряла скидку (акт 270 000,
      // счёт 300 000), а пустое имя оставляло в счёте строку без описания —
      // теперь это «Проживание в палате» (ACCOMMODATION_LABEL): то же имя, что
      // у строки на экране и в отчётах, и одно на все счета — отчёты
      // группируют по описанию.
      if (row.service_id == null && row.clinic_item_id == null
          && String(row.notes || '').startsWith(ACCOMMODATION_NOTE_PREFIX)) {
        const line = round2(row.total);
        return { row, unit: round2(line / qty), qty, line, name: ACCOMMODATION_LABEL };
      }
      // Товар — сохранённой ценой строки (productLineUnitPrice), услуга — по
      // тому же правилу, по которому её оценили при заведении (личная цена
      // врача, иначе каталог).
      const unit = lineUnitPrice(db, row, { service: svc, product: prod, tiered: false });
      return { row, unit, qty, line: round2(unit * qty), name };
    });

    const subtotal = round2(priced.reduce((s, p) => s + p.line, 0));
    const invoiceNumber = nextInvoiceNumber(db);
    const status = invoiceStatusFor(subtotal, 0);
    const info = db.prepare(`
      INSERT INTO invoices (invoice_number, admission_id, patient_id, branch_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, paid_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)
    `).run(invoiceNumber, admissionId, adm.patient_id, null, subtotal, subtotal, status, user.id,
      status === 'paid' ? db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n : null);
    const invoiceId = info.lastInsertRowid;

    const insertItem = db.prepare(`
      INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const { row, unit, qty, line, name } of priced) {
      const it = insertItem.run(invoiceId, row.service_id, name || '', qty, unit, line);
      db.prepare("UPDATE admission_services SET invoice_item_id = ?, status = 'completed' WHERE id = ?")
        .run(it.lastInsertRowid, row.id);
      clearRefundRelease(db, 'in', [row.id]);   // FINAL_MONEY_FIX_V1 (M1)
    }

    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    return { invoice, items: db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(invoiceId) };
  });
  return run();
}

// BED_CONSOLE_V3 — убрать строку госпитализации ИЗ СЧЁТА (обратное действие
// «Сформировать счёт»): позиция счёта удаляется, счёт пересчитывается (пустой
// счёт удаляется целиком), строка возвращается в Unbilled. Только пока по
// счёту не приняты деньги.
export function removeAdmissionLineFromInvoice(db, args, user) {
  requireRole(user, CREATE_INVOICE_ROLES);
  const lineId = args && args.line_id;
  if (!isPositiveInt(lineId)) throw new RpcError('Строка указана неверно.', 400);

  const run = db.transaction(() => {
    const line = db.prepare('SELECT * FROM admission_services WHERE id = ?').get(lineId);
    if (!line) throw new RpcError('Строка не найдена.', 400);
    if (line.invoice_item_id == null) throw new RpcError('строка и так не в счёте.', 400);
    const item = db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(line.invoice_item_id);
    if (!item) throw new RpcError('Строка счёта не найдена.', 500);
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id);
    if (!inv) throw new RpcError('Счёт не найден.', 500);
    assertOwnBuilding(db, inv, 'Счёт');   // BRANCH_MONEY_GUARD_V1
    if (inv.paid_amount > 0 || inv.status !== 'unpaid') {
      throw new RpcError('счёт уже ' + (inv.paid_amount > 0 ? 'оплачен (частично)' : inv.status) + ' — сначала отмените его в кассе.', 400);
    }

    // PAY_REFUND_V1 — строка уходит со счёта, по которому были возвраты: без
    // нового оплаченного счёта врачу она не платится (domain/pay-releases.js).
    markRefundRelease(db, { invoiceId: inv.id, kind: 'in', lineIds: [lineId] });
    db.prepare("UPDATE admission_services SET invoice_item_id = NULL, status = 'added' WHERE id = ?").run(lineId);
    db.prepare('DELETE FROM invoice_items WHERE id = ?').run(item.id);
    voidReleasedDoseLines(db, [lineId], user);   // V3120_FINAL (S1) — снятая доза не остаётся к оплате
    const left = db.prepare('SELECT COALESCE(SUM(total), 0) s, COUNT(*) n FROM invoice_items WHERE invoice_id = ?').get(inv.id);
    let invoiceDeleted = false;
    if (left.n === 0) {
      db.prepare('DELETE FROM invoices WHERE id = ?').run(inv.id);
      invoiceDeleted = true;
    } else {
      const subtotal = round2(left.s);
      const discount = Math.min(round2(inv.discount_amount), subtotal);
      db.prepare('UPDATE invoices SET subtotal = ?, discount_amount = ?, total_amount = ? WHERE id = ?')
        .run(subtotal, discount, round2(subtotal - discount), inv.id);
    }
    return { removed: true, invoice_deleted: invoiceDeleted };
  });
  return run();
}

// FINAL_MONEY_FIX_V1 (I1) — visit_refunded_lines: невыставленные строки визита,
// за которые пациенту вернули деньги (строкой или отменой после возврата).
// Окно визита не отмечает их для счёта по умолчанию и подписывает
// «возвращено»; выставить заново можно только явным выбором (rebill_refunded).
// Чтение: только номера строк этого визита.
export function visitRefundedLines(db, args, user) {
  if (!user) throw new RpcError('Нужно войти в систему.', 401);
  const visitId = args && args.visit_id;
  if (!isPositiveInt(visitId)) throw new RpcError('Визит указан неверно.', 400);
  const ids = db.prepare('SELECT id FROM visit_services WHERE visit_id = ? AND invoice_item_id IS NULL').all(visitId).map((r) => r.id);
  return { line_ids: refundedLineIds(db, 'out', ids) };
}

// REFUND_ANY_V1 (2026-10-29) — refunded_lines: какие из этих строк визита
// «услуга возвращена» (отпущены со счёта с возвратом и не выставлены заново —
// domain/pay-releases.js refundedOpenLineIds). Лист лаборатории прячет такие
// строки без результата, кабинет врача пишет «Услуга возвращена». Только
// номера строк, не больше REFUNDED_LINES_MAX за вызов. Чтение.
const REFUNDED_LINES_MAX = 1000;
export function refundedLines(db, args, user) {
  if (!user) throw new RpcError('Нужно войти в систему.', 401);
  const raw = args && args.line_ids;
  if (!Array.isArray(raw) || raw.length > REFUNDED_LINES_MAX || !raw.every(isPositiveInt)) {
    throw new RpcError('Строки указаны неверно: нужен список номеров (не больше 1000).', 400);
  }
  return { line_ids: refundedOpenLineIds(db, raw) };
}

// REFUND_ANY_V1 (2026-10-29) — invoice_line_work: ЧТО УЖЕ СДЕЛАНО ПО СТРОКАМ
// СЧЁТА. Окно «Вернуть услугу» предупреждает кассира: взята проба, есть
// результат анализа, подписан документ, работа идёт или окончена — всё это
// остаётся в карте пациента (медицинская запись), а врачу не платится, пока
// услугу не выставят и не оплатят снова (pay_refund_releases). Кассир
// подтверждает это галочкой. Строка стационара — kind 'admission' (выполнена —
// по отметке выполнения). Только чтение.
// Ревью B3: `performed` строки визита — то же правило, что у возврата
// (lineHasWork: статус или след, и отозванный документ, и сообщение
// анализатора); sample / result / document лишь выбирают слова (document —
// только не отозванный). `product` — товарная строка: «Оставить услугу в
// визите» окно ей не предлагает. На позицию счёта — одна строка ответа
// (строка визита и строка стационара берутся по одной, как в возврате).
export function invoiceLineWork(db, args, user) {
  requireRole(user, PAYMENT_ROLES);
  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) throw new RpcError('Счёт указан неверно.', 400);
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv) throw new RpcError('Счёт не найден.', 400);
  assertOwnBuilding(db, inv, 'Счёт');   // ревью B3 — как у возврата: чужое здание не читается
  const rows = db.prepare(`
    SELECT ii.id AS invoice_item_id,
           vs.id AS vs_id, vs.status AS vs_status, vs.sample_collected_at AS sample_at, vs.clinic_item_id AS vs_product,
           a.id AS adm_id, a.performed_at AS adm_done,
           CASE WHEN vs.id IS NULL THEN 0 ELSE EXISTS(SELECT 1 FROM lab_results lr WHERE lr.visit_service_id = vs.id) END AS has_result,
           CASE WHEN vs.id IS NULL THEN 0 ELSE EXISTS(SELECT 1 FROM visit_documents d WHERE d.visit_service_id = vs.id AND d.voided_at IS NULL) END AS has_document
      FROM invoice_items ii
      LEFT JOIN visit_services vs ON vs.id = (SELECT v2.id FROM visit_services v2 WHERE v2.invoice_item_id = ii.id ORDER BY v2.id LIMIT 1)
      LEFT JOIN admission_services a ON a.id = (SELECT a2.id FROM admission_services a2 WHERE a2.invoice_item_id = ii.id ORDER BY a2.id LIMIT 1)
     WHERE ii.invoice_id = ?
     ORDER BY ii.id`).all(invoiceId);
  return {
    invoice_id: invoiceId,
    lines: rows.map((r) => {
      const visit = r.vs_id != null;
      const status = visit ? (r.vs_status || 'added') : null;
      return {
        invoice_item_id: r.invoice_item_id,
        kind: visit ? 'visit' : r.adm_id != null ? 'admission' : 'none',
        status,
        product: visit && r.vs_product != null,
        sample: visit && (!!r.sample_at || status === 'collected'),
        result: !!r.has_result,
        document: !!r.has_document,
        performed: visit ? lineHasWork(db, { id: r.vs_id, status: r.vs_status }) : !!r.adm_done,
      };
    }),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// CASHIER_DISCOUNT_V1 (решение владельца 2026-11-07, п. 2) — СКИДКА КАССЫ ПРИ ОПЛАТЕ.
// ═══════════════════════════════════════════════════════════════════════════
//
// В окне оплаты кассир даёт скидку — процент или сумму — с обязательной причиной, ДО
// приёма денег. Любой кассир, любая сумма; владелец выключает это у роли строкой
// «Кассир может давать скидку» (раздел «Касса», ключ cashier.discount; ненастроенная
// строка — кто принимает оплату, тот и даёт скидку: gate-fallbacks.js).
//
// Скидка ложится тем же путём, что ручная скидка регистратуры: остаток скидки счёта
// (строки без своей скидки пакета) растёт на неё, и это «ручная часть, как её дали»
// (manual_discount / manual_base, мигр. 219) — правка строк кассой потом пересчитает
// её в той же доле (repriceUnpaidInvoice). Скидка суммой — не больше того, что ещё
// можно скинуть со строк без своей скидки; процент — от суммы к оплате, в тех же
// пределах. Итог 0 (скидка 100 %) — счёт закрыт, строки в очередь (settleZeroTotal),
// как бесплатный счёт.
//
// ДЕНЕЖНЫЕ ПРАВИЛА — те же, что у правки строк кассой: только счёт пациента (не
// плательщику), своего здания, «Не оплачен» и без единого платежа в истории
// (оплаченный и частично оплаченный — нет: доля врача и кэшбэк от оплаты держатся на
// том, что сумма с деньгами задним числом не меняется), не депозит и не продажа
// карты, месяц визита в «Оплате врачей» не закрыт.
//
// «Скидка уменьшает долю врача» (п. 5) — переключатель в окне скидки, по умолчанию
// да. Счёт хранит, какая доля его скидки уменьшает долю врача
// (doctor_discount_share, мигр. 273): прежняя скидка со своей долей + скидка кассы со
// своей — средняя по суммам. Причина — в журнале счёта (invoice_audit_log,
// action 'discount') и в discount_note счёта: её видят история кассы и отчёты.
const CASHIER_DISCOUNT_REASON_MAX = 200;

function requireCashierDiscount(db, user) {
  if (grantAllowsOr(db, user, 'cashier.discount', 'edit', () => cashierDiscountByRole(db, user))) return;
  throw new RpcError('Давать скидку в кассе — недоступно вашей роли. Право «Кассир может давать скидку» включает администратор в «Настройки → Роли» (раздел «Касса»).', 403);
}

export function cashierInvoiceDiscount(db, args, user) {
  requireCashierDiscount(db, user);
  { const seen = idemReplay(db, 'cashier_invoice_discount', args); if (seen) return seen; }
  const a = args || {};
  const invoiceId = a.invoice_id;
  if (!isPositiveInt(invoiceId)) throw new RpcError('Счёт указан неверно.', 400);
  const mode = a.mode === 'abs' ? 'abs' : a.mode === 'pct' ? 'pct' : null;
  if (!mode) throw new RpcError('Укажите скидку процентом или суммой.', 400);
  const value = Number(a.value);
  if (!(typeof a.value === 'number' && Number.isFinite(value) && value > 0)) throw new RpcError('Скидка должна быть больше нуля.', 400);
  if (mode === 'pct' && value > 100) throw new RpcError('Скидка в процентах — не больше 100.', 400);
  const reason = typeof a.reason === 'string' ? a.reason.trim() : '';
  if (!reason) throw new RpcError('Укажите причину скидки.', 400);
  if (reason.length > CASHIER_DISCOUNT_REASON_MAX) throw new RpcError('Причина скидки — не длиннее 200 знаков.', 400);
  const reduces = a.reduces_doctor_share === false || a.reduces_doctor_share === 0 ? 0 : 1;

  const run = db.transaction(() => {
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!inv) throw new RpcError('Счёт не найден.', 400);
    assertOwnBuilding(db, inv, 'Счёт');
    assertNotPayerInvoice(inv);
    { const refusal = moneyDocRefusal(db, inv); if (refusal) throw new RpcError(refusal, 400); }
    if (inv.status !== 'unpaid' || (Number(inv.paid_amount) || 0) > 0
        || db.prepare('SELECT 1 FROM payments WHERE invoice_id = ? LIMIT 1').get(inv.id)) {
      // DISCOUNT_CHANGE_PAID_V1 — статус словами как есть: оплаченный счёт — «оплачен» (прежде любой
      // счёт с деньгами назывался «оплачен (частично)»); «Не оплачен» с платежами в истории (оплатили
      // и вернули) — «с платежами». После оплаты скидку меняет «Изменить скидку».
      const st = inv.status !== 'unpaid' ? statusRu(inv.status)
        : (Number(inv.paid_amount) || 0) > 0 ? statusRu('partial') : 'с платежами (оплата или возврат)';
      throw rpcT(RpcError, 'Скидку дают до оплаты: счёт уже {status}. После оплаты скидку меняют кнопкой «Изменить скидку».', { status: st }, 409);
    }
    if (inv.visit_id) assertVisitMonthOpen(db, inv.visit_id);
    const own = invoiceOwnDiscount(db, inv.id);
    const base = invoiceRestBase(db, inv.id);
    const oldRest = Math.max(round2((Number(inv.discount_amount) || 0) - own), 0);
    const restRoom = round2(Math.max(base - oldRest, 0));
    // DISCOUNT_RATES_V1 — строки по ставкам скидки (своя скидка, но не на всю строку) — тоже
    // место для скидки кассы: её часть ложится на них СВОЕЙ скидкой строки, пропорционально
    // остатку каждой, с долей врача по переключателю этой скидки. Без таких строк — как прежде.
    const ratedRows = db.prepare(`SELECT id, total, discount_amount, discount_doctor_share FROM invoice_items
                                   WHERE invoice_id = ? AND discount_rate IS NOT NULL AND discount_amount > 0 AND total > discount_amount
                                   ORDER BY id`).all(inv.id);
    const ratedRoom = round2(ratedRows.reduce((s, r) => s + (Number(r.total) - Number(r.discount_amount)), 0));
    const room = round2(restRoom + ratedRoom);
    if (!(room > 0)) throw new RpcError('Скидку класть не на что: строки счёта уже со скидкой целиком (или это строки пакета со своей ценой).', 409);
    const due = round2(Number(inv.total_amount) || 0);
    const want = mode === 'pct' ? round2(due * value / 100) : round2(value);
    let add = round2(Math.min(want, room));
    if (!(add > 0)) throw new RpcError('Скидка должна быть больше нуля.', 400);
    const toRest = ratedRoom > 0 ? round2(add * restRoom / room) : add;
    const toRated = round2(add - toRest);
    if (toRated > 0) {
      const upd = db.prepare('UPDATE invoice_items SET discount_amount = ?, discount_doctor_share = ? WHERE id = ?');
      let left = toRated;
      ratedRows.forEach((r, i) => {
        const was = Number(r.discount_amount);
        const free = round2(Number(r.total) - was);
        const part = round2(Math.max(0, Math.min(i === ratedRows.length - 1 ? left : round2(toRated * free / ratedRoom), free, left)));
        if (!(part > 0)) return;
        left = round2(left - part);
        const nd = round2(was + part);
        const os = r.discount_doctor_share == null ? 1 : Number(r.discount_doctor_share);
        upd.run(nd, Math.min(1, Math.max(0, (was * os + part * reduces) / nd)), r.id);
      });
      add = round2(add - left);
    }
    const newRest = round2(oldRest + toRest);
    const oldShare = Number.isFinite(Number(inv.doctor_discount_share)) ? Number(inv.doctor_discount_share) : 1;
    const share = newRest > 0 ? Math.min(1, Math.max(0, (oldRest * oldShare + toRest * reduces) / newRest)) : (Number.isFinite(oldShare) ? oldShare : 1);
    const discount = Math.min(round2(invoiceOwnDiscount(db, inv.id) + newRest), round2(Number(inv.subtotal) || 0));
    const total = round2((Number(inv.subtotal) || 0) - discount);
    const what = (mode === 'pct' ? `${String(value).replace('.', ',')}% — ` : '') + moneyWords(add) + ' сум';
    const piece = `Касса: ${reason} — ${what}${reduces ? '' : ' (доля врача — от цены до скидки)'}`;
    const prevNote = inv.discount_note || (oldRest > 0 && floorApplies(inv) ? groupNote(patientGroupDiscount(db, inv.patient_id)) : null);
    const note = [prevNote, piece].filter(Boolean).join('; ').slice(0, 500);
    db.prepare(`UPDATE invoices SET discount_amount = ?, total_amount = ?, manual_discount = ?, manual_base = ?,
                       doctor_discount_share = ?, discount_note = ? WHERE id = ?`)
      .run(discount, total, newRest, base, share, note, inv.id);
    settleZeroTotal(db, inv.id);   // скидка 100 % — счёт закрыт, строки в очередь
    const after = db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    lineAudit(db, {
      inv: after, number: inv.invoice_number, visitId: inv.visit_id, action: 'discount',
      fromStatus: inv.status, toStatus: after.status, amount: after.total_amount,
      notes: 'Скидка кассы: −' + what + (reduces ? '' : ' · доля врача — от цены до скидки'), reason,
    }, user);
    return idemRemember(db, 'cashier_invoice_discount', args, user, { invoice: after, discount: add });
  });
  return run();
}

// ═══════════════════════════════════════════════════════════════════════════
// DISCOUNT_CHANGE_PAID_V1 (3.23.0, решения владельца Q2–Q4 2026-11-10) — «ИЗМЕНИТЬ СКИДКУ»
// ПОСЛЕ ОПЛАТЫ.
// ═══════════════════════════════════════════════════════════════════════════
//
// Владелец: «in the cashier window, when a discount is applied we should add an option for
// editing the discount of paid services». Скидку кассы давали только до оплаты (выше: 409
// «Скидку дают до оплаты»), а у счёта со скидкой 100 % (сумма 0, закрыт при выставлении) не
// было ни кнопки, ни окна «Платежи». Обход был один — частичный возврат, а его отчёты считают
// вернувшимися деньгами. Теперь касса меняет скидку счёта и после оплаты — выше и ниже, 100 %
// тоже (Q2), одной транзакцией вместе с деньгами, по образцу «Заменить услугу» (swapPaidLineTx).
//
// ЧТО МЕНЯЕТСЯ — скидка СЧЁТА (скидка кассы): остаток скидки на строках без своей скидки
// (ручная, группы, промокод, касса) и часть кассы, которую «Скидка» до оплаты положила на строки
// по ставкам сверх ставки (ревью R3). Новая R′ — процент от суммы к оплате без скидки кассы (та
// же база, что у «Скидки» до оплаты, ревью R12) или сумма, не больше места на строках; 0 — без
// скидки; та же скидка, введённая процентом с округлением или суммой с копейками, денег не
// двигает (ревью R2). Ложится, как у «Скидки» до оплаты: на строки без своей скидки и сверх
// ставки — пропорционально месту. Скидки строк — пакет и сами ставки по услугам («Сотрудники:
// консультация 100 %») — не трогаются; окно это говорит. Скидка после
// продажи (уступка деньгами, post_sale_discount) ложится снова в той же доле от новой суммы,
// как у замены услуги: доля денег после неё (отчёты: POST_SALE_KEEP_SQL) не меняется. Счёт
// запоминает ручную часть «как её дали» (manual_discount / manual_base — правка строк потом
// пересчитает её в той же доле), долю скидки, уменьшающую долю врача (doctor_discount_share),
// и след в discount_note: «Касса после оплаты: <причина> — было X, стало Y». Скидка ниже пола
// группы пациента — явный выбор кассы: счёт помечается «Без скидки» (discount_source 'none'),
// иначе правка строк вернула бы пол группы молча.
//
// «СКИДКА УМЕНЬШАЕТ ДОЛЮ ВРАЧА». Не передан — доля прежняя. Передан: скидку подняли —
// добавленная часть идёт с ним, прежняя — со своей (средняя по суммам, как у скидки кассы до
// оплаты); снизили — с ним идёт вся оставшаяся скидка.
//
// ДЕНЬГИ — как у «Заменить услугу». Новая сумма T против оплаченного P:
//   T < P — разница возвращается сразу (refundOverpaid, пометка REFUND#<платёж> DISC#<счёт> —
//           «Возвраты и отмены» называют её «Изменение скидки»): каждый платёж своим способом
//           или вся разница на баланс пациента — выбирает кассир каждый раз (Q3); оплата
//           подарочной картой — всегда на ту же карту; кэшбэк откатывается в той же доле;
//   T > P — «К доплате T − P»: счёт частично оплачен (долг — остаётся долгом); счёт без денег,
//           закрытый на 0 скидкой 100 %, снова «Не оплачен», и его неначатые услуги снова ждут
//           кассу (settleZeroTotal) — начатая и сделанная работа остаётся;
//   счёт стал оплаченным — кэшбэк по обычному правилу (один раз за жизнь счёта).
// Доля врача и вознаграждение — формулы отчётов, и возврат разницы для них — СКИДКА, а не
// возврат (reports.js DISC_REFUND_SQL, ревью R1/R11): 100 % после оплаты платит врачу как 100 %
// до оплаты, доля не зависит от истории; вознаграждение — от полной цены.
//
// ОТКАЗ: счёт плательщику, депозит и продажа карты, счёт госпитализации (скидку там дают при
// выписке), отменённый, чужого здания, закрытый месяц «Оплаты врачей» (как у замены услуги),
// неоплаченный счёт без единого платежа — его скидку даёт «Скидка» окна оплаты (ревью R7);
// счёт изменился, пока окно было открыто (expect_total_before / expect_paid_before, ревью R10).
// КТО (Q4): «Кассир может давать скидку» (cashier.discount) и денежная роль — кассир или
// администратор: двигаются деньги, как у замены. Журнал счёта — 'discount_change'.
const DISCOUNT_CHANGE_REASON = 'Изменение скидки — возврат разницы';

function requireDiscountChangeRight(db, user) {
  requireCashierDiscount(db, user);
  if (!hasAnyRole(user, PAYMENT_ROLES)) {
    throw new RpcError('Изменение скидки двигает деньги (возврат разницы или доплата) — его делает касса: кассир или администратор.', 403);
  }
}

function discountChangeRefusal(db, inv) {
  if (inv.status === 'void' || inv.status === 'refunded') return 'Счёт отменён — менять в нём нечего.';
  if (inv.payer_id != null) return 'Счёт выставлен плательщику (страховой или организации) — его строки у кассы не правят.';
  { const r = moneyDocRefusal(db, inv); if (r) return r; }
  if (!inv.visit_id || inv.admission_id) return 'Это счёт госпитализации — скидку на него дают при выписке.';
  return null;
}

// «20% (40 000 сум)» — скидка словами следа и журнала (discount-note.js на экране переводит).
function discountWords(pct, sum) {
  return String(Math.round(Number(pct) * 100) / 100).replace('.', ',') + '% (' + moneyWords(sum) + ' сум)';
}

// Изменение целиком, внутри транзакции вызывающего. `dryRun` — предпросмотр (транзакция
// откатывается, ключ повтора не пишется); без значения скидки — только нынешнее состояние
// (окно открывается с ним), причина в предпросмотре не обязательна.
function discountChangeTx(db, args, user, { rpc, dryRun = false }) {
  const a = args || {};
  const invoiceId = a.invoice_id;
  if (!isPositiveInt(invoiceId)) throw new RpcError('Счёт указан неверно.', 400);
  const stateOnly = dryRun && (a.value === undefined || a.value === null || a.value === '');
  let mode = null;
  let value = null;
  if (!stateOnly) {
    value = Number(a.value);
    if (!(typeof a.value === 'number' && Number.isFinite(value) && value >= 0)) throw new RpcError('Скидка — число не меньше нуля.', 400);
    mode = a.mode === 'abs' ? 'abs' : a.mode === 'pct' ? 'pct' : null;
    if (!mode) throw new RpcError('Укажите скидку процентом или суммой.', 400);
    if (mode === 'pct' && value > 100) throw new RpcError('Скидка в процентах — не больше 100.', 400);
  }
  const reason = typeof a.reason === 'string' ? a.reason.trim() : '';
  if (!dryRun && !reason) throw new RpcError('Укажите причину скидки.', 400);
  if (reason.length > CASHIER_DISCOUNT_REASON_MAX) throw new RpcError('Причина скидки — не длиннее 200 знаков.', 400);
  const rr = a.reduces_doctor_share;
  const reduces = rr === true || rr === 1 ? 1 : rr === false || rr === 0 ? 0 : null;
  const toBalance = !!(a.to_balance === true || a.to_balance === 1);
  const cardFallback = a.card_fallback === 'cash' || a.card_fallback === 'balance' ? a.card_fallback : (toBalance ? 'balance' : undefined);

  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv) throw new RpcError('Счёт не найден.', 400);
  assertOwnBuilding(db, inv, 'Счёт');
  { const r = discountChangeRefusal(db, inv); if (r) throw new RpcError(r, 400); }
  // Ревью R7 — неоплаченный счёт без единого платежа: скидку до оплаты даёт «Скидка» окна оплаты
  // (cashier_invoice_discount). Долг (пациент ушёл), счёт на 0 со скидкой 100 % и счёт, по которому
  // уже были платежи, — здесь.
  if (inv.status === 'unpaid' && !((Number(inv.paid_amount) || 0) > 0)
      && !db.prepare('SELECT 1 FROM payments WHERE invoice_id = ? LIMIT 1').get(inv.id)) {
    throw new RpcError('По счёту ещё не принято денег — скидку до оплаты даёт «Скидка» в окне оплаты.', 409);
  }
  assertVisitMonthOpen(db, inv.visit_id);

  // 1. Нынешняя скидка кассы и её база.
  // Ревью R3 — скидка кассы — это остаток скидки на строках без своей скидки И часть, которую
  // «Скидка» до оплаты положила на строки по ставкам сверх ставки (deskPartOf: скидка строки минус
  // ставка × сумма). «Скидки строк», которые здесь не меняются, — пакет и сами ставки.
  // Ревью R12 — процент — от той же базы, что у «Скидки» до оплаты: от суммы к оплате без скидки
  // кассы (сумма строк минус скидки строк). 20 % до оплаты — 20 % и здесь.
  const subtotal = round2(Number(inv.subtotal) || 0);
  const ownAll = invoiceOwnDiscount(db, inv.id);   // все скидки строк, вместе с частью кассы на ставках
  const base = invoiceRestBase(db, inv.id);        // строки без своей скидки
  const group = patientGroupDiscount(db, inv.patient_id);
  const rateShare = rateReducesOf(db, inv, group);
  const rated = db.prepare(`SELECT id, total, discount_amount, discount_rate, discount_doctor_share FROM invoice_items
                             WHERE invoice_id = ? AND discount_rate IS NOT NULL AND discount_amount > 0 ORDER BY id`).all(inv.id)
    .map((r) => {
      const total = Math.max(0, Number(r.total) || 0);
      const byRate = round2(Math.min(total, total * Number(r.discount_rate) / 100));
      return { ...r, byRate, desk: Math.max(0, round2(Number(r.discount_amount) - byRate)), room: Math.max(0, round2(total - byRate)) };
    });
  const deskOnLines = round2(rated.reduce((s, r) => s + r.desk, 0));
  const lineOwned = round2(ownAll - deskOnLines);   // пакет и ставки — не меняются
  const ratedRoom = round2(rated.reduce((s, r) => s + r.room, 0));
  const room = round2(base + ratedRoom);           // куда скидка кассы может лечь
  const oldPostSale = round2(Number(inv.post_sale_discount) || 0);
  const oldTotal = round2(Number(inv.total_amount) || 0);
  const P = round2(Number(inv.paid_amount) || 0);
  const Rrest = Math.max(round2((Number(inv.discount_amount) || 0) - oldPostSale - ownAll), 0);
  const R = round2(Rrest + deskOnLines);
  const basis = round2(subtotal - lineOwned);       // сумма к оплате без скидки кассы
  const oldShare = inv.doctor_discount_share == null || !Number.isFinite(Number(inv.doctor_discount_share))
    ? 1 : Math.min(1, Math.max(0, Number(inv.doctor_discount_share)));
  if (!(room > 0) || !(basis > 0)) throw new RpcError('Скидке счёта класть не на что: у всех строк своя скидка (пакет или ставка по услуге) — её здесь не меняют.', 409);
  const pctOf = (sum) => round2(sum * 100 / basis);
  const state = {
    basis, base, room, line_discounts: lineOwned, discount_before: R, pct_before: pctOf(R), share_before: oldShare,
    post_sale_before: oldPostSale, total_before: oldTotal, paid_before: P,
  };
  // Ревью R10 — окно считало по старому счёту (второй кассир успел его изменить): сохранение
  // несёт сумму и оплаченное из предпросмотра; не сходятся — отказ, деньги не двигаются.
  const expect = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const eT = expect(a.expect_total_before);
  const eP = expect(a.expect_paid_before);
  if (!dryRun && ((eT !== null && !(Math.abs(eT - oldTotal) < 0.005)) || (eP !== null && !(Math.abs(eP - P) < 0.005)))) {
    const e = new RpcError('Счёт изменился, пока окно было открыто — проверьте сумму ещё раз.', 409);
    e.code = 'invoice_changed';
    throw e;
  }

  // 2. Новая скидка и доля врача. Ревью R2 — та же скидка, введённая процентом (окно показывает
  // его с двумя знаками) или суммой с копейками, — это прежняя сумма: деньги не двигаются.
  let want = R;
  if (!stateOnly) {
    if (mode === 'pct') want = Math.abs(value - pctOf(R)) < 0.005 ? R : round2(basis * value / 100);
    else want = Math.abs(value - R) < 0.5 ? R : round2(value);
  }
  const Rn = round2(Math.min(want, room));
  const clamped = !stateOnly && want > room + 0.005;
  let share = reduces === null ? oldShare
    : Rn > R + 0.005 ? (R * oldShare + (Rn - R) * reduces) / Rn
      : reduces;
  share = Math.round(Math.min(1, Math.max(0, share)) * 1e6) / 1e6;
  if (stateOnly || (Math.abs(Rn - R) < 0.005 && Math.abs(share - oldShare) < 1e-6)) {
    return { changed: false, invoice: inv, mode, value, ...state, discount_after: R, pct_after: pctOf(R), share_after: oldShare,
      post_sale_after: oldPostSale, total_after: oldTotal, refunded: 0, due: 0, refund_plan: [], to_balance: false, clamped };
  }
  // Раскладка — как у «Скидки» до оплаты: на строки без своей скидки и на строки по ставкам
  // пропорционально месту на них; на строке по ставке — ставка плюс её часть кассы.
  const toRest = ratedRoom > 0 ? round2(Rn * base / room) : Rn;
  let left = round2(Rn - toRest);
  const roomy = rated.filter((r) => r.room > 0);
  const updRated = db.prepare('UPDATE invoice_items SET discount_amount = ?, discount_doctor_share = ? WHERE id = ?');
  roomy.forEach((r, i) => {
    const part = round2(Math.max(0, Math.min(i === roomy.length - 1 ? left : round2((Rn - toRest) * r.room / ratedRoom), r.room, left)));
    left = round2(left - part);
    const nd = round2(r.byRate + part);
    if (Math.abs(nd - Number(r.discount_amount)) < 0.005 && Math.abs(share - oldShare) < 1e-6) return;
    updRated.run(nd, nd > 0 ? Math.min(1, Math.max(0, (r.byRate * rateShare + part * share) / nd)) : r.discount_doctor_share, r.id);
  });
  const restNew = round2(toRest + left);   // хвост округления — на строки без своей скидки
  const own = invoiceOwnDiscount(db, inv.id);
  // Пол группы пациента (как в repriceUnpaidInvoice): касса явно поставила меньше — «Без скидки».
  const catPct = floorApplies(inv) ? patientCategoryDiscount(db, inv.patient_id) : 0;
  const floor = round2(invoiceFloorBase(db, inv.id) * catPct / 100);
  const source = catPct > 0 && restNew < floor - 0.005 ? 'none' : (inv.discount_source ?? null);

  // 3. Сумма счёта: скидки строк + новая скидка счёта, потом скидка после продажи в той же доле.
  const discNoPs = Math.min(round2(own + restNew), subtotal);
  const preTotal = round2(subtotal - discNoPs);
  const oldPreTotal = round2(oldTotal + oldPostSale);
  const ps = oldPostSale > 0 && oldPreTotal > 0 ? round2(Math.min(oldPostSale * preTotal / oldPreTotal, preTotal)) : 0;
  const discount = round2(discNoPs + ps);
  const T = round2(subtotal - discount);
  const shareNote = share <= 0 ? ' (доля врача — от цены до скидки)' : share < 1 ? ' (доля врача — частично от цены до скидки)' : '';
  const wasW = discountWords(pctOf(R), R);
  const nowW = discountWords(pctOf(Rn), Rn);
  const piece = `Касса после оплаты: ${reason || '—'} — было ${wasW}, стало ${nowW}${shareNote}`;
  const prevNote = inv.discount_note || (R > 0 && floorApplies(inv) ? groupNote(patientGroupDiscount(db, inv.patient_id)) : null);
  // След не длиннее 500 знаков: уходят самые старые части, новая остаётся целой.
  const parts = [prevNote, piece].filter(Boolean).join('; ').split('; ');
  while (parts.length > 1 && parts.join('; ').length > 500) parts.shift();
  const note = parts.join('; ').slice(0, 500);
  db.prepare(`UPDATE invoices SET discount_amount = ?, total_amount = ?, post_sale_discount = ?, manual_discount = ?, manual_base = ?,
                     doctor_discount_share = ?, discount_source = ?, discount_note = ? WHERE id = ?`)
    .run(discount, T, ps, restNew, base, share, source, note, inv.id);   // ручная часть «как её дали» — остаток на строках без своей скидки
  // Счёт без денег: сумма 0 — закрыт, услуги в очередь; был закрыт на 0, стал с суммой — снова
  // «Не оплачен», неначатые услуги снова ждут кассу (начатая работа остаётся). С деньгами — не трогает.
  settleZeroTotal(db, inv.id);

  // 4. Расчёт с заплаченным — как у «Заменить услугу».
  let refunded = 0;
  let due = 0;
  let plan = [];
  let anyBalance = false;
  if (T < P - 0.005) {
    ({ refunded, plan, anyBalance } = refundOverpaid(db, inv, {
      P, T, toBalance, cardFallback, reason: DISCOUNT_CHANGE_REASON + (reason ? ': ' + reason : ''), tag: 'DISC#' + inv.id,
    }, user));
    db.prepare("UPDATE invoices SET paid_amount = ?, status = 'paid', paid_at = COALESCE(paid_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')) WHERE id = ?").run(T, inv.id);
    adjustCashbackAfterRefund(db, db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id));   // кэшбэк — за новыми деньгами
  } else if (T > P + 0.005) {
    due = round2(T - P);
    db.prepare('UPDATE invoices SET status = ?, paid_at = NULL WHERE id = ?').run(invoiceStatusFor(T, P, inv.status), inv.id);
  } else if (P > 0) {
    db.prepare("UPDATE invoices SET status = 'paid', paid_at = COALESCE(paid_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')) WHERE id = ?").run(inv.id);
  }
  const final0 = db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
  if (final0.status === 'paid' && inv.status !== 'paid' && Number(final0.paid_amount) > 0) {
    creditCashbackOnPaid(db, final0, user);   // стал оплаченным — кэшбэк, один раз за жизнь счёта
  }
  // RELEASE_SELECT_V1 (3.25.0) — скидка не решает за кассира, что идёт в работу:
  // счёт стал оплаченным — в работу всё, как прежде; частично / долг — строки
  // остаются, как их отпустила касса (отпущенные — в работе, неотпущенные ждут).
  if (final0.status === 'paid') releaseWholeInvoice(db, inv.id);

  // 5. Журнал счёта.
  const final = db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
  lineAudit(db, {
    inv: final, number: inv.invoice_number, visitId: inv.visit_id, action: 'discount_change',
    fromStatus: inv.status, toStatus: final.status, amount: final.total_amount, refundAmount: refunded,
    notes: 'Скидка счёта изменена кассой: было ' + wasW + ', стало ' + nowW + shareNote
      + (refunded > 0 ? ' · возвращено ' + moneyWords(refunded) + ' (' + methodsWords(plan) + ')'
        : due > 0 ? ' · к доплате ' + moneyWords(due) : ' · сумма к оплате не изменилась'),
    reason: reason || null,
  }, user);

  const result = {
    changed: true, invoice: final, mode, value, ...state,
    discount_after: Rn, pct_after: pctOf(Rn), share_after: share, post_sale_after: ps, total_after: T,
    refunded, due, refund_plan: plan, to_balance: anyBalance, clamped,
  };
  return dryRun ? result : idemRemember(db, rpc, args, user, result);
}

/**
 * cashier_invoice_discount_change({ invoice_id, mode: 'pct'|'abs', value ≥ 0, reason,
 *   reduces_doctor_share?, to_balance?, card_fallback?, expect_total_before?, expect_paid_before?,
 *   idempotency_key? }) — изменить скидку
 * счёта после оплаты (или скидку 100 %) с расчётом денег (см. шапку блока).
 */
export function cashierInvoiceDiscountChange(db, args, user) {
  const rpc = 'cashier_invoice_discount_change';
  requireDiscountChangeRight(db, user);
  { const seen = idemReplay(db, rpc, args); if (seen) return seen; }
  const run = db.transaction(() => discountChangeTx(db, args, user, { rpc }));
  // IMMEDIATE — как у всех возвратов: баланс и карта читаются и меняются под одной блокировкой.
  return run.immediate();
}

/**
 * cashier_invoice_discount_change_quote(те же аргументы) — предпросмотр для окна: та же
 * операция в транзакции, которая откатывается, — разойтись с тем, что сделает касса, он не
 * может. Без value — нынешняя скидка счёта (base, discount_before, pct_before, share_before …).
 */
export function cashierInvoiceDiscountChangeQuote(db, args, user) {
  requireDiscountChangeRight(db, user);
  try {
    db.transaction(() => { throw new SwapPreview(discountChangeTx(db, args, user, { rpc: 'cashier_invoice_discount_change_quote', dryRun: true })); })();
  } catch (e) {
    if (e instanceof SwapPreview) return { ...e.result, preview: true };
    throw e;
  }
  return null;
}
