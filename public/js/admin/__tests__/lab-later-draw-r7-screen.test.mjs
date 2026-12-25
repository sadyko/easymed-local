// LAB_LATER_DRAW_V1 — ревью R7 (F1, F1b, F3): настоящий экран лаборатории на настоящем сервере
// (lab-real-app-harness.mjs). docs/specs/2026-12-24-lab-tube-colors-design.md, раздел «R7».
//
// F1, F1b. Карточка прятала из списка строки «услуга возвращена» без результата (withoutRefundedIdle)
// и считала этикетки по оставшимся: забор возвращённой утренней строки и номер её группы пропадали
// (у сервера — D-R6-3 — они в счёте). Карточка печатала номер дня там, где приём ждал свою этикетку,
// и при повторной печати — номер другой строки. Теперь этикетки — по ВСЕМ строкам очереди (labelRows),
// фильтр — только для списка. Результаты не прочитались — моменты забора по первому результату
// неизвестны: этикеток пробирок нет (как без возвратов), а набор строк — тот же.
// F3. Два прибора одной модели: заборы и группы — по модели (lab_devices.profile), как у приёма.
// Не прочиталась настройка анализаторов — этикеток пробирок нет (при сомнении — не общий номер).
// Пациент «Пробный Пётр» (выдуманный), номера выдуманные.
process.env.TZ = 'Asia/Tashkent';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { body, printed, toasts, startApp, settle, walk, buttonByText } from './lab-real-app-harness.mjs';
import { bindPanel } from '../../../../server/test-helpers/lisproxy-clinic.js';
import { worklistLines } from '../../../../server/lis/ingest.js';

const { setFullAccess } = await import('../permissions.js');
const { renderLaboratory } = await import('../views/laboratory.js');
setFullAccess(true);

const AT = (sec) => `strftime('%Y-%m-%dT%H:%M:%SZ', date('now', 'localtime'), '+${sec} seconds', 'utc')`;
const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

function base(db) {
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out)
      VALUES (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1, 1);
    INSERT INTO patients (id, full_name, mrn, gender, date_of_birth) VALUES (7, 'Пробный Пётр Тестович', 'T-7', 'male', '1980-01-01');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES (20, 7, ${NOW}, 'arrived'), (21, 7, ${NOW}, 'arrived');
    INSERT INTO services (id, name, price, is_lab, active, specimen) VALUES
      (41, 'Общий анализ крови', 50000, 1, 1, 'Кровь'), (46, 'Ретикулоциты', 40000, 1, 1, 'Кровь'), (49, 'Гемоглобин', 30000, 1, 1, 'Кровь');`);
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 3, name: 'Ретикулоциты', lines: [['RET', 'Ретикулоциты', 'RET']] });
  bindPanel(db, { id: 49, serviceId: 49, deviceId: 3, name: 'Гемоглобин', lines: [['HGB', 'Гемоглобин', 'HGB']] });
}
// Утренний ОАК (101) взят в секунду 120; днём — «Ретикулоциты» (102), и в F1b — «Гемоглобин» (103).
const MORNING = `(101, 20, 41, 'collected', ${AT(60)}, ${AT(120)}, ${AT(120)})`;

/** Сбой чтения таблицы table у браузера (сервер на месте): ответ 500 вместо строк. */
function failRead(table) {
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    let b = null; try { b = init.body ? JSON.parse(init.body) : null; } catch { b = null; }
    if (String(url).startsWith('/api/db') && b && b.table === table) {
      return { ok: false, status: 500, json: async () => ({ error: { code: 'internal', message: 'сбой чтения' } }) };
    }
    return inner(url, init);
  };
}
async function mount(seed, { fail = null } = {}) {
  const app = await startApp(seed);
  if (fail) failRead(fail);
  const root = body.appendChild(document.createElement('div'));
  await renderLaboratory(root, { tabId: 't-r7' });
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
const server = (db, number) => {
  const w = worklistLines(db, { deviceId: 3, orderId: Number(number), bare: true, shown: number });
  return [w.codes, w.lineIds];
};

test('R7 F1: утренний ОАК взят и возвращён кассой без результата, днём «Ретикулоциты» — карточка печатает свою этикетку RET, как ждёт приём', async (t) => {
  const app = await mount((db) => {
    base(db);
    db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sample_collected_at, lab_drawn_at) VALUES
      ${MORNING}, (102, 21, 46, 'queued', ${AT(600)}, NULL, NULL);
      INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 101, 1);`);
  });
  t.after(() => app.close());
  assert.deepEqual(await printDay(app.root), ['00000102'], 'карточка (возвращённая утренняя строка — в счёте заборов)');
  assert.deepEqual(server(app.db, '00000102'), [['RET'], [102]], 'приём по своей этикетке — RET');
});

