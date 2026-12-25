// LAB_LATER_DRAW_V1 и LAB_LABEL_COPIES_V1 (решения владельца 2026-12-24) — чистые правила
// карточки: shared/lab-draw.js (поздний забор) и lab-tube.js dayLabels (своя этикетка позднего
// забора, копии номера дня по цветам пробирок). docs/specs/2026-12-24-lab-tube-colors-design.md,
// разделы «LAB_LABEL_COPIES_V1» и «Ревью приёма 2026-12-24 (R5) и LAB_LATER_DRAW_V1».
//
// Поздний забор: утром у пациента взяли пробирку для ОАК (BC-780), днём назначили
// «Ретикулоциты» на тот же BC-780. С одним номером дня обе пробирки для анализатора одинаковы —
// какая прогнана первой, та пишет в заказ другой. Анализ, назначенный ПОСЛЕ того, как пробирку
// его прибора за день уже взяли, — отдельный забор со своей этикеткой.
//
// Копии: копий номера дня столько, сколько разных цветов пробирок (lab-label-copies.test.mjs);
// здесь — что свои этикетки, и позднего забора, в копии не входят.
process.env.TZ = 'Asia/Tashkent';

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { momentOf, drawnAt, orderedAt, laterDraws } = await import('../../shared/lab-draw.js');
const { drawKey } = await import('../../shared/lab-draw.js');   // ревью R7 (F3)
const { dayLabels, dayDraws, lineLabelCode } = await import('../views/lab-tube.js');

const TODAY = '2026-12-24';
const T = (hhmm) => '2026-12-24T' + hhmm + ':00Z';
const CBC = { name: 'Общий анализ крови', is_lab: 1, specimen: 'Кровь', tube_color: 'lavender' };
const RET = { name: 'Ретикулоциты', is_lab: 1, specimen: 'Кровь', tube_color: 'lavender' };
const BIO = { name: 'Биохимия', is_lab: 1, specimen: 'Сыворотка', tube_color: 'gold' };
const LIPID = { name: 'Липидограмма', is_lab: 1, specimen: 'Сыворотка', tube_color: 'gold' };
const UPROT = { name: 'Белок мочи', is_lab: 1, specimen: 'Моча', tube_color: 'none' };
const SID = { [CBC.name]: 41, [RET.name]: 46, [BIO.name]: 42, [LIPID.name]: 45, [UPROT.name]: 44 };
const DEV = { 41: 3, 46: 3, 42: 1, 45: 1, 44: 1 };   // BC-780 — 3, BS-200 — 1
const row = (id, svc, status, created, extra = {}) => ({
    id, visit_id: 20, service_id: SID[svc.name] != null ? SID[svc.name] : 90 + id, status, sync_origin: null,
    created_at: created, scheduled_at: null, sample_collected_at: null, services: svc, ...extra,
});
const results = new Map();   // строка → время первого результата
const opts = (extra = {}) => ({ deviceByService: DEV, today: TODAY, drawnAtOf: (r) => drawnAt(r, results.get(r.id) || null), ...extra });

// ═══ shared/lab-draw.js ═════════════════════════════════════════════════════

test('momentOf: момент — только время с часами; день без времени, пусто и мусор — не момент', () => {
    assert.equal(momentOf('2026-12-24T09:00:00Z'), Date.parse('2026-12-24T09:00:00Z'));
    assert.equal(momentOf(new Date('2026-12-24T09:00:00Z')), Date.parse('2026-12-24T09:00:00Z'));
    assert.equal(momentOf('2026-12-24'), null, 'день без времени Date.parse прочёл бы полночью UTC');
    for (const v of [null, undefined, '', 'вчера', '2026-13-45Txx']) assert.equal(momentOf(v), null, String(v));
});

test('drawnAt: «Проба взята», иначе первый результат, иначе нет', () => {
    assert.equal(drawnAt({ sample_collected_at: T('09:00') }, T('10:00')), T('09:00'));
    assert.equal(drawnAt({ sample_collected_at: null }, T('10:00')), T('10:00'));
    assert.equal(drawnAt({ sample_collected_at: '' }, null), null);
    assert.equal(drawnAt(null, null), null);
});

