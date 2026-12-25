// LIS_MINDRAY_CODES_V1 — какая строка прибора ложится в какую строку бланка и
// когда проба лежит в лотке. Чистое правило: ни базы, ни записи. ingest.js
// спрашивает его и пишет то, что оно решило, — проверять надо правило, а не SQL.
//
// Mindray пишет OBX-3 как «6690-2^WBC^LN», переадресатор с лабораторного ПК —
// как «WBC^^99MRC». Подтверждённый device_code совпадает с компонентом 1 ИЛИ 2,
// без учёта регистра. Два прохода: сначала по коду, потом по имени, и только в
// строки бланка, которые ещё свободны. Поэтому совпадение по коду бьёт
// совпадение по имени, где бы ни стояли строки в сообщении; внутри одного
// прохода пишется первая по порядку сообщения. Сам спор исходом не прячется
// (ревью R6): второе окончательное значение для уже заполненной строки бланка
// названо «повтор», и проба лежит в лотке — какое из двух чисел верное, решает
// человек, а не порядок строк.
//
// D4 не меняется: неподтверждённое сопоставление не применяется никогда. Но
// значение, пришедшее для неподтверждённой строки, названо отдельно: человек
// положил этот код в бланк, и посмотреть на него должен человек.
//
// Лоток (решение владельца 2026-09-28): проба принята, когда заполнена каждая
// ПОДТВЕРЖДЁННАЯ строка бланка. Лишние строки прибора (режимы пробы,
// референсная группа, гистограммы) — справка в журнале, а не повод для клика.

const key = (s) => String(s == null ? '' : s).trim().toUpperCase();

// Ревью R11: числовая строка (NM) без единой цифры — «***», «----», «ERR» — так
// прибор пишет «не смог посчитать». Это не значение: в бланк не идёт (иначе
// стёрла бы черновик лаборанта и легла бы пустышкой под видом результата), а
// строка бланка «не пришла» с причиной. Значение с цифрой — «<0.01», «>1000»,
// «*6.1» — пишется как было: у него есть смысл, и его читает человек.
const noNumber = (obs, value) => key(obs.valueType) === 'NM' && !/\d/.test(value);

// LIS_DISCOVERY_FIX_V1 (ревью 2026-09-29) — одни звёздочки («*», «***») — не
// значение НИ У КАКОЙ строки, как пустое. R11 ловил только числовые (NM), а
// «не смог посчитать» прибор пишет звёздочками и в текстовых строках (ST):
// «***» ложилось в бланк, стирало черновик лаборанта и выглядело результатом.
// Звёздочка рядом с текстом («*6.1», «Positive*») — по-прежнему значение.
const onlyStars = (value) => /^\*+$/.test(value);

// LIS_VENDOR_EXACT_V1 (D5, D9) — провод велел строку не писать (wire.js
// obs.hold: «нет результата» Mindray, флаги прибора A1000). Это не значение:
// в бланк не идёт и набранное руками не стирает, строка бланка «не пришла» с
// причиной провода — и проба в лотке. Спором («повтор») с уже записанным
// значением такая строка не считается.
const held = (obs) => !!(obs && obs.hold);

/**
 * @param {Array<{code:string,name:string,codeRaw:string,value:string,status:string}>} observations  строки прибора
 * @param {Array<{id:number,name:string,device_code:string,device_code_confirmed:number}>} analytes  строки бланка в порядке бланка
 * @returns {{
 *   fills: Array<{obs:object, analyte:object}>,
 *   missing: Array<{analyte:object, reason:string}>,
 *   unconfirmed: object[],
 *   repeats: object[],
 *   unused: object[],
 * }}
 *   fills        — что писать в бланк;
 *   missing      — ВСЕ подтверждённые строки бланка без значения, в порядке бланка;
 *                  reason: '' | 'статус P' | 'пустое значение' | 'нет значения: ***' | 'нет числа: ----' | 'код уже у строки «…»';
 *   unconfirmed  — строки прибора, пришедшие для неподтверждённой строки бланка;
 *   repeats      — второе окончательное значение для уже заполненной строки бланка;
 *   unused       — строки прибора, которые ни к чему не относятся.
 */
