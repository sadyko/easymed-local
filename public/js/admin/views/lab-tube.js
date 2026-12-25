// LAB_TUBE_LABEL_V1 (решение владельца 2026-11-02) — ЭТИКЕТКА НА ПРОБИРКУ.
//
// Было: «Штрих-код» карточки очереди печатал ОДНУ этикетку на визит — с номером
// rows[0], а строки очереди идут по id desc, то есть с номером САМОЙ НОВОЙ
// строки, и номер менялся, как только выставляли ещё один анализ. На снимке
// владельца № 00000032 — «Анализ мочи» второго счёта; кровь с этим номером BC-780
// не разложил («неоднозначно»: две открытые «Анализ крови»).
//
// Стало: строки визита делятся на пробирки, этикетка — на каждую.
//   • Ключ пробирки — день строки, прибор и материал:
//       день     — как у приёма (ingest.js orderAge): позднейшее из «создана»,
//                  «записана», «день визита», не позже сегодня, местный;
//       прибор   — тот, что кормит услугу: панель услуги (lab_panels.device_id),
//                  как у приёма (ingest.js orderSide); только у услуги с флагом
//                  «лабораторная» — заказ без него приём не заполняет;
//       материал — specimenKey (shared/specimen-key.js) — тот же ключ, которым
//                  приём делит пробирку между заказами визита (D3).
//     Без прибора — по материалу; без материала — своя этикетка у строки.
//   • Номер этикетки — САМАЯ СТАРАЯ строка пробирки: строки, добавленные позже,
//     номер не меняют. Прибор этот заказ кормит сам, поэтому приём кладёт пробу
//     в него, а остальные строки пробирки заполняет D3 — та же группа.
//   • В пробирку идут только открытые оплаченные строки (queued … resulted):
//     голый номер выданного заказа приём отказывает (bareIdRefusal), неоплаченного —
//     ворота (gateRefusal). Возвращённые без результата (skipIds) — тоже нет.
//   • Ревью U11, M1 — «уже взята» тоже часть ключа: строка, которая ещё ждёт
//     забора (queued), не делит пробирку со строками, чья проба уже взята
//     (collected, in_progress, resulted). Иначе отдельный забор того же дня
//     (утром «Биохимия» взята и посчитана, вечером врач назначил «Электролиты» на
//     тот же BS-200) получал номер утренней строки, и вечерний калий перезаписывал
//     утренний черновик. Анализ, добавленный ДО забора, — в той же пробирке, номер
//     прежний. Добавленный ПОСЛЕ — своя этикетка; а прогнать снова ту же пробирку
//     с прежней этикеткой можно: приём заполнит новую строку как соседа (D3).
//   • Ревью U11, L6 — recent: примет ли приём голый номер этикетки (срок
//     BARE_ID_MAX_AGE_DAYS — общий с приёмом). Старую пробирку карточка не печатает.
// Модуль чистый: без DOM и сети — его тестирует node --test, его же берёт тест
// приёма (server/lis/tube-label.test.js).
import { specimenKey } from '../../shared/specimen-key.js';
import { labBarcodeValue } from './lab-doc.js?v=labshared1';   // тот же адрес, что у laboratory.js — один экземпляр модуля
import { dateNumeric } from '../../shared/date-words.js';
import { BARE_ID_MAX_AGE_DAYS } from '../../shared/lab-label-age.js';   // LAB_TUBE_LABEL_V1 (ревью U11, L6) — срок голого номера, общий с приёмом
import { dayLabelValue } from '../../shared/lab-day-label.js';   // LAB_ONE_BARCODE_V1 — номер этикетки дня визита
import { laterDraws } from '../../shared/lab-draw.js';   // LAB_LATER_DRAW_V1 — поздний забор: одно правило с приёмом и списком дня
import { cardMoveKey, mergeCohortOf } from '../../shared/lab-draw.js';   // LAB_MERGE_TRAY_V1 — строки, пришедшие с другой карты
import { tubeColorKey } from '../../shared/tube-color-key.js';   // LAB_LABEL_COPIES_V1 — копии номера дня — по цветам пробирок

export { BARE_ID_MAX_AGE_DAYS };
export const TUBE_STATUSES = Object.freeze(['queued', 'collected', 'in_progress', 'resulted']);
// LAB_LATER_DRAW_V1 — моменты забора дня берутся и у выданных строк: утренний ОАК выдан, а
// пробирка его прибора за день уже взята — днём назначенный анализ того же прибора — поздний забор.
export const DRAW_STATUSES = Object.freeze([...TUBE_STATUSES, 'completed']);

