// Service picker modal — three cascading columns (Type → Service → Doctor)
// layered above another modal. Used by:
//   * the visit modal's Services tab "Add service" button,
//   * the service-workspace "Refer to …" buttons (Types locked — only
//     Services + Doctors visible),
//   * the patient card "Create visit" flow.
// Calls onPick({ service, doctor }) on confirm.
//
// Behaviour:
//   • Services and Doctors are searchable independently — the user does NOT
//     have to pick a Type first. Typing in the Service search reveals every
//     matching service across all types; typing in the Doctor search reveals
//     every matching doctor.
//   • When a service is picked we auto-select its service_type so the Types
//     column reflects the implied filter.
//
// Options:
//   visitDoctorId    – pre-select this doctor.
//   onPick           – callback.
//   title            – modal heading.
//   titleIcon        – icon name shown next to the heading.
//   confirmLabel     – text of the confirm button.
//   confirmIcon      – icon shown on the confirm button.
//   lockedTypeNames  – array of substrings (case-insensitive). On load, the
//                      first service_type whose name contains any of them is
//                      auto-selected and the Types column is hidden. If
//                      nothing matches the column stays visible as fallback.

import { supabase } from '../../supabase.js';
// REFERRAL_SOURCE_CODE_V1 — подпись партнёра одна на все экраны регистратора.
import { referralSourceLabel } from '../../shared/referral-label.js?v=rl1';
import { h, Icon, clear, toast, Avatar, initials, avColor } from '../ui.js';
// QUICK_PATIENT_V1 — savePatient/loadPatientById ушли отсюда вместе с
// мини-формой заведения пациента: карту заводит общее окно быстрой
// регистрации (quick-patient-modal.js), и путь сохранения теперь один.
import { loadPatientsPaged, insertRow, currentUser } from '../data.js';
import { logPatientActivity } from './activity-log.js';   // BOOK_WIZARD_V1
import { canWriteServiceTemplates, canAddVisitLines, canNameVisitSource } from '../permissions.js';   // LIVE_AUDIT_FIX_V1 — шаблоны сметы · DIAG_ROUTE_V1 (D8) — шаг «Направление»
import { precheckOrders, withRepeatReason } from './dup-order-check.js';   // DUP_STOP_V1 — повтор услуги в визите дня — отказ до записи
import { serviceRoute, ROUTE_SELECT, performerRequired } from '../../shared/service-route.js';   // DIAG_ROUTE_V1 (3.22.0, ревью L-5) — маршрут решает группа, одним правилом · LAB_NO_DOCTOR_V1 — ROUTE_SELECT
import { surgeryBedRefusal, linePerformer } from './visit-line-row.js';   // LIVE_AUDIT_FIX_V1 — консультация, хирургия без койки; BACKLOG_1011_V1 — исполнитель по умолчанию
import { gw } from '../gateway.js';
import { clinicFlags } from '../clinic-flags.js';   // CUSTOM_CLINIC_V1
import { printableSheet } from './doc-settings.js?v=noqr1';   // insurance/B2B: print statistics act
import { tr, trf } from '../i18n.js';   // WIZ_TEMPLATES_V1 + I18N_COVERAGE_V1 — перевод СНАЧАЛА, подстановка ПОТОМ
import { resolveTypeId } from './service-group.js?v=aug17e';   // SERVICE_GROUPS_V1 — group filtering must survive a NULL type_id
// VISIT_TIER_PRICING_V1 — цена по счёту визита: смета спрашивает сервер, что
// эти услуги стоят ЭТОМУ пациенту сегодня, и кладёт ответ на строки.
import { tierLabel, tierApplies, quotableIds, applyQuotes, resetQuotes, priceTierOf } from '../visit-tier-logic.js';
// OWN_PRICE_TIER_RATIO_V1 — своя цена врача со скидкой яруса: правило одно с сервером.
import { ownPriceFromRates, serviceLinePrice } from '../../shared/own-price-rule.js';
import { isOn } from '../../shared/flags.js';   // CLINIC_API_FIX_V1 — флаги 0/1 из базы
import { packedDayStarts, dayStartFits } from '../../shared/slot-pack.js';   // SLOT_PACK_V1 — начала вплотную, то же правило, что у сервера
import { consultPrice, consultOffered, consultMinutes } from '../../shared/consultation-price.js';   // DOCTOR_PROFILE_V1
import { discountBlockReason, eligibleDiscounts, discountValue, discountOptionParts, localYmd, isStoredValueCard, cardRemaining } from '../discount-rules.js';   // DISCOUNT_RULES_V1 · CARD_BALANCE_V1
import { canSpendStoredValue, loadPatientWallet, payFromStoredValue, walletAvailable, walletUseText, walletKeptText } from '../stored-value-pay.js';   // DEPOSIT_WALLET_V1, CASHBACK_LIMIT_V1
// CRM_LINKS_V1 — и чтение «что ждёт пациента в этот день», и правило закрытия
// строк живут в одном модуле на все окна: копии этого кода уже разъезжались.
// CRM_REAL_BOOKING_V1 (2026-09-21) — закрытия строк здесь больше нет: приход
// доказывает событие, и видит его сервер (crm/visit-status.js).
import { pendingCrmLines } from '../crm-lines.js';
import { crmLineBadge, crmBookedBadge } from './crm-smeta-badge.js';   // CRM_SMETA_BADGE_V1 — «из заявки» заметно в смете
// MODAL_STACK_V1 — ESCAPE ПРИНАДЛЕЖИТ ВЕРХНЕМУ ОКНУ.
//
// Каталог услуг слушает Escape на document всё время, пока открыт. Но поверх
// него встают чужие окна на своих этажах: привязка пациента (150), окно
// «Новый пациент» (155), страж дубликатов (160), шаблоны сметы (170). Слушают
// они ТОТ ЖЕ document, и один Escape доходил до обоих: верхнее окно
// закрывалось правильно, а каталог под ним — заодно, вместе с набранной сметой
// и привязанным пациентом.
//
// Правило живёт в одном месте на всё приложение (views/modal-stack.js): две
// копии одного правила расходятся молча, и наружу это выходит как «Esc закрыл
// не то окно».
import { coveredByHigherModal } from './modal-stack.js?v=ms1';
// PACKAGES_V1 — «Шаблоны» каталога — это пакеты: только действующие сегодня,
// со скидкой и сроком в строке; строка сметы помнит свой пакет.
import { listTemplates, packageValidOn, cartPackage } from './service-templates.js?v=tpl1';   // SERVICES_PACKAGES_V1 — cartPackage: цена услуги в пакете
import { packageTermsText } from './template-picker-modal.js?v=tpl1';
import { nearestFree, noFreeText, nearestButtonText, visitDayNote } from './pick-day.js';   // PICK_DAY_V1 — нет времени сегодня — день выбирает регистратор
import { loadPatientBookings, bookedJoinFor, joinMinutes, joinExtensionNote } from './booked-rows.js';   // JOIN_EXTENDS_BOOKING_V1 (ревью M5) — joinExtensionNote   // BOOKED_JOIN_V1 — услуга к записанному врачу — в его запись
import { groupOf, discountChoiceOptions, choiceArgs, choiceFloorPct, choiceReason, fallbackChoiceKey } from '../discount-choice.js';   // DISCOUNT_V2 — одна скидка на выбор; fallbackChoiceKey — ревью S1 L-3
import { ratedOutcome } from '../discount-rates.js';   // DISCOUNT_RATES_V1 — скидка по ставкам услуг, как посчитает счёт
import { isAppended, invoiceAppendNote } from '../invoice-append.js';   // INVOICE_APPEND_V1 — «Добавлено в счёт № …»
import { policyLineOff, policyOff, policiesOfPayer, policyMissing, defaultPolicyId, payerCardPatch } from '../../shared/payer-policy-rule.js';   // INSURANCE_POLICY_V1 — скидка по программе: одно правило с сервером
import { payerPolicyField, policyLabel } from './payer-policy-field.js';   // INSURANCE_POLICY_V1
import { printInvoiceAct } from './payer-act.js?v=act1';   // INSURANCE_POLICY_V1 — акт плательщика одной сборкой с мастером и кассой
import { canSavePatientPayer } from '../permissions.js';   // INSURANCE_POLICY_V1
import { printInvoiceSheetById } from './receipt-print.js?v=rp1';   // INVOICE_APPEND_V1 — дописанный счёт печатается целиком, из строк сервера

// PROC_PERFORMER_V1 — роли, которым можно поручить процедуру. Врач сюда
// попадает НЕ отсюда, а по is_doctor (ADMIN_DOCTOR_LIST_V1) — см.
// isProcedurePerformer ниже и его двойника на сервере, rpc/procedures.js.
const PROC_ROLES = ['doctor', 'head_doctor', 'nurse', 'senior_nurse'];

// DOCTOR_ROUTE_V1 — what a booking produced, for onBooked(summary).
function bookedSummary(visit, vsRows) {
    return {
        visit,
        rows: (vsRows || []).map((r) => ({
            visit_service_id: r.vs && r.vs.id != null ? r.vs.id : null,
            service: r.a && r.a.service ? { id: r.a.service.id, name: r.a.service.name, room_id: r.a.service.room_id ?? null, department_id: r.a.service.department_id ?? null } : null,
            doctor: r.a && r.a.doctor ? { id: r.a.doctor.id, name: r.a.doctor.name || r.a.doctor.full_name || '' } : null,
            price: r.unitPrice,
            scheduled_at: (r.a && r.a.startISO) || null,
        })),
    };
}

// DIAG_ROUTE_V1 (3.22.0, ревью L-5) — «кабинетная» и «процедурная» услуга каталога записи — по
// общему правилу маршрута (shared/service-route.js), а не своим сравнением services.type: для
// всех групп, кроме «Консультаций», ответ прежний; анализ и процедура группы «Консультации»
// (отделение / тип каталога) больше не получают «всех врачей» запасным списком.
export const pickerIsCabinetRouted = (svc) => serviceRoute(svc) === 'cabinet';
export const pickerIsProcedureRouted = (svc) => serviceRoute(svc) === 'procedure';

