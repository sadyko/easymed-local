// public/js/shared/staff-hours-format.test.js — STAFF_HOURS_V1: одна форма дня графика.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDay, normalizeWeek, dayEntryProblem, weekProblem, exceptionProblem, dayLabel, weekMinutes, WEEK_KEYS }
  from './staff-hours-format.js';

test('normalizeDay: старая форма экрана «Сотрудники» {on} и карточки {enabled} → одна форма', () => {
  assert.deepEqual(normalizeDay({ on: true, from: '08:00', to: '17:00' }),
    { enabled: true, from: '08:00', to: '17:00', lunchEnabled: false, lunchFrom: '13:00', lunchTo: '14:00', overnight: false });
  assert.deepEqual(normalizeDay({ enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' }),
    { enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00', overnight: false });
  assert.equal(normalizeDay(null).enabled, false);
  assert.equal(normalizeDay({ on: false }).enabled, false);
});

test('normalizeWeek: строка JSON, объект, пусто — семь ключей', () => {
  const w = normalizeWeek('{"mon":{"on":true,"from":"09:00","to":"18:00"}}');
  assert.deepEqual(Object.keys(w), WEEK_KEYS);
  assert.equal(w.mon.enabled, true);
  assert.equal(w.tue.enabled, false);
  assert.equal(normalizeWeek('').mon.enabled, false);
  assert.equal(normalizeWeek('мусор').mon.enabled, false);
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
});

test('dayLabel и weekMinutes', () => {
  assert.equal(dayLabel({ enabled: false }), 'Выходной');
  assert.equal(dayLabel({ enabled: true, from: '09:00', to: '18:00' }), '09:00–18:00');
  assert.equal(dayLabel({ enabled: true, from: '20:00', to: '08:00', overnight: true }), '20:00–08:00');
  assert.equal(dayLabel({ enabled: true, from: '08:00', to: '08:00', overnight: true }), 'Сутки');
  const w = normalizeWeek({ mon: { enabled: true, from: '09:00', to: '18:00', lunchEnabled: true, lunchFrom: '13:00', lunchTo: '14:00' },
    tue: { enabled: true, from: '20:00', to: '08:00', overnight: true } });
  assert.equal(weekMinutes(w), 8 * 60 + 12 * 60);
});
