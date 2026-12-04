// CASE_OVERVIEW_ROUTE_V1 + ROUTE_GATE_COVERS_PARENT_OF_V1 (2026-09-21) — У КАЖДОГО
// ПОДЭКРАНА ЕСТЬ ПРАВИЛО ДОСТУПА, А НЕ ПАДЕНИЕ НА НЕСУЩЕСТВУЮЩИЙ КЛЮЧ.
//
// Что случилось (тестовая клиника, роль «Врач»): #case-overview/1 — «Обзор
// госпитализации», экран ВРАЧА — показывал «Нет доступа». Администратор видел
// его нормально. В permissions.js isRouteAllowed() есть строка для соседней
// вкладки (`case-file` → isModuleAllowed('case-file')), а для `case-overview`
// строки не было, и маршрут падал на общий хвост `_effective.has(view)`.
// Ключа `case-overview` нет ни в одной роли и быть не может — редактор ролей
// его не предлагает, — так что проверка не могла пройти НИ У КОГО, кроме
// полного доступа. Сервер (rpc/case-overview.js, OVERVIEW_ROLES + грант
// inpatient.patients) врача пускает; отказывала только оболочка.
//
// Это ТРЕТИЙ раз, когда класс ошибки бьёт по живой клинике: `doctor-room`
// (ROLE_KEYS_V2), `documents-settings` (COMPANY_ROUTE_GRANT_V1), теперь
// `case-overview`. Поэтому второй тест здесь — не про один маршрут, а про
// класс: он читает таблицу PARENT_OF из admin.js (каждый подэкран там назван —
// appbar-back.test.mjs это требует) и для каждого подэкрана, чей адрес не
// является грантовым ключом, проверяет, что роль, которой открыт РОДИТЕЛЬ,
// открывает и подэкран. Либо маршрут стоит в коротком списке «намеренно только
// полный доступ» с названной причиной — и тогда тест проверяет обратное, чтобы
// список не протухал.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

globalThis.window = { localStorage: { getItem: () => 'ru', setItem() {}, removeItem() {} }, location: { hostname: 'localhost' } };
globalThis.localStorage = globalThis.window.localStorage;

