// Cashier — CASHIER_DESIGN_V2. The Касса workspace rebuilt to match the
// production easymed cashier page: teal shift banner (X-отчёт / Внести /
// Изъять / Закрыть смену), 7 KPI tiles, and the «Приём оплат» invoice list
// with status chips, search, payment + cancel actions and Excel export.
// A Head-cashier overview lives below (unchanged from CASHIER_LOCAL_V1).
//
// All money math is server-side (server/services/rpc/cashier.js + billing.js):
//   open_cash_shift / close_cash_shift / cash_shift_summary
//   cash_move        — «Внести» / «Изъять» drawer movements
//   shift_report     — X-отчёт / внутренний отчёт / история смены
//   cashier_invoices — the invoice list + chip aggregates, joined server-side
//   cashier_unbilled — REFERRAL_BILL_V1: «Ждут счёта», визиты со строками без счёта
//   cashier_invoice_search — REFUND_ANY_V1: счета за все дни по строке поиска и
//                      один счёт по номеру (окно «Платежи» из истории и окна визита)
//   record_payment   — stamps payments.shift_id from the cashier's open shift
//   void_invoice     — отмена счёта (только без принятых денег; возвраты — follow-up)
// DEPOSIT_V1 — депозиты ПОРТИРОВАНЫ: чип «ДЕПОЗИТЫ» показывает предоплаты,
// заведённые регистратурой и ждущие приёма. Приём пишет строку в ящик смены
// (rpc/deposits.js), выручкой депозит не становится.

import { supabase } from '../../supabase.js';
import { getScrollTop, setScrollTop } from '../scroll-root.js';   // SCROLL_IN_CONTENT_V1
import { h, Icon, clear, toast, Tag, StatusTag, Avatar, field, fmtDate, fmtDateTime, initials, avColor } from '../ui.js';   // V3120_FIX — fmtDate: «История» падала на ReferenceError
import { tr, trf } from '../i18n.js';   // I18N_COVERAGE_V1 — перевод СНАЧАЛА, подстановка ПОТОМ
import { printableSheet } from './doc-settings.js?v=noqr1';
import { moneyDisplay, moneyNumber } from '../../shared/money-input.js?v=mi2';   // MONEY_INPUT_V2
import { IN_BED_STATUSES } from '../../shared/admission-status.js';   // DEBT_FLOW_V1 — «пациент ещё на койке» в окне отмены
import { loadInvoiceLines, performersByItem, packagesByItem, packageItemName, tiersByItem, tierItemName, dobAge, paymentLines, printInvoiceCheck, invoiceSheetData, printSlip } from './receipt-print.js?v=rp1';   // VISIT_TIER_SHOWN_CASHIER_V1 — tiersByItem, tierItemName: «(второй визит)» на чеке   // INVOICE_QUEUE_V1 — тот же сбор талонов, что у чека   // CASH_CHECK_PRINT_V1 — бланк «Кассовый чек» из Настройки → Документы   // V3120_FIX — чек по платежам, счёт и квитанция одной сборкой
import { PRINT_FONT_FACE_CSS } from '../../shared/print-fonts.js';   // ONEST_TYPOGRAPHY_V1 — @font-face для печатных окон
import { dateNumeric } from '../../shared/date-words.js';   // V3120_FIX — дата чека не зависит от языка ОС
import { localYmd, cardRemaining } from '../discount-rules.js';   // CARD_BALANCE_V1
import { searchTokens } from '../patient-search.js';   // CARD_SALE_V1 — поиск покупателя карты
import { canOfferLineFix, openLineFix, openRebill, openRefundSwap, invoiceSwappable, openLabTubeLine } from './cashier-line-fix.js?v=refbill4';   // REFUND_SWAP_V1 — «Заменить услугу» в окне «Платежи»; CASHIER_HEAD_V1 — «Исправить услуги» по праву кассы; CASHIER_PAID_SWAP_V1 — «Выставить заново»; REFERRAL_BILL_V1 — «Выставить счёт» (title, «Кому счёт» со дня визита, штамп) · REFBILL_REVIEW_V1 — плательщик карты перечитывается, отказ перечитывает строки
import { discountNoteText } from '../discount-note.js';   // DISCOUNT_V2 (ревью S1 L-4) — причина скидки на языке экрана
import { newPayerBillsState, loadPayerBillsChip, ensurePayerBills, payerBillsView, paintPayerBills, payerBillsAoa } from './payer-bills.js';   // PAYER_BILLS_V1 — «Страховые и компании»: счета плательщиков и отметка оплаты многих сразу
import { printInvoiceAct } from './payer-act.js?v=act1';   // REFERRAL_BILL_V1 — акт по счёту плательщику, та же сборка, что у мастера визита
import { canCloseOtherShifts, canSwapPaidLines } from '../permissions.js';
import { cashbackLimitText } from '../wallet-history.js';   // CASHBACK_LIMIT_V1 — чем ограничен кэшбэк, словами
import { canCashierDiscount, canChangePaidDiscount } from '../permissions.js';   // CASHIER_DISCOUNT_V1 — «Кассир может давать скидку»; DISCOUNT_CHANGE_PAID_V1 — и денежная роль   // REFUND_SWAP_V1 — canSwapPaidLines: право строк и денежная роль; CASHIER_HEAD_V1 — «Старший кассир: Изменение» (явное) закрывает чужую смену
import { watchScreen } from '../live.js';   // LIVE_REFRESH_V1 — касса обновляется сама (без ?v=: один клиент потока на вкладку)
import { tierChipNodes, loadLineTiers } from './tier-chip.js';   // VISIT_TIER_SHOWN_CASHIER_V1 — «Второй визит» / «Повторный визит» у строк кассы
import { releaseSelect, releaseChoiceNeeded } from '../release-select.js';   // RELEASE_SELECT_V1 — «Что можно оказать сейчас» при частичной оплате и долге

// DEPOSIT_WALLET_V1 — «С баланса»: оплата и возврат через баланс пациента.
// CARD_BALANCE_V1 — «Подарочная карта»: оплата остатком карты / сертификата.
const METHOD_RU = { cash: 'Наличные', card: 'Карта', transfer: 'Перевод', acquiring: 'Эквайринг', wallet: 'С баланса', gift_card: 'Подарочная карта' };
// DEPOSIT_METHOD_BY_CASHIER_V1 — у ДЕПОЗИТА три способа, а не четыре: их берут
// у окошка. METHOD_RU выше шире, потому что описывает ещё и старые платежи, где
// «Перевод» встречается. Живёт на уровне модуля — окно приёма (ниже) вне
// paintDeposits, и держать словарь внутри значило бы прятать его от окна.
const DEP_METHODS = [['cash', 'Наличные'], ['card', 'Карта'], ['acquiring', 'Эквайринг']];

// CASH_CHECK_PRINT_V1 — после приёма оплаты сразу печатаем кассовый чек
// (вариант «Кассовый чек» из Настройки → Документы) и дублируем на нём БЛОК
// НОМЕРОВ ОЧЕРЕДИ пациента: чек выдают то на регистратуре, то в кассе — с
// номерами на чеке пациенту удобно в любом случае. issue_queue_numbers
// идемпотентен, так что повторная печать не выдаёт новых номеров.
// Best-effort: сбой печати никогда не блокирует принятую оплату.
// RECEIPT_PATIENT_ID_V1 — «14.03.1984 · 42 г.» одной строкой. Возраст берём на
// момент печати; пустая/битая дата не должна печатать «NaN г.».
const GENDER_RU = { male: 'Мужской', female: 'Женский', other: '—' };
// V3120_FIX — одна функция с перепечаткой (receipt-print.js). Здесь «г.»
// прогонялось через перевод ИНТЕРФЕЙСА: кассир на узбекском экране получал
// узбекское слово посреди русского бланка.
function fmtDobAge(iso) { return dobAge(iso); }

// V3120_FIX — ключ повтора денежной операции. Двойной щелчок или повтор после
// обрыва связи приходит на сервер с тем же ключом, и сервер отвечает прежним
// результатом, не проводя деньги второй раз.
// V3120_FINAL (I1) — ключ живёт только до УДАЧНОЙ операции: после неё окно
// берёт новый (idem.next()). Сервер отвечает прежней квитанцией, только если
// форма та же (иначе 409), а окно, из которого после удачной первой части
// отправляют остаток (упал «Оставить как долг», окно открыто), со старым
// ключом получало квитанцию первой части — остаток не записывался.
function idemKeeper() {
    let key = newIdemKey();
    return { get key() { return key; }, next() { key = newIdemKey(); } };
}
function newIdemKey() {
    try { if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID(); } catch (e) { /* ниже запасной */ }
    return 'k' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
}

// REPRINT_DOCS_V1 — A4-счёт по строке кассы (бланк «Счёт» из Настройки →
// Документы). Состав тянем из invoice_items: список кассы знает только первую
// позицию и «+N ещё», а на счёте должны быть все.
async function printInvoiceSheet(inv) {
    try {
        const { data: items } = await supabase.from('invoice_items')
            .select('id, description, quantity, unit_price, total, discount_amount').eq('invoice_id', inv.id);
        // INVOICE_QUEUE_V1 — талоны и на СЧЁТЕ, не только на чеке. Пациенту всё
        // равно, какую из двух бумаг ему дали: номер очереди нужен на той, что
        // у него в руках. Сбор общий с чеком (receipt-print.js) и best-effort —
        // пустой список печати не мешает.
        // RECEIPT_DOB_PERFORMER_V1 — очередь и исполнители одним запросом: раньше
        // счёт брал только очередь, поэтому «Исполнитель» на нём не появлялся.
        const lines = await loadInvoiceLines(supabase, inv.id);
        // V3120_FIX — та же сборка, что у окна визита и мастера записи: статус
        // словом (было «PARTIAL»), голая дата (было «Дата Дата …»), «Оплачено» и
        // «Остаток» ставит сам бланк по paid.
        const data = invoiceSheetData({
            inv,
            items: items || [],
            patient: { full_name: inv.patient_name, mrn: inv.mrn, date_of_birth: inv.date_of_birth, phone: inv.phone },
            payerName: inv.payer_id ? (inv.payer_name || '') : '',
            methods: inv.methods ? String(inv.methods).split(',') : [],
            lines,
        });
        printableSheet({ type: 'invoice', idLine: data.docNo, data });
    } catch (e) {
        console.warn('[cashier] invoice print:', e && e.message);
        toast(trf('Не удалось напечатать счёт: {msg}', { msg: (e && e.message) || e }), 'fail');
    }
}

// V3120_FIX (FATAL) — чек называет КАЖДЫЙ платёж этой операции (способ +
// сумма), «Оплачено» всего по счёту и «Остаток». Раньше сюда приходили сумма и
// ОДИН способ, а бланк печатал рядом с ним сумму всего счёта: раздельная
// частичная оплата «100 000 наличными + 50 000 картой» выходила чеком
// «Наличные 378 001». inv — строка кассы ДО оплаты, поэтому её paid_amount —
// внесённое раньше. Старый вызов (inv, сумма, способ) понимается как один платёж.
async function printFiscalCheck(inv, tenders, legacyMethod, opts = {}) {   // CASHIER_PAID_SWAP_V1 — opts.subtitle («Доплата»)
    const legacy = !Array.isArray(tenders);
    const list = legacy ? [{ method: legacyMethod || 'cash', amount: Number(tenders) || 0 }] : tenders;
    // Старый вызов не знал, снята строка до оплаты или после, — «ранее
    // оплачено» для него не выводим.
    const paidBefore = legacy ? 0 : Math.max(0, Number(inv.paid_amount) || 0);
    const paidNow = list.reduce((a, t) => a + (Number(t.amount) || 0), 0);
    try {
        const { data: items } = await supabase.from('invoice_items')
            .select('id, description, quantity, unit_price, total, discount_amount').eq('invoice_id', inv.id);
        const itemIds = (items || []).map(i => i.id);
        let queue = [];
        let perfByItem = {};   // RECEIPT_DOB_PERFORMER_V1
        let pkgByItem = {};    // PACKAGES_V1
        let tierByItem = {};   // VISIT_TIER_SHOWN_CASHIER_V1 — «(второй визит)» на чеке
        if (itemIds.length) {
            const { data: vsRows } = await supabase.from('visit_services')
                .select('id, invoice_item_id, queue_key, queue_no, price_tier, package_price, services(name), doctor_id(full_name, specialty, role), service_templates(name, discount_percent, is_package)')   // CLINIC_API_FIX_V1; SERVICES_PACKAGES_V1 — «пакет» на чеке только у пакета (is_package, packagesByItem); price_tier, package_price: VISIT_TIER_SHOWN_CASHIER_V1
                .in('invoice_item_id', itemIds);
            // RECEIPT_DOB_PERFORMER_V1 — тот же запрос отдаёт и исполнителя.
            perfByItem = performersByItem(vsRows);
            pkgByItem = packagesByItem(vsRows);
            tierByItem = tiersByItem(vsRows);   // VISIT_TIER_SHOWN_CASHIER_V1
            const ids = (vsRows || []).map(r => r.id);
            if (ids.length) {
                const { data: tickets, error: qErr } = await supabase.rpc('issue_queue_numbers', { p_ids: ids });
                if (!qErr) {
                    const nameByVs = new Map((vsRows || []).map(r => [r.id, (r.services && r.services.name) || '']));
                    queue = (tickets || []).map(t => ({
                        service: nameByVs.get(t.visit_service_id) || 'Услуга',
                        label: t.label || '', number: t.number, key: t.queue_key || '',
                    }));
                }
            }
        }
        const u = (window.easymed && window.easymed.state && window.easymed.state.user) || {};
        // PRINT_AUTO_V1 — чек открывается сам после оплаты: только показ, печать — кнопкой окна.
        printableSheet({ type: 'fiscal', idLine: inv.invoice_number || String(inv.id), autoPrint: false, data: {
            docNo: inv.invoice_number || String(inv.id),
            date: dateNumeric(new Date(), { withTime: true }),
            patientName: inv.patient_name || '—',
            mrn: inv.mrn || '',
            // RECEIPT_PATIENT_ID_V1 — по чеку сверяют пациента в лаборатории.
            // Возраст СЧИТАЕТСЯ при печати, а не хранится: иначе чек, выданный
            // год назад, называл бы неверный возраст.
            dob: fmtDobAge(inv.date_of_birth),
            sex: GENDER_RU[String(inv.gender || '').toLowerCase()] || '',
            cashier: u.full_name || u.username || '',
            items: (items || []).map(it => ({
                name: packageItemName(tierItemName(it.description || 'Услуга', tierByItem[it.id]), pkgByItem[it.id], it.discount_amount), qty: it.quantity, price: it.unit_price,   // PACKAGES_V1 · VISIT_TIER_SHOWN_CASHIER_V1 — «(второй визит)»
                ...(perfByItem[it.id] || {}),   // RECEIPT_DOB_PERFORMER_V1
            })),
            subtotal: inv.subtotal, discount: inv.discount_amount,
            total: inv.total_amount,
            payments: paymentLines(list), paidBefore, paid: paidBefore + paidNow,
            subtitle: (opts && opts.subtitle) || '',   // CASHIER_PAID_SWAP_V1 — «Доплата» после замены в оплаченном счёте
            queue,   // QUEUE_TICKET_V1 — номера очереди на чеке
        } });
    } catch (e) { console.warn('[cashier] check print:', e && e.message); }
}

// Reasons for cash-drawer movements (reference «Касса», same list as production).
const CASH_IN_ARTICLES = [
    'Возврат подотчётных средств', 'Спонсорская помощь', 'Продажа ТМЦ / имущества',
    'Аренда помещений', 'Поступление от партнёра', 'Прочее',
];
const CASH_OUT_ARTICLES = [
    'Хозяйственные расходы', 'Закуп медикаментов', 'Зарплата / аванс', 'Коммунальные платежи',
    'Аренда', 'Транспорт', 'Канцелярия', 'Инкассация', 'Трансфер в казначейство', 'Прочее',
];


// MONEY_INPUT_V2 — превращает поле в денежное: текст, живое разделение тысяч
// («40 000»), значение читается moneyVal(inp). Применяется ко всем суммам кассы.
//
// Разбор вынесен в shared/money-input.js. Здесь он был написан регулярками
// /D+/g и /^d+$/ — БЕЗ обратной косой, то есть по литеральной букве «D» вместо
// «не цифра». Пробел-разделитель тысяч не вычищался, Number('5 0000') давал
// NaN, а NaN || 0 — ноль: поле «Сумма» схлопывалось в «0» на пятой цифре, и
// любая сумма от тысячи уходила на сервер нулём. В модуле у этого есть тесты,
// в DOM-обёртке их не напишешь.
function moneyfy(inp) {
    inp.type = 'text'; inp.inputMode = 'numeric'; inp.autocomplete = 'off';
    if (inp.value) inp.value = moneyDisplay(inp.value);
    inp.addEventListener('input', () => {
        const caretFromEnd = inp.value.length - (inp.selectionStart ?? inp.value.length);
        inp.value = moneyDisplay(inp.value);
        const pos = Math.max(0, inp.value.length - caretFromEnd);
        try { inp.setSelectionRange(pos, pos); } catch (e) {}
    });
    return inp;
}
function moneyVal(inp) { return moneyNumber(inp.value); }

const RU_M_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

