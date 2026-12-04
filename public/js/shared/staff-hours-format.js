// public/js/shared/staff-hours-format.js — STAFF_HOURS_V1 (2026-11-30). ОДНА ФОРМА ДНЯ ГРАФИКА
// сотрудника для браузера и сервера:
//   { enabled, from, to, lunchEnabled, lunchFrom, lunchTo, overnight }
// overnight — смена кончается на следующий день (20:00 → 08:00); from === to при overnight — «Сутки».
// Старые формы в живых базах — {on,from,to} (экран «Сотрудники») и {enabled,…} без overnight
// (карточка) — читаются normalizeDay; движок (slot-engine.js) по-прежнему понимает обе.
//
// Чистый модуль: ни DOM, ни базы. Его читают экран «Рабочие часы», карточка сотрудника,
// RPC staff_hours_* и проверка PATCH /api/users. Сообщения — по-русски, называют поле: их
// читает заведующая, а не программист. Спецификация: docs/specs/2026-11-30-staff-hours-design.md.
//
// ПЕРЕВОД (ревью шагов 1–10). Каждое сообщение проверок — ключ словаря
// public/js/admin/i18n-strings.js (STAFF_HOURS_PROBLEMS); собранное «Пт: …» — шаблон
// WEEK_PROBLEM_TEMPLATES.dayPrefix '{day}: {problem}', где день и причина — сами ключи словаря.
// dayEntryProblem и exceptionProblem отдают ключ; weekProblemOf — { template, params },
// weekProblem — ту же фразу по-русски. Сервер бросает шаблон (rpcT) — экран переводит отказ
// слоем запросов; браузер переводит свою проверку problemText(problem, tr).
export const WEEK_KEYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const WEEK_LABELS = Object.freeze({ mon: 'Пн', tue: 'Вт', wed: 'Ср', thu: 'Чт', fri: 'Пт', sat: 'Сб', sun: 'Вс' });
export const EXCEPTION_KINDS = Object.freeze(['vacation', 'sick', 'day_off', 'hours']);
export const EXCEPTION_LABELS = Object.freeze({ vacation: 'Отпуск', sick: 'Больничный', day_off: 'Выходной', hours: 'Другие часы' });
export const MAX_EXCEPTION_DAYS = 366;
const DAY_MIN = 24 * 60;

/** Все сообщения, которые отдают проверки: каждое — ключ словаря (ru / uz / en). */
export const STAFF_HOURS_PROBLEMS = Object.freeze({
  badDay: 'День графика указан неверно.',
  badTime: 'Укажите время в виде ЧЧ:ММ, например 09:00.',
  reversed: 'Конец смены раньше начала — отметьте «Ночная смена», если смена кончается на следующий день.',
  nightTooLong: 'Ночная смена длиннее суток: конец на следующий день должен быть не позже начала. Снимите «Ночная смена», если смена кончается в тот же день.',
  badLunch: 'Обед: конец раньше начала или время указано неверно (обед не переходит через полночь).',
  lunchOutside: 'Обед должен быть внутри смены.',
  badWeek: 'Часы работы указаны неверно.',
  badException: 'Исключение указано неверно.',
  badKind: 'Вид исключения: отпуск, больничный, выходной или другие часы.',
  noDates: 'Укажите даты «с» и «по».',
  noDate: 'Такой даты нет — проверьте день и месяц.',
  datesReversed: 'Дата «по» раньше даты «с».',
  tooLong: 'Исключение не длиннее 366 дней.',   // = MAX_EXCEPTION_DAYS (тест сверяет)
  noHours: 'Для «Другие часы» укажите часы.',
});
/** Собранные сообщения недели — шаблоны словаря; значения дыр day / problem — тоже ключи словаря (кроме чужого ключа дня). */
export const WEEK_PROBLEM_TEMPLATES = Object.freeze({
  unknownDay: 'Неизвестный день недели «{day}».',
  dayPrefix: '{day}: {problem}',
});
const P = STAFF_HOURS_PROBLEMS;

/**
 * Сообщение проверки → текст на языке экрана. problem — ключ (строка) или { template, params };
 * tr — переводчик экрана (public/js/admin/i18n.js tr), по умолчанию — русский как есть.
 * Значения дыр, которые сами ключи словаря (день, причина), переводятся тоже.
 */
export function problemText(problem, tr = (x) => x) {
  if (problem == null) return null;
  if (typeof problem === 'string') return tr(problem);
  let out = String(tr(problem.template));
  for (const [k, v] of Object.entries(problem.params || {})) out = out.split('{' + k + '}').join(typeof v === 'string' ? tr(v) : String(v));
  return out;
}

