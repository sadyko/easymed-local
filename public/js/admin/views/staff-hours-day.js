// STAFF_HOURS_V1 (шаг 12) — ОКНО ДНЯ И НЕДЕЛЯ ГРАФИКА СОТРУДНИКА.
//
// Одно окно на программу: экран «Рабочие часы» (views/staff-hours.js) и карточка
// сотрудника (шаг 14) правят день одними и теми же полями и пишут одну форму дня —
// { enabled, from, to, lunchEnabled, lunchFrom, lunchTo, overnight } (shared/staff-hours-format.js).
//
//   dayEditor({ value, onSave, onCancel, weekdaysOption, footer }) → { node, read, submit, focus }
//     «Рабочий день», «С», «До», «Ночная смена (до следующего дня)», «Обед» с временем и, по
//     просьбе, «Применить ко всем будням (Пн–Пт)». Проверка — dayEntryProblem, та же, что у
//     сервера: ошибка видна в role="alert" словами экрана (problemText) и onSave не зовётся.
//   weekEditor({ week, onChange, disabled, unset }) → { node, getWeek, setWeek, setDisabled, isSet }
//     семь строк Пн…Вс с подписью дня (dayLabel), «Изменить» открывает окно дня под строкой;
//     «Понедельник — на Вт–Пт» копирует понедельник. Каждое изменение — onChange(ключ, день).
//     unset (шаг 14, карточка сотрудника) — график не задан (weekIsSet false): каждый день
//     «09:00–18:00 · не задано» и подсказка над строками; первое изменение задаёт график.
//   openDayEditor(anchor, { title, value, weekdaysOption }) → Promise<{ entry, allWeekdays } | null>
//     то же окно поверх экрана; фокус возвращается туда, откуда его открыли.
//   openShModal({ title, icon, width }) — оболочка окна (подложка, шапка, тело, подвал, Esc),
//     общая для окон экрана «Рабочие часы»; фокус в окне, Tab по кругу, возврат фокуса (ревью 3).
//
// Цвета — переменные палитры (.sh-* в admin-views.css), значки — Icon(), слова — словарь.
import { h, Icon, clear } from '../ui.js';
import { tr, trf } from '../i18n.js';
import { normalizeDay, normalizeWeek, dayEntryProblem, problemText, WEEK_KEYS, WEEK_LABELS, STAFF_HOURS_PROBLEMS } from '../../shared/staff-hours-format.js';
import { cellModel } from './staff-hours-logic.js';
import { coveredByHigherModal } from './modal-stack.js?v=ms1';

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
let SEQ = 0;

const setOn = (el, v) => { el.checked = !!v; };
const timeInput = (id, key, value, label = null) => {
  const el = h('input', { type: 'time', id, 'data-sh': key, class: 'sh-time', ...(label ? { 'aria-label': label } : {}) });
  el.value = value;   // свойство, а не только атрибут: поле показывает значение и после правок
  return el;
};
const checkInput = (id, key) => h('input', { type: 'checkbox', id, 'data-sh': key });

/**
 * Окно одного дня графика.
 * @param {object} o
 * @param {object} [o.value] день в любой форме (normalizeDay); нет дня — 09:00–18:00, рабочий
 * @param {(entry:object, extra:{allWeekdays:boolean}) => void} [o.onSave]
 * @param {() => void} [o.onCancel] — есть: в подвале кнопка «Отмена»
 * @param {boolean} [o.weekdaysOption] — галочка «Применить ко всем будням (Пн–Пт)»
 * @param {boolean} [o.footer] — свой подвал с «Сохранить» (в окне поверх экрана подвал — у окна)
 * @param {boolean} [o.workingToggle] — галочка «Рабочий день»; без неё день всегда рабочий («Другие часы» исключения)
 */
