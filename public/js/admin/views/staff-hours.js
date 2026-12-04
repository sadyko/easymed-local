// STAFF_HOURS_V1 (шаг 13) — ЭКРАН «РАБОЧИЕ ЧАСЫ» (#staff-hours).
//
// Владелец: «tab of the users and hours of working in the users section … admin or any user
// (setup roles too) can change the working hours of the doctors, nurses, across the departments».
// Спецификация: docs/specs/2026-11-30-staff-hours-design.md §5.
//
// ВХОДЫ. Полоса вкладок «Список · Рабочие часы» сверху «Сотрудников»; плитка в «Настройки →
// Управление пользователями и сотрудниками»; заведующему без «Настроек» — пункт меню
// «Рабочие часы» (#my-staff-hours пересылает сюда; виден по /api/auth/me staff_hours.view).
//
// ЧТО НА ЭКРАНЕ. Таблица неделей: люди по отделам (руководитель первым), Пн…Вс, «Часов в
// неделю». Режим «Обычный график» — недельный шаблон (клетка открывает окно дня); «По датам» —
// конкретная неделя: отпуск, больничный, выходной, «Другие часы» чипами, сегодняшний столбец
// выделен, клетка открывает исключения человека на эту дату. Галочки строк → «Задать часы
// выбранным», «Скопировать график от…», «Исключение». Каждое сохранение сначала спрашивает
// staff_hours_impact: записи вне новых часов — окно со списком и «Сохранить всё равно»;
// проверить не удалось — «Не удалось проверить записи» и «Сохранить». «Кто менял» — свёрнутая
// панель, журнал грузится при раскрытии.
//
// ПРАВА РЕШАЕТ СЕРВЕР (rpc/staff-hours.js): строка, которую менять нельзя (не свой отдел, человек
// главной клиники в филиале), приходит с editable = false и причиной — клетки не нажимаются
// (aria-disabled), у имени замок с причиной в подсказке.
//
// Как читать часы, решает shared/staff-hours-format.js; логика экрана — staff-hours-logic.js;
// окно дня — staff-hours-day.js. Значки — Icon(), цвета — переменные (.sh-* в admin-views.css).
import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, clear, toast, fmtDateTime } from '../ui.js';
import { tr, trf, getLang } from '../i18n.js';
import { WEEK_KEYS, WEEK_LABELS, EXCEPTION_KINDS, EXCEPTION_LABELS, exceptionProblem, problemText, dayLabel, normalizeDay } from '../../shared/staff-hours-format.js';
import {
  KIND_KEYS, KIND_LABELS, KIND_ONE, NO_DEPARTMENT, filterPeople, groupByDepartment, weekDates, addDays, todayYmd,
  weekTitle, dayText, cellModel, hoursText, impactTitle, personWeekMinutes, personDatesMinutes, upcomingExceptions, exceptionDatesText, daysOf,
} from './staff-hours-logic.js';
import { dayEditor, openDayEditor, openShModal } from './staff-hours-day.js';
import { isRouteAllowed } from '../permissions.js';

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
const READ_ONLY_NOTE = 'Только просмотр: менять часы может администратор, заведующий отделом или тот, кому выдано «Рабочие часы: Изменение».';

const state = {
  mode: 'week',                                   // 'week' — обычный график, 'dates' — по датам
  filters: { department_id: '', kind: '', q: '' },
  weekStart: null,                                // понедельник показанной недели (режим «По датам»)
  data: null, error: '', loaded: null,            // ответ staff_hours_list и его отрезок дат
  selected: new Set(),
  logOpen: false, log: null, logError: '',
};
let refs = {};

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args || {});
  if (error) throw error;
  return data;
}
const errText = (e) => (e && e.message) || tr('Не удалось.');

