// TWO_STEP_DISCHARGE_V1 — «Выписки к оформлению»: рабочее место СТАРШЕЙ
// МЕДСЕСТРЫ (Задача 8 плана docs/plans/2026-09-04-inpatient-workflow.md).
//
// ─── ЧЕЙ ЭТО ЭКРАН ──────────────────────────────────────────────────────────
//
// Второго шага выписки. Первый — заявку врача — подают из карты пациента: врач
// объявляет исход и публикует эпикриз, и на этом его часть кончается, койку он
// не освобождает. Здесь появляется всё, по чему заявка подана, и здесь выписку
// ОФОРМЛЯЮТ: фактическое время, чек-лист, долг, койка.
//
// ─── ЧТО СЧИТАЕТ СЕРВЕР, А НЕ ЭТОТ ФАЙЛ ─────────────────────────────────────
//
// ДОЛГ. `admission_discharge_queue` присылает его посчитанным (rpc/inpatient.js
// admissionBalance) вместе с тем, чего в него не вошло. Считать деньги в
// браузере нельзя по той же причине, по какой доска коек не считает занятость
// сама: вторая копия правила разошлась бы с первой молча — и разошлась бы в
// сторону «долга нет».
//
// ПРАВО НАЖАТЬ. `inpatient_capabilities` — один ответ на отрисовку: матрица
// прав живёт на сервере (rpc/inpatient-flow.js), и вторая её копия здесь
// показала бы кнопку тому, кому сервер откажет.
//
// Здесь — только экран: как это выглядит, что спрашивают у человека и в каком
// порядке. Чистые функции экспортируются и проверяются без браузера
// (__tests__/discharge-view.test.mjs).
//
// ─── ЧЕГО ЗДЕСЬ НЕТ ─────────────────────────────────────────────────────────
//
// Маршрута в меню. Экран не подключён к admin.js/permissions.js — их правит
// соседняя задача, и три экрана уже стоят в очереди на подключение. Что именно
// нужно добавить, перечислено в отчёте задачи.

import { supabase } from '../../supabase.js';
import { h, clear, toast, Icon, Tag, checkField, field, fmtDateTime } from '../ui.js';
import { tr, trf } from '../i18n.js';   // I18N_COVERAGE_V1 — переводим ПЕРВЫМ, подставляем ВТОРЫМ
// INPATIENT_ROLE_GATE_V1 — список ролей теперь ЧИТАЕТ и меню (permissions.js
// isModuleAllowed): он лежит там, где стоит гейт, и сюда возвращается тем же
// именем. До этого список существовал, был покрыт тестом — и не был подключён
// ни к чему: пункт меню открывался по одному ключу `beds`, который миграция 092
// выдала в том числе регистратуре.
import { INPATIENT_SCREEN_ROLES } from '../permissions.js';

// Кто открывает экран. Это очередь ОФОРМЛЕНИЯ, и держат её те, кто вправе
// оформить: старшая медсестра, главный врач, администратор
// ('discharging→discharged' в TRANSITION_ROLES). Обычной медсестры здесь нет —
// её работа кончается на койке; врача нет — он подал заявку и видит её судьбу в
// карте пациента (RPC очереди читает шире, чем этот экран показывает, и это
// намеренно: смотреть можно, оформлять — нет).
export const DISCHARGE_ROLES = INPATIENT_SCREEN_ROLES.discharge;

/**
 * Роли считаются ПО ОБЪЕДИНЕНИЮ основной и дополнительных — так же, как их
 * считает сервер (roles.js effectiveRoles). Старшая медсестра остаётся
 * медсестрой, главный врач — врачом: обе надстройки живут в extra_roles.
 */
export function canSeeDischarge(user) {
  if (!user || !user.role) return false;
  const extra = Array.isArray(user.extra_roles) ? user.extra_roles : [];
  return [user.role, ...extra].some((r) => DISCHARGE_ROLES.includes(r));
}

// Исход госпитализации словами. Ключ — код из миграции 097; порядок тот же, что
// на сервере (DISCHARGE_OUTCOMES).
const OUTCOME_TITLE = {
  home:     'Выписан домой',
  transfer: 'Переведён в другое учреждение',
  refuse:   'Отказ от лечения',
  death:    'Летальный исход',
};

