// LAB_RERUN_V1 (решение владельца 2026-12-25) — ПОСЧИТАННУЮ ПРОБИРКУ ПРИБОР СНОВА НЕ ГОНИТ, ЕСЛИ
// ЛАБОРАТОРИЯ НЕ ПОПРОСИЛА. docs/specs/2026-12-25-lab-rerun-design.md.
//
// Владелец: «когда прибор второй раз спрашивает заказ, он должен спросить, что делать, — чтобы не
// тратить реагенты». Прежде вопрос о пробирке, у которой значения есть у всех тестов, получал ВСЕ
// тесты снова («повторный прогон — решение человека»), а строка номера / своя этикетка — все свои
// тесты всегда. Теперь отдаются только тесты без значения и тесты строк, отмеченных «Повторить
// анализ»; ждать нечего — «заказов нет» (причина 'done'), везде, где Easy-Med говорит прибору, что
// делать: вопрос о пробирке (ONE), список дня (DAY / NEW), LIS Proxy. Результат прибора по
// отмеченной строке заменяет прежние значения без «повтора» (N1), в журнале — что на что; отметка
// снимается, когда пришли значения, а не когда ушёл заказ.
//
// Данные выдуманные: «Пробный Пётр», «Тестова Анна», номера 90000101, 00000103.
process.env.TZ = 'Asia/Tashkent';
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { ingestMessage, worklistLines, RERUN_DONE_TEXT } = await import('./ingest.js');
const { answerOrderQuery } = await import('./orders.js');
const { dayList } = await import('./orders-day.js');
const { handleProxyRequest, journalProxyRequest } = await import('./lisproxy.js');
const { lisMessageAttach } = await import('../services/rpc/lis.js');
const { labRerunRequest, labRerunCancel } = await import('../services/rpc/lab-rerun.js');
const { openDb } = await import('../db/connection.js');
const { freshDb, bindPanel, lastRow, blank, addProxyDevice } = await import('../test-helpers/lisproxy-clinic.js');
const { buildOru } = await import('./lisproxy-form.js');
const { STRINGS } = await import('../../public/js/admin/i18n-strings.js');

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
const LAB = { id: 2, role: 'lab' };
const seg = (...s) => s.join('\r');
let n = 0;
const BC780 = (sample, obx) => seg(
  `MSH|^~\\&|BC-780|Mindray|||20261225090000||ORU^R01|${++n}|P|2.3.1||||||UNICODE`,
  'PID|1||^^^^MR', 'PV1|1',
  `OBR|1||${sample}|00001^Automated Count^99MRC|||20261225090000`,
  ...obx.map(([c, v], i) => `OBX|${i + 1}|NM|${c}||${v}|10*9/L|4.0-10.0|N|||F`));
const BS200 = (sample, code, value) => [
  `MSH|^~\\&|Mindray|BS-200|||20261225090000||ORU^R01|${++n}|P|2.3.1||||0||ASCII|||`,
  'PID|1|900001|||X||19800101000000|M|||||||||||||||||||||||',
  `OBR|1|${sample}|7|Mindray^BS-200|N||20261225090000||||||||serum|||||||||||||||||||||||||||||||||`,
  `OBX|1|NM|${code}|${code}|${value}|mmol/L|-|N|||F|||20261225090000|||`].join('\r');
