// PAYER_BILLS_V1 (решение владельца 2026-12-16) — ПЛАШКА КАССЫ «СТРАХОВЫЕ И КОМПАНИИ».
//
// «Insurer sends for many bills together»: одно перечисление за много счетов. Кассир открывает
// плашку, отмечает счета одной страховой, пишет день и номер документа — счета оплачены все
// разом, в смену деньги не попали. Ошиблись — «Снять отметку» с причиной.
// Экран кассы целиком (renderCashier) над настоящей базой и реестром RPC.
import test from 'node:test';
import assert from 'node:assert/strict';

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
        this.value = ''; this.checked = false; this.disabled = false; this.scrollLeft = 0;
    }
    appendChild(c) { this.children.push(c); if (c && typeof c === 'object') c._parent = this; return c; }
    append(...cs) { for (const c of cs) if (c) this.appendChild(c); }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }   // как браузер: начальное значение поля
    removeAttribute(k) { delete this.attrs[k]; }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(t) { for (const fn of this._l[t] || []) fn.call(this, { currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
    click() { this.fire('click'); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    remove() { if (this._parent) this._parent.removeChild(this); }
    focus() {} blur() {} setSelectionRange() {} scrollTo() {}
    contains() { return false; }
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
        Object.defineProperty(el, 'innerHTML', { set() { el.content.firstChild = new FakeNode('svg'); }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
const TOASTS = [];
const TOAST_EL = new FakeNode('div');
Object.defineProperty(TOAST_EL, 'textContent', { get() { return ''; }, set(v) { TOASTS.push(String(v)); }, configurable: true });
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, querySelectorAll() { return []; },
    getElementById(id) { return id === 'toast' ? TOAST_EL : null; },
};
// I18N_LOCALE_PIN_V1 — русский ДО импорта видов.
globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {}, CLINIC: {},
    easymed: { state: { user: null } }, open: () => null,
};
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/[\s\u00a0\u202f]+/g, ' ');
const all = (root, k) => walk(root).filter((e) => e.attrs && e.attrs[k] !== undefined);
const byAttr = (root, k, v) => all(root, k).find((e) => v === undefined || e.attrs[k] === String(v));
const button = (root, t) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).trim() === t);
const until = async (cond, what, ms = 8000) => {
    const t0 = Date.now();
    while (!cond()) {
        if (Date.now() - t0 > ms) throw new Error('не дождались: ' + what);
        await new Promise((r) => setTimeout(r, 10));
    }
};

process.env.LIS_ENABLED = '0';
const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { getRpc } = await import('../../../../server/services/rpc/index.js');
const CASHIER = { id: 2, role: 'cashier', extra_roles: [], full_name: 'Кассир' };
let USER = CASHIER;
let DB = null;
const CALLS = [];
globalThis.fetch = async (url, opts) => {
    const u = String(url);
    const body = JSON.parse((opts && opts.body) || '{}');
    const answer = (ok, status, json) => ({ ok, status, json: async () => json, headers: { getSetCookie: () => [] } });
    if (!u.startsWith('/api/rpc/')) return answer(true, 200, { data: [] });
    const name = decodeURIComponent(u.slice('/api/rpc/'.length));
    CALLS.push([name, body]);
    try { return answer(true, 200, { data: await getRpc(name)(DB, body, USER) }); } catch (e) { return answer(false, e.status || 500, { error: { message: e.message } }); }
};
const called = (name) => CALLS.filter(([n]) => n === name).map(([, b]) => b);

const desk = await import('../views/cashier-desk.js');
const { payerBillsAoa, newPayerBillsState, loadPayerBillsChip } = await import('../views/payer-bills.js');
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const reg = { id: 1, role: 'registrar' };
function bill({ n, payer, policy = null }) {
    DB.prepare("INSERT INTO patients (id, mrn, full_name, insurance_policy_number) VALUES (?,?,?,?)").run(n, 'P-' + n, 'Пациент ' + n, 'ПОЛИС-' + n);
    DB.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'scheduled')").run(n, n);
    DB.prepare("INSERT INTO visit_services (id, visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (?,?,10,4,1,50000,50000,'added')").run(n, n);
    return getRpc('create_invoice_for_visit')(DB, { visit_id: n, visit_service_ids: [n], ...(payer ? { payer_id: payer, payer_policy_id: policy } : {}) }, reg).invoice;
}
function seed() {
    if (DB) DB.close();
    DB = openDb(':memory:');
    migrate(DB);
    for (const [id, u, role] of [[1, 'reg1', 'registrar'], [2, 'kassa1', 'cashier'], [4, 'doc1', 'doctor']]) DB.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (?,?,'x',?,?)").run(id, u, role, 'Сотрудник ' + id);
    DB.prepare("INSERT INTO payers (id, name, kind, active) VALUES (7,'Страховая А','insurance',1),(8,'Завод Б','b2b',1)").run();
    DB.prepare("INSERT INTO payer_policies (id, name, payer_id, coverage_percent, active) VALUES (71,'Базовая',7,85,1)").run();
    DB.prepare("INSERT INTO services (id, name, price, active) VALUES (10,'Консультация',50000,1)").run();
    TOASTS.length = 0; CALLS.length = 0;
    document.body.children.length = 0;
    USER = CASHIER;
    window.easymed.state.user = CASHIER;
}
const chip = (root) => walk(root).find((e) => e.tagName === 'BUTTON' && e.attrs.role === 'tab' && /СТРАХОВЫЕ И КОМПАНИИ/.test(textOf(e)));
async function openTab() {
    const root = mkEl('div');
    await desk.renderCashier(root);
    assert.ok(chip(root), 'плашки «СТРАХОВЫЕ И КОМПАНИИ» нет');
    chip(root).click();
    await until(() => all(root, 'data-payer-bill').length > 0, 'список счетов плательщиков');
    return root;
}
const tick = (root, id, on = true) => { const b = byAttr(root, 'data-pick', id); assert.ok(b, 'у счёта ' + id + ' нет отметки'); b.checked = on; b.fire('change'); };
const dialog = () => document.body.children.find((c) => c.className === 'modal');
const submit = (title) => { const b = walk(dialog()).filter((e) => e.tagName === 'BUTTON' && textOf(e).trim() === title).pop(); assert.ok(b, 'в окне нет «' + title + '»'); b.click(); };