export function planObservations(observations = [], analytes = []) {
  const confirmed = new Map();      // код → строка бланка (первая по порядку бланка)
  const expected = [];              // все подтверждённые строки бланка — каждая ждёт значения
  const unconfirmed = new Set();
  const why = new Map();            // строка бланка → почему значение не легло
  for (const a of analytes) {
    const k = key(a.device_code);
    if (!k) continue;
    if (!a.device_code_confirmed) { unconfirmed.add(k); continue; }
    expected.push(a);
    // Ревью R2: вторая подтверждённая строка с тем же кодом значения не получит
    // никогда — прибор шлёт его один раз, и оно ложится в первую. Раньше её не
    // было даже в «не пришли», и проба с пустой строкой считалась принятой.
    // Теперь она названа, и проба лежит в лотке: какую из двух строк кормит
    // этот код, решает человек (редактор панелей такое и сохранить не даёт).
    if (confirmed.has(k)) why.set(a, 'код уже у строки «' + confirmed.get(k).name + '»');
    else confirmed.set(k, a);
  }

  const filled = new Set();         // строки бланка, получившие значение
  const used = new Set();           // индексы строк прибора, уже отнесённых к строке бланка
  const fills = [];
  const repeats = [];               // второе значение для уже заполненной строки (ревью R6)

  for (const part of ['code', 'name']) {
    observations.forEach((obs, i) => {
      if (used.has(i)) return;
      const a = confirmed.get(key(obs[part]));
      if (!a) return;
      const status = key(obs.status) || 'F';
      const value = String(obs.value == null ? '' : obs.value).trim();
      if (filled.has(a)) {
        // Ревью R6: строка бланка уже получила значение, а пришло второе
        // окончательное. Записанным остаётся первое (проход по коду идёт
        // раньше прохода по имени), но спор — повод для лотка: молча выбрать
        // одно из двух чисел значило бы выдать пациенту, возможно, не то.
        // Предварительное (P), «не получено» (X), пустое и «без числа» (R11)
        // — не спор: «P, потом F» — законная пара, и такая строка остаётся
        // «не использована». Одни звёздочки (LIS_DISCOVERY_FIX_V1) — тоже.
        if (status === 'F' && value && !onlyStars(value) && !noNumber(obs, value) && !held(obs)) { used.add(i); repeats.push(obs); }
        return;
      }
      used.add(i);
      // Предварительный (P) и неполученный (X) в бланк не идут: лаборант
      // подтвердил бы число, которое прибор ещё сам не считает окончательным.
      if (status !== 'F') { if (!why.has(a)) why.set(a, 'статус ' + status); return; }
      // LIS_VENDOR_EXACT_V1 (D5, D9) — причина провода.
      if (held(obs)) { if (!why.has(a)) why.set(a, obs.hold); return; }
      // Пустое значение — не значение: оно не стирает набранное руками.
      if (!value) { if (!why.has(a)) why.set(a, 'пустое значение'); return; }
      // LIS_DISCOVERY_FIX_V1 — звёздочки раньше «нет числа»: у любой строки
      // одна и та же причина, в том числе у числовой.
      if (onlyStars(value)) { if (!why.has(a)) why.set(a, 'нет значения: ' + value); return; }
      if (noNumber(obs, value)) { if (!why.has(a)) why.set(a, 'нет числа: ' + value); return; }
      filled.add(a);
      fills.push({ obs, analyte: a });
    });
  }

  // Ревью R5 (правило 3 спецификации): совпадение с НЕподтверждённой строкой
  // бланка считается и тогда, когда строку прибора уже взяла подтверждённая.
  // «6690-2^WBC^LN» ложится в строку «WBC», но код «6690-2» человек положил в
  // другую строку и не подтвердил — посмотреть обязан человек. Раньше
  // проверялись только неиспользованные строки, и такая проба проходила молча.
  const unconfirmedHits = [];
  const unused = [];
  observations.forEach((obs, i) => {
    if (unconfirmed.has(key(obs.code)) || unconfirmed.has(key(obs.name))) unconfirmedHits.push(obs);
    else if (!used.has(i)) unused.push(obs);
  });

  const missing = expected
    .filter((a) => !filled.has(a))
    .map((a) => ({ analyte: a, reason: why.get(a) || '' }));

  // LIS_VENDOR_EXACT_V1 (D3) — taken: строки прибора, которые взяла подтверждённая
  // строка бланка (записана, «повтор» или «не пришла» с причиной). Нужно
  // planTube: что не взял ни один заказ пробирки — «не использованы».
  const taken = observations.filter((o, i) => used.has(i));
  return { fills, missing, unconfirmed: unconfirmedHits, repeats, unused, taken };
}

