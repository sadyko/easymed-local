// CALENDAR_BOOKING_V1 — «Календарь записи» РИСУЕТ ЗАПИСЬ.
//
// Это главный тест задачи, и проверяет он ровно то, чего этот экран не делал
// никогда: чтобы в сетке ОКАЗАЛСЯ приём. Экран существовал два года, был
// полностью написан — рейка, сетка, перетаскивание, статусы — и показывал
// пустоту в каждой клинике, потому что каждый его запрос просил колонки,
// которых нет, сервер отвечал 400, а ответ гасился в catch. Пустая сетка
// выглядит как «сегодня никого не записали», поэтому никто и не заметил.
//
// Поэтому стенд здесь НЕ ЗАГЛУШКА ОТВЕТОВ, а НАСТОЯЩАЯ ЦЕПОЧКА: фальшивый
// fetch пропускает запросы экрана через настоящий компилятор запросов
// (server/db/query-compiler.js) с настоящим реестром и настоящую SQLite в
// памяти, прошедшую все миграции, а вызовы RPC — через настоящий реестр
// обработчиков. Заглушённые ответы дали бы зелёный тест и на старом коде: он
// сломался НА ГРАНИЦЕ «реестр — экран», и границу нельзя подменять.
//
// Проверяется:
//   • приём виден в сетке — пациент, время, врач, услуга;
//   • ось кабинетов рисуется и та же запись оказывается в дорожке кабинета;
//   • подсказка карточки НЕСЁТ СТАТУС;
//   • колонка, у которой сегодня выходной, затенена вся — окно приходит с
//     сервера, экран его не выдумывает;
//   • ошибка загрузки ПОКАЗЫВАЕТСЯ, а не превращается в пустую сетку.

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ─── крошечный DOM (стенд kitchen-sheet/discharge-view) ─────────────────────
class F {
  constructor(t) {
    this.tagName = String(t).toUpperCase(); this.style = {}; this.children = []; this.attrs = {};
    this.className = ''; this._t = ''; this._l = {}; this.dataset = {};
    this.value = ''; this.checked = false; this.disabled = false;
  }
  appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
  get firstChild() { return this.children[0] || null; }
  replaceChildren() { this.children.length = 0; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener() {}
  dispatchEvent(e) { for (const fn of this._l[e.type] || []) fn(e); return true; }
  click() { this.dispatchEvent({ type: 'click', currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
  focus() {} blur() {} scrollTo() {}
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  getBoundingClientRect() { return { top: 10, left: 10, right: 200, bottom: 60, width: 190, height: 50 }; }
  querySelector() { return null; }
  querySelectorAll(sel) {
    const cls = String(sel).replace(/^\./, '');
    return walk(this).filter((n) => String(n.className).split(/\s+/).includes(cls));
  }
  get textContent() { return this._t; }
  set textContent(v) { this._t = String(v); this.children.length = 0; }
  get classList() {
    const s = this;
    return {
      contains: (c) => String(s.className).split(/\s+/).includes(c),
      add(c) { if (!String(s.className).split(/\s+/).includes(c)) s.className = (s.className + ' ' + c).trim(); },
      remove(c) { s.className = String(s.className).split(/\s+/).filter((x) => x && x !== c).join(' '); },
      toggle() {},
    };
  }
  get isConnected() { return true; }
}
class TX extends F { constructor(t) { super('#text'); this.nodeType = 3; this._t = String(t); } }
const mk = (t) => { const e = new F(t); if (String(t).toLowerCase() === 'template') e.content = new F('#fragment'); return e; };
globalThis.Node = F;
globalThis.Event = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
// CRM_REAL_BOOKING_V1 — У ДОКУМЕНТА ПОЯВИЛИСЬ НАСТОЯЩИЕ СЛУШАТЕЛИ.
//
// Карточка приёма открывается не щелчком по блоку, а отпусканием мыши: экран
// начинает перетаскивание (mousedown на блоке) и решает на mouseup, тянули его
// или просто нажали. Оба хвоста висят на ДОКУМЕНТЕ, и с немым стендом карточку
// нельзя было открыть вовсе — то есть нельзя было и проверить, что в ней
// написано.
const _docL = {};
globalThis.document = {
  createElement: mk, createElementNS: (_n, t) => mk(t), createTextNode: (t) => new TX(t),
  head: mk('head'), body: mk('body'), documentElement: mk('html'),
  addEventListener(t, fn) { (_docL[t] || (_docL[t] = [])).push(fn); },
  removeEventListener(t, fn) { if (_docL[t]) _docL[t] = _docL[t].filter((f) => f !== fn); },
  dispatchEvent(e) { for (const fn of (_docL[e.type] || []).slice()) fn(e); return true; },
  getElementById() { return null; },
};
// I18N_LOCALE_PIN_V1 — язык пришпилен к ru ДО импорта экрана.
//
// RCAL_MAX_COLUMNS_IMPORT_V1 — хранилище стало НАСТОЯЩИМ (было немое: getItem
// всегда отдавал null, setItem молчал). Рабочий набор регистратора — врачи,
// число дней и шаг сетки — живёт именно здесь и читается ДО первой отрисовки,
// поэтому «у регистратора не открывается, у администратора открывается»
// воспроизводится только через него. Каждая отрисовка стенда чистит хранилище,
// чтобы набор одного теста не протёк в следующий.
const LS = new Map();
globalThis.localStorage = {
  getItem: (k) => (k === 'admin.lang' ? 'ru' : (LS.has(k) ? LS.get(k) : null)),
  setItem: (k, v) => { LS.set(k, String(v)); },
  removeItem: (k) => { LS.delete(k); },
  clear: () => LS.clear(),
};
globalThis.window = { location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, innerWidth: 1440, innerHeight: 900, addEventListener() {}, open: () => null };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();

function walk(e, o = []) { for (const c of e.children || []) { o.push(c); walk(c, o); } return o; }
const textOf = (el) => [el, ...walk(el)].map((n) => n._t || '').join(' ');
const byClass = (el, cls) => walk(el).filter((n) => String(n.className).split(/\s+/).includes(cls));
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

// ─── настоящая база + настоящий компилятор за фальшивым fetch ───────────────
const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { compile } = await import('../../../../server/db/query-compiler.js');
const { getRpc } = await import('../../../../server/services/rpc/index.js');

const USER = { id: 1, role: 'admin', extra_roles: [] };
let DB = null;
let FAIL_TABLE = null;   // «пусть этот запрос упадёт» — для проверки честности ошибки
const DB_CALLS = [];     // что экран спросил у /api/db — «лишний запрос» это тоже поведение
let FAIL_RPC = null;     // REPEAT_VISIT_V1 (полировка, п. 18) — «пусть этот RPC ответит отказом»: { name, error }

globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const body = JSON.parse((opts && opts.body) || '{}');
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  const bad = (message) => ({ ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message } }) });

  if (u.startsWith('/api/rpc/')) {
    const name = decodeURIComponent(u.slice('/api/rpc/'.length));
    const handler = getRpc(name);
    if (!handler) return { ok: false, status: 501, json: async () => ({ error: { message: 'no rpc ' + name } }) };
    if (FAIL_RPC && FAIL_RPC.name === name) return { ok: false, status: 409, json: async () => ({ error: FAIL_RPC.error }) };
    try { return ok(await handler(DB, body, USER)); }
    catch (e) { return { ok: false, status: e.status || 500, json: async () => ({ error: { code: e.code, message: e.message, params: e.params } }) }; }
  }
  if (u === '/api/db') {
    DB_CALLS.push(body);
    if (FAIL_TABLE && body.table === FAIL_TABLE) return bad('unknown column');
    let compiled;
    try { compiled = compile(body, USER); } catch (e) { return bad(e.message); }
    const rows = DB.prepare(compiled.sql).all(...compiled.params);
    if (compiled.meta.single === 'single') return ok(rows[0]);
    if (compiled.meta.single === 'maybe') return ok(rows[0] ?? null);
    return ok(rows);
  }
  return { ok: false, status: 404, json: async () => ({ error: { message: 'no route ' + u } }) };
};

const { becomeSecondary } = await import('../../../../server/services/branch-sync/identity.js');
const { exportCatalogue, applyCatalogue } = await import('../../../../server/services/branch-sync/catalogue.js');

const { renderRoomCalendar } = await import('../views/room-calendar.js');
// RCAL_MAX_COLUMNS_IMPORT_V1 — заглушку «Календарь записи не открылся» рисует
// НЕ календарь, а вкладка-хост: она ловит исключение отрисовки. Чтобы тест
// видел ровно то, что видит регистратура, календарь монтируется через
// настоящий mountCalendarInto, а не зовётся напрямую.
const { mountCalendarInto } = await import('../views/patients-hub.js');

