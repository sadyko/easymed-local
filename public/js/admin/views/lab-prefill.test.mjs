// LIS_PANEL_PREFILL_V1 (2026-12-22) — правила «Заполнить из анализатора».
// Владелец: код, единица и норма из первых результатов прибора; применяется
// только после «Подтвердить все»; норма клиники главнее.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latinTokens, rowTokens, findSent, parseDeviceRange, unitKey, sameUnit, hasClinicRange, unitClash, planPrefill, realUnit } from './lab-prefill.js';

const row = (over = {}) => ({ name: '', code: null, unit: '', value_type: 'numeric', ref_low: null, ref_high: null, ref_text: '',
  ref_low_m: null, ref_high_m: null, ref_low_f: null, ref_high_f: null, ref_ranges: null, device_code: '', device_code_confirmed: 0, ...over });

// Как присылают: Mindray по сети — «6690-2^WBC^LN» с нормой; переадресатор Sysmex — «WBC^^SYSMEX» без нормы.
const MINDRAY = [
  { code: '08001', name: 'Take Mode', system: '99MRC', value_type: 'IS', unit: '', range: '' },
  { code: '6690-2', name: 'WBC', system: 'LN', value_type: 'NM', unit: '10*9/L', range: '4.00-10.00' },
  { code: '718-7', name: 'HGB', system: 'LN', value_type: 'NM', unit: 'g/L', range: '110-160' },
  { code: '777-3', name: 'PLT', system: 'LN', value_type: 'NM', unit: '10*9/L', range: '100-300' },
  { code: '15551-4', name: 'WBC Histogram. Left Line', system: '99MRC', value_type: 'NM', unit: '', range: '' },
];
const SYSMEX = [
  { code: 'WBC', name: '', system: 'SYSMEX', value_type: 'NM', unit: '10*3/uL', range: '' },
  { code: 'HGB', name: '', system: 'SYSMEX', value_type: 'NM', unit: 'g/dL', range: '' },
  { code: 'NEUT%', name: '', system: 'SYSMEX', value_type: 'NM', unit: '%', range: '' },
  { code: 'NEUT#', name: '', system: 'SYSMEX', value_type: 'NM', unit: '10*3/uL', range: '' },
];

test('обозначения строки: латиница из имени, не короче двух знаков, с буквой', () => {
  assert.deepEqual(latinTokens('Лейкоциты (WBC)'), ['WBC']);
  assert.deepEqual(latinTokens('NEU% Нейтрофилы'), ['NEU%']);
  assert.deepEqual(latinTokens('Нейтрофилы, % (NEUT#)'), ['NEUT#']);
  assert.deepEqual(latinTokens('RDW-SD, фл'), ['RDW-SD']);
  assert.deepEqual(latinTokens('Тромбоциты, 10^9/л'), [], '«10» и «9» — не обозначения');
  assert.deepEqual(latinTokens('ЛейкоцитыWBC'), ['WBC'], 'склеенное имя каталога');
  assert.deepEqual([...rowTokens(row({ name: 'Лейкоциты' }), [{ code: 'WBC', name: 'Лейкоциты' }])], ['WBC'],
    'русское имя — через типовой список модели');
});

test('норма прибора: «a-b» числами, запятая — точка; прочее — нет', () => {
  assert.deepEqual(parseDeviceRange('4.00-10.00'), { low: 4, high: 10 });
  assert.deepEqual(parseDeviceRange('3,5 – 5,5'), { low: 3.5, high: 5.5 });
  assert.deepEqual(parseDeviceRange('-1.0-2.0'), { low: -1, high: 2 });
  for (const bad of ['', '-', '<5', '>1.2', '10-4', 'N', '4.0', 'abc-def']) assert.equal(parseDeviceRange(bad), null, bad);
});

