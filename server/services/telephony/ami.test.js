// ASTERISK_V1 — соединение со станцией: адрес, вход, отказы, ответы списком.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { AmiClient, AmiFail, amiTest, normalizeAmiAddress, parseAmiAddress } from './ami.js';
import { fakeAsterisk } from '../../test-helpers/fake-asterisk.js';

const quick = { connectTimeoutMs: 400, actionTimeoutMs: 400 };
const reasonOf = async (p) => { try { await p; return 'ok'; } catch (e) { assert.ok(e instanceof AmiFail, String(e)); return e.reason; } };
async function connected(box, o = {}) {
  const c = new AmiClient({ ...parseAmiAddress(box.address), ...quick, ...o });
  await c.open('easymed', 'pw');
  return c;
}

test('адрес станции: как его набирают люди', () => {
  assert.deepEqual(parseAmiAddress(' 192.168.1.50 '), { host: '192.168.1.50', port: 5038 });
  assert.deepEqual(parseAmiAddress('192.168.1.50:5039'), { host: '192.168.1.50', port: 5039 });
  // Адрес панели из строки браузера: порт панели — не порт AMI.
  assert.deepEqual(parseAmiAddress('https://PBX.local:8443/admin/config.php?x=1'), { host: 'pbx.local', port: 5038 });
  for (const bad of ['', '192.168.1', '192.168.1.500', 'a b', 'host:99999', 'host\nAction: x', '..', '-x']) assert.equal(parseAmiAddress(bad), null, bad);
  assert.equal(normalizeAmiAddress('http://10.0.0.5/'), '10.0.0.5');
  assert.equal(normalizeAmiAddress('10.0.0.5:5040'), '10.0.0.5:5040');
});

test('вход: пароль по сети не идёт ни в одном сообщении', async (t) => {
  const box = await fakeAsterisk(); t.after(() => box.close());
  const c = await connected(box);
  assert.equal(c.ready, true);
  assert.equal(c.amiVersion, '7.0.3');
  assert.equal(JSON.stringify(box.actions).includes('"pw"'), false);
  assert.deepEqual(box.actions.map((a) => a.Action), ['Challenge', 'Login']);
  c.close();
});

test('отказы названы своими именами', async (t) => {
  const box = await fakeAsterisk({ secret: 'other' }); t.after(() => box.close());
  assert.equal(await reasonOf(connected(box)), 'bad_credentials');
  const old = await fakeAsterisk({ banner: 'Asterisk Call Manager/1.3' }); t.after(() => old.close());
  assert.equal(await reasonOf(connected(old)), 'old_version');
  assert.equal(old.actions.length, 0, 'старой станции пароль не предлагаем');
  const web = await fakeAsterisk({ banner: 'HTTP/1.1 400 Bad Request' }); t.after(() => web.close());
  assert.equal(await reasonOf(connected(web)), 'bad_response');
  const silent = await fakeAsterisk({ banner: null }); t.after(() => silent.close());
  assert.equal(await reasonOf(connected(silent)), 'bad_response');
  const free = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  assert.equal(await reasonOf(new AmiClient({ host: '127.0.0.1', port: free, ...quick }).open('a', 'b')), 'pbx_offline');
});

test('действие без права — no_permission; станция замолчала — pbx_offline', async (t) => {
  const box = await fakeAsterisk({ denied: ['coreshowchannels'] }); t.after(() => box.close());
  const c = await connected(box);
  assert.equal(await reasonOf(c.requestList({ Action: 'CoreShowChannels' }, 'CoreShowChannelsComplete')), 'no_permission');
  box.mute = true;
  assert.equal(await reasonOf(c.request({ Action: 'Ping' })), 'pbx_offline');
  c.close();
});

test('перевод строки в значении — не команда станции', async (t) => {
  const box = await fakeAsterisk(); t.after(() => box.close());
  const c = await connected(box);
  const before = box.actions.length;
  assert.equal(await reasonOf(c.request({ Action: 'Ping', X: 'a\r\nAction: Originate' })), 'server_error');
  await c.request({ Action: 'Ping' });
  assert.equal(box.actions.length, before + 1);
  c.close();
});

test('события и ответы списком не мешают друг другу; обрыв виден', async (t) => {
  const box = await fakeAsterisk({ db: { 'DEVICE/101/dial': 'PJSIP/101' }, channels: [{ Channel: 'PJSIP/101-1', Uniqueid: '1', Linkedid: '1' }] }); t.after(() => box.close());
  const seen = []; let closed = null;
  const c = await connected(box, { onEvent: (m) => seen.push(m.event), onClose: (e) => { closed = e.reason; } });
  await c.request({ Action: 'Events', EventMask: 'call' });
  const p = c.requestList({ Action: 'CoreShowChannels' }, 'CoreShowChannelsComplete');
  box.emit('Newchannel', { Channel: 'PJSIP/102-1', Uniqueid: '2' });
  assert.deepEqual((await p).map((m) => m.channel), ['PJSIP/101-1']);
  const [v] = await c.requestList({ Action: 'DBGet', Family: 'DEVICE/101', Key: 'dial' }, 'DBGetResponse');
  assert.equal(v.val, 'PJSIP/101');
  await c.request({ Action: 'Ping' });
  assert.ok(seen.includes('Newchannel'));
  box.drop();
  for (let i = 0; i < 50 && !closed; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([closed, c.ready], ['pbx_offline', false]);
});

test('«Проверить подключение»: можно ли звонить из программы — видно сразу', async (t) => {
  const box = await fakeAsterisk(); t.after(() => box.close());
  const args = { address: box.address, username: 'easymed', secret: 'pw', timeouts: quick };
  assert.deepEqual(await amiTest(args), { ok: true, can_dial: true, ami: '7.0.3' });
  const ro = await fakeAsterisk({ denied: ['originate'] }); t.after(() => ro.close());
  assert.equal((await amiTest({ ...args, address: ro.address })).can_dial, false);
  assert.deepEqual(await amiTest({ ...args, secret: 'no' }), { ok: false, reason: 'bad_credentials' });
  assert.deepEqual(await amiTest({ ...args, address: 'не адрес' }), { ok: false, reason: 'bad_credentials' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(box.open(), 0, 'проверка за собой закрывает');
});
