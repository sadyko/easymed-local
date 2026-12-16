import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { telephonySettingsGet, telephonySettingsSave, telephonyTest, telephonyRecentCalls, telephonyDispositions, RpcError,
         telephonyProvidersList, telephonyProviderSave, telephonyProviderDelete, telephonyProviderTest,
         telephonyDial, crmLeadCalls, telephonyCallRecording } from './telephony.js';
import { getRpc } from './index.js';
import { SELLABLE_MODULES } from './licence.js';

// The test users exist as ROWS, not just objects: updated_by is a real FK
// (mig 076), and a session can never carry an id that users doesn't hold.
const fresh = () => {
  const db = openDb(':memory:');
  migrate(db);
  const ins = db.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?,?,?,?)');
  ins.run(1, 'adm', 'x', 'admin');
  ins.run(2, 'docadm', 'x', 'doctor');
  ins.run(3, 'reg', 'x', 'registrar');
  return db;
};
const admin = { id: 1, role: 'admin' };
// ADMIN_DOCTOR_V1's shape: primary role doctor, admin as an extra — must pass
// every guard here exactly like a plain admin.
const doctorAdmin = { id: 2, role: 'doctor', extra_roles: ['admin'] };
const registrar = { id: 3, role: 'registrar' };

test('every RPC in the section is admin-only, counting extra roles', async () => {
  const db = fresh();
  for (const fn of [telephonySettingsGet, telephonyRecentCalls, telephonyDispositions]) {
    assert.throws(() => fn(db, {}, registrar), (e) => e instanceof RpcError && e.status === 403);
    fn(db, {}, doctorAdmin);   // must not throw
  }
  assert.throws(() => telephonySettingsSave(db, {}, registrar), (e) => e.status === 403);
  await assert.rejects(() => telephonyTest(db, {}, registrar), (e) => e.status === 403);
});

test('get: the secret never crosses the RPC boundary', () => {
  const db = fresh();
  telephonySettingsSave(db, { api_key: 'k', api_secret: 'super-secret' }, admin);
  const out = telephonySettingsGet(db, {}, admin);
  assert.equal(out.api_secret_set, true);
  assert.ok(!JSON.stringify(out).includes('super-secret'));
});

test('save: validation errors surface as 400 RpcError, not 500s', () => {
  const db = fresh();
  assert.throws(
    () => telephonySettingsSave(db, { enabled: true }, admin),   // no credentials yet
    (e) => e instanceof RpcError && e.status === 400,
  );
});

test('save: records who saved', () => {
  const db = fresh();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (7, 'a', 'x', 'admin')").run();
  telephonySettingsSave(db, { api_key: 'k' }, { id: 7, role: 'admin' });
  assert.equal(db.prepare('SELECT updated_by FROM telephony_settings').get().updated_by, 7);
});

test('telephony_test: proves the typed pair before it is saved, falls back to the saved one', async () => {
  const db = fresh();
  telephonySettingsSave(db, { api_key: 'saved-k', api_secret: 'saved-s' }, admin);

  const seen = [];
  const binotelCallImpl = async (method, params, { key, secret }) => {
    seen.push({ method, key, secret });
    return { ok: true, data: { status: 'success' } };
  };
  // Typed credentials win…
  let r = await telephonyTest(db, { api_key: 'typed-k', api_secret: 'typed-s' }, admin, { binotelCallImpl });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(seen[0], { method: 'stats/all-incoming-calls-since', key: 'typed-k', secret: 'typed-s' });
  // …and empty fields mean "test what is saved" (the masked field posts '').
  r = await telephonyTest(db, { api_key: '', api_secret: '' }, admin, { binotelCallImpl });
  assert.deepEqual(seen[1], { method: 'stats/all-incoming-calls-since', key: 'saved-k', secret: 'saved-s' });
});

