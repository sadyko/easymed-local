// STAFF_HOURS_V1 (шаг 14) — СТАРАЯ КАРТОЧКА СОТРУДНИКА (views/employee-editor.js, «Сотрудники»
// раздела таблиц) ПРАВИТ ЧАСЫ ТЕМ ЖЕ ОКНОМ, ЧТО «РАБОЧИЕ ЧАСЫ».
//
// Прежде у неё была своя сетка дней: она читала только объект (строка JSON из базы
// пропускалась, и график показывался выдуманным «Пн–Пт»), писала день без «Ночной смены» и
// на КАЖДОМ сохранении записывала эту выдумку обратно — правка телефона задавала сотруднику
// график. Теперь:
//   • график читается normalizeWeek (строка или объект, любая из старых форм) — как у движка;
//   • не заданный — «09:00–18:00 · не задано» у каждого дня, и в запись он не попадает, пока
//     день не изменили (workingHoursPayload → undefined);
//   • изменённый — вся неделя одной формой дня (обед, «Ночная смена»).
import test from 'node:test';
import assert from 'node:assert/strict';

class F {
    constructor(t) { this.tagName = String(t).toUpperCase(); this.style = {}; this.children = []; this.attrs = {}; this.className = ''; this._t = ''; this._l = {}; this.dataset = {}; this.value = ''; }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
    append(...cs) { for (const c of cs) if (c) this.children.push(c); }
    get firstChild() { return this.children[0] || null; }
    replaceChildren() { this.children.length = 0; }
    setAttribute(k, v) {
        this.attrs[k] = String(v); if (k === 'value') this.value = String(v);
        if (k === 'checked') this.checked = true;
        if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = String(v);
    }
    getAttribute(k) { return this.attrs[k] ?? null; }
    hasAttribute(k) { return k in this.attrs; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    dispatchEvent(e) { for (const fn of this._l[e.type] || []) fn(e); return true; }
    click() { this.dispatchEvent({ type: 'click', currentTarget: this, preventDefault() {}, stopPropagation() {} }); }
    focus() {} blur() {} scrollTo() {} remove() { const i = document.body.children.indexOf(this); if (i > -1) document.body.children.splice(i, 1); } select() {}
    querySelectorAll() { return []; }
    querySelector() { return null; }
    get textContent() { return this._t; } set textContent(v) { this._t = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return true; }
}
class TX extends F { constructor(t) { super('#text'); this.nodeType = 3; this._t = String(t); } }
function mk(t) {
    const el = new F(t);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set() { el.content.firstChild = new F('svg'); }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = F;
globalThis.Event = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
globalThis.document = {
    createElement: mk, createElementNS: (_n, t) => mk(t), createTextNode: (t) => new TX(t),
    head: mk('head'), body: mk('body'), documentElement: mk('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
};
const store = new Map();
globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }, clear: () => store.clear(),
};
localStorage.setItem('admin.lang', 'ru');
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage, addEventListener() {},
    easymed: { state: { user: { id: 2, role: 'admin', is_admin: true, company_id: 1 } } },
    CLINIC: { id: 1 },
    confirm: () => true,
};
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();

const UPDATES = [];   // что карточка записала в users
globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u === '/api/db') {
        const desc = opts.body ? JSON.parse(opts.body) : {};
        if (desc.table === 'users' && desc.op === 'update') { UPDATES.push(desc); return { ok: true, status: 200, json: async () => ({ data: null, count: 1 }) }; }
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: [] }), text: async () => '{"data":[]}' };
};

const { openEmployeeEditor, buildEmp, workingHoursPayload } = await import('../views/employee-editor.js');

