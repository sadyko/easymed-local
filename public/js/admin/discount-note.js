// DISCOUNT_V2 (3.22.0, ревью S1 L-4) — ПРИЧИНА СКИДКИ СЧЁТА НА ЯЗЫКЕ ЭКРАНА.
//
// invoices.discount_note сервер собирает по-русски (domain/discount-choice.js,
// billing.js cashier_invoice_discount): «Скидка группы «VIP» — 10%», «Промокод «ЛЕТО» —
// 15%», «Скидка вручную», «Касса: <причина> — 5% — 5 000 сум (доля врача — от цены до
// скидки)», части — через «; ». Касса на узбекском и английском показывала их как есть.
// Здесь неизменные части переводятся словарём; имя группы, промокода и причина кассира
// остаются, как их ввели. Незнакомая часть (запись другой версии) — как есть.
// Образцы ниже — регулярные выражения (разбор записи сервера), а не текст экрана: экран
// показывает только trf() по ключам словаря.
import { tr, trf } from './i18n.js';

const RE_GROUP = /^Скидка группы «(.*)» — (\d+(?:,\d+)?)%$/;
const RE_PROMO_PCT = /^Промокод «(.*)» — (\d+(?:,\d+)?)%$/;
// Ревью S5 L-1 — скидка по ставкам (server/services/domain/discount-rates.js ratedNote).
const RE_GROUP_RATED = /^Скидка группы «(.*)» — по услугам \(по умолчанию (\d+(?:,\d+)?)%\)$/;
const RE_PROMO_RATED = /^Промокод «(.*)» — по услугам \(по умолчанию (\d+(?:,\d+)?)%\)$/;
// INSURANCE_POLICY_V1 — скидка плательщику по программе (server/services/domain/payer-policy.js policyNote).
const RE_POLICY = /^Программа «(.*)» — покрытие (\d+(?:,\d+)?)%: скидка плательщику (\d+(?:,\d+)?)%$/;
const RE_PROMO_SUM = /^Промокод «(.*)» — (\d[\d\s ]*) сум$/;
const RE_DESK = /^Касса: (.+?) — (?:(\d+(?:,\d+)?)% — )?(\d[\d\s ]*) сум( \(доля врача — от цены до скидки\))?$/;
const MANUAL = /^Скидка вручную$/;
// DISCOUNT_CHANGE_PAID_V1 — след «Изменить скидку» (rpc/billing.js discountChangeTx):
// «Касса после оплаты: <причина> — было 20% (40 000 сум), стало 50% (100 000 сум)» и пометка доли врача.
const RE_DESK_CHANGE = /^Касса после оплаты: (.+?) — было (\d+(?:,\d+)?)% \((\d[\d\s ]*) сум\), стало (\d+(?:,\d+)?)% \((\d[\d\s ]*) сум\)( \(доля врача — (частично )?от цены до скидки\))?$/;

function piece(p) {
    let m;
    if (MANUAL.test(p)) return tr('Скидка вручную');
    if ((m = RE_POLICY.exec(p))) return trf('Программа «{name}» — покрытие {pct}%: скидка плательщику {off}%', { name: m[1], pct: m[2], off: m[3] });
    if ((m = RE_GROUP_RATED.exec(p))) return trf('Скидка группы «{name}» — по услугам (по умолчанию {pct}%)', { name: m[1], pct: m[2] });
    if ((m = RE_PROMO_RATED.exec(p))) return trf('Промокод «{name}» — по услугам (по умолчанию {value}%)', { name: m[1], value: m[2] });
    if ((m = RE_GROUP.exec(p))) return trf('Скидка группы «{name}» — {pct}%', { name: m[1], pct: m[2] });
    if ((m = RE_PROMO_PCT.exec(p))) return trf('Промокод «{name}» — {value}%', { name: m[1], value: m[2] });
    if ((m = RE_PROMO_SUM.exec(p))) return trf('Промокод «{name}» — {value} сум', { name: m[1], value: m[2].trim() });
    if ((m = RE_DESK_CHANGE.exec(p))) {   // DISCOUNT_CHANGE_PAID_V1
        const head = trf('Касса после оплаты: {reason} — было {wasPct}% ({wasSum} сум), стало {nowPct}% ({nowSum} сум)',
            { reason: m[1], wasPct: m[2], wasSum: m[3].trim(), nowPct: m[4], nowSum: m[5].trim() });
        if (!m[6]) return head;
        return head + ' ' + (m[7] ? tr('(доля врача — частично от цены до скидки)') : tr('(доля врача — от цены до скидки)'));
    }
    if ((m = RE_DESK.exec(p))) {
        const head = m[2] != null
            ? trf('Касса: {reason} — {pct}% — {sum} сум', { reason: m[1], pct: m[2], sum: m[3].trim() })
            : trf('Касса: {reason} — {sum} сум', { reason: m[1], sum: m[3].trim() });
        return m[4] ? head + ' ' + tr('(доля врача — от цены до скидки)') : head;
    }
    return p;
}

/** Причина скидки счёта (invoices.discount_note) на языке экрана; пусто — ''. */
export function discountNoteText(note) {
    const s = String(note == null ? '' : note);
    if (!s) return '';
    return s.split('; ').map(piece).join('; ');
}