test('R7 F1b: номер поздней группы — возвращённая без результата строка (RET), в группе ещё HGB: повторная печать — тот же 00000102', async (t) => {
  const app = await mount((db) => {
    base(db);
    db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sample_collected_at, lab_drawn_at) VALUES
      ${MORNING}, (102, 21, 46, 'queued', ${AT(600)}, NULL, NULL), (103, 21, 49, 'queued', ${AT(610)}, NULL, NULL);
      INSERT INTO pay_refund_releases (kind, line_id, invoice_id) VALUES ('out', 102, 1);`);
  });
  t.after(() => app.close());
  assert.deepEqual(await printDay(app.root), ['00000102', '90000101']);
  assert.deepEqual(server(app.db, '00000102'), [['HGB'], [103]], 'приём по номеру группы — HGB');
});

test('R7 F1: результаты не прочитались — утренний забор по первому результату карточке не виден: этикеток пробирок нет, сказано почему; строки списка — на месте', async (t) => {
  // ОАК без «Проба взята», взят по первому результату (секунда 130): сервер видит забор, карточка без результатов — нет.
  const app = await mount((db) => {
    base(db);
    db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (101, 20, 41, 'resulted', ${AT(60)}), (102, 21, 46, 'queued', ${AT(600)});
      INSERT INTO lab_results (visit_service_id, parameter, value, created_at) VALUES (101, 'Лейкоциты', '7.25', ${AT(130)});`);
  }, { fail: 'lab_results' });
  t.after(() => app.close());
  assert.deepEqual(server(app.db, '00000102'), [['RET'], [102]], 'сервер ждёт свою этикетку RET');
  const shown = walk(app.root).map((n) => n.attrs && n.attrs['data-vs']).filter(Boolean).sort();
  assert.deepEqual([...new Set(shown)], ['101', '102'], 'строки списка');
  assert.deepEqual(await printDay(app.root), [], 'карточка напечатала бы номер дня на дневную пробирку');
  assert.ok(toasts.some((m) => m.includes('Не удалось прочитать результаты анализов')), JSON.stringify(toasts));
});

test('R7 F3: два BC-780 (RET — на втором) — карточка печатает свою этикетку дневной пробирки, как приём', async (t) => {
  const app = await mount((db) => {
    base(db);
    db.exec(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out)
               VALUES (5, 'BC-780 (2)', 'mindray-bc-780', 'mllp', '10.0.0.51', NULL, 1, 0, 1, 1, 1);
             UPDATE lab_panels SET device_id = 5 WHERE id = 46;
             UPDATE lab_panel_analytes SET device_code_confirmed_device_id = 5 WHERE panel_id = 46;
             INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sample_collected_at, lab_drawn_at) VALUES
               ${MORNING}, (102, 21, 46, 'queued', ${AT(600)}, NULL, NULL), (103, 21, 49, 'queued', ${AT(610)}, NULL, NULL);`);
  });
  t.after(() => app.close());
  assert.deepEqual(await printDay(app.root), ['00000102', '90000101'], 'RET (№ 5) и HGB (№ 3) — одна дневная пробирка');
  assert.deepEqual(server(app.db, '00000102'), [['RET', 'HGB'], [102, 103]], 'приём по своей этикетке');
});

test('R7 F3: настройка анализаторов не прочиталась — этикеток пробирок нет, сказано почему', async (t) => {
  const app = await mount((db) => {
    base(db);
    db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at, sample_collected_at, lab_drawn_at) VALUES
      ${MORNING}, (102, 21, 46, 'queued', ${AT(600)}, NULL, NULL);`);
  }, { fail: 'lab_devices' });
  t.after(() => app.close());
  assert.deepEqual(await printDay(app.root), [], 'напечатано без моделей приборов');
  assert.ok(toasts.some((m) => m.includes('Не удалось прочитать настройку анализаторов')), 'не сказано почему: ' + JSON.stringify(toasts));
});