// ── LIS_VENDOR_EXACT_V1 (D3) — одна пробирка, несколько заказов визита ──────
// Решение владельца 2026-10-06, п. 2 (analyzer-research\fix\DECISIONS.md):
// «Заполнить все». Одна пробирка LAB- заполняет каждую лабораторную услугу того
// же визита: ТТГ, Т4 св. и Т3 св. — три услуги, одна пробирка. Раньше значения
// других услуг шли в «не использованы», а проба — «принята»: молча не
// записывалось ничего.
//
// Правило (чистое, без базы):
//   — заказ пробирки (X, первый в списке) берёт всё, что подтверждено в его
//     панели, — как раньше, и раньше всех;
//   — строка прибора, которую X не взял, идёт в тот заказ визита, где её код
//     подтверждён (tier 1 — открытые оплаченные заказы); у двух и больше таких
//     заказов — «неоднозначно»: не пишется никуда, проба в лотке (угадывать
//     нельзя);
//   — не нашлось открытого — заказ, который принять не может (tier 2: не
//     оплачен или уже выдан), — только чтобы сказать человеку, почему не
//     записано;
//   — код у других заказов только не подтверждён — их «не подтверждено» (D4);
//   — остальное — «не использованы».
// Совпадение кода — как у planObservations: компонент 1 или 2 поля OBX-3, без
// учёта регистра.

const codeOf = (a) => key(a.device_code);
/** У строк бланка есть подтверждённый (или неподтверждённый) код этой строки прибора. */
const hits = (analytes, obs, confirmed) => analytes.some((a) => !!a.device_code_confirmed === confirmed && codeOf(a)
  && (codeOf(a) === key(obs.code) || (key(obs.name) !== '' && codeOf(a) === key(obs.name))));

/**
 * @param {object[]} observations  строки прибора
 * @param {Array<{analytes:object[], tier?:number}>} orders  первым — заказ пробирки (X),
 *        дальше — другие заказы визита: tier 1 — открытые, tier 2 — принять не могут
 * @returns {{plans: object[], routed: object[][], involved: boolean[], ambiguous: Array<{obs:object, orders:number[]}>, unused: object[]}}
 *   plans[i]    — planObservations для orders[i]: у X — по всем строкам сообщения,
 *                 у прочих — по доставшимся им;
 *   routed[i]   — строки прибора, доставшиеся orders[i] (у X — все: X берёт первым);
 *   involved[i] — заказу досталась хоть одна строка прибора (своя или «не подтверждено»);
 *   ambiguous   — код подтверждён у двух и больше заказов (не X): номера заказов в списке;
 *   unused      — строки прибора, которых не взял никто.
 */