function fmtPrice(n) {
    const v = Math.round(Number(n) || 0);
    const sign = v < 0 ? '-' : '';
    return sign + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
const hhmm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
// «16 июл. 18:45» — the shift banner
function fmtRuShort(iso) {
    const d = new Date(iso);
    return `${d.getDate()} ${RU_M_SHORT[d.getMonth()]}. ${hhmm(d)}`;
}
// «30 июля 2026 г. в 11:31» — the СОЗДАН column
function fmtRuLong(iso) {
    // I18N_COVERAGE_V1 — единый локале-зависимый формат из ui.js вместо русской сборки, которую tr() не найдёт
    return fmtDateTime(iso);
}
// CASHIER_ROW_FIT_V1 — «16.08.2026 21:25» for the СОЗДАН column. Distinct from
// fmtRuShort above, which drops the year and is what the shift banner, the
// printed receipts and the payment log already use — this needs the year and a
// constant width, they need brevity.
function fmtRuNumeric(iso) {
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${hhmm(d)}`;
}
const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// V3120_FIX — сводка до первой записи дня отдаёт ВИРТУАЛЬНУЮ смену (id: null,
// смена ещё не заведена). Номера у неё нет: «CASHIER/0null» на экране и в
// X-отчёте было бы мусором.
const shiftNo = (shift) => (shift && shift.id != null) ? 'CASHIER/' + String(shift.id).padStart(5, '0') : 'CASHIER/—';

// =============================================================================
// CASHIER WORKSPACE (Касса) — nav id 'cashier-shifts'
// =============================================================================
const state = {
    filter: 'unpaid',       // 'unpaid' | 'debt' | 'partial' | 'paid' | 'cancelled' | 'refunds' | 'all'
    search: '',
    rows:   [],
    counts: null,
    deposits: [],   // DEPOSIT_V1 — ждущие приёма предоплаты
    cards: [],      // CARD_SALE_V1 — подарочные карты и сертификаты (проданные и выданные без оплаты)
    refunds: { from: null, to: null, rows: [], totals: null },   // CASHIER_PAID_SWAP_V1 — «Возвраты и отмены» за период
    unbilled: { rows: [], totals: null, found: null, pendingQ: null },   // REFERRAL_BILL_V1 — «Ждут счёта»: визиты со строками без счёта (filter 'unbilled'); REFBILL_REVIEW_V1 — found: ответ поиска сервера { q, rows, totals, error }
    payerBills: newPayerBillsState(),   // PAYER_BILLS_V1 — «Страховые и компании» (filter 'payers')
    found: { result: null, pendingQ: null },   // REFUND_ANY_V1 — счета за все дни по строке поиска (cashier_invoice_search): result { q, rows, has_more, error }
};

// LIVE_REFRESH_V1 (3.22.0, владелец 2026-11-08) — «КАССА ОБНОВЛЯЕТСЯ САМА». Счёт,
// выставленный регистратурой, оплата на соседней кассе, направленный пациент («Ждут
// счёта») появлялись только по «Обновить». Теперь касса подписана на изменения
// (live.js, правило 'cashier' в live-relevance.js) и перечитывается тихо (paintQuiet):
// новое собирается в стороне и встаёт на место одним шагом — фильтр, поиск и
// прокрутка на месте, без «пустой кассы» на время запроса и без уведомлений. Пока
// открыто окно (оплата, возврат, отмена, «История»), курсор в поле поиска или панель
// скрыта — ждёт (правило занятости live.js). Одна подписка на модуль: новое открытие
// раздела снимает прежнюю.
let liveStop = null;
// Ревью M1 (3.22.0) — ОДИН НОМЕР ПЕРЕРИСОВКИ НА ОБЕ ДОРОГИ. «Обновить» (paint) и тихое
// перечитывание (paintQuiet) читали сервер параллельно и не знали друг о друге: кассир
// жмёт «Обновить» ровно тогда, когда приходит событие о новом счёте, и подмена тихого
// пути вставала между clear и последним appendChild у paint — два «Приёма оплат» с
// двумя «Оплатить» на один счёт. Теперь каждая сборка берёт ++paintSeq и, дождавшись
// сервера, сверяет его: началась сборка новее — свой результат выбрасывает (и в state
// прочитанное не пишет — loadInvoices сверяет тот же номер).
let paintSeq = 0;

export async function renderCashier(container) {
    if (liveStop) { liveStop(); liveStop = null; }   // LIVE_REFRESH_V1
    clear(container);
    state.filter = 'unpaid';
    state.search = '';
    state.payerBills = newPayerBillsState();   // PAYER_BILLS_V1 — фильтры и отмеченное прошлого захода не остаются
    const root = h('div', { class: 'fade-in' });
    container.appendChild(root);
    await paint(root);
    liveStop = watchScreen({ root, screen: 'cashier', reload: (ctx) => paintQuiet(root, ctx) });   // LIVE_REFRESH_V1
}

// Ревью L4 — горизонтальная прокрутка таблицы счетов (узкий экран кассы).
function tableScroll(root) {
    try { return root && typeof root.querySelector === 'function' ? root.querySelector('[data-cashier-scroll]') : null; } catch (_) { return null; }
}

/**
 * LIVE_REFRESH_V1 — тихое перечитывание кассы. Сбой сети — на экране прежнее (без
 * уведомления: следующее изменение перечитает). Экспорт — для проверки.
 * Ревью M4 — canSwap (live.js watchScreen): спрашивается прямо перед подменой. Кассир
 * успел открыть окно или щёлкнуть в поиск — прочитанное не подменяется, а возвращается
 * функцией подмены: live.js вызовет её, когда касса свободна.
 * @returns {Promise<boolean|function>} перерисовано ли, или отложенная подмена
 */
export async function paintQuiet(root, { canSwap = null } = {}) {
    const seq = ++paintSeq;   // ревью M1
    let summary;
    try {
        const { data, error } = await supabase.rpc('cash_shift_summary', {});
        if (error) return false;
        summary = data;
    } catch (e) { return false; }
    if (seq !== paintSeq) return false;   // ревью M1 — началась сборка новее
    const parts = [];
    let card = null;
    if (!summary || !summary.shift) parts.push(openShiftCard(root));
    else {
        parts.push(shiftBanner(root, summary));
        parts.push(kpiTiles(summary));
        card = await paymentsCard(root, summary, { quiet: true, seq });
        if (!card) return false;
        parts.push(card);
    }
    const swap = () => swapQuiet(root, parts, seq, card);
    if (typeof canSwap === 'function' && !canSwap()) return swap;   // ревью M4 — придержать
    return swap();
}

// Подмена одним шагом: прокрутка страницы и таблицы на месте; поле поиска — новое, но с
// тем, что человек успел набрать в прежнем (его набор ещё ждал 200 мс в _searchTimer).
function swapQuiet(root, parts, seq, card) {
    if (seq !== paintSeq || root.isConnected === false) return false;   // ревью M1
    const ui = card && card.__searchUi;
    const oldInp = _searchInput;
    // Набор, ещё не дошедший до state.search (500 мс дебаунса поисковых полей ui.js
    // SEARCH_DEBOUNCE_V1 и 200 мс _searchTimer), берём прямо из поля: state.search пишут
    // только само поле и новое открытие кассы, так что «поле ≠ state.search» — это он.
    const typed = ui && oldInp && oldInp !== ui.inp && typeof oldInp.value === 'string' && oldInp.value !== state.search ? oldInp.value : null;
    const oldScroll = tableScroll(root);
    const left = oldScroll ? Number(oldScroll.scrollLeft) || 0 : 0;   // ревью L4
    const y = getScrollTop();   // SCROLL_IN_CONTENT_V1
    clear(root);
    for (const p of parts) root.appendChild(p);
    if (ui) {
        _searchInput = ui.inp;
        if (_searchTimer) { clearTimeout(_searchTimer); _searchTimer = null; }   // набор прежнего поля — уже в typed
        if (typed != null) state.search = typed;
        if (ui.inp.value !== state.search) ui.inp.value = state.search;
        // Пока новое было придержано, человек мог поменять поиск или чип в прежней
        // карточке — новая перерисовывается под то, что он выбрал сейчас.
        const built = card.__builtWith || {};
        if (built.search !== state.search || built.filter !== state.filter) ui.onChange();
    }
    if (left) { const sc = tableScroll(root); if (sc) sc.scrollLeft = left; }
    if (y && getScrollTop() !== y) setScrollTop(y);   // SCROLL_IN_CONTENT_V1
    return true;
}

async function paint(root) {
    const seq = ++paintSeq;   // ревью M1 — тихое перечитывание, начатое раньше, отступит
    clear(root);

    let summary;
    try {
        const { data, error } = await supabase.rpc('cash_shift_summary', {});
        if (error) throw error;
        summary = data;
    } catch (e) {
        if (seq !== paintSeq) return;
        root.appendChild(h('div', { class: 'card', style: { padding: '18px' } },
            h('div', { class: 'empty' }, trf('Не удалось загрузить кассу: {msg}', { msg: (e && e.message) || e }))));
        return;
    }
    if (seq !== paintSeq) return;   // ревью M1

    if (!summary || !summary.shift) { root.appendChild(openShiftCard(root)); return; }

    root.appendChild(shiftBanner(root, summary));
    root.appendChild(kpiTiles(summary));
    const card = await paymentsCard(root, summary, { seq });
    if (seq !== paintSeq || !card) return;   // ревью M1 — сборка новее уже на экране
    root.appendChild(card);
}

// ---- No open shift ----------------------------------------------------------
function openShiftCard(root) {
    const card = h('div', { class: 'card', style: { padding: '26px', textAlign: 'center' } },
        h('div', { style: { color: 'var(--ink-400)', marginBottom: '8px' } }, Icon('Wallet', { size: 32 })),
        h('h3', { style: { margin: '0 0 4px' } }, 'Смена не открыта'),
        h('p', { class: 'muted', style: { fontSize: '13.5px', margin: '0 0 16px' } },
            'Откройте смену, чтобы принимать оплаты. Укажите наличные, которые уже лежат в кассе, как начальный остаток.'),
    );
    card.appendChild(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openShiftModal(root) },
        Icon('Plus', { size: 14 }), ' Открыть смену'));
    return card;
}

function openShiftModal(root) {
    const floatInp = moneyfy(h('input', { type: 'number', min: '0', step: '1', value: '0' }));
    modal('Открыть смену', 'Wallet',
        [field('Начальный остаток (наличные в кассе)', floatInp, { required: true })],
        'Открыть смену',
        async () => {
            const v = moneyVal(floatInp);
            if (!Number.isFinite(v) || v < 0) { toast('Укажите корректный начальный остаток.', 'fail'); return false; }
            const { error } = await supabase.rpc('open_cash_shift', { opening_float: v });
            if (error) { toast((error.message) || 'Не удалось открыть смену.', 'fail'); return false; }
            toast('Смена открыта', 'ok');
            await paint(root);
            return true;
        });
}

// ---- Teal shift banner -------------------------------------------------------
function shiftBanner(root, summary) {
    const { shift, totals } = summary;
    const stale = ymdLocal(new Date(shift.opened_at)) !== ymdLocal(new Date());

    const bannerBtn = (label, icon, onclick, opts = {}) => h('button', {
        type: 'button', onclick,
        style: {
            display: 'inline-flex', alignItems: 'center', gap: '7px',
            padding: '9px 14px', borderRadius: '10px', cursor: 'pointer',
            fontFamily: 'inherit', fontSize: '12.5px', fontWeight: 600,
            border: '1px solid ' + (opts.danger ? '#dc2626' : 'rgba(255,255,255,0.28)'),
            background: opts.danger ? '#dc2626' : 'rgba(255,255,255,0.12)',
            color: '#fff', whiteSpace: 'nowrap',
            transition: 'background .1s',
        },
        onmouseenter: (e) => { e.currentTarget.style.background = opts.danger ? '#b91c1c' : 'rgba(255,255,255,0.22)'; },
        onmouseleave: (e) => { e.currentTarget.style.background = opts.danger ? '#dc2626' : 'rgba(255,255,255,0.12)'; },
    }, Icon(icon, { size: 14 }), label);

    return h('div', {
        style: {
            background: 'var(--brand-gradient)',   // BRAND_GRADIENT_V1 — синий верхней полосы
            borderRadius: '16px', padding: '16px 20px', marginBottom: '16px',
            display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap',
            boxShadow: '0 4px 14px rgba(36,66,111,0.18)',
        },
    },
        h('div', {
            style: {
                width: '44px', height: '44px', borderRadius: '12px', flex: '0 0 auto',
                background: 'rgba(255,255,255,0.14)', color: '#fff',
                display: 'grid', placeItems: 'center',
            },
        }, Icon('Wallet', { size: 20 })),
        h('div', { style: { minWidth: 0 } },
            h('div', { style: { color: '#fff', fontWeight: 700, fontSize: '15px' } },
                (summary.cashier_name || 'Кассир') + (summary.branch_name ? ' · ' + summary.branch_name : '')),
            h('div', { style: { color: 'rgba(255,255,255,0.75)', fontSize: '12.5px', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                trf('Смена {no} · открыта {when} · платежей: {n}', { no: shiftNo(shift), when: fmtRuShort(shift.opened_at), n: totals.count }),
                stale ? h('span', {
                    style: {
                        background: '#fbe8b5', color: '#7a5b00', borderRadius: '999px',
                        padding: '2px 10px', fontSize: '12.5px', fontWeight: 600,
                    },
                }, 'смена не сегодняшняя — закройте и откройте новую') : null,
            ),
        ),
        h('span', { style: { flex: '1 1 auto' } }),
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            bannerBtn('Внутренний отчёт', 'Print', () => printShiftReport(true)),
            bannerBtn('X-отчёт', 'Doc', () => xReportModal()),
            bannerBtn('Внести', 'Plus', () => moveModal(root, 'in')),
            bannerBtn('Изъять', 'ArrowUp', () => moveModal(root, 'out')),
            // SHIFT_AUTO_V2 — смена закрывается сама в полночь; ручной кнопки нет
        ),
    );
}

// ---- KPI tiles ----------------------------------------------------------------
function kpiTiles(summary) {
    const { shift, totals } = summary;
    const cashIn = (totals.cash || 0) + (summary.cash_in || 0);

    // CASHIER_KPI_STRIP_V1 (2026-11-21, владелец: «make the design different …
    // more premium and accurate»). Сводка смены — ОДНА панель, а не семь
    // цветных коробок: показатели разделены волосяными линиями (сетка с
    // зазором 1px на подложке линии — перенос строки не рвёт разделители),
    // смысл цвета — точка у подписи. «Остаток наличных» — итог смены, ради
    // которого кассир смотрит сюда, — единственная залитая ячейка.
    // Стили — admin-views.css (.cash-kpi*). Аргумент icon прежних вызовов не
    // используется.
    const tile = (icon, dot, key, label, value, sub) => h('div', {
        class: 'cash-kpi' + (key ? ' cash-kpi--key' : ''), 'data-cash-tile': '',
    },
        h('div', { class: 'cash-kpi-l' }, h('span', { class: 'cash-kpi-dot', style: { background: dot } }), label),
        h('div', { class: 'cash-kpi-v' },
            h('span', { class: 'cash-kpi-n' }, value),
            h('span', { class: 'cash-kpi-c' }, 'сум'),   // V3120_FIX — было «UZS»
            sub ? h('span', { class: 'cash-kpi-sub' }, sub) : null,
        ),
    );

    return h('div', { class: 'cash-kpis' },
        tile('Doc',      'var(--ink-400)',           false, 'Старт смены',      fmtPrice(shift.opening_float)),
        tile('Check',    'var(--ok-600, #16a34a)',   false, 'Оплачено счетов',  fmtPrice(totals.total), trf('{n} платеж.', { n: totals.count })),
        tile('Plus',     'var(--ok-600, #16a34a)',   false, 'Приход наличных',  fmtPrice(cashIn)),
        tile('ID',       '#4f46e5',                  false, 'Оплата картой',    fmtPrice(totals.card)),
        tile('Activity', '#2563eb',                  false, 'Эквайринг',        fmtPrice(totals.acquiring || 0)),
        tile('ArrowUp',  'var(--crit-600, #dc2626)', false, 'Расход наличных',  fmtPrice(summary.cash_out)),
        tile('Wallet',   '#fff',                     true,  'Остаток наличных', fmtPrice(summary.expected_drawer)),
    );
}

// ---- Внести / Изъять ----------------------------------------------------------
function moveModal(root, kind) {
    const isIn = kind === 'in';
    const amtInp = moneyfy(h('input', { type: 'number', min: '0', step: '1', value: '' }));
    const artSel = h('select', null, ...(isIn ? CASH_IN_ARTICLES : CASH_OUT_ARTICLES).map(a => h('option', { value: a }, a)));
    const noteInp = h('input', { type: 'text', placeholder: 'Комментарий (необязательно)' });
    const idem = idemKeeper();   // V3120_FIX + V3120_FINAL (I1)
    modal(isIn ? 'Внести наличные' : 'Изъять наличные', isIn ? 'Plus' : 'ArrowUp',
        [
            field('Сумма', amtInp, { required: true }),
            field('Статья', artSel),
            field('Примечание', noteInp),
        ],
        isIn ? 'Внести' : 'Изъять',
        async () => {
            const v = moneyVal(amtInp);
            if (!Number.isFinite(v) || v <= 0) { toast('Укажите сумму больше нуля.', 'fail'); return false; }
            const { error } = await supabase.rpc('cash_move', { kind, amount: v, article: artSel.value, note: noteInp.value || '', idempotency_key: idem.key });
            if (error) { toast((error.message) || 'Не удалось выполнить операцию.', 'fail'); return false; }
            idem.next();
            toast(isIn ? 'Наличные внесены' : 'Наличные изъяты', 'ok');
            await paint(root);
            return true;
        });
}

// ---- X-отчёт / История / печать ------------------------------------------------
async function loadShiftReport(shiftId = null) {
    // CASHIER_HEAD_V1 — старший кассир открывает отчёт ЛЮБОЙ смены.
    const { data, error } = await supabase.rpc('shift_report', shiftId != null ? { shift_id: shiftId } : {});
    if (error) { toast(error.message || 'Не удалось получить отчёт.', 'fail'); return null; }
    return data;
}

function xReportModal(shiftId = null) {
    loadShiftReport(shiftId).then((r) => {
        if (!r) return;
        const line = (label, value, strong) => h('div', { class: 'row', style: { padding: '7px 0', borderBottom: '1px solid var(--ink-50)', fontSize: '13.5px' } },
            h('span', { style: { color: 'var(--ink-600)' } }, label),
            h('span', { class: 'grow' }),
            h('span', { class: 'num', style: { fontWeight: strong ? 800 : 600, color: strong ? 'var(--primary-700)' : 'var(--ink-900)' } }, value));
        modal(trf('X-отчёт · {no}', { no: shiftNo(r.shift) }), 'Doc',
            [
                h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '10px' } },
                    trf('Открыта {when} · касса остаётся открытой', { when: fmtRuShort(r.shift.opened_at) })),
                line('Старт смены', fmtPrice(r.shift.opening_float)),
                line('Наличные', fmtPrice(r.totals.cash)),
                line('Карта', fmtPrice(r.totals.card)),
                line('Перевод', fmtPrice(r.totals.transfer)),
                line('Эквайринг', fmtPrice(r.totals.acquiring)),
                line(trf('Всего оплат ({n} платеж.)', { n: r.totals.count }), fmtPrice(r.totals.total)),
                line('Внесения', fmtPrice(r.cash_in)),
                line('Изъятия', fmtPrice(r.cash_out)),
                line('Остаток наличных', fmtPrice(r.expected_drawer), true),
            ],
            'Печать',
            async () => { printReportDoc(r, false); return false; });
    });
}

// CASHIER_HISTORY_ALL_V2 — «История операций»: the FULL feed, not just the
// current shift. Every invoice event and every payment/возврат (direct read of
// the registered payments table; invoices missing from the loaded «Приём
// оплат» rows are resolved with one extra invoices read), plus drawer
// movements — full cash_movements history when that table is readable via
// /api/db, else the current shift's from shift_report. Grouped by day, newest
// first; each positive payment carries a «Возврат» action (refund_payment RPC).
async function historyModal(root) {
    const invById = new Map(state.rows.map(r => [r.id, r]));

    let payRows = [];
    try {
        const { data } = await supabase.from('payments')
            .select('id, invoice_id, amount, method, paid_at, notes')
            .order('paid_at', { ascending: false }).limit(500);
        payRows = data || [];
    } catch (e) { /* the feed still shows invoices */ }

    // Resolve invoice labels the loaded list doesn't hold (older than its cap).
    const extraInv = new Map();
    const missing = [...new Set(payRows.map(p => p.invoice_id))].filter(id => id != null && !invById.has(id));
    if (missing.length) {
        try {
            const { data } = await supabase.from('invoices')
                .select('id, invoice_number, patients(full_name)').in('id', missing).limit(500);
            for (const r of (data || [])) {
                extraInv.set(r.id, { id: r.id, invoice_number: r.invoice_number, patient_name: (r.patients && r.patients.full_name) || '' });
            }
        } catch (e) { /* leave unresolved */ }
    }
    const invInfo = (id) => invById.get(id) || extraInv.get(id) || null;

    let moveRows = [];
    try {
        const { data, error } = await supabase.from('cash_movements')
            .select('id, kind, amount, article, note, created_at')
            .order('id', { ascending: false }).limit(300);
        if (error || !data) throw new Error('cash_movements not readable');
        moveRows = data;
    } catch (e) {
        try {
            const { data } = await supabase.rpc('shift_report', {});
            moveRows = (data && data.movements) || [];
        } catch (e2) { moveRows = []; }
    }

    const events = [];
    for (const inv of state.rows) events.push({ t: inv.created_at, kind: 'invoice', inv });
    for (const p of payRows)      events.push({ t: p.paid_at, kind: p.amount < 0 ? 'refund' : 'payment', p });
    for (const m of moveRows)     events.push({ t: m.created_at, kind: 'move', m });
    events.sort((a, b) => new Date(b.t || 0) - new Date(a.t || 0));

    // Two-line rows: bold title + amount on top, full details below (no truncation).
    const line = (time, title, titleColor, sub, right, action) => h('div', { style: { padding: '9px 0', borderBottom: '1px solid var(--ink-50)' } },
        h('div', { class: 'row', style: { gap: '10px', fontSize: '12.5px', alignItems: 'center' } },
            h('span', { class: 'muted num', style: { flex: '0 0 44px' } }, time),
            h('span', { style: { flex: 1, minWidth: 0, fontWeight: 700, color: titleColor || 'var(--ink-900)' } }, title),
            action || null,
            right),
        sub ? h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '3px 0 0 54px', lineHeight: 1.5, wordBreak: 'break-word' } }, sub) : null,
    );

    const refundBtnSmall = (p) => h('button', {
        class: 'btn btn-outline btn-sm', type: 'button',
        style: { color: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-200, #fecaca)' },
        onclick: () => openRefundConfirm(p, invInfo(p.invoice_id), root),
    }, 'Возврат');
    // REFUND_ANY_V1 — строка истории открывает полное окно «Платежи» своего
    // счёта (вернуть услугу, вернуть оплату), а не только возврат одного
    // платежа. Счёт читается с сервера по номеру: в истории — и вчерашние.
    // Депозиты и продажи карт возвращаются в своих вкладках — здесь кнопки нет.
    const openBtn = (invoiceId, number) => (invoiceId == null || /^(DEP|CARD)-/.test(String(number || ''))) ? null : h('button', {
        class: 'btn btn-outline btn-sm', type: 'button', 'data-history-open': String(invoiceId),
        onclick: () => openInvoiceById(invoiceId, root),
    }, 'Платежи');

    const rows = [];
    let lastDay = null;
    for (const ev of events.slice(0, 600)) {
        const d = new Date(ev.t || 0);
        const day = ymdLocal(d);
        if (day !== lastDay) {
            lastDay = day;
            rows.push(h('div', { style: { padding: '12px 0 4px', fontSize: '12.5px', fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ink-500)' } },
                fmtDate(d)));
        }
        if (ev.kind === 'payment' || ev.kind === 'refund') {
            const p = ev.p;
            const isRefund = ev.kind === 'refund';
            const inv = invInfo(p.invoice_id);
            const reason = isRefund && p.notes && p.notes.includes(' — ') ? p.notes.slice(p.notes.indexOf(' — ') + 3) : '';
            const sub = [
                tr(METHOD_RU[p.method] || p.method),
                inv ? trf('счёт {no}', { no: inv.invoice_number || '#' + inv.id }) : tr('счёт удалён из списка'),
                inv && inv.patient_name ? inv.patient_name : null,
                reason ? trf('причина: {reason}', { reason }) : null,
            ].filter(Boolean).join(' · ');
            rows.push(line(hhmm(d),
                isRefund ? 'Возврат оплаты' : 'Оплата',
                isRefund ? 'var(--crit-600, #dc2626)' : 'var(--ink-900)',
                sub,
                h('span', { class: 'num', style: { fontWeight: 700, color: isRefund ? 'var(--crit-600)' : 'var(--ok-700)' } },
                    (isRefund ? '−' : '+') + fmtPrice(Math.abs(p.amount))),
                h('span', { class: 'row', style: { gap: '6px' } },   // REFUND_ANY_V1 — «Платежи» счёта рядом с возвратом платежа
                    inv ? openBtn(p.invoice_id, inv.invoice_number) : null,   // ревью M-1 — счёт неизвестен: открывать нечего
                    isRefund ? null : refundBtnSmall(p))));
        } else if (ev.kind === 'invoice') {
            const inv = ev.inv;
            const cancelled = inv.status === 'void' || inv.status === 'refunded';
            const svc = inv.first_item
                ? inv.first_item + (inv.items_count > 1 ? ' ' + trf('+{n} ещё', { n: inv.items_count - 1 }) : '')
                : null;
            const debt = Math.max(Number(inv.total_amount || 0) - Number(inv.paid_amount || 0), 0);
            const sub = [
                inv.patient_name || '—',
                svc,
                inv.doctor_name ? trf('врач: {name}', { name: inv.doctor_name }) : null,
                cancelled ? tr('отменён') : (debt > 0 ? trf('долг {sum}', { sum: fmtPrice(debt) }) : tr('оплачен полностью')),
                // DISCOUNT_V2 · CASHIER_DISCOUNT_V1 — скидка и её причина (группа, промокод, касса).
                Number(inv.discount_amount) > 0 ? trf('скидка {sum}', { sum: fmtPrice(inv.discount_amount) }) + (inv.discount_note ? ' (' + discountNoteText(inv.discount_note) + ')' : '') : null,
                // DISCOUNT_V2 (3.22.0) — скидка 100 %: счёт на 0 со скидкой виден в истории с пометкой.
                isFullDiscount(inv) ? tr('скидка 100%') : null,
            ].filter(Boolean).join(' · ');
            rows.push(line(hhmm(d),
                trf('Счёт {no} выставлен', { no: inv.invoice_number || '#' + inv.id }),
                cancelled ? 'var(--ink-400)' : 'var(--ink-900)',
                sub,
                h('span', { class: 'num', style: { fontWeight: 600, color: cancelled ? 'var(--ink-400)' : 'var(--ink-900)', textDecoration: cancelled ? 'line-through' : 'none' } },
                    fmtPrice(inv.total_amount)),
                openBtn(inv.id, inv.invoice_number)));   // REFUND_ANY_V1
        } else {
            const m = ev.m;
            rows.push(line(hhmm(d),
                m.kind === 'in' ? 'Внесение наличных' : 'Изъятие наличных',
                'var(--ink-900)',
                [m.article, m.note].filter(Boolean).join(' · ') || null,
                h('span', { class: 'num', style: { fontWeight: 700, color: m.kind === 'in' ? 'var(--ok-700)' : 'var(--crit-600)' } },
                    (m.kind === 'in' ? '+' : '−') + fmtPrice(m.amount))));
        }
    }

    modal('История операций', 'Clock',
        [rows.length
            ? h('div', { style: { maxHeight: '62vh', overflow: 'auto' } }, ...rows)
            : h('div', { class: 'empty' }, 'Операций пока нет.')],
        'Закрыть',
        async () => true, 760);
}

/** DISCOUNT_V2 (3.22.0) — счёт на 0, у которого сумма съедена скидкой (а не бесплатная услуга). */
export function isFullDiscount(inv) {
    return !!inv && Number(inv.total_amount) === 0 && Number(inv.subtotal) > 0 && Number(inv.discount_amount) > 0;
}

async function printShiftReport(withPayments) {
    const r = await loadShiftReport();
    if (r) printReportDoc(r, withPayments);
}

/* i18n-exempt-start: печатная форма X-отчёта / внутреннего отчёта смены — печатный документ, намеренно русский */
/* type-scale-exempt-start: печатный документ — семейство Onest, размеры остаются его выверенными метриками (дизайн-док 2026-08-31) */
function printReportDoc(r, withPayments) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const row = (l, v, strong) => `<tr><td style="padding:4px 0;color:#555">${esc(l)}</td><td style="padding:4px 0;text-align:right;font-weight:${strong ? 800 : 600}">${esc(v)}</td></tr>`;
    // i18n-exempt: печатная форма X-отчёта/внутреннего отчёта — печатные документы намеренно русские
    let body = `
      <h2 style="margin:0 0 2px">${withPayments ? 'Внутренний отчёт' : 'X-отчёт'} · ${esc(shiftNo(r.shift))}</h2>
      <div style="color:#777;font-size:12px;margin-bottom:14px">${esc(r.cashier_name || '')} · открыта ${esc(fmtRuShort(r.shift.opened_at))} · сформирован ${esc(fmtRuShort(new Date().toISOString()))}</div>
      <table style="width:100%;border-collapse:collapse;font-size:13.5px;max-width:420px">
        ${row('Старт смены', fmtPrice(r.shift.opening_float))}
        ${row('Наличные', fmtPrice(r.totals.cash))}
        ${row('Карта', fmtPrice(r.totals.card))}
        ${row('Перевод', fmtPrice(r.totals.transfer))}
        ${row('Эквайринг', fmtPrice(r.totals.acquiring))}
        ${row(`Всего оплат (${r.totals.count} платеж.)`, fmtPrice(r.totals.total))}
        ${r.full_discount && r.full_discount.n > 0 ? row(`Счета со скидкой 100 % (${r.full_discount.n}) — сумма скидки, не деньги`, fmtPrice(r.full_discount.discount)) : ''}
        ${row('Внесения', fmtPrice(r.cash_in))}
        ${row('Изъятия', fmtPrice(r.cash_out))}
        ${row('Остаток наличных', fmtPrice(r.expected_drawer), true)}
      </table>`;
    if (withPayments) {
        // i18n-exempt: печатная форма — строки платежей
        const pRows = r.payments.map((p) =>
            `<tr><td style="padding:3px 6px 3px 0;color:#555">${esc(fmtRuShort(p.paid_at))}</td><td style="padding:3px 6px">${esc(p.patient || '')}</td><td style="padding:3px 6px;color:#777">${esc(p.invoice || '')}</td><td style="padding:3px 6px">${esc(METHOD_RU[p.method] || p.method)}</td><td style="padding:3px 0;text-align:right;font-weight:600">${fmtPrice(p.amount)}</td></tr>`).join('');
        // i18n-exempt: печатная форма — движения наличных
        const mRows = r.movements.map((m) =>
            `<tr><td style="padding:3px 6px 3px 0;color:#555">${esc(fmtRuShort(m.created_at))}</td><td style="padding:3px 6px" colspan="2">${m.kind === 'in' ? 'Внесение' : 'Изъятие'}${m.article ? ' · ' + esc(m.article) : ''}</td><td></td><td style="padding:3px 0;text-align:right;font-weight:600">${m.kind === 'in' ? '+' : '−'}${fmtPrice(m.amount)}</td></tr>`).join('');
        // i18n-exempt: печатная форма — заголовки таблиц
        body += `
          <h3 style="margin:18px 0 6px;font-size:14px">Платежи</h3>
          <table style="width:100%;border-collapse:collapse;font-size:12.5px">${pRows || '<tr><td style="color:#999">Нет платежей.</td></tr>'}</table>
          ${mRows ? `<h3 style="margin:18px 0 6px;font-size:14px">Движения наличных</h3><table style="width:100%;border-collapse:collapse;font-size:12.5px">${mRows}</table>` : ''}`;
    }
    const w = window.open('', '_blank');
    if (!w) { toast('Разрешите всплывающие окна для печати.', 'fail'); return; }
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(shiftNo(r.shift))}</title><style>${PRINT_FONT_FACE_CSS}</style></head>
      <body style="font-family:'Onest',-apple-system,'Segoe UI',Roboto,sans-serif;padding:28px">${body}
      <script>window.onload = () => (document.fonts&&document.fonts.ready?document.fonts.ready:Promise.resolve()).then(() => window.print());</script></body></html>`);
    w.document.close();
}
/* type-scale-exempt-end */
/* i18n-exempt-end */

// ---- Close shift ---------------------------------------------------------------
function closeShiftModal(root, shift, expectedDrawer, onDone = null) {
    // V3120_FIX — виртуальную смену (id: null) закрывать нечего: её ещё нет в
    // базе. Кнопки «Закрыть смену» в шапке нет (SHIFT_AUTO_V2), но окно не
    // должно отправить close_cash_shift с shift_id: null, откуда бы его ни открыли.
    if (!shift || shift.id == null || shift.virtual) { toast('Смена ещё не открыта — закрывать нечего.', 'info'); return; }
    const countedInp = moneyfy(h('input', { type: 'number', min: '0', step: '1', value: '' }));
    const notesInp = h('input', { type: 'text', placeholder: 'Комментарий (необязательно)' });
    const diffEl = h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '6px' } });
    const renderDiff = () => {
        clear(diffEl);
        const c = moneyVal(countedInp);
        if (!Number.isFinite(c) || countedInp.value === '') {
            diffEl.appendChild(h('span', null, 'Ожидается в кассе: ', h('strong', null, fmtPrice(expectedDrawer)), ' сум'));
            return;
        }
        const os = Math.round((c - expectedDrawer) * 100) / 100;
        diffEl.appendChild(h('span', null, 'Ожидается ', h('strong', null, fmtPrice(expectedDrawer)), ' · ',
            os === 0 ? h('span', { style: { color: 'var(--ok-700)', fontWeight: 600 } }, 'сходится')
                     : h('span', { style: { color: os > 0 ? 'var(--primary-700)' : 'var(--crit-600)', fontWeight: 600 } }, (os > 0 ? 'излишек +' : 'недостача ') + fmtPrice(os))));
    };
    countedInp.addEventListener('input', renderDiff);
    renderDiff();

    modal(trf('Закрыть смену · {no}', { no: shiftNo(shift) }), 'Wallet',
        [field('Пересчитанные наличные в кассе', countedInp, { required: true }), diffEl, field('Примечание', notesInp)],
        'Закрыть смену',
        async () => {
            const c = moneyVal(countedInp);
            if (!Number.isFinite(c) || c < 0) { toast('Укажите пересчитанную сумму.', 'fail'); return false; }
            const { data, error } = await supabase.rpc('close_cash_shift', { shift_id: shift.id, counted_amount: c, notes: notesInp.value || '' });
            if (error) { toast((error.message) || 'Не удалось закрыть смену.', 'fail'); return false; }
            const os = data && data.shift ? data.shift.over_short : 0;
            toast(os === 0 ? 'Смена закрыта — касса сходится' : (os > 0 ? trf('Смена закрыта — излишек +{sum}', { sum: fmtPrice(os) }) : trf('Смена закрыта — недостача {sum}', { sum: fmtPrice(os) })), os === 0 ? 'ok' : 'info');
            if (onDone) await onDone(); else await paint(root);   // CASHIER_HEAD_V1 — экран старшего кассира перерисовывает себя сам
            return true;
        });
}

// =============================================================================
// «Приём оплат» — invoice list with chips, search, pay / cancel, Excel.
// =============================================================================
async function paymentsCard(root, summary, { quiet = false, seq = null } = {}) {   // LIVE_REFRESH_V1 — quiet: тихое перечитывание (null — счета не прочитались); seq — ревью M1
    const chipsEl = h('div');
    const searchEl = h('div');
    const tableEl = h('div');

    const headBtn = (label, icon, onclick, primary) => h('button', {
        class: primary ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm',
        type: 'button', onclick,
    }, Icon(icon, { size: 13 }), ' ' + label);

    const card = h('div', { class: 'card' },
        h('div', { class: 'card-header' },
            h('h3', null, summary.branch_name ? trf('Приём оплат — счета филиала {name}', { name: summary.branch_name }) : 'Приём оплат — счета клиники'),
            h('div', { class: 'row', style: { gap: '8px' } },
                headBtn('Обновить', 'Refresh', () => paint(root)),
                headBtn('История', 'Clock', () => historyModal(root)),
                headBtn('Excel', 'Download', () => exportInvoicesXlsx()),
            ),
        ),
        h('div', { style: { padding: '14px 16px' } }, chipsEl, searchEl, tableEl),
    );

    const loaded = await loadInvoices({ quiet, seq });
    if (seq != null && seq !== paintSeq) return null;   // ревью M1 — сборка новее уже идёт
    if (quiet && !loaded) return null;   // LIVE_REFRESH_V1 — на экране остаётся прежний список
    // Ревью M4 — первая сборка тихой карточки идёт в стороне: её поле поиска не берёт
    // фокус и не становится «живым» (_searchInput), пока карточку не подменят (swapQuiet).
    let building = quiet;
    function repaintTable() {
        paintChips(chipsEl, repaintTable);
        paintSearch(searchEl, repaintTable, repaintResults, { quiet: building });
        paintTable(tableEl, root, repaintResults);   // REFUND_ANY_V1 — «Показать ещё» перерисовывает список
    }
    // REFUND_ANY_V1 (ревью кода B1, I-3) — ответ поиска сервера («Ждут счёта»,
    // «Счета за все дни», «Показать ещё») перерисовывает только список и
    // «Показано … из …». Поле поиска он не трогает: человек печатает дальше,
    // пока сервер думает, и пересобранное поле съедало бы эти буквы.
    function repaintResults() {
        paintSearchCount(searchEl);
        paintTable(tableEl, root, repaintResults);
    }
    repaintTable();
    building = false;
    card.__searchUi = searchEl.__cashierSearch || null;   // ревью M4 — swapQuiet делает его живым
    card.__builtWith = { search: state.search, filter: state.filter };   // ревью M4 — с чем собрана
    return card;
}

// LIVE_REFRESH_V1 — quiet: тихое перечитывание (live.js). Прежние строки стоят на
// экране до ответа, сбой — без уведомления и без пустого списка (false), найденное
// поиском по всем дням и «Ждут счёта» не сбрасывается в «Ищем…», а переспрашивается
// в фоне (stale) и заменяется, когда ответ придёт.
async function loadInvoices({ quiet = false, seq = null } = {}) {
    // Ревью M1 — сборка устарела (началась новее): прочитанное в state не пишется.
    const current = () => seq == null || seq === paintSeq;
    if (!quiet) {
        state.rows = [];
        state.counts = null;
        // REFUND_ANY_V1 — касса перечитана (после возврата, «Обновить»): найденное
        // по всем дням устарело — следующая перерисовка спросит его заново.
        _foundSeq++;
        state.found = { result: null, pendingQ: null };
    } else {
        state.found.stale = true;   // LIVE_REFRESH_V1
    }
    const { data, error } = await supabase.rpc('cashier_invoices', {});
    if (!current()) return false;
    if (error) {
        if (!quiet) toast(trf('Не удалось загрузить счета: {msg}', { msg: error.message || error }), 'fail');
        return false;
    }
    state.rows = (data && data.rows) || [];
    state.counts = (data && data.counts) || null;
    // DEPOSIT_V1 — отдельный запрос: депозиты не счета, в cashier_invoices их
    // нет. Сбой списка депозитов не должен прятать счета — чип просто покажет 0.
    try {
        // DEPOSIT_REVENUE_V1 — тянем все: принятые тоже должны быть видны, иначе
        // деньги, которые кассир только что взял, исчезают с экрана.
        const dep = await supabase.rpc('list_deposits', { status: 'all' });
        if (!current()) return false;
        state.deposits = (dep && dep.data && dep.data.rows) || [];
    } catch (e) { if (!quiet) state.deposits = []; }   // LIVE_REFRESH_V1 — тихо: прежние
    // CARD_SALE_V1 — карты тоже отдельным запросом: сбой списка карт не прячет счета.
    try {
        const cr = await supabase.rpc('list_card_sales', {});
        if (!current()) return false;
        state.cards = (cr && cr.data && cr.data.rows) || [];
    } catch (e) { if (!quiet) state.cards = []; }   // LIVE_REFRESH_V1 — тихо: прежние
    await loadRefunds({ quiet, current });   // CASHIER_PAID_SWAP_V1 — сбой не прячет счета, плашка покажет 0
    await loadUnbilled({ quiet, current });   // REFERRAL_BILL_V1 — то же правило: сбой не прячет счета
    if (!current()) return false;
    await loadPayerBillsChip(state.payerBills, { quiet, current });   // PAYER_BILLS_V1 — то же правило
    return current();
}

