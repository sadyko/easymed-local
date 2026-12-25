// LIS_TWO_WAY_V1 — список дня для прибора без сканера (DAY) и «только новые» (NEW).
import test from 'node:test';
import assert from 'node:assert/strict';
import { dayList } from './orders-day.js';
import { freshDb, bindPanel } from '../test-helpers/lisproxy-clinic.js';
import { today, localDate } from '../services/domain/day.js';

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
// LAB_LATER_DRAW_V1 — местное «сегодня, sec секунд после полуночи» в UTC: время строк и значений закреплено
// (всё — раньше «сейчас»); NOW там, где строку заводят ПОСЛЕ значений, меняло бы случай на смене секунды.
const AT = (sec) => `strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime'), '+${sec} seconds', 'utc')`;
// LAB_PATIENT_BARCODE_V1 (ревью P4b, G4) — карточка в тесте получает дни строк и «сегодня» из
// SQLite ('localtime' — пояс системы), как список дня (todayLabels): process.env.TZ на Windows
// двигает часы Node, но не SQLite, и вечером по UTC дни расходились.
const screenRows = (db, where = '') => db.prepare(`SELECT vs.id, vs.visit_id, vs.status, vs.service_id, vs.sample_collected_at, vs.sync_origin, vs.lab_drawn_at, vs.lab_ready_at,
    ${localDate('vs.created_at')} AS created_at, ${localDate('vs.scheduled_at')} AS scheduled_at, s.name, s.specimen, s.is_lab
  FROM visit_services vs JOIN services s ON s.id = vs.service_id ${where}`).all()
  .map((r) => ({ ...r, services: { name: r.name, specimen: r.specimen, is_lab: r.is_lab } }));
