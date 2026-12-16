// ASTERISK_V1 (2026-12-16) — экран «Телефония», плитка своей АТС на Asterisk:
// подключение (адрес, пользователь AMI, номера сотрудников), проверка статусов
// пробными звонками, свои правила «Звонки → заявки» и памятка технику.
//
// Стенд — как у telephony-ring-address.test.mjs: поддельный DOM и сервер по RPC.
import { test } from 'node:test';
import assert from 'node:assert';

class F {
  constructor(t) { this.tagName = String(t).toUpperCase(); this.style = {}; this.children = []; this.attrs = {}; this.className = ''; this._t = ''; this._l = {}; this.dataset = {}; this.value = ''; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
  get firstChild() { return this.children[0] || null; }
  replaceChildren() { this.children.length = 0; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener() {}
  dispatchEvent(e) { for (const fn of this._l[e.type] || []) fn(e); return true; }
  click() { this.dispatchEvent({ type: 'click', currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
  focus() {} blur() {} scrollTo() {} remove() {} select() {}
  querySelector() { return null; } querySelectorAll() { return []; }
  get textContent() { return this._t; } set textContent(v) { this._t = String(v); this.children.length = 0; }
  get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
  get isConnected() { return true; }
}
class TX extends F { constructor(t) { super('#text'); this.nodeType = 3; this._t = String(t); } }
function mk(t) {
  const el = new F(t);
  if (el.tagName === 'TEMPLATE') {
    el.content = { firstChild: null };
    Object.defineProperty(el, 'innerHTML', { set(v) { const s = new F('svg'); s._t = String(v); el.content.firstChild = s; }, get() { return ''; } });
  }
  return el;
}
globalThis.Node = F;
globalThis.Event = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
const toastEl = mk('div');
let toastMsg = null;
Object.defineProperty(toastEl, 'textContent', { configurable: true, get() { return toastMsg; }, set(v) { toastMsg = String(v); } });
globalThis.document = { createElement: mk, createElementNS: (_n, t) => mk(t), createTextNode: (t) => new TX(t), head: mk('head'), body: mk('body'), documentElement: mk('html'),
  addEventListener() {}, removeEventListener() {}, getElementById: (id) => (id === 'toast' ? toastEl : null), querySelector() { return null; }, querySelectorAll() { return []; } };
const store = new Map();
const ls = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, clear: () => store.clear() };
ls.setItem('admin.lang', 'ru');
globalThis.localStorage = ls;
let confirmAnswer = true;
globalThis.window = { location: { hostname: 'localhost' }, localStorage: ls, addEventListener() {}, easymed: { state: { user: { id: 1, role: 'admin' } } }, confirm: () => confirmAnswer };
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true });   // в Node navigator — только getter
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();

const walk = (e, o = []) => { o.push(e); for (const c of e.children || []) walk(c, o); return o; };
const textOf = (el) => walk(el).map((n) => n._t || '').join('');
const byAttr = (root, a) => walk(root).filter((n) => n.attrs && a in n.attrs);
const findTileByText = (root, re) => walk(root).filter((n) => n.tagName === 'BUTTON' && /(^|\s)tel-prov(\s|$)/.test(String(n.className))).find((b) => re.test(textOf(b)));
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const jsonOk = (data) => ({ ok: true, json: async () => ({ data }) });
const jsonErr = (error, status = 400) => ({ ok: false, status, json: async () => ({ error }) });

const SETTINGS = { enabled: false, provider: 'binotel', api_key: '', api_secret_set: false, company_id: '', poll_interval_sec: 30, webhooks_enabled: false, public_base_url: '', last_poll_at: null, last_call_at: null, last_error: null };
const KINDS = [{ kind: 'onlinepbx', label: 'onlinePBX' }, { kind: 'asterisk', label: 'Asterisk' }];
const ROW = { id: 12, kind: 'asterisk', kind_label: 'Asterisk', name: 'АТС клиники', enabled: true, poll_interval_sec: 30,
  config: { domain: '192.168.1.50', user_name: 'easymed', default_extension: '101', staff_numbers: '100000-100099', number_format: 'short', out_prefix: '9', context: '' },
  secret_set: { ami_secret: true }, authorized: true, configured: true, last_poll_at: null, last_call_at: null, last_error: null };
const CFG = { stages: [{ key: 'in_process', label: 'В обработке', color: 'info', position: 1, is_active: 1, kind: 'open' }], sources: [], routing: [] };
const DISP = [
  { disposition: 'BUSY', seen_count: 1, last_seen_at: null, documented: true, action: 'ignore', stage_key: null },
  { disposition: 'ANSWER', seen_count: 4, last_seen_at: '2026-12-01T07:00:00Z', documented: true, action: 'create', stage_key: 'in_process' },
  { disposition: 'NOANSWER', seen_count: 0, last_seen_at: null, documented: true, action: 'create', stage_key: 'in_process' },
  { disposition: 'WEIRD', seen_count: 2, last_seen_at: null, documented: false, action: 'ignore', stage_key: null },
];
const STATION = { live: true, calls: [
  { at: '2026-12-01T07:10:00Z', from: '101', to: '102', kind: 'internal', disposition: 'ANSWER' },
  { at: '2026-12-01T07:11:00Z', from: '998900000001', to: '101', kind: 'in', disposition: 'NOANSWER' },
  { at: '2026-12-01T07:12:00Z', from: '101', to: '998900000002', kind: 'out', disposition: 'ANSWER' },
] };
let providers, station, saved, tested, testAnswer, dispBodies, stationCalls;
function reset() {
  providers = [JSON.parse(JSON.stringify(ROW))]; station = () => jsonOk(JSON.parse(JSON.stringify(STATION)));
  saved = []; tested = []; testAnswer = { ok: true }; dispBodies = []; stationCalls = []; toastMsg = null;
}
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const body = opts && opts.body ? JSON.parse(opts.body) : null;
  const name = u.startsWith('/api/rpc/') ? u.slice('/api/rpc/'.length) : '';
  if (name === 'telephony_settings_get') return jsonOk({ ...SETTINGS });
  if (name === 'telephony_providers_list') return jsonOk({ kinds: KINDS, providers });
  if (name === 'telephony_provider_save') { saved.push(body); return jsonOk({ ...ROW, ...body, id: 12 }); }
  if (name === 'telephony_provider_test') { tested.push(body); return jsonOk(testAnswer); }
  if (name === 'telephony_station_calls') { stationCalls.push(body); return station(); }
  if (name === 'telephony_dispositions') { dispBodies.push(body); return jsonOk(body && body.provider === 'asterisk' ? DISP : []); }
  if (name === 'telephony_recent_calls') return jsonOk([]);
  if (name === 'crm_config_get') return jsonOk(CFG);
  if (u.startsWith('/api/db')) return jsonOk([]);
  return jsonOk({});
};
const { renderTelephonySettings } = await import('../views/telephony-settings.js');
const button = (root, re) => walk(root).find((n) => n.tagName === 'BUTTON' && re.test(textOf(n)));
const input = (root, re) => walk(root).find((n) => n.tagName === 'INPUT' && re.test(n.attrs.placeholder || ''));
const more = (root, f) => walk(root).find((n) => n.attrs && n.attrs['data-tel-more'] === f);
async function screen() { const root = mk('div'); await renderTelephonySettings(root, { onNavigate() {} }); await tick(40); return root; }
async function openLine() { const root = await screen(); findTileByText(root, /АТС клиники/).click(); await tick(60); return root; }

test('добавить свою АТС: вид назван по-человечески; без адреса, имени и пароля не уходит, и ошибка называет своё поле; сохранение шлёт номера сотрудников', async () => {
  reset(); providers = [];
  const root = await screen();
  findTileByText(root, /Добавить провайдера/).click(); await tick();
  button(root, /Своя АТС на Asterisk \(FreePBX, Issabel\)/).click(); await tick(60);
  const save = button(root, /Сохранить подключение/);
  save.click(); await tick();
  assert.strictEqual(toastMsg, 'Введите адрес АТС.');
  input(root, /192\.168\.1\.50/).value = ' 192.168.1.50 ';
  save.click(); await tick();
  assert.strictEqual(toastMsg, 'Введите имя пользователя AMI.');
  input(root, /easymed/).value = 'easymed';
  save.click(); await tick();
  assert.strictEqual(toastMsg, 'Введите пароль пользователя AMI.');
  assert.strictEqual(saved.length, 0);

  walk(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'password').value = 'amipass';
  more(root, 'staff_numbers').value = ' 100000-100099, 998901234567 ';
  more(root, 'default_extension').value = '101';
  save.click(); await tick(60);
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].kind, 'asterisk');
  assert.deepStrictEqual(saved[0].secret, { ami_secret: 'amipass' });
  assert.strictEqual(saved[0].config.domain, '192.168.1.50');
  assert.strictEqual(saved[0].config.user_name, 'easymed');
  assert.strictEqual(saved[0].config.staff_numbers, '100000-100099, 998901234567');
  assert.strictEqual(saved[0].config.default_extension, '101');
});

