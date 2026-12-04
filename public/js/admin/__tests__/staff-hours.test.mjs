// STAFF_HOURS_V1 (шаг 13) — ЭКРАН «РАБОЧИЕ ЧАСЫ» НА ПОДДЕЛЬНОМ DOM.
//
// Сервер — поддельный fetch: два отдела, руководитель, ночная медсестра, сотрудник главной
// клиники (менять нельзя), сотрудник без графика и один отпуск. Проверяется: группы и клетки,
// фильтры, режим «По датам» (чип, заголовок недели, сегодняшний столбец), замок, окно дня →
// записи вне новых часов → staff_hours_save, массовое изменение, исключение, отмена исключения,
// «Кто менял», только просмотр, права маршрута (заведующий — по /me), язык экрана, вкладки
// «Сотрудников» и плитка «Настроек». Имена — выдуманные (репозиторий открытый).
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ─── минимальный DOM (как в staff-hours-day.test.mjs) ───────────────────────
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
      toggle: (c, on) => { const has = list().includes(c); const want = on === undefined ? !has : !!on; if (want !== has) s.className = want ? [...list(), c].join(' ') : list().filter((x) => x !== c).join(' '); return want; },
    };
  }
  get isConnected() { return true; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
  const el = new FakeNode(tag);
  if (el.tagName === 'TEMPLATE') {
    el.content = { firstChild: null };
    Object.defineProperty(el, 'innerHTML', { set(v) { const s = new FakeNode('svg'); s.attrs.html = String(v); el.content.firstChild = s; }, get() { return ''; } });
  }
  return el;
}
globalThis.Node = FakeNode;
const BODY = mkEl('body');
globalThis.document = {
  createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
  head: mkEl('head'), body: BODY, documentElement: mkEl('html'), activeElement: null,
  addEventListener() {}, removeEventListener() {},
  getElementById(id) { return BODY.children.find((c) => c.attrs && c.attrs.id === id) || null; },
};
globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
globalThis.window = { location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, addEventListener() {}, dispatchEvent() {},
  easymed: { state: { user: { id: 1, role: 'admin', full_name: 'Администратор' } } } };
if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { languages: ['ru'], language: 'ru' }, configurable: true });
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const by = (root, key) => walk(root).find((e) => e.attrs && e.attrs['data-sh'] === key);
const allBy = (root, key) => walk(root).filter((e) => e.attrs && e.attrs['data-sh'] === key);
const btnText = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e) === label);
const change = (el, v) => { if (typeof v === 'boolean') el.checked = v; else el.value = v; el.dispatchEvent({ type: 'change', target: el }); el.dispatchEvent({ type: 'input', target: el }); };
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const lastModal = () => [...BODY.children].reverse().find((c) => String(c.className).split(/\s+/).includes('modal'));
const modals = () => BODY.children.filter((c) => String(c.className).split(/\s+/).includes('modal'));
const rowOf = (root, id) => walk(root).find((e) => e.attrs && e.attrs['data-sh-person'] === String(id));
const cellOf = (root, id, day) => allBy(rowOf(root, id), 'cell').find((c) => c.attrs['data-day'] === day);
const groupTitles = (root) => walk(root).filter((e) => String(e.className) === 'sh-group-title').map((e) => e.children[0]._text);

// ─── «сервер» ───────────────────────────────────────────────────────────────
const D = (from, to, extra = {}) => ({ enabled: true, from, to, lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false, ...extra });
const OFF = { ...D('09:00', '18:00'), enabled: false };
const WEEK = { mon: D('09:00', '18:00'), tue: D('09:00', '18:00'), wed: D('09:00', '18:00'), thu: D('09:00', '18:00'), fri: D('09:00', '18:00'), sat: OFF, sun: OFF };
const LOCK = 'Часы этого сотрудника меняются в главной клинике.';
function listData({ readOnly = false } = {}) {
  const people = [
    { id: 11, name: 'Тестова Анна', kind: 'nurse', specialty: '', department_id: 1, department: 'Терапия', is_head: false, bookable: false,
      week: { ...WEEK, mon: D('20:00', '08:00', { overnight: true }) }, hours_set: true, editable: true, locked_reason: null },
    { id: 12, name: 'Пробов Олег', kind: 'doctor', specialty: 'Терапевт', department_id: 1, department: 'Терапия', is_head: true, bookable: true,
      week: { ...WEEK, wed: D('09:00', '18:00', { lunchEnabled: true }) }, hours_set: true, editable: true, locked_reason: null },
    { id: 13, name: 'Образцова Вера', kind: 'lab', specialty: '', department_id: 2, department: 'Лаборатория', is_head: false, bookable: false,
      week: WEEK, hours_set: true, editable: false, locked_reason: LOCK },
    { id: 14, name: 'Новиков Пётр', kind: 'lab', specialty: '', department_id: 2, department: 'Лаборатория', is_head: false, bookable: false,
      week: Object.fromEntries(Object.keys(WEEK).map((k) => [k, D('09:00', '18:00')])), hours_set: false, editable: true, locked_reason: null },
  ].map((p) => (readOnly ? { ...p, editable: false, locked_reason: 'Менять часы этого сотрудника может администратор, заведующий его отделом или тот, кому выдано «Рабочие часы: Изменение».' } : p));
  return {
    people,
    exceptions: [{ id: 50, user_id: 11, kind: 'vacation', date_from: '2026-12-02', date_to: '2026-12-03', hours: null, note: null }],
    departments: [{ id: 2, name: 'Лаборатория', head_user_id: null }, { id: 1, name: 'Терапия', head_user_id: 12 }],
    access: { editAll: !readOnly, viewAll: true, headOf: [] },
  };
}
const SERVER = { list: () => listData(), impact: () => ({ count: 0, items: [] }), impactFails: false, listDelay: null };
const calls = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  let body = {}; try { body = JSON.parse(opts.body || '{}'); } catch { /* not ours */ }
  const name = u.startsWith('/api/rpc/') ? u.slice('/api/rpc/'.length) : u;
  calls.push({ name, body });
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }), headers: { getSetCookie: () => [] } });
  if (name === 'staff_hours_list') {
    // Ревью 3 — ответ можно задержать (порядок ответов при быстрых ‹ ›).
    const wait = SERVER.listDelay ? SERVER.listDelay(body) : 0;
    if (wait) await new Promise((r) => setTimeout(r, wait));
    if (SERVER.listFails) return { ok: false, status: 500, json: async () => ({ error: { message: 'Нет связи с сервером.' } }), headers: { getSetCookie: () => [] } };
    return ok(SERVER.list(body));
  }
  if (name === 'staff_hours_impact') {
    if (SERVER.impactFails) return { ok: false, status: 500, json: async () => ({ error: { message: 'Ошибка сервера.' } }), headers: { getSetCookie: () => [] } };
    return ok(SERVER.impact(body));
  }
  if (name === 'staff_hours_save') return ok({ saved: body.user_ids.length, weeks: {} });
  if (name === 'staff_hours_exception_add') {
    // Ревью 3 — отказ сервера одному из выбранных: SERVER.add(body) → { status, error }.
    const r = SERVER.add ? SERVER.add(body) : null;
    if (r && r.status !== 200) return { ok: false, status: r.status, json: async () => ({ error: r.error }), headers: { getSetCookie: () => [] } };
    return ok({ id: 77, uid: 'u' });
  }
  if (name === 'staff_hours_exception_cancel') return ok({ cancelled: true });
  if (name === 'staff_hours_log') return ok({ rows: [
    { id: 3, user_id: 12, person: 'Пробов Олег', actor: 'Администратор', action: 'week', before: { mon: WEEK.mon }, after: { mon: D('09:00', '14:00') }, impact: 2, created_at: '2026-12-03T08:00:00Z' },
    { id: 2, user_id: 11, person: 'Тестова Анна', actor: 'Администратор', action: 'exception_add', before: null, after: { id: 50, kind: 'vacation', date_from: '2026-12-02', date_to: '2026-12-03' }, impact: 0, created_at: '2026-12-01T08:00:00Z' },
  ] });
  return ok(null);
};
const callsOf = (n) => calls.filter((c) => c.name === n);

