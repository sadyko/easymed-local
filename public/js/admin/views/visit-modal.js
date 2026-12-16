// Visit details modal — opened when clicking a visit row (patient card) or
// an appointment block on the scheduling calendar.
//
// Header shows the current status pill + quick-action buttons that drive the
// workflow: scheduled → confirmed → arrived (waiting) → in_progress → completed.
// Invoice generation is gated: only allowed once the patient has at least
// arrived. The optional `onChange` callback fires after any DB-changing action
// so the caller (e.g. the calendar) can refresh.

import { supabase } from '../../supabase.js';
// REFERRAL_SOURCE_CODE_V1 — подпись партнёра одна на все экраны регистратора.
import { referralSourceLabel } from '../../shared/referral-label.js?v=rl1';
import { tr, trf } from '../i18n.js';   // I18N_COVERAGE_V1 — sink-обёртки: textContent/confirm не проходят через h(); V3120_FIX — trf для сообщений с подстановкой
import { currentUser } from '../data.js';
import { isOn } from '../../shared/flags.js';   // ADMIN_DOCTOR_LOCAL_V1 — флаг is_doctor из базы — 1, а не true
import { h, Icon, Tag, StatusTag, statusLabel, toast, clear } from '../ui.js';
import { canDelete, actorRoleCodes, hasActorRole } from '../permissions.js';   // LIVE_AUDIT_FIX_V1 — hasActorRole
import { openServicePickerModal } from './service-picker-modal.js?v=ownrep4';
import { openItemPickerModal, isOwnShelfShort } from './item-picker-modal.js?v=billoptin2';   // DISPENSE_ITEM_V1; отказ «нет на полках» — ревью F4
import { toastStockWarnings } from './stock-warnings.js';   // EXPIRY_BALANCE_V1 — слова про просрочку одни на все двери
import { openCancelInvoiceDialog, logInvoiceAction as _logInvoiceAction, canMoveInvoiceMoney, invoiceMoneyErrorText } from './invoice-actions.js?v=ia3';
import { logPatientActivity } from './activity-log.js';
import { actorShownName } from '../act-as-client.js';   // ADMIN_ACT_AS_V1 — имя «от имени» в журнале счёта
import { printableSheet } from './doc-settings.js?v=noqr1';   // must match every other importer (one module instance)
import { printInvoiceSheetById } from './receipt-print.js?v=rp1';   // V3120_FIX — счёт визита той же сборкой, что у кассы
import { isAppended, invoiceAppendNote } from '../invoice-append.js';   // INVOICE_APPEND_V1 — «Добавлено в счёт № …»
import { releaseSelect, releaseChoiceNeeded } from '../release-select.js';   // RELEASE_SELECT_V1 — «Что можно оказать сейчас» при части и долге
// VISITS_ONE_DOOR_V1 — окно визита правило двойной записи не знало вовсе:
// «Сохранить» писало visit_date прямым UPDATE, а кнопки статуса — status.
// Переезд на другой день и возврат отменённой записи в «записан» проходили
// мимо проверки. Расписание визита меняет теперь только calendar_book.
import { bookVisit, setVisitStatus as bookStatus } from './visit-booking.js';
import { lineIdentity, linePerformer, isConsultPick } from './visit-line-row.js';   // LIVE_AUDIT_FIX_V1 — консультация из каталога, исполнитель
import { loadVisitOrders, blockedPickIds, precheckOrders, withRepeatReason } from './dup-order-check.js';   // DUP_STOP_V1 (ревью M3) — повтор услуги в визите — правило сервера
import { doctorPoolFor, performerRequired, performerCandidates, soleCandidate, ROUTE_SELECT } from './doctor-pool.js?v=dp1';   // LAB_NO_DOCTOR_V1 — performerRequired вместо needsPerformer   // DIAG_ROUTE_V1 (D3) — исполнитель рекомендации — по услуге, не рекомендовавший
import { REFUNDED_LINE_MARK } from '../../shared/refunded-line.js';   // REFUND_ANY_V1 (ревью B5) — «Услуга возвращена» в журнале счёта
import { loadLineTiers } from './tier-chip.js';   // VISIT_TIER_ATTENDED_V1 (доводка) — цена счёта невыставленной строки

// BILLING_AUDIT_FIX_V1 (A1) — 'YYYY-MM-DD' местного дня для visit_date.
// Полное мгновение (с временем) переводится в день клиники браузера; голая
// дата — уже местный день и остаётся как есть.
function visitLocalDay(v) {
    const s = String(v || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    if (!s || Number.isNaN(d.getTime())) return s.slice(0, 10);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}


let active = null;

export function openVisitModal({ visit, patient, doctor, service, onChange, onStatusChange } = {}) {
    closeActive();
    const state = {
        visit:    visit    || {},
        patient:  patient  || {},
        doctor:   doctor   || null,
        service:  service  || null,
        tab:      'services',
        services:        [],
        recommendations: [],   // pending recs for this patient (loaded async)
        invoice:         null,
        invoiceLogs:     [],   // invoice_audit_log rows for this visit
        onChange:       onChange       || (() => {}),
        onStatusChange: onStatusChange || null,    // fast in-place block recolor
    };

    const overlay = h('div', { class: 'modal' });
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: () => close() }));

    const card = h('div', { class: 'modal-card modal-grouped', style: { width: '1240px', maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 60px)', display: 'flex', flexDirection: 'column' } });
    overlay.appendChild(card);

    // ---- Header (re-renders on status change) ----
    const headerEl = h('header', { class: 'modal-head', style: { gap: '12px', flexWrap: 'wrap' } });
    card.appendChild(headerEl);

    // ---- Tabs ----
    const tabBar = h('div', { class: 'tabs', style: { padding: '0 22px', background: 'var(--ink-25)', borderBottom: '1px solid var(--ink-100)' } });
    card.appendChild(tabBar);

    // ---- Body ----
    const body = h('div', { style: { flex: 1, overflowY: 'auto', padding: '20px 22px' } });
    card.appendChild(body);

    // ---- Footer ----
    // LIVE_AUDIT_FIX_V1 — «Save changes» только тем, кому сервер даёт правку
    // визита (visits.update — admin/registrar/doctor): касса, лаборатория и
    // медсестра получали отказ на каждое нажатие.
    const saveBtn = canSaveVisitDetails() ? h('button', { class: 'btn btn-primary', onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        try {
            const ok = await saveDetails(card, state);
            if (ok) {
                state.onChange();
                close();
            }
        } finally {
            // BUTTON_REENABLE_V1 — ev.currentTarget уже null после await; saveBtn —
            // тот же элемент, захваченный замыканием до него.
            if (saveBtn.isConnected) saveBtn.disabled = false;
        }
    } }, Icon('Check', { size: 14 }), ' Save changes') : null;

    // Editor-level roles cannot delete; the button is hidden entirely.
    const deleteBtn = canDelete('patients') ? h('button', {
        class: 'btn btn-danger',
        title: 'Delete this visit (and any unbilled services).',
        onclick: async (ev) => {
            ev.currentTarget.disabled = true;
            try {
                const ok = await deleteVisit(state);
                if (ok) {
                    state.onChange();
                    close();
                }
            } finally {
                // BUTTON_REENABLE_V1 — ev.currentTarget уже null после await; deleteBtn —
                // тот же элемент, захваченный замыканием до него.
                if (deleteBtn.isConnected) deleteBtn.disabled = false;
            }
        },
    }, Icon('Trash', { size: 14 }), ' Delete visit') : null;

    // BTNS_RIGHT_V1 + VISIT_CANCEL_FOOTER_V1 — footer Close removed (the red
    // labeled Close lives top-right); cancelling the visit happens down here,
    // next to Save, with a confirm.
    const cancelVisitBtn = h('button', {
        class: 'btn btn-danger',
        onclick: async (ev) => {
            const st = state.visit?.status || 'scheduled';
            if (!state.visit?.id) { toast('Визит ещё не сохранён.', 'fail'); return; }
            if (['completed', 'cancelled', 'no_show'].includes(st)) { toast('Визит уже закрыт.', 'fail'); return; }
            if (!confirm(tr('Отменить визит?'))) return;
            ev.currentTarget.disabled = true;
            try {
                await setVisitStatus(state, 'cancelled');
                renderHeader(); renderBody();
                toast('Визит отменён');
            } catch (e) { toast(e.message || String(e), 'fail'); }
            finally { if (ev.target.isConnected) ev.target.disabled = false; }
        },
    }, Icon('X', { size: 14 }), ' Cancel visit');
    card.appendChild(h('footer', { class: 'modal-foot' },
        h('span', { class: 'grow' }),
        deleteBtn,
        cancelVisitBtn,
        saveBtn,
    ));

    function renderHeader() {
        clear(headerEl);
        headerEl.append(
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                h('h2', null, 'Visit · ', formatDate(state.visit?.visit_date || state.visit?.date)),
                h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                    [state.visit?.__doctor_name, state.visit?.dept].filter(Boolean).join(' · '),
                ),
            ),
            h('span', { class: 'grow' }),
            statusActionsEl(state, () => { renderHeader(); renderBody(); }),
            h('button', { class: 'modal-close', onclick: () => close(), title: 'Close', style: { marginLeft: '8px' } }, '×'),   // CLOSE_RED_V2 — label comes from the global style
        );
    }

    function renderTabs() {
        clear(tabBar);
        const arrived = ['arrived', 'in_progress', 'completed'].includes(state.visit?.status);
        const tabs = [
            { id: 'services', label: 'Services', icon: 'Activity', count: state.services.length },
            { id: 'invoice',  label: 'Invoice',  icon: 'Wallet', locked: !arrived },
            { id: 'details',  label: 'Details',  icon: 'Doc' },
        ];
        for (const t of tabs) {
            tabBar.appendChild(h('button', {
                class: 'tab' + (state.tab === t.id ? ' on' : ''),
                onclick: () => { state.tab = t.id; renderTabs(); renderBody(); },
                title: t.locked ? 'Invoice unlocks once the patient arrives' : '',
                style: t.locked ? { opacity: 0.6 } : {},
            }, Icon(t.icon, { size: 14 }), ' ', t.label,
                t.count != null && h('span', { class: 'tab-count' }, String(t.count)),
                t.locked && h('span', { class: 'muted', style: { marginLeft: '6px', fontSize: '12.5px', textTransform: 'uppercase', letterSpacing: '0.05em' } }, 'locked'),
            ));
        }
    }

    function renderBody() {
        clear(body);
        if (state.tab === 'details')  body.appendChild(detailsForm(state));
        if (state.tab === 'services') body.appendChild(servicesPane(state, () => { Promise.all([loadServices(state), loadRecommendations(state)]).then(() => { renderTabs(); renderBody(); }); }));
        // REFUND_ANY_V1 (ревью B5) — после денег (в том числе возврата из окна
        // «Платежи» кассы) перечитываются и строки визита: возвращённая строка
        // снова без счёта — с галочкой и пометкой «возвращено» на «Услугах».
        if (state.tab === 'invoice')  body.appendChild(invoicePane(state, () => { Promise.all([loadInvoice(state), loadInvoiceLogs(state), loadServices(state)]).then(() => { renderTabs(); renderBody(); }); }));
    }

    function close() {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        active = null;
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);

    renderHeader();
    renderTabs();
    renderBody();
    document.body.appendChild(overlay);
    active = overlay;

    if (state.visit?.id) {
        loadServices(state).then(() => { renderTabs(); if (state.tab === 'services') renderBody(); });
        Promise.all([loadInvoice(state), loadInvoiceLogs(state)]).then(() => { if (state.tab === 'invoice' || state.tab === 'services') renderBody(); });
        loadRecommendations(state).then(() => { if (state.tab === 'services') renderBody(); });
    }
    // Who registered the patient + any caution note — async, repaints details.
    loadPatientMeta(state).then(() => { if (state.tab === 'details') renderBody(); });
}

// Fetch the patient's registrar (created_by → full_name) and behaviour note so
// the Details pane can show "Registered by …" and a caution banner. Tolerates a
// DB where created_by / behavior_note (migration 025) aren't present yet.
async function loadPatientMeta(state) {
    const pid = state.patient?.id;
    if (!pid) return;
    // CLOUD_LEFTOVER_COLUMNS_V1 — `behavior_note` (поведенческая пометка о
    // пациенте) офлайн нет вовсе, и запасной путь ниже её не спасал: он ловил
    // ошибку по СЛОВУ «behavior_note» в тексте, а компилятор отвечает сухо
    // «unknown column». Из-за этого отвергался весь запрос, и вместе с пометкой
    // пропадало «Зарегистрировал: …» — единственное, что здесь работало.
    const { data, error } = await supabase
        .from('patients').select('creator:created_by(full_name)').eq('id', pid).maybeSingle();
    if (error) { console.warn('[patient meta]', error.message); return; }
    state.patientCreatedByName = data?.creator?.full_name || '';
    state.patientBehaviorNote  = '';   // офлайн не хранится — см. выше
}

export function closeActive() {
    if (active) { active.remove(); active = null; }
}

