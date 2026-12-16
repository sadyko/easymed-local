// TG_LAB_BATCH_V1 (владелец, 2026-12-16) — анализы в Telegram: подтверждены вместе —
// один документ; подтверждены порознь — каждый своим; готов весь заказ — один
// общий документ. Данные — выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { buildDocument, listDocuments } from './documents.js';
import { pendingDocuments, runPushScan } from './push.js';
import { handleUpdate } from './flow.js';
import { buildSheetHtml } from '../../../public/js/shared/doc-render.js';
import { loadServerDocSettings, stripAutoPrint } from './render.js';

const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
// «Сейчас» теста — местный полдень: сутки заказа не рвутся у полуночи.
const NOON = (() => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime(); })();
const MIN = 60_000;
const T9 = NOON - 180 * MIN, T11 = NOON - 60 * MIN;
const CHAT = '777';

function seed({ lines = 3, day = NOON - 240 * MIN } = {}) {
  const db = openDb(':memory:');
  migrate(db);
  db.exec(`INSERT INTO users (id, username, password_hash, full_name, role) VALUES (901, 'lab-a', 'x', 'Лаборант Первый', 'lab'), (902, 'lab-b', 'x', 'Лаборант Второй', 'lab');
           INSERT INTO patients (id, full_name, phone, gender, date_of_birth) VALUES (7, 'Тестов Тест', '+998 90 000 00 00', 'male', '1990-01-01'), (8, 'Чужой Пациент', '+998 90 000 00 99', 'male', '1990-01-01');
           INSERT INTO visits (id, patient_id, visit_date, status) VALUES (20, 7, '${iso(day)}', 'scheduled'), (21, 8, '${iso(day)}', 'scheduled');
           INSERT INTO telegram_links (chat_id, phone) VALUES ('${CHAT}', '998900000000');
           UPDATE telegram_settings SET push_enabled = 1, doc_kinds = 'lab,conclusion,diag' WHERE id = 1;`);
  const names = ['Общий анализ крови', 'Биохимия', 'Глюкоза', 'Ферритин'];
  for (let i = 0; i < lines; i++) {
    db.prepare("INSERT INTO services (id, name, price, type, is_lab, active) VALUES (?, ?, 1000, 'lab', 1, 1)").run(60 + i, names[i]);
    db.prepare("INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (?, 20, ?, 'queued', ?)").run(100 + i, 60 + i, iso(day));
  }
  return db;
}
function confirm(db, ids, at, by = 901) {
  for (const id of ids) {
    if (!db.prepare('SELECT 1 FROM lab_results WHERE visit_service_id = ?').get(id)) {
      db.prepare("INSERT INTO lab_results (visit_service_id, parameter, value, flag) VALUES (?, ?, '5', 'normal')").run(id, 'Показатель ' + id);
    }
    db.prepare('UPDATE lab_results SET verified_at = ?, verified_by = ? WHERE visit_service_id = ?').run(iso(at), by, id);
    db.prepare("UPDATE visit_services SET status = 'completed', verified_at = ?, verified_by = ? WHERE id = ?").run(iso(at), by, id);
  }
}
const refs = (db, now = NOON) => pendingDocuments(db, ['lab'], { now }).map((d) => d.ref);

