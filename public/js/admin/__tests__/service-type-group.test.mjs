// SERVICE_TYPE_GROUP_V1 (решение владельца 2026-12-24) — тип не из чужой группы.
//
// В настройках услуг под группой «Лаборатория» стояли анализы с типами
// «Консультации», «Диагностика», «Процедуры»: группа — одна из пяти, тип — слово
// клиники, стандартные типы названы как группы, и ничто не мешало перепутать.
// Правило одно (service-editor-logic.js) — для окна услуги, service_save и импорта
// Excel; здесь — само правило и импорт.
import { test } from 'node:test';
import assert from 'node:assert/strict';

class F { constructor(t) { this.tagName = String(t).toUpperCase(); this.style = {}; this.children = []; this.attrs = {}; this.className = ''; this._t = ''; this.dataset = {}; this.value = ''; }
    appendChild(c) { this.children.push(c); return c; } removeChild() {} setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener() {} removeEventListener() {} querySelector() { return null; } querySelectorAll() { return []; } remove() {}
    get textContent() { return this._t; } set textContent(v) { this._t = String(v); }
    get classList() { return { contains: () => false, add() {}, remove() {}, toggle() {} }; } }
const mk = (t) => new F(t);
globalThis.Node = F;
globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };
globalThis.document = { createElement: mk, createElementNS: (_n, t) => mk(t), createTextNode: (t) => { const e = mk('#text'); e._t = String(t); return e; }, head: mk('head'), body: mk('body'), documentElement: mk('html'), addEventListener() {}, removeEventListener() {}, getElementById() { return null; } };
globalThis.window = { location: { hostname: 'localhost' }, localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {} };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => fn();

const { typeWordGroup, typeGroupConflict, groupTypeRow, sectionLabelOf, GROUP_TYPE_WORDS, SERVICE_SECTIONS } = await import('../service-editor-logic.js');
const { buildImportRow } = await import('../views/section-import-export.js');

test('слово каждой из пяти групп узнаётся — в любом регистре, с пробелами, ё = е', () => {
    assert.deepEqual(Object.keys(GROUP_TYPE_WORDS).sort(), SERVICE_SECTIONS.map((s) => s.type).sort());
    assert.equal(typeWordGroup('Консультации'), 'consultation');
    assert.equal(typeWordGroup('  консультация '), 'consultation');
    assert.equal(typeWordGroup('ЛАБОРАТОРИЯ'), 'lab');
    assert.equal(typeWordGroup('Диагностика'), 'imaging');
    assert.equal(typeWordGroup('Процедуры'), 'procedure');
    assert.equal(typeWordGroup('Хирургия'), 'other');
    assert.equal(typeWordGroup('Surgery'), 'other');
    assert.equal(typeWordGroup('Laboratoriya'), 'lab');
});

test('свои слова клиники — не слово группы, правило их не трогает', () => {
    for (const w of ['Лучевая диагностика', 'Анализы крови', 'УЗИ', '', null, undefined]) {
        assert.equal(typeWordGroup(w), null, String(w));
        assert.equal(typeGroupConflict(w, 'lab'), null, String(w));
    }
});

test('конфликт — только слово ДРУГОЙ группы; radiology читается как диагностика', () => {
    assert.equal(typeGroupConflict('Консультации', 'lab'), 'consultation');
    assert.equal(typeGroupConflict('Процедуры', 'lab'), 'procedure');
    assert.equal(typeGroupConflict('Диагностика', 'lab'), 'imaging');
    assert.equal(typeGroupConflict('Лаборатория', 'lab'), null);
    assert.equal(typeGroupConflict('Диагностика', 'radiology'), null);
    assert.equal(typeGroupConflict('Хирургия', 'procedure'), 'other');
    assert.equal(sectionLabelOf('lab'), 'Лаборатория');
    assert.equal(sectionLabelOf('radiology'), 'Диагностика');
});

test('тип своей группы в справочнике — активный первым; нет такого — null', () => {
    const rows = [
        { id: 1, name: 'Консультации', active: 1 },
        { id: 3, name: 'Лаборатория', active: 0 },
        { id: 7, name: 'лаборатория ', active: 1 },
        { id: 9, name: 'Анализы крови', active: 1 },
    ];
    assert.equal(groupTypeRow('lab', rows).id, 7);
    assert.equal(groupTypeRow('lab', [rows[1]]).id, 3, 'неактивный — лучше, чем ничего');
    assert.equal(groupTypeRow('procedure', rows), null);
    assert.equal(groupTypeRow('consultation', rows).id, 1);
});

// Импорт: колонка «type» ищется по существующим типам клиники (lookups.type).
const LOOKUPS = () => ({ type: new Map([['консультации', 1], ['лаборатория', 3], ['анализы крови', 9]]) });
const BASE = { name: 'АЛТ', group: 'Лаборатория', price: 50000 };

test('импорт: анализ с типом «Консультации» — тип по разделу, строка предупреждает с номером', () => {
    const row = buildImportRow('services', { ...BASE, type: 'Консультации' }, { rowNum: 12, lookups: LOOKUPS() });
    assert.equal(row.payload.type, 'lab');
    assert.deepEqual(row.payload.type_id, { __autoCreate: { table: 'service_types', keyField: 'name', value: 'Лаборатория' } },
        'тип другой группы ушёл в услугу: ' + JSON.stringify(row.payload.type_id));
    assert.equal(row.status, 'warn');
    const note = row.notes.find((n) => /название другой группы/.test(String(n)));
    assert.ok(note && /Строка 12\b/.test(note) && note.includes('АЛТ') && note.includes('Консультации'), JSON.stringify(row.notes));
});

test('импорт: свой тип группы и своё слово клиники — как есть, без предупреждения', () => {
    const own = buildImportRow('services', { ...BASE, type: 'Лаборатория' }, { rowNum: 2, lookups: LOOKUPS() });
    assert.equal(own.payload.type_id, 3);
    assert.equal(own.status, 'ok', JSON.stringify(own.notes));
    const word = buildImportRow('services', { ...BASE, type: 'Анализы крови' }, { rowNum: 3, lookups: LOOKUPS() });
    assert.equal(word.payload.type_id, 9);
    assert.equal(word.status, 'ok', JSON.stringify(word.notes));
});
