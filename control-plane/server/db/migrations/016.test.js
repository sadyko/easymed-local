import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

test('016 KEY_REPLACEMENT_V1: no clinic has a replacement key waiting until the vendor issues one', () => {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO clinics (clinic_id, name, unlock_secret) VALUES ('c-1','A','s')").run();
  assert.equal(db.prepare("SELECT key_issued_at k FROM clinics WHERE clinic_id = 'c-1'").get().k, null);
});
