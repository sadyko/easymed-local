// LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24) — ОДИН НОМЕР НА ПАЦИЕНТА В ДЕНЬ.
// docs/specs/2026-12-24-lab-patient-barcode-design.md, раздел 7 («Приём»).
//
// Вопрос владельца: «почему штрих-коды печатаются на каждый анализ отдельно, с
// разными номерами, даже у одного пациента? Можно один на пациента?» И: «проверь,
// что не будет прежней ошибки: прибор не мог прислать, если его анализ не первый в
// списке; если первый — Easy-Med терял остальные результаты».
//
// Здесь это проверено настоящим приёмом (ingest.js ingestMessage), настоящим ответом
// на вопрос прибора (orders.js answerOrderQuery) и настоящим списком дня
// (orders-day.js dayList). Номер считается ровно так, как его печатает карточка
// лаборатории: lab-tube.js dayLabels по всем строкам пациента этого здания
// (patientDayKey), день каждой строки — по её визиту (visitDateOf).
//
// Пациент «Пробный Пётр» (выдуманный) сегодня пришёл дважды: к врачу (визит 20) и
// отдельно в лабораторию (визит 21). Анализы:
//   «Коагулограмма»      — панели нет (прибор её не кормит), плазма;
//   «Общий анализ крови» — гематология BC-780 (WBC, HGB), кровь;
//   «Биохимия»           — биохимия BS-200 (GLU, CREA), сыворотка;
//   «Общий анализ мочи»  — панели нет, моча.
// Для КАЖДОГО порядка, в котором строки заведены (24 перестановки: анализ прибора
// первым, вторым, третьим, последним), и КАЖДОГО деления их на два визита (16) —
// 384 случая — проверено:
//   • карточка печатает ОДИН номер на все пробирки пациента за день;
//   • значок строки «Печать этикетки» печатает тот же номер;
//   • вопрос прибора по этому номеру отдаёт ровно его тесты и этого пациента;
//   • список дня прибора показывает этот номер один раз;
//   • BC-780 и BS-200 шлют результаты этим номером — значения ложатся ровно в их
//     строки, все до одного, в лотке ничего, остальные строки не тронуты;
//   • строка того же пациента в ДРУГОМ здании, его вчерашняя открытая строка и
//     строки другого пациента на тех же приборах — не заполняются.
process.env.TZ = 'Asia/Tashkent';
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { ingestMessage, worklistLines } = await import('./ingest.js');
const { answerOrderQuery } = await import('./orders.js');
const { dayList } = await import('./orders-day.js');
const { lisMessageAttach } = await import('../services/rpc/lis.js');
const { openDb } = await import('../db/connection.js');
const { freshDb, bindPanel, lastRow, blank, tray } = await import('../test-helpers/lisproxy-clinic.js');
const { dayLabels, tubeDeviceMap, patientDayKey, lineLabelCode } = await import('../../public/js/admin/views/lab-tube.js');
const { dayLabelValue } = await import('../../public/js/shared/lab-day-label.js');
const { drawnAt } = await import('../../public/js/shared/lab-draw.js');   // LAB_LATER_DRAW_V1
const { today, localDate } = await import('../services/domain/day.js');

// Ревью P4b, G4 — дни — только по часам SQLite ('localtime' — пояс системы): process.env.TZ
// на Windows двигает часы Node, но не SQLite. «Вчера» и «через неделю» — местный полдень
// (в UTC): местный день один при любом поясе системы. Карточка (card) получает дни строк
// и «сегодня» из SQLite, как список дня (orders-day.js todayLabels). Остаётся окно в доли
// секунды: полночь между вставкой строки и вопросом.
const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
const YESTERDAY = "strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime', '-1 days') || ' 12:00:00', 'utc')";
const NEXT_WEEK = "strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime', '+7 days') || ' 12:00:00', 'utc')";   // ревью P4, F2 — запись на следующую неделю
/** Строки экрана лаборатории со services; дни создания и записи — местные дни SQLite (ревью P4b, G4). */
// LAB_LATER_DRAW_V1 — и полный момент создания (created_ts), и первый результат строки (first_result_at): поздний забор.
const screenRows = (db, where = '', ...args) => db.prepare(`SELECT vs.id, vs.visit_id, vs.status, vs.service_id, vs.sample_collected_at, vs.sync_origin, vs.lab_drawn_at, vs.lab_ready_at,
    ${localDate('vs.created_at')} AS created_at, ${localDate('vs.scheduled_at')} AS scheduled_at, s.name, s.specimen, s.is_lab,
    vs.created_at AS created_ts, (SELECT MIN(lr.created_at) FROM lab_results lr WHERE lr.visit_service_id = vs.id) AS first_result_at
  FROM visit_services vs JOIN services s ON s.id = vs.service_id ${where}`).all(...args)
  .map((r) => ({ ...r, services: { name: r.name, specimen: r.specimen, is_lab: r.is_lab } }));
const seg = (...s) => s.join('\r');
const statusOf = (db, id) => db.prepare('SELECT status FROM visit_services WHERE id = ?').get(id).status;
const resultsOf = (db) => db.prepare('SELECT COUNT(*) c FROM lab_results').get().c;

// BC-780 — провод гематологии Mindray: номер пробы — OBR-3, материал не называет.
const BC780 = (sample, obx = [['6690-2^WBC^LN', '7.25'], ['718-7^HGB^LN', '140']]) => seg(
  'MSH|^~\\&|BC-780|Mindray|||20261224090000||ORU^R01|1|P|2.3.1||||||UNICODE',
  'PID|1||^^^^MR', 'PV1|1',
  `OBR|1||${sample}|00001^Automated Count^99MRC|||20261224090000`,
  ...obx.map(([c, v], i) => `OBX|${i + 1}|NM|${c}||${v}|10*9/L|4.0-10.0|N|||F`));
// BS-200 — провод биохимии Mindray: номер пробы — OBR-2, материал — OBR-15, один тест в сообщении.
let bsId = 0;
const BS200 = (sample, code, value, material = 'serum') => [
  `MSH|^~\\&|Mindray|BS-200|||20261224090000||ORU^R01|${++bsId}|P|2.3.1||||0||ASCII|||`,
  'PID|1|900001|||X||19800101000000|M|||||||||||||||||||||||',
  `OBR|1|${sample}|7|Mindray^BS-200|N||20261224090000||||||||${material}|||||||||||||||||||||||||||||||||`,
  `OBX|1|NM|${code}|${code}|${value}|mmol/L|-|N|||F|||20261224090000|||`].join('\r');