test('telephony_test: every failure reason carries a human Russian sentence', async () => {
  const db = fresh();
  telephonySettingsSave(db, { api_key: 'k', api_secret: 's' }, admin);
  for (const reason of ['bad_credentials', 'offline', 'server_error', 'bad_response']) {
    const r = await telephonyTest(db, {}, admin, { binotelCallImpl: async () => ({ ok: false, reason }) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, reason);
    assert.match(r.message, /[А-Яа-я]/, 'the screen shows message verbatim — it must be Russian');
  }
  // No credentials anywhere → an honest bad_credentials without a network call.
  const db2 = fresh();
  const r = await telephonyTest(db2, {}, admin, { binotelCallImpl: async () => { throw new Error('must not be called'); } });
  assert.equal(r.reason, 'bad_credentials');
});

test('recent calls: last 20 by time, patient name joined, raw kept server-side', () => {
  const db = fresh();
  const pid = db.prepare("INSERT INTO patients (full_name, phone) VALUES ('Иванов Иван', '+998 90 961 00 04')").run().lastInsertRowid;
  const ins = db.prepare(`INSERT INTO calls (general_call_id, started_at, patient_id, raw)
                          VALUES (@id, @t, @p, '{"secretish":"diagnostics"}')`);
  for (let i = 0; i < 25; i++) {
    ins.run({ id: 'GC-' + i, t: `2026-08-23T10:${String(i).padStart(2, '0')}:00Z`, p: i === 24 ? pid : null });
  }
  const rows = telephonyRecentCalls(db, {}, admin);
  assert.equal(rows.length, 20);
  assert.equal(rows[0].general_call_id, 'GC-24', 'newest first');
  assert.equal(rows[0].patient_name, 'Иванов Иван');
  assert.ok(!JSON.stringify(rows).includes('secretish'), 'raw is diagnostics, not a browser payload');
});

// --------------------------------------------------------------------------
// TELEPHONY_ROUTING_V1 — telephony_dispositions
// (docs/plans/2026-08-24-telephony-owns-its-routing.md, task 3)
// --------------------------------------------------------------------------

// A call row with nothing but what the table demands: the disposition is the
// only field these tests are about.
const call = (db, id, disposition, startedAt) => db.prepare(
  'INSERT INTO calls (general_call_id, started_at, disposition) VALUES (?,?,?)',
).run(id, startedAt, disposition);

const byCode = (rows) => Object.fromEntries(rows.map((r) => [r.disposition, r]));

test('dispositions — OBSERVED only: what the clinic’s own PBX sent, with counts, even with no rules at all', () => {
  const db = fresh();
  // No routing table at all — the honest floor of this feature: Binotel has no
  // "list every disposition" endpoint, so the calls table has to be able to
  // answer «what statuses do we get?» entirely on its own.
  db.prepare('DELETE FROM crm_call_routing').run();
  call(db, 'GC-1', 'ANSWER',   '2026-08-20T10:00:00Z');
  call(db, 'GC-2', 'ANSWER',   '2026-08-24T11:30:00Z');
  call(db, 'GC-3', 'ANSWER',   '2026-08-22T09:00:00Z');
  call(db, 'GC-4', 'NOANSWER', '2026-08-21T08:00:00Z');
  // Empty disposition: a call recorded before it ended. Not an outcome, and a
  // rule for it could never be saved (DISPOSITION_RE forbids an empty key).
  call(db, 'GC-5', '',         '2026-08-23T08:00:00Z');

  const rows = telephonyDispositions(db, {}, admin);
  assert.deepEqual(rows.map((r) => r.disposition), ['ANSWER', 'NOANSWER'], 'busiest first, empty one absent');
  assert.deepEqual(rows[0], {
    disposition: 'ANSWER', seen_count: 3, last_seen_at: '2026-08-24T11:30:00Z',
    documented: false, action: 'ignore', stage_key: null,
  }, 'no rule row = nothing is created from it, exactly what leadFromCall does');
  assert.equal(rows[1].seen_count, 1);
});

test('dispositions — DOCUMENTED only: the vendor list is offered before a single call arrives', () => {
  const db = fresh();
  const rows = telephonyDispositions(db, {}, admin);
  // Migration 077 seeds Binotel's published vocabulary. Its whole point is
  // that a rule can be set for an outcome BEFORE it happens for the first
  // time — so an install with no call history is not an empty screen.
  // MOIZVONKI_V2 (мигр. 247) — у «Моих Звонков» свои строки; без provider
  // список — по основному провайдеру клиники (Binotel), его строки и считаем.
  assert.equal(rows.length, db.prepare("SELECT COUNT(*) AS n FROM crm_call_routing WHERE provider = 'binotel'").get().n);
  // Строки вендора заводит сохранение провайдера «Мои Звонки» (moizvonki-routing.js).
  telephonyProviderSave(db, { kind: 'moizvonki', config: { domain: 'clinic.moizvonki.ru', user_name: 'a@b.uz' }, secret: { api_key: 'TESTONLY' } }, admin);
  const mz = telephonyDispositions(db, { provider: 'moizvonki' }, admin);
  const mzRules = mz.filter((r) => r.documented);
  assert.deepEqual(mzRules.map((r) => [r.disposition, r.action, r.stage_key]), [['ANSWER', 'create', 'in_process'], ['NOANSWER', 'create', 'recall']]);
  assert.ok(rows.every((r) => r.documented && r.seen_count === 0 && r.last_seen_at === null));
  const m = byCode(rows);
  assert.equal(m.ANSWER.action, 'create');
  assert.equal(m.ANSWER.stage_key, 'in_process', 'the seeded rule travels with its row — one call, not two');
  assert.equal(m.NOANSWER.stage_key, 'recall');
  assert.deepEqual(m.ONLINE, {
    disposition: 'ONLINE', seen_count: 0, last_seen_at: null,
    documented: true, action: 'ignore', stage_key: null,
  });
  // Nothing seen yet, so the order is alphabetical — stable between loads,
  // because a list that reshuffles itself reads as broken.
  assert.deepEqual(rows.map((r) => r.disposition).slice(0, 3), ['ANSWER', 'BUSY', 'CANCEL']);
});

test('dispositions — BOTH: one row per outcome, casing folded, rule attached', () => {
  const db = fresh();
  call(db, 'GC-1', 'ANSWER', '2026-08-20T10:00:00Z');
  // Lower case from a hand-fixed row or a future webhook shape. leadFromCall
  // uppercases before it looks the rule up, so this is the SAME rule — two
  // rows here would offer the owner a second one that can never fire.
  call(db, 'GC-2', 'answer', '2026-08-24T12:00:00Z');
  call(db, 'GC-3', ' NoAnswer ', '2026-08-21T10:00:00Z');

  const rows = telephonyDispositions(db, {}, admin);
  const m = byCode(rows);
  assert.equal(rows.filter((r) => r.disposition === 'ANSWER').length, 1);
  assert.deepEqual(m.ANSWER, {
    disposition: 'ANSWER', seen_count: 2, last_seen_at: '2026-08-24T12:00:00Z',
    documented: true, action: 'create', stage_key: 'in_process',
  });
  assert.equal(m.NOANSWER.seen_count, 1);
  // Seen outcomes sort above the documented-but-unseen rest.
  assert.deepEqual(rows.map((r) => r.disposition).slice(0, 2), ['ANSWER', 'NOANSWER']);
  assert.equal(rows[2].seen_count, 0);
});

test('dispositions — an outcome Binotel invented after the install: present, unruled, ignored', () => {
  const db = fresh();
  // The failure this whole RPC exists to prevent: a disposition arrives, no
  // rule matches, leadFromCall stays silent — and the owner never finds out
  // there is a rule missing. Now it shows up on the next load.
  call(db, 'GC-1', 'WHATSAPP-IN', '2026-08-24T10:00:00Z');
  call(db, 'GC-2', 'WHATSAPP-IN', '2026-08-24T10:05:00Z');

  const rows = telephonyDispositions(db, {}, admin);
  const row = byCode(rows)['WHATSAPP-IN'];
  assert.deepEqual(row, {
    disposition: 'WHATSAPP-IN', seen_count: 2, last_seen_at: '2026-08-24T10:05:00Z',
    documented: false, action: 'ignore', stage_key: null,
  }, 'documented:false is the «нет правила» flag — the card badges this row «новое»');
  assert.equal(rows[0].disposition, 'WHATSAPP-IN', 'the only outcome this clinic actually gets goes first');
  // The seeded vocabulary is still all there beside it — discovering a new
  // outcome must not hide the ones a rule can be set for in advance.
  assert.ok(rows.length > 2 && rows.slice(1).every((r) => r.documented));
});

test('registered in the RPC registry under the planned names', () => {
  for (const name of ['telephony_settings_get', 'telephony_settings_save', 'telephony_test',
                      'telephony_recent_calls', 'telephony_dispositions',
                      'telephony_providers_list', 'telephony_provider_save', 'telephony_provider_delete', 'telephony_provider_test']) {
    assert.equal(typeof getRpc(name), 'function', name);
  }
});

test("'callcenter' is sellable — the locked-module screen's request must not 400", () => {
  // The telephony tile gates on the callcenter module; a locked clinic asks
  // for it through module_request, which validates against this exact set.
  assert.ok(SELLABLE_MODULES.has('callcenter'));
});

// ---------------------------------------------------------------------------
// CALLCENTER_OPERATOR_V1 — ЗВОНОК, ЖУРНАЛ И ЗАПИСЬ СПРАШИВАЮТ МАТРИЦУ ПРАВ.
// ---------------------------------------------------------------------------
// Списки DIAL_ROLES / CALL_LOG_ROLES остались в коде, но перестали быть
// решением: теперь это ПРЕЖНЕЕ ПОВЕДЕНИЕ для ролей, у которых ключа ещё нет
// (правило перехода grants.js). Проверяются все три случая, потому что
// ошибиться можно в каждом: выдать галочкой, отнять галочкой и не тронуть того,
// кому никто ничего не настраивал.
function setGrants(db, role, grants) {
  const row = db.prepare('SELECT permissions FROM role_permissions WHERE role = ?').get(role);
  const perms = row && row.permissions ? JSON.parse(row.permissions) : { sections: [], levels: {} };
  perms.grants = { ...(perms.grants || {}), ...grants };
  if (row) db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run(JSON.stringify(perms), role);
  else db.prepare('INSERT INTO role_permissions (role, permissions) VALUES (?, ?)').run(role, JSON.stringify(perms));
}
// Ворота прав отвечают 403 и адресом, где право выдают; отказ САМОЙ телефонии —
// 400 («нет линии»). Различать обязательно: иначе «пустил» не отличить от
// «не пустил».
const deniedByGrants = (e) => e.status === 403 && /Настройки → Роли/.test(e.message);

test('матрица решает, кто звонит: своя роль клиники — по галочке, медсестра — нет, ненастроенная регистратура — как раньше', async () => {
  const db = fresh();
  const ins = db.prepare('INSERT INTO users (id, username, password_hash, role, custom_role_code) VALUES (?,?,?,?,?)');
  ins.run(4, 'nurse1', 'x', 'nurse', null);
  ins.run(5, 'op', 'x', 'nurse', 'operator');
  const nurse = { id: 4, role: 'nurse', extra_roles: [] };
  // CUSTOM_ROLES_V1 — своя роль клиники на основе медсестры: списком ролей в
  // коде ей телефон было не выдать НИКАК, галочкой — можно.
  const custom = { id: 5, role: 'nurse', extra_roles: [], custom_role_code: 'operator' };
  setGrants(db, 'operator', { 'crm.dial': 'edit', 'crm.calls': 'view' });

  // Медсестра не звонит и журнала не видит — как и до матрицы.
  await assert.rejects(() => telephonyDial(db, { phone: '+998901112233' }, nurse), deniedByGrants);
  assert.throws(() => crmLeadCalls(db, { phone: '+998901112233' }, nurse), deniedByGrants);

  // Своя роль с галочкой звонит: ворота прав пропустили, отказала телефония
  // (линии в тесте нет) — и это 400, а не 403.
  await assert.rejects(() => telephonyDial(db, { phone: '+998901112233' }, custom), (e) => e.status === 400);
  assert.deepEqual(crmLeadCalls(db, { phone: '+998901112233' }, custom), []);

  // Регистратура ключа не настраивала — работает по прежнему списку из кода.
  await assert.rejects(() => telephonyDial(db, { phone: '+998901112233' }, registrar), (e) => e.status === 400);
  assert.deepEqual(crmLeadCalls(db, { phone: '+998901112233' }, registrar), []);

  // И обратно: клиника отняла телефон — список из кода её больше не спасает.
  setGrants(db, 'registrar', { 'crm.dial': 'none' });
  await assert.rejects(() => telephonyDial(db, { phone: '+998901112233' }, registrar), deniedByGrants);
});

test('запись разговора — отдельное право: строку в журнале видно, голос пациента нет', async () => {
  const db = fresh();
  db.prepare("INSERT INTO calls (general_call_id, started_at, external_number, billsec, recording_url) VALUES ('1','2026-09-20T08:00:00Z','998901112233',42,'https://rec/1.mp3')").run();

  // До всякой настройки регистратура слышит запись — как и до этого дня.
  assert.deepEqual(await telephonyCallRecording(db, { call_id: 1 }, registrar), { url: 'https://rec/1.mp3' });

  // Клиника оставила ей журнал, но закрыла прослушивание.
  setGrants(db, 'registrar', { 'crm.calls': 'view', 'crm.recording': 'none' });
  const [row] = crmLeadCalls(db, { phone: '+998901112233' }, registrar);
  assert.ok(row, 'журнал закрылся заодно с записью');
  // CALLCENTER_OPERATOR_V1 — И САМА ССЫЛКА В ЖУРНАЛ НЕ ЕДЕТ. Адрес записи у
  // Binotel и «Моих Звонков» прямой и ничем не подписан: доехав до карточки,
  // он даёт голос пациента каждому, кто журнал открыл, — и отдельное право
  // «Прослушать» осталось бы украшением при закрытой двери. Строка при этом
  // честно говорит, что запись ЕСТЬ: кнопка рисуется по has_recording и
  // получает внятный отказ, а не молчание.
  assert.equal(row.recording_url, null, 'ссылка на запись уехала в журнал мимо права «Прослушать»');
  assert.equal(row.has_recording, true, 'журнал скрыл сам факт записи — кнопке не из чего взяться');
  await assert.rejects(() => telephonyCallRecording(db, { call_id: 1 }, registrar), deniedByGrants);

  // А тому, кому прослушивание выдано, ссылка приходит как приходила.
  setGrants(db, 'registrar', { 'crm.calls': 'view', 'crm.recording': 'edit' });
  const [heard] = crmLeadCalls(db, { phone: '+998901112233' }, registrar);
  assert.equal(heard.recording_url, 'https://rec/1.mp3', 'выданное право прослушивания не отдало запись');
  assert.equal(heard.has_recording, true);
});

// ROLES_SAVE_TRUTH_V1 — у каждой строки журнала can_listen: карточка рисует
// «Прослушать» только тому, кому нажатие не откажут (те же ворота crm.recording).
test('журнал в карточке говорит строке, можно ли её слушать (can_listen)', () => {
  const db = fresh();
  db.prepare("INSERT INTO calls (general_call_id, started_at, external_number, billsec, recording_url) VALUES ('1','2026-09-20T08:00:00Z','998901112233',42,'https://rec/1.mp3')").run();
  assert.equal(crmLeadCalls(db, { phone: '+998901112233' }, registrar)[0].can_listen, true, 'по прежнему правилу регистратура слушает');
  setGrants(db, 'registrar', { 'crm.calls': 'view', 'crm.recording': 'none' });
  const [row] = crmLeadCalls(db, { phone: '+998901112233' }, registrar);
  assert.equal(row.can_listen, false, 'кнопку нарисуют тому, кому прослушивание закрыто');
  assert.equal(row.recording_url, null);
});

// ADMIN_DOCTOR_V1 — АДМИНИСТРАТОР КЛИНИКИ, КОТОРЫЙ ЕЩЁ И ВРАЧ.
//
// Его основная роль `doctor`, а `admin` стоит дополнительной, и матрица прав
// читается по ОБЕИМ. Миграция 141 проставляет врачу явные «Нет» по телефонии
// (чтобы первое «Сохранить роль» никому её не расширило) — и без отдельного
// правила для администратора заведующий-врач потерял бы и кнопку «Позвонить»,
// и журнал, и записи разговоров, ничего не настраивая.
test('администратор-врач звонит, видит журнал и слушает записи, даже когда врачам это закрыто', async () => {
  const db = fresh();
  db.prepare("INSERT INTO calls (general_call_id, started_at, external_number, billsec, recording_url) VALUES ('1','2026-09-20T08:00:00Z','998901112233',42,'https://rec/1.mp3')").run();
  setGrants(db, 'doctor', { 'crm.calls': 'none', 'crm.dial': 'none', 'crm.recording': 'none' });

  // Рядовой врач — действительно нет.
  const doctor = { id: 2, role: 'doctor', extra_roles: [] };
  await assert.rejects(() => telephonyDial(db, { phone: '+998901112233' }, doctor), deniedByGrants);
  assert.throws(() => crmLeadCalls(db, { phone: '+998901112233' }, doctor), deniedByGrants);
  await assert.rejects(() => telephonyCallRecording(db, { call_id: 1 }, doctor), deniedByGrants);

  // Администратор клиники — да, и отказ набора приходит от ТЕЛЕФОНИИ (400),
  // а не от ворот прав.
  await assert.rejects(() => telephonyDial(db, { phone: '+998901112233' }, doctorAdmin), (e) => e.status === 400);
  assert.equal(crmLeadCalls(db, { phone: '+998901112233' }, doctorAdmin).length, 1);
  assert.deepEqual(await telephonyCallRecording(db, { call_id: 1 }, doctorAdmin), { url: 'https://rec/1.mp3' });
});

test('RPC матрицы зарегистрированы под теми именами, что названы в справочнике прав (enforced)', () => {
  for (const name of ['telephony_dial', 'crm_lead_calls', 'telephony_call_recording']) {
    assert.equal(typeof getRpc(name), 'function', name);
  }
});

// --- TELEPHONY_PROVIDERS_V1 --------------------------------------------------

test('provider RPCs: admin-only counting extra roles; the secret never crosses the boundary; validation is 400/404, not 500', async () => {
  const db = fresh();
  assert.throws(() => telephonyProvidersList(db, {}, registrar), (e) => e instanceof RpcError && e.status === 403);
  // KEY_GUARD_V1 — сохранение стало async: новый ключ проверяется у станции ДО
  // записи, чтобы неверный не стирал рабочую пару ключей.
  await assert.rejects(() => telephonyProviderSave(db, {}, registrar), (e) => e.status === 403);
  assert.throws(() => telephonyProviderDelete(db, {}, registrar), (e) => e.status === 403);
  await assert.rejects(() => telephonyProviderTest(db, {}, registrar), (e) => e.status === 403);

  // Ключ проверяется у станции — в тесте она отвечает «принят», сети нет.
  const authOk = { pbxAuthImpl: async () => ({ ok: true, key_id: 'i', key: 'k' }) };
  const saved = await telephonyProviderSave(db, { kind: 'onlinepbx', name: 'Офис', config: { domain: 'c.onpbx.ru' }, secret: { auth_key: 'AUTH' } }, doctorAdmin, authOk);
  assert.equal(saved.kind, 'onlinepbx');
  assert.deepEqual(saved.secret_set, { auth_key: true });
  const list = telephonyProvidersList(db, {}, admin);
  // MOIZVONKI_V1, ASTERISK_V1 — экран предлагает завести и «Мои Звонки», и свою АТС.
  assert.deepEqual(list.kinds, [{ kind: 'onlinepbx', label: 'onlinePBX' },
                                { kind: 'moizvonki', label: 'Мои Звонки' },
                                { kind: 'asterisk', label: 'Asterisk' }]);
  assert.equal(list.providers.length, 1);
  assert.equal(JSON.stringify(list).includes('AUTH'), false, 'auth_key is server-only');

  await assert.rejects(() => telephonyProviderSave(db, { kind: 'skype' }, admin), (e) => e instanceof RpcError && e.status === 400);
  await assert.rejects(() => telephonyProviderSave(db, { id: saved.id, enabled: true, config: { domain: '' } }, admin),
    (e) => e instanceof RpcError && e.status === 400);

  // KEY_GUARD_V1 — ключ, который станция не приняла, НЕ сохраняется: рабочая
  // линия клиники не должна ломаться от одной опечатки.
  await assert.rejects(
    () => telephonyProviderSave(db, { id: saved.id, secret: { auth_key: 'WRONG' } }, admin,
      { pbxAuthImpl: async () => ({ ok: false, reason: 'bad_credentials' }) }),
    (e) => e.status === 400 && /не подошёл/.test(e.message));
  // И прежний ключ остался на месте.
  assert.deepEqual(telephonyProvidersList(db, {}, admin).providers[0].secret_set, { auth_key: true });
  assert.throws(() => telephonyProviderDelete(db, { id: 999 }, admin), (e) => e instanceof RpcError && e.status === 404);

  const r = await telephonyProviderTest(db, { id: saved.id }, admin, {
    pbxAuthImpl: async () => ({ ok: true, key_id: 'ID', key: 'K' }),
    pbxHistoryImpl: async () => ({ ok: true, data: [] }),
  });
  assert.deepEqual(r, { ok: true, calls_last_minute: 0 });

  assert.deepEqual(telephonyProviderDelete(db, { id: saved.id }, admin), { ok: true });
  assert.equal(telephonyProvidersList(db, {}, admin).providers.length, 0);
});

test('recent calls carry provider and provider_id so the log can name the PBX', () => {
  const db = fresh();
  const pid = db.prepare("INSERT INTO telephony_providers (kind, name) VALUES ('onlinepbx', 'x')").run().lastInsertRowid;
  db.prepare("INSERT INTO calls (general_call_id, started_at, provider, provider_id) VALUES ('onlinepbx:u', '2026-09-14T08:00:00Z', 'onlinepbx', ?)").run(pid);
  db.prepare("INSERT INTO calls (general_call_id, started_at) VALUES ('1', '2026-09-14T07:00:00Z')").run();
  const rows = telephonyRecentCalls(db, {}, admin);
  assert.deepEqual(rows.map((c) => [c.general_call_id, c.provider, c.provider_id]),
    [['onlinepbx:u', 'onlinepbx', pid], ['1', 'binotel', null]]);
});

// MOIZVONKI_V2 — журнал звонков по одному провайдеру: экран «Мои Звонки» в
// «Коммерческих инструментах» показывает только свои звонки.
test('telephony_recent_calls: без аргументов — 20 последних всех линий; provider_id — только этого провайдера; limit ограничен', () => {
  const db = fresh();
  // provider_id — внешний ключ на telephony_providers: строки провайдеров нужны настоящие.
  db.prepare(`INSERT INTO telephony_providers (id, kind, vendor, name, enabled, config, secret, poll_interval_sec)
              VALUES (7, 'onlinepbx', 'moizvonki', 'Мои Звонки', 1, '{}', '{}', 30), (8, 'onlinepbx', 'onlinepbx', 'Офис', 1, '{}', '{}', 30)`).run();
  const ins = db.prepare(`INSERT INTO calls (general_call_id, started_at, call_type, external_number, internal_number, disposition, source, provider, provider_id)
                          VALUES (?, ?, 0, '+998901234567', 'x', 'ANSWER', 'poll', ?, ?)`);
  for (let i = 0; i < 25; i++) ins.run('b' + i, '2026-10-01T10:' + String(i).padStart(2, '0') + ':00Z', 'binotel', null);
  ins.run('moizvonki:1', '2026-10-02T09:00:00Z', 'moizvonki', 7);
  ins.run('moizvonki:2', '2026-10-02T09:05:00Z', 'moizvonki', 7);
  ins.run('onlinepbx:u1', '2026-10-02T09:06:00Z', 'onlinepbx', 8);
  const all = telephonyRecentCalls(db, {}, admin);
  assert.equal(all.length, 20, 'по умолчанию двадцать');
  assert.equal(all[0].general_call_id, 'onlinepbx:u1', 'новые вперёд');
  const mz = telephonyRecentCalls(db, { provider_id: 7 }, admin);
  assert.deepEqual(mz.map((r) => r.general_call_id), ['moizvonki:2', 'moizvonki:1']);
  assert.equal(telephonyRecentCalls(db, { provider_id: 7, limit: 1 }, admin).length, 1);
  assert.equal(telephonyRecentCalls(db, { limit: 500 }, admin).length, 28, 'предел — сто, а звонков всего 28');
  assert.throws(() => telephonyRecentCalls(db, { provider_id: 7 }, registrar), (e) => e.status === 403);
});