const perms = await import('../permissions.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.resolve(HERE, '..', '..', 'admin.js');
const shellSrc = fs.readFileSync(SHELL, 'utf8');

/** Таблица «чей это подэкран» — из самого файла оболочки (как в appbar-back.test.mjs). */
function parentTable() {
    const at = shellSrc.indexOf('const PARENT_OF = {');
    assert.notEqual(at, -1, 'таблицу PARENT_OF переименовали — тест смотрит не туда');
    const block = shellSrc.slice(at, shellSrc.indexOf('\n};', at));
    const out = {};
    for (const m of block.matchAll(/'([^']+)':\s*'([^']+)'/g)) out[m[1]] = m[2];
    return out;
}

const role = (name, sections, levels = {}) => ({ name, permissions: { sections, levels } });

// ===========================================================================
// 1. CASE_OVERVIEW_ROUTE_V1 — обзор госпитализации открывается тем же ключом,
//    что и документы: это две вкладки ОДНОЙ истории болезни (общий caseHead).
// ===========================================================================

test('CASE_OVERVIEW_ROUTE_V1: врач с кабинетом (без beds/admissions) открывает обзор и документы госпитализации', () => {
    perms.setEffectiveFromRole(role('doctor', ['patients', 'consultation'], { consultation: 'editor' }));
    assert.equal(perms.isRouteAllowed('case-file'), true, 'документы истории болезни закрылись от врача');
    assert.equal(perms.isRouteAllowed('case-overview'), true,
        '«Обзор госпитализации» (#case-overview) отказывает врачу — у маршрута нет правила в isRouteAllowed, и он падает на несуществующий ключ');
    assert.equal(perms.isModuleAllowed('case-overview'), perms.isModuleAllowed('case-file'),
        'меню/«назад» и маршрут отвечают про обзор по-разному');
    perms.setFullAccess('Admin');
});

test('CASE_OVERVIEW_ROUTE_V1: медсестра с beds — да; кассир без стационара и кабинета — нет; полный доступ — да', () => {
    perms.setEffectiveFromRole(role('nurse', ['patients', 'procedures', 'beds'], { beds: 'editor' }));
    assert.equal(perms.isRouteAllowed('case-overview'), true, 'медсестре отделения закрыт обзор лежащего');
    assert.equal(perms.isRouteAllowed('case-file'), true);

    perms.setEffectiveFromRole(role('cashier', ['cashier', 'patients'], { cashier: 'admin' }));
    assert.equal(perms.isRouteAllowed('case-overview'), false, 'кассиру открылась история болезни');
    assert.equal(perms.isRouteAllowed('case-file'), false);
    assert.equal(perms.isModuleAllowed('case-overview'), false);

    perms.setFullAccess('Admin');
    assert.equal(perms.isRouteAllowed('case-overview'), true);
});

// ===========================================================================
// 2. ROUTE_GATE_COVERS_PARENT_OF_V1 — класс, а не случай.
// ===========================================================================

// Маршруты, которые НАМЕРЕННО не открываются ключами родителя — только полному
// доступу (администратор клиники / супер-админ). Каждый — с причиной; тест
// проверяет, что они и вправду закрыты, иначе запись протухла и её надо снять.
const FULL_ACCESS_ONLY = {
    // AI_CHAT_V1 — экран ИИ-помощника: строка «ИИ-помощник» в «Ролях» или администратор.
    'commerce-ai': 'AI_CHAT_V1 — ИИ-помощник: строка «ИИ-помощник» в «Ролях» или администратор',
    // Явное `return false` в isRouteAllowed: токен бота = вся переписка с пациентами.
    'telegram-settings':  'TELEGRAM_BOT_V1 — раздел админский целиком, включая чтение',
    // Явное `return false`: ключи Binotel/onlinePBX открывают журнал звонков всей клиники.
    'telephony-settings': 'TELEPHONY_V1 — раздел админский целиком, включая чтение',
    'sms-settings': 'SMS_INFORM_V1 — логин и пароль Play Mobile: право слать SMS за деньги клиники; только администратор',
    // Явное `return false`: отчёт несёт деньги клиники, токен — право писать от её имени.
    'daily-report': 'DAILY_REPORT_BOT_V1 — отчёт совету директоров в Telegram; только администратор',
    // Явное `return false`: экран задаёт саму воронку CRM; ошибка ломает CRM всей клиники.
    'crm-settings':       'CRM_CONFIG_V1 — раздел админский целиком, включая чтение',
    // Весь /api/users стоит за requireRole(\'admin\') (server/routes/users.js):
    // настроенной роли сервер откажет на первом же запросе списка.
    'employees':          'EMPLOYEE_EDITOR — REST /api/users только для admin',
    // CLINIC_API_STEP7_V1 — подключения и ключи API: окно «API» в «Ролях» или администратор
    'api-settings':       'CLINIC_API_STEP7_V1 — подключения и ключи API: окно «API» в «Ролях» или администратор',
    // STAFF_HOURS_V1 — строка «Рабочие часы» (adminDefault): ключом раздела не открывается — только
    // уровнем окна в «Ролях», администратором и заведованием отделом (/api/auth/me, staff-hours.test.mjs).
    'staff-hours':        'STAFF_HOURS_V1 — окно «Рабочие часы» в «Ролях», администратор или заведующий отделом (/me)',
    // META_LEADS_V1 — явное `return false`: токен Meta открывает заявки всей
    // страницы клиники; окно «Meta: заявки из рекламы» в «Ролях» или администратор.
    'meta-settings':      'META_LEADS_V1 — токен Meta: окно «Meta: заявки из рекламы» в «Ролях» или администратор',
    // TG_DEEPLINK_V1 — явное `return false`: ссылки для рекламы — поведение бота
    // и карточки в CRM; окно «Telegram-бот» в «Ролях» или администратор.
    'telegram-deeplinks': 'TG_DEEPLINK_V1 — ссылки для рекламы: окно «Telegram-бот» в «Ролях» или администратор',
    // NAV_VISIBILITY_V1 — что есть в клинике, решает администратор: явное `return false`.
    'visibility-settings': 'NAV_VISIBILITY_V1 — видимость разделов меню для всей клиники: только администратор',
    // ROLE_AUDIT_V2 — только явный ключ `docs-archive`, не по `patients`: архив
    // подписанных документов всего филиала. Локальный редактор ролей ключа не
    // предлагает, так что сегодня это полный доступ.
    'docs-archive':       'ROLE_AUDIT_V2 — только явный грант, не по родителю',
    // Заглушки «Скоро» (renderComingSoon): экрана нет, из меню недостижимы —
    // роли показывать нечего.
    'pacs':               'COMING_SOON_V1 — заглушка',
    'pharmacy':           'COMING_SOON_V1 — заглушка',
    'marketing':          'COMING_SOON_V1 — заглушка',
    'callcenter':         'COMING_SOON_V1 — заглушка',
};

const GRANTABLE = perms.allPermissionKeys();

// COMMERCE_TOOLS_V1 — родители без ключа раздела: пункт меню открывает уровень
// окна настроек в «Ролях» (permissions.grants), а не `sections`, поэтому
// перебор грантовых ключей их не находит. Здесь — каким уровнем открыт пункт;
// тест проверяет, что тем же уровнем открыт и подэкран.
const TILE_OPENED = {
    commerce: { 'settings.telegram': 'edit' },   // витрина «Коммерческие инструменты» — Push по Telegram
};
function tileRole(overrides) {
    return { name: 'Своя роль', permissions: {
        sections: ['patients', 'settings'], levels: { patients: 'editor', settings: 'viewer' },
        grants: { patients: 'edit', settings: 'view', ...overrides },
    } };
}
const isGrantable = (key) => GRANTABLE.includes(key) || key.startsWith('settings:');

/** Грантовые ключи, каждый из которых в одиночку открывает пункт меню `parent`
 *  (admissions → beds, cashier-shifts → cashier, settings → settings + settings:*). */
function openersOf(parent) {
    return GRANTABLE.filter((k) => {
        perms.setEffectiveFromRole(role('x', [k]));
        return perms.isModuleAllowed(parent);
    });
}

/** Открывается ли подэкран роли, которой открыт родитель, — хоть под одним из
 *  кодов ролей (экраны стационара спрашивают ещё и роль, INPATIENT_ROLE_GATE_V1). */
function reachableViaParent(child, openers) {
    // ROLE_REPORTS_SETTINGS_V1 (ревью C1) — роль `admin` среди ролей в силе
    // открывает экраны администратора (администратор-врач живёт по объединению
    // ролей, а не полным доступом), поэтому «только полный доступ» здесь значит
    // «только администратор»: код `admin` в переборе не участвует.
    return [...perms.ROLE_CODES.filter((c) => c !== 'admin'), 'Своя роль'].some((code) => {
        perms.setEffectiveFromRole(role(code, openers));
        return perms.isRouteAllowed(child);
    });
}

test('ROUTE_GATE_COVERS_PARENT_OF_V1: у каждого подэкрана из PARENT_OF есть правило в isRouteAllowed — роль, которой открыт родитель, открывает и его', () => {
    const parents = parentTable();
    const fallen = [];
    const stale = [];
    try {
        for (const [child, parent] of Object.entries(parents)) {
            if (isGrantable(child)) continue;   // сам себе ключ (beds, registration) — редактор ролей его предлагает
            if (parent in TILE_OPENED) {
                perms.setEffectiveFromRole(tileRole(TILE_OPENED[parent]));
                assert.ok(perms.isModuleAllowed(parent), 'TILE_OPENED протух: «' + parent + '» больше не открывается уровнем ' + JSON.stringify(TILE_OPENED[parent]));
                // DAILY_REPORT_BOT_V1 — у витрины «Коммерческие инструменты» появился подэкран
                // «только полный доступ» (отчёт совету директоров): FULL_ACCESS_ONLY действует и
                // здесь, в обе стороны — открылся уровнем плитки, значит запись протухла.
                if (child in FULL_ACCESS_ONLY) {
                    if (perms.isRouteAllowed(child)) stale.push(child + ' — открывается уровнем плитки «' + parent + '», а записан как «только полный доступ»');
                    continue;
                }
                if (!perms.isRouteAllowed(child)) fallen.push('#' + child + ' (родитель «' + parent + '», уровень ' + JSON.stringify(TILE_OPENED[parent]) + ')');
                continue;
            }
            const openers = openersOf(parent);
            assert.ok(openers.length,
                'родитель «' + parent + '» подэкрана «' + child + '» не открывается ни одним грантовым ключом — это отдельная ошибка isModuleAllowed');
            const ok = reachableViaParent(child, openers);
            if (child in FULL_ACCESS_ONLY) {
                if (ok) stale.push(child + ' — открывается ключами родителя «' + parent + '», а записан как «только полный доступ»');
            } else if (!ok) {
                const keys = openers.length > 3 ? openers.slice(0, 2).join('/') + '/… (+' + (openers.length - 2) + ')' : openers.join('/');
                fallen.push('#' + child + ' (родитель «' + parent + '», ключи ' + keys + ')');
            }
        }
    } finally {
        perms.setFullAccess('Admin');
    }
    assert.deepEqual(fallen, [],
        'эти маршруты закрыты для КАЖДОЙ настроенной роли: в permissions.js isRouteAllowed() нет правила для них, '
        + 'и проверка падает на `_effective.has(view)` с ключом, которого редактор ролей не предлагает '
        + '(тот же класс, что COMPANY_ROUTE_GRANT_V1 и CASE_OVERVIEW_ROUTE_V1). '
        + 'Добавьте строку `if (view === \'<маршрут>\') return …` рядом с соседями, или внесите маршрут в FULL_ACCESS_ONLY с причиной:\n  '
        + fallen.join('\n  '));
    assert.deepEqual(stale, [],
        'список FULL_ACCESS_ONLY протух — снимите запись:\n  ' + stale.join('\n  '));
});

test('ROUTE_GATE_COVERS_PARENT_OF_V1: список «только полный доступ» ссылается на живые подэкраны', () => {
    const parents = parentTable();
    const ghosts = Object.keys(FULL_ACCESS_ONLY).filter((k) => !(k in parents));
    assert.deepEqual(ghosts, [], 'в FULL_ACCESS_ONLY есть маршруты, которых нет в PARENT_OF: ' + ghosts.join(', '));
});

// ===========================================================================
// 3. MY_STOCK_V1 — ДВА ЛИЧНЫХ ПУНКТА МЕНЮ: «МОИ ЗАПАСЫ» И «МОЙ ОТДЕЛ».
//
// Владелец (23.09): «личный экран "Мои запасы" … плюс пункт меню на карточку
// отдела для медсестры и заведующей».
//
// Оба пункта — не грантовые ключи, и это главное, что здесь закреплено. «Мои
// запасы» показывает ТОЛЬКО самого вошедшего (отбор считает сервер), поэтому
// маршрут открыт, а меню решает РОЛЬ: галочка-право означала бы, что врач не
// видит того, что сам же тратит, пока администратор не обойдёт все роли
// поимённо. «Мой отдел» и вовсе не про право: пункт ведёт на карточку СВОЕГО
// отдела, и человеку без отдела вести туда некуда — даже с полным доступом.
// ===========================================================================

/** Идентификаторы пунктов бокового меню — из самой таблицы NAV (как в appbar-back). */
function navIds() {
    const at = shellSrc.indexOf('const NAV =');
    const block = shellSrc.slice(at, shellSrc.indexOf('\nconst CRUMBS', at));
    return new Set([...block.matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]));
}
/** Маршруты, которые роутер умеет открыть. */
function routedViews() {
    const at = shellSrc.indexOf('switch (state.view) {');
    return new Set([...shellSrc.slice(at, shellSrc.indexOf('\n        }', at)).matchAll(/case '([^']+)':/g)].map((m) => m[1]));
}
/** Крошки — по ним оболочка узнаёт маршрут при перезагрузке (isKnownView). */
function crumbKeys() {
    const at = shellSrc.indexOf('const CRUMBS = {');
    return new Set([...shellSrc.slice(at, shellSrc.indexOf('\n};', at)).matchAll(/^\s*'?([A-Za-z-]+)'?:\s*\[/gm)].map((m) => m[1]));
}

const withDepartment = (id, fn) => {
    const was = globalThis.window.easymed;
    globalThis.window.easymed = { state: { user: { id: 7, role: 'nurse', department_id: id } } };
    try { return fn(); } finally { globalThis.window.easymed = was; }
};

test('MY_STOCK_V1: оба экрана — пункты меню: есть в NAV, есть в роутере, есть в крошках и НЕ в PARENT_OF', () => {
    const nav = navIds();
    const routed = routedViews();
    const crumbs = crumbKeys();
    const parents = parentTable();
    for (const view of ['my-stock', 'my-department']) {
        assert.ok(nav.has(view), view + ' пропал из бокового меню');
        assert.ok(routed.has(view), 'у ' + view + ' нет ветки маршрута — адрес провалится в «неизвестный экран»');
        assert.ok(crumbs.has(view), view + ' не назван в CRUMBS — перезагрузка и прямая ссылка уведут на домашний экран');
        assert.equal(view in parents, false,
            'у пункта бокового меню появилась кнопка «назад» — это лишний орган управления: ' + view);
    }
    // «Мой отдел» пересылает на карточку отдела, и у ТОЙ кнопка «назад» осталась.
    assert.equal(parents['departments'], 'settings', 'карточка отдела потеряла путь назад');
});

test('MY_STOCK_V1: «Мои запасы» видят те, кому склад выдаёт под отчёт, и не видит тот, кому не выдаёт', () => {
    // Ключ `my-stock` (миграция 144) роздан этим ролям, поэтому он стоит в
    // выданных разделах: пункт решается «ключ И (роль ИЛИ отдел)».
    const sees = (code, sections) => { perms.setEffectiveFromRole(role(code, sections)); return perms.isModuleAllowed('my-stock'); };
    try {
        for (const code of ['doctor', 'nurse', 'senior_nurse', 'head_doctor']) {
            assert.equal(sees(code, ['patients', 'my-stock']), true, 'пункт «Мои запасы» не виден роли ' + code + ' — она держит товар на руках');
        }
        for (const code of ['cashier', 'registrar', 'lab', 'callcenter']) {
            assert.equal(sees(code, ['patients', 'cashier', 'my-stock']), false,
                'пункт «Мои запасы» показан роли ' + code + ': товар на руки ей не выдают, экран был бы всегда пустым');
        }
        // Раздел «Закупки» этим НЕ расширяется и не требуется.
        perms.setEffectiveFromRole(role('nurse', ['patients', 'my-stock']));
        assert.equal(perms.isModuleAllowed('inventory'), false, 'права склада разъехались: медсестре открылись «Закупки»');
        // Заведующая отделом видит пункт даже с ролью вне списка — у неё есть отдел.
        assert.equal(withDepartment(11, () => sees('lab', ['labs', 'my-stock'])), true,
            'сотруднику отдела «Мои запасы» не видны — а отдел ему выдают под отчёт');
    } finally { perms.setFullAccess('Admin'); }
});

// MY_STOCK_V1 — КЛЮЧ, КОТОРЫЙ НЕЛЬЗЯ ОТНЯТЬ, — НЕ КЛЮЧ. Клиника снимает
// галочку «Мои запасы и мой отдел» в «Настройки → Роли» и обязана потерять ОБА
// пункта: экран прав, который обещает больше, чем делает, хуже отсутствия
// экрана прав.
test('MY_STOCK_V1: снятая в «Ролях» галочка прячет ОБА личных пункта', () => {
    try {
        perms.setEffectiveFromRole(role('nurse', ['patients', 'my-stock']));
        assert.equal(perms.isModuleAllowed('my-stock'), true, 'подготовка: с ключом пункт виден');
        assert.equal(withDepartment(11, () => perms.isModuleAllowed('my-department')), true, 'подготовка: с ключом и отделом виден и «Мой отдел»');

        perms.setEffectiveFromRole(role('nurse', ['patients']));
        assert.equal(perms.isModuleAllowed('my-stock'), false,
            'клиника сняла галочку, а «Мои запасы» остались — ключ бутафория');
        assert.equal(withDepartment(11, () => perms.isModuleAllowed('my-department')), false,
            'клиника сняла галочку, а «Мой отдел» остался — один ключ обязан закрывать оба экрана');
    } finally { perms.setFullAccess('Admin'); }
});

test('MY_STOCK_V1: маршрут «Мои запасы» открыт всем — чужого за ним нет, отбор считает сервер', () => {
    try {
        perms.setEffectiveFromRole(role('cashier', ['cashier']));
        assert.equal(perms.isRouteAllowed('my-stock'), true,
            'адрес закрыт роли, у которой экран всё равно показал бы только её саму');
        assert.equal(perms.isModuleAllowed('my-stock'), false, 'меню и маршрут обязаны отвечать по-разному: пункт — по роли, адрес — открыт');
        perms.setEffectiveFromRole(role('nurse', ['patients']));
        assert.equal(perms.isRouteAllowed('my-stock'), true);
    } finally { perms.setFullAccess('Admin'); }
});

// MY_STOCK_V1 — ПРОТУХШИЙ ОТДЕЛ В СЕССИИ.
//
// users.department_id приезжает с сессией ОДИН раз, при входе, и пункт «Мой
// отдел» рисуется по нему. Медсестру перевели в другое отделение — и до
// перезагрузки страницы пункт оставался на месте, а вёл в отказ сервера.
// Орган управления, который ведёт в отказ, читается как поломка программы:
// человек жмёт ещё раз, потом звонит.
//
// Перечитывать отдел на каждом переходе дороже самой беды (better-sqlite3
// синхронна). Протухшее поле вредит ровно в ту минуту, когда им
// воспользовались, — и в эту минуту программа уже спросила сервер.
test('MY_STOCK_V1: отказ по СВОЕМУ отделу забывает его — пункт меню исчезает сам', () => {
    const was = globalThis.window.easymed;
    globalThis.window.easymed = { state: { user: { id: 7, role: 'nurse', department_id: 11 } } };
    try {
        perms.setEffectiveFromRole(role('nurse', ['patients', 'my-stock']));
        assert.equal(perms.isModuleAllowed('my-department'), true, 'подготовка: пункт виден');

        // Отказ по ЧУЖОМУ отделу о своём ничего не говорит.
        assert.equal(perms.forgetOwnDepartment(12), false);
        assert.equal(perms.isModuleAllowed('my-department'), true);

        // А отказ по своему — говорит: он больше не свой.
        assert.equal(perms.forgetOwnDepartment(11), true);
        assert.equal(perms.isModuleAllowed('my-department'), false,
            'сервер отказал по своему отделу, а пункт меню остался вести в отказ');
        // «Мои запасы» при этом целы: подотчёт от отдела не зависит.
        assert.equal(perms.isModuleAllowed('my-stock'), true);
    } finally { globalThis.window.easymed = was; perms.setFullAccess('Admin'); }
});

// Карточка отдела — ЕДИНСТВЕННОЕ место, где эта правда узнаётся, и дубликат
// правила прикрыт чтением самого файла: без вызова забывание не случится
// никогда, а тест выше остался бы зелёным.
test('MY_STOCK_V1: карточка отдела действительно забывает отдел на отказе, и только на нём', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const url = await import('node:url');
    const here = path.dirname(url.fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, '..', 'views', 'departments.js'), 'utf8');
    assert.match(src, /forgetOwnDepartment\(state\.cardId\)/,
        'карточка отдела больше не забывает протухший отдел — пункт «Мой отдел» снова ведёт в отказ');
    assert.match(src, /e\.code === 'forbidden' && forgetOwnDepartment/,
        'отдел забывается на ЛЮБОЙ ошибке: сбой сети гасил бы пункт меню без причины');
});