const HHMM = /^(\d{1,2}):(\d{2})$/;
/** '09:30' → 570. Мусор → null (0 — это полночь, настоящее значение). То же правило, что parseHhmm движка. */
export function minutesOf(v) {
  const m = HHMM.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  const h = Number(m[1]); const mi = Number(m[2]);
  return h > 23 || mi > 59 ? null : h * 60 + mi;
}
/** 570 → '09:30'. */
const hhmm = (min) => String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
// Умолчания движка (slot-engine.js DEFAULT_FROM_MIN / DEFAULT_TO_MIN): не заданное или мусорное
// время дня читается 09:00 / 18:00. Обед по умолчанию — только подсказка формы (lunchEnabled false).
const DEFAULT_FROM = 9 * 60;
const DEFAULT_TO = 18 * 60;
const DEFAULT_LUNCH_FROM = '13:00';
const DEFAULT_LUNCH_TO = '14:00';

// Включён ли день — dayIsOn движка: enabled сильнее on; ни одного флага — включён (запись дня,
// у которой указаны часы или не указано ничего, ничего другого означать не может).
const isOn = (e) => ('enabled' in e ? !!e.enabled : 'on' in e ? !!e.on : true);

/**
 * Любая из форм дня → каноническая, С ТЕМ ЖЕ СМЫСЛОМ, ЧТО У ДВИЖКА ЗАПИСИ (slot-engine.js
 * entryWindow / shiftBounds / shiftSegments) — экран обязан показать то, по чему календарь
 * записывает (ревью шагов 1–10):
 *   • не объект (null, нет дня, число) — выходной;
 *   • день без флагов ({}) — рабочий; время пустое или мусорное — 09:00 / 18:00;
 *   • «18:00–09:00» без отметки ночи — опечатка, выходной; «ночь» длиннее суток — дневная смена;
 *   • обед — только целый и не задом наперёд (иначе lunchEnabled = false: обеда, которого
 *     движок не видит, экран не рисует).
 * Время — с ведущим нулём. Проверка того, что ПРИСЛАНО на сохранение, — dayEntryProblem
 * (она строже: мусор во времени отказывает, а не читается умолчанием).
 */
export function normalizeDay(e) {
  if (!e || typeof e !== 'object') {
    return { enabled: false, from: hhmm(DEFAULT_FROM), to: hhmm(DEFAULT_TO), lunchEnabled: false,
      lunchFrom: DEFAULT_LUNCH_FROM, lunchTo: DEFAULT_LUNCH_TO, overnight: false };
  }
  const f0 = minutesOf(e.from); const t0 = minutesOf(e.to);
  const f = f0 == null ? DEFAULT_FROM : f0;
  const t = t0 == null ? DEFAULT_TO : t0;
  const night = !!e.overnight && t <= f;
  const enabled = isOn(e) && (night || t > f);
  const lf = minutesOf(e.lunchFrom); const lt = minutesOf(e.lunchTo);
  return {
    enabled, from: hhmm(f), to: hhmm(t),
    lunchEnabled: !!e.lunchEnabled && lf != null && lt != null && lt > lf,
    lunchFrom: lf == null ? DEFAULT_LUNCH_FROM : hhmm(lf),
    lunchTo: lt == null ? DEFAULT_LUNCH_TO : hhmm(lt),
    overnight: enabled && night,
  };
}

/** Колонка working_hours (строка JSON или объект) → объект; пусто → {}; мусор и массив → null. */
export function parseWeek(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return Array.isArray(raw) ? null : raw;
  try { const p = JSON.parse(String(raw)); return p && typeof p === 'object' && !Array.isArray(p) ? p : null; } catch { return null; }
}

/**
 * Задан ли график: есть хоть один ключ дня недели. Не задан ('', '{}', мусор, массив, объект без
 * дней) — движок записывает 09:00–18:00 каждый день (EMPTY_HOURS_DEFAULT_V1), и экран пишет
 * «не задано — 09:00–18:00 по умолчанию». Правило движка: ключ есть — график задан, даже если
 * сам день пуст (выходной).
 */
export function weekIsSet(raw) {
  const w = parseWeek(raw);
  return !!w && WEEK_KEYS.some((k) => k in w);
}

/**
 * Неделя → все семь ключей в канонической форме, глазами движка: график не задан — семь
 * рабочих дней 09:00–18:00 (узнать, что он не задан, — weekIsSet); задан — каждый день
 * normalizeDay, дня нет — выходной.
 */
export function normalizeWeek(raw) {
  const w = weekIsSet(raw) ? parseWeek(raw) : null;
  const out = {};
  for (const k of WEEK_KEYS) out[k] = normalizeDay(w ? w[k] : {});
  return out;
}

/** Длина смены в минутах (0 — выходной). Сутки = 1440, обед вычитается. */
export function shiftMinutes(e) {
  const d = normalizeDay(e);
  if (!d.enabled) return 0;
  const f = minutesOf(d.from); const t = minutesOf(d.to);
  if (f == null || t == null) return 0;
  const len0 = d.overnight ? (t > f ? t - f : DAY_MIN - f + t) : t - f;
  if (len0 <= 0) return 0;
  let len = len0;
  if (d.lunchEnabled) {
    const lf = minutesOf(d.lunchFrom); const lt = minutesOf(d.lunchTo);
    if (lf != null && lt != null && lt > lf) len -= lt - lf;
  }
  return Math.max(0, len);
}