const perms = await import('../permissions.js');
perms.setFullAccess('Администратор');
const { setLang } = await import('../i18n.js');
const { STRINGS } = await import('../i18n-strings.js');
const { renderStaffHours, staffSectionTabs } = await import('../views/staff-hours.js');

async function mount(opts = {}) {
  calls.length = 0;
  for (const m of modals()) m.remove();
  const root = mkEl('div');
  await renderStaffHours(root, { today: '2026-12-03', ...opts });
  await settle();
  return root;
}

test('группы по отделам, руководитель первым, клетки: часы, ночь, обед, «Выходной», «не задано»', async () => {
  const root = await mount();
  assert.deepEqual(callsOf('staff_hours_list')[0].body, { from: '2026-11-30', to: '2027-12-03' }, 'неделя и год вперёд — ближайшие исключения');
  assert.deepEqual(groupTitles(root), ['Лаборатория', 'Терапия']);
  const therapy = walk(root).filter((e) => e.attrs && e.attrs['data-sh-person']).map((e) => e.attrs['data-sh-person']);
  assert.deepEqual(therapy, ['14', '13', '12', '11'], 'внутри отдела — по имени, руководитель первым');
  assert.ok(by(rowOf(root, 12), 'head'), 'у руководителя — метка «Руководитель»');
  assert.equal(textOf(by(rowOf(root, 12), 'head')), 'Руководитель');
  assert.equal(textOf(cellOf(root, 12, 'mon')), '09:00–18:00');
  assert.equal(textOf(cellOf(root, 11, 'mon')), '20:00–08:00 ночь');
  assert.equal(textOf(cellOf(root, 12, 'wed')), '09:00–18:00 обед 13:00–14:00');
  assert.equal(textOf(cellOf(root, 12, 'sat')), 'Выходной');
  assert.equal(textOf(cellOf(root, 14, 'sun')), '09:00–18:00 не задано', 'не заданный график — не «Выходной»');
  const total = walk(rowOf(root, 12)).find((e) => String(e.className).startsWith('sh-total'));
  assert.equal(textOf(total), '44 ч', '5 × 9 ч минус обед в среду');
  assert.ok(String(walk(rowOf(root, 14)).find((e) => String(e.className).startsWith('sh-total')).className).includes('is-unset'));
  assert.ok(String(by(root, 'table')._parent.className).includes('sh-scroll'), 'таблица — в своей коробке с прокруткой');
  assert.match(textOf(root), /Сотрудников: 4/);
});

test('фильтры: «Отдел» оставляет одну группу, поиск — по имени', async () => {
  const root = await mount();
  change(by(root, 'fDep'), '1');
  assert.deepEqual(groupTitles(root), ['Терапия']);
  assert.match(textOf(root), /2 из 4/);
  change(by(root, 'fDep'), '');
  change(by(root, 'fKind'), 'lab');
  assert.deepEqual(groupTitles(root), ['Лаборатория']);
  change(by(root, 'fKind'), '');
  change(by(root, 'fQ'), 'пробов');
  await settle(560);   // поиск ждёт паузу в наборе (SEARCH_DEBOUNCE_V1)
  assert.deepEqual(walk(root).filter((e) => e.attrs && e.attrs['data-sh-person']).map((e) => e.attrs['data-sh-person']), ['12']);
  change(by(root, 'fQ'), 'никого');
  await settle(560);
  assert.match(textOf(root), /Сотрудников по этим фильтрам нет\./);
});

