// WIZARD_ONE_ENGINE_V1 — МАСТЕР ЗАПИСИ ИДЁТ ПО ТОМУ ЖЕ ПРАВИЛУ, ЧТО КАЛЕНДАРЬ.
//
// Что здесь чинится. Запрет «один пациент на врача на слот» жил в RPC
// calendar_book и работал ровно для одного экрана — календаря. Мастер записи
// (service-picker-modal.js) вставлял строку в visits напрямую через /api/db,
// то есть мимо проверки: два регистратора, один в календаре и один в мастере,
// занимали одно и то же время, и ни один об этом не узнавал.
//
// Второе: «когда врач свободен» мастера считали САМИ, каждый по-своему. Три
// расхождения были не теоретическими:
//   • форма графика — мастер визита читал только {on,…}, а карточка сотрудника
//     пишет {enabled,…}: у такого врача мастер графика НЕ ВИДЕЛ и предлагал
//     09:00–18:00 всем подряд;
//   • обед — его вводят в карточке, и не вычитал никто;
//   • окно по умолчанию — 09:00–18:00 у мастера против 08:00–20:00 у календаря.
//
// Поэтому стенд здесь НЕ ЗАГЛУШКА: фальшивый fetch пропускает вызовы экрана
// через настоящий реестр RPC и настоящую SQLite в памяти, прошедшую миграции.
// Заглушённые ответы дали бы зелёный тест и на старом коде — он ломался именно
// на границе «экран — сервер», и подменять эту границу нельзя.
//
// Проверяется:
//   • запись мастера на занятое время ОТКЛОНЯЕТСЯ сообщением СЕРВЕРА, и не
//     создаётся НИЧЕГО;
//   • соседний слот записывается;
//   • экстренная запись ТРЕБУЕТ ПРИЧИНУ и СОХРАНЯЕТ ЕЁ в самой записи;
//   • врач, заведённый карточкой сотрудника ({enabled,…}), получает СВОИ часы;
//   • обед из карточки вычитается;
//   • мастер и календарь предлагают ОДИН И ТОТ ЖЕ список свободного — ради
//     этого равенства задача и делалась;
//   • ни один из двух файлов мастеров не завёл собственный расчёт слотов
//     заново (разбор графика, зашитые 09:00/18:00, перебор дня шагом).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ─── крошечный DOM (тот же стенд, что у room-calendar.test.mjs) ─────────────
class F {
  constructor(t) {
    this.tagName = String(t).toUpperCase(); this.style = {}; this.children = []; this.attrs = {};
    this.className = ''; this._t = ''; this._l = {}; this.dataset = {};
    this.value = ''; this.checked = false; this.disabled = false;
  }
  appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
  append(...cs) { for (const c of cs) if (c) this.appendChild(c); }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
  get firstChild() { return this.children[0] || null; }
  replaceChildren() { this.children.length = 0; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener() {}
  dispatchEvent(e) { for (const fn of this._l[e.type] || []) fn(e); return true; }
  click() { this.dispatchEvent({ type: 'click', currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
  focus() {} blur() {} select() {} scrollTo() {}
  contains() { return false; }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  getBoundingClientRect() { return { top: 0, left: 0, right: 200, bottom: 60, width: 200, height: 60 }; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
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
// CRM_REAL_BOOKING_V1 — ТОСТЫ СЛЫШНЫ. toast() (ui.js) пишет текст в
// el.textContent и следующей строкой кладёт в el._t идентификатор таймера —
// затирая текст. Свой #toast записывает всё сказанное в журнал (тот же обход,
// что в services-catalog.test.mjs и crm-card.test.mjs).
const TOASTS = [];
const TOAST_EL = mk('div');
Object.defineProperty(TOAST_EL, 'textContent', { get() { return ''; }, set(v) { TOASTS.push(String(v)); }, configurable: true });
globalThis.document = {
  createElement: mk, createElementNS: (_n, t) => mk(t), createTextNode: (t) => new TX(t),
  head: mk('head'), body: mk('body'), documentElement: mk('html'),
  addEventListener() {}, removeEventListener() {}, getElementById(id) { return id === 'toast' ? TOAST_EL : null; },
};
globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
globalThis.window = { location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, innerWidth: 1440, innerHeight: 900, addEventListener() {}, open: () => null };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();
// QUICK_PATIENT_V1 — каталог спрашивает перед уходом (confirmLeaveCatalog) ГОЛЫМ
// confirm(), как это делает браузер. В node его нет вовсе, и любая проверка,
// дошедшая до Escape с набранной сметой, падала бы на «confirm is not defined»
// — то есть по причине, к предмету проверки отношения не имеющей. Умолчание
// «да, закрывай»; проверке, которой важен сам вопрос, эту заглушку подменяют и
// возвращают обратно.
globalThis.confirm = () => true;

function walk(e, o = []) { for (const c of e.children || []) { o.push(c); walk(c, o); } return o; }
const textOf = (el) => [el, ...walk(el)].map((n) => n._t || '').join(' ');

// ─── настоящая база + настоящий реестр RPC за фальшивым fetch ───────────────
const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { compile } = await import('../../../../server/db/query-compiler.js');
const { getRpc } = await import('../../../../server/services/rpc/index.js');
const { stampWriteBody } = await import('../../../../server/services/domain/package-lines.js');   // SERVICES_PACKAGES_V1
const { readableColumns } = await import('../../../../server/db/schema-registry.js');
const { calendarSlots, calendarWindows } = await import('../../../../server/services/rpc/calendar.js');
// VISIT_TIER_ATTENDED_V1 — прошлый приём считается, только если он выставлен: стенд кладёт и счёт.
const { markBilled } = await import('../../../../server/test-helpers/billed-line.js');

const USER = { id: 1, role: 'registrar', extra_roles: [] };
let DB = null;
// CRM_REAL_BOOKING_V1 — подменить ОДИН ответ ensure_visit (перенос / занятый
// день) при настоящей базе за всем остальным; RPC — журнал вызовов.
let ENSURE_OVERRIDE = null;
const RPC = [];
const DB_INSERTS = [];   // REFERRAL_LINE_V1 (ревью полировки L-1) — что экран прислал во вставку /api/db (до штампов сервера)

globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const body = JSON.parse((opts && opts.body) || '{}');
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  if (u.startsWith('/api/rpc/')) {
    const name = decodeURIComponent(u.slice('/api/rpc/'.length));
    RPC.push({ name, body });
    const handler = getRpc(name);
    if (!handler) return { ok: false, status: 501, json: async () => ({ error: { message: 'no rpc ' + name } }) };
    if (name === 'ensure_visit' && ENSURE_OVERRIDE) return ok(ENSURE_OVERRIDE);
    try { return ok(await handler(DB, body, USER)); }
    // STAFF_HOURS_V1 (шаг 15) — и шаблон отказа, как его отдаёт настоящий маршрут (routes/rpc.js
    // errorBody): по нему слой запросов переводит собранную фразу на язык экрана.
    catch (e) { return { ok: false, status: e.status || 500, json: async () => ({ error: { code: e.code, message: e.message, params: e.params, ...(e.template ? { template: e.template } : {}) } }) }; }
  }
  if (u === '/api/db') {
    if (body && body.op === 'insert') DB_INSERTS.push(JSON.parse(JSON.stringify(body)));
    stampWriteBody(DB, body);   // SERVICES_PACKAGES_V1 — как настоящая дверь (routes/db.js): цена пакета на строке
    let compiled;
    try { compiled = compile(body, USER); }
    catch (e) { return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: e.message } }) }; }
    const { sql, params, meta } = compiled;
    // CRM_REAL_BOOKING_V1 — мастер визита, открытый как экран, ПИШЕТ: строки
    // услуг и правки. Вставка отдаётся так же, как настоящим маршрутом
    // (routes/db.js): строка перечитывается по rowid колонками реестра.
    try {
      if (meta.op === 'select') {
        const rows = DB.prepare(sql).all(...params);
        if (meta.single === 'single') return ok(rows[0]);
        if (meta.single === 'maybe') return ok(rows[0] ?? null);
        return ok(rows);
      }
      if (meta.op === 'insert') {
        const info = DB.prepare(sql).run(...params);
        if (!meta.returning) return ok(null);
        const row = DB.prepare(
          `SELECT ${readableColumns(meta.table).map((c) => `"${c}"`).join(', ')} FROM "${meta.table}" WHERE rowid = ?`
        ).get(info.lastInsertRowid);
        if (meta.single === 'single') return ok(row);
        if (meta.single === 'maybe') return ok(row ?? null);
        return ok([row]);
      }
      DB.prepare(sql).run(...params);
      return ok(null);
    } catch (e) {
      return { ok: false, status: 500, json: async () => ({ error: { code: 'internal', message: e.message } }) };
    }
  }
  return { ok: false, status: 404, json: async () => ({ error: { message: 'no route ' + u } }) };
};

// Клиент слотов и записи — ТОТ ЖЕ модуль, который зовут оба мастера.
const SPM = await import('../views/service-picker-modal.js?v=ownrep4');
const { loadSlotDay, freeStartMinutes, calendarBookOrAsk, askEmergencyReason, forgetSlots, hhmmToMin } = SPM;

// ─── посев ──────────────────────────────────────────────────────────────────
// День берётся будущий рабочий: «сегодня» отсекает прошедшие слоты, и тест
// зависел бы от часа запуска.
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function nextWeekday(offset = 2) {
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

/**
 * shape:'card'    — карточка сотрудника: {enabled, from, to, lunch…} (форма,
 *                   которой мастер визита НЕ ВИДЕЛ вовсе);
 * shape:'list'    — экран «Сотрудники»: {on, from, to};
 * lunch:true      — обеденный перерыв из карточки.
 */
function seed({ shape = 'card', from = '10:00', to = '16:00', lunch = false } = {}) {
  const db = openDb(':memory:');
  migrate(db);
  const day = nextWeekday();
  const wh = {};
  for (const k of WD) {
    wh[k] = shape === 'card'
      ? { enabled: true, from, to, lunchEnabled: lunch, lunchFrom: '12:00', lunchTo: '13:00' }
      : { on: true, from, to };
  }
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, working_hours) VALUES (1,'reg','x','Регистратор','registrar',0,'')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, specialty, working_hours) VALUES (7,'doc','x','Петров Пётр','doctor',1,'терапевт',?)").run(JSON.stringify(wh));
  db.prepare("INSERT INTO patients (id, full_name) VALUES (3,'Иванов Иван')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (4,'Сидорова Мария')").run();
  db.prepare("INSERT INTO services (id, name, price, duration_minutes) VALUES (21,'Консультация терапевта',100000,30)").run();
  if (DB) DB.close();
  DB = db;
  forgetSlots();
  return { db, day, dayIso: isoOf(day) };
}

const at = (day, hh, mm = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hh, mm, 0, 0).toISOString();
const countVisits = () => DB.prepare('SELECT COUNT(*) c FROM visits').get().c;

// ═══════════════════════════════════════════════════════════════════════════
// ЗАПИСЬ: мастер идёт через calendar_book
// ═══════════════════════════════════════════════════════════════════════════

test('ЗАНЯТОЕ ВРЕМЯ: запись мастера отклонена сообщением СЕРВЕРА, и не создано НИЧЕГО', async () => {
  const { day } = seed();
  // Календарь уже записал сюда пациента — то самое «второй регистратор».
  DB.prepare("INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status) VALUES (55,3,7,21,?,30,'scheduled')")
    .run(at(day, 11, 0));
  const before = countVisits();

  let shown = null;
  const out = await calendarBookOrAsk(
    { patient_id: 4, doctor_id: 7, service_id: 21, start: at(day, 11, 0), status: 'scheduled' },
    { askReason: async (text) => { shown = text; return null; } },   // «передумали»
  );

  assert.equal(out, null, 'мастер обязан вернуть «не записали», а не молча создать вторую запись');
  assert.equal(countVisits(), before, 'отказ обязан не оставлять после себя ни одной строки visits');

  // Отказ НАЗЫВАЕТ ВРАЧА И ЗАНЯТОЕ ВРЕМЯ — регистратура стоит перед человеком,
  // и «занято» без времени заставляет её тыкать в сетку наугад.
  assert.ok(shown, 'регистратору не показали ничего — прежний мастер молчал точно так же');
  assert.match(shown, /Петров Пётр/, 'в отказе нет врача: ' + shown);
  assert.match(shown, /11:00–11:30/, 'в отказе нет занятого времени: ' + shown);
});