export function planTube(observations = [], orders = []) {
  const ambiguous = [];
  if (!orders.length) return { plans: [], routed: [], involved: [], ambiguous, unused: [...observations] };
  const x = planObservations(observations, orders[0].analytes || []);
  const assigned = orders.map(() => []);
  const unconfirmedX = new Set(x.unconfirmed);
  for (const obs of observations) {
    if (hits(orders[0].analytes || [], obs, true)) continue;   // код X — его, взят или нет
    let placed = false;
    for (const tier of [1, 2]) {
      const to = [];
      orders.forEach((o, i) => { if (i > 0 && (o.tier || 1) === tier && hits(o.analytes || [], obs, true)) to.push(i); });
      if (to.length === 1) { assigned[to[0]].push(obs); placed = true; break; }
      if (to.length > 1) { ambiguous.push({ obs, orders: to }); placed = true; break; }
    }
    if (placed || unconfirmedX.has(obs)) continue;
    // Подтверждён нигде, но у другого заказа визита код стоит неподтверждённым:
    // его «не подтверждено» — посмотреть обязан человек (D4).
    orders.forEach((o, i) => { if (i > 0 && hits(o.analytes || [], obs, false)) assigned[i].push(obs); });
  }
  const plans = orders.map((o, i) => (i === 0 ? x : planObservations(assigned[i], o.analytes || [])));
  const involved = plans.map((p, i) => (i === 0 ? x.taken.length > 0 || x.unconfirmed.length > 0 : assigned[i].length > 0));
  const seen = new Set(ambiguous.map((a) => a.obs));
  for (const p of plans) for (const o of [...p.taken, ...p.unconfirmed]) seen.add(o);
  const routed = assigned.map((a, i) => (i === 0 ? [...observations] : a));
  return { plans, routed, involved, ambiguous, unused: observations.filter((o) => !seen.has(o)) };
}

// Журнал читает человек в лотке: полсотни кодов гистограмм и режимов в одной
// ячейке не читаются. Сырое сообщение хранится целиком (инвариант 2).
const LIST_CAP = 15;
const list = (items) => items.length > LIST_CAP
  ? items.slice(0, LIST_CAP).join(', ') + ' и ещё ' + (items.length - LIST_CAP)
  : items.join(', ');
// Строка прибора в журнале — целиком, как пришла («6690-2^WBC^LN»). Пустой
// OBX-3 (ревью R7) назван словами: пустое место между запятыми человек
// прочитать не может, а сырое сообщение всё равно лежит целиком.
// LIS_REAL_ANALYZERS_V1_SERIES — и подпись прибора рядом, если провод её даёт
// (wire.js label: BS-200 — имя теста из OBX-4, Autobio — имя позиции,
// переадресатор — OBX-4): «2 (GLU)», а не голый номер теста. Только показ; у
// прежних проводов подписи нет, и журнал прежний.
const label = (o) => (o.codeRaw || o.code || '(без кода)') + (o.label ? ' (' + o.label + ')' : '');
const missingText = (missing) => 'не пришли: ' + list(missing.map(({ analyte: a, reason }) =>
  a.name + ' (' + String(a.device_code).trim() + (reason ? ', ' + reason : '') + ')'));

/**
 * LIS_VENDOR_EXACT_V1 (N1) — повтор у прибора без серии: новое сообщение меняет
 * значение прибора, уже записанное в черновик заказа. Ничего не пишется — в
 * лоток; «Привязать» принимает новые значения (приём с номером человека пишет;
 * LIS_HELD_ATTACH_V1 — и скан этикетки той же пробирки: acceptedChangeText ниже).
 * @param {Array<{analyte:object, was:string, now:string}>} changes
 */
export function heldChangeText(changes) {
  return 'повтор: значения отличаются от уже записанных (' + list(changes.map((c) => c.analyte.name + ' ' + c.was + ' → ' + c.now))
    + ') — проверьте пробу; принять новые значения — «Привязать»';
}

/**
 * LIS_HELD_ATTACH_V1 — «повтор» (N1) принят: человек нажал «Привязать» у строки лотка,
 * которую держал «повтор», и отсканировал этикетку той же пробирки — значения заменены.
 * В журнале — что на что, как в строке «повтор»: иначе замена была бы молчаливой.
 * @param {Array<{analyte:object, was:string, now:string}>} changes
 */
export function acceptedChangeText(changes) {
  return 'повтор принят («Привязать»): значения заменены (' + list(changes.map((c) => c.analyte.name + ' ' + c.was + ' → ' + c.now)) + ')';
}

/**
 * LAB_RERUN_V1 (решение владельца 2026-12-25) — результат повтора, который лаборатория заказала
 * «Повторить»: прежние значения заменены без «повтора» (N1). В журнале — что на что, как у
 * acceptedChangeText; совпало всё — так и сказано (значения записаны заново: отметка повтора
 * снимается по значениям прибора после неё).
 * @param {Array<{analyte:{name:string}, was:string|string[], now:string}>} changes  изменившиеся
 */
