// LAB_LATER_DRAW_V1 (решение владельца 2026-12-24: «позднему забору — свой номер»), ревью приёма R5.
// docs/specs/2026-12-24-lab-tube-colors-design.md, раздел «Ревью приёма 2026-12-24 (R5) и LAB_LATER_DRAW_V1».
//
// Вопрос владельца: результат анализатора не должен зависеть от места анализа в очереди
// («ОАК последним в списке — Easy-Med не показывает его первым и роняет пришедшие
// результаты»), и «проверь такие мелкие ошибки». Независимый ревьюер (пробы R5) подтвердил:
// место в списке больше ничего не решает; нашёл другое — ВТОРОЙ ЗАБОР дня на тот же прибор
// (утром ОАК взят, днём назначили «Ретикулоциты») под одним номером дня пациента: какая
// пробирка прогнана первой, та пишет в заказ другой. Здесь его пробы — с ожиданием по новому
// правилу: поздний забор — свой номер (номер его строки); номер дня его не трогает; своя
// этикетка заполняет соседей пробирки и через визиты; поиски по визиту берут новейшие строки.
//
// Номер этикетки считается так, как его печатает карточка (lab-tube.js dayLabels, как
// laboratory.js: момент забора — «Проба взята» или первый результат). Время строк и
// результатов закреплено секундами после местной полуночи: всё закреплённое — раньше
// «сейчас», значения, что приём пишет «сейчас», — позже (как в жизни); NOW здесь не годится —
// смена секунды между результатом и новой строкой меняла бы случай (поздний забор или нет).
// Ревью R6 (решения 2026-12-24, D-R6-1…5) — моменты по часам сервера: «Проба взята» — lab_drawn_at,
// «отпущена в лабораторию» — lab_ready_at (триггеры мигр. 308). Строка, взятая в секунду drawn,
// получает и закреплённый штамп сервера той же секунды (как будто триггер сработал тогда); где
// случай — сам триггер (часы браузера отстают, оплатили днём), штамп ставит он, «сейчас».
// Пациент «Пробный Пётр» (выдуманный), номера проб выдуманные.
process.env.TZ = 'Asia/Tashkent';
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { ingestMessage, worklistLines } = await import('./ingest.js');
const { dayList } = await import('./orders-day.js');
const { journalProxyRequest, handleProxyRequest } = await import('./lisproxy.js');
const { freshDb, bindPanel, lastRow, blank, tray, addProxyDevice } = await import('../test-helpers/lisproxy-clinic.js');
const { dayLabels, tubeDeviceMap, patientDayKey, lineLabelCode } = await import('../../public/js/admin/views/lab-tube.js');
const { drawnAt } = await import('../../public/js/shared/lab-draw.js');
const { today, localDate } = await import('../services/domain/day.js');
const { refundedOpenLineIds } = await import('../services/domain/pay-releases.js');
// Ревью R7 — «Заменить услугу» кассой (F2), объединение карт (F2c, тот же класс).
const { RPC } = await import('../services/rpc/index.js');
const { createInvoiceForVisit, recordPayment } = await import('../services/rpc/billing.js');
const { openCashShift } = await import('../services/rpc/cashier.js');
const { mergeRows } = await import('../services/rpc/patient-merge.js');
const { hashPassword } = await import('../services/auth.js');

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
/** Местное «сегодня, sec секунд после полуночи» в UTC — дни по часам SQLite (ревью P4b, G4). */
const AT = (sec) => `strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime'), '+${sec} seconds', 'utc')`;
const DAYS_AGO = (n) => `strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime', '-${n} days') || ' 12:00:00', 'utc')`;
const seg = (...s) => s.join('\r');

// ── Провода ──────────────────────────────────────────────────────────────────
// BC-780 — гематология Mindray: номер пробы — OBR-3, материал не называет.
let bcId = 0;
const BC780 = (sample, obx) => seg(
  `MSH|^~\\&|BC-780|Mindray|||20261224090000||ORU^R01|${++bcId}|P|2.3.1||||||UNICODE`,
  'PID|1||^^^^MR', 'PV1|1',
  `OBR|1||${sample}|00001^Automated Count^99MRC|||20261224090000`,
  ...obx.map(([c, v], i) => `OBX|${i + 1}|NM|${c}||${v}|10*9/L|4.0-10.0|N|||F`));
// BS-200 — биохимия Mindray: номер пробы — OBR-2, материал — OBR-15, один тест в сообщении.
let bsId = 0;
const BS200 = (sample, code, value, material = 'serum') => [
  `MSH|^~\\&|Mindray|BS-200|||20261224090000||ORU^R01|${++bsId}|P|2.3.1||||0||ASCII|||`,
  'PID|1|900001|||X||19800101000000|M|||||||||||||||||||||||',
  `OBR|1|${sample}|7|Mindray^BS-200|N||20261224090000||||||||${material}|||||||||||||||||||||||||||||||||`,
  `OBX|1|NM|${code}|${code}|${value}|mmol/L|-|N|||F|||20261224090000|||`].join('\r');
const CBC = [['6690-2^WBC^LN', '7.25'], ['718-7^HGB^LN', '140']];
const bc = (db, sample, obx = CBC) => ingestMessage(db, BC780(sample, obx), '10.0.0.50', 3);
const bs = (db, sample, code, value, material) => ingestMessage(db, BS200(sample, code, value, material), '10.0.0.40', 1);
const wl = (db, number, deviceId) => worklistLines(db, { deviceId, orderId: Number(number), bare: true, shown: number });
const said = (db) => lastRow(db).status + ' | ' + lastRow(db).detail;

// ── Клиника ──────────────────────────────────────────────────────────────────
// BC-780 (№ 3) и BS-200 (№ 1); пациент 7; визиты 20, 21, 22 — сегодня (к врачу, в лабораторию, ещё раз).
const SVC = { coag: 40, cbc: 41, bio: 42, lip: 45, ret: 46, glu: 48, hgb: 49 };
function seed(db, { retSpecimen = 'Кровь', colours = {} } = {}) {
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out) VALUES
      (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1, 1),
      (1, 'BS-200', 'mindray-bs-200', 'mllp', '10.0.0.40', NULL, 1, 0, 1, 1, 1);
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (7, 'Пробный Пётр Тестович', 'Пробный', 'Пётр', 'Тестович', '1980-01-01', 'male');
    INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES
      (20, 7, ${NOW}, 'arrived', NULL), (21, 7, ${NOW}, 'arrived', NULL), (22, 7, ${NOW}, 'arrived', NULL);`);
  const svc = db.prepare('INSERT INTO services (id, name, is_lab, specimen, tube_color) VALUES (?, ?, 1, ?, ?)');
  for (const [key, name, specimen] of [['coag', 'Коагулограмма', 'Плазма'], ['cbc', 'Общий анализ крови', 'Кровь'], ['bio', 'Биохимия', 'Сыворотка'],
    ['lip', 'Липидограмма', 'Сыворотка'], ['ret', 'Ретикулоциты', retSpecimen], ['glu', 'Глюкоза', 'Сыворотка'], ['hgb', 'Гемоглобин', 'Кровь']]) {
    svc.run(SVC[key], name, specimen, colours[key] || null);
  }
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 42, serviceId: 42, deviceId: 1, name: 'Биохимия', lines: [['GLU', 'Глюкоза', 'GLU'], ['CREA', 'Креатинин', 'CREA']] });
  bindPanel(db, { id: 45, serviceId: 45, deviceId: 1, name: 'Липидограмма', lines: [['CHOL', 'Холестерин', 'CHOL']] });
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 3, name: 'Ретикулоциты', lines: [['RET', 'Ретикулоциты', 'RET']] });
  bindPanel(db, { id: 48, serviceId: 48, deviceId: 1, name: 'Глюкоза', lines: [['GLU', 'Глюкоза', 'GLU']] });
  bindPanel(db, { id: 49, serviceId: 49, deviceId: 3, name: 'Гемоглобин', lines: [['HGB', 'Гемоглобин', 'HGB']] });
}
function clinic(o) { const db = freshDb(); seed(db, o); return db; }
/**
 * Строка очереди: создана в секунду at (или SQL created), «Проба взята» — в секунду drawn (и штамп
 * сервера lab_drawn_at — той же секундой: строка, вставленная с ним, его сохраняет, мигр. 308).
 */
function line(db, id, visit, key, { status = 'queued', at = 1, drawn = null, created = null } = {}) {
  const d = drawn == null ? 'NULL' : AT(drawn);
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sample_collected_at, lab_drawn_at)
              VALUES (?, ?, ?, ?, ${created || AT(at)}, ${d}, ${d})`).run(id, visit, SVC[key], status);
}
/**
 * «Проба взята» строк ids: на экране и на этикетке — время браузера (секунда browser), момент
 * забора — штамп сервера: закреплённый (секунда server) или, без него, сам триггер мигр. 308 («сейчас»).
 */