const bc = (db, sample, obx) => ingestMessage(db, BC780(sample, obx), '10.0.0.50', 3);
const bs = (db, sample, code, value) => ingestMessage(db, BS200(sample, code, value), '10.0.0.40', 1);
const WBC = (v) => ['6690-2^WBC^LN', v];
const HGB = (v) => ['718-7^HGB^LN', v];
const RET = (v) => ['RET^RET', v];
const mark = (db, id) => db.prepare('SELECT lab_rerun_at FROM visit_services WHERE id = ?').get(id).lab_rerun_at;
// Отметка «раньше» — чтобы «после отметки» не зависело от секунды, в которую идёт проверка.
const backdate = (db, id) => db.prepare("UPDATE visit_services SET lab_rerun_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 seconds') WHERE id = ?").run(id);
const valuesBefore = (db) => db.prepare("UPDATE lab_results SET entered_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-120 seconds'), created_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-120 seconds')").run();
const ask = (db, number, app = 'BC-780', peer = '10.0.0.50') => {
  const r = answerOrderQuery(db, `MSH|^~\\&|${app}|LabPC|EasyMed||20261225091500||ZQO^Z01|Q1|P|2.3.1\rZQO|1|ONE|${number}\r`, { peer });
  const segs = r.reply.split('\r').filter(Boolean);
  return { reason: segs.find((s) => s.startsWith('ZRS|')).split('|')[4] || '', codes: segs.filter((s) => s.startsWith('ZTS|')).map((s) => s.split('|')[3]) };
};
const device = (db, id) => db.prepare('SELECT * FROM lab_devices WHERE id = ?').get(id);
const listOf = (db, id, o) => dayList(db, device(db, id), o).samples.map((s) => [s.number, s.codes]);
const proxyAsk = (db, barcode) => {
  const id = journalProxyRequest(db, { peer: '127.0.0.1', body: 'x', method: 'apiOrderGet' });
  const out = handleProxyRequest(db, { id, peer: '127.0.0.1', body: { method: 'apiOrderGet', order: { name: 'bc780x', host: 'LABPC', barcode } } });
  return { codes: Object.values(out.body || {}).map((e) => e.code).filter(Boolean), detail: db.prepare('SELECT detail FROM lab_device_messages WHERE id = ?').get(id).detail };
};

// ═══ Клиника ══════════════════════════════════════════════════════════════════
// BC-780 (№ 3), BS-200 (№ 1) — отдают заказы прибору; BC-780 за LIS Proxy (№ 5).
const SERVICE = { cbc: 41, bio: 42, ret: 46 };
function seedClinic(db) {
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out) VALUES
      (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1, 1),
      (1, 'BS-200', 'mindray-bs-200', 'mllp', '10.0.0.40', NULL, 1, 0, 1, 1, 1);
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (7, 'Пробный Пётр Тестович', 'Пробный', 'Пётр', 'Тестович', '1980-01-01', 'male');
    INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES (20, 7, ${NOW}, 'arrived', NULL);
    INSERT INTO services (id, name, is_lab, specimen) VALUES
      (41, 'Общий анализ крови', 1, 'Кровь'), (42, 'Биохимия', 1, 'Сыворотка'), (46, 'Ретикулоциты', 1, 'Кровь'), (50, 'Консультация', 0, NULL);`);
  addProxyDevice(db, { id: 5, name: 'bc780x', label: 'LABPC', profile: 'mindray-bc-780' });
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 3, name: 'Ретикулоциты', lines: [['RET', 'Ретикулоциты', 'RET']] });
  bindPanel(db, { id: 42, serviceId: 42, deviceId: 1, name: 'Биохимия', lines: [['GLU', 'Глюкоза', 'GLU'], ['CREA', 'Креатинин', 'CREA']] });
}
const SNAP = (() => { const db = freshDb(); seedClinic(db); const s = db.serialize(); db.close(); return s; })();
/** Строки Петра [ключ анализа] по порядку → № 101, 102, … (визит 20, сегодня). */
function clinic(lines) {
  const db = openDb(SNAP);
  lines.forEach((key, i) => db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (?, 20, ?, 'queued', ${NOW})`)
    .run(101 + i, SERVICE[key]));
  return db;
}
/** ОАК (101) и RET (102) номером дня посчитаны: Лейкоциты 13, Гемоглобин 140, RET 1.5 — «две минуты назад». */
function counted() {
  const db = clinic(['cbc', 'ret']);
  bc(db, '90000101', [WBC('13'), HGB('140'), RET('1.5')]);
  assert.equal(lastRow(db).status, 'applied', lastRow(db).detail);
  valuesBefore(db);
  return db;
}

