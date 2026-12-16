// PAYER_BILLS_V1 (решение владельца 2026-12-16) — ПЛАШКА КАССЫ «СТРАХОВЫЕ И КОМПАНИИ».
//
// «Insurer sends for many bills together»: страховая присылает одно перечисление за много
// счетов. Счёт плательщику в «Приёме оплат» не виден (с пациента этих денег не берут), и
// отметить его оплаченным было негде — а пока он не оплачен, бонус за направление по нему 0.
//
// Здесь: список счетов плательщиков с полной ценой, скидкой программы и суммой; отметить много
// счетов ОДНОГО плательщика → «Отметить оплаченными» (день поступления, номер документа);
// ошиблись — «Снять отметку» с причиной. Сервер — rpc/payer-bills.js: все или ни один, мимо смены.
//
// Список спрашивается, только когда плашка открыта; касса при каждом перечитывании берёт
// одно число (brief). Отмеченные счета переживают тихое перечитывание кассы (live.js).
import { supabase } from '../../supabase.js';
import { h, clear, toast, Tag, fmtDate } from '../ui.js';
import { tr, trf } from '../i18n.js';
import { localYmd } from '../discount-rules.js';
import { coverageOf } from '../../shared/payer-policy-rule.js';
import { policyLabel } from './payer-policy-field.js';

const MAX_PICK = 1000;   // столько счетов сервер берёт за одну операцию (MAX_IDS)
const round2 = (n) => Math.round(n * 100) / 100;

/** Состояние плашки: живёт в состоянии кассы, пока открыта вкладка. */
export function newPayerBillsState() {
    return {
        any: false, open: { n: 0, sum: 0 },               // число на плашке
        status: 'open', payerId: '', from: '', to: '',    // фильтры списка
        key: null, data: null, error: null, stale: false, pendingKey: null, seq: 0,
        picked: new Map(),                                // id счёта → строка списка
    };
}

const argsOf = (pb, q) => ({
    status: pb.status,
    ...(pb.payerId ? { payer_id: Number(pb.payerId) } : {}),
    ...(pb.from ? { from: pb.from } : {}), ...(pb.to ? { to: pb.to } : {}),
    ...(q ? { q } : {}),
});

/**
 * Число на плашке — вместе со счетами кассы. Сбой или чужая роль — плашки нет, счета кассы это
 * не трогает. Список, если он открыт, переспросит ensurePayerBills: quiet — прежний пока на экране.
 */
export async function loadPayerBillsChip(pb, { quiet = false, current = null } = {}) {
    if (quiet) pb.stale = true; else pb.key = null;
    pb.pendingKey = null;
    try {
        const { data, error } = await supabase.rpc('payer_bills', { brief: true });
        if (typeof current === 'function' && !current()) return;
        if (error) throw error;
        pb.any = !!(data && data.any);
        pb.open = (data && data.open) || { n: 0, sum: 0 };
    } catch (e) {
        if (!quiet) { pb.any = false; pb.open = { n: 0, sum: 0 }; }
    }
}

/** Спросить список под текущие фильтры и строку поиска; уже спрошенное не повторяется. */
export function ensurePayerBills(pb, search, onChange) {
    const args = argsOf(pb, String(search || '').trim());
    const key = JSON.stringify(args);
    if ((pb.key === key && !pb.stale) || pb.pendingKey === key) return;
    pb.pendingKey = key;
    const seq = ++pb.seq;
    Promise.resolve(supabase.rpc('payer_bills', args)).then((r) => r || {}, (e) => ({ error: e })).then(({ data, error }) => {
        if (seq !== pb.seq) return;
        pb.pendingKey = null;
        pb.stale = false;
        pb.key = key;
        pb.error = error ? (error.message || String(error)) : null;
        pb.data = error ? null : data;
        if (data) {
            if (data.open) pb.open = data.open;
            if (data.any !== undefined) pb.any = !!data.any;
            // Отмеченное — по свежим данным: счёт изменился или уже оплачен у соседней кассы.
            for (const r of data.rows || []) if (pb.picked.has(r.id)) { if (canPick(pb, r)) pb.picked.set(r.id, r); else pb.picked.delete(r.id); }
        }
        if (typeof onChange === 'function') onChange();
    });
}

