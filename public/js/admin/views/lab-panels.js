// LAB_PANELS_EDITOR_V1 — the panel editor with NO page chrome of its own.
//
// LAB_PANELS_BY_SECTION_V1 (2026-08-31): its ONLY entry point is now
// Лаборатория → «Панели» (views/laboratory.js). The Settings screen that used
// to wrap it (views/lab-settings.js, Настройки → «Лаборатория и диагностика»)
// is retired — owner: «remove the laboratory and the panels settings from the
// settings, leave only in the lab section with switch» — and the gate is
// lab-section access itself (permissions.js canEditLabPanels), so a laborant
// reaches this editor with zero settings-side configuration.
//
// History: lifted out of lab-settings.js on 2026-08-24 (docs/plans/
// 2026-08-24-lab-panels-and-roles.md, Task 1) so a lab technician could edit
// panels without being handed the whole Settings hub — staff accounts, price
// lists, licence, danger zone. A second copy of this editor would have been
// two copies of a delete-then-insert save, i.e. two chances to lose a
// clinic's reference ranges — which is why the Settings entry was removed
// around the ONE implementation rather than forked from it.
//
// The caller owns the page head; this module owns everything below it.
//
// ── inherited from lab-settings.js, unchanged ──────────────────────────────
// LAB_SETTINGS_V1 — clinic management of lab/diagnostic PANELS + their INDICATORS
// (reference ranges, M/F overrides, grouping). The clinic builds its own panels in
// lab_panels + lab_panel_analytes — Local has no medcore gateway, so there is no
// shared catalogue to import from and the catalogue modals were removed. A panel
// links to one orderable clinic service; the lab result-entry screen resolves
// visit_service → service → panel.
//
// LAB_TEMPLATES_V1 — panels can also be imported from a seeded local catalogue of
// 1002 laboratory studies (migrations 050/051). Importing COPIES the template in;
// reference ranges are never shipped and are always the clinic's own.
import { h, Icon, toast, clear } from '../ui.js';
import { tr, trf } from '../i18n.js';   // I18N_COVERAGE_V1 — перевод СНАЧАЛА, подстановка ПОТОМ
import { supabase } from '../../supabase.js';
import { currentClinicId } from '../tenant-tables.js';
import { isLabService, deptKindMap, typeNameMap } from './lab-service.js';   // LAB_SERVICE_ROUTING_V1 — one shared definition of 'lab service'
import { matrixEditor, editorMatrix, matrixPayload } from './lab-matrix-editor.js';   // LAB_MATRIX_PANEL_V1 — конструктор таблицы
import { MATRIX_KIND, normalizeMatrix } from '../../shared/lab-matrix.js';   // LAB_MATRIX_PANEL_V1
import { codeChoices, TYPE_OWN, namedModel } from './lab-device-codes.js?v=codes3';   // LIS_MINDRAY_CODES_V1 — присланные коды, типовые, свой код · LIS_REAL_ANALYZERS_V1 — «12 · GLU»; namedModel — ревью R5, п. 5
import { planPrefill, unitClash } from './lab-prefill.js?v=prefill1';   // LIS_PANEL_PREFILL_V1 — «Заполнить из анализатора»

const MODALITY_RU = { lab: 'Лаборатория', diagnostic: 'Диагностика' };

// Bump this whenever this screen changes. If the marker does not match what
// you expect, the browser is running older JavaScript — reload the page fully
// (F5), because switching hash routes does not re-fetch modules.
// LAB_HEAD_ONE_V1: the marker is NOT screen text (users are not its audience);
// it rides as data-lab-build on the Лаборатория page head in BOTH modes —
// read it in the element inspector, or from the console:
//   document.querySelector('.page-head').dataset.labBuild
// v6 = the editor moved out of lab-settings.js into this module.
// v7 = the Settings entry removed; panels edited from Лаборатория by every
//      lab-section role (LAB_PANELS_BY_SECTION_V1).
// v8 = one shared page head for queue+panels; marker moved off-screen into
//      the data-attribute above; queue filter chips translate label-then-count.
export const LAB_BUILD = 'lab-v25';   // v25 — «Заполнить из анализатора»: поле, единица и норма из присланного, «Подтвердить все»; разные единицы панели и прибора видны (LIS_PANEL_PREFILL_V1) · v24 — панель сохраняется и удаляется одним вызовом сервера, кнопки гаснут на всё время записи (LAB_PANEL_DEDUP_V1) · v23 — первый адрес строки без адреса сохранению не мешает (LIS_REAL_ANALYZERS_V1, ревью R7) · v22 — эпоха кодов прибора: подтверждение до смены адреса BS-200 — «подтвердите заново», окно, открытое до смены, не сохраняет (LIS_REAL_ANALYZERS_V1, ревью R6) · v21 — подтверждение без отметки прибора сохраняется «ни для какого», модель и по имени прибора (LIS_REAL_ANALYZERS_V1, ревью R5) · v20 — подтверждение помнит прибор: «подтверждено для другого прибора — подтвердите заново» (LIS_REAL_ANALYZERS_V1, ревью R4) · v19 — смена BS-200 у панели снимает подтверждения (LIS_REAL_ANALYZERS_V1, ревью R3) · LIS_MINDRAY_CODES_V1 — «Поле анализатора»: присланные коды, типовые, свой код; v14 — правки ревью 2026-09-28; v15 — в «Анализатор» только добавленные (LIS_ANALYZER_LIST_V1); v16 — правки ревью 2026-09-29 (LIS_ANALYZER_LIST_V1); v17 — одно поле прибора под двумя именами (LIS_DISCOVERY_FIX_V1); v18 — «12 · GLU», подсказка «коды появятся», типовые BC-780 по соседним моделям (LIS_REAL_ANALYZERS_V1)

// LIS_REAL_ANALYZERS_V1 — у модели нет типового списка (BS-200, A1000), а прибор ещё ничего не присылал.
const NO_DEVICE_CODES_HINT = 'Коды появятся, когда анализатор пришлёт первую пробу; номер теста — как в настройках тестов прибора. Пока код можно вписать руками.';
// LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — строка подтверждена для другого прибора (или до обновления), а у прибора панели номер теста свой у каждого прибора.
const STALE_CONFIRM_HINT = 'подтверждено для другого прибора — подтвердите заново';
// LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — прибор панели сменился, а его модель экрану неизвестна (не загрузились модели или модель не опознана).
const RECONFIRM_UNKNOWN = 'Анализатор панели сменился, а модель прибора неизвестна — подтверждения полей анализатора сняты, подтвердите каждое заново.';
// LIS_REAL_ANALYZERS_V1 (ревью R6, п. 1) — адрес, порт или эпоха кодов прибора панели сменились, пока окно было открыто.
const ADDRESS_CHANGED = 'Адрес анализатора изменился, пока окно было открыто — обновите страницу и подтвердите номера тестов заново';
// LIS_PANEL_PREFILL_V1 (2026-12-22) — «Заполнить из анализатора»: подставить в
// строки панели поле, единицу и норму из того, что прибор уже присылал.
// Решения владельца: применяется только после «Подтвердить все» (D4 остаётся);
// норма клиники главнее. Правила — lab-prefill.js.
const PREFILL_OFFER = 'Анализатор уже присылал результаты. Можно заполнить строк: {n} — поле анализатора, а где пусто — единицу и норму.';
const PREFILL_PENDING = 'Заполнено из анализатора строк: {n}. Проверьте выделенное курсивом и нажмите «Подтвердить все».';
const PREFILL_SAVE_BLOCK = 'Проверьте строки, заполненные из анализатора: {list} — нажмите «Подтвердить все» или «Отменить заполнение».';
const UNIT_CLASH_TITLE = 'Единица панели и единица прибора разные. Easy-Med берёт из прибора только число — сделайте единицы одинаковыми в панели или на приборе.';
// Заполненное из анализатора и ещё не подтверждённое — тем же видом, что «предложено».
const PREFILL_LOOK = { opacity: '0.65', fontStyle: 'italic' };
/** У строки есть заполненное из анализатора, которое человек ещё не подтвердил. */
const hasPre = (r) => !!(r && r._pre && Object.keys(r._pre).length);
/** Человек сам поправил поле — это поле подтверждено. */
function dropPre(r, key) {
    if (!r || !r._pre) return;
    delete r._pre[key];
    if (!Object.keys(r._pre).length) delete r._pre;
}

// LIS_DISCOVERY_FIX_V1 (экран) — какое ПОЛЕ ПРИБОРА стоит за кодом строки
// бланка. Прибор называет поле двумя именами сразу — «6690-2^WBC^LN», — и приём
// сверяет код строки с любым из них (server/lis/match.js). Пары код/имя — то,
// что прибор действительно присылал (lis_device_codes): код и имя пары ведут к
// одному ключу, а пары с общим кодом или именем — одно поле (прошивка сменила
// код; прибор слал и через переадресатор — «WBC^^99MRC»). Код вне пар — сам
// себе поле. Без регистра и пробелов, как на приёме.
function deviceFieldKeys(sent) {
    const K = (s) => String(s == null ? '' : s).trim().toUpperCase();
    const up = new Map();   // ключ → ключ, к которому его присоединили; у главного ключа поля записи нет
    const root = (k) => { while (up.has(k)) k = up.get(k); return k; };
    for (const c of sent || []) {
        const a = K(c && c.code), b = K(c && c.name);
        if (!a || !b) continue;
        const ra = root(a), rb = root(b);
        if (ra !== rb) up.set(ra, rb);
    }
    return (code) => root(K(code));
}

// LAB_PANEL_DEDUP_V1 — одна запись панели за раз на всей странице.
//
// Флаг — на модуль, а не на редактор: экран «Панели», открытый заново, пока
// сохранение ещё идёт (ушли в другой раздел и вернулись), — новый редактор, и
// свой флаг у него был бы пустым. Кнопки «Сохранить панель» и «Удалить»
// каждой перерисовки запоминаются и гаснут/загораются вместе с флагом.
// Повторный вызов во время записи не пишет ничего (и говорит об этом) — даже
// если до обработчика дошёл клик, который браузер обычно глотает у неактивной
// кнопки. Сервер (lab_panel_save) и сам оставляет одну копию при любом числе
// сохранений; это — чтобы их не было.
let panelWriteBusy = false;
const panelWriteButtons = new Set();
function syncPanelWriteButtons() {
    for (const b of panelWriteButtons) {
        if (b.isConnected === false) { panelWriteButtons.delete(b); continue; }   // перерисованная кнопка
        b.disabled = panelWriteBusy;
    }
}
function panelWriteButton(btn) {
    btn.disabled = panelWriteBusy;
    panelWriteButtons.add(btn);
    return btn;
}
async function panelWrite(fn) {
    if (panelWriteBusy) { toast('Панель ещё сохраняется — подождите.', 'warn'); return; }
    panelWriteBusy = true;
    syncPanelWriteButtons();
    try { await fn(); } finally { panelWriteBusy = false; syncPanelWriteButtons(); }
}