// ═══ Ответ прибору ═══════════════════════════════════════════════════════════
test('посчитанная пробирка: вопрос о ней (ONE), список дня (DAY, NEW), LIS Proxy и своя этикетка строки — «заказов нет» (done), тесты не отдаются', () => {
  const db = clinic(['cbc', 'ret']);
  assert.deepEqual(ask(db, '90000101').codes, ['WBC', 'HGB', 'RET'], 'до значений — все тесты, как прежде');
  bc(db, '90000101', [WBC('13'), HGB('140'), RET('1.5')]);
  const one = ask(db, '90000101');
  assert.deepEqual(one, { reason: 'done', codes: [] }, 'было: все три снова («повторный прогон»)');
  assert.match(lastRow(db).detail, /^вопрос прибора о пробе 90000101 — заказов нет: все анализы пробирки уже выполнены — повтор: «Повторить анализ» в Easy-Med$/);
  assert.deepEqual(listOf(db, 3), [], 'список дня — номера нет');
  assert.deepEqual(listOf(db, 3, { onlyNew: true }), []);
  const p = proxyAsk(db, '90000101');
  assert.deepEqual(p.codes, [], 'LIS Proxy — ничего не отдано');
  assert.ok(p.detail.endsWith('ничего не отдано: ' + RERUN_DONE_TEXT), p.detail);
  // Своя этикетка строки (номер строки, 3.21) — тоже: прежде отдавала все свои тесты всегда.
  const own = worklistLines(db, { deviceId: 3, orderId: 102, bare: true, shown: '00000102' });
  assert.deepEqual([own.ok, own.reason, own.why], [false, 'done', RERUN_DONE_TEXT]);
  db.close();
});

test('наполовину посчитанная: отдаются только тесты без значения — у строки номера тоже (было: все её тесты)', () => {
  const db = clinic(['cbc', 'ret']);
  bc(db, '90000101', [WBC('13')]);
  assert.deepEqual(ask(db, '90000101').codes, ['HGB', 'RET']);
  assert.deepEqual(worklistLines(db, { deviceId: 3, orderId: 101, bare: true, shown: '00000101' }).codes, ['HGB', 'RET']);
  db.close();
});

test('«Повторить анализ» ОАК: ONE, DAY, LIS Proxy отдают тесты ОАК (RET посчитан — нет); NEW — один раз; заказ ушёл, а прибор пробу не набрал — снова', () => {
  const db = counted();
  // Список NEW уже отдавал номер утром: в учёте есть строки 101 и 102.
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode, line_ids) VALUES (3, '90000101', '[101,102]')").run();
  const r = labRerunRequest(db, { visit_service_id: 101 }, LAB);
  assert.equal(r.ok, true);
  assert.ok(r.lab_rerun_at && r.lab_rerun_at === mark(db, 101));
  assert.deepEqual(ask(db, '90000101'), { reason: '', codes: ['WBC', 'HGB'] });
  assert.deepEqual(proxyAsk(db, '90000101').codes, ['WBC', 'HGB']);
  assert.deepEqual(listOf(db, 3, { onlyNew: true }), [['90000101', ['WBC', 'HGB']]], 'NEW: строка ушла из учёта при «Повторить анализ»');
  assert.deepEqual(listOf(db, 3, { onlyNew: true }), [], 'NEW второй раз — не отдаёт (учёт запомнил её снова)');
  assert.deepEqual(listOf(db, 3), [['90000101', ['WBC', 'HGB']]], 'DAY — весь день: отдаёт');
  // Прибор не набрал пробу: результата нет — отметка стоит, повторный скан получает заказ снова.
  assert.ok(mark(db, 101), 'отдача заказа отметку не сняла');
  assert.deepEqual(ask(db, '90000101').codes, ['WBC', 'HGB']);
  // Повторное нажатие (вторая вкладка) — та же отметка.
  assert.equal(labRerunRequest(db, { visit_service_id: 101 }, LAB).lab_rerun_at, r.lab_rerun_at);
  db.close();
});

