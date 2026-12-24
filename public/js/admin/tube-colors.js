// TUBE_COLORS_V1 (решение владельца 2026-12-24) — ЦВЕТА И НАЗВАНИЯ ПРОБИРОК.
//
// Владелец: «can we setup the colors of the tubes into a queue and the settings in
// the services. i mean show actual colors». Названия — по-русски (в узбекском и
// английском интерфейсе — на их языке), рядом — кружок цвета крышки.
//
// Один перечень на всю программу: окно услуги (service-editor.js), старая форма
// (sections.js) и очередь лаборатории (laboratory.js). Ключи — shared/tube-color-key.js.
import { tr } from './i18n.js';
import { TUBE_KEYS, tubeColorKey } from '../shared/tube-color-key.js';

// Цвет — как у крышки вакуумной пробирки; 'none' — без пробирки (контейнер):
// пустой кружок пунктиром, а не цвет.
export const TUBE_COLORS = Object.freeze([
    { key: 'light_blue', hex: '#5fb4e5', name: () => tr('Голубая'),          use: () => tr('Коагулограмма (ПВ, МНО, АЧТВ)') },
    { key: 'red',        hex: '#d0312d', name: () => tr('Красная'),          use: () => tr('Биохимия сыворотки, лекарства') },
    { key: 'gold',       hex: '#d4a017', name: () => tr('Золотая (гель)'),   use: () => tr('Биохимия, серология, иммунология') },
    { key: 'green',      hex: '#1e9e5a', name: () => tr('Зелёная'),          use: () => tr('Биохимия плазмы, аммиак') },
    { key: 'lavender',   hex: '#9b7ed9', name: () => tr('Сиреневая (ЭДТА)'), use: () => tr('ОАК, гематология, HbA1c') },
    { key: 'pink',       hex: '#ef8fb6', name: () => tr('Розовая'),          use: () => tr('Группа крови, совместимость') },
    { key: 'grey',       hex: '#9aa0a6', name: () => tr('Серая'),            use: () => tr('Глюкоза, лактат') },
    { key: 'royal_blue', hex: '#2353b8', name: () => tr('Синяя'),            use: () => tr('Микроэлементы, тяжёлые металлы') },
    { key: 'yellow_acd', hex: '#f2c230', name: () => tr('Жёлтая (ACD)'),     use: () => tr('HLA, отцовство, проточная цитометрия') },
    { key: 'black',      hex: '#1f1f1f', name: () => tr('Чёрная'),           use: () => tr('СОЭ') },
    { key: 'none',       hex: 'none',    name: () => tr('Без пробирки'),     use: () => tr('Моча, кал, мазок, слюна') },
]);

if (TUBE_COLORS.map((t) => t.key).join() !== TUBE_KEYS.join()) {
    throw new Error('tube-colors.js: TUBE_COLORS != shared/tube-color-key.js TUBE_KEYS');
}

/**
 * Пробирка по сохранённому значению: {key, hex, name, use} или null (пусто).
 * Незнакомое слово клиники — {key, hex: '', name: само слово}: показываем как есть.
 */
export function tubeInfo(raw) {
    const key = tubeColorKey(raw);
    if (!key) return null;
    const t = TUBE_COLORS.find((x) => x.key === key);
    if (t) return { key, hex: t.hex, name: t.name(), use: t.use() };
    const shown = String(raw).trim();
    return { key, hex: '', name: shown, use: '' };
}

/**
 * Варианты списка «Цвет пробирки»: [value, label, swatch]. Первый — пустой
 * («—», не лабораторный анализ); swatch — для ui-select (data-swatch).
 */
export function tubeOptions(blankLabel = '—') {
    return [['', blankLabel, ''], ...TUBE_COLORS.map((t) => [t.key, t.name() + ' · ' + t.use(), t.hex])];
}