// Те же четыре кода и в том же порядке, что у сервера (DISCHARGE_OUTCOMES в
// rpc/inpatient.js и CHECK миграции 097). Список ЭКСПОРТИРУЕТСЯ, потому что
// исход спрашивают в ДВУХ местах: здесь его показывают, а в карте
// госпитализации (views/admission-modal.js) его выбирает врач, подавая заявку.
// Вторая копия списка означала бы, что один экран знает исход, которого не
// знает другой, — и расходятся такие копии молча.
export const DISCHARGE_OUTCOMES = Object.freeze(Object.keys(OUTCOME_TITLE));

/** Подпись исхода. Заявка без исхода невозможна, но строка не должна пустеть. */
export function outcomeTitle(code) {
  return OUTCOME_TITLE[code] ? tr(OUTCOME_TITLE[code]) : tr('Исход не указан');
}

/** Деньги — как везде в программе: разряды пробелом и валюта словом. */
export function money(n) {
  return (Math.round(Number(n) || 0)).toLocaleString('ru-RU') + ' ' + tr('сум');
}

/**
 * Долг ли это. Порог в копейку, а не `> 0`: сумма приходит после округления до
 * двух знаков, и остаток вида 0.004 — это не долг, а арифметика.
 */
export function hasDebt(balance) {
  return !!balance && Number(balance.balance) > 0.005;
}

/**
 * Из чего сложился остаток — тремя строками, а не одним числом. Человек,
 * который ставит подпись под долгом, обязан видеть, ЧТО он подписывает:
 * «не выставлено» и «выставлено, но не оплачено» — разные разговоры с кассой.
 */
export function balanceLines(balance) {
  if (!balance) return [];
  const out = [{ label: tr('Начислено, не выставлено'), value: money(balance.unbilled) }];
  if (balance.invoice_count) {
    out.push({ label: tr('Выставлено счетами'), value: money(balance.invoiced) });
    out.push({ label: tr('Оплачено'), value: money(balance.paid) });
  }
  return out;
}

/**
 * ЧЕГО ЭТО ЧИСЛО НЕ ПОКРЫВАЕТ — вслух. Показать границу честнее, чем выдать
 * ровную сумму, которой человек поверит целиком: приём в поликлинике во время
 * лежания в долг стационара не входит, и узнать об этом у кассы через день
 * хуже, чем прочитать здесь.
 */
export function excludeNotes(balance) {
  const ex = (balance && balance.excludes) || {};
  const out = [];
  if (ex.internal_lines) {
    out.push(trf('строки в учёте расходов: {count} на {amount}',
      { count: ex.internal_lines, amount: money(ex.internal_amount) }));
  }
  if (ex.void_invoices) {
    out.push(trf('аннулированные счета: {count}', { count: ex.void_invoices }));
  }
  out.push(tr('приёмы вне стационара и то, что ещё не внесено строкой'));
  return out;
}

/**
 * ACCOMMODATION_GAP_V1 — КОЙКО-ДНИ, ЗА КОТОРЫМИ НЕТ СТРОКИ.
 *
 * Долг под подписью считает `admissionBalance`, и считает он ЧЕСТНО — по
 * строкам `admission_services`. Но проживание становится такой строкой только
 * когда человек нажмёт «Внести проживание» (ACCOMMODATION_AS_SERVICE_V1): не
 * нажали — строки нет, и трёхсуточная госпитализация показывает здесь долг в
 * 25 000, пока 450 000 койко-дней нигде не числятся. Экран не может это
 * посчитать сам (ставка, режим палаты и уже выставленные сутки — работа
 * сервера), но обязан НАЗВАТЬ пропажу: `accommodation_state` отдаёт срок
 * (stay_units), выставленное (invoiced.units) и открытую строку (billed).
 * Разница между ними — сутки, за которые не выставят никогда, если промолчать
 * сейчас.
 *
 * Возвращает null, когда называть нечего: срок покрыт строками, или ставка
 * нулевая (бесплатная койка — это решение клиники, а не пропажа).
 */
