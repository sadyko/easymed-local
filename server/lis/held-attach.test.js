// LIS_HELD_ATTACH_V1 (находка клиники 2026-12-25, XN-350) — «ПРИВЯЗАТЬ» СТРОКУ, КОТОРУЮ ДЕРЖАЛ «ПОВТОР».
// docs/specs/2026-12-25-lis-held-attach-design.md.
//
// Пробирку с номером дня прогнали снова, значения другие. Приём держит её (N1): в лотке
// «повтор: значения отличаются от уже записанных (…) — проверьте пробу; принять новые
// значения — «Привязать»». Лаборант нажал «Привязать» с номером, который подставило
// окно (номер строки лотка — 8 цифр, значит скан этикетки, LAB_SCAN_BIND_V1), и сервер
// отказал: «этот заказ пробу не принял … Проверьте номер заказа». Скан шёл в приём, как
// прибор, и «повтор» держал снова — совет лотка не работал ни для номера дня, ни для
// этикетки строки.
//
// Теперь скан строки, которую держал «повтор», — решение человека принять новые
// значения: приём снимает «повтор» со спора, который человек видел (код и два числа из
// lab_device_messages.disputes), и только в заказах той же пробирки (среди них — заказ,
// к которому строка привязана). Этикетка другой пробирки — все ворота, «повтор» тоже, а
// отказ говорит, что сказал приём, а не «проверьте номер заказа».
//
// Данные выдуманные: «Пробный Пётр», «Тестова Анна», номера 90000101, 00000012.
process.env.TZ = 'Asia/Tashkent';
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { ingestMessage } = await import('./ingest.js');
const { lisMessageAttach } = await import('../services/rpc/lis.js');
const { openDb } = await import('../db/connection.js');
const { freshDb, bindPanel, lastRow, blank, tray, addProxyDevice } = await import('../test-helpers/lisproxy-clinic.js');
const { buildOru } = await import('./lisproxy-form.js');
const { attachInput } = await import('../../public/js/shared/lab-scan.js');
const { STRINGS } = await import('../../public/js/admin/i18n-strings.js');

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
const ADMIN = { id: 1, role: 'admin' };
const seg = (...s) => s.join('\r');
let n = 0;
// BC-780 — провод гематологии Mindray: номер пробы — OBR-3, по прогону — всё одним сообщением.
const BC780 = (sample, obx) => seg(
  `MSH|^~\\&|BC-780|Mindray|||20261225090000||ORU^R01|${++n}|P|2.3.1||||||UNICODE`,
  'PID|1||^^^^MR', 'PV1|1',
  `OBR|1||${sample}|00001^Automated Count^99MRC|||20261225090000`,
  ...obx.map(([c, v], i) => `OBX|${i + 1}|NM|${c}||${v}|10*9/L|4.0-10.0|N|||F`));
// BS-200 — провод биохимии Mindray: номер — OBR-2, один тест в сообщении (серия).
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
const row = (db, id) => db.prepare('SELECT * FROM lab_device_messages WHERE id = ?').get(id);
const rowCount = (db) => db.prepare('SELECT COUNT(*) c FROM lab_device_messages').get().c;
const attachErr = (db, args) => {
  try { lisMessageAttach(db, args, ADMIN); } catch (e) { return e; }
  assert.fail('ожидался отказ «Привязать»');
};

