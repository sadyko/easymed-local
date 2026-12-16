// INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — КАЛЬКУЛЯТОР И ЗАПИСЬ ИЗ КАЛЕНДАРЯ: КОМПАНИЯ И ПРОГРАММА.
//
// «Кто платит» здесь не работало вовсе: список компаний отбирался по колонке `type`, которой у
// плательщика офлайн нет (есть `kind`), — и всегда был пуст, а выбранная строка сравнивалась с id как
// текст с числом. Теперь компания выбирается, программа — тем же полем, что в мастере визита и кассе.
// Стенд — тот же, что у invoice-append-review.test.mjs (настоящая база и реестр RPC).
import test from 'node:test';
import assert from 'node:assert/strict';

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
        this.value = ''; this.checked = false; this.disabled = false;
    }
    appendChild(c) { this.children.push(c); if (c && typeof c === 'object') { c._parent = this; c.parentElement = this; } return c; }
    append(...cs) { for (const c of cs) if (c) this.appendChild(c); }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    replaceChildren() { this.children.length = 0; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    dispatchEvent(e) { for (const fn of this._l[e.type] || []) fn(Object.assign({ currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }, e)); return true; }
    click() { this.dispatchEvent({ type: 'click' }); }
    querySelector() { return new FakeNode('div'); }   // окно печати навешивает кнопки на найденные узлы
    querySelectorAll() { return []; }
    remove() { if (this._parent) this._parent.removeChild(this); }
    focus() {} blur() {} select() {} scrollTo() {} scrollIntoView() {}
    contains() { return false; }
    getBoundingClientRect() { return { top: 0, left: 0, right: 200, bottom: 60, width: 200, height: 60 }; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return true; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
globalThis.Event = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
const BODY = mkEl('body');
const TOASTS = [];
const TOAST_EL = new FakeNode('div');
Object.defineProperty(TOAST_EL, 'textContent', { get() { return ''; }, set(v) { TOASTS.push(String(v)); }, configurable: true });
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: BODY, documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {},
    getElementById(id) { return id === 'toast' ? TOAST_EL : null; },
};
// I18N_LOCALE_PIN_V1 — русский ДО импорта видов.
globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
// Печать открывает окно и пишет в него документ: ловим написанное.
const PRINTED = [];
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, innerWidth: 1440, innerHeight: 900,
    addEventListener() {}, CLINIC: {}, easymed: { state: { user: null } },
    open: () => ({ document: { open() {}, write(html) { PRINTED.push(String(html)); }, close() {} }, focus() {}, print() {} }),
};
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.confirm = () => true;

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ');
const byClass = (root, c) => walk(root).filter((e) => String(e.className || '').split(/\s+/).includes(c));
const byAttr = (root, k, v) => walk(root).find((e) => e.attrs && e.attrs[k] !== undefined && (v === undefined || e.attrs[k] === String(v)));
const until = async (cond, what, ms = 8000) => {
    const t0 = Date.now();
    while (!cond()) {
        if (Date.now() - t0 > ms) throw new Error('не дождались: ' + what);
        await new Promise((r) => setTimeout(r, 15));
    }
};

process.env.LIS_ENABLED = '0';
const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { compile } = await import('../../../../server/db/query-compiler.js');
const { readableColumns, jsonColumns } = await import('../../../../server/db/schema-registry.js');
const { getRpc } = await import('../../../../server/services/rpc/index.js');
const { stampWriteBody } = await import('../../../../server/services/domain/package-lines.js');

const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const dayAt = (off) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + off); return d; };

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
let USER = ADMIN;
let DB = null;
let busyToday = false;
let busyOn = null;   // 'ГГГГ-ММ-ДД' — в этот день врач УЗИ занят
const RPC = [];
globalThis.fetch = async (url, opts) => {
    const u = String(url);
    const body = JSON.parse((opts && opts.body) || '{}');
    const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }), headers: { getSetCookie: () => [] } });
    const fail = (status, message, code = 'bad_request', params) => ({ ok: false, status, json: async () => ({ error: { code, message, params } }), headers: { getSetCookie: () => [] } });
    if (u === '/api/rpc/calendar_slots') {
        // Врач УЗИ свободен с 10:00 каждый день; busyToday — сегодня занят.
        if ((busyToday && body.date === ymd(new Date())) || body.date === busyOn) return ok({ date: body.date, slots: [], busy: [] });
        return ok({ date: body.date, slots: [{ start: '10:00', end: '10:30' }], busy: [] });
    }
    if (u.startsWith('/api/rpc/')) {
        const name = decodeURIComponent(u.slice('/api/rpc/'.length));
        RPC.push({ name, body });
        const handler = getRpc(name);
        if (!handler) return fail(501, 'RPC not implemented');
        try { return ok(await handler(DB, body, USER)); } catch (e) { return fail(e.status || 500, e.message, e.code || 'bad_request', e.params); }
    }
    if (u === '/api/db') {
        stampWriteBody(DB, body);
        let compiled;
        try { compiled = compile(body, USER, { db: DB }); } catch (e) { return fail(403, e.message); }
        const { sql, params, meta } = compiled;
        if (meta.op === 'insert' && meta.returning) {
            const info = DB.prepare(sql).run(...params);
            const row = DB.prepare(`SELECT ${readableColumns(meta.table).map((c) => `"${c}"`).join(', ')} FROM "${meta.table}" WHERE rowid = ?`).get(info.lastInsertRowid);
            return ok(meta.single ? row : [row]);
        }
        const rows = meta.op === 'select' ? DB.prepare(sql).all(...params) : (DB.prepare(sql).run(...params), []);
        for (const r of rows) for (const c of jsonColumns(meta.table)) if (r && typeof r[c] === 'string') { try { r[c] = JSON.parse(r[c]); } catch { /* как есть */ } }
        if (meta.single === 'single') return ok(rows[0]);
        if (meta.single === 'maybe') return ok(rows[0] ?? null);
        return ok(rows);
    }
    return fail(404, 'no route ' + u);
};

