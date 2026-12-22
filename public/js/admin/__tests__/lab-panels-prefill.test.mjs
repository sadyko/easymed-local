// LIS_PANEL_PREFILL_V1 (2026-12-22) — «Заполнить из анализатора» в Лаборатория → «Панели».
//
// Владелец: код, единица и норма из первых результатов анализатора; применяется
// только после «Подтвердить все»; норма клиники главнее. Стенд (fake DOM) —
// копия из lab-panels-device-codes.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert';

// Fake-DOM harness — copied from __tests__/telephony-settings.test.mjs (itself
// from system-view.test.mjs / activation.test.mjs) because these views also
// render Icon() calls, which go through ui.js's html() -> a <template> parse.
class F{constructor(t){this.tagName=String(t).toUpperCase();this.style={};this.children=[];this.attrs={};this.className='';this._t='';this._l={};this.dataset={};this.value='';}
 appendChild(c){this.children.push(c);return c;} removeChild(c){const i=this.children.indexOf(c);if(i>-1)this.children.splice(i,1);return c;}
 get firstChild(){return this.children[0]||null;} replaceChildren(){this.children.length=0;}
 setAttribute(k,v){this.attrs[k]=String(v); if (k === 'value') this.value = String(v);} getAttribute(k){return this.attrs[k]??null;} hasAttribute(k){return k in this.attrs;}
 addEventListener(t,fn){(this._l[t]||(this._l[t]=[])).push(fn);} removeEventListener(){}
 dispatchEvent(e){for(const fn of this._l[e.type]||[])fn(e);return true;}
 click(){this.dispatchEvent({type:'click',currentTarget:this,preventDefault(){},stopPropagation(){}});}
 focus(){} blur(){} scrollTo(){} remove(){} select(){}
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
globalThis.document={createElement:mk,createElementNS:(_n,t)=>mk(t),createTextNode:t=>new TX(t),head:mk('head'),body:mk('body'),documentElement:mk('html'),addEventListener(){},removeEventListener(){},getElementById(){return null;}};

function makeLocalStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => store.clear(),
  };
}
const fakeLocalStorage = makeLocalStorage();
globalThis.localStorage = fakeLocalStorage;
// I18N_LOCALE_PIN_V1 — i18n.js picks its language ONCE, at module load, from
// this same store's 'admin.lang' before ever consulting navigator.language.
// Pinning 'ru' here, BEFORE the view imports below, is what makes this file's
// Russian-string assertions hold on GitHub's English-locale runner exactly as
// they do on a Russian-locale dev machine.
fakeLocalStorage.setItem('admin.lang', 'ru');
globalThis.window = {
  location: { hostname: 'localhost' }, localStorage: fakeLocalStorage, addEventListener(){},
  // setLang() (i18n.js) announces the switch on window — the chips test flips
  // the language to uz and back, so the fake must accept the event.
  dispatchEvent(){ return true; },
  easymed: { state: { user: { id: 'u-1', full_name: 'Лаборант' } } },
  // currentClinicId() reads this; without it the editor takes its "no clinic"
  // branch and toasts, which is a different screen from the one under test.
  CLINIC: { id: 'c-1' },
  confirm: () => true,
  // HASH_SUBROUTE_V1 — the shell hook the view reports its mode to. Recorded,
  // not stubbed away: without it navigate() would rewrite the hash from a tab
  // payload that still said «queue» and the deep link would rot on the next
  // sidebar click.
  easymedSetTabSub: (tabId, sub) => { tabSubCalls.push([tabId, sub]); },
};
let tabSubCalls = [];
globalThis.MutationObserver=class{observe(){}disconnect(){}};
globalThis.requestAnimationFrame=(fn)=>fn();

// history is absent in Node. The mode writes the URL through it, so record the
// writes instead of stubbing them away — the deep link IS the feature.
let lastHistoryUrl = null;
let historyWrites = 0;
globalThis.history = {
  state: null,
  replaceState(st, _title, url) { this.state = st; lastHistoryUrl = url; historyWrites++; },
  pushState(st, _title, url) { this.state = st; lastHistoryUrl = url; historyWrites++; },
};

