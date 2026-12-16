// CASHBACK_LIMIT_V1 (владелец, 2026-12-16) — сколько кэшбэка можно потратить:
// процент счёта и сумма за визит. Ограничен только кэшбэк: депозит — свои деньги.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { createDeposit, acceptDeposit, depositBalance, refundDeposit } from './deposits.js';
import { createInvoiceForVisit, recordPayment, recordPaymentSplit, refundPayment } from './billing.js';
import { openCashShift } from './cashier.js';
import { patientCard } from './patient-card.js';
import { mergePatientsRpc } from './patient-merge.js';
import { cashbackLeft, walletBalance, walletPlanFor } from '../domain/wallet.js';

const REG = { id: 7, role: 'registrar', full_name: 'Регистратор' };
const CASH = { id: 9, role: 'cashier', full_name: 'Кассир' };
const ADMIN = { id: 1, role: 'admin', full_name: 'Админ' };

function seed({ percent = 10, spend_percent = null, spend_max = null } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (7,'r','x','Регистратор','registrar')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (9,'c','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'a','x','Админ','admin')").run();
  const pid = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Проба', 1)").run().lastInsertRowid;
  const svc = db.prepare("INSERT INTO services (name, price) VALUES ('Приём', 100000)").run().lastInsertRowid;
  db.prepare("INSERT INTO cashback_rules (name, percent, active, spend_percent, spend_max) VALUES ('Кэшбэк', ?, 1, ?, ?)").run(percent, spend_percent, spend_max);
  openCashShift(db, { opening_float: 1000000 }, CASH);
  return { db, pid, svc };
}
function visit(db, pid) {
  return db.prepare("INSERT INTO visits (patient_id, branch_id, visit_date) VALUES (?,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))").run(pid).lastInsertRowid;
}
function bill(db, vid, svc, price) {
  // Цену счёта берут из каталога, а не из строки визита: под каждую сумму — своя услуга.
  const sid = db.prepare('INSERT INTO services (name, price) VALUES (?, ?)').run('Услуга ' + price, price).lastInsertRowid;
  const id = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (?,?,1,?,?,'added')").run(vid, sid, price, price).lastInsertRowid;
  return createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [id], append: false }, REG).invoice;
}
const billed = (db, pid, svc, price) => bill(db, visit(db, pid), svc, price);
const wallet = (db, pid, invoice_id) => depositBalance(db, { patient_id: pid, ...(invoice_id ? { invoice_id } : {}) }, CASH);
const deposit = (db, pid, amount) => { const { deposit: d } = createDeposit(db, { patient_id: pid, amount }, REG); acceptDeposit(db, { deposit_id: d.id, method: 'cash' }, CASH); };
const spend = (db, inv, amount) => recordPayment(db, { invoice_id: inv.id, amount, method: 'wallet' }, CASH);
/** Пациент с 50 000 кэшбэка (10 % с 500 000). */
function earned(opts) {
  const s = seed(opts);
  const a = billed(s.db, s.pid, s.svc, 500000);
  recordPayment(s.db, { invoice_id: a.id, amount: 500000, method: 'cash' }, CASH);
  assert.equal(cashbackLeft(s.db, s.pid), 50000);
  return { ...s, first: a };
}

test('карта пациента отдаёт кэшбэк и баланс: плитка больше не стоит нулём', () => {
  const { db, pid } = earned();
  const w = patientCard(db, { patient_id: pid }, ADMIN).wallet;
  assert.equal(w.balance, 50000);
  assert.equal(w.cashback, 50000);
  assert.equal(w.own, 0);
  assert.equal(w.cashback_earned, 50000);
  assert.deepEqual(w.cashback_rule, { id: 1, name: 'Кэшбэк', percent: 10, spend_percent: null, spend_max: null });
  db.close();
});

test('ограничения нет (пусто или 0) — кэшбэк тратится целиком, как раньше', () => {
  for (const o of [{}, { spend_percent: 0, spend_max: 0 }]) {
    const { db, pid, svc } = earned(o);
    const b = billed(db, pid, svc, 60000);
    assert.equal(wallet(db, pid, b.id).spendable, 50000);
    assert.equal(wallet(db, pid, b.id).cashback_cap, null);
    spend(db, b, 50000);
    assert.equal(wallet(db, pid).balance, 0);
    db.close();
  }
});