// REFERRAL_BILL_V1 — «Ждут счёта»: визиты, у которых амбулаторные услуги
// записаны, а счёта нет (cashier_unbilled, rpc/cashier.js). «Приём оплат»
// строится из одних счетов, и такого пациента касса раньше не видела вовсе.
async function loadUnbilled({ quiet = false, current = null } = {}) {   // LIVE_REFRESH_V1 — quiet: см. loadInvoices; current — ревью M1 (3.22.0)
    // REFBILL_REVIEW_V1 (ревью M1) — перечитали кассу (после счёта, «Обновить»):
    // прежний ответ поиска устарел — следующая перерисовка спросит его заново.
    if (!quiet) {
        _unbilledSeq++;
        state.unbilled.found = null;
        state.unbilled.pendingQ = null;
    } else {
        state.unbilled.stale = true;   // LIVE_REFRESH_V1 — найденное на экране, переспрашивается в фоне
    }
    try {
        const { data, error } = await supabase.rpc('cashier_unbilled', {});
        if (typeof current === 'function' && !current()) return;   // ревью M1 (3.22.0) — сборка устарела
        if (error) throw error;
        state.unbilled.rows = (data && data.rows) || [];
        state.unbilled.totals = (data && data.totals) || null;
    } catch (e) {
        if (quiet) return;   // LIVE_REFRESH_V1 — тихо: прежние
        state.unbilled.rows = [];
        state.unbilled.totals = null;
    }
}

// REFBILL_REVIEW_V1 (ревью M1) — ПОИСК «ЖДУТ СЧЁТА» — НА СЕРВЕРЕ. Список по
// умолчанию — сегодня и 30 дней назад, не больше 300 визитов; поиск в
// браузере по этим 300 не находил пациента с направлением, стоило колл-центру
// записать побольше (проба ревьюера). Строка поиска уходит серверу
// (cashier_unbilled { q }: ФИО, телефон, номер карты; 30 дней назад и все
// будущие дни), экран рисует его ответ. Спрашивается один раз на строку
// (набор уже отложен на 200 мс полем поиска); устаревший ответ отбрасывается.
let _unbilledSeq = 0;
function ensureUnbilledSearch(onChange) {
    const u = state.unbilled;
    const q = state.search.trim();
    if (!q || (u.found && u.found.q === q && !u.stale) || u.pendingQ === q) return;   // LIVE_REFRESH_V1 — stale: переспросить
    u.pendingQ = q;
    const seq = ++_unbilledSeq;
    Promise.resolve(supabase.rpc('cashier_unbilled', { q })).then((res) => {
        if (seq !== _unbilledSeq) return;
        const { data, error } = res || {};
        u.stale = false;   // LIVE_REFRESH_V1
        u.found = error ? { q, rows: [], totals: null, error: error.message || String(error) }
            : { q, rows: (data && data.rows) || [], totals: (data && data.totals) || null };
    }, (e) => {
        if (seq !== _unbilledSeq) return;
        u.found = { q, rows: [], totals: null, error: (e && e.message) || String(e) };
    }).then(() => {
        if (seq !== _unbilledSeq) return;
        u.pendingQ = null;
        if (typeof onChange === 'function') onChange();
    });
}

// Что показывает «Ждут счёта» сейчас: ответ поиска сервера или окно по умолчанию.
// searching — ответа на эту строку ещё нет.
function unbilledView() {
    const u = state.unbilled;
    const q = state.search.trim();
    if (!q) return { q: '', rows: u.rows || [], total: (u.totals && u.totals.n) || (u.rows || []).length, searching: false, error: null };
    if (!u.found || u.found.q !== q) return { q, rows: [], total: 0, searching: true, error: null };
    return { q, rows: u.found.rows, total: (u.found.totals && u.found.totals.n) || u.found.rows.length, searching: false, error: u.found.error || null };
}

// REFUND_ANY_V1 (2026-10-29) — ПОИСК СЧЁТА ЗА ЛЮБОЙ ДЕНЬ. Список «Приёма оплат»
// держит оплаченные и отменённые счета только за сегодня (cashier_invoices), и
// вчерашний счёт касса не находила вовсе — вернуть по нему услугу было неоткуда.
// Строка поиска (от двух знаков) уходит серверу — cashier_invoice_search:
// номер счёта, ФИО, телефон, номер карты; все дни; своё здание. Найденное
// рисуется блоком «Счета за все дни» под списком (paintFound), «Платежи»
// открывает полное окно счёта. Спрашивается один раз на строку; устаревший
// ответ отбрасывается — как у «Ждут счёта» (ensureUnbilledSearch).
let _foundSeq = 0;
const FOUND_MIN = 2;
const FOUND_OFF = ['unbilled', 'payers', 'deposits', 'cards', 'refunds'];   // payers — PAYER_BILLS_V1: свой поиск за все дни
function foundWanted() {
    return state.search.trim().length >= FOUND_MIN && !FOUND_OFF.includes(state.filter);
}
function ensureInvoiceSearch(onChange) {
    if (!foundWanted()) return;
    const q = state.search.trim();
    const f = state.found;
    // LIVE_REFRESH_V1 — после тихого перечитывания (stale) ответ переспрашивается в фоне.
    // Ревью L3 (3.22.0) — раскрытый «Показать ещё» тоже: свежая первая страница, а
    // догруженное ниже остаётся (список не сворачивается к первой странице).
    const fresh = f.result && f.result.q === q && !f.stale;
    if (fresh || f.pendingQ === q) return;
    const keep = f.result && f.result.q === q && f.result.extended ? f.result : null;   // ревью L3
    f.pendingQ = q;
    const seq = ++_foundSeq;
    Promise.resolve(supabase.rpc('cashier_invoice_search', { q })).then((res) => {
        if (seq !== _foundSeq) return;
        const { data, error } = res || {};
        f.stale = false;   // LIVE_REFRESH_V1
        if (keep) {   // ревью L3 — первая страница свежая, раскрытое ниже — прежнее
            if (error) { f.result = keep; return; }
            const first = (data && data.rows) || [];
            const ids = new Set(first.map((x) => x.id));
            const rest = keep.rows.slice(first.length).filter((x) => !ids.has(x.id));
            f.result = { q, rows: first.concat(rest), has_more: keep.has_more, error: null, extended: true };
            return;
        }
        f.result = error ? { q, rows: [], has_more: false, error: error.message || String(error) }
            : { q, rows: (data && data.rows) || [], has_more: !!(data && data.has_more), error: null };
    }, (e) => {
        if (seq !== _foundSeq) return;
        f.stale = false;
        f.result = keep || { q, rows: [], has_more: false, error: (e && e.message) || String(e) };   // ревью L3 — сбой: раскрытое как было
    }).then(() => {
        if (seq !== _foundSeq) return;
        f.pendingQ = null;
        if (typeof onChange === 'function') onChange();
    });
}
// «Показать ещё» — следующая страница того же поиска (offset — сколько уже есть).
async function moreFound(onChange) {
    const f = state.found;
    const r = f.result;
    if (!r || !r.has_more || f.pendingQ) return;
    const seq = _foundSeq;
    f.pendingQ = r.q;
    try {
        const { data, error } = await supabase.rpc('cashier_invoice_search', { q: r.q, offset: r.rows.length });
        if (error) throw error;
        if (seq === _foundSeq) {
            // Ревью M-5 — между страницами касса могла принять новый счёт этого
            // пациента: сдвиг offset повторил бы уже показанный — без повторов.
            const have = new Set(r.rows.map((x) => x.id));
            r.rows = r.rows.concat(((data && data.rows) || []).filter((x) => !have.has(x.id)));
            r.has_more = !!(data && data.has_more);
            r.extended = true;   // LIVE_REFRESH_V1 — раскрытое тихое перечитывание не сворачивает
        }
    } catch (e) {
        if (seq === _foundSeq) toast(trf('Не удалось загрузить: {msg}', { msg: (e && e.message) || e }), 'fail');
    }
    if (seq !== _foundSeq) return;
    f.pendingQ = null;
    if (typeof onChange === 'function') onChange();
}

// CASHIER_PAID_SWAP_V1 — «Возвраты и отмены» за период (по умолчанию сегодня).
async function loadRefunds({ quiet = false, current = null } = {}) {   // LIVE_REFRESH_V1 — quiet: сбой оставляет прежние; current — ревью M1 (3.22.0)
    if (!state.refunds.from) { state.refunds.from = localYmd(); state.refunds.to = state.refunds.from; }
    try {
        const { data, error } = await supabase.rpc('cashier_refunds', { from: state.refunds.from, to: state.refunds.to });
        if (typeof current === 'function' && !current()) return;   // ревью M1 (3.22.0) — сборка устарела
        if (error) throw error;
        state.refunds.rows = (data && data.rows) || [];
        state.refunds.totals = (data && data.totals) || null;
    } catch (e) {
        if (quiet) return;   // LIVE_REFRESH_V1
        state.refunds.rows = [];
        state.refunds.totals = null;
    }
}

// CASHIER_ROW_FIT_V1 — invoice statuses in this screen's own language.
//
// The row tag used ui.js's shared StatusTag, whose STATUS_MAP is an English
// table shared with the clinical screens ('Unpaid', 'Cancelled'). So the filter
// tile said «НЕ ОПЛАЧЕН» while the row beside it said «Unpaid» — the same fact
// in two languages, a metre apart. Mapping locally keeps the fix off every
// other screen that leans on the shared map.
const INV_STATUS_RU = {
    unpaid:   { text: 'Не оплачен', kind: 'warn' },
    debt:     { text: 'Долг',       kind: 'warn' },
    partial:  { text: 'Частично',   kind: 'info' },
    paid:     { text: 'Оплачен',    kind: 'ok'   },
    void:     { text: 'Отменён',    kind: 'crit' },
    refunded: { text: 'Возврат',    kind: 'crit' },
};
function invStatusTag(status) {
    const m = INV_STATUS_RU[status];
    return m ? Tag(m.text, { kind: m.kind, dot: true }) : StatusTag(status);
}

const CHIPS = [
    { key: 'unpaid',    label: 'НЕ ОПЛАЧЕН', icon: 'Warning',  color: 'var(--crit-600, #dc2626)' },
    // REFERRAL_BILL_V1 — услуги записаны, счёта нет: касса выставит его здесь же.
    { key: 'unbilled',  label: 'ЖДУТ СЧЁТА', icon: 'Clock',    color: '#b45309' },
    // PAYER_BILLS_V1 — счета страховым и компаниям: пациент по ним не платит, деньги приходят
    // перечислением. Плашка есть, только если в клинике есть хоть один такой счёт.
    { key: 'payers',    label: 'СТРАХОВЫЕ', title: 'Страховые и компании', icon: 'Shield', color: '#b45309', shown: () => state.payerBills.any || state.filter === 'payers' },
    { key: 'debt',      label: 'ДОЛГ',       icon: 'Receipt',  color: '#b45309' },
    { key: 'partial',   label: 'ЧАСТИЧНО',   icon: 'Activity', color: '#b45309' },
    { key: 'paid',      label: 'ОПЛАЧЕН',    icon: 'Check',    color: 'var(--ok-600, #16a34a)' },
    { key: 'cancelled', label: 'ОТМЕНЁН',    icon: 'X',        color: 'var(--crit-600, #dc2626)' },
    // CASHIER_PAID_SWAP_V1 — счета с возвратом (любым) и отменённые за период:
    // иначе частичный возврат по оплаченному счёту и вчерашняя отмена из кассы пропадали.
    { key: 'refunds',   label: 'ВОЗВРАТЫ И ОТМЕНЫ', icon: 'Repeat', color: 'var(--crit-600, #dc2626)' },
    { key: 'all',       label: 'ВСЕ СЧЕТА',  icon: 'Doc',      color: 'var(--ink-700)' },
    // DEPOSIT_V1 — предоплаты стоят рядом со счетами: касса принимает и то и
    // другое, и разводить их по разным экранам значит прятать половину работы.
    { key: 'deposits',  label: 'ДЕПОЗИТЫ',   icon: 'Wallet',   color: 'var(--primary-700, #355c7d)' },
    // CARD_SALE_V1 — продажа подарочных карт и сертификатов: касса продаёт их
    // за деньги (приход дня) и возвращает неизрасходованный остаток.
    { key: 'cards',     label: 'КАРТЫ',      icon: 'Coins',    color: 'var(--primary-700, #355c7d)' },
];

function paintChips(el, onChange) {
    clear(el);
    const c = state.counts || {};
    // CASHIER_KPI_STRIP_V1 — фильтр счетов — сегментный переключатель: светлая
    // дорожка, выбранный статус — приподнятый белый сегмент. Цвет статуса —
    // точка у подписи; число окрашено только у ненулевых тревожных статусов.
    el.appendChild(h('div', { class: 'cash-seg', role: 'tablist' },
        ...CHIPS.filter((chip) => !chip.shown || chip.shown()).map((chip) => {
            const pendingDeps = (state.deposits || []).filter((d) => d.status === 'pending');
            const liveCards = (state.cards || []).filter((x) => x.active && Number(x.remaining) > 0);
            const agg = chip.key === 'deposits'
                ? { n: pendingDeps.length, sum: pendingDeps.reduce((n, d) => n + Number(d.amount || 0), 0) }
                : chip.key === 'cards'
                    ? { n: liveCards.length, sum: liveCards.reduce((n, x) => n + Number(x.remaining || 0), 0) }
                    : chip.key === 'refunds'   // CASHIER_PAID_SWAP_V1 — за выбранный период; сумма — возвращённое
                        ? { n: (state.refunds.totals && state.refunds.totals.n) || 0, sum: (state.refunds.totals && state.refunds.totals.refunded) || 0 }
                        : chip.key === 'unbilled'   // REFERRAL_BILL_V1 — все ждущие (список — первые 300); сумма — до скидок
                            ? { n: (state.unbilled.totals && state.unbilled.totals.n) || 0, sum: (state.unbilled.totals && state.unbilled.totals.sum) || 0 }
                            : chip.key === 'payers' ? state.payerBills.open   // PAYER_BILLS_V1 — ждут оплаты
                            : (c[chip.key] || { n: 0, sum: 0 });
            const active = state.filter === chip.key;
            const alert = agg.n > 0 && ['unpaid', 'unbilled', 'payers', 'debt', 'partial', 'refunds'].includes(chip.key);
            return h('button', {
                type: 'button', title: chip.title || chip.label, role: 'tab',
                class: 'cash-seg-btn' + (active ? ' is-on' : ''),
                'aria-selected': active ? 'true' : 'false',
                onclick: () => { state.filter = chip.key; onChange(); },
            },
                h('div', { class: 'cash-seg-l' }, h('span', { class: 'cash-seg-dot', style: { background: chip.color } }), chip.label),
                h('div', { class: 'cash-seg-v' },
                    h('span', { class: 'cash-seg-n', style: alert ? { color: chip.color } : null }, String(agg.n)),
                    h('span', { class: 'cash-seg-sum' }, trf('{sum} сум', { sum: fmtPrice(agg.sum) })),   // V3120_FIX — было «UZS»
                ),
            );
        }),
    ));
}

// DEPOSIT_V1 — список предоплат, ждущих приёма, и кнопка «Принять».
//
// Принимает ТОЛЬКО касса и только через accept_deposit: там же, в одной
// транзакции, наличные попадают в ящик смены. Прямая правка строки из браузера
// оставила бы ящик несведённым на закрытии.
function paintDeposits(el, root) {
    const all = state.deposits || [];
    if (!all.length) {
        el.appendChild(h('div', { class: 'empty' }, 'Депозитов пока нет.'));
        return;
    }
    // DEPOSIT_REVENUE_V1 — сначала те, кто ждёт денег (это работа кассира),
    // следом принятые и возвращённые: касса должна видеть, что она сегодня взяла,
    // и уметь вернуть. Раньше список показывал только pending, и принятый депозит
    // пропадал с экрана в тот момент, когда за него взяли деньги.
    const order = { pending: 0, received: 1, refunded: 2, cancelled: 3 };
    const rows = all.slice().sort((a, b) =>
        (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.id - a.id);
    const tbody = h('tbody');
    for (const d of rows) {
        // DEPOSIT_METHOD_BY_CASHIER_V1 — способ выбирает ТОТ, КТО БЕРЁТ ДЕНЬГИ.
        // Раньше здесь стоял confirm(), и «Принять» молча записывало наличные:
        // при оплате картой ящик расходился с тем, что кассир действительно взял,
        // а разница всплывала только на закрытии смены.
        //
        // DEPOSIT_ACCEPT_MODAL_V1 — выбор переехал из строки таблицы в ОКНО, как
        // у оплаты счёта. Это то же самое действие: видно, от кого и сколько,
        // отмечаешь способ, подтверждаешь. Список прямо в строке этого не
        // показывал и менялся молча — щелчок мимо, и депозит принят не тем
        // способом, без единого подтверждения.
        const acceptBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Принять');
        acceptBtn.addEventListener('click', () => openAcceptDepositModal(d, root));

        const cancelBtn = h('button', { class: 'btn btn-sm', type: 'button', style: { color: 'var(--crit-600)' } }, 'Отменить');
        cancelBtn.addEventListener('click', async () => {
            if (!confirm(trf('Отменить депозит {no}? Деньги по нему не приняты.', { no: d.deposit_number || '' }))) return;
            cancelBtn.disabled = true;
            const { error } = await supabase.rpc('cancel_deposit', { deposit_id: d.id });
            if (error) { toast(trf('Не удалось отменить: {msg}', { msg: error.message || error }), 'fail'); cancelBtn.disabled = false; return; }
            toast('Депозит отменён.', 'info');
            paint(root);
        });
        // DEPOSIT_REFUND_V1 — принятый депозит возвращается тем же способом,
        // каким его взяли: отрицательный платёж по счёту депозита (сервер), а на
        // экране — одна кнопка рядом со статусом «Оплачен».
        // V3120_FIX — частичный возврат не запирает остаток: сервер держит
        // депозит «принятым», пока возвращено меньше суммы, и отдаёт refundable —
        // сколько ещё можно вернуть деньгами. Окно по умолчанию предлагает именно
        // это, а не всю сумму депозита (которую сервер всё равно не отдал бы).
        const refundedSoFar = Math.max(0, Number(d.refund_amount) || 0);
        const refundable = d.refundable != null
            ? Math.max(0, Number(d.refundable) || 0)
            : ((d.status === 'received' || d.status === 'refunded') ? Math.max(0, Number(d.amount || 0) - refundedSoFar) : 0);
        const partial = refundedSoFar > 0 && refundedSoFar < Number(d.amount || 0);
        const refundBtn = h('button', { class: 'btn btn-sm', type: 'button', style: { color: 'var(--crit-600)' } }, 'Возврат');
        const refundIdem = idemKeeper();   // V3120_FIX + V3120_FINAL (I1)
        refundBtn.addEventListener('click', async () => {
            const max = refundable;
            const raw = prompt(trf('Вернуть по депозиту {no}', { no: d.deposit_number || '' }) + '\n'
                + trf('Можно вернуть: {sum} сум. Сколько вернуть?', { sum: fmtPrice(max) }), String(max));
            if (raw === null) return;
            const amount = Math.round(Number(String(raw).replace(/\D+/g, '')) || 0);
            if (!(amount > 0)) { toast('Введите сумму возврата.', 'fail'); return; }
            refundBtn.disabled = true;
            const { error } = await supabase.rpc('refund_deposit', { deposit_id: d.id, amount, idempotency_key: refundIdem.key });
            if (error) { toast(error.message || 'Не удалось вернуть.', 'fail'); refundBtn.disabled = false; return; }
            refundIdem.next();
            toast(trf('Возврат оформлен: {sum} сум', { sum: fmtPrice(amount) }), 'ok');
            paint(root);
        });

        const statusTag = partial ? h('div', null,
                Tag('Частично возвращён', { kind: 'warn', dot: true }),
                refundable > 0 ? h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '2px' } },
                    trf('вернуть ещё {sum} сум', { sum: fmtPrice(refundable) })) : null)
            : d.status === 'received' ? Tag('Оплачен', { kind: 'ok', dot: true })
            : d.status === 'refunded' ? Tag('Возвращён', { kind: 'crit', dot: true })
            : d.status === 'cancelled' ? Tag('Отменён', { kind: '', dot: true })
            : Tag('Ждёт оплаты', { kind: 'warn', dot: true });

        const actions = d.status === 'pending' ? [cancelBtn, acceptBtn]
            : ((d.status === 'received' || d.status === 'refunded') && refundable > 0) ? [refundBtn]
            : [];

        tbody.appendChild(h('tr', null,
            h('td', { class: 'cell-strong' }, d.deposit_number || ('#' + d.id)),
            h('td', null, d.patient_name || '—'),
            h('td', { class: 'muted' }, d.patient_mrn || '—'),
            h('td', { class: 'num', style: { fontWeight: 700 } }, fmtPrice(d.amount), ' сум'),
            // Колонка «Способ» у ждущего депозита теперь не мёртвое «—», а сам
            // выбор: кассир отмечает, чем заплатили, в той же строке.
            // У ждущего депозита способа ещё НЕТ — его называет кассир в окне
            // приёма. Пишем это словами, а не «—»: прочерк читается как «данных
            // нет», а их и не должно быть, пока деньги не взяли.
            h('td', { class: 'muted' }, METHOD_RU[d.method] || (d.status === 'pending' ? 'выберет касса' : '—')),
            h('td', { class: 'muted' }, d.created_by_name || '—'),
            h('td', { class: 'muted' }, fmtDateTime(d.created_at)),
            h('td', null, statusTag),
            h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
                h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } }, ...actions)),
        ));
    }
    el.appendChild(h('div', { style: { overflowX: 'auto' } },
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, '№ депозита'), h('th', null, 'Пациент'), h('th', null, 'MRN'),
                h('th', { style: { textAlign: 'right' } }, 'Сумма'), h('th', null, 'Способ'),
                h('th', null, 'Кто завёл'), h('th', null, 'Создан'), h('th', null, 'Статус'), h('th', null, ''),
            )),
            tbody)));
}

// CARD_SALE_V1 (владелец, 2026-09-27, B2) — вкладка «Карты»: продажа подарочной
// карты / сертификата и возврат неизрасходованного остатка.
//
// Продажа — настоящая продажа: сервер (rpc/card-sales.js) одной транзакцией
// заводит счёт CARD-…, платёж в смену кассира и саму карту с остатком = номинал.
// Это приход дня; погашение картой потом приходом не считается. Карты,
// заведённые в настройках, помечены «без оплаты» — денег за них не брали, и
// возвращать через кассу нечего.
const CARD_KIND_RU = { gift_card: 'Подарочная карта', certificate: 'Сертификат' };
const CARD_SALE_METHODS = [['cash', 'Наличные'], ['card', 'Карта'], ['transfer', 'Перевод'], ['acquiring', 'Эквайринг']];

function paintCards(el, root) {
    const sellBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => openSellCardModal(root) },
        Icon('Plus', { size: 13 }), ' ', tr('Продать карту'));
    el.appendChild(h('div', { class: 'row', style: { alignItems: 'center', gap: '10px', marginBottom: '10px', flexWrap: 'wrap' } },
        h('span', { class: 'muted', style: { fontSize: '12.5px' } },
            'Продажа карты — приход дня. Оплата картой потом приходом не считается. Вернуть можно только неизрасходованный остаток.'),
        h('span', { class: 'grow' }), sellBtn));
    const all = state.cards || [];
    if (!all.length) {
        el.appendChild(h('div', { class: 'empty' }, 'Карт и сертификатов пока нет.'));
        return;
    }
    const tbody = h('tbody');
    for (const c of all) {
        const rest = Math.max(0, Number(c.remaining) || 0);
        const refunded = Number(c.refunded) || 0;
        const canRefund = !!c.sale_number && rest > 0 && refunded <= 0;
        const refundBtn = canRefund
            ? h('button', { class: 'btn btn-sm', type: 'button', style: { color: 'var(--crit-600)' }, onclick: () => openCardRefundModal(c, root) },
                'Вернуть остаток')
            : null;
        const statusTag = refunded > 0 ? Tag('Остаток возвращён', { kind: 'crit', dot: true })
            : rest <= 0 ? Tag('Потрачена', { kind: '', dot: true })
            : !c.active ? Tag('Выключена', { kind: 'warn', dot: true })
            : Tag('Действует', { kind: 'ok', dot: true });
        tbody.appendChild(h('tr', null,
            h('td', { class: 'cell-strong' }, c.sale_number || tr('без оплаты')),
            h('td', null, c.name || '—', h('div', { class: 'muted', style: { fontSize: '12.5px' } }, tr(CARD_KIND_RU[c.kind] || c.kind))),
            h('td', { class: 'num', style: { textAlign: 'right' } }, fmtPrice(c.amount)),
            h('td', { class: 'num', style: { textAlign: 'right', fontWeight: 700 } }, fmtPrice(rest)),
            h('td', null, c.buyer_name || '—'),
            h('td', { class: 'muted' }, c.sale_method ? tr(METHOD_RU[c.sale_method] || c.sale_method) : '—'),
            h('td', { class: 'muted' }, fmtDateTime(c.sold_at || c.created_at)),
            h('td', null, statusTag),
            h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, refundBtn),
        ));
    }
    el.appendChild(h('div', { style: { overflowX: 'auto' } },
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, '№ продажи'), h('th', null, 'Карта'),
                h('th', { style: { textAlign: 'right' } }, 'Номинал'), h('th', { style: { textAlign: 'right' } }, 'Остаток'),
                h('th', null, 'Покупатель'), h('th', null, 'Способ'), h('th', null, 'Продана'), h('th', null, 'Статус'), h('th', null, ''),
            )),
            tbody)));
}

// Сегментные кнопки выбора — как у окна приёма депозита.
function segmented(options, initial, onPick) {
    let value = initial;
    const row = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } });
    const paintBtn = (b, active) => {
        b.style.border = active ? '2px solid var(--primary-500)' : '1px solid var(--ink-200)';
        b.style.background = active ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)';
        b.style.color = active ? 'var(--primary-700)' : 'var(--ink-700)';
    };
    const btns = options.map(([v, l]) => {
        const b = h('button', {
            type: 'button', 'aria-pressed': String(v === value),
            style: { flex: '1 1 110px', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '9px 4px', borderRadius: '9px' },
            onclick: () => {
                value = v;
                btns.forEach(([bb, vv]) => { paintBtn(bb, vv === value); bb.setAttribute('aria-pressed', String(vv === value)); });
                onPick(v);
            },
        }, l);
        row.appendChild(b);
        return [b, v];
    });
    btns.forEach(([b, v]) => paintBtn(b, v === value));
    return row;
}

const CARD_KIND_PAIRS = [['gift_card', 'Подарочная карта'], ['certificate', 'Сертификат']];