const { openServicePickerModal, forgetSlots } = await import('../views/service-picker-modal.js?v=ownrep4');
const { nearestButtonText } = await import('../views/pick-day.js');

const PATIENT = { id: 3, fullName: 'Иванов Иван', lastName: 'Иванов', firstName: 'Иван', mrn: 'P-3', phone: '' };

// ОАК (21) — анализ без врача; УЗИ (22) — нужен врач, назначен один (5);
// ЭКГ (23) — процедура без врача. balance — баланс пациента на старте.
function seed({ balance = 0 } = {}) {
    const db = openDb(':memory:');
    migrate(db);
    db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'adm','x','Администратор','admin')").run();
    db.prepare("INSERT INTO patients (id, mrn, full_name) VALUES (3,'P-3','Иванов Иван')").run();
    const type = db.prepare('SELECT id FROM service_types ORDER BY id LIMIT 1').get().id;
    db.prepare(`INSERT INTO services (id, name, price, type_id, type, active, requires_doctor, is_lab, code) VALUES
        (21,'ОАК',100000,?,'lab',1,0,1,'S-21'), (22,'УЗИ',50000,?,'imaging',1,1,0,'S-22'), (23,'ЭКГ',50000,?,'procedure',1,0,0,'S-23')`).run(type, type, type);
    db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, service_rates)
                VALUES (5,'uzi','x','Узистов Улугбек','doctor',1,'[{"service_id":22,"pct":10}]')`).run();
    if (balance > 0) {
        const tok = db.prepare('INSERT INTO ledger_write_token DEFAULT VALUES').run().lastInsertRowid;   // строки с деньгами пишет только сервер (мигр. 160)
        db.prepare("INSERT INTO patient_deposits (patient_id, amount, status, kind) VALUES (3, ?, 'received', 'credit')").run(balance);
        db.prepare('DELETE FROM ledger_write_token WHERE id = ?').run(tok);
    }
    if (DB) DB.close();
    DB = db;
    RPC.length = 0; TOASTS.length = 0; PRINTED.length = 0;
    return db;
}

const top = () => BODY.children[BODY.children.length - 1];
const addOf = (name) => byClass(top(), 'wzc-svc').filter((r) => textOf(r).includes(name)).map((r) => byClass(r, 'wzc-add')[0]).find(Boolean);
const buttonWith = (text) => walk(top()).find((n) => n.tagName === 'BUTTON' && n.style.display !== 'none' && textOf(n).includes(text));

function openCalc(extra = {}) {
    forgetSlots();
    BODY.children.length = 0;
    openServicePickerModal({ calculator: true, title: 'Калькулятор услуг', onPick: () => {}, patient: PATIENT, ...extra });
}

// ─── плательщик ─────────────────────────────────────────────────────────────
function insurer({ policies = [['Базовая', 85]], card = null } = {}) {
    seed();
    DB.prepare('UPDATE services SET price = 50000 WHERE id = 21').run();
    const payer = Number(DB.prepare("INSERT INTO payers (name, kind, active) VALUES ('Страховая А','insurance',1)").run().lastInsertRowid);
    DB.prepare("INSERT INTO payers (name, kind, active) VALUES ('Завод Б','corporate',1)").run();
    const ids = policies.map(([name, pct]) => Number(DB.prepare('INSERT INTO payer_policies (name, payer_id, coverage_percent, active) VALUES (?,?,?,1)').run(name, payer, pct).lastInsertRowid));
    return { payer, ids, patient: card ? { ...PATIENT, _raw: { id: 3, payer_id: payer, payer_policy_id: ids[card - 1] } } : PATIENT };
}
const norm = (n) => textOf(n).replace(/\s+/g, ' ').trim();
const selects = () => walk(top()).filter((n) => n.tagName === 'SELECT');
const optionsOf = (s) => s.children.filter((o) => o.tagName === 'OPTION').map(norm);
const selectWith = (text) => selects().find((s) => optionsOf(s).some((o) => o.includes(text)));
const policySel = () => byAttr(top(), 'data-policy-select');
async function pick(sel, text) {
    const o = sel.children.find((x) => norm(x).includes(text));
    assert.ok(o, 'нет варианта ' + text + ': ' + JSON.stringify(optionsOf(sel)));
    sel.value = o.attrs.value ?? o.value;
    sel.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 30));
}
/** ОАК и ЭКГ по 50 000 в смете, «Кто платит» — ДМС, страховая А. */
async function cartWithInsurer(patient = PATIENT) {
    openCalc({ patient });
    for (const s of ['ОАК', 'ЭКГ']) { await until(() => addOf(s), s + ' в каталоге'); addOf(s).click(); }
    await until(() => selectWith('ДМС / Страховка'), '«Кто платит»');
    await pick(selectWith('ДМС / Страховка'), 'ДМС / Страховка');
    await until(() => selectWith('Страховая А'), 'страховая в списке компаний');
    assert.ok(!optionsOf(selectWith('Страховая А')).includes('Завод Б'), 'организация среди страховых');
    await pick(selectWith('Страховая А'), 'Страховая А');
}
const ctaOn = () => !!byClass(top(), 'wzc-cta')[0] && byClass(top(), 'wzc-cta')[0].disabled === false;
const sums = () => norm(byAttr(top(), 'data-cov-sums') || mkEl('div'));
async function create() {
    buttonWith('Далее →').click();
    await until(() => buttonWith('Создать визит'), 'подтверждение');
    const shown = norm(top());
    buttonWith('Создать визит').click();
    await until(() => RPC.some((c) => c.name === 'create_invoice_for_visit'), 'счёт плательщику: ' + TOASTS.join(' | '));
    await until(() => PRINTED.length > 0, 'акт');
    return shown;
}

test('компания выбирается, единственная программа подставлена: покрытая услуга 50 000 — страховой 42 500, акт — на ту же сумму', async () => {
    const { payer, ids } = insurer();
    await cartWithInsurer();
    assert.deepEqual(optionsOf(policySel()), ['Базовая — 85%', 'Без программы — полная цена']);
    const num = byAttr(top(), 'data-policy-no');
    num.value = ' AB-777 '; num.dispatchEvent({ type: 'input' });
    await until(ctaOn, 'смета готова');
    byClass(top(), 'wzc-cta')[0].click();
    await until(() => buttonWith('Далее →'), 'шаг «Направление»');
    buttonWith('Далее →').click();
    await until(() => byAttr(top(), 'data-cov-sums'), 'шаг «Кто платит»');
    assert.match(sums(), /Страховая А: 85 000 сум/);
    const row = walk(top()).filter((n) => n.attrs && n.attrs['data-cov-row'] !== undefined).find((n) => /ЭКГ/.test(norm(n)));
    walk(row).find((n) => n.tagName === 'BUTTON' && norm(n) === 'Пациент').click();   // ЭКГ платит пациент
    await until(() => /42 500 сум/.test(sums()), 'сумма страховой со скидкой: ' + sums());
    assert.match(sums(), /Пациент \(в кассу\): 50 000 сум/);
    const shown = await create();
    assert.match(shown, /Плательщик \(акт\): Страховая А · Базовая — 85% · AB-777 — 42 500 сум/);
    assert.deepEqual(DB.prepare('SELECT payer_id, subtotal, discount_amount, total_amount, payer_policy_id, policy_percent FROM invoices').all().map((r) => ({ ...r })),
        [{ payer_id: payer, subtotal: 50000, discount_amount: 7500, total_amount: 42500, payer_policy_id: ids[0], policy_percent: 85 }]);
    assert.deepEqual({ ...DB.prepare('SELECT payer_id, payer_policy_id, insurance_policy_number FROM patients WHERE id = 3').get() },
        { payer_id: payer, payer_policy_id: ids[0], insurance_policy_number: 'AB-777' });
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM payer_policies').get().c, 1, 'номер полиса снова заведён «программой» с 0 %');
    const act = PRINTED.join('\n').replace(/[\u00a0\u202f]/g, ' ');
    assert.match(act, /Акт оказанных медицинских услуг/);
    assert.match(act, /85% \(скидка 15%\)/);
    assert.match(act, /AB-777/);
    assert.match(act, /Итого:<\/span><span>42 500 сум/);
});

test('программ несколько — без выбора дальше нельзя; программа из карты подставляется сама', async () => {
    insurer({ policies: [['Базовая', 85], ['Премиум', 90]] });
    await cartWithInsurer();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(ctaOn(), false, 'смета ушла дальше без программы');
    assert.match(norm(top()), /выберите программу плательщика/);
    await pick(policySel(), 'Премиум');
    assert.equal(ctaOn(), true);

    const w = insurer({ policies: [['Базовая', 85], ['Премиум', 90]], card: 2 });
    openCalc({ patient: w.patient });
    await until(() => addOf('ОАК'), 'каталог'); addOf('ОАК').click();
    await until(() => selectWith('ДМС / Страховка'), '«Кто платит»');
    await pick(selectWith('ДМС / Страховка'), 'ДМС / Страховка');
    await until(() => selectWith('Страховая А'), 'страховая');
    await pick(selectWith('Страховая А'), 'Страховая А');
    assert.equal(policySel().value, String(w.ids[1]));
});

test.after(() => { if (DB) DB.close(); DB = null; });