function collect(db, ids, { server = null, browser = null } = {}) {
  const shown = browser == null ? NOW : AT(browser);
  db.exec(`UPDATE visit_services SET status = 'collected', sample_collected_at = ${shown}${server == null ? '' : ', lab_drawn_at = ' + AT(server)}
            WHERE id IN (${ids.map(Number).join(',')})`);
}
/** Оплатили (статус вошёл в статусы забора): «отпущена в лабораторию» — закреплённая секунда или сам триггер. */
function pay(db, id, { at = null } = {}) {
  db.exec(`UPDATE visit_services SET status = 'queued'${at == null ? '' : ', lab_ready_at = ' + AT(at)} WHERE id = ${Number(id)}`);
}
/** Значения строки записаны в секунду sec (первый результат — момент забора строки). */
const resultsAt = (db, id, sec) => db.exec(`UPDATE lab_results SET created_at = ${AT(sec)} WHERE visit_service_id = ${Number(id)}`);

/** Строки экрана лаборатории; дни — местные дни SQLite; полный момент создания и первый результат — поздний забор. */
const screenRows = (db) => db.prepare(`SELECT vs.id, vs.visit_id, vs.status, vs.service_id, vs.sample_collected_at, vs.sync_origin,
    vs.lab_drawn_at, vs.lab_ready_at, vs.lab_swapped_at,
    ${localDate('vs.created_at')} AS created_at, ${localDate('vs.scheduled_at')} AS scheduled_at, s.name, s.specimen, s.is_lab, s.tube_color,
    vs.created_at AS created_ts, (SELECT MIN(lr.created_at) FROM lab_results lr WHERE lr.visit_service_id = vs.id) AS first_result_at
  FROM visit_services vs JOIN services s ON s.id = vs.service_id ORDER BY vs.id DESC`).all()
  .map((r) => ({ ...r, services: { name: r.name, specimen: r.specimen, is_lab: r.is_lab, tube_color: r.tube_color } }));
/**
 * Этикетки дня — как их печатает карточка (laboratory.js cardLabels): все строки ключа пациента и здания.
 * Ревью R7 (F3) — и модели приборов (lab_devices.profile, profileOf), как у карточки и приёма.
 */
function card(db, lineId) {
  const t = today(db);
  const profiles = new Map(db.prepare("SELECT id, profile FROM lab_devices WHERE COALESCE(profile, '') <> ''").all().map((d) => [d.id, d.profile]));
  const patientMap = Object.fromEntries(db.prepare(`SELECT id, ${localDate('visit_date')} AS visit_date, patient_id FROM visits`).all()
    .map((v) => [v.id, { visit_date: v.visit_date, patient: { id: v.patient_id } }]));
  const rows = screenRows(db);
  const key = patientDayKey(rows.find((r) => r.id === lineId), patientMap, t);
  // skipIds — как у карточки: «услуга возвращена» (rpc refunded_lines — refundedOpenLineIds).
  const days = dayLabels(rows.filter((r) => patientDayKey(r, patientMap, t) === key), {
    deviceByService: tubeDeviceMap(db.prepare('SELECT id, service_id, device_id, active FROM lab_panels').all()),
    skipIds: new Set(refundedOpenLineIds(db, rows.map((r) => r.id))),
    visitDateOf: (r) => (patientMap[r.visit_id] || {}).visit_date || null, today: t,
    createdAtOf: (r) => r.created_ts, drawnAtOf: (r) => drawnAt(r, r.first_result_at),
    profileOf: (id) => profiles.get(Number(id)) || null,
  });
  return { days, day: days.find((d) => d.rowIds.includes(lineId)) };
}
const ownOf = (day) => day.own.map((o) => [o.code, o.why, o.rowIds]);

// ═══ Находка 1 — второй забор дня на тот же прибор ═══════════════════════════════
test('R5 P1a: утром ОАК (визит 20) взят, не прогнан; днём «Ретикулоциты» (визит 21) — свой номер; дневная пробирка утренний ОАК не трогает, утренняя — дневные ретикулоциты', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { status: 'collected', at: 1, drawn: 2 });
  line(db, 102, 21, 'ret', { at: 3 });
  const { days, day } = card(db, 102);
  assert.deepEqual([day.code, day.copies, ownOf(day), lineLabelCode(101, days), lineLabelCode(102, days)],
    ['90000101', 1, [['00000102', 'later', [102]]], '90000101', '00000102'], 'днём — своя этикетка; номер дня — утренней пробирке');
  assert.deepEqual([wl(db, day.code, 3).codes, wl(db, day.code, 3).lineIds], [['WBC', 'HGB'], [101]], 'вопрос по номеру дня — только утренний ОАК');
  assert.deepEqual([wl(db, '00000102', 3).codes, wl(db, '00000102', 3).lineIds], [['RET'], [102]], 'вопрос по своей этикетке — только RET');
  // Дневную пробирку прогнали первой (режим ОАК + RET):
  bc(db, '00000102', [['6690-2^WBC^LN', '11.90'], ['718-7^HGB^LN', '118'], ['RET', '1.5']]);
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{}, { 'Ретикулоциты': '1.5' }], 'утренний ОАК не получил дневную кровь');
  // Потом утреннюю:
  bc(db, day.code, [['6690-2^WBC^LN', '7.25'], ['718-7^HGB^LN', '140'], ['RET', '1.1']]);
  // Ревью R6 (находка 5, D-R6-4) — было: applied, RET утренней пробирки — молча «не использованы», лоток пуст.
  // Теперь — утро записано, а RET — пометка у строки позднего забора и лоток («Привязать», если его делали отсюда).
  assert.equal(lastRow(db).status, 'unmapped', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.5' }],
    'номер дня — в утренний ОАК; RET утренней пробирки дневные ретикулоциты не переписал');
  assert.ok(String(lastRow(db).detail).includes('«Ретикулоциты»: анализ назначен после забора пробирки'), said(db));
  assert.equal(tray(db).length, 1);
  db.close();
});