export function openServicePickerModal({
    visitDoctorId   = null,
    onPick,
    title           = 'Добавить услугу к визиту',
    titleIcon       = 'Plus',
    confirmLabel    = 'Готово',
    confirmIcon     = 'Check',
    lockedTypeNames = null,
    // ACT_ADD_SERVICE_V1 — ПОКАЗАТЬ ТОЛЬКО ЭТИ РАЗДЕЛЫ (подстроки, без регистра).
    // Отличается от lockedTypeNames тем, что разделов может остаться несколько:
    // «Анализы и диагностика» — это лаборатория, диагностика и лучевая сразу, и
    // выбирает между ними врач. Если подошёл ровно один — он и запирается.
    allowedTypeNames = null,
    // When true, a per-doctor schedule calendar appears under the columns once
    // a doctor is picked. It auto-selects the nearest free slot and returns the
    // chosen day/time on onPick. Off for flows that don't book a time (e.g. the
    // service-workspace "Refer to …" buttons).
    showSchedule    = false,
    // Optional — lets the schedule skip the patient's own existing same-day
    // visit when deciding which slots are busy.
    patientId       = null,
    // CRM_REAL_BOOKING_V1 — необязательный: НА КАКОМ визите открыто окно.
    // Подстановка из заявки колл-центра предпочтёт строки ИМЕННО этого приёма
    // (у строки есть свой visit_id), а не весь день пациента. Окна, у которых
    // визита ещё нет (мастер, запись из календаря), его не передают.
    visitId         = null,
    // Optional — start hunting for the nearest free slot from this day instead
    // of today (e.g. the visit's own day). Never goes earlier than today.
    initialDateIso  = null,
    // PACKAGES_V1 (ревью I-3) — местный день визита, на который пойдут строки
    // (окно, открытое на существующем визите). «+Пакеты» показывает пакеты,
    // действующие В ЭТОТ день, а не сегодня: сервер сверяет срок пакета с
    // местным днём визита и иначе откажет. Без него — день записи окна
    // (scheduledISO / initialDateIso), иначе сегодня.
    packageDay      = null,
    // Optional — services already attached to the visit before the picker
    // opened. They render disabled (with an "Already on visit" tag) so a
    // registrar can't add the same service twice.
    excludeServiceIds = [],
    // Optional — called when the user clicks the × on a row in the "Selected
    // for booking" panel to undo a just-added service. Receives the same
    // payload onPick got. The caller is responsible for removing it from the
    // underlying record (e.g. the visit_services row) and refreshing.
    onUndo          = null,
    // NEW (calculator mode only — internal). When true the picker is a
    // no-patient price quote: it never fires onPick; the cart can be
    // attached to a patient and handed to the Create Visit modal.
    calculator      = false,
    // NEW (calculator mode only). Called by the AttachPatient modal's
    // «Создать пациента» action — typically navigates to registration.
    onCreatePatient = null,
    // NEW — book into a specific room (room-calendar handoff). Threaded to the
    // create-visit modal so the booked visit gets visits.room_id.
    roomId          = null,
    // NEW (ROOMCAL_BLOCKS_V1) — pre-fill the new visit time from an empty-lane click.
    scheduledISO    = null,
    // BOOK_WIZARD_V1 — called after the wizard successfully creates the visit
    // (and invoice, for patient-pays). Lets the room-calendar refresh its grid.
    onBooked        = null,
    // CATALOG_WIZARD_V1 — pre-attached patient (entry: patient card / registration).
    patient         = null,
    // CATALOG_WIZARD_V1 — locked performer (entry: calendar doctor column click);
    // {id, name, spec}. Catalog filters to this doctor's services; time = scheduledISO.
    lockedDoctor    = null,
    // ATTACH_CATALOG_V1 — «Добавить услугу» from an EXISTING visit. Renders the
    // same catalog + смета UI as the booking wizard instead of the 3-column
    // cascade, but creates NO visit: the смета CTA fires onPick once per cart row
    // so the caller appends them to the visit it already has. No attach-patient
    // step and no payment block — money stays with the caller's own invoice flow.
    //
    // PICKER_CATALOG_EVERYWHERE_V1 — attach mode also serves screens that have no
    // visit AND no patient yet (быстрая регистрация: the patient is being typed in
    // the window behind). Two options make that possible, and nothing else in the
    // mode changes:
    //   • `patient` is OPTIONAL. Without it there are no tier quotes, no patient
    //     chip and — the point — no «Привязать пациента» button: the patient is
    //     the caller's business, not the catalogue's.
    //   • `requireSlot: false` — a row counts as complete without a doctor and a
    //     time. A walk-in registration must not be forced to book a slot; the
    //     caller picks the performer in its own row.
    //   • `ctaLabel` — the смета's action button (and the label it returns to
    //     after adding). «Готово» for a list, «Добавить к визиту» for a visit.
    attachMode      = false,
    requireSlot     = true,
    ctaLabel        = 'Добавить к визиту',
    // BACKLOG_1011_V1 — исполнитель строки, у которой врача в смете не выбрали,
    // если окно-хозяин записывает его сам: кабинет врача ставит такой строке
    // врача приёма (addOwnService → linePerformer). Смета считает цену по ТОМУ
    // ЖЕ исполнителю (его своя цена), что запишет строка и выставит счёт: без
    // этого смета называла прайс (50 000), а строка и счёт — своя цена врача
    // приёма (80 000). Не передан — строка без врача считается без исполнителя.
    defaultPerformerId = null,
} = {}) {
    // Catalog UI is shared by the booking wizard and attach mode.
    const catalogUI = calculator || attachMode;
    const overlay = h('div', { class: 'modal', style: { zIndex: '130' } });

    /**
     * QUICK_PATIENT_V1 — ОДНА ДВЕРЬ НАРУЖУ У ВСЕГО КАТАЛОГА.
     *
     * Каталог живёт не только подложкой: он слушает Escape на document. Выходов
     * из него восемь (крестик, «Отмена», «Готово», подложка, «Полная анкета»,
     * три конца записи визита), и половина снимала подложку, забыв снять
     * слушателя. Оставшийся обработчик держит ЗАМКНУТОЕ состояние ушедшего
     * окна и отвечает на Escape где угодно потом: нажатие в совсем другом
     * экране поднимало вопрос «Закрыть мастер записи?», а «Отмена» в нём
     * ничего не чинила — вопрос возвращался на каждое следующее нажатие.
     *
     * Поэтому закрытие ровно одно и на всех: снять подложку И снять слушателя.
     */
    function closePicker() {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
    }

    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: () => {
        // Правило «что теряется при уходе» ОДНО (confirmLeaveCatalog): здесь
        // стояла его вторая копия, а две копии одного правила расходятся молча.
        if (!confirmLeaveCatalog()) return;
        closePicker();
    } }));

    const state = {
        typeId:     null,
        serviceId:  null,
        doctorId:   visitDoctorId || null,
        typeSearch: '',
        svcSearch:  '',
        docSearch:  '',
        types:      [],
        services:   [],
        doctors:    [],
        providers:  [],
        procStaff:  [],   // PROC_PERFORMER_V1 — врачи И медсестры: кому можно поручить процедуру
        svcGroupMap: {},    // core_service_id -> group_id (when useGroups)
        useGroups:  false,  // column 1 = medcore groups
        deriveType: false,  // column 1 = distinct service.type fallback
        consultationTypes: [],  // clinic consultation_types (bookable as pseudo-services)
        docConsult:        {},  // "doctorId|typeId" -> {price, available, is_free}
        // Set to true after we've found a matching type and hidden the column.
        typeLocked: false,
        allowedTypeIds: null,   // ACT_ADD_SERVICE_V1 — разделы, которыми ограничено окно
        // ---- Schedule (only used when showSchedule) ----
        schedDateIso:    null,   // YYYY-MM-DD of the chosen slot
        schedStartMin:   null,   // minutes-from-midnight of the chosen slot
        schedManual:     false,  // user clicked a slot → stop auto-overriding
        schedVisits:     {},     // dateIso -> [{startMin,endMin,label}]
        schedLoadingFor: null,   // doctor id currently loading, guards races
        // Running list of services already added in THIS picker session (via
        // "Add & pick another"). Displayed at the top of the modal so the
        // registrar can see what's already been stacked onto the visit.
        added:           [],
    };

    // CONSULT_BOOKING_V1 (picker) — consultations are bookable as pseudo-service rows.
    const CONSULT_GROUP_ID = '__consult__';
    const consultName = (ct) => (ct && (ct.name_ru || ct.name_uz || ct.name_en)) || '—';
    function consultPriceFor(doctorId, ct) {
        // DOCTOR_PROFILE_V1 — решения владельца 8 и 13: правило кассы (shared/consultation-price.js) —
        // своя цена врача, «Бесплатно» и пустая цена — 0, строки нет — общая цена вида.
        return consultPrice(ct, state.docConsult[doctorId + '|' + ct.id] || null).price;
    }
    // CLINIC_API_FIX_V1 — consultAvailableFor / consultPriceRange убраны: у строки консультации всегда свой врач, и строится она, только если он этот вид ведёт (isOn ниже).
    // CONSULT_NAME_OVERRIDE_V1 — a doctor's per-type name override (doctor_consultation_prices.name_*),
    // falling back to the clinic-wide consultation type name.
    function consultNameFor(doctorId, ct) {
        const dc = state.docConsult[doctorId + '|' + ct.id];
        if (dc && (dc.name_ru || dc.name_uz || dc.name_en)) return dc.name_ru || dc.name_uz || dc.name_en;
        return consultName(ct);
    }

    const refs = { columns: [null, null, null], schedule: null, addedEl: null, calcBarEl: null, attachedPatient: null };

    // BOOK_WIZARD_V1 — wizard state (calculator mode only). Step 1 = the existing
    // columns+cart screen; steps 2/3 swap the body content. payment.mode 'patient'
    // generates an invoice at confirm; insurance/corporate/state just save the visit.
    const wiz = {
        step: 1,
        payment: { mode: 'patient', discountPct: null, coverage: 'insurance', payerId: null, programId: '', policyNumber: '', useBal: true },   // programId: INSURANCE_POLICY_V1 — '' не выбрана · 'none' · id
        payers: null, policies: null, depositBalance: null, categoryPct: null, _prefilled: false,
        useBalance: false,   // DEPOSIT_WALLET_V1 — «Оплатить с баланса» (касса/админ)
        applied: [],   // CATALOG_WIZARD_V3 — applied promo/gift/cert rows
        coverage: {},  // COVER_SPLIT_V1 — per service-index: 'payer' | 'patient'
        _covMode: null,
        referral: { cats: null, sources: null, globalCat: '', globalSrc: '', per: {} },   // SVC_REFERRAL_V1
    };
    if (catalogUI && patient) refs.attachedPatient = patient;   // CATALOG_WIZARD_V1 + ATTACH_CATALOG_V1
    // ATTACH_CATALOG_V1 — the payer question was settled on the visit already.
    if (attachMode) wiz.payment.mode = 'patient';
    // BACKLOG_1011_V1 — скидка группы пациента в смете окна на визите. Счёт
    // визита ставит её полом на строки без пакета (billing.js
    // patientCategoryDiscount), а смета этого окна группу не знала: VIP 10 % —
    // смета 100 000, счёт 90 000. Касса по умолчанию выставляет счёт
    // плательщику карты (cashier-line-fix.js openRebill), а у счёта плательщику
    // группы нет — тогда и смета без неё.
    if (attachMode && refs.attachedPatient && refs.attachedPatient.id != null) loadAttachCategory(refs.attachedPatient);
    async function loadAttachCategory(p) {
        wiz.categoryPct = 0;
        wiz.categoryFailed = false;
        try {
            const { data: row, error: rowErr } = await supabase.from('patients').select('id, category_id, payer_id').eq('id', p.id).maybeSingle();
            if (rowErr) throw rowErr;   // DISCOUNT_V2 (ревью S1 L-3) — группа не известна
            let pct = 0;
            let rates = null;   // DISCOUNT_RATES_V1 — ставки группы по услугам
            if (row && row.category_id != null) {
                const { data: cat, error: catErr } = await supabase.from('patient_categories').select('id, name, discount_percent, active, discount_rates').eq('id', row.category_id).maybeSingle();
                if (catErr) throw catErr;   // DISCOUNT_V2 (ревью S1 L-3) — группа не известна
                if (cat && isOn(cat.active)) { pct = Math.min(100, Math.max(0, Number(cat.discount_percent) || 0)); wiz.categoryName = cat.name || ''; rates = cat.discount_rates || null; }   // DISCOUNT_V2 — имя группы; DISCOUNT_RATES_V1 — ставки
            }
            if ((pct > 0 || rates) && row && row.payer_id != null) {
                const { data: payer } = await supabase.from('payers').select('id, active').eq('id', row.payer_id).maybeSingle();
                if (payer && isOn(payer.active)) { pct = 0; rates = null; }
            }
            wiz.categoryPct = pct;
            wiz.categoryRates = rates;
        } catch (_) { wiz.categoryPct = 0; wiz.categoryRates = null; wiz.categoryFailed = true; }   // ревью S1 L-3 · DISCOUNT_RATES_V1
        if (wiz._railRefresh) wiz._railRefresh();
    }

    // WIZ_FULLSCREEN_V1 — full-screen wizard so registrars get the whole screen.
    const card = h('div', { class: 'modal-card', style: { width: 'calc(100vw - 24px)', maxWidth: 'calc(100vw - 24px)', height: 'calc(100vh - 24px)', maxHeight: 'calc(100vh - 24px)', display: 'flex', flexDirection: 'column' } });
    overlay.appendChild(card);

    card.appendChild(h('header', { class: 'modal-head' },
        h('h2', null, Icon(titleIcon, { size: 16 }), ' ', title),
        // Крестик — тот же уход, что Escape и щелчок мимо окна, и спрашивает
        // он тем же ОДНИМ правилом (confirmLeaveCatalog): молчаливый крестик
        // уносил набранную смету, а человек узнавал разницу между выходами
        // ровно один раз — когда терять уже было нечего.
        h('button', { class: 'modal-close', onclick: () => {
            if (!confirmLeaveCatalog()) return;
            closePicker();
        } }, '×'),
    ));
    // BOOK_WIZARD_V1 — step chips (calculator mode only)
    const wizChipsEl = h('div', { class: 'pkw-steps', style: calculator ? {} : { display: 'none' } });
    card.appendChild(wizChipsEl);

    // WIZ_FULLSCREEN_V1 — minHeight 0 (not 560px): the card is fixed-height now,
    // so a hard min forced the flex children past the card on short screens —
    // the footer rendered over the rail buttons ("buttons on top of each other").
    const body = h('div', { style: { padding: '16px 22px', flex: 1, overflow: 'auto', minHeight: 0 } });
    card.appendChild(body);

    const summary = h('span', { style: { fontSize: '12.5px', color: 'var(--ink-500)' } }, 'Search a service or doctor to begin');

    // Build the payload for the current selection (service + doctor + optional
    // schedule). Returns null when no service is picked.
    function buildPayload() {
        const svc = state.services.find(s => s.id === state.serviceId);
        const doc = providerById(state.doctorId);   // PROC_PERFORMER_V1 — исполнителем может быть медсестра
        if (!svc) return null;
        const payload = { service: (svc.__consult && doc) ? { ...svc, price: consultPriceFor(doc.id, svc.__ct) } : svc, doctor: doc || null };
        if (showSchedule && state.schedDateIso && state.schedStartMin != null) {
            const time = fmtMin(state.schedStartMin);
            payload.dateIso         = state.schedDateIso;
            payload.time            = time;
            payload.startISO        = new Date(`${state.schedDateIso}T${time}:00`).toISOString();
            payload.durationMinutes = serviceDurationMin();
        }
        return payload;
    }

    // LIVE_AUDIT_FIX_V1 — onPick окна-хозяина бросает при отказе (строка не
    // легла). В каскаде ответа не ждут, поэтому отказ говорится тостом, а не
    // теряется необработанным исключением.
    const pickSafely = (payload) => Promise.resolve()
        .then(() => onPick(payload))
        .catch((e) => toast(trf('Услуга не добавлена: {msg}', { msg: (e && e.message) || e }), 'fail'));

    // "Add" — stages the current selection in the running list at the top of
    // the picker. Fires onPick so the caller can mirror the add into its own
    // state (e.g. the Create Visit dialog accumulates them into an array;
    // the Edit Visit modal inserts a visit_services row immediately).
    // Clears the per-service form so the registrar can stack the next one.
    // Keeps the doctor + type filter so consecutive picks stay in context.
    const addAnotherBtn = h('button', { class: 'btn btn-outline', disabled: '',
        title: 'Добавить услугу в список и выбрать ещё одну',
        onclick: () => {
            const payload = buildPayload();
            if (!payload) { toast('Pick a service.', 'fail'); return; }
            if (!calculator) pickSafely(payload);   // LIVE_AUDIT_FIX_V1
            state.added.push(payload);
            state.serviceId     = null;
            state.svcSearch     = '';
            state.schedDateIso  = null;
            state.schedStartMin = null;
            state.schedManual   = false;
            updateColumn(1);
            if (showSchedule) renderSchedule();
            renderAdded();
            updateSummary();
            toast(trf('В списке: {name}', { name: payload.service.name }));
        },
    }, Icon('Plus', { size: 14 }), ' В список');

    // "Done" — commits the picker. If a service is selected but not yet added,
    // it's added implicitly so the registrar can do "pick one and close" in
    // a single click. Then closes the picker.
    //
    // If neither a current selection nor any staged items exist, this is
    // effectively the same as Cancel — but we toast a hint instead of just
    // closing silently so the registrar knows nothing was attached.
    const confirmBtn = h('button', { class: 'btn btn-primary', disabled: '',
        onclick: () => {
            const payload = buildPayload();
            if (payload) {
                if (!calculator) pickSafely(payload);   // LIVE_AUDIT_FIX_V1
                state.added.push(payload);
            } else if (state.added.length === 0) {
                toast('Pick a service first.', 'fail');
                return;
            }
            closePicker();
        },
    }, Icon(confirmIcon, { size: 14 }), ' ' + confirmLabel);

    // BOOK_WIZARD_V1 — wizard footer controls (calculator only; display toggled by paintWizFooter)
    const wizBackBtn = h('button', { class: 'btn', style: { display: 'none' }, type: 'button',
        onclick: () => wizGoto(wiz.step - 1) }, '← Назад');
    const wizNextBtn = h('button', { class: 'btn btn-primary', style: { display: 'none' }, type: 'button',
        onclick: () => wizGoto(wiz.step + 1) }, 'Далее →');   // WIZ_4STEPS_V1 — payer validated on step-1 CTA now
    const wizCreateLabel = h('span', null, ' Создать визит');
    const wizCreateBtn = h('button', { class: 'btn btn-primary', style: { display: 'none' }, type: 'button',
        onclick: (ev) => wizSave(ev.currentTarget) }, Icon('Check', { size: 14 }), wizCreateLabel);

    card.appendChild(h('footer', { class: 'modal-foot' },
        summary,
        h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => closePicker() }, 'Отмена'),
        wizBackBtn,
        addAnotherBtn,
        confirmBtn,
        wizNextBtn,
        wizCreateBtn,
    ));
    // Calculator mode: the «Оформить визит» action in the right-panel calc
    // bar replaces Done — hide the footer confirm so there are no two CTAs.
    if (catalogUI) confirmBtn.style.display = 'none';
    if (attachMode) { addAnotherBtn.style.display = 'none'; summary.style.display = 'none'; }

    // Load + render
    (async () => {
        const [types, services, doctors] = await Promise.all([
            safeSelect('service_types', b => b.eq('active', true).order('name')),
            safeSelect('services',      b => (window.CLINIC?.id ? b.eq('company_id', window.CLINIC.id) : b).eq('active', true).order('name'),       // TENANT_BOOKING_SCOPE_V1 — this clinic's services only (super-admin must not see other clinics')
                '*, ' + ROUTE_SELECT),   // LAB_NO_DOCTOR_V1 — подсказки маршрута (отделение, тип каталога): анализ группы «Консультации» узнаётся
            safeSelect('users',         b => (window.CLINIC?.id ? b.eq('company_id', window.CLINIC.id) : b).eq('active', true).order('full_name')),   // TENANT_BOOKING_SCOPE_V1 — this clinic's doctors only
        ]);
        // WORKING_HOURS_CLINIC_BOUND_V1 — часы клиники здесь больше не грузятся:
        // ими зажимает график сам движок слотов на сервере (clinicWindow).
        state.types    = types || [];
        state.services = services || [];
        state.doctors  = (doctors || []).filter(u =>
            isOn(u.is_doctor) || (u.role || '').toLowerCase() === 'doctor' || (u.specialty || '').length > 0   // ADMIN_DOCTOR_LIST_V1; DOCTOR_PROFILE_V1 — флаг из базы числом 1 (isOn понимает и true)
        );
        if (state.doctors.length === 0) state.doctors = doctors || [];
        // SERVICE_NURSE_PROVIDER_V1 — performer pool incl. nurses (assigned via service_rates);
        // the cabinet fallback still uses state.doctors (doctors only).
        state.providers = doctors || [];   // SERVICE_PROVIDER_TOGGLE_V1 - any assigned staff via service_rates
        // PROC_PERFORMER_V1 — КТО МОЖЕТ ДЕЛАТЬ ПРОЦЕДУРУ. Решение владельца:
        // «procedures … either can be for doctors or nurses». Список строится
        // ровно тем же правилом, что и на сервере (rpc/procedures.js,
        // canPerformProcedures): врач узнаётся по is_doctor — ADMIN_DOCTOR_LIST_V1,
        // потому что администратор клиники сплошь и рядом ведёт приём и у него
        // ни role='doctor', ни специальности, — а медсестра по своей роли,
        // основной или дополнительной (senior_nurse живёт только в extra_roles).
        state.procStaff = (doctors || []).filter(isProcedurePerformer);

        // PICKER_GROUPS: the local service_types table is often empty; services carry
        // core_service_id, so column 1 lists the medcore GROUPS those services fall under
        // (same source as the booking wizard). Fail-soft to the service_types list, then to
        // distinct service.type, so the column is never empty when services exist.
        try {
            // CUSTOM_CLINIC_V1 — custom clinics keep column 1 = local service_types
            const _cflags = await clinicFlags();
            const _ids = state.services.map(s => s.core_service_id).filter(Boolean);
            if (_ids.length && !_cflags.custom_services_enabled) {
                const _r = await gw('/catalog/groups-for-services?ids=' + encodeURIComponent(_ids.join(',')));
                const _groups = (_r && _r.groups) || [];
                if (_groups.length) {
                    state.types = _groups.map(g => ({ id: g.id, name: g.name_ru || g.name_uz || g.slug }));
                    state.svcGroupMap = (_r && _r.map) || {};
                    state.useGroups = true;
                }
            }
        } catch (e) { console.warn('[picker] groups', e.message); }
        // CUSTOM_CLINIC_V3 — RLS hides service_types from the browser; when we're
        // not on medcore groups and the local read came back empty, load the
        // shared type list via the gateway so column 1 is never blank.
        if (!state.useGroups && state.types.length === 0) {
            try {
                const _lk = await gw('/lookups/catalog');
                state.types = (_lk && _lk.service_types) || [];
            } catch (e) { console.warn('[picker] catalog lookup', e.message); }
        }
        if (!state.useGroups && state.types.length === 0) {
            const seen = new Map();
            for (const s of state.services) { const t = (s.type || '').trim(); if (t && !seen.has(t)) seen.set(t, { id: t, name: t }); }
            state.types = [...seen.values()];
            state.deriveType = state.types.length > 0;
        }

        // PICKER_CONSULTS: the clinic's consultation types become bookable pseudo-services
        // under a «Консультации» group (per-doctor pricing via doctor_consultation_prices).
        // RLS scopes both to the clinic; fail-soft so a missing migration never blocks services.
        try {
            const [_ct, _dc] = await Promise.all([
                // DOCTOR_PROFILE_V1 (мигр. 243) — у вида есть английское название и длительность приёма.
                supabase.from('consultation_types').select('id, name, name_ru, name_uz, name_en, price, sort_order, active, duration_minutes').eq('active', true).order('sort_order', { ascending: true }),
                supabase.from('doctor_consultation_prices').select('doctor_id, consultation_type_id, price, available, is_free, name_ru, name_uz, name_en'),
            ]);
            state.consultationTypes = (_ct && !_ct.error) ? (_ct.data || []) : [];
            for (const rr of ((_dc && !_dc.error) ? (_dc.data || []) : [])) {
                state.docConsult[rr.doctor_id + '|' + rr.consultation_type_id] = { price: rr.price, available: rr.available, is_free: rr.is_free, name_ru: rr.name_ru, name_uz: rr.name_uz, name_en: rr.name_en };
            }
            // CONSULT_PER_DOCTOR_ROWS_V1 — one bookable row PER DOCTOR×consultation (the name + price
            // the doctor set in #consultation-types), not one aggregate clinic-type row. The doctor is
            // bound to the row (__consultDoctorId) so picking it books that doctor at that price.
            const consultRows = [];
            // DOCTOR_PROFILE_V1 — решение владельца 8: консультация врача без своей
            // строки цены больше не прячется — она по общей цене вида, у каждого
            // врача (is_doctor). Строка с «Ведёт» снятым — прячет, как прежде.
            for (const _ct2 of state.consultationTypes) {
                for (const _doc of state.doctors) {
                    const _dc2 = state.docConsult[_doc.id + '|' + _ct2.id] || null;
                    if (!consultOffered(_ct2, _dc2, _doc)) continue;
                    consultRows.push({
                        id: 'c|' + _doc.id + '|' + _ct2.id,
                        name: consultNameFor(_doc.id, _ct2),
                        price: consultPrice(_ct2, _dc2).price,
                        duration_minutes: consultMinutes(_ct2),   // DOCTOR_PROFILE_V1 — длительность вида (было 30 для всех)
                        __consult: true, consultation_type_id: _ct2.id, __ct: _ct2, core_service_id: null,
                        // CLINIC_API_FIX_V1 — номер врача — тот же, что у врача из базы (_doc.id, число).
                        __consultDoctorId: _doc.id, __consultDocName: _doc.full_name || _doc.name || '',
                    });
                }
            }
            consultRows.sort((_a, _b) => (_a.name || '').localeCompare(_b.name || '', 'ru'));
            if (consultRows.length) {
                state.types = [...state.types, { id: CONSULT_GROUP_ID, name: 'Консультации' }];
                state.services = [...state.services, ...consultRows];
            }
        } catch (e) { console.warn('[picker] consultations', e.message); }

        // ACT_ADD_SERVICE_V1 — сначала отсекаем лишние разделы: дальше и
        // список услуг знает про это ограничение, иначе «Все группы» вернули
        // бы в анализы консультации и койко-дни.
        if (Array.isArray(allowedTypeNames) && allowedTypeNames.length) {
            const allow = allowedTypeNames.map(x => String(x).toLowerCase());
            const keep = state.types.filter(t => {
                const n = (t.name || '').toLowerCase();
                return allow.some(a => n.includes(a));
            });
            // Разделы НЕ вырезаются из state.types: по этому же списку
            // resolveTypeId узнаёт раздел услуги, у которой type_id не заполнен.
            // Урезав список, окно перестаёт понимать половину справочника.
            state.allowedTypeIds = keep.length ? new Set(keep.map(t => typeKey(t.id))) : null;
            // ПУСТОЕ ОКНО ХУЖЕ ЛИШНЕЙ УСЛУГИ. Если в этих разделах у клиники
            // ничего не заведено (операции сплошь и рядом лежат в «Процедурах»),
            // ограничение снимается, и врач видит весь справочник — с честной
            // подписью, почему.
            const fits = state.allowedTypeIds
                ? state.services.filter(x => state.allowedTypeIds.has(_implType(x))).length : 0;
            if (!state.allowedTypeIds || !fits) {
                state.allowedTypeIds = null;
                toast('В нужных разделах услуг не нашлось — показан весь справочник.', 'fail');
            } else if (keep.length === 1) {
                state.typeId = typeKey(keep[0].id);
            }
        }

        // Auto-pick the locked type, if any. We hide the Types column only
        // when we actually found a match — otherwise the user has to pick
        // manually and we leave the column visible as a fallback.
        if (Array.isArray(lockedTypeNames) && lockedTypeNames.length) {
            const needles = lockedTypeNames.map(s => String(s).toLowerCase());
            const match = state.types.find(t => {
                const n = (t.name || '').toLowerCase();
                return needles.some(needle => n.includes(needle));
            });
            if (match) { state.typeId = String(match.id); state.typeLocked = true; }
            else toast('Группа услуг не найдена — выберите вручную.', 'fail');
        }

        if (catalogUI) mountCatalog(); else mountColumns();   // CATALOG_WIZARD_V1 + ATTACH_CATALOG_V1
        // Pre-selected doctor (e.g. the visit's doctor) — load their schedule
        // and auto-pick the nearest free slot straight away.
        // Columns view only: onDoctorChanged() drives the columns-mode schedule
        // strip, which does not exist in the catalog view (each cart row owns
        // its own doctor/time picker).
        if (!catalogUI && showSchedule && state.doctorId) onDoctorChanged();
        if (catalogUI) await prefillFromCrm();   // CRM_SCHEDULE_V1
    })();

    // CRM_SCHEDULE_V1 — the call centre's half of the booking, handed to the
    // registrar on the day.
    //
    // The call centre records «интересующая услуга» + «дата записи» on a
    // crm_requests row and stops there (it does not register, price or invoice).
    // When the registrar opens «Добавить услуги к визиту» for that patient ON
    // THAT DATE, the service is already in the смета — they confirm and raise the
    // invoice. On any other date nothing is prefilled and the picker behaves
    // exactly as before, which is the whole point of matching on the date: a
    // request booked for Friday must not attach itself to a Tuesday walk-in.
    async function prefillFromCrm() {
        const pid = patientId || (refs.attachedPatient && refs.attachedPatient.id) || null;
        const dayIso = String(initialDateIso || '').slice(0, 10);
        if (!pid || !dayIso) return;
        try {
            // CRM_MULTI_SERVICE_V1 — the services live on crm_request_services,
            // one row per service with its OWN date, so a request covering three
            // things on three days surfaces each on its own day.
            // CRM_LINKS_V1 — само двухшаговое чтение («живые заявки пациента» →
            // «их строки на этот день») живёт в crm-lines.js: его же зовёт мастер
            // визита, а две копии одного чтения уже разъезжались.
            const lines = await pendingCrmLines(pid, dayIso, visitId);
            if (!lines.length) return;

            const added = [];
            for (const line of lines) {
                if (!line.service_id) continue;
                const svc = state.services.find(s => String(s.id) === String(line.service_id));
                if (!svc) continue;                                   // service retired since the call
                if (state.added.some(x => x.service.id === svc.id)) continue;
                if ((excludeServiceIds || []).some(id => String(id) === String(svc.id))) continue;   // already on the visit
                await catAdd(svc);
                // Отметка на строке СМЕТЫ: подставлено из заявки, а не набрано
                // руками. По ней смета чистится при перепривязке пациента —
                // услуги первого не должны достаться второму.
                const item = state.added.find(x => x.service.id === svc.id);
                if (item) item.__fromCrm = true;
                if (item) item.__crmDay = line.scheduled_date || null;   // CRM_SMETA_BADGE_V1 — день записи из заявки для значков сметы
                added.push({ line, svc });
            }
            if (!added.length) return;
            // i18n-exempt: заметка сохраняется В БАЗУ — хранимая запись, а не текст экрана
            state.crmNote = 'Из заявки колл-центра на ' + dayIso.split('-').reverse().join('.')
                + ': ' + added.map(a => a.svc.name).join(', ');
            paintCatalog();
            toast(state.crmNote, 'ok');
        } catch (e) {
            // A prefill is a convenience — never block the registrar from adding
            // services by hand because the CRM lookup failed.
            console.warn('[picker] CRM prefill skipped:', e && e.message);
        }
    }

    function mountColumns() {
        clear(body);
        // Running "added in this session" cart — in the AURORA_PICKER_V1 2-col
        // layout it lives in the RIGHT panel. renderAdded() paints its own
        // border/background/visibility inline (unchanged); .pk2-cart is layout
        // only and must NOT override those.
        refs.addedEl = h('div', {
            class: 'pk2-cart',
            style: {
                border: '1px solid #c6efd9', background: 'white',
                borderRadius: '10px',
                display: 'none', overflow: 'hidden',
            },
        });

        // LEFT panel — the existing cascade columns, unchanged in class/behaviour.
        const cols = [];
        if (!state.typeLocked) cols.push(buildCol(0, 'Типы услуг', 'Поиск типов…', 'typeSearch', 1));   // SVC_VOCAB_V1 — колонка перечисляет service_types: это ТИПЫ клиники, «группа» — одна из пяти
        cols.push(buildCol(1, 'Услуги', 'Поиск услуг…', 'svcSearch', state.typeLocked ? 1 : 2));
        cols.push(buildCol(2, 'Врачи',  'Поиск врачей…',  'docSearch', state.typeLocked ? 2 : 3));
        // Give Services twice the room so long Cyrillic names + prices fit.
        // typeLocked (Types column hidden): 2 columns rendered.
        const gridTemplate = state.typeLocked
            ? '2fr 1fr'                  // Services · Doctors
            : '1fr 2fr 1fr';             // Types · Services · Doctors
        const colsWrap = h('div', { class: 'sched-picker svc-picker', style: { gridTemplateColumns: gridTemplate } }, ...cols);
        const left = h('div', { class: 'pk2-left' }, colsWrap);
        if (showSchedule) {
            refs.schedule = h('div', { style: { marginTop: '18px' } });
            left.appendChild(refs.schedule);
        }

        // RIGHT panel — the cart. Calculator mode appends its action bar below.
        const right = h('div', { class: 'pk2-right' }, refs.addedEl);
        if (calculator) {
            refs.calcBarEl = h('div', { class: 'pk2-calcbar' });
            right.appendChild(refs.calcBarEl);
        }

        body.appendChild(h('div', { class: 'pk2-grid' + (calculator ? ' pk2-grid--calc' : '') }, left, right));

        if (showSchedule) renderSchedule();
        for (let i = 0; i < 3; i++) if (refs.columns[i]) updateColumn(i);
        renderAdded();
        if (calculator) renderCalcBar();
        updateSummary();
        if (calculator) { paintWizChips(); paintWizFooter(); }   // BOOK_WIZARD_V1
    }

    function renderAdded() {
        const el = refs.addedEl;
        if (!el) return;
        clear(el);
        el.style.display = '';
        if (state.added.length === 0) {
            // PICKER_UX_V1 — explain the flow instead of collapsing into blank space.
            el.appendChild(h('div', { style: { padding: '22px 18px', textAlign: 'center', color: 'var(--ink-500)', fontSize: '12.5px', lineHeight: '1.55' } },
                h('div', { style: { marginBottom: '8px', color: 'var(--ink-300)' } }, Icon('Receipt', { size: 26 })),
                h('div', { style: { fontWeight: 700, color: 'var(--ink-700)', marginBottom: '4px' } }, 'Список услуг пуст'),
                'Выберите слева группу → услугу → врача.', h('br', null),
                'Кнопка «В список» добавляет несколько услуг сразу;', h('br', null),
                'или подтвердите одну услугу основной кнопкой.'));
            return;
        }

        const total = state.added.reduce((s, a) => s + itemPrice(a), 0);
        const n = state.added.length;

        // Header bar
        el.appendChild(h('div', {
            style: {
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '10px 14px', background: 'var(--ok-50)',
                borderBottom: '1px solid #c6efd9',
            },
        },
            h('span', { style: { color: 'var(--ok-700)', fontWeight: 700, fontSize: '13.5px' } },
                trf('Выбрано услуг: {n}', { n })),
            h('span', { class: 'num', style: { fontWeight: 700, color: 'var(--ok-700)', fontSize: '13.5px' } },
                total.toLocaleString('ru-RU'), ' сум'),
        ));

        const GRID = '1.4fr 1.2fr 110px 28px';

        // Column header
        el.appendChild(h('div', {
            style: {
                display: 'grid', gridTemplateColumns: GRID, gap: '12px',
                padding: '8px 14px', borderBottom: '1px solid var(--ink-100)',
                fontSize: '12.5px', fontWeight: 700, textTransform: 'uppercase',
                letterSpacing: '0.06em', color: 'var(--ink-500)',
            },
        },
            h('span', null, 'Услуга'),
            h('span', null, 'Врач'),
            h('span', { style: { textAlign: 'right' } }, 'Цена'),
            h('span'),
        ));

        // Rows
        state.added.forEach((a, idx) => {
            const removeBtn = h('button', {
                title: 'Убрать из списка',
                style: {
                    background: 'transparent', border: '1px solid transparent',
                    color: 'var(--crit-700)', cursor: 'pointer',
                    width: '24px', height: '24px', borderRadius: '6px',
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: '13.5px', fontWeight: 700, padding: 0,
                },
                onmouseover: (e) => { e.currentTarget.style.background = 'var(--crit-50)'; e.currentTarget.style.borderColor = '#fecaca'; },
                onmouseout:  (e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.borderColor = 'transparent'; },
                onclick: async (ev) => {
                    // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                    // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                    const btn = ev.currentTarget;
                    btn.disabled = true;
                    try {
                        if (onUndo) await onUndo(a);
                        state.added.splice(idx, 1);
                        renderAdded();
                        // Re-enable that service in the column.
                        updateColumn(1);
                    } catch (e) {
                        toast(e?.message || 'Не удалось убрать.', 'fail');
                        if (btn?.isConnected) btn.disabled = false;
                    }
                },
            }, '✕');

            const doctorLine = h('div', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--ink-700)', fontSize: '12.5px' } });
            if (a.doctor?.full_name) {
                doctorLine.appendChild(document.createTextNode(a.doctor.full_name));
                if (a.doctor.specialty) doctorLine.appendChild(h('span', { class: 'muted', style: { fontSize: '12.5px' } }, ' · ' + a.doctor.specialty));
            } else {
                doctorLine.appendChild(document.createTextNode('—'));
            }
            if (a.time && a.dateIso) doctorLine.appendChild(h('span', { class: 'muted', style: { fontSize: '12.5px', marginLeft: '6px' } }, schedDateLabel(a.dateIso) + ' ' + a.time));

            el.appendChild(h('div', {
                style: {
                    display: 'grid', gridTemplateColumns: GRID, gap: '12px',
                    padding: '10px 14px', borderTop: idx === 0 ? 'none' : '1px solid var(--ink-100)',
                    alignItems: 'center', fontSize: '12.5px',
                },
            },
                h('div', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600, color: 'var(--ink-900)' }, title: a.service?.name }, a.service?.name || '—'),
                doctorLine,
                h('div', { class: 'num', style: { textAlign: 'right', fontWeight: 700, color: 'var(--ink-900)' } }, itemPrice(a).toLocaleString('ru-RU')),
                removeBtn,
            ));
        });
        // Calculator: keep the right-panel quote total + button state in sync.
        if (calculator && refs.calcBarEl) renderCalcBar();
    }

    function buildCol(i, title, placeholder, searchKey, step) {
        const listEl = h('div', { class: 'sched-col-list' });
        const footEl = h('div', { class: 'sched-col-foot' }, h('div', { class: 'summary' }, ''));
        refs.columns[i] = { listEl, footEl };
        return h('div', { class: 'sched-col' },
            h('div', { class: 'sched-col-head', style: { display: 'flex', alignItems: 'center', gap: '7px' } },
                step ? h('span', { style: { flex: '0 0 auto', width: '18px', height: '18px', borderRadius: '50%', background: 'var(--primary-600, #355c7d)', color: 'white', font: '700 10.5px/18px inherit', textAlign: 'center' } }, String(step)) : null,
                title),
            h('div', { class: 'sched-col-search' },
                h('input', {
                    placeholder, value: state[searchKey],
                    oninput: (e) => { state[searchKey] = e.target.value; updateColumn(i); },
                }),
            ),
            listEl,
            footEl,
        );
    }

    function updateColumn(i) {
        if (!refs.columns[i]) return;
        const { listEl } = refs.columns[i];
        clear(listEl);
        if (i === 0) {
            const t = state.typeSearch.trim().toLowerCase();
            const filtered = state.types.filter(r => (!state.allowedTypeIds || state.allowedTypeIds.has(typeKey(r.id)))
                && (!t || (r.name || '').toLowerCase().includes(t)));
            if (!filtered.length) { listEl.appendChild(emptyHint('Нет типов услуг.', '')); return; }
            // "All" pseudo-row lets the user clear the type filter.
            listEl.appendChild(rowEl('Все типы', '', state.typeId === null, () => selectAt(0, null)));
            for (const r of filtered) listEl.appendChild(rowEl(r.name, r.code || '', state.typeId === typeKey(r.id), () => selectAt(0, r.id)));
        } else if (i === 1) {
            const filtered = filterServices();
            if (!filtered.length) {
                listEl.appendChild(emptyHint('Услуги не найдены', state.typeId ? 'Сбросьте группу или измените поиск.' : 'Измените поисковый запрос.'));
                return;
            }
            // Services already on the visit or just added in this session render
            // disabled — no double-booking the same service.
            const lockedIds = new Set([
                ...excludeServiceIds,
                ...state.added.map(a => a.service?.id).filter(Boolean),
            ]);
            for (const r of filtered) {
                const locked = lockedIds.has(r.id);
                // CLINIC_API_FIX_V1 — у строки консультации — имя её врача (как в мастере): у двух
                // врачей один вид приёма, и в «Направить» строки иначе не различить.
                const meta = r.__consult && r.__consultDocName ? r.__consultDocName + ' · ' + formatMoney(r.price) : formatMoney(r.price);
                listEl.appendChild(rowEl(r.name, meta, state.serviceId === r.id, () => selectAt(1, r.id),
                    { disabled: locked, badge: locked ? 'Добавлено' : null }));
            }
        } else if (i === 2) {
            const filtered = filterDoctors();
            if (!filtered.length) {
                listEl.appendChild(state.serviceId
                    ? emptyHint('Для услуги не назначен исполнитель.', 'Назначьте в «Сотрудники → Услуги и тарифы».')
                    : emptyHint('Исполнители не найдены.', ''));
                return;
            }
            // PROC_PERFORMER_V1 — у медсестры специальности нет, и вторая строка
            // у неё была пустой: в колонке стояло голое имя, по которому не
            // сказать, врач это или сестра. Подписываем ролью.
            for (const d of filtered) listEl.appendChild(rowEl(d.full_name, d.specialty || performerRoleLabel(d), state.doctorId === d.id, () => selectAt(2, d.id)));
        }
    }

    function selectAt(colIdx, id) {
        if (colIdx === 0) {
            // Clicking the already-active type clears the filter; clicking "All" passes id=null.
            const key = typeKey(id);
            state.typeId = state.typeId === key ? null : key;
            // Drop the service pick if it no longer matches the new type filter.
            if (state.typeId) {
                const svc = state.services.find(s => s.id === state.serviceId);
                if (svc && _implType(svc) !== state.typeId) state.serviceId = null;
            }
            updateColumn(0); updateColumn(1);
        } else if (colIdx === 1) {
            // Service pick — auto-select its service_type so the Types column
            // reflects the implied filter. Toggling the same service clears it.
            if (state.serviceId === id) {
                state.serviceId = null;
            } else {
                state.serviceId = id;
                // PICKER_UX_V1 — if exactly one doctor performs this service, pick them.
                // CONSULT_PER_DOCTOR_ROWS_V1 — use svcPerformers (resolves a consult's bound doctor;
                // performersOf can't, since the consult id is a composite c|doc|type).
                const _svc599 = state.services.find(s => s.id === id);
                const _perf = _svc599 ? svcPerformers(_svc599) : [];
                if (_perf.length === 1) { state.doctorId = _perf[0].id; if (showSchedule) onDoctorChanged(); }
                const svc = state.services.find(s => s.id === id);
                const _impl = _implType(svc);
                if (svc && _impl && !state.typeLocked) {
                    state.typeId = _impl;
                    updateColumn(0);
                }
            }
            updateColumn(1);
            // The Doctors column now shows only performers of the chosen service.
            // Drop the picked doctor if they don't perform it.
            const _curSvc = state.services.find(s => s.id === state.serviceId);
            const _docOk = (_curSvc && _curSvc.__consult)
                ? state.doctorId === _curSvc.__consultDoctorId   // CLINIC_API_FIX_V1 — консультацию ведёт только врач её строки
                : doctorPerforms(currentDoctor() || {}, state.serviceId);
            if (state.serviceId && state.doctorId && !_docOk) {
                state.doctorId = null;
                if (showSchedule) { state.schedDateIso = null; state.schedStartMin = null; state.schedManual = false; }
            }
            updateColumn(2);
            // Service duration drives slot length — re-ask the server for this
            // duration's free starts, and re-pick the nearest one unless the
            // user already chose a time by hand.
            if (showSchedule && state.doctorId) refreshSchedule({ repick: !state.schedManual });
            else if (showSchedule) renderSchedule();
        } else if (colIdx === 2) {
            state.doctorId = state.doctorId === id ? null : id;
            updateColumn(2);
            if (showSchedule) onDoctorChanged();
        }
        updateSummary();
    }

    function updateSummary() {
        const svc = state.services.find(s => s.id === state.serviceId);
        const doc = providerById(state.doctorId);   // PROC_PERFORMER_V1
        const hasStaged = state.added.length > 0;
        if (svc) {
            const parts = [`${svc.name} · ${formatMoney(svc.price)}`, doc ? doc.full_name : 'врач не выбран'];
            if (showSchedule && state.schedDateIso && state.schedStartMin != null) {
                parts.push(`${schedDateLabel(state.schedDateIso)} ${fmtMin(state.schedStartMin)}`);
            }
            summary.textContent = parts.join(' · ');
            confirmBtn.removeAttribute('disabled');
            addAnotherBtn.removeAttribute('disabled');
        } else if (hasStaged) {
            // No current selection, but the registrar already staged services
            // via "Add". Done is enabled so they can commit and close; Add
            // stays disabled (nothing to add).
            const _tot = state.added.reduce((s, a) => s + itemPrice(a), 0);
            summary.textContent = trf('В списке: {n} усл. на {sum} — нажмите «{label}»', { n: state.added.length, sum: formatMoney(_tot), label: tr(confirmLabel) });
            confirmBtn.removeAttribute('disabled');
            addAnotherBtn.setAttribute('disabled', '');
        } else {
            summary.textContent = tr('Выберите услугу, чтобы продолжить');
            confirmBtn.setAttribute('disabled', '');
            addAnotherBtn.setAttribute('disabled', '');
        }
    }

    // The type a service implies for column 1 — group id, distinct type, or legacy type_id.
    //
    // SERVICE_GROUPS_V1 — the last branch used to be a bare `svc.type_id`, which
    // is NULL for every service imported without one. `NULL === selectedId` is
    // never true, so clicking any group in column 1 returned an empty list and
    // only «Все группы» ever showed anything. resolveTypeId() derives the group
    // from the routing `type` when type_id is missing (and still prefers an
    // explicit type_id, so a hand-filed service keeps its group).
    //
    // PICKER_TYPE_KEY_V1 — РАЗДЕЛ СРАВНИВАЕТСЯ ОДНИМ ВИДОМ, строкой.
    //
    // Здесь была тихая беда: resolveTypeId возвращает String(type_id) ('5'),
    // а в колонку разделов кладётся id из таблицы — число 5. `'5' !== 5`, и
    // выбранный раздел отфильтровывал ВСЕ услуги: колонка «Услуги не найдены»
    // при полном справочнике. Ключ раздела теперь один — строка.
    const typeKey = (v) => (v === null || v === undefined || v === '' ? null : String(v));
    function _implType(svc) {
        if (!svc) return null;
        if (svc.__consult) return typeKey(CONSULT_GROUP_ID);
        if (state.useGroups)  return typeKey(state.svcGroupMap[svc.core_service_id]);
        if (state.deriveType) return typeKey(svc.type);
        return typeKey(resolveTypeId(svc, state.types) || null);
    }
    function filterServices() {
        const t = state.svcSearch.trim().toLowerCase();
        return state.services.filter(s => {
            // ACT_ADD_SERVICE_V1 — раздел не выбран («Все группы») ещё не значит
            // «любая услуга»: если окно открыли под анализы, хирургии в нём нет.
            if (state.allowedTypeIds && !state.allowedTypeIds.has(_implType(s))) return false;
            if (state.typeId && _implType(s) !== state.typeId) return false;
            if (t && !(s.name || '').toLowerCase().includes(t)) return false;
            return true;
        });
    }
    // PROC_PERFORMER_V1 — врач ИЛИ медсестра. Тот же предикат, что на сервере;
    // разойдясь молча, они оставили бы регистратуре «сохранилось», а в строке —
    // пустого исполнителя.
    function extraRolesOf(u) {
        if (Array.isArray(u && u.extra_roles)) return u.extra_roles;
        if (typeof (u && u.extra_roles) === 'string' && u.extra_roles.trim()) {
            try { const parsed = JSON.parse(u.extra_roles); return Array.isArray(parsed) ? parsed : []; }
            catch (e) { return []; }
        }
        return [];
    }
    function isProcedurePerformer(u) {
        if (!u) return false;
        if (u.is_doctor === true || u.is_doctor === 1) return true;   // ← флаг, а не роль
        return [u.role, ...extraRolesOf(u)]
            .some(r => PROC_ROLES.includes(String(r || '').toLowerCase()));
    }
    // PROC_PERFORMER_V1 — ЛЮБОЙ выбранный исполнитель, не только врач.
    //
    // Здесь стоял `state.doctors.find(...)` в трёх местах, и это был не стиль, а
    // БАГ: медсестры в state.doctors нет (её отсеивает ADMIN_DOCTOR_LIST_V1), и
    // выбранная медсестра превращалась в null — payload уходил без исполнителя,
    // а selectAt(1) тут же сбрасывал выбор, потому что doctorPerforms({}) ложь.
    // То есть выбрать медсестру было НЕЛЬЗЯ, даже когда она стояла в колонке.
    function providerById(id) {
        if (id == null) return null;
        return (state.providers || []).find(d => d.id === id)
            || (state.doctors || []).find(d => d.id === id)
            || null;
    }
    // A doctor "performs" a service when it's in their users.service_rates
    // (the "Services performed" list set on the employee). Stored as
    // [{ service_id, percentage }].
    function doctorPerforms(d, serviceId) {
        const rates = Array.isArray(d.service_rates) ? d.service_rates : [];
        return rates.some(r => r && String(r.service_id) === String(serviceId));
    }
    function performersOf(serviceId) {
        return (state.providers || state.doctors).filter(d => doctorPerforms(d, serviceId));
    }
    // DOCTOR_FALLBACK_V1 — a service is "cabinet-routed" (handled by the doctor's
    // «Мои услуги» worklist in consultation.js, not the lab/procedure modules)
    // when its routing type isn't lab/procedure — i.e. consultation, imaging
    // (diagnostics) or other/surgery. For such a service with no dedicated
    // performer in users.service_rates, the booking must still let the registrar
    // pick a doctor; otherwise visit_services.doctor_id is written null and the
    // patient never reaches any worklist. SERVICE_GROUP_ROUTING_V1.
    function isCabinetRouted(svc) {
        return pickerIsCabinetRouted(svc);   // DIAG_ROUTE_V1 (ревью L-5)
    }
    // PROC_PERFORMER_V1 — процедура маршрутизируется в очередь процедур, а не в
    // кабинет, поэтому isCabinetRouted() для неё ложь и запасного списка у неё
    // НЕ БЫЛО: услуга, которой никому не назначили ставку, показывала пустую
    // колонку, регистратура сохраняла строку без исполнителя, и процедура не
    // приходила никому. Запасной список у неё теперь свой и правильный — врачи
    // И медсестры (owner: «either can be for doctors or nurses»).
    function isProcedureRouted(svc) {
        return pickerIsProcedureRouted(svc);   // DIAG_ROUTE_V1 (ревью L-5)
    }
    // Candidate doctors for a non-consult service: its performers, or — when it
    // has none but is cabinet-routed — every active doctor, so the patient can
    // be assigned and land on that doctor's worklist.
    function candidatesFor(svc) {
        const perf = performersOf(svc.id);
        if (perf.length) return perf;
        if (isProcedureRouted(svc)) return state.procStaff || state.doctors;
        if (isCabinetRouted(svc)) return state.doctors;
        return perf;
    }

    // PROC_PERFORMER_V1 — подпись под именем, когда специальности нет.
    function performerRoleLabel(d) {
        const roles = [d && d.role, ...extraRolesOf(d)].map(r => String(r || '').toLowerCase());
        if (roles.includes('senior_nurse')) return 'Старшая медсестра';
        if (roles.includes('nurse')) return 'Медсестра';
        if (d && (d.is_doctor === true || d.is_doctor === 1)) return 'Врач';
        return '';
    }
    function filterDoctors() {
        const t = state.docSearch.trim().toLowerCase();
        // Once a service is picked, show ONLY doctors assigned to it (their
        // "Services performed" in Settings → Employees). No service picked yet →
        // the full list. If a service has no assigned doctor the column is empty
        // and the empty-state hint tells the user where to assign one.
        const _selSvc = state.services.find(s => s.id === state.serviceId);
        const pool = !state.serviceId ? state.doctors
            : (_selSvc && _selSvc.__consult)
                ? state.doctors.filter(d => d.id === _selSvc.__consultDoctorId)   // CONSULT_PER_DOCTOR_ROWS_V1 — only the row's bound doctor · CLINIC_API_FIX_V1 — врач у строки есть всегда
                : (_selSvc ? candidatesFor(_selSvc) : performersOf(state.serviceId));   // DOCTOR_FALLBACK_V1
        return pool.filter(d => {
            if (t && !((d.full_name || '').toLowerCase().includes(t)
                    || (d.specialty || '').toLowerCase().includes(t)
                    || performerRoleLabel(d).toLowerCase().includes(t))) return false;   // PROC_PERFORMER_V1 — «медсестра» тоже ищется
            return true;
        });
    }

    // -----------------------------------------------------------------------
    // Schedule (only mounted when showSchedule). Shows the picked doctor's
    // working hours for a day, blocks out their existing bookings, and lets the
    // registrar click a free slot. The nearest free slot is auto-selected so a
    // walk-in patient who isn't already booked lands on the soonest opening.
    // -----------------------------------------------------------------------
    function currentDoctor() { return providerById(state.doctorId); }   // PROC_PERFORMER_V1 — «выбранный исполнитель», не «выбранный врач»
    function serviceDurationMin() {
        const svc = state.services.find(s => s.id === state.serviceId);
        return Math.max(5, Number(svc?.duration_minutes || 30));
    }
    // Earliest day we'll consider — the caller's context day if it's in the
    // future, otherwise today. Booking in the past is never offered.
    function schedBaseIso() {
        const today = schedTodayIso();
        return (initialDateIso && initialDateIso > today) ? initialDateIso : today;
    }

    // Doctor (re)selected — wipe any prior pick, load the booking window, then
    // auto-select the nearest opening.
    async function onDoctorChanged() {
        state.schedManual   = false;
        state.schedDateIso  = null;
        state.schedStartMin = null;
        state.schedViewIso  = schedBaseIso();
        renderSchedule();
        const doctor = currentDoctor();
        if (!doctor) { updateSummary(); return; }
        await loadDoctorVisitsWindow(doctor.id);
        // The doctor may have changed again while we awaited — bail if stale.
        if (state.doctorId !== doctor.id) return;
        autoPickSlot();
        renderSchedule();
        updateSummary();
    }

    // Услуга сменилась — сменилась и ДЛИТЕЛЬНОСТЬ приёма, а свободные начала
    // сервер считает под неё. Поэтому окно перезапрашивается: иначе полоса
    // осталась бы со слотами прежней длины и «врач не работает» на пустом месте.
    async function refreshSchedule({ repick = true } = {}) {
        const doctor = currentDoctor();
        if (!doctor) { renderSchedule(); updateSummary(); return; }
        await loadDoctorVisitsWindow(doctor.id);
        if (state.doctorId !== doctor.id) return;
        if (repick) autoPickSlot();
        renderSchedule();
        updateSummary();
    }

    // WIZARD_ONE_ENGINE_V1 — окно дня, свободные начала и занятость приходят
    // с сервера (calendar_slots), по одному вызову на день. Экран НЕ считает
    // ни график, ни обед, ни часы клиники: раньше считал, и расходился с
    // календарём (разбор — в шапке WIZARD_ONE_ENGINE_V1 внизу файла).
    // SLOT_PACK_V1 — полоса больше не шлёт свой шаг 15 (SCHED_SNAP): начала
    // вплотную от конца записи; щелчок по полосе по-прежнему встаёт в
    // ближайшее из них (buildTimeline).
    async function loadDoctorVisitsWindow(doctorId) {
        state.schedLoadingFor = doctorId;
        const dur = serviceDurationMin();
        const days = [];
        for (let i = 0; i <= SCHED_WINDOW_DAYS; i++) days.push(schedAddDays(schedTodayIso(), i));
        await primeSlotDays(doctorId, days, dur, { patientId });
        const map = {};
        for (const iso of days) {
            const day = slotDayCached(doctorId, iso, dur, { patientId });
            if (!day) continue;
            map[iso] = (day.busy || []).map(b => ({
                startMin: hhmmToMin(b.from), endMin: hhmmToMin(b.to),
                label: b.patient_name || tr('Занято'),
            }));
        }
        state.schedVisits = map;
        if (state.schedLoadingFor === doctorId) state.schedLoadingFor = null;
    }

    /** Свободные начала дня — список сервера, без пересчёта в браузере. */
    function schedFreeStarts(iso) {
        const doctor = currentDoctor();
        if (!doctor) return [];
        return freeStartMinutes(slotDayCached(doctor.id, iso, serviceDurationMin(), { patientId }));
    }

    // PICK_DAY_V1 — время ставится само только в ПЕРВЫЙ день окна (сегодня или
    // день визита, schedBaseIso). Прежде перебирались 14 дней вперёд и запись
    // молча уезжала на первый свободный. Нет времени в этот день — время не
    // выбрано: регистратор листает дни сам (‹ ›), «Готово» без времени не
    // запишет приём на время.
    function autoPickSlot() {
        const doctor = currentDoctor();
        if (!doctor) return;
        const iso  = schedBaseIso();
        const free = schedFreeStarts(iso);
        state.schedViewIso = iso;
        if (free.length) {
            state.schedDateIso  = iso;
            state.schedStartMin = free[0];
            return;
        }
        state.schedDateIso  = null;
        state.schedStartMin = null;
    }

    // Earliest free start the server offers for that day.
    function nearestSlotInDay(iso) {
        const free = schedFreeStarts(iso);
        return free.length ? free[0] : null;
    }

    async function selectSchedDay(iso) {
        state.schedViewIso = iso;
        const doctor = currentDoctor();
        // Шагнули за пределы прогретого окна — спрашиваем сервер про этот день.
        if (doctor && !slotDayCached(doctor.id, iso, serviceDurationMin(), { patientId })) {
            await loadSlotDay(doctor.id, iso, serviceDurationMin(), { patientId });
            if (state.doctorId !== doctor.id) return;
            const day = slotDayCached(doctor.id, iso, serviceDurationMin(), { patientId });
            state.schedVisits[iso] = ((day && day.busy) || []).map(b => ({
                startMin: hhmmToMin(b.from), endMin: hhmmToMin(b.to), label: b.patient_name || tr('Занято'),
            }));
        }
        const range  = doctor ? workingRangeFor(doctor, iso) : null;
        const slot   = range ? nearestSlotInDay(iso) : null;
        // Stepping to a day re-arms auto-pick: land on that day's first opening.
        state.schedManual   = false;
        state.schedDateIso  = slot != null ? iso : null;
        state.schedStartMin = slot;
        renderSchedule();
        updateSummary();
    }

    function selectSchedTime(min) {
        state.schedDateIso  = state.schedViewIso;
        state.schedStartMin = min;
        state.schedManual   = true;
        renderSchedule();
        updateSummary();
    }

    function renderSchedule() {
        if (!refs.schedule) return;
        clear(refs.schedule);
        const doctor = currentDoctor();

        const head = h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' } },
            h('span', { style: { color: 'var(--primary-700)' } }, Icon('Calendar', { size: 15 })),
            h('div', { style: { fontSize: '13.5px', fontWeight: 700, color: 'var(--ink-900)' } }, 'Время приёма'),
        );

        if (!doctor) {
            refs.schedule.append(head, h('div', {
                style: { padding: '14px 16px', border: '1px dashed var(--ink-200)', borderRadius: '10px', color: 'var(--ink-500)', fontSize: '12.5px', background: 'var(--ink-25)' },
            }, 'Выберите врача выше — появится его расписание и свободное время.'));
            return;
        }

        const viewIso = state.schedViewIso || schedTodayIso();
        const range   = workingRangeFor(doctor, viewIso);
        const dur     = serviceDurationMin();

        const chosen = (state.schedDateIso === viewIso && state.schedStartMin != null) ? state.schedStartMin : null;
        const chosenChip = h('div', {
            style: {
                marginLeft: 'auto', fontSize: '12.5px', fontWeight: 600,
                padding: '3px 10px', borderRadius: '999px',
                background: chosen != null ? 'var(--primary-50)' : 'var(--ink-25)',
                color: chosen != null ? 'var(--primary-700)' : 'var(--ink-500)',
                border: '1px solid ' + (chosen != null ? 'var(--primary-200)' : 'var(--ink-100)'),
            },
        }, chosen != null ? `Selected · ${fmtMin(chosen)}–${fmtMin(chosen + dur)}` : 'No time selected');
        head.appendChild(chosenChip);
        refs.schedule.appendChild(head);

        // Day stepper
        const isToday = viewIso === schedTodayIso();
        const prevBtn = h('button', {
            class: 'btn btn-sm', type: 'button',
            disabled: isToday ? true : null,
            title: isToday ? 'Cannot book in the past' : 'Previous day',
            onclick: () => { if (!isToday) selectSchedDay(schedAddDays(viewIso, -1)); },
        }, '‹');
        const nextBtn = h('button', {
            class: 'btn btn-sm', type: 'button', title: 'Next day',
            onclick: () => selectSchedDay(schedAddDays(viewIso, 1)),
        }, '›');
        refs.schedule.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' } },
            prevBtn,
            h('div', { style: { fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-800)', minWidth: '150px', textAlign: 'center' } }, schedDateLabel(viewIso)),
            nextBtn,
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginLeft: '6px' } },
                range ? `Working ${fmtMin(range.fromMin)}–${fmtMin(range.toMin)} · ${dur} min slot` : 'Not working this day'),
        ));

        // Timeline track
        const trackInner = buildTimeline(doctor, viewIso, range, dur, chosen);
        const scroller = h('div', { style: { overflowX: 'auto', border: '1px solid var(--ink-100)', borderRadius: '10px', background: 'white', padding: '0 0 8px' } }, trackInner);
        refs.schedule.appendChild(scroller);

        // Caption / fallback
        if (!range) {
            refs.schedule.appendChild(captionLine('The doctor does not work on this day — step to another day.', 'warn'));
        } else if (chosen == null) {
            refs.schedule.appendChild(captionLine('No free slot on this day. Try another day, or click a free area on the timeline.', 'warn'));
        } else if (state.schedManual) {
            refs.schedule.appendChild(captionLine('Time set manually. Click another free area to change it.', 'muted'));
        } else {
            refs.schedule.appendChild(captionLine('Nearest free slot selected automatically. Click any free area to change it.', 'muted'));
        }
    }

    function captionLine(text, kind) {
        const color = kind === 'warn' ? 'var(--warn-700, #b45309)' : 'var(--ink-500)';
        return h('div', { style: { fontSize: '12.5px', color, marginTop: '8px' } }, text);
    }

    // Builds the hour ruler + clickable track for one day.
    function buildTimeline(doctor, iso, range, dur, chosen) {
        const totalHours = SCHED_GRID_END - SCHED_GRID_START;
        const width = totalHours * SCHED_HOUR_W;
        const wrap = h('div', { style: { width: width + 'px', minWidth: width + 'px' } });

        // Hour labels
        const ruler = h('div', { style: { position: 'relative', height: '20px', borderBottom: '1px solid var(--ink-100)' } });
        for (let hh = SCHED_GRID_START; hh <= SCHED_GRID_END; hh++) {
            ruler.appendChild(h('div', {
                style: { position: 'absolute', left: ((hh - SCHED_GRID_START) * SCHED_HOUR_W) + 'px', top: '2px', fontSize: '12.5px', color: 'var(--ink-400)', transform: 'translateX(-50%)' },
            }, String(hh).padStart(2, '0') + ':00'));
        }
        wrap.appendChild(ruler);

        const track = h('div', { style: { position: 'relative', height: '48px', cursor: range ? 'pointer' : 'default' } });

        // Off-hours shading
        const shade = (fromMin, toMin) => h('div', {
            style: { position: 'absolute', top: 0, bottom: 0, left: xOf(fromMin) + 'px', width: Math.max(0, xOf(toMin) - xOf(fromMin)) + 'px', background: 'repeating-linear-gradient(45deg, var(--ink-25), var(--ink-25) 6px, #fff 6px, #fff 12px)' },
        });
        const gridStartMin = SCHED_GRID_START * 60, gridEndMin = SCHED_GRID_END * 60;
        if (!range) {
            track.appendChild(shade(gridStartMin, gridEndMin));
        } else {
            if (range.fromMin > gridStartMin) track.appendChild(shade(gridStartMin, range.fromMin));
            if (range.toMin   < gridEndMin)   track.appendChild(shade(range.toMin, gridEndMin));
            // ОБЕД. Его вводят в карточке сотрудника, и до общего движка слотов
            // его не вычитал никто — полоса показывала обеденный час рабочим.
            for (const b of (range.breaks || [])) track.appendChild(shade(b.fromMin, b.toMin));
        }

        // Hour gridlines
        for (let hh = SCHED_GRID_START; hh <= SCHED_GRID_END; hh++) {
            track.appendChild(h('div', { style: { position: 'absolute', top: 0, bottom: 0, left: ((hh - SCHED_GRID_START) * SCHED_HOUR_W) + 'px', width: '1px', background: 'var(--ink-100)' } }));
        }

        // Busy blocks
        for (const b of (state.schedVisits[iso] || [])) {
            const left = xOf(Math.max(b.startMin, gridStartMin));
            const right = xOf(Math.min(b.endMin, gridEndMin));
            if (right <= left) continue;
            track.appendChild(h('div', {
                title: `Booked ${fmtMin(b.startMin)}–${fmtMin(b.endMin)} · ${b.label}`,
                style: { position: 'absolute', top: '4px', bottom: '4px', left: left + 'px', width: (right - left) + 'px', background: 'var(--ink-100)', border: '1px solid var(--ink-200)', borderRadius: '6px', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', fontSize: '12.5px', color: 'var(--ink-600)', padding: '0 4px' },
            }, b.label));
        }

        // NOW marker
        if (iso === schedTodayIso()) {
            const now = new Date();
            const nowMin = now.getHours() * 60 + now.getMinutes();
            if (nowMin >= gridStartMin && nowMin <= gridEndMin) {
                track.appendChild(h('div', { style: { position: 'absolute', top: 0, bottom: 0, left: xOf(nowMin) + 'px', width: '2px', background: 'var(--crit-500, #ef4444)' } }));
            }
        }

        // Chosen slot block
        if (chosen != null) {
            const left = xOf(chosen);
            const w = (dur / 60) * SCHED_HOUR_W;
            track.appendChild(h('div', {
                style: { position: 'absolute', top: '4px', bottom: '4px', left: left + 'px', width: w + 'px', background: 'var(--primary-500, #2563eb)', borderRadius: '6px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontSize: '12.5px', fontWeight: 600, boxShadow: '0 1px 4px rgba(0,0,0,0.18)' },
            }, fmtMin(chosen)));
        }

        // Click to choose
        if (range) {
            track.addEventListener('click', (e) => {
                const rect = track.getBoundingClientRect();
                const x = e.clientX - rect.left;
                const min = SCHED_GRID_START * 60 + (x / SCHED_HOUR_W) * 60;
                // Клик попадает В БЛИЖАЙШЕЕ СВОБОДНОЕ НАЧАЛО ИЗ СПИСКА СЕРВЕРА.
                // Здесь браузер сам округлял, сам зажимал в рабочие часы и сам
                // сверялся с занятостью — три куска логики слотов, четвёртая
                // копия правила. Теперь список свободного один на весь продукт.
                const free = schedFreeStarts(iso);
                if (!free.length) { toast(tr('В этот день у врача нет свободного времени.'), 'fail'); return; }
                let best = free[0];
                for (const m of free) if (Math.abs(m - min) < Math.abs(best - min)) best = m;
                selectSchedTime(best);
            });
        }

        wrap.appendChild(track);
        return wrap;
    }

    function xOf(min) { return ((min - SCHED_GRID_START * 60) / 60) * SCHED_HOUR_W; }
    // Рабочее окно дня — то, которое назвал сервер (calendar_slots.window):
    // график в обеих формах ({on…} и {enabled…}), минус обед, зажатый часами
    // клиники. Здесь стояла собственная разборка users.working_hours — она
    // понимала только {enabled}, обед не вычитала и по умолчанию открывала
    // 08:00–18:00, а мастер визита в тот же момент открывал 09:00–18:00.
    function workingRangeFor(doctor, iso) {
        if (!doctor) return null;
        const day = slotDayCached(doctor.id, iso, serviceDurationMin(), { patientId });
        const w = day && day.window;
        if (!w) return null;
        const fromMin = hhmmToMin(w.from), toMin = hhmmToMin(w.to);
        return toMin > fromMin ? { fromMin, toMin, breaks: (w.breaks || []).map(b => ({ fromMin: hhmmToMin(b.from), toMin: hhmmToMin(b.to) })) } : null;
    }


    // =======================================================================
    // AURORA_PICKER_V1 — Calculator mode (no-patient quote → attach → visit).
    // These closures capture state/refs/overlay/onKey/calculator/onCreatePatient.
    // They never run unless `calculator === true`. onPick is never fired here.
    // =======================================================================

    // Sum of staged services in the cart.
    function calcCartTotal() {
        return state.added.reduce((s, a) => s + itemPrice(a), 0);
    }
    // RPC_PORT_V1 (ревью I2) — цена строки сметы та же, что выставит касса
    // (pricing.js lineUnitPrice): своя цена врача (OWN_PRICE_TIER_RATIO_V1 — на
    // втором и повторном со скидкой яруса), иначе цена визита по счёту, иначе
    // каталог. Раньше смета
    // брала каталог, а касса — цену врача: назвали 900 000, выставили 1 100 000.
    function itemPrice(a) {
        // SERVICES_PACKAGES_V1 — день визита тот же, что у записи строки (wizSave).
        return pickerLinePrice(pricedItem(a), (state.providers || []).concat(state.doctors || []), { day: localDayOf(cartVisitDateIso()) });
    }
    // BACKLOG_1011_V1 — строка сметы с тем исполнителем, которого запишет окно:
    // выбранный врач, иначе — исполнитель по умолчанию (defaultPerformerId) по
    // тому же правилу linePerformer, что у addOwnService (врач приёма — только
    // у врачебной услуги, не у анализа и процедуры).
    function defaultPerformerOf(a) {
        if (!a || a.doctor || !defaultPerformerId || !a.service) return null;
        const pid = linePerformer(a.service, null, defaultPerformerId);
        if (!pid) return null;
        return (state.providers || []).concat(state.doctors || []).find((u) => u && String(u.id) === String(pid)) || { id: pid };
    }
    function pricedItem(a) {
        const doc = defaultPerformerOf(a);
        return doc ? { ...a, doctor: doc } : a;
    }
    // OWN_PRICE_TIER_RATIO_V1 — чип яруса и зачёркнутая цена первого визита: у
    // врача со своей ценой ярус снова меняет цену (та же скидка, что у каталога),
    // поэтому чип есть у всех; зачёркнута своя цена первого визита.
    function itemTierNote(a) {
        return pickerTierNote(pricedItem(a), (state.providers || []).concat(state.doctors || []));   // BACKLOG_1011_V1
    }

    // The right-panel action bar under the cart. Two states:
    //   A — no patient attached: total echo + «Привязать пациента»
    //   B — patient attached: patient chip + «Оформить визит»
    function renderCalcBar() {
        const el = refs.calcBarEl;
        if (!el) return;
        clear(el);

        const total = calcCartTotal();
        const n = state.added.length;

        el.appendChild(h('div', { class: 'pk2-calc-cap' }, 'Калькулятор — расчёт без пациента'));
        el.appendChild(h('div', { class: 'pk2-calc-total' },
            total.toLocaleString('ru-RU'), ' сум',
            h('small', null, ' · ', trf('{n} услуг(и)', { n })),
        ));

        const p = refs.attachedPatient;
        if (!p) {
            // State A — attach a patient.
            const btn = h('button', {
                class: 'pk2-calc-btn', type: 'button',
                disabled: state.added.length === 0 ? true : null,
                onclick: () => openAttachPatientModal(),
            }, Icon('User', { size: 15 }), ' Привязать пациента');
            el.appendChild(btn);
            el.appendChild(h('div', { class: 'pk2-calc-sub' },
                'Добавьте услуги в список, затем привяжите пациента.'));
        } else {
            // State B — patient attached → hand off to the visit modal.
            const name = (p.fullName || [p.lastName, p.firstName].filter(Boolean).join(' ') || '—').trim();
            const sub = [p.mrn, p.phone].filter(Boolean).join(' · ') || '—';
            el.appendChild(h('div', { class: 'pk2-calc-pat' },
                Avatar({ initials: p.initials || initials(name), color: p.avColor || avColor(p.id || name) }),
                h('div', { style: { minWidth: 0 } },
                    h('div', { class: 'nm', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name),
                    h('div', { class: 'sub' }, sub),
                ),
                h('button', {
                    class: 'x', type: 'button', title: 'Отвязать пациента',
                    onclick: () => { refs.attachedPatient = null; forgetCrmPrefill(); forgetTierQuotes(); renderCalcBar(); },   // VISIT_TIER_QUOTE_SETTLE_V1 — ответ котировки в пути не ляжет
                }, '×'),
            ));
            el.appendChild(h('button', {
                class: 'pk2-calc-btn', type: 'button',
                onclick: () => wizGoto(2),   // SVC_REFERRAL_V1 — step 2: Направление
            }, Icon('ArrowRight', { size: 15 }), ' Далее: Направление'));
        }
    }

    /**
     * QUICK_PATIENT_V1 — ОДИН ВОПРОС НА ВСЕ ВЫХОДЫ, СНОСЯЩИЕ КАТАЛОГ.
     *
     * Каталог сносят трое: Escape, щелчок мимо окна и кнопка «Полная анкета» в
     * окне привязки (она уводит в карту пациента вызывающего). Теряется при
     * этом одно и то же — набранная смета, — и спрашивать об этом обязаны
     * одинаково: выход без вопроса и есть та дыра, в которую уходит работа
     * регистратора.
     *
     * СПРАШИВАЕМ ТОЛЬКО О НАБРАННОЙ СМЕТЕ. Выбранный в календаре слот сюда
     * тоже входил — и вопрос выходил неправдой: «Подбор услуг будет потерян»
     * при пустой смете терять было нечего, а слот теряется ровно на одно
     * нажатие (его выбирают тем же щелчком по той же пустой дорожке). Вопрос,
     * на который правильный ответ всегда «да», люди перестают читать — и
     * перестают читать его и тогда, когда смета набрана.
     *
     * @returns {boolean} можно ли закрывать
     */
    function confirmLeaveCatalog() {
        const hasWork = catalogUI && state.added.length > 0;
        if (!hasWork) return true;
        return confirm(attachMode
            ? 'Закрыть? Выбранные услуги не будут добавлены.'
            : 'Закрыть мастер записи? Подбор услуг будет потерян.');
    }

    // Second-level modal (z 150, above the picker's 130). Search existing
    // patients by ФИО / ID / телефон, or «Полная анкета» → onCreatePatient.
    let _attachOverlay = null;
    function closeAttach() {
        if (_attachOverlay) { _attachOverlay.remove(); _attachOverlay = null; }
        document.removeEventListener('keydown', onAttachKey);
    }
    // QUICK_PATIENT_V1 — у окна привязки СВОЙ Escape. Каталог под ним свой
    // Escape теперь не берёт (coveredByHigherModal), и без этого обработчика
    // клавиша перестала бы делать что-либо вовсе. Закрываем только когда
    // верхнее окно — это мы: поверх привязки встаёт окно заведения (155).
    function onAttachKey(e) {
        if (e.key !== 'Escape' || !_attachOverlay) return;
        if (coveredByHigherModal(_attachOverlay)) return;
        closeAttach();
    }
    function openAttachPatientModal() {
        if (state.added.length === 0) { toast('Сначала добавьте услуги.', 'fail'); return; }
        closeAttach();
        const ov = h('div', { class: 'modal', style: { zIndex: '150' } });
        ov.appendChild(h('div', { class: 'modal-backdrop', onclick: () => closeAttach() }));
        _attachOverlay = ov;
        document.addEventListener('keydown', onAttachKey);

        const resultsEl = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '12px', maxHeight: '46vh', overflow: 'auto' } });
        const inp = h('input', {
            type: 'search', autocomplete: 'off',
            style: { width: '100%', height: '36px', padding: '0 12px', borderRadius: '8px', border: '1px solid var(--ink-200)', fontSize: '13.5px' },
            placeholder: 'Поиск по ФИО, ID или телефону…',
        });

        let timer = null, reqSeq = 0;
        function paint(rows) {
            clear(resultsEl);
            if (!rows || rows.length === 0) {
                resultsEl.appendChild(h('div', { style: { padding: '14px', textAlign: 'center', color: 'var(--ink-500)', fontSize: '13.5px' } }, 'Ничего не найдено'));
                return;
            }
            rows.forEach((p) => {
                const name = (p.fullName || [p.lastName, p.firstName].filter(Boolean).join(' ') || '—').trim();
                const sub = [p.mrn, p.phone].filter(Boolean).join(' · ') || '—';
                resultsEl.appendChild(h('button', {
                    class: 'pk2-attach-row', type: 'button',
                    onclick: () => attachPatient(p),
                },
                    Avatar({ initials: p.initials || initials(name), color: p.avColor || avColor(p.id || name) }),
                    h('div', { style: { minWidth: 0, flex: 1 } },
                        h('div', { class: 'nm', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name),
                        h('div', { class: 'sub' }, sub),
                    ),
                    Icon('ArrowRight', { size: 14 }),
                ));
            });
        }
        async function search(term) {
            const seq = ++reqSeq;
            try {
                const { rows } = await loadPatientsPaged({ search: term, limit: 8 });
                if (seq !== reqSeq) return;   // a newer keystroke superseded this
                paint(rows);
            } catch (e) {
                if (seq !== reqSeq) return;
                paint([]);
            }
        }
        inp.addEventListener('input', () => {
            clearTimeout(timer);
            timer = setTimeout(() => search(inp.value.trim()), 250);
        });

        // QUICK_PATIENT_V1 — 560 px, а не 460: в подвале теперь подсказка и три
        // кнопки, и на 460 они наезжали друг на друга. maxWidth оставлен —
        // на узком экране окно по-прежнему ужимается по экрану, а не по числу.
        const card = h('div', { class: 'modal-card', style: { width: '560px', maxWidth: 'calc(100vw - 32px)', display: 'flex', flexDirection: 'column' } });
        card.appendChild(h('header', { class: 'modal-head' },
            h('h2', null, Icon('User', { size: 16 }), ' Привязать пациента'),
            h('button', { class: 'modal-close', onclick: () => closeAttach() }, '×'),
        ));
        card.appendChild(h('div', { class: 'modal-body', style: { padding: '16px 22px' } }, inp, resultsEl));
        // Две двери, и разница между ними — не в словах, а в том, что останется
        // на экране. «Новый пациент» заводит карту ПОВЕРХ каталога: набранная
        // смета и окно привязки живы, а созданный пациент тут же привязан.
        // «Полная анкета» уводит в карту пациента вызывающего и каталог
        // закрывает — поэтому она и названа иначе, и спрашивает перед уходом.
        //
        // Подсказка занимает ЦЕЛУЮ строку (flex: 1 1 100%), а подвал умеет
        // переносить (flexWrap): .modal-foot переноса не знает, и четвёртый
        // элемент в ряду выдавливал кнопки за край карточки.
        const quickBtn = h('button', {
            class: 'btn btn-primary',
            onclick: () => { void openQuickPatient(quickBtn); },
        }, Icon('Plus', { size: 14 }), ' Новый пациент');
        card.appendChild(h('footer', { class: 'modal-foot', style: { flexWrap: 'wrap' } },
            h('div', { class: 'muted', style: { fontSize: '12.5px', flex: '1 1 100%' } }, 'Полная анкета — отдельным окном.'),
            h('span', { class: 'grow' }),
            h('button', { class: 'btn', onclick: () => closeAttach() }, 'Отмена'),
            h('button', {
                class: 'btn btn-outline',
                onclick: () => {
                    if (typeof onCreatePatient !== 'function') {
                        toast('Откройте «Создать пациента» на странице пациентов.', 'info');
                        return;
                    }
                    // ЭТА КНОПКА СНОСИТ КАТАЛОГ — и спрашивает так же, как Esc.
                    //
                    // Из календаря она уводит в Регистратуру, а набранная смета
                    // и выбранный слот уходят вместе с каталогом. Раньше
                    // вопроса не было: в режиме калькулятора до этой ветки
                    // просто не доходили. Теперь путь один и вопрос один.
                    if (!confirmLeaveCatalog()) return;
                    closeAttach();
                    closePicker();
                    onCreatePatient();
                },
            }, Icon('User', { size: 14 }), ' Полная анкета'),
            quickBtn,
        ));
        ov.appendChild(card);
        document.body.appendChild(ov);
        // Initial list (recent patients) so the registrar can pick without typing.
        search('');
        setTimeout(() => inp.focus(), 30);
    }

    // QUICK_PATIENT_V1 (2026-09-21) — «НОВЫЙ ПАЦИЕНТ» ЗДЕСЬ ОТКРЫВАЕТ ОБЩЕЕ ОКНО.
    //
    // Здесь стояла СВОЯ мини-форма из пяти полей (openCreatePatientInline):
    // фамилия, имя, телефон, дата рождения, пол — причём пол и дата были
    // необязательны, а паспорта, области и типа скидки не было вовсе. Карта,
    // заведённая по дороге к смете, выходила хуже карты, заведённой в
    // регистратуре, и разницу никто не видел: обе выглядели как заведённая
    // карта. Четвёртый набор полей расходился с первыми тремя молча.
    //
    // Теперь это то же окно, что у регистратуры и у карточки CRM
    // (views/quick-patient-modal.js): блок «Реквизиты пациента» быстрой
    // регистрации, тот же сборщик полей, тот же collect(), тот же страж
    // дубликатов. Оно стоит на 155-м этаже — поверх окна привязки (150) — и
    // ничего из набранного не трогает: смета остаётся, каталог остаётся.
    //
    // Импорт ДИНАМИЧЕСКИЙ: окно тянет за собой весь сборщик анкеты (справочник
    // категорий, каскад географии, телефонный контрол), и каталогу услуг это
    // не нужно ни при открытии, ни в большинстве случаев вовсе. Строка запроса
    // (?v=qp1) — ТА ЖЕ, что в карточке CRM: для браузера адрес с другим ?v это
    // ДРУГОЙ модуль, то есть вторая копия со своим состоянием.
    //
    // ОДНО ОКНО НА НАЖАТИЕ, И ЭТО НЕ ПРИДИРКА. Импорт — это ожидание, кнопка
    // всё это время нажимается, а два окна на 155-м этаже друг друга не видят
    // (дочерним считается только этаж ВЫШЕ). Второе, пустое, всплывало бы
    // ровно после того, как первое сохранило карту, — и следующее нажатие
    // «Создать пациента» заводило бы вторую карту на того же человека.
    let _qpLoading = false;   // модуль в пути
    let _qpDlg = null;        // открытое окно (пока его подложка в документе)

    /** Стоит ли уже открытое окно заведения на экране. */
    function quickPatientOpen() {
        if (!_qpDlg || !_qpDlg.overlay) return false;
        const kids = (typeof document !== 'undefined' && document.body && document.body.children) || [];
        for (const el of kids) if (el === _qpDlg.overlay) return true;
        _qpDlg = null;   // окно ушло — замок снят
        return false;
    }

    async function openQuickPatient(btn) {
        if (_qpLoading || quickPatientOpen()) return;
        _qpLoading = true;
        if (btn) btn.disabled = true;
        const release = () => { _qpLoading = false; if (btn) btn.disabled = false; };
        let mod;
        try {
            mod = await import('./quick-patient-modal.js?v=qp1');
        } catch (e) {
            release();
            toast('Не удалось открыть окно заведения пациента.', 'fail');
            return;
        }
        // Окно заведения закрывает себя само, а привязку снимает attachPatient:
        // оставшаяся подложка 150 накрыла бы каталог невидимым стеклом — смета
        // на экране есть, но мышь до неё не доходит.
        //
        // ЗАМОК СНИМАЕТСЯ ВСЕГДА (finally). Открытие окна — чужой код, и упасть
        // оно может: тогда замок «модуль в пути» оставался поднятым навсегда, а
        // кнопка — погашенной. Наружу это выходило как «„Новый пациент“ больше
        // не работает», и починить это можно было только закрыв весь каталог.
        try {
            _qpDlg = mod.openQuickPatientModal({ onCreated: (p) => attachPatient(p) });
            // null — права заводить пациента нет, и отказ уже показан окном.
        } catch (e) {
            console.warn('[picker] quick-patient:', e);
            toast('Не удалось открыть окно заведения пациента.', 'fail');
        } finally {
            release();
        }
    }

    function attachPatient(p) {
        // CRM_LINKS_V1 — привязали ДРУГОГО человека: подставленное первому из
        // сметы уходит вместе с памятью о его строках заявки. Иначе второй
        // платит за чужую запись, а заявка первого закрывается визитом, на
        // который он не приходил.
        const was = refs.attachedPatient;
        if (was && p && String(was.id) !== String(p.id)) forgetCrmPrefill();
        refs.attachedPatient = p;
        closeAttach();
        renderCalcBar();
        if (catListEl) { wiz.depositBalance = null; wiz.categoryPct = null; wiz._prefilled = false; wiz.applied = []; wiz.payment.discountPct = null; wiz.payment.discountChoice = null; wiz.payment.payerId = null; wiz.payment.programId = ''; wiz.payment.policyNumber = ''; paintCatalog(); }   // CATALOG_WIZARD_V4
        refreshTierQuotes();   // VISIT_TIER_PRICING_V1 — the patient decides the tier
        const nm = (p.lastName || p.fullName || '').toString().trim();
        toast(nm ? trf('Пациент привязан: {name}', { name: nm }) : tr('Пациент привязан'));
        // CRM_LINKS_V1 — ПАЦИЕНТ СТАЛ ИЗВЕСТЕН ТОЛЬКО СЕЙЧАС.
        //
        // Подстановка услуг из заявки колл-центра запускалась ровно один раз —
        // при открытии окна. В мастере записи (щелчок по пустому слоту
        // календаря) пациента привязывают ПОСЛЕ, и спрашивать в тот момент было
        // не о ком: записанный колл-центром человек не видел своей услуги в
        // смете, а его заявка потом уходила в «Не пришёл». Повтор безопасен:
        // уже добавленные услуги подстановка пропускает.
        if (catalogUI) prefillFromCrm();
    }


    // =======================================================================
    // CATALOG_WIZARD_V1 — step 1 redesign (calculator mode only): searchable
    // service CATALOG + sticky СМЕТА rail replacing the 3-column cascade.
    // Windowed rendering: CAT_PAGE rows + «Показать ещё» so 1000+-service
    // catalogs never bloat the DOM. lockedDoctor filters the catalog to that
    // doctor's services and pins the slot time; patient pins the patient.
    // =======================================================================
    const CAT_PAGE = 60;
    const cat2 = { q: '', group: '', win: CAT_PAGE };
    let catListEl = null, catRailEl = null, catCtxEl = null, catGroupsEl = null, catSearchEl = null;

    const CAT_MO = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
    const CAT_WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
    // BACKLOG_1011_V1 — дни выбора времени. Окно на СУЩЕСТВУЮЩЕМ визите
    // (attachMode с днём визита — packageDay): только день визита. Прежде дни
    // начинались с сегодня, и услуге одного врача каталог сам ставил ближайшее
    // время — сегодня на визите завтра: строка ложилась (scheduled_at) и
    // получала талон очереди на другой день, чем её визит.
    // PICK_DAY_V1 (ревью m4) — окно, открытое НА ДЕНЬ (календарь кабинетов:
    // щелчок по дорожке кабинета, врача нет — initialDateIso), начинает дни с
    // ЭТОГО дня (schedBaseIso: день окна, если он впереди, иначе сегодня).
    // Прежде дни шли с сегодня: строка врача брала сегодняшнее время, и визит
    // (cartVisitDateIso) записывался сегодня, а не на щёлкнутый день; занятый
    // сегодня врач давал пометку «Сегодня…» записи на другой день.
    function catDays() {
        const out = [], t = new Date();
        const todayIso = localYmd(t);
        const vday = attachMode ? localDayOf(packageDay) : '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(vday)) {
            const d = new Date(Number(vday.slice(0, 4)), Number(vday.slice(5, 7)) - 1, Number(vday.slice(8, 10)));
            return [{ iso: vday, wd: CAT_WD[d.getDay()], dd: d.getDate(), mo: CAT_MO[d.getMonth()], today: vday === todayIso }];
        }
        const base = String(schedBaseIso() || '');
        const b = /^\d{4}-\d{2}-\d{2}$/.test(base) ? new Date(Number(base.slice(0, 4)), Number(base.slice(5, 7)) - 1, Number(base.slice(8, 10))) : t;
        for (let i = 0; i < 7; i++) {
            const d = new Date(b.getFullYear(), b.getMonth(), b.getDate() + i);
            const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            out.push({ iso, wd: CAT_WD[d.getDay()], dd: d.getDate(), mo: CAT_MO[d.getMonth()], today: iso === todayIso });
        }
        return out;
    }
    function svcPerformers(svc) {
        if (svc.__consult) return state.doctors.filter(d => d.id === svc.__consultDoctorId);   // CONSULT_PER_DOCTOR_ROWS_V1 · CLINIC_API_FIX_V1 — врач у строки есть всегда
        return candidatesFor(svc);   // DOCTOR_FALLBACK_V1 — performers, or all doctors for a cabinet-routed service with none
    }
    function svcPrice(svc, docId) {
        if (svc.__consult && docId) return consultPriceFor(docId, svc.__ct || svc);
        return Number(svc.price || 0);
    }
    function svcGroupId(svc) {
        if (svc.__consult) return CONSULT_GROUP_ID;
        if (state.useGroups) return state.svcGroupMap[svc.core_service_id] || '';
        if (state.deriveType) return (svc.type || '').trim();
        // SERVICE_GROUPS_V1 — was `svc.type_id || ''`. With type_id NULL every
        // service counted under the '' key, so paintCatGroups() found n === 0 for
        // every real group and rendered ONLY the «Все» chip — literally "it only
        // ever shows all groups". (Same fix as _implType; keep the two in step.)
        return resolveTypeId(svc, state.types) || '';
    }
    function groupNameOf(svc) {
        const gid = String(svcGroupId(svc) || '');
        const t = state.types.find(x => String(x.id) === gid);
        return t ? t.name : (svc.type || '');
    }
    // ═══ LAB_NO_DOCTOR_V1 (3.23.0, снимок владельца 62) — АНАЛИЗ НЕ СПРАШИВАЕТ ВРАЧА ═══
    // «Нужен врач» — консультация или флаг услуги requires_doctor. /api/db отдаёт его
    // числом 0/1 (isOn), а здесь стояло `requires_doctor === false` — не правда никогда,
    // и «нужен врач» становилось «есть исполнитель»: один лаборант в «Услугах и ставках»
    // назначался С ВРЕМЕНЕМ, два — «выберите врача и время», анализ в группе
    // «Консультации» получал в кандидаты всех врачей. Правило — как у мастера визита.
    function svcNeedsDoctor(svc) { return !!(svc && (svc.__consult || isOn(svc.requires_doctor))); }
    /** Исполнители услуги без врача — только отмеченные в «Услугах и ставках» (без запасного «все врачи»); выбираются без времени. */
    function noDocPerformers(svc) { return svc && !svc.__consult ? performersOf(svc.id) : []; }
    /**
     * LAB_NO_DOCTOR_V1 (ревью, решение координатора b) — ИСПОЛНИТЕЛЬ ОБЯЗАТЕЛЕН, НО БЕЗ ВРЕМЕНИ:
     * услуга кабинета («Диагностика», «Прочее»), которой врач со временем не нужен
     * (requires_doctor = 0), — правило D1 (shared/service-route.js performerRequired), как у
     * регистратуры, кассы и мастера визита. Кандидаты — отмеченные, иначе все врачи.
     */
    function svcNeedsPerformer(svc) { return !!svc && !svc.__consult && !svcNeedsDoctor(svc) && performerRequired(svc); }
    /** Кандидаты в исполнители услуги без врача со временем: обязательной — с запасным списком, иначе — только отмеченные. */
    function noSlotCandidates(svc) { return svcNeedsPerformer(svc) ? svcPerformers(svc) : noDocPerformers(svc); }
    /**
     * Каталог, запертый на врача (колонка врача в календаре кабинетов): анализы и процедуры,
     * которым врач не нужен, — строкой «на дату», без врача и без времени. Прежде такие
     * услуги в нём не показывались (только услуги врача), а показанные ложились во время врача.
     */
    function dateOnlyInLocked(svc) {
        return !!lockedDoctor && !!svc && !svc.__consult && !isOn(svc.requires_doctor)
            && ['lab', 'procedure'].includes(serviceRoute(svc));
    }
    /**
     * Время строки в базе: своё; у строки «на дату» каталога врача — полночь её дня (день
     * щелчка = день визита); иначе, как прежде, время окна. Исполнитель анализа без времени
     * (__noSlot) дня не назначает: день визита решает смета (cartVisitDateIso).
     */
    function lineScheduledAt(a) {
        if (a.startISO) return a.startISO;
        if (a.__dateOnly && a.dateIso) return new Date(a.dateIso + 'T00:00').toISOString();
        return scheduledISO || null;
    }
    function catEligible() {
        if (!lockedDoctor) return state.services;
        return state.services.filter(s => {
            if (s.__consult) return s.__consultDoctorId === lockedDoctor.id;   // CONSULT_PER_DOCTOR_ROWS_V1 · CLINIC_API_FIX_V1 — врач у строки есть всегда
            return performersOf(s.id).some(d => d.id === lockedDoctor.id) || dateOnlyInLocked(s);   // LAB_NO_DOCTOR_V1
        });
    }
    function catFiltered() {
        const ql = cat2.q.trim().toLowerCase();
        return catEligible().filter(s => {
            if (cat2.group && String(svcGroupId(s)) !== String(cat2.group)) return false;
            if (!ql) return true;
            if ((s.name || '').toLowerCase().includes(ql)) return true;
            return svcPerformers(s).some(d => (d.full_name || '').toLowerCase().includes(ql));
        });
    }

    // ---- WIZARD_ONE_ENGINE_V1 — свободное время СПРАШИВАЕТСЯ У СЕРВЕРА ----
    // Была своя разборка users.working_hours (только форма {enabled}, обед не
    // вычитался, окно по умолчанию 08:00–18:00) плюс свой перебор с шагом 30.
    // Теперь окно, шаг, обед, часы клиники и занятость считает один движок —
    // server/services/rpc/slot-engine.js, — и календарь берёт ответ оттуда же.
    // SLOT_PACK_V1 — шага нет: начала вплотную, шагом длительности услуги.
    async function ensureDocSlots(docId, durationMin) {
        await primeSlotDays(docId, catDays().map(d => d.iso), durationMin || 30);
    }
    // BOOKED_JOIN_V1 — записи пациента окна (врач, время): услуга к врачу, к которому
    // пациент уже записан в этот день, идёт в ту же запись, на её время. Читается один
    // раз на пациента; сбой — пустой список (время выбирают, как прежде).
    const joinCache = { pid: null, p: null, list: [] };
    function calcBookings() {
        const pid = patientId || (refs.attachedPatient && refs.attachedPatient.id) || null;
        if (!pid) return Promise.resolve([]);
        if (joinCache.pid !== pid) {
            joinCache.pid = pid; joinCache.list = [];
            joinCache.p = loadPatientBookings(pid).then((b) => { if (joinCache.pid === pid) joinCache.list = b; return b; }).catch(() => []);
        }
        return joinCache.p;
    }
    function calcJoin(docId, dayIso) {
        const pid = patientId || (refs.attachedPatient && refs.attachedPatient.id) || null;
        return pid && joinCache.pid === pid ? bookedJoinFor(joinCache.list, docId, dayIso) : null;
    }
    function freeStarts(docId, dayIso, dur, exceptItem) {
        const join = calcJoin(docId, dayIso);   // BOOKED_JOIN_V1 — время записи — тоже выбор
        const jm = join ? joinMinutes(join) : null;
        const own = freeStartsOwn(docId, dayIso, dur, exceptItem);
        return jm == null || own.includes(jm) ? own : [...own, jm].sort((a, b) => a - b);
    }
    function freeStartsOwn(docId, dayIso, dur, exceptItem) {
        // CATALOG_WIZARD_V2 — строки ЭТОЙ ЖЕ сметы, ещё не записанные, тоже
        // держат своё время. Сервер о них знать не может: их пока нет в базе.
        // SLOT_PACK_EXTRA_BUSY_V1 — их время — занятость, и начала пакуются
        // заново тем же правилом, что у сервера: вторая услуга к тому же врачу
        // встаёт сразу за первой (прежде начала только вычитались — и сетка
        // оставляла дыру за строкой).
        const taken = [];
        for (const o of state.added) {
            if (o === exceptItem || !o.doctor || o.doctor.id !== docId || o.dateIso !== dayIso || !o.time || o.__noSlot) continue;
            const sm = hhmmToMin(o.time);
            taken.push({ from: sm, to: sm + (o.durationMinutes || 30) });
        }
        return freeStartMinutes(slotDayCached(docId, dayIso, dur), dur, taken);
    }

    function itemComplete(a) {
        // PICKER_CATALOG_EVERYWHERE_V1 — кто зовёт каталог без брони времени
        // (быстрая регистрация), тот сам отвечает за исполнителя: строка готова
        // и без врача со временем.
        if (!requireSlot) return true;
        if (lockedDoctor) return true;
        if (!a.__needsDoc) return !a.__needsPerf || !!a.doctor;   // LAB_NO_DOCTOR_V1 (ревью b) — исполнитель обязателен, время — нет
        if (a.doctor && (a.doctor.scheduling_mode || 'schedulable') === 'live_queue') return true;   // SVC_LIVE_QUEUE_V1
        return !!(a.doctor && a.startISO);
    }
    function cartComplete() { return state.added.length > 0 && state.added.every(itemComplete); }

    // WIZ_TEMPLATES_V1 — шаблоны сметы (service_templates, mig 104): имя + список
    // service_ids. Врач/время НЕ сохраняются — выбираются при каждой записи.
    function saveCartTemplate() {
        if (!state.added.length) return;
        const ov = h('div', { class: 'modal', style: { zIndex: '170' } });
        // MODAL_STACK_V1 — У ВЕРХНЕГО ОКНА ДОЛЖЕН БЫТЬ СВОЙ ESCAPE.
        //
        // Каталог услуг под этим диалогом Escape больше не берёт (он проверяет
        // coveredByHigherModal), и без своего обработчика диалог стал окном,
        // которое клавишей не закрыть вовсе. Закрывает он ТОЛЬКО себя: каталог
        // со сметой, из которой шаблон и собирают, обязан остаться.
        const shut = () => { document.removeEventListener('keydown', onEsc); ov.remove(); };
        const onEsc = (e) => { if (e.key === 'Escape') shut(); };
        ov.appendChild(h('div', { class: 'modal-backdrop', onclick: shut }));
        const nameIn = h('input', { class: 'tp-input', placeholder: 'Название шаблона', style: { width: '100%', marginTop: '10px' } });
        const doSave = async (btn) => {
            const name = nameIn.value.trim();
            if (!name) { toast(tr('Введите название шаблона'), 'fail'); return; }
            btn.disabled = true;
            const ids = state.added.map(a => a.service && a.service.id).filter(Boolean);
            const ins = { name, service_ids: ids, active: true };
            const { error } = await supabase.from('service_templates').insert(ins);
            if (error) {
                // Only schema errors mean "apply the migration" — anything else
                // (RLS etc.) must surface its REAL message, not a misleading hint.
                const schemaErr = /schema cache|does not exist|column/i.test(error.message || '');
                const msg = schemaErr ? tr('Примените миграцию 104 в Supabase SQL editor.') : error.message;
                toast(tr('Шаблон не сохранён') + ': ' + msg, 'fail'); btn.disabled = false; return;
            }
            toast(tr('Шаблон сохранён'), 'ok');
            shut();
        };
        nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSave(ov.querySelector('.btn-primary')); });
        ov.appendChild(h('div', { class: 'modal-card', style: { width: '380px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' }, h('h2', null, 'Сохранить как шаблон'),
                h('button', { class: 'modal-close', onclick: shut }, '×')),
            h('div', { class: 'modal-body', style: { display: 'block' } },
                h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Шаблон сохранит список услуг — врач и время выбираются при записи.'),
                nameIn),
            h('footer', { class: 'modal-foot' },
                h('button', { class: 'btn', onclick: shut }, 'Отмена'),
                h('button', { class: 'btn btn-primary', onclick: (e) => doSave(e.currentTarget) }, 'Сохранить'))));
        document.body.appendChild(ov);
        document.addEventListener('keydown', onEsc);
        setTimeout(() => nameIn.focus(), 50);
    }

    async function openTemplatePicker() {
        const ov = h('div', { class: 'modal', style: { zIndex: '170' } });
        // MODAL_STACK_V1 — свой Escape, закрывающий ТОЛЬКО этот диалог (см.
        // saveCartTemplate выше): каталог под ним Escape больше не берёт.
        const shut = () => { document.removeEventListener('keydown', onEsc); ov.remove(); };
        const onEsc = (e) => { if (e.key === 'Escape') shut(); };
        ov.appendChild(h('div', { class: 'modal-backdrop', onclick: shut }));
        const listEl = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '50vh', overflowY: 'auto' } },
            h('div', { class: 'muted', style: { padding: '14px', textAlign: 'center' } }, 'Загрузка…'));
        ov.appendChild(h('div', { class: 'modal-card', style: { width: '420px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' }, h('h2', null, 'Шаблоны'),
                h('button', { class: 'modal-close', onclick: shut }, '×')),
            h('div', { class: 'modal-body', style: { display: 'block' } }, listEl),
            h('footer', { class: 'modal-foot' }, h('button', { class: 'btn', onclick: shut }, 'Закрыть'))));
        document.body.appendChild(ov);
        document.addEventListener('keydown', onEsc);
        // SERVICES_PACKAGES_V1 — пакеты с раскладкой по прайсу; колл-центр (его дверь
        // booking_lines_add пакет не несёт) видит только шаблоны сметы.
        const { data, error } = await listTemplates(supabase, { on: offerDay(), withPrices: true, ...(canAddVisitLines() ? {} : { kinds: 'templates' }) });
        clear(listEl);
        if (error) {
            listEl.appendChild(h('div', { class: 'muted', style: { padding: '10px', textAlign: 'center' } },
                /schema cache|does not exist|column/i.test(error.message || '') ? 'Примените миграцию 104 в Supabase SQL editor.' : error.message));
            return;
        }
        if (!data || !data.length) {
            listEl.appendChild(h('div', { class: 'muted', style: { padding: '14px', textAlign: 'center' } }, 'Нет сохранённых шаблонов.'));
            return;
        }
        for (const t of data) {
            const ids = Array.isArray(t.service_ids) ? t.service_ids : [];
            const terms = packageTermsText(t);
            const row = h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', border: '1px solid var(--ink-100, #e8ecef)', borderRadius: '10px', padding: '9px 12px' } },
                h('button', { type: 'button', style: { flex: '1 1 auto', minWidth: 0, border: '0', background: 'none', cursor: 'pointer', font: 'inherit', textAlign: 'left', padding: '0' },
                    onclick: async () => { shut(); await applyServiceTemplate(t); } },
                    h('div', { style: { fontWeight: 700, fontSize: '13.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t.name),
                    h('div', { class: 'muted', style: { fontSize: '12.5px' } }, tr('услуг') + ': ' + ids.length),
                    terms ? h('div', { 'data-package-terms': '', style: { fontSize: '12.5px', color: 'var(--ok-700, #15803d)' } }, terms) : null),
                canWriteServiceTemplates() && h('button', { type: 'button', title: 'Удалить шаблон',   // LIVE_AUDIT_FIX_V1
                    style: { border: '0', background: 'none', cursor: 'pointer', color: 'var(--crit-600, #dc2626)', fontSize: '15px', flex: 'none', padding: '2px 4px' },
                    onclick: async (e) => {
                        e.stopPropagation();
                        const { error: dErr } = await supabase.from('service_templates').update({ active: false }).eq('id', t.id);
                        if (dErr) { toast(dErr.message, 'fail'); return; }
                        row.remove(); toast(tr('Шаблон удалён'), 'ok');
                    } }, '×'));
            listEl.appendChild(row);
        }
    }

    // PACKAGES_V1 (ревью I-3) — день, на который предлагаются пакеты.
    function localDayOf(iso) {
        if (!iso) return '';
        const s = String(iso);
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        const d = new Date(s);
        return Number.isNaN(d.getTime()) ? s.slice(0, 10) : localYmd(d);
    }
    function offerDay() {
        return localDayOf(packageDay) || localDayOf(scheduledISO) || localDayOf(initialDateIso) || undefined;
    }

    async function applyServiceTemplate(t) {
        const ids = Array.isArray(t.service_ids) ? t.service_ids : [];
        let added = 0, missing = 0;
        for (const id of ids) {
            const svc = state.services.find(s => s.id === id);
            if (!svc) { missing++; continue; }
            const before = state.added.length;
            await catAdd(svc);
            if (state.added.length > before) {
                added++;
                // PACKAGES_V1 — строка сметы из пакета: скидку пакета даст счёт.
                // Ревью M-9: помечается строка, которую catAdd ТОЛЬКО ЧТО
                // добавил (последняя), а не первая с той же услугой.
                const item = state.added[state.added.length - 1];
                // SERVICES_PACKAGES_V1 — строка помнит пакет и цену услуги в нём (cartPackage).
                if (item && item.service && item.service.id === svc.id) item.package = cartPackage(t, svc.id);
            }
        }
        paintCatalog();
        toast(tr('Шаблон применён') + ': +' + added + (missing ? ' · ' + tr('не найдено услуг') + ': ' + missing : ''), missing ? 'warn' : 'ok');
    }

    async function catAdd(svc) {
        if (state.added.some(x => x.service.id === svc.id)) return;
        const dur = Math.max(5, Number(svc.duration_minutes || 30));
        if (dateOnlyInLocked(svc)) {
            // LAB_NO_DOCTOR_V1 — анализ или процедура в каталоге врача: «на дату», без врача и времени.
            const d = scheduledISO ? new Date(scheduledISO) : new Date();
            state.added.push({ service: svc, doctor: null, startISO: null, time: null, durationMinutes: dur,
                dateIso: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
                __needsDoc: false, __dateOnly: true });
            paintCatalog();
            refreshTierQuotes();
            return;
        }
        if (lockedDoctor) {
            const doc = { id: lockedDoctor.id, full_name: lockedDoctor.name || lockedDoctor.full_name || '', specialty: lockedDoctor.spec || '' };
            const d = scheduledISO ? new Date(scheduledISO) : new Date();
            state.added.push({
                service: svc.__consult ? { ...svc, price: svcPrice(svc, doc.id) } : svc, doctor: doc,
                dateIso: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
                time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
                startISO: scheduledISO || null, durationMinutes: dur, __needsDoc: false,
            });
            paintCatalog();
            refreshTierQuotes();
            return;
        }
        const perf = svcPerformers(svc);
        // SVC_NO_DOCTOR_V1 — «Без врача» (services.requires_doctor = 0) means the
        // service is performed without a named doctor (КТ/лаборатория/процедурный
        // кабинет). Never block the wizard on a doctor+time pick for it, even when
        // performers happen to be linked to the service. Consultations always need one.
        // LAB_NO_DOCTOR_V1 — флаг из базы 0/1 читается isOn (svcNeedsDoctor), а не `=== false`.
        const needsDoc = svcNeedsDoctor(svc);
        const needsPerf = svcNeedsPerformer(svc);   // LAB_NO_DOCTOR_V1 (ревью b)
        const item = { service: svc, doctor: null, dateIso: null, time: null, startISO: null,
            durationMinutes: dur, __needsDoc: needsDoc, __needsPerf: needsPerf, __dayIso: catDays()[0].iso, __auto: false };
        state.added.push(item);
        paintCatalog();
        refreshTierQuotes();
        if (needsDoc && perf.length === 1) await catPickDoc(item, perf[0], true);
        // LAB_NO_DOCTOR_V1 — единственный отмеченный исполнитель услуги без врача назначается БЕЗ времени.
        // LAB_NO_DOCTOR_V1 (ревью b) — сам ставится исполнитель только той, кому он обязателен
        // (единственный кандидат), и единственный отмеченный ВРАЧ (H-1, как в мастере визита);
        // единственный лаборант анализу сам не ставится — выбор по желанию, без времени.
        else if (!needsDoc) {
            const cand = noSlotCandidates(svc);
            if (cand.length === 1 && (needsPerf || isOn(cand[0].is_doctor))) await catPickDoc(item, cand[0], true);
        }
    }
    function catRemove(item) {
        const i = state.added.indexOf(item);
        if (i >= 0) state.added.splice(i, 1);
        paintCatalog();
    }
    async function catPickDoc(item, doc, auto) {
        item.doctor = doc;
        if (item.service.__consult) item.service = { ...item.service, price: consultPriceFor(doc.id, item.service.__ct || item.service) };
        item.startISO = null; item.time = null; item.dateIso = null;
        // LAB_NO_DOCTOR_V1 — исполнитель услуги без врача: без времени, его календарь не занимается.
        if (!item.__needsDoc) { item.__noSlot = true; paintCatalog(); return; }
        // SVC_LIVE_QUEUE_V1 — live-queue doctors are served without a time; no slot pick.
        if ((doc.scheduling_mode || 'schedulable') === 'live_queue') { paintCatalog(); return; }
        // BACKLOG_1011_V1 — окно без брони (requireSlot: false — кабинет врача,
        // быстрая регистрация) время не пишет: не ставим и не предлагаем его.
        if (!requireSlot) { paintCatalog(); return; }
        await ensureDocSlots(doc.id, item.durationMinutes);
        if (item.doctor !== doc || !state.added.includes(item)) return;   // CATALOG_WIZARD_V2 — stale: switched/removed mid-fetch
        // PICK_DAY_V1 — время ставится само ТОЛЬКО в первый день окна (сегодня;
        // у окна на визите — день визита). Прежде брался первый свободный из
        // семи дней: вечером или в выходной врача строка молча уезжала на
        // завтра, а с ней и весь визит (cartVisitDateIso — по самой ранней
        // строке со временем). Нет времени — пометка и выбор дня (catNoToday).
        const first = catDays()[0];
        item.__dayIso = first.iso;
        // BOOKED_JOIN_V1 — пациент в этот день уже записан к этому врачу: время записи.
        await calcBookings();
        if (item.doctor !== doc || !state.added.includes(item)) return;
        const join = calcJoin(doc.id, first.iso);
        if (join && joinMinutes(join) != null) { item.__noToday = false; catPickTime(item, first.iso, joinMinutes(join), !!auto); return; }
        const f = freeStarts(doc.id, first.iso, item.durationMinutes, item);
        if (f.length) { item.__noToday = false; catPickTime(item, first.iso, f[0], !!auto); return; }
        item.__noToday = true;
        paintCatalog();
    }
    /** PICK_DAY_V1 — ближайший свободный слот строки после первого дня окна: { iso, min } или null. */
    function catNearest(item) {
        if (!item || !item.doctor) return null;
        const hit = nearestFree(catDays().slice(1).map((d) => d.iso), (iso) => freeStarts(item.doctor.id, iso, item.durationMinutes, item));
        // CRM_JOIN_NOT_MOVE_V1 — в ближайший день пациент записан к этому врачу: время записи, а не самое раннее свободное.
        const join = hit ? calcJoin(item.doctor.id, hit.iso) : null;
        if (join && joinMinutes(join) != null) hit.min = joinMinutes(join);
        return hit;
    }
    /** PICK_DAY_V1 — строка врача без времени в первый день окна, и день не выбран. */
    function catNeedsDay(a) {
        return !!(a && a.__noToday && a.doctor && !a.startISO && requireSlot
            && (a.doctor.scheduling_mode || 'schedulable') !== 'live_queue');
    }
    /** PICK_DAY_V1 — красная пометка и «Ближайшее: …» / «Выбрать день» у строки каталога. */
    function catNoToday(item) {
        const near = catNearest(item);
        return h('div', { class: 'wzc-noday', 'data-no-today': String(item.service.id),
            style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '8px', padding: '8px 10px', borderRadius: '10px', background: 'var(--crit-50, #fef2f2)', border: '1px solid var(--crit-200, #fecaca)' } },
            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 700, color: 'var(--crit-700, #b91c1c)' } },
                Icon('Warning', { size: 13 }), noFreeText(catDays()[0].today)),
            near ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-pick-nearest': String(item.service.id),
                onclick: () => { item.__noToday = false; catPickTime(item, near.iso, near.min, false); } },
                nearestButtonText(near.iso, near.min)) : null,
            near ? h('button', { class: 'btn btn-sm btn-outline', type: 'button', 'data-pick-day': String(item.service.id),
                onclick: () => { item.__dayIso = near.iso; paintCatalog(); } },
                Icon('Calendar', { size: 13 }), ' ', tr('Выбрать день')) : null);
    }
    function catPickTime(item, dayIso, m, auto) {
        item.__dayIso = dayIso;
        item.dateIso = dayIso;
        item.time = fmtMin(m);
        item.startISO = new Date(`${dayIso}T${fmtMin(m)}:00`).toISOString();
        item.__auto = !!auto;
        item.__editSlot = false;   // COLLAPSE_SLOT_V1 — picking a time re-collapses the picker
        paintCatalog();
    }

    function mountCatalog() {
        clear(body);
        cat2.win = CAT_PAGE;
        catCtxEl = h('div', { class: 'wzc-ctx' });
        const searchIn = h('input', { class: 'wzc-search', type: 'search', value: cat2.q,
            placeholder: lockedDoctor ? 'Поиск по услугам врача…' : 'Поиск услуги или врача…' });
        catSearchEl = searchIn;
        searchIn.addEventListener('input', () => {
            clearTimeout(searchIn._t);
            searchIn._t = setTimeout(() => { cat2.q = searchIn.value; cat2.win = CAT_PAGE; paintCatGroups(); paintCatList(); }, 200);
        });
        catGroupsEl = h('div', { class: 'wzc-groups' });
        catListEl = h('div', null);
        // WIZ_RAIL_SCROLL_V1 — the rail is a viewport-capped flex column: the
        // service rows scroll in the middle while the payment block, totals and
        // CTA stay pinned at the bottom of the смета.
        catRailEl = h('div', { class: 'wzc-rail', style: { display: 'flex', flexDirection: 'column', maxHeight: 'calc(100vh - 235px)' } });
        // WIZ_TEMPLATES_V1 — поиск делит строку с кнопкой «Выбрать шаблон».
        // .wzc-search несёт margin-bottom:10px — внутри строки он смещал кнопку
        // ниже; переносим отступ на саму строку и выравниваем высоты (38px).
        searchIn.style.marginBottom = '0';
        const tplBtn = h('button', { class: 'btn btn-outline', type: 'button',
            style: { flex: 'none', whiteSpace: 'nowrap', height: '38px' },
            onclick: () => openTemplatePicker() }, 'Выбрать шаблон');
        const searchRow = h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '10px' } },
            h('div', { style: { flex: '1 1 auto', minWidth: 0 } }, searchIn), tplBtn);
        body.appendChild(catCtxEl);
        body.appendChild(h('div', { class: 'wzc-grid' },
            h('div', { style: { minWidth: 0 } }, searchRow, catGroupsEl, catListEl),
            catRailEl));
        paintCatalog();
        paintWizChips(); paintWizFooter();
    }
    function paintCatalog() {
        if (!catListEl || !catListEl.isConnected) { if (!catListEl) return; }
        paintCatCtx(); paintCatGroups(); paintCatList(); paintCatRail();
        refreshTierQuotes();   // VISIT_TIER_ON_JOIN_V1 — день визита мог смениться (время, «Ближайшее»)
    }

    // VISIT_TIER_PRICING_V1 — after a patient is attached or a service added:
    // ask the server which tier each catalog service is on for this patient and
    // put the answer on the cart. A newer answer supersedes an older one
    // (_tierSeq); an older server without the RPC leaves catalog prices alone.
    //
    // VISIT_TIER_ON_JOIN_V1 (3.23.0) — котировка на ДЕНЬ ВИЗИТА, а не на сегодня.
    // Цена второго/повторного визита зависит от дней между прошлым визитом и ЭТИМ;
    // калькулятор спрашивал без дня (сервер брал сегодня), а строку писал на день
    // записи: прошлый визит 2 дня назад, окно 3–5, запись на завтра — писал
    // «первичный» (80 000 вместо 20 000); прошлый 5 дней назад — «второй» на визит
    // после окна (20 000 вместо 80 000). Ярус строки — то, по чему касса выставляет
    // счёт. Теперь день — cartVisitDateIso (тот же, на который ляжет визит и строки);
    // окно на существующем визите (attachMode + visitId) — ещё и visit_id: строки
    // самого визита не «прошлый визит» (как у кассы, billing.js quoteTier, и у
    // кабинета врача). Спрашивается заново, когда меняется пациент, набор услуг
    // или день визита; пациента отвязали — ответ забыт (привязали снова — спросим).
    //
    // VISIT_TIER_QUOTE_SETTLE_V1 (ревью потока G) — НЕ ПИСАТЬ СТРОКУ С ЯРУСОМ ЧУЖОГО ДНЯ.
    // Подпись вопроса запоминалась ДО ответа и не забывалась при отказе, а запись строк
    // ответа не ждала: день визита сменился («Ближайшее» — завтра), котировка на завтра
    // не пришла или пришла поздно — смета и строка оставались с ярусом сегодня (прошлый
    // УЗИ 5 дней назад: сегодня второй визит 20 000, завтра — окно 3–5 прошло, 80 000).
    // Теперь: сменился пациент, день или визит — прежний ярус снимается до ответа (смета
    // по каталогу); отказ — подпись забыта, спросим снова; ответ про отвязанного пациента
    // не ложится; запись строк (wizSave, attachCartToVisit) ждёт котировку текущего дня
    // (settleTierQuotes) — а не пришла и тогда — строка по каталогу, без яруса.
    let _tierSeq = 0;
    let _tierSig = '';      // о чём спрошено: пациент | день | визит | услуги (ответ пришёл или в пути)
    let _tierBase = '';     // пациент | день | визит последнего вопроса
    let _tierPending = Promise.resolve();   // вопрос в пути
    /** Забыть котировку: ответ в пути не ляжет, ярусы сняты (пациента отвязали). */
    function forgetTierQuotes() {
        _tierSeq++;
        _tierSig = ''; _tierBase = '';
        _tierPending = Promise.resolve();
        resetQuotes(state.added);
    }
    function refreshTierQuotes() {
        const p = refs.attachedPatient;
        if (!p || !p.id) { if (_tierSig || _tierBase) forgetTierQuotes(); else resetQuotes(state.added); return _tierPending; }
        const ids = quotableIds(state.added);
        if (!ids.length) { _tierSig = ''; return _tierPending; }
        const day = localDayOf(cartVisitDateIso());
        const onVisit = attachMode && visitId != null && visitId !== '' && Number(visitId) > 0 ? Number(visitId) : null;
        const base = [p.id, day, onVisit || ''].join('|');
        const sig = base + '|' + [...ids].sort((a, b) => a - b).join(',');
        if (sig === _tierSig) return _tierPending;
        // Ярус другого дня (пациента, визита) про этот визит ничего не знает: смета — по
        // каталогу, пока не придёт ответ (перерисовка — ниже, когда вопрос уже задан).
        const stale = base !== _tierBase && state.added.some((a) => a && a.tier);
        if (base !== _tierBase) resetQuotes(state.added);
        _tierSig = sig; _tierBase = base;
        const seq = ++_tierSeq;
        const args = { patient_id: p.id, service_ids: ids };
        if (day) args.date = day;
        if (onVisit) args.visit_id = onVisit;
        _tierPending = (async () => {
            let res = null;
            try { res = await supabase.rpc('service_price_quote', args); } catch (_) { res = null; }
            if (seq !== _tierSeq) return;
            if (!res || res.error || !res.data || !res.data.quotes) { _tierSig = ''; return; }   // спросим снова
            const cur = refs.attachedPatient;
            if (!cur || String(cur.id) !== String(p.id)) return;
            applyQuotes(state.added, res.data.quotes);
            if (catListEl) paintCatalog();
        })();
        const pending = _tierPending;
        if (stale && catListEl) paintCatalog();   // снятый ярус не висит в смете (подпись уже та же — вопрос не повторится)
        return pending;
    }
    /** Перед записью строк: котировка на текущий день визита пришла (не пришла — спрошена ещё раз). */
    async function settleTierQuotes() {
        for (let i = 0; i < 5; i++) {
            const pending = refreshTierQuotes();
            const seq = _tierSeq;
            try { await pending; } catch (_) { /* без ответа — по каталогу */ }
            if (seq === _tierSeq) return;   // пока ждали, нового вопроса не было
        }
    }
    function paintCatCtx() {
        clear(catCtxEl);
        const chips = [];
        if (scheduledISO) {
            const d = new Date(scheduledISO);
            chips.push(h('span', { class: 'wzc-chip' },
                `${CAT_WD[d.getDay()]}, ${d.getDate()} ${CAT_MO[d.getMonth()]} · ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`));
        }
        if (lockedDoctor) chips.push(h('span', { class: 'wzc-chip' },
            h('span', { class: 'wzc-av' }, initials(lockedDoctor.name || '')),
            ` ${lockedDoctor.name || ''}${lockedDoctor.spec ? ' · ' + lockedDoctor.spec : ''}`));
        const p = refs.attachedPatient;
        if (p && patient) {
            const nm = (p.fullName || [p.lastName, p.firstName].filter(Boolean).join(' ') || '—').trim();
            chips.push(h('span', { class: 'wzc-chip' },
                h('span', { class: 'wzc-av', style: { background: '#c47d12' } }, p.initials || initials(nm)),
                ` ${nm}${p.mrn ? ' · ' + p.mrn : ''}${p.phone ? ' · ' + p.phone : ''}`));
        }
        for (const c of chips) catCtxEl.appendChild(c);
        catCtxEl.style.display = chips.length ? '' : 'none';
    }
    function paintCatGroups() {
        clear(catGroupsEl);
        const counts = {};
        const elig = catEligible();
        for (const s of elig) { const g = String(svcGroupId(s) || ''); counts[g] = (counts[g] || 0) + 1; }
        const mk = (id, name, n) => h('button', { class: 'wzc-cat' + (cat2.group === id ? ' on' : ''), type: 'button',
            onclick: () => { cat2.group = id; cat2.win = CAT_PAGE; paintCatGroups(); paintCatList(); } }, `${name} · ${n}`);
        catGroupsEl.appendChild(mk('', 'Все', elig.length));
        for (const t of state.types) { const n = counts[String(t.id)] || 0; if (n) catGroupsEl.appendChild(mk(String(t.id), t.name, n)); }
        if (lockedDoctor) catGroupsEl.appendChild(h('span', { class: 'muted', style: { marginLeft: 'auto', fontSize: '12.5px', alignSelf: 'center' } },
            trf('только услуги: {name}', { name: lockedDoctor.name || '' })));
    }
    function paintCatList() {
        clear(catListEl);
        // HIDE_SCHEDULED_V1 — once a service has its doctor + time it drops out of the
        // list (it lives in the Смета); «изменить» there sets __editSlot to re-show it.
        const unfiltered = catFiltered();
        const list = unfiltered.filter(s => {
            const it = state.added.find(x => x.service.id === s.id);
            // Hide only after the registrar EXPLICITLY picks the doctor + time. The
            // auto-suggested slot (__auto) keeps the service visible so they can see
            // and confirm/adjust it first; clicking a time clears __auto -> hides.
            return !(it && itemComplete(it) && !it.__auto && !it.__editSlot);
        });
        if (!list.length) {
            const allAdded = unfiltered.length > 0;
            catListEl.appendChild(h('div', { class: 'empty', style: { padding: '30px' } },
                allAdded ? 'Все подходящие услуги добавлены — см. смету' : 'Ничего не найдено'));
            return;
        }
        for (const s of list.slice(0, cat2.win)) catListEl.appendChild(catRow(s));
        if (list.length > cat2.win) {
            catListEl.appendChild(h('button', { class: 'btn btn-outline', style: { width: '100%', marginTop: '4px' }, type: 'button',
                onclick: () => { cat2.win += CAT_PAGE; paintCatList(); } },
                trf('Показать ещё {n} · всего {total}', { n: Math.min(CAT_PAGE, list.length - cat2.win), total: list.length })));
        }
    }
    function catRow(s) {
        const item = state.added.find(x => x.service.id === s.id);
        const perf = lockedDoctor ? [] : svcPerformers(s);
        const price = item ? itemPrice(item) : svcPrice(s, lockedDoctor ? lockedDoctor.id : null);
        const priceLabel = formatMoney(price);   // CLINIC_API_FIX_V1 — у строки консультации цена её врача; «от {min}» по врачам убрано вместе с общими строками
        const dur = Math.max(5, Number(s.duration_minutes || 30));
        // CONSULT_NAME_OVERRIDE_V1 — show the per-doctor name when a doctor is locked or picked.
        const _docCtx = s.__consult ? (lockedDoctor ? lockedDoctor.id : (item && item.doctor ? item.doctor.id : null)) : null;
        const dispName = _docCtx ? consultNameFor(_docCtx, s.__ct || s) : s.name;
        const subBits = [s.__consultDocName ? s.__consultDocName : groupNameOf(s), trf('{n} мин', { n: dur })];   // CONSULT_PER_DOCTOR_ROWS_V1
        if (!s.__consult && (lockedDoctor ? dateOnlyInLocked(s) : (!svcNeedsDoctor(s) && !svcNeedsPerformer(s)))) subBits.push('врач не требуется');   // LAB_NO_DOCTOR_V1
        else if (!lockedDoctor && svcNeedsPerformer(s)) subBits.push('нужен исполнитель');   // LAB_NO_DOCTOR_V1 (ревью b)
        // ATTACH_CATALOG_V1 — a service already on the visit can't be added again.
        // The columns view has always greyed these out (excludeServiceIds); the
        // catalog didn't, so the row looked addable and only failed on insert.
        const onVisit = !item && excludeServiceIds.indexOf(s.id) !== -1;
        const row = h('div', { class: 'wzc-svc' + (item ? ' added' : '') + (onVisit ? ' added' : '') });
        if (onVisit) row.style.opacity = '0.55';
        row.appendChild(h('div', { class: 'wzc-svc-top' },
            h('div', { style: { minWidth: 0 } },
                h('div', { class: 'wzc-svc-nm' }, dispName,
                    item ? h('span', { class: 'wzc-ok' }, ' — добавлено') : null,
                    onVisit ? h('span', { class: 'wzc-ok' }, ' — уже в визите') : null),
                h('div', { class: 'wzc-svc-sub' }, subBits.filter(Boolean).join(' · '))),
            h('div', { class: 'row', style: { gap: '10px', flex: 'none', alignItems: 'center' } },
                h('span', { class: 'num', style: { fontWeight: 700 } }, priceLabel),
                item ? h('button', { class: 'wzc-rm', type: 'button', onclick: () => catRemove(item) }, 'убрать')
                     : h('button', { class: 'wzc-add', type: 'button', disabled: onVisit ? true : undefined,
                         title: onVisit ? 'Эта услуга уже добавлена в визит' : null,
                         onclick: () => { if (!onVisit) catAdd(s); } }, 'Добавить'))));
        if (item && !lockedDoctor && item.__needsDoc) row.appendChild(catPickerPanel(item, perf));
        // LAB_NO_DOCTOR_V1 — исполнитель (если отмечен) выбирается по желанию и без времени.
        const own = item && !lockedDoctor && !item.__needsDoc ? noSlotCandidates(s) : [];   // LAB_NO_DOCTOR_V1 (ревью b)
        if (own.length) row.appendChild(catPickerPanel(item, own));
        else if (item && (!lockedDoctor ? !item.__needsDoc : item.__dateOnly)) row.appendChild(h('div', { class: 'wzc-picker' },
            h('div', { class: 'wzc-lbl' }, 'Врач не требуется — выполняется в день визита')));
        return row;
    }
    function catPickerPanel(item, perf) {
        const box = h('div', { class: 'wzc-picker' });
        box.appendChild(h('div', { class: 'wzc-lbl' }, item.__needsDoc ? 'Врач' : 'Исполнитель'));   // LAB_NO_DOCTOR_V1 — у анализа исполнитель, не врач
        // SVC_DOC_DROPDOWN_V1 — searchable dropdown replaces the chip grid.
        if (item.doctor) {
            box.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('span', { class: 'wzc-doc on', style: { cursor: 'default' } },
                    h('span', { class: 'wzc-av' }, initials(item.doctor.full_name || '')),
                    ` ${item.doctor.full_name || '—'}`,
                    item.doctor.specialty ? h('span', { class: 'muted', style: { fontWeight: 500 } }, ' · ' + item.doctor.specialty) : null,
                    item.service.__consult ? h('span', { class: 'num', style: { marginLeft: '6px', fontWeight: 700 } }, formatMoney(consultPriceFor(item.doctor.id, item.service.__ct || item.service))) : null),
                (item.doctor.scheduling_mode || 'schedulable') === 'live_queue' ? h('span', { class: 'muted', style: { fontSize: '12.5px' } }, '· живая очередь') : null,
                h('button', { class: 'btn btn-sm btn-outline', type: 'button', style: { flex: 'none' },
                    onclick: () => { item.doctor = null; item.startISO = null; item.time = null; item.dateIso = null; paintCatalog(); } }, 'Изменить')));
        } else {
            const search = h('input', { type: 'search', placeholder: 'Поиск врача…',
                style: { width: '100%', maxWidth: '340px', height: '34px', padding: '0 10px', border: '1px solid var(--ink-200, #d1d5db)', borderRadius: '8px', fontSize: '13.5px', fontFamily: 'inherit' } });
            const listBox = h('div', { style: { marginTop: '6px', maxHeight: '190px', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '3px' } });
            const paintOpts = () => {
                listBox.replaceChildren();
                const q = search.value.trim().toLowerCase();
                const rows = perf.filter(d => !q || (d.full_name || '').toLowerCase().includes(q) || (d.specialty || '').toLowerCase().includes(q));
                if (!rows.length) { listBox.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '6px' } }, 'Врач не найден')); return; }
                for (const d of rows) {
                    listBox.appendChild(h('button', { class: 'wzc-doc', type: 'button', style: { justifyContent: 'flex-start', textAlign: 'left' },
                        onclick: () => catPickDoc(item, d, false) },
                        h('span', { class: 'wzc-av' }, initials(d.full_name || '')),
                        ` ${d.full_name || '—'}`,
                        d.specialty ? h('span', { class: 'muted', style: { fontWeight: 500 } }, ' · ' + d.specialty) : null,
                        (d.scheduling_mode || 'schedulable') === 'live_queue' ? h('span', { class: 'muted', style: { fontSize: '12.5px', marginLeft: '6px' } }, '· живая очередь') : null,
                        item.service.__consult ? h('span', { class: 'num', style: { marginLeft: 'auto', fontWeight: 700 } }, formatMoney(consultPriceFor(d.id, item.service.__ct || item.service))) : null));
                }
            };
            search.addEventListener('input', paintOpts);
            box.appendChild(search);
            box.appendChild(listBox);
            paintOpts();
        }
        if (item.doctor && (item.doctor.scheduling_mode || 'schedulable') === 'live_queue') {
            box.appendChild(h('div', { class: 'wzc-tsum', style: { marginTop: '8px' } }, 'Живая очередь — визит без времени (в день визита).'));
            return box;
        }
        if (item.doctor && !item.__noSlot && requireSlot) {   // BACKLOG_1011_V1 — без брони выбора времени нет · LAB_NO_DOCTOR_V1 — исполнитель без времени
            const strip = h('div', { class: 'wzc-days' });
            for (const d of catDays()) {
                const free = freeStarts(item.doctor.id, d.iso, item.durationMinutes, item).length;
                strip.appendChild(h('button', {
                    class: 'wzc-day' + (item.__dayIso === d.iso ? ' on' : '') + (free === 0 ? ' none' : ''), type: 'button',
                    onclick: free === 0 ? null : () => { item.__dayIso = d.iso; paintCatalog(); } },
                    h('span', { class: 'wd' }, d.today ? 'сегодня' : d.wd),
                    h('span', { class: 'dd' }, String(d.dd)),
                    h('span', { class: 'free' }, free === 0 ? tr('нет') : trf('{n} окн.', { n: free }))));
            }
            box.appendChild(strip);
            if (catNeedsDay(item)) box.appendChild(catNoToday(item));   // PICK_DAY_V1
            const slots = freeStarts(item.doctor.id, item.__dayIso, item.durationMinutes, item);
            const selM = (item.time && item.dateIso === item.__dayIso)
                ? Number(item.time.slice(0, 2)) * 60 + Number(item.time.slice(3, 5)) : null;
            const tg = h('div', { class: 'wzc-tgroups' });
            const tmBtn = (m, label, attrs = {}) => h('button', { class: 'wzc-tm' + (selM === m ? ' on' : ''), type: 'button', ...attrs,
                onclick: () => catPickTime(item, item.__dayIso, m, false) }, label);
            // CRM_JOIN_NOT_MOVE_V1 (ревью M1) — в этот день пациент записан к этому врачу:
            // «в запись · 10:10» первым, другие времена — под «Перенести запись на» (слова CRM).
            const jHere = calcJoin(item.doctor.id, item.__dayIso);
            const jm = jHere && jHere.head ? joinMinutes(jHere) : null;
            if (jm != null) {
                tg.appendChild(h('div', { class: 'wzc-tg' }, h('div', { class: 'slots' },
                    tmBtn(jm, trf('в запись · {time}', { time: fmtMin(jm) }), { 'data-join': '' }))));
                const others = slots.filter((m) => m !== jm);
                if (others.length) tg.appendChild(h('div', { class: 'wzc-tg', 'data-move-group': '' },
                    h('div', { class: 'glbl' }, tr('Перенести запись на')),
                    h('div', { class: 'slots' }, ...others.map((m) => tmBtn(m, fmtMin(m))))));
            } else {
                for (const [g, f, to] of [['Утро', 0, 720], ['День', 720, 1020], ['Вечер', 1020, 1440]]) {
                    const part = slots.filter(m => m >= f && m < to);
                    if (!part.length) continue;
                    tg.appendChild(h('div', { class: 'wzc-tg' },
                        h('div', { class: 'glbl' }, g),
                        h('div', { class: 'slots' }, ...part.map(m => tmBtn(m, fmtMin(m))))));
                }
            }
            box.appendChild(tg);
            if (item.time && item.dateIso) {
                const d = catDays().find(x => x.iso === item.dateIso);
                const startM = Number(item.time.slice(0, 2)) * 60 + Number(item.time.slice(3, 5));
                box.appendChild(h('div', { class: 'wzc-tsum' },
                    h('span', null, (d ? (d.today ? tr('Сегодня') : tr(d.wd) + ', ' + d.dd + ' ' + tr(d.mo)) : item.dateIso) + ' · ',
                        h('b', { class: 'num' }, `${item.time}–${fmtMin(startM + item.durationMinutes)}`),
                        ' · ' + trf('{n} мин', { n: item.durationMinutes })),
                    item.__auto ? h('span', { class: 'auto' }, 'ближайшее свободное — можно изменить') : null));
            } else {
                box.appendChild(h('div', { class: 'wzc-tsum off' }, 'выберите время'));
            }
        }
        return box;
    }
    function paintCatRail() {
        clear(catRailEl);
        // WIZ_TEMPLATES_V1 — заголовок сметы + «Сохранить как шаблон» (когда есть услуги).
        catRailEl.appendChild(h('div', { class: 'wzc-rail-h', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
            h('span', null, 'Смета'),
            state.added.length && canWriteServiceTemplates() ? h('button', { class: 'btn btn-sm btn-amber', type: 'button',   // LIVE_AUDIT_FIX_V1
                style: { flex: 'none', whiteSpace: 'nowrap', textTransform: 'none', letterSpacing: 'normal' },
                onclick: () => saveCartTemplate() }, 'Сохранить как шаблон') : null));
        const p = refs.attachedPatient;
        if (p) {
            const nm = (p.fullName || [p.lastName, p.firstName].filter(Boolean).join(' ') || '—').trim();
            catRailEl.appendChild(h('div', { class: 'wzc-pat' },
                h('span', { class: 'wzc-av', style: { background: '#c47d12' } }, p.initials || initials(nm)),
                h('div', { style: { minWidth: 0, flex: 1 } },
                    h('div', { style: { fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, nm),
                    h('div', { class: 'muted', style: { fontSize: '12.5px' } }, [p.mrn, p.phone].filter(Boolean).join(' · ') || '—')),
                patient ? null : h('button', { class: 'x', type: 'button', title: 'Отвязать пациента',
                    onclick: () => { refs.attachedPatient = null; forgetCrmPrefill(); forgetTierQuotes(); wiz.depositBalance = null; wiz.categoryPct = null; wiz._prefilled = false; wiz.applied = []; wiz.payment.discountPct = null; wiz.payment.discountChoice = null; wiz.payment.payerId = null; wiz.payment.programId = ''; wiz.payment.policyNumber = ''; paintCatalog(); } }, '×')));   // VISIT_TIER_QUOTE_SETTLE_V1
        }
        // CRM_SMETA_BADGE_V1 — владелец: «its there in the smeta but its not prominent». Под пациентом
        // (окно без карточки пациента — под заголовком) — «Записан из заявки на 10.11», пока в смете
        // есть строка из заявки колл-центра.
        const crmHead = crmBookedBadge(state.added.filter((a) => a.__fromCrm).map((a) => a.__crmDay || null));
        if (crmHead) catRailEl.appendChild(crmHead);
        if (!p && !attachMode) {
            // PICKER_CATALOG_EVERYWHERE_V1 — привязка пациента есть только у
            // мастера записи. В режиме привязки пациент либо уже известен (визит),
            // либо его заводит окно-хозяин (быстрая регистрация) — кнопка здесь
            // предлагала бы завести второго.
            catRailEl.appendChild(h('button', { class: 'wzc-attach', type: 'button', onclick: () => openAttachPatientModal() },
                h('div', { style: { fontWeight: 700, color: 'var(--primary-700)' } }, 'Привязать пациента'),
                h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px' } }, 'поиск по ФИО / телефону · или создать нового')));
        }
        if (state.added.length) {
            // WIZ_RAIL_SCROLL_V1 — rows scroll; money block below stays visible.
            const rowsWrap = h('div', { style: { overflowY: 'auto', flex: '1 1 auto', minHeight: '90px' } });
            for (const a of state.added) {
                const note = itemTierNote(a);   // OWN_PRICE_TIER_RATIO_V1
                let who;
                if (!itemComplete(a)) who = h('button', { class: 'wzc-warn', type: 'button',
                    style: { background: 'none', border: '0', padding: '0', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' },
                    onclick: () => { cat2.q = a.service.name; cat2.group = ''; cat2.win = CAT_PAGE;
                        if (catSearchEl) catSearchEl.value = cat2.q; paintCatalog(); } },
                    // PICK_DAY_V1 — причина словами: не «выберите время», а «сегодня времени нет».
                    catNeedsDay(a) ? noFreeText(catDays()[0].today) : (a.__needsDoc ? 'выберите врача и время' : 'выберите исполнителя'));   // LAB_NO_DOCTOR_V1 (ревью b)
                else if (a.doctor) who = h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                    `${a.doctor.full_name || ''}${a.time ? ' · ' + (a.dateIso === localYmd() ? tr('сегодня') : (a.dateIso || '').slice(8) + '.' + (a.dateIso || '').slice(5, 7)) + ' ' + a.time : ''}`);
                // PICKER_CATALOG_EVERYWHERE_V1 — «процедурный кабинет» это правда
                // только для услуги, которой врач не нужен. Услуге с исполнителями,
                // у которой врача ещё не выбрали (requireSlot: false), исполнителя
                // назначит окно-хозяин: регистрация — своей строкой, кабинет врача —
                // врачом приёма. Пустая строка это молчание, а не ответ: пишем
                // нейтральную подсказку, чтобы строка сметы не выглядела недописанной.
                // BACKLOG_1011_V1 — исполнитель по умолчанию (кабинет: врач приёма) назван: по нему и цена строки.
                else if (a.__needsDoc) { const dp = defaultPerformerOf(a); who = h('div', { class: 'muted', style: { fontSize: '12.5px' } }, dp && dp.full_name ? document.createTextNode(dp.full_name) : 'исполнитель не выбран'); }
                else who = h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'процедурный кабинет');
                rowsWrap.appendChild(h('div', { class: 'wzc-ln' },
                    h('div', { style: { minWidth: 0 } }, h('div', { style: { fontSize: '12.5px' } }, a.service.name),
                        // CRM_SMETA_BADGE_V1 — строка из заявки колл-центра: «из заявки · 10.11», как чип каталога.
                        a.__fromCrm ? h('div', { style: { margin: '3px 0 2px' } }, crmLineBadge(a.__crmDay, { wrap: true })) : null,
                        who),
                    h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', flex: 'none' } },
                        // VISIT_TIER_PRICING_V1 — a quoted second/repeat visit shows its
                        // tier and the crossed-out first-visit price, so the registrar sees
                        // WHY the number differs from the catalog before the patient asks.
                        // OWN_PRICE_TIER_RATIO_V1 — и у врача со своей ценой: зачёркнута
                        // его цена первого визита, рядом — она же со скидкой яруса.
                        note ? h('span', { class: 'wzc-tier', title: a.tier.days_since != null
                            ? trf('Прошлый визит по этой услуге — {n} дн. назад. Цена первого визита: {price}', { n: a.tier.days_since, price: formatMoney(note.firstPrice) })
                            : '' }, tierLabel(note.tier)) : null,
                        // Ревью a386a07 — зачёркнута только настоящая скидка (struck).
                        note && note.struck != null ? h('s', { class: 'num muted', style: { fontSize: '12.5px' } }, formatMoney(note.struck)) : null,
                        h('span', { class: 'num', style: { fontWeight: 700 } }, formatMoney(itemPrice(a))),
                        itemComplete(a) ? h('button', { type: 'button', title: 'Изменить врача и время',
                            style: { border: '0', background: 'none', cursor: 'pointer', font: 'inherit', fontSize: '12.5px', color: 'var(--primary-700, #2a4a65)', textDecoration: 'underline', padding: '0', flex: 'none' },
                            onclick: () => { a.__editSlot = true; cat2.q = a.service.name; cat2.group = ''; cat2.win = CAT_PAGE; if (catSearchEl) catSearchEl.value = a.service.name; paintCatalog(); } }, 'изменить') : null,
                        h('button', { type: 'button', title: 'Убрать услугу', 'aria-label': 'Убрать услугу',
                            style: { border: '0', background: 'none', cursor: 'pointer', color: 'var(--crit-600, #dc2626)', fontSize: '17px', lineHeight: '1', padding: '2px 4px', flex: 'none' },
                            onclick: () => catRemove(a) }, '×'))));
            }
            catRailEl.appendChild(rowsWrap);   // WIZ_RAIL_SCROLL_V1
            // PICK_DAY_V1 — визит калькулятора один, и его день — самая ранняя
            // строка со временем (cartVisitDateIso): услуги без врача идут в тот
            // же день. Не сегодня — сказать вслух, а не переносить молча.
            const vday = localDayOf(cartVisitDateIso());
            if (!attachMode && vday && vday !== localYmd()) {
                catRailEl.appendChild(h('div', { class: 'wzc-visit-day', 'data-visit-day': vday,
                    style: { display: 'flex', alignItems: 'center', gap: '6px', margin: '6px 0', padding: '7px 9px', borderRadius: '9px', fontSize: '12.5px', fontWeight: 700, color: 'var(--warn-700, #a16207)', background: 'var(--warn-50, #fffbeb)', border: '1px solid var(--warn-200, #fde68a)' } },
                    Icon('Calendar', { size: 13 }), visitDayNote(vday)));
            }
        } else {
            catRailEl.appendChild(h('div', { class: 'wzc-empty' }, 'Услуги появятся здесь'));
        }
        // WIZ_PAY_RAIL_V1 — оплата живёт в смете: кто платит / скидка / промо / баланс.
        // ATTACH_CATALOG_V1 — discounts/payer/balance belong to the visit's own invoice.
        if (!attachMode && refs.attachedPatient && state.added.length) catRailEl.appendChild(buildRailPayment());
        const totBox = h('div', null);
        const ctaBtn = h('button', { class: 'wzc-cta', type: 'button',
            onclick: () => {
                if (attachMode) { if (cartComplete()) attachCartToVisit(ctaBtn); return; }
                if (cartComplete() && refs.attachedPatient && wizStep2Valid()) wizGoto(2);
            } }, attachMode ? ctaLabel : 'Далее: Направление');   // PICKER_CATALOG_EVERYWHERE_V1
        const hintEl = h('div', { class: 'wzc-hint' });
        const refreshRail = () => {
            const wt = wizTotals();
            clear(totBox);
            totBox.appendChild(h('div', { class: 'wzc-tot' },
                h('span', null, 'Итого'), h('span', { class: 'num' }, formatMoney(wt.full))));
            if (wiz.payment.mode === 'patient') {
                const line = (lbl, v) => h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '2px 0', fontSize: '12.5px', color: 'var(--ink-500, #55636d)' } },
                    h('span', null, lbl), h('span', { class: 'num' }, '−' + formatMoney(v)));
                if (wt.full - wt.afterDisc > 0) totBox.appendChild(line(trf('Скидка {n}%', { n: wizDiscountPct() }), wt.full - wt.afterDisc));
                if (wt.packageOff > 0) totBox.appendChild(line('Скидка пакета', wt.packageOff));   // RPC_PORT_V1
                if (wt.categoryOff > 0) totBox.appendChild(line('Скидка группы пациента', wt.categoryOff));   // RPC_PORT_V1 (ревью M1)
                if (wt.promoOff > 0) totBox.appendChild(line('Промокод', wt.promoOff));
                if (wt.cards > 0) totBox.appendChild(line('Карты/сертификаты', wt.cards));
                if (wt.bal > 0) totBox.appendChild(line('Баланс', wt.bal));
                if (wt.due !== wt.full) totBox.appendChild(h('div', { class: 'wzc-tot', style: { borderTop: '1px dashed var(--ink-100, #e8ecef)', marginTop: '4px' } },
                    h('span', null, 'К оплате'), h('span', { class: 'num', style: { color: 'var(--primary-600, #0d8a72)' } }, formatMoney(wt.due))));
            } else {
                totBox.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '2px 0 4px' } },
                    'Покрывает плательщик — распределение на шаге «Кто платит».'));
            }
            // ATTACH_CATALOG_V1 — attaching needs only a complete cart; the
            // patient is fixed (the visit's) and there is no payer to choose.
            const ok = attachMode ? cartComplete()
                : (cartComplete() && !!refs.attachedPatient && wizStep2Valid());
            ctaBtn.disabled = !ok;
            hintEl.textContent =
                state.added.length === 0 ? 'добавьте хотя бы одну услугу'
                : !cartComplete() ? 'у некоторых услуг не выбран врач или время'
                : attachMode ? trf('всё готово — услуг: {n}', { n: state.added.length })
                : !refs.attachedPatient ? 'привяжите пациента'
                : !wiz.payment.payerId && wiz.payment.mode !== 'patient' ? 'выберите плательщика'
                : !wizStep2Valid() ? 'выберите программу плательщика'   // INSURANCE_POLICY_V1
                : trf('всё готово — услуг: {n}', { n: state.added.length });
        };
        wiz._railRefresh = refreshRail;
        refreshRail();
        catRailEl.appendChild(totBox);
        catRailEl.appendChild(ctaBtn);
        catRailEl.appendChild(hintEl);
    }

    // ATTACH_CATALOG_V1 — hand the смета to the caller one row at a time, in the
    // shape the 3-column picker produced ({service, doctor, startISO}), so
    // visit-modal's addServiceFromPicker keeps working untouched. Closes only if
    // at least one row landed; a total failure leaves the cart on screen so the
    // registrar can see what happened and retry.
    async function attachCartToVisit(btn) {
        if (!state.added.length || typeof onPick !== 'function') return;
        if (btn) { btn.disabled = true; btn.textContent = tr('Добавляем…'); }
        await settleTierQuotes();   // VISIT_TIER_QUOTE_SETTLE_V1 — ярус и цена строк — по котировке текущего дня
        const rows = state.added.slice();
        let added = 0, failed = 0, firstErr = '';   // LIVE_AUDIT_FIX_V1 — причина первого отказа
        const landed = [];   // CRM_LINKS_V1 — услуги, реально легшие в визит
        for (const a of rows) {
            try {
                await onPick({ service: a.service, doctor: a.doctor || null, startISO: a.startISO || null, price_tier: priceTierOf(a), package: a.package || null, unit_price: itemPrice(a) });   // VISIT_TIER_PRICING_V1; PACKAGES_V1; OWN_PRICE_REPEAT_V1 — цена строки сметы
                added++;
                landed.push(a.service.id);
            } catch (e) {
                failed++;
                if (!firstErr) firstErr = ((a.service && a.service.name) ? a.service.name + ': ' : '') + ((e && e.message) || String(e));
                console.warn('[picker attach]', (a.service && a.service.name) || '?', e && e.message);
            }
        }
        if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = tr(ctaLabel); }   // PICKER_CATALOG_EVERYWHERE_V1
        // PICKER_CATALOG_EVERYWHERE_V1 — без пациента визита ещё нет: услуги ушли
        // в список окна-хозяина, и обещать «добавлено к визиту» нельзя.
        if (added && !failed)      toast(!patient ? 'Услуги добавлены в список.'
                                        : added === 1 ? 'Услуга добавлена к визиту.' : trf('Добавлено услуг: {n}.', { n: added }));
        else if (added && failed)  toast(trf('Добавлено {ok}, не удалось {bad} — проверьте список.', { ok: added, bad: failed }) + (firstErr ? ' ' + firstErr : ''), 'warn');
        else                       { toast(tr('Не удалось добавить услуги.') + (firstErr ? ' ' + firstErr : ''), 'fail'); return; }
        // ЗДЕСЬ СТОЯЛО closeCrmRequests(landed) — «услугу привязали, значит
        // пациент дошёл». CRM_REAL_BOOKING_V1 (2026-09-21): не значит. Привязка
        // услуги к визиту это намерение, а приход доказывают деньги по счёту
        // этого визита и работа над пациентом; и то и другое видит сервер в
        // своей транзакции (crm/visit-status.js). Ночное сметание «Не пришёл»
        // записанного больше не трогает — у его строки есть визит (crm.js).
        closePicker();
    }

    // ЗДЕСЬ БЫЛА closeCrmRequests(serviceIds) — закрытие подставленных строк
    // заявки в тот миг, когда услуга легла в визит. CRM_REAL_BOOKING_V1
    // (2026-09-21): оформленная услуга это ещё не приход пациента. Строки
    // закрывает сервер, увидев деньги по счёту этого визита или начатую над
    // пациентом работу, — и правило «услуга, за которую не взяли денег, не
    // считается оказанной» стало там не оговоркой, а самим определением.

    /**
     * CRM_LINKS_V1 — ЗАБЫТЬ ПОДСТАВЛЕННОЕ. Регистратор привязал не того
     * человека (однофамильцы, промах в списке) и перепривязал: услуги ПЕРВОГО
     * оставались в смете, а вместе с ними память о его строках заявки. Второй
     * получал в счёт чужие услуги, а заявка первого закрывалась визитом, на
     * который он не приходил. Убираются только подставленные строки — набранное
     * руками остаётся: его выбирал человек.
     */
    function forgetCrmPrefill() {
        const keep = state.added.filter((a) => !a.__fromCrm);
        if (keep.length !== state.added.length) state.added.splice(0, state.added.length, ...keep);
        state.crmNote = '';
    }

    // WIZ_PAY_RAIL_V1 — «Оплата» в смете: кто платит (+плательщик/полис) для
    // покрытия, скидка/промокод/баланс для самооплаты. Использует существующие
    // wiz.payment / wizTotals / wizApplyCode / ensureWizData; отдельный шаг
    // «Оплата» удалён (WIZ_4STEPS_V1).
    function buildRailPayment() {
        const pm = wiz.payment;
        const box = h('div', { style: { borderTop: '1px solid var(--ink-100, #e8ecef)', margin: '8px 0 4px', paddingTop: '8px' } });
        const refresh = () => { if (wiz._railRefresh) wiz._railRefresh(); };
        if (wiz.payers === null || wiz.depositBalance === null || !wiz._prefilled) {
            ensureWizData().then(() => { if (wiz.step === 1 && box.isConnected) { clear(box); fill(); refresh(); } }).catch(() => {});
        }
        function fill() {
            box.appendChild(h('div', { style: { fontWeight: 700, fontSize: '12.5px', marginBottom: '6px' } }, 'Кто платит'));
            // WIZ_PAY_RAIL_V3 — сначала ТИП покрытия, затем отдельным полем КОМПАНИЯ
            // из Настроек (Payer management); номер полиса вводится ВРУЧНУЮ.
            // INSURANCE_POLICY_V1 — номер ложится в карту пациента (insurance_policy_number), а не
            // строкой справочника программ: там копились «программы» с нулевым процентом.
            const modeSel = h('select', { class: 'tp-input', style: { width: '100%' } },
                h('option', { value: 'patient' }, 'Пациент (самооплата)'),
                h('option', { value: 'insurance' }, 'ДМС / Страховка'),
                h('option', { value: 'corporate' }, 'Корпоративный (B2B)'),
                h('option', { value: 'state' }, 'ОМС / госпрограмма'));
            modeSel.value = pm.mode === 'patient' ? 'patient' : pm.coverage;
            modeSel.addEventListener('change', () => {
                const v = modeSel.value;
                if (v === 'patient') { pm.mode = 'patient'; pm.payerId = null; pm.programId = ''; pm.policyNumber = ''; }
                else { pm.mode = 'insurance'; pm.coverage = v; pm.payerId = null; pm.programId = ''; }
                clear(box); fill(); refresh(); paintWizChips(); paintWizFooter();
            });
            box.appendChild(modeSel);
            if (pm.mode !== 'patient') {
                const payerSel = h('select', { class: 'tp-input', style: { width: '100%', marginTop: '6px' } });
                payerSel.appendChild(h('option', { value: '' }, wiz.payers === null ? 'Загрузка…' : '— выберите компанию —'));
                // INSURANCE_POLICY_V1 — компании отбирались по колонке `type`, которой офлайн нет
                // (есть kind), и список всегда был пуст; id сравнивался с текстом поля.
                for (const x of (wiz.payers || []).filter(x => payerCoverage(x) === pm.coverage))
                    payerSel.appendChild(h('option', { value: x.id, selected: pm.payerId === x.id ? true : null }, x.name || '—'));
                payerSel.value = pm.payerId ? String(pm.payerId) : '';
                payerSel.addEventListener('change', () => {
                    pm.payerId = Number(payerSel.value) || null;
                    pm.programId = defaultPolicyId(wiz.policies, pm.payerId, cardPayer().policyId);
                    clear(box); fill(); refresh(); paintWizFooter();
                });
                const polIn = h('input', { class: 'tp-input', 'data-policy-no': '', placeholder: 'Номер полиса / договора', value: pm.policyNumber || '',
                    style: { width: '100%', marginTop: '6px' },
                    oninput: (e) => { pm.policyNumber = e.target.value; } });
                box.appendChild(payerSel);
                const program = pm.payerId ? payerPolicyField({ policies: wiz.policies, payerId: pm.payerId, value: pm.programId, error: wiz.policiesError,
                    onChange: (v) => { pm.programId = v; clear(box); fill(); refresh(); paintWizFooter(); } }) : null;   // INSURANCE_POLICY_V1
                if (program) { program.style.marginTop = '6px'; box.appendChild(program); }
                box.appendChild(polIn);
                box.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
                    'Счёт за покрытые услуги уйдёт плательщику, расчёт — по акту.'));
            } else {
                const discIn = h('input', { class: 'tp-input', type: 'number', min: '0', max: '100', step: '1',
                    value: String(wizDiscountPct()), style: { width: '72px' },
                    oninput: (e) => {
                        pm.discountPct = e.target.value;
                        // DISCOUNT_V2 — своё число — выбор «Своя скидка (вручную)»: промокод снимается.
                        pm.discountChoice = 'manual';
                        wiz.applied = (wiz.applied || []).filter((x) => isStoredValueCard(x));
                        if (choiceSel) choiceSel.value = 'manual';
                        refresh();
                    } });
                // DISCOUNT_V2 — выбор ОДНОЙ скидки: группа, промокоды клиники, вручную, без скидки.
                if (wiz.allDiscounts === undefined) {
                    wiz.allDiscounts = null;
                    supabase.from('patient_discounts').select('id, name, kind, percent, amount, remaining, active, valid_from, valid_until, category_id, service_ids, reduces_doctor_share, discount_rates').eq('active', 1).order('name')
                        .then(({ data }) => { wiz.allDiscounts = Array.isArray(data) ? data : []; if (wiz._railRefresh) wiz._railRefresh(); })
                        .catch(() => { wiz.allDiscounts = []; });
                }
                const discOpts = discountChoiceOptions({ group: calcGroup(), discounts: wiz.allDiscounts || [], fmtMoney: formatMoney,
                    ctx: { today: localYmd(), categoryId: wizPatientCategoryId(), serviceIds: state.added.map((a) => Number(a.service && a.service.id)) } });
                const curKey = calcChoice() || 'none';   // ревью S1 L-3 — группа не известна: на экране «Без скидки»
                if (curKey.startsWith('promo:') && !discOpts.some((o) => o.key === curKey) && wizPromo()) {
                    discOpts.splice(discOpts.length - 1, 0, { key: curKey, kind: 'promo', label: { text: 'Промокод «{name}» — −{value}%', params: { name: wizPromo().name || '', value: String(Number(wizPromo().percent) || 0) } } });
                }
                const choiceSel = h('select', { class: 'tp-input', 'data-discount-choice': '', style: { flex: '1', minWidth: 0 },
                    onchange: () => {
                        const key = choiceSel.value;
                        pm.discountChoice = key;
                        const cards = (wiz.applied || []).filter((x) => isStoredValueCard(x));
                        if (key.startsWith('promo:')) {
                            const row = (wiz.allDiscounts || []).find((x) => 'promo:' + x.id === key) || wizPromo();
                            wiz.applied = row ? [...cards, row] : cards;
                            pm.discountPct = 0;
                        } else {
                            wiz.applied = cards;
                            if (key === 'none' || key === 'group') pm.discountPct = 0;
                        }
                        refresh();
                    } }, ...discOpts.map((o) => h('option', { value: o.key, selected: o.key === curKey }, trf(o.label.text, o.label.params))));
                choiceSel.value = curKey;
                const dNow = pickerDiscount(previewBillLines(), calcDiscountArgs());
                const why = choiceReason(curKey, { group: calcGroup(), promo: wizPromo(), applied: dNow.restOff, floor: Math.round(dNow.restSubtotal * choiceFloorPct(curKey, calcGroup()) / 100), fmtMoney: formatMoney });
                box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginTop: '8px' } },
                    h('span', { style: { fontSize: '12.5px' } }, tr('Скидка')), choiceSel));
                if (why) box.appendChild(h('div', { class: 'muted', 'data-discount-reason': '', style: { fontSize: '12.5px', marginTop: '4px' } }, trf(why.text, why.params)));
                box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginTop: '8px', justifyContent: 'space-between' } },
                    h('span', { style: { fontSize: '12.5px' } }, 'Скидка (лояльность), %'), discIn));
                const codeIn = h('input', { class: 'tp-input', placeholder: 'Промокод / карта / сертификат', style: { flex: '1', minWidth: 0 } });
                const appliedBox = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', marginTop: '6px' } });
                const paintRailApplied = () => {
                    clear(appliedBox);
                    for (const d of (wiz.applied || [])) {
                        // RPC_PORT_V1 — подпись той же функцией, что в мастере записи.
                        const lbl = discountOptionParts(d, (n) => formatMoney(n) + ' ' + tr('сум')).value;
                        appliedBox.appendChild(h('span', { class: 'tag tag-ok', style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px' } },
                            tr(KIND_RU3[d.kind] || d.kind) + ' ' + (d.code || d.name) + (lbl ? ' · ' + lbl : ''),
                            h('button', { type: 'button', style: { background: 'none', border: '0', cursor: 'pointer', color: 'inherit', fontWeight: 700 },
                                onclick: (e) => { e.stopPropagation(); wiz.applied = wiz.applied.filter(x => x !== d); paintRailApplied(); refresh(); } }, '×')));
                    }
                };
                const applyBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async (ev) => {
                    // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                    // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                    const btn = ev.currentTarget;
                    const code = codeIn.value.trim(); if (!code) return;
                    btn.disabled = true;
                    try { await wizApplyCode(code); codeIn.value = ''; paintRailApplied(); refresh(); }
                    finally { if (btn && btn.isConnected) btn.disabled = false; }
                } }, 'Применить');
                box.appendChild(h('div', { class: 'row', style: { gap: '6px', marginTop: '8px' } }, codeIn, applyBtn));
                box.appendChild(appliedBox);
                paintRailApplied();
                // DEPOSIT_WALLET_V1 — «Баланс: Использовать» вернулся. Прежде
                // списание писало patient_deposits и payments прямо из браузера и
                // не проходило никогда; теперь его проводит сервер (record_payment
                // способом 'wallet') сразу после выставления счёта. Списывает
                // касса/админ; регистратура видит баланс и отправляет в кассу.
                const balNow = Number(wiz.depositBalance) || 0;
                if (!(balNow > 0) && Number(wiz.walletDebt) > 0) {
                    box.appendChild(h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--crit-600)', marginTop: '8px' } },
                        trf('Долг по кэшбэку: {sum} сум', { sum: formatMoney(wiz.walletDebt) })));
                }
                if (balNow > 0) {
                    if (canSpendStoredValue()) {
                        const balChk = h('input', { type: 'checkbox', checked: wiz.useBalance ? true : null });
                        balChk.addEventListener('change', () => { wiz.useBalance = !!balChk.checked; refresh(); });
                        box.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px', fontSize: '12.5px', cursor: 'pointer' } },
                            balChk, walletUseText(wizWallet(), wizVisits(wizTotals().payable), formatMoney)));   // CASHBACK_LIMIT_V1
                    } else {
                        box.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '8px' } },
                            trf('На балансе пациента {sum} — списать его можно в кассе.', { sum: formatMoney(balNow) })));
                    }
                }
            }
        }
        fill();
        return box;
    }

    // =======================================================================
    // BOOK_WIZARD_V1 — steps 2 (Оплата) + 3 (Подтверждение) + save sequence.
    // Replaces the old handoff to openCreateVisitModal: the wizard now creates
    // the visit (+ invoice for patient-pays) itself.
    // =======================================================================
    function wizGoto(n) {
        if (!calculator) return;
        if (n < 1) n = 1;
        if (n >= 2 && (!refs.attachedPatient || state.added.length === 0 || !cartComplete())) {
            toast('Добавьте услуги, врача/время и привяжите пациента.', 'fail'); return;
        }
        // WIZ_4STEPS_V1 — Оплата удалён (оплата живёт в смете, WIZ_PAY_RAIL_V1);
        // шаг 3 «Кто платит» пропускается при самооплате (нечего распределять).
        if (n > 4) n = 4;
        // DIAG_ROUTE_V1 (D8; ревью L-1, M-1) — шаг «Направление» (направивший ВИЗИТА)
        // только той роли, чьё значение сервер сохранит (canNameVisitSource: стойка,
        // колл-центр); врачу из календаря кабинета он пропускается, как «Кто платит» при
        // самооплате: calendar_book от врача его молча не читает.
        const skipReferral = !canNameVisitSource();
        if (n === 2 && skipReferral) n = (wiz.step >= 2) ? 1 : 3;
        if (n === 3 && wiz.payment.mode === 'patient') n = (wiz.step >= 3) ? 2 : 4;
        if (n === 2 && skipReferral) n = 1;   // назад с «Подтверждения» мимо обоих пропущенных шагов
        if (n < 1) n = 1;
        wiz.step = n;
        if (n === 1) { mountCatalog(); return; }   // re-renders chips/footer itself
        clear(body);
        body.appendChild(n === 2 ? buildStepReferral() : n === 3 ? buildStepCoverage() : buildConfirm());
        paintWizChips(); paintWizFooter();
    }

    function paintWizChips() {
        if (!calculator) return;
        clear(wizChipsEl);
        // WIZ_4STEPS_V1 — 4 шага; «Кто платит» затемняется при самооплате (пропускается).
        const _selfPay = wiz.payment.mode === 'patient';
        const items = [[1, 'Услуги и пациент'], [2, 'Направление'], [3, 'Кто платит'], [4, 'Подтверждение']];
        const _noReferral = !canNameVisitSource();   // DIAG_ROUTE_V1 (D8)
        for (const [n, label] of items) {
            const skipped = (n === 3 && _selfPay) || (n === 2 && _noReferral);
            const cls = 'pkw-step' + (wiz.step === n ? ' on' : (wiz.step > n && !skipped ? ' done' : ''));
            const props = { class: cls, type: 'button',
                onclick: () => { if (!skipped && n < wiz.step) wizGoto(n); } };
            if (skipped) {
                props.disabled = true; props.style = { opacity: '0.45' };   // DIAG_ROUTE_V1 (D8) — '' h() не ставил вовсе
                props.title = n === 2 ? 'Кто направил пациента, укажет регистратура' : 'Пациент платит сам — распределение не требуется';
            }
            wizChipsEl.appendChild(h('button', props,
                h('span', { class: 'n' }, (wiz.step > n && !skipped) ? Icon('Check', { size: 12 }) : String(n)), label));
        }
    }

    function paintWizFooter() {
        if (!calculator) return;
        addAnotherBtn.style.display = 'none';   // CATALOG_WIZARD_V1 — смета rail owns the step-1 CTA
        summary.style.display       = 'none';
        wizBackBtn.style.display    = wiz.step > 1 ? '' : 'none';
        wizNextBtn.style.display    = (wiz.step >= 2 && wiz.step <= 3) ? '' : 'none';   // WIZ_4STEPS_V1
        wizNextBtn.disabled         = false;
        wizCreateBtn.style.display  = wiz.step === 4 ? '' : 'none';
        wizCreateLabel.textContent  = (wiz.payment.mode === 'patient' && covHasPatient()) ? ' Создать визит и счёт' : ' Создать визит';
    }

    function wizStep2Valid() {
        if (wiz.payment.mode === 'patient') return true;
        // INSURANCE_POLICY_V1 — программ несколько и ни одна не выбрана: от ответа зависит сумма счёта.
        return !!wiz.payment.payerId
            && !policyMissing({ policies: wiz.policies || [], payerId: wiz.payment.payerId, value: wiz.payment.programId, error: wiz.policiesError });
    }
    // INSURANCE_POLICY_V1 — вид плательщика (payers.kind) словами поля «Кто платит».
    function payerCoverage(x) {
        const k = String((x && x.kind) || '').toLowerCase();
        return k === 'corporate' || k === 'b2b' ? 'corporate' : k === 'government' || k === 'state' ? 'state' : 'insurance';
    }
    /** Плательщик и программа в карте привязанного пациента. */
    function cardPayer() {
        const raw = (refs.attachedPatient && refs.attachedPatient._raw) || {};
        return { payerId: raw.payer_id ?? null, policyId: raw.payer_policy_id ?? null };
    }
    function chosenProgram() {
        const pm = wiz.payment;
        return pm.mode === 'patient' ? null : policiesOfPayer(wiz.policies, pm.payerId).find((p) => String(p.id) === String(pm.programId)) || null;
    }
    /** Сколько выставят плательщику за строку: цена − скидка пакета − скидка программы (как счёт). */
    function payerLineDue(a) {
        const gross = itemPrice(a);
        const own = a.package && a.package.price != null && a.package.full != null && !(a.service && a.service.__consult)
            && packageValidOn(a.package, localDayOf(cartVisitDateIso()))
            ? Math.max(0, Number(a.package.full) - Number(a.package.price)) : 0;
        const p = chosenProgram();
        return Math.round((gross - own - (p ? policyLineOff(policyOff(p.coverage_percent), gross, own) : 0)) * 100) / 100;
    }

    function wizDiscountPct() {
        return Math.min(100, Math.max(0, Number(wiz.payment.discountPct) || 0));
    }
    // DISCOUNT_V2 (решение владельца 2026-11-07, п. 4) — ОДНА СКИДКА НА ВЫБОР: группа,
    // промокод, вручную или без скидки. Не выбрано явно — как было: промокод, если
    // применён; своя скидка, если введена; иначе скидка группы (или без скидки).
    function calcGroup() { return wiz.categoryPct == null ? null : groupOf(wiz.categoryName || '', wiz.categoryPct, wiz.categoryRates); }   // DISCOUNT_RATES_V1 — со ставками (пациент снят — группы нет)
    // DISCOUNT_V2 (ревью S1 L-3) — группа пациента не прочиталась (wiz.categoryFailed): «Без скидки»
    // по умолчанию — не выбор человека, и в счёт не уходит (null): пол группы кладёт сервер, как в 3.21.
    function calcChoice() {
        if (wiz.payment.discountChoice) return wiz.payment.discountChoice;
        const promo = wizPromo();
        const group = calcGroup();
        return fallbackChoiceKey({ promoId: promo ? promo.id : null, manualPct: wizDiscountPct(), groupPct: wiz.categoryPct, groupHasRates: !!(group && group.rates), groupKnown: !wiz.categoryFailed });
    }
    /** Аргументы pickerDiscount по выбору: одна скидка — без сложения. */
    function calcDiscountArgs() {
        const key = calcChoice();
        return {
            pct: key === 'manual' ? wizDiscountPct() : 0,
            promo: String(key).startsWith('promo:') ? wizPromo() : null,
            categoryPct: choiceFloorPct(key, calcGroup()),
            group: calcGroup(), choice: key,   // DISCOUNT_RATES_V1 — ставки группы / промокода
        };
    }
    function wizDiscounted(n) {
        return Math.round(Number(n || 0) * (1 - wizDiscountPct() / 100));
    }
    // RPC_PORT_V1 (ревью M2) — смета считает ТЕМ ЖЕ pickerDiscount и по ТЕМ ЖЕ
    // строкам, что уходят в счёт (billLineOf ниже): строки пациента; строка
    // пакета со скидкой, действующего в её день, несёт свою скидку, а
    // лояльность и выбранная скидка ложатся только на остальные.
    // Ревью M2 — день визита, по которому и смета, и запись строки (wizSave)
    // проверяют срок пакета: самая ранняя строка с врачом и временем, иначе
    // время окна, иначе сегодня 09:00 — ровно так визит и заводится.
    function cartVisitDateIso() {
        const fallback = new Date(); fallback.setHours(9, 0, 0, 0);
        // SERVICES_PACKAGES_V1 (ревью шага 6, C2 и повторная проверка) — окно на
        // СУЩЕСТВУЮЩЕМ визите (attachMode: окно визита, кабинет врача): все строки
        // ложатся в этот визит, и дверь /api/db ставит цену пакета, а счёт её
        // выставляет по ДНЮ ВИЗИТА (packageDay). Ни «сегодня», ни время строки
        // здесь не годятся: дни каталога начинаются с сегодня (catDays), и
        // услуге одного врача каталог сам ставит ближайшее время — сегодня на
        // визите завтра. Смета считала пакет по этому дню: 150 000 в смете —
        // 120 000 в счёте, на повторном визите 80 000 — 120 000.
        if (attachMode) return packageDay || fallback.toISOString();
        const timed = state.added.filter(a => a.doctor && a.startISO)
            .sort((a, b) => String(a.startISO).localeCompare(String(b.startISO)));
        const head = timed[0] || state.added[0];
        return (head && head.startISO) || scheduledISO || packageDay || fallback.toISOString();
    }
    function previewBillLines() {
        const out = [];
        const day = localDayOf(cartVisitDateIso());
        state.added.forEach((a, i) => {
            if (covOf(i) !== 'patient') return;
            const isConsult = !!(a.service && a.service.__consult);
            // SERVICES_PACKAGES_V1 — строка пакета в его срок: своя скидка — до цены в пакете.
            const pkgOn = !isConsult && !!(a.package && a.package.price != null && a.package.full != null && packageValidOn(a.package, day));
            out.push({
                service_id: isConsult ? null : Number(a.service && a.service.id),
                service: isConsult ? { consultation: true } : (a.service || null),   // DISCOUNT_RATES_V1 — ставка строки
                price: itemPrice(a),
                packageOff: pkgOn ? Math.max(0, Math.round((Number(a.package.full) - Number(a.package.price)) * 100) / 100) : 0,
            });
        });
        return out;
    }
    function wizTotals() {
        const full = calcCartTotal();
        if (wiz.payment.mode !== 'patient') {
            return { full, afterDisc: full, promoOff: 0, packageOff: 0, payable: full, cards: 0, bal: 0, due: full };
        }
        const d = pickerDiscount(previewBillLines(), calcDiscountArgs());   // DISCOUNT_V2 — одна скидка по выбору
        // DEPOSIT_WALLET_V1 — баланс пациента снова тратится при записи: у
        // сервера теперь есть дверь (record_payment способом 'wallet' списывает
        // баланс в той же транзакции). Тратит только касса/админ.
        // CARD_BALANCE_V1 — карта платит своим остатком (первой), баланс — следом.
        const card = wizCard();
        const cards = (card && canSpendStoredValue()) ? Math.max(0, Math.min(cardRemaining(card), d.payable)) : 0;
        const bal = (wiz.useBalance && canSpendStoredValue())
            ? Math.max(0, Math.min(wizWalletFor(d.payable, d.payable - cards), d.payable - cards)) : 0;
        return { full, afterDisc: full - d.loyalty, promoOff: d.promoOff, packageOff: d.packageOff, categoryOff: d.categoryOff,
            payable: d.payable, cards, bal, due: Math.max(0, d.payable - cards - bal) };
    }

    // CATALOG_WIZARD_V3 — promo / gift-card / certificate redemption.
    // RPC_PORT_V1 — офлайн у скидки нет ни остатка, ни счётчика использований
    // (patient_discounts, миграции 012/129): любая строка — промокод, карта или
    // сертификат — это ОДНА скидка по правилу discount-rules.js, как в мастере
    // записи. Облачное деление на «промокод» и «карты с балансом» отбрасывало
    // каждую офлайн-скидку в «карты», а их списание звало несуществующие
    // функции Postgres — скидка в счёт не попадала.
    const KIND_RU3 = { promo: 'Промокод', promo_code: 'Промокод', gift_card: 'Карта', certificate: 'Сертификат' };
    // CARD_BALANCE_V1 — промокод (скидка) и карта (оплата остатком) — разные вещи:
    // по одному каждого.
    function wizPromo() { return (wiz.applied || []).find((x) => !isStoredValueCard(x)) || null; }
    function wizCard() { return (wiz.applied || []).find((x) => isStoredValueCard(x)) || null; }
    // Категория привязанного пациента — для скидок «только для группы».
    function wizPatientCategoryId() {
        const p = refs.attachedPatient;
        const raw = p && (p.category_id != null ? p.category_id : (p._raw && p._raw.category_id));
        return raw == null || raw === '' ? null : Number(raw);
    }
    async function wizApplyCode(code) {
        // CLOUD_LEFTOVER_COLUMNS_V1 — колонки `code` у скидки офлайн нет: скидки
        // здесь ИМЕНОВАННЫЕ («Пенсионер», «Сотрудник»). Отбор по несуществующей
        // колонке отвергал запрос целиком, и на любое слово в поле выпадало
        // «Скидки недоступны». Ищем по названию, без учёта регистра; список
        // скидок — десятки строк, отбирать его на стороне базы незачем.
        const { data, error } = await supabase.from('patient_discounts')
            .select('*').eq('active', true);
        if (error) { toast(trf('Скидки недоступны: {msg}', { msg: error.message }), 'fail'); return; }
        const want = code.trim().toLowerCase();
        const row = (data || []).find(d => String(d.name || '').trim().toLowerCase() === want);
        if (!row) { toast('Код не найден.', 'fail'); return; }
        if (!row.active) { toast('Код деактивирован.', 'fail'); return; }
        // DISCOUNT_RULES_V1 — срок, группа пациента, услуги: одно правило с
        // мастером записи (discount-rules.js).
        const why = discountBlockReason(row, { today: localYmd(), categoryId: wizPatientCategoryId(), serviceIds: state.added.map((a) => Number(a.service && a.service.id)) });
        if (why === 'not_yet') { toast('Код ещё не действует.', 'fail'); return; }
        if (why === 'expired') { toast('Срок действия кода истёк.', 'fail'); return; }
        if (why === 'other_group') { toast('Скидка только для другой группы пациентов.', 'fail'); return; }
        if (why === 'no_matching_service') { toast('Скидка действует на другие услуги — в смете их нет.', 'fail'); return; }
        if (why === 'exhausted') { toast('На карте не осталось денег.', 'fail'); return; }   // CARD_BALANCE_V1
        // RPC_PORT_V1 (ревью M1) — здесь стояли облачные проверки: valid_to,
        // patient_id, max_uses/used_count, min_purchase — колонок, которых у
        // офлайн-скидки нет, — и повторная проверка valid_from по дню UTC,
        // которая до 05:00 по Ташкенту отказывала скидке, начинающейся
        // «сегодня». Срок, группу и услуги проверяет discountBlockReason выше —
        // по местному дню, как мастер записи.
        if ((wiz.applied || []).some(x => x.id === row.id)) { toast('Код уже применён.', 'info'); return; }
        if (isStoredValueCard(row)) {
            // CARD_BALANCE_V1 — одна карта на запись; спишет касса/админ.
            if (wizCard()) { toast('Можно применить только одну карту.', 'fail'); return; }
        } else if (wizPromo()) { toast('Можно применить только один промокод.', 'fail'); return; }   // RPC_PORT_V1 — одна скидка на счёт, как в мастере записи
        wiz.applied.push(row);
        if (!isStoredValueCard(row)) { wiz.payment.discountChoice = 'promo:' + row.id; wiz.payment.discountPct = 0; }   // DISCOUNT_V2 — одна скидка
        toast(trf('{kind} применён: {code}', { kind: tr(KIND_RU3[row.kind] || 'Код'), code: row.code || row.name }));
    }

    // DEPOSIT_WALLET_V1 — баланс считает сервер (domain/wallet.js): та же цифра,
    // что в карточке пациента и в кассе, с зачисленными возвратами.
    // Четвёртая проверка денег, I1 — и долг по кэшбэку (показывается в смете).
    async function loadWizDeposit(pid) { const w = await loadPatientWallet(pid); wiz.walletDebt = w.debt; wiz.wallet = { ...w, patientId: pid }; return w.balance; }
    // CASHBACK_LIMIT_V1 — сколько из баланса можно списать на смету: кэшбэк — в пределах правила.
    function wizWallet() { return wiz.wallet || { balance: wiz.depositBalance }; }
    function wizVisits(total, due = total) { return [{ day: localDayOf(cartVisitDateIso()), total, due }]; }
    function wizWalletFor(total, due = total) { return walletAvailable(wizWallet(), wizVisits(total, due)); }

    async function ensureWizData() {
        if (wiz.payers === null) {
            const [payers, policies] = await Promise.all([
                safeSelect('payers', b => b.eq('active', true).order('name')),
                safeSelect('payer_policies', b => b.eq('active', true).order('name')),
            ]);
            wiz.payers = payers || [];
            wiz.policies = policies || [];
            wiz.policiesError = policies === null ? tr('нет ответа') : null;   // INSURANCE_POLICY_V1 — это не «программ нет»
        }
        if (wiz.depositBalance === null && refs.attachedPatient) {
            wiz.depositBalance = await loadWizDeposit(refs.attachedPatient.id);
        }
        // RPC_PORT_V1 (ревью M1) — скидка группы пациента: касса ставит её полом
        // (billing.js patientCategoryDiscount), значит и смета обязана её знать.
        if (wiz.categoryPct == null && refs.attachedPatient) {
            wiz.categoryPct = 0;
            wiz.categoryFailed = false;
            wiz.categoryRates = null;   // DISCOUNT_RATES_V1 — ставки прежнего пациента не переходят к новому
            const cid = wizPatientCategoryId();
            if (cid) {
                try {
                    const { data, error } = await supabase.from('patient_categories').select('id, name, discount_percent, active, discount_rates').eq('id', cid).maybeSingle();
                    if (error) throw error;   // DISCOUNT_V2 (ревью S1 L-3) — группа не известна
                    if (data && (data.active === 1 || data.active === true)) { wiz.categoryPct = Math.min(100, Math.max(0, Number(data.discount_percent) || 0)); wiz.categoryName = data.name || ''; wiz.categoryRates = data.discount_rates || null; }   // DISCOUNT_V2 · DISCOUNT_RATES_V1
                } catch (_) { wiz.categoryFailed = true; wiz.categoryRates = null; }
            }
        }
        if (!wiz._prefilled && refs.attachedPatient) {
            wiz._prefilled = true;
            const raw = refs.attachedPatient._raw || {};
            if (wiz.payment.discountPct === null) wiz.payment.discountPct = Number(raw.personal_discount || 0);
            if (raw.payer_id && wiz.payers.some(x => x.id === raw.payer_id)) {
                wiz.payment.payerId = raw.payer_id;
                // INSURANCE_POLICY_V1 — вид — из kind; программа и номер полиса — из карты.
                wiz.payment.coverage = payerCoverage(wiz.payers.find(x => x.id === raw.payer_id));
                wiz.payment.programId = defaultPolicyId(wiz.policies, raw.payer_id, raw.payer_policy_id);
                if (!wiz.payment.policyNumber) wiz.payment.policyNumber = raw.insurance_policy_number || '';
            }
        }
    }

    function wizPatientChip() {
        const p = refs.attachedPatient || {};
        const name = (p.fullName || [p.lastName, p.firstName].filter(Boolean).join(' ') || '—').trim();
        const sub = [p.mrn, p.phone].filter(Boolean).join(' · ') || '—';
        return h('div', { class: 'row', style: { gap: '10px', alignItems: 'center' } },
            Avatar({ initials: p.initials || initials(name), color: p.avColor || avColor(p.id || name) }),
            h('div', { style: { minWidth: 0 } },
                h('div', { style: { fontWeight: 700, fontSize: '13.5px' } }, name),
                h('div', { class: 'muted', style: { fontSize: '12.5px' } }, sub)));
    }

    // ---- SVC_REFERRAL_V1 — step 2 «Направление»: источник направления по услугам ----
    async function ensureReferralData() {
        if (wiz.referral.cats) return;
        try {
            const [c, s] = await Promise.all([
                supabase.from('referral_source_categories').select('id, name').eq('active', true).order('name'),
                // REFERRAL_CATEGORY_RATES_V1 (мигр. 120) — ссылка на справочник
                // появилась, и категория берётся ПО НЕЙ. Прежний комментарий
                // (CLOUD_LEFTOVER_COLUMNS_V1) верно описывал состояние до 109:
                // категория хранилась текстом, потому что ссылки не было.
                supabase.from('referral_sources').select('id, name, code, category_id').eq('active', true).order('name'),
            ]);
            wiz.referral.cats = c.data || [];
            wiz.referral.sources = s.data || [];
        } catch (_) { wiz.referral.cats = []; wiz.referral.sources = []; }
    }
    function buildStepReferral() {
        const root = h('div', { style: { padding: '14px 6px' } });
        root.appendChild(h('div', { class: 'empty', style: { padding: '24px' } }, 'Загрузка…'));
        (async () => { await ensureReferralData(); if (wiz.step !== 2) return; clear(root); paintStepReferral(root); })();
        return root;
    }
    function paintStepReferral(root) {
        const R = wiz.referral;
        const catOpts = (sel) => [
            h('option', { value: '', selected: !sel }, 'Сам пациент'),
            ...R.cats.map(c => h('option', { value: String(c.id), selected: String(sel) === String(c.id) }, c.name)),
        ];
        const srcOpts = (catId, sel) => {
            // Отбор ПО ССЫЛКЕ: значение <option> — id категории (строкой), а в
            // источнике лежит число, поэтому сравниваем приведёнными к строке.
            const list = R.sources.filter(s => String(s.category_id ?? '') === String(catId ?? ''));
            return [h('option', { value: '', selected: !sel }, list.length ? 'Выберите партнёра…' : 'Нет партнёров в категории'),
                    ...list.map(s => h('option', { value: s.id, selected: sel === s.id }, referralSourceLabel(s)))];
        };
        // Одно место: категория направления сразу для всех услуг
        const globalSel = h('select', { class: 'tp-input', style: { maxWidth: '340px' },
            onchange: (e) => {
                R.globalCat = e.target.value || '';
                R.globalSrc = '';
                state.added.forEach((_, i) => { R.per[i] = { catId: R.globalCat, sourceId: '' }; });
                clear(root); paintStepReferral(root);
            } }, ...catOpts(R.globalCat));
        // Партнёр сразу для всех услуг (доступен после выбора категории)
        const globalSrcSel = h('select', { class: 'tp-input', style: { maxWidth: '340px' }, disabled: R.globalCat ? null : true,
            onchange: (e) => {
                R.globalSrc = e.target.value || '';
                state.added.forEach((_, i) => { R.per[i] = { catId: R.globalCat, sourceId: R.globalSrc }; });
                clear(root); paintStepReferral(root);
            } }, ...srcOpts(R.globalCat, R.globalSrc));
        root.appendChild(h('div', { style: { marginBottom: '14px' } },
            h('div', { style: { fontWeight: '600', marginBottom: '6px' } }, 'Источник направления для всех услуг'),
            h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, globalSel, globalSrcSel),
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
                '«Сам пациент» — обращение без направившего партнёра. Ниже категорию и партнёра можно уточнить для каждой услуги отдельно.'),
        ));
        state.added.forEach((a, i) => {
            const row = R.per[i] || (R.per[i] = { catId: R.globalCat, sourceId: '' });
            const srcSel = h('select', { class: 'tp-input', style: { flex: '1 1 auto', minWidth: 0 }, disabled: row.catId ? null : true,
                onchange: (e) => { row.sourceId = e.target.value || ''; } }, ...srcOpts(row.catId, row.sourceId));
            const catSel = h('select', { class: 'tp-input', style: { flex: '0 0 220px' },
                onchange: (e) => { row.catId = e.target.value || ''; row.sourceId = ''; clear(root); paintStepReferral(root); } },
                ...catOpts(row.catId));
            root.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', padding: '9px 0', borderTop: '1px solid var(--line, #e8ecef)' } },
                h('div', { style: { flex: '1 1 38%', minWidth: 0 } },
                    h('div', { style: { fontWeight: '600', fontSize: '13.5px' } }, a.service && a.service.name || '—'),
                    a.doctor && a.doctor.full_name ? h('div', { class: 'muted', style: { fontSize: '12.5px' } }, a.doctor.full_name) : null),
                catSel, srcSel));
        });
    }

    // (WIZ_4STEPS_V1 — прежний шаг «Оплата» удалён: оплата настраивается в смете, см. buildRailPayment.)


    // ---- Coverage split helpers (COVER_SPLIT_V1) ----
    // wiz.coverage maps a state.added index -> 'payer' | 'patient'. Defaults are
    // derived from the step-2 payment mode and reset whenever that mode changes.
    function ensureCoverage() {
        const def = wiz.payment.mode === 'patient' ? 'patient' : 'payer';
        if (wiz._covMode !== wiz.payment.mode) { wiz.coverage = {}; wiz._covMode = wiz.payment.mode; }
        state.added.forEach((a, i) => {
            if (wiz.coverage[i] !== 'payer' && wiz.coverage[i] !== 'patient') wiz.coverage[i] = def;
        });
    }
    function covOf(i) {
        if (wiz.coverage[i] === 'patient' || wiz.coverage[i] === 'payer') return wiz.coverage[i];
        return wiz.payment.mode === 'patient' ? 'patient' : 'payer';
    }
    function covHasPatient() { ensureCoverage(); return state.added.some((a, i) => covOf(i) === 'patient'); }
    function covSums() {
        let payer = 0, patient = 0;
        state.added.forEach((a, i) => { const pr = itemPrice(a); if (covOf(i) === 'patient') patient += pr; else payer += payerLineDue(a); });   // INSURANCE_POLICY_V1 — плательщику — со скидкой программы
        return { payer, patient };
    }

    // ---- Step 3 — Кто платит ----
    // Per-service split: Плательщик (-> акт) vs Пациент (-> счёт/касса).
    function buildStepCoverage() {
        ensureCoverage();
        const root = h('div', null);
        const selfPay = wiz.payment.mode === 'patient';
        const payerName = ((wiz.payers || []).find(x => x.id === wiz.payment.payerId) || {}).name || 'Плательщик';
        const s = covSums();
        root.appendChild(h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '10px' } },
            wizPatientChip(),
            h('div', { class: 'muted', 'data-cov-sums': '', style: { fontSize: '12.5px' } },
                payerName + ': ', h('b', null, formatMoney(s.payer)), ' · Пациент (в кассу): ',
                h('b', { style: { color: 'var(--primary-700, #2a4a65)' } }, formatMoney(s.patient)))));
        if (selfPay) root.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '10px' } },
            'Самооплата: все услуги оплачивает пациент. Чтобы распределить на плательщика, выберите ДМС / контракт на шаге «Оплата».'));
        const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
        state.added.forEach((a, i) => {
            const price = itemPrice(a);
            const mk = (val, label) => {
                const on = covOf(i) === val;
                const disabled = selfPay && val === 'payer';
                return h('button', { type: 'button', disabled: disabled ? true : null, title: label,
                    style: { padding: '6px 12px', border: '0', cursor: disabled ? 'not-allowed' : 'pointer', font: 'inherit', fontSize: '12.5px', fontWeight: 600,
                             whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '240px',
                             background: on ? 'var(--primary-600, #355c7d)' : 'transparent',
                             color: on ? '#fff' : (disabled ? 'var(--ink-300, #aab4bc)' : 'var(--ink-700, #1f2d34)') },
                    onclick: () => { if (disabled) return; wiz.coverage[i] = val; wizGoto(3); } }, label);   // WIZ_4STEPS_V1 — repaint (Кто платит = step 3)
            };
            const seg = h('div', { style: { display: 'inline-flex', flex: '0 0 auto', maxWidth: '60%', border: '1px solid var(--ink-200, #d3d9de)', borderRadius: '8px', overflow: 'hidden' } },
                mk('payer', payerName), mk('patient', 'Пациент'));
            list.appendChild(h('div', { class: 'row', 'data-cov-row': '', style: { justifyContent: 'space-between', alignItems: 'center', gap: '12px', padding: '10px 12px', border: '1px solid var(--ink-100, #e7ebee)', borderRadius: '10px' } },
                h('div', null,
                    h('div', { style: { fontWeight: 500 } }, a.service?.name || '—'),
                    h('div', { class: 'muted', style: { fontSize: '12.5px' } }, formatMoney(price))),
                seg));
        });
        root.appendChild(list);
        return root;
    }

    // ---- Step 4 — Подтверждение ----
    function buildConfirm() {
        ensureCoverage();
        const root = h('div', null);
        const pm = wiz.payment;
        const selfPay = pm.mode === 'patient';
        const t = wizTotals();
        const payer = (wiz.payers || []).find(x => x.id === pm.payerId);
        const covRu = { insurance: 'ДМС / Страховка', corporate: 'Корпоративный (B2B)', state: 'ОМС / госпрограмма' };

        const payerIdx = [], patIdx = [];
        state.added.forEach((a, i) => { (covOf(i) === 'patient' ? patIdx : payerIdx).push(i); });

        // SVC_REFERRAL_CONFIRM_V1 — surface the step-2 referral choice on the
        // confirmation summary. Resolves each service's row (falling back to
        // the global pick) to a human label; when every service shares one
        // source it's a single summary line, otherwise per-service sub-lines.
        const refLabelOf = (i) => {
            const R = wiz.referral || {};
            const row = (R.per || {})[i] || { catId: R.globalCat || '', sourceId: R.globalSrc || '' };
            if (!row.catId && !row.sourceId) return 'Сам пациент';
            const src = (R.sources || []).find(s => s.id === row.sourceId);
            const cat = (R.cats || []).find(c => c.id === row.catId);
            if (src) return (cat ? cat.name + ' · ' : '') + src.name;
            return cat ? trf('{name} (партнёр не выбран)', { name: cat.name }) : 'Сам пациент';
        };
        const refLabels = state.added.map((_, i) => refLabelOf(i));
        const refUniform = refLabels.length > 0 && refLabels.every(l => l === refLabels[0]);

        root.appendChild(h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' } },
            wizPatientChip(),
            h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } },
                // SVC_REFERRAL_CONFIRM_V1 — prominent header chips: who referred + who pays.
                refUniform && refLabels[0] !== 'Сам пациент' ? h('div', { class: 'tag tag-info', style: { fontSize: '13.5px', fontWeight: '700', padding: '6px 12px' } },
                    'Направление: ', h('b', null, refLabels[0])) : null,
                h('div', { class: 'tag ' + (selfPay ? 'tag-ok' : 'tag-warn'), style: { fontSize: '13.5px', fontWeight: '700', padding: '6px 12px' } },
                    selfPay ? 'Пациент платит' : trf('Платит: {who}', { who: (payer && payer.name) || tr(covRu[pm.coverage] || pm.coverage) })))));

        const tableFor = (idxs, withDisc) => {
            const tb = h('tbody');
            for (const i of idxs) {
                const a = state.added[i]; const unit = itemPrice(a);
                // SERVICES_PACKAGES_V1 — строка пакета: зачёркнута цена без скидки, рядом — цена в пакете.
                const inPkg = withDisc && a.package && a.package.price != null && a.package.full != null && Number(a.package.price) < Number(a.package.full)
                    && packageValidOn(a.package, localDayOf(cartVisitDateIso()));
                tb.appendChild(h('tr', null,
                    h('td', { style: { fontWeight: 500 } }, a.service?.name || '—',
                        refUniform ? null : h('div', { class: 'muted', style: { fontSize: '12.5px', fontWeight: 400, marginTop: '2px' } }, trf('Направление: {ref}', { ref: refLabels[i] }))),   // SVC_REFERRAL_CONFIRM_V1
                    h('td', { class: 'muted' }, a.doctor ? (a.doctor.full_name || a.doctor.name || '—') : '—'),
                    h('td', { class: 'num', style: { textAlign: 'right' } },
                        inPkg
                            ? h('span', null, h('s', { class: 'muted', style: { marginRight: '6px' } }, formatMoney(unit)), formatMoney(Number(a.package.price)))
                            : withDisc && wizDiscountPct()
                            ? h('span', null, h('s', { class: 'muted', style: { marginRight: '6px' } }, formatMoney(unit)), formatMoney(wizDiscounted(unit)))
                            : formatMoney(unit)),
                ));
            }
            return h('table', { class: 'tbl', style: { width: '100%', marginBottom: '10px' } },
                h('thead', null, h('tr', null, h('th', null, 'Услуга'), h('th', null, 'Врач'), h('th', { style: { textAlign: 'right' } }, 'Цена'))), tb);
        };
        const sectionTitle = (txt) => h('div', { style: { fontWeight: 700, fontSize: '12.5px', margin: '6px 0', color: 'var(--ink-700, #1f2d34)' } }, txt);

        if (payerIdx.length) {
            // INSURANCE_POLICY_V1 — сумма — та, что выставит счёт: цена строки сметы (ярус, своя цена врача) и скидка программы.
            const sum = payerIdx.reduce((acc, i) => acc + payerLineDue(state.added[i]), 0);
            const prog = chosenProgram();
            const who = [payer ? payer.name : '—', prog ? policyLabel(prog) : '', (pm.policyNumber || '').trim()].filter(Boolean).join(' · ');
            root.appendChild(sectionTitle(trf('Плательщик (акт): {who} — {sum}', { who, sum: formatMoney(sum) })));
            root.appendChild(tableFor(payerIdx, false));
        }
        if (patIdx.length) {
            root.appendChild(sectionTitle('Пациент (счёт → касса)'));
            root.appendChild(tableFor(patIdx, selfPay));
        }

        const lines = [];
        if (scheduledISO) lines.push(trf('Время записи: {when}', { when: new Date(scheduledISO).toLocaleString('ru-RU') }));
        lines.push(trf('Направление: {ref}', { ref: refUniform ? refLabels[0] : tr('указано по каждой услуге (см. список выше).') }));   // SVC_REFERRAL_CONFIRM_V1
        if (payerIdx.length) lines.push('Покрытые услуги: счёт — плательщику, печатается акт оказанных услуг.');
        if (patIdx.length) {
            if (selfPay) {
                if (t.promoOff > 0) lines.push(trf('Промокод: −{sum}.', { sum: formatMoney(t.promoOff) }));
                if (t.cards > 0) lines.push(trf('Карты/сертификаты: −{sum}.', { sum: formatMoney(t.cards) }));
                if (t.bal > 0) lines.push(trf('Списание баланса: −{sum} (кешбэк и возвраты).', { sum: formatMoney(t.bal) }));
                lines.push(trf('Счёт на {sum} — к оплате в кассе {due}.', { sum: formatMoney(t.payable), due: formatMoney(t.due) }));
            } else {
                const patBase = patIdx.reduce((acc, i) => acc + itemPrice(state.added[i]), 0);   // INSURANCE_POLICY_V1 — цена строки сметы, не каталога
                lines.push(trf('Счёт пациенту на {sum} — к оплате в кассе.', { sum: formatMoney(patBase) }));
            }
        }
        root.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', display: 'flex', flexDirection: 'column', gap: '4px' } },
            ...lines.map(x => h('div', null, x))));
        return root;
    }

    // LIVE_AUDIT_FIX_V1 (A6) — источник направления ВИЗИТА из шага «Направление».
    // Строке услуги его не записать (колонки visit_services.referral_source_id
    // нет — значение молча выбрасывалось), а направивший — признак визита
    // (так считает и отчёт «Рефералы»). Берётся первый выбранный партнёр: общий
    // «для всех услуг» или первой услуги, у которой он указан.
    function visitReferralSourceId() {
        const R = wiz.referral || {};
        const per = R.per || {};
        for (let i = 0; i < state.added.length; i++) {
            const id = per[i] && per[i].sourceId;
            if (id) return Number(id) || null;
        }
        return R.globalSrc ? (Number(R.globalSrc) || null) : null;
    }

    // ---- save ----
    async function wizSave(btn) {
        const p = refs.attachedPatient;
        if (!p || state.added.length === 0) { toast('Добавьте услуги и привяжите пациента.', 'fail'); return; }
        if (!wizStep2Valid()) { toast(wiz.payment.payerId ? 'Выберите программу плательщика — от неё зависит сумма счёта.' : 'Выберите плательщика.', 'fail'); wizGoto(1); return; }   // WIZ_4STEPS_V1 — payer выбирается в смете (шаг 1)
        if (btn) btn.disabled = true;
        await settleTierQuotes();   // VISIT_TIER_QUOTE_SETTLE_V1 — ярус и цена строк (и счёт по ним) — по котировке дня визита
        const pm = wiz.payment;
        const isPatient = pm.mode === 'patient';
        try {
            // CATALOG_WIZARD_V2 — the visits row anchors on the EARLIEST item that has
            // a doctor+slot (a no-doctor lab item first in the cart must not produce a
            // doctorless 09:00 visit). lockedDoctor bookings occupy the slot for the sum
            // of all item durations.
            const timed = state.added.filter(a => a.doctor && a.startISO)
                .sort((a, b) => String(a.startISO).localeCompare(String(b.startISO)));
            const head = timed[0] || state.added[0];
            const visitDate = cartVisitDateIso();
            const totalDur = lockedDoctor
                ? state.added.filter(a => !a.__dateOnly).reduce((s, a) => s + (a.durationMinutes || 30), 0) || 30   // LAB_NO_DOCTOR_V1 — «на дату» времени врача не занимает
                : (head.durationMinutes || head.service.duration_minutes || 30);
            // WIZARD_ONE_ENGINE_V1 — ЗАПИСЬ ИДЁТ ЧЕРЕЗ calendar_book, НЕ ЧЕРЕЗ /api/db.
            //
            // Здесь стояла прямая вставка строки в visits — то есть мимо запрета
            // «один пациент на врача на слот», который сервер делает для календаря
            // (server/services/rpc/calendar.js). Двое регистраторов, один в
            // календаре и один в мастере, занимали одно и то же время, и ни один
            // из них об этом не узнавал: проверка была только у календаря.
            //
            // Прежний цикл ловил ограничение БАЗЫ (`visits_no_overlap`), которого в
            // локальной базе нет вовсе (миграция 099 намеренно его не заводит —
            // разбор в её шапке), поэтому не срабатывал никогда. Сдвиг на ближайшее
            // свободное сохранён, но теперь конец занятого приёма называет сервер
            // в самом отказе, а не угадывает браузер шагом «плюс длительность».
            //
            // Явно выбранное время НЕ сдвигается: регистратор выбрал 14:30 не для
            // того, чтобы молча получить 15:00. Ему показывается отказ сервера
            // (он называет врача и занятое время) и предлагается экстренная
            // запись с ОБЯЗАТЕЛЬНОЙ причиной — то же действие, что в календаре.
            const _explicit = !!(head.startISO || scheduledISO);
            // LIVE_AUDIT_FIX_V1 (A5) — хирургия без койки: отказ ДО записи, а не
            // на строке услуги, когда визит уже заведён.
            const noBed = await surgeryBedRefusal(p.id, state.added.map(a => a.service));
            if (noBed) { toast(noBed, 'fail'); if (btn && btn.isConnected) btn.disabled = false; return; }
            // DUP_STOP_V1 — та же услуга уже назначена в визите дня пациента: отказ ДО записи
            // (calendar_book найдёт или заведёт визит дня, и строки ниже легли бы в него).
            // Администратор и главный врач называют причину — она уходит в строки.
            // DUP_STOP_V1 (ревью m6) — врач строки — тот, с которым она уйдёт в базу ниже
            // (calcLineDoctorId): регистратура пишет строку сама, колл-центр — booking_lines_add.
            const pre = await precheckOrders({
                patientId: p.id, day: localDayOf(visitDate),
                lines: state.added.map((a) => (a.service.__consult
                    ? { consultation_type_id: a.service.consultation_type_id || a.service.id, doctor_id: calcLineDoctorId(a, { viaBooking: !canAddVisitLines() }) }   // тот же вид, что уйдёт в строку ниже
                    : { service_id: a.service.id, doctor_id: calcLineDoctorId(a, { viaBooking: !canAddVisitLines() }) })),
            });
            if (!pre.ok) {
                if (pre.text) toast(pre.text, 'fail');
                if (btn && btn.isConnected) btn.disabled = false;
                return;
            }
            // LAB_NO_DOCTOR_V1 (ревью L1) — каталог врача, а в смете только «на дату» (анализы,
            // процедуры): времени врача нет вовсе. Визит дня берётся или заводится без времени
            // (ensure_visit по дате) — ни «запись к другому врачу» не в тему, ни безврачебного
            // получасового визита на время щелчка.
            const dateOnlyCart = !!lockedDoctor && state.added.length > 0 && state.added.every((a) => a.__dateOnly);
            let booked;
            if (dateOnlyCart) {
                const day = localDayOf(state.added[0].dateIso || visitDate);
                const { data: ev, error: evErr } = await supabase.rpc('ensure_visit', {
                    patient_id: p.id, date: day, branch_id: (p._raw && p._raw.branch_id) || p.branch_id || null,
                    referral_source_id: canNameVisitSource() ? visitReferralSourceId() : null,
                });
                if (evErr) throw new Error(bookErrorText(evErr));
                booked = { visit: ev.visit, created: !!ev.created, emergency: false };
            } else {
                booked = await calendarBookOrAsk({
                    patient_id:       p.id,
                    branch_id:        (p._raw && p._raw.branch_id) || p.branch_id || null,
                    doctor_id:        head.__noSlot ? null : (head.doctor?.id || null),   // LAB_NO_DOCTOR_V1 — исполнитель анализа без времени: его календарь не занимаем
                    service_id:       head.service.__consult ? null : head.service.id,
                    room_id:          roomId || null,
                    start:            visitDate,
                    duration_minutes: totalDur,
                    status:           'scheduled',
                    referral_source_id: canNameVisitSource() ? visitReferralSourceId() : null,   // LIVE_AUDIT_FIX_V1 (A6) — источник направления — на визите · DIAG_ROUTE_V1 (D8) — только стойка и колл-центр
                }, { autoTime: !_explicit });
            }
            if (!booked) {   // отказались от экстренной записи — не создано НИЧЕГО
                toast(tr('Запись не сохранена — время занято.'), 'info');
                if (btn && btn.isConnected) btn.disabled = false;
                return;
            }
            const visit = booked.visit;
            // CRM_JOIN_NOT_MOVE_V1 (ревью M1) — запись пациента к этому врачу перенесена на другое
            // время (выбран не «в запись») — сказать вслух, откуда и куда.
            if (booked.moved) {
                const was = head.doctor ? calcJoin(head.doctor.id, localDayOf(visitDate)) : null;
                const wm = was ? joinMinutes(was) : null;
                toast(trf('Приём перенесён с {t0}{doc0} на {t1}', { t0: wm != null ? fmtMin(wm) : '—', doc0: '', t1: head.time || '—' }), 'info');
            }
            // ревью M5 — присоединение не удлинило запись (следующая запись / конец приёма) — сказать.
            if (booked.joined && booked.extended === false && (booked.next || booked.until)) {
                toast(joinExtensionNote({ ends: booked.ends, next: booked.next, until: booked.until }, trf), 'warn');
            }

            // CRM_CALENDAR_MIRROR_V1 (2026-09-27) — КОЛЛ-ЦЕНТР ЗАПИСЫВАЕТ С УСЛУГАМИ.
            //
            // Было (FINAL_ROLES_SYNC_FIX_V1, I1): оператор ставил только слот —
            // «Записано. Услуги добавит регистратура.», — потому что строки
            // visit_services реестр ему не вставляет. Владелец: заявка и
            // календарь — одна запись, «and the services». Теперь строки пишет
            // узкая дверь сервера booking_lines_add: только «в смете», без
            // счёта и оплаты, без хирургии, — и те же строки сами появляются в
            // заявке CRM (server/services/crm/booking-mirror.js). Счёт и оплата
            // по-прежнему у регистратуры и кассы, поэтому дальше мастера
            // оператор не идёт.
            if (!canAddVisitLines()) {
                // Консультация по виду приёма едет своей строкой (service_id NULL
                // + consultation_type_id) — её цену по ценам врача считает сервер.
                const want = state.added.filter((a) => a.service && (a.service.__consult || a.service.id));
                const lineOf = (a) => a.service.__consult
                    ? { consultation_type_id: a.service.consultation_type_id || a.service.id, doctor_id: calcLineDoctorId(a, { viaBooking: true }), scheduled_at: lineScheduledAt(a) }   // DUP_STOP_V1 (ревью m6) · LAB_NO_DOCTOR_V1
                    : { service_id: a.service.id, doctor_id: calcLineDoctorId(a, { viaBooking: true }), scheduled_at: lineScheduledAt(a) };
                const res = want.length
                    ? await supabase.rpc('booking_lines_add', { visit_id: visit.id, patient_id: p.id, lines: want.map(lineOf) })
                    : { data: { added: [] } };
                if (res.error) {
                    // Слот уже стоит — его не отменяем: запись без услуг лучше, чем
                    // потерянное время. Причину говорим словами сервера.
                    toast(trf('Записано, но услуги не добавлены: {msg}', { msg: res.error.message || res.error }), 'fail');
                } else {
                    toast(tr('Записано с услугами.'), 'ok');
                }
                const added = (res.data && res.data.added) || [];
                const rows = want.map((a) => {
                    const l = lineOf(a);
                    const vs = added.find((x) => (l.service_id != null
                        ? String(x.service_id) === String(l.service_id)
                        : String(x.consultation_type_id) === String(l.consultation_type_id))) || null;
                    return { vs, a, unitPrice: vs ? vs.unit_price : 0 };
                }).filter((r) => r.vs);
                closePicker();
                if (typeof onBooked === 'function') { try { onBooked(bookedSummary(visit, rows)); } catch (_) {} }
                return;
            }

            const vsRows = [];
            const lineErrs = [];   // DUP_STOP_V1 (ревью m7) — отказы строк словами сервера
            for (const a of state.added) {
                const unitPrice = itemPrice(a);   // RPC_PORT_V1 (ревью I2)
                const isConsult = !!a.service.__consult;
                const { data: vs, error: vsErr } = await insertRow('visit_services', withRepeatReason({   // DUP_STOP_V1 — причина обхода (сервер снимет поле)
                    visit_id:     visit.id,
                    service_id:   isConsult ? null : a.service.id,
                    consultation_type_id: isConsult ? (a.service.consultation_type_id || a.service.id) : null,
                    doctor_id:    calcLineDoctorId(a),   // DUP_STOP_V1 (ревью m6) — тот же врач, что у проверки повтора
                    quantity:     1,
                    unit_price:   unitPrice,
                    total:        unitPrice,
                    scheduled_at: lineScheduledAt(a),   // LAB_NO_DOCTOR_V1 — строка «на дату» — полночь своего дня
                    price_tier:   isConsult ? null : priceTierOf(a),   // VISIT_TIER_PRICING_V1 — the till re-prices by this word
                    // PACKAGES_V1 — скидку пакета считает счёт. Ревью I-3: пакет,
                    // не действующий в местный день визита, не ставится — сервер
                    // отказал бы строке (routes/db.js); строка идёт по обычной цене.
                    package_id:   (!isConsult && a.package && packageValidOn(a.package, localDayOf(visitDate))) ? a.package.id : null,
                }, pre.reason));
                if (vsErr) {
                    console.warn('[wizard] visit_services:', vsErr.message || vsErr);
                    // DUP_STOP_V1 (ревью m7) — отказ строки (повтор в визите — 409, любой отказ
                    // двери) не глотается: человек увидит его словами сервера.
                    lineErrs.push(trf('Услуга «{name}»: {msg}', { name: a.service.name || '—', msg: vsErr.message || String(vsErr) }));
                    continue;
                }
                vsRows.push({ vs, a, unitPrice });
                try {
                    await logPatientActivity({ patientId: p.id, visitId: visit.id, entityType: 'service',
                        entityId: a.service.id, entityLabel: a.service.name, action: 'created' });
                } catch (_) {}
            }

            // ЗДЕСЬ ТОЖЕ ЗАКРЫВАЛИСЬ СТРОКИ ЗАЯВКИ — см. закомментированный
            // разбор выше. Ночное сметание «Не пришёл» записанного пациента
            // больше не трогает и без этого: у его строки есть visit_id, и
            // crm.js такие заявки из сметания исключает.

            // CATALOG_WIZARD_V2 — a partially-recorded visit must not proceed to
            // billing: the invoice/balance math would diverge from what landed.
            if (vsRows.length !== state.added.length) {
                const why = lineErrs.length ? ' ' + lineErrs.join(' ') : '';   // DUP_STOP_V1 (ревью m7)
                // LIVE_AUDIT_FIX_V1 — не легла НИ ОДНА строка: запись, только что
                // заведённая calendar_book, пуста — убираем её, а не оставляем
                // занятый слот без услуг. DUP_STOP_V1 (ревью m7) — только ЗАВЕДЁННУЮ
                // этой записью (created): визит дня, в который запись добавляла
                // (add_to_day_visit), — не её, он остаётся.
                if (!vsRows.length) {
                    if (booked.created !== false) {
                        try { await supabase.rpc('discard_empty_visit', { visit_id: visit.id }); } catch (_) {}
                        toast(tr('Ни одна услуга не записалась — запись отменена.') + why, 'fail');
                    } else {
                        toast(tr('Не удалось добавить услуги.') + why, 'fail');
                    }
                    if (btn && btn.isConnected) btn.disabled = false;
                    return;
                }
                toast(trf('Записались не все услуги ({got} из {want}) — счёт НЕ выставлен. Откройте визит и добавьте услуги вручную.', { got: vsRows.length, want: state.added.length }) + why, 'fail');
                closePicker();
                if (typeof onBooked === 'function') { try { onBooked(bookedSummary(visit, vsRows)); } catch (_) {} }
                return;
            }
            // COVER_SPLIT_V1 — split by who pays (chosen on step 3 «Кто платит»):
            // patientRows -> invoice (cashier, existing loyalty path); payerRows -> акт + release now.
            const covAlloc = (r) => covOf(state.added.indexOf(r.a));
            const patientRows = vsRows.filter(r => covAlloc(r) === 'patient');
            const payerRows   = vsRows.filter(r => covAlloc(r) === 'payer');
            let note = '';
            let openServicesFor = null;
            if (patientRows.length && isPatient) {
                // CATALOG_WIZARD_V4 — revalidate applied codes against FRESH rows
                // (cart/loyalty may have changed since apply).
                // RPC_PORT_V1 — офлайн-скидка не имеет ни счётчика, ни остатка, поэтому
                // «захвата» (claim_promo_use / claim_patient_discount) больше нет:
                // проверяем ту же скидку тем же правилом, что смета, и считаем её
                // по строкам счёта (discountValue), как мастер записи.
                let promoRow = null;
                let cardRow = null;   // CARD_BALANCE_V1
                if (wiz.applied.length) {
                    let fresh = [];
                    try { const fr = await supabase.from('patient_discounts').select('*').in('id', wiz.applied.map(x => x.id)); fresh = fr.data || []; } catch (_) {}   // CARD_BALANCE_V1 — свежий остаток карты
                    const byId = {}; for (const r of fresh) byId[r.id] = r;
                    const ctxNow = { today: localYmd(), categoryId: wizPatientCategoryId(), serviceIds: patientRows.map(r => Number(r.a.service && r.a.service.id)) };
                    for (const ap of wiz.applied) {
                        const r = byId[ap.id];
                        if (!r || discountBlockReason(r, ctxNow)) { toast(trf('Код {code} больше недоступен — не применён.', { code: ap.code || ap.name }), 'fail'); continue; }
                        if (isStoredValueCard(r)) { if (!cardRow) cardRow = r; }
                        else if (!promoRow) promoRow = r;
                    }
                }
                // RPC_PORT_V1 (ревью C1) — СЧЁТ ВЫСТАВЛЯЕТ СЕРВЕР. Прежде здесь
                // были прямые вставки в invoices / invoice_items / payments, которые
                // реестр не пускает ни одной роли: «счёт не создан: not allowed»,
                // а касса потом выставляла счёт БЕЗ скидки.
                // SERVICES_PACKAGES_V1 — строка счёта — по ценам, записанным сервером на
                // строке (цена без скидки и в пакете): их же возьмёт счёт.
                const billLineOf = (r) => {
                    const isConsult = !!r.a.service.__consult;
                    const stamped = !isConsult && r.vs && r.vs.package_price != null && r.vs.package_full != null;
                    return {
                        visit_service_id: r.vs && r.vs.id,
                        service_id: isConsult ? null : Number(r.a.service.id),
                        service: isConsult ? { consultation: true } : r.a.service,   // DISCOUNT_RATES_V1 — ставка строки
                        price: stamped ? Number(r.vs.package_full) : Number(r.unitPrice || 0),
                        packageOff: stamped ? Math.max(0, Math.round((Number(r.vs.package_full) - Number(r.vs.package_price)) * 100) / 100) : 0,
                    };
                };
                // INVOICE_APPEND_V1 (ревью M1) — баланс или карта заплатят сразу после
                // выставления: счёт — НОВЫЙ (append: false), как в 3.20.0. В
                // дописанном счёте оплата этой сметы была бы частичной, а оплата
                // отпускает в очередь ВСЕ строки счёта — и прежние, неоплаченные.
                const spendStored = canSpendStoredValue()
                    && ((wiz.useBalance && (Number(wiz.depositBalance) || 0) > 0) || !!cardRow);
                const da = calcDiscountArgs();   // DISCOUNT_V2 — одна скидка по выбору; сервер считает по discount_choice
                const bill = await invoicePickerLines({ visitId: visit.id, lines: patientRows.map(billLineOf), pct: da.pct, promo: da.promo ? promoRow : null, categoryPct: da.categoryPct, group: da.group, append: !spendStored, choice: calcChoice() });   // group: DISCOUNT_RATES_V1
                if (bill.error || !bill.data || !bill.data.invoice) {
                    const msg = (bill.error && (bill.error.message || bill.error)) || '—';
                    console.warn('[wizard] invoice:', msg);
                    note = ' ' + trf('(счёт не создан: {msg})', { msg });
                } else {
                    const inv = bill.data.invoice;
                    const appended = isAppended(bill.data);   // INVOICE_APPEND_V1 — строки легли в уже выставленный счёт визита
                    note = appended ? ', ' + invoiceAppendNote(bill.data)
                        : inv.invoice_number ? ', ' + trf('счёт №{no}', { no: inv.invoice_number }) : ', ' + tr('счёт выставлен');
                    if (bill.promoOff > 0) note += ' · ' + trf('промокод −{sum}', { sum: formatMoney(bill.promoOff) });
                    let invTotal = Number(inv.total_amount || 0);
                    if (invTotal === 0) note += ' · полностью покрыт промокодом';
                    // DEPOSIT_WALLET_V1 — «Баланс: использовать»: сервер списывает
                    // баланс и проводит платёж 'wallet' в одной транзакции.
                    // CARD_BALANCE_V1 — и картой (остатком), первой.
                    // INVOICE_APPEND_V1 (ревью M1) — платят балансом/картой — счёт новый
                    // (append: false выше), в нём только эта смета: потолок — сумма
                    // счёта по серверу.
                    const walletCap = (wiz.useBalance && canSpendStoredValue()) ? Math.min(Number(wiz.depositBalance) || 0, invTotal) : 0;
                    const cardCap = cardRow && canSpendStoredValue() ? { id: cardRow.id, remaining: Math.min(cardRemaining(cardRow), invTotal) } : null;
                    if (cardRow && !canSpendStoredValue()) note += ' · ' + tr('картой оплатит касса');
                    if ((walletCap > 0 || cardCap) && invTotal > 0) {
                        const paidRes = await payFromStoredValue([inv], { wallet: walletCap, card: cardCap, source: wiz.wallet });   // CASHBACK_LIMIT_V1
                        if (paidRes.invoices[inv.id]) Object.assign(inv, paidRes.invoices[inv.id]);
                        if (paidRes.card > 0) note += ' · ' + trf('картой −{sum}', { sum: formatMoney(paidRes.card) });
                        if (paidRes.wallet > 0) note += ' · ' + trf('с баланса −{sum}', { sum: formatMoney(paidRes.wallet) });
                        if (paidRes.kept > 0) toast(walletKeptText(paidRes, formatMoney), 'info');   // CASHBACK_LIMIT_V1
                        for (const m of paidRes.errors) toast(trf('Баланс не списан: {msg}', { msg: m }), 'fail');
                    }
                    invTotal = Number(inv.total_amount || 0);
                    // INVOICE_APPEND_V1 (ревью M2) — номера очереди строкам ЭТОЙ сметы выдаются
                    // и тогда, когда строки легли в уже выставленный счёт: прежде их выдавала
                    // только печать дописанного счёта (receipt-print.js loadInvoiceLines), и
                    // сбой печати оставлял строки без номера. Бумага дописанного счёта берёт
                    // эти же номера с сервера (issue_queue_numbers отдаёт выданный номер).
                    // QUEUE_TICKET_V1 — allocate the queue number for every service
                    // just registered, ordered by registration time. Numbering happens
                    // on the server (issue_queue_numbers) so two registrars printing at
                    // the same instant cannot be handed the same number. One ticket per
                    // visit_service, so reprinting this invoice reuses the same numbers.
                    // QUEUE_ONE_PER_VISIT_V1 — services heading to the same destination
                    // come back sharing one number (all lab tests = one place in line);
                    // queue_key is carried through so the slip groups them correctly.
                    // Best-effort: a failure here must never block the invoice.
                    let queueBlock = [];
                    try {
                        const qIds = patientRows.map(r => r.vs && r.vs.id).filter(Boolean);
                        if (qIds.length) {
                            const { data: tickets, error: qErr } = await supabase.rpc('issue_queue_numbers', { p_ids: qIds });
                            if (qErr) {
                                console.warn('[wizard] queue numbers:', qErr.message || qErr);
                            } else {
                                const byVs = new Map((tickets || []).map(t => [t.visit_service_id, t]));
                                // QUEUE_TICKET_V3 — ONE entry per DESTINATION, not per service.
                                const byQueue = new Map();
                                for (const r of patientRows) {
                                    const t = byVs.get(r.vs && r.vs.id);
                                    if (!t) continue;
                                    const key = t.queue_key || ('n' + t.number);
                                    if (!byQueue.has(key)) {
                                        byQueue.set(key, { label: t.label || '', number: String(t.number), names: [] });
                                    }
                                    byQueue.get(key).names.push(r.a.service?.name || 'Услуга');
                                }
                                queueBlock = [...byQueue.values()].map(q => ({
                                    label:   q.label,
                                    service: q.names.length === 1 ? q.names[0] : (q.names.length + ' услуг'),   // i18n-exempt: талон очереди — печатный документ
                                    number:  q.number,
                                }));
                            }
                        }
                    } catch (e) { console.warn('[wizard] queue numbers:', e && e.message); }
                    // INVOICE_APPEND_V1 — дописанный счёт печатается ЦЕЛИКОМ, из строк
                    // сервера (receipt-print.js, как в мастере визита): бланк ниже
                    // собран из позиций ЭТОГО вызова и разошёлся бы с номером и суммой.
                    if (appended) {
                        try {
                            const r = await printInvoiceSheetById({ supabase, printableSheet, invoiceId: inv.id, title: 'Амбулаторные услуги', withPerformer: true, autoPrint: false });   // i18n-exempt: печатный счёт (бланк) — печатный документ
                            if (r && !r.ok) console.warn('[wizard] invoice print:', inv.id, r.reason);
                        } catch (e) { console.warn('[wizard] invoice print:', e); }
                    }
                    // WIZ_INVOICE_PRINT_V1 — сразу открываем печатную форму счёта для
                    // пациента (тот же printableSheet/бланк, которым печатается акт).
                    // RPC_PORT_V1 — строки бланка — ответ сервера, то есть ровно то,
                    // что выставлено.
                    if (!appended) try {
                        const invItems = (bill.data.items || []).map((it, i) => ({
                            name: it.description || 'Услуга', qty: Number(it.quantity || 1), price: Number(it.unit_price || 0), _alt: i % 2 === 1,
                        }));
                        const patName = (p.fullName || [p.lastName, p.firstName].filter(Boolean).join(' ') || '—').trim();
                        const paidNow = Number(inv.paid_amount || 0);
                        const invStatus = invTotal === 0 || paidNow >= invTotal ? 'paid' : (paidNow > 0 ? 'partial' : 'unpaid');   // V3120_FIX — код, слово ставит бланк
                        const invNo = inv.invoice_number || String(inv.id);
                        const restOff = Number(bill.data.rest_discount || 0) + Number(bill.data.rated_discount || 0);   // DISCOUNT_RATES_V1 — скидка по ставкам — это скидка, а не пакет
                        const pkgOff = Math.max(0, Number(inv.discount_amount || 0) - restOff);
                        /* i18n-exempt-start: печатный счёт (бланк) — печатные документы намеренно русские */
                        // PRINT_AUTO_V1 — счёт открывается сам после сохранения: только показ, печать — кнопкой окна.
                        printableSheet({ type: 'invoice', idLine: invNo, autoPrint: false, data: {
                            title: 'Амбулаторные услуги',
                            docNo: invNo,
                            issueDate: new Date().toLocaleDateString('ru-RU'),   // V3120_FIX — «Дата» ставит бланк
                            status: invStatus,
                            patient: [
                                ['ФИО', patName],
                                ['Карта №', p.mrn || (p._raw && p._raw.mrn) || '—'],
                                ['Телефон', p.phone || '—'],
                            ],
                            billing: [
                                ['Дата', new Date().toLocaleDateString('ru-RU')],
                                ['Оплата', 'Самооплата — касса'],
                                ...(restOff > 0 ? [['Скидка', (wizDiscountPct() ? wizDiscountPct() + '% · ' : '') + '−' + formatMoney(restOff)]] : []),
                                ...(pkgOff > 0 ? [['Скидка пакета', '−' + formatMoney(pkgOff)]] : []),
                                ...(promoRow ? [['Промокод', promoRow.name || '']] : []),
                            ],
                            items: invItems,
                            queue: queueBlock,   // QUEUE_TICKET_V1
                            subtotal: Number(inv.subtotal || 0), total: invTotal, paid: paidNow,
                        } });
                    } catch (e) { console.warn('[wizard] invoice print:', e); }
                }
            }
            if (payerRows.length) {
                // ACT_PRINT_V1 — покрытые услуги: счёт — плательщику, пациент идёт к врачу сразу, и
                // печатается акт оказанных услуг — его подписывают после приёма и сверяют с плательщиком.
                const ids = payerRows.map(r => r.vs && r.vs.id).filter(Boolean);
                let pay = null;
                if (ids.length) {
                    // V3120_FINAL (G1) — в очередь их ставит СЕРВЕР, выставляя счёт
                    // плательщику (create_invoice_for_visit с payer_id). Прежняя запись
                    // 'queued' отсюда шла ДО счёта — дверь /api/db её теперь отвергает
                    // (неоплаченная строка в работу не уходит), и она была лишней.
                    // LIVE_AUDIT_FIX_V1 — покрытие фиксирует СЕРВЕР: строки уходят в
                    // счёт контрагента (payer_id) и больше не могут попасть в счёт
                    // пациента. Флага payer_covered в офлайн-базе нет — его запись
                    // молча выбрасывалась.
                    pay = await invoicePayerLines({ visitId: visit.id, ids, payerId: pm.payerId, policyId: chosenProgram() ? chosenProgram().id : null });
                    if (pay.error) {
                        toast(trf('Счёт плательщику не выставлен: {msg}', { msg: pay.error.message || pay.error }), 'fail');
                    } else if (canSavePatientPayer()) {
                        // INSURANCE_POLICY_V1 — плательщик, программа и номер полиса — в карту, как у мастера визита.
                        const { error: cErr } = await supabase.from('patients').update(payerCardPatch({ payerId: pm.payerId, policyId: pm.programId,
                            policyNo: pm.policyNumber, cardPayerId: cardPayer().payerId, cardPolicyId: cardPayer().policyId })).eq('id', p.id).select().single();
                        if (cErr) toast(trf('Плательщик в карте пациента не сохранён: {msg}', { msg: cErr.message || cErr }), 'fail');
                    }
                }
                // INSURANCE_POLICY_V1 — акт — по выставленному счёту (номер, строки и скидка — серверные),
                // той же сборкой, что мастер визита и касса. Счёт не выставлен — печатать нечего.
                if (pay && pay.data && pay.data.invoice) try {
                    const payer = (wiz.payers || []).find(x => x.id === pm.payerId) || null;
                    const prog = chosenProgram();
                    const fullName = [p.last_name, p.first_name, p.middle_name].filter(Boolean).join(' ').trim()
                        || p.full_name || p.fullName || p.name || '—';
                    await printInvoiceAct({ supabase, printableSheet: (o) => printableSheet({ ...o, autoPrint: false }),   // PRINT_AUTO_V1 — только показ
                        invoice: pay.data.invoice, items: pay.data.items || [], payer,
                        patient: { full_name: fullName, mrn: p.mrn || (p._raw && p._raw.mrn) || '—' },
                        visitDay: localDayOf(visit.visit_date || visitDate), policyNo: pm.policyNumber,
                        policy: prog ? { name: prog.name, percent: prog.coverage_percent } : null });
                } catch (e) { console.warn('[wizard] act print:', e); }
                if (pay && pay.data && pay.data.invoice) note += ' · акт оказанных услуг';
            }
            if (patientRows.length && !isPatient) {
                // Payer/mixed visit: patient-paid services are NOT auto-invoiced here —
                // the registrar finishes them on the visit's Services tab («Сформировать счёт»).
                note += ' · услуги пациента — счёт во вкладке «Услуги»';
                openServicesFor = visit;
            }
            /* i18n-exempt-end */
            toast(tr('Визит создан') + note);
            closePicker();
            // DOCTOR_ROUTE_V1 — the caller learns WHAT landed (visit + lines in the
            // picked order), so the doctor's cabinet can print the route sheet.
            // Older callers take no argument and are unaffected.
            if (typeof onBooked === 'function') { try { onBooked(bookedSummary(visit, vsRows)); } catch (_) {} }
            if (openServicesFor) {
                // Open the visit on its Services tab so the registrar can generate the
                // invoice for the patient-paid services. Dynamic import avoids the
                // visit-modal <-> service-picker static import cycle.
                try {
                    const mod = await import('./visit-modal.js?v=pa3');   // REFBILL_REVIEW_V1 — штамп: «Сформировать счёт» только денежным ролям
                    mod.openVisitModal({ visit: openServicesFor, patient: (p._raw || p), onChange: (typeof onBooked === 'function' ? onBooked : undefined) });
                } catch (e) { console.warn('[wizard] open Services tab:', e); }
            }
        } catch (e) {
            toast(trf('Не удалось создать визит: {msg}', { msg: e.message || e }), 'fail');
            if (btn && btn.isConnected) btn.disabled = false;
        }
    }

    document.body.appendChild(overlay);

    function onKey(e) {
        if (e.key !== 'Escape') return;
        // Каталога на экране уже нет — значит и нажатие не наше. Снимает
        // слушателя closePicker, и это главная защита; но обработчик, который
        // пережил своё окно, отвечал бы вопросом «Закрыть мастер записи?» в
        // совсем другом экране, а «Отмена» возвращала бы его на каждое
        // следующее нажатие. Цена проверки — одно сравнение.
        if (overlay.isConnected === false) return;
        // QUICK_PATIENT_V1 — поверх каталога стоит чужое окно (привязка 150,
        // заведение пациента 155, страж дубликатов 160): Escape закрывает ЕГО,
        // а каталог со сметой обязан остаться. См. coveredByHigherModal.
        if (coveredByHigherModal(overlay)) return;
        if (!confirmLeaveCatalog()) return;
        closePicker();
    }
    document.addEventListener('keydown', onKey);
}

