// LAB_TUBE_LABEL_V1 (решение владельца 2026-11-02) — «Штрих-код» карточки очереди
// печатает этикетку на КАЖДУЮ пробирку визита, номер этикетки — самая старая
// строка пробирки, время — местное.
//
// Снимок владельца: тестовая клиника, визит 20, два счёта, в каждом «Анализ
// крови» + «Анализ мочи» (№ 28, 29 и № 31, 32). Кнопка печатала одну этикетку
// № 00000032 (моча второго счёта — самая новая строка) со временем 14:06 (UTC)
// вместо 19:06.
//
// Поддельный DOM и /api/db — те же, что в lab-card.test.mjs; плюс панели
// (lab_panels.device_id — какой прибор кормит услугу) и окно печати, которое
// запоминает написанный в него HTML.
//
// LAB_ONE_BARCODE_V1 (решение владельца 2026-11-07, п. 10) — «Штрих-код» печатает
// ОДИН номер на день визита (одну и ту же этикетку на каждую пробирку); этикетка
// строки («Печать этикетки», «Забор пробы») — номер строки, как прежде.
//
// LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24) — номер дня один на ПАЦИЕНТА
// (все его визиты этого дня в этом здании): обе карточки пациента показывают и печатают
// один номер, «Штрих-код» любой из них — копии на все его пробирки дня; значок строки
// «Печать этикетки» печатает тот же номер (D2; исключения — свои этикетки, строка не в
// пробирке и «возвраты не известны» — номер строки). Раздел в конце файла.
import { test } from 'node:test';
import assert from 'node:assert';

// Время на этикетке — местное. На Windows Node понимает только имя IANA
// («UZT-5» молча читается как UTC) — пояс задаётся до первого Date.
process.env.TZ = 'Asia/Tashkent';

class F{constructor(t){this.tagName=String(t).toUpperCase();this.style={};this.children=[];this.attrs={};this.className='';this._t='';this._l={};this.dataset={};this.value='';}
 appendChild(c){this.children.push(c);return c;} removeChild(c){const i=this.children.indexOf(c);if(i>-1)this.children.splice(i,1);return c;}
 get firstChild(){return this.children[0]||null;} replaceChildren(){this.children.length=0;}
 setAttribute(k,v){this.attrs[k]=String(v); if (k === 'value') this.value = String(v);} getAttribute(k){return this.attrs[k]??null;} hasAttribute(k){return k in this.attrs;}
 addEventListener(t,fn){(this._l[t]||(this._l[t]=[])).push(fn);} removeEventListener(){}
 dispatchEvent(e){for(const fn of this._l[e.type]||[])fn(e);return true;}
 click(){this.dispatchEvent({type:'click',currentTarget:this,preventDefault(){},stopPropagation(){}});}
 focus(){} blur(){} scrollTo(){} remove(){} select(){} closest(){return null;}
 querySelector(){return null;} querySelectorAll(){return [];}
 get textContent(){return this._t;} set textContent(v){this._t=String(v);this.children.length=0;}
 get classList(){const s=this;return{contains:c=>String(s.className).split(/\s+/).includes(c),add(){},remove(){},toggle(){}};}
 get isConnected(){return true;}}
class TX extends F{constructor(t){super('#text');this.nodeType=3;this._t=String(t);}}
function mk(t){
  const el = new F(t);
  if (el.tagName === 'TEMPLATE') {
    el.content = { firstChild: null };
    Object.defineProperty(el, 'innerHTML', { set(v) { const s = new F('svg'); s._t = String(v); el.content.firstChild = s; }, get() { return ''; } });
  }
  return el;
}
globalThis.Node=F; globalThis.Event=class{constructor(t,o){this.type=t;Object.assign(this,o||{});}};
const fakeBody = mk('body');
globalThis.document={createElement:mk,createElementNS:(_n,t)=>mk(t),createTextNode:t=>new TX(t),head:mk('head'),body:fakeBody,documentElement:mk('html'),addEventListener(){},removeEventListener(){},getElementById(){return null;}};

const store = new Map();
const fakeLocalStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); }, clear: () => store.clear(),
};
globalThis.localStorage = fakeLocalStorage;
fakeLocalStorage.setItem('admin.lang', 'ru');   // I18N_LOCALE_PIN_V1 — до импорта вида

// Окно печати этикеток: сколько открыто и что в него написано.
let printed = [];
let opened = 0;
globalThis.window = {
  location: { hostname: 'localhost' }, localStorage: fakeLocalStorage,
  addEventListener(){}, dispatchEvent(){ return true; },
  easymed: { state: { user: { id: 'u-1', full_name: 'Лаборант' } } },
  CLINIC: { id: 'c-1' },
  confirm: () => false,
  open: () => { opened++; return { document: { write(s) { printed.push(String(s)); }, close() {} } }; },
};
globalThis.confirm = () => false;
globalThis.alert = (m) => { throw new Error('alert: ' + m); };
globalThis.MutationObserver=class{observe(){}disconnect(){}};
globalThis.requestAnimationFrame=(fn)=>fn();
globalThis.history = { state: null, replaceState(){}, pushState(){} };
Object.defineProperty(globalThis, 'navigator', {
  configurable: true, writable: true,
  value: { clipboard: { writeText: async () => {} } },
});

const walk = (e, o = []) => { o.push(e); for (const c of e.children || []) walk(c, o); return o; };
const textOf = (el) => walk(el).map((n) => n._t || '').join('');
const hasClass = (n, c) => String(n.className || '').split(/\s+/).includes(c);
const byClass = (root, c) => walk(root).filter((n) => hasClass(n, c));
const buttons = (root) => walk(root).filter((n) => n.tagName === 'BUTTON');
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const SEARCH_WAIT = 560;   // ui.js SEARCH_DEBOUNCE_MS (500) — поиск очереди срабатывает после паузы ввода
const clean = (b) => textOf(b).replace(/<[^>]*>/g, '').trim();

let toastMsg = null;
const toastEl = mk('div');
Object.defineProperty(toastEl, 'textContent', {
  configurable: true, get() { return toastMsg; }, set(v) { toastMsg = String(v); },
});
document.getElementById = (id) => (id === 'toast' ? toastEl : null);

