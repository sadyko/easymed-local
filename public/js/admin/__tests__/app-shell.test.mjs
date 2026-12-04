// NO_TABS_APPBAR_V1 / NAV_ACTIVE_FILLED_V1 / MOTION_TOKENS_V1 / NO_GREETING_V1
// (2026-09-05, owner: «remove this shitty tabs. completely. and create patient
// button.» + docs/plans/2026-09-05-ui-redesign-and-calendar.md, задачи 1 и 3)
//
// THE SHELL, DRIVEN — not read.
//
// Almost every other test in this directory reads admin.js as TEXT, because
// admin.js is the entry script: it imports seventy view modules and calls
// boot() at module scope. That is exactly why the shell was the one part of
// this app nobody tested by USING it — and exactly where a memory leak can
// live unnoticed, since a leak is invisible in source and invisible on screen.
// So this file boots the real shell against a fake DOM and a fake transport,
// and then navigates it the way a person does.
//
// What is real here: admin.js's router, its pane cache, its sidebar renderer,
// permissions.js, i18n.js, and every view module the switch can reach. What is
// faked: the DOM, `fetch` (answers from a tiny in-memory world), and the
// clock-free bits of the browser (rAF, matchMedia).
//
// The five claims:
//   1. THE TAB STRIP IS GONE — element, painter, globals-that-painted-it, and
//      the CSS of both generations of it.
//   2. THE CACHE IS BOUNDED — walk four routes and at most VIEW_CACHE_MAX view
//      panes stay mounted; walk three and come back and none of them re-rendered
//      (the cache still does the job the tab strip was secretly doing).
//   3. THE CONTROLS SURVIVED — reload/bell/branch/lang/account are in the app
//      bar, wired, and the bar carries the section title the tabs used to.
//   4. THE ACTIVE MENU ITEM IS A FILLED BUTTON — in all three skins, with its
//      badge and lock still legible on the fill, and focus still visible.
//   5. NO GREETING SURVIVES ANYWHERE — and the two controls that were hiding
//      inside the greeting bands still exist and still work.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUB  = path.resolve(HERE, '..', '..', '..');            // …/public
const REPO = path.resolve(PUB, '..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');

// ===========================================================================
// Fake DOM — same lineage as inpatient-route.test.mjs, plus the few extras the
// SHELL needs that a single view never did: parent links, id lookup anywhere
// in the tree (the shell's chrome elements are not children of <body>),
// querySelector for a handful of class selectors, and `display` on style.
// ===========================================================================
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = makeStyle(); this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {};
        this.dataset = {}; this.value = ''; this.hidden = false;
        this._parent = null;
    }
    appendChild(c) { if (c && typeof c === 'object') c._parent = this; this.children.push(c); return c; }
    append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new FakeText(c) : c); }
    insertBefore(c, ref) {
        if (c && typeof c === 'object') c._parent = this;
        const i = ref ? this.children.indexOf(ref) : -1;
        if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
        return c;
    }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c._parent = null; } return c; }
    get firstChild() { return this.children[0] || null; }
    replaceChildren() { this.children.length = 0; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    // BACK_TO_ALLOWED_V1 — обработчик, назначенный СВОЙСТВОМ (el.onclick = …,
    // так оболочка вешает возврат), в браузере срабатывает наравне со
    // слушателями; без этой строки стенд молча «нажимал» и ничего не делал.
    dispatchEvent(e) {
        for (const fn of this._l[e.type] || []) fn(e);
        const prop = this['on' + e.type];
        if (typeof prop === 'function') prop.call(this, e);
        return true;
    }
    click() { this.dispatchEvent({ type: 'click', currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
    closest() { return null; }
    querySelector(sel) { return descendants(this).find((n) => matches(n, sel)) || null; }
    querySelectorAll(sel) { return descendants(this).filter((n) => matches(n, sel)); }
    remove() { if (this._parent) this._parent.removeChild(this); }
    focus() {} blur() {} scrollIntoView() {}
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() {
        const s = this;
        const list = () => String(s.className || '').split(/\s+/).filter(Boolean);
        return {
            contains: (c) => list().includes(c),
            add: (c) => { if (!list().includes(c)) s.className = list().concat(c).join(' '); },
            remove: (c) => { s.className = list().filter((x) => x !== c).join(' '); },
            toggle: (c, on) => { const has = list().includes(c); const want = on === undefined ? !has : !!on; s.className = (want ? list().concat(has ? [] : [c]) : list().filter((x) => x !== c)).join(' '); },
        };
    }
    get isConnected() { return true; }
    // <select> surface — registration.js reads sel.options[sel.selectedIndex]
    // to turn the chosen name back into a row id.
    get options() { return this.children.filter((c) => c.tagName === 'OPTION'); }
    get selectedIndex() {
        const o = this.options;
        const i = o.findIndex((x) => x.selected === true || x.attrs.selected !== undefined);
        return i < 0 ? (o.length ? 0 : -1) : i;
    }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }

// `style` must stay a plain assignable bag (views do Object.assign(el.style,…))
// AND answer setProperty/removeProperty, which several screens use for CSS
// custom properties. Non-enumerable so Object.assign never copies them around.
function makeStyle() {
    const st = {};
    Object.defineProperties(st, {
        setProperty:    { value(k, v) { st[k] = v; }, enumerable: false },
        removeProperty: { value(k) { delete st[k]; }, enumerable: false },
        getPropertyValue: { value(k) { return st[k] ?? ''; }, enumerable: false },
    });
    return st;
}

function descendants(root, out = []) {
    for (const c of root.children || []) { out.push(c); descendants(c, out); }
    return out;
}
// A deliberately small selector engine: '.cls', '#id', 'tag', and 'a.b' —
// everything the shell actually asks for.
function matches(node, sel) {
    if (!node || !sel) return false;
    for (const part of String(sel).trim().split(/\s+/).slice(-1)) {
        const cls = part.match(/\.[A-Za-z0-9_-]+/g) || [];
        const id  = (part.match(/#([A-Za-z0-9_-]+)/) || [])[1];
        const tag = (part.match(/^[A-Za-z][A-Za-z0-9]*/) || [])[0];
        const have = String(node.className || '').split(/\s+/);
        if (tag && node.tagName !== tag.toUpperCase()) return false;
        if (id && node.attrs.id !== id) return false;
        for (const c of cls) if (!have.includes(c.slice(1))) return false;
        return true;
    }
    return false;
}
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', {
            set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; },
            get() { return ''; },
        });
    }
    return el;
}
globalThis.Node = FakeNode;

// ---- The real shell markup, rebuilt from public/admin.html --------------
// Not hand-invented: the ids and classes below are asserted against the real
// file in the «app bar» test, so this harness cannot drift away from the page.
//
// SHELL_TESTS_DEPT_TOPNAV_V1 (2026-11-23) — разметка повторяет admin.html после
// DEPT_TOPNAV_V1 / CONTROLS_IN_DEPTBAR_V1 (2026-11-21): полоса разделов сверху
// (знак клиники, вкладки #dept-nav, органы управления, #rail-open), колонка
// функций #app-rail со своей шапкой (#rail-title, #sidebar-toggle), подложка
// #rail-scrim, в строке экрана — «назад» и имя. Без #dept-nav оболочка вкладок
// разделов не рисует вовсе (renderSectionTabs выходит молча), и переключатель
// языка проверялся бы без полосы, которую человек видит первой.
const BODY = mkEl('body');
const APP  = mkEl('div'); APP.className = 'app'; BODY.appendChild(APP);
function shellEl(tag, id, cls) { const e = mkEl(tag); if (id) e.setAttribute('id', id); if (cls) e.className = cls; return e; }
const SIDEBAR   = shellEl('nav', 'sidebar-body', 'sidebar-body');
const DEPT_NAV  = shellEl('nav', 'dept-nav', 'dept-nav');
const RAIL_TITLE = shellEl('h2', 'rail-title', 'rail-title');
const RAIL_OPEN = shellEl('button', 'rail-open', 'deptbar-menu');
const APPBAR    = shellEl('header', 'topbar', 'appbar');
// APPBAR_BACK_V1 / BACK_TO_ALLOWED_V1 — кнопка «назад» в верхней панели
// (public/admin.html: <button id="section-back" class="appbar-back" hidden>).
// Без неё оболочка ловит null и весь возврат в этом стенде молчал бы.
const BACK_EL   = shellEl('button', 'section-back', 'appbar-back'); BACK_EL.hidden = true;
const TITLE_EL  = shellEl('h1', 'section-title', 'appbar-title');
const CONTROLS  = shellEl('div', null, 'appbar-controls');
const RELOAD_EL = shellEl('button', 'topbar-reload', 'appbar-reload');
const BELL_EL   = shellEl('div', 'topbar-bell', 'topbar-bell');
const BRANCH_EL = shellEl('div', 'branch-picker', 'branch-picker');
const LANG_EL   = shellEl('div', 'topbar-lang', 'topbar-lang');
for (const code of ['uz', 'ru', 'en']) { const b = mkEl('button'); b.dataset.lang = code; b.setAttribute('data-lang', code); LANG_EL.appendChild(b); }
const USER_BTN  = shellEl('button', 'user-card-btn', 'user-card user-card--topbar');
const USER_POP  = shellEl('div', 'user-popover', 'user-popover'); USER_POP.hidden = true;
const VIEW_ROOT = shellEl('div', 'view-root');
// paintUserCard() writes into these three; without them boot() throws before
// it ever reaches the app shell — and a shell test that never booted is worse
// than no test at all.
const AVATAR_EL = shellEl('div', 'user-avatar', 'avatar');
const UNAME_EL  = shellEl('div', 'user-name', 'user-name');
const UROLE_EL  = shellEl('div', 'user-role', 'user-role');
USER_BTN.appendChild(AVATAR_EL); USER_BTN.appendChild(UNAME_EL); USER_BTN.appendChild(UROLE_EL);
CONTROLS.appendChild(RELOAD_EL); CONTROLS.appendChild(BELL_EL); CONTROLS.appendChild(BRANCH_EL);
CONTROLS.appendChild(LANG_EL); CONTROLS.appendChild(USER_BTN); CONTROLS.appendChild(USER_POP);
APPBAR.appendChild(BACK_EL); APPBAR.appendChild(TITLE_EL);
const MAIN = mkEl('main'); MAIN.className = 'main'; MAIN.setAttribute('data-region', 'content');
MAIN.appendChild(APPBAR); MAIN.appendChild(VIEW_ROOT);
// SHELL_TESTS_DEPT_TOPNAV_V1 — полоса разделов: знак и имя клиники, вкладки,
// органы управления (переехали из строки экрана), кнопка выдвижной колонки.
const DEPTBAR = shellEl('header', null, 'deptbar'); DEPTBAR.setAttribute('data-region', 'departments');
const BRAND = shellEl('div', null, 'deptbar-brand');
const BRAND_TXT = shellEl('div', null, 'brand-text');
BRAND_TXT.appendChild(shellEl('div', null, 'brand-sub')); BRAND_TXT.appendChild(shellEl('div', null, 'brand-name'));
BRAND.appendChild(shellEl('div', 'sidebar-logo', 'brand-mark')); BRAND.appendChild(BRAND_TXT);
DEPTBAR.appendChild(BRAND); DEPTBAR.appendChild(DEPT_NAV); DEPTBAR.appendChild(CONTROLS); DEPTBAR.appendChild(RAIL_OPEN);
// Колонка функций раздела — со своей шапкой.
const ASIDE = shellEl('aside', 'app-rail', 'sidebar'); ASIDE.setAttribute('data-region', 'rail');
const RAIL_HEAD = shellEl('div', null, 'rail-head');
RAIL_HEAD.appendChild(RAIL_TITLE); RAIL_HEAD.appendChild(shellEl('button', 'sidebar-toggle', 'sidebar-toggle'));
ASIDE.appendChild(RAIL_HEAD);
ASIDE.appendChild(SIDEBAR);
const SCRIM = shellEl('div', 'rail-scrim', 'rail-scrim'); SCRIM.hidden = true;
APP.appendChild(DEPTBAR);
APP.appendChild(ASIDE);
APP.appendChild(SCRIM);
APP.appendChild(MAIN);