test('MY_STOCK_V1: «Мой отдел» — только у того, у кого отдел есть; полный доступ этого не меняет', () => {
    try {
        perms.setFullAccess('Admin');
        assert.equal(perms.isModuleAllowed('my-department'), false,
            'администратору без отдела показан «Мой отдел» — он открывает чужой справочник, а свои отделы живут в настройках');
        assert.equal(withDepartment(11, () => perms.isModuleAllowed('my-department')), true);

        perms.setEffectiveFromRole(role('nurse', ['patients', 'my-stock']));
        assert.equal(perms.isModuleAllowed('my-department'), false, 'отдела нет — пункта нет');
        assert.equal(withDepartment(11, () => perms.isModuleAllowed('my-department')), true,
            'медсестра отделения не видит пункта на карточку своего отдела');
        // И «Мои запасы» ей видны БЕЗ отдела: она в списке держателей.
        assert.equal(perms.isModuleAllowed('my-stock'), true,
            'медсестра без отдела потеряла свой подотчёт — а он у неё на руках');
        // Право то же, что у «Отделов»: карточку чужого отдела сервер всё равно не отдаст.
        assert.equal(perms.isRouteAllowed('my-department'), perms.isRouteAllowed('departments'));
    } finally { perms.setFullAccess('Admin'); }
});