test('R5 P1b: утренний ОАК набран руками (черновик); дневные «Ретикулоциты» — своя этикетка; набранное цело', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { status: 'resulted', at: 1 });
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value, source, created_at) VALUES
             (101, 'Лейкоциты', '7.25', 'manual', ${AT(2)}), (101, 'Гемоглобин', '140', 'manual', ${AT(2)})`);
  line(db, 102, 21, 'ret', { at: 3 });
  const { days, day } = card(db, 102);
  assert.deepEqual([ownOf(day), lineLabelCode(102, days)], [[['00000102', 'later', [102]]], '00000102'], 'забор — по первому результату: днём — отдельная пробирка');
  bc(db, '00000102', [['6690-2^WBC^LN', '11.90'], ['718-7^HGB^LN', '118'], ['RET', '1.5']]);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.5' }], 'набранный руками ОАК не заменён');
  db.close();
});

test('R5 P1c: утром «Биохимия» взята, не прогнана; днём «Липидограмма» (визит 21) — свой номер; дневная сыворотка утро не трогает; список дня — две записи', () => {
  const db = clinic();
  line(db, 101, 20, 'bio', { status: 'collected', at: 1, drawn: 2 });
  line(db, 102, 21, 'lip', { at: 3 });
  const { day } = card(db, 102);
  assert.deepEqual([day.code, day.copies, day.labelTests, ownOf(day)], ['90000101', 1, ['Биохимия'], [['00000102', 'later', [102]]]]);
  assert.deepEqual([wl(db, day.code, 1).codes, wl(db, day.code, 1).lineIds], [['GLU', 'CREA'], [101]]);
  assert.deepEqual([wl(db, '00000102', 1).codes, wl(db, '00000102', 1).lineIds], [['CHOL'], [102]]);
  assert.deepEqual(dayList(db, db.prepare('SELECT * FROM lab_devices WHERE id = 1').get()).samples.map((s) => [s.number, s.codes]),
    [['90000101', ['GLU', 'CREA']], ['00000102', ['CHOL']]], 'список дня BS-200: номер дня — без позднего забора; поздний — своим номером');
  for (const [c, v] of [['GLU', '9.9'], ['CREA', '120'], ['CHOL', '4.2']]) bs(db, '00000102', c, v);   // дневную — первой
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{}, { 'Холестерин': '4.2' }], 'утренняя «Биохимия» не получила дневную сыворотку');
  for (const [c, v] of [['GLU', '5.1'], ['CREA', '80'], ['CHOL', '6.6']]) bs(db, day.code, c, v);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Глюкоза': '5.1', 'Креатинин': '80' }, { 'Холестерин': '4.2' }], 'номер дня — утро; CHOL утра в дневную строку не лёг');
  db.close();
});

test('R5 P2a: «Биохимия» утром посчитана; днём «Глюкоза» (визит 21) — свой номер, GLU ложится в неё одну', () => {
  const db = clinic();
  line(db, 101, 20, 'bio', { at: 1 });
  bs(db, '90000101', 'GLU', '5.1'); bs(db, '90000101', 'CREA', '80');
  assert.equal(lastRow(db).status, 'applied', said(db));
  resultsAt(db, 101, 2);
  line(db, 102, 21, 'glu', { at: 3 });
  const { day } = card(db, 102);
  assert.deepEqual(ownOf(day), [['00000102', 'later', [102]]]);
  assert.deepEqual([wl(db, '00000102', 1).codes, wl(db, '00000102', 1).lineIds], [['GLU'], [102]]);
  bs(db, '00000102', 'GLU', '6.6');
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Глюкоза': '5.1', 'Креатинин': '80' }, { 'Глюкоза': '6.6' }]);
  db.close();
});

test('R5 P2b: ОАК утром посчитан; днём «Гемоглобин» (визит 21) — свой номер, HGB ложится в него, утро цело', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { at: 1 });
  bc(db, '90000101');
  assert.equal(lastRow(db).status, 'applied', said(db));
  resultsAt(db, 101, 2);
  line(db, 102, 21, 'hgb', { at: 3 });
  const { day } = card(db, 102);
  assert.deepEqual(ownOf(day), [['00000102', 'later', [102]]]);
  bc(db, '00000102', [['6690-2^WBC^LN', '11.90'], ['718-7^HGB^LN', '118']]);
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Гемоглобин': '118' }]);
  db.close();
});

// ═══ Находка 2 — своя этикетка: соседи пробирки с пустым «Материалом» и из другого визита ═══
test('R5 P3: вечером повторный ОАК + «Ретикулоциты» без «Материала» (визит 21) — одна пробирка позднего забора, своя этикетка пишет и RET', () => {
  const db = clinic({ retSpecimen: '' });
  line(db, 101, 20, 'cbc', { at: 1 });
  bc(db, '90000101');
  resultsAt(db, 101, 2);
  line(db, 102, 21, 'cbc', { at: 3 }); line(db, 103, 21, 'ret', { at: 3 });
  const { days, day } = card(db, 102);
  assert.deepEqual([ownOf(day), lineLabelCode(102, days), lineLabelCode(103, days)], [[['00000102', 'later', [102, 103]]], '00000102', '00000102']);
  const w = wl(db, '00000102', 3);
  assert.deepEqual([w.codes, w.lineIds], [['WBC', 'HGB', 'RET'], [102, 103]]);
  bc(db, '00000102', [['6690-2^WBC^LN', '11.90'], ['718-7^HGB^LN', '118'], ['RET', '1.5']]);
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 102), blank(db, 103)],
    [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Лейкоциты': '11.90', 'Гемоглобин': '118' }, { 'Ретикулоциты': '1.5' }]);
  assert.equal(tray(db).length, 0);
  db.close();
});

// Этикетка — своя (значок строки печатает её номер); номер строки 3.21 RET другого визита ведёт к той же пробирке.
for (const label of ['00000102', '00000103']) {
  test(`R5 P15 (${label}): вечером повторный ОАК (визит 21) + «Ретикулоциты» (визит 22) — одна пробирка через визиты; своя этикетка пишет обе`, () => {
    const db = clinic();
    line(db, 101, 20, 'cbc', { at: 1 });
    bc(db, '90000101');
    resultsAt(db, 101, 2);
    line(db, 102, 21, 'cbc', { at: 3 }); line(db, 103, 22, 'ret', { at: 3 });
    const { days, day } = card(db, 102);
    assert.deepEqual([ownOf(day), lineLabelCode(103, days)], [[['00000102', 'later', [102, 103]]], '00000102']);
    bc(db, label, [['6690-2^WBC^LN', '11.90'], ['718-7^HGB^LN', '118'], ['RET', '1.5']]);
    assert.equal(lastRow(db).status, 'applied', said(db));
    assert.deepEqual([blank(db, 101), blank(db, 102), blank(db, 103)],
      [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Лейкоциты': '11.90', 'Гемоглобин': '118' }, { 'Ретикулоциты': '1.5' }], 'RET другого визита записан, утро цело');
    assert.equal(tray(db).length, 0);
    db.close();
  });
}

test('R5: своя этикетка — два открытых ОАК одной пробирки позднего забора: общий код не пишется никуда, «неоднозначно» называет пробирку пациента', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { at: 1 });
  bc(db, '90000101');
  resultsAt(db, 101, 2);
  line(db, 102, 21, 'cbc', { at: 3 }); line(db, 103, 22, 'cbc', { at: 3 });
  bc(db, '00000102');
  const m = lastRow(db);
  assert.equal(m.status, 'unmatched', m.detail);
  assert.match(m.detail, /своя этикетка пробирки пациента \(отдельный забор\)/);
  assert.deepEqual([blank(db, 102), blank(db, 103)], [{}, {}]);
  db.close();
});

// ═══ Находка 5 — своя этикетка позднего забора и после «Проба взята» ═══════════
for (const morning of ['resulted', 'collected']) {
  test(`R5 P6 (${morning}): утренний ОАК (${morning}); дневной ОАК (визит 21) отметили «Проба взята» и печатают — свой номер остаётся; приём по нему — в дневной`, () => {
    const db = clinic();
    if (morning === 'resulted') {
      line(db, 101, 20, 'cbc', { at: 1 });
      bc(db, '90000101');
      resultsAt(db, 101, 2);
    } else {
      line(db, 101, 20, 'cbc', { status: 'collected', at: 1, drawn: 2 });
    }
    line(db, 102, 21, 'cbc', { at: 3 });
    const before = card(db, 102);
    collect(db, [102], { server: 4, browser: 4 });
    const { days, day } = card(db, 102);
    assert.deepEqual([ownOf(day), lineLabelCode(102, days), lineLabelCode(101, days)], [[['00000102', 'later', [102]]], '00000102', '90000101']);
    assert.deepEqual(ownOf(before.day), ownOf(day), 'группа позднего забора не меняется от «Проба взята»');
    assert.deepEqual([wl(db, '00000102', 3).codes, wl(db, '00000102', 3).lineIds], [['WBC', 'HGB'], [102]]);
    bc(db, '00000102', [['6690-2^WBC^LN', '11.90'], ['718-7^HGB^LN', '118']]);
    assert.equal(lastRow(db).status, 'applied', said(db));
    assert.deepEqual([blank(db, 101), blank(db, 102)],
      [morning === 'resulted' ? { 'Лейкоциты': '7.25', 'Гемоглобин': '140' } : {}, { 'Лейкоциты': '11.90', 'Гемоглобин': '118' }]);
    db.close();
  });
}

// ═══ Находки 3 и 6 — долгий визит: новейшие строки, не старейшие ═══════════════
/** Стационарный визит 20 начат 20 дней назад: count выданных строк «Глюкоза» за прошлые дни. */
function longStay(db, count) {
  db.exec(`UPDATE visits SET visit_date = ${DAYS_AGO(20)} WHERE id = 20`);
  for (let i = 1; i <= count; i++) line(db, i, 20, 'glu', { status: 'completed', created: DAYS_AGO(20 - (i % 15)) });
}
for (const count of [100, 98]) {
  test(`R5 P4 (${count} старых строк визита): повторный ОАК вечером + «Ретикулоциты» — своя этикетка пишет обе`, () => {
    const db = clinic();
    longStay(db, count);
    line(db, 1001, 20, 'cbc', { at: 1 });
    bc(db, '90001001');
    assert.equal(lastRow(db).status, 'applied', said(db));
    resultsAt(db, 1001, 2);
    line(db, 1002, 20, 'cbc', { at: 3 }); line(db, 1003, 20, 'ret', { at: 3 });
    const { day } = card(db, 1002);
    assert.deepEqual(ownOf(day), [['00001002', 'later', [1002, 1003]]]);
    bc(db, '00001002', [['6690-2^WBC^LN', '11.90'], ['718-7^HGB^LN', '118'], ['RET', '1.5']]);
    assert.deepEqual([blank(db, 1002), blank(db, 1003)], [{ 'Лейкоциты': '11.90', 'Гемоглобин': '118' }, { 'Ретикулоциты': '1.5' }]);
    db.close();
  });

  test(`R5 находка 3 (${count} старых строк визита): старая этикетка строки 3.21 ОАК — сосед той же пробирки («Ретикулоциты») сегодня найден`, () => {
    const db = clinic();
    longStay(db, count);
    line(db, 1001, 20, 'cbc', { at: 1 }); line(db, 1002, 20, 'ret', { at: 1 });
    bc(db, '00001001', [...CBC, ['RET', '1.5']]);
    assert.equal(lastRow(db).status, 'applied', said(db));
    assert.deepEqual([blank(db, 1001), blank(db, 1002)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.5' }],
      'siblingSides — новейшие строки визита (было: 100 старейших, сегодняшний сосед не виден)');
    db.close();
  });

  test(`R5 P5 (${count} старых строк визита): строку-ключ номера дня удалили — ОАК того же дня найден`, () => {
    const db = clinic();
    longStay(db, count);
    line(db, 1001, 20, 'bio', { at: 1 }); line(db, 1002, 20, 'cbc', { at: 1 });
    const { day } = card(db, 1002);
    assert.equal(day.code, '90001001');
    db.exec('DELETE FROM visit_services WHERE id = 1001');   // строку сняли после того, как этикетку наклеили
    bc(db, day.code);
    assert.equal(lastRow(db).status, 'applied', said(db));
    assert.deepEqual(blank(db, 1002), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, 'goneDayKey — новейшие строки визита');
    db.close();
  });
}

// ═══ Контроль: один забор — место анализа в списке по-прежнему ничего не решает ═══
test('R5 P7: коагулограмма, RET (визит 20), биохимия, ОАК последним (визит 21) — одно сообщение BC-780 пишет ОАК и RET', () => {
  const db = clinic();
  line(db, 101, 20, 'coag'); line(db, 102, 20, 'ret'); line(db, 103, 21, 'bio'); line(db, 104, 21, 'cbc');
  const { day } = card(db, 104);
  assert.deepEqual([day.code, day.own, day.copies], ['90000101', [], 1]);
  bc(db, day.code, [...CBC, ['RET', '1.5']]);
  assert.deepEqual([blank(db, 102), blank(db, 104)], [{ 'Ретикулоциты': '1.5' }, { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }]);
  assert.equal(tray(db).length, 0);
  db.close();
});

test('R5 P8: LIS Proxy BC-780 (по одному значению) — коагулограмма, биохимия (визит 20), RET, ОАК последним (визит 21): всё легло, лоток пуст', () => {
  const db = freshDb();
  db.exec(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out)
             VALUES (1, 'BS-200', 'mindray-bs-200', 'mllp', '10.0.0.40', NULL, 1, 0, 1, 1, 1);
           INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
             (7, 'Пробный Пётр Тестович', 'Пробный', 'Пётр', 'Тестович', '1980-01-01', 'male');
           INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES (20, 7, ${NOW}, 'arrived', NULL), (21, 7, ${NOW}, 'arrived', NULL);
           INSERT INTO services (id, name, is_lab, specimen) VALUES (40, 'Коагулограмма', 1, 'Плазма'), (41, 'Общий анализ крови', 1, 'Кровь'),
             (42, 'Биохимия', 1, 'Сыворотка'), (46, 'Ретикулоциты', 1, '');`);
  addProxyDevice(db, { id: 3, name: 'bc780x', label: 'LABPC', profile: 'mindray-bc-780' });
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 42, serviceId: 42, deviceId: 1, name: 'Биохимия', lines: [['GLU', 'Глюкоза', 'GLU']] });
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 3, name: 'Ретикулоциты', lines: [['RET', 'Ретикулоциты', 'RET']] });
  line(db, 101, 20, 'coag'); line(db, 102, 20, 'bio'); line(db, 103, 21, 'ret'); line(db, 104, 21, 'cbc');
  const { day } = card(db, 104);
  for (const [code, res] of [['WBC', '7.25'], ['MCV', '88'], ['HGB', '140'], ['RET', '1.5']]) {
    const body = { method: 'apiResultSave', lisResult: { name: 'bc780x', host: 'LABPC', barcode: day.code, code, R: { res, unit: '', norms: '', flag: '' } } };
    const id = journalProxyRequest(db, { peer: '127.0.0.1', body: 'x', method: 'apiResultSave' });
    handleProxyRequest(db, { id, peer: '127.0.0.1', body });
  }
  assert.deepEqual([blank(db, 104), blank(db, 103)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.5' }]);
  assert.equal(tray(db).length, 0);
  db.close();
});

