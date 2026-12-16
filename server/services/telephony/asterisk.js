// ASTERISK_V1 (2026-12-16) — СВОЯ АТС КЛИНИКИ НА ASTERISK: ЛИНИЯ ТЕЛЕФОНИИ.
//
// Владелец: «telephony is local and not cloud version … build on asterisk and
// similar to pbx, isabell or any other».
//
// ЧЕМ ОНА ОТЛИЧАЕТСЯ ОТ ОБЛАЧНЫХ. У Binotel, onlinePBX и «Моих Звонков» есть
// история: раз в полминуты спросили — получили звонки, даже вчерашние. У AMI
// истории нет — станция рассказывает о звонке, только пока он идёт. Поэтому
// главный компьютер держит с ней ПОСТОЯННОЕ соединение, а строка журнала
// появляется, как только положили трубку. Обратная сторона, и о ней сказано на
// экране: звонки, прошедшие, пока главный компьютер был выключен, в журнал не
// попадут.
//
// КТО ДЕРЖИТ СОЕДИНЕНИЕ. Тот же такт, что опрашивает остальных (poller.js):
// каждый проход зовёт syncAsterisk со списком ВКЛЮЧЁННЫХ линий — он поднимает
// недостающие соединения, проверяет живые (Ping) и закрывает лишние (выключили,
// удалили, сменили адрес или пароль). Оборвалось между проходами — одна своя
// попытка через три секунды, дальше — проходы. Второго расписания нет.
import crypto from 'node:crypto';
import { AmiClient, AmiFail, parseAmiAddress } from './ami.js';
import { AsteriskCalls } from './asterisk-calls.js';
import { providerConfig, providerSecrets, recordProviderPoll } from './providers.js';

export const DEFAULT_CONTEXT = 'from-internal';   // так контекст трубок зовётся у FreePBX и Issabel
const RECONNECT_MS = 3_000;
// Сколько ждать мгновенного отказа «трубка не подключена»: он приходит событием
// сразу после команды. Дольше ждать нельзя — дальше идёт живой гудок.
const DIAL_VERDICT_MS = 1_200;
const RING_OPERATOR_MS = 30_000;
const VERDICTS_MAX = 50;
// Сколько последних звонков станции помнить для проверки при настройке. Только в
// памяти: звонки между своими в базу не пишутся вовсе.
const SEEN_MAX = 20;

const sessionsOf = new WeakMap();   // db → Map(номер подключения → соединение)
function sessions(db) {
  let m = sessionsOf.get(db);
  if (!m) { m = new Map(); sessionsOf.set(db, m); }
  return m;
}

function lineOf(row) {
  const cfg = providerConfig(row);
  return {
    id: row.id,
    address: parseAmiAddress(cfg.domain),
    username: String(cfg.user_name || '').trim(),
    secret: String(providerSecrets(row).ami_secret || ''),
    context: String(cfg.context || '').trim() || DEFAULT_CONTEXT,
    outPrefix: String(cfg.out_prefix || '').replace(/\D+/g, ''),
    staffNumbers: String(cfg.staff_numbers || ''),
    shortNumbers: String(cfg.number_format || '') === 'short',
  };
}