// ---------------------------------------------------------------------------
// Service + Doctor + When banner — shown at the top of every tab so the
// registrar / call-center agent immediately sees what the appointment is for.
// ---------------------------------------------------------------------------
function visitInfoBanner(state) {
    const v = state.visit || {};
    const p = state.patient || {};

    // Pull data from whichever shape we got. Prefer the explicit objects
    // passed in by the caller (state.doctor / state.service from the picker),
    // fall back to nested joins (v.services / v.users) or flat fields.
    const svc = state.service || v.services || {};
    const doc = state.doctor  || v.users    || {};
    const serviceName     = svc.name || v.__service_name || '—';
    const servicePrice    = svc.price;
    const serviceDuration = svc.duration_minutes || v.duration_minutes || 30;
    const doctorName      = doc.name || doc.full_name || v.__doctor_name || '—';
    const doctorSpec      = doc.specialty || '';
    const patientName     = displayPatientName(v.patients || p);
    const patientMeta     = [v.patients?.mrn || p.mrn, v.patients?.phone || p.phone].filter(Boolean).join(' · ');

    const dt = v.visit_date ? new Date(v.visit_date) : null;
    const timeStr = dt && !isNaN(dt.getTime())
        ? `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
        : '';
    const dateStr = dt && !isNaN(dt.getTime())
        ? dt.toLocaleDateString(undefined, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })
        : '';

    return h('div', {
        style: {
            display: 'grid',
            gridTemplateColumns: '1.4fr 1.2fr 1fr 0.9fr',
            gap: '14px',
            padding: '14px 16px',
            marginBottom: '18px',
            background: 'linear-gradient(135deg, var(--primary-50) 0%, #ffffff 60%, var(--info-50) 100%)',
            border: '1px solid var(--primary-200)',
            borderRadius: '12px',
        },
    },
        bannerCol('Service', Icon('Activity', { size: 16 }),
            serviceName,
            [servicePrice != null ? formatMoney(servicePrice) : null, `${serviceDuration} min`].filter(Boolean).join(' · ')),
        bannerCol('Doctor', Icon('Stethoscope', { size: 16 }),
            doctorName,
            doctorSpec),
        bannerCol('Patient', Icon('User', { size: 16 }),
            patientName,
            patientMeta),
        bannerCol('When', Icon('Calendar', { size: 16 }),
            timeStr || '—',
            dateStr),
    );
}

function bannerCol(label, icon, value, meta) {
    return h('div', { style: { minWidth: 0 } },
        h('div', { class: 'muted', style: { fontSize: '12.5px', textTransform: 'uppercase', letterSpacing: '0.07em', fontWeight: 700, color: 'var(--ink-500)', marginBottom: '6px' } }, label),
        h('div', { class: 'row', style: { gap: '8px', minWidth: 0 } },
            h('span', { style: { color: 'var(--primary-700)', flex: '0 0 auto' } }, icon),
            h('div', { style: { minWidth: 0 } },
                h('div', { style: { fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-900)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, value || '—'),
                meta && h('div', { class: 'muted', style: { fontSize: '12.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, meta),
            ),
        ),
    );
}

function displayPatientName(p) {
    if (!p) return '—';
    // Patient objects reach this code from three places that each use a
    // different naming convention: the DB row (snake_case), the patients
    // list view (camelCase via data.js mapping), and the create-visit modal
    // (mixed). Accept both so the invoice header doesn't read "(unnamed)"
    // when a perfectly good name is sitting on the object.
    const last   = p.last_name   ?? p.lastName   ?? '';
    const first  = p.first_name  ?? p.firstName  ?? '';
    const middle = p.middle_name ?? p.middle     ?? '';
    const fromParts = [last, first, middle].filter(Boolean).join(' ').trim();
    return fromParts || p.full_name || p.fullName || p.name || '(unnamed)';
}

function formatMoney(n) {
    const v = Number(n || 0);
    if (!Number.isFinite(v)) return '—';
    return v.toLocaleString(undefined, { maximumFractionDigits: 0 }) + ' UZS';
}

// A visit spans exactly its own calendar day. Services may be attached up to
// 23:59 of that day; once the day is over the visit is "ended" and no further
// services can be added — the patient needs a fresh visit for the new day.
// Returns false when there's no usable date so we never block on bad data.
function isVisitEnded(visit) {
    const raw = visit?.visit_date || visit?.date;
    if (!raw) return false;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return false;
    const endOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
    return new Date() > endOfDay;
}

const VISIT_ENDED_MSG = 'This visit has ended — a service can only be added on the visit day (until 23:59). Create a new visit for today instead.';

// ---------------------------------------------------------------------------
// Status pill + quick action buttons
// ---------------------------------------------------------------------------
function statusActionsEl(state, onAfterChange) {
    const status = state.visit?.status || 'scheduled';
    const pill = StatusTag(status);

    const wrap = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, pill);

    if (!state.visit?.id) return wrap;   // demo / unsaved visit: no actions

    const set = (newStatus, label) => h('button', {
        class: 'btn btn-sm ' + buttonKindForStatus(newStatus),
        onclick: async (ev) => {
            // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
            // event.currentTarget уже null, и это падало (без `?.`) на каждый клик.
            const btn = ev.currentTarget;
            btn.disabled = true;
            try {
                await setVisitStatus(state, newStatus);
                onAfterChange();    // re-render modal header + body with new status
                // Note: setVisitStatus already fires onStatusChange for the
                // calendar block recolor. We deliberately don't call the
                // heavier `state.onChange` here — no need to refetch when only
                // the status changed.
                toast(trf('Статус: {status}', { status: statusLabel(newStatus) }));
            } catch (e) {
                toast(e.message || String(e), 'fail');
            } finally { btn.disabled = false; }
        },
    }, label);

    // Registrar / call-center actions only. The clinical transitions
    // (Start consult → in_progress, Complete → completed) belong to the
    // doctor's consultation workspace, so they are intentionally omitted here.
    if (status === 'scheduled') {
        wrap.append(
            set('confirmed', h('span', null, Icon('Check', { size: 12 }), ' Confirm')),
            set('arrived',   h('span', null, Icon('User',  { size: 12 }), ' Arrived')),
        );
    } else if (status === 'confirmed') {
        wrap.append(set('arrived', h('span', null, Icon('User', { size: 12 }), ' Arrived')));
    }

    // VISIT_CANCEL_FOOTER_V1 — the Cancel action moved to the footer (next to
    // Save); the header keeps the status pill + forward transitions only.

    return wrap;
}

function buttonKindForStatus(s) {
    if (s === 'confirmed')   return 'btn-outline';     // call-center action
    if (s === 'arrived')     return 'btn-warning';     // registrar action
    if (s === 'in_progress') return 'btn-primary';
    if (s === 'completed')   return 'btn-success';
    if (s === 'cancelled' || s === 'no_show') return 'btn-danger';
    return 'btn-outline';
}

async function setVisitStatus(state, newStatus) {
    // Смена статуса — это расписание: возврат отменённой записи в занимающий
    // статус перепродаёт слот, который она освободила, и сервер отказывает
    // теми же словами, что и календарю. Отмена и неявка проверки не требуют —
    // сервер пропускает их сам, но дверь одна на все переходы.
    const row = await bookStatus(state.visit, newStatus);
    if (row) Object.assign(state.visit, row);
    state.visit.status = newStatus;
    // Fast in-place block recolor on the calendar — runs synchronously, no
    // network. The block stays put, only the color (and data-status attr)
    // change.
    if (state.onStatusChange) {
        try { state.onStatusChange(newStatus); }
        catch (e) {
            console.error('[visit-modal] onStatusChange failed:', e);
            toast(trf('Не удалось обновить календарь: {msg}', { msg: e.message || e }), 'fail');
        }
    }
}

// ---------------------------------------------------------------------------
// DETAILS pane — trimmed form (only the essentials from the Russian screenshot)
// ---------------------------------------------------------------------------
function detailsForm(state) {
    const v = state.visit;
    const p = state.patient;
    const ref = referralPickerPair(v);
    // LIVE_AUDIT_FIX_V1 — источник меняют регистратура и администратор
    // (visit_set_referral_source); остальным он виден, но не правится.
    if (!canSetVisitReferral()) { ref.categorySelect.disabled = true; ref.sourceSelect.disabled = true; }

    return h('div', null,
        state.patientBehaviorNote && h('div', {
            style: {
                margin: '0 0 16px', padding: '10px 14px',
                border: '1px solid #f0d29b', background: 'var(--warn-50)',
                borderRadius: '10px', display: 'flex', gap: '8px', alignItems: 'flex-start',
            },
        },
            h('span', { style: { color: 'var(--warn-700)', flex: '0 0 auto', marginTop: '1px' } }, Icon('Warning', { size: 15 })),
            h('div', null,
                h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--warn-700)', textTransform: 'uppercase', letterSpacing: '0.04em' } }, 'Behaviour caution'),
                h('div', { style: { fontSize: '13.5px', color: 'var(--ink-800)', marginTop: '2px' } }, state.patientBehaviorNote),
            ),
        ),
        h('div', { class: 'vd-form', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px 28px' } },
        labeled('Patient', readOnly(`${p.lastName || p.last_name || ''} ${p.firstName || p.first_name || ''}${p.mrn ? ' · ' + p.mrn : ''}`.trim() || p.full_name || '—')),
        labeled('Registered by', readOnly(state.patientCreatedByName || '—')),
        labeled('Date', dateInput('visit_date', (v.visit_date || v.date || '').slice(0, 10))),

        labeled('Patient type', radioRow('visit_type', [
            ['outpatient', 'Outpatient'],
            ['emergency',  'Emergency'],
            ['inpatient',  'Inpatient'],
        ], v.visit_type || 'outpatient')),

        labeled('Visit type', segmentRow('visit_kind', [
            ['first',     'First visit'],
            ['repeat',    'Repeat'],
            ['follow_up', 'Follow-up'],
            ['secondary', 'Secondary'],
        ], v.visit_kind || 'first')),

        // Cascading referral category → referral source
        labeled('Referral category', ref.categorySelect),
        labeled('Referral source',   ref.sourceSelect),

        // LIVE_AUDIT_FIX_V1 — «Coverage type» и «Discount (%)» убраны: колонок
        // visits.coverage_type / discount_percentage в офлайн-базе нет, их
        // значения молча выбрасывались, а окно говорило «Visit saved». Кто
        // платит — счёт визита (invoices.payer_id), скидка — счёт тоже.

        h('div', { style: { gridColumn: '1 / -1' } },
            h('div', { style: { fontSize: '12.5px', color: 'var(--ink-700)', fontWeight: 500, marginBottom: '4px' } }, 'Visit comment'),
            h('textarea', { name: 'notes', rows: '3', style: { width: '100%' } }, v.notes || ''),
        ),
        ),
    );
}

// ---------------------------------------------------------------------------
// Referral picker — category narrows the source list. Only `referral_source_id`
// is persisted on the visit row; category is derived from whichever source is
// chosen, so we don't need a new DB column.
// ---------------------------------------------------------------------------
export function referralPickerPair(v) {
    const categorySelect = h('select', { id: 'vd-ref-cat' }, h('option', { value: '' }, 'Loading…'));
    const sourceSelect   = h('select', { name: 'referral_source_id', id: 'vd-ref-src' }, h('option', { value: '' }, 'Loading…'));

    let categories = [];
    let sources = [];
    let currentCatId = '';

    function paintSources() {
        clear(sourceSelect);
        sourceSelect.appendChild(h('option', { value: '' }, '—'));
        const filterCat = currentCatId;
        for (const s of sources) {
            if (filterCat && String(s.category_id ?? '') !== String(filterCat)) continue;
            sourceSelect.appendChild(h('option', { value: s.id, selected: v.referral_source_id === s.id }, referralSourceLabel(s) || String(s.id)));
        }
    }

    (async () => {
        const [{ data: cats }, { data: srcs }] = await Promise.all([
            supabase.from('referral_source_categories').select('id, name').eq('active', true).order('name'),
            // REFERRAL_CATEGORY_RATES_V1 (мигр. 120) — колонка category_id
            // наконец существует. Прежний комментарий (CLOUD_LEFTOVER_COLUMNS_V1)
            // описывал полусломанное состояние: запрос просили без category_id,
            // а отбор ниже сравнивал именно его — то есть при выбранной
            // категории список источников всегда оказывался пуст.
            supabase.from('referral_sources').select('id, name, code, category_id').eq('active', true).order('name'),
        ]);
        categories = cats || [];
        sources    = srcs || [];

        // Стартовая категория — из категории уже выбранного источника.
        const initialSource = sources.find(s => s.id === v.referral_source_id);
        currentCatId = initialSource?.category_id != null ? String(initialSource.category_id) : '';

        clear(categorySelect);
        categorySelect.appendChild(h('option', { value: '' }, 'All categories'));
        for (const c of categories) {
            categorySelect.appendChild(h('option', { value: String(c.id), selected: String(c.id) === currentCatId }, c.name || c.id));
        }
        paintSources();
    })();

    categorySelect.addEventListener('change', () => {
        currentCatId = categorySelect.value;
        // If the previously-selected source isn't in the new category, clear it.
        const stillValid = sources.find(s => String(s.id) === String(sourceSelect.value)
            && (!currentCatId || String(s.category_id ?? '') === currentCatId));
        paintSources();
        if (!stillValid) sourceSelect.value = '';
    });

    return { categorySelect, sourceSelect };
}

// ---------------------------------------------------------------------------
// SERVICES pane — list with selection checkboxes + Generate invoice
// ---------------------------------------------------------------------------
function servicesPane(state, onReload) {
    if (!state.visit?.id) {
        return h('div', { class: 'empty' }, 'Save the visit first to attach services.');
    }
    // PAYER_COVERED_LOCK_V1 — on a payer/insurance visit, services the booking wizard
    // released for the payer (status released, never invoiced) are covered by the Акт
    // and must NOT be billed to the patient. Lock them out of invoice selection.
    // LIVE_AUDIT_FIX_V1 — покрытие решает СЕРВЕР: строка «за счёт плательщика»
    // привязана к счёту контрагента (invoices.payer_id, COVERAGE_SPLIT_V1).
    // Колонки payer_covered в офлайн-базе нет — прежний флаг молча выбрасывался,
    // и застрахованные услуги выставлялись пациенту. loadServices помечает такие
    // строки __payer_covered по их счёту.
    const isCovered = (r) => !!r.__payer_covered;
    // Default: unbilled services are pre-selected for invoicing.
    // FINAL_MONEY_FIX_V1 (I1) — кроме ВОЗВРАЩЁННЫХ (__refunded, loadServices):
    // за них пациенту вернули деньги, и выставить их снова можно только
    // отметив строку вручную (сервер берёт её лишь с rebill_refunded).
    const unbilled = (state.services || []).filter(r => !r.invoice_item_id);
    const defaultPick = unbilled.filter(r => !r.__refunded);
    const validIds = new Set(unbilled.map(r => r.id));

    // Prune stale ids — if the user deleted a service and re-added it (new
    // uuid), the old id would linger in _selectedForInvoice and silently
    // poison the subtotal calculation. Always start fresh if our Set has
    // drifted from the current rows.
    let selected = state._selectedForInvoice;
    if (!selected || [...selected].some(id => !validIds.has(id))) {
        selected = defaultInvoiceSelection(state.services);
    }
    state._selectedForInvoice = selected;

    // Robust price: prefer the persisted unit_price on visit_services, then
    // the joined service catalogue price, then 0. The row total is derived
    // the same way so the displayed sum and the actual insert payload can't
    // disagree.
    const rowAmount = (r) => {
        const price = Number(r.price ?? r.unit_price ?? r.services?.price ?? 0);
        const qty   = Number(r.qty   ?? r.quantity   ?? 1);
        return price * qty;
    };
    const selectedTotal = (state.services || [])
        .filter(r => selected.has(r.id))
        .reduce((s, r) => s + rowAmount(r), 0);

    return h('div', null,
        // ---- Recommended (pending) services for this patient ----
        // Shown FIRST so the registrar sees what the doctor previously asked
        // for (lab orders, follow-ups, referrals) and can attach them in one
        // click. Removable if the patient declines.
        recommendationsSection(state, onReload),

        h('div', { class: 'row', style: { marginBottom: '12px', gap: '8px' } },
            h('h3', { style: { margin: 0, fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-900)' } },
                'Services in this visit'),
            h('span', { class: 'grow' }),
            h('div', { class: 'num', style: { fontWeight: 700, fontSize: '13.5px', color: 'var(--ink-900)' } },
                selected.size > 0
                    ? `${selected.size} selected · ${selectedTotal.toLocaleString('ru-RU')} UZS`
                    : `Total ${(state.services || []).reduce((s,r) => s + Number(r.price||0)*(r.qty||1), 0).toLocaleString('ru-RU')} UZS`),
            h('button', {
                class: 'btn btn-outline btn-sm',
                title: isVisitEnded(state.visit) ? VISIT_ENDED_MSG : 'Attach a service to this visit',
                onclick: async () => {
                    if (isVisitEnded(state.visit)) { toast(VISIT_ENDED_MSG, 'fail'); return; }
                    // DUP_STOP_V1 (ревью M3) — что погасить в каталоге, решает правило сервера.
                    const excludeIds = await attachExcludeIds(state.visit.id);
                    // ATTACH_CATALOG_V1 — same catalog + смета UI as the booking
                    // wizard (search, group chips, cart) instead of the old
                    // 3-column cascade. No visit is created: the смета CTA hands
                    // each cart row to onPick below, which appends it to THIS visit.
                    const _p = state.patient || {};
                    openServicePickerModal({
                        attachMode:     true,
                        title:          'Добавить услуги к визиту',
                        patient: {
                            id:        state.visit.patient_id || _p.id || null,
                            fullName:  _p.full_name || _p.fullName
                                       || [_p.last_name, _p.first_name].filter(Boolean).join(' ').trim() || '',
                            lastName:  _p.last_name || _p.lastName || '',
                            firstName: _p.first_name || _p.firstName || '',
                            mrn:       _p.mrn || '',
                            phone:     _p.phone || '',
                        },
                        visitDoctorId:  state.visit.doctor_id || state.doctor?.id || null,
                        showSchedule:   true,
                        patientId:      state.visit.patient_id || state.patient?.id || null,
                        // CRM_REAL_BOOKING_V1 — окно открыто НА ЭТОМ визите, и
                        // подстановка из заявки колл-центра предпочтёт строки
                        // именно этого приёма: у пациента, записанного в один
                        // день к двум врачам, вторая строка ждёт своей сметы.
                        visitId:        state.visit.id || null,
                        // BILLING_AUDIT_FIX_V1 (A1) — МЕСТНЫЙ день визита, а не первые
                        // десять символов UTC: визит в 03:00 по Ташкенту хранится как
                        // вчерашние 22:00Z, и .slice(0, 10) открывал смету на вчера.
                        initialDateIso: visitLocalDay(state.visit?.visit_date || state.visit?.date) || null,
                        // PACKAGES_V1 (ревью I-3) — «+Пакеты» по дню ЭТОГО визита (местному:
                        // окно переводит время визита в день клиники), а не по сегодня.
                        packageDay:     state.visit?.visit_date || state.visit?.date || null,
                        // Already-attached services render disabled in the picker
                        // so the same service can't be added to this visit twice.
                        // DUP_STOP_V1 (ревью M3) — только назначенное по правилу сервера:
                        // отменённая, возвращённая строка и процедура не гасятся (К1).
                        excludeServiceIds: excludeIds,
                        onPick: (pick) => addServiceFromPicker(state, pick, onReload),
                        // X on a session row → delete the matching visit_services
                        // row and refresh the list.
                        onUndo: async (pick) => {
                            const { error } = await supabase
                                .from('visit_services')
                                .delete()
                                .eq('visit_id', state.visit.id)
                                .eq('service_id', pick.service.id);
                            if (error) throw error;
                            await onReload();
                            toast(trf('Убрано: {name}', { name: pick.service.name }));
                        },
                    });
                },
            }, Icon('Plus', { size: 13 }), ' Add service'),
            // DISPENSE_ITEM_V1 — dispense a clinic product (medication/consumable)
            // consumed during this visit. Calls dispense_visit_item (atomic line
            // insert + stock decrement). Blocked once the visit day has ended.
            h('button', {
                class: 'btn btn-outline btn-sm',
                title: isVisitEnded(state.visit) ? VISIT_ENDED_MSG : 'Dispense a product (decrements stock)',
                onclick: () => {
                    if (isVisitEnded(state.visit)) { toast(VISIT_ENDED_MSG, 'fail'); return; }
                    openDispenseItem(state, onReload);
                },
            }, Icon('Pill', { size: 13 }), ' Dispense item'),
            // REFBILL_REVIEW_V1 (ревью M4) — только денежным ролям: врач без неё
            // выставляет лишь свои направления, мастером направления.
            canGenerateVisitInvoice() ? h('button', {
                class: 'btn btn-primary btn-sm',
                disabled: unbilled.length === 0 || selected.size === 0 ? true : null,
                title: unbilled.length === 0 ? 'All services are already invoiced' : 'Create an invoice from the selected services',
                onclick: () => generateInvoiceFromSelection(state, selected, onReload),
            }, Icon('Wallet', { size: 13 }), ' Generate invoice') : null,
        ),
        h('div', { style: { overflowX: 'auto' } },
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', { style: { width: '32px' } },
                    h('input', { type: 'checkbox',
                        checked: defaultPick.length > 0 && defaultPick.every(r => selected.has(r.id)),
                        onclick: (e) => {
                            // «Выбрать все» не берёт возвращённые — их отмечают по одной.
                            if (e.target.checked) for (const r of defaultPick) selected.add(r.id);
                            else for (const r of unbilled) selected.delete(r.id);
                            onReload();  // re-render
                        },
                    }),
                ),
                h('th', null, 'Service'),
                h('th', null, 'Doctor'),
                h('th', null, 'Service registrar'),
                h('th', null, 'Creation date'),
                h('th', null, 'Done date'),
                h('th', { style: { textAlign: 'right' } }, 'Amount'),
                h('th', null, 'Invoice created'),
                h('th', null, 'Service status'),
                h('th', null, 'Payment status'),
                h('th', { style: { width: '100px', textAlign: 'right' } }, ''),
            )),
            h('tbody', null, ...(state.services || []).map(r => h('tr', null,
                h('td', null,
                    isCovered(r)
                        ? h('span', { title: tr('Покрывается плательщиком — счёт пациенту не выставляется'), style: { color: 'var(--ink-300)' } }, '—')
                        : r.invoice_item_id
                        ? h('span', { title: 'Already invoiced', style: { color: 'var(--ink-300)' } }, '—')
                        : h('input', { type: 'checkbox',
                            checked: selected.has(r.id),
                            onclick: (e) => {
                                if (e.target.checked) selected.add(r.id);
                                else selected.delete(r.id);
                                onReload();
                            },
                        }),
                ),
                h('td', { class: 'cell-strong' }, r.__service_name || '—',
                    r.__refunded && !r.invoice_item_id
                        ? h('span', { class: 'tag tag-warn', style: { fontSize: '12.5px', marginLeft: '6px' },
                            title: tr('За эту услугу пациенту вернули деньги. Выставить её снова можно, только отметив строку вручную.') }, tr('возвращено'))
                        : null),
                h('td', null, r.__doctor_name || '—'),
                h('td', { class: 'muted', style: { fontSize: '12.5px' } }, r.__created_by_name || '—'),
                h('td', { class: 'muted', style: { fontSize: '12.5px', whiteSpace: 'nowrap' } }, r.created_at ? formatDateTime(r.created_at) : '—'),
                h('td', { class: 'muted', style: { fontSize: '12.5px', whiteSpace: 'nowrap' } }, r.completed_at ? formatDateTime(r.completed_at) : '—'),
                h('td', { class: 'num cell-strong', title: `${r.qty || r.quantity || 1} × ${Number(r.price ?? r.unit_price ?? r.services?.price ?? 0).toLocaleString('ru-RU')} UZS` },
                    rowAmount(r).toLocaleString('ru-RU') + ' UZS'),
                h('td', null,
                    r.invoice_item_id
                        ? h('span', { class: 'cell-mono', style: { fontSize: '12.5px' }, title: 'Invoice generated for this service' },
                            state.invoice?.invoice_number || 'Created')
                        : h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Not yet')),
                h('td', null, StatusTag(r.__service_status || 'added')),
                h('td', null,
                    isCovered(r)
                        ? h('span', { class: 'tag tag-info', style: { fontSize: '12.5px' } }, tr('Покрывается плательщиком'))
                        : r.invoice_item_id
                        ? StatusTag(state.invoice?.status || 'unpaid')
                        : h('span', { class: 'muted', style: { fontSize: '12.5px' } }, '—')),
                h('td', { style: { textAlign: 'right' } },
                    // DISPENSE_ITEM_V1: item lines void via the RPC (writes a
                    // compensating 'return' movement + deletes the line). The RPC
                    // RAISEs if the line is already invoiced.
                    r.__is_item && !r.invoice_item_id && canDelete('patients')
                        ? h('button', {
                            class: 'btn btn-ghost btn-sm',
                            style: { color: 'var(--crit-700)' },
                            title: 'Void this dispensed item (returns stock)',
                            onclick: () => voidDispensedItem(r, state, onReload),
                          }, Icon('Trash', { size: 13 }), ' Void')
                    : !r.invoice_item_id && canDelete('patients')
                        ? h('button', {
                            class: 'btn btn-ghost btn-sm',
                            style: { color: 'var(--crit-700)' },
                            title: 'Remove this service from the visit',
                            onclick: () => removeService(r.id, state, onReload),
                          }, Icon('Trash', { size: 13 }), ' Remove')
                        : !r.invoice_item_id
                        ? null
                        : h('span', { class: 'muted', style: { fontSize: '12.5px' }, title: 'Already invoiced — void the invoice to remove.' }, 'invoiced'),
                ),
            ))),
        ),
        ),
        (!state.services || state.services.length === 0) && h('div', { class: 'empty' },
            'No services attached to this visit yet — click + Add service.'),
    );
}

// ---------------------------------------------------------------------------
// Recommendations section — pending recommended_services for this patient.
// Renders at the top of the Services tab. Each row has Add (to visit) and
// Remove (mark cancelled) actions.
// ---------------------------------------------------------------------------
function recommendationsSection(state, onReload) {
    const recs = state.recommendations || [];
    if (recs.length === 0) return h('span');     // empty placeholder

    return h('div', {
        style: {
            marginBottom: '18px',
            border: '1px solid var(--info-200, #c7dcfd)',
            borderRadius: '10px',
            overflow: 'hidden',
        },
    },
        h('div', {
            style: {
                padding: '10px 14px',
                background: 'var(--info-50)',
                borderBottom: '1px solid var(--info-200, #c7dcfd)',
                display: 'flex', alignItems: 'center', gap: '8px',
            },
        },
            h('span', { style: { color: 'var(--info-700)' } }, Icon('Heart', { size: 14 })),
            h('div', { style: { fontSize: '13.5px', fontWeight: 600, color: 'var(--info-700)' } },
                `Recommended for this patient · ${recs.length}`),
            h('span', { class: 'grow' }),
            h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                'From previous consultations — add what the patient wants done today.'),
        ),
        h('div', null, ...recs.map(rec => recommendationRow(rec, state, onReload))),
    );
}

function recommendationRow(rec, state, onReload) {
    const price = rec.__service_price;
    return h('div', {
        style: {
            display: 'grid', gridTemplateColumns: '1fr auto auto auto',
            alignItems: 'center', gap: '12px',
            padding: '10px 14px',
            borderBottom: '1px solid var(--info-100, #dbeafe)',
            background: 'white',
        },
    },
        h('div', { style: { minWidth: 0 } },
            h('div', { class: 'cell-strong', style: { fontSize: '13.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
                rec.__service_name),
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
                'Recommended by ',
                h('b', { style: { color: 'var(--info-700)' } }, rec.__doctor_name),
                rec.__doctor_spec ? ` (${rec.__doctor_spec})` : '',
                ' · ',
                new Date(rec.created_at).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }),
            ),
        ),
        price != null
            ? h('div', { class: 'num', style: { fontWeight: 600, color: 'var(--ink-900)' } },
                Number(price).toLocaleString('ru-RU') + ' UZS')
            : h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'price not set'),
        h('button', {
            class: 'btn btn-primary btn-sm',
            onclick: () => openAttachRecommendationModal(state, rec, onReload),
            title: 'Review the recommendation and pick the performing doctor',
        }, Icon('Plus', { size: 12 }), ' Add to visit'),
        canDelete('patients') && h('button', {
            class: 'btn btn-ghost btn-sm',
            style: { color: 'var(--crit-700)' },
            onclick: () => removeRecommendation(state, rec, onReload),
            title: 'Remove from recommendations (patient declined)',
        }, Icon('Trash', { size: 12 })),
    );
}

// Open a review popup before attaching the recommendation. Shows the
// recommendation context (who recommended it, when, original notes, price)
// and lets the registrar pick the performing doctor — defaults to the doctor
// who recommended it.
async function openAttachRecommendationModal(state, rec, onReload) {
    if (isVisitEnded(state.visit)) { toast(VISIT_ENDED_MSG, 'fail'); return; }
    if (!rec.service_id) {
        toast('Recommendation has no linked service — cannot attach.', 'fail');
        return;
    }
    // Duplicate guard up-front so the user doesn't waste time in the modal.
    // DUP_STOP_V1 · DOCTOR_REFERRAL_DESK_V1 — по правилу сервера (visit_dup_check), как каталог
    // окна (attachExcludeIds): отменённая и возвращённая строка той же услуги не мешают;
    // администратору и главному врачу — ничего (повтор с причиной спросит attachRecommendation);
    // услугу, у которой повтор решает врач строки, проверит attachRecommendation с выбранным врачом.
    const blocked = await attachExcludeIds(state.visit.id);
    if (blocked.includes(Number(rec.service_id))) {
        toast(trf('«{name}» уже назначена в этом визите — повторно её не назначают.', { name: rec.__service_name || '' }), 'fail');
        return;
    }

    const overlay = h('div', { class: 'modal', style: { zIndex: '140' } });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const doctorSelect = h('select', null, h('option', { value: '' }, 'Loading doctors…'));
    // Populate the doctor dropdown async. Falls back to "no doctor" when the
    // users table is empty / unreachable.
    // DIAG_ROUTE_V1 (D3, решение владельца 2026-11-03) — исполнитель по умолчанию —
    // тот, кому услуга отмечена в «Услугах и ставках» (один — сам), а НЕ
    // рекомендовавший врач: УЗИ, рекомендованное терапевтом, ложилось в кабинет
    // терапевта, и сонолог его не видел. Список — отмеченные услуге, иначе все
    // врачи (doctorPoolFor). Услуге кабинета исполнитель обязателен
    // (needsPerformer) — «Add to visit» без него не пускает.
    let attachSvc = { id: rec.service_id };
    const ready = (async () => {
        const [{ data, error }, svcRes] = await Promise.all([
            supabase.from('users')
                .select('id, full_name, specialty, role, is_doctor, service_rates')
                .eq('active', true)
                .order('full_name'),
            supabase.from('services').select('id, name, requires_doctor, ' + ROUTE_SELECT).eq('id', rec.service_id).maybeSingle(),   // ROUTE_SELECT: DIAG_ROUTE_V1 — маршрут группы «Консультации»
        ]);
        if (error) { console.warn('[attach-rec] doctor load failed:', error.message); }
        if (svcRes && !svcRes.error && svcRes.data) attachSvc = svcRes.data;
        const all = data || [];
        const list = all.filter(u =>
            isOn(u.is_doctor) || (u.role || '').toLowerCase() === 'doctor' || (u.specialty || '').length > 0   // ADMIN_DOCTOR_LIST_V1; ADMIN_DOCTOR_LOCAL_V1 — /api/db отдаёт флаг числом 1
        );
        const pool = doctorPoolFor(performerCandidates(all), attachSvc);
        const final = pool.length ? pool : (list.length ? list : all);
        clear(doctorSelect);
        doctorSelect.appendChild(h('option', { value: '' }, '— No doctor —'));
        for (const d of final) {
            doctorSelect.appendChild(h('option', { value: d.id }, d.full_name + (d.specialty ? ' · ' + d.specialty : '')));
        }
        const one = soleCandidate(pool);
        doctorSelect.value = one ? String(one.id) : '';
    })();

    const price = rec.__service_price;
    const created = rec.created_at ? new Date(rec.created_at) : null;
    const createdLabel = created && !isNaN(created.getTime())
        ? created.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })
        : '—';

    const card = h('div', { class: 'modal-card', style: { width: '500px' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Plus', { size: 16 }), ' Add recommendation to visit'),
            h('button', { class: 'modal-close', onclick: close }, '×'),
        ),
        h('div', { class: 'modal-body' },
            h('div', {
                style: {
                    padding: '12px 14px',
                    background: 'var(--info-50)',
                    border: '1px solid var(--info-200, #c7dcfd)',
                    borderRadius: '10px',
                    marginBottom: '16px',
                },
            },
                h('div', { class: 'cell-strong', style: { fontSize: '15px', color: 'var(--ink-900)', marginBottom: '6px' } },
                    rec.__service_name || '—'),
                h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: price != null ? '6px' : '0' } },
                    'Recommended by ',
                    h('b', { style: { color: 'var(--info-700)' } }, rec.__doctor_name),
                    rec.__doctor_spec ? ` (${rec.__doctor_spec})` : '',
                    ' · ', createdLabel),
                price != null && h('div', { class: 'num', style: { fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-800)' } },
                    Number(price).toLocaleString('ru-RU') + ' UZS'),
                rec.notes && h('div', {
                    style: {
                        fontSize: '12.5px', color: 'var(--ink-700)',
                        marginTop: '10px', padding: '8px 10px',
                        background: 'white', border: '1px solid var(--ink-100)',
                        borderRadius: '6px', whiteSpace: 'pre-wrap',
                    },
                }, rec.notes),
            ),
            h('div', { class: 'field' },
                h('label', null, 'Assigned doctor (editable)'),
                doctorSelect,
                h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
                    'Исполнитель — тот, кому услуга отмечена в «Услугах и ставках»; если их несколько — выберите.'),   // DIAG_ROUTE_V1 (D3)
            ),
        ),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn', onclick: close }, 'Cancel'),
            h('button', { class: 'btn btn-primary', onclick: async (ev) => {
                // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                const btn = ev.currentTarget;
                btn.disabled = true;
                try {
                    await ready;   // DIAG_ROUTE_V1 (D3) — список и услуга загружены
                    const chosenDoctorId = doctorSelect.value || null;
                    // DIAG_ROUTE_V1 (D3) — услуге кабинета без исполнителя не место: её не увидит ни один врач.
                    if (!chosenDoctorId && performerRequired(attachSvc)) { toast(tr('Выберите исполнителя услуги.'), 'fail'); return; }   // LAB_NO_DOCTOR_V1
                    await attachRecommendation(state, rec, chosenDoctorId, onReload);
                    close();
                } finally {
                    if (btn?.isConnected) btn.disabled = false;
                }
            } }, Icon('Check', { size: 14 }), ' Add to visit'),
        ),
    );
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
}

// Convert recommendation → visit_service for the current visit, then mark
// the recommendation as 'done' so it stops appearing.
async function attachRecommendation(state, rec, chosenDoctorId, onReload) {
    if (isVisitEnded(state.visit)) { toast(VISIT_ENDED_MSG, 'fail'); return; }
    if (!rec.service_id) {
        toast('Recommendation has no linked service — cannot attach.', 'fail');
        return;
    }
    // Defensive duplicate check (the popup also guards before opening).
    // DUP_STOP_V1 · DOCTOR_REFERRAL_DESK_V1 — правило сервера (visit_dup_check) с врачом этой
    // строки: отменённая и возвращённая строка не мешают, администратор и главный врач называют
    // причину повтора — она уходит в строку (__repeat_reason) и в журнал счёта.
    // DIAG_ROUTE_V1 (D3) — «— No doctor —» значит «без исполнителя», а не «рекомендовавший»:
    // прежде пустой выбор молча отдавал строку рекомендовавшему врачу.
    const lineDoctor = chosenDoctorId || null;
    const pre = await precheckOrders({ visitId: state.visit.id, lines: [
        { service_id: rec.service_id, doctor_id: lineDoctor ? Number(lineDoctor) : null },
    ] });
    if (!pre.ok) { toast(pre.text || tr('Повторное назначение отменено — ничего не записано.'), pre.text ? 'fail' : 'info'); return; }
    const price = Number(rec.__service_price || 0);
    // DOCTOR_REFERRAL_DESK_V1 — номер строки нужен серверу, чтобы привязать к ней рекомендацию
    // (referral_recommendation_attach ниже); created_by ставит сервер (реестр, stamps).
    const { data: insRow, error: insErr } = await supabase.from('visit_services').insert(withRepeatReason({
        visit_id:   state.visit.id,
        service_id: rec.service_id,
        doctor_id:  lineDoctor,
        quantity:   1,
        unit_price: price,
        total:      price,
    }, pre.reason)).select().single();
    if (insErr) { toast(trf('Не удалось добавить: {msg}', { msg: insErr.message }), 'fail'); return; }
    // REFERRAL_LINE_V1 (ревью полировки M1) — направившим ВСЕГО визита рекомендовавший врач здесь
    // больше не становится (прежде — REPORTS_V2 I3/I5: вызов «свой источник врача визиту»): так он
    // получал процент со всех строк визита, в том числе с чужой консультации и со своей услуги, а в
    // мастере и быстрой регистрации — только за услугу рекомендации. Правило владельца — врач
    // получает бонус за услугу, которую направил: направившего строке ставит привязка ниже.
    await activateVisitIfPending(state);

    // DOCTOR_REFERRAL_DESK_V1 — рекомендацию закрывает СЕРВЕР: связывает её со строкой
    // (recommended_services.visit_service_id) и ставит строке направившего — включённый
    // внутренний источник рекомендовавшего врача (REFERRAL_LINE_V1), если строка не его.
    // Ревью U10 MEDIUM-2 — отказ сервера больше НЕ закрывает рекомендацию правкой статуса: так
    // она пропадала из «Внутренних врачей» без строки, а у строки оставался направивший того,
    // кто её вставил. Рекомендация остаётся открытой (повтор той же услуги в визите сервер не
    // пропустит — DUP_STOP_V1; ненужную убирают корзиной у рекомендации), регистратор видит
    // предупреждение со словами сервера — как в мастере визита и быстрой регистрации.
    const { error: attErr } = await supabase.rpc('referral_recommendation_attach',
        { recommendation_id: rec.id, visit_service_id: insRow && insRow.id });
    if (attErr) {
        console.warn('[recommendation attach]', attErr.message || attErr);
        toast(trf('Услуга добавлена в визит, но рекомендация врача не закрыта: {msg}', { msg: attErr.message || String(attErr) }), 'warn');
    } else {
        toast('Added to visit.');
    }
    onReload();
}

async function removeRecommendation(state, rec, onReload) {
    if (!confirm(`Remove "${rec.__service_name}" from recommendations?`)) return;
    const { error } = await supabase.from('recommended_services')
        .update({ status: 'cancelled', closed_at: new Date().toISOString() })
        .eq('id', rec.id);
    if (error) { toast(error.message, 'fail'); return; }
    toast('Recommendation removed.');
    onReload();
}

// If the visit is still in a pre-arrival state (scheduled / confirmed),
// attaching a service is the natural signal that the patient is now
// actively being worked up — promote it to 'arrived' so the modal header,
// the calendar block colour, and any downstream queries reflect that the
// visit is active. Already-arrived / in-progress / completed visits are
// left alone — we never move backwards.
async function activateVisitIfPending(state) {
    const v = state.visit;
    if (!v?.id) return;
    if (!['scheduled', 'confirmed'].includes(v.status)) return;
    const prev = v.status;
    // scheduled/confirmed → arrived: слот тот же и остаётся за тем же
    // пациентом, отказать здесь сервер не может — но дверь одна на все.
    try { const row = await bookStatus(v, 'arrived'); if (row) Object.assign(v, row); }
    catch (e) { console.warn('[visit auto-arrive]', (e && e.message) || e); return; }
    v.status = 'arrived';
    await logPatientActivity({
        patientId:   v.patient_id || state.patient?.id,
        visitId:     v.id,
        entityType:  'visit',
        entityId:    v.id,
        action:      'status_change',
        summary:     `Visit moved to Arrived (was ${prev || 'scheduled'}) — service added`,
        detail:      { from: prev, to: 'arrived', trigger: 'service_attached' },
    });
    // Nudge the parent (calendar block colour, badges) without forcing a
    // full reload — onStatusChange is the fast in-place repaint hook.
    if (typeof state.onStatusChange === 'function') {
        try { state.onStatusChange('arrived'); } catch (e) { console.warn('[onStatusChange]', e); }
    }
}

// DISPENSE_ITEM_V1 ----------------------------------------------------------
// Open the item picker and, on confirm, call dispense_visit_item — the
// SECURITY DEFINER RPC that atomically inserts a visit_services item line
// (clinic_item_id set, service_id null) and writes a negative 'issue' stock
// movement. The RPC validates the caller's clinic+branch and RAISEs a
// human-readable message on any error; we surface it via the picker's toast.
function openDispenseItem(state, onReload) {
    openItemPickerModal({
        place:        { visit_id: state.visit.id },   // V3120_FIX — видно и свою полку, не только склад
        title:        'Dispense item to visit',
        confirmLabel: 'Dispense',
        // DISPENSE_MULTI_V1 — dispense each cart line with its own atomic RPC.
        onConfirm: async (lines) => {
            let ok = 0; const fails = [];
            let shortErr = null;   // ревью F4 — отказ «нет на ваших полках» уходит окну целиком
            const warned = [];   // EXPIRY_BALANCE_V1 — просроченные партии всех строк
            for (const { item, qty } of lines) {
                try {
                    const { data, error } = await supabase.rpc('dispense_visit_item', {
                        p_visit_id: state.visit.id,
                        p_item_id:  item.id,
                        p_qty:      Number(qty),
                        p_doctor_id: state.visit.doctor_id || state.doctor?.id || null,
                    });
                    if (error) throw error;
                    const res = Array.isArray(data) ? data[0] : data;
                    const name = res?.item_name || item.name;
                    ok++;
                    // HOLDINGS_FIRST_V1 — warn about an empty warehouse only when
                    // the warehouse was actually used: a dispense from the
                    // doctor's own holding or the cabinet never touches it.
                    const usedWarehouse = !Array.isArray(res?.sources) || res.sources.some((s) => s && s.type === 'warehouse');
                    if (res && usedWarehouse && Number(res.on_hand) <= 0) {
                        toast(`Warning: ${name} stock is now ${Number(res.on_hand).toLocaleString('ru-RU')} (low/negative).`, 'fail');
                    }
                    // EXPIRY_BALANCE_V1 — просрочка это ДРУГАЯ беда, чем пустой
                    // склад строкой выше: сервер называет её своими словами, а
                    // окно визита их разбирало (res.sources) и выбрасывало.
                    if (res && Array.isArray(res.warnings)) warned.push(...res.warnings);
                } catch (err) { fails.push(`${item.name}: ${err?.message || err}`); if (!shortErr && isOwnShelfShort(err)) shortErr = err; }
            }
            if (ok === 0) throw shortErr || new Error(fails[0] || 'Dispense failed');
            await activateVisitIfPending(state);
            await onReload();
            toast(fails.length ? trf('Выдано: {ok} · не выдано: {n}', { ok, n: fails.length }) : trf('Выдано: {ok}', { ok }));
            if (fails.length) toast(fails.join('; '), 'fail');
            toastStockWarnings({ warnings: warned });   // EXPIRY_BALANCE_V1 — после итога, одной плашкой на все строки
        },
    });
}

// Void a dispensed item line — returns stock and deletes the line via
// void_dispensed_visit_item. RAISEs if the line is already invoiced.
async function voidDispensedItem(row, state, onReload) {
    if (!confirm(`Void "${row.__service_name}"? This returns the stock.`)) return;
    try {
        const { error } = await supabase.rpc('void_dispensed_visit_item', { p_line: row.id });
        if (error) throw error;
        toast('Item voided — stock returned.');
        await onReload();
    } catch (err) {
        toast(err?.message || String(err), 'fail');
    }
}

/**
 * DUP_STOP_V1 (ревью M3) — что погасить в каталоге «Добавить услуги к визиту»: назначенное в
 * визите по правилу сервера (visit_dup_check). Отменённая строка, строка, возвращённая
 * «Вернуть услугу», и процедура не гасятся (раздел К1); администратору и главному врачу —
 * ничего: повтор они назначают с причиной (addServiceFromPicker спросит её до записи).
 */
export async function attachExcludeIds(visitId) {
    const { ordered, canOverride } = await loadVisitOrders({ visitId });
    return canOverride ? [] : blockedPickIds(ordered);
}

// LIVE_AUDIT_FIX_V1 — onPick каталога: консультация врача ('c|врач|тип')
// ложится строкой service_id NULL + consultation_type_id (как в кабинете
// врача), а не 'c|7|3' в service_id (внешний ключ отказывал). Любой отказ —
// ИСКЛЮЧЕНИЕМ: каталог (attachCartToVisit) считает по нему, что легло, и не
// говорит «Услуга добавлена к визиту» после провала.
export async function addServiceFromPicker(state, pick, onReload) {
    const { service, doctor, startISO, price_tier, package: pkg, unit_price: pickedPrice } = pick || {};
    const fail = (msg) => { throw new Error(msg); };
    // The visit day is over — refuse even if the picker was opened earlier.
    if (isVisitEnded(state.visit)) fail(VISIT_ENDED_MSG);
    const ident = lineIdentity(service);
    if (!ident) fail(tr('Строка без услуги — выберите услугу из каталога.'));
    const performer = linePerformer(service, doctor && doctor.id, null);
    // DUP_STOP_V1 (ревью M3) — ПОВТОР ТОЙ ЖЕ УСЛУГИ В ВИЗИТЕ — ПРАВИЛО СЕРВЕРА (visit_dup_check),
    // а не сравнение со списком окна: отменённая строка, строка, возвращённая «Вернуть
    // услугу», и процедура не мешают (раздел К1); консультация — та же у того же врача.
    // Администратор и главный врач назначают повтор с причиной — она уходит в строку
    // (__repeat_reason) и в журнал счёта. Сервер не ответил — решит дверь записи (409).
    const pre = await precheckOrders({ visitId: state.visit.id, lines: [{
        service_id: ident.service_id, consultation_type_id: ident.consultation_type_id, doctor_id: performer,
    }] });
    if (!pre.ok) fail(pre.text || tr('Повторное назначение отменено — ничего не записано.'));
    // OWN_PRICE_REPEAT_V1 — цена строки — та, что назвала смета Калькулятора
    // (pickerLinePrice), а не цена яруса из котировки без врача.
    // OWN_PRICE_TIER_RATIO_V1 — у врача со своей ценой второй визит стоит его
    // цену со скидкой яруса (300 000 → 90 000 при каталоге 200 000 → 60 000).
    // Счёт всё равно считает сервер тем же правилом.
    const picked = Number(pickedPrice);
    const price = pickedPrice != null && Number.isFinite(picked) && picked >= 0 ? picked : Number(service.price || 0);
    const { error } = await insertVisitServiceRow(withRepeatReason({   // DUP_STOP_V1 (ревью M3) — причина обхода (сервер снимет поле)
        visit_id:     state.visit.id,
        service_id:   ident.service_id,
        consultation_type_id: ident.consultation_type_id,
        doctor_id:    performer,
        quantity:     1,
        unit_price:   price,
        total:        price,
        scheduled_at: startISO || null,
        price_tier:   isConsultPick(service) ? null : (price_tier || null),   // VISIT_TIER_PRICING_V1 — quoted by the picker for this patient
        package_id:   !isConsultPick(service) && pkg && pkg.id ? pkg.id : null,   // PACKAGES_V1 — строка из пакета каталога
    }, pre.reason));
    if (error) fail(error.message || String(error));
    await activateVisitIfPending(state);
    await logPatientActivity({
        patientId:   state.visit?.patient_id || state.patient?.id,
        visitId:     state.visit?.id,
        entityType:  'service',
        entityId:    service.id,
        entityLabel: service.name,
        action:      'created',
        summary:     `Added "${service.name}"${doctor ? ` — ${doctor.full_name || doctor.name}` : ''}${startISO ? ` · ${formatDateTime(startISO)}` : ''}`,
        detail:      { price, doctor_id: doctor?.id || null, scheduled_at: startISO || null },
    });
    onReload();
}

// RPC_PORT_V1 — экспорт ради поведенческого теста (picker-invoice.test.mjs):
// денежные шаги окна визита гоняются через настоящий реестр RPC.
export async function generateInvoiceFromSelection(state, selectedIds, onReload) {
    // REFBILL_REVIEW_V1 (ревью M4) — отмеченные строки визита могут быть чужими;
    // врач без денежной роли их не выставляет (сервер пустит только его
    // собственные, и дверь для них — мастер направления).
    if (!canGenerateVisitInvoice()) { toast(tr('Счёт выставит касса — пациент в «Приём оплат» → «Ждут счёта».'), 'info'); return; }
    if (selectedIds.size === 0) { toast('Tick at least one service.', 'fail'); return; }
    // LIVE_AUDIT_FIX_V1 — строка за счёт плательщика уже привязана к счёту
    // контрагента (invoice_item_id), поэтому сюда не попадает; сервер к тому же
    // отказывает строке, у которой счёт уже есть («already invoiced»).
    const lineItems = (state.services || []).filter(r => selectedIds.has(r.id) && !r.invoice_item_id && r.status !== 'cancelled');   // REFBILL_REVIEW_V1
    if (lineItems.length === 0) { toast('All selected services are already invoiced.', 'fail'); return; }

    if (!state.visit?.id) {
        toast('No visit attached — cannot create an invoice.', 'fail');
        return;
    }

    // RPC_PORT_V1 (ревью C1) — СЧЁТ ВЫСТАВЛЯЕТ СЕРВЕР. Здесь были прямые
    // вставки в invoices и invoice_items, которые реестр не пускает ни одной
    // роли («Invoice create failed: not allowed»). create_invoice_for_visit сам
    // берёт цены из каталога (цена врача, повторный визит), даёт скидку пакета и
    // группы пациента, привязывает строки визита и нумерует счёт.
    const { data: res, error: invErr } = await supabase.rpc('create_invoice_for_visit', {
        visit_id: state.visit.id,
        visit_service_ids: lineItems.map(r => r.id),
        // FINAL_MONEY_FIX_V1 (I1) — возвращённую строку регистратор отметил сам.
        ...(lineItems.some(r => r.__refunded) ? { rebill_refunded: true } : {}),
    });
    if (invErr || !res || !res.invoice) {
        console.error('[generateInvoice] create_invoice_for_visit failed:', invErr);
        toast(trf('Счёт не создан: {msg}', { msg: (invErr && invErr.message) || '—' }), 'fail');
        return;
    }
    const inv = res.invoice;
    const subtotal = Number(inv.subtotal || 0);
    // INVOICE_APPEND_V1 — строки легли в уже выставленный неоплаченный счёт
    // визита: «создан» в журнал счёта не пишется (сервер сам записал
    // «line_add»), и тост называет тот же номер и новую сумму.
    const appended = isAppended(res);
    if (!appended) {
        await logInvoiceAction(state, inv, {
            action: 'created',
            fromStatus: null,
            toStatus:   'unpaid',
            amount:     Number(inv.total_amount || subtotal),
            notes:      `${lineItems.length} line item${lineItems.length === 1 ? '' : 's'}`,
        });
    }
    await logPatientActivity({
        patientId:   state.visit?.patient_id || state.patient?.id,
        visitId:     state.visit?.id,
        entityType:  'invoice',
        entityId:    inv.id,
        entityLabel: inv.invoice_number || String(inv.id),
        action:      appended ? 'updated' : 'created',
        summary:     `Invoice for ${Number(inv.total_amount || 0).toLocaleString('ru-RU')} UZS · ${lineItems.length} service${lineItems.length === 1 ? '' : 's'}${appended ? ' added' : ''}`,
    });
    toast(appended ? invoiceAppendNote(res) : trf('Счёт {number} создан — передан в кассу.', { number: inv.invoice_number || String(inv.id) }));
    state._selectedForInvoice = new Set();
    // Tell the parent (calendar, patient card) to refresh so the visit
    // status / billed indicator updates immediately.
    state.onChange?.();
    // Pop up a print-ready invoice for the patient. The DB rows above are
    // already saved — this just renders a printable copy in a new window
    // (or an inline preview if pop-ups are blocked).
    // RPC_PORT_V1 — бланк из ответа сервера: цены — выставленные, а не экранные.
    openInvoicePrintWindow(state, inv, (res.items || []).map((it) => ({
        description: it.description, quantity: it.quantity, unit_price: it.unit_price,
        __doctor_name: (it.service_id != null && (lineItems.find((r) => r.service_id === it.service_id) || {}).__doctor_name) || '',
    })), { autoPrint: false });   // PRINT_AUTO_V1 — счёт открывается сам после создания: только показ
    // Close the visit modal — the registrar's work here is done. The
    // invoice now lives on the Cashier screen; keeping the modal open
    // forced the user to manually close it every time and obscured the
    // print window underneath.
    closeActive();
}

// ---------------------------------------------------------------------------
// Printable invoice — opens a new window with a formatted invoice sheet and
// auto-triggers the browser print dialog. Used right after invoice creation
// and from the "Print receipt" button in the Invoice pane.
// ---------------------------------------------------------------------------
// V3120_FIX — бланк собирается ОБЩЕЙ сборкой по id счёта (receipt-print.js),
// той же, что у кассы и мастера записи. Своя сборка здесь печатала половину
// бланка по-английски («Full name / MRN / Issued / Self-pay / On receipt»),
// дату визита по UTC (String(d).slice(0, 10) у вечернего визита давал
// вчерашний день), плательщика всегда «Self-pay» — даже у счёта страховой — и
// не говорила, сколько уже оплачено. Теперь: русские подписи, местная дата,
// плательщик по справочнику, «Оплачено» / «Остаток», суммы — как на сервере.
// Врач по-прежнему стоит в строке услуги («Услуга · Врач»). lineItems больше
// не нужны: строки берутся из выставленного счёта.
// PRINT_AUTO_V1 — autoPrint: «Print receipt» — печать сразу; счёт, открытый сам после создания, — только показ.
function openInvoicePrintWindow(state, inv, lineItems, { autoPrint = true } = {}) {   // eslint-disable-line no-unused-vars
    if (!inv || inv.id == null) { toast('Счёта для печати ещё нет.', 'fail'); return; }
    const v = state.visit || {};
    // Дата визита — МЕСТНЫЙ день: visit_date бывает и «ГГГГ-ММ-ДД», и отметкой
    // времени по UTC (визит в 00:20 по Ташкенту — это 19:20Z накануне).
    const vRaw = String(v.visit_date || v.date || '').trim();
    const vYmd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(vRaw);
    const vDt = vYmd ? new Date(Number(vYmd[1]), Number(vYmd[2]) - 1, Number(vYmd[3])) : (vRaw ? new Date(vRaw) : null);
    const pad2 = (n) => String(n).padStart(2, '0');
    const visitDay = vDt && !Number.isNaN(vDt.getTime()) ? pad2(vDt.getDate()) + '.' + pad2(vDt.getMonth() + 1) + '.' + vDt.getFullYear() : '';
    return printInvoiceSheetById({
        supabase, printableSheet, invoiceId: inv.id, withPerformer: true, autoPrint,   // PRINT_AUTO_V1
        extraPatient: visitDay ? [['Дата визита', visitDay]] : [],   // i18n-exempt: подпись ПЕЧАТНОГО бланка — печатные документы намеренно русские
    }).then((r) => {
        if (r && !r.ok) toast(r.reason || 'Не удалось напечатать счёт.', 'fail');
        return r;
    }).catch((e) => { toast((e && e.message) || 'Не удалось напечатать счёт.', 'fail'); });
}

// In-page iframe with a print button — used when the browser blocks
// window.open(). Layered above the visit modal so the user can review the
// invoice and print it without losing context.
function openInlinePrintPreview(html) {
    const overlay = h('div', { class: 'modal', style: { zIndex: '160' } });
    const close = () => overlay.remove();
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const iframe = h('iframe', {
        style: { width: '100%', height: 'calc(80vh - 60px)', border: '1px solid var(--ink-100)', borderRadius: '8px', background: 'white' },
    });

    overlay.appendChild(h('div', { class: 'modal-card', style: { width: '900px', maxWidth: 'calc(100vw - 32px)', height: '85vh', display: 'flex', flexDirection: 'column' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Print', { size: 16 }), ' Invoice preview'),
            h('button', { class: 'modal-close', onclick: close }, '×'),
        ),
        h('div', { class: 'modal-body', style: { flex: 1, overflow: 'hidden' } }, iframe),
        h('footer', { class: 'modal-foot' },
            h('span', { class: 'grow' }),   // BTNS_RIGHT_V1
            h('button', { class: 'btn', onclick: close }, 'Close'),
            h('button', { class: 'btn btn-primary', onclick: () => {
                try {
                    iframe.contentWindow.focus();
                    iframe.contentWindow.print();
                } catch (e) { console.warn('[print] iframe print failed:', e); }
            } }, Icon('Print', { size: 14 }), ' Print'),
        ),
    ));

    document.body.appendChild(overlay);

    // Write the document AFTER the iframe is attached so contentDocument
    // exists. Strip the auto-print <script> from the HTML since we drive
    // printing manually via the button in the modal footer.
    const cleaned = html.replace(/<script>[\s\S]*?<\/script>/g, '');
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (doc) {
        doc.open();
        doc.write(cleaned);
        doc.close();
    }
}


// ---------------------------------------------------------------------------
// INVOICE pane — gated on patient having arrived. Once an invoice exists,
// Paid / Partial / Debt buttons drive the cashier workflow.
// ---------------------------------------------------------------------------
function invoicePane(state, onReload) {
    const inv = state.invoice;
    const status = state.visit?.status || 'scheduled';
    const arrivedOrLater = ['arrived', 'in_progress', 'completed'].includes(status);

    if (!arrivedOrLater) {
        return h('div', { style: { textAlign: 'center', padding: '40px 20px' } },
            h('div', {
                style: { width: '52px', height: '52px', borderRadius: '14px', background: 'var(--warn-50)', color: 'var(--warn-700)',
                         display: 'grid', placeItems: 'center', margin: '0 auto 12px' },
            }, h('span', { html: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>' })),
            h('h3', { style: { margin: '0 0 6px', fontSize: '15px', fontWeight: 600, color: 'var(--ink-900)' } },
                'Invoice locked until the patient arrives'),
            h('p', { class: 'muted', style: { margin: 0, fontSize: '13.5px', maxWidth: '420px', marginLeft: 'auto', marginRight: 'auto' } },
                'Current status: ', h('b', { style: { color: 'var(--ink-700)' } }, statusLabel(status)),
                '. Use the ', h('b', null, 'Arrived'), ' button in the header once the patient checks in at reception.'),
        );
    }

    if (!inv) {
        return h('div', null,
            h('div', { class: 'empty', style: { padding: '40px 20px' } },
                h('p', null, 'No invoice yet for this visit.'),
                h('p', { class: 'muted', style: { fontSize: '12.5px', maxWidth: '420px', margin: '8px auto 0' } },
                    'Open the ', h('b', null, 'Services'), ' tab, tick the services to charge for, then click ',
                    h('b', null, '+ Generate invoice'), '. The invoice will appear here and on the cashier screen.'),
            ),
            invoiceLogCard(state),
        );
    }

    const total = Number(inv.total_amount || 0);
    const paid  = Number(inv.paid_amount  || 0);
    // REFUND_ANY_V1 (ревью B5) — отменённый счёт пациенту ничего не должен,
    // даже когда с него вернули деньги (сумма счёта при отмене не меняется).
    const owed  = ['void', 'refunded'].includes(inv.status) ? 0 : Math.max(total - paid, 0);
    // RPC_PORT_V1 (ревью M3) — оплату, долг, отмену и возврат сервер
    // принимает только от кассы и администратора; другим ролям этих кнопок нет.
    const moneyHands = canMoveInvoiceMoney(actorRoleCodes());
    const cancellable = moneyHands && !['void', 'refunded'].includes(inv.status);

    return h('div', null,
        // Summary card
        h('div', { class: 'card', style: { padding: '16px 18px', marginBottom: '16px' } },
            h('div', { class: 'row', style: { gap: '24px', flexWrap: 'wrap' } },
                kv('Invoice #', h('span', { class: 'cell-mono cell-strong', style: { fontSize: '13.5px' } }, inv.invoice_number || String(inv.id))),
                kv('Total', h('span', { class: 'num cell-strong', style: { fontSize: '15px' } }, total.toLocaleString('ru-RU') + ' UZS')),
                kv('Paid',  h('span', { class: 'num', style: { fontSize: '13.5px', color: 'var(--ok-700)' } }, paid.toLocaleString('ru-RU') + ' UZS')),
                kv('Debt',  h('span', { class: 'num cell-strong', style: { fontSize: '13.5px', color: owed > 0 ? 'var(--crit-700)' : 'var(--ink-500)' } }, owed.toLocaleString('ru-RU') + ' UZS')),
                kv('Status', StatusTag(inv.status || 'unpaid')),
                kv('Created', formatDate(inv.created_at)),
            ),
        ),

        // Action area
        inv.status === 'paid'
            ? h('div', { class: 'row', style: { gap: '8px', padding: '12px 14px', background: 'var(--ok-50)', borderRadius: '10px', color: 'var(--ok-700)', fontWeight: 600 } },
                Icon('Check', { size: 16 }), ' Fully paid on ', formatDate(inv.paid_at))
            : inv.status === 'void' || inv.status === 'refunded'
            ? h('div', { class: 'row', style: { padding: '12px 14px', background: 'var(--ink-25)', borderRadius: '10px', color: 'var(--ink-600)' } },
                'Invoice ', inv.status, '. ', cancelledMetaText(state))
            : moneyHands ? paymentControls(state, inv, onReload)
            : h('div', { class: 'muted', style: { padding: '12px 14px', background: 'var(--ink-25)', borderRadius: '10px', fontSize: '12.5px' } },
                'Деньги по счёту принимает, возвращает и списывает в долг только касса или администратор.'),

        h('div', { class: 'row', style: { gap: '8px', marginTop: '14px', flexWrap: 'wrap' } },
            h('button', {
                class: 'btn btn-outline btn-sm',
                onclick: () => openInvoicePrintWindow(state, inv, null),
            }, Icon('Print', { size: 13 }), ' Print receipt'),
            // REFUND_ANY_V1 — по счёту есть деньги: возврат — то же окно «Платежи»,
            // что у кассы (вернуть услугу, вернуть оплату, «Оставить услугу в
            // визите»). Отмены целиком с возвратом всех денег отсюда больше нет.
            // Ревью B5 — при любом статусе: на старом отменённом счёте (отмена
            // до BILLING_AUDIT_FIX_V1 деньги не трогала) деньги тоже возвращают.
            moneyHands && paid > 0 && h('button', {
                class: 'btn btn-outline btn-sm', type: 'button', 'data-visit-refund': String(inv.id),
                style: { color: 'var(--crit-700)', borderColor: 'var(--crit-200, #fecaca)' },
                onclick: () => openCashierPayments(inv.id, onReload),
            }, Icon('Repeat', { size: 13 }), ' ', 'Возврат'),
            cancellable && !(paid > 0) && h('button', {
                class: 'btn btn-outline btn-sm',
                style: { color: 'var(--crit-700)', borderColor: 'var(--crit-200, #fecaca)' },
                title: 'Cancel this unpaid invoice',
                onclick: () => openCancelInvoiceDialog(inv, { onDone: onReload }),
            }, Icon('X', { size: 13 }), ' ', 'Cancel invoice'),
        ),

        // REFUND_ANY_V1 — другие счета визита с деньгами.
        moneyHands ? otherInvoicesBlock(state, inv, onReload) : null,

        // Per-visit invoice activity log — always rendered, even when empty
        // so the user knows the section exists for future actions.
        invoiceLogCard(state),
    );
}

// REFUND_ANY_V1 — возврат из окна визита — то же окно «Платежи», что у кассы
// (cashier-desk.js openInvoiceRefundById): вернуть услугу (с «Оставить услугу в
// визите»), вернуть оплату; после — перечитывается окно визита (onDone). Касса
// подгружается в момент действия — кольца импортов нет (no-import-cycles);
// штамп — тот же, что у admin.js: один экземпляр модуля (visit-refund-door.test.mjs).
// Ревью B5 — одно окно «Платежи» за раз: пока касса подгружается и читает
// счёт, повторный щелчок («Возврат» или «Платежи») ничего не открывает.
// Открытое окно «Платежи» само накрывает окно визита затемнением.
let cashierPaymentsOpening = false;
async function openCashierPayments(invoiceId, onReload) {
    if (cashierPaymentsOpening) return;
    cashierPaymentsOpening = true;
    try {
        const mod = await import('./cashier-desk.js?v=cash12');
        await mod.openInvoiceRefundById(invoiceId, { onDone: onReload });
    } catch (e) {
        toast(trf('Не удалось открыть платежи: {msg}', { msg: (e && e.message) || e }), 'fail');
    } finally {
        cashierPaymentsOpening = false;
    }
}

// REFUND_ANY_V1 — у визита бывает несколько счетов (доплата отдельным счётом,
// выставили заново). Вкладка показывает новейший; возврат — по каждому, по
// которому есть деньги.
function otherInvoicesBlock(state, inv, onReload) {
    const others = (state.invoices || []).filter((x) => x.id !== inv.id && Number(x.paid_amount || 0) > 0);
    if (!others.length) return null;
    return h('div', { class: 'card', 'data-visit-other-invoices': '', style: { padding: '12px 14px', marginTop: '14px', display: 'grid', gap: '8px' } },
        h('div', { style: { fontSize: '12.5px', fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ink-500)' } }, 'Другие счета визита'),
        ...others.map((x) => h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', fontSize: '12.5px' } },
            h('span', { class: 'cell-mono cell-strong' }, x.invoice_number || String(x.id)),
            StatusTag(x.status || 'unpaid'),
            h('span', { class: 'grow' }),
            h('span', { class: 'num' }, Number(x.paid_amount || 0).toLocaleString('ru-RU') + ' UZS'),
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-visit-refund': String(x.id), onclick: () => openCashierPayments(x.id, onReload) },
                Icon('Receipt', { size: 13 }), ' ', 'Платежи'))));
}

// Pulls the most recent void/refund row from the log so a cancelled invoice
// shows "by Name · reason" inline rather than just "Invoice void.".
function cancelledMetaText(state) {
    const lastCancel = (state.invoiceLogs || []).find(l => l.action === 'void' || l.action === 'refunded');
    if (!lastCancel) return '';
    const who = lastCancel.actor_name || 'unknown';
    const when = formatDate(lastCancel.created_at);
    const reason = lastCancel.reason ? ' · ' + lastCancel.reason : '';
    return `by ${who} · ${when}${reason}`;
}

// PAYMENT_METHOD_QUICKPAY - method picker shared by the quick-pay panel + partial dialog.
// Mirrors the Kassa methods; the chosen value is written to payments.method (was hardcoded 'cash').
function paymentMethodSelect(pm) {
    // RPC_PORT_V1 — ровно способы, которые принимает record_payment (billing.js
    // PAYMENT_METHODS): 'online' и 'insurance' сервер отвергал.
    // DEPOSIT_WALLET_V1 — «с баланса пациента»: сервер списывает баланс в той же
    // транзакции и откажет, если на балансе меньше суммы.
    const METHODS = [['cash', 'Cash'], ['card', 'Card'], ['acquiring', 'Online / acquiring'], ['transfer', 'Bank transfer'], ['wallet', 'Patient balance']];
    return h('select', {
        class: 'input',
        style: { height: '34px', padding: '0 10px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontSize: '13.5px', background: '#fff' },
        onchange: (e) => { pm.method = e.target.value; },
    }, ...METHODS.map(([v, l]) => h('option', { value: v }, l)));
}

function paymentControls(state, inv, onReload) {
    const total = Number(inv.total_amount || 0);
    const paid  = Number(inv.paid_amount  || 0);
    const owed  = Math.max(total - paid, 0);
    const pm    = { method: 'cash' };   // PAYMENT_METHOD_QUICKPAY

    return h('div', { style: { padding: '14px 16px', background: 'var(--ink-25)', borderRadius: '10px', border: '1px solid var(--ink-100)' } },
        h('div', { style: { fontSize: '12.5px', color: 'var(--ink-600)', marginBottom: '10px' } },
            'Outstanding: ', h('b', { class: 'num', style: { color: 'var(--crit-700)' } }, owed.toLocaleString('ru-RU') + ' UZS')),
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '10px' } },
            h('label', { style: { fontSize: '12.5px', color: 'var(--ink-600)' } }, 'Payment method'),
            paymentMethodSelect(pm)),
        h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } },
            h('button', {
                // RELEASE_SELECT_V1 (ревью) — «полная» — по остатку, который видит окно:
                // счёт за это время вырос (дописали услугу) — сервер откажет, окно перечитается.
                class: 'btn btn-success', onclick: () => takePayment(state, inv, owed, 'paid', onReload, pm.method, null, owed),
            }, Icon('Check', { size: 14 }), ' Mark paid (full)'),
            h('button', {
                class: 'btn btn-outline', onclick: () => openPartialPaymentDialog(state, inv, onReload),
            }, Icon('Wallet', { size: 14 }), ' Partial payment…'),
            h('button', {
                class: 'btn btn-warning', onclick: () => openDebtDialog(state, inv, onReload),   // RELEASE_SELECT_V1 — сначала «Что можно оказать сейчас»
            }, Icon('Warning', { size: 14 }), ' Mark as debt'),
        ),
    );
}

// Full or partial payment: insert payments row, recompute paid_amount + status.
// RELEASE_SELECT_V1 — releaseIds: что кассир отметил в «Что можно оказать сейчас»
// при частичной оплате (массив, может быть пустым); null — аргумента нет (полная
// оплата отпускает всё сама; частичная без него не отпускает ничего).
// RELEASE_SELECT_V1 (ревью) — expected: остаток, который видит окно. Счёт за это время
// изменился (в него дописали услугу) — сервер отказывает 409 invoice_changed до
// записи денег, окно визита перечитывается с новым остатком.
export async function takePayment(state, inv, amount, finalStatus, onReload, method = 'cash', releaseIds = null, expected = null) {
    if (!amount || amount <= 0) { toast('Amount must be > 0.', 'fail'); return; }
    // RPC_PORT_V1 (ревью C1) — оплату проводит сервер: record_payment пишет
    // платёж в смену кассира, пересчитывает счёт и отпускает услуги в очередь.
    // Прямые вставки в payments и правка invoices отвергались реестром у всех.
    const { data: payRes, error: payErr } = await supabase.rpc('record_payment', { invoice_id: inv.id, amount, method,
        ...(Array.isArray(releaseIds) ? { release_line_ids: releaseIds } : {}),   // RELEASE_SELECT_V1
        ...(Number.isFinite(expected) ? { expected_balance: expected } : {}) });   // RELEASE_SELECT_V1 (ревью)
    if (payErr && payErr.code === 'invoice_changed') { toast(payErr.message || tr('Счёт изменился — откройте оплату заново.'), 'fail'); onReload(); return; }
    if (payErr) { toast(invoiceMoneyErrorText(payErr), 'fail'); return; }
    const status = (payRes && payRes.invoice && payRes.invoice.status) || finalStatus || 'partial';
    await logInvoiceAction(state, inv, {
        action: status === 'paid' ? 'paid' : 'partial',
        fromStatus: inv.status,
        toStatus:   status,
        amount,
    });
    await logPatientActivity({
        patientId:   inv.patient_id || state.visit?.patient_id || state.patient?.id,
        visitId:     state.visit?.id,
        entityType:  'invoice',
        entityId:    inv.id,
        entityLabel: inv.invoice_number || String(inv.id),
        action:      status === 'paid' ? 'paid' : 'partial',
        summary:     `${status === 'paid' ? 'Paid in full' : 'Partial payment'} — ${amount.toLocaleString('ru-RU')} UZS`,
    });
    toast(`Payment recorded: ${amount.toLocaleString('ru-RU')} UZS.`);
    // CASHBACK_SERVER_V2 — кэшбэк начисляет сама оплата (record_payment), здесь
    // звать нечего: так он одинаков для кассы, оплаты частями и этого окна.
    onReload();
}

// "Mark as debt" — invoice stays open at its current paid_amount; status becomes
// 'partial' if anything's paid, else 'unpaid'. This makes the outstanding sum a
// debt against the patient until they come back to pay.
// RELEASE_SELECT_V1 — releaseIds: отмеченные в «Что можно оказать сейчас» (окно долга
// openDebtDialog); без них сервер в работу не отпускает ничего.
export async function markAsDebt(state, inv, onReload, releaseIds = null, expected = null) {
    const paid = Number(inv.paid_amount || 0);
    // RPC_PORT_V1 (ревью C1) — долг оформляет сервер (mark_invoice_debt: статус
    // 'debt' и отмеченные услуги в очередь). Прямая правка invoices отвергалась у всех.
    const { data: debtRes, error } = await supabase.rpc('mark_invoice_debt', { invoice_id: inv.id,
        ...(Array.isArray(releaseIds) ? { release_line_ids: releaseIds } : {}),   // RELEASE_SELECT_V1
        ...(Number.isFinite(expected) ? { expected_balance: expected } : {}) });   // RELEASE_SELECT_V1 (ревью)
    if (error && error.code === 'invoice_changed') { toast(error.message || tr('Счёт изменился — откройте оплату заново.'), 'fail'); onReload(); return; }
    if (error) { toast(invoiceMoneyErrorText(error), 'fail'); return; }
    const status = (debtRes && debtRes.invoice && debtRes.invoice.status) || 'debt';
    await logInvoiceAction(state, inv, {
        action: 'debt',
        fromStatus: inv.status,
        toStatus:   status,
    });
    await logPatientActivity({
        patientId:   inv.patient_id || state.visit?.patient_id || state.patient?.id,
        visitId:     state.visit?.id,
        entityType:  'invoice',
        entityId:    inv.id,
        entityLabel: inv.invoice_number || String(inv.id),
        action:      'debt',
        summary:     `Outstanding balance left as debt (${(Number(inv.total_amount || 0) - paid).toLocaleString('ru-RU')} UZS owed)`,
    });
    toast('Marked as debt — outstanding balance will show on the cashier screen.');
    onReload();
}

// RPC_PORT_V1 — releaseServicesForInvoice() удалён: услуги в очередь теперь
// отпускает сам сервер (record_payment / mark_invoice_debt), в той же транзакции.

function openPartialPaymentDialog(state, inv, onReload) {
    const owed = Number(inv.total_amount || 0) - Number(inv.paid_amount || 0);
    const pmDlg = { method: 'cash' };
    const overlay = h('div', { class: 'modal', style: { zIndex: '140' } });
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: () => overlay.remove() }));
    const amountInput = h('input', { type: 'number', step: '0.01', min: '0', max: String(owed), value: String(owed), class: 'num',
        style: { width: '100%', height: '38px', padding: '0 12px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontSize: '15px' } });
    // RELEASE_SELECT_V1 — «Что можно оказать сейчас»: вносят меньше остатка — кассир
    // отмечает, что пациент получит сейчас (по умолчанию ничего); вся сумма — блока нет.
    const rel = releaseSelect();
    rel.load(inv.id);
    amountInput.addEventListener('input', () => rel.setVisible(releaseChoiceNeeded(owed, Number(amountInput.value) || 0)));
    const card = h('div', { class: 'modal-card', style: { width: '420px' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Wallet', { size: 16 }), ' Take payment'),
            h('button', { class: 'modal-close', onclick: () => overlay.remove() }, '×'),
        ),
        h('div', { class: 'modal-body' },
            h('div', { style: { padding: '10px 12px', background: 'var(--ink-25)', borderRadius: '8px', marginBottom: '14px' } },
                h('div', { class: 'muted', style: { fontSize: '12.5px', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600 } }, 'Outstanding'),
                h('div', { class: 'num', style: { fontSize: '20px', fontWeight: 700, color: 'var(--crit-700)' } }, owed.toLocaleString('ru-RU') + ' UZS'),
            ),
            h('div', { class: 'field' },
                h('label', null, 'Amount the patient is paying now'),
                amountInput,
                h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
                    'Whatever stays unpaid becomes a debt on this invoice. Patient can pay it later.'),
            ),
            h('div', { class: 'field' },
                h('label', null, 'Payment method'),
                paymentMethodSelect(pmDlg)),
            rel.el,      // RELEASE_SELECT_V1 — виден, когда вносят меньше остатка
            rel.sumEl,
        ),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn', onclick: () => overlay.remove() }, 'Cancel'),
            h('button', { class: 'btn btn-primary', onclick: async (ev) => {
                ev.target.disabled = true;
                try {
                    const amt = Number(amountInput.value);
                    if (!amt || amt <= 0 || amt > owed) { toast(trf('Сумма должна быть больше 0 и не больше {max}', { max: owed.toLocaleString('ru-RU') }), 'fail'); return; }
                    // If it covers the whole debt, mark paid. Otherwise partial.
                    // RELEASE_SELECT_V1 — частичная: в работу только отмеченное (список уходит всегда).
                    await takePayment(state, inv, amt, amt >= owed ? 'paid' : 'partial', onReload, pmDlg.method,
                        releaseChoiceNeeded(owed, amt) ? rel.ids() : null, owed);   // RELEASE_SELECT_V1 (ревью) — остаток окна
                    overlay.remove();
                } finally { ev.target.disabled = false; }
            } }, Icon('Check', { size: 14 }), ' Confirm payment'),
        ),
    );
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    setTimeout(() => amountInput.focus(), 30);
}

// RELEASE_SELECT_V1 (3.25.0, решение владельца) — «Mark as debt» больше не отпускает
// в работу весь счёт: сначала окно «Что можно оказать сейчас» (ничего не отмечено),
// и в работу уходят только отмеченные услуги. Неотмеченные ждут оплаты: в
// лабораторию и к врачу они не попадают. То же правило, что у кассы (cashier-desk.js).
function openDebtDialog(state, inv, onReload) {
    const owed = Number(inv.total_amount || 0) - Number(inv.paid_amount || 0);
    const overlay = h('div', { class: 'modal', style: { zIndex: '140' } });
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: () => overlay.remove() }));
    const rel = releaseSelect();
    rel.load(inv.id);
    rel.setVisible(true);
    const card = h('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'data-visit-debt': String(inv.id), style: { width: '420px' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Warning', { size: 16 }), ' ', tr('Оставить как долг')),
            h('button', { class: 'modal-close', onclick: () => overlay.remove() }, '×'),
        ),
        h('div', { class: 'modal-body' },
            h('div', { style: { padding: '10px 12px', background: 'var(--ink-25)', borderRadius: '8px' } },
                h('div', { class: 'muted', style: { fontSize: '12.5px', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600 } }, 'Outstanding'),
                h('div', { class: 'num', style: { fontSize: '20px', fontWeight: 700, color: 'var(--crit-700)' } }, owed.toLocaleString('ru-RU') + ' UZS'),
            ),
            rel.el,
            rel.sumEl,
        ),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn', type: 'button', onclick: () => overlay.remove() }, 'Cancel'),
            h('button', { class: 'btn btn-warning', type: 'button', 'data-visit-debt-confirm': '', onclick: async (ev) => {
                const btn = ev.currentTarget;
                btn.disabled = true;
                try {
                    await markAsDebt(state, inv, onReload, rel.ids(), owed);   // RELEASE_SELECT_V1 (ревью) — остаток окна
                    overlay.remove();
                } finally { btn.disabled = false; }
            } }, Icon('Warning', { size: 14 }), ' ', tr('Оставить как долг')),
        ),
    );
    overlay.appendChild(card);
    document.body.appendChild(overlay);
}
export const __test_openDebtDialog = openDebtDialog;   // RELEASE_SELECT_V1
export const __test_openPartialPaymentDialog = openPartialPaymentDialog;   // RELEASE_SELECT_V1
export const __test_paymentControls = paymentControls;   // RELEASE_SELECT_V1 (ревью) — «Mark paid (full)» по остатку окна

// ---------------------------------------------------------------------------
// Field helpers
// ---------------------------------------------------------------------------
function labeled(label, input) {
    return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
        h('label', { style: { fontSize: '12.5px', color: 'var(--ink-700)', fontWeight: 500 } }, label),
        input,
    );
}
function readOnly(value) {
    return h('div', { style: { padding: '8px 10px', background: 'var(--ink-25)', border: '1px solid var(--ink-100)', borderRadius: '7px', fontSize: '13.5px', color: 'var(--ink-900)', fontWeight: 500 } }, value);
}
function dateInput(name, value) { return h('input', { type: 'date', name, value: value || '' }); }
function radioRow(name, options, current) {
    return h('div', { class: 'pr-radio-group', style: { height: 'auto' } }, ...options.map(([val, lbl]) =>
        h('label', { class: 'pr-radio' },
            h('input', { type: 'radio', name, value: val, ...(String(current) === val ? { checked: true } : {}) }),
            lbl,
        ),
    ));
}
function segmentRow(name, options, current) {
    const wrap = h('div', { class: 'segmented' });
    function repaint(cur) {
        clear(wrap);
        for (const [val, lbl] of options) {
            wrap.appendChild(h('button', {
                type: 'button',
                class: cur === val ? 'on' : '',
                onclick: () => { wrap.dataset.value = val; repaint(val); },
            }, lbl));
        }
    }
    wrap.dataset.name = name;
    wrap.dataset.value = current;
    repaint(current);
    return wrap;
}
function kv(k, v) {
    return h('div', null,
        h('div', { class: 'muted', style: { fontSize: '12.5px', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600 } }, k),
        h('div', { style: { fontSize: '13.5px', color: 'var(--ink-900)', marginTop: '2px' } }, v),
    );
}
function fkSelect(name, table, currentId, allowBlank) {
    const sel = h('select', { name });
    if (allowBlank) sel.appendChild(h('option', { value: '' }, '—'));
    sel.appendChild(h('option', { value: currentId || '', selected: true }, currentId ? '(current)' : '—'));
    (async () => {
        const { data, error } = await supabase.from(table).select('id, name').order('name').limit(500);
        if (error) return;
        clear(sel);
        if (allowBlank) sel.appendChild(h('option', { value: '' }, '—'));
        for (const r of (data || [])) {
            sel.appendChild(h('option', { value: r.id, selected: currentId === r.id }, r.name || r.id));
        }
    })();
    return sel;
}
// V3120_FIX — местный календарный день. String(d).slice(0, 10) у отметки
// времени брал ДЕНЬ ПО UTC: счёт, выставленный в Ташкенте в 02:00, показывал
// вчерашнюю дату. Отметка времени читается целиком (по часовому поясу
// компьютера), голая дата «ГГГГ-ММ-ДД» — как местная полночь.
function formatDate(d) {
    if (!d) return '—';
    const str = String(d);
    const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim());
    const dt = ymd ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])) : new Date(str);
    return Number.isNaN(dt.getTime()) ? str.slice(0, 10) : dt.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

// ---------------------------------------------------------------------------
// Save / load
// ---------------------------------------------------------------------------
// Delete the visit row. Blocked if an invoice already exists for it —
// invoices are an accounting record, not something we want to orphan.
// `visit_services` rows cascade-delete via the FK.
async function deleteVisit(state) {
    if (!state.visit?.id) {
        toast('Demo visit — nothing to delete.', 'fail');
        return false;
    }

    // Safety: refuse if an invoice exists.
    const { data: inv, error: invErr } = await supabase
        .from('invoices').select('id, invoice_number, status').eq('visit_id', state.visit.id).limit(1);
    if (invErr) { toast(trf('Не удалось проверить счета: {msg}', { msg: invErr.message }), 'fail'); return false; }
    if (inv && inv.length > 0) {
        const live = inv.find(i => !['void', 'refunded'].includes(i.status));
        if (live) {
            toast(`Cannot delete: invoice ${live.invoice_number || ''} (${live.status}) is attached. Cancel/refund it first.`, 'fail');
            return false;
        }
        // All invoices on this visit are already void/refunded — let the
        // delete go through. The audit log rows survive because their
        // visit_id FK is `on delete set null`.
    }

    // Confirm
    const ok = confirm(
        `Delete this visit?\n\n` +
        `• Any services attached will also be removed.\n` +
        `• This action cannot be undone.`
    );
    if (!ok) return false;

    const { error } = await supabase.from('visits').delete().eq('id', state.visit.id);
    if (error) { toast(trf('Не удалось удалить: {msg}', { msg: error.message }), 'fail'); return false; }
    toast('Visit deleted.');
    return true;
}

// LIVE_AUDIT_FIX_V1 — зеркало ролей visit_set_referral_source (server/services/rpc/visit-lines.js).
export const VISIT_REFERRAL_ROLES = ['admin', 'registrar'];
export function canSetVisitReferral() { return hasActorRole(VISIT_REFERRAL_ROLES); }

// Колонки визита, которые вкладка «Детали» пишет через /api/db (реестр:
// visits.update). Всё прочее из формы сюда не уходит — иначе молча выбросится.
const DETAILS_COLUMNS = ['visit_type', 'visit_kind', 'notes'];

// LIVE_AUDIT_FIX_V1 — зеркало visits.update (server/db/schema-registry.js).
export const VISIT_DETAILS_ROLES = ['admin', 'registrar', 'doctor'];
export function canSaveVisitDetails() { return hasActorRole(VISIT_DETAILS_ROLES); }

// REFBILL_REVIEW_V1 (ревью M4) — «Сформировать счёт» окна визита — зеркало
// CREATE_INVOICE_ROLES (billing.js): отмеченные строки могут быть чьими угодно.
// Врач без денежной роли выставляет только свои строки живого визита
// (doctorLinesRefusal) — мастером направления.
export const VISIT_INVOICE_ROLES = ['admin', 'registrar', 'cashier'];
export function canGenerateVisitInvoice() { return hasActorRole(VISIT_INVOICE_ROLES); }

export async function saveDetails(card, state) {
    if (!canSaveVisitDetails()) { toast(tr('Визит меняют регистратура, врач или администратор.'), 'fail'); return false; }
    if (!state.visit?.id) { toast('Demo visit — saving disabled.', 'fail'); return false; }
    const form = card.querySelector('.vd-form');
    if (!form) return false;
    const payload = {};
    let movedTo = null;   // VISITS_ONE_DOOR_V1 — новый день визита; пишется calendar_book'ом, не этим UPDATE
    for (const inp of form.querySelectorAll('input[name], select[name], textarea[name]')) {
        const n = inp.getAttribute('name');
        if (!n || n.startsWith('__')) continue;
        if (inp.type === 'radio') { if (inp.checked) payload[n] = inp.value; continue; }
        if (inp.type === 'number') { payload[n] = inp.value === '' ? null : Number(inp.value); continue; }
        if (n === 'visit_date') {
            // A bare date string ("2026-05-22") would otherwise be stored as
            // midnight UTC, blowing away the appointment's time and pushing the
            // calendar block off-screen. Combine the picked date with the
            // existing time so only the day changes.
            const newDate = inp.value;
            if (!newDate) continue;
            const orig = state.visit?.visit_date ? new Date(state.visit.visit_date) : null;
            const hh = String(orig && !isNaN(orig.getTime()) ? orig.getHours()   : 10).padStart(2, '0');
            const mm = String(orig && !isNaN(orig.getTime()) ? orig.getMinutes() :  0).padStart(2, '0');
            movedTo = new Date(`${newDate}T${hh}:${mm}:00`).toISOString();
            continue;
        }
        payload[n] = inp.value || null;
    }
    for (const seg of form.querySelectorAll('.segmented[data-name]')) {
        payload[seg.dataset.name] = seg.dataset.value;
    }

    // VISITS_ONE_DOOR_V1 — ПЕРЕНОС НА ДРУГОЙ ДЕНЬ ИДЁТ ПЕРВЫМ И ЧЕРЕЗ
    // calendar_book. Отдельным полем формы он быть перестал: сменить день —
    // это занять время у врача в другом дне, и если оно занято, сервер
    // отказывает и НАЗЫВАЕТ занятое время. Отказ останавливает всё
    // сохранение — иначе тип визита сохранился бы, а день нет, и оператор
    // увидел бы «Сохранено» на половине правки.
    if (movedTo && movedTo !== state.visit.visit_date) {
        let moved;
        try { moved = await bookVisit({ visit_id: state.visit.id, start: movedTo }); }
        catch (e) { toast((e && e.message) || e, 'fail'); return false; }
        if (!moved) return false;   // передумали записывать поверх занятого
        Object.assign(state.visit, moved.visit || {});
    }

    // LIVE_AUDIT_FIX_V1 — источник направления пишет СЕРВЕР
    // (visit_set_referral_source): через /api/db колонка не пишется и молча
    // выбрасывалась. Шлём только изменённый и только тем, кому он открыт.
    if (Object.prototype.hasOwnProperty.call(payload, 'referral_source_id')) {
        const next = payload.referral_source_id == null || payload.referral_source_id === '' ? null : Number(payload.referral_source_id);
        const prev = state.visit.referral_source_id == null ? null : Number(state.visit.referral_source_id);
        delete payload.referral_source_id;
        if (next !== prev && canSetVisitReferral()) {
            const { error: refErr } = await supabase.rpc('visit_set_referral_source', { visit_id: state.visit.id, referral_source_id: next });
            if (refErr) { toast(tr('Источник направления не сохранён: ') + (refErr.message || refErr), 'fail'); return false; }
            state.visit.referral_source_id = next;
        }
    }
    for (const k of Object.keys(payload)) if (!DETAILS_COLUMNS.includes(k)) delete payload[k];

    if (Object.keys(payload).length === 0) { toast(tr('Визит сохранён.')); return true; }
    const { error } = await supabase.from('visits').update(payload).eq('id', state.visit.id);
    if (error) { toast(tr('Визит не сохранён: ') + (error.message || error), 'fail'); return false; }
    // Mirror what we just saved into local state so subsequent reads (and the
    // banner) reflect it without waiting for the calendar refresh.
    Object.assign(state.visit, payload);
    toast(tr('Визит сохранён.'));
    return true;
}

// Insert a visit_services row, stamping the registrar who added it
// (created_by). Tolerates a database where a column isn't in PostgREST's schema
// cache yet — scheduled_at (migration 020) or created_by (migration 025): if
// the insert is rejected for an unknown column, drop it and retry. Keeps the
// app usable while migrations catch up. Returns { error }.
async function insertVisitServiceRow(row) {
    const uid = currentUser()?.id || null;
    let payload = { ...row };
    if (uid && payload.created_by === undefined) payload.created_by = uid;
    for (let i = 0; i < 4; i++) {
        const res = await supabase.from('visit_services').insert(payload);
        if (!res.error) return res;
        const msg = res.error.message || '';
        const m = /(scheduled_at|created_by)/i.exec(msg);
        if (m && (/does not exist/i.test(msg) || /schema cache/i.test(msg) || /could not find/i.test(msg)) && m[1] in payload) {
            console.warn(`[visit_services] column "${m[1]}" missing — inserting without it. Apply the matching migration.`);
            delete payload[m[1]];
            continue;
        }
        return res;
    }
    return await supabase.from('visit_services').insert(payload);
}

// FINAL_MONEY_FIX_V1 (I1) — строки, за которые пациенту вернули деньги (возврат
// строки или отмена счёта после возврата): сервер знает их по отметке возврата
// (visit_refunded_lines) — окно помечает их __refunded. Ошибка чтения — не
// повод ломать окно: без пометки сервер всё равно не выставит такую строку молча.
export async function loadRefundedFlags(state) {
    if (!state?.visit?.id || !Array.isArray(state.services)) return;
    try {
        const { data: rf, error: rfErr } = await supabase.rpc('visit_refunded_lines', { visit_id: state.visit.id });
        if (rfErr) console.warn('[visit_refunded_lines]', rfErr.message);
        const refunded = new Set(((rf && rf.line_ids) || []).map(Number));
        for (const r of state.services) r.__refunded = !r.invoice_item_id && refunded.has(Number(r.id));
    } catch (e) { console.warn('[visit_refunded_lines]', e && e.message); }
}

// FINAL_MONEY_FIX_V1 (I1) — что окно визита отмечает для счёта само:
// невыставленные строки, кроме возвращённых (их отмечают вручную).
// REFBILL_REVIEW_V1 (проверка ревью) — и не отменённые: сервер отменённую
// строку в счёт не берёт, и одна такая строка роняла весь счёт.
export function defaultInvoiceSelection(services) {
    return new Set((services || []).filter(r => !r.invoice_item_id && !r.__refunded && r.status !== 'cancelled').map(r => r.id));
}

async function loadServices(state) {
    if (!state.visit?.id) return;
    // DISPENSE_ITEM_V1: join clinic_items so dispensed-item lines (clinic_item_id
    // set, service_id null) resolve a real name/unit. Service lines keep services(name).
    const SEL_FULL = '*, services(name), clinic_items(name, unit), users:doctor_id(full_name), creator:created_by(full_name)';
    let { data, error } = await supabase
        .from('visit_services')
        .select(SEL_FULL)
        .eq('visit_id', state.visit.id);
    // created_by may not exist yet (migration 025) — retry without the join.
    if (error && /created_by|creator/i.test(error.message || '')) {
        ({ data, error } = await supabase
            .from('visit_services')
            .select('*, services(name), clinic_items(name, unit), users:doctor_id(full_name)')
            .eq('visit_id', state.visit.id));
    }
    if (error) { console.warn('[visit_services]', error.message); state.services = []; return; }
    state.services = (data || []).map(r => ({
        ...r,
        qty:               r.quantity,
        price:             r.unit_price,
        __service_status:  r.status || 'added',                    // real lifecycle status from the DB
        status:            r.invoice_item_id ? 'billed' : 'pending', // derived billing flag (legacy callers)
        // DISPENSE_ITEM_V1: an item line has clinic_item_id set + service_id null.
        __is_item:         !!r.clinic_item_id,
        __service_name:    r.clinic_item_id
            ? ((r.clinic_items?.name || 'Item') + (r.clinic_items?.unit ? ' (' + r.clinic_items.unit + ')' : ''))
            : (r.services?.name || '—'),
        __doctor_name:     r.users?.full_name || '',
        __created_by_name: formatRegistrar(r.creator?.full_name),
    }));
    await loadRefundedFlags(state);   // FINAL_MONEY_FIX_V1 (I1)
    // VISIT_TIER_ATTENDED_V1 (доводка) — у невыставленной строки сумма «Amount» и
    // итог отмеченного — по цене, которую поставит счёт (ярус касса решает заново
    // в миг счёта; cashier_line_tiers unbilled). Сбой — записанная цена, как прежде.
    if (state.services.some(r => !r.invoice_item_id)) {
        const bills = (await loadLineTiers({ visit_id: state.visit.id })).billByLine;
        for (const r of state.services) {
            const b = !r.invoice_item_id ? bills.get(Number(r.id)) : null;
            if (b) r.price = Number(b.price);
        }
    }
    // LIVE_AUDIT_FIX_V1 — строки, выставленные КОНТРАГЕНТУ (invoices.payer_id),
    // помечаются «Покрывается плательщиком»: это их счёт, а не счёт пациента.
    const itemIds = state.services.map(r => r.invoice_item_id).filter(Boolean);
    if (itemIds.length) {
        const { data: its, error: itErr } = await supabase.from('invoice_items')
            .select('id, invoices ( id, payer_id )').in('id', itemIds);
        if (itErr) { console.warn('[invoice_items payer]', itErr.message); return; }
        const payerItem = new Set((its || []).filter(it => it.invoices && it.invoices.payer_id).map(it => it.id));
        for (const r of state.services) r.__payer_covered = !!(r.invoice_item_id && payerItem.has(r.invoice_item_id));
    }
}

async function loadInvoice(state) {
    if (!state.visit?.id) return;
    // #5 — a visit can legitimately have >1 invoice (the cashier split creates a sibling), and there is no
    // unique constraint. .maybeSingle() 406'd on >1 row → the Invoice tab silently went empty. Take the
    // newest instead of erroring (deleteVisit already treats multiple-invoices-per-visit as possible).
    // REFUND_ANY_V1 — и прочие счета визита: вкладка показывает новейший, а
    // возврат доступен по каждому, по которому есть деньги (otherInvoicesBlock).
    // Ревью B5 — счета одной секунды (created_at до секунды) — по номеру: новейший первым.
    const { data, error } = await supabase.from('invoices').select('*').eq('visit_id', state.visit.id)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(20);
    if (error) { console.warn('[invoices]', error.message); return; }
    state.invoices = data || [];
    state.invoice = state.invoices[0] || null;
}

// All invoice activity for this visit (created / payments / debt / void /
// refund), newest first. Joined to users so we can show the actor's name
// even if a later edit changed it.
async function loadInvoiceLogs(state) {
    if (!state.visit?.id) { state.invoiceLogs = []; return; }
    const { data, error } = await supabase
        .from('invoice_audit_log')
        .select('*, users:actor_user_id(full_name, role)')
        .eq('visit_id', state.visit.id)
        .order('created_at', { ascending: false });
    if (error) {
        // Schema cache often hasn't seen the new table the first time around —
        // surface it explicitly so the user knows to run migration 010.
        if (/relation .* does not exist|invoice_audit_log/i.test(error.message)) {
            console.warn('[invoice_audit_log] table missing — apply migration 010_invoice_audit_log.sql');
        } else {
            console.warn('[invoice_audit_log]', error.message);
        }
        state.invoiceLogs = [];
        return;
    }
    state.invoiceLogs = (data || []).map(r => ({
        ...r,
        // ADMIN_ACT_AS_V1 — снимок «… (от имени: адм. …)» важнее текущего имени.
        __actor_name: actorShownName(r),
        __actor_role: r.users?.role      || r.actor_role || '',
    }));
}

// Thin wrapper around the shared logger so existing call sites in this
// file don't have to be touched — they still pass `state` first, we just
// pluck visit_id out for the shared helper.
async function logInvoiceAction(state, inv, opts) {
    return _logInvoiceAction(inv, { ...opts, visitId: state.visit?.id || null });
}

// ---------------------------------------------------------------------------
// Invoice activity log card — sits at the bottom of the Invoice tab. One row
// per audit entry: action pill, who, when, amount/refund, reason.
// ---------------------------------------------------------------------------
function invoiceLogCard(state) {
    const logs = state.invoiceLogs || [];
    return h('div', { class: 'card', style: { padding: '14px 16px', marginTop: '20px' } },
        h('div', { class: 'row', style: { alignItems: 'center', marginBottom: '10px' } },
            h('h3', { style: { margin: 0, fontSize: '13.5px', fontWeight: 600, color: 'var(--ink-700)' } },
                Icon('Doc', { size: 13 }), ' Invoice activity'),
            h('span', { class: 'grow' }),
            h('span', { class: 'muted', style: { fontSize: '12.5px' } },
                logs.length === 0 ? 'No entries yet.' : `${logs.length} entr${logs.length === 1 ? 'y' : 'ies'}`),
        ),
        logs.length === 0
            ? h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '8px 0' } },
                'Every payment, debt mark, cancel, and refund for this visit will appear here with the user and reason.')
            : h('table', { class: 'tbl', style: { fontSize: '12.5px' } },
                h('thead', null, h('tr', null,
                    h('th', { style: { width: '155px' } }, 'When'),
                    h('th', { style: { width: '90px' } }, 'Action'),
                    h('th', null, 'Who'),
                    h('th', { style: { width: '120px', textAlign: 'right' } }, 'Amount'),
                    h('th', null, 'Detail'),
                )),
                h('tbody', null, ...logs.map(logRow)),
            ),
    );
}

function logRow(l) {
    const stamp = formatDateTime(l.created_at);
    const tag = logActionTag(l.action);
    const amount = Number(l.refund_amount || 0) > 0
        ? h('span', { class: 'num', style: { color: 'var(--crit-700)' } }, '−' + Number(l.refund_amount).toLocaleString('ru-RU') + ' UZS')
        : Number(l.amount || 0) > 0
            ? h('span', { class: 'num', style: { color: 'var(--ok-700)' } }, Number(l.amount).toLocaleString('ru-RU') + ' UZS')
            : h('span', { class: 'muted' }, '—');

    const transition = (l.from_status && l.to_status && l.from_status !== l.to_status)
        ? `${l.from_status} → ${l.to_status}`
        : (l.to_status || '');

    const detail = [];
    if (l.reason) detail.push(l.reason);
    if (l.notes)  detail.push(l.notes);
    if (!detail.length && transition) detail.push(transition);

    return h('tr', null,
        h('td', { class: 'muted', style: { fontSize: '12.5px' } }, stamp),
        h('td', null, tag),
        h('td', null,
            h('div', { style: { fontWeight: 600, fontSize: '12.5px', color: 'var(--ink-800)' } }, l.__actor_name || 'Unknown'),
            l.__actor_role && h('div', { class: 'muted', style: { fontSize: '12.5px' } }, l.__actor_role),
        ),
        h('td', { style: { textAlign: 'right' } }, amount),
        h('td', { style: { fontSize: '12.5px', color: 'var(--ink-700)' } }, detail.join(' · ') || h('span', { class: 'muted' }, '—')),
    );
}

function logActionTag(action) {
    const map = {
        created:  { kind: 'info',  text: 'Created'  },
        paid:     { kind: 'ok',    text: 'Paid'     },
        partial:  { kind: 'warn',  text: 'Partial'  },
        debt:     { kind: 'warn',  text: 'Debt'     },
        void:     { kind: 'crit',  text: 'Cancelled'},
        refunded: { kind: 'crit',  text: 'Refunded' },
        // REFUND_ANY_V1 (ревью B5) — возврат одной услуги (refund_invoice_line):
        // словами экрана («Услуга возвращена»), а не кодом действия.
        refund_line: { kind: 'crit', text: REFUNDED_LINE_MARK },
        // DISCOUNT_CHANGE_PAID_V1 — «Изменить скидку» после оплаты: словами экрана, а не кодом.
        discount_change: { kind: 'warn', text: 'Изменение скидки' },
        // RELEASE_SELECT_V1 — кассир отпустил услуги в работу до полной оплаты (какие — в «Detail»).
        release_unpaid: { kind: 'warn', text: tr('Отпущено в работу до оплаты') },
        // PAYER_BILLS_V1 — страховая перечислила деньги / отметку сняли (rpc/payer-bills.js).
        payer_paid: { kind: 'ok', text: tr('Оплачено плательщиком') },
        payer_unpaid: { kind: 'warn', text: tr('Снята отметка об оплате') },
    };
    const m = map[action] || { kind: 'muted', text: action };
    return h('span', { class: 'tag tag-' + m.kind }, m.text);
}
export const __test_logActionTag = logActionTag;   // DISCOUNT_CHANGE_PAID_V1 — подпись действия журнала счёта

function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    // Date and time joined with a plain space (no locale comma between them).
    const datePart = d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' });
    const timePart = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    return `${datePart} ${timePart}`;
}

// Registrar display: "Surname F.M." — surname shown in full, every other name
// part reduced to an initial. full_name is stored as "<last> <first> <middle>"
// (migration 026), so the first token is the surname.
function formatRegistrar(fullName) {
    const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '';
    const surname = parts[0];
    const initials = parts.slice(1).map(p => p[0].toUpperCase() + '.').join(' ');
    return initials ? `${surname} ${initials}` : surname;
}

// Pending recommendations for this visit's patient — created by a doctor in
// a previous consultation (lab orders, referrals, follow-up procedures).
async function loadRecommendations(state) {
    const pid = state.visit?.patient_id || state.patient?.id;
    if (!pid) { state.recommendations = []; return; }
    const { data, error } = await supabase
        .from('recommended_services')
        .select('*, services(name, price, duration_minutes), users:recommended_by(full_name, specialty)')
        .eq('patient_id', pid)
        .eq('status', 'pending')
        .order('created_at', { ascending: false });
    if (error) { console.warn('[recommendations]', error.message); state.recommendations = []; return; }
    state.recommendations = (data || []).map(r => ({
        ...r,
        __service_name:     r.services?.name || r.service_name || '—',
        __service_price:    r.services?.price,
        __service_duration: r.services?.duration_minutes,
        __doctor_name:      r.users?.full_name || r.recommended_by_name || '(unknown)',
        __doctor_spec:      r.users?.specialty || '',
    }));
}

// (addService was replaced by addServiceFromPicker — uses the 4-column
// service-picker-modal instead of a prompt())

async function removeService(id, state, onReload) {
    if (!confirm(tr('Remove this service from the visit?'))) return;   // V3120_FIX — confirm мимо h()
    // Snapshot the row before deleting so the log has a real name.
    const svc = (state.services || []).find(s => s.id === id);
    const { error } = await supabase.from('visit_services').delete().eq('id', id);
    if (error) { toast(error.message, 'fail'); return; }
    await logPatientActivity({
        patientId:   state.visit?.patient_id || state.patient?.id,
        visitId:     state.visit?.id,
        entityType:  'service',
        entityId:    svc?.service_id || null,
        entityLabel: svc?.__service_name || '(service)',
        action:      'deleted',
        summary:     `Removed "${svc?.__service_name || '(service)'}" from the visit`,
    });
    toast('Removed.');
    onReload();
}