test('процент счёта: кэшбэком — не больше 30 % счёта, отказ называет доступную сумму и денег не двигает', () => {
  const { db, pid, svc } = earned({ spend_percent: 30 });
  const b = billed(db, pid, svc, 100000);
  const w = wallet(db, pid, b.id);
  assert.equal(w.spendable, 30000);
  assert.equal(w.cashback_cap, 30000);
  const pays = () => db.prepare('SELECT COUNT(*) n FROM payments WHERE invoice_id = ?').get(b.id).n;
  assert.throws(() => spend(db, b, 30001), /Кэшбэком по этому счёту можно оплатить не больше 30000 сум/);
  assert.equal(pays(), 0, 'отказ не оставил платежа');
  assert.equal(walletBalance(db, pid), 50000);
  spend(db, b, 20000);
  assert.equal(wallet(db, pid, b.id).spendable, 10000, 'потраченное на этот счёт учтено');
  assert.throws(() => spend(db, b, 10001), /не больше 10000 сум/);
  spend(db, b, 10000);
  recordPayment(db, { invoice_id: b.id, amount: 70000, method: 'cash' }, CASH);
  assert.equal(db.prepare('SELECT status FROM invoices WHERE id = ?').get(b.id).status, 'paid');
  db.close();
});

test('сумма за визит: общая на все счета визита, у другого визита — своя', () => {
  const { db, pid, svc } = earned({ spend_max: 15000 });
  const v = visit(db, pid);
  const a = bill(db, v, svc, 40000);
  const b = bill(db, v, svc, 40000);
  assert.notEqual(a.id, b.id, 'два счёта одного визита');
  spend(db, a, 10000);
  assert.equal(wallet(db, pid, b.id).spendable, 5000);
  assert.throws(() => spend(db, b, 6000), /не больше 5000 сум/);
  spend(db, b, 5000);
  const other = billed(db, pid, svc, 40000);
  assert.equal(wallet(db, pid, other.id).spendable, 15000);
  db.close();
});

test('оба ограничения вместе — действует меньшее', () => {
  const { db, pid, svc } = earned({ spend_percent: 50, spend_max: 20000 });
  assert.equal(wallet(db, pid, billed(db, pid, svc, 30000).id).spendable, 15000, '50 % от 30 000');
  assert.equal(wallet(db, pid, billed(db, pid, svc, 100000).id).spendable, 20000, 'сумма за визит');
  db.close();
});

test('свои деньги не ограничены и тратятся первыми', () => {
  const { db, pid, svc } = earned({ spend_percent: 10 });
  deposit(db, pid, 80000);
  const b = billed(db, pid, svc, 100000);
  const w = wallet(db, pid, b.id);
  assert.equal(w.own, 80000);
  assert.equal(w.cashback, 50000);
  assert.equal(w.spendable, 90000, 'депозит целиком + 10 % счёта кэшбэком');
  spend(db, b, 90000);
  assert.equal(cashbackLeft(db, pid), 40000);
  assert.equal(walletBalance(db, pid), 40000);
  db.close();
});

test('депозит, внесённый ПОСЛЕ траты кэшбэка, — свои деньги: ограничение его не держит', () => {
  const { db, pid, svc } = earned({ spend_percent: 50 });
  const b = billed(db, pid, svc, 100000);
  spend(db, b, 50000);
  deposit(db, pid, 60000);
  const c = billed(db, pid, svc, 60000);
  assert.equal(cashbackLeft(db, pid), 0);
  assert.equal(wallet(db, pid, c.id).spendable, 60000);
  spend(db, c, 60000);
  db.close();
});

