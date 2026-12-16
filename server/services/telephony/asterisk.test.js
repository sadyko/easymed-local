// ASTERISK_V1 — линия «своя АТС»: соединение держится, звонки ложатся в журнал и в
// CRM, свои — нет, программа звонит пациенту.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { saveProvider, getProviderRow, listProviders, testProvider, deleteProvider, ProviderError } from './providers.js';
import { syncAsterisk, closeAsterisk, asteriskLive, asteriskSeen, asteriskDial, outsideDial } from './asterisk.js';
import { pollOnce, schedulePolling } from './poller.js';
import { dialCall, dialProvider } from './dial.js';
import { liveCalls, resetLive, liveSource } from './live.js';
import { listDispositions } from './settings.js';
import { fakeAsterisk, chan, dest } from '../../test-helpers/fake-asterisk.js';

const PATIENT = '998901112233';
const asteriskOpts = { timeouts: { connectTimeoutMs: 500, actionTimeoutMs: 500, reconnectMs: 30 }, verdictMs: 60 };
const poll = (db) => pollOnce(db, { hasModule: () => true, asteriskOpts });
const until = async (fn, what) => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail('не дождались: ' + what); };

async function stand(t, { box: boxOpts = {}, config = {} } = {}) {
  resetLive();
  const db = openDb(':memory:'); migrate(db);
  const box = await fakeAsterisk(boxOpts);
  t.after(async () => { closeAsterisk(db); await box.close(); db.close(); });
  const p = saveProvider(db, { kind: 'asterisk', name: 'АТС клиники', enabled: true,
    config: { domain: box.address, user_name: 'easymed', ...config }, secret: { ami_secret: 'pw' } });
  return { db, box, p };
}
const trunkIn = (id = 'A.1', o = {}) => chan('PJSIP/ucell-00000001', id, id, { Context: 'from-trunk', CallerIDNum: PATIENT, Exten: '712000000', ...o });
const phone = (ext, id, link, o = {}) => chan('PJSIP/' + ext + '-0000000' + id.slice(-1), id, link, { CallerIDNum: ext, ...o });
const calls = (db) => db.prepare('SELECT * FROM calls ORDER BY id').all();
const leads = (db) => db.prepare('SELECT * FROM crm_requests ORDER BY id').all();

function missed(box, id = 'A.1') {
  const a = trunkIn(id); const b = phone('101', id + '2', id);
  box.emit('Newchannel', a); box.emit('Newchannel', b); box.emit('DialBegin', { ...a, ...dest(b) });
  box.emit('DialEnd', { ...a, ...dest(b), DialStatus: 'NOANSWER' }); box.emit('Hangup', b); box.emit('Hangup', a);
}

test('пропущенный звонок: строка журнала и заявка «Перезвонить»; пароль наружу не выходит', async (t) => {
  const { db, box, p } = await stand(t);
  await poll(db);
  assert.equal(asteriskLive(db), true);
  assert.deepEqual([listProviders(db)[0].last_error, !!listProviders(db)[0].last_poll_at], ['', true]);
  missed(box);
  await until(() => calls(db).length, 'звонок в журнале');
  const c = calls(db)[0];
  assert.deepEqual([c.general_call_id, c.provider, c.provider_id, c.external_number, c.internal_number, c.disposition, c.call_type],
    ['asterisk:' + p.id + ':A.1', 'asterisk', p.id, '+' + PATIENT, '101', 'NOANSWER', 0]);
  assert.deepEqual(leads(db).map((l) => [l.status, l.call_id]), [['recall', c.id]]);
  assert.equal(JSON.stringify(listProviders(db)).includes('"pw"'), false);
  assert.ok(listProviders(db)[0].last_call_at);
});