/** Что на экране сейчас; searching — ответа на эти фильтры ещё нет. */
export function payerBillsView(pb, search) {
    const key = JSON.stringify(argsOf(pb, String(search || '').trim()));
    if (pb.key !== key) return { rows: [], total: 0, searching: true, error: null, data: null };
    const d = pb.data || {};
    return { rows: d.rows || [], total: (d.totals && d.totals.n) || 0, searching: false, error: pb.error, data: d };
}

// «Ждут оплаты» — отметить оплаченными; «Оплачены» — снять отметку (обычный платёж — только
// возвратом); «Все» — просто список.
const canPick = (pb, r) => (pb.status === 'open' ? Number(r.balance) > 0 : pb.status === 'paid' ? r.marked === true : false);

const STATES = [['open', 'Ждут оплаты'], ['paid', 'Оплачены'], ['all', 'Все']];
const STATUS_TAG = {
    unpaid: ['Ждёт оплаты', 'warn'], debt: ['Ждёт оплаты', 'warn'], partial: ['Частично', 'info'], paid: ['Оплачен', 'ok'],
};

const programOf = (r) => (!r.policy_name ? ''
    : coverageOf(r.policy_percent) === null ? r.policy_name : policyLabel({ name: r.policy_name, coverage_percent: r.policy_percent }));

/**
 * @param {HTMLElement} el куда рисовать
 * @param {object} a
 * @param {object} a.pb      состояние (newPayerBillsState)
 * @param {string} a.search  строка поиска кассы
 * @param {(n:number)=>string} a.money
 * @param {Function} a.modal окно кассы (cashier-desk.js)
 * @param {Function} a.idem  ключ повтора денежной операции
 * @param {(visitId:number)=>void} a.openVisit
 * @param {()=>void} a.reload   деньги изменились — касса перечитывается целиком
 * @param {()=>void} a.repaint  фильтр изменился или пришёл ответ — только список
 */
