// LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25: «yes send merged») — ОБЪЕДИНЕНИЕ КАРТ И ПРОБИРКИ.
// docs/specs/2026-12-25-lab-merge-tray-design.md.
//
// Номер дня пациента — самая старая его строка за день, и приём по нему пишет во все его визиты
// этого дня. Объединение карт (rpc/patient-merge.js) переносит визиты второй карты к первой:
// пробирка, подписанная до объединения номером УДАЛЁННОЙ карты, вела в день оставленной и
// заполняла её строки кровью другой пробирки; номер оставленной — наоборот, строки, пришедшие со
// второй карты и уже взятые на её пробирку. Теперь: номер удалённой карты, который карточка
// больше не печатает, — в «Привязать» с пометкой; номер оставленной не пишет в строки, взятые на
// пробирку прежней карты; этикетки, напечатанные после объединения, работают. Везде одинаково:
// приём, вопрос прибора о пробе (ONE), список дня (DAY / NEW), LIS Proxy.
//
// Объединяет настоящий RPC (merge_patients). Номера этикеток — как их печатает карточка
// (lab-tube.js dayLabels по строкам очереди «*»: и колонки мигр. 311). Время закреплено секундами
// после местной полуночи (как later-draw.test.js): объединение — «сейчас», позже всего закреплённого.
// Данные выдуманные: «Пробный Пётр» (две карты одного человека), номера 9000xxxx / 0000xxxx.
process.env.TZ = 'Asia/Tashkent';
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { ingestMessage, worklistLines, MERGED_NUMBER_TEXT } = await import('./ingest.js');
const { answerOrderQuery, REASON_RU } = await import('./orders.js');
const { dayList } = await import('./orders-day.js');
const { journalProxyRequest, handleProxyRequest } = await import('./lisproxy.js');
const { lisMessageAttach } = await import('../services/rpc/lis.js');
const { mergePatientsRpc, applyMergeHere } = await import('../services/rpc/patient-merge.js');
const { freshDb, bindPanel, lastRow, blank, addProxyDevice } = await import('../test-helpers/lisproxy-clinic.js');
const { dayLabels, tubeDeviceMap, patientDayKey, lineLabelCode } = await import('../../public/js/admin/views/lab-tube.js');
const { drawnAt } = await import('../../public/js/shared/lab-draw.js');
const { today, localDate } = await import('../services/domain/day.js');
const { refundedOpenLineIds } = await import('../services/domain/pay-releases.js');
const { REGISTRY } = await import('../db/schema-registry.js');

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
const AT = (sec) => `strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime'), '+${sec} seconds', 'utc')`;
const ADMIN = { id: 1, role: 'admin', full_name: 'Администратор' };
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
const WBC = ['6690-2^WBC^LN', '7.25'];
const HGB = ['718-7^HGB^LN', '140'];
const RET = ['RET^RET', '1.5'];
const bc = (db, sample, obx = [WBC, HGB]) => ingestMessage(db, BC780(sample, obx), '10.0.0.50', 3);
const bs = (db, sample, code, value) => ingestMessage(db, BS200(sample, code, value), '10.0.0.40', 1);
const wl = (db, number, deviceId = 3) => worklistLines(db, { deviceId, orderId: Number(number), bare: true, shown: number });
const asked = (db, number, deviceId = 3) => { const w = wl(db, number, deviceId); return w.ok ? [w.codes, w.lineIds] : [w.reason]; };
const said = (db) => lastRow(db).status + ' | ' + lastRow(db).detail;
const listOf = (db, id) => dayList(db, db.prepare('SELECT * FROM lab_devices WHERE id = ?').get(id)).samples.map((s) => [s.number, s.codes]);
const zrs = (db, number) => {
  const r = answerOrderQuery(db, `MSH|^~\\&|BC-780|LabPC|EasyMed||20261225091500||ZQO^Z01|Q1|P|2.3.1\rZQO|1|ONE|${number}\r`, { peer: '10.0.0.50' });
  const segs = r.reply.split('\r').filter(Boolean);
  return { reason: segs.find((s) => s.startsWith('ZRS|')).split('|')[4] || '', codes: segs.filter((s) => s.startsWith('ZTS|')).map((s) => s.split('|')[3]) };
};