export function requestedChangeText(changes) {
  if (!changes.length) return 'повтор по запросу: значения те же';
  return 'повтор по запросу: ' + list(changes.map((c) => c.analyte.name + ' ' + [].concat(c.was).join(', ') + ' → ' + c.now));
}

/**
 * LIS_VENDOR_EXACT_V1 (D3) — «неоднозначно»: код подтверждён у нескольких
 * заказов визита; значение не записано никуда.
 * @param {Array<{obs:object, orders:number[]}>} items  orders — номера заказов
 */
export function ambiguousText(items) {
  return 'неоднозначно: ' + list(items.map((a) => label(a.obs) + ' — у заказов № ' + a.orders.join(', № ')))
    + ' — код подтверждён у нескольких услуг визита, значение не записано; «Привязать» к нужному заказу';
}

/** LIS_VENDOR_EXACT_V1 (D3) — «не использованы» строки прибора, которых не взял ни один заказ пробирки. */
export function unusedText(items) {
  return 'не использованы: ' + list(items.map(label));
}

/**
 * LIS_VENDOR_EXACT_V1 (N1) — то же значение, что уже записано прибором (прибор
 * не получил ACK и прислал снова): справка, не спор; в бланке не меняется ничего.
 * @param {Array<{obs:object}>} fills
 */
export function resentText(fills) {
  return 'повторная передача: ' + list(fills.map((f) => label(f.obs)));
}

/**
 * LIS_VENDOR_EXACT_V1 (D3) — статус и журнал сообщения, которое легло в
 * несколько заказов визита: по заказу — «заказ № N «услуга»: …», потом
 * «неоднозначно» и «не использованы» всего сообщения. Заказ один (тест другой
 * услуги у прибора «по тесту») — его журнал как есть: строка лотка при нём.
 *   — заказ уже выдан (superseded) — superseded: новое значение к выданному
 *     бланку смотрит человек (D7);
 *   — все заказы приняты, неоднозначного нет — applied;
 *   — иначе unmapped; pending — беда только в том, что серия заказов ещё идёт.
 * @param {Array<{orderId:number, name:string, status:string, detail:string, pending?:boolean}>} reports
 * @param {{ambiguous?: Array<{obs:object, orders:number[]}>, unused?: object[]}} [o]
 * @returns {{status:'applied'|'unmapped'|'superseded', detail:string, pending:boolean}}
 */
export function tubeOutcome(reports = [], { ambiguous = [], unused = [] } = {}) {
  const superseded = reports.some((r) => r.status === 'superseded');
  const bad = reports.filter((r) => r.status !== 'applied');
  const clean = reports.length > 0 && !bad.length && !ambiguous.length;
  const pending = !superseded && !ambiguous.length && bad.length > 0 && bad.every((r) => r.pending);
  const parts = reports.length === 1 && !ambiguous.length
    ? (reports[0].detail ? [reports[0].detail] : [])
    : reports.map((r) => 'заказ № ' + r.orderId + ' «' + r.name + '»: ' + (r.detail || 'принято'));
  if (ambiguous.length) parts.push(ambiguousText(ambiguous));
  if (unused.length) parts.push(unusedText(unused));
  return { status: superseded ? 'superseded' : clean ? 'applied' : 'unmapped', detail: parts.join('; '), pending };
}

/**
 * Статус сообщения и строка журнала.
 * LIS_VENDOR_EXACT_V1 — lead: части журнала первыми (N1 «повтор…»), info:
 * справка перед «не использованы» («повторная передача»). Статус они не меняют
 * — его решает приём.
 * @param {object} plan
 * @param {{lead?: string[], info?: string[]}} [extra]
 * @returns {{status:'applied'|'unmapped', detail:string}}
 */
export function outcome(plan, { lead = [], info = [] } = {}) {
  const done = plan.fills.length > 0 && !plan.missing.length && !plan.unconfirmed.length && !plan.repeats.length;
  const parts = [...lead];
  if (plan.missing.length) parts.push(missingText(plan.missing));
  if (plan.unconfirmed.length) parts.push('не подтверждено: ' + list(plan.unconfirmed.map(label)));
  if (plan.repeats.length) parts.push('повтор: ' + list(plan.repeats.map(label)));
  parts.push(...info);
  if (plan.unused.length) parts.push('не использованы: ' + list(plan.unused.map(label)));
  if (!plan.fills.length && !parts.length) parts.push('в сообщении нет результатов');
  return { status: done ? 'applied' : 'unmapped', detail: parts.join('; ') };
}