test('оплата частями: две части «с баланса» делят одно ограничение, отказ откатывает всю оплату', () => {
  const { db, pid, svc } = earned({ spend_percent: 20 });
  const b = billed(db, pid, svc, 100000);
  assert.throws(() => recordPaymentSplit(db, { invoice_id: b.id, tenders: [
    { method: 'cash', amount: 50000 }, { method: 'wallet', amount: 15000 }, { method: 'wallet', amount: 6000 }] }, CASH), /Кэшбэком по этому счёту/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payments WHERE invoice_id = ?').get(b.id).n, 0);
  assert.equal(walletBalance(db, pid), 50000);
  recordPaymentSplit(db, { invoice_id: b.id, tenders: [{ method: 'cash', amount: 80000 }, { method: 'wallet', amount: 20000 }] }, CASH);
  assert.equal(cashbackLeft(db, pid), 38000, '50 000 − 20 000 + 8 000 новых за оплату деньгами');
  db.close();
});

test('возврат оплаты на баланс: свои деньги возвращаются первыми, кэшбэк остаётся кэшбэком, предел освобождается', () => {
  const { db, pid, svc } = earned({ spend_percent: 30 });
  deposit(db, pid, 70000);
  const b = billed(db, pid, svc, 100000);
  spend(db, b, 100000);   // 70 000 своих + 30 000 кэшбэка
  assert.equal(cashbackLeft(db, pid), 20000);
  const p = db.prepare("SELECT id FROM payments WHERE invoice_id = ? AND method = 'wallet'").get(b.id).id;
  refundPayment(db, { payment_id: p, amount: 80000, to_balance: true, reopen_balance: true }, CASH);
  assert.equal(walletBalance(db, pid), 100000);
  assert.equal(cashbackLeft(db, pid), 30000, '70 000 своих и 10 000 кэшбэка вернулись');
  refundPayment(db, { payment_id: p, to_balance: true, void_when_zero: false }, CASH);
  assert.equal(cashbackLeft(db, pid), 50000);
  assert.equal(wallet(db, pid, b.id).spendable, 100000, 'предел счёта снова свободен: 70 000 своих + 30 000 кэшбэка');
  db.close();
});

test('кэшбэк потратили, а оплату вернули: долг; возвращённый и новый кэшбэк сначала закрывает его', () => {
  const { db, pid, svc, first } = earned();
  const b = billed(db, pid, svc, 50000);
  spend(db, b, 50000);
  const cash = db.prepare("SELECT id FROM payments WHERE invoice_id = ? AND method = 'cash'").get(first.id).id;
  refundPayment(db, { payment_id: cash }, CASH);
  let w = wallet(db, pid);
  assert.equal(w.debt, 50000);
  assert.equal(w.cashback, 0);
  const bp = db.prepare("SELECT id FROM payments WHERE invoice_id = ? AND method = 'wallet'").get(b.id).id;
  refundPayment(db, { payment_id: bp, to_balance: true }, CASH);
  w = wallet(db, pid);
  assert.equal(w.debt, 0);
  assert.equal(w.balance, 0);
  assert.equal(w.cashback, 0, 'вернувшийся кэшбэк ушёл в долг');
  deposit(db, pid, 30000);
  w = wallet(db, pid);
  assert.equal(w.cashback, 0, 'депозит не называется кэшбэком');
  assert.equal(w.own, 30000);
  db.close();
});

test('чужой счёт в deposit_balance не спрашивают', () => {
  const { db, pid, first } = earned();
  const other = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Другой', 1)").run().lastInsertRowid;
  assert.throws(() => wallet(db, other, first.id), /Счёт не найден/);
  assert.ok(wallet(db, pid, first.id));
  db.close();
});

test('раскладка по нескольким счетам одной госпитализации: свои деньги целиком, кэшбэк — в общем пределе', () => {
  const { db, pid, svc } = earned({ spend_max: 25000 });
  deposit(db, pid, 30000);
  const v = visit(db, pid);
  const rows = [bill(db, v, svc, 40000), bill(db, v, svc, 40000)];
  const plan = walletPlanFor(db, pid, rows);
  assert.deepEqual(plan.map((x) => x.amount), [40000, 15000], '30 000 своих + 10 000, затем ещё 15 000 кэшбэка');
  for (const s of plan) spend(db, { id: s.invoice_id }, s.amount);
  assert.equal(cashbackLeft(db, pid), 25000);
  db.close();
});

// ---- независимая проверка денег, 2026-12-16 ------------------------------------
const walletPayment = (db, inv) => db.prepare("SELECT id FROM payments WHERE invoice_id = ? AND method = 'wallet' AND amount > 0").get(inv.id).id;
const cashPayment = (db, inv) => db.prepare("SELECT id FROM payments WHERE invoice_id = ? AND method = 'cash' AND amount > 0").get(inv.id).id;
/** Начислить пациенту кэшбэк sum (правило 10 %): счёт в десять раз больше, оплачен деньгами. */
function earn(db, pid, svc, sum) {
  const inv = billed(db, pid, svc, sum * 10);
  recordPayment(db, { invoice_id: inv.id, amount: sum * 10, method: 'cash' }, CASH);
  return inv;
}

test('оплату с баланса возвращают деньгами только в части своих денег: кэшбэк наличными не выходит', () => {
  const { db, pid, svc } = earned({ spend_percent: 30 });
  deposit(db, pid, 70000);
  const b = billed(db, pid, svc, 100000);
  spend(db, b, 100000);          // 70 000 своих + 30 000 кэшбэка
  deposit(db, pid, 200000);      // на балансе хватает настоящих денег — прежде это снимало потолок
  const p = walletPayment(db, b);
  assert.throws(() => refundPayment(db, { payment_id: p, to_balance: false }, CASH), /не больше 70000: остальное оплачено кэшбэком/);
  refundPayment(db, { payment_id: p, amount: 70000, to_balance: false, reopen_balance: true }, CASH);
  assert.throws(() => refundPayment(db, { payment_id: p, amount: 1, to_balance: false, reopen_balance: true }, CASH), /не больше 0: остальное оплачено кэшбэком/);
  refundPayment(db, { payment_id: p, to_balance: true, void_when_zero: false }, CASH);
  assert.equal(cashbackLeft(db, pid), 50000, 'кэшбэк вернулся кэшбэком');
  assert.equal(walletBalance(db, pid), 250000);
  db.close();
});

test('объединение карт: долг по кэшбэку закрывает кэшбэк второй карты, а не будущий депозит', () => {
  for (const debtorKept of [true, false]) {
    const { db, pid: debtor, svc, first } = earned({ spend_percent: 30 });
    db.prepare('UPDATE cashback_rules SET spend_percent = NULL').run();
    spend(db, billed(db, debtor, svc, 48000), 48000);
    refundPayment(db, { payment_id: cashPayment(db, first) }, CASH);
    db.prepare('UPDATE cashback_rules SET spend_percent = 30').run();
    assert.equal(wallet(db, debtor).debt, 48000);
    const rich = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Проба', 1)").run().lastInsertRowid;
    earn(db, rich, svc, 30000);
    const [keep, drop] = debtorKept ? [debtor, rich] : [rich, debtor];
    mergePatientsRpc(db, { keep_id: keep, drop_id: drop }, ADMIN);
    assert.equal(wallet(db, keep).debt, 18000);
    deposit(db, keep, 100000);
    const w = wallet(db, keep);
    assert.equal(w.balance, 82000);
    assert.equal(w.cashback, 0, 'депозит назвали кэшбэком');
    assert.equal(wallet(db, keep, billed(db, keep, svc, 100000).id).spendable, 82000);
    db.close();
  }
});

test('объединение без долга: кэшбэк обеих карт складывается', () => {
  const { db, pid, svc } = earned();
  const other = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Проба', 1)").run().lastInsertRowid;
  earn(db, other, svc, 30000);
  mergePatientsRpc(db, { keep_id: pid, drop_id: other }, ADMIN);
  assert.equal(cashbackLeft(db, pid), 80000);
  db.close();
});

test('предел визита освобождается и тогда, когда вернувшийся кэшбэк закрыл долг', () => {
  const { db, pid, svc, first } = earned({ spend_max: 20000 });
  const v = visit(db, pid);
  const b = bill(db, v, svc, 40000);
  spend(db, b, 20000);
  refundPayment(db, { payment_id: cashPayment(db, first) }, CASH);
  assert.equal(wallet(db, pid).debt, 20000);
  refundPayment(db, { payment_id: walletPayment(db, b), to_balance: true, void_when_zero: false }, CASH);
  assert.equal(wallet(db, pid).debt, 0);
  assert.equal(cashbackLeft(db, pid), 0);
  earn(db, pid, svc, 50000);
  assert.equal(wallet(db, pid, b.id).spendable, 20000, 'по этому визиту кэшбэк сейчас не потрачен');
  db.close();
});

test('потраченный кэшбэк по дням визитов — только при пределе «за визит», возвращённое не в счёт', () => {
  const { db, pid, svc } = earned({ spend_max: 15000 });
  const b = billed(db, pid, svc, 40000);
  spend(db, b, 12000);
  const day = db.prepare("SELECT date('now','localtime') d").get().d;
  assert.deepEqual(wallet(db, pid).cashback_spent_days, { [day]: 12000 });
  refundPayment(db, { payment_id: walletPayment(db, b), to_balance: true, void_when_zero: false }, CASH);
  assert.deepEqual(wallet(db, pid).cashback_spent_days, {});
  db.prepare('UPDATE cashback_rules SET spend_max = NULL').run();
  assert.equal('cashback_spent_days' in wallet(db, pid), false);
  db.close();
});

test('возврат депозита: отказ называет настоящую причину, у частичного возврата есть своя дата', () => {
  const { db, pid, svc } = earned();
  deposit(db, pid, 100000);
  const dep = db.prepare("SELECT id FROM patient_deposits WHERE kind = 'deposit'").get().id;
  assert.throws(() => refundDeposit(db, { deposit_id: dep, amount: 100000.5 }, CASH), /больше самого депозита/);
  refundDeposit(db, { deposit_id: dep, amount: 10000 }, CASH);
  const row = () => wallet(db, pid).rows.find((r) => r.id === dep);
  assert.equal(row().closed_at, null, 'депозит остаётся принятым');
  assert.match(row().refunded_at, /^\d{4}-\d{2}-\d{2}T/);
  // Кэшбэк потрачен целиком, на балансе — только депозит.
  spend(db, billed(db, pid, svc, 140000), 140000);
  deposit(db, pid, 60000);
  const dep2 = db.prepare("SELECT MAX(id) id FROM patient_deposits WHERE kind = 'deposit'").get().id;
  assert.equal(wallet(db, pid).own, 60000);
  assert.throws(() => refundDeposit(db, { deposit_id: dep2 }, CASH), /не больше 10000: пациент уже потратил кэшбэк/);
  refundDeposit(db, { deposit_id: dep2, amount: 10000 }, CASH);
  db.close();
});