// ═══ Клиника ══════════════════════════════════════════════════════════════════
// BC-780 (№ 3), BS-200 (№ 1), BC-780 за LIS Proxy (№ 5). Карта 7 — оставленная (визит 20), карта 8 —
// дубль того же человека (визит 30): регистратура завела вторую карту, анализы шли по обеим.
const SVC = { cbc: 41, bio: 42, ret: 46, hgb: 49 };
function clinic() {
  const db = freshDb();
  db.exec(`
    INSERT OR IGNORE INTO users (id, username, password_hash, full_name, role) VALUES (1, 'adm', 'x', 'Администратор', 'admin'), (2, 'lab', 'x', 'Лаборант', 'lab');
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out) VALUES
      (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1, 1),
      (1, 'BS-200', 'mindray-bs-200', 'mllp', '10.0.0.40', NULL, 1, 0, 1, 1, 1);
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (7, 'Пробный Пётр Тестович', 'Пробный', 'Пётр', 'Тестович', '1980-01-01', 'male'),
      (8, 'Пробный Пётр', 'Пробный', 'Пётр', '', '1980-01-01', 'male');
    INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES (20, 7, ${NOW}, 'arrived', NULL), (30, 8, ${NOW}, 'arrived', NULL);
    INSERT INTO services (id, name, is_lab, specimen) VALUES
      (41, 'Общий анализ крови', 1, 'Кровь'), (42, 'Биохимия', 1, 'Сыворотка'), (46, 'Ретикулоциты', 1, 'Кровь'), (49, 'Гемоглобин', 1, 'Кровь');`);
  addProxyDevice(db, { id: 5, name: 'bc780x', label: 'LABPC', profile: 'mindray-bc-780' });
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 42, serviceId: 42, deviceId: 1, name: 'Биохимия', lines: [['GLU', 'Глюкоза', 'GLU'], ['CREA', 'Креатинин', 'CREA']] });
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 3, name: 'Ретикулоциты', lines: [['RET', 'Ретикулоциты', 'RET']] });
  bindPanel(db, { id: 49, serviceId: 49, deviceId: 3, name: 'Гемоглобин', lines: [['HGB2', 'Гемоглобин', 'HGB']] });
  return db;
}
/** Строка очереди: создана в секунду at, «Проба взята» — в секунду drawn (штамп сервера той же секундой). */
function line(db, id, visit, key, { status = 'queued', at = 1, drawn = null } = {}) {
  const d = drawn == null ? 'NULL' : AT(drawn);
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sample_collected_at, lab_drawn_at)
              VALUES (?, ?, ?, ?, ${AT(at)}, ${d}, ${d})`).run(id, visit, SVC[key], status);
}
const merge = (db) => mergePatientsRpc(db, { keep_id: 7, drop_id: 8 }, ADMIN);

/**
 * Этикетки дня, как их печатает карточка (laboratory.js cardLabels): строки очереди — «*» реестра
 * (в нём и lab_card_moved_*, мигр. 311), пациент визита, моменты забора — как у карточки.
 */
const QUEUE_COLUMNS = REGISTRY.visit_services.read.columns;
function card(db, lineId) {
  const t = today(db);
  const patientMap = Object.fromEntries(db.prepare(`SELECT id, ${localDate('visit_date')} AS visit_date, patient_id FROM visits`).all()
    .map((v) => [v.id, { visit_date: v.visit_date, patient: { id: v.patient_id } }]));
  const rows = db.prepare(`SELECT ${QUEUE_COLUMNS.map((c) => 'vs.' + c).join(', ')}, s.name AS s_name, s.specimen AS s_specimen, s.is_lab AS s_is_lab, s.tube_color AS s_tube,
      (SELECT MIN(lr.created_at) FROM lab_results lr WHERE lr.visit_service_id = vs.id) AS first_result_at
    FROM visit_services vs JOIN services s ON s.id = vs.service_id ORDER BY vs.id DESC`).all()
    .map((r) => ({ ...r, services: { name: r.s_name, specimen: r.s_specimen, is_lab: r.s_is_lab, tube_color: r.s_tube } }));
  const key = patientDayKey(rows.find((r) => r.id === lineId), patientMap, t);
  const profiles = new Map(db.prepare("SELECT id, profile FROM lab_devices WHERE COALESCE(profile, '') <> ''").all().map((d) => [d.id, d.profile]));
  const days = dayLabels(rows.filter((r) => patientDayKey(r, patientMap, t) === key), {
    deviceByService: tubeDeviceMap(db.prepare('SELECT id, service_id, device_id, active FROM lab_panels').all()),
    skipIds: new Set(refundedOpenLineIds(db, rows.map((r) => r.id))),
    visitDateOf: (r) => (patientMap[r.visit_id] || {}).visit_date || null, today: t,
    drawnAtOf: (r) => drawnAt(r, r.first_result_at),
    profileOf: (id) => profiles.get(Number(id)) || null,
  });
  return { days, day: days.find((d) => d.rowIds.includes(lineId)), code: (id) => lineLabelCode(id, days) };
}
const moved = (db, id) => db.prepare('SELECT lab_card_moved_from AS from_card, lab_card_moved_drawn AS drawn, lab_card_moved_at IS NOT NULL AS marked FROM visit_services WHERE id = ?').get(id);

// ═══ Номер дня удалённой карты ═══════════════════════════════════════════════════
test('номер дня удалённой карты (ОАК взят до объединения): в «Привязать», ни одна строка не тронута; карточка печатает номер оставленной; «Привязать» номером заказа — пишет', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 60, drawn: 120 });   // дубль: ОАК взят, пробирка 90000101
  line(db, 105, 20, 'cbc', { at: 200 });                                    // оставленная: ОАК ждёт забора
  assert.deepEqual([card(db, 101).day.code, card(db, 105).day.code], ['90000101', '90000105'], 'до объединения — у каждой карты свой номер');
  merge(db);
  assert.deepEqual([moved(db, 101), moved(db, 105)], [{ from_card: 8, drawn: 1, marked: 1 }, { from_card: null, drawn: null, marked: 0 }]);
  // Карточка: номер дня — строка оставленной карты (101 старше, но пришла с дубля): иначе после
  // объединения она печатала бы тот же 90000101, что уже на пробирке дубля, — их не различить.
  const c = card(db, 105);
  assert.deepEqual([c.day.code, c.code(101), c.code(105)], ['90000105', '90000105', '90000105']);
  // Прибор спрашивает о пробирке дубля — «заказов нет» (merged); о номере оставленной — только её ОАК.
  assert.deepEqual([asked(db, '90000101'), asked(db, '90000105')], [['merged'], [['WBC', 'HGB'], [105]]]);
  assert.deepEqual(zrs(db, '90000101'), { reason: 'merged', codes: [] });
  assert.ok(REASON_RU.merged, 'причина словами для журнала');
  assert.deepEqual(listOf(db, 3), [['90000105', ['WBC', 'HGB']]], 'список дня — номер, который печатает карточка');
  // Пробирку дубля прогнали — в лоток, словами; ни утренний ОАК дубля, ни ОАК оставленной не тронуты.
  bc(db, '90000101');
  assert.equal(lastRow(db).status, 'unmatched', said(db));
  assert.match(lastRow(db).detail, /карты пациента объединены/);
  assert.match(lastRow(db).detail, /привяжите пробу вручную/);
  assert.deepEqual([blank(db, 101), blank(db, 105)], [{}, {}]);
  const tray = lastRow(db).id;
  // Пробирка с номером оставленной — в её ОАК; строка дубля (взята на свою пробирку) — нет.
  bc(db, '90000105', [['6690-2^WBC^LN', '6.10'], ['718-7^HGB^LN', '131']]);
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 105)], [{}, { 'Лейкоциты': '6.10', 'Гемоглобин': '131' }]);
  // Человек привязал пробирку дубля к его ОАК номером заказа — решение человека: пишется.
  const r = lisMessageAttach(db, { id: tray, visit_service_id: 101 }, LAB);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([blank(db, 101), blank(db, 105)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Лейкоциты': '6.10', 'Гемоглобин': '131' }]);
  db.close();
});

test('номер оставленной карты: строку дубля, уже взятую на его пробирку, не пишет (пометка, лоток) и прибору её тесты не отдаёт; невзятую — пишет и отдаёт', () => {
  const db = clinic();
  line(db, 102, 30, 'ret', { status: 'collected', at: 70, drawn: 130 });   // дубль: RET взят на его пробирку
  line(db, 103, 30, 'bio', { at: 80 });                                     // дубль: «Биохимия» не взята
  line(db, 104, 20, 'cbc', { at: 90 });                                     // оставленная: ОАК
  merge(db);
  assert.deepEqual([moved(db, 102).drawn, moved(db, 103).drawn], [1, 0]);
  assert.equal(card(db, 104).day.code, '90000104');
  assert.deepEqual([asked(db, '90000104', 3), asked(db, '90000104', 1)], [[['WBC', 'HGB'], [104]], [['GLU', 'CREA'], [103]]]);
  bc(db, '90000104', [WBC, HGB, RET]);
  assert.equal(lastRow(db).status, 'unmapped', said(db));
  assert.match(lastRow(db).detail, /«Ретикулоциты»: карты пациента объединены/);
  assert.deepEqual([blank(db, 104), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, {}], 'RET — с пробирки дубля, не отсюда');
  bs(db, '90000104', 'GLU', '5.5');
  assert.deepEqual(blank(db, 103), { 'Глюкоза': '5.5' }, 'невзятая «Биохимия» дубля — анализ объединённой карты');
  // Номер дубля (90000102) — в лоток, как и вопрос о нём.
  assert.deepEqual(asked(db, '90000102'), ['merged']);
  bc(db, '90000102', [RET]);
  assert.equal(lastRow(db).status, 'unmatched', said(db));
  assert.deepEqual(blank(db, 102), {});
  db.close();
});

test('анализы в этот день были только у дубля: его номер — тот же, что печатает карточка после объединения, — работает (строки те же); новый анализ оставленной карты — и номер дубля уходит в лоток', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  line(db, 102, 30, 'ret', { at: 50 });
  merge(db);
  assert.equal(card(db, 101).day.code, '90000101', 'строк оставленной нет — номер прежний');
  assert.deepEqual(asked(db, '90000101'), [['WBC', 'HGB', 'RET'], [101, 102]]);
  assert.deepEqual(listOf(db, 3), [['90000101', ['WBC', 'HGB', 'RET']]]);
  bc(db, '90000101', [WBC, HGB, RET]);
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.5' }]);
  // После объединения оставленной карте назначили «Биохимию»: карточка печатает новый номер — номер дубля
  // теперь называл бы и её, и пробирка с ним (напечатанная до объединения) — в лоток.
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status) VALUES (110, 20, ?, 'queued')`).run(SVC.bio);
  assert.equal(moved(db, 110).marked, 0, 'строка после объединения — строка оставленной карты');
  assert.deepEqual([card(db, 110).day.code, card(db, 110).code(101)], ['90000110', '90000110']);
  assert.deepEqual([asked(db, '90000101'), asked(db, '90000110', 1)], [['merged'], [['GLU', 'CREA'], [110]]]);
  bc(db, '90000101', [WBC, HGB, RET]);
  assert.equal(lastRow(db).status, 'unmatched', said(db));
  db.close();
});