test('«По датам»: заголовок недели, чип «Отпуск» в своих днях, сегодняшний столбец, неделя вперёд', async () => {
  const root = await mount();
  walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'dates').click();
  await settle();
  assert.equal(textOf(by(root, 'weekTitle')), '30 ноября – 6 декабря');
  assert.equal(walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'dates').attrs['aria-pressed'], 'true');
  assert.match(textOf(cellOf(root, 11, 'wed')), /Отпуск/);
  assert.ok(walk(cellOf(root, 11, 'thu')).some((e) => String(e.className).includes('sh-chip-vacation')));
  assert.doesNotMatch(textOf(cellOf(root, 11, 'fri')), /Отпуск/, 'после отпуска — снова график');
  const ths = walk(root).filter((e) => e.tagName === 'TH' && String(e.className).includes('sh-day-h'));
  assert.equal(ths.filter((t) => String(t.className).includes('sh-today')).length, 1);
  assert.equal(ths[3].attrs['aria-current'], 'date', 'четверг 3 декабря — сегодня');
  assert.ok(String(cellOf(root, 12, 'thu')._parent.className).includes('sh-today'));
  walk(root).find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Следующая неделя').click();
  await settle();
  assert.equal(textOf(by(root, 'weekTitle')), '7 декабря – 13 декабря');
  assert.doesNotMatch(textOf(cellOf(root, 11, 'wed')), /Отпуск/);
  walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e) === 'Сегодня').click();
  await settle();
  assert.equal(textOf(by(root, 'weekTitle')), '30 ноября – 6 декабря');
  walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'week').click();
});

test('замок: строка сотрудника главной клиники не нажимается, клетки aria-disabled, причина в подсказке', async () => {
  const root = await mount();
  const row = rowOf(root, 13);
  const cells = allBy(row, 'cell');
  assert.equal(cells.length, 7);
  for (const c of cells) {
    assert.equal(c.tagName, 'BUTTON', 'клетка — кнопка (клавиатура)');
    assert.equal(c.attrs['aria-disabled'], 'true');
    assert.equal(c.attrs.title, LOCK);
  }
  const before = modals().length;
  cells[0].click();
  await settle();
  assert.equal(modals().length, before, 'окно не открылось');
  assert.equal(by(row, 'lock').attrs['aria-label'], LOCK);
  assert.equal(by(row, 'sel').disabled, true, 'выбрать для массового изменения нельзя');
  assert.equal(cellOf(root, 12, 'mon').attrs['aria-disabled'], undefined);
  assert.match(cellOf(root, 12, 'mon').attrs['aria-label'], /^Пн, Пробов Олег: 09:00–18:00/);
});

test('клетка → окно дня → «До» 14:00 → «1 запись вне новых часов» → «Сохранить всё равно» → staff_hours_save', async () => {
  SERVER.impact = () => ({ count: 1, items: [{ visit_id: 5, user_id: 12, person: 'Пробов Олег', date: '2026-12-07', time: '15:00', service: 'Консультация', patient: 'Пациент Тестовый' }] });
  try {
    const root = await mount();
    cellOf(root, 12, 'mon').click();
    await settle();
    const ed = lastModal();
    assert.match(textOf(ed), /Пн · Пробов Олег/);
    change(by(ed, 'to'), '14:00');
    by(ed, 'modalSave').click();
    await settle();
    assert.deepEqual(callsOf('staff_hours_impact')[0].body, { user_ids: [12], days: { mon: D('09:00', '14:00') } });
    const warn = lastModal();
    assert.match(textOf(warn), /1 запись вне новых часов/);
    assert.match(textOf(warn), /7 декабря/);
    assert.match(textOf(warn), /15:00/);
    assert.match(textOf(warn), /Консультация/);
    assert.match(textOf(warn), /Пациент Тестовый/, 'пациент — когда сервер его отдал');
    assert.equal(callsOf('staff_hours_save').length, 0, 'до ответа — не сохраняем');
    btnText(warn, 'Сохранить всё равно').click();
    await settle();
    assert.deepEqual(callsOf('staff_hours_save')[0].body, { user_ids: [12], days: { mon: D('09:00', '14:00') }, impact_count: 1 });
    assert.equal(callsOf('staff_hours_list').length, 2, 'после сохранения список перечитан');
  } finally { SERVER.impact = () => ({ count: 0, items: [] }); }
});

test('окно о записях: «Отмена» — не сохраняем; проверка не удалась — «Не удалось проверить записи» и «Сохранить»', async () => {
  SERVER.impact = () => ({ count: 2, items: [{ visit_id: 5, user_id: 12, date: '2026-12-07', time: '15:00', service: 'Консультация' }, { visit_id: 6, user_id: 12, date: '2026-12-08', time: '16:00', service: '' }] });
  try {
    let root = await mount();
    cellOf(root, 12, 'tue').click(); await settle();
    change(by(lastModal(), 'to'), '12:00');
    by(lastModal(), 'modalSave').click(); await settle();
    assert.match(textOf(lastModal()), /2 записи вне новых часов/);
    assert.doesNotMatch(textOf(lastModal()), /Пациент/, 'без данных пациента — без колонки');
    btnText(lastModal(), 'Отмена').click(); await settle();
    assert.equal(callsOf('staff_hours_save').length, 0);

    SERVER.impactFails = true;
    root = await mount();
    cellOf(root, 12, 'tue').click(); await settle();
    change(by(lastModal(), 'to'), '12:00');
    by(lastModal(), 'modalSave').click(); await settle();
    assert.match(textOf(lastModal()), /Не удалось проверить записи/);
    btnText(lastModal(), 'Сохранить').click(); await settle();
    assert.equal(callsOf('staff_hours_save')[0].body.impact_count, 0);
  } finally { SERVER.impact = () => ({ count: 0, items: [] }); SERVER.impactFails = false; }
});