// ═══ Результат заказанного повтора ═══════════════════════════════════════════
test('результат по отмеченному ОАК заменяет значения без «повтора»; в журнале — что на что; отметка снята; снова «заказов нет»', () => {
  const db = counted();
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  bc(db, '90000101', [WBC('8.77'), HGB('140'), RET('1.5')]);
  const m = lastRow(db);
  assert.equal(m.status, 'applied', m.detail);
  assert.match(m.detail, /повтор по запросу: Лейкоциты 13 → 8\.77/);
  assert.doesNotMatch(m.detail, /повтор: значения отличаются/);
  assert.equal(m.disputes, null, 'спора нет');
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '8.77', 'Гемоглобин': '140' });
  assert.deepEqual(blank(db, 102), { 'Ретикулоциты': '1.5' }, 'RET тот же — повторная передача');
  assert.equal(mark(db, 101), null, 'значения пришли — отметка снята');
  assert.deepEqual(ask(db, '90000101'), { reason: 'done', codes: [] });
  // Следующий прогон с другими числами — снова «повтор» (N1): заказанный повтор кончился.
  bc(db, '90000101', [WBC('5.0'), HGB('140'), RET('1.5')]);
  assert.match(lastRow(db).detail, /повтор: значения отличаются от уже записанных \(Лейкоциты 8\.77 → 5\.0\)/);
  assert.equal(blank(db, 101)['Лейкоциты'], '8.77');
  db.close();
});

test('то же значение у отмеченного: записано заново, «повтор по запросу: значения те же», отметка снята', () => {
  const db = counted();
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  const before = db.prepare("SELECT entered_at FROM lab_results WHERE visit_service_id = 101 AND parameter = 'Лейкоциты'").get().entered_at;
  bc(db, '90000101', [WBC('13'), HGB('140'), RET('1.5')]);
  assert.match(lastRow(db).detail, /повтор по запросу: значения те же/);
  assert.equal(mark(db, 101), null);
  assert.ok(db.prepare("SELECT entered_at FROM lab_results WHERE visit_service_id = 101 AND parameter = 'Лейкоциты'").get().entered_at > before, 'значение записано заново');
  db.close();
});

test('пришла часть: заменено пришедшее, отметка стоит, следующий вопрос — только недошедший тест; дошёл — отметка снята', () => {
  const db = counted();
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  bc(db, '90000101', [WBC('8.77')]);
  assert.equal(blank(db, 101)['Лейкоциты'], '8.77');
  assert.ok(mark(db, 101), 'гемоглобин не пришёл — отметка стоит');
  assert.deepEqual(ask(db, '90000101').codes, ['HGB'], 'только недошедший — не вся пробирка');
  bc(db, '90000101', [HGB('138')]);
  assert.match(lastRow(db).detail, /повтор по запросу: Гемоглобин 140 → 138/);
  assert.equal(mark(db, 101), null);
  db.close();
});

test('пришла часть, потом ДРУГОЙ прогон: лейкоциты уже ответ на повтор — спор «повтор»; он держит заказ целиком, гемоглобин этого прогона тоже не пишется', () => {
  const db = counted();
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  bc(db, '90000101', [WBC('8.77')]);
  assert.equal(blank(db, 101)['Лейкоциты'], '8.77');
  // Второй прогон той же пробирки: лейкоциты иные, чем ответ на повтор, — спор; гемоглобин ещё ждёт повтора.
  bc(db, '90000101', [WBC('9.5'), HGB('138')]);
  const m = lastRow(db);
  assert.equal(m.status, 'unmapped', m.detail);
  assert.match(m.detail, /повтор: значения отличаются от уже записанных \(Лейкоциты 8\.77 → 9\.5, Гемоглобин 140 → 138\)/);
  assert.deepEqual(JSON.parse(m.disputes).map((d) => d.code), ['WBC', 'HGB'], '«Привязать» примет прогон целиком');
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '8.77', 'Гемоглобин': '140' }, 'два прогона в одном бланке не смешиваются');
  assert.ok(mark(db, 101), 'гемоглобин повтора не получил — отметка стоит');
  db.close();
});