test('оба ОАК не взяты (анализ записан на обе карты): после объединения — как два ОАК одной карты: номер дня — «неоднозначно», номер дубля — в лоток', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { at: 60 });    // дубль: ОАК не взят, этикетка 90000101
  line(db, 105, 20, 'cbc', { at: 200 });   // оставленная: ОАК не взят, этикетка 90000105
  merge(db);
  const c = card(db, 105);
  assert.deepEqual([c.days.length, c.day.code, c.day.own.length, c.code(101)], [1, '90000105', 0, '90000105'], 'одна пробирка, номер оставленной карты');
  assert.deepEqual([asked(db, '90000101'), asked(db, '00000101')], [['merged'], ['merged']]);
  // Два открытых ОАК дня — правило двойной записи (ревью S3, M-2), как без объединения: в лоток словами.
  bc(db, '90000105');
  assert.equal(lastRow(db).status, 'unmatched', said(db));
  assert.match(lastRow(db).detail, /снимите лишний заказ/);
  assert.deepEqual([blank(db, 101), blank(db, 105)], [{}, {}]);
  db.close();
});

test('повторный забор (M-2) после объединения: ОАК оставленной взяли, ОАК дубля ждёт — своя этикетка повтора у пришедшей строки, номер дня остаётся у оставленной', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { at: 60 });    // дубль: ОАК не взят
  line(db, 105, 20, 'cbc', { at: 200 });   // оставленная: ОАК
  merge(db);
  // Момент объединения закреплён, как остальные (мигр. 309 ставит невзятой строке дубля «отпущена» им).
  db.prepare(`UPDATE visit_services SET lab_ready_at = ${AT(300)} WHERE id = 101`).run();
  db.prepare(`UPDATE visit_services SET status = 'collected', sample_collected_at = ${AT(400)}, lab_drawn_at = ${AT(400)} WHERE id = 105`).run();
  const c = card(db, 105);
  assert.deepEqual([c.code(105), c.code(101), c.day.own.map((o) => [o.code, o.why, o.rowIds])], ['90000105', '00000101', [['00000101', 'repeat', [101]]]],
    'без порядка «строки этой карты первыми» повтором стал бы ОАК оставленной (00000105), а номер дня — у пробирки дубля');
  assert.deepEqual([asked(db, '00000101'), asked(db, '90000101')], [[['WBC', 'HGB'], [101]], ['merged']]);
  db.close();
});