export function paintPayerBills(el, a) {
    const { pb, search, money } = a;
    const ask = () => { ensurePayerBills(pb, search, a.repaint); if (typeof a.repaint === 'function') a.repaint(); };
    const reset = () => { pb.picked.clear(); ask(); };
    const view = payerBillsView(pb, search);
    const d = view.data || {};
    const payers = d.payers || (pb.data && pb.data.payers) || [];

    const sel = h('select', { 'data-payer-filter': '', 'aria-label': tr('Плательщик'), style: { height: '34px', maxWidth: '260px' },
        onchange: () => { pb.payerId = sel.value; reset(); } },
        h('option', { value: '', selected: !pb.payerId }, tr('Все плательщики')),
        ...payers.map((p) => h('option', { value: String(p.id), selected: String(p.id) === pb.payerId }, p.name)));
    sel.value = pb.payerId;
    const fromInp = h('input', { type: 'date', value: pb.from, 'aria-label': tr('С'), 'data-payer-from': '', style: { height: '34px' } });
    const toInp = h('input', { type: 'date', value: pb.to, 'aria-label': tr('По'), 'data-payer-to': '', style: { height: '34px' } });
    const ymd = (inp) => { const v = String(inp.value || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''; };
    const showPeriod = () => {
        const f = ymd(fromInp); const t = ymd(toInp);
        pb.from = f && t && t < f ? t : f;
        pb.to = f && t && t < f ? f : t;
        ask();
    };
    el.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', margin: '0 0 12px', flexWrap: 'wrap' } },
        h('div', { class: 'row', role: 'group', 'aria-label': tr('Состояние счёта'), style: { gap: '4px' } },
            ...STATES.map(([v, l]) => h('button', {
                type: 'button', class: 'btn btn-sm' + (pb.status === v ? ' btn-primary' : ''), 'aria-pressed': String(pb.status === v), 'data-payer-state': v,
                onclick: () => { if (pb.status === v) return; pb.status = v; reset(); },
            }, l))),
        sel,
        h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Счета за период:'), fromInp, h('span', { class: 'muted' }, '—'), toInp,
        h('button', { class: 'btn btn-sm', type: 'button', onclick: showPeriod }, 'Показать'),
        pb.from || pb.to ? h('button', { class: 'btn btn-sm', type: 'button', 'data-payer-allperiod': '', onclick: () => { pb.from = ''; pb.to = ''; ask(); } }, 'За всё время') : null));

    if (view.searching) { el.appendChild(h('div', { class: 'empty' }, 'Загружаем…')); return; }
    if (view.error) { el.appendChild(h('div', { class: 'empty' }, trf('Не удалось загрузить: {msg}', { msg: view.error }))); return; }
    const rows = view.rows;
    if (!rows.length) {
        el.appendChild(h('div', { class: 'empty' }, search.trim() || pb.payerId || pb.from || pb.to ? 'По этим условиям счетов нет.'
            : pb.status === 'open' ? 'Все счета страховых и компаний оплачены.'
                : pb.status === 'paid' ? 'Оплаченных счетов страховых и компаний пока нет.' : 'Счетов страховым и компаниям пока нет.'));
        return;
    }

    const bar = h('div', { 'data-payer-bar': '' });
    const boxes = [];
    const paintBar = () => { clear(bar); bar.appendChild(actionBar(a, { paintAll: syncBoxes })); };
    function syncBoxes() {
        for (const [r, b] of boxes) b.checked = pb.picked.has(r.id);
        if (allBox) allBox.checked = boxes.length > 0 && boxes.every(([r]) => pb.picked.has(r.id));
        paintBar();
    }
    const pickable = pb.status !== 'all' && rows.some((r) => canPick(pb, r));
    const allBox = pickable ? h('input', { type: 'checkbox', 'data-pick-all': '', 'aria-label': tr('Отметить все счета списка'),
        onchange: () => { for (const [r] of boxes) { if (allBox.checked) pb.picked.set(r.id, r); else pb.picked.delete(r.id); } syncBoxes(); } }) : null;

    const tbody = h('tbody');
    for (const r of rows) {
        let box = null;
        if (pickable && canPick(pb, r)) {
            box = h('input', { type: 'checkbox', 'data-pick': String(r.id), 'aria-label': trf('Отметить счёт {no}', { no: r.invoice_number || ('#' + r.id) }),
                onchange: () => { if (box.checked) pb.picked.set(r.id, r); else pb.picked.delete(r.id); syncBoxes(); } });
            boxes.push([r, box]);
        }
        tbody.appendChild(billRow(r, { box, pickable, money, openVisit: a.openVisit }));
    }
    const th = (t, right) => h('th', { style: right ? { textAlign: 'right' } : null }, t);
    const num = (n) => h('td', { class: 'num', style: { textAlign: 'right', fontWeight: 700 } }, money(n));
    const t = d.totals || {};
    if (pickable) el.appendChild(bar);
    el.appendChild(h('div', { 'data-cashier-scroll': '1', style: { overflowX: 'auto' } },
        h('table', { class: 'tbl cash-tbl' },
            h('thead', null, h('tr', null, pickable ? h('th', { style: { width: '34px' } }, allBox) : null,
                th('Счёт'), th('Пациент'), th('Услуги'), th('Плательщик'),
                th('Полная цена', true), th('Скидка', true), th('К оплате', true), th('Статус'), th(''))),
            tbody,
            h('tfoot', null, h('tr', { 'data-payer-totals': '' }, pickable ? h('td', null) : null,
                h('td', { colspan: '4', style: { fontWeight: 700 } }, trf('Всего счетов: {n}', { n: view.total })),
                num(t.subtotal), num(t.discount), num(t.total),
                h('td', { colspan: '2' }, Number(t.balance) > 0 ? trf('ждут {sum} сум', { sum: money(t.balance) }) : ''))))));
    if (d.truncated) el.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '8px' } },
        trf('Показаны последние {n} счетов. Остальные — по периоду или поиску.', { n: rows.length })));
    if (pickable) syncBoxes();
}