export function dayEditor({ value = null, onSave = null, onCancel = null, weekdaysOption = false, footer = true, saveLabel = 'Сохранить', workingToggle = true } = {}) {
  const v = normalizeDay(value && typeof value === 'object' ? value : { enabled: true });
  const id = 'sh-day-' + (++SEQ);
  const enabled = checkInput(id + '-on', 'enabled');
  const from = timeInput(id + '-from', 'from', v.from);
  const to = timeInput(id + '-to', 'to', v.to);
  const night = checkInput(id + '-night', 'overnight');
  const lunch = checkInput(id + '-lunch', 'lunch');
  const lunchFrom = timeInput(id + '-lf', 'lunchFrom', v.lunchFrom, 'Начало обеда');
  const lunchTo = timeInput(id + '-lt', 'lunchTo', v.lunchTo, 'Конец обеда');
  const weekdays = weekdaysOption ? checkInput(id + '-wd', 'weekdays') : null;
  setOn(enabled, workingToggle ? v.enabled : true); setOn(night, v.overnight); setOn(lunch, v.lunchEnabled);
  if (weekdays) setOn(weekdays, false);
  const alert = h('div', { class: 'sh-day-err', role: 'alert', 'data-sh': 'alert' });
  alert.hidden = true;

  function paint() {
    const off = !enabled.checked;
    from.disabled = off; to.disabled = off; night.disabled = off; lunch.disabled = off;
    lunchFrom.disabled = off || !lunch.checked; lunchTo.disabled = off || !lunch.checked;
  }
  function read() {
    const entry = {
      enabled: !!enabled.checked, from: from.value, to: to.value, overnight: !!night.checked,
      lunchEnabled: !!lunch.checked, lunchFrom: lunchFrom.value, lunchTo: lunchTo.value,
    };
    return { entry: normalizeDay(entry), problem: emptyTime(entry) || dayEntryProblem(entry), allWeekdays: !!(weekdays && weekdays.checked) };
  }
  // Ревью 3 — пустое поле времени (стёрли или недонабрали: <input type=time> отдаёт '') —
  // отказ «Укажите время…». dayEntryProblem (её же зовёт сервер) читает пустое умолчанием
  // 09:00 / 18:00, и окно молча сохраняло не то, что видно на экране.
  function emptyTime(e) {
    if (!e.enabled) return null;
    const blank = (v) => String(v == null ? '' : v).trim() === '';
    if (blank(e.from) || blank(e.to) || (e.lunchEnabled && (blank(e.lunchFrom) || blank(e.lunchTo)))) return STAFF_HOURS_PROBLEMS.badTime;
    return null;
  }
  function showProblem(problem) {
    alert.textContent = problem ? problemText(problem, tr) : '';
    alert.hidden = !problem;
  }
  function submit() {
    const r = read();
    showProblem(r.problem);
    if (r.problem) return false;
    if (typeof onSave === 'function') onSave(r.entry, { allWeekdays: r.allWeekdays });
    return true;
  }
  // Сообщение уже на экране — следит за правкой: исправили — ушло, сделали хуже — сменилось.
  const onEdit = () => { paint(); if (!alert.hidden) showProblem(read().problem); };
  for (const el of [enabled, from, to, night, lunch, lunchFrom, lunchTo]) { el.addEventListener('change', onEdit); el.addEventListener('input', onEdit); }
  paint();

  const check = (input, inputId, label, extra = null) => h('div', { class: 'sh-check' }, input, h('label', { for: inputId }, label), extra);
  const saveBtn = footer ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-sh': 'save', onclick: submit }, Icon('Check', { size: 14 }), ' ', tr(saveLabel)) : null;
  const node = h('div', { class: 'sh-day', 'data-sh': 'dayEditor' },
    workingToggle ? check(enabled, id + '-on', 'Рабочий день') : null,
    h('div', { class: 'sh-day-times' },
      h('div', { class: 'field sh-day-field' }, h('label', { for: id + '-from' }, 'С'), from),
      h('div', { class: 'field sh-day-field' }, h('label', { for: id + '-to' }, 'До'), to)),
    check(night, id + '-night', 'Ночная смена (до следующего дня)'),
    check(lunch, id + '-lunch', 'Обед', h('span', { class: 'sh-day-lunch' }, lunchFrom, h('span', { class: 'muted', 'aria-hidden': 'true' }, '–'), lunchTo)),
    weekdays ? check(weekdays, id + '-wd', 'Применить ко всем будням (Пн–Пт)') : null,
    alert,
    footer ? h('div', { class: 'sh-day-foot' },
      typeof onCancel === 'function' ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: onCancel }, 'Отмена') : null,
      saveBtn) : null);

  return {
    node, read, submit,
    focus() { const el = enabled.checked ? from : enabled; if (el && typeof el.focus === 'function') el.focus(); },
  };
}