// ── LIS_REAL_ANALYZERS_V1_SERIES — по одному тесту в сообщении ──────────────
// (docs/specs/2026-10-01-lis-real-analyzers-design.md, раздел 3)
//
// BS-200 шлёт тест в сообщении (руководство, с. 5: «each ORU^R01 message
// transmits one test»), A1000 — в режиме «по тесту». По правилу одного
// сообщения каждое было бы «подтверждённая строка не пришла», и все легли бы в
// лоток, хотя бланк в итоге полон. Правило владельца (2026-09-28) то же —
// «когда бланк заполнен», — но для такого прибора бланк судится по СЕРИИ.
//
// Серия заказа — сообщения прибора той же модели по одному заказу за
// SERIES_WINDOW_MS, в которых легло хотя бы одно значение. Она пересчитывается
// из сырых сообщений (инвариант 2): ни новых колонок, ни состояния в памяти,
// которое потерялось бы при перезапуске. D4 не меняется: серия решает, когда
// бланк заполнен, а не что применять.
//
// LIS_REAL_ANALYZERS_V1 (ревью R2, пп. 5 и 6) — что судится по чему:
//   — «заполнено / не пришли» — по БЛАНКУ (written): строки, заполненные
//     раньше окна, заполнены. Окно скользило с каждым сообщением, и бланк,
//     полный по сообщениям в −61, −30 и 0 минут, ждал вечно;
//   — «повтор» — значение ТЕКУЩЕГО сообщения против значения прибора в бланке
//     ДО записи (before), в любом окне: тот же тест через 2 часа с другим
//     числом раньше молча менял черновик; то же значение — повторная передача;
//   — «не подтверждено», повтор внутри сообщения и «не использованы» — у
//     ТЕКУЩЕГО сообщения. Спор раннего сообщения остаётся в его строке лотка и
//     следующими не повторяется — и отклонённый человеком не всплывает.
// Окно — для числа сообщений серии и причин «не пришла».

/** Окно серии — 60 минут (решение владельца 2026-10-01, вопрос 4). */
export const SERIES_WINDOW_MS = 60 * 60 * 1000;

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R2, п. 9) — потолок серии: больше сообщений по
 * одному заказу за окно не пересчитывается (стоимость приёма росла квадратично
 * — 114 мс на сообщение при 5 000 и останов цикла событий). Сверх потолка —
 * лоток с причиной (ingest.js).
 */
export const SERIES_MAX_MESSAGES = 200;

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R3, п. 6) — бланк судится по значениям прибора,
 * записанным не раньше суток назад: глюкоза, ждущая с прошлого понедельника, и
 * сегодняшние мочевина и расчётный — разные прогоны, и «принято» здесь было бы
 * неправдой. Ждущие строки старше суток серия не переводит — на экране они
 * «серия не дошла до конца».
 */
export const SERIES_FORM_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Причина «не пришла» у строки, которую серия по пересчёту заполнила, но в
 * бланке её нет. Журнал лотка, как и прочие причины planObservations: читается
 * как есть, через словарь не идёт.
 */
const NOT_IN_BLANK = 'в бланк не записано';

/**
 * Значение для сравнения двух прогонов: «5.1» и « 5.1» — одно и то же.
 * LIS_REAL_ANALYZERS_V1 (ревью R3, п. 10) — и число без хвостовых нулей:
 * «390.10» и «390.1», «5.0» и «5» — одно число (A1000 пишет то так, то так).
 * Только для сравнения: в бланк значение идёт как пришло. Текст и «<0.10» —
 * как есть.
 * LIS_REAL_ANALYZERS_V1 (ревью R5, п. 4) — и десятичная запятая: прибор с
 * чужой локалью пишет «5,10» — это «5.1». Одна запятая между цифрами и ни
 * одной точки; «1,000» тем самым — единица (в числе HL7 разделителей тысяч нет).
 */