export function accommodationGap(state) {
  if (!state) return null;
  const stay = Number(state.stay_units) || 0;
  const invoiced = Number(state.invoiced && state.invoiced.units) || 0;
  const open = Number(state.billed && state.billed.units) || 0;
  const units = Math.max(0, stay - invoiced - open);
  if (units <= 0) return null;
  const cur = state.current || {};
  const rate = Number(cur.rate) || 0;
  if (rate <= 0) return null;
  const mode = cur.mode === 'hourly' ? 'hourly' : 'daily';
  return { units, rate, mode, amount: Math.round(units * rate) };
}

/** Пропажа словами: сколько суток и на какую сумму. Пусто — значит, всё внесено. */
export function accommodationWarning(gap) {
  if (!gap) return '';
  return trf('Проживание не внесено: {units} {unit} на {amount} — эта сумма в остаток не вошла.', {
    units: gap.units,
    unit: gap.mode === 'hourly' ? tr('ч.') : tr('сут.'),
    amount: money(gap.amount),
  });
}

/**
 * V3120_FIX — пропажа проживания по строке очереди. Сервер присылает её сам
 * (admission_discharge_queue → accommodation_gap: сутки и сумма с учётом
 * скидки и переводов); расчёт из accommodation_state — только для сервера
 * старше этой правки.
 */
export function rowGap(row, state) {
  const g = row && row.accommodation_gap;
  if (g && typeof g === 'object') {
    const amount = Math.round(Number(g.amount) || 0);
    const units = Number(g.units) || 0;
    if (amount <= 0 || units <= 0) return null;
    return { units, amount, mode: g.mode === 'hourly' ? 'hourly' : 'daily' };
  }
  return accommodationGap(state);
}

/**
 * V3120_FIX — сумма под подписью. Выписка с долгом ДОНАЧИСЛЯЕТ проживание до
 * времени выписки (сервер, admissionDischargeFinalize), поэтому у должника
 * пропажа входит в число, которое он подписывает. Без долга проживание само не
 * выставляется, и число — просто остаток.
 */
export function owedTotal(row, gap) {
  const base = Number(row && row.balance && row.balance.balance) || 0;
  return hasDebt(row && row.balance) && gap ? base + (Number(gap.amount) || 0) : base;
}

/** Деньги на депозите пациента, которыми можно закрыть остаток. */
export function depositBalance(row) {
  const v = Number(row && row.deposit_balance) || 0;
  return v > 0.005 ? v : 0;
}

/** CASHBACK_LIMIT_V1 — сколько из остатка баланс закроет сейчас: кэшбэк — в пределах правила (считает сервер). */
export function depositSpendable(row, owed) {
  const can = row && row.deposit_spendable != null ? Number(row.deposit_spendable) || 0 : depositBalance(row);
  return Math.max(0, Math.min(can, Number(owed) || 0));
}

/**
 * Оплатить с баланса проводит касса (record_payment — admin / cashier), и
 * кнопку видит только она: старшей медсестре кнопка, которой сервер откажет,
 * хуже её отсутствия.
 */
export function canPayFromDeposit(user) {
  if (!user) return false;
  const roles = [user.role, ...(Array.isArray(user.extra_roles) ? user.extra_roles : [])];
  return roles.some((r) => r === 'admin' || r === 'cashier');
}

/** Сколько списать с баланса по каждому открытому счёту — по порядку, пока хватает. */
export function walletPlan(invoices, balance) {
  let left = Math.max(0, Number(balance) || 0);
  const out = [];
  for (const inv of invoices || []) {
    if (left <= 0.005) break;
    const due = Math.round((Number(inv.balance) || 0) * 100) / 100;
    if (due <= 0) continue;
    const amount = Math.round(Math.min(due, left) * 100) / 100;
    out.push({ invoice_id: inv.id, amount });
    left = Math.round((left - amount) * 100) / 100;
  }
  return out;
}

function actor(ctx) {
  if (ctx && ctx.user) return ctx.user;
  try { return (typeof window !== 'undefined' && window.easymed && window.easymed.state && window.easymed.state.user) || null; }
  catch (e) { return null; }
}

/** Палата и койка одной подписью; пациент без койки из списка не исчезает. */
export function placeTitle(row) {
  const ward = (row && row.ward_name) || tr('Без палаты');
  return row && row.bed_code ? ward + ' · ' + row.bed_code : ward;
}

