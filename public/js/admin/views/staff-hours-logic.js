// STAFF_HOURS_V1 (шаг 11) — ЧИСТАЯ ЛОГИКА ЭКРАНА «РАБОЧИЕ ЧАСЫ» (views/staff-hours.js).
//
// Ни DOM, ни запросов: фильтры («Отдел», «Должность», поиск), группы по отделам, неделя по
// дате, модель клетки таблицы, часы в неделю, заголовок недели и окна «записи вне новых часов».
// Как читать день графика, решает ОДНО место — shared/staff-hours-format.js (normalizeDay,
// dayLabel, weekMinutes): экран показывает то, по чему записывает календарь, и своих правил
// разбора часов здесь нет.
//
// ЯЗЫК. Слова — ключи словаря (i18n-strings.js); фразы с числами и временем — шаблоны с
// дырками ('{n} ч', 'обед {from}–{to}'). Функции принимают переводчик экрана t (i18n.js tr) и
// по умолчанию отвечают по-русски: так их проверяет тест без DOM, а экран передаёт tr.
// Спецификация: docs/specs/2026-11-30-staff-hours-design.md §5.
import { normalizeDay, normalizeWeek, dayLabel, weekMinutes, shiftMinutes, WEEK_KEYS } from '../../shared/staff-hours-format.js';
import { monthWord, normalizeLang, dateWords } from '../../shared/date-words.js';
import { pluralRu } from './lab-grouping.js';

/** Фильтр «Должность»: виды сотрудников (rpc/staff-hours.js kindOf) в порядке списка. */
export const KIND_KEYS = Object.freeze(['doctor', 'nurse', 'lab', 'registrar', 'cashier', 'other']);
export const KIND_LABELS = Object.freeze({
  doctor: 'Врачи', nurse: 'Медсёстры', lab: 'Лаборатория', registrar: 'Регистратура', cashier: 'Касса', other: 'Прочие',
});
/** Подпись вида у одного человека (метка рядом с именем). */
export const KIND_ONE = Object.freeze({
  doctor: 'Врач', nurse: 'Медсестра', lab: 'Лаборант', registrar: 'Регистратор', cashier: 'Кассир', other: 'Сотрудник',
});
export const NO_DEPARTMENT = 'Без отдела';

const same = (s) => s;
const fill = (s, params) => {
  let out = String(s);
  for (const [k, v] of Object.entries(params || {})) out = out.split('{' + k + '}').join(String(v));
  return out;
};

/**
 * Отбор людей: department_id — номер отдела (число или строка из <select>), 'none' — без
 * отдела, пусто — все; kind — вид; q — часть имени без учёта регистра.
 */
export function filterPeople(people, { department_id = '', kind = '', q = '' } = {}) {
  const dep = department_id == null ? '' : String(department_id);
  const needle = String(q || '').trim().toLowerCase();
  return (people || []).filter((p) => {
    if (dep === 'none' && p.department_id != null) return false;
    if (dep && dep !== 'none' && String(p.department_id) !== dep) return false;
    if (kind && p.kind !== kind) return false;
    if (needle && !String(p.name || '').toLowerCase().includes(needle)) return false;
    return true;
  });
}

const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ru') || Number(a.id) - Number(b.id);

/**
 * Группы по отделам: [{ id, title, people }]. Отделы — по имени; внутри руководитель первым,
 * дальше по имени; люди без отдела — последней группой «Без отдела».
 */
export function groupByDepartment(people) {
  const map = new Map();
  for (const p of people || []) {
    const key = p.department_id == null ? null : Number(p.department_id);
    if (!map.has(key)) map.set(key, { id: key, title: key == null ? NO_DEPARTMENT : (p.department || NO_DEPARTMENT), people: [] });
    map.get(key).people.push(p);
  }
  const groups = [...map.values()];
  for (const g of groups) g.people.sort((a, b) => (Number(!!b.is_head) - Number(!!a.is_head)) || byName(a, b));
  return groups.sort((a, b) => (a.id == null) - (b.id == null) || String(a.title).localeCompare(String(b.title), 'ru') || Number(a.id) - Number(b.id));
}

