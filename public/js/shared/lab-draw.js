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
//   • Момент забора строки (drawnAt) — САМЫЙ РАННИЙ из двух: «Проба взята» по часам СЕРВЕРА
//     (lab_drawn_at, мигр. 308; у строки до миграции — sample_collected_at) и первый
//     результат строки (у пробы, посчитанной без «Проба взята», забор всё равно был).
//   • Назначена (orderedAt) — ПОЗДНИЙ из двух: создана (created_at) и отпущена в лабораторию
//     (lab_ready_at, мигр. 308: статус вошёл в статусы забора — оплатили днём).
//   • idx строки — сколько РАЗНЫХ моментов забора у ДРУГИХ строк того же прибора было
//     раньше РАННЕГО из двух: когда её назначили и когда взяли её саму (если взяли). 0 —
//     анализ назначен до любого забора этого прибора за день или взят вместе с первой
//     пробиркой (номер дня, как прежде); 1 и больше — поздний забор.
//   • Моменты — неизменные факты (создана, отпущена, взята по часам сервера, первый
//     результат), поэтому группа не меняется, когда позднюю пробу потом отметят «Проба
//     взята» (ревью R5, находка 5) или «Собрать образец» после результата (ревью R6, 4).
//   • Группа позднего забора — прибор + idx + «моча / не моча» (стаканчик мочи и пробирка
//     крови — разные контейнеры); её номер — самая старая строка группы (anchorId).
//   • Строка без прибора — не поздний забор (её приём не заполняет); время, которое не
//     разобрать, — не момент (idx 0).
//
// Ревью R6 (решения 2026-12-24, D-R6-1…3) — почему так:
//   • ДВЕ ПАРЫ ЧАСОВ. «Проба взята» ставил браузер (laboratory.js nowIso), а created_at и
//     lab_results.created_at — сервер. ПК лаборатории отстаёт на 2 минуты — и каждая строка
//     «назначена после забора»: пробирка номера дня не кормила ничего. Теперь момент забора —
//     lab_drawn_at (триггер мигр. 308, часы сервера); sample_collected_at браузера — только
//     запасной путь (строка до миграции; карточка до перечитывания очереди).
//   • ОПЛАЧЕНО ДНЁМ. «Ретикулоциты» завели в 08:00 и не оплатили, ОАК взяли в 08:30, оплатили
//     в 12:00: по created_at строка была «до забора» и делила номер дня с утренней пробиркой.
//     Назначена — когда стала доступна для забора (lab_ready_at), а не когда её завели.
//     scheduled_at — не в счёт: плановое время в будущем сдвинуло бы строки, взятые вместе
//     с утренней пробиркой.
//   • ВЗЯТА ВМЕСТЕ. Строка, которую взяли самой первой пробиркой, — номер дня, даже если её
//     «назначили» позже (момент её же забора ограничивает счёт сверху).
//   • ВОЗВРАТ И ОТМЕНА (D-R6-3). Момент забора — физический факт: возвращённая кассой строка
//     свой забор не теряет (event), и номер её группы считается и по ней (anchor) — повторная
//     печать даёт тот же номер. Отменённую строку карточка не читает вовсе — её забора нет ни
//     у карточки, ни у приёма; приём лишь находит её группу по напечатанному номеру (phantom).
//
// Ревью R7 (2026-12-25) — правило при сомнении даёт строке СВОЮ этикетку: лишняя этикетка
// безвредна, общий номер может положить дневную кровь в утренний заказ.
//   • ЗАМЕНА УСЛУГИ (F2). «Заменить услугу» переписывает service_id строки на месте; база
//     ставит lab_swapped_at (мигр. 309). Назначена — не раньше замены (orderedAt берёт и его);
//     момент забора строки — только не раньше замены (drawnAt): «Проба взята» и результат до
//     неё — забор прежнего анализа, и ограничением счёта новому анализу он не служит.
//   • ВИЗИТ ПЕРЕНЕСЛИ, КАРТЫ ОБЪЕДИНИЛИ (F2c). База ставит lab_ready_at невзятым строкам
//     визита, чей местный день или пациент сменился (мигр. 309) — правило здесь то же.
//   • ДВА ПРИБОРА ОДНОЙ МОДЕЛИ (F3). Приём кормит строку с любого из них (ingest.js orderSide:
//     «та же модель» — lab_devices.profile), поэтому и заборы считаются по модели: drawKey —
//     профиль прибора, без профиля — сам прибор. Им же — группа и её номер: утренняя пробирка
//     одного BC-780 — событие и для анализа на втором, а дневные анализы обоих — одна пробирка
//     (один забор, один номер), как их и кормит приём.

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