// ===========================================================================
// STAFF_HOURS_V1 — «РАБОЧИЕ ЧАСЫ» В МЕНЮ ЗАВЕДУЮЩЕГО БЕЗ «НАСТРОЕК».
//
// Экран «Рабочие часы» — подэкран «Настроек» (плитка). Заведующий отделом видит и меняет
// часы своего отдела без всякой галочки в «Ролях» (решение владельца №2; /me отдаёт
// staff_hours.view), но «Настроек» у него часто нет — и дороги к экрану не было. Личный
// пункт меню «Рабочие часы» (#my-staff-hours → #staff-hours) виден ровно тогда, когда
// экран открыт человеку, а «Настройки» — нет: у кого «Настройки» есть, тот приходит туда
// плиткой, и второй пункт был бы дублем.
// ===========================================================================
const withStaffHours = (sh, fn) => {
    const was = globalThis.window.easymed;
    globalThis.window.easymed = { state: { user: { id: 7, role: 'nurse', ...(sh ? { staff_hours: sh } : {}) } } };
    try { return fn(); } finally { globalThis.window.easymed = was; }
};

test('STAFF_HOURS_V1: «Рабочие часы» — пункт меню: есть в NAV, в роутере, в крошках, личный и НЕ в PARENT_OF', () => {
    assert.ok(navIds().has('my-staff-hours'), 'пункта «Рабочие часы» нет в боковом меню');
    assert.ok(routedViews().has('my-staff-hours'), 'у #my-staff-hours нет ветки маршрута');
    assert.ok(crumbKeys().has('my-staff-hours'), '#my-staff-hours не назван в CRUMBS');
    assert.equal('my-staff-hours' in parentTable(), false, 'у пункта бокового меню появилась кнопка «назад»');
    assert.ok(perms.PERSONAL_VIEWS.has('my-staff-hours'), 'личный пункт стал бы домашним экраном заведующей');
    assert.match(shellSrc, /view === 'my-staff-hours'\) return \{ view: 'staff-hours'/, 'адрес не пересылает на экран «Рабочие часы»');
});