test('laterDraws: назначенный после забора пробирки своего прибора — idx 1, группа и номер — его', () => {
    const m = laterDraws([
        { id: 101, deviceId: 3, createdAt: T('03:00'), drawnAt: T('04:00') },   // утренний ОАК, взят
        { id: 102, deviceId: 3, createdAt: T('09:00'), drawnAt: null },         // днём — «Ретикулоциты»
        { id: 103, deviceId: 1, createdAt: T('09:30'), drawnAt: null },         // днём — другой прибор: забора BS-200 не было
        { id: 104, deviceId: null, createdAt: T('09:30'), drawnAt: null },      // без прибора — не поздний забор
    ]);
    assert.deepEqual(m.get(101), { idx: 0, group: 'd3|0|o', anchorId: 101 });
    assert.deepEqual(m.get(102), { idx: 1, group: 'd3|1|o', anchorId: 102 });
    assert.deepEqual(m.get(103), { idx: 0, group: 'd1|0|o', anchorId: 103 });
    assert.equal(m.has(104), false);
});

test('laterDraws: моменты — разные по мс; одинаковые моменты — один забор; свой забор строку не двигает', () => {
    const base = [
        { id: 101, deviceId: 3, createdAt: T('03:00'), drawnAt: T('04:00') },
        { id: 102, deviceId: 3, createdAt: T('03:10'), drawnAt: T('04:00') },   // та же утренняя пробирка, тот же миг
        { id: 105, deviceId: 3, createdAt: T('09:00'), drawnAt: null },
        { id: 106, deviceId: 3, createdAt: T('09:05'), drawnAt: null },
    ];
    let m = laterDraws(base);
    assert.equal(m.get(105).idx, 1, 'два строки одного мига — один забор');
    assert.deepEqual([m.get(105).group, m.get(106).group, m.get(106).anchorId], ['d3|1|o', 'd3|1|o', 105], 'дневные — одна пробирка, номер — старшей');
    // Ревью R5, находка 5 — дневную пробирку потом отметили «Проба взята»: её группа та же.
    m = laterDraws(base.map((l) => (l.id === 105 || l.id === 106 ? { ...l, drawnAt: T('09:30') } : l)));
    assert.deepEqual([m.get(105).group, m.get(106).group], ['d3|1|o', 'd3|1|o']);
    // Назначили ещё раз после дневного забора — третий забор, своя группа.
    m = laterDraws([...base.map((l) => (l.id >= 105 ? { ...l, drawnAt: T('09:30') } : l)), { id: 107, deviceId: 3, createdAt: T('11:00'), drawnAt: null }]);
    assert.deepEqual([m.get(107).idx, m.get(107).anchorId], [2, 107]);
});

test('laterDraws: моча и не моча на одном приборе — разные контейнеры, разные группы; время не разобрать — idx 0', () => {
    const m = laterDraws([
        { id: 101, deviceId: 1, createdAt: T('03:00'), drawnAt: T('04:00') },
        { id: 102, deviceId: 1, createdAt: T('09:00'), drawnAt: null, urine: true },
        { id: 103, deviceId: 1, createdAt: T('09:00'), drawnAt: null },
        { id: 104, deviceId: 1, createdAt: 'вчера', drawnAt: null },
    ]);
    assert.deepEqual([m.get(102).group, m.get(103).group], ['d1|1|u', 'd1|1|o']);
    assert.deepEqual([m.get(102).anchorId, m.get(103).anchorId], [102, 103]);
    assert.equal(m.get(104).idx, 0);
});

// ═══ lab-tube.js dayLabels — своя этикетка позднего забора ═══════════════════

test('LAB_LATER_DRAW_V1 (P1a): утренний ОАК взят, днём «Ретикулоциты» — своя этикетка (номер строки), номер дня — прежний', () => {
    const rows = [
        row(102, RET, 'queued', T('09:00')),
        row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00') }),
    ];
    const without = dayLabels(rows, { deviceByService: DEV, today: TODAY });
    assert.deepEqual([without[0].code, without[0].own], ['90000101', []], 'без drawnAtOf — как прежде: обе на номере дня');
    const days = dayLabels(rows, opts());
    assert.equal(days.length, 1);
    const [d] = days;
    assert.equal(d.code, '90000101', 'номер дня не меняется');
    assert.deepEqual(d.rowIds, [101, 102]);
    assert.deepEqual(d.own.map((o) => [o.code, o.why, o.tests, o.rowIds]), [['00000102', 'later', ['Ретикулоциты'], [102]]]);
    assert.equal(d.copies, 1, 'номер дня — одна пробирка ОАК');
    assert.deepEqual(d.labelTests, ['Общий анализ крови'], 'на этикетке дня — без позднего забора');
    assert.deepEqual(d.tubes.map((t) => t.rowIds), [[101]], 'пробирки номера дня — без позднего забора');
    assert.equal(lineLabelCode(102, days), '00000102', 'значок строки — та же своя этикетка');
    assert.equal(lineLabelCode(101, days), '90000101');
    const draws = dayDraws(rows, opts());
    assert.deepEqual([draws.get(101).idx, draws.get(102).idx, draws.get(102).day], [0, 1, TODAY]);
});

