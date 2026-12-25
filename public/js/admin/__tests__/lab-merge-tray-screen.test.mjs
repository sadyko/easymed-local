// LAB_MERGE_TRAY_V1 (решение владельца 2026-12-25) — объединили карты: настоящий экран лаборатории на
// настоящем сервере (lab-real-app-harness.mjs). docs/specs/2026-12-25-lab-merge-tray-design.md.
//
// Карточка читает след перехода (мигр. 311) «*» очереди и печатает номер дня ОСТАВЛЕННОЙ карты, хотя
// строка дубля старше: номер дубля уже на его пробирке, и приём его в «Привязать» отправит. Вопрос
// прибора о напечатанном номере — тесты оставленной карты, о номере дубля — «заказов нет».
// Пациент «Пробный Пётр» (две карты одного человека, выдуманные), номера выдуманные.
process.env.TZ = 'Asia/Tashkent';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { body, printed, toasts, startApp, settle, buttonByText } from './lab-real-app-harness.mjs';
import { bindPanel } from '../../../../server/test-helpers/lisproxy-clinic.js';
import { worklistLines } from '../../../../server/lis/ingest.js';
import { mergePatientsRpc } from '../../../../server/services/rpc/patient-merge.js';

const { setFullAccess } = await import('../permissions.js');
const { renderLaboratory } = await import('../views/laboratory.js');
setFullAccess(true);

const AT = (sec) => `strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime'), '+${sec} seconds', 'utc')`;
const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

function seed(db) {
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out)
      VALUES (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1, 1);
    INSERT INTO patients (id, full_name, mrn, gender, date_of_birth) VALUES
      (7, 'Пробный Пётр Тестович', 'T-7', 'male', '1980-01-01'), (8, 'Пробный Пётр', 'T-8', 'male', '1980-01-01');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES (20, 7, ${NOW}, 'arrived'), (30, 8, ${NOW}, 'arrived');
    INSERT INTO services (id, name, price, is_lab, active, specimen) VALUES (41, 'Общий анализ крови', 50000, 1, 1, 'Кровь');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sample_collected_at, lab_drawn_at) VALUES
      (101, 30, 41, 'collected', ${AT(60)}, ${AT(120)}, ${AT(120)}),   -- дубль: ОАК взят, на пробирке 90000101
      (105, 20, 41, 'queued', ${AT(200)}, NULL, NULL);                 -- оставленная: ОАК ждёт забора`);
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
}

async function mount(seedFn) {
  const app = await startApp(seedFn);
  const root = body.appendChild(document.createElement('div'));
  await renderLaboratory(root, { tabId: 't-merge' });
  await settle(16);
  return { ...app, root, close: () => { root.remove(); app.close(); } };
}
/** Напечатанные номера «Штрих-кода» (одно окно); окна нет — []. */
async function printDay(root) {
  const btn = buttonByText(root, 'Штрих-код');
  assert.ok(btn, '«Штрих-код» на карточке');
  printed.length = 0;
  toasts.length = 0;
  btn.click();
  await settle(4);
  assert.ok(printed.length <= 1, 'одно окно этикеток');
  return printed.length ? [...new Set(printed[0].match(/\b(9\d{7}|0{4}\d{4})\b/g) || [])].sort() : [];
}
const ask = (db, number) => {
  const w = worklistLines(db, { deviceId: 3, orderId: Number(number), bare: true, shown: number });
  return w.ok ? [w.codes, w.lineIds] : [w.reason];
};

test('до объединения: у каждой карты свой номер дня', async (t) => {
  const app = await mount(seed);
  t.after(() => app.close());
  const codes = await printDay(app.root);
  assert.equal(codes.length, 1, JSON.stringify(codes));
  assert.ok(['90000101', '90000105'].includes(codes[0]), codes[0]);
});

test('после объединения: «Штрих-код» — номер оставленной карты (90000105), не дубля; прибор — её тесты, номер дубля — «заказов нет»', async (t) => {
  const app = await mount((db) => {
    seed(db);
    mergePatientsRpc(db, { keep_id: 7, drop_id: 8 }, { id: 1, role: 'admin', full_name: 'Администратор' });
  });
  t.after(() => app.close());
  assert.deepEqual(await printDay(app.root), ['90000105'], 'без следа перехода карточка напечатала бы 90000101 — номер пробирки дубля');
  assert.deepEqual(ask(app.db, '90000105'), [['WBC', 'HGB'], [105]]);
  assert.deepEqual(ask(app.db, '90000101'), ['merged']);
});