// Подпись настроек, от которых зависит соединение: сменилась — соединяемся заново.
function signature(line) {
  const key = line.address ? [line.address.host, line.address.port, line.username, line.secret] : [];
  return crypto.createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

class AsteriskSession {
  constructor(line, { timeouts = {}, now = Date.now } = {}) {
    this.line = line;
    this.sig = signature(line);
    this.timeouts = timeouts;
    this.hooks = {};
    this.client = null;
    this.opening = null;
    this.closed = false;
    this.retry = null;
    this.phones = new Map();     // внутренний номер → техника трубки (PJSIP, SIP…)
    this.verdicts = new Map();   // ActionID набора → OriginateResponse
    this.waiting = new Map();    // ActionID набора → кто ждёт
    this.seen = [];              // последние звонки станции и как они поняты, свежие первыми
    this.calls = new AsteriskCalls({
      now,
      outPrefix: line.outPrefix,
      staffNumbers: line.staffNumbers,
      onSeen: (c) => { this.seen.unshift(c); this.seen.length = Math.min(this.seen.length, SEEN_MAX); },
      onPhone: (ext, tech) => this.phones.set(ext, tech),
      onCall: (c) => this._hook('onCall', c),
      onLive: (e) => this._hook('onLive', e),
    });
  }

  _hook(name, v) {
    const fn = this.hooks[name];
    if (!fn) return;
    try { fn(this.line.id, v); } catch (e) { console.warn('[asterisk] ' + name + ':', e && e.message); }
  }

  get live() { return !!(this.client && this.client.ready); }

  /** Соединение есть и станция отвечает. Бросает AmiFail. */
  async ensure() {
    if (this.live) {
      try { await this.client.request({ Action: 'Ping' }); return; }
      catch { if (this.client) this.client.close(); this.client = null; }
    }
    await this.open();
  }

  open() {
    if (this.opening) return this.opening;
    this.opening = this._open().finally(() => { this.opening = null; });
    return this.opening;
  }

  async _open() {
    const { address, username, secret } = this.line;
    if (!address || !username || !secret) throw new AmiFail('bad_credentials');
    const client = new AmiClient({ ...address, ...this.timeouts,
      onEvent: (m) => this._event(m), onClose: () => this._lost(client) });
    await client.open(username, secret);
    if (this.closed) { client.close(); throw new AmiFail('pbx_offline', 'closed by us'); }
    this.client = client;
    // Только события звонков: остальной поток станции (RTP, журналы) ни к чему.
    await client.request({ Action: 'Events', EventMask: 'call' });
    // Что уже идёт на станции. Права на список (reporting) может не быть — тогда
    // журнал начинается со следующего звонка.
    try { this.calls.sync(await client.requestList({ Action: 'CoreShowChannels' }, 'CoreShowChannelsComplete')); }
    catch (e) { if (!client.ready) throw e; }
  }

  _event(m) {
    if (String(m.event).toLowerCase() === 'originateresponse') {
      const w = this.waiting.get(m.actionid);
      if (w) { w(m); return; }
      // Ответ мог прийти одним куском с «принято» — раньше, чем его начали ждать.
      if (this.verdicts.size >= VERDICTS_MAX) this.verdicts.clear();
      this.verdicts.set(m.actionid, m);
      return;
    }
    this.calls.event(m);
  }

  _lost(client) {
    if (this.client !== client) return;
    this.client = null;
    if (this.closed || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (!this.closed && !this.live) this.open().catch(() => {});   // не вышло — следующий проход скажет причину
    }, this.timeouts.reconnectMs ?? RECONNECT_MS);
    if (this.retry.unref) this.retry.unref();
  }

  /** Отказ в первые мгновения набора или null — станция звонит трубке оператора. */
  verdict(actionId, ms) {
    const early = this.verdicts.get(actionId);
    if (early) { this.verdicts.delete(actionId); return Promise.resolve(early); }
    return new Promise((resolve) => {
      const done = (v) => { clearTimeout(t); this.waiting.delete(actionId); resolve(v); };
      const t = setTimeout(() => done(null), ms);
      this.waiting.set(actionId, done);
    });
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.client) this.client.close();
    this.client = null;
  }
}

function sessionFor(db, row, opts) {
  const line = lineOf(row);
  const all = sessions(db);
  let s = all.get(line.id);
  if (s && s.sig !== signature(line)) { s.close(); all.delete(line.id); s = null; }
  if (!s) { s = new AsteriskSession(line, opts); all.set(line.id, s); }
  // Контекст, вид номера, номера сотрудников меняются без нового соединения.
  s.line = line;
  s.calls.configure(line);
  return s;
}

/**
 * Один проход: соединения всех включённых линий Asterisk живы, остальных — нет.
 * Итог каждой — в last_error её карточки. Никогда не бросает: молчащая станция —
 * причина на плитке, а не остановка телефонии.
 * @param {{onCall: Function, onLive: Function}} hooks  (номер подключения, звонок | событие)
 */
export async function syncAsterisk(db, rows, hooks = {}, opts = {}) {
  const keep = new Set(rows.map((r) => r.id));
  const all = sessions(db);
  for (const [id, s] of [...all]) if (!keep.has(id)) { s.close(); all.delete(id); }
  await Promise.all(rows.map(async (row) => {
    let result;
    try {
      const s = sessionFor(db, row, opts);
      s.hooks = hooks;
      await s.ensure();
      s.calls.prune();
      result = { ok: true };
    } catch (e) {
      result = { ok: false, error: e instanceof AmiFail ? e.reason : 'server_error' };
      if (!(e instanceof AmiFail)) console.warn('[asterisk] line', row.id, e && e.message);
    }
    try { recordProviderPoll(db, row.id, result); } catch { /* карточку удалили посреди прохода */ }
  }));
}