// --- поддельный /api/db ------------------------------------------------------
const PATIENT = { id: 'p-20', full_name: 'Тестов Пациент Тестович', mrn: 'P-26-00020', gender: 'female', date_of_birth: '1990-02-03' };
// Ревью U11, L6 — визит и строки заведены СЕГОДНЯ (местный полдень): пробирку старше
// 7 дней карточка не печатает, и тест с днём, вписанным в код, через неделю
// перестал бы печатать вовсе. Время забора (19:06) — по-прежнему своё, 2 ноября.
const TODAY_NOON = (() => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.toISOString(); })();
const daysAgoNoon = (n) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(12, 0, 0, 0); return d.toISOString(); };
const VISITS = [{ id: 20, visit_date: TODAY_NOON, patients: PATIENT }];
let VISIT_SERVICES = [];
let LAB_PANELS = [];
let LAB_RESULTS = [];   // К4 — результат у возвращённой строки
let REFUNDED = [];      // К4 — номера строк «услуга возвращена» (rpc refunded_lines)
function statusFilter(body) {
  for (const f of (body && body.filters) || []) if (f && f.col === 'status') return f;
  return null;
}
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const body = opts && opts.body ? JSON.parse(opts.body) : null;
  if (u.startsWith('/api/db')) {
    const table = body && body.table;
    let rows = {
      visit_services: VISIT_SERVICES, visits: VISITS, lab_results: LAB_RESULTS, admissions: [],
      lab_panels: LAB_PANELS, lab_panel_analytes: [], services: [],
      departments: [{ id: 'd-1', name: 'Лаборатория', kind: 'laboratory' }],
      service_types: [], doc_settings: [],
    }[table] || [];
    if (table === 'visit_services') {
      const f = statusFilter(body);
      if (f && f.op === 'in') rows = rows.filter((r) => f.val.includes(r.status));
      else if (f && f.op === 'eq') rows = rows.filter((r) => r.status === f.val);
    }
    return { ok: true, json: async () => ({ data: JSON.parse(JSON.stringify(rows)) }) };
  }
  if (u.startsWith('/api/rpc/refunded_lines')) return { ok: true, json: async () => ({ data: { line_ids: REFUNDED } }) };
  return { ok: true, json: async () => ({ data: null }) };
};

const { renderLaboratory } = await import('../views/laboratory.js');
const { setFullAccess } = await import('../permissions.js');
setFullAccess(true);

// --- фикстуры ---------------------------------------------------------------
const BLOOD = { name: 'Анализ крови', is_lab: 1, type: 'lab', specimen: null, tube_color: null, department_id: 'd-1' };
const URINE = { name: 'Анализ мочи', is_lab: 1, type: 'lab', specimen: null, tube_color: null, department_id: 'd-1' };
const line = (id, svc, status, extra = {}) => ({
  id, visit_id: 20, service_id: svc === BLOOD ? 40 : 41, status, sync_origin: null,
  created_at: TODAY_NOON, scheduled_at: null, sample_collected_at: null,
  services: svc, ...extra,
});
// Снимок владельца до забора: все четыре строки ждут забора.
const PHOTO_QUEUED = () => [
  line(32, URINE, 'queued'), line(31, BLOOD, 'queued'), line(29, URINE, 'queued'), line(28, BLOOD, 'queued'),
];
// В порядке очереди (новые первыми). № 28 уже взят в 14:06 UTC — 19:06 по Ташкенту.
const PHOTO = () => [
  line(32, URINE, 'queued'), line(31, BLOOD, 'queued'), line(29, URINE, 'queued'),
  line(28, BLOOD, 'collected', { sample_collected_at: '2026-11-02T14:06:00Z' }),
];
// Панель «Анализа крови» кормит BC-780 (lab_devices.id = 3); у мочи панели нет.
const PANELS = [{ id: 7, name: 'ОАК', code: '', service_id: 40, has_narrative: 0, device_id: 3 }];
// LAB_LATER_DRAW_V1 — «заведена до забора»: строки с этим временем назначены раньше, чем взяли пробу № 28
// (14:06 UTC 2 ноября) — одна пробирка с ней или повторный забор (M-2). Строка, заведённая позже забора
// (по умолчанию — сегодня в полдень), — поздний забор: своя этикетка. День строки — сегодня (день визита).
const MORNING = '2026-11-02T09:00:00Z';

async function mount(rows, { filter = null, panels = PANELS } = {}) {
  VISIT_SERVICES = rows;
  LAB_PANELS = panels;
  printed = []; opened = 0; toastMsg = null;
  fakeBody.children.length = 0;
  const root = mk('div');
  await renderLaboratory(root, { tabId: 't-1' });
  await tick();
  if (filter) {
    const chip = buttons(root).find((b) => textOf(b).startsWith(filter));
    assert.ok(chip, 'фильтр «' + filter + '» пропал из шапки очереди');
    chip.click();
    await tick();
  }
  const cards = byClass(root, 'lq-card');
  assert.strictEqual(cards.length, 1, 'ожидалась одна карточка, получено ' + cards.length);
  return cards[0];
}
const barcodeBtn = (c) => buttons(byClass(c, 'lq-do')[0]).find((b) => clean(b) === 'Штрих-код');
const labelsOf = (html) => html.split('<div class="lbl">').slice(1).map((part) => ({
  code: (/class="acc">№ (\d+)</.exec(part) || [])[1],
  date: (/class="date">([^<]*)</.exec(part) || [])[1],
  tests: (/class="tests">([^<]*)</.exec(part) || [])[1] || '',
}));

// ═══ Карточка: один номер на день визита, этикетка на каждую пробирку ═════════
// LAB_ONE_BARCODE_V1 (решение владельца 2026-11-07, п. 10) — «Штрих-код» печатает
// ОДИН номер (90000000 + самая старая открытая оплаченная строка дня) — одну и ту же
// этикетку столько раз, сколько у дня пробирок (lab-tube.js tubeGroups). Приём по
// этому номеру заполняет каждую строку дня, которую кормит прибор.

test('снимок владельца (до забора): «Штрих-код» — один номер дня (90000028) на каждый цвет пробирки, одним окном', async () => {
  const c = await mount(PHOTO_QUEUED());
  const btn = barcodeBtn(c);
  assert.ok(btn, 'кнопка «Штрих-код» пропала');
  assert.strictEqual(btn.getAttribute('title'), 'Один номер на все пробирки пациента за день — этикетка на каждый цвет пробирки');   // LAB_PATIENT_BARCODE_V1; LAB_LABEL_COPIES_V1
  btn.click();
  await tick();
  assert.strictEqual(opened, 1, 'этикетки визита — одним окном печати');
  const labels = labelsOf(printed[0]);
  // LAB_LABEL_COPIES_V1 — было три копии (по пробиркам правил: кровь и две «пробирки» мочи без материала); цвет
  // пробирки не задан ни у одной услуги — один цвет, одна копия.
  assert.deepStrictEqual(labels.map((l) => l.code), ['90000028'], 'цвет пробирки не задан ни у одной строки — одна копия номера');
  for (const l of labels) {
    assert.strictEqual(l.tests, 'Анализ крови, Анализ мочи');
    assert.match(l.date, /^\d\d\.\d\d\.\d{4}, \d\d:\d\d$/, 'проба не взята — время печати, числом');
  }
  assert.ok(printed[0].includes(PATIENT.full_name), 'на этикетке нет пациента');
});

