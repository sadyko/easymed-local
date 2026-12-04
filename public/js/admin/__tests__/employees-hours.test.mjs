// STAFF_HOURS_V1 (шаг 14) — КАРТОЧКА СОТРУДНИКА ПРАВИТ ЧАСЫ ТЕМ ЖЕ ОКНОМ, ЧТО «РАБОЧИЕ ЧАСЫ».
//
// Раздел «Рабочее время» карточки (views/employees.js) рисовал свою сетку дней
// (week-hours.js weekHoursGrid) и писал день формой {on, from, to} — без обеда и без ночной
// смены. Теперь там weekEditor экрана «Рабочие часы» (staff-hours-day.js), и уходит одна форма
// дня — normalizeWeek (shared/staff-hours-format.js):
//   { enabled, from, to, lunchEnabled, lunchFrom, lunchTo, overnight }.
// Проверяется:
//   • график не задан — каждый день «09:00–18:00 · не задано» (так записывает календарь), и
//     сохранение карточки ради другого поля часы НЕ ПИШЕТ: иначе правка телефона молча задала
//     бы сотруднику график;
//   • изменили день — уходит вся неделя в одной форме (семь дней, обед, «Ночная смена»);
//   • старая форма {on,…} читается тем же правилом, что у движка, и нетронутая не уходит.
//
// Поддельный DOM — тот же, что в employees-staff-edit.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

class F{constructor(t){this.tagName=String(t).toUpperCase();this.style={};this.children=[];this.attrs={};this.className='';this._t='';this._l={};this.dataset={};this.value='';}
 appendChild(c){this.children.push(c);return c;} removeChild(c){const i=this.children.indexOf(c);if(i>-1)this.children.splice(i,1);return c;}
 append(...cs){for(const c of cs)if(c)this.children.push(c);}
 get firstChild(){return this.children[0]||null;} replaceChildren(){this.children.length=0;}
 setAttribute(k,v){this.attrs[k]=String(v); if (k === 'value') this.value = String(v);
   if (k === 'checked') this.checked = true;
   if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = String(v);}
 getAttribute(k){return this.attrs[k]??null;} hasAttribute(k){return k in this.attrs;}
 addEventListener(t,fn){(this._l[t]||(this._l[t]=[])).push(fn);} removeEventListener(){}
 dispatchEvent(e){for(const fn of this._l[e.type]||[])fn(e);return true;}
 click(){this.dispatchEvent({type:'click',currentTarget:this,preventDefault(){},stopPropagation(){}});}
 focus(){} blur(){} scrollTo(){} select(){}
 remove(){ this.removed = true; const i = document.body.children.indexOf(this); if (i > -1) document.body.children.splice(i, 1); }
 querySelectorAll(sel){const m=String(sel).match(/^(\w+)\[([\w-]+)(?:="([^"]*)")?\]$/);if(!m)return [];const out=[];
   const go=(e)=>{for(const c of e.children||[]){if(c.tagName===m[1].toUpperCase()&&(m[3]===undefined?(m[2] in (c.attrs||{})):(c.attrs||{})[m[2]]===m[3]))out.push(c);go(c);}};go(this);return out;}
 querySelector(sel){return this.querySelectorAll(sel)[0]||null;}
 get textContent(){return this._t;} set textContent(v){this._t=String(v);this.children.length=0;}
 get classList(){const s=this;return{contains:c=>String(s.className).split(/\s+/).includes(c),add(){},remove(){},toggle(){}};}
 get isConnected(){return true;}}
class TX extends F{constructor(t){super('#text');this.nodeType=3;this._t=String(t);}}
function mk(t){
  const el = new F(t);
  if (el.tagName === 'TEMPLATE') {
    el.content = { firstChild: null };
    Object.defineProperty(el, 'innerHTML', { set(v) { const s = new F('svg'); s._t = ''; el.content.firstChild = s; }, get() { return ''; } });
  }
  return el;
}
globalThis.Node = F;
globalThis.Event = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
globalThis.CustomEvent = class { constructor(type, o) { this.type = type; this.detail = o && o.detail; } };
const toasts = [];
const toastEl = mk('div');
Object.defineProperty(toastEl, 'textContent', { configurable: true, get() { return ''; }, set(v) { toasts.push(String(v)); } });
globalThis.document = {
  createElement: mk, createElementNS: (_n, t) => mk(t), createTextNode: (t) => new TX(t),
  head: mk('head'), body: mk('body'), documentElement: mk('html'),
  addEventListener() {}, removeEventListener() {}, getElementById: (id) => (id === 'toast' ? toastEl : null),
};
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); }, clear: () => store.clear(),
};
localStorage.setItem('admin.lang', 'ru');
globalThis.window = {
  location: { hostname: 'localhost', reload() {} }, localStorage, addEventListener() {}, dispatchEvent() { return true; },
  easymed: { state: { user: { id: 2, role: 'admin', is_admin: true } } },
  CLINIC: { id: 1 },
  confirm: () => true,
};
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();