test('клиника без счетов плательщикам: плашки нет; с первым счётом — есть, число и сумма — к оплате', async () => {
    seed();
    bill({ n: 1, payer: null });
    const a = mkEl('div');
    await desk.renderCashier(a);
    assert.equal(chip(a), undefined, 'плашка показана клинике, которой она не нужна');
    bill({ n: 2, payer: 7, policy: 71 });
    const b = mkEl('div');
    await desk.renderCashier(b);
    assert.match(textOf(chip(b)), /СТРАХОВЫЕ И КОМПАНИИ 1 42 500 сум/);
    // Пока плашка закрыта, касса берёт одно число, а не весь список.
    assert.deepEqual(called('payer_bills'), [{ brief: true }, { brief: true }]);
});

test('список: полная цена, скидка программы и сумма к оплате — строкой и итогом', async () => {
    seed();
    const i = bill({ n: 1, payer: 7, policy: 71 });
    bill({ n: 2, payer: 8 });
    const root = await openTab();
    const row = textOf(byAttr(root, 'data-payer-bill', i.id));
    for (const piece of [i.invoice_number, 'Пациент 1', 'P-1', 'ПОЛИС-1', 'Консультация', 'Страховая А', 'Базовая — 85%', '50 000', '−7 500', '42 500', 'Ждёт оплаты']) assert.ok(row.includes(piece), 'в строке нет «' + piece + '»: ' + row);
    const totals = textOf(byAttr(root, 'data-payer-totals'));
    for (const piece of ['Всего счетов: 2', '100 000', '7 500', '92 500']) assert.ok(totals.includes(piece), 'в итоге нет «' + piece + '»: ' + totals);
    assert.match(textOf(root), /Показано 2 из 2/);
});

