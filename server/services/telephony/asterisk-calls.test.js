// ASTERISK_V1 — из событий станции выходят звонки: кто пациент, кто свой, ждали,
// говорили, чем кончилось. Порядок событий — как у настоящей станции.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AsteriskCalls, parseChannel, parseStaffNumbers } from './asterisk-calls.js';
import { chan, dest } from '../../test-helpers/fake-asterisk.js';

const T0 = Date.parse('2026-12-16T09:00:00Z');
const PATIENT = '998901112233';

function stand(opts = {}) {
  let t = T0;
  const out = { calls: [], live: [], seen: [], phones: [] };
  const a = new AsteriskCalls({ now: () => t, onCall: (c) => out.calls.push(c), onLive: (e) => out.live.push(e),
    onSeen: (c) => out.seen.push(c), onPhone: (e, tech) => out.phones.push(tech + '/' + e), ...opts });
  // Поля события — строчными, как их отдаёт ami.js.
  const ev = (event, fields) => a.event(Object.fromEntries(Object.entries({ Event: event, ...fields }).map(([k, v]) => [k.toLowerCase(), v])));
  return { a, out, ev, wait: (sec) => { t += sec * 1000; }, now: () => t };
}

const trunkIn = (id = 'A.1', from = PATIENT, o = {}) => chan('PJSIP/ucell-00000001', id, id, { Context: 'from-trunk', CallerIDNum: from, Exten: '712000000', ...o });
const phone = (ext, id, link, o = {}) => chan('PJSIP/' + ext + '-0000000' + id.slice(-1), id, link, { CallerIDNum: ext, ...o });
const bridge = (c) => ({ ...c, BridgeUniqueid: 'b1' });

test('входящий: позвонили двое, снял один — пациент, кто ответил, сколько ждал и говорил', () => {
  const { out, ev, wait } = stand();
  const t = trunkIn(); const p1 = phone('101', 'A.2', 'A.1'); const p2 = phone('102', 'A.3', 'A.1');
  ev('Newchannel', t); wait(2);
  ev('Newchannel', p1); ev('Newchannel', p2);
  ev('DialBegin', { ...t, ...dest(p1), DialString: '101' }); ev('DialBegin', { ...t, ...dest(p2), DialString: '102' });
  wait(6);
  ev('DialEnd', { ...t, ...dest(p2), DialStatus: 'ANSWER' }); ev('DialEnd', { ...t, ...dest(p1), DialStatus: 'CANCEL' });
  ev('Hangup', { ...p1, Cause: '26' });
  ev('BridgeEnter', bridge(p2)); ev('BridgeEnter', bridge(t));
  wait(75);
  ev('Hangup', p2); ev('Hangup', t);
  assert.equal(out.calls.length, 1);
  const c = out.calls[0];
  assert.deepEqual([c.call_type, c.external_number, c.internal_number, c.waitsec, c.billsec, c.disposition],
    [0, PATIENT, '102', 8, 75, 'ANSWER']);
  assert.equal(c.started_at, '2026-12-16T09:00:00Z');
  assert.deepEqual(out.live.map((e) => e.event + ':' + e.exts.join('+')), ['ring:101', 'ring:101+102', 'ring:102', 'answer:102', 'end:102']);
  assert.deepEqual(out.phones, ['PJSIP/101', 'PJSIP/102']);
});

test('звонок между своими: ни журнала, ни «Звонит» — только строка проверки', () => {
  const { out, ev, wait } = stand();
  const a = phone('101', 'B.1', 'B.1', { Exten: '205' }); const b = phone('205', 'B.2', 'B.1');
  ev('Newchannel', a); ev('Newchannel', b); ev('DialBegin', { ...a, ...dest(b), DialString: '205' });
  wait(3); ev('DialEnd', { ...a, ...dest(b), DialStatus: 'ANSWER' }); ev('BridgeEnter', bridge(b)); ev('BridgeEnter', bridge(a));
  wait(40); ev('Hangup', b); ev('Hangup', a);
  assert.deepEqual(out.calls, []);
  assert.deepEqual(out.live, []);
  assert.deepEqual(out.seen, [{ id: 'B.1', at: '2026-12-16T09:00:00Z', kind: 'internal', from: '101', to: '205', disposition: 'ANSWER', billsec: 40 }]);
});