const isOn = (v) => v === true || Number(v) === 1;
const pad2 = (n) => String(n).padStart(2, '0');

/** Местный календарный день 'YYYY-MM-DD' (Date | ISO | 'YYYY-MM-DD'); '' — не разобрать. */
export function localDay(value) {
    if (value == null || value === '') return '';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const d = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/**
 * День строки для пробирки — как у приёма (ingest.js orderAge): позднейшее из
 * «создана», «записана», «день визита», не позже сегодня. '' — не известен.
 */
export function tubeDay(r, { visitDate = null, today = localDay(new Date()) } = {}) {
    const days = [r && r.created_at, r && r.scheduled_at, visitDate].map(localDay).filter((d) => d && d <= today);
    return days.length ? days.sort().pop() : '';
}

/** 'YYYY-MM-DD' на n дней раньше по местному календарю; '' — не разобрать. */
function daysBefore(ymd, n) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    return m ? localDay(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - n)) : '';
}

/**
 * LAB_TUBE_LABEL_V1 (ревью U11, L6) — примет ли приём голый номер этикетки
 * пробирки этого дня: как orderAge (ingest.js) — день известен и не раньше, чем
 * BARE_ID_MAX_AGE_DAYS дней назад (сам день-граница — ещё да). Старше — приём
 * отказывает («старше 7 дней»), и карточка такую этикетку не печатает.
 */
export function tubeRecent(day, today = localDay(new Date())) {
    const cutoff = daysBefore(today, BARE_ID_MAX_AGE_DAYS);
    return !!day && !!cutoff && day >= cutoff;
}