const valueKey = (v) => {
  const t = String(v == null ? '' : v).trim().replace(/^([-+]?\d+),(\d+)$/, '$1.$2');
  const m = /^([-+]?\d+)(?:\.(\d*?)0*)?$/.exec(t);
  if (!m) return t;
  return m[2] ? m[1] + '.' + m[2] : m[1];
};

/** LIS_REAL_ANALYZERS_V1 (ревью R3, п. 10) — два значения прибора — одно и то же (valueKey). */
export function sameValue(a, b) {
  return valueKey(a) === valueKey(b);
}

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R4, п. D) — спор «повтор» (planSeries changed)
 * структурой — для lab_device_messages.disputes: код поля бланка (как его
 * сравнивает приём — без регистра и пробелов) и два значения без хвостовых
 * нулей. По ней узнаётся спор, уже разобранный человеком, — не по тексту
 * журнала.
 */
export function disputeOf(c) {
  return { code: key(c.analyte.device_code), a: valueKey(c.was[0]), b: valueKey(c.now) };
}

/** Тот же спор: тот же код и те же два значения, в любом порядке. */
export function sameDispute(x, y) {
  if (!x || !y || key(x.code) !== key(y.code)) return false;
  const [xa, xb, ya, yb] = [x.a, x.b, y.a, y.b].map(valueKey);
  return (xa === ya && xb === yb) || (xa === yb && xb === ya);
}

/**
 * Общий план серии. Чистая функция: сообщения серии по порядку прихода
 * (последнее — текущее) и строки бланка в порядке бланка.
 *
 * @param {Array<object[]>} messages  строки прибора каждого сообщения серии
 * @param {object[]} analytes          строки бланка, как у planObservations
 * @param {{written?: Set<string>, before?: Map<string,string>}} [opts]
 *   written — имена строк бланка, где сейчас (после записи текущего) лежит
 *   значение прибора. По нему судится «заполнено»; строка, которую серия по
 *   пересчёту «заполнила», но которой в бланке нет (значение пришло, когда код
 *   ещё не был подтверждён, и по D4 не легло), — «не пришла» с причиной. Без
 *   written — по сообщениям серии (как в E7).
 *   before — значение прибора в бланке ДО текущего сообщения, по имени строки:
 *   против него судятся повтор и повторная передача. Без before — последнее
 *   значение строки по ранним сообщениям серии.
 * @returns {{
 *   count: number,
 *   filled: object[],
 *   missing: Array<{analyte:object, reason:string}>,
 *   unconfirmed: object[],
 *   repeats: object[],
 *   changed: Array<{obs:object, analyte:object, was:string[], now:string}>,
 *   resent: Array<{obs:object, analyte:object}>,
 *   unused: object[],
 * }}
 *   filled      — подтверждённые строки бланка со значением прибора;
 *   missing     — подтверждённые строки без него, с причинами, как у planObservations;
 *   unconfirmed — попадания текущего сообщения в неподтверждённые строки (правило 3, R5);
 *   repeats     — второе значение одной строки ВНУТРИ текущего сообщения (R6);
 *   changed     — повтор: текущее сообщение меняет значение прибора в бланке
 *                 («5.1», потом «5.4») — повторный прогон или разведение, какое
 *                 число верное, решает человек (R6); в бланке — новое (D6);
 *   resent      — то же значение по той же строке ещё раз: прибор не получил ACK
 *                 и прислал снова. Не спор — справка;
 *   unused      — «не использованы» текущего сообщения.
 */