test('сохранённая линия: поля заполнены, пароль не показан; проверка шлёт введённое, а предупреждение сервера видно рядом с «работает»', async () => {
  reset();
  const root = await openLine();
  assert.strictEqual(more(root, 'staff_numbers').value, '100000-100099');
  assert.strictEqual(more(root, 'out_prefix').value, '9');
  const short = walk(more(root, 'number_format')).find((n) => n.tagName === 'OPTION' && n.attrs.value === 'short');
  assert.ok('selected' in short.attrs, 'сохранённый вид набора не выбран в списке');
  const text = textOf(root);
  assert.ok(text.includes('Пароль пользователя AMI: сохранён (заменить)'));
  assert.ok(!text.includes('Интервал опроса, секунд'), 'свою АТС не опрашивают — интервала нет');
  assert.ok(text.includes('Звонки, которые прошли, пока главный компьютер был выключен, в журнал не попадут.'));

  testAnswer = { ok: true, note: 'Звонки в журнал пойдут, но кнопка «Позвонить» работать не будет: дайте пользователю AMI право write: originate.' };
  button(root, /Проверить подключение/).click(); await tick(60);
  assert.strictEqual(tested[0].id, 12);
  assert.strictEqual(tested[0].config.domain, '192.168.1.50');
  assert.strictEqual(tested[0].config.user_name, 'easymed');
  assert.ok(/Подключение работает\. Звонки в журнал пойдут/.test(textOf(root)), 'предупреждение о правах потерялось');
});