const base = { is_active: true, is_local: true, extra_roles: [], middle_name: '', email: '', branch_id: 1,
  service_rates: [], referral_rates: [], inpatient_rates: [], scheduling_mode: 'schedulable', role: 'nurse', staff_type: 'mid_low', is_doctor: false };
// График не задан: '' (так его хранит большинство сотрудников, заведённых до «Рабочих часов»).
const UNSET = { ...base, id: 4, username: 'nurse.unset', full_name: 'Каримова Дилноза', last_name: 'Каримова', first_name: 'Дилноза',
  phone: '+998901110002', working_hours: '' };
// Старая форма экрана «Сотрудники» — {on, from, to}; вторника нет вовсе (выходной).
const OLD_SHAPE = JSON.stringify({ mon: { on: true, from: '08:00', to: '17:00' }, wed: { on: true, from: '09:00', to: '18:00' }, sat: { on: false, from: '09:00', to: '13:00' } });
const LISTED = { ...base, id: 5, username: 'nurse.old', full_name: 'Юсупова Мадина', last_name: 'Юсупова', first_name: 'Мадина',
  phone: '+998901110003', working_hours: OLD_SHAPE };

const writes = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const method = opts.method || 'GET';
  if (u === '/api/users' && method === 'GET') return { ok: true, status: 200, json: async () => ({ users: [UNSET, LISTED] }) };
  if (u.startsWith('/api/users')) {
    writes.push({ u, method, body: opts.body ? JSON.parse(opts.body) : undefined });
    return { ok: true, status: 200, json: async () => ({ user: {} }) };
  }
  if (u === '/api/db') {
    const desc = opts.body ? JSON.parse(opts.body) : {};
    const rows = desc.table === 'branches' ? [{ id: 1, name: 'Чиланзар' }] : [];
    return { ok: true, status: 200, json: async () => ({ data: rows }) };
  }
  return { ok: true, status: 200, json: async () => ({ data: [] }) };
};

const { renderEmployees } = await import('../views/employees.js');

const walk = (e, o = []) => { o.push(e); for (const c of e.children || []) walk(c, o); return o; };
const textOf = (el) => walk(el).map((n) => n._t || '').join(' ');
const tags = (root, tag) => walk(root).filter((n) => n.tagName === String(tag).toUpperCase());
const byClass = (root, c) => walk(root).filter((n) => String(n.className || '').split(/\s+/).includes(c));
const buttonWith = (root, text) => tags(root, 'button').find((b) => textOf(b).includes(text));
const sh = (root, key) => walk(root).filter((n) => n.attrs && n.attrs['data-sh'] === key);
async function flush() { for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0)); }
const change = (el, v) => { if (typeof v === 'boolean') el.checked = v; else el.value = v; el.dispatchEvent({ type: 'change', target: el }); el.dispatchEvent({ type: 'input', target: el }); };
const setPhone = (card, v) => {
  const ph = byClass(card, 'ph-wrap')[0];
  ph.input.value = v; ph.input.dispatchEvent({ type: 'input' }); ph.dispatchEvent({ type: 'input' });
};