function billRow(r, { box, pickable, money, openVisit }) {
    const [label, kind] = STATUS_TAG[r.status] || [r.status, ''];
    const small = (...kids) => h('div', { class: 'muted', style: { fontSize: '12.5px' } }, ...kids);
    const num = (n, strong) => h('td', { class: 'num', style: { textAlign: 'right', whiteSpace: 'nowrap', fontWeight: strong ? 700 : 400 } }, n);
    const program = programOf(r);
    return h('tr', { 'data-payer-bill': String(r.id) },
        pickable ? h('td', null, box) : null,
        h('td', { style: { whiteSpace: 'nowrap' } }, h('strong', null, r.invoice_number || ('#' + r.id)), small(fmtDate(r.created_at))),
        h('td', null, r.patient_name || '—', small([r.mrn, r.insurance_policy_number ? trf('полис {no}', { no: r.insurance_policy_number }) : ''].filter(Boolean).join(' · '))),
        h('td', { style: { maxWidth: '280px' } }, r.services || '—'),
        h('td', null, r.payer_name || '—', program ? small(program) : null),
        num(money(r.subtotal)),
        num(Number(r.discount_amount) > 0 ? '−' + money(r.discount_amount) : '—'),
        num(money(r.total_amount), true),
        h('td', null, Tag(tr(label), { kind, dot: true }),
            Number(r.paid_amount) > 0 && Number(r.balance) > 0 ? small(trf('осталось {sum} сум', { sum: money(r.balance) })) : null,
            r.status === 'paid' && r.paid_at ? small(fmtDate(r.paid_at), r.payer_doc ? ' · № ' + r.payer_doc : '') : null,
            r.status === 'paid' && !r.marked ? small('принят обычной оплатой') : null),
        h('td', null, r.visit_id ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openVisit(r.visit_id) }, 'Открыть визит') : null));
}

function actionBar(a, { paintAll }) {
    const { pb, money } = a;
    const list = [...pb.picked.values()];
    const paying = pb.status === 'open';
    const sum = round2(list.reduce((s, r) => s + Number(paying ? r.balance : r.total_amount), 0));
    const many = new Set(list.map((r) => r.payer_id)).size > 1;
    const why = !list.length ? ''
        : paying && many ? tr('Отмечены счета разных плательщиков. Выберите одного плательщика в фильтре: одно перечисление приходит от одного.')
            : list.length > MAX_PICK ? trf('За один раз — не больше {n} счетов.', { n: MAX_PICK }) : '';
    const go = h('button', { class: 'btn btn-sm' + (paying ? ' btn-primary' : ''), type: 'button', 'data-payer-act': paying ? 'pay' : 'unpay', disabled: !list.length || !!why,
        onclick: () => { if (!list.length || why) return; (paying ? openPay : openUnpay)(a, list, sum); } }, paying ? 'Отметить оплаченными' : 'Снять отметку');
    return h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap', margin: '0 0 10px' } },
        h('span', { style: { fontSize: '13.5px', fontWeight: 600 } }, list.length
            ? trf('Отмечено счетов: {n} на {sum} сум', { n: list.length, sum: money(sum) })
            : paying ? tr('Отметьте счета, за которые пришли деньги.') : tr('Отметьте счета, с которых надо снять отметку об оплате.')),
        go,
        list.length ? h('button', { class: 'btn btn-sm', type: 'button', 'data-payer-clear': '', onclick: () => { pb.picked.clear(); paintAll(); } }, 'Снять выделение') : null,
        why ? h('span', { 'data-payer-why': '', style: { fontSize: '12.5px', color: 'var(--crit-700, #b91c1c)' } }, why) : null);
}

// Что именно будет отмечено: в списке кассы могло остаться отмеченное под другим поиском.
function pickedList(list, money, sumOf) {
    return h('div', { 'data-picked-list': '', style: { maxHeight: '220px', overflowY: 'auto', border: '1px solid var(--ink-100)', borderRadius: '10px', padding: '6px 12px' } },
        ...list.map((r) => h('div', { style: { display: 'flex', gap: '10px', padding: '4px 0', fontSize: '12.5px' } },
            h('strong', { style: { whiteSpace: 'nowrap' } }, r.invoice_number || ('#' + r.id)),
            h('span', { style: { flex: 1, minWidth: 0 } }, r.patient_name || '—'),
            h('span', { class: 'num', style: { whiteSpace: 'nowrap' } }, money(sumOf(r))))));
}
const totalLine = (label, sum, money) => h('div', { style: { display: 'flex', fontWeight: 800, fontSize: '15px' } },
    h('span', { style: { flex: 1 } }, label), h('span', { class: 'num' }, trf('{sum} сум', { sum: money(sum) })));