// Ревью S3, M-2 — № 28 взята, а «Анализ крови» второго счёта (№ 31) ждёт: это
// второй забор того же анализа — его пробирке своя этикетка строки (00000031).
test('проба № 28 уже взята — номер дня прежний, копий по цветам пробирок; время — забора, местное (19:06)', async () => {
  const c = await mount(PHOTO());
  barcodeBtn(c).click();
  await tick();
  const labels = labelsOf(printed[0]);
  // LAB_LABEL_COPIES_V1 — копия номера дня одна (цвета не заданы; было три). № 31 — своя этикетка, как прежде
  // (LAB_LATER_DRAW_V1: заведён позже забора № 28 — поздний забор; номер тот же, 00000031).
  assert.deepStrictEqual(labels.map((l) => l.code), ['90000028', '00000031']);
  assert.strictEqual(labels[0].date, '02.11.2026, 19:06', 'забор в 14:06 UTC — на этикетке 19:06 по Ташкенту');
});

test('номер пробы на карточке — номер дня визита (как на этикетке), а не строки', async () => {
  const c = await mount(PHOTO());
  const acc = textOf(byClass(c, 'lq-acc')[0]);
  assert.ok(acc.includes('90000028'), acc);
  assert.ok(!acc.includes('LAB-0000'), acc);
});

test('добавили анализ до или после забора — номер дня тот же (90000028)', async () => {
  const c = await mount([line(35, BLOOD, 'queued'), ...PHOTO_QUEUED()]);
  barcodeBtn(c).click();
  await tick();
  assert.deepStrictEqual([...new Set(labelsOf(printed[0]).map((l) => l.code))], ['90000028']);
  const after = await mount([line(35, BLOOD, 'queued'), ...PHOTO()]);
  barcodeBtn(after).click();
  await tick();
  // Ревью S3, M-2 — после забора № 28 ждущая кровь (№ 31, 35) — второй забор: своя этикетка строки.
  assert.deepStrictEqual([...new Set(labelsOf(printed[0]).map((l) => l.code))], ['90000028', '00000031']);
});

test('номер не зависит от вкладки: под «Проба взята» видна одна строка, номер и копии — те же', async () => {
  // LAB_STATUS_TICKS_V1 — взятая проба теперь в своей вкладке «Проба взята» (была внутри «В работе»).
  const c = await mount(PHOTO(), { filter: 'Проба взята' });
  assert.strictEqual(byClass(c, 'lq-item').length, 1, 'под «Проба взята» — только взятая проба № 28');
  barcodeBtn(c).click();
  await tick();
  assert.deepStrictEqual(labelsOf(printed[0]).map((l) => l.code), ['90000028', '00000031']);   // LAB_LABEL_COPIES_V1 — одна копия (было три); № 31 — поздний забор
});

test('панель без прибора — номер дня тот же, копий по цветам пробирок; выданный визит — этикеток нет', async () => {
  const c = await mount(PHOTO(), { panels: [] });
  barcodeBtn(c).click();
  await tick();
  assert.deepStrictEqual(labelsOf(printed[0]).map((l) => l.code), ['90000028'], 'LAB_LABEL_COPIES_V1 — цвета не заданы: одна копия (было четыре)');

  const done = await mount([line(28, BLOOD, 'completed', { sample_collected_at: '2026-11-02T14:06:00Z' })], { filter: 'Все' });
  assert.ok(!barcodeBtn(done), 'открытых пробирок нет — клеить нечего');
});

test('К4: строка «услуга возвращена» номер дня не даёт — номер даёт следующая открытая строка (90000029)', async () => {
  // № 28: результат внесён, потом касса вернула деньги — строка видна с пометкой, но номера дня она не даёт.
  REFUNDED = [28];
  LAB_RESULTS = [{ id: 1, visit_service_id: 28, parameter: 'Лейкоциты', value: '6.2', unit: '', flag: 'normal', notes: null, entered_at: '2026-11-02T14:30:00Z' }];
  try {
    const c = await mount([line(32, URINE, 'queued'), line(31, BLOOD, 'queued'), line(29, URINE, 'queued'),
      line(28, BLOOD, 'resulted', { sample_collected_at: '2026-11-02T14:06:00Z' })]);
    assert.strictEqual(byClass(c, 'lq-refunded').length, 1, 'возвращённая строка с результатом видна с пометкой');
    barcodeBtn(c).click();
    await tick();
    // Ревью R6 (D-R6-3) — было ['90000029']: забор возвращённой № 28 (14:06) — факт, кровь № 31 заведена позже
    // (TODAY_NOON) на тот же прибор — поздний забор, своя этикетка. Номер дня по-прежнему не от № 28.
    assert.deepStrictEqual(labelsOf(printed[0]).map((l) => l.code), ['90000029', '00000031'], 'LAB_LABEL_COPIES_V1 — цвета не заданы: одна копия (было три)');
  } finally {
    REFUNDED = [];
    LAB_RESULTS = [];
  }
});

test('скан этикетки дня в поиске очереди находит визит', async () => {
  VISIT_SERVICES = PHOTO();
  LAB_PANELS = PANELS;
  const root = mk('div');
  await renderLaboratory(root, { tabId: 't-1' });
  await tick();
  const search = walk(root).find((n) => n.tagName === 'INPUT' && (n.attrs.type === 'search' || /Поиск|поиск/.test(n.attrs.placeholder || '')));
  assert.ok(search, 'нет поля поиска');
  search.value = '90000028';
  search.dispatchEvent({ type: 'input', target: search, currentTarget: search });
  await tick(SEARCH_WAIT);   // LAB_PATIENT_BARCODE_V1 — поиск срабатывает после паузы ввода (было tick(): перерисовки не ждали)
  assert.strictEqual(byClass(root, 'lq-card').length, 1, 'карточка визита по номеру дня');
});

// ═══ Строка: «Печать этикетки» и «Проба взята» ═════════════════════════════