test('много счетов одной страховой: отметить все → день и номер документа → оплачены разом, мимо смены', async () => {
    seed();
    const ids = [1, 2, 3].map((n) => bill({ n, payer: 7, policy: 71 }).id);
    const root = await openTab();
    assert.ok(byAttr(root, 'data-payer-act', 'pay').hasAttribute('disabled'), 'кнопка жива без единой отметки');
    const box = byAttr(root, 'data-pick-all');
    box.checked = true; box.fire('change');
    assert.match(textOf(byAttr(root, 'data-payer-bar')), /Отмечено счетов: 3 на 127 500 сум/);
    byAttr(root, 'data-payer-act', 'pay').click();
    const dlg = textOf(dialog());
    for (const piece of ['Деньги от плательщика · Страховая А', 'Пациент 1', 'Пациент 3', 'Счетов: 3', '127 500 сум', 'В кассу смены сумма не попадает']) assert.ok(dlg.includes(piece), 'в окне нет «' + piece + '»: ' + dlg);
    byAttr(dialog(), 'data-pay-doc').value = ' 154 ';
    submit('Отметить оплаченными');
    await until(() => called('payer_bills_pay').length === 1 && !dialog(), 'отметка оплаты');
    const [sent] = called('payer_bills_pay');
    assert.deepEqual({ ...sent, invoice_ids: [...sent.invoice_ids].sort((a, b) => a - b), idempotency_key: typeof sent.idempotency_key },
        { invoice_ids: ids, paid_on: ymd(new Date()), doc: '154', expected_total: 127500, idempotency_key: 'string' });
    assert.ok(TOASTS.some((t) => /Оплачено счетов: 3 на 127.500 сум/.test(t)), JSON.stringify(TOASTS));
    assert.deepEqual(DB.prepare('SELECT status, COUNT(*) n FROM invoices GROUP BY status').all(), [{ status: 'paid', n: 3 }]);
    assert.deepEqual(DB.prepare('SELECT method, shift_id, payer_doc, amount FROM payments').all(), ids.map(() => ({ method: 'transfer', shift_id: null, payer_doc: '154', amount: 42500 })));
    await until(() => /Все счета страховых и компаний оплачены/.test(textOf(root)), 'перечитанный список');
});

test('счета разных плательщиков: кнопка закрыта и сказано почему; фильтр по плательщику — и можно', async () => {
    seed();
    const a = bill({ n: 1, payer: 7, policy: 71 });
    const b = bill({ n: 2, payer: 8 });
    const root = await openTab();
    tick(root, a.id); tick(root, b.id);
    const act = () => byAttr(root, 'data-payer-act', 'pay');
    assert.ok(act().hasAttribute('disabled'));
    assert.match(textOf(byAttr(root, 'data-payer-why')), /разных плательщиков/);
    act().click();
    assert.equal(dialog(), undefined, 'окно открылось на счета разных плательщиков');
    const sel = byAttr(root, 'data-payer-filter');
    sel.value = '7'; sel.fire('change');
    await until(() => all(root, 'data-payer-bill').length === 1, 'отбор по плательщику');
    assert.equal(byAttr(root, 'data-payer-why'), undefined, 'отмеченное прежнего отбора осталось');
    tick(root, a.id);
    assert.ok(!act().hasAttribute('disabled'));
});

test('сумма счёта изменилась, пока окно было открыто: сервер отказал, ничего не отмечено, окно на месте', async () => {
    seed();
    const a = bill({ n: 1, payer: 7, policy: 71 });
    const root = await openTab();
    tick(root, a.id);
    byAttr(root, 'data-payer-act', 'pay').click();
    DB.prepare('UPDATE invoices SET total_amount = 40000 WHERE id = ?').run(a.id);
    submit('Отметить оплаченными');
    await until(() => TOASTS.some((t) => /Суммы счетов изменились/.test(t)), 'отказ сервера');
    assert.ok(dialog(), 'окно закрылось при отказе');
    assert.equal(DB.prepare('SELECT COUNT(*) n FROM payments').get().n, 0);
});

