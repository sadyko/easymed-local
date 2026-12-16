// PAYER_BILLS_V1 (владелец 2026-12-16) — СЧЕТА СТРАХОВЫХ И КОМПАНИЙ: СПИСОК И ОПЛАТА МНОГИХ СРАЗУ.
//
// «Insurer sends for many bills together»: страховая присылает одно перечисление за много
// счетов. Счёт плательщику в «Приём оплат» не попадает (COVERAGE_SPLIT_V1: с пациента эти
// деньги не берут), и отметить его оплаченным можно было только по одному из окна визита — и
// то в смену кассира, которой этих денег никто не приносил. Поэтому счета страховых навсегда
// оставались «Не оплачен», а бонус за направление по ним — 0 (reports.js referralPayFactor).
//
//   payer_bills        — список с фильтрами. Только чтение.
//   payer_bills_pay    — отметить счета ОДНОГО плательщика оплаченными: каждый — на весь
//                        остаток, способом «Перевод», одной транзакцией (все или ни один).
//   payer_bills_unpay  — снять отметку, поставленную по ошибке.
//
// МИМО СМЕНЫ. payments.shift_id пуст: банковское перечисление в ящик не попадает, и сверка
// смены о нём знать не должна. В отчётах за день поступления это обычный приход «Перевод».
//
// СНЯТИЕ — НЕ ВОЗВРАТ. Деньги никуда не выходили, ошиблась отметка. Отрицательный платёж
// здесь навредил бы: доля врача и бонус считают его возвратом и урезают начисление
// (PAY_REFUND_V1), а счёт после снятия обязан стать ровно таким, каким был. Поэтому
// платёж-отметка удаляется, а кто, когда и почему — в журнале счёта. Снимается только то,
// что поставлено отметкой (payments.payer_doc, мигр. 303); обычный платёж — возвратом.
import { rpcT } from '../server-message.js';
import { hasAnyRole } from '../roles.js';
import { today, localDate, localRangeWhere } from '../domain/day.js';
import { invoiceStatusFor, idemReplay, idemRemember, outstandingWhere } from '../domain/money.js';
import { likeContains, patientMatchSql } from './cashier.js';
import { RpcError, assertOwnBuilding, lineAudit, releaseWholeInvoice } from './billing.js';

const ROLES = ['admin', 'cashier'];   // те же, что принимают оплату (billing.js PAYMENT_ROLES)
const MAX_ROWS = 1000;
const MAX_IDS = 1000;
const STATES = ['open', 'paid', 'all'];
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const round2 = (n) => Math.round(n * 100) / 100;
const isId = (v) => Number.isInteger(v) && v > 0;

// Живой счёт плательщику своего здания. payer_id между зданиями не ездит (journal.js), но
// правило названо явно: чужой счёт отсюда не отмечают.
const PAYER_BILL = "i.payer_id IS NOT NULL AND i.sync_origin IS NULL AND i.status NOT IN ('void', 'refunded')";
const OPEN = `(${outstandingWhere('i.status')} AND i.total_amount > i.paid_amount)`;

function requireDesk(user) {
  if (!hasAnyRole(user, ROLES)) throw new RpcError('Счета страховых и компаний ведёт касса — вашей роли это действие недоступно.', 403);
}

/** 'ГГГГ-ММ-ДД' настоящего дня или null. */
function dayArg(db, v) {
  const s = String(v == null ? '' : v);
  if (!YMD_RE.test(s)) return null;
  return db.prepare('SELECT date(?) d').get(s).d === s ? s : null;
}

