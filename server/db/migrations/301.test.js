// 301 — STAFF_HOURS_V1: исключения графика и журнал «Кто менял».
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

test('301: таблицы, проверки, каскад', () => {
  const db = openDb(':memory:'); migrate(db);
  try {
    db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (5, 'n1', 'x', 'nurse', 'Медсестра Тестова')").run();
    const ins = db.prepare('INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, hours) VALUES (?,?,?,?,?,?)');
    ins.run('u1', 5, 'vacation', '2026-12-01', '2026-12-10', null);
    assert.throws(() => ins.run('u2', 5, 'trip', '2026-12-01', '2026-12-01', null), /CHECK/);
    assert.throws(() => ins.run('u3', 5, 'sick', '2026-12-10', '2026-12-01', null), /CHECK/);
    assert.throws(() => ins.run('u4', 5, 'hours', '2026-12-01', '2026-12-01', null), /CHECK/);
    assert.throws(() => ins.run('u5', 5, 'vacation', '2026-12-01', '2026-12-01', '{}'), /CHECK/);
    assert.throws(() => ins.run('u1', 5, 'sick', '2026-12-20', '2026-12-21', null), /UNIQUE/);
    ins.run('u6', 5, 'hours', '2026-12-11', '2026-12-11', '{"enabled":true,"from":"10:00","to":"14:00"}');
    const row = db.prepare("SELECT * FROM staff_hours_exceptions WHERE uid = 'u1'").get();
    assert.equal(row.cancelled_at, null, 'новое исключение действует');
    assert.match(row.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    db.prepare("INSERT INTO staff_hours_log (user_id, actor_id, action, before, after) VALUES (5, NULL, 'week', '{}', '{}')").run();
    assert.equal(db.prepare('SELECT impact FROM staff_hours_log').get().impact, 0);
    db.prepare('DELETE FROM users WHERE id = 5').run();
    assert.equal(db.prepare('SELECT COUNT(*) n FROM staff_hours_exceptions').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM staff_hours_log').get().n, 0);
  } finally { db.close(); }
});

test('301: кто завёл и кто менял — уходят в NULL, запись остаётся', () => {
  const db = openDb(':memory:'); migrate(db);
  try {
    db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (5, 'n1', 'x', 'nurse', 'Медсестра Тестова'), (6, 'h1', 'x', 'admin', 'Заведующая Тестова')").run();
    db.prepare("INSERT INTO staff_hours_exceptions (uid, user_id, kind, date_from, date_to, created_by) VALUES ('a', 5, 'sick', '2026-12-01', '2026-12-02', 6)").run();
    db.prepare("INSERT INTO staff_hours_log (user_id, actor_id, action, impact) VALUES (5, 6, 'exception_add', 2)").run();
    db.prepare('DELETE FROM users WHERE id = 6').run();
    assert.equal(db.prepare("SELECT created_by FROM staff_hours_exceptions WHERE uid = 'a'").get().created_by, null);
    assert.equal(db.prepare('SELECT actor_id FROM staff_hours_log').get().actor_id, null);
  } finally { db.close(); }
});

test('301: индексы для окна календаря и журнала', () => {
  const db = openDb(':memory:'); migrate(db);
  try {
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('staff_hours_exceptions', 'staff_hours_log')").all().map((r) => r.name);
    assert.ok(idx.includes('idx_staff_hours_exc_user'), idx.join(','));
    assert.ok(idx.includes('idx_staff_hours_log_user'), idx.join(','));
  } finally { db.close(); }
});
