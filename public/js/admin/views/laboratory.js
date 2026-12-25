// Laboratory (LIS) — LAB_HANDLING_V1 — the full lab handling workflow
// (design doc 2026-08-08), replacing the LABS_UI_V1 single-value stub.
//
// The state machine, on visit_services.status (TEXT, no CHECK — the two
// lab-only values 'collected' and 'resulted' are new to the local vocabulary):
//
//   added        «Ожидает оплату»   (invoice raised, cashier not paid yet)
//   queued       «Проба взята»      → stamps sample_collected_at
//   collected    «В работу»         → status = in_progress
//   (LAB_STATUS_TICKS_V1: both — and «Вернуть в забор» — from the tick bar under
//   the patient, for every ticked analysis at once; labels — «Штрих-код»)
//   in_progress  «Результаты…»      → panel-driven entry modal → resulted
//   resulted     «Проверить и выдать» → verified_by/at on results + row,
//                                       status = completed, branded report
//   completed    static «Выдан» + reprint
//
// added→queued happens in the cashier (record_payment flips invoiced lines to
// 'queued'), so the lab queue lights up the moment the счёт is paid.
// RELEASE_SELECT_V1 (3.25.0, owner: «booked should not appear in the lab list») —
// unreleased lines ('added': booked, unpaid, or not ticked by the cashier on a
// partial payment / debt) are not read at all: the list starts at 'queued'
// (LAB_OPEN_STATUSES). The «Не оплачено» tab is gone with them.
//
// Result entry is panel-driven: lab_panels.service_id links the billable
// service to its panel, lab_panel_analytes carries units, decimals and
// reference ranges (incl. sex-specific _m/_f). A lab service without a panel
// falls back to a single-value form fed by services.ref_low/high/ref_text.
// Each analyte writes ONE lab_results row (parameter = analyte name), with
// the resolved numeric range stored on the row (ref_low/ref_high, mig 041).
//
// Verified results reach the patient card automatically: the card's
// «Документы» tab derives «Результаты анализов» entries from lab_results
// (PATIENT_DOCS_CLINICAL_V1) — no duplicate visit_documents row is written.
//
// Accession number on screens and documents: LAB-<visit_service id, 6 digits>; the
// tube label's barcode is the id alone, 8 digits (LAB_BARCODE_DIGITS_V1), via lab-barcode.js
// (Code128-B, CSP-safe); reports print through the branded printableSheet.

import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, Tag, fmtDate, fmtDateTime, field, avColor, initials } from '../ui.js';
import { sectionHero } from './section-hero.js';   // SECTION_HERO_V1 — баннер клинического раздела
import { tr, trf } from '../i18n.js';   // I18N_COVERAGE_V1 — перевод СНАЧАЛА, подстановка ПОТОМ
import { printBarcodeLabel, printBarcodeLabels } from './lab-barcode.js';   // LAB_TUBE_LABEL_V1 — этикетки визита одним окном печати
import { tubeGroups, tubeDeviceMap, tubeLabelStamp, shortTestName, BARE_ID_MAX_AGE_DAYS } from './lab-tube.js';   // LAB_TUBE_LABEL_V1 — этикетка на пробирку (чистые правила); срок голого номера — ревью U11, L6
import { dayLabels } from './lab-tube.js';   // LAB_ONE_BARCODE_V1 — один номер на день визита
import { patientDayKey, lineLabelCode, tubeDay } from './lab-tube.js';   // LAB_PATIENT_BARCODE_V1 — один номер на пациента в день
import { dayLabelLine } from '../../shared/lab-day-label.js';   // LAB_ONE_BARCODE_V1 — скан этикетки дня в поиске
import { drawnAt } from '../../shared/lab-draw.js';   // LAB_LATER_DRAW_V1 — момент забора строки: одно правило с приёмом
import { labShownValue } from '../../shared/lab-round.js';   // LAB_ROUND_V1 — значение прибора до 2 знаков
import { loadRoundSetting as loadLabRound } from './lab-round-card.js';
import { panelMatrix, matrixGroupPart, cellName } from '../../shared/lab-matrix.js';   // LAB_MATRIX_PANEL_V1 — панель-таблица: лист ввода и бланк; TG_LAB_MATRIX_V1 — matrixGroupPart
import { labSignerData, labSignerNames } from './lab-signer.js';   // PRINT_PERFORMER_V1 — подпись бланка — подтвердивший   // LAB_ROUND_V1 — настройка клиники (не прочиталась — включена)
import { printableSheet } from './doc-settings.js?v=noqr1';   // same URL as patient-card/service-workspace (one instance)
import { canDelete, canEditLabPanels, hasActorRole } from '../permissions.js';   // LAB_PANELS_BY_SECTION_V1 — the gate IS lab-section access (same predicate as the sidebar)
import { mountLabPanels, LAB_BUILD } from './lab-panels.js?v=panelsv15';   // LAB_PANELS_BY_SECTION_V1 — the editor itself; this screen is its only home now · LIS_REAL_ANALYZERS_V1 — штамп · LAB_PANEL_DEDUP_V1 — v15
import { mountLabDevices, stopLabDevicesLive } from './lab-devices.js?v=lisfields10';   // LIS_INGEST_V1 — «Анализаторы»: приборы клиники, живая лента и лоток непринятых сообщений · LIS_REAL_ANALYZERS_V1 — штамп
// ?v= is required here, not decorative: this module gained selectOptionsFor, and a
// browser holding the older cached copy would fail the named import and blank the view.
import { pluralRu, groupLabRows, selectOptionsFor,
         labCardState, labPrimaryAction,
         LAB_TABS, LAB_STATUS_WORD, LAB_MOVES, LAB_STEP_BACK, labTabCounts, labMovePlan, labGroupKey } from './lab-grouping.js?v=labticks2';   // LAB_GROUP_V1 / LAB_SELECT_OPTIONS_V1 / LAB_CARD_V3 — pure helpers, unit-tested separately · LAB_STATUS_TICKS_V1 — вкладки, слова статусов, кнопки шага (новые имена — новый ?v=)
import { isLabService, deptKindMap, typeNameMap } from './lab-service.js';
// LAB_ONE_CLINIC_V1 — «лаборатория обслуживает всю клинику / только своё здание».
import { scopeQuery, normalizeLabScope, LAB_SCOPE_CLINIC, LAB_SCOPE_BUILDING, LAB_SCOPE_DEFAULT } from './lab-scope.js';
import { withoutRefundedIdle } from './lab-scope.js';   // REFUND_ANY_V1 — возвращённые строки без результата
import { REFUNDED_LINE_MARK } from '../../shared/refunded-line.js';   // REFUND_ANY_V1 (ревью B4) — метка строки
import { loadRefundedLineIds } from '../refunded-lines.js';   // REFUND_ANY_V1 (ревью B4) — один вопрос refunded_lines на все экраны
import { isAdminActor } from '../admin-actor.js';   // настройку клиники меняет администратор (сервер требует того же)
// ADMIN_ACT_AS_V1 (R3) — «Проверить и выдать» (verified_by) — подпись лаборанта:
// от чужого имени кнопки неактивны с подсказкой, сервер отказывает сам.
import { lockSignButton, refuseSignWhileActing } from '../act-as-client.js';
import { watchScreen, keepScroll } from '../live.js';   // LIVE_REFRESH_V1 — очередь лаборатории обновляется сама

// LIVE_AUDIT_FIX_V1 — ЗЕРКАЛО СЕРВЕРА. Результаты пишет и подтверждает только
// лаборатория или администратор (rpc/lab.js WRITE_ROLES, реестр lab_results).
// Врач и медсестра с выданным разделом «Лаборатория» видели «Внести
// результаты» / «Подтвердить» и получали отказ на сохранении — теперь они
// видят очередь и бланки, но не кнопки, которые сервер им не исполнит.
export const LAB_RESULT_ROLES = ['admin', 'lab'];
export function canWriteLabResults() { return hasActorRole(LAB_RESULT_ROLES); }
// LAB_PATIENT_ORIGIN_V1 — «откуда пациент» берётся оттуда же, откуда его берут
// кабинет врача и процедурная: из госпитализаций в койке.
import { IN_BED_STATUSES } from '../../shared/admission-status.js';
// LAB_ONE_SCREEN_V1 — тот же оттенок пациента, что в стационаре и в кабинете
// врача, и та же подгонка «в один экран», что у сводки.
import { pastelFor } from '../pastel.js';
import { fitViewport } from './dash-kpi.js';
import { labFlagCell, labPosCell, fmtDMY, labSexRu, labRefText, matchResultsToAnalytes, labAccession, labIssueDates, labMaxDate,
         namedRangeCell, ageYears, labBarcodeValue, labScanNumber } from './lab-doc.js?v=labshared1';   // LAB_BARCODE_DIGITS_V1
import { analyteIndex, resolveAnalyte, resolveAnalyteWhy, nk } from './lab-analyte-index.js?v=labshared1';   // LAB_BLANK_DESIGNED_V1
import { branchSyncButton } from './branch-sync-button.js';   // BRANCH_SYNC_HOURLY_V1
import { externalLabTag } from '../external-lab.js';   // EXTERNAL_LAB_V1 — только подпись, поведение очереди то же
import { tubeInfo } from '../tube-colors.js';   // TUBE_COLORS_V1 — цвет и имя пробирки строки, один перечень с окном услуги

function currentUser() {
    try { return (window.easymed && window.easymed.state && window.easymed.state.user) || {}; }
    catch (e) { return {}; }
}

// LAB_SHEET_HEAD_V1 — формат номера общий для лаборатории, карты и бота.
const accession = (vs) => labAccession(vs.id);
// Сколько ЗАКРЫТЫХ анализов держим в разделе. Открытые не ограничены вовсе.
const LAB_DONE_WINDOW = 2000;
const nowIso = () => new Date().toISOString().slice(0, 19) + 'Z';

// LAB_STATUS_TICKS_V1 — слово статуса строки — то же, что у её вкладки (LAB_STATUS_WORD):
// «Оплачен · к забору», «Результаты внесены» и «Выдан» на строке не совпадали со
// вкладками «Забор», «Результаты» и «Все».
const ST = {
    added:       { label: 'Ожидает оплату',              kind: '' },
    queued:      { label: LAB_STATUS_WORD.queued,      kind: 'warn' },
    collected:   { label: LAB_STATUS_WORD.collected,   kind: 'info' },
    in_progress: { label: LAB_STATUS_WORD.in_progress, kind: 'info' },
    resulted:    { label: LAB_STATUS_WORD.resulted,    kind: 'purple' },
    completed:   { label: LAB_STATUS_WORD.completed,   kind: 'ok' },
};

// LAB_UNPAID_TAB_V1 (2026-09-15) — «Открытые» is the lab's WORK: paid and
// waiting for collection, in work, or resulted. Unpaid lines ('added') are
// nothing the lab can act on, and on the owner's data 23 of them — a month
// old, their invoices re-issued or voided — sat in «Открытые · 41» forever.
// RELEASE_SELECT_V1 (3.25.0) — and now they are not in the list at all (owner:
// «booked should not appear in the lab list»): the read below starts at 'queued',
// and the «Не оплачено» tab that showed them is removed.
// LAB_STATUS_TICKS_V1 (2026-11-21) — вкладка на каждый статус и «Готово» (выданное);
// список и правило — lab-grouping.js LAB_TABS (проверяется без DOM).
const FILTERS = LAB_TABS;

// RELEASE_SELECT_V1 — что лаборатория читает как открытую работу: отпущенное кассой
// и дальше. Строки в смете ('added') сюда не попадают ни одной вкладкой.
export const LAB_OPEN_STATUSES = Object.freeze(['queued', 'collected', 'in_progress', 'resulted']);