test('набранное руками после отметки — не ответ прибора: тест ждёт; значение прибора его заменяет (D6)', () => {
  const db = counted();
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  db.prepare("UPDATE lab_results SET value = '9.0', source = 'manual', entered_at = " + NOW + " WHERE visit_service_id = 101 AND parameter = 'Лейкоциты'").run();
  assert.deepEqual(ask(db, '90000101').codes, ['WBC', 'HGB']);
  bc(db, '90000101', [WBC('8.77'), HGB('140')]);
  assert.equal(blank(db, 101)['Лейкоциты'], '8.77');
  assert.equal(mark(db, 101), null);
  db.close();
});

// ═══ Рядом с «Привязать» (LIS_HELD_ATTACH_V1) ════════════════════════════════
test('R8 рядом: в одном сообщении отмеченный ОАК заменяется, неотмеченный RET держит «повтор»; скан «Привязать» принимает RET', () => {
  const db = counted();
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  bc(db, '90000101', [WBC('8.77'), HGB('141'), RET('2.0')]);
  const m = lastRow(db);
  assert.equal(m.status, 'unmapped', m.detail);
  assert.match(m.detail, /повтор по запросу: Лейкоциты 13 → 8\.77, Гемоглобин 140 → 141/);
  assert.match(m.detail, /повтор: значения отличаются от уже записанных \(Ретикулоциты 1\.5 → 2\.0\)/);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '8.77', 'Гемоглобин': '141' }, { 'Ретикулоциты': '1.5' }]);
  assert.equal(mark(db, 101), null);
  assert.deepEqual(JSON.parse(m.disputes).map((d) => d.code), ['RET'], 'спор — только RET');
  const r = lisMessageAttach(db, { id: m.id, label: '90000101' }, LAB);
  assert.equal(r.ok, true);
  assert.match(r.detail, /повтор принят \(«Привязать»\): значения заменены \(Ретикулоциты 1\.5 → 2\.0\)/);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '8.77', 'Гемоглобин': '141' }, { 'Ретикулоциты': '2.0' }]);
  db.close();
});

test('R8 рядом: строка «повтор», пришедшая ДО «Повторить анализ», — не заказанный повтор: скан принимает её по правилу R8; тест, который она не меняла, ждёт прибора', () => {
  const db = counted();
  bc(db, '90000101', [WBC('8.77'), HGB('140'), RET('2.0')]);
  const m = lastRow(db);
  assert.equal(m.status, 'unmapped');
  db.prepare("UPDATE lab_device_messages SET received_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-60 seconds') WHERE id = ?").run(m.id);
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);   // −30 с: строка лотка (−60 с) — раньше отметки
  const r = lisMessageAttach(db, { id: m.id, label: '90000101' }, LAB);
  assert.equal(r.ok, true);
  assert.match(r.detail, /повтор принят \(«Привязать»\): значения заменены \(Лейкоциты 13 → 8\.77\)/);
  assert.match(r.detail, /повтор принят \(«Привязать»\): значения заменены \(Ретикулоциты 1\.5 → 2\.0\)/);
  assert.doesNotMatch(r.detail, /повтор по запросу/, 'старый прогон — не заказанный повтор');
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '8.77', 'Гемоглобин': '140' }, { 'Ретикулоциты': '2.0' }]);
  assert.ok(mark(db, 101), 'гемоглобин прибор после отметки не присылал — отметка стоит');
  assert.deepEqual(ask(db, '90000101').codes, ['HGB']);
  db.close();
});

test('та же строка лотка, привязанная НОМЕРОМ заказа (решение человека): записано всё — отметка снята, в журнале сказано', () => {
  const db = counted();
  bc(db, '90000101', [WBC('8.77'), HGB('140'), RET('2.0')]);
  const m = lastRow(db);
  db.prepare("UPDATE lab_device_messages SET received_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-60 seconds') WHERE id = ?").run(m.id);
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  const r = lisMessageAttach(db, { id: m.id, visit_service_id: 101 }, LAB);
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /отметка «Повторить анализ» снята: у всех тестов строки — значения прибора/);
  assert.equal(mark(db, 101), null);
  db.close();
});