function openSellCardModal(root) {
    let kind = 'gift_card';
    let method = 'cash';
    let buyer = null;
    const idem = idemKeeper();   // V3120_FIX + V3120_FINAL (I1)
    const amountInp = moneyfy(h('input', { type: 'number', min: '1', step: '1' }));
    const nameInp = h('input', { type: 'text', maxlength: '120', placeholder: tr('Например: «Подарок на 8 марта»') });
    const untilInp = h('input', { type: 'date' });

    // Покупатель — пациент клиники (счёт продажи без пациента не выставить);
    // сама карта — на предъявителя: платить ею может любой пациент.
    const searchInp = h('input', { type: 'text', placeholder: tr('Поиск покупателя: ФИО, карта, телефон…'), autocomplete: 'off' });
    const results = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px' } });
    const chosen = h('div', { style: { fontSize: '13.5px', marginTop: '6px' } });
    const paintChosen = () => {
        clear(chosen);
        if (buyer) chosen.appendChild(h('div', { style: { fontWeight: 700 } }, trf('Покупатель: {name}', { name: buyer.full_name || ('#' + buyer.id) })));
    };
    const pick = (p) => { buyer = p; clear(results); searchInp.value = ''; paintChosen(); };
    // Поле с «Поиск…» в подсказке h() сам ставит на дебаунс (SEARCH_DEBOUNCE_V1);
    // seq отбрасывает ответ на уже устаревший запрос.
    let seq = 0;
    searchInp.addEventListener('input', async () => {
        const my = ++seq;
        const tokens = searchTokens(searchInp.value);
        if (!tokens.length) { clear(results); return; }
        let q = supabase.from('patients').select('id, full_name, mrn, phone');
        for (const t of tokens) q = q.or(['full_name', 'mrn', 'phone'].map((col) => col + '.ilike.%' + t + '%').join(','));
        const { data } = await q.limit(8);
        if (my !== seq) return;
        clear(results);
        for (const p of data || []) {
            results.appendChild(h('button', {
                type: 'button', class: 'btn btn-outline btn-sm', style: { justifyContent: 'flex-start', textAlign: 'left' },
                onclick: () => pick(p),
            }, p.full_name || ('#' + p.id), h('span', { class: 'muted' }, ' · ' + [p.mrn, p.phone].filter(Boolean).join(' · '))));
        }
        if (!(data || []).length) results.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Никого не нашли.'));
    });
    const newPatientBtn = h('button', {
        type: 'button', class: 'btn btn-outline btn-sm',
        onclick: async () => {
            const { openQuickPatientModal } = await import('./quick-patient-modal.js');
            openQuickPatientModal({ onCreated: (p) => pick({ id: p.id, full_name: p.full_name || p.name || '' }) });
        },
    }, Icon('Plus', { size: 13 }), ' ', tr('Новый пациент'));

    modal(tr('Продать карту'), 'Coins', [
        field(tr('Вид'), segmented(CARD_KIND_PAIRS, kind, (v) => { kind = v; }), { required: true }),
        field(tr('Номинал, сум'), amountInp, { required: true }),
        field(tr('Покупатель'), h('div', null, h('div', { class: 'row', style: { gap: '6px' } }, searchInp, newPatientBtn), results, chosen), { required: true }),
        field(tr('Название (необязательно)'), nameInp),
        field(tr('Действует по (пусто — бессрочно)'), untilInp),
        field(tr('Чем платит покупатель'), segmented(CARD_SALE_METHODS, method, (v) => { method = v; }), { required: true }),
        h('div', { class: 'muted', style: { fontSize: '12.5px' } },
            'Продажа — приход дня; наличные попадут в ящик смены. Карта станет действующей сразу после оплаты.'),
    ], tr('Продать и принять оплату'), async () => {
        const amount = moneyVal(amountInp);
        if (!(amount > 0)) { toast('Укажите номинал карты.', 'fail'); return false; }
        if (!buyer) { toast('Выберите покупателя.', 'fail'); return false; }
        const args = { kind, amount, method, patient_id: buyer.id };
        if (nameInp.value.trim()) args.name = nameInp.value.trim();
        if (untilInp.value) args.valid_until = untilInp.value;
        args.idempotency_key = idem.key;   // V3120_FIX
        const { data, error } = await supabase.rpc('sell_card', args);
        if (error) { toast(trf('Карта не продана: {msg}', { msg: error.message || error }), 'fail'); return false; }
        idem.next();
        const no = (data && data.invoice && data.invoice.invoice_number) || '';
        toast(trf('Карта продана: {no} · {sum} сум', { no, sum: fmtPrice(amount) }), 'ok');
        // V3120_FIX (решение владельца) — квитанция покупателю: за карту взяли
        // деньги, а бумаги об этом не было вовсе.
        const u = (window.easymed && window.easymed.state && window.easymed.state.user) || {};
        printSlip(printableSheet, { kind: 'card', card: (data && data.card) || { kind, amount, sale_number: no }, buyer, method, cashier: u.full_name || u.username || '' });
        state.filter = 'cards';
        paint(root);
        return true;
    }, 520);
}

function openCardRefundModal(c, root) {
    const rest = Math.max(0, Number(c.remaining) || 0);
    const reasonInp = h('input', { type: 'text', maxlength: '300', placeholder: tr('Причина (необязательно)') });
    modal(trf('Возврат остатка · {no}', { no: c.sale_number || ('#' + c.id) }), 'Repeat', [
        h('div', { style: { fontSize: '13.5px', fontWeight: 700 } },
            trf('Вернуть покупателю {sum} сум — {method}', { sum: fmtPrice(rest), method: tr(METHOD_RU[c.sale_method] || c.sale_method || '') })),
        h('div', { class: 'muted', style: { fontSize: '12.5px' } },
            'Возвращается только неизрасходованный остаток, тем же способом, каким карту продали. Карта будет выключена — платить ею больше нельзя.'),
        field(tr('Причина'), reasonInp),
    ], tr('Вернуть остаток'), async () => {
        const args = { card_id: c.id };
        if (reasonInp.value.trim()) args.reason = reasonInp.value.trim();
        const { data, error } = await supabase.rpc('refund_card_sale', args);
        if (error) { toast(trf('Не удалось вернуть: {msg}', { msg: error.message || error }), 'fail'); return false; }
        toast(trf('Возвращено {sum} сум, карта выключена.', { sum: fmtPrice((data && data.refunded) || rest) }), 'ok');
        paint(root);
        return true;
    }, 460);
}

// ═══════════════════════════════════════════════════════════════════════════
// CASHIER_PAID_SWAP_V1 — «ВОЗВРАТЫ И ОТМЕНЫ».
// ═══════════════════════════════════════════════════════════════════════════
//
// Владелец: «Refunded bills in the cashier window disappear completely, so we
// need to see them somewhere so we can change the service». Счета, по которым
// за период был возврат (строкой, по платежу, заменой в оплаченном счёте), и
// отменённые — с тем, что вернули: сумма, способ, когда, кто, причина. Из
// строки: «Открыть визит», «Исправить услуги» (оплаченный счёт — замена с
// расчётом разницы) и «Выставить заново» (строки визита без счёта). Сервер:
// cashier_refunds (rpc/cashier.js), видит его вся касса.
// DISCOUNT_CHANGE_PAID_V1 — возврат разницы при «Изменить скидку» (пометка DISC#, cashier.js refundKind).
const REFUND_KIND_RU = { swap: 'Замена услуги', line: 'Возврат услуги', payment: 'Возврат оплаты', discount: 'Изменение скидки' };
const EVENT_RU = { void: 'Счёт отменён', refund_line: 'Возвращена услуга', line_swap_paid: 'Замена в оплаченном счёте', discount_change: 'Изменение скидки' };

// Опции окна «Исправить услуги»: доплата — окно оплаты кассы (чек «Доплата»),
// возврат разницы — квитанция.
// DISCOUNT_CHANGE_PAID_V1 — discountChange: «Изменить скидку» у итога окна (окно скидки живёт здесь,
// в кассе: cashier-line-fix.js его не импортирует, ему его передают).
function lineFixOptions(root) {
    return {
        onChanged: () => paint(root),
        onPayDue: (row, due) => payModal(root, row, due, { checkSubtitle: 'Доплата' }),
        printSlip: (data) => printSlip(printableSheet, data),
        discountChange: { allowed: (row) => cashierDiscountChangeAllowed(row), open: (row) => openDiscountChange(row, root) },
    };
}

function paintRefunds(el, root) {
    const rf = state.refunds;
    const fromInp = h('input', { type: 'date', value: rf.from || '', 'aria-label': tr('С'), style: { height: '34px' } });
    const toInp = h('input', { type: 'date', value: rf.to || '', 'aria-label': tr('По'), style: { height: '34px' } });
    const show = async () => {
        const f = String(fromInp.value || '').slice(0, 10);
        const t = String(toInp.value || '').slice(0, 10) || f;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) { toast(tr('Укажите период.'), 'fail'); return; }
        state.refunds.from = f;
        state.refunds.to = t < f ? f : t;
        await loadRefunds();
        clear(el);
        paintRefunds(el, root);
    };
    el.appendChild(h('div', { class: 'row', 'data-refunds-period': '1', style: { gap: '8px', alignItems: 'center', margin: '0 0 12px', flexWrap: 'wrap' } },
        h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Период:'), fromInp, h('span', { class: 'muted' }, '—'), toInp,
        h('button', { class: 'btn btn-sm', type: 'button', onclick: show }, 'Показать')));
    const rows = rf.rows || [];
    if (!rows.length) {
        el.appendChild(h('div', { class: 'empty' }, 'За этот период возвратов и отмен нет.'));
        return;
    }
    const list = h('div', { style: { display: 'grid', gap: '10px' } });
    for (const r of rows) list.appendChild(refundCard(r, root, async () => { await loadRefunds(); clear(el); paintRefunds(el, root); }));
    el.appendChild(list);
}

function refundCard(r, root, reload) {
    const line = (...kids) => h('div', { style: { fontSize: '12.5px', display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'baseline' } }, ...kids);
    const refunds = (r.refunds || []).map((x) => line(
        h('strong', { class: 'num', style: { color: 'var(--crit-600, #dc2626)' } }, '−' + fmtPrice(x.amount)),
        h('span', null, tr(METHOD_RU[x.method] || x.method)),
        h('span', null, tr(REFUND_KIND_RU[x.kind] || 'Возврат')),
        h('span', { class: 'muted' }, fmtRuShort(x.at)),
        x.who ? h('span', { class: 'muted' }, x.who) : null,
        x.reason ? h('span', { class: 'muted' }, '· ' + x.reason) : null));
    const events = (r.events || []).filter((ev) => ev.action === 'void').map((ev) => line(
        h('strong', null, tr(EVENT_RU[ev.action] || ev.action)),
        h('span', { class: 'muted' }, fmtRuShort(ev.at)),
        ev.who ? h('span', { class: 'muted' }, ev.who) : null,
        ev.reason ? h('span', { class: 'muted' }, '· ' + ev.reason) : null,
        ev.notes ? h('span', { class: 'muted' }, '· ' + ev.notes) : null));
    const released = (r.rebill_lines || []);
    const asInv = { ...r, id: r.invoice_id };
    const buttons = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' } });
    if (r.visit_id) {
        buttons.appendChild(h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openVisitWindow(r.visit_id, reload) }, 'Открыть визит'));   // REFERRAL_BILL_V1 — одна дверь с «Ждут счёта»
    }
    if (r.status !== 'void' && r.status !== 'refunded' && canOfferLineFix(asInv)) {
        buttons.appendChild(h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openLineFix(asInv, { ...lineFixOptions(root), onChanged: async () => { await reload(); } }) }, 'Исправить услуги'));
    }
    if (r.can_rebill) {
        buttons.appendChild(h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-rebill': String(r.invoice_id), onclick: () => openRebill(r, {
            onBilled: payAfterBilling(root, r),   // REFERRAL_BILL_V1 — одно правило с «Ждут счёта»
        }) }, 'Выставить заново'));
    }
    return h('div', { class: 'card', 'data-refund-row': String(r.invoice_id), style: { padding: '12px 14px', display: 'grid', gap: '6px' } },
        h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
            h('strong', null, r.invoice_number || ('#' + r.invoice_id)),
            h('span', null, r.patient_name || '—'),
            r.mrn ? h('span', { class: 'muted' }, r.mrn) : null,
            invStatusTag(r.status),
            h('span', { class: 'grow' }),
            Number(r.refunded_total) > 0
                ? h('span', { class: 'num', style: { fontWeight: 700 } }, trf('Возвращено {sum} сум', { sum: fmtPrice(r.refunded_total) }))
                : null),
        ...refunds, ...events,
        released.length ? h('div', { class: 'muted', style: { fontSize: '12.5px' } },
            trf('В визите без счёта: {n}', { n: released.length }) + ' — ' + released.map((l) => (l.name || '—') + (l.refunded ? ' (' + tr('возвращено') + ')' : '')).join(', ')) : null,
        buttons);
}

// REFERRAL_BILL_V1 — «Открыть визит» из «Возвратов и отмен» и из «Ждут счёта»:
// окно счёта визита (visit-bill.js); после правок там касса перечитывается.
// CRM_BOOKINGS_TAB_V1 (направления до оплаты) — та же дверь у «Записей CRM» стойки (registrar-waiting.js
// подгружает кассу в момент действия тем же адресом, что admin.js): экспорт, а не копия.
export async function openVisitWindow(visitId, reload) {
    try {
        const { data: visit } = await supabase.from('visits').select('*, patients(full_name, mrn, phone, date_of_birth)').eq('id', visitId).maybeSingle();
        if (!visit) { toast(tr('Визит не найден.'), 'fail'); return; }
        const mod = await import('./visit-bill.js?v=ownrep3');   // REFBILL_REVIEW_V1 — штамп: «Выставить счёт» только денежным ролям
        mod.openVisitBillModal(visit, reload);
    } catch (e) { toast((e && e.message) || tr('Не удалось.'), 'fail'); }
}

// CASHIER_PAID_SWAP_V1 → REFERRAL_BILL_V1 — после «Выставить заново» и
// «Выставить счёт»: касса перечитывает оба списка (paint → loadInvoices: счета
// и «Ждут счёта») и сразу открывает окно оплаты выставленного счёта. Окно
// оплаты открывается в любом случае: сбой перерисовки кассы не должен оставить
// выставленный счёт без приёма денег. `r` — строка, из которой выставили:
// пациент для окна оплаты.
//
// REFERRAL_BILL_V1 («Card's payer, can split», 29.09) — счёт ПЛАТЕЛЬЩИКУ
// (invoice.payer_id): денег у кассы по нему не будет, окна оплаты нет —
// печатается АКТ, та же сборка, что у мастера визита (payer-act.js). Тост
// сказало окно «Выставить счёт»; `extra` — { payer, items } оттуда же.
function payAfterBilling(root, r) {
    // PRINT_AUTO_V1 — акт открывается сам после «Выставить счёт»: только показ, печать — кнопкой окна.
    const viewOnlyPrint = (opts) => printableSheet({ ...opts, autoPrint: false });
    return async (invoice, extra = {}) => {   // REFERRAL_BILL_V1 — extra: { payer, items } у счёта плательщику
        try { await paint(root); } catch (e) { console.warn('[cashier] repaint:', e && e.message); }
        if (invoice && invoice.payer_id != null) {   // REFERRAL_BILL_V1 — счёт плательщику: акт, окна оплаты нет
            try {
                await printInvoiceAct({
                    supabase, printableSheet: viewOnlyPrint, invoice, items: extra.items || [], payer: extra.payer || null, policy: extra.policy || null,   // PRINT_AUTO_V1 · INSURANCE_POLICY_V1
                    patient: { full_name: r.patient_name, mrn: r.mrn },
                    visitDay: r.visit_date ? ymdLocal(new Date(r.visit_date)) : '', policyNo: r.card_policy_no || '',
                });
            } catch (e) { console.warn('[cashier] act print:', e && e.message); }
            return;
        }
        const due = Math.max(Math.round((Number(invoice.total_amount) - Number(invoice.paid_amount || 0)) * 100) / 100, 0);
        if (due > 0) {
            payModal(root, { ...invoice, patient_name: r.patient_name, mrn: r.mrn, phone: r.phone, date_of_birth: r.date_of_birth,
                gender: r.gender, patient_id: r.patient_id, payer_id: null }, due);
        } else {
            toast(tr('Счёт выставлен — к оплате ничего.'), 'ok');
        }
    };
}

// =============================================================================
// REFERRAL_BILL_V1 (2026-09-29) — «ЖДУТ СЧЁТА».
// =============================================================================
// Владелец: «While we are seeing the patient as a doctor and refer to another
// service or a doctor we cannot see them in the cashier's window. Which means
// flow is broken.» Направление врача теперь само выставляет счёт; здесь —
// страховка на всё, что осталось без счёта (снятая галочка, отказ, строки
// плательщика, отмена счёта с «Оставить услуги»): пациенты, у которых
// амбулаторные услуги записаны, а счёта нет. Касса выставляет счёт здесь же —
// окном «Выставить заново» (openRebill) с заголовком «Выставить счёт ·
// {пациент}» — и сразу принимает оплату. Строки, за которые пациенту вернули
// деньги, в окне не отмечены: их снова выставляют только явным выбором (это
// решение «Возвратов и отмен»). Сервер: cashier_unbilled (rpc/cashier.js).
// REFBILL_REVIEW_V1 (ревью M1) — окно по умолчанию — сегодня и 30 дней назад
// (будущие записи колл-центра топили направления); будущие — в свой день или
// поиском. Поиск — ответ сервера (unbilledView), а не отбор этих 300 карточек.
function paintUnbilled(el, root) {
    const view = unbilledView();
    el.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 10px' } },
        'Услуги записаны, а счёта нет — сегодня и за 30 дней назад. Выставьте счёт и примите оплату.'));
    if (view.searching) { el.appendChild(h('div', { class: 'empty' }, 'Ищем…')); return; }
    if (view.error) { el.appendChild(h('div', { class: 'empty' }, trf('Не удалось загрузить: {msg}', { msg: view.error }))); return; }
    const rows = view.rows;
    if (!rows.length) {
        el.appendChild(h('div', { class: 'empty' }, view.q ? 'Нет пациентов по этому поиску.'
            : 'Ждущих счёта за сегодня и 30 дней назад нет. Записи на будущие дни появятся здесь в свой день или по поиску.'));
        return;
    }
    const list = h('div', { style: { display: 'grid', gap: '10px' } });
    for (const r of rows) list.appendChild(unbilledCard(r, root));
    el.appendChild(list);
}

function unbilledCard(r, root) {
    const names = Array.isArray(r.names) ? r.names : [];
    const more = Math.max(0, (Number(r.lines_count) || 0) - names.length);
    const services = (names.join(', ') || '—') + (more > 0 ? ' ' + trf('+{n} ещё', { n: more }) : '');
    const buttons = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' } },
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openVisitWindow(r.visit_id, () => paint(root)) }, 'Открыть визит'),
        h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-bill-visit': String(r.visit_id), onclick: () => openRebill(r, {
            title: trf('Выставить счёт · {patient}', { patient: r.patient_name || '—' }),
            preselectRefunded: false,
            // REFERRAL_BILL_V1 — «Кому счёт»: только плательщик из карты (действующий).
            cardPayer: r.card_payer_id != null ? { id: r.card_payer_id, name: r.card_payer_name, kind: r.card_payer_kind } : null,
            patientId: r.patient_id,   // REFBILL_REVIEW_V1 (ревью m2) — окно перечитывает плательщика карты само
            onBilled: payAfterBilling(root, r),
        }) }, 'Выставить счёт'));
    return h('div', { class: 'card', 'data-unbilled-row': String(r.visit_id), style: { padding: '12px 14px', display: 'grid', gap: '6px' } },
        h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
            h('strong', null, r.patient_name || '—'),
            r.mrn ? h('span', { class: 'muted' }, r.mrn) : null,
            h('span', { class: 'muted' }, fmtDate(r.visit_date)),
            h('span', { class: 'grow' }),
            h('span', { class: 'num', style: { fontWeight: 700 } }, trf('{sum} сум', { sum: fmtPrice(r.total) }))),
        h('div', { style: { fontSize: '12.5px' } }, services),
        r.added_by ? h('div', { class: 'muted', style: { fontSize: '12.5px' } }, trf('добавил: {name}', { name: r.added_by })) : null,
        // REFERRAL_BILL_V1 — касса знает ДО окна, что счёт, может быть, плательщику.
        r.card_payer_name ? h('div', { 'data-card-payer': '', style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--primary-700)' } },
            trf('Плательщик в карте: {name}', { name: r.card_payer_name })) : null,
        buttons);
}

function filteredRows() {
    let rows = state.rows;
    if (state.filter === 'cancelled') rows = rows.filter(r => r.status === 'void' || r.status === 'refunded');
    else if (state.filter !== 'all') rows = rows.filter(r => r.status === state.filter);
    const q = state.search.trim().toLowerCase();
    if (q) {
        rows = rows.filter(r =>
            (r.patient_name || '').toLowerCase().includes(q) ||
            (r.invoice_number || '').toLowerCase().includes(q) ||
            (r.mrn || '').toLowerCase().includes(q) ||
            (r.phone || '').toLowerCase().includes(q));
    }
    return rows;
}

// REFUND_ANY_V1 (ревью кода B1, I-3) — ПОЛЕ ПОИСКА ОДНО НА ЭКРАН. Поле
// строится один раз на контейнер и дальше не пересобирается: ни ответом
// сервера (onResults перерисовывает только список и счётчик), ни щелчком по
// чипу, ни самим поиском — пересобранное поле теряло буквы, набранные, пока
// шёл запрос или ждал отложенный набор. Отложенный набор — один таймер на
// модуль (_searchTimer), и слушается только живое поле (_searchInput): поле
// прежнего экрана (касса перерисована целиком) своим поздним таймером не
// перепишет state.search поверх нового.
let _searchTimer = null;
let _searchInput = null;
function paintSearch(el, onChange, onResults, { quiet = false } = {}) {   // quiet — LIVE_REFRESH_V1, ревью M4 (3.22.0)
    let ui = el.__cashierSearch;
    if (!ui) {
        const inp = h('input', {
            type: 'text', value: state.search,
            placeholder: 'Поиск: счёт, пациент, MRN, телефон…',
            style: {
                height: '36px', padding: '0 12px', width: '340px', maxWidth: '100%',
                border: '1px solid var(--ink-200)', borderRadius: '9px',
                fontSize: '12.5px', fontFamily: 'inherit',
            },
        });
        const count = h('span', { class: 'muted', 'data-search-count': '1', style: { fontSize: '12.5px' } });
        ui = { inp, count, onChange };
        inp.addEventListener('input', () => {
            if (inp !== _searchInput) return;
            clearTimeout(_searchTimer);
            _searchTimer = setTimeout(() => {
                _searchTimer = null;
                if (inp !== _searchInput) return;
                state.search = inp.value;
                ui.onChange();
            }, 200);
        });
        clear(el);
        el.appendChild(h('div', { class: 'row', style: { alignItems: 'center', gap: '10px', margin: '2px 0 12px' } },
            inp, h('span', { class: 'grow' }), count));
        el.__cashierSearch = ui;
        // Касса перерисована с непустым поиском — фокус и курсор в конец поля.
        // LIVE_REFRESH_V1 — но не при тихом перечитывании: фокус у человека не отбирается.
        if (state.search && !quiet) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    }
    ui.onChange = onChange;
    // Ревью M4 (3.22.0) — карточка тихого перечитывания собирается в стороне: живым её
    // поле становится только при подмене (swapQuiet). Иначе прежнее поле на экране, пока
    // новое придержано, молча теряло бы всё, что в него печатают.
    if (!quiet) _searchInput = ui.inp;
    // REFERRAL_BILL_V1 — у «Ждут счёта» счёт идёт по карточкам, а не по счетам.
    // REFBILL_REVIEW_V1 (ревью M1) — поиск «Ждут счёта» спрашивается у сервера
    // (ensureUnbilledSearch); «из» — всех найденных (или всех ждущих окна).
    const results = typeof onResults === 'function' ? onResults : onChange;
    if (state.filter === 'unbilled') ensureUnbilledSearch(results);
    else if (state.filter === 'payers') ensurePayerBills(state.payerBills, state.search, results);   // PAYER_BILLS_V1
    else ensureInvoiceSearch(results);   // REFUND_ANY_V1 — счета за все дни
    paintSearchCount(el);
}

// «Показано … из …» под полем поиска (paintSearch); ответ сервера обновляет
// только его, не поле.
function paintSearchCount(el) {
    const ui = el && el.__cashierSearch;
    if (!ui) return;
    const unbilled = state.filter === 'unbilled';
    const view = unbilled ? unbilledView() : state.filter === 'payers' ? payerBillsView(state.payerBills, state.search) : null;   // PAYER_BILLS_V1
    const shown = view ? view.rows.length : filteredRows().length;
    const total = view ? view.total : (state.counts ? state.counts.all.n : state.rows.length);
    clear(ui.count);
    ui.count.appendChild(h('span', null, 'Показано ', h('strong', null, String(shown)), ' из ', String(total)));
}

function paintTable(el, root, onChange) {   // REFUND_ANY_V1 — onChange: «Показать ещё» у счетов за все дни
    clear(el);
    if (state.filter === 'deposits') { paintDeposits(el, root); return; }
    if (state.filter === 'cards') { paintCards(el, root); return; }
    if (state.filter === 'refunds') { paintRefunds(el, root); return; }   // CASHIER_PAID_SWAP_V1
    if (state.filter === 'unbilled') { paintUnbilled(el, root); return; }   // REFERRAL_BILL_V1
    if (state.filter === 'payers') {   // PAYER_BILLS_V1
        paintPayerBills(el, {
            pb: state.payerBills, search: state.search, money: fmtPrice, modal, idem: idemKeeper,
            openVisit: (id) => openVisitWindow(id, () => paint(root)), reload: () => paint(root), repaint: onChange,
        });
        return;
    }
    const rows = filteredRows();
    if (!rows.length) {
        el.appendChild(h('div', { class: 'empty' }, 'Нет счетов по выбранному фильтру.'));
    } else {
        const th = (t, right) => h('th', { style: right ? { textAlign: 'right' } : null }, t);
        const tbody = h('tbody');
        for (const inv of rows) tbody.appendChild(invoiceRow(inv, root));
        el.appendChild(h('div', { 'data-cashier-scroll': '1', style: { overflowX: 'auto' } },   // data-cashier-scroll — ревью L4 (3.22.0)
            h('table', { class: 'tbl cash-tbl' },   // CASHIER_ROW_COMPACT_V1 — низкие строки (admin-views.css .cash-tbl)
                h('thead', null, h('tr', null,
                    th('Пациент'), th('Услуга'), th('Врач'), th('Создан'),
                    th('Сумма', true), th('Оплачено', true), th('Долг', true),
                    th('Оплата'), th('Статус'), th('Действие'),
                )),
                tbody,
            ),
        ));
    }
    paintFound(el, root, onChange);   // REFUND_ANY_V1
}

