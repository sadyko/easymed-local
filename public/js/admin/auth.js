// Easy-Med — authentication (Supabase Auth backed).
//
// Pre-Day-1 this module hashed `easymed:<password>` with SHA-256 client-side
// and compared the result against users.password_hash. That gave us "good
// enough on a trusted LAN" auth but trivial to bypass from outside (anyone
// with the anon key can SELECT * FROM patients). After migration 032 every
// existing public.users row has a linked auth.users entry; we now call
// `supabase.auth.signInWithPassword` so the JWT becomes the actual
// authentication, the same JWT the RLS policies (migrations 034–039) check.
//
// Username UX is preserved: the user types `aziza` and we derive
// `aziza@auth.easymed.local` behind the scenes. The "@auth.easymed.local"
// domain is a stable internal identifier — never delivered to, parseable
// at, or reachable on a real mail server. Supabase Auth only needs an
// email-shaped string.
//
// FIRST-LOGIN: the offline build forces the first-run password change on the
// login page (index.html + login.js, FIRST_RUN_PASSWORD_V1), not here.

import { supabase } from '../supabase.js';
import { isOn } from '../shared/flags.js';   // ADMIN_DOCTOR_LOCAL_V1 — флаг из базы бывает 1, а не true

// ---------------------------------------------------------------------------
// Sign-in. Returns { user } on success or { error }.
//
// `user` is the public.users row (with computed flags from actorFromUser).
//
// The `admin/admin123` bootstrap fallback from the old auth.js is gone:
// when Supabase Auth is the source of truth, a hardcoded escape hatch is
// the kind of thing a security review would flag. If the DB is unreachable,
// the user sees a clean error and we fix the connection.
// ---------------------------------------------------------------------------
export async function verifyLogin(username, password) {
    const uname = String(username || '').trim();
    if (!uname || !password) return { error: 'Enter a username and password.' };
    const { data, error } = await supabase.auth.signInWithPassword({ username: uname, password });
    if (error) return { error: 'Wrong username or password.' };
    const user = data && data.user;
    if (!user) return { error: 'Login returned no session.' };
    if (user.is_active === false) return { error: 'This account is disabled.' };
    return { user };
}

// Used by admin.js boot — rehydrates the public.users row from the live
// Supabase Auth session. Returns null if no session is active.
export async function rehydrateUserFromSession() {
    const { data } = await supabase.auth.getUser();
    const user = data && data.user;
    if (!user || user.is_active === false) return null;
    // ADMIN_ACT_AS_V1 — вход от имени кончился сам (R4), а экран об этом ещё
    // не знает: причина едет рядом с пользователем, и admin.js boot() называет
    // её и возвращается (act-as-client.js endActAs), не рисуя оболочку.
    // Ревью-2 — act_as_id: номер вкладки от ЭТОГО /me, по которому собирается
    // экран; admin.js boot() ставит его поверх раннего (act-as-client.js setTabActAs).
    const actAsId = Number.isInteger(data.act_as_id) && data.act_as_id > 0 ? data.act_as_id : 0;
    // STAFF_HOURS_V1 — «Рабочие часы» вошедшего едут рядом с пользователем (actorFromUser → state.user).
    const extra = data.staff_hours ? { staff_hours: data.staff_hours } : {};
    if (data.act_as_ended) return { ...user, act_as_ended: data.act_as_ended, act_as_id: actAsId, ...extra };
    return { ...user, act_as_id: actAsId, ...extra };
}

// PASSWORD_CHANGE_V2 (2026-09-23) — здесь жили облачный сброс пароля при
// первом входе и его правило «10 символов, три вида знаков». Сброс звал
// supabase.auth.updateUser, которого офлайн нет (db-auth.js отказывает всегда),
// а звал его экран, до которого вход не доходил никогда. Удалены оба. Правило
// длины на клиенте одно — admin/password-change.js (не пустой); на сервере —
// server/services/auth.js validPassword.