test('номера сотрудников, дописанные клиникой: мобильный врача и шестизначные внутренние — свои', () => {
  const { out, ev } = stand({ staffNumbers: '+998 90 765-43-21, 600100-600199' });
  const t = trunkIn('C.1', '+998907654321'); const p = phone('101', 'C.2', 'C.1');
  ev('Newchannel', t); ev('Newchannel', p); ev('DialBegin', { ...t, ...dest(p) });
  ev('BridgeEnter', bridge(p)); ev('BridgeEnter', bridge(t)); ev('Hangup', p); ev('Hangup', t);
  const l = phone('600123', 'D.1', 'D.1', { Exten: '600150' }); const l2 = phone('600150', 'D.2', 'D.1');
  ev('Newchannel', l); ev('Newchannel', l2); ev('Hangup', l2); ev('Hangup', l);
  assert.deepEqual(out.calls, []);
  assert.deepEqual(out.live, []);
  assert.deepEqual(out.seen.map((s) => s.kind), ['internal', 'internal']);
});

test('без списка шестизначная трубка неотличима от линии — поэтому её и дописывают', () => {
  const { out, ev } = stand();
  const l = phone('600123', 'D.1', 'D.1', { Exten: PATIENT });
  ev('Newchannel', l); ev('Hangup', l);
  assert.equal(out.seen[0].kind, 'in');
});

test('исходящий: набрали с выходом через 9, станция соединила — номер пациента без девятки', () => {
  const { out, ev, wait } = stand({ outPrefix: '9' });
  const p = phone('103', 'E.1', 'E.1', { Exten: '9' + PATIENT }); const t = chan('PJSIP/ucell-00000002', 'E.2', 'E.1', { Context: 'from-trunk' });
  ev('Newchannel', p); ev('Newchannel', t); ev('DialBegin', { ...p, ...dest(t), DialString: 'ucell/' + PATIENT });
  wait(12); ev('DialEnd', { ...p, ...dest(t), DialStatus: 'ANSWER' }); ev('BridgeEnter', bridge(t)); ev('BridgeEnter', bridge(p));
  wait(30); ev('Hangup', t); ev('Hangup', p);
  const c = out.calls[0];
  assert.deepEqual([c.call_type, c.external_number, c.internal_number, c.waitsec, c.billsec, c.disposition], [1, PATIENT, '103', 12, 30, 'ANSWER']);
});

test('исходящий, которого линия не пустила: «нет линии», а не «без ответа»', () => {
  for (const st of ['CONGESTION', 'CHANUNAVAIL']) {
    const { out, ev } = stand();
    const p = phone('103', 'E.1', 'E.1', { Exten: PATIENT }); const t = chan('PJSIP/ucell-00000002', 'E.2', 'E.1', { Context: 'from-trunk' });
    ev('Newchannel', p); ev('Newchannel', t); ev('DialBegin', { ...p, ...dest(t) }); ev('DialEnd', { ...p, ...dest(t), DialStatus: st });
    ev('Hangup', t); ev('Hangup', p);
    assert.equal(out.calls[0].disposition, st);
  }
});