// LAB_PATIENT_BARCODE_V1 (D2) — было: номер самой строки (00000028) и её анализ. Решение
// владельца 2026-12-24: значок строки печатает тот же номер, что «Штрих-код» карточки, —
// ту же этикетку дня (её анализы и время забора).
test('«Печать этикетки» строки — номер дня (как «Штрих-код»), местное время забора, анализы этикетки дня', async () => {
  const c = await mount(PHOTO());
  const item = byClass(c, 'lq-item').find((n) => buttons(n).some((b) => b.getAttribute('title') === 'Печать этикетки'));
  assert.ok(item, 'у взятой пробы нет «Печать этикетки»');
  buttons(item).find((b) => b.getAttribute('title') === 'Печать этикетки').click();
  await tick();
  assert.strictEqual(opened, 1);
  assert.deepStrictEqual(labelsOf(printed[0]), [{ code: '90000028', date: '02.11.2026, 19:06', tests: 'Анализ крови, Анализ мочи' }]);
});

// LAB_STATUS_TICKS_V1 — окна «Забор пробы» больше нет: «Проба взята» на строке — сразу, и у
// взятой строки появляется её «Печать этикетки» — местное время взятия.
// LAB_PATIENT_BARCODE_V1 (D2) — было: номер строки (00000031). Теперь № 31 взята — она в
// пробирке № 28 (та же кровь того же прибора, обе взяты), и значок печатает номер дня.
test('«Проба взята» на строке → «Печать этикетки» строки: номер дня, анализы этикетки, время — местное, числом', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    if (String(url).startsWith('/api/db') && body && body.table === 'visit_services' && body.op === 'update') {
      const f = (body.filters || []).find((x) => x && x.col === 'id');
      const ids = f ? (f.op === 'in' ? f.val : [f.val]).map(Number) : [];
      for (const r of VISIT_SERVICES) if (ids.includes(Number(r.id))) Object.assign(r, body.values);
      return { ok: true, json: async () => ({ data: [] }) };
    }
    return saved(url, opts);
  };
  try {
    // LAB_LATER_DRAW_V1 — строки заведены до забора № 28: № 31 — та же пробирка, когда её тоже взяли. Заведённая
    // позже забора была бы поздним забором со своей этикеткой (тест «поздний забор» ниже).
    VISIT_SERVICES = PHOTO().map((r) => ({ ...r, created_at: MORNING })); LAB_PANELS = PANELS; printed = []; opened = 0;
    const root = mk('div');
    await renderLaboratory(root, { tabId: 't-1' });
    await tick();
    const row31 = () => byClass(root, 'lq-item').find((n) => n.getAttribute('data-vs') === '31');
    assert.strictEqual(row31() && row31().getAttribute('data-status'), 'queued');
    const take = buttons(row31()).find((b) => clean(b) === 'Проба взята');
    assert.ok(take, 'у ждущей строки крови № 31 нет «Проба взята»');
    take.click();
    await tick(80);
    const item = row31();
    assert.strictEqual(item && item.getAttribute('data-status'), 'collected', '№ 31 не перешла в «Проба взята»');
    const pr = item && buttons(item).find((b) => b.getAttribute('title') === 'Печать этикетки');
    assert.ok(pr, 'у взятой строки № 31 нет «Печать этикетки»');
    pr.click();
    await tick();
    assert.strictEqual(opened, 1, 'этикетка не напечатана');
    const [l] = labelsOf(printed[0]);
    assert.strictEqual(l.code, '90000028', 'LAB_PATIENT_BARCODE_V1 (D2) — номер дня, а не строки № 31');
    assert.strictEqual(l.tests, 'Анализ крови, Анализ мочи');
    assert.match(l.date, /^\d\d\.\d\d\.\d{4}, \d\d:\d\d$/, 'время — местное, числом, а не ISO в UTC: ' + l.date);
  } finally {
    globalThis.fetch = saved;
  }
});

// ═══ Ревью U11 ══════════════════════════════════════════════════════════════

const wsBtn = (c) => buttons(byClass(c, 'lq-do')[0]).find((b) => clean(b) === 'Внести результаты');
const headAcc = (c) => byClass(byClass(c, 'lq-head')[0], 'lq-acc');
/** Кнопки «Проба» по пробиркам: [номер, что в пробирке]. */
const chips = (root) => byClass(root, 'lq-tube').map((b) => [textOf(byClass(b, 'v')[0]), textOf(byClass(b, 'lq-tube-tests')[0] || mk('span'))]);
async function worksheetHead(c) {
  const b = wsBtn(c);
  assert.ok(b, 'нет «Внести результаты»');
  b.click();
  await tick(120);
  const wrap = walk(fakeBody).find((n) => hasClass(n, 'lw-accwrap'));
  assert.ok(wrap, 'в окне «Внести результаты» нет номера пробы');
  return wrap;
}

// M2 (проба P5a): шапка окна «Внести результаты» показывала g.accession — самую
// новую видимую строку, а карточка — другое. LAB_ONE_BARCODE_V1 — теперь оба экрана
// показывают номер дня визита — тот, что на этикетке «Штрих-код».
test('ревью U11, M2 + LAB_ONE_BARCODE_V1: карточка и «Внести результаты» — один и тот же номер дня', async () => {
  for (const rows of [PHOTO_QUEUED(), PHOTO()]) {
    const c = await mount(rows);
    assert.deepStrictEqual(chips(c), [], 'день один — ряда номеров нет, номер один');
    assert.ok(textOf(headAcc(c)[0]).includes('90000028'), 'строка очереди: ' + textOf(headAcc(c)[0]));
    const ws = await worksheetHead(c);
    assert.strictEqual(byClass(ws, 'lq-acc').length, 1);
    assert.ok(textOf(ws).includes('90000028'), 'окно «Внести результаты» — тот же номер: ' + textOf(ws));
  }
});

test('номер дня — самая старая открытая строка дня, какой бы прибор её ни кормил; кнопка копирует номер дня', async () => {
  // № 27 — моча без прибора — самая старая строка; номер дня — 90000027.
  const c = await mount([line(28, BLOOD, 'queued'), line(27, URINE, 'queued')]);
  assert.strictEqual(headAcc(c).length, 1);
  assert.ok(textOf(headAcc(c)[0]).includes('90000027'), textOf(headAcc(c)[0]));
  const copied = [];
  const saved = navigator.clipboard.writeText;
  navigator.clipboard.writeText = async (v) => { copied.push(v); };
  try {
    headAcc(c)[0].click();
    await tick();
    assert.deepStrictEqual(copied, ['90000027']);
    assert.strictEqual(toastMsg, 'Номер пробы скопирован');
  } finally { navigator.clipboard.writeText = saved; }
});