// ---------------------------------------------------------------------------
// Logout — single source of truth. Calls Supabase Auth and lets its own
// listener clear the app state (see supabase.js onAuthStateChange).
// ---------------------------------------------------------------------------
// beforeLeave — то, что вызывающий чистит перед выходом (admin.js: выбор
// просмотра роли): только когда выход точно будет, после вопроса о звонке.
export async function signOutAndReload({ beforeLeave = null } = {}) {
    // SOFTPHONE_V1 (задача 8) — телефон Easy-Med: идёт звонок — спросить
    // («Отмена» — выхода нет); затем выключить чисто (номер выходит из АТС), а
    // выбор сотрудника «принимать звонки» оставить до его следующего входа.
    // Модуль телефона — динамически: выход не тянет его за собой, а
    // peekSoftphone() телефон не создаёт.
    try {
        const phone = await import('./softphone-browser.js');
        if (!phone.confirmEndCall('Идёт разговор. Завершить звонок и выйти?')) return false;
        phone.releasePhone();
        phone.announceLogout();   // финальное ревью (I3): и в остальных вкладках этого браузера
    } catch (e) { console.warn('[auth] softphone:', e); }
    if (typeof beforeLeave === 'function') { try { beforeLeave(); } catch (e) { console.warn('[auth] beforeLeave:', e); } }
    try { await supabase.auth.signOut(); } catch (e) { console.warn('[auth] signOut failed:', e); }
    // Reload so all module state (state.user, permission caches, view stack)
    // resets from a clean slate. Equivalent to clearing localStorage in the
    // old flow but more thorough.
    location.reload();
    return true;
}

// ---------------------------------------------------------------------------
// Shape a public.users row into the in-app actor. Identical to the
// pre-Day-1 implementation so downstream code (admin.js, permissions.js,
// every view) doesn't need to change.
// ---------------------------------------------------------------------------
// BACKLOG_1011_V1 — дополнительные роли: из сессии — массивом, из строки users,
// взятой из базы как есть, — JSON-строкой ('["lab"]'); понимаются оба вида, как
// у сервера (services/auth.js parseRoleList, rpc/procedures.js parseRoles).
// Неразборчивое — «надстроек нет».
function roleListOf(v) {
    let list = v;
    if (typeof v === 'string') {
        try { list = v.trim() ? JSON.parse(v) : []; } catch (_) { list = []; }
    }
    return Array.isArray(list) ? list.filter((r) => typeof r === 'string' && r) : [];
}