// ─── посев ──────────────────────────────────────────────────────────────────
// День берётся ЗАВТРАШНИЙ и приводится к рабочему дню недели: сетка не должна
// зависеть от того, в какой день года запущен тест, а «сегодня» отсекало бы
// прошедшие часы.
function nextWeekday(offset = 1) {
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// RCAL_MAX_COLUMNS_IMPORT_V1 — «первые шесть врачей» из жизни регистратуры.
// В стенде врач был один, поэтому предел в 24 колонки не достигался НИКОГДА и
// ветка подсказки степпера не исполнялась ни разу. Пятеро добавленных врачей —
// не украшение стенда, а само условие поломки.
const EXTRA_DOCTORS = [
  [71, 'abdullaeva', 'Абдуллаева Нигора', 'терапевт'],
  [72, 'ganiev', 'Ганиев Тимур', 'кардиолог'],
  [73, 'dadajonova', 'Дадажонова Малика', 'невролог'],
  [74, 'ermatov', 'Ерматов Санжар', 'хирург'],
  [75, 'jurayev', 'Жураев Бекзод', 'офтальмолог'],
];

function seed({ doctorOff = false, cross = false, stale = false, nodoc = false, cancelled = false, liveQueue = false, manyDoctors = false, crm = false, lines = false, docref = false, diag = 0, hours = ['09:00', '18:00'], lunch = null, absent = null } = {}) {
  const db = openDb(':memory:');
  migrate(db);
  const day = nextWeekday();
  // STAFF_HOURS_V1 (шаг 15) — absent: 'vacation' | 'sick' | 'day_off' — исключение «Рабочих
  // часов» у врача Петрова (id 7) на посеянный день (вставляется ниже, после врача).
  const wh = {};
  // OFFHOURS_LABEL_EVERY_STEP_V1 — lunch: обед врача ['13:00','14:00'] (закрытый промежуток внутри дня).
  for (const k of WD) wh[k] = { enabled: true, from: hours[0], to: hours[1], ...(lunch ? { lunchEnabled: true, lunchFrom: lunch[0], lunchTo: lunch[1] } : {}) };   // hours — RCAL_TRIM_V1
  if (doctorOff) wh[WD[day.getDay()]] = { enabled: false, from: '09:00', to: '18:00' };

  // ЭТА УСТАНОВКА — ФИЛИАЛ B, и буква берётся ДО первого пациента: установке,
  // уже выдавшей номера под своей буквой, becomeSecondary отказывает
  // (миграция 080). Раньше здесь стоял главный филиал, и это прятало ошибку:
  // у ГЛАВНОЙ клиники приписку врачей ставит местный администратор, поэтому у
  // неё межфилиальный календарь работал и на сломанном справочнике. Ломалось
  // у филиала — вот филиал и стоит.
  if (cross) becomeSecondary(db, { letter: 'B', name: 'Второй корпус' });

  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, specialty, working_hours) VALUES (1,'adm','x','Админ','admin',0,'','')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, specialty, working_hours) VALUES (7,'doc','x','Петров Пётр','doctor',1,'терапевт',?)").run(JSON.stringify(wh));
  // RCAL_REFERENCE_LAYOUT_V1 — подпись слота «филиал · режим приёма» берёт
  // режим из НАСТОЯЩЕЙ колонки scheduling_mode, той же, что читает мастер
  // визита. Врач живой очереди заводится тем же полем, а не флагом в экране.
  if (liveQueue) db.prepare("UPDATE users SET scheduling_mode = 'live_queue' WHERE id = 7").run();
  if (absent) {
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('exc-rcal-1', 7, ?, ?, ?)")
      .run(absent, isoOf(day), isoOf(day));
  }
  if (manyDoctors) {
    for (const [id, login, name, spec] of EXTRA_DOCTORS) {
      db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, specialty, working_hours) VALUES (?,?,'x',?,'doctor',1,?,?)")
        .run(id, login, name, spec, JSON.stringify(wh));
    }
  }
  db.prepare("INSERT INTO patients (id, full_name, phone) VALUES (3,'Иванов Иван','+998901112233')").run();
  db.prepare("INSERT INTO floors (id, name, level) VALUES (1,'2-й этаж',2)").run();
  db.prepare("INSERT INTO rooms (id, name, code, room_type, floor_id) VALUES (11,'Кабинет 201','201','consultation',1)").run();
  db.prepare("INSERT INTO services (id, name, price, duration_minutes) VALUES (21,'Консультация терапевта',100000,30)").run();

  const start = new Date(day); start.setHours(10, 0, 0, 0);
  db.prepare(`INSERT INTO visits (id, patient_id, doctor_id, room_id, service_id, visit_date, duration_minutes, status)
              VALUES (55, 3, 7, 11, 21, ?, 30, 'confirmed')`).run(start.toISOString());

  // CRM_REAL_BOOKING_V1 — ЗАЯВКА КОЛЛ-ЦЕНТРА, ДЕРЖАЩАЯ ЭТОТ ВИЗИТ. Ссылка
  // живёт на СТРОКЕ заявки (миграция 142): у заявки на три дня три строки и
  // три визита, и «из какой заявки эта запись» — вопрос к строке, а не к
  // заявке.
  if (crm) {
    db.prepare("INSERT INTO crm_requests (id, full_name, phone, source, note, status, patient_id) VALUES (77,'Иванов Иван','+998901112233','call','','scheduled',3)").run();
    db.prepare("INSERT INTO crm_request_services (id, request_id, service_id, scheduled_date, status, visit_id) VALUES (301, 77, 21, ?, 'pending', 55)")
      .run(isoOf(day));
  }

  // DOCTOR_REFERRAL_DESK_V1 — НАПРАВЛЕНИЕ ВРАЧА: строку визита завёл врач Сидоров (у него
  // свой внутренний источник — триггер мигр. 122) к другому исполнителю.
  if (docref) {
    db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor) VALUES (8,'sid','x','Сидоров Сидор','doctor',1)").run();
    const src = db.prepare('SELECT id FROM referral_sources WHERE doctor_id = 8').get().id;
    db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, status, created_by, referred_by_source_id) VALUES (55, 21, 7, 'added', 8, ?)").run(src);
  }

  // CRM_CALENDAR_MIRROR_V1 — у записи несколько услуг (строки visit_services):
  // запись из CRM и запись колл-центра несут их все, а не одну головную.
  if (lines) {
    // DIAG_ROUTE_V1 (D1) — анализ — группой «Лаборатория»: без группы услуга легла бы в
    // «Консультации» (умолчание колонки), а услуге кабинета исполнитель нужен всегда.
    db.prepare("INSERT INTO services (id, name, price, type) VALUES (22,'Анализ крови',40000,'lab')").run();
    db.prepare("INSERT INTO visit_services (visit_id, service_id, status) VALUES (55, 21, 'added'), (55, 22, 'added')").run();
  }
  // DIAG_ROUTE_V1 (D1) — УЗИ группы «Диагностика», «без врача»; отмечено diag сонологам (9, 12).
  if (diag) {
    db.prepare("INSERT INTO services (id, name, price, type, requires_doctor) VALUES (24,'УЗИ брюшной полости',150000,'imaging',0)").run();
    const rates = JSON.stringify([{ service_id: 24, percentage: 0 }]);
    const U = db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, specialty, working_hours, service_rates) VALUES (?,?,'x',?,?,1,'УЗИ',?,?)");
    // DIAG_ROUTE_V1 (3.22.0, ревью L-4) — diag 3: услуга отмечена одной медсестре (не врачу).
    if (diag === 3) db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, specialty, working_hours, service_rates) VALUES (13,'ecg','x','Медсестра ЭКГ','nurse',0,'',?,?)").run(JSON.stringify(wh), rates);
    else U.run(9, 'uzi1', 'Сонолог Первый', 'doctor', JSON.stringify(wh), rates);
    if (diag === 2) U.run(12, 'uzi2', 'Сонолог Второй', 'head_doctor', JSON.stringify(wh), rates);
  }
  // Разбор ревью (M4): строки, которые уже не «в смете», — выставленная,
  // начатая и выданный товар.
  if (lines === 'mixed') {
    db.prepare("INSERT INTO services (id, name, price) VALUES (23,'УЗИ',150000)").run();
    db.prepare("INSERT INTO products (id, name) VALUES (5,'Бинт')").run();
    db.prepare("INSERT INTO invoices (id, invoice_number, visit_id, patient_id, total_amount, status) VALUES (900,'INV-900',55,3,100000,'unpaid')").run();
    db.prepare("INSERT INTO invoice_items (id, invoice_id, service_id, description, quantity, unit_price, total) VALUES (901,900,21,'Консультация',1,100000,100000)").run();
    db.prepare('UPDATE visit_services SET invoice_item_id = 901 WHERE visit_id = 55 AND service_id = 21').run();
    db.prepare("INSERT INTO visit_services (visit_id, service_id, status) VALUES (55, 23, 'in_progress')").run();
    db.prepare("INSERT INTO visit_services (visit_id, clinic_item_id, quantity, status) VALUES (55, 5, 1, 'added')").run();
  }

  // PASTEL_IDENTITY_V1 — отменённый приём ТОГО ЖЕ врача, что и действующий:
  // только так проверяется, что отмена читается не цветом (цвет у них общий).
  if (cancelled) {
    const c = new Date(day); c.setHours(14, 0, 0, 0);
    db.prepare(`INSERT INTO visits (id, patient_id, doctor_id, room_id, service_id, visit_date, duration_minutes, status)
                VALUES (60, 3, 7, 11, 21, ?, 30, 'cancelled')`).run(c.toISOString());
  }

  // CROSS_BRANCH_CALENDAR_V1 — сеть из двух зданий и случаи, ради которых экран
  // переписывался: чужая запись, наша неподтверждённая запись в чужое здание,
  // настоящее столкновение внутри часа между обменами, застоявшееся ожидание и
  // приехавшая запись без врача.
  //
  // СЕТЬ СТРОИТСЯ НАСТОЯЩИМ СПРАВОЧНИКОМ. Раньше здесь стояло
  // `INSERT INTO users (… branch_id) VALUES (9, …, 77)` — приписка ставилась
  // рукой, а справочник её не вёз, и тест был зелёным на состоянии, которого в
  // жизни не бывает: у настоящего филиала врач соседнего здания приезжал без
  // приписки, и экран считал его своим. Теперь врач соседнего здания ПРИЕЗЖАЕТ
  // — со зданием и графиком, — и если это сломается, тесты покраснеют сами.
  if (cross) {
    const main = openDb(':memory:');
    migrate(main);
    main.prepare("UPDATE branches SET name = 'Главный корпус' WHERE letter = 'A'").run();
    main.prepare("INSERT INTO branches (name, letter) VALUES ('Второй корпус','B')").run();
    const aId = main.prepare("SELECT id FROM branches WHERE letter = 'A'").get().id;
    const bId = main.prepare("SELECT id FROM branches WHERE letter = 'B'").get().id;
    main.prepare("INSERT INTO users (username, password_hash, full_name, role, is_doctor, specialty, working_hours, branch_id) VALUES ('doc','x','Петров Пётр','doctor',1,'терапевт',?,?)")
      .run(JSON.stringify(wh), bId);
    main.prepare("INSERT INTO users (username, password_hash, full_name, role, is_doctor, specialty, working_hours, branch_id) VALUES ('karimov','x','Каримов Рустам','doctor',1,'хирург',?,?)")
      .run(JSON.stringify(wh), aId);
    db.transaction(() => applyCatalogue(db, exportCatalogue(main)))();
    main.close();

    // Врача соседнего здания завёл СПРАВОЧНИК — его id выдала эта база.
    const karimov = db.prepare("SELECT id FROM users WHERE username = 'karimov'").get().id;

    // Возраст картинки соседа — ровно то, что читает «данные на HH:MM».
    const asOf = new Date(day); asOf.setHours(8, 40, 0, 0);
    db.prepare("INSERT INTO control_state (key, value) VALUES ('branch_sync_peer_snapshot', ?)")
      .run(JSON.stringify({ A: { at: asOf.toISOString(), generated_at: asOf.toISOString() } }));

    const far = new Date(day); far.setHours(11, 0, 0, 0);
    db.prepare(`INSERT INTO visits (id, uid, sync_origin, patient_id, doctor_id, service_id, visit_date, duration_minutes, status, booked_at)
                VALUES (56, 'uid-far', 'A', 3, ?, 21, ?, 30, 'scheduled', '2026-09-01T08:00:00.000Z')`)
      .run(karimov, far.toISOString());
    const wait = new Date(day); wait.setHours(13, 0, 0, 0);
    // Наша запись в чужое здание. booked_at — начало ожидания: свежая или
    // застоявшаяся, смотря что проверяем.
    const booked = stale
      ? new Date(Date.now() - 200 * 60000).toISOString()
      : new Date(Date.now() - 12 * 60000).toISOString();
    db.prepare(`INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status, cross_branch, cross_branch_seq, booked_at)
                VALUES (57, 3, ?, 21, ?, 30, 'scheduled', 'A', 999999, ?)`)
      .run(karimov, wait.toISOString(), booked);
    // Столкновение: то же время, что у чужой записи 56, но занято позже нами.
    // booked_at у неё — то же ожидание, что у 57: она тоже наша и тоже ждёт
    // квитанции. Спор с приехавшей 56 она всё равно проигрывает — та записана
    // 1 сентября, то есть заведомо раньше.
    db.prepare(`INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status, cross_branch, cross_branch_seq, booked_at)
                VALUES (58, 3, ?, 21, ?, 30, 'scheduled', 'A', 999999, ?)`)
      .run(karimov, far.toISOString(), booked);
    // ПРИЕХАВШАЯ ЗАПИСЬ БЕЗ ВРАЧА: логин её врача нам ещё не привезли
    // (сотрудники едут своим тактом), поэтому doctor_id пуст — ровно так её и
    // приземляет branch-sync/records.js.
    if (nodoc) {
      const nd = new Date(day); nd.setHours(15, 0, 0, 0);
      db.prepare(`INSERT INTO visits (id, uid, sync_origin, patient_id, service_id, visit_date, duration_minutes, status, booked_at)
                  VALUES (59, 'uid-nodoc', 'A', 3, 21, ?, 30, 'scheduled', '2026-09-01T07:00:00.000Z')`)
        .run(nd.toISOString());
    }
  }
  return { db, dayIso: isoOf(day) };
}

/** Рабочий набор оператора в хранилище ДО отрисовки (rcal-layout.js). */
const WORKING_SET_KEY = 'rcal.workingset.v1';
function putWorkingSet(ws) { LS.set(WORKING_SET_KEY, JSON.stringify(ws)); }

/** Отрисовать экран на нужный день. */
async function render({ doctorOff = false, failTable = null, cross = false, stale = false, nodoc = false, cancelled = false, liveQueue = false, manyDoctors = false, workingSet = null, crm = false, lines = false, docref = false, diag = 0, hours, lunch = null, absent = null } = {}) {
  const s = seed({ doctorOff, cross, stale, nodoc, cancelled, liveQueue, manyDoctors, crm, lines, docref, diag, hours, lunch, absent });
  if (DB) DB.close();
  DB = s.db;
  FAIL_TABLE = failTable;
  // Хранилище — часть входных данных отрисовки: чистое, если тест не попросил
  // запомненный набор.
  LS.clear();
  if (workingSet) putWorkingSet(workingSet);
  const box = mk('div');
  await renderRoomCalendar(box, { onNavigate: () => {}, embedded: false });
  // Дата по умолчанию — сегодня; переводим на посеянный день кнопкой «вперёд»
  // ровно так же, как это делает регистратура.
  const dateInp = walk(box).find((n) => String(n.className).includes('rcal-date'));
  dateInp.value = s.dayIso;
  dateInp.dispatchEvent({ type: 'change', target: dateInp });
  await flush();
  return { box, dayIso: s.dayIso };
}

/**
 * RCAL_MAX_COLUMNS_IMPORT_V1 — та же отрисовка, но ЧЕРЕЗ ВКЛАДКУ «Записи», как
 * в клинике: Пациенты → «Записи» зовут календарь из patients-hub.js, и ошибку
 * отрисовки ловит именно хост, превращая её в заглушку «Календарь записи не
 * открылся … Причина: …». Прямой вызов календаря такую заглушку не покажет
 * никогда — исключение просто улетит в тест, и проверять было бы нечего.
 */