test('стационар: два дня визита — по номеру на день (кнопкой на карточке), в строке очереди — сегодняшний', async () => {
  const visit = VISITS[0].visit_date;
  VISITS[0].visit_date = daysAgoNoon(1);
  try {
    const c = await mount([line(31, BLOOD, 'queued'), line(28, BLOOD, 'queued', { created_at: daysAgoNoon(1) })]);
    assert.deepStrictEqual(chips(c).map(([n]) => n), ['90000028', '90000031']);
    assert.ok(textOf(headAcc(c)[0]).includes('90000031'), textOf(headAcc(c)[0]));
    barcodeBtn(c).click();
    await tick();
    assert.deepStrictEqual(labelsOf(printed[0]).map((l) => l.code), ['90000028', '90000031']);
  } finally {
    VISITS[0].visit_date = visit;
  }
});


// L4 (проба P5b): rpc refunded_lines не ответил — список «услуга возвращена»
// пуст, и возвращённая строка № 28 становилась номером пробирки. Теперь, пока
// возвраты не известны, карточка этикеток пробирок не печатает и говорит почему;
// этикетка строки («Печать этикетки», «Забор пробы») — как прежде.
// LAB_PATIENT_BARCODE_V1 — и значок строки в этом случае печатает номер строки, а не
// номер дня: номером дня могла бы оказаться возвращённая строка.
test('ревью U11, L4: возвраты кассы не прочитались — «Штрих-код» этикетки пробирок не печатает и говорит почему; этикетка строки печатается', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, opts) => (String(url).startsWith('/api/rpc/refunded_lines')
    ? { ok: false, status: 500, json: async () => ({ error: { message: 'нет связи' } }) }
    : saved(url, opts));
  REFUNDED = [28];
  try {
    const c = await mount(PHOTO());
    const btn = barcodeBtn(c);
    assert.ok(btn, '«Штрих-код» остаётся: нажатие говорит, почему этикеток нет');
    btn.click();
    await tick();
    assert.strictEqual(opened, 0, 'возвраты не известны — этикетки пробирок не печатаются');
    assert.match(String(toastMsg), /^Не удалось проверить возвраты кассы/);
    const item = byClass(c, 'lq-item').find((n) => buttons(n).some((b) => b.getAttribute('title') === 'Печать этикетки'));
    assert.ok(item, 'у взятой пробы нет «Печать этикетки»');
    buttons(item).find((b) => b.getAttribute('title') === 'Печать этикетки').click();
    await tick();
    assert.strictEqual(opened, 1, 'этикетка строки печатается, как прежде');
    assert.deepStrictEqual(labelsOf(printed[0]).map((l) => l.code), ['00000028']);
  } finally {
    globalThis.fetch = saved;
    REFUNDED = [];
  }
});

// L6 (проба P2e, 9 дней): номер старше 7 дней приём отказывает — карточка его не
// печатает и говорит почему; срок — та же константа, что у приёма. LAB_ONE_BARCODE_V1 —
// срок судится у дня визита (номер дня старой строки стационара — свой, старый).
test('ревью U11, L6: день старше 7 дней карточка не печатает — приём его номер не примет; сегодняшний печатается, сказано почему', async () => {
  const visit = VISITS[0].visit_date;
  VISITS[0].visit_date = daysAgoNoon(9);   // стационар: визит начался 9 дней назад
  try {
    const c = await mount([line(31, BLOOD, 'queued'), line(28, BLOOD, 'queued', { created_at: daysAgoNoon(9) })]);
    assert.ok(textOf(headAcc(c)[0]).includes('90000031'), 'в строке очереди — номер дня, который печатают: ' + textOf(headAcc(c)[0]));
    barcodeBtn(c).click();
    await tick();
    assert.strictEqual(opened, 1);
    assert.deepStrictEqual(labelsOf(printed[0]).map((l) => l.code), ['90000031']);
    assert.match(String(toastMsg), /старше 7 дней/);
    // Только старый день — окна нет, сказано почему.
    const old = await mount([line(28, BLOOD, 'queued', { created_at: daysAgoNoon(9) })]);
    barcodeBtn(old).click();
    await tick();
    assert.strictEqual(opened, 0);
    assert.match(String(toastMsg), /старше 7 дней/);
    // Ровно 7 дней — ещё печатается (приём примет).
    VISITS[0].visit_date = daysAgoNoon(7);
    const seven = await mount([line(28, BLOOD, 'queued', { created_at: daysAgoNoon(7) })]);
    barcodeBtn(seven).click();
    await tick();
    assert.strictEqual(opened, 1);
  } finally {
    VISITS[0].visit_date = visit;
  }
});

// Ревью S3, M-2 — повторный забор того же анализа в тот же день: утренняя кровь
// (№ 28) взята, вечерняя (№ 31) ждёт. Номер дня приём не разложил бы между двумя
// открытыми «Анализ крови» — у вечерней пробирки своя этикетка строки, и карточка
// говорит почему.
// LAB_LATER_DRAW_V1 — обе крови назначены утром, ДО забора № 28 (вторая ждёт): повторный забор (M-2), как прежде.
// Назначенная после забора — поздний забор (следующий тест): этикетка та же, сказано другое.
test('ревью M-2: повторный забор — номер дня утренней пробирке, вечерней — этикетка её строки; сказано почему', async () => {
  const c = await mount([line(31, BLOOD, 'queued', { created_at: MORNING }), line(29, URINE, 'queued', { created_at: MORNING }),
    line(28, BLOOD, 'collected', { created_at: MORNING, sample_collected_at: '2026-11-02T14:06:00Z' })]);
  barcodeBtn(c).click();
  await tick();
  assert.strictEqual(opened, 1, 'одним окном');
  // LAB_LABEL_COPIES_V1 — одна копия номера дня (цвета не заданы; было две).
  assert.deepStrictEqual(labelsOf(printed[0]).map((l) => [l.code, l.tests]),
    [['90000028', 'Анализ крови, Анализ мочи'], ['00000031', 'Анализ крови']]);
  assert.match(String(toastMsg), /Повторный забор/);
  assert.ok(String(toastMsg).includes('00000031'), String(toastMsg));
  assert.ok(!/отдельный забор/.test(String(toastMsg)), String(toastMsg));
});

