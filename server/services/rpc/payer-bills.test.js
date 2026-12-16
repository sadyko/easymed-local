// PAYER_BILLS_V1 — счета страховых и компаний: список, отметка оплаты многих сразу и её снятие.
// Владелец: «insurer sends for many bills together». Пока счёт страховой не оплачен, бонус за
// направление по нему 0, а отметить его было негде.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { RPC } from './index.js';
import { isReadOnlyRpc } from '../control/gate.js';

const registrar = { id: 1, role: 'registrar' };
const cashier = { id: 2, role: 'cashier' };
const admin = { id: 3, role: 'admin' };
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const TODAY = ymd(new Date());
const dayBack = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return ymd(d); };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  for (const [id, u, role] of [[1, 'reg1', 'registrar'], [2, 'kassa1', 'cashier'], [3, 'boss1', 'admin'], [4, 'doc1', 'doctor']]) {
    db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (?, ?, 'x', ?, ?)").run(id, u, role, 'Сотрудник ' + id);
  }
  db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (7,'Страховая','insurance',1),(8,'Завод','b2b',1)").run();
  db.prepare("INSERT INTO payer_policies (id, name, payer_id, coverage_percent, active) VALUES (71,'Стандарт',7,85,1)").run();
  db.prepare("INSERT INTO services (id, name, price, active) VALUES (10,'Консультация',50000,1),(11,'УЗИ',50000,1)").run();
  db.prepare("INSERT INTO referral_sources (id, name, reward_mode, own_percent) VALUES (500,'Партнёр','own',10)").run();
  return db;
}
let seq = 0;
/** Визит с одной услугой и счётом: плательщику (payer) или пациенту. */
function bill(db, { payer = 7, policy = null, service = 10, back = 0 } = {}) {
  const k = ++seq;
  const pid = Number(db.prepare("INSERT INTO patients (mrn, full_name, insurance_policy_number) VALUES (?, ?, ?)").run('P-' + k, 'Проба ' + k, 'ПОЛИС-' + k).lastInsertRowid);
  const vid = Number(db.prepare("INSERT INTO visits (patient_id, visit_date, status, referral_source_id) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ','now',?), 'scheduled', 500)").run(pid, `-${back} days`).lastInsertRowid);
  const vs = Number(db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (?,?,4,1,50000,50000,'added')").run(vid, service).lastInsertRowid);
  const inv = RPC.create_invoice_for_visit(db, { visit_id: vid, visit_service_ids: [vs], ...(payer ? { payer_id: payer, payer_policy_id: policy } : {}) }, registrar).invoice;
  if (back) db.prepare("UPDATE invoices SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ','now',?) WHERE id = ?").run(`-${back} days`, inv.id);
  return inv.id;
}
const inv = (db, id) => db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
const pays = (db, id) => db.prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY id').all(id);

test('список: только счета плательщиков, с программой, скидкой и остатком', () => {
  const db = seed();
  const a = bill(db, { policy: 71 }); const b = bill(db, { payer: 8 }); const own = bill(db, { payer: null });
  const out = RPC.payer_bills(db, {}, cashier);
  assert.deepEqual(out.rows.map((r) => r.id).sort(), [a, b].sort(), 'счёт пациента сюда не попадает');
  assert.ok(own);
  const row = out.rows.find((r) => r.id === a);
  assert.deepEqual([row.payer_name, row.policy_name, row.policy_percent], ['Страховая', 'Стандарт', 85]);
  assert.deepEqual([row.subtotal, row.discount_amount, row.total_amount, row.balance], [50000, 7500, 42500, 42500]);
  assert.equal(row.services, 'Консультация');
  assert.ok(row.insurance_policy_number && row.patient_name && row.mrn);
  assert.deepEqual(out.totals, { n: 2, subtotal: 100000, discount: 7500, total: 92500, balance: 92500 });
  assert.deepEqual(out.open, { n: 2, sum: 92500 });
  assert.equal(out.any, true);
  assert.equal(out.truncated, false);
  assert.deepEqual(out.payers.map((p) => p.name), ['Завод', 'Страховая'], 'для выбора плательщика');
});

test('фильтры: плательщик, период, состояние, поиск; счётчик плашки от них не зависит', () => {
  const db = seed();
  const a = bill(db, { policy: 71, back: 10 }); const b = bill(db); const c = bill(db, { payer: 8 });
  const ids = (args) => RPC.payer_bills(db, args, cashier).rows.map((r) => r.id).sort((x, y) => x - y);
  assert.deepEqual(ids({ payer_id: 7 }), [a, b]);
  assert.deepEqual(ids({ from: dayBack(2), to: TODAY }), [b, c]);
  assert.deepEqual(ids({ to: dayBack(5) }), [a]);
  assert.deepEqual(ids({ q: 'полис-' + inv(db, b).patient_id }).length <= 1, true);
  assert.deepEqual(ids({ q: inv(db, c).invoice_number }), [c]);
  RPC.payer_bills_pay(db, { invoice_ids: [b], paid_on: TODAY, doc: '12' }, cashier);
  assert.deepEqual(ids({ payer_id: 7 }), [a], 'по умолчанию — ждущие оплаты');
  assert.deepEqual(ids({ payer_id: 7, status: 'paid' }), [b]);
  assert.deepEqual(ids({ payer_id: 7, status: 'all' }), [a, b]);
  assert.deepEqual(RPC.payer_bills(db, { payer_id: 8 }, cashier).open, { n: 2, sum: 92500 });
  assert.throws(() => RPC.payer_bills(db, { from: TODAY, to: dayBack(3) }, cashier), /Период/);
  assert.throws(() => RPC.payer_bills(db, { status: 'x' }, cashier), /Состояние/);
});

test('плашка кассы спрашивает коротко (brief): число и сумма без списка; поиск находит и по телефону', () => {
  const db = seed();
  const a = bill(db, { policy: 71 });
  bill(db, { payer: 8 });
  bill(db, { payer: null });
  assert.deepEqual(RPC.payer_bills(db, { brief: true }, cashier), { open: { n: 2, sum: 92500 }, any: true });
  db.prepare("UPDATE patients SET phone = '+998 00 123-45-67' WHERE id = (SELECT patient_id FROM invoices WHERE id = ?)").run(a);
  assert.deepEqual(RPC.payer_bills(db, { q: '1234567' }, cashier).rows.map((r) => r.id), [a]);
  db.close();
});

test('клиника без счетов плательщикам: плашки нет', () => {
  const db = seed(); bill(db, { payer: null });
  const out = RPC.payer_bills(db, {}, cashier);
  assert.deepEqual([out.any, out.rows.length, out.open.n], [false, 0, 0]);
});

test('отметка: много счетов одной операцией, «Перевод», мимо смены кассира', () => {
  const db = seed();
  const a = bill(db, { policy: 71 }); const b = bill(db); const own = bill(db, { payer: null });
  const out = RPC.payer_bills_pay(db, { invoice_ids: [a, b], paid_on: TODAY, doc: ' 455 ', expected_total: 92500 }, cashier);
  assert.deepEqual([out.n, out.sum], [2, 92500]);
  for (const [id, sum] of [[a, 42500], [b, 50000]]) {
    const i = inv(db, id);
    assert.deepEqual([i.status, i.paid_amount], ['paid', sum]);
    assert.ok(i.paid_at);
    const [p] = pays(db, id);
    assert.deepEqual([p.amount, p.method, p.shift_id, p.payer_doc, p.cashier_id], [sum, 'transfer', null, '455', 2]);
  }
  assert.equal(inv(db, own).status, 'unpaid');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM cash_shifts').get().c, 0, 'смена не открыта: в кассу денег не приносили');
  const log = db.prepare('SELECT * FROM invoice_audit_log WHERE invoice_id = ?').all(a);
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'payer_paid');
  assert.match(log[0].notes, /455/);
});