test('единицы: одно количество под разными записями — одна единица; г/л и g/dL — разные', () => {
  for (const [a, b] of [['10^9/л', '10*9/L'], ['10^9/л', '10*3/uL'], ['x10*9/L', '10^9/l'], ['10^12/л', '10*6/uL'],
    ['г/л', 'g/L'], ['ммоль/л', 'mmol/L'], ['мкмоль/л', 'umol/L'], ['Ед/л', 'U/L'], ['МЕ/л', 'IU/L'], ['фл', 'fL'], ['пг', 'pg'], ['%', '%'], ['мм/ч', 'mm/h']]) {
    assert.ok(sameUnit(a, b), `${a} = ${b} (${unitKey(a)} / ${unitKey(b)})`);
  }
  for (const [a, b] of [['г/л', 'g/dL'], ['10^9/л', '10^12/L'], ['ммоль/л', 'mg/dL'], ['%', 'fL']]) {
    assert.ok(!sameUnit(a, b), `${a} ≠ ${b}`);
  }
  assert.ok(sameUnit('', 'g/dL'), 'пустая — не расхождение');
});

test('норма клиники: любая заданная — есть', () => {
  assert.equal(hasClinicRange(row()), false);
  assert.equal(hasClinicRange(row({ ref_ranges: '[]' })), false);
  for (const over of [{ ref_low: 4 }, { ref_high: 0 }, { ref_text: 'отр.' }, { ref_low_m: 130 }, { ref_high_f: 150 },
    { ref_ranges: [{ label: 'дети', low: 1, high: 2 }] }, { ref_ranges: '[{"label":"x"}]' }]) {
    assert.equal(hasClinicRange(row(over)), true, JSON.stringify(over));
  }
});

test('Mindray: поле, единица и норма — строкам без них; служебные строки прибора не предлагаются', () => {
  const rows = [row({ name: 'Лейкоциты (WBC)' }), row({ name: 'Гемоглобин (HGB)', unit: 'г/л' }), row({ name: 'Тромбоциты (PLT)', unit: '10^9/л', ref_low: 150, ref_high: 400 })];
  const plan = planPrefill({ rows, sent: MINDRAY });
  assert.deepEqual(plan, [
    { index: 0, code: 'WBC', unit: '10^9/L', low: 4, high: 10 },
    { index: 1, code: 'HGB', low: 110, high: 160 },
    { index: 2, code: 'PLT' },   // норма клиники главнее — решение владельца 2026-12-22
  ]);
  assert.ok(!plan.some((s) => /Histogram|Take Mode/.test(s.code || '')));
});

test('Sysmex через переадресатор: код и единица; г/л против g/dL — нормы нет, а расхождение видно', () => {
  const rows = [row({ name: 'Лейкоциты (WBC)', unit: '10^9/л' }), row({ name: 'Гемоглобин (HGB)', unit: 'г/л' }), row({ name: 'Нейтрофилы, % (NEUT%)' })];
  assert.deepEqual(planPrefill({ rows, sent: SYSMEX }), [
    { index: 0, code: 'WBC' }, { index: 1, code: 'HGB' }, { index: 2, code: 'NEUT%', unit: '%' },
  ]);
  assert.equal(unitClash(row({ unit: 'г/л', device_code: 'HGB' }), SYSMEX), 'g/dL');
  assert.equal(unitClash(row({ unit: '10^9/л', device_code: 'WBC' }), SYSMEX), '', '10^9/л = 10^3/мкл');
  assert.equal(unitClash(row({ unit: '', device_code: 'HGB' }), SYSMEX), '');
});

test('спорное не предлагается: два поля строке, одно поле двум строкам, поле уже у другой строки', () => {
  // «WBC/PLT» — два поля прибора: какое из них, решает человек.
  assert.deepEqual(planPrefill({ rows: [row({ name: 'Индекс WBC/PLT' })], sent: MINDRAY }), []);
  // Две строки хотят одно поле — ни одной.
  assert.deepEqual(planPrefill({ rows: [row({ name: 'Лейкоциты (WBC)' }), row({ name: 'WBC повторно' })], sent: MINDRAY }), []);
  // Поле уже держит другая строка (подтверждённая или нет) — второй не предлагаем.
  const rows = [row({ name: 'Лейкоциты', device_code: '6690-2', device_code_confirmed: 1, unit: '10^9/л', ref_low: 4, ref_high: 9 }), row({ name: 'Лейкоциты (WBC)' })];
  assert.deepEqual(planPrefill({ rows, sent: MINDRAY }), []);
});