// REFUND_ANY_V1 — «Счета за все дни»: ответ сервера на строку поиска, кроме
// счетов, которые уже стоят в списке выше. У каждого — «Платежи»: полное окно
// счёта (возврат оплаты, «Вернуть услугу»).
function paintFound(el, root, onChange) {
    if (!foundWanted()) return;
    const q = state.search.trim();
    const r = state.found.result;
    const box = h('div', { 'data-found': '1', style: { marginTop: '16px' } },
        h('div', { style: { padding: '0 0 8px', fontSize: '12.5px', fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ink-500)' } },
            'Счета за все дни'));
    el.appendChild(box);
    if (!r || r.q !== q) { box.appendChild(h('div', { class: 'empty' }, 'Ищем…')); return; }
    if (r.error) { box.appendChild(h('div', { class: 'empty' }, trf('Не удалось загрузить: {msg}', { msg: r.error }))); return; }
    // Ревью M-6 — «за все дни» значит «не из сегодняшнего списка»: без всех
    // счетов, которые касса загрузила, а не только без видимых под чипом.
    const listed = new Set((state.rows || []).map((x) => x.id));
    const rows = r.rows.filter((x) => !listed.has(x.id));
    if (!rows.length) box.appendChild(h('div', { class: 'empty' }, 'За другие дни счетов по этому поиску нет.'));
    else box.appendChild(h('div', { style: { display: 'grid', gap: '8px' } }, ...rows.map((x) => foundCard(x, root))));
    if (r.has_more) {
        box.appendChild(h('button', { class: 'btn btn-sm', type: 'button', 'data-found-more': '1', style: { marginTop: '8px' },
            onclick: () => moreFound(onChange) }, 'Показать ещё'));
    }
}

function foundCard(r, root) {
    return h('div', { class: 'card', 'data-found-row': String(r.id), style: { padding: '10px 14px', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
        h('strong', null, r.invoice_number || ('#' + r.id)),
        h('span', { class: 'muted num', style: { fontSize: '12.5px' } }, fmtRuNumeric(r.created_at)),
        h('span', null, r.patient_name || '—'),
        r.mrn ? h('span', { class: 'muted' }, r.mrn) : null,
        invStatusTag(r.status),
        h('span', { class: 'grow' }),
        h('span', { class: 'num', style: { fontWeight: 700 } },
            trf('{paid} из {total} сум', { paid: fmtPrice(r.paid_amount), total: fmtPrice(r.total_amount) })),
        h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-found-pay': String(r.id), onclick: () => openInvoiceRefund(r, root) },
            Icon('Receipt', { size: 13 }), ' ', 'Платежи'));
}

// INVOICE_DELETE_V1 — удаление отменённого счёта видит только главный админ.
//
// Проверка здесь — вежливость, а не защита: она прячет кнопку, которая всё
// равно ответила бы отказом. Право решает СЕРВЕР (rpc/cashier.js:
// deleteInvoice, роли ['admin']), и обойти его, дёрнув RPC напрямую, нельзя.
function isGeneralAdmin() {
    const u = (typeof window !== 'undefined' && window.easymed && window.easymed.state && window.easymed.state.user) || null;
    if (!u) return false;
    if (u.is_super_admin === true || u.is_admin === true) return true;
    const extra = Array.isArray(u.extra_roles) ? u.extra_roles : [];
    return [u.role, ...extra].includes('admin');
}

function invoiceRow(inv, root) {
    const balance = Math.max(Math.round((inv.total_amount - inv.paid_amount) * 100) / 100, 0);
    const cancelled = inv.status === 'void' || inv.status === 'refunded';
    const discountPct = (inv.subtotal > 0 && inv.discount_amount > 0)
        ? Math.round(inv.discount_amount / inv.subtotal * 10000) / 100 : 0;

    const svcText = (inv.first_item || '—')
        + (inv.items_count > 1 ? ' ' + trf('+{n} ещё', { n: inv.items_count - 1 }) : '')   // V3120_FIX — было «+1 more»
        + (discountPct > 0 ? ' ' + trf('(скидка {n}%)', { n: discountPct }) : '');
    const methods = inv.methods ? inv.methods.split(',').map(m => tr(METHOD_RU[m] || m)).join(', ') : '—';

    const payBtn = (!cancelled && balance > 0)
        ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => payModal(root, inv, balance) },
            Icon('Wallet', { size: 13 }), ' Оплатить')
        : null;
    // CASHIER_REFUND_V1 — money was taken → offer the refund flow.
    // Ревью C1 — у счёта депозита (DEP-…) возврата здесь нет: его деньги
    // возвращает только «Вернуть депозит» во вкладке «Депозиты», иначе деньги
    // выходили из кассы дважды.
    // CARD_SALE_V1 — и у счёта продажи карты (CARD-…): его остаток возвращает
    // только «Вернуть остаток» во вкладке «Карты».
    const isDepositInv = String(inv.invoice_number || '').startsWith('DEP-') || String(inv.invoice_number || '').startsWith('CARD-');
    const refundBtn = (!cancelled && inv.paid_amount > 0 && !isDepositInv)
        ? h('button', {
            type: 'button', title: 'Возврат оплаты',
            onclick: () => openInvoiceRefund(inv, root),
            style: {
                width: '26px', height: '26px', borderRadius: '7px', cursor: 'pointer',
                border: '1px solid var(--warn-200, #fde68a)', background: 'var(--white, #fff)',
                color: 'var(--warn-700, #b45309)', display: 'inline-grid', placeItems: 'center',
            },
        }, Icon('Repeat', { size: 13 }))
        : null;
    const voidBtn = (!cancelled && inv.paid_amount <= 0)
        ? h('button', {
            type: 'button', title: 'Отменить счёт',
            onclick: () => voidModal(root, inv),
            style: {
                width: '26px', height: '26px', borderRadius: '7px', cursor: 'pointer',
                border: '1px solid var(--crit-200, #fecaca)', background: 'var(--white, #fff)',
                color: 'var(--crit-600, #dc2626)', display: 'inline-grid', placeItems: 'center',
            },
        }, Icon('X', { size: 13 }))
        : null;

    // REPRINT_DOCS_V1 — перепечатка чека и счёта ПО ЛЮБОЙ строке, включая уже
    // оплаченные. Раньше чек печатался ровно один раз — в момент приёма оплаты
    // (printFiscalCheck внутри payModal), и больше взять его было негде: у
    // оплаченного счёта в столбце «Действие» оставалась только кнопка возврата.
    // Пациент, потерявший чек, или лаборатория, которой он нужен как талон,
    // оставались ни с чем.
    const iconBtn = (title, icon, onclick, color, border) => h('button', {
        type: 'button', title, onclick,
        style: {
            width: '26px', height: '26px', borderRadius: '7px', cursor: 'pointer',
            border: '1px solid ' + border, background: 'var(--white, #fff)',
            color, display: 'inline-grid', placeItems: 'center',
        },
    }, Icon(icon, { size: 13 }));

    // Чек — только когда деньги действительно приняты: чек на неоплаченный
    // счёт был бы документом о несуществующем платеже.
    const checkBtn = (inv.paid_amount > 0)
        ? iconBtn('Печать чека', 'Wallet',
            // V3120_FIX — копия: все платежи счёта, дата оплаты, пометка «Копия».
            () => printInvoiceCheck({ supabase, printableSheet, invoiceId: inv.id, cashierName: '' })
                .then((r) => { if (r && !r.ok) toast(r.reason || 'Не удалось напечатать чек.', 'fail'); })
                .catch((e) => toast(trf('Не удалось напечатать чек: {msg}', { msg: (e && e.message) || e }), 'fail')),
            'var(--primary-700)', 'var(--primary-200, #b6e2d6)')
        : null;
    // Счёт печатается всегда: это документ о начислении, а не об оплате.
    const invoiceBtn = iconBtn('Печать счёта', 'Doc', () => printInvoiceSheet(inv),
        'var(--ink-700)', 'var(--ink-200)');

    // INVOICE_DELETE_V1 — уборка списка: отменённые счета копятся десятками и
    // мешают искать рабочие. Только отменённые, только без платежей, только
    // главный админ — на 'refunded' кнопки нет, за возвратом стоят деньги.
    const deletable = inv.status === 'void' && !(inv.paid_amount > 0) && isGeneralAdmin();
    const deleteBtn = deletable
        ? iconBtn('Удалить отменённый счёт', 'Trash', async () => {
            const label = (inv.invoice_number || ('#' + inv.id)) + ' · ' + (inv.patient_name || '');
            if (!confirm(trf('Удалить отменённый счёт {label} безвозвратно?\n\nУслуги пациента останутся, удаляется только сам документ.', { label }))) return;
            const { error } = await supabase.rpc('delete_invoice', { invoice_id: inv.id });
            if (error) { toast(error.message || 'Не удалось удалить счёт.', 'fail'); return; }
            toast('Счёт удалён.', 'ok');
            await paint(root);
        }, 'var(--crit-600, #dc2626)', 'var(--crit-200, #fecaca)')
        : null;

    // CASHIER_HEAD_V1 — «Исправить услуги»: только у того, кому выдано право
    // «Исправляет услуги в счёте» (без него кассир только принимает оплату).
    const fixBtn = canOfferLineFix(inv)
        ? iconBtn('Исправить услуги', 'Edit', () => openLineFix(inv, lineFixOptions(root)),
            'var(--ink-700)', 'var(--ink-200)')
        : null;
    // DISCOUNT_CHANGE_PAID_V1 — у счёта со скидкой 100 % (сумма 0, денег нет) нет ни «Оплатить», ни
    // окна «Платежи»: «Изменить скидку» стоит прямо в строке. У счёта с деньгами она — в «Платежах»
    // и в окне оплаты.
    const discBtn = isFullDiscount(inv) && cashierDiscountChangeAllowed(inv)
        ? iconBtn('Изменить скидку', 'Coins', () => openDiscountChange(inv, root),
            'var(--primary-700)', 'var(--primary-200, #b6e2d6)')
        : null;
    if (discBtn) discBtn.setAttribute('data-discount-change', String(inv.id));

    return h('tr', null,
        // CASHIER_ROW_FIT_V1 — the patient cell needs a width floor and its own
        // no-wrap, exactly like the service cell below.
        //
        // Every other column in this 10-column table either states a width or
        // holds short text, so the browser took all of its slack out of this
        // one — collapsing «Test Test · P-26-69912 · +998 95 076 80 08» into a
        // six-line stack one word wide. Truncating with an ellipsis (and the
        // full value in the tooltip) keeps the row one line tall no matter how
        // long the name or how narrow the window.
        // CASHIER_ROW_COMPACT_V1 (2026-11-21, владелец со снимком строки кассы:
        // «each patient in cashier takes more space … change the highness»).
        // Имя и «МРН · телефон» — ОДНОЙ строкой (было две), кружок с буквами
        // меньше, поля ячеек и кнопки ниже (.cash-tbl): строка ~38px вместо ~62.
        h('td', { style: { minWidth: '210px' } }, h('div', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } },
            Avatar({ initials: initials(inv.patient_name || '?'), color: avColor(inv.id) }),
            h('div', { class: 'cash-pt', title: [inv.patient_name, inv.mrn, inv.phone].filter(Boolean).join(' · ') },
                h('span', { class: 'cell-strong cash-pt-nm' }, inv.patient_name || '—'),
                h('span', { class: 'muted cash-pt-meta' },
                    [inv.mrn, inv.phone].filter(Boolean).join(' · ')),
                // COVERAGE_SPLIT_V1 — платит не пациент: видно ещё в списке, до
                // открытия окна оплаты, иначе кассир потянется взять эти деньги.
                inv.payer_id ? h('span', {
                    style: {
                        display: 'inline-block', padding: '1px 8px', borderRadius: '999px', flex: '0 0 auto',
                        fontSize: '12.5px', fontWeight: 700, whiteSpace: 'nowrap',
                        background: 'var(--warn-50, #fffbeb)', color: 'var(--warn-700, #b45309)',
                    },
                    title: 'Счёт выставлен плательщику — не долг пациента',
                }, trf('платит {name}', { name: inv.payer_name || tr('плательщик') })) : null,
            ),
        )),
        h('td', { style: { maxWidth: '260px' } }, h('div', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, svcText)),
        h('td', null, inv.doctor_name || '—'),
        // CASHIER_ROW_FIT_V1 — «16 августа 2026 г. в 21:25» in the tabular font
        // demanded more width than any other column and is what starved the
        // patient cell. In a list the cashier scans by row, the day and time are
        // what matter; the full form stays in the tooltip.
        h('td', { class: 'num', style: { fontSize: '12.5px', whiteSpace: 'nowrap' }, title: fmtRuLong(inv.created_at) },
            fmtRuNumeric(inv.created_at)),
        h('td', { class: 'num', style: { textAlign: 'right', fontWeight: 600 } }, fmtPrice(inv.total_amount)),
        h('td', { class: 'num', style: { textAlign: 'right', color: 'var(--ok-700)', fontWeight: 600 } }, fmtPrice(inv.paid_amount)),
        h('td', { class: 'num', style: { textAlign: 'right', color: balance > 0 && !cancelled ? 'var(--crit-600)' : 'var(--ink-500)', fontWeight: 700 } },
            cancelled ? '—' : fmtPrice(balance)),
        h('td', null, methods),
        h('td', null, invStatusTag(inv.status)),
        h('td', null, h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } },
            payBtn, fixBtn, discBtn, checkBtn, invoiceBtn, refundBtn, voidBtn, deleteBtn)),   // REPRINT_DOCS_V1 — чек/счёт доступны и после оплаты · DISCOUNT_CHANGE_PAID_V1 — discBtn
    );
}

function payModal(root, inv, balance, opts = {}) {   // CASHIER_PAID_SWAP_V1 — opts.checkSubtitle
    // REFUND_SWAP_V1 — opts.after: что сделать после оплаты или долга вместо
    // перерисовки кассы (доплата после замены из окна визита: кассы под рукой
    // нет, root пуст — перечитывается окно визита); opts.onClose — окно
    // закрылось любым путём. Без них — как прежде.
    const after = typeof opts.after === 'function' ? opts.after : () => paint(root);
    // SPLIT_PAY_V1 — счёт можно оплатить одним или НЕСКОЛЬКИМИ способами сразу
    // (например: часть наличными, часть картой или эквайрингом). Каждая строка —
    // способ + сумма; все строки проводятся одной транзакцией (record_payment_split),
    // каждая часть попадает в смену отдельной строкой по своему способу.
    let providers = [];
    const tenders = [{ method: 'cash', amount: balance, providerId: '' }];
    const idem = idemKeeper();   // V3120_FIX — ключ окна; V3120_FINAL (I1) — новый после каждой удачной оплаты
    // DEPOSIT_WALLET_V1 — баланс пациента (депозит + зачисленные возвраты).
    // Способ «С баланса» появляется, только когда на балансе что-то есть;
    // списывает сервер (record_payment), и больше баланса он не спишет.
    let walletBal = 0;
    let walletDebt = 0;   // четвёртая проверка, I1 — долг по кэшбэку
    // CASHBACK_LIMIT_V1 — walletBal — сколько МОЖНО списать на этот счёт (свои
    // деньги и кэшбэк в пределах правила); walletAll — сколько на балансе всего.
    let walletAll = 0;
    let walletRule = null;
    const limitNote = () => {
        const text = walletAll > walletBal + 0.001 ? cashbackLimitText(walletRule, fmtPrice) : null;
        return text ? trf('На балансе {all} сум, списать можно {sum} сум: кэшбэком — {limit}.', { all: fmtPrice(walletAll), sum: fmtPrice(walletBal), limit: text }) : null;
    };
    const walletSum = () => tenders.filter((t) => t.method === 'wallet').reduce((s2, t) => s2 + (Number(t.amount) || 0), 0);
    // CARD_BALANCE_V1 — действующие карты/сертификаты с остатком. Остаток,
    // срок, группу и услуги окончательно проверяет сервер (domain/cards.js).
    let cards = [];
    const cardById = (id) => cards.find((c) => String(c.id) === String(id)) || null;

    // PAY_DETAILS_V1 — кассир (и пациент у окна) должны видеть, ЗА ЧТО платят:
    // в списке счетов есть только первая позиция и «+N ещё». Тянем строки счёта
    // и показываем их прямо в окне оплаты — состав, скидка и итог.
    const linesEl = h('div');   // .modal-body — это grid с gap, свой отступ не нужен
    const money = (n) => h('span', { class: 'num', style: { whiteSpace: 'nowrap' } }, fmtPrice(n), ' сум');
    const totalRow = (label, value, opts = {}) => h('div', {
        style: {
            display: 'flex', gap: '10px', alignItems: 'baseline',
            padding: '4px 0', fontSize: opts.strong ? '13.5px' : '12.5px',
            fontWeight: opts.strong ? 800 : 500,
            color: opts.color || (opts.strong ? 'var(--ink-900)' : 'var(--ink-600)'),
        },
    }, h('span', { style: { flex: 1 } }, label), value);

    // VISIT_TIER_SHOWN_CASHIER_V1 — ярусы строк счёта (cashier_line_tiers): чип «Второй визит» /
    // «Повторный визит» и зачёркнутая сумма по цене первого визита рядом с суммой строки.
    let lineTiers = new Map();
    const renderLines = (items) => {
        clear(linesEl);
        if (!items) {   // ещё грузятся
            linesEl.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '10px 12px' } }, 'Загрузка состава счёта…'));
            return;
        }
        const box = h('div', {
            style: {
                border: '1px solid var(--ink-100)', borderRadius: '12px',
                padding: '10px 12px', background: 'var(--white, #fff)',
            },
        });
        box.appendChild(h('div', {
            style: { fontSize: '12.5px', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--ink-500)', marginBottom: '6px' },
        }, 'За что платим'));

        // COVERAGE_SPLIT_V1 — счёт может быть выставлен НЕ пациенту: эти деньги
        // с него брать нельзя, они придут от организации по договору.
        if (inv.payer_id) {
            box.appendChild(h('div', {
                style: {
                    display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px',
                    padding: '9px 12px', borderRadius: '10px',
                    background: 'var(--warn-50, #fffbeb)', color: 'var(--warn-700, #b45309)',
                    fontSize: '12.5px', fontWeight: 700, lineHeight: '1.35',
                },
            }, Icon('Warning', { size: 15 }),
                h('span', null, 'Счёт выставлен на ', inv.payer_name || 'плательщика',
                    h('span', { style: { display: 'block', fontWeight: 500 } }, 'Это не долг пациента — оплата приходит от плательщика.'))));
        }

        if (!items.length) {
            box.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Состав счёта недоступен.'));
        } else {
            // Длинный счёт не должен выдавливать кнопки за край экрана.
            const list = h('div', { style: { maxHeight: '190px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' } });
            for (const it of items) {
                const qty = Number(it.quantity) || 1;
                list.appendChild(h('div', { 'data-pay-line': String(it.id), style: { display: 'flex', gap: '10px', alignItems: 'baseline', padding: '3px 0', fontSize: '12.5px' } },
                    h('span', { style: { flex: 1, minWidth: 0, color: 'var(--ink-800)' } },
                        it.description || (it.services && it.services.name) || 'Услуга',
                        qty > 1 ? h('span', { class: 'muted', style: { marginLeft: '6px' } }, '×' + qty) : null),
                    ...tierChipNodes(lineTiers.get(Number(it.id)), fmtPrice),   // VISIT_TIER_SHOWN_CASHIER_V1
                    money(it.total)));
            }
            box.appendChild(list);
        }

        const sub = Number(inv.subtotal) || 0;
        const disc = Number(inv.discount_amount) || 0;
        const paid = Number(inv.paid_amount) || 0;
        box.appendChild(h('div', { style: { borderTop: '1px solid var(--ink-100)', marginTop: '8px', paddingTop: '6px' } },
            disc > 0 ? totalRow('Подытог', money(sub)) : null,
            disc > 0 ? totalRow('Скидка', h('span', { class: 'num', style: { color: 'var(--crit-600, #dc2626)', whiteSpace: 'nowrap' } }, '−' + fmtPrice(disc), ' сум')) : null,
            totalRow('Итого по счёту', money(inv.total_amount), { strong: true }),
            // Частично оплаченный счёт: видно, что уже внесено и сколько осталось.
            paid > 0 ? totalRow('Уже оплачено', h('span', { class: 'num', style: { color: 'var(--ok-700, #047857)', whiteSpace: 'nowrap' } }, fmtPrice(paid), ' сум')) : null,
            paid > 0 ? totalRow('К оплате', money(balance), { strong: true }) : null,
            // DISCOUNT_V2 — почему у счёта скидка: группа, промокод, касса.
            inv.discount_note && disc > 0 ? h('div', { 'data-discount-note': String(inv.id), class: 'muted', style: { fontSize: '12.5px', lineHeight: 1.45, marginTop: '4px' } },
                Icon('Coins', { size: 12 }), ' ', discountNoteText(inv.discount_note)) : null,   // ревью S1 L-4 — на языке экрана
            // CASHIER_DISCOUNT_V1 — «Скидка» до приёма денег (право роли «Кассир может давать скидку»).
            cashierDiscountAllowed(inv) ? h('div', { style: { marginTop: '8px' } },
                h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-cashier-discount': String(inv.id),
                    onclick: () => openCashierDiscount(inv, (res) => {
                        if (closePay) closePay();
                        const fresh = { ...inv, ...res.invoice };
                        const due = Math.max(0, (Number(fresh.total_amount) || 0) - (Number(fresh.paid_amount) || 0));
                        if (fresh.status === 'paid' || due <= 0) {
                            toast(tr('Скидка 100 % — счёт закрыт на 0, услуги переданы в работу.'), 'ok');
                            Promise.resolve(after()).catch(() => {});
                            return;
                        }
                        payModal(root, fresh, due, opts);
                    }) },
                    Icon('Coins', { size: 13 }), ' ', tr('Скидка'))) : null,
            // DISCOUNT_CHANGE_PAID_V1 — частично оплаченный счёт (или долг): «Скидка» до оплаты здесь уже
            // нельзя, скидку меняют «Изменить скидку» — с расчётом денег. Окно оплаты закроется само.
            !cashierDiscountAllowed(inv) && cashierDiscountChangeAllowed(inv) && Number(inv.total_amount) > 0 ? h('div', { style: { marginTop: '8px' } },
                h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-discount-change': String(inv.id),
                    onclick: () => openDiscountChange(inv, root, { keep: opts.keep, onDone: typeof opts.after === 'function' ? opts.after : undefined }) },
                    Icon('Coins', { size: 13 }), ' ', tr('Изменить скидку'))) : null,
        ));
        linesEl.appendChild(box);
    };
    renderLines(null);
    supabase.from('invoice_items')
        .select('id, description, quantity, unit_price, total, services(id, name)')
        .eq('invoice_id', inv.id)
        .then(({ data, error }) => {
            if (error) console.warn('[cashier] invoice_items:', error.message);
            renderLines(data || []);
            // VISIT_TIER_SHOWN_CASHIER_V1 — строки показаны сразу; ярусы — вторым шагом: сбой не
            // прячет состав счёта, а у счёта без услуг каталога спрашивать нечего.
            if ((data || []).some((it) => it && it.services)) {
                loadLineTiers({ invoice_id: inv.id }).then((t) => {
                    if (!t.byItem.size) return;
                    lineTiers = t.byItem;
                    renderLines(data || []);
                });
            }
        });

    const bodyEl = h('div');
    // RELEASE_SELECT_V1 (3.25.0, решение владельца) — «Что можно оказать сейчас».
    // Внесено меньше, чем к оплате (частичная оплата), или «Оставить как долг» — в
    // работу уходят только услуги, отмеченные здесь; по умолчанию не отмечено
    // ничего. Полная сумма — блока не видно: полная оплата отпускает всё сама.
    // Неотпущенные строки называет сервер (invoice_release_lines), он же проверит
    // выбор (rpc/billing.js). Счёт плательщику сюда не приходит (его строки в
    // работе с выставления).
    const rel = releaseSelect();
    if (!inv.payer_id) rel.load(inv.id);
    // DEBT_BTN_V1 / PAY_SUMMARY_V2 — итог оплаты. Раньше это были две строки
    // моноширинным шрифтом на сером фоне: подпись и сумма сливались, а «Счёт
    // закрывается полностью» читалось как ещё одна цифра. Теперь — сумма
    // крупно справа, а под ней ЦВЕТНАЯ плашка с исходом: закрыт / долг / перебор.
    const payAmountEl = h('span', { class: 'num', style: { fontSize: '24px', fontWeight: 800, color: 'var(--ink-900)', letterSpacing: '-0.02em', whiteSpace: 'nowrap' } });
    const statusIcoEl = h('span', { style: { display: 'inline-flex', flexShrink: '0' } });
    const statusTxtEl = h('span', { style: { flex: '1', minWidth: '0' } });
    const statusAmtEl = h('span', { class: 'num', style: { fontWeight: 800, whiteSpace: 'nowrap' } });
    const statusEl = h('div', {
        style: {
            display: 'flex', alignItems: 'center', gap: '8px',
            padding: '9px 12px', borderRadius: '10px',
            fontSize: '13.5px', fontWeight: 700, lineHeight: '1.3',
        },
    }, statusIcoEl, statusTxtEl, statusAmtEl);

    const hintEl = h('div', {
        style: {
            marginTop: '2px', padding: '12px 14px',
            background: 'var(--white, #fff)', border: '1px solid var(--ink-100)',
            borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '10px',
        },
    },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '10px' } },
            h('span', { style: { flex: '1', fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-600)' } }, 'Вносит пациент'),
            payAmountEl,
            h('span', { style: { fontSize: '12.5px', color: 'var(--ink-500)' } }, 'сум')),
        rel.sumEl,   // RELEASE_SELECT_V1 — сумма отмеченных услуг рядом с внесённым (только сведения)
        statusEl);

    const styleBtn = (el, active) => {
        el.style.border = active ? '2px solid var(--primary-500)' : '1px solid var(--ink-200)';
        el.style.background = active ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)';
        el.style.color = active ? 'var(--primary-700)' : 'var(--ink-700)';
    };
    const tendered = () => tenders.reduce((s2, t) => s2 + (Number(t.amount) || 0), 0);
    const refreshHint = () => {
        const sum = tendered();
        const left = Math.round((balance - sum) * 100) / 100;
        payAmountEl.textContent = fmtPrice(sum);

        // PAY_SUMMARY_V2 — исход одной фразой, без арифметики в уме у кассира.
        let ico, text, amount, fg, bg;
        if (left > 0) {
            ico = 'Warning';  fg = 'var(--warn-700, #b45309)'; bg = 'var(--warn-50, #fffbeb)';
            text = 'Останется долг';        amount = fmtPrice(left) + ' ' + tr('сум');
        } else if (left < 0) {
            ico = 'Warning';  fg = 'var(--crit-700, #b91c1c)'; bg = 'var(--crit-50, #fef2f2)';
            text = 'Сдача пациенту';        amount = fmtPrice(-left) + ' ' + tr('сум');
        } else {
            ico = 'Check';    fg = 'var(--ok-700, #047857)';   bg = 'var(--ok-50, #ecfdf5)';
            text = 'Счёт закрывается полностью'; amount = '';
        }
        statusEl.style.background = bg;
        statusEl.style.color = fg;
        clear(statusIcoEl);
        statusIcoEl.appendChild(Icon(ico, { size: 15 }));
        statusTxtEl.textContent = text;
        statusAmtEl.textContent = amount;
        rel.setVisible(left > 0 && !inv.payer_id);   // RELEASE_SELECT_V1 — только когда останется долг
    };

    const render = () => {
        clear(bodyEl);
        tenders.forEach((t, i) => {
            const row = h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '12px', padding: '10px', marginBottom: '8px' } });
            const methodList = [['cash', 'Наличные'], ['card', 'Карта'], ['acquiring', 'Эквайринг']]
                .concat(walletBal > 0 || t.method === 'wallet' ? [['wallet', 'С баланса']] : [])
                .concat(cards.length || t.method === 'gift_card' ? [['gift_card', 'Подарочная карта']] : []);
            const btnRow = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                ...methodList.map(([v, l]) => {
                    const b = h('button', {
                        type: 'button',
                        style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '9px 4px', borderRadius: '9px' },
                        onclick: () => {
                            t.method = v;
                            if (v === 'acquiring' && !t.providerId && providers.length === 1) t.providerId = String(providers[0].id);
                            // DEPOSIT_WALLET_V1 — с баланса не больше, чем на нём осталось.
                            if (v === 'wallet') {
                                const others = walletSum() - (Number(t.amount) || 0);
                                t.amount = Math.max(0, Math.min(Number(t.amount) || balance, walletBal - others));
                            }
                            // CARD_BALANCE_V1 — одна карта сразу выбрана; сумма — не больше остатка.
                            if (v === 'gift_card') {
                                if (!t.cardId && cards.length === 1) t.cardId = String(cards[0].id);
                                const c = cardById(t.cardId);
                                if (c) t.amount = Math.max(0, Math.min(Number(t.amount) || balance, cardRemaining(c)));
                            }
                            render();
                        },
                    }, tr(l));
                    styleBtn(b, t.method === v);
                    return b;
                }));
            row.appendChild(btnRow);

            // MONEY_INPUT_V1 — текстовое поле с живым разделением тысяч
            // («40 000»); в t.amount хранится чистое число.
            const amtInp = h('input', {
                type: 'text', inputmode: 'numeric', autocomplete: 'off',
                value: t.amount ? fmtPrice(t.amount) : '',
                placeholder: 'Сумма',
                style: { flex: '1', padding: '9px 11px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '13.5px', textAlign: 'right' },
            });
            amtInp.addEventListener('input', () => {
                const digits = amtInp.value.replace(/\D+/g, '');
                const num = digits ? Number(digits) : 0;
                const caretFromEnd = amtInp.value.length - (amtInp.selectionStart ?? amtInp.value.length);
                amtInp.value = digits ? fmtPrice(num) : '';
                const pos = Math.max(0, amtInp.value.length - caretFromEnd);
                try { amtInp.setSelectionRange(pos, pos); } catch (e) {}
                t.amount = num;
                refreshHint();
            });
            const rmBtn = tenders.length > 1
                ? h('button', { type: 'button', title: 'Убрать', style: { flex: '0 0 34px', cursor: 'pointer', border: '1px solid var(--ink-200)', borderRadius: '9px', background: 'var(--white, #fff)', color: 'var(--crit-600, #dc2626)', fontWeight: 700 },
                    onclick: () => { tenders.splice(i, 1); render(); } }, '×')
                : null;
            row.appendChild(h('div', { style: { display: 'flex', gap: '6px', marginTop: '7px' } }, amtInp, rmBtn));
            if (t.method === 'wallet') {
                row.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '6px' } },
                    limitNote() || trf('На балансе пациента: {sum} сум', { sum: fmtPrice(walletBal) })));
            }
            if (t.method === 'gift_card') {
                const cardSel = h('select', { style: { width: '100%', marginTop: '7px', padding: '8px 10px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '12.5px' },
                    onchange: (e) => {
                        t.cardId = e.target.value;
                        const c = cardById(t.cardId);
                        if (c) t.amount = Math.min(Number(t.amount) || balance, cardRemaining(c));
                        render();
                    } },
                    h('option', { value: '' }, tr('Выберите карту или сертификат…')),
                    ...cards.map((c) => h('option', { value: String(c.id), selected: String(t.cardId) === String(c.id) ? true : null },
                        trf('{name} — остаток {sum} сум', { name: c.name || ('#' + c.id), sum: fmtPrice(cardRemaining(c)) }))));
                row.appendChild(cardSel);
            }

            if (t.method === 'acquiring') {
                const provSel = h('select', { style: { width: '100%', marginTop: '7px', padding: '8px 10px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '12.5px' },
                    onchange: (e) => { t.providerId = e.target.value; } },
                    ...(providers.length
                        ? [h('option', { value: '' }, 'Выберите провайдера…')].concat(
                           providers.map(pr => h('option', { value: String(pr.id), selected: String(t.providerId) === String(pr.id) }, pr.name + ' · ' + Number(pr.fee_percent || 0).toFixed(2) + '%')))
                        : [h('option', { value: '' }, 'Нет провайдеров — Настройки → Провайдеры онлайн-платежей')]));
                row.appendChild(provSel);
            }
            bodyEl.appendChild(row);
        });
        if (tenders.length < 3) {
            bodyEl.appendChild(h('button', {
                type: 'button', class: 'btn btn-outline btn-sm', style: { width: '100%', justifyContent: 'center' },
                onclick: () => {
                    const left = Math.max(0, Math.round((balance - tendered()) * 100) / 100);
                    tenders.push({ method: 'card', amount: left, providerId: providers.length === 1 ? String(providers[0].id) : '' });
                    render();
                },
            }, '+ Разделить оплату (второй способ)'));
        }
        // CASHBACK_LIMIT_V1 — списать нельзя ничего: способа «С баланса» нет, но причина названа.
        if (!(walletBal > 0) && limitNote()) bodyEl.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '4px 0' } }, limitNote()));
        if (walletDebt > 0) bodyEl.appendChild(h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--crit-600)', margin: '4px 0' } },
            trf('Долг по кэшбэку: {sum} сум', { sum: fmtPrice(walletDebt) })));
        bodyEl.appendChild(hintEl);
        bodyEl.appendChild(rel.el);   // RELEASE_SELECT_V1 — галочки «Что можно оказать сейчас» (виден, когда останется долг)
        refreshHint();
    };

    supabase.from('payment_providers').select('id, name, fee_percent').eq('active', 1).order('name').then(({ data }) => {
        providers = data || [];
        render();
    });
    if (!String(inv.invoice_number || '').startsWith('DEP-')) {
        supabase.from('patient_discounts').select('id, name, kind, amount, remaining, active, valid_from, valid_until')
            .in('kind', ['gift_card', 'certificate']).eq('active', 1).order('name').then(({ data }) => {
                const today = localYmd();
                cards = (data || []).filter((c) => cardRemaining(c) > 0
                    && !(c.valid_from && String(c.valid_from).slice(0, 10) > today)
                    && !(c.valid_until && String(c.valid_until).slice(0, 10) < today));
                if (cards.length) render();
            }).catch(() => {});
    }
    if (inv.patient_id && !String(inv.invoice_number || '').startsWith('DEP-')) {
        supabase.rpc('deposit_balance', { patient_id: inv.patient_id, invoice_id: inv.id }).then(({ data }) => {
            walletAll = Math.max(0, Number(data && data.balance) || 0);
            walletRule = (data && data.cashback_rule) || null;
            walletBal = data && data.spendable != null ? Math.max(0, Number(data.spendable) || 0) : walletAll;   // CASHBACK_LIMIT_V1
            walletDebt = Math.max(0, Number(data && data.debt) || 0);   // четвёртая проверка, I1
            if (walletAll > 0 || walletDebt > 0) render();
        }).catch(() => {});
    }
    render();

    let closePay = null;   // CASHIER_DISCOUNT_V1 — окно оплаты закрывается после скидки и открывается с новой суммой
    // RELEASE_SELECT_V1 (ревью) — СЧЁТ ИЗМЕНИЛСЯ, ПОКА ОКНО БЫЛО ОТКРЫТО (сервер:
    // 409 invoice_changed — в тот же неоплаченный счёт дописали услугу, INVOICE_APPEND_V1).
    // Денег не записано. Окно закрывается и открывается заново с новым остатком и
    // новым списком «Что можно оказать сейчас»: прежняя «полная» сумма теперь может
    // быть частичной, и кассир решает, что отпустить. Счёт закрыт или пропал — касса
    // перерисовывается.
    const reopenChanged = async (error) => {
        toast((error && error.message) || tr('Счёт изменился — откройте оплату заново.'), 'fail');
        if (closePay) closePay();
        try {
            const { data } = await supabase.from('invoices').select('*').eq('id', inv.id).maybeSingle();
            const fresh = data ? { ...inv, ...data } : null;
            const due = fresh ? Math.round(((Number(fresh.total_amount) || 0) - (Number(fresh.paid_amount) || 0)) * 100) / 100 : 0;
            if (fresh && due > 0 && !['paid', 'void', 'refunded'].includes(fresh.status)) { payModal(root, fresh, due, opts); return; }
        } catch (e) { /* ниже — перерисовка кассы */ }
        await after();
    };
    modal(trf('Оплата · {no}', { no: inv.invoice_number || ('#' + inv.id) }), 'Receipt',
        [
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px' } },
                trf('{name} — к оплате', { name: inv.patient_name }), ' ', h('strong', null, fmtPrice(balance)), ' сум'),
            linesEl,   // PAY_DETAILS_V1 — состав счёта перед выбором способа оплаты
            bodyEl,
        ],
        'Принять оплату',
        async () => {
            const parts = [];
            for (const t of tenders) {
                const a = Number(t.amount) || 0;
                if (a <= 0) continue;
                let notes = '';
                if (t.method === 'acquiring') {
                    const pr = providers.find(x => String(x.id) === String(t.providerId));
                    if (!pr) { toast('Выберите провайдера эквайринга для строки «Эквайринг».', 'fail'); return false; }
                    // i18n-exempt: примечание платежа пишется В БАЗУ — хранимая запись, а не текст экрана
                    notes = 'Эквайринг: ' + pr.name;
                }
                if (t.method === 'gift_card') {
                    const c = cardById(t.cardId);
                    if (!c) { toast('Выберите карту или сертификат.', 'fail'); return false; }
                    if (a > cardRemaining(c) + 0.001) { toast(trf('На карте осталось {sum} сум.', { sum: fmtPrice(cardRemaining(c)) }), 'fail'); return false; }
                    parts.push({ method: t.method, amount: a, notes, card_id: c.id });
                    continue;
                }
                parts.push({ method: t.method, amount: a, notes });
            }
            if (!parts.length) { toast('Укажите сумму.', 'fail'); return false; }
            if (walletSum() > walletBal + 0.001) { toast(trf('С баланса можно списать не больше {sum} сум.', { sum: fmtPrice(walletBal) }), 'fail'); return false; }
            const sum = parts.reduce((s2, x) => s2 + x.amount, 0);
            if (sum > balance + 0.001) { toast(trf('Сумма частей больше остатка ({sum} сум).', { sum: fmtPrice(balance) }), 'fail'); return false; }
            // RELEASE_SELECT_V1 — часть суммы: в работу только отмеченное (список уходит
            // всегда, может быть пустым — тогда не отпускается ничего). Полная — без списка.
            const partial = releaseChoiceNeeded(balance, sum);
            const chosen = partial ? rel.ids() : null;
            const relArg = partial ? { release_line_ids: chosen } : {};

            // RELEASE_SELECT_V1 (ревью) — expected_balance: остаток, который видит окно.
            const { error } = parts.length === 1
                ? await supabase.rpc('record_payment', { invoice_id: inv.id, amount: parts[0].amount, method: parts[0].method, notes: parts[0].notes, ...(parts[0].card_id ? { card_id: parts[0].card_id } : {}), ...relArg, expected_balance: balance, idempotency_key: idem.key })
                : await supabase.rpc('record_payment_split', { invoice_id: inv.id, tenders: parts, ...relArg, expected_balance: balance, idempotency_key: idem.key });
            if (error && error.code === 'invoice_changed') { reopenChanged(error); return true; }   // RELEASE_SELECT_V1 (ревью)
            if (error) { toast((error.message) || 'Не удалось принять оплату.', 'fail'); return false; }
            idem.next();
            toast(!partial ? 'Оплата принята'
                : chosen.length ? trf('Оплата принята — в работу переданы услуги: {n}.', { n: chosen.length })
                    : tr('Оплата принята. Услуги в работу не переданы — они ждут полной оплаты.'), 'ok');
            printFiscalCheck(inv, parts, undefined, { subtitle: opts.checkSubtitle });   // CASH_CHECK_PRINT_V1 + V3120_FIX — строка на каждый способ (не блокирует)
            await after();   // REFUND_SWAP_V1 — по умолчанию paint(root)
            return true;
        },
        460,
        // DEBT_BTN_V1 — «Оставить как долг» рядом с «Отмена»: записать введённую
        // часть (если есть), перевести счёт в долг.
        // RELEASE_SELECT_V1 — в работу уходят только услуги, отмеченные в «Что можно
        // оказать сейчас»; одно решение — одна запись журнала.
        // RELEASE_SELECT_V1 (ревью) — часть денег, отмеченное и долг — ОДИН вызов
        // mark_invoice_debt (tenders): сервер проводит их одной транзакцией. Прежде
        // часть уходила record_payment, окно брало новый ключ повтора, и упавший
        // долг при повторном нажатии писал ВТОРОЙ платёж. Ключ окна сменяется только
        // после удачи: повтор после сбоя — та же форма с тем же ключом, и сервер
        // отвечает квитанцией, если первый вызов всё-таки прошёл.
        (close) => (closePay = close, h('button', {
            class: 'btn', type: 'button',
            style: { color: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-300, #fca5a5)', fontWeight: 700 },
            onclick: async (e) => {
                const btn = e.currentTarget;
                const parts = [];
                for (const t of tenders) {
                    const a = Number(t.amount) || 0;
                    if (a <= 0) continue;
                    let notes = '';
                    if (t.method === 'acquiring') {
                        const pr = providers.find(x => String(x.id) === String(t.providerId));
                        if (!pr) { toast('Выберите провайдера эквайринга для строки «Эквайринг».', 'fail'); return; }
                        // i18n-exempt: примечание платежа пишется В БАЗУ — хранимая запись, а не текст экрана
                        notes = 'Эквайринг: ' + pr.name;
                    }
                    if (t.method === 'gift_card') {
                        const c = cardById(t.cardId);
                        if (!c) { toast('Выберите карту или сертификат.', 'fail'); return; }
                        parts.push({ method: t.method, amount: a, notes, card_id: c.id });
                        continue;
                    }
                    parts.push({ method: t.method, amount: a, notes });
                }
                const sum = parts.reduce((s2, x) => s2 + x.amount, 0);
                if (sum >= balance - 0.001) { toast('Введённая сумма покрывает счёт — нажмите «Принять оплату».', 'info'); return; }
                const chosen = rel.ids();   // RELEASE_SELECT_V1
                btn.disabled = true;
                try {
                    const { error: dErr } = await supabase.rpc('mark_invoice_debt', {
                        invoice_id: inv.id, ...(parts.length ? { tenders: parts } : {}), release_line_ids: chosen,
                        expected_balance: balance, idempotency_key: idem.key,
                    });
                    if (dErr && dErr.code === 'invoice_changed') { btn.disabled = false; reopenChanged(dErr); return; }   // RELEASE_SELECT_V1 (ревью)
                    if (dErr) throw new Error(dErr.message || 'Не удалось оформить долг');
                    idem.next();   // V3120_FINAL (I1) — операция удалась: следующая — с новым ключом
                    toast(chosen.length
                        ? trf(parts.length ? 'Счёт оставлен как долг (частичная оплата записана) — в работу переданы услуги: {n}.' : 'Счёт оставлен как долг — в работу переданы услуги: {n}.', { n: chosen.length })
                        : tr(parts.length ? 'Счёт оставлен как долг (частичная оплата записана) — услуги ждут оплаты.' : 'Счёт оставлен как долг — услуги ждут оплаты.'), 'ok');
                    if (sum > 0) printFiscalCheck(inv, parts, undefined, { subtitle: opts.checkSubtitle });   // V3120_FIX — все способы, «Остаток» — долг
                    close();
                    await after();   // REFUND_SWAP_V1 — по умолчанию paint(root)
                } catch (err) {
                    toast((err && err.message) || 'Не удалось оформить долг.', 'fail');
                    btn.disabled = false;
                }
            },
        }, 'Оставить как долг')),
        opts.onClose || null);   // REFUND_SWAP_V1
}

