// CASHBACK_LIMIT_V1 (владелец, 2026-12-16) — сколько кэшбэка можно потратить.
//
// Одно правило на сервер (domain/wallet.js) и экраны (касса, мастер визита,
// калькулятор): «показали» и «списали» не расходятся.
//
//   spend_percent — не больше стольких процентов счёта (после скидки);
//   spend_max     — не больше такой суммы за визит (все его счета вместе).
// Пусто или 0 — ограничения нет. Ограничен только кэшбэк: депозит и
// возвращённые на баланс деньги пациент тратит целиком, и тратятся они первыми.

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pos = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/** Действующие ограничения правила: { percent, max }; null — ограничения нет. */
export function cashbackLimits(rule) {
    const percent = pos(rule && rule.spend_percent);
    return { percent: percent != null && percent < 100 ? percent : null, max: pos(rule && rule.spend_max) };
}
export function hasCashbackLimit(rule) {
    const l = cashbackLimits(rule);
    return l.percent != null || l.max != null;
}

/**
 * Сколько ещё кэшбэка можно потратить на счёт. Infinity — ограничения нет.
 * @param {{total:number, rule:object|null, spentInvoice?:number, spentVisit?:number}} a
 *        total — сумма счёта; spentInvoice / spentVisit — кэшбэк, уже потраченный
 *        на этот счёт и на все счета визита (вместе с этим).
 */
export function cashbackCap({ total, rule, spentInvoice = 0, spentVisit = 0 }) {
    const { percent, max } = cashbackLimits(rule);
    let cap = Infinity;
    if (percent != null) cap = Math.min(cap, Math.floor((Number(total) || 0) * percent / 100 + 1e-9) - (Number(spentInvoice) || 0));
    if (max != null) cap = Math.min(cap, max - (Number(spentVisit) || 0));
    return cap === Infinity ? cap : Math.max(0, r2(cap));
}

/** Сколько с баланса можно списать на счёт: свои деньги целиком и кэшбэк в пределах cap. */
export function walletSpendable({ balance, cashback = 0, cap = Infinity }) {
    const bal = Math.max(0, Number(balance) || 0);
    const cb = Math.min(bal, Math.max(0, Number(cashback) || 0));
    return r2(bal - cb + Math.min(cb, cap));
}

/**
 * Сколько с баланса можно потратить на смету из нескольких визитов (запись на
 * несколько дней: на каждый день — свой визит и свой счёт). Свои деньги уходят
 * первыми, предел «за визит» — у каждого дня свой, вместе с кэшбэком, уже
 * потраченным на визит этого дня (spentDays).
 * @param {Array<{day?:string,total:number,due?:number}>} visits
 */
export function walletOverVisits(visits, { balance, cashback = 0, rule = null, spentDays = {} }) {
    const bal = Math.max(0, Number(balance) || 0);
    let cb = Math.min(bal, Math.max(0, Number(cashback) || 0));
    if (!(cb > 0) || !hasCashbackLimit(rule)) return r2(bal);
    let own = r2(bal - cb);
    let sum = own;
    for (const v of visits || []) {
        const due = Math.max(0, r2(v.due == null ? v.total : v.due));
        const fromOwn = Math.min(own, due);
        const cap = cashbackCap({ total: v.total, rule, spentVisit: (spentDays && spentDays[v.day]) || 0 });
        const fromCb = Math.max(0, Math.min(cb, cap, r2(due - fromOwn)));
        own = r2(own - fromOwn); cb = r2(cb - fromCb); sum = r2(sum + fromCb);
    }
    return sum;
}

/**
 * Раскладка баланса по счетам ОДНОГО визита (госпитализации), по порядку.
 * @param {Array<{id:number,total:number,due:number,spentInvoice?:number}>} invoices
 * @param {{balance:number,cashback?:number,rule?:object|null,spentVisit?:number}} wallet
 * @returns {Array<{invoice_id:number,amount:number}>}
 */
export function planWallet(invoices, { balance, cashback = 0, rule = null, spentVisit = 0 }) {
    let cb = Math.min(Math.max(0, Number(balance) || 0), Math.max(0, Number(cashback) || 0));
    let own = r2(Math.max(0, Number(balance) || 0) - cb);
    let visit = Number(spentVisit) || 0;
    const out = [];
    for (const inv of invoices || []) {
        const due = r2(inv && inv.due);
        if (!(due > 0)) continue;
        const cap = cashbackCap({ total: inv.total, rule, spentInvoice: inv.spentInvoice, spentVisit: visit });
        const fromOwn = Math.min(own, due);
        const fromCb = Math.max(0, Math.min(cb, cap, r2(due - fromOwn)));
        const amount = r2(fromOwn + fromCb);
        if (!(amount > 0)) continue;
        out.push({ invoice_id: inv.id, amount });
        own = r2(own - fromOwn); cb = r2(cb - fromCb); visit = r2(visit + fromCb);
    }
    return out;
}
