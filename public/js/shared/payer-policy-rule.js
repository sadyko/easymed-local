// INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — ОДНО ПРАВИЛО СКИДКИ ПО ПРОГРАММЕ.
//
// Покрытие 85 % — это скидка 15 % для страховой (или организации) на те услуги, которые платит
// она. Считают её сервер (server/services/domain/payer-policy.js — счёт) и экраны (мастер визита,
// касса — смета до счёта): вторая копия правила разошлась бы с первой, и смета называла бы одно,
// а счёт брал другое.
//
// Чистые функции: ни сети, ни DOM, ни базы.
import { isOn } from './flags.js';

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Процент покрытия, если он указан: 0 < p ≤ 100 (больше — 100); иначе null.
 * 0 — «не указан», а не «страховая не платит»: у полиса, заведённого по одному номеру
 * (окно записи), процент 0, и скидка 100 % отдала бы услугу бесплатно.
 */
export function coverageOf(raw) {
    const p = Number(raw);
    return Number.isFinite(p) && p > 0 ? Math.min(round2(p), 100) : null;
}

/** Скидка плательщику, %: 100 − покрытие; процент не указан — 0. */
export function policyOff(raw) {
    const p = coverageOf(raw);
    return p === null ? 0 : round2(100 - p);
}

/** Скидка программы на строку: от суммы после её своей скидки (пакет), до 0,01. */
export function policyLineOff(off, line, own = 0) {
    return round2(Math.max(0, (Number(line) || 0) - Math.max(0, Number(own) || 0)) * (Number(off) || 0) / 100);
}

/** Программы, которые предлагают на выбор: этого плательщика, действующие, с процентом. */
export function policiesOfPayer(list, payerId) {
    if (payerId === undefined || payerId === null || payerId === '') return [];
    return (Array.isArray(list) ? list : []).filter((p) => p && String(p.payer_id) === String(payerId)
        && isOn(p.active) && coverageOf(p.coverage_percent) !== null);
}

/** Выбор «Без программы»: счёт плательщику по полной цене. */
export const NO_POLICY = 'none';

/**
 * Что записать в карту пациента после счёта плательщику: плательщик, номер полиса, программа.
 * «Без программы» и программа прежнего плательщика снимаются; программ у плательщика нет
 * (policyId '') — программу карты не трогаем.
 */
export function payerCardPatch({ payerId, policyId = '', policyNo = '', cardPayerId = null, cardPolicyId = null }) {
    const patch = { payer_id: Number(payerId) };
    const no = String(policyNo || '').trim();
    if (no) patch.insurance_policy_number = no;
    if (policyId && policyId !== NO_POLICY) patch.payer_policy_id = Number(policyId);
    else if (cardPolicyId != null && (policyId === NO_POLICY || Number(cardPayerId) !== Number(payerId))) patch.payer_policy_id = null;
    return patch;
}

/** Программа не выбрана, а спросить есть о чём (или список не загрузился): счёт не уходит без ответа. */
export function policyMissing({ policies, payerId, value, error = null }) {
    return !value && (!!error || policiesOfPayer(policies, payerId).length > 0);
}

/** Что подставить: программу из карты пациента, иначе единственную, иначе '' — надо выбрать. */
export function defaultPolicyId(list, payerId, cardPolicyId) {
    const mine = policiesOfPayer(list, payerId);
    const card = mine.find((p) => cardPolicyId != null && String(p.id) === String(cardPolicyId));
    if (card) return String(card.id);
    return mine.length === 1 ? String(mine[0].id) : '';
}
