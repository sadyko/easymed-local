// STAFF_HOURS_V1 (шаг 11) — ЛОГИКА ЭКРАНА «РАБОЧИЕ ЧАСЫ» БЕЗ DOM.
//
// Фильтры (отдел, должность, поиск), группы по отделам (руководитель первым, «Без отдела» —
// в конце), неделя по дате, модель клетки (график, ночь, обед, «не задано», исключение по
// дате бьёт график), часы в неделю, заголовок недели и окно записей вне новых часов.
// Имена — выдуманные (репозиторий открытый).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KIND_LABELS, KIND_KEYS, KIND_ONE, filterPeople, groupByDepartment, weekDates, addDays, todayYmd,
  weekTitle, cellModel, hoursText, impactTitle, exceptionOn, upcomingExceptions, exceptionDatesText,
  daysOf, NO_DEPARTMENT, personWeekMinutes, personDatesMinutes, dayText,
} from '../views/staff-hours-logic.js';

const DAY = { enabled: true, from: '09:00', to: '18:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false };
const OFF = { ...DAY, enabled: false };
const P = (id, name, dep, kind, extra = {}) => ({
  id, name, department_id: dep, department: dep ? 'Отдел ' + dep : '', kind, is_head: false,
  week: { mon: DAY, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: OFF, sun: OFF }, hours_set: true, editable: true, ...extra,
});

test('KIND_LABELS: шесть видов в порядке фильтра «Должность»', () => {
  assert.deepEqual(KIND_KEYS, ['doctor', 'nurse', 'lab', 'registrar', 'cashier', 'other']);
  assert.deepEqual(KIND_LABELS, { doctor: 'Врачи', nurse: 'Медсёстры', lab: 'Лаборатория', registrar: 'Регистратура', cashier: 'Касса', other: 'Прочие' });
  assert.equal(KIND_ONE.nurse, 'Медсестра');
});

test('filterPeople: отдел, должность, поиск без регистра; «Без отдела»; пустой фильтр — все', () => {
  const ps = [P(1, 'Иванова Анна', 1, 'nurse'), P(2, 'Петров Олег', 1, 'doctor'), P(3, 'Сидорова Вера', 2, 'lab'), P(4, 'Орлов Пётр', null, 'other')];
  assert.deepEqual(filterPeople(ps, {}).map((p) => p.id), [1, 2, 3, 4]);
  assert.deepEqual(filterPeople(ps, { department_id: 1 }).map((p) => p.id), [1, 2]);
  assert.deepEqual(filterPeople(ps, { department_id: '2' }).map((p) => p.id), [3], 'значение из <select> — строка');
  assert.deepEqual(filterPeople(ps, { department_id: 'none' }).map((p) => p.id), [4]);
  assert.deepEqual(filterPeople(ps, { kind: 'lab' }).map((p) => p.id), [3]);
  assert.deepEqual(filterPeople(ps, { q: 'петр' }).map((p) => p.id), [2]);
  assert.deepEqual(filterPeople(ps, { q: '  ВЕРА ' }).map((p) => p.id), [3]);
  assert.deepEqual(filterPeople(ps, { department_id: 1, kind: 'doctor', q: 'олег' }).map((p) => p.id), [2]);
});

test('groupByDepartment: отделы по имени, руководитель первым, дальше по имени; без отдела — в конце', () => {
  const g = groupByDepartment([
    P(1, 'Борисова', 2, 'nurse'), P(2, 'Авдеев', 2, 'doctor', { is_head: true }),
    P(3, 'Власова', null, 'other'), P(4, 'Абрамова', 1, 'lab'), P(5, 'Аксенова', 2, 'nurse'),
  ]);
  assert.deepEqual(g.map((x) => x.title), ['Отдел 1', 'Отдел 2', NO_DEPARTMENT]);
  assert.equal(NO_DEPARTMENT, 'Без отдела');
  assert.deepEqual(g[1].people.map((p) => p.id), [2, 5, 1]);
  assert.deepEqual(g.map((x) => x.id), [1, 2, null]);
});

test('weekDates / addDays / todayYmd: неделя с понедельника, 7 дат, через месяц и год', () => {
  assert.deepEqual(weekDates('2026-12-03'), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual(weekDates('2026-11-30')[0], '2026-11-30', 'понедельник сам себе начало');
  assert.deepEqual(weekDates('2027-01-03')[0], '2026-12-28', 'воскресенье — конец недели, а не начало');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(todayYmd(new Date(2026, 11, 4, 23, 30)), '2026-12-04', 'местная дата, а не UTC');
});

test('weekTitle: «30 ноября – 6 декабря» на трёх языках', () => {
  const d = weekDates('2026-12-03');
  assert.equal(weekTitle(d, 'ru'), '30 ноября – 6 декабря');
  assert.equal(weekTitle(d, 'uz'), '30-noyabr – 6-dekabr');
  assert.equal(weekTitle(d, 'en'), '30 November – 6 December');
});

test('cellModel: график, «Выходной», ночь, «Сутки», обед, «не задано»', () => {
  const p = P(1, 'А', 1, 'nurse');
  assert.deepEqual(cellModel(p, 'mon', null, []), { text: '09:00–18:00', sub: '', chip: null, off: false, unset: false, night: false });
  assert.deepEqual(cellModel(p, 'sat', null, []), { text: 'Выходной', sub: '', chip: null, off: true, unset: false, night: false });
  const night = P(2, 'Н', 1, 'nurse', { week: { ...p.week, mon: { ...DAY, from: '20:00', to: '08:00', overnight: true } } });
  assert.equal(cellModel(night, 'mon', null, []).text, '20:00–08:00');
  assert.equal(cellModel(night, 'mon', null, []).sub, 'ночь');
  assert.equal(cellModel(night, 'mon', null, []).night, true);
  const day24 = P(3, 'С', 1, 'nurse', { week: { ...p.week, tue: { ...DAY, from: '08:00', to: '08:00', overnight: true } } });
  assert.equal(cellModel(day24, 'tue', null, []).text, 'Сутки');
  assert.equal(cellModel(day24, 'tue', null, []).sub, '', '«Сутки» без пометки «ночь»');
  const lunch = P(4, 'О', 1, 'doctor', { week: { ...p.week, wed: { ...DAY, lunchEnabled: true } } });
  assert.equal(cellModel(lunch, 'wed', null, []).sub, 'обед 13:00–14:00');
  const unset = P(5, 'Н', 1, 'doctor', { hours_set: false, week: Object.fromEntries(Object.keys(p.week).map((k) => [k, DAY])) });
  const u = cellModel(unset, 'sun', null, []);
  assert.equal(u.text, '09:00–18:00', 'не заданный график — 09:00–18:00 по умолчанию, а не «Выходной»');
  assert.equal(u.unset, true);
  assert.equal(u.sub, 'не задано');
  assert.equal(u.off, false);
});

test('cellModel: переводчик экрана переводит слова и шаблоны', () => {
  const dict = { 'Выходной': 'Day off', 'ночь': 'night', 'обед {from}–{to}': 'lunch {from}–{to}' };
  const t = (s) => dict[s] || s;
  const p = P(1, 'А', 1, 'nurse', { week: { mon: { ...DAY, lunchEnabled: true }, tue: { ...DAY, from: '20:00', to: '08:00', overnight: true } } });
  assert.equal(cellModel(p, 'sun', null, [], t).text, 'Day off');
  assert.equal(cellModel(p, 'mon', null, [], t).sub, 'lunch 13:00–14:00');
  assert.equal(cellModel(p, 'tue', null, [], t).sub, 'night');
});

test('cellModel по датам: исключение бьёт график; «Другие часы» показывают свои часы; отменённое не в счёт', () => {
  const p = P(1, 'А', 1, 'nurse');
  const exc = [{ id: 9, user_id: 1, kind: 'vacation', date_from: '2026-11-28', date_to: '2026-12-02' }];
  const v = cellModel(p, 'mon', '2026-11-30', exc);
  assert.equal(v.chip, 'vacation');
  assert.equal(v.off, true);
  assert.equal(v.text, '');
  assert.equal(cellModel(p, 'wed', '2026-12-03', exc).chip, null, 'после отпуска — снова график');
  assert.equal(cellModel(P(2, 'Б', 1, 'nurse'), 'mon', '2026-11-30', exc).chip, null, 'чужое исключение не в счёт');
  const oth = [{ id: 10, user_id: 1, kind: 'hours', date_from: '2026-11-30', date_to: '2026-11-30', hours: { enabled: true, from: '10:00', to: '14:00' } }];
  const o = cellModel(p, 'mon', '2026-11-30', oth);
  assert.equal(o.text, '10:00–14:00');
  assert.equal(o.chip, 'hours');
  assert.equal(o.off, false);
  const ex2 = cellModel(p, 'mon', '2026-11-30', [{ ...exc[0], cancelled_at: '2026-11-29T10:00:00Z' }]);
  assert.equal(ex2.chip, null);
});

test('exceptionOn / upcomingExceptions: первое по дате начала; ближайшие — с сегодняшнего дня', () => {
  const xs = [
    { id: 3, user_id: 1, kind: 'sick', date_from: '2026-12-10', date_to: '2026-12-12' },
    { id: 1, user_id: 1, kind: 'vacation', date_from: '2026-11-01', date_to: '2026-11-10' },
    { id: 2, user_id: 1, kind: 'day_off', date_from: '2026-12-04', date_to: '2026-12-04' },
    { id: 4, user_id: 2, kind: 'day_off', date_from: '2026-12-05', date_to: '2026-12-05' },
  ];
  assert.equal(exceptionOn(xs, 1, '2026-12-04').id, 2);
  assert.equal(exceptionOn(xs, 1, '2026-12-05'), null);
  assert.deepEqual(upcomingExceptions(xs, 1, '2026-12-04').map((x) => x.id), [2, 3]);
});

test('exceptionDatesText: один день, внутри месяца, через месяц', () => {
  assert.equal(exceptionDatesText({ date_from: '2026-12-03', date_to: '2026-12-03' }, 'ru'), '3 декабря');
  assert.equal(exceptionDatesText({ date_from: '2026-12-03', date_to: '2026-12-10' }, 'ru'), '3 декабря – 10 декабря');
  assert.equal(exceptionDatesText({ date_from: '2026-12-28', date_to: '2027-01-04' }, 'en'), '28 December 2026 – 4 January 2027');
});

test('hoursText: 2280 минут → «38 ч», 2310 → «38,5 ч»; английский — точка', () => {
  assert.equal(hoursText(2280), '38 ч');
  assert.equal(hoursText(2310), '38,5 ч');
  assert.equal(hoursText(0), '0 ч');
  const t = (s) => (s === '{n} ч' ? '{n} h' : s);
  assert.equal(hoursText(2310, t, 'en'), '38.5 h');
});

test('impactTitle: «1 запись», «3 записи», «5 записей» вне новых часов', () => {
  assert.equal(impactTitle(1), '1 запись вне новых часов');
  assert.equal(impactTitle(3), '3 записи вне новых часов');
  assert.equal(impactTitle(5), '5 записей вне новых часов');
  assert.equal(impactTitle(21), '21 запись вне новых часов');
  const en = { '{n} запись вне новых часов': '{n} booking outside the new hours', '{n} записей вне новых часов': '{n} bookings outside the new hours' };
  assert.equal(impactTitle(21, (s) => en[s] || s, 'en'), '21 bookings outside the new hours', 'английский — по своему правилу');
  assert.equal(impactTitle(1, (s) => en[s] || s, 'en'), '1 booking outside the new hours');
});

test('слова и шаблоны логики — статьи словаря ru / uz / en без кириллицы и с теми же дырками', async () => {
  const { STRINGS } = await import('../i18n-strings.js');
  const { EXCEPTION_LABELS } = await import('../../shared/staff-hours-format.js');
  const CYR = /[Ѐ-ӿ]/;
  const holes = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const keys = [...Object.values(KIND_LABELS), ...Object.values(KIND_ONE), ...Object.values(EXCEPTION_LABELS), NO_DEPARTMENT,
    'Выходной', 'Сутки', 'ночь', 'не задано', 'обед {from}–{to}', '{n} ч',
    '{n} запись вне новых часов', '{n} записи вне новых часов', '{n} записей вне новых часов'];
  const bad = [];
  for (const k of keys) {
    const e = STRINGS[k];
    if (!e || !e.ru || !e.uz || !e.en) { bad.push(k + ' — нет статьи'); continue; }
    for (const l of ['uz', 'en']) {
      if (CYR.test(e[l])) bad.push(`${k} — кириллица [${l}]`);
      if (holes(e[l]) !== holes(k)) bad.push(`${k} — дырки [${l}]`);
    }
  }
  assert.deepEqual(bad, []);
});

test('daysOf: один день на выбранные ключи недели — каждый своей копией', () => {
  const d = daysOf(DAY, ['mon', 'fri']);
  assert.deepEqual(Object.keys(d), ['mon', 'fri']);
  assert.deepEqual(d.mon, DAY);
  assert.notEqual(d.mon, d.fri);
});

// Ревью 3 — «Часов в неделю» в режиме «По датам» считает конкретную неделю: отсутствие — 0,
// «Другие часы» — свои часы, остальные дни — по графику.
test('personDatesMinutes: отпуск — 0, «Другие часы» — свои, остальные дни — по графику; отменённое не в счёт', () => {
  const p = P(12, 'Пробов Олег', 1, 'doctor');
  const dates = weekDates('2026-12-03');
  assert.equal(personDatesMinutes(p, dates, []), personWeekMinutes(p), 'без исключений — как обычный график');
  assert.equal(personDatesMinutes(p, dates, [{ id: 1, user_id: 12, kind: 'vacation', date_from: '2026-11-30', date_to: '2026-12-06' }]), 0, 'неделя отпуска');
  const x = [
    { id: 2, user_id: 12, kind: 'sick', date_from: '2026-11-30', date_to: '2026-11-30' },                  // Пн — 0
    { id: 3, user_id: 12, kind: 'hours', date_from: '2026-12-01', date_to: '2026-12-01',
      hours: { enabled: true, from: '09:00', to: '13:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false } },  // Вт — 4 ч
    { id: 4, user_id: 12, kind: 'hours', date_from: '2026-12-06', date_to: '2026-12-06',
      hours: { enabled: true, from: '20:00', to: '08:00', overnight: true } },                              // Вс (выходной по графику) — 12 ч
    { id: 5, user_id: 99, kind: 'vacation', date_from: '2026-11-30', date_to: '2026-12-06' },               // чужое
    { id: 6, user_id: 12, kind: 'day_off', date_from: '2026-12-03', date_to: '2026-12-03', cancelled_at: '2026-12-01' },  // отменено
  ];
  assert.equal(personDatesMinutes(p, dates, x), (4 + 3 * 9 + 12) * 60, 'Пн 0 + Вт 4 + Ср–Пт 27 + Вс 12');
});

// Ревью 3 — год в заголовке недели и в датах окна записей: неделя через Новый год или не
// в этом году — с годом; в этом году — как было.
test('weekTitle с «сегодня»: через Новый год — год у обеих дат; не этот год — год в конце; этот — без года', () => {
  const today = '2026-12-03';
  assert.equal(weekTitle(weekDates('2026-12-03'), 'ru', today), '30 ноября – 6 декабря');
  assert.equal(weekTitle(weekDates('2026-12-30'), 'ru', today), '28 декабря 2026 г. – 3 января 2027 г.');
  assert.equal(weekTitle(weekDates('2026-12-30'), 'en', today), '28 December 2026 – 3 January 2027');
  assert.equal(weekTitle(weekDates('2027-03-03'), 'ru', today), '1 марта – 7 марта 2027 г.');
  assert.equal(weekTitle(weekDates('2027-03-03'), 'uz', today), '1-mart – 7-mart, 2027');
  assert.equal(weekTitle(weekDates('2027-03-03'), 'en', today), '1 March – 7 March 2027');
  assert.equal(weekTitle(weekDates('2025-11-05'), 'ru', today), '3 ноября – 9 ноября 2025 г.');
  assert.equal(weekTitle(weekDates('2027-03-03'), 'ru'), '1 марта – 7 марта', 'без «сегодня» — как раньше');
});

test('dayText: дата этого года — без года, другого — с годом', () => {
  assert.equal(dayText('2026-12-07', 'ru', '2026-12-03'), '7 декабря');
  assert.equal(dayText('2027-01-02', 'ru', '2026-12-03'), '2 января 2027 г.');
  assert.equal(dayText('2027-01-02', 'uz', '2026-12-03'), '2-yanvar, 2027');
  assert.equal(dayText('2027-01-02', 'en', '2026-12-03'), '2 January 2027');
});
