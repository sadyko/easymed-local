// LAB_LATER_DRAW_V1 — ревью R6 (D-R6-1, D-R6-6): «Проба взята» по часам СЕРВЕРА, настоящий экран
// лаборатории на настоящем сервере (lab-real-app-harness.mjs).
// docs/specs/2026-12-24-lab-tube-colors-design.md, раздел «R6».
//
// Ревьюер: «Проба взята» штампует браузер (nowIso, labMovePlan), а время создания строки — сервер.
// Часы ПК лаборатории отстают на 2 минуты: ОАК и «Ретикулоциты» назначены вместе, этикетка дня
// напечатана одна; пробирку ОАК взяли — отметка браузера раньше создания «Ретикулоцитов», и они
// выглядели назначенными ПОСЛЕ забора: свой номер, хотя их пробирка — та же этикетка дня.
// Здесь: часы браузера (JS Date) отстают на 120 с, часы SQLite — настоящие. После «Проба взята»
// экран перечитывает очередь (fetchAndPaint), и «Штрих-код» печатает только номер дня:
// момент забора — lab_drawn_at строки (триггер мигр. 308), а не отметка браузера.
// Пациент «Пробный Пётр» (выдуманный), номера выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { body, printed, startApp, settle, walk, textOf, byTag, buttonByText } from './lab-real-app-harness.mjs';
import { bindPanel } from '../../../../server/test-helpers/lisproxy-clinic.js';

const { setFullAccess } = await import('../permissions.js');
const { renderLaboratory } = await import('../views/laboratory.js');
setFullAccess(true);

const AGO = (s) => `strftime('%Y-%m-%dT%H:%M:%SZ','now','-${s} seconds')`;

function seed(db) {
  db.exec(`
    INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, discovered, added, model_confirmed, orders_out)
      VALUES (3, 'BC-780', 'mindray-bc-780', 'mllp', '10.0.0.50', NULL, 1, 0, 1, 1, 1);
    INSERT INTO patients (id, full_name, mrn, gender, date_of_birth) VALUES (7, 'Пробный Пётр Тестович', 'T-7', 'male', '1980-01-01');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES (20, 7, date('now','localtime'), 'arrived');
    INSERT INTO services (id, name, price, is_lab, active, specimen) VALUES
      (41, 'Общий анализ крови', 50000, 1, 1, 'Кровь'), (46, 'Ретикулоциты', 40000, 1, 1, 'Кровь');`);
  bindPanel(db, { id: 41, serviceId: 41, deviceId: 3, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['HGB', 'Гемоглобин', 'HGB']] });
  bindPanel(db, { id: 46, serviceId: 46, deviceId: 3, name: 'Ретикулоциты', lines: [['RET', 'Ретикулоциты', 'RET']] });
  // Оба назначены и оплачены до забора: 90 и 60 секунд назад по часам сервера.
  db.exec(`INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
    (101, 20, 41, 'queued', ${AGO(90)}), (102, 20, 46, 'queued', ${AGO(60)});`);
}

async function mount() {
  const app = await startApp(seed);
  const root = body.appendChild(document.createElement('div'));
  await renderLaboratory(root, { tabId: 't-1' });
  await settle(16);
  return { ...app, root, close: () => { root.remove(); app.close(); } };
}
/** Напечатанные номера: этикетки печатаются одним окном (printBarcodeLabels). */
async function printDay(root) {
  const btn = buttonByText(root, 'Штрих-код');
  assert.ok(btn, '«Штрих-код» на карточке');
  printed.length = 0;
  btn.click();
  await settle(4);
  assert.equal(printed.length, 1, 'одно окно этикеток');
  return [...new Set(printed[0].match(/\b(9\d{7}|0{4}\d{4})\b/g) || [])].sort();
}
/** Часы браузера отстают на ms: Date() и Date.now() — без аргументов (как nowIso). */
function slowBrowserClock(ms) {
  const Real = globalThis.Date;
  class Slow extends Real {
    constructor(...a) { if (a.length) super(...a); else super(Real.now() - ms); }
    static now() { return Real.now() - ms; }
  }
  globalThis.Date = Slow;
  return () => { globalThis.Date = Real; };
}

test('R6 D-R6-1/D-R6-6: часы ПК отстают на 2 минуты — «Проба взята» у ОАК не делает «Ретикулоциты» поздним забором; «Штрих-код» после перечитывания — только номер дня', async (t) => {
  const app = await mount();
  t.after(() => app.close());
  assert.deepEqual(await printDay(app.root), ['90000101'], 'до забора — один номер дня на обе строки');

  const row = walk(app.root).find((n) => n.attrs && n.attrs['data-vs'] === '101');
  assert.ok(row, 'строка ОАК на карточке');
  const take = byTag(row, 'button').find((b) => textOf(b).endsWith(' Проба взята'));   // значок — svg-текстом, затем подпись
  assert.ok(take, '«Проба взята» у строки ОАК');
  const restore = slowBrowserClock(120000);
  try {
    take.click();
    await settle(16);
  } finally { restore(); }

  const r = app.db.prepare(`SELECT status, sample_collected_at AS shown, lab_drawn_at,
      (SELECT created_at FROM visit_services WHERE id = 102) AS ret_created FROM visit_services WHERE id = 101`).get();
  assert.equal(r.status, 'collected');
  assert.ok(r.shown < r.ret_created, 'отметка браузера — раньше создания «Ретикулоцитов» (часы отстают): ' + JSON.stringify(r));
  assert.ok(r.lab_drawn_at >= r.ret_created, 'штамп сервера — после: ' + JSON.stringify(r));
  assert.equal(app.db.prepare('SELECT lab_drawn_at FROM visit_services WHERE id = 102').get().lab_drawn_at, null, 'пробирку «Ретикулоцитов» не трогали');

  assert.deepEqual(await printDay(app.root), ['90000101'],
    'после «Проба взята» — тот же номер дня, своей этикетки 00000102 нет: «Ретикулоциты» назначены до забора');
});
