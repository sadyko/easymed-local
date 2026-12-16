// DEPOSIT_V1 — предоплата пациента: регистратура заводит, касса принимает.
//
// Депозит НЕ выручка. Пациент вносит деньги вперёд, услуга ещё не оказана и
// счёт не выставлен — до момента, когда баланс уйдёт в оплату счёта, это чужие
// деньги на хранении. Поэтому здесь не создаётся ни invoices, ни payments:
// иначе дневная выручка выросла бы дважды — сначала при взносе, потом при
// списании баланса в счёт.
//
// Но в ящике деньги ЛЕЖАТ, и на закрытии смены их надо объяснить. Поэтому приём
// наличного депозита пишет строку cash_movements (kind='in'): формула ящика
// (opening_float + наличные оплаты + in − out) сходится, и X-отчёт показывает
// ровно то, что кассир пересчитает руками. Карта и перевод в ящик не попадают —
// наличных по ним не прибавилось.
//
// Статусы (колонки уже были в миграции 024):
//   pending  — регистратура завела, кассир денег ещё не взял
//   received — деньги приняты; с этого момента баланс можно тратить
//   spent / refunded — списание в счёт и возврат (существующие потоки)

import { rpcT } from '../server-message.js';   // V3120_I18N — собранные фразы переводятся на экране
import { hasAnyRole } from '../roles.js';
import { ensureOpenShift } from './cashier.js';
// BRANCH_MONEY_NUMBER_V1 — буква здания для номера депозита. Импорт из
// billing.js, а не своя копия: номер депозита СТАНОВИТСЯ номером счёта (см.
// acceptDeposit ниже), то есть попадает в тот же UNIQUE-индекс, и правило
// уникальности у них обязано быть буквально одно.
import { branchLetter, assertOwnBuilding } from './billing.js';
// DEPOSIT_WALLET_V1 — формула баланса одна на весь сервер.
import { walletBalance, walletDebt, realMoney, withLedgerToken, walletParts, walletForInvoice, cashbackLeft, cashbackSpentByDay } from '../domain/wallet.js';
import { idemReplay, idemRemember } from '../domain/money.js';   // V3120_FIX — ключ повтора
import { patientDataRefusal } from '../../db/patient-data-gate.js';   // V3120_FINAL (I1)

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

const CREATE_ROLES = ['admin', 'registrar'];
const ACCEPT_ROLES = ['admin', 'cashier'];
// Тот же словарь, что у оплат (billing.js) — способ на депозите читается теми
// же экранами, что и способ на платеже.
// DEPOSIT_METHOD_BY_CASHIER_V1 — ровно три способа, те, что берёт касса у
// окошка. «Перевод» убран: депозит вносят на месте, а лишняя строка в списке
// кассира — это выбор, который потом придётся объяснять в сверке смены.
const METHODS = ['cash', 'card', 'acquiring'];
const MAX_MONEY = 1e12;

function requireRole(user, allowed) {
  if (!hasAnyRole(user, allowed)) {
    throw new RpcError('Вашей роли это действие недоступно.', 403);
  }
}
const round2 = (n) => Math.round(n * 100) / 100;
// V3120_FIX — статус депозита словами кассы в отказах.
const DEP_STATUS_RU = { pending: 'ждёт кассу', received: 'принят', refunded: 'возвращён', cancelled: 'отменён', spent: 'потрачен' };
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

// DEP-<буква здания>-<ГГ>-<00001>. Зеркалит nextInvoiceNumber (billing.js) —
// см. миграции 069 и 088.
//
// БУКВА ЗДЕСЬ ОБЯЗАТЕЛЬНА РОВНО ПОТОМУ, что приём депозита создаёт настоящий
// счёт и кладёт номер депозита в invoices.invoice_number (DEPOSIT_REVENUE_V1,
// ниже). Значит номер депозита живёт в том же уникальном индексе, что и номера
// счетов, и ездит между зданиями вместе с ними: два здания без буквы выдали бы
// одинаковый 'DEP-26-00001', и депозит соседа был бы отвергнут при приёме.
// Старые номера не переписываются — буква только у новых.
export function nextDepositNumber(db) {
  const year4 = db.prepare("SELECT strftime('%Y','now') AS y").get().y;
  const yy = year4.slice(-2);
  const letter = branchLetter(db);
  db.prepare('INSERT INTO deposit_counters (year, next_seq) VALUES (?, 1) ON CONFLICT(year) DO NOTHING').run(year4);
  const seq = db.prepare('SELECT next_seq FROM deposit_counters WHERE year = ?').get(year4).next_seq;
  db.prepare('UPDATE deposit_counters SET next_seq = next_seq + 1 WHERE year = ?').run(year4);
  return `DEP-${letter}-${yy}-${String(seq).padStart(5, '0')}`;
}