test('LAB_LATER_DRAW_V1: забор по первому результату; выданная утренняя строка — тоже забор; день только с поздним забором', () => {
    results.set(101, T('04:30'));
    try {
        // Утренняя ОАК посчитана прибором без «Проба взята» и уже выдана: строки нет в пробирках, но забор был.
        const rows = [row(102, RET, 'queued', T('09:00')), row(101, CBC, 'completed', T('03:00'))];
        const days = dayLabels(rows, opts());
        assert.equal(days.length, 1);
        assert.deepEqual([days[0].code, days[0].copies, days[0].tubes.length], ['90000102', 0, 0], 'день только с поздним забором: копий номера дня нет');
        assert.deepEqual(days[0].own.map((o) => [o.code, o.why]), [['00000102', 'later']]);
        assert.equal(lineLabelCode(102, days), '00000102');
        // Без результата и без «Проба взята» — забора не было: одна пробирка с номером дня.
        results.delete(101);
        const none = dayLabels([row(102, RET, 'queued', T('09:00')), row(101, CBC, 'collected', T('03:00'))], opts());
        assert.deepEqual([none[0].code, none[0].own], ['90000101', []]);
    } finally {
        results.clear();
    }
});

test('LAB_LATER_DRAW_V1: повторный забор (M-2) и моча + другой материал (M-3) — по строкам номера дня, как прежде', () => {
    // Два ОАК назначены утром, до забора; один взят, второй ждёт — повторный забор, своя этикетка (M-2).
    // «Ретикулоциты» назначены днём — поздний забор, своя этикетка.
    const rows = [
        row(106, RET, 'queued', T('09:00')),
        row(105, CBC, 'queued', T('03:00')),
        row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00') }),
    ];
    const [d] = dayLabels(rows, opts());
    assert.equal(d.code, '90000101');
    assert.deepEqual(d.own.map((o) => [o.code, o.why, o.rowIds]), [['00000105', 'repeat', [105]], ['00000106', 'later', [106]]]);
    assert.equal(d.copies, 1);
    // M-3: моча и сыворотка утром на BS-200 — свои этикетки пробирок; днём «Липидограмма» — поздний забор.
    const mat = dayLabels([
        row(103, LIPID, 'queued', T('09:00')),
        row(102, UPROT, 'collected', T('03:00'), { sample_collected_at: T('04:00') }),
        row(101, BIO, 'collected', T('03:00'), { sample_collected_at: T('04:00') }),
    ], opts())[0];
    assert.deepEqual(mat.own.map((o) => [o.code, o.why]), [['00000101', 'material'], ['00000102', 'material'], ['00000103', 'later']]);
    assert.equal(mat.copies, 0, 'у номера дня пробирок не осталось');
});