// ═══════════════════════════════════════════════════════════════════════════
// CASHIER_DISCOUNT_V1 (решение владельца 2026-11-07, п. 2) — СКИДКА КАССЫ ПРИ ОПЛАТЕ.
// Любой кассир (право роли «Кассир может давать скидку»), процент от суммы к оплате
// или сумма, причина обязательна, до приёма денег, на неоплаченный счёт пациента.
// Деньги считает сервер (cashier_invoice_discount): окно только спрашивает.
// «Скидка уменьшает долю врача» (п. 5) — по умолчанию да.
// ═══════════════════════════════════════════════════════════════════════════
export function cashierDiscountAllowed(inv) {
    if (!inv || !canCashierDiscount()) return false;
    if (inv.payer_id != null || inv.status !== 'unpaid' || Number(inv.paid_amount) > 0) return false;
    if (/^(DEP|CARD)-/.test(String(inv.invoice_number || ''))) return false;
    return Number(inv.total_amount) > 0;
}

const discountNumber = (v) => Number(String(v || '').replace(/\s/g, '').replace(',', '.'));

export function openCashierDiscount(inv, onDone) {
    let mode = 'pct';
    const due = Math.max(0, (Number(inv.total_amount) || 0) - (Number(inv.paid_amount) || 0));
    const valueIn = h('input', { type: 'text', inputmode: 'decimal', 'data-discount-value': '', placeholder: '0', style: { width: '100%' } });
    const reasonIn = h('input', { type: 'text', 'data-discount-reason': '', maxlength: '200', placeholder: tr('Например: постоянный пациент'), style: { width: '100%' } });
    const reducesBox = h('input', { type: 'checkbox', checked: true, 'data-discount-reduces': '' });
    const preview = h('div', { class: 'muted', 'data-discount-preview': '', style: { fontSize: '12.5px' } });
    const amountOf = () => {
        const v = discountNumber(valueIn.value);
        if (!(Number.isFinite(v) && v > 0)) return 0;
        return mode === 'pct' ? Math.round(due * Math.min(v, 100)) / 100 : Math.min(v, due);
    };
    const paintPreview = () => {
        const off = amountOf();
        preview.textContent = off > 0 ? trf('Скидка {off} сум — к оплате {due} сум', { off: fmtPrice(off), due: fmtPrice(Math.max(0, due - off)) }) : '';
    };
    valueIn.addEventListener('input', paintPreview);
    const modeRow = segmented([['pct', '%'], ['abs', 'сум']], mode, (v) => { mode = v; paintPreview(); });
    modal(tr('Скидка'), 'Coins', [
        h('div', { class: 'muted', style: { fontSize: '12.5px' } }, trf('Счёт {no} — к оплате {sum} сум', { no: inv.invoice_number || ('#' + inv.id), sum: fmtPrice(due) })),
        modeRow,
        field(tr('Скидка'), valueIn, { required: true }),
        field(tr('Причина скидки'), reasonIn, { required: true }),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', cursor: 'pointer' } },
            reducesBox, tr('Скидка уменьшает долю врача')),
        preview,
    ], tr('Дать скидку'), async () => {
        const raw = discountNumber(valueIn.value);
        if (!(Number.isFinite(raw) && raw > 0)) { toast(tr('Скидка должна быть больше нуля.'), 'fail'); return false; }
        if (mode === 'pct' && raw > 100) { toast(tr('Скидка в процентах — не больше 100.'), 'fail'); return false; }
        const reason = String(reasonIn.value || '').trim();
        if (!reason) { toast(tr('Укажите причину скидки.'), 'fail'); return false; }
        const { data, error } = await supabase.rpc('cashier_invoice_discount', {
            invoice_id: inv.id, mode, value: raw, reason, reduces_doctor_share: !!reducesBox.checked,
            idempotency_key: newIdemKey(),
        });
        if (error) { toast(error.message || tr('Скидка не записана.'), 'fail'); return false; }
        toast(trf('Скидка {sum} сум записана.', { sum: fmtPrice((data && data.discount) || 0) }), 'ok');
        if (typeof onDone === 'function') onDone(data || {});
        return true;
    }, 420);
}

// ═══════════════════════════════════════════════════════════════════════════
// DISCOUNT_CHANGE_PAID_V1 (3.23.0, решения владельца Q2–Q4 2026-11-10) — «ИЗМЕНИТЬ СКИДКУ».
// ═══════════════════════════════════════════════════════════════════════════
// Скидку счёта меняют и после оплаты: выше и ниже, 100 % тоже. Деньги считает сервер
// (cashier_invoice_discount_change): окно показывает нынешнюю скидку (предпросмотр без значения),
// спрашивает новую — процент или сумму (0 — без скидки), причину и «Скидка уменьшает долю врача»
// (по умолчанию — как у счёта; не трогали — доля прежняя) и живым предпросмотром
// (cashier_invoice_discount_change_quote) говорит, что будет: «Вернуть пациенту N» — тем же
// способом или на баланс пациента (подарочная карта — всегда на карту) — или «К доплате N».
// Скидки строк (пакет, ставки по услугам) здесь не меняются — окно это говорит. После — квитанция
// «Изменение скидки» или окно оплаты «Доплата» (afterRefundSwap).
// Двери: окно «Платежи», строка счёта со скидкой 100 %, окно оплаты частично оплаченного счёта,
// итог «Исправить услуги».
export function cashierDiscountChangeAllowed(inv) {
    if (!inv || !canChangePaidDiscount()) return false;
    if (inv.payer_id != null || inv.status === 'void' || inv.status === 'refunded') return false;
    if (/^(DEP|CARD)-/.test(String(inv.invoice_number || ''))) return false;
    if (!inv.visit_id || inv.admission_id) return false;   // стационар — скидку дают при выписке
    if (!(Number(inv.subtotal) > 0)) return false;         // бесплатная услуга — скидке не на что лечь
    // Деньги по счёту есть (оплачен, частично), долг или скидка 100 %; до оплаты — обычная «Скидка».
    return Number(inv.paid_amount) > 0 || inv.status === 'partial' || inv.status === 'debt' || isFullDiscount(inv);
}

const pctText = (n) => String(Math.round((Number(n) || 0) * 100) / 100).replace('.', ',');

export function openDiscountChange(inv, root = null, opts = {}) {
    let mode = 'pct';
    let dest = 'original';     // разница: тем же способом или на баланс пациента
    let state = null;          // нынешняя скидка счёта (предпросмотр без значения)
    let quote = null;          // предпросмотр с новым значением
    let seq = 0;               // ответ устаревшего предпросмотра не рисуется
    let touched = false;       // переключатель трогали — уходит на сервер; нет — доля прежняя
    // Ревью R2 — значение в поле не трогали (в нём нынешняя скидка): на сервер уходит прежняя
    // скидка СУММОЙ, а не округлённый процент — деньги не двигаются.
    let valueTouched = false;
    const idemKey = newIdemKey();
    const no = inv.invoice_number || ('#' + inv.id);
    const head = h('div', { 'data-dc-state': '', style: { display: 'grid', gap: '4px', fontSize: '12.5px', lineHeight: 1.45 } },
        h('div', { class: 'muted' }, 'Загрузка…'));
    const valueIn = h('input', { type: 'text', inputmode: 'decimal', 'data-dc-value': '', placeholder: '0', style: { width: '100%' } });
    const reasonIn = h('input', { type: 'text', 'data-dc-reason': '', maxlength: '200', placeholder: tr('Например: постоянный пациент'), style: { width: '100%' } });
    const reducesBox = h('input', { type: 'checkbox', 'data-dc-reduces': '' });
    const reducesHint = h('div', { class: 'muted', style: { fontSize: '12.5px' } });
    const result = h('div', { 'data-dc-result': '', 'aria-live': 'polite', style: { display: 'grid', gap: '6px' } });   // ревью п. 10 — итог объявляется читалке
    const kv = (k, v) => h('div', { class: 'row', style: { gap: '10px', fontSize: '13.5px', fontWeight: 500, alignItems: 'baseline' } },
        h('span', { style: { flex: 1, color: 'var(--ink-600)' } }, k), h('span', { class: 'num' }, v));
    const big = (label, sum, attr) => h('div', { [attr]: String(sum), style: { display: 'flex', gap: '10px', alignItems: 'baseline', marginTop: '4px' } },
        h('span', { style: { flex: 1, fontSize: '15px', fontWeight: 800 } }, label),
        h('span', { class: 'num', style: { fontSize: '24px', fontWeight: 800 } }, fmtPrice(sum) + ' ' + tr('сум')));
    const valueOf = () => discountNumber(valueIn.value);
    const fillValue = () => {
        if (!state) return;
        valueIn.value = mode === 'pct' ? pctText(state.pct_before) : fmtPrice(state.discount_before);
        valueTouched = false;
    };
    const valueArgs = () => (!valueTouched && state
        ? { mode: 'abs', value: Number(state.discount_before) || 0 }
        : { mode, value: valueOf() });
    const reducesArg = () => (touched ? { reduces_doctor_share: !!reducesBox.checked } : {});
    const destArgs = () => (dest === 'balance' ? { to_balance: true, card_fallback: 'balance' } : { card_fallback: 'cash' });

    const paintState = () => {
        clear(head);
        const s = state;
        head.appendChild(h('div', { class: 'muted' }, trf('Счёт {no} · услуги {sub} сум · оплачено {paid} сум',
            { no, sub: fmtPrice(inv.subtotal), paid: fmtPrice(s.paid_before) })));
        head.appendChild(h('div', { style: { fontWeight: 700 } }, Number(s.discount_before) > 0
            ? trf('Сейчас скидка счёта: {pct}% — {sum} сум', { pct: pctText(s.pct_before), sum: fmtPrice(s.discount_before) })
            : tr('Сейчас скидки счёта нет.')));
        if (inv.discount_note && Number(inv.discount_amount) > 0) {
            head.appendChild(h('div', { class: 'muted' }, Icon('Coins', { size: 12 }), ' ', trf('Причина: {note}', { note: discountNoteText(inv.discount_note) })));
        }
        head.appendChild(h('div', { class: 'muted', 'data-dc-lines': String(s.line_discounts || 0) }, Number(s.line_discounts) > 0
            ? trf('Скидки строк (пакет, ставки по услугам) — {sum} сум — здесь не меняются.', { sum: fmtPrice(s.line_discounts) })
            : tr('Скидки строк (пакет, ставки по услугам) здесь не меняются.')));
        const on = Number(s.share_before) >= 0.5;
        reducesBox.checked = on;
        if (on) reducesBox.setAttribute('checked', '');
        reducesHint.textContent = Number(s.share_before) > 0 && Number(s.share_before) < 1
            ? tr('Сейчас скидка уменьшает долю врача частично — не трогайте переключатель, и так и останется.')
            : tr('Подняли скидку — касается добавленной части; снизили — всей оставшейся.');
    };

    const paintResult = () => {
        clear(result);
        const q = quote;
        if (!q) return;
        if (q.changed === false) {
            result.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Скидка та же — менять нечего.'));
            return;
        }
        result.appendChild(kv(tr('Новая скидка'), pctText(q.pct_after) + '% — ' + fmtPrice(q.discount_after) + ' ' + tr('сум')));
        result.appendChild(kv(tr('Сумма счёта'), fmtPrice(q.total_before) + ' → ' + fmtPrice(q.total_after) + ' ' + tr('сум')));
        result.appendChild(kv(tr('Уже оплачено'), fmtPrice(q.paid_before) + ' ' + tr('сум')));
        if (q.clamped) {
            result.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                trf('Скидка — не больше суммы услуг без своей скидки: {sum} сум.', { sum: fmtPrice(q.room != null ? q.room : q.base) })));
        }
        if (Number(q.refunded) > 0) {
            result.appendChild(big(tr('Вернуть пациенту'), q.refunded, 'data-dc-refund'));
            const destBox = h('div', { style: { display: 'grid', gap: '6px' } });
            for (const [v, label] of [['original', 'Вернуть тем же способом'], ['balance', 'На баланс пациента']]) {
                const radio = h('input', { type: 'radio', name: 'discount-change-dest', value: v, checked: dest === v ? true : null });
                radio.addEventListener('change', () => { if (dest === v) return; dest = v; load(); });
                destBox.appendChild(h('label', { 'data-dc-dest': v, style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13.5px', cursor: 'pointer' } }, radio, tr(label)));
            }
            result.appendChild(destBox);
            result.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, dest === 'balance'
                ? tr('Наличные из кассы не выдаются: сумма ляжет на баланс пациента и пойдёт в оплату следующей услуги.')
                : tr('Тем же способом, каким платили; наличные выдаются из кассы текущей смены.')));
            result.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Оплата подарочной картой всегда возвращается на ту же карту.'));
            const plan = h('div', { class: 'muted', style: { fontSize: '12.5px', display: 'grid', gap: '2px' } });
            for (const x of (q.refund_plan || [])) {
                const where = x.to_card ? tr('На ту же подарочную карту') : x.to_balance ? tr('На баланс пациента') : tr(METHOD_RU[x.refund_method] || x.refund_method || '');
                plan.appendChild(h('div', { 'data-dc-plan': x.refund_method || '' }, where + ' — ' + fmtPrice(x.amount) + ' ' + tr('сум')));
            }
            result.appendChild(plan);
        } else if (Number(q.due) > 0) {
            result.appendChild(big(tr('К доплате'), q.due, 'data-dc-due'));
            result.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'После сохранения откроется окно оплаты разницы.'));
        } else {
            result.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Сумма к оплате не меняется — деньги не двигаются.'));
        }
    };

    const load = async () => {
        const my = ++seq;
        const v = valueOf();
        if (!state || !String(valueIn.value || '').trim() || !(Number.isFinite(v) && v >= 0) || (mode === 'pct' && v > 100)) {
            quote = null;
            clear(result);
            return;
        }
        clear(result);
        result.appendChild(h('div', { class: 'muted' }, 'Считаем…'));
        const { data, error } = await supabase.rpc('cashier_invoice_discount_change_quote',
            { invoice_id: inv.id, ...valueArgs(), ...reducesArg(), ...destArgs() });
        if (my !== seq) return;
        if (error || !data) {
            quote = null;
            clear(result);
            result.appendChild(h('div', { role: 'alert', style: { color: 'var(--crit-600, #dc2626)', fontSize: '12.5px' } }, (error && error.message) || tr('Не удалось.')));
            return;
        }
        quote = data;
        paintResult();
    };
    valueIn.addEventListener('input', () => { valueTouched = true; load(); });
    reducesBox.addEventListener('change', () => { touched = true; load(); });
    const modeRow = segmented([['pct', '%'], ['abs', 'сум']], mode, (v) => { mode = v; fillValue(); load(); });

    modal(trf('Изменить скидку · {no}', { no }), 'Coins', [
        head,
        modeRow,
        field(tr('Новая скидка'), valueIn, { required: true }),
        field(tr('Причина скидки'), reasonIn, { required: true }),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', cursor: 'pointer' } },
            reducesBox, tr('Скидка уменьшает долю врача')),
        reducesHint,
        result,
    ], tr('Сохранить скидку'), async () => {
        const v = valueOf();
        if (valueTouched || !state) {
            if (!(String(valueIn.value || '').trim() && Number.isFinite(v) && v >= 0)) { toast(tr('Скидка — число не меньше нуля.'), 'fail'); return false; }
            if (mode === 'pct' && v > 100) { toast(tr('Скидка в процентах — не больше 100.'), 'fail'); return false; }
        }
        const reason = String(reasonIn.value || '').trim();
        if (!reason) { toast(tr('Укажите причину скидки.'), 'fail'); return false; }
        if (quote && quote.changed === false) { toast(tr('Скидка та же — менять нечего.'), 'info'); return false; }
        // Ревью R10 — сохранение несёт то, что видел кассир: сумму и оплаченное из предпросмотра.
        const seen = quote || state || {};
        const { data, error } = await supabase.rpc('cashier_invoice_discount_change', {
            invoice_id: inv.id, ...valueArgs(), reason, ...reducesArg(), ...destArgs(),
            ...(seen.total_before != null ? { expect_total_before: seen.total_before, expect_paid_before: seen.paid_before } : {}),
            idempotency_key: idemKey,
        });
        if (error && error.code === 'invoice_changed') {
            // Второй кассир успел изменить счёт: окно остаётся и пересчитывает с новым счётом.
            toast(error.message || tr('Счёт изменился, пока окно было открыто — проверьте сумму ещё раз.'), 'fail');
            await refreshState();
            await load();
            return false;
        }
        if (error) { toast(error.message || tr('Скидка не изменена.'), 'fail'); return false; }
        if (data && data.changed === false) { toast(tr('Скидка та же — менять нечего.'), 'info'); return true; }
        // Окна этого счёта («Платежи», оплата, «Исправить услуги») устарели — их закрывает afterRefundSwap.
        afterRefundSwap({ ...(data || {}), discount: true, reason }, inv, root, opts);
        return true;
    }, 480);

    // Нынешняя скидка счёта — предпросмотр без значения (и после отказа «счёт изменился»).
    async function refreshState() {
        const { data, error } = await supabase.rpc('cashier_invoice_discount_change_quote', { invoice_id: inv.id });
        if (error || !data) {
            clear(head);
            head.appendChild(h('div', { role: 'alert', style: { color: 'var(--crit-600, #dc2626)' } }, (error && error.message) || tr('Не удалось.')));
            return;
        }
        state = data;
        paintState();
        if (!valueTouched) fillValue();
    }
    refreshState();
}

