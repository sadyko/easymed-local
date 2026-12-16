// INSURANCE_POLICY_V1 — программа страховой на счёте плательщика: покрытие 85 % — скидка 15 %
// для страховой на услуги, которые платит она. Пример владельца: счёт 100 000, две услуги по
// 50 000 — покрытая 42 500, вторую пациент платит целиком.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { RPC } from './index.js';

const registrar = { id: 1, role: 'registrar' };
const cashier = { id: 2, role: 'cashier' };
const admin = { id: 3, role: 'admin' };

function seed({ tax = 0, own = 10 } = {}) {
  const db = openDb(':memory:');
  migrate(db);
  for (const [id, u, role] of [[1, 'reg1', 'registrar'], [2, 'kassa1', 'cashier'], [3, 'boss1', 'admin'], [4, 'doc1', 'doctor']]) {
    db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (?, ?, 'x', ?, ?)").run(id, u, role, 'Сотрудник ' + id);
  }
  db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (7,'Страховая','insurance',1),(8,'Завод','b2b',1)").run();
  const pol = db.prepare('INSERT INTO payer_policies (id, name, payer_id, coverage_percent, active) VALUES (?,?,?,?,?)');
  pol.run(71, 'Стандарт', 7, 85, 1);
  pol.run(72, 'Полная', 7, 100, 1);
  pol.run(73, 'Без процента', 7, 0, 1);
  pol.run(74, 'Выключенная', 7, 85, 0);
  pol.run(81, 'Договор завода', 8, 90, 1);
  db.prepare("INSERT INTO services (id, name, price, tax_rate, active) VALUES (10,'Консультация',50000,?,1),(11,'УЗИ',50000,?,1),(12,'Анализ',33333,0,1),(13,'ЭКГ',33333,0,1)").run(tax, tax);
  db.prepare("INSERT INTO referral_sources (id, name, reward_mode, own_percent) VALUES (500,'Партнёр','own',?)").run(own);
  db.prepare("INSERT INTO patients (id, mrn, full_name, payer_id, payer_policy_id) VALUES (1,'P-1','Проба Один',7,71)").run();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status, referral_source_id) VALUES (1,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'),'scheduled',500)").run();
  const add = (sid, price) => Number(db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (1,?,4,1,?,?,'added')").run(sid, price, price).lastInsertRowid);
  return { db, vs: [add(10, 50000), add(11, 50000), add(12, 33333)], add };
}
const bill = (db, ids, extra = {}, user = registrar) => RPC.create_invoice_for_visit(db, { visit_id: 1, visit_service_ids: ids, ...extra }, user);
const item = (db, invId) => db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id').all(invId);

test('пример владельца: 50 000 у страховой — 42 500, вторая услуга пациенту — 50 000', () => {
  const { db, vs } = seed();
  const ins = bill(db, [vs[0]], { payer_id: 7, payer_policy_id: 71, discount_amount: 0 }).invoice;
  const pat = bill(db, [vs[1]]).invoice;
  assert.deepEqual([ins.subtotal, ins.discount_amount, ins.total_amount], [50000, 7500, 42500], 'полная цена, скидка и итог — каждая своим числом');
  assert.deepEqual([pat.subtotal, pat.discount_amount, pat.total_amount], [50000, 0, 50000], 'счёт пациента не изменился');
  assert.equal(ins.payer_policy_id, 71);
  assert.equal(ins.policy_percent, 85);
  assert.equal(ins.status, 'unpaid', 'счёт страховой — её долг');
  assert.equal(ins.discount_note, 'Программа «Стандарт» — покрытие 85%: скидка плательщику 15%');
  const [it] = item(db, ins.id);
  assert.deepEqual([it.total, it.discount_amount, it.discount_rate, it.discount_doctor_share], [50000, 7500, 15, 1]);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id = ?').get(vs[0]).status, 'queued', 'покрытая услуга в очереди сразу');
  assert.equal(pat.payer_policy_id, null);
});

test('без программы счёт плательщику — полная цена, как раньше', () => {
  const { db, vs } = seed();
  const a = bill(db, [vs[0]], { payer_id: 7 }).invoice;   // прежний экран о программе не знает
  const b = bill(db, [vs[1]], { payer_id: 7, payer_policy_id: null }).invoice;
  for (const inv of [a, b]) {
    assert.equal(inv.total_amount, 50000);
    assert.equal(inv.discount_amount, 0);
    assert.equal(inv.payer_policy_id, null);
    assert.equal(inv.policy_percent, null);
    assert.equal(inv.discount_note, null);
  }
});

test('100 % — без скидки; процент не указан — тоже без скидки, а не бесплатно', () => {
  const { db, vs } = seed();
  const full = bill(db, [vs[0]], { payer_id: 7, payer_policy_id: 72 }).invoice;
  assert.deepEqual([full.discount_amount, full.total_amount, full.payer_policy_id, full.policy_percent], [0, 50000, 72, 100]);
  const none = bill(db, [vs[1]], { payer_id: 7, payer_policy_id: 73 }).invoice;
  assert.deepEqual([none.discount_amount, none.total_amount, none.payer_policy_id, none.policy_percent], [0, 50000, 73, null]);
  assert.equal(none.status, 'unpaid');
  assert.equal(none.discount_note, null);
});

test('программа — своя, действующая и только на счёте плательщика', () => {
  const { db, vs } = seed();
  assert.throws(() => bill(db, [vs[0]], { payer_id: 7, payer_policy_id: 81 }), /другого плательщика/);
  assert.throws(() => bill(db, [vs[0]], { payer_id: 7, payer_policy_id: 74 }), /выключена/);
  assert.throws(() => bill(db, [vs[0]], { payer_id: 7, payer_policy_id: 999 }), /не найдена/);
  for (const bad of [0, -1, 1.5, '71', {}]) assert.throws(() => bill(db, [vs[0]], { payer_id: 7, payer_policy_id: bad }), /Программа указана неверно/, JSON.stringify(bad));
  assert.throws(() => bill(db, [vs[0]], { payer_policy_id: 71 }), /только на счёт плательщика/);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM invoices').get().c, 0, 'отказ ничего не записал');
  assert.throws(() => bill(db, [vs[0]], { payer_policy_id: 71 }, { id: 4, role: 'doctor' }), (e) => e.status >= 400);
});

test('копейки: скидка — построчно до 0,01, итог сходится со строками', () => {
  const { db, vs } = seed();
  const inv = bill(db, vs, { payer_id: 7, payer_policy_id: 71 }).invoice;
  const rows = item(db, inv.id);
  assert.deepEqual(rows.map((r) => r.discount_amount), [7500, 7500, 4999.95]);
  const sum = (k) => Math.round(rows.reduce((s, r) => s + r[k], 0) * 100) / 100;
  assert.equal(inv.discount_amount, sum('discount_amount'));
  assert.equal(inv.total_amount, Math.round((inv.subtotal - inv.discount_amount) * 100) / 100);
});

test('скидка пациента на счёт страховой не ложится, скидка программы — одна', () => {
  const { db, vs } = seed();
  const cat = Number(db.prepare("INSERT INTO patient_categories (name, discount_percent, active) VALUES ('Своя', 20, 1)").run().lastInsertRowid);
  db.prepare('UPDATE patients SET category_id = ? WHERE id = 1').run(cat);
  const ins = bill(db, [vs[0]], { payer_id: 7, payer_policy_id: 71, discount_amount: 5000 }).invoice;
  assert.equal(ins.discount_amount, 7500, 'сверх программы ничего не добавлено');
  const pat = bill(db, [vs[1]]).invoice;
  assert.equal(pat.discount_amount, 10000, 'у счёта пациента — его скидка группы');
});

test('правка программы в настройках выставленный счёт не меняет', () => {
  const { db, vs } = seed();
  const inv = bill(db, [vs[0], vs[1]], { payer_id: 7, payer_policy_id: 71 }).invoice;
  db.prepare('UPDATE payer_policies SET coverage_percent = 50 WHERE id = 71').run();
  // Регистратура меняет услугу в неоплаченном счёте: новая строка — по проценту СЧЁТА.
  const out = RPC.change_unpaid_service(db, { visit_service_id: vs[1], new_service_id: 13 }, admin);
  assert.deepEqual([out.invoice.subtotal, out.invoice.discount_amount], [83333, 12499.95]);
  const rows = item(db, inv.id);
  assert.deepEqual(rows.map((r) => r.discount_rate), [15, 15]);
  // Убрали строку — скидка оставшейся не сдвинулась.
  const left = RPC.remove_unpaid_service(db, { visit_service_id: vs[1] }, admin);
  assert.deepEqual([left.invoice.subtotal, left.invoice.discount_amount, left.invoice.total_amount], [50000, 7500, 42500]);
});

test('строка пакета: скидка программы — от цены в пакете', () => {
  const { db, vs } = seed();
  // Цена в пакете записана на строке при записи (мигр. 244): 50 000 → 40 000.
  const pkg = Number(db.prepare("INSERT INTO service_templates (name, service_ids, discount_percent, active, is_package) VALUES ('Пакет', '[10]', 20, 1, 1)").run().lastInsertRowid);
  db.prepare('UPDATE visit_services SET package_id = ?, package_full = 50000, package_price = 40000 WHERE id = ?').run(pkg, vs[0]);
  const inv = bill(db, [vs[0]], { payer_id: 7, payer_policy_id: 71 }).invoice;
  assert.deepEqual([inv.subtotal, inv.discount_amount, inv.total_amount], [50000, 16000, 34000]);
  // Другая услуга — уже не услуга пакета: остаётся только скидка программы.
  const out = RPC.change_unpaid_service(db, { visit_service_id: vs[0], new_service_id: 13 }, admin);
  assert.deepEqual([out.invoice.subtotal, out.invoice.discount_amount, out.invoice.total_amount], [33333, 4999.95, 28333.05]);
});

test('доля врача и бонус за направление — от суммы после скидки и НДС', () => {
  const { db, vs } = seed({ tax: 12 });
  db.prepare("UPDATE users SET service_rates = ? WHERE id = 4").run(JSON.stringify([{ service_id: 10, pct: 40 }]));
  const inv = bill(db, [vs[0]], { payer_id: 7, payer_policy_id: 71 }).invoice;
  db.prepare("UPDATE visit_services SET status = 'completed' WHERE id = ?").run(vs[0]);
  db.prepare("UPDATE invoices SET status = 'paid', paid_amount = total_amount, paid_at = created_at WHERE id = ?").run(inv.id);
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id) VALUES (?, 42500, 'transfer', 2)").run(inv.id);
  const day = new Date(); const ymd = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const rep = RPC.run_report(db, { kind: 'referrals_detail', from: ymd, to: ymd }, admin);
  const text = JSON.stringify(rep);
  // 42 500 − 12 % = 37 400; бонус 10 % = 3 740.
  assert.ok(/\b3740\b/.test(text), 'бонус 10 % — 3 740, а не 5 000: ' + text.slice(0, 400));
  // Врач — 40 % от тех же 37 400 = 14 960; в строке отчёта видны полная цена и скидка.
  const pay = RPC.doctor_pay_summary(db, { doctor_id: 4, from: ymd, to: ymd }, admin);
  assert.deepEqual(pay.lines.map((l) => [l.amount, l.discount, l.tax, l.net, l.pct, l.fee]), [[50000, 7500, 5100, 37400, 40, 14960]]);
  assert.equal(pay.total, 14960);
});

test('программу счёта читает экран, а записать её через /api/db нельзя', async () => {
  const { REGISTRY } = await import('../../db/schema-registry.js');
  for (const c of ['payer_policy_id', 'policy_percent']) assert.ok(REGISTRY.invoices.read.columns.includes(c), c);
  assert.deepEqual(REGISTRY.invoices.write.insert.roles, []);
  assert.ok(cashier);
});