// STAFF_HOURS_V1 (шаг 15) — ВРАЧ В ОТПУСКЕ. Сервер отказывает doctor_absent (calendar.js
// absenceRefusal) одними словами на все двери: calendar_book мастера, ensure_visit мастера
// визита и карточки CRM. Экран показывает отказ через bookErrorText — с врачом и датами, на
// языке экрана (шаблон сервера → слой запросов → tr), а экстренной записи поверх отпуска нет.
test('ОТПУСК ВРАЧА: запись отклонена словами сервера — врач и даты, на языке экрана; не создано ничего', async () => {
  const { day, dayIso } = seed();
  DB.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to) VALUES ('exc-wiz-1', 7, 'vacation', ?, ?)").run(dayIso, dayIso);
  const before = countVisits();
  const dates = dayIso.split('-').reverse().join('.');
  const TPL = 'Врач {doctor} в отпуске ({dates}) — выберите другой день или другого врача.';
  const fill = (s) => s.replace('{doctor}', 'Петров Пётр').replace('{dates}', dates);
  let asked = false;
  const book = () => calendarBookOrAsk(
    { patient_id: 4, doctor_id: 7, service_id: 21, start: at(day, 11, 0), status: 'scheduled' },
    { askReason: async () => { asked = true; return 'причина'; } },
  );
  const refusedWith = async (text) => {
    await assert.rejects(book(), (e) => {
      assert.equal(e.code, 'doctor_absent');
      assert.equal(e.message, text);
      return true;
    });
  };
  await refusedWith(fill(TPL));
  assert.equal(asked, false, 'отпуск не обходится экстренной записью — вопроса о причине нет');
  assert.equal(countVisits(), before, 'отказ оставил строку visits');

  const { STRINGS } = await import('../i18n-strings.js');
  const { setLang } = await import('../i18n.js');
  const { supabase } = await import('../../supabase.js');
  if (typeof window.dispatchEvent !== 'function') window.dispatchEvent = () => true;
  if (typeof globalThis.CustomEvent !== 'function') globalThis.CustomEvent = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
  try {
    setLang('en');
    await refusedWith(fill(STRINGS[TPL].en));
    assert.doesNotMatch(STRINGS[TPL].en, /[Ѐ-ӿ]/);
    // Мастер визита и карточка CRM показывают отказ ensure_visit тем же bookErrorText.
    setLang('uz');
    const { error } = await supabase.rpc('calendar_book', { patient_id: 4, doctor_id: 7, service_id: 21, start: at(day, 12, 0), status: 'scheduled' });
    assert.equal(error && error.code, 'doctor_absent');
    assert.equal(SPM.bookErrorText(error), fill(STRINGS[TPL].uz));
  } finally {
    setLang('ru');
  }
  assert.equal(countVisits(), before);
});

test('СОСЕДНИЙ СЛОТ записывается — стык не считается пересечением', async () => {
  const { day } = seed();
  DB.prepare("INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status) VALUES (55,3,7,21,?,30,'scheduled')")
    .run(at(day, 11, 0));

  const out = await calendarBookOrAsk(
    { patient_id: 4, doctor_id: 7, service_id: 21, start: at(day, 11, 30), status: 'scheduled' },
    { askReason: async () => { throw new Error('свободное время не должно спрашивать причину'); } },
  );

  assert.ok(out && out.created, 'запись на 11:30 обязана пройти');
  assert.equal(out.visit.patient_id, 4);
  assert.equal(out.visit.duration_minutes, 30, 'длительность обязана прийти из услуги');
  assert.equal(countVisits(), 2);
});

test('ЭКСТРЕННАЯ ЗАПИСЬ: причина обязательна и УХОДИТ В САМУ ЗАПИСЬ', async () => {
  const { day } = seed();
  DB.prepare("INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status) VALUES (55,3,7,21,?,30,'scheduled')")
    .run(at(day, 11, 0));

  const out = await calendarBookOrAsk(
    { patient_id: 4, doctor_id: 7, service_id: 21, start: at(day, 11, 0), status: 'scheduled' },
    { askReason: async () => 'острая боль, направлен из приёмного' },
  );

  assert.ok(out && out.created, 'с причиной запись поверх занятого обязана пройти');
  assert.equal(out.emergency, true, 'запись обязана быть помечена экстренной');
  const row = DB.prepare('SELECT notes FROM visits WHERE id = ?').get(out.visit.id);
  assert.match(row.notes, /острая боль, направлен из приёмного/, 'причина не осталась в записи: ' + row.notes);
  assert.match(row.notes, /11:00–11:30/, 'в записи не названо время, поверх которого записали: ' + row.notes);

  // Галочка без причины — это отсутствие проверки. Сервер её и не принимает.
  // CRM_JOIN_NOT_MOVE_V1 (3.23.0) — третий пациент: у пациентов 3 и 4 на 11:00 к этому врачу
  // уже стоят СВОИ записи, и calendar_book на ту же минуту для них — присоединение к записи,
  // а не новая запись поверх занятого.
  DB.prepare("INSERT INTO patients (id, full_name) VALUES (6,'Третий Пациент')").run();
  const { supabase } = await import('../../supabase.js');
  const bad = await supabase.rpc('calendar_book',
    { patient_id: 6, doctor_id: 7, service_id: 21, start: at(day, 11, 0), emergency: true, emergency_reason: 'x' });
  assert.equal(bad.error && bad.error.code, 'emergency_reason_required');
});

test('диалог экстренной записи НЕ ОТПУСКАЕТ без причины', async () => {
  seed();
  const p = askEmergencyReason('Это время занято: у врача Петров Пётр уже есть приём 11:00–11:30.');
  const overlay = document.body.children[document.body.children.length - 1];
  const btn = walk(overlay).find((n) => n.tagName === 'BUTTON' && /Записать экстренно/.test(textOf(n)));
  const area = walk(overlay).find((n) => n.tagName === 'TEXTAREA');
  assert.ok(btn && area, 'в диалоге нет поля причины или кнопки');

  let settled = false;
  p.then(() => { settled = true; });
  btn.click();                                  // пусто — не должно сработать
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(settled, false, 'пустая причина не должна записывать');

  area.value = 'острая боль';
  btn.click();
  assert.equal(await p, 'острая боль');
});

test('ВРЕМЯ БЕЗ ВЫБОРА ЧЕЛОВЕКА сдвигается на конец занятого, а не отказывает', async () => {
  // Пациент без слота приходит «сейчас»: прежний мастер ставил запасное время и
  // толкал её вперёд сам. Сдвиг остался, но конец занятого приёма называет
  // сервер в самом отказе — браузер его больше не угадывает.
  const { day } = seed();
  DB.prepare("INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status) VALUES (55,3,7,21,?,30,'scheduled')")
    .run(at(day, 10, 0));

  const out = await calendarBookOrAsk(
    { patient_id: 4, doctor_id: 7, service_id: 21, start: at(day, 10, 0), status: 'scheduled' },
    { autoTime: true, askReason: async () => { throw new Error('автоматическое время не должно спрашивать причину'); } },
  );
  assert.ok(out && out.created);
  assert.equal(new Date(out.visit.visit_date).getHours(), 10);
  assert.equal(new Date(out.visit.visit_date).getMinutes(), 30, 'запись обязана встать на 10:30 — конец занятого');
});

test('МАСТЕР ВИЗИТА: визит-контейнер дня получает слот через calendar_book — и отказ тот же', async () => {
  // Мастер визита (visit-wizard.js) заводит визит дня через ensure_visit —
  // так устроена модель «визит = один календарный день» (миграция 099), — а
  // время, длительность и услугу этому визиту ставит calendar_book. Значит и
  // запрет двойной записи у него ровно тот же.
  const { day } = seed();
  const { supabase } = await import('../../supabase.js');
  const start = at(day, 12, 0);

  DB.prepare("INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status) VALUES (55,3,7,21,?,30,'scheduled')")
    .run(start);

  const ev = await supabase.rpc('ensure_visit', { patient_id: 4, date: start, doctor_id: 7 });
  assert.ok(ev.data && ev.data.created, 'визит дня обязан создаться');

  const clash = await supabase.rpc('calendar_book',
    { visit_id: ev.data.visit.id, doctor_id: 7, service_id: 21, start, duration_minutes: 30 });
  assert.equal(clash.error && clash.error.code, 'slot_taken', 'мастер визита обязан получить тот же отказ');
  assert.equal(clash.error.params.doctor, 'Петров Пётр');
  assert.equal(clash.error.params.from, '12:00');

  // С причиной — проходит, причина уходит в саму запись, длительность из услуги.
  const emg = await supabase.rpc('calendar_book',
    { visit_id: ev.data.visit.id, doctor_id: 7, service_id: 21, start, duration_minutes: 30,
      emergency: true, emergency_reason: 'скорая привезла' });
  assert.ok(!emg.error, JSON.stringify(emg.error));
  assert.equal(emg.data.visit.duration_minutes, 30, 'визит мастера обязан получить длительность услуги');
  assert.match(emg.data.visit.notes, /скорая привезла/);
});

// ═══════════════════════════════════════════════════════════════════════════
// СЛОТЫ: одна реализация на весь продукт
// ═══════════════════════════════════════════════════════════════════════════

test('ГРАФИК ИЗ КАРТОЧКИ СОТРУДНИКА ({enabled,…}) — врач получает СВОИ часы, а не 09:00–18:00', async () => {
  const { dayIso } = seed({ shape: 'card', from: '10:00', to: '16:00' });
  const day = await loadSlotDay(7, dayIso, 30);
  assert.ok(day, 'сервер не ответил про слоты');
  assert.equal(day.window.from, '10:00', 'окно обязано быть из карточки сотрудника, а не по умолчанию');
  assert.equal(day.window.to, '16:00');

  const free = freeStartMinutes(day);
  assert.equal(free[0], 10 * 60, 'первый слот обязан быть в 10:00 — прежний мастер предлагал 09:00');
  assert.equal(free[free.length - 1], 15 * 60 + 30, 'последний слот обязан кончаться в 16:00');
  assert.ok(!free.includes(9 * 60), 'девять утра врачу не назначено — это было окно по умолчанию');
  assert.ok(!free.includes(17 * 60), 'семнадцать часов врачу не назначено');
});

test('ГРАФИК ИЗ «СОТРУДНИКОВ» ({on,…}) понимается тем же движком', async () => {
  const { dayIso } = seed({ shape: 'list', from: '11:00', to: '15:00' });
  const day = await loadSlotDay(7, dayIso, 30);
  assert.equal(day.window.from, '11:00');
  assert.equal(day.window.to, '15:00');
});

test('ОБЕД из карточки ВЫЧИТАЕТСЯ — его не вычитал никто', async () => {
  const { dayIso } = seed({ shape: 'card', from: '10:00', to: '16:00', lunch: true });
  const day = await loadSlotDay(7, dayIso, 30);
  const free = freeStartMinutes(day);

  assert.deepEqual((day.window.breaks || []).map((b) => b.from + '–' + b.to), ['12:00–13:00'],
    'окно обязано нести обеденный перерыв');
  assert.ok(!free.includes(12 * 60), 'обед предлагается как свободное: ' + free.map((m) => m).join(','));
  assert.ok(!free.includes(12 * 60 + 30), 'обед предлагается как свободное');
  assert.ok(free.includes(11 * 60 + 30), 'до обеда слоты обязаны остаться');
  assert.ok(free.includes(13 * 60), 'после обеда слоты обязаны появиться снова');
});