export function createDeposit(db, args, user) {
  requireRole(user, CREATE_ROLES);
  { const seen = idemReplay(db, 'create_deposit', args); if (seen) return seen; }   // V3120_FIX
  const a = args || {};

  if (!isPositiveInt(a.patient_id)) throw new RpcError('Пациент указан неверно.', 400);
  const amount = a.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > MAX_MONEY) {
    throw new RpcError('Сумма должна быть положительным числом.', 400);
  }
  // DEPOSIT_METHOD_BY_CASHIER_V1 — способ здесь НЕ выбирается и НЕ принимается,
  // даже если его прислали: регистратура денег не берёт, а чем пациент заплатит,
  // выяснится только у окошка — он передумывает по дороге. До приёма способа
  // нет (NULL), иначе список кассы обещал бы наличные, которых никто не обещал.
  const method = null;

  const run = db.transaction(() => {
    const patient = db.prepare('SELECT id, branch_id FROM patients WHERE id = ?').get(a.patient_id);
    if (!patient) throw new RpcError('Пациент не найден.', 400);

    const number = nextDepositNumber(db);
    const info = db.prepare(`
      INSERT INTO patient_deposits
        (deposit_number, patient_id, branch_id, amount, method, status, notes, created_by, created_by_name)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(number, patient.id, patient.branch_id || null, round2(amount), method,
           String(a.notes || '').slice(0, 500), user.id, String(user.full_name || user.username || ''));

    return idemRemember(db, 'create_deposit', a, user, { deposit: db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(info.lastInsertRowid) });
  });

  return run();
}

export function acceptDeposit(db, args, user) {
  requireRole(user, ACCEPT_ROLES);
  const a = args || {};
  if (!isPositiveInt(a.deposit_id)) throw new RpcError('Депозит указан неверно.', 400);

  const run = db.transaction(() => {
    const dep = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(a.deposit_id);
    if (!dep) throw new RpcError('Депозит не найден.', 400);
    // CASHBACK_DEBT_V1 (владелец, 2026-09-27, B3) — долг по кэшбэку закрывают
    // новые деньги пациента: принятый депозит сначала гасит его. Касса видит
    // долг в окне приёма, а ответ называет, сколько долга закрыто.
    const debtBefore = walletDebt(db, dep.patient_id);
    if (dep.status !== 'pending') {
      throw rpcT(RpcError, 'Депозит уже {status} — принять его нельзя.', { status: DEP_STATUS_RU[dep.status] || dep.status }, 400);
    }
    // DEPOSIT_METHOD_BY_CASHIER_V1 — способ называет ТОТ, КТО ВЗЯЛ ДЕНЬГИ.
    // Молчаливой подстановки 'cash' здесь больше нет: она означала, что «Принять»
    // одним щелчком записывало наличные, и ящик расходился с тем, что кассир
    // действительно взял. Ошибиться дороже, чем спросить.
    const method = a.method;
    if (method === undefined || method === null || method === '') {
      throw new RpcError('Укажите способ оплаты: наличные, карта или эквайринг.', 400);
    }
    if (!METHODS.includes(method)) throw rpcT(RpcError, 'Неизвестный способ оплаты: {method}.', { method }, 400);

    // Ре-ревью п.5 — «принят» ставит только касса (триггер мигр. 160).
    withLedgerToken(db, () => db.prepare(`
      UPDATE patient_deposits
      SET status = 'received', method = ?, received_by = ?, received_by_name = ?,
          received_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
      WHERE id = ?
    `).run(method, user.id, String(user.full_name || user.username || ''), dep.id));

    // DEPOSIT_REVENUE_V1 — деньги взяли, значит это ВЫРУЧКА, и у неё должен быть
    // документ. Приём создаёт настоящий счёт и настоящий платёж — те же таблицы,
    // что у оплаты услуг. Поэтому депозит виден в «Приёме оплат», попадает в
    // смену, в X-отчёт и в выручку без единой особой ветки в отчётах.
    //
    // Строку в cash_movements здесь больше НЕ пишем: ящик считается как
    // opening_float + наличные ПЛАТЕЖИ + внесения − изъятия, и платёж уже учтён.
    // Оставь мы обе записи — одни и те же деньги легли бы в ящик дважды.
    //
    // Номер счёта — номер депозита (DEP-…): один документ, один номер, и в
    // списке счетов сразу видно, что это предоплата, а не оплата услуг.
    ensureOpenShift(db, user);
    const shift = db.prepare("SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(user.id);
    if (!shift) throw new RpcError('Нет открытой смены — откройте смену, чтобы принять депозит.', 400);

    const amount = round2(dep.amount);
    const now = db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n;
    const invInfo = db.prepare(`
      INSERT INTO invoices
        (invoice_number, visit_id, patient_id, branch_id, subtotal, discount_amount,
         total_amount, paid_amount, status, created_by, paid_at)
      VALUES (?, NULL, ?, ?, ?, 0, ?, ?, 'paid', ?, ?)`)
      .run(dep.deposit_number, dep.patient_id, dep.branch_id || null, amount, amount, amount, user.id, now);
    const invoiceId = invInfo.lastInsertRowid;

    db.prepare(`
      INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total)
      VALUES (?, NULL, ?, 1, ?, ?)`)
      .run(invoiceId, 'Депозит (предоплата) ' + (dep.deposit_number || ''), amount, amount);

    db.prepare(`
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(invoiceId, amount, method, user.id, shift.id, 'Депозит ' + (dep.deposit_number || ''));

    db.prepare('UPDATE patient_deposits SET invoice_id = ? WHERE id = ?').run(invoiceId, dep.id);

    return {
      deposit: db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(dep.id),
      invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId),
      debt_before: debtBefore,
      debt_covered: round2(Math.min(debtBefore, amount)),
      balance: walletBalance(db, dep.patient_id),
    };
  });

  return run();
}