test('R5 P10: список дня BC-780 — коагулограмма, биохимия (визит 20), ОАК последним (визит 21): одна запись, номер — номер карточки', () => {
  const db = clinic();
  line(db, 101, 20, 'coag'); line(db, 102, 20, 'bio'); line(db, 103, 21, 'cbc');
  const { day } = card(db, 103);
  assert.deepEqual(dayList(db, db.prepare('SELECT * FROM lab_devices WHERE id = 3').get()).samples.map((s) => [s.number, s.codes]),
    [[day.code, ['WBC', 'HGB']]]);
  db.close();
});

test('R5 P11, P12: этикетка LAB- и номер строки 3.21 первой строки визита (коагулограмма), ОАК последним — ОАК записан; номер строки самого ОАК — и биохимия по пробирке визита', () => {
  for (const label of ['LAB-000101', '00000101']) {
    const db = clinic();
    line(db, 101, 20, 'coag'); line(db, 102, 20, 'bio'); line(db, 103, 20, 'cbc');
    bc(db, label);
    assert.deepEqual(blank(db, 103), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, label);
    db.close();
  }
  const db = clinic();
  line(db, 101, 20, 'coag'); line(db, 102, 20, 'bio'); line(db, 103, 20, 'cbc');
  bc(db, '00000103');
  bs(db, '00000103', 'GLU', '5.1'); bs(db, '00000103', 'CREA', '80');
  assert.deepEqual([blank(db, 102), blank(db, 103)], [{ 'Глюкоза': '5.1', 'Креатинин': '80' }, { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }]);
  db.close();
});

