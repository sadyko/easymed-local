// ASTERISK_V1 (2026-12-16) — СОЕДИНЕНИЕ С АТС НА ASTERISK (AMI).
//
// Владелец: «telephony is local and not cloud version. … its build on asterisk
// and similar to pbx, isabell or any other». Станция стоит в самой клинике:
// FreePBX, Issabel, чистый Asterisk — у всех внутри один и тот же Asterisk, и
// разговаривает с ним AMI (Asterisk Manager Interface): TCP-порт 5038, текст
// «Ключ: Значение», пустая строка — конец сообщения. Контракт взят из
// документации Asterisk (docs.asterisk.org, «Latest API → AMI Actions / AMI
// Events»): Challenge, Login, Events, Ping, CoreShowChannels, DBGet, Originate.
//
// Здесь — только протокол: соединиться, войти, спросить, получить ответ и
// отдать события. Что такое звонок, знает asterisk-calls.js; кто держит
// соединение и пишет журнал — asterisk.js.
//
// ПАРОЛЬ ПО СЕТИ НЕ ИДЁТ. Вход — только MD5: АТС даёт случайную строку
// (Challenge), мы отвечаем md5(строка + пароль). Открытым паролем не входим ни
// при каком ответе АТС: иначе чужое устройство на этом адресе получило бы его,
// просто отказав в Challenge.
//
// НЕ НИЖЕ ASTERISK 12. Связку каналов одного звонка (Linkedid), DialBegin/DialEnd
// и BridgeEnter даёт AMI второй версии. Версия стоит в приветствии, поэтому
// старая станция узнаётся до входа и называется своим именем (old_version), а не
// «звонки почему-то не появляются».
import net from 'node:net';
import crypto from 'node:crypto';

export const AMI_PORT = 5038;
const CONNECT_TIMEOUT_MS = 6_000;
const ACTION_TIMEOUT_MS = 6_000;
// Одно сообщение AMI — десятки строк. Мегабайт без единой пустой строки — не
// Asterisk, и копить его в памяти сервера клиники незачем.
const MAX_BUFFER = 1_000_000;

/**
 * Отказ одним словом из общего с другими телефониями семейства:
 *   pbx_offline     — станция не отвечает по этому адресу;
 *   bad_credentials — вход не принят;
 *   no_permission   — вошли, но это действие пользователю не разрешено;
 *   old_version     — Asterisk старше 12;
 *   bad_response    — на порту не Asterisk или ответ не разобрать;
 *   server_error    — станция ответила отказом (comment — её слова).
 */
export class AmiFail extends Error {
  constructor(reason, comment = '') {
    super(reason);
    this.reason = reason;
    this.comment = String(comment || '');
  }
}

/**
 * Адрес АТС: «192.168.1.50», «192.168.1.50:5038», «pbx.local», со случайным
 * http:// или путём (адрес копируют из строки браузера, где открыта панель АТС;
 * порт панели — 80/443/8080… — тогда отбрасывается вместе со схемой).
 * @returns {{host: string, port: number}|null}
 */
export function parseAmiAddress(v) {
  const raw = String(v == null ? '' : v).trim().toLowerCase();
  if (!raw) return null;
  const fromBrowser = /^https?:\/\//.test(raw);
  const s = raw.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '');
  const m = /^([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?::(\d{1,5}))?$/.exec(s);
  if (!m) return null;
  const host = m[1];
  if (host.includes('..')) return null;
  // Похоже на IPv4 — значит, обязан им быть: «192.168.1» и «192.168.1.500» — опечатки.
  if (/^[\d.]+$/.test(host) && net.isIPv4(host) === false) return null;
  const port = m[2] && !fromBrowser ? Number(m[2]) : AMI_PORT;
  if (port < 1 || port > 65535) return null;
  return { host, port };
}

/** Тот же адрес строкой для хранения: порт — только если он не обычный. '' — не адрес. */
export function normalizeAmiAddress(v) {
  const a = parseAmiAddress(v);
  return a ? a.host + (a.port === AMI_PORT ? '' : ':' + a.port) : '';
}

// Имена полей — строчными: в AMI регистр не значим, а ListCommands отвечает
// именами действий на месте имён полей. Повторённое поле — первое значение.
function parseMessage(block) {
  const msg = Object.create(null);
  let any = false;
  for (const line of block.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    if (!key || key in msg) continue;
    msg[key] = line.slice(i + 1).trim();
    any = true;
  }
  return any ? msg : null;
}

