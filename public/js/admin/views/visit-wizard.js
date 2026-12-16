// Visit wizard — VISIT_WIZARD_LOCAL_V1 — the full-screen «Добавить услугу к
// визиту» flow from production easymed (service-picker-modal.js / BOOK_WIZARD_V1),
// rebuilt lean on the local /api. Four steps:
//   ① Услуги и пациент — service catalog with search + category chips, СМЕТА rail
//   ② Направление      — дата/время, врач, тип визита, источник направления
//   ③ Кто платит       — самооплата или плательщик (payers)
//   ④ Подтверждение    — summary; creates visit + visit_services (+ invoice)
//
// On confirm: inserts the visit, one visit_services row per line, then (opt-in
// checkbox, default on) raises the invoice via create_invoice_for_visit so the
// visit lands in the cashier's «Приём оплат» immediately. If a payer other than
// самооплата is chosen it is saved to patients.payer_id (the local schema has
// no per-invoice payer column — the patient card's «Страховка» tile reads the
// same field, so the two stay coherent).
//
// Local notes: service categories are derived (is_lab + name heuristics) since
// services has no category column.
//
// WIZ_TEMPLATES_LOCAL_V1 — «Выбрать шаблон» / «Сохранить как шаблон» ARE ported.
// The note that used to sit here said they were not, "no templates table
// locally" — which stopped being true at migration 027, where service_templates
// was created. Nobody revisited the note, so the patient card's «Добавить
// услуги» went without templates while the Калькулятор had them.

import { supabase } from '../../supabase.js';
// REFERRAL_SOURCE_CODE_V1 — подпись партнёра одна на все экраны регистратора.
import { referralSourceLabel } from '../../shared/referral-label.js?v=rl1';
import { searchableSelect } from './searchable-select.js?v=ss2';   // SEARCHABLE_SELECT_V1
import { CAT_ORDER, categoryOf } from '../../shared/service-categories.js';   // SERVICE_CATALOG_FILTER_V1
import { h, Icon, clear, toast, Avatar, initials, avColor, field, fmtDate, fmtDateTime } from '../ui.js';
import { tr, trf, monthName } from '../i18n.js';   // I18N_COVERAGE_V1 — перевод СНАЧАЛА, подстановка ПОТОМ
import { listTemplates, createTemplate, retireTemplate, resolveTemplate, templateSize, packageSplit, packageValidOn, cartPackage, packageDiscount } from './service-templates.js?v=tpl1';   // WIZ_TEMPLATES_LOCAL_V1; PACKAGES_V1
import { packageTermsText } from './template-picker-modal.js?v=tpl1';   // PACKAGES_V1 — «скидка 20 % · до 30.09.2026»
import { doctorPoolFor, performerCandidates, soleCandidate, ROUTE_SELECT } from './doctor-pool.js?v=dp1';   // DOCTOR_POOL_V1 · DIAG_ROUTE_V1 (D1) — исполнитель у каждой услуги кабинета
import { performerRequired, assignedTo } from './doctor-pool.js?v=dp1';
import { goesToCabinet } from '../../shared/service-route.js';   // LAB_NO_DOCTOR_V1 — выбор исполнителя по желанию только у услуги кабинета   // LAB_NO_DOCTOR_V1 — анализ в «Консультациях» без врача «Далее» не держит
import { isOn } from '../../shared/flags.js';   // DIAG_ROUTE_V1 (ревью S4 H-1) — флаг is_doctor из базы: 1/«1»/true
import { tierLabel, tierApplies } from '../visit-tier-logic.js';   // VISIT_TIER_PRICING_V1
import { ownPriceFromRates, serviceLinePrice } from '../../shared/own-price-rule.js';   // OWN_PRICE_REPEAT_V1 — одно правило с сервером
// DISCOUNT_RULES_V1 — какие скидки подходят этому пациенту сегодня и на что
// они действуют; одно правило на оба мастера.
import { eligibleDiscounts, discountValue, discountOptionParts, localYmd, isStoredValueCard, cardRemaining, serviceScope } from '../discount-rules.js';
import { groupOf, discountChoiceOptions, keepChoice, choiceArgs, choiceFloorPct, choiceReason, choiceToSend, groupHint } from '../discount-choice.js';   // DISCOUNT_V2 — одна скидка на выбор; choiceToSend — ревью S1 L-3; groupHint — DISCOUNT_HINT_TRUE_V1
import { ratedOutcome, hasRates, lineDiscountPct, promoRateSource, promoRatesApply } from '../discount-rates.js';   // DISCOUNT_RATES_V1 — скидка по ставкам услуг, как посчитает счёт
import { splitCompanies, toggleCompanyId } from './payer-choice.js?v=pc1';   // PAYER_COMPANY_IN_ESTIMATE_V1
// WIZARD_ONE_ENGINE_V1 — общий клиент слотов и записи. Один вопрос «когда врач
// свободен» на весь продукт: его задаёт серверу этот клиент, а считает
// server/services/rpc/slot-engine.js. ?v как у остальных импортёров модуля.
import { primeSlotDays, slotDayCached, freeStartMinutes, loadSlotDay, hhmmToMin, startFitsDay,
         askEmergencyReason, bookErrorText, forgetSlots } from './service-picker-modal.js?v=ownrep4';   // SLOT_PACK_V1 — startFitsDay
import { surgeryBedRefusal } from './visit-line-row.js';   // LIVE_AUDIT_FIX_V1 (A5) — хирургия без койки: отказ до визита
import { loadVisitOrders, orderedMatch, orderedLabel, precheckOrders, withRepeatReason } from './dup-order-check.js';   // DUP_STOP_V1 — уже назначено в визите дня
import { hasActorRole, canWriteServiceTemplates, VISIT_LINE_ROLES, canAddVisitLines, canNameVisitSource, PATIENT_PAYER_ROLES } from '../permissions.js';   // INVOICE_ROLE_HONEST_V1 · LIVE_AUDIT_FIX_V1 — шаблоны сметы
import { canSpendStoredValue, loadPatientWallet, payFromStoredValue, walletAvailable, walletKeptText } from '../stored-value-pay.js';   // DEPOSIT_WALLET_V1, CASHBACK_LIMIT_V1
// CRM_LINKS_V1 — и чтение «что ждёт пациента в этот день», и правило закрытия
// строк живут в одном модуле на все окна: копии этого кода уже разъезжались.
// CRM_REAL_BOOKING_V1 (2026-09-21) — закрытия строк здесь больше нет: приход
// доказывает событие (отметка, платёж, начатая работа), и видит его сервер.
import { pendingCrmLines } from '../crm-lines.js';
import { crmLineBadge, crmBookedBadge } from './crm-smeta-badge.js';   // CRM_SMETA_BADGE_V1 — «из заявки» заметно в смете
import { isDeskNow } from './wizard-desk.js';   // CRM_LINK_ALL_V1 (R3) — «сейчас» у стойки: одно правило с сервером
import { loadTodayBooking, bookedStatusLabel, isBookedTwin, localSlot, setLinePerformer } from './booked-rows.js';   // CRM_LINK_ALL_V1 (R7a) — строки «из записи»; localSlot — DOCTOR_REFERRAL_DESK_V1
import { loadPatientBookings, bookedJoinFor, joinExtensionNote } from './booked-rows.js';   // JOIN_EXTENDS_BOOKING_V1 (ревью M5) — joinExtensionNote   // BOOKED_JOIN_V1 — услуга к записанному врачу — в его запись
import { loadDoctorOrders, orderKind, orderStateText, bonusText, orderVsIds, dismissRecommendation } from '../doctor-orders.js';   // DOCTOR_REFERRAL_DESK_V1 — «Направления врача»
// CRM_REAL_BOOKING_V1 — ответ ensure_visit читается ОДНИМ кодом на три двери:
// у него три исхода, и визит есть во всех трёх (см. ensure-visit-answer.js).
import { readEnsureVisit } from '../ensure-visit-answer.js';
import { printableSheet } from './doc-settings.js?v=noqr1';   // WIZ_INVOICE_PRINT_V1 — тот же брендированный бланк «Счёт» (Настройки → Документы); ?v как у всех импортёров
import { printInvoiceSheetById } from './receipt-print.js?v=rp1';   // V3120_FIX — лист на каждый счёт, из серверных строк
import { actSheet, isDmsPayer } from './payer-act.js?v=act1';   // REFERRAL_BILL_V1 — акт плательщика одной сборкой с кассой
import { policiesOfPayer, policyMissing, coverageOf, policyOff, policyLineOff, defaultPolicyId, payerCardPatch } from '../../shared/payer-policy-rule.js';   // INSURANCE_POLICY_V1 — скидка по программе: одно правило с сервером
import { payerPolicyField } from './payer-policy-field.js';   // INSURANCE_POLICY_V1
import { nearestFree, noFreeText, nearestButtonText, manyDaysWarning } from './pick-day.js';   // PICK_DAY_V1 — нет времени сегодня — день выбирает регистратор
import { isAppended, invoiceAppendNote } from '../invoice-append.js';   // INVOICE_APPEND_V1 — «Добавлено в счёт № …»
import { guardedKind, askDropReason, wishUndated } from './booked-drop.js';   // WAIT_REG_V1 — строку записи не убирают молча; ревью L3 — желание без даты
import { coveredByHigherModal } from './modal-stack.js';   // WAIT_REG_V1 (ревью M1) — Escape окна поверх мастера мастер не закрывает
import { isConsultPick, lineIdentity } from './visit-line-row.js';   // WAIT_REG_V1 (ревью H2) — консультация по виду приёма строкой сметы