const byId = (id) => descendants(BODY).find((n) => n.attrs.id === id) || null;
// Icon() renders through a <template>, so a button's textContent also carries
// the raw SVG markup. Read the label the way a person does: the text nodes
// that are NOT inside an <svg>.
function labelOf(el) {
    let out = '';
    (function walk(n) {
        if (!n || n.tagName === 'SVG') return;
        out += n._text || '';
        for (const c of n.children || []) walk(c);
    })(el);
    return out.trim();
}

let reloaded = 0;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: BODY, documentElement: mkEl('html'), title: 'Easy-Med',
    addEventListener() {}, removeEventListener() {},
    getElementById: byId,
    querySelector: (sel) => (matches(APP, sel) ? APP : descendants(BODY).find((n) => matches(n, sel)) || null),
    querySelectorAll: (sel) => descendants(BODY).filter((n) => matches(n, sel)),
    get activeElement() { return null; },
};
const lsStore = new Map([['admin.lang', 'ru']]);
globalThis.localStorage = {
    getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => { lsStore.set(k, String(v)); },
    removeItem: (k) => { lsStore.delete(k); },
    clear: () => lsStore.clear(),
};
globalThis.window = {
    location: { hostname: 'localhost', hash: '', reload: () => { reloaded++; } },
    localStorage: globalThis.localStorage,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    scrollTo() {}, scrollY: 0,
    document: globalThis.document,
};
globalThis.location = globalThis.window.location;
globalThis.history = { state: null, pushState(st, _t, url) { this.state = st; this.url = url; }, replaceState(st, _t, url) { this.state = st; this.url = url; } };
Object.defineProperty(globalThis, 'navigator', { value: { language: 'ru' }, configurable: true });
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.cancelAnimationFrame = () => {};

// ---- Fake transport. Every screen this test opens is allowed to be EMPTY;
// what is under test is the shell around them, not their contents. ---------
const ME = { id: 'u-1', username: 'admin', full_name: 'Админ Тестов', role: 'admin', is_super_admin: true, is_active: true, company_id: 'c-1' };
globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.startsWith('/api/auth/me')) return ok({ user: ME });
    if (u.startsWith('/api/rpc/')) return ok({ data: null });
    if (u.startsWith('/api/db')) {
        let op = 'select';
        try { op = JSON.parse(opts.body || '{}').op || 'select'; } catch (_) {}
        return ok({ data: op === 'select' ? [] : null, count: 0 });
    }
    return ok({});
};

const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

// The shell and several screens start recurring timers (nav-count refresh,
// queue polling, sync tickers). In a browser the page eventually goes away; in
// a test runner they hold the event loop open forever. Record them and stop
// them in the last test — the alternative is --test-force-exit, which would
// also hide a real hang.
const appIntervals = new Set();
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => { const id = realSetInterval(...a); appIntervals.add(id); return id; };

// ===========================================================================
// Boot the real shell.
// ===========================================================================
await import('../../admin.js');
await settle(400);

const shell = () => globalThis.window.easymed;
const panes = () => descendants(VIEW_ROOT).filter((n) => String(n.className || '').split(/\s+/).includes('view-pane'));
const navItems = () => descendants(SIDEBAR).filter((n) => String(n.className || '').split(/\s+/).includes('nav-item'));
const navItemFor = (label) => navItems().find((n) => labelOf(n).includes(label));
async function go(view, payload) { shell().navigate(view, payload ?? null); await settle(60); }
async function perms_setFull() { (await import('../permissions.js')).setFullAccess('Admin'); }

test('оболочка поднялась и навигация живая', () => {
    assert.ok(shell(), 'window.easymed не появился — boot() не дошёл до startApp()');
    assert.equal(typeof shell().navigate, 'function');
});

// ===========================================================================
// 1. ВКЛАДОК БОЛЬШЕ НЕТ
// ===========================================================================
test('полосы вкладок нет ни в разметке, ни в коде, ни в стилях', () => {
    const html = read('public/admin.html');
    for (const dead of ['id="tab-strip"', 'ts-tabs-area', 'ts-controls']) {
        assert.ok(!html.includes(dead), 'в admin.html осталась вкладочная разметка: ' + dead);
    }

    const js = read('public/js/admin.js');
    // Не просто «элемент убрали» — убрали ВЕСЬ механизм: состояние, отрисовку,
    // закрытие, перетаскивание и вставку стилей полосы на старте.
    for (const dead of ['state.tabs', 'activeTabId', 'paintTabStrip', 'closeTab(', 'reorderTab', 'injectTabStyles', 'ts-tab', 'view-tab-root']) {
        assert.ok(!js.includes(dead), 'в admin.js остался обломок вкладок: ' + dead);
    }
    // И горячих клавиш вкладок тоже нет — Ctrl+W закрывал вкладку, закрывать
    // больше нечего, а перехваченный Ctrl+W хуже, чем неперехваченный.
    assert.ok(!/e\.key === 'w'/.test(js), 'Ctrl+W всё ещё перехватывается');

    for (const file of ['public/css/admin.css', 'public/css/admin-views.css']) {
        const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');   // текст решений — не правила
        for (const dead of ['.ts-tab', '.ts-tabs-area', '.tab-strip', '.tab-item', '.tab-close']) {
            assert.ok(!css.includes(dead), file + ': осталось правило ' + dead);
        }
    }

    // И в живом дереве.
    assert.equal(byId('tab-strip'), null);
    assert.equal(descendants(BODY).filter((n) => String(n.className).includes('view-tab-root')).length, 0);
});

// ===========================================================================
// 2. КЭШ ЭКРАНОВ — ОГРАНИЧЕН, НО РАБОТАЕТ
//
// Полоса вкладок была ещё и КЭШЕМ: каждый маршрут держал свой смонтированный
// DOM, поэтому прокрутка, фильтры и наполовину заполненные формы переживали
// уход на другой экран. Убрать полосу — не повод выбросить кэш; повод его
// ограничить, потому что закрывать вкладки больше нечем.
// ===========================================================================
test('кэш экранов ограничен: четыре маршрута — не больше трёх смонтированных', async () => {
    await go('patients'); await go('discharge'); await go('queue'); await go('labs');
    assert.ok(panes().length <= 3, 'смонтировано панелей: ' + panes().length + ' — кэш не ограничен, это утечка');
    // И ровно три, а не одна: ограничение не должно выродиться в «кэша нет».
    assert.equal(panes().length, 3);
    // Видна ровно одна.
    assert.equal(panes().filter((p) => p.style.display !== 'none').length, 1);
});

test('возврат на недавний экран НЕ перерисовывает его — состояние переживает уход', async () => {
    await go('patients'); await go('discharge'); await go('queue');
    const patientsPane = panes().find((p) => p.dataset.viewKey === 'patients');
    assert.ok(patientsPane, 'панель «Пациенты» выпала из кэша раньше времени');
    // Метка, которую переживёт только НЕ перерисованный узел.
    patientsPane._probe = 'состояние экрана';
    await go('patients');
    const again = panes().find((p) => p.dataset.viewKey === 'patients');
    assert.equal(again, patientsPane, 'панель пересобрали заново');
    assert.equal(again._probe, 'состояние экрана', 'экран перерисовали — прокрутка и фильтры потеряны');
    assert.notEqual(again.style.display, 'none', 'вернулись на экран, а он спрятан');
});

test('вытесненная панель размонтируется, а не прячется', async () => {
    await go('patients'); await go('discharge'); await go('queue');
    const first = panes().find((p) => p.dataset.viewKey === 'patients');
    await go('labs');   // четвёртый — «Пациенты» самые старые
    assert.ok(!panes().includes(first), '«Пациенты» всё ещё в #view-root');
    assert.equal(first._parent, null, 'узел остался висеть в дереве — это и есть утечка');
    // И открывается снова как ни в чём не бывало.
    await go('patients');
    assert.ok(panes().some((p) => p.dataset.viewKey === 'patients'));
});

test('повторный клик по своему же разделу не дёргает страницу', async () => {
    // Кэш хранит прокрутку каждой панели и восстанавливает её при возврате.
    // Но «возврата» на экран, с которого никто не уходил, нет: снимок не
    // делался, значение устарело, и восстановить его — значит утащить
    // читающего человека наверх посреди списка.
    await go('patients');
    const jumps = [];
    const realScrollTo = globalThis.window.scrollTo;
    globalThis.window.scrollTo = (o) => { jumps.push(o && o.top); };
    globalThis.window.scrollY = 900;
    await go('patients');            // тот же раздел
    assert.deepEqual(jumps, [], 'страницу дёрнули при клике по уже открытому разделу');
    await go('discharge');
    await go('patients');            // настоящий возврат — прокрутку помним
    assert.deepEqual(jumps, [900], 'при настоящем возврате прокрутка не восстановилась: ' + JSON.stringify(jumps));
    globalThis.window.scrollTo = realScrollTo;
    globalThis.window.scrollY = 0;
});