// TUBE_COLORS_V1 (решение владельца 2026-12-24) — пробирка строки (services.tube_color):
// кружок цвета крышки и короткое имя из общего перечня (admin/tube-colors.js), тот же,
// что в окне услуги. Прежде здесь был свой, старый набор ключей (purple, blue…): ключ
// окна услуги «light_blue» рисовался серой точкой с самим словом. Старые ключи
// читаются (shared/tube-color-key.js); «Без пробирки» и своё слово клиники (из
// импорта) — пустой кружок пунктиром и имя / само слово.
export function tubePill(color) {
    const t = tubeInfo(color);
    if (!t) return null;
    const none = t.hex === 'none' || !t.hex;
    return h('span', { class: 'lab-tube-pill', 'data-tube': t.key, title: t.use || null,
        style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12.5px', color: 'var(--ink-600)' } },
        h('span', { 'aria-hidden': 'true', style: { width: '10px', height: '10px', borderRadius: '999px', flex: 'none', boxSizing: 'border-box',
            background: none ? 'transparent' : t.hex,
            border: none ? '1px dashed var(--ink-400, #9ca3af)' : '1px solid rgba(0,0,0,0.18)' } }),
        t.name);
}

const FLAG_KIND = { normal: 'ok', low: 'info', high: 'warn', abnormal: 'purple', critical: 'crit' };
const FLAG_RU = { normal: 'Норма', low: 'Ниже', high: 'Выше', abnormal: 'Аномально', critical: 'Критично' };
function flagTag(f) {
    if (!f) return h('span', { class: 'muted' }, '—');
    return Tag(FLAG_RU[f] || f, { kind: FLAG_KIND[f] || '', dot: true });
}

// -----------------------------------------------------------------------------
// State
// -----------------------------------------------------------------------------
const refs = { container: null, list: null, emptyEl: null, totalEl: null, filterWrap: null, searchInp: null, panelsHost: null, statsHost: null, periodWrap: null, scopeWrap: null, tabId: null };
const state = {
    rows: [],          // lab visit_services, newest first
    labelRows: [],     // LAB_LATER_DRAW_V1 (ревью R7, F1) — ВСЕ лабораторные строки очереди, до фильтра показа (возвращённые без результата — тоже): по ним — этикетки и номера, как у сервера
    patientMap: {},    // visit_id -> { visit_date, patient }
    inBed: new Set(),  // LAB_PATIENT_ORIGIN_V1 — patient_id тех, кто сейчас в койке
    resultsByVs: {},   // visit_service_id -> lab_results rows (all analytes)
    refundedIds: new Set(),   // REFUND_ANY_V1 (ревью B4) — номера строк «услуга возвращена» (метка lqItem)
    refundedKnown: true,      // LAB_TUBE_LABEL_V1 (ревью U11, L4) — false: rpc refunded_lines не ответил, возвраты не известны
    panelByService: {},// service_id -> lab_panels row
    slotsByService: {},// LAB_PANEL_DEDUP_V1 (ревью M2/L3) — service_id -> Map(имя показателя -> строк панели с этим именем)
    deviceByService: {},   // LAB_TUBE_LABEL_V1 — service_id -> прибор панели услуги (lab_panels.device_id), как у приёма
    profileByDevice: new Map(),   // LAB_LATER_DRAW_V1 (ревью R7, F3) — lab_devices.id -> profile (модель прибора), как у приёма
    analyzersKnown: true,  // LAB_LATER_DRAW_V1 (ревью R7, F3) — false: панели или приборы не прочитались — этикетки пробирок не печатаются
    resultsKnown: true,    // LAB_LATER_DRAW_V1 (ревью R7, F1) — false: результаты не прочитались — моменты забора по первому результату неизвестны, этикетки пробирок не печатаются
    deptKindById: {},  // department_id -> kind   (LAB_SERVICE_ROUTING_V1)
    typeNameById: {},  // service_type_id -> name (LAB_SERVICE_ROUTING_V1)
    filter: 'open',
    search: '',
    open: new Set(),   // LAB_QUEUE_ROWS_V1 — visit keys whose analyses are unfolded
    mode: 'queue',     // LAB_PANELS_MODE_V1 / LAB_STATS_V1 — 'queue' | 'panels' | 'stats'
    statsPeriod: '30d',
    statsData: null,   // LAB_STATS_XLSX_V1 — last painted stats, for the Excel export// LAB_STATS_V1 — the period chip in force ('today'|'7d'|'30d'|'all')
    // LAB_ONE_CLINIC_V1 — doc_settings.lab_scope, перечитывается на каждой
    // загрузке очереди: настройка приезжает из главного филиала со справочником,
    // и филиал должен подхватить её без перезапуска приложения.
    labScope: LAB_SCOPE_DEFAULT,
    picked: new Set(),   // LAB_DOC_SPLIT_V1 — отмеченные анализы карточек (подтвердить / напечатать только их)
    labRound: true,   // LAB_ROUND_V1 — «Округлять результаты анализаторов до 2 знаков» (doc_settings.lab_round_analyzer)
};

// LAB_ONE_CLINIC_V1 — две стороны переключателя в шапке очереди.
const LAB_SCOPES = [
    { key: LAB_SCOPE_CLINIC,   label: 'Всю клинику',
      title: 'Лаборатория обслуживает всю клинику: в очереди — заказы всех филиалов',
      done:  'Лаборатория обслуживает всю клинику' },
    { key: LAB_SCOPE_BUILDING, label: 'Своё здание',
      title: 'Лаборатория обслуживает только своё здание: заказы соседних филиалов сюда не попадают',
      done:  'Лаборатория обслуживает только своё здание' },
];

// LAB_PANELS_MODE_V1 — «Панели» is a MODE of Лаборатория, not a second sidebar
// entry: the technician stays in the section they already live in, and the
// module keeps one nav item and one tab. LAB_STATS_V1 adds the third side —
// usage statistics (counts only, NO money: revenue lives in Отчёты behind its
// own permissions, while THIS screen is open to every lab-section role).
const MODES = [
    { key: 'queue',   label: 'Очередь' },
    { key: 'panels',  label: 'Панели'  },
    { key: 'stats',   label: 'Статистика' },
    // LIS_INGEST_V1 — четвёртая сторона: техника лаборатории. Живёт здесь, а не
    // в Настройках, по тому же решению владельца, что увело сюда «Панели».
    { key: 'devices', label: 'Анализаторы' },
];

// LAB_STATS_V1 — the four periods the server's lab_usage_stats validates.
// Default 30 дней (owner's choice). Same chip idiom as the queue filters.
const STAT_PERIODS = [
    { key: 'today', label: 'Сегодня'  },
    { key: '7d',    label: '7 дней'   },
    { key: '30d',   label: '30 дней'  },
    { key: 'all',   label: 'Всё время' },
];

export async function renderLaboratory(container, ctx = {}) {
    refs.container = container;
    refs.tabId = ctx.tabId || null;   // HASH_SUBROUTE_V1 — needed to report the mode back to the shell
    state.filter = 'open';
    state.search = '';
    state.statsPeriod = '30d';   // LAB_STATS_V1 — every visit starts on the default period
    // LAB_PANELS_MODE_V1 / LAB_STATS_V1 — the mode comes out of the URL:
    // admin.js hands '#labs/panels' / '#labs/stats' over as payload.sub, so a
    // reload or a pasted link opens the mode it names instead of always
    // dropping the user back on the queue.
    // Gated exactly like the switch itself — a role without lab-section access
    // gets the queue no matter what the address bar asks for (defence in depth:
    // the shell's isRouteAllowed('labs') already refused such a role the view).
    const sub = ctx.payload && ctx.payload.sub;
    state.mode = ((sub === 'panels' || sub === 'stats' || sub === 'devices') && canEditLabPanels()) ? sub : 'queue';
    if (liveStop) { liveStop(); liveStop = null; }   // LIVE_REFRESH_V1 — новое открытие раздела — своя подписка
    mount();
    await paintMode();
    liveStop = watchScreen({ root: container, screen: 'laboratory', reload: onLabLive });   // LIVE_REFRESH_V1
}

// LIVE_REFRESH_V1 (3.22.0, владелец 2026-11-08) — ОЧЕРЕДЬ ЛАБОРАТОРИИ ОБНОВЛЯЕТСЯ САМА.
// Новый заказ, оплата (касса отпускает пробу), возврат строки и результат с анализатора
// появлялись только по «Обновить». Раздел подписан на поток изменений (live.js, правило
// 'laboratory' в live-relevance.js) и перечитывает очередь тихо — fetchAndPaint({ quiet }):
// без «Загрузка…», фильтр, поиск, раскрытые карточки (state.open), отмеченные анализы
// (state.picked) и прокрутка на месте; сбой сети — прежняя очередь без уведомления. Под
// открытым окном (забор, ввод и проверка результатов — все .modal) и с курсором в поле
// раздела — ждёт (правило занятости live.js). «Панели», «Статистика», «Анализаторы» не
// перечитываются (у «Анализаторов» своя живая лента); вернутся в очередь — она читается
// заново и так.
let liveStop = null;
function onLabLive({ canSwap = null } = {}) {   // canSwap — ревью M4 (3.22.0)
    if (state.mode !== 'queue' || !refs.list) return null;
    return fetchAndPaint({ quiet: true, canSwap });
}

// Paints the body the current mode needs. The queue, the panel editor and the
// statistics are three different screens sharing one page head, so nothing
// here is shared beyond that head — mount() decides which body exists, this
// decides what fills it.
async function paintMode() {
    // LIS_INGEST_V1 — живая лента «Анализаторов» опрашивает сервер, пока экран
    // открыт; уходя с вкладки, опрос обязан прекратиться. Иначе лаборант,
    // походив по разделу, оставил бы за собой несколько работающих опросов.
    if (state.mode !== 'devices') stopLabDevicesLive();
    if (state.mode === 'panels') await mountLabPanels(refs.panelsHost);
    else if (state.mode === 'devices') await mountLabDevices(refs.panelsHost);   // LIS_INGEST_V1
    else if (state.mode === 'stats') await paintStats();
    else await fetchAndPaint();
}

// LAB_PANELS_MODE_V1 — switching mode rebuilds the head (the segmented control
// has to move its «on» state and the queue's search/filter/refresh have no
// meaning in the other modes) and then repaints the body.
async function setMode(mode) {
    if (state.mode === mode) return;
    // Defence in depth: the button is not rendered for a role without the right,
    // but a mode setter that trusts its own UI is one refactor away from being
    // the hole. The permission is re-checked here too. The rule is the same
    // for panels AND stats: lab-section access is the one gate (the server
    // re-checks it again in lab_usage_stats / the panel-table ACL).
    if (mode !== 'queue' && !canEditLabPanels()) return;
    state.mode = mode;
    syncModeUrl();
    mount();
    await paintMode();
}

// URL reflects state (web-interface-guidelines): the mode lives in the address,
// so F5 keeps it and a colleague can be sent straight to it. replaceState, not
// pushState — flipping a mode inside one screen is not a new place for the Back
// button to return to, and a technician toggling twice should not have to press
// Back three times to leave Лаборатория.
function syncModeUrl() {
    try {
        if (typeof history === 'undefined' || !history.replaceState) return;
        // LAB_STATS_V1 — the sub IS the mode for every non-queue mode; the
        // queue is the bare '#labs'.
        const sub = state.mode === 'queue' ? null : state.mode;
        history.replaceState({ view: 'labs', payload: sub ? { sub } : null },
            '', '#labs' + (sub ? '/' + sub : ''));
        // Tell the shell too: the address bar alone is not enough, because
        // navigate() rewrites the hash from the TAB's payload the next time
        // anyone routes to Лаборатория.
        if (typeof window !== 'undefined' && typeof window.easymedSetTabSub === 'function') {
            window.easymedSetTabSub(refs.tabId, sub);
        }
    } catch (e) {
        // A hardened browser can refuse history writes; the mode still works,
        // it just stops being linkable. Never worth breaking the screen for.
    }
}

// LAB_PANELS_BY_SECTION_V1 — the two-way switch, for EVERY role that can open
// Лаборатория (owner: «who ever will have permission of the lab section will be
// able to edit the panels» — so a laborant needs zero settings-side
// configuration, and viewer-level lab access is enough). In practice the
// predicate is always true here — the shell refuses the route to anyone
// without labs — but the switch keeps asking the shared predicate rather than
// assuming it, so the two gates can never drift apart. The .seg-lg variant
// (admin-views.css) is the owner's «a little bit prominent»: a filled primary
// active side and a larger hit area, still the same one control.
// LAB_TABS_SYSTEM_V1 (2026-09-11) — владелец: «#labs … also the tabs of the
// lab». Четыре стороны раздела были крупной пилюлей рядом с заголовком —
// своим переключателем, каких в системе больше нет. Теперь это .tabs/.tab —
// тот же подчёркнутый ряд со значками, каким переключается кабинет врача
// (CABINET_TABS_SYSTEM_V1), и стоит он там же: под шапкой, отдельной строкой.
const MODE_ICONS = { queue: 'Flask', panels: 'Layers', stats: 'Chart', devices: 'Scan' };
function modeSwitch() {
    if (!canEditLabPanels()) return null;
    const wrap = h('div', { class: 'tabs lab-tabs', role: 'tablist', 'aria-label': 'Режим раздела' });
    for (const m of MODES) {
        const on = state.mode === m.key;
        wrap.appendChild(h('button', {
            type: 'button', role: 'tab',
            class: 'tab' + (on ? ' on' : ''),
            'aria-selected': on ? 'true' : 'false',
            onclick: () => setMode(m.key),
        }, Icon(MODE_ICONS[m.key] || 'Grid', { size: 15 }), h('span', { class: 'lab-tab-l' }, m.label)));
    }
    return wrap;
}

// -----------------------------------------------------------------------------
// Shell
// -----------------------------------------------------------------------------
// LAB_HEAD_ONE_V1 — ONE page head for BOTH modes, built here and only here.
//
// The head used to be assembled inline in mount() with per-mode conditionals
// in three places (marker span, subtitle, which actions exist), and the two
// renderings drifted into two different screens: the queue drew the switch
// beside the title while «Панели» pushed it to the far right edge and grew a
// visible grey «lab-v7» after the title. Owner (two screenshots, 2026-08-31):
// «make similar across the switching please». The queue layout is the base —
// that is the screen staff live in — so the Очередь|Панели switch stands
// RIGHT OF THE TITLE in both modes, and the only things a mode may vary are
// the subtitle text and the controls that fill the actions area (the queue's
// search/filters/refresh; the editor has none — its own toolbar lives in the
// panel list below).
//
// The LAB_BUILD marker is deliberately NOT screen text any more: users are
// not the audience for build markers. It rides as data-lab-build on the head
// (both modes), so «I can't see any changes» is still diagnosable — inspect
// the element, or document.querySelector('.page-head').dataset.labBuild —
// without printing plumbing on the owner's screen.
function pageHead(subtitle, actions) {
    return h('div', { class: 'page-head', 'data-lab-build': LAB_BUILD },
        // minWidth 0 — a flex child with a long subtitle must be allowed to
        // shrink, or the head actions get pushed off the right edge.
        h('div', { style: { minWidth: '0' } },
            h('h1', { class: 'page-title' }, 'Лаборатория'),
            h('p', { class: 'page-subtitle' }, subtitle),
        ),
        h('div', { class: 'page-head-actions', style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
            branchSyncButton({ onDone: () => fetchAndPaint() }),
            ...actions),
    );
}

function mount() {
    clear(refs.container);

    // LAB_GROUP_V1 (local port) — one card per patient-visit (lq-card), not a
    // table: replaces the old flat one-row-per-order queue.
    // LAB_QUEUE_SPLIT_V1 — .lq-queue: очередь лежит на ГРУНТЕ, а не на белой
    // панели. Пока панель была белой, зазор между карточками был белым по
    // белому — граница между двумя людьми не рисовалась вовсе.
    refs.list = h('div', { id: 'lab-list', class: 'lq-queue' });
    // Пустое состояние остаётся белым листом: на грунте оно иначе висело бы
    // строкой в воздухе.
    // Пустое состояние живёт ВНУТРИ окна и своей рамки не имеет: второе окно
    // на экране означало бы, что «заявок нет» — отдельная работа.
    refs.emptyEl = h('div', { class: 'empty', style: { display: 'none', padding: '26px' } },
        'Заявок нет. Лабораторная услуга попадает сюда, как только добавлена к визиту; после оплаты счёта она встаёт в очередь на забор.');
    refs.totalEl = h('span', { class: 'muted', style: { fontSize: '12.5px' } }, '');
    refs.filterWrap = h('div', { class: 'segmented' });

    // LAB_TABS_SYSTEM_V1 — поле поиска из системы (.field input), а не свой
    // прямоугольник с прибитыми размерами; задержку ввода даёт общий дебаунс
    // поисковых полей (ui.js SEARCH_DEBOUNCE_V1), своего таймера здесь нет.
    refs.searchInp = h('input', { type: 'search', class: 'lq-search', placeholder: 'Поиск: пациент, тест, №…', autocomplete: 'off' });
    refs.searchInp.addEventListener('input', () => { state.search = refs.searchInp.value; paintRows(); });

    // LAB_PANELS_MODE_V1 — the editor gets its own host so switching modes swaps
    // one child instead of leaving the queue's card on screen behind it.
    // LAB_STATS_V1 — the statistics get their own host for the same reason.
    refs.panelsHost = h('div');
    refs.statsHost = h('div', { class: 'lab-stats' });
    refs.periodWrap = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Период' });
    // LAB_ONE_CLINIC_V1 — переключатель «кого обслуживает лаборатория». Живёт
    // ЗДЕСЬ, в разделе, а не в «Настройках»: настройки лаборатории оттуда убраны
    // решением владельца (LAB_PANELS_BY_SECTION_V1, settings-hub.js), и человек,
    // которому этот вопрос вообще приходит в голову, стоит именно перед
    // очередью. Показываем только администратору — сервер разрешает менять
    // doc_settings тоже только ему (schema-registry.js), а неактивная кнопка
    // рядом с чужой пробиркой лаборанту ничего не объясняет: почему в очереди
    // соседний филиал, говорит метка «Филиал X» на карточке.
    refs.scopeWrap = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Лаборатория обслуживает' });
    const scopeBox = isAdminActor()
        ? h('div', { class: 'row', style: { gap: '6px', alignItems: 'center' } },
            h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Лаборатория обслуживает'),
            refs.scopeWrap)
        : null;
    const mode = state.mode;

    const SUBTITLES = {
        panels: 'Панели исследований, показатели и референсные значения. Создайте панели своей клиники и заполните референсные значения.',
        stats:  'Сколько раз заказывали панели и лабораторные услуги и сколько выдано — за выбранный период.',
        queue:  'Очередь проб: забор → в работу → результаты → проверка и выдача.',
        devices: 'Анализаторы клиники: подключение, связь и сообщения, которые не удалось разложить по бланкам.',
    };
    // The queue's own controls filter the queue — in the other modes they
    // would point at nothing, so they are absent rather than inert. The stats
    // mode's only control is the period chips (the queue-chip idiom).
    const ACTIONS = {
        panels: [],
        // LAB_STATS_XLSX_V1 — the export sits with the period chips because it
        // exports exactly that period, i.e. what is on screen.
        stats:  [refs.periodWrap,
                 h('button', { class: 'btn btn-outline btn-sm', type: 'button',
                              title: tr('Выгрузить статистику за выбранный период в Excel'),
                              onclick: () => exportStatsExcel() },
                   Icon('Download', { size: 13 }), ' Excel')],
        // LIS_INGEST_V1 — у «Анализаторов» своих действий в шапке нет: экран
        // сам держит кнопку «Добавить прибор» в карточке. Ключ обязан
        // существовать — pageHead разворачивает список через ...actions, и
        // отсутствующий режим падает "actions is not iterable".
        devices: [],
        // LAB_TABS_SYSTEM_V1 — поиск, фильтры и граница очереди переехали в шапку
        // ОКНА очереди (как в «Моих приёмах» кабинета): они управляют списком,
        // и стоять им над списком, а не над всем разделом.
        queue:  [
            h('button', { class: 'btn btn-sm', type: 'button', onclick: () => fetchAndPaint() },
                Icon('Refresh', { size: 13 }), ' ', tr('Обновить')),
        ],
    };

    // LAB_ONE_SCREEN_V1 — владелец: «make in one viewport everything». Очередь
    // берёт остаток окна по месту и прокручивается ВНУТРИ окна; шапка с
    // поиском, фильтрами и переключателем всегда на месте. Панели и статистика
    // живут своей высотой — там редактируют и читают, а не дежурят.
    const root = h('div', { class: 'fade-in' + (mode === 'queue' ? ' lab-fit' : '') },
        // SECTION_HERO_V1 — баннер раздела; вкладки режимов — в нём, слева под
        // названием (владелец: «button … inside of it but in the left side»).
        // Шапка ниже держит подзаголовок режима и его действия.
        sectionHero({ section: 'labs', title: 'Лаборатория', tabs: modeSwitch(), rail: 'labs', banner: false }).el,   // CLINIC_NO_BANNER_V1 — без баннера   // HERO_TABS_TO_RAIL_V1 — режимы в колонке
        pageHead(SUBTITLES[mode], ACTIONS[mode]),
        // LIS_INGEST_V1 — «Анализаторы» рисуются в тот же контейнер, что и
        // «Панели» (paintMode монтирует их в refs.panelsHost): без этой ветки
        // вкладка открывалась бы пустой очередью.
        (mode === 'panels' || mode === 'devices') ? refs.panelsHost
            : mode === 'stats' ? refs.statsHost
            // LAB_ONE_WINDOW_V1 — очередь лежит в ОДНОМ рабочем окне, как всё
            // остальное в продукте; пациентов внутри разделяет линия.
            : h('div', { class: 'card lq-win' },
                h('div', { class: 'card-header lq-head-row' },
                    h('div', { class: 'lq-tools' },
                        h('div', { class: 'field lq-field' }, refs.searchInp),
                        refs.filterWrap,
                        scopeBox),   // LAB_ONE_CLINIC_V1 — null для не-администратора; h() пропускает
                    refs.totalEl),
                refs.list,
                refs.emptyEl,
            ),
    );
    refs.container.appendChild(root);
    if (mode === 'queue') { paintFilters(); paintScopeSwitch(); fitViewport(root, { min: 520 }); }
    if (mode === 'stats') paintPeriodChips();
}

// LAB_ONE_CLINIC_V1 — рисуется отдельно от mount() по той же причине, что и
// фильтры: настоящее значение приезжает из базы ПОСЛЕ того, как шапка уже
// построена (fetchAndPaint), и переключатель должен переехать на него, не
// пересобирая экран.
function paintScopeSwitch() {
    if (!refs.scopeWrap) return;
    clear(refs.scopeWrap);
    for (const s of LAB_SCOPES) {
        const on = state.labScope === s.key;
        refs.scopeWrap.appendChild(h('button', {
            type: 'button',
            class: on ? 'on' : null,
            'aria-pressed': on ? 'true' : 'false',
            title: s.title,
            onclick: () => setLabScope(s.key),
        }, s.label));
    }
}

// Сохраняем СНАЧАЛА, применяем ПОТОМ: настройка клиники, и экран не должен
// показывать границу, которой в базе нет. Отказ сервера (не администратор)
// оставляет всё как было.
async function setLabScope(scope) {
    if (state.labScope === scope) return;
    if (!isAdminActor()) return;   // LIVE_AUDIT_FIX_V1 — переключатель рисуется только администратору (scopeBox)
    const { error } = await supabase.from('doc_settings').update({ lab_scope: scope }).eq('id', 1);
    if (error) {
        toast(trf('Не удалось сохранить настройку: {msg}', { msg: (error && error.message) || error }), 'fail');
        return;
    }
    state.labScope = normalizeLabScope(scope);
    paintScopeSwitch();
    toast((LAB_SCOPES.find(s => s.key === state.labScope) || LAB_SCOPES[0]).done, 'ok');
    await fetchAndPaint();
}

// Настройка живёт в doc_settings (миграция 085) и приезжает филиалам со
// справочником. Любая ошибка чтения — «вся клиника»: см. normalizeLabScope,
// молча сузить очередь до своего здания хуже, чем показать лишнее.
async function loadLabScope() {
    try {
        const { data, error } = await supabase.from('doc_settings').select('lab_scope').eq('id', 1).single();
        if (error) return LAB_SCOPE_DEFAULT;
        return normalizeLabScope(data && data.lab_scope);
    } catch (e) {
        return LAB_SCOPE_DEFAULT;
    }
}

function paintFilters() {
    clear(refs.filterWrap);
    // LAB_STATUS_TICKS_V1 — число на вкладке — пациенты (карточки под ней), а не анализы.
    const counts = labTabCounts(state.rows, FILTERS);
    for (const f of FILTERS) {
        refs.filterWrap.appendChild(h('button', {
            type: 'button',
            class: state.filter === f.key ? 'on' : null,
            onclick: () => {
                if (state.filter === f.key) return;
                state.filter = f.key;
                paintFilters();
                paintRows();
            },
            // I18N_COVERAGE_V1 — перевод СНАЧАЛА, подстановка ПОТОМ. The label
            // and the count go in as TWO children: h() runs the label alone
            // through tr(), so «Открытые» resolves as a whole dictionary word,
            // and the language-neutral « · N» is appended after. The previous
            // `f.label + ' · ' + n` glued them into one string BEFORE
            // translation — tr() matches whole strings, so «Открытые · 41»
            // could never resolve and the owner photographed Russian chips on
            // an Uzbek screen.
        }, f.label, state.rows.length ? ` · ${counts[f.key]}` : null));
    }
}

// -----------------------------------------------------------------------------
// LAB_STATS_V1 — «Статистика»: счётчики использования панелей и безпанельных
// лабораторных услуг за период. Считает СЕРВЕР (rpc/lab-stats.js — SQL, не
// перебор строк в браузере); правило разбиения там же: заказ услуги с активной
// панелью — блок «Панели», лабораторная услуга без панели — блок «Услуги»,
// одна строка visit_services ровно в одном блоке. «Выполнено» =
// status='completed' (проверено и выдано — терминальное состояние миграции 041).
// Денег в ответе нет вовсе: выручка живёт в «Отчётах» со своими правами.
// -----------------------------------------------------------------------------
function paintPeriodChips() {
    clear(refs.periodWrap);
    for (const p of STAT_PERIODS) {
        refs.periodWrap.appendChild(h('button', {
            type: 'button',
            class: state.statsPeriod === p.key ? 'on' : null,
            onclick: () => {
                if (state.statsPeriod === p.key) return;
                state.statsPeriod = p.key;
                paintPeriodChips();
                paintStats();
            },
            // I18N_COVERAGE_V1 — the label goes through tr() as a whole word;
            // period chips carry no counts, so there is nothing to compose.
        }, p.label));
    }
}

// Counter chip: the WORD is translated alone (h() runs a lone string child
// through tr()), the language-neutral « · N» is appended after — the same
// compose-after-translate rule the queue chips learned the hard way.
// LAB_STATS_ALIGN_V1 — the counts used to be chips that carried their own label
// ("Заказано 12"), so every chip was a different width and the two numeric
// columns never lined up down the page; the labels also repeated on every row.
// The labels now live once in a header and the numbers sit in fixed-width,
// right-aligned, tabular-figure columns, so the digits align vertically.
function statsHeadRow() {
    return h('div', { class: 'lab-stats-row lab-stats-row--head' },
        h('span', { class: 'lab-stats-name' }, tr('Название')),
        h('span', { class: 'lab-stats-num' }, tr('Заказано')),
        h('span', { class: 'lab-stats-num' }, tr('Выполнено')),
    );
}

function statsRow(r) {
    return h('div', { class: 'lab-stats-row' },
        h('span', { class: 'lab-stats-name', title: (r.name || '') + (r.code ? ' · ' + r.code : '') },
            r.name || '—',
            r.code ? h('span', { class: 'muted', style: { fontWeight: 400, fontSize: '12.5px' } }, ' · ' + r.code) : null),
        h('span', { class: 'lab-stats-num' }, String(r.ordered != null ? r.ordered : 0)),
        h('span', { class: 'lab-stats-num' }, String(r.completed != null ? r.completed : 0)),
    );
}

function statsBlock(title, rows) {
    return h('div', { class: 'card lab-stats-card' },
        h('div', { class: 'lab-stats-title' }, title),
        // Zero-use rows are already absent (the server builds the blocks FROM
        // the period's orders); a block with nothing left says so in words.
        rows.length
            ? h('div', { class: 'lab-stats-tbl' }, statsHeadRow(), ...rows.map(statsRow))
            : h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '6px 0' } }, 'Нет данных за выбранный период.'),
    );
}

// LAB_STATS_XLSX_V1 — download the statistics as .xlsx.
// SheetJS is served from our own /js/vendor (this app must run with no internet
// at all), matching inventory-sklad.js / cashier-desk.js. Two sheets, one per
// block, plus the period in the file name so saved files stay tellable apart.

async function exportStatsExcel() {
    const d = state.statsData || { panels: [], services: [] };
    if (!(d.panels || []).length && !(d.services || []).length) {
        toast(tr('Нечего выгружать: за выбранный период данных нет.'), 'fail');
        return;
    }
    try {
        const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');
        const wb = XLSX.utils.book_new();
        const sheet = (rows) => {
            const ws = XLSX.utils.aoa_to_sheet([
                ['Название', 'Код', 'Заказано', 'Выполнено'],
                ...rows.map(r => [r.name || '', r.code || '',
                                  Number(r.ordered) || 0, Number(r.completed) || 0]),
            ]);
            ws['!cols'] = [{ wch: 46 }, { wch: 14 }, { wch: 11 }, { wch: 11 }];
            return ws;
        };
        XLSX.utils.book_append_sheet(wb, sheet(d.panels || []), 'Панели');
        XLSX.utils.book_append_sheet(wb, sheet(d.services || []), 'Услуги');
        const stamp = new Date().toISOString().slice(0, 10);
        XLSX.writeFile(wb, `lab-statistika-${state.statsPeriod}-${stamp}.xlsx`);
    } catch (e) {
        toast(trf('Не удалось сформировать Excel: {msg}', { msg: (e && e.message) || e }), 'fail');
    }
}

let lastStatsToken = 0;

async function paintStats() {
    const token = ++lastStatsToken;
    clear(refs.statsHost);
    refs.statsHost.appendChild(h('div', { class: 'empty' }, 'Загрузка…'));
    const { data, error } = await supabase.rpc('lab_usage_stats', { period: state.statsPeriod });
    if (token !== lastStatsToken) return;   // an older answer must not overpaint a newer period
    clear(refs.statsHost);
    if (error) {
        toast(trf('Не удалось загрузить статистику: {msg}', { msg: (error && error.message) || error }), 'fail');
        refs.statsHost.appendChild(h('div', { class: 'card' },
            h('div', { class: 'empty' }, 'Нет данных за выбранный период.')));
        return;
    }
    const panels = (data && data.panels) || [];
    const services = (data && data.services) || [];
    if (!panels.length && !services.length) {
        refs.statsHost.appendChild(h('div', { class: 'card' },
            h('div', { class: 'empty' }, 'Нет данных за выбранный период.')));
        return;
    }
    // LAB_STATS_XLSX_V1 — hold exactly what is painted so the Excel export can
    // never disagree with the table the user is looking at.
    state.statsData = { panels: panels, services: services };
    refs.statsHost.appendChild(statsBlock('Панели', panels));
    refs.statsHost.appendChild(statsBlock('Лабораторные услуги', services));
}

// -----------------------------------------------------------------------------
// Fetch
// -----------------------------------------------------------------------------
let lastFetchToken = 0;

// REFUND_ANY_V1 — какие строки листа «услуга возвращена»: loadRefundedLineIds
// (refunded-lines.js — один на все экраны: партии по 500, сбой — null, и лист
// как был: ворота сервера откажут и пробе, и результату сами).

