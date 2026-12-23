// LIS_TWO_WAY_V1 — по проводу: переадресатор спрашивает, Easy-Med отвечает ZRO^Z02;
// вопрос прибор не заводит; прежний QRY^Q02 прибора — «заказов нет», как прежде.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { startLisListeners, stopLisListeners } from './index.js';
import { bindPanel } from '../test-helpers/lisproxy-clinic.js';

const VT = 0x0b, FS = 0x1c;
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
function ask(port, text) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => sock.write(Buffer.concat([Buffer.from([VT]), Buffer.from(text, 'utf8'), Buffer.from([FS, 0x0d])])));
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); const e = buf.indexOf(FS); if (e >= 0) { sock.destroy(); resolve(buf.subarray(1, e).toString('utf8')); } });
    sock.on('error', reject);
  });
}

test('ZQO^Z01 по проводу: ответ ZRO^Z02 FOUND; незнакомый прибор не заводится', async () => {
  const db = openDb(':memory:');
  migrate(db);
  db.exec(`INSERT INTO patients (id, full_name, last_name, first_name, gender) VALUES (1, 'Тестова Анна', 'Тестова', 'Анна', 'female');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES (10, 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'scheduled');
    INSERT INTO services (id, name, is_lab, specimen) VALUES (1, 'ОАК', 1, 'Кровь');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES (100, 10, 1, 'collected', strftime('%Y-%m-%dT%H:%M:%SZ','now'));`);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app, orders_out)
              VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '127.0.0.1', 2575, 1, 1, 1, 'XN-350', 1)`).run();
  bindPanel(db, { id: 1, serviceId: 1, deviceId: 1, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC']] });
  const port = await freePort();
  const prev = process.env.LIS_PORT;
  process.env.LIS_PORT = String(port);
  try {
    await startLisListeners(db, { log: () => {} });
    const reply = await ask(port, 'MSH|^~\\&|XN-350|LabPC|EasyMed||20261223101500||ZQO^Z01|Q1|P|2.3.1\rZQO|1|ONE|00000100\r');
    const s = reply.split('\r');
    assert.equal(s[0].split('|')[8], 'ZRO^Z02');
    assert.equal(s[1], 'MSA|AA|Q1');
    assert.equal(s[2], 'ZRS|1|FOUND|1|');
    assert.equal(s[3], 'ZPT|1|00000100|Тестова^Анна^|F||Кровь');
    const none = await ask(port, 'MSH|^~\\&|BS-200|LabPC|EasyMed||20261223101500||ZQO^Z01|Q2|P|2.3.1\rZQO|1|ONE|00000100\r');
    assert.equal(none.split('\r')[2], 'ZRS|1|NONE|0|device_unknown');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lab_devices').get().n, 1, 'вопрос BS-200 не завёл находку');
  } finally {
    await stopLisListeners();
    if (prev === undefined) delete process.env.LIS_PORT; else process.env.LIS_PORT = prev;
    db.close();
  }
});
