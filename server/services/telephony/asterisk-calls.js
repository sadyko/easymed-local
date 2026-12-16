// ASTERISK_V1 (2026-12-16) — ИЗ СОБЫТИЙ СТАНЦИИ — ЗВОНКИ.
//
// Asterisk не присылает «звонок»: он рассказывает о КАНАЛАХ. Входящий на группу
// из пяти трубок — это один канал с линии и пять каналов трубок, и четыре из них
// погаснут без разговора. Сюда приходят события AMI (ami.js), отсюда выходят
// звонки в том же словаре, что у остальных телефоний: входящий или исходящий,
// номер пациента, внутренний номер, сколько ждали, сколько говорили, чем
// кончилось. Ни сети, ни базы здесь нет — поэтому всё проверяется тестом.
//
// ЧТО ДЕРЖИТ КАНАЛЫ ВМЕСТЕ — Linkedid: «номер самого старого канала, связанного
// с этим». Первый канал — тот, с кого звонок начался, и он говорит, куда звонок:
//   • начался с линии (trunk) — входящий, номер пациента — CallerIDNum;
//   • начался с трубки и набран номер от семи цифр — исходящий, номер — Exten;
//   • начался с трубки и набран короткий — между своими: в журнал не идёт.
//
// КАК ОТЛИЧИТЬ ТРУБКУ ОТ ЛИНИИ. Имя канала «PJSIP/101-0000002a»: у трубок
// FreePBX/Issabel между «/» и «-» стоит внутренний номер (2–5 цифр), у линии —
// её имя. Линию, которую назвали числом, выдаёт контекст (from-trunk, from-pstn…).
//
// ЗВОНКИ МЕЖДУ СВОИМИ В CRM НЕ ИДУТ (владелец, 16.12: «internal calls across
// doctors and administrative personnel wont show on the crm»). Свой — любой номер
// из 2–5 цифр и те, что клиника дописала сама: внутренние подлиннее и мобильные
// врачей (parseStaffNumbers). Такой звонок не становится ни строкой журнала, ни
// карточкой, ни «Звонит» на экране. Но он виден в проверке при настройке (onSeen):
// станции называют и собирают звонки по-разному, и понять, верно ли программа
// отличает своих от пациентов, можно только глядя на её же ответ.
//
// КОГДА НАЧАЛСЯ РАЗГОВОР. Не «канал ответил»: автоответчик и очередь тоже
// отвечают. Разговор — когда в мост вошли ДВА настоящих канала (не служебные
// Local/…): человек с линии и человек на трубке. Правило одно для прямого звонка,
// группы, очереди, переадресации и звонка из программы.
const EXT_RE = /^\d{2,5}$/;
const TRUNK_CONTEXT_RE = /^(from-(trunk|pstn|did|dahdi|zaptel|digital|analog|external|outside|gsm|dongle)|ext-did|incoming|inbound)/i;
const INSIDE_CONTEXT_RE = /^from-internal/i;
export const MIN_OUTSIDE_DIGITS = 7;
// Канал, конец которого потерялся (обрыв связи без права на список каналов), не
// живёт вечно: шесть часов — дольше любого разговора с клиникой.
const STALE_MS = 6 * 60 * 60 * 1000;
// Между «перестали звонить трубке» и концом звонка: звонящий положил трубку сам.
const CANCEL_SLACK_MS = 1500;

const digitsOf = (v) => String(v == null ? '' : v).replace(/\D+/g, '');
const isExt = (v) => EXT_RE.test(String(v || ''));

/**
 * Номера сотрудников, дописанные клиникой: «100000-100099, 998901234567».
 * Диапазон — только у внутренних номеров одной длины; телефон сравнивается по
 * последним девяти цифрам, как везде в программе.
 * @returns {{ bad: string[], has: (number: string) => boolean }}  bad — что не разобрали
 */
export function parseStaffNumbers(text) {
  const bad = [];
  const ranges = [];
  const phones = new Set();
  const key = (d) => (d.length >= 9 ? d.slice(-9) : d);
  for (const part of String(text == null ? '' : text).split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const r = /^(\d{2,8})\s*[-–—]\s*(\d{2,8})$/.exec(part);
    if (r && r[1].length === r[2].length && Number(r[1]) <= Number(r[2])) { ranges.push([r[1].length, Number(r[1]), Number(r[2])]); continue; }
    const d = digitsOf(part);
    if (r || !/^\+?[\d\s()-]+$/.test(part) || d.length < 2 || d.length > 15) { bad.push(part); continue; }
    phones.add(key(d));
  }
  return {
    bad,
    has: (number) => {
      const d = digitsOf(number);
      return !!d && (phones.has(key(d)) || ranges.some(([len, a, b]) => d.length === len && Number(d) >= a && Number(d) <= b));
    },
  };
}