// LAB_LATER_DRAW_V1 (решение владельца 2026-12-24) — кровь № 31 назначена ПОСЛЕ того, как пробирку BC-780
// (№ 28) уже взяли: отдельный забор — своя этикетка (номер его строки), на номер дня её анализы не идут.
test('LAB_LATER_DRAW_V1: анализ, назначенный после забора пробирки его анализатора, — своя этикетка; сказано почему', async () => {
  const c = await mount([line(31, BLOOD, 'collected', { sample_collected_at: TODAY_NOON }), line(29, URINE, 'queued', { created_at: MORNING }),
    line(28, BLOOD, 'collected', { created_at: MORNING, sample_collected_at: '2026-11-02T14:06:00Z' })]);
  barcodeBtn(c).click();
  await tick();
  assert.deepStrictEqual(labelsOf(printed[0]).map((l) => [l.code, l.tests]),
    [['90000028', 'Анализ крови, Анализ мочи'], ['00000031', 'Анализ крови']]);
  assert.match(String(toastMsg), /назначенные после того, как пробирка этого анализатора уже взята/);
  assert.ok(String(toastMsg).includes('00000031'), String(toastMsg));
  assert.ok(!/Повторный забор/.test(String(toastMsg)), 'это не повторный забор: ' + toastMsg);
  // Значок строки — та же своя этикетка; значок утренней — номер дня.
  assert.deepStrictEqual((await rowIconLabels(c, 31)).map((l) => [l.code, l.tests]), [['00000031', 'Анализ крови']]);
  assert.deepStrictEqual((await rowIconLabels(c, 28)).map((l) => l.code), ['90000028']);
});

// LAB_LATER_DRAW_V1 — забор отмечен не «Проба взята», а первым результатом: № 28 посчитана прибором утром
// (lab_results.created_at), «Проба взята» не нажимали. Анализ, назначенный после, — всё равно отдельный забор.
test('LAB_LATER_DRAW_V1: забор — по первому результату, если «Проба взята» не отмечена', async () => {
  LAB_RESULTS = [{ id: 1, visit_service_id: 28, parameter: 'Лейкоциты', value: '6.2', unit: '', flag: 'normal', notes: null,
    entered_at: TODAY_NOON, created_at: '2026-11-02T14:30:00Z' }];
  try {
    const c = await mount([line(31, BLOOD, 'queued'), line(28, BLOOD, 'resulted', { created_at: MORNING })]);
    barcodeBtn(c).click();
    await tick();
    assert.deepStrictEqual(labelsOf(printed[0]).map((l) => l.code), ['90000028', '00000031']);
    assert.match(String(toastMsg), /отдельный забор/);
  } finally {
    LAB_RESULTS = [];
  }
});

// LAB_LABEL_COPIES_V1 (ревью R6, D-R6-5) — своя этикетка позднего забора — копия на каждый цвет пробирок
// её группы, как у номера дня: днём на BC-780 кровь (без цвета) и коагулограмма (голубая) — две пробирки,
// две копии 00000031 (было: одна, и вторая пробирка — без этикетки).
test('LAB_LABEL_COPIES_V1 (D-R6-5): своя этикетка позднего забора — по копии на цвет пробирок группы', async () => {
  const COAG = { ...BLOOD, name: 'Коагулограмма', tube_color: 'light_blue' };
  const panels = [...PANELS, { id: 8, name: 'Коагулограмма', code: '', service_id: 41, has_narrative: 0, device_id: 3 }];
  const c = await mount([line(32, COAG, 'queued'), line(31, BLOOD, 'queued'),
    line(28, BLOOD, 'collected', { created_at: MORNING, sample_collected_at: '2026-11-02T14:06:00Z' })], { panels });
  barcodeBtn(c).click();
  await tick();
  assert.deepStrictEqual(labelsOf(printed[0]).map((l) => [l.code, l.tests]),
    [['90000028', 'Анализ крови'], ['00000031', 'Анализ крови, Коагулограмма'], ['00000031', 'Анализ крови, Коагулограмма']]);
  const one = await mount([line(31, BLOOD, 'queued'),
    line(28, BLOOD, 'collected', { created_at: MORNING, sample_collected_at: '2026-11-02T14:06:00Z' })]);
  barcodeBtn(one).click();
  await tick();
  assert.deepStrictEqual(labelsOf(printed[0]).map((l) => l.code), ['90000028', '00000031'], 'один цвет — одна копия');
});

// Ревью S3, M-3 — один анализатор кормит и кровь, и мочу (панели обеих услуг — на
// приборе 3): через LIS Proxy материал пробы не приходит, и номер дня не разделил бы
// пробирки. У обеих — свои этикетки пробирок (номер — самая старая строка пробирки).
test('ревью M-3: моча и кровь на одном анализаторе — у его пробирок свои этикетки, номера дня нет; сказано почему', async () => {
  const URINE_M = { ...URINE, specimen: 'Моча' };
  const panels = [...PANELS, { id: 8, name: 'Моча', code: '', service_id: 41, has_narrative: 0, device_id: 3 }];
  const c = await mount([line(29, URINE_M, 'queued'), line(28, BLOOD, 'queued')], { panels });
  barcodeBtn(c).click();
  await tick();
  assert.deepStrictEqual(labelsOf(printed[0]).map((l) => [l.code, l.tests]), [['00000028', 'Анализ крови'], ['00000029', 'Анализ мочи']]);
  assert.match(String(toastMsg), /Моча и другой материал на одном анализаторе/);
});

// ═══ LAB_PATIENT_BARCODE_V1 — один номер на пациента в день ═════════════════
// Решение владельца 2026-12-24: приём у врача и отдельный визит в лабораторию того же
// дня — две карточки очереди (D4), но ОДИН номер дня пациента: самая старая открытая
// оплаченная строка всех его визитов этого дня в этом здании (lab-tube.js patientDayKey).
// Приём по этому номеру заполняет строки обоих визитов (ingest.js patientDayLabSides).

const OTHER = { id: 'p-30', full_name: 'Другой Пациент Тестович', mrn: 'P-26-00030', gender: 'male', date_of_birth: '1985-05-06' };
const BIO = { name: 'Биохимия крови', is_lab: 1, type: 'lab', specimen: null, tube_color: null, department_id: 'd-1' };
// Кровь — BC-780 (прибор 3), биохимия — BS-200 (прибор 4); у мочи панели нет.
const PANELS2 = [...PANELS, { id: 9, name: 'Биохимия', code: '', service_id: 42, has_narrative: 0, device_id: 4 }];
const vl = (visitId, id, svc, status, extra = {}) => line(id, svc, status, { visit_id: visitId, ...(svc === BIO ? { service_id: 42 } : {}), ...extra });
const LAB_VISIT = { id: 21, visit_date: TODAY_NOON, patients: PATIENT };      // тот же пациент, отдельный визит в лабораторию
const OTHER_VISIT = { id: 30, visit_date: TODAY_NOON, patients: OTHER };      // другой пациент
const B_VISIT = { id: 22, visit_date: TODAY_NOON, patients: PATIENT };        // тот же пациент, другое здание (строки sync_origin 'B')
const YDAY_VISIT = { id: 23, visit_date: daysAgoNoon(1), patients: PATIENT }; // тот же пациент, вчера
// Визит 20 — у врача: кровь (№ 28); визит 21 — лаборатория: биохимия (№ 33) и моча (№ 34).
const TWO_VISITS = () => [vl(21, 34, URINE, 'queued'), vl(21, 33, BIO, 'queued'), vl(20, 28, BLOOD, 'queued')];
const SEEN = '2026-11-02T14:06:00Z';
const OTHER_NOTE = 'включая анализы другого его визита';