function rowEl(label, meta, on, onClick, opts = {}) {
    const { disabled = false, badge = null } = opts;
    const attrs = { class: 'sched-col-row' + (on ? ' on' : ''), type: 'button' };
    if (disabled) {
        attrs.disabled = true;
        attrs.style = { opacity: '0.55', cursor: 'not-allowed' };
        attrs.title = badge || 'Already added';
    } else {
        attrs.onclick = onClick;
    }
    return h('button', attrs,
        h('span', { class: 'radio-dot' }),
        h('span', { class: 'row-label' }, label || '—'),
        meta && h('span', { class: 'row-meta' }, meta),
        badge && h('span', { style: {
            marginLeft: '6px', fontSize: '12.5px', fontWeight: 700,
            color: 'var(--ok-700)', background: 'var(--ok-50)',
            padding: '2px 7px', borderRadius: '999px',
            textTransform: 'uppercase', letterSpacing: '0.04em',
        } }, badge),
    );
}
function emptyHint(title, sub) {
    return h('div', { class: 'sched-empty' },
        h('b', null, title),
        sub && h('div', null, sub),
    );
}
function formatMoney(n) {
    const v = Number(n || 0);
    if (!Number.isFinite(v)) return '—';
    return v.toLocaleString('ru-RU', { maximumFractionDigits: 0 }) + ' ' + tr('сум');
}