const walk = (e, o = []) => { o.push(e); for (const c of e.children || []) walk(c, o); return o; };
const textOf = (el) => walk(el).map((n) => n._t || '').join('');
const parentOf = (root, node) => walk(root).find((n) => (n.children || []).includes(node));
const findAllButtons = (root) => walk(root).filter((n) => n.tagName === 'BUTTON');
const findButtonByText = (root, re) => findAllButtons(root).find((b) => re.test(textOf(b)));
const findByAriaLabel = (root, label) => walk(root).find((n) => n.attrs['aria-label'] === label);
const hasClass = (n, c) => String(n.className || '').split(/\s+/).includes(c);
// The switch is identified by its accessible name, not by '.segmented': the
// queue's own status filter is a .segmented too, and asserting on the class
// would pass for the wrong control.
// LAB_TABS_SYSTEM_V1 — переключатель режима это системные вкладки (.tabs), а
// не пилюля; узнаётся по имени, как и раньше.
const modeSwitch = (root) => walk(root).find((n) => hasClass(n, 'tabs') && n.attrs['aria-label'] === 'Режим раздела');
const labelOf = (b) => textOf(b).replace(/<svg[\s\S]*?<\/svg>/g, '').trim();
const modeButtons = (root) => { const sw = modeSwitch(root); return sw ? findAllButtons(sw) : []; };

// A toast node, so ui.js reuses it instead of appending to the fake body. Its
// text is kept OUTSIDE `_t`: toast() stores its dismiss timer in `el._t`, which
// is exactly the field this fake DOM keeps text in.
let toastMsg = null;
const toastEl = mk('div');
Object.defineProperty(toastEl, 'textContent', {
  configurable: true, get() { return toastMsg; }, set(v) { toastMsg = String(v); },
});
document.getElementById = (id) => (id === 'toast' ? toastEl : null);

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));


// --- fake сервер: одна панель, привязанная к прибору 1 (BC-5300) ----------
const PANELS = [{ id: 'p-1', company_id: 'c-1', name: 'Общий анализ крови', modality: 'lab', has_narrative: false, service_id: 's-1', active: true, device_id: 1 }];
const analyte = (over = {}) => ({ id: 'a-1', panel_id: 'p-1', code: null, name: 'Лейкоциты (WBC)', unit: '', value_type: 'numeric', decimals: 1,
  ref_low: null, ref_high: null, ref_text: null, ref_low_m: null, ref_high_m: null, ref_low_f: null, ref_high_f: null,
  group_label: '', sort_order: 0, ref_ranges: null, device_code: '', device_code_confirmed: 0, ...over });
let ANALYTES = [];
const SERVICES = [{ id: 's-1', name: 'ОАК', type: 'lab', is_lab: true, department_id: 'd-1', type_id: null }];
const DEVICES = [{ id: 1, name: 'Гематология', profile: 'mindray-bc-5300', enabled: 1, added: 1 }];
const PROFILES = [{ key: 'mindray-bc-5300', vendor: 'Mindray', model: 'BC-5300', channelsSource: 'screenshot',
  channels: [{ code: 'WBC', name: 'Лейкоциты' }, { code: 'HGB', name: 'Гемоглобин' }, { code: 'PLT', name: 'Тромбоциты' }] }];
// Как присылает Mindray по сети: «6690-2^WBC^LN», единица и норма (OBX-7) — lis_device_codes.
const MINDRAY = [
  { code: '08001', name: 'Take Mode', system: '99MRC', value_type: 'IS', unit: '', range: '' },
  { code: '6690-2', name: 'WBC', system: 'LN', value_type: 'NM', unit: '10*9/L', range: '4.00-10.00' },
  { code: '718-7', name: 'HGB', system: 'LN', value_type: 'NM', unit: 'g/L', range: '110-160' },
  { code: '777-3', name: 'PLT', system: 'LN', value_type: 'NM', unit: '10*9/L', range: '100-300' },
];
let SENT = MINDRAY;

let rpcCalls = [];
let writes = [];
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const body = opts && opts.body ? JSON.parse(opts.body) : null;
  if (u.startsWith('/api/db')) {
    if (body && body.op && body.op !== 'select') writes.push(body);
    const rows = {
      lab_panels: PANELS, lab_panel_analytes: ANALYTES, services: SERVICES, lab_devices: DEVICES,
      departments: [{ id: 'd-1', name: 'Лаборатория', kind: 'laboratory' }], service_types: [],
    }[body && body.table] || [];
    return { ok: true, json: async () => ({ data: JSON.parse(JSON.stringify(rows)) }) };
  }
  if (u.startsWith('/api/rpc/')) {
    const name = decodeURIComponent(u.slice('/api/rpc/'.length));
    rpcCalls.push({ name, args: body });
    if (name === 'lis_profiles') return { ok: true, json: async () => ({ data: PROFILES }) };
    if (name === 'lis_device_codes') return { ok: true, json: async () => ({ data: SENT }) };
    if (name === 'lab_panel_save') {
      writes.push({ table: 'lab_panel_analytes', op: 'insert', values: body.analytes, via: name });
      return { ok: true, json: async () => ({ data: { id: body.panel.id || 'p-new', analytes: body.analytes.length } }) };
    }
    return { ok: true, json: async () => ({ data: null }) };
  }
  return { ok: true, json: async () => ({ data: null }) };
};