/**
 * Неделя графика: семь строк, у каждой — «Изменить» (окно дня под строкой).
 * @param {object} o
 * @param {object} [o.week] неделя в любой форме; не заданная — 09:00–18:00 каждый день (как записывает календарь)
 * @param {(key:string, entry:object) => void} [o.onChange]
 * @param {boolean} [o.disabled]
 * @param {boolean} [o.unset] график не задан (weekIsSet false): «не задано» у каждого дня и подсказка
 *   над строками. Изменение любого дня задаёт весь график — семь дней, остальные такими, какими
 *   их и записывал календарь (09:00–18:00); вызывающий узнаёт об этом из onChange и isSet().
 */
export function weekEditor({ week = {}, onChange = null, disabled = false, unset = false } = {}) {
  let cur = normalizeWeek(week);
  let locked = !!disabled;
  let notSet = !!unset;
  let openKey = null;
  const rows = {};
  const list = h('div', { class: 'sh-wk', role: 'list' });
  const unsetNote = h('p', { class: 'sh-wk-unset', 'data-sh': 'unsetNote' }, Icon('Info', { size: 14 }),
    h('span', null, 'График не задан: календарь записывает 09:00–18:00 каждый день. Изменённый день задаёт весь график.'));
  unsetNote.hidden = !notSet;

  function apply(keys, entry) {
    const wasUnset = notSet;
    notSet = false;
    unsetNote.hidden = true;
    for (const k of keys) {
      cur[k] = { ...entry };
      if (typeof onChange === 'function') onChange(k, { ...cur[k] });
      paintSummary(k);
    }
    // Задан один день — задан весь график: «не задано» снимается и у нетронутых дней.
    if (wasUnset) for (const k of WEEK_KEYS) paintSummary(k);
  }
  function paintSummary(k) {
    const m = cellModel({ id: 0, week: cur, hours_set: !notSet }, k, null, [], tr);
    const r = rows[k];
    clear(r.sum);
    r.sum.appendChild(h('span', { class: 'sh-wk-time' + (m.off ? ' muted' : '') }, m.text));
    if (m.sub) r.sum.appendChild(h('span', { class: 'sh-wk-sub' }, m.sub));
  }
  function closeEditor({ refocus = false } = {}) {
    if (!openKey) return;
    const r = rows[openKey];
    clear(r.slot);
    r.slot.hidden = true;
    r.edit.setAttribute('aria-expanded', 'false');
    openKey = null;
    if (refocus && typeof r.edit.focus === 'function') r.edit.focus();
  }
  function openEditor(k) {
    const again = openKey === k;
    closeEditor();
    if (again) return;
    openKey = k;
    const r = rows[k];
    const ed = dayEditor({
      value: cur[k], weekdaysOption: WEEKDAYS.includes(k),
      onCancel: () => closeEditor({ refocus: true }),
      onSave: (entry, { allWeekdays }) => { apply(allWeekdays ? WEEKDAYS : [k], entry); closeEditor({ refocus: true }); },
    });
    r.slot.appendChild(ed.node);
    r.slot.hidden = false;
    r.edit.setAttribute('aria-expanded', 'true');
    ed.focus();
  }

  for (const k of WEEK_KEYS) {
    const sum = h('span', { class: 'sh-wk-sum' });
    const slot = h('div', { class: 'sh-wk-slot' });
    slot.hidden = true;
    const edit = h('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', 'data-sh': 'edit', 'aria-expanded': 'false',
      'aria-label': trf('Изменить: {day}', { day: tr(WEEK_LABELS[k]) }), onclick: () => openEditor(k),
    }, Icon('Edit', { size: 14 }), ' ', tr('Изменить'));
    edit.disabled = locked;
    const row = h('div', { class: 'sh-wk-row', role: 'listitem', 'data-sh': 'row' },
      h('span', { class: 'sh-wk-day', 'data-sh': 'day' }, WEEK_LABELS[k]), sum, edit, slot);
    rows[k] = { row, sum, edit, slot };
    list.appendChild(row);
    paintSummary(k);
  }
  const copyBtn = h('button', {
    class: 'btn btn-outline btn-sm', type: 'button', 'data-sh': 'copyMon',
    onclick: () => { closeEditor(); apply(WEEKDAYS.slice(1), cur.mon); },
  }, Icon('Copy', { size: 14 }), ' ', tr('Понедельник — на Вт–Пт'));
  copyBtn.disabled = locked;
  const node = h('div', { class: 'sh-wk-wrap' }, unsetNote, list, h('div', { class: 'sh-wk-foot' }, copyBtn));

  return {
    node,
    getWeek: () => Object.fromEntries(WEEK_KEYS.map((k) => [k, { ...cur[k] }])),
    /** Задан ли график: false — пока неделя не задана и ни один день не меняли. */
    isSet: () => !notSet,
    setWeek(w, { unset: u = false } = {}) {
      closeEditor(); cur = normalizeWeek(w); notSet = !!u; unsetNote.hidden = !notSet;
      for (const k of WEEK_KEYS) paintSummary(k);
    },
    setDisabled(v) {
      locked = !!v;
      if (locked) closeEditor();
      for (const k of WEEK_KEYS) rows[k].edit.disabled = locked;
      copyBtn.disabled = locked;
    },
  };
}