// ---------------------------------------------------------------------------
// Schedule helpers (pure)
// ---------------------------------------------------------------------------
const SCHED_GRID_START  = 8;     // visible window start hour
const SCHED_GRID_END    = 20;    // visible window end hour
const SCHED_HOUR_W      = 76;    // px per hour on the timeline
// SLOT_PACK_V1 — SCHED_SNAP (шаг 15) убран: свободные начала — вплотную, их называет сервер.
const SCHED_WINDOW_DAYS = 14;    // how far ahead auto-pick / nav may reach

function fmtMin(min) {
    const hh = Math.floor(min / 60), mm = min % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
function schedDateToIso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function schedTodayIso() { return schedDateToIso(new Date()); }
function schedIsoToDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
}
function schedAddDays(iso, n) {
    const d = schedIsoToDate(iso);
    d.setDate(d.getDate() + n);
    return schedDateToIso(d);
}
function schedDateLabel(iso) {
    if (iso === schedTodayIso()) return 'Today · ' + schedIsoToDate(iso).toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
    if (iso === schedAddDays(schedTodayIso(), 1)) return 'Tomorrow · ' + schedIsoToDate(iso).toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
    return schedIsoToDate(iso).toLocaleDateString(undefined, { weekday: 'short', day: '2-digit', month: 'short' });
}
// ═══════════════════════════════════════════════════════════════════════════
// WIZARD_ONE_ENGINE_V1 — «когда врач свободен» и «записать» спрашивают сервер
// ═══════════════════════════════════════════════════════════════════════════
//
// Здесь стояли ДВЕ собственные реализации расписания — catWorkRange/freeStarts
// для сметы и workingRangeFor/nearestSlotInDay для полосы времени, — а третья
// жила в мастере визита (visit-wizard.js: dayWindow/slotsForDay/loadBusy).
// Четвёртая была в календаре. Четыре ответа на один вопрос расходились не в
// мелочах: форма графика ({on} против {enabled}) — мастер не видел графика
// врача, заведённого карточкой сотрудника, и предлагал 09:00–18:00 всем
// подряд; обед не вычитал никто; окно по умолчанию отличалось на два часа.
//
// Теперь реализация ОДНА и она на сервере (server/services/rpc/slot-engine.js):
//   calendar_slots   — окно дня, свободные начала и занятость врача;
//   calendar_windows — рабочие окна пачкой (их спрашивает календарь);
//   calendar_book    — записать / перенести, с запретом двойной записи.
// Экран не знает про графики, обед и часы клиники ничего — он спрашивает.
//
// Кэш держится на модуле, а не в состоянии экрана: мастер визита и подбор
// услуг открываются один поверх другого и обязаны видеть одни и те же окна.