/** «PJSIP/101-0000002a» → { tech: 'PJSIP', peer: '101', local: false }; «Local/101@from-internal-1;1» → peer '101', local. */
export function parseChannel(name) {
  const s = String(name || '');
  const slash = s.indexOf('/');
  if (slash < 0) return { tech: '', peer: '', local: false };
  const tech = s.slice(0, slash);
  if (/^local$/i.test(tech)) return { tech, peer: (/^([^@;/]+)/.exec(s.slice(slash + 1)) || ['', ''])[1], local: true };
  // Хвост после последнего «-» — номер канала; имя линии само бывает с дефисом.
  return { tech, peer: s.slice(slash + 1).replace(/-[^-]*$/, ''), local: false };
}

/** Номер для журнала: только цифры (плюс — ведущий). «anonymous», «unknown», <пусто> → ''. */
function outsideNumber(v) {
  const s = String(v || '').trim();
  const d = digitsOf(s);
  return d ? (s.startsWith('+') ? '+' : '') + d : '';
}

export class AsteriskCalls {
  /**
   * @param {object} o
   * @param {(call: object) => void} o.onCall  звонок кончился — строка журнала
   * @param {(ev: object) => void} [o.onLive]  живой звонок: { event: 'ring'|'answer'|'end', … }
   * @param {(ext: string, tech: string) => void} [o.onPhone]  увидели трубку — какой она техники
   * @param {(seen: object) => void} [o.onSeen]  любой законченный звонок и как он понят (проверка при настройке)
   * @param {string} [o.outPrefix]  цифра(ы) выхода на линию: в номер пациента не входит
   * @param {string} [o.staffNumbers]  номера сотрудников сверх коротких (parseStaffNumbers)
   */
  constructor({ onCall, onLive = () => {}, onPhone = () => {}, onSeen = () => {}, outPrefix = '', staffNumbers = '', now = Date.now } = {}) {
    this.onCall = onCall;
    this.onLive = onLive;
    this.onPhone = onPhone;
    this.onSeen = onSeen;
    this.now = now;
    this.configure({ outPrefix, staffNumbers });
    this.groups = new Map();   // Linkedid → звонок
    this.chans = new Map();    // Uniqueid → канал
    this.trunks = new Set();   // имена линий, узнанных по контексту
  }

  /** Настройки, которые клиника меняет на ходу: соединение и идущие звонки остаются. */
  configure({ outPrefix = '', staffNumbers = '' } = {}) {
    this.outPrefix = digitsOf(outPrefix);
    this.staff = parseStaffNumbers(staffNumbers);
  }

  // Свой: короткий внутренний номер или дописанный клиникой.
  _isStaff(v) {
    const s = String(v || '');
    return isExt(s) || (/^\+?\d+$/.test(s) && this.staff.has(s));
  }

  /** Событие AMI (ami.js: имена полей строчными). Незнакомые — мимо. */
  event(m) {
    switch (String(m.event || '').toLowerCase()) {
      case 'newchannel': this._touch(m); break;
      case 'newcallerid': this._callerId(m); break;
      case 'dialbegin': this._dialBegin(m); break;
      case 'dialend': this._dialEnd(m); break;
      case 'bridgeenter': this._bridgeEnter(m); break;
      case 'hangup': this._hangup(m); break;
      default:
    }
  }

  /** Звонок, который начала сама программа (asterisk.js asteriskDial): каналы придут с этим Linkedid. */
  expect(id, { ext, number }) {
    const g = this._newGroup(id);
    Object.assign(g, { dir: 'out', ours: true, ext: String(ext), external: outsideNumber(number) });
    return g;
  }

  /** Станция наш звонок не начала — забыть его, в журнал он не идёт. */
  forget(id) {
    const g = this.groups.get(id);
    if (g && !g.chans.size) this.groups.delete(id);
  }

