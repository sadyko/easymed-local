// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — ВОПРОС ПЕРЕАДРЕСАТОРА И ОТВЕТ EASY-MED
// (docs/specs/2026-12-23-lis-two-way-design.md, 2.1–2.2). Чистые функции.
//
//   ZQO^Z01: MSH-3 — модель (как у результатов этого прибора), MSH-4 — LabPC,
//            ZQO-2 — ONE / DAY / NEW, ZQO-3 — номер пробы, как его прислал прибор.
//   ZRO^Z02: MSA|AA|<MSH-10 вопроса>; ZRS-2 FOUND / NONE, ZRS-3 — сколько проб,
//            ZRS-4 — MORE или код причины; ZPT — проба (номер, ФИО компонентами,
//            пол M/F/U, дата YYYYMMDD, материал); ZTS — код поля прибора.
// Тип Z… выбран нарочно: прямой QRY^Q02 прибора остаётся вопросом прибора
// («заказов нет», D4), а Easy-Med до 3.33.0 отвечает на ZQO отказом AR.
import { escapeHl7, hl7Stamp } from './lisproxy-form.js';

export const ZQO_TYPE = 'ZQO^Z01';
export const MODES = Object.freeze(['ONE', 'DAY', 'NEW']);
const SEG = /\r\n|\r|\n/;
const UNESC = { F: '|', S: '^', T: '&', R: '~', E: '\\' };
const unesc = (v) => String(v == null ? '' : v).replace(/\\([FSTRE])\\/g, (_, c) => UNESC[c]);
const line = (v) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim();

/** @returns {{ok:true, app:string, facility:string, controlId:string, mode:string, number:string} | {ok:false, why:string}} */
export function parseZqo(text) {
  const segs = String(text == null ? '' : text).split(SEG).filter(Boolean).map((s) => s.split('|'));
  const msh = segs.find((s) => s[0] === 'MSH');
  if (!msh || String(msh[8] || '').trim() !== ZQO_TYPE) return { ok: false, why: 'не вопрос ' + ZQO_TYPE };
  const zqo = segs.find((s) => s[0] === 'ZQO');
  const mode = zqo ? String(zqo[2] || '').trim().toUpperCase() : '';
  if (!MODES.includes(mode)) return { ok: false, why: 'вид вопроса не ONE / DAY / NEW' };
  return { ok: true, app: unesc(msh[2]).trim(), facility: unesc(msh[3]).trim(), controlId: String(msh[9] || '').trim(), mode, number: unesc(zqo[3]).trim() };
}

/** Фамилия, имя, отчество; все поля пусты — full_name целиком первым компонентом. */
export function nameComponents(p = {}) {
  const parts = [p.last_name, p.first_name, p.middle_name].map(line);
  if (!parts.some(Boolean)) parts[0] = line(p.full_name);
  return parts;
}

const SEX = { male: 'M', female: 'F' };
const ymd = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v == null ? '' : v)); return m ? m[1] + m[2] + m[3] : ''; };

/**
 * @param {{queryId?:string, app?:string, now?:Date, more?:boolean, reason?:string,
 *          samples?:Array<{number:string, patient:object, specimen:string, codes:string[]}>}} o
 * @returns {string} ответ без кадра MLLP; сегменты через CR, CR в конце
 */
export function buildZro({ queryId = '', app = '', now = new Date(), samples = [], more = false, reason = '' } = {}) {
  const out = [
    'MSH|^~\\&|EasyMed||' + escapeHl7(app) + '|LabPC|' + hl7Stamp(now) + '||ZRO^Z02|R' + escapeHl7(queryId) + '|P|2.3.1',
    'MSA|AA|' + escapeHl7(queryId),
  ];
  if (!samples.length) {
    out.push('ZRS|1|NONE|0|' + escapeHl7(reason || 'unknown'));
    return out.join('\r') + '\r';
  }
  out.push('ZRS|1|FOUND|' + samples.length + '|' + (more ? 'MORE' : ''));
  let k = 0;
  samples.forEach((s, i) => {
    const p = s.patient || {};
    out.push(['ZPT', i + 1, escapeHl7(s.number), nameComponents(p).map(escapeHl7).join('^'), SEX[p.gender] || 'U', ymd(p.date_of_birth), escapeHl7(line(s.specimen))].join('|'));
    for (const c of s.codes) out.push(['ZTS', ++k, i + 1, escapeHl7(c)].join('|'));
  });
  return out.join('\r') + '\r';
}