test('«Применить ко всем будням» в окне дня — сохраняются Пн…Пт', async () => {
  const root = await mount();
  cellOf(root, 14, 'wed').click(); await settle();
  change(by(lastModal(), 'from'), '08:00');
  change(by(lastModal(), 'weekdays'), true);
  by(lastModal(), 'modalSave').click(); await settle();
  assert.deepEqual(Object.keys(callsOf('staff_hours_save')[0].body.days), ['mon', 'tue', 'wed', 'thu', 'fri']);
  assert.equal(callsOf('staff_hours_save')[0].body.days.fri.from, '08:00');
});

test('выбрать двоих → «Задать часы выбранным» → сохранение обоим; «Снять выбор»', async () => {
  const root = await mount();
  assert.equal(by(root, 'bulkCount'), undefined, 'без выбора панели нет');
  const box11 = by(rowOf(root, 11), 'sel');
  change(box11, true);
  assert.equal(by(rowOf(root, 11), 'sel'), box11, 'галочка та же — таблица не перерисована, фокус не потерян');
  change(by(rowOf(root, 12), 'sel'), true);
  assert.equal(textOf(by(root, 'bulkCount')), 'Выбрано: 2');
  assert.equal(by(root, 'selAll').indeterminate, true, 'выбраны не все — «Выбрать всех» наполовину');
  by(root, 'bulkHours').click(); await settle();
  const m = lastModal();
  assert.match(textOf(m), /Часы для выбранных: 2/);
  assert.equal(by(m, 'bulkDay-sat').checked, false, 'по умолчанию — будни');
  change(by(m, 'bulkDay-sat'), true);
  change(by(m, 'to'), '17:00');
  by(m, 'bulkSave').click(); await settle();
  const save = callsOf('staff_hours_save')[0].body;
  assert.deepEqual(save.user_ids, [11, 12]);
  assert.deepEqual(Object.keys(save.days), ['mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
  assert.equal(save.days.sat.to, '17:00');
  assert.equal(by(root, 'bulkCount'), undefined, 'после сохранения выбор снят — второе нажатие не повторит изменение');
  const root2 = await mount();
  change(by(rowOf(root2, 14), 'sel'), true);
  btnText(root2, 'Снять выбор').click();
  assert.equal(by(root2, 'bulkCount'), undefined);
});

test('«Выбрать всех в списке» выбирает только тех, кого можно менять', async () => {
  const root = await mount();
  change(by(root, 'selAll'), true);
  assert.equal(textOf(by(root, 'bulkCount')), 'Выбрано: 3', 'сотрудник главной клиники не выбран');
  change(by(root, 'selAll'), false);
  assert.equal(by(root, 'bulkCount'), undefined);
});

test('«Скопировать график от…»: неделя источника — выбранным', async () => {
  const root = await mount();
  change(by(rowOf(root, 14), 'sel'), true);
  by(root, 'bulkCopy').click(); await settle();
  const m = lastModal();
  change(by(m, 'copySrc'), '11');
  assert.match(textOf(m), /20:00–08:00/);
  by(m, 'copySave').click(); await settle();
  const save = callsOf('staff_hours_save')[0].body;
  assert.deepEqual(save.user_ids, [14]);
  assert.deepEqual(Object.keys(save.days), ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  assert.equal(save.days.mon.overnight, true);
});

test('«Исключение» выбранным: «Больничный», даты → staff_hours_impact и staff_hours_exception_add каждому', async () => {
  const root = await mount();
  change(by(rowOf(root, 11), 'sel'), true);
  change(by(rowOf(root, 14), 'sel'), true);
  by(root, 'bulkException').click(); await settle();
  const m = lastModal();
  assert.match(textOf(m), /Новое исключение/);
  assert.equal(by(m, 'xfrom').value, '2026-12-03', 'по умолчанию — сегодня');
  change(by(m, 'xkind-sick'), true);
  change(by(m, 'xfrom'), '2026-12-12');
  change(by(m, 'xto'), '2026-12-10');
  by(m, 'xsave').click(); await settle();
  assert.equal(by(m, 'xalert').hidden, false, 'дата «по» раньше «с» — отказ на экране');
  assert.equal(textOf(by(m, 'xalert')), 'Дата «по» раньше даты «с».');
  assert.equal(callsOf('staff_hours_exception_add').length, 0);
  change(by(m, 'xto'), '2026-12-14');
  change(by(m, 'xnote'), 'по справке');
  by(m, 'xsave').click(); await settle();
  assert.deepEqual(callsOf('staff_hours_impact')[0].body, { user_ids: [11, 14], exception: { kind: 'sick', date_from: '2026-12-12', date_to: '2026-12-14' } });
  assert.deepEqual(callsOf('staff_hours_exception_add').map((c) => c.body), [
    { user_id: 11, kind: 'sick', date_from: '2026-12-12', date_to: '2026-12-14', note: 'по справке', impact_count: 0 },
    { user_id: 14, kind: 'sick', date_from: '2026-12-12', date_to: '2026-12-14', note: 'по справке', impact_count: 0 },
  ]);
});

test('«Другие часы»: часы дня уходят вместе с исключением; ночь без отметки — отказ', async () => {
  const root = await mount();
  by(rowOf(root, 12), 'rowExceptions').click(); await settle();
  by(lastModal(), 'xadd').click(); await settle();
  const m = lastModal();
  change(by(m, 'xkind-hours'), true);
  assert.equal(by(m, 'enabled'), undefined, 'у «Других часов» нет галочки «Рабочий день»');
  change(by(m, 'from'), '20:00');
  change(by(m, 'to'), '08:00');
  by(m, 'xsave').click(); await settle();
  assert.match(textOf(by(m, 'xalert')), /Ночная смена/);
  change(by(m, 'overnight'), true);
  by(m, 'xsave').click(); await settle();
  const add = callsOf('staff_hours_exception_add')[0].body;
  assert.equal(add.kind, 'hours');
  assert.deepEqual(add.hours, { enabled: true, from: '20:00', to: '08:00', overnight: true, lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00' });
});

test('исключения человека: ближайший отпуск с «Отменить» → вопрос → staff_hours_exception_cancel', async () => {
  const root = await mount();
  by(rowOf(root, 11), 'rowExceptions').click(); await settle();
  const m = lastModal();
  assert.match(textOf(m), /Исключения: Тестова Анна/);
  assert.equal(allBy(m, 'xrow').length, 1);
  assert.match(textOf(by(m, 'xrow')), /Отпуск 2 декабря – 3 декабря/);
  by(m, 'xcancel').click(); await settle();
  const q = lastModal();
  assert.match(textOf(q), /Отменить «Отпуск» 2 декабря – 3 декабря\?/);
  by(q, 'confirmOk').click(); await settle(40);
  assert.deepEqual(callsOf('staff_hours_exception_cancel')[0].body, { id: 50 });
});

test('«По датам»: клетка открывает исключения человека, новое — на эту дату', async () => {
  const root = await mount();
  walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'dates').click(); await settle();
  cellOf(root, 12, 'fri').click(); await settle();
  assert.match(textOf(lastModal()), /Исключения: Пробов Олег/);
  by(lastModal(), 'xadd').click(); await settle();
  assert.equal(by(lastModal(), 'xfrom').value, '2026-12-04');
  btnText(lastModal(), 'Отмена').click();
  walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'week').click();
});

test('«Кто менял»: свёрнут, журнал грузится при раскрытии', async () => {
  const root = await mount();
  const t = by(root, 'logToggle');
  assert.equal(t.attrs['aria-expanded'], 'false');
  assert.equal(callsOf('staff_hours_log').length, 0, 'свёрнутый журнал не спрашивается');
  t.click(); await settle();
  assert.equal(t.attrs['aria-expanded'], 'true');
  assert.deepEqual(callsOf('staff_hours_log')[0].body, { limit: 50 });
  const rows = allBy(root, 'logRow');
  assert.equal(rows.length, 2);
  assert.match(textOf(rows[0]), /Пробов Олег · График: Пн 09:00–14:00 · записей вне часов: 2/);
  assert.match(textOf(rows[0]), /Изменения внёс: Администратор/);
  assert.match(textOf(rows[1]), /Исключение: Отпуск, 2 декабря – 3 декабря/);
  t.click();
});

test('только просмотр: без галочек, с пояснением; клетки не нажимаются', async () => {
  SERVER.list = () => listData({ readOnly: true });
  try {
    const root = await mount();
    assert.equal(by(root, 'selAll'), undefined);
    assert.equal(allBy(root, 'sel').length, 0);
    assert.match(textOf(root), /Только просмотр: менять часы может администратор/);
    assert.ok(allBy(root, 'cell').every((c) => c.attrs['aria-disabled'] === 'true'));
  } finally { SERVER.list = () => listData(); }
});

test('язык экрана: узбекский и английский — без кириллицы (кроме имён и отделов)', async () => {
  const DATA_WORDS = /Тестова Анна|Пробов Олег|Образцова Вера|Новиков Пётр|Терапия|Лаборатория|Терапевт|Администратор/g;
  for (const lang of ['uz', 'en']) {
    setLang(lang);
    try {
      const root = await mount();
      walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'dates').click(); await settle();
      const txt = textOf(root).replace(DATA_WORDS, '');
      assert.doesNotMatch(txt, /[Ѐ-ӿ]/, lang + ': ' + (txt.match(/[^ ]*[Ѐ-ӿ][^ ]*/g) || []).join(' | '));
      const attrs = walk(root).flatMap((e) => ['aria-label', 'title', 'placeholder'].map((k) => (e.attrs && e.attrs[k]) || '')).map((v) => v.replace(DATA_WORDS, ''));
      assert.equal(attrs.some((v) => /[Ѐ-ӿ]/.test(v)), false, lang + ': ' + attrs.filter((v) => /[Ѐ-ӿ]/.test(v)).join(' | '));
      walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'week').click();
      cellOf(root, 12, 'mon').click(); await settle();
      const dlg = textOf(lastModal()).replace(DATA_WORDS, '');
      assert.doesNotMatch(dlg, /[Ѐ-ӿ]/, lang + ' окно дня: ' + dlg);
      btnText(lastModal(), lang === 'uz' ? STRINGS['Отмена'].uz : 'Cancel').click();
    } finally { setLang('ru'); }
  }
});

test('права маршрута: полный доступ, окно роли «Рабочие часы», заведующий по /me, предпросмотр роли', () => {
  const role = (grants) => ({ name: 'nurse', permissions: { sections: ['patients', 'settings'], levels: {}, grants } });
  const was = window.easymed.state.user;
  window.easymed.state.user = { id: 7, role: 'nurse', full_name: 'Медсестра' };   // вошёл не администратор
  try {
    perms.setFullAccess('Администратор');
    assert.equal(perms.isRouteAllowed('staff-hours'), true);
    perms.setEffectiveFromRole(role({}));
    assert.equal(perms.isRouteAllowed('staff-hours'), false, 'не настроено — только администратор (adminDefault)');
    perms.setEffectiveFromRole(role({ 'settings.staff_hours': 'view' }));
    assert.equal(perms.isRouteAllowed('staff-hours'), true);
    perms.setEffectiveFromRole(role({ 'settings.staff_hours': 'none' }));
    assert.equal(perms.isRouteAllowed('staff-hours'), false);
    window.easymed.state.user.staff_hours = { view: true, edit: true };   // заведующий отделом (/api/auth/me)
    assert.deepEqual(perms.staffHoursMe(), { view: true, edit: true });
    assert.equal(perms.isRouteAllowed('staff-hours'), true, 'заведующему — без строки в «Ролях»');
    let inPreview = null;
    perms.previewRole(role({}), () => { inPreview = perms.isRouteAllowed('staff-hours'); });
    assert.equal(inPreview, false, 'предпросмотр роли о читателе ничего не наследует');
  } finally {
    window.easymed.state.user = was;
    perms.setFullAccess('Администратор');
  }
});

test('/api/auth/me → state.user.staff_hours: db-auth и actorFromUser несут его дальше', async () => {
  const { makeAuthBridge } = await import('../../db-auth.js');
  const me = (body) => makeAuthBridge({ base: '/api/auth', fetch: async () => ({ ok: true, status: 200, json: async () => body }) });
  const got = await me({ user: { id: 7, role: 'nurse' }, staff_hours: { view: true, edit: false } }).getUser();
  assert.deepEqual(got.data.staff_hours, { view: true, edit: false });
  assert.equal((await me({ user: { id: 7 } }).getUser()).data.staff_hours, null, 'старый сервер — null');
  const { actorFromUser } = await import('../auth.js');
  assert.deepEqual(actorFromUser({ id: 7, role: 'nurse', staff_hours: { view: true, edit: true } }).staff_hours, { view: true, edit: true });
  assert.deepEqual(actorFromUser({ id: 7, role: 'nurse' }).staff_hours, { view: false, edit: false });
});

test('вкладки «Список · Рабочие часы» ведут между экранами; плитка «Рабочие часы» в «Настройках»', async () => {
  const went = [];
  const tabs = staffSectionTabs('employees', (v) => went.push(v));
  const t = walk(tabs).filter((e) => e.attrs && e.attrs['data-sh-tab']);
  assert.deepEqual(t.map((e) => textOf(e)), ['Список', 'Рабочие часы']);
  assert.equal(t[0].attrs['aria-selected'], 'true');
  t[0].click();
  t[1].click();
  assert.deepEqual(went, ['staff-hours'], 'открытая вкладка никуда не ведёт');
  const root = await mount();
  const tabs2 = walk(root).filter((e) => e.attrs && e.attrs['data-sh-tab']);
  assert.equal(tabs2[1].attrs['aria-selected'], 'true', 'на экране «Рабочие часы» открыта своя вкладка');
  const { GROUPS } = await import('../views/settings-hub.js');
  const tile = GROUPS.find((g) => g.key === 'staff').items.find((i) => i.route === 'staff-hours');
  assert.ok(tile, 'плитка в «Управлении пользователями и сотрудниками»');
  assert.equal(tile.label, 'Рабочие часы');
  assert.equal(tile.icon, 'Clock');
});

// ─── Ревью 3 ────────────────────────────────────────────────────────────────
const datesMode = (root) => walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'dates');
const weekMode = (root) => walk(root).find((e) => e.attrs && e.attrs['data-sh-mode'] === 'week');
const todayHead = (root) => walk(root).filter((e) => e.tagName === 'TH' && String(e.className).includes('sh-day-h')).findIndex((t) => t.attrs['aria-current'] === 'date');