/** Полоса вкладок «Список · Рабочие часы» — общая для «Сотрудников» и этого экрана. */
export function staffSectionTabs(active, onNavigate) {
  const go = (view) => () => {
    if (typeof onNavigate === 'function') onNavigate(view);
    else if (typeof location !== 'undefined') location.hash = '#' + view;
  };
  const tab = (view, label, on) => h('button', {
    class: 'tab' + (on ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': on ? 'true' : 'false',
    'data-sh-tab': view, onclick: on ? null : go(view),
  }, tr(label));
  return h('div', { class: 'tabs sh-tabs', role: 'tablist', 'aria-label': 'Сотрудники' },
    tab('employees', 'Список', active === 'employees'),
    tab('staff-hours', 'Рабочие часы', active === 'staff-hours'));
}

// ---------------------------------------------------------------------------
// Вход
// ---------------------------------------------------------------------------
/**
 * @param {object} container
 * @param {{ onNavigate?: Function, onShow?: Function, today?: string|Function }} [ctx]
 *   today — 'YYYY-MM-DD' или функция, его отдающая (для проверок; иначе часы компьютера);
 *   onShow — оболочка зовёт fn, когда панель из кэша показали снова.
 */
export async function renderStaffHours(container, { onNavigate = null, onShow = null, today = null } = {}) {
  clear(container);
  const root = h('div', { class: 'fade-in sh-page' });
  container.appendChild(root);
  refs = { root, onNavigate, todayArg: today };
  refs.today = todayNow();
  // Вход на экран — всегда с чистого листа: обычный график, эта неделя, без фильтров и выбора.
  state.mode = 'week';
  state.filters = { department_id: '', kind: '', q: '' };
  state.weekStart = weekDates(refs.today)[0];
  state.selected = new Set();
  state.logOpen = false; state.log = null; state.logError = '';
  // Ревью 3 — панель лежит в кэше оболочки и показывается снова без перерисовки (admin.js
  // navigate): часы, изменённые тем временем карточкой сотрудника, и наступивший день не
  // были бы видны. Показ панели — данные перечитываются; режим, неделя, фильтры остаются.
  if (typeof onShow === 'function') onShow(() => { if (refs.root === root) reload(); });
  await load();
  paint();
}

/** Сегодня: из ctx (проверки) или по часам компьютера — заново при каждом чтении (ревью 3). */
function todayNow() {
  const t = typeof refs.todayArg === 'function' ? refs.todayArg() : refs.todayArg;
  return t || todayYmd();
}

/** Отрезок дат, который нужен экрану: показанная неделя и год вперёд (ближайшие исключения). */
function wantedPeriod() {
  const from = state.weekStart < refs.today ? state.weekStart : refs.today;
  const end = addDays(state.weekStart, 6);
  const year = addDays(refs.today, 365);
  return { from, to: end > year ? end : year };
}

// Ревью 3 — номер последнего запроса списка: быстрые ‹ › шлют несколько запросов, и ответ,
// опоздавший на щелчок, затёр бы ответ на следующий (не та неделя исключений). Ответ не на
// последний запрос отбрасывается; load() отвечает false — рисует тот, кто спросил последним.
let loadSeq = 0;
async function load() {
  refs.today = todayNow();   // ревью 3: экран, открытый вчера, не держит вчерашнее «сегодня»
  const period = wantedPeriod();
  const seq = ++loadSeq;
  try {
    const data = await rpc('staff_hours_list', period);
    if (seq !== loadSeq) return false;
    state.data = data;
    state.loaded = period;
    state.error = '';
  } catch (e) {
    if (seq !== loadSeq) return false;
    state.data = null; state.error = errText(e);
  }
  return true;
}

const people = () => (state.data && state.data.people) || [];
const personById = (id) => people().find((p) => Number(p.id) === Number(id)) || null;
const canEditSome = () => people().some((p) => p.editable);

// ---------------------------------------------------------------------------
// Экран
// ---------------------------------------------------------------------------
function paint() {
  const root = refs.root;
  clear(root);
  if (isRouteAllowed('employees')) root.appendChild(staffSectionTabs('staff-hours', refs.onNavigate));
  root.appendChild(PageHead({
    title: 'Рабочие часы',
    subtitle: 'График работы сотрудников по отделам: смены, ночные дежурства, отпуска и больничные.',
  }));
  if (!state.data) {
    root.appendChild(h('div', { class: 'card' }, h('div', { class: 'empty' },
      trf('Не удалось загрузить рабочие часы: {msg}', { msg: tr(state.error) }),
      h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => { await load(); paint(); } }, 'Повторить')))));
    return;
  }
  refs.toolbar = h('div', { class: 'sh-toolbar' });
  refs.bulk = h('div', { class: 'sh-bulk', role: 'region', 'aria-label': 'Выбранные сотрудники' });
  refs.tableHost = h('div', { class: 'sh-scroll' });
  root.appendChild(h('div', { class: 'card sh-card' },
    refs.toolbar,
    canEditSome() ? null : h('div', { class: 'sh-note' }, Icon('Lock', { size: 14 }), h('span', null, READ_ONLY_NOTE)),
    refs.bulk,
    refs.tableHost));
  root.appendChild(logPanel());
  paintToolbar();
  paintTable();
}

function paintToolbar() {
  const bar = refs.toolbar;
  clear(bar);
  const f = state.filters;
  const deps = (state.data.departments || []).slice();
  const hasNoDep = people().some((p) => p.department_id == null);
  const depSel = h('select', { id: 'sh-f-dep', 'data-sh': 'fDep', onchange: (e) => { f.department_id = e.target.value; paintTable(); } },
    h('option', { value: '' }, 'Все отделы'),
    ...deps.map((d) => h('option', { value: String(d.id) }, d.name)),
    hasNoDep ? h('option', { value: 'none' }, NO_DEPARTMENT) : null);
  depSel.value = f.department_id;
  const kindSel = h('select', { id: 'sh-f-kind', 'data-sh': 'fKind', onchange: (e) => { f.kind = e.target.value; paintTable(); } },
    h('option', { value: '' }, 'Все'),
    ...KIND_KEYS.map((k) => h('option', { value: k }, KIND_LABELS[k])));
  kindSel.value = f.kind;
  const search = h('input', { type: 'search', id: 'sh-f-q', 'data-sh': 'fQ', placeholder: 'Поиск по имени', autocomplete: 'off' });
  search.value = f.q;
  search.addEventListener('input', (e) => { f.q = e.target.value; paintTable(); });
  const tool = (forId, label, control) => h('div', { class: 'sh-tool' }, h('label', { for: forId }, label), control);
  const modeBtn = (mode, label) => h('button', {
    type: 'button', class: state.mode === mode ? 'on' : '', 'aria-pressed': state.mode === mode ? 'true' : 'false', 'data-sh-mode': mode,
    onclick: () => { if (state.mode === mode) return; state.mode = mode; paintToolbar(); paintTable(); focusMode(mode); },
  }, tr(label));
  bar.appendChild(tool('sh-f-dep', 'Отдел', depSel));
  bar.appendChild(tool('sh-f-kind', 'Должность', kindSel));
  bar.appendChild(h('div', { class: 'sh-tool sh-tool-q' }, h('label', { for: 'sh-f-q' }, 'Поиск'), search));
  bar.appendChild(h('div', { class: 'segmented sh-mode', role: 'group', 'aria-label': 'Вид таблицы' },
    modeBtn('week', 'Обычный график'), modeBtn('dates', 'По датам')));
  if (state.mode === 'dates') {
    const dates = weekDates(state.weekStart);
    bar.appendChild(h('div', { class: 'sh-week', role: 'group', 'aria-label': 'Неделя' },
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'aria-label': 'Предыдущая неделя', title: 'Предыдущая неделя', onclick: () => shiftWeek(-7) }, Icon('ChevronLeft', { size: 14 })),
      h('span', { class: 'sh-week-title', 'data-sh': 'weekTitle', 'aria-live': 'polite' }, weekTitle(dates, getLang(), refs.today)),
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'aria-label': 'Следующая неделя', title: 'Следующая неделя', onclick: () => shiftWeek(7) }, Icon('ChevronRight', { size: 14 })),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { refs.today = todayNow(); state.weekStart = weekDates(refs.today)[0]; afterWeekChange(); } }, 'Сегодня')));
  }
  refs.count = h('span', { class: 'sh-count', 'aria-live': 'polite' });
  bar.appendChild(refs.count);
}

