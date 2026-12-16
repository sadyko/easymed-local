// Patient card — PATIENT_CARD_DESIGN_V2 — rebuilt to the production easymed
// patient-profile design: teal cover banner («+ Новый визит»), name + «Активен»
// pill over MRN · gender · age · DOB · phone, the «Особые отметки / Последняя
// заметка» strip, a five-cell stat row (Страховка / Последний визит / Аллергии /
// Кэшбэк / Баланс счёта), underline tabs and the two-card «Деталь» layout
// (Контакты и документы + Сводка).
//
// Data flows are unchanged from PATIENT_CARD_RICH_V1: everything is re-fetched
// on reload() from the local /api (patients, visits, invoices, visit_services,
// lab_results); booking reuses openBookVisitModal (visits.js) and a visit row
// opens openVisitBillModal (visit-bill.js).
//
// Local-schema notes: КЭШБЭК and the balance come from patient_card.wallet (CASHBACK_LIMIT_V1);
// «Особые отметки» surfaces allergies + chronic conditions; «Последняя заметка»
// is patients.notes (edited via the «Отметки» modal). Production-only tabs
// (Рекомендации, Назначения, Документы, Лояльность, Чат) are not ported.

import { labSignerData, labSignerNames } from './lab-signer.js';   // PRINT_PERFORMER_V1 — подпись бланка анализов — подтвердивший
import { labDocBatches, labDocIssued } from '../../shared/lab-doc-batches.js';   // LAB_DOC_SPLIT_V1 — подтверждённые вместе — один документ; LAB_DOC_NOT_READY_V1 — «выдан?»
import { openLabPrintPick } from './lab-print-pick.js';   // LAB_PRINT_PICK_V1 — «Печать…» с выбором документов
import { matrixGroupPart } from '../../shared/lab-matrix.js';   // LAB_MATRIX_PANEL_V1 — таблица посева на бланке; TG_LAB_MATRIX_V1 — общая часть группы
import { labShownValue, labRoundOn } from '../../shared/lab-round.js';   // LAB_ROUND_V1 (ревью S3, L-3) — значение прибора по настройке клиники
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, Tag, StatusTag, fmtDate, fmtDateTime, field, Avatar, avColor, initials } from '../ui.js';
import { payerPolicyField } from './payer-policy-field.js';   // INSURANCE_POLICY_V1 — «Программа» в окне «Страховка»
import { defaultPolicyId, NO_POLICY } from '../../shared/payer-policy-rule.js';
import { walletEvents, cashbackEvents, cashbackLimitText } from '../wallet-history.js';   // CASHBACK_LIMIT_V1
import { tr, trf } from '../i18n.js';   // I18N_COVERAGE_V1 — перевод СНАЧАЛА, подстановка ПОТОМ
import { labFlagCell, labPosCell, fmtDMY, labSexRu, labRefLines, labRefText, matchResultsToAnalytes, labAccession, labIssueDates, labMaxDate,
         namedRangeCell, ageYears } from './lab-doc.js?v=labshared1';
import { analyteIndex, resolveAnalyte, analytesForService } from './lab-analyte-index.js?v=labshared1';   // LAB_BLANK_DESIGNED_V1
import { originTag } from '../record-origin.js';   // BRANCH_ORIGIN_V1 — откуда запись
import { externalLabTag } from '../external-lab.js';   // EXTERNAL_LAB_V1 — подпись у результата
import { openVisitWizard, canAddVisitLines } from './visit-wizard.js?v=ownrep4';   // LIVE_AUDIT_FIX_V1 — canAddVisitLines · REFERRAL_BILL_V1 — штамп кэша · REFBILL_REVIEW_V1
import { printInvoiceCheck, printInvoiceSheetById } from './receipt-print.js?v=rp1';   // REPRINT_SERVICE_CHECK_V1 · PATIENT_INVOICE_PRINT_V1
import { printableSheet as _printSheet } from './doc-settings.js?v=noqr1';   // VISIT_WIZARD_LOCAL_V1 — full-screen «Добавить услугу к визиту»
import { openVisitBillModal } from './visit-bill.js?v=ownrep3';   // REFBILL_REVIEW_V1 — штамп: «Выставить счёт» только денежным ролям
import { openAdmissionOrderModal } from './admission-modal.js?v=inp2';   // ADMISSION_ORDER_V1 — «Госпитализация» с карты пациента
import { caseFilePrintHtml } from './case-docs.js?v=cw1';   // PATIENT_HISTORY_TAB_V1 — печать подшитой истории тем же бланком
import { IN_BED_STATUSES, admissionStatusLabel } from '../../shared/admission-status.js';   // PATIENT_HISTORY_TAB_V1
import { notesDocData, docDayText, lastSignedEntry } from '../../shared/cabinet-doc.js';   // DOC_RICH_FORMAT_V1 (ревью T1) — лист приёма из подписанной записи · PRINT_VISIT_DATE_V1 (ревью m6) — день документа · PASTE_SOURCES_V1 — подписанная запись строки одним правилом
import { docHistoryButton } from './doc-history.js';   // DOC_HISTORY_V1 — «История изменений» документа приёма из списка документов
import { moneyDisplay } from '../../shared/money-input.js?v=mi2';   // DEBT_FLOW_V1 — сумма долга у имени
import { todayIso } from '../../shared/month-grid.js?v=mg1';   // DATE_LIMITS_V1 — местный день, а не UTC
import { outcomeTitle } from './discharge.js';   // PATIENT_HISTORY_TAB_V1 — исход словами
import { BRANCH_BUCKET, uploadFile, signedUrl } from '../storage.js?v=aurora20b';   // PATIENT_DOCS_TAB_V1 — same URL as service-workspace (one instance)
// PATIENT_FILE_ATTACH_V1 — пределы и список допустимых форматов ОДНИ на
// браузер и сервер (public/js/shared/). Здесь они нужны, чтобы отказ пришёл
// СРАЗУ: 40-мегабайтную фотографию с телефона незачем сначала заливать по
// клинической сети, чтобы потом узнать, что её не приняли. `removeFile` из
// импорта убран намеренно — документ пациента теперь отзывается, а не
// удаляется, и файл с диска не стирается (см. кнопку «Отозвать» ниже).
import { patientFileRefusal } from '../../shared/patient-file-limits.js?v=pfa1';
import { printableSheet } from './doc-settings.js?v=noqr1';
import { doctorPoolFor, performerCandidates, ROUTE_SELECT } from './doctor-pool.js?v=dp1';   // DIAG_ROUTE_V1 (3.22.0, ревью L-6) — пул «Сменить врача», как у записи   // PATIENT_DOCS_CLINICAL_V1 — заключения/результаты открываются брендированным бланком
// PATIENT_EDIT_REG_V1 — редактирование карты в стиле формы регистрации: те же
// контролы (флаг-телефон, чипы пола, email с иконкой). Тот же ?v=, что в
// admin.js → один экземпляр модуля; цикл registration↔patient-card безопасен,
// т.к. обе стороны используют только hoisted-функции во время выполнения.
import { radioChips, phoneInput, mailInput } from './registration.js?v=aug17f';
// PATIENT_TAB_ACCESS_V1 — вкладки карты выдаются по отдельности (просмотр /
// изменение / удаление). ЗДЕСЬ ТОЛЬКО ОФОРМЛЕНИЕ отказа: настоящий отказ выдаёт
// сервер (server/services/rpc/patient-card.js), и `tabAccess` ниже — это его
// ответ, а не мнение браузера. Спрятанная вкладка защитой не является.
import { currentRoleLabel, hasActorRole, canOrderAdmission, isRouteAllowed } from '../permissions.js';   // V3120_FIX — canOrderAdmission, isRouteAllowed
import { referralSourceLabel } from '../../shared/referral-label.js?v=rl1';   // SVC_REFERRER_COLUMN_V1 — подпись направившего как во всех экранах регистратора

// LIVE_AUDIT_FIX_V1 (C6) — зеркало REMOVE_SERVICE_ROLES (server/services/rpc/
// billing.js): «Заменить услугу» и «Убрать» исполняет сервер только
// регистратуре и администратору. Врач, медсестра и лаборатория с вкладкой
// «Услуги» на изменение видели кнопки и получали английский отказ.
export const UNPAID_SERVICE_ROLES = ['admin', 'registrar'];
const UNPAID_SERVICE_REFUSAL = 'Заменять и убирать услуги может регистратура или администратор.';
// Отказ сервера по роли — русскими словами (billing.js отвечает по-английски).
export function unpaidServiceErrorText(error) {
    const msg = (error && error.message) || String(error || '');
    if ((error && (error.status === 403 || error.code === 'forbidden')) || /not allowed/i.test(msg)) return tr(UNPAID_SERVICE_REFUSAL);
    return msg;
}

// Compatibility stubs. Older modules still import these names FROM patient-card
// (registration.js -> openCreateVisitModal, service-workspace.js -> openVitalsDialog).
// An ESM import of a missing name is a FATAL module-load error that blanks the
// whole app, so these inert no-ops keep those imports resolving.
/**
 * DIAG_ROUTE_V1 (3.22.0, ревью L-6) — КОГО ПРЕДЛАГАТЬ В «СМЕНИТЬ ВРАЧА» КАРТЫ ПАЦИЕНТА.
 * Пул был users.role = 'doctor' и только отмеченные услуге в «Услугах и ставках», без
 * запасного: главного врача, администратора-врача и медсестру выбрать было нельзя, а
 * услуге кабинета без отметок отвечало «не назначен ни один врач» — это и есть дверь,
 * которой клиника чинит строки без исполнителя. Теперь — правило записи (doctor-pool.js):
 * кандидаты — врачи по флагу is_doctor и все, кому услуга отмечена; отмеченные услуге,
 * иначе (услуге кабинета) — все врачи. Консультации по виду приёма — все врачи.
 * line — строка вкладки «Услуги» (serviceId, consultTypeId); users — живые сотрудники
 * (id, full_name, is_doctor, service_rates); serviceOf(id) — строка услуги с маршрутом.
 */
export async function cardPerformerPool(line, { users, serviceOf }) {
    const cands = performerCandidates(users || []);
    let svc = null;
    if (line && line.serviceId != null) svc = await serviceOf(line.serviceId);
    else if (line && line.consultTypeId != null) svc = { id: 'c|' + line.consultTypeId, requires_doctor: 1 };
    return svc ? doctorPoolFor(cands, svc) : [];
}

export function openCreateVisitModal() { /* replaced by the per-patient Book visit flow */ }
export function openVitalsDialog() { /* vitals UI is not part of the local patient view yet */ }

// HOLDINGS_FIRST_V1 — КУДА ВЕРНУЛСЯ ТОВАР, СЛОВАМИ.
//
// «Убрать» на товарной строке возвращает товар ПО ИСТОЧНИКАМ движений
// (server/services/rpc/inventory.js restoreSources): что взяли из подотчёта
// медсестры — в подотчёт и вернётся, а выдача, покрытая наполовину складом,
// вернётся двумя частями. Склад при этом может не получить ничего.
//
// Ответ сервера эти источники называет (remove_unpaid_service → sources), и
// молчать о них нельзя: медсестра, не нашедшая товар на складе, заключает, что
// программа его теряет. Ровно этот разговор HOLDINGS_FIRST_V1 и прекращает —
// теми же словами, что четыре двери отмены («туда, откуда взят»).
const RESTORED_TO = { warehouse: 'склад', staff: 'подотчёт сотрудника', room: 'кабинет', department: 'отдел' };

/** Источники возврата одной строкой: «подотчёт сотрудника, склад». */
export function restoredWhere(sources) {
    const seen = [];
    for (const s of Array.isArray(sources) ? sources : []) {
        const label = RESTORED_TO[s && s.type];
        if (label && !seen.includes(label)) seen.push(label);
    }
    return seen.map((x) => tr(x)).join(', ');   // I18N_COVERAGE_V1 — перевод ДО сборки
}

// Tab bar — module-level so the selected tab survives a repaint.
// TAB_ORDER_V2 (user-requested): Услуги → Лаборатория → Документы → Счёт →
// Визиты (визит = день, для статистики — DAY_VISIT_V1) → Деталь.
// Landing = «Услуги».
const state = { tab: 'services' };
const TABS = [
    { id: 'services', label: 'Услуги',      icon: 'Stethoscope' },
    { id: 'labs',     label: 'Лаборатория', icon: 'Flask' },
    { id: 'docs',     label: 'Документы',   icon: 'Doc' },      // PATIENT_DOCS_TAB_V1 — файлы/документы пациента
    { id: 'history',  label: 'История',     icon: 'Bed' },      // PATIENT_HISTORY_TAB_V1 — госпитализации и подшитые истории болезни
    { id: 'billing',  label: 'Счёт',        icon: 'Receipt' },
    { id: 'visits',   label: 'Визиты',      icon: 'Calendar' },
    { id: 'details',  label: 'Деталь',      icon: 'User' },
];

const RU_M_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

function fmtPrice(n) {
    const v = Math.round(Number(n) || 0);
    const sign = v < 0 ? '-' : '';
    return sign + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
// «13 мая 1993 г.»
function fmtRuDate(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    // I18N_COVERAGE_V1 — единый локале-зависимый формат из ui.js (Intl сам
    // добавляет « г.» в ru-RU) вместо русской сборки, которую tr() не найдёт.
    return fmtDate(d);
}

function ageFromDob(dob) {
    if (!dob) return null;
    const d = new Date(dob);
    if (Number.isNaN(d.getTime())) return null;
    return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24 * 365.25));
}

function genderLabel(g) {
    if (!g) return null;
    const s = String(g).toLowerCase();
    if (s === 'male' || s === 'm')   return 'Male';
    if (s === 'female' || s === 'f') return 'Female';
    if (s === 'other') return 'Other';
    return g.charAt(0).toUpperCase() + g.slice(1);
}

// TELEGRAM_PATIENT_BADGE_V1 — что написать в бейдже и каким цветом.
//
// Пять состояний, и «бот выключен» среди них ОТДЕЛЬНО: пока бот не настроен,
// связок нет ни у кого, и надпись «не подключён» свалила бы на пациента то,
// чего не сделала клиника.
//
// Ошибку запроса не показываем красным: бейдж — справка, а не действие, и
// пугать регистратуру плашкой из-за недоступного справочника нечем. Молча
// остаётся нейтральным.
const TG_WORDS = {
    linked:   'Telegram подключён',
    blocked:  'Telegram: бот заблокирован',
    revoked:  'Telegram отвязан',
    none:     'Telegram не подключён',
    no_phone: 'Нет телефона для Telegram',
    bot_off:  'Telegram-бот выключен',
};
const TG_LOOK = {
    linked:  { bg: 'var(--ok-50, #ecfdf5)', fg: 'var(--ok-700, #047857)', dot: 'var(--ok-500, #10b981)' },
    blocked: { bg: 'var(--crit-50, #fef2f2)', fg: 'var(--crit-700, #b91c1c)', dot: 'var(--crit-500, #ef4444)' },
    revoked: { bg: 'var(--ink-50)', fg: 'var(--ink-600)', dot: 'var(--ink-400)' },
    none:    { bg: 'var(--ink-50)', fg: 'var(--ink-600)', dot: 'var(--ink-400)' },
    no_phone:{ bg: 'var(--ink-50)', fg: 'var(--ink-600)', dot: 'var(--ink-400)' },
    bot_off: { bg: 'var(--ink-50)', fg: 'var(--ink-600)', dot: 'var(--ink-400)' },
};

export function telegramPillLook(state) { return TG_LOOK[state] || null; }
export function telegramPillText(st) {
    if (!st || !TG_WORDS[st.state]) return null;
    // У подключённого показываем @имя: по нему видно, ЧЕЙ это Telegram — номер
    // мог перейти другому человеку, и это единственное место, где так заметно.
    return st.state === 'linked' && st.username ? '@' + st.username : tr(TG_WORDS[st.state]);
}

function paintTelegramPill(st, pill, dot, text) {
    const look = telegramPillLook(st && st.state);
    const label = telegramPillText(st);
    if (!look || !label) return;
    pill.style.background = look.bg;
    pill.style.color = look.fg;
    dot.style.background = look.dot;
    text.textContent = label;
    pill.title = tr(TG_WORDS[st.state]);
}

/**
 * LAST_VISIT_TRUE_V1 (ревью, minor-3) — СКОЛЬКО КАЛЕНДАРНЫХ ДНЕЙ НАЗАД был визит
 * (подпись «N дн. назад» / «сегодня» клетки «Последний визит»). Прошедшие
 * миллисекунды, делённые на сутки, называли визит вчера в 23:00, открытый
 * сегодня в 08:00, «сегодня». Сравниваются МЕСТНЫЕ полуночи визита и «сейчас»;
 * Math.round — сутки с переводом часов короче или длиннее 24 ч. Не раньше нуля
 * (часы машины отстали от сервера). null — дата нечитаема.
 */
export function lastVisitDaysAgo(at, nowMs = Date.now()) {
    const d = new Date(at);
    const n = new Date(nowMs);
    if (Number.isNaN(d.getTime()) || Number.isNaN(n.getTime())) return null;
    const dayOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    return Math.max(0, Math.round((dayOf(n) - dayOf(d)) / 86400000));
}