test('панель показали снова (ctx.onShow): список перечитан, режим и неделя на месте, «сегодня» — на момент показа', async () => {
  let shown = null;
  let today = '2026-12-03';
  calls.length = 0;
  for (const m of modals()) m.remove();
  const root = mkEl('div');
  await renderStaffHours(root, { today: () => today, onShow: (fn) => { shown = fn; } });
  await settle();
  assert.equal(typeof shown, 'function', 'экран не подписался на показ панели');
  datesMode(root).click(); await settle();
  assert.equal(todayHead(root), 3, 'четверг 3 декабря — сегодня');
  // Пока панель лежала в кэше, «Сотрудники» поменяли понедельник, и наступила пятница.
  SERVER.list = () => ({ ...listData(), people: listData().people.map((p) => (p.id === 12 ? { ...p, week: { ...p.week, mon: D('07:00', '15:00') } } : p)) });
  today = '2026-12-04';
  try {
    const before = callsOf('staff_hours_list').length;
    shown(); await settle();
    assert.equal(callsOf('staff_hours_list').length, before + 1, 'список не перечитан');
    assert.equal(textOf(cellOf(root, 12, 'mon')), '07:00–15:00', 'клетка — по устаревшему списку');
    assert.equal(datesMode(root).attrs['aria-pressed'], 'true', 'режим «По датам» сброшен');
    assert.equal(textOf(by(root, 'weekTitle')), '30 ноября – 6 декабря');
    assert.equal(todayHead(root), 4, '«сегодня» застыло на дне первого показа');
  } finally { SERVER.list = () => listData(); weekMode(root).click(); }
});