test('звонок между своими: ни журнала, ни CRM, ни «Звонит» — виден только в проверке', async (t) => {
  const { db, box, p } = await stand(t, { config: { staff_numbers: '998907654321' } });
  await poll(db);
  const a = phone('101', 'B.1', 'B.1', { Exten: '205' }); const b = phone('205', 'B.2', 'B.1');
  for (const [e, f] of [['Newchannel', a], ['Newchannel', b], ['DialBegin', { ...a, ...dest(b) }], ['BridgeEnter', b], ['BridgeEnter', a], ['Hangup', b], ['Hangup', a]]) box.emit(e, f);
  const m = trunkIn('C.1', { CallerIDNum: '+998907654321' });   // мобильный врача
  box.emit('Newchannel', m); box.emit('Hangup', m);
  await until(() => asteriskSeen(db, p.id).calls.length === 2, 'звонки в проверке');
  assert.deepEqual(asteriskSeen(db, p.id).calls.map((c) => c.kind), ['internal', 'internal']);
  assert.deepEqual([calls(db), leads(db), liveCalls()], [[], [], []]);
});

test('«Звонит»: звонок виден, пока звонит группе, и кончается', async (t) => {
  const { db, box } = await stand(t);
  await poll(db);
  assert.equal(liveSource(db, 'нет такой папки').source, 'direct');
  const a = trunkIn(); const b = phone('101', 'A.2', 'A.1'); const c = phone('102', 'A.3', 'A.1');
  box.emit('Newchannel', a); box.emit('Newchannel', b); box.emit('Newchannel', c);
  await until(() => (liveCalls()[0] || {}).exts?.length === 2, 'обе трубки');
  assert.deepEqual([liveCalls()[0].state, liveCalls()[0].number, liveCalls()[0].callee], ['ringing', PATIENT, '']);
  box.emit('Hangup', b); box.emit('BridgeEnter', c); box.emit('BridgeEnter', a);
  await until(() => liveCalls()[0].state === 'answered', 'ответили');
  assert.deepEqual([liveCalls()[0].callee, liveCalls()[0].exts], ['102', ['102']]);
  box.emit('Hangup', c); box.emit('Hangup', a);
  await until(() => liveCalls()[0].state === 'ended', 'кончился');
});

test('свои правила «Звонки → заявки»: заведены при сохранении, чужих не трогают, поправленное не переписывают', async (t) => {
  const { db, box, p } = await stand(t);
  const own = () => Object.fromEntries(db.prepare("SELECT disposition, action, stage_key FROM crm_call_routing WHERE provider = 'asterisk'").all().map((r) => [r.disposition, r.action + ':' + r.stage_key]));
  assert.deepEqual(Object.keys(own()).sort(), ['ANSWER', 'BUSY', 'CANCEL', 'CHANUNAVAIL', 'CONGESTION', 'NOANSWER']);
  assert.equal(own().NOANSWER, 'create:recall');
  assert.equal(own().CONGESTION, 'ignore:null');
  db.prepare("UPDATE crm_call_routing SET action = 'ignore', stage_key = NULL WHERE provider = 'asterisk' AND disposition = 'NOANSWER'").run();
  saveProvider(db, { id: p.id, name: 'АТС' });
  assert.equal(own().NOANSWER, 'ignore:null');
  await poll(db); missed(box);
  await until(() => calls(db).length, 'звонок');
  assert.equal(leads(db).length, 0, 'правило клиники важнее');
  // Счётчики в таблице — по звонкам этой АТС, а не всех линий сразу.
  db.prepare("INSERT INTO calls (general_call_id, started_at, disposition, provider) VALUES ('b1', '2026-12-16T09:00:00Z', 'ANSWER', 'binotel')").run();
  const seen = Object.fromEntries(listDispositions(db, 'asterisk').map((r) => [r.disposition, r.seen_count]));
  assert.deepEqual([seen.NOANSWER, seen.ANSWER], [1, 0]);
});