test('пропущенные: занято, без ответа, звонящий положил сам, трубка не в сети', () => {
  const one = (status, gapSec, callerLeaves = false) => {
    const { out, ev, wait } = stand();
    const t = trunkIn(); const p = phone('101', 'A.2', 'A.1');
    ev('Newchannel', t); ev('Newchannel', p); ev('DialBegin', { ...t, ...dest(p) }); wait(5);
    if (callerLeaves) { ev('Hangup', t); ev('Hangup', p); } else {
      ev('DialEnd', { ...t, ...dest(p), DialStatus: status }); ev('Hangup', p); wait(gapSec); ev('Hangup', t);
    }
    return out.calls[0].disposition;
  };
  assert.equal(one('BUSY', 1), 'BUSY');
  assert.equal(one('NOANSWER', 1), 'NOANSWER');
  assert.equal(one('CHANUNAVAIL', 1), 'NOANSWER');
  assert.equal(one('CANCEL', 0), 'CANCEL');
  assert.equal(one('', 0, true), 'CANCEL');
  // Очередь перестала звонить этой трубке, а пациент ждал ещё минуту — не «отменил».
  assert.equal(one('CANCEL', 60), 'NOANSWER');
});

test('приветствие и меню — не разговор: до людей не дошёл — пропущенный', () => {
  const { out, ev, wait } = stand();
  const t = trunkIn();
  ev('Newchannel', t); ev('Newstate', { ...t, ChannelState: '6' }); wait(25); ev('Hangup', t);
  assert.deepEqual([out.calls[0].disposition, out.calls[0].billsec, out.calls[0].waitsec], ['NOANSWER', 0, 25]);
});

test('очередь через служебные каналы Local: разговор — с настоящей трубкой', () => {
  const { out, ev, wait } = stand();
  const t = trunkIn(); const l1 = chan('Local/101@from-queue-0001;1', 'A.2', 'A.1', { Context: 'from-queue' });
  const l2 = chan('Local/101@from-queue-0001;2', 'A.3', 'A.1', { Context: 'from-queue' }); const p = phone('101', 'A.4', 'A.1');
  ev('Newchannel', t); ev('Newchannel', l1); ev('Newchannel', l2); ev('DialBegin', { ...t, ...dest(l1) }); ev('Newchannel', p); ev('DialBegin', { ...l2, ...dest(p) });
  wait(10); ev('DialEnd', { ...l2, ...dest(p), DialStatus: 'ANSWER' });
  ev('BridgeEnter', bridge(p)); ev('BridgeEnter', bridge(l2)); ev('BridgeEnter', bridge(l1)); ev('BridgeEnter', bridge(t));
  wait(20); for (const c of [p, l2, l1, t]) ev('Hangup', c);
  assert.deepEqual([out.calls.length, out.calls[0].internal_number, out.calls[0].billsec, out.calls[0].disposition], [1, '101', 20, 'ANSWER']);
});

test('перевод: консультация между своими вливается в звонок пациента, второй строки нет', () => {
  const { out, ev, wait } = stand();
  const t = trunkIn(); const p = phone('101', 'A.2', 'A.1');
  ev('Newchannel', t); ev('Newchannel', p); ev('DialBegin', { ...t, ...dest(p) }); ev('BridgeEnter', bridge(p)); ev('BridgeEnter', bridge(t)); wait(20);
  const q = phone('101', 'F.1', 'F.1', { Exten: '205' }); const d = phone('205', 'F.2', 'F.1');
  ev('Newchannel', q); ev('Newchannel', d); ev('BridgeEnter', bridge(d)); ev('BridgeEnter', bridge(q)); wait(10);
  ev('BridgeEnter', { ...bridge(d), Linkedid: 'A.1' }); ev('Hangup', { ...q, Linkedid: 'A.1' }); ev('Hangup', p);
  wait(30); ev('Hangup', { ...d, Linkedid: 'A.1' }); ev('Hangup', t);
  assert.equal(out.calls.length, 1);
  assert.deepEqual([out.calls[0].external_number, out.calls[0].internal_number, out.calls[0].billsec], [PATIENT, '101', 60]);
  assert.deepEqual(out.seen.map((s) => s.kind), ['in']);
});