// Короткое название анализа для этикетки (в справочнике короткого имени нет):
// сокращение в самом имени («Антимюллеров гормон АМГ (ИФА)» → «АМГ»), иначе
// первое в скобках («Общий анализ крови (ОАК, …)» → «ОАК»), иначе имя до скобок,
// если помещается, иначе имя, обрезанное до 18 знаков. Сокращение — до 10 знаков,
// не меньше двух заглавных (или из 2–3 знаков с заглавной: «Hb»; одна буква —
// «Витамин D» — не сокращение).
//
// Ревью U11, L3 — сокращение должно называть САМ анализ:
//   • метод — не анализ: «… методом ИХЛА», «… (ИФА)», «(ПЦР)» пропускаются;
//   • обычное короткое слово с заглавной («На скрытую кровь…», «По …») — не сокращение;
//   • первое слово, за которым идёт уточнение («Т4 свободный …», «ПСА общий …»), —
//     не весь анализ: берётся имя до скобок;
//   • в скобках у панели («Коагулограмма (ПТИ, МНО, …)», «Липидограмма (…)») — её
//     состав, а не сокращение; и сокращение из скобок начинается с той же буквы,
//     что имя («Общий анализ крови (ОАК…)»), латинское — как есть («Hb», «ABO»).
const SHORT_MAX = 18;
const ABBR = /^[\p{Lu}\d][\p{L}\d%#.+\-]{0,9}$/u;
const capsOf = (w) => (w.match(/\p{Lu}/gu) || []).length;
const isAbbr = (w) => ABBR.test(w) && (capsOf(w) >= 2 || (w.length >= 2 && w.length <= 3 && capsOf(w) >= 1));
// i18n-exempt: не текст экрана — сокращения методов в НАЗВАНИЯХ услуг справочника, с ними сравнивается имя
const METHODS = new Set(['ИФА', 'ИХЛА', 'ХЛА', 'ЭХЛА', 'ИХЛ', 'ИХА', 'РИА', 'РИФ', 'ПЦР', 'ПЦР-РВ', 'ELISA', 'CLIA', 'ECLIA', 'CMIA', 'PCR', 'RT-PCR']);
const isMethod = (w) => METHODS.has(String(w).toUpperCase());
const isWord = (w) => /^\p{Lu}[а-яё]{1,2}$/u.test(w);
const isLatin = (w) => /^[A-Za-z\d%#.+\-]+$/.test(w);
const PANEL = /грамм|профил|панел|комплекс|скрининг/i;
const testAbbr = (w) => isAbbr(w) && !isMethod(w) && !isWord(w);
export function shortTestName(name) {
    const s = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
    if (s.length <= SHORT_MAX) return s;
    const head = s.split('(')[0].trim();
    const words = s.replace(/\([^()]*\)/g, ' ').split(' ').filter(Boolean);
    const outside = words.find((w, i) => testAbbr(w) && !(i === 0 && words.length > 1));
    if (outside) return outside;
    if (!PANEL.test(head)) {
        for (const m of s.matchAll(/\(([^()]*)\)/g)) {
            const abbr = m[1].split(/[,;]/)[0].trim();
            if (testAbbr(abbr) && (isLatin(abbr) || abbr[0].toLowerCase() === s[0].toLowerCase())) return abbr;
        }
    }
    const base = head || s;
    return base.length <= SHORT_MAX ? base : base.slice(0, SHORT_MAX - 1).trimEnd() + '…';
}

/**
 * service_id → прибор панели услуги (lab_panels.device_id; null — панель без
 * прибора). Как у приёма (orderSide): активная панель, первая по номеру.
 */
export function tubeDeviceMap(panels) {
    const out = {};
    const list = (panels || []).filter((p) => p && p.service_id != null && (p.active === undefined || isOn(p.active)))
        .slice().sort((a, b) => Number(a.id) - Number(b.id));
    for (const p of list) {
        if (Object.prototype.hasOwnProperty.call(out, p.service_id)) continue;
        out[p.service_id] = p.device_id == null || p.device_id === '' ? null : p.device_id;
    }
    return out;
}

/**
 * Пробирки визита.
 * @param {object[]} rows  лабораторные строки ОДНОГО визита (visit_services + services{name, specimen, is_lab});
 *        LAB_PATIENT_BARCODE_V1 — или всех визитов пациента за день (тогда opts.visitDateOf)
 * @param {{deviceByService?: object|Map, skipIds?: Set<number>, visitDate?: string|null,
 *          visitDateOf?: (row:object) => (string|null), today?: string}} [opts]
 *        visitDateOf — LAB_PATIENT_BARCODE_V1: день визита КАЖДОЙ строки (строки разных
 *        визитов); без него — visitDate на все строки, как прежде
 * @returns {Array<{key:string, labelId:number, code:string, rowIds:number[], tests:string[],
 *                  collectedAt:string|null, deviceId:any, material:string, day:string,
 *                  drawn:boolean, recent:boolean}>}
 *          по возрастанию номера этикетки; drawn — проба пробирки уже взята (ревью U11, M1),
 *          recent — приём примет голый номер её этикетки (ревью U11, L6)
 */
export function tubeGroups(rows, opts = {}) {
    // LAB_PATIENT_BARCODE_V1 — строки могут быть из разных визитов пациента: день
    // визита у каждой свой (visitDateOf). Ключ пробирки (день + стадия + прибор + материал)
    // визита не знает: ОАК одного визита и ретикулоциты другого на одном BC-780 — одна пробирка.
    const { deviceOf, skip, visitDateOf, today } = optsOf(opts);
    const open = (rows || [])
        .filter((r) => r && r.id != null && TUBE_STATUSES.includes(r.status) && !skip.has(Number(r.id)))
        .slice().sort((a, b) => Number(a.id) - Number(b.id));
    const byKey = new Map();
    for (const r of open) {
        const svc = r.services || {};
        const material = specimenKey(svc.specimen);
        const deviceId = isOn(svc.is_lab) ? deviceOf(r.service_id) : null;
        const day = tubeDay(r, { visitDate: visitDateOf(r) || null, today });   // LAB_PATIENT_BARCODE_V1 — день визита строки
        // Ревью U11, M1 — ждёт забора или уже взята: разные пробирки (см. шапку модуля).
        const drawn = r.status !== 'queued';
        const stage = drawn ? '|drawn' : '|wait';
        const key = deviceId != null ? day + stage + '|d' + deviceId + '|m' + material
            : material ? day + stage + '|m' + material
            : day + '|r' + r.id;
        let g = byKey.get(key);
        if (!g) {
            // Строки идут по возрастанию номера: группу заводит её САМАЯ СТАРАЯ строка.
            g = { key, labelId: Number(r.id), code: labBarcodeValue(r.id), rowIds: [], tests: [], collectedAt: null, deviceId, material, day,
                drawn, recent: tubeRecent(day, today) };   // ревью U11, M1 и L6
            byKey.set(key, g);
        }
        g.rowIds.push(Number(r.id));
        const t = shortTestName(svc.name);
        if (t && !g.tests.includes(t)) g.tests.push(t);
        const c = r.sample_collected_at ? String(r.sample_collected_at) : '';
        if (c && (!g.collectedAt || c < g.collectedAt)) g.collectedAt = c;
    }
    return [...byKey.values()];
}

/**
 * LAB_ONE_BARCODE_V1 (решение владельца 2026-11-07, п. 10) — ЭТИКЕТКА ДНЯ ВИЗИТА.
 * Один номер на все анализы дня визита (shared/lab-day-label.js: 90000000 + самая
 * старая открытая оплаченная строка дня) — одна и та же этикетка на каждую
 * пробирку: копий столько, сколько пробирок (tubeGroups этого дня). Приём по этому
 * номеру заполняет каждую строку дня, которую кормит прибор (ingest.js dayAnchor),
 * — порядок анализов и материал услуги больше не решают. Дней обычно один; у
 * стационарного визита — свой номер на каждый день.
 *
 * Ревью S3, M-2 — ПОВТОРНЫЙ ЗАБОР. Тот же анализ того же прибора дважды за день в
 * РАЗНЫХ пробирках (утренняя проба взята, вечерняя ждёт): по номеру дня приём не
 * знает, в который из двух открытых заказов писать, и общие анализы отказывает
 * («неоднозначно»). Пробирке повторного забора — своя этикетка строки (номер
 * заказа, lab-doc.js labBarcodeValue): приём ведёт её прежним путём точно — в этот
 * заказ, а прочие строки пробирки заполняет D3. Два одинаковых анализа в ОДНОЙ
 * пробирке (оба ждут забора) — это одна пробирка, отдельной этикетки нет (приём
 * скажет «неоднозначно», лишний заказ снимает человек). Строки без прибора приём
 * не заполняет — им номер дня, как был.
 *
 * Ревью S3, M-3 — МОЧА И ДРУГОЙ МАТЕРИАЛ НА ОДНОМ ПРИБОРЕ. LIS Proxy материал пробы
 * (OBR-15) не передаёт, и по номеру дня приём не отличит пробирку мочи от сыворотки
 * на одном BS-200: обе — «неоднозначно», и рабочий список тоже. В такой день ВСЕ
 * пробирки этого прибора (и мочи, и прочего материала, и без материала) — со своими
 * этикетками 3.21 (номер пробирки по материалу, t.code): их приём ведёт точно, по
 * материалу заказа номера. Остальным приборам — номер дня.
 *
 * LAB_PATIENT_BARCODE_V1 (решение владельца 2026-12-24) — ДЕНЬ ПАЦИЕНТА. rows — строки
 * ВСЕХ визитов пациента этого здания (ключ patientDayKey ниже), opts.visitDateOf — день
 * визита каждой строки: номер один на все визиты пациента за день (приём — ingest.js
 * patientDayLabSides), копии — по пробиркам всех его строк дня, исключения M-2 и M-3 —
 * тоже по всем его строкам дня. Без visitDateOf — как прежде, день визита visitDate.
 *
 * LAB_LATER_DRAW_V1 (решение владельца 2026-12-24, ревью R5) — ПОЗДНИЙ ЗАБОР. С opts.drawnAtOf
 * (момент забора строки: «Проба взята» или первый результат — shared/lab-draw.js drawnAt)
 * строка, назначенная ПОСЛЕ того, как пробирку её прибора за день уже взяли (dayDraws ниже),
 * уходит из пробирок номера дня: своя этикетка (own, why 'later') — номер САМОЙ СТАРОЙ строки
 * её группы (прибор + номер забора + моча/не моча), анализы и время — этой группы. Утренний
 * ОАК взят, днём назначили «Ретикулоциты» на тот же BC-780: обе пробирки с номером дня —
 * анализатор их не различает, и какая прогнана первой, та пишет в заказ другой. Тот же расчёт
 * у приёма (ingest.js patientDayDraws) и у списка дня (orders-day.js). Повторный забор (M-2) и
 * моча + другой материал (M-3) — по строкам номера дня, как прежде. Номер дня (code) — прежний:
 * самая старая открытая строка ключа, и поздняя тоже (приём разрешает любую строку ключа).
 * Без drawnAtOf — поздних заборов нет (прежнее поведение).
 *
 * LAB_LABEL_COPIES_V1 (решение владельца 2026-12-24) — копий номера дня столько, сколько
 * РАЗНЫХ цветов пробирок (services.tube_color, shared/tube-color-key.js) у строк номера дня без
 * своей этикетки; строки без цвета вместе — один цвет; есть хоть одна строка — хоть одна копия.
 * Было: копия на каждую пробирку tubeGroups, и у строки без прибора и без материала — своя
 * «пробирка»: АЛТ и АСТ печатали две одинаковые этикетки. Пробирки (ключи, номера, запасной
 * путь «номер дня не помещается») — прежние: приём их не замечает.
 * @returns {Array<{day:string, lineId:number, code:string, copies:number, tests:string[],
 *                  rowIds:number[], collectedAt:string|null, recent:boolean, tubes:object[],
 *                  own:Array<{code:string, why:'repeat'|'material'|'later', tests:string[], rowIds:number[], collectedAt:string|null, copies?:number}>}>}
 *          по возрастанию дня; code '' — номер строки не помещается в номер дня
 *          (тогда печатаются прежние этикетки пробирок этого дня: tubes, и поздние заборы — own);
 *          own — пробирки со своей этикеткой (ревью S3, M-2, M-3; LAB_LATER_DRAW_V1), copies — без них;
 *          tubes — пробирки номера дня (без поздних заборов); rowIds — все строки дня;
 *          labelTests, labelCollectedAt — анализы и забор пробирок с номером дня
 */
export function dayLabels(rows, opts = {}) {
    const rowById = new Map((rows || []).filter((r) => r && r.id != null).map((r) => [Number(r.id), r]));
    const o = optsOf(opts);
    // LAB_LATER_DRAW_V1 — строки позднего забора — не в пробирках номера дня.
    const draws = dayDraws(rows, opts);
    const late = new Set([...draws].filter(([, e]) => e.idx > 0).map(([id]) => id));
    const first = late.size ? (rows || []).filter((r) => !(r && r.id != null && late.has(Number(r.id)))) : rows;
    const byDay = new Map();
    const dayOf = (day, lineId, recent) => {
        let d = byDay.get(day);
        if (!d) {
            d = { day, lineId, code: '', copies: 0, tests: [], rowIds: [], collectedAt: null, recent, tubes: [] };
            byDay.set(day, d);
        }
        return d;
    };
    for (const t of tubeGroups(first, opts)) {
        const d = dayOf(t.day, t.labelId, t.recent);
        d.lineId = Math.min(d.lineId, t.labelId);
        d.tubes.push(t);
        for (const x of t.tests) if (!d.tests.includes(x)) d.tests.push(x);
        d.rowIds.push(...t.rowIds);
        if (t.collectedAt && (!d.collectedAt || t.collectedAt < d.collectedAt)) d.collectedAt = t.collectedAt;
    }
    // LAB_LATER_DRAW_V1 — пробирки поздних заборов: строки в работе (как у пробирок), по группам.
    const lateTubes = new Map();   // день + группа → { day, anchorId, ids }
    for (const r of rows || []) {
        const id = r && r.id != null ? Number(r.id) : null;
        if (id == null || !late.has(id) || !TUBE_STATUSES.includes(r.status) || o.skip.has(id)) continue;
        const e = draws.get(id);
        const k = e.day + '|' + e.group;
        if (!lateTubes.has(k)) lateTubes.set(k, { day: e.day, anchorId: e.anchorId, ids: [] });
        lateTubes.get(k).ids.push(id);
    }
    const out = [...byDay.values()];
    for (const d of out) {
        d.rowIds.sort((a, b) => a - b);
        d.own = [];
        const repeats = repeatTubes(d, rowById);   // ревью S3, M-2
        const split = urineSplitDevices(d);        // ревью S3, M-3
        for (const t of d.tubes) {
            const ids = repeats.get(t);
            if (ids) {
                d.own.push({ code: labBarcodeValue(hereFirst(ids, rowById)), why: 'repeat', tests: t.tests.slice(), rowIds: t.rowIds.slice(), collectedAt: t.collectedAt });   // LAB_MERGE_TRAY_V1
            } else if (t.deviceId != null && split.has(String(t.deviceId))) {
                d.own.push({ code: t.code, why: 'material', tests: t.tests.slice(), rowIds: t.rowIds.slice(), collectedAt: t.collectedAt });
            }
        }
        // На этикетке дня — анализы и время забора только тех пробирок, что её получают.
        const own = new Set(d.own.flatMap((x) => x.rowIds));
        const dayTubes = d.tubes.filter((t) => !t.rowIds.some((id) => own.has(id)));
        d.labelTests = [...new Set(dayTubes.flatMap((t) => t.tests))];
        d.labelCollectedAt = dayTubes.map((t) => t.collectedAt).filter(Boolean).sort()[0] || null;
        d.copies = copiesOf(dayTubes.flatMap((t) => t.rowIds), rowById);   // LAB_LABEL_COPIES_V1
    }
    for (const g of [...lateTubes.values()].sort((a, b) => a.anchorId - b.anchorId)) {
        const ids = g.ids.sort((a, b) => a - b);
        const d = dayOf(g.day, ids[0], tubeRecent(g.day, o.today));
        if (!out.includes(d)) { d.own = []; d.labelTests = []; d.labelCollectedAt = null; out.push(d); }
        d.lineId = Math.min(d.lineId, ids[0]);
        const tests = [];
        let collectedAt = null;
        for (const id of ids) {
            const r = rowById.get(id);
            const t = shortTestName(((r && r.services) || {}).name);
            if (t && !tests.includes(t)) tests.push(t);
            if (!d.tests.includes(t) && t) d.tests.push(t);
            const c = r && r.sample_collected_at ? String(r.sample_collected_at) : '';
            if (c && (!collectedAt || c < collectedAt)) collectedAt = c;
        }
        d.rowIds.push(...ids);
        d.rowIds.sort((a, b) => a - b);
        // Ревью R6 (D-R6-5) — копий своей этикетки позднего забора — как у номера дня: по разным цветам
        // пробирок строк группы, хоть одна (было: всегда одна, и вторая пробирка группы — без этикетки).
        d.own.push({ code: labBarcodeValue(g.anchorId), why: 'later', tests, rowIds: ids, collectedAt, copies: Math.max(1, copiesOf(ids, rowById)) });
    }
    // LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25) — объединили карты: номер дня — самая старая строка
    // ЭТОЙ карты (без следа перехода, мигр. 311), а не пришедшая с другой. Иначе карточка после объединения
    // печатала бы номер дубля, уже наклеенный на его пробирки, и приём их не различил бы; номер дубля
    // приём отправляет в «Привязать» (ingest.js mergedNumberRefusal). Строк этой карты нет — как прежде.
    for (const d of out) {
        d.lineId = hereFirst(d.rowIds, rowById);
        d.code = dayLabelValue(d.lineId);
    }
    return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.lineId - b.lineId));
}