// Ошибка регистратуры не должна оставаться в списке кассы навсегда. Отменить
// можно только НЕ принятый депозит: за принятым уже стоят деньги в ящике, и его
// путь назад — возврат (refund), а не отмена.
export function cancelDeposit(db, args, user) {
  requireRole(user, ACCEPT_ROLES.concat(CREATE_ROLES));
  const a = args || {};
  if (!isPositiveInt(a.deposit_id)) throw new RpcError('Депозит указан неверно.', 400);

  const run = db.transaction(() => {
    const dep = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(a.deposit_id);
    if (!dep) throw new RpcError('Депозит не найден.', 400);
    if (dep.status !== 'pending') throw rpcT(RpcError, 'Отменить можно только депозит, который ждёт кассу, — этот уже {status}.', { status: DEP_STATUS_RU[dep.status] || dep.status }, 400);
    db.prepare("UPDATE patient_deposits SET status = 'cancelled', closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(dep.id);
    return { deposit: db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(dep.id) };
  });

  return run();
}

// DEPOSIT_REFUND_V1 — вернуть депозит пациенту.
//
// Депозит — чужие деньги на хранении, и забрать их пациент вправе в любой
// момент. Возврат зеркалит приём:
//   • только КАССА и только принятый (received) депозит;
//   • наличный возврат ВЫХОДИТ из ящика строкой cash_movements (kind='out') —
//     без неё смена не сойдётся при пересчёте, а деньги из ящика уже ушли;
//   • безналичный ящик не трогает: наличных в нём не убавилось.
//
// Главная защита — потолок по БАЛАНСУ, а не по сумме депозита. Часть предоплаты
// могла уже уйти в оплату услуг (строки 'spent'), и эти деньги клиника пациенту
// не должна: вернуть их значило бы отдать выручку за оказанную помощь.
export function refundDeposit(db, args, user) {
  requireRole(user, ACCEPT_ROLES);
  { const seen = idemReplay(db, 'refund_deposit', args); if (seen) return seen; }   // V3120_FIX
  const a = args || {};
  if (!isPositiveInt(a.deposit_id)) throw new RpcError('Депозит указан неверно.', 400);

  const run = db.transaction(() => {
    const dep = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(a.deposit_id);
    if (!dep) throw new RpcError('Депозит не найден.', 400);
    // DEPOSIT_WALLET_V1 — строки зачисления и списания (kind credit/spend) не
    // депозиты: у зачисления invoice_id — счёт УСЛУГИ, и возврат ниже записал
    // бы отрицательный платёж в чужой счёт.
    if ((dep.kind || 'deposit') !== 'deposit') {
      throw new RpcError('Это не депозит, а строка баланса пациента — вернуть её этой кнопкой нельзя.', 400);
    }
    if (dep.status === 'refunded' && !(Number(dep.refund_amount) < Number(dep.amount))) throw new RpcError('Депозит уже возвращён.', 400);
    if (dep.status !== 'received' && dep.status !== 'refunded') {
      throw new RpcError('Вернуть можно только принятый депозит — этот в статусе «' + dep.status + '».', 400);
    }

    // V3120_FIX (MAJOR) — ЧАСТИЧНЫЙ ВОЗВРАТ НЕ ЗАПИРАЕТ ОСТАТОК. Прежде первый
    // же возврат части ставил 'refunded', и на второй «Вернуть» отвечало
    // «Депозит уже возвращён»: пациент, забравший 30 000 из 100 000, больше
    // не мог забрать остальные 70 000 наличными. Теперь депозит остаётся
    // 'received', пока возвращено меньше суммы; refund_amount копится;
    // 'refunded' — только когда вернули всё. Баланс пациента считает
    // received как amount − refund_amount (domain/wallet.js).
    const already = round2(Number(dep.refund_amount) || 0);
    const left = round2(Number(dep.amount) - already);
    if (left <= 0) throw new RpcError('Депозит уже возвращён.', 400);
    // Сумма: по умолчанию весь невозвращённый остаток. Явную сумму проверяем как деньги.
    const raw = (a.amount === undefined || a.amount === null) ? left : a.amount;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      throw new RpcError('Сумма возврата — положительное число.', 400);
    }
    const amount = round2(raw);
    if (amount > left) {
      throw new RpcError(already > 0
        ? 'Возврат больше невозвращённого остатка депозита (' + left + ').'
        : 'Возврат больше самого депозита.', 400);
    }

    // Остаток по пациенту: принято − потрачено − уже возвращённое.
    const balance = walletBalance(db, dep.patient_id);
    // Четвёртая проверка, C1 — деньгами выдаются только настоящие деньги
    // пациента (кэшбэк не выдаётся), I1 — долг по кэшбэку называется прямо.
    const real = Math.min(balance, realMoney(db, dep.patient_id));
    const debt = walletDebt(db, dep.patient_id);
    if (amount > real) {
      if (debt > 0) {
        throw new RpcError('У пациента долг по кэшбэку ' + debt + ': кэшбэк за возвращённую оплату уже был потрачен,'
          + ' и новые деньги сначала закрывают этот долг. Вернуть сейчас можно ' + real + '.', 400);
      }
      // CASHBACK_LIMIT_V1 — карта показывает здесь свои деньги, и «остальное —
      // кэшбэк» было бы неправдой: кэшбэк пациент уже потратил, а его сумму
      // наличными не выдают.
      if (real + cashbackLeft(db, dep.patient_id) < balance - 0.005) {
        throw rpcT(RpcError, 'Деньгами можно вернуть не больше {cap}: пациент уже потратил кэшбэк, и его сумма остаётся на балансе — ею можно оплатить услуги.', { cap: real }, 400);
      }
      if (real < balance) {
        throw new RpcError('Деньгами можно вернуть не больше ' + real + ': остальное на балансе — кэшбэк,'
          + ' наличными его не выдают.', 400);
      }
      throw new RpcError('На балансе пациента только ' + balance
        + ' — остальное уже ушло в оплату услуг. Вернуть больше остатка нельзя.', 400);
    }

    const refundedNow = round2(already + amount);
    const full = refundedNow >= round2(Number(dep.amount));
    withLedgerToken(db, () => db.prepare(`
      UPDATE patient_deposits
         SET status = ?, refund_amount = ?,
             closed_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ','now') ELSE closed_at END
       WHERE id = ?`).run(full ? 'refunded' : 'received', Math.min(refundedNow, Number(dep.amount)), full ? 1 : 0, dep.id));   // третья проверка, M2 — только сервер

    // DEPOSIT_REVENUE_V1 — возврат зеркалит приём: раз приём был платежом, то и
    // возврат — платёж, только отрицательный. Так он сам вычитается из выручки,
    // из итога смены и из ящика (для наличных), без отдельной строки «изъято».
    // Отдают тем же способом, каким принимали.
    ensureOpenShift(db, user);
    const shift = db.prepare("SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(user.id);
    if (!shift) throw new RpcError('Нет открытой смены — откройте смену, чтобы оформить возврат.', 400);

    if (dep.invoice_id) {
      db.prepare(`
        INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(dep.invoice_id, -amount, (dep.method || 'cash'), user.id, shift.id,
             'Возврат депозита ' + (dep.deposit_number || ''));

      // Счёт депозита закрыт возвратом — полным или частичным.
      const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(dep.invoice_id);
      // BRANCH_MONEY_GUARD_V1 — сам депозит между зданиями не ездит, поэтому
      // его счёт здешний почти по определению; проверка стоит на случай, когда
      // «почти» перестанет быть правдой, и стоит она ровно там, где пишутся
      // деньги.
      if (inv) assertOwnBuilding(db, inv, 'Счёт депозита');
      if (inv) {
        const paid = round2(Number(inv.paid_amount || 0) - amount);
        if (paid <= 0) {
          db.prepare("UPDATE invoices SET paid_amount = ?, status = 'refunded' WHERE id = ?").run(paid, inv.id);
        } else {
          // LIVE_AUDIT_FIX_V1 — ЧАСТИЧНЫЙ ВОЗВРАТ НЕ ДЕЛАЕТ СЧЁТ ДОЛГОМ. Прежде
          // счёт депозита уходил в 'partial', и касса показывала его в списке
          // «к оплате»: пациенту, забравшему часть предоплаты, выставлялся
          // «долг» ровно на возвращённую сумму. Счёт депозита — не требование
          // денег, а запись о принятых; после возврата он стоит на том, что
          // осталось, — total уменьшается вместе с paid (так же, как возврат
          // продажи карты, card-sales.js). Платежи (+принято, −возвращено) не
          // трогаются: выручка и смена по-прежнему считаются по ним.
          db.prepare("UPDATE invoices SET paid_amount = ?, total_amount = ?, subtotal = ?, status = 'paid' WHERE id = ?")
            .run(paid, paid, paid, inv.id);
          db.prepare('UPDATE invoice_items SET unit_price = ?, total = ? WHERE invoice_id = ?').run(paid, paid, inv.id);
        }
      }
    } else if ((dep.method || 'cash') === 'cash') {
      // DEPOSIT_REVENUE_V1 — депозит, принятый ДО перехода на счета: у него нет
      // invoice_id, а деньги вошли в ящик строкой cash_movements. Возвращаем
      // тем же способом, каким принимали, иначе деньги ушли бы из кассы, а
      // остаток ящика остался бы прежним — и смена не сошлась бы на пересчёте.
      db.prepare(`
        INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by)
        VALUES (?, 'out', ?, ?, ?, ?)`)
        .run(shift.id, amount, 'Возврат депозита ' + (dep.deposit_number || ('#' + dep.id)),
             'Возврат предоплаты (депозит принят до перехода на счета)', user.id);
    }

    return idemRemember(db, 'refund_deposit', a, user, { deposit: db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(dep.id) });
  });

  return run();
}

// Список для кассы: кто ждёт приёма. По умолчанию — только pending.
export function listDeposits(db, args, user) {
  requireRole(user, ACCEPT_ROLES.concat(CREATE_ROLES));
  const a = args || {};
  const status = a.status === undefined || a.status === null ? 'pending' : String(a.status);
  // DEPOSIT_WALLET_V1 — только сами депозиты. Зачисления и оплаты с баланса
  // живут в той же таблице, но это не предоплаты: в списке кассы у них не было
  // бы ни номера, ни действия, а 'spent' читался бы как «ждёт оплаты».
  const rows = status === 'all'
    ? db.prepare(`SELECT d.*, p.full_name AS patient_name, p.mrn AS patient_mrn
                    FROM patient_deposits d LEFT JOIN patients p ON p.id = d.patient_id
                   WHERE d.kind = 'deposit'
                   ORDER BY d.id DESC LIMIT 300`).all()
    : db.prepare(`SELECT d.*, p.full_name AS patient_name, p.mrn AS patient_mrn
                    FROM patient_deposits d LEFT JOIN patients p ON p.id = d.patient_id
                   WHERE d.kind = 'deposit' AND d.status = ? ORDER BY d.id DESC LIMIT 300`).all(status);
  // V3120_FIX (MAJOR) — refundable: сколько по этому депозиту ещё можно
  // вернуть деньгами сейчас — невозвращённый остаток депозита, но не больше
  // настоящих денег пациента на балансе (потраченное и кэшбэк не выдаются;
  // то же правило, что проверяет refund_deposit). Депозит, частично
  // возвращённый прежней версией ('refunded' с остатком), тоже возвращается.
  const realOf = new Map();
  for (const r of rows) {
    const left = round2(Number(r.amount) - (Number(r.refund_amount) || 0));
    if ((r.status !== 'received' && r.status !== 'refunded') || left <= 0 || !r.patient_id) { r.refundable = 0; continue; }
    if (!realOf.has(r.patient_id)) realOf.set(r.patient_id, Math.min(walletBalance(db, r.patient_id), realMoney(db, r.patient_id)));
    r.refundable = round2(Math.max(0, Math.min(left, realOf.get(r.patient_id))));
  }
  return { rows };
}

// Баланс пациента: принято − потрачено − возвращено. Ровно та же арифметика,
// что читает мастер визита, но посчитанная на сервере — карточка пациента и
// смета не должны расходиться в цифре.
//
// DEPOSIT_WALLET_V1 — формула в domain/wallet.js, и в неё входят зачисления
// при возврате (kind 'credit') и оплаты с баланса (kind 'spend'). rows — журнал
// целиком, новые сверху: карточка объясняет им цифру.
// V3120_FIX (MAJOR) — БАЛАНС ЧИТАЕТ ВСЯКИЙ, КТО ОТКРЫВАЕТ КАРТОЧКУ ПАЦИЕНТА.
// Врачу, медсестре, лаборатории отказывало 403, экран глотал отказ, и карточка
// показывала «Депозит 0 сум» у пациента с деньгами на балансе. Это ЧТЕНИЕ;
// принять, вернуть, отменить депозит по-прежнему могут только касса и
// регистратура (ACCEPT_ROLES / CREATE_ROLES).
const BALANCE_READ_ROLES = ['admin', 'registrar', 'cashier', 'doctor', 'head_doctor', 'nurse', 'senior_nurse', 'lab', 'callcenter'];

// V3120_FINAL (I1) — и КОМУ ИМЕННО: роль из списка ещё не значит право на
// деньги пациента. То же правило, что у счетов в /api/db
// (db/patient-data-gate.js, patient_deposits): касса, регистратура,
// стационар — или «Пациенты» с открытой вкладкой «Счёт». Колл-центр и склад
// баланс не читают; карта пациента показывает им «нет доступа».
export function depositBalance(db, args, user) {
  requireRole(user, BALANCE_READ_ROLES);
  { const refusal = patientDataRefusal('patient_deposits', user, db); if (refusal) throw new RpcError(refusal, 403); }
  const a = args || {};
  if (!isPositiveInt(a.patient_id)) throw new RpcError('Пациент указан неверно.', 400);
  const rows = db.prepare(`
    SELECT d.id, d.deposit_number, d.amount, d.refund_amount, d.status, d.kind, d.method, d.invoice_id,
           d.payment_id, d.reason, d.notes, d.created_at, d.received_at, d.closed_at, d.cashback_delta,
           d.created_by_name, i.invoice_number,
           CASE WHEN d.kind = 'deposit' AND d.refund_amount > 0
                THEN (SELECT MAX(p.paid_at) FROM payments p WHERE p.invoice_id = d.invoice_id AND p.amount < 0) END AS refunded_at
      FROM patient_deposits d LEFT JOIN invoices i ON i.id = d.invoice_id
     WHERE d.patient_id = ? ORDER BY d.id DESC`).all(a.patient_id);
  // Четвёртая проверка, I1 — debt: долг по кэшбэку (0, если его нет).
  // CASHBACK_LIMIT_V1 — cashback / own: сколько на балансе кэшбэка и своих денег;
  // cashback_rule — правило пациента с ограничениями траты. С invoice_id —
  // spendable: сколько можно списать на этот счёт (cashback_cap: null — без ограничения).
  // cashback_spent_days — сколько кэшбэка уже ушло на визит дня: предел «за визит»
  // в смете новой записи считается вместе с ним.
  const out = { ...walletParts(db, a.patient_id), debt: walletDebt(db, a.patient_id), rows };
  if (out.cashback_rule && out.cashback_rule.spend_max != null) out.cashback_spent_days = cashbackSpentByDay(db, a.patient_id);
  if (a.invoice_id !== undefined && a.invoice_id !== null) {
    const inv = isPositiveInt(a.invoice_id) ? db.prepare('SELECT * FROM invoices WHERE id = ? AND patient_id = ?').get(a.invoice_id, a.patient_id) : null;
    if (!inv) throw new RpcError('Счёт не найден.', 400);
    const w = walletForInvoice(db, inv);
    out.spendable = w.spendable;
    out.cashback_cap = Number.isFinite(w.cap) ? w.cap : null;
  }
  return out;
}
