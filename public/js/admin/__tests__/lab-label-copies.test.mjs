// LAB_LABEL_COPIES_V1 (решение владельца 2026-12-24) — сколько копий номера дня печатает «Штрих-код».
// docs/specs/2026-12-24-lab-tube-colors-design.md, раздел «LAB_LABEL_COPIES_V1».
//
// Владелец: «два одинаковых штрих-кода печатаются два раза — это может вызвать ошибку; сделай
// один на пациента». Было: копия номера дня на каждую «пробирку» правил (lab-tube.js
// tubeGroups), и у анализов без прибора и без материала (АЛТ, АСТ) — по «пробирке» на анализ:
// две одинаковые этикетки. Решение: одна этикетка, и ещё по одной на каждый цвет пробирки —
// копий столько, сколько РАЗНЫХ цветов пробирок (services.tube_color) у строк номера дня;
// строки без цвета вместе — один цвет. Пробирки правил (ключи, номера, запасной путь) — прежние.
process.env.TZ = 'Asia/Tashkent';

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { dayLabels, tubeGroups } = await import('../views/lab-tube.js');

const TODAY = '2026-12-24';
const AT = '2026-12-24T03:00:00Z';
const CBC = { name: 'Общий анализ крови', is_lab: 1, specimen: 'Кровь', tube_color: 'lavender' };
const RET = { name: 'Ретикулоциты', is_lab: 1, specimen: 'Кровь', tube_color: 'lavender' };
const BIO = { name: 'Биохимия', is_lab: 1, specimen: 'Сыворотка', tube_color: 'gold' };
const ALT = { name: 'АЛТ', is_lab: 1, specimen: '', tube_color: '' };
const AST = { name: 'АСТ', is_lab: 1, specimen: null, tube_color: null };
const HBA = { name: 'Гликированный гемоглобин', is_lab: 1, specimen: '', tube_color: '' };
const SID = { [CBC.name]: 41, [RET.name]: 46, [BIO.name]: 42 };
const DEV = { 41: 3, 46: 3, 42: 1 };   // BC-780 — 3, BS-200 — 1
const row = (id, svc, status = 'queued', extra = {}) => ({
    id, visit_id: 20, service_id: SID[svc.name] != null ? SID[svc.name] : 90 + id, status, sync_origin: null,
    created_at: AT, scheduled_at: null, sample_collected_at: null, services: svc, ...extra,
});
const opts = { deviceByService: DEV, today: TODAY };

test('LAB_LABEL_COPIES_V1: АЛТ + АСТ без цвета — одна копия (было две); номер прежний; пробирки правил прежние', () => {
    const rows = [row(102, AST), row(101, ALT)];
    const [d] = dayLabels(rows, opts);
    assert.deepEqual([d.code, d.copies], ['90000101', 1]);
    assert.deepEqual(tubeGroups(rows, opts).map((t) => t.code), ['00000101', '00000102'], 'пробирки (запасной путь) — как прежде');
});

test('LAB_LABEL_COPIES_V1: ОАК (сиреневая) + биохимия (золотая) — две; + анализ без цвета — три; старое имя цвета — тот же цвет', () => {
    const two = [row(102, BIO), row(101, CBC)];
    assert.equal(dayLabels(two, opts)[0].copies, 2);
    const [d] = dayLabels([row(103, HBA), ...two], opts);
    assert.deepEqual([d.code, d.copies], ['90000101', 3]);
    assert.equal(dayLabels([row(104, { ...RET, tube_color: 'purple' }), ...two], opts)[0].copies, 2, '«purple» — та же сиреневая, что «lavender»');
});

test('LAB_LABEL_COPIES_V1: своя этикетка (повторный забор, M-2) — отдельно, в копии не входит', () => {
    const rows = [
        row(107, HBA),
        row(105, CBC),                                                    // повторный забор (M-2): утренний ОАК уже взят
        row(102, BIO),
        row(101, CBC, 'collected', { sample_collected_at: '2026-12-24T04:00:00Z' }),
    ];
    const [d] = dayLabels(rows, opts);
    assert.equal(d.code, '90000101');
    assert.deepEqual(d.own.map((o) => [o.code, o.why]), [['00000105', 'repeat']]);
    assert.equal(d.copies, 3, 'сиреневая (утренний ОАК), золотая (биохимия), без цвета (HbA1c)');
    // Только своя этикетка у сиреневой — копий номера дня без неё: золотая и без цвета.
    const [e] = dayLabels([row(105, CBC), row(102, BIO), row(101, CBC, 'collected', { sample_collected_at: '2026-12-24T04:00:00Z' })], opts);
    assert.deepEqual([e.own.map((o) => o.code), e.copies], [['00000105'], 2], 'утренняя сиреневая и золотая');
});
