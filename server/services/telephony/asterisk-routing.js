// ASTERISK_V1 (2026-12-16) — СТАТУСЫ ЗВОНКОВ СВОЕЙ АТС И ЧТО ПО НИМ ДЕЛАТЬ.
//
// Владелец: «the statuses can be different from what we have … when we are adding
// a key and password we need to establish the statuses of the calls». Поэтому у
// Asterisk свои строки в таблице «Звонки → заявки» (crm_call_routing), и заводятся
// они в ту же минуту, когда сохраняют подключение: до первого звонка видно, какой
// статус станции к чему приведёт, и это можно поправить.
//
// Начальное значение — то, что клиника уже решила для своей основной линии: там,
// где «без ответа» ведёт в «Перезвонить», оно поведёт туда же и здесь. Двух
// последних статусов у пациента не бывает — линия не дала соединить исходящий, —
// поэтому заявки из них нет. INSERT OR IGNORE: поправленное не переписывается.
//
// Звонков между своими в этой таблице нет намеренно: их не «не создавать заявку»,
// а не записывать вовсе (asterisk-calls.js).
import { readSettingsRow } from './settings.js';

export const ASTERISK_PROVIDER = 'asterisk';
export const ASTERISK_STATUSES = ['ANSWER', 'NOANSWER', 'BUSY', 'CANCEL', 'CONGESTION', 'CHANUNAVAIL'];

/** Завести правила статусов, которых ещё нет. Ради них сохранение подключения не падает. */
export function ensureAsteriskRouting(db) {
  try {
    const row = readSettingsRow(db);
    const main = (row && row.provider) || 'binotel';
    const ruleOf = db.prepare('SELECT action, stage_key FROM crm_call_routing WHERE provider = ? AND disposition = ?');
    const add = db.prepare('INSERT OR IGNORE INTO crm_call_routing (provider, disposition, action, stage_key) VALUES (?, ?, ?, ?)');
    let added = 0;
    for (const status of ASTERISK_STATUSES) {
      const base = ruleOf.get(main, status);
      const create = !!(base && base.action === 'create' && base.stage_key);
      added += add.run(ASTERISK_PROVIDER, status, create ? 'create' : 'ignore', create ? base.stage_key : null).changes;
    }
    return added;
  } catch (e) {
    console.warn('[telephony] asterisk routing not seeded:', e && e.message);
    return 0;
  }
}
