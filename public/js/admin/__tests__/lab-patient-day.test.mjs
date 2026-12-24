// LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24) — ОДИН НОМЕР НА ПАЦИЕНТА В ДЕНЬ.
//
// Чистые правила views/lab-tube.js (docs/specs/2026-12-24-lab-patient-barcode-design.md, 5.1):
//   • строки могут быть из РАЗНЫХ визитов пациента — день каждой строки считается
//     по дню ЕЁ визита (opts.visitDateOf); без него — прежний opts.visitDate;
//   • ключ пробирки (день + стадия + прибор + материал) визита не знает: ОАК одного
//     визита и ретикулоциты другого на одном BC-780 — одна пробирка;
//   • исключения (повторный забор, моча + другой материал на одном приборе) — по
//     всем строкам дня пациента, у их пробирок свои этикетки, как прежде;
//   • patientDayKey — чей это номер: пациент + здание, визит без пациента — сам визит;
//   • lineLabelCode — что печатает значок строки «Печать этикетки»: то же, что карточка.
process.env.TZ = 'Asia/Tashkent';

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { tubeGroups, dayLabels, patientDayKey, lineLabelCode } = await import('../views/lab-tube.js');

const TODAY = '2026-12-24';
const COAG = { name: 'Коагулограмма', is_lab: 1, specimen: 'Плазма' };
const CBC = { name: 'ОАК', is_lab: 1, specimen: 'Кровь' };
const RET = { name: 'Ретикулоциты', is_lab: 1, specimen: 'Кровь' };
const BIO = { name: 'Биохимия', is_lab: 1, specimen: 'Сыворотка' };
const GLU = { name: 'Глюкоза', is_lab: 1, specimen: 'Сыворотка' };
const UPRO = { name: 'Белок мочи', is_lab: 1, specimen: 'Моча' };
// Услуга → прибор: 41 ОАК и 44 ретикулоциты — BC-780 (3); 42 биохимия, 43 белок мочи, 46 глюкоза — BS-200 (1).
const DEVICES = { 41: 3, 44: 3, 42: 1, 43: 1, 46: 1 };
const row = (id, visitId, serviceId, services, status = 'queued', extra = {}) => ({
    id, visit_id: visitId, service_id: serviceId, status, sync_origin: null,
    created_at: '2026-12-24T05:00:00Z', scheduled_at: null, sample_collected_at: null,
    services, ...extra,
});
// День визита каждой строки — как у экрана лаборатории (state.patientMap: visit_id → { visit_date, patient }).
const VISITS = {
    20: { visit_date: '2026-12-24T04:00:00Z', patient: { id: 7, full_name: 'Пробный Пётр' } },   // приём у врача
    21: { visit_date: '2026-12-24T06:00:00Z', patient: { id: 7, full_name: 'Пробный Пётр' } },   // отдельный визит в лабораторию
};
const visitDateOf = (r) => (VISITS[r.visit_id] || {}).visit_date || null;

test('LAB_PATIENT_BARCODE_V1: строки двух визитов пациента — один номер дня; копий — по пробиркам; пробирка визита не знает', () => {
    const rows = [
        row(101, 20, 40, COAG),   // без прибора, плазма
        row(103, 20, 42, BIO),    // BS-200, сыворотка
        row(102, 21, 41, CBC),    // BC-780, кровь
        row(104, 21, 44, RET),    // BC-780, кровь — другой визит, та же пробирка
        row(105, 21, 46, GLU),    // BS-200, сыворотка — та же пробирка, что «Биохимия» визита 20
    ];
    const days = dayLabels(rows, { deviceByService: DEVICES, visitDateOf, today: TODAY });
    assert.equal(days.length, 1, 'день один — номер один на оба визита');
    const [d] = days;
    assert.equal(d.code, '90000101', 'номер — самая старая открытая строка дня пациента');
    assert.deepEqual(d.rowIds, [101, 102, 103, 104, 105]);
    // LAB_LABEL_COPIES_V1 — копии по ЦВЕТАМ пробирок; у фикстуры цвета не заданы — одна копия (было 3: по пробиркам).
    assert.equal(d.copies, 1, 'три пробирки (плазма, кровь BC-780, сыворотка BS-200), цвет не задан ни у одной — одна копия');
    assert.deepEqual(d.own, []);
    assert.deepEqual(d.tubes.map((t) => [t.labelId, t.rowIds]), [[101, [101]], [102, [102, 104]], [103, [103, 105]]]);
    for (const id of d.rowIds) assert.equal(lineLabelCode(id, days), '90000101', 'значок строки ' + id + ' — тот же номер, что карточка');
});