const { renderLaboratory } = await import('../views/laboratory.js');
const { setEffectiveFromRole } = await import('../permissions.js');
const LAB_SEEDED = { name: 'lab', permissions: { sections: ['labs', 'patients', 'dashboard'], levels: { labs: 'editor', patients: 'viewer', dashboard: 'viewer' } } };

async function mountPanels() {
  setEffectiveFromRole(LAB_SEEDED);
  rpcCalls = []; writes = []; toastMsg = null;
  const root = mk('div');
  await renderLaboratory(root, { payload: { sub: 'panels' } });
  await tick(80);
  return root;
}
const note = (root) => walk(root).find((n) => 'data-prefill' in n.attrs);
const rowsOf = (root) => walk(walk(root).find((n) => n.tagName === 'TBODY') || mk('tbody')).filter((n) => n.tagName === 'TR');
const unitInput = (tr) => walk(tr).find((n) => n.tagName === 'INPUT' && hasClass(n, 'unit'));
const savedRows = () => [].concat((writes.find((w) => w.table === 'lab_panel_analytes') || {}).values || []);
const save = async (root) => { toastMsg = null; findButtonByText(root, /Сохранить панель/).click(); await tick(80); };

test('плашка предлагает заполнить; заполненное — курсивом и без подтверждения не сохраняется; «Подтвердить все» сохраняет', async () => {
  ANALYTES = [
    analyte(),
    analyte({ id: 'a-2', name: 'Гемоглобин (HGB)', unit: 'г/л', sort_order: 1 }),
    analyte({ id: 'a-3', name: 'Тромбоциты (PLT)', unit: '10^9/л', ref_low: 150, ref_high: 400, sort_order: 2 }),
  ];
  SENT = MINDRAY;
  const root = await mountPanels();
  const offer = note(root);
  assert.ok(offer, 'плашка «можно заполнить» есть');
  assert.match(textOf(offer), /Можно заполнить строк: 3/);
  assert.equal(writes.length, 0, 'само ничего не пишет');

  findButtonByText(root, /Заполнить из анализатора/).click();
  await tick();
  assert.match(textOf(note(root)), /Заполнено из анализатора строк: 3/);
  const [wbc, hgb] = rowsOf(root);
  assert.equal(unitInput(wbc).value, '10^9/L', 'единица прибора — строке без единицы');
  assert.equal(unitInput(wbc).style.fontStyle, 'italic', 'заполненное — курсивом');
  assert.equal(unitInput(hgb).value, 'г/л', 'своя единица строки не трогается');

  await save(root);
  assert.match(String(toastMsg), /Проверьте строки, заполненные из анализатора/);
  assert.equal(savedRows().length, 0, 'без подтверждения — не сохранено');

  findButtonByText(root, /Подтвердить все/).click();
  await tick();
  assert.equal(note(root), undefined, 'после подтверждения плашки нет: заполнять больше нечего');
  await save(root);
  const out = savedRows();
  const by = (n) => out.find((r) => r.name === n);
  assert.deepEqual([by('Лейкоциты (WBC)').device_code, by('Лейкоциты (WBC)').device_code_confirmed, by('Лейкоциты (WBC)').unit,
    by('Лейкоциты (WBC)').ref_low, by('Лейкоциты (WBC)').ref_high], ['WBC', 1, '10^9/L', 4, 10]);
  assert.deepEqual([by('Гемоглобин (HGB)').device_code, by('Гемоглобин (HGB)').ref_low, by('Гемоглобин (HGB)').ref_high], ['HGB', 110, 160]);
  assert.deepEqual([by('Тромбоциты (PLT)').device_code, by('Тромбоциты (PLT)').ref_low, by('Тромбоциты (PLT)').ref_high], ['PLT', 150, 400],
    'норма клиники главнее — решение владельца 2026-12-22');
});

test('«Отменить заполнение» возвращает строки как были, и плашка больше не предлагает', async () => {
  ANALYTES = [analyte()];
  SENT = MINDRAY;
  const root = await mountPanels();
  findButtonByText(root, /Заполнить из анализатора/).click();
  await tick();
  findButtonByText(root, /Отменить заполнение/).click();
  await tick();
  assert.equal(note(root), undefined, 'плашки нет');
  assert.equal(unitInput(rowsOf(root)[0]).value, '', 'единица — как была');
  await save(root);
  const [r] = savedRows();
  assert.deepEqual([r.device_code, r.device_code_confirmed, r.unit, r.ref_low, r.ref_high], ['', 0, null, null, null]);
});

