// ASTERISK_V1 — СТАНЦИЯ ПОНАРОШКУ: говорит по AMI то, что написано в документации
// Asterisk (приветствие, Challenge/Login MD5, Events, Ping, CoreShowChannels,
// DBGet, Originate, ListCommands), и по команде теста рассказывает о звонке теми
// же событиями и в том же порядке, что настоящая.
import net from 'node:net';
import crypto from 'node:crypto';

const CRLF = '\r\n';
const block = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => k + ': ' + v).join(CRLF) + CRLF + CRLF;

/**
 * @param {object} o
 * @param {string} [o.banner]     приветствие (null — молчать)
 * @param {string} [o.user] [o.secret]  кого пускать
 * @param {string[]} [o.denied]   действия, которые этому пользователю запрещены (строчными)
 * @param {Object<string,string>} [o.db]  база станции: 'DEVICE/101/dial' → 'PJSIP/101'
 * @param {(a: object, box: object) => object|null} [o.originate]  чем кончится набор: поля OriginateResponse или null
 * @param {object[]} [o.channels]  ответ CoreShowChannels
 */
export async function fakeAsterisk({ banner = 'Asterisk Call Manager/7.0.3', user = 'easymed', secret = 'pw', denied = [], db = {}, originate = () => null, channels = [] } = {}) {
  const socks = new Set();
  const box = { actions: [], logins: 0, channels, mute: false };
  const server = net.createServer((sock) => {
    socks.add(sock);
    sock.setEncoding('utf8');
    sock.on('error', () => {});
    sock.on('close', () => socks.delete(sock));
    const st = { challenge: '', authed: false, events: false };
    sock.st = st;
    if (banner !== null) sock.write(banner + CRLF);
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf(CRLF + CRLF)) >= 0) {
        const a = {};
        for (const line of buf.slice(0, i).split(CRLF)) { const j = line.indexOf(':'); if (j > 0) a[line.slice(0, j).trim()] = line.slice(j + 1).trim(); }
        buf = buf.slice(i + 4);
        act(sock, st, a);
      }
    });
  });
  function act(sock, st, a) {
    const name = String(a.Action || '').toLowerCase();
    box.actions.push(a);
    if (box.mute) return;
    const ok = (extra = {}) => sock.write(block({ Response: 'Success', ActionID: a.ActionID, ...extra }));
    const err = (Message) => sock.write(block({ Response: 'Error', ActionID: a.ActionID, Message }));
    if (name === 'challenge') { st.challenge = String(crypto.randomInt(1e9)); ok({ Challenge: st.challenge }); return; }
    if (name === 'login') {
      const want = crypto.createHash('md5').update(st.challenge + secret).digest('hex');
      if (a.Username !== user || a.AuthType !== 'MD5' || a.Key !== want) { err('Authentication failed'); return; }
      st.authed = true; box.logins += 1; ok({ Message: 'Authentication accepted' }); return;
    }
    if (!st.authed) { err('Permission denied'); return; }
    if (denied.includes(name)) { err('Permission denied'); return; }
    if (name === 'events') { st.events = a.EventMask !== 'off'; ok({ Events: 'On' }); return; }
    if (name === 'ping') { ok({ Ping: 'Pong', Timestamp: '1.0' }); return; }
    if (name === 'listcommands') {
      const all = { Originate: 'Originate Call.  (Priv: originate,all)', Ping: 'Keepalive command.  (Priv: <none>)', CoreShowChannels: 'List currently active channels.  (Priv: system,reporting,all)' };
      for (const k of Object.keys(all)) if (denied.includes(k.toLowerCase())) delete all[k];
      ok(all); return;
    }
    if (name === 'coreshowchannels') {
      ok({ EventList: 'start', Message: 'Channels will follow' });
      for (const c of box.channels) sock.write(block({ Event: 'CoreShowChannel', ActionID: a.ActionID, ...c }));
      sock.write(block({ Event: 'CoreShowChannelsComplete', ActionID: a.ActionID, EventList: 'Complete', ListItems: box.channels.length }));
      return;
    }
    if (name === 'dbget') {
      const v = db[a.Family + '/' + a.Key];
      if (v === undefined) { err('Database entry not found'); return; }
      ok({ EventList: 'start', Message: 'Result will follow' });
      sock.write(block({ Event: 'DBGetResponse', Family: a.Family, Key: a.Key, Val: v, ActionID: a.ActionID }));
      sock.write(block({ Event: 'DBGetComplete', ActionID: a.ActionID, EventList: 'Complete', ListItems: 1 }));
      return;
    }
    if (name === 'originate') {
      const verdict = originate(a, box);
      // Одним куском, как и бывает: «принято» и сразу отказ.
      let out = block({ Response: 'Success', ActionID: a.ActionID, Message: 'Originate successfully queued' });
      if (verdict) out += block({ Event: 'OriginateResponse', Privilege: 'call,all', ActionID: a.ActionID, Channel: a.Channel, ...verdict });
      sock.write(out);
      return;
    }
    err('Invalid/unknown command: ' + a.Action);
  }
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  box.port = server.address().port;
  box.address = '127.0.0.1:' + box.port;
  /** Событие всем, кто на них подписан. */
  box.emit = (Event, fields = {}) => { for (const s of socks) if (s.st.events) s.write(block({ Event, Privilege: 'call,all', ...fields })); };
  box.drop = () => { for (const s of socks) s.destroy(); };
  box.open = () => socks.size;
  box.close = () => new Promise((r) => { box.drop(); server.close(r); });
  return box;
}

/** Поля снимка канала, как их шлёт Asterisk. */
export const chan = (Channel, Uniqueid, Linkedid, o = {}) => ({
  Channel, ChannelState: '4', ChannelStateDesc: 'Ring', CallerIDNum: '<unknown>', CallerIDName: '<unknown>',
  ConnectedLineNum: '<unknown>', ConnectedLineName: '<unknown>', Language: 'en', AccountCode: '', Context: 'from-internal', Exten: '', Priority: '1',
  Uniqueid, Linkedid, ...o });

/** Тот же снимок с приставкой Dest — для DialBegin/DialEnd. */
export const dest = (c) => Object.fromEntries(Object.entries(c).map(([k, v]) => ['Dest' + k, v]));