// SLOT_PACK_V1 (3.23.0) — ШАГА СЕТКИ БОЛЬШЕ НЕТ. Здесь стоял SLOT_STEP_MIN = 30
// (мастер визита, карточка CRM, калькулятор), полоса расписания слала 15,
// «Повторный визит» — 20: каждое окно предлагало свою сетку, и минута, в
// которую кончается запись, не предлагалась никогда (после 10:10–10:40 —
// 11:00). Теперь calendar_slots зовётся БЕЗ step_minutes и отдаёт начала
// вплотную: конец записи, дальше шагом длительности услуги
// (public/js/shared/slot-pack.js). Сетку с явным шагом просит только
// партнёрский API (crm-api-booking.js, 15 — опубликованный договор).
//
// Ключ кэша — с пациентом, чей приём вычтен из занятости (EXCLUDE_OWN_VISIT_V1):
// мастер и карточка вычитают свой приём пациента, калькулятор и «Повторный
// визит» — нет, и один день одного врача у них РАЗНЫЙ. Прежде их разводил шаг
// (30 против 20 и 15); без шага разводит пациент.
const _slotDays = new Map();              // 'doc|day|dur|пациент' -> ответ calendar_slots
const _slotKey = (docId, dayIso, dur, opts = {}) =>
    `${docId}|${dayIso}|${dur}|${opts.excludeVisitId ? 'v' + opts.excludeVisitId : (opts.patientId || '')}`;