function focusMode(mode) {
  const btn = walkFind(refs.toolbar, (e) => e.getAttribute && e.getAttribute('data-sh-mode') === mode);
  if (btn && typeof btn.focus === 'function') btn.focus();
}
function walkFind(node, pred) {
  if (!node) return null;
  if (pred(node)) return node;
  for (const c of node.children || []) { const r = walkFind(c, pred); if (r) return r; }
  return null;
}

async function shiftWeek(days) {
  state.weekStart = addDays(state.weekStart, days);
  await afterWeekChange();
}
async function afterWeekChange() {
  const need = wantedPeriod();
  if (!state.loaded || need.from < state.loaded.from || need.to > state.loaded.to) {
    if (!(await load())) return;   // спросили ещё раз — рисует последний
  }
  if (!state.data) { paint(); return; }
  paintToolbar();
  paintTable();
}

// ---------------------------------------------------------------------------
// Таблица
// ---------------------------------------------------------------------------
function visiblePeople() {
  return filterPeople(people(), state.filters);
}

function paintTable() {
  const host = refs.tableHost;
  clear(host);
  const shown = visiblePeople();
  // Выбор — только среди показанных и тех, кого можно менять.
  const editableShown = new Set(shown.filter((p) => p.editable).map((p) => Number(p.id)));
  for (const id of [...state.selected]) if (!editableShown.has(id)) state.selected.delete(id);
  const total = people().length;
  if (refs.count) refs.count.textContent = shown.length === total ? trf('Сотрудников: {n}', { n: total }) : trf('{n} из {max}', { n: shown.length, max: total });
  if (!shown.length) {
    refs.rowBoxes = new Map(); refs.allBox = null;
    paintBulk();
    host.appendChild(h('div', { class: 'sh-empty' }, total ? 'Сотрудников по этим фильтрам нет.' : 'Сотрудников пока нет.'));
    return;
  }
  const dated = state.mode === 'dates';
  const dates = dated ? weekDates(state.weekStart) : null;
  const selectable = canEditSome();
  // Галочки меняют выбор НА МЕСТЕ (syncSelection), без перерисовки таблицы: иначе фокус
  // клавиатуры терялся бы на каждом пробеле.
  refs.rowBoxes = new Map();
  refs.editableShown = editableShown;
  const allBox = selectable ? h('input', { type: 'checkbox', 'data-sh': 'selAll', 'aria-label': 'Выбрать всех в списке' }) : null;
  refs.allBox = allBox;
  if (allBox) {
    allBox.disabled = editableShown.size === 0;
    allBox.addEventListener('change', () => {
      if (allBox.checked) for (const id of editableShown) state.selected.add(id);
      else for (const id of editableShown) state.selected.delete(id);
      syncSelection();
    });
  }
  const head = h('tr', null,
    h('th', { class: 'sh-name', scope: 'col' }, h('span', { class: 'sh-person' }, allBox, h('span', null, 'Сотрудник'))),
    ...WEEK_KEYS.map((k, i) => h('th', {
      class: 'sh-day-h' + (dated && dates[i] === refs.today ? ' sh-today' : ''), scope: 'col',
      ...(dated && dates[i] === refs.today ? { 'aria-current': 'date' } : {}),
    }, WEEK_LABELS[k], dated ? h('span', { class: 'sh-day-date' }, String(Number(dates[i].slice(8, 10)))) : null)),
    h('th', { class: 'sh-total-h', scope: 'col' }, 'Часов в неделю'));
  const tbody = h('tbody');
  for (const g of groupByDepartment(shown)) {
    tbody.appendChild(h('tr', { class: 'sh-group' },
      h('th', { colspan: String(WEEK_KEYS.length + 2), scope: 'colgroup' },
        h('span', { class: 'sh-group-title' }, g.title, h('span', { class: 'sh-group-n' }, String(g.people.length))))));
    for (const p of g.people) tbody.appendChild(personRow(p, dates));
  }
  host.appendChild(h('table', { class: 'sh-table', 'data-sh': 'table' },
    h('thead', null, head), tbody));
  syncSelection();
}

/** Галочки строк, «Выбрать всех» и панель выбранных — по state.selected. */
function syncSelection() {
  for (const [id, box] of refs.rowBoxes || []) box.checked = state.selected.has(id);
  const all = refs.allBox;
  if (all) {
    const ids = [...(refs.editableShown || [])];
    const n = ids.filter((id) => state.selected.has(id)).length;
    all.checked = n > 0 && n === ids.length;
    all.indeterminate = n > 0 && n < ids.length;
  }
  paintBulk();
}