async function withVisits(extra, fn) {
  const saved = VISITS.slice();
  VISITS.push(...extra);
  try { return await fn(); } finally { VISITS.splice(0, VISITS.length, ...saved); }
}
async function mountAll(rows, { filter = null, panels = PANELS2 } = {}) {
  VISIT_SERVICES = rows;
  LAB_PANELS = panels;
  printed = []; opened = 0; toastMsg = null;
  fakeBody.children.length = 0;
  const root = mk('div');
  await renderLaboratory(root, { tabId: 't-1' });
  await tick();
  if (filter) {
    const chip = buttons(root).find((b) => textOf(b).startsWith(filter));
    assert.ok(chip, 'фильтр «' + filter + '» пропал из шапки очереди');
    chip.click();
    await tick();
  }
  return root;
}
const reset = () => { printed = []; opened = 0; toastMsg = null; };
const cardWith = (root, vsId) => {
  const c = byClass(root, 'lq-card').find((x) => byClass(x, 'lq-item').some((n) => n.getAttribute('data-vs') === String(vsId)));
  assert.ok(c, 'нет карточки со строкой № ' + vsId);
  return c;
};
const headOf = (root, vsId) => textOf(headAcc(cardWith(root, vsId))[0]);
async function rowIconLabels(root, vsId) {
  const item = byClass(root, 'lq-item').find((n) => n.getAttribute('data-vs') === String(vsId));
  const btn = item && buttons(item).find((b) => b.getAttribute('title') === 'Печать этикетки');
  assert.ok(btn, 'у строки № ' + vsId + ' нет «Печать этикетки»');
  reset();
  btn.click();
  await tick();
  assert.strictEqual(opened, 1, 'этикетка строки № ' + vsId + ' не напечатана');
  return labelsOf(printed[0]);
}
async function barcodeLabels(root, vsId) {
  const btn = barcodeBtn(cardWith(root, vsId));
  assert.ok(btn, 'у карточки строки № ' + vsId + ' нет «Штрих-код»');
  reset();
  btn.click();
  await tick();
  assert.strictEqual(opened, 1, 'этикетки — одним окном печати');
  return labelsOf(printed[0]);
}
const cardsShown = (root) => byClass(root, 'lq-card')
  .map((c) => byClass(c, 'lq-item').map((n) => Number(n.getAttribute('data-vs'))).sort((a, b) => a - b).join(',')).sort();

test('LAB_PATIENT_BARCODE_V1: два визита пациента за день — две карточки, на обеих один номер (и в «Внести результаты»)', async () => {
  await withVisits([LAB_VISIT], async () => {
    const root = await mountAll(TWO_VISITS());
    assert.strictEqual(byClass(root, 'lq-card').length, 2, 'карточки остаются по визиту');
    assert.ok(headOf(root, 28).includes('90000028'), 'карточка визита у врача: ' + headOf(root, 28));
    assert.ok(headOf(root, 33).includes('90000028'), 'карточка визита в лабораторию — тот же номер: ' + headOf(root, 33));
    const ws = await worksheetHead(cardWith(root, 33));
    assert.ok(textOf(ws).includes('90000028'), 'окно «Внести результаты» второго визита — тот же номер: ' + textOf(ws));
  });
});

test('LAB_PATIENT_BARCODE_V1 (D4): «Штрих-код» ЛЮБОЙ карточки пациента — копии номера на все его пробирки дня; сказано, что и другого визита', async () => {
  await withVisits([LAB_VISIT], async () => {
    const root = await mountAll(TWO_VISITS());
    for (const vsId of [28, 33]) {
      const labels = await barcodeLabels(root, vsId);
      // LAB_LABEL_COPIES_V1 — было три копии (BC-780, BS-200, моча); цвет пробирки не задан ни у одной — одна копия.
      assert.deepStrictEqual(labels.map((l) => [l.code, l.tests]), [['90000028', 'Анализ крови, Биохимия крови, Анализ мочи']],
        'карточка строки № ' + vsId + ': три пробирки пациента без цвета — одна копия одного номера');
      assert.ok(String(toastMsg).includes(OTHER_NOTE), 'карточка строки № ' + vsId + ': ' + toastMsg);
    }
  });
});

test('LAB_PATIENT_BARCODE_V1: другой пациент и другое здание — свои номера; у одного визита подсказки о другом визите нет', async () => {
  await withVisits([LAB_VISIT, OTHER_VISIT, B_VISIT], async () => {
    const root = await mountAll([vl(30, 50, BLOOD, 'queued'), vl(22, 45, BIO, 'queued', { sync_origin: 'B' }), ...TWO_VISITS()]);
    assert.strictEqual(byClass(root, 'lq-card').length, 4);
    assert.ok(headOf(root, 28).includes('90000028') && headOf(root, 33).includes('90000028'));
    assert.ok(headOf(root, 50).includes('90000050'), 'другой пациент — свой номер: ' + headOf(root, 50));
    assert.ok(headOf(root, 45).includes('90000045'), 'другое здание — свой номер: ' + headOf(root, 45));
    assert.deepStrictEqual((await barcodeLabels(root, 33)).map((l) => l.code), ['90000028'],
      'пробирки другого пациента и другого здания в копии не попали (LAB_LABEL_COPIES_V1 — одна копия: цвета не заданы)');
    assert.deepStrictEqual((await barcodeLabels(root, 50)).map((l) => l.code), ['90000050']);
    assert.ok(!String(toastMsg || '').includes(OTHER_NOTE), String(toastMsg));
    assert.deepStrictEqual((await barcodeLabels(root, 45)).map((l) => l.code), ['90000045']);
    assert.ok(!String(toastMsg || '').includes(OTHER_NOTE), String(toastMsg));
  });
});

