// LICENCE_SELF_HEAL_V1 — оплаченная клиника с интернетом не остаётся запертой
// из-за того, что часы её компьютера однажды показали будущее.
//
// Отметка clock_high_water только растёт. Одно неверное чтение — разряженная
// батарейка, год, набранный в Windows с опечаткой, — и каждая свежая лицензия
// «уже кончилась»: ни код по телефону, ни новый ключ не помогали. Здесь
// проверяется, что подпись Easy-Med с временем её выдачи возвращает отметку на
// место, а прежняя защита от перевода часов назад цела.

import { tmpDir } from '../../test-helpers/tmpdir.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';

import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { canonical } from './canonical.js';
import { controlState, __setPublicKeyForTests as setStateKey } from './state.js';
import { runCheckin, scheduleCheckin, __setPublicKeyForTests as setCheckinKey } from './checkin.js';
import { clockAnomaly } from './clock.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
setStateKey(publicKey);
setCheckinKey(publicKey);

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-03-10T08:00:00Z');
const at = (days) => new Date(T0 + days * DAY);
const iso = (d) => d.toISOString().replace(/\.\d+Z$/, 'Z');

// Лицензия, как её выдаёт Easy-Med: на 14 дней от момента выдачи.
function licence(issued) {
  const payload = { clinic_id: 'c-000047', clinic_name: 'Test Clinic', modules: ['crm'],
    issued_at: iso(issued), valid_until: iso(new Date(issued.getTime() + 14 * DAY)), nonce: 'n' + issued.getTime() };
  return { payload, sig: sign(null, Buffer.from(canonical(payload), 'utf8'), privateKey).toString('base64') };
}
function clinic(first) {
  const dir = tmpDir('em-self-heal-');
  fs.writeFileSync(path.join(dir, 'control.json'),
    JSON.stringify({ clinic_id: 'c-000047', unlock_secret: 's', subscription: 'active', install_token: 'tok-1' }));
  fs.writeFileSync(path.join(dir, 'licence.dat'), JSON.stringify(licence(first)));
  const db = openDb(':memory:');
  migrate(db);
  return { dir, db };
}
// now — что показывают часы компьютера; issued — настоящее время у Easy-Med.
const checkin = (c, { now, issued }) => runCheckin(c.db, c.dir, {
  endpoint: 'http://127.0.0.1:9', now: () => now,
  fetchImpl: async () => new Response(JSON.stringify({ subscription: 'active', licence: licence(issued) }), { status: 200 }),
});
const failing = (c, fetchImpl, now) => runCheckin(c.db, c.dir, { endpoint: 'http://127.0.0.1:9', now: () => now, fetchImpl });

test('часы один раз показали будущее и исправлены — следующая связь с Easy-Med отпирает клинику сама', async () => {
  const c = clinic(at(0));
  assert.equal(controlState(c.db, c.dir, at(0)).locked, false);
  assert.equal(controlState(c.db, c.dir, at(365)).locked, true, 'в «будущем» лицензия и правда кончилась');
  assert.equal(controlState(c.db, c.dir, at(0.01)).locked, true, 'дата исправлена, но отметка осталась в будущем');

  await checkin(c, { now: at(0.02), issued: at(0.02) });
  const st = controlState(c.db, c.dir, at(0.03));
  assert.equal(st.locked, false, 'оплаченная клиника на связи осталась запертой');
  assert.equal(st.state, 'ok');
  assert.deepEqual(st.modules, ['crm']);
});

test('часы всё ещё неверные: клиника заперта, и причина названа — дата, а не связь; исправили — открылась', async () => {
  const c = clinic(at(0));
  await checkin(c, { now: at(400), issued: at(0.1) });
  const bad = controlState(c.db, c.dir, at(400));
  assert.equal(bad.locked, true);
  assert.equal(bad.reason, 'clock');

  await checkin(c, { now: at(0.2), issued: at(0.2) });
  const good = controlState(c.db, c.dir, at(0.2));
  assert.equal(good.state, 'ok');
  assert.notEqual(good.reason, 'clock');
});

test('сертификат «просрочен» из-за неверной даты — это дата, а не интернет', async () => {
  const c = clinic(at(0));
  const certError = () => { const e = new TypeError('fetch failed'); e.cause = { code: 'CERT_HAS_EXPIRED' }; throw e; };
  await failing(c, async () => certError(), at(700));
  assert.equal(controlState(c.db, c.dir, at(700)).reason, 'clock');
  // Интернета просто нет — слова прежние.
  await failing(c, async () => { throw new TypeError('fetch failed'); }, at(700));
  assert.equal(controlState(c.db, c.dir, at(700)).reason, 'offline');
});