function personRow(p, dates) {
  const locked = !p.editable;
  const reason = p.locked_reason || READ_ONLY_NOTE;
  const box = canEditSome() ? h('input', { type: 'checkbox', 'data-sh': 'sel', 'aria-label': trf('Выбрать: {name}', { name: p.name }) }) : null;
  if (box) {
    box.checked = state.selected.has(Number(p.id));
    box.disabled = locked;
    box.addEventListener('change', () => { if (box.checked) state.selected.add(Number(p.id)); else state.selected.delete(Number(p.id)); syncSelection(); });
    if (!locked) refs.rowBoxes.set(Number(p.id), box);
  }
  const meta = h('span', { class: 'sh-person-meta' },
    h('span', { class: 'sh-tag' }, KIND_ONE[p.kind] || KIND_ONE.other),
    p.is_head ? h('span', { class: 'sh-tag sh-tag-head', 'data-sh': 'head' }, 'Руководитель') : null,
    p.specialty ? h('span', { class: 'sh-spec' }, p.specialty) : null,
    locked ? h('span', { class: 'sh-lock', role: 'img', 'aria-label': reason, title: reason, 'data-sh': 'lock' }, Icon('Lock', { size: 13 })) : null);
  const xBtn = h('button', {
    class: 'btn btn-ghost btn-sm sh-row-act', type: 'button', 'data-sh': 'rowExceptions',
    'aria-label': trf('Исключения: {name}', { name: p.name }), title: trf('Исключения: {name}', { name: p.name }),
    onclick: (e) => openPersonExceptions(p, { anchor: e.currentTarget }),
  }, Icon('Calendar', { size: 14 }));
  const row = h('tr', { class: 'sh-row' + (locked ? ' is-locked' : ''), 'data-sh-person': String(p.id) },
    h('th', { class: 'sh-name', scope: 'row' },
      h('span', { class: 'sh-person' }, box,
        h('span', { class: 'sh-person-main' }, h('span', { class: 'sh-person-name' }, p.name), meta),
        xBtn)));
  WEEK_KEYS.forEach((k, i) => row.appendChild(dayCell(p, k, dates ? dates[i] : null, locked, reason)));
  // Ревью 3 — «По датам» считает показанную неделю (отпуск — 0, «Другие часы» — свои часы).
  const min = dates ? personDatesMinutes(p, dates, (state.data && state.data.exceptions) || []) : personWeekMinutes(p);
  row.appendChild(h('td', { class: 'sh-total' + (p.hours_set === false ? ' is-unset' : '') }, hoursText(min, tr, getLang())));
  return row;
}

function dayCell(p, key, ymd, locked, reason) {
  const exceptions = (state.data && state.data.exceptions) || [];
  const m = cellModel(p, key, ymd, exceptions, tr);
  const chipLabel = m.chip ? tr(EXCEPTION_LABELS[m.chip]) : '';
  const spoken = [m.text || chipLabel, m.text && m.chip ? chipLabel : '', m.sub].filter(Boolean).join(', ');
  const btn = h('button', {
    type: 'button', class: 'sh-cell-btn', 'data-sh': 'cell', 'data-day': key,
    'aria-label': trf('{day}, {name}: {hours}', { day: tr(WEEK_LABELS[key]), name: p.name, hours: spoken }),
    ...(locked ? { 'aria-disabled': 'true', title: reason } : {}),
    onclick: (e) => { if (!locked) onCellClick(p, key, ymd, e.currentTarget); },
  },
    m.chip ? h('span', { class: 'sh-chip sh-chip-' + m.chip }, chipLabel) : null,
    m.text ? h('span', { class: 'sh-cell-time' }, m.text) : null,
    m.sub ? h('span', { class: 'sh-cell-sub' + (m.night ? ' sh-chip sh-chip-night' : '') }, m.sub) : null);
  const td = h('td', { class: 'sh-cell' + (m.off ? ' is-off' : '') + (m.unset ? ' is-unset' : '') + (ymd && ymd === refs.today ? ' sh-today' : '') }, btn);
  return td;
}

async function onCellClick(p, key, ymd, anchor) {
  refs.lastPersonId = p.id;
  if (ymd) { openPersonExceptions(p, { anchor, date: ymd }); return; }
  const got = await openDayEditor(anchor, {
    title: trf('{day} · {name}', { day: tr(WEEK_LABELS[key]), name: p.name }),
    value: (p.week || {})[key], weekdaysOption: WEEKDAYS.includes(key),
  });
  if (!got) return;
  await saveWeek([Number(p.id)], got.allWeekdays ? daysOf(got.entry, WEEKDAYS) : { [key]: got.entry }, anchor);
}

