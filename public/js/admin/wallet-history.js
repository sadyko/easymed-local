// CASHBACK_LIMIT_V1 (владелец, 2026-12-16) — история баланса и кэшбэка словами.
//
// Плитка «Кэшбэк» и её окно показывали «0 сум» всегда: они были написаны до
// серверного начисления (rpc/cashback.js) и к журналу не подключены. Здесь строки
// журнала (deposit_balance → rows) становятся движениями: что, когда, сколько.
// Чистый модуль без DOM: окно карты пациента только рисует.

import { tr, trf } from './i18n.js';

const n = (v) => Number(v) || 0;
const r2 = (v) => Math.round(n(v) * 100) / 100;
const invOf = (d) => d.invoice_number || (d.invoice_id ? '#' + d.invoice_id : '');
// Счёт мог быть удалён — тогда подпись без номера, а не «null».
const withInv = (text, d) => (invOf(d) ? text + ' · ' + invOf(d) : text);

function inOrder(events) {
    return events
        .map((e, i) => ({ ...e, i }))
        .sort((a, b) => (new Date(a.t || 0) - new Date(b.t || 0)) || (a.id - b.id) || (a.i - b.i))
        .map(({ i, id, ...e }) => e);
}

/** Движение баланса: { t, label, amount (со знаком), left — баланс после }. */
export function walletEvents(rows) {
    const out = [];
    for (const d of rows || []) {
        if (!d || d.status === 'pending' || d.status === 'cancelled') continue;
        const at = d.received_at || d.created_at;
        if (d.status === 'spent') {
            out.push({ id: d.id, t: d.closed_at || d.created_at, label: withInv(tr('Оплата с баланса'), d), amount: -r2(d.amount) });
            continue;
        }
        const label = d.kind === 'cashback' ? withInv(tr('Кэшбэк'), d)
            : d.kind === 'credit' ? withInv(tr('Возврат оплаты на баланс'), d)
                : trf('Депозит {no}', { no: d.deposit_number || '' }).trim();
        out.push({ id: d.id, t: at, label, amount: r2(d.amount) });
        if (n(d.refund_amount) > 0) {
            out.push({
                id: d.id, t: d.refunded_at || d.closed_at || at, amount: -r2(d.refund_amount),   // часть депозита вернули — он остаётся принятым, closed_at пуст
                label: d.kind === 'cashback' ? withInv(tr('Кэшбэк снят: оплату вернули'), d) : tr('Депозит возвращён пациенту'),
            });
        }
    }
    let left = 0;
    return inOrder(out).map((e) => { left = r2(left + e.amount); return { ...e, left: Math.max(0, left) }; });
}

/** Движение кэшбэка: начислен, потрачен, вернулся, снят. */
export function cashbackEvents(rows) {
    const out = [];
    for (const d of rows || []) {
        if (!d) continue;
        if (d.kind === 'cashback') {
            const at = d.received_at || d.created_at;
            out.push({ id: d.id, t: at, label: withInv(tr('Начислен'), d), amount: r2(d.amount) });
            if (n(d.refund_amount) > 0) out.push({ id: d.id, t: d.closed_at || at, label: withInv(tr('Снят: оплату вернули'), d), amount: -r2(d.refund_amount) });
        } else if (n(d.cashback_delta) < 0) {
            out.push({ id: d.id, t: d.closed_at || d.created_at, label: withInv(tr('Потрачен'), d), amount: r2(d.cashback_delta) });
        } else if (n(d.cashback_delta) > 0) {
            out.push({ id: d.id, t: d.received_at || d.created_at, label: withInv(tr('Вернулся на баланс'), d), amount: r2(d.cashback_delta) });
        }
    }
    return inOrder(out);
}

/** «не больше 30 % счёта и не больше 50 000 сум за визит» или null — ограничения нет. */
export function cashbackLimitText(rule, money) {
    const p = rule && n(rule.spend_percent) > 0 && n(rule.spend_percent) < 100 ? n(rule.spend_percent) : null;
    const m = rule && n(rule.spend_max) > 0 ? n(rule.spend_max) : null;
    if (p != null && m != null) return trf('не больше {p}% счёта и не больше {sum} сум за визит', { p, sum: money(m) });
    if (p != null) return trf('не больше {p}% счёта', { p });
    if (m != null) return trf('не больше {sum} сум за визит', { sum: money(m) });
    return null;
}