const filled = (v) => (v != null && v !== '' ? String(v) : null);

/** Из двух времён — раньшее (later = false) или позднее (later = true); неразборчивое — не в счёт. */
function pickMoment(a, b, later) {
    const ma = momentOf(a);
    const mb = momentOf(b);
    if (ma == null) return mb == null ? (filled(a) || filled(b)) : String(b);
    if (mb == null) return String(a);
    return (later ? mb > ma : mb < ma) ? String(b) : String(a);
}

/**
 * Момент забора строки (ревью R6, D-R6-1): раньший из «Проба взята» и первого результата.
 * «Проба взята» — lab_drawn_at (часы сервера, триггер мигр. 308); его нет (строка до миграции,
 * карточка ещё не перечитала очередь) — sample_collected_at, как прежде. «Собрать образец»
 * после результата момент не сдвигает: первый результат раньше (ревью R6, находка 4).
 * Ревью R7 (F2) — строке заменили услугу (lab_swapped_at, мигр. 309): моменты РАНЬШЕ замены —
 * забор прежнего анализа, не этой строки; в счёт идут только те, что не раньше замены
 * (отметка «Проба взята» поверх прежней — sample_collected_at, первый результат после замены).
 * @param {{lab_drawn_at?:string|null, sample_collected_at?:string|null, lab_swapped_at?:string|null}} line
 * @param {string|null} [firstResultAt]  время первой строки результата (lab_results.created_at)
 * @returns {string|null}
 */
export function drawnAt(line, firstResultAt = null) {
    const swapped = momentOf(line && line.lab_swapped_at);
    const since = (v) => {
        const f = filled(v);
        if (!f || swapped == null) return f;
        const m = momentOf(f);
        return m != null && m >= swapped ? f : null;
    };
    const stamp = since(line && line.lab_drawn_at) || since(line && line.sample_collected_at);
    const first = since(firstResultAt);
    if (!stamp) return first;
    if (!first) return stamp;
    return pickMoment(stamp, first, false);
}

/**
 * Когда строку назначили (ревью R6, D-R6-2): позднее из «создана» (created_at) и «отпущена
 * в лабораторию» (lab_ready_at — статус вошёл в статусы забора, мигр. 308). Нет lab_ready_at
 * (строка до миграции, заведена сразу оплаченной) — created_at.
 * Ревью R7 (F2) — и «услугу заменили» (lab_swapped_at, мигр. 309): строка стала другим
 * заказом в момент замены — позднее из трёх.
 * @returns {string|null}
 */
export function orderedAt(createdAt, readyAt = null, swappedAt = null) {
    let out = filled(createdAt);
    for (const v of [readyAt, swappedAt]) {
        const f = filled(v);
        if (!f) continue;
        out = out ? pickMoment(out, f, true) : f;
    }
    return out;
}

/**
 * Ревью R7 (F3) — ключ счёта заборов и группы: модель прибора (lab_devices.profile), без
 * профиля — сам прибор. Тот же смысл «та же модель», что у приёма (ingest.js orderSide: панель
 * другого прибора кормится, когда профиль отправителя равен профилю прибора панели).
 * @param {any} deviceId  прибор панели услуги (null — без прибора)
 * @param {string|null} [profile]  его lab_devices.profile
 * @returns {string|null}
 */
export function drawKey(deviceId, profile = null) {
    if (deviceId == null || deviceId === '') return null;
    const p = profile == null ? '' : String(profile).trim();
    return p ? 'm:' + p : String(deviceId);
}

/**
 * LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25) — строка пришла с другой карты: визит строки перешёл
 * к этой карте при объединении карт (мигр. 311, lab_card_moved_at — у строк, которые были у визита в тот
 * момент). Ключ перехода «прежняя карта@момент»; '' — строка этой карты (и заведённая после объединения).
 * @param {{lab_card_moved_at?:string|null, lab_card_moved_from?:number|null}} line
 * @returns {string}
 */
export function cardMoveKey(line) {
    const at = line ? filled(line.lab_card_moved_at) : null;
    return at ? String(line.lab_card_moved_from == null ? '' : line.lab_card_moved_from) + '@' + at : '';
}

/**
 * LAB_MERGE_TRAY_V1 — когорта заборов строки: взятая на пробирку прежней карты ДО объединения
 * (lab_card_moved_drawn = 1) — её переход (cardMoveKey); прочие — '' (строки этой карты и невзятые
 * строки, пришедшие с другой: они — как новые назначения этой карты, мигр. 309 дала им «отпущена»
 * моментом объединения). Заборы считаются только внутри когорты (laterDraws): у двух карт — две
 * истории заборов, и пробирка одной карты другой не событие.
 */
