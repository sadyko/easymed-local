// INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — «Страховые полисы» в настройках: покрытие
// действует (скидка плательщику), поэтому программа без процента или без плательщика не сохраняется —
// в визите её не предложат, и человек не поймёт почему. Прежнюю запись с нулём можно выключить.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
globalThis.document = { documentElement: {}, createElement: () => ({ style: {} }), addEventListener() {} };
globalThis.window = { location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, addEventListener() {}, dispatchEvent() { return true; } };
const { LOOKUP_CONFIG } = await import('../views/settings-hub.js');
const { policiesOfPayer } = await import('../../shared/payer-policy-rule.js');

const cfg = LOOKUP_CONFIG.payer_policies;
const save = (p) => cfg.beforeSave(p, { isEdit: p.active !== undefined, row: null });

test('процент — больше 0 и не больше 100; выключить прежнюю запись можно и с нулём', () => {
    for (const bad of [0, -5, 101, 8500]) assert.match(String(save({ name: 'А', payer_id: 7, coverage_percent: bad })), /больше 0 и не больше 100%/, 'принят процент ' + bad);
    for (const good of [0.5, 85, 100]) assert.equal(save({ name: 'А', payer_id: 7, coverage_percent: good }), undefined);
    assert.equal(save({ name: 'А', payer_id: 7, coverage_percent: 0, active: 0 }), undefined);
    assert.match(String(save({ name: 'А', payer_id: 7, coverage_percent: 0, active: 1 })), /больше 0/);
});

test('что форма сохраняет — то визит предлагает: плательщик обязателен', () => {
    assert.equal(cfg.fields.find((f) => f.key === 'payer_id').required, true);
    assert.equal(policiesOfPayer([{ id: 1, payer_id: 7, coverage_percent: 0.5, active: 1 }], 7).length, 1);
    assert.equal(policiesOfPayer([{ id: 1, payer_id: null, coverage_percent: 85, active: 1 }], 7).length, 0);
});

test('экран говорит, что значит процент: скидка плательщику, только его услуги, выбирают в «Кто платит»', () => {
    for (const piece of [/85%/, /скидкой 15%/, /Пациент эту разницу не доплачивает/, /«Кто платит»/]) assert.match(cfg.intro, piece);
});