test('STAFF_HOURS_V1: пункт видит заведующий без «Настроек»; регистратор — нет; у кого «Настройки» есть — дубля нет', () => {
    try {
        // Старшая медсестра — заведующая отделением: «Настроек» роль не даёт, сервер сказал view.
        perms.setEffectiveFromRole(role('senior_nurse', ['patients', 'procedures']));
        assert.equal(perms.isModuleAllowed('settings'), false, 'подготовка: «Настроек» у роли нет');
        assert.equal(withStaffHours({ view: true, edit: true }, () => perms.isModuleAllowed('my-staff-hours')), true,
            'заведующая без «Настроек» не видит дороги к часам своего отдела');
        assert.equal(withStaffHours({ view: true, edit: true }, () => perms.isRouteAllowed('my-staff-hours')), true);
        assert.equal(withStaffHours({ view: true, edit: false }, () => perms.isModuleAllowed('my-staff-hours')), true, '«Просмотр» — тоже дорога');

        // Регистратор: не заведует, права нет — пункта нет, адрес закрыт.
        perms.setEffectiveFromRole(role('registrar', ['patients', 'crm']));
        assert.equal(withStaffHours(null, () => perms.isModuleAllowed('my-staff-hours')), false);
        assert.equal(withStaffHours({ view: false, edit: false }, () => perms.isModuleAllowed('my-staff-hours')), false);
        assert.equal(withStaffHours(null, () => perms.isRouteAllowed('my-staff-hours')), false);

        // Заведующий С «Настройками» — приходит плиткой; второго пункта нет.
        perms.setEffectiveFromRole(role('doctor', ['patients', 'settings']));
        assert.equal(perms.isModuleAllowed('settings'), true, 'подготовка: «Настройки» открыты');
        assert.equal(withStaffHours({ view: true, edit: true }, () => perms.isModuleAllowed('my-staff-hours')), false, 'дубль пункта у роли с «Настройками»');

        // Администратор (полный доступ): «Рабочие часы» — плитка «Настроек», дубля нет.
        perms.setFullAccess('Admin');
        assert.equal(withStaffHours({ view: true, edit: true }, () => perms.isModuleAllowed('my-staff-hours')), false, 'администратор видит пункт дважды');
        assert.equal(withStaffHours({ view: true, edit: true }, () => perms.isRouteAllowed('my-staff-hours')), true);
    } finally { perms.setFullAccess('Admin'); }
});