function clinic() {
  const db = freshDb();
  db.exec(`
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (1, 'Тестова Анна Сергеевна', 'Тестова', 'Анна', 'Сергеевна', '1990-01-15', 'female'),
      (2, 'Пробный Борис', '', '', '', NULL, 'male'),
      (3, 'Пробная Вера', '', '', '', NULL, 'female');   -- LAB_PATIENT_BARCODE_V1: третий пациент для «новой пробы» (визитов у него нет)
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES
      (10, 1, ${NOW}, 'scheduled'), (11, 2, ${NOW}, 'scheduled'), (12, 1, '2026-01-05', 'arrived'), (13, 2, ${NOW}, 'scheduled');
    INSERT INTO services (id, name, is_lab, specimen) VALUES (1, 'ОАК', 1, 'Кровь'), (2, 'Глюкоза', 1, 'Сыворотка');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (100, 10, 1, 'collected', ${NOW}), (101, 11, 1, 'collected', ${NOW}),
      (102, 12, 1, 'collected', '2026-01-05T08:00:00Z'), (103, 13, 2, 'collected', ${NOW});
  `);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app, orders_out)
              VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1, 'XN-350', 1)`).run();
  bindPanel(db, { id: 1, serviceId: 1, deviceId: 1, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['RBC', 'Эритроциты', 'RBC']] });
  return { db, device: db.prepare('SELECT * FROM lab_devices WHERE id = 1').get() };
}

test('DAY: сегодняшние пробы этого прибора от старой к новой; чужой прибор и вчерашние — нет', () => {
  const { db, device } = clinic();
  const r = dayList(db, device);
  assert.deepEqual(r.samples.map((s) => s.number), ['90000100', '90000101']);
  assert.equal(r.more, false);
  assert.deepEqual(r.samples[0].codes, ['WBC', 'RBC']);
  assert.equal(r.samples[1].patient.full_name, 'Пробный Борис');
  db.close();
});

// LAB_PATIENT_BARCODE_V1 (ревью P4b, G3) — «со значением» — по тесту: строка бланка
// (lab_results.parameter = имя теста панели) с непустым значением, как пишет writeFills.
test('DAY: проба с сохранённым значением не идёт', () => {
  const { db, device } = clinic();
  db.prepare("INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (101, 'Лейкоциты', '5.1'), (101, 'Эритроциты', '4.4')").run();
  assert.deepEqual(dayList(db, device).samples.map((s) => s.number), ['90000100']);
  db.close();
});

test('LAB_PATIENT_BARCODE_V1, ревью P4b: заполнена половина теста строки — номер идёт с тестами без значения; пустое и пробелы — не значение', () => {
  const { db, device } = clinic();
  db.prepare("INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (101, 'Лейкоциты', '5.1'), (101, 'Эритроциты', '  ')").run();
  const r = dayList(db, device).samples;
  assert.deepEqual(r.map((s) => [s.number, s.codes]), [['90000100', ['WBC', 'RBC']], ['90000101', ['RBC']]]);
  db.close();
});

test('NEW: второй раз — пусто; DAY по-прежнему отдаёт всё; учёт старше 7 дней удаляется', () => {
  const { db, device } = clinic();
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode, sent_at) VALUES (1, '90000999', '2026-01-01T00:00:00Z')").run();
  assert.equal(dayList(db, device, { onlyNew: true }).samples.length, 2);
  const again = dayList(db, device, { onlyNew: true });
  assert.deepEqual([again.samples.length, again.reason], [0, 'empty']);
  assert.equal(dayList(db, device).samples.length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lab_device_orders_sent WHERE barcode = '90000999'").get().n, 0);
  db.close();
});

// LIS_TWO_WAY_V1 (ревью) — каждый ответ DAY дописывал в учёт строку на пробу: учёт рос дублями.
test('учёт отданных: DAY дважды и NEW после — по одной строке на пробу этого прибора за сегодня', () => {
  const { db, device } = clinic();
  const marks = () => db.prepare('SELECT barcode, COUNT(*) AS n FROM lab_device_orders_sent WHERE device_id = 1 GROUP BY barcode ORDER BY barcode').all().map((r) => [r.barcode, r.n]);
  assert.equal(dayList(db, device).samples.length, 2);
  assert.equal(dayList(db, device).samples.length, 2);
  assert.deepEqual(marks(), [['90000100', 1], ['90000101', 1]]);
  assert.deepEqual(dayList(db, device, { onlyNew: true }).reason, 'empty');
  // LAB_PATIENT_BARCODE_V1 — новая проба — у ДРУГОГО пациента (3): второй визит того же
  // пациента номер дня не заводит (номер — на пациента в день).
  db.exec(`INSERT INTO visits (id, patient_id, visit_date, status) VALUES (16, 3, ${NOW}, 'scheduled');
           INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (107, 16, 1, 'collected', ${NOW})`);
  assert.deepEqual(dayList(db, device, { onlyNew: true }).samples.map((s) => s.number), ['90000107']);
  dayList(db, device);
  assert.deepEqual(marks(), [['90000100', 1], ['90000101', 1], ['90000107', 1]]);
  db.close();
});

test('предел: max проб и MORE', () => {
  const { db, device } = clinic();
  const r = dayList(db, device, { max: 1 });
  assert.deepEqual([r.samples.length, r.more], [1, true]);
  db.close();
});

// LIS_TWO_WAY_V1 (ревью) — номер в списке дня — тот, что печатает карточка
// лаборатории (lab-tube.js dayLabels): в режиме DAY пробирку ставят по нему.
// Карточка пропускает строку «услуга возвращена» (статус у неё прежний, queued);
// список дня брал MIN(vs.id) визита и отдавал номер этой строки.
test('DAY: строка «услуга возвращена» — не номер дня; номер как у карточки (lab-tube.js dayLabels)', async () => {
  const { dayLabels } = await import('../../public/js/admin/views/lab-tube.js');
  const { db, device } = clinic();
  // LAB_PATIENT_BARCODE_V1 — визит 14 — пациента 3 (у пациента 1 сегодня уже есть номер 90000100).
  db.exec(`INSERT INTO visits (id, patient_id, visit_date, status) VALUES (14, 3, ${NOW}, 'scheduled');
           INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (104, 14, 2, 'queued', ${NOW}), (105, 14, 1, 'queued', ${NOW});
           INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 104, 1);`);
  const rows = screenRows(db, 'WHERE vs.visit_id = 14 ORDER BY vs.id');
  const card = dayLabels(rows, { skipIds: new Set([104]), deviceByService: { 1: 1 }, today: today(db) }).map((d) => d.code);
  assert.deepEqual(card, ['90000105'], 'карточка печатает номер строки 105');
  assert.deepEqual(dayList(db, device).samples.map((s) => s.number), ['90000100', '90000101', '90000105']);
  db.close();
});

// LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24) — номер на пациента в день:
// у пациента 2 сегодня два визита (11 и 13); ОАК второго визита — под тем же номером,
// что у карточки по всем строкам пациента; строка другого здания — свой номер.
test('LAB_PATIENT_BARCODE_V1, DAY: два визита пациента — один номер, как у карточки; другое здание — свой номер', async () => {
  const { dayLabels, patientDayKey } = await import('../../public/js/admin/views/lab-tube.js');
  const { db, device } = clinic();
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (108, 13, 1, 'collected', ${NOW});
           INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES (17, 2, ${NOW}, 'scheduled', 'B');
           INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sync_origin) VALUES (109, 17, 1, 'collected', ${NOW}, 'B');`);
  const t = today(db);   // ревью P4b, G4
  const patientMap = Object.fromEntries(db.prepare(`SELECT id, ${localDate('visit_date')} AS visit_date, patient_id FROM visits`).all().map((v) => [v.id, { visit_date: v.visit_date, patient: { id: v.patient_id } }]));
  const rows = screenRows(db);
  const cardOf = (id) => {
    const key = patientDayKey(rows.find((r) => r.id === id), patientMap, t);
    return dayLabels(rows.filter((r) => patientDayKey(r, patientMap, t) === key), { deviceByService: { 1: 1 }, visitDateOf: (r) => patientMap[r.visit_id].visit_date, today: t })
      .find((d) => d.rowIds.includes(id)).code;
  };
  assert.deepEqual([cardOf(101), cardOf(103), cardOf(108), cardOf(109)], ['90000101', '90000101', '90000101', '90000109']);
  const r = dayList(db, device).samples;
  assert.deepEqual(r.map((s) => s.number), ['90000100', '90000101', '90000109']);
  assert.deepEqual(r[1].codes, ['WBC', 'RBC'], 'ОАК обоих визитов — коды один раз');
  db.close();
});