test('«Скопировать график от…» копирует неделю источника, перечитанную с сервера, а не показанную', async () => {
  const root = await mount();
  change(by(rowOf(root, 14), 'sel'), true);
  by(root, 'bulkCopy').click(); await settle();
  const m = lastModal();
  change(by(m, 'copySrc'), '11');
  // Пока окно открыто, понедельник источника поменяли (карточка сотрудника, другой компьютер).
  SERVER.list = () => ({ ...listData(), people: listData().people.map((p) => (p.id === 11 ? { ...p, week: { ...p.week, mon: D('06:00', '14:00') } } : p)) });
  try {
    const reads = callsOf('staff_hours_list').length;
    by(m, 'copySave').click(); await settle();
    assert.ok(callsOf('staff_hours_list').length > reads, 'неделя источника не перечитана перед копированием');
    const save = callsOf('staff_hours_save')[0].body;
    assert.deepEqual(save.user_ids, [14]);
    assert.deepEqual(save.days.mon, D('06:00', '14:00'), 'скопирована устаревшая неделя');
  } finally { SERVER.list = () => listData(); }
});

test('«Скопировать график от…»: перечитать источник не удалось — не копируем, отказ тостом', async () => {
  const root = await mount();
  change(by(rowOf(root, 14), 'sel'), true);
  by(root, 'bulkCopy').click(); await settle();
  change(by(lastModal(), 'copySrc'), '11');
  SERVER.listFails = true;
  try {
    by(lastModal(), 'copySave').click(); await settle();
    assert.equal(callsOf('staff_hours_save').length, 0);
    assert.equal(callsOf('staff_hours_impact').length, 0);
    const t = BODY.children.find((c) => c.attrs && c.attrs.id === 'toast');
    assert.equal(t && t.dataset.kind, 'fail');
    assert.match(textOf(t), /Нет связи с сервером/);
  } finally { SERVER.listFails = false; }
});