test('звонок из программы: наш номер канала, оператор не снял — записи нет', () => {
  const s = stand();
  s.a.expect('easymed-1', { ext: '101', number: PATIENT });
  const p = phone('101', 'easymed-1', 'easymed-1');
  s.ev('Newchannel', p); s.ev('Hangup', p);
  assert.deepEqual([s.out.calls, s.out.seen], [[], []]);
  s.a.expect('easymed-2', { ext: '101', number: PATIENT });
  const p2 = phone('101', 'easymed-2', 'easymed-2'); const t = chan('PJSIP/ucell-00000009', 'G.9', 'easymed-2', { Context: 'from-trunk' });
  s.ev('Newchannel', p2); s.ev('Newchannel', t); s.ev('DialBegin', { ...p2, ...dest(t) }); s.ev('BridgeEnter', bridge(t)); s.ev('BridgeEnter', bridge(p2));
  s.wait(9); s.ev('Hangup', t); s.ev('Hangup', p2);
  assert.deepEqual([s.out.calls[0].id, s.out.calls[0].call_type, s.out.calls[0].external_number, s.out.calls[0].internal_number, s.out.calls[0].billsec], ['easymed-2', 1, PATIENT, '101', 9]);
});

test('чужой конец: «Hangup» канала, начала которого не видели, — не пропущенный звонок', () => {
  const { out, ev } = stand();
  ev('Hangup', trunkIn()); ev('BridgeEnter', bridge(phone('101', 'A.2', 'A.1'))); ev('DialEnd', { ...trunkIn(), ...dest(phone('101', 'A.2', 'A.1')), DialStatus: 'BUSY' });
  assert.deepEqual([out.calls, out.seen], [[], []]);
});

test('связь вернулась посреди разговора: звонок узнан по списку каналов и кончается как обычно', () => {
  const { a, out, ev, wait } = stand();
  const low = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));
  a.sync([low({ ...phone('101', 'A.2', 'A.1'), BridgeId: 'b1', Duration: '00:01:00' }), low({ ...trunkIn(), BridgeId: 'b1', Duration: '00:01:10' })]);
  wait(20); ev('Hangup', phone('101', 'A.2', 'A.1')); ev('Hangup', trunkIn());
  const c = out.calls[0];
  assert.deepEqual([c.external_number, c.internal_number, c.disposition, c.waitsec + c.billsec], [PATIENT, '101', 'ANSWER', 90]);
  // Канал исчез, пока связи не было: звонок закрыт, память не копится.
  ev('Newchannel', trunkIn('H.1')); a.sync([]);
  assert.equal(a.groups.size + a.chans.size, 0);
});

test('звонок без конца не живёт вечно', () => {
  const { a, ev, wait, out } = stand();
  ev('Newchannel', trunkIn()); wait(7 * 3600); a.prune();
  assert.deepEqual([a.groups.size, a.chans.size, out.calls.length], [0, 0, 0]);
});

test('скрытый номер: звонок есть, номер пуст', () => {
  const { out, ev } = stand();
  ev('Newchannel', trunkIn('A.1', 'anonymous')); ev('Hangup', trunkIn());
  assert.deepEqual([out.calls.length, out.calls[0].external_number], [1, '']);
});

test('имя канала и список сотрудников разбираются', () => {
  assert.deepEqual(parseChannel('PJSIP/101-0000002a'), { tech: 'PJSIP', peer: '101', local: false });
  assert.deepEqual(parseChannel('SIP/city-line-000001'), { tech: 'SIP', peer: 'city-line', local: false });
  assert.deepEqual(parseChannel('Local/101@from-internal-1;1'), { tech: 'Local', peer: '101', local: true });
  const p = parseStaffNumbers('600100-600199; 90 765 43 21\n201');
  assert.deepEqual(p.bad, []);
  assert.deepEqual(['600100', '600199', '600200', '+998907654321', '907654321', '201', '202', ''].map((n) => p.has(n)), [true, true, false, true, true, true, false, false]);
  assert.deepEqual(parseStaffNumbers('иванов, 200-100, 10-2000, 5').bad, ['иванов', '200-100', '10-2000', '5']);
});
