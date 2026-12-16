// CASHBACK_LIMIT_V1 (владелец, 2026-12-16) — правила траты кэшбэка и форма «Настройки → Кэшбэк».
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: (k) => (k === 'admin.lang' ? 'ru' : null), setItem() {}, removeItem() {}, clear() {} };   // I18N_LOCALE_PIN_V1
globalThis.window = { location: { hostname: 'localhost', hash: '' }, localStorage: globalThis.localStorage, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
const el = () => ({ style: {}, appendChild() {}, setAttribute() {}, addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } });
globalThis.document = { addEventListener() {}, getElementById: () => null, createElement: el, createElementNS: el, createTextNode: el, head: el(), body: el(), documentElement: el(), querySelector: () => null, querySelectorAll: () => [] };
globalThis.Node = class {};

const { cashbackCap, cashbackLimits, hasCashbackLimit, walletSpendable, planWallet, walletOverVisits } = await import('../../shared/cashback-limit.js');
const { walletEvents, cashbackEvents, cashbackLimitText } = await import('../wallet-history.js');
const { LOOKUP_CONFIG, cashbackSpendText } = await import('../views/settings-hub.js');

const money = (v) => String(v);

test('пусто, ноль и 100 % — ограничения нет', () => {
  for (const r of [null, {}, { spend_percent: 0, spend_max: 0 }, { spend_percent: 100 }, { spend_percent: null, spend_max: null }]) {
    assert.equal(hasCashbackLimit(r), false);
    assert.equal(cashbackCap({ total: 1000, rule: r }), Infinity);
    assert.equal(cashbackLimitText(r, money), null);
  }
  assert.deepEqual(cashbackLimits({ spend_percent: '30', spend_max: '5000' }), { percent: 30, max: 5000 });
});

test('предел: меньшее из двух, минус уже потраченное, не ниже нуля', () => {
  const rule = { spend_percent: 30, spend_max: 20000 };
  assert.equal(cashbackCap({ total: 50000, rule }), 15000);
  assert.equal(cashbackCap({ total: 100000, rule }), 20000);
  assert.equal(cashbackCap({ total: 100000, rule, spentInvoice: 5000, spentVisit: 12000 }), 8000);
  assert.equal(cashbackCap({ total: 100000, rule, spentInvoice: 5000, spentVisit: 25000 }), 0);
  assert.equal(cashbackCap({ total: 33333, rule: { spend_percent: 10 } }), 3333, 'копейки — вниз');
});

test('свои деньги вне предела', () => {
  assert.equal(walletSpendable({ balance: 100, cashback: 40, cap: 10 }), 70);
  assert.equal(walletSpendable({ balance: 100, cashback: 400, cap: Infinity }), 100);
  assert.deepEqual(planWallet([{ id: 1, total: 100, due: 100 }, { id: 2, total: 100, due: 100 }], { balance: 200, cashback: 150, rule: { spend_percent: 40 } }),
    [{ invoice_id: 1, amount: 90 }, { invoice_id: 2, amount: 40 }]);
});

test('смета на несколько дней: у каждого дня свой предел, свои деньги уходят первыми', () => {
  const rule = { spend_max: 20 };
  const w = { balance: 130, cashback: 50, rule };
  assert.equal(walletOverVisits([{ day: 'a', total: 100 }], w), 100, '80 своих + 20 кэшбэка');
  assert.equal(walletOverVisits([{ day: 'a', total: 100 }, { day: 'b', total: 100 }], w), 120, 'два визита — два предела');
  assert.equal(walletOverVisits([{ day: 'a', total: 100 }, { day: 'b', total: 100 }], { ...w, spentDays: { b: 15 } }), 105, 'по визиту дня b 15 уже потрачено');
  assert.equal(walletOverVisits([{ day: 'a', total: 70 }], w), 80, 'своих денег хватает: кэшбэк не тронут, показаны все свои');
  assert.equal(walletOverVisits([{ day: 'a', total: 100, due: 85 }], w), 85, 'часть заплатит карта');
  assert.equal(walletOverVisits([{ day: 'a', total: 100 }], { balance: 130, cashback: 50 }), 130, 'без ограничения — весь баланс');
  assert.equal(walletOverVisits([], w), 80);
});

