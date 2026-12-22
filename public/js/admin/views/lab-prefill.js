// LIS_PANEL_PREFILL_V1 (2026-12-22) — «Заполнить из анализатора» в
// Лаборатория → «Панели». Чистые функции: ни DOM, ни сети, ни словаря — списки на
// входе, решение на выходе (как lab-device-codes.js). Спецификация:
// docs/specs/2026-12-22-lis-panel-prefill-design.md.
//
// Решения владельца 2026-12-22:
//   1. Подставляется поле анализатора, единица и норма; применяется ТОЛЬКО после
//      «Подтвердить все» (D4 от 2026-09-28 — «if we match in the system there is
//      can be error» — остаётся: здесь лишь ПЛАН подсказок).
//   2. Норма клиники главнее: норма прибора — только строке без нормы.

import { isServiceLine } from './lab-device-codes.js?v=codes3';

const K = (s) => String(s == null ? '' : s).trim().toUpperCase();
const blank = (v) => v == null || String(v).trim() === '';

/**
 * Латинские обозначения в имени строки бланка: «Лейкоциты (WBC)» → WBC,
 * «NEU% Нейтрофилы» → NEU%, «RDW-SD» → RDW-SD. Только с буквой и не короче двух
 * знаков: «10» из «10^9/л» обозначением не считается.
 */