/**
 * LAB_MERGE_TRAY_V1 — номер для набора строк: меньший номер строки без следа перехода карты (cardMoveKey),
 * нет таких — меньший из всех (как прежде).
 */
function hereFirst(ids, rowById) {
    const here = ids.filter((id) => cardMoveKey(rowById.get(Number(id))) === '');
    return Math.min(...(here.length ? here : ids));
}

/**
 * LAB_LABEL_COPIES_V1 — сколько копий номера дня: разные цвета пробирок строк (tubeColorKey),
 * пусто — один «цвет» на всех без цвета; строк нет — 0.
 */
function copiesOf(ids, rowById) {
    if (!ids.length) return 0;
    return new Set(ids.map((id) => tubeColorKey((((rowById.get(id) || {}).services) || {}).tube_color))).size;
}

/** Общие опции tubeGroups / dayDraws: прибор услуги, пропуск строк, день визита строки, сегодня. */
function optsOf(opts) {
    const devices = opts.deviceByService || {};
    const visitDate = opts.visitDate || null;
    return {
        deviceOf: (sid) => {
            const v = devices instanceof Map ? devices.get(sid) : devices[sid];
            return v == null || v === '' ? null : v;
        },
        skip: opts.skipIds instanceof Set ? opts.skipIds : new Set(),
        visitDateOf: typeof opts.visitDateOf === 'function' ? opts.visitDateOf : () => visitDate,
        today: opts.today || localDay(new Date()),
    };
}