// ---------------------------------------------------------------------------
// Выбранные строки
// ---------------------------------------------------------------------------
function paintBulk() {
  const bar = refs.bulk;
  if (!bar) return;
  clear(bar);
  const n = state.selected.size;
  bar.hidden = n === 0;
  if (!n) return;
  bar.appendChild(h('span', { class: 'sh-bulk-count', 'data-sh': 'bulkCount' }, trf('Выбрано: {n}', { n })));
  bar.appendChild(h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-sh': 'bulkHours', onclick: (e) => openBulkHours(e.currentTarget) }, Icon('Clock', { size: 14 }), ' ', tr('Задать часы выбранным')));
  bar.appendChild(h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-sh': 'bulkCopy', onclick: (e) => openCopyFrom(e.currentTarget) }, Icon('Copy', { size: 14 }), ' ', tr('Скопировать график от…')));
  bar.appendChild(h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-sh': 'bulkException', onclick: (e) => openExceptionDialog([...state.selected].map(personById).filter(Boolean), { anchor: e.currentTarget }) }, Icon('Calendar', { size: 14 }), ' ', tr('Исключение')));
  bar.appendChild(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { state.selected.clear(); syncSelection(); } }, 'Снять выбор'));
}

/** «Задать часы выбранным»: дни недели + окно дня. */
function openBulkHours(anchor) {
  const ids = [...state.selected];
  const m = openShModal({ title: trf('Часы для выбранных: {n}', { n: ids.length }), icon: 'Clock', width: 480, returnFocus: anchor });
  const picks = {};
  const daysBox = h('div', { class: 'sh-pills', role: 'group', 'aria-label': 'Дни недели' });
  for (const k of WEEK_KEYS) {
    const id = 'sh-bd-' + k;
    const cb = h('input', { type: 'checkbox', id, 'data-sh': 'bulkDay-' + k });
    cb.checked = WEEKDAYS.includes(k);
    picks[k] = cb;
    daysBox.appendChild(h('span', { class: 'sh-pill' }, cb, h('label', { for: id }, WEEK_LABELS[k])));
  }
  const alert = h('div', { class: 'sh-day-err', role: 'alert' });
  alert.hidden = true;
  const ed = dayEditor({ footer: false, value: { enabled: true, from: '09:00', to: '18:00' } });
  m.body.appendChild(h('div', { class: 'sh-field-group' }, h('div', { class: 'sh-field-label' }, 'Дни недели'), daysBox));
  m.body.appendChild(ed.node);
  m.body.appendChild(alert);
  m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Отмена'));
  m.foot.appendChild(h('span', { class: 'grow' }));
  m.foot.appendChild(h('button', {
    class: 'btn btn-primary', type: 'button', 'data-sh': 'bulkSave',
    onclick: async () => {
      const keys = WEEK_KEYS.filter((k) => picks[k].checked);
      alert.hidden = !!keys.length;
      alert.textContent = keys.length ? '' : tr('Не выбраны дни.');
      if (!keys.length) return;
      const r = ed.read();
      if (!ed.submit()) return;
      m.close();
      await saveWeek(ids, daysOf(r.entry, keys), anchor);
    },
  }, Icon('Check', { size: 14 }), ' ', tr('Сохранить')));
}

/** «Скопировать график от…»: чей график — выбранным. */
function openCopyFrom(anchor) {
  const targets = [...state.selected];
  const m = openShModal({ title: 'Скопировать график от…', icon: 'Copy', width: 480, returnFocus: anchor });
  const pool = people().slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru'));
  const sel = h('select', { id: 'sh-copy-src', 'data-sh': 'copySrc' },
    h('option', { value: '' }, '—'),
    ...pool.map((p) => h('option', { value: String(p.id) }, p.department ? `${p.name} · ${p.department}` : p.name)));
  const preview = h('div', { class: 'sh-preview', 'aria-live': 'polite' });
  const paintPreview = () => {
    clear(preview);
    const src = personById(sel.value);
    if (!src) return;
    for (const k of WEEK_KEYS) {
      const c = cellModel(src, k, null, [], tr);
      preview.appendChild(h('div', { class: 'sh-preview-row' }, h('span', { class: 'sh-wk-day' }, WEEK_LABELS[k]),
        h('span', { class: c.off ? 'muted' : '' }, c.text), c.sub ? h('span', { class: 'sh-wk-sub' }, c.sub) : null));
    }
  };
  sel.addEventListener('change', paintPreview);
  m.body.appendChild(h('div', { class: 'field' }, h('label', { for: 'sh-copy-src' }, 'Чей график скопировать'), sel));
  m.body.appendChild(h('p', { class: 'muted sh-hint' }, trf('График выбранных ({n}) станет таким же, как у этого сотрудника.', { n: targets.length })));
  m.body.appendChild(preview);
  m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Отмена'));
  m.foot.appendChild(h('span', { class: 'grow' }));
  const copyBtn = h('button', {
    class: 'btn btn-primary', type: 'button', 'data-sh': 'copySave',
    onclick: async () => {
      const shown = personById(sel.value);
      if (!shown) { toast('Выберите сотрудника.', 'fail'); return; }
      const ids = targets.filter((id) => id !== Number(shown.id));
      if (!ids.length) { toast('Выберите сотрудников.', 'fail'); return; }
      // Ревью 3 — копируется неделя источника, какой она хранится СЕЙЧАС: показанная могла
      // устареть (карточка сотрудника, другой компьютер). Не прочиталась — не копируем.
      copyBtn.disabled = true;
      let src;
      try { src = await freshPerson(shown.id); } catch (e) { copyBtn.disabled = false; toast(errText(e), 'fail'); return; }
      if (!src) { copyBtn.disabled = false; toast('Сотрудник не найден.', 'fail'); return; }
      m.close();
      const days = Object.fromEntries(WEEK_KEYS.map((k) => [k, normalizeDay((src.week || {})[k])]));
      await saveWeek(ids, days, anchor);
    },
  }, Icon('Copy', { size: 14 }), ' ', tr('Скопировать'));
  m.foot.appendChild(copyBtn);
}

/** Сотрудник, каким его отдаёт сервер сейчас (неделя без исключений), или null. */
async function freshPerson(id) {
  const data = await rpc('staff_hours_list', {});
  return ((data && data.people) || []).find((p) => Number(p.id) === Number(id)) || null;
}

// ---------------------------------------------------------------------------
// Сохранение недели: сначала — какие записи окажутся вне новых часов
// ---------------------------------------------------------------------------
async function checkImpact(args) {
  try { return await rpc('staff_hours_impact', args); } catch { return { failed: true, count: 0, items: [] }; }
}

/**
 * Окно о записях вне новых часов. true — сохранять.
 * many — меняют нескольких людей: колонка «Сотрудник» (ревью 3 — даже если все записи у
 * одного из них: иначе не видно, чьи записи переносить).
 */
function confirmImpact(impact, { many = false } = {}) {
  if (!impact.failed && !(impact.count > 0)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let answer = false;
    const title = impact.failed ? tr('Не удалось проверить записи') : impactTitle(impact.count, tr, getLang());
    const m = openShModal({ title, icon: 'Warning', width: 640, z: 170, onClose: () => resolve(answer) });
    if (impact.failed) {
      m.body.appendChild(h('p', { class: 'sh-hint' }, 'Записи вне новых часов проверить не удалось. Сохранить без проверки?'));
    } else {
      m.body.appendChild(h('p', { class: 'sh-hint' }, 'Записи останутся на месте — их перенесёт регистратура. Сохранить новые часы?'));
      const items = impact.items || [];
      const withPatient = items.some((i) => 'patient' in i);
      m.body.appendChild(h('div', { class: 'sh-scroll sh-impact' }, h('table', { class: 'list', 'data-sh': 'impactTable' },
        h('thead', null, h('tr', null, h('th', null, 'Дата'), h('th', null, 'Время'), many ? h('th', null, 'Сотрудник') : null, h('th', null, 'Услуга'), withPatient ? h('th', null, 'Пациент') : null)),
        h('tbody', null, ...items.map((i) => h('tr', null,
          h('td', null, dayText(i.date, getLang(), refs.today)), h('td', { class: 'num' }, i.time),
          many ? h('td', null, document.createTextNode(i.person || '')) : null,
          h('td', null, document.createTextNode(i.service || '—')),
          withPatient ? h('td', null, document.createTextNode(i.patient || '—')) : null))))));
      if (impact.count > items.length) m.body.appendChild(h('p', { class: 'muted sh-hint' }, trf('Показаны первые {n}.', { n: items.length })));
    }
    m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Отмена'));
    m.foot.appendChild(h('span', { class: 'grow' }));
    m.foot.appendChild(h('button', { class: 'btn btn-primary', type: 'button', 'data-sh': 'impactGo', onclick: () => { answer = true; m.close(); } },
      tr(impact.failed ? 'Сохранить' : 'Сохранить всё равно')));
  });
}