test('тот же прогон, присланный прибором снова ПОСЛЕ «Повторить анализ», — заказанный повтор: принят', () => {
  const db = counted();
  bc(db, '90000101', [WBC('8.77'), HGB('140'), RET('1.5')]);
  assert.equal(lastRow(db).status, 'unmapped', 'до отметки — «повтор» держит');
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  bc(db, '90000101', [WBC('8.77'), HGB('140'), RET('1.5')]);
  assert.equal(lastRow(db).status, 'applied', lastRow(db).detail);
  assert.equal(blank(db, 101)['Лейкоциты'], '8.77');
  assert.equal(mark(db, 101), null);
  db.close();
});

// ═══ Серия (BS-200: тест в сообщении) ════════════════════════════════════════
test('серия BS-200: без отметки другое значение — спор «повтор», как прежде; с отметкой — замена по запросу по каждому тесту, отметка снята после последнего', () => {
  const db = clinic(['bio']);
  bs(db, '90000101', 'GLU', '5.1');
  bs(db, '90000101', 'CREA', '80');
  valuesBefore(db);
  assert.deepEqual(ask(db, '90000101', 'BS-200', '10.0.0.40'), { reason: 'done', codes: [] });
  bs(db, '90000101', 'GLU', '6.0');
  assert.match(lastRow(db).detail, /повтор: /, 'без отметки — спор');
  assert.ok(lastRow(db).disputes);
  valuesBefore(db);
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  assert.deepEqual(ask(db, '90000101', 'BS-200', '10.0.0.40').codes, ['GLU', 'CREA']);
  bs(db, '90000101', 'GLU', '5.5');
  let m = lastRow(db);
  assert.equal(m.disputes, null, m.detail);
  assert.match(m.detail, /повтор по запросу: Глюкоза 6 → 5\.5/);
  assert.ok(mark(db, 101), 'креатинин ещё не пришёл');
  assert.deepEqual(ask(db, '90000101', 'BS-200', '10.0.0.40').codes, ['CREA']);
  bs(db, '90000101', 'CREA', '81');
  m = lastRow(db);
  assert.equal(m.disputes, null, m.detail);
  assert.match(m.detail, /повтор по запросу: Креатинин 80 → 81/);
  assert.equal(mark(db, 101), null);
  assert.deepEqual(blank(db, 101), { 'Глюкоза': '5.5', 'Креатинин': '81' });
  db.close();
});

test('LIS Proxy (серия на любом приборе): отмеченный ОАК — значение по запросу без спора', () => {
  const db = counted();
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  const id = journalProxyRequest(db, { peer: '127.0.0.1', body: 'x', method: 'apiResultSave' });
  handleProxyRequest(db, { id, peer: '127.0.0.1', body: { method: 'apiResultSave', lisResult: { name: 'bc780x', host: 'LABPC', barcode: '90000101', code: 'WBC', R: { res: '8.77', unit: '', norms: '', flag: '' } } } });
  const m = db.prepare('SELECT detail, disputes FROM lab_device_messages WHERE id = ?').get(id);
  assert.equal(m.disputes, null, m.detail);
  assert.match(m.detail, /повтор по запросу: Лейкоциты 13 → 8\.77/);
  assert.equal(blank(db, 101)['Лейкоциты'], '8.77');
  db.close();
});