function voidModal(root, inv) {
    // DEBT_FLOW_V1 — счёт стационара, пациент ещё на койке: отмена его НЕ
    // выписывает. Окно говорит это словами и просит явное подтверждение —
    // сервер без него откажет (void_invoice, in_bed_ack).
    const inBed = !!inv.admission_id && IN_BED_STATUSES.includes(inv.admission_status);
    const ackBox = h('input', { type: 'checkbox' });
    // CANCEL_MEANS_CANCEL_V1 — по умолчанию отмена снимает неначатые услуги с
    // визита; галочка оставляет их, чтобы выставить счёт заново. У счёта
    // стационара своё правило (услуги возвращаются в невыставленные до выписки).
    const keepBox = h('input', { type: 'checkbox' });
    const inBedBlock = inBed
        ? h('div', { class: 'cd-inbed' },
            h('div', { class: 'cd-inbed-t' }, Icon('Bed', { size: 14 }), ' ', tr('Пациент ещё в стационаре')),
            h('p', { class: 'cd-inbed-p' }, 'Отмена счёта не выписывает пациента: услуги вернутся в невыставленные и попадут в новый счёт при выписке. Если пациент уходит не заплатив — не отменяйте счёт: пусть отделение оформит выписку, и счёт станет долгом.'),
            h('label', { class: 'cd-inbed-ack' }, ackBox, ' ', tr('Счёт ошибочный — отменить, пациент остаётся на койке')))
        : null;
    modal(trf('Отменить счёт · {no}', { no: inv.invoice_number || ('#' + inv.id) }), 'X',
        [h('div', { style: { fontSize: '13.5px', lineHeight: 1.55 } },
            'Счёт пациента ', h('strong', null, inv.patient_name || '—'), ' на ',
            h('strong', null, fmtPrice(inv.total_amount)), ' сум будет отменён. ',
            h('span', { class: 'muted' }, inv.admission_id
                ? 'Неначатые услуги счёта снова станут доступны для выставления.'
                : 'Неначатые услуги счёта будут сняты с визита — пациент не останется ждать кассу.')),
         inv.admission_id ? null : h('label', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12.5px', marginTop: '10px', cursor: 'pointer' } },
            keepBox, h('span', null, 'Оставить услуги в визите — выставлю счёт заново')),
         inBedBlock],
        'Отменить счёт',
        async () => {
            if (inBed && !ackBox.checked) { toast(tr('Подтвердите, что счёт отменяется как ошибочный, а пациент остаётся на койке.'), 'fail'); return false; }
            const { error } = await supabase.rpc('void_invoice', { invoice_id: inv.id, in_bed_ack: inBed && !!ackBox.checked, keep_services: !inv.admission_id && !!keepBox.checked });
            if (error) { toast((error.message) || 'Не удалось отменить счёт.', 'fail'); return false; }
            toast('Счёт отменён', 'ok');
            await paint(root);
            return true;
        });
}

// REFUND_ANY_V1 — после денег окна «Платежи»: окно визита (opts.onDone)
// перечитывает себя, касса — себя (paint). Без кассы под рукой (root нет) и
// без onDone — ничего.
async function afterMoney(root, opts) {
    if (opts && typeof opts.onDone === 'function') { await opts.onDone(); return; }
    if (root) await paint(root);
}

// REFUND_ANY_V1 (ревью кода B1, I-4) — после денег закрываются окна этого
// возврата («Платежи» и подтверждение), но не окна, открытые до него: окно
// визита, из которого открыли «Платежи», остаётся (opts.keep —
// openInvoiceRefundById). Без keep (касса) — как прежде, все окна.
// REFUND_SWAP_V1 (ревью A3) — окно, у которого есть своё закрытие
// (overlay._close — modal()), закрывается им: его onClose срабатывает и
// здесь (окно оплаты «Доплата» сообщает, что закрыто). Без него — вынимается.
function closeRefundModals(opts) {
    const keep = opts && opts.keep;
    document.querySelectorAll('.modal').forEach((m) => {
        if (keep && keep.has(m)) return;
        if (typeof m._close === 'function') m._close();
        else m.remove();
    });
}

// REFUND_ANY_V1 (ревью M-1) — почему счёта по номеру нет в кассе: сервер
// называет причину (cashier_invoice_search reason), экран — словами.
const HIDDEN_INVOICE_TEXT = {
    branch: 'Это счёт другого здания — его деньги возвращает касса того здания.',
    payer: 'Счёт выставлен плательщику — касса по нему денег не принимает и не возвращает.',
    money_doc: 'Это счёт депозита или продажи карты — его возвращают во вкладке «Депозиты» или «Карты» кассы.',
    free: 'Счёт на 0 сум, оплат по нему не было — возвращать нечего.',
    missing: 'Счёт не найден в кассе этого здания.',
};

// REFUND_ANY_V1 — окно «Платежи» по номеру счёта: строка счёта — с сервера
// (cashier_invoice_search { invoice_id }, своё здание), как у списка кассы.
async function openInvoiceById(invoiceId, root, opts = {}) {
    let row = null;
    let reason = null;
    try {
        const { data, error } = await supabase.rpc('cashier_invoice_search', { invoice_id: Number(invoiceId) });
        if (error) throw error;
        row = (data && Array.isArray(data.rows) && data.rows[0]) || null;
        reason = (data && data.reason) || null;
    } catch (e) {
        toast(trf('Не удалось загрузить: {msg}', { msg: (e && e.message) || e }), 'fail');
        return;
    }
    if (!row) { toast(tr(HIDDEN_INVOICE_TEXT[reason] || HIDDEN_INVOICE_TEXT.missing), 'fail'); return; }
    await openInvoiceRefund(row, root, opts);
}

/** REFUND_ANY_V1 — окно «Платежи» для других экранов (окно визита): opts.onDone — после возврата. */
export async function openInvoiceRefundById(invoiceId, opts = {}) {
    // Ревью I-4 — окна, открытые до «Платежей» (окно визита), возврат не закрывает.
    const keep = new Set(document.querySelectorAll('.modal'));
    return openInvoiceById(invoiceId, null, { ...opts, keep });
}

// CASHIER_REFUND_V1 — an invoice's payment list, each with a «Возврат» action.
async function openInvoiceRefund(inv, root, opts = {}) {   // REFUND_ANY_V1 — opts.onDone
    let pays = [];
    try {
        const { data } = await supabase.from('payments')
            .select('id, invoice_id, amount, method, paid_at, notes')
            .eq('invoice_id', inv.id).order('id', { ascending: false }).limit(100);
        pays = data || [];
    } catch (e) { /* empty list explains below */ }
    const info = { id: inv.id, invoice_number: inv.invoice_number || ('#' + inv.id), patient_name: inv.patient_name || '', admission_id: inv.admission_id || null,
        admission_status: inv.admission_status || null };   // REFUND_ANY_V1 (ревью B2) — лежит ли пациент

    // BILLING_AUDIT_FIX_V1 (B1) — ВЕРНУТЬ ОДНУ УСЛУГУ. Возврат «по платежу»
    // уменьшал оплату, но не счёт: частичный возврат делал пациента должником за
    // услугу, от которой он отказался. Строка счёта возвращается целиком
    // (refund_invoice_line): счёт пересчитывается, пациенту уходит переплата.
    // REFUND_ANY_V1 — и строки счёта стационара: строка возвращается по одной,
    // строка госпитализации освобождается и в счёт выписки не попадает
    // (refund_invoice_line). Прежде строки такого счёта здесь были скрыты.
    let items = [];
    try {
        const { data } = await supabase.from('invoice_items')
            .select('id, invoice_id, description, quantity, unit_price, total, discount_amount')
            .eq('invoice_id', inv.id).order('id', { ascending: true }).limit(200);
        items = data || [];
    } catch (e) { /* без строк остаётся возврат по платежу */ }
    // REFUND_ANY_V1 — что уже сделано по строкам (invoice_line_work): окно
    // «Вернуть услугу» называет это и просит галочку. Сбой чтения — окно без
    // предупреждения (сервер возврат не запрещает и так).
    const workById = new Map();
    if (items.length) {
        try {
            const { data, error } = await supabase.rpc('invoice_line_work', { invoice_id: inv.id });
            if (!error) for (const l of ((data && data.lines) || [])) workById.set(l.invoice_item_id, l);
        } catch (e) { /* без предупреждения */ }
    }
    // REFUND_SWAP_V1 — «Заменить услугу» рядом с «Вернуть услугу»: у того, кому
    // выдано «Исправляет услуги в счёте», и только с денежной ролью
    // (canSwapPaidLines — зеркало сервера requireSwapRight + PAYMENT_ROLES), у
    // счёта визита с деньгами (не плательщику, не депозит и не карта, не
    // отменённый — canOfferLineFix / invoiceSwappable; не стационара — сервер
    // их не меняет), у строки-услуги, не товара и не строки стационара. Строки
    // визита читаются по позициям счёта; начата ли работа — из
    // invoice_line_work выше (performed), экран её сам не выводит.
    const swapOk = items.length > 0 && !inv.admission_id && canOfferLineFix(inv) && invoiceSwappable(inv) && canSwapPaidLines();
    // LAB_TUBE_LABEL_V1 (ревью U11, M3) — строки визита читаются и без права замены:
    // «Вернуть услугу» открытого анализа напоминает перепечатать этикетку пробирки.
    let lineByItem = new Map();
    if (items.length) {
        try {
            const { data } = await supabase.from('visit_services')
                .select('id, service_id, status, total, invoice_item_id, clinic_item_id, consultation_type_id, services(name, is_lab, type), doctor_id(id, full_name)')
                .in('invoice_item_id', items.map((it) => it.id));
            lineByItem = new Map((data || []).map((l) => [l.invoice_item_id, l]));
        } catch (e) { /* без строк визита остаётся «Вернуть услугу» */ }
    }
    // VISIT_TIER_SHOWN_CASHIER_V1 — чип яруса у строки. Здесь сумма строки — за вычетом её
    // скидки, поэтому зачёркнутой цены нет: цена первого визита — в подсказке чипа.
    const tierByItem = [...lineByItem.values()].some((l) => l && l.service_id != null)
        ? (await loadLineTiers({ invoice_id: inv.id })).byItem : new Map();
    const swapBtn = (it) => {
        if (!swapOk) return null;   // LAB_TUBE_LABEL_V1 (ревью U11, M3) — строки теперь читаются и без права замены
        const line = lineByItem.get(it.id);
        const work = workById.get(it.id) || null;
        if (!line || line.clinic_item_id != null) return null;   // товар не меняют — его возвращают
        if (work && (work.kind === 'admission' || work.product)) return null;
        return h('button', {
            class: 'btn btn-outline btn-sm', type: 'button', 'data-refund-swap': String(it.id),
            onclick: () => openRefundSwap(inv, it, line, { work, onDone: (r) => afterRefundSwap(r, inv, root, opts) }),
        }, Icon('Repeat', { size: 13 }), ' ', 'Заменить услугу');
    };
    // REFUND_SWAP_V1 (ревью A3) — на узком экране кнопки строки переносятся
    // под название одной группой, а не сжимаются.
    const itemRows = items.map(it => h('div', { class: 'row', style: { padding: '8px 0', borderBottom: '1px solid var(--ink-50)', gap: '10px', fontSize: '12.5px', alignItems: 'center', flexWrap: 'wrap' } },
        h('span', { style: { flex: '1 1 160px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: it.description || '' }, it.description || '—'),
        ...tierChipNodes(tierByItem.get(Number(it.id)), fmtPrice, { struck: false }),   // VISIT_TIER_SHOWN_CASHIER_V1
        h('span', { class: 'num', style: { fontWeight: 700 } }, fmtPrice(Math.max(0, Number(it.total || 0) - Number(it.discount_amount || 0)))),
        h('div', { style: { display: 'flex', gap: '6px', flexShrink: 0, marginLeft: 'auto' } },
            swapBtn(it),   // REFUND_SWAP_V1
            h('button', {
                class: 'btn btn-outline btn-sm', type: 'button',
                style: { color: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-200, #fecaca)' },
                onclick: () => openLineRefundConfirm({ ...it, work: workById.get(it.id) || null, line: lineByItem.get(it.id) || null }, info, root, opts),   // REFUND_ANY_V1 — с тем, что сделано · line: LAB_TUBE_LABEL_V1 (ревью U11, M3)
            }, 'Вернуть услугу')),
    ));

    const rows = pays.map(p => h('div', { class: 'row', style: { padding: '8px 0', borderBottom: '1px solid var(--ink-50)', gap: '10px', fontSize: '12.5px', alignItems: 'center' } },
        h('span', { class: 'muted num', style: { flex: '0 0 110px' } }, fmtRuShort(p.paid_at)),
        h('span', { style: { flex: 1 } },
            h('strong', null, p.amount < 0 ? 'Возврат' : 'Оплата'),
            h('span', { class: 'muted' }, ' · ' + (METHOD_RU[p.method] || p.method))),
        h('span', { class: 'num', style: { fontWeight: 700, color: p.amount < 0 ? 'var(--crit-600)' : 'var(--ok-700)' } },
            (p.amount < 0 ? '−' : '+') + fmtPrice(Math.abs(p.amount))),
        p.amount > 0 ? h('button', {
            class: 'btn btn-outline btn-sm', type: 'button',
            style: { color: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-200, #fecaca)' },
            onclick: () => openRefundConfirm(p, info, root, opts),
        }, 'Возврат') : h('span', { style: { width: '72px' } }),
    ));

    // DISCOUNT_CHANGE_PAID_V1 — «Изменить скидку» счёта (право «Кассир может давать скидку» и денежная
    // роль): возврат разницы или доплата считаются в окне скидки; opts — те же, что у возвратов этого
    // окна (окно визита, из которого открыли «Платежи», остаётся).
    const discountRow = cashierDiscountChangeAllowed(inv)
        ? h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap', padding: '0 0 10px', fontSize: '12.5px' } },
            h('span', { class: 'muted', style: { flex: '1 1 200px' } },
                Number(inv.discount_amount) > 0 ? trf('Скидка счёта: {sum} сум', { sum: fmtPrice(inv.discount_amount) }) : tr('Скидки у счёта нет.')),
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-discount-change': String(inv.id),
                onclick: () => openDiscountChange(inv, root, opts) }, Icon('Coins', { size: 13 }), ' ', 'Изменить скидку'))
        : null;
    modal(trf('Платежи · {label}', { label: info.invoice_number + (info.patient_name ? ' · ' + info.patient_name : '') }), 'Receipt',
        [discountRow,
         rows.length
            ? h('div', { style: { maxHeight: '50vh', overflow: 'auto' } }, ...rows)
            : h('div', { class: 'empty' }, 'По счёту нет платежей.'),
         itemRows.length ? h('div', { style: { padding: '14px 0 4px', fontSize: '12.5px', fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ink-500)' } }, 'Услуги счёта') : null,
         itemRows.length ? h('div', { style: { maxHeight: '40vh', overflow: 'auto' } }, ...itemRows) : null],
        'Закрыть', async () => true, 640);   // REFUND_SWAP_V1 — шире: у строки две кнопки
}

// REFUND_SWAP_V1 — после замены из окна «Платежи»: что стало с деньгами.
// Дешевле — квитанция «Возврат разницы»; дороже — сразу окно оплаты с чеком
// «Доплата» (закрыли без оплаты — разница остаётся долгом счёта); возврат с
// новой услугой — сказано, что прежняя осталась в карте и врачу не платится.
// Поправка 7: окна закрываются, как у остальных денег этого окна
// (closeRefundModals — окно визита, из которого открыли «Платежи», остаётся),
// и в конце — afterMoney ровно один раз: без доплаты — сразу; с доплатой —
// когда окно оплаты закрылось (оплатили, оставили долгом или закрыли).
async function afterRefundSwap(r, inv, root, opts = {}) {
    closeRefundModals(opts);   // окно «Платежи» устарело
    const sum = Number(r.refunded) || 0;
    const due = Number(r.due) || 0;
    // Ревью A3 — одно уведомление: второе стирает первое, и сумма пропадала.
    // Сначала деньги, потом (у возврата с новой) — что стало с прежней услугой.
    let note;
    let kind = 'ok';
    const u = (window.easymed && window.easymed.state && window.easymed.state.user) || {};
    if (r.discount) {
        // DISCOUNT_CHANGE_PAID_V1 — после «Изменить скидку»: те же три исхода, свои слова и своя
        // квитанция «Изменение скидки» (было и стало, причина, сколько и куда вернули).
        if (sum > 0) {
            note = r.to_balance
                ? trf('Скидка изменена — разница {sum} сум зачислена на баланс пациента.', { sum: fmtPrice(sum) })
                : trf('Скидка изменена — пациенту возвращено {sum} сум.', { sum: fmtPrice(sum) });
            printSlip(printableSheet, {
                kind: 'discount', invoice: r.invoice || inv, patient: { full_name: inv.patient_name, mrn: inv.mrn },
                pctBefore: r.pct_before, sumBefore: r.discount_before, pctAfter: r.pct_after, sumAfter: r.discount_after,
                reason: r.reason || '', refunded: sum, plan: r.refund_plan || [], cashier: u.full_name || u.username || '',
            });
        } else if (due > 0) {
            note = trf('Скидка изменена — к доплате {sum} сум.', { sum: fmtPrice(due) });
            kind = 'info';
        } else {
            note = tr('Скидка изменена — сумма к оплате не изменилась.');
        }
    } else if (sum > 0) {
        note = r.to_balance
            ? trf('Разница {sum} сум зачислена на баланс пациента.', { sum: fmtPrice(sum) })
            : trf('Пациенту возвращено {sum} сум.', { sum: fmtPrice(sum) });
        printSlip(printableSheet, {
            kind: 'swap', invoice: r.invoice || inv, patient: { full_name: inv.patient_name, mrn: inv.mrn },
            before: r.line_before, after: r.line_after, refunded: sum, plan: r.refund_plan || [], cashier: u.full_name || u.username || '',
        });
    } else if (due > 0) {
        note = trf('Услуга заменена — к доплате {sum} сум.', { sum: fmtPrice(due) });
        kind = 'info';
    } else {
        note = tr('Услуга заменена — сумма счёта не изменилась.');
    }
    if (r.rebill) note += ' · ' + tr('Прежняя услуга возвращена: работа осталась в карте пациента и врачу не оплачивается.');
    // LAB_TUBE_LABEL_V1 (К4) — заменили анализ: этикетка пробирки устарела. Обычная
    // замена — номер строки тот же, но в пробирке другой анализ; «Вернуть эту
    // услугу и выставить новую» с новым анализом — у новой строки новый номер.
    if (r.lab) {
        note += ' · ' + (r.rebill && r.labNew
            ? tr('Перепечатайте этикетку пробирки: у нового анализа новый номер.')
            : tr('Перепечатайте этикетку пробирки.'));
    }
    toast(note, kind);
    let finished = false;
    const finish = async () => {
        if (finished) return;
        finished = true;
        try { await afterMoney(root, opts); } catch (e) { /* окно перечитается при следующем заходе */ }
    };
    if (!(due > 0)) { await finish(); return; }
    payModal(root, { ...inv, ...(r.invoice || {}) }, due, { checkSubtitle: 'Доплата', after: finish, onClose: finish, keep: opts.keep });   // DISCOUNT_CHANGE_PAID_V1 — keep: «Изменить скидку» из окна оплаты не закроет окно визита
}

// BILLING_AUDIT_FIX_V1 (B1) — подтверждение возврата одной услуги. Сумму
// возврата считает сервер (переплата сверх новой суммы счёта); окно говорит,
// куда вернуть и что будет со счётом.
function openLineRefundConfirm(item, info, root, opts = {}) {   // REFUND_ANY_V1 — opts.onDone
    const reasonInp = h('input', { type: 'text', placeholder: 'Причина (необязательно)' });
    let toBalance = false;
    const voidBox = h('input', { type: 'checkbox', checked: true });
    const destBox = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    const paintDest = () => {
        clear(destBox);
        for (const [v, l] of [[false, 'Вернуть деньгами'], [true, 'Зачислить на баланс пациента']]) {
            const radio = h('input', { type: 'radio', name: 'line-refund-dest', checked: toBalance === v ? true : null });
            radio.addEventListener('change', () => { toBalance = v; paintDest(); });
            destBox.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13.5px', cursor: 'pointer' } }, radio, tr(l)));
        }
        // FINAL_MONEY_FIX_V1 (I2) — карта, чей остаток уже вернули покупателю,
        // закрыта: сумма по ней возвращается выбранным здесь способом.
        destBox.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } },
            tr('Оплата картой-сертификатом возвращается на ту же карту. Если остаток карты уже возвращён покупателю — выбранным здесь способом.')));
    };
    paintDest();
    // REFUND_ANY_V1 (ревью B2) — строка стационара: вместо фразы о визите —
    // что станет со строкой госпитализации. Пациент лежит — галочки «отменить
    // счёт» нет: сервер её здесь не читает (пустой счёт закрывается сам,
    // непустой ждёт выписки — closeFullyRefunded).
    const admLine = !!(info && info.admission_id);
    const inBed = admLine && IN_BED_STATUSES.includes(info.admission_status);
    // REFUND_ANY_V1 — СДЕЛАННАЯ РАБОТА: взята проба, есть результат, подписан
    // документ, услуга оказывается или оказана (invoice_line_work). Окно
    // называет её: всё это остаётся в карте, врачу не оплачивается, — и без
    // галочки возврат не уходит.
    // Ревью B3: «работа есть» решает work.performed — то же правило, что у
    // сервера (lineHasWork: статус или след — и отозванный документ, и
    // сообщение анализатора); флаги лишь выбирают слова. След без пробы,
    // результата и подписанного документа — общая фраза.
    const work = item.work || null;
    const hasWork = !!(work && work.performed);
    const done = hasWork ? [
        work.sample && 'взята проба',
        work.result && 'есть результат анализа',
        work.document && 'подписан документ',
    ].filter(Boolean) : [];
    if (hasWork && !done.length) done.push('услуга оказывается или оказана');
    const ackBox = h('input', { type: 'checkbox', 'data-work-ack': '1' });
    const workBlock = hasWork ? h('div', { 'data-work-done': '1', role: 'alert', style: { padding: '10px 12px', margin: '0 0 10px', borderRadius: '10px', background: 'var(--warn-50, #fffbeb)', color: 'var(--warn-700, #b45309)', fontSize: '12.5px', lineHeight: 1.5 } },
        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', fontWeight: 700 } },
            Icon('Warning', { size: 14 }), h('span', null, tr('По услуге уже сделана работа:') + ' ' + done.map((d) => tr(d)).join(', ') + '.')),
        h('div', { style: { margin: '4px 0 8px' } }, tr('Всё это остаётся в карте пациента. Врачу эта работа не оплачивается, пока услугу не выставят и не оплатят снова.')),
        h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', cursor: 'pointer', fontWeight: 600 } },
            ackBox, tr('Понимаю: работа остаётся в карте, врачу не оплачивается'))) : null;
    // REFUND_ANY_V1 — «Оставить услугу в визите»: неначатая услуга не уходит с
    // визита, её выставят заново (keep_services). Сделанная работа и строка
    // стационара остаются и без галочки — у них её нет.
    // Ревью B3: только у услуги визита (work.kind 'visit'), не у товара; не
    // знаем, что со строкой (сбой invoice_line_work), — не предлагаем.
    // Подсказка называет, где выставить заново, — словами экрана.
    const keepOffer = !admLine && !!work && work.kind === 'visit' && !work.product && !hasWork;
    const keepBox = h('input', { type: 'checkbox', 'data-keep-line': '1' });
    const keepLabel = !keepOffer ? null
        : h('label', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12.5px', cursor: 'pointer', marginTop: '6px' } },
            keepBox, h('span', null,
                h('span', { style: { fontWeight: 600 } }, tr('Оставить услугу в визите')),
                h('div', { class: 'muted' }, tr('Услуга останется в визите без счёта. Выставить её заново: окно визита — отметить услугу и «Сформировать счёт», или касса — «Возвраты и отмены» → «Выставить заново».'))));
    modal(trf('Вернуть услугу · {name}', { name: item.description || '—' }), 'Repeat',
        [
            admLine
                ? h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px', lineHeight: 1.5 } },
                    tr('Услуга уйдёт из счёта, и счёт пересчитается. Пациенту вернётся то, что он заплатил сверх новой суммы счёта.'))
                : h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px', lineHeight: 1.5 } },
                    tr('Услуга уйдёт из счёта, и счёт пересчитается. Пациенту вернётся то, что он заплатил сверх новой суммы счёта. Сделанная работа останется в визите без счёта и врачу не оплачивается.')),
            admLine ? h('div', { 'data-adm-line-note': '1', style: { fontSize: '12.5px', marginBottom: '8px', lineHeight: 1.5, fontWeight: 600 } },
                tr('Строка стационара освободится: в счёт выписки она не попадёт, врачу не оплачивается.')) : null,
            workBlock,   // REFUND_ANY_V1
            field('Причина', reasonInp),
            field('Куда вернуть', destBox),
            inBed ? null : h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12.5px', cursor: 'pointer' } },
                voidBox, tr('Если по счёту больше не осталось денег — отменить счёт')),
            keepLabel,   // REFUND_ANY_V1
        ],
        'Вернуть услугу',
        async () => {
            if (workBlock && !ackBox.checked) { toast(tr('Подтвердите галочкой, что работа остаётся в карте.'), 'fail'); return false; }   // REFUND_ANY_V1
            const keepAsked = !!(keepLabel && keepBox.checked);
            const { data: r, error } = await supabase.rpc('refund_invoice_line', {
                invoice_item_id: item.id, reason: reasonInp.value || '', to_balance: toBalance,
                card_fallback: toBalance ? 'balance' : 'cash',   // FINAL_MONEY_FIX_V1 (I2) — только для закрытой карты
                void_when_zero: !!voidBox.checked,
                keep_services: keepAsked,   // REFUND_ANY_V1 — «Оставить услугу в визите»
            });
            if (error) { toast(error.message || 'Не удалось вернуть услугу.', 'fail'); return false; }
            const sum = Number((r && r.refunded) || 0);
            // Ревью B3 — сервер оставил строку в визите, хотя галочки не было
            // (работа началась, пока окно было открыто): касса это слышит. Одна
            // строка уведомления — вместе с суммой, чтобы сумма не пропала.
            const keptNote = r && r.line_kept && !keepAsked ? ' · ' + tr('Сделанная работа осталась в визите') : '';
            // LAB_TUBE_LABEL_V1 (ревью U11, M3) — вернули открытый анализ (ждёт забора …
            // результаты внесены): на пробирке может быть этикетка с его номером, а
            // номер пробирки теперь у следующей строки (возвращённая строка — не
            // пробирка, К4) или пробирки нет. Те же слова, что у замены.
            const reprint = openLabTubeLine(item.line) ? ' · ' + tr('Перепечатайте этикетку пробирки.') : '';
            toast((sum > 0
                ? trf('Возвращено {sum} сум', { sum: fmtPrice(sum) })
                : tr('Счёт уменьшен — переплаты нет, деньги не выдаются.')) + keptNote + reprint, 'ok');
            if (r && r.voided) toast(tr('Счёт отменён'), 'ok');
            if (r && r.void_note) toast(r.void_note, 'info');
            closeRefundModals(opts);   // REFUND_ANY_V1 (ревью I-4) — окно визита остаётся
            await afterMoney(root, opts);   // REFUND_ANY_V1
            return true;
        });
}