const bc = (db, sample, obx) => ingestMessage(db, BC780(sample, obx), '10.0.0.50', 3);
const bs = (db, sample, code, value, material) => ingestMessage(db, BS200(sample, code, value, material), '10.0.0.40', 1);

// Вопрос переадресатора об одной пробе (ZQO^Z01, режим ONE) и разбор ответа ZRO^Z02.
const zqo = (app, number) => `MSH|^~\\&|${app}|LabPC|EasyMed||20261224091500||ZQO^Z01|Q1|P|2.3.1\rZQO|1|ONE|${number}\r`;
function ask(db, who, number) {
  const r = answerOrderQuery(db, zqo(who === 'bc' ? 'BC-780' : 'BS-200', number), { peer: who === 'bc' ? '10.0.0.50' : '10.0.0.40' });
  const segs = r.reply.split('\r').filter(Boolean);
  const zrs = segs.find((s) => s.startsWith('ZRS|')).split('|');
  const samples = segs.filter((s) => s.startsWith('ZPT|')).map((s) => {
    const f = s.split('|');
    return { number: f[2], name: f[3], sex: f[4], dob: f[5], specimen: f[6], codes: [] };
  });
  for (const s of segs.filter((x) => x.startsWith('ZTS|'))) {
    const f = s.split('|');
    samples[Number(f[2]) - 1].codes.push(f[3]);
  }
  return { found: zrs[2], reason: zrs[4] || '', samples };
}
const device = (db, id) => db.prepare('SELECT * FROM lab_devices WHERE id = ?').get(id);

// ═══ Клиника ══════════════════════════════════════════════════════════════════
// Приборы: BC-780 (№ 3) и BS-200 (№ 1), оба добавлены и отдают заказы прибору.
// Пациент 7 «Пробный Пётр Тестович»: визит 19 — вчера (открытая строка № 10, ОАК);
// визиты 20 и 21 — сегодня; визит 22 — сегодня, ДРУГОЕ здание («B», строка № 11, ОАК).
// Пациент 8 «Тестова Анна» (другой): визит 30 — сегодня, ОАК (№ 12) и «Биохимия» (№ 13)
// на тех же приборах. Строки пациента 7 за сегодня — № 101…104, их заводит случай.
const SERVICE = { coag: 40, cbc: 41, bio: 42, oam: 43 };
const NAME = { coag: 'Коагулограмма', cbc: 'Общий анализ крови', bio: 'Биохимия', oam: 'Общий анализ мочи' };
function seedClinic(db) {
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out) VALUES
      (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1, 1),
      (1, 'BS-200', 'mindray-bs-200', 'mllp', '10.0.0.40', NULL, 1, 0, 1, 1, 1);
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (7, 'Пробный Пётр Тестович', 'Пробный', 'Пётр', 'Тестович', '1980-01-01', 'male'),
      (8, 'Тестова Анна', 'Тестова', 'Анна', '', '1990-01-01', 'female');
    INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES
      (19, 7, ${YESTERDAY}, 'arrived', NULL), (20, 7, ${NOW}, 'arrived', NULL), (21, 7, ${NOW}, 'arrived', NULL),
      (22, 7, ${NOW}, 'arrived', 'B'), (30, 8, ${NOW}, 'arrived', NULL);
    INSERT INTO services (id, name, is_lab, specimen) VALUES
      (40, 'Коагулограмма', 1, 'Плазма'), (41, 'Общий анализ крови', 1, 'Кровь'),
      (42, 'Биохимия', 1, 'Сыворотка'), (43, 'Общий анализ мочи', 1, 'Моча'), (44, 'Белок мочи', 1, 'Моча'),
      (45, 'Липидограмма', 1, 'Сыворотка');   -- ревью P4: второй анализ BS-200 (днём, в другом визите)
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sync_origin) VALUES
      (10, 19, 41, 'queued', ${YESTERDAY}, NULL),
      (11, 22, 41, 'queued', ${NOW}, 'B'),
      (12, 30, 41, 'queued', ${NOW}, NULL), (13, 30, 42, 'queued', ${NOW}, NULL);`);
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 42, serviceId: 42, deviceId: 1, name: 'Биохимия', lines: [['GLU', 'Глюкоза', 'GLU'], ['CREA', 'Креатинин', 'CREA']] });
  bindPanel(db, { id: 44, serviceId: 44, deviceId: 1, name: 'Белок мочи', lines: [['UPRO', 'Белок мочи', 'UPRO']] });
  bindPanel(db, { id: 45, serviceId: 45, deviceId: 1, name: 'Липидограмма', lines: [['CHOL', 'Холестерин', 'CHOL']] });
}
// Миграции — один раз (около секунды); каждый случай — своя копия базы (миллисекунды).
const SNAP = (() => { const db = freshDb(); seedClinic(db); const s = db.serialize(); db.close(); return s; })();
const clinicCopy = () => openDb(SNAP);
const INTRUDERS = [10, 11, 12, 13];

/** Строки пациента 7 за сегодня: [ключ анализа, визит, статус] по порядку заведения → номера 101, 102, … */
function addLines(db, lines) {
  const ids = {};
  lines.forEach(([key, visitId, status = 'queued'], i) => {
    const id = 101 + i;
    db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (?, ?, ?, ?, ${NOW})`).run(id, visitId, SERVICE[key], status);
    if (!(key in ids)) ids[key] = id; else ids[key + '2'] = id;
  });
  return ids;
}

/**
 * Номер этикетки — как его печатает карточка лаборатории (P2: laboratory.js): строки
 * экрана со services, state.patientMap (visit_id → { visit_date, patient }), ключ
 * пациента и здания (patientDayKey) строки lineId, dayLabels по всем строкам ключа,
 * день каждой строки — день её визита (visitDateOf). Возвращает дни ключа и день строки.
 */
function card(db, lineId) {
  const t = today(db);   // ревью P4b, G4 — «сегодня» и дни — по SQLite, не по часам Node
  const patientMap = Object.fromEntries(db.prepare(`SELECT id, ${localDate('visit_date')} AS visit_date, patient_id FROM visits`).all()
    .map((v) => [v.id, { visit_date: v.visit_date, patient: { id: v.patient_id } }]));
  const rows = screenRows(db, 'ORDER BY vs.id DESC');
  const key = patientDayKey(rows.find((r) => r.id === lineId), patientMap, t);
  const days = dayLabels(rows.filter((r) => patientDayKey(r, patientMap, t) === key), {
    deviceByService: tubeDeviceMap(db.prepare('SELECT id, service_id, device_id, active FROM lab_panels').all()),
    visitDateOf: (r) => (patientMap[r.visit_id] || {}).visit_date || null,
    today: t,
    // LAB_LATER_DRAW_V1 — как laboratory.js: строка, назначенная после забора пробирки её прибора, — своя этикетка.
    createdAtOf: (r) => r.created_ts, drawnAtOf: (r) => drawnAt(r, r.first_result_at),
  });
  return { key, days, day: days.find((d) => d.rowIds.includes(lineId)) };
}