// ─── ДАТЫ ───────────────────────────────────────────────────────────────────
// 'YYYY-MM-DD' — местная дата клиники. Арифметика — в UTC, чтобы переход на летнее время и
// часовой пояс не сдвигали день.
const utc = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10));
const ymdOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const pad2 = (n) => String(n).padStart(2, '0');

export function addDays(ymd, n) {
  return ymdOf(utc(ymd) + n * 86400000);
}

/** Сегодня по часам этого компьютера (часы клиники). */
export function todayYmd(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** Семь дат недели (Пн…Вс), в которую входит ymd. */
export function weekDates(ymd) {
  const dow = (new Date(utc(ymd)).getUTCDay() + 6) % 7;   // 0 — понедельник
  const mon = addDays(ymd, -dow);
  return WEEK_KEYS.map((_, i) => addDays(mon, i));
}

/** «30 ноября» / «30-noyabr» / «30 November» — порядок слов тот же, что у дат программы (date-words.js). */
export function dayMonth(ymd, lang = 'ru') {
  const l = normalizeLang(lang);
  const d = Number(ymd.slice(8, 10));
  const m = monthWord(Number(ymd.slice(5, 7)) - 1, { lang: l });
  return l === 'uz' ? `${d}-${m}` : `${d} ${m}`;
}

/**
 * Заголовок недели: «30 ноября – 6 декабря». Ревью 3 — с today ('YYYY-MM-DD'): неделя через
 * Новый год — год у обеих дат («28 декабря 2026 г. – 3 января 2027 г.»), неделя не этого года —
 * год в конце («1 марта – 7 марта 2027 г.»).
 */
export function weekTitle(dates, lang = 'ru', today = null) {
  const a = dates[0]; const b = dates[dates.length - 1];
  const l = normalizeLang(lang);
  if (a.slice(0, 4) !== b.slice(0, 4)) return `${dateWords(a, { lang: l })} – ${dateWords(b, { lang: l })}`;
  if (today && a.slice(0, 4) !== String(today).slice(0, 4)) return `${dayMonth(a, lang)} – ${dateWords(b, { lang: l })}`;
  return `${dayMonth(a, lang)} – ${dayMonth(b, lang)}`;
}

/** Ревью 3 — дата словами: этого года (по today) — «7 декабря», другого — «2 января 2027 г.». */
export function dayText(ymd, lang = 'ru', today = null) {
  if (today && String(ymd).slice(0, 4) !== String(today).slice(0, 4)) return dateWords(ymd, { lang: normalizeLang(lang) });
  return dayMonth(ymd, lang);
}

/** Даты исключения словами: один день, отрезок; через год — с годом. */
export function exceptionDatesText(x, lang = 'ru') {
  const a = String(x.date_from).slice(0, 10); const b = String(x.date_to).slice(0, 10);
  if (a === b) return dayMonth(a, lang);
  if (a.slice(0, 4) !== b.slice(0, 4)) return `${dateWords(a, { lang: normalizeLang(lang) })} – ${dateWords(b, { lang: normalizeLang(lang) })}`;
  return `${dayMonth(a, lang)} – ${dayMonth(b, lang)}`;
}

// ─── ИСКЛЮЧЕНИЯ ─────────────────────────────────────────────────────────────

const active = (x) => x && !x.cancelled_at;
const byStart = (a, b) => String(a.date_from).localeCompare(String(b.date_from)) || Number(a.id) - Number(b.id);

/** Действующее исключение человека на дату (первое по дате начала) или null. */
export function exceptionOn(exceptions, userId, ymd) {
  const hit = (exceptions || []).filter((x) => active(x) && Number(x.user_id) === Number(userId)
    && String(x.date_from) <= ymd && String(x.date_to) >= ymd).sort(byStart);
  return hit[0] || null;
}

/** Исключения человека, которые ещё не кончились (date_to ≥ сегодня), по дате начала. */
export function upcomingExceptions(exceptions, userId, today) {
  return (exceptions || []).filter((x) => active(x) && Number(x.user_id) === Number(userId) && String(x.date_to) >= today).sort(byStart);
}

// ─── КЛЕТКА ТАБЛИЦЫ ─────────────────────────────────────────────────────────

/** Подпись под часами: «ночь» (не у «Суток»), «обед 13:00–14:00». */
function subOf(d, t) {
  const parts = [];
  if (d.enabled && d.overnight && d.from !== d.to) parts.push(t('ночь'));
  if (d.enabled && d.lunchEnabled) parts.push(fill(t('обед {from}–{to}'), { from: d.lunchFrom, to: d.lunchTo }));
  return parts.join(' · ');
}

/**
 * Что показать в клетке «человек × день».
 * ymd — дата (режим «По датам») или null (обычный график). exceptions — из staff_hours_list.
 * @returns {{text:string, sub:string, chip:string|null, off:boolean, unset:boolean, night:boolean}}
 *   chip — вид исключения на эту дату; off — человек в этот день не работает;
 *   unset — график не задан (движок записывает 09:00–18:00 по умолчанию).
 */
export function cellModel(person, dayKey, ymd, exceptions, t = same) {
  const x = ymd ? exceptionOn(exceptions, person.id, ymd) : null;
  if (x && x.kind !== 'hours') return { text: '', sub: '', chip: x.kind, off: true, unset: false, night: false };
  const d = normalizeDay(x ? { ...(x.hours || {}), enabled: true } : (person.week || {})[dayKey]);
  const unset = !x && person.hours_set === false;
  const sub = unset ? t('не задано') : subOf(d, t);
  return {
    text: t(dayLabel(d)), sub, chip: x ? x.kind : null,
    off: !d.enabled, unset, night: d.enabled && d.overnight && d.from !== d.to,
  };
}

/** Часы в неделю: 2280 минут → «38 ч», 2310 → «38,5 ч» (английский — «38.5 h»). */
export function hoursText(min, t = same, lang = 'ru') {
  const tenths = Math.round((Number(min) || 0) / 6);
  const whole = tenths % 10 === 0;
  const n = whole ? String(tenths / 10) : (tenths / 10).toFixed(1).replace('.', lang === 'en' ? '.' : ',');
  return fill(t('{n} ч'), { n });
}

/** Часы в неделю у человека (обеды вычтены). */
export function personWeekMinutes(person) {
  return weekMinutes(person.week || {});
}

/**
 * Ревью 3 — часы конкретной недели (режим «По датам»): на каждую дату — исключение
 * (отпуск, больничный, выходной — 0; «Другие часы» — их часы) или день обычного графика.
 * Правило дня — то же, что у weekMinutes (shiftMinutes, normalizeWeek).
 */
export function personDatesMinutes(person, dates, exceptions) {
  const week = normalizeWeek(person.week || {});
  return (dates || []).reduce((sum, ymd) => {
    const x = exceptionOn(exceptions, person.id, ymd);
    if (x) return sum + (x.kind === 'hours' ? shiftMinutes({ ...(x.hours || {}), enabled: true }) : 0);
    const key = WEEK_KEYS[(new Date(utc(ymd)).getUTCDay() + 6) % 7];
    return sum + shiftMinutes(week[key]);
  }, 0);
}

/**
 * Заголовок окна «записи вне новых часов»: «1 запись», «3 записи», «5 записей». Русские
 * формы — по русскому правилу; на других языках — «одна» или «много».
 */
export function impactTitle(n, t = same, lang = 'ru') {
  const one = '{n} запись вне новых часов';
  const few = '{n} записи вне новых часов';
  const many = '{n} записей вне новых часов';
  const key = lang === 'ru' ? pluralRu(n, one, few, many) : (n === 1 ? one : many);
  return fill(t(key), { n });
}

/** Один день графика на выбранные дни недели: { mon: {...}, fri: {...} } — каждый своей копией. */
export function daysOf(entry, keys) {
  const out = {};
  for (const k of keys) out[k] = { ...entry };
  return out;
}