test('Easy-Med не узнаёт установку (401): так и сказано, и слово уходит, как только связь вернулась', async () => {
  const c = clinic(at(0));
  await failing(c, async () => new Response('{}', { status: 401 }), at(1));
  assert.notEqual(controlState(c.db, c.dir, at(1)).reason, 'rejected', 'пока до блокировки далеко, пугать нечем');
  const st = controlState(c.db, c.dir, at(20));
  assert.equal(st.locked, true);
  assert.equal(st.reason, 'rejected');

  await checkin(c, { now: at(20), issued: at(20) });
  assert.equal(controlState(c.db, c.dir, at(20)).locked, false);
});

test('неоплата остаётся неоплатой: слово про деньги не заменяется ничем', async () => {
  const c = clinic(at(0));
  const id = path.join(c.dir, 'control.json');
  fs.writeFileSync(id, JSON.stringify({ ...JSON.parse(fs.readFileSync(id, 'utf8')), subscription: 'unpaid' }));
  await failing(c, async () => new Response('{}', { status: 401 }), at(20));
  assert.equal(controlState(c.db, c.dir, at(20)).reason, 'unpaid');
});

// Владелец, 2026-12-16: копия Easy-Med, выключенная три недели, встретила экраном
// «Нет связи», хотя всё было в порядке и лицензия пришла через минуту.
test('компьютер долго был выключен: запертая клиника зовёт Easy-Med почти сразу и повторяет, пока не откроется', async () => {
  const day = (n) => new Date(Date.now() + n * DAY);
  const c = clinic(day(-20));
  assert.equal(controlState(c.db, c.dir).locked, true, 'лицензия 20-дневной давности кончилась');
  let calls = 0;
  const timers = scheduleCheckin(c.db, c.dir, {
    endpoint: 'http://127.0.0.1:9', lockedIntervalMs: 30, initialDelayMs: 5,
    // Интернет поднялся позже Easy-Med: первая попытка впустую.
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ subscription: 'active', licence: licence(new Date()) }), { status: 200 });
    },
  });
  try {
    for (let i = 0; i < 200 && controlState(c.db, c.dir).locked; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(controlState(c.db, c.dir).locked, false, 'осталась запертой до следующего часа');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(calls, 2, 'открытая клиника зовёт раз в час, а не каждые пять минут');
  } finally { clearTimeout(timers.initial); clearInterval(timers.interval); clearInterval(timers.locked); }
});

test('первый звонок: у запертой — через 5 секунд, у открытой — через минуту; без ключа не частим', () => {
  const delayOf = (c) => {
    const t = scheduleCheckin(c.db, c.dir, { fetchImpl: async () => { throw new Error('не должно вызываться'); } });
    const ms = t.initial._idleTimeout;
    clearTimeout(t.initial); clearInterval(t.interval); clearInterval(t.locked);
    return ms;
  };
  const ago = (n) => new Date(Date.now() - n * DAY);
  assert.equal(delayOf(clinic(ago(20))), 5_000);
  assert.equal(delayOf(clinic(ago(1))), 60_000);
  const bare = clinic(ago(20));
  fs.rmSync(path.join(bare.dir, 'control.json'));
  assert.equal(delayOf(bare), 60_000);
});

test('перевести часы назад по-прежнему нельзя: старая лицензия отметку не опускает', async () => {
  const c = clinic(at(0));
  // Клиника прожила без связи 30 дней и заперлась.
  assert.equal(controlState(c.db, c.dir, at(30)).locked, true);
  // Часы перевели назад и подсунули ту же лицензию, что уже лежит на диске, — и ещё более старую.
  await checkin(c, { now: at(0.5), issued: at(0) });
  assert.equal(controlState(c.db, c.dir, at(0.5)).locked, true, 'та же лицензия опустила отметку');
  await checkin(c, { now: at(-1), issued: at(-1) });
  assert.equal(controlState(c.db, c.dir, at(0.5)).locked, true, 'старая лицензия опустила отметку');
  assert.equal(clockAnomaly(c.db), true, 'перевод часов назад больше не замечают');
});
