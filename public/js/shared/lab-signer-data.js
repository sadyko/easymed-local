// PRINT_PERFORMER_V1 (решение владельца 2026-11-07, п. 9) — подпись бланка анализов:
// тот, кто их ПОДТВЕРДИЛ, с ролью «Врач-лаборант»; несколько — через запятую.
// TG_LAB_BATCH_V1 — вынесено из views/lab-signer.js (тому нужна сеть браузера): ту же
// подпись ставит и бот, который печатал «Заведующий лабораторией». Модуль чистый.

/* i18n-exempt-start: подпись печатного бланка — двуязычная (ru · uz), не текст экрана */
export const LAB_SIGNER_ROLE = 'Врач-лаборант';
export const LAB_SIGNER_ROLE_UZ = 'Laborant shifokor';
export const LAB_SIGNER_SPEC = 'Проверил и выдал';
/* i18n-exempt-end */

/** Данные подписи бланка: имена подтвердивших; пусто — подписи нет. */
export function labSignerData(names) {
    const list = (names || []).map((n) => String(n || '').trim()).filter(Boolean);
    if (!list.length) return { labChief: '', labChiefSpec: '', labChiefRole: LAB_SIGNER_ROLE, labChiefRoleUz: LAB_SIGNER_ROLE_UZ };
    return { labChief: list.join(', '), labChiefSpec: LAB_SIGNER_SPEC, labChiefRole: LAB_SIGNER_ROLE, labChiefRoleUz: LAB_SIGNER_ROLE_UZ };
}