// Перевод строки внутри значения — это новая строка протокола, то есть чужая
// команда станции. Такое значение не чистится, а отвергается: имя пользователя
// или контекст с переводом строки — не опечатка.
function encode(fields) {
  let out = '';
  for (const [k, v] of Object.entries(fields)) {
    if (v == null || v === '') continue;
    const s = String(v);
    if (/[\r\n\0]/.test(s) || /[\r\n\0:]/.test(k)) throw new AmiFail('server_error', 'bad value');
    out += k + ': ' + s + '\r\n';
  }
  return out + '\r\n';
}

const DENIED = /permission denied/i;

export class AmiClient {
  constructor({ host, port = AMI_PORT, connectTimeoutMs = CONNECT_TIMEOUT_MS, actionTimeoutMs = ACTION_TIMEOUT_MS, onEvent = null, onClose = null } = {}) {
    this.host = host;
    this.port = port;
    this.connectTimeoutMs = connectTimeoutMs;
    this.actionTimeoutMs = actionTimeoutMs;
    this.onEvent = onEvent;
    this.onClose = onClose;
    this.ready = false;        // вход состоялся, соединение живо
    this.amiVersion = '';
    this._sock = null;
    this._buf = '';
    this._banner = null;       // { resolve, reject } — ждём приветствия
    this._pending = new Map(); // ActionID → ожидание ответа
    this._seq = 0;
    this._dead = null;         // AmiFail, с которым соединение кончилось
  }

  /** Соединиться, проверить приветствие, войти. Бросает AmiFail; соединение при этом закрыто. */
  async open(username, secret) {
    try {
      await this._connect();
      const ch = await this.request({ Action: 'Challenge', AuthType: 'MD5' });
      if (!ch.challenge) throw new AmiFail('bad_response', 'no challenge');
      const key = crypto.createHash('md5').update(ch.challenge + String(secret || ''), 'utf8').digest('hex');
      try {
        await this.request({ Action: 'Login', AuthType: 'MD5', Username: username, Key: key, Events: 'off' });
      } catch (e) {
        // Любой отказ на Login — про вход: «Authentication failed» Asterisk
        // отвечает и на неверный пароль, и на адрес вне permit.
        if (e instanceof AmiFail && e.reason === 'server_error') throw new AmiFail('bad_credentials', e.comment);
        throw e;
      }
      this.ready = true;
      return this;
    } catch (e) {
      const fail = e instanceof AmiFail ? e : new AmiFail('pbx_offline', e && e.message);
      this._finish(fail);
      throw fail;
    }
  }