// ═══ Жалоба владельца — почему номера были разные ════════════════════════════════
test('жалоба владельца: прежний расчёт по визиту — у одного пациента два номера; по пациенту — один; прежняя этикетка строки не находит ОАК другого визита', () => {
  const db = clinicCopy();
  const ids = addLines(db, [['coag', 20], ['cbc', 21], ['bio', 21]]);
  const visitDate = (v) => db.prepare(`SELECT ${localDate('visit_date')} AS d FROM visits WHERE id = ?`).get(v).d;   // ревью P4b, G4
  const rowsOf = (v) => screenRows(db, 'WHERE vs.visit_id = ?', v);
  const devices = tubeDeviceMap(db.prepare('SELECT id, service_id, device_id, active FROM lab_panels').all());
  const perVisit = [20, 21].map((v) => dayLabels(rowsOf(v), { deviceByService: devices, visitDate: visitDate(v), today: today(db) })[0].code);
  assert.deepEqual(perVisit, ['90000101', '90000102'], 'было: две карточки — два разных номера у одного пациента');
  const { days, day } = card(db, ids.coag);
  assert.equal(day.code, '90000101', 'стало: один номер на все пробирки пациента за день');
  assert.deepEqual(day.rowIds, [101, 102, 103]);
  assert.deepEqual([ids.coag, ids.cbc, ids.bio].map((id) => lineLabelCode(id, days)), ['90000101', '90000101', '90000101'],
    'значок строки печатает тот же номер');

  // Прежняя этикетка строки «Коагулограммы» (8 цифр, номер самой строки) на пробирке
  // крови: строку визита 20 BC-780 не кормит, а ОАК — в визите 21. Путь этикетки
  // строки — по визиту, как прежде: ОАК не заполнен, проба в лотке.
  bc(db, '00000101');
  assert.notEqual(lastRow(db).status, 'applied', lastRow(db).detail);
  assert.match(lastRow(db).detail, /«Коагулограмма» не привязана ни к одной панели/);
  assert.deepEqual(blank(db, ids.cbc), {});
  assert.equal(tray(db).length, 1, 'проба в лотке');
  // Номер дня пациента — заполнен.
  bc(db, day.code);
  assert.equal(lastRow(db).status, 'applied', lastRow(db).detail);
  assert.deepEqual(blank(db, ids.cbc), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' });
  db.close();
});

// ═══ Все порядки и все деления на два визита ═════════════════════════════════════
const KEYS = ['coag', 'cbc', 'bio', 'oam'];
const permutations = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
const seen = { cbc: new Set(), bio: new Set() };   // место в списке × визит, где побывал анализ прибора

function oneCase(order, mask) {
  const visits = order.map((_, i) => ((mask >> i) & 1 ? 21 : 20));
  const label = order.map((k, i) => NAME[k] + ' (визит ' + visits[i] + ')').join(' → ');
  const db = clinicCopy();
  try {
    const ids = addLines(db, order.map((k, i) => [k, visits[i]]));
    for (const k of ['cbc', 'bio']) seen[k].add((order.indexOf(k) + 1) + '|' + visits[order.indexOf(k)]);
    const ours = [101, 102, 103, 104];

    // Карточка: один номер на все пробирки пациента за день; значок строки — тот же.
    const { days, day } = card(db, 101);
    assert.equal(day.code, dayLabelValue(101), label + ': номер — самая старая строка пациента за день');
    assert.deepEqual(day.rowIds, ours, label + ': в номере — все четыре строки обоих визитов, ничего чужого');
    // LAB_LABEL_COPIES_V1 — было [4, []]: копия на пробирку правил; теперь — на цвет пробирки, у услуг цвет не задан.
    assert.deepEqual([day.copies, day.own], [1, []], label + ': четыре пробирки (плазма, кровь, сыворотка, моча) без цвета — одна копия, своих этикеток нет');
    for (const id of ours) assert.equal(lineLabelCode(id, days), day.code, label + ': значок строки ' + id);
    const yesterday = days.find((d) => d.rowIds.includes(10));
    assert.ok(yesterday && yesterday !== day && yesterday.code === '90000010', label + ': у вчерашней строки — свой день и свой номер');

    // Вопрос прибора по этому номеру — ровно его тесты и этот пациент.
    const qb = ask(db, 'bc', day.code);
    assert.equal(qb.found, 'FOUND', label + ': BC-780 спросил — ' + qb.reason);
    assert.deepEqual(qb.samples, [{ number: day.code, name: 'Пробный^Пётр^Тестович', sex: 'M', dob: '19800101', specimen: 'Кровь', codes: ['WBC', 'HGB'] }], label);
    const qs = ask(db, 'bs', day.code);
    assert.equal(qs.found, 'FOUND', label + ': BS-200 спросил — ' + qs.reason);
    assert.deepEqual(qs.samples, [{ number: day.code, name: 'Пробный^Пётр^Тестович', sex: 'M', dob: '19800101', specimen: 'Сыворотка', codes: ['GLU', 'CREA'] }], label);

    // Список дня прибора: этот номер — один раз; рядом — номер того же пациента в
    // другом здании (№ 11) и номер другого пациента (№ 12), каждый своим номером.
    const lb = dayList(db, device(db, 3)).samples;
    assert.deepEqual(lb.map((s) => s.number), ['90000011', '90000012', day.code], label + ': список дня BC-780');
    assert.deepEqual(lb[2].codes, ['WBC', 'HGB'], label);
    assert.equal(lb[2].patient.full_name, 'Пробный Пётр Тестович', label);
    const ls = dayList(db, device(db, 1)).samples;
    assert.deepEqual(ls.map((s) => s.number), ['90000012', day.code], label + ': список дня BS-200');
    assert.deepEqual(ls[1].codes, ['GLU', 'CREA'], label);

    // Приборы присылают результаты этим номером. BC-780 — одним сообщением; BS-200 —
    // по тесту в сообщении (серия: первое ждёт остальные строки, второе принимает обе).
    assert.equal(bc(db, day.code), 'AA');
    const m = lastRow(db);
    assert.deepEqual([m.status, m.visit_service_id], ['applied', ids.cbc], label + ': BC-780 — ' + m.detail);
    assert.equal(bs(db, day.code, 'GLU', '5.1'), 'AA');
    assert.deepEqual([lastRow(db).visit_service_id, blank(db, ids.bio)], [ids.bio, { 'Глюкоза': '5.1' }], label + ': BS-200 GLU — ' + lastRow(db).detail);
    assert.equal(bs(db, day.code, 'CREA', '80'), 'AA');
    const results = db.prepare("SELECT status, visit_service_id, detail FROM lab_device_messages WHERE kind IS NOT 'query' ORDER BY id").all();
    assert.deepEqual(results.map((r) => [r.status, r.visit_service_id]), [['applied', ids.cbc], ['applied', ids.bio], ['applied', ids.bio]],
      label + ': все три сообщения приняты — ' + results.map((r) => r.detail).join(' | '));
    assert.deepEqual(blank(db, ids.cbc), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, label + ': ОАК — все значения');
    assert.deepEqual(blank(db, ids.bio), { 'Глюкоза': '5.1', 'Креатинин': '80' }, label + ': биохимия — все значения');
    assert.deepEqual([statusOf(db, ids.cbc), statusOf(db, ids.bio)], ['resulted', 'resulted'], label);
    assert.deepEqual(tray(db), [], label + ': в лотке ничего');
    for (const id of [ids.coag, ids.oam, ...INTRUDERS]) {
      assert.deepEqual(blank(db, id), {}, label + ': строка ' + id + ' не тронута');
      assert.equal(statusOf(db, id), 'queued', label + ': строка ' + id);
    }
    assert.equal(resultsOf(db), 4, label + ': записано ровно 4 значения');
  } finally {
    db.close();
  }
}

for (const order of permutations(KEYS)) {
  test('порядок строк ' + order.map((k) => NAME[k]).join(' → ') + ': при любом делении на два визита номер один, каждый прибор заполняет свою строку', () => {
    for (let mask = 0; mask < 16; mask++) oneCase(order, mask);
  });
}

test('покрытие: анализ каждого прибора побывал на каждом месте списка (1–4) и в каждом из двух визитов', () => {
  const want = [1, 2, 3, 4].flatMap((p) => [p + '|20', p + '|21']).sort();
  assert.deepEqual([...seen.cbc].sort(), want, 'ОАК (BC-780)');
  assert.deepEqual([...seen.bio].sort(), want, 'Биохимия (BS-200)');
});

// ═══ Границы номера ════════════════════════════════════════════════════════════
test('другое здание: строка того же пациента в здании «B» — свой номер; каждым номером заполняется только своё здание', () => {
  const db = clinicCopy();
  const ids = addLines(db, [['cbc', 20], ['bio', 21]]);
  const other = card(db, 11);
  assert.equal(other.key, 'p7|B');
  assert.equal(other.day.code, '90000011');
  assert.deepEqual(other.day.rowIds, [11]);
  bc(db, '90000011', [['6690-2^WBC^LN', '5.5']]);
  assert.deepEqual([blank(db, 11), blank(db, ids.cbc)], [{ 'Лейкоциты': '5.5' }, {}], 'номер здания «B» — только его строка');
  const ours = card(db, ids.cbc);
  assert.equal(ours.key, 'p7|');
  bc(db, ours.day.code, [['6690-2^WBC^LN', '7.7']]);
  assert.deepEqual([blank(db, 11), blank(db, ids.cbc)], [{ 'Лейкоциты': '5.5' }, { 'Лейкоциты': '7.7' }], 'наш номер — только наша строка, «B» не переписана');
  db.close();
});

test('вчерашний день: открытая вчерашняя строка пациента — свой номер дня; сегодняшний номер её не заполняет, вчерашний — не трогает сегодняшнюю', () => {
  const db = clinicCopy();
  const ids = addLines(db, [['cbc', 20]]);
  const { days } = card(db, ids.cbc);
  assert.deepEqual(days.map((d) => [d.code, d.rowIds]), [['90000010', [10]], ['90000101', [101]]]);
  bc(db, '90000101', [['6690-2^WBC^LN', '7.1']]);
  assert.deepEqual([blank(db, 10), blank(db, ids.cbc)], [{}, { 'Лейкоциты': '7.1' }]);
  bc(db, '90000010', [['6690-2^WBC^LN', '4.4']]);
  assert.deepEqual([blank(db, 10), blank(db, ids.cbc)], [{ 'Лейкоциты': '4.4' }, { 'Лейкоциты': '7.1' }]);
  db.close();
});

test('другой пациент: номер другого пациента заполняет только его строки, наш — только наши', () => {
  const db = clinicCopy();
  const ids = addLines(db, [['coag', 21], ['bio', 20]]);
  bs(db, '90000012', 'GLU', '9.9');
  assert.deepEqual([blank(db, 13), blank(db, ids.bio)], [{ 'Глюкоза': '9.9' }, {}]);
  bs(db, card(db, ids.bio).day.code, 'GLU', '5.1');
  assert.deepEqual([blank(db, 13), blank(db, ids.bio)], [{ 'Глюкоза': '9.9' }, { 'Глюкоза': '5.1' }]);
  db.close();
});

// ═══ Исключения — свои этикетки, как прежде (решение D3) ══════════════════════════
test('повторный забор через визиты: утренний ОАК (визит 20) посчитан, вечерний ждёт (визит 21) — своя этикетка ведёт точно; номером дня — «неоднозначно», утро цело', () => {
  const db = clinicCopy();
  const ids = addLines(db, [['cbc', 20, 'resulted'], ['cbc', 21], ['bio', 21]]);
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value, flag, source) VALUES (${ids.cbc}, 'Лейкоциты', '6.0', 'normal', 'analyzer')`);
  const { days, day } = card(db, ids.cbc);
  assert.equal(day.code, '90000101');
  assert.deepEqual(day.own.map((o) => [o.code, o.why, o.rowIds]), [['00000102', 'repeat', [102]]]);
  assert.equal(lineLabelCode(ids.cbc2, days), '00000102', 'значок вечерней строки — её своя этикетка');
  bc(db, day.code, [['6690-2^WBC^LN', '9.9']]);
  assert.match(lastRow(db).detail, /^неоднозначно: номер пробы «90000101» — этикетка дня пациента/);
  assert.deepEqual([blank(db, ids.cbc), blank(db, ids.cbc2)], [{ 'Лейкоциты': '6.0' }, {}]);
  bc(db, '00000102', [['6690-2^WBC^LN', '9.9']]);
  assert.deepEqual([blank(db, ids.cbc), blank(db, ids.cbc2)], [{ 'Лейкоциты': '6.0' }, { 'Лейкоциты': '9.9' }]);
  db.close();
});

test('моча и сыворотка на одном BS-200 через визиты (прибор не называет материал): у обеих пробирок свои этикетки, каждая ложится в свою строку', () => {
  const db = clinicCopy();
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (101, 20, 42, 'queued', ${NOW}), (102, 21, 41, 'queued', ${NOW}), (103, 21, 44, 'queued', ${NOW})`).run();
  const { days, day } = card(db, 101);
  assert.equal(day.code, '90000101');
  assert.equal(day.copies, 1, 'ОАК — номер дня');
  assert.deepEqual(day.own.map((o) => [o.code, o.why]), [['00000101', 'material'], ['00000103', 'material']]);
  assert.deepEqual([101, 102, 103].map((id) => lineLabelCode(id, days)), ['00000101', '90000101', '00000103']);
  bs(db, '00000101', 'GLU', '5.1', '');
  bs(db, '00000103', 'UPRO', '0.1', '');
  bc(db, day.code);
  assert.deepEqual([blank(db, 101), blank(db, 102), blank(db, 103)], [{ 'Глюкоза': '5.1' }, { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, { 'Белок мочи': '0.1' }]);
  bs(db, day.code, 'CREA', '80', '');
  assert.match(lastRow(db).detail, /^неоднозначно/, 'номер дня на таком приборе — поэтому карточка его этим пробиркам и не печатает');
  assert.match(lastRow(db).detail, /заказы дня пациента, которые он кормит, — из разного материала/);
  db.close();
});