async function fetchAndPaint({ quiet = false, canSwap = null } = {}) {   // LIVE_REFRESH_V1 — quiet: тихое перечитывание (onLabLive); canSwap — ревью M4
    const token = ++lastFetchToken;
    if (!quiet) {
        clear(refs.list);
        refs.list.appendChild(h('div', { class: 'empty' }, 'Загрузка…'));
        refs.emptyEl.style.display = 'none';
    }

    // LAB_ONE_CLINIC_V1 — границу очереди решает настройка клиники, и её надо
    // знать ДО запросов: фильтр накладывается на запрос, а не на полученные
    // строки (у выборки есть .limit — отсев после неё выбросил бы часть работы).
    state.labScope = await loadLabScope();
    if (token !== lastFetchToken) return;
    state.labRound = await loadLabRound();   // LAB_ROUND_V1 — как показывать значения прибора
    if (token !== lastFetchToken) return;
    paintScopeSwitch();

    try {
        const [{ data: vsOpen, error: vsErr }, { data: vsDone }, { data: panels, error: panelsErr }, deptsRes, typesRes, devicesRes] = await Promise.all([
            // LAB_QUEUE_NO_TRUNCATION_V1 — открытую работу НЕ обрезаем.
            //
            // Здесь стоял один запрос с .limit(400) по убыванию id, и этого
            // хватило ровно до 728-й строки: 400-я сверху оказалась id 352, а
            // всё, что ниже, в раздел не попадало ВООБЩЕ — ни фильтром «Все»,
            // ни поиском. 154 лабораторных заказа стали недостижимы, включая
            // готовые анализы пациентов, которые лаборатория ищет по фамилии.
            //
            // Теперь два запроса: незакрытая работа берётся целиком (это и есть
            // очередь — терять из неё строки нельзя ни при каком объёме), а
            // история закрытых ограничена окном. Раздел перестаёт зависеть от
            // того, сколько строк успели завести после нужной.
            // LAB_ONE_CLINIC_V1 — граница очереди задаётся настройкой клиники, и
            // накладывает её ОДНА функция (lab-scope.js scopeQuery) на оба запроса
            // ОДНОГО списка: очередь и историю «Готово». Здесь стоял жёсткий
            // `.is('sync_origin', null)` — «только своё здание» (решение владельца
            // 2026-09-02, когда лаборатория считалась службой здания). Владелец
            // после этого попросил обратное: «the lab can be one single … all
            // clinics laborants should see the list of the patients and enter the
            // data», поэтому по умолчанию границы нет, а клиника с двумя
            // настоящими лабораториями возвращает прежнее поведение настройкой.
            // Очередь врача, регистратура, процедуры и заявки остаются
            // пофилиальными — их это не касается.
            scopeQuery(supabase.from('visit_services')
                // department_id/type_id ride along so the lab-service rule can check
                // the department and catalogue-type branches (LAB_SERVICE_ROUTING_V1).
                .select('*, services(name,is_lab,type,department_id,type_id,result_unit,ref_low,ref_high,ref_text,specimen,tube_color,external_lab)'), state.labScope)
                .in('status', [...LAB_OPEN_STATUSES])   // RELEASE_SELECT_V1 — без 'added': неотпущенное в лабораторию не попадает
                .order('id', { ascending: false })
                .limit(5000),
            // Та же граница на истории закрытых: отфильтровать только половину
            // значило бы показывать чужую работу во вкладке «Готово», но не в очереди.
            scopeQuery(supabase.from('visit_services')
                .select('*, services(name,is_lab,type,department_id,type_id,result_unit,ref_low,ref_high,ref_text,specimen,tube_color,external_lab)'), state.labScope)
                .eq('status', 'completed')
                .order('id', { ascending: false })
                .limit(LAB_DONE_WINDOW),
            // lab_panels has no service_id filter in the registry, so load active
            // panels whole and match client-side. SERVICE_LIST_FULL_V1 — БЕЗ предела:
            // стояло .limit(500), и в клинике, где анализов больше, у лишних бланк пропадал.
            supabase.from('lab_panels').select('id, name, code, service_id, has_narrative, device_id, kind, matrix_json').eq('active', true),   // kind, matrix_json: LAB_MATRIX_PANEL_V1   // device_id: LAB_TUBE_LABEL_V1 — пробирка по прибору
            // Two small lookups; the compiler does one embed hop, so the server's
            // services(departments(kind), service_types(name)) becomes these instead.
            supabase.from('departments').select('id, name, kind').limit(200),
            supabase.from('service_types').select('id, name').limit(200),
            // LAB_LATER_DRAW_V1 (ревью R7, F3) — модели приборов: приём кормит строку с любого прибора той
            // же модели (ingest.js orderSide), и заборы считаются по модели (shared/lab-draw.js drawKey).
            supabase.from('lab_devices').select('id, profile'),
        ]);
        if (token !== lastFetchToken) return;
        const vsData = (vsOpen || []).concat(vsDone || []);
        if (vsErr && quiet) return;   // LIVE_REFRESH_V1 — тихо: на экране прежняя очередь
        if (vsErr) { toast(trf('Не удалось загрузить очередь: {msg}', { msg: vsErr.message || vsErr }), 'fail'); paintEmpty(); return; }

        state.panelByService = {};
        for (const p of (panels || [])) {
            if (p.service_id != null) state.panelByService[p.service_id] = p;
        }
        state.deviceByService = tubeDeviceMap(panels);   // LAB_TUBE_LABEL_V1
        // LAB_LATER_DRAW_V1 (ревью R7, F3) — модель прибора; без неё (не прочиталось) карточка не знает,
        // какие строки — поздний забор, и этикеток пробирок не печатает (printDayLabels): при сомнении —
        // не общий номер. Панели — то же: без них у строки нет прибора вовсе.
        const devicesErr = !devicesRes || devicesRes.error;
        state.profileByDevice = new Map(((devicesRes && devicesRes.data) || [])
            .filter((d) => d && d.id != null && d.profile != null && String(d.profile).trim() !== '')
            .map((d) => [Number(d.id), String(d.profile)]));
        state.analyzersKnown = !panelsErr && !devicesErr;
        state.deptKindById = deptKindMap(deptsRes && deptsRes.data);
        state.typeNameById = typeNameMap(typesRes && typesRes.data);

        // LAB_SERVICE_ROUTING_V1 — the same rule the panel editor uses (lab-service.js),
        // ported from production easymed.uz: routing enum, laboratory DEPARTMENT, or a
        // laboratory-named catalogue TYPE — plus, locally, a linked panel. Checking
        // only the enum is what made a service the operator had routed to the lab
        // by department invisible here.
        const rows = (vsData || []).filter((r) => isLabService(r.services, {
            deptKindById: state.deptKindById,
            typeNameById: state.typeNameById,
            hasPanel: () => !!state.panelByService[r.service_id],
        }));
        // REFUND_ANY_V1 (ревью B4) — какие строки «услуга возвращена»: вопрос
        // уходит сразу, вместе с чтениями ниже (пациенты, результаты, стационар),
        // а ответ ждётся только там, где он нужен, — загрузку он не удлиняет.
        const refundedP = loadRefundedLineIds(rows.map((r) => r.id));
        const slotsP = loadPanelSlots(rows);   // LAB_PANEL_DEDUP_V1 (ревью L3) — тем же заходом, ответ ждётся ниже

        // Patient info per visit (2-hop embeds are not supported → second read).
        const visitIds = [...new Set(rows.map(r => r.visit_id))];
        const patientMap = {};
        if (visitIds.length) {
            const { data: visitsData } = await supabase.from('visits')
                .select('id,visit_date,patients(id,full_name,mrn,gender,date_of_birth)')
                .in('id', visitIds);
            if (token !== lastFetchToken) return;
            for (const v of (visitsData || [])) patientMap[v.id] = { visit_date: v.visit_date, patient: v.patients || {} };
        }

        // ALL result rows per order (multi-analyte panels → many rows per vs).
        const vsIds = rows.map(r => r.id);
        const resultsByVs = {};
        let resultsFailed = false;   // REFUND_ANY_V1 (ревью B4) — партия результатов не прочиталась
        if (vsIds.length) {
            // LAB_LIST_COLUMNS_V1 — только те колонки, которые экран реально
            // читает (см. историю: select('*') тянул 565 КБ на перезагрузку).
            //
            // LAB_RESULTS_NO_CAP_V1 — здесь стоял .limit(2000) на ВЕСЬ запрос.
            // Пока результатов в клинике было меньше двух тысяч, всё работало;
            // в день, когда их стало 2190, у ДВЕНАДЦАТИ свежих заказов строки
            // молча отрезались. Экран открывал бланк ввода ПУСТЫМ, лаборант
            // вводил заново, сохранение не находило прежней строки (prevId) и
            // ВСТАВЛЯЛО ДУБЛИКАТ — 89 лишних строк за один день, а на экране
            // по-прежнему пусто, потому что перезагрузка снова резала хвост.
            // Теперь id разбиваются на партии и каждая читается целиком:
            // потолка, о который клиника однажды ударится, больше нет.
            const CHUNK = 150;
            const chunks = [];
            for (let i = 0; i < vsIds.length; i += CHUNK) chunks.push(vsIds.slice(i, i + CHUNK));
            const parts = await Promise.all(chunks.map((ids) =>
                supabase.from('lab_results')
                    .select('id,visit_service_id,parameter,value,unit,flag,notes,entered_at,created_at,source,raw_value')   // source, raw_value: LAB_ROUND_V1; created_at: LAB_LATER_DRAW_V1 — момент первого результата
                    .in('visit_service_id', ids).limit(100000)));
            if (token !== lastFetchToken) return;
            for (const part of parts) {
                if (!part || part.error) resultsFailed = true;
                for (const r of ((part && part.data) || [])) {
                    // LAB_ROUND_V1 — значение прибора так, как велит настройка клиники: включена —
                    // до 2 знаков, выключена — полное (raw_value). Ручной ввод — как набран.
                    // Все экраны лаборатории (карточка, лист, проверка, бланк) читают отсюда.
                    r.value = labShownValue(r, state.labRound);
                    (resultsByVs[r.visit_service_id] = resultsByVs[r.visit_service_id] || []).push(r);
                }
            }
            for (const k of Object.keys(resultsByVs)) resultsByVs[k].sort((a, b) => a.id - b.id);
        }

        const slotsByService = await slotsP;   // LAB_PANEL_DEDUP_V1 (ревью L3)
        if (token !== lastFetchToken) return;

        // LAB_PATIENT_ORIGIN_V1 (2026-09-10) — владелец: «stationary/ambulatory».
        //
        // Пробу лежащего пациента несут в отделение, а пришедший ждёт у окна
        // забора — это разная работа лаборанта, и по фамилии в очереди её было
        // не различить. Признак спрашивается ОДНИМ запросом на всех показанных
        // пациентов: он про пациента СЕЙЧАС, а не про заказ, и живёт там же,
        // откуда его берут кабинет врача и процедурная.
        // LIVE_REFRESH_V1 — набирается в сторонке и встаёт вместе с очередью (ниже): тихое
        // перечитывание не показывает «все амбулаторные» на время запроса.
        const inBedNow = new Set();
        try {
            const pids = [...new Set(Object.values(patientMap)
                .map((v) => v.patient && v.patient.id).filter(Boolean))];
            if (pids.length) {
                const { data: adm } = await supabase.from('admissions')
                    .select('id, patient_id, status').in('patient_id', pids).in('status', IN_BED_STATUSES);
                if (token !== lastFetchToken) return;
                for (const a of (adm || [])) inBedNow.add(String(a.patient_id));
            }
        } catch (e) { console.warn('[labs] origin:', e && e.message); }

        // REFUND_ANY_V1 — возвращённая строка без результата в работу не идёт:
        // лист её не показывает (с результатом — остаётся, lab-scope.js) и
        // помечает «Услуга возвращена» (lqItem). Ревью B4: результаты не
        // прочитались — прятать нечем судить: строка остаётся, с меткой.
        const refunded = await refundedP;
        if (token !== lastFetchToken) return;
        state.refundedIds = refunded || new Set();
        // LAB_TUBE_LABEL_V1 (ревью U11, L4) — не прочитались: пустой список значит «не
        // знаем», а не «возвратов нет» — карточка этикеток пробирок не печатает.
        state.refundedKnown = refunded != null;
        const hideIdle = resultsFailed ? null : refunded;
        state.rows = withoutRefundedIdle(rows, hideIdle, resultsByVs);
        // LAB_LATER_DRAW_V1 (ревью R7, F1) — этикетки и номера (заборы, номера групп, копии) — по ВСЕМ
        // строкам, как у сервера (ingest.js patientDayDraws, orders-day.js): фильтр выше — только для
        // списка. Было: возвращённая без результата утренняя строка уходила из byPatient — и её
        // забор с номером группы вместе с ней: карточка печатала номер дня там, где приём ждал свою
        // этикетку (и номер группы — другой строки).
        state.labelRows = rows;
        // Ревью R7 (F1) — моменты забора по первому результату (lineDrawnAt) — из этих же результатов:
        // не прочитались — счёт заборов у карточки беднее, чем у сервера, и номер дня мог бы лечь на
        // дневную пробирку. Этикеток пробирок не печатаем (printDayLabels), как без возвратов.
        state.resultsKnown = !resultsFailed;
        state.patientMap = patientMap;
        state.resultsByVs = resultsByVs;
        state.slotsByService = slotsByService;   // LAB_PANEL_DEDUP_V1 (ревью L3)
        state.inBed = inBedNow;   // LIVE_REFRESH_V1
        // LIVE_REFRESH_V1 — перерисовка одним шагом; прокрутка очереди на месте.
        // Ревью M4 — лаборант занят в миг перерисовки (открыл окно, щёлкнул в поиск) —
        // прочитанное ждёт (live.js выполнит перерисовку, когда раздел свободен).
        const repaint = () => {
            if (token !== lastFetchToken || state.mode !== 'queue') return false;
            keepScroll(refs.list, () => { paintFilters(); paintRows(); });
            return true;
        };
        if (quiet && typeof canSwap === 'function' && !canSwap()) return repaint;
        return repaint();
    } catch (e) {
        if (token !== lastFetchToken) return;
        if (quiet) return;   // LIVE_REFRESH_V1 — тихо: прежняя очередь, без уведомления
        toast(trf('Не удалось загрузить очередь: {msg}', { msg: (e && e.message) || e }), 'fail');
        paintEmpty();
    }
}

function paintEmpty() {
    state.rows = [];
    state.labelRows = [];   // LAB_LATER_DRAW_V1 (ревью R7, F1)
    state.patientMap = {};
    state.resultsByVs = {};
    state.inBed = new Set();
    paintFilters();
    paintRows();
}

/**
 * Лежит ли пациент этой пробы в койке ПРЯМО СЕЙЧАС (LAB_PATIENT_ORIGIN_V1).
 *
 * Пусто — это «не лежит», а не «неизвестно»: список госпитализаций читается
 * тем же заходом, что и очередь, и до отрисовки строки он уже есть. Отказ
 * этого запроса очередь не роняет — тогда все считаются амбулаторными, и это
 * честнее, чем не показать очередь вовсе.
 */
const inBed = (g) => state.inBed instanceof Set && state.inBed.has(String(g.patientId));

// -----------------------------------------------------------------------------
// Rows — LAB_GROUP_V1 (local port): one lq-card per patient-visit, replacing
// the old flat one-row-per-order table (queueRow/paintRows). Grouping itself
// is a pure function (lab-grouping.js, unit-tested); this file only builds
// DOM from the groups it returns.
// -----------------------------------------------------------------------------
function paintRows() {
    clear(refs.list);
    const f = FILTERS.find(x => x.key === state.filter) || FILTERS[0];
    const q = state.search.trim().toLowerCase();
    // LAB_BARCODE_DIGITS_V1 — скан этикетки (цифры, LAB- или «ДФИ-» русской
    // раскладки) находит этот заказ; обычный поиск (ID карты из цифр) — как прежде.
    const scanned = labScanNumber(state.search);
    // LAB_ONE_BARCODE_V1 — скан этикетки дня визита (9 и семь цифр) находит визит её строки.
    // LAB_PATIENT_BARCODE_V1 — номер дня один на пациента: скан находит карточки ВСЕХ его
    // визитов этого дня в этом здании (тот же набор, что у приёма — ingest.js patientDayLabSides).
    const dayLine = scanned != null ? dayLabelLine(scanned) : null;
    const dayRow = dayLine != null ? state.rows.find(r => Number(r.id) === dayLine) : null;
    const dayVisits = dayRow ? patientDayVisits(dayRow) : null;
    const visible = state.rows.filter(r => {
        if (!f.match(r.status)) return false;
        if (!q) return true;
        if (scanned != null && Number(r.id) === scanned) return true;
        if (dayVisits && r.visit_id != null && dayVisits.has(r.visit_id)) return true;
        const info = state.patientMap[r.visit_id] || {};
        const p = info.patient || {};
        return (p.full_name || '').toLowerCase().includes(q)
            || (p.mrn || '').toLowerCase().includes(q)
            || ((r.services && r.services.name) || '').toLowerCase().includes(q)
            || accession(r).toLowerCase().includes(q);
    });

    // LAB_STATUS_TICKS_V1 — «показано N из M» — пациенты, как и числа на вкладках.
    if (refs.totalEl) refs.totalEl.textContent = trf('показано {n} из {all}', { n: new Set(visible.map(labGroupKey)).size, all: new Set(state.rows.map(labGroupKey)).size });
    if (!visible.length) { refs.emptyEl.style.display = ''; return; }
    refs.emptyEl.style.display = 'none';

    // LAB_TUBE_LABEL_V1 — пробирки визита считаются по ВСЕМ его строкам в очереди,
    // а не по оставленным фильтром: номер этикетки не зависит от вкладки.
    // LAB_LATER_DRAW_V1 (ревью R7, F1) — и не по фильтру возвратов: labelRows — все строки, как у сервера.
    const labelRows = state.labelRows || state.rows;
    const byVisit = new Map();
    for (const r of labelRows) {
        if (r.visit_id == null) continue;
        if (!byVisit.has(r.visit_id)) byVisit.set(r.visit_id, []);
        byVisit.get(r.visit_id).push(r);
    }
    // LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24) — номер дня один на ПАЦИЕНТА:
    // строки всех его визитов этого здания (lab-tube.js patientDayKey), тоже из ВСЕХ строк
    // очереди. Карточки остаются по визиту (groupLabRows), номер у них общий.
    const byPatient = new Map();
    for (const r of labelRows) {
        const k = patientDayKey(r, state.patientMap);
        if (!byPatient.has(k)) byPatient.set(k, []);
        byPatient.get(k).push(r);
    }
    const groups = groupLabRows(visible, state.patientMap, accession);
    for (const g of groups) refs.list.appendChild(labGroupCard(g, byVisit, byPatient));
}

// LAB_PATIENT_BARCODE_V1 — день визита строки (строки пациента — из разных визитов).
const visitDateOf = (r) => ((state.patientMap || {})[r && r.visit_id] || {}).visit_date || null;

// LAB_PATIENT_BARCODE_V1 — визиты, чьи карточки находит скан номера дня строки `row`:
// строки того же пациента и здания (patientDayKey) того же дня (tubeDay — как у приёма
// orderAge). Визит самой строки — всегда.
function patientDayVisits(row) {
    const key = patientDayKey(row, state.patientMap);
    const day = tubeDay(row, { visitDate: visitDateOf(row) });
    const out = new Set();
    if (row.visit_id != null) out.add(row.visit_id);
    for (const r of state.rows) {
        if (r.visit_id == null || out.has(r.visit_id)) continue;
        if (patientDayKey(r, state.patientMap) === key && tubeDay(r, { visitDate: visitDateOf(r) }) === day) out.add(r.visit_id);
    }
    return out;
}

// -----------------------------------------------------------------------------
// LAB_CARD_V3 (2026-09-05) — карточка пробы.
//
// Владелец: «make a little redesign of the cards of the laboratory». На снимке
// лежали четыре вещи, которые чинятся не оформлением:
//
//   1. ГРОМЧЕ ВСЕГО НА КАРТОЧКЕ БЫЛ НОМЕР ОБРАЗЦА — чёрная плашка в правом
//      верхнем углу, крупнее фамилии. Номер нужен ровно в один момент: когда
//      сверяешь пробирку. Это ключ сверки, а не заголовок. Теперь он тихая
//      моноширинная кнопка — и по нажатию копируется, чего раньше не умел.
//   2. ДВЕ ЗАЛИТЫЕ КНОПКИ В ОДНОМ РЯДУ («Внести результаты» и «Подтвердить»),
//      плюс третья тёмная на строке анализа. Три равных призыва — это ноль
//      призывов. Теперь главная кнопка одна, её выбирает labPrimaryAction()
//      (lab-grouping.js), остальные — обычные.
//   3. ДАТА РОЖДЕНИЯ ПЕЧАТАЛАСЬ МАШИННО — «1994 M11 15». См. fmtBirth ниже.
//   4. «Норма» и «Результаты внесены» стояли рядом двумя одинаковыми чипами.
//      Это факты РАЗНОГО РОДА: первый — измерение, второй — ступень работы.
//      Теперь они и выглядят по-разному: таблетка со стрелкой против
//      прямоугольной дорожки ступеней, и различаются они без цвета.
//
// Порядок сверху вниз — это порядок вопросов лаборанта: чья это проба → что в
// ней → в каком она состоянии → что делать дальше.
// -----------------------------------------------------------------------------

// «Худший» флаг вперёд: карточка показывает самое тревожное, а не первое.
const FLAG_ORDER = ['critical', 'abnormal', 'high', 'low', 'normal'];
// Значок направления. Флаг обязан читаться БЕЗ ЦВЕТА — по стрелке: дальтонизм
// не редкость, а лабораторные экраны ещё и печатают в ч/б.
const FLAG_ICON = { normal: 'Check', low: 'ArrowDown', high: 'ArrowUp', abnormal: 'Info', critical: 'Warning' };