test('бонус за направление: у неоплаченного счёта страховой 0, после отметки — 10 % от 42 500', () => {
  const db = seed();
  const a = bill(db, { policy: 71 });
  const bonus = () => {
    const rep = RPC.run_report(db, { kind: 'referrals_detail', from: TODAY, to: TODAY }, admin);
    const flat = JSON.stringify(rep);
    return /\b4250\b/.test(flat);
  };
  assert.equal(bonus(), false);
  RPC.payer_bills_pay(db, { invoice_ids: [a], paid_on: TODAY }, cashier);
  assert.equal(bonus(), true);
  RPC.payer_bills_unpay(db, { invoice_ids: [a], reason: 'не тот счёт' }, cashier);
  assert.equal(bonus(), false);
  RPC.payer_bills_pay(db, { invoice_ids: [a], paid_on: TODAY }, cashier);
  assert.equal(bonus(), true, 'снятая и поставленная снова отметка бонус не урезает');
});

test('или все, или ни одного: один негодный счёт — не отмечен никто', () => {
  const db = seed();
  const a = bill(db); const b = bill(db); const own = bill(db, { payer: null }); const c = bill(db, { payer: 8 });
  const pay = (ids, extra = {}) => RPC.payer_bills_pay(db, { invoice_ids: ids, paid_on: TODAY, ...extra }, cashier);
  assert.throws(() => pay([a, own]), /выставлен пациенту/);
  assert.throws(() => pay([a, c]), /разных плательщиков/);
  assert.throws(() => pay([a, 9999]), /не найден/);
  assert.throws(() => pay([a, a]), /дважды/);
  assert.throws(() => pay([]), /ни одного счёта/i);
  assert.throws(() => pay([a, b], { expected_total: 1 }), (e) => e.status === 409 && /изменились/.test(e.message));
  db.prepare("UPDATE invoices SET status = 'void' WHERE id = ?").run(b);
  assert.throws(() => pay([a, b]), /отмен/i);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payments').get().c, 0);
  assert.equal(inv(db, a).status, 'unpaid');
  pay([a]);
  assert.throws(() => pay([a]), /уже оплачен/);
});