/** Закрыть всё: сервер останавливается или модуль телефонии больше не подключён. */
export function closeAsterisk(db) {
  const all = sessions(db);
  for (const s of all.values()) s.close();
  all.clear();
}

/** Есть ли у клиники живое соединение со своей АТС (панель «Телефон»: откуда «Звонит»). */
export function asteriskLive(db) {
  return [...sessions(db).values()].some((s) => s.live);
}

/** Последние звонки станции и как программа их поняла: { live, calls }. Для проверки при настройке. */
export function asteriskSeen(db, id) {
  const s = sessions(db).get(Number(id));
  return { live: !!(s && s.live), calls: s ? s.seen.map((c) => ({ ...c })) : [] };
}

/** Номер пациента так, как его набирает эта станция: 998901234567 или 901234567, с выходом на линию. */
export function outsideDial(digits, line) {
  let d = String(digits || '').replace(/\D+/g, '');
  if (line.shortNumbers && d.length === 12 && d.startsWith('998')) d = d.slice(3);
  return (line.outPrefix || '') + d;
}

const DEVICE_RE = /^(PJSIP|SIP|IAX2|SCCP|DAHDI)\/[\w.@-]{1,80}$/i;
const CONTEXT_RE = /^[\w.-]{1,80}$/;

// Чем звонить трубке. Прямой канал (PJSIP/101) лучше служебного Local/101@…:
// Local идёт по правилам станции, и при неснятой трубке там отвечает голосовая
// почта — станция сочла бы это ответом оператора и набрала пациента в пустоту.
// Технику трубки знаем из её же звонков, иначе спрашиваем базу станции (у FreePBX
// и Issabel — DEVICE/101/dial), и только потом Local.
async function phoneChannel(s, ext) {
  const seen = s.phones.get(ext);
  if (seen && DEVICE_RE.test(seen + '/' + ext)) return seen + '/' + ext;
  try {
    const [r] = await s.client.requestList({ Action: 'DBGet', Family: 'DEVICE/' + ext, Key: 'dial' }, 'DBGetResponse');
    if (r && DEVICE_RE.test(r.val || '')) return r.val;
  } catch { /* не FreePBX или нет права — ниже */ }
  return 'Local/' + ext + '@' + s.line.context;
}

/**
 * Позвонить: сперва звонит трубка оператора, снял — станция набирает пациента по
 * своим правилам исходящих. Ответ — как у остальных драйверов dial.js.
 */
export async function asteriskDial(db, row, ext, digits, opts = {}) {
  const from = String(ext || '').trim();
  // Слова станции, по которым dial.js пробует следующую трубку (NO_DEVICE).
  const noPhone = { ok: false, reason: 'server_error', comment: 'no registered user' };
  if (!/^\d{1,12}$/.test(from)) return noPhone;
  const s = sessionFor(db, row, opts);
  if (!CONTEXT_RE.test(s.line.context)) return { ok: false, reason: 'server_error', comment: '' };
  const id = 'easymed-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
  try {
    if (!s.live) await s.open();
    const channel = await phoneChannel(s, from);
    // Звонок узнаёт себя по номеру канала, который назначаем мы: первый канал —
    // трубка оператора, и без этого он читался бы как звонок между своими.
    s.calls.expect(id, { ext: from, number: digits });
    const r = await s.client.request({
      Action: 'Originate', Channel: channel, Context: s.line.context, Exten: outsideDial(digits, s.line), Priority: 1,
      // CallerID — номер ОПЕРАТОРА: по нему станция выбирает, каким номером
      // клиники звонить наружу. Номер пациента сюда ставить нельзя — он ушёл бы
      // в линию как номер звонящего.
      CallerID: 'Easy-Med <' + from + '>', Timeout: RING_OPERATOR_MS, Async: 'true', ChannelId: id,
    });
    const v = await s.verdict(r.actionid, opts.verdictMs ?? DIAL_VERDICT_MS);
    if (v && /^failure$/i.test(v.response || '')) {
      s.calls.forget(id);
      // Reason 0 — такой трубки нет в сети; 5 — занята.
      if (String(v.reason) === '0' || String(v.reason) === '') return noPhone;
      return { ok: false, reason: String(v.reason) === '5' ? 'phone_busy' : 'server_error', comment: '' };
    }
    return { ok: true, call_id: id };
  } catch (e) {
    s.calls.forget(id);
    return { ok: false, reason: e instanceof AmiFail ? e.reason : 'server_error', comment: '' };
  }
}