async function renderViaHub(opts = {}) {
  const s = seed(opts);
  if (DB) DB.close();
  DB = s.db;
  FAIL_TABLE = null;
  LS.clear();
  if (opts.workingSet) putWorkingSet(opts.workingSet);
  const box = mk('div');
  const ok = await mountCalendarInto(box, { onNavigate: () => {} }, async () => renderRoomCalendar);
  await flush();
  return { box, dayIso: s.dayIso, ok };
}

// ═══════════════════════════════════════════════════════════════════════════

test('ЗАПИСЬ ВИДНА В СЕТКЕ — то, чего этот экран не делал никогда', async () => {
  const { box } = await render();

  const appts = byClass(box, 'rcal-appt');
  assert.equal(appts.length, 1, 'в сетке обязан оказаться ровно один приём: ' + appts.length);

  const card = textOf(appts[0]);
  assert.ok(/Иванов Иван/.test(card), 'на карточке нет пациента: ' + card);
  assert.ok(/10:00–10:30/.test(card), 'на карточке нет времени приёма: ' + card);
  assert.ok(/Петров Пётр/.test(card), 'на карточке нет врача (владелец: «пациент + врач»): ' + card);
  assert.ok(/Консультация терапевта/.test(card), 'на карточке нет услуги: ' + card);

  // И это не «что-то нарисовалось»: колонка врача подписана врачом, а счётчик
  // колонки показывает единицу.
  const head = byClass(box, 'rcal-colhead').map(textOf).join(' | ');
  assert.ok(/Петров Пётр/.test(head), 'колонки врачей не подписаны: ' + head);
  assert.ok(/терапевт/.test(head));
});

test('ось КАБИНЕТОВ рисуется, и та же запись оказывается в дорожке кабинета', async () => {
  const { box } = await render();

  const roomsBtn = walk(box).find((n) => n.tagName === 'BUTTON' && /Кабинеты/.test(textOf(n)));
  assert.ok(roomsBtn, 'переключателя «Кабинеты» нет — ось кабинетов владелец назвал прямо');
  roomsBtn.click();
  await flush();

  const head = byClass(box, 'rcal-colhead').map(textOf).join(' | ');
  assert.ok(/Кабинет 201/.test(head), 'колонки кабинетов не нарисовались: ' + head);
  // Этаж, а не буква здания: календарь показывает своё здание, и буква была бы
  // одинаковой на всех колонках (разбор — в шапке миграции 099).
  assert.ok(/2-й этаж/.test(head), 'у кабинета не подписан этаж: ' + head);

  const appts = byClass(box, 'rcal-appt');
  assert.equal(appts.length, 1, 'на оси кабинетов запись пропала');
  assert.ok(/Иванов Иван/.test(textOf(appts[0])));
});

// RCAL_TRIM_V1 (3.22.0, владелец по снимку календаря: «remove this gray areas and … not more than
// one line of this type of gray areas»). Полотно всегда начиналось с 08:00: кабинеты, открытые с
// 09:00, получали сверху час штриховки — три ряда при шаге 20. Теперь полотно — по окнам выбранных
// колонок, по шагу сетки.
const laneOf = (box, resId) => byClass(box, 'rcal-lane').find((l) => String(l.dataset.res) === String(resId));
const slotsOf = (lane) => byClass(lane, 'rcal-slot');
const isOff = (s) => String(s.className).split(/\s+/).includes('off');

test('RCAL_TRIM_V1: сетка начинается с открытия (09:00), а не с 08:00 — нерабочих рядов сверху и снизу нет', async () => {
  const { box } = await render({ workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step: 20 } });
  const slots = slotsOf(laneOf(box, 7));
  assert.ok(slots.length > 0, 'у врача нет дорожки');
  assert.equal(slots[0].attrs['data-min'], String(9 * 60), 'первый ряд — не 09:00: ' + slots[0].attrs['data-min']);
  assert.equal(slots[slots.length - 1].attrs['data-min'], String(18 * 60 - 20), 'последний ряд — не 17:40');
  assert.ok(!slots.some(isOff), 'у врача с 09:00 до 18:00 в сетке остались нерабочие ряды: ' + slots.filter(isOff).length);
  const labels = byClass(box, 'rcal-tlabel').map(textOf);
  assert.equal(labels[0].trim(), '09:00', 'первая подпись времени — не 09:00: ' + JSON.stringify(labels));
  assert.ok(byClass(box, 'rcal-appt').length === 1, 'запись в 10:00 пропала');
});

test('RCAL_TRIM_V1: неровное открытие (09:10 при шаге 20) — не больше одного нерабочего ряда сверху; подпись — начало полотна', async () => {
  const { box } = await render({ hours: ['09:10', '17:50'], workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step: 20 } });
  const slots = slotsOf(laneOf(box, 7));
  const lead = slots.findIndex((s) => !isOff(s));
  assert.equal(lead, 1, 'нерабочих рядов сверху ' + lead + ', а должен быть один (09:00–09:20)');
  assert.equal(slots[0].attrs['data-min'], String(9 * 60));
  const trail = slots.length - 1 - slots.map(isOff).lastIndexOf(false);
  assert.ok(trail <= 1, 'нерабочих рядов снизу ' + trail);
  assert.equal(byClass(box, 'rcal-tlabel').map(textOf)[0].trim(), '09:00');
});

// OFFHOURS_LABEL_EVERY_STEP_V1 (3.22.0, ревью OFFHOURS_CALM_V3). Закрытый час — тихая заливка
// (владелец отверг штриховку и тонкие линии: «too sharp to eyes», «still sharp»), а смысл
// несёт подпись «Не работает». Но на шаге 5 и 10 минут её не было вовсе (её держало правило
// высоты строки для подписи слота), а длинный закрытый промежуток подписывался только первой
// клеткой — прокрутил, и обед читается как свободное время.
// SLOT_LABEL_SPACING_V1 — подпись рабочей клетки не ближе часа к предыдущей подписи дорожки:
// полотно с 08:40 при шаге 20 подписывало 08:40 и 09:00 соседними рядами.
const minutesWith = (lane, cls) => slotsOf(lane).filter((s) => byClass(s, cls).length).map((s) => Number(s.attrs['data-min']));
const at = (h, m = 0) => h * 60 + m;

for (const step of [5, 10]) {
  test(`OFFHOURS_LABEL_EVERY_STEP_V1: шаг ${step} минут — обед подписан «Не работает»`, async () => {
    const { box } = await render({ lunch: ['13:00', '14:00'], workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step } });
    const lane = laneOf(box, 7);
    const off = minutesWith(lane, 'rcal-off-info');
    assert.ok(off.includes(at(13)), `на шаге ${step} закрытый обед не подписан: ${JSON.stringify(off)}`);
    const cell = slotsOf(lane).find((s) => s.attrs['data-min'] === String(at(13)));
    assert.match(textOf(cell), /Не работает/);
    assert.deepEqual(off, [at(13)], 'подпись «Не работает» стоит не только в начале часового обеда');
  });
}

test('OFFHOURS_LABEL_EVERY_STEP_V1: длинный закрытый промежуток подписан в начале и на каждом целом часе', async () => {
  const { box } = await render({ lunch: ['12:00', '15:00'], workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step: 15 } });
  assert.deepEqual(minutesWith(laneOf(box, 7), 'rcal-off-info'), [at(12), at(13), at(14)]);
});

test('OFFHOURS_LABEL_EVERY_STEP_V1: на шаге 5 длинный промежуток тоже повторяет подпись каждый час', async () => {
  const { box } = await render({ lunch: ['12:00', '15:00'], workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step: 5 } });
  assert.deepEqual(minutesWith(laneOf(box, 7), 'rcal-off-info'), [at(12), at(13), at(14)]);
});

test('OFFHOURS_LABEL_EVERY_STEP_V1: промежуток с 12:30 — подпись в начале, ближайший час (13:00) пропущен, дальше раз в час', async () => {
  const { box } = await render({ lunch: ['12:30', '15:00'], workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step: 15 } });
  assert.deepEqual(minutesWith(laneOf(box, 7), 'rcal-off-info'), [at(12, 30), at(14)]);
});

test('OFFHOURS_LABEL_EVERY_STEP_V1: закрыто с первой клетки полотна (09:00–17:00) — подпись сверху и раз в час до конца промежутка', async () => {
  const { box } = await render({ lunch: ['09:00', '17:00'], workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step: 20 } });
  const lane = laneOf(box, 7);
  assert.equal(slotsOf(lane)[0].attrs['data-min'], String(at(9)));
  assert.deepEqual(minutesWith(lane, 'rcal-off-info'), [9, 10, 11, 12, 13, 14, 15, 16].map((h) => at(h)));
  assert.ok(!minutesWith(lane, 'rcal-slot-info').some((m) => m < at(17)), 'подпись рабочего слота внутри закрытого промежутка');
  assert.ok(minutesWith(lane, 'rcal-slot-info').includes(at(17)), 'первая рабочая клетка после промежутка без подписи');
});

test('OFFHOURS_LABEL_EVERY_STEP_V1: дорожка «Не назначено» подписи «Не работает» не несёт', async () => {
  const { box } = await render({ cross: true, nodoc: true });   // запись без врача — дорожка «Не назначено» есть
  const un = laneOf(box, '__unassigned__');
  assert.ok(un, 'дорожки «Не назначено» нет — проверять нечего');
  assert.deepEqual(minutesWith(un, 'rcal-off-info'), [], '«Не работает» у дорожки, у которой нет графика');
});

test('SLOT_LABEL_SPACING_V1: полотно с 08:40 при шаге 20 — подписаны 08:40 и 10:00, но не 09:00', async () => {
  const { box } = await render({ hours: ['08:40', '18:00'], workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step: 20 } });
  const lane = laneOf(box, 7);
  assert.equal(slotsOf(lane)[0].attrs['data-min'], String(at(8, 40)));
  const lbl = minutesWith(lane, 'rcal-slot-info');
  assert.equal(lbl[0], at(8, 40), 'первая рабочая клетка полотна не подписана');
  assert.ok(!lbl.includes(at(9)), '08:40 и 09:00 подписаны соседними рядами: ' + JSON.stringify(lbl));
  assert.ok(lbl.includes(at(10)), 'раз в час подпись должна вернуться: ' + JSON.stringify(lbl));
  for (let i = 1; i < lbl.length; i += 1) assert.ok(lbl[i] - lbl[i - 1] >= 60, 'подписи ближе часа: ' + JSON.stringify(lbl));
});

test('SLOT_LABEL_SPACING_V1: перерыв до 12:45 — первая рабочая клетка после него подписана, 13:00 — нет, 14:00 — да', async () => {
  const { box } = await render({ lunch: ['12:00', '12:45'], workingSet: { resType: 'doctor', selected: { doctor: [7], room: [] }, period: 1, step: 15 } });
  const lbl = minutesWith(laneOf(box, 7), 'rcal-slot-info');
  assert.ok(lbl.includes(at(12, 45)), 'первая рабочая клетка после перерыва без подписи: ' + JSON.stringify(lbl));
  assert.ok(!lbl.includes(at(13)), '12:45 и 13:00 подписаны соседними рядами: ' + JSON.stringify(lbl));
  assert.ok(lbl.includes(at(14)), JSON.stringify(lbl));
  assert.ok(lbl.includes(at(9)) && lbl.includes(at(10)) && lbl.includes(at(11)), 'обычные часы до перерыва потеряли подпись: ' + JSON.stringify(lbl));
});

test('RCAL_TRIM_V1: кабинет подписан словом («Консультация · 2-й этаж»), а не ключом «consultation»; квадратик — иконка, у врача — его пастель', async () => {
  const { box } = await render();
  // Врач: квадратик в шапке колонки — тот же оттенок, что у его карточки в сетке.
  const docHead = byClass(box, 'rcal-colhead').find((c) => /Петров Пётр/.test(textOf(c)));
  const av = byClass(docHead, 'rcal-av')[0];
  const hue = (el) => String(el.className).split(/\s+/).find((c) => c.startsWith('pastel-'));
  assert.ok(hue(av), 'у квадратика врача нет цвета (раньше в style уходило имя класса av-N): ' + av.className);
  assert.equal(hue(av), hue(byClass(box, 'rcal-appt')[0]), 'цвет квадратика врача не совпадает с цветом его карточки');
  assert.ok(!(av.style && av.style.background), 'фон квадратика снова пишется в style: ' + (av.style && av.style.background));

  walk(box).find((n) => n.tagName === 'BUTTON' && /Кабинеты/.test(textOf(n))).click();
  await flush();
  const head = byClass(box, 'rcal-colhead').find((c) => /Кабинет 201/.test(textOf(c)));
  assert.ok(head, 'нет колонки кабинета');
  assert.ok(/Консультация · 2-й этаж/.test(textOf(head)), 'тип кабинета не словом: ' + textOf(head));
  assert.ok(!/consultation/.test(textOf(head)), 'в шапке остался ключ базы: ' + textOf(head));
  assert.ok(byClass(head, 'rcal-av-room').length === 1, 'у кабинета нет квадратика с иконкой');
});

