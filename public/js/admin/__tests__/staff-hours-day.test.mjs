// STAFF_HOURS_V1 (шаг 12) — ОКНО ДНЯ И НЕДЕЛЯ: смена, ночь, обед.
//
// dayEditor — «Рабочий день», «С», «До», «Ночная смена (до следующего дня)», «Обед» с
// временем, «Сохранить». Проверка — та же, что у сервера (dayEntryProblem): ошибка видна в
// role="alert" словами экрана и до сервера не доходит. weekEditor — семь строк Пн…Вс,
// подпись строки — dayLabel; «Понедельник — на Вт–Пт» копирует понедельник. openDayEditor —
// то же окно поверх экрана. Окно используют экран «Рабочие часы» и карточка сотрудника.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ─── минимальный DOM (стенд procurement-filters.test.mjs) ───────────────────
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.style = {}; this.children = []; this.attrs = {};
    this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    this.value = ''; this.hidden = false; this._parent = null;
  }
  appendChild(c) { if (c && typeof c === 'object') { if (c._parent && c._parent !== this) c._parent.removeChild(c); c._parent = this; } this.children.push(c); return c; }
  insertBefore(c, ref) { const i = this.children.indexOf(ref); if (c && typeof c === 'object') c._parent = this; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); if (c) c._parent = null; return c; }
  get firstChild() { return this.children.length ? this.children[0] : null; }
  get nextSibling() { const p = this._parent; if (!p) return null; const i = p.children.indexOf(this); return p.children[i + 1] || null; }
  replaceChildren(...k) { this.children.length = 0; for (const c of k) this.appendChild(c); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener(t, fn) { this._l[t] = (this._l[t] || []).filter((f) => f !== fn); }
  dispatchEvent(e) { for (const fn of this._l[e.type] || []) fn(e); return true; }
  click() { this.dispatchEvent({ type: 'click', target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  remove() { if (this._parent) this._parent.removeChild(this); }
  focus() { globalThis.document.activeElement = this; }
  blur() {}
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children.length = 0; }
  get classList() {
    const s = this;
    const list = () => String(s.className).split(/\s+/).filter(Boolean);
    return {
      contains: (c) => list().includes(c),
      add: (...c) => { s.className = [...new Set([...list(), ...c])].join(' '); },
      remove: (...c) => { s.className = list().filter((x) => !c.includes(x)).join(' '); },
      toggle: (c, on) => { const has = list().includes(c); const want = on === undefined ? !has : !!on; if (want && !has) s.className = [...list(), c].join(' '); if (!want && has) s.className = list().filter((x) => x !== c).join(' '); return want; },
    };
  }
  get isConnected() { let n = this; while (n._parent) n = n._parent; return n === globalThis.document.body; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
  const el = new FakeNode(tag);
  if (el.tagName === 'TEMPLATE') {
    el.content = { firstChild: null };
    Object.defineProperty(el, 'innerHTML', { set(v) { const s = new FakeNode('svg'); s._text = ''; s.attrs.html = String(v); el.content.firstChild = s; }, get() { return ''; } });
  }
  return el;
}
globalThis.Node = FakeNode;
const BODY = mkEl('body');
const docListeners = {};
globalThis.document = {
  createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
  head: mkEl('head'), body: BODY, documentElement: mkEl('html'), activeElement: null,
  addEventListener(t, fn) { (docListeners[t] || (docListeners[t] = [])).push(fn); },
  removeEventListener(t, fn) { docListeners[t] = (docListeners[t] || []).filter((f) => f !== fn); },
  getElementById(id) { return BODY.children.find((c) => c.attrs && c.attrs.id === id) || null; },
};
globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
globalThis.window = { location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, addEventListener() {}, dispatchEvent() {} };
if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { languages: ['ru'], language: 'ru' }, configurable: true });

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const by = (root, key) => walk(root).find((e) => e.attrs && e.attrs['data-sh'] === key);
const allBy = (root, key) => walk(root).filter((e) => e.attrs && e.attrs['data-sh'] === key);
const change = (el, v) => { if (typeof v === 'boolean') el.checked = v; else el.value = v; el.dispatchEvent({ type: 'change', target: el }); el.dispatchEvent({ type: 'input', target: el }); };

const { setLang } = await import('../i18n.js');
const { STRINGS } = await import('../i18n-strings.js');
const { dayEditor, weekEditor, openDayEditor, openShModal } = await import('../views/staff-hours-day.js');

const DAY = { enabled: true, from: '09:00', to: '18:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false };
const REVERSED = 'Конец смены раньше начала — отметьте «Ночная смена», если смена кончается на следующий день.';

test('dayEditor: поля, подписи для читалки, «Рабочий день» выключает время, «Обед» — время обеда', () => {
  const ed = dayEditor({ value: DAY, onSave() {} });
  const n = ed.node;
  for (const k of ['enabled', 'from', 'to', 'overnight', 'lunch', 'lunchFrom', 'lunchTo', 'save', 'alert']) assert.ok(by(n, k), 'нет поля ' + k);
  assert.equal(by(n, 'from').attrs.type, 'time');
  assert.equal(by(n, 'to').value, '18:00');
  // у каждого поля — подпись <label for> с тем же id
  const labels = walk(n).filter((e) => e.tagName === 'LABEL');
  for (const k of ['enabled', 'from', 'to', 'overnight', 'lunch']) {
    const id = by(n, k).attrs.id;
    assert.ok(id && labels.some((l) => l.attrs.for === id), 'у поля ' + k + ' нет подписи');
  }
  assert.ok(by(n, 'lunchFrom').attrs['aria-label'] && by(n, 'lunchTo').attrs['aria-label'], 'время обеда подписано для читалки');
  assert.ok(textOf(n).includes('Ночная смена (до следующего дня)'));
  assert.equal(by(n, 'alert').attrs.role, 'alert');
  assert.equal(by(n, 'alert').hidden, true, 'без ошибки сообщения нет');
  assert.equal(by(n, 'lunchFrom').disabled, true, 'обед не отмечен — его время закрыто');
  change(by(n, 'lunch'), true);
  assert.equal(by(n, 'lunchFrom').disabled, false);
  change(by(n, 'enabled'), false);
  for (const k of ['from', 'to', 'overnight', 'lunch', 'lunchFrom', 'lunchTo']) assert.equal(by(n, k).disabled, true, k + ' открыт у выходного');
  change(by(n, 'enabled'), true);
  assert.equal(by(n, 'from').disabled, false);
});

test('dayEditor: 18:00→09:00 без «Ночная смена» — ошибка в role="alert", onSave не зовётся; с ночной — каноническая форма', () => {
  const saved = [];
  const ed = dayEditor({ value: DAY, onSave: (e, extra) => saved.push([e, extra]) });
  const n = ed.node;
  change(by(n, 'from'), '18:00');
  change(by(n, 'to'), '09:00');
  by(n, 'save').click();
  assert.equal(saved.length, 0, 'ошибка дошла бы до сервера');
  assert.equal(by(n, 'alert').hidden, false);
  assert.equal(by(n, 'alert').textContent, REVERSED);
  change(by(n, 'from'), '20:00');
  change(by(n, 'to'), '08:00');
  change(by(n, 'overnight'), true);
  by(n, 'save').click();
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0][0], { enabled: true, from: '20:00', to: '08:00', overnight: true, lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00' });
  assert.equal(by(n, 'alert').hidden, true, 'исправили — сообщение ушло');
});

test('dayEditor: выходной сохраняется выходным; обед снаружи смены — отказ', () => {
  const saved = [];
  const ed = dayEditor({ value: DAY, onSave: (e) => saved.push(e) });
  change(by(ed.node, 'lunch'), true);
  change(by(ed.node, 'lunchFrom'), '19:00');
  change(by(ed.node, 'lunchTo'), '20:00');
  by(ed.node, 'save').click();
  assert.equal(saved.length, 0);
  assert.equal(by(ed.node, 'alert').textContent, 'Обед должен быть внутри смены.');
  change(by(ed.node, 'enabled'), false);
  by(ed.node, 'save').click();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].enabled, false);
  assert.equal(saved[0].overnight, false);
});