/**
 * LAB_LATER_DRAW_V1 — поздние заборы строк пациента по дням (shared/lab-draw.js laterDraws):
 * строки дня (tubeDay — тот же день, что у пробирок) в DRAW_STATUSES, и «услуга возвращена» тоже
 * (ревью R6, ниже), прибор — панель услуги у лабораторной (как у пробирки), моча — по
 * материалу (specimenKey). Когда создана — opts.createdAtOf(row) (по умолчанию created_at; у
 * сервера в created_at — местный день, ему нужен полный момент), когда взята — opts.drawnAtOf(row).
 * Без drawnAtOf — пусто: поздних заборов нет (прежнее поведение, старые вызовы).
 * Тот же расчёт делает приём (ingest.js patientDayDraws) — этой же функцией.
 * Ревью R6 (D-R6-2) — отпущена в лабораторию — opts.readyAtOf(row) (по умолчанию lab_ready_at,
 * мигр. 308): назначена — позднее из «создана» и «отпущена» (оплатили днём — поздний забор).
 * Ревью R6 (D-R6-3) — строки «услуга возвращена» (skipIds) здесь В СЧЁТЕ: забор пробирки —
 * физический факт, и возврат строки его не отменяет (утренняя строка, возвращённая после
 * забора, иначе сдвигала группы), и номер группы — меньший номер строки и с ними (повторная
 * печать — тот же номер). В пробирки и на этикетки они по-прежнему не идут (dayLabels,
 * tubeGroups — skipIds). Отменённых строк карточка не читает — их забора нет и здесь;
 * opts.phantomIds — строки не в работе, которым нужна лишь их группа (приём по напечатанному
 * номеру отменённой строки): забор — не событие, номером группы не бывают.
 * Ревью R7 (F2) — услугу заменили — opts.swappedAtOf(row) (по умолчанию lab_swapped_at, мигр. 309).
 * Ревью R7 (F3) — модель прибора — opts.profileOf(deviceId) (lab_devices.profile; нет — сам прибор):
 * заборы и группы — по модели, как приём кормит строку с любого прибора той же модели.
 * @returns {Map<number, {idx:number, group:string, anchorId:number, day:string}>}
 */