test('подмаршрут переживает перезагрузку', async () => {
    // Как в жизни: экран сообщает оболочке свой режим, оболочка пишет его в
    // адрес, а при следующем запуске адрес его возвращает.
    await go('labs');
    globalThis.window.easymedSetTabSub('labs', 'panels');
    shell().navigate('labs', { sub: 'panels' });
    await settle(60);
    assert.equal(globalThis.history.url, '#labs/panels', 'подмаршрут не попал в адрес — по перезагрузке он потеряется');

    // Перезагрузка: адрес и localStorage — это всё, что переживает её.
    assert.equal(globalThis.localStorage.getItem('easymed:route'), 'labs');
    const parse = (raw) => { const i = raw.indexOf('/'); return i < 0 ? { view: raw, sub: null } : { view: raw.slice(0, i), sub: raw.slice(i + 1) }; };
    assert.deepEqual(parse('labs/panels'), { view: 'labs', sub: 'panels' });
    // И оболочка ЧИТАЕТ его на старте — не просто пишет.
    const js = read('public/js/admin.js');
    assert.ok(/const hash = parseHash\(\);/.test(js) && /hash\.sub && isKnownView\(hash\.view\)/.test(js),
        'boot больше не смотрит на подмаршрут в адресе');
});

test('оба моста для экранов живы — и laboratory.js, и updates.js ими пользуются', async () => {
    assert.equal(typeof globalThis.window.easymedSetTabSub, 'function');
    assert.equal(typeof globalThis.window.easymedSetTabLabel, 'function');
    assert.ok(read('public/js/admin/views/laboratory.js').includes('window.easymedSetTabSub('),
        'laboratory.js больше не сообщает свой режим — подмаршрут перестанет работать');
    assert.ok(read('public/js/admin/views/updates.js').includes('window.easymedSetTabLabel('),
        'updates.js больше не сообщает свой заголовок');

    // easymedSetTabLabel теперь переименовывает ЗАГОЛОВОК РАЗДЕЛА.
    await go('patients');
    globalThis.window.easymedSetTabLabel('patients', 'Проверка заголовка');
    assert.equal(TITLE_EL.textContent, 'Проверка заголовка');
    await go('discharge');
    // Чужой ключ не трогает активный заголовок.
    const before = TITLE_EL.textContent;
    globalThis.window.easymedSetTabLabel('patients', 'Не должно появиться');
    assert.equal(TITLE_EL.textContent, before);
    // Панель «Пациенты» кэшируется вместе с заголовком — вернём ей настоящий,
    // иначе следующий тест увидит наш зонд, а не имя раздела.
    globalThis.window.easymedSetTabLabel('patients', 'Patients');
});

