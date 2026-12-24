// LAB_LATER_DRAW_V1 (решение владельца 2026-12-24) — ПОЗДНИЙ ЗАБОР: СВОЙ НОМЕР.
//
// Номер дня пациента один на все его пробирки за день (LAB_PATIENT_BARCODE_V1). Ревью
// R5: если утром пробирку прибора уже взяли (ОАК), а днём назначили ещё анализ того же
// прибора («Ретикулоциты»), — это ВТОРАЯ пробирка с тем же номером. Анализатор их не
// различает: какая прогнана первой, та пишет в заказ другой (и поверх набранного руками).
// Теперь анализ, назначенный ПОСЛЕ того, как пробирку его прибора за день уже взяли, —
// отдельный забор со своим номером.
//
// Правило — одно для карточки (lab-tube.js dayLabels), приёма (server/lis/ingest.js) и
// списка дня (orders-day.js). Модуль чистый: без DOM, без сети, без текста на экран — его
// берут и браузер, и сервер.
//
//   • Момент забора строки (drawnAt) — «Проба взята» (sample_collected_at), иначе — первый
//     результат строки: у пробы, посчитанной без «Проба взята», забор всё равно был.
//   • idx строки — сколько РАЗНЫХ моментов забора у ДРУГИХ строк того же прибора было
//     раньше, чем её создали. 0 — анализ назначен до любого забора этого прибора за день
//     (номер дня, как прежде); 1 и больше — поздний забор.
//   • Моменты — неизменные факты (создана, взята), поэтому группа не меняется, когда
//     позднюю пробу потом отметят «Проба взята» (ревью R5, находка 5).
//   • Группа позднего забора — прибор + idx + «моча / не моча» (стаканчик мочи и пробирка
//     крови — разные контейнеры); её номер — самая старая строка группы (anchorId).
//   • Строка без прибора — не поздний забор (её приём не заполняет); время, которое не
//     разобрать, — не момент (idx 0).

/** Момент (мс) из ISO-времени базы ('YYYY-MM-DDTHH:MM:SSZ') или Date; null — не момент (пусто, один день без времени, мусор). */
export function momentOf(value) {
    if (value == null || value === '') return null;
    if (value instanceof Date) { const t = value.getTime(); return Number.isFinite(t) ? t : null; }
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    const s = String(value).trim();
    // День без времени ('2026-12-24') — не момент: Date.parse прочёл бы его полночью UTC.
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return null;
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
}

/**
 * Момент забора строки: «Проба взята» (sample_collected_at), иначе — первый результат.
 * @param {{sample_collected_at?:string|null}} line
 * @param {string|null} [firstResultAt]  время первой строки результата (lab_results)
 * @returns {string|null}
 */
export function drawnAt(line, firstResultAt = null) {
    const c = line && line.sample_collected_at;
    if (c != null && c !== '') return String(c);
    return firstResultAt != null && firstResultAt !== '' ? String(firstResultAt) : null;
}

/**
 * Поздние заборы строк ОДНОГО дня пациента.
 * @param {Array<{id:number|string, deviceId:any, createdAt:any, drawnAt:any, urine?:boolean}>} lines
 *        строки дня пациента: прибор панели услуги (null — без прибора), когда создана,
 *        когда взята (drawnAt выше), моча ли
 * @returns {Map<number, {idx:number, group:string, anchorId:number}>}  у каждой строки с прибором;
 *          idx 0 — номер дня; group — прибор + idx + моча/не моча; anchorId — меньший номер строки группы
 */
export function laterDraws(lines) {
    const list = (lines || []).filter((l) => l && l.id != null && l.deviceId != null && l.deviceId !== '')
        .map((l) => ({ id: Number(l.id), dev: String(l.deviceId), created: momentOf(l.createdAt), drawn: momentOf(l.drawnAt), urine: !!l.urine }));
    const out = new Map();
    for (const l of list) {
        const seen = new Set();
        if (l.created != null) {
            for (const o of list) {
                if (o === l || o.dev !== l.dev || o.drawn == null) continue;
                if (o.drawn < l.created) seen.add(o.drawn);
            }
        }
        const idx = seen.size;
        out.set(l.id, { idx, group: 'd' + l.dev + '|' + idx + '|' + (l.urine ? 'u' : 'o'), anchorId: l.id });
    }
    const anchor = new Map();   // группа → меньший номер строки
    for (const [id, e] of out) if (!anchor.has(e.group) || id < anchor.get(e.group)) anchor.set(e.group, id);
    for (const e of out.values()) e.anchorId = anchor.get(e.group);
    return out;
}