  _connect() {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: this.host, port: this.port });
      this._sock = sock;
      sock.setNoDelay(true);
      sock.setKeepAlive(true, 30_000);
      sock.setEncoding('utf8');
      // Остановка сервера клиники не ждёт станцию.
      sock.unref();
      const timer = setTimeout(() => {
        // Соединились, но приветствия нет — на порту кто-то другой.
        this._finish(new AmiFail(sock.connecting ? 'pbx_offline' : 'bad_response', 'timeout'));
      }, this.connectTimeoutMs);
      this._banner = {
        resolve: () => { clearTimeout(timer); this._banner = null; resolve(); },
        reject: (e) => { clearTimeout(timer); this._banner = null; reject(e); },
      };
      sock.on('data', (chunk) => this._data(chunk));
      sock.on('error', (e) => this._finish(new AmiFail('pbx_offline', e && e.code)));
      sock.on('close', () => this._finish(new AmiFail('pbx_offline', 'closed')));
    });
  }

  _data(chunk) {
    if (this._dead) return;
    this._buf += chunk;
    if (this._buf.length > MAX_BUFFER) { this._finish(new AmiFail('bad_response', 'too long')); return; }
    if (this._banner) {
      const nl = this._buf.indexOf('\n');
      if (nl < 0) {
        if (this._buf.length > 200) this._finish(new AmiFail('bad_response', 'no banner'));
        return;
      }
      const m = /^Asterisk Call Manager\/(\d+)(?:\.([\d.]+))?/i.exec(this._buf.slice(0, nl).trim());
      if (!m) { this._finish(new AmiFail('bad_response', 'no banner')); return; }
      this.amiVersion = m[1] + (m[2] ? '.' + m[2] : '');
      if (Number(m[1]) < 2) { this._finish(new AmiFail('old_version', 'AMI ' + this.amiVersion)); return; }
      this._buf = this._buf.slice(nl + 1);
      this._banner.resolve();
    }
    for (;;) {
      const m = /\r?\n\r?\n/.exec(this._buf);
      if (!m) return;
      const block = this._buf.slice(0, m.index);
      this._buf = this._buf.slice(m.index + m[0].length);
      const msg = parseMessage(block);
      if (msg) this._message(msg);
      if (this._dead) return;
    }
  }

  _message(msg) {
    const id = msg.actionid || '';
    const wait = id ? this._pending.get(id) : null;
    if (wait && msg.response !== undefined && msg.event === undefined) {
      if (/^error$/i.test(msg.response)) {
        wait.reject(new AmiFail(DENIED.test(msg.message || '') ? 'no_permission' : 'server_error', msg.message || ''));
        return;
      }
      wait.response(msg);
      return;
    }
    if (wait && msg.event !== undefined && wait.event(msg)) return;
    if (msg.event !== undefined && this.onEvent) {
      // Ошибка разбора одного события не должна рвать соединение со станцией.
      try { this.onEvent(msg); } catch (e) { console.warn('[asterisk] event not handled:', msg.event, e && e.message); }
    }
  }

  _ask(fields, { until = null } = {}) {
    if (this._dead) return Promise.reject(this._dead);
    const id = 'em-' + (++this._seq);
    return new Promise((resolve, reject) => {
      const list = [];
      const done = (fn) => (v) => { clearTimeout(timer); this._pending.delete(id); fn(v); };
      const ok = done(resolve);
      const bad = done(reject);
      const timer = setTimeout(() => bad(new AmiFail('pbx_offline', 'no answer')), this.actionTimeoutMs);
      if (timer.unref) timer.unref();
      this._pending.set(id, {
        response: (msg) => { if (!until) ok(msg); },
        reject: bad,
        // События ответа: копятся до завершающего (until); true — событие съедено.
        event: (msg) => {
          if (!until) return false;
          const name = String(msg.event).toLowerCase();
          if (name === until) { ok(list.concat(/complete$/.test(until) ? [] : [msg])); return true; }
          list.push(msg);
          return true;
        },
      });
      try { this._sock.write(encode({ ...fields, ActionID: id })); }
      catch (e) { bad(e instanceof AmiFail ? e : new AmiFail('pbx_offline', e && e.message)); }
    });
  }

  /** Действие → ответ станции (поля строчными). Отказ — AmiFail. */
  request(fields) { return this._ask(fields); }

  /** Действие, на которое станция отвечает событиями, → их список до события `until`. */
  requestList(fields, until) { return this._ask(fields, { until: String(until).toLowerCase() }); }

  close() { this._finish(new AmiFail('pbx_offline', 'closed by us'), { silent: true }); }

  _finish(fail, { silent = false } = {}) {
    if (this._dead) return;
    this._dead = fail;
    const was = this.ready;
    this.ready = false;
    if (this._banner) this._banner.reject(fail);
    for (const w of [...this._pending.values()]) w.reject(fail);
    this._pending.clear();
    this._buf = '';
    if (this._sock) { this._sock.removeAllListeners('data'); this._sock.destroy(); }
    // Об обрыве — только если соединение успело стать рабочим: неудачный вход
    // уже рассказан исключением open().
    if (was && !silent && this.onClose) this.onClose(fail);
  }
}

/**
 * «Проверить подключение»: войти, спросить, что этому пользователю разрешено, и
 * выйти. Никому не звонит. can_dial — есть ли право на Originate: без него журнал
 * идёт, а «Позвонить» откажет, и об этом лучше узнать при настройке.
 */
export async function amiTest({ address, username, secret, timeouts = {} }) {
  const a = parseAmiAddress(address);
  if (!a) return { ok: false, reason: 'bad_credentials' };
  const c = new AmiClient({ ...a, ...timeouts });
  try {
    await c.open(username, secret);
    let canDial = null;
    try { canDial = 'originate' in (await c.request({ Action: 'ListCommands' })); } catch { canDial = null; }
    return { ok: true, can_dial: canDial, ami: c.amiVersion };
  } catch (e) {
    return { ok: false, reason: e instanceof AmiFail ? e.reason : 'server_error' };
  } finally { c.close(); }
}