export function payerBills(db, args, user) {
  requireDesk(user);
  const a = args || {};
  // Плашка кассы: сколько ждут оплаты всего — от фильтров списка не зависит. brief — только она
  // (касса перечитывается часто, а список открыт редко).
  const open = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(i.total_amount - i.paid_amount), 0) s FROM invoices i WHERE ${PAYER_BILL} AND ${OPEN}`).get();
  const chip = { open: { n: open.n, sum: round2(open.s) } };
  if (a.brief === true) return { ...chip, any: db.prepare(`SELECT 1 FROM invoices i WHERE ${PAYER_BILL} LIMIT 1`).get() !== undefined };
  const state = a.status == null || a.status === '' ? 'open' : String(a.status);
  if (!STATES.includes(state)) throw new RpcError('Состояние счёта указано неверно.', 400);
  const bound = (v) => {
    if (v == null || v === '') return null;
    const d = dayArg(db, v);
    if (!d) throw new RpcError('Период указан неверно.', 400);
    return d;
  };
  const from = bound(a.from);
  const to = bound(a.to);
  if (from && to && to < from) throw new RpcError('Период указан неверно: «по» раньше «с».', 400);

  const where = [PAYER_BILL];
  const params = [];
  if (state === 'open') where.push(OPEN);
  else if (state === 'paid') where.push("i.status = 'paid'");
  if (a.payer_id != null && a.payer_id !== '') {
    if (!isId(a.payer_id)) throw new RpcError('Плательщик указан неверно.', 400);
    where.push('i.payer_id = ?'); params.push(a.payer_id);
  }
  const range = localRangeWhere('i.created_at', from, to);
  where.push(range.sql); params.push(...range.params);
  const q = String(a.q == null ? '' : a.q).trim().slice(0, 80);
  if (q) {
    // Номер счёта, номер полиса и пациент — ФИО, карта, телефон — тем же правилом, что вся касса.
    const like = likeContains(q);
    const pt = patientMatchSql(q);
    where.push(`(i.invoice_number LIKE ? ESCAPE '\\' OR lower_uni(COALESCE(pt.insurance_policy_number, '')) LIKE lower_uni(?) ESCAPE '\\' OR ${pt.sql})`);
    params.push(like, like, ...pt.params);
  }
  const FROM = `FROM invoices i
      JOIN patients pt ON pt.id = i.patient_id
      JOIN payers py ON py.id = i.payer_id
      LEFT JOIN payer_policies pp ON pp.id = i.payer_policy_id
     WHERE ${where.join(' AND ')}`;
  const rows = db.prepare(`
    SELECT i.id, i.invoice_number, i.created_at, i.visit_id, i.status, i.paid_at,
           i.subtotal, i.discount_amount, i.total_amount, i.paid_amount, i.discount_note,
           i.payer_id, py.name AS payer_name, py.kind AS payer_kind,
           pp.name AS policy_name, i.policy_percent,
           i.patient_id, pt.full_name AS patient_name, pt.mrn AS mrn, pt.insurance_policy_number,
           (SELECT group_concat(x.description, ' · ') FROM (SELECT ii.description FROM invoice_items ii WHERE ii.invoice_id = i.id ORDER BY ii.id) x) AS services,
           (SELECT p.payer_doc FROM payments p WHERE p.invoice_id = i.id AND p.payer_doc IS NOT NULL ORDER BY p.id DESC LIMIT 1) AS payer_doc
      ${FROM}
     ORDER BY i.created_at DESC, i.id DESC
     LIMIT ${MAX_ROWS + 1}`).all(...params);
  const t = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(i.subtotal), 0) subtotal, COALESCE(SUM(i.discount_amount), 0) discount,
                               COALESCE(SUM(i.total_amount), 0) total, COALESCE(SUM(MAX(i.total_amount - i.paid_amount, 0)), 0) balance ${FROM}`).get(...params);
  const payers = db.prepare(`SELECT py.id, py.name, py.kind FROM payers py
                              WHERE EXISTS (SELECT 1 FROM invoices i WHERE i.payer_id = py.id AND ${PAYER_BILL}) ORDER BY lower_uni(py.name), py.id`).all();
  return {
    status: state, from, to, q,
    rows: rows.slice(0, MAX_ROWS).map((r) => ({
      ...r, balance: round2(Math.max(0, r.total_amount - r.paid_amount)), marked: r.payer_doc != null,
    })),
    truncated: rows.length > MAX_ROWS,
    totals: { n: t.n, subtotal: round2(t.subtotal), discount: round2(t.discount), total: round2(t.total), balance: round2(t.balance) },
    ...chip,
    payers, any: payers.length > 0,
  };
}

function idsArg(args) {
  const ids = args && args.invoice_ids;
  if (!Array.isArray(ids) || ids.length === 0) throw new RpcError('Не отмечено ни одного счёта.', 400);
  if (!ids.every(isId)) throw new RpcError('Счёт указан неверно.', 400);
  if (new Set(ids).size !== ids.length) throw new RpcError('Один и тот же счёт отмечен дважды.', 400);
  if (ids.length > MAX_IDS) throw rpcT(RpcError, 'За один раз — не больше {n} счетов.', { n: MAX_IDS }, 400);
  return ids;
}

function loadBill(db, id) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
  if (!inv) throw rpcT(RpcError, 'Счёт №{id} не найден.', { id }, 400);
  assertOwnBuilding(db, inv, 'Счёт');
  const no = inv.invoice_number || ('#' + inv.id);
  if (inv.payer_id == null) throw rpcT(RpcError, 'Счёт {no} выставлен пациенту — его оплату принимают в «Приёме оплат».', { no }, 400);
  if (inv.status === 'void' || inv.status === 'refunded') throw rpcT(RpcError, 'Счёт {no} отменён.', { no }, 400);
  return { inv, no };
}