// ═══ Своя этикетка (поздний забор) ═══════════════════════════════════════════════
test('своя этикетка дубля (поздний забор, не взят): группа теперь общая с поздним забором оставленной — номер группы — её строка; этикетка дубля — в лоток, этикетка оставленной — обе строки', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 50, drawn: 100 });   // дубль: утренний ОАК взят
  line(db, 103, 30, 'hgb', { at: 200 });                                    // дубль: «Гемоглобин» после забора — своя этикетка 00000103
  line(db, 104, 20, 'cbc', { status: 'collected', at: 60, drawn: 120 });   // оставленная: утренний ОАК взят
  line(db, 106, 20, 'ret', { at: 300 });                                    // оставленная: RET после забора — своя этикетка 00000106
  assert.deepEqual([card(db, 103).code(103), card(db, 106).code(106)], ['00000103', '00000106']);
  merge(db);
  const c = card(db, 106);
  assert.deepEqual([c.code(103), c.code(106), c.code(101), c.code(104)], ['00000106', '00000106', '90000104', '90000104']);
  assert.deepEqual([asked(db, '00000103'), asked(db, '00000106'), asked(db, '90000104'), asked(db, '90000101')],
    [['merged'], [['RET', 'HGB'], [106, 103]], [['WBC', 'HGB'], [104]], ['merged']]);
  bc(db, '00000103', [HGB]);
  assert.equal(lastRow(db).status, 'unmatched', said(db));
  assert.deepEqual(blank(db, 103), {});
  bc(db, '00000106', [RET, ['718-7^HGB^LN', '128']]);
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 106), blank(db, 103)], [{ 'Ретикулоциты': '1.5' }, { 'Гемоглобин': '128' }]);
  db.close();
});