export function mergeCohortOf(line) {
    return line && Number(line.lab_card_moved_drawn) === 1 ? cardMoveKey(line) : '';
}

/**
 * Поздние заборы строк ОДНОГО дня пациента.
 * LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25) — объединение карт: cohort — когорта заборов строки
 * (mergeCohortOf: взятые на пробирку прежней карты до объединения — свой переход, прочие — ''): заборы
 * другой когорты строке не события, и группа — со своей когортой (утренний ОАК оставленной карты остаётся
 * номером дня, хотя дубль сдал кровь раньше). moved — строка пришла с другой карты (cardMoveKey): номер
 * группы — строка без него, если такая есть, — номер, напечатанный после объединения, не совпадает с
 * номером прежней карты на её пробирках. Без них — как прежде.
 * @param {Array<{id:number|string, deviceId:any, model?:string|null, createdAt:any, readyAt?:any, swappedAt?:any, drawnAt:any, urine?:boolean, phantom?:boolean, cohort?:string, moved?:boolean}>} lines
 *        строки дня пациента: прибор панели услуги (null — без прибора) и его модель (model —
 *        lab_devices.profile, drawKey), когда создана, когда отпущена в лабораторию (readyAt),
 *        когда заменили услугу (swappedAt, мигр. 309), когда взята (drawnAt выше), моча ли;
 *        phantom — строка не в работе (отменена), которой нужна лишь её группа (приём по
 *        напечатанному номеру): её забор — не событие, номером группы она не бывает
 * @returns {Map<number, {idx:number, group:string, anchorId:number}>}  у каждой строки с прибором;
 *          idx 0 — номер дня; group — модель прибора (drawKey) + idx + моча/не моча; anchorId —
 *          меньший номер строки группы (кроме phantom; у группы только из phantom — её номер)
 */
export function laterDraws(lines) {
    const list = (lines || []).filter((l) => l && l.id != null && drawKey(l.deviceId, l.model) != null)
        .map((l) => {
            let drawn = momentOf(l.drawnAt);
            // Ревью R7 (F2) — забор раньше замены услуги — прежнего анализа (drawnAt его уже не
            // даёт; здесь — для вызова, который передал свой момент).
            const swapped = momentOf(l.swappedAt);
            if (drawn != null && swapped != null && drawn < swapped) drawn = null;
            const ordered = momentOf(orderedAt(l.createdAt, l.readyAt, l.swappedAt));
            // Счёт — до раньшего из «назначена» и «взята сама»: взятая первой пробиркой — номер дня.
            const cut = ordered == null ? drawn : drawn == null ? ordered : Math.min(ordered, drawn);
            return { id: Number(l.id), dev: drawKey(l.deviceId, l.model), cut, drawn, urine: !!l.urine, phantom: !!l.phantom,
                cohort: l.cohort == null ? '' : String(l.cohort), moved: !!l.moved };   // LAB_MERGE_TRAY_V1
        });
    const out = new Map();
    for (const l of list) {
        const seen = new Set();
        if (l.cut != null) {
            for (const o of list) {
                if (o === l || o.phantom || o.dev !== l.dev || o.drawn == null || o.cohort !== l.cohort) continue;   // LAB_MERGE_TRAY_V1 — своя когорта
                if (o.drawn < l.cut) seen.add(o.drawn);
            }
        }
        const idx = seen.size;
        out.set(l.id, { idx, group: 'd' + l.dev + '|' + idx + '|' + (l.urine ? 'u' : 'o') + (l.cohort ? '|c' + l.cohort : ''), anchorId: l.id });
    }
    const phantoms = new Set(list.filter((l) => l.phantom).map((l) => l.id));
    const movedIds = new Set(list.filter((l) => l.moved).map((l) => l.id));   // LAB_MERGE_TRAY_V1
    const anchor = new Map();   // группа → меньший номер строки (phantom — не номер группы; LAB_MERGE_TRAY_V1 — сначала строки без перехода)
    const better = (id, cur) => cur == null || (movedIds.has(cur) && !movedIds.has(id)) || (movedIds.has(cur) === movedIds.has(id) && id < cur);
    for (const [id, e] of out) {
        if (phantoms.has(id)) continue;
        if (better(id, anchor.get(e.group))) anchor.set(e.group, id);
    }
    for (const e of out.values()) if (anchor.has(e.group)) e.anchorId = anchor.get(e.group);
    return out;
}