async function saveWeek(ids, days, anchor = null) {
  const impact = await checkImpact({ user_ids: ids, days });
  if (!(await confirmImpact(impact, { many: ids.length > 1 }))) return false;
  try {
    await rpc('staff_hours_save', { user_ids: ids, days, impact_count: impact.failed ? 0 : (impact.count || 0) });
  } catch (e) {
    toast(errText(e), 'fail');
    return false;
  }
  toast(ids.length > 1 ? trf('Часы сохранены у сотрудников: {n}.', { n: ids.length }) : tr('Часы сохранены.'), 'ok');
  state.selected.clear();   // сделанное массовое изменение не повторяется вторым нажатием
  await reload(anchor);
  return true;
}

async function reload(anchor = null) {
  if (!(await load())) return;   // спросили ещё раз — рисует последний
  state.log = null;
  if (!state.data) { paint(); return; }
  paintToolbar();
  paintTable();
  if (state.logOpen) paintLogBody();
  // Фокус — на ту же клетку новой таблицы (кнопка старой ушла вместе с таблицей).
  if (anchor && anchor.getAttribute) {
    const row = anchor.getAttribute('data-day');
    const pid = refs.lastPersonId;
    if (row && pid) {
      const tr0 = walkFind(refs.tableHost, (e) => e.getAttribute && e.getAttribute('data-sh-person') === String(pid));
      const btn = tr0 && walkFind(tr0, (e) => e.getAttribute && e.getAttribute('data-day') === row);
      if (btn && typeof btn.focus === 'function') btn.focus();
    }
  }
}