test('DAY: строка создана вчера, записана на сегодня — в списке дня, как на карточке', () => {
  const { db, device } = clinic();
  const YESTERDAY = "strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day')";
  // LAB_PATIENT_BARCODE_V1 — визит 15 — пациента 3 (у пациента 2 сегодня уже есть номер 90000101).
  db.exec(`INSERT INTO visits (id, patient_id, visit_date, status) VALUES (15, 3, ${YESTERDAY}, 'scheduled');
           INSERT INTO visit_services (id, visit_id, service_id, status, created_at, scheduled_at) VALUES (106, 15, 1, 'collected', ${YESTERDAY}, ${NOW});`);
  assert.deepEqual(dayList(db, device).samples.map((s) => s.number), ['90000100', '90000101', '90000106']);
  db.close();
});

test('нет ждущих проб — reason empty', () => {
  const { db, device } = clinic();
  db.prepare("UPDATE visit_services SET status = 'completed'").run();
  assert.deepEqual(dayList(db, device), { samples: [], more: false, reason: 'empty' });
  db.close();
});

// ═══ LAB_PATIENT_BARCODE_V1 — тест, добавленный позже, под тем же номером ═══════════
// Номер — на пациента в день. Утром у Тестовой (визит 10) «Биохимия» на BS-200
// посчитана; днём во втором визите (18) ей назначили «Электролиты» на тот же BS-200 —
// номер прежний (90000100). Раньше список дня пропускал номер целиком, если у
// ЛЮБОЙ его строки уже было значение, а NEW — номер, уже отданный сегодня: новый
// тест не уходил прибору никогда. Теперь список отдаёт номер, пока у него есть
// строка этого прибора без значения, — с тестами только таких строк; NEW — ещё раз,
// если среди них есть строка, которую прибору сегодня ещё не отдавали.
// LAB_LATER_DRAW_V1 (решение владельца 2026-12-24) — «Электролиты» назначены ПОСЛЕ того, как
// утреннюю пробирку BS-200 посчитали: это отдельный забор (поздний) — своя этикетка, номер её
// строки (00000111), и в списке дня — своя запись; номер дня — только утренняя пробирка. Было:
// «тот же номер, только новые тесты» — и утренняя сыворотка, прогнанная снова, писала бы в
// дневной заказ. Время строк и значений закреплено (AT): утро — 1 и 2 с, днём — 3 с и позже.
function afternoon() {
  const { db, device } = clinic();
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app, orders_out)
      VALUES (2, 'BS-200', 'mindray-bs-200', 'mllp', '10.0.0.6', 2575, 1, 1, 1, 'BS-200', 1);
    INSERT INTO services (id, name, is_lab, specimen) VALUES (3, 'Биохимия', 1, 'Сыворотка'), (4, 'Электролиты', 1, 'Сыворотка'), (5, 'Мочевина', 1, 'Сыворотка');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES (18, 1, ${NOW}, 'scheduled');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (110, 10, 3, 'collected', ${AT(1)});`);
  bindPanel(db, { id: 3, serviceId: 3, deviceId: 2, name: 'Биохимия', lines: [['GLU', 'Глюкоза', 'GLU'], ['CREA', 'Креатинин', 'CREA']] });
  bindPanel(db, { id: 4, serviceId: 4, deviceId: 2, name: 'Электролиты', lines: [['K', 'Калий', 'K'], ['NA', 'Натрий', 'NA']] });
  bindPanel(db, { id: 5, serviceId: 5, deviceId: 2, name: 'Мочевина', lines: [['UREA', 'Мочевина', 'UREA']] });
  const bs = db.prepare('SELECT * FROM lab_devices WHERE id = 2').get();
  // Ревью P4b, G3 — значение у каждого теста панели строки (как пишет writeFills).
  // LAB_LATER_DRAW_V1 — значения записаны в секунду sec (первый результат — момент забора строки).
  const valued = (id, sec) => db.prepare(`INSERT INTO lab_results (visit_service_id, parameter, value, created_at)
    SELECT vs.id, a.name, '5.1', ${AT(sec)} FROM visit_services vs JOIN lab_panels p ON p.service_id = vs.service_id
    JOIN lab_panel_analytes a ON a.panel_id = p.id WHERE vs.id = ?`).run(id);
  const addLine = (id, serviceId, sec) => db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (?, 18, ?, 'collected', ${AT(sec)})`).run(id, serviceId);
  const ledger = () => db.prepare('SELECT barcode, line_ids FROM lab_device_orders_sent WHERE device_id = 2 ORDER BY id').all()
    .map((r) => [r.barcode, r.line_ids == null ? null : JSON.parse(r.line_ids)]);
  const list = (o) => dayList(db, bs, o).samples.map((s) => [s.number, s.codes, s.specimen]);
  return { db, device, bs, valued, addLine, ledger, list };
}