export function dayDraws(rows, opts = {}) {
    if (typeof opts.drawnAtOf !== 'function') return new Map();
    const o = optsOf(opts);
    const createdAtOf = typeof opts.createdAtOf === 'function' ? opts.createdAtOf : (r) => r.created_at;
    const readyAtOf = typeof opts.readyAtOf === 'function' ? opts.readyAtOf : (r) => r.lab_ready_at;
    const swappedAtOf = typeof opts.swappedAtOf === 'function' ? opts.swappedAtOf : (r) => r.lab_swapped_at;
    const profileOf = typeof opts.profileOf === 'function' ? opts.profileOf : () => null;
    const phantom = opts.phantomIds instanceof Set ? opts.phantomIds : new Set();
    const byDay = new Map();
    for (const r of rows || []) {
        if (!r || r.id == null) continue;
        const ghost = phantom.has(Number(r.id)) && !DRAW_STATUSES.includes(r.status);
        if (!ghost && !DRAW_STATUSES.includes(r.status)) continue;
        const svc = r.services || {};
        const day = tubeDay(r, { visitDate: o.visitDateOf(r) || null, today: o.today });
        if (!byDay.has(day)) byDay.set(day, []);
        const deviceId = isOn(svc.is_lab) ? o.deviceOf(r.service_id) : null;
        byDay.get(day).push({
            id: Number(r.id),
            deviceId,
            model: deviceId == null ? null : profileOf(deviceId),
            createdAt: createdAtOf(r),
            readyAt: readyAtOf(r),
            swappedAt: swappedAtOf(r),
            drawnAt: opts.drawnAtOf(r),
            urine: specimenKey(svc.specimen) === 'urine',
            phantom: ghost,
            // LAB_MERGE_TRAY_V1 — объединение карт (мигр. 311): заборы — внутри когорты, номер группы — строка этой карты.
            cohort: mergeCohortOf(r),
            moved: cardMoveKey(r) !== '',
        });
    }
    const out = new Map();
    for (const [day, list] of byDay) for (const [id, e] of laterDraws(list)) out.set(id, { ...e, day });
    return out;
}