test('R5 P13: ОАК (визит 21) пришёл половиной (только WBC) — повторный прогон по номеру дня дописывает HGB, лоток пуст', () => {
  const db = clinic();
  line(db, 101, 20, 'bio'); line(db, 102, 21, 'cbc', { status: 'collected', drawn: 1 });
  const { day } = card(db, 102);
  bc(db, day.code, [['6690-2^WBC^LN', '7.25']]);
  bc(db, day.code, CBC);
  assert.deepEqual(blank(db, 102), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' });
  assert.equal(tray(db).length, 0);
  db.close();
});

test('R5 P14: ОАК (визит 21) не оплачен, когда этикетку печатали; оплатили — номер дня всё равно пишет ОАК', () => {
  const db = clinic();
  line(db, 101, 20, 'bio'); line(db, 102, 21, 'cbc', { status: 'added' });
  const { day } = card(db, 101);
  bc(db, day.code);
  db.exec("UPDATE visit_services SET status = 'queued' WHERE id = 102");
  bc(db, day.code);
  assert.deepEqual(blank(db, 102), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' });
  db.close();
});

test('R5 P2c: «Биохимия» утром посчитана; днём «Липидограмма» — CHOL по своей этикетке ложится в неё', () => {
  const db = clinic();
  line(db, 101, 20, 'bio', { at: 1 });
  bs(db, '90000101', 'GLU', '5.1'); bs(db, '90000101', 'CREA', '80');
  resultsAt(db, 101, 2);
  line(db, 102, 21, 'lip', { at: 3 });
  const { days } = card(db, 102);
  const printed = lineLabelCode(102, days);
  assert.equal(printed, '00000102');
  bs(db, printed, 'CHOL', '4.2');
  assert.deepEqual(blank(db, 102), { 'Холестерин': '4.2' });
  db.close();
});

// ═══ LAB_LABEL_COPIES_V1 — копии номера дня по цветам пробирок ═════════════════════
test('LAB_LABEL_COPIES_V1: копии номера дня — разные цвета пробирок строк номера; строки без цвета — один цвет; поздний забор — своя этикетка, не копия', () => {
  const db = clinic({ colours: { cbc: 'lavender', bio: 'gold', hgb: 'lavender' } });
  line(db, 101, 20, 'coag', { at: 1 }); line(db, 102, 20, 'cbc', { at: 1 }); line(db, 103, 21, 'bio', { at: 1 }); line(db, 104, 21, 'lip', { at: 1 });
  assert.deepEqual([card(db, 101).day.code, card(db, 101).day.copies], ['90000101', 3], 'сиреневая + золотая + без цвета (коагулограмма) — 3; липидограмма без цвета — тот же «без цвета»');
  collect(db, [102], { server: 2, browser: 2 });
  line(db, 105, 21, 'hgb', { at: 3 });   // днём «Гемоглобин» на BC-780 — поздний забор
  const { day } = card(db, 105);
  assert.deepEqual([day.code, day.copies, ownOf(day)], ['90000101', 3, [['00000105', 'later', [105]]]]);
  db.close();
});

// LAB_LABEL_COPIES_V1 — копии считает цвет, а не «пробирка» правил: у «Ретикулоцитов» без «Материала»
// правила заводят отдельную пробирку (материал другой), но цвет у неё тот же сиреневый, что у ОАК, —
// в жизни это одна пробирка ЭДТА. Прежний счёт (копия на пробирку правил) давал бы две.
test('LAB_LABEL_COPIES_V1: «Ретикулоциты» без «Материала» в сиреневой пробирке ОАК — одна копия, не две', () => {
  const db = clinic({ retSpecimen: '', colours: { cbc: 'lavender', ret: 'lavender' } });
  line(db, 101, 20, 'cbc', { at: 1 }); line(db, 102, 21, 'ret', { at: 1 });
  const { day } = card(db, 101);
  assert.deepEqual([day.code, day.rowIds, day.tubes.length, day.copies, ownOf(day)], ['90000101', [101, 102], 2, 1, []],
    'две пробирки правил (материал «Кровь» и пустой), один цвет — одна копия, своих этикеток нет');
  db.close();
});

// ═══ Ревью R6 (решения 2026-12-24, D-R6-1…5) ═══════════════════════════════════════════════════
const PM = [['6690-2^WBC^LN', '11.90'], ['718-7^HGB^LN', '118'], ['RET', '1.5']];   // дневная пробирка

/** Проба R6 A/A2: утренний ОАК взят; днём «Ретикулоциты» (визит 21) и «Гемоглобин» (визит 22) — одна поздняя пробирка 00000102. */
function lateTube() {
  const db = clinic();
  line(db, 101, 20, 'cbc', { status: 'collected', at: 1, drawn: 2 });
  line(db, 102, 21, 'ret', { at: 3 });
  line(db, 103, 22, 'hgb', { at: 4 });
  assert.deepEqual(ownOf(card(db, 103).day), [['00000102', 'later', [102, 103]]], 'напечатано: одна поздняя пробирка 00000102 — RET и HGB');
  return db;
}

test('R6 A (находка 3): номер позднего забора на пробирке, «Ретикулоциты» потом отменили — номер 00000102 ведёт к пробирке: «Гемоглобин» записан, утро цело; новая печать — 00000103, и он тоже работает', () => {
  for (const label of ['00000102', '00000103']) {
    const db = lateTube();
    db.exec(`UPDATE visit_services SET status = 'cancelled' WHERE id = 102`);   // кассир отменил «Ретикулоциты»
    assert.deepEqual(ownOf(card(db, 103).day), [['00000103', 'later', [103]]], 'отменённую строку карточка не читает — номер группы новый (D-R6-3)');
    bc(db, label, PM);
    assert.deepEqual([blank(db, 103), blank(db, 101), blank(db, 102)], [{ 'Гемоглобин': '118' }, {}, {}], label + ': ' + said(db));
    assert.equal(tray(db).length, 0, label + ': ' + said(db));
    db.close();
  }
});

test('R6 A2 (находка 3): номер позднего забора на пробирке, «Ретикулоциты» вернули (без результата) — номер прежний 00000102 и при новой печати, «Гемоглобин» записан, в возвращённую не пишется', () => {
  const db = lateTube();
  db.exec(`INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 102, 1)`);
  assert.deepEqual(ownOf(card(db, 103).day), [['00000102', 'later', [103]]], 'возвращённая — в номере группы (повторная печать — тот же номер), на этикетке — нет');
  bc(db, '00000102', PM);
  assert.deepEqual([blank(db, 103), blank(db, 102), blank(db, 101)], [{ 'Гемоглобин': '118' }, {}, {}], said(db));
  db.close();
});

test('R6 (находка 3): утренний ОАК вернули после забора — его забор не пропал: «Ретикулоциты» днём — по-прежнему поздний забор, номер 00000102, пишется', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { status: 'collected', at: 1, drawn: 2 });
  line(db, 102, 21, 'ret', { at: 3 });
  assert.deepEqual(ownOf(card(db, 102).day), [['00000102', 'later', [102]]]);
  db.exec(`INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 101, 1)`);
  const { day } = card(db, 102);
  assert.deepEqual([day.code, ownOf(day)], ['90000102', [['00000102', 'later', [102]]]], 'возврат утренней строки сдвинул группы');
  bc(db, '00000102', [['RET', '1.5']]);
  assert.deepEqual(blank(db, 102), { 'Ретикулоциты': '1.5' }, said(db));
  db.close();
});