test('галочка строки подтверждает её одну; правка единицы руками — тоже подтверждение', async () => {
  ANALYTES = [analyte(), analyte({ id: 'a-2', name: 'Гемоглобин (HGB)', sort_order: 1 })];
  SENT = MINDRAY;
  const root = await mountPanels();
  findButtonByText(root, /Заполнить из анализатора/).click();
  await tick();
  const [wbc] = rowsOf(root);
  findByAriaLabel(wbc, 'Подтвердить сопоставление').click();
  await tick();
  assert.match(textOf(note(root)), /строк: 1/, 'осталась одна строка');
  // У HGB заполнены код, единица и норма; единицу поправили руками — она подтверждена,
  // код и норма ещё нет: сохранение по-прежнему отказывает.
  const hgbUnit = unitInput(rowsOf(root)[1]);
  hgbUnit.value = 'г/л';
  hgbUnit.dispatchEvent({ type: 'input', target: hgbUnit });
  await save(root);
  assert.match(String(toastMsg), /Гемоглобин \(HGB\)/);
  findByAriaLabel(rowsOf(root)[1], 'Подтвердить сопоставление').click();
  await tick();
  await save(root);
  const hgb = savedRows().find((r) => r.name === 'Гемоглобин (HGB)');
  assert.deepEqual([hgb.device_code_confirmed, hgb.unit], [1, 'г/л']);
});

test('Sysmex через переадресатор: г/л в панели и g/dL у прибора — норма не подставляется, расхождение видно', async () => {
  ANALYTES = [analyte({ name: 'Гемоглобин (HGB)', unit: 'г/л', device_code: 'HGB', device_code_confirmed: 1, device_code_confirmed_device_id: 1 })];
  SENT = [{ code: 'HGB', name: '', system: 'SYSMEX', value_type: 'NM', unit: 'g/dL', range: '12.0-16.0' }];
  const root = await mountPanels();
  assert.equal(note(root), undefined, 'заполнять нечего: код есть, единица есть, норма прибора в других единицах');
  const clash = walk(root).find((n) => 'data-unit-clash' in n.attrs);
  assert.ok(clash, 'предупреждение о единицах');
  assert.match(textOf(clash), /прибор присылает «g\/dL»/);
});

// Ревью 2026-12-22, п. 2: поле выбрали руками после заполнения — единица и норма
// пришли от ПРЕЖНЕГО поля и не должны ждать «Подтвердить все» вместе с новым кодом.
test('поле выбрали руками после заполнения — единица и норма прежнего поля уходят, код подтверждён', async () => {
  ANALYTES = [analyte()];
  SENT = MINDRAY;
  const root = await mountPanels();
  findButtonByText(root, /Заполнить из анализатора/).click();
  await tick();
  assert.equal(unitInput(rowsOf(root)[0]).value, '10^9/L');
  const sel = walk(rowsOf(root)[0]).find((n) => n.tagName === 'SELECT' && walk(n).some((o) => o.tagName === 'OPTGROUP'));
  sel.value = 'PLT';
  sel.dispatchEvent({ type: 'change', target: sel });
  await tick();
  assert.equal(unitInput(rowsOf(root)[0]).value, '', 'единица прежнего поля ушла');
  assert.ok(!/Заполнено из анализатора/.test(textOf(note(root) || mk('div'))), 'ждущего подтверждения нет');
  await save(root);
  const [r] = savedRows();
  assert.deepEqual([r.device_code, r.device_code_confirmed, r.ref_low, r.ref_high], ['PLT', 1, null, null]);
  assert.ok(!r.unit, 'единица не сохранена');
});

// Ревью 2026-12-22, п. 5: поправил одну границу — вторая из анализатора ещё не подтверждена.
test('поправил нижнюю границу — верхняя из анализатора ждёт подтверждения; «Отменить» возвращает только её', async () => {
  ANALYTES = [analyte({ device_code: 'WBC', device_code_confirmed: 1, device_code_confirmed_device_id: 1, unit: '10^9/л' })];
  SENT = MINDRAY;
  const root = await mountPanels();
  findButtonByText(root, /Заполнить из анализатора/).click();
  await tick();
  const nums = () => walk(rowsOf(root)[0]).filter((n) => n.tagName === 'INPUT' && n.attrs.type === 'number');
  const [low, high] = nums();
  assert.deepEqual([low.value, high.value].map(String), ['4', '10']);
  low.value = '3.5';
  low.dispatchEvent({ type: 'input', target: low });
  assert.equal(low.style.fontStyle, '', 'поправленная граница — не курсивом');
  assert.equal(high.style.fontStyle, 'italic', 'вторая ещё ждёт');
  await save(root);
  assert.match(String(toastMsg), /Проверьте строки, заполненные из анализатора/, 'верхняя граница не подтверждена — не сохраняется');
  findButtonByText(root, /Отменить заполнение/).click();
  await tick();
  await save(root);
  const [r] = savedRows();
  assert.deepEqual([r.ref_low, r.ref_high], [3.5, null], 'своя правка осталась, неподтверждённая граница ушла');
});