test('соединение: обрыв поднимается само, выключенная и удалённая линия закрывается, новый пароль — новый вход', async (t) => {
  const { db, box, p } = await stand(t);
  await poll(db);
  assert.equal(box.logins, 1);
  await poll(db);
  assert.equal(box.logins, 1, 'живое соединение не пересоздаётся');
  box.drop();
  await until(() => box.logins === 2 && asteriskLive(db), 'соединились снова');
  saveProvider(db, { id: p.id, config: { staff_numbers: '300100' } });
  await poll(db);
  assert.equal(box.logins, 2, 'номера сотрудников меняются на ходу');
  saveProvider(db, { id: p.id, enabled: false });
  await poll(db);
  assert.equal(asteriskLive(db), false);
  await until(() => box.open() === 0, 'соединение закрыто');
  saveProvider(db, { id: p.id, enabled: true, secret: { ami_secret: 'wrong' } });
  await poll(db);
  assert.equal(listProviders(db)[0].last_error, 'bad_credentials');
  saveProvider(db, { id: p.id, secret: { ami_secret: 'pw' } });
  await poll(db);
  assert.deepEqual([listProviders(db)[0].last_error, asteriskLive(db)], ['', true]);
  deleteProvider(db, p.id);
  await poll(db);
  assert.equal(asteriskLive(db), false);
});

test('модуль телефонии отключён или сервер остановлен — соединений нет', async (t) => {
  const { db, box } = await stand(t);
  await poll(db);
  await pollOnce(db, { hasModule: () => false, asteriskOpts });
  assert.equal(asteriskLive(db), false);
  const s = schedulePolling(db, { initialDelayMs: 1, hasModule: () => true, asteriskOpts });
  await until(() => asteriskLive(db), 'линия поднялась');
  s.stop();
  assert.equal(asteriskLive(db), false);
  await until(() => box.open() === 0, 'соединение закрыто');
});

test('молчащая станция — причина на плитке, остальная телефония живёт', async (t) => {
  const { db, box } = await stand(t);
  await box.close();
  await poll(db);
  assert.equal(listProviders(db)[0].last_error, 'pbx_offline');
});

test('настройки: что нужно, чтобы включить, и что не примем', async (t) => {
  const db = openDb(':memory:'); migrate(db); t.after(() => db.close());
  const save = (config, extra = {}) => saveProvider(db, { kind: 'asterisk', config, secret: { ami_secret: 'x' }, ...extra });
  const refuses = (fn, re) => assert.throws(fn, (e) => e instanceof ProviderError && re.test(e.message));
  refuses(() => save({ domain: '192.168.1.5' }, { enabled: true }), /имя пользователя/i);
  refuses(() => save({ domain: '192.168.1' }), /адрес/i);
  refuses(() => save({ domain: '192.168.1.5', context: 'from internal' }), /контекст/i);
  refuses(() => save({ domain: '192.168.1.5', staff_numbers: '100-199, врачи' }), /врачи/);
  // Фраза с номером внутри едет шаблоном — узбекский и английский экраны её переводят.
  assert.throws(() => save({ domain: '192.168.1.5', staff_numbers: 'врачи' }),
    (e) => e.template === 'Не разобрали номера сотрудников: {list}. Пишите через запятую: 100000-100099, 998901234567.' && e.params.list === 'врачи');
  const p = save({ domain: 'http://192.168.1.5/admin', user_name: 'easymed', context: '', out_prefix: ' 9 ', number_format: 'weird', staff_numbers: '600100-600199' });
  assert.deepEqual(p.config, { domain: '192.168.1.5', user_name: 'easymed', default_extension: '', context: '', out_prefix: '9', number_format: 'full', staff_numbers: '600100-600199' });
});