test('снять отметку: только с причиной; обычную оплату отсюда не снимают', async () => {
    seed();
    const a = bill({ n: 1, payer: 7, policy: 71 });
    const b = bill({ n: 2, payer: 7, policy: 71 });
    getRpc('payer_bills_pay')(DB, { invoice_ids: [a.id], paid_on: ymd(new Date()), doc: '7' }, CASHIER);
    getRpc('record_payment')(DB, { invoice_id: b.id, amount: 42500, method: 'cash' }, CASHIER);
    const root = mkEl('div');
    await desk.renderCashier(root);
    chip(root).click();
    await until(() => /Все счета страховых и компаний оплачены/.test(textOf(root)), 'пустой список ждущих');
    byAttr(root, 'data-payer-state', 'paid').click();
    await until(() => all(root, 'data-payer-bill').length === 2, 'оплаченные счета');
    assert.ok(byAttr(root, 'data-pick', a.id));
    assert.equal(byAttr(root, 'data-pick', b.id), undefined, 'обычную оплату предлагают снять отметкой');
    assert.match(textOf(byAttr(root, 'data-payer-bill', b.id)), /принят обычной оплатой/);
    assert.match(textOf(byAttr(root, 'data-payer-bill', a.id)), /№ 7/);
    tick(root, a.id);
    byAttr(root, 'data-payer-act', 'unpay').click();
    submit('Снять отметку');
    await until(() => TOASTS.includes('Укажите причину.'), 'просьба назвать причину');
    assert.equal(called('payer_bills_unpay').length, 0);
    byAttr(dialog(), 'data-unpay-why').value = 'Не та страховая';
    submit('Снять отметку');
    await until(() => called('payer_bills_unpay').length === 1 && !dialog(), 'снятие отметки');
    assert.equal(DB.prepare('SELECT status FROM invoices WHERE id = ?').get(a.id).status, 'unpaid');
});

test('тихое перечитывание кассы не теряет отмеченное; оплаченный у соседа счёт из отмеченного уходит', async () => {
    seed();
    const a = bill({ n: 1, payer: 7, policy: 71 });
    const b = bill({ n: 2, payer: 7, policy: 71 });
    const root = await openTab();
    tick(root, a.id); tick(root, b.id);
    getRpc('payer_bills_pay')(DB, { invoice_ids: [b.id], paid_on: ymd(new Date()) }, CASHIER);
    assert.equal(await desk.paintQuiet(root), true);
    await until(() => all(root, 'data-payer-bill').length === 1, 'свежий список');
    assert.equal(byAttr(root, 'data-pick', a.id).checked, true, 'отметка потерялась');
    assert.equal(desk.__test_cardState.payerBills.picked.has(a.id), true);
});

test('отказ сервера (чужая роль, сбой): плашки нет, ошибка наружу не выходит', async () => {
    seed();
    bill({ n: 1, payer: 7, policy: 71 });
    USER = { id: 1, role: 'registrar', extra_roles: [] };
    const pb = { ...newPayerBillsState(), any: true };
    await loadPayerBillsChip(pb);
    assert.equal(pb.any, false);
    assert.deepEqual(TOASTS, []);
});

test('Excel с этой плашки — реестр для сверки: полная цена, скидка, к оплате, программа, документ', () => {
    seed();
    const a = bill({ n: 1, payer: 7, policy: 71 });
    getRpc('payer_bills_pay')(DB, { invoice_ids: [a.id], paid_on: ymd(new Date()), doc: '154' }, CASHIER);
    const [head, row] = payerBillsAoa(getRpc('payer_bills')(DB, { status: 'all' }, CASHIER).rows);
    const cell = (name) => row[head.indexOf(name)];
    assert.deepEqual(['№ счёта', 'Номер полиса', 'Программа', 'Полная цена', 'Скидка', 'К оплате', 'Оплачено', 'Осталось', 'Статус', 'Документ'].map(cell),
        [a.invoice_number, 'ПОЛИС-1', 'Базовая — 85%', 50000, 7500, 42500, 42500, 0, 'Оплачен', '154']);
});