test('LAB_PATIENT_BARCODE_V1 (D2): значок строки второго визита — номер дня пациента, а не свой номер строки', async () => {
  await withVisits([LAB_VISIT], async () => {
    const root = await mountAll([vl(21, 34, URINE, 'queued'), vl(21, 33, BIO, 'collected', { sample_collected_at: SEEN }),
      vl(20, 28, BLOOD, 'collected', { sample_collected_at: SEEN })]);
    assert.deepStrictEqual(await rowIconLabels(root, 33),
      [{ code: '90000028', date: '02.11.2026, 19:06', tests: 'Анализ крови, Биохимия крови, Анализ мочи' }]);
    assert.deepStrictEqual((await rowIconLabels(root, 28)).map((l) => l.code), ['90000028']);
  });
});

test('LAB_PATIENT_BARCODE_V1 (D3): значок строки пробирки-исключения — её своя этикетка, и через визиты (M-2, M-3)', async () => {
  await withVisits([LAB_VISIT], async () => {
    // M-2 — кровь визита 20 (№ 28) ждёт забора, кровь визита 21 (№ 31) уже взята: две
    // пробирки одного анализа одного прибора — у второй своя этикетка строки.
    // LAB_LATER_DRAW_V1 — № 28 назначена до забора № 31 (иначе это поздний забор со своей этикеткой у № 28).
    const rep = await mountAll([vl(21, 31, BLOOD, 'collected', { created_at: MORNING, sample_collected_at: SEEN }), vl(20, 28, BLOOD, 'queued', { created_at: MORNING })]);
    assert.ok(headOf(rep, 28).includes('90000028') && headOf(rep, 31).includes('90000028'));
    assert.deepStrictEqual((await rowIconLabels(rep, 31)).map((l) => [l.code, l.tests]), [['00000031', 'Анализ крови']]);
    // M-3 — моча визита 21 и кровь визита 20 на одном анализаторе: свои этикетки пробирок.
    const URINE_M = { ...URINE, specimen: 'Моча' };
    const panels = [...PANELS2, { id: 8, name: 'Моча', code: '', service_id: 41, has_narrative: 0, device_id: 3 }];
    const mat = await mountAll([vl(21, 36, URINE_M, 'collected', { created_at: MORNING, sample_collected_at: SEEN }),
      vl(20, 28, BLOOD, 'collected', { created_at: MORNING, sample_collected_at: SEEN })], { panels });
    assert.deepStrictEqual((await rowIconLabels(mat, 36)).map((l) => [l.code, l.tests]), [['00000036', 'Анализ мочи']]);
    assert.deepStrictEqual((await rowIconLabels(mat, 28)).map((l) => [l.code, l.tests]), [['00000028', 'Анализ крови']]);
  });
});

test('LAB_PATIENT_BARCODE_V1: строка не в пробирке — выданная и возвращённая — значок печатает её номер строки, как прежде', async () => {
  REFUNDED = [33];
  LAB_RESULTS = [{ id: 1, visit_service_id: 33, parameter: 'Глюкоза', value: '5.1', unit: '', flag: 'normal', notes: null, entered_at: SEEN }];
  try {
    await withVisits([LAB_VISIT], async () => {
      const root = await mountAll([vl(21, 34, URINE, 'queued'), vl(21, 33, BIO, 'resulted', { sample_collected_at: SEEN }),
        vl(20, 28, BLOOD, 'completed', { sample_collected_at: SEEN })], { filter: 'Все' });
      assert.deepStrictEqual((await rowIconLabels(root, 28)).map((l) => l.code), ['00000028'], 'выданная строка');
      assert.deepStrictEqual((await rowIconLabels(root, 33)).map((l) => l.code), ['00000033'], 'возвращённая строка');
      // Открытая строка пациента — № 34: номер дня — её, на карточке визита 21.
      assert.ok(headOf(root, 34).includes('90000034'), headOf(root, 34));
    });
  } finally {
    REFUNDED = [];
    LAB_RESULTS = [];
  }
});

test('LAB_PATIENT_BARCODE_V1: скан номера дня находит карточки ОБОИХ визитов пациента — по номеру любой его строки дня; не другого пациента, здания и дня', async () => {
  await withVisits([LAB_VISIT, OTHER_VISIT, B_VISIT, YDAY_VISIT], async () => {
    const root = await mountAll([vl(23, 47, BLOOD, 'queued', { created_at: daysAgoNoon(1) }), vl(30, 50, BLOOD, 'queued'),
      vl(22, 45, BIO, 'queued', { sync_origin: 'B' }), ...TWO_VISITS()]);
    assert.strictEqual(byClass(root, 'lq-card').length, 5);
    assert.ok(headOf(root, 47).includes('90000047'), 'вчерашний визит — свой номер дня: ' + headOf(root, 47));
    const search = walk(root).find((n) => n.tagName === 'INPUT' && (n.attrs.type === 'search' || /Поиск|поиск/.test(n.attrs.placeholder || '')));
    assert.ok(search, 'нет поля поиска');
    const scan = async (value) => {
      search.value = value;
      search.dispatchEvent({ type: 'input', target: search, currentTarget: search });
      await tick(SEARCH_WAIT);
      return cardsShown(root);
    };
    assert.deepStrictEqual(await scan('90000028'), ['28', '33,34'], 'номер дня — обе карточки пациента');
    assert.deepStrictEqual(await scan('90000033'), ['28', '33,34'], 'номер другой строки того же дня — тот же набор');
    assert.deepStrictEqual(await scan('90000045'), ['45'], 'другое здание — своя карточка');
    assert.deepStrictEqual(await scan('90000050'), ['50'], 'другой пациент — своя карточка');
    assert.deepStrictEqual(await scan('90000047'), ['47'], 'вчерашний день — своя карточка');
  });
});

test('TUBE_COLORS_V1: пробирка строки очереди — цвет крышки и русское имя, а не серая точка и «light_blue»', async () => {
    const { tubePill } = await import('../views/laboratory.js');
    const txt = (n) => (n._t || (n.children || []).map(txt).join(''));
    const dot = (pill) => pill.children.find((c) => c.style && c.style.borderRadius);
    const lb = tubePill('light_blue');
    assert.equal(txt(lb).trim(), 'Голубая');
    assert.equal(dot(lb).style.background, '#5fb4e5');
    assert.ok(!/light_blue/.test(txt(lb)), 'на экране снова ключ, а не имя');
    assert.equal(txt(tubePill('purple')).trim(), 'Сиреневая (ЭДТА)', 'старый ключ потерял свой цвет');
    const none = tubePill('none');
    assert.equal(txt(none).trim(), 'Без пробирки');
    assert.equal(dot(none).style.background, 'transparent');
    assert.equal(tubePill(''), null);
});
