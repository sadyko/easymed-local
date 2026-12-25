// LAB_RERUN_V1 (решение владельца 2026-12-25) — «Повторить анализ» на настоящем экране лаборатории и
// настоящем сервере (lab-real-app-harness.mjs). docs/specs/2026-12-25-lab-rerun-design.md.
//
// Посчитанную пробирку прибор снова не получает («заказов нет»). Повторить нарочно — кнопка у строки
// со значениями прибора, пока результат не выдан: отметка по часам сервера, строка показывает «Повтор
// заказан» и «Отменить», вопрос прибора о пробирке получает тесты строки. Пациент «Пробный Пётр» —
// выдуманный, номера выдуманные.
process.env.TZ = 'Asia/Tashkent';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { body, toasts, startApp, settle, walk, textOf } from './lab-real-app-harness.mjs';
import { bindPanel } from '../../../../server/test-helpers/lisproxy-clinic.js';
import { worklistLines } from '../../../../server/lis/ingest.js';
import { STRINGS } from '../i18n-strings.js';

const { setFullAccess } = await import('../permissions.js');
const { renderLaboratory } = await import('../views/laboratory.js');
setFullAccess(true);

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

function seed(db) {
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out)
      VALUES (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1, 1);
    INSERT INTO patients (id, full_name, mrn, gender, date_of_birth) VALUES (7, 'Пробный Пётр Тестович', 'T-7', 'male', '1980-01-01');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES (20, 7, ${NOW}, 'arrived');
    INSERT INTO services (id, name, price, is_lab, active, specimen) VALUES
      (41, 'Общий анализ крови', 50000, 1, 1, 'Кровь'), (46, 'Ретикулоциты', 40000, 1, 1, 'Кровь'), (47, 'Время свертываемости', 20000, 1, 1, 'Кровь');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (101, 20, 41, 'resulted', ${NOW}), (102, 20, 46, 'resulted', ${NOW}), (103, 20, 47, 'resulted', ${NOW});
    INSERT INTO lab_results (visit_service_id, parameter, value, source, entered_at) VALUES
      (101, 'Лейкоциты', '13', 'analyzer', strftime('%Y-%m-%dT%H:%M:%SZ','now','-120 seconds')),
      (101, 'Гемоглобин', '140', 'analyzer', strftime('%Y-%m-%dT%H:%M:%SZ','now','-120 seconds')),
      (102, 'Ретикулоциты', '1.5', 'analyzer', strftime('%Y-%m-%dT%H:%M:%SZ','now','-120 seconds')),
      (103, 'Время свертываемости', '5', 'manual', ${NOW});`);
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 3, name: 'Ретикулоциты', lines: [['RET', 'Ретикулоциты', 'RET']] });
}
async function mount() {
  const app = await startApp(seed);
  const root = body.appendChild(document.createElement('div'));
  await renderLaboratory(root, { tabId: 't-rerun' });
  await settle(16);
  return { ...app, root, close: () => { root.remove(); app.close(); } };
}
const buttons = (root, s) => walk(root).filter((n) => n.tagName === 'BUTTON' && textOf(n).includes(s));
// Кнопка строки анализа: ближайший предок кнопки, где названа услуга, — строка; другая услуга в нём не названа.
const NAMES = ['Общий анализ крови', 'Ретикулоциты', 'Время свертываемости'];
function rowButton(root, service, label) {
  return buttons(root, label).find((b) => {
    let n = b.parentNode;
    while (n && !NAMES.some((x) => textOf(n).includes(x))) n = n.parentNode;
    return !!n && textOf(n).includes(service) && NAMES.filter((x) => textOf(n).includes(x)).length === 1;
  }) || null;
}
const ask = (db) => { const w = worklistLines(db, { deviceId: 3, orderId: 90000101, bare: true, shown: '90000101' }); return w.ok ? w.codes : w.reason; };

test('экран: «Повторить анализ» у строк со значениями прибора; нажали — «Повтор заказан» и «Отменить», прибор получает тесты строки; «Отменить» — снова «заказов нет»', async (t) => {
  const app = await mount();
  t.after(() => app.close());
  const { db, root } = app;
  assert.equal(ask(db), 'done', 'посчитано — прибору нечего');
  // ОАК и RET — значения прибора: кнопка у каждой; «Время свертываемости» — руками: кнопки нет.
  assert.equal(buttons(root, 'Повторить анализ').length, 2, 'кнопки — у двух строк со значениями прибора');
  assert.ok(!textOf(root).includes('Повтор заказан'));
  toasts.length = 0;
  const btn = rowButton(root, 'Общий анализ крови', 'Повторить анализ');
  assert.ok(btn, 'кнопка — в строке ОАК');
  assert.equal(rowButton(root, 'Время свертываемости', 'Повторить анализ'), null, 'значения руками — кнопки нет');
  btn.click();
  await settle(16);
  const at = db.prepare('SELECT lab_rerun_at FROM visit_services WHERE id = 101').get().lab_rerun_at;
  const other = db.prepare('SELECT lab_rerun_at FROM visit_services WHERE id = 102').get().lab_rerun_at;
  assert.ok(at, 'отметка — у первой строки (ОАК)');
  assert.equal(other, null);
  assert.match(at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, 'часы сервера, формат приёма');
  assert.ok(toasts.some((s) => s.startsWith('Повтор заказан: прибор получит тесты этого анализа')), toasts.join(' | '));
  assert.ok(textOf(root).includes('Повтор заказан'), 'строка показывает отметку');
  assert.equal(buttons(root, 'Повторить анализ').length, 1, 'у отмеченной строки кнопки нет');
  const cancel = rowButton(root, 'Общий анализ крови', 'Отменить');
  assert.ok(cancel, '«Отменить» у отмеченной строки');
  assert.deepEqual(ask(db), ['WBC', 'HGB'], 'вопрос прибора — тесты ОАК');
  cancel.click();
  await settle(16);
  assert.equal(db.prepare('SELECT lab_rerun_at FROM visit_services WHERE id = 101').get().lab_rerun_at, null);
  assert.ok(!textOf(root).includes('Повтор заказан'));
  assert.equal(buttons(root, 'Повторить анализ').length, 2);
  assert.equal(ask(db), 'done');
});

test('экран: выданная строка — кнопки нет; отказ сервера (результат выдан в другой вкладке) — словами, отметки нет', async (t) => {
  const app = await mount();
  t.after(() => app.close());
  const { db, root } = app;
  db.prepare("UPDATE visit_services SET status = 'completed' WHERE id = 101").run();   // выдан в другой вкладке
  toasts.length = 0;
  rowButton(root, 'Общий анализ крови', 'Повторить анализ').click();
  await settle(16);
  assert.ok(toasts.includes('Результат уже выдан — повтор прибором не заказывается.'), toasts.join(' | '));
  assert.equal(db.prepare('SELECT lab_rerun_at FROM visit_services WHERE id = 101').get().lab_rerun_at, null);
});

test('словарь: слова кнопки и сообщений — ru, en, uz; «Повторить анализ» — не «Повторить» (то — «Попробовать снова»)', () => {
  for (const s of ['Повторить анализ', 'Повтор заказан', 'Повтор заказан: прибор получит тесты этого анализа при следующем вопросе о пробирке', 'Повтор отменён',
    'все анализы пробирки уже выполнены — повтор: «Повторить анализ» в лаборатории']) {
    assert.ok(STRINGS[s] && STRINGS[s].ru === s && STRINGS[s].en && STRINGS[s].uz, s);
  }
  assert.equal(STRINGS['Повторить анализ'].en, 'Repeat test');
  assert.notEqual(STRINGS['Повторить анализ'].en, STRINGS['Повторить'].en);
});