/** ФЛАГ РЕЗУЛЬТАТА — измерение: таблетка, семантический цвет, стрелка. */
function flagPill(f) {
    if (!f) return null;
    return h('span', { class: 'lq-flag lq-flag--' + f },
        Icon(FLAG_ICON[f] || 'Info', { size: 12 }),
        FLAG_RU[f] || f);
}
function worstFlagPill(results) {
    for (const f of FLAG_ORDER) if (results.some(x => x.flag === f)) return flagPill(f);
    return null;
}

// РАБОЧЕЕ СОСТОЯНИЕ — ступень конвейера, а не измерение. Пять делений:
// оплачен → проба взята → в работе → результаты → выдан. Дорожка монохромна
// НАМЕРЕННО: состояние читается по числу закрашенных делений, то есть и в
// ч/б, и дальтоником. Цвет на карточке остаётся за двумя вещами — флагом
// результата и единственной главной кнопкой.
const STAGE_OF = { added: 0, queued: 1, collected: 2, in_progress: 3, resulted: 4, completed: 5 };
const STAGE_STEPS = 5;
function stageTrack(n) {
    const track = h('span', { class: 'lq-steps', 'aria-hidden': 'true' });
    for (let i = 0; i < STAGE_STEPS; i++) track.appendChild(h('i', { class: i < n ? 'on' : null }));
    return track;
}
function statePill(status) {
    const st = ST[status] || { label: status || '—' };
    const n = STAGE_OF[status] != null ? STAGE_OF[status] : 0;
    return h('span', { class: 'lq-state', 'data-stage': String(n) }, stageTrack(n), st.label);
}

// Подпись состояния ВСЕЙ карточки. Ступень берётся по САМОЙ ОТСТАЮЩЕЙ пробирке:
// карточка продвинулась ровно настолько, насколько продвинулась её худшая строка.
// LAB_STATUS_TICKS_V1 — и слово её же — статус этой строки, то же, что у вкладки
// («Забор», «Проба взята», «В работе», «Внесены», «Готово»). Прежние слова карточки
// («Результаты не внесены», «Все результаты внесены», «Проверено и выдано») с
// вкладками не совпадали: под «Забором» стояло «Результаты не внесены».
const STATUS_AT_STAGE = Object.keys(STAGE_OF).reduce((m, s) => { m[STAGE_OF[s]] = s; return m; }, []);
function cardStatePill(stage) {
    const st = ST[STATUS_AT_STAGE[stage]] || { label: '—' };
    return h('span', { class: 'lq-state lq-state-card', 'data-stage': String(stage) },
        stageTrack(stage), st.label);
}

// НОМЕР ПРОБЫ. Тихий, моноширинный — и копируемый: лаборант переносит его в
// анализатор и в журнал руками, а раньше единственным способом было выделить
// текст мышью на плашке, которая ещё и кричала на всю карточку.
function copyAccession(value) {
    const cb = (typeof navigator !== 'undefined' && navigator.clipboard) || null;
    if (!cb || !value) { toast('Скопируйте вручную', 'info'); return; }
    try {
        Promise.resolve(cb.writeText(value))
            .then(() => toast('Номер пробы скопирован', 'ok'))
            .catch(() => toast('Скопируйте вручную', 'info'));
    } catch (e) { toast('Скопируйте вручную', 'info'); }
}
function accessionButton(acc) {
    const value = acc || '';
    return h('button', {
        class: 'lq-acc', type: 'button',
        title: 'Скопировать номер пробы', 'aria-label': 'Скопировать номер пробы',
        onclick: () => copyAccession(value),
    },
        h('span', { class: 'k' }, 'Проба'),
        h('span', { class: 'v' }, value || '—'),
        Icon('Copy', { size: 12 }));
}

// LAB_TUBE_LABEL_V1 (ревью U11, M2) — НОМЕРА ПРОБ ВИЗИТА — ПО ПРОБИРКАМ.
//
// Было: шапка окна «Внести результаты» показывала g.accession — самую новую видимую
// строку (то, что U11 исправил на карточке), а карточка — первую пробирку, даже
// если её не кормит ни один прибор. Номер набирают в анализатор, когда этикетка не
// читается, и в «Привязать»: номер мочи на пробирке сыворотки увёл бы креатинин в
// «Креатинин мочи». Теперь пробирки визита считаются один раз (visitTubes), и оба
// экрана показывают одни и те же номера — по кнопке на пробирку: номер и что в ней.
// Где место только на один номер (строка очереди), — первая пробирка, которую
// кормит прибор (и которую карточка печатает).
function tubeChip(t) {
    const value = labAccession(t.labelId);
    const tests = (t.tests || []).join(', ');
    return h('button', {
        class: 'lq-acc lq-tube', type: 'button', 'data-tube': t.code,
        title: 'Скопировать номер пробы', 'aria-label': 'Скопировать номер пробы',
        onclick: () => copyAccession(value),
    },
        h('span', { class: 'k' }, 'Проба'),
        h('span', { class: 'v' }, value),
        tests ? h('span', { class: 'lq-tube-tests' }, tests) : null,
        Icon('Copy', { size: 12 }));
}
function headAccession(tubes, fallback) {
    const t = tubes.find((x) => x.recent && x.deviceId != null) || tubes.find((x) => x.recent)
        || tubes.find((x) => x.deviceId != null) || tubes[0];
    return t ? labAccession(t.labelId) : fallback;
}
function tubeChips(tubes, fallback) {
    return tubes.length > 1 ? tubes.map(tubeChip) : [accessionButton(headAccession(tubes, fallback))];
}

// LAB_ONE_BARCODE_V1 (решение владельца 2026-11-07, п. 10) — НОМЕР ПРОБЫ — НОМЕР ДНЯ ВИЗИТА.
// Карточка и окно «Внести результаты» показывают тот же номер, что на этикетке
// «Штрих-код»: один на все анализы дня визита (его набирают в анализатор, когда
// этикетка не читается, и в «Привязать»). Дней с номером несколько (стационар) —
// по кнопке на день; номера дня нет (строка не помещается) — прежние номера пробирок.
// LAB_PATIENT_BARCODE_V1 — номер дня теперь один на пациента (все его визиты дня в этом
// здании, cardLabels): у обеих карточек пациента и в их окнах — один и тот же номер.
function dayChip(d) {
    const tests = (d.tests || []).join(', ');
    return h('button', {
        class: 'lq-acc lq-tube', type: 'button', 'data-day-label': d.code,
        title: 'Скопировать номер пробы', 'aria-label': 'Скопировать номер пробы',
        onclick: () => copyAccession(d.code),
    },
        h('span', { class: 'k' }, 'Проба'),
        h('span', { class: 'v' }, d.code),
        tests ? h('span', { class: 'lq-tube-tests' }, tests) : null,
        Icon('Copy', { size: 12 }));
}
/** Номер в строке очереди: день, который печатается (новейший в сроке); '' — номера дня нет. */
function headDayCode(days) {
    const list = (days || []).filter((d) => d.code).slice().reverse();
    const d = list.find((x) => x.recent) || list[0];
    return d ? d.code : '';
}
function labelChips(days, tubes, fallback) {
    const withCode = (days || []).filter((d) => d.code);
    if (!withCode.length) return tubeChips(tubes || [], fallback);
    return withCode.length > 1 ? withCode.map(dayChip) : [accessionButton(withCode[0].code)];
}
/** Нужен ли на карточке ряд номеров (больше одного номера). */
function manyLabels(days, tubes) {
    const n = (days || []).filter((d) => d.code).length;
    return n ? n > 1 : (tubes || []).length > 1;
}

// ДАТА РОЖДЕНИЯ. На снимке владельца в узбекском интерфейсе стояло
// «1994 M11 15» — корневая локаль Intl на машине без данных для uz. Карточка чинила
// это у себя (MONTH_WORDS_V1 убрал ту запасную сборку): теперь общий fmtDate
// берёт месяцы из словаря и Intl не спрашивает — машинной формы больше нет.
const fmtBirth = (iso) => fmtDate(iso);

// Результат строки: значение (если показатель один) и худший флаг.
function resultsCell(r) {
    const results = shownResults(r);   // LAB_PANEL_DEDUP_V1 (ревью L3) — скрытые копии флаг не дают
    if (!results.length) return null;
    const one = results.length === 1 ? results[0] : null;
    return h('div', { class: 'lq-res' },
        one ? h('span', { class: 'lq-val num' },
            (one.value != null ? String(one.value) : '—') + (one.unit ? ' ' + one.unit : '')) : null,
        worstFlagPill(results));
}

// REFUND_ANY_V1 (ревью B4) — метка «Услуга возвращена» у строки, за которую
// касса вернула пациенту деньги: лаборант видит её до «Проверить и выдать».
// Слова — общие с кабинетом врача и печатью (shared/refunded-line.js).
function refundedTag(r) {
    if (!(state.refundedIds instanceof Set) || !state.refundedIds.has(Number(r.id))) return null;
    return h('span', { class: 'tag tag-crit lq-refunded', 'data-refunded-mark': '' },
        Icon('Warning', { size: 12 }), REFUNDED_LINE_MARK);
}

// Одна строка — один анализ. Действия те же, что были (LAB_QUEUE_V2): забор,
// в работу, результаты, изменить, проверить и выдать, отчёт, этикетка — но ни
// одно из них здесь больше не главное (см. actionButtons).
function lqItem(r, patient, days = []) {   // days: LAB_PATIENT_BARCODE_V1 — дни пациента карточки
    const svc = r.services || {};
    const results = state.resultsByVs[r.id] || [];
    return h('div', { class: 'lq-item', 'data-status': r.status || '', 'data-vs': String(r.id) },   // LAB_STATUS_TICKS_V1 — data-vs: строка по номеру (проверки)
        pickBox(r, results),   // LAB_DOC_SPLIT_V1 — отметить анализ
        tubePill(svc.tube_color),
        h('div', { class: 'lq-item-main' },
            h('div', { class: 'lq-name' }, svc.name || '—', externalLabTag(svc), refundedTag(r)),   // EXTERNAL_LAB_V1 · REFUND_ANY_V1 (ревью B4)
            h('div', { class: 'lq-type' },
                svc.specimen ? h('span', null, svc.specimen) : null,
                results.length ? h('span', null, trf('{n} показателей', { n: shownResults(r).length })) : null,   // LAB_PANEL_DEDUP_V1 (ревью L3) — как на бланке
                r.sample_collected_at
                    ? h('span', { class: 'lq-collected' }, trf('взято {when}', { when: fmtDateTime(r.sample_collected_at) }))
                    : null,
            ),
        ),
        resultsCell(r),
        statePill(r.status),
        h('div', { class: 'lq-item-do' }, ...actionButtons(r, patient, results, days)),
    );
}

// Одна карточка на пациента-визит.
function labGroupCard(g, byVisit = new Map(), byPatient = new Map()) {
    const rows = g.rows;
    const total = rows.length;
    const hasRes = (r) => (state.resultsByVs[r.id] || []).length > 0;
    const done = rows.filter(hasRes).length;
    const awaiting = rows.filter(r => r.status === 'queued').length;
    const critCount = rows.filter(r => shownResults(r).some(x => x.flag === 'critical')).length;   // LAB_PANEL_DEDUP_V1 (ревью L3)
    const anyActive = rows.some(r => r.status !== 'added');   // 'added' = ждём кассу
    const anyResulted = rows.some(hasRes);
    const anyToVerify = rows.some(r => r.status === 'resulted');
    const pct = total ? Math.round(done / total * 100) : 0;
    const allDone = total > 0 && done === total;
    const cardState = labCardState(rows, hasRes);
    // LAB_STATUS_TICKS_V1 (решение владельца 2026-11-21) — шаг для всех анализов пациента
    // одной кнопкой, без раскрытия строки: «Проба взята · N» (ждущие забора), когда их
    // нет — «В работу · N» (взятые). Анализ с результатом кнопка не двигает.
    const toTake = rows.filter(r => r.status === 'queued' && !hasRes(r));
    const toStart = rows.filter(r => r.status === 'collected' && !hasRes(r));
    const primary = labPrimaryAction(cardState, { anyToVerify, toTake: toTake.length });
    const stage = total ? Math.min(...rows.map(r => (STAGE_OF[r.status] != null ? STAGE_OF[r.status] : 0))) : 0;
    const info = state.patientMap[g.visitId] || {};
    const patient = info.patient || {};
    // LAB_TUBE_LABEL_V1 — пробирки визита (lab-tube.js): этикетка на каждую,
    // номер — самая старая открытая строка пробирки.
    // LAB_PATIENT_BARCODE_V1 — пробирки и дни ПАЦИЕНТА (все его визиты этого дня в этом
    // здании), карточке — те, в которых есть строки её визита: номер на обеих карточках
    // пациента один, «Штрих-код» любой из них печатает все его пробирки дня (D4).
    const { tubes, days, ownIds } = cardLabels(g, byVisit, byPatient);   // LAB_ONE_BARCODE_V1 — один номер на день

    const sexTxt = g.patientSex === 'male' ? 'М' : g.patientSex === 'female' ? 'Ж' : '';
    const age = ageYears(g.patientDob);

    // ОДНА главная кнопка на карточку. Красится primary-ом ровно та, чей ключ
    // вернула labPrimaryAction; второй такой взяться неоткуда, потому что
    // ключ у главного действия ровно один (и это проверяет тест).
    // count — число анализов шага отдельным узлом: слово переводится целиком, « · N» — после.
    const act = (key, label, icon, title, onclick, count) => h('button', {
        class: 'btn btn-sm ' + (primary === key ? 'btn-primary' : 'btn-outline'),
        type: 'button', title, onclick,
    }, Icon(icon, { size: 13 }), ' ' + label, count != null ? ' · ' + count : null);
    const defs = [
        toTake.length ? ['take', 'Проба взята', 'Droplet', 'Проба взята у всех анализов пациента, которые ждут забора',
            (e) => moveRows(e && e.currentTarget, toTake, 'collected'), toTake.length]
            : toStart.length ? ['start', 'В работу', 'Activity', 'Все взятые пробы пациента — в работу',
                (e) => moveRows(e && e.currentTarget, toStart, 'in_progress'), toStart.length] : null,
        anyActive && canWriteLabResults() ? ['worksheet', 'Внести результаты', 'Flask',
            'Внести результаты всех анализов одним документом', () => openPatientWorksheet(g, patient, tubes, days)] : null,   // tubes: ревью U11, M2 — те же номера, что на карточке; days: LAB_ONE_BARCODE_V1
        anyToVerify && canWriteLabResults() ? ['verify', 'Подтвердить', 'Check',
            'Подтвердить и выдать результаты', () => verifyGroup(g)] : null,
        // LAB_BLANK_ALL_PANELS_V1 — печатаем ВЕСЬ образец, а не одну строку.
        anyResulted ? ['report', 'Бланк', 'Print',
            'Печать бланка: все анализы образца', () => printGroupReport(pickedOf(rows), patient)] : null,   // LAB_DOC_SPLIT_V1 — отмеченные, иначе все
        // LAB_TUBE_LABEL_V1 — этикетка на каждую пробирку (было: одна, rows[0] — самая новая строка).
        // LAB_ONE_BARCODE_V1 — номер на них один: номер дня визита (копий — по числу пробирок).
        // LAB_PATIENT_BARCODE_V1 (D4) — номер дня пациента, копии — по всем его пробиркам дня.
        // LAB_LABEL_COPIES_V1 (решение владельца 2026-12-24) — копия на каждый ЦВЕТ пробирки, а не на «пробирку» правил.
        tubes.length ? ['barcode', 'Штрих-код', 'Scan',
            'Один номер на все пробирки пациента за день — этикетка на каждый цвет пробирки', () => printDayLabels(days, patient, ownIds)] : null,
    ].filter(Boolean);
    // Главная — первой слева: порядок ряда и есть подсказка «начни отсюда».
    // ADMIN_ACT_AS_V1 (R3) — «Подтвердить» (проверить и выдать всё) от чужого имени неактивна.
    const actions = defs.filter(d => d[0] === primary).concat(defs.filter(d => d[0] !== primary))
        .map(d => (d[0] === 'verify' ? lockSignButton(act(d[0], d[1], d[2], d[3], d[4])) : act(d[0], d[1], d[2], d[3], d[4], d[5])));

    // LAB_QUEUE_ROWS_V1 (2026-09-15) — owner: «make list like this, and show
    // as accordion the list of the services when pressed. small lists». One
    // patient = one line (who · state · next step); the analyses unfold under
    // it on click. The three blocks and their order are unchanged (head →
    // status → list); collapsing is CSS on .open, so every action and test of
    // LAB_CARD_V3 still holds.
    const isOpen = state.open.has(g.key);
    const toggle = () => { if (state.open.has(g.key)) state.open.delete(g.key); else state.open.add(g.key); paintRows(); };
    const onHeadClick = (e) => { if (e.target && e.target.closest && e.target.closest('button, a, input, select')) return; toggle(); };

    return h('div', { class: 'lq-card' + (isOpen ? ' open' : ''), 'data-state': cardState },
        // 1. ЧЬЯ ПРОБА.
        h('div', { class: 'lq-head', onclick: onHeadClick },
            // LAB_ONE_SCREEN_V1 — кружок в оттенке ЭТОГО пациента (pastel.js), как в
            // стационаре и в кабинете: один человек — один цвет во всей программе.
            h('span', { class: 'lq-av ' + pastelFor(g.patientId || g.patientMrn || g.patientName) }, initials(g.patientName)),
            h('div', { class: 'lq-who' },
                h('div', { class: 'lq-title' }, g.patientName),
                h('div', { class: 'lq-facts' },
                    sexTxt ? h('span', { class: 'lq-fact' }, sexTxt) : null,
                    // Возраст отдельными узлами: h() переводит КАЖДЫЙ текстовый
                    // узел, а склеенная строка «31 год» словарю неизвестна и
                    // осталась бы русской в узбекском интерфейсе.
                    age != null ? h('span', { class: 'lq-fact' }, String(age), ' ', pluralRu(age, 'год', 'года', 'лет')) : null,
                    g.patientDob ? h('span', { class: 'lq-fact lq-fact-soft lq-dob' }, fmtBirth(g.patientDob)) : null,
                    h('span', { class: 'lq-fact lq-fact-soft' }, trf('{n} анализ(ов)', { n: total })),
                    // LAB_QUEUE_ROWS_V1 — when the visit was booked (the reference list's «Запись»)
                    info.visit_date ? h('span', { class: 'lq-fact lq-fact-soft lq-when', title: tr('Запись') }, fmtDate(info.visit_date)) : null,
                ),
                h('div', { class: 'lq-marks' },
                    g.patientMrn ? h('span', { class: 'lq-mrn' }, 'ID ' + g.patientMrn) : null,
                    // LAB_PATIENT_ORIGIN_V1 — откуда пациент. Метка есть у ОБОИХ:
                    // на этом экране «нет метки» уже занято — так выглядит своё
                    // здание, — и молчание про стационар читалось бы как «свой».
                    // Амбулаторная метка нейтральная, палатная — янтарная, те же
                    // два тона, что и в процедурной.
                    inBed(g)
                        ? h('span', { class: 'tag tag-warn lq-origin', title: tr('Пациент лежит в стационаре — пробу забирают в отделении') },
                            Icon('Bed', { size: 12 }), tr('Стационар'))
                        : h('span', { class: 'tag lq-origin', title: tr('Пациент приходит на забор сам') },
                            Icon('User', { size: 12 }), tr('Амбулаторно')),
                    // LAB_ONE_CLINIC_V1 / BRANCH_ORIGIN_V1 — «Филиал X»: та же
                    // буква (sync_origin), что в карте пациента и в списках.
                    // Своя работа не подписывается — подпись на КАЖДОЙ карточке
                    // перестала бы что-либо значить.
                    g.originLetter ? h('span', { class: 'tag tag-info lq-branch' },
                        Icon('Building', { size: 12 }), trf('Филиал {letter}', { letter: g.originLetter })) : null,
                    critCount ? h('span', { class: 'tag tag-crit lq-crit' },
                        Icon('Warning', { size: 12 }), trf('{n} критич.', { n: critCount })) : null,
                ),
            ),
            // LAB_TUBE_LABEL_V1 — номер пробирки, тот же, что на её этикетке; ревью U11, M2 —
            // места на один: первая пробирка, которую кормит прибор (все — в списке ниже).
            // LAB_ONE_BARCODE_V1 — номер дня визита, тот же, что на этикетке «Штрих-код».
            accessionButton(headDayCode(days) || headAccession(tubes, g.accession)),
        ),
        // 3. В КАКОМ СОСТОЯНИИ — и 4. ЧТО ДЕЛАТЬ ДАЛЬШЕ.
        h('div', { class: 'lq-status' },
            cardStatePill(stage),   // LAB_STATUS_TICKS_V1 — слово вкладки
            h('div', { class: 'lq-prog' },
                h('div', { class: 'lq-bar' }, h('i', { style: { width: pct + '%', background: allDone ? 'var(--ok-500)' : 'var(--ink-400)' } })),
                // LAB_STATUS_TICKS_V1 — «внесено», а не «готово»: «Готово» — вкладка выданного.
                h('span', { class: 'lq-prog-txt' }, trf('{done} / {total} внесено', { done, total })),
                awaiting ? h('span', { class: 'lq-prog-txt lq-prog-wait' }, trf('{n} к забору', { n: awaiting })) : null,
            ),
            h('span', { class: 'lq-gap' }),
            h('div', { class: 'lq-do' }, ...actions),
            // LAB_QUEUE_ROWS_V1 — unfold / fold the analyses
            h('button', { class: 'icon-btn sm lq-toggle', type: 'button', 'aria-expanded': isOpen ? 'true' : 'false',
                title: isOpen ? tr('Скрыть анализы') : tr('Показать анализы'), 'aria-label': isOpen ? tr('Скрыть анализы') : tr('Показать анализы'),
                onclick: toggle }, Icon('ChevronDown', { size: 14 })),
        ),
        // 2. ЧТО В ПРОБЕ. LAB_TUBE_LABEL_V1 (ревью U11, M2) — пробирок несколько: сначала
        // номер каждой (как в окне «Внести результаты»), потом анализы.
        h('div', { class: 'lq-list' },
            manyLabels(days, tubes) ? h('div', { class: 'lq-tubes' }, ...labelChips(days, tubes, g.accession)) : null,   // LAB_ONE_BARCODE_V1 — по номеру на день
            pickAllRow(rows),   // LAB_DOC_SPLIT_V1 — отметить все анализы карточки
            ...rows.map(r => lqItem(r, patient, days))),   // LAB_PATIENT_BARCODE_V1 — days: что печатает значок строки
    );
}