test('LAB_PATIENT_BARCODE_V1: visitDateOf — день каждой строки по её визиту; один visitDate на всех давал второй номер', () => {
    // Визит 20 — стационар с 20.12, строка заведена сегодня. Визит 21 — сегодня,
    // его строку колл-центр завёл заранее (21.12): её день — день ЕЁ визита, сегодня.
    const visits = {
        20: { visit_date: '2026-12-20T05:00:00Z', patient: { id: 7 } },
        21: { visit_date: '2026-12-24T06:00:00Z', patient: { id: 7 } },
    };
    const rows = [
        row(201, 20, 41, CBC, 'queued', { created_at: '2026-12-24T05:00:00Z' }),
        row(205, 21, 44, RET, 'queued', { created_at: '2026-12-21T06:00:00Z' }),
    ];
    const ofVisit = (r) => visits[r.visit_id].visit_date;
    const right = dayLabels(rows, { deviceByService: DEVICES, visitDateOf: ofVisit, today: TODAY });
    assert.deepEqual(right.map((d) => [d.day, d.code, d.rowIds]), [[TODAY, '90000201', [201, 205]]]);
    // Прежний вызов — день визита первой строки на всех: строка 205 уехала на 21.12, свой номер.
    const wrong = dayLabels(rows, { deviceByService: DEVICES, visitDate: visits[20].visit_date, today: TODAY });
    assert.deepEqual(wrong.map((d) => [d.day, d.code]), [['2026-12-21', '90000205'], [TODAY, '90000201']]);
    // visitDateOf главнее visitDate; tubeGroups — то же правило.
    assert.deepEqual(dayLabels(rows, { deviceByService: DEVICES, visitDate: visits[20].visit_date, visitDateOf: ofVisit, today: TODAY }), right);
    assert.deepEqual(tubeGroups(rows, { deviceByService: DEVICES, visitDateOf: ofVisit, today: TODAY }).map((t) => t.rowIds), [[201, 205]]);
});

test('LAB_PATIENT_BARCODE_V1: без visitDateOf — ровно прежнее поведение (visitDate на все строки)', () => {
    const rows = [row(10, 20, 41, CBC, 'queued', { created_at: '2026-12-22T05:00:00Z' }), row(11, 20, 42, BIO), row(12, 20, 43, UPRO)];
    const old = dayLabels(rows, { deviceByService: DEVICES, visitDate: '2026-12-23T05:00:00Z', today: TODAY });
    const same = dayLabels(rows, { deviceByService: DEVICES, visitDate: '2026-12-23T05:00:00Z', visitDateOf: () => '2026-12-23T05:00:00Z', today: TODAY });
    assert.deepEqual(same, old);
    assert.deepEqual(dayLabels(rows, { deviceByService: DEVICES, visitDate: '2026-12-23T05:00:00Z', visitDateOf: 'не функция', today: TODAY }), old,
        'visitDateOf не функция — как без него');
});

