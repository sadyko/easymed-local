// TUBE_COLORS_V1 (решение владельца 2026-12-24) — КЛЮЧ ЦВЕТА ПРОБИРКИ.
//
// services.tube_color хранит ключ CLSI (порядок забора), который пишет окно услуги:
// light_blue, red, gold, green, lavender, pink, grey, royal_blue, yellow_acd, black,
// none. Очередь лаборатории прежде знала другой, старый набор (purple, blue, gray,
// yellow) и всё незнакомое рисовала серой точкой с самим словом — на снимке
// владельца «light_blue».
//
// Модуль чистый и без текста на экран: его берут и экран (admin/tube-colors.js —
// цвета и подписи), и lab-tube.js (сколько этикеток печатать — по цветам пробирок
// дня, LAB_LABEL_COPIES_V1), которую тестирует node --test на сервере.

/** Ключи окна услуги, в порядке забора (CLSI). */
export const TUBE_KEYS = Object.freeze([
    'light_blue', 'red', 'gold', 'green', 'lavender', 'pink', 'grey',
    'royal_blue', 'yellow_acd', 'black', 'none',
]);

// Старые ключи прежней очереди — по тому, как она их подписывала:
// purple «ЭДТА», blue «Цитрат», gray «Фторид», yellow «Гель» (SST — золотая).
const ALIASES = Object.freeze({ purple: 'lavender', blue: 'light_blue', gray: 'grey', yellow: 'gold' });

/**
 * Ключ CLSI по сохранённому значению. Пусто — ''. Незнакомое слово клиники
 * возвращается как есть (в нижнем регистре, без пробелов по краям): экран покажет
 * его, а счёт этикеток посчитает его отдельным цветом.
 */
export function tubeColorKey(raw) {
    if (raw == null) return '';
    const k = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!k) return '';
    return ALIASES[k] || k;
}

/** Ключ из списка окна услуги (а не чужое слово). */
export function isKnownTube(raw) {
    return TUBE_KEYS.includes(tubeColorKey(raw));
}