// ═══ Удалённая строка номера, «Привязать», тексты ══════════════════════════════════
test('строку номера удалили, а в её визите строк этого дня не осталось — номер ведёт в строки другого визита пациента того же дня и здания', () => {
  const db = clinicCopy();
  const ids = addLines(db, [['coag', 20], ['cbc', 21], ['bio', 21]]);
  const { day } = card(db, ids.coag);
  assert.equal(day.code, '90000101');
  db.exec(`DELETE FROM visit_services WHERE id = ${ids.coag}`);
  bc(db, day.code);
  assert.equal(lastRow(db).status, 'applied', lastRow(db).detail);
  assert.deepEqual(blank(db, ids.cbc), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' });
  assert.deepEqual([blank(db, 10), blank(db, 11)], [{}, {}], 'вчерашняя строка и строка здания «B» — не ключ дня');
  assert.deepEqual(worklistLines(db, { deviceId: 1, orderId: Number(day.code), bare: true, shown: day.code }).codes, ['GLU', 'CREA']);
  db.close();
});

test('«Привязать» номером дня — проба ложится в строку этого прибора в другом визите пациента', () => {
  const db = clinicCopy();
  const ids = addLines(db, [['bio', 20], ['cbc', 21]]);
  bc(db, '12');   // номер места в штативе — в лоток
  const msg = lastRow(db);
  assert.equal(msg.status, 'unmatched');
  const r = lisMessageAttach(db, { id: msg.id, visit_service_id: card(db, ids.bio).day.code }, { id: 1, role: 'admin' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(blank(db, ids.cbc), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' });
  db.close();
});

test('тексты журнала говорят «день пациента»: прибор не кормит ни одной строки дня; прибор неизвестен', () => {
  const db = clinicCopy();
  addLines(db, [['coag', 20], ['oam', 21]]);
  bc(db, '90000101');
  const m = lastRow(db);
  assert.equal(m.status, 'unmatched');
  assert.match(m.detail, /^номер пробы «90000101» — этикетка дня пациента \d\d\.\d\d\.\d{4}: ни одну лабораторную строку этого дня пациента этот прибор не кормит/);
  ingestMessage(db, BC780('90000101'), '10.0.0.99', null);
  assert.match(lastRow(db).detail, /^номер пробы — этикетка дня пациента, а прибор этого сообщения неизвестен/);
  assert.equal(resultsOf(db), 0);
  db.close();
});

// ═══ Ревью P4 (2026-12-24) — LAB_PATIENT_BARCODE_V1 ═══════════════════════════════
// Два независимых ревью нашли на выдуманных данных: F1 — дневная пробирка
// переписывала утренний черновик (вопрос прибора отдавал тесты строк, у которых уже
// есть значения); F2 — строка визита следующей недели, заведённая сегодня, входила в
// сегодняшний номер; F3 — список дня отдавал номер дня пробирке со своей этикеткой;
// F5 — выданная моча другого визита делала сывороточный номер «неоднозначным»;
// F6 — «неоднозначно» советовало «Печать этикетки», а значок строки теперь печатает
// номер дня.
const LIPIDS = 45;
const wl = (db, number, deviceId = 1) => worklistLines(db, { deviceId, orderId: Number(number), bare: true, shown: number });
const listOf = (db, deviceId, o) => dayList(db, device(db, deviceId), o).samples.map((s) => [s.number, s.codes]);

// LAB_LATER_DRAW_V1 (решение владельца 2026-12-24) — было: «Липидограмма» шла под номером дня (копий 2), и
// рабочий список номера дня отдавал только CHOL. Теперь она назначена ПОСЛЕ того, как утреннюю пробирку
// BS-200 взяли (по первому результату), — поздний забор: своя этикетка (номер её строки); номер дня её не
// заполняет, вопрос по своей этикетке — только CHOL, GLU дневной пробирки утро не трогает. Время закреплено:
// секундами после местной полуночи (было NOW: при смене секунды между результатом и строкой случай менялся):
// всё закреплённое — раньше «сейчас», и значения, что приём пишет «сейчас», — позже (как в жизни). Окно —
// первые секунды дня, как у остальных проверок дня (G4).
const AT = (sec) => `strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime'), '+${sec} seconds', 'utc')`;
test('ревью P4, F1: утром «Биохимия» (визит 20) посчитана, днём «Липидограмма» (визит 21) на том же BS-200 — поздний забор: своя этикетка, вопрос по ней — только CHOL; утренний черновик цел', () => {
  const db = clinicCopy();
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (101, 20, 42, 'collected', ${AT(1)})`);
  bs(db, '90000101', 'GLU', '5.1');
  bs(db, '90000101', 'CREA', '80');
  db.exec(`UPDATE lab_results SET created_at = ${AT(2)} WHERE visit_service_id = 101`);
  const morning = { 'Глюкоза': '5.1', 'Креатинин': '80' };
  assert.deepEqual(blank(db, 101), morning, 'утро: значения записаны');
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (102, 21, ?, 'queued', ${AT(3)})`).run(LIPIDS);
  const { days, day } = card(db, 102);
  assert.deepEqual([day.code, day.copies, day.own.map((o) => [o.code, o.why, o.rowIds]), lineLabelCode(102, days)],
    ['90000101', 1, [['00000102', 'later', [102]]], '00000102'], 'днём — своя этикетка позднего забора; номер дня — утренней пробирке');
  const w = wl(db, day.code);
  // LAB_RERUN_V1 — было [['GLU', 'CREA'], [101]] («повторный прогон по решению человека»): посчитанная утренняя
  // пробирка, поставленная снова, гналась целиком. Теперь — «заказов нет»; повтор — «Повторить анализ».
  assert.deepEqual([w.ok, w.reason, w.codes], [false, 'done', undefined], 'номер дня — без позднего забора; утро посчитано — заказов нет');
  const own = wl(db, '00000102');
  assert.deepEqual([own.codes, own.lineIds, own.specimen], [['CHOL'], [102], 'Сыворотка'], 'своя этикетка — только тесты дневной пробирки');
  assert.deepEqual(ask(db, 'bs', '00000102').samples.map((s) => s.codes), [['CHOL']], 'вопрос прибора (ONE) по своей этикетке — только CHOL');
  bs(db, '00000102', 'CHOL', '4.2');
  assert.equal(lastRow(db).status, 'applied', lastRow(db).detail);
  bs(db, '00000102', 'GLU', '9.9');   // дневную пробирку прогнали и на глюкозу — в утро не идёт
  assert.deepEqual([blank(db, 101), blank(db, 102)], [morning, { 'Холестерин': '4.2' }]);
  bs(db, day.code, 'CHOL', '6.6');   // номер дня холестерин дневной строки не заполняет
  assert.deepEqual(blank(db, 102), { 'Холестерин': '4.2' });
  db.close();
});

test('ревью P4, F2: строка, заведённая сегодня на визит следующей недели (счёт плательщику — сразу в очередь), — не в сегодняшнем номере пациента; у неё свой номер по визиту', () => {
  const db = clinicCopy();
  db.exec(`INSERT INTO visits (id, patient_id, visit_date, status) VALUES (23, 7, ${NEXT_WEEK}, 'scheduled')`);
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (101, 20, 42, 'queued', ${NOW}), (102, 23, ?, 'queued', ${NOW})`).run(LIPIDS);
  const now = card(db, 101);
  assert.deepEqual([now.key, now.day.code, now.day.rowIds], ['p7|', '90000101', [101]], 'сегодня — номер пациента без строки следующей недели');
  const later = card(db, 102);
  assert.deepEqual([later.key, later.day.code, later.day.rowIds], ['v23', '90000102', [102]], 'визит в будущем — ключ визита, как до номера на пациента');
  assert.deepEqual(wl(db, '90000101').codes, ['GLU', 'CREA'], 'вопрос прибора по сегодняшнему номеру — без CHOL следующей недели');
  assert.deepEqual(listOf(db, 1), [['90000012', ['GLU', 'CREA']], ['90000101', ['GLU', 'CREA']], ['90000102', ['CHOL']]],
    'список дня: сегодняшний номер — без CHOL; строка следующей недели — своим номером (как прежде, по визиту)');
  bs(db, '90000101', 'GLU', '5.1');
  bs(db, '90000101', 'CREA', '80');
  bs(db, '90000101', 'CHOL', '4.2');
  assert.notEqual(lastRow(db).status, 'applied', lastRow(db).detail);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Глюкоза': '5.1', 'Креатинин': '80' }, {}], 'CHOL сегодняшней пробирки — не в заказ следующей недели');
  db.close();
});

test('ревью P4, F2: строку номера удалили — ключ дня не берётся из визита следующей недели', () => {
  const db = clinicCopy();
  db.exec(`INSERT INTO visits (id, patient_id, visit_date, status) VALUES (23, 7, ${NEXT_WEEK}, 'scheduled');
           INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
             (101, 20, 40, 'queued', ${NOW}), (102, 23, 41, 'queued', ${NOW}), (103, 21, 41, 'queued', ${NOW});`);
  const { day } = card(db, 101);
  assert.deepEqual([day.code, day.rowIds], ['90000101', [101, 103]]);
  db.exec('DELETE FROM visit_services WHERE id = 101');
  bc(db, day.code);
  assert.deepEqual([lastRow(db).status, lastRow(db).visit_service_id], ['applied', 103], lastRow(db).detail);
  assert.deepEqual([blank(db, 102), blank(db, 103)], [{}, { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }], 'ОАК следующей недели не тронут');
  db.close();
});

test('ревью P4, F3: повторный забор — список дня BC-780 отдаёт вечернюю пробирку её своей этикеткой; номер дня (утро посчитано) — нет; NEW — один раз', () => {
  const db = clinicCopy();
  addLines(db, [['cbc', 20, 'resulted'], ['cbc', 21]]);
  // Ревью P4b, G3 — утро посчитано целиком: значение у каждого теста ОАК (по тесту, не по строке).
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value, flag, source) VALUES
             (101, 'Лейкоциты', '6.0', 'normal', 'analyzer'), (101, 'Гемоглобин', '135', 'normal', 'analyzer')`);
  const { days, day } = card(db, 101);
  assert.deepEqual([day.code, day.own.map((o) => o.code), lineLabelCode(102, days)], ['90000101', ['00000102'], '00000102']);
  const others = [['90000011', ['WBC', 'HGB']], ['90000012', ['WBC', 'HGB']]];   // здание «B» и другой пациент
  assert.deepEqual(listOf(db, 3, { onlyNew: true }), [...others, ['00000102', ['WBC', 'HGB']]], 'NEW: вечерняя пробирка — её номером, как на этикетке');
  assert.deepEqual(listOf(db, 3, { onlyNew: true }), [], 'и больше не повторяется');
  assert.deepEqual(listOf(db, 3), [...others, ['00000102', ['WBC', 'HGB']]], 'DAY: то же; номера дня 90000101 нет — у его пробирки значения есть');
  bc(db, '00000102');
  assert.equal(lastRow(db).status, 'applied', lastRow(db).detail);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{ 'Лейкоциты': '6.0', 'Гемоглобин': '135' }, { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }], 'вечер — в вечернюю строку, утро цело');
  assert.deepEqual(listOf(db, 3), others);
  // Ревью P4b, G3 — у утра стёрт гемоглобин (пробелы — не значение): номер дня — снова, только HGB.
  db.exec(`UPDATE lab_results SET value = '  ' WHERE visit_service_id = 101 AND parameter = 'Гемоглобин'`);
  assert.deepEqual(listOf(db, 3), [...others, ['90000101', ['HGB']]]);
  db.close();
});