// ===========================================================================
// 3. ОРГАНЫ УПРАВЛЕНИЯ ПЕРЕЕХАЛИ, А НЕ ПРОПАЛИ
// ===========================================================================
test('верхняя панель: заголовок раздела + пять органов управления', async () => {
    const html = read('public/admin.html');
    assert.ok(/id="topbar" class="appbar"/.test(html), 'в admin.html нет верхней панели');
    assert.ok(/id="section-title"/.test(html), 'нет заголовка раздела — экран потерял имя вместе с вкладкой');
    for (const id of ['topbar-reload', 'topbar-bell', 'branch-picker', 'topbar-lang', 'user-card-btn']) {
        assert.ok(html.includes('id="' + id + '"'), 'орган управления пропал из разметки: ' + id);
        assert.ok(byId(id), 'орган управления не найден в дереве: ' + id);
    }
    // Кнопка перезагрузки: раньше 38px инлайновых стилей с тремя сырыми
    // шестнадцатеричными цветами — теперь класс на токенах.
    assert.ok(!/#fbcf4a|#fde68a|#7c5a00/.test(html), 'сырые цвета кнопки перезагрузки остались в разметке');
    assert.ok(!/id="topbar-reload"[^>]*style=/.test(html), 'кнопка перезагрузки всё ещё со встроенными стилями');
    assert.ok(read('public/css/admin.css').includes('.appbar-reload'), 'класс кнопки перезагрузки не описан');

    // И они РАБОТАЮТ, а не просто присутствуют.
    const before = reloaded;
    RELOAD_EL.click();
    assert.equal(reloaded, before + 1, 'кнопка перезагрузки не перезагружает');

    USER_BTN.click();
    assert.equal(USER_POP.hidden, false, 'карточка пользователя не раскрывается');
    USER_BTN.click();
    assert.equal(USER_POP.hidden, true);

    const ru = LANG_EL.children.find((b) => b.dataset.lang === 'ru');
    assert.ok(String(ru.className).includes('on'), 'переключатель языка не отмечает текущий язык');
});

test('заголовок раздела называет экран и переводится', async () => {
    await go('patients');
    assert.equal(TITLE_EL.textContent, 'Пациенты', 'заголовок берётся из CRUMBS и переводится: ' + TITLE_EL.textContent);
    // PATIENTS_HERO_TITLE_V1 — у «Пациентов» имя пишет баннер; в панели оно спрятано.
    assert.equal(TITLE_EL.style.visibility, 'hidden', '«Пациенты» дважды: в панели и в баннере');
    // SECTION_HERO_V1 — баннер получили все клинические разделы: и у них имя
    // в панели спрятано, а на остальных экранах — видно.
    await go('labs');
    assert.equal(TITLE_EL.textContent, 'Лаборатория');
    assert.equal(TITLE_EL.style.visibility, 'hidden', '«Лаборатория» дважды: в панели и в баннере');
    // CRM_HERO_V1 — у CRM теперь тоже свой баннер; пример экрана без баннера — склад.
    await go('crm');
    assert.equal(TITLE_EL.style.visibility, 'hidden', '«CRM» дважды: в панели и в баннере');
    await go('inventory');
    assert.equal(TITLE_EL.style.visibility, '', 'на других экранах имя в панели видно');

    // CRUMBS остаются несущими: isKnownView() читает их при загрузке.
    const js = read('public/js/admin.js');
    assert.ok(/const CRUMBS = \{/.test(js), 'CRUMBS удалили — маршруты перестанут узнаваться при загрузке');
    assert.ok(/isKnownView = \(v\) => !!v && \(CRUMBS\[v\]/.test(js), 'isKnownView больше не опирается на CRUMBS');
});

// ===========================================================================
// 4. АКТИВНЫЙ ПУНКТ МЕНЮ — ЗАЛИТАЯ КНОПКА
// ===========================================================================
// SIDEBAR_NEW_PATIENT_V1 (2026-10-31) — кнопка вернулась по снимку владельца
// («new patient button there too»): новым классом .sidebar-new, МЕЖДУ шапкой и
// пунктами (не внутри #sidebar-body), только тому, кому можно заводить карту,
// и тем же окном, что «Создать пациента» в «Пациентах». Прежний .sidebar-cta
// по-прежнему мёртв.
// SIDEBAR_NEW_PATIENT_REMOVED_V1 (2026-11-21, владелец: «remove new patient
// button from here») — кнопка снова снята из колонки функций.
test('«+ Новый пациент» в колонке функций снят; прежний .sidebar-cta тоже мёртв', async () => {
    const js = read('public/js/admin.js');
    const cssCode = read('public/css/admin.css').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!js.includes('sidebar-cta'), 'вернулся прежний класс призывной кнопки');
    assert.ok(!cssCode.includes('.sidebar-cta'), 'правила .sidebar-cta остались в admin.css');
    assert.ok(!/renderSidebarNewPatient\s*\(/.test(js), 'кнопка «Новый пациент» в колонке функций вернулась');
    assert.ok(!cssCode.includes('.sidebar-new'), 'правила .sidebar-new остались в admin.css');

    // ПУТЬ СОЗДАНИЯ ПАЦИЕНТА В САМОМ РАЗДЕЛЕ ТОЖЕ ЖИВ.
    // FAST_REG_MERGED_V1 — кнопка зовётся «Быстрая регистрация», метка прежняя.
    assert.ok(read('public/js/admin/views/patients.js').includes("'data-onb': 'create-patient'"),
        'в «Пациентах» нет кнопки создания — продукт остался без способа завести пациента');
    // И сам маршрут никуда не делся: закладка и любой onNavigate его откроют.
    assert.ok(/case 'registration':\s*return void renderRegistration\(/.test(js), 'маршрут регистрации пропал');
    await go('registration');
    assert.equal(shell().state.view, 'registration');
});

test('активный пункт меню — залитая кнопка во всех трёх скинах', () => {
    const css = read('public/css/admin.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const ruleFor = (sel) => {
        const i = css.indexOf(sel);
        assert.notEqual(i, -1, 'нет правила для ' + sel);
        return css.slice(i, css.indexOf('}', i));
    };
    // Основной скин.
    const base = ruleFor('.nav-item.active,');
    assert.ok(/background:\s*var\(--primary-600\)/.test(base), 'активный пункт не залит');
    assert.ok(/color:\s*#fff/.test(base), 'текст активного пункта не белый');
    assert.ok(/box-shadow:\s*var\(--shadow-xs\)/.test(base), 'нет тени — это плашка, а не кнопка');
    // Свёрнутая колонка.
    assert.ok(/background:\s*var\(--primary-600\)/.test(ruleFor('.sidebar-collapsed .nav-item.active,')),
        'на свёрнутой колонке заливки нет — скины разъехались');
    // Второй скин.
    assert.ok(/background:\s*var\(--primary-600\)/.test(ruleFor('.nav-list-top .nav-item.active,')),
        '.nav-list-top остался со старой светлой подсветкой — скины разъехались');
    // Ни один из трёх не должен возвращаться к старой светлой заливке.
    assert.ok(!/\.nav-item\.active \{\s*background: var\(--primary-50\)/.test(css));

    // Фокус с клавиатуры остаётся ВИДИМЫМ на залитом фоне: общий контур —
    // primary-600, то есть цвет самой заливки.
    const focus = ruleFor('.nav-item.active:focus-visible');
    assert.ok(/outline:\s*2px solid #fff/.test(focus), 'на залитом пункте контур фокуса сливается с фоном');
});

test('счётчик и замок остаются читаемыми на залитом пункте', () => {
    const views = read('public/css/admin-views.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const badge = views.slice(views.indexOf('.sidebar-body .nav-item.active .nav-badge'));
    const rule = badge.slice(0, badge.indexOf('}'));
    assert.ok(/background:\s*#fff/.test(rule), 'счётчик остался primary-600 на primary-600 — 1:1, его не видно');
    assert.ok(/color:\s*var\(--primary-700/.test(rule));
    // NAV_BADGE_ALERT_V4 — тревожный счётчик остаётся красным и на выбранном
    // пункте, но красным ТЕКСТОМ на белой таблетке: crit-500 на бирюзовой
    // заливке давал 1.41:1 и пропадал. Числа считает
    // __tests__/contrast-badge-hatch.test.mjs, здесь — только форма правила.
    assert.ok(/\.sidebar-body \.nav-item\.active \.nav-badge\.alert \{ background: #fff; color: var\(--crit-700/.test(views));
    // Замок белеет вместе с текстом, и пункт перестаёт быть притушенным
    // (притушенный белый на бирюзовом — это уже не «серый», а нечитаемый).
    const main = read('public/css/admin.css');
    assert.ok(main.includes('.sidebar .nav-item.active .nav-lock-icon { color: #fff;'), 'замок не перекрашен');
    assert.ok(main.includes('.sidebar .nav-item.active.nav-locked { opacity: 1; }'), 'залитый пункт остался притушенным');
});

test('активный пункт действительно помечается при переходе', async () => {
    await go('patients');
    const item = navItemFor('Пациенты');
    assert.ok(item, 'в меню нет пункта «Пациенты»');
    assert.ok(String(item.className).split(/\s+/).includes('active'), 'пункт не отмечен активным');
    await go('labs');
    // REGISTRATION_DEPT_V1 — «Пациенты» в «Регистрации», «Лаборатория» в «Клинике»: после
    // перехода колонка показывает другой отдел, и пункта «Пациенты» в ней может не быть вовсе.
    const after = navItemFor('Пациенты');
    assert.ok(!after || !String(after.className).split(/\s+/).includes('active'), 'активными остались два пункта');
});

// CLINIC_PROFILE_V1 / REFERENCE_LISTS_V1 (полировка по макету, 2026-10-10) —
// пока открыт подэкран «Настроек» (Компания, Справочники, Сотрудники, CRM-канбан
// и всё, что открывают плитки хаба), в меню выделены «Настройки» — и только они.
// Раньше выделение гасло: «Настройки» узнавали только #settings… и #documents.
// SETTINGS_SUBNAV_V1 (2026-11-21) — в разделе «Настройки» колонка показывает
// группы хаба вместо одного пункта «Настройки». Подэкран, открытый плиткой,
// выделяет СВОЮ группу; подэкран без плитки (PARENT_OF → settings) — группу,
// из которой пришли. В любом случае выделено ровно одно.
test('подэкраны «Настроек» выделяют свою группу в колонке — ровно одну', async () => {
    await perms_setFull();
    const { GROUPS } = await import('../views/settings-hub.js?v=fold1');   // тот же экземпляр, что у оболочки
    const src = read('public/js/admin.js');
    const navAt = src.indexOf('const NAV = [');
    const navIds = new Set([...src.slice(navAt, src.indexOf('\n];', navAt)).matchAll(/\bid:\s*'([^']+)'/g)].map((m) => m[1]));
    assert.ok(navIds.has('settings') && navIds.has('inventory'), 'список меню NAV переименовали — тест смотрит не туда');
    const routes = [...new Set(GROUPS.flatMap((g) => g.items || []).map((i) => i.route).filter(Boolean))];
    for (const must of ['documents-settings', 'reference-lists', 'employees', 'crm-settings']) {
        assert.ok(routes.includes(must), 'плитки «' + must + '» нет в хабе — тест смотрит не туда');
    }
    const activeLabels = () => navItems().filter((n) => String(n.className).split(/\s+/).includes('active')).map(labelOf);
    let checked = 0;
    for (const route of routes) {
        await go(route);
        const view = shell().state.view;
        if (navIds.has(view)) continue;   // свой пункт меню («Товары и препараты» → «Закупки») выделяет себя сам
        const owner = GROUPS.find((g) => g.items.some((i) => i.route === route));
        assert.deepEqual(activeLabels(), [owner.title], '#' + route + ' (' + view + '): выделена не своя группа');
        checked++;
    }
    assert.ok(checked >= 10, 'проверено подэкранов: ' + checked);
    // Подэкран без своей плитки держит группу, из которой пришли.
    await go('settings', { sub: 'services' });
    for (const route of ['consultation-types', 'discounts-settings']) {
        await go(route);
        assert.deepEqual(activeLabels(), ['Настройки услуг'], '#' + route + ': выделена не группа, из которой пришли');
    }
    await go('patients');
    assert.deepEqual(activeLabels(), [labelOf(navItemFor('Пациенты'))], 'ушли в другой раздел — выделение ушло с «Настроек»');
});

// ===========================================================================
// 5. ЯЗЫК ДВИЖЕНИЯ
// ===========================================================================
test('движение описано токенами и полностью выключается по просьбе пользователя', () => {
    const css = read('public/css/admin.css');
    for (const tok of ['--dur-1: 80ms', '--dur-2: 140ms', '--dur-3: 220ms', '--ease-out:', '--ease-in-out:', '--ease-spring:']) {
        assert.ok(css.includes(tok), 'нет токена движения: ' + tok);
    }
    // Ни одной длительности «на глаз» в файле, который мы держим.
    const decls = css.match(/transition:[^;]+;/g) || [];
    assert.ok(decls.length > 0);
    for (const d of decls) {
        assert.ok(!/\d+m?s/.test(d.replace(/var\([^)]*\)/g, '')),
            'длительность мимо шкалы: ' + d.trim());
    }
    // Один глобальный выключатель — и он последний в файле, чтобы его никто
    // не перебил.
    const prm = css.match(/@media \(prefers-reduced-motion: reduce\)/g) || [];
    assert.equal(prm.length, 1, 'выключателей движения должно быть ровно один, найдено: ' + prm.length);
    const tail = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
    assert.ok(/\*, \*::before, \*::after/.test(tail), 'выключатель не глобальный — он снова про один компонент');
    assert.ok(/animation-duration: 0\.01ms !important/.test(tail));
    assert.ok(/transition-duration: 0\.01ms !important/.test(tail));
    assert.equal(css.trim().endsWith('}'), true);
    assert.ok(css.trim().slice(-400).includes('prefers-reduced-motion'), 'правило должно стоять последним в файле');
});

// ===========================================================================
// 6. ПРИВЕТСТВИЙ БОЛЬШЕ НЕТ — А ИХ ОРГАНЫ УПРАВЛЕНИЯ ОСТАЛИСЬ
// ===========================================================================
// PATIENTS_HERO_V1 (2026-10-31) — ОДНО ИСКЛЮЧЕНИЕ. Владелец вернул тёмный
// баннер с приветствием разделу «Пациенты» («Make the registration block more
// in this design», снимок прежней полосы). Решение NO_GREETING_V1 для всех
// остальных экранов в силе, поэтому исключены ровно два файла: сам баннер и
// словарь, где лежат его переводы. Приветствие в любом другом экране — всё
// так же падение.
// SECTION_HERO_V1 (2026-10-31) — владелец распространил баннер на все
// клинические разделы («in clinical section put such thing in each»). Баннер
// стал общим модулем, и приветствия с тёплыми строками живут ТОЛЬКО в нём:
// экраны разделов зовут его, но сами не здороваются — правило для них то же.
const GREETING_ALLOWED = new Set(['public/js/admin/views/section-hero.js', 'public/js/admin/i18n-strings.js']);
test('ни одной приветственной строки в исходниках (кроме баннера «Пациентов»)', () => {
    const GREETINGS = ['Доброе утро', 'Добрый день', 'Добрый вечер',
        'Пациент — в центре всего', 'Каждый пациент — это история'];
    const files = [];
    (function walk(dir) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'vendor') walk(p); }
            else if (/\.(js|css|html)$/.test(e.name)) files.push(p);
        }
    })(PUB);
    for (const f of files) {
        if (GREETING_ALLOWED.has(path.relative(REPO, f).split(path.sep).join('/'))) continue;
        // Комментарии снимаем: решение «баннер убран, вот что в нём было»
        // ЦЕННО и должно остаться в коде. Ищем то, что попадёт на экран.
        const src = fs.readFileSync(f, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/^\s*\/\/.*$/gm, '');
        for (const g of GREETINGS) {
            assert.ok(!src.includes(g), path.relative(REPO, f) + ' всё ещё здоровается: «' + g + '»');
        }
    }
    // И часов больше нет — приветственные баннеры держали два setInterval,
    // тикавших каждую секунду на каждом открытом экране.
    for (const f of ['public/js/admin/views/registrar-header.js', 'public/js/admin/views/consultation.js']) {
        assert.ok(!read(f).includes('setInterval'), f + ': часы приветствия всё ещё тикают');
    }
    // И мёртвых правил под них.
    for (const f of ['public/css/admin.css', 'public/css/admin-views.css']) {
        const css = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
        for (const dead of ['.reg-greet', '.reg-now', '.reg-viewtabs', '.ws-greet']) {
            assert.ok(!css.includes(dead), f + ': осталось правило ' + dead);
        }
    }
    // PATIENTS_HERO_V1 — часы баннера «Пациентов» не повторяют старую мину:
    // таймер свой, гаснет без баннера, снимается в destroy() и не держит процесс.
    // SECTION_HERO_V1 — часы переехали в общий баннер клинических разделов.
    const hub = read('public/js/admin/views/patients-hub.js');
    const heroSrc = read('public/js/admin/views/section-hero.js');
    assert.ok(!/let\s+_\w*[Tt]imer\s*=\s*null;\s*$/m.test(heroSrc.split('export function sectionHero')[0]), 'таймер часов снова модульный');
    assert.ok(heroSrc.includes('if (!el.isConnected) { stop(); return; }'), 'часы не гаснут без баннера');
    assert.ok(heroSrc.includes('timer.unref()'), 'часы держат процесс');
    // PATIENTS_RAIL_V1 (2026-11-21) — у «Пациентов» баннера больше нет: вкладки в
    // левой колонке, часов на экране нет, и снимать в destroy() нечего.
    assert.ok(!/sectionHero\(/.test(hub), '«Пациенты» снова рисуют баннер');
});

test('три вкладки регистратуры пережили баннер — их наследует раздел «Пациенты»', async () => {
    const { registrarHeader } = await import('../views/registrar-header.js');
    const perms = await import('../permissions.js');
    perms.setFullAccess('Admin');
    let went = null;
    const strip = registrarHeader({ active: 'patients', onNavigate: (v) => { went = v; } });
    assert.equal(strip.className, 'reg-tabs');
    const btns = descendants(strip).filter((n) => n.tagName === 'BUTTON');
    assert.deepEqual(btns.map(labelOf), ['База пациентов', 'Календарь записи', 'Мой дашборд']);
    assert.ok(String(btns[0].className).includes('on'), 'активная вкладка не отмечена');
    assert.equal(btns[0].attrs['aria-current'], 'page');
    btns[1].click();
    assert.equal(went, 'appointments', 'вкладка «Календарь записи» больше никуда не ведёт');
    btns[0].click();
    assert.equal(went, 'appointments', 'нажатие на уже активную вкладку не должно ничего делать');
    // Оба нынешних вызывающих экрана продолжают её звать.
    assert.ok(read('public/js/admin/views/patients.js').includes('registrarHeader({ active: \'patients\''));
    assert.ok(read('public/js/admin/views/room-calendar.js').includes('registrarHeader({ active: \'appointments\''));
});

test('фильтр периода пережил баннер: рисуется в шапке раздела и ФИЛЬТРУЕТ', async () => {
    const src = read('public/js/admin/views/consultation.js');
    // Он в шапке карточки очереди, рядом с поиском и фильтром статуса.
    const head = src.slice(src.indexOf('function appointmentsView'), src.indexOf('// ---- Date-range filter'));
    assert.ok(head.includes('rangeFilter()'), 'фильтр периода не попал в шапку раздела');
    assert.ok(!head.includes('greetBanner()'), 'баннер всё ещё зовут');
    for (const label of ['Сегодня', 'Неделя', 'Месяц', 'Период']) {
        assert.ok(src.includes("label: '" + label + "'"), 'из фильтра пропал период «' + label + '»');
    }
    // И он по-прежнему УПРАВЛЯЕТ выборкой, а не просто рисуется: значения
    // кнопок — те самые, которые читает inDateRange().
    const filter = src.slice(src.indexOf('function inDateRange'));
    for (const id of ['all', 'today', 'week', 'month']) {
        assert.ok(filter.includes("state.dateRange === '" + id + "'"), 'период «' + id + '» ничего не фильтрует');
    }

    // Живьём: экран рисуется, четыре кнопки на месте, нажатие меняет выборку.
    const { renderConsultation } = await import('../views/consultation.js');
    const box = mkEl('div');
    BODY.appendChild(box);
    // DOCTOR_DASHBOARD_V1 (2026-09-05) — кабинет теперь ОТКРЫВАЕТСЯ дашбордом,
    // а рабочий список живёт по адресу '#consultation/work'. Фильтр периода
    // никуда не делся — он там же, в шапке очереди; чтобы его увидеть,
    // надо открыть ту вкладку — ровно это и делает payload.sub у оболочки.
    await renderConsultation(box, { onNavigate() {}, payload: { sub: 'work' } });
    await settle(60);
    const strip = descendants(box).find((n) => n.attrs.id === 'svc-range');
    assert.ok(strip, 'фильтр периода не отрисовался');
    const btns = strip.children.filter((b) => b.tagName === 'BUTTON');
    assert.deepEqual(btns.map(labelOf), ['Сегодня', 'Неделя', 'Месяц', 'Период']);
    const week = btns.find((b) => b.attrs['data-range'] === 'week');
    week.click();
    await settle(30);
    const after = descendants(box).find((n) => n.attrs.id === 'svc-range');
    const onNow = after.children.filter((b) => b.className === 'on').map((b) => b.attrs['data-range']);
    assert.deepEqual(onNow, ['week'], 'нажатие на «Неделя» не переключило период');
    box.remove();
});

// ===========================================================================
// 7. КАЖДЫЙ РАЗДЕЛ НАЗЫВАЕТ СЕБЯ НА ЯЗЫКЕ ПОЛЬЗОВАТЕЛЯ
//
// Перекрой поднял подпись вкладки в ЕДИНСТВЕННЫЙ <h1> экрана. Пропуск в
// словаре при этом НЕ выглядит поломкой: tr() отдаёт незнакомую строку как
// есть, поэтому русский интерфейс просто пишет заголовок по-английски, а
// t() для пропущенного русского ключа подставляет английский — и оба промаха
// читаются как работающая программа. Поэтому проверка идёт ЦИКЛОМ ПО САМИМ
// ТАБЛИЦАМ: добавили маршрут или пункт меню без перевода — тест падает, а не
// ждёт, пока кто-нибудь заметит английское слово в русском меню.
// ===========================================================================
const SHELL_SRC = read('public/js/admin.js');
const NAV_SRC = SHELL_SRC.slice(SHELL_SRC.indexOf('const NAV = ['), SHELL_SRC.indexOf('// Live nav badges'));
const NAV_IDS = [...NAV_SRC.matchAll(/\{\s*id:\s*'([^']+)',\s*label:\s*'([^']+)'/g)].map((m) => m[1]);
const NAV_SECTIONS = [...NAV_SRC.matchAll(/\{\s*section:\s*'([^']+)'/g)].map((m) => m[1]);
const CRUMBS_SRC = SHELL_SRC.slice(SHELL_SRC.indexOf('const CRUMBS = {'),
    SHELL_SRC.indexOf('// SETTINGS_SPLIT_V1 — the routes that stay open'));
const CRUMB_ROWS = [...CRUMBS_SRC.matchAll(/^\s*'?([\w:-]+)'?:\s*\[([^\]]+)\]/gm)]
    .map((m) => [m[1], m[2].split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, ''))]);
const UI_LANGS = ['ru', 'uz', 'en'];

test('таблицы разделов вообще разобраны (сломанный разбор не должен пройти за чистый)', () => {
    assert.ok(NAV_IDS.length >= 15, 'из NAV разобрано пунктов: ' + NAV_IDS.length);
    assert.ok(NAV_SECTIONS.length >= 3, 'из NAV разобрано секций: ' + NAV_SECTIONS.length);
    assert.ok(CRUMB_ROWS.length >= 40, 'из CRUMBS разобрано маршрутов: ' + CRUMB_ROWS.length);
});

test('каждый лист CRUMBS переводится на все три языка — иначе <h1> будет на чужом', async () => {
    const { STRINGS } = await import('../i18n-strings.js');
    const bad = [];
    for (const [view, chain] of CRUMB_ROWS) {
        const leaf = chain[chain.length - 1];
        const e = STRINGS[leaf] || STRINGS[String(leaf).trim()];
        for (const lang of UI_LANGS) {
            if (!e || typeof e[lang] !== 'string' || e[lang].trim() === '') {
                bad.push('  ' + view + ' → ' + JSON.stringify(leaf) + ' — нет ' + lang);
            }
        }
    }
    assert.deepEqual(bad, [], 'заголовок раздела покажется на исходном языке:\n' + bad.join('\n'));
});

test('каждый пункт и каждая секция меню переводятся на все три языка', async () => {
    // hasKey(), а не t(): t() для пропущенного русского ключа молча отдаёт
    // английский, и пропуск выглядит как работающее меню.
    const { hasKey } = await import('../i18n.js');
    const bad = [];
    for (const lang of UI_LANGS) {
        for (const id of NAV_IDS) if (!hasKey('sidebar.nav.' + id, lang)) bad.push('  sidebar.nav.' + id + ' [' + lang + ']');
        for (const sec of NAV_SECTIONS) if (!hasKey('sidebar.sections.' + sec, lang)) bad.push('  sidebar.sections.' + sec + ' [' + lang + ']');
    }
    assert.deepEqual(bad, [], 'меню покажет эти строки на исходном языке:\n' + bad.join('\n'));
});

test('заголовок отчёта собирается переводом, а не склейкой', async () => {
    const { STRINGS } = await import('../i18n-strings.js');
    // 'Report · ' + label невозможно было перевести НИКАКИМ словарём: tr()
    // ищет строку целиком. Ключ — вся фраза с дыркой, подстановка — после.
    // Комментарии снимаем: запись «здесь склеивали, вот чем это было плохо»
    // обязана остаться в коде. Смотрим на то, что исполняется.
    const exec = SHELL_SRC.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join(' ');
    assert.ok(!/'Report · ' \+/.test(exec), 'заголовок отчёта снова склеивается в рантайме');
    assert.ok(/trf\('Report · \{name\}'/.test(SHELL_SRC), 'заголовок отчёта не собирается через trf');
    const e = STRINGS['Report · {name}'];
    assert.ok(e, 'ключа «Report · {name}» нет в словаре');
    for (const lang of UI_LANGS) {
        assert.ok(typeof e[lang] === 'string' && e[lang].includes('{name}'),
            'в переводе [' + lang + '] потеряна дырка {name} — значение проглотится');
    }
});

test('в заголовке экрана никогда не стоит сырой идентификатор маршрута', async () => {
    await go('mar-nurse');
    assert.equal(TITLE_EL.textContent, 'Задачи медсестры');
    await go('discharge');
    assert.equal(TITLE_EL.textContent, 'Выписки');
    // Маршрут, которого нет в CRUMBS: раньше сюда попадал сам идентификатор —
    // слово разработчика в единственном заголовке экрана.
    shell().navigate('no-such-route');
    await settle(60);
    assert.notEqual(TITLE_EL.textContent, 'no-such-route', 'в <h1> написан идентификатор маршрута');
    assert.ok(TITLE_EL.textContent.trim().length > 0, 'заголовок пуст');
    await go('patients');
});

// ===========================================================================
// 8. АДРЕС НАЗЫВАЕТ ТО, ЧТО НА ЭКРАНЕ
// ===========================================================================
test('вернулись в раздел — адрес показывает ОТКРЫТУЮ вкладку, а не вкладку по умолчанию', async () => {
    await go('patients');
    // Так о своей вкладке сообщает хост «Пациентов» (views/patients-hub.js).
    globalThis.window.easymedSetTabSub('patients', 'calendar');
    await go('labs');
    await go('patients');   // клик по пункту меню: у вызывающего payload пуст
    assert.equal(globalThis.history.url, '#patients/calendar',
        'на экране «Записи», а в адресе «#patients» — F5 откроет «Список», а ссылка уведёт коллегу не туда');
    assert.deepEqual(globalThis.history.state.payload, { sub: 'calendar' },
        'в историю записан чужой payload — кнопка «Назад» вернёт не ту вкладку');

    // И наоборот: если вкладку НАЗВАЛИ (глубокая ссылка, устаревший маршрут,
    // кнопка «Назад»), панель обязана на неё переключиться — иначе врал бы
    // уже экран, а не адрес.
    shell().navigate('patients', { sub: 'queue' });
    await settle(80);
    assert.equal(globalThis.history.url, '#patients/queue');
    assert.equal(shell().state.payload && shell().state.payload.sub, 'queue',
        'панель осталась на прежней вкладке, хотя открыли другую');

    globalThis.window.easymedSetTabSub('patients', null);
    await go('patients');
    assert.equal(globalThis.history.url, '#patients', 'сброс вкладки не очистил адрес');
});

// ===========================================================================
// 9. «ОЧЕРЕДЬ» ОДНА
// ===========================================================================
// PATIENTS_RAIL_V1 (2026-11-21) — вкладки «Пациентов» стоят в колонке кнопками
// (rail-tools), и среди них есть «Очередь» с data-tab="queue": это ВКЛАДКА раздела,
// а не второй пункт меню. Дубликат — пункт «Очередь» из NAV, то есть без data-tab.
function queueMenuDuplicate() {
    const n = navItemFor('Очередь');
    return n && !(n.attrs && n.attrs['data-tab'] === 'queue') ? n : undefined;
}
test('«Очередь» — вкладка «Пациентов», а не второй пункт меню; адрес #queue цел', async () => {
    await perms_setFull();
    await go('patients');
    assert.equal(queueMenuDuplicate(), undefined,
        'в меню остался второй вход в тот же экран — открытые оба держат два опроса базы каждые 10 секунд');

    // Маршрут не тронут: закладка и глубокая ссылка открывают доску.
    assert.ok(/case 'queue':\s*return void await renderQueue\(/.test(SHELL_SRC), 'маршрут #queue пропал из оболочки');
    await go('queue');
    assert.equal(shell().state.view, 'queue');
    assert.equal(globalThis.history.url, '#queue');

    // А роль, у которой есть доска и НЕТ картотеки, свой единственный вход в
    // меню сохраняет — ради неё отдельный ключ `queue` и существует.
    const perms = await import('../permissions.js');
    perms.setEffectiveFromRole({ name: 'Табло очереди', permissions: { sections: ['queue'], levels: { queue: 'viewer' } } });
    await go('queue');
    assert.ok(navItemFor('Очередь'), 'роль с одной только доской осталась без входа в неё');
    assert.equal(navItemFor('Пациенты'), undefined, 'роль подобрана неверно — картотека ей открыта');

    perms.setFullAccess('Admin');
    await go('patients');
    assert.equal(queueMenuDuplicate(), undefined, 'дубликат вернулся');
});

// ===========================================================================
// 10. BACK_TO_ALLOWED_V1 — «НАЗАД» НЕ ВЕДЁТ В «НЕТ ДОСТУПА»
//
// MY_STOCK_V1 (S4) дал медсестре и заведующей вход в карточку отдела
// (#my-department → #departments), а карточка отдела — подэкран НАСТРОЕК
// (PARENT_OF в admin.js). Настройки медсестре закрыты, и «назад» с законно
// открытого экрана упиралось в панель «Нет доступа»: отказ вместо возврата
// читается как поломка — человек жмёт снова, потом звонит.
// ===========================================================================
test('BACK_TO_ALLOWED_V1: медсестре «назад» с карточки отдела возвращает туда, куда ей можно', async () => {
    const perms = await import('../permissions.js');
    try {
        // Настоящая медсестра отделения: картотека, процедуры, койки. Настроек нет.
        perms.setEffectiveFromRole({ name: 'Медсестра', permissions: { sections: ['patients', 'procedures', 'beds'], levels: { patients: 'editor', beds: 'editor' } } });
        assert.equal(perms.isRouteAllowed('departments'), true, 'тест подобран неверно: карточка отдела медсестре и так закрыта');
        assert.equal(perms.isModuleAllowed('settings'), false, 'тест подобран неверно: настройки медсестре открыты');

        await go('departments');
        const back = byId('section-back');
        assert.equal(back.hidden, false, 'с карточки отдела пропала кнопка «назад»');
        assert.equal(/Настройки/.test(labelOf(back)), false,
            '«назад» по-прежнему зовёт в Настройки — экран, на котором медсестру ждёт «Нет доступа»');

        back.click();
        await settle(80);
        assert.notEqual(shell().state.view, 'settings');
        assert.notEqual(shell().state.view, 'departments', 'кнопка «назад» не сработала вовсе — тест проверяет не то');
        assert.ok(navItemFor('Пациенты'), 'у медсестры нет картотеки — тест подобран неверно');
        assert.equal(perms.isRouteAllowed(shell().state.view), true,
            '«назад» привело на закрытый маршрут — это и есть панель отказа вместо возврата');
        assert.equal(/No access/.test(VIEW_ROOT.textContent), false,
            'после «назад» на экране панель «Нет доступа»');
    } finally {
        perms.setFullAccess('Admin');
    }
});

// INPATIENT_REQUIRED_V1 (ревью) — «Настройки стационара» открываются и с доски стационара:
// роль «Главный врач» по умолчанию «Настроек» не имеет. «Назад» у такого человека ведёт на
// доску, откуда он пришёл, — не в «Нет доступа» и не на домашний экран роли.
test('INPATIENT_REQUIRED_V1 (ревью): главному врачу без «Настроек» «назад» со страницы настроек стационара ведёт на доску стационара', async () => {
    const perms = await import('../permissions.js');
    try {
        perms.setEffectiveFromRole({ name: 'head_doctor', permissions: { sections: ['patients', 'beds', 'consultation'], levels: { patients: 'editor', beds: 'editor' } } });
        assert.equal(perms.isModuleAllowed('settings'), false, 'тест подобран неверно: «Настройки» открыты');
        assert.equal(perms.isRouteAllowed('inpatient-settings'), true, 'страница настроек стационара главному врачу закрыта');
        await go('inpatient-settings');
        const back = byId('section-back');
        assert.equal(back.hidden, false, 'со страницы пропала кнопка «назад»');
        assert.equal(/Настройки/.test(labelOf(back)), false, '«назад» зовёт в Настройки — там ждёт «Нет доступа»');
        back.click();
        await settle(80);
        assert.equal(shell().state.view, 'admissions', '«назад» увёл не на доску стационара: ' + shell().state.view);
        assert.equal(/No access|Нет доступа/.test(VIEW_ROOT.textContent), false);
    } finally {
        perms.setFullAccess('Admin');
    }
    // У полного доступа — как было: к родителю, в Настройки.
    await go('inpatient-settings');
    assert.match(labelOf(byId('section-back')), /Настройки|Settings/);
});

test('BACK_TO_ALLOWED_V1: у администратора «назад» не изменилось — оно ведёт к родителю', async () => {
    await perms_setFull();
    await go('departments');
    const back = byId('section-back');
    assert.equal(back.hidden, false);
    assert.match(labelOf(back), /Настройки|Settings/,
        'у полного доступа «назад» с карточки отдела обязано вести в Настройки, как вело');
    back.click();
    await settle(80);
    assert.equal(shell().state.view, 'settings');
});

// ===========================================================================
// 11. V3120_FIX — ПЕРЕСЫЛКА РЕШАЕТСЯ ДО ПАНЕЛИ, А НЕ ИЗНУТРИ НЕЁ.
//
// #my-department, #mar-sheet и #procurement — адреса-пересылки: своего экрана
// у них нет, они ведут на чужой. Пересылка стояла ВНУТРИ отрисовки: navigate()
// уже смонтировал панель под старым адресом, отрисовка звала navigate() на
// новый — и пустая панель оставалась в кэше. Второй заход по тому же адресу
// находил её и показывал: белый экран. Инспекция: медсестра, «Мой отдел».
// ===========================================================================
test('V3120_FIX: адрес-пересылка не оставляет пустой панели — второй заход не белый', async () => {
    await perms_setFull();
    // STAFF_HOURS_V1 — «Рабочие часы» заведующего без «Настроек» — такая же пересылка.
    for (const [route, target] of [['my-department', 'departments'], ['mar-sheet', 'admissions'], ['procurement', 'inventory'], ['my-staff-hours', 'staff-hours']]) {
        await go(route);
        assert.equal(shell().state.view, target, route + ' не переслал на ' + target);
        assert.equal(panes().some((p) => p.dataset.viewKey === route), false,
            'под адресом ' + route + ' смонтирована панель — пустая, её и покажет второй заход');
        await go('patients');
        await go(route);   // второй заход — тот, что был белым
        assert.equal(shell().state.view, target, 'второй заход по ' + route + ' не дошёл до ' + target);
        const visible = panes().filter((p) => p.style.display !== 'none');
        assert.equal(visible.length, 1);
        assert.equal(visible[0].dataset.viewKey, target, 'на экране не ' + target);
    }
    // Лист назначений с номером госпитализации — в историю болезни, на вкладку листа.
    await go('mar-sheet', { sub: '13' });
    assert.equal(shell().state.view, 'case-file');
    assert.equal(shell().state.payload && shell().state.payload.sub, '13');
    assert.equal(panes().some((p) => p.dataset.viewKey === 'mar-sheet'), false);
});

test('V3120_FIX: пересылка не обходит права — закрытый адрес по-прежнему «Нет доступа»', async () => {
    const perms = await import('../permissions.js');
    try {
        perms.setEffectiveFromRole({ name: 'Кассир', permissions: { sections: ['cashier'], levels: { cashier: 'editor' } } });
        assert.equal(perms.isRouteAllowed('procurement'), false, 'тест подобран неверно');
        await go('procurement');
        assert.notEqual(shell().state.view, 'inventory', 'закрытый адрес переслал в склад в обход права');
    } finally {
        perms.setFullAccess('Admin');
    }
});

test('V3120_FIX: мёртвые облачные адреса ведут на живые экраны', async () => {
    await perms_setFull();
    const DEAD = {
        'cashier-settings': 'settings', 'public-site': 'settings',
        'doctor-room': 'consultation',
        'settings:clinic_items': 'inventory', 'settings:cashiers': 'settings',
        'settings:doctor_prices': 'doctor-pay', 'settings:doctor_referral_bonuses': 'settings',
        'settings:floors': 'rooms-setup', 'settings:departments': 'departments',
    };
    for (const [dead, live] of Object.entries(DEAD)) {
        await go(dead);
        assert.equal(shell().state.view, live, '#' + dead + ' не ведёт на ' + live);
        assert.equal(panes().some((p) => p.dataset.viewKey === dead), false, 'под мёртвым адресом ' + dead + ' смонтирована панель');
    }
    // Плиток, ведущих на мёртвые экраны, в хабе настроек нет.
    const hub = read('public/js/admin/views/settings-hub.js');
    for (const dead of Object.keys(DEAD)) {
        assert.equal(hub.includes("'" + dead + "'"), false, 'хаб настроек ведёт на мёртвый адрес ' + dead);
    }
});

// CLINIC_API_STEP7_V1 — #api-settings снова живой: экран «API и подключения».
test('#api-settings — экран «API и подключения»; «Публичного сайта» в меню нет', async () => {
    await perms_setFull();
    await go('api-settings');
    assert.equal(shell().state.view, 'api-settings');
    const js = read('public/js/admin.js');
    assert.ok(!js.includes('renderPublicSite') && !js.includes("t('sidebar.publicSite'"), '«Публичный сайт» остался в оболочке');
    assert.ok(js.includes("case 'api-settings': return void await renderWithViewOnly(viewRoot, 'settings.api'"));
});

// CLINIC_API_STEP7_V1 (ревью №3) — «Подключение» из CRM-канбана, когда панель
// «API и подключения» уже в кэше оболочки: переход не перерисовывает панель, но
// карточку открывает — и второй раз то же подключение тоже.
test('кэшированная панель «API и подключения»: переход с connection_id открывает карточку, и то же подключение — снова', async () => {
    await perms_setFull();
    const conn = { id: 3, kind: 'partner', name: 'med24.uz', site_url: 'https://med24.uz', contact: '', scopes: ['clinic'], active: true,
        crm_source_key: 'api_med24_uz', crm_source_label: 'med24.uz', owns_source: true, key_mask: 'em_live_••••a91c',
        key_issued_at: '2026-10-10T09:00:00Z', key_issued_by_name: '', key_ttl: 'never', key_expires_at: null, rate_limit: 60,
        ip_allow: '', webhook_url: '', webhook_events: [], secret_mask: '', last_used_at: null, created_at: '2026-10-10T09:00:00Z', created_by_name: '' };
    const settings = { slug: 'shifo', base_url: 'https://api.easymed.uz/shifo/v1/', public_server: false, building_role: 'main',
        clinic_name: 'Шифо', company_website: '', partner_address_missing: [], can: { view: true, edit: true, admin: true }, connections: [conn] };
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.startsWith('/api/rpc/api_settings_get')) return { ok: true, status: 200, json: async () => ({ data: settings }) };
        if (u.startsWith('/api/rpc/api_journal_list')) return { ok: true, status: 200, json: async () => ({ data: [] }) };
        return prevFetch(url, opts);
    };
    const cards = () => document.body.children.filter((n) => n.attrs && n.attrs['data-apic-modal'] === 'conn');
    try {
        await go('api-settings');
        await go('settings');
        await go('crm-settings');
        const mounted = panes().filter((p) => p.dataset.viewKey === 'api-settings').length;
        assert.equal(mounted, 1, 'стенд не тот: панель «API и подключения» не в кэше');
        await go('api-settings', { connection_id: 3 });
        assert.equal(shell().state.view, 'api-settings');
        assert.equal(cards().length, 1, 'переход в кэшированную панель не открыл карточку подключения');
        for (const c of cards()) document.body.removeChild(c);
        await go('crm-settings');
        await go('api-settings', { connection_id: 3 });
        assert.equal(cards().length, 1, 'то же подключение второй раз не открылось');
    } finally {
        for (const c of cards()) document.body.removeChild(c);
        globalThis.fetch = prevFetch;
    }
});

// ===========================================================================
// 12. FIX_318_V1 (B7) — ЯЗЫК МЕНЯЕТСЯ ЦЕЛИКОМ, А НЕ ПОЛОВИНОЙ ЭКРАНА.
//
// admin.js импортировал './admin/i18n.js?v=pathway1'. Со строкой запроса это
// ОТДЕЛЬНЫЙ модуль ESM — второй словарь со своим текущим языком, — а экраны
// импортируют '../i18n.js' без неё. Кнопка EN вверху переключала только копию
// оболочки: меню выходило смешанным (h() пропускает подпись через tr() второй
// копии, и «Patients» превращалось обратно в «Пациенты»), а плитки «Настроек»
// оставались русскими до перезагрузки страницы.
// ===========================================================================
const hasCls = (n, c) => String((n && n.className) || '').split(/\s+/).includes(c);
const shownPane = () => panes().find((p) => p.style.display !== 'none');

test('FIX_318_V1: ни один модуль приложения не берёт i18n.js со строкой запроса', () => {
    const bad = [];
    (function walk(dir) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'vendor') walk(p); continue; }
            if (!/\.m?js$/.test(e.name) || /\.test\.m?js$/.test(e.name)) continue;
            const src = fs.readFileSync(p, 'utf8');
            for (const m of src.matchAll(/(?:from\s*|import\s*\(\s*)['"]([^'"]*\/i18n\.js\?[^'"]*)['"]/g)) bad.push(path.relative(PUB, p) + ': ' + m[1]);
        }
    })(path.join(PUB, 'js'));
    assert.deepEqual(bad, [], 'второй экземпляр словаря — второй текущий язык:\n  ' + bad.join('\n  '));
});

// SHELL_TESTS_DEPT_TOPNAV_V1 (2026-11-23) — «меню» теперь два этажа
// (DEPT_TOPNAV_V1): вкладки разделов в полосе сверху и функции ОДНОГО раздела
// в колонке. Прежний тест искал «Patients» в колонке, стоя на «Настройках», —
// а колонка «Настроек» теперь показывает группы хаба (SETTINGS_SUBNAV_V1), и
// «Пациенты» живут в разделе «Регистрация» (REGISTRATION_DEPT_V1). Дух прежний:
// одна кнопка языка переводит ВСЁ сразу — вкладки разделов, шапку и функции
// колонки, подписи для читалки, имя экрана и сам открытый экран, — без
// перезагрузки и без единой русской буквы на английском.
test('FIX_318_V1: кнопка языка вверху переводит и меню, и открытый экран — без перезагрузки', async () => {
    await perms_setFull();
    await go('settings');
    const btn = (code) => LANG_EL.children.find((b) => b.dataset.lang === code);
    const press = async (code) => { LANG_EL.dispatchEvent({ type: 'click', target: { closest: () => btn(code) } }); await settle(120); };
    const CYR = /[А-Яа-яЁё]/;
    const menuLabels = () => descendants(SIDEBAR)
        .filter((n) => hasCls(n, 'nav-item') || hasCls(n, 'nav-section-title') || (hasCls(n, 'nav-section') && !hasCls(n, 'nav-section--toggle')))
        .map(labelOf);
    const tabs = () => DEPT_NAV.children.filter((n) => hasCls(n, 'dept-tab'));
    const tabLabels = () => tabs().map(labelOf);
    const activeTab = () => tabs().filter((n) => hasCls(n, 'active')).map(labelOf);
    // Подписи для читалки и подсказки — тоже текст, который человек получает.
    const chromeLabels = () => [
        DEPT_NAV.getAttribute('aria-label'), ASIDE.getAttribute('aria-label'),
        RAIL_OPEN.getAttribute('aria-label'), RAIL_OPEN.title,
        byId('sidebar-toggle').getAttribute('aria-label'),
    ];
    const paneText = () => labelOf(shownPane());
    try {
        assert.ok(tabs().length >= 5, 'вкладок разделов в полосе ' + tabs().length + ' — стенд не видит полосу разделов');
        assert.ok(tabLabels().includes('Регистрация') && tabLabels().includes('Настройки'), 'подготовка: ' + tabLabels().join(' | '));

        await press('en');
        assert.deepEqual(tabLabels().filter((l) => CYR.test(l)), [], 'вкладки разделов после EN остались русскими: ' + tabLabels().join(' | '));
        assert.ok(tabLabels().includes('Registration'), 'раздел «Регистрация» (там «Пациенты») не перевёлся: ' + tabLabels().join(' | '));
        assert.deepEqual(activeTab(), ['Settings'], 'открытый раздел на вкладке не перевёлся или потерял выделение');
        assert.equal(RAIL_TITLE.textContent, 'Settings', 'шапка колонки не перевелась');
        const mixed = menuLabels().filter((l) => CYR.test(l));
        assert.deepEqual(mixed, [], 'колонка функций после EN осталась смешанной');
        assert.ok(menuLabels().length >= 3, 'колонка «Настроек» пуста — проверять перевод не на чем: ' + menuLabels().join(' | '));
        assert.deepEqual(chromeLabels().filter((l) => !l || CYR.test(l)), [], 'подписи полосы и колонки для читалки остались русскими: ' + chromeLabels().join(' | '));
        assert.equal(TITLE_EL.textContent, 'Settings', 'заголовок раздела не перевёлся');
        assert.ok(paneText().includes('Employees'), 'плитки «Настроек» остались на прежнем языке');
        assert.ok(!paneText().includes('Сотрудники'), 'на экране «Настроек» осталась русская плитка');
        assert.ok(String(btn('en').className).includes('on'), 'переключатель не отметил EN');

        // Пункт «Пациенты» — в колонке своего раздела.
        await go('patients');
        assert.deepEqual(activeTab(), ['Registration']);
        assert.equal(RAIL_TITLE.textContent, 'Registration', 'шапка колонки «Регистрации» на английском не перевелась');
        assert.ok(menuLabels().some((l) => l.startsWith('Patients')), 'пункт «Пациенты» не перевёлся: ' + menuLabels().join(' | '));
        assert.deepEqual(menuLabels().filter((l) => CYR.test(l)), [], 'колонка «Регистрации» на английском смешанная');

        await press('ru');
        assert.ok(tabLabels().includes('Регистрация') && tabLabels().includes('Настройки'), 'вкладки разделов обратно на русский не вернулись: ' + tabLabels().join(' | '));
        assert.deepEqual(activeTab(), ['Регистрация']);
        assert.equal(RAIL_TITLE.textContent, 'Регистрация', 'шапка колонки обратно на русский не вернулась');
        assert.ok(menuLabels().some((l) => l.startsWith('Пациенты')), 'обратно на русский меню не вернулось');
        assert.equal(DEPT_NAV.getAttribute('aria-label'), 'Разделы');
        // Экран «Настроек» ждал в кэше — перерисован на русском без перехода в него.
        await go('settings');
        assert.ok(paneText().includes('Сотрудники'), 'обратно на русский экран не вернулся');
        assert.equal(TITLE_EL.textContent, 'Настройки');
    } finally {
        if (!String(btn('ru').className).includes('on')) await press('ru');
    }
});

// ===========================================================================
// 13. FIX_318_V1 (B1) — СКРЫТЫЙ «ДАШБОРД» НЕ БЫВАЕТ ДОМОМ АДМИНИСТРАТОРА.
//
// firstAllowedView() отдавал администратору 'dashboard' раньше проверки
// скрытых: администратор входил в «Раздел скрыт», а «На главную» и «назад»
// возвращали его туда же — по кругу.
// ===========================================================================
test('FIX_318_V1: скрыли «Дашборд», стоя на нём, — администратор уходит в первый открытый раздел, «На главную» не водит по кругу', async () => {
    await perms_setFull();
    try {
        await go('dashboard');
        shell().setNavHidden(['dashboard']);
        await settle(80);
        assert.equal(shell().state.view, 'patients', 'администратора оставили на скрытом дашборде: ' + shell().state.view);
        assert.equal(navItemFor('Дашборд'), undefined, 'скрытый пункт остался в меню');

        // Прямой адрес — заглушка, и её «На главную» ведёт в открытый раздел.
        await go('dashboard');
        assert.ok(labelOf(shownPane()).includes('Раздел скрыт'), 'по прямому адресу скрытый раздел открылся');
        const home = descendants(shownPane()).find((n) => n.tagName === 'BUTTON' && labelOf(n).includes('На главную'));
        assert.ok(home, 'на заглушке нет «На главную»');
        home.click();
        await settle(80);
        assert.equal(shell().state.view, 'patients', '«На главную» вернула на скрытый дашборд');
    } finally {
        shell().setNavHidden([]);
        await settle(40);
    }
});

// ===========================================================================
// 14. FIX_318_V1 (B4) — СКРЫТЫЕ «ПАЦИЕНТЫ» ПРЯЧУТ СВОИ ЭКРАНЫ, НО НЕ «ОЧЕРЕДЬ».
//
// «Очередь» в меню — вкладка «Пациентов» (foldsInto), и пункт рисовался, только
// если «Пациентов» в меню нет по ПРАВАМ. Скрытые «Пациенты» уносили из меню и
// «Очередь», хотя её никто не скрывал. А экрану видимости оболочка теперь
// называет, что ещё уйдёт вместе с разделом (PARENT_OF).
// ===========================================================================
test('FIX_318_V1: «Пациенты» скрыты — «Очередь» остаётся в меню; оболочка называет подэкраны раздела', async () => {
    await perms_setFull();
    assert.deepEqual([...shell().subViewsOf('patients')].sort(), ['appointments', 'docs-archive', 'patient-card', 'registration'],
        'подэкраны «Пациентов» не те, что прячет PARENT_OF');
    assert.deepEqual(shell().subViewsOf('settings'), [], '«Настройки» не скрываются — и подэкранов для предупреждения у них нет');
    assert.equal(shell().subViewsOf('admissions').includes('beds'), false, 'старый адрес-пересылка назван экраном');
    try {
        shell().setNavHidden(['patients']);
        await settle(60);
        // DEPT_DROPDOWN_RAIL_V1 — колонка «Клиники» показывает только открытую
        // функцию (остальные — в выпадающем списке вкладки): открываем «Очередь».
        await go('queue');
        assert.equal(navItemFor('Пациенты'), undefined);
        assert.ok(navItemFor('Очередь'), '«Очередь» пропала из меню вместе со скрытыми «Пациентами»');
        await go('queue');
        assert.equal(shell().state.view, 'queue');
        assert.ok(!labelOf(shownPane()).includes('Раздел скрыт'), 'сама «Очередь» не скрыта');
    } finally {
        shell().setNavHidden([]);
        await settle(40);
    }
    await go('patients');
    assert.equal(queueMenuDuplicate(), undefined, 'вернули «Пациентов» — дубль «Очереди» в меню');
});

// FIX_318_V1 (B5) — хаб «Настроек» из кэша панелей тоже узнаёт о новом списке:
// иначе плитка «Товары и препараты» после скрытия «Закупок» оставалась ссылкой
// в «Раздел скрыт», пока страницу не перезагрузят.
test('FIX_318_V1: скрыли «Закупки» — плитка «Товары и препараты» в «Настройках» неактивна и без перезагрузки', async () => {
    await perms_setFull();
    const tile = () => descendants(shownPane()).find((n) => n.attrs && n.attrs['data-tile-hidden'] === 'inventory');
    try {
        await go('settings');
        assert.equal(tile(), undefined, 'подготовка: «Закупки» не скрыты');
        await go('labs');
        shell().setNavHidden(['inventory']);
        await settle(60);
        await go('settings');
        assert.ok(tile(), 'хаб из кэша показывает плитку скрытых «Закупок» ссылкой');
    } finally {
        shell().setNavHidden([]);
        await settle(40);
    }
    await go('labs');
    await go('settings');
    assert.equal(tile(), undefined, 'вернули «Закупки» — плитка осталась неактивной');
});

// ===========================================================================
// 15. FIX_318_V1 (B2, B6) — МЕНЮ НА КОРОТКОМ ОКНЕ И СЧЁТЧИКИ.
//
// B2: все группы раскрыты (NAV_UNFOLDED_V1), а на ноутбуке 1366×768 меню
// прокручивалось. B6: свёрнутая «Операции» прятала красные счётчики
// (просроченные задачи CRM, неоплаченные счета, чат).
//
// SHELL_TESTS_DEPT_TOPNAV_V1 (2026-11-23) — оба решения заменены по замыслу.
// Свёрнутых групп больше нет (DEPT_TOPNAV_V1, комментарий у navDepartments в
// admin.js): колонка показывает функции ОДНОГО раздела вместо всего меню,
// без свёртки и без «щелчок сильнее умолчания».
// Сумму счётчиков DEPT_TOPNAV_V1 сперва перенёс на вкладку раздела, но
// владелец её снял (DEPT_TAB_NO_BADGE_V1: «no numbers should be seen here»):
// счётчики стоят на самих функциях в колонке открытого раздела. Поэтому здесь:
//   B2 → ни в одном разделе в колонке нет свёрнутых групп и нет функций
//        чужого раздела; каждая вкладка открывает свой раздел; выбор человека
//        переживает переходы — вкладка раздела возвращает на функцию, где он
//        был. (Пиксельного бюджета нет: колонка «Отчётов» с перечнем отчётов —
//        REPORTS_RAIL_V1 — длиннее прочих, и модель высоты без раскладки
//        браузера честно не скажет, прокручивается ли она.)
//   B6 → красный счётчик кассы — на её функции в колонке, а на вкладках
//        разделов чисел нет ни в одном разделе.
// ===========================================================================
test('FIX_318_V1 → DEPT_TOPNAV_V1: колонка — функции одного раздела без свёрнутых групп; вкладка помнит функцию; счётчики на функциях, на вкладках чисел нет', async () => {
    await perms_setFull();
    const tabs = () => DEPT_NAV.children.filter((n) => hasCls(n, 'dept-tab'));
    const tabFor = (label) => tabs().find((n) => labelOf(n) === label);
    const activeTab = () => tabs().filter((n) => hasCls(n, 'active')).map(labelOf);
    const numberedTabs = () => tabs()
        .filter((n) => /\d/.test(labelOf(n)) || descendants(n).some((c) => hasCls(c, 'dept-tab-badge') || hasCls(c, 'nav-badge')))
        .map(labelOf);
    const foldLeftovers = () => descendants(SIDEBAR)
        .filter((n) => ['nav-section--toggle', 'nav--folded', 'nav-section--folded', 'nav-section-badge'].some((c) => hasCls(n, c)));
    const badgeIn = (el) => descendants(el).find((n) => hasCls(n, 'nav-badge')) || null;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
        const u = String(url);
        const ok = (body) => ({ ok: true, status: 200, json: async () => body });
        if (u.startsWith('/api/rpc/update_status')) return ok({ data: { current_version: '3.18.0', offer: { version: '3.18.1' }, approved: false } });
        if (u.startsWith('/api/rpc/telegram_chat_unread')) return ok({ data: { unread: 3 } });
        if (u.startsWith('/api/db')) {
            let b = {}; try { b = JSON.parse(opts.body || '{}'); } catch (_) {}
            if (b.table === 'invoices') return ok({ data: [], count: 2 });
        }
        return prevFetch(url, opts);
    };
    try {
        assert.equal(typeof shell().refreshNav, 'function', 'экраны зовут window.easymed.refreshNav после действий — оболочка его потеряла');
        await go('labs'); await settle(80);
        await go('patients'); await settle(80);

        // B2 — одна колонка, один раздел: ни свёрнутых групп, ни чужих функций.
        assert.deepEqual(activeTab(), ['Регистрация'], 'вкладка открытого раздела не та');
        assert.equal(RAIL_TITLE.textContent, 'Регистрация', 'шапка колонки называет не тот раздел');
        assert.deepEqual(foldLeftovers().map(labelOf), [], 'в колонке вернулись свёрнутые группы');
        for (const other of ['Касса', 'Старший кассир', 'Лаборатория'])
            assert.equal(navItemFor(other), undefined, 'функция чужого раздела «' + other + '» стоит в колонке «Регистрации»');

        // B6 — счётчики не прячутся и не суммируются на вкладках: чисел на вкладках нет…
        assert.deepEqual(numberedTabs(), [], 'на вкладках разделов снова числа (владелец: «no numbers should be seen here»)');
        // …а красный счётчик кассы — на её функции, как только открыт её раздел.
        await go('cashier-shifts'); await settle(80);
        assert.deepEqual(activeTab(), ['Касса']);
        const cash = navItemFor('Касса');
        assert.ok(cash && hasCls(cash, 'active'), 'функция «Касса» не выделена в колонке своего раздела');
        const cashBadge = badgeIn(cash);
        assert.ok(cashBadge, 'красный счётчик кассы пропал с её функции — неоплаченные счета спрятаны');
        assert.equal(labelOf(cashBadge), '2', 'касса 2');
        assert.ok(hasCls(cashBadge, 'alert'), 'счётчик неоплаченных — не красный');
        assert.deepEqual(numberedTabs(), [], 'открыли кассу — число появилось на вкладке');

        // Выбор человека сильнее умолчания и переживает переходы: вкладка раздела
        // возвращает на ту функцию, где он был, а не на первую.
        await go('cashier-head');
        await go('patients');
        tabFor('Касса').click();
        await settle(80);
        assert.equal(shell().state.view, 'cashier-head', 'вкладка «Касса» открыла не ту функцию, где человек был');
        assert.deepEqual(activeTab(), ['Касса']);

        // КАЖДАЯ вкладка открывает свой раздел, и ни в одной колонке нет
        // свёрнутых групп. «Клиника» — вкладка-список (DEPT_DROPDOWN_V1): её
        // функции в выпадающем списке, а колонка держит одну открытую —
        // открываем её маршрутом.
        assert.ok(tabs().length >= 5, 'вкладок разделов ' + tabs().length + ' — обходить нечего');
        const bad = [];
        for (const label of tabs().map(labelOf)) {
            const btn = tabFor(label);
            if (btn.getAttribute('aria-haspopup') === 'menu') await go('labs');
            else { btn.click(); await settle(80); }
            if (activeTab().join(' | ') !== label) bad.push(label + ': открыт раздел «' + activeTab().join(' | ') + '»');
            // Пункты меню или кнопки экрана (RAIL_TOOLS_V1: режимы лаборатории — .tab).
            if (!descendants(SIDEBAR).some((n) => n.tagName === 'BUTTON')) bad.push(label + ': колонка пуста');
            if (foldLeftovers().length) bad.push(label + ': свёрнутые группы в колонке');
        }
        assert.deepEqual(bad, [], 'разделы открываются не так:\n  ' + bad.join('\n  '));
    } finally {
        globalThis.fetch = prevFetch;
        await go('patients');
    }
});

test('глушим таймеры экранов, чтобы прогон завершался', () => {
    for (const id of appIntervals) clearInterval(id);
    appIntervals.clear();
});