let container;
async function openCard(username) {
  document.body.children.length = 0;
  writes.length = 0;
  toasts.length = 0;
  container = mk('div');
  await renderEmployees(container);
  await flush();
  const row = tags(container, 'tr').find((r) => textOf(r).includes('@' + username));
  assert.ok(row, 'нет строки @' + username);
  row.dispatchEvent({ type: 'click', currentTarget: null, preventDefault() {}, stopPropagation() {} });
  await flush();
  return document.body.children.find((c) => c.className === 'modal');
}
async function tab(card, label) {
  const item = walk(card).filter((n) => n._l && n._l.click && textOf(n).includes(label)).pop();
  assert.ok(item, 'нет раздела «' + label + '» в рейке');
  item.click();
  await flush();
}
async function save(card) {
  buttonWith(card, 'Сохранить сотрудника').click();
  await flush();
}
/** Открыть окно дня в строке (0 — Пн), поменять поля, «Сохранить». */
function editDay(card, i, edits) {
  const row = sh(card, 'row')[i];
  sh(row, 'edit')[0].click();
  const ed = sh(card, 'dayEditor')[0];
  assert.ok(ed, 'окно дня не открылось');
  for (const [key, v] of Object.entries(edits)) change(sh(ed, key)[0], v);
  sh(ed, 'save')[0].click();
}
const canonical = (o) => ({ enabled: true, from: '09:00', to: '18:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false, ...o });

test('график не задан: каждый день «09:00–18:00 · не задано», правка телефона часы не пишет', async () => {
  const card = await openCard('nurse.unset');
  await tab(card, 'Рабочее время');
  const rows = sh(card, 'row');
  assert.equal(rows.length, 7, 'раздел рисует не окно «Рабочих часов»');
  for (const r of rows) {
    assert.match(textOf(r), /09:00–18:00/, 'не заданный день — не 09:00–18:00: ' + textOf(r));
    assert.match(textOf(r), /не задано/, 'не заданный день не помечен: ' + textOf(r));
  }
  assert.equal(tags(card, 'input').filter((i) => i.attrs.type === 'time').length, 0, 'старая сетка с полями времени осталась');
  await tab(card, 'Личные данные');
  setPhone(card, '+998 90 111 00 22');
  await save(card);
  assert.equal(writes.length, 1, 'карточка не ушла на сервер');
  assert.ok(!('working_hours' in writes[0].body), 'не тронутый график ушёл с правкой телефона: ' + JSON.stringify(writes[0].body.working_hours));
});

test('график не задан: изменили понедельник — уходит вся неделя в одной форме, обед и ночь на месте', async () => {
  const card = await openCard('nurse.unset');
  await tab(card, 'Рабочее время');
  editDay(card, 0, { from: '08:00', to: '14:00', lunch: true, lunchFrom: '11:00', lunchTo: '11:30' });
  editDay(card, 4, { from: '20:00', to: '08:00', overnight: true });
  assert.ok(!textOf(card).includes('не задано'), 'после изменения «не задано» осталось');
  await save(card);
  assert.equal(writes.length, 1, 'карточка не ушла на сервер');
  const wh = JSON.parse(writes[0].body.working_hours);
  assert.deepEqual(Object.keys(wh), ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], 'ушла не вся неделя');
  assert.deepEqual(wh.mon, canonical({ from: '08:00', to: '14:00', lunchEnabled: true, lunchFrom: '11:00', lunchTo: '11:30' }));
  assert.deepEqual(wh.fri, canonical({ from: '20:00', to: '08:00', overnight: true }));
  assert.deepEqual(wh.sat, canonical({}), 'нетронутый день — как записывал календарь: 09:00–18:00');
  for (const d of Object.values(wh)) assert.ok(!('on' in d), 'старая форма {on} в сохранении: ' + JSON.stringify(d));
});

test('старая форма {on,…}: читается правилом движка; нетронутая не уходит; изменённая — каноническая', async () => {
  let card = await openCard('nurse.old');
  await tab(card, 'Рабочее время');
  const rows = sh(card, 'row');
  assert.match(textOf(rows[0]), /08:00–17:00/);
  assert.match(textOf(rows[1]), /Выходной/, 'дня нет в графике — выходной (так читает движок)');
  assert.match(textOf(rows[5]), /Выходной/);
  assert.ok(!textOf(card).includes('не задано'), 'заданный график помечен «не задано»');
  await tab(card, 'Личные данные');
  setPhone(card, '+998 90 111 00 33');
  await save(card);
  assert.ok(!('working_hours' in writes[0].body), 'нетронутый старый график переписан правкой телефона');

  card = await openCard('nurse.old');
  await tab(card, 'Рабочее время');
  editDay(card, 1, { enabled: true, from: '10:00', to: '16:00' });
  await save(card);
  const wh = JSON.parse(writes[0].body.working_hours);
  assert.deepEqual(wh.mon, canonical({ from: '08:00', to: '17:00' }), 'понедельник потерял свои часы');
  assert.deepEqual(wh.tue, canonical({ from: '10:00', to: '16:00' }));
  assert.deepEqual(wh.thu, canonical({ enabled: false }), 'дня не было — выходной, и остаётся выходным');
  assert.deepEqual(wh.sat, canonical({ enabled: false, to: '13:00' }));
});

test('сетка дней week-hours.js у «Сотрудников» больше не живёт — только у часов здания', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../views/employees.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /weekHoursGrid/);
  assert.match(src, /import \{ weekEditor \} from '\.\/staff-hours-day\.js'/);
});

test('новые строки карточки — статьи словаря ru / uz / en без кириллицы', async () => {
  const { STRINGS } = await import('../i18n-strings.js');
  const bad = [];
  for (const k of ['График не задан: календарь записывает 09:00–18:00 каждый день. Изменённый день задаёт весь график.',
    'Клиника закрыта в этот день', 'Часы клиники: {from}–{to}', 'не задано', '{day}: {problem}']) {
    const e = STRINGS[k];
    if (!e || e.ru !== k || !e.uz || !e.en) { bad.push(k + ' — нет статьи'); continue; }
    if (/[Ѐ-ӿ]/.test(e.uz + e.en)) bad.push(k + ' — кириллица');
  }
  assert.deepEqual(bad, []);
});