test('ревью P4, F3: моча и сыворотка на одном BS-200 через визиты — список дня BS-200 отдаёт обе пробирки их своими этикетками; BC-780 — номер дня', () => {
  const db = clinicCopy();
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (101, 20, 42, 'queued', ${NOW}), (102, 21, 41, 'queued', ${NOW}), (103, 21, 44, 'queued', ${NOW})`).run();
  assert.deepEqual(listOf(db, 1), [['90000012', ['GLU', 'CREA']], ['00000101', ['GLU', 'CREA']], ['00000103', ['UPRO']]],
    'номер дня на этом приборе «неоднозначно» — его в списке нет, пробирки — своими этикетками');
  assert.deepEqual(listOf(db, 3), [['90000011', ['WBC', 'HGB']], ['90000012', ['WBC', 'HGB']], ['90000101', ['WBC', 'HGB']]]);
  db.close();
});

test('ревью P4, F5: «Белок мочи» другого визита выдан или по нему возврат — номер дня ведёт сыворотку: рабочий список GLU, CREA, результат без материала записан', () => {
  for (const closed of ['completed', 'refunded']) {
    const db = clinicCopy();
    db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
               (101, 20, 44, '${closed === 'completed' ? 'completed' : 'queued'}', ${NOW}), (102, 21, 42, 'queued', ${NOW})`);
    if (closed === 'refunded') db.exec(`INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 101, 1)`);
    else assert.deepEqual([card(db, 102).day.code, card(db, 102).day.own], ['90000102', []], 'карточка: номер дня, исключения нет');
    const w = wl(db, '90000102');
    assert.deepEqual([w.ok, w.codes, w.lineIds], [true, ['GLU', 'CREA'], [102]], closed + ': ' + w.why);
    bs(db, '90000102', 'GLU', '5.1', '');
    bs(db, '90000102', 'CREA', '80', '');
    assert.equal(lastRow(db).status, 'applied', closed + ': ' + lastRow(db).detail);
    assert.deepEqual([blank(db, 101), blank(db, 102)], [{}, { 'Глюкоза': '5.1', 'Креатинин': '80' }], closed);
    db.close();
  }
});