// Ревью 3 — что в окне берёт фокус с клавиатуры: поля и кнопки, не выключенные и не в
// спрятанном (hidden) блоке, ссылки, tabindex ≥ 0. Обход по children — одинаков в браузере
// и в поддельном DOM проверок.
const FIELD_TAGS = ['INPUT', 'SELECT', 'TEXTAREA'];
function focusables(root) {
  const out = [];
  const visit = (el) => {
    if (!el || typeof el !== 'object' || el.hidden) return;
    const tag = el.tagName;
    const attr = (k) => (typeof el.getAttribute === 'function' ? el.getAttribute(k) : null);
    const ti = attr('tabindex');
    const type = String(el.type || attr('type') || '');
    if (((tag === 'BUTTON' || FIELD_TAGS.includes(tag)) && !el.disabled && type !== 'hidden')
      || (tag === 'A' && attr('href') != null)
      || (ti != null && Number(ti) >= 0 && !el.disabled && tag !== 'BUTTON' && !FIELD_TAGS.includes(tag))) out.push(el);
    for (const c of el.children || []) visit(c);
  };
  visit(root);
  return out;
}
function holds(root, el) {
  if (!root || !el) return false;
  if (typeof root.contains === 'function') return root.contains(el);
  if (root === el) return true;
  for (const c of root.children || []) if (holds(c, el)) return true;
  return false;
}

/**
 * Окно поверх экрана: подложка, шапка с заголовком, тело, подвал; Esc и подложка закрывают.
 * Ревью 3 — клавиатура: открылось — фокус в первом поле тела, без полей — на главной кнопке
 * подвала (.btn-primary; опасная .btn-danger — никогда: тогда первая кнопка подвала, «Назад»),
 * если окно не поставило его само (окно дня);
 * Tab и Shift+Tab ходят по кругу внутри окна, фокус за окном Tab возвращает в окно; Esc
 * закрывает; закрылось — фокус туда, откуда открыли (returnFocus или фокус на момент
 * открытия). Клавиши — только верхнему окну (coveredByHigherModal).
 * @returns {{ overlay, body, foot, close: () => void }}
 */