  /**
   * Список каналов станции (CoreShowChannels) после соединения: разговоры, которые
   * уже шли, и звонки, кончившиеся, пока связи не было.
   */
  sync(list) {
    const alive = new Set(list.map((m) => m.uniqueid).filter(Boolean));
    for (const uid of [...this.chans.keys()]) if (!alive.has(uid)) this._drop(uid);
    // Сначала первые каналы звонков: по ним определяется, куда звонок.
    const order = list.slice().sort((a, b) => Number(b.uniqueid === b.linkedid) - Number(a.uniqueid === a.linkedid));
    for (const m of order) {
      if (!m.uniqueid || this.chans.has(m.uniqueid)) continue;
      const [h, mi, s] = String(m.duration || '').split(':').map(Number);
      const age = Number.isFinite(h * 3600 + mi * 60 + s) ? (h * 3600 + mi * 60 + s) * 1000 : 0;
      this._touch(m, this.now() - age);
      if (m.bridgeid) this._bridged(this.chans.get(m.uniqueid), this.now() - age);
    }
  }

  /** Раз в проход: звонки, конец которых потерялся, не копятся. */
  prune() {
    const t = this.now();
    for (const g of [...this.groups.values()]) {
      if (t - g.startedAt < STALE_MS) continue;
      for (const uid of g.chans) this.chans.delete(uid);
      this.groups.delete(g.id);
    }
  }

  // ---------------------------------------------------------------------

  _newGroup(id, at = this.now()) {
    const g = { id, startedAt: at, dir: null, ours: false, external: '', ext: '', dialed: '', chans: new Set(), first: null,
      ringing: new Set(), lastRung: '', answeredBy: '', inBridge: new Set(), answeredAt: null,
      outside: false, statuses: new Set(), cancelAt: null, liveShown: false };
    this.groups.set(id, g);
    return g;
  }

  // Канал, о котором говорит событие. Станция сменила ему Linkedid (перевод
  // звонка, перехват) — переносим. Незнакомый канал — null, и это не мелочь:
  // «Hangup» канала, начала которого мы не видели, иначе записался бы
  // пропущенным звонком.
  _find(m) {
    const c = this.chans.get(m.uniqueid);
    if (!c) return null;
    if (m.linkedid && c.group.id !== m.linkedid) this._move(c, m.linkedid);
    return c;
  }

  // Новый канал (Newchannel или список каналов).
  _touch(m, at) {
    const uid = m.uniqueid;
    if (!uid) return null;
    if (this.chans.has(uid)) return this._find(m);
    const link = m.linkedid || uid;
    const p = parseChannel(m.channel);
    const context = String(m.context || '');
    const fromTrunk = TRUNK_CONTEXT_RE.test(context);
    if (fromTrunk && p.peer && !p.local) this.trunks.add(p.tech + '/' + p.peer);
    const trunk = this.trunks.has(p.tech + '/' + p.peer);
    const c = { uid, ...p, ext: this._isStaff(p.peer) && !trunk ? p.peer : '', group: null };
    const g = this.groups.get(link) || this._newGroup(link, at);
    this.chans.set(uid, c);
    c.group = g;
    g.chans.add(uid);
    if (c.ext && !c.local) this.onPhone(c.ext, c.tech);
    if (!g.first) { g.first = uid; if (!g.ours) this._direction(g, c, m, context, fromTrunk); } else this._joined(g, c);
    return c;
  }

  _direction(g, c, m, context, fromTrunk) {
    // Трубка, у которой имя не номер («SIP/registratura»): номер — в CallerIDNum.
    const insideContext = !fromTrunk && INSIDE_CONTEXT_RE.test(context);
    if (!c.ext && insideContext && !c.local && this._isStaff(m.calleridnum)) c.ext = m.calleridnum;
    g.dialed = String(m.exten || '');
    const inside = !fromTrunk && (!!c.ext || (c.local && insideContext));
    if (!inside) {
      g.dir = 'in';
      g.external = outsideNumber(m.calleridnum);
      return;
    }
    g.ext = c.ext || (this._isStaff(m.calleridnum) ? m.calleridnum : '');
    const dialed = digitsOf(m.exten);
    const number = this._withoutPrefix(dialed);
    if (number.length >= MIN_OUTSIDE_DIGITS) { g.dir = 'out'; g.external = number; }
    // Начал чужой сервис (Local/…) — кому звонят, ещё не видно: скажет линия.
    else if (c.local || !dialed) g.dir = null;
    else g.dir = 'internal';
  }