test('LAB_LATER_DRAW_V1: строка «услуга возвращена» — забор (ревью R6, D-R6-3), но не пробирка; номер дня не помещается — своя этикетка позднего забора всё равно', () => {
    const rows = [row(102, RET, 'queued', T('09:00')), row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00') })];
    const [d] = dayLabels(rows, opts({ skipIds: new Set([101]) }));
    // Ревью R6 (D-R6-3) — было ['90000102', []]: возвращённая строка не считалась и забором, и «Ретикулоциты»
    // днём делили бы номер с утренней пробиркой. Пробирку взяли — это факт и после возврата строки.
    assert.deepEqual([d.code, d.copies, d.own.map((o) => [o.code, o.why, o.rowIds])], ['90000102', 0, [['00000102', 'later', [102]]]],
        'возвращённая в работу не идёт, но её забор — был: днём назначенные «Ретикулоциты» — поздний забор');
    const big = dayLabels([row(12345679, RET, 'queued', T('09:00')), row(12345678, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00') })], opts());
    assert.equal(big[0].code, '');
    assert.deepEqual(big[0].tubes.map((t) => t.code), ['12345678']);
    assert.deepEqual(big[0].own.map((o) => [o.code, o.why]), [['12345679', 'later']]);
    assert.equal(lineLabelCode(12345679, big), '12345679');
    assert.equal(lineLabelCode(12345678, big), '12345678');
});

// ═══ LAB_LABEL_COPIES_V1 — копии номера дня по цветам пробирок ═══════════════

const HBA = { name: 'Гликированный гемоглобин', is_lab: 1, specimen: '', tube_color: '' };

test('LAB_LABEL_COPIES_V1: свои этикетки (повторный, поздний забор) — отдельно, в копии не входят', () => {
    const rows = [
        row(107, HBA, 'queued', T('03:00')),
        row(106, RET, 'queued', T('09:00')),                                           // поздний забор BC-780
        row(105, CBC, 'queued', T('03:00')),                                           // повторный забор (M-2)
        row(102, BIO, 'queued', T('03:00')),
        row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00') }),
    ];
    const [d] = dayLabels(rows, opts());
    assert.equal(d.code, '90000101');
    assert.deepEqual(d.own.map((o) => [o.code, o.why]), [['00000105', 'repeat'], ['00000106', 'later']]);
    assert.equal(d.copies, 3, 'сиреневая (утренний ОАК), золотая (биохимия), без цвета (HbA1c)');
});

// ═══ Ревью R6 (решения 2026-12-24, D-R6-1…5) ═══════════════════════════════════════════════════

test('R6 drawnAt (D-R6-1): штамп сервера lab_drawn_at — вместо отметки браузера; раньший из штампа и первого результата; без штампа — отметка браузера', () => {
    assert.equal(drawnAt({ sample_collected_at: T('02:58'), lab_drawn_at: T('03:00') }, null), T('03:00'), 'браузер на 2 минуты отстаёт — момент по серверу');
    assert.equal(drawnAt({ sample_collected_at: T('05:00'), lab_drawn_at: T('05:00') }, T('02:00')), T('02:00'), '«Собрать образец» после результата момент не сдвигает (находка 4)');
    assert.equal(drawnAt({ sample_collected_at: T('04:00'), lab_drawn_at: null }, T('05:00')), T('04:00'), 'строка до мигр. 308 — отметка браузера');
    assert.equal(drawnAt({ sample_collected_at: null, lab_drawn_at: T('04:00') }, null), T('04:00'));
    assert.equal(drawnAt({ sample_collected_at: '', lab_drawn_at: '' }, T('06:00')), T('06:00'));
});

test('R6 orderedAt (D-R6-2): назначена — позднее из «создана» и «отпущена в лабораторию»; без отпуска — создана', () => {
    assert.equal(orderedAt(T('03:00'), T('07:00')), T('07:00'), 'завели утром, оплатили днём');
    assert.equal(orderedAt(T('03:00'), T('02:00')), T('03:00'));
    assert.equal(orderedAt(T('03:00'), null), T('03:00'));
    assert.equal(orderedAt(null, T('07:00')), T('07:00'));
    assert.equal(orderedAt(null, null), null);
});

test('R6 laterDraws: оплачена после забора — поздний (D); взята вместе с первой пробиркой — номер дня, как бы поздно ни «назначили»; phantom — не забор и не номер группы', () => {
    const m = laterDraws([
        { id: 101, deviceId: 3, createdAt: T('03:00'), drawnAt: T('03:30') },                          // утренний ОАК
        { id: 102, deviceId: 3, createdAt: T('02:00'), readyAt: T('07:00'), drawnAt: null },           // RET: завели до забора, оплатили днём
        { id: 103, deviceId: 3, createdAt: T('03:00'), readyAt: T('09:00'), drawnAt: T('03:30') },     // взята с ОАК, оплату потом переоформили
        { id: 99, deviceId: 3, createdAt: T('06:00'), drawnAt: T('06:30'), phantom: true },            // отменённая: её забора нет
        { id: 104, deviceId: 3, createdAt: T('08:00'), drawnAt: null },
    ]);
    assert.deepEqual(m.get(102), { idx: 1, group: 'd3|1|o', anchorId: 102 });
    assert.deepEqual(m.get(103), { idx: 0, group: 'd3|0|o', anchorId: 101 });
    assert.equal(m.get(104).idx, 1, 'забор отменённой строки (06:30) не в счёте: иначе idx 2');
    assert.equal(m.get(104).anchorId, 102);
    assert.deepEqual(m.get(99), { idx: 1, group: 'd3|1|o', anchorId: 102 }, 'phantom — в своей группе, номер группы не его');
});

test('R6 C (D-R6-1): ПК лаборатории отстаёт — отметка браузера раньше создания строк, штамп сервера — после: одна этикетка дня, своих нет', () => {
    // ОАК взяли, «Ретикулоциты» (назначены до забора, по серверу 03:03:30) ещё ждут своей очереди у той же пробирки.
    const rows = [
        row(102, RET, 'queued', '2026-12-24T03:03:30Z'),
        row(101, CBC, 'collected', T('03:03'), { sample_collected_at: T('03:02'), lab_drawn_at: T('03:04') }),
    ];
    const [d] = dayLabels(rows, opts());
    assert.deepEqual([d.code, d.copies, d.own], ['90000101', 1, []]);
    // Тот же экран до перечитывания очереди (штампа ещё нет) — запасной путь, отметка браузера: «Ретикулоциты»
    // выглядели бы назначенными после забора — поэтому очередь перечитывается до печати (D-R6-6).
    const stale = rows.map((r) => ({ ...r, lab_drawn_at: null }));
    assert.deepEqual(dayLabels(stale, opts())[0].own.map((o) => [o.code, o.why]), [['00000102', 'later']], 'без штампа — прежнее поведение');
    // Взяли обе вместе — одной отметкой: свой забор строки ограничивает «назначена» (D-R6-2), и на отметке браузера.
    const both = [{ ...rows[0], status: 'collected', sample_collected_at: T('03:02') }, stale[1]];
    assert.deepEqual(dayLabels(both, opts())[0].own, [], 'взяты одной отметкой — номер дня');
});

test('R6 D (D-R6-2): «Ретикулоциты» оплатили после утреннего забора — своя этикетка; оплатили до забора — номер дня', () => {
    const late = dayLabels([
        row(102, RET, 'queued', T('02:00'), { lab_ready_at: T('07:00') }),
        row(101, CBC, 'collected', T('02:30'), { sample_collected_at: T('03:00'), lab_drawn_at: T('03:00') }),
    ], opts());
    assert.deepEqual([late[0].code, late[0].own.map((o) => [o.code, o.why, o.rowIds])], ['90000101', [['00000102', 'later', [102]]]]);
    const early = dayLabels([
        row(102, RET, 'queued', T('02:00'), { lab_ready_at: T('02:40') }),
        row(101, CBC, 'collected', T('02:30'), { sample_collected_at: T('03:00'), lab_drawn_at: T('03:00') }),
    ], opts());
    assert.deepEqual([early[0].code, early[0].own], ['90000101', []]);
});

test('R6 (D-R6-3): «услуга возвращена» в поздней группе — номер группы прежний (повторная печать), на этикетке её нет', () => {
    const rows = [
        row(103, { ...RET, name: 'Гемоглобин' }, 'queued', T('09:10')),
        row(102, RET, 'queued', T('09:00')),
        row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00'), lab_drawn_at: T('04:00') }),
    ];
    rows[0].service_id = 49;
    const o = opts({ deviceByService: { ...DEV, 49: 3 } });
    assert.deepEqual(dayLabels(rows, o)[0].own.map((x) => [x.code, x.rowIds]), [['00000102', [102, 103]]]);
    assert.deepEqual(dayLabels(rows, { ...o, skipIds: new Set([102]) })[0].own.map((x) => [x.code, x.rowIds]), [['00000102', [103]]],
        'вернули «Ретикулоциты» — номер группы тот же, на этикетке — «Гемоглобин»');
    // dayDraws: phantomIds — строка не в работе получает свою группу, но не забор и не номер.
    const m = dayDraws([{ ...rows[1], status: 'cancelled' }, rows[0], rows[2]], { ...o, phantomIds: new Set([102]) });
    assert.deepEqual([m.get(102).group, m.get(102).anchorId, m.get(103).anchorId], ['d3|1|o', 103, 103]);
    assert.equal(dayDraws([{ ...rows[1], status: 'cancelled' }, rows[0], rows[2]], o).has(102), false, 'отменённая без phantomIds — не читается');
});

test('R6 (находка 6, D-R6-5): копий своей этикетки позднего забора — по цветам пробирок группы, хоть одна', () => {
    const GLU = { name: 'Глюкоза', is_lab: 1, specimen: 'Сыворотка', tube_color: 'grey' };
    const rows = [
        { ...row(103, GLU, 'queued', T('09:10')), service_id: 48 },
        row(102, LIPID, 'queued', T('09:00')),
        row(101, BIO, 'collected', T('03:00'), { sample_collected_at: T('04:00'), lab_drawn_at: T('04:00') }),
    ];
    const [d] = dayLabels(rows, opts({ deviceByService: { ...DEV, 48: 1 } }));
    assert.deepEqual(d.own.map((o) => [o.code, o.rowIds, o.copies]), [['00000102', [102, 103], 2]], 'золотая и серая — две копии');
    const [one] = dayLabels([row(102, RET, 'queued', T('09:00')), row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00') })], opts());
    assert.deepEqual(one.own.map((o) => o.copies), [1]);
    const [blank] = dayLabels([row(102, { ...RET, tube_color: '' }, 'queued', T('09:00')), row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00') })], opts());
    assert.deepEqual(blank.own.map((o) => o.copies), [1], 'без цвета — одна');
});

// ═══ Ревью R7 (2026-12-25) — при сомнении своя этикетка ════════════════════════

test('R7 drawnAt (F2): услугу заменили — «Проба взята» и результат РАНЬШЕ замены — забор прежнего анализа, не в счёт; после — в счёт', () => {
    const swapped = { lab_swapped_at: T('09:00') };
    assert.equal(drawnAt({ ...swapped, lab_drawn_at: T('04:00'), sample_collected_at: T('04:00') }, null), null, 'утренний забор прежнего анализа');
    assert.equal(drawnAt({ ...swapped, lab_drawn_at: T('04:00'), sample_collected_at: T('09:30') }, null), T('09:30'), 'отметка поверх прежней после замены — забор новой');
    assert.equal(drawnAt({ ...swapped, lab_drawn_at: T('09:20'), sample_collected_at: T('09:18') }, T('09:40')), T('09:20'), 'после замены — как всегда: штамп сервера');
    assert.equal(drawnAt({ ...swapped, lab_drawn_at: T('04:00') }, T('09:40')), T('09:40'), 'первый результат после замены');
    assert.equal(drawnAt({ ...swapped, lab_drawn_at: T('04:00') }, T('05:00')), null, 'и результат прежнего анализа — не в счёт');
    assert.equal(drawnAt({ lab_swapped_at: null, lab_drawn_at: T('04:00') }, null), T('04:00'), 'без замены — как прежде');
});

test('R7 orderedAt (F2): назначена — позднее из «создана», «отпущена» и «услугу заменили»', () => {
    assert.equal(orderedAt(T('03:00'), T('03:10'), T('09:00')), T('09:00'));
    assert.equal(orderedAt(T('03:00'), T('12:00'), T('09:00')), T('12:00'), 'заменили неоплаченную, оплатили позже — оплата');
    assert.equal(orderedAt(T('03:00'), null, T('09:00')), T('09:00'));
    assert.equal(orderedAt(null, null, T('09:00')), T('09:00'));
    assert.equal(orderedAt(T('03:00'), T('03:10')), T('03:10'), 'без замены — как прежде');
});

test('R7 drawKey (F3): модель прибора (lab_devices.profile), без профиля — сам прибор; без прибора — нет', () => {
    assert.equal(drawKey(3, 'mindray-bc-780'), 'm:mindray-bc-780');
    assert.equal(drawKey(5, 'mindray-bc-780'), drawKey(3, 'mindray-bc-780'), 'два BC-780 — одна модель');
    assert.equal(drawKey(3, null), '3');
    assert.equal(drawKey(3, '  '), '3');
    assert.equal(drawKey(null, 'mindray-bc-780'), null);
    assert.equal(drawKey('', null), null);
});

test('R7 laterDraws (F2): заменили после утреннего забора — поздний, даже если строка «создана» и оплачена утром; её собственный утренний забор (прежний анализ) — не ограничение', () => {
    const m = laterDraws([
        { id: 101, deviceId: 3, createdAt: T('03:00'), readyAt: T('03:10'), drawnAt: T('04:00') },                       // утренний ОАК, взят
        { id: 102, deviceId: 3, createdAt: T('03:00'), readyAt: T('09:00'), swappedAt: T('09:00'), drawnAt: null },       // Биохимия → Ретикулоциты в 09:00
        { id: 103, deviceId: 3, createdAt: T('03:00'), readyAt: T('03:10'), swappedAt: T('09:00'), drawnAt: T('04:00') }, // взята утром прежним анализом, потом заменили
    ]);
    assert.deepEqual([m.get(102).idx, m.get(103).idx], [1, 1]);
    assert.deepEqual([m.get(102).group, m.get(103).group, m.get(102).anchorId], ['d3|1|o', 'd3|1|o', 102], 'дневная пробирка — одна, номер — старшей строки');
    // Замена до любого забора прибора — номер дня (лишней этикетки нет).
    const early = laterDraws([
        { id: 101, deviceId: 3, createdAt: T('03:00'), drawnAt: T('04:00') },
        { id: 102, deviceId: 3, createdAt: T('02:00'), swappedAt: T('03:30'), drawnAt: null },
    ]);
    assert.equal(early.get(102).idx, 0);
});

test('R7 laterDraws (F3): два прибора одной модели — заборы и группа по модели; без профиля — по прибору, как прежде', () => {
    const lines = (model5) => [
        { id: 101, deviceId: 3, model: 'mindray-bc-780', createdAt: T('03:00'), drawnAt: T('04:00') },   // ОАК — BC-780 № 3
        { id: 102, deviceId: 5, model: model5, createdAt: T('09:00'), drawnAt: null },                     // RET — панель на BC-780 № 5
        { id: 103, deviceId: 3, model: 'mindray-bc-780', createdAt: T('09:10'), drawnAt: null },          // HGB — № 3
    ];
    const m = laterDraws(lines('mindray-bc-780'));
    assert.deepEqual([m.get(102).idx, m.get(103).idx], [1, 1], 'утренняя пробирка № 3 — забор и для анализа на № 5');
    assert.equal(m.get(102).group, m.get(103).group, 'дневные анализы обоих — одна пробирка (приём кормит любой из них)');
    assert.deepEqual([m.get(102).group, m.get(102).anchorId], ['dm:mindray-bc-780|1|o', 102]);
    const other = laterDraws(lines(null));   // у № 5 профиля нет — прибор сам себе модель
    assert.deepEqual([other.get(102).idx, other.get(102).group], [0, 'd5|0|o']);
});

test('R7 dayDraws (F2): lab_swapped_at строки — по умолчанию из строки; swappedAtOf — своё', () => {
    const rows = [
        row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00'), lab_drawn_at: T('04:00') }),
        { ...row(102, RET, 'queued', T('03:00')), lab_swapped_at: T('09:00') },
    ];
    assert.equal(dayDraws(rows, opts()).get(102).idx, 1, 'заменена в 09:00 — после утреннего забора');
    assert.equal(dayDraws(rows, opts({ swappedAtOf: () => null })).get(102).idx, 0, 'без замены — «назначена» утром');
});

test('R7 dayDraws (F3): profileOf — модель прибора панели; без него — сам прибор', () => {
    const rows = [
        row(101, CBC, 'collected', T('03:00'), { sample_collected_at: T('04:00'), lab_drawn_at: T('04:00') }),
        { ...row(102, RET, 'queued', T('09:00')), service_id: 47 },   // панель — на BC-780 № 5
        row(103, CBC, 'queued', T('09:10'), { service_id: 49 }),       // № 3
    ];
    const o = opts({ deviceByService: { ...DEV, 47: 5, 49: 3 } });
    let m = dayDraws(rows, o);
    assert.deepEqual([m.get(102).idx, m.get(103).idx], [0, 1], 'без моделей № 5 — свой прибор');
    m = dayDraws(rows, { ...o, profileOf: (id) => ({ 3: 'mindray-bc-780', 5: 'mindray-bc-780' })[id] || null });
    assert.deepEqual([m.get(102).idx, m.get(103).idx, m.get(103).anchorId], [1, 1, 102], 'с моделями — одна модель, одна дневная пробирка');
});