// LAB_DOC_SPLIT_V1 (решение владельца 2026-11-07, п. 8) — ОТМЕТКА АНАЛИЗОВ КАРТОЧКИ.
// Галочка у анализа с результатом: «Подтвердить» подтверждает, а «Бланк» печатает
// только отмеченные (группа — «Отметить все» карточки). Подтверждённые вместе —
// один документ в «Документах» (shared/lab-doc-batches.js); не отмечено ничего —
// карточка работает, как прежде, со всеми анализами.
function pickable(r) {
    return (state.resultsByVs[r.id] || []).length > 0 && (r.status === 'resulted' || r.status === 'completed');
}
function pickedOf(rows) {
    const mine = rows.filter((r) => state.picked.has(Number(r.id)) && pickable(r));
    return mine.length ? mine : rows;
}
function pickBox(r) {
    if (!pickable(r)) return h('span', { class: 'lq-pick lq-pick-none' });
    const box = h('input', { type: 'checkbox', class: 'lq-pick', 'data-pick': String(r.id),
        title: tr('Отметить анализ: подтвердить или напечатать только отмеченные'), 'aria-label': tr('Отметить анализ') });
    box.checked = state.picked.has(Number(r.id));
    if (box.checked) box.setAttribute('checked', '');
    box.addEventListener('change', () => {
        if (box.checked) state.picked.add(Number(r.id)); else state.picked.delete(Number(r.id));
        paintRows();
    });
    return box;
}
function pickAllRow(rows) {
    const can = rows.filter(pickable);
    if (can.length < 2) return null;
    const n = can.filter((r) => state.picked.has(Number(r.id))).length;
    const box = h('input', { type: 'checkbox', class: 'lq-pick-all', 'aria-label': tr('Отметить все анализы') });
    box.checked = n === can.length;
    if (box.checked) box.setAttribute('checked', '');
    box.addEventListener('change', () => {
        for (const r of can) { if (box.checked) state.picked.add(Number(r.id)); else state.picked.delete(Number(r.id)); }
        paintRows();
    });
    return h('label', { class: 'lq-pick-row', style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12.5px', padding: '4px 0' } },
        box, h('span', null, tr('Отметить все анализы')),
        n ? h('span', { class: 'muted' }, trf('Отмечено {n}: «Подтвердить» и «Бланк» — только для них', { n })) : null);
}

// LAB_STATUS_TICKS_V1 (2026-11-21) — ШАГ СТАТУСА КНОПКОЙ: у пациента («Проба взята · N»,
// «В работу · N») и у анализа («Проба взята», «В работу», «Вернуть на шаг назад»).
// Что писать — labMovePlan (lab-grouping.js): анализ с результатом не двигается,
// время взятия ставится при заборе и снимается при возврате в забор. Одна кнопка —
// одна запись на все её анализы (.in('id', …)).
async function moveRows(btnEl, rows, to) {
    const move = LAB_MOVES.find((m) => m.to === to);
    if (!move) return;
    if (btnEl) btnEl.disabled = true;
    const hasRes = (r) => (state.resultsByVs[r.id] || []).length > 0;
    const plan = labMovePlan(rows, to, hasRes, nowIso());
    let n = 0;
    for (const p of plan) {
        const { error } = await supabase.from('visit_services').update(p.values).in('id', p.ids);
        if (error) {
            toast(error.message || tr('Не удалось обновить статус.'), 'fail');
            if (btnEl) btnEl.disabled = false;
            if (n) await fetchAndPaint();   // часть уже записана — показать как есть
            return;
        }
        n += p.ids.length;
    }
    if (n) toast(trf(move.done, { n }), 'ok');
    await fetchAndPaint();
}

// LAB_ONE_SCREEN_V1 — кнопка-значок из системы (.btn-icon), а не свой
// квадрат; и с именем: кнопка без подписи для читалки экрана — молчание.
function iconBtn(icon, title, onclick) {
    return h('button', {
        type: 'button', class: 'btn btn-outline btn-icon', title, 'aria-label': title, onclick,
    }, Icon(icon, { size: 13 }));
}

// LAB_CARD_V3 — на строке анализа главной кнопки БОЛЬШЕ НЕТ. Она была тут
// заливкой (btn-primary), и на карточке из пяти анализов получалось пять
// равнозначных призывов плюс два в шапке. Действия остались все до одного и
// делают ровно то же — они просто перестали спорить с единственным главным
// действием карточки за то, куда смотреть первым.
function actionButtons(r, patient, results, days = []) {   // days: LAB_PATIENT_BARCODE_V1 (D2)
    const btns = [];
    const step = (label, icon, onclick) => h('button', {
        class: 'btn btn-outline btn-sm', type: 'button', onclick,
    }, Icon(icon, { size: 13 }), ' ' + label);

    // LAB_STATUS_TICKS_V1 — шаг одним нажатием (moveRows): «Проба взята» сразу, без окна
    // «Забор пробы» (этикетки — «Штрих-код» карточки и значок строки после забора);
    // у взятого и в работе — «Вернуть на шаг назад» на ошибку. С результатом — не двигается.
    const hasRes = (results || []).length > 0;
    const back = !hasRes && LAB_STEP_BACK[r.status]
        ? iconBtn('Undo', tr('Вернуть на шаг назад'), (e) => moveRows(e && e.currentTarget, [r], LAB_STEP_BACK[r.status])) : null;
    if (r.status === 'queued' && !hasRes) {
        btns.push(step('Проба взята', 'Droplet', (e) => moveRows(e && e.currentTarget, [r], 'collected')));
    } else if (r.status === 'collected' && !hasRes) {
        btns.push(step('В работу', 'Activity', (e) => moveRows(e && e.currentTarget, [r], 'in_progress')));
    } else if (r.status === 'in_progress') {
        if (canWriteLabResults()) btns.push(step('Результаты…', 'Edit', () => openResultsModal(r, patient)));   // LIVE_AUDIT_FIX_V1
    } else if (r.status === 'resulted') {
        if (canWriteLabResults()) {   // LIVE_AUDIT_FIX_V1
            btns.push(lockSignButton(step('Проверить и выдать', 'Check', () => verifyDialog(r, patient, results))));   // ADMIN_ACT_AS_V1 (R3)
            btns.push(iconBtn('Edit', 'Изменить результаты', () => openResultsModal(r, patient)));
        }
    } else if (r.status === 'completed') {
        btns.push(step('Отчёт', 'Print', () => printReport(r, patient, results)));
    }
    // LAB_RERUN_V1 (решение владельца 2026-12-25) — посчитанную пробирку прибор снова не получает
    // (ingest.js worklistLines: «заказов нет»), реагент зря не тратится. Повторить нарочно — здесь:
    // у анализа со значениями прибора, пока результат не выдан. Отмечен — «Повтор заказан» и
    // «Отменить»; отметку снимает приём, когда прибор прислал значения (rpc/lab-rerun.js).
    const rerun = rerunStateOf(r, results);
    if (rerun === 'marked') {
        btns.push(Tag('Повтор заказан', { kind: 'warn' }));
        btns.push(step('Отменить', 'X', (e) => rerunCall(e && e.currentTarget, r, 'lab_rerun_cancel')));
    } else if (rerun === 'can') {
        btns.push(step('Повторить анализ', 'Repeat', (e) => rerunCall(e && e.currentTarget, r, 'lab_rerun_request')));
    }
    // label reprint once a sample exists (or is about to be taken)
    // LAB_PATIENT_BARCODE_V1 (D2) — тот же номер, что «Штрих-код» карточки (printLabel).
    if (r.status !== 'added' && r.status !== 'queued') {
        btns.push(iconBtn('Scan', 'Печать этикетки', () => printLabel(r, patient, days)));
    }
    if (back) btns.push(back);   // LAB_STATUS_TICKS_V1 — последней: ошибка — не главное
    return btns;
}

/**
 * LAB_RERUN_V1 — что показать у строки: 'marked' — повтор заказан (visit_services.lab_rerun_at — часы
 * сервера, мигр. 310; приходит со «*» очереди); 'can' — можно заказать: есть значение прибора, результат
 * не выдан, строка в работе лаборатории; '' — ничего. Те же условия проверяет сервер.
 */
function rerunStateOf(r, results) {
    if (!r || r.status === 'completed' || r.status === 'cancelled' || r.status === 'added') return '';
    if (r.lab_rerun_at) return 'marked';
    const analyzer = (results || []).some((x) => x && x.source === 'analyzer' && String(x.value == null ? '' : x.value).trim() !== '');
    return analyzer ? 'can' : '';
}

/** LAB_RERUN_V1 — «Повторить анализ» / «Отменить» повтор: RPC и перечитать очередь (отметка — с сервера). */
async function rerunCall(btnEl, r, fn) {
    if (btnEl) btnEl.disabled = true;
    const { error } = await supabase.rpc(fn, { visit_service_id: r.id });
    if (error) {
        toast(error.message || tr('Не удалось сохранить.'), 'fail');
        if (btnEl) btnEl.disabled = false;
        return;
    }
    toast(fn === 'lab_rerun_request' ? 'Повтор заказан: прибор получит тесты этого анализа при следующем вопросе о пробирке' : 'Повтор отменён', 'ok');
    await fetchAndPaint();
}

async function advance(r, values, okMsg) {
    const { error } = await supabase.from('visit_services').update(values).eq('id', r.id);
    if (error) { toast(error.message || 'Не удалось обновить статус.', 'fail'); return false; }
    if (okMsg) toast(okMsg, 'ok');
    await fetchAndPaint();
    return true;
}

// LAB_TUBE_LABEL_V1 — пробирки визита карточки: все его лабораторные строки в
// очереди (byVisit); возвращённые без результата — не пробирка (refundedIds).
// LAB_ONE_BARCODE_V1 — и дни (lab-tube.js dayLabels): те же строки и правила — один
// номер на день.
// LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24) — строки ПАЦИЕНТА: все его
// визиты этого здания (byPatient, ключ patientDayKey — тот же, что у приёма), день
// визита у каждой строки свой (visitDateOf). Считается по каждому ключу отдельно:
// строки разных зданий пробирку и номер не делят. Карточке — пробирки и дни, в которых
// есть строки её визита (ownIds): номера одинаковы на всех карточках пациента, а копии
// «Штрих-кода» — по всем его пробиркам дня (D4).
function cardLabels(g, byVisit, byPatient) {
    const own = g.visitId != null ? (byVisit.get(g.visitId) || g.rows) : g.rows;
    const ownIds = new Set(own.map((r) => Number(r.id)));
    const byKey = new Map();
    for (const r of own) {
        const k = patientDayKey(r, state.patientMap);
        if (!byKey.has(k)) byKey.set(k, new Map(((byPatient && byPatient.get(k)) || []).map((x) => [Number(x.id), x])));
        byKey.get(k).set(Number(r.id), r);   // своя строка — всегда
    }
    // LAB_LATER_DRAW_V1 — drawnAtOf: строки, назначенные после забора пробирки их прибора, —
    // своя этикетка (lab-tube.js dayLabels own 'later'); тот же расчёт у приёма.
    // Ревью R7 (F3) — profileOf: заборы и группы — по модели прибора, как у приёма.
    const opts = { deviceByService: state.deviceByService, skipIds: state.refundedIds, visitDateOf, drawnAtOf: lineDrawnAt,
        profileOf: (id) => (state.profileByDevice instanceof Map ? state.profileByDevice.get(Number(id)) : null) || null };
    const mine = (x) => x.rowIds.some((id) => ownIds.has(id));
    const tubes = [];
    const days = [];
    for (const rows of byKey.values()) {
        const list = [...rows.values()];
        tubes.push(...tubeGroups(list, opts).filter(mine));
        days.push(...dayLabels(list, opts).filter(mine));
    }
    if (byKey.size > 1) {   // строки визита в двух зданиях — порядок, как у одного ключа
        tubes.sort((a, b) => a.labelId - b.labelId);
        days.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.lineId - b.lineId));
    }
    return { tubes, days, ownIds };
}

// LAB_LATER_DRAW_V1 — момент забора строки (shared/lab-draw.js drawnAt): раньший из «Проба взята» и
// первого результата: lab_results.created_at (когда строку бланка завели). entered_at — не то: его
// приём переписывает на каждом прогоне прибора (ingest.js writeFills), и момент «ехал» бы.
// Ревью R6 (D-R6-1, D-R6-6) — «Проба взята» — lab_drawn_at строки очереди (часы СЕРВЕРА, триггер
// мигр. 308; приходит со «*» очереди). Отметка браузера (sample_collected_at, nowIso) — только запасной
// путь, пока очередь не перечитана: и «Проба взята» (moveRows), и «Собрать образец» (wsCollect → advance)
// перечитывают её (fetchAndPaint) до того, как «Штрих-код» снова напечатает этикетки.
function lineDrawnAt(r) {
    const first = (state.resultsByVs[r.id] || []).map((x) => x.created_at || x.entered_at).filter(Boolean).sort()[0] || null;
    return drawnAt(r, first);
}

// LAB_TUBE_LABEL_V1 — этикетки визита ОДНИМ окном: второе окно подряд браузер
// блокирует как всплывающее. Время — местное. Ревью U11, L4 и L6 — правила
// «возвраты не прочитались» и «старше срока голого номера» — в printDayLabels ниже
// (LAB_ONE_BARCODE_V1 заменил этикетку на пробирку этикеткой дня визита).

// LAB_ONE_BARCODE_V1 (решение владельца 2026-11-07, п. 10) — «Штрих-код»: ОДИН номер
// на день визита, одна и та же этикетка на каждую пробирку (копий — по числу
// пробирок дня), одним окном. Прибор по этому номеру заполняет свои анализы дня в
// любом порядке (ingest.js dayAnchor). Правила печати прежние (LAB_TUBE_LABEL_V1):
// возвраты кассы не прочитались — не печатаем (возвращённая строка стала бы
// номером); день старше срока голого номера — не печатаем, говорим почему.
// Номер строки не помещается в номер дня — этикетки пробирок этого дня, как в 3.21.
// Ревью S3, M-2 — пробирка повторного забора того же анализа (lab-tube.js dayLabels,
// own) — со своей этикеткой строки: номер дня приём между двумя открытыми заказами
// одного анализа не разложит. Человеку сказано почему.
// Ревью S3, M-3 — и пробирки прибора, который в этот день кормит мочу и другой
// материал (LIS Proxy материал пробы не передаёт): свои этикетки пробирок 3.21.
// LAB_PATIENT_BARCODE_V1 (D4) — дни пациента (cardLabels): копии — по ВСЕМ его пробиркам
// дня, и другого его визита тоже; ownIds — строки визита карточки: есть напечатанные
// не из них — сказано почему этикеток больше, чем анализов на карточке.
function printDayLabels(days, patient, ownIds = null) {
    if (!state.refundedKnown) {
        toast(tr('Не удалось проверить возвраты кассы — этикетки пробирок не печатаются. Этикетку строки печатают «Забор пробы» и «Печать этикетки».'), 'warn');
        return;
    }
    // LAB_LATER_DRAW_V1 (ревью R7, F3) — панели или модели приборов не прочитались: поздний забор не
    // посчитать — общий номер мог бы лечь на дневную пробирку. Номер строки печатают кнопки строки.
    if (!state.analyzersKnown) {
        toast(tr('Не удалось прочитать настройку анализаторов — этикетки пробирок не печатаются. Этикетку строки печатают «Забор пробы» и «Печать этикетки».'), 'warn');
        return;
    }
    // Ревью R7 (F1) — результаты не прочитались: моменты забора по первому результату неизвестны.
    if (!state.resultsKnown) {
        toast(tr('Не удалось прочитать результаты анализов — этикетки пробирок не печатаются. Этикетку строки печатают «Забор пробы» и «Печать этикетки».'), 'warn');
        return;
    }
    const who = { patientName: patient.full_name || '', mrn: patient.mrn || '' };
    const fresh = days.filter((d) => d.recent);
    const list = [];
    for (const d of fresh) {
        if (d.code) {
            if (d.copies > 0) list.push({ ...who, code: d.code, copies: d.copies, dateStr: tubeLabelStamp(d.labelCollectedAt || d.collectedAt), tests: (d.labelTests || d.tests).join(', ') });
            // copies — ревью R6 (D-R6-5): у своей этикетки позднего забора — по цветам пробирок группы; у прочих — одна.
            for (const o of d.own || []) list.push({ ...who, code: o.code, copies: o.copies || 1, dateStr: tubeLabelStamp(o.collectedAt), tests: o.tests.join(', ') });   // ревью S3, M-2
        } else {
            for (const t of d.tubes) list.push({ ...who, code: t.code, dateStr: tubeLabelStamp(t.collectedAt), tests: t.tests.join(', ') });
            // LAB_LATER_DRAW_V1 — пробирки позднего забора в tubes не входят: их этикетки — own.
            for (const o of (d.own || []).filter((x) => x.why === 'later')) list.push({ ...who, code: o.code, copies: o.copies || 1, dateStr: tubeLabelStamp(o.collectedAt), tests: o.tests.join(', ') });
        }
    }
    if (list.length) printBarcodeLabels(list);
    const notes = [];
    if (list.length && ownIds instanceof Set && fresh.some((d) => d.rowIds.some((id) => !ownIds.has(id)))) {   // LAB_PATIENT_BARCODE_V1 (D4)
        notes.push(tr('Этикетки — на все пробирки пациента за день, включая анализы другого его визита.'));
    }
    const repeats = fresh.filter((d) => d.code).flatMap((d) => (d.own || []).filter((o) => o.why === 'repeat'));   // ревью S3, M-2
    if (repeats.length) {
        notes.push(trf('Повторный забор того же анализа в этот день — у его пробирки своя этикетка (номер заказа {codes}): по общему номеру дня анализатор не понял бы, в какой из заказов писать.', { codes: repeats.map((o) => o.code).join(', ') }));
    }
    // Ревью S3, M-3 — моча и другой материал на одном приборе: у его пробирок свои этикетки.
    if (fresh.some((d) => d.code && (d.own || []).some((o) => o.why === 'material'))) {
        notes.push(tr('Моча и другой материал на одном анализаторе — у его пробирок свои этикетки (номера пробирок): по общему номеру дня анализатор, который не называет материал пробы, их не разделил бы.'));
    }
    // LAB_LATER_DRAW_V1 (решение владельца 2026-12-24) — поздний забор: своя этикетка, сказано почему.
    const later = fresh.flatMap((d) => (d.own || []).filter((o) => o.why === 'later'));
    if (later.length) {
        notes.push(trf('Анализы, назначенные после того, как пробирка этого анализатора уже взята, — со своей этикеткой (номер {codes}): это отдельный забор, и по общему номеру анализатор не отличил бы пробирки.', { codes: later.map((o) => o.code).join(', ') }));
    }
    if (fresh.length < days.length) {
        notes.push(trf('Пробирки старше {days} дней не напечатаны: результат анализатора по такому номеру не принимается — привяжите его кнопкой «Привязать».', { days: BARE_ID_MAX_AGE_DAYS }));
    }
    if (notes.length) toast(notes.join(' '), fresh.length < days.length ? 'warn' : 'info');
}

// LAB_PATIENT_BARCODE_V1 (D2, решение владельца 2026-12-24) — значок строки «Печать
// этикетки» печатает тот же номер, что «Штрих-код» карточки (lab-tube.js lineLabelCode):
// номер дня пациента; пробирка-исключение (повторный забор, моча + другой материал на
// одном приборе) — её своя этикетка; номер дня не помещается — номер пробирки. Анализы
// и время — той этикетки, что печатается (как у копии «Штрих-кода»). Строка не в
// пробирке (выдана, возвращена) — номер строки, как прежде. Возвраты кассы не
// прочитались — тоже номер строки (ревью U11, L4: номером дня могла бы оказаться
// возвращённая строка; «Штрих-код» в этом случае не печатает вовсе).
function printLabel(r, patient, days = []) {
    const label = state.refundedKnown && state.analyzersKnown && state.resultsKnown ? lineLabel(r.id, days) : null;   // ревью R7 (F1, F3) — и настройка анализаторов, и результаты
    printBarcodeLabel({
        code: label ? label.code : labBarcodeValue(r.id),   // LAB_BARCODE_DIGITS_V1 — только цифры номера заказа
        patientName: patient.full_name || '',
        mrn: patient.mrn || '',
        // LAB_TUBE_LABEL_V1 — время местное («02.11.2026, 19:06»): раньше печатался
        // UTC из ISO-строки — 14:06 вместо 19:06.
        dateStr: tubeLabelStamp(label ? label.collectedAt : r.sample_collected_at),
        tests: label ? label.tests : shortTestName((r.services || {}).name),   // LAB_TUBE_LABEL_V1 — что в пробирке
    });
}

/**
 * LAB_PATIENT_BARCODE_V1 — этикетка значка строки: номер — lineLabelCode, анализы и
 * время забора — той же этикетки в днях карточки (своя этикетка исключения, этикетка дня
 * или пробирки). null — строка не в пробирке: печатается номер строки.
 * @returns {{code:string, tests:string, collectedAt:string|null}|null}
 */