export function openShModal({ title, icon = 'Clock', width = 460, z = 150, returnFocus = null, onClose = null } = {}) {
  const titleId = 'sh-modal-' + (++SEQ);
  const overlay = h('div', { class: 'modal sh-modal', style: { zIndex: String(z) } });
  const body = h('div', { class: 'modal-body' });
  const foot = h('footer', { class: 'modal-foot' });
  let closed = false;
  const doc = typeof document !== 'undefined' ? document : null;
  const opener = returnFocus || (doc && doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null);
  function onKey(e) {
    if (!e || coveredByHigherModal(overlay)) return;
    if (e.key === 'Escape') { close(); return; }
    if (e.key === 'Tab') trapTab(e);
  }
  function trapTab(e) {
    const ring = focusables(card);
    if (!ring.length) return;
    const at = ring.indexOf(doc && doc.activeElement);
    let next = null;
    if (at === -1) next = e.shiftKey ? ring[ring.length - 1] : ring[0];
    else if (e.shiftKey && at === 0) next = ring[ring.length - 1];
    else if (!e.shiftKey && at === ring.length - 1) next = ring[0];
    if (!next) return;   // внутри окна — Tab идёт своим чередом
    if (typeof e.preventDefault === 'function') e.preventDefault();
    if (typeof next.focus === 'function') next.focus();
  }
  function focusFirst() {
    if (closed || !doc) return;
    if (holds(card, doc.activeElement)) return;   // окно поставило фокус само (окно дня — «С»)
    const isMain = (cls) => (el) => String(el.className || '').split(/\s+/).includes(cls);
    const inFoot = focusables(foot);
    const el = focusables(body).find((x) => FIELD_TAGS.includes(x.tagName))
      || inFoot.find(isMain('btn-primary')) || inFoot[0] || focusables(card)[0];   // SH_SAFE_FOCUS_V1 — опасная кнопка фокус не получает: Enter по привычке не отменяет отпуск
    if (el && typeof el.focus === 'function') el.focus();
  }
  function close() {
    if (closed) return;
    closed = true;
    try { if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey); } catch { /* без клавиатуры */ }
    overlay.remove();
    if (typeof onClose === 'function') onClose();
    if (opener && typeof opener.focus === 'function') opener.focus();
  }
  overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
  const card = h('div', {
    class: 'modal-card modal-compact', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId,
    style: { width: width + 'px', maxWidth: 'calc(100vw - 32px)' },
  },
    h('header', { class: 'modal-head' }, h('h2', { id: titleId }, Icon(icon, { size: 16 }), ' ', title), h('button', { class: 'modal-close', type: 'button', 'aria-label': 'Закрыть', onclick: close }, '×')),
    body, foot);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  try { if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('keydown', onKey); } catch { /* без клавиатуры */ }
  // Тело и подвал окна заполняет вызывающий ПОСЛЕ возврата — фокус ставится следующим шагом.
  Promise.resolve().then(focusFirst);
  return { overlay, body, foot, close };
}

/**
 * Окно дня поверх экрана.
 * @param {object} anchor — кнопка, с которой открыли (туда вернётся фокус)
 * @returns {Promise<{entry:object, allWeekdays:boolean}|null>} null — закрыли без сохранения
 */
export function openDayEditor(anchor, { title = 'Часы дня', value = null, weekdaysOption = false, saveLabel = 'Сохранить' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const m = openShModal({ title, icon: 'Clock', width: 420, returnFocus: anchor, onClose: () => resolve(result) });
    const ed = dayEditor({ value, weekdaysOption, footer: false, onSave: (entry, extra) => { result = { entry, allWeekdays: !!(extra && extra.allWeekdays) }; m.close(); } });
    m.body.appendChild(ed.node);
    m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Отмена'));
    m.foot.appendChild(h('span', { class: 'grow' }));
    m.foot.appendChild(h('button', { class: 'btn btn-primary', type: 'button', 'data-sh': 'modalSave', onclick: () => ed.submit() }, Icon('Check', { size: 14 }), ' ', tr(saveLabel)));
    ed.focus();
  });
}
