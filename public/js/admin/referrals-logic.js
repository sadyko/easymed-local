// REFERRALS_CRM_V1 (2026-10-26) — чистая логика экрана «Реферирование»:
// период по умолчанию, группировка по представителям, поиск, подписи
// динамики и статуса, лист для печати. Без DOM — чтобы её читал тест, а
// вкладки (views/referrals-*.js) занимались только разметкой.
import { dynamics } from '../shared/referral-activity.js';
import { viaTemplate } from './views/report-totals.js?v=rt3';   // REFERRAL_ADJ_LABEL_I18N_V1 — тот же экземпляр, что у отчётов

const pad2 = (n) => String(n).padStart(2, '0');
export function ymdLocal(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/** Период по умолчанию — с 1-го числа текущего месяца по сегодня (как на снимке: 01.10 — 26.10). */
export function defaultPeriod(now = new Date()) {
    return { from: ymdLocal(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymdLocal(now) };
}

/** «26.10.2026» из «2026-10-26»; пусто — тире. */
export function dmy(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
    return m ? m[3] + '.' + m[2] + '.' + m[1] : (ymd ? String(ymd) : '—');
}

/** Сумма с разрядами: 14 705 000. Нечисло — тире. */
export function fmtSum(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return Math.round(n).toLocaleString('ru-RU');
}

/** Подпись пункта «№ 0003 · 998912098887 · ЛОР»: только непустые части. */
export function subline(parts) {
    return (parts || []).map((p) => (p == null ? '' : String(p).trim())).filter(Boolean).join(' · ');
}

/** Простой поиск по нескольким полям без учёта регистра. */
export function matches(row, q, fields) {
    const needle = String(q || '').trim().toLowerCase();
    if (!needle) return true;
    return fields.some((f) => String(row[f] == null ? '' : row[f]).toLowerCase().includes(needle));
}

/**
 * Группы вкладки «Представители»: по одному на представителя в порядке
 * списка, последняя — «Без представителя» (rep: null). Пустые группы
 * представителей остаются — у него пока нет врачей, и это видно; пустая
 * «Без представителя» не показывается. Итоги группы: врачей, сколько из них
 * направляли, визитов, пациентов (сумма по врачам), получено.
 */
export function groupByRepresentative(sources, representatives) {
    const groups = (representatives || []).map((r) => ({ rep: r, rows: [] }));
    const byId = new Map(groups.map((g) => [g.rep.id, g]));
    const none = { rep: null, rows: [] };
    for (const s of sources || []) {
        const g = s.representative_id != null ? byId.get(s.representative_id) : null;
        (g || none).rows.push(s);
    }
    if (none.rows.length) groups.push(none);
    for (const g of groups) g.totals = groupTotals(g.rows);
    return groups;
}

export function groupTotals(rows) {
    const t = { doctors: rows.length, referring: 0, visits: 0, patients: 0, received: 0 };
    for (const r of rows) {
        if (Number(r.visits) > 0) t.referring += 1;
        t.visits += Number(r.visits) || 0;
        t.patients += Number(r.patients) || 0;
        t.received += Number(r.received) || 0;
    }
    return t;
}

export const ACTIVITY_LABELS = Object.freeze({
    active: 'Активный', fading: 'Затихает', passive: 'Пассивный', never: 'Ни разу не направлял',
});
export const ACTIVITY_TAG = Object.freeze({ active: 'ok', fading: 'warn', passive: 'crit', never: '' });

/** Динамика для ячейки: «+3» (ok) / «−2» (crit) / «—». */
export function dynamicsCell(cur, prev) {
    const d = dynamics(cur, prev);
    if (d.kind === 'flat') return { text: '—', kind: '' };
    return { text: (d.delta > 0 ? '+' : '−') + Math.abs(d.delta), kind: d.delta > 0 ? 'ok' : 'crit' };
}

export const RECOMMENDATION_STATUS = Object.freeze({
    pending: 'Ожидает', done: 'Выполнено', cancelled: 'Отменено',
});
export const VISIT_STATUS_RU = Object.freeze({
    scheduled: 'Запланирован', confirmed: 'Подтверждён', arrived: 'Пришёл', cancelled: 'Отменён', no_show: 'Не пришёл',
});

// REFERRAL_DETAIL_BY_SERVICE_V1 — состояние ОДНОЙ услуги в «Подробнее» (строка
// визита, машина состояний мигр. 041). Слова — те же, что у процедур
// (procedures.js STATUS_RU) и карты пациента.
export const LINE_STATUS_RU = Object.freeze({
    added: 'Назначено', queued: 'В очереди', collected: 'Проба взята', in_progress: 'Выполняется',
    resulted: 'Результат готов', completed: 'Выполнено',
});

// Колонки «Подробнее» по услугам — одни на обе вкладки («Представители» и
// «Активность врачей») и на печать. Строка без статуса — деньги из счёта, чьей
// строки визита в периоде нет (сервер: sourceDetailLines).
// REFERRAL_ADJ_LABEL_I18N_V1 (3.22.0, ревью) — tx ({ tr, trf, lang, monthName } из
// i18n.js): строка с шаблоном (service_t — «Корректировка за <месяц>») — на языке
// экрана тем же правилом, что ячейка отчёта (report-totals.js viaTemplate); названия
// услуг клиники — как есть.
export function serviceDetailColumns(money, { sumText, tr, tx = null }) {
    return [
        { label: 'Дата', value: (l) => dmy(l.date) },
        { label: 'Пациент', value: (l) => l.patient || '—' },
        { label: 'Услуга', value: (l) => (l.service_t && tx ? viaTemplate(l.service, l.service_t, tx) : (l.service || '—')) },
        { label: 'Статус', value: (l) => (l.status ? tr(LINE_STATUS_RU[l.status] || l.status) : '—') },
        // REFERRAL_NET_BASE_V1 (владелец 2026-11-24: «here it should show sum after VAT and
        // discount, and then it should calculate %») — цепочка строки слева направо:
        // цена − скидка − НДС = база (оплаченная часть), от базы — ставка, и вознаграждение.
        // Сервер: referrals.js chainOf / reports.js referralBaseAmountOf.
        // REFERRAL_DETAIL_SLIM_V1 (владелец 2026-11-27: «just show amount after VAT, and
        // percentage and then sum of reward, no need … price discount, NDS amount») —
        // колонки «Цена», «Скидка», «НДС» убраны; сервер по-прежнему отдаёт l.price/
        // l.discount/l.tax, вернуть их — одна строка здесь.
        ...(money ? [
            // REFERRAL_BASE_LABEL_V1 (ревью 3.29.1) — у счёта до обновления база — по прежнему
            // правилу (цена до скидки), поэтому подпись — что это за сумма, а не «после скидки и НДС».
            { label: 'Сумма для процента', value: (l) => sumText(l.base), num: true, print: (l) => Math.round(l.base || 0) },
            { label: 'Ставка', value: (l) => rateText(l.rate, sumText, tr), num: true },
            { label: 'Вознаграждение', value: (l) => sumText(l.reward), num: true, print: (l) => Math.round(l.reward) },
        ] : []),
    ];
}

/** REFERRAL_NET_BASE_V1 — ставка строки: «10 %», «50 000 сум за услугу»; нет — тире. */
export function rateText(rate, sumText, tr) {
    if (!rate || !(Number(rate.value) > 0)) return '—';
    if (rate.unit === 'fix') return sumText(rate.value) + ' ' + tr('за услугу');
    return String(Math.round(Number(rate.value) * 100) / 100).replace('.', ',') + ' %';
}

/**
 * Лист для печати в форме, которую понимает reportPrintHtml (views/report-print.js):
 * колонки — подписи, строки — массивы в том же порядке. Числа остаются числами,
 * чтобы печать выровняла их вправо и посчитала «Итого».
 */
export function printSheet({ title, from, to, columns, rows }) {
    return {
        res: { columns: columns.map((c) => c.label), rows: rows.map((r) => columns.map((c) => (typeof c.value === 'function' ? c.value(r) : r[c.key]))) },
        meta: { title, from, to },
    };
}