test('подсказка карточки НЕСЁТ СТАТУС', async () => {
  const { box } = await render();
  const block = byClass(box, 'rcal-appt')[0];
  block.dispatchEvent({ type: 'mouseenter' });

  const tip = byClass(document.body, 'rcal-tip')[0] || (String(document.body.children.at(-1)?.className).includes('rcal-tip') ? document.body.children.at(-1) : null);
  assert.ok(tip, 'подсказка не появилась');
  const txt = textOf(tip);
  assert.ok(/Подтверждён/.test(txt), 'подсказка обязана называть статус: ' + txt);
  assert.ok(/10:00–10:30/.test(txt), 'подсказка обязана называть время: ' + txt);
  assert.ok(/Иванов Иван/.test(txt));
  assert.ok(/Петров Пётр/.test(txt));

  // Статус ещё и помечен на самих узлах — по нему красится карточка и кружок.
  const st = byClass(document.body, 'rcal-tip-st')[0];
  assert.equal(st.attrs['data-status'], 'confirmed');
  assert.equal(block.attrs['data-status'], 'confirmed');
});

test('выходной врача приходит С СЕРВЕРА: вся колонка затенена, свободных слотов нет', async () => {
  const { box } = await render({ doctorOff: true });
  const slots = byClass(box, 'rcal-slot');
  assert.ok(slots.length > 0, 'сетка не нарисовалась вовсе');
  assert.ok(slots.every((s) => String(s.className).includes('off')),
    'в выходной день у колонки не должно остаться ни одной рабочей клетки');
});

test('НЕ ЗАГРУЗИЛОСЬ — экран говорит об этом, а не притворяется пустым расписанием', async () => {
  const { box } = await render({ failTable: 'rooms' });
  const fail = byClass(box, 'rcal-fail');
  assert.equal(fail.length, 1, 'ошибка загрузки обязана быть показана: именно её молчание держало экран пустым');
  assert.ok(/кабинеты/.test(textOf(fail[0])), 'сообщение обязано назвать, ЧТО не загрузилось: ' + textOf(fail[0]));
  assert.equal(byClass(box, 'rcal-appt').length, 0);
});

// ═══════════════════════════════════════════════════════════════════════════
// CROSS_BRANCH_CALENDAR_V1 — «видеть и записывать в любой филиал»
// ═══════════════════════════════════════════════════════════════════════════
//
// Экран обязан не просто ПОКАЗАТЬ чужие записи, а показать их так, чтобы
// человек за стойкой не принял картинку часовой давности за живую. Здесь
// проверяется именно это — подписи, а не наличие прямоугольников.

test('чужая запись видна, попадает в колонку СВОЕГО врача и несёт букву здания', async () => {
  const { box } = await render({ cross: true });

  const cards = byClass(box, 'rcal-appt');
  assert.ok(cards.length >= 3, 'чужие записи не нарисовались: ' + cards.length);

  // Колонка врача Каримова — та, в которую приехала чужая запись. Раньше её не
  // было бы вовсе: без врача запись падала в «Не назначено».
  const head = byClass(box, 'rcal-colhead').map(textOf).join(' | ');
  assert.ok(/Каримов Рустам/.test(head), 'колонка врача соседнего здания не нарисована: ' + head);

  const far = cards.find((c) => /11:00–11:30/.test(textOf(c)) && /Главный корпус|A/.test(textOf(c)));
  assert.ok(far, 'у чужой карточки нет буквы здания: ' + cards.map(textOf).join(' | '));
  assert.ok(/данные на 08:40/.test(textOf(far)),
    'у чужой карточки нет отметки возраста — час старая картинка неотличима от живой: ' + textOf(far));
});

test('наша запись в чужое здание помечена «подтверждается», пока квитанции нет', async () => {
  const { box } = await render({ cross: true });
  const card = byClass(box, 'rcal-appt').find((c) => /13:00–13:30/.test(textOf(c)));
  assert.ok(card, 'запись в чужое здание не нарисована');
  assert.ok(/подтверждается/.test(textOf(card)),
    'без этой метки оператор считает, что соседнее здание уже знает о записи: ' + textOf(card));
  assert.ok(String(card.className).includes('rcal-appt-wait'));
});

test('настоящее столкновение НЕ ПРЯЧЕТСЯ: обе записи видны, поздняя помечена', async () => {
  const { box } = await render({ cross: true });
  const eleven = byClass(box, 'rcal-appt').filter((c) => /11:00–11:30/.test(textOf(c)));
  assert.equal(eleven.length, 2, 'обе спорящие записи обязаны остаться видимыми: ' + eleven.length);

  const marked = eleven.filter((c) => /двойная запись/.test(textOf(c)));
  assert.equal(marked.length, 1, 'помечена обязана быть ровно одна — более поздняя');
  assert.ok(String(marked[0].className).includes('rcal-appt-clash'));

  // И рядом сказано, что вообще происходит: возраст данных и правило спора.
  const note = byClass(box, 'rcal-far-note');
  assert.equal(note.length, 1, 'полоса про чужое здание обязана быть над сеткой');
  const txt = textOf(note[0]);
  assert.ok(/данные на 08:40/.test(txt), 'полоса обязана называть возраст картинки: ' + txt);
  assert.ok(/раз в час/.test(txt), 'остаточный риск решения владельца обязан быть назван словами: ' + txt);
});

test('переключатель зданий есть и фильтрует сетку', async () => {
  const { box } = await render({ cross: true });
  const sel = walk(box).filter((n) => n.tagName === 'SELECT'
    && (n.children || []).some((o) => /Все здания/.test(o._t || textOf(o))));
  assert.equal(sel.length, 1, 'переключателя зданий нет — «видеть любой филиал» начинается с него');

  const opts = sel[0].children.map((o) => o._t || textOf(o)).join(' | ');
  assert.ok(/Главный корпус/.test(opts), 'соседнее здание обязано быть в списке: ' + opts);

  sel[0].value = 'A';
  sel[0].dispatchEvent({ type: 'change', target: sel[0] });
  await flush();

  const cards = byClass(box, 'rcal-appt').map(textOf);
  assert.ok(cards.length > 0, 'выбор здания не должен опустошать сетку');
  assert.ok(!cards.some((c) => /Петров Пётр/.test(c)),
    'в здании A не должно быть приёмов врача здания B: ' + cards.join(' | '));
});

// ═══════════════════════════════════════════════════════════════════════════
// ЧЕГО ЭКРАНУ НЕ ХВАТАЛО: ВОЗРАСТ ОЖИДАНИЯ, ЗАПИСЬ БЕЗ ВРАЧА, ПРЕДУПРЕЖДЕНИЕ
// ═══════════════════════════════════════════════════════════════════════════

test('«подтверждается» НЕСЁТ ВОЗРАСТ: свежая и застоявшаяся читаются по-разному', async () => {
  const fresh = await render({ cross: true });
  const freshCard = byClass(fresh.box, 'rcal-appt').find((c) => /13:00–13:30/.test(textOf(c)));
  assert.ok(/подтверждается/.test(textOf(freshCard)));
  assert.ok(/\d+ мин/.test(textOf(freshCard)),
    'без возраста запись пятиминутной давности неотличима от висящей вторые сутки: ' + textOf(freshCard));
  assert.equal(byClass(fresh.box, 'rcal-appt-late').length, 0, 'свежую запись тревогой объявлять нечестно');

  const old = await render({ cross: true, stale: true });
  const oldCard = byClass(old.box, 'rcal-appt').find((c) => /13:00–13:30/.test(textOf(c)));
  const txt = textOf(oldCard);
  assert.ok(/не подтверждено/.test(txt),
    'после порога слово обязано смениться: это уже не «идёт обмен», а повод звонить: ' + txt);
  assert.ok(/3 ч/.test(txt), 'и возраст обязан быть назван: ' + txt);
  // Наших неподтверждённых записей в посеве две, и стареют они вместе: порог
  // — свойство ожидания, а не отдельной карточки.
  assert.equal(byClass(old.box, 'rcal-appt-late').length, 2);

  // И полоса над сеткой поднимает это как ТРЕВОГУ, с действием.
  const alarm = byClass(old.box, 'rcal-far-alarm').map(textOf).join(' ');
  assert.ok(/не подтверждены дольше/.test(alarm), 'полоса обязана назвать застоявшееся ожидание: ' + alarm);
  assert.ok(/позвоните|Проверьте связь/i.test(alarm), 'и сказать, что делать: ' + alarm);
});

test('приехавшая запись БЕЗ ВРАЧА видна, названа и попадает в «Не назначено»', async () => {
  const { box } = await render({ cross: true, nodoc: true });

  const card = byClass(box, 'rcal-appt').find((c) => /15:00–15:30/.test(textOf(c)));
  assert.ok(card, 'запись без врача обязана быть видна: пациент едет, а сетка молчала');
  const txt = textOf(card);
  assert.ok(/врач не определён/.test(txt), 'сказано, ЧЕГО про неё не знают: ' + txt);
  assert.ok(/время не занято/.test(txt),
    'и главное — что её время у нас не занято ни у кого: ' + txt);
  assert.ok(/A|Главный корпус/.test(txt), 'здание берётся из автора строки: ' + txt);

  const alarm = byClass(box, 'rcal-far-alarm').map(textOf).join(' ');
  assert.ok(/без врача/.test(alarm), 'полоса обязана посчитать такие записи: ' + alarm);
});

test('ПЕРЕД записью в чужое здание на занятое там время оператора СПРАШИВАЮТ', async () => {
  const { box } = await render({ cross: true, nodoc: true });
  const karimov = DB.prepare("SELECT id FROM users WHERE username = 'karimov'").get().id;

  // Клетка 15:00 в дорожке врача соседнего здания — ровно та, на которую уже
  // едет приехавший пациент без врача.
  const lane = walk(box).find((n) => String(n.className).split(/\s+/).includes('rcal-lane')
    && String(n.dataset.res) === String(karimov));
  assert.ok(lane, 'дорожка врача соседнего здания не нарисована');
  const cell = lane.children.find((c) => c.attrs['data-min'] === String(15 * 60));
  assert.ok(cell, 'клетки 15:00 в дорожке нет');
  cell.click();
  await flush();

  const dlg = byClass(document.body, 'rcal-confirm')[0];
  assert.ok(dlg, 'предупреждение обязано достаться ТОМУ, КТО ЕЩЁ НЕ ЗАПИСАЛ, а не тому, кто уже записал');
  const txt = textOf(dlg);
  assert.ok(/уже ждут пациента/.test(txt), 'сказано, что именно не так: ' + txt);
  assert.ok(/врач у этой записи не определён/.test(txt), txt);
  assert.ok(/Всё равно записать/.test(txt), 'и остаётся возможность записать: отказ терял бы пациента при свободном времени');

  // Отмена закрывает и НЕ открывает мастер: спрашивают всерьёз.
  const cancel = walk(dlg).find((n) => n.tagName === 'BUTTON' && /Отмена/.test(textOf(n)));
  cancel.click();
  await flush();
  assert.equal(byClass(document.body, 'rcal-confirm').length, 0);
});

// ═══ PASTEL_IDENTITY_V1 ═════════════════════════════════════════════════════
// Владелец: «make cards of the … calendar bookings … colorful. using pastel
// colors». Проверяем не «класс проставлен», а два свойства, ради которых
// раскраска вообще заводится и без которых она вредна:
//
//   1. Цвет ПРИНАДЛЕЖИТ ВРАЧУ. Один и тот же врач одного цвета на всех своих
//      карточках, разные врачи — разного. Иначе цвет ничему не учит: смотреть
//      на него так же бесполезно, как на случайный узор.
//   2. Отмена читается БЕЗ цвета. Заливка занята врачом, поэтому отменённый
//      приём остаётся ТОГО ЖЕ цвета, что и действующий приём того же врача —
//      и обязан отличаться другим, нецветовым признаком. Это ровно тот случай,
//      который «покрасим отменённые в серый» ломает молча.

