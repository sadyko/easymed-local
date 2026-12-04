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
export const WEEK_KEYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const WEEK_LABELS = Object.freeze({ mon: 'Пн', tue: 'Вт', wed: 'Ср', thu: 'Чт', fri: 'Пт', sat: 'Сб', sun: 'Вс' });
export const EXCEPTION_KINDS = Object.freeze(['vacation', 'sick', 'day_off', 'hours']);
export const EXCEPTION_LABELS = Object.freeze({ vacation: 'Отпуск', sick: 'Больничный', day_off: 'Выходной', hours: 'Другие часы' });
export const MAX_EXCEPTION_DAYS = 366;
const DAY_MIN = 24 * 60;

const HHMM = /^(\d{1,2}):(\d{2})$/;
/** '09:30' → 570. Мусор → null (0 — это полночь, настоящее значение). То же правило, что parseHhmm движка. */
export function minutesOf(v) {
  const m = HHMM.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  const h = Number(m[1]); const mi = Number(m[2]);
  return h > 23 || mi > 59 ? null : h * 60 + mi;
}
// Включён ли день: enabled сильнее on (как dayIsOn в slot-engine.js); без флага, но с часами — включён.
const isOn = (e) => !!e && typeof e === 'object' && ('enabled' in e ? !!e.enabled : 'on' in e ? !!e.on : ('from' in e || 'to' in e));
const str = (v, dflt) => (typeof v === 'string' && v ? v : dflt);

/** Любая из форм дня → каноническая. Пусто/мусор → выходной. */
export function normalizeDay(e) {
  const src = e && typeof e === 'object' ? e : {};
  return {
    enabled: isOn(src),
    from: str(src.from, '09:00'),
    to: str(src.to, '18:00'),
    lunchEnabled: !!src.lunchEnabled,
    lunchFrom: str(src.lunchFrom, '13:00'),
    lunchTo: str(src.lunchTo, '14:00'),
    overnight: !!src.overnight,
  };
}

/** Колонка working_hours (строка JSON или объект) → объект; пусто → {}; мусор и массив → null. */
export function parseWeek(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return Array.isArray(raw) ? null : raw;
  try { const p = JSON.parse(String(raw)); return p && typeof p === 'object' && !Array.isArray(p) ? p : null; } catch { return null; }
}

/** Неделя → все семь ключей в канонической форме (мусор читается как «все дни выходные»). */
export function normalizeWeek(raw) {
  const w = parseWeek(raw) || {};
  const out = {};
  for (const k of WEEK_KEYS) out[k] = normalizeDay(w[k]);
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

/** Текст ошибки или null. Сообщения — для заведующей, называют поле. */
export function dayEntryProblem(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return 'День графика указан неверно.';
  const d = normalizeDay(e);
  if (!d.enabled) return null;
  const f = minutesOf(d.from); const t = minutesOf(d.to);
  if (f == null || t == null) return 'Укажите время в виде ЧЧ:ММ, например 09:00.';
  if (!d.overnight && t <= f) return 'Конец смены раньше начала — отметьте «Ночная смена», если смена кончается на следующий день.';
  // Спецификация §1: ночная смена не длиннее суток. «09:00 → 18:00 следующего дня» — 33 часа:
  // это не смена, а забытая отметка «Ночная смена».
  if (d.overnight && t > f) return 'Ночная смена длиннее суток: конец на следующий день должен быть не позже начала. Снимите «Ночная смена», если смена кончается в тот же день.';
  if (d.lunchEnabled) {
    const lf = minutesOf(d.lunchFrom); const lt = minutesOf(d.lunchTo);
    if (lf == null || lt == null || lt <= lf) return 'Обед: конец раньше начала или время указано неверно (обед не переходит через полночь).';
    // Ночью смена — два куска: вечер [from, 24:00) и утро следующего дня [00:00, to)
    // (у «Суток» утро кончается в начале смены). Обед целиком в одном из них.
    const inside = d.overnight
      ? (lf >= f && lt <= DAY_MIN) || lt <= t
      : lf >= f && lt <= t;
    if (!inside) return 'Обед должен быть внутри смены.';
  }
  return null;
}

/** Неделя целиком: первая ошибка с названием дня («Пт: …») или null. */
export function weekProblem(raw) {
  const w = parseWeek(raw);
  if (w == null) return 'Часы работы указаны неверно.';
  for (const [k, v] of Object.entries(w)) {
    if (!WEEK_KEYS.includes(k)) return `Неизвестный день недели «${k}».`;
    const p = dayEntryProblem(v);
    if (p) return `${WEEK_LABELS[k]}: ${p}`;
  }
  return null;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const utcOf = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10));
/** Дней от a до b ('YYYY-MM-DD'), без часового пояса. */
export function daysBetweenYmd(a, b) {
  return Math.round((utcOf(b) - utcOf(a)) / 86400000);
}

/** Исключение { kind, date_from, date_to, hours? }: текст ошибки или null. */
export function exceptionProblem(x) {
  if (!x || typeof x !== 'object') return 'Исключение указано неверно.';
  if (!EXCEPTION_KINDS.includes(x.kind)) return 'Вид исключения: отпуск, больничный, выходной или другие часы.';
  if (!YMD.test(String(x.date_from || '')) || !YMD.test(String(x.date_to || ''))) return 'Укажите даты «с» и «по».';
  if (Number.isNaN(utcOf(x.date_from)) || Number.isNaN(utcOf(x.date_to))) return 'Укажите даты «с» и «по».';
  if (x.date_to < x.date_from) return 'Дата «по» раньше даты «с».';
  if (daysBetweenYmd(x.date_from, x.date_to) + 1 > MAX_EXCEPTION_DAYS) return `Исключение не длиннее ${MAX_EXCEPTION_DAYS} дней.`;
  if (x.kind === 'hours') {
    // Часы приезжают объектом (экран) или строкой JSON (колонка staff_hours_exceptions.hours).
    const hours = typeof x.hours === 'string' ? parseWeek(x.hours) : x.hours;
    if (!hours || typeof hours !== 'object' || !Object.keys(hours).length) return 'Для «Другие часы» укажите часы.';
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