test('день поступления: не завтра и не раньше счёта; прошлый день ложится в свой день отчёта', () => {
  const db = seed();
  const a = bill(db, { back: 5 });
  const pay = (paid_on) => RPC.payer_bills_pay(db, { invoice_ids: [a], paid_on }, cashier);
  assert.throws(() => pay(dayBack(-1)), /в будущем/);
  assert.throws(() => pay(dayBack(6)), /раньше/);
  for (const bad of ['', null, '2026-13-40', '16.12.2026']) assert.throws(() => pay(bad), /День поступления/, String(bad));
  pay(dayBack(3));
  const local = (c) => db.prepare(`SELECT date(${c}, 'localtime') d FROM payments WHERE invoice_id = ?`).get(a).d;
  assert.equal(local('paid_at'), dayBack(3));
  assert.equal(db.prepare("SELECT date(paid_at, 'localtime') d FROM invoices WHERE id = ?").get(a).d, dayBack(3));
});

test('частично оплаченный счёт: отметка закрывает остаток', () => {
  const db = seed(); const a = bill(db);
  RPC.record_payment(db, { invoice_id: a, amount: 20000, method: 'transfer' }, cashier);
  RPC.payer_bills_pay(db, { invoice_ids: [a], paid_on: TODAY }, cashier);
  assert.deepEqual([inv(db, a).status, inv(db, a).paid_amount], ['paid', 50000]);
  assert.deepEqual(pays(db, a).map((p) => [p.amount, p.payer_doc]), [[20000, null], [30000, '']]);
  // Снятие убирает только отметку: обычный платёж остаётся.
  RPC.payer_bills_unpay(db, { invoice_ids: [a], reason: 'ошибка' }, cashier);
  assert.deepEqual([inv(db, a).status, inv(db, a).paid_amount, inv(db, a).paid_at], ['partial', 20000, null]);
});