export function hhmmToMin(s) {
    const [hh, mm] = String(s || '00:00').split(':').map(Number);
    return (hh || 0) * 60 + (mm || 0);
}

/** Спросить сервер про один день врача. Кэшируется; null = не ответил. */
export async function loadSlotDay(doctorId, dayIso, durationMin, opts = {}) {
    const key = _slotKey(doctorId, dayIso, durationMin, opts);
    if (_slotDays.has(key)) return _slotDays.get(key);
    const args = { doctor_id: doctorId, date: dayIso, duration_minutes: durationMin };   // SLOT_PACK_V1 — без шага: вплотную
    if (opts.excludeVisitId) args.exclude_visit_id = opts.excludeVisitId;
    const first = await supabase.rpc('calendar_slots', args);
    if (first.error) { _slotDays.set(key, null); return null; }
    let data = first.data;
    // EXCLUDE_OWN_VISIT_V1 — у пациента в этот день уже может быть свой приём;
    // он не должен закрывать ему же время. Какой именно — говорит сам сервер
    // (в занятости есть patient_id), и вторым вызовом он же его и вычитает.
    if (opts.patientId && !opts.excludeVisitId) {
        const own = (data.busy || []).find(b => b.patient_id === opts.patientId);
        if (own) {
            const second = await supabase.rpc('calendar_slots', { ...args, exclude_visit_id: own.visit_id });
            if (!second.error) data = second.data;
        }
    }
    _slotDays.set(key, data);
    return data;
}