// ═══ RPC ═════════════════════════════════════════════════════════════════════
test('lab_rerun_request / lab_rerun_cancel: роли раздела «Лаборатория»; отказы — выдан, нет значений прибора, не лабораторная, нет строки; отмена', () => {
  const db = counted();
  const err = (fn, args, user = LAB) => { try { fn(db, args, user); } catch (e) { return [e.status, e.message]; } return null; };
  assert.deepEqual(err(labRerunRequest, { visit_service_id: 101 }, { id: 9, role: 'reception' }), [403, 'Недостаточно прав']);
  assert.deepEqual(err(labRerunCancel, { visit_service_id: 101 }, { id: 9, role: 'cashier' }), [403, 'Недостаточно прав']);
  assert.equal(err(labRerunRequest, { visit_service_id: 101 }, { id: 9, role: 'reception', extra_roles: ['lab'] }), null, 'дополнительная роль «лаборатория»');
  labRerunCancel(db, { visit_service_id: 101 }, LAB);
  for (const role of ['admin', 'doctor', 'nurse']) {
    assert.equal(err(labRerunRequest, { visit_service_id: 101 }, { id: 9, role }), null, role);
    labRerunCancel(db, { visit_service_id: 101 }, { id: 9, role });
    assert.equal(mark(db, 101), null, role + ': отмена');
  }
  assert.deepEqual(err(labRerunRequest, { visit_service_id: 0 }), [400, 'Не указан анализ.']);
  assert.deepEqual(err(labRerunRequest, { visit_service_id: 999 }), [404, 'Анализ не найден.']);
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (150, 20, 50, 'queued', ${NOW})`);
  assert.deepEqual(err(labRerunRequest, { visit_service_id: 150 }), [409, 'Повторить можно только лабораторный анализ.']);
  // Значения только руками — повторять прибором нечего.
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (151, 20, 46, 'resulted', ${NOW});
           INSERT INTO lab_results (visit_service_id, parameter, value, source) VALUES (151, 'Ретикулоциты', '1.1', 'manual');`);
  assert.deepEqual(err(labRerunRequest, { visit_service_id: 151 }), [409, 'У анализа нет значений прибора — повторять нечего: тесты без значения прибор получит и так.']);
  // Выдан: статус «выдан» или проверенная строка бланка.
  db.prepare("UPDATE visit_services SET status = 'completed' WHERE id = 102").run();
  assert.deepEqual(err(labRerunRequest, { visit_service_id: 102 }), [409, 'Результат уже выдан — повтор прибором не заказывается.']);
  db.prepare("UPDATE visit_services SET status = 'resulted' WHERE id = 102").run();
  db.prepare("UPDATE lab_results SET verified_at = " + NOW + " WHERE visit_service_id = 102").run();
  assert.deepEqual(err(labRerunRequest, { visit_service_id: 102 }), [409, 'Результат уже выдан — повтор прибором не заказывается.']);
  assert.equal(mark(db, 102), null);
  // Слова отказов и кнопок — в словаре (экран переводит сообщение сервера целиком).
  for (const s of ['Не указан анализ.', 'Анализ не найден.', 'Повторить можно только лабораторный анализ.', 'Результат уже выдан — повтор прибором не заказывается.',
    'У анализа нет значений прибора — повторять нечего: тесты без значения прибор получит и так.', 'Недостаточно прав']) {
    assert.ok(STRINGS[s] && STRINGS[s].en && STRINGS[s].uz, 'нет в словаре: ' + s);
  }
  db.close();
});

test('журнал синхронизации (мигр. 084): «Повторить анализ», «Отменить» и снятие отметки приёмом строк не дают', () => {
  const db = counted();
  db.exec("UPDATE visits SET uid = 'u-v-20' WHERE id = 20; UPDATE visit_services SET uid = 'u-vs-101' WHERE id = 101");
  const rows = () => db.prepare("SELECT COUNT(*) c FROM sync_journal WHERE tbl = 'visit_services' AND uid = 'u-vs-101'").get().c;
  const before = rows();
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  labRerunCancel(db, { visit_service_id: 101 }, LAB);
  labRerunRequest(db, { visit_service_id: 101 }, LAB);
  backdate(db, 101);
  bc(db, '90000101', [WBC('8.77'), HGB('140'), RET('1.5')]);
  assert.equal(mark(db, 101), null);
  assert.equal(rows(), before, 'строки журнала строки заказа');
  db.close();
});