test('проверка статусов: звонок между своими помечен «в CRM не идёт», от пациента — входящий; «Обновить» перечитывает', async () => {
  reset();
  const root = await openLine();
  const card = byAttr(root, 'data-station-check')[0];
  assert.ok(card, 'карточки проверки нет');
  assert.ok(stationCalls.length >= 1);
  assert.deepStrictEqual(stationCalls[0], { id: 12 });
  const rows = byAttr(card, 'data-station-kind');
  assert.deepStrictEqual(rows.map((r) => r.attrs['data-station-kind']), ['internal', 'in', 'out']);
  assert.ok(/Между своими — в CRM не идёт/.test(textOf(rows[0])));
  assert.ok(/Входящий от пациента/.test(textOf(rows[1])));
  assert.ok(/Исходящий пациенту/.test(textOf(rows[2])));
  assert.strictEqual(byAttr(card, 'data-station-off').length, 0);

  const before = stationCalls.length;
  station = () => jsonOk({ live: false, calls: [] });
  byAttr(card, 'data-station-reload')[0].click(); await tick(60);
  assert.strictEqual(stationCalls.length, before + 1);
  assert.strictEqual(byAttr(card, 'data-station-kind').length, 0);
  assert.strictEqual(byAttr(card, 'data-station-off').length, 1, 'нет связи — об этом не сказано');
});

test('сервер старее экрана: проверка статусов говорит об этом, остальное живёт', async () => {
  reset();
  station = () => jsonErr({ code: 'rpc_not_implemented', message: 'RPC not implemented: telephony_station_calls' }, 501);
  const root = await openLine();
  assert.ok(/Проверка недоступна: сервер ещё не обновлён\./.test(textOf(byAttr(root, 'data-station-check')[0])));
  assert.ok(textOf(root).includes('Как подключить'));
});

test('«Звонки → заявки» у своей АТС — её статусы: шесть известных по порядку, незнакомый, который она прислала, — следом', async () => {
  reset();
  const root = await openLine();
  assert.ok(dispBodies.some((b) => b && b.provider === 'asterisk'), 'правила спрошены не у этой линии');
  const text = textOf(root);
  assert.ok(text.includes('Это статусы вашей АТС.'));
  assert.ok(text.includes('в CRM они не попадают'));
  const at = ['ANSWER', 'NOANSWER', 'BUSY', 'CANCEL', 'CONGESTION', 'CHANUNAVAIL', 'WEIRD'].map((c) => text.lastIndexOf(c));
  assert.ok(at.every((i) => i >= 0), 'не все статусы на экране: ' + at.join(','));
});

test('инструкция технику: только право читать и звонить, адрес одного компьютера и никакого интернета', async () => {
  reset();
  const root = await openLine();
  const text = textOf(root);
  assert.ok(text.includes('read = call'));
  assert.ok(text.includes('write = originate,reporting'));
  assert.ok(text.includes('deny = 0.0.0.0/0.0.0.0'));
  assert.ok(text.includes('В интернет этот порт открывать нельзя.'));
});

test('«Звонит»: звонок группе — мой, если среди трубок есть моя; чужой — только когда её там нет', async () => {
  const { pickRinging, ringsAt } = await import('../crm-ring-logic.js');
  const group = { uuid: 'a', direction: 'in', state: 'ringing', callee: '', exts: ['101', '102'] };
  assert.deepStrictEqual(ringsAt(group), ['101', '102']);
  assert.strictEqual(pickRinging([group], { ext: '102' }).foreign, false);
  assert.strictEqual(pickRinging([group], { ext: '205' }).foreign, true);
  // Прежние линии называют одну трубку — как было.
  const one = { uuid: 'b', direction: 'in', state: 'ringing', callee: '101' };
  assert.deepStrictEqual(ringsAt(one), ['101']);
  assert.strictEqual(pickRinging([one], { ext: '101' }).foreign, false);
  assert.strictEqual(pickRinging([one], { ext: '102' }).foreign, true);
  assert.strictEqual(pickRinging([{ ...one, callee: '' }], { ext: '102' }).foreign, false, 'не сказано, где звонит, — не чужой');
});