const walk = (e, o = []) => { o.push(e); for (const c of e.children || []) walk(c, o); return o; };
const textOf = (el) => walk(el).map((n) => n._t || '').join(' ');
const tags = (root, tag) => walk(root).filter((n) => n.tagName === String(tag).toUpperCase());
const buttonWith = (root, text) => tags(root, 'button').find((b) => textOf(b).includes(text));
const sh = (root, key) => walk(root).filter((n) => n.attrs && n.attrs['data-sh'] === key);
async function flush() { for (let i = 0; i < 16; i += 1) await new Promise((r) => setTimeout(r, 0)); }
const change = (el, v) => { if (typeof v === 'boolean') el.checked = v; else el.value = v; el.dispatchEvent({ type: 'change', target: el }); el.dispatchEvent({ type: 'input', target: el }); };
const LOOKUPS = { services: [], branches: [], roles: [] };
const canonical = (o) => ({ enabled: true, from: '09:00', to: '18:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false, ...o });
// Фамилия и имя — выдуманные (публичный репозиторий).
const ROW = { id: 9, full_name: 'Тестова Анна', last_name: 'Тестова', first_name: 'Анна', role: 'admin', working_hours: '' };

async function openSchedule(row) {
    document.body.children.length = 0;
    UPDATES.length = 0;
    await openEmployeeEditor({ row });
    await flush();
    const overlay = document.body.children.find((c) => c.className === 'emp-overlay');
    assert.ok(overlay, 'карточка не открылась');
    const item = walk(overlay).filter((n) => n._l && n._l.click && textOf(n).includes('Рабочее время')).pop();
    assert.ok(item, 'нет раздела «Рабочее время»');
    item.click();
    await flush();
    return overlay;
}
async function save(overlay) {
    buttonWith(overlay, 'Сохранить сотрудника').click();
    await flush();
}

test('buildEmp: график — строка JSON любой формы, читается как у движка; не заданный — «не задан»', () => {
    const unset = buildEmp({ id: 1, working_hours: '' }, LOOKUPS);
    assert.equal(unset.hoursSet, false);
    assert.deepEqual(unset.week.sat, canonical({}), 'не заданный график — 09:00–18:00 каждый день, как записывает календарь');
    assert.equal(workingHoursPayload(unset), undefined, 'не тронутый не заданный график не пишется');

    const old = buildEmp({ id: 2, working_hours: JSON.stringify({ mon: { on: true, from: '08:00', to: '17:00' }, fri: { enabled: true, from: '20:00', to: '08:00', overnight: true } }) }, LOOKUPS);
    assert.equal(old.hoursSet, true);
    assert.deepEqual(old.week.mon, canonical({ from: '08:00', to: '17:00' }));
    assert.deepEqual(old.week.tue, canonical({ enabled: false }), 'дня нет в графике — выходной');
    assert.deepEqual(old.week.fri, canonical({ from: '20:00', to: '08:00', overnight: true }));
    assert.equal(workingHoursPayload(old), undefined, 'не тронутый график не переписывается');
    old.hoursTouched = true;
    const out = workingHoursPayload(old);
    assert.deepEqual(Object.keys(out), ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
    assert.deepEqual(out.fri, canonical({ from: '20:00', to: '08:00', overnight: true }));

    const obj = buildEmp({ id: 3, working_hours: { wed: { enabled: true, from: '10:00', to: '15:00' } } }, LOOKUPS);
    assert.deepEqual(obj.week.wed, canonical({ from: '10:00', to: '15:00' }), 'объект из базы — тоже');
});

test('карточка: не заданный график — «не задано», сохранение без правки часов их не пишет', async () => {
    const overlay = await openSchedule(ROW);
    const rows = sh(overlay, 'row');
    assert.equal(rows.length, 7, 'раздел рисует не окно «Рабочих часов»');
    for (const r of rows) assert.match(textOf(r), /09:00–18:00.*не задано/, 'день: ' + textOf(r));
    assert.equal(tags(overlay, 'input').filter((i) => i.attrs.type === 'time').length, 0, 'старая сетка с полями времени осталась');
    await save(overlay);
    assert.equal(UPDATES.length, 1, 'карточка не записалась');
    assert.ok(!JSON.stringify(UPDATES[0]).includes('working_hours'), 'не тронутый график записан: ' + JSON.stringify(UPDATES[0]));
});

test('карточка: изменили день — пишется вся неделя одной формой, с «Ночной сменой»', async () => {
    const overlay = await openSchedule(ROW);
    sh(sh(overlay, 'row')[4], 'edit')[0].click();
    const ed = sh(overlay, 'dayEditor')[0];
    change(sh(ed, 'from')[0], '20:00');
    change(sh(ed, 'to')[0], '08:00');
    change(sh(ed, 'overnight')[0], true);
    sh(ed, 'save')[0].click();
    assert.ok(!textOf(overlay).includes('не задано'), '«не задано» осталось после изменения');
    await save(overlay);
    assert.equal(UPDATES.length, 1, 'карточка не записалась');
    const sent = JSON.stringify(UPDATES[0]);
    const m = /"working_hours":(\{.*?\}\}|"[^"]*")/.exec(sent);
    assert.ok(m, 'график не записан: ' + sent);
    const wh = typeof JSON.parse(m[1]) === 'string' ? JSON.parse(JSON.parse(m[1])) : JSON.parse(m[1]);
    assert.deepEqual(Object.keys(wh), ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
    assert.deepEqual(wh.fri, canonical({ from: '20:00', to: '08:00', overnight: true }));
    assert.deepEqual(wh.sun, canonical({}), 'нетронутый день — как записывал календарь');
});

test('часы здания: закрытый день, смена за часами, ночная смена — названы; круглосуточное и без распорядка — молчат', async () => {
    const { clinicBoundWarnings } = await import('../views/employee-editor.js');
    const week = buildEmp({ id: 4, working_hours: JSON.stringify({
        mon: { enabled: true, from: '08:00', to: '17:00' }, tue: { enabled: true, from: '09:00', to: '18:00' },
        wed: { enabled: true, from: '20:00', to: '08:00', overnight: true }, sun: { enabled: true, from: '10:00', to: '14:00' },
    }) }, LOOKUPS).week;
    const branch = { id: 1, is_24_7: false, working_hours: JSON.stringify({
        mon: { on: true, from: '09:00', to: '18:00' }, tue: { on: true, from: '09:00', to: '18:00' },
        wed: { on: true, from: '09:00', to: '18:00' }, sun: { on: false, from: '09:00', to: '18:00' },
    }) };
    assert.deepEqual(clinicBoundWarnings(week, branch), [
        { day: 'mon', from: '09:00', to: '18:00' },
        { day: 'wed', from: '09:00', to: '18:00' },
        { day: 'sun', closed: true },
    ]);
    assert.deepEqual(clinicBoundWarnings(week, { ...branch, is_24_7: true }), []);
    assert.deepEqual(clinicBoundWarnings(week, { id: 1, working_hours: '{}' }), [], 'распорядок не задан — не «закрыто всегда»');
    assert.deepEqual(clinicBoundWarnings(week, null), []);
});