// Время дня на проверку: не прислано или пусто — умолчание движка; прислано, но не ЧЧ:ММ — null.
const sentTime = (v, dflt) => (v == null || v === '' ? dflt : minutesOf(v));

/**
 * Текст ошибки или null — проверка того, что ПРИСЛАНО на сохранение (не то, как его прочтёт
 * движок: normalizeDay читает мусор умолчанием, а здесь мусор — отказ). Сообщения — для
 * заведующей, называют поле.
 */
export function dayEntryProblem(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return P.badDay;
  if (!isOn(e)) return null;
  const f = sentTime(e.from, DEFAULT_FROM); const t = sentTime(e.to, DEFAULT_TO);
  if (f == null || t == null) return P.badTime;
  const overnight = !!e.overnight;
  if (!overnight && t <= f) return P.reversed;
  // Спецификация §1: ночная смена не длиннее суток. «09:00 → 18:00 следующего дня» — 33 часа:
  // это не смена, а забытая отметка «Ночная смена».
  if (overnight && t > f) return P.nightTooLong;
  if (e.lunchEnabled) {
    // Обед отмечен — нужны оба времени (пустые больше не подменяются 13:00–14:00: движок такого
    // обеда не видит, и врача записывали бы на «обед» с экрана).
    const lf = minutesOf(e.lunchFrom); const lt = minutesOf(e.lunchTo);
    if (lf == null || lt == null || lt <= lf) return P.badLunch;
    // Ночью смена — два куска: вечер [from, 24:00) и утро следующего дня [00:00, to)
    // (у «Суток» утро кончается в начале смены). Обед целиком в одном из них.
    const inside = overnight
      ? (lf >= f && lt <= DAY_MIN) || lt <= t
      : lf >= f && lt <= t;
    if (!inside) return P.lunchOutside;
  }
  return null;
}

/**
 * Неделя целиком: первая ошибка — { template, params } (ключ словаря и значения дыр) или null.
 * «Пт: …» — шаблон '{day}: {problem}': день (WEEK_LABELS) и причина (dayEntryProblem) — ключи словаря.
 */
export function weekProblemOf(raw) {
  const w = parseWeek(raw);
  if (w == null) return { template: P.badWeek, params: {} };
  for (const [k, v] of Object.entries(w)) {
    if (!WEEK_KEYS.includes(k)) return { template: WEEK_PROBLEM_TEMPLATES.unknownDay, params: { day: k } };
    const p = dayEntryProblem(v);
    if (p) return { template: WEEK_PROBLEM_TEMPLATES.dayPrefix, params: { day: WEEK_LABELS[k], problem: p } };
  }
  return null;
}

/** Неделя целиком: первая ошибка по-русски с названием дня («Пт: …») или null. Перевод — problemText(weekProblemOf(raw), tr). */
export function weekProblem(raw) {
  return problemText(weekProblemOf(raw));
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const utcOf = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10));
/** 'YYYY-MM-DD' — настоящая дата календаря: 2026-02-30 и 2026-13-45 — нет (Date.UTC их молча переносит). */
const realYmd = (ymd) => YMD.test(ymd) && !Number.isNaN(utcOf(ymd)) && new Date(utcOf(ymd)).toISOString().slice(0, 10) === ymd;
/** Дней от a до b ('YYYY-MM-DD'), без часового пояса. */
export function daysBetweenYmd(a, b) {
  return Math.round((utcOf(b) - utcOf(a)) / 86400000);
}

/** Исключение { kind, date_from, date_to, hours? }: текст ошибки или null. */
export function exceptionProblem(x) {
  if (!x || typeof x !== 'object') return P.badException;
  if (!EXCEPTION_KINDS.includes(x.kind)) return P.badKind;
  if (!YMD.test(String(x.date_from || '')) || !YMD.test(String(x.date_to || ''))) return P.noDates;
  if (!realYmd(x.date_from) || !realYmd(x.date_to)) return P.noDate;
  if (x.date_to < x.date_from) return P.datesReversed;
  if (daysBetweenYmd(x.date_from, x.date_to) + 1 > MAX_EXCEPTION_DAYS) return P.tooLong;
  if (x.kind === 'hours') {
    // Часы приезжают объектом (экран) или строкой JSON (колонка staff_hours_exceptions.hours).
    const hours = typeof x.hours === 'string' ? parseWeek(x.hours) : x.hours;
    if (!hours || typeof hours !== 'object' || !Object.keys(hours).length) return P.noHours;
    const p = dayEntryProblem({ ...hours, enabled: true });
    if (p) return p;
  }
  return null;
}

/** Подпись клетки: «09:00–18:00», «20:00–08:00», «Сутки», «Выходной». */
export function dayLabel(e) {
  const d = normalizeDay(e);
  if (!d.enabled) return 'Выходной';
  if (d.overnight && d.from === d.to) return 'Сутки';
  return `${d.from}–${d.to}`;
}

/** Часов в неделю — в минутах (обеды вычтены, ночная смена считается целиком своему дню). */
export function weekMinutes(week) {
  const w = normalizeWeek(week);
  return WEEK_KEYS.reduce((s, k) => s + shiftMinutes(w[k]), 0);
}