/**
 * Ревью S3, M-2 — пробирки повторного забора дня: пробирка → номера её строк, у
 * которых тот же анализ (услуга) того же прибора уже есть в ДРУГОЙ пробирке этого
 * дня с меньшим номером строки. Строки без прибора — не в счёт.
 * @returns {Map<object, number[]>}
 */
function repeatTubes(d, rowById) {
    const tubeOf = new Map();
    for (const t of d.tubes) for (const id of t.rowIds) tubeOf.set(id, t);
    const first = new Map();   // услуга → пробирка её первой строки дня
    const out = new Map();
    // LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25) — объединили карты: повтор — внутри когорты заборов
    // (mergeCohortOf, как laterDraws). ОАК, уже взятый на пробирку прежней карты, — не «первая пробирка»
    // ОАК этой карты: иначе её ОАК после объединения получал свою этикетку повтора, а номер дня —
    // пробирку дубля, уже подписанную его номером. Строки этой карты — первыми (номер дня — их, а
    // повтором становится пришедшая строка). Без объединения порядок и ключи — прежние.
    const moved = (id) => (cardMoveKey(rowById.get(id)) !== '' ? 1 : 0);
    for (const id of d.rowIds.slice().sort((a, b) => moved(a) - moved(b) || a - b)) {
        const t = tubeOf.get(id);
        const r = rowById.get(id);
        if (!t || t.deviceId == null || !r || r.service_id == null) continue;
        const k = String(r.service_id) + '|' + mergeCohortOf(r);
        if (!first.has(k)) { first.set(k, t); continue; }
        if (first.get(k) === t) continue;   // та же пробирка — одна пробирка, своей этикетки нет
        if (!out.has(t)) out.set(t, []);
        out.get(t).push(id);
    }
    return out;
}

/**
 * Ревью S3, M-3 — приборы, которые в этот день кормят и пробирку мочи, и пробирку
 * другого материала (или без материала): у таких пробирок свои этикетки.
 * @returns {Set<string>}
 */
