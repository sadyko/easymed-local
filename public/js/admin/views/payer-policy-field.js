// INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — ПОЛЕ «ПРОГРАММА» В «КТО ПЛАТИТ».
//
// Программы («Страховые полисы» в настройках) заводились и нигде не выбирались. Поле одно на
// мастер визита и кассу («Ждут счёта» → плательщику): предлагает действующие программы этого
// плательщика с процентом и «Без программы». Правило скидки — shared/payer-policy-rule.js.
import { h } from '../ui.js';
import { tr, trf } from '../i18n.js';
import { policiesOfPayer, coverageOf, policyOff, NO_POLICY } from '../../shared/payer-policy-rule.js';

const pctText = (p) => String(p).replace('.', ',');

/** «Базовая — 85%» — подпись программы. */
export function policyLabel(p) { return (p.name || '—') + ' — ' + pctText(coverageOf(p.coverage_percent)) + '%'; }

/** Что делает выбранная программа — одной строкой; программы нет — ''. */
export function policyHint(p) {
    const off = p ? policyOff(p.coverage_percent) : 0;
    return off > 0 ? trf('Скидка плательщику {pct}% — только на его услуги. Пациент её не доплачивает.', { pct: pctText(off) }) : '';
}

/**
 * @param {object} a
 * @param {Array}  a.policies  все программы (payer_policies)
 * @param {any}    a.payerId   выбранный плательщик
 * @param {string} a.value     '' — не выбрана · NO_POLICY · id программы строкой
 * @param {(v:string)=>void} a.onChange
 * @param {string|null} [a.error] программы не загрузились — причина: это не «программ нет», и полная
 *   цена тогда — только явным выбором «Без программы» (policyMissing ниже держит счёт)
 * @returns {HTMLElement|null} null — у плательщика программ нет, спрашивать нечего
 */
export function payerPolicyField({ policies, payerId, value, onChange, error = null }) {
    const label = h('span', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-700)' } }, tr('Программа'));
    const wrap = (...kids) => h('div', { 'data-payer-policy': '', style: { marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '6px', maxWidth: '520px' } }, label, ...kids);
    const list = policiesOfPayer(policies, payerId);
    if (!list.length && !error) return null;
    const sel = h('select', {
        'data-policy-select': '', 'aria-label': tr('Программа'),
        style: { width: '100%', padding: '11px 12px', border: '1px solid ' + (value ? 'var(--ink-200)' : 'var(--primary-500)'), borderRadius: '10px', fontFamily: 'inherit', fontSize: '13.5px', background: 'var(--white, #fff)' },
        onchange: () => onChange(sel.value),
    },
        value ? null : h('option', { value: '', selected: true }, tr('— выберите программу —')),
        ...list.map((p) => h('option', { value: String(p.id), selected: String(p.id) === String(value) }, policyLabel(p))),
        h('option', { value: NO_POLICY, selected: value === NO_POLICY }, tr('Без программы — полная цена')));
    sel.value = value || '';
    const hint = policyHint(list.find((p) => String(p.id) === String(value)));
    return wrap(sel, error ? h('div', { 'data-policy-error': '', style: { fontSize: '12.5px', color: 'var(--crit-700, #b91c1c)' } },
        trf('Программы не загрузились: {msg}. Откройте окно заново или выставьте счёт по полной цене.', { msg: error })) : null,
    hint ? h('div', { class: 'muted', style: { fontSize: '12.5px' } }, hint) : null);
}