const pastelOf = (el) => String(el.className).split(/\s+/).filter((c) => c.startsWith('pastel-'));
const doctorOfCard = (el) => (/Каримов Рустам/.test(textOf(el)) ? 'Каримов' : (/Петров Пётр/.test(textOf(el)) ? 'Петров' : '?'));

test('ЗАЛИВКА КАРТОЧКИ — ЭТО ВРАЧ: у одного врача она одна, у разных врачей разная', async () => {
  const { box } = await render({ cross: true });
  const cards = byClass(box, 'rcal-appt');
  assert.ok(cards.length >= 3, 'для проверки нужны карточки обоих врачей: ' + cards.length);

  const byDoctor = new Map();
  for (const c of cards) {
    const hues = pastelOf(c);
    assert.equal(hues.length, 1, 'у карточки должен быть ровно один оттенок, а не ' + hues.length + ': ' + c.className);
    const d = doctorOfCard(c);
    assert.notEqual(d, '?', 'не удалось определить врача карточки: ' + textOf(c));
    if (!byDoctor.has(d)) byDoctor.set(d, new Set());
    byDoctor.get(d).add(hues[0]);
  }

  // Одна и та же фамилия — один и тот же оттенок на ВСЕХ её карточках.
  for (const [d, hues] of byDoctor) {
    assert.equal(hues.size, 1, 'врач ' + d + ' покрашен в ' + hues.size + ' разных цвета: ' + [...hues].join(', '));
  }
  // Разные фамилии — разные оттенки.
  assert.ok(byDoctor.size >= 2, 'в стенде должно быть два врача: ' + [...byDoctor.keys()].join(', '));
  const all = [...byDoctor.values()].map((s) => [...s][0]);
  assert.equal(new Set(all).size, all.length, 'двум разным врачам достался один цвет: ' + all.join(', '));

  // И это устойчиво: вторая отрисовка тех же данных даёт те же цвета. Хэш, а
  // не счётчик и не порядок отрисовки, — иначе цвет врача менялся бы от того,
  // кого сегодня успели записать первым.
  const again = await render({ cross: true });
  const map2 = new Map();
  for (const c of byClass(again.box, 'rcal-appt')) map2.set(doctorOfCard(c), pastelOf(c)[0]);
  for (const [d, hues] of byDoctor) {
    assert.equal(map2.get(d), [...hues][0], 'цвет врача ' + d + ' изменился между отрисовками');
  }
});

test('ОТМЕНЁННЫЙ ПРИЁМ ОТЛИЧИМ ОТ ДЕЙСТВУЮЩЕГО БЕЗ ОПОРЫ НА ПАСТЕЛЬ', async () => {
  const { box } = await render({ cancelled: true });
  // Отменённые по умолчанию скрыты — включаем галочкой, как это делает
  // регистратура.
  const chk = walk(box).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'checkbox'
    && n.parentElement && String(n.parentElement.className).includes('rcal-chk'));
  assert.ok(chk, 'галочки «Отменённые» нет — без неё отменённый приём не показать');
  chk.checked = true;
  chk.dispatchEvent({ type: 'change', target: chk });
  await flush();

  const cards = byClass(box, 'rcal-appt');
  assert.equal(cards.length, 2, 'ожидались действующий и отменённый приёмы одного врача: ' + cards.length);
  const x = cards.filter((c) => String(c.className).includes('rcal-appt-x'));
  assert.equal(x.length, 1, 'отменённый приём не помечен классом отмены');
  const live = cards.find((c) => !String(c.className).includes('rcal-appt-x'));

  // ГЛАВНОЕ: врач один, поэтому пастель ОДИНАКОВАЯ — и всё равно эти две
  // карточки различимы. Если кто-то однажды решит «красить отменённые серым»,
  // здесь станет видно, что признак отмены исчез вместе с цветом врача.
  assert.deepEqual(pastelOf(x[0]), pastelOf(live),
    'отменённый приём перекрашен — значит отмена сообщается ЦВЕТОМ, а цвет занят врачом');
  assert.ok(pastelOf(live).length === 1, 'у действующего приёма пропал оттенок врача');

  // И признак отмены — не цвет: класс .rcal-appt-x включает штриховку и
  // зачёркнутую фамилию (правила проверяются числами в
  // contrast-badge-hatch.test.mjs), а статус остаётся полоской слева.
  assert.equal(x[0].attrs['data-status'], 'cancelled', 'у отменённой карточки потерялся статус');
  assert.notEqual(String(live.style.borderLeft || ''), String(x[0].style.borderLeft || ''),
    'полоска статуса у отменённого и действующего приёма одинакова — статус перестал читаться');
});

// ═══════════════════════════════════════════════════════════════════════════
// RCAL_REFERENCE_LAYOUT_V1 (2026-09-05) — РАСКЛАДКА ПО РЕФЕРЕНСУ ВЛАДЕЛЬЦА
// ═══════════════════════════════════════════════════════════════════════════
//
// Владелец прислал свою страницу «Регистратура» со словами «there is calendar.
// thats what was i wanted». Взято: левая колонка (мини-месяц с точками, шаг
// «— N дней +», шаг сетки, поиск и мультивыбор), верхняя панель фильтров,
// переключатель типа ресурса, шапка колонки с загрузкой и подпись слота
// «филиал · режим приёма».
//
// Здесь проверяется, что эти органы управления РАБОТАЮТ — то есть меняют
// сетку, а не просто нарисованы. Правила записи не трогаются вовсе: их
// сторожат тесты выше, и они обязаны остаться зелёными.

/** Галочка-фишка верхней панели по её подписи. */
function toggleByLabel(box, text) {
  const lab = walk(box).find((n) => n.tagName === 'LABEL'
    && String(n.className).includes('rcal-tgl') && new RegExp(text).test(textOf(n)));
  return lab ? lab.children.find((c) => c.tagName === 'INPUT') : null;
}
const flip = async (chk, on) => { chk.checked = on; chk.dispatchEvent({ type: 'change', target: chk }); await flush(); };
/** Кнопка шага дней: dir = -1 | +1. */
const dayBtn = (box, dir) => byClass(box, 'rcal-step-b')[dir < 0 ? 0 : 1];

test('ЛЕВАЯ КОЛОНКА: врачи сгруппированы по зданиям, с настоящим счётом', async () => {
  const { box } = await render({ cross: true });

  const grps = byClass(box, 'rcal-grp');
  assert.ok(grps.length >= 2, 'два здания — две группы в рейке: ' + grps.length);
  const txt = grps.map(textOf).join(' | ');
  assert.ok(/Главный корпус/.test(txt), 'группа обязана быть названа зданием: ' + txt);
  assert.ok(/Второй корпус/.test(txt), txt);

  // Счёт группы — НЕ ВЫДУМАННЫЙ: «отмечено/показано» совпадает с галочками.
  for (const g of grps) {
    const m = /(\d+)\/(\d+)/.exec(textOf(g));
    assert.ok(m, 'у группы нет счёта «отмечено из показанных»: ' + textOf(g));
    assert.ok(Number(m[1]) <= Number(m[2]), 'отмечено больше, чем показано: ' + textOf(g));
  }
  const totals = grps.map((g) => Number(/(\d+)\/(\d+)/.exec(textOf(g))[2]));
  assert.equal(totals.reduce((a, b) => a + b, 0), byClass(box, 'rcal-pick').length,
    'сумма групп обязана сойтись со списком: иначе кого-то из рейки потеряли');

  // И у отмеченного врача рядом стоит число его записей на открытый день.
  const cnt = byClass(box, 'rcal-pick-cnt').map(textOf);
  assert.ok(cnt.some((t) => /\d/.test(t)), 'у врача с записями нет счётчика записей дня: ' + cnt.join(','));
});

test('ОТМЕТКИ МЕНЯЮТ КОЛОНКИ: снять — колонка уходит, «Очистить» — сетка пустеет', async () => {
  const { box } = await render();
  const before = byClass(box, 'rcal-colhead').length;
  assert.ok(before >= 2, 'в стенде ожидались дорожка «Не назначено» и врач: ' + before);

  // Снимаем врача Петрова — его колонка обязана исчезнуть, остальные остаться.
  const pick = byClass(box, 'rcal-pick').find((p) => /Петров Пётр/.test(textOf(p)));
  const chk = pick.children.find((c) => c.tagName === 'INPUT');
  chk.checked = false;
  chk.dispatchEvent({ type: 'change', target: chk });
  await flush();

  const heads = byClass(box, 'rcal-colhead').map(textOf);
  assert.equal(heads.length, before - 1, 'снятая отметка не убрала колонку: ' + heads.join(' | '));
  assert.ok(!heads.some((t) => /Петров Пётр/.test(t)), heads.join(' | '));
  assert.equal(byClass(box, 'rcal-appt').length, 0, 'вместе с колонкой обязан уйти и её приём');

  // «Очистить» — сетка честно говорит, что выбирать надо слева.
  const clearBtn = walk(box).find((n) => n.tagName === 'BUTTON' && /Очистить/.test(textOf(n)));
  clearBtn.click();
  await flush();
  assert.equal(byClass(box, 'rcal-colhead').length, 0);
  assert.ok(/Выберите врачей слева/.test(textOf(byClass(box, 'empty')[0] || box)),
    'пустая сетка обязана объяснять себя, а не молчать');

  // «Выбрать все» возвращает всех показанных.
  const allBtn = walk(box).find((n) => n.tagName === 'BUTTON' && /Выбрать все/.test(textOf(n)));
  allBtn.click();
  await flush();
  assert.equal(byClass(box, 'rcal-colhead').length, byClass(box, 'rcal-pick').length);
});

test('ШАГ ДНЕЙ рисует N дней, и сетка остаётся связной: день снаружи, разделитель на стыке', async () => {
  const { box, dayIso } = await render();
  const cols1 = byClass(box, 'rcal-colhead').length;
  assert.ok(cols1 >= 1);
  assert.equal(byClass(box, 'rcal-dayfirst').length, 0, 'в однодневном виде разделять нечего');

  dayBtn(box, +1).click();
  await flush();
  assert.ok(/2\s+дня/.test(textOf(byClass(box, 'rcal-stepper')[0])),
    'счётчик не назвал новое число дней: ' + textOf(byClass(box, 'rcal-stepper')[0]));
  assert.equal(byClass(box, 'rcal-colhead').length, cols1 * 2, 'колонок обязано стать вдвое больше');

  // Каждая дорожка несёт СВОЙ день, и дни идут по порядку, а не вперемешку.
  const days = byClass(box, 'rcal-lane').map((l) => l.dataset.day);
  const uniq = [...new Set(days)];
  assert.equal(uniq.length, 2, 'дорожки обязаны нести два разных дня: ' + days.join(','));
  assert.equal(uniq[0], dayIso, 'первый показанный день — выбранный');
  assert.equal(days.slice(0, cols1).every((d) => d === uniq[0]), true, 'дни перемешались: ' + days.join(','));
  // Разделитель — ровно один на стык, у первой колонки второго дня.
  assert.equal(byClass(box, 'rcal-colhead').filter((c) => String(c.className).includes('rcal-dayfirst')).length, 1);

  dayBtn(box, -1).click();
  await flush();
  assert.equal(byClass(box, 'rcal-colhead').length, cols1, 'шаг назад не вернул однодневный вид');
});

test('ШАГ СЕТКИ меняет КАРТИНКУ и не трогает правила: клеток больше, записей столько же', async () => {
  const { box } = await render();
  const slots15 = byClass(box, 'rcal-slot').length;
  const appts15 = byClass(box, 'rcal-appt').map(textOf);
  const load15 = textOf(byClass(box, 'rcal-colhead').find((c) => /Петров Пётр/.test(textOf(c))));

  const sel = walk(box).find((n) => String(n.className).includes('rcal-stepsel'));
  assert.ok(sel, 'селектора шага сетки нет — владелец назвал его прямо («15 мин»)');
  sel.value = '30';
  sel.dispatchEvent({ type: 'change', target: sel });
  await flush();

  assert.equal(byClass(box, 'rcal-slot').length, Math.round(slots15 / 2), 'получасовой шаг — вдвое меньше клеток');
  // САМИ ЗАПИСИ НЕ ТРОНУТЫ: то же время, тот же пациент, та же длительность.
  assert.deepEqual(byClass(box, 'rcal-appt').map(textOf), appts15,
    'смена шага изменила записи — значит шаг перестал быть свойством картинки');
  assert.ok(/10:00–10:30/.test(appts15.join(' ')));
  // А ЗАГРУЗКА КОЛОНКИ ЗА ШАГОМ ИДЁТ: она измеряется клетками этого шага.
  const load30 = textOf(byClass(box, 'rcal-colhead').find((c) => /Петров Пётр/.test(textOf(c))));
  assert.notEqual(load30, load15, 'дробь загрузки обязана пересчитаться под новый шаг');
  assert.ok(/2\/\d+/.test(load15), 'при шаге 15 приём на 30 минут занимает две клетки: ' + load15);
  assert.ok(/1\/\d+/.test(load30), 'при шаге 30 тот же приём занимает одну: ' + load30);
});