function fmtPrice(n) {
    const v = Math.round(Number(n) || 0);
    const sign = v < 0 ? '-' : '';
    return sign + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
function fmtRuDateTime(iso) {
    // I18N_COVERAGE_V1 — единый локале-зависимый формат из ui.js вместо русской сборки, которую tr() не найдёт
    return fmtDateTime(iso);
}

// Local services have no category column — derive one (is_lab is authoritative
// for the lab; the rest is a name heuristic, good enough for catalog filtering).
// SERVICE_CATALOG_FILTER_V1 — раскладка по разделам переехала в
// shared/service-categories.js: тот же каталог показывает и добавление услуг
// госпитализации, и держать два набора правил значило бы, что одна услуга
// попадает в разные разделы на двух экранах.
// CATALOG_PAGE_V1 — сколько строк каталога рисуем за раз (и добавляем по кнопке).
const PAGE_SIZE = 50;
// REFERRAL_TWO_STEP_V1 — пункт для источников, у которых категория не заполнена:
// без него выбрать их было бы негде. Значение служит ключом «корзины», а не
// категорией — в базу оно не попадает.
const REF_UNCAT = '—  без категории';
// DOCTOR_REFERRAL_DESK_V1 — пометки строк сметы «от врача» и «рекомендация врача» — той же
// формы, что «из записи».
const ORDER_CHIP_CSS = { flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12.5px', fontWeight: 700,
    color: 'var(--info-700, #1d4ed8)', background: 'var(--info-50, #eef4ff)', borderRadius: '999px', padding: '1px 7px', whiteSpace: 'nowrap' };
// REFERRAL_CATEGORY_RATES_V1 (мигр. 120) — категория приходит из СПРАВОЧНИКА
// по ссылке category_id, а не из свободного текста в `category`. Текст
// выбирали потому, что мастер группирует источники по этой строке и список
// подсказок казался достаточным; с тех пор на категории появилась ставка
// вознаграждения, и три написания одного названия стали значить не три группы
// в списке, а деньги, которых партнёр не получил. Ключом «корзины» здесь
// по-прежнему служит НАЗВАНИЕ — так его и показывают в списке.
// Ключ «корзины» — ID категории, а не её название: два справочника с одним
// написанием слились бы в одну группу, а переименование категории потеряло бы
// уже выбранное направление. Пустая строка означает «без категории».
const refCatOf = (s) => (s && s.category_id != null ? String(s.category_id) : '');

// REPORTS_V2 → REFERRAL_LINE_V1 · DOCTOR_REFERRAL_DESK_V1 (ревью полировки 3.21.0, L-1) —
// «Направить на услуги» из кабинета врача (DOCTOR_REFER_WIZARD_V1) НЕ ставит врача «Кто
// направил» ВИЗИТА. До 3.21.0 мастер подставлял его внутренний источник (presetReferrer) и слал
// его в ensure_visit: на новый день визит его сохранял, и врач получал процент со ВСЕХ строк
// визита — и со своей услуги, и с услуг, которые стойка добавила позже (проба RF1f: 26 000
// вместо 8 000). Правило владельца — врач получает бонус за услугу, которую направил: источник
// ложится в каждую новую СТРОКУ направления (lineReferralSource ниже; врачу его ставит сервер
// сам — domain/line-referral.js lineReferralStamp). Направившего всего визита выбирает только
// стойка («Кто направил» шага «Направление»); от врача сервер его не читает (ensure_visit).
const refSourcesIn = (sources, cat) => (sources || []).filter(s => (cat === REF_UNCAT ? !refCatOf(s) : refCatOf(s) === cat));

// INVOICE_ROLE_HONEST_V1 (2026-09-16) — ЗЕРКАЛО CREATE_INVOICE_ROLES
// (server/services/rpc/billing.js): счёт выставляют администратор,
// регистратура и касса. До 29.09 правило было «врач направляет на услуги, но
// счёта не выставляет» — ОТМЕНЕНО решением владельца (REFERRAL_BILL_V1 ниже).
//
// Мастер об этом правиле молчал: галочка «Сразу выставить счёт» стояла у всех,
// врач нажимал «Сформировать счёт» и получал английский отказ сервера «Your
// role is not allowed…» — как будто что-то сломалось. Теперь у роли без права
// галочки нет, кнопка называется «Записать услуги», а внизу написано, кто
// выставит счёт. Услуги при этом записываются как и раньше — касса выставляет
// по ним счёт из визита.
//
// REFERRAL_BILL_V1 (2026-09-29) — РЕШЕНИЕ ВЛАДЕЛЬЦА: НАПРАВЛЕНИЕ ВРАЧА САМО
// ВЫСТАВЛЯЕТ СЧЁТ. Владелец: «While we are seeing the patient as a doctor and
// refer to another service or a doctor we cannot see them in the cashier's
// window. Which means flow is broken.» Обещание «Счёт выставит касса» касса
// выполнить не могла: «Приём оплат» строится из одних счетов, и визит со
// строками без счёта ей не виден. Теперь врач (и главный врач) выставляет
// неоплаченный счёт сразу — зеркало DOCTOR_INVOICE_ROLES сервера ниже. Врач
// без денежной роли (INVOICE_ROLES) выставляет только сам счёт: «Кто платит»
// ему не показывается, ручной скидки и промокода у него нет (в счёт уходит
// discount_amount: 0 — скидку группы и пакета сервер даст сам), строки
// плательщика он не выставляет. Всё, что у врача осталось без счёта (галочка
// снята, отказ, строки плательщика), касса видит в «Приём оплат» →
// «Ждут счёта» (cashier_unbilled) — туда и отправляет тост. Роль без права
// (её сейчас нет: мастер открывают администратор, регистратура и врач)
// по-прежнему видит внизу, кто выставит счёт.
const INVOICE_ROLES = ['admin', 'registrar', 'cashier'];
// REFERRAL_BILL_V1 — ЗЕРКАЛО DOCTOR_INVOICE_ROLES (billing.js).
const DOCTOR_INVOICE_ROLES = ['doctor', 'head_doctor'];

// LIVE_AUDIT_FIX_V1 — ЗЕРКАЛО visit_services.insert (server/db/schema-registry.js).
// Мастер пишет строки услуг через /api/db, а их вставку сервер даёт только этим
// ролям. Медсестра и колл-центр проходили ensure_visit (он им открыт), получали
// пустой визит и затем «not allowed» на первой строке; касса и лаборатория
// упирались уже в ensure_visit. Поэтому «Добавить услуги» видят только эти роли,
// а мастер, открытый кем-то ещё, отказывает сразу — до первой записи в базу.
// FINAL_ROLES_SYNC_FIX_V1 — список один на оба мастера: permissions.js.
export { VISIT_LINE_ROLES, canAddVisitLines };
// INSURANCE_POLICY_V1 — список ролей один на мастер и окно записи календаря: permissions.js.
export { PATIENT_PAYER_ROLES };

function currentUserId() {
    try { return (window.easymed && window.easymed.state && window.easymed.state.user && window.easymed.state.user.id) || null; }
    catch (e) { return null; }
}

// patient: { id, full_name, mrn, phone } — the wizard is always launched for a
// known patient (from the patient card). onSaved runs after a successful create.
export async function openVisitWizard(onSaved, patient, opts = {}) {
    if (!patient || !patient.id) { toast('Сначала выберите пациента.', 'fail'); return; }
    if (!canAddVisitLines()) { toast(tr('Услуги в визит добавляют регистратура, врач или администратор.'), 'fail'); return; }
    // REFERRAL_BILL_V1 — денежная роль (администратор, регистратура, касса)
    // выставляет счёт со скидкой и плательщику; врач — только сам счёт
    // (doctorBill: без ручной скидки, без плательщика, без печати счёта у себя).
    const moneyRole = hasActorRole(INVOICE_ROLES);   // INVOICE_ROLE_HONEST_V1
    const canInvoice = moneyRole || hasActorRole(DOCTOR_INVOICE_ROLES);   // REFERRAL_BILL_V1
    const doctorBill = canInvoice && !moneyRole;   // REFERRAL_BILL_V1
    // LIVE_AUDIT_FIX_V1 — выбор плательщика куда-то должен лечь: в счёт
    // контрагента (создаёт тот, кто выставляет счета) или в карту пациента
    // (регистратура, администратор). У врача не ложился никуда — ряд «Кто
    // платит» ему не показывается, плательщика укажет регистратура или касса.
    // REFERRAL_BILL_V1 — от денежной роли, а не от canInvoice: счёт врач теперь
    // выставляет, но плательщику — нет (сервер откажет).
    const canPickPayer = moneyRole || hasActorRole(PATIENT_PAYER_ROLES);
    const canSavePatientPayer = hasActorRole(PATIENT_PAYER_ROLES);
    // DOCTOR_REFERRAL_DESK_V1 — мастер открыт из кабинета («Направить на услуги»): направляет врач.
    const referralMode = opts.referrerDoctorId != null && opts.referrerDoctorId !== '';
    // DOCTOR_RECOMMEND_V1 (2026-11-23) — кабинет врача: мастер только РЕКОМЕНДУЕТ. Владелец: «it
    // should show the services to recommend but should not generate invoice as doctors shouldn't,
    // as invoice is generated by registrars». Тот же каталог, поиск, разделы и шаблоны (одно окно
    // на одно дело — DOCTOR_REFER_WIZARD_V1), но «Рекомендовать» вместо «Добавить», без врача и
    // времени, без плательщика, скидок, итога и шагов; «Сохранить рекомендации» пишет
    // recommended_services. Визит и счёт заводит регистратура — у неё рекомендации стоят в смете
    // отмеченными (prefillFromDoctorOrders).
    const recommendMode = opts.recommend === true;
    // WAIT_REG_V1 (ревью, решение владельца) — «Оформить по записи» у записи календаря без услуги: врач записи.
    const bookingDoctorId = Number(opts.bookingDoctorId) > 0 ? Number(opts.bookingDoctorId) : null;
    /**
     * WAIT_REG_V1 (ревью H2) — КОНСУЛЬТАЦИЯ ПО ВИДУ ПРИЁМА СТРОКОЙ СМЕТЫ — та же форма, что у быстрой
     * регистрации (visit-line-row.js isConsultPick / lineIdentity): service_id у неё нет, есть
     * consultation_type_id и её врач. В счёт строка записи идёт номером строки визита.
     */
    function consultSvc({ consultationTypeId, doctorId = null, name = '', price = 0 }) {
        return { id: 'c|' + (doctorId || '') + '|' + Number(consultationTypeId), __consult: true,
            consultation_type_id: Number(consultationTypeId), __consultDoctorId: doctorId ? Number(doctorId) : null,
            name: name || '', price: Number(price) || 0, requires_doctor: 1, duration_minutes: 30 };
    }

    const wiz = {
        step: 1,
        tiers: {},           // VISIT_TIER_PRICING_V1 — service_id → quote for this patient
        services: [],        // catalog
        // CATALOG_DIAG_V4 — null until the catalog load finishes; a string means
        // it failed and the empty state must say so rather than claim the
        // catalogue is empty.
        loadError: null,
        doctors: [],
        sources: [],
        refCats: [],   // REFERRAL_CAT_FROM_BOOK_V1 — справочник категорий, как он заведён в настройках
        payers: [],
        payersError: null,   // PAYER_LOAD_V2 — «не загрузились» ≠ «не заведены»
        cardPayerId: null,   // REFERRAL_BILL_V1 (дополнение 29.09) — плательщик в карте пациента (patients.payer_id)
        cart: [],            // [{ svc, qty }]
        dropBooked: [],      // CRM_LINK_ALL_V1 (R7a) — visit_service_id строк «из записи», которые убрали
        dropReasons: new Map(),   // WAIT_REG_V1 — visit_service_id убранной строки записи → причина (журнал визита)
        skipOrders: [],      // WAIT_REG_V1 — сегодняшние направления врача, убранные с причиной (строка остаётся в визите; referral_line_skip)
        dropCrm: [],         // WAIT_REG_V1 — строки заявки, убранные с причиной: сервер отпускает их ДО ensure_visit (crm_wish_release, ревью H1)
        doctorOrders: null,       // DOCTOR_REFERRAL_DESK_V1 — «Направления врача» пациента (patient_referral_orders)
        doctorOrderVsIds: null,   // DOCTOR_REFERRAL_DESK_V1 — их строки «из записи» второй раз не подставляются
        referralNote: '',         // DOCTOR_REFERRAL_DESK_V1 — «Рекомендация для регистратуры» (мастер направления врача)
        bookedTodaySvc: null, // CRM_LINK_ALL_V1 (ред. 2) — услуги, уже стоящие в визите записи на сегодня
        ordered: [],         // DUP_STOP_V1 — уже назначенное в визите дня (visit_dup_check): каталог и смета помечают
        orderedDay: null,    // DUP_STOP_V1 (ревью M1) — день этого визита ('YYYY-MM-DD'): мешает только строкам на него
        canRepeat: false,    // DUP_STOP_V1 — администратор и главный врач назначают повтор с причиной
        search: '',
        cat: 'Все',
        // CATALOG_PAGE_V1 — каталог бывает на 500+ услуг, и отрисовка всех строк
        // разом заметно тормозит шаг 1. Рисуем первые PAGE_SIZE, остальное — по
        // кнопке «Показать ещё». Сбрасывается при смене поиска/категории.
        limit: PAGE_SIZE,
        // REFERRAL_TICK_V1 — «пациент по направлению»: галочка в СМЕТЕ; по
        // умолчанию снята — шаг «Направление» пропускается целиком.
        hasReferral: false,
        // step 2
        when: defaultWhen(),
        doctorId: '',
        visitType: 'outpatient',
        sourceId: '',
        // REFERRAL_TWO_STEP_V1 — категория источника («Врач», «Клиника», …).
        // Только для выбора: в визит уходит sourceId, категория живёт на самом
        // источнике (referral_sources.category).
        sourceCat: '',
        notes: '',
        // PAYER_WHO_V1 — «Кто платит» = СТОРОНА, на которую пойдёт счёт:
        //   self — платит сам пациент (способ оплаты выберет касса при приёме);
        //   b2b  — платит организация по договору;
        //   dms  — платит страховая по полису.
        // Наличные/Карта/Эквайринг отсюда убраны: это способ оплаты, вопрос кассы,
        // а не регистратуры — он подтверждается в момент приёма денег.
        // Для b2b и dms включается шаг «Кто платит» (выбор контрагента).
        payerId: 'self',
        payersExpanded: false,   // PAYER_COMPANY_IN_ESTIMATE_V1 — раскрыт ли «Ещё N»
        payerPickerOpen: false,   // PAYER_COMPANY_IN_ESTIMATE_V1 — раскрыта ли сетка на шаге «Кто платит»
        payMethod: 'self',   // 'self' | 'b2b' | 'dms'
        // PAYER_TYPE_THEN_COMPANY_V1 — выбранный ТИП: 'self' либо ключ из
        // kindKey() (insurance / corporate / government). Компании показываются
        // под рядом типов; пока компания не выбрана, payerId остаётся 'self'.
        payKind: 'self',
        policyNo: (patient && patient.insurance_policy_number) || '',   // № полиса (ДМС)
        // INSURANCE_POLICY_V1 — программа плательщика («Страховые полисы» в настройках): её
        // процент покрытия — скидка плательщику на его услуги. policyId: '' — не выбрана,
        // NO_POLICY — «Без программы», иначе id строкой.
        policies: [],
        policiesError: null,
        cardPolicyId: null,
        policyId: '',
        // DISCOUNT_ABS_V1 — скидку задают ДВУМЯ способами: процентом от сметы или
        // суммой в сумах («минус 200 000»). Раньше был только процент, и круглую
        // скидку приходилось пересчитывать в проценты вручную — с ошибкой на
        // копейки и разной суммой при изменении сметы.
        //
        // Режим хранится отдельно от значений, а значения — по одному на режим:
        // переключение туда-обратно не затирает уже введённое число.
        // На сервер в любом случае уходит СУММА (create_invoice_for_visit
        // принимает discount_amount в сумах) — процент существует только здесь.
        discountMode: 'pct', // 'pct' | 'abs'
        discountPct: 0,      // «Скидка (лояльность), %»
        discountAbs: 0,      // «Скидка (лояльность), сум»
        promo: null,         // применённый patient_discounts: { name, percent, amount, service_ids }
        discountChoice: 'none',   // DISCOUNT_V2 — выбранная скидка: 'none' | 'group' | 'manual' | 'promo:<id>' (одна, без сложения)
        groupKnown: false,        // DISCOUNT_V2 (ревью S1 L-3) — группа пациента прочитана (есть она или нет)
        discountPicked: false,    // DISCOUNT_V2 (ревью S1 L-3) — скидку выбрал сам регистратор
        discounts: [],       // DISCOUNT_RULES_V1 — все действующие скидки клиники; подходящие отбираются на лету
        bookings: [],        // BOOKED_JOIN_V1 — записи пациента (врач, время) на 15 дней
        bookingsReady: Promise.resolve(),
        categoryId: null,    // категория пациента (для скидок «только для группы»)
        categoryName: '',    // CATEGORY_DISCOUNT_V1 — скидка группы подставляется в «лояльность» сама
        categoryPct: 0,
        promoOpen: false,    // PROMO_TICK_V1 — поле промокода раскрыто галочкой (редкий случай)
        // DEPOSIT_WALLET_V1 — баланс пациента и «Баланс: использовать».
        balance: 0,
        useBalance: false,
        // CARD_BALANCE_V1 — выбранная подарочная карта / сертификат: ею ПЛАТЯТ
        // после выставления счёта (не скидка).
        card: null,
        // step 4
        raiseInvoice: canInvoice,   // INVOICE_ROLE_HONEST_V1
        creating: false,
    };

    // REFERRAL_BILL_V1 (дополнение владельца 29.09) — «Leave for Касса». У
    // пациента в карте ДЕЙСТВУЮЩИЙ плательщик (patients.payer_id; выключенный —
    // уже не плательщик, как в Калькуляторе и на сервере) — врач без денежной
    // роли счёта не выставляет вовсе: строки ждут кассу в «Ждут счёта», и касса
    // выставит счёт нужному плательщику. Сервер держит то же правило сам
    // (billing.js visitHasCardPayer, 403). Список плательщиков не загрузился —
    // проверить нечем, и счёт тоже оставляем кассе.
    function cardPayerOnFile() {
        if (wiz.cardPayerId == null) return false;
        if (wiz.payersError) return true;
        return wiz.payers.some(p => String(p.id) === String(wiz.cardPayerId));
    }
    function leaveForCashier() { return doctorBill && cardPayerOnFile(); }

    // Страховка платит по полису (её выбор добавляет шаг с номером полиса);
    // любая другая организация — корпоратив, госпрограмма вроде ФМС — платит по
    // договору, полиса у неё нет. Пустой kind трактуем как страховую.
    // REFERRAL_BILL_V1 — isDmsPayer теперь из payer-act.js: то же правило
    // решает, «полис» или «договор» печатать в акте кассы.
    // (payersFor убран вместе с выбором компании в смете — шаг «Кто платит»
    //  фильтрует точнее, по конкретному типу: payersOfKind.)

    // PAYER_TYPE_THEN_COMPANY_V1 — «Кто платит» в два уровня: сначала ТИП
    // плательщика, под ним — компании этого типа.
    //
    // История: сначала здесь были три жёстких кнопки «Пациент / B2B / ДМС», а
    // компания выбиралась отдельным шагом — и типы не совпадали с тем, что
    // реально заведено (обе госкомпании клиники падали в «B2B», кнопка «ДМС»
    // вела в пустой список). Потом типы убрали совсем и показывали плоский
    // список компаний — при десятке плательщиков это стена одинаковых кнопок.
    // Теперь типы СТРОЯТСЯ ИЗ ДАННЫХ: показывается только тот тип, у которого
    // есть хотя бы одна компания, поэтому пустых веток не бывает по построению.

    // Нормализуем синонимы kind к трём каноническим типам.
    function kindKey(p) {
        const k = String(p && p.kind || '').toLowerCase();
        if (k === 'corporate' || k === 'b2b') return 'corporate';
        if (k === 'government' || k === 'state') return 'government';
        return 'insurance';   // insurance / dms / пусто
    }
    const KIND_ICON = { insurance: 'Receipt', corporate: 'Building', government: 'Building' };
    const KIND_SUB = {
        insurance:  'платит страховая — по полису',
        corporate:  'платит организация по договору',
        government: 'платит госпрограмма по договору',
    };

    // Типы, у которых есть хотя бы один активный плательщик, в порядке справочника.
    function payerKinds() {
        const seen = new Map();
        for (const p of wiz.payers) {
            const k = kindKey(p);
            if (!seen.has(k)) seen.set(k, { id: k, label: payerKindRu(p.kind), icon: KIND_ICON[k], sub: KIND_SUB[k] });
        }
        return [...seen.values()];
    }
    // Кнопки верхнего ряда: «Пациент» + существующие типы.
    function payTypeChoices() {
        return [
            // Иконка «Bank» в наборе отсутствует — Icon() рисовал бы пустой кружок.
            { id: 'self', label: 'Пациент', sub: 'платит сам — способ оплаты подтвердит касса', icon: 'User' },
            ...payerKinds(),
        ];
    }
    const payersOfKind = (k) => wiz.payers.filter(p => kindKey(p) === k);

    // SVC_DOCTORS_V1 — в выборе врача для строки сметы предлагаются ТОЛЬКО
    // врачи, назначенные на эту услугу (Сотрудники → «Услуги и ставки»,
    // users.service_rates: [{ service_id, ... }]).
    // DOCTOR_POOL_V1 — правило и его исключение вынесены в doctor-pool.js (там же
    // тесты). Коротко: предлагаем отмеченных исполнителей, а если услуга ТРЕБУЕТ
    // врача и ни одного не отмечено — всех врачей, иначе мастер встаёт в тупик
    // (выбрать некого, а строку без врача из сметы не убрать).
    function doctorsForService(svcId) {
        const svc = wiz.services.find(s => String(s.id) === String(svcId));
        return doctorPoolFor(wiz.doctors, svc || { id: svcId, requires_doctor: 0 });
    }

    // DOCTOR_OWN_PRICE_V1 — what this line will actually be billed at. MUST mirror
    // server/services/domain/pricing.js: the chosen doctor's own price when they
    // have one, otherwise the catalog price. The invoice is computed server-side
    // regardless, so if this drifts the patient is quoted one number at booking
    // and charged another at the till.
    // A stored price of 0 is a real free-of-charge price, so test for null/undefined
    // rather than falsiness.
    // OWN_PRICE_REPEAT_V1 — своя цена врача строки по её услуге или null.
    function lineOwnPrice(svc, doctorId) {
        if (!svc || !doctorId) return null;
        const doc = wiz.doctors.find(d => String(d.id) === String(doctorId));
        return doc ? ownPriceFromRates(doc.service_rates, svc.id) : null;
    }
    function linePrice(svc, doctorId, tierDay = null) {
        const cat = Number(svc && svc.price) || 0;
        // VISIT_TIER_PRICING_V1 — a second/repeat visit of this service for
        // THIS patient is priced by its tier, over the catalog.
        // OWN_PRICE_TIER_RATIO_V1 (владелец, 30.09; заменяет 3.14.0) — the
        // doctor's own price gets the same tier discount as the catalog:
        // own × (tier price ÷ catalog first-visit price), to 0.01 — the same
        // rule the till applies (pricing.js lineUnitPrice → serviceLinePrice).
        const tq = svc && wiz.tiers[tierKey(svc.id, tierDay)];
        return serviceLinePrice(lineOwnPrice(svc, doctorId), tierApplies(tq) ? Number(tq.price) : cat, cat);
    }
    // VISIT_TIER_PRICING_V1 — the tier depends on the DAY the line is planned
    // for (a visit today and a booking for tomorrow are one day apart), so the
    // quote is keyed by service AND day, and asked per day.
    const lineDay = (c) => String((c && c.when) || wiz.when || '').slice(0, 10) || null;
    const tierKey = (svcId, day) => String(svcId) + '@' + (day || '');
    // SERVICES_PACKAGES_V1 — строка пакета в его срок: цена услуги без скидки,
    // по которой считалась раскладка (её запишет сервер; ярус и своя цена
    // врача цену пакета не меняют). Вне срока строка уйдёт без пакета — по
    // обычной цене.
    const cartLinePrice = (c) => (c && c.package && c.package.full != null && c.package.price != null && packageValidOn(c.package, lineDay(c) || undefined)
        ? Number(c.package.full)
        : linePrice(c.svc, c.doctorId, lineDay(c)));
    const lineTier = (c) => { const q = c && c.svc && wiz.tiers[tierKey(c.svc.id, lineDay(c))]; return q ? (tierApplies(q) ? q.tier : 'primary') : null; };
    // Ask once per (services × days) set — the newest answer wins; called from
    // repaintRail so a changed day or a new line re-asks by itself.
    let _tierSeq = 0;
    let _tierSig = '';
    // TIER_CHIP_REFRESH_V1 — ответ о кратности визита приходит ПОСЛЕ отрисовки
    // каталога, и каталог надо перерисовать. Отсюда его функция не видна (она
    // живёт внутри шага 1), и прямой вызов молча падал: «repaintCatalog is not
    // defined» — чипы «Повторный визит» в списке услуг не обновлялись. Шаг 1
    // кладёт сюда свою перерисовку сам.
    let _repaintCatalog = null;
    async function refreshTiers() {
        if (!patient || !patient.id) return;
        const byDay = new Map();
        for (const c of wiz.cart) {
            const id = Number(c && c.svc && c.svc.id);
            if (!Number.isInteger(id) || id <= 0) continue;
            const day = lineDay(c) || '';
            if (!byDay.has(day)) byDay.set(day, new Set());
            byDay.get(day).add(id);
        }
        const sig = [...byDay.entries()].map(([d, ids]) => d + ':' + [...ids].sort().join(',')).sort().join('|');
        if (!sig || sig === _tierSig) return;
        _tierSig = sig;
        const seq = ++_tierSeq;
        const merged = {};
        try {
            for (const [day, ids] of byDay) {
                const args = { patient_id: patient.id, service_ids: [...ids] };
                if (day) args.date = day;
                const res = await supabase.rpc('service_price_quote', args);
                if (!res || res.error || !res.data || !res.data.quotes) return;
                for (const [id, q] of Object.entries(res.data.quotes)) merged[tierKey(id, day)] = q;
            }
        } catch (_) { return; }
        if (seq !== _tierSeq) return;
        Object.assign(wiz.tiers, merged);
        repaintRail();
        if (wiz.step === 1 && typeof _repaintCatalog === 'function') _repaintCatalog();
    }
    // REFBILL_REVIEW_V1 (ревью C1) — тариф строк ОДНОГО дня записи теми же
    // входами, что у сервера при счёте врача (billing.js quoteTier): визит дня
    // уже заведён (ensure_visit), он из расчёта исключён, день — его. Ответ
    // ложится в wiz.tiers под ключ дня, и строки ниже пишутся с ним. Сбой —
    // остаётся прежняя смета: сервер сверит сам и, если что, откажет словами.
    async function requoteDay(visitId, day, lines) {
        if (!patient || !patient.id || !visitId || !day) return;
        const ids = [...new Set(lines.map((c) => Number(c && c.svc && c.svc.id)).filter((n) => Number.isInteger(n) && n > 0))];
        if (!ids.length) return;
        try {
            const res = await supabase.rpc('service_price_quote', { patient_id: patient.id, service_ids: ids, visit_id: visitId, date: day });
            if (!res || res.error || !res.data || !res.data.quotes) return;
            for (const [id, q] of Object.entries(res.data.quotes)) wiz.tiers[tierKey(id, day)] = q;
        } catch (_) { /* прежняя смета */ }
    }
    // The chip beside a quoted line: «Второй визит» / «Повторный визит».
    // OWN_PRICE_TIER_RATIO_V1 — и у врача строки со своей ценой: ярус снова
    // меняет цену (та же скидка, что у каталога); «цена первого визита» в
    // подсказке — его своя цена, а не каталог.
    const tierChip = (c) => {
        const q = c && c.svc && wiz.tiers[tierKey(c.svc.id, lineDay(c))];
        if (!tierApplies(q)) return null;
        const own = lineOwnPrice(c.svc, c.doctorId);
        return h('span', { class: 'wzc-tier', title: q.days_since != null
            ? trf('Прошлый визит по этой услуге — {n} дн. назад. Цена первого визита: {price}', { n: q.days_since, price: fmtPrice(own !== null ? own : q.base_price) })
            : '' }, tierLabel(q.tier));
    };

    // COVERAGE_SPLIT_V1 — что именно берёт на себя контрагент. Строка сметы
    // считается покрытой, пока её явно не сняли: выбирая плательщика, регистратор
    // чаще всего отдаёт ему ВЕСЬ визит, а исключения отмечает руками. Поэтому
    // `covered === false` — это осознанное «за это платит пациент», а отсутствие
    // поля — «покрыто». При самооплате покрытых строк нет по определению.
    const isCovered = (c) => wiz.payKind !== 'self' && c.covered !== false;
    const coveredTotal  = () => visibleCart().filter(isCovered).reduce((s, c) => s + cartLinePrice(c) * c.qty, 0);
    const patientTotal  = () => Math.max(0, cartTotal() - coveredTotal());

    // INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — программа страховой: покрытие 85 % —
    // скидка 15 % на услуги, которые платит она. Считается построчно тем же правилом, что счёт
    // (shared/payer-policy-rule.js): от цены строки после её скидки пакета. function, не const:
    // смета рисуется раньше, чем исполнение дойдёт до этих строк.
    function payerPolicies() { return wiz.payerId === 'self' ? [] : policiesOfPayer(wiz.policies, wiz.payerId); }
    function chosenPolicy() { return payerPolicies().find((p) => String(p.id) === String(wiz.policyId)) || null; }
    function syncPolicy() { wiz.policyId = wiz.payerId === 'self' ? '' : defaultPolicyId(wiz.policies, wiz.payerId, wiz.cardPolicyId); }
    /** Своя скидка строки — пакет (её сервер даёт и на счёте плательщика). */
    function lineOwnOff(c) {
        return packageSplit([{ total: cartLinePrice(c) * c.qty, qty: c.qty, package: c.package || null, day: lineDay(c) || undefined }]).packageDiscount;
    }
    function linePolicyOff(c) {
        const p = isCovered(c) ? chosenPolicy() : null;
        return p ? policyLineOff(policyOff(p.coverage_percent), cartLinePrice(c) * c.qty, lineOwnOff(c)) : 0;
    }
    function policyDiscountTotal() { return Math.round(visibleCart().reduce((s, c) => s + linePolicyOff(c), 0) * 100) / 100; }
    // Сколько выставят плательщику и сколько пациенту — уже со скидками каждого.
    function payerDue() { return Math.round(visibleCart().filter(isCovered).reduce((s, c) => s + cartLinePrice(c) * c.qty - lineOwnOff(c) - linePolicyOff(c), 0) * 100) / 100; }
    function patientDue() { return Math.max(0, Math.round((grandTotal() - payerDue()) * 100) / 100); }
    // CASHBACK_LIMIT_V1 — что платит пациент, по дням визитов: у каждого дня свой счёт
    // и свой предел кэшбэка. Скидки разложены пропорционально — это оценка.
    function patientDays() {
        const by = new Map();
        for (const c of visibleCart()) {
            if (!isCovered(c)) by.set(lineDay(c) || '', (by.get(lineDay(c) || '') || 0) + cartLinePrice(c) * c.qty);
        }
        const gross = [...by.values()].reduce((s, v) => s + v, 0);
        return [...by].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([day, v]) => ({ day, total: gross > 0 ? Math.round(patientDue() * v / gross) : 0 }));
    }

    // PAYER_FROM_SETTINGS_V1 — «Направление» по галочке.
    // COVERAGE_SPLIT_V1 — шаг «Кто платит» нужен ЛЮБОМУ контрагенту, а не только
    // страховой: там делят услуги на «покрывает плательщик» и «платит пациент».
    // Раньше он показывался лишь при ДМС (ради номера полиса), и организация по
    // договору проскакивала мимо разделения. Самооплата шаг по-прежнему пропускает:
    // делить нечего, весь визит на пациенте.
    function stepSeq() {
        return [1, ...(wiz.hasReferral ? [2] : []), ...(wiz.payKind === 'self' ? [] : [3]), 4];
    }

    // PAYER_TYPE_THEN_COMPANY_V1 — выбор ТИПА. Компании этого типа появятся
    // рядом ниже; сама компания ещё не выбрана, поэтому payerId сбрасывается —
    // счёт не должен уйти на организацию из прежнего типа.
    // Единственную компанию в типе выбираем сразу: выбирать там не из чего.
    function setPayKind(kindId) {
        wiz.payersExpanded = false;   // у другого типа свой список — раскрытие не переносится
        wiz.payKind = kindId;
        if (kindId === 'self') {
            wiz.payerId = 'self';
            wiz.payMethod = 'self';
        } else {
            wiz.payMethod = kindId === 'insurance' ? 'dms' : 'b2b';
            const list = payersOfKind(kindId);
            const keep = list.some(p => String(p.id) === String(wiz.payerId));
            if (!keep) { wiz.payerId = list.length === 1 ? String(list[0].id) : 'self'; syncPolicy(); }   // INSURANCE_POLICY_V1 — у другого плательщика свои программы
        }
        if (kindId === 'self') wiz.policyId = '';   // INSURANCE_POLICY_V1
        // Шаг 3 существует только у страховой — при уходе с неё не оставляем
        // мастер стоять на исчезнувшем шаге.
        if (wiz.step === 3 && wiz.payMethod !== 'dms') wiz.step = 4;
        paint();
    }

    // Выбор КОМПАНИИ внутри типа. payMethod выводится из её kind, поэтому
    // «сторона счёта» и «кто именно» не могут разойтись.
    function setPayer(choiceId) {
        if (choiceId === 'self') { setPayKind('self'); return; }
        const p = wiz.payers.find(x => String(x.id) === String(choiceId));
        if (!p) return;
        const samePayer = String(wiz.payerId) === String(p.id);
        wiz.payerId = String(p.id);
        if (!samePayer) syncPolicy();   // INSURANCE_POLICY_V1 — у другого плательщика свои программы
        wiz.payKind = kindKey(p);
        wiz.payMethod = isDmsPayer(p) ? 'dms' : 'b2b';
        wiz.payerPickerOpen = false;   // выбрали — сетка сворачивается обратно в карточку
        // COVERAGE_SPLIT_V1 — с шага 3 больше не сбрасываем: там теперь делят
        // услуги между плательщиком и пациентом, и это нужно любому контрагенту.
        paint();
    }

    // PAYER_COMPANY_IN_ESTIMATE_V1 (2026-09-07) — ряд компаний и «Ещё N»
    // ВЕРНУЛИСЬ в смету, отменяя PAYER_COMPANY_ON_STEP2_V1.
    //
    // Тот довод был: «держать один выбор в двух местах — два источника правды».
    // Довод про ДАННЫЕ, и к делу он не относился: источник один и остаётся один
    // — wiz.payerId. Смета и шаг «Кто платит» два ВИДА на одно поле, оба зовут
    // setPayer(); разойтись в том, кто выбран, они не могут по построению.
    // Прежняя формулировка спутала «выбор в двух местах» с «двумя состояниями».
    //
    // А платила она тем, что регистратор не мог узнать ИЗ СМЕТЫ, заведена ли у
    // клиники нужная страховая: вместо списка стояла надпись «выберете на
    // следующем шаге», то есть просьба поверить на слово и идти дальше.

    // Снятие отметки. НЕ через setPayer('self'): тот зовёт setPayKind('self') и
    // сбросил бы ТИП плательщика — ряд компаний схлопнулся бы целиком, хотя
    // регистратор всего лишь передумал насчёт конкретной компании. Тип
    // остаётся, «Далее» не пропустит (nextBlockReason).
    function clearPayer() {
        wiz.payerId = 'self';
        wiz.policyId = '';   // INSURANCE_POLICY_V1
        paint();
    }

    function defaultWhen() {
        const d = new Date();
        d.setMinutes(d.getMinutes() - (d.getMinutes() % 5), 0, 0);
        const p = (x) => String(x).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    }

    // ---- shell ----
    const overlay = h('div', {
        'data-visit-wizard': '',   // DIAG_ROUTE_V1 (3.22.0, ревью I-2) — кабинет не обновляет список под мастером
        style: {
            position: 'fixed', inset: '0', zIndex: '150',
            background: 'var(--ink-25, #f6f8f9)',
            display: 'flex', flexDirection: 'column',
        },
    });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    // WAIT_REG_V1 (ревью M1) — Escape принадлежит ВЕРХНЕМУ окну (modal-stack.js): окно причины,
    // экстренной записи, повтора или шаблона поверх мастера закрывается само, а мастер со сметой
    // остаётся.
    const onKey = (e) => { if (e.key === 'Escape' && !coveredByHigherModal(overlay)) close(); };
    document.addEventListener('keydown', onKey);

    overlay.appendChild(h('header', {
        style: {
            display: 'flex', alignItems: 'center', gap: '12px',
            padding: '13px 22px', background: 'var(--white, #fff)',
            borderBottom: '1px solid var(--ink-100)', flex: '0 0 auto',
        },
    },
        h('span', { style: { color: 'var(--ink-700)', display: 'flex' } }, Icon('Plus', { size: 16 })),
        h('div', { style: { fontSize: '15px', fontWeight: 700, color: 'var(--ink-900)' } },
            // DAY_VISIT_V1 — работаем услугами; визит (день) считается сам.
            // DOCTOR_REFER_WIZARD_V1 — кабинет врача зовёт то же окно «Направить
            // на услуги»: одно окно, подпись по месту, откуда его открыли.
            opts.title ? tr(opts.title) : tr('Добавить услуги')),
        h('span', { style: { flex: 1 } }),
        h('button', { class: 'modal-close', type: 'button', onclick: close }, '×')   // CLOSE_COMPACT_V1 — общая компактная «Закрыть» (admin.css)
    ));

    const stepsEl = h('div', {
        style: { padding: '12px 22px 0', display: 'flex', gap: '8px', flexWrap: 'wrap', flex: '0 0 auto' },
    });
    overlay.appendChild(stepsEl);

    const mainEl = h('div', {
        style: { flex: '1 1 auto', minHeight: 0, display: 'flex', gap: '16px', padding: '14px 22px', alignItems: 'stretch' },
    });
    overlay.appendChild(mainEl);

    overlay.appendChild(h('div', {
        style: { padding: '10px 22px', background: 'var(--white, #fff)', borderTop: '1px solid var(--ink-100)', display: 'flex', flex: '0 0 auto' },
    },
        h('span', { style: { flex: 1 } }),
        h('button', { class: 'btn btn-outline', type: 'button', onclick: close }, 'Отмена'),
    ));

    // TDZ_FIX_V1 — railEl must be initialized BEFORE the first paint(): paint →
    // estimateRail assigns railEl, and a `let` further down is still in its
    // temporal dead zone here (this crashed the wizard before data ever loaded).
    let railEl = null;
    // TDZ_FIX_V2 — то же для расписания. Пока СМЕТА пуста, paint() до них не
    // добирается, но с предзаполненной услугой (CRM_PRESET_V1) paint() рисует
    // планировщик строки → freeSlotsFor/dayLabel читают RU_DOW. Эти const'ы
    // объявлялись ниже по файлу, и обращение к ним из раннего paint() падало
    // с ReferenceError, оставляя мастер пустым.
    const RU_DOW = ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ'];

    // SCROLL_KEEP_TDZ_V1 — declared HERE, before the first paint(), and not down
    // beside paint() itself where it used to live.
    //
    // paint() is a hoisted function declaration, so calling it early was legal —
    // but its body assigns to this `let`, and a `let` further down the same scope
    // is in the temporal dead zone until execution reaches it. So the first
    // paint() rendered the entire modal and THEN threw
    // «Cannot access '_lastPaintedStep' before initialization» on the last line.
    //
    // The throw landed between the modal being drawn and the catalogue being
    // fetched below, and openVisitWizard is async — so it surfaced only as an
    // unhandled rejection in the console. The wizard opened looking perfectly
    // normal, with an empty catalogue and «Каталог услуг пуст», while the
    // services request was never sent at all.
    let _lastPaintedStep = null;

    document.body.appendChild(overlay);
    paint();

    // ---- data ----
    try {
        const [svcRes, docRes, srcRes, refCatRes, payerRes, policyRes] = await Promise.all([
            supabase.from('services').select('id, name, price, duration_minutes, requires_doctor, category_id, ' + ROUTE_SELECT).eq('active', true).order('name'),   // ROUTE_SELECT: DIAG_ROUTE_V1 — маршрут группы «Консультации»
            // SVC_DOCTORS_V1 — назначения услуг. DIAG_ROUTE_V1 (D1) — исполнители — врачи по
            // is_doctor (не по роли: администратор-врач, главный врач) и все, кому отмечена
            // услуга (медсестра на УЗИ) — performerCandidates; прежде только role = 'doctor'.
            supabase.from('users').select('id, full_name, username, role, is_active, is_doctor, specialty, service_rates').eq('is_active', true).order('full_name'),
            supabase.from('referral_sources').select('id, name, code, category_id, doctor_id').eq('active', true).order('name'),   // REPORTS_V2 — doctor_id: направивший врач из кабинета
            // REFERRAL_CAT_FROM_BOOK_V1 — список категорий берётся из СПРАВОЧНИКА,
            // а не собирается из загруженных источников. Собранный из источников
            // он показывал только те категории, в которых уже кто-то есть: заведи
            // клиника «Внешные врачи» и не привяжи к ней ни одного партнёра — в
            // мастере её нет вовсе, и регистратор не понимает, куда делась
            // категория, которую он только что видел в настройках.
            supabase.from('referral_source_categories').select('id, name').eq('active', true).order('name'),
            // PAYER_LOAD_V2 — читаем ВЕСЬ справочник и отсеиваем неактивных здесь.
            // Раньше стоял .eq('active', true): если серверный реестр не разрешает
            // фильтр по этой колонке, запрос падает целиком и список плательщиков
            // молча оказывается пустым. Плательщиков единицы — лишние строки
            // ничего не стоят, а картина «есть в настройках, но не выбрать» уходит.
            supabase.from('payers').select('id, name, kind, active').order('name'),
            supabase.from('payer_policies').select('id, name, payer_id, coverage_percent, active').order('name'),   // INSURANCE_POLICY_V1 — программы плательщиков
        ]);
        // DISCOUNT_RULES_V1 + CATEGORY_DISCOUNT_V1 — отдельно и без права ронять
        // мастер: без списка скидок смета работает, просто выпадающий список пуст.
        try {
            const [dRes, pRes] = await Promise.all([
                supabase.from('patient_discounts').select('id, name, kind, percent, amount, remaining, active, valid_from, valid_until, category_id, service_ids, discount_rates').eq('active', 1).order('name'),
                supabase.from('patients').select('id, category_id, payer_id, payer_policy_id, patient_categories(id, name, discount_percent, active, discount_rates)').eq('id', patient.id).maybeSingle(),   // discount_rates: DISCOUNT_RATES_V1   // payer_id: REFERRAL_BILL_V1 — плательщик в карте
            ]);
            wiz.discounts = (!dRes.error && Array.isArray(dRes.data)) ? dRes.data : [];
            const cat = pRes && !pRes.error && pRes.data ? pRes.data.patient_categories : null;
            wiz.cardPayerId = pRes && !pRes.error && pRes.data ? (pRes.data.payer_id ?? null) : null;   // REFERRAL_BILL_V1 (дополнение 29.09)
            wiz.cardPolicyId = pRes && !pRes.error && pRes.data ? (pRes.data.payer_policy_id ?? null) : null;   // INSURANCE_POLICY_V1
            wiz.categoryId = pRes && !pRes.error && pRes.data && pRes.data.category_id != null ? Number(pRes.data.category_id) : null;
            wiz.groupKnown = !!(pRes && !pRes.error);   // ревью S1 L-3 — сбой чтения: группа не известна
            if (cat && cat.active !== 0 && cat.active !== false && (Number(cat.discount_percent) > 0 || hasRates(cat.discount_rates))) {   // DISCOUNT_RATES_V1 — и группа со ставками при 0 %
                wiz.categoryName = cat.name || '';
                wiz.categoryPct = Math.min(100, Math.max(0, Number(cat.discount_percent) || 0));
                wiz.categoryRates = hasRates(cat.discount_rates) ? cat.discount_rates : null;   // DISCOUNT_RATES_V1
                // Подставляется, только если регистратор ещё ничего не ввёл:
                // сервер всё равно применит скидку группы как минимум (billing.js).
                if (!Number(wiz.discountPct) && !Number(wiz.discountAbs)) { wiz.discountMode = 'pct'; wiz.discountPct = wiz.categoryPct; wiz.discountChoice = 'group'; }   // DISCOUNT_V2 — по умолчанию скидка группы
            }
        } catch (e) { wiz.discounts = []; }
        // BOOKED_JOIN_V1 — записи пациента на 15 дней: услуга к врачу, к которому пациент
        // уже записан в этот день, встаёт на время записи (autoPickSlot, slotsForDay).
        wiz.bookingsReady = loadPatientBookings(patient && patient.id)
            .then((b) => { wiz.bookings = b; }).catch(() => { wiz.bookings = []; });
        // DEPOSIT_WALLET_V1 — баланс пациента (депозит и зачисленные возвраты);
        // сбой не мешает мастеру — просто нечего предложить.
        { const w = await loadPatientWallet(patient && patient.id); wiz.balance = w.balance; wiz.walletDebt = w.debt; wiz.wallet = { ...w, patientId: patient && patient.id }; }
        wiz.services = svcRes.data || [];
        // SALE_PACKAGE_V1 (2026-11-13, владелец со снимком каталога: «I don't see here discount
        // on the service» — у услуги был пакет «Discount 10%» из ОДНОЙ этой услуги). Пакет из
        // одной услуги — это акция на услугу: её скидку каталог показывает значком
        // (CATALOG_DISCOUNT_BADGE_V1) и даёт строке, добавленной «Добавить», — тем же
        // cartPackage, что «Выбрать шаблон» (сервер принимает такую строку так же). Пакет из
        // нескольких услуг — скидка за НАБОР: она по-прежнему только через «Выбрать шаблон».
        // Сбой чтения — просто без акций: каталог работает.
        wiz.salePkg = new Map();
        try {
            const pk = await listTemplates(supabase, { withPrices: true });
            for (const t of (pk && !pk.error && Array.isArray(pk.data) ? pk.data : [])) {
                if (!(packageDiscount(t) > 0) || templateSize(t) !== 1) continue;
                const one = resolveTemplate(t, wiz.services).services;
                if (one.length !== 1) continue;
                const prev = wiz.salePkg.get(one[0].id);
                if (!prev || packageDiscount(t) > packageDiscount(prev)) wiz.salePkg.set(one[0].id, t);
            }
        } catch (_) { wiz.salePkg = new Map(); }
        wiz.doctors  = performerCandidates(docRes.data || []);   // DIAG_ROUTE_V1 (D1)
        wiz.sources  = srcRes.data || [];
        wiz.refCats  = refCatRes.data || [];
        // REFERRAL_LINE_V1 (ревью полировки L-1) — в мастере направления врач «Кто направил»
        // визита не ставится (см. комментарий над refSourcesIn): его источник — у строк (lineReferralSource).
        // PAYER_LOAD_V2 — ошибка загрузки и «не заведены» — РАЗНЫЕ факты (тот же
        // урок, что CATALOG_DIAG_V4 ниже): раньше ошибка превращалась в пустой
        // массив, и мастер уверенно сообщал «Плательщики не заведены», когда они
        // были заведены. Теперь причина сохраняется и показывается.
        wiz.payersError = payerRes.error ? (payerRes.error.message || String(payerRes.error)) : null;
        wiz.payers   = (payerRes.data || []).filter(p => p.active === undefined || !!p.active);
        // INSURANCE_POLICY_V1 — программы не прочитались — это не «программ нет»: шаг «Кто платит» скажет.
        wiz.policiesError = policyRes.error ? (policyRes.error.message || String(policyRes.error)) : null;
        wiz.policies = policyRes.error ? [] : (policyRes.data || []);
        if (policyRes.error) console.error('[visit-wizard] policies load failed:', policyRes.error);
        if (payerRes.error) {
            console.error('[visit-wizard] payers load failed:', payerRes.error);
            toast(trf('Плательщики не загрузились: {msg}', { msg: wiz.payersError }), 'fail');
        }
        // CATALOG_DIAG_V4 — «каталог пуст» and «каталог не загрузился» are
        // different facts and must never render the same sentence.
        //
        // The previous version decided between them by searching wiz.dbg for the
        // word «ОШИБКА» — but the catch branch below wrote «сбой загрузки», which
        // does not contain it. So ANY thrown exception rendered the reassuring
        // «Каталог услуг пуст — добавьте услуги в настройках», sending whoever
        // read it off to add services that were already there. The status is now
        // a field of its own instead of a phrase to be pattern-matched.
        wiz.loadError = svcRes.error ? (svcRes.error.message || String(svcRes.error)) : null;
        /* i18n-exempt-start: wiz.dbg — диагностика для console, не текст экрана */
        wiz.dbg = 'услуги: ' + (svcRes.error ? 'ОШИБКА ' + wiz.loadError : wiz.services.length)
                + ' · врачи: ' + (docRes.error ? 'ОШИБКА ' + docRes.error.message : wiz.doctors.length);
        /* i18n-exempt-end */
        // Leaves a trace in the console even when nobody is looking at the toast.
        // The build tag is printed too: this module had NO cache-buster for its
        // whole life, so a browser could sit on a copy downloaded months earlier
        // and no amount of editing this file would change what ran. Seeing the
        // tag is the difference between "the fix did not work" and "the fix
        // never loaded".
        // The tag MUST match the ?v= in the import URLs (crm.js, patient-card.js):
        // it is what tells you whether the browser is running the file you just
        // edited, which is exactly the question when a fix "does not work".
        /* i18n-exempt-start: console-диагностика */
        console.info('[visit-wizard refbill4] catalog load —', wiz.dbg,   // REFERRAL_BILL_V1 — тег = штамп ?v= импортов
            '· плательщики:', wiz.payersError ? 'ОШИБКА ' + wiz.payersError : wiz.payers.length);
        /* i18n-exempt-end */
        if (svcRes.error) toast(trf('Услуги не загрузились: {msg}', { msg: wiz.loadError }), 'fail');
        if (docRes.error) toast(trf('Врачи не загрузились: {msg}', { msg: docRes.error.message }), 'fail');
    } catch (e) {
        wiz.loadError = (e && e.message) || String(e);
        wiz.dbg = 'сбой загрузки: ' + wiz.loadError;   // i18n-exempt: console-диагностика
        console.error('[visit-wizard] catalog load threw:', e);
        toast(trf('Не удалось загрузить каталог: {msg}', { msg: wiz.loadError }), 'fail');
    }
    // WIZARD_ONE_ENGINE_V1 — сюда же тянулся график врача, чтобы мастер сам
    // считал по нему окно дня. Больше не нужен: окно, обед и занятость
    // приходят с сервера (calendar_slots). Остаётся способ приёма — по нему
    // решается, показывать ли слоты вообще (живая очередь их не выбирает).
    try {
        const ext = await supabase.from('users').select('id, scheduling_mode')
            .eq('is_active', true);   // DIAG_ROUTE_V1 (D1) — тот же круг, что список исполнителей
        if (!ext.error && ext.data) {
            const m = new Map(ext.data.map(u => [u.id, u]));
            for (const d of wiz.doctors) Object.assign(d, m.get(d.id) || {});
        }
    } catch (e) { /* способ приёма неизвестен — врач считается записываемым */ }
    paint();
    await loadOrdered();          // DUP_STOP_V1 — до подстановок: они идут через addToCart
    // CRM_PRESET_V1 — предзаполнение сметы (например, «интересующая услуга» из CRM).
    const presetIds = Array.isArray(opts.presetServiceIds) ? opts.presetServiceIds : [];
    // WAIT_REG_V1 — presetFromCrm: false: услуги, набранные в другом окне (быстрая регистрация
    // передала их в «Оформить по записи»), — обычные строки, без пометки «из заявки».
    const presetFromCrm = opts.presetFromCrm !== false;
    let presetAdded = 0;
    for (const pid of presetIds) {
        const svc = wiz.services.find(sv => String(sv.id) === String(pid));
        if (!svc) continue;
        addToCart(svc);
        // CRM_CONVERT_V1 — пометка «из заявки»: в каталоге такая услуга сразу
        // видна как добавленная, а не как «Добавить».
        const line = wiz.cart.find(c => c.svc.id === svc.id);
        if (line && presetFromCrm) line.fromCrm = true;
        presetAdded++;
    }
    // WAIT_REG_V1 (ревью L2) — СТРОКИ ДРУГОГО ОКНА ЦЕЛИКОМ (быстрая регистрация → «Оформить по записи»):
    // услуга с врачом и пакетом, консультация по виду приёма (её врач — её же), — а не одни номера услуг.
    // Врач строки берёт ближайшее время сегодня тем же подбором, что и выбор врача в смете.
    for (const p of (Array.isArray(opts.presetLines) ? opts.presetLines : [])) {
        if (!p) continue;
        const doc = Number(p.doctor_id) > 0 ? Number(p.doctor_id) : null;
        if (p.service_id == null && Number(p.consultation_type_id) > 0) {
            const svc = consultSvc({ consultationTypeId: p.consultation_type_id, doctorId: doc, name: p.name, price: p.price });
            if (wiz.cart.some((c) => String(c.svc.id) === String(svc.id))) continue;
            const d0 = new Date(); d0.setHours(0, 0, 0, 0);
            const line = { svc, qty: 1, doctorId: doc, when: null, ui: { day: d0.getTime(), pickDoc: false } };
            wiz.cart.push(line);
            if (doc) autoPickSlot(line).then(() => { repaintRail(); if (wiz.step === 1) paint(); }).catch(() => {});
            presetAdded++;
            continue;
        }
        const svc = wiz.services.find((sv) => String(sv.id) === String(p.service_id));
        if (!svc) continue;
        addToCart(svc);
        const line = wiz.cart.find((c) => c.svc.id === svc.id && !c.booked);
        if (!line) continue;
        if (p.package && p.package.id != null) line.package = p.package;
        if (doc && Number(line.doctorId) !== doc) {
            line.doctorId = doc;
            if (isLiveQueueDoc(doc)) { if (!line.dateOnly) line.when = null; }
            else if (!line.dateOnly) autoPickSlot(line).then(() => { repaintRail(); if (wiz.step === 1) paint(); }).catch(() => {});
        }
        presetAdded++;
    }
    // WAIT_REG_V1 (ревью L2) — «Код отправителя» другого окна — направивший этой регистрации.
    if (opts.referralSourceId != null && opts.referralSourceId !== '') {
        const src = (wiz.sources || []).find((s) => String(s.id) === String(opts.referralSourceId));
        if (src) { wiz.hasReferral = true; wiz.sourceId = String(src.id); wiz.sourceCat = ''; }
    }
    // CRM_CONVERT_V1 — addToCart перерисовывает только СМЕТУ; без этого каталог
    // остаётся с кнопкой «Добавить» у услуги, которая уже в смете.
    if (presetAdded) paint();
    // WAIT_REG_V1 (ревью, решение владельца) — запись в календаре без услуги: окно открыто на пациента и
    // врача записи, услугу выбирает регистратор (врач подставляется в строку сам — addToCart).
    if (bookingDoctorId) {
        const d = wiz.doctors.find((x) => Number(x.id) === bookingDoctorId);
        toast(trf('Запись без услуги — выберите услугу записи (врач {doctor}).', { doctor: (d && (d.full_name || d.username)) || '—' }), 'info');
    }

    // CRM_SCHEDULE_V1 — услуги, записанные колл-центром НА ЭТОТ ДЕНЬ.
    //
    // Колл-центр сохраняет «услуга + дата» строками crm_request_services и на
    // этом останавливается: он не регистрирует, не считает и не выставляет счёт.
    // Регистратура открывает пациента в день приёма — услуги уже в смете,
    // остаётся подтвердить и выставить счёт.
    //
    // Совпадение по дате — обязательное: услуга, записанная на пятницу, не
    // должна подставиться пациенту, который зашёл во вторник. В любой другой
    // день смета открывается пустой, как и раньше.
    if (!referralMode && !recommendMode) await prefillFromDoctorOrders();   // DOCTOR_REFERRAL_DESK_V1 — сначала направления врача: их строки «из записи» не подставляются
    if (!recommendMode) {   // DOCTOR_RECOMMEND_V1 — врач рекомендует с чистого листа: записи и заявки — дело стойки
        await prefillFromBooking();   // CRM_LINK_ALL_V1 (R7a) — сначала то, что уже в визите записи
        await prefillFromCrm();
    }
    // WAIT_REG_V1 (ревью L2) — окно открыто и смета подставлена: вызывающий (быстрая регистрация) закрывает
    // своё окно только теперь. Ниже — только объявления функций (они поднимаются).
    return { overlay, close };

    // ЗДЕСЬ БЫЛА closeCrmLines() — «услуги оформлены, значит заявка дошла».
    // CRM_REAL_BOOKING_V1 (2026-09-21): оформление услуги это не приход, а
    // намерение. Строки закрывает сервер, когда увидит ДОКАЗАТЕЛЬСТВО прихода —
    // отметку «пришёл», платёж по счёту визита или начатую работу
    // (server/services/crm/visit-status.js). Мастер их только подставляет.

    // CRM_LINK_ALL_V1 (R7a; дефект G7) — ЗАПИСЬ НА СЕГОДНЯ — ГОТОВЫЕ СТРОКИ. Визит
    // дня пациента уже держит строки записи (календарь, колл-центр, карточка CRM):
    // они встают в смету «из записи», и мастер регистрирует ИХ — второй строки той
    // же услуги не вставляет (createVisit). Только сегодня и только услуги
    // каталога; консультация по виду приёма остаётся в визите и ждёт кассу.
    // DUP_STOP_V1 — ЧТО УЖЕ НАЗНАЧЕНО В ВИЗИТЕ ДНЯ. Сервер отказывает повтору той же услуги
    // в том же визите (409 duplicate_order). Мастер знает это заранее: каталог помечает такие
    // услуги («уже назначено»). День — день мастера (сегодня).
    // DUP_STOP_V1 (ревью M1) — ЗАПРЕТ — В ПРЕДЕЛАХ ВИЗИТА: назначенное сегодня мешает только
    // строке на сегодня. День строки выбирают ПОСЛЕ «Добавить» (врач направляет на контрольный
    // анализ завтра — это другой визит), поэтому каталог и смета услугу не отвергают: смета
    // помечает «уже назначено» строку, чей день — день этого визита (orderedFor), а решает
    // проверка по каждому дню сметы в createVisit (precheckOrders) — до первой записи.
    async function loadOrdered() {
        const day = String(wiz.when || '').slice(0, 10);
        if (!patient || !patient.id || !day) return;
        const r = await loadVisitOrders({ patientId: patient.id, day });
        wiz.ordered = r.ordered;
        wiz.orderedDay = day;   // DUP_STOP_V1 (ревью M1)
        wiz.canRepeat = r.canOverride;
        if (wiz.ordered.length) paint();   // каталог уже нарисован — пометить назначенное
    }
    /** DUP_STOP_V1 — назначенное, кроме строк «из записи», которые регистратор убрал (снимутся до записи). */
    function orderedNow() { return wiz.ordered.filter(o => !wiz.dropBooked.includes(o.id)); }
    /**
     * DUP_STOP_V1 (ревью M1) — строка сметы стоит на день визита, где та же услуга уже
     * назначена (повтор запрещён): { blocked, row } | null. Строки других дней — другие визиты.
     */
    function orderedFor(c) {
        if (!c || c.booked || !wiz.orderedDay || lineDay(c) !== wiz.orderedDay) return null;
        const hit = orderedMatch(c.svc, orderedNow(), Number(c.doctorId || (c.svc.requires_doctor ? wiz.doctorId : null)) || null);
        return hit && hit.blocked ? hit : null;
    }

    async function prefillFromBooking() {
        const dayIso = String(wiz.when || '').slice(0, 10);
        if (!patient.id || dayIso !== isoDay(Date.now())) return;
        let b;
        try { b = await loadTodayBooking(patient.id); }
        catch (e) {
            toast(trf('Запись пациента на сегодня не загрузилась: {msg}', { msg: (e && e.message) || e }), 'warn');
            return;
        }
        if (!b || !b.visit) return;
        // CRM_LINK_ALL_V1 (редакция 2) — услуги, которые уже стоят в визите записи (и уже в
        // счёте), подстановка из карточки CRM (prefillFromCrm) второй строкой не берёт.
        wiz.bookedTodaySvc = new Set(b.rows.filter((r) => r.serviceId != null).map((r) => Number(r.serviceId)));
        const names = [];
        for (const r of b.rows) {
            if (wiz.doctorOrderVsIds && wiz.doctorOrderVsIds.has(Number(r.vsId))) continue;   // DOCTOR_REFERRAL_DESK_V1 — это направление врача
            if (r.billed) continue;
            // WAIT_REG_V1 (ревью H2) — запись на ВИД ПРИЁМА (календарь, колл-центр, «Бронирование»):
            // строка «из записи» той же формы, что у быстрой регистрации; в счёт — номером строки визита.
            // Прежде такая строка пропускалась, и «Оформить по записи» открывало пустую смету.
            let svc = null;
            if (r.serviceId == null) {
                if (r.consultationTypeId == null) continue;
                svc = consultSvc({ consultationTypeId: r.consultationTypeId, doctorId: r.doctorId, name: r.name, price: r.unitPrice });
            } else {
                svc = wiz.services.find(sv => Number(sv.id) === r.serviceId);
            }
            if (!svc) continue;
            const d0 = new Date(); d0.setHours(0, 0, 0, 0);
            // CRM_LINK_ALL_V1 (редакция 2) — услуга уже в смете (направление врача, подстановка):
            // строка сметы становится строкой записи — второй строки нет, вставки нет, время и
            // врач — записи.
            const inCart = wiz.cart.find(c => String(c.svc.id) === String(svc.id));
            if (inCart) {
                if (inCart.booked) continue;   // уже строка записи / направления
                const consult = isConsultPick(svc);
                const key = { serviceId: consult ? null : Number(svc.id), consultationTypeId: consult ? Number(svc.consultation_type_id) : null,
                    doctorId: inCart.doctorId ?? null, needsDoctor: consult || !!Number(svc.requires_doctor) };
                // WAIT_REG_V1 (ревью L2) — та же услуга, набранная к ДРУГОМУ врачу (быстрая регистрация передала
                // свой выбор): строка записи не пропускается молча (она осталась бы в визите без счёта) — строка
                // сметы становится строкой записи с врачом и временем записи, и регистратор об этом узнаёт.
                if (!isBookedTwin(key, r)) {   // CRM_LINK_ALL_V1 (ревью денег S1) — правило сети R7b
                    const was = wiz.doctors.find((x) => String(x.id) === String(inCart.doctorId));
                    const now = wiz.doctors.find((x) => String(x.id) === String(r.doctorId));
                    toast(trf('«{name}»: в записи врач {doctor} — строка сметы стала строкой записи, выбранный раньше врач ({was}) не сохранён.',
                        { name: svc.name || '', doctor: (now && (now.full_name || now.username)) || '—', was: (was && (was.full_name || was.username)) || '—' }), 'warn');
                    if (inCart.package) delete inCart.package;   // строку записи не вставляют второй раз — пакета ей не дать (ревью денег S3)
                }
                inCart.booked = { vsId: r.vsId, visitId: b.visit.id, status: b.visit.status, when: r.when };
                inCart.qty = r.quantity || 1;
                if (r.doctorId) inCart.doctorId = r.doctorId;
                inCart.ui = { ...(inCart.ui || {}), day: d0.getTime() };
                if (!svc.requires_doctor) { inCart.dateOnly = true; inCart.when = isoDay(d0.getTime()) + 'T00:00'; }
                else inCart.when = r.when;
                inCart.booked.when = inCart.when;
                markBookedPerformer(inCart, r.doctorId);   // DIAG_ROUTE_V1 (ревью M-1)
                names.push(svc.name);
                continue;
            }
            const line = { svc, qty: r.quantity || 1, doctorId: r.doctorId, when: r.when, ui: { day: d0.getTime(), pickDoc: false },
                booked: { vsId: r.vsId, visitId: b.visit.id, status: b.visit.status, when: r.when } };
            if (!svc.requires_doctor) { line.dateOnly = true; line.when = isoDay(d0.getTime()) + 'T00:00'; line.booked.when = line.when; }
            markBookedPerformer(line, r.doctorId);   // DIAG_ROUTE_V1 (ревью M-1)
            wiz.cart.push(line);
            names.push(svc.name);
        }
        if (!names.length) return;
        refreshTiers();
        paint();
        toast(trf('Из записи на сегодня: {names}', { names: names.join(', ') }), 'ok');
    }

    /**
     * DIAG_ROUTE_V1 (ревью M-1) — СТРОКА ЗАПИСИ (или направления врача) БЕЗ ИСПОЛНИТЕЛЯ у
     * услуги кабинета: прежде мастер её регистрировал и выставлял без исполнителя (её не видел
     * ни один кабинет), а выбрать исполнителя было негде. Теперь она ждёт выбора в смете
     * («Выберите врача», booked.setDoctor), один кандидат — сам, «Далее» без него закрыт, а
     * выбранного запись пишет в строку визита до счёта (createVisit → setLinePerformer).
     */
    function markBookedPerformer(line, bookedDoctorId) {
        if (!line || !line.booked || Number(bookedDoctorId) > 0 || !performerRequired(line.svc)) return;   // LAB_NO_DOCTOR_V1
        line.booked.setDoctor = true;
        if (!line.doctorId) {
            const one = soleCandidate(doctorsForService(line.svc.id));
            if (one) line.doctorId = Number(one.id);
        }
    }

    /**
     * CRM_LINK_ALL_V1 (R7a) — убрать строку сметы; строка «из записи» снимется с визита при записи.
     * WAIT_REG_V1 — ВЫНУЖДАЮЩАЯ ФУНКЦИЯ: строку «из записи», сегодняшнее направление врача и строку
     * заявки «на дату» убирают только с причиной (views/booked-drop.js); причина уходит в журнал
     * визита при записи (createVisit). Передумали — строка остаётся. → true, если строка убрана.
     */
    async function removeCartLine(c) {
        // DOCTOR_REFERRAL_DESK_V1 — строка направления врача остаётся в визите: регистратор её
        // сейчас не оформил, но врач её назначил — она вернётся в группу «Направления врача».
        const dropsBooked = !!(c && c.booked && !c.booked.doctorOrder);
        const kind = guardedKind(c, isoDay(Date.now()));   // WAIT_REG_V1
        let reason = null;
        if (kind) {
            reason = await (opts.askDropReason || askDropReason)({ kind, name: c.svc.name, referrer: (c.booked && c.booked.referrerName) || '',
                undated: kind === 'wish' && wishUndated(c) });   // ревью L3 — «когда придёт» — не «на сегодня»
            if (!reason || !wiz.cart.includes(c)) return false;
        }
        if (dropsBooked) {
            wiz.dropBooked.push(c.booked.vsId);
            if (reason) wiz.dropReasons.set(Number(c.booked.vsId), reason);   // WAIT_REG_V1 — booking_line_remove с причиной
        }
        // WAIT_REG_V1 — направление врача: причина «не оформлено» — в журнал визита с номером строки
        // (createVisit → referral_line_skip; ревью M2, L4 — пишет сервер, не браузер).
        if (kind === 'doctor') {
            wiz.skipOrders.push({ vsId: Number(c.booked.vsId), name: c.svc.name || '', reason });
        }
        // WAIT_REG_V1 (ревью H1) — строка заявки: визит дня взял бы её сам (шаг связи CRM), поэтому
        // createVisit ДО ensure_visit просит сервер отпустить её по номеру строки заявки с этой причиной
        // (crm_wish_release): строка — в заявку без даты, журнал, визит её больше не берёт.
        if (kind === 'wish') wiz.dropCrm.push({ crmLineId: Number(c.crmLineId), name: c.svc.name || '', reason });
        wiz.cart = wiz.cart.filter(x => x !== c);
        return true;
    }

    /**
     * WAIT_REG_V1 (ревью H1, M2, M3, L1) — ЧТО РЕГИСТРАТОР УБРАЛ С ПРИЧИНОЙ — НА СЕРВЕР ДО ПЕРВОЙ ЗАПИСИ
     * ВИЗИТА, каждое действие одной транзакцией с журналом: строка записи снимается (booking_line_remove,
     * registration: true — без причины сервер окну регистрации откажет), анализ заявки отпускается в заявку
     * без даты (crm_wish_release — ДО ensure_visit, иначе визит дня взял бы его снова), направление врача
     * остаётся в визите, а «не оформлено» пишется с номером строки (referral_line_skip). Отказ сервера —
     * остановка словами (а не console.warn и не «успех»): ничего дальше не пишется. Сделанное
     * вычёркивается из списков — повторное подтверждение его не повторяет. → true — можно дальше.
     */
    async function applyDeskDrops() {
        const stop = (text) => { toast(text, 'fail'); return false; };
        for (const id of wiz.dropBooked.slice()) {
            const dropArgs = { visit_service_id: Number(id), registration: true };
            const dropWhy = wiz.dropReasons.get(Number(id));
            if (dropWhy) dropArgs.reason = dropWhy;
            const { error: dropErr } = await supabase.rpc('booking_line_remove', dropArgs);
            if (dropErr) return stop(trf('Услугу из записи снять не удалось: {msg}', { msg: tr(dropErr.message || String(dropErr)) }));
            wiz.dropBooked.splice(wiz.dropBooked.indexOf(id), 1);
            wiz.dropReasons.delete(Number(id));
        }
        for (const d of wiz.dropCrm.slice()) {
            const { error } = await supabase.rpc('crm_wish_release', { crm_line_id: d.crmLineId, patient_id: Number(patient.id), reason: d.reason });
            if (error) return stop(trf('Услугу из заявки «{name}» снять не удалось: {msg}', { name: d.name, msg: tr(error.message || String(error)) }));
            wiz.dropCrm.splice(wiz.dropCrm.indexOf(d), 1);
        }
        for (const s of wiz.skipOrders.slice()) {
            const { error } = await supabase.rpc('referral_line_skip', { visit_service_id: s.vsId, reason: s.reason });
            if (error) return stop(trf('Причина по направлению врача «{name}» не записана: {msg}', { name: s.name, msg: tr(error.message || String(error)) }));
            wiz.skipOrders.splice(wiz.skipOrders.indexOf(s), 1);
        }
        return true;
    }

    /** WAIT_REG_V1 — значок «из заявки» строки сметы с номером строки заявки (data-crm-line-id). */
    function crmLineBadgeOf(c) {
        const b = crmLineBadge(c.crmDay);
        if (b && c.crmLineId != null) b.setAttribute('data-crm-line-id', String(c.crmLineId));
        return b;
    }

    // REFERRAL_LINE_V1 — направивший НОВЫХ строк этой записи: «Кто направил» шага
    // «Направление», а в мастере направления из кабинета — внутренний источник направляющего
    // врача. Сервер берёт его только у стойки (врачу ставит его источник сам) и проверяет, что
    // источник включён (domain/line-referral.js).
    function lineReferralSource() {
        if (wiz.hasReferral && wiz.sourceId) return Number(wiz.sourceId);
        if (!referralMode) return null;
        const s = (wiz.sources || []).find(x => x && x.doctor_id != null && String(x.doctor_id) === String(opts.referrerDoctorId));
        return s ? Number(s.id) : null;
    }

    // DOCTOR_REFERRAL_DESK_V1 — НАПРАВЛЕНИЯ ВРАЧА У СТОЙКИ (patient_referral_orders: своё
    // здание, сегодня и вперёд). Сегодняшние без счёта встают в смету сами — строками «от
    // врача» тем же путём, что строки «из записи» (R7a): второй строки нет, счёт — на них;
    // так — только когда мастер открыт на сегодня (как prefillFromBooking). Остальное —
    // группой над сметой (doctorOrdersRail). В мастере направления из кабинета группы нет:
    // врач направляет, а не оформляет чужие направления.
    async function prefillFromDoctorOrders() {
        if (!patient.id) return;
        let o;
        try { o = await loadDoctorOrders(patient.id); }
        catch (e) {
            toast(trf('Направления врача не загрузились: {msg}', { msg: (e && e.message) || e }), 'warn');
            return;
        }
        wiz.doctorOrders = o;
        wiz.doctorOrderVsIds = orderVsIds(o);
        const names = [];
        const today = String(wiz.when || '').slice(0, 10) === isoDay(Date.now());
        for (const l of o.lines) {
            if (!today || orderKind(l, o.today) !== 'ready' || l.service_id == null) continue;
            if (addOrderLine(l)) names.push(l.name);
        }
        if (names.length) {
            refreshTiers();
            toast(trf('Из направлений врача: {names}', { names: names.join(', ') }), 'ok');
        }
        // DOCTOR_RECOMMEND_V1 — рекомендации врача СРАЗУ в смете, отмеченными (владелец: «in
        // referral it has been already chosen, and registrar should tick the needed ones»).
        // Регистратор снимает ненужные галочкой — рекомендация остаётся открытой на следующий раз.
        const recNames = [];
        for (const r of o.recommendations) {
            if (r.service_id != null && addRecToCart(r, { quiet: true })) recNames.push(r.name);
        }
        if (recNames.length) {
            refreshTiers();
            toast(trf('Рекомендации врача в смете: {names}', { names: recNames.join(', ') }), 'ok');
        }
        paint();
    }

    /** DOCTOR_REFERRAL_DESK_V1 — строка направления врача → строка сметы со своим днём, врачом и временем. */
    function addOrderLine(l) {
        const svc = wiz.services.find(sv => Number(sv.id) === Number(l.service_id));
        if (!svc) { toast(tr('Услуги направления нет в каталоге — оформите её в окне визита.'), 'warn'); return false; }
        const inCart = wiz.cart.find(c => String(c.svc.id) === String(svc.id));
        if (inCart && inCart.booked) return false;
        if (inCart && inCart.doctorId && l.doctor_id && Number(inCart.doctorId) !== Number(l.doctor_id)) return false;   // другой врач — другая строка
        const d0 = new Date(String(l.day) + 'T00:00'); d0.setHours(0, 0, 0, 0);
        const line = inCart || { svc, qty: 1, doctorId: null, when: null, ui: { day: d0.getTime(), pickDoc: false } };
        line.booked = { vsId: Number(l.visit_service_id), visitId: Number(l.visit_id), status: l.visit_status, when: null,
            doctorOrder: true, referrerName: l.referrer_name || '', note: l.referral_note || '',
            day: String(l.day || '') };   // WAIT_REG_V1 — сегодняшнее направление убирают только с причиной (booked-drop.js)
        line.qty = Number(l.quantity) || 1;
        if (l.doctor_id != null) line.doctorId = Number(l.doctor_id);
        line.ui = { ...(line.ui || {}), day: d0.getTime(), noToday: false };
        if (!svc.requires_doctor) { line.dateOnly = true; line.when = String(l.day) + 'T00:00'; }
        else line.when = l.scheduled_at ? localSlot(l.scheduled_at) : String(l.day) + 'T00:00';
        line.booked.when = line.when;   // bookedKeepsSlot: время строки уже её — слот заново не занимается
        markBookedPerformer(line, l.doctor_id);   // DIAG_ROUTE_V1 (ревью M-1) — направление, сделанное до 3.21
        if (!inCart) wiz.cart.push(line);
        return true;
    }

    /**
     * DOCTOR_REFERRAL_DESK_V1 — рекомендация врача → строка сметы, помнящая рекомендацию.
     * DOCTOR_RECOMMEND_V1 — зовётся и галочкой, и подстановкой при открытии (quiet: без
     * перерисовки и без подсказок о повторе — смета ещё собирается). → true, если строка встала.
     */
    function addRecToCart(r, { quiet = false } = {}) {
        const svc = wiz.services.find(sv => Number(sv.id) === Number(r.service_id));
        if (!svc) { if (!quiet) toast(tr('Услуги рекомендации нет в каталоге — добавьте её вручную.'), 'warn'); return false; }
        if (wiz.cart.some(c => String(c.svc.id) === String(svc.id))) {
            if (!quiet) toast(trf('«{name}» уже в смете — эту услугу можно добавить только один раз за визит.', { name: svc.name }), 'info');
            return false;
        }
        addToCart(svc);
        const line = wiz.cart.find(c => c.svc.id === svc.id);
        if (line) line.fromRec = { id: Number(r.recommendation_id), referrerId: r.referrer_id ?? null, referrerName: r.referrer_name || '' };
        if (!quiet) { repaintRail(); if (wiz.step === 1) paint(); }
        return !!line;
    }

    // DOCTOR_RECOMMEND_V1 — галочка рекомендации снята: строка уходит из сметы, рекомендация
    // остаётся открытой (сервер её не трогает — закрывает только счёт или «Убрать»).
    function untickRec(r) {
        wiz.cart = wiz.cart.filter(c => !(c.fromRec && Number(c.fromRec.id) === Number(r.recommendation_id)));
        refreshTiers(); repaintRail(); if (wiz.step === 1) paint();
    }

    // DOCTOR_RECOMMEND_V1 — «Убрать» — единственный способ закрыть рекомендацию без счёта.
    async function dropRec(r) {
        if (!confirm(tr('Убрать рекомендацию врача? Она больше не будет предлагаться.'))) return;
        try { await dismissRecommendation(r, patient.id); }
        catch (e) { toast(trf('Не удалось убрать рекомендацию: {msg}', { msg: (e && e.message) || e }), 'fail'); return; }
        if (wiz.doctorOrders) wiz.doctorOrders.recommendations = wiz.doctorOrders.recommendations.filter(x => Number(x.recommendation_id) !== Number(r.recommendation_id));
        untickRec(r);
        toast(trf('Рекомендация «{name}» убрана.', { name: r.name || '' }), 'ok');
    }

    /**
     * DOCTOR_RECOMMEND_V1 — «Сохранить рекомендации» кабинета врача: строки сметы → открытые
     * recommended_services. Ни визита, ни счёта. Услуга, уже рекомендованная и не оформленная,
     * второй раз не заводится — стойка увидела бы её дважды. Кто рекомендовал, ставит сервер
     * (реестр: recommendation_author). onSaved получает { recommended } — всё выбранное сейчас,
     * и новое, и уже открытое: по нему кабинет печатает «Направление».
     */
    async function saveRecommendations() {
        if (wiz.creating) return;
        const picked = wiz.cart.filter(c => c.svc && Number(c.svc.id) > 0);
        if (!picked.length) return;
        wiz.creating = true; repaintRail();
        try {
            const { data: open, error: openErr } = await supabase.from('recommended_services')
                .select('id, service_id, status').eq('patient_id', patient.id).eq('status', 'pending');
            if (openErr) throw new Error(openErr.message || String(openErr));
            const already = new Set((open || []).map(r => Number(r.service_id)));
            const note = String(wiz.referralNote || '').trim();
            const recommended = [];
            let fresh = 0;
            for (const c of picked) {
                const sid = Number(c.svc.id);
                if (already.has(sid)) { recommended.push({ service_id: sid, name: c.svc.name, existing: true }); continue; }
                const { error } = await supabase.from('recommended_services').insert({
                    patient_id: patient.id,
                    service_id: sid,
                    service_name: c.svc.name,
                    recommended_by_name: opts.referrerName || null,
                    source_visit_id: Number(opts.sourceVisitId) > 0 ? Number(opts.sourceVisitId) : null,
                    notes: note || null,
                    status: 'pending',
                }).select().single();
                if (error) throw new Error(error.message || String(error));
                already.add(sid);
                recommended.push({ service_id: sid, name: c.svc.name, existing: false });
                fresh++;
            }
            const kept = recommended.length - fresh;
            toast(kept
                ? trf('Рекомендовано услуг: {n}; уже были рекомендованы: {kept}. Регистратура увидит их у пациента.', { n: fresh, kept })
                : trf('Рекомендовано услуг: {n}. Регистратура увидит их у пациента.', { n: fresh }), 'ok');
            close();
            try { await onSaved && onSaved({ recommended, note }); } catch (e) { console.warn('[recommend] onSaved', e); }
        } catch (e) {
            wiz.creating = false; repaintRail();
            toast(trf('Не удалось сохранить рекомендации: {msg}', { msg: (e && e.message) || e }), 'fail');
        }
    }

    async function prefillFromCrm() {
        // День, на который открыт мастер (по умолчанию — сегодня).
        const dayIso = String(wiz.when || '').slice(0, 10);
        if (!patient.id || !dayIso) return;
        try {
            // CRM_LINKS_V1 — само двухшаговое чтение («живые заявки пациента» →
            // «их строки на этот день») переехало в crm-lines.js: его же зовёт
            // каталог услуг, а две копии одного чтения уже разъезжались.
            // Ошибку показываем, а не проглатываем. Молчаливый catch здесь стоил
            // трёх кругов отладки: смета оставалась пустой и выглядела как «фича
            // не работает», хотя запрос падал (например, сервер не перезапущен
            // после добавления crm_request_services в реестр — таблица есть в
            // базе, но процесс о ней не знает).
            let lines = [];
            try {
                lines = await pendingCrmLines(patient.id, dayIso);
            } catch (e) {
                const msg = (e && e.message) || e;
                throw new Error(e && e.where === 'lines'
                    ? trf('услуги заявки: {msg}', { msg })
                    : trf('заявки: {msg}', { msg }));
            }
            if (!lines.length) return;

            const names = [];
            let dated = false;   // CRM_SMETA_BADGE_V1 (ревью F6)
            for (const ln of lines) {
                if (!ln.service_id) continue;
                const svc = wiz.services.find(sv => String(sv.id) === String(ln.service_id));
                if (!svc) continue;                                  // услуга удалена из каталога после звонка
                const inCart = wiz.cart.find(c => String(c.svc.id) === String(svc.id));
                if (inCart) {
                    // CRM_SMETA_BADGE_V1 (ревью F6) — строка-пресет «из заявки» (карточка CRM открыла мастер с
                    // услугой, CRM_CONVERT_V1) без дня: день — из строки заявки, значки сметы — с датой.
                    if (inCart.fromCrm && !inCart.crmDay && ln.scheduled_date) { inCart.crmDay = ln.scheduled_date; dated = true; }
                    if (inCart.fromCrm && inCart.crmLineId == null && ln.id != null) inCart.crmLineId = Number(ln.id);   // WAIT_REG_V1
                    continue;
                }
                if (wiz.bookedTodaySvc && wiz.bookedTodaySvc.has(Number(svc.id))) continue;   // CRM_LINK_ALL_V1 (ред. 2) — уже в визите записи
                addToCart(svc);
                const line = wiz.cart.find(c => c.svc.id === svc.id);
                if (line) {
                    line.fromCrm = true;
                    line.crmDay = ln.scheduled_date || null;   // CRM_SMETA_BADGE_V1 — день записи из заявки для значков сметы
                    // WAIT_REG_V1 — строка заявки, которую визит дня возьмёт сам: убрать — только с причиной.
                    if (ln.id != null) line.crmLineId = Number(ln.id);
                    // CRM_LINE_DOCTOR_V1 — врач, к которому записал колл-центр.
                    // Без него услуга с requires_doctor не попадает в СМЕТУ
                    // (visibleCart фильтрует именно по этому), и подстановка
                    // выглядела бы как «ничего не подставилось».
                    if (ln.doctor_id && wiz.doctors.some(d => String(d.id) === String(ln.doctor_id))) {
                        line.doctorId = Number(ln.doctor_id);
                        if (!line.when) autoPickSlot(line).then(() => { repaintRail(); if (wiz.step === 1) paint(); }).catch(() => {});
                    }
                }
                names.push(svc.name);
            }
            if (!names.length) { if (dated) paint(); return; }   // CRM_SMETA_BADGE_V1 (ревью F6) — день дописан пресету
            paint();
            toast(trf('Из заявки колл-центра на {date}: {names}', { date: dayIso.split('-').reverse().join('.'), names: names.join(', ') }), 'ok');
        } catch (e) {
            // Подстановка — удобство: сбой не мешает набрать услуги руками, но
            // МОЛЧАТЬ о нём нельзя — пустая смета неотличима от «записей нет».
            const msg = (e && e.message) || String(e);
            console.error('[visit-wizard] CRM prefill failed:', e);
            toast(trf('Записи колл-центра не загрузились ({msg}). Услуги можно добавить вручную.', { msg }), 'fail');
        }
    }

    // ---------------------------------------------------------------------
    // paint — steps bar + current step + СМЕТА rail
    // ---------------------------------------------------------------------
    // SCROLL_KEEP_V1 — левая колонка ПЕРЕСОЗДАЁТСЯ на каждый paint(), а вместе с
    // ней теряется прокрутка: добавил услугу где-то в середине каталога — и
    // список отбросило в начало, к строке с выбором врача приходилось
    // возвращаться руками. Запоминаем позицию и возвращаем её на место.
    // При СМЕНЕ шага прокрутку не переносим: там другое содержимое и логичнее
    // начать сверху.
    // `_lastPaintedStep` is declared far ABOVE, next to the first paint() call —
    // see the note there. It must not be re-declared here.
    function paint() {
        const prevLeft = mainEl.firstElementChild;
        const keepTop = (prevLeft && _lastPaintedStep === wiz.step) ? prevLeft.scrollTop : 0;
        paintSteps();
        clear(mainEl);
        const left = h('div', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'auto' } });
        if (wiz.step === 1)      paintStep1(left);
        else if (wiz.step === 2) paintStep2(left);
        else if (wiz.step === 3) paintStep3(left);
        else                     paintStep4(left);
        mainEl.appendChild(left);
        mainEl.appendChild(estimateRail());
        if (keepTop) left.scrollTop = keepTop;
        _lastPaintedStep = wiz.step;
    }

    function paintSteps() {
        clear(stepsEl);
        if (recommendMode) return;   // DOCTOR_RECOMMEND_V1 — один шаг: шагов «Подтверждение» и «Кто платит» у рекомендации нет
        const TITLES = { 1: 'Услуги и пациент', 2: 'Направление', 3: 'Кто платит', 4: 'Подтверждение' };
        const seq = stepSeq();   // REFERRAL_TICK_V1 + PAY_DMS_V1
        const items = seq.map((st, i) => [st, TITLES[st], i + 1]);
        for (const [n, label, num] of items) {
            const active = wiz.step === n;
            const done = seq.indexOf(wiz.step) > seq.indexOf(n);
            stepsEl.appendChild(h('button', {
                type: 'button',
                onclick: () => { if (n < wiz.step) { wiz.step = n; paint(); } },
                style: {
                    display: 'inline-flex', alignItems: 'center', gap: '8px',
                    padding: '6px 14px 6px 6px', borderRadius: '999px',
                    cursor: n < wiz.step ? 'pointer' : 'default', fontFamily: 'inherit',
                    fontSize: '12.5px', fontWeight: active ? 700 : 500,
                    border: '1px solid ' + (active ? 'var(--primary-300, #7fcbb8)' : 'var(--ink-150, var(--ink-200))'),
                    background: active ? 'var(--primary-25, #f2faf8)' : 'var(--white, #fff)',
                    color: active || done ? 'var(--primary-700)' : 'var(--ink-400)',
                },
            },
                h('span', {
                    style: {
                        width: '22px', height: '22px', borderRadius: '999px',
                        display: 'grid', placeItems: 'center', fontSize: '12.5px', fontWeight: 700,
                        background: active || done ? 'var(--primary-600)' : 'var(--ink-100)',
                        color: active || done ? '#fff' : 'var(--ink-500)',
                    },
                }, done ? '✓' : String(num)),
                label,
            ));
        }
    }

    // ---------------------------------------------------------------------
    // Step 1 — Услуги и пациент
    // ---------------------------------------------------------------------
    function paintStep1(root) {
        // RAIL_PATIENT_ONCE_V1 (2026-11-14, владелец: «patient data is 2 times, on a right and
        // on a left» — и уточнил: «keep on a right side and remove the left one»). Здесь была
        // плашка пациента над поиском; пациент назван в смете справа, на всех шагах.

        // search
        const searchInp = h('input', {
            type: 'text', value: wiz.search, placeholder: 'Поиск услуги или врача…',
            style: {
                height: '40px', padding: '0 14px', width: '100%',
                border: '1px solid var(--ink-200)', borderRadius: '10px',
                fontSize: '13.5px', fontFamily: 'inherit', background: 'var(--white, #fff)',
            },
        });
        let tmr = null;
        searchInp.addEventListener('input', () => {
            clearTimeout(tmr);
            tmr = setTimeout(() => { wiz.search = searchInp.value; repaintCatalog({ toTop: true }); }, 180);
        });
        // category chips
        const chipsEl = h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });
        // CATALOG_COMPACT_V1 (2026-11-14, владелец со снимком каталога: «services are looking big
        // enough, is it possible to make them little compact») — строки плотнее: меньше
        // промежуток, отступы и кнопка; на экран входит заметно больше услуг.
        const listEl = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } });
        // CATALOG_STICKY_HEAD_V1 — поиск и категории ПРИЛИПАЮТ к верху колонки.
        // Раньше они уезжали вместе со списком: на ноутбуке (а с масштабом ОС
        // 125–150% высоты остаётся ~430px) каталог прокручен почти всегда, и
        // чтобы сменить категорию приходилось возвращаться в самое начало.
        // Фон непрозрачный — иначе строки услуг просвечивали бы под ними.
        // WIZ_TEMPLATES_LOCAL_V1 — «Выбрать шаблон» делит строку с поиском: набор
        // услуг чаще повторяется, чем придумывается заново, и начинать с готового
        // списка быстрее, чем искать те же пять позиций каждый раз.
        const tplPickBtn = h('button', {
            class: 'btn btn-outline', type: 'button',
            style: { flex: 'none', whiteSpace: 'nowrap', height: '40px' },
            onclick: () => openTemplatePicker(),
        }, Icon('Layers', { size: 14 }), ' Выбрать шаблон');
        root.appendChild(h('div', {
            style: {
                position: 'sticky', top: '0', zIndex: '5',
                background: 'var(--ink-25, #f6f8f9)',
                paddingBottom: '10px', marginBottom: '2px',
                display: 'flex', flexDirection: 'column', gap: '10px',
            },
        }, h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
            h('div', { style: { flex: '1 1 auto', minWidth: 0 } }, searchInp), tplPickBtn), chipsEl));
        root.appendChild(listEl);

        // SCROLL_KEEP_V1 — paintList() очищает список внутри скроллера, и позиция
        // схлопывается к нулю. Сохраняем её: выбор врача, дня и времени происходит
        // прямо в строке услуги, и список не должен уезжать из-под курсора.
        // toTop:true — для смены поиска/категории: там список другой, начинаем сверху.
        _repaintCatalog = repaintCatalog;   // TIER_CHIP_REFRESH_V1
        function repaintCatalog({ toTop = false } = {}) {
            // CATALOG_PAGE_V1 — новый поиск/категория = новый список: снова с первых 50.
            if (toTop) wiz.limit = PAGE_SIZE;
            const top = toTop ? 0 : root.scrollTop;
            paintChips();
            paintList();
            root.scrollTop = top;
        }

        function matches(s) {
            const q = wiz.search.trim().toLowerCase();
            if (q && !(s.name || '').toLowerCase().includes(q)) return false;
            if (wiz.cat !== 'Все' && categoryOf(s) !== wiz.cat) return false;
            return true;
        }

        function paintChips() {
            clear(chipsEl);
            const counts = new Map();
            for (const s of wiz.services) {
                const c = categoryOf(s);
                counts.set(c, (counts.get(c) || 0) + 1);
            }
            const chip = (label, count) => {
                const active = wiz.cat === label;
                return h('button', {
                    type: 'button',
                    onclick: () => { wiz.cat = label; repaintCatalog({ toTop: true }); },
                    style: {
                        padding: '6px 13px', borderRadius: '999px', cursor: 'pointer',
                        fontFamily: 'inherit', fontSize: '12.5px', fontWeight: 600,
                        border: '1px solid ' + (active ? 'var(--primary-400, #4bb39a)' : 'var(--ink-150, var(--ink-200))'),
                        background: active ? 'var(--primary-50)' : 'var(--white, #fff)',
                        color: active ? 'var(--primary-700)' : 'var(--ink-600)',
                    },
                }, `${label} · ${count}`);
            };
            chipsEl.appendChild(chip('Все', wiz.services.length));
            for (const c of CAT_ORDER) {
                if (counts.get(c)) chipsEl.appendChild(chip(c, counts.get(c)));
            }
        }

        function paintList() {
            clear(listEl);
            const rows = wiz.services.filter(matches);
            if (!rows.length) {
                // CATALOG_DIAG_V4 — three distinct outcomes, three distinct messages:
                // the search matched nothing, the load failed, or the catalogue
                // really is empty. Only the last one is the user's to fix.
                const msg = wiz.services.length
                    ? 'Ничего не найдено — измените поиск или категорию.'
                    : wiz.loadError
                        ? trf('Каталог не загрузился: {msg}', { msg: wiz.loadError })
                        : 'Каталог услуг пуст — добавьте услуги в настройках.';
                listEl.appendChild(h('div', { class: 'empty' }, msg));
                return;
            }
            const shown = Math.min(wiz.limit, rows.length);
            for (const s of rows.slice(0, shown)) {
                const inCart = wiz.cart.find(c => c.svc.id === s.id);
                // DUP_STOP_V1 — услуга уже назначена в визите дня: пометка. DUP_STOP_V1 (ревью M1) —
                // «Добавить» не гасится: день строки выбирают после, и на другой день это другой
                // визит; строку на день этого визита пометит смета, отказ — до записи (createVisit).
                const onVisit = inCart ? null : orderedMatch(s, orderedNow());
                const headRow = h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px' } },
                    h('div', { style: { minWidth: 0, flex: 1 } },
                        h('div', { title: [categoryOf(s), trf('{n} мин', { n: s.duration_minutes || 30 }), s.requires_doctor ? tr('нужен врач') : performerRequired(s) ? tr('нужен исполнитель') : tr('врач не требуется')].join(' · '),   // CATALOG_ONE_LINE_V1 · DIAG_ROUTE_V1 (D1) · LAB_NO_DOCTOR_V1
                            style: { fontSize: '13.5px', fontWeight: 700, lineHeight: '1.35', color: inCart ? 'var(--primary-700)' : 'var(--ink-900)' } },
                            s.name,
                            // CATALOG_DISCOUNT_BADGE_V1 — скидка на услугу при выбранной скидке, красным
                            // CATALOG_DISCOUNT_NAME_V1 (владелец: «put the name of discount to 12 symbols then wrap it») —
                            // рядом с процентом имя скидки; длиннее 12 знаков — переносится строкой ниже (CSS 12ch).
                            // CATALOG_DISCOUNT_SPLIT_V1 (владелец: «separate name and discount amount», затем
                            // «first name then discount») — два отдельных значка: сначала светлый с именем
                            // скидки, за ним красный «−10%».
                            (() => { const d = catalogDiscount(s); return d.pct > 0 ? [
                                d.name ? h('span', { class: 'svc-disc-name', title: d.name }, d.name) : null,
                                h('span', { class: 'svc-disc-badge', title: tr('Скидка на эту услугу'), dataset: { discBadge: String(d.pct) } }, '−' + d.pct + '%')] : null; })(),
                            inCart ? (recommendMode ? ' — ' + tr('рекомендовано') : performerRequired(inCart.svc) && !inCart.doctorId ? ' — выберите врача' : ' — добавлено') : '',   // DIAG_ROUTE_V1 (D1) · LAB_NO_DOCTOR_V1 · DOCTOR_RECOMMEND_V1
                            // CRM_CONVERT_V1 — услуга пришла из заявки колл-центра
                            inCart && inCart.fromCrm
                                ? h('span', { style: { marginLeft: '8px', padding: '2px 8px', borderRadius: '999px', fontSize: '12.5px', fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase', background: 'var(--teal-50, #e0f2f1)', color: 'var(--teal-700, #00796b)', verticalAlign: 'middle' } }, 'из заявки')
                                : null,
                            // DUP_STOP_V1 — уже назначено в визите дня (у консультации — у кого)
                            onVisit
                                ? h('span', { dataset: { orderedTag: '' }, style: { marginLeft: '8px', fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-500)' } }, ' — ', orderedLabel(onVisit))
                                : null),
                        // CATALOG_ONE_LINE_V1 (2026-11-14, владелец: «remove from the card inside service type and
                        // duration and more service can fit there») — строки «Процедуры · 30 мин · нужен врач»
                        // под именем больше нет: строка услуги в одну линию. Те же слова — подсказкой при
                        // наведении на имя (title выше), а выбор врача по-прежнему открывается под строкой.
                    ),
                    h('span', { class: 'num', style: { fontSize: '13.5px', fontWeight: 700, color: 'var(--ink-900)', whiteSpace: 'nowrap' } },
                        fmtPrice(s.price), ' сум'),
                    inCart
                        ? h('button', {
                            class: 'btn btn-sm', type: 'button',
                            style: { borderRadius: '999px', minWidth: '80px', height: '28px', color: 'var(--crit-600, #dc2626)', fontWeight: 700 },
                            onclick: async () => { if (await removeCartLine(inCart)) { repaintRail(); repaintCatalog(); } },   // CRM_LINK_ALL_V1 (R7a) · WAIT_REG_V1 — с причиной
                        }, 'убрать')
                        : h('button', {
                            class: 'btn btn-primary btn-sm', type: 'button',
                            style: { borderRadius: '999px', minWidth: '88px', height: '28px' },   // CATALOG_COMPACT_V1
                            onclick: () => {
                                addToCart(s);
                                // SALE_PACKAGE_V1 — акция на услугу едет со строкой, как у «Выбрать шаблон»
                                const sale = wiz.salePkg && wiz.salePkg.get(s.id);
                                const added = sale ? wiz.cart.find(c => c.svc.id === s.id && !c.package) : null;
                                if (added) { added.package = cartPackage(sale, s.id); repaintRail(); }
                                repaintCatalog();
                                // SCROLL_KEEP_V1 — планировщик разворачивается ПОД
                                // строкой и может оказаться за нижним краем.
                                // 'nearest' не двигает то, что и так видно целиком.
                                const row = listEl.querySelector(`[data-svc-row="${s.id}"]`);
                                if (row) row.scrollIntoView({ block: 'nearest' });
                            },
                        }, recommendMode ? tr('Рекомендовать') : 'Добавить'),   // DOCTOR_RECOMMEND_V1
                );
                listEl.appendChild(h('div', {
                    dataset: { svcRow: String(s.id) },   // SCROLL_KEEP_V1 — якорь строки после перерисовки
                    style: {
                        background: 'var(--white, #fff)',
                        border: inCart ? '1px dashed var(--primary-300, #7fcbb8)' : '1px solid var(--ink-100)',
                        borderRadius: '9px', padding: '5px 12px',   // CATALOG_COMPACT_V1 — было 12px 16px; CATALOG_ONE_LINE_V1 — 5px
                    },
                    // DOC_FIRST_V1 — без врача нет и планировщика.
                    // DATE_ONLY_V1 — услуге без врача время не нужно: только дата.
                }, headRow, !inCart || recommendMode ? null : (inCart.booked ? bookedPanel(inCart) : s.requires_doctor ? schedulePanel(inCart) : datePanel(inCart))));   // CRM_LINK_ALL_V1 — bookedPanel · DOCTOR_RECOMMEND_V1 — у рекомендации ни врача, ни дня
            }
            // CATALOG_PAGE_V1 — «хвост» списка за кнопкой: сколько показано,
            // сколько осталось. Порция та же — PAGE_SIZE.
            if (rows.length > shown) {
                listEl.appendChild(h('div', {
                    style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px', padding: '4px 0 2px' },
                },
                    h('button', {
                        class: 'btn btn-sm', type: 'button',
                        style: { borderRadius: '999px', minWidth: '180px', fontWeight: 600 },
                        onclick: () => { wiz.limit += PAGE_SIZE; repaintCatalog(); },
                    }, trf('Показать ещё {n}', { n: Math.min(PAGE_SIZE, rows.length - shown) })),
                    h('span', { class: 'muted', style: { fontSize: '12.5px' } },
                        trf('показано {shown} из {total}', { shown, total: rows.length })),
                ));
            }
            // DATE_ONLY_V1 — услуга без врача (лаборатория, забор, справка) не
            // занимает слот в расписании: у неё есть только ДЕНЬ, без времени.
            // CRM_LINK_ALL_V1 (повторное ревью денег, S2 / S2c) — СТРОКА «ИЗ ЗАПИСИ»: ДЕНЬ,
            // ВРЕМЯ И ВРАЧ — КАК В КАЛЕНДАРЕ. Мастер её не вставляет второй раз (её номер
            // идёт в счёт и в талон), поэтому менять их здесь нельзя: другой день оставлял
            // строку в визите записи и вставлял вторую (две услуги), другой врач — счёт и
            // талон на строку прежнего врача. Перенос и смена врача — в календаре.
            function bookedPanel(line) {
                const doc = line.doctorId ? wiz.doctors.find(d => String(d.id) === String(line.doctorId)) : null;
                const when = line.when ? new Date(line.when) : null;
                const dayTxt = when ? (when.getDate() + ' ' + monthName(when.getMonth()) + (line.dateOnly ? '' : ', ' + fmtSlot(when.getTime()))) : '—';
                return h('div', {
                    'data-booked-locked': String(line.booked.vsId),
                    style: { display: 'flex', alignItems: 'center', gap: '6px 10px', flexWrap: 'wrap', marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed var(--ink-150, var(--ink-200))', fontSize: '12.5px' },
                },
                    h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 700, color: 'var(--ink-800)' } },
                        Icon('Lock', { size: 12 }), dayTxt),
                    doc ? h('span', { style: { fontWeight: 600, color: 'var(--ink-800)' } }, doc.full_name || doc.username || '') : null,
                    h('span', { class: 'muted' }, tr('Перенос записи — в календаре')),
                    doc ? h('span', { class: 'muted' }, tr('Врач записи — чтобы сменить, уберите строку и добавьте услугу заново')) : null);
            }

            function datePanel(line) {
                const dateInp = h('input', {
                    type: 'date', value: (line.when || '').slice(0, 10) || isoDay(line.ui.day),
                    style: { padding: '7px 9px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '12.5px', background: 'var(--white, #fff)' },
                });
                dateInp.addEventListener('change', () => {
                    if (!dateInp.value) { dateInp.value = isoDay(line.ui.day); return; }
                    line.ui.day = new Date(dateInp.value + 'T00:00:00').getTime();
                    line.when = dateInp.value + 'T00:00';
                    repaintRail();
                });
                // DIAG_ROUTE_V1 (D1, решение владельца 2026-11-03) — услуге кабинета врача
                // (всё, кроме групп «Лаборатория» и «Процедуры») исполнитель нужен и
                // без времени: строка без исполнителя не видна ни одному врачу
                // (SERVICE_SCOPE_V3). Список — отмеченные услуге в «Услугах и ставках»,
                // иначе все врачи; один кандидат выбирается сам (addToCart).
                // LAB_NO_DOCTOR_V1 — выбор исполнителя у услуги кабинета: обязательный (performerRequired)
                // или по желанию (анализ, оставленный в «Консультациях», — из отмеченных); у анализа и
                // процедуры выбора нет (ревью I-1).
                const perf = (performerRequired(line.svc) || (goesToCabinet(line.svc) && doctorsForService(line.svc.id).length)) ? performerSelect(line) : null;
                return h('div', {
                    style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed var(--ink-150, var(--ink-200))' },
                }, h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Дата'),
                    dateInp,
                    perf ? h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Исполнитель') : null,
                    perf,
                    h('span', { class: 'muted', style: { fontSize: '12.5px' } }, perf ? 'время не требуется — запись на день' : 'время не требуется — услуга без врача'),
                    perf && !line.doctorId ? h('span', { style: { fontSize: '12.5px', color: 'var(--crit-600, #dc2626)' } }, 'выберите исполнителя') : null);
            }

            // DIAG_ROUTE_V1 (D1) — выбор исполнителя строки «на дату» (без слота).
            function performerSelect(line) {
                const pool = doctorsForService(line.svc.id);
                const sel = h('select', {
                    'data-performer-for': String(line.svc.id),
                    style: { padding: '7px 9px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '12.5px', background: 'var(--white, #fff)', maxWidth: '220px' },
                },
                    h('option', { value: '' }, pool.length ? '— выберите врача —' : 'нет врачей для этой услуги'),
                    ...pool.map(d => h('option', { value: String(d.id) }, (d.full_name || d.username || '') + (d.specialty ? ' · ' + d.specialty : ''))));
                sel.value = line.doctorId ? String(line.doctorId) : '';
                sel.addEventListener('change', () => {
                    line.doctorId = sel.value ? Number(sel.value) : null;
                    refreshTiers();
                    repaintRail(); repaintCatalog();
                });
                return sel;
            }

            // SCHED_V1_COMPACT — компактный планировщик: три дропдауна в одну строку
            // (врач → день → время) + краткое резюме. Занятость и график те же.
            function schedulePanel(line) {
                const selStyle = { padding: '7px 9px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '12.5px', background: 'var(--white, #fff)', maxWidth: '190px' };

                // --- врач: комбобокс с поиском (печатайте фамилию — список фильтруется) ---
                const selDoc = wiz.doctors.find(d => d.id === line.doctorId) || null;
                const docWrap = h('div', { style: { position: 'relative', flex: '0 0 auto' } });
                const docInp = h('input', {
                    type: 'text', placeholder: 'Врач — поиск…',
                    value: selDoc ? selDoc.full_name : '',
                    style: { ...selStyle, width: '200px', maxWidth: '200px', boxSizing: 'border-box' },
                });
                const docList = h('div', {
                    style: {
                        position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 60,
                        minWidth: '230px', maxHeight: '220px', overflow: 'auto',
                        background: 'var(--white, #fff)', border: '1px solid var(--ink-200)',
                        borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.12)', display: 'none',
                    },
                });
                const pickDoc = (d) => {
                    line.doctorId = d.id; line.when = null;
                    if (d.scheduling_mode === 'live_queue') { repaintRail(); repaintCatalog(); return; }   // LIVE_QUEUE_V1
                    autoPickSlot(line).then(() => { repaintRail(); repaintCatalog(); });
                };
                const paintDocList = () => {
                    clear(docList);
                    const q = docInp.value.trim().toLowerCase();
                    // SVC_DOCTORS_V1 — пул кандидатов: только назначенные на услугу
                    const pool = doctorsForService(line.svc.id);
                    // открытие с уже выбранным именем показывает весь список
                    const rows = (selDoc && docInp.value === selDoc.full_name) ? pool
                        : pool.filter(d => !q || (d.full_name || '').toLowerCase().includes(q));
                    if (!rows.length) {
                        docList.appendChild(h('div', { class: 'muted', style: { padding: '10px 12px', fontSize: '12.5px' } },
                            pool.length ? 'Не найдено'
                                : 'Нет врачей, назначенных на эту услугу — отметьте её врачу в Сотрудники → «Услуги и ставки».'));
                        return;
                    }
                    for (const d of rows) {
                        const active = d.id === line.doctorId;
                        docList.appendChild(h('div', {
                            onmousedown: (e) => { e.preventDefault(); pickDoc(d); },
                            onmouseenter: (e) => { e.currentTarget.style.background = 'var(--ink-25, #f6f8f9)'; },
                            onmouseleave: (e) => { e.currentTarget.style.background = active ? 'var(--primary-25, #f2faf8)' : ''; },
                            style: {
                                padding: '9px 12px', cursor: 'pointer', fontSize: '13.5px',
                                fontWeight: active ? 700 : 500,
                                color: active ? 'var(--primary-700)' : 'var(--ink-800)',
                                background: active ? 'var(--primary-25, #f2faf8)' : '',
                            },
                        }, d.full_name));
                    }
                };
                docInp.addEventListener('focus', () => { paintDocList(); docList.style.display = ''; docInp.select(); });
                docInp.addEventListener('input', () => { paintDocList(); docList.style.display = ''; });
                docInp.addEventListener('blur', () => {
                    setTimeout(() => {
                        docList.style.display = 'none';
                        docInp.value = (wiz.doctors.find(d => d.id === line.doctorId) || {}).full_name || '';
                    }, 150);
                });
                docWrap.appendChild(docInp);
                docWrap.appendChild(docList);

                // LIVE_QUEUE_V1 — врач живой очереди: без календаря и времени
                const liveQ = line.doctorId ? isLiveQueueDoc(line.doctorId) : false;

                // --- день: мини-календарь (SCHED_CAL_V1) ---
                const d0 = new Date(); d0.setHours(0, 0, 0, 0);
                if (line.ui.calShift === undefined) line.ui.calShift = 0;   // 0 = текущий месяц, 1 = следующий
                const selDate = new Date(line.ui.day);
                const dayLabelBtn = (line.ui.day === d0.getTime() ? tr('Сегодня') : selDate.getDate() + ' ' + monthName(selDate.getMonth()).slice(0, 3)) +
                    (line.doctorId ? ' · ' + trf('{n} окн.', { n: slotsForDay(line, line.ui.day).length }) : '');
                const dayWrap = h('div', { style: { position: 'relative', flex: '0 0 auto' } });
                const dayBtn = h('button', {
                    type: 'button', disabled: line.doctorId ? null : true,
                    style: { ...selStyle, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', opacity: line.doctorId ? 1 : 0.5 },
                }, Icon('Calendar', { size: 13 }), dayLabelBtn);
                const calPop = h('div', {
                    style: {
                        position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 60,
                        width: '252px', background: 'var(--white, #fff)', border: '1px solid var(--ink-200)',
                        borderRadius: '12px', boxShadow: '0 8px 24px rgba(0,0,0,0.12)', padding: '10px', display: 'none',
                    },
                });
                const paintCal = () => {
                    clear(calPop);
                    const base = new Date(d0.getFullYear(), d0.getMonth() + line.ui.calShift, 1);
                    const monthLabel = monthName(base.getMonth(), { standalone: true });   // MONTH_WORDS_V1
                    const navBtn = (txt, dis, fn) => h('button', {
                        type: 'button', disabled: dis ? true : null, onclick: fn,
                        style: { width: '26px', height: '26px', borderRadius: '8px', border: '1px solid var(--ink-200)', background: 'var(--white, #fff)', cursor: dis ? 'default' : 'pointer', opacity: dis ? 0.4 : 1, fontWeight: 700 },
                    }, txt);
                    calPop.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' } },
                        navBtn('‹', line.ui.calShift === 0, () => { line.ui.calShift = 0; paintCal(); }),
                        h('span', { style: { flex: 1, textAlign: 'center', fontSize: '13.5px', fontWeight: 800 } }, monthLabel + ' ' + base.getFullYear()),
                        navBtn('›', line.ui.calShift === 1, () => { line.ui.calShift = 1; paintCal(); }),
                    ));
                    calPop.appendChild(h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px', marginBottom: '4px' } },
                        ...['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(w =>
                            h('div', { class: 'muted', style: { textAlign: 'center', fontSize: '12.5px', fontWeight: 800 } }, w))));
                    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px' } });
                    const firstDow = (base.getDay() + 6) % 7;   // Пн = 0
                    for (let i = 0; i < firstDow; i++) grid.appendChild(h('div'));
                    const daysInMonth = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
                    const horizon = d0.getTime() + 34 * 86400000;   // предел, до которого записываем
                    // Спрашиваем сервер про дни ЭТОГО месяца и перерисовываем
                    // сетку, когда он ответит: свободное считает он, не мы.
                    const monthDays = [];
                    for (let dd = 1; dd <= daysInMonth; dd++) {
                        const ms = new Date(base.getFullYear(), base.getMonth(), dd).getTime();
                        if (ms >= d0.getTime() && ms <= horizon) monthDays.push(ms);
                    }
                    const unknown = monthDays.filter(ms => !slotDayCached(line.doctorId, isoDay(ms), lineDuration(line), { patientId: patient.id }));
                    if (line.doctorId && unknown.length) {
                        loadSlots(line, unknown).then(() => { if (calPop.style.display !== 'none') paintCal(); });
                    }
                    for (let dd = 1; dd <= daysInMonth; dd++) {
                        const dayMs = new Date(base.getFullYear(), base.getMonth(), dd).getTime();
                        const past = dayMs < d0.getTime();
                        const beyond = dayMs > horizon;
                        const free = (!past && !beyond) ? slotsForDay(line, dayMs).length : 0;
                        const disabled = past || beyond || free === 0;
                        const active = line.ui.day === dayMs;
                        grid.appendChild(h('button', {
                            type: 'button', disabled: disabled ? true : null,
                            onclick: () => {
                                line.ui.day = dayMs;
                                const fs = slotsForDay(line, dayMs);
                                // CRM_JOIN_NOT_MOVE_V1 — в этот день пациент уже записан к врачу: время записи,
                                // а не самое раннее свободное (иначе запись молча переехала бы на него).
                                const jd = joinFor(line.doctorId, isoDay(dayMs));
                                line.when = jd ? jd.when : (fs.length ? slotToLocalIso(fs[0]) : null);
                                repaintRail(); repaintCatalog();
                            },
                            title: past || beyond ? '' : (free ? trf('{n} окн.', { n: free }) : tr('нет окон')),
                            style: {
                                padding: '4px 0 3px', borderRadius: '8px', fontFamily: 'inherit',
                                border: active ? '2px solid var(--primary-600)' : '1px solid transparent',
                                background: active ? 'var(--primary-600)' : 'transparent',
                                color: active ? '#fff' : disabled ? 'var(--ink-300)' : 'var(--ink-800)',
                                cursor: disabled ? 'default' : 'pointer', textAlign: 'center',
                            },
                        },
                            h('div', { style: { fontSize: '12.5px', fontWeight: 700, lineHeight: 1.1 } }, String(dd)),
                            h('div', { style: { fontSize: '12.5px', lineHeight: 1, opacity: active ? 0.9 : 0.75, minHeight: '9px' } },
                                (!disabled || active) && free ? trf('{n} окн', { n: free }) : ''),
                        ));
                    }
                    calPop.appendChild(grid);
                };
                const closeCal = (e) => {
                    if (!dayWrap.contains(e.target)) { calPop.style.display = 'none'; document.removeEventListener('mousedown', closeCal); }
                };
                dayBtn.addEventListener('click', () => {
                    if (calPop.style.display === 'none') { paintCal(); calPop.style.display = ''; document.addEventListener('mousedown', closeCal); }
                    else { calPop.style.display = 'none'; document.removeEventListener('mousedown', closeCal); }
                });
                dayWrap.appendChild(dayBtn);
                dayWrap.appendChild(calPop);

                // --- время ---
                const slots = line.doctorId ? slotsForDay(line, line.ui.day) : [];
                const selMs = line.when ? new Date(line.when).getTime() : null;
                const timeSel = h('select', { style: { ...selStyle, maxWidth: '110px' }, disabled: slots.length ? null : true });
                if (!slots.length) timeSel.appendChild(h('option', { value: '' }, line.doctorId ? 'нет окон' : '—'));
                const grp = (label, list) => {
                    if (!list.length) return null;
                    const g = h('optgroup', { label });
                    for (const t of list) g.appendChild(h('option', { value: String(t), selected: selMs === t }, fmtSlot(t)));
                    return g;
                };
                // CRM_JOIN_NOT_MOVE_V1 (ревью M1) — в этот день пациент записан к этому врачу:
                // «в запись · 10:10» первым, другие времена — под «Перенести запись на» (те же
                // слова, что в карточке CRM). Выбор другого времени — явный перенос записи.
                const jHere = line.doctorId ? joinFor(line.doctorId, isoDay(line.ui.day)) : null;
                const jMs = jHere && jHere.head ? new Date(jHere.when).getTime() : null;
                if (jMs != null && slots.length) {
                    timeSel.style.maxWidth = '170px';   // ревью L2 — «в запись · 10:10» целиком
                    timeSel.appendChild(h('option', { value: String(jMs), selected: selMs === jMs, 'data-join': '' },
                        trf('в запись · {time}', { time: fmtSlot(jMs) })));
                    const others = slots.filter((t) => t !== jMs);
                    if (others.length) timeSel.appendChild(h('optgroup', { label: tr('Перенести запись на'), 'data-move-group': '' },
                        ...others.map((t) => h('option', { value: String(t), selected: selMs === t }, fmtSlot(t)))));
                } else {
                    const gs = [grp('Утро', slots.filter(t => new Date(t).getHours() < 12)),
                                grp('День', slots.filter(t => { const hh = new Date(t).getHours(); return hh >= 12 && hh < 17; })),
                                grp('Вечер', slots.filter(t => new Date(t).getHours() >= 17))].filter(Boolean);
                    for (const g of gs) timeSel.appendChild(g);
                }
                timeSel.addEventListener('change', () => {
                    if (timeSel.value) { line.when = slotToLocalIso(Number(timeSel.value)); repaintRail(); repaintCatalog(); }
                });

                // --- резюме ---
                let summary = null;
                if (liveQ) {
                    summary = h('span', {
                        style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--primary-700)', background: 'var(--primary-25, #f2faf8)', border: '1px solid var(--primary-200, #bfe3d8)', borderRadius: '999px', padding: '6px 12px', whiteSpace: 'nowrap' },
                    }, 'Живая очередь — приём без записи');
                } else if (line.when) {
                    const t = new Date(line.when);
                    const dur = Number(line.svc.duration_minutes) || 30;
                    const end = new Date(t.getTime() + dur * 60000);
                    summary = h('span', { class: 'muted', style: { fontSize: '12.5px', whiteSpace: 'nowrap' } },
                        fmtSlot(t.getTime()) + '–' + fmtSlot(end.getTime()) + ' · ' + trf('{n} мин', { n: dur }));
                } else if (line.svc.requires_doctor && !line.doctorId) {
                    summary = h('span', { style: { fontSize: '12.5px', color: 'var(--crit-600, #dc2626)', whiteSpace: 'nowrap' } }, 'выберите врача');
                }

                // PICK_DAY_V1 — сегодня у врача времени нет: пометка и выбор дня
                // прямо под строкой; «Выбрать день» открывает тот же календарь.
                const openCal = () => { if (calPop.style.display === 'none') dayBtn.click(); };
                if (line.ui.openCal) { line.ui.openCal = false; setTimeout(openCal, 0); }
                const noToday = !liveQ && needsDay(line) ? noTodayControls(line, openCal) : null;

                return h('div', { style: { marginTop: '10px', borderTop: '1px dashed var(--ink-100)', paddingTop: '10px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
                    docWrap, ...(liveQ ? [] : [dayWrap, timeSel]), summary, noToday);
            }

            if (rows.length > 200) {
                listEl.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '8px 4px' } },
                    trf('Показаны первые 200 из {n} — уточните поиск.', { n: rows.length })));
            }
        }

        repaintCatalog();
    }

    // ---------------------------------------------------------------------
    // WIZARD_ONE_ENGINE_V1 — «когда врач свободен» СПРАШИВАЕТСЯ У СЕРВЕРА.
    //
    // Здесь стояла своя реализация: dayWindow разбирала users.working_hours,
    // slotsForDay перебирала день шагом 30 минут, loadBusy тянула визиты на 35
    // дней. Она расходилась с календарём в трёх местах сразу, и все три видел
    // регистратор, а не разработчик:
    //   • ФОРМА ГРАФИКА. Читалась только форма {on, from, to} (экран
    //     «Сотрудники»). Карточка сотрудника пишет {enabled, from, to,
    //     lunch…} — у врача, заведённого карточкой, мастер графика НЕ ВИДЕЛ и
    //     предлагал 09:00–18:00 всем подряд, включая выходные.
    //   • ОБЕД. Его вводят в карточке сотрудника, и мастер его не вычитал.
    //   • ОКНО ПО УМОЛЧАНИЮ. Мастер — 09:00–18:00, календарь — 08:00–20:00.
    //
    // Реализация на весь продукт теперь одна: server/services/rpc/slot-engine.js,
    // спрашивают её через calendar_slots. Клиент кэша и вызова — общий с
    // подбором услуг (service-picker-modal.js), чтобы два мастера, открытые
    // один поверх другого, видели одинаковое.
    // ---------------------------------------------------------------------
    // RU_DOW объявлен выше первого paint() — см. TDZ_FIX_V2.

    // TDZ_FIX_V3 (2026-09-21) — ОБЪЯВЛЕНИЕ, А НЕ const. Та же ловушка, что
    // RU_DOW и _lastPaintedStep выше: мастер, открытый из CRM с предзаполненной
    // услугой (presetServiceIds), рисует смету ДО того, как исполнение доходит
    // сюда, — и если на услугу назначен ровно один врач, addToCart выбирает
    // его сама, а планировщик строки тут же спрашивает slotsForDay →
    // lineDuration. С `const` это был ReferenceError «before initialization»,
    // отклонявший весь openVisitWizard: окно оставалось нарисованным
    // наполовину, а отказ уходил в unhandled rejection. Объявление функции
    // поднимается на всю область и доступно с первой отрисовки.
    function lineDuration(line) { return Math.max(5, Number(line.svc.duration_minutes) || 30); }

    /** Прогреть у сервера дни врача для этой строки (по местным полуночам ms). */
    async function loadSlots(line, dayMsList) {
        if (!line.doctorId) return;
        await primeSlotDays(line.doctorId, dayMsList.map(isoDay), lineDuration(line), { patientId: patient.id });
    }

    /** Прогреть горизонт автоподбора: 14 дней от сегодня. */
    async function loadBusy(line) {
        const d0 = new Date(); d0.setHours(0, 0, 0, 0);
        await loadSlots(line, Array.from({ length: 14 }, (_, i) => d0.getTime() + i * 86400000));
    }

    /**
     * Свободные начала дня (ms) — список сервера, плюс время, уже занятое
     * ДРУГИМИ строками этой же сметы: их в базе ещё нет, поэтому знать о них
     * сервер не может.
     * SLOT_PACK_EXTRA_BUSY_V1 — строки сметы — занятость, и начала пакуются
     * заново тем же правилом, что у сервера (shared/slot-pack.js): вторая
     * услуга к тому же врачу встаёт сразу за первой, без дыры.
     */
    function slotsForDay(line, dayStart) {
        if (!line.doctorId) return [];
        const dayIso = isoDay(dayStart);
        const dur = lineDuration(line);
        const day = slotDayCached(line.doctorId, dayIso, dur, { patientId: patient.id });
        if (!day) return [];
        const base = new Date(dayStart); base.setHours(0, 0, 0, 0);
        const taken = wiz.cart
            .filter(c => c !== line && c.doctorId === line.doctorId && c.when && !c.dateOnly && isoDay(new Date(c.when).getTime()) === dayIso)
            .map(c => { const s = Math.round((new Date(c.when).getTime() - base.getTime()) / 60000); return { from: s, to: s + lineDuration(c) }; });
        const free = freeStartMinutes(day, dur, taken)
            .map(m => base.getTime() + m * 60000);
        // BOOKED_JOIN_V1 — время записи пациента к этому врачу в этот день — тоже выбор:
        // услуга ложится в запись, своего слота ей не нужно (его держит запись).
        const join = joinFor(line.doctorId, dayIso);
        if (join) {
            const t = new Date(join.when).getTime();
            if (Number.isFinite(t) && !free.includes(t)) return [...free, t].sort((a, b) => a - b);
        }
        return free;
    }

    /** BOOKED_JOIN_V1 — запись пациента к врачу в местный день dayIso (или null). */
    function joinFor(doctorId, dayIso) {
        return bookedJoinFor(wiz.bookings, doctorId, dayIso);
    }
    /** BOOKED_JOIN_V1 — новая строка врача стоит на времени записи пациента к нему: она идёт В запись. */
    function ridesBooking(c) {
        if (!c || c.booked || c.dateOnly || !c.doctorId || !c.when) return false;
        const j = joinFor(c.doctorId, String(c.when).slice(0, 10));
        return !!(j && j.when === c.when);
    }

    /** CRM_LINK_ALL_V1 (R7a) — строка «из записи» с прежним временем: её слот уже занят записью. */
    function bookedKeepsSlot(c) {
        return !!(c && c.booked && c.when === c.booked.when) || ridesBooking(c);   // BOOKED_JOIN_V1 — и строка, идущая в запись
    }

    /** Строка дня, которая ЗАНИМАЕТ ВРЕМЯ ВРАЧА: с врачом, со слотом, не живая очередь. */
    function headTimedLine(lines) {
        return (lines || [])
            .filter(c => c.doctorId && c.when && !c.dateOnly && !isLiveQueueDoc(c.doctorId))
            .sort((a, b) => String(a.when).localeCompare(String(b.when)))[0] || null;
    }

    /**
     * WIZARD_ONE_ENGINE_V1 — свободно ли выбранное время. Спрашивается У ТОГО ЖЕ
     * СЕРВЕРА, что рисует календарь, и ДО первой записи в базу: отказ не должен
     * оставлять ни визита, ни услуги, ни счёта.
     *
     * Проверяется ГОЛОВНАЯ строка дня — та, что становится временем визита.
     * Остальные услуги дня ложатся строками visit_services со своим
     * scheduled_at и времени врача в календаре не занимают: отказывать за них
     * значило бы запрещать то, что система и не бронирует.
     *
     * Возвращает Map<'YYYY-MM-DD', причина|null> — или null, если регистратор
     * отказался от экстренной записи (тогда не создаётся вообще ничего).
     */
    async function gateDaySlots(byDay) {
        forgetSlots();   // пока заполняли смету, время могли занять
        const out = new Map();
        for (const [day, lines] of [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
            const head = headTimedLine(lines.filter(c => !bookedKeepsSlot(c)));   // CRM_LINK_ALL_V1 (R7a) — слот записи уже её
            if (!head) continue;
            const dur = lineDuration(head);
            const start = new Date(head.when);
            const dayIso = isoDay(start.getTime());
            const startMin = start.getHours() * 60 + start.getMinutes();
            // patientId — собственный визит пациента в этот день не должен
            // закрывать ему же время: сервер его вычитает (EXCLUDE_OWN_VISIT_V1),
            // и ensure_visit ниже проверяет ровно так же. Без этого экран просил
            // бы причину экстренной записи там, где сервер бы не отказал.
            const data = await loadSlotDay(head.doctorId, dayIso, dur, { patientId: patient.id });
            if (!data) continue;   // сервер не ответил — решать ему же при записи
            // SLOT_PACK_V1 — «помещается», а не «есть в списке»: соседняя запись
            // сдвигает упакованные начала, и выбранное время, которого в новом
            // списке уже нет, может оставаться свободным.
            if (startFitsDay(data, dur, startMin)) continue;

            const doc = wiz.doctors.find(x => x.id === head.doctorId) || {};
            const docName = doc.full_name || doc.username || '—';
            const clash = (data.busy || []).find(b => {
                const from = hhmmToMin(b.from), to = hhmmToMin(b.to);
                return startMin < to && from < startMin + dur;
            });
            if (!clash) {
                // Не занято, а НЕРАБОЧЕЕ (график, обед, часы клиники). Экстренная
                // запись такое не лечит: врача в это время в клинике нет.
                toast(trf('{doctor} в это время не принимает — выберите время из списка.', { doctor: docName }), 'fail');
                return null;
            }
            const text = bookErrorText({ code: 'slot_taken', params: { doctor: docName, from: clash.from, to: clash.to } });
            const reason = await askEmergencyReason(text);
            if (!reason) return null;
            out.set(day, reason);
        }
        return out;
    }

    // LIVE_QUEUE_V1 — врач с «Живой очередью» принимает без записи: слоты
    // не выбираются, услуга идёт без времени (кассир/очередь решают на месте).
    function isLiveQueueDoc(docId) {
        const d = wiz.doctors.find(x => x.id === docId);
        return !!(d && d.scheduling_mode === 'live_queue');
    }
    // DOC_FIRST_V1 — врачебная услуга попадает в СМЕТУ только после выбора врача.
    function visibleCart() {
        return wiz.cart.filter(c => !c.svc.requires_doctor || c.doctorId);
    }

    // PICK_DAY_V1 (решение владельца 2026-11-02) — АВТОВЫБОР ТОЛЬКО НА СЕГОДНЯ.
    // Прежде здесь брался первый свободный слот за 14 дней: вечером, в выходной
    // врача или при занятом дне строка молча уезжала на завтра, услуги без врача
    // оставались сегодня, и смета делилась на два визита и два счёта (шапка
    // views/pick-day.js). Теперь: есть время сегодня — первое сегодняшнее; нет —
    // у строки нет ни дня, ни времени и метка ui.noToday: «Ближайшее: …» и
    // «Выбрать день» (noTodayControls), шаг не пройти (nextBlockReason).
    // 14 дней по-прежнему прогреваются — из них считается «Ближайшее».
    async function autoPickSlot(line) {
        await loadBusy(line);   // прогреть у сервера 14 дней: «Ближайшее» ищется в них
        if (line.booked) return;   // CRM_LINK_ALL_V1 (ред. 2) — у строки «из записи» время записи
        const d0 = new Date(); d0.setHours(0, 0, 0, 0);
        // BOOKED_JOIN_V1 — пациент сегодня уже записан к этому врачу: услуга идёт в ту же
        // запись, на её время — свободное окно не ищется (запись его и держит).
        await wiz.bookingsReady;
        const join = joinFor(line.doctorId, isoDay(d0.getTime()));
        if (join) { line.ui.day = d0.getTime(); line.when = join.when; line.ui.noToday = false; return; }
        const today = slotsForDay(line, d0.getTime());
        line.ui.day = d0.getTime();
        if (today.length) { line.when = slotToLocalIso(today[0]); line.ui.noToday = false; return; }
        line.when = null;
        line.ui.noToday = true;
    }

    /** PICK_DAY_V1 — ближайшее свободное время строки ПОСЛЕ сегодня (в прогретых 14 днях): { day, ms } или null. */
    function nearestSlot(line) {
        const d0 = new Date(); d0.setHours(0, 0, 0, 0);
        const days = Array.from({ length: 13 }, (_, i) => d0.getTime() + (i + 1) * 86400000);
        const hit = nearestFree(days.map(isoDay), (iso) => slotsForDay(line, new Date(iso + 'T00:00:00').getTime())
            .map((ms) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); }));
        if (!hit) return null;
        // CRM_JOIN_NOT_MOVE_V1 — в ближайший день пациент записан к этому врачу: «Ближайшее» — время записи.
        const jn = joinFor(line.doctorId, hit.iso);
        const jm = jn ? /T(\d{2}):(\d{2})$/.exec(String(jn.when)) : null;
        if (jm) hit.min = Number(jm[1]) * 60 + Number(jm[2]);
        const day = new Date(hit.iso + 'T00:00:00').getTime();
        return { day, iso: hit.iso, min: hit.min, ms: day + hit.min * 60000 };
    }

    /** PICK_DAY_V1 — «Ближайшее»: поставить строке ближайший слот. false — его нет. */
    function pickNearest(line) {
        const n = nearestSlot(line);
        if (!n) return false;
        line.ui.day = n.day;
        line.when = slotToLocalIso(n.ms);
        line.ui.noToday = false;
        return true;
    }

    /** PICK_DAY_V1 — у врачебной строки нет времени сегодня, и день ещё не выбран. */
    function needsDay(c) {
        return !!(c && c.ui && c.ui.noToday && !c.when && c.doctorId && !c.booked && !isLiveQueueDoc(c.doctorId));
    }

    /**
     * PICK_DAY_V1 — красная пометка строки и две кнопки: «Ближайшее: вт 3 ноября
     * 09:00» ставит ближайший слот, «Выбрать день» открывает календарь врача
     * (onPickDay — у каталога свой, у сметы свой).
     */
    function noTodayControls(line, onPickDay) {
        const near = nearestSlot(line);
        const after = () => { refreshTiers(); repaintRail(); if (wiz.step === 1) paint(); };
        return h('div', {
            'data-no-today': String(line.svc.id),
            style: { flexBasis: '100%', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '6px', padding: '8px 10px', borderRadius: '10px', background: 'var(--crit-50, #fef2f2)', border: '1px solid var(--crit-200, #fecaca)' },
        },
            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 700, color: 'var(--crit-700, #b91c1c)' } },
                Icon('Warning', { size: 13 }), noFreeText(true)),
            near ? h('button', {
                class: 'btn btn-sm btn-primary', type: 'button', 'data-pick-nearest': String(line.svc.id),
                onclick: () => { pickNearest(line); after(); },
            }, nearestButtonText(near.iso, near.min)) : null,
            h('button', {
                class: 'btn btn-sm btn-outline', type: 'button', 'data-pick-day': String(line.svc.id),
                onclick: onPickDay,
            }, Icon('Calendar', { size: 13 }), ' ', tr('Выбрать день')));
    }

    /** PICK_DAY_V1 — дни сметы (местные), по которым её разложит createVisit. */
    function cartDays() {
        return [...new Set(visibleCart().map((c) => lineDay(c)).filter(Boolean))].sort();
    }

    /** PICK_DAY_V1 — день, к которому «Всё на один день» сводит строки без врача: день головной строки врача. */
    function oneDayTarget() {
        const head = headTimedLine(visibleCart());
        return head ? String(head.when).slice(0, 10) : null;
    }

    /** PICK_DAY_V1 — есть ли что сводить: строка без врача (не «из записи») на другом дне, чем строка врача. */
    function canMoveToOneDay() {
        const day = oneDayTarget();
        return !!day && visibleCart().some((c) => c.dateOnly && !c.booked && lineDay(c) !== day);
    }

    /** PICK_DAY_V1 — «Всё на один день»: строки без врача переходят на день строки врача. */
    function moveAllToOneDay() {
        const day = oneDayTarget();
        if (!day) return;
        for (const c of wiz.cart) {
            if (!c.dateOnly || c.booked) continue;   // строку «из записи» переносит только календарь
            c.when = day + 'T00:00';
            c.ui.day = new Date(day + 'T00:00:00').getTime();
        }
        refreshTiers();
        repaintRail();
        if (wiz.step === 1) paint();
    }

    function slotToLocalIso(ms) {
        const d = new Date(ms);
        const p = (x) => String(x).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    }
    function fmtSlot(ms) { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
    function isoDay(ms) { return slotToLocalIso(ms).slice(0, 10); }   // DATE_ONLY_V1
    function dayLabel(ms) {
        const d = new Date(ms); const today = new Date(); today.setHours(0, 0, 0, 0);
        return d.getTime() === today.getTime() ? 'СЕГОДНЯ' : RU_DOW[d.getDay()];
    }

    // SINGLE_PER_VISIT_V1 — консультации, лаборатория, диагностика и прочие
    // услуги добавляются в визит только один раз (qty всегда 1). Повторное
    // количество разрешено только процедурам: type='procedure' из Настроек →
    // Услуги, либо процедурное имя — фолбэк для записей, где тип ещё не
    // проставлен (колонка по умолчанию 'consultation').
    function isMultiQty(s) {
        if (s.type === 'procedure') return true;
        return /процедур|инъекц|укол|капельниц|массаж|физио|перевязк/i.test(s.name || '');
    }

    function addToCart(svc) {
        const item = wiz.cart.find(c => c.svc.id === svc.id);
        if (item && item.booked) {
            // CRM_LINK_ALL_V1 (редакция 2) — строка «из записи» уже в визите: ни второй строки,
            // ни прибавленного количества (его некому было бы выставить).
            toast(trf('«{name}» уже из записи — вторая строка не нужна.', { name: svc.name }), 'info');
            return;
        }
        if (item) {
            if (!isMultiQty(svc)) {
                toast(trf('«{name}» уже в смете — эту услугу можно добавить только один раз за визит.', { name: svc.name }), 'info');
                return;
            }
            item.qty += 1;
            repaintRail();
            return;
        }
        // DUP_STOP_V1 (ревью M1) — услугу, уже назначенную в визите дня, смета берёт: день
        // строки ещё не выбран (на другой день — другой визит). Строку на день этого визита
        // смета помечает «уже назначено» (orderedFor), отказ — до записи (createVisit).
        const d0 = new Date(); d0.setHours(0, 0, 0, 0);
        if (recommendMode) {   // DOCTOR_RECOMMEND_V1 — врача, день и время выберет регистратура при оформлении
            wiz.cart.push({ svc, qty: 1, doctorId: null, when: null, recommendOnly: true, ui: { day: d0.getTime(), pickDoc: false } });
            repaintRail();
            return;
        }
        const line = { svc, qty: 1, doctorId: null, when: null, ui: { day: d0.getTime(), pickDoc: false } };
        // DATE_ONLY_V1 — услуге без врача слот не нужен: только день, по
        // умолчанию сегодняшний. dateOnly отличает её от записи на время.
        if (!svc.requires_doctor) { line.dateOnly = true; line.when = isoDay(d0.getTime()) + 'T00:00'; }
        wiz.cart.push(line);
        refreshTiers();   // VISIT_TIER_PRICING_V1
        // SCHED_V1 + SVC_DOCTORS_V1 — если на услугу назначен ровно один врач,
        // выбираем его и ближайший слот сами; иначе регистратор выбирает из
        // назначенных на услугу.
        // DIAG_ROUTE_V1 (3.22.0, ревью I-1) — сам ставится исполнитель только услуге, которой он
        // нужен (needsPerformer), — как в быстрой регистрации. Анализ, отмеченный одному лаборанту,
        // и процедура, отмеченная одной медсестре, молча исполнителя не получают: процедуру берёт
        // тот, кто её делает (PROC_SCOPE_V1), а талон не уходит в линию одной медсестры.
        // DIAG_ROUTE_V1 (ревью S4 H-1) — но ВРАЧ, единственный отмеченный процедуре или анализу
        // (ЛОР «Кукушка»), ставится сам, как во всех релизах до 3.21.1: его своя цена, его дверь
        // (QUEUE_ONE_DOCTOR_LINE_V1), его доля. Выбора исполнителя у такой строки нет — без этого
        // регистратор не смог бы его поставить.
        // LAB_NO_DOCTOR_V1 — анализу, оставленному в «Консультациях» (requires_doctor = 0), исполнитель
        // не обязателен: сам ставится только отмеченный ему врач (H-1), не «все врачи» запасного списка.
        const optional = !performerRequired(svc);
        const pool = optional ? assignedTo(wiz.doctors, svc.id) : doctorsForService(svc.id);
        // WAIT_REG_V1 (ревью, решение владельца) — запись без услуги: услуге, которую делает врач записи,
        // он и ставится — строка садится в его запись (BOOKED_JOIN_V1, время записи).
        const bookingDoc = bookingDoctorId && !line.dateOnly ? pool.find((d) => Number(d.id) === bookingDoctorId) : null;
        if (bookingDoc) {
            line.doctorId = bookingDoc.id;
            if (isLiveQueueDoc(line.doctorId)) line.when = null;
            else autoPickSlot(line).then(() => { repaintRail(); if (wiz.step === 1) paint(); });
        } else if (pool.length === 1 && (!optional || isOn(pool[0].is_doctor))) {
            line.doctorId = pool[0].id;
            // DIAG_ROUTE_V1 (D1) — у строки «на дату» день остаётся и у врача живой очереди.
            if (isLiveQueueDoc(line.doctorId)) { if (!line.dateOnly) line.when = null; repaintRail(); }
            // PICK_DAY_V1 — услуге без врача время врача не нужно: она «на дату»
            // (сегодня). Подбор слота единственного исполнителя ставил ей ДЕНЬ
            // этого слота — и анализ уезжал на завтра вторым визитом.
            else if (!line.dateOnly) autoPickSlot(line).then(() => { repaintRail(); if (wiz.step === 1) paint(); });
        }
        repaintRail();
    }

    // ---------------------------------------------------------------------
    // Step 2 — Направление (источник → кто направил)
    //
    // DOCTOR_FIELD_DROPPED_V1 — поля «Врач» здесь больше нет, и оно было
    // запасным, а не основным. Врача каждая врачебная услуга получает
    // СВОЕГО на шаге 1 (подбор в каталоге либо жёлтая плашка
    // «Выберите врача — N услуг(и) ждут»), а услуга без врача в смету вообще
    // не попадает (visibleCart). То есть это поле могло только назначить
    // ОДНОГО врача сразу всем неназначенным строкам мимо того выбора,
    // который регистратор уже сделал послужебно.
    //
    // Само wiz.doctorId остаётся пустым и никуда не делась — тот же приём,
    // что у DATE_FIELD_DROPPED_V1 и VISIT_TYPE_FIELD_DROPPED_V1 выше: выражения
    // вида `c.doctorId || (c.svc.requires_doctor ? wiz.doctorId : null)` продолжают
    // работать и просто всегда берут врача самой строки.
    //
    // VISIT_NOTE_FIELD_DROPPED_V1 — поля «Заметка» здесь больше нет: на этом
    // шаге его заполняли редко, а место оно занимало на каждом визите. Само
    // поле визита никуда не делось — wiz.notes держит '', и в ensure_visit
    // уходит notes: null, как и раньше уходило у незаполненной заметки.
    // ---------------------------------------------------------------------
    function paintStep2(root) {

        // DATE_FIELD_DROPPED_V1 — поля «Дата и время» здесь больше нет: дату и
        // время каждая услуга получает СВОЮ на шаге 1 (планировщик врача или
        // «только дата» для услуг без врача), и сохраняется именно она
        // (`c.when || wiz.when` в submit). Это поле было запасным значением для
        // строк без своей даты — оно и осталось, просто невидимым: wiz.when
        // держит defaultWhen(), так что запасной вариант никуда не делся.

        // VISIT_TYPE_FIELD_DROPPED_V1 — селектора «Тип визита» здесь нет:
        // регистратура заводит амбулаторный приём, и выбор из трёх значений был
        // лишним вопросом на каждом визите. Само поле визита никуда не делось —
        // wiz.visitType держит 'outpatient' и уходит в ensure_visit как раньше;
        // стационар заводится через «Койки», а не через этот мастер.

        // REFERRAL_TWO_STEP_V1 — направление выбирается в ДВА шага, как в
        // подборе услуг (service-picker-modal): сперва ИСТОЧНИК (категория —
        // «Врач», «Клиника», «Реклама»…), и только потом появляется КТО именно
        // направил. Одним плоским списком всех партнёров пользоваться было
        // нельзя: на реальной базе это сотни строк вида «Имя · категория».
        // В визит по-прежнему уходит wiz.sourceId — схема не менялась.
        const cats = (wiz.refCats || []).map(c => ({ id: String(c.id), name: c.name }));
        const hasUncat = wiz.sources.some(s => !refCatOf(s));

        // Правка существующего направления: категорию восстанавливаем из источника.
        if (wiz.sourceId && !wiz.sourceCat) {
            const cur = wiz.sources.find(s => String(s.id) === String(wiz.sourceId));
            if (cur) wiz.sourceCat = refCatOf(cur) || REF_UNCAT;
        }

        const catSel = h('select', null,
            h('option', { value: '' }, '— Без направления —'),
            ...cats.map(c => h('option', { value: c.id, selected: wiz.sourceCat === c.id }, c.name)),
            ...(hasUncat ? [h('option', { value: REF_UNCAT, selected: wiz.sourceCat === REF_UNCAT }, REF_UNCAT)] : []));
        catSel.addEventListener('change', () => {
            wiz.sourceCat = catSel.value;
            wiz.sourceId  = '';       // сменили категорию — прежний партнёр к ней не относится
            paint();                  // перерисовываем: поле «Кто направил» появляется/исчезает
        });

        const inCat = wiz.sourceCat ? refSourcesIn(wiz.sources, wiz.sourceCat) : [];
        const srcSel = h('select', null,
            h('option', { value: '' }, inCat.length ? '— Выберите, кто направил —' : 'В этой категории пока никого нет'),
            ...inCat.map(s => h('option', { value: s.id, selected: String(wiz.sourceId) === String(s.id) }, referralSourceLabel(s))));
        // repaintRail() ОБЯЗАТЕЛЕН: кнопка «Далее» и причина её блокировки
        // рисуются в смете (nextBlockReason внутри repaintRail), а не здесь.
        // Без него регистратор выбирал, кто направил, и кнопка продолжала
        // держать прежний отказ «выберите, кто направил пациента» — выбор
        // сделан, на экране он виден, а мастер его как будто не заметил.
        // Соседний catSel звал paint() с самого начала, этот — нет.
        srcSel.addEventListener('change', () => { wiz.sourceId = srcSel.value; repaintRail(); });

        root.appendChild(h('div', { class: 'card', style: { padding: '18px 20px', maxWidth: '640px' } },
            h('h3', { style: { margin: '0 0 14px', fontSize: '13.5px' } }, Icon('Send', { size: 15 }), ' Направление'),
            h('div', { class: 'field-row', style: { gridTemplateColumns: '1fr 1fr' } },
                field('Источник направления', catSel),
                // Второе поле показываем ТОЛЬКО после выбора источника.
                // SEARCHABLE_SELECT_V1 — партнёров в категории «Внутренние врачи»
                // столько же, сколько врачей в клинике: обычным списком нужного
                // ищут глазами сверху вниз. Ищется и по НОМЕРУ, и по имени —
                // номер стоит первым в подписи, а правило поиска (text-match.js)
                // требует найти каждое слово запроса где угодно в строке.
                wiz.sourceCat ? field('Кто направил', searchableSelect(srcSel, {
                    placeholder: 'Номер или имя…',
                })) : null,
            ),
        ));
    }

    // AKT_DOC_V1 — АКТ выполненных работ по счёту плательщика. Печатается на том
    // же брендированном бланке (Настройки → Документы), но это НЕ счёт пациенту:
    // документ адресован организации, содержит только покрытые ею услуги и место
    // для подписей обеих сторон — им закрывают расчёт по договору.
    // REFERRAL_BILL_V1 (29.09) — бланк собирает payer-act.js (actSheet): тот же
    // акт печатает касса по счёту плательщику из «Ждут счёта». Здесь остались
    // только данные мастера: плательщик, полис, строки сметы и талоны.
    function printAkt({ invoice, payerId, lines, visitDate, queue }) {
        const payer = wiz.payers.find(p => String(p.id) === String(payerId));
        const docName = (c) => {
            const id = c.doctorId || (c.svc.requires_doctor ? wiz.doctorId : null);
            const d = id ? wiz.doctors.find(x => String(x.id) === String(id)) : null;
            return d ? (d.full_name || d.username || '') : '';
        };
        // PRINT_AUTO_V1 — акт открывается сам после сохранения мастера: только показ, печать — кнопкой окна.
        printableSheet({ ...actSheet({   // REFERRAL_BILL_V1 — общая сборка акта (payer-act.js)
            invoice, payer, patient, visitDay: visitDate, policyNo: wiz.policyNo,
            // INSURANCE_POLICY_V1 — программа и скидка строки (пакет + программа): акт — на ту же сумму, что счёт.
            policy: chosenPolicy() ? { name: chosenPolicy().name, percent: chosenPolicy().coverage_percent } : null,
            items: lines.map((c, i) => {
                const dn = docName(c);
                const gross = cartLinePrice(c) * c.qty;
                const off = Math.round((lineOwnOff(c) + linePolicyOff(c)) * 100) / 100;
                return { name: c.svc.name + (dn ? ' · ' + dn : ''), qty: c.qty, price: cartLinePrice(c),
                    disc: gross > 0 && off > 0 ? Math.round(off / gross * 10000) / 100 : 0, off, _alt: i % 2 === 1 };
            }),
            // ACT_SHEET_V1 — очередь по услугам АКТА. Готовый queueRows
            // счёта здесь не годится: он собран для услуг ПАЦИЕНТА, то есть
            // ровно для тех, которых в акте нет (COVERAGE_SPLIT_V1).
            queue: queue || [],
        }), autoPrint: false });   // PRINT_AUTO_V1
    }

    // ---------------------------------------------------------------------
    // Step 3 — Кто платит
    // ---------------------------------------------------------------------
    function paintStep3(root) {
        // PAYER_FROM_SETTINGS_V1 — сюда попадаем только со страховой: плательщик
        // уже выбран кнопкой в смете, здесь остаётся номер полиса. Список страховых
        // оставлен, чтобы можно было переключиться, не возвращаясь на шаг 1.
        const b2b = wiz.payMethod === 'b2b';
        // PAYER_COMPANY_ON_STEP2_V1 — список ровно того ТИПА, что выбран в смете
        // (страховая / корпоратив / государственный). Прежний payersFor() делил
        // грубо на «ДМС и всё остальное», и при типе «Государственный» в списке
        // оказывались ещё и корпоративные плательщики.
        const list = payersOfKind(wiz.payKind);
        const grid = h('div', { style: { display: 'grid', gap: '10px', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', maxWidth: '780px' } });
        for (const p of list) {
            const active = String(wiz.payerId) === String(p.id);
            grid.appendChild(h('button', {
                type: 'button',
                onclick: () => setPayer(String(p.id)),
                style: {
                    textAlign: 'left', padding: '14px 16px', borderRadius: '12px', cursor: 'pointer',
                    fontFamily: 'inherit', background: 'var(--white, #fff)',
                    border: active ? '2px solid var(--primary-500)' : '1px solid var(--ink-100)',
                    boxShadow: active ? '0 0 0 3px var(--primary-50)' : 'none',
                },
            },
                h('div', { style: { fontSize: '13.5px', fontWeight: 700, color: 'var(--ink-900)' } }, p.name),
                h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '3px' } }, payerKindRu(p.kind)),
            ));
        }

        // PAYER_COMPANY_IN_ESTIMATE_V1 — компанию выбрали в смете, и этот шаг
        // её ПОДТВЕРЖДАЕТ. Спрашивать второй раз значит делать вид, что первый
        // выбор не считался; «Сменить» раскрывает прежнюю сетку на месте, без
        // возврата на шаг назад.
        const chosen = wiz.payers.find(p => String(p.id) === String(wiz.payerId));
        const picker = (chosen && !wiz.payerPickerOpen)
            ? h('div', {
                style: {
                    display: 'flex', alignItems: 'center', gap: '12px', maxWidth: '520px',
                    padding: '14px 16px', borderRadius: '12px',
                    border: '1px solid var(--primary-500)', background: 'var(--primary-50, #f2faf8)',
                },
            },
                h('span', { style: { color: 'var(--primary-700)', display: 'flex' } }, Icon('Check', { size: 16 })),
                h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { fontSize: '13.5px', fontWeight: 700, color: 'var(--ink-900)' } }, chosen.name),
                    h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '3px' } },
                        trf('{kind} · выбран в смете', { kind: payerKindRu(chosen.kind) }))),
                h('button', {
                    type: 'button',
                    onclick: () => { wiz.payerPickerOpen = true; paint(); },
                    style: {
                        padding: '8px 14px', borderRadius: '9px', cursor: 'pointer',
                        fontFamily: 'inherit', fontSize: '12.5px', fontWeight: 700,
                        background: 'var(--white, #fff)', border: '1px solid var(--ink-200)',
                        color: 'var(--ink-700)',
                    },
                }, tr('Сменить')))
            : grid;

        const polInp = h('input', {
            type: 'text', placeholder: 'Номер полиса (с карты пациента)', value: wiz.policyNo,
            style: { width: '100%', maxWidth: '360px', padding: '11px 12px', border: '1px solid var(--ink-200)', borderRadius: '10px', fontFamily: 'inherit', fontSize: '13.5px' },
        });
        polInp.addEventListener('input', () => { wiz.policyNo = polInp.value; });

        root.appendChild(h('div', { class: 'card', style: { padding: '18px 20px' } },
            h('h3', { style: { margin: '0 0 6px', fontSize: '13.5px' } }, Icon(b2b ? 'Building' : 'Receipt', { size: 15 }),
                b2b ? ' Кто платит — организация (B2B)' : ' Кто платит — ДМС / страховая'),
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '14px' } }, b2b
                ? 'Счёт пойдёт на организацию по договору, а не пациенту.'
                : 'Укажите номер полиса. Счёт пойдёт на страховую; кассир оформит покрытие при приёме. Страховую можно сменить здесь же.'),
            list.length ? picker : h('div', {
                style: { background: 'var(--ink-25, #f8fafa)', borderRadius: '10px', padding: '20px 14px', textAlign: 'center', color: 'var(--ink-500)', fontSize: '13.5px' },
            }, 'Плательщики не заведены — добавьте их в Настройки → Компании-плательщики.'),
            // INSURANCE_POLICY_V1 — программа: у страховой и у организации, если она заведена.
            chosen ? payerPolicyField({ policies: wiz.policies, payerId: wiz.payerId, value: wiz.policyId, error: wiz.policiesError,
                onChange: (v) => { wiz.policyId = v; paint(); } }) : null,
            // Полис — только у ДМС: у договора с организацией его нет.
            b2b ? null : h('div', { style: { marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '6px' } },
                h('span', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-700)' } }, 'Номер полиса'),
                polInp),
        ));
        root.appendChild(coverageCard());
    }

    // COVERAGE_SPLIT_V1 — «что покрывает плательщик». Услуги приходят сюда САМИ
    // из шага 1 — второй раз их никто не выбирает. По умолчанию покрыто всё;
    // снятая строка уходит в счёт пациента. На сохранении визит выставляется
    // ДВУМЯ счетами: покрытые услуги — на контрагента, остальные — на пациента.
    function coverageCard() {
        const payer = wiz.payers.find(p => String(p.id) === String(wiz.payerId));
        const payerName = payer ? payer.name : 'плательщик';
        const rows = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
        const totals = h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '12px' } });

        const paint2 = () => {
            clear(rows); clear(totals);
            for (const c of wiz.cart) {
                const on = isCovered(c);
                const chk = h('input', { type: 'checkbox', checked: on, style: { width: '16px', height: '16px', cursor: 'pointer' } });
                chk.addEventListener('change', () => { c.covered = chk.checked; paint2(); repaintRail(); });
                rows.appendChild(h('label', {
                    style: {
                        display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer',
                        padding: '9px 12px', borderRadius: '10px',
                        border: '1px solid ' + (on ? 'var(--primary-200, #b6e2d6)' : 'var(--ink-100)'),
                        background: on ? 'var(--primary-25, #f7fcfb)' : 'var(--white, #fff)',
                    },
                },
                    chk,
                    h('span', { style: { flex: 1, minWidth: 0, fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-900)' } },
                        c.svc.name, c.qty > 1 ? h('span', { class: 'muted', style: { marginLeft: '6px', fontWeight: 500 } }, '×' + c.qty) : null),
                    h('span', { class: 'num', style: { fontSize: '12.5px', fontWeight: 700, whiteSpace: 'nowrap', color: 'var(--ink-900)' } },
                        fmtPrice(cartLinePrice(c) * c.qty), ' сум'),
                    h('span', {
                        style: {
                            fontSize: '12.5px', fontWeight: 700, padding: '2px 9px', borderRadius: '999px', whiteSpace: 'nowrap',
                            background: on ? 'var(--primary-50, #f2faf8)' : 'var(--ink-50, #eef1f2)',
                            color: on ? 'var(--primary-700)' : 'var(--ink-600)',
                        },
                    }, on ? payerName : 'Пациент'),
                ));
            }
            // INSURANCE_POLICY_V1 — в плитке то, что выставят; под ней — полная цена и скидка, если она есть.
            const tile = (label, sum, full, fg, bg, key) => h('div', {
                'data-cover-tile': key,
                style: { flex: '1 1 200px', padding: '10px 12px', borderRadius: '10px', background: bg, color: fg },
            },
                h('div', { style: { fontSize: '12.5px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', opacity: '.85' } }, label),
                h('div', { class: 'num', style: { fontSize: '17px', fontWeight: 800, marginTop: '2px' } }, fmtPrice(sum), ' сум'),
                full - sum >= 0.01 ? h('div', { class: 'num', style: { fontSize: '12.5px', marginTop: '2px', opacity: '.85' } },
                    trf('полная цена {full}, скидка {off}', { full: fmtPrice(full), off: fmtPrice(Math.round((full - sum) * 100) / 100) })) : null);
            totals.appendChild(tile(trf('Платит {name}', { name: payerName }), payerDue(), coveredTotal(), 'var(--primary-700)', 'var(--primary-50, #f2faf8)', 'payer'));
            totals.appendChild(tile('Платит пациент', patientDue(), patientTotal(), 'var(--ink-900)', 'var(--ink-25, #f6f8f9)', 'patient'));
        };
        paint2();

        return h('div', { class: 'card', style: { padding: '18px 20px', marginTop: '14px' } },
            h('h3', { style: { margin: '0 0 6px', fontSize: '13.5px' } }, Icon('Layers', { size: 15 }), ' Что покрывает плательщик'),
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '12px' } },
                trf('Услуги перенесены с первого шага. Отмеченные уйдут в счёт «{name}», снятые — в счёт пациента. Визит будет выставлен двумя счетами.', { name: payerName })),
            wiz.cart.length ? rows : h('div', { class: 'muted', style: { fontSize: '13.5px' } }, 'В смете пока нет услуг.'),
            wiz.cart.length ? totals : null,
        );
    }

    // PAYER_FROM_SETTINGS_V1 — та же подпись, что в Настройки → Компании-плательщики
    // (столбец «Тип»), чтобы один плательщик не назывался в двух местах по-разному.
    function payerKindRu(kind) {
        const k = String(kind || '').toLowerCase();
        if (k === 'corporate' || k === 'b2b') return 'Корпоративный';
        if (k === 'state' || k === 'government') return 'Государственный';
        return 'Страховая';
    }

    // ---------------------------------------------------------------------
    // Step 4 — Подтверждение
    // ---------------------------------------------------------------------
    function paintStep4(root) {
        // STEP4_ACCURATE_V1 — Подтверждение отражает то, что реально сохранится
        // (DAY_VISIT_V1): врач и время у КАЖДОЙ строки; сводные строки «Врач» и
        // «Дата» считаются из строк смет, а не из глобальных полей визита.
        const source = wiz.sources.find(s => String(s.id) === String(wiz.sourceId));
        const payer  = wiz.payerId === 'self' ? null : wiz.payers.find(p => String(p.id) === wiz.payerId);
        const typeRu = { outpatient: 'Амбулаторный', emergency: 'Экстренный', inpatient: 'Стационар' }[wiz.visitType];

        const lineDocName = (c) => {
            const id = c.doctorId || (c.svc.requires_doctor ? wiz.doctorId : null);
            const d = id ? wiz.doctors.find(x => String(x.id) === String(id)) : null;
            return d ? (d.full_name || d.username || '') : '';
        };
        const docs = [...new Set(wiz.cart.map(lineDocName).filter(Boolean))];
        const docLine = docs.length === 0 ? 'Без врача' : docs.length === 1 ? docs[0] : docs.join(', ');
        // DATE_ONLY_V1 — день берём из ЛОКАЛЬНОЙ строки ('ГГГГ-ММ-ДДTчч:мм'), а не
        // через toISOString(): в UTC+5 полночь уехала бы на предыдущие сутки.
        const days = [...new Set(wiz.cart.map(c => String(c.when || wiz.when).slice(0, 10)))].sort();
        const fmtDay = (iso) => fmtDate(new Date(iso + 'T00:00:00'));   // I18N_COVERAGE_V1 — локале-зависимый формат из ui.js
        const dateLine = days.map(fmtDay).join(' · ') + (days.length > 1 ? ' ' + trf('(визитов: {n})', { n: days.length }) : '');
        const lineWhen = (c) => {
            if (isLiveQueueDoc(c.doctorId)) return 'живая очередь';
            if (!c.when) return '';
            const d = new Date(c.when);
            // DATE_ONLY_V1 — у услуги без врача времени нет, показывать 00:00 нельзя
            if (c.dateOnly) return days.length > 1 ? d.getDate() + ' ' + monthName(d.getMonth()) : tr('без времени');
            const t = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
            return (days.length > 1 ? d.getDate() + ' ' + monthName(d.getMonth()) + ', ' : '') + t;
        };

        const kv = (l, v) => h('div', { class: 'row', style: { padding: '7px 0', borderBottom: '1px solid var(--ink-50)', fontSize: '13.5px', gap: '12px' } },
            h('span', { class: 'muted', style: { flex: '0 0 170px' } }, l),
            h('span', { style: { fontWeight: 600, color: 'var(--ink-900)' } }, v || '—'));

        const invoiceCb = h('input', { type: 'checkbox', checked: wiz.raiseInvoice });
        invoiceCb.addEventListener('change', () => { wiz.raiseInvoice = invoiceCb.checked; });

        root.appendChild(h('div', { class: 'card', style: { padding: '18px 20px', maxWidth: '680px' } },
            h('h3', { style: { margin: '0 0 12px', fontSize: '13.5px' } }, Icon('Check', { size: 15 }), ' Подтверждение'),
            kv('Пациент', [patient.full_name, patient.mrn].filter(Boolean).join(' · ')),
            kv('Дата', dateLine),
            kv(docs.length > 1 ? 'Врачи' : 'Врач', docLine),
            kv('Тип визита', typeRu),
            ...(wiz.hasReferral ? [kv('Источник направления', source ? source.name : 'Без направления')] : []),
            // PAYER_WHO_V1 — способ оплаты здесь не показываем: его выбирает касса.
            // PAYER_FROM_SETTINGS_V1 — плательщик назван своим именем из настроек;
            // его тип идёт пояснением, а не вместо названия.
            kv('Кто платит', payer
                ? payer.name + ' · ' + tr(payerKindRu(payer.kind))
                    + (chosenPolicy() ? ' · ' + trf('программа «{name}» — {pct}%', { name: chosenPolicy().name || '—', pct: String(coverageOf(chosenPolicy().coverage_percent)).replace('.', ',') }) : '')   // INSURANCE_POLICY_V1
                    + (wiz.payMethod === 'dms' && wiz.policyNo.trim() ? ' · ' + trf('полис {no}', { no: wiz.policyNo.trim() }) : '')
                // REFERRAL_BILL_V1 (дополнение 29.09) — у врача с плательщиком в
                // карте пациента: платит он, а не «пациент в кассе».
                : leaveForCashier() ? cardPayerText()
                : tr('Пациент — оплата в кассе')),
            h('div', { style: { margin: '14px 0 6px', fontSize: '12.5px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ink-500)' } }, 'Услуги'),
            ...wiz.cart.map(c => {
                const dn = lineDocName(c);
                const sub = [dn, lineWhen(c)].filter(Boolean).join(' · ');
                return h('div', { class: 'row', style: { padding: '6px 0', borderBottom: '1px solid var(--ink-50)', fontSize: '13.5px', gap: '10px' } },
                    h('span', { style: { flex: 1, minWidth: 0 } },
                        h('span', null, c.svc.name),
                        c.fromCrm ? h('span', { style: { marginLeft: '6px' } }, crmLineBadge(c.crmDay)) : null,   // CRM_SMETA_BADGE_V1 — и на подтверждении
                        sub ? h('span', { class: 'muted', style: { fontSize: '12.5px' } }, ' · ' + sub) : null),
                    tierChip(c),
                    h('span', { class: 'muted num' }, c.qty + ' ×'),
                    h('span', { class: 'num', style: { fontWeight: 600 } }, fmtPrice(cartLinePrice(c) * c.qty)),
                );
            }),
            discountAmount() > 0 ? h('div', { class: 'row', style: { padding: '8px 0 0', fontSize: '13.5px', gap: '10px' } },
                h('span', { class: 'muted', style: { flex: 1 } }, 'Скидка'),
                h('span', { class: 'num', style: { fontWeight: 700, color: 'var(--crit-600, #dc2626)' } }, '−' + fmtPrice(discountAmount()), ' сум')) : null,
            // INSURANCE_POLICY_V1 — скидка плательщику отдельной строкой, и кому сколько выставят.
            policyDiscountTotal() > 0 ? h('div', { class: 'row', 'data-policy-discount': '', style: { padding: '8px 0 0', fontSize: '13.5px', gap: '10px' } },
                h('span', { class: 'muted', style: { flex: 1 } }, trf('Скидка плательщику «{name}»', { name: payer ? payer.name : '—' })),
                h('span', { class: 'num', style: { fontWeight: 700, color: 'var(--crit-600, #dc2626)' } }, '−' + fmtPrice(policyDiscountTotal()), ' сум')) : null,
            h('div', { class: 'row', style: { padding: '10px 0 0', fontSize: '13.5px', gap: '10px' } },
                h('span', { style: { flex: 1, fontWeight: 700 } }, 'Итого'),
                h('span', { class: 'num', style: { fontWeight: 800, color: 'var(--primary-700)' } }, fmtPrice(grandTotal()), ' сум')),
            // REFERRAL_BILL_V1 (дополнение 29.09) — плательщик в карте: галочки
            // нет, счёт выставит касса (строки ждут её в «Ждут счёта»).
            canInvoice && !leaveForCashier()
                ? h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '16px', fontSize: '12.5px', color: 'var(--ink-700)', cursor: 'pointer' } },
                    invoiceCb, 'Сразу выставить счёт — он появится в кассе («Приём оплат»)')
                : h('div', { class: 'muted', 'data-invoice-note': '', style: { marginTop: '16px', fontSize: '12.5px' } },
                    leaveForCashier()   // REFERRAL_BILL_V1
                        ? 'У пациента в карте плательщик — счёт выставит касса.'
                        : 'Счёт выставит касса — у вашей роли нет права выставлять счета.'),
        ));
    }

    // REFERRAL_BILL_V1 (дополнение 29.09) — плательщик из карты тем же видом,
    // что выбранный («Название · тип»); список не загрузился — без названия.
    function cardPayerText() {
        const cp = wiz.payers.find(p => String(p.id) === String(wiz.cardPayerId));
        return cp ? cp.name + ' · ' + tr(payerKindRu(cp.kind)) : '—';
    }

    // ---------------------------------------------------------------------
    // СМЕТА rail (right)
    // ---------------------------------------------------------------------
    // =====================================================================
    // WIZ_TEMPLATES_LOCAL_V1 — шаблоны сметы.
    //
    // Раньше их здесь не было, и комментарий в шапке этого файла объяснял это
    // тем, что «таблицы шаблонов локально нет». Она есть — service_templates,
    // миграция 027. Правила (что такое шаблон, что он хранит) живут в
    // service-templates.js и покрыты тестами; здесь только два окна.
    // =====================================================================
    function openSaveTemplate() {
        const ov = h('div', { class: 'modal', style: { zIndex: '170' } });
        const shut = () => ov.remove();
        ov.appendChild(h('div', { class: 'modal-backdrop', onclick: shut }));
        const nameIn = h('input', {
            type: 'text', placeholder: 'Название шаблона',
            style: { width: '100%', height: '38px', padding: '0 12px', marginTop: '10px', boxSizing: 'border-box',
                     border: '1px solid var(--ink-200)', borderRadius: '9px', fontSize: '13.5px', fontFamily: 'inherit' },
        });
        const doSave = async (btn) => {
            btn.disabled = true;
            // Сохраняем ВСЮ смету, а не visibleCart(): услуга без врача — это
            // незаконченная строка визита, но для шаблона врач и не нужен.
            const ids = wiz.cart.map(c => c.svc && c.svc.id).filter((id) => Number.isInteger(Number(id)) && Number(id) > 0);   // WAIT_REG_V1 (ревью H2) — вид приёма в шаблон не идёт
            const { error } = await createTemplate(supabase, { name: nameIn.value, serviceIds: ids });
            if (error) { toast(error.message || String(error), 'fail'); btn.disabled = false; return; }
            toast(trf('Шаблон сохранён — услуг: {n}', { n: ids.length }), 'ok');
            shut();
        };
        nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(saveBtn); } });
        const saveBtn = h('button', { class: 'btn btn-primary', type: 'button', onclick: (e) => doSave(e.currentTarget) }, 'Сохранить');
        ov.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '400px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' }, h('h2', null, Icon('Folder', { size: 15 }), ' Сохранить как шаблон'),
                h('button', { class: 'modal-close', type: 'button', onclick: shut }, '×')),
            h('div', { class: 'modal-body', style: { display: 'block', padding: '14px' } },
                h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                    trf('Шаблон сохранит только список услуг ({n}) — врач и время выбираются при каждой записи.', { n: wiz.cart.length })),
                nameIn),
            h('footer', { class: 'modal-foot' },
                h('button', { class: 'btn', type: 'button', onclick: shut }, 'Отмена'),
                h('span', { style: { flex: 1 } }),
                saveBtn)));
        document.body.appendChild(ov);
        setTimeout(() => nameIn.focus(), 50);
    }

    async function openTemplatePicker() {
        const ov = h('div', { class: 'modal', style: { zIndex: '170' } });
        const shut = () => ov.remove();
        ov.appendChild(h('div', { class: 'modal-backdrop', onclick: shut }));
        const listEl = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '52vh', overflowY: 'auto' } },
            h('div', { class: 'muted', style: { padding: '14px', textAlign: 'center' } }, 'Загрузка…'));
        ov.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '440px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' }, h('h2', null, Icon('Copy', { size: 15 }), ' Шаблоны'),
                h('button', { class: 'modal-close', type: 'button', onclick: shut }, '×')),
            h('div', { class: 'modal-body', style: { display: 'block', padding: '14px' } }, listEl),
            h('footer', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: shut }, 'Закрыть'))));
        document.body.appendChild(ov);

        // PACKAGES_V1 (ревью I-3) — пакеты, действующие в день ЗАПИСИ, а не
        // сегодня: сервер сверяет срок пакета с местным днём визита.
        const { data, error } = await listTemplates(supabase, { on: lineDay(null) || undefined, withPrices: true });   // SERVICES_PACKAGES_V1 — раскладка пакетов по прайсу
        clear(listEl);
        if (error) {
            listEl.appendChild(h('div', { style: { padding: '12px', textAlign: 'center', color: 'var(--crit-700)', fontSize: '12.5px' } },
                trf('Не удалось загрузить шаблоны: {msg}', { msg: error.message || error })));
            return;
        }
        if (!data || !data.length) {
            listEl.appendChild(h('div', { class: 'muted', style: { padding: '16px', textAlign: 'center', fontSize: '12.5px' } },
                'Сохранённых шаблонов пока нет. Соберите смету и нажмите «Сохранить как шаблон».'));
            return;
        }
        for (const t of data) {
            const row = h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', border: '1px solid var(--ink-100)', borderRadius: '10px', padding: '9px 12px' } },
                h('button', {
                    type: 'button',
                    style: { flex: '1 1 auto', minWidth: 0, border: '0', background: 'none', cursor: 'pointer', font: 'inherit', textAlign: 'left', padding: '0' },
                    onclick: () => { shut(); applyTemplate(t); },
                },
                    h('div', { style: { fontWeight: 700, fontSize: '13.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t.name),
                    h('div', { class: 'muted', style: { fontSize: '12.5px' } }, trf('услуг: {n}', { n: templateSize(t) })),
                    packageTermsText(t) ? h('div', { 'data-package-terms': '', style: { fontSize: '12.5px', color: 'var(--ok-700, #15803d)' } }, packageTermsText(t)) : null),
                canWriteServiceTemplates() && h('button', {   // LIVE_AUDIT_FIX_V1
                    type: 'button', title: 'Убрать шаблон из списка',
                    style: { border: '0', background: 'none', cursor: 'pointer', color: 'var(--crit-600, #dc2626)', fontSize: '17px', flex: 'none', padding: '2px 6px' },
                    onclick: async (e) => {
                        e.stopPropagation();
                        const { error: dErr } = await retireTemplate(supabase, t.id);
                        if (dErr) { toast(dErr.message || String(dErr), 'fail'); return; }
                        row.remove(); toast('Шаблон убран', 'ok');
                    },
                }, '×'));
            listEl.appendChild(row);
        }
    }

    // Услуги шаблона добавляются в смету по одной — через тот же addToCart(),
    // что и клик по каталогу, поэтому все его правила (повторное добавление,
    // количество, «нужен врач») действуют без исключений.
    function applyTemplate(t) {
        const { services, missing } = resolveTemplate(t, wiz.services);
        const before = wiz.cart.length;
        // PACKAGES_V1 — новая строка сметы помнит пакет: скидку пакета даст счёт.
        // Ревью I-1/I-3: окно пакета едет вместе со строкой — смета и запись
        // проверяют его по дню САМОЙ строки (она может уйти на другой день).
        // SERVICES_PACKAGES_V1 — строка помнит пакет и цену услуги в нём (cartPackage).
        for (const svc of services) {
            const had = wiz.cart.some(c => c.svc.id === svc.id);
            addToCart(svc);
            const line = had ? null : wiz.cart.find(c => c.svc.id === svc.id);
            if (line) line.package = cartPackage(t, svc.id);
        }
        const added = wiz.cart.length - before;
        // paint(), not repaintCatalog(): that one is scoped inside paintStep1 and
        // is unreachable from here. paint() re-renders the step AND the смета,
        // which is exactly what adding a batch of services needs.
        paint();
        // Три разных исхода — три разных сообщения: услуги удалены из каталога;
        // всё уже было в смете; добавлено столько-то.
        const bits = [];
        if (added) bits.push(trf('добавлено услуг: {n}', { n: added }));
        if (added < services.length) bits.push(trf('уже в смете: {n}', { n: services.length - added }));
        if (missing) bits.push(trf('не найдено в каталоге: {n}', { n: missing }));
        toast(trf('Шаблон «{name}» — {what}', { name: t.name, what: bits.join(' · ') || tr('добавлять нечего') }), missing ? 'warn' : 'ok');
    }

    function estimateRail() {
        railEl = h('div', {
            style: {
                flex: '0 0 520px', maxWidth: '520px',   // PAY_DMS_V1 — смета шире (440 -> 520)
                background: 'var(--white, #fff)', border: '1px solid var(--ink-100)',
                borderRadius: '14px', padding: '20px 22px',
                display: 'flex', flexDirection: 'column', gap: '14px',
                alignSelf: 'flex-start', maxHeight: '100%', overflow: 'auto',
            },
        });
        repaintRail();
        return railEl;
    }

    function cartTotal() {
        // DOC_FIRST_V1 — врачебные услуги без врача ещё «не добавлены» и не считаются
        return visibleCart().reduce((s, c) => s + cartLinePrice(c) * c.qty, 0);
    }

    // WIZARD_DISCOUNT_V1 + DISCOUNT_ABS_V1 — скидка = лояльность (процент ИЛИ
    // сумма) + промокод (percent или amount), не больше суммы сметы. Сервер
    // повторно зажимает значение при выставлении счёта.
    //
    // Возвращает СУММУ в сумах в обоих режимах — единственная величина, которая
    // уходит дальше (в счёт, в чек, в печать).
    //
    // PACKAGES_V1 (ревью I-1) — СМЕТА ДЕЛИТ СКИДКУ ТАК ЖЕ, КАК СЕРВЕР. Строка
    // пакета со скидкой, действующего в её день, несёт свою скидку (бо́льшую из
    // пакета и категории пациента — packageSplit), а лояльность и промокод
    // считаются только по остальным строкам. Раньше лояльность бралась со всей
    // сметы и уходила в счёт целиком, а сервер клал её только на строки без
    // пакета: VIP 10 % + УЗИ по пакету 200 000 + анализ 100 000 давали скидку
    // счёта 70 000 вместо 50 000.
    // function, не const: смета рисуется раньше, чем исполнение дойдёт до этой
    // строки (объявления функций всплывают, const — нет).
    // SERVICES_PACKAGES_V1 — строка пакета со скидкой в её день (цена в пакете ниже цены без скидки).
    function linePackageOn(c) { return !!(c && c.package && c.package.price != null && Number(c.package.price) < Number(c.package.full) && packageValidOn(c.package, lineDay(c) || undefined)); }
    // INSURANCE_POLICY_V1 — и только строки ПАЦИЕНТА: на счёт плательщика его скидка не ложится
    // (COVERAGE_SPLIT_V1), а процент мастер брал со всей сметы. Услуги по 50 000, одну платит
    // страховая, «вручную» 10 % — в счёт пациента уходило 10 000 (20 %) вместо 5 000.
    function restCart() { return visibleCart().filter((c) => !linePackageOn(c) && !isCovered(c)); }
    function restTotal() { return restCart().reduce((s, c) => s + cartLinePrice(c) * c.qty, 0); }
    function packageDiscountTotal() {
        return packageSplit(visibleCart().map((c) => ({
            total: cartLinePrice(c) * c.qty, qty: c.qty, package: c.package || null, day: lineDay(c) || undefined,
        }))).packageDiscount;   // SERVICES_PACKAGES_V1 — скидка группы на пакет не ложится (решение 1)
    }
    function loyaltyDiscount() {
        const sub = restTotal();
        if (wiz.discountMode === 'abs') {
            // Сумму вводят руками: зажимаем сметой, иначе итог ушёл бы в минус.
            return Math.min(sub, Math.max(0, Number(wiz.discountAbs) || 0));
        }
        const pct = Math.min(100, Math.max(0, Number(wiz.discountPct) || 0));
        return sub * (pct / 100);
    }
    // DISCOUNT_RULES_V1 — промокод считается по строкам, которых он касается
    // (все — если услуги у скидки не отмечены), с суммы уже после скидки
    // лояльности, чтобы две скидки не накладывались на один и тот же сум.
    function promoLines() {
        const sub = restTotal();
        const loyalty = loyaltyDiscount();
        const k = sub > 0 ? Math.max(0, 1 - loyalty / sub) : 1;
        return restCart().map((c) => ({ service_id: c.svc.id, total: cartLinePrice(c) * c.qty * k }));
    }
    // Скидка на строки без своей — для показа и печати: что дадут счета.
    // Скидку пакета сервер считает сам.
    // INVOICE_APPEND_V1 (ревью-2) — смета на несколько дней: сумма того, что
    // дадут счета дней (dayDiscountPlan), а не скидка со всей сметы.
    // INVOICE_APPEND_V1 (ревью, остаток 6) — смета на один день — тоже то, что даст
    // счёт (oneDayDiscountShown: пол группы сервера), а не присланное: VIP 10 % и
    // −5 000 суммой показывали 135 000, а счёт брал 126 000.
    function restDiscount() {
        const plan = dayDiscountPlan();
        if (plan) return plan.total;
        return oneDayDiscountShown(doctorBill ? 0 : oneDayDiscountSend());
    }
    // Смета на один день: это и только это уходит в счёт (discount_amount) —
    // прежний расчёт, не тронут (ревью, остаток 6).
    function oneDayDiscountSend() {
        const sub = restTotal();
        let d = loyaltyDiscount();
        if (wiz.promo) d += discountValue(wiz.promo, promoLines());
        return Math.min(sub, Math.round(d));
    }
    // INVOICE_APPEND_V1 (ревью, остаток 6) — что даст счёт пациента одного дня на
    // присланное `send`: тот же расчёт, что у дня в dayDiscountPlan (и у сервера,
    // billing.js): max(присланное, пол группы) в пределах базы — строк счёта пациента
    // без своей скидки; счёта пациента нет (всё покрыл плательщик) — 0.
    function oneDayDiscountShown(send) {
        const r2 = (n) => Math.round(n * 100) / 100;   // как round2 в billing.js
        const room = restCart().filter((c) => !isCovered(c)).reduce((s, c) => s + cartLinePrice(c) * c.qty, 0);
        const job = visibleCart().some((c) => !isCovered(c));
        if (!job) return 0;
        const cat = floorPctNow();   // DISCOUNT_V2 — пол группы сервера по выбору скидки
        // DISCOUNT_RATES_V1 — ставки по услугам: что даст счёт, по строкам (своя скидка «вручную» больше — без пола).
        const rated = ratedNow(restCart().filter((c) => !isCovered(c)), send);
        if (rated && rated.rated) return r2(Math.min(rated.off, room));
        return r2(Math.min(Math.max(send, rated ? 0 : r2(room * cat / 100)), room));
    }
    // INVOICE_APPEND_V1 (ревью-2) — СМЕТА НА НЕСКОЛЬКО ДНЕЙ — ЭТО НЕСКОЛЬКО
    // СЧЕТОВ, И СКИДКА СЧИТАЕТСЯ ПО НИМ.
    //
    // Сервер даёт каждому счёту пациента пол группы его строк (billing.js:
    // max(присланное, база × процент группы)). Мастер считал процент со всей
    // сметы и отдавал его счёту первого дня, второму — остаток (0), а второй
    // получал от сервера свой пол группы сверху: VIP 10 %, анализ сегодня
    // 40 000 + консультация на выбранный день 100 000 — 14 000 + 10 000
    // скидки вместо 14 000, пациент платил 116 000 вместо 126 000 сметы.
    // PICK_DAY_V1 сделал такие сметы обычными. Теперь:
    //   • процент (поле «%») — каждому дню свой: строки дня без своей скидки ×
    //     процент, до сума; при проценте группы это и есть пол группы сервера;
    //   • сумма (поле «сум») и промокод — одна сумма на смету и идёт по дням,
    //     как прежде (DISCOUNT_CARRY_V1): сколько сервер применил
    //     (rest_discount), столько вычитается, остаток — следующему дню. Только
    //     пол группы следующих дней сервер даст и сам — столько придерживается
    //     для них, а не отдаётся первому дню сверх (VIP 10 % и «−14 000 сум» на
    //     те же два дня — 4 000 + 10 000, а не 14 000 + 10 000). Без группы
    //     придерживать нечего — перенос ровно прежний;
    //   • смета показывает сумму того, что дадут счета (тот же расчёт с полом
    //     группы сервера), — показанное и выставленное не расходятся.
    // Смета на один день — прежний расчёт (null).
    function dayDiscountPlan() {
        const days = cartDays();
        if (days.length < 2) return null;
        const r2 = (n) => Math.round(n * 100) / 100;   // как round2 в billing.js
        const money = (list) => list.reduce((s, c) => s + cartLinePrice(c) * c.qty, 0);
        const manual = !doctorBill;   // REFERRAL_BILL_V1 — врач присылает 0: только пол группы сервера
        const pct = manual && wiz.discountMode !== 'abs' ? Math.min(100, Math.max(0, Number(wiz.discountPct) || 0)) : 0;
        const cat = floorPctNow();   // DISCOUNT_V2 — пол группы сервера по выбору скидки
        const rest = restCart();
        const vis = visibleCart();
        const rows = days.map((day) => {
            const mine = rest.filter((c) => lineDay(c) === day);
            const rated = ratedNow(mine.filter((c) => !isCovered(c)), 0);   // DISCOUNT_RATES_V1 — пол дня по ставкам услуг
            const room = money(mine.filter((c) => !isCovered(c)));   // база сервера: строки счёта пациента без своей скидки
            return {
                day, room,
                pct: Math.round(money(mine) * pct / 100),
                floor: rated ? rated.off : r2(room * cat / 100),
                fixed: !!rated && ratedFixed(),   // DISCOUNT_RATES_V1 — группа / промокод со ставками: счёт даёт ровно их
                job: vis.some((c) => lineDay(c) === day && !isCovered(c)),   // счёт пациента этого дня будет
                promoMiss: promoMissesLines(vis.filter((c) => lineDay(c) === day && !isCovered(c))),   // ревью S1 M-1 — день «Без скидки»
            };
        });
        // Пол группы, который сервер сам даст следующим дням сверх их процента.
        for (let i = rows.length - 1, after = 0; i >= 0; i--) {
            rows[i].reserve = after;
            after += Math.max(0, rows[i].floor - rows[i].pct);
        }
        let carry = 0;
        if (manual) {
            let d = wiz.discountMode === 'abs' ? loyaltyDiscount() : 0;
            if (wiz.promo) d += discountValue(wiz.promo, promoLines());
            carry = Math.max(0, Math.min(restTotal() - rows.reduce((s, r) => s + r.pct, 0), Math.round(d)));
        }
        let left = carry, total = 0;
        for (const r of rows) {
            const got = r.job && !r.promoMiss ? (r.fixed ? r2(Math.min(r.floor, r.room)) : r2(Math.min(Math.max(dayDiscountSend(r, left), r.floor), r.room))) : 0;   // DISCOUNT_RATES_V1 — fixed
            left = dayDiscountLeft(r, left, got);
            total += got;
        }
        return { byDay: new Map(rows.map((r) => [r.day, r])), carry, total: r2(total) };
    }
    /** ревью-2 — в счёт дня: свой процент + перенос сверх придержанного для пола группы следующих дней. */
    function dayDiscountSend(r, left) { return r.pct + Math.max(0, Math.round(left - r.reserve)); }
    /** ревью-2 — перенос после дня: прежний + процент дня − применённое сервером (rest_discount; нет счёта — 0). */
    function dayDiscountLeft(r, left, applied) { return Math.max(0, Math.round(left + r.pct - applied)); }
    // Вся скидка сметы — для показа и печати: пакет + остальное.
    function discountAmount() {
        return Math.min(cartTotal(), Math.round(packageDiscountTotal()) + restDiscount());
    }
    // DISCOUNT_V2 — группа пациента со скидкой ({ name, pct } или null) и пол группы,
    // который сервер положит при выбранной скидке (группа и «вручную» — да).
    function wizGroup() { return groupOf(wiz.categoryName, wiz.categoryPct, wiz.categoryRates); }   // DISCOUNT_RATES_V1 — со ставками
    // CATALOG_DISCOUNT_BADGE_V1 (2026-11-13, владелец со снимком каталога мастера: «when
    // any service is on discount next to name of service show in red discounted %»).
    // Процент, который ЭТА услуга получит при скидке, выбранной сейчас: группа пациента
    // (со ставками по услугам), промокод с процентом или «вручную» процентом. Считает
    // lineDiscountPct — то же правило, что смета (ratedNow) и сервер: значок не обещает
    // скидку, которой не даст счёт. Скидка СУММОЙ (промокод суммой, карта, сертификат,
    // «вручную» в сумах) на услугу не раскладывается — значка нет. Пакет из нескольких
    // услуг — скидка набора, у строки сметы; пакет из ОДНОЙ услуги — акция на неё
    // (SALE_PACKAGE_V1), её процент тоже здесь. Врач скидку не выбирает: у него, как у
    // сервера, действует группа.
    function catalogDiscount(svc) {
        const k = doctorBill ? 'group' : String(wiz.discountChoice || '');
        let src = null;
        if (k === 'group') src = (Number(wiz.categoryPct) > 0 || hasRates(wiz.categoryRates)) ? { pct: wiz.categoryPct, rates: wiz.categoryRates } : null;
        else if (k.startsWith('promo:') && wiz.promo && promoRatesApply(wiz.promo)) src = promoRateSource(wiz.promo) || { pct: Math.min(100, Number(wiz.promo.percent) || 0), scope: serviceScope(wiz.promo) };
        else if (k === 'manual' && wiz.discountMode === 'pct' && Number(wiz.discountPct) > 0) src = { pct: Number(wiz.discountPct) };
        const choicePct = src ? Math.round(lineDiscountPct(src, svc)) : 0;
        // SALE_PACKAGE_V1 — акция-пакет на эту услугу; со скидкой группы не складывается
        // (PACKAGES_V1: на строке действует бо́льшая), поэтому значок — бо́льший из двух.
        const sale = wiz.salePkg && wiz.salePkg.get(svc.id);
        const salePct = sale && packageValidOn(sale) ? Math.round(packageDiscount(sale)) : 0;
        // CATALOG_DISCOUNT_NAME_V1 — имя той скидки, что даёт процент: пакета, группы,
        // промокода; у «вручную» имени нет — слово «Вручную».
        if (salePct >= choicePct && salePct > 0) return { pct: salePct, name: sale.name || '' };
        if (choicePct <= 0) return { pct: 0, name: '' };
        const name = k === 'group' ? (wiz.categoryName || '') : k.startsWith('promo:') ? ((wiz.promo && wiz.promo.name) || '') : tr('Вручную');
        return { pct: choicePct, name };
    }
    // DISCOUNT_RATES_V1 — скидка по ставкам услуг на строки (discount-rates.js — зеркало сервера):
    // null — ставок нет (прежний расчёт); { rated, off } — что даст счёт. Врач скидку не выбирает:
    // сервер считает по правилу «без выбора» (ставки группы).
    function ratedNow(lines, sent) {
        return ratedOutcome({ key: doctorBill ? null : wiz.discountChoice, group: wizGroup(), promo: wiz.promo, sent,
            lines: (lines || []).map((c) => ({ service: c.svc, total: cartLinePrice(c) * c.qty })) });
    }
    /** DISCOUNT_RATES_V1 — выбор, при котором счёт даёт ровно скидку по ставкам (присланное не важно). */
    function ratedFixed() {
        const k = doctorBill ? '' : String(wiz.discountChoice || '');
        return k === 'group' || k.startsWith('promo:') || doctorBill;
    }
    function floorPctNow() { return choiceFloorPct(wiz.discountChoice, wizGroup()); }
    // DISCOUNT_V2 (ревью S1 M-1) — ПРОМОКОД НА ЧАСТЬ УСЛУГ И СМЕТА НА НЕСКОЛЬКО ДНЕЙ. Выбор
    // скидки один на смету, а счёт — на каждый день. Счёт дня, среди строк которого (без своей
    // скидки пакета — на них скидка счёта не ложится) нет ни одной услуги промокода, сервер
    // отказывал («Промокод … действует на другие услуги»), и счёт дня не выставлялся. Такой
    // день идёт «Без скидки»: скидка одна — промокод, и ложится он только там, где действует.
    function promoMissesLines(lines) {
        if (!wiz.promo || !String(wiz.discountChoice).startsWith('promo:')) return false;
        const scope = serviceScope(wiz.promo);
        if (!scope.length) return false;
        return !(lines || []).some((c) => c && c.svc && !linePackageOn(c) && scope.includes(Number(c.svc.id)));
    }
    /** DISCOUNT_V2 — варианты выбора скидки на ЭТУ смету (discount-choice.js). */
    function discountOptions() {
        return discountChoiceOptions({
            group: wizGroup(), discounts: wiz.discounts, fmtMoney: fmtPrice,
            ctx: { today: localYmd(), categoryId: wiz.categoryId, serviceIds: visibleCart().map((c) => Number(c.svc.id)) },
        });
    }
    /** DISCOUNT_V2 — выбрать скидку: одна, без сложения; значения поля «вручную» — по выбору. */
    function applyDiscountChoice(key) {
        wiz.discountChoice = key;
        wiz.promo = null;
        if (key === 'group') { wiz.discountMode = 'pct'; wiz.discountPct = wiz.categoryPct; }
        else if (key === 'none') { wiz.discountPct = 0; wiz.discountAbs = 0; }
        else if (String(key).startsWith('promo:')) {
            wiz.discountPct = 0; wiz.discountAbs = 0;
            wiz.promo = (wiz.discounts || []).find((d) => 'promo:' + d.id === key) || null;
        }
    }
    // Which discounts this patient may pick today for THIS cart.
    function discountChoices() {
        return eligibleDiscounts(wiz.discounts, {
            today: localYmd(), categoryId: wiz.categoryId,
            serviceIds: visibleCart().map((c) => Number(c.svc.id)),
        });
    }
    // INSURANCE_POLICY_V1 — «Итого» визита: минус скидки пациента и пакета и минус скидка плательщику.
    function grandTotal() { return Math.max(0, cartTotal() - discountAmount() - policyDiscountTotal()); }

    // DEPOSIT_WALLET_V1 — «Баланс: использовать». Списывает сервер сразу после
    // выставления счёта пациента (record_payment способом 'wallet'); списать
    // может касса/админ. Регистратура видит баланс и отправляет в кассу.
    function balanceRow() {
        const bal = Number(wiz.balance) || 0;
        // Четвёртая проверка денег, I1 — долг по кэшбэку виден при записи.
        if (!(bal > 0) && Number(wiz.walletDebt) > 0) {
            return h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--crit-600)' } },
                trf('Долг по кэшбэку: {sum} сум', { sum: fmtPrice(wiz.walletDebt) }));
        }
        if (!(bal > 0) || !moneyRole) return null;   // REFERRAL_BILL_V1 — врачу, как и раньше, не показывается
        if (!canSpendStoredValue()) {
            return h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                trf('На балансе пациента {sum} — списать его можно в кассе.', { sum: fmtPrice(bal) }));
        }
        const chk = h('input', {
            type: 'checkbox', checked: wiz.useBalance ? true : null,
            style: { width: '15px', height: '15px', accentColor: 'var(--primary-600)', cursor: 'pointer' },
        });
        chk.addEventListener('change', () => { wiz.useBalance = !!chk.checked; });
        return h('label', { style: { display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer', fontSize: '12.5px', color: 'var(--ink-600)' } },
            chk, trf('Баланс: использовать (доступно {sum})', { sum: fmtPrice(walletAvailable(wiz.wallet || { balance: bal }, patientDays())) }));   // CASHBACK_LIMIT_V1 — с ограничением кэшбэка
    }

    // DOCTOR_REFERRAL_DESK_V1 — группа «Направления врача» над сметой: выставленные (ждут кассу)
    // и оплаченные — только чтение; без счёта — «Добавить» (строка встаёт в смету со своим
    // днём и врачом, второй строки не будет); ожидающие рекомендации — «Добавить».
    // Сегодняшние без счёта уже в смете (пометка «от врача»), здесь их нет.
    function doctorOrdersRail() {
        const o = wiz.doctorOrders;
        if (!o || wiz.creating) return null;
        const inCartVs = new Set(wiz.cart.filter(c => c.booked).map(c => Number(c.booked.vsId)));
        const inCartRec = new Set(wiz.cart.filter(c => c.fromRec).map(c => Number(c.fromRec.id)));
        const lines = (o.lines || []).filter(l => !inCartVs.has(Number(l.visit_service_id)));
        // DOCTOR_RECOMMEND_V1 — рекомендации видны ВСЕ, и отмеченные (в смете), и снятые: снятая
        // остаётся в списке и открытой — регистратор может отметить её снова или «Убрать».
        const recs = o.recommendations || [];
        if (!lines.length && !recs.length) return null;
        const box = h('div', { 'data-doctor-orders': '', style: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '9px 10px', background: 'var(--info-50, #eef4ff)', border: '1px solid var(--info-200, #c7dcfd)', borderRadius: '10px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 700, color: 'var(--info-700, #1d4ed8)' } },
                Icon('Stethoscope', { size: 13 }), tr('Направления врача')));
        const sub = (parts) => h('div', { class: 'muted', style: { fontSize: '12.5px' } }, parts.filter(Boolean).join(' · '));
        const rowCss = { display: 'flex', alignItems: 'flex-start', gap: '8px' };
        for (const l of lines) {
            const st = orderStateText(l, o.today);
            const bonus = bonusText(l.bonus_to);
            const kind = orderKind(l, o.today);
            const canAdd = (kind === 'future' || kind === 'ready') && l.service_id != null;
            box.appendChild(h('div', { 'data-doctor-order': String(l.visit_service_id), style: rowCss },
                h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                    h('div', { style: { fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-900)' } }, l.name || '—'),
                    sub([trf('от врача · {name}', { name: l.referrer_name || '—' }), trf(st.template, st.params), bonus ? trf(bonus.template, bonus.params) : null]),
                    l.referral_note ? h('div', { class: 'muted', style: { fontSize: '12.5px', fontStyle: 'italic' } }, l.referral_note) : null),
                canAdd ? h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-doctor-order-add': String(l.visit_service_id),
                    onclick: () => {
                        if (!addOrderLine(l)) return;
                        // WAIT_REG_V1 (ревью M2) — вернули в смету: «не оформлено» с причиной больше не правда.
                        wiz.skipOrders = wiz.skipOrders.filter((s) => Number(s.vsId) !== Number(l.visit_service_id));
                        refreshTiers(); repaintRail(); if (wiz.step === 1) paint();
                    } },
                    Icon('Plus', { size: 12 }), ' ', tr('Добавить')) : null));
        }
        for (const r of recs) {
            const bonus = bonusText(r.bonus_to, r.bonus_if_other, r.bonus_if_self);   // ревью U10 LOW-7 — рекомендатель — условием; ревью полировки L2 — и направивший визита
            // DOCTOR_RECOMMEND_V1 — галочка вместо «Добавить»: отмечено = в смете. Снятая — не в
            // смете, но рекомендация открыта и вернётся при следующем визите.
            const ticked = inCartRec.has(Number(r.recommendation_id));
            const tick = r.service_id != null ? h('input', {
                type: 'checkbox', checked: ticked ? true : null, 'data-doctor-rec-tick': String(r.recommendation_id),
                style: { width: '15px', height: '15px', marginTop: '2px', accentColor: 'var(--primary-600)', cursor: 'pointer', flex: 'none' },
            }) : null;
            if (tick) {
                tick.checked = ticked;
                tick.addEventListener('change', () => { if (tick.checked) addRecToCart(r); else untickRec(r); });
            }
            box.appendChild(h('div', { 'data-doctor-rec': String(r.recommendation_id), style: rowCss },
                tick,
                h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                    h('div', { style: { fontSize: '13.5px', fontWeight: 600, color: ticked ? 'var(--ink-900)' : 'var(--ink-500)' } }, r.name || '—'),
                    sub([trf('Рекомендовано врачом · {name}', { name: r.referrer_name || '—' }), bonus ? trf(bonus.template, bonus.params) : null]),
                    r.notes ? h('div', { class: 'muted', style: { fontSize: '12.5px', fontStyle: 'italic' } }, r.notes) : null),
                h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-doctor-rec-drop': String(r.recommendation_id),
                    title: tr('Убрать рекомендацию — больше не предлагать'),
                    onclick: () => dropRec(r) }, tr('Убрать'))));
        }
        return box;
    }

    function repaintRail() {
        if (!railEl) return;
        refreshTiers();   // VISIT_TIER_PRICING_V1 — no-op unless services or days changed
        clear(railEl);
        // WIZ_TEMPLATES_LOCAL_V1 — «Сохранить как шаблон» стоит у заголовка сметы
        // и появляется, только когда в ней есть что сохранять. Шаблон хранит
        // ТОЛЬКО услуги: врач и время выбираются при каждой записи.
        railEl.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
            h('div', { style: { fontSize: '13.5px', fontWeight: 800, letterSpacing: '0.07em', color: 'var(--ink-500)' } }, 'СМЕТА'),
            h('span', { style: { flex: 1 } }),
            wiz.cart.length && canWriteServiceTemplates()   // LIVE_AUDIT_FIX_V1 — только тем, кому сервер даст сохранить
                ? h('button', {
                    class: 'btn btn-ghost btn-sm', type: 'button',
                    style: { flex: 'none', whiteSpace: 'nowrap' },
                    title: 'Сохранить набор услуг как шаблон',
                    onclick: () => openSaveTemplate(),
                }, Icon('Folder', { size: 13 }), ' Сохранить как шаблон')
                : null));
        // RAIL_PATIENT_ONCE_V1 — пациент назван ЗДЕСЬ, в смете, на всех шагах; плашку над
        // поиском первого шага владелец убрал (дубль).
        railEl.appendChild(h('div', { class: 'row', style: { gap: '10px' } },
            Avatar({ initials: initials(patient.full_name || '?'), color: avColor(patient.id) }),
            h('div', { style: { minWidth: 0 } },
                h('div', { style: { fontSize: '15px', fontWeight: 700, color: 'var(--ink-900)' } }, patient.full_name || '—'),
                h('div', { class: 'muted', style: { fontSize: '12.5px' } }, [patient.mrn, patient.phone].filter(Boolean).join(' · ')),
            ),
        ));
        // CRM_SMETA_BADGE_V1 — владелец: «its there in the smeta but its not prominent». Под пациентом —
        // «Записан из заявки на 10.11», пока в смете есть строка из заявки колл-центра.
        const crmHead = crmBookedBadge(wiz.cart.filter((c) => c.fromCrm).map((c) => c.crmDay || null));
        if (crmHead) railEl.appendChild(crmHead);

        const ordersBox = doctorOrdersRail();   // DOCTOR_REFERRAL_DESK_V1
        if (ordersBox) railEl.appendChild(ordersBox);
        const shownCart = visibleCart();
        const pendingDoc = wiz.cart.length - shownCart.length;
        if (wiz.cart.length === 0) {
            railEl.appendChild(h('div', {
                style: { background: 'var(--ink-25, #f8fafa)', borderRadius: '10px', padding: '26px 12px', textAlign: 'center', color: 'var(--ink-400)', fontSize: '13.5px' },
            }, 'Услуги появятся здесь'));
        } else {
            const list = h('div', { style: { display: 'flex', flexDirection: 'column' } });
            for (const c of shownCart) {
                const stepBtn = (txt, fn) => h('button', {
                    type: 'button', onclick: fn,
                    style: {
                        width: '26px', height: '26px', borderRadius: '7px', cursor: 'pointer',
                        border: '1px solid var(--ink-200)', background: 'var(--white, #fff)',
                        color: 'var(--ink-700)', fontWeight: 700, lineHeight: 1,
                    },
                }, txt);
                // ONE_LINE_CART_V1 — одна строка на услугу: название · [кол-во
                // у процедур] · цена · ✕. Подпись «разово за визит» убрана
                // (SINGLE_PER_VISIT_V1 по-прежнему действует: без счётчика = 1).
                const dupHit = orderedFor(c);   // DUP_STOP_V1 (ревью M1) — строка на день визита, где услуга уже назначена
                list.appendChild(h('div', { class: 'row', style: { gap: '8px', padding: '9px 0', borderBottom: '1px solid var(--ink-50)' } },
                    h('span', { style: { flex: 1, minWidth: 0, fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-900)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, c.svc.name),
                    // CRM_SMETA_BADGE_V1 — строка из заявки колл-центра: «из заявки · 10.11», как чип каталога.
                    c.fromCrm ? crmLineBadgeOf(c) : null,   // WAIT_REG_V1 — с номером строки заявки
                    // CRM_LINK_ALL_V1 (R7a) — строка уже в визите записи: подпись и статус записи.
                    // DOCTOR_REFERRAL_DESK_V1 — строка из рекомендации врача и строка направления врача.
                    c.fromRec ? h('span', { 'data-rec-line': String(c.fromRec.id), style: ORDER_CHIP_CSS },
                        Icon('Flag', { size: 12 }), trf('Рекомендовано врачом · {name}', { name: c.fromRec.referrerName || '—' })) : null,   // DOCTOR_RECOMMEND_V1
                    c.booked && c.booked.doctorOrder ? h('span', { 'data-doctor-order-line': String(c.booked.vsId), title: c.booked.note || null, style: ORDER_CHIP_CSS },
                        Icon('Stethoscope', { size: 12 }), trf('от врача · {name}', { name: c.booked.referrerName || '—' })) : null,
                    c.booked && !c.booked.doctorOrder ? h('span', { 'data-booked-line': String(c.booked.vsId), style: { flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12.5px', fontWeight: 700, color: 'var(--primary-700)', background: 'var(--primary-50, #e8f3f2)', borderRadius: '999px', padding: '1px 7px', whiteSpace: 'nowrap' } },
                        Icon('Calendar', { size: 12 }), tr('из записи') + ' · ' + tr(bookedStatusLabel(c.booked.status))) : null,
                    // BOOKED_JOIN_V1 — строка идёт в запись пациента к этому врачу, на её время.
                    ridesBooking(c) ? h('span', { 'data-join-booked': String(c.svc.id), style: { flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12.5px', fontWeight: 700, color: 'var(--primary-700)', background: 'var(--primary-50, #e8f3f2)', borderRadius: '999px', padding: '1px 7px', whiteSpace: 'nowrap' } },
                        Icon('Calendar', { size: 12 }), trf('в запись · {time}', { time: String(c.when).slice(11, 16) })) : null,
                    // DUP_STOP_V1 (ревью M1) — повтор в визите этого дня: выберите другой день или уберите
                    // строку (администратору и главному врачу запись спросит причину).
                    dupHit ? h('span', {
                        'data-ordered-line': String(c.svc.id),
                        title: wiz.canRepeat
                            ? tr('Повтор услуги в том же визите назначают только с причиной — она останется в журнале счёта.')
                            : trf('«{name}» уже назначена в этом визите — повторно её не назначают.', { name: c.svc.name }),
                        style: { flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12.5px', fontWeight: 700, color: 'var(--warn-700, #a16207)', background: 'var(--warn-50, #fffbeb)', borderRadius: '999px', padding: '1px 7px', whiteSpace: 'nowrap' },
                    }, Icon('Warning', { size: 12 }), orderedLabel(dupHit)) : null,
                    ...(isMultiQty(c.svc) && !c.booked ? [
                        stepBtn('−', () => { c.qty = Math.max(1, c.qty - 1); repaintRail(); }),
                        h('span', { class: 'num', style: { fontSize: '13.5px', minWidth: '20px', textAlign: 'center' } }, String(c.qty)),
                        stepBtn('+', () => { c.qty += 1; repaintRail(); }),
                    ] : []),
                    tierChip(c),
                    h('span', { class: 'num', style: { fontSize: '13.5px', fontWeight: 700, whiteSpace: 'nowrap' } }, fmtPrice(cartLinePrice(c) * c.qty), ' сум'),
                    h('button', {
                        type: 'button', title: 'Убрать',
                        onclick: async () => { if (await removeCartLine(c)) { repaintRail(); if (wiz.step === 1) paint(); } },   // CRM_LINK_ALL_V1 (R7a) · WAIT_REG_V1 — с причиной
                        style: { border: 'none', background: 'none', cursor: 'pointer', color: 'var(--crit-500, #ef4444)', display: 'flex' },
                    }, Icon('X', { size: 13 })),
                ));
                // PICK_DAY_V1 — строка без времени сегодня видна и в смете: каталог
                // мог уйти на другой поиск. «Выбрать день» возвращает к её строке
                // каталога с открытым календарём врача.
                if (needsDay(c)) {
                    list.appendChild(noTodayControls(c, () => {
                        wiz.search = c.svc.name; wiz.cat = 'Все'; wiz.limit = PAGE_SIZE;
                        c.ui.openCal = true; wiz.step = 1; paint();
                    }));
                }
            }
            railEl.appendChild(list);
            // DOC_PICK_IN_RAIL_V1 — услуги, ждущие врача, показываем СТРОКАМИ с
            // выбором врача прямо здесь.
            //
            // Раньше тут стояла одна серая надпись «ещё N услуга(и) появятся
            // после выбора врача»: услуга уже в смете, но не видна и не названа,
            // а выбрать врача можно было только найдя её в каталоге на 513
            // позиций. Для подставленной из заявки колл-центра это тупик —
            // регистратура не знает, что именно искать.
            // DIAG_ROUTE_V1 (D1) — сюда же строки «на дату» услуг кабинета без исполнителя:
            // без него пациента не увидит ни один врач (needsPerformer).
            // CRM_LINK_ALL_V1 — врач записи не меняется; DIAG_ROUTE_V1 (ревью M-1) — строке записи без
            // исполнителя (booked.setDoctor) его выбирают здесь же.
            const waitDoc = wiz.cart.filter(x => !x.doctorId && (!x.booked || x.booked.setDoctor) && (x.svc.requires_doctor || performerRequired(x.svc)));   // LAB_NO_DOCTOR_V1
            if (pendingDoc > 0 || waitDoc.length > 0) {
                const wait = h('div', { 'data-wait-doctor': '', style: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px', padding: '9px 10px', background: 'var(--warn-50, #fffbeb)', border: '1px solid var(--warn-200, #fde68a)', borderRadius: '10px' } },
                    h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--warn-700, #a16207)' } },
                        trf('Выберите врача — {n} услуг(и) ждут', { n: Math.max(pendingDoc, waitDoc.length) })));
                for (const c of waitDoc) {
                    const pool = doctorsForService(c.svc.id);
                    const sel = h('select', {
                        style: { width: '100%', padding: '6px 8px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontFamily: 'inherit', fontSize: '12.5px', background: 'var(--white,#fff)' },
                    },
                        h('option', { value: '' }, pool.length ? '— выберите врача —' : 'нет врачей для этой услуги'),
                        ...pool.map(d => h('option', { value: String(d.id) }, (d.full_name || d.username || '') + (d.specialty ? ' · ' + d.specialty : ''))));
                    sel.addEventListener('change', () => {
                        if (!sel.value) return;
                        c.doctorId = Number(sel.value);
                        // Тот же путь, что и при выборе врача в каталоге: без
                        // слота врачебная услуга не уедет дальше шага 1.
                        if (!c.booked && !c.dateOnly && !c.when && !isLiveQueueDoc(c.doctorId)) autoPickSlot(c).then(() => { repaintRail(); if (wiz.step === 1) paint(); }).catch(() => {});   // DIAG_ROUTE_V1 — строке «на дату» слот не нужен
                        repaintRail();
                        if (wiz.step === 1) paint();
                    });
                    wait.appendChild(h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                        h('div', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-900)', overflowWrap: 'anywhere' } },
                            c.svc.name,
                            c.fromCrm ? h('span', { style: { marginLeft: '6px' } }, crmLineBadge(c.crmDay)) : null),   // CRM_SMETA_BADGE_V1 — тот же значок, что у строки сметы
                        sel));
                }
                railEl.appendChild(wait);
            }
            // PICK_DAY_V1 — смета на разные дни — это разные визиты и разные
            // счета (визит = один день). Сказать об этом здесь, а не одним
            // «(визитов: N)» на подтверждении, и дать собрать всё в один день.
            const nDays = cartDays().length;
            if (nDays > 1) {
                railEl.appendChild(h('div', {
                    'data-many-days': String(nDays),
                    style: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '9px 10px', background: 'var(--warn-50, #fffbeb)', border: '1px solid var(--warn-200, #fde68a)', borderRadius: '10px' },
                },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 700, color: 'var(--warn-700, #a16207)' } },
                        Icon('Warning', { size: 13 }), manyDaysWarning(nDays)),
                    canMoveToOneDay()
                        ? h('button', { class: 'btn btn-sm btn-outline', type: 'button', 'data-one-day': '', style: { alignSelf: 'flex-start' }, onclick: moveAllToOneDay },
                            Icon('Calendar', { size: 13 }), ' ', tr('Всё на один день'))
                        : null));
            }
        }

        // DOCTOR_RECOMMEND_V1 — у рекомендации смета кончается списком: ни направившего визита, ни
        // плательщика, ни скидок, ни итога. Пометка для регистратуры и одна кнопка.
        if (recommendMode) { paintRecommendFooter(); return; }

        // ---- REFERRAL_TICK_V1 — «пациент по направлению»: галочка управляет
        // шагом «Направление» (снята по умолчанию — шаг пропускается) ----
        // REFERRAL_LINE_V1 (ревью полировки L-1) — в мастере направления из кабинета галочки
        // нет: направившего ВИЗИТА (процент со всех строк визита) выбирает только стойка в своих
        // окнах, а источник направляющего врача ложится в строки (lineReferralSource).
        // DIAG_ROUTE_V1 (D8; ревью L-1, M-1) — и только той роли, чьё «Кто направил» сервер
        // сохранит (canNameVisitSource: стойка, колл-центр): врач в «Добавить услуги» карты
        // пациента видел галочку и шаг, подтверждение называло партнёра, а сервер молча
        // записывал визит без него — без процента партнёру со всего визита.
        if (!referralMode && canNameVisitSource()) {
            const refChk = h('input', {
                type: 'checkbox', checked: wiz.hasReferral,
                style: { width: '19px', height: '19px', accentColor: 'var(--primary-600)', cursor: 'pointer', flex: '0 0 auto' },
            });
            refChk.addEventListener('change', () => {
                wiz.hasReferral = refChk.checked;
                if (!wiz.hasReferral) {
                    wiz.sourceId = '';                       // направление снято — источник сбрасываем
                    wiz.sourceCat = '';                      // REFERRAL_TWO_STEP_V1 — и категорию вместе с ним
                    // PAY_DMS_V1 — вперёд на следующий шаг МАРШРУТА (3 только при ДМС)
                    if (wiz.step === 2) wiz.step = stepSeq().find(s => s > 2) || 4;
                }
                paint();
            });
            railEl.appendChild(h('label', {
                style: {
                    display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer',
                    padding: '11px 13px', borderRadius: '12px',
                    border: wiz.hasReferral ? '2px solid var(--primary-400, #4bb39a)' : '1px dashed var(--ink-200)',
                    background: wiz.hasReferral ? 'var(--primary-25, #f2faf8)' : 'var(--white, #fff)',
                },
            },
                refChk,
                h('span', { style: { minWidth: 0 } },
                    h('span', { style: { display: 'block', fontSize: '13.5px', fontWeight: 700, color: 'var(--ink-900)' } }, 'Пациент по направлению'),
                    h('span', { class: 'muted', style: { display: 'block', fontSize: '12.5px', marginTop: '1px' } },
                        wiz.hasReferral ? 'шаг «Направление» включён' : 'без направления — шаг пропускается')),
            ));
        }

        // ---- «Кто платит» + скидка + промокод (WIZARD_RAIL_PARITY_V1, как в easymed) ----
        // PAYER_TYPE_THEN_COMPANY_V1 — верхний ряд: ТИП плательщика; под ним, при
        // выборе типа, — компании этого типа. Это СТОРОНА-плательщик, а не способ
        // оплаты: наличные/карта/эквайринг подтверждает касса при приёме.
        // `wrap` — для названий компаний: они бывают длинные, и обрезать их
        // многоточием значит показать «Стра…» вместо имени плательщика. Пусть
        // переносятся; min-height держит кнопки одной высоты в ряду.
        // Рамка ВСЕГДА 1px — выделение рисуется внутренней тенью. Прежде выбранная
        // кнопка получала рамку 2px: коробка росла на пиксель с каждой стороны, и
        // весь ряд (а с переносом текста — и высота строки) дёргался в момент
        // клика. Толщина обводки не должна зависеть от выбора.
        const payBtn = (m, active, onPick, small, wrap) => h('button', {
            type: 'button', title: m.sub || m.label,
            onclick: onPick,
            style: {
                padding: small ? '6px 8px' : '7px 8px', borderRadius: '9px', cursor: 'pointer',
                fontFamily: 'inherit', fontSize: small ? '11.5px' : '12px', fontWeight: 700,
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
                minWidth: 0, boxSizing: 'border-box',
                ...(wrap
                    ? { whiteSpace: 'normal', textAlign: 'center', lineHeight: '1.25', minHeight: '38px', overflowWrap: 'anywhere' }
                    : { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', minHeight: '34px' }),
                background: active ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)',
                border: '1px solid ' + (active ? 'var(--primary-500)' : 'var(--ink-200)'),
                boxShadow: active ? 'inset 0 0 0 1px var(--primary-500)' : 'none',
                color: active ? 'var(--primary-700)' : 'var(--ink-700)',
            },
        }, m.icon ? Icon(m.icon, { size: 13 }) : null, m.label);

        // Типов немного (максимум четыре кнопки), но сетка всё равно переносит.
        const payRow = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))', gap: '6px' } },
            ...payTypeChoices().map(t => payBtn(t, wiz.payKind === t.id, () => setPayKind(t.id))));

        // PAYER_COMPANY_IN_ESTIMATE_V1 — сам ряд. Компанию видно и выбирают
        // здесь; шаг «Кто платит» её подтверждает и делит услуги.
        const _payer = wiz.payers.find(p => String(p.id) === String(wiz.payerId));
        const companyRow = (() => {
            if (wiz.payKind === 'self') return null;
            const list = payersOfKind(wiz.payKind);
            if (!list.length) return null;
            const { shown, hiddenCount } = wiz.payersExpanded
                ? { shown: list, hiddenCount: 0 }
                : splitCompanies(list, wiz.payerId);
            const chip = (p) => {
                const on = String(wiz.payerId) === String(p.id);
                return h('button', {
                    type: 'button', title: p.name,
                    onclick: () => {
                        const next = toggleCompanyId(wiz.payerId, p.id);
                        if (next === 'self') clearPayer(); else setPayer(next);
                    },
                    style: {
                        padding: '7px 9px', borderRadius: '9px', cursor: 'pointer',
                        fontFamily: 'inherit', fontSize: '12.5px', fontWeight: 700,
                        display: 'flex', alignItems: 'center', gap: '6px',
                        minWidth: 0, boxSizing: 'border-box', minHeight: '34px',
                        overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
                        textAlign: 'left',
                        background: on ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)',
                        border: '1px solid ' + (on ? 'var(--primary-500)' : 'var(--ink-200)'),
                        boxShadow: on ? 'inset 0 0 0 1px var(--primary-500)' : 'none',
                        color: on ? 'var(--primary-700)' : 'var(--ink-700)',
                    },
                },
                    h('span', {
                        style: {
                            flex: '0 0 auto', width: '14px', height: '14px', borderRadius: '4px',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            background: on ? 'var(--primary-500)' : 'var(--white, #fff)',
                            border: '1px solid ' + (on ? 'var(--primary-500)' : 'var(--ink-300, #c7d0d6)'),
                            color: 'var(--white, #fff)',
                        },
                    }, on ? Icon('Check', { size: 10 }) : null),
                    h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, p.name));
            };
            const row = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '6px' } },
                ...shown.map(chip));
            if (hiddenCount) {
                row.appendChild(h('button', {
                    type: 'button',
                    onclick: () => { wiz.payersExpanded = true; paint(); },
                    style: {
                        padding: '7px 9px', borderRadius: '9px', cursor: 'pointer', minHeight: '34px',
                        fontFamily: 'inherit', fontSize: '12.5px', fontWeight: 700,
                        background: 'var(--white, #fff)', border: '1px dashed var(--ink-200)',
                        color: 'var(--ink-700)',
                    },
                }, trf('Ещё {n}', { n: hiddenCount })));
            }
            return row;
        })();

        // COVERAGE_SPLIT_V1 — итог: на кого пойдёт счёт и сколько из сметы он
        // берёт на себя. Остаётся под рядом, как и было.
        const dmsHint = (wiz.payKind === 'self' || !_payer)
            ? null
            : h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                trf('{name} · покрывает {covered} из {total} сум', { name: _payer.name, covered: fmtPrice(coveredTotal()), total: fmtPrice(cartTotal()) }),
                // INSURANCE_POLICY_V1 — программа и сколько выставят плательщику.
                chosenPolicy() ? h('div', { 'data-rail-policy': '' }, trf('Программа «{name}»: к оплате плательщиком {sum} сум', { name: chosenPolicy().name || '—', sum: fmtPrice(payerDue()) })) : null);
        // Единственная кнопка «Пациент» без объяснения выглядит как поломка —
        // но сказать «не заведены», когда список просто не загрузился, ХУЖЕ: это
        // отправляет заводить то, что уже заведено. PAYER_LOAD_V2.
        const noPayersHint = wiz.payers.length ? null
            : wiz.payersError
                ? h('div', { style: { fontSize: '12.5px', color: 'var(--crit-700, #b91c1c)' } },
                    trf('Плательщики не загрузились: {msg}. Список в Настройки → Компании-плательщики цел — обновите страницу.', { msg: wiz.payersError }))
                : h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                    'Плательщики не заведены — добавьте их в Настройки → Компании-плательщики.');

        // Скидка/итого обновляются без полного repaint, чтобы инпуты не теряли фокус.
        const discEl  = h('span', { class: 'num', style: { fontWeight: 700, fontSize: '13.5px', color: 'var(--crit-600, #dc2626)' } });
        const discRow = h('div', { class: 'row', style: { gap: '10px', display: 'none' } },
            h('span', { class: 'muted', style: { flex: 1, fontSize: '13.5px' } }, 'Скидка'),
            discEl);
        // DISCOUNT_V2 — почему скидка такая: «Скидка группы «VIP» — 10%», промокод, вручную.
        const discWhyEl = h('div', { class: 'muted', 'data-discount-reason': '', style: { fontSize: '12.5px', textAlign: 'right', display: 'none' } });
        // PACKAGES_V1 (ревью I-1) — скидка пакета отдельной строкой: её даёт
        // сам пакет, а не поле лояльности ниже, и регистратор должен видеть,
        // откуда взялась каждая часть итога.
        const pkgDiscEl = h('span', { class: 'num', style: { fontWeight: 700, fontSize: '13.5px', color: 'var(--crit-600, #dc2626)' } });
        const pkgDiscRow = h('div', { class: 'row', 'data-package-discount': '', style: { gap: '10px', display: 'none' } },
            h('span', { class: 'muted', style: { flex: 1, fontSize: '13.5px' } }, tr('Скидка пакета')),
            pkgDiscEl);
        // INSURANCE_POLICY_V1 — скидка плательщику отдельной строкой: пациент к ней отношения не имеет.
        const polDiscEl = h('span', { class: 'num', style: { fontWeight: 700, fontSize: '13.5px', color: 'var(--crit-600, #dc2626)' } });
        const polDiscRow = h('div', { class: 'row', 'data-rail-policy-discount': '', style: { gap: '10px', display: 'none' } },
            h('span', { class: 'muted', style: { flex: 1, fontSize: '13.5px' } }, tr('Скидка плательщику')),
            polDiscEl);
        const totEl = h('span', { class: 'num', style: { fontWeight: 800, fontSize: '20px', color: 'var(--ink-900)' } });
        // DISCOUNT_HINT_TRUE_V1 (3.23.0, снимок 68) — подсказка о скидке группы пациента
        // называет то, что с ней СЕЙЧАС, по выбранной скидке (groupHint): «подставлена»
        // только при выборе группы; при «Без скидки» и промокоде — «не применена»; при
        // своей — пол группы. Прежде текст зависел от одной группы и под «Без скидки»,
        // нулём в поле и итогом без скидки писал «20% подставлена». Обновляется вместе
        // с итогом — при выборе в списке и при вводе своего числа.
        const catNoteEl = h('div', { class: 'muted', 'data-category-note': '', style: { fontSize: '12.5px', marginTop: doctorBill ? '0' : '-4px', display: 'none' } });
        const paintCategoryNote = () => {
            const hint = groupHint(wiz.discountChoice, wizGroup(), { doctorBill });
            catNoteEl.style.display = hint ? '' : 'none';
            catNoteEl.textContent = hint ? trf(hint.text, hint.params) : '';
        };
        const refreshTotals = () => {
            paintCategoryNote();   // DISCOUNT_HINT_TRUE_V1
            const p = Math.round(packageDiscountTotal());
            pkgDiscRow.style.display = p > 0 ? '' : 'none';
            pkgDiscEl.textContent = '−' + fmtPrice(p) + ' ' + tr('сум');
            const d = restDiscount();
            discRow.style.display = d > 0 ? '' : 'none';
            discEl.textContent = '−' + fmtPrice(d) + ' ' + tr('сум');
            const why = doctorBill ? null : choiceReason(wiz.discountChoice, { group: wizGroup(), promo: wiz.promo, applied: d,
                floor: Math.round(restTotal() * floorPctNow() / 100), fmtMoney: fmtPrice });
            discWhyEl.style.display = why ? '' : 'none';
            discWhyEl.textContent = why ? trf(why.text, why.params) : '';
            const pd = policyDiscountTotal();   // INSURANCE_POLICY_V1
            polDiscRow.style.display = pd > 0 ? '' : 'none';
            polDiscEl.textContent = '−' + fmtPrice(pd) + ' ' + tr('сум');
            totEl.textContent = fmtPrice(grandTotal()) + ' ' + tr('сум');
        };

        // DISCOUNT_ABS_V1 — поле скидки + переключатель «% / сум».
        const discLabelEl = h('span', { style: { flex: 1, fontSize: '13.5px', color: 'var(--ink-700)' } });
        const discInp = h('input', {
            type: 'number', min: '0', step: '1',
            style: { width: '116px', padding: '10px 12px', border: '1px solid var(--ink-200)', borderRadius: '10px', fontFamily: 'inherit', fontSize: '13.5px', textAlign: 'right' },
        });
        const isAbs = () => wiz.discountMode === 'abs';
        // Значение и ограничения зависят от режима: процент ограничен сотней,
        // сумма — нет (её всё равно зажимает сметой loyaltyDiscount и сервер).
        const syncDiscInput = () => {
            discLabelEl.textContent = isAbs() ? tr('Скидка (лояльность), сум') : tr('Скидка (лояльность), %');
            discInp.max = isAbs() ? '' : '100';
            discInp.step = isAbs() ? '1000' : '1';
            const v = isAbs() ? wiz.discountAbs : wiz.discountPct;
            discInp.value = v ? String(v) : '0';
            discInp.title = isAbs()
                ? 'Скидка суммой: вычитается из сметы как есть (не больше самой сметы)'
                : 'Скидка процентом от суммы сметы';
        };
        discInp.addEventListener('input', () => {
            const n = Math.max(0, Number(discInp.value) || 0);
            if (isAbs()) wiz.discountAbs = n;
            else wiz.discountPct = Math.min(100, n);
            // DISCOUNT_V2 — своё число в поле — это выбор «Своя скидка (вручную)»: одна скидка.
            if (wiz.discountChoice !== 'manual') { wiz.discountChoice = 'manual'; wiz.promo = null; if (choiceSel) choiceSel.value = 'manual'; }
            wiz.discountPicked = true;   // ревью S1 L-3
            refreshTotals();
        });

        const modeBtn = (mode, label) => {
            const on = wiz.discountMode === mode;
            return h('button', {
                type: 'button',
                onclick: () => {
                    if (wiz.discountMode === mode) return;
                    wiz.discountMode = mode;
                    // Значения обоих режимов сохраняются, поэтому переключение
                    // ничего не теряет — но действует только выбранное.
                    syncDiscInput(); paintModes(); refreshTotals();
                },
                style: {
                    padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit',
                    fontSize: '12.5px', fontWeight: 700, lineHeight: 1,
                    border: '1px solid ' + (on ? 'var(--primary-400, #4bb39a)' : 'var(--ink-200)'),
                    background: on ? 'var(--primary-50, #e8f3f2)' : 'var(--white, #fff)',
                    color: on ? 'var(--primary-700)' : 'var(--ink-500)',
                    borderRadius: mode === 'pct' ? '9px 0 0 9px' : '0 9px 9px 0',
                    marginLeft: mode === 'pct' ? '0' : '-1px',
                },
            }, label);
        };
        const modesEl = h('div', { style: { display: 'inline-flex' } });
        const paintModes = () => { clear(modesEl); modesEl.append(modeBtn('pct', '%'), modeBtn('abs', 'сум')); };
        paintModes();
        syncDiscInput();

        // DISCOUNT_RULES_V1 — выпадающий список подходящих скидок вместо
        // набора кода: регистратор видит, что положено ЭТОМУ пациенту сегодня
        // на ЭТУ смету (срок, группа, услуги — discount-rules.js), и выбирает.
        // DISCOUNT_V2 — промокоды ушли в выбор скидки (одна скидка); здесь — только карты
        // и сертификаты: ими платят, скидкой они не являются.
        const choices = discountChoices().filter((d) => isStoredValueCard(d));
        const discOpts = discountOptions();
        wiz.discountChoice = keepChoice(wiz.discountChoice, discOpts, wizGroup());   // состав сметы изменился — промокод мог перестать подходить
        if (wiz.discountChoice === 'group' && !Number(wiz.discountPct)) applyDiscountChoice('group');
        if (String(wiz.discountChoice).startsWith('promo:')) applyDiscountChoice(wiz.discountChoice);
        else if (wiz.promo) wiz.promo = null;
        const choiceSel = doctorBill ? null : h('select', {
            'data-discount-choice': '',
            style: { flex: 1, minWidth: 0, padding: '10px 12px', border: '1px solid var(--ink-200)', borderRadius: '10px', fontFamily: 'inherit', fontSize: '13.5px' },
            onchange: () => { wiz.discountPicked = true; applyDiscountChoice(choiceSel.value); syncDiscInput(); refreshTotals(); },   // ревью S1 L-3 — выбор человека
        }, ...discOpts.map((o) => h('option', { value: o.key, selected: o.key === wiz.discountChoice }, trf(o.label.text, o.label.params))));
        if (choiceSel) choiceSel.value = wiz.discountChoice;
        if (wiz.card && !choices.some((d) => d.id === wiz.card.id)) wiz.card = null;   // CARD_BALANCE_V1
        const promoSel = h('select', {
            style: { flex: 1, minWidth: 0, padding: '10px 12px', border: '1px solid var(--ink-200)', borderRadius: '10px', fontFamily: 'inherit', fontSize: '13.5px' },
            onchange: () => {
                const id = Number(promoSel.value) || 0;
                const picked = choices.find((d) => d.id === id) || null;
                // CARD_BALANCE_V1 — карта не скидка: её остаток спишется ОПЛАТОЙ
                // сразу после выставления счёта (касса/админ), итог сметы прежний.
                if (isStoredValueCard(picked)) {
                    wiz.card = picked; wiz.promo = null;
                    refreshTotals();
                    toast(canSpendStoredValue()
                        ? trf('Карта «{name}»: остаток {sum} — оплатит счёт при выставлении.', { name: picked.name || '', sum: fmtPrice(cardRemaining(picked)) })
                        : trf('Карта «{name}»: остаток {sum} — оплатить ею можно в кассе.', { name: picked.name || '', sum: fmtPrice(cardRemaining(picked)) }), 'ok');
                    return;
                }
                wiz.card = null;
                refreshTotals();
            },
        },
            h('option', { value: '' }, choices.length ? tr('— выберите скидку —') : tr('Подходящих скидок нет')),
            ...choices.map((d) => {
                const parts = discountOptionParts(d, fmtPrice);
                return h('option', { value: String(d.id), selected: !!(wiz.card && wiz.card.id === d.id) },
                    parts.name + (parts.value ? ' — ' + parts.value : '') + (parts.scoped ? ' · ' + tr('на выбранные услуги') : ''));
            }));
        if (wiz.card) promoSel.value = String(wiz.card.id);
        if (!choices.length) promoSel.disabled = true;

        // PROMO_TICK_V1 — промокод используется редко: по умолчанию поле
        // скрыто, вместо него маленькая галочка. Применённый код держит
        // блок раскрытым.
        if (wiz.card) wiz.promoOpen = true;
        const promoRow = h('div', { class: 'row', style: { gap: '8px', display: wiz.promoOpen ? '' : 'none' } }, promoSel);
        const promoChk = h('input', {
            type: 'checkbox', checked: !!wiz.promoOpen,
            style: { width: '15px', height: '15px', accentColor: 'var(--primary-600)', cursor: 'pointer' },
        });
        promoChk.addEventListener('change', () => {
            wiz.promoOpen = promoChk.checked;
            promoRow.style.display = wiz.promoOpen ? '' : 'none';
            if (!wiz.promoOpen && wiz.card) { wiz.card = null; promoSel.value = ''; refreshTotals(); }   // снятие галочки снимает карту
            if (wiz.promoOpen) promoSel.focus();
        });
        const promoTick = h('label', { style: { display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer', fontSize: '12.5px', color: 'var(--ink-500)' } },
            promoChk, tr('Оплатить картой / сертификатом'));

        railEl.appendChild(h('div', { style: { borderTop: '1px solid var(--ink-100)', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { style: { fontSize: '13.5px', fontWeight: 800, color: 'var(--ink-900)' } }, 'Кто платит'),
            ...(canPickPayer ? [payRow, companyRow, noPayersHint, dmsHint]
                : [h('div', { class: 'muted', 'data-payer-note': '', style: { fontSize: '12.5px' } }, tr('Плательщика укажет регистратура или касса.'))]),   // LIVE_AUDIT_FIX_V1
            // REFERRAL_BILL_V1 — ручной скидки и промокода у врача нет: сервер
            // их врачу не примет (в счёт уходит discount_amount: 0).
            // DISCOUNT_V2 — выбор ОДНОЙ скидки: группа, промокоды, вручную, без скидки.
            doctorBill ? null : h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                h('span', { style: { fontSize: '13.5px', color: 'var(--ink-700)' } }, tr('Скидка')), choiceSel),
            doctorBill ? null : h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                discLabelEl, modesEl, discInp),
            // CATEGORY_DISCOUNT_V1 — откуда взялся процент: скидка группы пациента.
            // REFERRAL_BILL_V1 — врачу: её даст сам счёт, менять нечего.
            // Ревью S5 L-3 — группа со ставками: «по услугам (по умолчанию N%)», и при 0 % по умолчанию.
            // DISCOUNT_HINT_TRUE_V1 — текст по выбранной скидке (paintCategoryNote в refreshTotals).
            catNoteEl,
            doctorBill || !choices.length ? null : promoTick,   // REFERRAL_BILL_V1 · DISCOUNT_V2 — только карты
            doctorBill || !choices.length ? null : promoRow,    // REFERRAL_BILL_V1
            balanceRow(),
        ));

        railEl.appendChild(h('div', { style: { borderTop: '2px solid var(--ink-100)', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '4px' } },
            pkgDiscRow,
            discRow,
            discWhyEl,   // DISCOUNT_V2
            polDiscRow,   // INSURANCE_POLICY_V1
            h('div', { class: 'row', style: { gap: '10px' } },
                h('span', { style: { flex: 1, fontWeight: 800, fontSize: '17px' } }, 'Итого'),
                totEl),
        ));
        refreshTotals();

        // Далее / Создать визит — зелёная CTA как в easymed
        // REFERRAL_TICK_V1 + PAY_DMS_V1 — единый маршрут шагов (stepSeq()).
        const seq = stepSeq();
        const NEXT_TITLES = { 2: 'Направление', 3: 'Кто платит', 4: 'Подтверждение' };
        const seqIdx = seq.indexOf(wiz.step);
        const nextStep = seqIdx >= 0 && seqIdx < seq.length - 1 ? seq[seqIdx + 1] : null;
        const nextLabel = nextStep
            ? trf('Далее: {step}', { step: tr(NEXT_TITLES[nextStep]) })
            : (canInvoice && !leaveForCashier() ? tr('Сформировать счёт') : tr('Записать услуги'));   // WIZ_INVOICE_PRINT_V1 + INVOICE_ROLE_HONEST_V1 · REFERRAL_BILL_V1 — плательщик в карте: счёт выставит касса
        const blocked = nextBlockReason();
        const nextBtn = h('button', {
            class: 'btn', type: 'button',
            disabled: !!blocked || wiz.creating,
            style: {
                width: '100%', justifyContent: 'center', padding: '14px', fontWeight: 800,
                background: blocked || wiz.creating ? 'var(--ink-100)' : '#16a34a',
                borderColor: blocked || wiz.creating ? 'var(--ink-100)' : '#16a34a',
                color: blocked || wiz.creating ? 'var(--ink-400)' : '#fff',
                borderRadius: '12px', fontSize: '15px',
            },
            onclick: () => { if (nextStep) { wiz.step = nextStep; paint(); } else { createVisit(); } },
        }, wiz.creating ? 'Создаём…' : nextLabel);
        // RAIL_STICKY_CTA_V1 — кнопка «Далее/Создать визит» прилипает к низу
        // СМЕТЫ: при длинной смете контент прокручивается, кнопка остаётся видна.
        const footer = h('div', {
            style: {
                position: 'sticky', bottom: '-21px', zIndex: 5,
                background: 'var(--white, #fff)',
                margin: '0 -22px -20px', padding: '10px 22px 20px',
                borderTop: '1px solid var(--ink-50)',
                display: 'flex', flexDirection: 'column', gap: '8px',
            },
        });
        footer.appendChild(nextBtn);
        footer.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', textAlign: 'center' } },
            blocked ? blocked : trf('всё готово — услуг: {n}', { n: wiz.cart.length })));
        if (wiz.step > 1) {
            footer.appendChild(h('button', {
                class: 'btn btn-outline btn-sm', type: 'button',
                style: { width: '100%', justifyContent: 'center' },
                onclick: () => { const s = stepSeq(); const i = s.indexOf(wiz.step); wiz.step = i > 0 ? s[i - 1] : 1; paint(); },
            }, '‹ Назад'));
        }
        // DOCTOR_REFERRAL_DESK_V1 — «Рекомендация для регистратуры»: что врач передаёт стойке
        // (натощак, к какому часу, что принести). Ложится в каждую новую строку направления
        // (visit_services.referral_note) и видна регистратору в группе «Направления врача».
        if (referralMode) {
            const note = h('textarea', {
                rows: '2', maxlength: '500', 'data-referral-note': '',
                placeholder: tr('Например: натощак, к 9:00'),
                style: { width: '100%', resize: 'vertical', fontSize: '13.5px', padding: '7px 9px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontFamily: 'inherit' },
            });
            note.value = wiz.referralNote;
            note.addEventListener('input', () => { wiz.referralNote = note.value; });
            railEl.appendChild(h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '10px', fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-600)' } },
                tr('Рекомендация для регистратуры'), note));
        }
        railEl.appendChild(footer);
    }

    // DOCTOR_RECOMMEND_V1 — низ сметы в режиме рекомендации.
    function paintRecommendFooter() {
        const note = h('textarea', {
            rows: '2', maxlength: '500', 'data-referral-note': '',
            placeholder: tr('Например: натощак, к 9:00'),
            style: { width: '100%', resize: 'vertical', fontSize: '13.5px', padding: '7px 9px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontFamily: 'inherit' },
        });
        note.value = wiz.referralNote;
        note.addEventListener('input', () => { wiz.referralNote = note.value; });
        railEl.appendChild(h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '10px', fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-600)' } },
            tr('Рекомендация для регистратуры'), note));
        const empty = !wiz.cart.length;
        const off = empty || wiz.creating;
        const saveBtn = h('button', {
            class: 'btn', type: 'button', 'data-save-recommendations': '',
            disabled: off,
            style: {
                width: '100%', justifyContent: 'center', padding: '14px', fontWeight: 800,
                background: off ? 'var(--ink-100)' : '#16a34a', borderColor: off ? 'var(--ink-100)' : '#16a34a',
                color: off ? 'var(--ink-400)' : '#fff', borderRadius: '12px', fontSize: '15px',
            },
            onclick: () => saveRecommendations(),
        }, wiz.creating ? tr('Сохраняем…') : tr('Сохранить рекомендации'));
        const footer = h('div', {
            style: {
                position: 'sticky', bottom: '-21px', zIndex: 5, background: 'var(--white, #fff)',
                margin: '0 -22px -20px', padding: '10px 22px 20px', borderTop: '1px solid var(--ink-50)',
                display: 'flex', flexDirection: 'column', gap: '8px',
            },
        }, saveBtn, h('div', { class: 'muted', style: { fontSize: '12.5px', textAlign: 'center' } },
            empty ? tr('добавьте хотя бы одну услугу') : tr('Счёт выставит регистратура — здесь только рекомендация.')));
        railEl.appendChild(footer);
    }

    function nextBlockReason() {
        if (wiz.step === 1) {
            if (wiz.cart.length === 0) return 'добавьте хотя бы одну услугу';
            // PICK_DAY_V1 — сегодня у врача времени нет, а день не выбран: дальше
            // нельзя, пока регистратор не выберет день или не уберёт строку.
            if (wiz.cart.some(needsDay)) return 'сегодня у врача нет свободного времени — выберите день или уберите услугу';
            // SCHED_V1 — врачебной услуге нужны врач и слот прямо в карточке услуги
            if (wiz.cart.some(c => c.svc.requires_doctor && !(c.doctorId && (c.when || isLiveQueueDoc(c.doctorId))))) return 'выберите врача и время для услуг, где нужен врач';
            // DIAG_ROUTE_V1 (D1, решение владельца 2026-11-03) — услуга кабинета врача без
            // исполнителя не уходит: строку без исполнителя не увидит ни один врач.
            // DIAG_ROUTE_V1 (ревью M-1) — и строка «из записи» без исполнителя (booked.setDoctor).
            // LAB_NO_DOCTOR_V1 — у анализа, оставленного в группе «Консультации», решает флаг
            // «нужен врач» (performerRequired): requires_doctor = 0 — «Далее» не держит.
            if (wiz.cart.some(c => (!c.booked || c.booked.setDoctor) && !c.doctorId && performerRequired(c.svc))) return 'выберите исполнителя услуги — без него пациента не увидит ни один врач';
        }
        if (wiz.step === 2) {
            if (!wiz.when && !wiz.cart.some(c => c.when)) return 'укажите дату и время визита';
            // REFERRAL_TWO_STEP_V1 — источник выбран, а КТО направил — нет:
            // визит ушёл бы с пустым referral_source_id, то есть «по направлению»
            // в отчётах «Рефералы» никому бы не засчиталось. Не блокируем, если
            // в категории вообще некого выбрать — иначе выхода из шага нет.
            if (wiz.sourceCat && !wiz.sourceId && refSourcesIn(wiz.sources, wiz.sourceCat).length) {
                return 'выберите, кто направил пациента';
            }
        }
        // PAYER_TYPE_THEN_COMPANY_V1 — тип выбран, компания нет: счёт выставить
        // не на кого. Проверяем на КАЖДОМ шаге, а не только на третьем — с типом
        // «корпоративный»/«госпрограмма» третьего шага вообще нет, и без этой
        // проверки визит уходил бы в создание с payer_id = null, молча превращаясь
        // в самооплату.
        if (wiz.payKind !== 'self' && wiz.payerId === 'self') {
            return 'выберите компанию-плательщика в смете';
        }
        // INSURANCE_POLICY_V1 — программ у плательщика несколько, и ни одна не выбрана: от ответа
        // зависит сумма счёта. Молча взять полную цену или чужой процент нельзя — спрашиваем.
        if (wiz.step >= 3 && wiz.payerId !== 'self' && policyMissing({ policies: wiz.policies, payerId: wiz.payerId, value: wiz.policyId, error: wiz.policiesError })) {
            return 'выберите программу на шаге «Кто платит»';
        }
        return null;
    }

    // ---------------------------------------------------------------------
    // create: visit -> visit_services -> (invoice) -> (payer)
    // ---------------------------------------------------------------------
    async function createVisit() {
        if (wiz.creating) return;
        // re-validate the earlier steps before writing anything
        for (const st of [1, 2, 3]) {
            const prev = wiz.step;
            wiz.step = st;
            const blocked = nextBlockReason();
            wiz.step = prev;
            if (blocked) { toast(blocked, 'fail'); return; }
        }
        wiz.creating = true;
        repaintRail();
        // LIVE_AUDIT_FIX_V1 — визиты, которые ЭТОТ вызов завёл (ensure_visit
        // created), и визиты, в которые легла хоть одна строка. Заведённый, но
        // пустой визит убирается в catch ниже (discard_empty_visit).
        const freshVisitIds = [];
        const visitsWithLines = new Set();
        try {
            const uid = currentUserId();
            const { data: branchRows } = await supabase.from('branches').select('id').eq('active', true).order('id').limit(1);
            const branchId = branchRows && branchRows[0] ? branchRows[0].id : null;

            // DAY_VISIT_V1 — визит = один календарный день (00:00–23:59).
            // Регистратор работает УСЛУГАМИ; каждая услуга ложится в визит
            // СВОЕЙ даты. Визит находит/создаёт сервер (ensure_visit) — число
            // визитов считается само и служит статистике.
            const lineIso = (c) => new Date(c.when || wiz.when).toISOString();
            // DATE_ONLY_V1 — группируем по ЛОКАЛЬНОМУ дню строки: toISOString()
            // в UTC+5 отправил бы полуночную услугу в предыдущий день.
            const lineDay = (c) => String(c.when || wiz.when).slice(0, 10);
            const byDay = new Map();   // 'YYYY-MM-DD' -> [cart lines]
            for (const c of wiz.cart) {
                const day = lineDay(c);
                if (!byDay.has(day)) byDay.set(day, []);
                byDay.get(day).push(c);
            }

            // WIZARD_ONE_ENGINE_V1 — СЛОТ ПРОВЕРЯЕТСЯ ДО ПЕРВОЙ ЗАПИСИ В БАЗУ.
            //
            // Мастер занимал время врача, ни у кого не спросив: двое
            // регистраторов — один в календаре, другой здесь — брали одно и то
            // же время, и ни один об этом не узнавал. Теперь «свободно ли» —
            // это список сервера (calendar_slots), тот самый, который рисует
            // календарь, а не второе мнение браузера.
            //
            // Проверка идёт ПЕРЕД циклом по дням: отказ не должен оставлять за
            // собой ни визита, ни строки услуги, ни счёта.
            // LIVE_AUDIT_FIX_V1 (A5) — хирургия без койки отказывает ДО визита:
            // сервер ловит её только на строке услуги, когда визит уже заведён.
            const noBed = await surgeryBedRefusal(patient.id, wiz.cart.map(c => c.svc));
            if (noBed) { toast(noBed, 'fail'); wiz.creating = false; repaintRail(); return; }
            // DUP_STOP_V1 — ПОВТОР ТОЙ ЖЕ УСЛУГИ В ВИЗИТЕ ДНЯ — ОТКАЗ ДО ПЕРВОЙ ЗАПИСИ. Сервер
            // откажет строке (409 duplicate_order), но визит дня и строки до неё уже были бы
            // записаны. Спрашиваем по каждому дню сметы; строки «из записи» не вставляются, а
            // убранные строки записи снимутся до записи (excludeIds). Администратор и главный
            // врач называют причину — она уходит в строки дня (__repeat_reason) и в журнал счёта.
            const repeatByDay = new Map();
            for (const [day, lines] of byDay) {
                const want = lines.filter(c => !c.booked).map(c => ({
                    ...(lineIdentity(c.svc) || { service_id: c.svc.id }),   // WAIT_REG_V1 (ревью H2) — и консультация по виду приёма
                    doctor_id: Number(c.doctorId || (c.svc.requires_doctor ? wiz.doctorId : null)) || null,
                }));
                const pre = await precheckOrders({ patientId: patient.id, day, lines: want, excludeIds: wiz.dropBooked });
                if (!pre.ok) {
                    if (pre.text) toast(pre.text, 'fail');
                    wiz.creating = false; repaintRail();
                    return;
                }
                if (pre.reason) repeatByDay.set(day, pre.reason);
            }
            // CRM_LINK_ALL_V1 (R7a) — убранные строки записи снимаются с визита, как в календаре
            // (booking_line_remove), до первой записи мастера. WAIT_REG_V1 (ревью) — и анализы заявки
            // отпускаются, и пропуск направления врача пишется — сервером, до ensure_visit (applyDeskDrops).
            if (!(await applyDeskDrops())) { wiz.creating = false; repaintRail(); return; }
            const emergencyByDay = await gateDaySlots(byDay);
            if (!emergencyByDay) {   // отказались от экстренной записи
                toast(tr('Запись не сохранена — время занято.'), 'info');
                wiz.creating = false; repaintRail();
                return;
            }
            // DIAG_ROUTE_V1 (ревью M-1) — исполнитель строки записи, у которой его не было:
            // той же дверью, что «Сменить врача» карты пациента, ДО визита и счёта. Отказ —
            // запись стоит, ничего не выставлено.
            for (const c of wiz.cart) {
                if (!c.booked || !c.booked.setDoctor || !c.doctorId) continue;
                const err = await setLinePerformer({ patientId: patient.id, vsId: c.booked.vsId, doctorId: c.doctorId });
                if (err) {
                    toast(trf('Исполнитель услуги «{name}» не записан: {msg}', { name: c.svc.name || '', msg: tr(err) }), 'fail');
                    wiz.creating = false; repaintRail();
                    return;
                }
                c.booked.setDoctor = false;   // записан — строка записи с исполнителем, повтор его не пишет
            }

            let invoicesOk = 0, invoiceFail = '';
            let billedLines = 0;                           // REFERRAL_BILL_V1 — сколько строк легло в счета
            const appendNotes = [];                        // INVOICE_APPEND_V1 — «Добавлено в счёт № …»
            // REFERRAL_BILL_V1 (дополнение 29.09) — плательщик в карте у врача:
            // счёт не выставляется вовсе, строки ждут кассу («Ждут счёта»).
            const billNow = wiz.raiseInvoice && !leaveForCashier();
            const aktJobs = [];                            // AKT_DOC_V1 — акты по счетам контрагентов
            let firstInvoice = null;                       // WIZ_INVOICE_PRINT_V1 — печатаем первый счёт
            const patientInvoices = [];                    // DEPOSIT_WALLET_V1 — счета пациента для «с баланса»
            const lineByVsId = new Map();                  // QUEUE_TICKET_V1 — vsId -> cart line
            // DOCTOR_REFER_WIZARD_V1 (2026-09-16) — мастер ОТЧИТЫВАЕТСЯ, что
            // именно он записал. Кабинет врача печатает по этому списку
            // «Маршрутный лист», поэтому строки собираются в том порядке, в
            // каком врач их выбрал. Вызовы, которые аргумент не принимают
            // (карта пациента, CRM), ничего не замечают.
            const booked = [];
            const attachFail = [];   // DOCTOR_REFERRAL_DESK_V1 — рекомендации, которые сервер не закрыл
            const invoicedVisits = new Set();   // WAIT_REG_V1 (ревью) — визиты, по которым этот вызов выставил счёт
            const todayVisits = new Set();      // WAIT_REG_V1 (ревью) — сегодняшние визиты, в которые легли строки
            // DISCOUNT_CARRY_V1 — скидка идёт на счета пациента по порядку дней:
            // сколько влезло в первый, остаток — в следующий (см. ниже).
            // PACKAGES_V1 (ревью I-1) — переносится только скидка на строки без
            // своей (restDiscount): скидку пакета сервер считает по строкам сам.
            // REFERRAL_BILL_V1 — врач ручной скидки не даёт: в счёт уходит 0
            // (скидку группы пациента и пакета сервер даст сам).
            let discountLeft = doctorBill ? 0 : oneDayDiscountSend();   // ревью, остаток 6 — в счёт — прежнее, не показанное
            // INVOICE_APPEND_V1 (ревью-2) — смета на несколько дней: процент —
            // каждому дню свой, переносится только сумма (dayDiscountPlan).
            const dayPlan = doctorBill ? null : dayDiscountPlan();
            if (dayPlan) discountLeft = dayPlan.carry;
            // INVOICE_APPEND_V1 (ревью M1) — баланс или карта заплатят сразу после
            // выставления: счёт пациента — НОВЫЙ (append: false), как в 3.20.0.
            // В дописанном счёте оплата этой сметы была бы частичной, а оплата
            // отпускает в очередь ВСЕ строки счёта — и прежние, неоплаченные.
            const spendStored = canSpendStoredValue()
                && ((wiz.useBalance && (Number(wiz.balance) || 0) > 0) || !!wiz.card);
            for (const [day, lines] of [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
                // самый ранний слот дня — время визита; врач дня — первый врач строк.
                // DATE_ONLY_V1 — полуночные услуги без времени не должны перебивать
                // реальный слот записи: считаем по ним только если других нет.
                const timed = lines.filter(c => !c.dateOnly);
                const earliest = (timed.length ? timed : lines).map(lineIso).sort()[0];
                const dayDoc = (lines.find(c => c.doctorId) || {}).doctorId || wiz.doctorId || null;
                // INVOICE_APPEND_V1 (ревью-2) — доля дня в плане скидки и что применил его счёт пациента.
                const dayRow = dayPlan ? (dayPlan.byDay.get(day) || { pct: 0, reserve: 0 }) : null;
                let dayApplied = 0, dayFailed = false;
                // VISITS_ONE_DOOR_V1 — ЗАВЕСТИ ВИЗИТ ДНЯ И ЗАНЯТЬ СЛОТ — ОДИН
                // ВЫЗОВ. Раньше это были два: ensure_visit (вставка без единой
                // проверки) и только потом calendar_book. Отказ второго
                // оставлял после себя созданный scheduled-визит — сироту:
                // пациента никто не ждёт, а слот он держит. Теперь слот
                // проверяется ДО первой записи в базу, ставится тем же
                // calendar_book, а если тот всё-таки откажет (настоящая гонка
                // с соседним оператором) — сервер удаляет только что созданную
                // строку сам. После отказа не остаётся ничего.
                //
                // ЧТО ИМЕННО ПРОВЕРЯЕТСЯ И ЧТО НЕТ — три случая, и ни один
                // больше не молчит:
                //   • есть головная строка со временем → book, проверка,
                //     запись. Работает и когда визит дня УЖЕ БЫЛ: время его не
                //     двигает (это время первого прихода пациента), но
                //     выбранное регистратором время сервер всё равно проверяет
                //     — иначе стойка обещает приём, которого не будет;
                //   • строка БЕЗ ВРЕМЕНИ (услуга «на дату», dateOnly) — слота
                //     нет вовсе: она ложится в visit_services со своей датой и
                //     времени врача в календаре не занимает. Проверять нечего;
                //   • врач с ЖИВОЙ ОЧЕРЕДЬЮ (scheduling_mode='live_queue') —
                //     слотов не держит по устройству: очередь решает на месте.
                //     Проверять тоже нечего.
                // Последние два отсекает headTimedLine — там же, где решается,
                // что считать «временем визита».
                // CRM_LINK_ALL_V1 (R7a) — строка «из записи» с прежним временем слот не
                // занимает заново (он уже её); «сейчас» ли это — решает и её время.
                const timedHead = headTimedLine(lines.filter(c => !bookedKeepsSlot(c)));
                const bookedHead = headTimedLine(lines.filter(c => bookedKeepsSlot(c)));
                const emgReason = emergencyByDay.get(day) || null;
                const evArgs = {
                    patient_id: patient.id, date: earliest,
                    doctor_id: dayDoc ? Number(dayDoc) : null,
                    visit_type: wiz.visitType,
                    // REFERRAL_LINE_V1 (ревью полировки L-1) — только «Кто направил», выбранный
                    // стойкой руками; мастер направления врача его не шлёт, от врача сервер не читает.
                    referral_source_id: !referralMode && canNameVisitSource() && wiz.sourceId ? Number(wiz.sourceId) : null,   // DIAG_ROUTE_V1 (D8)
                    branch_id: branchId,
                    notes: wiz.notes.trim() || null,
                };
                if (timedHead) {
                    evArgs.book = {
                        doctor_id: Number(timedHead.doctorId),
                        service_id: isConsultPick(timedHead.svc) ? undefined : timedHead.svc.id,   // WAIT_REG_V1 (ревью H2) — у вида приёма услуги каталога нет
                        start: new Date(timedHead.when).toISOString(),
                        duration_minutes: lineDuration(timedHead),
                    };
                    if (emgReason) { evArgs.book.emergency = true; evArgs.book.emergency_reason = emgReason; }
                } else {
                    // JOIN_EXTENDS_BOOKING_V1 — новые строки дня идут в запись пациента (ridesBooking):
                    // брони нет, а запись удлиняется на их длительность, если время за ней свободно
                    // (решает сервер, ensure_visit join; занято — запись остаётся своей длины).
                    // ревью M2 — строки по кодам услуг (сервер считает длину из строк записи, повтор
                    // не растит); только к самой записи-визиту (строка второго врача — не запись).
                    const riders = lines.filter((c) => ridesBooking(c) && (joinFor(c.doctorId, day) || {}).head);
                    if (riders.length) {
                        const r0 = riders[0];
                        evArgs.join = {
                            doctor_id: Number(r0.doctorId),
                            start: new Date(r0.when).toISOString(),
                            lines: riders.filter((c) => c.doctorId === r0.doctorId && c.when === r0.when)
                                .map((c) => (isConsultPick(c.svc) ? { consultation_type_id: Number(c.svc.consultation_type_id) } : { service_id: Number(c.svc.id) })),
                        };
                    }
                }
                // CRM_LINK_ALL_V1 (R3; решение владельца D2) — регистрация на СЕГОДНЯ «сейчас»
                // (живая очередь, услуги без времени или слот не позже чем через 30 минут) —
                // приход к стойке, как быстрая регистрация: карточка CRM сразу «Пришёл».
                // Слот позже сегодня — запись («Записан»). Сервер верит desk только
                // регистратуре и администратору и проверяет слот сам (ensure_visit).
                const deskHead = timedHead || bookedHead;   // CRM_LINK_ALL_V1 (R7a)
                if (isDeskNow({ dayIso: day, todayIso: isoDay(Date.now()), headStartMs: deskHead ? new Date(deskHead.when).getTime() : null, nowMs: Date.now() })) {
                    evArgs.desk = true;
                }
                // WAIT_REG_V1 (ревью H1) — анализы заявки, убранные с причиной, сервер уже отпустил
                // (applyDeskDrops): визит дня их не берёт, второго вызова ensure_visit больше нет.
                const { data: ev, error: evErr } = await supabase.rpc('ensure_visit', evArgs);
                if (evErr) {
                    // ревью M4 — запись изменилась, пока мастер был открыт: записи пациента и
                    // свободное время перечитываются, регистратор выбирает время ещё раз.
                    if (evErr.code === 'join_target_gone') {
                        forgetSlots();
                        wiz.bookingsReady = loadPatientBookings(patient && patient.id)
                            .then((b) => { wiz.bookings = b; }).catch(() => { wiz.bookings = []; });
                    }
                    // Отказ сервера показывается ЕГО словами (он называет врача
                    // и занятое время), а не «ensure_visit failed».
                    throw new Error(trf('Визит на {day}: {msg}', { day, msg: bookErrorText(evErr) }));
                }
                const visit = ev.visit;
                if (ev.created && visit && visit.id) freshVisitIds.push(visit.id);   // LIVE_AUDIT_FIX_V1
                // CRM_REAL_BOOKING_V1 — ОТВЕТ ЧИТАЕТСЯ ЦЕЛИКОМ (ensure-visit-answer.js).
                //
                // Перенос ПУСТОГО визита дня (moved) — успех, о котором говорят
                // вслух: прежнего часа у пациента больше нет.
                //
                // ВИЗИТ ДНЯ УЖЕ С РАБОТОЙ (booked:false, reason:'day_visit_busy')
                // — здесь это НЕ ОТКАЗ, и это разница между мастером и карточкой
                // заявки (разбор ревью, R1). Мастер — дверь ПРИВЯЗКИ: «Направить
                // на услуги» из кабинета врача и «анализы утром, консультация
                // после обеда» у стойки — это вторая услуга в ТОТ ЖЕ день, а
                // визит у пациента на день один, и календарь второго тоже не
                // заведёт. Отказ оставлял такого пациента без строк, без счёта и
                // без маршрутного листа. Поэтому услуги ложатся в существующий
                // приём со своим scheduled_at, как и до слотов; головной слот
                // при этом НЕ занят — и об этом сказано вслух, чтобы регистратор
                // не обещал пациенту час, которого в календаре нет. Карточка
                // заявки на тот же ответ отказывает: у колл-центра слот — и есть
                // вся работа. Быстрая регистрация book: не шлёт.
                const answer = readEnsureVisit(ev, { time: timedHead ? fmtSlot(new Date(timedHead.when).getTime()) : '' });
                if (answer.busy) toast(answer.text + ' ' + tr('Услуги записаны на существующий приём.'), 'warn');
                if (answer.moved) toast(answer.text, 'info');
                // ревью M5 — присоединение не удлинило запись (следующая запись / конец приёма) — сказать.
                if (ev.joined && ev.extended === false && (ev.next || ev.until)) {
                    toast(joinExtensionNote({ ends: ev.ends, next: ev.next, until: ev.until }, trf), 'warn');
                }
                if (ev.booked) forgetSlots();

                if (!ev.booked && emgReason) {
                    // Визит дня уже был — экстренная причина всё равно обязана
                    // остаться В САМОЙ ЗАПИСИ (visits.notes уезжает филиалам).
                    // i18n-exempt: строка ПИШЕТСЯ В БАЗУ (причина в самой записи), а не рисуется
                    const mark = trf('Экстренная запись поверх занятого времени: {reason}', { reason: emergencyByDay.get(day) });
                    await supabase.from('visits')
                        .update({ notes: (visit.notes ? visit.notes + '\n' : '') + mark })
                        .eq('id', visit.id);
                }

                // REFBILL_REVIEW_V1 (ревью C1) — у врача тариф строк дня — свежий
                // расчёт сервера на ЭТОТ визит: сервер сверяет счёт врача с
                // quoteTier (пациент, день визита, сам визит исключён) и чужой
                // тариф отказывает. Смета спрашивала раньше и без визита — строки
                // прошлых дней этой же записи и строки визита дня она видела иначе.
                if (doctorBill) await requoteDay(visit.id, day, lines);

                const vsIds = [];
                const coveredVsIds = [];   // COVERAGE_SPLIT_V1 — строки за счёт контрагента
                for (const c of lines) {
                    // CRM_LINK_ALL_V1 (R7a) — строка «из записи» уже в этом визите: второй не вставляем.
                    // CRM_LINK_ALL_V1 (повторное ревью денег, S2) — строка «из записи» живёт в визите
                    // записи; визит дня оказался другим — отказ словами, а не вторая строка.
                    if (c.booked && Number(c.booked.visitId) !== Number(visit.id)) {
                        throw new Error(tr('Запись пациента на сегодня — другой визит. Откройте визит из календаря.'));
                    }
                    if (c.booked && Number(c.booked.visitId) === Number(visit.id)) {
                        const bid = Number(c.booked.vsId);
                        vsIds.push(bid);
                        visitsWithLines.add(visit.id);
                        lineByVsId.set(bid, c);
                        const bDoc0 = c.doctorId ? wiz.doctors.find(x => String(x.id) === String(c.doctorId)) : null;
                        booked.push({
                            visit_service_id: bid,
                            visit,
                            service: { id: c.svc.id, name: c.svc.name, room_id: c.svc.room_id ?? null, department_id: c.svc.department_id ?? null },
                            doctor: c.doctorId ? { id: Number(c.doctorId), name: (bDoc0 && (bDoc0.full_name || bDoc0.username)) || '' } : null,
                            price: cartLinePrice(c),
                            scheduled_at: c.when ? new Date(c.when).toISOString() : null,
                        });
                        if (isCovered(c)) coveredVsIds.push(bid);
                        continue;
                    }
                    const consultLine = isConsultPick(c.svc);   // WAIT_REG_V1 (ревью H2) — консультация по виду приёма
                    const row = {
                        visit_id: visit.id,
                        service_id: consultLine ? null : c.svc.id,
                        quantity: c.qty,
                        // The server re-prices authoritatively when the invoice is
                        // created; seeding the same number here keeps the patient
                        // card from briefly showing a different one.
                        unit_price: cartLinePrice(c),
                        total: cartLinePrice(c) * c.qty,
                        status: 'added',
                    };
                    // VISIT_TIER_PRICING_V1 — the till re-prices by this word; у вида приёма — цена врача (B7).
                    if (consultLine) row.consultation_type_id = Number(c.svc.consultation_type_id);
                    else row.price_tier = lineTier(c);
                    // PACKAGES_V1 (ревью I-3) — пакет ставится, только если он
                    // действует в день ЭТОЙ строки: строку могли перенести на
                    // другой день, и сервер отказал бы (routes/db.js). Вне срока
                    // строка записывается по обычной цене — и об этом сказано.
                    if (c.package && c.package.id) {
                        if (packageValidOn(c.package, lineDay(c))) row.package_id = c.package.id;
                        else toast(trf('Пакет «{name}» не действует {day} — «{svc}» записана без скидки пакета.',
                            { name: c.package.name, day, svc: c.svc.name }), 'warn');
                    }
                    // SCHED_V1 — врач и время строки из inline-планировщика; фолбэк —
                    // врач шага 2 для врачебных услуг (как раньше).
                    const lineDoc = c.doctorId || (c.svc.requires_doctor ? wiz.doctorId : null);
                    if (lineDoc) row.doctor_id = Number(lineDoc);
                    if (c.when) row.scheduled_at = new Date(c.when).toISOString();
                    if (uid != null) row.created_by = uid;
                    // REFERRAL_LINE_V1 — направивший строки (сервер примет его только от стойки и
                    // проверит, что источник включён; врачу ставит его источник сам). Строке из
                    // рекомендации направившего ставит сервер по самой рекомендации — ниже.
                    const lineSrc = lineReferralSource();
                    if (lineSrc && !c.fromRec) row.referred_by_source_id = lineSrc;
                    // DOCTOR_REFERRAL_DESK_V1 — «Рекомендация для регистратуры» мастера направления врача.
                    const refNote = String(wiz.referralNote || '').trim();
                    if (refNote) row.referral_note = refNote.slice(0, 500);
                    withRepeatReason(row, repeatByDay.get(day));   // DUP_STOP_V1 — обход с причиной (сервер снимет поле)
                    const res = await supabase.from('visit_services').insert(row).select().single();
                    if (res.error) throw new Error(trf('Услуга «{name}»: {msg}', { name: c.svc.name, msg: res.error.message || 'insert failed' }));
                    vsIds.push(res.data.id);
                    visitsWithLines.add(visit.id);   // LIVE_AUDIT_FIX_V1
                    lineByVsId.set(res.data.id, c);
                    // DOCTOR_REFERRAL_DESK_V1 — строка по рекомендации врача: сервер закрывает
                    // рекомендацию и ставит строке направившего (доказательство — сама рекомендация).
                    if (c.fromRec) {
                        const { error: aErr } = await supabase.rpc('referral_recommendation_attach',
                            { recommendation_id: Number(c.fromRec.id), visit_service_id: Number(res.data.id) });
                        if (aErr) attachFail.push(c.svc.name + ': ' + (aErr.message || aErr));
                    }
                    const bDoc = lineDoc ? wiz.doctors.find(x => String(x.id) === String(lineDoc)) : null;
                    booked.push({
                        visit_service_id: res.data.id,
                        visit,
                        service: { id: c.svc.id, name: c.svc.name, room_id: c.svc.room_id ?? null, department_id: c.svc.department_id ?? null },
                        doctor: lineDoc ? { id: Number(lineDoc), name: (bDoc && (bDoc.full_name || bDoc.username)) || '' } : null,
                        price: cartLinePrice(c),
                        scheduled_at: row.scheduled_at || null,
                    });
                    if (isCovered(c)) coveredVsIds.push(res.data.id);
                }

                if (vsIds.length && day === isoDay(Date.now())) todayVisits.add(Number(visit.id));   // WAIT_REG_V1 (ревью)
                if (billNow && vsIds.length) {   // REFERRAL_BILL_V1 — billNow: без плательщика в карте у врача
                    // COVERAGE_SPLIT_V1 — визит делится на ДВА счёта: покрытые
                    // услуги уходят контрагенту (payer_id), остальные — пациенту.
                    // Скидка — только на счёт пациента: контрагент платит по
                    // договору, и «лояльность» к нему не относится.
                    const covered = new Set(coveredVsIds);
                    const patientIds = vsIds.filter(id => !covered.has(id));
                    const jobs = [
                        { ids: patientIds,   payer: null,                    label: 'пациенту' },
                        { ids: coveredVsIds, payer: Number(wiz.payerId) || null, label: 'плательщику', covered: true },
                    ].filter(j => j.ids.length && (j.payer === null || wiz.payKind !== 'self'))
                        // REFERRAL_BILL_V1 — счёт плательщику врач не выставляет:
                        // покрытые строки остаются без счёта — касса видит их в
                        // «Ждут счёта» и выставит страховой или организации.
                        .filter(j => !(doctorBill && j.covered));

                    for (const job of jobs) {
                        // WIZARD_DISCOUNT_V1 — сервер зажимает discount_amount в [0, subtotal].
                        // INVOICE_APPEND_V1 (ревью-2) — по плану дней: процент дня + перенос.
                        // DISCOUNT_V2 (ревью S1 M-1) — промокод не касается ни одной услуги этого счёта — счёт
                        // «Без скидки»: промокод весь уходит дальше, к дню своих услуг.
                        const promoMiss = job.payer === null && !doctorBill && promoMissesLines(job.ids.map((id) => lineByVsId.get(id)));
                        const disc = job.payer === null && !promoMiss ? (dayRow ? dayDiscountSend(dayRow, discountLeft) : discountLeft) : 0;
                        const { data: iRes, error: iErr } = await supabase.rpc('create_invoice_for_visit',
                            { visit_id: visit.id, visit_service_ids: job.ids, discount_amount: disc, payer_id: job.payer,
                                ...(job.payer !== null && chosenPolicy() ? { payer_policy_id: Number(chosenPolicy().id) } : {}),   // INSURANCE_POLICY_V1
                                ...(doctorBill || job.payer !== null ? {} : choiceArgs(promoMiss ? 'none' : choiceToSend(wiz.discountChoice, { groupKnown: wiz.groupKnown, picked: wiz.discountPicked }))),   // DISCOUNT_V2 — сервер считает по выбору; ревью S1 L-3
                                ...(spendStored && job.payer === null ? { append: false } : {}) });   // INVOICE_APPEND_V1 (ревью M1)
                        if (iErr) {
                            // REFERRAL_BILL_V1 — врачу «выставить из визита» не
                            // подсказываем: куда идти, скажет тост ниже («Ждут счёта»).
                            invoiceFail = ' ' + (doctorBill
                                ? trf('Счёт ({day}) не выставлен: {msg}.', { day, msg: String(iErr.message || iErr).replace(/[.\s]+$/, '') })
                                : trf('Счёт ({day}, {label}) не выставлен: {msg} — можно выставить из визита.', { day, label: job.label, msg: iErr.message || iErr }));
                            if (job.payer === null) dayFailed = true;   // ревью-2
                            continue;
                        }
                        invoicesOk++;
                        invoicedVisits.add(Number(visit.id));   // WAIT_REG_V1 (ревью) — по визиту выставлен счёт: отметка не нужна
                        billedLines += job.ids.length;   // REFERRAL_BILL_V1
                        // INVOICE_APPEND_V1 — строки легли в уже выставленный
                        // неоплаченный счёт визита: тот же номер, новая сумма.
                        if (isAppended(iRes)) appendNotes.push(invoiceAppendNote(iRes));
                        // DISCOUNT_CARRY_V1 — остаток скидки переходит на счёт
                        // СЛЕДУЮЩЕГО дня, а не сгорает.
                        //
                        // Раньше здесь стояло discountLeft = 0: вся скидка уходила
                        // в счёт первого дня, сервер зажимал её суммой ИМЕННО ЭТОГО
                        // счёта, а разница молча пропадала. Смета на три дня с
                        // «−200 000», где первый день стоит 50 000, теряла 150 000:
                        // дни 2–3 выставлялись без скидки. Со скидкой суммой это
                        // стало бы нормой, поэтому вычитаем ровно то, что сервер
                        // реально применил, и остаток несём дальше.
                        //
                        // PACKAGES_V1 (ревью I-1) — «применил» = rest_discount:
                        // в invoice.discount_amount лежат ещё и скидки пакета,
                        // и вычитание их съедало бы ручную скидку следующих дней.
                        if (job.payer === null) {
                            const applied = iRes && Number.isFinite(Number(iRes.rest_discount))
                                ? Number(iRes.rest_discount) + (Number(iRes.rated_discount) || 0)   // DISCOUNT_RATES_V1 — и скидка по ставкам
                                : Math.max(0, (Number(iRes && iRes.invoice && iRes.invoice.discount_amount) || 0)
                                    - ((iRes && iRes.items) || []).reduce((s, it) => s + (Number(it.discount_amount) || 0), 0));
                            if (dayRow) dayApplied += applied;   // ревью-2 — перенос считается после дня
                            else discountLeft = Math.max(0, Math.round(discountLeft - applied));
                        }
                        // Печатаем счёт ПАЦИЕНТА: контрагенту чек на руки не нужен.
                        if (job.payer === null && !firstInvoice && iRes && iRes.invoice) firstInvoice = iRes.invoice;
                        if (job.payer === null && iRes && iRes.invoice) patientInvoices.push(iRes.invoice);
                        // AKT_DOC_V1 — счёт контрагента в кассу не попадает: по нему
                        // не берут наличные, расчёт идёт по АКТУ выполненных работ.
                        // Собираем его данные здесь, пока состав дня под рукой.
                        if (job.payer !== null && iRes && iRes.invoice) {
                            aktJobs.push({
                                invoice: iRes.invoice,
                                payerId: job.payer,
                                lines: lines.filter(isCovered),
                                visitDate: day,
                            });
                        }
                    }
                }
                // INVOICE_APPEND_V1 (ревью-2) — остаток переноса на следующий день:
                // процент дня, не применённый его счётом (счёта пациента у дня нет,
                // сервер зажал суммой строк), идёт дальше, как прежде шла вся скидка;
                // применённое сверх — вычитается.
                // INVOICE_APPEND_V1 (ревью, остаток 5) — счёт дня не выставился: его строки
                // касса выставит из визита, и сервер даст им их пол группы — столько день
                // и «применил». Остальное (процент дня сверх пола, перенос суммы) идёт
                // следующему дню. Прежде перенос не трогался вовсе: без группы процент
                // дня пропадал (10 %, первый день не выставился — 130 000 вместо 126 000),
                // с группой пол этих строк ложился сверх сметы.
                if (dayRow) discountLeft = dayDiscountLeft(dayRow, discountLeft, dayFailed ? (dayRow.floor || 0) : dayApplied);
            }

            // QUEUE_TICKET_V1 — номера очереди для всех зарегистрированных услуг:
            // per-врач (консультации), одна на пациента (лаборатория), врач/кабинет
            // (процедуры), per-аппарат (диагностика). Идемпотентно; сбой не
            // блокирует счёт (как в easymed).
            // WAIT_REG_V1 (ревью, решение владельца) — ОФОРМЛЕН БЕЗ СЧЁТА («Сразу выставить счёт» снят или
            // счёт не выставился): сегодняшний визит отмечается «оформлен» (registrar_registered), и пациент
            // уходит из «Ждут регистрации»; строки без счёта ждут кассу («Ждут счёта»). Отметку ставит стойка
            // (администратор, регистратура), не мастер направления врача. Не записалась — сказать словами.
            if (!referralMode && hasActorRole(['admin', 'registrar'])) {
                for (const vid of todayVisits) {
                    if (invoicedVisits.has(vid)) continue;
                    const { error: mErr } = await supabase.rpc('registrar_registered', { visit_id: vid });
                    if (mErr) toast(trf('Услуги записаны, но отметка «оформлен» не поставлена: {msg} — пациент может остаться в списке «Записи CRM».', { msg: tr(mErr.message || String(mErr)) }), 'fail');
                }
            }
            if (attachFail.length) toast(trf('Рекомендация врача не закрыта: {msg}', { msg: attachFail.join('; ') }), 'warn');   // DOCTOR_REFERRAL_DESK_V1
            let queueRows = [];
            try {
                const qIds = [...lineByVsId.keys()];
                if (qIds.length) {
                    const { data: tickets, error: qErr } = await supabase.rpc('issue_queue_numbers', { p_ids: qIds });
                    if (qErr) console.warn('[wizard] queue numbers:', qErr.message || qErr);
                    else {
                        queueRows = (tickets || []).map(t => ({
                            service: (lineByVsId.get(t.visit_service_id) || { svc: {} }).svc.name || 'Услуга',
                            label: t.label || '', number: t.number, key: t.queue_key || '',
                        }));
                    }
                }
            } catch (e) { console.warn('[wizard] queue numbers:', e && e.message); }

            // DEPOSIT_WALLET_V1 — «Баланс: использовать»: счета пациента по
            // порядку дней, каждому — не больше его суммы и остатка баланса.
            // CARD_BALANCE_V1 — выбранная карта платит первой, баланс — следом.
            let balanceMsg = '';
            // INVOICE_APPEND_V1 (ревью M1) — когда платят балансом или картой, счета
            // пациента этой записи — новые (append: false выше), в них только её
            // строки. Потолок — сумма ЭТИХ счетов по серверу, а не итог сметы
            // (grandTotal — все дни и строки плательщика).
            const billedDue = patientInvoices.reduce((s, i) => s + Math.max(0, (Number(i.total_amount) || 0) - (Number(i.paid_amount) || 0)), 0);
            const wallet = wiz.useBalance ? Math.min(Number(wiz.balance) || 0, billedDue) : 0;
            const card = wiz.card ? { id: wiz.card.id, remaining: Math.min(cardRemaining(wiz.card), billedDue) } : null;
            if (card && !canSpendStoredValue()) balanceMsg += ' ' + tr('Оплату картой проведёт касса.');
            if (canSpendStoredValue() && patientInvoices.length && (wallet > 0 || card)) {
                const paidRes = await payFromStoredValue(patientInvoices, { wallet, card, source: wiz.wallet });   // CASHBACK_LIMIT_V1
                if (paidRes.card > 0) balanceMsg += ' ' + trf('Картой оплачено {sum} сум.', { sum: fmtPrice(paidRes.card) });
                if (paidRes.wallet > 0) balanceMsg += ' ' + trf('С баланса списано {sum} сум.', { sum: fmtPrice(paidRes.wallet) });
                if (paidRes.kept > 0) balanceMsg += ' ' + walletKeptText(paidRes, fmtPrice);   // CASHBACK_LIMIT_V1
                for (const m of paidRes.errors) toast(trf('Баланс не списан: {msg}', { msg: m }), 'fail');
            }

            // WIZ_INVOICE_PRINT_V1 — сразу открываем печатную форму счёта
            // (бланк «Счёт» из Настройки → Документы; с блоком номеров очереди).
            //
            // V3120_FIX — ЛИСТ НА КАЖДЫЙ СЧЁТ ПАЦИЕНТА, из того, что записал сервер.
            // Многодневная запись выставляет по счёту на день, а печатался один:
            // номер счёта первого дня, строки ВСЕХ дней и сумма, посчитанная на
            // экране (с общей скидкой, которую сервер разложил по дням иначе).
            // Кассе приходили счета, ни один из которых не совпадал с бумагой.
            // Теперь как в service-picker-modal: номер, строки, скидка и сумма —
            // ровно выставленные; очередь и исполнитель — по строкам ЭТОГО счёта.
            // REFERRAL_BILL_V1 — у врача счёт не печатается: его бумага —
            // «Маршрутный лист» кабинета («Оплатите в кассе…»), чек с талонами
            // очереди печатает касса при оплате. Второе окно печати у врача
            // было бы лишним.
            if (firstInvoice && patientInvoices.length && !doctorBill) {
                try {
                    // PAYER_FROM_SETTINGS_V1 — на печатном счёте плательщик назван
                    // так же, как в настройках и в подтверждении мастера.
                    const _p = wiz.payers.find(p => String(p.id) === String(wiz.payerId));
                    /* i18n-exempt-start: печатный счёт (бланк) — печатный документ, намеренно русский */
                    const payLabel = _p
                        ? _p.name + ' · ' + payerKindRu(_p.kind)
                            + (wiz.payMethod === 'dms' && wiz.policyNo.trim() ? ' · полис ' + wiz.policyNo.trim() : '')
                        : '';
                    // INVOICE_DOCTOR_V1 — врач в каждой строке услуги («Услуга ·
                    // Врач», withPerformer), а при одном враче на весь заказ — ещё
                    // и отдельной строкой в шапке.
                    const docName = (c) => {
                        const id = c.doctorId || (c.svc.requires_doctor ? wiz.doctorId : null);
                        const d = id ? wiz.doctors.find(x => String(x.id) === String(id)) : null;
                        return d ? (d.full_name || d.username || '') : '';
                    };
                    const orderDocs = [...new Set(wiz.cart.map(docName).filter(Boolean))];
                    const extraPatient = orderDocs.length === 1 ? [['Врач', orderDocs[0]]] : [];
                    const extraBilling = [
                        ...(payLabel ? [['Программа', payLabel]] : []),
                        ...(wiz.promo ? [['Промокод', wiz.promo.name]] : []),
                    ];
                    /* i18n-exempt-end */
                    for (const pInv of patientInvoices) {
                        // PRINT_AUTO_V1 — счета открываются сами после сохранения (по одному на счёт): только показ.
                        const r = await printInvoiceSheetById({ supabase, printableSheet, invoiceId: pInv.id, withPerformer: true, extraPatient, extraBilling, autoPrint: false });
                        if (r && !r.ok) console.warn('[wizard] invoice print:', pInv.id, r.reason);
                    }
                } catch (e) { console.warn('[wizard] invoice print:', e); }
            }

            // Payer choice lives on the patient (no per-invoice payer locally).
            // PAY_DMS_V1 — при ДМС сохраняем и номер полиса (mig 034).
            // LIVE_AUDIT_FIX_V1 — только тем, кому реестр даёт правку карты;
            // отказ не глотается.
            if (wiz.payerId !== 'self' && canSavePatientPayer) {
                // INSURANCE_POLICY_V1 — программа запоминается в карте (payerCardPatch).
                const patch = payerCardPatch({ payerId: wiz.payerId, policyId: wiz.policyId, policyNo: wiz.payMethod === 'dms' ? wiz.policyNo : '',
                    cardPayerId: wiz.cardPayerId, cardPolicyId: wiz.cardPolicyId });
                const { error: pErr } = await supabase.from('patients').update(patch).eq('id', patient.id).select().single();
                if (pErr) toast(trf('Плательщик в карте пациента не сохранён: {msg}', { msg: pErr.message || pErr }), 'fail');
            }

            // AKT_DOC_V1 — по счёту контрагента печатается АКТ выполненных работ:
            // в кассу такой счёт не попадает (наличных по нему не берут), и
            // закрывающим документом для страховой/организации служит акт.
            for (const job of aktJobs) {
                // ACT_SHEET_V1 — талон связан с услугой полем service, и берём
                // мы только строки ЭТОГО акта: у второго плательщика свой акт и
                // свои номера, чужие на нём — прямая дезинформация регистратуры.
                const names = new Set((job.lines || []).map(c => c.svc.name));
                const aktQueue = queueRows.filter(q => names.has(q.service));
                try { printAkt({ ...job, queue: aktQueue }); } catch (e) { console.warn('[wizard] akt print:', e); }
            }

            const dayWord = byDay.size > 1 ? ' ' + trf('(дней: {n})', { n: byDay.size }) : '';
            const cashInvoices = invoicesOk - aktJobs.length;
            // REFERRAL_BILL_V1 — строки врача, оставшиеся без счёта (галочка
            // снята, отказ сервера, строки плательщика), касса видит в
            // «Приём оплат» → «Ждут счёта» (cashier_unbilled): туда и тост.
            const leftUnbilled = doctorBill && billedLines < booked.length;
            const invMsg = (invoiceFail || [
                !canInvoice ? ' ' + tr('Счёт выставит касса.') : '',
                cashInvoices - appendNotes.length > 0 ? ' ' + tr('Счёт пациента выставлен — виден в кассе.') : '',
                appendNotes.length ? ' ' + appendNotes.join('. ') + '.' : '',   // INVOICE_APPEND_V1
                aktJobs.length ? ' ' + tr('Услуги плательщика — по акту, в кассу не идут.') : '',
            ].join('')) + (leftUnbilled ? ' ' + tr('Счёт выставит касса — пациент в «Приём оплат» → «Ждут счёта».') : '');   // REFERRAL_BILL_V1
            toast(tr('Услуги добавлены') + dayWord + '.' + invMsg + balanceMsg, invoiceFail ? 'info' : 'ok');
            close();
            if (typeof onSaved === 'function') {
                await onSaved({
                    visit:  booked.length ? booked[0].visit : null,
                    visits: [...new Map(booked.map(b => [b.visit.id, b.visit])).values()],
                    rows:   booked,
                });
            }
        } catch (e) {
            // LIVE_AUDIT_FIX_V1 — пустой визит за отказом не остаётся.
            for (const vid of freshVisitIds) {
                if (visitsWithLines.has(vid)) continue;
                try {
                    const { error: dErr } = await supabase.rpc('discard_empty_visit', { visit_id: vid });
                    if (dErr) console.warn('[wizard] discard empty visit', vid, dErr.message || dErr);
                } catch (de) { console.warn('[wizard] discard empty visit', vid, de && de.message); }
            }
            toast(trf('Не удалось сохранить услуги: {msg}', { msg: (e && e.message) || e }), 'fail');
            wiz.creating = false;
            repaintRail();
        }
    }
}
