// INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — «КТО ПЛАТИТ»: ВЫБОР ПРОГРАММЫ СТРАХОВОЙ.
//
// «We are adding a policy in the settings but not using them anywhere»: программа с покрытием 85 %
// заводилась в настройках и нигде не действовала. Покрытие 85 % — скидка 15 % для страховой и только
// на услуги, которые платит она: две услуги по 50 000, покрыта одна — страховой 42 500, пациенту 50 000.
// Стенд — тот же, что у discount-choice-wizard.test.mjs (настоящая база и реестр RPC).
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ─── крошечный DOM (как в wizard-booking.test.mjs) ─────────────────────────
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
  click() { this.dispatchEvent({ type: 'click', currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
  focus() {} blur() {} select() {} scrollTo() {} scrollIntoView() {}
  contains() { return false; }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  getBoundingClientRect() { return { top: 0, left: 0, right: 200, bottom: 60, width: 200, height: 60 }; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  get textContent() { return this._t; }
  set textContent(v) { this._t = String(v); this.children.length = 0; }
  get classList() {
    const s = this;
    return {
      contains: (c) => String(s.className).split(/\s+/).includes(c),
      add(c) { if (!String(s.className).split(/\s+/).includes(c)) s.className = (s.className + ' ' + c).trim(); },
      remove(c) { s.className = String(s.className).split(/\s+/).filter((x) => x && x !== c).join(' '); },
      toggle() {},
    };
  }
  get isConnected() { return true; }
}
class TX extends F { constructor(t) { super('#text'); this.nodeType = 3; this._t = String(t); } }
const mk = (t) => { const e = new F(t); if (String(t).toLowerCase() === 'template') e.content = new F('#fragment'); return e; };
globalThis.Node = F;
globalThis.Event = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
const TOASTS = [];
const TOAST_EL = mk('div');
Object.defineProperty(TOAST_EL, 'textContent', { get() { return ''; }, set(v) { TOASTS.push(String(v)); }, configurable: true });
globalThis.document = {
  createElement: mk, createElementNS: (_n, t) => mk(t), createTextNode: (t) => new TX(t),
  head: mk('head'), body: mk('body'), documentElement: mk('html'),
  addEventListener() {}, removeEventListener() {}, getElementById(id) { return id === 'toast' ? TOAST_EL : null; },
};
// I18N_LOCALE_PIN_V1 — русский ДО импорта видов (CI на en-US).
globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
globalThis.window = { location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, innerWidth: 1440, innerHeight: 900, addEventListener() {}, open: () => null };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.confirm = () => true;

function walk(e, o = []) { for (const c of e.children || []) { o.push(c); walk(c, o); } return o; }
const textOf = (el) => [el, ...walk(el)].map((n) => n._t || '').join(' ');

// ─── настоящая база + настоящий реестр RPC за фальшивым fetch ───────────────
const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { compile } = await import('../../../../server/db/query-compiler.js');
const { getRpc } = await import('../../../../server/services/rpc/index.js');
const { stampWriteBody } = await import('../../../../server/services/domain/package-lines.js');
const { readableColumns } = await import('../../../../server/db/schema-registry.js');
const { reshape } = await import('../../../../server/routes/db.js');   // ревью-2 — связи (patient_categories) вложенными, как настоящий маршрут

let USER = { id: 1, role: 'registrar', extra_roles: [] };   // INVOICE_APPEND_V1 (ревью M1) — тест баланса идёт администратором
let DB = null;
const RPC = [];
let FAIL_GROUP_READ = false;   // ревью S1 L-3

globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const body = JSON.parse((opts && opts.body) || '{}');
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  if (u.startsWith('/api/rpc/')) {
    const name = decodeURIComponent(u.slice('/api/rpc/'.length));
    RPC.push({ name, body });
    const handler = getRpc(name);
    if (!handler) return { ok: false, status: 501, json: async () => ({ error: { message: 'no rpc ' + name } }) };
    try { return ok(await handler(DB, body, USER)); }
    catch (e) { return { ok: false, status: e.status || 500, json: async () => ({ error: { code: e.code, message: e.message, params: e.params } }) }; }
  }
  if (u === '/api/db') {
    // ревью S1 L-3 — группа пациента не прочиталась (сбой сети или базы).
    if (FAIL_GROUP_READ && body.table === 'patients' && /patient_categories/.test(String(body.columns || ''))) {
      return { ok: false, status: 503, json: async () => ({ error: { message: 'Service unavailable' } }) };
    }
    stampWriteBody(DB, body);
    let compiled;
    try { compiled = compile(body, USER); }
    catch (e) { return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: e.message } }) }; }
    const { sql, params, meta } = compiled;
    try {
      if (meta.op === 'select') {
        const rows = reshape(DB.prepare(sql).all(...params), meta);
        // ревью S1 M-1 — JSON-колонки (service_ids промокода) — массивом, как отдаёт настоящий маршрут.
        for (const r of rows) for (const c of meta.json || []) if (r && typeof r[c] === 'string') { try { r[c] = JSON.parse(r[c]); } catch { /* как есть */ } }
        if (meta.single === 'single') return ok(rows[0]);
        if (meta.single === 'maybe') return ok(rows[0] ?? null);
        return ok(rows);
      }
      if (meta.op === 'insert') {
        const info = DB.prepare(sql).run(...params);
        if (!meta.returning) return ok(null);
        const row = DB.prepare(
          `SELECT ${readableColumns(meta.table).map((c) => `"${c}"`).join(', ')} FROM "${meta.table}" WHERE rowid = ?`
        ).get(info.lastInsertRowid);
        if (meta.single === 'single') return ok(row);
        if (meta.single === 'maybe') return ok(row ?? null);
        return ok([row]);
      }
      DB.prepare(sql).run(...params);
      return ok(null);
    } catch (e) {
      return { ok: false, status: 500, json: async () => ({ error: { code: 'internal', message: e.message } }) };
    }
  }
  return { ok: false, status: 404, json: async () => ({ error: { message: 'no route ' + u } }) };
};