/** То же, но синхронно из кэша — для отрисовки. null = ещё не спрашивали. opts — те же, что у loadSlotDay. */
export function slotDayCached(doctorId, dayIso, durationMin, opts = {}) {
    return _slotDays.get(_slotKey(doctorId, dayIso, durationMin, opts)) || null;
}

/**
 * Свободные начала дня в минутах от полуночи — те, что назвал сервер.
 * SLOT_PACK_EXTRA_BUSY_V1 — extraBusy: время ещё не сохранённых строк той же
 * сметы ([{from, to}] в минутах дня). Их в базе нет, и сервер о них не знает;
 * начала тогда упаковываются заново ТЕМ ЖЕ правилом, что у сервера
 * (shared/slot-pack.js), — вторая новая услуга к тому же врачу встаёт сразу
 * за первой, а не через дыру.
 */
export function freeStartMinutes(day, durationMin = null, extraBusy = []) {
    if (!extraBusy || !extraBusy.length) return ((day && day.slots) || []).map(s => hhmmToMin(s.start));
    return packedDayStarts(day, durationMin || (day && day.duration_minutes) || 30, extraBusy);
}

/**
 * SLOT_PACK_V1 — помещается ли ВЫБРАННОЕ начало в день ответа: внутри приёма и
 * ни с чем не пересекается. Не «есть ли оно в списке»: соседняя запись сдвигает
 * упакованные начала, и время, бывшее в списке, может в нём уже не стоять,
 * оставаясь свободным.
 */