// ═══ Клиника ══════════════════════════════════════════════════════════════════
// BC-780 (№ 3) и BS-200 (№ 1), добавлены. «Пробный Пётр» (7): визиты 20 и 21 — сегодня.
// «Тестова Анна» (8): визит 30 — сегодня, ОАК № 12 на том же BC-780. Строки Петра — 101…
const SERVICE = { coag: 40, cbc: 41, bio: 42, ret: 46 };
function seedClinic(db) {
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed) VALUES
      (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1),
      (1, 'BS-200', 'mindray-bs-200', 'mllp', '10.0.0.40', NULL, 1, 0, 1, 1);
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (7, 'Пробный Пётр Тестович', 'Пробный', 'Пётр', 'Тестович', '1980-01-01', 'male'),
      (8, 'Тестова Анна', 'Тестова', 'Анна', '', '1990-01-01', 'female');
    INSERT INTO visits (id, patient_id, visit_date, status, sync_origin) VALUES
      (20, 7, ${NOW}, 'arrived', NULL), (21, 7, ${NOW}, 'arrived', NULL), (30, 8, ${NOW}, 'arrived', NULL);
    INSERT INTO services (id, name, is_lab, specimen) VALUES
      (40, 'Коагулограмма', 1, 'Плазма'), (41, 'Общий анализ крови', 1, 'Кровь'),
      (42, 'Биохимия', 1, 'Сыворотка'), (46, 'Ретикулоциты', 1, 'Кровь');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (12, 30, 41, 'queued', ${NOW});`);
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 3, name: 'Ретикулоциты', lines: [['RET', 'Ретикулоциты', 'RET']] });
  bindPanel(db, { id: 42, serviceId: 42, deviceId: 1, name: 'Биохимия', lines: [['GLU', 'Глюкоза', 'GLU'], ['CREA', 'Креатинин', 'CREA']] });
}
// Миграции — один раз; каждый случай — своя копия базы.
const SNAP = (() => { const db = freshDb(); seedClinic(db); const s = db.serialize(); db.close(); return s; })();
/** Копия клиники и строки Петра [ключ анализа, визит] по порядку → № 101, 102, … */
function clinic(lines) {
  const db = openDb(SNAP);
  lines.forEach(([key, visitId], i) => db.prepare(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (?, ?, ?, 'queued', ${NOW})`)
    .run(101 + i, visitId, SERVICE[key]));
  return db;
}
/** Первый прогон пробирки лёг, второй с другими значениями — строка «повтор» (N1). */
function heldAfter(db, sample, first, second) {
  bc(db, sample, first);
  assert.equal(lastRow(db).status, 'applied', 'первый прогон: ' + lastRow(db).detail);
  bc(db, sample, second);
  const m = lastRow(db);
  assert.equal(m.status, 'unmapped');
  assert.match(m.detail, /повтор: значения отличаются от уже записанных/);   // у пробирки нескольких заказов — «заказ № N …: повтор …»
  assert.ok(m.disputes, 'спор — структурой');
  return m;
}
/** Номер, который подставляет окно «Привязать» (lab-devices.js attach): номер строки лотка без нулей впереди. */
const prefill = (m) => attachInput(String(m.sample_id).replace(/^lab[-_ ]?/i, '').replace(/^0+/, ''));

// ═══ Находка клиники ═════════════════════════════════════════════════════════
test('находка клиники: «повтор» номера дня — «Привязать» с подставленным номером (скан) принимает новые значения; строка лотка разобрана', () => {
  const db = clinic([['cbc', 20]]);
  const m = heldAfter(db, '90000101', [WBC('13'), HGB('140')], [WBC('8.77'), HGB('140')]);
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '13', 'Гемоглобин': '140' }, 'приём держит: бланк не тронут');
  const typed = prefill(m);
  assert.deepEqual(typed, { label: '90000101' }, 'окно подставляет номер дня — это скан, не номер заказа');

  const r = lisMessageAttach(db, { id: m.id, ...typed }, ADMIN);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.status, 'applied', r.detail);
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '8.77', 'Гемоглобин': '140' }, 'новые значения в бланке');
  assert.ok(row(db, m.id).resolved_at, 'строка «повтор» ушла из лотка');
  assert.equal(tray(db).length, 0);
  const rec = lastRow(db);
  assert.notEqual(rec.id, m.id);
  assert.equal(rec.sample_id, '90000101');
  assert.equal(rec.visit_service_id, 101);
  assert.equal(rec.disputes, null, 'спора больше нет');
  assert.match(rec.detail, /повтор принят \(«Привязать»\): значения заменены \(Лейкоциты 13 → 8\.77\)/, 'замена — в журнале, не молча');
  assert.match(rec.detail, /повторная передача: 718-7\^HGB\^LN/);
  assert.match(rec.detail, /привязано по этикетке пробирки \(прибор прислал «90000101»\)/);
  db.close();
});