test('строка с кодом: подсказывается только пустое; текстовая строка — без единицы и нормы', () => {
  const rows = [
    row({ name: 'Лейкоциты', device_code: 'WBC', device_code_confirmed: 1 }),
    row({ name: 'Гемоглобин', device_code: 'HGB', device_code_confirmed: 1, unit: 'г/л', ref_text: '120–160' }),
    row({ name: 'Тромбоциты (PLT)', value_type: 'text' }),
    row({ name: '' , device_code: '' }),
  ];
  assert.deepEqual(planPrefill({ rows, sent: MINDRAY }), [
    { index: 0, unit: '10^9/L', low: 4, high: 10 },
    { index: 2, code: 'PLT' },
  ]);
  assert.equal(findSent(MINDRAY, 'wbc').code, '6690-2', 'код строки — имя поля, без регистра');
  assert.equal(findSent(MINDRAY, ''), null);
});

test('BS-200: номер теста — код, имя теста — подпись', () => {
  const sent = [{ code: '12', name: '', label: 'GLU', value_type: 'NM', unit: 'mmol/L', range: '3.9-6.1' }];
  assert.deepEqual(planPrefill({ rows: [row({ name: 'Глюкоза (GLU)', unit: 'ммоль/л' })], sent }), [{ index: 0, code: '12', low: 3.9, high: 6.1 }]);
});

// Ревью 2026-12-22.
test('ревью: «0-0» — не норма; единица прибора не названа — норма строке со своей единицей не подставляется', () => {
  for (const bad of ['0-0', '0.00-0.00', '5-5']) assert.equal(parseDeviceRange(bad), null, bad);
  const sent = [{ code: 'HGB', name: '', system: 'X', value_type: 'NM', unit: '', range: '12.0-16.0' }];
  assert.deepEqual(planPrefill({ rows: [row({ name: 'Гемоглобин (HGB)', unit: 'г/л' })], sent }), [{ index: 0, code: 'HGB' }],
    'г/л против неизвестной единицы — сравнить не с чем, нормы нет');
  assert.deepEqual(planPrefill({ rows: [row({ name: 'Гемоглобин (HGB)' })], sent }), [{ index: 0, code: 'HGB', low: 12, high: 16 }],
    'строка без единицы — норма прибора, как прежде');
});

test('ревью: русские «Е» — регистр важен; Е/л, тыс/мкл, мЕд/мл — те же единицы', () => {
  assert.ok(!sameUnit('мЕ/л', 'МЕ/л'), 'милли-единицы — не международные единицы');
  assert.ok(!sameUnit('мЕ/л', 'U/L'), 'мЕ/л не U/L');
  for (const [a, b] of [['мЕ/л', 'mU/L'], ['МЕ/л', 'U/L'], ['Е/л', 'U/L'], ['ЕД/л', 'U/L'], ['тыс/мкл', '10^3/uL'], ['тыс/мкл', '10^9/л'],
    ['мЕд/мл', 'mIU/mL'], ['мМЕ/мл', 'mIU/mL'], ['мкЕд/мл', 'uIU/mL'], ['мкМЕ/мл', 'µIU/mL']]) {
    assert.ok(sameUnit(a, b), `${a} = ${b} (${unitKey(a)} / ${unitKey(b)})`);
  }
  assert.ok(!sameUnit('мМЕ/мл', 'мкМЕ/мл'), 'милли- и микро- — разные');
});

// 2026-12-22, :8000: прибор прислал «10^9/L» без экранирования — в HL7 это «10».
test('обрезанная единица («10») не подставляется и не даёт ложного «прибор присылает»', () => {
  assert.equal(realUnit('10'), false);
  assert.equal(realUnit('9'), false);
  for (const ok of ['10*9/L', 'g/L', '%', 'г/л', 'fL', 'µmol/L']) assert.equal(realUnit(ok), true, ok);
  const sent = [{ code: 'WBC', name: '', system: 'X', value_type: 'NM', unit: '10', range: '' }];
  assert.deepEqual(planPrefill({ rows: [row({ name: 'Лейкоциты (WBC)' })], sent }), [{ index: 0, code: 'WBC' }], 'код — да, единица «10» — нет');
  assert.equal(unitClash(row({ name: 'Лейкоциты', unit: '10^9/л', device_code: 'WBC' }), sent), '', 'не расхождение, а непрочитанная единица');
});