const numField = (label, control, required) => h('div', { class: 'field' },
    h('label', null, label, required ? h('span', { class: 'req' }, ' *') : null), control);

function openPay(a, list, sum) {
    const { pb, money } = a;
    const idem = a.idem();
    const day = h('input', { type: 'date', value: localYmd(), max: localYmd(), 'data-pay-day': '' });
    const doc = h('input', { type: 'text', maxlength: '60', 'data-pay-doc': '', placeholder: tr('например, 154') });
    a.modal(trf('Деньги от плательщика · {name}', { name: list[0].payer_name || '—' }), 'Wallet', [
        pickedList(list, money, (r) => r.balance),
        totalLine(trf('Счетов: {n}', { n: list.length }), sum, money),
        numField('Когда пришли деньги', day, true),
        numField('Номер платёжного документа', doc),
        h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Запишется как «Перевод» этим днём. В кассу смены сумма не попадает.'),
    ], 'Отметить оплаченными', async () => {
        const on = String(day.value || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) { toast('Укажите день, когда пришли деньги.', 'fail'); return false; }
        const { data, error } = await supabase.rpc('payer_bills_pay', {
            invoice_ids: list.map((r) => r.id), paid_on: on, doc: String(doc.value || '').trim(), expected_total: sum, idempotency_key: idem.key,
        });
        if (error) { toast(trf('Не удалось отметить: {msg}', { msg: error.message || error }), 'fail'); return false; }
        idem.next();
        pb.picked.clear();
        toast(trf('Оплачено счетов: {n} на {sum} сум.', { n: data.n, sum: money(data.sum) }), 'ok');
        a.reload();
        return true;
    }, 560);
}

function openUnpay(a, list, sum) {
    const { pb, money } = a;
    const idem = a.idem();
    const why = h('input', { type: 'text', maxlength: '300', 'data-unpay-why': '' });
    a.modal('Снять отметку об оплате', 'Repeat', [
        pickedList(list, money, (r) => r.total_amount),
        totalLine(trf('Счетов: {n}', { n: list.length }), sum, money),
        numField('Причина', why, true),
        h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Счета снова будут ждать оплаты. Если деньги вернули плательщику, это не сюда, а в «Возврат» счёта.'),
    ], 'Снять отметку', async () => {
        const reason = String(why.value || '').trim();
        if (!reason) { toast('Укажите причину.', 'fail'); return false; }
        const { data, error } = await supabase.rpc('payer_bills_unpay', { invoice_ids: list.map((r) => r.id), reason, idempotency_key: idem.key });
        if (error) { toast(trf('Не удалось снять отметку: {msg}', { msg: error.message || error }), 'fail'); return false; }
        idem.next();
        pb.picked.clear();
        toast(trf('Отметка снята, счетов: {n}.', { n: data.n }), 'ok');
        a.reload();
        return true;
    }, 560);
}

/** Выгрузка Excel: реестр для сверки с плательщиком — то, что на экране. */
export function payerBillsAoa(rows) {
    const head = ['№ счёта', 'Создан', 'Пациент', 'МРН', 'Номер полиса', 'Плательщик', 'Программа', 'Услуги', 'Полная цена', 'Скидка', 'К оплате', 'Оплачено', 'Осталось', 'Статус', 'Дата оплаты', 'Документ'];
    return [head.map((x) => tr(x)), ...rows.map((r) => [
        r.invoice_number || ('#' + r.id), fmtDate(r.created_at), r.patient_name || '', r.mrn || '', r.insurance_policy_number || '',
        r.payer_name || '', programOf(r), r.services || '',
        r.subtotal, r.discount_amount, r.total_amount, r.paid_amount, r.balance,
        tr((STATUS_TAG[r.status] || [r.status])[0]), r.status === 'paid' && r.paid_at ? fmtDate(r.paid_at) : '', r.payer_doc || '',
    ])];
}