test('LAB_PATIENT_BARCODE_V1, DAY: утром «Биохимия» посчитана, днём во втором визите «Электролиты» — поздний забор: своя запись своим номером, только её тесты', () => {
  const { db, valued, addLine, ledger, list } = afternoon();
  assert.deepEqual(list(), [['90000100', ['GLU', 'CREA'], 'Сыворотка']], 'утро, значений нет — как прежде');
  valued(110, 2);
  assert.deepEqual(list(), [], 'все строки номера этого прибора со значениями — номер не отдаётся');
  addLine(111, 4, 3);
  assert.deepEqual(list(), [['00000111', ['K', 'NA'], 'Сыворотка']], 'днём — своя этикетка позднего забора (было: тот же номер дня)');
  assert.deepEqual(list(), [['00000111', ['K', 'NA'], 'Сыворотка']], 'DAY отдаёт ждущее каждый раз');
  valued(111, 4);
  assert.deepEqual(list(), []);
  assert.deepEqual(ledger(), [['90000100', [110]], ['00000111', [111]]], 'учёт — строка на номер за день (было: одна, [110, 111])');
  db.close();
});

test('LAB_PATIENT_BARCODE_V1, NEW: тест, добавленный днём, — поздний забор своим номером, один раз; второй тест того же забора — тем же номером, только новые коды; учёт без повторов', () => {
  const { db, valued, addLine, ledger, list } = afternoon();
  const NEW = { onlyNew: true };
  assert.deepEqual(list(NEW), [['90000100', ['GLU', 'CREA'], 'Сыворотка']]);
  assert.deepEqual(list(NEW), [], 'отдан — второй раз нет, как прежде');
  valued(110, 2);
  addLine(111, 4, 3);
  assert.deepEqual(list(NEW), [['00000111', ['K', 'NA'], 'Сыворотка']], 'днём — своя этикетка позднего забора, только её тесты');
  assert.deepEqual(list(NEW), [], 'и больше не повторяется');
  addLine(112, 5, 4);
  assert.deepEqual(list(NEW), [['00000111', ['UREA'], 'Сыворотка']], 'та же дневная пробирка (тот же забор): «Электролиты» уже отданы — только «Мочевина»');
  assert.deepEqual(list(NEW), []);
  assert.deepEqual(list(), [['00000111', ['K', 'NA', 'UREA'], 'Сыворотка']], 'DAY — все строки без значения');
  assert.deepEqual(ledger(), [['90000100', [110]], ['00000111', [111, 112]]], 'строка учёта на номер за день');
  db.close();
});