export function actorFromUser(u) {
    const role     = (u.role || '').toLowerCase();
    // is_super_admin is the explicit column from migration 045 — true only
    // for users the super admin has explicitly elevated. "Admin role" users
    // (role text 'admin' but the column is false) still get full operational
    // access via their role_id permissions, but they're not god-mode.
    const isSuperAdmin = u.is_super_admin === true;
    const isAdmin  = role === 'admin' || isSuperAdmin;
    // ADMIN_DOCTOR_V1 — a user can be BOTH admin and doctor. is_doctor is a
    // capability (doctor lists + consultation workspace), independent of the
    // admin permission role.
    // ADMIN_DOCTOR_LOCAL_V1 — флаг приезжает с сессией (server/services/auth.js
    // publicUser; прежде его там не было вовсе, и администратор-врач врачом не
    // считался). Читается isOn: строка, взятая из базы как есть, несёт 1.
    const isDoctor = role === 'doctor' || isOn(u.is_doctor) || !!u.specialty || !!u.license_number;
    return {
        id:             u.id || null,
        full_name:      u.full_name || u.username || 'User',
        username:       u.username || '',
        role:           u.role || 'user',
        role_id:        u.role_id || null,
        company_id:     u.company_id || null,
        specialty:      u.specialty || '',
        // MY_STOCK_V1 — отдел сотрудника приезжает с сессией (server/services/
        // auth.js sessionUser) и живёт здесь, потому что actorFromUser —
        // единственная дверь в state.user: поле, не названное тут, до экранов
        // не доходит вообще. По нему меню решает, показывать ли «Мой отдел».
        department_id:  Number(u.department_id) > 0 ? Number(u.department_id) : null,
        is_super_admin: isSuperAdmin,
        is_admin:       isAdmin,
        is_doctor:      isDoctor,
        // CUSTOM_ROLES_V1 · ROLE_REPORTS_SETTINGS_V1 (ревью I1) — своя роль
        // клиники приезжает с сессией (server/services/auth.js), а сюда не
        // доходила: applyActorPermissions читал actor.custom_role_code и всегда
        // получал пустоту.
        custom_role_code: (typeof u.custom_role_code === 'string' && u.custom_role_code.trim()) || null,
        // BACKLOG_1011_V1 — дополнительные роли («Сотрудники → Дополнительные
        // роли») приезжают с сессией, а здесь отбрасывались: оболочка знала
        // только основную роль, а сервер считает объединение (roles.js
        // effectiveRoles). Регистратор с надстройкой «старшая медсестра» не
        // видел «Взять» у процедуры, которую сервер ему отдаёт. Каждое правило
        // оболочки по ролям — «есть ЛЮБАЯ из» (hasActorRole, isAdminActor,
        // canTakeProcedure…), так что надстройки только добавляют. is_admin
        // остаётся по основной роли: область видимости (scopedDoctorId,
        // scopedProviderId) этим не меняется.
        extra_roles: roleListOf(u.extra_roles),
        // ADMIN_ACT_AS_V1 — администратор работает от имени этого сотрудника:
        // { id, full_name } администратора (server/services/auth.js
        // sessionUser), иначе null. По нему экран рисует полосу «Вы работаете
        // от имени …», запирает подпись документов врача (R3) и пишет в журналы
        // клиники «сотрудник (от имени: адм. …)» (shared/act-as.js).
        acting_admin: (u.acting_admin && u.acting_admin.id != null)
            ? { id: u.acting_admin.id, full_name: u.acting_admin.full_name || '' }
            : null,
        // STAFF_HOURS_V1 — «Рабочие часы»: { view, edit } из /api/auth/me (permissions.js staffHoursMe).
        // Заведующий отделом открывает экран без строки в «Ролях», и оболочке это знать неоткуда, кроме /me.
        staff_hours: { view: !!(u.staff_hours && u.staff_hours.view), edit: !!(u.staff_hours && u.staff_hours.edit) },
    };
}

// ---------------------------------------------------------------------------
// Legacy compat shims — kept so callers (employee-editor.js, section-crud.js)
// that still write users.password_hash don't break before Day 2's migration
// 033 introduces the admin RPC for new-user provisioning.
//
// After Day 2, these are dead code; we'll remove the password_hash column
// and these shims in a follow-up migration.
// ---------------------------------------------------------------------------

// Same hash format as migration 006 — purely for backward compat with the
// employee-editor / section-crud writers that still seed password_hash on
// user create. The hash is no longer consulted on login (Supabase Auth is).
export async function hashPassword(password) {
    const data = new TextEncoder().encode('easymed:' + String(password ?? ''));
    const buf  = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// Old localStorage session API — no-ops now (Supabase Auth handles its own
// persistence under sb-<project>-auth-token). Kept as exports so any
// straggling caller compiles; can be deleted in a follow-up sweep.
export function saveSession()  { /* no-op — Supabase Auth handles persistence */ }
export function loadSession()  { return null; /* admin.js now uses rehydrateUserFromSession */ }
export function clearSession() { /* no-op — signOutAndReload is the path now */ }

// Pre-Day-1 admin.js called fetchUserById(sess.id). Kept signature-compatible
// in case any other module imports it; routes through the auth-aware fetcher.
export async function fetchUserById(id) {
    if (!id) return null;
    const { data, error } = await supabase
        .from('users')
        // CLOUD_LEFTOVER_COLUMNS_V1 — `role_id` здесь БЫЛА ЛИШНЕЙ: в облаке роль
        // хранится ссылкой на справочник ролей, а офлайн роль лежит прямо в
        // `users.role`. Колонки нет → компилятор отвергал ВЕСЬ запрос → функция
        // уходила в `return null`, то есть «такого сотрудника нет». Ниже по коду
        // `role_id` не читается ни разу.
        .select('id, full_name, username, role, is_doctor, specialty, license_number, active')   // ADMIN_DOCTOR_V3
        .eq('id', id).limit(1);
    if (error) { console.warn('[auth] fetchUserById failed:', error.message); return null; }
    const u = (data || [])[0];
    return (!u || u.active === false) ? null : u;
}