const { forgetSlots } = await import('../views/service-picker-modal.js?v=ownrep4');
const { nearestButtonText, manyDaysWarning } = await import('../views/pick-day.js');

// ─── посев ──────────────────────────────────────────────────────────────────
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayOffset = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
const localDayOfIso = (iso) => isoOf(new Date(iso));

/**
 * todayOff — врач не работает в сегодняшний день недели (окон сегодня нет при
 * любом часе запуска); иначе — работает каждый день с from до to.
 * 21 — консультация (нужен врач), 22 — анализ (без врача), 23 — ЭКГ без врача,
 * но с единственным назначенным исполнителем (врач 7, «Услуги и ставки»).
 */
function seed({ todayOff = true, from = '10:00', to = '16:00' } = {}) {
  const db = openDb(':memory:');
  migrate(db);
  const todayKey = WD[new Date().getDay()];
  const wh = {};
  for (const k of WD) wh[k] = { enabled: !(todayOff && k === todayKey), from, to };
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, working_hours) VALUES (1,'reg','x','Регистратор','registrar',0,'')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, specialty, working_hours, service_rates) VALUES (7,'doc','x','Петров Пётр','doctor',1,'терапевт',?,?)")
    .run(JSON.stringify(wh), JSON.stringify([{ service_id: 23, pct: 10 }]));
  db.prepare("INSERT INTO patients (id, full_name) VALUES (3,'Иванов Иван')").run();
  db.prepare("INSERT INTO services (id, name, price, duration_minutes, requires_doctor) VALUES (21,'Консультация терапевта',100000,30,1)").run();
  db.prepare("INSERT INTO services (id, name, price, type, is_lab, requires_doctor) VALUES (22,'Анализ крови',40000,'lab',1,0)").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor) VALUES (23,'ЭКГ',50000,0)").run();
  if (DB) DB.close();
  DB = db;
  forgetSlots();
  return db;
}

const isWizard = (n) => !!(n && n.style && n.style.position === 'fixed');
const overlay = () => document.body.children.find(isWizard);
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const byAttr = (root, k, v) => walk(root).find((n) => n.attrs && n.attrs[k] !== undefined && (v === undefined || n.attrs[k] === String(v)));

async function openWizard(presetServiceIds) {
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, { presetServiceIds });
  await flush(20); await wait(80); await flush(20);   // autoPickSlot → calendar_slots (настоящий)
  assert.ok(overlay(), 'мастер визита не открылся');
}

/** «Далее / Сформировать счёт» — как человек: выключенную кнопку браузер не нажимает. */
async function pressUntilCreate() {
  for (let i = 0; i < 6; i++) {
    const ov = overlay();
    if (!ov) break;
    const btn = walk(ov).filter((n) => n.tagName === 'BUTTON' && !('disabled' in n.attrs))
      .find((n) => /^\s*(Далее|Сформировать счёт|Записать услуги)/.test(textOf(n).replace(/\s+/g, ' ').trim()));
    if (!btn) break;
    btn.click();
    await wait(60); await flush(30);
    if (RPC.some((c) => c.name === 'ensure_visit')) break;
  }
  await wait(80); await flush(30);
}