test('LAB_PATIENT_BARCODE_V1, NEW: строка учёта до мигр. 306 (строки неизвестны) — номер ещё раз, только если у него есть строка без значения', () => {
  const { db, valued, ledger, list } = afternoon();
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode) VALUES (2, '90000100'), (2, '90000100')").run();   // две — как до ревью «DAY множил строки»
  assert.deepEqual(list({ onlyNew: true }), [['90000100', ['GLU', 'CREA'], 'Сыворотка']], 'что ушло — неизвестно: ждущие тесты — ещё раз');
  assert.deepEqual(ledger(), [['90000100', [110]]], 'одна строка учёта — теперь со строками заказа, лишняя убрана');
  assert.deepEqual(list({ onlyNew: true }), []);
  db.close();

  const b = afternoon();
  b.db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode) VALUES (2, '90000100')").run();
  b.valued(110, 2);
  assert.deepEqual(b.list({ onlyNew: true }), [], 'строк без значения нет — не повторяется');
  assert.deepEqual(b.ledger(), [['90000100', null]]);
  b.db.close();
});

// Ревью P4, F1 — прежде ONE отдавал все открытые тесты прибора, со значениями тоже: дневную
// пробирку прибор прогонял и на GLU, и утренний черновик глюкозы переписывался.
// LAB_LATER_DRAW_V1 — дневная строка назначена после утреннего результата: поздний забор. Номер дня — только
// утренняя пробирка; своя этикетка — дневная.
// LAB_RERUN_V1 (решение владельца 2026-12-25) — посчитанная пробирка — «заказов нет» ('done'), а не все её тесты
// снова: повтор — только «Повторить анализ».
test('LAB_PATIENT_BARCODE_V1, ревью P4: вопрос об одной пробе (сканер) по номеру дня — тесты строк без значения; значения у всех — «заказов нет» (LAB_RERUN_V1); поздний забор — своим номером', async () => {
  const { answerOrderQuery } = await import('./orders.js');
  const { db, valued, addLine } = afternoon();
  const ask = (n) => answerOrderQuery(db, `MSH|^~\\&|BS-200|LabPC|EasyMed||20261224101500||ZQO^Z01|Q9|P|2.3.1\rZQO|1|ONE|${n}\r`, { peer: '10.0.0.6' }).reply.split('\r');
  const one = (n = '90000100') => ask(n).filter((s) => s.startsWith('ZTS|')).map((s) => s.split('|')[3]);
  const why = (n = '90000100') => (ask(n).find((s) => s.startsWith('ZRS|')) || '').split('|')[4];   // LAB_RERUN_V1
  assert.deepEqual(one(), ['GLU', 'CREA'], 'значений нет — как прежде');
  valued(110, 2);
  addLine(111, 4, 3);
  assert.deepEqual([one(), why(), one('00000111')], [[], 'done', ['K', 'NA']],
    'утро посчитано — номер дня: «заказов нет» (LAB_RERUN_V1; было: повторный прогон); своя этикетка — тесты дневной');
  valued(111, 4);
  assert.deepEqual([why(), why('00000111')], ['done', 'done'], 'значения у всех — «заказов нет» у обеих пробирок (было: каждая — свои тесты снова)');
  db.close();
});
