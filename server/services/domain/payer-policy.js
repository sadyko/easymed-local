// INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — ПРОГРАММА СТРАХОВОЙ ДАЁТ СКИДКУ СТРАХОВОЙ.
//
// «Страховые полисы» (payer_policies, мигр. 012) заводились с процентом покрытия, и процент
// нигде не действовал. Решение владельца: покрытие 85 % — это скидка 15 % для страховой, и
// только на услуги, которые платит она. Услуга 50 000: страховой — 42 500, доля врача и
// бонус за направление — от 42 500 после НДС. Пациент эти 15 % не доплачивает.
//
// КАК ЛОЖИТСЯ НА СЧЁТ. Той же дорогой, что скидка по ставкам (discount-rates.js): каждая
// строка получает СВОЮ скидку (invoice_items.discount_amount) и помнит процент
// (discount_rate). Доля врача, вознаграждение, НДС, возврат строки и отчёты читают деньги
// строки — отдельного правила для страховой у них нет и не нужно.
//
// ПРОЦЕНТ 0 — «НЕ УКАЗАН», а не «страховая не платит». У полиса, заведённого по одному
// номеру (окно записи), процент 0; читать его как скидку 100 % значило бы отдать услугу
// бесплатно. Больше 100 не бывает: такое покрытие — просто без скидки.
//
// Счёт запоминает процент (invoices.policy_percent, мигр. 303): правка программы в
// настройках выставленных счетов не меняет, а заменённая услуга счёта берёт процент счёта.

import { coverageOf, policyOff, policyLineOff } from '../../../public/js/shared/payer-policy-rule.js';   // одно правило с мастером визита и кассой
export { coverageOf };

const round2 = (n) => Math.round(n * 100) / 100;
const pctText = (p) => String(round2(Number(p))).replace('.', ',') + '%';

export class PayerPolicyError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

/**
 * Программа счёта плательщика, проверенная.
 * @param {{ policyId: any, payerId: number|null }} a  policyId undefined/null — без программы
 * @returns {null | { id:number, name:string, percent:number|null, off:number }}
 *   percent — покрытие (null — не указано); off — скидка плательщику, % (0 — нет).
 */
export function payerPolicyOf(db, { policyId, payerId }) {
  if (policyId === undefined || policyId === null) return null;
  if (!Number.isInteger(policyId) || policyId <= 0) throw new PayerPolicyError('Программа указана неверно.');
  if (payerId === undefined || payerId === null) throw new PayerPolicyError('Программа ложится только на счёт плательщика (страховой или организации).');
  const row = db.prepare('SELECT id, name, payer_id, coverage_percent, active FROM payer_policies WHERE id = ?').get(policyId);
  if (!row) throw new PayerPolicyError('Программа не найдена.');
  if (Number(row.payer_id) !== Number(payerId)) throw new PayerPolicyError('Это программа другого плательщика — выберите программу того, кто платит.');
  if (!row.active) throw new PayerPolicyError('Программа выключена в настройках.');
  const percent = coverageOf(row.coverage_percent);
  return { id: row.id, name: row.name || '', percent, off: policyOff(percent) };
}

/** Источник ставок для discount-rates.js: один процент на все услуги счёта. null — скидки нет. */
function sourceOf(off) {
  return off > 0 ? { kind: 'policy', pct: off, rates: null, reduces: 1, scope: [] } : null;
}

/** Источник ставок по ВЫСТАВЛЕННОМУ счёту — по проценту, который он запомнил. */
export function invoicePolicySource(inv) {
  return sourceOf(policyOff(inv && inv.policy_percent));
}

/** Причина скидки словами для кассы и истории (переводит public/js/admin/discount-note.js). */
export function policyNote(policy) {
  return policy && policy.off > 0
    ? `Программа «${policy.name}» — покрытие ${pctText(policy.percent)}: скидка плательщику ${pctText(policy.off)}`
    : null;
}

/**
 * Скидка программы на строки счёта — в том же виде, что ratedChoice (discount-rates.js).
 * У строки со своей скидкой пакета программа считается от цены в пакете и ложится сверх неё.
 * @param lines  priced-строки issueVisitInvoice: { line, ownDiscount }
 * @returns {null | { src, per:Array<{p, pct, off}>, total:number, note:string }}
 *   off — вся своя скидка строки (пакет + программа); total — только часть программы.
 */
export function policyDiscount(policy, lines) {
  const src = policy ? sourceOf(policy.off) : null;
  if (!src) return null;
  let total = 0;
  const per = lines.map((p) => {
    const own = Math.max(0, Number(p.ownDiscount) || 0);
    const part = policyLineOff(policy.off, p.line, own);
    total = round2(total + part);
    return { p, pct: policy.off, off: round2(own + part) };
  });
  return { src, per, total, note: total > 0 ? policyNote(policy) : null };
}
