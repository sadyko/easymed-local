// RPC_PORT_V1 — СЧЁТ КАЛЬКУЛЯТОРА УСЛУГ ВЫСТАВЛЯЕТ СЕРВЕР.
//
// Ревью C1: калькулятор (service-picker-modal.js) писал invoices,
// invoice_items и payments напрямую через /api/db. Реестр не даёт этим
// таблицам записи с клиента НИ ОДНОЙ роли — «счёт не создан: not allowed»
// после каждой записи. Касса потом выставляла счёт сама
// (create_invoice_for_visit) уже БЕЗ скидки: пациенту назвали 900 000, а
// выставили 1 000 000.
//
// Теперь шаг счёта — invoicePickerLines(): один вызов create_invoice_for_visit
// со скидкой, посчитанной pickerDiscount() по тем же строкам, что показывает
// смета (M2). Стенд не заглушка: фальшивый fetch пропускает вызовы через
// настоящий реестр RPC и SQLite в памяти, прошедшую миграции — как в
// wizard-booking.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

// ─── крошечный DOM (тот же стенд, что у wizard-booking.test.mjs) ────────────
class F {
  constructor(t) {
    this.tagName = String(t).toUpperCase(); this.style = {}; this.children = []; this.attrs = {};
    this.className = ''; this._t = ''; this._l = {}; this.dataset = {};
    this.value = ''; this.checked = false; this.disabled = false;
  }
  appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
  append(...cs) { for (const c of cs) if (c) this.appendChild(c); }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
  get firstChild() { return this.children[0] || null; }
  replaceChildren() { this.children.length = 0; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener() {}
  dispatchEvent(e) { for (const fn of this._l[e.type] || []) fn(e); return true; }
  focus() {} blur() {} select() {} scrollTo() {}
  contains() { return false; }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  getBoundingClientRect() { return { top: 0, left: 0, right: 200, bottom: 60, width: 200, height: 60 }; }
  // бланк печати (doc-settings.js) навешивает кнопки на найденные узлы
  querySelector() { return new F('div'); }
  querySelectorAll() { return []; }
  get textContent() { return this._t; }
  set textContent(v) { this._t = String(v); this.children.length = 0; }
  get classList() { return { contains: () => false, add() {}, remove() {}, toggle() {} }; }
  get isConnected() { return true; }
}
class TX extends F { constructor(t) { super('#text'); this.nodeType = 3; this._t = String(t); } }
const mk = (t) => { const e = new F(t); if (String(t).toLowerCase() === 'template') e.content = new F('#fragment'); return e; };
globalThis.Node = F;
globalThis.Event = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
// Тосты слышны: toast() (ui.js) пишет текст в #toast.textContent.
const TOASTS = [];
const TOAST_EL = new F('div');
Object.defineProperty(TOAST_EL, 'textContent', { get() { return ''; }, set(v) { TOASTS.push(String(v)); }, configurable: true });
globalThis.document = {
  createElement: mk, createElementNS: (_n, t) => mk(t), createTextNode: (t) => new TX(t),
  head: mk('head'), body: mk('body'), documentElement: mk('html'),
  addEventListener() {}, removeEventListener() {}, getElementById(id) { return id === 'toast' ? TOAST_EL : null; },
};
globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
globalThis.window = { location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, innerWidth: 1440, innerHeight: 900, addEventListener() {}, open: () => null };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.confirm = () => true;

// ─── настоящая база + настоящий реестр RPC за фальшивым fetch ───────────────
const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { compile } = await import('../../../../server/db/query-compiler.js');
const { readableColumns } = await import('../../../../server/db/schema-registry.js');   // OWN_PRICE_REPEAT_V1 (ревью 1)
const { getRpc } = await import('../../../../server/services/rpc/index.js');
const { insertVisitLine } = await import('../../../../server/test-helpers/package-line.js');   // SERVICES_PACKAGES_V1 — строка, как её заводит дверь /api/db
const { stampWriteBody } = await import('../../../../server/services/domain/package-lines.js');   // SERVICES_PACKAGES_V1
// VISIT_TIER_ATTENDED_V1 — прошлый приём считается, только если он выставлен: стенд кладёт и счёт.
const { markBilled } = await import('../../../../server/test-helpers/billed-line.js');

let USER = { id: 1, role: 'registrar', extra_roles: [] };
let DB = null;
const RPC = [];
const DBWRITES = [];
let FAIL_ON = null;

globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const body = JSON.parse((opts && opts.body) || '{}');
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  if (u.startsWith('/api/rpc/')) {
    const name = decodeURIComponent(u.slice('/api/rpc/'.length));
    RPC.push({ name, body });
    const handler = getRpc(name);
    if (!handler) return { ok: false, status: 501, json: async () => ({ error: { message: 'RPC not implemented: ' + name } }) };
    // Подменить ОДИН ответ сервера (сбой посреди цикла возвратов).
    const forced = FAIL_ON && FAIL_ON(name, body);
    if (forced) return { ok: false, status: 500, json: async () => ({ error: forced }) };
    try { return ok(await handler(DB, body, USER)); }
    // код — как у routes/rpc.js: свой код обработчика, иначе по статусу
    catch (e) { return { ok: false, status: e.status || 500, json: async () => ({ error: { code: e.code || (e.status === 403 ? 'forbidden' : 'bad_request'), message: e.message } }) }; }
  }
  if (u === '/api/db') {
    stampWriteBody(DB, body);   // SERVICES_PACKAGES_V1 — как настоящая дверь (routes/db.js): цена пакета на строке
    let compiled;
    try { compiled = compile(body, USER); }
    catch (e) { return { ok: false, status: 403, json: async () => ({ error: { code: 'forbidden', message: e.message } }) }; }
    const { sql, params, meta } = compiled;
    if (meta.op !== 'select') DBWRITES.push(meta.table);
    // OWN_PRICE_REPEAT_V1 (ревью 1) — вставка с .select() отдаёт строку, как
    // настоящий маршрут (routes/db.js): перечитывается по rowid колонками реестра.
    // Кабинет врача (addOwnService) без id легшей строки считает вставку сбоем.
    if (meta.op === 'insert' && meta.returning) {
      const info = DB.prepare(sql).run(...params);
      const row = DB.prepare(`SELECT ${readableColumns(meta.table).map((c) => `"${c}"`).join(', ')} FROM "${meta.table}" WHERE rowid = ?`).get(info.lastInsertRowid);
      return ok(meta.single ? row : [row]);
    }
    const rows = meta.op === 'select' ? DB.prepare(sql).all(...params) : (DB.prepare(sql).run(...params), []);
    if (meta.single === 'single') return ok(rows[0]);
    if (meta.single === 'maybe') return ok(rows[0] ?? null);
    return ok(rows);
  }
  return { ok: false, status: 404, json: async () => ({ error: { message: 'no route ' + u } }) };
};

const { pickerDiscount, invoicePickerLines } = await import('../views/service-picker-modal.js?v=ownrep4');

// ─── посев ──────────────────────────────────────────────────────────────────
// Визит на 900 000 + 100 000; вторая услуга — по пакету «Чек-ап» со скидкой 20 %.
function seed({ categoryPct = 0 } = {}) {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'reg','x','Регистратор','registrar')").run();
  if (categoryPct) {
    db.prepare('INSERT INTO patient_categories (id, name, discount_percent, active) VALUES (5, ?, ?, 1)').run('VIP', categoryPct);
    db.prepare("INSERT INTO patients (id, full_name, category_id) VALUES (3,'Иванов Иван',5)").run();
  } else {
    db.prepare("INSERT INTO patients (id, full_name) VALUES (3,'Иванов Иван')").run();
  }
  db.prepare("INSERT INTO services (id, name, price) VALUES (21,'МРТ',900000)").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (22,'Анализ крови',100000)").run();
  db.prepare("INSERT INTO service_templates (id, name, service_ids, discount_percent, is_package, discount_mode, discount_value) VALUES (9,'Чек-ап','[22]',20,1,'percent',20)").run();   // SERVICES_PACKAGES_V1
  const now = new Date().toISOString();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (40,3,?,'scheduled')").run(now);
  db.prepare("INSERT INTO visit_services (id, visit_id, service_id, quantity, unit_price, total, status) VALUES (101,40,21,1,900000,900000,'added')").run();
  insertVisitLine(db, { id: 102, visit_id: 40, service_id: 22, quantity: 1, unit_price: 100000, total: 100000, status: 'added', package_id: 9 });   // цена в пакете 80 000
  if (DB) DB.close();
  DB = db;
  RPC.length = 0; DBWRITES.length = 0;
  return db;
}

const LINES = [
  { visit_service_id: 101, service_id: 21, price: 900000, packaged: false },
  { visit_service_id: 102, service_id: 22, price: 100000, packageOff: 20000 },   // SERVICES_PACKAGES_V1 — своя скидка строки пакета
];

test('pickerDiscount: лояльность и скидка — только по строкам без пакета', () => {
  const d = pickerDiscount(LINES, { pct: 10, promo: null });
  assert.equal(d.subtotal, 1000000);
  assert.equal(d.restSubtotal, 900000);
  assert.equal(d.loyalty, 90000, '10 % берутся с 900 000, а не со всей сметы');
  assert.equal(d.packageOff, 20000, 'скидка пакета — 20 % его строки');
  assert.equal(d.discount, 90000, 'в счёт уходит только скидка строк без пакета — пакет сервер считает сам');
  assert.equal(d.payable, 890000);
  const withPromo = pickerDiscount(LINES, { pct: 10, promo: { percent: 0, amount: 50000, service_ids: [] } });
  assert.equal(withPromo.promoOff, 50000);
  assert.equal(withPromo.discount, 140000);
});

test('счёт выставляет create_invoice_for_visit — прямых записей в invoices/items/payments нет', async () => {
  seed();
  const out = await invoicePickerLines({ visitId: 40, lines: LINES, pct: 10, promo: null });
  assert.equal(out.error, null, 'сервер отказал: ' + (out.error && out.error.message));
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  assert.ok(inv, 'счёт не создан');
  assert.equal(inv.subtotal, 1000000);
  assert.equal(inv.discount_amount, 90000 + 20000, 'скидка счёта = лояльность + пакет');
  assert.equal(inv.total_amount, 890000);
  assert.equal(inv.total_amount, out.payable, 'смета и счёт обязаны совпасть — ревью: «назвали 900 000, выставили 1 000 000»');
  const linked = DB.prepare('SELECT COUNT(*) c FROM visit_services WHERE visit_id = 40 AND invoice_item_id IS NOT NULL').get().c;
  assert.equal(linked, 2, 'строки визита не привязаны к счёту');
  assert.deepEqual(RPC.map((r) => r.name), ['create_invoice_for_visit']);
  assert.deepEqual(RPC[0].body, { visit_id: 40, visit_service_ids: [101, 102], discount_amount: 90000 });
  assert.ok(!DBWRITES.some((t) => ['invoices', 'invoice_items', 'payments'].includes(t)), 'клиентская запись в деньги: ' + DBWRITES.join(','));
  assert.ok(Array.isArray(out.data.items) && out.data.items.length === 2, 'строки бланка берутся из ответа RPC');
});