  _withoutPrefix(d) {
    const p = this.outPrefix;
    return p && d.startsWith(p) && d.length - p.length >= 9 ? d.slice(p.length) : d;
  }

  _joined(g, c) {
    if (c.local) return;
    if (c.ext) {
      if (g.dir === 'in' && !g.answeredAt) {
        g.ringing.add(c.ext);
        g.lastRung = c.ext;
        this._live(g, 'ring');
      }
      if (g.dir === null && !g.ext) g.ext = c.ext;
      return;
    }
    // Линия в звонке, начатом изнутри: звонок вышел наружу.
    g.outside = true;
    if (g.dir === 'out') this._live(g, 'ring');
  }

  _callerId(m) {
    const c = this._find(m);
    if (!c) return;
    // Номер звонящего линия иногда узнаёт мгновением позже самого канала.
    const g = c.group;
    if (g.dir === 'in' && g.first === c.uid && !g.external) g.external = outsideNumber(m.calleridnum);
  }

  _dialBegin(m) {
    this._find(m);
    const dest = this._dest(m);
    if (!dest || dest.local) return;
    const g = dest.group;
    // «SIP/registratura»: внутренний номер вызываемой трубки станция называет здесь.
    if (!dest.ext && g.dir === 'in' && this._isStaff(m.destcalleridnum) && !TRUNK_CONTEXT_RE.test(m.destcontext || '')) {
      dest.ext = m.destcalleridnum;
      g.ringing.add(dest.ext);
      g.lastRung = dest.ext;
      g.outside = false;
      this._live(g, 'ring');
    }
    if (dest.ext) return;
    g.outside = true;
    if (g.dir === null) {
      const n = [m.destcalleridnum, ...String(m.dialstring || '').split(/[^\d+]+/)].map(digitsOf)
        .map((x) => this._withoutPrefix(x)).find((x) => x.length >= MIN_OUTSIDE_DIGITS);
      if (n) { g.dir = 'out'; g.external = n; this._live(g, 'ring'); }
    }
  }

  _dest(m) {
    return this._find({ uniqueid: m.destuniqueid, linkedid: m.destlinkedid });
  }

  _dialEnd(m) {
    const dest = this._dest(m);
    if (!dest || dest.local) return;
    const g = dest.group;
    const st = String(m.dialstatus || '').toUpperCase();
    if (!st || st === 'ANSWER' || (g.dir === 'in') !== !!dest.ext) return;
    // CANCEL станция пишет и трубкам очереди, которым перестала звонить; что трубку
    // положил звонящий, видно лишь по тому, что звонок тут же и кончился (_disposition).
    if (st === 'CANCEL') g.cancelAt = this.now(); else g.statuses.add(st);
  }

  _bridgeEnter(m) {
    const c = this._find(m);
    if (c) this._bridged(c, this.now());
  }

  _bridged(c, at) {
    if (!c || c.local) return;
    const g = c.group;
    g.inBridge.add(c.uid);
    if (c.ext && !g.answeredBy) g.answeredBy = c.ext;
    if (!g.answeredAt && g.inBridge.size >= 2) {
      g.answeredAt = at;
      g.ringing.clear();
      this._live(g, 'answer');
    }
  }

  _hangup(m) {
    if (this._find(m)) this._drop(m.uniqueid);
  }

  _drop(uid) {
    const c = this.chans.get(uid);
    if (!c) return;
    const g = c.group;
    this.chans.delete(uid);
    g.chans.delete(uid);
    // Звонящий положил трубку, пока у нас звонило, — «отменён», а не «без ответа».
    if (uid === g.first && g.dir === 'in' && g.ringing.size) g.cancelAt = this.now();
    if (c.ext && g.ringing.delete(c.ext) && g.ringing.size && !g.answeredAt) this._live(g, 'ring');
    if (!g.chans.size) this._finish(g);
  }