test('«Исключение» троим, второму сервер отказал: пробуем всех, один итоговый тост, не добавленный остаётся выбранным', async () => {
  const CLASH = 'На эти даты уже есть «Отпуск» 10.12.2026.';
  SERVER.add = (body) => (body.user_id === 14 ? { status: 409, error: { code: 'conflict', message: CLASH } } : { status: 200 });
  try {
    const root = await mount();
    for (const id of [11, 14, 12]) change(by(rowOf(root, id), 'sel'), true);
    by(root, 'bulkException').click(); await settle();
    const m = lastModal();
    change(by(m, 'xfrom'), '2026-12-10');
    change(by(m, 'xto'), '2026-12-12');
    const lists = callsOf('staff_hours_list').length;
    by(m, 'xsave').click(); await settle(60);
    assert.deepEqual(callsOf('staff_hours_exception_add').map((c) => c.body.user_id), [11, 14, 12], 'после отказа остальных не пробовали');
    const t = BODY.children.find((c) => c.attrs && c.attrs.id === 'toast');
    assert.equal(textOf(t), 'Добавлено: 2 из 3. Не добавлено: Новиков Пётр — ' + CLASH);
    assert.equal(t.dataset.kind, 'warn');
    assert.equal(textOf(by(root, 'bulkCount')), 'Выбрано: 1', 'не добавленный не остался выбранным');
    assert.equal(by(rowOf(root, 14), 'sel').checked, true);
    assert.equal(by(rowOf(root, 11), 'sel').checked, false);
    assert.ok(callsOf('staff_hours_list').length > lists, 'список не перечитан');
  } finally { SERVER.add = null; }
});

test('«Исключение» двоим, отказали обоим — тост «Добавлено: 0 из 2…» с причинами, выбор на месте', async () => {
  SERVER.add = (body) => ({ status: 409, error: { code: 'conflict', message: body.user_id === 11 ? 'Отказ А.' : 'Отказ Б.' } });
  try {
    const root = await mount();
    for (const id of [11, 14]) change(by(rowOf(root, id), 'sel'), true);
    by(root, 'bulkException').click(); await settle();
    by(lastModal(), 'xsave').click(); await settle(60);
    const t = BODY.children.find((c) => c.attrs && c.attrs.id === 'toast');
    assert.equal(textOf(t), 'Добавлено: 0 из 2. Не добавлено: Тестова Анна — Отказ А.; Новиков Пётр — Отказ Б.');
    assert.equal(t.dataset.kind, 'fail');
    assert.equal(textOf(by(root, 'bulkCount')), 'Выбрано: 2');
  } finally { SERVER.add = null; }
});

test('«По датам»: «Часов в неделю» — по датам недели (неделя отпуска — 0 ч), а не по обычному графику', async () => {
  SERVER.list = () => ({ ...listData(), exceptions: [...listData().exceptions, { id: 9, user_id: 12, kind: 'vacation', date_from: '2026-11-30', date_to: '2026-12-06', hours: null, note: null }] });
  const root = await mount();
  const total = (id) => textOf(walk(rowOf(root, id)).find((e) => String(e.className).startsWith('sh-total')));
  try {
    assert.equal(total(12), '44 ч', 'обычный график');
    datesMode(root).click(); await settle();
    assert.ok(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].every((k) => textOf(cellOf(root, 12, k)) === 'Отпуск'));
    assert.equal(total(12), '0 ч', 'неделя отпуска посчитана по обычному графику');
    assert.equal(total(11), '30 ч', 'Анна: Пн ночь 12 + Вт 9 + Пт 9, Ср–Чт отпуск');
  } finally { SERVER.list = () => listData(); weekMode(root).click(); }
});