// ─── плательщики и программы ────────────────────────────────────────────────
function seedInsurer({ policies = [['Базовая', 85]], card = null } = {}) {
  seed({ todayOff: false, from: '00:00', to: '23:59' });
  DB.prepare('UPDATE services SET price = 50000 WHERE id = 22').run();
  const payer = Number(DB.prepare("INSERT INTO payers (name, kind, active) VALUES ('Страховая А','insurance',1)").run().lastInsertRowid);
  const ids = policies.map(([name, pct, active = 1]) =>
    Number(DB.prepare('INSERT INTO payer_policies (name, payer_id, coverage_percent, active) VALUES (?,?,?,?)').run(name, payer, pct, active).lastInsertRowid));
  if (card) DB.prepare('UPDATE patients SET payer_id = ?, payer_policy_id = ? WHERE id = 3').run(payer, ids[card - 1]);
  return { payer, ids };
}
const norm = (n) => textOf(n).replace(/\s+/g, ' ').trim();
const button = (re) => walk(overlay()).find((n) => n.tagName === 'BUTTON' && re.test(norm(n)));
async function press(re) { const b = button(re); assert.ok(b, 'нет кнопки ' + re); assert.ok(!('disabled' in b.attrs), 'кнопка выключена: ' + re); b.click(); await flush(10); }
const policySel = () => byAttr(overlay(), 'data-policy-select');
const options = (sel) => sel.children.filter((o) => o.tagName === 'OPTION').map(norm);
async function pickPolicy(text) {
  const sel = policySel();
  const opt = sel.children.find((o) => norm(o).includes(text));
  assert.ok(opt, 'нет программы ' + text + ': ' + JSON.stringify(options(sel)));
  sel.value = opt.attrs.value;
  sel.dispatchEvent({ type: 'change', target: sel, currentTarget: sel });
  await flush(5);
}
const tile = (key) => norm(byAttr(overlay(), 'data-cover-tile', key));
/** Страховая, шаг «Кто платит», галочка снята со второй услуги (ЭКГ платит пациент). */
async function toPayerStep({ uncover = true } = {}) {
  await openWizard([22, 23]);
  await press(/^Страховая$/);
  await press(/^Далее: Кто платит/);
  if (uncover) {
    const row = walk(overlay()).find((n) => n.tagName === 'LABEL' && /ЭКГ/.test(norm(n)));
    const chk = walk(row).find((n) => n.tagName === 'INPUT');
    chk.checked = false; chk.dispatchEvent({ type: 'change', target: chk, currentTarget: chk });
    await flush(5);
  }
}
const bills = () => DB.prepare('SELECT payer_id, subtotal, discount_amount, total_amount, payer_policy_id, policy_percent, discount_note FROM invoices ORDER BY payer_id IS NULL, id').all();
const calls = () => RPC.filter((c) => c.name === 'create_invoice_for_visit').map((c) => c.body);

test('пример владельца: 50 000 + 50 000, покрытие 85 % — единственная программа подставлена; страховой 42 500, пациенту 50 000', async () => {
  const { payer, ids } = seedInsurer();
  await toPayerStep();
  assert.deepEqual(options(policySel()), ['Базовая — 85%', 'Без программы — полная цена']);
  assert.equal(policySel().value, String(ids[0]));
  assert.match(tile('payer'), /Платит Страховая А 42 500 сум полная цена 50 000, скидка 7 500/);
  assert.equal(tile('patient'), 'Платит пациент 50 000 сум');
  assert.match(norm(overlay()), /Скидка плательщику −7 500 сум/);
  assert.match(norm(overlay()), /Итого 92 500 сум/);

  await press(/^Далее: Подтверждение/);
  assert.match(norm(overlay()), /Страховая А · Страховая · программа «Базовая» — 85%/);
  assert.match(norm(byAttr(overlay(), 'data-policy-discount')), /Скидка плательщику «Страховая А» −7 500 сум/);
  await pressUntilCreate();

  const [ins, pat] = bills();
  assert.deepEqual({ ...ins }, { payer_id: payer, subtotal: 50000, discount_amount: 7500, total_amount: 42500, payer_policy_id: ids[0], policy_percent: 85,
    discount_note: 'Программа «Базовая» — покрытие 85%: скидка плательщику 15%' });
  assert.deepEqual([pat.payer_id, pat.subtotal, pat.discount_amount, pat.total_amount, pat.payer_policy_id], [null, 50000, 0, 50000, null]);
  const card = DB.prepare('SELECT payer_id, payer_policy_id FROM patients WHERE id = 3').get();
  assert.deepEqual([card.payer_id, card.payer_policy_id], [payer, ids[0]], 'программа не сохранена в карту');
});

test('скидка пациента (VIP 10 %) — только на его счёт; страховая — только свои 15 %', async () => {
  seedInsurer();
  const cat = DB.prepare("INSERT INTO patient_categories (name, discount_percent, active) VALUES ('VIP', 10, 1)").run().lastInsertRowid;
  DB.prepare('UPDATE patients SET category_id = ? WHERE id = 3').run(cat);
  await toPayerStep();
  assert.match(tile('payer'), /42 500 сум полная цена 50 000, скидка 7 500/);
  assert.match(tile('patient'), /45 000 сум полная цена 50 000, скидка 5 000/);
  assert.match(norm(overlay()), /Итого 87 500 сум/);
  await pressUntilCreate();
  assert.deepEqual(bills().map((b) => b.total_amount), [42500, 45000]);
});