// Отправка без Chrome: вместо PDF — подставной рендер, вместо сети — ловушка.
function bot() {
  const sent = [];
  const deps = {
    renderPdf: async (_db, o) => Buffer.from(JSON.stringify(o.data.groups.map((g) => g.title))),
    fetchImpl: async (url, opts) => {
      const method = String(url).split('/').pop();
      if (method === 'sendDocument') {
        const f = opts.body.get('document');
        sent.push({ method, name: f.name, caption: opts.body.get('caption'), groups: JSON.parse(await f.text()) });
      } else sent.push({ method, params: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    },
  };
  const docs = () => sent.filter((s) => s.method === 'sendDocument');
  return { sent, deps, docs };
}

test('всё подтверждено разом — один документ со всеми анализами', async () => {
  const db = seed();
  confirm(db, [100, 101, 102], T9);
  assert.deepEqual(refs(db), ['labs:100,101,102']);
  const b = bot();
  const r = await runPushScan(db, 'tok', { ...b.deps, now: NOON });
  assert.equal(r.sent, 1);
  assert.equal(b.docs().length, 1, 'пациент получил не один документ');
  assert.equal(b.docs()[0].groups.length, 3);
  assert.match(b.docs()[0].caption, /Barcha tahlillar tayyor · Все анализы готовы/);
  assert.match(b.docs()[0].caption, /Общий анализ крови[\s\S]*Биохимия[\s\S]*Глюкоза/);
  assert.equal((await runPushScan(db, 'tok', { ...b.deps, now: NOON })).sent, 0, 'ушёл второй раз');
  db.close();
});

test('отметки одного нажатия разошлись на секунду-две — всё равно один документ', () => {
  const db = seed({ lines: 4 });
  confirm(db, [100], T9); confirm(db, [101], T9 + 1000); confirm(db, [102], T9 + 3000);
  assert.deepEqual(refs(db), ['labs:100,101,102'], 'четвёртый ещё в работе — подтверждённые вместе не разъезжаются');
  db.close();
});

test('подтверждают порознь — каждый своим документом, а с последним — один общий', async () => {
  const db = seed();
  const b = bot();
  confirm(db, [100], T9);
  await runPushScan(db, 'tok', { ...b.deps, now: T9 + 2 * MIN });
  confirm(db, [101], T9 + 30 * MIN);
  await runPushScan(db, 'tok', { ...b.deps, now: T9 + 32 * MIN });
  confirm(db, [102], T11, 902);
  await runPushScan(db, 'tok', { ...b.deps, now: NOON });
  assert.deepEqual(b.docs().map((d) => d.groups.length), [1, 1, 3]);
  assert.match(b.docs()[0].groups[0], /Общий анализ крови/);
  assert.match(b.docs()[1].groups[0], /Биохимия/);
  assert.doesNotMatch(b.docs()[0].caption, /Все анализы готовы/);
  assert.match(b.docs()[2].caption, /Все анализы готовы/);
  assert.equal((await runPushScan(db, 'tok', { ...b.deps, now: NOON })).sent, 0);
  db.close();
});

test('идёт подтверждение — бот ждёт минуту, чтобы не разослать половину', () => {
  const db = seed();
  confirm(db, [100], NOON - 20_000);
  assert.deepEqual(refs(db), [], 'ушло, пока лаборант ещё подтверждает');
  confirm(db, [101, 102], NOON - 5_000);
  assert.deepEqual(refs(db, NOON + 2 * MIN), ['labs:100,101,102']);
  // Часы другого здания спешат — документ из-за этого не зависает.
  confirm(db, [100, 101, 102], NOON + 10 * MIN);
  assert.deepEqual(refs(db, NOON), ['labs:100,101,102']);
  db.close();
});

test('после обновления: всё, что прежняя версия уже разослала по одному, общим не повторяется', async () => {
  const db = seed();
  confirm(db, [100, 101, 102], T9);
  for (const id of [100, 101, 102]) {
    db.prepare("INSERT INTO telegram_deliveries (chat_id, patient_id, doc_kind, doc_ref, trigger, status, attempts) VALUES (?, 7, 'lab', ?, 'push', 'sent', 1)").run(CHAT, 'lab:' + id);
  }
  const b = bot();
  const r = await runPushScan(db, 'tok', { ...b.deps, now: NOON });
  assert.deepEqual([r.sent, b.docs().length], [0, 0], 'обновление разослало пациентам старые анализы второй раз');
  db.close();
});

test('готовность заказа: не оплаченное, отменённое и возвращённое не ждут; анализ следующего дня — другой заказ', () => {
  const db = seed({ lines: 4 });
  confirm(db, [100, 101], T9);
  assert.deepEqual(refs(db), ['labs:100,101'], 'подтверждены вместе — один документ');
  const done = () => pendingDocuments(db, ['lab'], { now: NOON }).map((d) => d.complete);
  assert.deepEqual(done(), [false]);
  db.exec("UPDATE visit_services SET status = 'added' WHERE id = 102; UPDATE visit_services SET status = 'cancelled' WHERE id = 103;");
  assert.deepEqual(done(), [true]);
  // Стационар: в том же визите завтра назначен ещё анализ — сегодняшний заказ готов без него.
  db.prepare("UPDATE visit_services SET status = 'queued', created_at = ?, scheduled_at = ? WHERE id = 103").run(iso(NOON), iso(NOON + 24 * 60 * MIN));
  assert.deepEqual(done(), [true]);
  db.close();
});

test('УЗИ с полями измерений анализов не держит: заказ лаборатории готов без него', () => {
  const db = seed({ lines: 2 });
  confirm(db, [100, 101], T9);
  db.prepare("INSERT INTO services (id, name, price, type, is_lab, active) VALUES (80, 'УЗИ щитовидной железы', 1000, 'imaging', 0, 1), (81, 'Свой анализ в «Консультациях»', 1000, 'consultation', 0, 1)").run();
  db.prepare("INSERT INTO lab_panels (name, service_id, active) VALUES ('Измерения', 80, 1), ('Панель', 81, 1)").run();
  const add = db.prepare("INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (?, 20, ?, 'queued', ?)");
  add.run(300, 80, iso(NOON));
  assert.deepEqual(pendingDocuments(db, ['lab'], { now: NOON }).map((d) => d.complete), [true]);
  add.run(301, 81, iso(NOON));
  assert.deepEqual(pendingDocuments(db, ['lab'], { now: NOON }).map((d) => d.complete), [false], 'услугу с панелью, у которой группа не решает, делает лаборатория');
  db.close();
});

test('возврат денег за несданный анализ заказ не держит', () => {
  const db = seed();
  confirm(db, [100], T9); confirm(db, [101], T11);
  assert.deepEqual(refs(db), ['lab:100', 'lab:101']);
  db.exec("INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 102, 1)");
  assert.deepEqual(refs(db), ['labs:100,101']);
  db.close();
});

test('меню «Мои документы»: готовый заказ — одной строкой; кнопка укладывается в 64 байта и открывает общий документ', async () => {
  const db = seed({ lines: 4 });
  db.exec("UPDATE telegram_settings SET doc_kinds = 'lab' WHERE id = 1");
  confirm(db, [100, 101], T9);
  let list = listDocuments(db, 7, ['lab']);
  assert.deepEqual(list.map((d) => [d.ref, d.count]), [['labo:100', 2]]);
  confirm(db, [102], T11);
  assert.deepEqual(listDocuments(db, 7, ['lab']).map((d) => [d.ref, d.count]), [['lab:102', 1], ['labo:100', 2]]);
  confirm(db, [103], T11 + MIN);
  list = listDocuments(db, 7, ['lab']);
  assert.deepEqual(list.map((d) => [d.ref, d.count]), [['labo:100', 4]]);

  const b = bot();
  await handleUpdate(db, 'tok', { message: { chat: { id: CHAT }, from: { id: 1 }, text: '/documents' } }, b.deps);
  const kb = b.sent.find((s) => s.params && s.params.reply_markup && s.params.reply_markup.inline_keyboard).params.reply_markup.inline_keyboard;
  assert.equal(kb.length, 1);
  assert.match(kb[0][0].text, /Анализы \(4\)/);
  assert.ok(Buffer.byteLength(kb[0][0].callback_data) <= 64, kb[0][0].callback_data);
  await handleUpdate(db, 'tok', { callback_query: { id: 'q', message: { chat: { id: CHAT } }, from: { id: 1 }, data: kb[0][0].callback_data } }, b.deps);
  assert.equal(b.docs().length, 1);
  assert.equal(b.docs()[0].groups.length, 4);
  // Прежняя кнопка «один анализ» из старых сообщений по-прежнему отдаёт один анализ.
  await handleUpdate(db, 'tok', { callback_query: { id: 'q', message: { chat: { id: CHAT } }, from: { id: 1 }, data: 'g:7:lab:101' } }, b.deps);
  assert.deepEqual(b.docs()[1].groups.length, 1);
  db.close();
});

test('чужой анализ из подделанной кнопки не выдаётся — ни отдельно, ни в общем документе', () => {
  const db = seed();
  confirm(db, [100, 101, 102], T9);
  db.prepare("INSERT INTO visit_services (id, visit_id, service_id, status) VALUES (500, 21, 60, 'queued')").run();
  confirm(db, [500], T9);
  for (const ref of ['lab:500', 'labo:500', 'labs:100,500', 'labs:500', 'labs:', 'labs:x', 'labo:0']) {
    assert.equal(buildDocument(db, ref, 7), null, ref);
  }
  assert.ok(buildDocument(db, 'labs:100,101', 7));
  db.close();
});

test('анализ снова открыли на правку, пока бот собирал документ, — пациенту ничего не уходит, «не удалось» тоже', async () => {
  const db = seed();
  confirm(db, [100, 101, 102], T9);
  const b = bot();
  const { deliver, activeLink } = await import('./flow.js');
  db.exec('UPDATE lab_results SET verified_at = NULL WHERE visit_service_id = 101');
  const ok = await deliver(db, 'tok', CHAT, activeLink(db, CHAT), 7, 'labs:100,101,102', b.deps, 'push');
  assert.equal(ok, false);
  assert.deepEqual(b.sent, []);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM telegram_deliveries").get().c, 0);
  db.close();
});

test('общий бланк: у каждого анализа свой номер, в шапке чужого номера нет, подписи — всех подтвердивших', () => {
  const db = seed();
  confirm(db, [100, 101], T9, 901); confirm(db, [102], T11, 902);
  const doc = buildDocument(db, 'labs:100,101,102', 7);
  assert.equal(doc.data.requestNo, '');
  assert.equal(doc.data.labChief, 'Лаборант Первый, Лаборант Второй');
  assert.equal(doc.data.labChiefRole, 'Врач-лаборант');
  assert.deepEqual(doc.data.groups.map((g) => g.title), ['Общий анализ крови · № LAB-000100', 'Биохимия · № LAB-000101', 'Глюкоза · № LAB-000102']);
  const html = stripAutoPrint(buildSheetHtml({ type: doc.type, s: loadServerDocSettings(db), data: doc.data, title: doc.title, idLine: doc.idLine }));
  for (const t of ['LAB-000100', 'LAB-000101', 'LAB-000102', 'Показатель 102', 'Врач-лаборант']) assert.ok(html.includes(t), t);
  // Один анализ — документ прежний: свой номер в шапке и в имени.
  const one = buildDocument(db, 'lab:100', 7);
  assert.deepEqual([one.title, one.idLine, one.data.requestNo], ['Общий анализ крови', 'LAB-000100', 'LAB-000100']);
  db.close();
});