test('записи вне новых часов у нескольких людей: колонка «Сотрудник», даже когда все записи у одного', async () => {
  SERVER.impact = () => ({ count: 2, items: [
    { visit_id: 5, user_id: 12, person: 'Пробов Олег', date: '2026-12-07', time: '17:00', service: 'Консультация' },
    { visit_id: 6, user_id: 12, person: 'Пробов Олег', date: '2026-12-08', time: '17:30', service: 'Консультация' }] });
  try {
    const root = await mount();
    for (const id of [11, 12, 14]) change(by(rowOf(root, id), 'sel'), true);
    by(root, 'bulkHours').click(); await settle();
    change(by(lastModal(), 'to'), '16:00');
    by(lastModal(), 'bulkSave').click(); await settle();
    const warn = lastModal();
    const heads = walk(by(warn, 'impactTable')).filter((e) => e.tagName === 'TH').map(textOf);
    assert.deepEqual(heads, ['Дата', 'Время', 'Сотрудник', 'Услуга'], 'не видно, чьи записи переносить');
    assert.match(textOf(by(warn, 'impactTable')), /Пробов Олег/);
    btnText(warn, 'Отмена').click(); await settle();
    // Один человек — колонки нет: и так ясно, чьи записи.
    cellOf(root, 12, 'mon').click(); await settle();
    change(by(lastModal(), 'to'), '16:00');
    by(lastModal(), 'modalSave').click(); await settle();
    assert.deepEqual(walk(by(lastModal(), 'impactTable')).filter((e) => e.tagName === 'TH').map(textOf), ['Дата', 'Время', 'Услуга']);
    btnText(lastModal(), 'Отмена').click(); await settle();
  } finally { SERVER.impact = () => ({ count: 0, items: [] }); }
});

test('клавиатура: окно записей вне часов забирает фокус на «Сохранить всё равно»; «Задать часы выбранным» — на первое поле', async () => {
  SERVER.impact = () => ({ count: 1, items: [{ visit_id: 5, user_id: 12, person: 'Пробов Олег', date: '2026-12-07', time: '15:00', service: 'Консультация' }] });
  try {
    const root = await mount();
    const cell = cellOf(root, 12, 'mon');
    cell.focus();
    cell.click(); await settle();
    change(by(lastModal(), 'to'), '14:00');
    by(lastModal(), 'modalSave').click(); await settle();
    const impact = lastModal();
    assert.equal(document.activeElement, by(impact, 'impactGo'), 'фокус остался на клетке за окном');
    document.activeElement.click(); await settle();   // Enter на кнопке
    assert.equal(callsOf('staff_hours_save').length, 1, '«Сохранить всё равно» с клавиатуры не сохранило');
    assert.equal(modals().length, 0);
  } finally { SERVER.impact = () => ({ count: 0, items: [] }); }

  const root = await mount();
  change(by(rowOf(root, 11), 'sel'), true);
  const b = by(root, 'bulkHours');
  b.focus();
  b.click(); await settle();
  assert.equal(document.activeElement, by(lastModal(), 'bulkDay-mon'), 'окно «Задать часы выбранным» не взяло фокус');
  btnText(lastModal(), 'Отмена').click();
  assert.equal(document.activeElement, b, 'фокус не вернулся на кнопку');
});

test('окно дня: стёртое «До» — отказ на экране, staff_hours_save не уходит', async () => {
  const root = await mount();
  cellOf(root, 12, 'mon').click(); await settle();
  change(by(lastModal(), 'to'), '');
  by(lastModal(), 'modalSave').click(); await settle();
  assert.equal(callsOf('staff_hours_save').length, 0, 'пустое «До» молча сохранено как 18:00');
  assert.equal(callsOf('staff_hours_impact').length, 0);
  assert.equal(textOf(by(lastModal(), 'alert')), 'Укажите время в виде ЧЧ:ММ, например 09:00.');
  btnText(lastModal(), 'Отмена').click();
});

test('быстрые ‹ ‹: опоздавший ответ на первый щелчок не затирает ответ на второй', async () => {
  // Сервер отдаёт исключения, задевающие запрошенный отрезок (как staff_hours_list).
  const VAC = { id: 61, user_id: 12, kind: 'vacation', date_from: '2026-11-17', date_to: '2026-11-18', hours: null, note: null };
  SERVER.list = (body) => ({ ...listData(), exceptions: [...listData().exceptions, VAC].filter((x) => !body.from || (x.date_from <= body.to && x.date_to >= body.from)) });
  SERVER.listDelay = (body) => (body.from === '2026-11-23' ? 80 : 0);   // ответ на первый щелчок опаздывает
  const root = await mount();
  try {
    datesMode(root).click(); await settle();
    const prev = walk(root).find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Предыдущая неделя');
    prev.click();
    prev.click();
    await settle(160);
    assert.equal(textOf(by(root, 'weekTitle')), '16 ноября – 22 ноября');
    assert.match(textOf(cellOf(root, 12, 'tue')), /Отпуск/, 'показан опоздавший ответ: отпуска этой недели в нём нет');
  } finally { SERVER.list = () => listData(); SERVER.listDelay = null; weekMode(root).click(); }
});

test('год: заголовок недели через Новый год и дата записи в следующем году — с годом', async () => {
  SERVER.impact = () => ({ count: 2, items: [
    { visit_id: 5, user_id: 12, person: 'Пробов Олег', date: '2026-12-30', time: '17:00', service: 'Консультация' },
    { visit_id: 6, user_id: 12, person: 'Пробов Олег', date: '2027-01-04', time: '17:30', service: 'Консультация' }] });
  const root = await mount();
  try {
    datesMode(root).click(); await settle();
    const next = () => walk(root).find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Следующая неделя');
    for (let i = 0; i < 4; i++) { next().click(); await settle(); }
    assert.equal(textOf(by(root, 'weekTitle')), '28 декабря 2026 г. – 3 января 2027 г.');
    weekMode(root).click(); await settle();
    cellOf(root, 12, 'mon').click(); await settle();
    change(by(lastModal(), 'to'), '16:00');
    by(lastModal(), 'modalSave').click(); await settle();
    const rows = walk(by(lastModal(), 'impactTable')).filter((e) => e.tagName === 'TR').slice(1).map(textOf);
    assert.match(rows[0], /^30 декабря 17:00/, 'дата этого года — без года');
    assert.match(rows[1], /^4 января 2027 г\. 17:30/, 'у даты следующего года нет года');
    btnText(lastModal(), 'Отмена').click(); await settle();
  } finally { SERVER.impact = () => ({ count: 0, items: [] }); }
});