test('своя скидка 10 % — с услуг пациента, а не со всей сметы: 50 000 → 45 000 (уходило 10 000)', async () => {
  seedInsurer();
  await toPayerStep();
  const inp = walk(overlay()).find((n) => n.tagName === 'INPUT' && n.max === '100');
  inp.value = '10';
  inp.dispatchEvent({ type: 'input', target: inp, currentTarget: inp });
  await flush(5);
  await pressUntilCreate();
  assert.deepEqual(calls().map((b) => [b.payer_id === null ? 'пациент' : 'страховая', b.discount_amount]), [['пациент', 5000], ['страховая', 0]]);
  assert.deepEqual(bills().map((b) => b.total_amount), [42500, 45000]);
});

test('программ две, ни одна не выбрана — мастер просит выбрать; выбрана — дальше', async () => {
  const { ids } = seedInsurer({ policies: [['Базовая', 85], ['Премиум', 90]] });
  await toPayerStep({ uncover: false });
  assert.deepEqual(options(policySel()), ['— выберите программу —', 'Базовая — 85%', 'Премиум — 90%', 'Без программы — полная цена']);
  assert.ok('disabled' in button(/^Далее: Подтверждение/).attrs, '«Далее» пускает без программы');
  assert.match(norm(overlay()), /выберите программу на шаге «Кто платит»/);
  await pickPolicy('Премиум');
  assert.match(tile('payer'), /90 000 сум полная цена 100 000, скидка 10 000/);
  await pressUntilCreate();
  assert.deepEqual(calls().map((b) => b.payer_policy_id), [ids[1]]);
  assert.deepEqual(bills().map((b) => b.total_amount), [90000]);
});

test('программа из карты пациента подставляется сама, даже если их несколько', async () => {
  const { ids } = seedInsurer({ policies: [['Базовая', 85], ['Премиум', 90]], card: 2 });
  await toPayerStep();
  assert.equal(policySel().value, String(ids[1]));
});

test('«Без программы» — счёт страховой по полной цене, программа в карте снимается', async () => {
  seedInsurer({ card: 1 });
  await toPayerStep();
  await pickPolicy('Без программы');
  assert.equal(tile('payer'), 'Платит Страховая А 50 000 сум');
  await pressUntilCreate();
  assert.ok(calls().every((b) => !('payer_policy_id' in b)));
  assert.deepEqual(bills().map((b) => [b.total_amount, b.payer_policy_id]), [[50000, null], [50000, null]]);
  assert.equal(DB.prepare('SELECT payer_policy_id FROM patients WHERE id = 3').get().payer_policy_id, null);
});

test('программ с процентом нет (0 %, выключенная) — поля нет, счёт как раньше, карта не тронута', async () => {
  const { ids } = seedInsurer({ policies: [['777-01', 0], ['Старая', 80, 0]], card: 1 });
  await toPayerStep();
  assert.equal(policySel(), undefined);
  await pressUntilCreate();
  assert.deepEqual(bills().map((b) => b.total_amount), [50000, 50000]);
  assert.equal(DB.prepare('SELECT payer_policy_id FROM patients WHERE id = 3').get().payer_policy_id, ids[0]);
});

test('другой плательщик — программа прежнего не остаётся', async () => {
  seedInsurer();
  const b = Number(DB.prepare("INSERT INTO payers (name, kind, active) VALUES ('Страховая Б','insurance',1)").run().lastInsertRowid);
  const pb = Number(DB.prepare("INSERT INTO payer_policies (name, payer_id, coverage_percent, active) VALUES ('Своя', ?, 70, 1)").run(b).lastInsertRowid);
  await openWizard([22, 23]);
  await press(/^Страховая$/);
  await press(/^Страховая А$/);
  await press(/^Страховая Б$/);
  await press(/^Далее: Кто платит/);
  assert.equal(policySel().value, String(pb));
  await pressUntilCreate();
  assert.deepEqual(bills().map((x) => [x.payer_id, x.total_amount, x.payer_policy_id]), [[b, 70000, pb]]);
});

test('платит пациент — ни программы, ни скидки плательщику', async () => {
  seedInsurer({ card: 1 });
  await openWizard([22, 23]);
  await pressUntilCreate();
  assert.deepEqual(bills().map((b) => [b.payer_id, b.total_amount]), [[null, 100000]]);
  assert.equal(byAttr(document.body, 'data-rail-policy'), undefined);
});

test.after(() => { if (DB) DB.close(); DB = null; });