test('своя этикетка дубля, группа которой — только его строки (взяты до объединения): та же этикетка у карточки — пишет только их', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 50, drawn: 100 });
  line(db, 103, 30, 'ret', { status: 'collected', at: 200, drawn: 250 });   // дубль: дневной RET взят — своя этикетка 00000103
  line(db, 104, 20, 'cbc', { at: 60 });                                        // оставленная: ОАК не взят
  assert.equal(card(db, 103).code(103), '00000103');
  merge(db);
  assert.deepEqual([card(db, 103).code(103), card(db, 104).code(104)], ['00000103', '90000104'], 'заборы дубля — его события, не оставленной');
  assert.deepEqual([asked(db, '00000103'), asked(db, '90000104')], [[['RET'], [103]], [['WBC', 'HGB'], [104]]]);
  bc(db, '00000103', [WBC, HGB, RET]);
  assert.deepEqual([blank(db, 103), blank(db, 104), blank(db, 101)], [{ 'Ретикулоциты': '1.5' }, {}, {}], 'ОАК оставленной этой пробиркой не заполнен');
  db.close();
});

// ═══ Набор пробирки: чужие строки закрыты ══════════════════════════════════════════
test('номер оставленной карты, а прибор кормит только строки дубля, взятые на его пробирку: «заказов нет» и в лоток целиком', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 60, drawn: 120 });   // дубль: ОАК взят — 90000101
  line(db, 105, 20, 'bio', { at: 200 });                                    // оставленная: «Биохимия» (BS-200)
  merge(db);
  assert.equal(card(db, 105).day.code, '90000105');
  assert.deepEqual([asked(db, '90000105', 3), asked(db, '90000105', 1)], [['merged'], [['GLU', 'CREA'], [105]]]);
  assert.deepEqual(listOf(db, 3), [], 'BC-780 номер не получает');
  bc(db, '90000105');
  assert.equal(lastRow(db).status, 'unmatched', said(db));
  assert.match(lastRow(db).detail, /^карты пациента объединены — номер пробы «90000105»: анализы этой пробирки/);
  assert.deepEqual(blank(db, 101), {});
  db.close();
});