test('как в клинике: XN-350 через переадресатор (провод LabPC) — «повтор» номера дня, «Привязать» с подставленным номером принимает новые значения', () => {
  const db = openDb(SNAP);
  db.exec(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed) VALUES
             (5, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.70', NULL, 1, 0, 1, 1);
           INSERT INTO services (id, name, is_lab, specimen) VALUES (47, 'ОАК (XN-350)', 1, 'Кровь');
           INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (101, 20, 47, 'queued', ${NOW});`);
  bindPanel(db, { id: 47, serviceId: 47, deviceId: 5, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['PLT', 'Тромбоциты', 'PLT']] });
  // HL7 переадресателя для ASTM-прибора (new lis, src/astm/read.js toForwarderOru): MSH-4 «LabPC», номер — OBR-3.
  const xn = (sample, rows) => ingestMessage(db, [`MSH|^~\\&|XN-350|LabPC|||20261225150000||ORU^R01|${++n}|P|2.3.1`, `OBR|1||${sample}`,
    ...rows.map(([code, value, unit], i) => `OBX|${i + 1}|NM|${code}^^SYSMEX||${value}|${unit}||||||F`)].join('\r') + '\r', '10.0.0.70', 5);
  xn('90000101', [['WBC', '13', '10*3/uL'], ['PLT', '231', '10*3/uL']]);
  assert.equal(lastRow(db).status, 'applied', lastRow(db).detail);
  xn('90000101', [['WBC', '8.77', '10*3/uL'], ['PLT', '231', '10*3/uL']]);
  const m = lastRow(db);
  assert.equal(m.status, 'unmapped');
  assert.match(m.detail, /^повтор: значения отличаются от уже записанных \(Лейкоциты 13 → 8\.77\)/);
  const r = lisMessageAttach(db, { id: m.id, ...prefill(m) }, ADMIN);
  assert.equal(r.status, 'applied', r.detail);
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '8.77', 'Тромбоциты': '231' });
  assert.equal(tray(db).length, 0);
  db.close();
});

test('номер дня кормит строки ДВУХ визитов (ОАК — во втором): скан берёт оба заказа пробирки; номер первой строки (ручная привязка) их не находит', () => {
  // 101 «Коагулограмма» (визит 20, прибор не кормит) — ключ дня; 102 ОАК и 103 «Ретикулоциты» — визит 21.
  const db = clinic([['coag', 20], ['cbc', 21], ['ret', 21]]);
  const m = heldAfter(db, '90000101', [WBC('13'), HGB('140'), RET('1.1')], [WBC('8.77'), HGB('141'), RET('1.4')]);
  assert.deepEqual(blank(db, 102), { 'Лейкоциты': '13', 'Гемоглобин': '140' });
  assert.deepEqual(blank(db, 103), { 'Ретикулоциты': '1.1' });
  assert.equal(JSON.parse(m.disputes).length, 3, 'споры обоих заказов пробирки');
  // Почему не ручная привязка к одному номеру: номер первой строки дня (101) — визит 20,
  // где BC-780 не кормит ничего; ОАК и «Ретикулоциты» — в визите 21.
  const e = attachErr(db, { id: m.id, visit_service_id: 101 });
  assert.match(e.message, /Проверьте номер заказа/);
  assert.equal(row(db, m.id).resolved_at, null);

  const r = lisMessageAttach(db, { id: m.id, ...prefill(m) }, ADMIN);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(blank(db, 102), { 'Лейкоциты': '8.77', 'Гемоглобин': '141' });
  assert.deepEqual(blank(db, 103), { 'Ретикулоциты': '1.4' });
  assert.ok(row(db, m.id).resolved_at);
  assert.equal(tray(db).length, 0);
  db.close();
});

// ═══ Другая пробирка — все ворота ════════════════════════════════════════════
test('скан этикетки ДРУГОГО пациента у строки «повтор» — «повтор» держит и там, даже если числа спора совпали; отказ говорит причину приёма, а не «проверьте номер заказа»', () => {
  const db = clinic([['cbc', 20]]);
  // ОАК «Тестовой Анны» — свой прогон, и по совпадению те же числа, что первый прогон Петра:
  // спор по её заказу (13 → 8.77) — тот же, что в строке Петра. Принимать его нельзя: другая пробирка.
  bc(db, '00000012', [WBC('13'), HGB('140')]);
  assert.deepEqual(blank(db, 12), { 'Лейкоциты': '13', 'Гемоглобин': '140' });
  const m = heldAfter(db, '90000101', [WBC('13'), HGB('140')], [WBC('8.77'), HGB('140')]);
  const rows = rowCount(db);

  const e = attachErr(db, { id: m.id, label: '00000012' });
  assert.equal(e.status, 409);
  assert.match(e.message, /^Привязка не сделана: по этикетке 00000012 приём пробу не принял — повтор: значения отличаются от уже записанных \(Лейкоциты 13 → 8\.77\)/);
  assert.match(e.message, /Значения в прежнем заказе не тронуты, строка осталась в лотке\.$/);
  assert.doesNotMatch(e.message, /Проверьте номер заказа/, 'номер заказа никто не набирал');
  assert.doesNotMatch(e.message, /привязано по этикетке/, 'пометка журнала — не причина');
  // Экран переводит отказ шаблоном (V3120_I18N): шаблон — статья словаря, значения — отдельно.
  assert.equal(e.template, 'Привязка не сделана: по этикетке {label} приём пробу не принял — {reason}. Значения в прежнем заказе не тронуты, строка осталась в лотке.');
  assert.equal(e.params.label, '00000012');
  assert.ok(STRINGS[e.template] && STRINGS[e.template].en && STRINGS[e.template].uz, 'статья словаря на трёх языках');

  assert.deepEqual(blank(db, 12), { 'Лейкоциты': '13', 'Гемоглобин': '140' }, 'чужой бланк не тронут');
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '13', 'Гемоглобин': '140' });
  assert.equal(row(db, m.id).resolved_at, null, 'строка в лотке');
  assert.equal(rowCount(db), rows, 'привязка откатилась целиком: новой строки журнала нет');
  db.close();
});

test('та же пробирка, но бланк изменился после строки «повтор» (принят другой прогон) — спора, который видел человек, больше нет: держит, отказ с причиной; номер заказа — принимает', () => {
  const db = clinic([['cbc', 20]]);
  const r2 = heldAfter(db, '90000101', [WBC('13'), HGB('140')], [WBC('8.77'), HGB('141')]);
  bc(db, '90000101', [WBC('9.1'), HGB('140')]);
  const r3 = lastRow(db);
  assert.match(r3.detail, /^повтор: /);
  assert.equal(lisMessageAttach(db, { id: r3.id, ...prefill(r3) }, ADMIN).ok, true);
  assert.equal(blank(db, 101)['Лейкоциты'], '9.1', 'принят третий прогон');

  // Спор HGB (140 → 141) — тот, что видел человек, а WBC (9.1 → 8.77) — новый: заказ целиком держится.
  // LAB_RERUN_V1 (п. 9) — отказ говорит, что делать: прежде здесь был журнал приёма с советом
  // «принять новые значения — «Привязать»» — по кругу. Строка лотка (её журнал) не меняется.
  const detailBefore = row(db, r2.id).detail;
  const e = attachErr(db, { id: r2.id, ...prefill(r2) });
  assert.equal(e.message, 'Привязка не сделана: значения в бланке заказа № 101 изменились после этой строки лотка (Лейкоциты 9.1 → 8.77) — чтобы принять значения этой строки, привяжите её по номеру заказа 101. Значения в бланке не тронуты, строка осталась в лотке.');
  assert.equal(e.template, 'Привязка не сделана: значения в бланке заказа № {order} изменились после этой строки лотка ({changes}) — чтобы принять значения этой строки, привяжите её по номеру заказа {order}. Значения в бланке не тронуты, строка осталась в лотке.', 'переводится шаблоном');
  assert.equal(row(db, r2.id).detail, detailBefore, 'текст строки лотка не тронут');
  assert.doesNotMatch(e.message, /повтор принят/, 'не принято ничего — и не сказано');
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '9.1', 'Гемоглобин': '140' }, 'бланк не тронут: два прогона в одном бланке не смешиваются');
  assert.equal(row(db, r2.id).resolved_at, null);
  // Ручная привязка (номер заказа) — как прежде: «повтор» не держит.
  const manual = lisMessageAttach(db, { id: r2.id, visit_service_id: 101 }, ADMIN);
  assert.equal(manual.ok, true);
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '8.77', 'Гемоглобин': '141' });
  db.close();
});

// ═══ Строка без «повтора» — как прежде ═══════════════════════════════════════
test('строка, которую «повтор» не держал («Inv.», штрихкод не прочитан), — скан как прежде: «повтор» держит; новая строка «повтор» — скан принимает', () => {
  const db = clinic([['cbc', 20]]);
  bc(db, '00000101', [WBC('7.25'), HGB('140')]);
  bc(db, 'Inv.114246_2-3', [WBC('9.9'), HGB('140')]);
  const inv = lastRow(db);
  assert.equal(inv.status, 'unmatched');
  assert.equal(inv.disputes, null);
  const r = lisMessageAttach(db, { id: inv.id, label: '00000101' }, ADMIN);
  assert.match(r.detail, /^повтор: значения отличаются от уже записанных \(Лейкоциты 7\.25 → 9\.9\)/, 'держит, как прежде');
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '7.25', 'Гемоглобин': '140' }, 'черновик не переписан');
  const held = lastRow(db);
  assert.equal(held.sample_id, '00000101');
  assert.equal(held.visit_service_id, 101);
  // Теперь это строка «повтор» при заказе: её «Привязать» — решение человека. Окно у
  // этикетки строки (нули впереди) подставляет номер заказа — ручная привязка; сканер
  // пишет этикетку как есть — скан.
  assert.deepEqual(prefill(held), { orderId: 101 });
  const again = lisMessageAttach(db, { id: held.id, label: '00000101' }, ADMIN);
  assert.equal(again.status, 'applied', again.detail);
  assert.equal(blank(db, 101)['Лейкоциты'], '9.9');
  db.close();
});

test('ручная привязка (номер заказа) — как прежде: «повтор» не держит, журнал «привязано вручную»; заказ, который пробу не принял, — прежний отказ', () => {
  const db = clinic([['cbc', 20]]);
  const m = heldAfter(db, '90000101', [WBC('13'), HGB('140')], [WBC('8.77'), HGB('140')]);
  const e = attachErr(db, { id: m.id, visit_service_id: 999 });   // номер заказа с опечаткой — заказа нет
  assert.equal(e.message, 'Привязка не сделана: этот заказ пробу не принял — значения в прежнем заказе не тронуты, строка осталась в лотке. Проверьте номер заказа.');
  const r = lisMessageAttach(db, { id: m.id, visit_service_id: 101 }, ADMIN);
  assert.equal(r.ok, true);
  assert.equal(r.detail, 'привязано вручную');
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '8.77', 'Гемоглобин': '140' });
  db.close();
});

// ═══ Серия и LIS Proxy — не задеты ═══════════════════════════════════════════
test('серия (BS-200): «повтор» уже записал новое значение — скан строки принимает, как и до правки; бланк — новое значение', () => {
  const db = clinic([['bio', 20]]);
  bs(db, '90000101', 'GLU', '5.1');
  bs(db, '90000101', 'CREA', '80');
  assert.equal(lastRow(db).status, 'applied', lastRow(db).detail);
  bs(db, '90000101', 'GLU', '5.4');
  const m = lastRow(db);
  assert.equal(m.status, 'unmapped');
  assert.match(m.detail, /^повтор: GLU \(GLU\): было 5\.1, в бланке 5\.4/);
  assert.deepEqual(blank(db, 101), { 'Глюкоза': '5.4', 'Креатинин': '80' }, 'серия пишет сразу');
  const r = lisMessageAttach(db, { id: m.id, ...prefill(m) }, ADMIN);
  assert.equal(r.status, 'applied', r.detail);
  assert.doesNotMatch(r.detail, /повтор принят/, 'серию «повтор» не держал — принимать нечего');
  assert.deepEqual(blank(db, 101), { 'Глюкоза': '5.4', 'Креатинин': '80' });
  assert.equal(tray(db).length, 0);
  db.close();
});

test('LIS Proxy (BC-780 через прокси): группа строк «повтор» одной пробирки — скан каждой строки по очереди (как экран) принимает все', () => {
  const db = clinic([['cbc', 20]]);
  addProxyDevice(db, { id: 2, name: 'bc780x', label: 'LABPC', profile: 'mindray-bc-780' });
  db.prepare('UPDATE lab_panels SET device_id = 2 WHERE id = 41').run();
  db.prepare('UPDATE lab_panel_analytes SET device_code_confirmed_device_id = 2 WHERE panel_id = 41').run();
  const proxy = (code, res) => ingestMessage(db, buildOru({ code, res, barcode: '00000101' }), '127.0.0.1', 2);
  proxy('WBC', '13'); proxy('HGB', '140');
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '13', 'Гемоглобин': '140' });
  proxy('WBC', '8.77'); proxy('HGB', '141');
  const group = tray(db);
  assert.equal(group.length, 2, 'строка на значение');
  assert.ok(group.every((g) => g.disputes && g.sample_id === '00000101'));
  for (const g of group) assert.equal(lisMessageAttach(db, { id: g.id, label: '00000101' }, ADMIN).ok, true);
  assert.deepEqual(blank(db, 101), { 'Лейкоциты': '8.77', 'Гемоглобин': '141' });
  assert.equal(tray(db).length, 0);
  db.close();
});