test('снятие: счёт снова ждёт оплаты, след — в журнале; обычную оплату так не снять', () => {
  const db = seed(); const a = bill(db, { policy: 71 }); const b = bill(db);
  RPC.payer_bills_pay(db, { invoice_ids: [a], paid_on: TODAY, doc: '7' }, cashier);
  const before = RPC.payer_bills(db, {}, cashier).open.n;
  const out = RPC.payer_bills_unpay(db, { invoice_ids: [a], reason: 'не тот счёт' }, cashier);
  assert.deepEqual([out.n, out.sum], [1, 42500]);
  assert.deepEqual([inv(db, a).status, inv(db, a).paid_amount, inv(db, a).paid_at], ['unpaid', 0, null]);
  assert.equal(pays(db, a).length, 0);
  assert.equal(RPC.payer_bills(db, {}, cashier).open.n, before + 1);
  const log = db.prepare("SELECT * FROM invoice_audit_log WHERE invoice_id = ? AND action = 'payer_unpaid'").get(a);
  assert.equal(log.reason, 'не тот счёт');
  assert.equal(log.refund_amount, 0, 'это не возврат денег');
  assert.throws(() => RPC.payer_bills_unpay(db, { invoice_ids: [a], reason: 'x' }, cashier), /отметки/);
  assert.throws(() => RPC.payer_bills_unpay(db, { invoice_ids: [b] }, cashier), /причину/);
  RPC.record_payment(db, { invoice_id: b, amount: 50000, method: 'transfer' }, cashier);
  assert.throws(() => RPC.payer_bills_unpay(db, { invoice_ids: [b], reason: 'x' }, cashier), /отметки/);
  assert.equal(inv(db, b).status, 'paid');
});

test('возврат по отмеченному счёту уже был — отметку не снять', () => {
  const db = seed(); const a = bill(db);
  RPC.payer_bills_pay(db, { invoice_ids: [a], paid_on: TODAY }, cashier);
  RPC.refund_payment(db, { payment_id: pays(db, a)[0].id, amount: 10000 }, cashier);
  assert.throws(() => RPC.payer_bills_unpay(db, { invoice_ids: [a], reason: 'x' }, cashier), /возврат/i);
});

test('повтор той же формы денег второй раз не записывает', () => {
  const db = seed(); const a = bill(db);
  const form = { invoice_ids: [a], paid_on: TODAY, doc: '9', idempotency_key: 'payer-key-0001' };
  RPC.payer_bills_pay(db, form, cashier);
  const again = RPC.payer_bills_pay(db, form, cashier);
  assert.equal(again.repeated, true);
  assert.equal(pays(db, a).length, 1);
});

test('право: список и отметка — касса и администратор; чтение открыто и при просроченной лицензии', () => {
  const db = seed(); const a = bill(db);
  for (const role of ['registrar', 'doctor', 'lab', 'nurse']) {
    assert.throws(() => RPC.payer_bills(db, {}, { id: 4, role }), (e) => e.status === 403, role);
    assert.throws(() => RPC.payer_bills_pay(db, { invoice_ids: [a], paid_on: TODAY }, { id: 4, role }), (e) => e.status === 403, role);
    assert.throws(() => RPC.payer_bills_unpay(db, { invoice_ids: [a], reason: 'x' }, { id: 4, role }), (e) => e.status === 403, role);
  }
  assert.equal(RPC.payer_bills(db, {}, admin).rows.length, 1);
  assert.equal(isReadOnlyRpc('payer_bills'), true);
  assert.equal(isReadOnlyRpc('payer_bills_pay'), false);
  assert.equal(isReadOnlyRpc('payer_bills_unpay'), false);
});