test('«Проверить подключение»: причина словами и предупреждение, что звонить нельзя', async (t) => {
  const { db, box, p } = await stand(t, { box: { denied: ['originate'] } });
  const seams = { amiTimeouts: asteriskOpts.timeouts };
  const ok = await testProvider(db, { id: p.id }, seams);
  assert.equal(ok.ok, true);
  assert.match(ok.note, /originate/);
  const bad = await testProvider(db, { id: p.id, secret: { ami_secret: 'nope' } }, seams);
  assert.deepEqual([bad.ok, bad.reason], [false, 'bad_credentials']);
  assert.match(bad.message, /permit/);
  await box.close();
  assert.match((await testProvider(db, { id: p.id }, seams)).message, /5038/);
});

test('«Позвонить»: сперва трубка оператора, потом пациент — так, как набирает эта станция', async (t) => {
  const { db, box, p } = await stand(t, { box: { db: { 'DEVICE/101/dial': 'PJSIP/101' } }, config: { number_format: 'short', out_prefix: '9' } });
  await poll(db);
  assert.equal(dialProvider(db).kind, 'asterisk');
  const r = await dialCall(db, { extension: '101', phone: '+998 90 111-22-33' }, { asteriskOpts });
  assert.deepEqual([r.ok, r.provider, r.from], [true, 'asterisk', '101']);
  const o = box.actions.find((a) => a.Action === 'Originate');
  assert.deepEqual([o.Channel, o.Exten, o.Context, o.CallerID, o.Async], ['PJSIP/101', '9901112233', 'from-internal', 'Easy-Med <101>', 'true']);
  // Тот же звонок приходит событиями — в журнале он исходящий этого оператора.
  const a = phone('101', r.call_id, r.call_id); const b = chan('PJSIP/ucell-00000009', 'G.9', r.call_id, { Context: 'from-trunk' });
  for (const [e, f] of [['Newchannel', a], ['Newchannel', b], ['DialBegin', { ...a, ...dest(b) }], ['BridgeEnter', b], ['BridgeEnter', a], ['Hangup', b], ['Hangup', a]]) box.emit(e, f);
  await until(() => calls(db).length, 'исходящий в журнале');
  const c = calls(db)[0];
  assert.deepEqual([c.call_type, c.external_number, c.internal_number, c.general_call_id], [1, '+' + PATIENT, '101', 'asterisk:' + p.id + ':' + r.call_id]);
});

test('«Позвонить»: трубка не в сети — следующая; занята, нет права, нет связи — словами клиники', async (t) => {
  const { db, box } = await stand(t, { config: { default_extension: '102' },
    box: { originate: (a) => (a.Channel.includes('101') ? { Response: 'Failure', Reason: '0' } : a.Channel.includes('103') ? { Response: 'Failure', Reason: '5' } : null) } });
  await poll(db);
  const dial = (extension) => dialCall(db, { extension, phone: PATIENT }, { asteriskOpts });
  assert.equal((await dial('101')).from, '102');
  assert.match((await dial('103')).message, /занят/i);
  await box.close();
  await until(() => !asteriskLive(db), 'обрыв');
  assert.match((await dial('102')).message, /АТС/);
  assert.equal(calls(db).length, 0, 'несостоявшийся набор в журнал не идёт');
});

test('номер для станции', () => {
  assert.equal(outsideDial(PATIENT, {}), PATIENT);
  assert.equal(outsideDial(PATIENT, { shortNumbers: true, outPrefix: '9' }), '9901112233');
  assert.equal(outsideDial('712001122', { shortNumbers: true }), '712001122');
});

test('номер трубки с чужой командой внутри на станцию не уходит', async (t) => {
  const { db, box, p } = await stand(t);
  await poll(db);
  const r = await asteriskDial(db, getProviderRow(db, p.id), '101\r\nAction: Command', PATIENT, asteriskOpts);
  assert.equal(r.ok, false);
  assert.equal(box.actions.some((a) => a.Action === 'Originate'), false);
});

test('syncAsterisk без линий ничего не ломает', async () => {
  const db = openDb(':memory:'); migrate(db);
  await syncAsterisk(db, []);
  assert.equal(asteriskLive(db), false);
  db.close();
});