function lineLabel(rowId, days) {
    const code = lineLabelCode(rowId, days);
    if (!code) return null;
    const id = Number(rowId);
    const d = (days || []).find((x) => x && Array.isArray(x.rowIds) && x.rowIds.includes(id));
    // LAB_LATER_DRAW_V1 — своя этикетка позднего забора — и когда номер дня не помещается.
    const own = d ? (d.own || []).find((o) => o.rowIds.includes(id) && (d.code || o.why === 'later')) : null;
    if (own) return { code, tests: own.tests.join(', '), collectedAt: own.collectedAt };
    if (d && d.code === code) return { code, tests: (d.labelTests || d.tests).join(', '), collectedAt: d.labelCollectedAt || d.collectedAt };
    const t = d ? (d.tubes || []).find((x) => x.rowIds.includes(id)) : null;
    return { code, tests: t ? t.tests.join(', ') : '', collectedAt: t ? t.collectedAt : null };
}

// -----------------------------------------------------------------------------
// LAB_GROUP_V1 (local port) — «Подтвердить»: verify + hand off every RESULTED
// (not yet completed) analysis of this patient-visit in one action. Mirrors
// verifyDialog's write (stamp verified_by/verified_at on every lab_results
// row of the panel, then flip its visit_services.status to 'completed'), just
// looped over every resulted panel in the group instead of one order.
//
// Gate: only rows with status === 'resulted' are touched — a row reaches
// 'resulted' ONLY via a successful save in openResultsModal / the worksheet,
// which both refuse to save with zero filled-in results. So this can never
// verify an order that has no results entered — the per-panel `if
// (!results.length) continue;` below is a redundant safety belt, not the
// actual gate.
// -----------------------------------------------------------------------------
async function verifyGroup(g) {
    if (refuseSignWhileActing()) return;   // ADMIN_ACT_AS_V1 (R3) — от чужого имени не выдаётся
    // LAB_DOC_SPLIT_V1 — отмечены анализы карточки — подтверждаются только они (и уходят
    // отдельным документом: одна отметка verified_at); не отмечено ничего — все, как прежде.
    const panels = pickedOf(g.rows).filter(r => r.status === 'resulted');
    if (!panels.length) { toast('Нет результатов для подтверждения.', 'fail'); return; }

    // LAB_PANEL_DEDUP_V1 (ревью L3) — критические — из того, что напечатает бланк:
    // старая копия времени задвоенных панелей вопросом не объявляется.
    // Отметка о проверке ниже ставится всем строкам заказа, как прежде.
    const allResults = [];
    for (const p of panels) allResults.push(...shownResults(p));
    const critical = allResults.filter(x => x.flag === 'critical');

    let prompt = trf('Подтвердить и выдать {n} анализ(ов) для {name}?', { n: panels.length, name: g.patientName }) + '\n\n';
    if (critical.length) {
        prompt += trf('⚠ КРИТИЧЕСКИХ значений: {n}', { n: critical.length }) + '\n';
        for (const x of critical.slice(0, 8)) prompt += `   • ${x.parameter}: ${x.value}${x.unit ? ' ' + x.unit : ''}\n`;
        prompt += '\n' + tr('Сообщите врачу ПЕРЕД подтверждением.') + '\n\n';
    }
    prompt += 'Это финально — результаты отправляются врачу. Продолжить?';
    if (!confirm(prompt)) return;

    try {
        // LAB_TOGETHER_V1 — все анализы — ОДНОЙ записью: время ставит сервер
        // (LAB_CONFIRMED_TIME_V1), и по одной записи на анализ отметки расходились на
        // секунду — подтверждённое вместе уходило несколькими документами.
        const ready = panels.filter((p) => (state.resultsByVs[p.id] || []).length);
        if (!ready.length) { toast('Нет результатов для подтверждения.', 'fail'); return; }
        await stampVerified(ready.flatMap((p) => state.resultsByVs[p.id]), ready.map((p) => p.id));
        toast(critical.length
            ? trf('Подтверждено — {n} критич. значений отмечено для врача.', { n: critical.length })
            : 'Подтверждено и выдано.', 'ok');
        for (const p of panels) state.picked.delete(Number(p.id));   // LAB_DOC_SPLIT_V1
        await fetchAndPaint();
    } catch (e) {
        toast(trf('Не удалось подтвердить: {msg}', { msg: (e && e.message) || e }), 'fail');
    }
}

// LAB_TOGETHER_V1 — отметка подтверждения: показатели — одной записью, строки заказа —
// одной. Вернёт время, которое записал сервер.
async function stampVerified(results, orderIds) {
    const u = currentUser();
    const stamp = nowIso();
    const mark = { verified_by: u.id || null, verified_at: stamp };
    const { data, error } = await supabase.from('lab_results')
        .update(mark).in('id', results.map((x) => x.id)).select('id, verified_at');
    if (error) throw error;
    // Отмечены не все показатели — строку «Выдан» не получает: иначе на бланк ушла бы часть.
    if ((data || []).length !== results.length) throw new Error(tr('Часть показателей не подтвердилась. Обновите страницу и подтвердите ещё раз.'));
    const { error: stErr } = await supabase.from('visit_services')
        .update({ status: 'completed', ...mark }).in('id', orderIds);
    if (stErr) throw stErr;
    return (data[0] && data[0].verified_at) || stamp;
}

// -----------------------------------------------------------------------------
// Modal chrome (local pattern — .modal / .modal-card, no shared helper in ui.js)
// -----------------------------------------------------------------------------
// LAB_PANEL_DEDUP_V1 — opts.unsaved(): есть несохранённый ввод — «Отмена», × и
// щелчок мимо окна сначала спрашивают. close() из ответа — без вопроса (после
// сохранения).
function labModal(title, subtitle, bodyEls, footEls, width = 520, opts = {}) {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    const tryClose = () => { if (!(opts.unsaved && opts.unsaved()) || askUser(tr(UNSAVED_RESULTS_ASK))) close(); };
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: tryClose }));
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: width + 'px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('div', null,
                h('h2', null, Icon('Flask', { size: 16 }), ' ', title),
                subtitle ? h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px' } }, subtitle) : null,
            ),
            h('button', { class: 'modal-close', onclick: tryClose }, '×')),
        h('div', { class: 'modal-body' }, ...bodyEls),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn', type: 'button', onclick: tryClose }, 'Отмена'),
            h('span', { class: 'grow' }),
            ...footEls),
    ));
    document.body.appendChild(overlay);
    return { close };
}

// -----------------------------------------------------------------------------
// Results entry — panel-driven, sex-specific ranges, auto flags
// -----------------------------------------------------------------------------
function refFor(analyte, gender) {
    let low = analyte.ref_low, high = analyte.ref_high;
    if (gender === 'male' && (analyte.ref_low_m != null || analyte.ref_high_m != null)) {
        low = analyte.ref_low_m; high = analyte.ref_high_m;
    } else if (gender === 'female' && (analyte.ref_low_f != null || analyte.ref_high_f != null)) {
        low = analyte.ref_low_f; high = analyte.ref_high_f;
    }
    let text = '';
    if (low != null && high != null) text = `${low}–${high}`;
    else if (low != null) text = `≥ ${low}`;
    else if (high != null) text = `≤ ${high}`;
    else if (analyte.ref_text) text = analyte.ref_text;
    return { low, high, text };
}

function autoFlag(n, low, high) {
    if (!Number.isFinite(n)) return null;
    if (low != null && n < low) return 'low';
    if (high != null && n > high) return 'high';
    if (low == null && high == null) return null;   // no configured range → no flag, never guess «Норма»
    return 'normal';
}

// ageYears переехал в lab-doc.js (LAB_NAMED_RANGES_SHARED_V1) — им пользуется
// и карта пациента, а две копии возраста расходятся первыми.

// LAB_MULTI_REF_V1 — named ranges (cycle phases, pregnancy trimesters, age
// bands) live as JSON on lab_panel_analytes.ref_ranges. THIS reader discards
// label-only slots: they exist so the settings editor (normRanges in
// lab-settings.js, which KEEPS them) can show named rows with blank number
// boxes for the clinic to complete. The two readers are deliberately
// different — do NOT unify them (design doc 2026-08-08, «Why labelled empty
// slots work»): filter in settings and the seeded phases vanish before anyone
// can fill them; stop filtering here and empty phase labels print on reports.
function normRefRanges(raw) {
    let list = raw;
    if (typeof raw === 'string') {
        try { list = JSON.parse(raw || '[]'); } catch (e) { return []; }
    }
    if (!Array.isArray(list)) return [];
    return list.filter(x => x && (x.low != null || x.high != null || String(x.text || '').trim() !== ''));
}

// Sex/age-matched named ranges for display. SAFETY RULE (carried verbatim
// from the server implementation): a matched range only MARKS the likely row
// on screens and printouts — it must NEVER auto-flag a result, because the
// app cannot know cycle phase or pregnancy status. A hormone flagged «high»
// against the wrong phase is a misleading report.
function matchedNamedRanges(analyte, gender, age) {
    return normRefRanges(analyte.ref_ranges).filter(r =>
        (!r.sex || r.sex === gender) &&
        (r.age_min == null || (age != null && age >= r.age_min)) &&
        (r.age_max == null || (age != null && age <= r.age_max)));
}

function fmtNamedRange(r) {
    let v = '';
    if (r.low != null && r.high != null) v = `${r.low}–${r.high}`;
    else if (r.low != null) v = `≥ ${r.low}`;
    else if (r.high != null) v = `≤ ${r.high}`;
    else v = String(r.text || '').trim();
    return (r.label ? r.label + ': ' : '') + v;
}

// -----------------------------------------------------------------------------
// LAB_GROUP_V1 (local port) — analyte resolution + result persistence,
// factored out of the single-order modal so the combined worksheet can reuse
// them instead of a second implementation (per the port's local-differences
// note: results are keyed by lab_results.parameter — the analyte NAME, not an
// analyte id — and the NOT-NULL flag/notes rule below only has to be right in
// one place).
// -----------------------------------------------------------------------------

// Which analytes does this order need (from its panel, or the single-value
// fallback), sex/age-resolved reference ranges, and any already-saved
// lab_results overlaid by matching on PARAMETER NAME. Shared by
// openResultsModal and the worksheet — the one place that knows how to read
// an order's results.
// LAB_SVC_ANALYTE_FALLBACK_V1 — единицы и норма для услуги БЕЗ панели.
//
// «Д-димер» продаётся отдельной строкой прайса, панели у неё нет, а
// services.result_unit/ref_low/ref_high в базе пустые — поэтому в бланке
// колонки «Ед.» и «Норма» оставались пустыми. При этом сама клиника эти
// значения давно знает: показатель «Д-димер» лежит в справочнике
// (lab_analyte_templates, ng/ml) и внутри панели КОАГУЛОГРАММА (0–500).
// Знание было в системе — до бланка оно просто не доходило.
//
// Порядок источников: настройка услуги → справочник показателей → одноимённый
// показатель любой панели. Явно заданное на услуге всегда сильнее найденного
// по имени: если лаборатория переопределила норму для своей услуги, догадка
// не имеет права её перебить.
const _dictCache = new Map();

async function analyteDictLookup(name) {
    const key = String(name || '').trim().toLowerCase();
    if (!key) return null;
    if (_dictCache.has(key)) return _dictCache.get(key);

    let tpl = null, fromPanel = null;
    try {
        const { data } = await supabase.from('lab_analyte_templates')
            .select('*').ilike('name', name).limit(1);
        tpl = (data || [])[0] || null;
    } catch (e) { /* справочник недоступен — просто не подскажем */ }
    try {
        const { data } = await supabase.from('lab_panel_analytes')
            .select('*').ilike('name', name).limit(5);
        // Берём первый показатель, у которого ВООБЩЕ есть норма: одноимённые
        // строки могут лежать в нескольких панелях, и пустая из них бесполезна.
        fromPanel = (data || []).find(x => x.ref_low != null || x.ref_high != null || x.ref_text) || (data || [])[0] || null;
    } catch (e) { /* см. выше */ }

    const found = (tpl || fromPanel)
        ? {
            unit: (tpl && tpl.unit) || (fromPanel && fromPanel.unit) || '',
            value_type: (tpl && tpl.value_type) || (fromPanel && fromPanel.value_type) || 'numeric',
            value_options: (tpl && tpl.value_options) || (fromPanel && fromPanel.value_options) || null,
            decimals: (tpl && tpl.decimals != null) ? tpl.decimals : (fromPanel ? fromPanel.decimals : null),
            // Числовые границы живут ТОЛЬКО на показателях панелей — в
            // справочнике шаблонов таких колонок нет.
            ref_low: fromPanel ? fromPanel.ref_low : null,
            ref_high: fromPanel ? fromPanel.ref_high : null,
            ref_text: fromPanel ? fromPanel.ref_text : null,
            ref_low_m: fromPanel ? fromPanel.ref_low_m : null,
            ref_high_m: fromPanel ? fromPanel.ref_high_m : null,
            ref_low_f: fromPanel ? fromPanel.ref_low_f : null,
            ref_high_f: fromPanel ? fromPanel.ref_high_f : null,
        }
        : null;
    _dictCache.set(key, found);
    return found;
}

// LAB_PANEL_DEDUP_V1 — показатели панели без копий: ключ — «Раздел бланка» и
// имя без пробелов по краям (то же сравнение, что у lab_panel_save и мигр. 271:
// trim, не регистр). Строка стоит на месте ПЕРВОЙ копии (порядок бланка), а
// настройку берёт у САМОЙ НОВОЙ (больший id): в филиале именно её обновляет
// главное здание, у прежних копий единицы и нормы могли устареть.
function uniqueAnalytes(list) {
    const at = new Map();
    const out = [];
    for (const a of list || []) {
        const key = String(a.group_label == null ? '' : a.group_label).trim() + '\u0000' + String(a.name == null ? '' : a.name).trim();
        if (!at.has(key)) { at.set(key, out.length); out.push(a); continue; }
        const i = at.get(key);
        if (Number(a.id) > Number(out[i].id)) out[i] = a;
    }
    return out;
}

// LAB_PANEL_DEDUP_V1 (ревью M2) — сколько строк панели носят это имя (без
// копий): один показатель в нескольких «Разделах бланка» (мазок U/V/C —
// «Лейкоциты» трижды) — законная раскладка, и результат каждого раздела —
// своя строка lab_results с тем же именем. Map(имя без пробелов по краям -> k).
function analyteSlots(list) {
    const m = new Map();
    for (const a of uniqueAnalytes(list)) {
        const n = String(a.name == null ? '' : a.name).trim();
        if (n) m.set(n, (m.get(n) || 0) + 1);
    }
    return m;
}

// LAB_PANEL_DEDUP_V1 — одна строка бланка на показатель, свежая (больший id)
// побеждает: правило карты пациента и «Документов» (LAB_DOC_ALL_ANALYTES_V1).
// Пока панель держала копии, показатель записывался по разу на каждую — и
// бланк печатал его дважды и трижды.
// Ревью M2 — точнее: k САМЫХ НОВЫХ строк на имя, где k — число строк панели с
// этим именем (slots; analyteSlots). У обычной панели k = 1, и записи времени
// копий по-прежнему схлопываются; у мазка U/V/C печатаются все три раздела
// (прежде 9 сохранённых значений печатались тремя — все со значением C).
function latestPerParameter(results, slots = null) {
    const byParam = new Map();
    for (const x of results || []) {
        const k = String(x.parameter || '');
        if (!byParam.has(k)) byParam.set(k, []);
        byParam.get(k).push(x);
    }
    const out = [];
    for (const [k, list] of byParam) {
        const n = Math.max(1, (slots && slots.get(k.trim())) || 1);
        list.sort((a, b) => Number(a.id) - Number(b.id));
        out.push(...list.slice(-n));
    }
    return out.sort((a, b) => Number(a.id) - Number(b.id));
}

// Ревью L3 — результаты заказа так, как их печатает бланк (без скрытых копий
// времени задвоенных панелей): по ним считаются «N показателей», худший флаг
// и критические значения в «Проверить и выдать».
function shownResults(r) {
    return latestPerParameter(state.resultsByVs[r.id] || [], state.slotsByService[r.service_id] || null);
}

// Ревью L3 — сколько строк каждой панели очереди носят одно имя: только имена,
// партиями. Не прочиталось — {} (по строке на имя, как у обычной панели);
// очередь из-за этого не падает. -> { service_id: Map(имя -> k) }
async function loadPanelSlots(rows) {
    const out = {};
    const panelIds = [...new Set((rows || []).map((r) => state.panelByService[r.service_id]).filter(Boolean).map((p) => p.id))];
    if (!panelIds.length) return out;
    try {
        const CH = 150;
        const jobs = [];
        for (let i = 0; i < panelIds.length; i += CH) {
            jobs.push(supabase.from('lab_panel_analytes').select('id,panel_id,name,group_label,active')   // active: ревью lab2 L-3
                .in('panel_id', panelIds.slice(i, i + CH)).limit(100000));
        }
        const byPanel = new Map();
        for (const part of await Promise.all(jobs)) {
            for (const a of ((part && !part.error && part.data) || [])) {
                // Ревью lab2 L-3 (выпуск 3.22.0) — считаются только активные строки панели,
                // как у листа ввода: выключенная строка того же имени в другом разделе
                // добавляла бланку и проверке лишний старый результат.
                if (a.active === 0 || a.active === false) continue;
                if (!byPanel.has(a.panel_id)) byPanel.set(a.panel_id, []);
                byPanel.get(a.panel_id).push(a);
            }
        }
        for (const [sid, p] of Object.entries(state.panelByService)) {
            if (byPanel.has(p.id)) out[sid] = analyteSlots(byPanel.get(p.id));
        }
    } catch (e) { console.warn('[labs] panel slots:', e && e.message); }
    return out;
}

async function resolveAnalyteRows(r, patient) {
    const svc = r.services || {};
    const panel = state.panelByService[r.service_id] || null;
    const existing = state.resultsByVs[r.id] || [];
    const byParam = new Map(existing.map(x => [x.parameter, x]));
    const gender = (patient.gender || '').toLowerCase();
    const age = ageYears(patient.date_of_birth);

    let analytes = [];
    if (panel) {
        const { data } = await supabase.from('lab_panel_analytes')
            .select('*').eq('panel_id', panel.id).order('sort_order').order('id').limit(200);
        // LAB_PANEL_DEDUP_V1 — одна строка листа на показатель, даже если панель
        // ещё хранит его копии (до мигр. 271 и исправления сохранения панели).
        // Сохранённый результат ищется по имени показателя, поэтому все копии
        // получали ОДНУ строку результата: значение вставало в каждую, а правка
        // любой копии, кроме последней, молча терялась.
        analytes = uniqueAnalytes((data || []).filter(a => a.active !== 0));
    }
    if (!analytes.length) {
        // LAB_SVC_ANALYTE_FALLBACK_V1 — у услуги нет панели: собираем показатель
        // сами и недостающие единицы/норму берём из справочника по имени.
        const dict = await analyteDictLookup(svc.name);
        const pick = (own, found) => (own != null && own !== '' ? own : (found != null ? found : null));
        analytes = [{
            code: svc.name, name: svc.name || 'Результат',
            unit: pick(svc.result_unit, dict && dict.unit) || '',
            value_type: (dict && dict.value_type) || 'numeric',
            value_options: dict ? dict.value_options : null,
            decimals: (dict && dict.decimals != null) ? dict.decimals : 2,
            ref_low: pick(svc.ref_low, dict && dict.ref_low),
            ref_high: pick(svc.ref_high, dict && dict.ref_high),
            ref_text: pick(svc.ref_text, dict && dict.ref_text),
            ref_low_m: dict ? dict.ref_low_m : null, ref_high_m: dict ? dict.ref_high_m : null,
            ref_low_f: dict ? dict.ref_low_f : null, ref_high_f: dict ? dict.ref_high_f : null,
        }];
    }
    // LAB_PANEL_DEDUP_V1 (ревью M2) — одно имя на нескольких строках панели
    // (разделы бланка U/V/C): каждой строке — СВОЙ сохранённый результат, по
    // порядку из k самых новых с этим именем. Прежде все три строки получали
    // одну (последнюю, C), и правка U и V переписывала строку C.
    const lineCount = new Map();
    for (const a of analytes) lineCount.set(a.name, (lineCount.get(a.name) || 0) + 1);
    const nth = new Map();
    return analytes.map(a => {
        const ref = refFor(a, gender);
        const k = lineCount.get(a.name) || 1;
        let prev;
        if (k > 1) {
            const j = nth.get(a.name) || 0;
            nth.set(a.name, j + 1);
            prev = existing.filter(x => x.parameter === a.name).sort((x, y) => Number(x.id) - Number(y.id)).slice(-k)[j] || null;
        } else {
            prev = byParam.get(a.name) || byParam.get(a.code) || null;
        }
        const named = matchedNamedRanges(a, gender, age);
        return { a, ref, prev, named, seeded: true };
    });
}

// A blank ad-hoc row for the worksheet's "Добавить свой показатель" — not
// seeded from a panel, so its name/unit/reference are freeform text.
function blankAnalyteEntry() {
    return { a: { name: '', unit: '', value_type: 'numeric' }, ref: { low: null, high: null, text: '' }, prev: null, named: [], seeded: false, flag: 'normal' };
}

// THE write path for lab_results. LAB_SAVE_BATCH_V1 — ОДИН вызов на всю
// панель вместо запроса на каждый показатель.
//
// Раньше здесь стоял цикл с await на каждой строке: общий анализ крови из 28
// показателей давал 29 последовательных обращений к серверу. По сети клиники
// (RTT 15–40 мс) это 0.4–1.2 секунды ожидания там, где сама запись в базу
// занимает 0.06 мс на строку — отсюда и ощущение «подвисает, будто сервер не
// локальный». И главное: обрыв связи посередине оставлял панель наполовину
// записанной.
//
// Сервер (rpc/lab.js) пишет все строки и статус услуги в одной транзакции —
// либо сохраняется весь бланк, либо ничего. Правила flag/notes NOT NULL и
// привязка правки к своей услуге теперь тоже там, в одном месте.
async function saveAnalyteRows(order, rows, notes) {
    const { error } = await supabase.rpc('save_lab_results', {
        visit_service_id: order.id,
        notes: notes || '',
        rows: rows.map((row) => ({
            id: row.prevId || null,
            parameter: row.parameter,
            value: row.value,
            numeric_value: row.numericValue != null ? row.numericValue : null,
            unit: row.unit || null,
            reference_range: row.referenceRange || null,
            ref_low: row.refLow != null ? row.refLow : null,
            ref_high: row.refHigh != null ? row.refHigh : null,
            flag: row.flag || 'normal',
        })),
    });
    if (error) throw new Error(error.message || error);
}