function urineSplitDevices(d) {
    const seen = new Map();   // прибор → { urine, other }
    for (const t of d.tubes) {
        if (t.deviceId == null) continue;
        const k = String(t.deviceId);
        const m = seen.get(k) || { urine: false, other: false };
        if (t.material === 'urine') m.urine = true; else m.other = true;
        seen.set(k, m);
    }
    return new Set([...seen].filter(([, m]) => m.urine && m.other).map(([k]) => k));
}

/**
 * LAB_PATIENT_BARCODE_V1 — чей номер дня у строки: пациент визита строки и здание
 * строки (visit_services.sync_origin; пусто — это здание, буква — строка другого
 * здания: пробирки разных зданий не смешиваются). Тот же ключ у приёма (ingest.js
 * patientDayLabSides) и у списка дня (orders-day.js todayLabels).
 * Ревью P4, F2 — визит ПОЗЖЕ сегодняшнего дня (запись на следующую неделю) в номер
 * пациента не входит: ключ — 'v<визит>', как до номера на пациента. Строку такого визита
 * заводят и оплачивают заранее (счёт плательщику, счёт на ноль — сразу в очередь), её
 * день (tubeDay) — сегодня, и холестерин сегодняшней пробирки ложился в заказ следующей
 * недели. Тот же отбор у приёма (ingest.js patientDayLabSides, goneDayKey).
 * @param {object} row  строка visit_services (id, visit_id, sync_origin)
 * @param {object|Map|null} patientMap  visit_id → { visit_date, patient: { id, … } } (laboratory.js state.patientMap)
 * @param {string} [today]  сегодняшний местный день 'YYYY-MM-DD' (ревью P4, F2); по умолчанию — часы компьютера
 * @returns {string}  'p<пациент>|<буква здания или пусто>'; у визита без пациента и у визита
 *                    позже today — 'v<визит>'; у строки без визита — 'r<строка>'
 */
export function patientDayKey(row, patientMap, today = localDay(new Date())) {
    if (!row || row.visit_id == null || row.visit_id === '') return 'r' + (row ? row.id : '');
    const info = patientMap instanceof Map ? patientMap.get(row.visit_id) : patientMap ? patientMap[row.visit_id] : null;
    const pid = info && info.patient ? info.patient.id : null;
    if (pid == null || pid === '') return 'v' + row.visit_id;
    const visitDay = localDay(info.visit_date);   // ревью P4, F2
    if (visitDay && today && visitDay > today) return 'v' + row.visit_id;
    return 'p' + pid + '|' + (row.sync_origin == null ? '' : String(row.sync_origin));
}

/**
 * LAB_PATIENT_BARCODE_V1 (D2) — что печатает значок строки «Печать этикетки»: тот же
 * номер, что «Штрих-код» карточки (dayLabels этого дня):
 *   • строка в пробирке со своей этикеткой (повторный забор, моча + другой материал
 *     на одном приборе: own) — эта этикетка;
 *   • иначе — номер дня;
 *   • номер дня не помещается (code '') — карточка печатает этикетки пробирок: номер
 *     пробирки строки (tubes[].code);
 *   • строка не в пробирке (выдана, возвращена, ждёт оплаты) — '' : вызывающий
 *     печатает номер самой строки (lab-doc.js labBarcodeValue), как прежде.
 *   • LAB_LATER_DRAW_V1 — строка позднего забора — этикетка её группы (own, why 'later'),
 *     и когда номер дня не помещается: её пробирки в tubes нет.
 * @param {number|string} rowId
 * @param {ReturnType<typeof dayLabels>} days
 * @returns {string}
 */
export function lineLabelCode(rowId, days) {
    const id = Number(rowId);
    for (const d of days || []) {
        if (!d || !Array.isArray(d.rowIds) || !d.rowIds.includes(id)) continue;
        const later = (d.own || []).find((o) => o.why === 'later' && o.rowIds.includes(id));
        if (later) return later.code;
        if (d.code) {
            const own = (d.own || []).find((o) => o.rowIds.includes(id));
            return own ? own.code : d.code;
        }
        const tube = (d.tubes || []).find((t) => t.rowIds.includes(id));
        return tube ? tube.code : '';
    }
    return '';
}

/**
 * Время на этикетке — местное (часы компьютера клиники), числом, как в печатных
 * бланках: «02.11.2026, 19:06». Нет отметки забора — сейчас.
 */
export function tubeLabelStamp(value, now = new Date()) {
    return dateNumeric(value || now, { withTime: true });
}