test('R6 B (находка 4): ОАК посчитан без «Проба взята»; «Ретикулоциты» позже — своя этикетка; потом «Собрать образец» на ОАК — группа та же, дневная пробирка утро не трогает', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { at: 1 });
  bc(db, '90000101');
  assert.equal(lastRow(db).status, 'applied', said(db));
  resultsAt(db, 101, 2);
  line(db, 102, 20, 'ret', { at: 3 });
  assert.deepEqual(ownOf(card(db, 102).day), [['00000102', 'later', [102]]], 'напечатано: 00000102 — «Ретикулоциты»');
  collect(db, [101], { browser: 5 });   // wsCollect: «Собрать образец» — штамп ставит сам триггер, «сейчас»
  const after = card(db, 102);
  assert.deepEqual([ownOf(after.day), lineLabelCode(102, after.days)], [[['00000102', 'later', [102]]], '00000102'], 'момент забора сдвинулся на «Собрать образец»');
  const w = wl(db, '00000102', 3);
  assert.deepEqual([w.codes, w.lineIds], [['RET'], [102]]);
  bc(db, '00000102', PM);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.5' }], said(db));
  db.close();
});

test('R6 C (находка 2): часы ПК лаборатории отстают на 2 минуты; ОАК и «Ретикулоциты», одна этикетка дня; «Проба взята» обоим — номер дня по-прежнему кормит оба', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { at: 200 });
  line(db, 102, 20, 'ret', { at: 230 });
  assert.deepEqual([card(db, 101).day.code, card(db, 101).day.copies, ownOf(card(db, 101).day)], ['90000101', 1, []]);
  collect(db, [101, 102], { browser: 140 });   // браузер: 140 с (на 2 минуты раньше); штамп — триггер, часы сервера
  assert.deepEqual([card(db, 101).day.code, ownOf(card(db, 101).day)], ['90000101', []], 'отметка браузера сделала обе строки поздними');
  bc(db, '90000101', [['6690-2^WBC^LN', '7.25'], ['718-7^HGB^LN', '140'], ['RET', '1.1']]);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.1' }], said(db));
  assert.equal(tray(db).length, 0, said(db));
  db.close();
});

test('R6 C2 (находка 2): отметка браузера — между созданиями двух строк — «Ретикулоциты» не теряются', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { at: 200 });
  line(db, 102, 20, 'ret', { at: 230 });
  collect(db, [101, 102], { browser: 215 });
  assert.deepEqual(ownOf(card(db, 101).day), []);
  bc(db, '90000101', [['6690-2^WBC^LN', '7.25'], ['718-7^HGB^LN', '140'], ['RET', '1.1']]);
  assert.deepEqual(blank(db, 102), { 'Ретикулоциты': '1.1' }, said(db));
  assert.equal(tray(db).length, 0, said(db));
  db.close();
});

test('R6 D (находка 1): «Ретикулоциты» завели до утреннего забора, оплатили днём — поздний забор: своя этикетка, дневная пробирка утренний ОАК не трогает', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { status: 'collected', at: 100, drawn: 200 });
  line(db, 102, 20, 'ret', { status: 'added', at: 50 });
  pay(db, 102);   // оплачено днём — «отпущена в лабораторию» ставит сам триггер, «сейчас»
  const { day } = card(db, 102);
  assert.deepEqual([day.code, day.copies, ownOf(day)], ['90000101', 1, [['00000102', 'later', [102]]]]);
  bc(db, '00000102', PM);   // дневная пробирка
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{}, { 'Ретикулоциты': '1.5' }], said(db));
  db.close();
});

test('R6 (D-R6-2): оплатили ДО утреннего забора — номер дня, как прежде; взята вместе с первой пробиркой — номер дня, даже если оплату потом переоформили', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { status: 'added', at: 1 });
  line(db, 102, 20, 'ret', { status: 'added', at: 1 });
  pay(db, 101, { at: 2 }); pay(db, 102, { at: 3 });
  collect(db, [101, 102], { server: 5, browser: 5 });
  assert.deepEqual(ownOf(card(db, 102).day), [], 'оплаченные до забора — одна пробирка номера дня');
  // Оплату «Ретикулоцитов» сняли и провели снова днём — пробирка уже взята вместе с ОАК.
  db.exec(`UPDATE visit_services SET status = 'added' WHERE id = 102`);
  pay(db, 102, { at: 9 });
  db.exec(`UPDATE visit_services SET status = 'collected' WHERE id = 102`);
  assert.deepEqual(ownOf(card(db, 102).day), [], 'взятая с утренней пробиркой стала поздним забором');
  bc(db, '90000101', [['6690-2^WBC^LN', '7.25'], ['718-7^HGB^LN', '140'], ['RET', '1.1']]);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.1' }], said(db));
  db.close();
});

test('R6 (находка 5, D-R6-4): код позднего забора пришёл по номеру дня — не «не использованы» молча: утро записано, «Ретикулоциты» — пометка и «Привязать»', () => {
  const db = clinic();
  line(db, 101, 20, 'cbc', { status: 'collected', at: 1, drawn: 2 });
  line(db, 102, 21, 'ret', { at: 3 });
  assert.deepEqual(ownOf(card(db, 102).day), [['00000102', 'later', [102]]]);
  const w = wl(db, '90000101', 3);
  assert.deepEqual([w.codes, w.lineIds], [['WBC', 'HGB'], [101]], 'вопрос по номеру дня — без кодов позднего забора');
  bc(db, '90000101', [['6690-2^WBC^LN', '7.25'], ['718-7^HGB^LN', '140'], ['RET', '1.1']]);
  const m = lastRow(db);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, {}], said(db));
  assert.equal(m.status, 'unmapped', 'код позднего забора — молча: ' + said(db));
  assert.ok(String(m.detail).includes('«Ретикулоциты»: анализ назначен после забора пробирки — у него своя этикетка; если его делали из этой пробирки — «Привязать»'), said(db));
  assert.ok(!/не использованы[^;]*RET/.test(String(m.detail)), 'RET — ещё и в «не использованы»: ' + said(db));
  assert.equal(tray(db).length, 1);
  db.close();
});