test('МАСТЕР И КАЛЕНДАРЬ ПРЕДЛАГАЮТ ОДИН И ТОТ ЖЕ СПИСОК — ради этого равенства задача и делалась', async () => {
  const { day, dayIso } = seed({ shape: 'card', from: '10:00', to: '16:00', lunch: true });
  DB.prepare("INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status) VALUES (55,3,7,21,?,30,'scheduled')")
    .run(at(day, 14, 0));

  // Мастер: клиент слотов, который зовут ОБА мастера (этот модуль).
  const wizard = freeStartMinutes(await loadSlotDay(7, dayIso, 30)).map((m) => m);

  // Календарь: тот же обработчик, теми же аргументами, вызванный напрямую —
  // ровно так его зовёт room-calendar.js.
  // SLOT_PACK_V1 — и мастер, и календарь спрашивают БЕЗ шага: начала вплотную.
  const calendar = calendarSlots(DB, { doctor_id: 7, date: dayIso, service_id: 21 }, USER)
    .slots.map((s) => hhmmToMin(s.start));

  assert.ok(wizard.length > 0, 'список свободного пуст — сравнивать нечего');
  assert.deepEqual(wizard, calendar, 'мастер и календарь предлагают РАЗНОЕ свободное время');
  assert.ok(!wizard.includes(14 * 60), 'занятое календарём время попало в предложения мастера');

  // И рабочее окно, которым календарь затеняет сетку (calendar_windows),
  // совпадает с тем, из которого мастер набирает слоты.
  const win = calendarWindows(DB, { doctor_ids: [7], date: dayIso, days: 1 }, USER).windows['doctor:7'][dayIso];
  const wizWin = (await loadSlotDay(7, dayIso, 30)).window;
  assert.deepEqual(win, wizWin, 'затенение календаря и окно мастера разошлись');
});

// ═══════════════════════════════════════════════════════════════════════════
// ГВОЗДЬ: вторая реализация не должна вернуться
// ═══════════════════════════════════════════════════════════════════════════

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VIEWS = path.join(HERE, '..', 'views');
// CRM_REAL_BOOKING_V1 (2026-09-21) — карточка заявки колл-центра предлагает
// оператору свободное время, то есть задаёт ТОТ ЖЕ вопрос, на котором четыре
// реализации расписания разошлись. Значит, и запрет «не считать слоты самому»
// относится к ней так же, как к двум мастерам.
const WIZARD_FILES = ['service-picker-modal.js', 'visit-wizard.js', 'crm.js'];

/** Убрать комментарии и не тронуть длину строк: разбор здесь про КОД. */
function stripComments(src) {
  let out = '', i = 0, n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && src[i + 1] === '*') {
      out += '  '; i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++; }
      out += '  '; i += 2; continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const q = c; out += c; i++;
      while (i < n) { if (src[i] === '\\') { out += src[i] + (src[i + 1] || ''); i += 2; continue; } out += src[i]; if (src[i] === q) { i++; break; } i++; }
      continue;
    }
    out += c; i++;
  }
  return out;
}