test('две карты-дубля влиты в одну (строк оставленной в этот день нет): номер первой работает, строки второй, взятые на её пробирку, им не пишутся; номер второй — в лоток', () => {
  const db = clinic();
  db.exec(`INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES (9, 'Пробный П.', 'Пробный', 'П.', '', '1980-01-01', 'male');
           INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES (40, 9, ${NOW}, 'arrived', NULL);`);
  line(db, 101, 30, 'cbc', { status: 'collected', at: 60, drawn: 120 });   // дубль 8: ОАК взят — 90000101
  line(db, 102, 40, 'ret', { status: 'collected', at: 70, drawn: 130 });   // дубль 9: RET взят — 90000102
  mergePatientsRpc(db, { keep_id: 7, drop_ids: [8, 9] }, ADMIN);
  assert.deepEqual([moved(db, 101).from_card, moved(db, 102).from_card], [8, 9]);
  const c = card(db, 101);
  assert.deepEqual([c.day.code, c.code(102)], ['90000101', '90000101']);
  assert.deepEqual([asked(db, '90000101'), asked(db, '90000102')], [[['WBC', 'HGB'], [101]], ['merged']]);
  bc(db, '90000101', [WBC, HGB, RET]);
  assert.match(lastRow(db).detail, /«Ретикулоциты»: карты пациента объединены/);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, {}]);
  db.close();
});

test('визит дубля после объединения: новые строки — оставленной карты; номер новой строки не пишет в строку визита, взятую на пробирку дубля (пробирка визита, соседи по визиту)', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 60, drawn: 120 });   // дубль: ОАК взят
  merge(db);
  // «Биохимию» добавили в тот же визит; её номер (номер строки — старая этикетка или набран на приборе)
  // пришёл с BC-780, который её не кормит: пробирка визита — ОАК дубля ею не бывает.
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status) VALUES (111, 30, ?, 'queued')`).run(SVC.bio);
  bc(db, '00000111', [WBC, HGB]);
  assert.notEqual(lastRow(db).status, 'applied', said(db));
  assert.deepEqual(blank(db, 101), {});
  // Добавили и «Ретикулоциты»: номер строки RET — соседи по визиту, ОАК дубля закрыт.
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status) VALUES (110, 30, ?, 'queued')`).run(SVC.ret);
  assert.deepEqual(asked(db, '00000110'), [['RET'], [110]]);
  bc(db, '00000110', [WBC, HGB, RET]);
  assert.deepEqual([blank(db, 110), blank(db, 101)], [{ 'Ретикулоциты': '1.5' }, {}]);
  db.close();
});