async function openResultsModal(r, patient) {
    const svc = r.services || {};
    const panel = state.panelByService[r.service_id] || null;
    const existing = state.resultsByVs[r.id] || [];
    const gender = (patient.gender || '').toLowerCase();
    const resolved = await resolveAnalyteRows(r, patient);

    // One row of controls per analyte.
    const lines = resolved.map(({ a, ref, prev, named }) => {
        let input;
        if (a.value_type === 'select') {
            const opts = selectOptionsFor(a, prev);
            input = h('select', { style: { width: '100%' } },
                h('option', { value: '' }, '—'),
                ...opts.map(o => h('option', { value: o, selected: prev && prev.value === o }, o)));
        } else if (a.value_type === 'text') {
            input = h('input', { type: 'text', value: prev ? (prev.value || '') : '', style: { width: '100%' } });
        } else {
            input = h('input', {
                type: 'number', step: a.decimals ? String(1 / Math.pow(10, a.decimals)) : '1',
                value: prev ? (prev.value || '') : '', style: { width: '100%' },
            });
        }
        const flagEl = h('span', null, prev ? flagTag(prev.flag) : h('span', { class: 'muted' }, '—'));
        const recompute = () => {
            if (a.value_type !== 'numeric' && a.value_type !== '') return;
            const n = parseFloat(input.value);
            // Flags come from the clinic's own base/sex ranges ONLY — a matched
            // named range (phase/pregnancy) never flags (safety rule).
            const f = autoFlag(n, ref.low, ref.high);
            clear(flagEl);
            flagEl.appendChild(input.value.trim() === '' ? h('span', { class: 'muted' }, '—') : flagTag(f));
        };
        input.addEventListener('input', recompute);
        return { a, ref, prev, input, flagEl, named };
    });

    const grid = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
        h('div', { class: 'row', style: { gap: '10px', padding: '4px 0', fontSize: '12.5px', fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ink-500)' } },
            h('span', { style: { flex: '1 1 40%' } }, 'Показатель'),
            h('span', { style: { flex: '0 0 110px' } }, 'Значение'),
            h('span', { style: { flex: '0 0 70px' } }, 'Ед.'),
            h('span', { style: { flex: '0 0 90px' } }, 'Референс'),
            h('span', { style: { flex: '0 0 86px' } }, 'Флаг'),
        ),
        ...lines.map(L => h('div', { style: { borderTop: '1px solid var(--ink-50)' } },
            h('div', { class: 'row', style: { gap: '10px', padding: L.named.length ? '7px 0 2px' : '7px 0', alignItems: 'center' } },
                h('span', { style: { flex: '1 1 40%', fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-900)', minWidth: 0 } }, L.a.name || L.a.code || '—'),
                h('span', { style: { flex: '0 0 110px' } }, L.input),
                h('span', { class: 'muted', style: { flex: '0 0 70px', fontSize: '12.5px' } }, L.a.unit || ''),
                h('span', { class: 'muted num', style: { flex: '0 0 90px', fontSize: '12.5px' } }, L.ref.text || '—'),
                h('span', { style: { flex: '0 0 86px' } }, L.flagEl),
            ),
            // Named ranges (phase / pregnancy / age band) matched by sex+age —
            // shown as hints only, never fed into the flag (safety rule).
            L.named.length ? h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '0 0 7px', lineHeight: 1.5 } },
                '▸ ' + L.named.map(fmtNamedRange).join(' · ')) : null,
        )),
    );

    const notesTa = h('textarea', { rows: '2', placeholder: 'Комментарий лаборатории (необязательно)' });
    const prevNote = existing.find(x => x.notes);
    if (prevNote) notesTa.value = prevNote.notes || '';

    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Сохранить результаты');
    const m = labModal(
        (panel ? panel.name : (svc.name || 'Результаты')) + ' · ' + accession(r),
        (patient.full_name || '—') + (patient.mrn ? ' · ' + patient.mrn : '') + (gender ? ' · ' + (gender === 'male' ? 'муж' : gender === 'female' ? 'жен' : gender) : ''),
        // EXTERNAL_LAB_V1 — подпись над бланком: результат пришёл из другой клиники.
        [externalLabTag(svc), grid, field('Комментарий', notesTa)],
        // LAB_PANEL_DEDUP_V1 — закрыть с набранным, но не сохранённым — после вопроса.
        [saveBtn], 640, { unsaved: () => lines.some((L) => entryUnsaved(L)) });

    saveBtn.addEventListener('click', async () => {
        const filled = lines.filter(L => String(L.input.value || '').trim() !== '');
        if (!filled.length) { toast('Внесите хотя бы один показатель.', 'fail'); return; }
        saveBtn.disabled = true;
        saveBtn.textContent = tr('Сохраняем…');
        try {
            const rows = filled.map(L => {
                const raw = String(L.input.value).trim();
                const n = parseFloat(raw);
                const isNum = (L.a.value_type || 'numeric') === 'numeric' && Number.isFinite(n);
                return {
                    parameter: L.a.name || L.a.code || 'Результат',
                    value: raw,
                    numericValue: isNum ? n : null,
                    unit: L.a.unit || null,
                    referenceRange: L.ref.text || null,
                    refLow: L.ref.low,
                    refHigh: L.ref.high,
                    // Flag only when the clinic configured a range; named
                    // (phase/age) ranges NEVER flag — safety rule.
                    flag: (isNum ? autoFlag(n, L.ref.low, L.ref.high) : null) || 'normal',
                    prevId: L.prev ? L.prev.id : null,
                };
            });
            await saveAnalyteRows(r, rows, notesTa.value.trim());
            toast('Результаты сохранены — на проверку', 'ok');
            m.close();
            await fetchAndPaint();
        } catch (e) {
            toast(trf('Не удалось сохранить: {msg}', { msg: (e && e.message) || e }), 'fail');
            saveBtn.disabled = false;
            saveBtn.textContent = tr('Сохранить результаты');
        }
    });
}

// -----------------------------------------------------------------------------
// LAB_WORKSHEET_V1 (local port) — one worksheet for the whole patient-visit:
// every analysis as a section, results for all of them entered and saved in
// one action. Ported from the server's openPatientWorksheet / wsSection /
// easyRow, routed through resolveAnalyteRows + saveAnalyteRows above (the
// SAME data/save path openResultsModal uses) rather than a second implementation.
// -----------------------------------------------------------------------------

// Collect a single sample from inside the worksheet — the same status transition
// as «Проба взята» in the queue (LAB_STATUS_TICKS_V1 tickBar; local's state machine needs the explicit
// 'collected' status write; sample_collected_at alone isn't enough locally).
async function wsCollect(p, repaint) {
    const stamp = nowIso();
    const ok = await advance(p, { status: 'collected', sample_collected_at: stamp }, 'Проба собрана.');
    if (!ok) return;
    p.status = 'collected';
    p.sample_collected_at = stamp;
    repaint();
}

// LAB_PANEL_DEDUP_V1 — вопрос перед закрытием окна с несохранённым вводом.
const UNSAVED_RESULTS_ASK = 'Внесённые результаты не сохранены. Закрыть без сохранения?';
// Нет окна вопроса (встроенный браузер без confirm) — не держать человека в окне.
const askUser = (q) => (typeof window !== 'undefined' && window && typeof window.confirm === 'function' ? window.confirm(q) : true);
// Набрано и не сохранено: значение строки отличается от сохранённого, или
// написано заключение по панели. Очищенное сохранённое значение — не ввод:
// «Сохранить всё» пустые строки и так не пишет.
// Ревью S3, H-1 — кроме таблицы посева (matrix): там очищенная ячейка — правка
// (снятая степень), и «Сохранить всё» её пишет пустой.
function entryUnsaved(e, matrix = false) {
    const cur = String((e.input && e.input.value) || '').trim();
    if (cur === '') return matrix && clearedMatrixCell(e);
    if (cur !== String((e.prev && e.prev.value) || '').trim()) return true;
    // Ревью L5 — у сохранённого значения поправлена одна «Оценка» (флаг листа):
    // «Сохранить всё» её запишет, а закрытие без вопроса молча теряло.
    return !!e.prev && e.flag != null && String(e.flag || 'normal') !== String(e.prev.flag || 'normal');
}
function worksheetUnsaved(sections) {
    return (sections || []).some((s) => (s.interpEl && String(s.interpEl.value || '').trim() !== '') || (s.entries || []).some((e) => entryUnsaved(e, !!s.matrix)));
}
// Ревью S3, H-1 — ячейка таблицы посева, у которой была сохранённая степень, а
// сейчас пусто: лаборант степень СНЯЛ (перенёс «++» из «Резистентный» в
// «Чувствительный»). Без записи пустого старое «++» оставалось в lab_results, и
// бланк печатал отметку в обеих графах.
function clearedMatrixCell(e) {
    return String((e.input && e.input.value) || '').trim() === '' && !!e.prev && String(e.prev.value == null ? '' : e.prev.value).trim() !== '';
}

function wsRowPayload(e) {
    const raw = String((e.input && e.input.value) || '').trim();
    const n = parseFloat(raw.replace(',', '.'));
    const isNum = (e.a.value_type || 'numeric') === 'numeric' && Number.isFinite(n);
    return {
        parameter: e.a.name || e.a.code || 'Результат',
        value: raw,
        numericValue: isNum ? n : null,
        unit: e.a.unit || null,
        referenceRange: e.ref.text || null,
        refLow: e.ref.low,
        refHigh: e.ref.high,
        flag: e.flag || 'normal',
        prevId: e.prev ? e.prev.id : null,
    };
}

// LAB_ENTRY_V2 (local port) — one clean form line: parameter is a label when
// seeded from the clinic panel (the tech only types the value); an ad-hoc row
// is fully editable. The flag select auto-suggests from the value + range
// (same as openResultsModal's recompute) but a manual pick of
// abnormal/critical is never silently downgraded by further typing — same
// safety rule as the server's easyRow/maybeAutoFlag.
function wsAnalyteLine(e, onRemove) {
    const flagSel = h('select', {
        class: 'le-flag',
        onchange: (ev) => { e.flag = ev.target.value; applyFlag(); },
    },
        // LAB_WS_V2 — words, no emoji: the colour is the select's own class
        h('option', { value: 'normal' }, 'Норма'),
        h('option', { value: 'high' }, 'Выше нормы'),
        h('option', { value: 'low' }, 'Ниже нормы'),
        h('option', { value: 'abnormal' }, 'Отклонение'),
        h('option', { value: 'critical' }, 'Критично'),
    );

    // LAB_SELECT_OPTIONS_V1 — the value control follows the analyte's value_type,
    // exactly like openResultsModal: «список» must be a dropdown of the clinic's
    // own answers (Прозрачная / Мутная, Rh+ / Rh-), not a free-text box. Typed
    // free text for a coded answer is a data-quality problem on the printed
    // report, so this branch is not cosmetic.
    // LAB_PANEL_DEDUP_V1 — набранное живёт на самой строке (e.draft), а не только
    // в поле ввода. Корзина у строки и «Добавить свой показатель» перерисовывают
    // весь раздел (renderRows), и поле заполнялось заново только сохранённым
    // значением: всё набранное, но ещё не сохранённое, молча пропадало — и на
    // бланк не попадало.
    const savedVal = e.draft != null ? e.draft : (e.prev ? (e.prev.value || '') : '');
    const valInp = e.a.value_type === 'select'
        ? h('select', {
            class: 'le-val le-val-sel',
            // 'change' rather than 'input': the flag hook only reacts to numbers
            // anyway, but a select's committed value is what the payload reads.
            onchange: () => { e.draft = valInp.value; maybeAutoFlag(); },
        },
            h('option', { value: '' }, '—'),
            ...selectOptionsFor(e.a, e.prev).map(o => h('option', { value: o, selected: savedVal === o }, o)))
        : h('input', {
            class: 'le-val', type: 'text',
            inputmode: (e.a.value_type === 'text' ? 'text' : 'decimal'),
            value: savedVal, placeholder: '—',
            oninput: () => { e.draft = valInp.value; maybeAutoFlag(); },
        });

    function maybeAutoFlag() {
        if (e.flag === 'critical' || e.flag === 'abnormal') return;
        const raw = String(valInp.value || '').trim().replace(',', '.');
        const n = parseFloat(raw);
        if (!Number.isFinite(n)) return;
        const f = autoFlag(n, e.ref.low, e.ref.high);
        if (f) { e.flag = f; flagSel.value = f; applyFlag(); }
    }

    const nameEl = e.seeded
        ? h('span', { class: 'le-name' }, e.a.name || e.a.code || '—')
        : h('input', { class: 'le-inp-sm', value: e.a.name || '', placeholder: 'Показатель',
            oninput: (ev) => { e.a.name = ev.target.value; } });
    // LAB_FILL_EMPTY_UNIT_V1 — известные единицы и норму показываем текстом
    // (их незачем править и опасно задеть случайно), а ПУСТЫЕ отдаём полем
    // ввода. Иначе лаборант видит дыру в бланке и ничего не может с ней
    // сделать: заполнить можно только в настройках, то есть не сейчас и не
    // здесь. Введённое сохраняется в самом результате (lab_results.unit /
    // reference_range) и попадает в печатный бланк.
    // LAB_WORDS_NO_UNITS_V1 (2026-09-16) — у СЛОВА нет ни единиц, ни нормы-числа.
    // «Пенициллин — устойчивый», «Хеликобактер — положительно», группа крови:
    // пустые поля «ед.» и «норма» в такой строке не заполнить осмысленно, а
    // заполненные уезжают на печатный бланк графой с прочерком. Заданное в
    // справочнике (например, норма «Отрицательно») показываем как есть.
    const isWords = e.a.value_type === 'text' || e.a.value_type === 'select';
    const unitEl = e.a.unit
        ? h('span', { class: 'le-unit' }, e.a.unit)
        : isWords ? h('span', { class: 'le-unit' })
        : h('input', { class: 'le-inp-sm', tabindex: '-1', value: e.a.unit || '', placeholder: 'ед.',
            oninput: (ev) => { e.a.unit = ev.target.value; } });
    const refEl = e.ref.text
        ? h('span', { class: 'le-ref' }, e.ref.text)
        : isWords ? h('span', { class: 'le-ref' })
        : h('input', { class: 'le-inp-sm', tabindex: '-1', value: e.ref.text || '', placeholder: 'норма',
            oninput: (ev) => { e.ref.text = ev.target.value; } });

    const row = h('div', { class: 'le-row' },
        nameEl, valInp, unitEl, refEl, flagSel,
        // LAB_TAB_NEXT_VALUE_V1 — кнопка удаления вне обхода Tab: действие
        // разрушительное, и попадать в него вслепую при быстром вводе нельзя.
        // Мышью доступна как прежде.
        canDelete('labs')
            ? h('button', { class: 'lw-del', type: 'button', tabindex: '-1', title: 'Удалить показатель', onclick: onRemove }, Icon('Trash', { size: 12 }))
            : h('span'),
    );
    function applyFlag() {
        const f = e.flag || 'normal';
        row.className = 'le-row' + (f === 'critical' ? ' crit' : f === 'normal' ? '' : ' out');
        flagSel.className = 'le-flag ' + (f === 'critical' ? 'flag-crit' : f === 'normal' ? 'flag-normal' : 'flag-high');
        if (flagSel.value !== (e.flag || 'normal')) flagSel.value = e.flag || 'normal';
    }
    e.flag = e.flag || (e.prev ? (e.prev.flag || 'normal') : 'normal');
    applyFlag();
    e.input = valInp;
    return row;
}

// LAB_MATRIX_PANEL_V1 — лист ввода панели-таблицы: по таблице на раздел.
function wsMatrixSection(section, matrix) {
    section.matrix = true;   // ревью S3, H-1 — «Сохранить всё» пишет и очищенные ячейки
    const p = section.panel;
    const svc = p.services || {};
    const byCell = new Map();
    for (const e of section.entries) byCell.set(String(e.a.group_label || '') + '\u0000' + String(e.a.name || ''), e);
    const cellSelect = (e) => {
        const saved = e.draft != null ? e.draft : (e.prev ? (e.prev.value || '') : '');
        const sel = h('select', { class: 'le-val le-val-sel', 'data-matrix-cell': e.a.name, 'aria-label': e.a.name,
            onchange: () => { e.draft = sel.value; } },
            h('option', { value: '' }, ''),
            ...matrix.scale.concat(saved && !matrix.scale.includes(saved) ? [saved] : []).map((o) => h('option', { value: o, selected: saved === o }, o)));
        sel.value = saved;
        e.input = sel;
        e.flag = e.flag || (e.prev ? (e.prev.flag || 'normal') : 'normal');
        return sel;
    };
    const tables = matrix.sections.map((s) => h('table', { class: 'lw-mx', style: { width: '100%', borderCollapse: 'collapse', marginTop: '8px' } },
        h('thead', null, h('tr', null,
            h('th', { style: { textAlign: 'left', padding: '4px 6px', borderBottom: '1px solid var(--ink-100)' } }, s.title),
            ...s.columns.map((c) => h('th', { style: { padding: '4px 6px', borderBottom: '1px solid var(--ink-100)', textAlign: 'center' } }, c)))),
        h('tbody', null, ...s.rows.map((r) => h('tr', null,
            h('td', { style: { padding: '3px 6px' } }, r),
            ...s.columns.map((c) => {
                const e = byCell.get(s.title + '\u0000' + cellName(r, c));
                return h('td', { style: { padding: '3px 6px', textAlign: 'center' } }, e ? cellSelect(e) : '—');
            }))))));
    const interpEl = h('textarea', { rows: '2', placeholder: 'Заключение по этой панели (необязательно)' });
    section.interpEl = interpEl;
    const st = ST[p.status] || { label: p.status || '—', kind: '' };
    return h('div', { class: 'lw-sec', 'data-matrix-section': '' },
        h('div', { class: 'lw-sec-head' },
            tubePill(svc.tube_color),
            h('div', { class: 'lw-sec-title' }, svc.name || '—', externalLabTag(svc)),
            Tag(st.label, { kind: st.kind, dot: true })),
        h('div', { class: 'lw-sec-body' },
            ...tables,
            h('div', { class: 'lw-concl' }, h('label', null, 'Заключение по панели'), interpEl)));
}

