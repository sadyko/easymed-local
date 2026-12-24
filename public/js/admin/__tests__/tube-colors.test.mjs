// TUBE_COLORS_V1 (решение владельца 2026-12-24) — один перечень пробирок: окно
// услуги, очередь лаборатории, счёт этикеток. На снимке владельца очередь рисовала
// ключ окна услуги «light_blue» серой точкой с самим словом: у очереди был свой,
// старый набор ключей. Здесь закреплено, что перечень один, у каждого ключа есть
// цвет и имя на трёх языках, а старые ключи читаются.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => 'ru', setItem() {}, removeItem() {}, clear() {} };
globalThis.document = globalThis.document || { documentElement: {}, addEventListener() {}, removeEventListener() {} };
globalThis.window = globalThis.window || { location: { hostname: 'localhost' }, addEventListener() {}, removeEventListener() {} };

const { STRINGS } = await import('../i18n-strings.js');
const { TUBE_COLORS, tubeInfo, tubeOptions } = await import('../tube-colors.js');
const { TUBE_KEYS, tubeColorKey, isKnownTube } = await import('../../shared/tube-color-key.js');

const CYR = /[\u0400-\u04FF]/;

test('каждый ключ окна услуги — с цветом крышки и именем и назначением на трёх языках', () => {
    assert.deepEqual(TUBE_COLORS.map((t) => t.key), [...TUBE_KEYS]);
    for (const t of TUBE_COLORS) {
        assert.ok(t.key === 'none' ? t.hex === 'none' : /^#[0-9a-f]{6}$/i.test(t.hex), t.key + ': нет цвета');
        for (const s of [t.name(), t.use()]) {
            const e = STRINGS[s];
            assert.ok(e && e.ru && e.uz && e.en, t.key + ': «' + s + '» нет в словаре на трёх языках');
            assert.ok(!CYR.test(e.uz) && !CYR.test(e.en), t.key + ': кириллица в uz/en');
        }
    }
    const hexes = TUBE_COLORS.filter((t) => t.key !== 'none').map((t) => t.hex.toLowerCase());
    assert.equal(new Set(hexes).size, hexes.length, 'две пробирки одного цвета не различить глазом');
});

test('ключ окна услуги даёт свой цвет и русское имя, а не серую точку и само слово', () => {
    const t = tubeInfo('light_blue');
    assert.equal(t.name, 'Голубая');
    assert.equal(t.hex, '#5fb4e5');
    assert.equal(tubeInfo('none').name, 'Без пробирки');
    assert.equal(tubeInfo(''), null);
    assert.equal(tubeInfo(null), null);
});

test('старые ключи прежней очереди читаются по тому, как она их подписывала', () => {
    assert.equal(tubeColorKey('purple'), 'lavender');   // «ЭДТА»
    assert.equal(tubeColorKey('blue'), 'light_blue');   // «Цитрат»
    assert.equal(tubeColorKey('gray'), 'grey');         // «Фторид»
    assert.equal(tubeColorKey('yellow'), 'gold');       // «Гель»
    assert.equal(tubeColorKey(' Light Blue '), 'light_blue');
    assert.equal(tubeInfo('PURPLE').name, 'Сиреневая (ЭДТА)');
    assert.ok(isKnownTube('gray') && !isKnownTube('зелёная крышка'));
});

test('своё слово клиники (из импорта) показывается как есть, без чужого цвета', () => {
    const t = tubeInfo('Зелёная крышка');
    assert.equal(t.name, 'Зелёная крышка');
    assert.equal(t.hex, '');
});

test('варианты списка: первый пустой, у остальных подпись «имя · назначение» и кружок', () => {
    const opts = tubeOptions();
    assert.deepEqual(opts[0], ['', '—', '']);
    assert.equal(opts.length, TUBE_KEYS.length + 1);
    const lb = opts.find(([v]) => v === 'light_blue');
    assert.equal(lb[1], 'Голубая · Коагулограмма (ПВ, МНО, АЧТВ)');
    assert.equal(lb[2], '#5fb4e5');
    assert.ok(!opts.some(([, l]) => /Light blue|Coagulation/.test(l)), 'в русском интерфейсе остались английские подписи');
});