/**
 * «Сейчас» в том виде, какой понимает <input type="datetime-local">. Время
 * МЕСТНОЕ: медсестра пишет то, что на часах у поста, а не UTC.
 */
export function nowLocalInput(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
    + `T${p(now.getHours())}:${p(now.getMinutes())}`;
}

/**
 * Местное время из поля → то, что хранит база (UTC, 'YYYY-MM-DDTHH:MM:SSZ').
 * Пустое поле — null: «время не указали», и тогда сервер поставит своё.
 */
export function localToUtcIso(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19) + 'Z';
}

/**
 * Можно ли нажать «Оформить выписку».
 *
 * ДОЛГ НЕ ЗАПРЕЩАЕТ ВЫПИСКУ — он требует подписи. Кнопка гаснет ровно до
 * галочки «Долг согласован», и это единственное, что её гасит: ни незакрытый
 * лист назначений, ни невыданные документы выписку не держат (план: «деньги и
 * документы предупреждают, но пускают»).
 */
export function canSubmit(row, form) {
  if (!row) return false;
  return !hasDebt(row.balance) || !!(form && form.debt_ack);
}

export async function renderDischarge(root, ctx = {}) {
  // ACCOMMODATION_GAP_V1 — расчёт проживания по каждой строке очереди:
  // admission_id → ответ accommodation_state.
  const state = { wardId: '', wards: [], rows: [], can: {}, loading: true, status: 'loading', accommodation: new Map() };

  const wrap = h('div', { class: 'fade-in dq' });
  root.appendChild(wrap);

  // Заголовок раздела снимает оболочка (ONE_NAME_PER_SCREEN_V1); подзаголовок
  // остаётся — он объясняет, что оформление делает с койкой.
  // SECTION_HERO_V1 — шапка раздела — тёмный баннер клинических разделов.
  // INPATIENT_NO_SUBTITLE_V1 (2026-11-21, владелец: «remove such text and use space smartly») — без подзаголовка.
  // CLINIC_NO_BANNER_V1 (2026-11-21, владелец со снимком баннера «Порционника»:
  // «remove such place from порционник and выписки») — баннера с приветствием,
  // датой и часами больше нет: имя экрана — выбранный пункт левой колонки,
  // как у «Лаборатории» и «Процедур». Экран начинается сразу с работы.

  const wardSelect = h('select', null, h('option', { value: '' }, 'Все отделения'));
  const reloadBtn = h('button', { class: 'btn' }, Icon('Refresh'), tr('Обновить'));

  // ОДНО рабочее окно на весь экран: полоса фильтра и очередь внутри него,
  // строки разделены волосяной линией. Прежде здесь было две карточки с двумя
  // рамками и двумя тенями, и обе — без внутренних отступов.
  const bar = h('div', { class: 'dq-bar' },
    field('Отделение', wardSelect),
    h('div', { class: 'grow' }),
    reloadBtn);
  const body = h('div', { class: 'dq-body' });
  const win = h('div', { class: 'card dq-win' }, bar, body);
  wrap.appendChild(win);

  /** Состояние окна словом — по нему же его и проверяют (__tests__). */
  function setStatus(next) { state.status = next; win.setAttribute('data-state', next); }

  /** Пустое/загрузочное/ошибочное состояние — блок настоящего размера. */
  function note(icon, text) {
    return h('div', { class: 'dq-note' }, Icon(icon, { size: 22 }), h('p', { class: 'dq-note-t' }, text));
  }

  async function loadWards() {
    const { data } = await supabase.from('wards').select('id,name');
    state.wards = Array.isArray(data) ? data : [];
    for (const w of state.wards) wardSelect.appendChild(h('option', { value: String(w.id) }, w.name || ''));
  }

  // Расчёт проживания спрашивается ПО КАЖДОМУ, кого сегодня оформляют — очередь
  // выписки это несколько человек, а не отделение. Отказ не роняет экран:
  // выписку он не держит, он только называет пропажу.
  async function loadAccommodation() {
    const map = new Map();
    // V3120_FIX — сервер присылает пропажу в строке очереди; спрашивать
    // accommodation_state по каждому нужно только у сервера старше правки.
    await Promise.all(state.rows.filter((r) => !(r && r.accommodation_gap)).map(async (r) => {
      try {
        const { data } = await supabase.rpc('accommodation_state', { admission_id: r.admission_id });
        if (data && typeof data === 'object') map.set(r.admission_id, data);
      } catch (e) { /* без расчёта проживания экран работает, но пропажу не назовёт */ }
    }));
    state.accommodation = map;
  }

  /** Пропажа проживания по строке очереди — или null, если всё внесено. */
  function gapOf(row) {
    return rowGap(row, state.accommodation.get(row && row.admission_id));
  }

  async function loadCapabilities() {
    const { data } = await supabase.rpc('inpatient_capabilities', {});
    state.can = (data && data.can) || {};
  }

  async function load() {
    clear(body);
    setStatus('loading');
    body.appendChild(note('Clock', 'Загрузка…'));
    const args = {};
    if (state.wardId) args.ward_id = Number(state.wardId);
    const { data, error } = await supabase.rpc('admission_discharge_queue', args);
    clear(body);
    if (error || !data) {
      state.rows = [];
      setStatus('error');
      body.appendChild(note('Warning', 'Не удалось загрузить очередь выписок.'));
      return;
    }
    state.rows = Array.isArray(data.rows) ? data.rows : [];
    await loadAccommodation();
    render();
  }

  // ─── Очередь ──────────────────────────────────────────────────────────────
  //
  // ЧТО БЫЛО СЛОМАНО. Экран, как и порционник, ссылался на классы, которых в
  // CSS нет: `.table` (таблица очереди рисовалась голым <table> — без отбивок,
  // без шапки, без линеек), `.card-title`, `.field-label`, `.input`. Плюс
  // восемь колонок при 13.5px: имя, палата, врач, исход, дата, деньги,
  // назначения и кнопка — на любом ноутбуке это восемь узких столбиков, в
  // которых красное предупреждение о непосчитанном проживании ложилось третьей
  // строкой в самую тесную ячейку.
  //
  // Строка теперь отвечает на вопросы старшей медсестры В ПОРЯДКЕ, в каком она
  // их задаёт: кто → откуда и от кого → с каким исходом → чем это кончается
  // для денег → что нажать. Предупреждения (долг и невнесённое проживание) —
  // не ячейка таблицы, а ПОЛОСА во всю ширину строки: это текст безопасности,
  // и он обязан читаться раньше кнопки.
  function queueRow(r) {
    const debt = hasDebt(r.balance);
    const gap = gapOf(r);
    // Ровно ОДНО главное действие на строку — и ни одного, если сервер откажет.
    const act = state.can.discharge
      ? h('button', { class: 'btn btn-primary btn-sm', onclick: () => openFinalize(r) }, tr('Оформить выписку'))
      : h('span', { class: 'dq-nope' }, tr('Оформляет старшая медсестра'));

    const marks = h('div', { class: 'dq-marks' },
      Tag(outcomeTitle(r.discharge_outcome), { kind: r.discharge_outcome === 'death' ? 'crit' : '' }),
      r.discharge_destination ? h('span', { class: 'dq-dest' }, r.discharge_destination) : null,
      r.active_orders
        ? Tag(trf('идёт: {count}', { count: r.active_orders }), { kind: 'warn' })
        : Tag(tr('закрыт'), { kind: 'ok' }));

    const moneyLine = debt
      ? h('div', { class: 'dq-debt' }, Tag(money(owedTotal(r, gap)), { kind: 'warn' }))
      : h('div', { class: 'dq-debt is-clear' }, tr('Долга нет'));

    return h('article', { class: 'dq-row', 'data-owing': debt ? '1' : '0' },
      // ACCOMMODATION_GAP_V1 — пропажу видно В СТРОКЕ, а не только в окне
      // оформления: именно на это число человек смотрит, решая, отпускать ли.
      // В РАЗМЕТКЕ полоса стоит ПЕРВОЙ — до кнопки: экранный диктор и обход
      // клавиатурой идут по порядку узлов, и текст безопасности обязан быть
      // прочитан раньше действия. Глазами её видно полосой во всю ширину
      // строки под пациентом (сетка кладёт её во второй ряд).
      gap ? h('p', { class: 'dq-alert' }, Icon('Warning', { size: 15 }),
        h('span', null, accommodationWarning(gap))) : null,
      h('div', { class: 'dq-main' },
        h('div', { class: 'dq-who' },
          h('span', { class: 'dq-name' }, r.patient_name || '—'),
          r.admission_no ? h('span', { class: 'dq-no' }, r.admission_no) : null),
        h('div', { class: 'dq-facts' },
          h('span', { class: 'dq-fact' }, placeTitle(r)),
          h('span', { class: 'dq-fact dq-fact-soft' }, r.attending_name || '—'),
          h('span', { class: 'dq-fact dq-fact-soft' },
            r.discharge_requested_at ? fmtDateTime(r.discharge_requested_at) : '—')),
        marks),
      h('div', { class: 'dq-money' }, moneyLine),
      h('div', { class: 'dq-do' }, act));
  }

  function render() {
    clear(body);
    if (!state.rows.length) {
      setStatus('empty');
      body.appendChild(note('Check', 'Заявок на выписку нет — оформлять некого.'));
      return;
    }
    setStatus('queue');
    for (const r of state.rows) body.appendChild(queueRow(r));
  }

  // ─── Окно оформления ──────────────────────────────────────────────────────
  //
  // Порядок полей — порядок действий у поста: сперва КОГДА (это факт, и его
  // пишут первым), потом что осталось сделать, потом деньги, потом подпись.
  function openFinalize(row) {
    const form = {
      at: nowLocalInput(), close_orders: !!row.active_orders,
      bill_settled: false, docs_given: false, debt_ack: false, note: '',
    };
    const debt = hasDebt(row.balance);

    const atInput = h('input', { type: 'datetime-local', value: form.at });
    atInput.addEventListener('change', () => { form.at = atInput.value; });

    const closeOrders = h('input', { type: 'checkbox' });
    closeOrders.checked = form.close_orders;
    closeOrders.addEventListener('change', () => { form.close_orders = !!closeOrders.checked; });

    const billBox = h('input', { type: 'checkbox' });
    billBox.addEventListener('change', () => { form.bill_settled = !!billBox.checked; });
    const docsBox = h('input', { type: 'checkbox' });
    docsBox.addEventListener('change', () => { form.docs_given = !!docsBox.checked; });

    const noteInput = h('input', { placeholder: tr('Например: перевозка забрала в 15:40') });
    noteInput.addEventListener('input', () => { form.note = noteInput.value; });

    const ackBox = h('input', { type: 'checkbox' });
    const submitBtn = h('button', { class: 'btn btn-primary', type: 'button' }, tr('Оформить выписку'));
    const syncSubmit = () => { submitBtn.disabled = !canSubmit(row, form); };
    ackBox.addEventListener('change', () => { form.debt_ack = !!ackBox.checked; syncSubmit(); });

    const orderLine = row.active_orders
      ? checkField(trf('Закрыть оставшиеся назначения ({count}) с причиной «Выписка»', { count: row.active_orders }), closeOrders)
      : h('div', { class: 'dq-quiet' }, 'Лист назначений закрыт.');

    // ДЕНЬГИ ПРЕДУПРЕЖДАЮТ, А НЕ ЗАПРЕЩАЮТ. Блок с долгом объясняет сумму и
    // называет, чего в неё не вошло, — и просит подпись, а не оплату.
    //
    // Это ПАНЕЛЬ, а не вложенная карточка: окно в окне рисовало вторую рамку и
    // вторую тень внутри модального окна. Цвет — семантический --warn-*, а не
    // жёстко вписанная rgba, как было у блока проживания.
    const gap = gapOf(row);
    // V3120_FIX — у должника проживание войдёт в долг (сервер доначислит его до
    // времени выписки), поэтому оно стоит В СУММЕ под подписью отдельной
    // строкой, а не только предупреждением рядом.
    const sumLines = balanceLines(row.balance);
    if (debt && gap) sumLines.push({ label: tr('Проживание, будет внесено при выписке'), value: money(gap.amount) });
    const deposit = depositBalance(row);
    const overlayRef = { close: null };
    const payer = canPayFromDeposit(actor(ctx));
    // CASHBACK_LIMIT_V1 — «долга не будет» обещаем, только когда баланс закроет весь остаток.
    const owed = owedTotal(row, gap);
    const canPay = depositSpendable(row, owed);
    const depositBlock = debt && deposit
      ? h('div', { class: 'dq-block' },
          h('p', { class: 'dq-panel-p' }, canPay >= owed - 0.005
            ? trf('На балансе пациента: {amount}. Оплатите остаток с баланса до выписки — тогда долга не будет.', { amount: money(deposit) })
            : canPay > 0.005
              ? trf('На балансе пациента: {amount}. С баланса можно оплатить {sum}, остальное оплачивают в кассе или подтверждают как долг.', { amount: money(deposit), sum: money(canPay) })
              : tr('С баланса сейчас ничего списать нельзя: на нём только кэшбэк, а его предел по этой госпитализации исчерпан.')),
          !(canPay > 0.005) ? null : payer
            ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => payFromDeposit(row, overlayRef) }, tr('Оплатить с баланса'))
            : h('p', { class: 'dq-quiet' }, tr('Оплатить с баланса может касса.')))
      : null;
    const debtBlock = debt
      ? h('section', { class: 'dq-panel is-warn' },
          h('h3', { class: 'dq-panel-t' }, trf('Остаток по счёту: {amount}', { amount: money(owedTotal(row, gap)) })),
          h('dl', { class: 'dq-sums' },
            ...sumLines.flatMap((l) => [
              h('dt', null, l.label), h('dd', null, l.value)])),
          depositBlock,
          h('div', { class: 'dq-quiet dq-excl' }, 'В сумму не входит:'),
          h('ul', { class: 'dq-excl-list' },
            ...excludeNotes(row.balance).map((n) => h('li', null, n))),
          h('p', { class: 'dq-panel-p' }, 'Долг выписке не мешает — подтвердите, что он согласован.'),
          // DEBT_FLOW_V1 — что произойдёт с деньгами, сказано ДО подписи.
          h('p', { class: 'dq-quiet' }, 'Невыставленное соберётся в счёт, и все неоплаченные счета госпитализации станут долгом — касса увидит их в списке «Долг», карта пациента — красной меткой.'),
          checkField(tr('Долг согласован (гарантия / рассрочка)'), ackBox))
      : h('div', { class: 'dq-quiet' }, 'Долга по госпитализации нет.');

    // ACCOMMODATION_GAP_V1 — пропажа стоит В ОКНЕ ТОЖЕ, и НЕ внутри блока долга:
    // самый опасный случай — «долга нет» при трёх невыставленных койко-днях,
    // и как раз тогда блока долга на экране нет вовсе.
    const gapBlock = gap
      ? h('section', { class: 'dq-panel is-crit' },
          h('h3', { class: 'dq-panel-t' }, Icon('Warning', { size: 15 }), ' ', tr('Проживание не внесено в счёт')),
          h('p', { class: 'dq-panel-p' }, accommodationWarning(gap)),
          h('p', { class: 'dq-quiet' }, debt
            ? tr('При выписке с долгом проживание будет внесено до фактического времени выписки и войдёт в долг.')
            : tr('Внесите проживание в карте госпитализации — иначе за эти сутки клиника не выставит ничего.')))
      : null;

    const opened = modal(tr('Оформление выписки') + ' — ' + (row.patient_name || ''), 'Check', [
      field('Фактическое время выписки', atInput),
      h('div', { class: 'dq-quiet' }, outcomeTitle(row.discharge_outcome)
        + (row.discharge_destination ? ' · ' + row.discharge_destination : '')),
      row.discharge_recommendations
        ? h('div', { class: 'dq-block' },
            h('div', { class: 'dq-lab' }, 'Рекомендации'),
            h('div', { class: 'dq-quiet' }, row.discharge_recommendations))
        : null,
      h('div', { class: 'dq-lab dq-lab-sec' }, 'Перед выпиской'),
      orderLine,
      checkField(tr('Счёт закрыт'), billBox),
      checkField(tr('Документы выданы на руки'), docsBox),
      field('Примечание', noteInput),
      gapBlock,
      debtBlock,
    ], submitBtn, async () => {
      const { data, error } = await supabase.rpc('admission_discharge_finalize', {
        admission_id: row.admission_id,
        at: localToUtcIso(form.at),
        close_orders: !!form.close_orders,
        bill_settled: !!form.bill_settled,
        docs_given: !!form.docs_given,
        debt_ack: !!form.debt_ack,
        note: form.note || '',
      });
      if (error || !data) {
        toast((error && error.message) || tr('Не удалось оформить выписку.'), 'fail');
        return false;
      }
      // DEBT_FLOW_V1 — какие счета стали долгом, названо по номерам.
      const debts = Array.isArray(data.debt_invoices) ? data.debt_invoices : [];
      toast(debts.length
        ? trf('Выписка оформлена. Долгом отмечено: {list}. Койка отправлена на уборку.',
            { list: debts.map((i) => (i.invoice_number || ('#' + i.id)) + ' — ' + money(i.balance)).join(', ') })
        : tr('Выписка оформлена. Койка отправлена на уборку.'), 'ok');
      await load();
      return true;
    });
    overlayRef.close = opened.close;
    syncSubmit();
  }

  // V3120_FIX — «Оплатить с баланса»: сервер собирает всё начисленное в счёт
  // (admission_prepare_wallet_payment), а оплата идёт обычным record_payment
  // способом 'wallet' — та же касса, та же смена, тот же журнал баланса.
  async function payFromDeposit(row, overlayRef) {
    const prep = await supabase.rpc('admission_prepare_wallet_payment', { admission_id: row.admission_id });
    if (prep.error || !prep.data) {
      toast((prep.error && prep.error.message) || tr('Не удалось подготовить оплату с баланса.'), 'fail');
      return;
    }
    // CASHBACK_LIMIT_V1 — раскладку даёт сервер: он знает, сколько на балансе кэшбэка и сколько его можно потратить.
    const plan = prep.data.wallet_plan || walletPlan(prep.data.invoices, prep.data.deposit_balance);
    if (!plan.length) {
      toast(Number(prep.data.deposit_balance) > 0.005 && (prep.data.invoices || []).length
        ? tr('С баланса сейчас ничего списать нельзя: на нём только кэшбэк, а его предел по этой госпитализации исчерпан.')
        : tr('Оплачивать с баланса нечего.'), 'info');
      return;
    }
    let paid = 0;
    for (const step of plan) {
      const { error } = await supabase.rpc('record_payment', { invoice_id: step.invoice_id, amount: step.amount, method: 'wallet' });
      if (error) {
        toast((error && error.message) || tr('Не удалось оплатить с баланса.'), 'fail');
        break;
      }
      paid += step.amount;
    }
    if (paid > 0) toast(trf('С баланса оплачено: {amount}.', { amount: money(paid) }), 'ok');
    if (overlayRef && overlayRef.close) overlayRef.close();
    await load();
  }

  // Маленькое окно того же вида, что у остальных экранов (ward-beds.js):
  // подложка закрывает, крестик закрывает, кнопка действия — справа.
  function modal(title, icon, bodyEls, submitBtn, onSubmit) {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    submitBtn.addEventListener('click', async () => {
      const prev = submitBtn.textContent;
      submitBtn.disabled = true; submitBtn.textContent = tr('Выполняем…');
      let ok = false;
      try { ok = await onSubmit(); } catch (e) { toast((e && e.message) || tr('Не удалось оформить выписку.'), 'fail'); }
      if (ok) { close(); return; }
      submitBtn.disabled = false; submitBtn.textContent = prev;
    });
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '560px', maxWidth: 'calc(100vw - 32px)' } },
      h('header', { class: 'modal-head' },
        h('h2', null, Icon(icon, { size: 16 }), ' ', title),
        h('button', { class: 'modal-close', onclick: close }, '×')),
      h('div', { class: 'modal-body', style: { alignContent: 'start' } }, ...bodyEls.filter(Boolean)),
      h('footer', { class: 'modal-foot' },
        h('button', { class: 'btn', type: 'button', onclick: close }, tr('Отмена')),
        h('span', { class: 'grow' }), submitBtn)));
    document.body.appendChild(overlay);
    return { overlay, close };
  }

  wardSelect.addEventListener('change', () => { state.wardId = wardSelect.value; load(); });
  reloadBtn.addEventListener('click', () => load());

  await loadWards();
  await loadCapabilities();
  await load();
  return { state, reload: load, openFinalize };
}