  // Станция соединила два звонка в один: канал переходит под Linkedid старшего.
  _move(c, link) {
    const from = c.group;
    const to = this.groups.get(link) || this._newGroup(link, from.startedAt);
    from.chans.delete(c.uid);
    to.chans.add(c.uid);
    c.group = to;
    if (!to.first) to.first = c.uid;
    if (from.inBridge.delete(c.uid)) to.inBridge.add(c.uid);
    const real = (g) => g.dir === 'in' || g.dir === 'out';
    // Два настоящих звонка, соединённых в один (пациент + звонок наружу), — две
    // строки журнала; всё остальное дальше живёт в старшем.
    from.merged = !(real(from) && real(to));
    if (real(from) && !real(to)) {
      // Пациент пришёл в звонок, который начинался между своими: в журнал идёт он.
      for (const k of ['startedAt', 'dir', 'ours', 'external', 'ext', 'lastRung', 'answeredBy', 'answeredAt', 'outside', 'liveShown']) to[k] = from[k];
      to.liveId = from.liveId || from.id;
      to.statuses = from.statuses;
      from.dir = 'internal';
    }
    if (!from.chans.size) this._finish(from);
  }

  _live(g, event) {
    if (!this._isPatient(g)) return;
    if (event === 'ring' && g.answeredAt) return;
    if (event === 'end' && !g.liveShown) return;
    g.liveShown = event !== 'end';
    // Входящий группе звонит сразу у нескольких: одна трубка — она и есть callee,
    // несколько — callee пуст, а список едет в exts (live.js, панель «Телефон»).
    const exts = g.dir === 'out' ? [g.ext] : g.answeredAt ? [g.answeredBy] : [...g.ringing];
    const list = exts.filter(Boolean);
    const own = list.length === 1 ? list[0] : '';
    this.onLive({ id: g.liveId || g.id, event, direction: g.dir, caller: g.dir === 'in' ? g.external : own, callee: g.dir === 'in' ? own : g.external,
      exts: list, answered: !!g.answeredAt, at: new Date(this.now()).toISOString().replace(/\.\d{3}Z$/, 'Z') });
  }

  // Звонок с человеком снаружи, который не сотрудник: только он и идёт в CRM.
  _isPatient(g) {
    return (g.dir === 'in' || g.dir === 'out') && !this._isStaff(g.external);
  }

  _finish(g) {
    this.groups.delete(g.id);
    this._live(g, 'end');
    // Звонок из программы, до пациента не дошедший: оператор не снял свою трубку.
    if (g.ours && !g.outside) return;
    // Хвост переведённого звонка: его каналы ушли в другой, сам он — не звонок.
    if (g.merged) return;
    const end = this.now();
    const sec = (a, b) => Math.max(0, Math.round((b - a) / 1000));
    const internal = g.dir === 'out' ? g.ext : g.dir === 'in' ? (g.answeredBy || g.lastRung) : g.ext;
    const call = {
      id: g.liveId || g.id,
      started_at: new Date(g.startedAt).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      call_type: g.dir === 'out' ? 1 : 0,
      external_number: g.external,
      internal_number: internal,
      waitsec: sec(g.startedAt, g.answeredAt || end),
      billsec: g.answeredAt ? sec(g.answeredAt, end) : 0,
      disposition: this._disposition(g, end),
      statuses: [...g.statuses],
    };
    const patient = this._isPatient(g);
    // «Кто → кому» словами станции: у своих второй номер — набранный.
    const other = g.external || g.dialed;
    this.onSeen({ id: call.id, at: call.started_at, kind: patient ? g.dir : g.dir === null ? 'unknown' : 'internal',
      from: g.dir === 'in' ? other : internal, to: g.dir === 'in' ? internal : other,
      disposition: call.disposition, billsec: call.billsec });
    if (patient) this.onCall(call);
  }

  // Словарь журнала — общий: ANSWER | BUSY | CANCEL | NOANSWER, у исходящего ещё
  // CONGESTION и CHANUNAVAIL (линия не дала соединить: пациенту не звонили). «Нет
  // связи с трубкой» у входящего — «без ответа»: для пациента это пропущенный
  // звонок, и заявка «Перезвонить» обязана появиться.
  _disposition(g, end) {
    if (g.answeredAt) return 'ANSWER';
    if (g.cancelAt !== null && end - g.cancelAt <= CANCEL_SLACK_MS) return 'CANCEL';
    const only = g.statuses.size === 1 ? [...g.statuses][0] : '';
    if (only === 'BUSY') return 'BUSY';
    return g.dir === 'out' && (only === 'CONGESTION' || only === 'CHANUNAVAIL') ? only : 'NOANSWER';
  }
}