test('LAB_PATIENT_BARCODE_V1, исключение M-2 через визиты: утренний ОАК взят в визите 20, вечерний ждёт в визите 21 — у вечернего своя этикетка строки', () => {
    const rows = [
        row(100, 20, 41, CBC, 'collected', { sample_collected_at: '2026-12-24T04:30:00Z' }),
        row(106, 21, 41, CBC, 'queued'),
        row(107, 21, 42, BIO, 'queued'),
    ];
    const days = dayLabels(rows, { deviceByService: DEVICES, visitDateOf, today: TODAY });
    assert.equal(days.length, 1);
    const [d] = days;
    assert.equal(d.code, '90000100');
    assert.deepEqual(d.own.map((o) => [o.code, o.why, o.rowIds]), [['00000106', 'repeat', [106]]]);
    assert.equal(d.copies, 1, 'утренняя кровь и сыворотка BS-200 — номер дня; цвета не заданы — одна копия (LAB_LABEL_COPIES_V1; было 2)');
    assert.deepEqual([lineLabelCode(100, days), lineLabelCode(106, days), lineLabelCode(107, days)], ['90000100', '00000106', '90000100']);
});

test('LAB_PATIENT_BARCODE_V1, исключение M-3 через визиты: сыворотка BS-200 в визите 20, моча BS-200 в визите 21 — у обеих пробирок свои этикетки', () => {
    const rows = [row(101, 20, 42, BIO), row(102, 21, 41, CBC), row(103, 21, 43, UPRO)];
    const days = dayLabels(rows, { deviceByService: DEVICES, visitDateOf, today: TODAY });
    const [d] = days;
    assert.equal(d.code, '90000101');
    assert.equal(d.copies, 1, 'ОАК (BC-780) — номер дня');
    assert.deepEqual(d.own.map((o) => [o.code, o.why, o.rowIds]), [['00000101', 'material', [101]], ['00000103', 'material', [103]]]);
    assert.deepEqual([lineLabelCode(101, days), lineLabelCode(102, days), lineLabelCode(103, days)], ['00000101', '90000101', '00000103']);
    // По визиту отдельно (прежний расчёт) исключения не было бы видно — моча и сыворотка в разных визитах.
    const perVisit = dayLabels(rows.filter((r) => r.visit_id === 20), { deviceByService: DEVICES, visitDateOf, today: TODAY });
    assert.deepEqual(perVisit[0].own, []);
});

test('LAB_PATIENT_BARCODE_V1: patientDayKey — пациент и здание; визит без пациента — сам визит', () => {
    const map = {
        20: VISITS[20], 21: VISITS[21],
        22: { visit_date: '2026-12-24T06:00:00Z', patient: { id: 7 } },
        30: { visit_date: '2026-12-24T06:00:00Z', patient: { id: 8, full_name: 'Тестова Анна' } },
        31: { visit_date: '2026-12-24T06:00:00Z', patient: {} },
    };
    assert.equal(patientDayKey(row(1, 20, 41, CBC), map), 'p7|');
    assert.equal(patientDayKey(row(2, 21, 41, CBC, 'queued', { sync_origin: undefined }), map), 'p7|', 'другой визит того же пациента — тот же ключ');
    assert.equal(patientDayKey(row(3, 21, 41, CBC, 'queued', { sync_origin: '' }), map), 'p7|', 'пустая буква — своё здание');
    assert.equal(patientDayKey(row(4, 22, 41, CBC, 'queued', { sync_origin: 'B' }), map), 'p7|B', 'строка другого здания — свой ключ');
    assert.equal(patientDayKey(row(5, 30, 41, CBC), map), 'p8|', 'другой пациент');
    assert.equal(patientDayKey(row(6, 31, 41, CBC), map), 'v31', 'у визита нет пациента — ключ визита');
    assert.equal(patientDayKey(row(7, 99, 41, CBC), map), 'v99', 'визита нет в карте — ключ визита');
    assert.equal(patientDayKey(row(8, null, 41, CBC), map), 'r8', 'строка без визита — сама по себе');
    assert.equal(patientDayKey(row(9, 21, 41, CBC), new Map([[21, VISITS[21]]])), 'p7|', 'карта может быть Map');
    assert.equal(patientDayKey(row(10, 21, 41, CBC), null), 'v21', 'карты нет — ключ визита');
});