test('ЗАГРУЗКА В ШАПКЕ КОЛОНКИ равна тому, что в этой колонке записано', async () => {
  const { box } = await render();
  const head = byClass(box, 'rcal-colhead').find((c) => /Петров Пётр/.test(textOf(c)));
  const cnt = byClass(head, 'rcal-colcnt')[0];
  const m = /(\d+)\/(\d+)/.exec(textOf(cnt));
  assert.ok(m, 'в шапке колонки нет счётчика загрузки: ' + textOf(head));

  // Числитель — клетки, занятые записями этой колонки. В стенде запись одна,
  // на 30 минут, шаг 15 → две клетки.
  assert.equal(byClass(box, 'rcal-appt').length, 1);
  assert.equal(Number(m[1]), 2, 'числитель разошёлся с записями колонки: ' + textOf(cnt));
  // Знаменатель — рабочие клетки дня: 09:00–18:00 по 15 минут.
  assert.equal(Number(m[2]), 36, 'знаменатель обязан быть рабочим окном сервера, а не сутками: ' + textOf(cnt));

  // Подпись говорит и то, и другое словами — дробь одна ничего не объясняет.
  assert.ok(/Занято слотов: 2 из 36. Записей: 1./.test(cnt.attrs.title || ''),
    'у счётчика нет расшифровки: ' + (cnt.attrs.title || ''));
});

test('«Работают сегодня» повторяет ОТВЕТ СЕРВЕРА, а не местную догадку', async () => {
  // Врач в этот день не принимает — окно приходит пустым с сервера.
  const off = await render({ doctorOff: true });
  assert.ok(byClass(off.box, 'rcal-pick').some((p) => /Петров Пётр/.test(textOf(p))),
    'без фильтра нерабочий врач остаётся в рейке: его расписание всё равно смотрят');

  const chk = toggleByLabel(off.box, 'Работают сегодня');
  assert.ok(chk, 'переключателя «Работают сегодня» нет');
  await flip(chk, true);
  assert.ok(!byClass(off.box, 'rcal-pick').some((p) => /Петров Пётр/.test(textOf(p))),
    'фильтр обязан убрать из рейки того, у кого сервер не дал окна');
  assert.ok(!byClass(off.box, 'rcal-colhead').some((c) => /Петров Пётр/.test(textOf(c))),
    'и его колонку из сетки');

  // А в рабочий день тот же фильтр не убирает НИКОГО: он читает окна, а не
  // выдумывает выходные.
  const on = await render();
  const chk2 = toggleByLabel(on.box, 'Работают сегодня');
  const before = byClass(on.box, 'rcal-pick').length;
  await flip(chk2, true);
  assert.equal(byClass(on.box, 'rcal-pick').length, before);
  assert.ok(byClass(on.box, 'rcal-colhead').some((c) => /Петров Пётр/.test(textOf(c))));
});

// STAFF_HOURS_V1 (шаг 15) — ОТПУСК, БОЛЬНИЧНЫЙ, ВЫХОДНОЙ ВРАЧА ВИДНЫ В ШАПКЕ КОЛОНКИ.
// Исключение «Рабочих часов» приезжает из calendar_windows днём { closed: true, absence }:
// колонка затенена целиком, шапка называет причину словом (регистратура говорит человеку у
// стойки «врач в отпуске», а не «не работает»), и «Работают сегодня» его убирает — прежде
// объект закрытого дня читался как рабочее окно, и врач в отпуске оставался в рейке.
test('ОТПУСК ВРАЧА: шапка колонки называет причину, колонка затенена, «Работают сегодня» его убирает', async () => {
  for (const [kind, label] of [['vacation', 'Отпуск'], ['sick', 'Больничный'], ['day_off', 'Выходной']]) {
    const { box } = await render({ absent: kind });
    const head = byClass(box, 'rcal-colhead').find((c) => /Петров Пётр/.test(textOf(c)));
    assert.ok(head, 'без фильтра колонка врача в отпуске остаётся — его расписание всё равно смотрят');
    const chip = byClass(head, 'rcal-colabs')[0];
    assert.ok(chip, kind + ': шапка не называет причину: ' + textOf(head));
    assert.equal(textOf(chip).trim(), label);
    assert.ok(String(chip.className).split(/\s+/).includes('sh-chip-' + kind), 'цвет причины — тот же, что на экране «Рабочие часы»');
    const slots = byClass(box, 'rcal-slot');
    assert.ok(slots.length > 0, 'сетка не нарисовалась');
    assert.ok(slots.every((s) => String(s.className).includes('off')), kind + ': в день отсутствия осталась рабочая клетка');
    if (kind !== 'vacation') continue;
    const chk = toggleByLabel(box, 'Работают сегодня');
    await flip(chk, true);
    assert.ok(!byClass(box, 'rcal-pick').some((p) => /Петров Пётр/.test(textOf(p))), 'врач в отпуске остался в рейке «Работают сегодня»');
    assert.ok(!byClass(box, 'rcal-colhead').some((c) => /Петров Пётр/.test(textOf(c))), 'и его колонка — в сетке');
  }
  // Рабочий день — причины в шапке нет.
  const { box } = await render();
  assert.equal(byClass(box, 'rcal-colabs').length, 0);
});

test('ПОДПИСЬ СЛОТА называет здание и режим приёма — «по записи» или «живая очередь»', async () => {
  // Одно здание — буквы нет: она была бы одинаковой во всех клетках.
  const solo = await render();
  const soloLabels = byClass(solo.box, 'rcal-slot-info').map(textOf);
  assert.ok(soloLabels.length > 0, 'подписей слотов нет вовсе');
  assert.ok(soloLabels.every((t) => /по записи/.test(t)), 'режим по умолчанию — по записи: ' + soloLabels[0]);

  // Живая очередь — из настоящей колонки scheduling_mode.
  const live = await render({ liveQueue: true });
  const liveLabels = byClass(live.box, 'rcal-slot-info').map(textOf);
  assert.ok(liveLabels.some((t) => /живая очередь/.test(t)),
    'врач живой очереди подписан как «по записи» — оператор продаст ему время: ' + liveLabels.slice(0, 3).join(' | '));

  // Два здания — буква появляется, и она принадлежит ВРАЧУ колонки.
  const net = await render({ cross: true });
  const lanes = byClass(net.box, 'rcal-lane');
  const heads = byClass(net.box, 'rcal-colhead');
  const laneOf = (name) => lanes[heads.findIndex((c) => new RegExp(name).test(textOf(c)))];
  const petrov = laneOf('Петров Пётр');
  const karimov = laneOf('Каримов Рустам');
  assert.ok(petrov && karimov, 'обе колонки обязаны быть нарисованы');
  const lbl = (lane) => textOf(byClass(lane, 'rcal-slot-info')[0] || lane);
  assert.ok(/B/.test(lbl(petrov)), 'у врача своего здания в подписи нет его буквы: ' + lbl(petrov));
  assert.ok(/A/.test(lbl(karimov)), 'у врача соседнего здания подпись показывает чужую букву: ' + lbl(karimov));
  assert.notEqual(lbl(petrov), lbl(karimov), 'обе колонки подписаны одним зданием — буква перестала быть информацией');
});

test('«Оборудование» из референса СТОИТ НА МЕСТЕ, не работает и объясняет почему', async () => {
  const { box } = await render();
  const btn = walk(box).find((n) => n.tagName === 'BUTTON' && /Оборудование/.test(textOf(n)));
  assert.ok(btn, 'третьей кнопки переключателя нет — владелец видел её на референсе и будет искать');
  assert.ok('disabled' in btn.attrs, 'кнопка обязана быть выключена: справочника аппаратов в этой базе нет');
  assert.ok(/справочник аппаратов|кабинетом/.test(btn.attrs.title || ''),
    'выключенная кнопка обязана назвать причину, а не молчать: ' + (btn.attrs.title || ''));

  // И это не отменяет двух работающих осей.
  const seg = walk(box).filter((n) => n.tagName === 'BUTTON' && /^(Врачи|Кабинеты)$/.test(textOf(n).trim()));
  assert.equal(seg.length, 2);
  assert.equal(seg.every((b) => !('disabled' in b.attrs)), true);
});

test('МИНИ-МЕСЯЦ показывает точку на дне с записями и ведёт на этот день', async () => {
  const { box, dayIso } = await render();
  const days = byClass(box, 'rcal-mini-d');
  assert.ok(days.length >= 28, 'мини-месяц не нарисовался: ' + days.length);

  const marked = days.filter((d) => String(d.className).includes('has'));
  assert.equal(marked.length, 1, 'точка обязана стоять ровно на посеянном дне: ' + marked.length);
  assert.ok(/Записей: 1/.test(marked[0].attrs.title || ''),
    'подсказка дня обязана назвать число записей: ' + (marked[0].attrs.title || ''));
  assert.equal(textOf(marked[0]).trim(), String(Number(dayIso.slice(8))));

  // Выбранный день подсвечен, и клик по другому дню уводит сетку туда.
  assert.equal(days.filter((d) => String(d.className).includes('sel')).length, 1);
  const other = days.find((d) => !String(d.className).includes('sel') && !String(d.className).includes('out'));
  other.click();
  await flush();
  assert.equal(byClass(box, 'rcal-appt').length, 0, 'в другой день приёма нет — сетка обязана это показать');
  assert.equal(byClass(box, 'rcal-mini-d').filter((d) => String(d.className).includes('sel')).length, 1);
});

// ═══════════════════════════════════════════════════════════════════════════
// RCAL_MAX_COLUMNS_IMPORT_V1 (2026-09-21) — «ЗАПИСИ» НЕ ОТКРЫВАЛИСЬ У
// РЕГИСТРАТОРА, А У АДМИНИСТРАТОРА ОТКРЫВАЛИСЬ
// ═══════════════════════════════════════════════════════════════════════════
//
// В клинике (v3.3.0) регистратор открывал Пациенты → «Записи» и получал
// заглушку «Календарь записи не открылся … Причина: MAX_COLUMNS is not
// defined». Администратор на той же версии открывал календарь как обычно, и
// именно это расхождение держало разбор на месте: ищут разницу в правах, а
// разницы в правах нет.
//
// Разница была в РАБОЧЕМ НАБОРЕ. MAX_COLUMNS (= 24, rcal-layout.js) читается
// ровно в одной строке — в подсказке кнопки «Больше дней», и только когда
// dayStepBlock() вернул 'columns', то есть когда ВЫБРАННЫЕ РЕСУРСЫ × ДНИ уже
// упёрлись в предел ширины. Имя в импорт не попало, поэтому та строка была
// ReferenceError'ом, а ReferenceError на отрисовке уносит весь экран.
// Регистратура работает шестью врачами (первые шесть — набор по умолчанию), а
// maxDaysFor(6) = 4: у запомнившего четыре дня оператора первая же отрисовка
// падала. Администратор держал два-три врача — у него та ветка не исполнялась
// НИ РАЗУ, и экран открывался.
//
// Тестов было двадцать, и все зелёные: в стенде стоял ОДИН врач, а с одним
// врачом 24 колонки недостижимы. Поэтому здесь два теста, а не один: первый
// воспроизводит случай, второй запрещает весь класс — «взял из rcal-layout.js,
// но не импортировал».