test('R6 (находка 6, D-R6-5): своя этикетка позднего забора — копий по цветам пробирок группы (липидограмма — золотая, глюкоза — серая: две), без цвета — одна', () => {
  const db = clinic({ colours: { bio: 'gold', lip: 'gold', glu: 'grey' } });
  line(db, 101, 20, 'bio', { status: 'collected', at: 1, drawn: 2 });
  line(db, 102, 21, 'lip', { at: 3 });
  line(db, 103, 21, 'glu', { at: 4 });
  const own = card(db, 102).day.own.map((o) => [o.code, o.why, o.rowIds, o.copies]);
  assert.deepEqual(own, [['00000102', 'later', [102, 103], 2]]);
  db.close();
  const plain = lateTube();
  assert.deepEqual(card(plain, 103).day.own.map((o) => o.copies), [1], 'без цвета — одна копия');
  plain.close();
});

// ═══ Ревью R7 (2026-12-25) — строка стала другим заказом / пришла в день позже; два прибора одной модели ═══
// Пробы ревьюера R7 (F2, F2b, F2c, F3) — с ожиданием по правилу «при сомнении своя этикетка»:
// лишняя этикетка безвредна, общий номер кладёт дневную кровь в утренний заказ.
const CASHIER = { id: 9, role: 'cashier', full_name: 'Кассир' };
const REGISTRAR = { id: 7, role: 'registrar', full_name: 'Регистратор' };
const ADMIN = { id: 1, role: 'admin', full_name: 'Админ' };
/** Касса: пользователи, право «строки счёта», открытая смена; строки ids оплачены одним счётом визита 20. */
function cashDesk(db) {
  const us = db.prepare('INSERT INTO users (id, username, password_hash, role, full_name, is_doctor, is_active, extra_roles) VALUES (?,?,?,?,?,0,1,?)');
  us.run(1, 'adm', hashPassword('password1'), 'admin', 'Админ', '[]');
  us.run(7, 'reg', hashPassword('password1'), 'registrar', 'Регистратор', '[]');
  us.run(9, 'cash', hashPassword('password1'), 'cashier', 'Кассир', '[]');
  const row = db.prepare('SELECT permissions FROM role_permissions WHERE role = ?').get('cashier');
  const perms = row && row.permissions ? JSON.parse(row.permissions) : { sections: [], levels: {} };
  perms.grants = { ...(perms.grants || {}), 'cashier.lines': 'edit' };
  if (row) db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run(JSON.stringify(perms), 'cashier');
  else db.prepare('INSERT INTO role_permissions (role, permissions) VALUES (?, ?)').run('cashier', JSON.stringify(perms));
  openCashShift(db, { opening_float: 0 }, CASHIER);
  db.exec('UPDATE services SET price = 40000, active = 1');   // счёт берёт цену услуги
}
function payTogether(db, ids, readyAt) {
  const inv = createInvoiceForVisit(db, { visit_id: 20, visit_service_ids: ids }, REGISTRAR).invoice;
  recordPayment(db, { invoice_id: inv.id, amount: inv.total_amount, method: 'cash' }, CASHIER);
  db.exec(`UPDATE visit_services SET lab_ready_at = ${AT(readyAt)} WHERE id IN (${ids.join(',')})`);   // оплачено утром
}
const dayOf = (db, deviceId) => dayList(db, db.prepare('SELECT * FROM lab_devices WHERE id = ?').get(deviceId)).samples.map((s) => [s.number, s.codes]);

test('R7 F2: «Заменить услугу» в оплаченном счёте (Биохимия → Ретикулоциты) после утреннего забора ОАК — RET свой номер; список дня и приём согласны', () => {
  const db = clinic();
  cashDesk(db);
  line(db, 101, 20, 'cbc', { status: 'added', at: 60 });
  line(db, 102, 20, 'bio', { status: 'added', at: 60 });
  payTogether(db, [101, 102], 70);
  collect(db, [101], { server: 120, browser: 120 });
  assert.equal(card(db, 101).day.code, '90000101');
  bc(db, '90000101', CBC);
  resultsAt(db, 101, 130);
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, said(db));
  const r = RPC.cashier_line_swap_paid(db, { visit_service_id: 102, new_service_id: SVC.ret }, CASHIER);
  assert.ok(r && !r.error, JSON.stringify(r));
  const after = db.prepare('SELECT service_id, status, lab_swapped_at, lab_ready_at FROM visit_services WHERE id = 102').get();
  assert.equal(after.service_id, SVC.ret);
  const { day } = card(db, 102);
  assert.deepEqual([day.code, ownOf(day)], ['90000101', [['00000102', 'later', [102]]]], 'заменённая RET делит утренний номер: ' + JSON.stringify(after));
  assert.deepEqual([wl(db, '00000102', 3).codes, wl(db, '00000102', 3).lineIds], [['RET'], [102]]);
  assert.deepEqual(dayOf(db, 3), [['00000102', ['RET']]], 'список дня BC-780 (прогнанный ОАК — не в нём)');
});

test('R7 F2b: через настоящую замену — дневная пробирка RET (своя этикетка) прогнана раньше утренней: утренний ОАК — утренняя кровь, RET — дневная', () => {
  const db = clinic();
  cashDesk(db);
  line(db, 101, 20, 'cbc', { status: 'added', at: 60 });
  line(db, 102, 20, 'bio', { status: 'added', at: 60 });
  payTogether(db, [101, 102], 70);
  collect(db, [101], { server: 120, browser: 120 });   // утренняя пробирка ОАК взята, ещё не прогнана
  RPC.cashier_line_swap_paid(db, { visit_service_id: 102, new_service_id: SVC.ret }, CASHIER);
  const { day } = card(db, 102);
  assert.deepEqual([day.code, ownOf(day)], ['90000101', [['00000102', 'later', [102]]]]);
  bc(db, '00000102', [['6690-2^WBC^LN', '9.90'], ['718-7^HGB^LN', '99'], ['RET', '1.5']]);   // дневная — первой (режим ОАК + RET)
  assert.equal(lastRow(db).status, 'applied', said(db));
  bc(db, day.code, CBC);                                                                        // утренняя
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Ретикулоциты': '1.5' }], 'утренний ОАК получил дневную кровь');
});