test('ни один мастер не завёл собственный расчёт слотов заново', () => {
  const offences = [];
  for (const f of WIZARD_FILES) {
    const code = stripComments(fs.readFileSync(path.join(VIEWS, f), 'utf8'));
    const lines = code.split(/\r?\n/);
    lines.forEach((L, idx) => {
      const at2 = `${f}:${idx + 1}`;
      // 1. Разбор графика врача. Он живёт в slot-engine.js, и только там —
      //    именно из-за двух форм одной колонки мастера и разошлись.
      if (/\bworking_?[Hh]ours\b/.test(L)) offences.push(`${at2} разбирает график врача: ${L.trim()}`);
      // 2. Своё окно по умолчанию. Ровно на нём мастер и календарь расходились
      //    на два часа с каждой стороны.
      if (/['"](?:0[89]|1[0-9]|2[0-3]):00['"]/.test(L) && !/name|label|placeholder/i.test(L)) {
        offences.push(`${at2} зашивает часы окна: ${L.trim()}`);
      }
      // 3. Форма дня недели. Ключи sun…sat означают, что файл сам решает,
      //    рабочий ли день.
      if (/['"]sun['"]\s*,\s*['"]mon['"]/.test(L)) offences.push(`${at2} раскладывает дни недели сам: ${L.trim()}`);
      // 4. Перебор дня шагом — тело функции вида slotsFor*.
      if (/for\s*\([^)]*\+=\s*(?:step|SNAP|30|15)\b/.test(L)) offences.push(`${at2} перебирает день шагом: ${L.trim()}`);
    });
  }
  assert.deepEqual(offences, [], 'в мастерах снова считают слоты сами:\n' + offences.join('\n'));
});

test('оба мастера СПРАШИВАЮТ сервер и НЕ ПИШУТ визит мимо него', () => {
  const spm = fs.readFileSync(path.join(VIEWS, 'service-picker-modal.js'), 'utf8');
  const viw = fs.readFileSync(path.join(VIEWS, 'visit-wizard.js'), 'utf8');

  assert.match(spm, /rpc\('calendar_slots'/, 'подбор услуг обязан спрашивать слоты у сервера');
  assert.match(spm, /rpc\('calendar_book'/, 'подбор услуг обязан записывать через calendar_book');
  assert.match(viw, /from '\.\/service-picker-modal\.js/, 'мастер визита обязан брать общий клиент слотов');

  // Прямая вставка визита мимо RPC — та самая дыра. Её быть не должно.
  for (const [name, src] of [['service-picker-modal.js', spm], ['visit-wizard.js', viw]]) {
    const code = stripComments(src);
    assert.ok(!/from\('visits'\)[\s\S]{0,120}\.insert\(/.test(code),
      name + ' снова вставляет визит через /api/db — запрет двойной записи так обходится');
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// CRM_REAL_BOOKING_V1 — МАСТЕР ЧИТАЕТ ОТВЕТ ensure_visit ЦЕЛИКОМ
// ═══════════════════════════════════════════════════════════════════════════
//
// У ensure_visit с book: три исхода, и визит есть во всех трёх (см.
// ensure-visit-answer.js). Мастер читал только ev.booked: ответ «визит дня
// УЖЕ С РАБОТОЙ, время ему не меняли» проходил как обычный визит дня — услуги
// ложились строками, а выбранный слот не занимал НИКТО. Регистратор обещал
// час, которого в календаре нет. Перенос ПУСТОГО визита дня проходил молча.
//
// Здесь мастер открывается КАК ЭКРАН — с настоящим каталогом, настоящими
// слотами врача и настоящей записью строк; подменяется только ответ
// ensure_visit, потому что именно его чтение и проверяется.

// Окно мастера — полноэкранный слой без класса: узнаётся по position:fixed.
const isWizard = (n) => !!(n && n.style && n.style.position === 'fixed');
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Мастер визита на пациента 3 с врачебной услугой 21, врач выбран, слот подобран. */
async function openWizardReady(opts = {}) {
  return openWizardReadyWith(null, opts);
}
async function openWizardReadyWith(prep, opts = {}) {
  const s = seed({ shape: 'card', from: '10:00', to: '16:00' });
  if (prep) prep(DB);
  DB.prepare('UPDATE services SET requires_doctor = 1 WHERE id = 21').run();
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  let saved = 0;
  await openVisitWizard(() => { saved++; }, { id: 3, full_name: 'Иванов Иван' }, { presetServiceIds: [21], ...opts });
  await flush(20);
  const overlay = document.body.children.find(isWizard);
  assert.ok(overlay, 'мастер визита не открылся');

  // Врач — тем же полем, что и человек: фокус → список → выбор.
  const docInp = walk(overlay).find((n) => n.tagName === 'INPUT' && n.getAttribute('placeholder') === 'Врач — поиск…');
  assert.ok(docInp, 'в строке сметы нет поля выбора врача');
  docInp.dispatchEvent({ type: 'focus' });
  const docList = docInp.parentElement.children.find((n) => n !== docInp);
  const item = docList && docList.children.find((n) => textOf(n).includes('Петров'));
  assert.ok(item, 'врач не предложен строке: ' + (docList ? textOf(docList) : '—'));
  item.dispatchEvent({ type: 'mousedown', preventDefault() {}, currentTarget: item });
  await wait(60); await flush(20);   // autoPickSlot → calendar_slots (настоящий) → время строки
  // PICK_DAY_V1 — время ставится само только СЕГОДНЯ. Врач посева работает
  // 10:00–16:00: вечером сегодня окон нет, и строка ждёт выбора дня — стенд
  // жмёт «Ближайшее», как регистратор (иначе тест зависел бы от часа запуска).
  const near = walk(document.body.children.find(isWizard)).find((n) => n.tagName === 'BUTTON' && n.attrs && n.attrs['data-pick-nearest'] !== undefined);
  if (near) { near.click(); await flush(20); }
  return { overlay: () => document.body.children.find(isWizard), day: s.day, dayIso: s.dayIso, saved: () => saved };
}

/** Кнопка сметы «Далее / Сформировать счёт» — нажимать, пока не дошли до записи. */
async function pressUntilCreate() {
  for (let i = 0; i < 6; i++) {
    const ov = document.body.children.find(isWizard);
    if (!ov) break;
    const btn = walk(ov).filter((n) => n.tagName === 'BUTTON')
      .find((n) => /^\s*(Далее|Сформировать счёт|Записать услуги)/.test(textOf(n).replace(/\s+/g, ' ').trim()));
    if (!btn) break;
    btn.click();
    await wait(60); await flush(30);
    if (RPC.some((c) => c.name === 'ensure_visit')) break;
  }
  await wait(80); await flush(30);
}

// МАСТЕР — ДВЕРЬ ПРИВЯЗКИ, А НЕ ТОЛЬКО ЗАПИСИ (разбор ревью, R1). «Направить
// на услуги» из кабинета врача и «анализы утром, консультация после обеда» у
// стойки — это вторая услуга в ТОТ ЖЕ день, а визит у пациента на день один
// (и календарь второго тоже не заведёт). Отказ по занятому дню оставлял
// такого пациента без строк, без счёта и без маршрутного листа. Поэтому
// здесь занятый день — не отказ: услуги ложатся в существующий приём со
// своим scheduled_at, головной слот не занимается, и об этом сказано вслух.
test('МАСТЕР: визит дня с работой — услуги ЛОЖАТСЯ в него, слот не занимается, и об этом сказано', async () => {
  const w = await openWizardReady();
  const start = at(w.day, 11, 20);
  DB.prepare("INSERT INTO visits (id, patient_id, doctor_id, service_id, visit_date, duration_minutes, status) VALUES (55,3,7,21,?,30,'arrived')").run(start);
  ENSURE_OVERRIDE = { visit: DB.prepare('SELECT * FROM visits WHERE id = 55').get(), created: false, booked: false,
    reason: 'day_visit_busy', day_visit: { id: 55, start: '11:20', duration_minutes: 30, doctor_id: 7, doctor_name: 'Петров Пётр' } };
  try {
    await pressUntilCreate();
    assert.ok(RPC.some((c) => c.name === 'ensure_visit' && c.body.book), 'мастер не дошёл до записи с book: — стенд не довёл его до конца');
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM visit_services WHERE visit_id = 55').get().c, 1,
      'услуга не легла в существующий приём — пациент у стойки остался без строки, счёта и маршрутного листа');
    assert.ok(!RPC.some((c) => c.name === 'calendar_book'),
      'мастер занял слот вторым вызовом, хотя сервер сказал, что время визита не меняется');
    assert.ok(TOASTS.some((t) => /11:20/.test(t) && /Петров Пётр/.test(t) && /время не занято/.test(t)
        && /услуги записаны на существующий приём/i.test(t)),
      'регистратору не сказано, что слот не занят, а услуги легли в уже идущий приём: ' + JSON.stringify(TOASTS));
    assert.equal(w.saved(), 1, 'onSaved не вызван — кабинет врача не получит маршрутный лист');
  } finally { ENSURE_OVERRIDE = null; }
});

test('МАСТЕР: пустой визит дня перенесён — сказано, откуда и куда, и услуги записаны', async () => {
  const w = await openWizardReady();
  const start = at(w.day, 16, 0);
  DB.prepare("INSERT INTO visits (id, patient_id, doctor_id, visit_date, duration_minutes, status) VALUES (55,3,7,?,30,'scheduled')").run(start);
  const wizEnsure = RPC.length;
  const moved = DB.prepare('SELECT * FROM visits WHERE id = 55').get();
  moved.visit_date = at(w.day, 10, 0);   // куда перенёс сервер — на выбранный слот
  ENSURE_OVERRIDE = { visit: moved, created: false, booked: true, moved: true,
    from: { start: '16:00', doctor_id: 7, doctor_name: 'Петров Пётр' } };
  try {
    await pressUntilCreate();
    const ev = RPC.slice(wizEnsure).find((c) => c.name === 'ensure_visit');
    assert.ok(ev && ev.body.book, 'мастер не дошёл до записи с book:');
    const picked = new Date(ev.body.book.start);
    const hhmm = String(picked.getHours()).padStart(2, '0') + ':' + String(picked.getMinutes()).padStart(2, '0');
    assert.ok(TOASTS.some((t) => t.includes('Приём перенесён с 16:00 (Петров Пётр) на ' + hhmm)),
      'перенос прошёл молча или без «откуда»: регистратор не скажет пациенту, что прежнего часа больше нет — ' + JSON.stringify(TOASTS));
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM visit_services WHERE visit_id = 55').get().c, 1,
      'после переноса услуга не легла в визит');
    assert.ok(TOASTS.some((t) => /Услуги добавлены/.test(t)), 'перенос — это успех, а об успехе не сказано: ' + JSON.stringify(TOASTS));
  } finally { ENSURE_OVERRIDE = null; }
});

/// REPORTS_V2 → REFERRAL_LINE_V1 · DOCTOR_REFERRAL_DESK_V1 (ревью полировки 3.21.0, L-1; проба RF1f) —
// «Направить на услуги» из кабинета врача. До 3.21.0 мастер ставил врачу его внутренний источник
// «Кто направил» ВИЗИТА: на новый день визит его сохранял, и врач получал процент со всех строк
// визита (26 000 вместо 8 000). Правило владельца — врач получает бонус за услугу, которую
// направил: источник врача — у каждой новой СТРОКИ направления, визит уходит без направившего
// (его выбирает только стойка руками; галочки «Пациент по направлению» в мастере направления нет).
test('МАСТЕР из кабинета (ревью полировки L-1): визит уходит БЕЗ направившего, строки — с источником врача', async () => {
  DB_INSERTS.length = 0;
  const w = await openWizardReady({ referrerDoctorId: 7 });
  const src = DB.prepare('SELECT id FROM referral_sources WHERE doctor_id = 7').get();
  assert.ok(src, 'у врача нет внутреннего источника — посев не тот');
  assert.ok(!textOf(w.overlay()).includes('Пациент по направлению'), 'в мастере направления врача снова выбирают «Кто направил» визита');
  await pressUntilCreate();
  const ev = RPC.find((c) => c.name === 'ensure_visit');
  assert.ok(ev, 'мастер не дошёл до записи');
  assert.equal(ev.body.referral_source_id, null, 'врач подставлен «Кто направил» всего визита: ' + JSON.stringify(ev.body));
  const v = DB.prepare('SELECT referral_source_id FROM visits WHERE patient_id = 3 ORDER BY id DESC LIMIT 1').get();
  assert.equal(v && v.referral_source_id, null, 'визит записан с направившим-врачом');
  const lines = DB_INSERTS.filter((d) => d.table === 'visit_services').map((d) => (Array.isArray(d.values) ? d.values[0] : d.values));
  assert.ok(lines.length >= 1, 'строк направления нет');
  for (const row of lines) assert.equal(row.referred_by_source_id, src.id, 'строка направления без источника врача: ' + JSON.stringify(row));
  assert.equal(w.saved(), 1);
});

// Ревью I3 (владелец: внешний партнёр сохраняет своё) — у пациента уже есть направивший:
// визит уходит без направившего, и отчёты засчитывают пациента партнёру (COALESCE визит → пациент).
test('МАСТЕР из кабинета: пациент партнёра остаётся пациентом партнёра', async () => {
  const w = await openWizardReadyWith((db) => {
    const pid = db.prepare("INSERT INTO referral_sources (name) VALUES ('Клиника Х')").run().lastInsertRowid;
    db.prepare('UPDATE patients SET referral_source_id = ? WHERE id = 3').run(pid);
  }, { referrerDoctorId: 7 });
  await pressUntilCreate();
  const ev = RPC.find((c) => c.name === 'ensure_visit');
  assert.ok(ev, 'мастер не дошёл до записи');
  assert.equal(ev.body.referral_source_id, null, 'врач подставлен поверх партнёра пациента');
  assert.equal(w.saved(), 1);
});

test('МАСТЕР у стойки (без врача-направителя) направившего не подставляет; «Пациент по направлению» — на месте', async () => {
  const w = await openWizardReady();
  assert.ok(textOf(w.overlay()).includes('Пациент по направлению'), 'стойка потеряла «Кто направил» визита');
  await pressUntilCreate();
  const ev = RPC.find((c) => c.name === 'ensure_visit');
  assert.ok(ev, 'мастер не дошёл до записи');
  assert.equal(ev.body.referral_source_id, null);
});

test('ревью полировки L-1: подстановки врача «Кто направил» визита в мастере больше нет', async () => {
  const mod = await import('../views/visit-wizard.js');
  assert.equal(mod.presetReferrer, undefined, 'presetReferrer вернулся — врач снова станет направившим всего визита');
  const src = fs.readFileSync(path.join(VIEWS, 'visit-wizard.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /presetReferrer\s*\(/, 'мастер снова подставляет врача направившим визита');
});

test('кабинет врача открывает мастер направления с врачом-направителем (его источник — у строк)', () => {
  const sw = fs.readFileSync(path.join(VIEWS, 'service-workspace.js'), 'utf8');
  // DOCTOR_RECOMMEND_V1 — мастер открывается в режиме рекомендации; врач-направитель по-прежнему передаётся.
  assert.match(sw, /title: 'Направить на услуги', recommend: true, referrerDoctorId: referringDoctorId\(ctx\)/,
    '«Направить на услуги» не передаёт мастеру врача-направителя');
});

// PACKAGES_V1 (ревью I-1) — ДЕНЬГИ ПАКЕТА В МАСТЕРЕ. VIP 10 % + УЗИ по пакету
// 200 000 со скидкой 20 % + приём 100 000. Сервер кладёт на строку пакета её
// скидку (40 000), а присланную скидку — только на приём. Раньше мастер брал
// 10 % со всей сметы (30 000) и присылал их — скидка счёта выходила 70 000
// вместо 50 000.
test('МАСТЕР: VIP + пакет — в счёт уходит скидка только на строки без пакета', async () => {
  await openWizardReadyWith((db) => {
    const cat = db.prepare("INSERT INTO patient_categories (name, discount_percent) VALUES ('VIP', 10)").run().lastInsertRowid;
    db.prepare('UPDATE patients SET category_id = ? WHERE id = 3').run(cat);
    db.prepare("INSERT INTO services (id, name, price, type) VALUES (31, 'УЗИ брюшной полости', 200000, 'imaging')").run();
    db.prepare("INSERT INTO service_templates (name, service_ids, discount_percent, valid_from, valid_until, is_package, discount_mode, discount_value) VALUES ('Осень', '[31]', 20, '2000-01-01', '2999-12-31', 1, 'percent', 20)").run();   // SERVICES_PACKAGES_V1
  });
  const ov = document.body.children.find(isWizard);
  const tplBtn = walk(ov).find((n) => n.tagName === 'BUTTON' && /Выбрать шаблон/.test(textOf(n)));
  assert.ok(tplBtn, 'нет кнопки «Выбрать шаблон»');
  tplBtn.click();
  await wait(40); await flush(20);
  const modal = document.body.children.find((n) => n !== ov && /Шаблоны/.test(textOf(n)));
  assert.ok(modal, 'окно шаблонов не открылось');
  const row = walk(modal).find((n) => n.tagName === 'BUTTON' && /Осень/.test(textOf(n)));
  assert.ok(row, 'пакет «Осень» не предложен: ' + textOf(modal));
  row.click();
  await wait(40); await flush(20);
  assert.ok(textOf(document.body.children.find(isWizard)).includes('Скидка пакета'), 'смета не показывает скидку пакета');
  // Лояльность 10 % — руками, как регистратор (скидка группы VIP подставилась бы сама).
  const disc = walk(document.body.children.find(isWizard)).find((n) => n.tagName === 'INPUT' && n.max === '100');
  assert.ok(disc, 'нет поля скидки лояльности');
  disc.value = '10';
  disc.dispatchEvent({ type: 'input', target: disc, currentTarget: disc });
  await flush(5);

  await pressUntilCreate();
  // Строки легли на два дня (приём — со слотом, УЗИ — на дату записи): два
  // счёта. Счёт УЗИ скидку лояльности не применил (строк без пакета в нём нет,
  // rest_discount = 0) — она целиком переносится на счёт приёма. Раньше мастер
  // вычитал invoice.discount_amount (40 000 пакета) и терял её.
  // Сколько дней выйдет, зависит от часов: после полуночи первый свободный
  // слот приёма может оказаться в тот же день, что и УЗИ, — тогда счёт один.
  // Деньги от этого не зависят: сверяем присланную скидку и итог по базе.
  // INVOICE_APPEND_V1 (ревью-2) — на два дня процент лояльности считается по
  // дням: счёт приёма — его 10 000, счёт УЗИ (строк без пакета нет) — 0.
  const calls = RPC.filter((c) => c.name === 'create_invoice_for_visit').map((c) => c.body);
  assert.ok(calls.length === 1 || calls.length === 2, JSON.stringify(calls));
  const svcOf = (b) => b.visit_service_ids.map((id) => DB.prepare('SELECT service_id FROM visit_services WHERE id = ?').get(id).service_id);
  if (calls.length === 1) {
    assert.equal(calls[0].discount_amount, 10000, 'в счёт ушла скидка со всей сметы, а не с приёма: ' + JSON.stringify(calls));
  } else {
    for (const b of calls) {
      const uzi = svcOf(b).includes(31);
      assert.equal(b.discount_amount, uzi ? 0 : 10000, (uzi ? 'счёту УЗИ ушла скидка лояльности: ' : 'счёт приёма без своей скидки: ') + JSON.stringify(calls));
    }
  }
  const tot = DB.prepare('SELECT SUM(subtotal) subtotal, SUM(discount_amount) discount_amount, SUM(total_amount) total_amount FROM invoices').get();
  assert.deepEqual({ ...tot }, { subtotal: 300000, discount_amount: 50000, total_amount: 250000 });
  assert.equal(DB.prepare('SELECT package_id FROM visit_services WHERE service_id = 31').get().package_id, 1);
});

// ═══════════════════════════════════════════════════════════════════════════
// LIVE_AUDIT_FIX_V1 — «Добавить услуги» / конверсия CRM: мастер не заводит
// пустой визит тем, кому строки визита не вставить, и не оставляет пустой
// визит за отказом строки.
// ═══════════════════════════════════════════════════════════════════════════
test('LIVE_AUDIT_FIX_V1: медсестра и колл-центр — мастер отказывает сразу, визит не заводится', async () => {
  const { openVisitWizard, VISIT_LINE_ROLES } = await import('../views/visit-wizard.js');
  const { readFileSync } = await import('node:fs');
  // зеркало реестра: те же роли, что у visit_services.insert
  const { REGISTRY } = await import('../../../../server/db/schema-registry.js');
  assert.deepEqual([...VISIT_LINE_ROLES].sort(), [...REGISTRY.visit_services.write.insert.roles].sort());
  for (const role of ['nurse', 'callcenter', 'cashier', 'lab']) {
    seed();
    document.body.children.length = 0; TOASTS.length = 0; RPC.length = 0;
    window.easymed = { state: { user: { id: 1, role, extra_roles: [] } } };
    try {
      await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, { presetServiceIds: [21] });
      await flush(10);
      assert.ok(!document.body.children.find(isWizard), role + ': мастер открылся');
      assert.equal(RPC.filter((c) => c.name === 'ensure_visit').length, 0, role + ': визит заведён');
      assert.equal(countVisits(), 0);
      assert.ok(TOASTS.some((t) => /регистратура, врач или администратор/.test(t)), role + ': отказ не сказан: ' + JSON.stringify(TOASTS));
    } finally { delete window.easymed; }
  }
  // кнопки карты и конверсия CRM спрашивают то же правило
  const card = readFileSync(new URL('../views/patient-card.js', import.meta.url), 'utf8');
  assert.equal((card.match(/tabEdit\('services'\) && canAddVisitLines\(\)/g) || []).length, 2, 'кнопки «Добавить услуги» карты пациента не спрашивают роль строк визита');
  const crm = readFileSync(new URL('../views/crm.js', import.meta.url), 'utf8');
  assert.match(crm, /function afterConvert\(r, p\) \{[^]*?isRouteAllowed\('patient-card'\)[^]*?if \(!canAddVisitLines\(\)\)/);
  assert.ok(!/onCreated: \(p\) => \{\s*if \(refs\.onNavigate\) refs\.onNavigate\('patient-card'/.test(crm), 'конверсия снова ведёт колл-центр в карту без проверки');
});

test('LIVE_AUDIT_FIX_V1: строка услуги не легла — заведённый мастером визит удаляется, пустого не остаётся', async () => {
  await openWizardReadyWith((db) => {
    db.exec("CREATE TRIGGER t_fail BEFORE INSERT ON visit_services BEGIN SELECT RAISE(ABORT, 'диск занят'); END;");
  });
  assert.equal(countVisits(), 0);
  await pressUntilCreate();
  assert.ok(RPC.some((c) => c.name === 'ensure_visit'), 'мастер не дошёл до записи');
  assert.ok(TOASTS.some((t) => /Не удалось сохранить услуги/.test(t)), 'отказ не сказан: ' + JSON.stringify(TOASTS));
  assert.ok(RPC.some((c) => c.name === 'discard_empty_visit'), 'мастер не убрал за собой пустой визит');
  assert.equal(countVisits(), 0, 'за отказом строки остался пустой визит');
});

test('LIVE_AUDIT_FIX_V1: регистратура заводит полис по номеру; второй ввод того же номера — тот же полис; процент покрытия не её', async () => {
  seed();
  DB.prepare("INSERT INTO payers (id, name, kind) VALUES (7, 'Страховая', 'insurance')").run();
  const a = await SPM.resolvePolicyId({ payerId: 7, number: ' AB-123 ' });
  assert.equal(a.error, null, 'регистратуре отказано: ' + (a.error && a.error.message));
  assert.ok(a.id, 'полис не заведён');
  const b = await SPM.resolvePolicyId({ payerId: 7, number: 'AB-123' });
  assert.equal(b.id, a.id, 'тот же номер завёл второй полис');
  assert.equal(DB.prepare('SELECT COUNT(*) c FROM payer_policies').get().c, 1);
  assert.equal(DB.prepare('SELECT coverage_percent p FROM payer_policies').get().p, 0);
  // процент покрытия — не решение стойки
  const { compile } = await import('../../../../server/db/query-compiler.js');
  assert.throws(() => compile({ table: 'payer_policies', op: 'insert', values: { payer_id: 7, name: 'X', coverage_percent: 100 } },
    { id: 1, role: 'registrar', extra_roles: [] }, { db: DB }), /меняет только администратор/);
});

test('LIVE_AUDIT_FIX_V1: врачу мастер не обещает шаблон и плательщика, которых сервер не сохранит; регистратору — показывает', async () => {
  const perms = await import('../permissions.js');
  const { REGISTRY } = await import('../../../../server/db/schema-registry.js');
  assert.deepEqual([...perms.SERVICE_TEMPLATE_ROLES].sort(), [...REGISTRY.service_templates.write.insert.roles].sort());
  assert.equal(REGISTRY.service_templates.write.grant, 'settings.service_packages');
  const { PATIENT_PAYER_ROLES } = await import('../views/visit-wizard.js');
  assert.deepEqual([...PATIENT_PAYER_ROLES].sort(), [...REGISTRY.patients.write.update.roles].sort());
  const txt = () => textOf(document.body.children.find(isWizard) || { children: [] });
  const openAs = async (role) => {
    window.easymed = { state: { user: { id: 1, role, extra_roles: [] } } };
    perms.setActorRoles([role]);
    return openWizardReady();
  };
  try {
    await openAs('doctor');
    assert.ok(!/Сохранить как шаблон/.test(txt()), 'врачу показана кнопка шаблона — сервер откажет');
    assert.match(txt(), /Плательщика укажет регистратура или касса/);
    await openAs('registrar');
    assert.match(txt(), /Сохранить как шаблон/);
    assert.ok(!/Плательщика укажет регистратура/.test(txt()));
  } finally {
    delete window.easymed;
    perms.setActorRoles([]);
  }
});

test('LIVE_AUDIT_FIX_V1 (A5): мастер визита — хирургия без койки отказывает ДО визита', async () => {
  await openWizardReadyWith((db) => { db.prepare("UPDATE services SET type = 'other' WHERE id = 21").run(); });
  await pressUntilCreate();
  assert.ok(TOASTS.some((t) => /положите пациента на койку/.test(t)), 'отказ не сказан: ' + JSON.stringify(TOASTS));
  assert.ok(!RPC.some((c) => c.name === 'ensure_visit'), 'визит заведён до отказа');
  assert.equal(countVisits(), 0);
});

// ═══════════════════════════════════════════════════════════════════════════
// REFERRAL_BILL_V1 (2026-09-29) — НАПРАВЛЕНИЕ ВРАЧА САМО ВЫСТАВЛЯЕТ СЧЁТ.
//
// Владелец: «While we are seeing the patient as a doctor and refer to another
// service or a doctor we cannot see them in the cashier's window.» Мастер у
// врача заводил строки без счёта, а касса видит только счета. Теперь у врача
// «Сразу выставить счёт» стоит и отмечена; «Кто платит», ручной скидки и
// промокода у него нет, в счёт уходит discount_amount: 0 и payer_id: null
// (скидку группы даёт сервер). Сервер здесь настоящий и тоже врачебный.
// ═══════════════════════════════════════════════════════════════════════════
const INVOICE_TICK = 'Сразу выставить счёт — он появится в кассе («Приём оплат»)';
const WAITING_HINT = 'Счёт выставит касса — пациент в «Приём оплат» → «Ждут счёта».';

/** Жать «Далее», пока смета не дойдёт до «Подтверждения» (без записи). */
async function pressUntilConfirm() {
  for (let i = 0; i < 6; i++) {
    const ov = document.body.children.find(isWizard);
    if (!ov || textOf(ov).includes(INVOICE_TICK)) break;
    const btn = walk(ov).filter((n) => n.tagName === 'BUTTON').find((n) => /^\s*Далее/.test(textOf(n).replace(/\s+/g, ' ').trim()));
    if (!btn) break;
    btn.click();
    await wait(40); await flush(20);
  }
}
const invoiceTick = (ov) => {
  const label = walk(ov).find((n) => n.tagName === 'LABEL' && textOf(n).includes(INVOICE_TICK));
  return label && label.children.find((n) => n.tagName === 'INPUT');
};

// Стенд отдаёт вложенные связи плоскими ('patient_categories.name'), и скидка
// группы в смету не подставлялась. Здесь — тем же reshape, что настоящий
// маршрут (routes/db.js): у врача смета показывает скидку группы, и ровно
// поэтому важно, что в счёт он шлёт 0 (иначе сервер отказал бы, 403).
const { reshape } = await import('../../../../server/routes/db.js');
async function asRole(role, id, fn) {
  const perms = await import('../permissions.js');
  const was = { id: USER.id, role: USER.role };
  const openWas = window.open;
  const fetchWas = globalThis.fetch;
  const opened = { n: 0 };
  window.open = () => { opened.n++; return { document: { open() {}, write() {}, close() {} }, focus() {}, print() {}, close() {} }; };
  globalThis.fetch = async (url, opts) => {
    const res = await fetchWas(url, opts);
    if (String(url) !== '/api/db' || !res.ok) return res;
    let meta;
    try { meta = compile(JSON.parse((opts && opts.body) || '{}'), USER).meta; } catch { return res; }
    if (meta.op !== 'select' || !meta.embeds || !meta.embeds.length) return res;
    const json = await res.json();
    const rows = Array.isArray(json.data) ? json.data : (json.data ? [json.data] : []);
    reshape(rows, meta);
    return { ok: true, status: res.status, json: async () => json };
  };
  window.easymed = { state: { user: { id, role, extra_roles: [] } } };
  perms.setActorRoles([role]);
  Object.assign(USER, { id, role });
  try { await fn(opened); }
  finally {
    Object.assign(USER, was);
    window.open = openWas;
    globalThis.fetch = fetchWas;
    delete window.easymed;
    perms.setActorRoles([]);
  }
}
const vipPatient = (db) => {
  const cat = db.prepare("INSERT INTO patient_categories (name, discount_percent) VALUES ('VIP', 10)").run().lastInsertRowid;
  db.prepare('UPDATE patients SET category_id = ? WHERE id = 3').run(cat);
};

test('REFERRAL_BILL_V1: врач — счёт стоит и отмечен, плательщика и ручной скидки нет, в счёт уходят discount_amount: 0 и payer_id: null', async () => {
  await asRole('doctor', 7, async (opened) => {
    const w = await openWizardReadyWith(vipPatient);
    const txt = textOf(w.overlay());
    assert.match(txt, /Плательщика укажет регистратура или касса/, 'врачу показан выбор плательщика');
    assert.equal(walk(w.overlay()).find((n) => n.tagName === 'INPUT' && n.max === '100'), undefined, 'врачу показано поле ручной скидки');
    assert.ok(!/Скидка \(лояльность\)/.test(txt), 'врачу показана подпись ручной скидки');
    assert.ok(!/Промокод \/ карта \/ сертификат/.test(txt), 'врачу показан промокод');
    assert.match(txt, /Скидка группы «VIP» — 10%: применится в счёте сама/, 'врачу не сказано, откуда скидка группы');

    await pressUntilConfirm();
    const tick = invoiceTick(w.overlay());
    assert.ok(tick, 'у врача нет галочки «Сразу выставить счёт»: ' + textOf(w.overlay()));
    assert.ok(tick.hasAttribute('checked'), 'галочка «Сразу выставить счёт» у врача не отмечена');
    assert.ok(!textOf(w.overlay()).includes('у вашей роли нет права'), 'врачу сказано, что права нет');

    await pressUntilCreate();
    const calls = RPC.filter((c) => c.name === 'create_invoice_for_visit').map((c) => c.body);
    assert.ok(calls.length >= 1, 'мастер врача не выставил счёт');
    for (const b of calls) {
      assert.equal(b.discount_amount, 0, 'врач прислал ручную скидку: ' + JSON.stringify(b));
      assert.equal(b.payer_id, null, 'врач выставил счёт плательщику: ' + JSON.stringify(b));
    }
    const inv = DB.prepare('SELECT * FROM invoices ORDER BY id').all();
    assert.equal(inv.length, calls.length, 'сервер отказал врачу в счёте: ' + JSON.stringify(TOASTS));
    assert.ok(inv.every((i) => i.status === 'unpaid' && i.created_by === 7 && i.payer_id === null));
    assert.ok(inv.every((i) => Math.abs(i.discount_amount - i.subtotal * 0.1) < 0.01), 'скидку группы сервер дал сам: ' + JSON.stringify(inv));
    assert.ok(TOASTS.some((t) => /Счёт пациента выставлен — виден в кассе/.test(t)), JSON.stringify(TOASTS));
    assert.ok(!TOASTS.some((t) => t.includes(WAITING_HINT)), 'всё выставлено — «Ждут счёта» не при чём');
    assert.equal(opened.n, 0, 'у врача напечатался счёт — его бумага маршрутный лист кабинета');
    assert.equal(w.saved(), 1);
  });
});

test('REFERRAL_BILL_V1: врач снял «Сразу выставить счёт» — строки ждут кассу, тост ведёт в «Ждут счёта», и касса их видит', async () => {
  await asRole('doctor', 7, async () => {
    const w = await openWizardReady();
    await pressUntilConfirm();
    const tick = invoiceTick(w.overlay());
    assert.ok(tick, 'у врача нет галочки «Сразу выставить счёт»');
    tick.checked = false;   // снять — как человек
    tick.dispatchEvent({ type: 'change', target: tick, currentTarget: tick });
    await pressUntilCreate();
    assert.equal(RPC.filter((c) => c.name === 'create_invoice_for_visit').length, 0, 'счёт выставлен при снятой галочке');
    assert.ok(TOASTS.some((t) => t.includes(WAITING_HINT)), 'тост не говорит, где касса найдёт пациента: ' + JSON.stringify(TOASTS));
    // REFBILL_REVIEW_V1 (ревью M1) — запись может лечь на завтра (слот подбирается по часам врача),
    // а будущие визиты касса находит поиском — поиск на сервере.
    const out = getRpc('cashier_unbilled')(DB, { q: 'Иванов' }, { id: 1, role: 'cashier' });
    assert.equal(out.rows.length, 1, 'касса не видит строки врача без счёта');
    assert.equal(out.rows[0].patient_id, 3);
    assert.equal(out.rows[0].total, 100000);
  });
});

test('REFERRAL_BILL_V1: регистратура — как прежде: плательщик, ручная скидка, промокод и печать счёта', async () => {
  await asRole('registrar', 1, async (opened) => {
    const w = await openWizardReadyWith(vipPatient);
    const txt = textOf(w.overlay());
    assert.ok(!/Плательщика укажет регистратура/.test(txt));
    assert.ok(walk(w.overlay()).find((n) => n.tagName === 'INPUT' && n.max === '100'), 'у регистратуры пропало поле скидки');
    // DISCOUNT_V2 (3.22.0) — промокоды — в выборе скидки (одна скидка); карты — «Оплатить картой / сертификатом», если они есть.
    assert.ok(walk(w.overlay()).find((n) => n.tagName === 'SELECT' && n.attrs['data-discount-choice'] !== undefined), 'у регистратуры нет выбора скидки');
    assert.match(txt, /Скидка группы «VIP» — 10% подставлена; можно изменить/);
    await pressUntilCreate();
    const calls = RPC.filter((c) => c.name === 'create_invoice_for_visit').map((c) => c.body);
    assert.ok(calls.length >= 1);
    assert.equal(calls[0].discount_amount, 10000, 'скидка регистратуры (подставленная группа) уходит в счёт, как раньше');
    assert.ok(opened.n >= 1, 'регистратуре счёт печатается, как раньше');
  });
});

// REFERRAL_BILL_V1, дополнение владельца (2026-09-29) — «Leave for Касса»: у
// пациента в карте плательщик (действующий) — врач счёта не выставляет вовсе;
// строки ждут кассу в «Ждут счёта», и касса выставит счёт нужному плательщику.
const CARD_PAYER_NOTE = 'У пациента в карте плательщик — счёт выставит касса.';
const cardPayer = (active = 1) => (db) => {
  db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (5, 'Esado', 'insurance', ?)").run(active);
  db.prepare('UPDATE patients SET payer_id = 5 WHERE id = 3').run();
};

test('REFERRAL_BILL_V1: плательщик в карте — у врача счёта нет: примечание вместо галочки, счёт не зовётся, тост «Ждут счёта», касса видит визит', async () => {
  await asRole('doctor', 7, async () => {
    const w = await openWizardReadyWith(cardPayer(1));
    await pressUntilConfirm();
    const ov = w.overlay();
    assert.ok(textOf(ov).includes(CARD_PAYER_NOTE), 'на подтверждении не сказано, что счёт выставит касса: ' + textOf(ov));
    assert.equal(invoiceTick(ov), undefined, 'галочка «Сразу выставить счёт» обещает счёт, которого врач не выставит');
    assert.match(textOf(ov), /Кто платит\s+Esado · Страховая/, '«Кто платит» — плательщик из карты');
    assert.ok(!textOf(ov).includes('Пациент — оплата в кассе'), '«оплата в кассе» спорит с плательщиком в карте');
    await pressUntilCreate();
    assert.equal(RPC.filter((c) => c.name === 'create_invoice_for_visit').length, 0, 'врач выставил счёт пациенту со страховой в карте');
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM invoices').get().c, 0);
    assert.ok(TOASTS.some((t) => t.includes(WAITING_HINT)), 'тост не ведёт в «Ждут счёта»: ' + JSON.stringify(TOASTS));
    assert.ok(!TOASTS.some((t) => /не выставлен/.test(t)), 'это не отказ, а правило: ' + JSON.stringify(TOASTS));
    // REFBILL_REVIEW_V1 (ревью M1) — запись может лечь на завтра (слот подбирается по часам врача),
    // а будущие визиты касса находит поиском — поиск на сервере.
    const out = getRpc('cashier_unbilled')(DB, { q: 'Иванов' }, { id: 1, role: 'cashier' });
    assert.equal(out.rows.length, 1, 'касса не видит визит в «Ждут счёта»');
    assert.equal(out.rows[0].patient_id, 3);
    assert.equal(w.saved(), 1);
  });
});

test('REFERRAL_BILL_V1: плательщик в карте выключен — врач выставляет счёт пациенту, как обычно', async () => {
  await asRole('doctor', 7, async () => {
    const w = await openWizardReadyWith(cardPayer(0));
    await pressUntilConfirm();
    assert.ok(invoiceTick(w.overlay()), 'выключенный плательщик — не плательщик: галочка на месте');
    assert.ok(!textOf(w.overlay()).includes(CARD_PAYER_NOTE));
    await pressUntilCreate();
    const inv = DB.prepare('SELECT * FROM invoices').all();
    assert.equal(inv.length, 1, 'счёт не выставлен: ' + JSON.stringify(TOASTS));
    assert.equal(inv[0].payer_id, null);
  });
});

test('REFERRAL_BILL_V1: плательщик в карте — регистратура как прежде: галочка, счёт выставлен', async () => {
  await asRole('registrar', 1, async () => {
    const w = await openWizardReadyWith(cardPayer(1));
    await pressUntilConfirm();
    const tick = invoiceTick(w.overlay());
    assert.ok(tick && tick.hasAttribute('checked'), 'у регистратуры пропала галочка');
    assert.ok(!textOf(w.overlay()).includes(CARD_PAYER_NOTE));
    await pressUntilCreate();
    assert.ok(RPC.some((c) => c.name === 'create_invoice_for_visit'), 'регистратура не выставила счёт');
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM invoices').get().c, 1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// REFBILL_REVIEW_V1 (ревью C1) — сервер сверяет тариф строки врача с расчётом
// ЭТОГО визита (quoteTier: пациент, день визита, сам визит исключён) и чужой
// тариф отказывает. Смета мастера спрашивала тариф раньше и без визита: строки
// прошлых дней той же записи (массаж на пять дней одной записью) и строки
// визита дня она видела иначе, и врачу отказывали в законном счёте. Теперь у
// врача тариф строк дня спрашивается у сервера теми же входами прямо перед
// записью. Здесь история меняется между сметой и записью — ровно то, что
// делают строки первого дня той же записи для второго.
// ═══════════════════════════════════════════════════════════════════════════
test('REFBILL_REVIEW_V1: у врача тариф строки — свежий расчёт сервера на визит дня; устаревшая смета счёт не ломает', async () => {
  await asRole('doctor', 7, async () => {
    await openWizardReadyWith((db) => {
      db.prepare('UPDATE services SET price_secondary = 60000, secondary_days_from = 1, secondary_days_to = 10 WHERE id = 21').run();
    });
    // Смета уже спросила: пациент первичный. Теперь у него появляется приём
    // этой услуги 3 дня назад — визит, на который записывает мастер (сегодня
    // или в ближайшие дни), для сервера второй.
    const past = DB.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', date('now','localtime','-3 days') || ' 10:00:00', 'utc') t").get().t;
    const pv = DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status, created_by) VALUES (3, 7, ?, 'arrived', 1)").run(past).lastInsertRowid;
    markBilled(DB, Number(DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, created_by) VALUES (?, 21, 7, 1, 100000, 100000, 'completed', 1)").run(pv).lastInsertRowid));
    await pressUntilCreate();
    const inv = DB.prepare('SELECT * FROM invoices WHERE visit_id <> ?').all(pv);   // VISIT_TIER_ATTENDED_V1 — счёт прошлого приёма (стенд) не в счёт
    assert.equal(inv.length, 1, 'врачу отказано в счёте: ' + JSON.stringify(TOASTS));
    assert.equal(inv[0].total_amount, 60000, 'счёт — по тарифу «второй визит», как считает сервер');
    const line = DB.prepare('SELECT price_tier FROM visit_services WHERE visit_id <> ? AND service_id = 21').get(pv);
    assert.equal(line.price_tier, 'secondary', 'строка записана с устаревшим тарифом сметы');
    assert.ok(!TOASTS.some((t) => /не выставлен/.test(t)), JSON.stringify(TOASTS));
  });
});

test('REFBILL_REVIEW_V1: регистратура — прежний порядок, без второго расчёта тарифа', async () => {
  await asRole('registrar', 1, async () => {
    await openWizardReady();
    const before = RPC.filter((c) => c.name === 'service_price_quote').length;
    await pressUntilCreate();
    const after = RPC.filter((c) => c.name === 'service_price_quote');
    assert.ok(!after.slice(before).some((c) => c.body && c.body.visit_id != null), 'у регистратуры появился расчёт на визит дня: ' + JSON.stringify(after));
    assert.equal(DB.prepare('SELECT COUNT(*) c FROM invoices').get().c, 1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// OWN_PRICE_REPEAT_V1 (2026-09-30) — владелец: «Own price for repeat too».
// Пациент был на приёме 3 дня назад: для сервера новая запись — второй визит
// (60 000 каталога). У врача своя цена 150 000 — смета мастера пишет её в
// строку, счёт выставляет её же; ярус «второй» записан, как прежде. Врачу без
// своей цены — 60 000, как прежде.
// ═══════════════════════════════════════════════════════════════════════════
function repeatHistory(db, rates) {
  // OWN_PRICE_TIER_RATIO_V1 — пример владельца: 200 000 первый, 60 000 второй, повторный бесплатно.
  db.prepare('UPDATE services SET price = 200000, price_secondary = 60000, secondary_days_from = 1, secondary_days_to = 30, price_repeat = 0 WHERE id = 21').run();
  db.prepare('UPDATE users SET service_rates = ? WHERE id = 7').run(JSON.stringify(rates));
  const past = db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', date('now','localtime','-3 days') || ' 10:00:00', 'utc') t").get().t;
  const pv = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status, created_by) VALUES (3, 7, ?, 'arrived', 1)").run(past).lastInsertRowid;
  // VISIT_TIER_ATTENDED_V1 — прошлый приём выставлен (иначе он не прошлый визит).
  markBilled(db, Number(db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, created_by, price_tier) VALUES (?, 21, 7, 1, 200000, 200000, 'completed', 1, 'primary')").run(pv).lastInsertRowid));
  return pv;
}
// OWN_PRICE_TIER_RATIO_V1 — чип яруса строки сметы и цена первого визита в его подсказке.
const tierChipOf = (ov) => walk(ov).find((n) => String(n.className || '').split(/\s+/).includes('wzc-tier'));
const firstPriceIn = (chip) => {
  const m = /Цена первого визита: (.+)$/.exec(String((chip && chip.attrs && chip.attrs.title) || ''));
  return m ? Number(m[1].replace(/\D/g, '')) : null;
};
// Что мастер САМ пишет в строку (до того, как счёт перепишет её цену своей):
// тело вставки visit_services, перехваченное на пути к стенду. И JSON-колонки
// users (service_rates) — разобранными, как их отдаёт настоящий маршрут
// (routes/db.js parseJsonColumns): стенд отдаёт строку как есть.
async function withLineInserts(fn) {
  const was = globalThis.fetch;
  const rows = [];
  globalThis.fetch = async (url, opts) => {
    let b = null;
    if (String(url) === '/api/db') {
      b = JSON.parse((opts && opts.body) || '{}');
      if (b.table === 'visit_services' && b.op === 'insert') rows.push(Array.isArray(b.values) ? b.values[0] : b.values);
    }
    const res = await was(url, opts);
    if (!b || b.table !== 'users' || (b.op && b.op !== 'select') || !res.ok) return res;
    const json = await res.json();
    const list = Array.isArray(json.data) ? json.data : (json.data ? [json.data] : []);
    for (const r of list) if (r && typeof r.service_rates === 'string') { try { r.service_rates = JSON.parse(r.service_rates); } catch { /* как есть */ } }
    return { ok: true, status: res.status, json: async () => json };
  };
  try { await fn(); } finally { globalThis.fetch = was; }
  return rows;
}

// OWN_PRICE_TIER_RATIO_V1 (владелец, 30.09; заменяет 3.14.0) — своя цена 300 000
// получает скидку второго визита, как каталог: 90 000. Чип «Второй визит» есть и у
// врача со своей ценой, в подсказке — его цена первого визита.
test('OWN_PRICE_TIER_RATIO_V1: мастер — второй визит у врача со своей ценой 300 000: смета, строка и счёт — 90 000, ярус «второй», чип с его ценой первого визита', async () => {
  let pv = null;
  let chip = null;
  const rows = await withLineInserts(async () => {
    const w = await openWizardReadyWith((db) => { pv = repeatHistory(db, [{ service_id: 21, pct: 10, price: 300000 }]); });
    chip = tierChipOf(w.overlay());
    await pressUntilCreate();
  });
  assert.ok(chip, 'у врача со своей ценой нет чипа яруса');
  assert.equal(firstPriceIn(chip), 300000, 'в подсказке чипа — не его цена первого визита');
  const sent = rows.find((r) => Number(r.service_id) === 21);
  assert.ok(sent, 'мастер не записал строку: ' + JSON.stringify(TOASTS));
  assert.equal(sent.price_tier, 'secondary', 'ярус второго визита не записан');
  assert.equal(sent.unit_price, 90000, 'смета мастера: не 30 % своей цены');
  const inv = DB.prepare('SELECT total_amount FROM invoices WHERE visit_id <> ?').all(pv);   // VISIT_TIER_ATTENDED_V1 — без счёта прошлого приёма (стенд)
  assert.equal(inv.length, 1, 'счёт не выставлен: ' + JSON.stringify(TOASTS));
  assert.equal(inv[0].total_amount, sent.unit_price, 'смета ≠ счёт');
  const line = DB.prepare('SELECT price_tier FROM visit_services WHERE visit_id <> ? AND service_id = 21').get(pv);
  assert.equal(line.price_tier, 'secondary');
});

test('OWN_PRICE_TIER_RATIO_V1: мастер — второй визит у врача без своей цены: цена яруса, как прежде; чип с ценой каталога', async () => {
  let pv = null;
  let chip = null;
  const rows = await withLineInserts(async () => {
    const w = await openWizardReadyWith((db) => { pv = repeatHistory(db, [{ service_id: 21, pct: 10 }]); });
    chip = tierChipOf(w.overlay());
    await pressUntilCreate();
  });
  assert.ok(pv);
  assert.ok(chip, 'нет чипа яруса');
  assert.equal(firstPriceIn(chip), 200000);
  const sent = rows.find((r) => Number(r.service_id) === 21);
  assert.ok(sent, 'мастер не записал строку: ' + JSON.stringify(TOASTS));
  assert.deepEqual([sent.unit_price, sent.price_tier], [60000, 'secondary']);
  assert.equal(DB.prepare('SELECT total_amount FROM invoices WHERE visit_id <> ?').get(pv).total_amount, 60000);   // VISIT_TIER_ATTENDED_V1 — без счёта прошлого приёма (стенд)
});

// ═══════════════════════════════════════════════════════════════════════════
// CRM_LINK_ALL_V1 (R3; решение владельца D2) — МАСТЕР НА СЕГОДНЯ «СЕЙЧАС» — ПРИХОД
// К СТОЙКЕ. День без слота (услуга без врача «на дату», живая очередь) на сегодня
// — ensure_visit уходит с desk: true, как у быстрой регистрации; запись на другой
// день — без desk. Правило — views/wizard-desk.js (isDeskNow), сервер проверяет сам.
// ═══════════════════════════════════════════════════════════════════════════
test('CRM_LINK_ALL_V1 R3: мастер — анализ без врача на сегодня: ensure_visit с desk: true и без book', async () => {
  seed({});
  DB.prepare("INSERT INTO services (id, name, price, type, is_lab, requires_doctor) VALUES (22,'Анализ крови',40000,'lab',1,0)").run();
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, { presetServiceIds: [22] });
  await flush(20);
  await pressUntilCreate();
  const ev = RPC.find((c) => c.name === 'ensure_visit');
  assert.ok(ev, 'мастер не дошёл до ensure_visit: ' + JSON.stringify(TOASTS));
  assert.equal(ev.body.desk, true, 'регистрация «сейчас» не сказала серверу, что пациент у стойки');
  assert.ok(!ev.body.book, 'анализ без врача ушёл записью на время');
});

test('CRM_LINK_ALL_V1 R3: мастер — приём со слотом: desk уходит ровно тогда, когда слот сегодня и не позже чем через 30 минут', async () => {
  const { isDeskNow } = await import('../views/wizard-desk.js');
  await openWizardReady();
  await pressUntilCreate();
  const ev = RPC.find((c) => c.name === 'ensure_visit');
  assert.ok(ev && ev.body.book, 'мастер не дошёл до записи с book: ' + JSON.stringify(TOASTS));
  const start = Date.parse(ev.body.book.start);
  const ymd = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const want = isDeskNow({ dayIso: ymd(start), todayIso: ymd(Date.now()), headStartMs: start, nowMs: Date.now() });
  assert.equal(ev.body.desk === true, want, 'desk: ' + ev.body.desk + ', слот ' + ev.body.book.start);
  if (!want) assert.ok(!('desk' in ev.body), 'запись позже сегодня или на другой день ушла как приход к стойке');
});

// ═══════════════════════════════════════════════════════════════════════════
// CRM_LINK_ALL_V1 (R7a; дефект G7) — МАСТЕР: СТРОКИ «ИЗ ЗАПИСИ». У пациента
// запись на сегодня — её строка встаёт в смету сама, с подписью; мастер не
// вставляет её второй раз и слот записи заново не занимает (book: не уходит).
// ═══════════════════════════════════════════════════════════════════════════
test('CRM_LINK_ALL_V1 R7a: мастер — строка записи на сегодня «из записи»: второй строки нет, слот записи не перезаписывается', async () => {
  const { isDeskNow } = await import('../views/wizard-desk.js');
  seed({});
  DB.prepare('UPDATE services SET requires_doctor = 1 WHERE id = 21').run();
  const slot = new Date(); slot.setHours(23, 0, 0, 0);
  const vid = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status, created_by) VALUES (3, 7, ?, 30, 'scheduled', 1)").run(slot.toISOString()).lastInsertRowid);
  const vs = Number(DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by) VALUES (?, 21, 7, 1, 100000, 100000, 'added', 'primary', 1)").run(vid).lastInsertRowid);
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, {});
  await flush(30);
  const ov = document.body.children.find(isWizard);
  assert.ok(ov && walk(ov).some((n) => n.attrs && n.attrs['data-booked-line'] === String(vs)), 'строка записи не встала в смету «из записи»: ' + JSON.stringify(TOASTS));
  await pressUntilCreate();
  const ev = RPC.find((c) => c.name === 'ensure_visit');
  assert.ok(ev, 'мастер не дошёл до ensure_visit: ' + JSON.stringify(TOASTS));
  assert.ok(!ev.body.book, 'мастер заново занимает слот записи');
  const today = isoOf(new Date());
  assert.equal(ev.body.desk === true, isDeskNow({ dayIso: today, todayIso: today, headStartMs: slot.getTime(), nowMs: Date.now() }), 'desk не по правилу «сейчас» для слота записи');
  assert.deepEqual(DB.prepare('SELECT id FROM visit_services WHERE visit_id = ? ORDER BY id').all(vid).map((r) => r.id), [vs], 'строка записи вставлена второй раз');
  assert.equal(DB.prepare('SELECT COUNT(*) n FROM visits WHERE patient_id = 3').get().n, 1, 'второй визит на день');
});

// CRM_LINK_ALL_V1 (редакция 2, R7a + R7b) — МАСТЕР: УСЛУГА УЖЕ В СМЕТЕ (направление врача,
// подстановка), А ЕЁ ЗАПИСЬ НА СЕГОДНЯ В ВИЗИТЕ — строка сметы становится строкой «из записи»
// (второй строки нет, вставки нет); шаблон с записанной услугой не прибавляет ей количество.
test('CRM_LINK_ALL_V1 ред. 2: мастер — услуга уже в смете, её запись на сегодня — одна строка «из записи», вставки нет', async () => {
  seed({});
  DB.prepare('UPDATE services SET requires_doctor = 1 WHERE id = 21').run();
  const slot = new Date(); slot.setHours(23, 0, 0, 0);
  const vid = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status, created_by) VALUES (3, 7, ?, 30, 'scheduled', 1)").run(slot.toISOString()).lastInsertRowid);
  const vs = Number(DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by) VALUES (?, 21, 7, 1, 100000, 100000, 'added', 'primary', 1)").run(vid).lastInsertRowid);
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, { presetServiceIds: [21] });
  await flush(30);
  const ov = document.body.children.find(isWizard);
  assert.ok(ov && walk(ov).some((n) => n.attrs && n.attrs['data-booked-line'] === String(vs)), 'строка сметы не стала строкой записи: ' + JSON.stringify(TOASTS));
  await pressUntilCreate();
  assert.deepEqual(DB.prepare('SELECT id FROM visit_services WHERE visit_id = ? ORDER BY id').all(vid).map((r) => r.id), [vs], 'вторая строка той же услуги вставлена');
});

test('CRM_LINK_ALL_V1 ред. 2: мастер — шаблон с записанной на сегодня процедурой не прибавляет строке записи количество', async () => {
  seed({});
  DB.prepare("INSERT INTO services (id, name, price, type, requires_doctor) VALUES (23,'Инъекция внутримышечная',20000,'procedure',0)").run();
  DB.prepare("INSERT INTO service_templates (name, service_ids) VALUES ('Уколы', '[23]')").run();
  const slot = new Date(); slot.setHours(23, 0, 0, 0);
  const vid = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status, created_by) VALUES (3, NULL, ?, 30, 'scheduled', 1)").run(slot.toISOString()).lastInsertRowid);
  DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by) VALUES (?, 23, NULL, 1, 20000, 20000, 'added', 'primary', 1)").run(vid);
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, {});
  await flush(30);
  const ov = document.body.children.find(isWizard);
  const tplBtn = walk(ov).find((n) => n.tagName === 'BUTTON' && textOf(n).includes('Выбрать шаблон'));
  assert.ok(tplBtn, 'нет кнопки «Выбрать шаблон»');
  tplBtn.click();
  await flush(30);
  const pick = walk(document.body).find((n) => n.tagName === 'BUTTON' && textOf(n).includes('Уколы'));
  assert.ok(pick, 'шаблон не показан');
  pick.click();
  await flush(20);
  assert.ok(TOASTS.some((m) => m.includes('уже из записи')), 'количество строки записи прибавлено молча: ' + JSON.stringify(TOASTS));
});

// CRM_LINK_ALL_V1 (редакция 2, R7a) — строка записи, уже стоящая в счёте (предоплата), в смету не
// подставляется — ни из записи, ни из карточки CRM (её строка держит тот же визит): иначе мастер
// вставил бы и выставил ту же услугу второй раз.
test('CRM_LINK_ALL_V1 ред. 2: мастер — строка записи уже в счёте не подставляется в смету и из карточки CRM: второй строки нет', async () => {
  seed({});
  DB.prepare('UPDATE services SET requires_doctor = 1 WHERE id = 21').run();
  DB.prepare("INSERT INTO services (id, name, price, type, is_lab, requires_doctor) VALUES (22,'Анализ крови',40000,'lab',1,0)").run();
  const slot = new Date(); slot.setHours(23, 0, 0, 0);
  const today = isoOf(new Date());
  const vid = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status, created_by) VALUES (3, 7, ?, 30, 'scheduled', 1)").run(slot.toISOString()).lastInsertRowid);
  const ins = DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by) VALUES (?, ?, ?, 1, ?, ?, 'added', 'primary', 1)");
  const vs21 = Number(ins.run(vid, 21, 7, 100000, 100000).lastInsertRowid);
  const vs22 = Number(ins.run(vid, 22, null, 40000, 40000).lastInsertRowid);
  await getRpc('create_invoice_for_visit')(DB, { visit_id: vid, visit_service_ids: [vs22], discount_amount: 0, payer_id: null }, USER);
  const rid = Number(DB.prepare("INSERT INTO crm_requests (full_name, phone, status, patient_id) VALUES ('Иванов Иван', '+998 90 000 00 03', 'in_process', 3)").run().lastInsertRowid);
  const line = DB.prepare("INSERT INTO crm_request_services (request_id, service_id, scheduled_date, status, doctor_id, visit_id, visit_service_id) VALUES (?, ?, ?, 'pending', ?, ?, ?)");
  line.run(rid, 21, today, 7, vid, vs21);
  line.run(rid, 22, today, null, vid, vs22);
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, {});
  await flush(30);
  const ov = document.body.children.find(isWizard);
  assert.ok(ov && walk(ov).some((n) => n.attrs && n.attrs['data-booked-line'] === String(vs21)), 'строка записи не встала в смету');
  assert.ok(!TOASTS.some((m) => /заявки колл-центра.*Анализ крови/.test(m)), 'оплаченный анализ подставлен из карточки CRM: ' + JSON.stringify(TOASTS));
  await pressUntilCreate();
  assert.deepEqual(DB.prepare("SELECT id FROM visit_services WHERE visit_id = ? AND status <> 'cancelled' ORDER BY id").all(vid).map((r) => r.id), [vs21, vs22], 'анализ, уже стоящий в счёте, вставлен второй раз');
});

// ═══════════════════════════════════════════════════════════════════════════
// CRM_LINK_ALL_V1 (повторное ревью денег, S2 / S2c) — СТРОКА «ИЗ ЗАПИСИ» В МАСТЕРЕ: ДЕНЬ, ВРЕМЯ И
// ВРАЧ — КАК В КАЛЕНДАРЕ. Строку записи мастер не вставляет второй раз (её номер идёт в счёт), поэтому
// сменить у неё день или врача здесь нельзя: перенос дня оставлял строку в визите записи и вставлял
// вторую в другой день (два анализа), смена врача выставляла счёт и талон на строку прежнего врача.
// Перенос и смена врача — в календаре (подсказка); строка показывает своё время и врача.
// ═══════════════════════════════════════════════════════════════════════════
const lineRowsOf = (svc) => DB.prepare(`SELECT vs.id, vs.visit_id, vs.doctor_id FROM visit_services vs JOIN visits v ON v.id = vs.visit_id
                                        WHERE v.patient_id = 3 AND vs.service_id = ? AND vs.status <> 'cancelled' ORDER BY vs.id`).all(svc);

test('CRM_LINK_ALL_V1 (ревью денег S2): мастер — у анализа «из записи» день не меняется (подсказка «Перенос записи — в календаре»); один анализ, вставки нет', async () => {
  seed({});
  DB.prepare("INSERT INTO services (id, name, price, type, is_lab, requires_doctor) VALUES (22,'Анализ крови',40000,'lab',1,0)").run();
  const slot = new Date(); slot.setHours(23, 0, 0, 0);
  const vid = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status, created_by) VALUES (3, NULL, ?, 30, 'scheduled', 1)").run(slot.toISOString()).lastInsertRowid);
  const vs = Number(DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by) VALUES (?, 22, NULL, 1, 40000, 40000, 'added', 'primary', 1)").run(vid).lastInsertRowid);
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, {});
  await flush(30);
  const ov = document.body.children.find(isWizard);
  assert.ok(ov && walk(ov).some((n) => n.attrs && n.attrs['data-booked-line'] === String(vs)), 'строки записи нет в смете: ' + JSON.stringify(TOASTS));
  const dateInp = walk(ov).find((n) => n.tagName === 'INPUT' && n.attrs && n.attrs.type === 'date' && !('disabled' in n.attrs));
  assert.ok(!dateInp, 'у строки записи можно сменить день');
  assert.ok(textOf(ov).includes('Перенос записи — в календаре'), 'нет подсказки, где переносят запись');
  await pressUntilCreate();
  assert.deepEqual(lineRowsOf(22).map((r) => r.id), [vs], 'анализ вставлен второй раз');
});

for (const mode of ['live_queue', 'timed']) {
  test(`CRM_LINK_ALL_V1 (ревью денег S2c, ${mode}): мастер — у консультации «из записи» врач не меняется; счёт — на строку записанного врача, его же видит экран`, async () => {
    seed({ from: '00:00', to: '23:59' });
    DB.prepare('UPDATE services SET requires_doctor = 1 WHERE id = 21').run();
    const wh = DB.prepare('SELECT working_hours FROM users WHERE id = 7').get().working_hours;
    DB.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, specialty, working_hours, scheduling_mode) VALUES (8,'doc8','x','Сидоров Сидор','doctor',1,'терапевт',?,?)")
      .run(wh, mode === 'live_queue' ? 'live_queue' : 'slots');
    const slot = new Date(); slot.setHours(23, 30, 0, 0);
    const vid = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status, created_by) VALUES (3, 7, ?, 30, 'scheduled', 1)").run(slot.toISOString()).lastInsertRowid);
    const vs = Number(DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by, scheduled_at) VALUES (?, 21, 7, 1, 100000, 100000, 'added', 'primary', 1, ?)").run(vid, slot.toISOString()).lastInsertRowid);
    document.body.children.length = 0;
    TOASTS.length = 0; RPC.length = 0;
    const { openVisitWizard } = await import('../views/visit-wizard.js');
    await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, {});
    await flush(30);
    const ov = document.body.children.find(isWizard);
    assert.ok(ov && walk(ov).some((n) => n.attrs && n.attrs['data-booked-line'] === String(vs)), 'строки записи нет в смете: ' + JSON.stringify(TOASTS));
    const docInp = walk(ov).find((n) => n.tagName === 'INPUT' && n.getAttribute('placeholder') === 'Врач — поиск…');
    assert.ok(!docInp, 'у строки записи можно сменить врача');
    assert.ok(textOf(ov).includes('Петров Пётр'), 'строка записи не называет своего врача');
    await pressUntilCreate();
    const invoiced = RPC.filter((c) => c.name === 'create_invoice_for_visit').flatMap((c) => c.body.visit_service_ids || []);
    assert.deepEqual(invoiced, [vs], 'счёт не на строку записи');
    assert.deepEqual(lineRowsOf(21).map((r) => [r.id, r.doctor_id]), [[vs, 7]], 'консультация вставлена второй раз или врач строки сменился');
  });
}

test('CRM_LINK_ALL_V1 (ревью денег S2, защита): строка «из записи» и визит дня — не визит записи: мастер отказывает словами, ничего не вставляя', async () => {
  seed({});
  DB.prepare("INSERT INTO services (id, name, price, type, is_lab, requires_doctor) VALUES (22,'Анализ крови',40000,'lab',1,0)").run();
  const slot = new Date(); slot.setHours(23, 0, 0, 0);
  const vid = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status, created_by) VALUES (3, NULL, ?, 30, 'scheduled', 1)").run(slot.toISOString()).lastInsertRowid);
  DB.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, price_tier, created_by) VALUES (?, 22, NULL, 1, 40000, 40000, 'added', 'primary', 1)").run(vid);
  const other = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status, created_by) VALUES (3, NULL, ?, 30, 'scheduled', 1)").run(slot.toISOString()).lastInsertRowid);
  document.body.children.length = 0;
  TOASTS.length = 0; RPC.length = 0;
  const { openVisitWizard } = await import('../views/visit-wizard.js');
  await openVisitWizard(() => {}, { id: 3, full_name: 'Иванов Иван' }, {});
  await flush(30);
  ENSURE_OVERRIDE = { visit: DB.prepare('SELECT * FROM visits WHERE id = ?').get(other), created: false };
  try { await pressUntilCreate(); } finally { ENSURE_OVERRIDE = null; }
  assert.deepEqual(lineRowsOf(22).map((r) => r.visit_id), [vid], 'строка записи вставлена в другой визит');
  assert.ok(TOASTS.some((m) => m.includes('другой визит')), 'нет отказа словами: ' + JSON.stringify(TOASTS));
});

// REPEAT_VISIT_V1 (поправка 2) — ПУСТАЯ ЗАПИСЬ К ДРУГОМУ ВРАЧУ. Сервер её больше не
// переносит и отказывает своим кодом (day_visit_other_doctor): окно спрашивает
// «Добавить в этот визит» ЭТИМИ словами — «уже есть запись к … в …», — а не
// «по нему уже идёт работа» (работы нет). Отказ — ничего не записано; согласие —
// визит дня, как у day_visit_busy.
test('REPEAT_VISIT_V1 (поправка 2): пустая запись к другому врачу — «уже есть запись к … в …», без «идёт работа»', async () => {
  const { day } = seed();
  DB.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, working_hours) VALUES (8,'doc2','x','Каримова Нигора','doctor',1,'')").run();
  const vid = Number(DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status) VALUES (3, 8, ?, 30, 'scheduled')").run(at(day, 11, 0)).lastInsertRowid);
  const before = countVisits();
  const args = { patient_id: 3, doctor_id: 7, service_id: 21, start: at(day, 14, 0), status: 'scheduled' };
  let asked = null;
  await assert.rejects(
    () => calendarBookOrAsk(args, { askAddToDayVisit: async (text) => { asked = text; return false; } }),
    (e) => e.message === asked);
  assert.equal(asked, 'У пациента в этот день уже есть запись к Каримова Нигора в 11:00. Перенесите её или выберите другой день.');
  assert.equal(countVisits(), before, 'отказ что-то записал');
  const row = DB.prepare('SELECT doctor_id, visit_date FROM visits WHERE id = ?').get(vid);
  assert.deepEqual([row.doctor_id, Date.parse(row.visit_date)], [8, Date.parse(at(day, 11, 0))], 'чужая запись сдвинута');
  const out = await calendarBookOrAsk(args, { askAddToDayVisit: async () => true });
  assert.deepEqual([out.added_to_day_visit, out.visit.id], [true, vid], '«Добавить в этот визит» не дало визит дня');
});

// ═══════════════════════════════════════════════════════════════════════════
// SLOT_PACK_V1 (3.23.0) — ЗАПИСИ ВСТАЮТ ВПЛОТНУЮ (снимок владельца: после записи
// 10:10–10:40 мастер предлагал 11:00 — минута её конца не предлагалась никогда)
// ═══════════════════════════════════════════════════════════════════════════
test('SLOT_PACK_V1: клиент слотов спрашивает БЕЗ шага — после записи 10:10–10:40 предлагается 10:40', async () => {
  const { day, dayIso } = seed({ shape: 'card', from: '09:00', to: '18:00' });
  DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status) VALUES (4,7,?,30,'scheduled')").run(at(day, 9, 0));
  DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status) VALUES (4,7,?,30,'scheduled')").run(at(day, 10, 10));
  RPC.length = 0;
  const data = await loadSlotDay(7, dayIso, 30, { patientId: 3 });
  const asked = RPC.filter((c) => c.name === 'calendar_slots');
  assert.ok(asked.length, 'слоты не спрошены');
  assert.ok(asked.every((c) => c.body.step_minutes === undefined), 'экран снова шлёт свой шаг: ' + JSON.stringify(asked.map((c) => c.body)));
  assert.deepEqual(freeStartMinutes(data).slice(0, 4), [570, 640, 670, 700], '09:30, 10:40, 11:10, 11:40');
  const short = await loadSlotDay(7, dayIso, 15, { patientId: 3 });
  assert.deepEqual(freeStartMinutes(short).slice(0, 4), [570, 585, 640, 655], '09:30, 09:45, 10:40, 10:55');
});

test('SLOT_PACK_EXTRA_BUSY_V1: несохранённая строка сметы — занятость; следующая услуга встаёт сразу за ней, как посчитал бы сервер', async () => {
  const { day, dayIso } = seed({ shape: 'card', from: '09:00', to: '18:00' });
  DB.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status) VALUES (4,7,?,30,'scheduled')").run(at(day, 10, 10));
  const data = await loadSlotDay(7, dayIso, 30);
  const extra = [{ from: 9 * 60, to: 9 * 60 + 20 }];   // строка сметы 09:00–09:20 (ещё не в базе)
  const mine = freeStartMinutes(data, 30, extra);
  const server = calendarSlots(DB, { doctor_id: 7, date: dayIso, duration_minutes: 30, extra_busy: [{ from: '09:00', to: '09:20' }] }, USER)
    .slots.map((s) => hhmmToMin(s.start));
  assert.deepEqual(mine, server, 'экран и сервер упаковали несохранённую строку по-разному');
  assert.deepEqual(mine.slice(0, 3), [9 * 60 + 20, 10 * 60 + 40, 11 * 60 + 10], '09:20 — сразу за строкой сметы; 10:40 — за записью');
});