export function latinTokens(s) {
    const out = [];
    for (const m of String(s == null ? '' : s).matchAll(/[A-Za-z0-9#%-]+/g)) {
        const t = m[0].replace(/^-+|-+$/g, '').toUpperCase();
        if (t.length >= 2 && /[A-Z]/.test(t) && !out.includes(t)) out.push(t);
    }
    return out;
}

/** Имя строки без пояснения в скобках и без регистра: «Лейкоциты (WBC)» → «ЛЕЙКОЦИТЫ». */
const plainName = (s) => K(String(s == null ? '' : s).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' '));

/**
 * Обозначения строки: из её кода, из имени и код канала модели, чьё русское имя
 * совпало с именем строки («Лейкоциты» → WBC у типового списка XN-350).
 */
export function rowTokens(row, channels = []) {
    const toks = new Set([...latinTokens(row && row.code), ...latinTokens(row && row.name)]);
    const full = K(row && row.name);
    const plain = plainName(row && row.name);
    for (const ch of channels || []) {
        const n = K(ch && ch.name);
        if (n && (n === full || n === plain) && K(ch.code)) toks.add(K(ch.code));
    }
    return toks;
}

/** Что сохраняется при выборе присланного поля — как в codeChoices: имя, иначе код. */
export const sentValue = (c) => String((c && (c.name || c.code)) || '').trim();

/** Присланное поле, на которое указывает код строки (код или имя поля, без регистра). */
export function findSent(sent, deviceCode) {
    const dc = K(deviceCode);
    if (!dc) return null;
    const hits = (sent || []).filter((c) => K(c.code) === dc || K(c.name) === dc);
    return hits.find((c) => !blank(c.range)) || hits.find((c) => !blank(c.unit)) || hits[0] || null;
}

/**
 * Норма прибора (OBX-7) числами: «4.00-10.00», «3,5 – 5,5», «-1.0-2.0».
 * null — не «a-b», или a >= b: «0-0» и «0.00-0.00» у приборов значат «нормы
 * нет», а принятая за норму — пометила бы любой ненулевой результат.
 */
export function parseDeviceRange(s) {
    const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*[-–—~]\s*(-?\d+(?:[.,]\d+)?)\s*$/.exec(String(s == null ? '' : s));
    if (!m) return null;
    const low = Number(m[1].replace(',', '.'));
    const high = Number(m[2].replace(',', '.'));
    if (!Number.isFinite(low) || !Number.isFinite(high) || low >= high) return null;
    return { low, high };
}

// Русские буквы единиц → латиница: «г/л» и «g/L» — одна единица.
const CYR = { а: 'a', в: 'v', г: 'g', д: 'd', е: 'e', з: 'z', и: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', ч: 'h', ь: '' };
// Одно и то же количество, записанное по-разному.
const SAME = [
    ['10^9/l', '10^3/ul', '10^3/mm3'],
    ['10^12/l', '10^6/ul', '10^6/mm3'],
    ['u/l', 'iu/l'],
    ['fl', 'um3'],
];

/**
 * Единица для сравнения: «10*9/L», «x10^9/л», «×10⁹/л» → «10^9/l»; «Ед/л» → «u/l».
 * Регистр русских «Е» важен, поэтому он разбирается ДО строчных букв (ревью
 * 2026-12-22): «МЕ/л» — международные единицы (= IU/L = U/L), «мЕ/л» и «мЕд/мл» —
 * милли-единицы (= mU, mIU). «мЕ/л» нельзя принять за «МЕ/л»: норма в тысячу раз.
 */
export function unitKey(u) {
    let s = String(u == null ? '' : u).trim().replace(/\s+/g, '');
    s = s.replace(/мЕд?(?=\/|$)/g, 'mU').replace(/МЕ(?=\/|$)/g, 'IU').replace(/(^|[^А-Яа-яЁёA-Za-z])[Ее](?=\/|$)/g, '$1U');
    s = s.toLowerCase();
    s = s.replace(/[µμ]/g, 'u').replace(/мк/g, 'u').replace(/ед(?=\/|$)/g, 'u').replace(/^тыс\.?/, '10^3');
    s = s.replace(/[а-яё]/g, (ch) => (ch in CYR ? CYR[ch] : ch));
    s = s.replace(/[*×]/g, '^').replace(/⁹/g, '^9').replace(/¹²/g, '^12').replace(/\^+/g, '^');
    s = s.replace(/^[\^xх]+/, '').replace(/[xх]10/g, '10').replace(/10e(\d+)/g, '10^$1');
    s = s.replace(/iu/g, 'u');   // IU/L = U/L, mIU/mL = mU/mL — одно количество
    for (const group of SAME) if (group.includes(s)) return group[0];
    return s;
}

/** Одна ли единица. Пустая с любой — да: сравнивать не с чем. */
export function sameUnit(a, b) {
    if (blank(a) || blank(b)) return true;
    return unitKey(a) === unitKey(b);
}

/** Единица прибора для строки бланка: «10*9/L» → «10^9/L». */
const shownUnit = (u) => String(u || '').trim().replace(/\*/g, '^');

/**
 * Единица прибора прочитана целиком: в ней есть буква (или «%», «‰»). Прибор,
 * приславший «10^9/L» без экранирования «^», в HL7 читается как «10» — знак «^»
 * разделяет части поля. Такая «единица» не подставляется и не сравнивается
 * (2026-12-22: так выглядели тестовые пробы на :8000).
 */
export const realUnit = (u) => /[A-Za-zА-Яа-яЁёµμ%‰]/.test(String(u == null ? '' : u));

/** У строки уже есть норма клиники — любая: общая, М/Ж, текстом или по возрасту. */
export function hasClinicRange(r) {
    if (!r) return false;
    if (['ref_low', 'ref_high', 'ref_low_m', 'ref_high_m', 'ref_low_f', 'ref_high_f'].some((k) => !blank(r[k]))) return true;
    if (!blank(r.ref_text)) return true;
    const rr = r.ref_ranges;
    if (Array.isArray(rr)) return rr.length > 0;
    return !blank(rr) && !/^\s*(\[\s*\]|null)\s*$/.test(String(rr));
}

const numericRow = (r) => !r.value_type || r.value_type === 'numeric';

/**
 * Предупреждение строки: единица панели и единица прибора разные («г/л» и
 * «g/dL»). Easy-Med берёт из прибора только число (D8 — без проверки единиц),
 * поэтому расхождение лаборатория должна видеть. '' — расхождения нет.
 */
export function unitClash(row, sent) {
    const c = findSent(sent, row && row.device_code);
    if (!c || blank(row.unit) || !realUnit(c.unit)) return '';
    return sameUnit(row.unit, c.unit) ? '' : String(c.unit).trim();
}

/**
 * План заполнения: что подставить в какую строку. Ничего не меняет.
 * @param {{rows:object[], sent:object[], channels?:object[]}} o
 * @returns {Array<{index:number, code?:string, unit?:string, low?:number, high?:number}>}
 *   code — поле анализатора строке без кода (неподтверждённым, D4);
 *   unit — единица строке без единицы;
 *   low/high — норма строке без нормы клиники, при той же единице.
 */
export function planPrefill({ rows = [], sent = [], channels = [] } = {}) {
    const usable = (sent || []).filter((c) => sentValue(c) && !isServiceLine(c));

    // Поля, которые уже держат строки: их второй строке не предлагаем.
    const used = new Set();
    for (const r of rows) {
        if (blank(r.device_code)) continue;
        used.add(K(r.device_code));
        const c = findSent(usable, r.device_code);
        if (c) { used.add(K(c.code)); used.add(K(c.name)); used.add(K(sentValue(c))); }
    }
    used.delete('');
    const taken = (c) => [c.code, c.name, sentValue(c)].some((x) => used.has(K(x)));

    // Кандидаты каждой строки без кода: одно поле — подсказка; ноль или два — нет.
    const want = new Map();   // индекс строки → поле
    const claims = new Map(); // значение поля → сколько строк на него претендует
    rows.forEach((r, i) => {
        if (!blank(r.device_code) || blank(r.name)) return;
        const toks = rowTokens(r, channels);
        if (!toks.size) return;
        const hits = new Map();
        for (const c of usable) {
            if ([c.code, c.name, c.label].some((x) => K(x) && toks.has(K(x)))) hits.set(K(sentValue(c)), c);
        }
        if (hits.size !== 1) return;
        const c = [...hits.values()][0];
        if (taken(c)) return;
        want.set(i, c);
        claims.set(K(sentValue(c)), (claims.get(K(sentValue(c))) || 0) + 1);
    });

    const plan = [];
    rows.forEach((r, i) => {
        if (blank(r.name)) return;
        let c = null;
        const step = { index: i };
        if (want.has(i) && claims.get(K(sentValue(want.get(i)))) === 1) {
            c = want.get(i);
            step.code = sentValue(c);
        } else if (!blank(r.device_code)) {
            c = findSent(usable, r.device_code);
        }
        if (!c) return;
        if (numericRow(r) && blank(r.unit) && realUnit(c.unit)) step.unit = shownUnit(c.unit);
        const range = parseDeviceRange(c.range);
        // Норма — строке без единицы (возьмёт единицу прибора) или когда обе
        // единицы известны и совпали. Единица строки есть, а прибор свою не
        // назвал или она обрезана («10») — сравнить не с чем, нормы нет (ревью 2026-12-22).
        const unitFits = blank(r.unit) || (realUnit(c.unit) && sameUnit(r.unit, c.unit));
        if (numericRow(r) && range && !hasClinicRange(r) && unitFits) {
            step.low = range.low;
            step.high = range.high;
        }
        if ('code' in step || 'unit' in step || 'low' in step) plan.push(step);
    });
    return plan;
}
