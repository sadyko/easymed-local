// DEPOSIT_WALLET_V1 — оплата только что выставленных счетов «с баланса»
// пациента прямо из мастера записи и калькулятора услуг.
// CARD_BALANCE_V1 — и остатком подарочной карты / сертификата: карта идёт
// первой (у неё срок и свои услуги), баланс — следом.
//
// Владелец: «push to the deposit so on the next service it can be paid».
// Деньги двигает сервер (record_payment / record_payment_split, billing.js):
// он же пересчитывает баланс внутри транзакции и откажет, если его не хватает.
// Здесь — только раскладка по счетам: счета идут по порядку, каждому — не
// больше его остатка и не больше того, что осталось потратить.
//
// Чистый модуль без DOM: мастер и калькулятор зовут одну функцию, и
// «показанное в смете» не расходится с «проведённым в кассе».

import { supabase } from '../supabase.js';
import { hasActorRole } from './permissions.js';
import { trf } from './i18n.js';
import { hasCashbackLimit, walletOverVisits } from '../shared/cashback-limit.js';   // CASHBACK_LIMIT_V1

// Кто может списывать баланс: те же роли, что у кассы (billing.js PAYMENT_ROLES).
export const STORED_VALUE_ROLES = ['admin', 'cashier'];
export function canSpendStoredValue() { return hasActorRole(STORED_VALUE_ROLES); }

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Баланс пациента с сервера (та же цифра, что в карточке и в кассе).
// Четвёртая проверка денег, I1 — баланс вместе с долгом по кэшбэку.
export async function loadPatientWallet(patientId) {
    const none = { balance: 0, debt: 0, cashback: 0, rule: null };
    if (!patientId) return none;
    try {
        const { data, error } = await supabase.rpc('deposit_balance', { patient_id: Number(patientId) });
        if (error) return none;
        return {
            balance: Math.max(0, Number(data && data.balance) || 0), debt: Math.max(0, Number(data && data.debt) || 0),
            cashback: Math.max(0, Number(data && data.cashback) || 0), rule: (data && data.cashback_rule) || null,   // CASHBACK_LIMIT_V1
            spentDays: (data && data.cashback_spent_days) || {},
        };
    } catch (_) { return none; }
}

/**
 * CASHBACK_LIMIT_V1 — сколько с баланса можно списать на смету: свои деньги
 * целиком, кэшбэк — в пределах правила. visits — смета по дням визитов
 * ([{ day, total, due? }]): на каждый день будет свой счёт. Счета ещё не
 * выставлены, поэтому это оценка; окончательное число даёт сервер.
 */
export function walletAvailable(wallet, visits) {
    const w = wallet || {};
    return walletOverVisits(visits, { balance: w.balance, cashback: w.cashback, rule: w.rule, spentDays: w.spentDays });
}

/**
 * CASHBACK_LIMIT_V1 — строка «Баланс» в смете. Пока платить не за что — сколько
 * на балансе (а не «доступно 0»); если правило кэшбэка режет списание — сколько
 * из скольких.
 */
export function walletUseText(wallet, visits, money) {
    const balance = Math.max(0, Number(wallet && wallet.balance) || 0);
    const due = (visits || []).reduce((s, v) => s + Math.max(0, Number(v.due == null ? v.total : v.due) || 0), 0);
    if (!(due > 0)) return trf('Баланс: использовать (на балансе {sum})', { sum: money(balance) });
    const free = walletAvailable(wallet, visits);
    return free < Math.min(balance, due)
        ? trf('Баланс: использовать (доступно {sum} из {total})', { sum: money(free), total: money(balance) })
        : trf('Баланс: использовать (доступно {sum})', { sum: money(balance) });
}

export async function loadPatientBalance(patientId) {
    if (!patientId) return 0;
    try {
        const { data, error } = await supabase.rpc('deposit_balance', { patient_id: Number(patientId) });
        if (error) return 0;
        return Math.max(0, Number(data && data.balance) || 0);
    } catch (_) { return 0; }
}

/**
 * Раскладка: сколько с баланса ляжет на каждый счёт. Чистая функция.
 * @param {Array<{id:number,total_amount:number,paid_amount?:number}>} invoices
 * @param {{wallet?:number, card?:{id:number, remaining:number}|null}} caps —
 *        сколько можно потратить с баланса и какой картой с каким остатком
 * @returns {Array<{invoice_id:number, tenders:Array<{method:string,amount:number,card_id?:number}>}>}
 */