// ---------------------------------------------------------------------------
// Исключения: отпуск, больничный, выходной, другие часы
// ---------------------------------------------------------------------------
/** Исключения человека: ближайшие с «Отменить» и «Добавить исключение». */
function openPersonExceptions(p, { anchor = null, date = null } = {}) {
  refs.lastPersonId = p.id;
  const m = openShModal({ title: trf('Исключения: {name}', { name: p.name }), icon: 'Calendar', width: 520, returnFocus: anchor });
  const list = upcomingExceptions((state.data && state.data.exceptions) || [], p.id, refs.today);
  const host = h('div', { class: 'sh-xlist', 'data-sh': 'xlist' });
  if (!list.length) host.appendChild(h('p', { class: 'muted sh-hint' }, 'Ближайших исключений нет.'));
  for (const x of list) {
    host.appendChild(h('div', { class: 'sh-x-row', 'data-sh': 'xrow' },
      h('span', { class: 'sh-chip sh-chip-' + x.kind }, EXCEPTION_LABELS[x.kind]),
      h('span', { class: 'sh-x-dates' }, exceptionDatesText(x, getLang())),
      x.kind === 'hours' && x.hours ? h('span', { class: 'sh-x-hours' }, tr(dayLabel(x.hours))) : null,
      x.note ? h('span', { class: 'sh-x-note muted' }, document.createTextNode(x.note)) : null,
      h('span', { class: 'grow' }),
      p.editable ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-sh': 'xcancel', onclick: () => cancelException(p, x, m) }, Icon('X', { size: 13 }), ' ', tr('Отменить')) : null));
  }
  m.body.appendChild(host);
  if (!p.editable && p.locked_reason) m.body.appendChild(h('p', { class: 'muted sh-hint' }, Icon('Lock', { size: 13 }), ' ', tr(p.locked_reason)));
  m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Закрыть'));
  if (p.editable) {
    m.foot.appendChild(h('span', { class: 'grow' }));
    m.foot.appendChild(h('button', {
      class: 'btn btn-primary', type: 'button', 'data-sh': 'xadd',
      onclick: () => { m.close(); openExceptionDialog([p], { anchor, date }); },
    }, Icon('Plus', { size: 14 }), ' ', tr('Добавить исключение')));
  }
}

async function cancelException(p, x, parent) {
  const ok = await askConfirm({
    title: 'Отменить исключение',
    text: trf('Отменить «{kind}» {dates}?', { kind: tr(EXCEPTION_LABELS[x.kind]), dates: exceptionDatesText(x, getLang()) }),
    okLabel: 'Отменить исключение',
  });
  if (!ok) return;
  try {
    await rpc('staff_hours_exception_cancel', { id: x.id });
  } catch (e) { toast(errText(e), 'fail'); return; }
  toast('Исключение отменено.', 'ok');
  parent.close();
  await reload();
  const fresh = personById(p.id);
  if (fresh) openPersonExceptions(fresh);
}

function askConfirm({ title, text, okLabel }) {
  return new Promise((resolve) => {
    let answer = false;
    const m = openShModal({ title: tr(title), icon: 'Warning', width: 440, z: 180, onClose: () => resolve(answer) });
    m.body.appendChild(h('p', { class: 'sh-hint' }, text));
    m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Назад'));
    m.foot.appendChild(h('span', { class: 'grow' }));
    m.foot.appendChild(h('button', { class: 'btn btn-danger', type: 'button', 'data-sh': 'confirmOk', onclick: () => { answer = true; m.close(); } }, tr(okLabel)));
  });
}

/** Новое исключение одному или нескольким сотрудникам. */
function openExceptionDialog(list, { anchor = null, date = null, kind = 'vacation' } = {}) {
  const persons = (list || []).filter(Boolean);
  if (!persons.length) { toast('Выберите сотрудников.', 'fail'); return; }
  const m = openShModal({ title: 'Новое исключение', icon: 'Calendar', width: 520, returnFocus: anchor });
  const start = date || refs.today;
  let curKind = EXCEPTION_KINDS.includes(kind) ? kind : 'vacation';
  const kinds = h('div', { class: 'sh-pills', role: 'radiogroup', 'aria-label': 'Вид исключения' });
  const hoursHost = h('div', { class: 'sh-x-hoursbox' });
  const ed = dayEditor({ footer: false, workingToggle: false, value: { enabled: true, from: '09:00', to: '14:00' } });
  hoursHost.appendChild(ed.node);
  const paintKind = () => { hoursHost.hidden = curKind !== 'hours'; };
  for (const k of EXCEPTION_KINDS) {
    const id = 'sh-xk-' + k;
    const r = h('input', { type: 'radio', name: 'sh-xkind', id, value: k, 'data-sh': 'xkind-' + k });
    r.checked = k === curKind;
    r.addEventListener('change', () => { if (r.checked) { curKind = k; paintKind(); } });
    kinds.appendChild(h('span', { class: 'sh-pill' }, r, h('label', { for: id }, EXCEPTION_LABELS[k])));
  }
  const fromIn = h('input', { type: 'date', id: 'sh-x-from', 'data-sh': 'xfrom' });
  const toIn = h('input', { type: 'date', id: 'sh-x-to', 'data-sh': 'xto' });
  fromIn.value = start; toIn.value = start;
  fromIn.addEventListener('change', () => { if (!toIn.value || toIn.value < fromIn.value) toIn.value = fromIn.value; });
  const note = h('input', { type: 'text', id: 'sh-x-note', 'data-sh': 'xnote', maxlength: '300', placeholder: 'Необязательно' });
  const alert = h('div', { class: 'sh-day-err', role: 'alert', 'data-sh': 'xalert' });
  alert.hidden = true;
  const names = persons.map((p) => p.name).join(', ');
  m.body.appendChild(h('p', { class: 'sh-hint' }, h('b', null, persons.length > 1 ? trf('Сотрудники: {n}', { n: persons.length }) : tr('Сотрудник')), ' ', document.createTextNode(names)));
  m.body.appendChild(h('div', { class: 'sh-field-group' }, h('div', { class: 'sh-field-label' }, 'Вид исключения'), kinds));
  m.body.appendChild(h('div', { class: 'sh-dates' },
    h('div', { class: 'field' }, h('label', { for: 'sh-x-from' }, 'С'), fromIn),
    h('div', { class: 'field' }, h('label', { for: 'sh-x-to' }, 'По'), toIn)));
  m.body.appendChild(hoursHost);
  m.body.appendChild(h('div', { class: 'field' }, h('label', { for: 'sh-x-note' }, 'Примечание'), note));
  m.body.appendChild(alert);
  paintKind();
  const saveBtn = h('button', {
    class: 'btn btn-primary', type: 'button', 'data-sh': 'xsave',
    onclick: async () => {
      const hoursRead = curKind === 'hours' ? ed.read() : null;
      const x = { kind: curKind, date_from: fromIn.value, date_to: toIn.value, ...(hoursRead ? { hours: hoursRead.entry } : {}) };
      const problem = (hoursRead && hoursRead.problem) || exceptionProblem(x);
      alert.textContent = problem ? problemText(problem, tr) : '';
      alert.hidden = !problem;
      if (problem) return;
      saveBtn.disabled = true;
      const impact = await checkImpact({ user_ids: persons.map((p) => Number(p.id)), exception: x });
      if (!(await confirmImpact(impact, { many: persons.length > 1 }))) { saveBtn.disabled = false; return; }
      // Ревью 3 — каждому выбранному своя попытка: отказ одному не останавливает остальных
      // (прежде прерывал цикл, а тост отказа затирался тостом успеха). Итог — ОДИН тост;
      // не добавленные остаются выбранными, добавленные из выбора уходят.
      const done = []; const failed = [];
      for (const p of persons) {
        const own = impact.failed ? 0 : (persons.length === 1 ? (impact.count || 0) : (impact.items || []).filter((i) => Number(i.user_id) === Number(p.id)).length);
        try {
          await rpc('staff_hours_exception_add', { user_id: Number(p.id), ...x, ...(note.value.trim() ? { note: note.value.trim() } : {}), impact_count: own });
          done.push(p);
        } catch (e) {
          failed.push({ p, reason: tr(errText(e)) });
        }
      }
      m.close();
      for (const p of done) state.selected.delete(Number(p.id));
      toast(exceptionSummary(persons.length, done, failed), failed.length ? (done.length ? 'warn' : 'fail') : 'ok');
      await reload();
    },
  }, Icon('Check', { size: 14 }), ' ', tr('Сохранить'));
  m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Отмена'));
  m.foot.appendChild(h('span', { class: 'grow' }));
  m.foot.appendChild(saveBtn);
}

/** Итог «Исключения» нескольким: всем — «добавлено», одному не удалось — его имя и причина. */
function exceptionSummary(total, done, failed) {
  if (!failed.length) return done.length > 1 ? trf('Исключение добавлено сотрудникам: {n}.', { n: done.length }) : tr('Исключение добавлено.');
  if (total === 1) return trf('{name}: {msg}', { name: failed[0].p.name, msg: failed[0].reason });
  const list = failed.map((f) => `${f.p.name} — ${f.reason}`).join('; ');
  return trf('Добавлено: {n} из {total}. Не добавлено: {list}', { n: done.length, total, list });
}

// ---------------------------------------------------------------------------
// «Кто менял»
// ---------------------------------------------------------------------------
function logPanel() {
  const bodyId = 'sh-log-body';
  refs.logBody = h('div', { class: 'sh-log-body', id: bodyId });
  refs.logBody.hidden = !state.logOpen;
  const toggle = h('button', {
    class: 'sh-log-toggle', type: 'button', 'aria-expanded': state.logOpen ? 'true' : 'false', 'aria-controls': bodyId, 'data-sh': 'logToggle',
    onclick: async () => {
      state.logOpen = !state.logOpen;
      toggle.setAttribute('aria-expanded', state.logOpen ? 'true' : 'false');
      refs.logBody.hidden = !state.logOpen;
      clear(chev); chev.appendChild(Icon(state.logOpen ? 'ChevronDown' : 'ChevronRight', { size: 14 }));
      if (state.logOpen) await paintLogBody();
    },
  });
  const chev = h('span', { class: 'sh-log-chev', 'aria-hidden': 'true' }, Icon(state.logOpen ? 'ChevronDown' : 'ChevronRight', { size: 14 }));
  toggle.appendChild(chev);
  toggle.appendChild(h('span', null, tr('Кто менял')));
  const card = h('div', { class: 'card sh-log' }, toggle, refs.logBody);
  if (state.logOpen) paintLogBody();
  return card;
}

async function paintLogBody() {
  const body = refs.logBody;
  if (!body) return;
  if (!state.log) {
    clear(body);
    body.appendChild(h('div', { class: 'muted sh-log-empty' }, 'Загрузка…'));
    try { state.log = (await rpc('staff_hours_log', { limit: 50 })).rows || []; state.logError = ''; } catch (e) { state.log = null; state.logError = errText(e); }
  }
  clear(body);
  if (!state.log) { body.appendChild(h('div', { class: 'sh-log-empty' }, trf('Не удалось загрузить журнал: {msg}', { msg: tr(state.logError) }))); return; }
  if (!state.log.length) { body.appendChild(h('div', { class: 'muted sh-log-empty' }, 'Изменений пока не было.')); return; }
  for (const r of state.log) {
    body.appendChild(h('div', { class: 'sh-log-row', 'data-sh': 'logRow' },
      h('div', { class: 'sh-log-when' }, fmtDateTime(r.created_at)),
      h('div', null,
        h('div', null, h('b', null, document.createTextNode(r.person || '—')), ' · ', logText(r),
          r.impact > 0 ? h('span', { class: 'sh-log-impact' }, ' · ', trf('записей вне часов: {n}', { n: r.impact })) : null),
        h('div', { class: 'muted sh-log-who' }, trf('Изменения внёс: {name}', { name: r.actor || '—' })))));
  }
}

function logText(r) {
  const lang = getLang();
  if (r.action === 'week') {
    const before = r.before || {}; const after = r.after || {};
    const changed = WEEK_KEYS.filter((k) => JSON.stringify(normalizeDay(before[k])) !== JSON.stringify(normalizeDay(after[k])));
    if (!changed.length) return tr('График без изменений');
    const days = changed.map((k) => `${tr(WEEK_LABELS[k])} ${tr(dayLabel(after[k]))}`).join(', ');
    return trf('График: {days}', { days });
  }
  const x = (r.action === 'exception_cancel' ? r.before : r.after) || {};
  const params = { kind: tr(EXCEPTION_LABELS[x.kind] || ''), dates: x.date_from ? exceptionDatesText(x, lang) : '' };
  return r.action === 'exception_cancel' ? trf('Отменено исключение: {kind}, {dates}', params) : trf('Исключение: {kind}, {dates}', params);
}