// Mounts the editor into `container` and resolves once the first load has
// painted — the caller can await it and know the screen is settled.
export async function mountLabPanels(container) {
    clear(container);
    const state = { panels: [], services: [], selected: null, rows: [], panelQuery: '', loadError: null, loading: true, deptKindById: {}, typeNameById: {},
        // LIS_INGEST_V1 — приборы клиники и каналы их профилей: из них строится
        // колонка «Поле анализатора».
        devices: [], profiles: [],
        // LIS_MINDRAY_CODES_V1 — коды, которые прибор действительно присылал, по id прибора.
        deviceCodes: {},
        // LIS_PANEL_PREFILL_V1 — «Отменить заполнение»: панель:прибор, которым предложение больше не показывать (до перезагрузки экрана).
        prefillDismissed: {} };
    const cid = currentClinicId();

    const listEl   = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    // A11Y — the box carries no visible label, so without aria-label a screen
    // reader announces it as an unnamed text field. spellcheck off: panel names
    // are clinical shorthand and every one of them would be underlined red.
    const panelSearch = h('input', {
        type: 'search', name: 'lab-panel-search', 'aria-label': 'Поиск панели', spellcheck: 'false',
        placeholder: 'Поиск панели…', style: { width: '100%' },
        oninput: (e) => { state.panelQuery = e.target.value; paintList(); },
    });
    // minWidth 0 — this is a grid child holding a wide analyte table; without it
    // the track refuses to shrink below the table's intrinsic width and the whole
    // page scrolls sideways instead of the table inside its own scroller.
    const editorEl = h('div', { class: 'card', style: { minHeight: '320px', minWidth: '0' } });

    // LAB_COMPACT_V1 — владелец: «the panels grid and spacing and location of
    // the objects». Список панелей — карточка с шапкой: имя раздела и два тихих
    // действия справа; главное действие «Из каталога» — одной кнопкой во всю
    // ширину над поиском; поиск — системное поле. Редактор — рядом, зазор 12 px.
    container.appendChild(h('div', { class: 'lp-grid' },
        h('div', { class: 'card lp-list', style: { position: 'sticky', top: '88px' } },
            h('div', { class: 'card-header' },
                h('h3', null, Icon('Layers', { size: 15 }), ' ', 'Панели'),
                h('div', { class: 'dash-card-acts' },
                    h('button', { class: 'btn btn-ghost btn-sm dash-act', type: 'button', title: 'Создать пустую панель вручную', onclick: () => newBlankPanel() },
                        Icon('Plus', { size: 13 }), ' Пустая'),
                    h('button', {
                        class: 'btn btn-ghost btn-sm dash-act btn-icon',
                        type: 'button',
                        title: 'Создать копию выбранной панели',
                        'aria-label': 'Создать копию выбранной панели',
                        onclick: () => duplicatePanel(),
                    }, Icon('Repeat', { size: 13 })))),
            h('div', { class: 'lp-list-body' },
                h('button', { class: 'btn btn-primary btn-sm', type: 'button', style: { width: '100%', marginBottom: '8px' }, onclick: () => openCatalog() },
                    Icon('Layers', { size: 13 }), ' Из каталога'),
                h('div', { class: 'field' }, panelSearch),
                listEl)),
        editorEl,
    ));


    async function reload() {
        // Do NOT bail on a missing clinic id. This build is single-clinic and the
        // API ignores company_id filters entirely (TENANCY_NOOP_V1), so the id is
        // decoration here — returning early only guaranteed an empty screen. It
        // used to, and the notice it left behind was erased by the next paintList(),
        // which is why this looked like "the clinic has no services" for a week.
        state.loadError = null;
        if (!cid) {
            state.loadError = 'нет привязки к клинике (window.CLINIC пуст)';
            console.warn('[lab-settings] currentClinicId() is null; loading without a tenant filter');
        }
        // Errors are CAPTURED, not discarded. Destructuring only `data` turned any
        // failure into an empty service picker with nothing on screen to say why —
        // the screen looked like a clinic with no services rather than a broken read.
        const [panelsRes, servicesRes, deptsRes, typesRes, devicesRes, profilesRes] = await Promise.all([
            supabase.from('lab_panels').select('*').eq('company_id', cid).order('modality').order('name'),
            // LAB_SERVICE_LINK_V1 — `type` and `is_lab` come along so the picker can
            // offer lab services first. Migration 048 keeps the two in step, so in
            // practice either would do; reading both keeps this honest for any row
            // written before it ran.
            // LAB_SERVICE_ROUTING_V1 — department_id and type_id come along because a
            // service can be lab work by its department or by its catalogue type, not
            // only by the routing enum. The two lookup tables are tiny and load once.
            supabase.from('services').select('id, name, type, is_lab, department_id, type_id').eq('company_id', cid).eq('active', true).order('name'),
            supabase.from('departments').select('id, name, kind').limit(200),
            supabase.from('service_types').select('id, name').limit(200),
            // LIS_INGEST_V1 — приборы клиники и каналы их профилей. Отказ здесь
            // не фатален: колонка «Поле анализатора» просто не появится, а
            // панель по-прежнему заполняется руками.
            // LIS_REAL_ANALYZERS_V1 (ревью R5, п. 5) — и как прибор назвал себя (MSH-3/4): модель BS-200 узнаётся и по имени.
            // Ревью R6, п. 1 — адрес, порт и эпоха кодов прибора: подтверждение несёт эпоху, сохранение сверяет адрес.
            supabase.from('lab_devices').select('id, name, profile, enabled, added, sending_app, sending_facility, host, port, code_epoch').order('name'),
            supabase.rpc('lis_profiles', {}),
        ]);
        if (panelsRes.error)   state.loadError = trf('панели: {msg}', { msg: panelsRes.error.message || panelsRes.error });
        if (servicesRes.error) state.loadError = (state.loadError ? state.loadError + ' · ' : '') + trf('услуги: {msg}', { msg: servicesRes.error.message || servicesRes.error });
        if (state.loadError) toast(trf('Не удалось загрузить: {msg}', { msg: state.loadError }), 'fail');
        // LAB_PANEL_DEDUP_V1 (ревью M1, мигр. 272) — списанная «Удалить» панель главного здания
        // с филиалами (retired_at) для экрана удалена: в списке её нет.
        state.panels = (panelsRes.data || []).filter((p) => !p.retired_at);
        state.services = servicesRes.data || [];
        // Lookups for the lab-service rule. A failure here is not fatal — it only
        // means the department/type branches cannot fire, so a service still counts
        // via its routing enum. Not worth blocking the screen for.
        state.deptKindById = deptKindMap(deptsRes && deptsRes.data);
        state.typeNameById = typeNameMap(typesRes && typesRes.data);
        state.devices = (devicesRes && devicesRes.data) || [];       // LIS_INGEST_V1
        state.profiles = (profilesRes && profilesRes.data) || [];
        state.deviceCodes = {};   // LIS_MINDRAY_CODES_V1 — после сохранения перечитать: прибор мог прислать новое
        state.loading = false;   // read finished — from here an empty list really does mean «панелей нет»
        paintList();
        if (state.selected) { const again = state.panels.find(p => p.id === state.selected.id); selectPanel(again || null); }
        else if (state.panels.length) selectPanel(state.panels[0]);
        else paintEditor();
    }

    function paintList() {
        clear(listEl);
        // Loading, empty and «nothing found» are three different answers; before
        // this the first two looked identical and the screen quietly claimed the
        // clinic had no panels while the read was still in flight.
        if (state.loading) { listEl.appendChild(h('div', { class: 'muted', style: { padding: '24px 12px', fontSize: '12.5px' } }, 'Загрузка…')); return; }
        const _q = (state.panelQuery || '').trim().toLowerCase();
        const _shown = _q ? state.panels.filter(p => (p.name || '').toLowerCase().includes(_q)) : state.panels;
        if (!_shown.length) { listEl.appendChild(h('div', { class: 'empty', style: { padding: '24px 12px', fontSize: '12.5px' } }, _q ? 'Ничего не найдено.' : 'Панелей пока нет — выберите «Из каталога» или «Пустая».')); return; }
        const byMod = { lab: [], diagnostic: [] };
        for (const p of _shown) (byMod[p.modality] || byMod.lab).push(p);
        for (const mod of ['lab', 'diagnostic']) {
            if (!byMod[mod].length) continue;
            listEl.appendChild(h('div', { style: { fontSize: '12.5px', textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--ink-400)', fontWeight: 700, padding: '8px 6px 2px' } }, MODALITY_RU[mod]));
            for (const p of byMod[mod]) {
                const on = state.selected && state.selected.id === p.id;
                listEl.appendChild(h('button', {
                    class: 'nav-item' + (on ? ' active' : ''),
                    style: { width: '100%', textAlign: 'left' },
                    onclick: () => selectPanel(p),
                },
                    h('span', { class: 'nav-icon' }, Icon(mod === 'lab' ? 'Flask' : 'Activity', { size: 14 })),
                    h('span', { style: { flex: 1, minWidth: '0', overflowWrap: 'anywhere' } }, p.name),
                    !p.active ? h('span', { class: 'tag', style: { fontSize: '12.5px' } }, 'выкл') : null));
            }
        }
    }

    // LIS_MINDRAY_CODES_V1 — коды, которые прибор действительно присылал.
    // Отказ не фатален: остаются типовой список и свой код.
    async function loadDeviceCodes(deviceId) {
        const id = Number(deviceId);
        if (!id || state.deviceCodes[id]) return;
        state.deviceCodes[id] = [];   // не спрашивать дважды, пока ждём ответ
        const { data, error } = await supabase.rpc('lis_device_codes', { device_id: id });
        if (error) { console.warn('[lab-panels] lis_device_codes:', error.message || error); return; }
        state.deviceCodes[id] = Array.isArray(data) ? data : [];
        if (state.selected && Number(state.selected.device_id) === id) paintEditor();
    }

    // LAB_PANEL_RACE_V1 — показатели применяются, только если панель за время
    // запроса не сменилась.
    //
    // Здесь была потеря данных, а не косметика. selectPanel асинхронная:
    // state.selected ставился сразу, а state.rows — ПОСЛЕ ответа базы. Клик по
    // панели А, затем быстрый клик по Б — и если ответ А приходил вторым, в
    // редакторе оказывались показатели А при выбранной панели Б. Сохранение
    // (delete-then-insert по panel_id) стирало показатели Б и записывало на их
    // место показатели А: панель теряла свои нормы, а другая — дублировалась.
    // Именно так «Антимюллеров гормон» исчез из справочника, а в его панели
    // оказался лютеинизирующий гормон.
    let panelToken = 0;
    async function selectPanel(p) {
        const token = ++panelToken;
        // LIS_MINDRAY_CODES_V1 (ревью R3) — КОПИЯ строки списка: поля шапки
        // редактора пишут в выбранную панель сразу (paintEditor), и без копии
        // несохранённое имя появлялось бы в списке слева и переживало бы уход
        // на другую панель — показатели-то перечитываются из базы.
        state.selected = p ? { ...p } : p;
        state.reconfirmModel = null;   // LIS_REAL_ANALYZERS_V1 (ревью R3, п. 2) — сказ о снятых подтверждениях — только у своей панели
        state.reconfirmUnknown = false;   // ревью R4, п. A
        paintList();
        if (!p) { state.rows = []; paintEditor(); return; }
        if (p.id) {
            const { data } = await supabase.from('lab_panel_analytes').select('*').eq('panel_id', p.id).order('sort_order');
            if (token !== panelToken) return;   // выбрали другую панель — ответ уже не наш
            state.rows = (data || []).map(r => ({ ...r }));
        } else { state.rows = []; }
        if (token !== panelToken) return;
        state.rowsPanelId = p.id || null;       // чьи показатели сейчас в редакторе
        paintEditor();
        loadDeviceCodes(p.device_id);           // LIS_MINDRAY_CODES_V1 — перерисует, когда придёт ответ
    }

    function newBlankPanel() {
        state.rowsPanelId = null;
        selectPanel({ id: null, company_id: cid, name: 'Новая панель', modality: 'lab', has_narrative: false, service_id: null, active: true });
    }

    // Copy the selected panel and its indicators into an unsaved new one — the
    // fastest route to a second, similar panel now that there is no shared
    // catalogue to import from. service_id is deliberately cleared: two panels
    // must not claim the same service, or result entry cannot tell which to render.
    // ── LAB_TEMPLATES_V1 — browse the seeded catalogue and import ──────────────
    // Reads lab_panel_templates / lab_panel_template_analytes (migrations 050/051),
    // which are read-only reference content. Importing COPIES the template into
    // lab_panels + lab_panel_analytes, which the clinic then owns and edits — the
    // template is never linked to, so later catalogue changes cannot rewrite a
    // clinic's panel, and the clinic's edits cannot corrupt the catalogue.
    async function openCatalog() {
        const overlay = h('div', { class: 'modal', style: { zIndex: '140' } });
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = (e) => { if (e.key === 'Escape') close(); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        document.addEventListener('keydown', onKey);

        const listBox = h('div', { style: { marginTop: '10px', maxHeight: '52vh', overflowY: 'auto', border: '1px solid var(--ink-100)', borderRadius: '10px' } });
        const countEl = h('span', { class: 'muted', style: { fontSize: '12.5px' } }, '');
        const searchInp = h('input', { placeholder: 'Поиск: название анализа…', style: { width: '100%' } });
        const catSel = h('select', { style: { width: '100%' } }, h('option', { value: '' }, 'Все разделы'));

        let cats = [];
        try {
            const { data } = await supabase.from('lab_panel_templates').select('category').eq('active', true).limit(2000);
            cats = [...new Set((data || []).map(r => r.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
        } catch (e) { /* falls back to "Все разделы" only */ }
        for (const c of cats) catSel.appendChild(h('option', { value: c }, c));

        let timer = null;
        async function run() {
            clear(listBox);
            listBox.appendChild(h('div', { class: 'muted', style: { padding: '14px' } }, 'Загрузка…'));
            const q = searchInp.value.trim();
            let req = supabase.from('lab_panel_templates')
                .select('id, code, name, category, specimen, description, preparation')
                .eq('active', true);
            if (catSel.value) req = req.eq('category', catSel.value);
            if (q) req = req.ilike('name', '%' + q + '%');
            const { data, error } = await req.order('name').limit(300);
            clear(listBox);
            if (error) {
                listBox.appendChild(h('div', { style: { padding: '14px', color: 'var(--crit-700)' } }, trf('Каталог недоступен: {msg}', { msg: error.message || error })));
                countEl.textContent = '';
                return;
            }
            const rows = data || [];
            countEl.textContent = rows.length ? trf('найдено: {n}', { n: String(rows.length) + (rows.length === 300 ? '+' : '') }) : '';
            if (!rows.length) {
                listBox.appendChild(h('div', { class: 'muted', style: { padding: '18px', textAlign: 'center', fontSize: '12.5px' } }, 'Ничего не найдено — измените запрос или раздел.'));
                return;
            }
            for (const t of rows) {
                listBox.appendChild(h('button', {
                    class: 'nav-item',
                    style: { width: '100%', textAlign: 'left', alignItems: 'flex-start', padding: '9px 10px' },
                    title: t.description || '',
                    onclick: () => importTemplate(t, close),
                },
                    h('span', { class: 'nav-icon', style: { marginTop: '2px' } }, Icon('Flask', { size: 14 })),
                    h('span', { style: { flex: 1, minWidth: 0 } },
                        h('div', { style: { fontWeight: 600, fontSize: '12.5px', lineHeight: '1.35' } }, t.name),
                        h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px' } },
                            [t.category, t.specimen].filter(Boolean).join(' · '))),
                    Icon('Plus', { size: 14 })));
            }
        }
        searchInp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
        catSel.addEventListener('change', run);

        overlay.appendChild(h('div', { class: 'modal-card', style: { width: '640px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('div', null,
                    h('h2', null, Icon('Layers', { size: 16 }), ' Каталог исследований'),
                    h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px' } },
                        'Выберите анализ — панель со всеми показателями скопируется в вашу клинику. Референсные значения заполняете вы.')),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 220px', gap: '10px' } },
                    h('div', { class: 'field' }, h('label', null, 'Поиск'), searchInp),
                    h('div', { class: 'field' }, h('label', null, 'Раздел'), catSel)),
                h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, countEl),
                listBox)));
        document.body.appendChild(overlay);
        setTimeout(() => searchInp.focus(), 30);
        run();
    }

    // Copy a catalogue template into this clinic as an editable panel.
    async function importTemplate(t, close) {
        try {
            const { data: analytes, error: aErr } = await supabase.from('lab_panel_template_analytes')
                .select('*').eq('template_id', t.id).order('sort_order');
            if (aErr) throw aErr;

            // A single-analyte test (most of the catalogue) still gets one parameter,
            // named after the test itself, so the result form is never empty.
            const rows = (analytes && analytes.length ? analytes : [{ name: t.name, unit: '', value_type: 'numeric', decimals: 2, group_label: null }])
                .map((a, i) => ({
                    id: null, code: a.code || null, name: a.name, unit: a.unit || '',
                    value_type: a.value_type || 'numeric', value_options: a.value_options || '',
                    decimals: a.decimals == null ? 2 : a.decimals,
                    ref_low: null, ref_high: null, ref_text: '',
                    ref_low_m: null, ref_high_m: null, ref_low_f: null, ref_high_f: null,
                    group_label: a.group_label || '', sort_order: i, ref_ranges: [],
                }));

            state.selected = {
                id: null, company_id: cid, name: t.name, code: t.code || null,
                modality: 'lab', has_narrative: false, service_id: null, active: true,
            };
            state.rows = rows;
            if (typeof close === 'function') close();
            paintList();
            paintEditor();
            toast(trf('«{name}» — {n} показ. Привяжите услугу и сохраните.', { name: t.name.slice(0, 40) + (t.name.length > 40 ? '…' : ''), n: rows.length }));
        } catch (e) {
            toast(trf('Не удалось загрузить шаблон: {msg}', { msg: e.message || e }), 'fail');
        }
    }

    function duplicatePanel() {
        const p = state.selected;
        if (!p || !p.id) { toast('Сначала выберите панель для копирования', 'warn'); return; }
        // i18n-exempt: «(копия)» уходит в ИМЯ новой панели — хранимые данные, как записи сервера, а не текст экрана
        state.selected = { ...p, id: null, core_panel_id: null, service_id: null, name: p.name + ' (копия)' };
        state.rows = state.rows.map(r => ({ ...r, id: null, panel_id: null }));
        paintList();
        paintEditor();
        toast('Копия создана — проверьте и сохраните');
    }

    function paintEditor() {
        clear(editorEl);
        if (state.loading) { editorEl.appendChild(h('div', { class: 'empty', style: { padding: '54px 20px', textAlign: 'center' } }, 'Загрузка…')); return; }
        const p = state.selected;
        // The «Привязанная услуга» picker lives inside a SELECTED panel — until one
        // is picked there is no dropdown on screen at all, which reads as "the lab
        // services aren't showing" rather than "nothing is selected yet". So the
        // empty pane carries the way forward instead of only describing it.
        if (!p) {
            editorEl.appendChild(h('div', { class: 'empty', style: { padding: '54px 20px', textAlign: 'center' } },
                h('div', { style: { marginBottom: '6px' } }, Icon('Flask', { size: 26 })),
                h('div', { style: { fontWeight: 600, marginBottom: '4px' } },
                    state.panels.length ? 'Выберите панель слева' : 'Панелей пока нет'),
                h('div', { class: 'muted', style: { fontSize: '12.5px', maxWidth: '440px', margin: '0 auto 14px' } },
                    'Панель — это список показателей одного исследования. Создайте её и привяжите к лабораторной услуге: тогда заказ этой услуги попадёт в «Лабораторию» с готовыми полями для результатов.'),
                h('button', { class: 'btn btn-primary', type: 'button', onclick: () => newBlankPanel() },
                    Icon('Plus', { size: 14 }), ' Новая панель')));
            return;
        }

        // LIS_INGEST_V1 — какой прибор кормит эту панель. «— нет —» законно:
        // панель, которую заполняют руками, анализатора не имеет.
        state.devSelValue = String(p.device_id || '');
        // LIS_ANALYZER_LIST_V1 — только добавленные приборы (находка ждёт
        // «Добавить» на экране «Анализаторы») плюс уже привязанный. Ревью M1:
        // список — одной переменной: по нему же выбирается подсказка ниже.
        const devChoices = state.devices.filter(d => d.added == null || Number(d.added) === 1 || Number(p.device_id) === d.id);
        const devSel = h('select', { style: { width: '100%' }, onchange: (e) => { state.devSelValue = e.target.value; paintEditor(); } },
            h('option', { value: '', selected: !p.device_id }, '— нет —'),
            ...devChoices.map(d => h('option', { value: String(d.id), selected: Number(p.device_id) === d.id },
                (d.enabled ? d.name : trf('{name} (выключен)', { name: d.name })))));
        // Смена прибора перерисовывает таблицу: у другого прибора другие каналы,
        // и прежние подсказки к ним не относятся.
        // LIS_REAL_ANALYZERS_V1 (ревью R3, п. 2) — у BS-200 номер теста свой у
        // каждого прибора: панель перепривязали с BS-200 или на BS-200 —
        // подтверждения полей анализатора сняты, и сохранить панель можно,
        // только подтвердив каждое заново.
        // Ревью R4, п. A — и когда модель прибора экрану неизвестна (модели не
        // загрузились, модель не опознана): вдруг это BS-200. Защита — в базе:
        // подтверждение помнит прибор, для которого дано (мигр. 233), и приём
        // применяет только данные для прибора панели; сброс здесь говорит
        // человеку, что подтверждать.
        devSel.onchange = () => {
            const was = p.device_id;
            // LIS_PANEL_PREFILL_V1 — заполненное из прежнего прибора к новому не относится.
            if (Number(was || 0) !== Number(devSel.value || 0) && state.rows.some(hasPre)) undoPrefill({ dismiss: false });
            p.device_id = Number(devSel.value) || null;
            if (Number(was || 0) !== Number(p.device_id || 0)) {
                const sides = [was, p.device_id].filter(Boolean);
                const pr = sides.map(perInstrumentModel).find(Boolean) || null;   // ревью R5, п. 5 — и по имени прибора
                const unknown = sides.some(id => !deviceProfile(id));
                if (pr || unknown) {
                    for (const r of state.rows) if ((r.device_code || '').trim()) setConfirmed(r, false);
                    state.reconfirmModel = pr ? pr.model : null;
                    state.reconfirmUnknown = !pr;
                }
            }
            suggestMapping(p.device_id); paintEditor(); loadDeviceCodes(p.device_id);
        };

        // LIS_MINDRAY_CODES_V1 (ревью R3) — поля шапки пишут в панель p СРАЗУ.
        // Редактор перерисовывается целиком — пришли коды прибора, добавлена
        // строка, «Нормы по полу», смена типа строки, — а набранное здесь
        // читалось только при сохранении: перерисовка строила шапку из прежних
        // значений, и введённое имя молча пропадало. Сохранение читает поля,
        // как и раньше; теперь они просто всегда совпадают с p.
        const nameInp = h('input', { value: p.name || '', style: { width: '100%' }, oninput: (e) => { p.name = e.target.value; } });
        const modSel = h('select', { style: { width: '100%' }, onchange: (e) => { p.modality = e.target.value; } },
            ...['lab', 'diagnostic'].map(m => h('option', { value: m, selected: p.modality === m }, MODALITY_RU[m])));
        const narrChk = h('input', { type: 'checkbox', checked: !!p.has_narrative, onchange: (e) => { p.has_narrative = !!e.target.checked; } });
        const activeChk = h('input', { type: 'checkbox', checked: p.active !== false, onchange: (e) => { p.active = !!e.target.checked; } });
        // Значение select — строка, а id услуги держим в его настоящем типе:
        // ниже он сравнивается строго (pinned, linkedSvc, takenBy).
        const svcIdOf = (v) => { const s = state.services.find(x => String(x.id) === String(v)); return s ? s.id : (v || null); };
        const svcSel = h('select', { style: { width: '100%' }, onchange: () => { p.service_id = svcIdOf(svcSel.value); } });
        const svcSearch = h('input', { placeholder: 'Поиск услуги…', style: { width: '100%', marginBottom: '6px', fontSize: '12.5px' } });
        // LAB_SERVICE_LINK_V1 — a service may carry at most ONE panel (unique index,
        // migration 048), so a service already spoken for by a DIFFERENT panel is
        // shown as taken rather than silently offered and then rejected on save.
        const takenBy = {};
        for (const other of state.panels) {
            if (other.service_id != null && other.id !== p.id) takenBy[other.service_id] = other.name;
        }
        // One definition, shared with the lab queue (lab-service.js): routing enum,
        // laboratory department, laboratory-named catalogue type, or a linked panel.
        const isLabSvc = (s) => isLabService(s, {
            deptKindById: state.deptKindById,
            typeNameById: state.typeNameById,
            hasPanel: (id) => state.panels.some(pp => pp.service_id === id),
        });

        const buildSvcOptions = (query) => {
            const qq = (query || '').trim().toLowerCase();
            const cur = svcSel.value || p.service_id || '';
            clear(svcSel);
            svcSel.appendChild(h('option', { value: '' }, '— не привязана —'));
            const match = qq ? state.services.filter(s => (s.name || '').toLowerCase().includes(qq)) : state.services;

            // Lab services first, under a heading, because they are what a panel is
            // normally for. The rest stay reachable below — a clinic may well want a
            // panel on a service it has typed as «Диагностика».
            const lab = match.filter(isLabSvc);
            const rest = match.filter(s => !isLabSvc(s));
            const pinned = (p.service_id && !match.some(s => s.id === p.service_id))
                ? state.services.filter(s => s.id === p.service_id) : [];

            const opt = (s) => h('option', {
                value: s.id,
                selected: cur === s.id,
                disabled: !!takenBy[s.id],
            }, s.name + (takenBy[s.id] ? '  — ' + trf('уже занята: {name}', { name: takenBy[s.id] }) : ''));

            for (const s of pinned) svcSel.appendChild(opt(s));
            // Ревью lab2 L-4 (выпуск 3.22.0) — услуга панели выключена: в списке активных её
            // нет, и выбор молча становился «не привязана» — главное здание тихо отвязывало
            // панель, филиал получал 409 на каждое сохранение. Привязка остаётся как есть.
            if (p.service_id && !state.services.some(s => String(s.id) === String(p.service_id))) {
                svcSel.appendChild(h('option', { value: p.service_id, selected: String(cur) === String(p.service_id) }, tr('Привязанная услуга выключена') + ' (№ ' + p.service_id + ')'));
            }
            if (lab.length) {
                const g = h('optgroup', { label: 'Лабораторные услуги' });
                for (const s of lab) g.appendChild(opt(s));
                svcSel.appendChild(g);
            }
            if (rest.length) {
                const g = h('optgroup', { label: 'Остальные услуги' });
                for (const s of rest) g.appendChild(opt(s));
                svcSel.appendChild(g);
            }
            // An empty picker used to be indistinguishable from a broken read. Say
            // which of the three it actually is: the read failed, the clinic has no
            // services at all, or the search simply matched nothing.
            if (!lab.length && !rest.length && !pinned.length) {
                const why = state.loadError ? 'Ошибка загрузки услуг'
                    : !state.services.length ? 'Услуг в клинике пока нет'
                    : 'Ничего не найдено';
                svcSel.appendChild(h('option', { value: '', disabled: true }, why));
            }
            svcSel.value = cur;
        };
        svcSearch.addEventListener('input', () => buildSvcOptions(svcSearch.value));
        buildSvcOptions('');

        const fld = (label, el, hint) => h('div', { class: 'field' }, h('label', null, label), el, hint ? h('div', { class: 'hint' }, hint) : null);

        editorEl.appendChild(h('div', { class: 'card-header' },
            h('h3', null, Icon('Flask', { size: 16 }), ' ', p.id ? 'Редактирование панели' : 'Новая панель'),
            p.id ? panelWriteButton(h('button', { class: 'btn btn-ghost btn-sm', style: { marginLeft: 'auto', color: 'var(--crit-700)' }, onclick: () => removePanel(p) }, Icon('Trash', { size: 13 }), ' Удалить')) : null));

        // LAB_PANELS_V2 (2026-09-15) — owner: «make a little redesign so its more
        // understandable». The editor is three groups a laborant reads top to
        // bottom: what the panel is → which service orders it and which machine
        // fills it → its indicators. The long explanations became one-line
        // notes under the field they explain; the two checkboxes sit with the
        // name; the link status is one calm line, not a stray sentence.
        const grp = (title, ...kids) => h('section', { class: 'lp-grp' }, h('h3', null, title), ...kids);
        const body = h('div', { class: 'card-pad lp-body' });
        body.appendChild(grp('Панель',
            h('div', { class: 'lp-grid3' },
                fld('Название панели', nameInp),
                fld('Группа', modSel),
                h('div', { class: 'field' }, h('label', null, tr('Состояние')),
                    h('div', { class: 'row', style: { gap: '8px' } },
                        h('label', { class: 'lp-check' + (p.active !== false ? ' on' : '') }, activeChk, ' Активна'),
                        h('label', { class: 'lp-check' }, narrChk, ' Текстовое заключение')))),
            // LAB_MATRIX_PANEL_V1 (решение владельца п. 7) — вид панели: обычная (показатели)
            // или таблица бак. посева (разделы, графы, строки, степени). Смена вида
            // перерисовывает редактор; сохранённые показатели обычной панели не трогаются,
            // пока панель не сохранили таблицей.
            fld(tr('Вид панели'), h('select', { style: { width: '100%' }, 'data-panel-kind': '',
                onchange: (e) => {
                    p.kind = e.target.value === MATRIX_KIND ? MATRIX_KIND : '';
                    if (p.kind === MATRIX_KIND && !p.matrix) p.matrix = editorMatrix(p);
                    paintEditor();
                } },
                h('option', { value: '', selected: p.kind !== MATRIX_KIND }, tr('Обычная — показатели')),
                h('option', { value: MATRIX_KIND, selected: p.kind === MATRIX_KIND }, tr('Таблица (бак. посев)'))))));

        // Says plainly whether the link is actually wired up. Without this the two
        // failure modes are silent: an unlinked panel is never ordered by anyone, and
        // a panel on a non-lab service never reaches the lab queue.
        const linkedSvc = state.services.find(s => s.id === (p.service_id || svcSel.value));
        const linkLine = !p.service_id
            ? h('div', { class: 'lp-note warn' }, Icon('Warning', { size: 12 }), ' ', tr('Панель ни к чему не привязана — заказать её пока нельзя.'))
            : (linkedSvc && !isLabSvc(linkedSvc))
                ? h('div', { class: 'lp-note warn' }, Icon('Warning', { size: 12 }), ' ', trf('Услуга «{name}» не помечена как лабораторная. Поставьте ей тип «Лаборатория» в Настройки → Услуги, иначе заказ не попадёт в очередь лаборатории.', { name: linkedSvc.name }))
                : h('div', { class: 'lp-note ok' }, Icon('Check', { size: 12 }), ' ', linkedSvc ? trf('Привязана к услуге «{name}» — заказы попадут в «Лабораторию».', { name: linkedSvc.name }) : tr('Привязана — заказы попадут в «Лабораторию».'));
        body.appendChild(grp('Услуга и прибор',
            h('div', { class: 'lp-grid2' },
                fld('Привязанная услуга', h('div', { class: 'lp-svc' }, svcSearch, svcSel),
                    tr('Заказ этой услуги (после оплаты в кассе) попадёт в «Лабораторию» с показателями панели.')),
                // LIS_INGEST_V1 — which machine feeds this panel. Until one is chosen
                // the «Поле анализатора» column is not shown at all.
                // Ревью M1: подсказка — по тому же списку, что и выбор выше.
                // Раньше она считала все приборы и при одной ненажатой находке
                // говорила «Выберите прибор», а выбрать было нечего.
                fld(tr('Анализатор'), devSel,
                    // LIS_REAL_ANALYZERS_V1 (ревью R3, п. 2) — прибор панели
                    // сменился у BS-200: сказать, что подтверждения сняты.
                    state.reconfirmModel
                        ? trf('Анализатор панели сменился: у {model} номера тестов свои у каждого прибора — подтверждения полей анализатора сняты, подтвердите каждое заново.', { model: state.reconfirmModel })
                    : state.reconfirmUnknown ? tr(RECONFIRM_UNKNOWN)   // ревью R4, п. A
                    // LIS_REAL_ANALYZERS_V1 — у BS-200 и A1000 типового списка
                    // нет (номера тестов задаёт клиника): пока прибор ничего не
                    // присылал, сказать, откуда возьмутся коды.
                    : devChoices.length && deviceCodesEmpty()
                        ? tr(NO_DEVICE_CODES_HINT)
                        : devChoices.length
                        ? tr('Выберите прибор — тогда у каждого показателя можно указать, какое поле анализатора его заполняет.')
                        : state.devices.length
                            ? tr('Новый анализатор ждёт «Добавить» во вкладке «Анализаторы».')
                            : tr('Приборов пока нет. Запустите пробу на анализаторе — он появится во вкладке «Анализаторы» → «Добавить прибор».'))),
            linkLine));

        // LAB_MATRIX_PANEL_V1 — у таблицы вместо списка показателей — конструктор таблицы.
        if (p.kind === MATRIX_KIND) {
            if (!p.matrix) p.matrix = editorMatrix(p);
            body.appendChild(h('h4', { style: { margin: '4px 0 6px', fontSize: '13.5px' } }, tr('Таблица')));
            body.appendChild(h('div', { class: 'lp-note' }, Icon('Info', { size: 12 }), ' ',
                tr('Анализатор таблицу не заполняет — степени вносятся вручную в «Внести результаты».')));
            body.appendChild(matrixEditor(p.matrix));
        } else {
        // ── analyte table ──
        // Sex-specific ranges and the analyzer column only when they carry
        // something: nine columns did not fit a laptop and the actions were
        // off screen (owner's screenshot).
        if (state.sexRanges == null) state.sexRanges = state.rows.some(r => [r.ref_low_m, r.ref_high_m, r.ref_low_f, r.ref_high_f].some(v => v != null && v !== ''));
        const showSex = !!state.sexRanges;
        const showDevice = true;   // LIS_INGEST_V1 — the mapping column is always there (a laborant must see where a machine's field lands)
        body.appendChild(h('div', { class: 'row', style: { alignItems: 'center', margin: '4px 0 8px' } },
            h('h4', { style: { margin: 0, fontSize: '13.5px' } }, 'Показатели'),
            h('span', { class: 'tag tag-teal', style: { marginLeft: '8px', fontSize: '12.5px' } }, String(state.rows.length)),
            h('button', { class: 'btn btn-outline btn-sm' + (showSex ? ' on' : ''), style: { marginLeft: '12px' }, type: 'button',
                title: tr('Показать колонки норм для мужчин и женщин'),
                onclick: () => { state.sexRanges = !showSex; paintEditor(); } }, Icon('User', { size: 12 }), ' ', tr('Нормы по полу')),
            h('span', { style: { flex: 1 } }),
            // LAB_ANALYTE_LIBRARY_V1 — two ways to add an indicator, mirroring the
            // panel level above: pick from the dictionary, or start an empty row.
            h('button', { class: 'btn btn-primary btn-sm', onclick: () => openAnalyteLibrary() },
                Icon('Layers', { size: 12 }), ' Из справочника'),
            h('button', { class: 'btn btn-outline btn-sm', style: { marginLeft: '6px' }, title: 'Добавить пустую строку и заполнить вручную',
                onclick: () => { state.rows.push(blankRow()); paintEditor(); } },
                Icon('Plus', { size: 12 }), ' Пустой')));

        // LIS_PANEL_PREFILL_V1 — плашка над таблицей: что можно заполнить из
        // анализатора, или что заполнено и ждёт подтверждения.
        const prefillNote = prefillBanner();
        if (prefillNote) body.appendChild(prefillNote);

        const tblWrap = h('div', { style: { overflowX: 'auto', border: '1px solid var(--ink-100)', borderRadius: '10px' } });
        if (!state.rows.length) {
            tblWrap.appendChild(h('div', { class: 'muted', style: { padding: '22px', textAlign: 'center', fontSize: '12.5px' } }, 'Нет показателей — выберите «Из справочника» или «Пустой».'));
        } else {
            const tb = h('tbody');
            state.rows.forEach((r, i) => tb.appendChild(analyteRow(r, i)));
            tblWrap.appendChild(h('table', { class: 'lp-tbl' },
                h('thead', null,
                    h('tr', null,
                        h('th', { rowspan: '2', class: 'act' }, ''),   // LAB_PANELS_V2 — actions first: always in view, however wide the rest
                        h('th', { rowspan: '2' }, 'Показатель'), h('th', { rowspan: '2' }, 'Ед.'), h('th', { rowspan: '2' }, 'Тип'),
                        h('th', { class: 'grp', colspan: String(showSex ? 3 : 1) }, showSex ? 'Референсные интервалы' : 'Норма'),
                        h('th', { rowspan: '2' }, 'Раздел бланка'),
                        showDevice ? h('th', { rowspan: '2' }, 'Поле анализатора') : null),   // LIS_INGEST_V1
                    h('tr', null,
                        h('th', { class: 'grp' }, showSex ? 'Общий' : ''), showSex ? h('th', { class: 'grp' }, 'Муж.') : null, showSex ? h('th', { class: 'grp' }, 'Жен.') : null)),
                tb));
        }
        body.appendChild(tblWrap);
        }   // LAB_MATRIX_PANEL_V1 — конец обычной панели

        body.appendChild(h('div', { class: 'row', style: { gap: '8px', marginTop: '16px', justifyContent: 'flex-end' } },
            // LAB_PANEL_DEDUP_V1 — кнопка неактивна, ПОКА ИДЁТ ЛЮБАЯ запись панели
            // на этой странице, и такой же рождается при каждой перерисовке
            // редактора (panelWriteButton). Прежде гасилась только нажатая
            // кнопка: выбор панели в списке, «Пустой», «Нормы по полу» во время
            // сохранения рисовали новую, живую, и второе нажатие запускало
            // второе сохранение поверх первого.
            panelWriteButton(h('button', { class: 'btn btn-primary', onclick: () => panelWrite(() =>
                savePanel({ name: nameInp.value.trim(), modality: modSel.value, has_narrative: narrChk.checked, service_id: svcSel.value || null, active: activeChk.checked, device_id: Number(devSel.value) || null })),
            }, Icon('Check', { size: 14 }), ' Сохранить панель'))));
        editorEl.appendChild(body);
    }

    function blankRow() { return { id: null, name: '', unit: '', value_type: 'numeric', value_options: '', decimals: 1, ref_low: null, ref_high: null, ref_text: '', ref_low_m: null, ref_high_m: null, ref_low_f: null, ref_high_f: null, group_label: '', ref_ranges: [], device_code: '', device_code_confirmed: 0, device_code_confirmed_device_id: null }; }

    // ── LAB_ANALYTE_LIBRARY_V1 — pick indicators from the parameter dictionary ──
    // Reads lab_analyte_templates (migration 052), which is read-only reference
    // content. Picking COPIES name/unit/type into a normal editable row, so the
    // panel owns its parameters and later library changes cannot rewrite them.
    // Multi-select on purpose: a blood count is ~17 indicators, and adding them one
    // modal at a time would be slower than typing.
    async function openAnalyteLibrary() {
        const overlay = h('div', { class: 'modal', style: { zIndex: '140' } });
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = (e) => { if (e.key === 'Escape') close(); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        document.addEventListener('keydown', onKey);

        const picked = new Map();                       // id -> template row
        const already = new Set(state.rows.map(r => String(r.name || '').trim().toLowerCase()).filter(Boolean));

        const listBox = h('div', { style: { marginTop: '10px', maxHeight: '50vh', overflowY: 'auto', border: '1px solid var(--ink-100)', borderRadius: '10px' } });
        const countEl = h('span', { class: 'muted', style: { fontSize: '12.5px' } }, '');
        const searchInp = h('input', { placeholder: 'Поиск: название показателя…', style: { width: '100%' } });
        const catSel = h('select', { style: { width: '100%' } }, h('option', { value: '' }, 'Все разделы'));
        const addBtn = h('button', { class: 'btn btn-primary', disabled: true, onclick: () => commit() }, Icon('Check', { size: 14 }), ' Добавить');

        const syncAddBtn = () => {
            addBtn.disabled = picked.size === 0;
            addBtn.textContent = picked.size ? ' ' + trf('Добавить ({n})', { n: picked.size }) : ' ' + tr('Добавить');
            addBtn.prepend(Icon('Check', { size: 14 }));
        };

        try {
            const { data } = await supabase.from('lab_analyte_templates').select('category').eq('active', true).limit(2000);
            for (const c of [...new Set((data || []).map(r => r.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'))) {
                catSel.appendChild(h('option', { value: c }, c));
            }
        } catch (e) { /* falls back to "Все разделы" only */ }

        let timer = null;
        async function run() {
            clear(listBox);
            listBox.appendChild(h('div', { class: 'muted', style: { padding: '14px' } }, 'Загрузка…'));
            const q = searchInp.value.trim();
            let req = supabase.from('lab_analyte_templates')
                .select('id, name, category, unit, value_type, value_options, decimals, group_label')
                .eq('active', true);
            if (catSel.value) req = req.eq('category', catSel.value);
            if (q) req = req.ilike('name', '%' + q + '%');
            const { data, error } = await req.order('name').limit(400);
            clear(listBox);
            if (error) {
                listBox.appendChild(h('div', { style: { padding: '14px', color: 'var(--crit-700)' } }, trf('Справочник недоступен: {msg}', { msg: error.message || error })));
                countEl.textContent = '';
                return;
            }
            const rows = data || [];
            countEl.textContent = rows.length ? trf('найдено: {n}', { n: String(rows.length) + (rows.length === 400 ? '+' : '') }) : '';
            if (!rows.length) {
                listBox.appendChild(h('div', { class: 'muted', style: { padding: '18px', textAlign: 'center', fontSize: '12.5px' } }, 'Ничего не найдено — измените запрос или раздел.'));
                return;
            }
            for (const t of rows) {
                const dup = already.has(String(t.name).trim().toLowerCase());
                const box = h('input', { type: 'checkbox', disabled: dup, checked: picked.has(t.id) });
                box.addEventListener('change', () => {
                    if (box.checked) picked.set(t.id, t); else picked.delete(t.id);
                    syncAddBtn();
                });
                listBox.appendChild(h('label', {
                    class: 'nav-item',
                    style: { width: '100%', textAlign: 'left', alignItems: 'center', padding: '8px 10px', cursor: dup ? 'default' : 'pointer', opacity: dup ? '.55' : '1' },
                    title: dup ? 'Этот показатель уже есть в панели' : '',
                },
                    box,
                    h('span', { style: { flex: 1, minWidth: 0, marginLeft: '9px' } },
                        h('div', { style: { fontWeight: 600, fontSize: '12.5px', lineHeight: '1.35' } }, t.name),
                        h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px' } },
                            [t.category, t.unit, t.value_type === 'select' ? 'список' : (t.value_type === 'text' ? 'текст' : 'число')].filter(Boolean).join(' · '))),
                    dup ? h('span', { class: 'tag', style: { fontSize: '12.5px' } }, 'уже добавлен') : null));
            }
        }

        // Reference ranges are deliberately NOT copied: the library has none, and
        // they are the clinic's own. Every picked row lands with empty bounds.
        function commit() {
            for (const t of picked.values()) {
                state.rows.push({
                    ...blankRow(),
                    name: t.name,
                    unit: t.unit || '',
                    value_type: t.value_type || 'numeric',
                    value_options: t.value_options || '',
                    decimals: Number.isInteger(t.decimals) ? t.decimals : 1,
                    group_label: t.group_label || '',
                });
            }
            const n = picked.size;
            close();
            paintEditor();
            toast(n === 1 ? 'Показатель добавлен — заполните референсные значения' : trf('Добавлено показателей: {n} — заполните референсные значения', { n }));
        }

        searchInp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
        catSel.addEventListener('change', run);

        overlay.appendChild(h('div', { class: 'modal-card', style: { width: '640px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('div', null,
                    h('h2', null, Icon('Layers', { size: 16 }), ' Справочник показателей'),
                    h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px' } },
                        'Отметьте нужные показатели. Название, единицы и тип подставятся; референсные значения заполняете вы.')),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 220px', gap: '10px' } },
                    h('div', { class: 'field' }, h('label', null, 'Поиск'), searchInp),
                    h('div', { class: 'field' }, h('label', null, 'Раздел'), catSel)),
                h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, countEl),
                listBox),
            h('footer', { class: 'modal-foot' },
                h('span', { class: 'grow' }),
                h('button', { class: 'btn', onclick: close }, 'Отмена'),
                addBtn)));
        document.body.appendChild(overlay);
        setTimeout(() => searchInp.focus(), 30);
        run();
    }

    // LAB_MULTI_REF_V1 — named reference ranges beyond М/Ж. Kept as JSON on the
    // analyte row (lab_panel_analytes.ref_ranges) rather than a child table:
    // savePanel replaces analytes with DELETE-then-INSERT, so analyte ids are
    // regenerated on every save and anything FK'd to them would be cascaded away.
    function normRanges(r) {
        let v = r.ref_ranges;
        if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = []; } }
        return Array.isArray(v) ? v : [];
    }

    // LAB_RANGES_VISIBLE_V1 — the sets a clinic asks for: hormones by cycle phase
    // and menopause, pregnancy by trimester, children/adults/elderly by age.
    const RANGE_PRESETS = [
        { label: 'Возраст', title: 'Дети · взрослые · пожилые', rows: [
            { label: 'Дети (0–17)', age_min: 0, age_max: 17 }, { label: 'Взрослые (18–59)', age_min: 18, age_max: 59 }, { label: 'Пожилые (60+)', age_min: 60, age_max: null }] },
        { label: 'Фазы цикла', title: 'Фолликулярная · овуляция · лютеиновая · постменопауза (Ж)', rows: [
            { label: 'Фолликулярная фаза', sex: 'female' }, { label: 'Овуляция', sex: 'female' }, { label: 'Лютеиновая фаза', sex: 'female' }, { label: 'Постменопауза', sex: 'female' }] },
        { label: 'Пре-/менопауза', title: 'Пременопауза · менопауза (Ж)', rows: [
            { label: 'Пременопауза', sex: 'female' }, { label: 'Менопауза', sex: 'female' }] },
        { label: 'Беременность', title: 'I · II · III триместр (Ж)', rows: [
            { label: 'I триместр', sex: 'female' }, { label: 'II триместр', sex: 'female' }, { label: 'III триместр', sex: 'female' }] },
    ];

    function openRangesModal(r) {
        const rows = normRanges(r).map(x => ({ ...x }));
        const overlay = h('div', { class: 'modal' });
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = (e) => { if (e.key === 'Escape') close(); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        const listEl = h('tbody');

        const paintRows = () => {
            clear(listEl);
            if (!rows.length) {
                listEl.appendChild(h('tr', null, h('td', { colspan: '7', class: 'muted', style: { padding: '18px', textAlign: 'center', fontSize: '12.5px' } },
                    'Пока нет дополнительных диапазонов. Используются обычные нормы (общая / М / Ж).')));
                return;
            }
            rows.forEach((rr, i) => {
                const num = (key, w) => h('input', { type: 'number', step: 'any', value: rr[key] ?? '', class: 'lw-inp', style: { width: w || '74px' },
                    oninput: (e) => { rr[key] = e.target.value === '' ? null : Number(e.target.value); } });
                listEl.appendChild(h('tr', null,
                    h('td', null, h('input', { value: rr.label || '', placeholder: 'Менопауза', class: 'lw-inp', style: { minWidth: '160px' },
                        oninput: (e) => { rr.label = e.target.value; } })),
                    h('td', null, h('select', { class: 'lw-inp', style: { width: '92px' }, onchange: (e) => { rr.sex = e.target.value || null; } },
                        h('option', { value: '', selected: !rr.sex }, 'любой'),
                        h('option', { value: 'male', selected: rr.sex === 'male' }, 'М'),
                        h('option', { value: 'female', selected: rr.sex === 'female' }, 'Ж'))),
                    h('td', null, num('age_min', '64px')),
                    h('td', null, num('age_max', '64px')),
                    h('td', null, num('low')),
                    h('td', null, num('high')),
                    h('td', null, h('input', { value: rr.text || '', placeholder: 'или текст', class: 'lw-inp', style: { width: '104px' },
                        oninput: (e) => { rr.text = e.target.value; } })),
                    h('td', null, h('span', { class: 'lp-actions' },
                        h('button', { class: 'lp-ic', type: 'button', title: 'Вверх', 'aria-label': 'Вверх', onclick: () => { if (i > 0) { const t = rows[i - 1]; rows[i - 1] = rows[i]; rows[i] = t; paintRows(); } } }, '↑'),
                        h('button', { class: 'lp-ic', type: 'button', title: 'Вниз', 'aria-label': 'Вниз', onclick: () => { if (i < rows.length - 1) { const t = rows[i + 1]; rows[i + 1] = rows[i]; rows[i] = t; paintRows(); } } }, '↓'),
                        h('button', { class: 'lp-ic del', type: 'button', title: 'Удалить', 'aria-label': 'Удалить', onclick: () => { rows.splice(i, 1); paintRows(); } }, Icon('Trash', { size: 12 }))))));
            });
        };
        paintRows();

        const card = h('div', { class: 'modal-card', style: { width: '1000px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, trf('Диапазоны нормы · {name}', { name: r.name || tr('показатель') })),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { style: { padding: '16px 20px' } },
                h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '10px', lineHeight: '1.5' } },
                    'Для показателей, у которых норма зависит не только от пола — фаза цикла, менопауза, триместр беременности, возрастные группы. ',
                    h('b', null, 'Если задать два и более диапазона, в бланк печатаются все, а автоматический флаг (H/L) для этого показателя не ставится'),
                    ' — фазу цикла программа знать не может, решает врач. Пол и возраст нужны только чтобы отметить подходящую строку жирным.'),
                h('div', { style: { overflowX: 'auto', border: '1px solid var(--ink-100)', borderRadius: '10px' } },
                    h('table', { class: 'lp-tbl' },
                        h('thead', null, h('tr', null,
                            h('th', null, 'Название'), h('th', null, 'Пол'),
                            h('th', null, 'Возраст от'), h('th', null, 'до'),
                            h('th', null, 'Мин'), h('th', null, 'Макс'),
                            h('th', null, 'Текст'), h('th', null, ''))),
                        listEl)),
                h('div', { class: 'row', style: { gap: '8px', marginTop: '10px', alignItems: 'center', flexWrap: 'wrap' } },
                    h('button', { class: 'btn btn-outline btn-sm',
                        onclick: () => { rows.push({ label: '', sex: null, age_min: null, age_max: null, low: null, high: null, text: '' }); paintRows(); } },
                        Icon('Plus', { size: 12 }), ' Добавить диапазон'),
                    // LAB_RANGES_VISIBLE_V1 — ready-made sets: the rows come named,
                    // the laborant only fills the numbers.
                    h('span', { class: 'muted', style: { fontSize: '12.5px' } }, tr('или набор:')),
                    ...RANGE_PRESETS.map((ps) => h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: ps.title,
                        onclick: () => { for (const row of ps.rows) rows.push({ label: row.label, sex: row.sex || null, age_min: row.age_min ?? null, age_max: row.age_max ?? null, low: null, high: null, text: '' }); paintRows(); } },
                        ps.label)))),
            h('footer', { class: 'modal-foot' },
                h('span', { class: 'grow' }),
                h('button', { class: 'btn', onclick: close }, 'Отмена'),
                h('button', { class: 'btn btn-primary', onclick: () => {
                    r.ref_ranges = rows
                        .filter(x => (x.label || '').trim() || x.low != null || x.high != null || (x.text || '').trim())
                        .map(x => ({
                            label: (x.label || '').trim(),
                            sex: (x.sex === 'male' || x.sex === 'female') ? x.sex : null,
                            age_min: x.age_min == null || x.age_min === '' ? null : Number(x.age_min),
                            age_max: x.age_max == null || x.age_max === '' ? null : Number(x.age_max),
                            low: x.low == null || x.low === '' ? null : Number(x.low),
                            high: x.high == null || x.high === '' ? null : Number(x.high),
                            text: (x.text || '').trim(),
                        }));
                    close(); paintEditor();
                } }, Icon('Check', { size: 14 }), ' Применить')));
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onKey);
    }

    // ── LIS_INGEST_V1 — сопоставление показателя с полем анализатора ─────────
    //
    // Решение владельца D3: сопоставляем ПОЛЕ В ПОЛЕ, руками. Совпадение кода
    // само по себе разрешением не является — «if we match in the system there
    // is can be error». Поэтому подсказка допустима, а тихое применение нет:
    // строка помечается «предложено», и пока человек её не подтвердил, приём
    // её не применяет (D4), а панель не сохраняется.

    /** Каналы прибора, выбранного у текущей панели. Пусто — прибора нет. */
    function deviceChannels() {
        const p = state.selected;
        if (!p || !p.device_id) return [];
        const dev = state.devices.find(d => d.id === Number(p.device_id));
        if (!dev) return [];
        const prof = state.profiles.find(x => x.key === dev.profile);
        return (prof && prof.channels) || [];
    }

    // LIS_REAL_ANALYZERS_V1 — прибор у панели выбран, а выбирать коды не из
    // чего: он ничего не присылал, и типового списка у модели нет (BS-200,
    // A1000: channels [], channelsSource 'device').
    function deviceCodesEmpty() {
        const p = state.selected;
        if (!p || !p.device_id) return false;
        const sent = state.deviceCodes[Number(p.device_id)] || [];
        return !sent.length && !deviceChannels().length;
    }

    // LIS_REAL_ANALYZERS_V1 — подпись группы типового списка: у BC-780 он по
    // документам соседних моделей (channelsSource 'siblings'), и это видно.
    function typicalGroupLabel() {
        const p = state.selected;
        const dev = p && p.device_id ? state.devices.find(d => d.id === Number(p.device_id)) : null;
        const prof = dev && state.profiles.find(x => x.key === dev.profile);
        return prof && prof.channelsSource === 'siblings' ? tr('Типовые для модели — по документам соседних моделей') : tr('Типовые для модели');
    }

    // LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — подтверждение помнит прибор
    // панели, для которого дано (device_code_confirmed_device_id, мигр. 233):
    // сохранение передаёт его, и база ставит отметку по нему.
    // Ревью R6, п. 1 — и эпоху кодов этого прибора, которую видит экран
    // (lab_devices.code_epoch): смена адреса строки BS-200 её увеличивает, и
    // подтверждение, данное раньше, не совпадёт — на экране и на приёме.
    function setConfirmed(r, on) {
        const dev = on ? (Number(state.selected && state.selected.device_id) || null) : null;
        const d = dev ? state.devices.find(x => x.id === dev) : null;
        r.device_code_confirmed = on ? 1 : 0;
        r.device_code_confirmed_device_id = dev;
        r.device_code_confirmed_epoch = d && d.code_epoch != null ? Number(d.code_epoch) : null;
    }
    /** Профиль модели прибора или null — прибор не найден или модель экрану неизвестна. */
    function deviceProfile(id) {
        const d = id ? state.devices.find(x => x.id === Number(id)) : null;
        return (d && state.profiles.find(x => x.key === d.profile)) || null;
    }
    /**
     * Ревью R5, п. 5 — профиль с номерами тестов, своими у каждого прибора, —
     * по модели строки ИЛИ по имени, которым прибор назвался (MSH-3/4), как
     * у приёма (server/lis/ingest.js). null — ни то, ни другое.
     */
    function perInstrumentModel(id) {
        const pr = deviceProfile(id);
        if (pr && pr.codesPerInstrument) return pr;
        const d = id ? state.devices.find(x => x.id === Number(id)) : null;
        const named = d ? namedModel({ app: d.sending_app, facility: d.sending_facility }, state.profiles) : null;
        return named && named.codesPerInstrument ? named : null;
    }
    /**
     * Строка подтверждена, но не для прибора панели (для другого или до
     * обновления), а у прибора панели номер теста свой у каждого прибора — или
     * его модель неизвестна. У кодов производителя отметка не читается.
     */
    function staleConfirm(r) {
        if (!r.device_code_confirmed || !(r.device_code || '').trim()) return false;
        const dev = Number(state.selected && state.selected.device_id) || null;
        if (!dev) return false;
        if (deviceProfile(dev) && !perInstrumentModel(dev)) return false;   // коды производителя; ревью R5, п. 5 — и по имени прибора
        // Ревью R6, п. 1 — другой прибор, или эпоха кодов прибора не та (адрес
        // строки BS-200 сменили после подтверждения), или эпохи нет.
        const d = state.devices.find(x => x.id === dev);
        return Number(r.device_code_confirmed_device_id || 0) !== dev || r.device_code_confirmed_epoch == null
            || !d || Number(r.device_code_confirmed_epoch) !== Number(d.code_epoch || 0);
    }

    /**
     * Предзаполнить очевидные строки ПОДСКАЗКАМИ (не применением). Трогает
     * только пустые: уже сопоставленное человеком не перебиваем.
     */
    function suggestMapping(deviceId) {
        if (!deviceId) return;
        const dev = state.devices.find(d => d.id === Number(deviceId));
        const prof = dev && state.profiles.find(x => x.key === dev.profile);
        const channels = (prof && prof.channels) || [];
        if (!channels.length) return;
        let hinted = 0;
        for (const r of state.rows) {
            if ((r.device_code || '').trim()) continue;
            const code = (r.code || '').trim().toUpperCase();
            if (!code) continue;
            const ch = channels.find(c => c.code.toUpperCase() === code);
            if (ch) { r.device_code = ch.code; setConfirmed(r, false); hinted++; }
        }
        if (hinted) toast(trf('Предложено сопоставлений: {n}. Подтвердите каждое — панель не сохранится, пока остались непроверенные.', { n: hinted }), 'warn');
    }

    // ── LIS_PANEL_PREFILL_V1 — «Заполнить из анализатора» ────────────────────
    //
    // Подсказки из того, что прибор панели уже присылал (lis_device_codes):
    // поле строке без кода, единица строке без единицы, норма строке без нормы
    // клиники. Заполненное — курсивом, у строки r._pre (что было до заполнения,
    // для «Отменить заполнение»). Пока человек его не подтвердил («Подтвердить
    // все» или галочка строки) и не отменил, панель не сохраняется — как D4 для
    // кодов. Поправил поле руками — это поле подтверждено (dropPre).

    /** Чья это плашка: панель и прибор. «Отменить заполнение» прячет предложение до перезагрузки экрана. */
    const prefillKey = () => `${(state.selected && state.selected.id) || 'new'}:${Number(state.selected && state.selected.device_id) || 0}`;

    /** План заполнения для открытой панели; пусто — нечего или не к чему. */
    function prefillPlan() {
        const p = state.selected;
        if (!p || !p.device_id || p.kind === MATRIX_KIND) return [];
        if (p.id && state.rowsPanelId !== p.id) return [];   // в редакторе ещё строки другой панели (LAB_PANEL_RACE_V1)
        const sent = state.deviceCodes[Number(p.device_id)] || [];
        if (!sent.length) return [];
        return planPrefill({ rows: state.rows, sent, channels: deviceChannels() });
    }

    function applyPrefill() {
        for (const s of prefillPlan()) {
            const r = state.rows[s.index];
            if (!r) continue;
            const pre = r._pre || (r._pre = {});
            if ('code' in s) { pre.code = true; r.device_code = s.code; setConfirmed(r, false); r._typing = false; }
            if ('unit' in s) { if (!('unit' in pre)) pre.unit = r.unit; r.unit = s.unit; }
            if ('low' in s) {
                // Каждая граница — сама по себе: поправил одну — вторая ещё ждёт подтверждения (ревью).
                if (!('ref_low' in pre)) pre.ref_low = r.ref_low;
                if (!('ref_high' in pre)) pre.ref_high = r.ref_high;
                r.ref_low = s.low; r.ref_high = s.high;
            }
        }
        paintEditor();
    }

    /** Заполненное строки — подтверждено человеком. Код подтверждается, только если его заполнили мы. */
    function confirmPre(r) {
        if (r._pre && r._pre.code && (r.device_code || '').trim()) setConfirmed(r, true);
        delete r._pre;
    }

    function confirmAllPrefill() {
        for (const r of state.rows) if (hasPre(r)) confirmPre(r);
        paintEditor();
    }

    /** Вернуть неподтверждённые единицу и норму строки — то, что было до заполнения. */
    function restorePreUnitRange(r) {
        const pre = r._pre;
        if (!pre) return;
        if ('unit' in pre) r.unit = pre.unit;
        if ('ref_low' in pre) r.ref_low = pre.ref_low;
        if ('ref_high' in pre) r.ref_high = pre.ref_high;
    }

    /**
     * Поле анализатора строки выбрали или вписали руками. Код подтверждён самим
     * выбором, а неподтверждённые единица и норма пришли от ПРЕЖНЕГО поля — у
     * нового они могут быть другими («NEUT%» → «NEUT#»): возвращаем их, а не
     * оставляем ждать «Подтвердить все» (ревью 2026-12-22).
     * @returns {boolean} что-то вернули — строку надо перерисовать
     */
    function codeChangedByHand(r) {
        if (!r._pre) return false;
        const back = 'unit' in r._pre || 'ref_low' in r._pre || 'ref_high' in r._pre;
        restorePreUnitRange(r);
        delete r._pre;
        return back;
    }

    /**
     * «Отменить заполнение»: убрать всё, что ещё не подтверждено. Подтверждённое
     * галочкой строки и поправленное руками остаётся.
     */
    function undoPrefill({ dismiss = true } = {}) {
        for (const r of state.rows) {
            if (!r._pre) continue;
            if (r._pre.code) { r.device_code = ''; setConfirmed(r, false); }
            restorePreUnitRange(r);
            delete r._pre;
        }
        if (dismiss) state.prefillDismissed[prefillKey()] = true;
    }

    function prefillBanner() {
        const pending = state.rows.filter(hasPre).length;
        const btn = (label, onclick, cls = 'btn btn-outline btn-sm') => h('button', { class: cls, type: 'button', onclick }, label);
        const wrap = { 'data-prefill': '', style: { flexWrap: 'wrap', margin: '0 0 8px' } };
        if (pending) {
            return h('div', { class: 'lp-note warn', ...wrap },
                Icon('Info', { size: 12 }), ' ', h('span', null, trf(PREFILL_PENDING, { n: pending })),
                btn([Icon('Check', { size: 12 }), ' ', tr('Подтвердить все')], () => confirmAllPrefill(), 'btn btn-primary btn-sm'),
                btn(tr('Отменить заполнение'), () => { undoPrefill(); paintEditor(); }));
        }
        if (state.prefillDismissed[prefillKey()]) return null;
        const n = prefillPlan().length;
        if (!n) return null;
        return h('div', { class: 'lp-note', ...wrap },
            Icon('Info', { size: 12 }), ' ', h('span', null, trf(PREFILL_OFFER, { n })),
            btn([Icon('Flask', { size: 12 }), ' ', tr('Заполнить из анализатора')], () => applyPrefill(), 'btn btn-primary btn-sm'));
    }

    /**
     * Ячейка «Поле анализатора» одной строки. LIS_PANEL_PREFILL_V1 — под ней
     * предупреждение, если единица панели и единица прибора разные («г/л» и
     * «g/dL»): Easy-Med берёт из прибора только число (D8), и расхождение
     * положило бы гемоглобин в бланк в десять раз меньше. Только показ.
     */
    function deviceCell(r) {
        const core = deviceCellCore(r);
        if (!state.selected || !state.selected.device_id) return core;
        const clash = unitClash(r, state.deviceCodes[Number(state.selected.device_id)] || []);
        if (!clash) return core;
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' } }, core,
            h('span', { 'data-unit-clash': '', title: tr(UNIT_CLASH_TITLE),
                style: { fontSize: '12.5px', color: 'var(--warn-700)', display: 'inline-flex', gap: '4px', alignItems: 'center' } },
                Icon('Warning', { size: 12 }), trf('прибор присылает «{unit}»', { unit: clash })));
    }

    function deviceCellCore(r) {
        if (!state.selected || !state.selected.device_id) {
            return h('span', { class: 'muted', style: { fontSize: '12.5px' } }, tr('укажите «Анализатор» над таблицей'));
        }
        // LIS_MINDRAY_CODES_V1 — порядок решил владелец (2026-09-28): что прибор
        // действительно присылал, потом типовой список модели, потом свой код.
        // Раньше ввод руками появлялся, только когда у профиля нет каналов, — и
        // настоящий код Mindray («6690-2») ввести было нельзя.
        const sent = state.deviceCodes[Number(state.selected.device_id)] || [];
        const choice = codeChoices({ sent, channels: deviceChannels(), current: r.device_code });
        const noLists = !choice.sent.length && !choice.typical.length;
        // Код есть, но человек его не подтверждал (подсказка suggestMapping или
        // строка из базы): курсив и кнопка «Подтвердить» — и у списка, и у поля.
        // LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — или подтверждено для другого
        // прибора: тот же вид, кнопка и подсказка «подтвердите заново».
        const stale = staleConfirm(r);
        const suggested = !!(r.device_code || '').trim() && (!r.device_code_confirmed || stale);
        // LIS_PANEL_PREFILL_V1 — заполнены из анализатора только единица или
        // норма (код подтверждён раньше): галочка строки нужна и тогда.
        const needsConfirm = suggested || hasPre(r);
        const staleNote = stale ? h('span', { class: 'muted', style: { fontSize: '12.5px' } }, tr(STALE_CONFIRM_HINT)) : null;
        const UNCONFIRMED_LOOK = { opacity: '0.65', fontStyle: 'italic' };
        const confirmButton = () => h('button', {
            class: 'lp-ic', type: 'button', title: 'Подтвердить это сопоставление',
            'aria-label': 'Подтвердить сопоставление',
            // LIS_PANEL_PREFILL_V1 — и заполненное из анализатора. Пустой код не «подтверждается».
            onclick: () => { if ((r.device_code || '').trim()) setConfirmed(r, true); delete r._pre; paintEditor(); },
        }, Icon('Check', { size: 12 }));

        if (r._typing || noLists) {
            // LIS_MINDRAY_CODES_V1 (ревью R4) — неподтверждённый код видно и в
            // режиме ввода. Раньше строка с подсказкой, переведённая в «Вписать
            // код…», выглядела подтверждённой: сохранение отказывало
            // «Подтвердите поля анализатора…», а на экране не было ни следа, что
            // и как подтверждать.
            const confirmBtn = needsConfirm ? confirmButton() : null;
            const inp = h('input', {
                value: r.device_code || '', placeholder: 'код канала', class: 'lw-inp',
                style: { width: '130px', ...(suggested ? UNCONFIRMED_LOOK : {}) },
                // LIS_REAL_ANALYZERS_V1 — выбирать не из чего (BS-200 ещё не присылал): откуда возьмутся коды.
                title: noLists ? NO_DEVICE_CODES_HINT : 'Впишите код так, как его присылает прибор',
                // Вписал сам — это и есть подтверждение. Вид догоняет строку
                // здесь же: перерисовка на каждый символ сбила бы курсор.
                oninput: (e) => {
                    r.device_code = e.target.value; setConfirmed(r, !!e.target.value.trim());
                    dropPre(r, 'code');   // LIS_PANEL_PREFILL_V1 — вписал сам: код подтверждён
                    if (confirmBtn && !hasPre(r)) { inp.style.opacity = ''; inp.style.fontStyle = ''; confirmBtn.style.display = 'none'; }
                    if (staleNote) staleNote.style.display = 'none';
                },
                // LIS_PANEL_PREFILL_V1 — код вписан, поле покинуто: единица и норма
                // прежнего поля возвращаются (перерисовка здесь, а не на каждый символ).
                onchange: () => { if (codeChangedByHand(r)) paintEditor(); },
            });
            if (noLists && !confirmBtn) return inp;
            return h('span', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } }, inp, confirmBtn, staleNote,
                noLists ? null : h('button', {
                    class: 'lp-ic', type: 'button', title: 'Вернуться к списку', 'aria-label': 'Вернуться к списку',
                    onclick: () => { r._typing = false; paintEditor(); },
                }, Icon('ListBullet', { size: 12 })));   // значок системы, а не стрелка U+21A9: та — эмодзи (Extended_Pictographic)
        }

        const opt = (o) => h('option', { value: o.value, selected: o.value === choice.selected ? true : null }, o.label);
        const sel = h('select', {
            class: 'lw-inp',
            style: { width: '170px', ...(suggested ? UNCONFIRMED_LOOK : {}) },
            onchange: (e) => {
                if (e.target.value === TYPE_OWN) { r._typing = true; paintEditor(); return; }
                // Человек выбрал сам — это и есть подтверждение.
                r.device_code = e.target.value; setConfirmed(r, !!e.target.value);
                codeChangedByHand(r);   // LIS_PANEL_PREFILL_V1 — единица и норма прежнего поля уходят
                paintEditor();
            },
        },
            h('option', { value: '', selected: !choice.selected ? true : null }, '— не выбрано —'),
            choice.orphan ? opt(choice.orphan) : null,
            choice.sent.length ? h('optgroup', { label: tr('Присылал этот анализатор') }, ...choice.sent.map(opt)) : null,
            choice.typical.length ? h('optgroup', { label: typicalGroupLabel() }, ...choice.typical.map(opt)) : null,   // LIS_REAL_ANALYZERS_V1
            h('option', { value: TYPE_OWN }, 'Вписать код…'));

        if (!needsConfirm) return sel;
        return h('span', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } }, sel, confirmButton(), staleNote);
    }

    function analyteRow(r, idx) {
        // LIS_PANEL_PREFILL_V1 — граница общей нормы из анализатора ещё не подтверждена: курсивом;
        // поправил её руками — подтверждена она одна, вторая ждёт (ревью).
        const preRange = (key) => (key === 'ref_low' || key === 'ref_high') && !!(r._pre && key in r._pre);
        const numCell = (key) => h('input', { type: 'number', step: 'any', value: r[key] ?? '', class: 'lw-inp', style: preRange(key) ? PREFILL_LOOK : null,
            oninput: (e) => {
                r[key] = e.target.value === '' ? null : Number(e.target.value);
                if (preRange(key)) { dropPre(r, key); e.target.style.opacity = ''; e.target.style.fontStyle = ''; }
            } });
        const range = (a, b) => h('span', { class: 'lp-range' }, numCell(a), h('span', { class: 'd' }, '–'), numCell(b));
        const isText = r.value_type === 'text';
        const isSel = r.value_type === 'select';   // LAB_SELECT_OPTIONS_V1 — answer picked from a list
        const nRanges = normRanges(r).length;      // LAB_MULTI_REF_V1
        const typeSel = h('select', { class: 'lw-inp', style: { width: '84px' }, onchange: (e) => { r.value_type = e.target.value; paintEditor(); } },
            h('option', { value: 'numeric', selected: !isText && !isSel }, 'число'),
            h('option', { value: 'text', selected: isText }, 'текст'),
            h('option', { value: 'select', selected: isSel }, 'список'));
        // LAB_RANGES_VISIBLE_V1 (2026-09-15) — owner: «we forgot the ranges for
        // age groups (hormones, premenopause, menopause)». They were there
        // (LAB_MULTI_REF_V1) behind a «±» glyph nobody read. Now a numeric row
        // carries a plain link under its norm — «+ возраст / фаза / менопауза»
        // — that turns into «N диапазонов» once set. A «список» or «текст» row
        // has no ranges: blood group is not a number.
        const rangesLink = (isText || isSel) ? null : h('button', {
            class: 'lp-ranges' + (nRanges ? ' on' : ''), type: 'button',
            title: tr('Диапазоны нормы: возрастные группы, фаза цикла, менопауза, триместр'),
            onclick: () => openRangesModal(r),
        }, nRanges ? trf('{n} диапаз.', { n: nRanges }) : tr('+ возраст / фаза / менопауза'));
        const normCell = isSel
            ? h('input', { value: r.value_options || '', placeholder: 'Прозрачная, Мутная', title: 'Варианты ответа через запятую — лаборант выберет один из списка', class: 'lw-inp', style: { width: '140px' }, oninput: (e) => { r.value_options = e.target.value; } })
            : isText
                ? h('input', { value: r.ref_text || '', placeholder: 'норма', class: 'lw-inp', style: { width: '110px' }, oninput: (e) => { r.ref_text = e.target.value; } })
                : h('div', { class: 'lp-norm' }, range('ref_low', 'ref_high'), rangesLink);
        const showSex = !!state.sexRanges;
        const showDevice = true;   // LIS_INGEST_V1 — always shown, see above
        const actions = h('span', { class: 'lp-actions' },
            h('button', { class: 'lp-ic', type: 'button', title: 'Вверх', 'aria-label': 'Вверх', onclick: () => { if (idx > 0) { const t = state.rows[idx - 1]; state.rows[idx - 1] = state.rows[idx]; state.rows[idx] = t; paintEditor(); } } }, '↑'),
            h('button', { class: 'lp-ic', type: 'button', title: 'Вниз', 'aria-label': 'Вниз', onclick: () => { if (idx < state.rows.length - 1) { const t = state.rows[idx + 1]; state.rows[idx + 1] = state.rows[idx]; state.rows[idx] = t; paintEditor(); } } }, '↓'),
            h('button', { class: 'lp-ic del', type: 'button', title: 'Удалить', 'aria-label': 'Удалить', onclick: () => { state.rows.splice(idx, 1); paintEditor(); } }, Icon('Trash', { size: 12 })));
        return h('tr', null,
            h('td', { class: 'act' }, actions),
            h('td', null, h('input', { value: r.name || '', class: 'lw-inp param', style: { minWidth: '120px' }, oninput: (e) => { r.name = e.target.value; } })),
            h('td', null, h('input', { value: r.unit || '', class: 'lw-inp unit', style: { width: '64px', ...(r._pre && 'unit' in r._pre ? PREFILL_LOOK : {}) }, placeholder: 'ед.',
                oninput: (e) => { r.unit = e.target.value; dropPre(r, 'unit'); } })),   // LIS_PANEL_PREFILL_V1
            h('td', null, typeSel),
            h('td', null, normCell),
            showSex ? h('td', null, (isText || isSel) ? h('span', { class: 'muted' }, '—') : range('ref_low_m', 'ref_high_m')) : null,
            showSex ? h('td', null, (isText || isSel) ? h('span', { class: 'muted' }, '—') : range('ref_low_f', 'ref_high_f')) : null,
            h('td', null, h('input', { value: r.group_label || '', placeholder: '—', title: tr('Подзаголовок на бланке, напр. «Лейкоцитарная формула»'), class: 'lw-inp', style: { width: '84px' }, oninput: (e) => { r.group_label = e.target.value; } })),
            showDevice ? h('td', null, deviceCell(r)) : null);   // LIS_INGEST_V1
    }

    async function savePanel(fields) {
        if (!fields.name) { toast('Укажите название панели', 'warn'); return; }
        // LAB_MATRIX_PANEL_V1 — таблица проверяется здесь тем же правилом, что на
        // сервере (shared/lab-matrix.js): ошибка — словами, до записи.
        const sel = state.selected || {};
        const isMatrix = sel.kind === MATRIX_KIND;
        if (isMatrix) {
            const m = normalizeMatrix(matrixPayload(sel.matrix || editorMatrix(sel)));
            if (!m.ok) { toast(trf(m.error.text, m.error.params || {}), 'fail'); return; }
        }
        // LIS_INGEST_V1 / решение владельца D4 — ЕДИНСТВЕННОЕ место, где запрет
        // на тихое применение держится технически, а не на дисциплине. Панель с
        // непроверенными подсказками сохранить нельзя: иначе «предложено» молча
        // стало бы «применяется», и число из прибора легло бы под именем, к
        // которому его никто не привязывал.
        // LIS_PANEL_PREFILL_V1 — то же правило для заполненного из анализатора:
        // единица и норма из прибора не сохраняются, пока их не подтвердили
        // («Подтвердить все», галочка строки или правка руками) или не отменили.
        const prefilled = isMatrix ? [] : state.rows.filter(hasPre);
        if (prefilled.length) {
            toast(trf(PREFILL_SAVE_BLOCK, { list: prefilled.map(r => r.name || tr('(без имени)')).join(', ') }), 'fail');
            return;
        }
        const unconfirmed = state.rows.filter(r => (r.device_code || '').trim() && !r.device_code_confirmed);
        if (unconfirmed.length) {
            toast(trf('Подтвердите поля анализатора: {list}', { list: unconfirmed.map(r => r.name || '(без имени)').join(', ') }), 'fail');
            return;
        }
        // LIS_MINDRAY_CODES_V1 (ревью R2) — одно поле анализатора — один
        // показатель. Прибор шлёт код один раз, и значение ложится в первую
        // строку; вторая осталась бы пустой навсегда, а приём клал бы каждую
        // пробу этой панели в лоток («код уже у строки …»). Код сравнивается
        // без регистра и пробелов, как на приёме (server/lis/match.js). Строка
        // без имени не сохраняется — и спором не считается.
        // LIS_DISCOVERY_FIX_V1 (экран) — и с учётом того, что прибор называет
        // поле двумя именами: «WBC» у одной строки и «6690-2» у другой — одно
        // поле (deviceFieldKeys, по кодам, которые прибор присылал). Раньше коды
        // сравнивались буквально: сохранение проходило, «6690-2^WBC^LN»
        // заполняло одну строку, и каждая проба панели уходила в лоток. В отказе
        // названы оба написания — иначе человек не увидит, в чём спор.
        const fieldOf = deviceFieldKeys(state.deviceCodes[Number(state.selected && state.selected.device_id)]);
        const byField = new Map();
        for (const r of state.rows) {
            const code = String(r.device_code || '').trim();
            const name = String(r.name || '').trim();
            if (!code || !r.device_code_confirmed || !name) continue;
            const k = fieldOf(code);
            if (!byField.has(k)) byField.set(k, { codes: [], names: [] });
            const g = byField.get(k);
            if (!g.codes.some(c => c.toUpperCase() === code.toUpperCase())) g.codes.push(code);
            g.names.push(name);
        }
        const clashes = [...byField.values()].filter(g => g.names.length > 1);
        if (clashes.length) {
            toast(trf('Одно поле анализатора выбрано у нескольких показателей: {list}. Прибор заполнит только первый — выберите каждому своё поле.',
                { list: clashes.map(g => g.names.join(', ') + ' (' + g.codes.join(' / ') + ')').join('; ') }), 'fail');
            return;
        }
        // LIS_REAL_ANALYZERS_V1 (ревью R6, п. 1) — адрес, порт или эпоха кодов
        // прибора панели сменились, пока окно было открыто («Изменить» в
        // «Анализаторах»): подтверждения в этом окне даны для прежнего адреса.
        // База их и так не примет (эпоха), но сохранять их незачем — человек
        // обновит страницу и подтвердит заново. Только у BS-200 и неизвестной
        // модели: у кодов производителя адрес номеров тестов не меняет.
        const devId = Number(fields.device_id || (state.selected && state.selected.device_id)) || null;   // прибор панели (выбор держит p.device_id)
        if (devId && (!deviceProfile(devId) || perInstrumentModel(devId))) {
            const seen = state.devices.find(x => x.id === devId);
            const { data: fresh, error: freshErr } = await supabase.from('lab_devices').select('id, host, port, code_epoch').eq('id', devId);
            const now = (fresh || []).find(x => Number(x.id) === devId);
            // Ревью R7, п. 3 — как у триггера адреса (мигр. 233): первый адрес
            // или порт, дописанный строке без них (находка), — не смена; отказ —
            // эпоха другая или адрес/порт сменились с непустого.
            const host = (d) => String(d.host == null ? '' : d.host).trim().toLowerCase();
            const changed = (a, b) => Number(a.code_epoch || 0) !== Number(b.code_epoch || 0)
                || (host(a) !== '' && host(a) !== host(b)) || (a.port != null && Number(a.port) !== Number(b.port));
            if (!freshErr && seen && now && changed(seen, now)) { toast(tr(ADDRESS_CHANGED), 'fail'); return; }
        }
        const p = state.selected;
        // LAB_PANEL_SAFE_SAVE_V1 — страховка от записи чужих показателей.
        //
        // Если в редакторе лежат показатели ДРУГОЙ панели (гонка выше или
        // любой будущий её вариант), сохранение уничтожило бы нормы этой
        // панели молча. Лучше отказать и попросить открыть панель заново.
        // LAB_PANEL_DEDUP_V1 — проверка стоит ДО записи: раньше она шла после
        // правки lab_panels, и отказ оставлял шапку панели уже переписанной.
        if (p.id && state.rowsPanelId != null && state.rowsPanelId !== p.id) {
            toast('Показатели в редакторе принадлежат другой панели — откройте панель заново.', 'fail');
            return;
        }
        try {
            const row = { name: fields.name, modality: fields.modality, has_narrative: fields.has_narrative, service_id: fields.service_id, active: fields.active, device_id: fields.device_id };   // LIS_INGEST_V1 — device_id
            // LAB_PANEL_DEDUP_V1 — панель и показатели уходят ОДНИМ вызовом, и
            // сервер пишет их одной транзакцией (rpc/lab-panels.js): правка или
            // новая панель, вставка строк, удаление ВСЕХ остальных строк этой
            // панели. Прежние три запроса через /api/db (прочитать старые id,
            // вставить, удалить прочитанные) при двух сохранениях подряд, пока
            // сервер отвечал на первое, оставляли строки обоих — так панель
            // получала каждый показатель дважды и трижды. Вставка по-прежнему
            // идёт раньше удаления (триггер мигр. 233), а ошибка любого шага
            // откатывает всё — прежние нормы целы.
            const panel = { id: p.id || null, ...row };
            if (!p.id) { panel.core_panel_id = p.core_panel_id || null; panel.code = p.code || null; }
            const ins = state.rows.filter(r => (r.name || '').trim()).map((r) => ({
                code: r.code || null, name: r.name.trim(), unit: r.unit || null,
                value_type: r.value_type || 'numeric', value_options: (r.value_options || '').trim() || null, decimals: Number(r.decimals) || 0,
                ref_low: r.ref_low, ref_high: r.ref_high, ref_text: r.ref_text || null,
                ref_low_m: r.ref_low_m, ref_high_m: r.ref_high_m, ref_low_f: r.ref_low_f, ref_high_f: r.ref_high_f,
                group_label: (r.group_label || '').trim() || null,   // порядок строк = sort_order (ставит сервер)
                ref_ranges: normRanges(r).length ? normRanges(r) : null,   // LAB_MULTI_REF_V1
                // LIS_INGEST_V1 — сопоставление с полем анализатора. Приём
                // применяет ТОЛЬКО подтверждённые строки, поэтому флаг едет в
                // базу вместе с кодом, а не выводится там заново.
                device_code: (r.device_code || '').trim(),
                device_code_confirmed: r.device_code_confirmed ? 1 : 0,
                // LIS_REAL_ANALYZERS_V1 (ревью R4, п. A) — для какого прибора
                // подтверждено (последнее слово — у триггера мигр. 233).
                // Ревью R5, п. 2 — подтверждено без отметки (до обновления, копия
                // такой строки) — 0: «ни для какого прибора», и база так и пишет;
                // без него вставка искала бы отметку у прежней строки. Копия
                // панели («Копировать») идёт этим же путём — отметки как есть.
                device_code_confirmed_device_id: r.device_code_confirmed
                    ? (r.device_code_confirmed_device_id != null ? Number(r.device_code_confirmed_device_id) : 0) : null,
                // Ревью R6, п. 1 — эпоха кодов прибора, при которой подтверждено.
                device_code_confirmed_epoch: r.device_code_confirmed && r.device_code_confirmed_device_id != null && r.device_code_confirmed_epoch != null
                    ? Number(r.device_code_confirmed_epoch) : null,
            }));
            // ref_ranges — колонка из самой первой схемы (мигр. 025), поэтому
            // прежний повтор вставки «без ref_ranges» (LAB_MULTI_REF_V1, база
            // без мигр. 121 облачной сборки) здесь не нужен.
            // LAB_MATRIX_PANEL_V1 — таблица: вид и устройство; показатели соберёт сервер.
            panel.kind = isMatrix ? MATRIX_KIND : '';
            if (isMatrix) panel.matrix = matrixPayload(sel.matrix || editorMatrix(sel));
            const { data, error } = await supabase.rpc('lab_panel_save', { panel, analytes: isMatrix ? [] : ins });
            if (error) throw error;
            toast('Панель сохранена');
            state.selected = { ...p, id: data.id, ...row };
            await reload();
        } catch (e) { toast(trf('Не удалось сохранить: {msg}', { msg: savePanelReason(e, fields) }), 'fail'); }
    }

    // LAB_LINK_REASON_V1 — одна услуга = одна панель (UNIQUE-индекс, миграция
    // 048). Раньше нарушение приходило как «Query failed.», и лаборант видел
    // только то, что сохранить нельзя — без причины и без способа исправить.
    // Теперь сервер отвечает 409 с именем ограничения; переводим его в фразу,
    // которая НАЗЫВАЕТ панель-владельца, потому что действие пользователя —
    // отвязать услугу там или выбрать другую.
    function savePanelReason(e, fields) {
        const msg = (e && e.message) || String(e);
        if (/lab_panels\.service_id/i.test(msg)) {
            const svcId = fields && fields.service_id;
            const owner = state.panels.find(p => String(p.service_id) === String(svcId) && p.id !== (state.selected && state.selected.id));
            const svc = state.services.find(s => String(s.id) === String(svcId));
            return trf('услуга{svc} уже привязана к панели{owner}. Одна услуга может принадлежать только одной панели — отвяжите её там или выберите другую услугу.', { svc: svc ? ' «' + svc.name + '»' : '', owner: owner ? ' «' + owner.name + '»' : '' });
        }
        // LAB_PANEL_DEDUP_V1 — отказ сервера (lab_panel_save) — на языке экрана:
        // слой запросов запомнил его шаблон, tr() его переводит.
        return tr(msg);
    }

    // LAB_PANEL_DEDUP_V1 — «Удалить» удаляет панель ВМЕСТЕ с показателями одной
    // транзакцией на сервере (lab_panel_delete). Прежде удалялась только строка
    // lab_panels, внешний ключ показателей отказывал всегда («Связанная запись…»),
    // и сломанную панель нельзя было ни убрать, ни заменить новой на ту же услугу.
    // Результаты анализов на панель не ссылаются и остаются как были.
    // Ревью L6 — открытые заказы услуги после удаления теряют строки показателей
    // (лист ввода покажет одну строку с названием услуги, прибор не найдёт
    // панель) — вопрос называет, сколько их. Только число; не прочиталось — 0.
    async function openOrdersOf(p) {
        if (p.service_id == null) return 0;
        try {
            const { count, error } = await supabase.from('visit_services').select('id', { count: 'exact', head: true })
                .eq('service_id', p.service_id).in('status', ['added', 'queued', 'collected', 'in_progress', 'resulted']);
            return !error && Number.isFinite(Number(count)) ? Number(count) : 0;
        } catch (_) { return 0; }
    }

    async function removePanel(p) {
        if (!p.id) return;
        // Кнопки гаснут сразу (panelWrite) — и на время вопроса о заказах.
        await panelWrite(async () => {
            const open = await openOrdersOf(p);
            const ask = trf('Удалить панель «{name}» и её показатели?', { name: p.name })
                + (open > 0 ? '\n\n' + trf('Эту услугу ждут открытые заказы: {n}. В листе «Внести результаты» у них останется одна строка с названием услуги, пока на услугу не заведут новую панель.', { n: open }) : '');
            if (!window.confirm(ask)) return;
            try {
                const { error } = await supabase.rpc('lab_panel_delete', { id: p.id });
                if (error) throw error;
                toast('Панель удалена'); state.selected = null; await reload();
            } catch (e) { toast(trf('Не удалось удалить: {msg}', { msg: tr((e && e.message) || String(e)) }), 'fail'); }
        });
    }

    // Paint the loading state BEFORE the first read: an empty list beside an
    // empty editor is indistinguishable from a clinic that has no panels yet.
    paintList();
    paintEditor();
    await reload();
}