export function startFitsDay(day, durationMin, startMin, extraBusy = []) {
    return dayStartFits(day, durationMin, startMin, extraBusy);
}

/** Прогреть пачку дней врача (параллельно, но не залпом на весь месяц). */
export async function primeSlotDays(doctorId, dayIsos, durationMin, opts = {}) {
    const list = [...new Set(dayIsos)];
    for (let i = 0; i < list.length; i += 8) {
        await Promise.all(list.slice(i, i + 8).map(d => loadSlotDay(doctorId, d, durationMin, opts)));
    }
}

/** Записались/перенесли — занятость изменилась, кэш больше не правда. */
export function forgetSlots() { _slotDays.clear(); }

// ─── ОТКАЗЫ calendar_book ───────────────────────────────────────────────────
// Склеенная фраза непереводима в принципе (tr() ищет строку целиком), поэтому
// сервер шлёт {code, params}, а экран переводит ШАБЛОН и подставляет значения
// ПОСЛЕ перевода. Те же два шаблона, что и у календаря (room-calendar.js).
const BOOK_ERROR_TEMPLATES = {
    slot_taken: 'Это время занято: у врача {doctor} уже есть приём {from}–{to}. Выберите другое время.',
    emergency_reason_required: 'Экстренная запись поверх занятого времени требует причины — укажите её.',
    // V3120_FIX — у пациента на этот день уже есть визит с работой (DAY_VISIT_V1).
    day_visit_busy: 'У пациента на этот день уже есть визит ({start}, врач {doctor}), и по нему уже идёт работа. Второй визит на день не заводится — добавьте услугу в этот визит.',
    // REPEAT_VISIT_V1 (поправка 2) — визит дня — пустая запись к другому врачу: работы нет.
    day_visit_other_doctor: 'У пациента в этот день уже есть запись к {doctor} в {start}. Перенесите её или выберите другой день.',
    // REPEAT_VISIT_V1 — повторный визит кабинета: день занят — только отказ, без «добавить в этот визит».
    revisit_day_taken: 'У пациента в этот день уже есть приём в {start} у {doctor} — выберите другой день или время.',
    // CRM_JOIN_NOT_MOVE_V1 (ревью M4) — присоединяли к записи, которую тем временем отменили или перенесли.
    join_target_gone: 'Запись изменилась, пока окно было открыто — выберите время ещё раз.',
};
export function bookErrorText(error) {
    const tpl = error && error.code ? BOOK_ERROR_TEMPLATES[error.code] : null;
    if (tpl) return trf(tpl, (error && error.params) || {});
    return (error && error.message) ? tr(error.message) : tr('Не удалось сохранить запись.');
}
// BOOKING_DAY_JOIN_V1 — ошибка записи со словами сервера и его кодом/параметрами
// (как у setVisitStatus в visit-booking.js): вызывающий решает по коду, а не по тексту.
function bookError(error) {
    const e = new Error(bookErrorText(error));
    if (error && error.code) e.code = error.code;
    if (error && error.params) e.params = error.params;
    return e;
}

/**
 * ЭКСТРЕННАЯ ЗАПИСЬ — ОТДЕЛЬНОЕ ДЕЙСТВИЕ С ПРИЧИНОЙ, а не галочка, снимающая
 * проверку. Причина уходит в саму запись (visits.notes) и уезжает вместе с ней
 * филиалам. Диалог тот же, что в календаре: отказ сервера дословно, поле
 * причины, и кнопка, которая без причины не срабатывает.
 * Возвращает Promise<string|null>: текст причины или null («передумали»).
 */
export function askEmergencyReason(conflictText) {
    return new Promise((resolve) => {
        const overlay = h('div', { class: 'modal', style: { zIndex: '190' } });
        let done = false;
        const finish = (v) => { if (done) return; done = true; overlay.remove(); document.removeEventListener('keydown', onEsc); resolve(v); };
        const onEsc = (e) => { if (e.key === 'Escape') finish(null); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: () => finish(null) }));
        const reason = h('textarea', { class: 'rcal-reason', rows: '3',
            placeholder: tr('Например: острая боль, направлен из приёмного отделения') });
        overlay.appendChild(h('div', { class: 'modal-card', style: { width: '460px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('Warning', { size: 16 }), ' ', tr('Экстренная запись')),
                h('button', { class: 'modal-close', onclick: () => finish(null) }, '×')),
            h('div', { class: 'modal-body' },
                h('div', { class: 'rcal-conflict' }, conflictText),
                h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '12px 0 6px' } },
                    tr('Запись поверх занятого времени сохраняется вместе с причиной — она останется в карточке приёма.')),
                reason),
            h('footer', { class: 'modal-foot' },
                h('span', { class: 'grow' }),
                h('button', { class: 'btn btn-outline', onclick: () => finish(null) }, tr('Отмена')),
                h('button', {
                    class: 'btn btn-primary', onclick: () => {
                        const text = (reason.value || '').trim();
                        if (text.length < 3) { toast(tr('Укажите причину экстренной записи.'), 'fail'); return; }
                        finish(text);
                    },
                }, tr('Записать экстренно')))));
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onEsc);
        reason.focus();
    });
}

/**
 * DUP_STOP_V1 (ревью m6) — ВРАЧ СТРОКИ КАЛЬКУЛЯТОРА — ОДИН для проверки повтора
 * (precheckOrders) и для записи. Регистратура пишет строку сама (insertRow) — с врачом
 * сметы; колл-центр — booking_lines_add, где у консультации без врача сметы врач — тот,
 * к чьей строке каталога она привязана (__consultDoctorId). Прежде проверка брала врача
 * строки каталога всегда, а регистратура вставляла без него: сервер решал по другому
 * ключу, чем спросил экран.
 * @param {{doctor?:{id:any}|null, service?:object}} a — строка сметы
 * @param {{viaBooking?:boolean}} [opts] — запись идёт через booking_lines_add
 */
export function calcLineDoctorId(a, { viaBooking = false } = {}) {
    const own = (a && a.doctor && a.doctor.id) || null;
    if (own || !viaBooking) return own;
    return a && a.service && a.service.__consult ? (a.service.__consultDoctorId || null) : null;
}

/**
 * ЕДИНСТВЕННЫЙ ПУТЬ ЗАПИСИ МАСТЕРОВ. Раньше мастер вставлял строку в visits
 * через /api/db — то есть мимо проверки «один пациент на врача на слот»,
 * которую сервер делает для календаря. Двое регистраторов (один в календаре,
 * другой в мастере) занимали одно время, и никто из них об этом не узнавал.
 *
 * opts.autoTime — время НЕ выбирал человек (запасное 09:00 у пациента без
 * слота). Тогда отказ не показывается: сервер назвал конец занятого приёма,
 * с него и продолжаем — ровно тот «сдвиг на ближайшее свободное», что делала
 * прежняя вставка, только конец интервала теперь называет сервер, а не
 * угадывает браузер.
 *
 * Возвращает { visit, created, emergency } либо null — «человек отказался от
 * экстренной записи»; при null не создано НИЧЕГО. Бросает на прочих ошибках.
 */
export async function calendarBookOrAsk(args, opts = {}) {
    const askReason = opts.askReason || askEmergencyReason;
    let attempt = { ...args };

    for (let i = 0; i < 24; i++) {
        const { data, error } = await supabase.rpc('calendar_book', attempt);
        if (!error) { forgetSlots(); return { ...data, emergency: !!data.emergency }; }
        // V3120_FIX — ВТОРОГО ВИЗИТА НА ДЕНЬ НЕ БЫВАЕТ (DAY_VISIT_V1). Сервер
        // отказал: у пациента сегодня уже есть визит, и по нему идёт работа.
        // Предлагаем добавить услуги в него; согласие — тот же запрос с
        // add_to_day_visit, ответом приходит сам визит дня.
        // REPEAT_VISIT_V1 (поправка 2) — пустая запись к другому врачу (day_visit_other_doctor):
        // тот же выбор, свои слова — работы по ней нет.
        if (error.code === 'day_visit_busy' || error.code === 'day_visit_other_doctor') {
            const ask = opts.askAddToDayVisit || askAddToDayVisit;
            if (!(await ask(bookErrorText(error)))) throw new Error(bookErrorText(error));
            const add = await supabase.rpc('calendar_book', { ...attempt, add_to_day_visit: true });
            if (add.error) throw new Error(bookErrorText(add.error));
            return { ...add.data, emergency: false };
        }
        // BOOKING_DAY_JOIN_V1 — отказ уходит с кодом и параметрами сервера: «Бронирование» по
        // коду revisit_day_taken предлагает «Добавить в этот визит» (booking-day.js).
        if (error.code !== 'slot_taken') throw bookError(error);

        if (opts.autoTime && error.params && error.params.to) {
            const next = _startAtSameDay(attempt.start, error.params.to);
            if (next) { attempt = { ...attempt, start: next }; continue; }
        }
        const reason = await askReason(bookErrorText(error));
        if (!reason) return null;
        const emg = await supabase.rpc('calendar_book', { ...attempt, emergency: true, emergency_reason: reason });
        if (emg.error) throw new Error(bookErrorText(emg.error));
        forgetSlots();
        return { ...emg.data, emergency: true };
    }
    throw new Error(tr('У выбранного врача нет свободного времени в этот день — выберите другое время.'));
}

/**
 * V3120_FIX — «ВИЗИТ НА ЭТОТ ДЕНЬ УЖЕ ЕСТЬ»: отказ сервера словами и выбор —
 * добавить услуги в этот визит или отменить. Promise<boolean>.
 */
export function askAddToDayVisit(text) {
    return new Promise((resolve) => {
        const overlay = h('div', { class: 'modal', style: { zIndex: '190' } });
        let done = false;
        const finish = (v) => { if (done) return; done = true; overlay.remove(); document.removeEventListener('keydown', onEsc); resolve(v); };
        const onEsc = (e) => { if (e.key === 'Escape') finish(false); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: () => finish(false) }));
        overlay.appendChild(h('div', { class: 'modal-card', style: { width: '460px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('Warning', { size: 16 }), ' ', tr('Визит на этот день уже есть')),
                h('button', { class: 'modal-close', onclick: () => finish(false) }, '×')),
            h('div', { class: 'modal-body' }, h('div', { class: 'rcal-conflict' }, text)),
            h('footer', { class: 'modal-foot' },
                h('span', { class: 'grow' }),
                h('button', { class: 'btn btn-outline', onclick: () => finish(false) }, tr('Отмена')),
                h('button', { class: 'btn btn-primary', onclick: () => finish(true) }, tr('Добавить в этот визит')))));
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onEsc);
    });
}

/** ISO начала + 'ЧЧ:ММ' конца занятого приёма → ISO того же дня в это время. */
function _startAtSameDay(startIso, hhmm) {
    const d = new Date(startIso);
    if (Number.isNaN(d.getTime())) return null;
    const [hh, mm] = String(hhmm).split(':').map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0);
    if (next.getTime() <= d.getTime()) return null;   // назад не сдвигаемся
    return next.toISOString();
}

async function safeSelect(table, q = b => b, columns = '*') {
    try {
        const { data, error } = await q(supabase.from(table).select(columns));
        if (error) { console.warn('[service-picker]', table, error.message); return null; }
        return data;
    } catch (e) { console.warn('[service-picker]', table, e.message); return null; }
}


// ═══════════════════════════════════════════════════════════════════════════
// RPC_PORT_V1 (ревью C1/M2) — СЧЁТ КАЛЬКУЛЯТОРА ВЫСТАВЛЯЕТ СЕРВЕР.
//
// Калькулятор писал invoices / invoice_items / payments напрямую через /api/db,
// а реестр не даёт этим таблицам записи с клиента ни одной роли: после каждой
// записи — «счёт не создан: not allowed». Касса выставляла счёт уже сама, БЕЗ
// скидки, и пациенту, которому назвали 900 000, выставляли 1 000 000.
//
// Теперь счёт — один вызов create_invoice_for_visit (как в мастере визита,
// visit-wizard.js), и скидка в нём считается ТЕМ ЖЕ правилом, что смета:
//   • строка пакета со скидкой несёт свою скидку — её считает сервер (бо́льшую
//     из пакета и группы пациента), клиент её не присылает;
//   • лояльность (%) и выбранная скидка (discountValue) — только по строкам без
//     пакета; скидка — после лояльности, чтобы две не легли на один сум;
//   • сервер зажимает присланное суммой строк без пакета и поднимает до
//     скидки группы пациента, если та больше.
// Смета (wizTotals) и счёт зовут одну pickerDiscount() по одному набору строк —
// показанное и выставленное не могут разойтись (ревью M2).
// ═══════════════════════════════════════════════════════════════════════════

/**
 * @param {Array<{service_id:number|null, price:number, packageOff?:number}>} lines
 *        строки, за которые платит пациент; packageOff — своя скидка строки
 *        пакета (цена без скидки − цена в пакете), пакет действует в день визита
 * @param {{pct?:number, promo?:object|null}} opts  лояльность в % и выбранная скидка
 */
// SERVICES_PACKAGES_V1 — решение владельца 1: цена пакета окончательная. Строка
// пакета со скидкой несёт только свою скидку; группа, лояльность и промокод —
// по остальным (как billing.js). Строка пакета без скидки — обычная.
export function pickerDiscount(lines, { pct = 0, promo = null, categoryPct = 0, group = null, choice = null } = {}) {
    const all = Array.isArray(lines) ? lines : [];
    const money = (l) => Math.max(0, Number(l && l.price) || 0);
    const r2 = (n) => Math.round(n * 100) / 100;   // как round2 в billing.js
    const pc = (n) => Math.min(100, Math.max(0, Number(n) || 0));
    const cat = pc(categoryPct);
    const own = (l) => Math.min(Math.max(0, Number(l && l.packageOff) || 0), money(l));
    const rest = all.filter((l) => !(own(l) > 0));
    const subtotal = all.reduce((s, l) => s + money(l), 0);
    const restSubtotal = rest.reduce((s, l) => s + money(l), 0);
    const loyalty = Math.round(restSubtotal * pc(pct) / 100);
    const k = restSubtotal > 0 ? Math.max(0, 1 - loyalty / restSubtotal) : 1;
    const promoOff = promo
        ? Math.round(discountValue(promo, rest.map((l) => ({ service_id: l.service_id, total: money(l) * k }))))
        : 0;
    // `discount` — то, что уходит в счёт (discount_amount); сервер зажимает его
    // суммой строк без пакета и поднимает до скидки группы пациента.
    let discount = Math.min(restSubtotal, loyalty + promoOff);
    let restOff = r2(Math.min(Math.max(discount, r2(restSubtotal * cat / 100)), restSubtotal));
    // DISCOUNT_RATES_V1 — у группы или промокода ставки по услугам: каждая строка — своим
    // процентом (discount-rates.js ratedOutcome — зеркало сервера). «Вручную» больше скидки
    // по ставкам — своя скидка без пола группы.
    const rated = ratedOutcome({ key: choice, group, promo, sent: discount,
        lines: rest.map((l) => ({ service: l.service || (l.service_id == null ? { consultation: true } : { id: l.service_id }), total: money(l) })) });
    if (rated && rated.rated) {
        restOff = r2(Math.min(rated.off, restSubtotal));
        if (String(choice || '').startsWith('promo:')) discount = restOff;
    } else if (rated) restOff = r2(Math.min(discount, restSubtotal));
    // SERVICES_PACKAGES_V1 — строка пакета: только своя скидка (до цены в пакете).
    const packageOff = r2(all.reduce((s, l) => s + own(l), 0));
    return {
        subtotal, restSubtotal, loyalty, promoOff: Math.max(0, discount - loyalty), discount, packageOff,
        categoryOff: r2(restOff - discount), restOff,
        payable: r2(Math.max(0, subtotal - packageOff - restOff)),
    };
}

/**
 * OWN_PRICE_REPEAT_V1 — своя цена исполнителя строки сметы по её услуге
 * (users.service_rates[].price) или null: своей нет, у строки нет врача, это
 * консультация (её цена врачебная и так). `people` — сотрудники, среди которых
 * ищется исполнитель, если в строке у него нет списка ставок (врач кабинета).
 */
export function pickerOwnPrice(a, people = []) {
    const s = (a && a.service) || {};
    if (s.__consult) return null;
    const doc = a && a.doctor;
    if (!doc || doc.id == null) return null;
    const rates = Array.isArray(doc.service_rates) ? doc.service_rates
        : (((people || []).find((u) => u && String(u.id) === String(doc.id)) || {}).service_rates || []);
    return ownPriceFromRates(rates, s.id);
}

/**
 * RPC_PORT_V1 (ревью I2) — цена строки сметы, та же, что выставит касса
 * (server/services/domain/pricing.js lineUnitPrice):
 *   • консультация — её цена уже врачебная (consultPriceFor), строка счёта —
 *     без услуги, по сохранённой цене;
 *   • своей цены у исполнителя нет — второй / повторный визит по котировке
 *     (service_price_quote) стоит цену визита по счёту, иначе каталог (до
 *     котировки);
 *   • OWN_PRICE_TIER_RATIO_V1 — своя цена исполнителя (users.service_rates[].price;
 *     null — своей нет, 0 — настоящая бесплатная): на первом визите — она сама,
 *     на втором / повторном — со скидкой яруса: своя × (цена визита по счёту ÷
 *     каталог первого визита), до 0,01.
 * Правило — shared/own-price-rule.js serviceLinePrice, одно с сервером.
 */
export function pickerLinePrice(a, people = [], { day = null } = {}) {
    const s = (a && a.service) || {};
    if (s.__consult) return Number(s.price || 0);
    // SERVICES_PACKAGES_V1 — строка пакета: цена услуги без скидки, по которой
    // считалась раскладка (сервер запишет её же — domain/package-lines.js).
    // day — день визита: вне срока пакета запись пакет на строку не ставит,
    // и строка — обычная (ярус, своя цена врача), как её выставит касса.
    if (a && a.package && a.package.full != null && a.package.price != null
        && (!day || packageValidOn(a.package, day))) return Number(a.package.full);
    const t = a && a.tier;
    const cat = s.__base_price != null ? Number(s.__base_price) : Number(s.price || 0);
    const tierPrice = t && (t.tier === 'secondary' || t.tier === 'repeat') ? Number(t.price || 0) : cat;
    return serviceLinePrice(pickerOwnPrice(a, people), tierPrice, cat);
}

/**
 * OWN_PRICE_TIER_RATIO_V1 — чип яруса строки сметы: null — ярусного визита нет
 * (первый визит, котировки нет, консультация); иначе
 * { tier, firstPrice, price, struck }: ярус, цена ПЕРВОГО визита (своя цена
 * врача, если она есть, иначе каталог), цена этой строки (pickerLinePrice) и
 * что зачеркнуть. Ревью a386a07 — зачёркнутая цена — это скидка: struck —
 * цена первого визита, только если строка ДЕШЕВЛЕ неё; равная цена (своя 0,
 * каталог первого визита 0, ярус по цене первого визита) или ярус дороже —
 * struck null, чип остаётся без зачёркнутой цены.
 */
export function pickerTierNote(a, people = []) {
    const s = (a && a.service) || {};
    if (s.__consult || !tierApplies(a && a.tier)) return null;
    const own = pickerOwnPrice(a, people);
    const cat = s.__base_price != null ? Number(s.__base_price) : Number(a.tier.base_price || 0);
    const firstPrice = own !== null ? own : cat;
    const price = pickerLinePrice(a, people);
    return { tier: a.tier.tier, firstPrice, price, struck: price < firstPrice ? firstPrice : null };
}

/**
 * Шаг счёта калькулятора: create_invoice_for_visit по строкам пациента.
 * lines — как у pickerDiscount, плюс visit_service_id. Возвращает расчёт
 * сметы и ответ сервера ({ data: { invoice, items, rest_discount }, error }).
 * INVOICE_APPEND_V1 (ревью M1) — append: false — новый счёт, а не дописывание
 * в неоплаченный счёт визита (его просят, когда сразу платят балансом/картой).
 */
export async function invoicePickerLines({ visitId, lines, pct = 0, promo = null, categoryPct = 0, group = null, append = true, choice = null }) {
    const d = pickerDiscount(lines, { pct, promo, categoryPct, group, choice });   // DISCOUNT_RATES_V1 — group, choice
    const ids = (lines || []).map((l) => Number(l.visit_service_id)).filter((n) => Number.isInteger(n) && n > 0);
    let data = null, error = null;
    try {
        const res = await supabase.rpc('create_invoice_for_visit',
            { visit_id: visitId, visit_service_ids: ids, discount_amount: d.discount, ...(append === false ? { append: false } : {}),
              ...(choice && (promo || !String(choice).startsWith('promo:')) ? choiceArgs(choice) : {}) });   // DISCOUNT_V2 — промокод не прошёл проверку — правило 3.21
        data = res.data || null;
        error = res.error || null;
    } catch (e) { error = e; }
    return { ...d, data, error };
}

/**
 * LIVE_AUDIT_FIX_V1 — строки «за счёт плательщика» (шаг «Кто платит»)
 * выставляются КОНТРАГЕНТУ: create_invoice_for_visit с payer_id, как в мастере
 * визита (COVERAGE_SPLIT_V1). Прежде калькулятор писал на строку флаг
 * `payer_covered`, которого в офлайн-базе нет: запись молча выбрасывалась, и
 * «Сформировать счёт» окна визита выставлял застрахованные услуги ПАЦИЕНТУ.
 * Теперь покрытие — это привязка строки к счёту контрагента на сервере:
 * строка с invoice_item_id в счёт пациента не попадает (сервер отказывает
 * «already invoiced»), а касса такой счёт не показывает.
 */
export async function invoicePayerLines({ visitId, ids, payerId, policyId = null }) {   // policyId: INSURANCE_POLICY_V1
    const list = (ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const payer = Number(payerId);
    if (!list.length) return { data: null, error: null };
    if (!Number.isInteger(payer) || payer <= 0) return { data: null, error: { message: tr('Плательщик не выбран.') } };
    try {
        const res = await supabase.rpc('create_invoice_for_visit',
            { visit_id: visitId, visit_service_ids: list, discount_amount: 0, payer_id: payer,
                ...(policyId ? { payer_policy_id: Number(policyId) } : {}) });
        return { data: res.data || null, error: res.error || null };
    } catch (e) { return { data: null, error: e }; }
}