test('скидка группы пациента — пол: меньшая ручная скидка не отнимает у VIP его процент', async () => {
  seed({ categoryPct: 15 });
  const out = await invoicePickerLines({ visitId: 40, lines: LINES, pct: 5, promo: null });
  assert.equal(out.error, null);
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  // строки без пакета: max(5 % · 900 000, 15 % · 900 000) = 135 000; строка пакета — только своя скидка 20 000 (решение 1)
  assert.equal(inv.discount_amount, 155000);
});

// REFERRAL_BILL_V1 (2026-09-29) — врач теперь выставляет счёт по визиту сам
// (решение владельца), поэтому примером роли, которой сервер откажет, служит
// медсестра; а врачу сервер откажет в ручной скидке — и этот отказ тоже
// обязан дойти до экрана.
test('отказ сервера возвращается экрану, а не глотается', async () => {
  seed();
  USER = { id: 1, role: 'nurse', extra_roles: [] };
  try {
    const out = await invoicePickerLines({ visitId: 40, lines: LINES, pct: 0, promo: null });
    assert.ok(out.error, 'медсестра не выставляет счета — сервер обязан отказать');
    assert.match(out.error.message, /Вашей роли это действие недоступно/);
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM invoices').get().c, 0);
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('REFERRAL_BILL_V1: врачу с ручной скидкой сервер отказывает — отказ доходит до экрана', async () => {
  seed();
  USER = { id: 1, role: 'doctor', extra_roles: [] };
  try {
    const out = await invoicePickerLines({ visitId: 40, lines: LINES, pct: 10, promo: null });
    assert.ok(out.error, 'врачу со скидкой сервер обязан отказать');
    assert.equal(out.error.message, 'Скидку в счёт ставят касса, регистратура или администратор.');
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM invoices').get().c, 0);
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

// Дополнение к поведенческим проверкам выше: сам мастер зовёт именно этот шаг,
// а не держит рядом старую копию, и смета считает тем же правилом.
test('wizSave выставляет счёт через invoicePickerLines, смета — через pickerDiscount', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../views/service-picker-modal.js', import.meta.url), 'utf8');
  assert.match(src, /await invoicePickerLines\(\{ visitId: visit\.id, lines: patientRows\.map\(billLineOf\)/);
  assert.match(src, /function wizTotals\(\)[^]*?pickerDiscount\(previewBillLines\(\)/);
  for (const t of ['invoices', 'invoice_items', 'payments', 'patient_deposits']) {
    const direct = new RegExp("from\\('" + t + "'\\)\\s*\\.(insert|update|delete)");
    assert.ok(direct.test(".from('" + t + "').insert({})"), 'сама проверка сломана');
    assert.ok(!direct.test(src), 'прямая запись в ' + t);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Окно визита (visit-modal.js) — та же болезнь: «Сформировать счёт», «Оплата»
// и «Оставить как долг» писали invoices / invoice_items / payments напрямую.
// ═══════════════════════════════════════════════════════════════════════════
const VM = await import('../views/visit-modal.js');

function vmState() {
  return {
    visit: { id: 40, patient_id: 3, visit_date: new Date().toISOString() },
    patient: { id: 3, full_name: 'Иванов Иван' },
    services: [
      { id: 101, service_id: 21, invoice_item_id: null, __service_name: 'МРТ', unit_price: 900000, quantity: 1 },
      { id: 102, service_id: 22, invoice_item_id: null, __service_name: 'Анализ крови', unit_price: 100000, quantity: 1 },
    ],
  };
}

test('окно визита: «Сформировать счёт» — create_invoice_for_visit, скидку пакета даёт сервер', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  assert.ok(inv, 'счёт не создан: ' + JSON.stringify(RPC));
  assert.equal(inv.subtotal, 1000000);
  assert.equal(inv.discount_amount, 20000, 'строка пакета получила свою скидку на сервере');
  assert.ok(RPC.some((r) => r.name === 'create_invoice_for_visit'));
  assert.ok(!DBWRITES.some((t) => ['invoices', 'invoice_items', 'payments'].includes(t)), 'клиентская запись в деньги: ' + DBWRITES.join(','));
  assert.equal(DB.prepare('SELECT COUNT(*) c FROM visit_services WHERE visit_id = 40 AND invoice_item_id IS NOT NULL').get().c, 2);
});

test('окно визита: оплата — record_payment, долг — mark_invoice_debt', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    RPC.length = 0; DBWRITES.length = 0;
    await VM.takePayment(vmState(), inv, 300000, 'partial', () => {}, 'card');
    let row = DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    assert.equal(row.paid_amount, 300000, 'оплата не проведена: ' + JSON.stringify(RPC));
    assert.equal(row.status, 'partial');
    const pay = DB.prepare('SELECT * FROM payments WHERE invoice_id = ?').get(inv.id);
    assert.equal(pay.method, 'card');
    assert.ok(pay.shift_id, 'платёж обязан лечь в смену кассира');
    // RELEASE_SELECT_V1 — частичная оплата без выбора кассира в работу не отпускает.
    assert.equal(DB.prepare("SELECT status FROM visit_services WHERE id = 101").get().status, 'added', 'частичная без отметки отпустила услугу');

    // Окно долга (openDebtDialog) отдаёт отмеченное — в работу уходит только оно.
    await VM.markAsDebt(vmState(), row, () => {}, [101]);
    row = DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    assert.equal(row.status, 'debt');
    assert.ok(RPC.some((r) => r.name === 'record_payment') && RPC.some((r) => r.name === 'mark_invoice_debt'));
    assert.deepEqual(RPC.find((r) => r.name === 'mark_invoice_debt').body.release_line_ids, [101]);
    assert.equal(DB.prepare("SELECT status FROM visit_services WHERE id = 101").get().status, 'queued', 'отмеченная услуга не отпущена в очередь');
    assert.ok(!DBWRITES.some((t) => ['invoices', 'invoice_items', 'payments'].includes(t)), 'клиентская запись в деньги: ' + DBWRITES.join(','));
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

// RELEASE_SELECT_V1 (3.25.0) — окно визита берёт часть денег и оставляет долг по
// тому же правилу, что касса: «Что можно оказать сейчас», ничего не отмечено, в
// работу — только отмеченное. Окна — настоящие, сервер — настоящий (реестр RPC).
const vmWalk = (e, o = []) => { if (!e || typeof e !== 'object') return o; o.push(e); for (const c of e.children || []) vmWalk(c, o); return o; };
const vmText = (e) => vmWalk(e).map((x) => x._t || '').join(' ');
const vmTick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
// Окно — по своей отметке: после «Сформировать счёт» окно визита может открыть ещё одно (печать).
const vmOverlay = (attr) => document.body.children.find((c) => vmWalk(c).some((e) => e.attrs && attr in e.attrs));
const vmBox = (ov, id) => vmWalk(ov).find((e) => e.tagName === 'INPUT' && e.getAttribute('data-release-line') === String(id));
const vmClick = (el) => el.dispatchEvent({ type: 'click', currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} });

test('RELEASE_SELECT_V1: окно визита — «Mark as debt» спрашивает, что оказать сейчас; в работу только отмеченное', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    RPC.length = 0;
    document.body.children.length = 0;
    VM.__test_openDebtDialog(vmState(), inv, () => {});
    await vmTick();
    const ov = vmOverlay('data-visit-debt');
    assert.match(vmText(ov), /Что можно оказать сейчас/);
    assert.ok(RPC.some((r) => r.name === 'invoice_release_lines'), 'строки счёта спрошены у сервера');
    for (const id of [101, 102]) assert.ok(vmBox(ov, id), 'нет галочки строки ' + id);
    assert.equal(vmBox(ov, 101).checked, false, 'по умолчанию ничего не отмечено');
    const cb = vmBox(ov, 102);
    cb.checked = true; cb.dispatchEvent({ type: 'change' });
    vmClick(vmWalk(ov).find((e) => e.tagName === 'BUTTON' && e.getAttribute('data-visit-debt-confirm') !== null));
    await vmTick(60);
    assert.equal(DB.prepare('SELECT status FROM invoices WHERE id = ?').get(inv.id).status, 'debt');
    assert.deepEqual(RPC.find((r) => r.name === 'mark_invoice_debt').body.release_line_ids, [102]);
    const st = (id) => DB.prepare('SELECT status FROM visit_services WHERE id = ?').get(id).status;
    assert.deepEqual([st(101), st(102)], ['added', 'queued'], 'отпущена только отмеченная строка');
    const log = DB.prepare("SELECT actor_user_id, notes FROM invoice_audit_log WHERE invoice_id = ? AND action = 'release_unpaid'").all(inv.id);
    assert.equal(log.length, 1, 'выбор кассира записан в журнал счёта');
    assert.match(log[0].notes, /^Долг — в работу до полной оплаты: «Анализ крови»/);
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('RELEASE_SELECT_V1: окно визита — «Partial payment…»: вся сумма — без списка; меньше — список, уходит отмеченное', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    RPC.length = 0;
    document.body.children.length = 0;
    VM.__test_openPartialPaymentDialog(vmState(), inv, () => {});
    await vmTick();
    const ov = vmOverlay('data-release-select');
    const block = vmWalk(ov).find((e) => e.attrs && 'data-release-select' in e.attrs);
    assert.equal(block.style.display, 'none', 'вся сумма — блока нет');
    const amount = vmWalk(ov).find((e) => e.tagName === 'INPUT' && e.attrs.type === 'number');
    amount.value = '500000'; amount.dispatchEvent({ type: 'input' });
    assert.equal(block.style.display, '', 'меньше остатка — блок виден');
    const cb = vmBox(ov, 101);
    cb.checked = true; cb.dispatchEvent({ type: 'change' });
    vmClick(vmWalk(ov).find((e) => e.tagName === 'BUTTON' && e.className === 'btn btn-primary'));   // «Confirm payment» (подпись переводится)
    await vmTick(60);
    const pay = RPC.find((r) => r.name === 'record_payment');
    assert.equal(pay.body.amount, 500000);
    assert.deepEqual(pay.body.release_line_ids, [101]);
    assert.equal(pay.body.expected_balance, 980000, 'RELEASE_SELECT_V1 (ревью) — остаток, который видело окно');
    const st = (id) => DB.prepare('SELECT status FROM visit_services WHERE id = ?').get(id).status;
    assert.deepEqual([st(101), st(102)], ['queued', 'added']);
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

// RELEASE_SELECT_V1 (ревью) — в открытый неоплаченный счёт визита дописали услугу
// (INVOICE_APPEND_V1), а окно держит прежний остаток. Строка из «Ждут счёта» / карты
// пациента дописывает третью услугу: сервер — настоящий.
function appendThird() {
  DB.prepare("INSERT INTO services (id, name, price) VALUES (23,'ЭКГ',50000)").run();
  DB.prepare("INSERT INTO visit_services (id, visit_id, service_id, quantity, unit_price, total, status) VALUES (103,40,23,1,50000,50000,'added')").run();
  const out = getRpc('create_invoice_for_visit')(DB, { visit_id: 40, visit_service_ids: [103] }, { id: 1, role: 'registrar', extra_roles: [] });
  assert.equal(out.appended, true, 'ЭКГ дописана в тот же счёт');
}

test('RELEASE_SELECT_V1 (ревью): окно визита — «Mark paid (full)» по устаревшему остатку: 409, денег нет, окно перечитывается', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const stale = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();   // окно видит 980 000
  appendThird();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    RPC.length = 0; TOASTS.length = 0;
    document.body.children.length = 0;
    let reloaded = 0;
    const controls = VM.__test_paymentControls(vmState(), stale, () => { reloaded += 1; });
    vmClick(vmWalk(controls).find((e) => e.tagName === 'BUTTON' && e.className === 'btn btn-success'));   // «Mark paid (full)»
    await vmTick(60);
    const pay = RPC.find((r) => r.name === 'record_payment');
    assert.deepEqual([pay.body.amount, pay.body.expected_balance], [980000, 980000]);
    assert.equal(DB.prepare('SELECT COUNT(*) n FROM payments').get().n, 0, 'денег не записано');
    assert.ok(TOASTS.some((t) => /Счёт изменился/.test(t)), TOASTS.join(' | '));
    assert.equal(reloaded, 1, 'окно визита перечитано — новый остаток');
    // Тот же остаток — оплата идёт и отпускает всё.
    const fresh = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
    await VM.takePayment(vmState(), fresh, 1030000, 'paid', () => {}, 'cash', null, 1030000);
    assert.equal(DB.prepare('SELECT status FROM invoices WHERE id = ?').get(fresh.id).status, 'paid');
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

// RELEASE_SELECT_V1 (ревью) — «Счёт и оплата» (visit-bill.js; «Открыть визит» из
// «Ждут счёта» / «Возвраты и отмены» и карта пациента) берёт часть денег по тому же
// правилу, что касса: «Что можно оказать сейчас», ключ повтора, остаток окна.
const VB = await import('../views/visit-bill.js');
const vbVisit = () => ({ id: 40, patient_id: 3, visit_date: new Date().toISOString(), sync_origin: null, patients: { full_name: 'Иванов Иван', mrn: 'P-3' } });
const vbOverlay = () => document.body.children.find((c) => vmWalk(c).some((e) => e.tagName === 'H2' && /Иванов Иван/.test(vmText(e))));
const vbAmount = (ov) => vmWalk(ov).find((e) => e.tagName === 'INPUT' && e.attrs.type === 'number' && e.attrs.step === 'any');
const vbPay = (ov) => vmWalk(ov).find((e) => e.tagName === 'BUTTON' && /Принять оплату/.test(vmText(e)));
async function vbOpen() {
  document.body.children.length = 0;
  VB.openVisitBillModal(vbVisit(), () => {});
  await vmTick(80);
  const ov = vbOverlay();
  // Стенд: у <select> нет «выбранного по умолчанию» значения — способ ставим, как браузер.
  const method = ov && vmWalk(ov).find((e) => e.tagName === 'SELECT' && e.children.some((o) => o.attrs && o.attrs.value === 'cash'));
  if (method) method.value = 'cash';
  return ov;
}

test('RELEASE_SELECT_V1 (ревью): «Счёт и оплата» — часть денег: блок «Что можно оказать сейчас», уходит отмеченное, ключ и остаток окна', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    RPC.length = 0;
    const ov = await vbOpen();
    assert.ok(RPC.some((r) => r.name === 'invoice_release_lines' && r.body.invoice_id === inv.id), 'строки счёта спрошены у сервера');
    const block = vmWalk(ov).find((e) => e.attrs && 'data-release-select' in e.attrs);
    assert.ok(block, 'блок «Что можно оказать сейчас» есть в окне');
    assert.equal(block.style.display, 'none', 'суммы ещё нет — блока не видно');
    const amt = vbAmount(ov);
    amt.value = '500000'; amt.dispatchEvent({ type: 'input' });
    assert.equal(block.style.display, '', 'меньше остатка — блок виден');
    for (const id of [101, 102]) assert.equal(vmBox(ov, id).checked, false, 'по умолчанию ничего не отмечено');
    const cb = vmBox(ov, 101);
    cb.checked = true; cb.dispatchEvent({ type: 'change' });
    vmClick(vbPay(ov));
    await vmTick(80);
    const pay = RPC.find((r) => r.name === 'record_payment');
    assert.equal(pay.body.amount, 500000);
    assert.deepEqual(pay.body.release_line_ids, [101]);
    assert.equal(pay.body.expected_balance, 980000);
    assert.match(pay.body.idempotency_key, /^[A-Za-z0-9_-]{8,80}$/);
    const st = (id) => DB.prepare('SELECT status FROM visit_services WHERE id = ?').get(id).status;
    assert.deepEqual([st(101), st(102)], ['queued', 'added'], 'отпущена только отмеченная');
    assert.equal(DB.prepare('SELECT status FROM invoices WHERE id = ?').get(inv.id).status, 'partial');
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('RELEASE_SELECT_V1 (ревью): «Счёт и оплата» — сбой ответа: повтор с тем же ключом, платёж один; вся сумма — без списка', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  let lost = true;
  // Сервер провёл оплату, ответ потерялся (первый раз): окно повторяет ту же форму.
  FAIL_ON = (name, body) => {
    if (name !== 'record_payment' || !lost) return null;
    lost = false;
    getRpc('record_payment')(DB, body, USER);
    return { message: 'сеть оборвалась' };
  };
  try {
    RPC.length = 0;
    const ov = await vbOpen();
    const amt = vbAmount(ov);
    amt.value = '980000'; amt.dispatchEvent({ type: 'input' });
    const block = vmWalk(ov).find((e) => e.attrs && 'data-release-select' in e.attrs);
    assert.equal(block.style.display, 'none', 'вся сумма — блока нет');
    const btn = vbPay(ov);
    vmClick(btn);
    await vmTick(80);
    vmClick(btn);
    await vmTick(80);
    const pays = RPC.filter((r) => r.name === 'record_payment');
    assert.equal(pays.length, 2);
    assert.equal(pays[1].body.idempotency_key, pays[0].body.idempotency_key, 'повтор — тот же ключ');
    assert.ok(!('release_line_ids' in pays[0].body), 'полная оплата отпускает всё сама');
    assert.equal(DB.prepare('SELECT COUNT(*) n FROM payments WHERE invoice_id = ?').get(inv.id).n, 1, 'платёж один');
    assert.equal(DB.prepare('SELECT status FROM invoices WHERE id = ?').get(inv.id).status, 'paid');
  } finally {
    FAIL_ON = null;
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('RELEASE_SELECT_V1 (ревью): «Счёт и оплата» — счёт изменился, пока окно открыто: 409, денег нет, окно показывает новый остаток', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    RPC.length = 0; TOASTS.length = 0;
    const ov = await vbOpen();
    appendThird();
    const amt = vbAmount(ov);
    amt.value = '980000'; amt.dispatchEvent({ type: 'input' });
    vmClick(vbPay(ov));
    await vmTick(100);
    assert.equal(RPC.find((r) => r.name === 'record_payment').body.expected_balance, 980000);
    assert.equal(DB.prepare('SELECT COUNT(*) n FROM payments WHERE invoice_id = ?').get(inv.id).n, 0, 'денег не записано');
    assert.ok(TOASTS.some((t) => /Счёт изменился/.test(t)), TOASTS.join(' | '));
    assert.match(vmText(ov), /1 030 000/, 'окно перечитано — новый остаток');
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Ревью I1 — «Отменить счёт» окна визита (invoice-actions.js cancelInvoice)
// правил invoices и вставлял payments из браузера: «not allowed» у всех ролей.
// ═══════════════════════════════════════════════════════════════════════════
const IA = await import('../views/invoice-actions.js');

test('отмена неоплаченного счёта — void_invoice: услуги остаются в визите, причина в журнале', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    RPC.length = 0; DBWRITES.length = 0;
    const ok = await IA.cancelInvoice(inv, { reason: 'ошиблись услугой', refundAmount: 0, keepServices: true });
    assert.equal(ok, 'done', 'отмена не прошла: ' + JSON.stringify(RPC));
    assert.equal(DB.prepare('SELECT status FROM invoices WHERE id = ?').get(inv.id).status, 'void');
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM visit_services WHERE visit_id = 40 AND invoice_item_id IS NULL').get().c, 2,
      'галочка «Оставить услуги в визите» оставляет их для повторного выставления');
    assert.equal(DB.prepare("SELECT reason FROM invoice_audit_log WHERE invoice_id = ? AND action = 'void'").get(inv.id).reason, 'ошиблись услугой');
    assert.ok(!DBWRITES.some((t) => ['invoices', 'invoice_items', 'payments', 'visit_services'].includes(t)), 'клиентская запись: ' + DBWRITES.join(','));
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('отмена оплаченного счёта — refund_payment по платежам: частичный, потом полный', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101]), () => {});
  let inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    await VM.takePayment(vmState(), inv, 500000, 'partial', () => {}, 'cash');
    await VM.takePayment(vmState(), DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id), 400000, 'paid', () => {}, 'card');
    inv = DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    assert.equal(inv.status, 'paid');
    RPC.length = 0; DBWRITES.length = 0;

    // частичный возврат 600 000: 400 000 по последнему платежу (карта) + 200 000 по первому
    assert.equal(await IA.cancelInvoice(inv, { reason: 'жалоба', refundAmount: 600000 }), 'done');
    inv = DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    assert.equal(inv.paid_amount, 300000);
    // V3120_CLEANUP — окно отмены не просит «пациент заплатит заново»
    // (reopen_balance): частичный возврат по оплаченному счёту — скидка после
    // продажи, как у кассы по умолчанию. Счёт уменьшился до оплаченного и
    // остался «Оплачен», а не превратился в долг на возвращённую сумму.
    assert.equal(inv.status, 'paid');
    assert.equal(inv.total_amount, 300000);
    assert.ok(!RPC.some((r) => r.body && r.body.reopen_balance), 'окно отмены не открывает долг заново');
    const refunds = DB.prepare('SELECT amount, method FROM payments WHERE invoice_id = ? AND amount < 0 ORDER BY id').all(inv.id);
    assert.deepEqual(refunds.map((r) => [r.amount, r.method]), [[-400000, 'card'], [-200000, 'cash']], 'возврат обязан идти тем же способом, каким брали');
    assert.deepEqual(RPC.map((r) => r.name), ['refund_payment', 'refund_payment']);
    RPC.length = 0;

    // остаток — полный возврат
    assert.equal(await IA.cancelInvoice(inv, { reason: 'жалоба', refundAmount: 300000 }), 'done');
    inv = DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    assert.equal(inv.paid_amount, 0);
    // refund_payment сам оставил бы «не оплачен» — то есть снова долг; полный
    // возврат из окна отмены гасит счёт void_invoice.
    assert.equal(inv.status, 'void');
    assert.ok(!DBWRITES.some((t) => ['invoices', 'invoice_items', 'payments'].includes(t)), 'клиентская запись в деньги: ' + DBWRITES.join(','));
    assert.ok(DB.prepare("SELECT COUNT(*) c FROM invoice_audit_log WHERE invoice_id = ? AND action = 'refunded'").get(inv.id).c >= 1, 'возврат не попал в журнал счёта');
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('отмена чужими руками: сервер отказывает, окно говорит об этом и ничего не меняет', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  const ok = await IA.cancelInvoice(inv, { reason: 'x', refundAmount: 0 });   // регистратор: void_invoice — касса/админ
  assert.equal(ok, false);
  assert.equal(DB.prepare('SELECT status FROM invoices WHERE id = ?').get(inv.id).status, 'unpaid');
});

// ─── ревью I1 / I3 / M3 ────────────────────────────────────────────────────
async function paidTwice() {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  await VM.takePayment(vmState(), inv, 500000, 'partial', () => {}, 'cash');
  await VM.takePayment(vmState(), DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id), 400000, 'paid', () => {}, 'card');
  RPC.length = 0; DBWRITES.length = 0; TOASTS.length = 0;
  return DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
}

test('I1: второй возврат сорвался — «Возвращено X из Y, счёт не отменён», первый возврат в журнале, окно перечитывается', async () => {
  const inv = await paidTwice();
  try {
    let calls = 0;
    FAIL_ON = (name) => (name === 'refund_payment' && ++calls === 2 ? { message: 'диск занят' } : null);
    const res = await IA.cancelInvoice(inv, { reason: 'жалоба', refundAmount: 900000 });
    assert.equal(res, 'partial', 'окно обязано узнать, что деньги частично ушли, и перечитаться');
    const norm = (t) => t.replace(/\s/g, ' ');   // ru-RU делит разряды неразрывным пробелом
    assert.ok(TOASTS.some((t) => norm(t) === 'Возвращено 400 000 из 900 000, счёт не отменён.'), 'нет сообщения: ' + TOASTS.join(' | '));
    const row = DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    assert.equal(row.paid_amount, 500000);
    assert.notEqual(row.status, 'void', 'счёт с деньгами не отменяется');
    const log = DB.prepare("SELECT refund_amount FROM invoice_audit_log WHERE invoice_id = ? AND action = 'refunded'").all(inv.id);
    assert.deepEqual(log.map((r) => r.refund_amount), [400000], 'частичный возврат обязан попасть в журнал счёта');
    assert.ok(!RPC.some((r) => r.name === 'void_invoice'));
  } finally {
    FAIL_ON = null;
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('I1: окно открыто со старым снимком (оплачено меньше) — полный возврат всё равно гасит счёт', async () => {
  const inv = await paidTwice();
  try {
    const stale = { ...inv, paid_amount: 500000, status: 'partial' };   // окно открыли до второй оплаты
    const res = await IA.cancelInvoice(stale, { reason: 'жалоба', refundAmount: 900000 });
    assert.equal(res, 'done');
    const row = DB.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    assert.equal(row.paid_amount, 0);
    assert.equal(row.status, 'void', 'решение об отмене — по ответу последнего возврата, а не по снимку окна');
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('I3: без галочки «Оставить услуги в визите» неначатые услуги снимаются с визита, как у кассы', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101, 102]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    assert.equal(await IA.cancelInvoice(inv, { reason: 'ошибка', refundAmount: 0 }), 'done');
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM visit_services WHERE visit_id = 40').get().c, 0);
    assert.equal(RPC.filter((r) => r.name === 'void_invoice').pop().body.keep_services, false);
  } finally {
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
});

test('M3: деньги по счёту — касса и администратор; отказ сервера по роли — по-русски', async () => {
  assert.equal(IA.canMoveInvoiceMoney(['registrar']), false);
  assert.equal(IA.canMoveInvoiceMoney(['doctor', 'registrar']), false);
  assert.equal(IA.canMoveInvoiceMoney(['registrar', 'cashier']), true, 'дополнительная роль считается, как на сервере');
  assert.equal(IA.canMoveInvoiceMoney(['admin']), true);
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101]), () => {});
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  TOASTS.length = 0;
  await VM.takePayment(vmState(), inv, 100000, 'partial', () => {}, 'cash');   // регистратор
  assert.ok(TOASTS.includes('Деньги по счёту принимает, возвращает и списывает в долг только касса или администратор.'), TOASTS.join(' | '));
  assert.equal(DB.prepare('SELECT paid_amount FROM invoices WHERE id = ?').get(inv.id).paid_amount, 0);
  // список ролей сервера — тот же, что у экрана
  const fs = await import('node:fs');
  const billing = fs.readFileSync(new URL('../../../../server/services/rpc/billing.js', import.meta.url), 'utf8');
  const cashier = fs.readFileSync(new URL('../../../../server/services/rpc/cashier.js', import.meta.url), 'utf8');
  assert.match(billing, /const PAYMENT_ROLES = \['admin', 'cashier'\];/);
  assert.match(cashier, /const SHIFT_ROLES = \['admin', 'cashier'\];/);
  assert.deepEqual(IA.INVOICE_MONEY_ROLES, ['admin', 'cashier']);
});

test('M4: живые экраны не режут числовой id как строку', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = new URL('../', import.meta.url);
  const DEAD = new Set(['procurement.js', 'employee-editor.js']);   // недостижимы (см. client-rpc-coverage.test.js)
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== '__tests__') walk(p); continue; }
      if (!e.name.endsWith('.js') || e.name.includes('.test.') || DEAD.has(e.name)) continue;
      const src = fs.readFileSync(p, 'utf8');
      for (const m of src.matchAll(/\.id\.slice\(/g)) hits.push(e.name + ':' + src.slice(0, m.index).split('\n').length);
    }
  };
  const { fileURLToPath } = await import('node:url');
  walk(fileURLToPath(root));
  assert.deepEqual(hits, [], 'id офлайн — число: .slice() падает TypeError');
});

// ─── ревью I2 / M1 / M2 — смета == счёт ─────────────────────────────────────
const { pickerLinePrice, pickerOwnPrice, pickerTierNote } = await import('../views/service-picker-modal.js?v=ownrep4');   // OWN_PRICE_TIER_RATIO_V1 — pickerTierNote

test('I2 / OWN_PRICE_TIER_RATIO_V1: цена строки сметы — как у кассы (pricing.js lineUnitPrice): своя цена врача, на втором/повторном — со скидкой яруса', () => {
  const svc = { id: 21, price: 900000 };
  const doc = { id: 7, service_rates: [{ service_id: 21, price: 1100000, percentage: 30 }] };
  assert.equal(pickerLinePrice({ service: svc, doctor: null }), 900000, 'без врача — каталог');
  assert.equal(pickerLinePrice({ service: svc, doctor: doc }), 1100000, 'своя цена врача');
  assert.equal(pickerLinePrice({ service: svc, doctor: { id: 7 } }, [doc]), 1100000, 'врач без ставок в строке — ищется среди сотрудников по id');
  assert.equal(pickerLinePrice({ service: svc, doctor: { id: 8, service_rates: [{ service_id: 21, price: null }] } }), 900000, 'price null — у врача своей цены нет');
  assert.equal(pickerLinePrice({ service: svc, doctor: { id: 8, service_rates: [{ service_id: 21, price: 0 }] } }), 0, '0 — настоящая бесплатная цена');
  // OWN_PRICE_TIER_RATIO_V1 — владелец (30.09): своя цена получает ту же скидку
  // яруса, что каталог: повторный визит 450 000 из 900 000 (½) → ½ своей цены.
  const quoted = { service: { id: 21, price: 450000, __base_price: 900000 }, doctor: doc, tier: { tier: 'repeat', price: 450000 } };
  assert.equal(pickerLinePrice(quoted), 550000, 'повторный визит у врача со своей ценой — ½ своей, как у каталога');
  assert.equal(pickerOwnPrice(quoted), 1100000);
  assert.equal(pickerLinePrice({ ...quoted, doctor: { id: 8, service_rates: [{ service_id: 21, pct: 30 }] } }), 450000, 'без своей цены — цена визита по счёту');
  assert.equal(pickerOwnPrice({ ...quoted, doctor: { id: 8, service_rates: [{ service_id: 21, pct: 30 }] } }), null);
  assert.equal(pickerLinePrice({ ...quoted, doctor: null }), 450000, 'без врача — цена визита по счёту');
  // первичный визит по котировке — снова цена врача, а не каталог из котировки
  const primary = { service: { id: 21, price: 900000, __base_price: 900000 }, doctor: doc, tier: { tier: 'primary', price: 900000 } };
  assert.equal(pickerLinePrice(primary), 1100000);
  // консультация: цена уже врачебная (consultPriceFor), строка счёта — ad-hoc
  assert.equal(pickerLinePrice({ service: { id: 'c1', __consult: true, price: 120000 }, doctor: doc }), 120000);
});

// OWN_PRICE_TIER_RATIO_V1 — чип яруса в смете: ярус снова меняет цену и у врача
// со своей ценой, поэтому чип есть у всех; зачёркнута цена ПЕРВОГО визита —
// своя цена врача, если она есть, иначе каталог; рядом — цена со скидкой.
test('OWN_PRICE_TIER_RATIO_V1: чип яруса в смете — и у врача со своей ценой; зачёркнута его цена первого визита', () => {
  const own = { id: 7, service_rates: [{ service_id: 21, price: 300000, pct: 30 }] };
  const second = { service: { id: 21, price: 60000, __base_price: 200000 }, tier: { tier: 'secondary', price: 60000, base_price: 200000, days_since: 3 } };
  assert.deepEqual(pickerTierNote({ ...second, doctor: own }), { tier: 'secondary', firstPrice: 300000, price: 90000, struck: 300000 });
  assert.deepEqual(pickerTierNote({ ...second, doctor: { id: 8, service_rates: [{ service_id: 21, pct: 30 }] } }), { tier: 'secondary', firstPrice: 200000, price: 60000, struck: 200000 });
  assert.deepEqual(pickerTierNote({ ...second, doctor: null }), { tier: 'secondary', firstPrice: 200000, price: 60000, struck: 200000 });
  assert.equal(pickerTierNote({ service: { id: 21, price: 200000 }, doctor: own, tier: { tier: 'primary', price: 200000 } }), null, 'первичный — чипа нет');
  assert.equal(pickerTierNote({ service: { id: 21, price: 200000 }, doctor: own }), null, 'котировки нет — чипа нет');
  // Рельс сметы рисует чип этой функцией, а не прежним «скрыть при своей цене»;
  // зачёркнутая цена — только поле struck.
  return import('node:fs').then((fs) => {
    const src = fs.readFileSync(new URL('../views/service-picker-modal.js', import.meta.url), 'utf8');
    assert.ok(!/itemTierShown/.test(src), 'рельс снова прячет чип у врача со своей ценой');
    assert.match(src, /const note = itemTierNote\(a\)/);
    assert.match(src, /note && note\.struck != null \? h\('s'/, 'рельс зачёркивает не по полю struck');
  });
});

// Ревью a386a07 — зачёркнутая цена — это скидка, и её не должно быть, где скидки
// нет: цена со скидкой равна цене первого визита (своя 0; каталог первого визита
// 0 — своя цена без доли; ярус по цене первого визита) или ярус дороже первого
// визита («~~200 000~~ 300 000» читалось бы как скидка). Чип яруса остаётся.
test('OWN_PRICE_TIER_RATIO_V1 (ревью): чип яруса без зачёркнутой цены, когда скидки нет — равная цена или ярус дороже', () => {
  const sec = (svc, tier) => ({ service: svc, tier: { tier: 'secondary', ...tier } });
  const withOwn = (price) => ({ id: 7, service_rates: [{ service_id: 21, price, pct: 30 }] });
  const plainDoc = { id: 8, service_rates: [{ service_id: 21, pct: 30 }] };
  // своя 0 → ~~0~~ 0 — нет
  assert.deepEqual(pickerTierNote({ ...sec({ id: 21, price: 60000, __base_price: 200000 }, { price: 60000, base_price: 200000 }), doctor: withOwn(0) }),
    { tier: 'secondary', firstPrice: 0, price: 0, struck: null });
  // каталог первого визита 0, своя 300 000 → ~~300 000~~ 300 000 — нет
  assert.deepEqual(pickerTierNote({ ...sec({ id: 21, price: 50000, __base_price: 0 }, { price: 50000, base_price: 0 }), doctor: withOwn(300000) }),
    { tier: 'secondary', firstPrice: 300000, price: 300000, struck: null });
  // ярус по цене первого визита → равные цены — нет (и у врача без своей цены)
  assert.deepEqual(pickerTierNote({ ...sec({ id: 21, price: 200000, __base_price: 200000 }, { price: 200000, base_price: 200000 }), doctor: withOwn(300000) }),
    { tier: 'secondary', firstPrice: 300000, price: 300000, struck: null });
  assert.deepEqual(pickerTierNote({ ...sec({ id: 21, price: 200000, __base_price: 200000 }, { price: 200000, base_price: 200000 }), doctor: plainDoc }),
    { tier: 'secondary', firstPrice: 200000, price: 200000, struck: null });
  // ярус дороже первого визита → не скидка — нет (и у врача без своей цены: было и прежде)
  assert.deepEqual(pickerTierNote({ ...sec({ id: 21, price: 150000, __base_price: 100000 }, { price: 150000, base_price: 100000 }), doctor: withOwn(200000) }),
    { tier: 'secondary', firstPrice: 200000, price: 300000, struck: null });
  assert.deepEqual(pickerTierNote({ ...sec({ id: 21, price: 150000, __base_price: 100000 }, { price: 150000, base_price: 100000 }), doctor: plainDoc }),
    { tier: 'secondary', firstPrice: 100000, price: 150000, struck: null });
  // настоящая скидка — зачёркнута: своя 250 000 при 300 000 / 100 000 → ~~250 000~~ 83 333
  assert.deepEqual(pickerTierNote({ ...sec({ id: 21, price: 100000, __base_price: 300000 }, { price: 100000, base_price: 300000 }), doctor: withOwn(250000) }),
    { tier: 'secondary', firstPrice: 250000, price: 83333, struck: 250000 });
});

test('I2: своя цена врача — смета и счёт сходятся (было: назвали 900 000, выставили 1 100 000)', async () => {
  seed();
  DB.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, service_rates) VALUES (7,'doc','x','Петров','doctor',1,?)")
    .run(JSON.stringify([{ service_id: 21, price: 1100000, percentage: 30 }]));
  DB.prepare('UPDATE visit_services SET doctor_id = 7 WHERE id = 101').run();
  DB.prepare('UPDATE visit_services SET package_id = NULL, package_full = NULL, package_price = NULL WHERE id = 102').run();   // SERVICES_PACKAGES_V1 — пакет снят вместе с ценой
  const docRow = { id: 7, service_rates: [{ service_id: 21, price: 1100000, percentage: 30 }] };
  const items = [
    { service: { id: 21, price: 900000 }, doctor: docRow },
    { service: { id: 22, price: 100000 }, doctor: null },
  ];
  const lines = items.map((a, i) => ({ visit_service_id: 101 + i, service_id: a.service.id, price: pickerLinePrice(a), packaged: false }));
  const out = await invoicePickerLines({ visitId: 40, lines, pct: 10, promo: null });
  assert.equal(out.error, null);
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  assert.equal(inv.subtotal, 1200000);
  assert.equal(inv.total_amount, out.payable, 'смета ' + out.payable + ' ≠ счёт ' + inv.total_amount);
});

// OWN_PRICE_TIER_RATIO_V1 — пример владельца. Услуга 21: первый визит 200 000,
// второй в окне дней — 60 000, повторный — бесплатно. Пациент был 3 дня назад:
// для сервера это второй визит. У врача 7 своя цена 300 000 — второй визит 90 000
// (30 % своей); у врача 8 своей нет — 60 000, как прежде.
function repeatPatient() {
  seed();
  DB.prepare('UPDATE services SET price = 200000, price_secondary = 60000, secondary_days_from = 1, secondary_days_to = 10, price_repeat = 0, requires_doctor = 1 WHERE id = 21').run();
  DB.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, service_rates) VALUES (7,'doc','x','Петров','doctor',1,?)")
    .run(JSON.stringify([{ service_id: 21, price: 300000, pct: 30 }]));
  DB.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, service_rates) VALUES (8,'doc2','x','Сидоров','doctor',1,?)")
    .run(JSON.stringify([{ service_id: 21, pct: 30 }]));
  const past = new Date(Date.now() - 3 * 86400000).toISOString();
  const pv = DB.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (3, ?, 'arrived')").run(past).lastInsertRowid;
  markBilled(DB, Number(DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier) VALUES (?, 21, 8, 1, 200000, 200000, 'completed', 'primary')").run(pv).lastInsertRowid));
  DB.prepare('UPDATE visit_services SET package_id = NULL, package_full = NULL, package_price = NULL WHERE id = 102').run();   // SERVICES_PACKAGES_V1
}
const OWN_DOC = { id: 7, service_rates: [{ service_id: 21, price: 300000, pct: 30 }] };

test('OWN_PRICE_TIER_RATIO_V1: Калькулятор — второй визит у врача со своей ценой 300 000: смета = котировка с врачом = счёт = 90 000', async () => {
  repeatPatient();
  // visit_id — строки сметы уже лежат в визите 40 (стенд), а при записи из
  // Калькулятора их ещё нет: сам визит из «прошлых» исключается.
  const q = getRpc('service_price_quote')(DB, { patient_id: 3, service_ids: [21], visit_id: 40 }, USER).quotes[21];
  assert.deepEqual([q.tier, q.price], ['secondary', 60000], 'Калькулятор спрашивает котировку без врача — цена яруса');
  const a = { service: { id: 21, price: q.price, __base_price: 200000 }, doctor: OWN_DOC, tier: { tier: q.tier, price: q.price, base_price: q.base_price } };
  assert.equal(pickerLinePrice(a), 90000, 'смета: 30 % своей цены');
  const withDoctor = getRpc('service_price_quote')(DB, { patient_id: 3, service_ids: [21], visit_id: 40, doctor_id: 7 }, USER).quotes[21];
  assert.equal(withDoctor.price, pickerLinePrice(a), 'смета ≠ котировка сервера с врачом');
  DB.prepare("UPDATE visit_services SET doctor_id = 7, price_tier = 'secondary', unit_price = ? WHERE id = 101").run(pickerLinePrice(a));
  const lines = [a, { service: { id: 22, price: 100000 }, doctor: null }]
    .map((x, i) => ({ visit_service_id: 101 + i, service_id: x.service.id, price: pickerLinePrice(x), packaged: false }));
  const out = await invoicePickerLines({ visitId: 40, lines, pct: 0, promo: null });
  assert.equal(out.error, null);
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  assert.equal(inv.subtotal, 190000, 'счёт: 90 000 врача + анализ 100 000');
  assert.equal(inv.total_amount, out.payable, 'смета ' + out.payable + ' ≠ счёт ' + inv.total_amount);
  assert.equal(DB.prepare('SELECT price_tier FROM visit_services WHERE id = 101').get().price_tier, 'secondary', 'ярус строки пишется по-прежнему');
});

test('OWN_PRICE_TIER_RATIO_V1: Калькулятор — второй визит у врача БЕЗ своей цены: цена яруса, как прежде', async () => {
  repeatPatient();
  const a = { service: { id: 21, price: 60000, __base_price: 200000 }, doctor: { id: 8, service_rates: [{ service_id: 21, pct: 30 }] }, tier: { tier: 'secondary', price: 60000 } };
  assert.equal(pickerLinePrice(a), 60000);
  DB.prepare("UPDATE visit_services SET doctor_id = 8, price_tier = 'secondary' WHERE id = 101").run();
  const out = await invoicePickerLines({ visitId: 40, lines: [{ visit_service_id: 101, service_id: 21, price: pickerLinePrice(a), packaged: false }], pct: 0, promo: null });
  assert.equal(out.error, null);
  assert.equal(DB.prepare('SELECT total_amount FROM invoices WHERE visit_id = 40').get().total_amount, 60000);
});

test('OWN_PRICE_TIER_RATIO_V1: окно визита — строка из Калькулятора ложится с ценой сметы (90 000), а не с ценой яруса', async () => {
  repeatPatient();
  DB.prepare('DELETE FROM visit_services WHERE visit_id = 40').run();
  const state = { visit: DB.prepare('SELECT * FROM visits WHERE id = 40').get(), patient: { id: 3 }, services: [] };
  const a = { service: { id: 21, name: 'МРТ', price: 60000, __base_price: 200000 }, doctor: OWN_DOC, tier: { tier: 'secondary', price: 60000 } };
  await VM.addServiceFromPicker(state, { service: a.service, doctor: OWN_DOC, price_tier: 'secondary', unit_price: pickerLinePrice(a) }, () => {});
  const row = DB.prepare('SELECT unit_price, total, price_tier, doctor_id FROM visit_services WHERE visit_id = 40').get();
  assert.deepEqual({ ...row }, { unit_price: 90000, total: 90000, price_tier: 'secondary', doctor_id: 7 });
  // Калькулятор отдаёт окну цену своей сметы.
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../views/service-picker-modal.js', import.meta.url), 'utf8');
  assert.match(src, /onPick\(\{[^}]*unit_price: itemPrice\(a\)/, 'Калькулятор не отдаёт окну визита цену строки сметы');
});

test('OWN_PRICE_TIER_RATIO_V1: окно счёта «Добавить» — котировка с врачом строки: 90 000 у врача со своей ценой; без своей — 60 000', async () => {
  repeatPatient();
  const VB = await import('../views/visit-bill.js');
  DB.prepare('UPDATE visits SET doctor_id = 7 WHERE id = 40').run();
  const own = await VB.billLineFor(DB.prepare('SELECT * FROM visits WHERE id = 40').get(), { id: 21, price: 200000, requires_doctor: 1 }, 1);
  assert.deepEqual([own.doctor_id, own.unit_price, own.price_tier], [7, 90000, 'secondary']);
  DB.prepare('UPDATE visits SET doctor_id = 8 WHERE id = 40').run();
  const plain = await VB.billLineFor(DB.prepare('SELECT * FROM visits WHERE id = 40').get(), { id: 21, price: 200000, requires_doctor: 1 }, 1);
  assert.deepEqual([plain.doctor_id, plain.unit_price, plain.price_tier], [8, 60000, 'secondary']);
});

// OWN_PRICE_REPEAT_V1 (ревью 1) — «Добавить» кабинета врача (service-workspace.js
// addOwnService) — поведением, а не только по исходнику: строка ложится в приём
// с врачом приёма, ценой котировки с этим врачом и ярусом «второй визит».
// OWN_PRICE_TIER_RATIO_V1 — цена второго визита у врача со своей ценой — 90 000.
test('OWN_PRICE_TIER_RATIO_V1: кабинет врача «Добавить» — второй визит у врача приёма со своей ценой: 90 000; без своей — 60 000', async () => {
  const WS = await import('../views/service-workspace.js');
  // Список кабинета живёт на модуле (wsState) и ловит дубликат услуги, поэтому
  // у второго врача — своя услуга 23 с теми же ценами и тем же прошлым визитом.
  for (const [doctorId, sid, want] of [[7, 21, 90000], [8, 23, 60000]]) {
    repeatPatient();
    DB.prepare('DELETE FROM visit_services WHERE id = 101').run();   // приём 40 — без МРТ
    if (sid === 23) {
      DB.prepare("INSERT INTO services (id, name, price, price_secondary, secondary_days_from, secondary_days_to, price_repeat, requires_doctor) VALUES (23, 'МРТ повторно', 200000, 60000, 1, 10, 0, 1)").run();
      DB.prepare('UPDATE users SET service_rates = ? WHERE id = 8').run(JSON.stringify([{ service_id: 23, pct: 30 }]));
      const pv = DB.prepare("SELECT visit_id FROM visit_services WHERE service_id = 21 AND status = 'completed'").get().visit_id;
      markBilled(DB, Number(DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier) VALUES (?, 23, 8, 1, 200000, 200000, 'completed', 'primary')").run(pv).lastInsertRowid));
    }
    const ctx = { visitId: 40, visitServiceId: 102, patient: { id: 3, __service: { doctorId } }, container: null };
    await WS.addOwnService(ctx, { id: sid, name: 'МРТ', price: 200000, requires_doctor: 1 }, null);
    const row = DB.prepare('SELECT doctor_id, unit_price, total, price_tier FROM visit_services WHERE visit_id = 40 AND service_id = ?').get(sid);
    assert.ok(row, 'строка не легла в приём');
    assert.deepEqual({ ...row }, { doctor_id: doctorId, unit_price: want, total: want, price_tier: 'secondary' }, 'врач ' + doctorId);
    const q = RPC.filter((r) => r.name === 'service_price_quote').pop();
    assert.equal(q && q.body.doctor_id, doctorId, 'котировка без врача строки');
  }
});

// SERVICES_PACKAGES_V1 — решение владельца 1: цена пакета окончательная, скидка
// группы на строку пакета не ложится (прежде — бо́льшая из пакета и группы).
test('M1: скидка группы пациента — пол в смете, как в счёте; строка пакета — только своя скидка (решение 1)', async () => {
  seed({ categoryPct: 15 });
  const d = pickerDiscount(LINES, { pct: 5, promo: null, categoryPct: 15 });
  assert.equal(d.packageOff, 20000, 'строка пакета: цена в пакете');
  assert.equal(d.categoryOff, 135000 - 45000, 'группа поднимает скидку остальных строк с 45 000 до 135 000');
  const out = await invoicePickerLines({ visitId: 40, lines: LINES, pct: 5, promo: null, categoryPct: 15 });
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  assert.equal(inv.total_amount, out.payable, 'смета ' + out.payable + ' ≠ счёт ' + inv.total_amount);
  assert.equal(out.payable, 845000);
  // группа выше пакета: пакет 20 %, группа 30 % → строка пакета всё равно по цене пакета
  const hi = pickerDiscount(LINES, { pct: 0, promo: null, categoryPct: 30 });
  assert.equal(hi.packageOff, 20000);
  seed({ categoryPct: 30 });
  const out2 = await invoicePickerLines({ visitId: 40, lines: LINES, pct: 0, promo: null, categoryPct: 30 });
  assert.equal(DB.prepare('SELECT total_amount FROM invoices WHERE visit_id = 40').get().total_amount, out2.payable);
});

test('M2: срок пакета в смете и при записи строки проверяется по одному дню — дню визита', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../views/service-picker-modal.js', import.meta.url), 'utf8');
  assert.match(src, /function cartVisitDateIso\(\)/);
  assert.match(src, /const visitDate = cartVisitDateIso\(\);/, 'запись визита берёт день из той же функции');
  assert.match(src, /function previewBillLines\(\) \{[^]*?const day = localDayOf\(cartVisitDateIso\(\)\)/, 'смета — тоже');
  assert.ok(!/localDayOf\(a\.startISO \|\| scheduledISO\) \|\| offerDay\(\)/.test(src), 'остался собственный день строки');
});

// ─── LIVE_AUDIT_FIX_V1 — покрытие плательщиком решает сервер ────────────────
// Калькулятор писал на строку `payer_covered: true` — колонки нет, запись
// молча выбрасывалась, и «Сформировать счёт» окна визита выставлял услугу,
// которую покрывает страховая, ПАЦИЕНТУ. Теперь строка плательщика уходит в
// счёт контрагента (payer_id) и в счёт пациента не попадает никаким путём.
const { invoicePayerLines } = await import('../views/service-picker-modal.js?v=ownrep4');

async function vmStateFromDb() {
  const st = vmState();
  st.services = DB.prepare('SELECT * FROM visit_services WHERE visit_id = 40 ORDER BY id').all()
    .map((r) => ({ ...r, __service_name: String(r.service_id) }));
  return st;
}

test('LIVE_AUDIT_FIX_V1: строка страховой — в счёт контрагента; «Сформировать счёт» не выставляет её пациенту', async () => {
  seed();
  DB.prepare("INSERT INTO payers (id, name, kind) VALUES (7, 'Страховая', 'insurance')").run();
  const pay = await invoicePayerLines({ visitId: 40, ids: [101], payerId: 7 });
  assert.equal(pay.error, null, 'сервер отказал: ' + (pay.error && pay.error.message));
  const payerInv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40 AND payer_id = 7').get();
  assert.ok(payerInv, 'счёт контрагента не создан');
  assert.equal(payerInv.discount_amount, 0, 'скидки пациента к контрагенту не относятся');
  assert.ok(!DBWRITES.includes('visit_services'), 'покрытие не пишется браузером в строку визита');

  // окно визита, свежий снимок: регистратор отмечает ВСЁ и жмёт «Сформировать счёт»
  await VM.generateInvoiceFromSelection(await vmStateFromDb(), new Set([101, 102]), () => {});
  const patientInv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40 AND payer_id IS NULL').get();
  assert.ok(patientInv, 'счёт пациента на непокрытую строку не создан');
  const billed = DB.prepare('SELECT service_id FROM invoice_items WHERE invoice_id = ?').all(patientInv.id).map((r) => r.service_id);
  assert.deepEqual(billed, [22], 'застрахованная услуга (МРТ) попала в счёт пациента');

  // и окно, открытое ДО выставления контрагенту (устаревший снимок): сервер отказывает
  seed();
  DB.prepare("INSERT INTO payers (id, name, kind) VALUES (7, 'Страховая', 'insurance')").run();
  const stale = vmState();
  await invoicePayerLines({ visitId: 40, ids: [101], payerId: 7 });
  await VM.generateInvoiceFromSelection(stale, new Set([101, 102]), () => {});
  const leaked = DB.prepare(`SELECT COUNT(*) c FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
                             WHERE i.visit_id = 40 AND i.payer_id IS NULL AND ii.service_id = 21`).get().c;
  assert.equal(leaked, 0, 'устаревшее окно выставило пациенту застрахованную услугу');
});

test('LIVE_AUDIT_FIX_V1: калькулятор больше не пишет payer_covered', async () => {
  const fs = await import('node:fs');
  for (const f of ['../views/service-picker-modal.js', '../views/visit-modal.js']) {
    const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/payer_covered\s*:/.test(src) && !/r\.payer_covered/.test(src), f + ' всё ещё опирается на несуществующую колонку payer_covered');
  }
  const src = fs.readFileSync(new URL('../views/service-picker-modal.js', import.meta.url), 'utf8');
  assert.match(src, /await invoicePayerLines\(\{ visitId: visit\.id, ids, payerId: pm\.payerId, policyId: chosenProgram\(\) \? chosenProgram\(\)\.id : null \}\)/);
});

// ─── LIVE_AUDIT_FIX_V1 — вкладка «Детали» окна визита ───────────────────────
// Источник направления, «Coverage type» и «Discount (%)» молча выбрасывались
// (колонки не пишутся / их нет), а окно говорило «Visit saved».
function detailsCard(values) {
  const inputs = Object.entries(values).map(([name, value]) => ({
    type: 'text', value: value == null ? '' : String(value), checked: false,
    getAttribute: (k) => (k === 'name' ? name : null),
  }));
  const form = { querySelectorAll: (sel) => (sel.startsWith('.segmented') ? [] : inputs) };
  return { querySelector: (sel) => (sel === '.vd-form' ? form : null) };
}

test('LIVE_AUDIT_FIX_V1: «Детали» — источник направления сохраняется сервером, комментарий — строкой визита, тост честный', async () => {
  seed();
  DB.prepare("INSERT INTO referral_sources (id, name) VALUES (5, 'Доктор Каримов')").run();
  const state = { visit: DB.prepare('SELECT * FROM visits WHERE id = 40').get(), patient: { id: 3 } };
  window.easymed = { state: { user: { id: 1, role: 'registrar', extra_roles: [] } } };
  TOASTS.length = 0;
  try {
    const ok = await VM.saveDetails(detailsCard({ referral_source_id: 5, notes: 'после обеда', coverage_type: 'insurance' }), state);
    assert.equal(ok, true);
    const v = DB.prepare('SELECT referral_source_id, notes FROM visits WHERE id = 40').get();
    assert.equal(v.referral_source_id, 5, 'источник направления не сохранён');
    assert.equal(v.notes, 'после обеда');
    assert.ok(RPC.some((r) => r.name === 'visit_set_referral_source'));
    assert.ok(TOASTS.includes('Визит сохранён.'), TOASTS.join(' | '));

    // врач: источник ему не правится — не шлётся вовсе, остальное сохраняется
    USER = { id: 2, role: 'doctor', extra_roles: [] };
    window.easymed.state.user = { id: 2, role: 'doctor', extra_roles: [] };
    RPC.length = 0; TOASTS.length = 0;
    const st2 = { visit: DB.prepare('SELECT * FROM visits WHERE id = 40').get(), patient: { id: 3 } };
    assert.equal(await VM.saveDetails(detailsCard({ referral_source_id: '', notes: 'осмотр' }), st2), true);
    const v2 = DB.prepare('SELECT referral_source_id, notes FROM visits WHERE id = 40').get();
    assert.equal(v2.referral_source_id, 5, 'врач снял источник направления мимо правила');
    assert.equal(v2.notes, 'осмотр');
    assert.ok(!RPC.some((r) => r.name === 'visit_set_referral_source'));

    // сервер отказал — окно говорит об этом, а не «сохранено»
    USER = { id: 1, role: 'registrar', extra_roles: [] };
    window.easymed.state.user = { id: 1, role: 'registrar', extra_roles: [] };
    TOASTS.length = 0;
    const st3 = { visit: DB.prepare('SELECT * FROM visits WHERE id = 40').get(), patient: { id: 3 } };
    assert.equal(await VM.saveDetails(detailsCard({ referral_source_id: 999 }), st3), false);
    assert.ok(TOASTS.some((t) => t.startsWith('Источник направления не сохранён')), TOASTS.join(' | '));
    assert.ok(!TOASTS.includes('Визит сохранён.'));
  } finally {
    delete window.easymed;
    USER = { id: 1, role: 'registrar', extra_roles: [] };
  }
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../views/visit-modal.js', import.meta.url), 'utf8');
  assert.ok(!/name: 'discount_percentage'|'coverage_type', \[/.test(src), 'поля без колонок вернулись в форму');
});

// ─── LIVE_AUDIT_FIX_V1 — окно счёта визита (visit-bill.js) ─────────────────
test('LIVE_AUDIT_FIX_V1: окно счёта — строка «Add» с ценой котировки и врачом только у врачебной услуги; кнопки по ролям сервера', async () => {
  seed();
  DB.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor) VALUES (7,'doc','x','Петров','doctor',1)").run();
  DB.prepare('UPDATE visits SET doctor_id = 7 WHERE id = 40').run();
  DB.prepare('UPDATE services SET requires_doctor = 1 WHERE id = 21').run();
  const VB = await import('../views/visit-bill.js');
  const visit = DB.prepare('SELECT * FROM visits WHERE id = 40').get();
  const cons = await VB.billLineFor(visit, { id: 21, price: 900000, requires_doctor: 1 }, 1);
  assert.equal(cons.doctor_id, 7, 'врачебная услуга без врача визита');
  assert.equal(cons.unit_price, 900000);
  assert.ok(['primary', 'secondary', 'repeat'].includes(cons.price_tier), 'уровень цены не записан: ' + cons.price_tier);
  const lab = await VB.billLineFor(visit, { id: 22, price: 100000, requires_doctor: 0 }, 2);
  assert.equal(lab.doctor_id, null, 'анализ получил исполнителем врача визита');
  assert.equal(lab.total, 200000);
  // строка проходит реестр как есть
  compile({ table: 'visit_services', op: 'insert', values: lab }, { id: 1, role: 'registrar', extra_roles: [] });
  // роли кнопок — зеркала сервера
  const { REGISTRY } = await import('../../../../server/db/schema-registry.js');
  assert.deepEqual([...VB.BILL_ADD_ROLES].sort(), [...REGISTRY.visit_services.write.insert.roles].sort());
  const fs = await import('node:fs');
  const inv = fs.readFileSync(new URL('../../../../server/services/rpc/inventory.js', import.meta.url), 'utf8');
  assert.ok(inv.includes("const VOID_ROLES = [" + VB.BILL_VOID_ROLES.map((r) => "'" + r + "'").join(', ') + "];"), 'VOID_ROLES разошлись с сервером');
  assert.ok(inv.includes("const DISPENSE_ROLES = [" + VB.BILL_DISPENSE_ROLES.map((r) => "'" + r + "'").join(', ') + "];"), 'DISPENSE_ROLES разошлись с сервером');
  const lines = fs.readFileSync(new URL('../../../../server/services/rpc/visit-lines.js', import.meta.url), 'utf8');
  assert.ok(lines.includes("const ROLES = [" + VB.BILL_REMOVE_ROLES.map((r) => "'" + r + "'").join(', ') + "];"), 'ROLES разошлись с сервером');
  const src = fs.readFileSync(new URL('../views/visit-bill.js', import.meta.url), 'utf8');
  assert.ok(!/from\('visit_services'\)\.delete\(\)/.test(src), 'снятие строки снова мимо сервера');
  assert.match(src, /r\.unit_price != null \? r\.unit_price/, 'окно снова показывает цену каталога вместо цены строки');
});

// ─── LIVE_AUDIT_FIX_V1 (A4) — окно визита: консультация из каталога ─────────
test('LIVE_AUDIT_FIX_V1: окно визита — консультация ложится consultation_type_id, отказ бросается (каталог не скажет «добавлено»)', async () => {
  seed();
  DB.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor) VALUES (7,'doc','x','Петров','doctor',1)").run();
  DB.prepare("INSERT INTO consultation_types (id, name, price) VALUES (4, 'Первичный приём', 120000)").run();
  DB.prepare('DELETE FROM visit_services').run();
  const state = { visit: DB.prepare('SELECT * FROM visits WHERE id = 40').get(), patient: { id: 3 }, services: [] };
  const consult = { id: 'c|7|4', name: 'Первичный приём', price: 120000, __consult: true, consultation_type_id: 4, __consultDoctorId: 7 };
  await VM.addServiceFromPicker(state, { service: consult, doctor: null }, () => {});
  const row = DB.prepare('SELECT service_id, consultation_type_id, doctor_id FROM visit_services WHERE visit_id = 40').get();
  assert.deepEqual({ ...row }, { service_id: null, consultation_type_id: 4, doctor_id: 7 });
  // отказ — исключением: окно визита, закрытое для записи строк, не «добавляет» молча
  state.services = DB.prepare('SELECT * FROM visit_services WHERE visit_id = 40').all();
  // DUP_STOP_V1 (ревью M3) — повтор решает правило сервера (visit_dup_check) и называет его своими словами
  await assert.rejects(() => VM.addServiceFromPicker(state, { service: consult, doctor: null }, () => {}), /уже назначена в этом визите: «Первичный приём»/);
  USER = { id: 1, role: 'cashier', extra_roles: [] };
  try {
    await assert.rejects(() => VM.addServiceFromPicker({ ...state, services: [] }, { service: { id: 21, name: 'МРТ', price: 900000 }, doctor: null }, () => {}));
  } finally { USER = { id: 1, role: 'registrar', extra_roles: [] }; }
  // каскад каталога ловит отказ, а итог называет причину
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../views/service-picker-modal.js', import.meta.url), 'utf8');
  assert.match(src, /const pickSafely = \(payload\) =>/);
  assert.ok(!/if \(!calculator\) onPick\(payload\)/.test(src), 'каскад снова зовёт onPick без перехвата отказа');
  assert.match(src, /if \(!firstErr\) firstErr =/);
});

test('LIVE_AUDIT_FIX_V1: «Детали» — касса, лаборатория, медсестра не сохраняют визит (кнопки нет, сервер не спрашивается)', async () => {
  const { REGISTRY } = await import('../../../../server/db/schema-registry.js');
  assert.deepEqual([...VM.VISIT_DETAILS_ROLES].sort(), [...REGISTRY.visits.write.update.roles].sort());
  seed();
  try {
    for (const role of ['cashier', 'lab', 'nurse']) {
      window.easymed = { state: { user: { id: 1, role, extra_roles: [] } } };
      assert.equal(VM.canSaveVisitDetails(), false, role + ': кнопка сохранения показана');
      RPC.length = 0; DBWRITES.length = 0; TOASTS.length = 0;
      const st = { visit: DB.prepare('SELECT * FROM visits WHERE id = 40').get(), patient: { id: 3 } };
      assert.equal(await VM.saveDetails(detailsCard({ notes: 'x' }), st), false);
      assert.equal(DBWRITES.length + RPC.length, 0, role + ': запрос ушёл на сервер');
      assert.ok(TOASTS.some((t) => t.startsWith('Визит меняют')), TOASTS.join(' | '));
    }
    for (const role of ['registrar', 'doctor', 'admin']) {
      window.easymed = { state: { user: { id: 1, role, extra_roles: [] } } };
      assert.equal(VM.canSaveVisitDetails(), true, role);
    }
  } finally { delete window.easymed; }
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../views/visit-modal.js', import.meta.url), 'utf8');
  assert.match(src, /const saveBtn = canSaveVisitDetails\(\) \? h\('button'/);
});

// FINAL_MONEY_FIX_V1 (I1) — ВОЗВРАЩЁННАЯ УСЛУГА НЕ ВЫСТАВЛЯЕТСЯ СНОВА ПО УМОЛЧАНИЮ.
// За МРТ пациенту вернули деньги (отметка возврата — как её пишет касса);
// работа осталась в визите невыставленной. Окно визита не отмечает её для
// счёта само, «Сформировать счёт» по умолчанию берёт только анализ, а
// выставить МРТ заново можно лишь отметив строку вручную.
test('FINAL_MONEY_FIX_V1 I1: окно визита не отмечает возвращённую строку; вручную — rebill_refunded', async () => {
  seed();
  DB.prepare("INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 101, 999)").run();
  const st = await vmStateFromDb();
  await VM.loadRefundedFlags(st);
  assert.ok(RPC.some((r) => r.name === 'visit_refunded_lines'));
  assert.equal(st.services.find((r) => r.id === 101).__refunded, true);
  assert.equal(st.services.find((r) => r.id === 102).__refunded, false);
  assert.deepEqual([...VM.defaultInvoiceSelection(st.services)], [102], 'возвращённая МРТ отмечена для счёта по умолчанию');

  await VM.generateInvoiceFromSelection(st, VM.defaultInvoiceSelection(st.services), () => {});
  const first = DB.prepare('SELECT service_id FROM invoice_items').all().map((r) => r.service_id);
  assert.deepEqual(first, [22], 'в счёт по умолчанию попала возвращённая услуга');

  // Окно без пометки (старый снимок) — сервер отказывает, второго счёта нет.
  const stale = await vmStateFromDb();
  TOASTS.length = 0;
  await VM.generateInvoiceFromSelection(stale, new Set([101]), () => {});
  assert.equal(DB.prepare("SELECT COUNT(*) c FROM invoice_items WHERE service_id = 21").get().c, 0);
  assert.ok(TOASTS.some((t) => /вернули деньги/.test(t)), 'отказ сервера не показан: ' + TOASTS.join(' | '));

  // Регистратор отметил МРТ вручную — окно просит выставить заново явно.
  const again = await vmStateFromDb();
  await VM.loadRefundedFlags(again);
  await VM.generateInvoiceFromSelection(again, new Set([101]), () => {});
  const call = RPC.filter((r) => r.name === 'create_invoice_for_visit').pop();
  assert.equal(call.body.rebill_refunded, true);
  assert.equal(DB.prepare("SELECT COUNT(*) c FROM invoice_items WHERE service_id = 21").get().c, 1);
});

// SERVICES_PACKAGES_V1 (сборщик А, ревью задачи 9) — смета = счёт и тогда, когда
// день визита ушёл за срок пакета: запись строку без пакета ставит (сервер бы
// отказал), значит и смета считает её обычной строкой — по ярусу и своей цене
// врача, как выставит касса, а не по цене пакета без скидки.
test('строка пакета в смете: в срок пакета — цена без скидки из раскладки; вне дня визита — обычная цена, как у кассы', async () => {
  const pkg = { id: 9, is_package: 1, full: 200000, price: 160000, valid_from: '2026-09-01', valid_until: '2026-09-30' };
  const a = { service: { id: 21, price: 60000, __base_price: 200000 }, doctor: null, tier: { tier: 'secondary', price: 60000 }, package: pkg };
  assert.equal(pickerLinePrice(a), 200000, 'день не назван — цена пакета без скидки');
  assert.equal(pickerLinePrice(a, [], { day: '2026-09-30' }), 200000, 'в срок пакета: ярус цену пакета не меняет');
  assert.equal(pickerLinePrice(a, [], { day: '2026-10-01' }), 60000, 'вне срока пакет на строку не ставится — цена яруса');
  assert.equal(pickerLinePrice({ ...a, doctor: OWN_DOC }, [], { day: '2026-10-01' }), 90000, 'вне срока — своя цена врача со скидкой яруса');
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../views/service-picker-modal.js', import.meta.url), 'utf8');
  assert.match(src, /function itemPrice\(a\) \{[^}]*?\{ day: localDayOf\(cartVisitDateIso\(\)\) \}\)/, 'смета называет день визита — тот же, что запись строки');
  assert.match(src, /const inPkg = [^;]*packageValidOn\(a\.package, localDayOf\(cartVisitDateIso\(\)\)\)/, 'таблица подтверждения — пакетная цена только в срок пакета');
});

// INVOICE_APPEND_V1 — второй «Сформировать счёт» окна визита, пока первый счёт
// не оплачен: строки ложатся в ТОТ ЖЕ счёт; тост называет номер и новую сумму,
// «создан» второй раз в журнал счёта не пишется (сервер записал «line_add»).
test('INVOICE_APPEND_V1: окно визита — второй счёт по неоплаченному визиту дописывается в первый', async () => {
  seed();
  await VM.generateInvoiceFromSelection(vmState(), new Set([101]), () => {});
  const first = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  assert.ok(first, 'первый счёт не создан: ' + JSON.stringify(RPC));
  const created = () => DB.prepare("SELECT COUNT(*) c FROM invoice_audit_log WHERE invoice_id = ? AND action = 'created'").get(first.id).c;
  const before = created();
  TOASTS.length = 0;
  await VM.generateInvoiceFromSelection(vmState(), new Set([102]), () => {});
  const all = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').all();
  assert.equal(all.length, 1, 'второй счёт по неоплаченному визиту');
  assert.equal(all[0].total_amount, 980000, '900 000 + 80 000 по пакету');
  assert.ok(TOASTS.some((t) => t === 'Добавлено в счёт № ' + first.invoice_number + ' — новая сумма 980 000 сум'), 'нет фразы: ' + TOASTS.join(' | '));
  assert.equal(created(), before, '«создан» записан второй раз');
  assert.equal(DB.prepare("SELECT COUNT(*) c FROM invoice_audit_log WHERE invoice_id = ? AND action = 'line_add'").get(first.id).c, 1);
});

// INVOICE_APPEND_V1 — калькулятор: счёт по визиту, у которого уже есть
// неоплаченный счёт (запись легла в существующий приём), — дописывание.
// Экран калькулятора говорит «Добавлено в счёт № …» и печатает ВЕСЬ счёт с
// сервера, а не бланк из позиций этого вызова; «Счёт визита» — та же фраза.
test('INVOICE_APPEND_V1: калькулятор и «Счёт визита» — дописанный счёт: appended доходит до экрана, тост и печать всего счёта', async () => {
  seed();
  const one = await invoicePickerLines({ visitId: 40, lines: [LINES[0]] });
  assert.equal(one.error, null);
  const two = await invoicePickerLines({ visitId: 40, lines: [LINES[1]] });
  assert.equal(two.error, null);
  assert.equal(two.data.appended, true);
  assert.equal(two.data.invoice.id, one.data.invoice.id);
  assert.equal(DB.prepare('SELECT COUNT(*) c FROM invoices WHERE visit_id = 40').get().c, 1);
  const fs = await import('node:fs');
  const spm = fs.readFileSync(new URL('../views/service-picker-modal.js', import.meta.url), 'utf8');
  assert.match(spm, /const appended = isAppended\(bill\.data\);/, 'калькулятор не читает appended');
  assert.match(spm, /note = appended \? ', ' \+ invoiceAppendNote\(bill\.data\)/, 'калькулятор не говорит «Добавлено в счёт № …»');
  assert.match(spm, /if \(appended\) \{\s*try \{\s*const r = await printInvoiceSheetById\(\{ supabase, printableSheet, invoiceId: inv\.id,/, 'дописанный счёт печатается не с сервера');
  const vb = fs.readFileSync(new URL('../views/visit-bill.js', import.meta.url), 'utf8');
  assert.match(vb, /toast\(isAppended\(data\) \? invoiceAppendNote\(data\) : 'Счёт выставлен', 'ok'\);/, '«Счёт визита» молчит о дописывании');
});

// DISCOUNT_RATES_V1 (3.22.0) — калькулятор: группа со ставками по услугам. Смета = счёт:
// МРТ — своя ставка 50 % (450 000), строка пакета — только своя скидка (20 000), к оплате 530 000.
test('DISCOUNT_RATES_V1: калькулятор — ставка услуги группы в смете и в счёте одна (530 000)', async () => {
  seed({ categoryPct: 20 });
  DB.prepare('UPDATE patient_categories SET discount_rates = ? WHERE id = 5').run('{"s":{"21":50}}');
  const group = { name: 'VIP', pct: 20, rates: { s: { 21: 50 } } };
  const d = pickerDiscount(LINES, { pct: 0, promo: null, categoryPct: 20, group, choice: 'group' });
  assert.deepEqual([d.packageOff, d.restOff, d.payable], [20000, 450000, 530000]);
  const out = await invoicePickerLines({ visitId: 40, lines: LINES, pct: 0, promo: null, categoryPct: 20, group, choice: 'group' });
  assert.equal(out.error, null, 'сервер отказал: ' + (out.error && out.error.message));
  const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id = 40').get();
  assert.equal(inv.total_amount, out.payable, 'смета ' + out.payable + ' ≠ счёт ' + inv.total_amount);
  assert.equal(out.data.rated_discount, 450000);
  assert.deepEqual(DB.prepare('SELECT service_id, discount_amount, discount_rate FROM invoice_items WHERE invoice_id = ? ORDER BY id').all(inv.id).map((r) => [r.service_id, r.discount_amount, r.discount_rate]),
    [[21, 450000, 50], [22, 20000, null]], 'строка пакета ставку группы не получает');
});