test('своя этикетка повтора (M-2) у пробирки, в которой и строка дубля, взятая на его пробирку: пишет только строку оставленной', () => {
  const db = clinic();
  line(db, 101, 30, 'ret', { status: 'collected', at: 60, drawn: 120 });   // дубль: RET взят
  line(db, 104, 20, 'cbc', { at: 200 });                                    // оставленная: ОАК ждёт
  line(db, 106, 20, 'cbc', { status: 'collected', at: 210, drawn: 250 });  // оставленная: второй ОАК взят — повтор
  merge(db);
  const c = card(db, 106);
  assert.deepEqual([c.day.code, c.code(106), c.day.own.map((o) => [o.code, o.why, o.rowIds])], ['90000104', '00000106', [['00000106', 'repeat', [101, 106]]]]);
  assert.deepEqual(asked(db, '00000106'), [['WBC', 'HGB'], [106]]);
  bc(db, '00000106', [WBC, HGB, RET]);
  assert.match(lastRow(db).detail, /«Ретикулоциты»: карты пациента объединены/);
  assert.deepEqual([blank(db, 106), blank(db, 101)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, {}]);
  db.close();
});

test('номер оставленной карты, её ОАК ещё не оплачен, а ОАК дубля взят на его пробирку: «не оплачен» — в лоток; строка дубля первой не становится и не заполняется', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 60, drawn: 120 });   // дубль: ОАК взят
  line(db, 105, 20, 'cbc', { status: 'added', at: 200 });                   // оставленная: ОАК назначен, не оплачен
  merge(db);
  assert.deepEqual(asked(db, '90000105'), ['unpaid']);
  bc(db, '90000105');
  assert.equal(lastRow(db).status, 'unmatched', said(db));
  assert.match(lastRow(db).detail, /не оплачен/);
  assert.deepEqual([blank(db, 101), blank(db, 105)], [{}, {}], 'строка дубля (закрыта) первой шла бы раньше неоплаченной и получила бы кровь пробирки оставленной');
  db.close();
});

// ═══ LIS Proxy, событие соседнего здания, повторное объединение ═══════════════════
test('LIS Proxy: вопрос о пробирке дубля — тестов нет, в журнале словами; номер оставленной — её тесты', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  line(db, 105, 20, 'cbc', { at: 200 });
  merge(db);
  const ask = (barcode) => {
    const id = journalProxyRequest(db, { peer: '127.0.0.1', body: 'x', method: 'apiOrderGet' });
    const out = handleProxyRequest(db, { id, peer: '127.0.0.1', body: { method: 'apiOrderGet', order: { name: 'bc780x', host: 'LABPC', barcode } } });
    return { codes: Object.values(out.body || {}).map((e) => e.code).filter(Boolean), detail: db.prepare('SELECT detail FROM lab_device_messages WHERE id = ?').get(id).detail };
  };
  const a = ask('90000101');
  assert.deepEqual(a.codes, []);
  assert.match(a.detail, /карты пациента объединены/);
  assert.deepEqual(ask('90000105').codes, ['WBC', 'HGB']);
  db.close();
});

test('объединение, пришедшее из другого здания (applyMergeHere), — тот же след: номер дубля — в лоток', () => {
  const db = clinic();
  line(db, 101, 30, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  line(db, 105, 20, 'cbc', { at: 200 });
  db.transaction(() => applyMergeHere(db, { keepId: 7, dropId: 8, fromLetter: 'B' }))();
  assert.deepEqual(moved(db, 101), { from_card: 8, drawn: 1, marked: 1 });
  assert.deepEqual(asked(db, '90000101'), ['merged']);
  db.close();
});

test('текст пометки — тот, что в журнале', () => {
  assert.match(MERGED_NUMBER_TEXT('90000101'), /^карты пациента объединены — номер пробы «90000101»/);
});
