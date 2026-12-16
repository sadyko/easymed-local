// SERVICE_LIST_FULL_V1 (клиника, 2026-12-16) — КАТАЛОГ УСЛУГ ЧИТАЕТСЯ ЦЕЛИКОМ.
//
// «Added services cannot be found when editing the doctor's services»: список услуг в карточке
// сотрудника, мастере, быстрой регистрации, CRM и карте обрывался на тысячной (в кабинете врача —
// на пятисотой) по алфавиту. Услуга есть, а найти её поиском нельзя — поиск идёт по загруженному.
// Предела не нужно: сервер отдаёт каталог целиком. Тест держит все чтения каталога разом.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function* files(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['__tests__', 'vendor', 'node_modules'].includes(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) yield* files(p); else if (/\.m?js$/.test(e.name)) yield p;
    }
}
// Комментарии — прочь: условие запроса однажды уже оказалось внутри комментария (касса, «Заменить услугу»).
const bare = (src) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;,)])\/\/[^\n]*/g, '$1');

/** Цепочка вызовов после from('services'): .select(…).eq(…)… — до конца цепочки. */
function chain(src, at) {
    let i = at;
    for (;;) {
        const m = /^\s*\.\s*([a-zA-Z]+)\s*\(/.exec(src.slice(i));
        if (!m) return src.slice(at, i);
        let depth = 1; let j = i + m[0].length; let q = null;
        for (; depth > 0 && j < src.length; j++) {
            const c = src[j];
            if (q) { if (c === '\\') j++; else if (c === q) q = null; } else if (c === "'" || c === '"' || c === '`') q = c;
            else if (c === '(') depth++; else if (c === ')') depth--;
        }
        if (['then', 'catch', 'finally'].includes(m[1])) return src.slice(at, i);
        i = j;
    }
}
const reads = [];
for (const f of files(ROOT)) {
    const src = bare(fs.readFileSync(f, 'utf8'));
    const re = /from\(\s*['"]services['"]\s*\)/g;
    let m;
    while ((m = re.exec(src))) {
        const c = chain(src, m.index + m[0].length);
        if (/\.\s*select\s*\(/.test(c) && !/\.\s*(insert|update|delete|upsert)\s*\(/.test(c)) reads.push({ f: path.basename(f), c });
    }
}

test('ни один список услуг не обрывается: у чтения каталога нет .limit()', () => {
    assert.ok(reads.length >= 20, 'проверка не видит чтений каталога: ' + reads.length);
    for (const f of ['employees.js', 'visit-wizard.js', 'fast-registration.js', 'crm.js', 'patient-card.js', 'doctor-room.js', 'settings-hub.js', 'ward-beds.js', 'cashier-line-fix.js']) {
        assert.ok(reads.some((r) => r.f === f), 'в ' + f + ' чтение каталога не найдено — проверка его пропустила');
    }
    const cut = reads.filter((r) => /\.\s*limit\s*\(/.test(r.c) && !/\.\s*(eq|in)\s*\(\s*'id'/.test(r.c));
    assert.deepEqual(cut.map((r) => r.f + ': ' + r.c.replace(/\s+/g, ' ')), [], 'список услуг снова обрывается');
});

// Владелец, 2026-12-16: «check the registrator adding visit window, there too it was limited».
// Календарь, калькулятор и «+Услуги» читают каталог через safeSelect — мимо проверки выше.
test('окна записи регистратуры: каталог в окне выбора услуги читается без предела', () => {
    const src = bare(fs.readFileSync(path.join(ROOT, 'admin/views/service-picker-modal.js'), 'utf8'));
    const calls = src.match(/safeSelect\('services',[\s\S]*?ROUTE_SELECT\)/g) || [];
    assert.equal(calls.length, 1, 'чтение каталога в окне выбора услуги не найдено — проверка его пропустила');
    assert.doesNotMatch(calls[0], /limit\(/);
    const fn = /async function safeSelect[\s\S]*?\n}/.exec(src);
    assert.ok(fn && !/limit\(/.test(fn[0]), 'safeSelect снова обрывает список');
});

test('лаборатория: бланки анализов читаются целиком — у услуги за пятисотым бланком он есть', () => {
    const src = bare(fs.readFileSync(path.join(ROOT, 'admin/views/laboratory.js'), 'utf8'));
    const re = /from\('lab_panels'\)/g; let m, seen = 0;
    while ((m = re.exec(src))) {
        const c = chain(src, m.index + m[0].length);
        if (!/eq\('active', true\)/.test(c) || !/service_id/.test(c)) continue;
        seen++;
        assert.doesNotMatch(c, /limit\(/, 'список бланков снова обрывается: ' + c.replace(/\s+/g, ' '));
    }
    assert.ok(seen >= 1, 'чтение бланков не найдено');
});

test('касса «Заменить услугу»: только действующие услуги, по алфавиту', () => {
    const r = reads.find((x) => x.f === 'cashier-line-fix.js');
    assert.match(r.c, /\.eq\('active', 1\)/);
    assert.match(r.c, /\.order\('name'/);
});

test('сервер отдаёт каталог целиком: 1 500 услуг — 1 500 строк, последняя по алфавиту на месте', async () => {
    const { openDb } = await import('../../../../server/db/connection.js');
    const { migrate } = await import('../../../../server/db/migrate.js');
    const { compile } = await import('../../../../server/db/query-compiler.js');
    const db = openDb(':memory:');
    migrate(db);
    const ins = db.prepare('INSERT INTO services (name, price, active) VALUES (?, 1000, 1)');
    db.transaction(() => { for (let i = 1; i <= 1500; i++) ins.run('Услуга ' + String(i).padStart(4, '0')); })();
    const before = db.prepare('SELECT COUNT(*) c FROM services WHERE active = 1').get().c;
    const { sql, params } = compile({ table: 'services', op: 'select', columns: 'id, name, price', filters: [{ col: 'active', op: 'eq', val: 1 }], order: [{ col: 'name', ascending: true }] },
        { id: 1, role: 'admin', extra_roles: [] }, { db });
    const rows = db.prepare(sql).all(...params);
    assert.equal(rows.length, before);
    assert.ok(rows.some((r) => r.name === 'Услуга 1500'));
    db.close();
});