// Ревью P4, F2 — строку на визит следующей недели заводят и оплачивают сегодня (счёт
// плательщику, счёт на ноль — сразу в очередь): её день — сегодня, и она входила в
// сегодняшний номер пациента. Визит позже сегодняшнего дня — ключ визита, как до
// номера на пациента; тот же ключ у приёма (ingest.js patientDayLabSides).
test('ревью P4, F2: patientDayKey — визит позже сегодняшнего дня — ключ визита; сегодня, раньше и без дня — ключ пациента', () => {
    const map = {
        20: VISITS[20],
        23: { visit_date: '2026-12-31T04:00:00Z', patient: { id: 7 } },   // запись на следующую неделю
        24: { visit_date: '2026-12-20T04:00:00Z', patient: { id: 7 } },   // стационар с 20.12
        25: { visit_date: null, patient: { id: 7 } },
    };
    assert.equal(patientDayKey(row(1, 20, 41, CBC), map, TODAY), 'p7|');
    assert.equal(patientDayKey(row(2, 23, 41, CBC), map, TODAY), 'v23', 'визит следующей недели — свой ключ');
    assert.equal(patientDayKey(row(3, 24, 41, CBC), map, TODAY), 'p7|');
    assert.equal(patientDayKey(row(4, 25, 41, CBC), map, TODAY), 'p7|', 'день визита не известен — ключ пациента');
    assert.equal(patientDayKey(row(5, 23, 41, CBC), map, '2026-12-31'), 'p7|', 'в день визита — ключ пациента');
    assert.equal(patientDayKey(row(6, 26, 41, CBC), { 26: { visit_date: '2999-01-01T04:00:00Z', patient: { id: 7 } } }), 'v26', 'без today — сегодняшний местный день');
    assert.equal(patientDayKey(row(7, 27, 41, CBC), { 27: { visit_date: '2000-01-01T04:00:00Z', patient: { id: 7 } } }), 'p7|');
    // Карточка: строки ключа пациента без строки следующей недели — у неё свой номер.
    const rows = [row(101, 20, 42, BIO), row(102, 23, 42, BIO)];
    const byKey = (k) => rows.filter((r) => patientDayKey(r, map, TODAY) === k);
    assert.deepEqual(dayLabels(byKey('p7|'), { deviceByService: DEVICES, visitDateOf: (r) => map[r.visit_id].visit_date, today: TODAY }).map((d) => [d.code, d.rowIds]), [['90000101', [101]]]);
    assert.deepEqual(dayLabels(byKey('v23'), { deviceByService: DEVICES, visitDateOf: (r) => map[r.visit_id].visit_date, today: TODAY }).map((d) => [d.code, d.rowIds]), [['90000102', [102]]]);
});

test('LAB_PATIENT_BARCODE_V1: lineLabelCode — выданная/возвращённая строка ничего не получает; номер дня не помещается — номер пробирки', () => {
    const days = dayLabels([row(101, 20, 41, CBC), row(102, 21, 44, RET), row(103, 21, 41, CBC, 'completed')], { deviceByService: DEVICES, visitDateOf, today: TODAY });
    assert.equal(lineLabelCode(101, days), '90000101');
    assert.equal(lineLabelCode('102', days), '90000101', 'номер строки строкой — тоже');
    assert.equal(lineLabelCode(103, days), '', 'выдана — не в пробирке: вызывающий печатает номер строки, как прежде');
    assert.equal(lineLabelCode(999, days), '');
    assert.equal(lineLabelCode(101, []), '');
    assert.equal(lineLabelCode(101, null), '');
    const big = dayLabels([row(12345678, 20, 41, CBC), row(12345680, 21, 44, RET), row(12345690, 21, 42, BIO)], { deviceByService: DEVICES, visitDateOf, today: TODAY });
    assert.equal(big[0].code, '', 'номер строки не помещается в номер дня');
    assert.deepEqual([lineLabelCode(12345678, big), lineLabelCode(12345680, big), lineLabelCode(12345690, big)], ['12345678', '12345678', '12345690'],
        'как карточка в этом случае — этикетка пробирки строки');
});
