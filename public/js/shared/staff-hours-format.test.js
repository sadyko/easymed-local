// public/js/shared/staff-hours-format.test.js — STAFF_HOURS_V1: одна форма дня графика.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDay, normalizeWeek, weekIsSet, dayEntryProblem, weekProblem, exceptionProblem, dayLabel, weekMinutes, WEEK_KEYS }
  from './staff-hours-format.js';

test('normalizeDay: старая форма экрана «Сотрудники» {on} и карточки {enabled} → одна форма', () => {
  assert.deepEqual(normalizeDay({ on: true, from: '08:00', to: '17:00' }),
    { enabled: true, from: '08:00', to: '17:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false });
  assert.deepEqual(normalizeDay({ enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' }),
    { enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00', overnight: false });
  assert.equal(normalizeDay(null).enabled, false);
  assert.equal(normalizeDay(undefined).enabled, false);
  assert.equal(normalizeDay(5).enabled, false);
  assert.equal(normalizeDay({ on: false }).enabled, false);
});

// Ревью шагов 1–10: экран читает хранимое так же, как движок записи (slot-engine.js) —
// иначе показал бы «Выходной» там, где календарь записывает, и обед, которого нет.
const WORK = { enabled: true, from: '09:00', to: '18:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false };
test('normalizeDay глазами движка: {} и мусор во времени — рабочий 09:00–18:00; null — выходной', () => {
  assert.deepEqual(normalizeDay({}), WORK, 'день без флагов — рабочий (dayIsOn движка)');
  assert.deepEqual(normalizeDay({ enabled: true, from: 'x', to: '25:00' }), WORK, 'мусор — умолчание движка');
  assert.deepEqual(normalizeDay({ on: true, from: '', to: null }), WORK);
  assert.deepEqual(normalizeDay({ enabled: true, from: '9:05', to: '17:30' }), { ...WORK, from: '09:05', to: '17:30' }, 'ведущий ноль');
  assert.deepEqual(normalizeDay(['09:00', '18:00']), WORK, 'массив движок читает объектом без флагов');
  assert.equal(normalizeDay({ enabled: true, from: '18:00', to: '09:00' }).enabled, false, '«18:00–09:00» без ночи — опечатка, выходной');
  assert.deepEqual(normalizeDay({ enabled: true, from: '09:00', to: '18:00', overnight: true }), WORK, 'ночь длиннее суток — дневная смена');
  assert.equal(normalizeDay({ enabled: false, from: '20:00', to: '08:00', overnight: true }).overnight, false);
});

test('normalizeDay: обед только целый и не задом наперёд — придуманного обеда нет', () => {
  const lunch = (x) => normalizeDay({ enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, ...x });
  assert.deepEqual(lunch({ lunchFrom: '13:00', lunchTo: '14:00' }), { ...WORK, lunchEnabled: true });
  assert.equal(lunch({ lunchFrom: '', lunchTo: '' }).lunchEnabled, false, 'пустые часы обеда — обеда нет');
  assert.equal(lunch({ lunchFrom: '14:00', lunchTo: '13:00' }).lunchEnabled, false);
  assert.equal(lunch({ lunchFrom: '13:00', lunchTo: 'x' }).lunchEnabled, false);
  assert.equal(lunch({}).lunchEnabled, false);
});

test('normalizeWeek: строка JSON, объект, пусто — семь ключей', () => {
  const w = normalizeWeek('{"mon":{"on":true,"from":"09:00","to":"18:00"}}');
  assert.deepEqual(Object.keys(w), WEEK_KEYS);
  assert.equal(w.mon.enabled, true);
  assert.equal(w.tue.enabled, false);
});

test('normalizeWeek: график не задан (пусто, {}, мусор, без дней недели) — семь рабочих дней 09:00–18:00, weekIsSet = false', () => {
  for (const raw of ['', null, undefined, '{}', {}, 'мусор', '[1,2]', JSON.stringify({ extra: 1 })]) {
    const w = normalizeWeek(raw);
    assert.deepEqual(Object.keys(w), WEEK_KEYS, String(raw));
    for (const k of WEEK_KEYS) assert.deepEqual(w[k], WORK, `${raw} · ${k}`);
    assert.equal(weekIsSet(raw), false, String(raw));
  }
  assert.equal(weekIsSet('{"mon":{}}'), true);
  assert.equal(weekIsSet({ sun: null }), true, 'ключ дня есть — график задан (день — выходной)');
  assert.equal(normalizeWeek({ sun: null }).mon.enabled, false, 'заданный график: дня нет — выходной');
  assert.equal(weekMinutes(''), 7 * 9 * 60, 'не задано — 09:00–18:00 каждый день, как у движка');
});

test('dayEntryProblem: дневная смена, обед, ночная смена, сутки', () => {
  const day = (x) => ({ enabled: true, from: '09:00', to: '18:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false, ...x });
  assert.equal(dayEntryProblem(day({})), null);
  assert.equal(dayEntryProblem({ enabled: false }), null);
  assert.match(dayEntryProblem(day({ from: '18:00', to: '09:00' })), /Ночная смена/);
  assert.equal(dayEntryProblem(day({ from: '20:00', to: '08:00', overnight: true })), null);
  assert.equal(dayEntryProblem(day({ from: '08:00', to: '08:00', overnight: true })), null);   // сутки
  assert.match(dayEntryProblem(day({ from: '25:00' })), /время/i);
  assert.match(dayEntryProblem(day({ lunchEnabled: true, lunchFrom: '19:00', lunchTo: '20:00' })), /Обед/);
  assert.match(dayEntryProblem(day({ lunchEnabled: true, lunchFrom: '14:00', lunchTo: '13:00' })), /Обед/);
  // ревью: обед отмечен, а часов нет — отказ (раньше подставлялся 13:00–14:00, которого движок не видит)
  assert.match(dayEntryProblem(day({ lunchEnabled: true, lunchFrom: '', lunchTo: '' })), /Обед/);
  // мусор во времени проверка не пропускает (чтение — умолчание, сохранение — отказ); пусто — умолчание
  assert.match(dayEntryProblem(day({ to: '18:00:00' })), /ЧЧ:ММ/);
  assert.equal(dayEntryProblem({ enabled: true }), null);
  assert.equal(dayEntryProblem({}), null, 'день без флагов и часов — рабочий 09:00–18:00');
  assert.match(dayEntryProblem({ from: '18:00', to: '09:00' }), /Ночная смена/, 'день без флагов — рабочий, и проверяется');
  // ночью обед не через полночь
  assert.match(dayEntryProblem(day({ from: '20:00', to: '08:00', overnight: true, lunchEnabled: true, lunchFrom: '23:30', lunchTo: '00:30' })), /Обед/);
  assert.equal(dayEntryProblem(day({ from: '20:00', to: '08:00', overnight: true, lunchEnabled: true, lunchFrom: '02:00', lunchTo: '02:30' })), null);
  // ночью обед и в вечерней части, но не в «дыре» между концом и началом
  assert.equal(dayEntryProblem(day({ from: '20:00', to: '08:00', overnight: true, lunchEnabled: true, lunchFrom: '21:00', lunchTo: '21:30' })), null);
  assert.match(dayEntryProblem(day({ from: '20:00', to: '08:00', overnight: true, lunchEnabled: true, lunchFrom: '12:00', lunchTo: '13:00' })), /Обед/);
});

test('dayEntryProblem: ночная смена не длиннее суток (спецификация §1)', () => {
  const night = { enabled: true, from: '09:00', to: '18:00', overnight: true };   // 09:00 → 18:00 следующего дня = 33 ч
  assert.match(dayEntryProblem(night), /суток/);
});

test('weekProblem: называет день', () => {
  assert.equal(weekProblem({ mon: { enabled: true, from: '09:00', to: '18:00' } }), null);
  assert.match(weekProblem({ fri: { enabled: true, from: '18:00', to: '09:00' } }), /^Пт: /);
  assert.match(weekProblem({ xyz: {} }), /день/);
  assert.match(weekProblem('[]'), /Часы работы/);
  // пустой график — не ошибка (EMPTY_HOURS_DEFAULT_V1: «не задано»)
  assert.equal(weekProblem(''), null);
  assert.equal(weekProblem('{}'), null);
});

test('exceptionProblem: вид, даты, часы только у «Другие часы», не длиннее года', () => {
  assert.equal(exceptionProblem({ kind: 'vacation', date_from: '2026-12-01', date_to: '2026-12-10' }), null);
  assert.match(exceptionProblem({ kind: 'trip', date_from: '2026-12-01', date_to: '2026-12-01' }), /Вид/);
  assert.match(exceptionProblem({ kind: 'sick', date_from: '2026-12-10', date_to: '2026-12-01' }), /раньше/);
  assert.match(exceptionProblem({ kind: 'hours', date_from: '2026-12-01', date_to: '2026-12-01' }), /часы/);
  assert.equal(exceptionProblem({ kind: 'hours', date_from: '2026-12-01', date_to: '2026-12-01', hours: { enabled: true, from: '10:00', to: '14:00' } }), null);
  assert.match(exceptionProblem({ kind: 'vacation', date_from: '2026-01-01', date_to: '2027-06-01' }), /366/);
  // ревью: такой даты нет — отказ здесь же (RPC зовёт эту проверку, своей нет)
  assert.equal(exceptionProblem({ kind: 'vacation', date_from: '2026-02-30', date_to: '2026-03-01' }), 'Такой даты нет — проверьте день и месяц.');
  assert.equal(exceptionProblem({ kind: 'vacation', date_from: '2026-12-01', date_to: '2026-13-45' }), 'Такой даты нет — проверьте день и месяц.');
  assert.equal(exceptionProblem({ kind: 'sick', date_from: '2028-02-29', date_to: '2028-02-29' }), null, 'високосный год');
});

test('dayLabel и weekMinutes', () => {
  assert.equal(dayLabel({ enabled: false }), 'Выходной');
  assert.equal(dayLabel({}), '09:00–18:00', 'как у движка');
  assert.equal(dayLabel(null), 'Выходной');
  assert.equal(dayLabel({ enabled: true, from: '09:00', to: '18:00' }), '09:00–18:00');
  assert.equal(dayLabel({ enabled: true, from: '20:00', to: '08:00', overnight: true }), '20:00–08:00');
  assert.equal(dayLabel({ enabled: true, from: '08:00', to: '08:00', overnight: true }), 'Сутки');
  const w = normalizeWeek({ mon: { enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' },
    tue: { enabled: true, from: '20:00', to: '08:00', overnight: true } });
  assert.equal(weekMinutes(w), 8 * 60 + 12 * 60);
});