test('РЕГИСТРАТОР С ШЕСТЬЮ ВРАЧАМИ И ЧЕТЫРЬМЯ ДНЯМИ: календарь ОТКРЫВАЕТСЯ, а подсказка степпера называет предел колонок', async () => {
  const sixDoctors = [7, ...EXTRA_DOCTORS.map((d) => d[0])];
  const { box, ok } = await renderViaHub({
    manyDoctors: true,
    // Рабочее место регистратора, каким оно лежит в его браузере: шесть врачей
    // и четыре дня. maxDaysFor(6) = 4 — то есть период УЖЕ на пределе, и
    // подсказка «Больше дней» обязана назвать причину числом.
    workingSet: { resType: 'doctor', selected: { doctor: sixDoctors, room: [] }, period: 4, step: 15 },
  });

  // ГЛАВНОЕ: вкладка показывает календарь, а не заглушку с причиной.
  const said = textOf(box);
  assert.ok(!/Календарь записи не открылся/.test(said),
    'регистратор снова видит заглушку вместо сетки: ' + said.slice(0, 400));
  assert.equal(ok, true, 'mountCalendarInto сообщил о неудаче — значит отрисовка бросила');

  // И условие поломки действительно воспроизведено, а не обойдено: шесть
  // ресурсов на четыре дня — ровно 24 колонки, тот самый предел.
  assert.equal(byClass(box, 'rcal-colhead').length, 24,
    'в сетке не 24 колонки — ветка «упёрлись в ширину» не исполнялась, тест проверяет не то');

  // Кнопка «+» погашена НЕ МОЛЧА: рядом написано, что упёрлось — и написано
  // это строкой, которая и читает MAX_COLUMNS.
  const plus = dayBtn(box, +1);
  assert.ok(plus, 'кнопки «Больше дней» нет вовсе');
  assert.ok('disabled' in plus.attrs, 'на пределе колонок кнопка «Больше дней» обязана быть погашена');
  assert.ok(/24 колонок/.test(plus.attrs.title || ''),
    'подсказка обязана назвать предел числом (это и есть строка с MAX_COLUMNS): ' + (plus.attrs.title || ''));

  // Шаг НАЗАД по-прежнему работает: предел гасит только рост.
  const minus = dayBtn(box, -1);
  assert.ok(!('disabled' in minus.attrs), 'на четырёх днях кнопка «Меньше дней» обязана оставаться живой');
});

test('ВСЁ, ЧТО room-calendar.js БЕРЁТ ИЗ rcal-layout.js, ИМПОРТИРОВАНО (RCAL_MAX_COLUMNS_IMPORT_V1)', () => {
  // Эта проверка ловит не одно имя, а весь класс: счётная часть раскладки
  // лежит в соседнем файле, и забытое в списке импорта имя становится
  // ReferenceError'ом на отрисовке — то есть пустой вкладкой в клинике, а не
  // красным тестом. Разбор строится ЧТЕНИЕМ, а не исполнением: ветка может
  // исполняться раз в месяц (MAX_COLUMNS исполнилась впервые через две недели
  // после выпуска), а в тексте файла имя видно всегда.
  //
  // Точность намеренно грубая: снимаются комментарии, пропускаются обращения к
  // свойствам (`load.workingSlots`) и имена, объявленные в самом файле
  // (dateToIso/isoToLocalDay живут в обоих файлах своими копиями). Строковые
  // литералы не разбираются — ложное срабатывание на них честнее пропуска.
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const VIEWS = path.join(HERE, '..', 'views');
  const readView = (f) => fs.readFileSync(path.join(VIEWS, f), 'utf8');
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');

  const exported = [...readView('rcal-layout.js').matchAll(/^export\s+(?:const|function)\s+([A-Za-z_$][\w$]*)/gm)]
    .map((m) => m[1]);
  assert.ok(exported.length >= 20, 'экспортов rcal-layout.js не нашлось — регулярка устарела: ' + exported.length);
  assert.ok(exported.includes('MAX_COLUMNS'), 'MAX_COLUMNS перестал экспортироваться — проверка потеряла смысл');

  const src = readView('room-calendar.js');
  const imp = /import\s*\{([\s\S]*?)\}\s*from\s*'\.\/rcal-layout\.js(?:\?[^']*)?'/.exec(src);
  assert.ok(imp, 'room-calendar.js больше не импортирует rcal-layout.js списком имён — проверка устарела');
  const imported = new Set(stripComments(imp[1]).split(',')
    .map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean));

  // Тело файла — всё, кроме самого блока импорта и комментариев.
  const body = stripComments(src.slice(0, imp.index) + src.slice(imp.index + imp[0].length));
  const declared = new Set([...body.matchAll(/(?:^|[^\w$.])(?:function|const|let|var)\s+([A-Za-z_$][\w$]*)/g)]
    .map((m) => m[1]));

  const missing = exported.filter((name) => !imported.has(name) && !declared.has(name)
    && new RegExp('(^|[^.\\w$])' + name + '\\b').test(body));

  assert.deepEqual(missing, [],
    'room-calendar.js пользуется именами rcal-layout.js, которых нет в его списке импорта — '
    + 'в браузере это ReferenceError на отрисовке и пустая вкладка «Записи»: ' + missing.join(', '));
});

// ═══════════════════════════════════════════════════════════════════════════
// CRM_REAL_BOOKING_V1 (2026-09-21) — ИЗ КАКОЙ ЗАЯВКИ ЭТА ЗАПИСЬ
// ═══════════════════════════════════════════════════════════════════════════
//
// Запись колл-центра — обычная строка visits, и в сетке она видна и без метки.
// Но регистратуре важно ОТКУДА она: по этому человеку звонили, его обещали
// ждать, и за записью стоит заявка с её комментарием и оператором. Без метки
// сетка выглядит так, будто все пациенты пришли сами.

/** Открыть карточку приёма ТЕМ ЖЕ способом, что и регистратор: нажал — отпустил. */
async function openAppt(box, at = /10:00–10:30/) {
  const block = byClass(box, 'rcal-appt').find((c) => at.test(textOf(c)));
  assert.ok(block, 'записи, по которой нужно щёлкнуть, нет в сетке');
  block.dispatchEvent({
    type: 'mousedown', currentTarget: block, clientX: 20, clientY: 20,
    target: { classList: { contains: () => false } },
    preventDefault() {}, stopPropagation() {},
  });
  document.dispatchEvent({ type: 'mouseup' });
  await flush();
  const modal = document.body.children.filter((n) => String(n.className).split(/\s+/).includes('modal')).pop();
  assert.ok(modal, 'карточка приёма не открылась');
  return modal;
}

test('ЗАПИСЬ ИЗ ЗАЯВКИ помечена в сетке и названа номером в карточке приёма', async () => {
  document.body.children.length = 0;
  const { box } = await render({ crm: true });

  const card = byClass(box, 'rcal-appt').find((c) => /10:00–10:30/.test(textOf(c)));
  assert.ok(card, 'запись пропала из сетки');
  assert.ok(/колл-центр/.test(textOf(card)),
    'на блоке нет метки колл-центра: сетка показывает запись так, будто пациент пришёл сам — ' + textOf(card));

  const modal = await openAppt(box);
  assert.ok(/Заявка №77/.test(textOf(modal)),
    'в карточке приёма не сказано, КАКУЮ заявку открывать — метка на блоке остаётся без продолжения: '
    + textOf(modal).replace(/\s+/g, ' ').slice(0, 300));
});

test('обычная запись метки колл-центра не несёт — метка означает факт, а не украшение', async () => {
  document.body.children.length = 0;
  const { box } = await render();
  const card = byClass(box, 'rcal-appt').find((c) => /10:00–10:30/.test(textOf(c)));
  assert.ok(card, 'запись пропала из сетки');
  assert.ok(!/колл-центр/.test(textOf(card)),
    'метка стоит на записи, которую колл-центр не делал: ' + textOf(card));

  const modal = await openAppt(box);
  assert.ok(!/Заявка №/.test(textOf(modal)), 'в карточке приёма появился номер несуществующей заявки');
});

test('записей в окне нет — про заявки никто не спрашивает', async () => {
  const { box } = await render({ crm: true });
  const dateInp = walk(box).find((n) => String(n.className).includes('rcal-date'));
  DB_CALLS.length = 0;
  // Пустой день далеко впереди: визитов нет, значит и спрашивать не о чем.
  dateInp.value = '2030-01-09';
  dateInp.dispatchEvent({ type: 'change', target: dateInp });
  await flush();

  const asked = DB_CALLS.filter((c) => c.table === 'crm_request_services');
  assert.deepEqual(asked, [],
    'экран спросил «из каких заявок эти записи», когда записей нет вовсе — лишний запрос на каждое перелистывание: '
    + JSON.stringify(asked));
});

// CRM_CALENDAR_MIRROR_V1 (2026-09-27) — владелец: «if in the CRM we create a
// booking it will show in the calendar» — С УСЛУГАМИ. Карточка приёма называет
// все услуги записи, а не одну головную (visits.service_id).
test('ЗАПИСЬ С НЕСКОЛЬКИМИ УСЛУГАМИ: карточка в сетке называет их все', async () => {
  document.body.children.length = 0;
  const { box } = await render({ crm: true, lines: true });
  const card = byClass(box, 'rcal-appt').find((c) => /10:00–10:30/.test(textOf(c)));
  assert.ok(card, 'запись пропала из сетки');
  const svc = byClass(card, 'rcal-appt-s')[0];
  assert.ok(svc, 'на карточке нет строки услуг');
  assert.ok(/Консультация терапевта/.test(textOf(svc)) && /Анализ крови/.test(textOf(svc)),
    'на карточке не все услуги записи: ' + textOf(svc));
});

// CRM_CALENDAR_MIRROR_V1 (часть 2) — ОКНО ПРИЁМА ПРАВИТ УСЛУГИ ЗАПИСИ. Оператор
// колл-центра снимает и добавляет услугу прямо в окне записи — настоящими RPC
// booking_line_remove / booking_lines_add, — и та же правка оказывается в
// заявке CRM (сервер, booking-mirror.js). Проверяется база, а не вид окна.
// CRM_ONE_WAY_V1 (решение владельца R2) — услуга, которую колл-центр добавил к записи в календаре, —
// строка записи карточки (указатель на строку визита, не копия): отмена вернёт её в карточку без дня.
test('ОКНО ПРИЁМА: колл-центр снимает и добавляет услугу записи — заявка CRM следует', async () => {
  document.body.children.length = 0;
  const prevRole = USER.role;
  USER.role = 'callcenter';
  window.easymed = { state: { user: { id: 1, role: 'callcenter', extra_roles: [] } } };
  try {
    const { box } = await render({ crm: true, lines: true });
    const modal = await openAppt(box);
    const lineRow = (sid) => {
      const vs = DB.prepare('SELECT id FROM visit_services WHERE visit_id = 55 AND service_id = ?').get(sid);
      return vs ? walk(modal).find((n) => n.attrs && n.attrs['data-booking-line'] === String(vs.id)) : null;
    };
    const row22 = lineRow(22);
    assert.ok(row22, 'в окне приёма нет строки услуги записи');
    const rm = walk(row22).find((n) => n.tagName === 'BUTTON');
    assert.ok(rm, 'у свободной строки нет кнопки «снять»');
    rm.click();
    await flush(20);
    assert.equal(DB.prepare('SELECT COUNT(*) n FROM visit_services WHERE visit_id = 55 AND service_id = 22').get().n, 0, 'услуга не снята с записи');
    assert.equal(DB.prepare("SELECT COUNT(*) n FROM crm_request_services WHERE request_id = 77 AND service_id = 22 AND status = 'pending'").get().n, 0,
      'снятая в календаре услуга осталась ждать в заявке');

    const sel = walk(modal).find((n) => n.attrs && 'data-booking-add' in n.attrs);
    assert.ok(sel, 'в окне приёма нет выбора услуги для записи');
    sel.value = 's:22';
    const add = walk(sel.parentNode || modal).find((n) => n.tagName === 'BUTTON' && /Добавить/.test(textOf(n)));
    assert.ok(add, 'нет кнопки «Добавить»');
    add.click();
    await flush(20);
    assert.equal(DB.prepare("SELECT COUNT(*) n FROM visit_services WHERE visit_id = 55 AND service_id = 22 AND status = 'added'").get().n, 1, 'услуга не добавлена к записи');
    // Разбор ревью (M3): анализу врач записи не ставится — без врача он и бывает.
    assert.equal(DB.prepare('SELECT doctor_id FROM visit_services WHERE visit_id = 55 AND service_id = 22').get().doctor_id, null,
      'анализу приписан врач записи');
    assert.equal(DB.prepare("SELECT COUNT(*) n FROM crm_request_services WHERE request_id = 77 AND service_id = 22 AND status = 'pending' AND visit_id = 55").get().n, 1,
      'добавленная в календаре услуга не появилась в заявке');
    assert.equal(DB.prepare("SELECT visit_service_id FROM crm_request_services WHERE request_id = 77 AND service_id = 22").get().visit_service_id,
      DB.prepare('SELECT id FROM visit_services WHERE visit_id = 55 AND service_id = 22').get().id, 'строка карточки не указывает на строку визита');
  } finally {
    USER.role = prevRole;
    delete window.easymed;
  }
});