export function renderPatientCard(container, { onNavigate, payload } = {}) {
    clear(container);

    // TAB_ORDER_V2 — каждая ВНОВЬ открытая карточка стартует с «Услуги».
    // Repaint той же карточки (сохранение, обновление) вкладку не сбрасывает.
    if (payload && payload.id && String(state._cardPatientId || '') !== String(payload.id)) {
        state.tab = 'services';
        state._cardPatientId = payload.id;
    }

    if (!payload || !payload.id) {
        container.appendChild(h('div', { class: 'fade-in' },
            h('div', { class: 'empty' }, 'Откройте пациента из списка «Пациенты».'),
            h('button', {
                class: 'btn btn-outline btn-sm', type: 'button', style: { marginTop: '12px' },
                onclick: () => onNavigate && onNavigate('patients'),
            }, Icon('ChevronLeft', { size: 14 }), ' Пациенты'),
        ));
        return;
    }

    // ---- per-instance data (never module-level — a different patient must not
    // inherit a stale header/rows from whoever was open before). ----
    let patient = null;
    let payerName = null;
    let category = null;   // CATEGORY_DISCOUNT_V1 — {id, name, discount_percent, active}
    let telegram = null;   // TELEGRAM_PATIENT_BADGE_V1 — {bot_ready, state, username}
    let visits = [];
    let invoices = [];
    let services = [];   // visit_services rows across this patient's visits
    let labs = [];
    let labsNotReady = [];   // LAB_DOC_NOT_READY_V1 — заказы с внесённым, но не подтверждённым результатом (без значений)
    let fetchToken = 0;
    // PATIENT_TAB_ACCESS_V1 — уровни вкладок, как их вернул СЕРВЕР:
    // 'none' | 'view' | 'edit' | 'delete'. До первого ответа — пусто, и это
    // важнее, чем кажется: пока сервер не ответил, экран ничего не обещает.
    let tabAccess = {};
    let invoiceItems = [];   // строки счетов (с врачом) — приезжают вместе с картой
    let payRows = [];        // оплаты по счетам пациента — для «Баланса счёта»
    let wallet = null;       // CASHBACK_LIMIT_V1 — баланс и кэшбэк; null — вкладка «Счёт» закрыта
    // I18N_COVERAGE_V1 — сервер шлёт ШАБЛОН и значения отдельно; переводим
    // сначала шаблон, потом подставляем (и сами значения тоже переводим —
    // название вкладки приезжает по-русски).
    const rpcMsg = (error) => {
        if (!error) return '';
        const params = {};
        for (const [k, v] of Object.entries(error.params || {})) params[k] = typeof v === 'string' ? tr(v) : v;
        return trf(error.message || '', params);
    };
    const levelOf   = (tab) => tabAccess[tab] || 'view';
    const tabOpen   = (tab) => levelOf(tab) !== 'none';
    const tabEdit   = (tab) => levelOf(tab) === 'edit' || levelOf(tab) === 'delete';
    const tabDelete = (tab) => levelOf(tab) === 'delete';

    const patientId = payload.id;
    // DOCTOR_CARD_VIA_LINE_V1 — карта открыта из кабинета врача (строка кабинета в адресе). Без раздела
    // «Пациенты» сервер отдаёт её только для чтения; «Назад» ведёт в кабинет, а не в закрытый список.
    const viaLine = Number.isInteger(Number(payload.viaLine)) && Number(payload.viaLine) > 0 ? Number(payload.viaLine) : null;
    const backToCabinet = !!viaLine && !isRouteAllowed('patients');
    const patientStub = () => ({ id: patient?.id, full_name: patient?.full_name, mrn: patient?.mrn, phone: patient?.phone });

    // ---- skeleton ----
    const headerEl = h('div');
    const tabbarEl = h('div');
    const bodyEl   = h('div');

    container.appendChild(h('div', { class: 'fade-in' }, headerEl, tabbarEl, bodyEl));
    reload();

    // ---------------------------------------------------------------------
    // reload — re-fetch patient + visits + invoices + services/labs, repaint.
    // ---------------------------------------------------------------------
    async function reload() {
        const token = ++fetchToken;
        clear(headerEl);
        headerEl.appendChild(h('div', { class: 'card' }, h('div', { class: 'empty' }, 'Загрузка…')));
        clear(tabbarEl);
        clear(bodyEl);

        try {
            // PATIENT_TAB_ACCESS_V1 — ОДИН запрос вместо пяти, и он же — граница
            // доступа. Раньше карта сама ходила в /api/db за визитами, счетами,
            // услугами, анализами и документами, и любая роль с ключом
            // `patients` получала всё. Теперь спрашивает сервер, и он отдаёт
            // ровно те вкладки, которые роли выданы (закрытая приходит как
            // null), плюс их уровни — чтобы экран мог ОБЪЯСНИТЬ отказ.
            const { data, error } = await supabase.rpc('patient_card', viaLine ? { patient_id: patientId, via_line: viaLine } : { patient_id: patientId });   // DOCTOR_CARD_VIA_LINE_V1
            if (token !== fetchToken) return;
            if (error || !data) {
                clear(headerEl);
                const msg = rpcMsg(error) || tr('Пациент не найден.');
                headerEl.appendChild(h('div', { class: 'card' }, h('div', { class: 'empty' }, msg)));
                toast(trf('Не удалось загрузить пациента: {msg}', { msg }), 'fail');
                return;
            }
            applyCardPayload(data);
            if (token !== fetchToken) return;

            paintHeader();
            paintTabs();
            paintBody();
        } catch (e) {
            if (token !== fetchToken) return;
            clear(headerEl);
            headerEl.appendChild(h('div', { class: 'empty' }, 'Не удалось загрузить пациента.'));
            toast(trf('Не удалось загрузить пациента: {msg}', { msg: (e && e.message) || e }), 'fail');
        }
    }

    // PATIENT_TAB_ACCESS_V1 — раскладка ответа сервера по вкладкам.
    //
    // Закрытая вкладка приходит как null, и это НЕ то же самое, что пустая:
    // пустой массив значит «данных нет», null — «вам не выдано». Поэтому
    // уровень доступа хранится отдельно (tabAccess) и решает, что рисовать —
    // «Визитов пока нет» или отказ с указанием, к кому идти.
    let payloadServices = [];
    let payloadLabOrders = [];
    let payloadLabResults = [];
    let payloadDocs = null;
    let payloadDocNotes = [];
    let payloadHistory = null;   // PATIENT_HISTORY_TAB_V1 — { admissions, case_files }
    let lastVisitDate = null;
    let nextVisitDate = null;   // LAST_VISIT_TRUE_V1 — ближайшая запись
    let debt = null;   // DEBT_FLOW_V1 — { amount, invoices } по счетам со статусом «debt»

    function applyCardPayload(data) {
        tabAccess = (data && data.tabs) || {};
        patient   = data.patient || null;
        payerName = data.payer_name || null;
        category  = data.category || null;
        telegram  = data.telegram || null;   // TELEGRAM_PATIENT_BADGE_V1
        debt      = data.debt || null;       // DEBT_FLOW_V1
        visits    = data.visits || [];
        invoices  = data.invoices || [];
        invoiceItems = data.invoice_items || [];
        payRows      = data.payments || [];
        wallet       = data.wallet || null;   // CASHBACK_LIMIT_V1
        payloadServices   = data.services || [];
        payloadLabOrders  = data.lab_orders || [];
        payloadLabResults = data.lab_results || [];
        payloadDocs       = data.docs;
        payloadDocNotes   = data.doc_notes || [];
        payloadHistory    = data.history || null;   // PATIENT_HISTORY_TAB_V1
        // «Визиты» закрыты → шапка не знает даты последнего визита и честно
        // ставит прочерк, а не «визитов не было».
        lastVisitDate = tabOpen('visits') ? (data.last_visit_date || null) : null;
        nextVisitDate = tabOpen('visits') ? (data.next_visit_date || null) : null;   // LAST_VISIT_TRUE_V1
        shapeServicesAndLabs();
        // Активная вкладка могла быть закрыта у этой роли — уводим на первую
        // открытую, иначе карта открылась бы на отказе без причины.
        if (!tabOpen(state.tab)) {
            const first = TABS.find(t => tabOpen(t.id));
            if (first) state.tab = first.id;
        }
    }

    // One visit_services payload feeds BOTH the «Услуги» tab and the labs join.
    function shapeServicesAndLabs() {
        services = [];
        labs = [];
        labsNotReady = [];

        // SVC_ROW_ACTIONS_V1 — id/врач/привязка к счёту/слот приезжают со строкой,
        // чтобы она была управляемой (удалить неоплаченную, сменить врача).
        // LAB_DOC_PENDING_V1 — is_lab/type отличают лабораторный ЗАКАЗ от прочих
        // услуг: документ «Результаты анализов» появляется с момента назначения,
        // а не с первой введённой цифры.
        // BRANCH_ORIGIN_V1 — sync_origin подписывает результат, сделанный в другом
        // здании: карта показывает всю историю и обязана сказать, где её сделали.
        const vsRows = payloadServices;
        if (vsRows.length) services = vsRows.map(r => ({
            id:            r.id,
            serviceId:     r.service_id,
            // HOLDINGS_FIRST_V1 — ТОВАРНАЯ СТРОКА: списанный на пациента бинт
            // приезжает такой же строкой визита, только с clinic_item_id вместо
            // услуги. Вкладка показывает её наравне с услугами, поэтому она
            // обязана её и ОТЛИЧАТЬ: товар не меняют на услугу, и убирают его
            // другими словами — товар возвращается держателю.
            clinicItemId:  r.clinic_item_id || null,
            consultTypeId: r.consultation_type_id || null,   // DIAG_ROUTE_V1 (ревью L-6) — «Сменить врача» консультации
            doctorId:      r.doctor_id,
            doctorName:    (r.users && r.users.full_name) || '',
            // SVC_REFERRER_COLUMN_V1 — направивший СТРОКИ (кто направил на эту
            // услугу, правится карандашом) и направивший ВИЗИТА (кто привёл
            // пациента, правится в окне визита). Платятся оба (REFERRAL_LINE_V1).
            referralId:        r.line_referral ? r.line_referral.id : null,
            referralName:      r.line_referral ? referralSourceLabel(r.line_referral) : '',
            visitReferralName: r.visit_referral ? referralSourceLabel(r.visit_referral) : '',
            invoiceItemId: r.invoice_item_id,
            name:   (r.services && r.services.name) || (r.products && r.products.name) || '—',
            qty:    r.quantity,
            total:  r.total,
            status: r.status,
            verifiedAt: r.verified_at || null,   // LAB_DOC_SPLIT_V1 — подтверждённые вместе — один документ
            // LAB_DOC_PENDING_V1 — «это лабораторный заказ?». Определение то же,
            // что у lab-service.js: флаг is_lab ИЛИ тип услуги 'lab'.
            visitId: r.visit_id,
            isLab:  !!((r.services && r.services.is_lab) || (r.services && r.services.type === 'lab')),
            // visit_date приезжает НА СТРОКЕ: дату услуги вкладка «Услуги» и
            // показывала всегда, а вкладка «Визиты» может быть роли не выдана —
            // и тогда списка визитов у экрана попросту нет.
            date:   r.scheduled_at || r.visit_date || null,
        })).sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));

        const lrRows = payloadLabResults;
        const labOrders = payloadLabOrders;
        if (!labOrders.length) return;

        // LAB_DOC_NOT_READY_V1 (решение владельца, 3.25.0) — заказ, чей результат внесён, но
        // лабораторией не подтверждён (shared/lab-doc-batches.js labDocIssued), — «Не готов»:
        // строкой без значения во вкладке «Лаборатория» и документом «Не готов» в «Документах».
        // Сервер его значений не присылает; пришли бы (старый сервер) — экран их не берёт.
        const notReadyIds = new Set();
        for (const o of labOrders) {
            if (labDocIssued(o.status, o.verified_at) || ['cancelled', 'canceled', 'refunded'].includes(o.status)) continue;
            notReadyIds.add(o.id);
            labsNotReady.push({
                vsId: o.id, visitId: o.visit_id, status: o.status || '',
                name: (o.services && o.services.name) || '—',
                origin: originTag(o),
                external: o.services ? { external_lab: o.services.external_lab } : null,
                date: o.visit_date || null,
            });
        }
        if (!lrRows.length) return;

        const vsById = new Map(labOrders.map(r => [r.id, r]));
        // LAB_DOC_ALL_ANALYTES_V1 — панель пишет ПО СТРОКЕ lab_results НА КАЖДЫЙ
        // ПОКАЗАТЕЛЬ (laboratory.js: «Each analyte writes ONE lab_results row»).
        // Здесь оставалась одна, самая свежая строка НА УСЛУГУ — и от ОАК с 28
        // показателями в карту попадал ровно один. «Свежая побеждает» относится к
        // ПОВТОРНОМУ вводу того же показателя, поэтому ключ — (услуга, параметр).
        const latest = new Map();
        for (const lr of lrRows) {
            if (notReadyIds.has(lr.visit_service_id)) continue;   // LAB_DOC_NOT_READY_V1
            const t = new Date(lr.entered_at || lr.created_at || 0).getTime();
            const key = lr.visit_service_id + '\0' + (lr.parameter || '');
            const prev = latest.get(key);
            if (!prev || t >= prev.t || (t === prev.t && lr.id > prev.row.id)) latest.set(key, { row: lr, t });
        }
        const rows = [];
        for (const entry of latest.values()) {
            const lr  = entry.row;
            const vs  = vsById.get(lr.visit_service_id);
            const svc = vs && vs.services;
            let reference = lr.reference_range || '';
            if (!reference && svc && (svc.ref_low != null || svc.ref_high != null)) {
                reference = `${svc.ref_low ?? ''}–${svc.ref_high ?? ''}`;
            }
            rows.push({
                // Строка = ПОКАЗАТЕЛЬ; название услуги держим рядом, иначе 28 строк
                // ОАК выглядели бы как 28 одинаковых «Общий анализ крови».
                name:      lr.parameter || (svc && svc.name) || '—',
                panel:     (svc && svc.name) || '',
                // Секции документа режем по ЗАКАЗУ (visit_service), а не по имени
                // панели: одну и ту же панель могут назначить дважды за визит
                // (повтор анализа), и по имени два заказа слиплись бы в одну
                // таблицу, где каждый показатель встречается дважды без пометки,
                // из какого он забора.
                vsId:      lr.visit_service_id,
                enteredAt: lr.entered_at || null,
                verifiedAt: lr.verified_at || null,
                verifiedBy: lr.verified_by || null,   // PRINT_PERFORMER_V1 — кто подтвердил
                visitId:   vs ? vs.visit_id : null,
                value:     lr.value,
                source:    lr.source || null,                                 // ревью S3, L-3 — для labShownValue на бланке
                rawValue:  lr.raw_value == null ? null : lr.raw_value,       // ревью S3, L-3
                unit:      lr.unit || (svc && svc.result_unit) || '',
                reference: reference || '—',
                flag:      lr.flag || null,
                // BRANCH_ORIGIN_V1 — сам результат мог приехать строкой lab_results, а мог
                // приехать вместе с заказом: берём ту метку, которая есть.
                origin:    originTag(lr) || originTag(vs),
                // EXTERNAL_LAB_V1 — анализ сделан в другой клинике, результат внесён у нас.
                external:  svc ? { external_lab: svc.external_lab } : null,
                date:      (vs && vs.visit_date) || lr.entered_at || lr.created_at || null,
                _id:       lr.id,
            });
        }
        // Внутри дня — в порядке ввода, чтобы показатели панели шли как в панели.
        rows.sort((a, b) => (a._id || 0) - (b._id || 0));
        rows.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
        labs = rows;
    }

    // ---------------------------------------------------------------------
    // Header block: teal cover, name row, отметки strip, stat row.
    // ---------------------------------------------------------------------
    function paintHeader() {
        clear(headerEl);
        const p = patient;

        // -- teal cover banner --
        const cover = h('div', {
            style: {
                // TOPBAR_BLUE_EVERYWHERE_V1 — тот же синий, что верхняя полоса разделов.
                background: 'linear-gradient(180deg, var(--primary-500, #3d5c8c) 0%, var(--primary-600, #24426f) 100%)',
                borderRadius: '16px 16px 0 0', padding: '14px 18px', minHeight: '68px',
                display: 'flex', alignItems: 'flex-start', gap: '10px',
            },
        },
            h('button', {
                type: 'button',
                onclick: () => onNavigate && onNavigate(backToCabinet ? 'consultation' : 'patients'),   // DOCTOR_CARD_VIA_LINE_V1
                style: {
                    display: 'inline-flex', alignItems: 'center', gap: '6px',
                    padding: '7px 12px', borderRadius: '9px', cursor: 'pointer',
                    border: '1px solid rgba(255,255,255,0.3)', background: 'rgba(255,255,255,0.12)',
                    color: '#fff', fontFamily: 'inherit', fontSize: '12.5px', fontWeight: 600,
                },
            }, Icon('ChevronLeft', { size: 13 }), backToCabinet ? tr('Назад') : 'Пациенты'),
            h('span', { style: { flex: 1 } }),
            // ADMISSION_ORDER_V1 — вход в стационар ОТСЮДА: заявку оформляет
            // регистратура, а регистратура работает в карте пациента. Кнопка
            // вторична по виду (прозрачная, как «Пациенты» слева), потому что
            // на карте чаще заводят услуги, чем кладут в стационар, — но она
            // здесь, а не в подменю: искать её через три клика на приёмном
            // покое некогда.
            // V3120_FIX — и только тому, кому сервер оформит заявку: у
            // медсестры, лаборанта и кассира кнопка вела в «недоступно вашей роли».
            canOrderAdmission() && !backToCabinet ? h('button', {   // DOCTOR_CARD_VIA_LINE_V1 — из кабинета заявку не оформляют
                type: 'button',
                onclick: () => openAdmissionOrderModal({
                    patientId: patient?.id, patientName: patient?.full_name, patientMrn: patient?.mrn,
                    onDone: reload,
                }),
                style: {
                    display: 'inline-flex', alignItems: 'center', gap: '6px',
                    padding: '9px 14px', borderRadius: '10px', cursor: 'pointer',
                    border: '1px solid rgba(255,255,255,0.35)', background: 'rgba(255,255,255,0.14)',
                    color: '#fff', fontFamily: 'inherit', fontSize: '13.5px', fontWeight: 700,
                },
            }, Icon('Bed', { size: 14 }), 'Госпитализация') : null,
            // PATIENT_TAB_ACCESS_V1 — заведение услуг пациенту = «Изменение»
            // вкладки «Услуги» (мастер пишет visit_services и счёт).
            // LIVE_AUDIT_FIX_V1 — и только роли, которым сервер даёт вставку строк
            // визита (canAddVisitLines): иначе пустой визит и «not allowed».
            tabEdit('services') && canAddVisitLines() ? h('button', {
                type: 'button',
                onclick: () => openVisitWizard(reload, patientStub()),
                style: {
                    display: 'inline-flex', alignItems: 'center', gap: '7px',
                    padding: '9px 16px', borderRadius: '10px', cursor: 'pointer',
                    border: 'none', background: '#fff', color: 'var(--ink-900)',
                    fontFamily: 'inherit', fontSize: '13.5px', fontWeight: 700,
                    boxShadow: '0 2px 8px rgba(0,0,0,0.18)',
                },
            }, Icon('Plus', { size: 14 }), 'Добавить услуги') : null,   // DAY_VISIT_V1 — работаем услугами, визит (день) считается сам
        );

        // -- name / demographics row --
        const age = ageFromDob(p.date_of_birth);
        const sep = () => h('span', { style: { color: 'var(--ink-300)' } }, '·');
        const demo = h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginTop: '8px', fontSize: '13.5px', color: 'var(--ink-600)' } },
            h('span', { class: 'num', style: { fontWeight: 700, color: 'var(--ink-800)' } }, p.mrn || '—'),
        );
        const demoBits = [];
        const gl = genderLabel(p.gender);
        const dobRu = fmtRuDate(p.date_of_birth);
        if (gl || age != null || dobRu) {
            demoBits.push(h('span', { class: 'row', style: { gap: '6px', alignItems: 'center' } },
                Icon('User', { size: 13 }),
                [gl, age != null ? age + ' y' : null, dobRu].filter(Boolean).join(' · ')));
        }
        if (p.phone) {
            demoBits.push(h('span', { class: 'row', style: { gap: '6px', alignItems: 'center' } },
                Icon('Phone', { size: 13 }), p.phone));
        }
        for (const b of demoBits) { demo.appendChild(sep()); demo.appendChild(b); }

        // TELEGRAM_PATIENT_BADGE_V1 — на месте «Активен» состояние Telegram.
        //
        // Владелец: «instead of the active badge show connected telegram account
        // status». Прежний бейдж повторял административную отметку, которую и
        // так видно по самой карточке, и почти всегда стоял в одном положении —
        // места рядом с именем он не окупал. На его месте полезно знать, дойдёт
        // ли до человека результат анализа: подключён ли у него бот.
        const tgDot = h('span', { style: { width: '6px', height: '6px', borderRadius: '999px', background: 'var(--ink-300)' } });
        const tgText = h('span', {}, tr('Telegram'));
        const activePill = h('span', {
            style: {
                display: 'inline-flex', alignItems: 'center', gap: '6px',
                padding: '3px 12px', borderRadius: '999px', fontSize: '12.5px', fontWeight: 600,
                background: 'var(--ink-50)', color: 'var(--ink-600)',
            },
        }, tgDot, tgText);
        // Состояние приезжает отдельным запросом: карточка не должна ЖДАТЬ его,
        // чтобы показать имя и визиты. До ответа бейдж нейтрален.
        paintTelegramPill(telegram, activePill, tgDot, tgText);

        const nameRow = h('div', { style: { padding: '16px 20px 14px', display: 'flex', alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap' } },
            h('div', { style: { minWidth: 0, flex: 1 } },
                h('div', { class: 'row', style: { gap: '12px', alignItems: 'center', flexWrap: 'wrap' } },
                    h('h1', { style: { margin: 0, fontSize: '24px', fontWeight: 800, letterSpacing: '-0.01em', color: 'var(--ink-900)' } }, p.full_name || '—'),
                    activePill,
                    // DEBT_FLOW_V1 — долг стоит у имени, красным: его должен
                    // увидеть регистратор у стойки и врач в кабинете, а не только
                    // кассир, открывший вкладку «Счёт». Клик уводит к счетам.
                    debt && debt.amount > 0 ? h('span', {
                        class: 'pc-debt' + (tabOpen('billing') ? ' is-link' : ''),
                        title: trf('Долг по счетам ({n}) — нажмите, чтобы открыть счета', { n: debt.invoices }),
                        role: tabOpen('billing') ? 'button' : null,
                        tabindex: tabOpen('billing') ? '0' : null,
                        onclick: () => { if (tabOpen('billing')) gotoTab('billing'); },
                        onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && tabOpen('billing')) { e.preventDefault(); gotoTab('billing'); } },
                    }, Icon('Wallet', { size: 11 }), ' ', tr('Долг'), ' · ', h('b', { class: 'num' }, moneyDisplay(debt.amount))) : null,
                    // CATEGORY_DISCOUNT_V1 — категория стоит рядом с именем и
                    // сразу называет скидку: она влияет на КАЖДЫЙ счёт этого
                    // пациента, и узнавать о ней в момент оплаты поздно. Без
                    // скидки — просто ярлык группы, без цифры, которой нет.
                    // Ревью S5 L-3 — группа со ставками по услугам (rated, мигр. 274) — «по
                    // услугам» у ярлыка: процент по умолчанию — не вся скидка (Консультации
                    // 100 %), а при 0 % по умолчанию скидка всё равно есть.
                    category ? h('span', {
                        class: 'pc-cat' + (category.discount_percent > 0 || category.rated ? ' has-discount' : '')
                            + (category.active ? '' : ' is-off'),
                        title: category.active
                            ? (category.rated
                                ? tr('Скидка этой группы — по услугам: своя ставка у групп, категорий или отдельных услуг; применяется к счетам автоматически')
                                : category.discount_percent > 0
                                ? tr('Скидка этой группы применяется к счетам автоматически')
                                : tr('У этой группы нет скидки'))
                            : tr('Категория снята с учёта — скидка по ней больше не действует'),
                    },
                        Icon('ID', { size: 11 }), ' ', category.name,
                        category.active && (category.discount_percent > 0 || category.rated)
                            ? h('b', { class: 'pc-cat-pct' }, ' '
                                + (category.discount_percent > 0 ? '−' + category.discount_percent + '%' : '')
                                + (category.rated ? (category.discount_percent > 0 ? ', ' : '') + tr('по услугам') : ''))
                            : null) : null,
                ),
                demo,
            ),
            // PATIENT_TAB_ACCESS_V1 — «Редактировать» и «Отметки» правят анкету
            // пациента, то есть вкладку «Деталь». Без права на изменение кнопок
            // нет: сервер отказал бы всё равно (rpc patient_card_save).
            tabEdit('details') ? h('button', {
                class: 'btn btn-outline btn-sm', type: 'button',
                onclick: () => openEditModal(),
            }, Icon('Edit', { size: 14 }), ' Редактировать') : null,
        );

        // -- Особые отметки strip --
        //
        // PATIENT_MARKS_V2 (2026-09-06) — владелец: «special marks of the
        // patient should be more prominent, you can add a pulsating widget».
        //
        // ЧТО ЗДЕСЬ ВАЖНЕЕ ЗАМЕТНОСТИ. Аллергия и хроническое заболевание —
        // РАЗНЫЕ вещи, а лежали в одной куче одинаковыми красными таблетками:
        // «арахис» и «гипертоническая болезнь» рядом, без подписи, кто из них
        // кто. Аллергия — это то, от чего пациент может умереть сегодня;
        // хроническое — то, с чем он живёт годами. Теперь это две группы со
        // своими подписями и своим цветом, и пульсирует ТОЛЬКО аллергия.
        //
        // Пульс — у одной вещи на экране, иначе он перестаёт что-либо значить.
        // Он же выключается системной настройкой «меньше движения» (правило
        // .pulse-soft в admin.css) — для того, кому движение мешает читать.
        const allergyList = splitMarks(p.allergies);
        const chronicList = splitMarks(p.chronic_conditions);
        const note = (p.notes || '').trim();
        const markChip = (text, tone, icon) => h('span', { class: 'ptag ' + tone },
            Icon(icon, { size: 11 }), ' ', text);
        const markGroup = (label, list, tone, icon) => list.length
            ? h('div', { class: 'pc-marks-group' },
                h('span', { class: 'pc-marks-glabel' }, tr(label)),
                h('div', { class: 'pc-marks-tags' }, ...list.map((m) => markChip(m, tone, icon))))
            : null;
        const hasAllergy = allergyList.length > 0;
        const flagsStrip = h('div', { class: 'pc-marks' + (hasAllergy ? ' alert' : '') },
            h('div', { class: 'pc-marks-ic' + (hasAllergy ? ' pulse-soft' : '') },
                Icon(hasAllergy ? 'Warning' : 'Flag', { size: 16 })),
            h('div', { class: 'pc-marks-body' },
                h('div', { class: 'pc-marks-title' }, 'Особые отметки'),
                (allergyList.length || chronicList.length)
                    ? h('div', null,
                        markGroup('Аллергии', allergyList, 'crit', 'Warning'),
                        markGroup('Хронические заболевания', chronicList, 'warn', 'Activity'))
                    : h('span', { class: 'pc-marks-empty' }, 'Нет отметок'),
            ),
            // Разделитель и заметка — из того же набора: правая колонка панели
            // отделена линией, а не пустотой, как и было задумано в стилях.
            h('div', { class: 'pc-marks-div' }),
            h('div', { class: 'pc-marks-note' },
                h('div', { class: 'pc-marks-title' }, 'Последняя заметка'),
                h('div', { class: 'pc-marks-note-text' }, note || 'Заметок нет'),
            ),
            tabEdit('details') ? h('div', { class: 'pc-marks-acts' },
                h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => openNotesModal() },
                    Icon('Flag', { size: 13 }), ' Отметки')) : null,
        );

        // -- stat row (5 cells, divided) --
        // PATIENT_TAB_ACCESS_V1 — клетки шапки — это ВЫЖИМКА вкладок, и они
        // подчиняются тем же правам. Иначе закрытый «Счёт» всё равно называл бы
        // сумму долга, а закрытые «Визиты» — дату последнего приёма: право,
        // которое обходится взглядом на шапку, — не право.
        // LAST_VISIT_TRUE_V1 — «Последний визит» — последний СОСТОЯВШИЙСЯ, его
        // называет сервер (last_visit_date). visits[0] была самой поздней строкой
        // вообще: будущая запись и отменённый визит выигрывали у приёма.
        const lastVisitAt = tabOpen('visits') ? lastVisitDate : null;
        const nextVisitAt = tabOpen('visits') ? nextVisitDate : null;
        // LAST_VISIT_TRUE_V1 (ревью, minor-3) — календарные дни, не прошедшие сутки.
        const daysAgo = lastVisitAt ? lastVisitDaysAgo(lastVisitAt) : null;
        let outstanding = 0;
        for (const inv of invoices) {
            if (inv.status === 'unpaid' || inv.status === 'partial' || inv.status === 'debt') {
                outstanding += Number(inv.total_amount || 0) - Number(inv.paid_amount || 0);
            }
        }
        outstanding = Math.max(0, Math.round(outstanding));
        const allergiesText = (p.allergies || '').trim();

        // STAT_CELLS_CLICK_V1 — each cell is a button: страховка → payer
        // info/change, последний визит → the Визиты tab, аллергии → the
        // «Отметки» editor, кэшбэк → accrual history, баланс → the ledger.
        const statCell = (icon, iconColor, label, value, sub, valueColor, onclick) => h('button', {
            type: 'button', onclick,
            style: {
                flex: '1 1 180px', padding: '14px 18px', minWidth: 0,
                border: 'none', borderLeft: '1px solid var(--ink-100)',
                background: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
                transition: 'background .1s',
            },
            onmouseenter: (e) => { e.currentTarget.style.background = 'var(--ink-25, #f6f8f9)'; },
            onmouseleave: (e) => { e.currentTarget.style.background = 'none'; },
        },
            h('div', { class: 'row', style: { gap: '10px', alignItems: 'flex-start' } },
                h('div', {
                    style: {
                        width: '30px', height: '30px', borderRadius: '9px', flex: '0 0 auto',
                        background: 'var(--ink-25, #f6f8f9)', color: iconColor,
                        display: 'grid', placeItems: 'center', border: '1px solid var(--ink-100)',
                    },
                }, Icon(icon, { size: 14 })),
                h('div', { style: { minWidth: 0 } },
                    h('div', { class: 'muted', style: { fontSize: '12.5px', fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase' } }, label),
                    h('div', { style: { fontSize: '15px', fontWeight: 700, marginTop: '3px', color: valueColor || 'var(--ink-900)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, value),
                    sub ? h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '1px' } }, sub) : null,
                ),
            ),
        );

        const gotoTab = (id) => {
            state.tab = id;
            paintTabs();
            paintBody();
            tabbarEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };

        const statRow = h('div', {
            style: {
                display: 'flex', flexWrap: 'wrap', borderTop: '1px solid var(--ink-100)',
                margin: '0 -1px',
            },
        },
            statCell('ID',       '#2563eb', 'Страховка',
                tabOpen('details') ? (payerName || '—') : '—',
                tabOpen('details') ? null : 'вкладка закрыта',
                null, () => { if (tabOpen('details')) openInsuranceModal(); else gotoTab('details'); }),
            // Дата словами, а не «2026-08-28»: владелец — «last visit date format
            // should be like 8 october 2026». Формат берётся общий (fmtDate →
            // shared/date-words.js), поэтому он одинаков с печатными бланками и
            // говорит на языке интерфейса, а не на языке системы.
            statCell(tabOpen('visits') ? 'Clock' : 'Lock', '#2563eb', 'Последний визит',
                lastVisitAt ? fmtDate(lastVisitAt) : '—',
                !tabOpen('visits') ? 'вкладка закрыта'
                    : [
                        daysAgo != null
                            ? (daysAgo === 0 ? tr('сегодня') : trf('{n} дн. назад', { n: daysAgo }))
                            : tr('визитов не было'),
                        // LAST_VISIT_TRUE_V1 — ближайшая запись своей частью строки.
                        nextVisitAt ? trf('запись: {d}', { d: fmtDate(nextVisitAt) }) : null,
                    ].filter(Boolean).join(' · '),
                null, () => gotoTab('visits')),
            statCell('Warning',  'var(--ok-600, #16a34a)', 'Аллергии',
                allergiesText || 'Нет данных', null,
                allergiesText ? 'var(--crit-600, #dc2626)' : 'var(--ok-700, #047857)',
                () => { if (tabEdit('details')) openNotesModal(); }),
            // CASHBACK_LIMIT_V1 — обе плитки показывают деньги пациента, а не прочерк
            // прежней заготовки: кэшбэк стоял нулём всегда, баланс знал только долг.
            tabOpen('billing')
                ? statCell('Coins', '#2563eb', 'Кэшбэк', cashbackFact().value, cashbackFact().sub, null, () => openCashbackModal())
                : statCell('Lock', 'var(--ink-500)', 'Кэшбэк', '—', 'вкладка закрыта', 'var(--ink-500)', () => gotoTab('billing')),
            tabOpen('billing')
                ? statCell('Wallet', outstanding > 0 ? 'var(--crit-600, #dc2626)' : 'var(--ok-600, #16a34a)', 'Баланс счёта',
                    balanceFact(outstanding).value, balanceFact(outstanding).sub,
                    outstanding > 0 ? 'var(--crit-600, #dc2626)' : 'var(--ok-700, #047857)',
                    () => openBalanceModal())
                : statCell('Lock', 'var(--ink-500)', 'Баланс счёта', '—', 'вкладка закрыта',
                    'var(--ink-500)', () => gotoTab('billing')),
        );

        headerEl.appendChild(h('div', { class: 'card', style: { overflow: 'hidden', marginBottom: '14px', padding: 0 } },
            cover, nameRow, flagsStrip, statRow,
        ));
    }

    // CASHBACK_LIMIT_V1 — что показать в плитках «Кэшбэк» и «Баланс счёта» (шапка
    // и «Сводка» — одни слова). Долг важнее денег на балансе и стоит первым; без
    // долга плитка показывает, сколько у пациента лежит.
    function cashbackFact() {
        const w = wallet || {};
        const left = Number(w.cashback) || 0;
        return {
            value: trf('{sum} сум', { sum: fmtPrice(left) }),
            sub: left > 0 ? tr('на балансе') : Number(w.cashback_earned) > 0 ? tr('потрачен') : tr('нет начислений'),
        };
    }
    function balanceFact(outstanding) {
        const have = Number(wallet && wallet.balance) || 0;
        if (outstanding > 0) {
            return { value: trf('{sum} сум', { sum: fmtPrice(outstanding) }),
                sub: have > 0 ? trf('долг; на балансе {sum} сум', { sum: fmtPrice(have) }) : tr('долг') };
        }
        return { value: trf('{sum} сум', { sum: fmtPrice(have) }), sub: have > 0 ? tr('на балансе, долгов нет') : tr('оплачено') };
    }

    // ---------------------------------------------------------------------
    // Underline tab bar
    // ---------------------------------------------------------------------
    function paintTabs() {
        clear(tabbarEl);
        const bar = h('div', {
            class: 'card',
            style: {
                display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'stretch',
                padding: '0 12px', marginBottom: '14px',
            },
        });
        for (const t of TABS) {
            const active = state.tab === t.id;
            const locked = !tabOpen(t.id);
            const badge = t.id === 'visits' && visits.length
                ? h('span', {
                    style: {
                        background: active ? 'var(--primary-600)' : 'var(--ink-100)',
                        color: active ? '#fff' : 'var(--ink-600)',
                        borderRadius: '999px', padding: '1px 8px', fontSize: '12.5px', fontWeight: 700,
                    },
                }, String(visits.length))
                : null;
            bar.appendChild(h('button', {
                type: 'button',
                // PATIENT_TAB_ACCESS_V1 — закрытая вкладка ОСТАЁТСЯ НА МЕСТЕ, с
                // замком. Исчезнувшая вкладка читается как поломка («вчера тут
                // был Счёт»), и человек ищет её или зовёт мастера; замок
                // отвечает на вопрос сразу и говорит, к кому идти за доступом.
                title: locked ? 'Вкладка закрыта для вашей роли' : null,
                onclick: () => {
                    if (state.tab === t.id) return;
                    state.tab = t.id;
                    paintTabs();
                    paintBody();
                },
                style: {
                    display: 'inline-flex', alignItems: 'center', gap: '7px',
                    padding: '14px 12px', border: 'none', background: 'none', cursor: 'pointer',
                    fontFamily: 'inherit', fontSize: '13.5px',
                    fontWeight: active ? 700 : 500,
                    color: locked ? 'var(--ink-400, #94a3b8)' : (active ? 'var(--primary-700)' : 'var(--ink-600)'),
                    borderBottom: '2px solid ' + (active ? 'var(--primary-600)' : 'transparent'),
                    marginBottom: '-1px',
                },
            }, Icon(locked ? 'Lock' : t.icon, { size: 14 }), t.label, badge));
        }
        // ADD_SERVICES_IN_TABBAR_V1 — «Добавить услуги» живёт в строке вкладок
        // (справа), видна с ЛЮБОЙ активной вкладки. PATIENT_TAB_ACCESS_V1 — но
        // только у того, кому «Услуги» выданы на изменение: кнопка заводит
        // услуги пациенту, а сервер откажет всё равно.
        bar.appendChild(h('span', { style: { flex: 1 } }));
        if (tabEdit('services') && canAddVisitLines()) bar.appendChild(h('button', {   // LIVE_AUDIT_FIX_V1
            class: 'btn btn-primary btn-sm', type: 'button',
            style: { alignSelf: 'center', margin: '8px 0' },
            onclick: () => openVisitWizard(reload, patientStub()),
        }, Icon('Plus', { size: 14 }), ' Добавить услуги'));
        tabbarEl.appendChild(bar);
    }

    // PATIENT_TAB_ACCESS_V1 — ОТКАЗ, КОТОРЫЙ ОБЪЯСНЯЕТ. Не пустая вкладка и не
    // исчезнувшая: сказано, что закрыто, для какой роли и кто это открывает.
    // Пустая вкладка — худший из ответов: она выглядит как «данных нет», и
    // регистратура будет уверять пациента, что счетов у него не было.
    function tabDeniedPanel(tabId) {
        const label = (TABS.find(t => t.id === tabId) || {}).label || tabId;
        const role = currentRoleLabel();
        return h('div', { class: 'card' },
            h('div', { class: 'error-state', style: { textAlign: 'center', padding: '40px 24px' } },
                h('div', { style: { color: 'var(--ink-500)', display: 'flex', justifyContent: 'center', marginBottom: '10px' } },
                    Icon('Lock', { size: 26 })),
                h('div', { style: { fontSize: '15px', fontWeight: 700, color: 'var(--ink-900)' } },
                    trf('Вкладка «{tab}» закрыта', { tab: tr(label) })),
                h('div', { class: 'muted', style: { marginTop: '6px', fontSize: '13.5px' } },
                    role
                        ? trf('Роли «{role}» эта вкладка карты пациента не выдана.', { role })
                        : tr('Эта вкладка карты пациента вашей роли не выдана.')),
                h('div', { class: 'muted', style: { marginTop: '4px', fontSize: '12.5px' } },
                    'Доступ открывает администратор клиники: «Настройки» → «Роли» → «Карта пациента — вкладки».'),
            ));
    }

    function paintBody() {
        clear(bodyEl);
        if (!patient) return;
        if (!tabOpen(state.tab))           { bodyEl.appendChild(tabDeniedPanel(state.tab)); return; }
        if (state.tab === 'visits')        bodyEl.appendChild(renderVisits());
        else if (state.tab === 'services') bodyEl.appendChild(renderServices());
        else if (state.tab === 'billing')  bodyEl.appendChild(renderBilling());
        else if (state.tab === 'labs')     bodyEl.appendChild(renderLabs());
        else if (state.tab === 'docs')     bodyEl.appendChild(renderDocs());   // PATIENT_DOCS_TAB_V1
        else if (state.tab === 'history')  bodyEl.appendChild(renderHistory());   // PATIENT_HISTORY_TAB_V1
        else                               bodyEl.appendChild(renderDetails());
    }

    // ---- «Деталь» tab: Контакты и документы + Сводка ----
    function renderDetails() {
        const p = patient;

        const kvRow = (label, valueEl) => h('div', { class: 'row', style: { gap: '10px', alignItems: 'flex-start', padding: '9px 0', borderBottom: '1px solid var(--ink-50)' } },
            h('div', { class: 'muted', style: { flex: '0 0 130px', fontSize: '12.5px' } }, label),
            h('div', { style: { fontSize: '13.5px', color: 'var(--ink-900)', fontWeight: 500, wordBreak: 'break-word' } },
                valueEl == null || valueEl === '' ? '—' : valueEl),
        );

        const contacts = h('div', { class: 'card' },
            h('div', { class: 'card-header' },
                h('h3', null, Icon('User', { size: 15 }), ' Контакты и документы'),
                h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'звонки и сообщения из системы — скоро'),
            ),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '0 36px', padding: '10px 20px 16px' } },
                h('div', null,
                    kvRow('Телефон', p.phone ? h('span', { style: { color: 'var(--primary-700)', fontWeight: 600 } }, p.phone) : null),
                    kvRow('Email', p.email),
                    kvRow('Адрес', p.address),
                    kvRow('Паспорт / ID', p.national_id),
                    kvRow('Гражданство', p.nationality),
                    kvRow('Группа крови', p.blood_type && p.blood_type !== 'unknown' ? p.blood_type : null),
                ),
                h('div', null,
                    kvRow('Экстренный контакт', p.emergency_contact_name),
                    kvRow('Тел. экстренного', p.emergency_contact_phone),
                    kvRow('Профессия', p.occupation),
                    kvRow('Дата рождения', fmtRuDate(p.date_of_birth)),
                    kvRow('Дата регистрации', fmtRuDate(p.registration_date || p.created_at)),
                ),
            ),
        );

        let outstanding = 0;
        for (const inv of invoices) {
            if (inv.status === 'unpaid' || inv.status === 'partial' || inv.status === 'debt') {
                outstanding += Number(inv.total_amount || 0) - Number(inv.paid_amount || 0);
            }
        }
        outstanding = Math.max(0, Math.round(outstanding));
        const countList = (txt) => (txt || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean).length;

        const miniTile = (icon, label, value, color) => h('div', {
            style: { background: 'var(--ink-25, #f8fafa)', borderRadius: '10px', padding: '12px 14px', minWidth: 0 },
        },
            h('div', { class: 'row', style: { gap: '6px', alignItems: 'center', color: 'var(--ink-500)', fontSize: '12.5px', fontWeight: 600 } },
                Icon(icon, { size: 12 }), label),
            h('div', { class: 'num', style: { fontSize: '17px', fontWeight: 800, marginTop: '4px', color: color || 'var(--ink-900)' } }, value),
        );

        const summary = h('div', { class: 'card' },
            h('div', { class: 'card-header' }, h('h3', null, Icon('Chart', { size: 15 }), ' Сводка')),
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', padding: '14px 18px 18px' } },
                miniTile('Stethoscope', 'Визитов', String(visits.length)),
                miniTile('Wallet', 'Баланс счёта', tabOpen('billing') ? balanceFact(outstanding).value : '—', outstanding > 0 ? 'var(--crit-600)' : 'var(--ok-700)'),
                miniTile('Coins', 'Кэшбэк', tabOpen('billing') ? cashbackFact().value : '—'),
                miniTile('ID', 'Полис', payerName || '—'),
                miniTile('Warning', 'Аллергий', String(countList(p.allergies))),
                miniTile('Activity', 'Состояний', String(countList(p.chronic_conditions))),
            ),
        );

        return h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1.7fr) minmax(280px, 1fr)', gap: '14px', alignItems: 'start' } },
            contacts, summary);
    }

    // ---- Визиты ----
    // BRANCH_ORIGIN_V1 — буква филиала, в котором запись ЗАВЕДЕНА, по хранимой
    // метке sync_origin. Своя запись (NULL) не подписывается: подпись на каждой
    // строке ничего не сообщает.
    function branchLabel(letter) {
        return h('span', { class: 'tag', style: { marginLeft: '8px', fontSize: '12.5px' } },
            trf('Филиал {letter}', { letter }));
    }
    function visitBranchTag(v) {
        const letter = originTag(v);
        return letter ? branchLabel(letter) : null;
    }

    function renderVisits() {
        const wrap = h('div', { class: 'card' });
        // ADD_SERVICES_IN_TABBAR_V1 — кнопка «Добавить услуги» живёт в строке
        // вкладок (всегда видна), дубль в шапке «Визиты» убран.
        wrap.appendChild(h('div', { class: 'card-header' },
            h('h3', null, Icon('Calendar', { size: 15 }), ' Визиты'),
        ));
        if (visits.length === 0) {
            wrap.appendChild(h('div', { class: 'empty' }, 'Визитов пока нет — добавьте пациенту услуги, визит дня создастся сам.'));
            return wrap;
        }
        const tbody = h('tbody');
        for (const v of visits) {
            const doc = v.doctor;
            // PATIENT_TAB_ACCESS_V1 — окно визита показывает ЕГО СЧЁТ, а это
            // вкладка «Счёт», а не «Визиты»: иначе право «не видеть деньги»
            // обходилось бы кликом по строке визита.
            const billOpen = tabOpen('billing');
            tbody.appendChild(h('tr', {
                class: billOpen ? 'row-click' : null, style: { cursor: billOpen ? 'pointer' : 'default' },
                onclick: billOpen ? (() => openVisitBillModal(v, reload)) : null,
            },
                // BRANCH_ORIGIN_V1 — карта пациента показывает ВСЮ историю, включая
                // визиты в других зданиях (в этом и смысл общей карты), поэтому здесь
                // не фильтр, а подпись: читающий должен видеть, что этот визит делали
                // не здесь. Метка идёт в ячейку даты — колонок в таблице ровно четыре,
                // и пятая разошлась бы с заголовками.
                h('td', { class: 'num', style: { fontSize: '12.5px' } },
                    fmtDateTime(v.visit_date),
                    visitBranchTag(v)),
                h('td', null, doc ? (doc.full_name || '—') : '—'),
                h('td', null, v.visit_type || '—'),
                h('td', null, StatusTag(v.status)),
            ));
        }
        wrap.appendChild(h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Дата / время'), h('th', null, 'Врач'), h('th', null, 'Тип'), h('th', null, 'Статус'))),
            tbody,
        ));
        return wrap;
    }

    // ---- Услуги (all visit services across visits) ----
    // SVC_ROW_ACTIONS_V1 — правила управляемости строки услуги:
    //   удалить  — пока услуга НЕ в счёте (invoice_item_id пуст); выставленная
    //              в счёт строка заблокирована (сначала отмените счёт);
    //   сменить врача — пока услугу не начали/не оказали (added/queued);
    //              кандидаты — как у записи (DIAG_ROUTE_V1, ревью L-6:
    //              cardPerformerPool): отмеченные услуге, иначе все врачи.
    let _svcDocPool = null;   // ленивый кэш сотрудников-кандидатов
    async function svcDoctorPool() {
        if (_svcDocPool) return _svcDocPool;
        const { data } = await supabase.from('users')
            .select('id, full_name, is_doctor, service_rates').eq('is_active', true).order('full_name');
        _svcDocPool = data || [];
        return _svcDocPool;
    }
    const _svcRoute = new Map();   // DIAG_ROUTE_V1 (ревью L-6) — маршрут услуги для пула, по одному запросу
    async function svcRouteRow(id) {
        if (_svcRoute.has(String(id))) return _svcRoute.get(String(id));
        const { data } = await supabase.from('services').select('id, requires_doctor, ' + ROUTE_SELECT).eq('id', id).limit(1);
        const row = (data && data[0]) || { id };
        _svcRoute.set(String(id), row);
        return row;
    }

    // SVC_REFERRER_COLUMN_V1 — источники направления для правки «Направил»
    // строки. Меняет его сервер (patient_card_set_line_referrer: администратор и
    // регистратура) — экран лишь не показывает выбор тем, кому сервер откажет.
    const SVC_REFERRAL_ROLES = ['admin', 'registrar'];   // зеркало DESK_ROLES (domain/line-referral.js)
    let _svcRefPool = null;
    async function svcReferralPool() {
        if (_svcRefPool) return _svcRefPool;
        const { data } = await supabase.from('referral_sources')
            .select('id, name, code').eq('active', true).order('name');
        _svcRefPool = data || [];
        return _svcRefPool;
    }

    // SVC_PAGE_SEARCH_V1 — у постоянного пациента список услуг вырастает в
    // бесконечную простыню: последние строки уезжают за экран, а найти в ней
    // что-то можно только глазами. Показываем первые PAGE строк, остальное —
    // по кнопке, плюс поиск по услуге / врачу / дате / статусу.
    const SERVICES_PAGE = 10;

    function renderServices() {
        const wrap = h('div', { class: 'card' });
        const countEl = h('span', { class: 'muted', style: { fontSize: '12.5px', fontWeight: 500, marginLeft: '8px' } });
        // Строится ОДИН раз: перерисовываем только строки таблицы, иначе поле
        // пересоздавалось бы на каждый символ и теряло фокус (тот же приём, что
        // в фильтрах списка услуг и сотрудников).
        const searchInp = h('input', {
            type: 'search', placeholder: 'Поиск: услуга, врач, статус…',
            style: {
                width: '230px', maxWidth: '45vw', height: '30px', padding: '0 10px',
                border: '1px solid var(--ink-200)', borderRadius: '8px',
                fontFamily: 'inherit', fontSize: '12.5px', boxSizing: 'border-box',
            },
        });
        wrap.appendChild(h('div', { class: 'card-header' },
            h('h3', null, Icon('Stethoscope', { size: 15 }), ' Услуги', countEl),
            h('span', { class: 'grow' }),
            services.length > 0 ? searchInp : null));
        if (services.length === 0) {
            wrap.appendChild(h('div', { class: 'empty' }, 'Услуг пока нет.'));
            return wrap;
        }

        const tbody = h('tbody');
        const moreBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' });
        const moreWrap = h('div', { style: { padding: '10px 20px 14px', textAlign: 'center' } }, moreBtn);

        let q = '';
        let shown = SERVICES_PAGE;

        // Ищем по тому, что видно в строке: названию, врачу, дате и статусу.
        // Статус в таблице переведён (h() прогоняет текст через tr()), поэтому
        // сравниваем и с сырым ключом, и с русской подписью — иначе «выполнено»
        // не находило бы строку со status='completed'.
        const RU_STATUS = {
            added: 'добавлено', queued: 'в очереди', in_progress: 'выполняется',
            completed: 'выполнено', cancelled: 'отменено',
        };
        const haystack = (s) => [
            s.name, s.doctorName, s.referralName, s.visitReferralName, s.date ? fmtDateTime(s.date) : '',
            s.status, RU_STATUS[s.status] || '', String(s.total ?? ''),
        ].filter(Boolean).join(' ').toLowerCase();
        const matches = (s) => !q || haystack(s).includes(q);

        searchInp.addEventListener('input', () => {
            q = searchInp.value.trim().toLowerCase();
            shown = SERVICES_PAGE;   // новый запрос — снова с первой страницы
            paintRows();
        });
        moreBtn.addEventListener('click', () => { shown += SERVICES_PAGE; paintRows(); });

        function paintRows() {
            clear(tbody);
            const rows = services.filter(matches);
            countEl.textContent = q ? trf('{n} из {max}', { n: rows.length, max: services.length }) : String(services.length);

            if (!rows.length) {
                tbody.appendChild(h('tr', null, h('td', { colspan: '8', style: { textAlign: 'center', padding: '20px', color: 'var(--ink-500)' } },
                    'Ничего не найдено — измените запрос.')));
                moreWrap.style.display = 'none';
                return;
            }
            for (const s of rows.slice(0, shown)) tbody.appendChild(buildServiceRow(s));

            const left = rows.length - Math.min(shown, rows.length);
            moreWrap.style.display = left > 0 ? '' : 'none';
            moreBtn.textContent = trf('Показать ещё {n} из {left}', { n: Math.min(SERVICES_PAGE, left), left });
        }

        // Одна строка таблицы. Вынесена из цикла, чтобы её можно было
        // перерисовывать при поиске и по кнопке «Показать ещё».
        function buildServiceRow(s) {
            const editable  = s.status === 'added' || s.status === 'queued';   // ещё не оказана
            // SVC_UNPAID_REMOVE_V1 — убрать можно любую НЕ начатую услугу; если
            // строка уже в счёте, сервер удалит её вместе с НЕоплаченным счётом
            // (уменьшит или удалит его целиком) и откажет по оплаченному.
            const removable = editable;

            const docCell = h('td', null, s.doctorName || '—');
            // SVC_REFERRER_COLUMN_V1 — сверху направивший ЭТОЙ услуги; ниже мелко —
            // направивший визита (кто привёл пациента), если он есть и другой:
            // ему платят за каждую строку визита, и молчать о нём значило бы
            // показывать «—» у строки, за которую бонус всё-таки начисляется.
            const refCell = h('td', null,
                h('div', null, s.referralName || '—'),
                s.visitReferralName && s.visitReferralName !== s.referralName
                    ? h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px' }, title: tr('Кто привёл пациента — меняется в окне визита') },
                        trf('визит: {name}', { name: s.visitReferralName }))
                    : null);
            // PATIENT_TAB_ACCESS_V1 — «Сменить врача» и «Заменить услугу» — это
            // ИЗМЕНЕНИЕ вкладки «Услуги», «Убрать» — УДАЛЕНИЕ. Кнопка, которая
            // всегда кончается отказом сервера, читается как сломанная
            // программа, поэтому её здесь просто нет; сервер отказывает вторым
            // рубежом (rpc/index.js change_unpaid_service / remove_unpaid_service).
            // SVC_REFERRER_COLUMN_V1 — карандаш правит и «Направил» этой строки.
            // Врача меняют, пока услугу не начали (editable); направившего — в
            // любом статусе, но только стойка: администратор и регистратура
            // (patient_card_set_line_referrer; закрытый месяц сервер не трогает).
            // Направившего визита карандаш не меняет — у него окно визита.
            const canRef = hasActorRole(SVC_REFERRAL_ROLES);
            const editBtn = (editable || canRef) && tabEdit('services') ? h('button', {
                class: 'btn btn-outline btn-sm', type: 'button',
                title: editable && canRef ? 'Сменить врача / направившего' : editable ? 'Сменить врача' : 'Сменить направившего',
                onclick: async (ev) => {
                    const btn = ev.currentTarget;
                    btn.disabled = true;
                    const [docPool, refPool] = await Promise.all([
                        editable ? svcDoctorPool() : Promise.resolve([]),
                        canRef ? svcReferralPool() : Promise.resolve([]),
                    ]);
                    // DIAG_ROUTE_V1 (ревью L-6) — кандидаты в исполнители: все, кому услуга отмечена (и главный
                    // врач, и медсестра), а без отметок у услуги кабинета — все врачи (cardPerformerPool).
                    // SVC_REFERRER_COLUMN_V1 — рядом тем же карандашом правится «Направил» строки.
                    const pool = editable ? await cardPerformerPool(s, { users: docPool, serviceOf: svcRouteRow }) : [];
                    btn.disabled = false;
                    const canDoc = editable && pool.length > 0;
                    if (!canDoc && !canRef) { toast(tr('Нет сотрудников, которые оказывают эту услугу.'), 'info'); return; }
                    const selStyle = { padding: '5px 8px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontFamily: 'inherit', fontSize: '12.5px', maxWidth: '180px' };

                    // CARD_REFERRER_ONLY_V1 (3.22.0, ревью) — у строки без врача первым
                    // стоит и выбран пункт «— не назначен —». Без него браузер показывал
                    // выбранным первого врача списка, и смена одного «Направил» + «ОК»
                    // молча назначала строке исполнителя (и ему начислялась доля).
                    // Пустое значение — «врача не меняли» (docChanged ниже).
                    const noDoctor = s.doctorId == null || s.doctorId === '';
                    const sel = canDoc ? h('select', { style: selStyle },
                        noDoctor ? h('option', { value: '', selected: true }, '— не назначен —') : null,
                        ...(s.doctorId && !pool.some(d => String(d.id) === String(s.doctorId))
                            ? [h('option', { value: s.doctorId, selected: true }, s.doctorName || trf('Врач #{id}', { id: s.doctorId }))] : []),
                        ...pool.map(d => h('option', { value: d.id, selected: String(d.id) === String(s.doctorId) }, d.full_name))) : null;

                    // Выключенный источник, уже стоящий на строке, остаётся в
                    // списке — иначе одно открытие правки молча «сняло» бы его.
                    const refSel = canRef ? h('select', { style: selStyle },
                        h('option', { value: '', selected: s.referralId == null }, '— никто не направлял —'),
                        ...(s.referralId != null && !refPool.some(x => String(x.id) === String(s.referralId))
                            ? [h('option', { value: s.referralId, selected: true }, s.referralName || trf('Источник #{id}', { id: s.referralId }))] : []),
                        ...refPool.map(x => h('option', { value: x.id, selected: String(x.id) === String(s.referralId) },
                            referralSourceLabel(x) || String(x.id)))) : null;

                    const save = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'ОК');
                    save.addEventListener('click', async () => {
                        // CARD_REFERRER_ONLY_V1 — «— не назначен —» (пустое значение) врача не меняет.
                        const docChanged = !!sel && sel.value !== '' && String(sel.value) !== String(s.doctorId ?? '');
                        const nextRef = refSel && refSel.value !== '' ? Number(refSel.value) : null;
                        const refChanged = !!refSel && String(nextRef ?? '') !== String(s.referralId ?? '');
                        if (!docChanged && !refChanged) { toast('Ничего не изменилось.', 'info'); return; }
                        save.disabled = true;
                        try {
                            if (docChanged) {
                                const { error } = await supabase.rpc('patient_card_set_doctor',
                                    { patient_id: patientId, visit_service_id: s.id, doctor_id: Number(sel.value) });
                                if (error) { toast(trf('Не сохранилось: {msg}', { msg: rpcMsg(error) }), 'fail'); return; }
                            }
                            // Врач — первым: сервер проверяет «сам к себе не направляет»
                            // уже против НОВОГО исполнителя строки.
                            if (refChanged) {
                                const { error } = await supabase.rpc('patient_card_set_line_referrer',
                                    { patient_id: patientId, visit_service_id: s.id, referral_source_id: nextRef });
                                if (error) { toast(trf('Не сохранилось: {msg}', { msg: rpcMsg(error) }), 'fail'); await reload(); return; }
                            }
                            toast(docChanged && refChanged ? 'Врач и направивший изменены.'
                                : docChanged ? 'Врач изменён.' : 'Направивший изменён.');
                            await reload();
                        } finally { save.disabled = false; }
                    });
                    if (sel) { clear(docCell); docCell.appendChild(sel); }
                    // Одна кнопка «ОК» на обе правки — в последней изменяемой ячейке.
                    const host = refSel ? refCell : docCell;
                    clear(host);
                    host.appendChild(h('span', { class: 'row', style: { gap: '6px' } }, refSel || sel, save));
                },
            }, Icon('Edit', { size: 13 })) : null;

            // SVC_CHANGE_V1 — заменить услугу (пока не оказана и счёт не оплачен):
            // строка получает новую услугу/цену, неоплаченный счёт пересчитывается.
            // HOLDINGS_FIRST_V1 — НЕ ДЛЯ ТОВАРНОЙ СТРОКИ. Корзина и замена стояли
            // рядом, и промах мимо корзины превращал списанный бинт в
            // консультацию: товар остаётся у пациента, строка называется услугой.
            // Сервер такую подмену теперь отвергает (billing.js
            // changeUnpaidService), но отказ, до которого человек дошёл, хуже
            // кнопки, которой нет: товар убирают корзиной и списывают заново.
            const canUnpaid = hasActorRole(UNPAID_SERVICE_ROLES);   // LIVE_AUDIT_FIX_V1 (C6)
            const swapBtn = editable && !s.clinicItemId && tabEdit('services') && canUnpaid ? h('button', {
                class: 'btn btn-outline btn-sm', type: 'button', title: 'Заменить услугу (цена и счёт пересчитаются)',
                onclick: async (ev) => {
                    const btn = ev.currentTarget;
                    btn.disabled = true;
                    const { data: svcList, error: svcErr } = await supabase.from('services')
                        .select('id, name, price').eq('active', 1).order('name');
                    btn.disabled = false;
                    if (svcErr || !svcList || !svcList.length) { toast('Каталог услуг не загрузился.', 'fail'); return; }
                    const sel = h('select', { style: { padding: '5px 8px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontFamily: 'inherit', fontSize: '12.5px', maxWidth: '220px' } },
                        ...svcList.map(x => h('option', { value: x.id, selected: String(x.id) === String(s.serviceId) },
                            x.name + ' — ' + fmtPrice(x.price))));
                    const save = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'ОК');
                    save.addEventListener('click', async () => {
                        if (String(sel.value) === String(s.serviceId)) { toast('Услуга не изменилась.', 'info'); return; }
                        const { data, error } = await supabase.rpc('change_unpaid_service',
                            { visit_service_id: s.id, new_service_id: Number(sel.value) });
                        if (error) { toast(trf('Не удалось заменить: {msg}', { msg: unpaidServiceErrorText(error) }), 'fail'); return; }
                        toast(data && data.invoice ? 'Услуга заменена, счёт пересчитан.' : 'Услуга заменена.');
                        await reload();
                    });
                    clear(nameCell);
                    nameCell.appendChild(h('span', { class: 'row', style: { gap: '6px' } }, sel, save));
                },
            }, Icon('Repeat', { size: 13 })) : null;

            const delBtn = removable && tabDelete('services') && canUnpaid ? h('button', {
                class: 'btn btn-outline btn-sm', type: 'button',
                title: s.clinicItemId ? 'Убрать (вернуть туда, откуда взят)'
                    : s.invoiceItemId ? 'Убрать услугу вместе с неоплаченным счётом' : 'Убрать услугу',
                style: { color: 'var(--crit-600, #dc2626)' },
                onclick: async () => {
                    // HOLDINGS_FIRST_V1 — товарная строка спрашивает СВОИМИ словами
                    // и называет товар: у неё нет services.name, и подтверждение
                    // спрашивало «Убрать услугу «—»?» — у строки, где убирают
                    // товар. Формулировка та же, что у четырёх дверей отмены
                    // (procedures.js, service-workspace.js, mar-*.js).
                    const warn = s.clinicItemId
                        ? trf('Убрать «{name}»? Товар вернётся туда, откуда взят.', { name: s.name })
                        : s.invoiceItemId
                            ? trf('Убрать услугу «{name}»? Неоплаченный счёт будет уменьшен (или удалён, если это единственная позиция).', { name: s.name })
                            : trf('Убрать услугу «{name}»?', { name: s.name });
                    if (!confirm(warn)) return;
                    // SVC_UNPAID_REMOVE_V1 — атомарно: строка + ремонт счёта; сервер
                    // откажет, если счёт уже оплачен/частично оплачен.
                    const { data, error } = await supabase.rpc('remove_unpaid_service', { visit_service_id: s.id });
                    if (error) { toast(trf('Не удалось убрать: {msg}', { msg: unpaidServiceErrorText(error) }), 'fail'); return; }
                    // Куда именно вернулся товар — из ответа сервера, а не из
                    // догадки экрана: возврат идёт ПО ИСТОЧНИКАМ движений.
                    const back = restoredWhere(data && data.sources);
                    toast(back
                        ? trf(data && data.invoice_deleted
                            ? 'Товар убран вместе с пустым счётом и вернулся туда, откуда взят: {where}.'
                            : 'Товар убран и вернулся туда, откуда взят: {where}.', { where: back })
                        : data && data.invoice_deleted ? 'Услуга и пустой счёт удалены.'
                            : s.invoiceItemId ? 'Услуга убрана, счёт пересчитан.' : 'Услуга убрана.');
                    await reload();
                },
            }, Icon('Trash', { size: 13 })) : null;

            // REPRINT_SERVICE_CHECK_V1 — перепечатать чек по этой услуге.
            // Доступно, только когда услуга попала в счёт: чек — документ об
            // оплате, и без счёта печатать нечего. Номер очереди на чеке тот же
            // самый — issue_queue_numbers возвращает уже выданный, а не новый.
            // PATIENT_TAB_ACCESS_V1 — чек это ДОКУМЕНТ ОБ ОПЛАТЕ: печатает его тот,
            // кому выдана вкладка «Счёт», а не тот, кто видит перечень услуг.
            const printBtn = (s.invoiceItemId && tabOpen('billing')) ? h('button', {
                class: 'btn btn-outline btn-sm', type: 'button', title: 'Перепечатать чек',
                onclick: async (ev) => {
                    const btn = ev.currentTarget;
                    btn.disabled = true;
                    try {
                        const { data: item, error } = await supabase.from('invoice_items')
                            .select('invoice_id').eq('id', s.invoiceItemId).single();
                        if (error || !item) { toast('Счёт для этой услуги не найден.', 'fail'); return; }
                        const me = (typeof window !== 'undefined' && window.CURRENT_USER) || {};   // admin.js onAuthed()
                        const res = await printInvoiceCheck({
                            supabase, printableSheet: _printSheet, invoiceId: item.invoice_id,
                            cashierName: (me && (me.full_name || me.username)) || '',
                        });
                        if (!res.ok) toast(res.reason || 'Не удалось напечатать чек.', 'fail');
                    } catch (e) {
                        toast(trf('Не удалось напечатать чек: {msg}', { msg: (e && e.message) || e }), 'fail');
                    } finally { btn.disabled = false; }
                },
            }, Icon('Print', { size: 13 })) : null;

            const nameCell = h('td', null, s.name);
            return h('tr', null,
                h('td', { class: 'num', style: { fontSize: '12.5px' } }, s.date ? fmtDateTime(s.date) : '—'),
                nameCell,
                docCell,
                refCell,
                h('td', { class: 'num', style: { textAlign: 'right' } }, String(s.qty || 1)),
                h('td', { class: 'num', style: { textAlign: 'right' } }, fmtPrice(s.total)),
                h('td', null, StatusTag(s.status)),
                h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
                    h('span', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } }, printBtn, swapBtn, editBtn, delBtn)),
            );
        }

        wrap.appendChild(h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Дата'), h('th', null, 'Услуга'), h('th', null, 'Врач'), h('th', null, 'Направил'),
                h('th', { style: { textAlign: 'right' } }, 'Кол-во'),
                h('th', { style: { textAlign: 'right' } }, 'Сумма'),
                h('th', null, 'Статус'), h('th', null, ''))),
            tbody,
        ));
        wrap.appendChild(moreWrap);
        paintRows();
        return wrap;
    }

    // ---- Счёт ----
    // PATIENT_BILLING_DETAILED_V1 — per invoice: WHAT was billed (each service
    // line with qty and sum) and WHO the doctor was (visit_services rows linked
    // by invoice_item_id). Rows paint immediately; details fill in from three
    // bounded reads (invoice_items → visit_services → users).
    // Отметки вводят одной строкой через запятую или точку с запятой — так их
    // и показываем: по одной таблетке на отметку, а не одной длинной строкой,
    // в которой глаз не находит нужное.
    function splitMarks(raw) {
        return String(raw == null ? '' : raw)
            .split(/[,;\n]+/)
            .map((x) => x.trim())
            .filter(Boolean);
    }

    function renderBilling() {
        const wrap = h('div', { class: 'card' });
        wrap.appendChild(h('div', { class: 'card-header' }, h('h3', null, Icon('Receipt', { size: 15 }), ' Счёт')));
        if (invoices.length === 0) {
            wrap.appendChild(h('div', { class: 'empty' }, 'Счетов пока нет.'));
            return wrap;
        }
        // REFUND_ANY_V1 (2026-10-30) — долг считают только по неоплаченным,
        // частичным и долговым счетам — то же правило, что у шапки карты.
        // Раньше здесь было «выставлено минус оплачено» по ВСЕМ счетам, и
        // отменённый счёт ('void' / 'refunded') на 100 000 давал «Долг: 100 000».
        const owesOn = (inv) => inv.status === 'unpaid' || inv.status === 'partial' || inv.status === 'debt';
        let totalBilled = 0, totalPaid = 0, owed = 0;
        for (const inv of invoices) {
            totalBilled += Number(inv.total_amount || 0);
            totalPaid   += Number(inv.paid_amount || 0);
            if (owesOn(inv)) owed += Number(inv.total_amount || 0) - Number(inv.paid_amount || 0);
        }
        const outstanding = Math.max(0, Math.round(owed));
        wrap.appendChild(h('div', { class: 'row', style: { gap: '18px', padding: '14px 20px 0', flexWrap: 'wrap', fontSize: '12.5px', color: 'var(--ink-600)' } },
            h('span', null, 'Выставлено: ', h('b', null, fmtPrice(totalBilled), ' сум')),
            h('span', null, 'Оплачено: ', h('b', null, fmtPrice(totalPaid), ' сум')),
            h('span', { style: { color: outstanding > 0 ? 'var(--warn-700)' : 'var(--ok-700)', fontWeight: 600 } },
                'Долг: ', fmtPrice(outstanding), ' сум'),
        ));
        const svcCells = new Map();   // invoice_id -> услуги cell
        const docCells = new Map();   // invoice_id -> врач cell
        const tbody = h('tbody');
        for (const inv of invoices) {
            const balance = Number(inv.total_amount || 0) - Number(inv.paid_amount || 0);
            // REFUND_ANY_V1 — остаток отменённого счёта не долг: «—».
            const cancelled = inv.status === 'void' || inv.status === 'refunded';
            const svcTd = h('td', { style: { maxWidth: '340px' } },
                h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Загрузка…'));
            const docTd = h('td', null, h('span', { class: 'muted', style: { fontSize: '12.5px' } }, '…'));
            svcCells.set(inv.id, svcTd);
            docCells.set(inv.id, docTd);
            tbody.appendChild(h('tr', null,
                h('td', null,
                    h('div', { class: 'cell-strong' }, inv.invoice_number || ('#' + inv.id)),
                    h('div', { class: 'muted num', style: { fontSize: '12.5px', marginTop: '2px' } }, fmtDateTime(inv.created_at)),
                ),
                svcTd,
                docTd,
                h('td', { class: 'num', style: { textAlign: 'right' } }, fmtPrice(inv.total_amount)),
                h('td', { class: 'num', style: { textAlign: 'right', color: 'var(--ok-700)' } }, fmtPrice(inv.paid_amount)),
                h('td', { class: 'num', style: { textAlign: 'right', fontWeight: 600, color: !cancelled && balance > 0 ? 'var(--crit-600)' : 'var(--ink-500)' } }, cancelled ? '—' : fmtPrice(balance)),
                h('td', null, StatusTag(inv.status)),
                h('td', { style: { textAlign: 'right' } }, invoicePrintBtn(inv)),
            ));
        }
        wrap.appendChild(h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, '№ счёта / дата'),
                h('th', null, 'Услуги'),
                h('th', null, 'Врач'),
                h('th', { style: { textAlign: 'right' } }, 'Сумма'),
                h('th', { style: { textAlign: 'right' } }, 'Оплачено'),
                h('th', { style: { textAlign: 'right' } }, 'Остаток'),
                h('th', null, 'Статус'),
                h('th', { 'aria-label': tr('Печать') }))),
            tbody,
        )));
        fillBillingDetails(svcCells, docCells);
        return wrap;
    }

    // PATIENT_INVOICE_PRINT_V1 (2026-11-13, владелец со снимком вкладки «Счёт»:
    // «make the invoice printable put at the end print button»). Последней
    // графой строки — «Печать»: A4-счёт тем же бланком, что у кассы, окна визита
    // и мастера записи (receipt-print.js printInvoiceSheetById — одна сборка,
    // V3120_FIX). Это не чек: чек об оплате перепечатывает кнопка у услуги
    // (REPRINT_SERVICE_CHECK_V1). Счёт без строк (отменённый пустой) бланк не
    // печатает — сборка отказывает словами, и они уходят в тост.
    function invoicePrintBtn(inv) {
        return h('button', {
            class: 'btn btn-outline btn-sm', type: 'button', 'data-invoice-print': String(inv.id),
            title: tr('Напечатать счёт'),
            onclick: async (ev) => {
                const btn = ev.currentTarget;
                btn.disabled = true;
                try {
                    const res = await printInvoiceSheetById({ supabase, printableSheet: _printSheet, invoiceId: inv.id });
                    if (!res.ok) toast(tr(res.reason || 'Не удалось напечатать счёт.'), 'fail');
                } catch (e) {
                    toast(trf('Не удалось напечатать счёт: {msg}', { msg: (e && e.message) || e }), 'fail');
                } finally { btn.disabled = false; }
            },
        }, Icon('Print', { size: 13 }), ' ', tr('Печать'));
    }

    // PATIENT_TAB_ACCESS_V1 — строки счетов и врач по строке приезжают ВМЕСТЕ с
    // картой (rpc patient_card), а не тремя отдельными запросами в /api/db:
    // содержимое вкладки «Счёт» должно проходить через ту же дверь, что и она
    // сама, иначе право «не видеть счета» обходилось бы одним запросом.
    function fillBillingDetails(svcCells, docCells) {
        const items = invoiceItems;
        // Нет строк — это ОТВЕТ, а не ожидание. Ранний возврат оставлял
        // «Загрузка…» навсегда и там, где загружать больше нечего.
        if (!items.length) {
            for (const td of [...svcCells.values(), ...docCells.values()]) {
                clear(td);
                td.appendChild(h('span', { class: 'muted' }, '—'));
            }
            return;
        }

        const docByItem = new Map();
        for (const it of items) if (it.doctor_name) docByItem.set(it.id, it.doctor_name);

        const byInvoice = new Map();
        for (const it of items) {
            const list = byInvoice.get(it.invoice_id) || [];
            list.push(it);
            byInvoice.set(it.invoice_id, list);
        }

        // BILLING_CELLS_FILLED_V1 (2026-09-06) — ПРОВЕРКА isConnected УБРАНА, И
        // ЭТО БЫЛ НАСТОЯЩИЙ ДЕФЕКТ, ВИДНЫЙ НА КАЖДОМ ПАЦИЕНТЕ СО СЧЕТАМИ.
        //
        // Ячейки создаются здесь же, в renderBilling(), и заполняются ДО того,
        // как таблица вставлена в документ, — то есть isConnected у них всегда
        // false, и обе петли не делали ничего. В счетах навсегда оставалось
        // «Загрузка…» вместо услуг и «…» вместо врача, хотя строки счёта уже
        // лежали в руках. Защита писалась для асинхронной дозагрузки, которой
        // здесь давно нет: данные приезжают вместе с картой (rpc patient_card).
        for (const [invId, td] of svcCells) {
            clear(td);
            const list = byInvoice.get(invId) || [];
            if (!list.length) { td.appendChild(h('span', { class: 'muted' }, '—')); continue; }
            for (const it of list) {
                const nm = (it.services && it.services.name) || it.description || '—';
                td.appendChild(h('div', { style: { fontSize: '12.5px', padding: '1px 0', whiteSpace: 'normal', lineHeight: 1.45 } },
                    nm + (it.quantity > 1 ? ` ×${it.quantity}` : ''),
                    h('span', { class: 'muted num' }, ' — ' + fmtPrice(it.total)),
                ));
            }
        }
        for (const [invId, td] of docCells) {
            clear(td);
            const docs = [...new Set((byInvoice.get(invId) || []).map(it => docByItem.get(it.id)).filter(Boolean))];
            td.appendChild(docs.length
                ? h('div', { style: { fontSize: '12.5px', whiteSpace: 'normal', lineHeight: 1.45 } }, docs.join(', '))
                : h('span', { class: 'muted' }, '—'));
        }
    }

    // ---- Лаборатория ----
    function renderLabs() {
        const wrap = h('div', { class: 'card' });
        wrap.appendChild(h('div', { class: 'card-header' }, h('h3', null, Icon('Flask', { size: 15 }), ' Лаборатория')));
        if (labs.length === 0 && labsNotReady.length === 0) {
            wrap.appendChild(h('div', { class: 'empty' }, 'Результатов пока нет.'));
            return wrap;
        }
        const tbody = h('tbody');
        // LAB_DOC_NOT_READY_V1 — не подтверждённый анализ — строкой с названием и «Не готов»,
        // без значения, нормы и флага; по дате — вместе с остальными (сортировка устойчивая).
        const all = [...labs, ...labsNotReady.map(x => ({ ...x, notReady: true }))]
            .sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
        for (const r of all) {
            if (r.notReady) {
                tbody.appendChild(h('tr', { 'data-lab-not-ready': String(r.vsId) },
                    h('td', null, r.name, r.origin ? branchLabel(r.origin) : null, externalLabTag(r.external)),
                    h('td', null, Tag('Не готов', { kind: 'warn', dot: true })),
                    h('td', null, '—'),
                    h('td', null, '—'),
                    h('td', { class: 'num', style: { fontSize: '12.5px' } }, r.date ? fmtDateTime(r.date) : '—'),
                ));
                continue;
            }
            tbody.appendChild(h('tr', null,
                // BRANCH_ORIGIN_V1 — не фильтр, а подпись: анализы других зданий здесь и
                // должны быть видны, но врач обязан знать, чья это лаборатория.
                h('td', null, r.name, r.origin ? branchLabel(r.origin) : null, externalLabTag(r.external)),   // EXTERNAL_LAB_V1
                h('td', { class: 'num' }, [r.value, r.unit].filter(Boolean).join(' ') || '—'),
                h('td', null, r.reference),
                h('td', null, r.flag ? StatusTag(r.flag) : '—'),
                h('td', { class: 'num', style: { fontSize: '12.5px' } }, r.date ? fmtDateTime(r.date) : '—'),
            ));
        }
        wrap.appendChild(h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Тест'), h('th', null, 'Результат'), h('th', null, 'Референс'),
                h('th', null, 'Флаг'), h('th', null, 'Дата'))),
            tbody,
        ));
        return wrap;
    }

    // ---------------------------------------------------------------------
    // PATIENT_HISTORY_TAB_V1 — «История»: госпитализации пациента и подшитые
    // истории болезни. Владелец: «we need to add a tab called history (for
    // which the document from the history will be saved)». Данные приезжают
    // с картой (patient_card → history); печать — тем же бланком, что
    // «Собрать историю» (caseFilePrintHtml), из сохранённого снимка.
    function renderHistory() {
        const wrap = h('div', { class: 'card' });
        const hist = payloadHistory || { admissions: [], case_files: [] };
        const admissions = hist.admissions || [];
        const files = hist.case_files || [];
        wrap.appendChild(h('div', { class: 'card-header' },
            h('h3', null, Icon('Bed', { size: 15 }), ' ', tr('История болезни')),
            h('span', { class: 'grow', style: { flex: 1 } }),
            h('span', { class: 'muted', style: { fontSize: '12.5px' } }, trf('госпитализаций: {n}', { n: admissions.length }))));
        if (!admissions.length) {
            wrap.appendChild(h('div', { class: 'empty', style: { padding: '26px' } },
                tr('Госпитализаций не было. История болезни появится после размещения на койке.')));
            return wrap;
        }
        const byAdm = new Map();
        for (const f of files) {
            const k = f.admission_id || 0;
            if (!byAdm.has(k)) byAdm.set(k, []);
            byAdm.get(k).push(f);
        }
        for (const a of admissions) {
            const active = IN_BED_STATUSES.includes(a.status);
            const own = byAdm.get(a.id) || [];
            const meta = [
                a.admitted_at ? trf('поступил {when}', { when: fmtDateTime(a.admitted_at) }) : null,
                a.discharged_at ? trf('выписан {when}', { when: fmtDateTime(a.discharged_at) }) : null,
                a.department || null,
                [a.ward_name, a.bed_code].filter(Boolean).join(' · ') || null,
                a.attending_name ? trf('лечащий: {name}', { name: a.attending_name }) : null,
                a.discharge_outcome ? outcomeTitle(a.discharge_outcome) : null,
            ].filter(Boolean).join(' · ');
            wrap.appendChild(h('div', { class: 'ph-adm' },
                h('div', { class: 'ph-adm-h' },
                    h('div', { class: 'ph-adm-main' },
                        h('div', { class: 'ph-adm-t' }, h('b', null, a.admission_no || ('#' + a.id)), ' ',
                            Tag(admissionStatusLabel(a.status), { kind: active ? 'ok' : (a.status === 'ordered' ? 'warn' : ''), dot: true })),
                        h('div', { class: 'muted ph-adm-m' }, meta)),
                    // V3120_FIX — входы в историю болезни только тому, кому её откроют.
                    h('div', { class: 'ph-adm-acts' },
                        isRouteAllowed('case-overview') ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => onNavigate && onNavigate('case-overview', { admissionId: a.id }) },
                            Icon('Activity', { size: 13 }), ' ', tr('Обзор')) : null,
                        isRouteAllowed('case-file') ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => onNavigate && onNavigate('case-file', { admissionId: a.id }) },
                            Icon('Doc', { size: 13 }), ' ', tr('Документы')) : null)),
                own.length
                    ? h('div', { class: 'ph-files' }, ...own.map((f) => h('div', { class: 'ph-file' },
                        h('span', { class: 'ph-file-ic' }, Icon('Doc', { size: 14 })),
                        h('div', { class: 'ph-file-main' },
                            h('div', { class: 'ph-file-t' }, f.title || tr('История болезни')),
                            h('div', { class: 'muted ph-file-m' }, [
                                f.created_at ? trf('подшита {when}', { when: fmtDateTime(f.created_at) }) : null,
                                f.created_by_name || null,
                                f.complete ? tr('комплект полный') : (f.gaps ? trf('не хватает документов: {n}', { n: f.gaps }) : null),
                            ].filter(Boolean).join(' · '))),
                        h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => printCaseFile(f) },
                            Icon('Print', { size: 13 }), ' ', tr('Открыть')))))
                    : h('div', { class: 'muted ph-none' },
                        tr('История болезни ещё не подшита — её собирают кнопкой «Собрать историю» в документах госпитализации.'))));
        }
        return wrap;
    }
    async function printCaseFile(f) {
        if (!f || !f.body) { toast(tr('У этой записи нет содержимого.'), 'fail'); return; }
        const { PRINT_FONT_FACE_CSS } = await import('../../shared/print-fonts.js');
        const html = caseFilePrintHtml(f.body, { fontFaceCss: PRINT_FONT_FACE_CSS });
        const w = window.open('', '_blank');
        if (!w) { toast(tr('Для печати разрешите всплывающие окна.'), 'warn'); return; }
        w.document.open();
        w.document.write(html);
        w.document.close();
    }

    // PATIENT_DOCS_TAB_V1 — «Документы»: файлы пациента (visit_documents).
    // Загрузка в локальное хранилище (BRANCH_BUCKET) + строка в
    // visit_documents (patient_id); открытие по signedUrl. Сюда же попадают
    // подписанные протоколы из кабинета врача (они тоже в visit_documents).
    // ---------------------------------------------------------------------
    function renderDocs() {
        const wrap = h('div', { class: 'card' });

        const fileInp = h('input', { type: 'file', style: { display: 'none' } });
        fileInp.addEventListener('change', async () => {
            const f = fileInp.files && fileInp.files[0];
            if (!f) return;
            // PATIENT_FILE_ATTACH_V1 — отказ ДО загрузки. Те же правила
            // проверит сервер (routes/storage.js и rpc patient_card_doc_add);
            // здесь они стоят только затем, чтобы человек узнал про предел
            // сразу, а не после минуты ожидания. Шаблон переводится целиком,
            // подстановка потом — I18N_COVERAGE_V1.
            const bad = patientFileRefusal({ name: f.name, size: f.size });
            if (bad) { toast(trf(bad.template, bad.params), 'fail'); fileInp.value = ''; return; }
            try {
                const up = await uploadFile(BRANCH_BUCKET, f, 'patients/' + patient.id + '/docs/');
                const row = {
                    patient_id: patient.id, title: f.name, file_name: f.name,
                    file_path: up.path, file_size: f.size,
                    content_type: f.type || 'application/octet-stream', doc_type: 'upload',
                };
                // created_by СЮДА НЕ КЛАДЁТСЯ: автора ставит сервер по сессии.
                // Кто приложил файл — это то, ради чего запись и ведётся, и
                // спрашивать это у браузера нельзя.
                // PATIENT_TAB_ACCESS_V1 — загрузка документа = «Изменение» вкладки
                // «Документы»; проверяет сервер (rpc patient_card_doc_add).
                const { error } = await supabase.rpc('patient_card_doc_add', { patient_id: patient.id, row });
                if (error) throw new Error(rpcMsg(error));
                toast('Документ загружен.');
                await reload();   // список документов приезжает с картой — перечитываем её
            } catch (e) { toast(trf('Не удалось загрузить: {msg}', { msg: (e && e.message) || e }), 'fail'); }
            fileInp.value = '';
        });

        wrap.appendChild(h('div', { class: 'card-header' },
            h('h3', null, Icon('Doc', { size: 15 }), ' Документы'),
            // LAB_PRINT_PICK_V1 — «Печать…»: окно с галочками — какие документы анализов
            // (и какие анализы в них) напечатать одним бланком; отмечены все готовые.
            h('button', {
                class: 'btn btn-outline btn-sm', type: 'button', 'data-docs-print': '',
                title: tr('Выбрать документы анализов и напечатать одним бланком'),
                onclick: () => openDocsPrintPick(),
            }, Icon('Print', { size: 14 }), ' ', tr('Печать…')),
            tabEdit('docs') ? h('button', {
                class: 'btn btn-primary btn-sm', type: 'button',
                onclick: () => fileInp.click(),
            }, Icon('Plus', { size: 14 }), ' Загрузить документ') : null,
        ));
        wrap.appendChild(fileInp);

        const listEl = h('div');
        wrap.appendChild(listEl);

        // PATIENT_DOCS_CLINICAL_V1 — вкладка = клинический архив пациента:
        // заключения приёма/диагностики (подписанные в кабинете врача,
        // visit_documents.body), результаты анализов (из lab_results, по дням)
        // и загруженные файлы. Заключения открываются тем же брендированным
        // бланком, что и все кнопки «Печать» (Настройки → Документы).
        const DOC_TYPE_RU = { protocol: 'Заключение приёма', diag: 'Заключение диагностики', lab: 'Результаты анализов', upload: 'Файл', file: 'Файл' };
        // LAB_BLANK_DESIGNED_V1 — имена ТИПОВ ШАБЛОНА, а не наши внутренние.
        // Здесь стояли 'diagnostics' и 'results' — типов с такими именами нет
        // (есть conclusion / diag / lab), поэтому сохранённое заключение
        // диагностики и результаты анализов открывались не своим бланком, а
        // старой обёрткой .sheet, которая не умеет делиться на страницы.
        const SHEET_TYPE = { protocol: 'conclusion', diag: 'diag', lab: 'lab' };
        async function openDoc(d, view = null) {   // PRINT_AUTO_V1 — view: { autoPrint: false } у «Открыть»
            // PATIENT_FILE_ATTACH_V1 — отозванный документ не открывается, и
            // экран говорит об этом ЗАРАНЕЕ, вместо того чтобы получить 410 в
            // новой пустой вкладке.
            if (d.voided_at) {
                toast(d.voided_by_name
                    ? trf('Документ отозван ({who}) и больше не открывается.', { who: d.voided_by_name })
                    : 'Документ отозван и больше не открывается.', 'info');
                return;
            }
            if (d.file_path) {
                // ФАЙЛ ЖИВЁТ НА ТОМ КОМПЬЮТЕРЕ, КУДА ЕГО ЗАГРУЗИЛИ. Файлы не
                // ездят между зданиями (в журнале синхронизации их нет) и до
                // недавнего времени не попадали в резервную копию. Ссылка,
                // которая молча открывает пустую вкладку с «not found», —
                // худший из возможных ответов: клиника решает, что документ
                // потерян, хотя он есть, просто в другом месте.
                if (d.file_available === false) {
                    toast('Файл лежит на том компьютере, где его загрузили, — на этом его нет.'
                        + ' Откройте карту в том здании или восстановите из резервной копии.', 'fail');
                    return;
                }
                const url = await signedUrl(BRANCH_BUCKET, d.file_path);
                if (url) window.open(url, '_blank'); else toast('Файл недоступен.', 'fail');
                return;
            }
            if (d.body && typeof d.body === 'object') {
                printableSheet({ type: SHEET_TYPE[d.doc_type] || 'conclusion', title: d.title || null, data: d.body, ...view });   // PRINT_AUTO_V1
                return;
            }
            toast('У записи нет содержимого.', 'info');
        }
        function labDayRows() {
            // LAB_DOC_ONE_PER_VISIT_V1 — ОДИН документ на ВИЗИТ со ВСЕМИ панелями
            // этого визита. Раньше группировали по дню (и по одной строке на
            // услугу), поэтому пациент с пятью анализами получал документ с одним
            // результатом. Ключ — визит; день остаётся запасным ключом для старых
            // строк, у которых визит не определился.
            // LAB_DOC_PENDING_V1 — документ строится по НАЗНАЧЕННЫМ анализам, а
            // не по введённым результатам. Раньше здесь перебирались строки
            // lab_results, поэтому назначенный, но ещё не готовый анализ не
            // появлялся в карте ВООБЩЕ: у регистратора не было способа увидеть,
            // что документ ещё ждут, — он видел пустоту и считал, что ничего не
            // назначали.
            const resultsByVs = new Map();
            for (const r of (labs || [])) {
                if (r.vsId == null) continue;
                if (!resultsByVs.has(r.vsId)) resultsByVs.set(r.vsId, []);
                resultsByVs.get(r.vsId).push(r);
            }

            const byVisit = new Map();
            const take = (key, day) => {
                if (!byVisit.has(key)) byVisit.set(key, { day, orders: [], rows: [], notReady: [] });   // notReady: LAB_DOC_NOT_READY_V1
                return byVisit.get(key);
            };
            for (const o of (services || [])) {
                if (!o.isLab) continue;
                const day = o.date ? String(o.date).slice(0, 10) : '';
                const key = o.visitId != null ? 'v' + o.visitId : (day ? 'd' + day : '');
                if (!key) continue;
                const g = take(key, day);
                g.orders.push(o);
                g.rows.push(...(resultsByVs.get(o.id) || []));
            }
            // Результаты, чей заказ не попал в services (старые строки без
            // визита), не теряем — для них остаётся прежняя группировка по дню.
            const known = new Set([...byVisit.values()].flatMap(g => g.orders.map(o => o.id)));
            for (const r of (labs || [])) {
                if (r.vsId != null && known.has(r.vsId)) continue;
                const day = r.date ? String(r.date).slice(0, 10) : '';
                const key = r.visitId != null ? 'v' + r.visitId : (day ? 'd' + day : '');
                if (!key) continue;
                take(key, day).rows.push(r);
            }
            // LAB_DOC_NOT_READY_V1 — внесённые, но не подтверждённые заказы, которых нет среди
            // лабораторных строк «Услуг» (в очередь лаборатории их ставит отдел или панель, или
            // вкладка «Услуги» роли закрыта): своим документом визита «Не готов», без значений.
            for (const o of (labsNotReady || [])) {
                if (known.has(o.vsId)) continue;
                const day = o.date ? String(o.date).slice(0, 10) : '';
                const key = o.visitId != null ? 'v' + o.visitId : (day ? 'd' + day : '');
                if (!key) continue;
                take(key, day).notReady.push(o);
            }
            const notReadyDoc = (key, g) => ({
                _lab: true, notReady: true, printable: false, id: 'lab:' + key + ':not-ready', doc_type: 'lab',
                title: trf('Результаты анализов · {n} анализ(ов)', { n: g.notReady.length }),
                created_at: (g.day || '') + 'T12:00:00Z', rows: [],
                orders: g.notReady.map(o => ({ id: o.vsId, name: o.name, status: o.status })),
                ready: 0, total: g.notReady.length, complete: false, st: { label: 'Не готов', kind: 'warn' },
            });

            // LAB_DOC_SPLIT_V1 (решение владельца 2026-11-07, п. 8) — визит делится на
            // документы по подтверждению (shared/lab-doc-batches.js): анализы,
            // подтверждённые вместе, — отдельный выданный документ; ещё не подтверждённые —
            // свой документ «готовится», пока их не подтвердят. Каждый анализ — ровно в
            // одном документе. Строки без заказа (старые) — прежним документом визита/дня.
            // LAB_DOC_NOT_READY_V1 — «готовится» — это «Не готов» (notReady): значений в нём
            // нет, открыть и напечатать его нельзя; печатается только printable.
            const out = [];
            for (const [key, g] of byVisit.entries()) {
                if (!g.orders.length) {
                    if (g.rows.length) {
                        const total = new Set(g.rows.map(r => r.vsId)).size || 1;
                        out.push({ _lab: true, id: 'lab:' + key, doc_type: 'lab',
                            title: trf('Результаты анализов · {n} анализ(ов)', { n: total }),
                            created_at: (g.day || '') + 'T12:00:00Z', rows: g.rows, orders: [],
                            ready: total, total, complete: true, printable: true, st: labDocStatus([], total, total) });
                    }
                    if (g.notReady.length) out.push(notReadyDoc(key, g));   // LAB_DOC_NOT_READY_V1
                    continue;
                }
                const byId = new Map(g.orders.map(o => [Number(o.id), o]));
                for (const b of labDocBatches(g.orders.map(o => ({ id: o.id, visitId: key, status: o.status, verifiedAt: o.verifiedAt })),
                    { hasResult: (id) => (resultsByVs.get(id) || []).length > 0 })) {
                    const orders = b.orderIds.map(id => byId.get(id)).filter(Boolean);
                    // В заголовке — число НАЗНАЧЕННЫХ АНАЛИЗОВ, а не показателей: «28
                    // тестов» для одного ОАК читалось бы как 28 назначений.
                    out.push({
                        _lab: true, id: 'lab:' + b.key, doc_type: 'lab',
                        title: trf('Результаты анализов · {n} анализ(ов)', { n: b.total }),
                        created_at: b.kind === 'issued' && b.verifiedAt ? b.verifiedAt : (g.day || '') + 'T12:00:00Z',
                        rows: orders.flatMap(o => resultsByVs.get(o.id) || []),
                        orders, ready: b.ready, total: b.total, complete: b.complete,
                        printable: b.printable, notReady: b.kind === 'pending',   // LAB_DOC_NOT_READY_V1
                        st: b.kind === 'pending' ? { label: 'Не готов', kind: 'warn' } : labDocStatus(orders, b.ready, b.total),
                    });
                }
                // Ревью S3, M-1 — результаты заказов визита без флага «лабораторная» и без
                // типа 'lab': в очередь лаборатории их ставит отдел или привязанная панель
                // (lab-service.js isLabService), а в g.orders их нет. 3.21.1 печатал их в
                // документе визита; разбивка по заказам их теряла — и в списке, и в
                // «Печать…». Теперь — отдельным документом визита (с заказами из строк
                // «Услуг», чтобы окно «Печать…» их показало).
                const orphans = g.rows.filter(r => !byId.has(Number(r.vsId)));
                if (orphans.length) {
                    const ids = [...new Set(orphans.map(r => Number(r.vsId)).filter(Number.isFinite))];
                    const svcById = new Map((services || []).map(o => [Number(o.id), o]));
                    const orders = ids.map(id => svcById.get(id) || { id, name: (orphans.find(r => Number(r.vsId) === id) || {}).panel || '—', status: '' });
                    const total = ids.length || 1;
                    out.push({ _lab: true, id: 'lab:' + key + ':other', doc_type: 'lab',
                        title: trf('Результаты анализов · {n} анализ(ов)', { n: total }),
                        created_at: (g.day || '') + 'T12:00:00Z', rows: orphans, orders,
                        ready: total, total, complete: true, printable: true, st: labDocStatus(orders, total, total) });
                }
                if (g.notReady.length) out.push(notReadyDoc(key, g));   // LAB_DOC_NOT_READY_V1
            }
            return out;
        }

        // Состояние документа целиком. Пока хоть один назначенный анализ без
        // результата — документ НЕ готов: отдать пациенту половину бланка хуже,
        // чем сказать, что он ещё делается.
        function labDocStatus(orders, ready, total) {
            if (!ready) return { label: 'Не готов', kind: 'warn' };
            if (ready < total) return { label: trf('Готово {ready} из {total}', { ready, total }), kind: 'warn' };
            const issued = orders.length && orders.every(o => labDocIssued(o.status, o.verifiedAt));   // LAB_DOC_NOT_READY_V1 — одно правило
            return issued ? { label: 'Выдан', kind: 'ok' } : { label: 'Готов', kind: 'info' };
        }
        // Локальная копия — patient-card не тянет lab-grouping.js ради одного слова.
        function pluralRuLocal(n, one, few, many) {
            const a = Math.abs(n) % 100, b = a % 10;
            if (a > 10 && a < 20) return many;
            if (b > 1 && b < 5) return few;
            if (b === 1) return one;
            return many;
        }
        // LAB_BLANK_DESIGNED_V1 — тот же бланк, что печатает лаборатория.
        //
        // Раньше здесь строилась собственная таблица и уходила как type:'results'
        // — типа с таким именем нет, поэтому документ рисовался старой обёрткой
        // .sheet (display:flex + overflow:hidden). Chrome не делит flex-контейнер
        // на страницы и обрезает лишнее, так что результаты за один день длиннее
        // страницы печатались обрубленными. Теперь — шаблон из «Настройки →
        // Документы» (type:'lab'), тот же, что в лаборатории: один бланк, один
        // вид, куда бы пациент за ним ни пришёл.
        async function printLabDay(doc, view = null) {   // PRINT_AUTO_V1
            // LAB_DOC_NOT_READY_V1 (решение владельца, 3.25.0) — документ «Не готов» (результат
            // внесён, но лаборатория его не подтвердила) не открывается и не печатается — ни
            // названием строки, ни её кнопкой «Печать»; экран говорит почему.
            if (doc && doc.notReady) return toast('Анализ ещё не подтверждён лабораторией — документ не готов: открыть и напечатать его нельзя.', 'info');
            // LAB_DOC_ONE_PER_VISIT_V1 — каждая панель визита своей группой:
            // сплошной таблицей не видно, где кончается ОАК и начинается ТОРЧ.
            const byPanel = new Map();
            for (const r of doc.rows) {
                const k = r.vsId != null ? 'vs' + r.vsId : (r.panel || '');
                if (!byPanel.has(k)) byPanel.set(k, { panel: r.panel || '', list: [] });
                byPanel.get(k).list.push(r);
            }
            // LAB_ANALYTE_INDEX_V1 — карта пациента ищет показатель ТЕМ ЖЕ
            // способом, что и лаборатория. Раньше здесь печаталось только то,
            // что сохранилось в самой строке результата, поэтому нормы,
            // заведённые позже, в карту не попадали, и один и тот же анализ
            // выглядел по-разному в лаборатории и в карте.
            const idx = await analyteIndex();
            const gender = String((patient && patient.gender) || '').toLowerCase();
            const age = ageYears(patient && patient.date_of_birth);
            // LAB_PANEL_IS_TRUTH_V1 — каждая группа это ОДИН заказ (vsId),
            // значит у неё есть услуга и панель услуги. Результаты группы
            // сопоставляются с показателями этой панели: сначала по имени,
            // остальные по порядку. Правка имён в справочнике больше не
            // оставляет старые документы без норм — ровно как в лаборатории.
            const svcByVs = new Map((services || []).map((x) => [x.id, x.serviceId]));
            // LAB_ROUND_V1 (ревью S3, L-3) — значение прибора — по настройке «Округлять результаты
            // анализаторов до 2 знаков», как в лаборатории и в разделе «Документы»; ручной ввод — как набран.
            let roundOn = true;
            try {
                const { data } = await supabase.from('doc_settings').select('lab_round_analyzer').eq('id', 1).single();
                roundOn = labRoundOn(data && data.lab_round_analyzer);
            } catch (e) { roundOn = true; }
            const shownOf = (r) => labShownValue({ value: r.value, raw_value: r.rawValue, source: r.source }, roundOn);
            // LAB_MATRIX_PANEL_V1 — панель-таблица печатается таблицей посева.
            // TG_LAB_MATRIX_V1 — услуга → её активная панель; таблицу из неё собирает
            // общая часть группы (shared/lab-matrix.js matrixGroupPart), как у бота.
            const panelsBySvc = new Map();
            try {
                const { data } = await supabase.from('lab_panels').select('service_id, kind, matrix_json').eq('active', true).limit(5000);
                for (const pp of data || []) { if (pp && pp.service_id != null) panelsBySvc.set(pp.service_id, pp); }
            } catch (e) { /* бланк — списком */ }
            const groups = [...byPanel.values()].map(({ panel, list }) => {
                const vsId = list.length ? list[0].vsId : null;
                const panelList = analytesForService(idx, svcByVs.get(vsId));
                const byOrder = matchResultsToAnalytes(panelList, list.map((r) => r.name));
                return {
                // LAB_SHEET_HEAD_V1 — «· № LAB-…» как на бланке лаборатории:
                // номер образца стоит у своей таблицы, где бы бланк ни печатали.
                title: (panel || 'Анализ') + (vsId != null ? ' · № ' + labAccession(vsId) : ''),
                ...matrixGroupPart(panelsBySvc.get(svcByVs.get(vsId)), list.map((r) => ({ parameter: r.name, value: r.value }))),   // LAB_MATRIX_PANEL_V1 · TG_LAB_MATRIX_V1
                tests: list.map((r, ri) => {
                    const analyte = byOrder[ri] || resolveAnalyte(idx, r.name, null);
                    const named = namedRangeCell(analyte, gender, age);
                    const manyRanges = named.count >= 2;
                    return {
                        name: r.name,
                        code: '',
                        value: shownOf(r) == null || shownOf(r) === '' ? '—' : String(shownOf(r)),   // shownOf: ревью S3, L-3
                        unit: r.unit || (analyte && analyte.unit) || '',
                        ref: labRefText(analyte, named.marked ? '' : gender, r.reference, named.texts),
                        flag: manyRanges ? '' : labFlagCell(r),
                        // LAB_BAR_FROM_REF_V1 — строки этого документа собираются БЕЗ
                        // числовых границ, поэтому полоску рисуем по норме самого
                        // показателя (той же, что напечатана в «Референсе»).
                        pos: manyRanges ? null : labPosCell(r, analyte, gender),
                    };
                }),
                };
            });
            // LAB_DOC_PENDING_V1 — назначенный, но не готовый анализ теперь виден
            // в списке, поэтому по нему МОЖНО нажать «Печать». Печатать нечего —
            // говорим об этом прямо, а не открываем пустой бланк.
            if (!groups.length) return toast('Результаты ещё не внесены — печатать нечего.', 'info');
            // LAB_SHEET_HEAD_V1 — та же шапка, что у лаборатории и бота.
            // Раньше здесь «Выдан» получал ДЕНЬ ВИЗИТА (синтетический
            // created_at группировки), а номер заявки не печатался вовсе — и
            // пациент держал два разных документа об одном анализе.
            const vsIds = [...new Set(doc.rows.map((r) => r.vsId).filter((v) => v != null))];
            const { dateIn, dateOut, confirmedAt } = labIssueDates({   // LAB_CONFIRMED_TIME_V1 — и время подтверждения
                visitDate: labMaxDate(doc.rows, 'date'),
                verifiedAt: labMaxDate(doc.rows, 'verifiedAt'),
                lastEnteredAt: labMaxDate(doc.rows, 'enteredAt'),
            });
            printableSheet({
                type: 'lab',
                title: 'Результаты анализов',
                ...view,   // PRINT_AUTO_V1
                data: {
                    requestNo: vsIds.length === 1 ? labAccession(vsIds[0]) : '',
                    dateIn,
                    dateOut,
                    confirmedAt,   // LAB_CONFIRMED_TIME_V1
                    patientName: patient.full_name || '—',
                    dob: fmtDMY(patient.date_of_birth),
                    sex: labSexRu(patient.gender),
                    mrn: patient.mrn || '',
                    // PRINT_PERFORMER_V1 — подпись — тот, кто подтвердил анализы («Врач-лаборант»).
                    ...labSignerData(await labSignerNames(doc.rows.map((r) => r.verifiedBy))),
                    groups,
                },
            });
        }
        // WS_DERIVED_DOCS_V1 — заключения также ДЕРИВИРУЮТСЯ из подписанной
        // истории visit_services.notes: покрывает документы, подписанные до
        // включения архива, и любой будущий сбой архивации. Дубликаты
        // отсекаются по visit_service_id (архивная строка выигрывает).
        // DOC_RICH_FORMAT_V1 (ревью T1) — ПЕЧАТЬ ТАКОЙ ЗАПИСИ — ЛИСТ ПРИЁМА С ДАННЫМИ
        // ПАЦИЕНТА. Раньше сюда шёл bodyHtml без данных: оформленный бланк
        // «Заключение» его не читает и брал ОБРАЗЕЦ — на бумагу выходил чужой
        // пациент «Алиев Бобур». К тому же поля записи вставлялись в лист сырыми,
        // без очистки. Теперь — тот же лист, что у кабинета и архива: данные из
        // подписанной записи (shared/cabinet-doc.js, notesDocData), шапка — этот
        // пациент, врач записи, услуга и день подписи.
        // PRINT_VISIT_DATE_V1 (ревью m6) — день листа — то же правило, что у кабинета и
        // архивной копии (docDayText): день визита, но не позже ПЕРВОЙ подписи записи; дня
        // визита нет — день первой подписи. Раньше — последняя подпись: переподписал через
        // неделю, и протокол «уезжал» на неделю. Ревью-2: день визита едет на строке
        // заключения (doc_notes.visit_date), а не только со строк вкладки «Услуги».
        function printWsDoc(d, view = null) {   // PRINT_AUTO_V1
            const data = notesDocData(d.fields, {
                head: {
                    title: d.title || '',
                    patientName: patient.full_name || '', mrn: patient.mrn || '', phone: patient.phone || '',
                    dob: fmtDMY(patient.date_of_birth), sex: labSexRu(patient.gender),
                    doctorName: d.doctorName || '', service: d.service || '',
                    issueDate: docDayText({ visitDate: d.visitDate, history: d.history }),
                },
                diagnoses: d.diagnoses || [], prescriptions: d.prescriptions || [],
            });
            printableSheet({ type: 'conclusion', title: d.title, data, ...view });   // PRINT_AUTO_V1
        }
        // LAB_PRINT_PICK_V1 (решение владельца 2026-11-07, п. 8) — «Печать…» вкладки:
        // готовые документы анализов (выданные, внесённые целиком) с их анализами,
        // все отмечены; печатаются отмеченные — одним бланком (printLabDay).
        function openDocsPrintPick() {
            // LAB_DOC_NOT_READY_V1 — только то, что можно напечатать (printable: выдан и внесён
            // целиком); «Не готов» в окне не предлагается.
            const ready = labDayRows().filter(d => d.printable && d.complete && (d.orders || []).length)
                .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
            const pick = openLabPrintPick({
                title: 'Что напечатать',
                docs: ready.map(d => ({
                    key: d.id,
                    title: d.title,
                    subtitle: [d.st && d.st.label, d.created_at ? fmtDateTime(d.created_at) : ''].filter(Boolean).join(' · '),
                    orders: d.orders.map(o => ({ id: o.id, name: o.name })),
                })),
                onPrint: (ids) => {
                    const want = new Set(ids.map(Number));
                    const rows = ready.flatMap(d => d.rows).filter(r => want.has(Number(r.vsId)));
                    printLabDay({ rows });
                },
            });
            if (!pick) toast('Готовых документов анализов нет — печатать нечего.', 'info');
        }
        // PATIENT_TAB_ACCESS_V1 — список документов приезжает вместе с картой
        // (rpc patient_card), через дверь вкладки «Документы»; отдельного
        // запроса в /api/db у него больше нет.
        function paintList() {
            clear(listEl);
            const data = payloadDocs || [];

            // подписанные документы из истории строк услуг (WS_DERIVED_DOCS_V1)
            const wsRows = [];
            try {
                {
                    const vsNotes = payloadDocNotes;
                    const archived = new Set((data || []).map(x => x.visit_service_id).filter(Boolean));
                    // PRINT_VISIT_DATE_V1 (ревью m6) — день визита строки, если карта его знает (вкладка «Услуги»).
                    // PRINT_VISIT_DATE_V1 (ревью-2) — первым — день визита со строки заключения
                    // (doc_notes.visit_date): он приходит и роли с «Документами», но без «Услуг».
                    const visitDayOf = new Map((payloadServices || []).map(s => [String(s.id), s.visit_date || null]));
                    for (const r of (vsNotes || [])) {
                        if (archived.has(r.id)) continue;
                        // PASTE_SOURCES_V1 — то же правило, что у «Вставить результаты» (shared/cabinet-doc.js)
                        const got = lastSignedEntry(r.notes);
                        if (!got) continue;
                        const { entry: last, payload: p } = got;
                        wsRows.push({
                            _ws: true, id: 'ws:' + r.id, doc_type: 'protocol',
                            title: 'Заключение приёма',
                            service: (r.services && r.services.name) || '',
                            created_at: last.savedAt || '',
                            fields: last.fields || {},
                            doctorName: (r.users && r.users.full_name) || last.byName || '',
                            // DOC_RICH_FORMAT_V1 (ревью T1) — диагнозы и рецепт записи — на лист приёма
                            diagnoses: (p && Array.isArray(p.diagnoses)) ? p.diagnoses : [],
                            prescriptions: (p && Array.isArray(p.prescriptions)) ? p.prescriptions : [],
                            // PRINT_VISIT_DATE_V1 (ревью m6) — история записи и день визита — дню листа (printWsDoc)
                            history: (p && Array.isArray(p.history)) ? p.history : [],
                            visitDate: r.visit_date || visitDayOf.get(String(r.id)) || null,
                        });
                    }
                }
            } catch (e2) { console.warn('[patient-docs] ws-derive:', e2 && e2.message); }

            const docs = [...(data || []), ...wsRows, ...labDayRows()]
                .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
            if (docs.length === 0) {
                listEl.appendChild(h('div', { class: 'empty' }, 'Документов пока нет — подпишите заключение в кабинете врача, внесите результаты анализов или загрузите файл.'));
                return;
            }
            // DOCS_DETAIL_ROW_V1 — детализированные строки: Документ · Услуга ·
            // Врач · Дата + явная кнопка «Печать» в конце (регистратор печатает
            // и отдаёт пациенту).
            const rowSvc = (d) => d.service
                || (d.body && typeof d.body === 'object' && d.body.service)
                || (d._lab ? 'Лаборатория' : '');
            // PATIENT_FILE_ATTACH_V1 — у загруженного файла «врача» нет, есть
            // ТОТ, КТО ЕГО ПРИЛОЖИЛ (created_by_name приезжает с картой).
            // Раньше в этой колонке у каждого файла стоял «—», и вопрос «кто
            // это принёс» упирался в пустоту.
            const rowDoc = (d) => d.doctorName
                || (d.body && typeof d.body === 'object' && (d.body.doctorName || (d.body.meta && d.body.meta.signedBy)))
                || d.created_by_name
                || '';
            // PRINT_AUTO_V1 — название документа — «Открыть» (только показ, печать — кнопкой окна),
            // кнопка «Печать» строки — печать сразу.
            const VIEW_ONLY = { autoPrint: false };
            const openRow = (d, view) => d._lab ? printLabDay(d, view) : (d._ws ? printWsDoc(d, view) : openDoc(d, view));
            // DOC_HISTORY_V1 — «История изменений» у документа приёма (запись кабинета строки и её
            // архивная копия): строка услуги и её врач — из doc_notes (rpc patient_card). Кнопка —
            // врачу строки, главному врачу и администратору (views/doc-history.js; сервер проверяет сам).
            const lineDoctor = new Map((payloadDocNotes || []).map((r) => [Number(r.id), r.doctor_id ?? null]));
            const historyBtn = (d) => {
                const vsId = d._ws ? Number(String(d.id).slice(3)) : Number(d.visit_service_id);
                if (d.voided_at || !lineDoctor.has(vsId) || !(d._ws || d.doc_type === 'protocol' || d.doc_type === 'diag')) return null;
                const btn = docHistoryButton({ visitServiceId: vsId, lineDoctorId: lineDoctor.get(vsId), title: rowSvc(d) || d.title || '', small: true });
                if (btn) btn.style.marginLeft = '6px';
                return btn;
            };
            const tbody = h('tbody');
            for (const d of docs) {
                tbody.appendChild(h('tr', null,
                    h('td', null, h('a', {
                        href: '#', style: { fontWeight: 600 },
                        onclick: (ev) => { ev.preventDefault(); openRow(d, VIEW_ONLY); },   // PRINT_AUTO_V1
                    }, d.title || d.file_name || trf('Документ #{id}', { id: d.id })),
                        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', marginTop: '3px' } },
                            h('span', { class: 'muted', style: { fontSize: '12.5px' } }, DOC_TYPE_RU[d.doc_type] || d.doc_type || ''),
                            // LAB_DOC_PENDING_V1 — статус виден в списке: «Не
                            // готов» это ответ на вопрос пациента у стойки.
                            d.st ? Tag(d.st.label, { kind: d.st.kind, dot: true }) : null,
                            // PATIENT_FILE_ATTACH_V1 — состояние документа
                            // видно НЕ ОТКРЫВАЯ его: отозван (запись осталась,
                            // содержимое закрыто) и «файла нет на этом
                            // компьютере» (он в другом здании или потерян при
                            // восстановлении). Второе — прямой ответ на то,
                            // почему ссылка не работает.
                            d.voided_at ? Tag('Отозван', { kind: 'crit', dot: true }) : null,
                            (!d.voided_at && d.file_path && d.file_available === false)
                                ? Tag('Файла нет на этом компьютере', { kind: 'warn', dot: true }) : null)),
                    h('td', null, rowSvc(d) || '—'),
                    h('td', null, rowDoc(d) || '—'),
                    h('td', { class: 'num', style: { fontSize: '12.5px' } }, d.created_at ? fmtDateTime(d.created_at) : '—'),
                    h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
                        h('button', {
                            class: 'btn btn-outline btn-sm', type: 'button', title: 'Печать',
                            onclick: () => openRow(d),
                        }, Icon('Print', { size: 13 }), ' Печать'),
                        historyBtn(d),   // DOC_HISTORY_V1
                        // PATIENT_TAB_ACCESS_V1 — отзыв документа требует уровня
                        // «Удаление» на вкладке «Документы»; сервер проверяет то же
                        // (rpc patient_card_doc_void).
                        //
                        // PATIENT_FILE_ATTACH_V1 — кнопка ОТЗЫВАЕТ, а не удаляет:
                        // строка остаётся в карте (серая, с именем того, кто
                        // отозвал), файл остаётся на диске, документ перестаёт
                        // открываться. Так этот продукт поступает со всеми
                        // клиническими записями — отметку медсестры гасят,
                        // счёт аннулируют, результат анализа не стирают вовсе.
                        (d._lab || d._ws || d.voided_at || !tabDelete('docs')) ? null : h('button', {
                            class: 'btn btn-outline btn-sm', type: 'button', title: 'Отозвать документ',
                            style: { marginLeft: '6px', color: 'var(--crit-600, #dc2626)' },
                            onclick: async () => {
                                if (!confirm(trf('Отозвать документ «{name}»? Он останется в карте, но перестанет открываться.',
                                    { name: d.title || d.file_name || d.id }))) return;
                                const { error: delErr } = await supabase.rpc('patient_card_doc_void',
                                    { patient_id: patient.id, document_id: d.id });
                                if (delErr) { toast(trf('Не удалось отозвать: {msg}', { msg: rpcMsg(delErr) }), 'fail'); return; }
                                toast('Документ отозван.');
                                await reload();
                            },
                        }, Icon('Trash', { size: 13 }))),
                ));
            }
            listEl.appendChild(h('table', { class: 'tbl' },
                h('thead', null, h('tr', null,
                    h('th', null, 'Документ'), h('th', null, 'Услуга'), h('th', null, 'Врач'),
                    h('th', null, 'Дата'), h('th', null, ''))),
                tbody,
            ));
        }
        paintList();
        return wrap;
    }

    // ---------------------------------------------------------------------
    // STAT_CELLS_CLICK_V1 — shared info-modal chrome for the cell histories.
    // ---------------------------------------------------------------------
    function infoModal(title, icon, bodyEls, footEls, width = 640) {
        const overlay = h('div', { class: 'modal' });
        const close = () => overlay.remove();
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: width + 'px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon(icon, { size: 16 }), ' ', title),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' }, ...bodyEls),
            h('footer', { class: 'modal-foot' },
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'),
                h('span', { class: 'grow' }),
                ...(footEls || [])),
        ));
        document.body.appendChild(overlay);
        return { close };
    }

    // ---- Страховка: current payer + policies, with a change control ----
    async function openInsuranceModal() {
        const p = patient;
        let payers = [];
        // INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — программу и номер полиса записывают в карту
        // здесь: мастер визита и касса подставят их сами. Прежде окно программы только перечисляло.
        let policies = [];
        let policiesError = null;
        try {
            const [py, pp] = await Promise.all([
                supabase.from('payers').select('id, name, kind').eq('active', true).order('name'),
                supabase.from('payer_policies').select('id, name, payer_id, coverage_percent, active').order('name'),
            ]);
            payers = py.data || [];
            policies = pp.data || [];
            policiesError = pp.error ? (pp.error.message || String(pp.error)) : null;
        } catch (e) { policiesError = (e && e.message) || String(e); }

        const sel = h('select', null,
            h('option', { value: '' }, '— Самооплата (без страховки) —'),
            ...payers.map(py => h('option', { value: py.id, selected: p.payer_id === py.id }, py.name)));
        sel.value = payers.some(py => py.id === p.payer_id) ? String(p.payer_id) : '';

        const policiesEl = h('div', { class: 'muted', style: { fontSize: '12.5px', minHeight: '20px' } });
        let policyId = defaultPolicyId(policies, p.payer_id, p.payer_policy_id);
        const noInp = h('input', { type: 'text', value: p.insurance_policy_number || '', 'data-card-policy-no': '' });
        const noField = field('Номер полиса', noInp);
        function showPolicies() {
            clear(policiesEl);
            const pid = Number(sel.value);
            noField.style.display = pid ? '' : 'none';
            if (!pid) { policiesEl.textContent = payers.length ? '' : tr('Плательщики не настроены (Настройки → Плательщики).'); return; }
            const fld = payerPolicyField({ policies, payerId: pid, value: policyId, error: policiesError, onChange: (v) => { policyId = v; showPolicies(); } });
            if (fld) policiesEl.appendChild(fld);
            else policiesEl.textContent = tr('У плательщика нет активных полисов.');
        }
        sel.addEventListener('change', () => { policyId = defaultPolicyId(policies, sel.value, p.payer_policy_id); showPolicies(); });
        showPolicies();

        const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Сохранить');
        const m = infoModal('Страховка', 'ID', [
            field('Плательщик', sel),
            policiesEl,
            noField,
        ], [saveBtn]);
        saveBtn.addEventListener('click', async () => {
            saveBtn.disabled = true;
            saveBtn.textContent = tr('Сохраняем…');
            try {
                // PATIENT_TAB_ACCESS_V1 — правка карточки = «Изменение» вкладки
                // «Деталь»; проверяет сервер (rpc patient_card_save).
                const { error } = await supabase.rpc('patient_card_save',
                    { patient_id: p.id, values: sel.value
                        ? { payer_id: Number(sel.value), payer_policy_id: policyId && policyId !== NO_POLICY ? Number(policyId) : null, insurance_policy_number: String(noInp.value || '').trim() || null }
                        : { payer_id: null, payer_policy_id: null } });
                if (error) { toast(rpcMsg(error), 'fail'); saveBtn.disabled = false; saveBtn.textContent = tr('Сохранить'); return; }
                toast('Сохранено');
                m.close();
                await reload();
            } catch (e) {
                toast(trf('Не удалось сохранить: {msg}', { msg: (e && e.message) || e }), 'fail');
                saveBtn.disabled = false;
                saveBtn.textContent = tr('Сохранить');
            }
        });
    }

    // CASHBACK_LIMIT_V1 — строка ведомости: дата, что, сумма со знаком, остаток.
    const ledgerRow = (t, label, amountText, color, rest, voided) => h('div', { class: 'pc-ledger' },
        h('span', { class: 'muted num' }, t ? fmtDateTime(t) : '—'),
        h('span', { class: 'pc-ledger-what' + (voided ? ' voided' : '') }, label),
        h('span', { class: 'num pc-ledger-sum', style: { color } }, amountText),
        h('span', { class: 'num muted pc-ledger-rest' }, rest || ''));
    const signed = (v) => (v < 0 ? '−' : '+') + fmtPrice(Math.abs(v));
    const ledgerTitle = (text) => h('div', { class: 'pc-ledger-title' }, text);

    // Баланс пациента одним ответом сервера. Отказ не рисуется нулём (V3120_FIX).
    async function loadWallet() {
        try { return { bal: (await rpcDeposits('deposit_balance', { patient_id: patient.id })) || {}, refused: null }; }
        catch (e) { return { bal: {}, refused: (e && (e.code === 'forbidden' || e.status === 403)) ? 'forbidden' : 'failed' }; }
    }
    const refusedText = (why) => [Icon('Lock', { size: 12 }), ' ', why === 'forbidden' ? tr('нет доступа') : tr('не удалось загрузить')];

    // ---- Кэшбэк: сколько на балансе, откуда и куда ушёл, по какому правилу ----
    // CASHBACK_LIMIT_V1 — окно всегда писало «0 сум» и «начислений нет»: его
    // сделали до серверного начисления и к журналу баланса не подключили.
    async function openCashbackModal() {
        const { bal, refused } = await loadWallet();
        if (refused) {
            infoModal('Кэшбэк · история', 'Coins', [h('div', { class: 'empty' }, ...refusedText(refused))]);
            return;
        }
        const events = cashbackEvents(bal.rows);
        const rule = bal.cashback_rule;
        const limit = cashbackLimitText(rule, fmtPrice);
        const left = Number(bal.cashback) || 0;

        infoModal('Кэшбэк · история', 'Coins', [
            h('div', { class: 'pc-wallet-top' },
                h('div', { class: 'num pc-wallet-big' }, trf('{sum} сум', { sum: fmtPrice(left) })),
                h('div', { class: 'muted' }, events.length
                    ? (left > 0 ? 'Кэшбэк на балансе — им можно оплатить услуги.' : 'Кэшбэка на балансе нет: он потрачен или снят.')
                    : 'Начислений пока нет — история кэшбэка появится здесь после первых начислений.'),
                Number(bal.debt) > 0
                    ? h('div', { style: { fontWeight: 700, color: 'var(--crit-600)' } }, trf('Долг по кэшбэку: {sum} сум', { sum: fmtPrice(bal.debt) }))
                    : null),
            events.length
                ? h('div', { class: 'pc-ledger-list' }, ...events.map((e) =>
                    ledgerRow(e.t, e.label, signed(e.amount), e.amount < 0 ? 'var(--ink-900)' : 'var(--ok-700)')))
                : null,
            // Правило одно — то, которое действует для этого пациента (группа → «для всех»).
            ledgerTitle('Правило для этого пациента'),
            rule
                ? h('div', { class: 'pc-rule' },
                    h('div', null, h('b', null, rule.name || ''), ' ', trf('— возвращается {p}% от оплаты', { p: rule.percent })),
                    h('div', { class: 'muted' }, limit
                        ? trf('Кэшбэком можно оплатить {limit}.', { limit })
                        : tr('Трата кэшбэка не ограничена.')))
                : h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                    'Правила кэшбэка не настроены (Настройки → Кэшбэк).'),
        ].filter(Boolean), [], 760);
    }

    // ---- Баланс счёта: the full invoice/payment ledger with running debt ----
    async function openBalanceModal() {
        // PATIENT_TAB_ACCESS_V1 — оплаты приезжают вместе с картой, через дверь
        // вкладки «Счёт»; отдельного запроса в /api/db у ведомости больше нет.
        const numById = new Map(invoices.map(i => [i.id, i.invoice_number || ('#' + i.id)]));
        // CASHBACK_LIMIT_V1 — оплата с баланса и картой называлась кодом («wallet»).
        const METHOD_RU = { cash: 'наличные', card: 'карта', transfer: 'перевод', acquiring: 'эквайринг', wallet: 'с баланса', gift_card: 'подарочная карта' };

        const events = [];
        for (const inv of invoices) {
            const voided = inv.status === 'void' || inv.status === 'refunded';
            events.push({
                t: inv.created_at, kind: 'invoice', voided,
                label: trf('Счёт {no}', { no: inv.invoice_number || ('#' + inv.id) }) + (voided ? ' · ' + tr('отменён') : ''),
                amount: Number(inv.total_amount || 0),
            });
        }
        for (const pay of payRows) {
            events.push({
                t: pay.paid_at, kind: 'payment',
                label: (Number(pay.amount) < 0
                    ? trf('Возврат · {method}', { method: pay.method === 'wallet' ? tr('на баланс') : tr(METHOD_RU[pay.method] || pay.method) })
                    : trf('Оплата · {method}', { method: tr(METHOD_RU[pay.method] || pay.method) })) + ' · ' + (numById.get(pay.invoice_id) || ''),
                amount: Number(pay.amount || 0),
            });
        }
        events.sort((a, b) => new Date(a.t || 0) - new Date(b.t || 0));

        let totalBilled = 0, totalPaid = 0;
        const rows = [];
        let running = 0;
        for (const ev of events) {
            if (ev.kind === 'invoice') {
                if (!ev.voided) { running += ev.amount; totalBilled += ev.amount; }
            } else {
                running -= ev.amount;
                totalPaid += ev.amount;
            }
            rows.push(ledgerRow(ev.t, ev.label, signed(ev.kind === 'payment' ? -ev.amount : ev.amount),
                ev.kind === 'payment' ? 'var(--ok-700)' : (ev.voided ? 'var(--ink-400)' : 'var(--ink-900)'),
                trf('долг {sum}', { sum: fmtPrice(Math.max(running, 0)) }), ev.voided));
        }
        const debt = Math.max(totalBilled - totalPaid, 0);

        const sums = h('div', { class: 'row', style: { gap: '16px', flexWrap: 'wrap', fontSize: '12.5px', marginBottom: '10px' } },
            h('span', null, 'Выставлено: ', h('b', { class: 'num' }, fmtPrice(totalBilled), ' сум')),
            h('span', null, 'Оплачено: ', h('b', { class: 'num', style: { color: 'var(--ok-700)' } }, fmtPrice(totalPaid), ' сум')),
            h('span', null, 'Долг: ', h('b', { class: 'num', style: { color: debt > 0 ? 'var(--crit-600)' : 'var(--ok-700)' } }, fmtPrice(debt), ' сум')),
        );

        // DEPOSIT_V1 — депозит живёт здесь же. «Баланс счёта» — то место, куда
        // идут за вопросом «сколько денег у этого пациента», и предоплата — часть
        // ответа: счета показывают, сколько он ДОЛЖЕН, депозит — сколько уже внёс.
        //
        // V3120_FIX — ОТКАЗ НЕ РИСУЕТСЯ НУЛЁМ. Здесь стоял пустой catch, и
        // роль, которой сервер депозиты не показывает, видела «Депозит 0 сум» —
        // ответ «денег нет», хотя правда «вам не видно». Регистратура повторила
        // бы этот ноль пациенту. Теперь отказ назван, а взнос не предлагается.
        const { bal, refused: balRefused } = await loadWallet();
        const pending = balRefused ? [] : (bal.rows || []).filter(d => d.status === 'pending');

        const depLine = h('div', {
            style: {
                display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
                marginTop: '12px', padding: '11px 13px', borderRadius: '10px',
                background: 'var(--primary-25, #f2faf8)', border: '1px solid var(--primary-200, #b6e2d6)',
            },
        },
            // CASHBACK_LIMIT_V1 — на балансе лежит не только депозит: кэшбэк и
            // возвращённые оплаты тоже. «Депозит (предоплата)» называл их чужим именем.
            h('span', { style: { fontSize: '12.5px', color: 'var(--ink-700)' } }, 'На балансе пациента:'),
            balRefused
                ? h('span', { class: 'muted', style: { fontSize: '12.5px' } }, ...refusedText(balRefused))
                : h('b', { class: 'num', style: { fontSize: '15px', color: 'var(--primary-700)' } }, fmtPrice(bal.balance), ' сум'),
            !balRefused && Number(bal.cashback) > 0
                ? h('span', { class: 'muted', style: { fontSize: '12.5px' } },
                    trf('из них кэшбэк: {sum} сум', { sum: fmtPrice(bal.cashback) }))
                : null,
            // Заведённый, но не принятый кассой депозит — не деньги. Показываем
            // отдельно, иначе регистратура ждала бы, что баланс уже вырос.
            pending.length
                ? h('span', { class: 'muted', style: { fontSize: '12.5px' } },
                    '· ', trf('ждёт приёма кассой: {sum} сум', { sum: fmtPrice(pending.reduce((n, d) => n + Number(d.amount || 0), 0)) }))
                : null,
            // Четвёртая проверка денег, I1 — долг по кэшбэку: кэшбэк за
            // возвращённую оплату был потрачен, новые деньги сначала закрывают долг.
            !balRefused && Number(bal.debt) > 0
                ? h('span', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--crit-600)' } },
                    trf('Долг по кэшбэку: {sum} сум', { sum: fmtPrice(bal.debt) }))
                : null);

        const depBtn = balRefused ? null : h('button', { class: 'btn btn-primary btn-sm', type: 'button' },
            Icon('Wallet', { size: 13 }), ' Внести депозит');

        // CASHBACK_LIMIT_V1 — движение баланса: кэшбэк, депозиты, возвраты и траты.
        // Прежде окно называло сумму на балансе, но не говорило, откуда она.
        const moves = balRefused ? [] : walletEvents(bal.rows);
        const modal = infoModal('Баланс счёта · история расчётов', 'Wallet', [
            sums,
            depLine,
            h('div', { style: { maxHeight: '52vh', overflow: 'auto' } },
                moves.length ? ledgerTitle('Движение баланса') : null,
                ...moves.map((e) => ledgerRow(e.t, e.label, signed(e.amount), e.amount < 0 ? 'var(--ink-900)' : 'var(--ok-700)',
                    trf('на балансе {sum}', { sum: fmtPrice(e.left) }))),
                moves.length && rows.length ? ledgerTitle('Счета и оплаты') : null,
                ...(rows.length ? rows : [h('div', { class: 'empty' }, 'Счетов и оплат пока нет.')])),
        ], depBtn ? [depBtn] : [], 760);
        if (depBtn) depBtn.addEventListener('click', () => { modal.close(); openDepositModal(); });
    }

    // DEPOSIT_V1 — форма взноса. Регистратура вводит только СУММУ: денег она не
    // принимает, строка уходит кассе в статусе «ждёт приёма» и становится
    // балансом лишь после того, как кассир возьмёт деньги.
    //
    // DEPOSIT_METHOD_BY_CASHIER_V1 — выбора способа здесь больше НЕТ. Чем
    // пациент заплатит, знает только тот, кто принял деньги: по дороге к окошку
    // передумывают. Регистратура, называя способ заранее, лишь угадывала — а
    // касса потом сверяла ящик с этой догадкой.
    function openDepositModal() {
        // V3120_FIX — ОДНО ОКНО = ОДИН ДЕПОЗИТ. Ключ рождается при открытии окна
        // и едет с каждым нажатием «Отправить в кассу»: двойной щелчок или
        // повтор после обрыва связи сервер узнаёт по ключу и второй депозит не
        // заводит (idempotency_key, create_deposit).
        // V3120_FINAL (I1) — ключ живёт до УДАЧНОЙ отправки: после неё — новый
        // (сервер отвечает прежней квитанцией, только если форма та же).
        let idempotencyKey = newIdempotencyKey();
        const amountInp = h('input', { type: 'number', min: '0', step: '1000', placeholder: '0' });
        const noteInp = h('input', { type: 'text', placeholder: 'Комментарий (необязательно)' });
        const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Отправить в кассу');

        const m = infoModal('Внести депозит', 'Wallet', [
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '4px' } },
                'Деньги принимает касса — она же выбирает способ оплаты. Депозит появится в «Приём оплат» и станет балансом пациента после приёма.'),
            field('Сумма, сум', amountInp),
            field('Комментарий', noteInp),
        ], [saveBtn]);

        saveBtn.addEventListener('click', async () => {
            const amount = Math.round(Number(amountInp.value) || 0);
            if (!(amount > 0)) { toast('Введите сумму депозита.', 'fail'); amountInp.focus(); return; }
            saveBtn.disabled = true;
            saveBtn.textContent = tr('Отправляем…');
            try {
                const res = await rpcDeposits('create_deposit', {
                    patient_id: patient.id, amount, notes: noteInp.value.trim(),
                    idempotency_key: idempotencyKey,   // V3120_FIX
                });
                idempotencyKey = newIdempotencyKey();
                const num = (res && res.deposit && res.deposit.deposit_number) || '';
                m.close();
                toast(trf('Депозит {no} на {sum} сум отправлен в кассу.', { no: num, sum: fmtPrice(amount) }), 'ok');
                import('./receipt-print.js?v=rp1').then((rp) => rp.printSlip(printableSheet, { kind: 'deposit', deposit: (res && res.deposit) || { deposit_number: num, amount, status: 'pending' }, patient })).catch(() => {});   // V3120_FIX — квитанция: депозит ждёт оплаты в кассе
                reload();
            } catch (e) {
                toast(trf('Не удалось создать депозит: {msg}', { msg: (e && e.message) || e }), 'fail');
                saveBtn.disabled = false;
                saveBtn.textContent = tr('Отправить в кассу');
            }
        });
        amountInp.focus();
    }

    // V3120_FIX — ключ идемпотентности: 8–80 символов [A-Za-z0-9_-].
    // crypto.randomUUID есть только в «безопасном контексте» (https или
    // localhost), а клиника открывает программу по http://<IP в сети> —
    // поэтому запасной путь через getRandomValues, который есть везде.
    function newIdempotencyKey() {
        try { if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID(); } catch (_) { /* ниже запасной путь */ }
        const b = new Uint8Array(16);
        try { globalThis.crypto.getRandomValues(b); } catch (_) { for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256); }
        return 'dep-' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    }

    async function rpcDeposits(name, args) {
        const { data, error } = await supabase.rpc(name, args || {});
        // V3120_FIX — код отказа едет с ошибкой: «нет доступа» и «сбой» — разные ответы.
        if (error) { const err = new Error(error.message || 'RPC failed'); err.code = error.code; throw err; }
        return data;
    }

    // ---------------------------------------------------------------------
    // «Отметки» modal — edits notes + allergies + chronic conditions.
    // ---------------------------------------------------------------------
    function openNotesModal() {
        const p = patient;
        const overlay = h('div', { class: 'modal' });
        const close = () => overlay.remove();
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

        const notesInp = h('textarea', { rows: '3' });
        notesInp.value = p.notes || '';
        const allergiesInp = h('textarea', { rows: '2', placeholder: 'через запятую' });
        allergiesInp.value = p.allergies || '';
        const chronicInp = h('textarea', { rows: '2', placeholder: 'через запятую' });
        chronicInp.value = p.chronic_conditions || '';

        const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Сохранить');
        saveBtn.addEventListener('click', async () => {
            saveBtn.disabled = true;
            saveBtn.textContent = tr('Сохраняем…');
            try {
                const { error } = await supabase.rpc('patient_card_save', { patient_id: p.id, values: {
                    notes: notesInp.value.trim(),
                    allergies: allergiesInp.value.trim(),
                    chronic_conditions: chronicInp.value.trim(),
                } });
                if (error) { toast(rpcMsg(error), 'fail'); saveBtn.disabled = false; saveBtn.textContent = tr('Сохранить'); return; }
                toast('Сохранено');
                close();
                await reload();
            } catch (e) {
                toast(trf('Не удалось сохранить: {msg}', { msg: (e && e.message) || e }), 'fail');
                saveBtn.disabled = false;
                saveBtn.textContent = tr('Сохранить');
            }
        });

        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '520px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('Flag', { size: 16 }), ' Отметки и заметки'),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                field('Заметка', notesInp),
                field('Аллергии', allergiesInp),
                field('Хронические состояния', chronicInp),
            ),
            h('footer', { class: 'modal-foot' },
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'),
                h('span', { class: 'grow' }),
                saveBtn),
        ));
        document.body.appendChild(overlay);
        notesInp.focus();
    }

    // ---------------------------------------------------------------------
    // Edit patient modal — PATIENT_EDIT_REG_V1: компактно и в стиле формы
    // регистрации (те же нумерованные секции, русские подписи, флаг-телефон,
    // чипы пола), вместо прежней разъехавшейся англоязычной сетки.
    // ---------------------------------------------------------------------
    function openEditModal() {
        const p = patient;
        if (!p) return;
        // PATIENT_FORM_ONE_V1 — то же окно, что при заведении (владелец: «make
        // the window and the fields similar»). Старая укороченная форма ниже
        // больше не вызывается и оставлена только до следующей чистки.
        import('./patient-create-modal.js').then((mod) => mod.openPatientEditModal(p, { onSaved: () => reload() }))
            .catch((e) => toast(trf('Не удалось открыть окно: {msg}', { msg: (e && e.message) || e }), 'fail'));
        return;
    }
    // eslint-disable-next-line no-unused-vars
    function openEditModalLegacy() {
        const p = patient;
        if (!p) return;

        const overlay = h('div', { class: 'modal' });
        const close = () => overlay.remove();
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

        const lastInp   = h('input', { type: 'text', value: p.last_name || '' });
        const firstInp  = h('input', { type: 'text', value: p.first_name || '' });
        const midInp    = h('input', { type: 'text', value: p.middle_name || '' });
        // DATE_LIMITS_V1 — верхняя граница живёт НА ПОЛЕ: родиться завтра
        // нельзя, и поле скажет это само. Общее правило «не в будущем» из
        // календарного поля убрано — оно доставалось и сроку годности.
        const dobInp    = h('input', { type: 'date', max: todayIso(), value: (p.date_of_birth || '').slice(0, 10) });
        let genderVal   = ['male', 'female', 'other'].includes(p.gender) ? p.gender : 'other';
        const genderChips = radioChips('__edit_gender',
            [['male', 'Мужской'], ['female', 'Женский'], ['other', 'Другое']],
            () => genderVal, (v) => { genderVal = v; }, { nowrap: true, label: 'Пол' });   // V3120_FIX — подпись группы (было «__edit_gender» в aria-label)
        const bloodInp  = h('input', { type: 'text', value: p.blood_type || '', placeholder: 'напр. O(I) Rh+' });
        // Телефоны — тот же контрол с флагом/группировкой, что в регистрации.
        // PHONE_INPUT_V1 — контрол сам держит своё состояние: значение заводим
        // через .value, и обратно .value отдаёт '' пока в поле только «+998».
        const phoneWrap   = phoneInput('phone', '+998 90 961 00 04', { value: p.phone });
        const ecPhoneWrap = phoneInput('emergency_contact_phone', '+998 90 000 00 00', { value: p.emergency_contact_phone });
        const emailWrap = mailInput('email', 'name@example.com');
        const emailInp  = emailWrap.querySelector('input');
        emailInp.value = p.email || '';
        const nidInp    = h('input', { type: 'text', value: p.national_id || '', placeholder: '14 цифр', maxLength: '14' });
        const addrInp   = h('input', { type: 'text', value: p.address || '', placeholder: 'ул. Амира Темура 12, кв. 47' });
        const natInp    = h('input', { type: 'text', value: p.nationality || '' });
        const occInp    = h('input', { type: 'text', value: p.occupation || '' });
        const ecNameInp = h('input', { type: 'text', value: p.emergency_contact_name || '' });
        const allergiesInp = h('textarea', { rows: '2' });
        allergiesInp.value = p.allergies || '';   // <textarea> needs value set post-creation
        const chronicInp = h('textarea', { rows: '2' });
        chronicInp.value = p.chronic_conditions || '';

        const grid = (cols, ...kids) => h('div', { style: { display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: '14px', marginBottom: '14px' } }, ...kids);
        const span = (n, node) => { node.style.gridColumn = `span ${n}`; return node; };
        const section = (num, title, desc, ...body) => h('div', { class: 'form-section' },
            h('div', { class: 'form-section-head' },
                h('span', { class: 'num-step' }, num),
                h('h4', null, title),
                h('p', null, desc)),
            ...body);

        const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, Icon('Check', { size: 14 }), ' Сохранить');
        saveBtn.addEventListener('click', save);

        async function save() {
            const last  = lastInp.value.trim();
            const first = firstInp.value.trim();
            const mid   = midInp.value.trim();
            const fullName = [last, first, mid].filter(Boolean).join(' ').trim() || p.full_name;

            const values = {
                last_name: last, first_name: first, middle_name: mid,
                full_name: fullName,
                date_of_birth: dobInp.value || null,
                gender: genderVal,
                blood_type: bloodInp.value.trim(),
                phone: phoneWrap.value.trim(),
                email: emailInp.value.trim(),
                national_id: nidInp.value.trim(),
                address: addrInp.value.trim(),
                nationality: natInp.value.trim(),
                occupation: occInp.value.trim(),
                emergency_contact_name: ecNameInp.value.trim(),
                emergency_contact_phone: ecPhoneWrap.value.trim(),
                allergies: allergiesInp.value.trim(),
                chronic_conditions: chronicInp.value.trim(),
            };

            saveBtn.disabled = true;
            const prevLabel = saveBtn.textContent;
            saveBtn.textContent = tr('Сохранение…');
            try {
                const { error } = await supabase.rpc('patient_card_save', { patient_id: p.id, values });
                if (error) {
                    toast(rpcMsg(error), 'fail');
                    saveBtn.disabled = false;
                    saveBtn.textContent = prevLabel;
                    return;
                }
                toast('Сохранено.', 'ok');
                close();
                await reload();
            } catch (e) {
                toast(trf('Не удалось сохранить: {msg}', { msg: (e && e.message) || e }), 'fail');
                saveBtn.disabled = false;
                saveBtn.textContent = prevLabel;
            }
        }

        // modal-compact — MODAL_COMPACT_OPTOUT_V1: без него MODAL_FULLSCREEN_V1
        // растягивает карточку на весь экран (именно так прежняя форма и
        // разъезжалась во всю ширину).
        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '760px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('User', { size: 16 }), ' Редактирование карты пациента'),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body', style: { display: 'block' } },
                section('1', 'Личные данные', 'ФИО, дата рождения, пол, телефон',
                    grid(3,
                        field('Фамилия', lastInp), field('Имя', firstInp), field('Отчество', midInp),
                        field('Дата рождения', dobInp), field('Пол', genderChips), field('Группа крови', bloodInp)),
                    grid(2,
                        field('Номер телефона', phoneWrap), field('Email', emailWrap))),
                section('2', 'Контакты и документы', 'Адрес, ПИНФЛ, экстренная связь',
                    grid(3,
                        span(2, field('Адрес', addrInp)), field('ПИНФЛ', nidInp),
                        field('Национальность', natInp), field('Профессия', occInp), h('span'),
                        field('Экстренный контакт — имя', ecNameInp), span(2, field('Экстренный контакт — телефон', ecPhoneWrap)))),
                section('3', 'Медицинские отметки', 'Показываются в карте пациента',
                    grid(1,
                        field('Аллергии', allergiesInp),
                        field('Хронические заболевания', chronicInp))),
            ),
            h('footer', { class: 'modal-foot' },
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'),
                h('span', { class: 'grow' }),
                saveBtn),
        ));
        document.body.appendChild(overlay);
        lastInp.focus();
    }
}