// CASHIER_REFUND_V1 — confirm dialog; the server caps the amount by what is
// actually still refundable on this payment and rolls the invoice back.
function openRefundConfirm(p, info, root, opts = {}) {   // REFUND_ANY_V1 — opts.onDone
    const amtInp = moneyfy(h('input', { type: 'number', min: '1', max: String(p.amount), step: '1', value: String(p.amount) }));
    const reasonInp = h('input', { type: 'text', placeholder: 'Причина (необязательно)' });
    const idem = idemKeeper();   // V3120_FIX + V3120_FINAL (I1)
    // DEPOSIT_WALLET_V1 — куда вернуть: деньгами (как раньше) или на баланс
    // пациента — деньги остаются в клинике и пойдут в оплату следующей услуги.
    // Платёж «с баланса» по умолчанию возвращается на баланс.
    const isDepositInv = String((info && info.invoice_number) || '').startsWith('DEP-') || String((info && info.invoice_number) || '').startsWith('CARD-');
    let toBalance = p.method === 'wallet' && !isDepositInv;
    // Ревью M1 — полный возврат на баланс сразу отменяет счёт (как окно отмены
    // счёта): иначе пустой счёт висел бы «Не оплачен», то есть долгом пациента
    // за услугу, от которой он отказался. Галочка снимается, если счёт
    // выставят заново.
    const voidBox = h('input', { type: 'checkbox', checked: true });
    const keepBox = h('input', { type: 'checkbox' });   // BILLING_AUDIT_FIX_V1 (B2)
    const destBox = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    const paintDest = () => {
        clear(destBox);
        // CARD_BALANCE_V1 — оплата картой возвращается только на ту же карту.
        if (p.method === 'gift_card') {
            destBox.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                tr('Сумма вернётся на ту же подарочную карту — наличные не выдаются.')));
            // FINAL_MONEY_FIX_V1 (I2) — остаток карты уже вернули покупателю:
            // карта закрыта, и сервер вернёт сумму выбранным здесь способом.
            destBox.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
                tr('Если остаток этой карты уже возвращён покупателю, на неё вернуть нельзя — тогда:')));
            for (const [v, l] of [[false, 'Вернуть деньгами'], [true, 'Зачислить на баланс пациента']]) {
                const radio = h('input', { type: 'radio', name: 'refund-dest-card', checked: toBalance === v ? true : null });
                radio.addEventListener('change', () => { toBalance = v; paintDest(); });
                destBox.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13.5px', cursor: 'pointer' } }, radio, tr(l)));
            }
            return;
        }
        const opts = [[false, 'Вернуть деньгами'], [true, 'Зачислить на баланс пациента']];
        for (const [v, l] of opts) {
            if (v && isDepositInv) continue;
            const radio = h('input', { type: 'radio', name: 'refund-dest', checked: toBalance === v ? true : null });
            radio.addEventListener('change', () => { toBalance = v; paintDest(); });
            destBox.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13.5px', cursor: 'pointer' } }, radio, tr(l)));
        }
        destBox.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, toBalance
            ? tr('Наличные из кассы не выдаются: сумма ляжет на баланс пациента и пойдёт в оплату следующей услуги.')
            : tr('Возврат уменьшит «Оплачено» по счёту; наличный возврат выдаётся из кассы текущей смены.')));
        // BILLING_AUDIT_FIX_V1 (B2) — отмена при нуле для ЛЮБОГО способа
        // возврата: полный возврат наличными возвращал счёт в «Не оплачен», и
        // пациент числился должником за услугу, от которой отказался.
        destBox.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12.5px', cursor: 'pointer' } },
            voidBox, tr('Если по счёту больше не осталось денег — отменить счёт')));
        if (voidBox.checked && !(info && info.admission_id)) destBox.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12.5px', cursor: 'pointer', marginLeft: '22px' } },
            keepBox, tr('Оставить услуги в визите')));
    };
    voidBox.addEventListener('change', () => paintDest());
    paintDest();
    // V3120_FIX — частичный возврат по оплаченному счёту по умолчанию —
    // скидка после продажи: счёт уменьшается до оплаченного и остаётся
    // «Оплачен». Если пациент вернёт деньги и заплатит заново (другим
    // способом), кассир явно выбирает это: счёт сохраняет сумму и ждёт оплаты.
    const reopenBox = h('input', { type: 'checkbox' });
    const reopenLabel = h('label', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12.5px', cursor: 'pointer' } },
        reopenBox, h('span', null,
            h('span', { style: { fontWeight: 600 } }, tr('Пациент заплатит заново')),
            h('div', { class: 'muted' }, tr('Счёт сохранит сумму и будет ждать оплаты. Без галочки частичный возврат — скидка после продажи: счёт уменьшится и останется оплаченным.'))));
    modal(tr('Возврат оплаты') + (info && info.invoice_number ? ' · ' + info.invoice_number : ''), 'Repeat',
        [
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px', lineHeight: 1.5 } },
                trf('Платёж от {when} · {method}', { when: fmtRuLong(p.paid_at), method: tr(METHOD_RU[p.method] || p.method) })
                + (info && info.patient_name ? ' · ' + info.patient_name : '')
                + ' — ' + fmtPrice(p.amount) + ' ' + tr('сум')),
            field('Сумма возврата', amtInp, { required: true }),
            field('Причина', reasonInp),
            field('Куда вернуть', destBox),
            reopenLabel,   // V3120_FIX
        ],
        'Оформить возврат',
        async () => {
            const v = moneyVal(amtInp);
            if (!Number.isFinite(v) || v <= 0) { toast('Укажите сумму возврата.', 'fail'); return false; }
            // Ре-ревью п.9 — отмену счёта при нуле делает сервер в той же
            // транзакции (void_when_zero); услуги не оставляем — как у «Отменить
            // счёт» кассы по умолчанию.
            const { data: rRes, error } = await supabase.rpc('refund_payment', {
                payment_id: p.id, amount: v, reason: reasonInp.value || '', to_balance: toBalance,
                ...(p.method === 'gift_card' ? { card_fallback: toBalance ? 'balance' : 'cash' } : {}),   // FINAL_MONEY_FIX_V1 (I2)
                // BILLING_AUDIT_FIX_V1 (B2) — галочка решает для любого способа;
                // снятая — счёт остаётся открытым (его оплатят снова).
                void_when_zero: !!voidBox.checked,
                keep_services: !!voidBox.checked && !(info && info.admission_id) && !!keepBox.checked,
                idempotency_key: idem.key,   // V3120_FIX
                reopen_balance: !!reopenBox.checked,   // V3120_FIX — «пациент заплатит заново»
            });
            if (error) { toast(error.message || 'Не удалось оформить возврат.', 'fail'); return false; }
            idem.next();
            toast((rRes ? rRes.to_balance : toBalance) ? tr('Сумма зачислена на баланс пациента') : tr('Возврат оформлен'), 'ok');
            // V3120_FIX — частичный возврат по оплаченному счёту сервер теперь
            // проводит как скидку после продажи: счёт остаётся оплаченным, а не
            // превращается в долг на возвращённую сумму. Кассир должен это видеть.
            if (rRes && Number(rRes.post_sale_discount) > 0) {
                toast(trf('Счёт уменьшен на {sum} сум — скидка после продажи, счёт остаётся оплаченным.', { sum: fmtPrice(rRes.post_sale_discount) }), 'info');
            }
            if (rRes && rRes.voided) toast(tr('Счёт отменён'), 'ok');
            if (rRes && rRes.void_note) toast(rRes.void_note, 'info');
            closeRefundModals(opts);   // close the stacked dialogs; REFUND_ANY_V1 (ревью I-4) — окно визита остаётся
            await afterMoney(root, opts);   // REFUND_ANY_V1
            return true;
        });
}

// Строки выгрузки «Счета» (шапка + по строке на счёт) — отдельной функцией,
// чтобы тест проверял столбцы без файла.
function invoicesExportAoa(rows) {
    const columns = ['№ счёта', 'Пациент', 'МРН', 'Телефон', 'Услуга', 'Врач', 'Создан', 'Сумма', 'Оплачено', 'Долг', 'Оплата', 'Статус'];
    return [columns, ...rows.map(r => [
        r.invoice_number || '', r.patient_name || '', r.mrn || '', r.phone || '',
        (r.first_item || '') + (r.items_count > 1 ? ` +${r.items_count - 1}` : ''),
        r.doctor_name || '', (r.created_at || '').replace('T', ' ').slice(0, 16),
        r.total_amount, r.paid_amount,
        // REFUND_ANY_V1 (2026-10-30) — отменённый счёт ('void' / 'refunded') не
        // долг, даже когда по нему ничего не оплачено (как в окне визита).
        (r.status === 'void' || r.status === 'refunded') ? 0 : Math.max(r.total_amount - r.paid_amount, 0),
        r.methods ? r.methods.split(',').map(m => METHOD_RU[m] || m).join(', ') : '',
        (INV_STATUS_RU[r.status] || {}).text || r.status,   // V3120_FIX — статус словом
    ])];
}

async function exportInvoicesXlsx() {
    const payers = state.filter === 'payers';   // PAYER_BILLS_V1 — «Excel» выгружает то, что на экране: реестр для сверки с плательщиком
    const rows = payers ? payerBillsView(state.payerBills, state.search).rows : filteredRows();
    if (!rows.length) { toast('Нет счетов для выгрузки.', 'fail'); return; }
    try {
        const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');
        const aoa = payers ? payerBillsAoa(rows) : invoicesExportAoa(rows);
        const columns = aoa[0];
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        ws['!cols'] = columns.map(c => ({ wch: c.length > 8 ? 20 : 13 }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, tr('Счета'));
        XLSX.writeFile(wb, `${payers ? 'payers' : 'cashier'}_${ymdLocal(new Date())}.xlsx`);
        toast('Файл скачан', 'ok');
    } catch (e) {
        console.error('[cashier] xlsx:', e);
        toast('Не удалось сформировать файл.', 'fail');
    }
}

// =============================================================================
// HEAD CASHIER — nav id 'cashier-head'. Read-only overview of all shifts.
// =============================================================================
export async function renderCashierHead(container) {
    clear(container);
    const tbody = h('tbody');
    const unassignedWrap = h('div');   // off-drawer cash banner (populated async)
    const root = h('div', { class: 'fade-in' },
        h('div', { class: 'page-head' },
            h('div', null,
                h('h1', { class: 'page-title' }, 'Старший кассир'),   // V3120_FIX — экран был английским
                h('p', { class: 'page-subtitle' }, 'Все кассовые смены — начальные остатки, инкассации и сверка.'),
            ),
        ),
        unassignedWrap,
        h('div', { class: 'card' },
            h('div', { class: 'card-header' }, h('h3', null, Icon('Coins', { size: 16 }), ' ', tr('Кассовые смены'))),
            h('table', { class: 'tbl' },
                h('thead', null, h('tr', null,
                    h('th', null, 'Кассир'), h('th', null, 'Открыта'), h('th', null, 'Закрыта'),
                    h('th', { style: { textAlign: 'right' } }, 'Начальный остаток'),
                    h('th', { style: { textAlign: 'right' } }, 'Ожидалось'),
                    h('th', { style: { textAlign: 'right' } }, 'Пересчитано'),
                    h('th', { style: { textAlign: 'right' } }, 'Излишек / недостача'),
                    h('th', null, 'Статус'),
                    h('th', null, ''),   // CASHIER_HEAD_V1 — отчёт и закрытие смены
                )),
                tbody,
            ),
        ),
    );
    container.appendChild(root);

    loadUnassignedCash(unassignedWrap);

    tbody.appendChild(h('tr', null, h('td', { colspan: '9', style: { textAlign: 'center', padding: '20px', color: 'var(--ink-500)' } }, 'Загрузка…')));
    let rows = [];
    try {
        const { data, error } = await supabase.from('cash_shifts')
            .select('*, users(full_name), closed_by(full_name)').order('id', { ascending: false }).limit(300);   // CASHIER_HEAD_V1 — кто закрыл
        if (error) throw error;
        rows = data || [];
    } catch (e) {
        clear(tbody);
        tbody.appendChild(h('tr', null, h('td', { colspan: '9', style: { textAlign: 'center', padding: '18px', color: 'var(--crit-600)' } }, trf('Не удалось загрузить: {msg}', { msg: (e && e.message) || e }))));
        return;
    }
    clear(tbody);
    if (!rows.length) { tbody.appendChild(h('tr', null, h('td', { colspan: '9', style: { textAlign: 'center', padding: '20px', color: 'var(--ink-500)' } }, 'Смен пока нет.'))); return; }
    // CASHIER_HEAD_V1 — старший кассир открывает отчёт любой смены, а с
    // «Изменением» раздела — пересчитывает и закрывает чужую открытую смену
    // (сервер проверяет то же: rpc/cashier.js headCashierLevel).
    const mayClose = canCloseOtherShifts();
    const closeOther = async (s) => {
        const { data: r, error } = await supabase.rpc('shift_report', { shift_id: s.id });
        if (error || !r) { toast((error && error.message) || 'Не удалось получить отчёт.', 'fail'); return; }
        closeShiftModal(null, r.shift, r.expected_drawer, () => renderCashierHead(container));
    };
    for (const s of rows) {
        const os = s.over_short;
        // V3120_FIX — смену, закрытую автоматически в полночь, никто не
        // пересчитывал: counted_amount пуст. «—» и «0» в колонке сверки читались
        // бы как «сошлось», а over_short = NULL рисовался красным «0»; пишем
        // словами, что пересчёта не было (auto_closed = 1 ставит сервер).
        const uncounted = s.status === 'closed' && (Number(s.auto_closed) === 1 || s.counted_amount == null || s.over_short == null);
        const osCell = uncounted ? h('span', { class: 'muted' }, '—')
            : s.status === 'closed'
            ? (os === 0 ? h('span', { class: 'muted' }, '0') : h('span', { style: { color: os > 0 ? 'var(--primary-700)' : 'var(--crit-600)', fontWeight: 600 } }, (os > 0 ? '+' : '') + fmtPrice(os)))
            : h('span', { class: 'muted' }, '—');
        tbody.appendChild(h('tr', null,
            h('td', null, (s.users && s.users.full_name) || ('#' + s.cashier_id)),
            h('td', null, fmtDateTime(s.opened_at)),
            h('td', null, s.closed_at ? fmtDateTime(s.closed_at) : '—',
                // CASHIER_HEAD_V1 (мигр. 219) — кто пересчитал и закрыл смену.
                s.closed_by && typeof s.closed_by === 'object' && s.closed_by.full_name
                    ? h('div', { class: 'muted', style: { fontSize: '12.5px' } }, trf('закрыл(а): {name}', { name: s.closed_by.full_name }))
                    : null),
            h('td', { style: { textAlign: 'right' } }, fmtPrice(s.opening_float)),
            h('td', { style: { textAlign: 'right' } }, s.expected_amount != null ? fmtPrice(s.expected_amount) : '—'),
            h('td', { style: { textAlign: 'right' } }, uncounted
                ? h('span', { style: { color: 'var(--warn-700, #b45309)', fontWeight: 600 } }, 'не пересчитана')
                : (s.counted_amount != null ? fmtPrice(s.counted_amount) : '—')),
            h('td', { style: { textAlign: 'right' } }, osCell),
            h('td', null, Tag(s.status === 'open' ? 'Открыта' : 'Закрыта', { kind: s.status === 'open' ? 'ok' : '', dot: true })),
            h('td', null, h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end', flexWrap: 'nowrap' } },
                h('button', { class: 'btn btn-sm', type: 'button', title: 'X-отчёт смены', onclick: () => xReportModal(s.id) }, 'Отчёт'),
                (mayClose && s.status === 'open')
                    ? h('button', { class: 'btn btn-sm', type: 'button', title: 'Пересчитать и закрыть смену', onclick: () => closeOther(s) }, 'Закрыть смену')
                    : null)),
        ));
    }
}

// Off-drawer cash — cash payments taken with NO open shift (shift_id NULL) don't
// belong to any drawer, so they escape a shift's over/short reconciliation. This
// surfaces them so a head cashier can chase them down (see the adversarial review
// note in server/services/rpc/cashier.js). Bounded read — enough for a local clinic.
async function loadUnassignedCash(wrap) {
    clear(wrap);
    try {
        const { data, error } = await supabase.from('payments')
            .select('amount').is('shift_id', null).eq('method', 'cash').limit(2000);
        if (error || !data || !data.length) return;
        const total = data.reduce((s, p) => s + (Number(p.amount) || 0), 0);
        if (total <= 0) return;
        const more = data.length >= 2000 ? '+' : '';
        wrap.appendChild(h('div', { class: 'card', style: { marginBottom: '14px', padding: '11px 14px', display: 'flex', gap: '10px', alignItems: 'flex-start', borderLeft: '3px solid var(--warn-500, #d99a00)' } },
            h('span', { style: { color: 'var(--warn-600, #b98200)', flex: '0 0 16px', marginTop: '1px' } }, Icon('Warning', { size: 15 })),
            h('div', { style: { fontSize: '12.5px', lineHeight: '1.5' } },
                h('strong', null, trf('Наличные вне смены: {sum} сум', { sum: fmtPrice(total) + more })),
                h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                    trf('Наличных платежей без открытой смены: {n}. Они не привязаны ни к одному ящику — попросите кассиров открывать смену до приёма наличных.', { n: data.length + more })),
            ),
        ));
    } catch (_) { /* non-critical surface — ignore */ }
}

// =============================================================================
// Shared minimal modal (mirrors settings-hub.js chrome).
// onSubmit returns true to close, false to keep open.
// =============================================================================
// REFUND_SWAP_V1 — onClose: окно закрылось (кнопкой, крестиком, фоном или
// после удачного действия) — зовётся один раз.
// DISCOUNT_CHANGE_PAID_V1 (ревью п. 10) — окно кассы — настоящий диалог: role="dialog",
// aria-modal, aria-labelledby (заголовок), Escape закрывает верхнее окно, фокус уходит в окно
// (первое поле или главная кнопка) и возвращается туда, где был, когда окно закрыли.
let modalSeq = 0;
function modal(title, icon, bodyEls, submitLabel, onSubmit, width = 460, extraFooter = null, onClose = null) {
    const overlay = h('div', { class: 'modal' });
    const doc = typeof document !== 'undefined' ? document : null;
    const prevFocus = (doc && doc.activeElement) || null;
    const titleId = 'cd-modal-title-' + (++modalSeq);
    const isTop = () => {
        try { const all = Array.from(doc.querySelectorAll('.modal')); return all.length > 0 && all[all.length - 1] === overlay; } catch (e) { return false; }
    };
    const onKey = (e) => { if (e && e.key === 'Escape' && isTop()) { if (typeof e.preventDefault === 'function') e.preventDefault(); close(); } };
    let closed = false;
    const close = () => {
        overlay.remove();
        if (closed) return;   // второй вызов (окно уже закрыли другим путём) — ничего: фокус не уводим у нового окна
        closed = true;
        try { if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey); } catch (e) { /* без клавиатуры */ }
        try {
            const ae = doc && doc.activeElement;
            if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected !== false
                && (!ae || ae === doc.body || (typeof overlay.contains === 'function' && overlay.contains(ae)))) prevFocus.focus();
        } catch (e) { /* фокус — удобство, не повод ронять окно */ }
        if (typeof onClose !== 'function') return;
        Promise.resolve().then(onClose).catch(() => {});
    };
    overlay._close = close;   // ревью A3 — closeRefundModals закрывает окно им же
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const submitBtn = h('button', { class: 'btn btn-primary', type: 'button' }, submitLabel);
    submitBtn.addEventListener('click', async () => {
        submitBtn.disabled = true;
        const prev = submitBtn.textContent;
        submitBtn.textContent = tr('Выполняем…');   // V3120_FIX — было «Working…»
        let ok = false;
        try { ok = await onSubmit(); } catch (e) { toast((e && e.message) || 'Не удалось.', 'fail'); }
        if (ok) { close(); return; }
        submitBtn.disabled = false;
        submitBtn.textContent = prev;
    });

    const card = h('div', { class: 'modal-card modal-compact', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, style: { width: width + 'px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', { id: titleId }, Icon(icon, { size: 16 }), ' ', title),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        h('div', { class: 'modal-body' }, ...bodyEls),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'),
            typeof extraFooter === 'function' ? extraFooter(close) : extraFooter,   // DEBT_BTN_V1 — доп. кнопка рядом с «Отмена»
            h('span', { class: 'grow' }),
            submitBtn),
    );
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    try { if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('keydown', onKey); } catch (e) { /* без клавиатуры */ }
    try {
        const first = typeof card.querySelector === 'function'
            ? card.querySelector('.modal-body input:not([type=hidden]):not([disabled]), .modal-body select, .modal-body textarea') || submitBtn : null;
        if (first && typeof first.focus === 'function') first.focus();
    } catch (e) { /* фокус — удобство */ }
}

// DEPOSIT_ACCEPT_MODAL_V1 — окно приёма депозита.
//
// Повторяет окно оплаты счёта намеренно: для кассира это одно и то же действие —
// взять деньги и отметить, чем заплатили. Те же сегментные кнопки способа, тот
// же порядок «что → сколько → способ → подтвердить», тот же modal().
//
// Способ обязателен и НЕ имеет значения по умолчанию на сервере: «Принять»
// одним щелчком раньше записывало наличные, и депозит, внесённый картой,
// завышал ожидаемый остаток в ящике до самого закрытия смены.
function openAcceptDepositModal(d, root) {
    let method = 'cash';   // предвыбор, но отправляется только явно нажатое
    const money = (n) => h('span', { class: 'num', style: { whiteSpace: 'nowrap' } }, fmtPrice(n), ' сум');

    const styleBtn = (el, active) => {
        el.style.border = active ? '2px solid var(--primary-500)' : '1px solid var(--ink-200)';
        el.style.background = active ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)';
        el.style.color = active ? 'var(--primary-700)' : 'var(--ink-700)';
    };

    const btnRow = h('div', { style: { display: 'flex', gap: '6px' } });
    const buttons = DEP_METHODS.map(([v, l]) => {
        const b = h('button', {
            type: 'button',
            style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '9px 4px', borderRadius: '9px' },
            onclick: () => { method = v; buttons.forEach(([bb, vv]) => styleBtn(bb, vv === method)); },
        }, l);
        btnRow.appendChild(b);
        return [b, v];
    });
    buttons.forEach(([b, v]) => styleBtn(b, v === method));

    const head = h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '12px', padding: '11px 13px' } },
        h('div', { style: { fontSize: '12.5px', fontWeight: 700, letterSpacing: '0.05em', color: 'var(--ink-500)', textTransform: 'uppercase', marginBottom: '6px' } },
            'Депозит'),
        h('div', { style: { display: 'flex', gap: '10px', alignItems: 'baseline', fontSize: '13.5px' } },
            h('span', { style: { flex: 1 } }, d.patient_name || '—'),
            h('span', { class: 'muted' }, d.patient_mrn || '')),
        h('div', { style: { display: 'flex', gap: '10px', alignItems: 'baseline', marginTop: '6px', fontWeight: 800, fontSize: '15px' } },
            h('span', { style: { flex: 1 } }, 'К приёму'), money(d.amount)),
        d.notes ? h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '6px' } }, d.notes) : null);

    // Наличные меняют ящик смены, безнал — нет. Кассир должен знать это ДО
    // подтверждения: именно из-за молчаливой записи наличных ящик и расходился.
    const hint = h('div', { class: 'muted', style: { fontSize: '12.5px' } },
        'Наличные попадут в ящик смены, карта и эквайринг — нет.');

    // CASHBACK_DEBT_V1 (владелец, 2026-09-27, B3) — долг по кэшбэку кассир
    // видит ДО приёма: принятые деньги сначала закрывают его, и на баланс
    // ляжет меньше, чем пациент внёс. Узнать это после — значит спорить у окна.
    const debtBox = h('div');
    if (d.patient_id) {
        supabase.rpc('deposit_balance', { patient_id: d.patient_id }).then(({ data }) => {
            const debt = Math.max(0, Number(data && data.debt) || 0);
            if (!(debt > 0)) return;
            const lands = Math.max(0, Number(d.amount || 0) - debt);
            debtBox.appendChild(h('div', {
                role: 'alert',
                style: { border: '1px solid var(--warn-200, #fde68a)', background: 'var(--warn-50, #fffbeb)', color: 'var(--warn-700, #b45309)',
                    borderRadius: '10px', padding: '9px 12px', fontSize: '12.5px' },
            },
                h('div', { style: { fontWeight: 700 } }, trf('Долг по кэшбэку: {sum} сум', { sum: fmtPrice(debt) })),
                h('div', null, trf('Принятые деньги сначала закроют этот долг: на баланс пациента ляжет {sum} сум.', { sum: fmtPrice(lands) }))));
        }).catch(() => {});
    }

    modal(trf('Приём депозита · {no}', { no: d.deposit_number || ('#' + d.id) }), 'Wallet',
        [head, debtBox, h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--ink-700)' } }, 'Чем платит пациент'), btnRow, hint],
        'Принять оплату',
        async () => {
            const { data: acc, error } = await supabase.rpc('accept_deposit', { deposit_id: d.id, method });
            if (error) { toast(trf('Не удалось принять: {msg}', { msg: error.message || error }), 'fail'); return false; }
            toast(trf('Депозит принят · {method}', { method: tr(METHOD_RU[method] || method) }), 'ok');
            // V3120_FIX (решение владельца) — квитанция о принятом депозите.
            const u = (window.easymed && window.easymed.state && window.easymed.state.user) || {};
            printSlip(printableSheet, {
                kind: 'deposit',
                deposit: (acc && acc.deposit) || { ...d, method, status: 'received' },
                patient: { full_name: d.patient_name, mrn: d.patient_mrn },
                balance: acc ? acc.balance : null, debtCovered: acc ? acc.debt_covered : 0,
                cashier: u.full_name || u.username || '',
            });
            if (acc && Number(acc.debt_covered) > 0) {
                toast(trf('Из депозита закрыт долг по кэшбэку: {sum} сум.', { sum: fmtPrice(acc.debt_covered) }), 'info');
            }
            paint(root);   // ящик и итоги смены изменились — перерисовываем экран целиком
            return true;
        }, 430);
}

// Тестовые точки входа: экран целиком без DOM не поднимается, а окно приёма
// депозита проверить надо — способ, который оно отправляет, определяет, попадут
// деньги в ящик смены или нет.
export const __test_openAcceptDepositModal = openAcceptDepositModal;
export const __test_DEP_METHODS = DEP_METHODS;
export const __test_openSellCardModal = openSellCardModal;   // CARD_SALE_V1
export const __test_paintCards = paintCards;
export const __test_cardState = state;
// V3120_FIX — касса целиком без DOM не поднимается; печать чека, вкладка
// депозитов, окна с ключом повтора и «Старший кассир» проверяются по одному.
export const __test_printFiscalCheck = printFiscalCheck;
export const __test_printInvoiceSheet = printInvoiceSheet;
export const __test_paintDeposits = paintDeposits;
export const __test_moveModal = moveModal;
export const __test_payModal = payModal;
export const __test_openRefundConfirm = openRefundConfirm;
export const __test_openInvoiceRefund = openInvoiceRefund;   // REFUND_SWAP_V1 — окно «Платежи» с «Заменить услугу»
export const __test_closeRefundModals = closeRefundModals;   // REFUND_SWAP_V1 (ревью A3)
export const __test_historyModal = historyModal;
export const __test_invoiceRow = invoiceRow;
export const __test_shiftBanner = shiftBanner;
export const __test_closeShiftModal = closeShiftModal;
export const __test_paintRefunds = paintRefunds;   // CASHIER_PAID_SWAP_V1
export const __test_loadRefunds = loadRefunds;
export const __test_paintChips = paintChips;
export const __test_loadInvoices = loadInvoices;   // REFERRAL_BILL_V1 — счета и «Ждут счёта» одним заходом
export const __test_paintTable = paintTable;       // REFERRAL_BILL_V1
export const __test_paintSearch = paintSearch;     // REFERRAL_BILL_V1
export const __test_paymentsCard = paymentsCard;   // REFUND_ANY_V1 (ревью I-3) — поле поиска и ответ сервера вместе
export const __test_invoicesExportAoa = invoicesExportAoa;   // REFUND_ANY_V1 — «Долг» отменённого счёта в выгрузке