// DIAG_ROUTE_V1 (D1, решение владельца 2026-11-03) — «Добавить» в окне записи: у услуги
// кабинета врача (всё, кроме «Лаборатории» и «Процедур») — исполнитель из отмеченных ей в
// «Услугах и ставках»; один — ставится сам, двое — выбирает регистратура, без выбора строка
// не ложится. Прежде УЗИ «без врача» ложилось сюда без исполнителя ВСЕГДА, и в кабинете его
// не видел никто.
test('ОКНО ПРИЁМА: «Добавить» УЗИ — исполнитель из отмеченных услуге; один — сам, двое — выбор, без выбора не ложится (DIAG_ROUTE_V1)', async () => {
  window.easymed = { state: { user: { id: 1, role: 'registrar', extra_roles: [] } } };
  const prevRole = USER.role;
  USER.role = 'registrar';
  const TOASTS = [];
  const toastEl = mk('div');
  Object.defineProperty(toastEl, 'textContent', { get() { return ''; }, set(v) { TOASTS.push(String(v)); }, configurable: true });
  const prevGet = document.getElementById;
  document.getElementById = (id) => (id === 'toast' ? toastEl : null);
  const lineDoc = () => { const r = DB.prepare('SELECT doctor_id FROM visit_services WHERE visit_id = 55 AND service_id = 24').get(); return r ? r.doctor_id : undefined; };
  try {
    for (const [diag, want] of [[1, [9]], [2, [9, 12]]]) {
      document.body.children.length = 0;
      TOASTS.length = 0;
      const { box } = await render({ lines: true, diag });
      const modal = await openAppt(box);
      const sel = walk(modal).find((n) => n.attrs && 'data-booking-add' in n.attrs);
      const perf = walk(modal).find((n) => n.attrs && 'data-booking-performer' in n.attrs);
      assert.ok(sel && perf, 'в окне нет выбора услуги / исполнителя');
      sel.value = 's:24';
      sel.dispatchEvent({ type: 'change', target: sel, currentTarget: sel });
      const ids = perf.children.filter((o) => o.tagName === 'OPTION').map((o) => o.attrs.value).filter(Boolean).map(Number).sort((a, b) => a - b);
      assert.deepEqual(ids, want, 'кандидаты — отмеченные услуге');
      const add = walk(sel.parentNode || modal).find((n) => n.tagName === 'BUTTON' && /Добавить/.test(textOf(n)));
      if (want.length === 1) {
        assert.equal(perf.value, '9', 'единственный исполнитель не выбран сам');
      } else {
        assert.equal(perf.value, '', 'при двух исполнителях выбран сам');
        add.click();
        await flush(20);
        assert.equal(lineDoc(), undefined, 'строка легла без исполнителя');
        assert.ok(TOASTS.some((t) => /Укажите врача для услуги «УЗИ брюшной полости»/.test(t)), 'отказ не сказан: ' + JSON.stringify(TOASTS));
        perf.value = '12';
      }
      add.click();
      await flush(20);
      assert.equal(lineDoc(), want[want.length - 1], 'исполнитель строки — не выбранный (врач записи — 7)');
    }
  } finally {
    document.getElementById = prevGet;
    USER.role = prevRole;
    delete window.easymed;
  }
});

// DIAG_ROUTE_V1 (3.22.0, ревью L-4) — услуга кабинета, отмеченная ОДНОЙ медсестре: календарь
// предлагает её (а не всех врачей), ставит сам, и сервер строку принимает.
test('ОКНО ПРИЁМА: «Добавить» услугу, отмеченную медсестре, — исполнитель она, а не любой врач (ревью L-4)', async () => {
  window.easymed = { state: { user: { id: 1, role: 'registrar', extra_roles: [] } } };
  const prevRole = USER.role;
  USER.role = 'registrar';
  try {
    document.body.children.length = 0;
    const { box } = await render({ lines: true, diag: 3 });
    const modal = await openAppt(box);
    const sel = walk(modal).find((n) => n.attrs && 'data-booking-add' in n.attrs);
    const perf = walk(modal).find((n) => n.attrs && 'data-booking-performer' in n.attrs);
    sel.value = 's:24';
    sel.dispatchEvent({ type: 'change', target: sel, currentTarget: sel });
    const ids = perf.children.filter((o) => o.tagName === 'OPTION').map((o) => o.attrs.value).filter(Boolean).map(Number);
    assert.deepEqual(ids, [13], 'кандидат — отмеченная медсестра, а не все врачи');
    assert.equal(perf.value, '13', 'единственная отмеченная не выбрана сама');
    const add = walk(sel.parentNode || modal).find((n) => n.tagName === 'BUTTON' && /Добавить/.test(textOf(n)));
    add.click();
    await flush(20);
    assert.equal(DB.prepare('SELECT doctor_id FROM visit_services WHERE visit_id = 55 AND service_id = 24').get().doctor_id, 13,
      'сервер не принял медсестру исполнителем строки записи');
  } finally {
    USER.role = prevRole;
    delete window.easymed;
  }
});

test('ОКНО ПРИЁМА: строки подписаны по правде — «в счёте», «в работе», «товар»; снять можно только свободную услугу', async () => {
  document.body.children.length = 0;
  window.easymed = { state: { user: { id: 1, role: 'callcenter', extra_roles: [] } } };
  try {
    const { box } = await render({ crm: true, lines: 'mixed' });
    const modal = await openAppt(box);
    const rowOf = (where) => {
      const vs = DB.prepare('SELECT id FROM visit_services WHERE visit_id = 55 AND ' + where).get();
      return walk(modal).find((n) => n.attrs && n.attrs['data-booking-line'] === String(vs.id));
    };
    const state = (row) => walk(row).filter((n) => n.attrs && 'data-line-state' in n.attrs).map(textOf).join('');
    const hasBtn = (row) => walk(row).some((n) => n.tagName === 'BUTTON');
    const invoiced = rowOf('service_id = 21'), started = rowOf('service_id = 23'), product = rowOf('clinic_item_id = 5'), free = rowOf('service_id = 22');
    assert.match(state(invoiced), /в счёте/);
    assert.match(state(started), /в работе/, 'начатая строка подписана как выставленная: ' + state(started));
    assert.match(state(product), /товар/);
    assert.equal(state(free).trim(), '');
    assert.ok(!hasBtn(invoiced) && !hasBtn(started) && !hasBtn(product), 'снять предлагают строку, которая уже не в смете');
    assert.ok(hasBtn(free));
  } finally { delete window.easymed; }
});

// REPEAT_VISIT_V1 (ревью) — ЗАПИСЬ И ПЕРЕНОС ИЗ КАЛЕНДАРЯ СБРАСЫВАЮТ КЭШ СВОБОДНОГО ВРЕМЕНИ.
// Дни врача кэширует каталог (service-picker-modal.js loadSlotDay — один экземпляр на
// приложение, тот же адрес ?v=ownrep4, страж picker-one-instance.test.mjs). Мастер,
// окно «Повторный визит» и запись (visit-booking.js) сбрасывают его после записи, а
// calendar_book календаря — нет: после переноса или смены статуса в календаре другие
// окна показывали прежнее свободное время.
test('REPEAT_VISIT_V1 (ревью): смена статуса записи в календаре сбрасывает кэш свободного времени каталога', async () => {
  document.body.children.length = 0;
  const { loadSlotDay, slotDayCached } = await import('../views/service-picker-modal.js?v=ownrep4');
  const { box, dayIso } = await render();
  const day = await loadSlotDay(7, dayIso, 30);
  assert.ok(day && slotDayCached(7, dayIso, 30), 'кэш дня врача не заполнился');
  const modal = await openAppt(box);
  const pill = walk(modal).find((n) => n.tagName === 'BUTTON' && String(n.className).includes('rcal-stbtn') && /Отменён/.test(textOf(n)));
  assert.ok(pill, 'нет кнопки статуса «Отменён»');
  pill.click();
  await flush(20);
  assert.equal(DB.prepare('SELECT status FROM visits WHERE id = 55').get().status, 'cancelled', 'статус не сменился');
  assert.equal(slotDayCached(7, dayIso, 30), null, 'после записи календаря каталог показывает прежнее свободное время');
});

// ═══════════════════════════════════════════════════════════════════════════
// DOCTOR_REFERRAL_DESK_V1 (2026-11-02) — «ОТ ВРАЧА»: В ЗАПИСИ УСЛУГА ПО НАПРАВЛЕНИЮ ВРАЧА
// ═══════════════════════════════════════════════════════════════════════════
test('НАПРАВЛЕНИЕ ВРАЧА: запись с услугой, на которую направил врач, помечена «от врача» с его именем', async () => {
  document.body.children.length = 0;
  const { box } = await render({ docref: true });
  const card = byClass(box, 'rcal-appt').find((c) => /10:00–10:30/.test(textOf(c)));
  assert.ok(card, 'запись пропала из сетки');
  const badge = byClass(card, 'rcal-appt-ref')[0];
  assert.ok(badge, 'на блоке нет метки «от врача»: ' + textOf(card));
  assert.ok(/от врача/.test(textOf(badge)));
  assert.match(String(badge.attrs.title || ''), /Сидоров Сидор/);
});

test('обычная запись метки «от врача» не несёт', async () => {
  document.body.children.length = 0;
  const { box } = await render();
  const card = byClass(box, 'rcal-appt').find((c) => /10:00–10:30/.test(textOf(c)));
  assert.ok(card, 'запись пропала из сетки');
  assert.equal(byClass(card, 'rcal-appt-ref').length, 0, 'метка «от врача» на записи без направления');
});

// REPEAT_VISIT_V1 (полировка 3.21.0, п. 18) — ОТКАЗ «ВРЕМЯ ЗАНЯТО» ТОЖЕ СБРАСЫВАЕТ КЭШ: время занял
// кто-то другой, и прежнее «свободно» каталога (мастер, окно «Повторный визит», CRM) — уже неправда.
test('REPEAT_VISIT_V1 (полировка, п. 18): отказ calendar_book «время занято» сбрасывает кэш свободного времени каталога', async () => {
  document.body.children.length = 0;
  const { loadSlotDay, slotDayCached } = await import('../views/service-picker-modal.js?v=ownrep4');
  const { box, dayIso } = await render();
  const before = DB.prepare('SELECT status FROM visits WHERE id = 55').get().status;
  const day = await loadSlotDay(7, dayIso, 30);
  assert.ok(day && slotDayCached(7, dayIso, 30), 'кэш дня врача не заполнился');
  const modal = await openAppt(box);
  const pill = walk(modal).find((n) => n.tagName === 'BUTTON' && String(n.className).includes('rcal-stbtn') && /Отменён/.test(textOf(n)));
  assert.ok(pill, 'нет кнопки статуса «Отменён»');
  FAIL_RPC = { name: 'calendar_book', error: { code: 'slot_taken', message: 'Это время занято.', params: { doctor: 'Петров', from: '10:00', to: '10:30' } } };
  try {
    pill.click();
    await flush(20);
  } finally { FAIL_RPC = null; }
  assert.equal(DB.prepare('SELECT status FROM visits WHERE id = 55').get().status, before, 'стенд: отказ — статус прежний');
  assert.equal(slotDayCached(7, dayIso, 30), null, 'после «время занято» каталог показывает прежнее свободное время');
});

// LAB_NO_DOCTOR_V1 (3.23.0) — щелчок по колонке ВРАЧА открывает каталог, запертый на этого врача,
// со временем щелчка (lockedDoctor + scheduledISO). Анализ и процедура без врача в таком каталоге —
// строкой «на дату», без врача и без времени: поведение на настоящих сервере и базе проверяет
// pick-day-calculator.test.mjs («колонка врача в календаре…») ровно с этими аргументами.
test('LAB_NO_DOCTOR_V1: колонка врача открывает каталог, запертый на врача, со временем щелчка', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'views', 'room-calendar.js'), 'utf8');
  assert.match(src, /lockedDoctor: state\.resType === 'doctor' \? \{ id: res\.id, name: res\.name, spec: res\.spec \} : null/);
  assert.match(src, /scheduledISO: localIso\(dayIso, min\)/);
  const spm = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'views', 'service-picker-modal.js'), 'utf8');
  assert.match(spm, /function dateOnlyInLocked\(svc\)/, 'каталог врача не знает строк «на дату»');
});