export function planSeries(messages = [], analytes = [], opts = {}) {
  const plans = messages.map((obs) => planObservations(obs, analytes));
  const current = plans.length ? plans[plans.length - 1] : planObservations([], analytes);
  const union = new Set();          // строки бланка, заполненные хоть одним сообщением серии
  const reasons = new Map();        // строка бланка → последняя непустая причина «не пришла»
  for (const p of plans) {
    for (const { analyte } of p.fills) union.add(analyte);
    for (const { analyte, reason } of p.missing) if (reason) reasons.set(analyte, reason);
  }
  let before = opts.before instanceof Map ? opts.before : null;
  if (!before) {
    before = new Map();
    for (const p of plans.slice(0, -1)) for (const { obs, analyte } of p.fills) before.set(analyte.name, valueKey(obs.value));
  }

  const written = opts.written instanceof Set ? opts.written : null;
  const filled = [];
  const missing = [];
  for (const a of analytes) {
    if (!a.device_code_confirmed || !String(a.device_code == null ? '' : a.device_code).trim()) continue;
    if (written ? written.has(a.name) : union.has(a)) { filled.push(a); continue; }
    // Не заполнена — с причиной из того сообщения, где она была (статус P,
    // пустое, «нет числа», код у другой строки); пересчёт заполнил, а в бланке
    // нет — «в бланк не записано».
    missing.push({ analyte: a, reason: written && union.has(a) ? NOT_IN_BLANK : (reasons.get(a) || '') });
  }

  const changed = [];
  const resent = [];
  for (const { obs, analyte } of current.fills) {
    if (!before.has(analyte.name)) continue;
    // В журнал — как пришло; сравнение — без хвостовых нулей (R3, п. 10).
    const was = String(before.get(analyte.name) == null ? '' : before.get(analyte.name)).trim();
    const now = String(obs.value == null ? '' : obs.value).trim();
    if (sameValue(was, now)) resent.push({ obs, analyte });
    else changed.push({ obs, analyte, was: [was], now });
  }

  return {
    count: messages.length,
    filled,
    missing,
    unconfirmed: current.unconfirmed,
    repeats: current.repeats,
    changed,
    resent,
    unused: current.unused,
  };
}

const messagesWord = (n) => (n % 10 === 1 && n % 100 !== 11 ? 'сообщения' : 'сообщений');

/**
 * LIS_REAL_ANALYZERS_V1 (ревью R2, п. 6) — строка спора в журнале: «2 (GLU):
 * было 5.1, в бланке 5.4». По ней приём узнаёт спор, уже отклонённый
 * человеком, — тот же тест и те же два числа второй раз не поднимаются.
 */
export function changeText(c) {
  return label(c.obs) + ': было ' + c.was.join(', ') + ', в бланке ' + c.now;
}

/**
 * Статус ТЕКУЩЕГО сообщения серии и строка журнала (раздел 3, пп. 4–6).
 *   — серия чистая (не пришли = 0, не подтверждено = 0, повтор = 0): applied,
 *     «серия из N сообщений принята» (у серии из одного сообщения — ровно
 *     outcome одного сообщения: всё пришло одним сообщением, с. 23);
 *   — единственная беда — «не пришли»: unmapped, pending — серия ещё идёт
 *     (ingest.js ставит в начало SERIES_PENDING_PREFIX);
 *   — иначе (не подтверждено, повтор): unmapped без отметки «ждём» — обычная
 *     строка лотка.
 * Повторная передача и «не использованы» последнего сообщения — справка.
 * @returns {{status:'applied'|'unmapped', detail:string, pending:boolean}}
 */
export function seriesOutcome(s) {
  const disputed = s.unconfirmed.length > 0 || s.repeats.length > 0 || s.changed.length > 0;
  const clean = !disputed && !s.missing.length && s.filled.length > 0;
  const parts = [];
  if (clean && s.count > 1) parts.push('серия из ' + s.count + ' ' + messagesWord(s.count) + ' принята');
  if (s.missing.length) parts.push(missingText(s.missing));
  if (s.unconfirmed.length) parts.push('не подтверждено: ' + list(s.unconfirmed.map(label)));
  const disputes = [...s.repeats.map(label), ...s.changed.map(changeText)];
  if (disputes.length) parts.push('повтор: ' + list(disputes));
  if (s.resent.length) parts.push('повторная передача: ' + list(s.resent.map((r) => label(r.obs))));
  if (s.unused.length) parts.push('не использованы: ' + list(s.unused.map(label)));
  return { status: clean ? 'applied' : 'unmapped', detail: parts.join('; '), pending: !disputed && s.missing.length > 0 };
}
