// REC_CLOSE_ON_BILL_V1 — рекомендация врача закрывается, когда её услугу выставили в счёт,
// через какую бы дверь строка ни пришла (запись на сегодня, заготовка CRM, «Быстрая
// регистрация»). Ревью 3.29.1: запись + рекомендация на ту же услугу давали два счёта —
// второй на следующем визите, где открытая рекомендация снова стояла отмеченной.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startCrmApp, localDay, at } from '../../test-helpers/crm-unify-app.js';
import { createInvoiceForVisit } from '../rpc/billing.js';
import { closeRecommendationsForLines } from './recommendation-close.js';

const REGISTRAR = { id: 1, role: 'admin', full_name: 'Администратор' };

function visitWithLine(db, { serviceId = 30, createdAt = null } = {}) {
  const vid = Number(db.prepare('INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (77, 10, ?, ?)')
    .run(at(localDay(0), 10), 'arrived').lastInsertRowid);
  const vs = Number(db.prepare(`INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by${createdAt ? ', created_at' : ''})
                                VALUES (?, ?, 10, 1, 100000, 100000, 'added', 'primary', 1${createdAt ? ', ?' : ''})`)
    .run(vid, serviceId, ...(createdAt ? [createdAt] : [])).lastInsertRowid);
  return { vid, vs };
}
function recommend(db, { patientId = 77, serviceId = 30, createdAt, status = 'pending' } = {}) {
  return Number(db.prepare(`INSERT INTO recommended_services (patient_id, service_id, recommended_by, status, created_at)
                            VALUES (?, ?, 10, ?, ?)`).run(patientId, serviceId, status, createdAt).lastInsertRowid);
}
const rec = (db, id) => db.prepare('SELECT status, closed_at, visit_service_id FROM recommended_services WHERE id = ?').get(id);

test('запись на сегодня, рекомендация написана позже записи: счёт закрывает рекомендацию без связи со строкой', async () => {
  const t = await startCrmApp();
  try {
    const { vid, vs } = visitWithLine(t.db, { createdAt: '2026-01-01T08:00:00Z' });   // запись заведена раньше
    const r = recommend(t.db, { createdAt: '2026-01-02T08:00:00Z' });
    createInvoiceForVisit(t.db, { visit_id: vid, visit_service_ids: [vs] }, REGISTRAR);
    const after = rec(t.db, r);
    assert.equal(after.status, 'done', 'оформленная рекомендация осталась открытой — на следующем визите её выставят второй раз');
    assert.ok(after.closed_at);
    assert.equal(after.visit_service_id, null, 'рекомендация моложе строки причиной строки не была');
    const line = t.db.prepare('SELECT referred_by_source_id FROM visit_services WHERE id = ?').get(vs);
    assert.equal(line.referred_by_source_id, null, 'направившего ставит только attach — деньги не меняются');
  } finally { t.close(); }
});

test('рекомендация старше строки: закрывается этой строкой (связь — как у attach)', async () => {
  const t = await startCrmApp();
  try {
    const r = recommend(t.db, { createdAt: '2026-01-01T08:00:00Z' });
    const { vid, vs } = visitWithLine(t.db, { createdAt: '2026-01-02T08:00:00Z' });
    createInvoiceForVisit(t.db, { visit_id: vid, visit_service_ids: [vs] }, REGISTRAR);
    assert.deepEqual({ ...rec(t.db, r), closed_at: null }, { status: 'done', closed_at: null, visit_service_id: vs });
  } finally { t.close(); }
});

test('одна строка закрывает одну рекомендацию; чужая услуга, чужой пациент и убранная — не трогаются', async () => {
  const t = await startCrmApp();
  try {
    const r1 = recommend(t.db, { createdAt: '2026-01-01T08:00:00Z' });
    const r2 = recommend(t.db, { createdAt: '2026-01-01T09:00:00Z' });
    t.db.prepare("INSERT INTO patients (id, full_name) VALUES (78, 'Пациент Второй')").run();
    const other = recommend(t.db, { patientId: 78, createdAt: '2026-01-01T08:00:00Z' });
    const lab = recommend(t.db, { serviceId: 40, createdAt: '2026-01-01T08:00:00Z' });
    const gone = recommend(t.db, { createdAt: '2025-12-01T08:00:00Z', status: 'cancelled' });
    const { vid, vs } = visitWithLine(t.db, { createdAt: '2026-01-02T08:00:00Z' });
    createInvoiceForVisit(t.db, { visit_id: vid, visit_service_ids: [vs] }, REGISTRAR);
    assert.equal(rec(t.db, r1).status, 'done', 'закрывается самая старая');
    assert.equal(rec(t.db, r2).status, 'pending', 'вторая рекомендация — второй строке');
    assert.equal(rec(t.db, other).status, 'pending');
    assert.equal(rec(t.db, lab).status, 'pending');
    assert.equal(rec(t.db, gone).status, 'cancelled');
  } finally { t.close(); }
});

test('строка, уже закрывшая рекомендацию экраном (attach), вторую не закрывает; повтор — без изменений', async () => {
  const t = await startCrmApp();
  try {
    const { vs } = visitWithLine(t.db, { createdAt: '2026-01-02T08:00:00Z' });
    const attached = recommend(t.db, { createdAt: '2026-01-01T08:00:00Z' });
    t.db.prepare("UPDATE recommended_services SET status = 'done', closed_at = '2026-01-02T08:00:00Z', visit_service_id = ? WHERE id = ?").run(vs, attached);
    const open = recommend(t.db, { createdAt: '2026-01-01T09:00:00Z' });
    assert.deepEqual(closeRecommendationsForLines(t.db, [vs]), []);
    assert.equal(rec(t.db, open).status, 'pending');
  } finally { t.close(); }
});

test('отменённая строка рекомендацию не закрывает', async () => {
  const t = await startCrmApp();
  try {
    const r = recommend(t.db, { createdAt: '2026-01-01T08:00:00Z' });
    const { vs } = visitWithLine(t.db, { createdAt: '2026-01-02T08:00:00Z' });
    t.db.prepare("UPDATE visit_services SET status = 'cancelled' WHERE id = ?").run(vs);
    assert.deepEqual(closeRecommendationsForLines(t.db, [vs]), []);
    assert.equal(rec(t.db, r).status, 'pending');
  } finally { t.close(); }
});