export function payerBillsPay(db, args, user) {
  requireDesk(user);
  { const seen = idemReplay(db, 'payer_bills_pay', args); if (seen) return seen; }
  const ids = idsArg(args);
  const day = dayArg(db, args.paid_on);
  if (!day) throw new RpcError('День поступления денег указан неверно.', 400);
  const now = today(db);
  if (day > now) throw new RpcError('День поступления денег — в будущем.', 400);
  const doc = String(args.doc == null ? '' : args.doc).trim().slice(0, 60);
  const expected = args.expected_total;
  if (expected !== undefined && expected !== null && !Number.isFinite(expected)) throw new RpcError('Сумма счетов указана неверно.', 400);

  const run = db.transaction(() => {
    let payer = null;
    let sum = 0;
    const bills = ids.map((id) => {
      const { inv, no } = loadBill(db, id);
      if (payer !== null && payer !== inv.payer_id) throw new RpcError('Отмечены счета разных плательщиков — одно перечисление приходит от одного.', 400);
      payer = inv.payer_id;
      const balance = round2(inv.total_amount - inv.paid_amount);
      if (!(balance > 0)) throw rpcT(RpcError, 'Счёт {no} уже оплачен.', { no }, 409);
      const issued = db.prepare(`SELECT ${localDate('?')} d`).get(inv.created_at).d;
      if (issued && day < issued) throw rpcT(RpcError, 'Счёт {no} выставлен позже этого дня: деньги за него не могли прийти раньше.', { no }, 400);
      sum = round2(sum + balance);
      return { inv, balance };
    });
    // Сумма, которую человек видел в окне и сверил с выпиской банка.
    if (expected !== undefined && expected !== null && Math.abs(expected - sum) > 0.005) {
      throw new RpcError('Суммы счетов изменились, пока окно было открыто — обновите список и проверьте ещё раз.', 409);
    }
    // Сегодня — сейчас; прошлый день — его полдень по местному времени.
    const at = day === now
      ? db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') t").get().t
      : db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', ?, 'utc') t").get(day + ' 12:00:00').t;
    const insert = db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes, paid_at, payer_doc) VALUES (?, ?, 'transfer', ?, NULL, ?, ?, ?)");
    const settle = db.prepare("UPDATE invoices SET paid_amount = ?, status = 'paid', paid_at = ? WHERE id = ?");
    for (const { inv, balance } of bills) {
      insert.run(inv.id, balance, user.id, 'Перечисление плательщика' + (doc ? ' · № ' + doc : ''), at, doc);
      settle.run(round2(inv.paid_amount + balance), at, inv.id);
      releaseWholeInvoice(db, inv.id);
      lineAudit(db, { inv, visitId: inv.visit_id, action: 'payer_paid', fromStatus: inv.status, toStatus: 'paid', amount: balance,
        notes: 'Плательщик перечислил ' + balance + ' сум, день поступления ' + day + (doc ? ', документ № ' + doc : '') }, user);
    }
    return idemRemember(db, 'payer_bills_pay', args, user, { n: bills.length, sum, paid_on: day, doc });
  });
  return run.immediate();
}

export function payerBillsUnpay(db, args, user) {
  requireDesk(user);
  { const seen = idemReplay(db, 'payer_bills_unpay', args); if (seen) return seen; }
  const ids = idsArg(args);
  const reason = String((args && args.reason) || '').trim().slice(0, 300);
  if (!reason) throw new RpcError('Укажите причину — она останется в журнале счёта.', 400);

  const run = db.transaction(() => {
    let sum = 0;
    for (const id of ids) {
      const { inv, no } = loadBill(db, id);
      const marks = db.prepare('SELECT * FROM payments WHERE invoice_id = ? AND payer_doc IS NOT NULL ORDER BY id').all(id);
      if (!marks.length) throw rpcT(RpcError, 'У счёта {no} нет отметки об оплате. Обычный платёж возвращают через «Возврат».', { no }, 400);
      if (db.prepare('SELECT 1 FROM payments WHERE invoice_id = ? AND amount < 0 LIMIT 1').get(id)) {
        throw rpcT(RpcError, 'По счёту {no} уже был возврат — отметку не снять.', { no }, 409);
      }
      const marked = round2(marks.reduce((s, p) => s + p.amount, 0));
      db.prepare('DELETE FROM payments WHERE invoice_id = ? AND payer_doc IS NOT NULL').run(id);
      const left = round2(db.prepare('SELECT COALESCE(SUM(amount), 0) s FROM payments WHERE invoice_id = ?').get(id).s);
      // Счёт был «в долг» до отметки — долгом и остаётся (DEBT_STICKY_V2).
      const was = db.prepare("SELECT from_status f FROM invoice_audit_log WHERE invoice_id = ? AND action = 'payer_paid' ORDER BY id DESC LIMIT 1").get(id);
      const status = invoiceStatusFor(inv.total_amount, left, was ? was.f : null);
      db.prepare('UPDATE invoices SET paid_amount = ?, status = ?, paid_at = NULL WHERE id = ?').run(left, status, id);
      const docs = marks.map((p) => p.payer_doc).filter(Boolean).join(', ');
      lineAudit(db, { inv, visitId: inv.visit_id, action: 'payer_unpaid', fromStatus: inv.status, toStatus: status, amount: marked, reason,
        notes: 'Снята отметка об оплате плательщиком: ' + marked + ' сум' + (docs ? ', документ № ' + docs : '') }, user);
      sum = round2(sum + marked);
    }
    return idemRemember(db, 'payer_bills_unpay', args, user, { n: ids.length, sum });
  });
  return run.immediate();
}