test('ревью P4, F5: проба мочи (прибор назвал материал) при выданной моче другого визита — к выданной строке (подтверждает человек), не в бланк строки без материала', () => {
  const db = clinicCopy();
  db.exec(`INSERT INTO services (id, name, is_lab, specimen) VALUES (46, 'Креатинин', 1, NULL), (47, 'Креатинин мочи', 1, 'Моча')`);
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 1, name: 'Креатинин', lines: [['CREA', 'Креатинин', 'CREA']] });
  bindPanel(db, { id: 47, serviceId: 47, deviceId: 1, name: 'Креатинин мочи', lines: [['CREA', 'Креатинин мочи', 'CREA']] });
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (101, 20, 47, 'completed', ${NOW}), (102, 21, 46, 'queued', ${NOW})`);
  bs(db, '90000102', 'CREA', '9.1', 'urine');
  assert.notEqual(lastRow(db).status, 'applied', lastRow(db).detail);
  assert.deepEqual([blank(db, 101), blank(db, 102)], [{}, {}], 'креатинин мочи — не в бланк строки без материала (ревью S3, L-5)');
  bs(db, '90000102', 'CREA', '80', '');
  assert.deepEqual(blank(db, 102), { 'Креатинин': '80' }, 'проба без материала — в строку в работе: выданная моча «неоднозначно» больше не делает');
  db.close();
});

test('ревью P4, F5: «Белок мочи» другого визита ещё не оплачен — по-прежнему «неоднозначно» (стаканчик мочи бывает на приборе до оплаты); совет — «Привязать», не «Печать этикетки»', () => {
  const db = clinicCopy();
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (101, 20, 44, 'added', ${NOW}), (102, 21, 42, 'queued', ${NOW})`);
  const w = wl(db, '90000102');
  assert.deepEqual([w.ok, w.reason], [false, 'ambiguous'], w.why);
  bs(db, '90000102', 'GLU', '5.1', '');
  const m = lastRow(db);
  assert.equal(m.status, 'unmatched');
  assert.match(m.detail, /^неоднозначно: номер пробы «90000102» — этикетка дня пациента/);
  assert.match(m.detail, /моча: «Белок мочи» \(№ 101\); сыворотка: «Биохимия» \(№ 102\)/);
  assert.match(m.detail, /кнопкой «Привязать»/);
  assert.doesNotMatch(m.detail, /Печать этикетки/);
  assert.deepEqual(blank(db, 102), {});
  db.close();
});