export function planStoredValue(invoices, { wallet = 0, card = null } = {}) {
    let walletLeft = r2(Math.max(0, wallet));
    let cardLeft = card && card.id ? r2(Math.max(0, Number(card.remaining) || 0)) : 0;
    const out = [];
    for (const inv of invoices || []) {
        if (!inv || !inv.id) continue;
        const due = r2(Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0)));
        if (due <= 0) continue;
        const tenders = [];
        const c = r2(Math.min(cardLeft, due));
        if (c > 0) { tenders.push({ method: 'gift_card', amount: c, card_id: Number(card.id) }); cardLeft = r2(cardLeft - c); }
        const w = r2(Math.min(walletLeft, r2(due - c)));
        if (w > 0) { tenders.push({ method: 'wallet', amount: w }); walletLeft = r2(walletLeft - w); }
        if (tenders.length) out.push({ invoice_id: inv.id, tenders });
    }
    return out;
}

/**
 * Проводит раскладку на сервере. Возвращает { wallet, kept, errors, invoices }:
 * сколько списано с баланса, сколько кэшбэка ограничение оставило на балансе
 * (walletKeptText — словами), тексты отказов сервера и обновлённые счета.
 *
 * CASHBACK_LIMIT_V1 — caps.source (ответ loadPatientWallet) говорит, есть ли у
 * пациента кэшбэк с ограничением. Есть — перед каждым счётом сервер называет,
 * сколько на него можно списать (кэшбэк, уже потраченный на визит, знает он), и
 * часть «с баланса» урезается до этого числа вместо отказа всей оплаты.
 * Счета идут по очереди: что ограничение не пустило на первый, достанется второму.
 */
export async function payFromStoredValue(invoices, caps) {
    const res = { wallet: 0, card: 0, kept: 0, errors: [], invoices: {} };
    const src = caps && caps.source;
    const limited = !!src && Number(src.cashback) > 0 && hasCashbackLimit(src.rule);
    let walletLeft = Math.max(0, Number(caps && caps.wallet) || 0);
    let card = (caps && caps.card) || null;
    const spend = (tenders) => {
        for (const x of tenders) {
            if (x.method === 'wallet') walletLeft = r2(walletLeft - x.amount);
            if (x.method === 'gift_card') card = { ...card, remaining: r2(Number(card.remaining) - x.amount) };
        }
    };
    for (const one of invoices || []) {
        const [step] = planStoredValue([one], { wallet: walletLeft, card });
        if (!step) continue;
        let t = step.tenders;
        if (limited && t.some((x) => x.method === 'wallet')) {
            const { data, error } = await supabase.rpc('deposit_balance', { patient_id: Number(one.patient_id || src.patientId), invoice_id: step.invoice_id });
            if (error) { res.errors.push(error.message || String(error)); spend(t); continue; }
            const can = Math.max(0, Number(data && data.spendable) || 0);
            res.kept = r2(res.kept + t.reduce((s, x) => s + (x.method === 'wallet' ? Math.max(0, x.amount - can) : 0), 0));
            t = t.map((x) => (x.method === 'wallet' ? { ...x, amount: r2(Math.min(x.amount, can)) } : x)).filter((x) => x.amount > 0);
            if (!t.length) continue;
        }
        spend(t);   // и при отказе: отложенное на этот счёт другому не уходит, как прежде
        const { data, error } = t.length === 1
            ? await supabase.rpc('record_payment', { invoice_id: step.invoice_id, amount: t[0].amount, method: t[0].method, ...(t[0].card_id ? { card_id: t[0].card_id } : {}) })
            : await supabase.rpc('record_payment_split', { invoice_id: step.invoice_id, tenders: t });
        if (error) { res.errors.push(error.message || String(error)); continue; }
        for (const x of t) {
            if (x.method === 'wallet') res.wallet = r2(res.wallet + x.amount);
            if (x.method === 'gift_card') res.card = r2(res.card + x.amount);
        }
        if (data && data.invoice) res.invoices[step.invoice_id] = data.invoice;
    }
    res.kept = Math.min(res.kept, walletLeft);   // что не пустили на один счёт, мог забрать следующий
    return res;
}

/** CASHBACK_LIMIT_V1 — сколько кэшбэка не пошло в оплату из-за предела; '' — списано всё. */
export function walletKeptText(res, money) {
    return res && res.kept > 0 ? trf('Ещё {sum} сум кэшбэка на эти счета списать нельзя: его правило больше не разрешает.', { sum: money(res.kept) }) : '';
}