// LIVE_AUDIT_FIX_V1 (A7) — «Календарь записи» только ролям, которым сервер
// отдаёт сетку (calendar.js BOOK_ROLES); медсестра/касса/лаборатория с
// картотекой больше не видят вкладку, которая у них пустая.
test('LIVE_AUDIT_FIX_V1: календарь записи — admin/registrar/doctor/callcenter; медсестре, кассе, лаборатории — нет', () => {
    const calSrc = fs.readFileSync(path.resolve(HERE, '..', '..', '..', '..', 'server', 'services', 'rpc', 'calendar.js'), 'utf8');
    assert.ok(calSrc.includes("const BOOK_ROLES = [" + perms.CALENDAR_ROLES.map((r) => "'" + r + "'").join(', ') + '];'), 'роли календаря разошлись с сервером');
    try {
        for (const [code, want] of [['registrar', true], ['doctor', true], ['callcenter', true], ['nurse', false], ['cashier', false], ['lab', false]]) {
            perms.setEffectiveFromRole(role(code, ['patients']));
            perms.setActorRoles([code]);
            assert.equal(perms.isModuleAllowed('appointments'), want, code + ': вкладка календаря');
            assert.equal(perms.isRouteAllowed('appointments'), want, code + ': маршрут календаря');
        }
    } finally {
        perms.setActorRoles([]);
        perms.setFullAccess();
    }
});