test('ревью P4, F6: «неоднозначно» по одинаковым анализам советует снять лишний заказ или «Привязать», а не «Печать этикетки» (значок строки печатает номер дня)', () => {
  const db = clinicCopy();
  addLines(db, [['cbc', 20], ['cbc', 21]]);   // ОАК выставлен в обоих визитах, оба ждут забора — одна пробирка
  const { day } = card(db, 101);
  assert.deepEqual([day.code, day.copies, day.own], ['90000101', 1, []]);
  bc(db, day.code);
  const m = lastRow(db).detail;
  assert.match(m, /^неоднозначно: номер пробы «90000101» — этикетка дня пациента/);
  assert.match(m, /одни и те же анализы этого прибора — в нескольких открытых заказах дня пациента/);
  assert.match(m, /снимите лишний заказ/);
  assert.match(m, /кнопкой «Привязать»/);
  assert.doesNotMatch(m, /Печать этикетки/);
  assert.equal(resultsOf(db), 0);
  db.close();
});

// ═══ Ревью P4b (2026-12-24) — LAB_PATIENT_BARCODE_V1 ══════════════════════════════
// Проверка исправлений P4: G1 — после F5 повторный прогон выданной мочи без материала
// переписывал сывороточный креатинин; G2 — этикетка повторного забора отдавала прибору и
// посчитанные тесты соседей по визиту (вечерний холестерин переписывал утренний); G3 —
// «без значения» считалось по строке, а не по тесту: строка наполовину выпадала.
test('ревью P4b, G1: выданный или возвращённый «Креатинин мочи» другого визита — повторный прогон мочи без материала «неоднозначно», сывороточный креатинин не переписан', () => {
  for (const closed of ['completed', 'refunded']) {
    const db = clinicCopy();
    db.exec(`INSERT INTO services (id, name, is_lab, specimen) VALUES (47, 'Креатинин мочи', 1, 'Моча')`);
    bindPanel(db, { id: 47, serviceId: 47, deviceId: 1, name: 'Креатинин мочи', lines: [['CREA', 'Креатинин мочи', 'CREA']] });
    db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
               (101, 20, 47, '${closed === 'completed' ? 'completed' : 'queued'}', ${NOW}), (102, 21, 42, 'queued', ${NOW})`);
    if (closed === 'refunded') db.exec(`INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 101, 1)`);
    assert.deepEqual(wl(db, '90000101').codes, ['GLU', 'CREA'], closed + ': рабочий список — как F5 (сообщения ещё нет)');
    bs(db, '90000101', 'GLU', '5.1', '');
    bs(db, '90000101', 'CREA', '80', 'serum');
    const serum = { 'Глюкоза': '5.1', 'Креатинин': '80' };
    assert.deepEqual(blank(db, 102), serum, closed + ': сыворотка посчитана — GLU без материала (у мочи его нет), CREA с материалом');
    bs(db, '90000101', 'CREA', '9.1', '');   // утренний стаканчик мочи прогнали снова; материал прибор не назвал (LIS Proxy)
    const m = lastRow(db);
    assert.equal(m.status, 'unmatched', closed + ': ' + m.detail);
    assert.match(m.detail, /^неоднозначно: номер пробы «90000101» — этикетка дня пациента/, closed);
    assert.match(m.detail, /моча: «Креатинин мочи» \(№ 101\); сыворотка: «Биохимия» \(№ 102\)/, closed);
    assert.deepEqual([blank(db, 101), blank(db, 102)], [{}, serum], closed + ': ничего не записано, сыворотка не переписана');
    db.close();
  }
});

test('ревью P4b, G2: этикетка повторного забора — вопрос прибора отдаёт тесты своей строки и только те тесты соседей по визиту, у которых нет значения', () => {
  const db = clinicCopy();
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
                (101, 20, 42, 'resulted', ${NOW}), (102, 20, ?, 'resulted', ${NOW}), (103, 20, 42, 'queued', ${NOW})`).run(LIPIDS);
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (101, 'Глюкоза', '5.1'), (101, 'Креатинин', '80')`);
  const { days, day } = card(db, 103);
  assert.deepEqual([day.code, day.own.map((o) => [o.code, o.why]), lineLabelCode(103, days)], ['90000101', [['00000103', 'repeat']], '00000103']);
  const w = wl(db, '00000103');
  // LAB_LATER_DRAW_V1 (ревью R5, находка 2) — было [['GLU', 'CREA', 'CHOL'], [103, 102]]: соседи по визиту
  // отдавали холестерин УТРЕННЕЙ пробирки, и вечерняя кровь писала в утренний заказ. Своя этикетка ведёт
  // строки своей пробирки (повторный забор — 103): холестерин утра — номером дня.
  assert.deepEqual([w.codes, w.lineIds], [['GLU', 'CREA'], [103]], 'своя этикетка — только тесты вечерней пробирки');
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (102, 'Холестерин', '4.0')`);
  const w2 = wl(db, '00000103');
  assert.deepEqual([w2.codes, w2.lineIds], [['GLU', 'CREA'], [103]], 'утро посчитано — только тесты вечерней строки: её CHOL утренний не перепишет');
  assert.deepEqual(ask(db, 'bs', '00000103').samples.map((s) => s.codes), [['GLU', 'CREA']], 'вопрос прибора (ONE)');
  assert.deepEqual(listOf(db, 1), [['90000012', ['GLU', 'CREA']], ['00000103', ['GLU', 'CREA']]], 'список дня: номер дня (всё посчитано) — нет; вечерняя пробирка — её этикеткой');
  // Ревью P4b, P1e — значения у всех тестов набора (вечер посчитан тоже); список дня такую пробирку не отдаёт.
  // LAB_RERUN_V1 — и вопрос о ней — «заказов нет» (было: повторный прогон всех тестов её пробирки).
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (103, 'Глюкоза', '5.3'), (103, 'Креатинин', '82')`);
  const w3 = wl(db, '00000103');
  assert.deepEqual([w3.ok, w3.reason], [false, 'done'], 'всё посчитано — заказов нет');
  const a3 = ask(db, 'bs', '00000103');
  assert.deepEqual([a3.found, a3.reason, a3.samples], ['NONE', 'done', []]);
  assert.deepEqual(listOf(db, 1), [['90000012', ['GLU', 'CREA']]], 'список дня: ждущего нет — пробирки нет');
  db.close();
});

test('ревью P4b, G3: «без значения» — по тесту: «Биохимия» наполовину (GLU есть, CREA нет), «Липидограмма» ждёт — вопрос и список дня отдают CREA и CHOL; номер в работе, пока есть тест без значения', () => {
  const db = clinicCopy();
  db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (101, 20, 42, 'collected', ${NOW}), (102, 21, ?, 'collected', ${NOW})`).run(LIPIDS);
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (101, 'Глюкоза', '5.1'), (101, 'Креатинин', '  ')`);   // пробелы — не значение
  const one = () => { const w = wl(db, '90000101'); return [w.codes, w.lineIds, w.lineCodes.map((l) => [l.lineId, l.codes])]; };
  const day = () => listOf(db, 1).filter(([n]) => n === '90000101');
  assert.deepEqual(one(), [['CREA', 'CHOL'], [101, 102], [[101, ['CREA']], [102, ['CHOL']]]]);
  assert.deepEqual(day(), [['90000101', ['CREA', 'CHOL']]]);
  db.exec(`INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (102, 'Холестерин', '4.2')`);
  assert.deepEqual(one(), [['CREA'], [101], [[101, ['CREA']]]], 'у каждой строки есть значение, а у CREA нет — номер остаётся в работе');
  assert.deepEqual(day(), [['90000101', ['CREA']]]);
  db.exec(`UPDATE lab_results SET value = '80' WHERE visit_service_id = 101 AND parameter = 'Креатинин'`);
  // LAB_RERUN_V1 — было ['GLU', 'CREA', 'CHOL'] (повторный прогон по решению человека): теперь «заказов нет».
  assert.deepEqual([wl(db, '90000101').ok, wl(db, '90000101').reason], [false, 'done'], 'значения у всех тестов — заказов нет');
  assert.deepEqual(day(), [], 'список дня его не отдаёт');
  db.close();
});