test('ограничение словами', () => {
  assert.equal(cashbackLimitText({ spend_percent: 30 }, money), 'не больше 30% счёта');
  assert.equal(cashbackLimitText({ spend_max: 50000 }, money), 'не больше 50000 сум за визит');
  assert.equal(cashbackLimitText({ spend_percent: 30, spend_max: 50000 }, money), 'не больше 30% счёта и не больше 50000 сум за визит');
});

test('движения: баланс нарастающим итогом, неоплаченный и отменённый депозит не считаются', () => {
  const rows = [
    { id: 3, kind: 'spend', status: 'spent', amount: 600, cashback_delta: -100, invoice_id: 8, created_at: '2026-01-03T00:00:00Z' },
    { id: 1, kind: 'cashback', status: 'received', amount: 300, refund_amount: 50, cashback_delta: 250, invoice_number: 'INV-1', created_at: '2026-01-01T00:00:00Z', closed_at: '2026-01-04T00:00:00Z' },
    { id: 2, kind: 'deposit', status: 'received', amount: 500, deposit_number: 'DEP-1', created_at: '2026-01-02T00:00:00Z' },
    { id: 4, kind: 'deposit', status: 'pending', amount: 999, created_at: '2026-01-05T00:00:00Z' },
    { id: 5, kind: 'deposit', status: 'cancelled', amount: 999, created_at: '2026-01-05T00:00:00Z' },
    { id: 6, kind: 'credit', status: 'received', amount: 600, cashback_delta: 100, invoice_id: 8, created_at: '2026-01-06T00:00:00Z' },
  ];
  assert.deepEqual(walletEvents(rows).map((e) => [e.label, e.amount, e.left]), [
    ['Кэшбэк · INV-1', 300, 300], ['Депозит DEP-1', 500, 800], ['Оплата с баланса · #8', -600, 200],
    ['Кэшбэк снят: оплату вернули · INV-1', -50, 150], ['Возврат оплаты на баланс · #8', 600, 750],
  ]);
  assert.deepEqual(cashbackEvents(rows).map((e) => [e.label, e.amount]), [
    ['Начислен · INV-1', 300], ['Потрачен · #8', -100], ['Снят: оплату вернули · INV-1', -50], ['Вернулся на баланс · #8', 100],
  ]);
  assert.deepEqual(walletEvents(null), []);
});

test('часть депозита вернули позже — строка возврата стоит днём возврата, а не днём приёма', () => {
  const rows = [
    { id: 2, kind: 'cashback', status: 'received', amount: 10, created_at: '2026-01-03T00:00:00Z' },
    { id: 1, kind: 'deposit', status: 'received', amount: 500, refund_amount: 200, refunded_at: '2026-01-05T00:00:00Z', received_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' },
  ];
  assert.deepEqual(walletEvents(rows).map((e) => [e.t.slice(0, 10), e.amount, e.left]), [['2026-01-01', 500, 500], ['2026-01-03', 10, 510], ['2026-01-05', -200, 310]]);
});

test('«Настройки → Кэшбэк»: два поля ограничения, пусто и ноль — без ограничения, неверное не сохраняется', () => {
  const cfg = Object.values(LOOKUP_CONFIG).find((c) => c.table === 'cashback_rules');
  assert.deepEqual(cfg.fields.map((f) => f.key), ['name', 'percent', 'spend_percent', 'spend_max', 'category_id']);
  assert.ok(cfg.columns.some((c) => c.key === 'spend_percent') && cfg.columns.some((c) => c.key === 'spend_max'));
  const p = { name: 'x', percent: 5, spend_percent: 0, spend_max: '' };
  assert.equal(cfg.beforeSave(p), undefined);
  assert.equal(p.spend_percent, null);
  assert.equal(p.spend_max, null);
  const q = { name: 'x', percent: 5, spend_percent: 30, spend_max: 50000 };
  assert.equal(cfg.beforeSave(q), undefined);
  assert.deepEqual([q.spend_percent, q.spend_max], [30, 50000]);
  assert.match(cfg.beforeSave({ percent: 5, spend_percent: 130 }), /от 0 до 100/);
  assert.match(cfg.beforeSave({ percent: 5, spend_max: -1 }), /меньше нуля/);
  assert.match(cfg.beforeSave({ percent: 120 }), /от 0 до 100/);
  assert.equal(cashbackSpendText(null, String), 'без ограничения');
  assert.equal(cashbackSpendText(30, (v) => v + '%'), '30%');
});