// One analysis = one section in the worksheet.
function wsSection(section) {
    const p = section.panel;
    const svc = p.services || {};
    const listEl = h('div', { class: 'le-list' });
    // LAB_MATRIX_PANEL_V1 (решение владельца п. 7) — панель-таблица вводится сеткой:
    // раздел — заголовок, графы раздела — столбцы, в ячейке — степень из шкалы.
    // Ячейка — тот же показатель панели («строка · графа» раздела), и «Сохранить всё»
    // пишет её, как любую строку листа (wsRowPayload).
    const matrix = panelMatrix(state.panelByService[p.service_id]);
    if (matrix) return wsMatrixSection(section, matrix);
    function renderRows() {
        // LAB_PANEL_DEDUP_V1 — перед перерисовкой забрать набранное из полей:
        // новая строка возьмёт его (e.draft), а не только сохранённое значение.
        for (const e of section.entries) if (e.input) e.draft = e.input.value;
        clear(listEl);
        section.entries.forEach((e, i) => listEl.appendChild(wsAnalyteLine(e, () => { section.entries.splice(i, 1); renderRows(); })));
    }
    renderRows();

    const interpEl = h('textarea', { rows: '2', placeholder: 'Заключение по этой панели (необязательно)' });
    section.interpEl = interpEl;

    const st = ST[p.status] || { label: p.status || '—', kind: '' };
    const collectSlot = h('span');
    function paintCollect() {
        clear(collectSlot);
        if (p.status === 'added') {
            collectSlot.appendChild(h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Ожидает кассу'));
        } else if (!p.sample_collected_at) {
            collectSlot.appendChild(h('button', {
                class: 'btn btn-primary btn-sm', type: 'button',
                onclick: () => wsCollect(p, paintCollect),
            }, Icon('Flask', { size: 13 }), ' Собрать образец'));
        } else {
            collectSlot.appendChild(h('span', { class: 'tag tag-ok', style: { fontSize: '12.5px' } }, 'Проба собрана'));
        }
    }
    paintCollect();

    return h('div', { class: 'lw-sec' },
        h('div', { class: 'lw-sec-head' },
            tubePill(svc.tube_color),
            h('div', { class: 'lw-sec-title' }, svc.name || '—', externalLabTag(svc)),   // EXTERNAL_LAB_V1
            Tag(st.label, { kind: st.kind, dot: true }),
            h('span', { style: { flex: 1 } }),
            collectSlot,
        ),
        h('div', { class: 'lw-sec-body' },
            h('div', { class: 'le-head' },
                h('span', null, 'Показатель'), h('span', { style: { textAlign: 'center' } }, 'Результат'),
                h('span', null, 'Ед.'), h('span', null, 'Норма'), h('span', { style: { textAlign: 'center' } }, 'Оценка'), h('span', null, ''),
            ),
            listEl,
            h('button', {
                class: 'lw-add', type: 'button',
                onclick: () => { section.entries.push(blankAnalyteEntry()); renderRows(); },
            }, Icon('Plus', { size: 13 }), ' Добавить свой показатель'),
            h('div', { class: 'lw-concl' }, h('label', null, 'Заключение по панели'), interpEl),
        ),
    );
}

async function openPatientWorksheet(g, patient, tubes = [], days = []) {   // tubes: LAB_TUBE_LABEL_V1 (ревью U11, M2) — пробирки карточки; days: LAB_ONE_BARCODE_V1
    const panels = g.rows;
    if (!panels.length) { toast('Нет анализов для этого пациента.', 'warn'); return; }

    const sections = [];
    for (const p of panels) {
        const entries = await resolveAnalyteRows(p, patient);
        sections.push({ panel: p, entries, interpEl: null });
    }

    // LAB_PANEL_DEDUP_V1 — закрыть окно с несохранённым вводом можно только
    // после вопроса: «Закрыть», ×, щелчок мимо окна и Escape. Прежде все пути
    // закрывали молча, и набранное, но не сохранённое пропадало — а бланк
    // печатает ровно сохранённое. После «Сохранить всё» окно закрывается сразу.
    const overlay = h('div', { class: 'modal' });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const askClose = () => { if (!worksheetUnsaved(sections) || askUser(tr(UNSAVED_RESULTS_ASK))) close(); };
    const onKey = (ev) => { if (ev && ev.key === 'Escape') askClose(); };
    document.addEventListener('keydown', onKey);
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: askClose }));

    const body = h('div', { class: 'modal-body' });
    body.appendChild(h('div', { class: 'lw-patient' },
        h('div', { class: 'avatar ' + avColor(g.patientId || g.patientMrn || g.patientName) }, initials(g.patientName)),
        h('div', { style: { flex: 1, minWidth: '180px' } },
            h('div', { class: 'nm' }, g.patientName),
            h('div', { class: 'lw-meta' },
                ...[
                    g.patientMrn ? 'ID · ' + g.patientMrn : '',
                    g.patientSex === 'male' ? 'М' : g.patientSex === 'female' ? 'Ж' : '',
                    panels.length + ' ' + pluralRu(panels.length, 'анализ', 'анализа', 'анализов'),
                ].filter(Boolean).map(t => h('span', { class: 'chip' }, t))),
        ),
        // LAB_WS_V2 — the sample number is the same quiet, copyable mono button
        // as in the queue (LAB_CARD_V3), not a black block louder than the name.
        // LAB_TUBE_LABEL_V1 (ревью U11, M2) — номера тех же пробирок, что на карточке,
        // по кнопке на пробирку; было g.accession — самая новая видимая строка.
        // LAB_ONE_BARCODE_V1 — номер дня визита, как на карточке и этикетке.
        h('div', { class: 'lw-accwrap' }, ...labelChips(days || [], tubes || [], g.accession)),
    ));

    for (const section of sections) body.appendChild(wsSection(section));

    // LAB_TAB_NEXT_VALUE_V1 — Tab ведёт к СЛЕДУЮЩЕМУ ПОКАЗАТЕЛЮ, а не к соседнему
    // контролу той же строки. В строке порядок DOM такой: значение → флаг →
    // «удалить», поэтому обычный Tab после каждого значения заходил в выпадающий
    // список флага и в кнопку удаления: чтобы внести 28 показателей ОАК, лаборант
    // жал Tab 84 раза и трижды рисковал попасть в «Удалить».
    // Флаг подставляется автоматически (maybeAutoFlag), править его нужно редко —
    // он остаётся доступен мышью, а Tab из него тоже уходит на следующее значение.
    // Обработчик делегирован на контейнер: строки перерисовываются (renderRows),
    // и вешать слушатель на каждое поле пришлось бы заново после каждой правки.
    // Enter / стрелки вниз-вверх работают как в таблице — привычно для ввода серии.
    body.addEventListener('keydown', (ev) => {
        const inField = ev.target && ev.target.closest && ev.target.closest('.le-val, .le-flag');
        if (!inField) return;
        const isTab = ev.key === 'Tab';
        // Enter в <select> открывает список — там его не перехватываем.
        const isEnter = ev.key === 'Enter' && ev.target.tagName !== 'SELECT';
        const isDown = ev.key === 'ArrowDown' && ev.target.tagName !== 'SELECT';
        const isUp = ev.key === 'ArrowUp' && ev.target.tagName !== 'SELECT';
        if (!isTab && !isEnter && !isDown && !isUp) return;

        const fields = [...body.querySelectorAll('.le-val')];
        if (fields.length < 2) return;
        // Из флага возвращаемся к значению его же строки, чтобы шаг был предсказуем.
        const origin = ev.target.classList.contains('le-flag')
            ? ev.target.closest('.le-row').querySelector('.le-val')
            : ev.target;
        const i = fields.indexOf(origin);
        if (i < 0) return;

        const back = isUp || (isTab && ev.shiftKey);
        const next = fields[back ? i - 1 : i + 1];
        // На краях списка не мешаем: Tab уходит из таблицы в кнопки формы.
        if (!next) return;
        ev.preventDefault();
        next.focus();
        if (typeof next.select === 'function') next.select();   // сразу перезаписать значение
    });

    async function saveAll() {
        let saved = 0;
        try {
            for (const section of sections) {
                // Ревью S3, H-1 — у таблицы посева и очищенная ячейка с прежней
                // степенью: уходит value '' (сервер её принимает, бланк печатает пустую графу).
                const rows = section.entries
                    .filter(e => String((e.input && e.input.value) || '').trim() !== '' || (section.matrix && clearedMatrixCell(e)))
                    .map(wsRowPayload);
                if (!rows.length) continue;
                await saveAnalyteRows(section.panel, rows, section.interpEl ? section.interpEl.value.trim() : '');
                saved++;
            }
            if (!saved) { toast('Добавьте хотя бы один результат.', 'warn'); return; }
            toast('Результаты сохранены — на проверку', 'ok');
            close();
            await fetchAndPaint();
        } catch (e) {
            toast(trf('Не удалось сохранить: {msg}', { msg: (e && e.message) || e }), 'fail');
        }
    }

    overlay.appendChild(h('div', { class: 'modal-card lw-modal', style: { width: '1040px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Flask', { size: 16 }), ' ', tr('Результаты анализов'), ' · ', g.patientName),
            h('button', { class: 'modal-close', onclick: askClose }, '×')),
        body,
        h('footer', { class: 'modal-foot' },
            h('span', { class: 'muted lw-hint' }, tr('Enter или ↓ — к следующему показателю. Оценка ставится сама по норме; её можно поправить.')),
            h('button', { class: 'btn', type: 'button', onclick: askClose }, 'Закрыть'),
            h('span', { class: 'grow' }),
            h('button', {
                class: 'btn btn-primary', type: 'button',
                onclick: async (ev) => {
                    // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                    // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                    const btn = ev.currentTarget;
                    btn.disabled = true;
                    try { await saveAll(); }
                    finally { if (btn && btn.isConnected) btn.disabled = false; }
                },
            }, Icon('Check', { size: 14 }), ' Сохранить всё'),
        ),
    ));
    document.body.appendChild(overlay);
    // LAB_TAB_NEXT_VALUE_V1 — курсор сразу в первое поле значения: ввод серии
    // начинается с клавиатуры, без обязательного клика мышью.
    const first = body.querySelector('.le-val');
    if (first) { first.focus(); if (typeof first.select === 'function') first.select(); }
}

// -----------------------------------------------------------------------------
// «Проверить и выдать»
// -----------------------------------------------------------------------------
function verifyDialog(r, patient, results) {
    if (refuseSignWhileActing()) return;   // ADMIN_ACT_AS_V1 (R3) — от чужого имени не выдаётся
    if (!results.length) { toast('Сначала внесите результаты.', 'fail'); return; }
    const printCb = h('input', { type: 'checkbox', checked: true });
    const okBtn = lockSignButton(h('button', { class: 'btn btn-primary', type: 'button' }, 'Подтвердить и выдать'));   // ADMIN_ACT_AS_V1 (R3)

    // LAB_PANEL_DEDUP_V1 (ревью L3) — на проверку показывается то, что напечатает бланк
    // (без скрытых копий); отметка о проверке ниже ставится всем строкам заказа.
    const rows = latestPerParameter(results, state.slotsByService[r.service_id] || null).map(x => h('div', { class: 'row', style: { gap: '10px', padding: '6px 0', borderBottom: '1px solid var(--ink-50)', fontSize: '12.5px' } },
        h('span', { style: { flex: 1, fontWeight: 600 } }, x.parameter || '—'),
        h('span', { class: 'num' }, [x.value, x.unit].filter(Boolean).join(' ')),
        h('span', { class: 'muted num', style: { flex: '0 0 90px' } }, x.reference_range || '—'),
        h('span', { style: { flex: '0 0 86px' } }, flagTag(x.flag)),
    ));

    const m = labModal(trf('Проверка · {acc}', { acc: accession(r) }),
        (patient.full_name || '—') + (patient.mrn ? ' · ' + patient.mrn : ''),
        [
            ...rows,
            h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', fontSize: '12.5px', color: 'var(--ink-700)', cursor: 'pointer' } },
                printCb, 'Распечатать бланк результатов'),
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '6px' } },
                'После подтверждения результаты появятся в карте пациента (вкладка «Документы»).'),
        ],
        [okBtn], 600);

    okBtn.addEventListener('click', async () => {
        okBtn.disabled = true;
        okBtn.textContent = tr('Подтверждаем…');
        try {
            const u = currentUser();
            // LAB_CONFIRMED_TIME_V1 — время подтверждения ставит сервер (routes/db.js
            // stampVerifiedServerTime); бланк, напечатанный сразу, берёт записанное.
            const printStamp = await stampVerified(results, [r.id]);   // LAB_TOGETHER_V1
            toast(trf('Результаты выданы — {acc}', { acc: accession(r) }), 'ok');
            m.close();
            if (printCb.checked) printReport(r, patient, results, { verifiedAt: printStamp, verifiedBy: u.full_name || u.username || '' });
            await fetchAndPaint();
        } catch (e) {
            toast(trf('Не удалось подтвердить: {msg}', { msg: (e && e.message) || e }), 'fail');
            okBtn.disabled = false;
            okBtn.textContent = tr('Подтвердить и выдать');
        }
    });
}

// -----------------------------------------------------------------------------
// LAB_BLANK_DESIGNED_V1 — бланк печатается ШАБЛОНОМ ИЗ «Настройки → Документы»
// -----------------------------------------------------------------------------
// Раньше здесь собиралась собственная таблица и уходила в printableSheet как
// type:'results'. Типа с таким именем в renderDesignedVariant нет, поэтому
// документ рисовался СТАРОЙ обёрткой .sheet — а она display:flex с
// overflow:hidden. Chrome не разбивает flex-контейнер на страницы и обрезает
// лишнее: бланк на несколько анализов печатался одной страницей с обрубленным
// низом, а расставленные по секциям break-inside:avoid не работали вовсе —
// внутри flex-контейнера они игнорируются.
//
// Шаблон из «Документов» (doc-variants.js → labClassic/labCompact) — обычный
// блочный лист с @page A4: страницы делятся правильно, панель не рвётся
// пополам, и бланк выглядит так же, как в предпросмотре настроек. Он же
// двуязычный (ru/uz) и умеет несколько панелей одним документом (d.groups),
// что и требовалось от «Бланка».

// Правила флага, позиции метки и формата дат живут в lab-doc.js: тот же бланк
// печатает карта пациента, и разойтись эти правила не должны.

// Коды показателей и именованные диапазоны берём из панели услуги. Совпавший
// по полу/возрасту диапазон только ПОМЕЧАЕТСЯ (шаблон подсветит строку,
// начинающуюся с '•') и никогда не меняет флаг — то же правило безопасности,
// что и в форме ввода.
// LAB_NAME_MATCH_V1 — показатель ищется по имени БЕЗ учёта регистра и пробелов.
//
// В панели показатель называется «ферритин», а в результат записано «Ферритин».
// Ключ Map был чувствителен к регистру, поэтому поиск промахивался, и бланк
// терял СРАЗУ ВСЁ, что берётся из аналита: единицу измерения, референс и
// именованные диапазоны. Внешне это выглядело как «норма не задана», хотя она
// задана — просто с большой буквы в одном месте и с маленькой в другом.
// nk переехал в lab-analyte-index.js — нормализация имени должна быть одна
// на все места, иначе поиск показателя снова начнёт расходиться.

// LAB_ANALYTE_INDEX_V1 — поиск показателя вынесен в lab-analyte-index.js и
// используется ещё и картой пациента. Здесь остаётся только то, что знает
// именно лаборатория: показатели ПАНЕЛИ этой услуги (они важнее общего
// справочника) и коды для колонки рядом с названием.
async function labPanelHints(r) {
    const codeByName = new Map();
    const local = new Map();
    // LAB_PANEL_IS_TRUTH_V1 — показатели панели нужны и СПИСКОМ, в порядке
    // sort_order: по нему сопоставляются результаты, когда имена разошлись.
    let panelList = [];
    const panel = state.panelByService[r.service_id];
    if (panel) {
        try {
            const { data } = await supabase.from('lab_panel_analytes')
                .select('*').eq('panel_id', panel.id).order('sort_order').order('id').limit(200);
            panelList = uniqueAnalytes(data || []);   // LAB_PANEL_DEDUP_V1 — копии не сдвигают сопоставление «по порядку»
            for (const a of panelList) {
                if (a.name && a.code) codeByName.set(nk(a.name), a.code);
                if (a.name) local.set(nk(a.name), a);
                if (a.code) local.set(nk(a.code), a);
            }
        } catch (e) { /* бланк печатается и без подсказок */ }
    }
    return { codeByName, local, panelList, idx: await analyteIndex() };
}

async function labGroupFor(r, patient, allResults) {
    const svc = r.services || {};
    const { codeByName, local, panelList, idx } = await labPanelHints(r);
    // LAB_PANEL_DEDUP_V1 — одна строка бланка на показатель, свежая побеждает;
    // ревью M2 — по строке на каждый раздел, где панель держит это имя (U/V/C).
    const results = latestPerParameter(allResults, analyteSlots(panelList.filter((a) => a.active !== 0 && a.active !== false)));   // ревью lab2 L-3 — как лист ввода: только активные
    const gender = (patient.gender || '').toLowerCase();
    const age = ageYears(patient.date_of_birth);

    // LAB_PANEL_IS_TRUTH_V1 — результаты заказа сопоставляются с показателями
    // панели ЕГО услуги: сначала по имени, остальные по порядку (см. lab-doc).
    // Правка имени в справочнике больше не отрывает нормы от старых заказов.
    const byPanelOrder = matchResultsToAnalytes(panelList, results.map((x) => x.parameter));

    const tests = results.map((x, xi) => {
        // Порядок источников: панель услуги (имя или позиция) -> справочник
        // точно -> справочник по словам -> норма самой услуги (одиночные
        // анализы без панели).
        const svc0 = r.services || {};
        const analyte = byPanelOrder[xi]
            || resolveAnalyte(idx, x.parameter, local)
            || (svc0.ref_low != null || svc0.ref_high != null || svc0.ref_text
                ? { ref_low: svc0.ref_low, ref_high: svc0.ref_high, ref_text: svc0.ref_text }
                : null);

        // Именованные диапазоны берём У НАЙДЕННОГО показателя, а не только у
        // панели этой услуги: иначе у ФСГ, найденного в общем справочнике,
        // пропадали все четыре фазы цикла, и женщине печаталась мужская норма.
        const named = namedRangeCell(analyte, gender, age);

        // Подходящая фаза уже помечена — пол не помечаем, чтобы жирной осталась
        // одна строка.
        const refText = labRefText(analyte, named.marked ? '' : gender, x.reference_range, named.texts);

        // При двух и более диапазонах автоматический флаг не ставится: фазу
        // цикла программа знать не может, решает врач.
        const manyRanges = named.count >= 2;

        return {
            name: x.parameter,
            code: codeByName.get(nk(x.parameter)) || '',
            value: x.value == null || x.value === '' ? '—' : String(x.value),
            unit: x.unit || (analyte && analyte.unit) || '',
            ref: refText,
            flag: manyRanges ? '' : labFlagCell(x),
            pos: manyRanges ? null : labPosCell(x, analyte, gender),   // LAB_BAR_FROM_REF_V1
        };
    });

    // LAB_BLANK_DIAG_V1 — короткий отчёт в консоль при каждой печати бланка.
    //
    // Спор «у меня нормы не печатаются» / «а у меня всё находится» неразрешим,
    // пока обе стороны смотрят в разные места. Здесь видно ровно то, что решила
    // программа для КАЖДОГО показателя: нашла ли, где нашла, что напечатает.
    // Открыть консоль (F12) -> нажать «Бланк» -> прислать эти строки.
    /* i18n-exempt-start: console-диагностика бланка (F12), не текст экрана */
    try {
        const diag = results.map((x, xi) => {
            const w = byPanelOrder[xi]
                ? { how: 'панель услуги', analyte: byPanelOrder[xi] }
                : resolveAnalyteWhy(idx, x.parameter, local);
            return {
                'показатель': x.parameter,
                'найден': w.how,
                'из справочника': w.analyte ? w.analyte.name : '',
                'напечатает': (tests[xi] || {}).ref || '',
            };
        });
        const ok = diag.filter((d) => d['напечатает'] && d['напечатает'] !== '—').length;
        console.groupCollapsed(`[бланк] ${svc.name || 'Анализ'} — норма есть у ${ok} из ${diag.length}`);
        console.table(diag);
        console.info('показателей в справочнике:', idx ? idx.exact.size : 0,
                     '| спорных имён:', idx ? idx.conflicts.size : 0,
                     '| показателей своей панели:', local ? local.size : 0);
        console.groupEnd();
    } catch (e) { /* диагностика не должна мешать печати */ }
    /* i18n-exempt-end */

    // Анализ без результатов ПЕЧАТАЕТСЯ ВСЁ РАВНО, строкой-заглушкой: бланк
    // перечисляет все назначенные анализы, иначе по нему не видно, что
    // что-то ещё не готово.
    if (!tests.length) {
        tests.push({ name: 'Результаты ещё не внесены', code: '', value: '—', unit: '', ref: '—', flag: 'N', pos: null });
    }

    // Номер образца в заголовке панели: у каждого анализа своя пробирка со
    // своим штрих-кодом, и на бланке он должен стоять рядом со своей таблицей.
    // LAB_MATRIX_PANEL_V1 — панель-таблица печатается таблицей (doc-variants.js matrixHtml).
    // TG_LAB_MATRIX_V1 — та же часть группы, что у карты, «Документов», бота и истории болезни.
    return { title: `${svc.name || 'Анализ'} · № ${accession(r)}`, tests, ...matrixGroupPart(state.panelByService[r.service_id], results) };   // i18n-exempt: заголовок печатного бланка анализа
}

async function buildLabDoc(rows, patient, opts = {}) {
    const groups = [];
    for (const r of rows) {
        groups.push(await labGroupFor(r, patient, state.resultsByVs[r.id] || []));
    }
    const first = rows[0] || {};
    // PRINT_PERFORMER_V1 (решение владельца п. 9) — подпись — тот, кто подтвердил анализы
    // («Проверить и выдать» / «Подтвердить»: verified_by строки), и при перепечатке тоже;
    // было — имя только в момент подтверждения, а «Бланк» и «Отчёт» печатали «—».
    const signer = labSignerData(opts.verifiedBy ? [opts.verifiedBy] : await labSignerNames(rows.map((x) => x.verified_by)));
    // LAB_SHEET_HEAD_V1 — даты по общим правилам (lab-doc.js): «Приём» — забор
    // или день визита, «Выдан» — проверка или последний ввод. Раньше здесь
    // подставлялось «сегодня», и перепечатанный назавтра документ менял дату.
    const allResults = rows.flatMap((x) => state.resultsByVs[x.id] || []);
    // LAB_CONFIRMED_TIME_V1 — «Бланк» из нескольких анализов: время подтверждения —
    // последнего из них и только когда подтверждены ВСЕ (иначе «—»); было — первой
    // строки, какой бы она ни была.
    const allVerified = rows.length > 0 && rows.every((x) => x.verified_at);
    const { dateIn, dateOut, confirmedAt } = labIssueDates({   // LAB_CONFIRMED_TIME_V1 — и время подтверждения
        visitDate: (state.patientMap[first.visit_id] || {}).visit_date,
        collectedAt: first.sample_collected_at,
        verifiedAt: opts.verifiedAt || (allVerified ? labMaxDate(rows, 'verified_at') : ''),
        lastEnteredAt: labMaxDate(allResults, 'entered_at'),
    });
    return {
        // Одна панель — её номер в шапке. Несколько — номер у каждой свой, и
        // общей «заявки» у них нет: показывать чужой номер хуже, чем никакой.
        requestNo: rows.length === 1 ? accession(first) : '',
        dateIn,
        dateOut,
        confirmedAt,   // LAB_CONFIRMED_TIME_V1
        patientName: patient.full_name || '—',
        dob: fmtDMY(patient.date_of_birth),
        sex: labSexRu(patient.gender),
        mrn: patient.mrn || '',
        ...signer,   // PRINT_PERFORMER_V1 — labChief, labChiefSpec, labChiefRole («Врач-лаборант»)
        groups,
    };
}

// Один анализ («Отчёт» в строке) и весь образец («Бланк») печатаются ОДНИМ
// путём — различаются только списком строк.
async function printReport(r, patient, results, opts = {}) {
    return printGroupReport([r], patient, opts);
}

// LAB_BLANK_ALL_PANELS_V1 — «Бланк» печатает ВЕСЬ образец: раньше сюда уходила
// одна-единственная строка, поэтому пациент с пятью анализами получал бланк с
// одной панелью. Теперь каждая панель — своя группа одного документа.
async function printGroupReport(rows, patient, opts = {}) {
    const data = await buildLabDoc(rows, patient, opts);
    // type:'lab' — тот самый шаблон, что показывает предпросмотр в «Настройки →
    // Документы». Если groups пуст, renderDesignedVariant подставит ОБРАЗЕЦ с
    // выдуманным пациентом, поэтому пустой бланк не отправляем на печать.
    if (!data.groups.length) return toast('Нечего печатать: анализы не выбраны.', 'warn');
    printableSheet({ type: 'lab', title: 'Результаты анализов', data });
    return data;
}
