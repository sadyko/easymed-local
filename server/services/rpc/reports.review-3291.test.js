// Ревью выпуска 3.29.1 — две правки отчётов поверх REFERRAL_NET_BASE_V1 и SERVICE_REGISTRAR_V1.
//   REFERRAL_INPATIENT_VAT_V1 — строка стационара в «Рефералах»: вознаграждение уже без НДС, и
//     колонка «НДС» той же строки теперь не 0 (иначе «Сумма без НДС × ставка» ≠ вознаграждению).
//   SERVICE_REGISTRAR_NULL_V1 — «Записал услугу» у строки визита без автора — пусто, а не кассир,
//     выставивший счёт; «Регистратор» — по-прежнему автор счёта.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { runReport } from './reports.js';
import { createInvoiceForAdmission } from './billing.js';
import { today } from '../domain/day.js';

const ADMIN = { id: 9, role: 'admin', extra_roles: [] };
const objects = (r) => r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
function monthRange(db) {
  const m = today(db).slice(0, 7);
  const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
  return { from: m + '-01', to: m + '-' + String(last).padStart(2, '0') };
}

test('REFERRAL_INPATIENT_VAT_V1: стационар в «Рефералах» — НДС строки не 0, вознаграждение от суммы без НДС', () => {
  const db = openDb(':memory:'); migrate(db);
  const u = db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, is_doctor, service_rates, service_rate_default)
                        VALUES (?,?,?,?,?,?,'',0)`);
  u.run(1, 'surg', 'x', 'doctor', 'Хирург Тестов', 1);
  u.run(9, 'adm', 'x', 'admin', 'Администратор', 0);
  db.prepare("INSERT INTO services (id, name, price, tax_rate, type) VALUES (1, 'Операция', 200000, 12, 'procedure')").run();
  const cat = db.prepare("INSERT INTO referral_source_categories (name, standard_percent) VALUES ('Партнёры', 10)").run().lastInsertRowid;
  const partner = Number(db.prepare("INSERT INTO referral_sources (name, code, category_id) VALUES ('Клиника Икс', 'KX', ?)").run(cat).lastInsertRowid);
  db.prepare('UPDATE referral_sources SET inpatient_bonus_enabled = 1, inpatient_pct = 5 WHERE id = ?').run(partner);
  db.prepare("INSERT INTO patients (id, mrn, full_name, referral_source_id) VALUES (1, 'P-1', 'Пациент Один', ?)").run(partner);
  db.prepare("INSERT INTO admissions (id, admission_no, patient_id, doctor_id, status, referral_source_id) VALUES (1, 'A-1', 1, 1, 'active', ?)").run(partner);
  db.prepare(`INSERT INTO admission_services (id, admission_id, service_id, doctor_id, performer_id, quantity, unit_price, total, status, billable, performed_at)
              VALUES (1, 1, 1, 1, 1, 1, 200000, 200000, 'added', 1, ?)`).run(new Date().toISOString());
  const { invoice } = createInvoiceForAdmission(db, { admission_id: 1, admission_service_ids: [1] }, ADMIN);
  db.prepare("UPDATE invoices SET paid_amount = total_amount, status = 'paid' WHERE id = ?").run(invoice.id);
  for (const kind of ['referrals', 'referrals_detail']) {
    const row = objects(runReport(db, { kind, ...monthRange(db) }, ADMIN)).find((o) => o['Где'] === 'Стационар');
    assert.ok(row, kind + ': нет строки стационара');
    assert.equal(row['Вознаграждение'], 8800, kind + ': 5 % от 176 000');
    assert.equal(row['НДС'], 24000, kind + ': колонка «НДС» строки стационара — 0, а вознаграждение уже без НДС');
  }
});

test('SERVICE_REGISTRAR_NULL_V1: строка визита без автора — «Записал услугу» пусто, «Регистратор» — автор счёта', () => {
  const db = openDb(':memory:'); migrate(db);
  const u = db.prepare('INSERT INTO users (id, username, password_hash, role, full_name, is_doctor) VALUES (?,?,?,?,?,?)');
  u.run(1, 'adm', 'x', 'admin', 'Администратор', 0);
  u.run(3, 'cash', 'x', 'cashier', 'Кассир Тестов', 0);
  u.run(4, 'doc', 'x', 'doctor', 'Врач Тестов', 1);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10, 'Пациент Тест')").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (20, 'УЗИ', 100000)").run();
  db.prepare("INSERT INTO visits (id, patient_id, doctor_id, visit_date, status, created_by) VALUES (30, 10, 4, '2026-11-20', 'arrived', NULL)").run();
  db.prepare(`INSERT INTO invoices (id, invoice_number, visit_id, patient_id, subtotal, total_amount, paid_amount, status, created_by, created_at, paid_at)
              VALUES (40, 'INV-1', 30, 10, 100000, 100000, 100000, 'paid', 3, '2026-11-20T08:00:00Z', '2026-11-20T08:05:00Z')`).run();
  db.prepare("INSERT INTO invoice_items (id, invoice_id, service_id, description, quantity, unit_price, total) VALUES (50, 40, 20, 'УЗИ', 1, 100000, 100000)").run();
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, doctor_id, quantity, unit_price, total, status, invoice_item_id, created_by)
              VALUES (60, 30, 20, 4, 1, 100000, 100000, 'completed', 50, NULL)`).run();
  const row = objects(runReport(db, { kind: 'total_revenue', from: '2026-11-01', to: '2026-11-30' }, ADMIN))[0];
  assert.equal(row['Регистратор'], 'Кассир Тестов');
  assert.equal(row['Записал услугу'], '', 'кассир показан как тот, кто записал услугу');
});