test('dayEditor: ошибка — на языке экрана (узбекский)', () => {
  setLang('uz');
  try {
    const ed = dayEditor({ value: DAY, onSave() {} });
    change(by(ed.node, 'from'), '18:00');
    change(by(ed.node, 'to'), '09:00');
    by(ed.node, 'save').click();
    assert.equal(by(ed.node, 'alert').textContent, STRINGS[REVERSED].uz);
    assert.doesNotMatch(textOf(ed.node), /[Ѐ-ӿ]/, 'кириллица в узбекском окне: ' + textOf(ed.node));
  } finally { setLang('ru'); }
});

test('dayEditor: «Применить ко всем будням (Пн–Пт)» — только по просьбе и уходит вторым аргументом', () => {
  assert.equal(by(dayEditor({ value: DAY, onSave() {} }).node, 'weekdays'), undefined, 'без weekdaysOption — без галочки');
  const saved = [];
  const ed = dayEditor({ value: DAY, weekdaysOption: true, onSave: (e, extra) => saved.push(extra) });
  change(by(ed.node, 'weekdays'), true);
  by(ed.node, 'save').click();
  assert.deepEqual(saved, [{ allWeekdays: true }]);
});

test('weekEditor: семь строк Пн…Вс, подпись — dayLabel; «Понедельник — на Вт–Пт» копирует понедельник', () => {
  const changes = [];
  const week = { mon: { ...DAY, from: '08:00', to: '17:00', lunchEnabled: true }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: { ...DAY, enabled: false }, sun: { ...DAY, from: '20:00', to: '08:00', overnight: true } };
  const we = weekEditor({ week, onChange: (k, e) => changes.push([k, e]) });
  const rows = allBy(we.node, 'row');
  assert.equal(rows.length, 7);
  assert.deepEqual(rows.map((r) => textOf(by(r, 'day'))), ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']);
  assert.ok(textOf(rows[0]).includes('08:00–17:00'));
  assert.ok(textOf(rows[0]).includes('обед 13:00–14:00'));
  assert.ok(textOf(rows[5]).includes('Выходной'));
  assert.ok(textOf(rows[6]).includes('20:00–08:00') && textOf(rows[6]).includes('ночь'));
  by(we.node, 'copyMon').click();
  assert.deepEqual(changes.map((c) => c[0]), ['tue', 'wed', 'thu', 'fri']);
  for (const [, e] of changes) assert.deepEqual(e, { ...DAY, from: '08:00', to: '17:00', lunchEnabled: true });
  assert.ok(textOf(allBy(we.node, 'row')[3]).includes('08:00–17:00'), 'строка четверга перерисована');
  assert.equal(we.getWeek().thu.from, '08:00');
});

test('weekEditor: «Изменить» открывает окно дня под строкой; сохранение — onChange; «на все будни» — Пн…Пт', () => {
  const changes = [];
  const we = weekEditor({ week: { mon: DAY, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY, sun: DAY }, onChange: (k, e) => changes.push([k, e]) });
  const sat = allBy(we.node, 'row')[5];
  by(sat, 'edit').click();
  assert.equal(by(sat, 'edit').attrs['aria-expanded'], 'true');
  const ed = by(we.node, 'dayEditor');
  assert.ok(ed, 'окно дня открылось');
  assert.equal(by(ed, 'weekdays'), undefined, 'у субботы нет «на все будни»');
  change(by(ed, 'enabled'), false);
  by(ed, 'save').click();
  assert.deepEqual(changes.map((c) => c[0]), ['sat']);
  assert.equal(changes[0][1].enabled, false);
  assert.equal(by(we.node, 'dayEditor'), undefined, 'после сохранения окно закрылось');
  assert.ok(textOf(allBy(we.node, 'row')[5]).includes('Выходной'));
  changes.length = 0;
  by(allBy(we.node, 'row')[0], 'edit').click();
  const ed2 = by(we.node, 'dayEditor');
  change(by(ed2, 'to'), '15:00');
  change(by(ed2, 'weekdays'), true);
  by(ed2, 'save').click();
  assert.deepEqual(changes.map((c) => c[0]), ['mon', 'tue', 'wed', 'thu', 'fri']);
  assert.ok(changes.every((c) => c[1].to === '15:00'));
});

test('weekEditor: замок выключает «Изменить» и копирование', () => {
  const we = weekEditor({ week: {}, disabled: true });
  assert.ok(allBy(we.node, 'edit').every((b) => b.disabled === true));
  assert.equal(by(we.node, 'copyMon').disabled, true);
  we.setDisabled(false);
  assert.ok(allBy(we.node, 'edit').every((b) => b.disabled === false));
  assert.ok(textOf(we.node).includes('09:00–18:00'), 'не заданная неделя — 09:00–18:00, как записывает календарь');
});

// STAFF_HOURS_V1 (шаг 14) — карточка сотрудника: график не задан — календарь записывает
// 09:00–18:00 каждый день, и редактор говорит это словами, а не рисует выдуманный график.
// Первое изменение дня задаёт весь график (семь дней), подпись «не задано» уходит.
test('weekEditor: не заданная неделя — «не задано · 09:00–18:00» у каждого дня; первое изменение задаёт график', () => {
  const changes = [];
  const we = weekEditor({ week: {}, unset: true, onChange: (k, e) => changes.push([k, e]) });
  const rows = allBy(we.node, 'row');
  assert.equal(rows.length, 7);
  for (const r of rows) {
    assert.ok(textOf(r).includes('09:00–18:00'), 'не заданный день — 09:00–18:00: ' + textOf(r));
    assert.ok(textOf(r).includes('не задано'), 'не заданный день не помечен: ' + textOf(r));
  }
  const note = by(we.node, 'unsetNote');
  assert.ok(note && note.hidden !== true, 'нет подсказки «график не задан»');
  assert.ok(textOf(note).includes('09:00–18:00'));
  assert.equal(we.isSet(), false);
  // Изменили один день — график задан целиком; подпись и подсказка ушли.
  by(rows[0], 'edit').click();
  const ed = by(we.node, 'dayEditor');
  change(by(ed, 'to'), '14:00');
  by(ed, 'save').click();
  assert.deepEqual(changes.map((c) => c[0]), ['mon']);
  assert.equal(we.isSet(), true);
  assert.equal(note.hidden, true, 'подсказка «не задано» осталась после изменения');
  assert.ok(!allBy(we.node, 'row').some((r) => textOf(r).includes('не задано')), '«не задано» осталось после изменения');
  assert.deepEqual(we.getWeek().sat, DAY, 'остальные дни — как записывал календарь: 09:00–18:00');
  // Задан изначально — «не задано» нет вовсе.
  const set = weekEditor({ week: { mon: DAY } });
  assert.ok(!textOf(set.node).includes('не задано'));
  assert.equal(set.isSet(), true);
  assert.equal(by(set.node, 'unsetNote').hidden, true);
});

test('openDayEditor: окно поверх экрана; «Сохранить» отдаёт день и закрывает; «Отмена» — null', async () => {
  const anchor = mkEl('button');
  const p = openDayEditor(anchor, { title: 'Пн · Сотрудник', value: DAY, weekdaysOption: true });
  const overlay = BODY.children[BODY.children.length - 1];
  assert.ok(String(overlay.className).includes('modal'));
  const card = walk(overlay).find((e) => e.attrs && e.attrs.role === 'dialog');
  assert.equal(card.attrs['aria-modal'], 'true');
  assert.ok(textOf(overlay).includes('Пн · Сотрудник'));
  change(by(overlay, 'to'), '16:00');
  walk(overlay).find((e) => e.tagName === 'BUTTON' && e.attrs['data-sh'] === 'modalSave').click();
  const got = await p;
  assert.equal(got.entry.to, '16:00');
  assert.equal(got.allWeekdays, false);
  assert.equal(BODY.children.includes(overlay), false, 'окно закрылось');
  assert.equal(globalThis.document.activeElement, anchor, 'фокус вернулся туда, откуда открыли');

  const p2 = openDayEditor(anchor, { title: 'Вт', value: DAY });
  const o2 = BODY.children[BODY.children.length - 1];
  walk(o2).find((e) => e.tagName === 'BUTTON' && textOf(e) === 'Отмена').click();
  assert.equal(await p2, null);
});

test('строки окна дня — статьи словаря ru / uz / en без кириллицы', () => {
  const keys = ['Рабочий день', 'С', 'До', 'Ночная смена (до следующего дня)', 'Обед', 'Начало обеда', 'Конец обеда',
    'Применить ко всем будням (Пн–Пт)', 'Понедельник — на Вт–Пт', 'Изменить: {day}', 'Сохранить', 'Отмена', 'Изменить'];
  const bad = [];
  for (const k of keys) {
    const e = STRINGS[k];
    if (!e || !e.uz || !e.en) { bad.push(k + ' — нет статьи'); continue; }
    if (/[Ѐ-ӿ]/.test(e.uz + e.en)) bad.push(k + ' — кириллица');
  }
  assert.deepEqual(bad, []);
});

// ─── Ревью 3: ФОКУС ОКОН «РАБОЧИХ ЧАСОВ» ────────────────────────────────────
// openShModal — оболочка всех окон экрана (окно дня, записи вне часов, «Задать часы
// выбранным», «Скопировать график от…», «Исключение», вопрос). Открылось — фокус в первом
// поле, а без полей — на главной кнопке; Tab и Shift+Tab ходят по кругу внутри окна; Esc
// закрывает; закрылось — фокус там, откуда открыли.
const keydown = (key, extra = {}) => {
  const e = { key, shiftKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
  for (const fn of [...(docListeners.keydown || [])]) fn(e);
  return e;
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const btn = (cls, text) => { const b = mkEl('button'); b.className = cls; b.textContent = text; return b; };
const field = (type = 'text') => { const i = mkEl('input'); i.setAttribute('type', type); i.type = type; return i; };

test('openShModal: фокус — в первое поле; Tab и Shift+Tab — по кругу внутри окна; Esc закрывает, фокус — туда, откуда открыли', async () => {
  const opener = btn('btn', 'Открыть'); BODY.appendChild(opener); opener.focus();
  const m = openShModal({ title: 'Окно' });
  const hiddenBox = mkEl('div'); hiddenBox.hidden = true; hiddenBox.appendChild(field());
  const off = field(); off.disabled = true;
  const a = field(); const b = field('time');
  m.body.appendChild(hiddenBox); m.body.appendChild(off); m.body.appendChild(a); m.body.appendChild(b);
  const cancel = btn('btn', 'Отмена'); const ok = btn('btn btn-primary', 'Сохранить');
  m.foot.appendChild(cancel); m.foot.appendChild(ok);
  await tick();
  assert.equal(document.activeElement, a, 'фокус не в первом доступном поле окна');
  const closeX = walk(m.overlay).find((e) => String(e.className) === 'modal-close');
  ok.focus();
  let e = keydown('Tab');
  assert.equal(e.defaultPrevented, true);
  assert.equal(document.activeElement, closeX, 'Tab с последней кнопки ушёл из окна');
  e = keydown('Tab', { shiftKey: true });
  assert.equal(document.activeElement, ok, 'Shift+Tab с первой — на последнюю');
  b.focus();
  e = keydown('Tab');
  assert.equal(e.defaultPrevented, false, 'внутри окна Tab идёт своим чередом');
  opener.focus();
  keydown('Tab');
  assert.equal(document.activeElement, closeX, 'фокус за окном — Tab возвращает его в окно');
  keydown('Escape');
  assert.equal(BODY.children.includes(m.overlay), false, 'Esc не закрыл окно');
  assert.equal(document.activeElement, opener, 'фокус не вернулся туда, откуда открыли');
  assert.equal((docListeners.keydown || []).length, 0, 'обработчик клавиш остался после закрытия');
  opener.remove();
});

test('openShModal: без полей — фокус на главной кнопке; окно уже поставило фокус само — не перехватывает', async () => {
  const m = openShModal({ title: 'Записи вне новых часов', z: 170 });
  m.body.appendChild(btn('btn btn-ghost', 'Подробнее'));
  const go = btn('btn btn-primary', 'Сохранить всё равно');
  m.foot.appendChild(btn('btn', 'Отмена')); m.foot.appendChild(go);
  await tick();
  assert.equal(document.activeElement, go, 'без полей фокус не на «Сохранить всё равно»');
  m.close();

  const m2 = openShModal({ title: 'День' });
  const first = field(); const own = field('time');
  m2.body.appendChild(first); m2.body.appendChild(own);
  own.focus();
  await tick();
  assert.equal(document.activeElement, own, 'фокус, поставленный окном, перехвачен');
  m2.close();
});

test('SH_SAFE_FOCUS_V1: в окне подтверждения фокус на «Назад», а не на опасной кнопке', async () => {
  const m = openShModal({ title: 'Отменить исключение?', z: 180 });
  const back = btn('btn', 'Назад');
  m.foot.appendChild(back); m.foot.appendChild(btn('btn btn-danger', 'Отменить исключение'));
  await tick();
  assert.equal(document.activeElement, back, 'Enter по привычке отменил бы исключение');
  m.close();
});

test('openShModal: два окна — Tab и Esc принадлежат верхнему', async () => {
  const low = openShModal({ title: 'Нижнее', z: 150 });
  const lowBtn = btn('btn btn-primary', 'Нижняя'); low.foot.appendChild(lowBtn);
  const top = openShModal({ title: 'Верхнее', z: 170 });
  const topBtn = btn('btn btn-primary', 'Верхняя'); top.foot.appendChild(topBtn);
  await tick();
  assert.equal(document.activeElement, topBtn);
  keydown('Tab');
  const topClose = walk(top.overlay).find((e) => String(e.className) === 'modal-close');
  assert.equal(document.activeElement, topClose, 'Tab увёл фокус в нижнее окно');
  keydown('Escape');
  assert.equal(BODY.children.includes(top.overlay), false);
  assert.equal(BODY.children.includes(low.overlay), true, 'Esc закрыл и нижнее окно');
  low.close();
});

// Ревью 3 — пустое «С» / «До» (стёрли или недонабрали: <input type=time> отдаёт '') читалось
// умолчанием и молча сохранялось 09:00 / 18:00. Теперь — отказ «Укажите время…»; у обеда — то же.
test('dayEditor: пустое «С», «До» или время обеда — отказ «Укажите время…», а не молчаливое 09:00 / 18:00', () => {
  const BAD_TIME = 'Укажите время в виде ЧЧ:ММ, например 09:00.';
  for (const [k, lunch] of [['to', false], ['from', false], ['lunchFrom', true], ['lunchTo', true]]) {
    const saved = [];
    const ed = dayEditor({ value: DAY, onSave: (e) => saved.push(e) });
    if (lunch) change(by(ed.node, 'lunch'), true);
    change(by(ed.node, k), '');
    by(ed.node, 'save').click();
    assert.equal(saved.length, 0, k + ': пустое время сохранилось');
    assert.equal(by(ed.node, 'alert').textContent, BAD_TIME, k);
    assert.equal(ed.read().problem, BAD_TIME, k + ': read() не видит пустого времени');
  }
  const saved = [];
  const off = dayEditor({ value: DAY, onSave: (e) => saved.push(e) });
  change(by(off.node, 'to'), '');
  change(by(off.node, 'enabled'), false);
  by(off.node, 'save').click();
  assert.equal(saved.length, 1, 'выходной с пустым временем не сохранился');
  assert.equal(saved[0].enabled, false);
  const noLunch = dayEditor({ value: DAY, onSave: (e) => saved.push(e) });
  change(by(noLunch.node, 'lunchFrom'), '');
  by(noLunch.node, 'save').click();
  assert.equal(saved.length, 2, 'обед не отмечен — его пустое время не держит сохранение');
});