test('R7 F2: замена неоплаченной отпущенной строки (change_unpaid_service) — тот же новый заказ; замена ДО забора прибора — номер дня, лишней этикетки нет', () => {
  const db = clinic();
  cashDesk(db);
  line(db, 101, 20, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  line(db, 102, 21, 'bio', { status: 'queued', at: 60 });   // отпущена в лабораторию без оплаты
  RPC.change_unpaid_service(db, { visit_service_id: 102, new_service_id: SVC.ret }, ADMIN);
  assert.equal(db.prepare('SELECT service_id FROM visit_services WHERE id = 102').get().service_id, SVC.ret);
  assert.deepEqual(ownOf(card(db, 102).day), [['00000102', 'later', [102]]]);
  // Заменили до того, как пробирку BC-780 взяли: строка — в утренней пробирке, номер дня.
  const early = clinic();
  cashDesk(early);
  line(early, 101, 20, 'cbc', { status: 'queued', at: 60 });
  line(early, 102, 21, 'bio', { status: 'queued', at: 60 });
  RPC.change_unpaid_service(early, { visit_service_id: 102, new_service_id: SVC.ret }, ADMIN);
  collect(early, [101, 102]);   // взяты вместе, «сейчас» (после замены)
  const d = card(early, 102).day;
  assert.deepEqual([d.code, ownOf(d)], ['90000101', []]);
  db.close(); early.close();
});

test('R7 F2: строку взяли утром ПРЕЖНИМ анализом, потом заменили — её утренний забор не ограничение: своя этикетка', () => {
  const db = clinic();
  cashDesk(db);
  line(db, 101, 20, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  line(db, 102, 21, 'bio', { status: 'queued', at: 60, drawn: 120 });   // отметка «Проба взята» есть, статус — ещё в очереди
  RPC.change_unpaid_service(db, { visit_service_id: 102, new_service_id: SVC.ret }, ADMIN);
  const { day } = card(db, 102);
  assert.deepEqual(ownOf(day), [['00000102', 'later', [102]]], 'утренняя пробирка биохимии — не пробирка RET: ' + JSON.stringify(day));
  assert.deepEqual(wl(db, '00000102', 3).lineIds, [102]);
  // Приём и список дня — то же правило (lab_swapped_at в их выборках): номер дня — только утренний ОАК.
  assert.deepEqual(wl(db, '90000101', 3).lineIds, [101], 'приём: RET в утренней пробирке');
  assert.deepEqual(dayOf(db, 3), [['90000101', ['WBC', 'HGB']], ['00000102', ['RET']]], 'список дня BC-780');
});

test('R7 F2c: запись на завтра (RET оплачена заранее) перенесли на сегодня после утреннего забора ОАК — RET свой номер; время внутри дня — без штампа', () => {
  const db = clinic();
  db.exec(`INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES
    (23, 7, strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime', '+1 day') || ' 10:00:00', 'utc'), 'scheduled', NULL)`);
  line(db, 102, 23, 'ret', { created: DAYS_AGO(2) });
  line(db, 101, 20, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  assert.deepEqual([card(db, 101).day.code, card(db, 101).day.rowIds], ['90000101', [101]], 'утром: только ОАК (запись — завтра)');
  db.exec(`UPDATE visits SET visit_date = ${NOW} WHERE id = 23`);   // calendar.js: пациент пришёл сегодня
  const { day } = card(db, 102);
  assert.deepEqual([day.code, ownOf(day)], ['90000101', [['00000102', 'later', [102]]]], 'перенесённая RET делит утренний номер');
  bc(db, '90000101', [['6690-2^WBC^LN', '9.90'], ['718-7^HGB^LN', '99'], ['RET', '1.5']]);   // дневная пробирка с номером дня — не пишет в RET
  assert.deepEqual(blank(db, 102), {}, said(db));
  // Время внутри того же дня (сегодня 16:00 → 17:00): день пациента прежний — назначена, как была.
  const same = clinic();
  same.exec(`INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES (23, 7, ${AT(57600)}, 'scheduled', NULL)`);
  line(same, 102, 23, 'ret', { at: 60 });
  line(same, 101, 20, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  same.exec(`UPDATE visits SET visit_date = ${AT(61200)} WHERE id = 23`);
  const d = card(same, 102).day;
  assert.deepEqual([d.code, ownOf(d), d.rowIds], ['90000101', [], [101, 102]], 'перенос времени внутри дня дал своя этикетку');
  db.close(); same.close();
});

test('R7 (класс F2c): объединение карт — визит второй карты вошёл в день пациента после его утреннего забора: свой номер', () => {
  const db = clinic();
  db.exec(`INSERT INTO patients (id, full_name, last_name, first_name, date_of_birth, gender) VALUES (8, 'Пробный Пётр', 'Пробный', 'Пётр', '1980-01-01', 'male');
           INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES (30, 8, ${NOW}, 'arrived', NULL);`);
  line(db, 101, 20, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  line(db, 102, 30, 'ret', { at: 60 });   // вторая карта того же человека, утром
  assert.deepEqual(card(db, 102).day.code, '90000102', 'до объединения — день второй карты');
  db.transaction(() => mergeRows(db, 7, 8))();
  assert.equal(db.prepare('SELECT patient_id FROM visits WHERE id = 30').get().patient_id, 7);
  assert.deepEqual(ownOf(card(db, 102).day), [['00000102', 'later', [102]]]);
});

test('R7 F3: два BC-780 (панели разнесены) — RET, назначенная после забора ОАК, свой номер; дневные анализы обоих приборов — одна пробирка', () => {
  const db = clinic();
  db.exec(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out)
             VALUES (5, 'BC-780 (2)', 'mindray-bc-780', 'mllp', '10.0.0.51', NULL, 1, 0, 1, 1, 1);
           UPDATE lab_panels SET device_id = 5 WHERE id = 46;
           UPDATE lab_panel_analytes SET device_code_confirmed_device_id = 5 WHERE panel_id = 46;`);
  line(db, 101, 20, 'cbc', { status: 'collected', at: 60, drawn: 120 });   // утренняя пробирка, ещё не прогнана
  line(db, 102, 21, 'ret', { at: 600 });                                   // RET — панель на № 5
  line(db, 103, 21, 'hgb', { at: 610 });                                   // HGB — № 3
  const { day } = card(db, 102);
  assert.deepEqual([day.code, ownOf(day)], ['90000101', [['00000102', 'later', [102, 103]]]], 'утренняя пробирка № 3 — не забор для RET на № 5');
  assert.deepEqual(wl(db, '90000101', 3).lineIds, [101], 'вопрос по номеру дня — только утренний ОАК');
  // Список дня (заказы прибору) — у каждого BC-780 панели обоих (та же модель, как у приёма); RET — со своей этикеткой.
  const both = [['90000101', ['WBC', 'HGB']], ['00000102', ['RET', 'HGB']]];
  assert.deepEqual([dayOf(db, 3), dayOf(db, 5)], [both, both], 'список дня каждого BC-780');
  // Дневная пробирка со своей этикеткой на № 3 (режим ОАК + RET): RET (панель № 5 — та же модель) и HGB.
  bc(db, '00000102', [['6690-2^WBC^LN', '9.90'], ['718-7^HGB^LN', '99'], ['RET', '1.5']]);
  assert.equal(lastRow(db).status, 'applied', said(db));
  assert.deepEqual([blank(db, 101), blank(db, 102), blank(db, 103)], [{}, { 'Ретикулоциты': '1.5' }, { 'Гемоглобин': '99' }], said(db));
  bc(db, '90000101', CBC);
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, said(db));
  // Без профиля у № 5 — прибор сам себе модель (и приём его не подменяет): как прежде.
  const plain = clinic();
  plain.exec(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out)
                VALUES (5, 'Анализатор', '', 'mllp', '10.0.0.51', NULL, 1, 0, 1, 0, 1);
              UPDATE lab_panels SET device_id = 5 WHERE id = 46;`);
  line(plain, 101, 20, 'cbc', { status: 'collected', at: 60, drawn: 120 });
  line(plain, 102, 21, 'ret', { at: 600 });
  assert.deepEqual(ownOf(card(plain, 102).day), []);
  db.close(); plain.close();
});