// DOCTOR_CARD_VIA_LINE_V1 (2026-11-23) — врачу без раздела «Пациенты» карта пациента открывается только
// из кабинета (адрес несёт строку кабинета viaLine; саму строку проверяет сервер). Без строки — прежний
// отказ; без кабинета — отказ и со строкой. Оболочка (admin.js) ставит такой карте свою панель на строку.
test('DOCTOR_CARD_VIA_LINE_V1: карта пациента из кабинета — только со строкой кабинета и только у роли с кабинетом', () => {
    perms.setEffectiveFromRole(role('doctor', ['consultation'], { consultation: 'editor' }));
    assert.equal(perms.isRouteAllowed('patient-card'), false, 'стенд: у роли нет «Пациентов»');
    assert.equal(perms.canOpenPatientCardVia({ id: 'p-1', viaLine: 61 }), true, 'карта из кабинета закрыта');
    assert.equal(perms.canOpenPatientCardVia({ id: 'p-1' }), false, 'без строки кабинета карта открылась');
    assert.equal(perms.canOpenPatientCardVia({ id: 'p-1', viaLine: 'x' }), false);
    perms.setEffectiveFromRole(role('cashier', ['cashier'], { cashier: 'admin' }));
    assert.equal(perms.canOpenPatientCardVia({ id: 'p-1', viaLine: 61 }), false, 'карта из кабинета у роли без кабинета');
    perms.setFullAccess('Admin');
    const shell = fs.readFileSync(path.join(HERE, '..', '..', 'admin.js'), 'utf8');
    assert.ok(shell.includes("if (view === 'patient-card'      && payload?.viaLine)   return `patient-card:via:${payload.viaLine}`;"),
        'карта из кабинета делит панель с обычной картой — её «Нет доступа» осталось бы в кэше');
    assert.equal((shell.match(/canOpenPatientCardVia\(/g) || []).length, 2, 'обе двери оболочки (монтирование и отрисовка) не знают про карту из кабинета');
});

// INPATIENT_REQUIRED_V1 (ревью) — «Настройки → Стационар» открываются главному врачу и
// администратору и БЕЗ раздела «Настройки»: роль «Главный врач» по умолчанию его не имеет,
// вход у него — кнопка на доске стационара. Прочим кодам ролей — нет и с «Настройками»; роль
// клиники без кода роли — как прежде, по «Настройкам». «Назад» с этой страницы у того, кому
// «Настройки» закрыты, ведёт на доску стационара (admin.js BACK_ALT_OF), а не в «Нет доступа».
test('INPATIENT_REQUIRED_V1 (ревью): «Настройки → Стационар» — главному врачу и администратору без «Настроек»; прочим кодам — нет; «назад» — на доску', () => {
    try {
        for (const code of ['head_doctor', 'admin']) {
            perms.setEffectiveFromRole(role(code, ['patients', 'beds'], { beds: 'editor' }));
            assert.equal(perms.isRouteAllowed('settings'), false, 'стенд: «Настройки» открыты');
            assert.equal(perms.isRouteAllowed('inpatient-settings'), true, code + ' без «Настроек» — страница закрыта');
            assert.equal(perms.isRouteAllowed('admissions'), true, code + ': доска стационара, куда ведёт «назад», закрыта');
        }
        for (const code of ['doctor', 'nurse', 'senior_nurse', 'registrar', 'cashier']) {
            perms.setEffectiveFromRole(role(code, ['patients', 'beds', 'settings'], { beds: 'editor' }));
            assert.equal(perms.isRouteAllowed('inpatient-settings'), false, code + ': страница открылась');
        }
        perms.setEffectiveFromRole(role('Своя роль', ['patients', 'beds'], { beds: 'editor' }));
        assert.equal(perms.isRouteAllowed('inpatient-settings'), false, 'своя роль без «Настроек»');
        perms.setEffectiveFromRole(role('Своя роль', ['settings']));
        assert.equal(perms.isRouteAllowed('inpatient-settings'), true, 'своя роль с «Настройками» — как прежде');
    } finally {
        perms.setFullAccess('Admin');
    }
    assert.match(shellSrc, /const BACK_ALT_OF = \{ 'inpatient-settings': 'admissions' \};/, '«назад» без «Настроек» ведёт не на доску');
    assert.equal(parentTable()['inpatient-settings'], 'settings', 'родитель страницы — по-прежнему «Настройки»');
});
