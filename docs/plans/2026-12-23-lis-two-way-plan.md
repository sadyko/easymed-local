# LIS_TWO_WAY_V1 — план работ

> **Для исполнителей-агентов:** ОБЯЗАТЕЛЬНЫЙ навык — superpowers:subagent-driven-development (или superpowers:executing-plans). Шаги — флажки `- [ ]`.

**Цель:** прибор спрашивает о пробирке — Easy-Med отвечает пациентом (ФИО, пол, дата рождения) и тестами заказа; переадресатор переводит ответ на язык прибора; молчания на вопрос прибора больше нет.

**Устройство:** Easy-Med учит один свой вопрос `ZQO^Z01` на порту анализаторов и отвечает `ZRO^Z02` по правилам `worklistLines` (те же, что решают, примет ли он результат). Переадресатор на каждый вопрос прибора открывает короткое соединение MLLP к Easy-Med, ждёт до 4 с и собирает ответ в форме прибора; не дождался — «заказов нет» в форме прибора.

**Стек:** Node.js (ESM), better-sqlite3, `node:test`; без новых зависимостей в обоих репозиториях.

**Спецификация:** `docs/specs/2026-12-23-lis-two-way-design.md` (ветка `feat/lis-two-way`). Уточнения этого плана к ней — задача C2.

---

## Правила для всех задач

- **Два репозитория.**
  - Easy-Med: `C:\Users\user\Desktop\implementation workflow\easymed.symptex`, ветка `feat/lis-two-way` (уже есть, от v3.32.0). Репозиторий ОТКРЫТЫЙ (github.com/sadyko/easymed-local): в тестах и сообщениях только выдуманные имена («Тестова Анна Сергеевна», «Пробный Борис»), никаких телефонов, дат рождения и названий клиник; серийный номер и номер ПО XN из присланных клиникой файлов — НИКОГДА (в тестах — выдуманные `00-99`, `99999`, `AB123456`).
  - Переадресатор: `C:\Users\user\Desktop\new lis`, создать ветку `feat/two-way` от `master` (95ee060). Удалённого репозитория нет.
- **Git:** добавлять только названные файлы (`git add <файлы>`), никогда `git add -A`; никаких `git stash`, `git restore`, `git checkout --`, `git reset --hard`. Сообщение коммита — по-русски, через файл (`git commit -q -F <файл>`), последняя строка после пустой: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Файлы сообщений — в `C:\Users\user\AppData\Local\Temp\claude\0c9393332a52d746\cdaa5eb3-8422-4424-8c3a-38580164abe3\scratchpad\mds\` (имя `tw-<задача>.txt`).
- **Тесты:** не больше 4 потоков; не править дерево, пока в нём идёт набор тестов; итог читать по строке `ℹ fail`, не по коду выхода. Один файл: `node --test <путь>` из корня репозитория.
- **Метка кода:** каждое новое место помечается `LIS_TWO_WAY_V1` в комментарии (как принято в репозитории).
- **Имени пациента нет** в журнале переадресатора, в `raw\`, в `lab_devices.last_query_note`, в `lab_device_messages.detail`. Это проверяют тесты задач A4, B9, B10.
- **Выпуск (тег) — только по слову владельца.** Этот план тег не ставит и пакет переадресатора клиникам не отдаёт.

## Что входит и что нет

Входит: Easy-Med целиком (одна проба, список дня, «только новые», выключатель, строка «Последний вопрос», ФИО в LIS Proxy); переадресатор — семьи `mindray-chem` (BS-200, CL-900i), `mindray-heme` (BC-20, BC-5300, BC-780), `autobio` (AutoLumo A1000), `sysmex-xn` (XN-350) и передача ASTM от хоста.

Не входит (решение плана; в спецификацию — задача C2):
- **CA-660, cobas c 311, cobas e 411** — их настоящий вопрос ещё не записан (спецификация, раздел 6, группа 4); у них `orders` нет, поведение прежнее.
- **Новая строка `bs-240`** — путь результатов BS-240 через переадресатор не проверен (Easy-Med по умолчанию читает у BS-240 номер из OBR-3, а штрихкод у него в OBR-2 — `analyzer-research\analyzers\mindray-bs-240.md`, строки 50–52). Сначала отдельная проверка результатов, потом вопросы.

## Карта файлов

**Easy-Med (`easymed.symptex`):**

| Файл | Что |
|---|---|
| `server/db/migrations/305_lis_two_way.sql` (новый) | `lab_devices.orders_out`, `last_query_at`, `last_query_note`; таблица `lab_device_orders_sent` |
| `server/db/migrations/305.test.js` (новый) | проверка миграции |
| `server/db/schema-registry.js` | новые колонки `lab_devices` в чтении; `orders_out` — во вставке и правке |
| `server/services/test-data-wipe-plan.js` | решение для `lab_device_orders_sent` |
| `server/lis/ingest.js` | `worklistLines`/`dayWorklist`: код причины `reason`, `lineIds`, ФИО пациента |
| `server/lis/orders-wire.js` (новый) | разбор `ZQO^Z01`, сборка `ZRO^Z02` — чистые функции |
| `server/lis/orders.js` (новый) | `answerOrderQuery`: прибор, выключатель, одна проба, запись «Последний вопрос», строка журнала |
| `server/lis/orders-day.js` (новый) | список дня `DAY` / `NEW` |
| `server/lis/index.js` | слушатель: `ZQO^Z01` → `answerOrderQuery` (прибор не заводится) |
| `server/lis/lisproxy-form.js` | `worklistEntries`: `surname`, `name` |
| `public/js/admin/views/lab-devices-lists.js` | `queryNote`, `QUERY_REASONS` — чистые |
| `public/js/admin/views/lab-devices.js` | флажок «Отдавать заказы прибору», строка «Последний вопрос» |
| `public/js/admin/i18n-strings.js` | строки ru/uz/en |
| тесты: `server/lis/orders-worklist.test.js`, `orders-wire.test.js`, `orders.test.js`, `orders-day.test.js`, `orders-listener.test.js`, `server/routes/lab-devices-orders-db.test.js` (новые); `lisproxy-worklist.test.js`, `public/js/admin/views/lab-devices-lists.test.mjs` (правка) | |

**Переадресатор (`new lis`):**

| Файл | Что |
|---|---|
| `src/orders/names.js` (новый) | латиница по узбекской таблице, чистка разделителей, кодировщик windows-1251 |
| `src/orders/ask.js` (новый) | `ZQO` → Easy-Med → разбор `ZRO`; срок; пауза на час после «не знаю такого вопроса» |
| `src/orders/mindray-chem.js` (новый) | BS-200 / CL-900i: `QCK^Q02` + `DSR^Q03` |
| `src/orders/mindray-heme.js` (новый) | BC: `ORR^O02` |
| `src/orders/autobio.js` (новый) | A1000: `DSR^Q01` |
| `src/orders/sysmex-xn.js` (новый) | XN-350: записи H, P, O, L |
| `src/orders/answer.js` (новый) | вопрос прибора → вопрос Easy-Med → ответ; строка журнала без имени |
| `src/astm/send.js` (новый) | `AstmSender`: ENQ, кадры с ожиданием ACK, EOT, уступка встречному ENQ |
| `src/astm/link.js` | `AstmReceiver.busy`; шапка файла |
| `src/analyzers.js` | поле `orders` у семи приборов |
| `src/station.js` | ответы на вопросы HL7 и ASTM |
| `README.md` | что включить на приборе |
| тесты: `tests/orders-names.test.js`, `orders-ask.test.js`, `orders-chem.test.js`, `orders-heme.test.js`, `orders-autobio.test.js`, `orders-xn.test.js`, `orders-answer.test.js`, `astm-send.test.js`, `station-orders.test.js`, `station-orders-astm.test.js`, `e2e-two-way.test.js`, `helpers/fake-orders.js` (новые); `station.test.js`, `analyzers.test.js` (правка) | |

---

## Часть A — Easy-Med

### Задача A1: миграция 305, реестр схемы, удаление учебных данных

**Файлы:**
- Создать: `server/db/migrations/305_lis_two_way.sql`, `server/db/migrations/305.test.js`
- Изменить: `server/db/schema-registry.js` (запись `lab_devices`, около строки 1356), `server/services/test-data-wipe-plan.js` (около строк 61 и 379)

- [ ] **Шаг 1. Проверить номер.** `ls server/db/migrations | tail -4` — последняя должна быть `304_cashback_limit.sql`. Если на `origin/main` появилась 305 — взять следующий свободный номер и заменить «305» во всех файлах этой задачи.

- [ ] **Шаг 2. Тест миграции (падает).** `server/db/migrations/305.test.js`:

```js
// 305 — LIS_TWO_WAY_V1: «Отдавать заказы прибору», последний вопрос прибора, учёт списка дня.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

test('305: у прежних приборов заказы выключены, вопроса не было; выключатель — только 0 или 1', () => {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO lab_devices (id, name, profile) VALUES (1, 'XN-350', 'sysmex-xn-350')").run();
  const d = db.prepare('SELECT orders_out, last_query_at, last_query_note FROM lab_devices WHERE id = 1').get();
  assert.deepEqual({ ...d }, { orders_out: 0, last_query_at: null, last_query_note: null });
  assert.throws(() => db.prepare('UPDATE lab_devices SET orders_out = 2 WHERE id = 1').run(), /CHECK/);
  db.prepare('UPDATE lab_devices SET orders_out = 1 WHERE id = 1').run();
  db.close();
});

test('305: учёт отданных списком проб уходит вместе с прибором', () => {
  const db = openDb(':memory:');
  migrate(db);
  db.pragma('foreign_keys = ON');
  db.prepare("INSERT INTO lab_devices (id, name, profile) VALUES (1, 'XN-350', 'sysmex-xn-350')").run();
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode) VALUES (1, '90000100')").run();
  const row = db.prepare('SELECT * FROM lab_device_orders_sent').get();
  assert.match(row.sent_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  db.prepare('DELETE FROM lab_devices WHERE id = 1').run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lab_device_orders_sent').get().n, 0);
  db.close();
});
```

- [ ] **Шаг 3.** `node --test server/db/migrations/305.test.js` — ожидается FAIL (`no such column: orders_out`).

- [ ] **Шаг 4. Миграция.** `server/db/migrations/305_lis_two_way.sql`:

```sql
-- LIS_TWO_WAY_V1 (владелец, 2026-12-23) — ПРИБОР СПРАШИВАЕТ О ПРОБИРКЕ, EASY-MED ОТВЕЧАЕТ
-- (docs/specs/2026-12-23-lis-two-way-design.md, раздел 2.6).
--
-- orders_out — «Отдавать заказы прибору»: выключено у всех, включает человек,
-- по одному прибору. last_query_at / last_query_note — последний вопрос прибора:
-- время и что ответили, БЕЗ имени пациента (JSON: вид, номер, сколько тестов
-- или проб, причина). Пишет только сервер (server/lis/orders.js).
ALTER TABLE lab_devices ADD COLUMN orders_out INTEGER NOT NULL DEFAULT 0 CHECK (orders_out IN (0, 1));
ALTER TABLE lab_devices ADD COLUMN last_query_at TEXT;
ALTER TABLE lab_devices ADD COLUMN last_query_note TEXT;

-- Список дня «только новые» (NEW): какие пробы уже отданы этому прибору
-- списком. Записи старше 7 дней сервер удаляет при каждой записи.
CREATE TABLE lab_device_orders_sent (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id  INTEGER NOT NULL REFERENCES lab_devices(id) ON DELETE CASCADE,
  barcode    TEXT NOT NULL,
  sent_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_lab_device_orders_sent ON lab_device_orders_sent(device_id, barcode);
```

- [ ] **Шаг 5.** `node --test server/db/migrations/305.test.js` — PASS (2 теста).

- [ ] **Шаг 6. Реестр схемы.** В `server/db/schema-registry.js`, запись `lab_devices`:
  - в `read.columns` дописать в конец массива `'orders_out','last_query_at','last_query_note'` и в комментарий строки: `// LIS_TWO_WAY_V1 (мигр. 305) — orders_out: «Отдавать заказы прибору»; last_query_*: пишет только сервер`;
  - в `write.insert.columns` и `write.update.columns` дописать `'orders_out'` (комментарий `// orders_out: LIS_TWO_WAY_V1`). `last_query_at`/`last_query_note` в запись НЕ добавлять.

- [ ] **Шаг 7. Удаление учебных данных.** В `server/services/test-data-wipe-plan.js`:
  - после строки `lab_device_messages: del('lab'),` добавить:
    ```js
    // LIS_TWO_WAY_V1 (мигр. 305) — какие пробы прибор уже получил списком дня: учёт учебных проб.
    lab_device_orders_sent: del('lab'),
    ```
  - в `WIPE_ORDER` после `'lab_device_messages',` вставить `'lab_device_orders_sent',`.
  - Затем найти другие списки «каждая таблица»: `grep -rln "lab_device_messages" server/services server/db --include=*.js | grep -v test` и в каждом файле, где таблицы перечислены поимённо (кроме уже поправленных), добавить `lab_device_orders_sent` рядом с `lab_device_messages` с тем же решением.

- [ ] **Шаг 8.** `node --test server/db/migrations/305.test.js server/services/test-data-wipe.test.js` и тест плана удаления: `node --test server/services/test-data-wipe-plan.test.js` — PASS. Если файла с таким именем нет — `ls server/services/*wipe*` и запустить найденные.

- [ ] **Шаг 9. Коммит.**
```
git add server/db/migrations/305_lis_two_way.sql server/db/migrations/305.test.js server/db/schema-registry.js server/services/test-data-wipe-plan.js
git commit -q -F <scratchpad>\mds\tw-a1.txt
```
Сообщение: `LIS_TWO_WAY_V1: миграция 305 — «Отдавать заказы прибору» (выключено у всех), последний вопрос прибора без имени пациента, учёт проб, отданных списком дня`.

---

### Задача A2: `worklistLines` — код причины, строки заказа, ФИО

**Файлы:**
- Изменить: `server/lis/ingest.js` (`worklistLines` около строки 1890, `dayWorklist` около 1946)
- Создать: `server/lis/orders-worklist.test.js`

Зачем: ответ прибору и строка «Последний вопрос» говорят причину КОДОМ (раздел 2.5); список дня проверяет сохранённые результаты по строкам, которые кормит прибор (`lineIds`); прибору нужно ФИО. Тексты `why` и всё прочее — без изменений (LIS Proxy читает `why`).

Коды причин (полный список; `stale` и `other` — уточнение плана к разделу 2.5):
`unknown` номер не найден · `not_lab` услуга не лабораторная · `unpaid` · `cancelled` · `refunded` · `released` результат выдан · `no_codes` прибору здесь нечего делать (панель не его или нет подтверждённых полей) · `ambiguous` · `device_unknown` · `stale` номер голыми цифрами указывает на закрытый или старше 7 дней заказ · `other` заказ не в работе лаборатории (прочий статус).

- [ ] **Шаг 1. Тест (падает).** `server/lis/orders-worklist.test.js`:

```js
// LIS_TWO_WAY_V1 — worklistLines говорит причину отказа кодом, называет строки
// заказа и отдаёт ФИО; правила отбора — прежние (ворота, коды прибора).
import test from 'node:test';
import assert from 'node:assert/strict';
import { worklistLines } from './ingest.js';
import { freshDb, bindPanel } from '../test-helpers/lisproxy-clinic.js';
import { dayLabelValue } from '../../public/js/shared/lab-day-label.js';

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
function clinic() {
  const db = freshDb();
  db.exec(`
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (1, 'Тестова Анна Сергеевна', 'Тестова', 'Анна', 'Сергеевна', '1990-01-15', 'female'),
      (2, 'Пробный Борис', '', '', '', NULL, 'male');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES
      (10, 1, ${NOW}, 'scheduled'), (11, 2, ${NOW}, 'scheduled'), (12, 1, '2026-01-05', 'completed');
    INSERT INTO services (id, name, is_lab, specimen) VALUES
      (1, 'ОАК', 1, 'Кровь'), (2, 'Консультация', 0, '');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (100, 10, 1, 'collected', ${NOW}), (101, 11, 1, 'collected', ${NOW}),
      (102, 12, 1, 'collected', '2026-01-05T08:00:00Z'), (103, 10, 2, 'queued', ${NOW}),
      (104, 11, 1, 'added', ${NOW}), (105, 11, 1, 'cancelled', ${NOW});
  `);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app)
              VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1, 'XN-350')`).run();
  bindPanel(db, { id: 1, serviceId: 1, deviceId: 1, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['RBC', 'Эритроциты', 'RBC'], ['HGB', 'Гемоглобин', 'HGB', 0]] });
  return db;
}

test('нашлось: только подтверждённые коды, ФИО полями, строки заказа', () => {
  const db = clinic();
  const w = worklistLines(db, { deviceId: 1, orderId: 100, bare: true, shown: '00000100' });
  assert.equal(w.ok, true);
  assert.deepEqual(w.codes, ['WBC', 'RBC']);
  assert.deepEqual(w.lineIds, [100]);
  assert.equal(w.patient.last_name, 'Тестова');
  assert.equal(w.patient.first_name, 'Анна');
  assert.equal(w.patient.middle_name, 'Сергеевна');
  assert.equal(w.patient.full_name, 'Тестова Анна Сергеевна');
  assert.equal(w.patient.date_of_birth, '1990-01-15');
  assert.equal(w.specimen, 'Кровь');
  db.close();
});

test('этикетка дня: те же коды, строки дня', () => {
  const db = clinic();
  const label = dayLabelValue(100);
  const w = worklistLines(db, { deviceId: 1, orderId: Number(label), bare: true, shown: label });
  assert.equal(w.ok, true, w.why);
  assert.deepEqual(w.codes, ['WBC', 'RBC']);
  assert.deepEqual(w.lineIds, [100]);
  assert.equal(w.patient.last_name, 'Тестова');
  db.close();
});

test('причины отказа кодом', () => {
  const db = clinic();
  const why = (o) => worklistLines(db, { deviceId: 1, bare: false, ...o }).reason;
  assert.equal(why({ orderId: 999999 }), 'unknown');
  assert.equal(why({ orderId: 103 }), 'not_lab');
  assert.equal(why({ orderId: 104 }), 'unpaid');
  assert.equal(why({ orderId: 105 }), 'cancelled');
  assert.equal(worklistLines(db, { deviceId: 1, orderId: 102, bare: true, shown: '00000102' }).reason, 'stale');
  assert.equal(worklistLines(db, { deviceId: 99, orderId: 100 }).reason, 'device_unknown');
  db.prepare("UPDATE visit_services SET status = 'completed' WHERE id = 101").run();
  assert.equal(why({ orderId: 101 }), 'released');
  db.prepare('UPDATE lab_panel_analytes SET device_code_confirmed = 0').run();
  assert.equal(why({ orderId: 100 }), 'no_codes');
  db.close();
});

test('ok-ответ по-прежнему без reason; why у отказа — прежний текст', () => {
  const db = clinic();
  assert.equal(worklistLines(db, { deviceId: 1, orderId: 100 }).reason, undefined);
  assert.equal(worklistLines(db, { deviceId: 1, orderId: 999999 }).why, 'заказ по номеру пробы не найден');
  db.close();
});
```

- [ ] **Шаг 2.** `node --test server/lis/orders-worklist.test.js` — FAIL (`w.lineIds` undefined, `reason` undefined).

- [ ] **Шаг 3. Код.** В `server/lis/ingest.js` сразу после функции `gateRefusal` (около строки 180) добавить:

```js
// LIS_TWO_WAY_V1 — причина отказа кодом (спецификация, 2.5): прибору и строке
// «Последний вопрос». Тексты why — прежние, LIS Proxy пишет их в журнал.
const GATE_REASON = new Map([[GATE_DETAIL.added, 'unpaid'], [GATE_DETAIL.cancelled, 'cancelled'], [GATE_DETAIL.refunded, 'refunded']]);
const gateReason = (why) => GATE_REASON.get(why) || 'other';
// LIS_TWO_WAY_V1 (D2) — прибору нужно ФИО: поля фамилии, имени, отчества и full_name целиком.
const PATIENT_OF_VISIT = `SELECT p.date_of_birth, p.gender, p.full_name, p.last_name, p.first_name, p.middle_name
                            FROM visits v JOIN patients p ON p.id = v.patient_id WHERE v.id = ?`;
const NO_PATIENT = Object.freeze({ date_of_birth: null, gender: null, full_name: '', last_name: '', first_name: '', middle_name: '' });
```

В `worklistLines` заменить каждый `return { ok: false, why: X }` на тот же с кодом — по порядку:

```js
  if (!order) return { ok: false, why: 'заказ по номеру пробы не найден', reason: 'unknown' };
  ...
    if (refusal) return { ok: false, why: refusal, reason: 'stale' };
  ...
  if (!order.is_lab) return { ok: false, why: 'услуга «' + (order.service_name || order.service_id) + '» не помечена как лабораторная', reason: 'not_lab' };
  ...
  if (gate) return { ok: false, why: gate, reason: gateReason(gate) };
  if (order.status === 'completed' || isReleased(db, order.id)) return { ok: false, why: 'результат заказа уже выдан', reason: 'released' };
  if (!sender) return { ok: false, why: 'прибор не найден', reason: 'device_unknown' };
  if (anchor && anchor.ambiguous) return { ok: false, why: anchor.ambiguous, reason: 'ambiguous' };
  if (!own.ok) return { ok: false, why: own.detail, reason: 'no_codes' };
```

и конец функции (от `if (!codes.length)`):

```js
  if (!codes.length) return { ok: false, why: 'у панели нет подтверждённых кодов этого прибора', reason: 'no_codes' };
  const patient = db.prepare(PATIENT_OF_VISIT).get(order.visit_id) || { ...NO_PATIENT };
  // LIS_TWO_WAY_V1 — строки заказа, тесты которых ушли (список дня проверяет по ним сохранённые результаты).
  const lineIds = [order.id, ...sides.slice(1).map((s) => s.order.id)];
  return { ok: true, codes, patient, specimen: order.service_specimen || '', lineIds };
```

В `dayWorklist`:

```js
  if (!ctx) return { ok: false, why: 'прибор не найден', reason: 'device_unknown' };
  const { day, recent } = orderAge(db, line.id);
  if (bare && !recent) return { ok: false, why: dayAgeText(label, day), reason: 'stale' };
  const a = dayAnchor(db, line, ctx, null, '', label);
  if (!a) return { ok: false, why: dayNothingText(label, day), reason: 'no_codes' };
  if (a.ambiguous) return { ok: false, why: a.ambiguous, reason: 'ambiguous' };
  const open = [{ order: a.order, ...a.side, closed: a.closed }, ...a.rest].filter((s) => !s.closed);
  if (!open.length) {
    const gate = gateRefusal(db, a.order);
    return { ok: false, why: gate || 'результат заказа уже выдан', reason: gate ? gateReason(gate) : 'released' };
  }
```

и конец `dayWorklist`:

```js
  if (!codes.length) return { ok: false, why: 'у панели нет подтверждённых кодов этого прибора', reason: 'no_codes' };
  const patient = db.prepare(PATIENT_OF_VISIT).get(a.order.visit_id) || { ...NO_PATIENT };
  return { ok: true, codes, patient, specimen: open[0].order.service_specimen || '', lineIds: open.map((s) => s.order.id) };
```

Дописать в JSDoc `worklistLines` (строка `@returns`): `reason` — код причины (LIS_TWO_WAY_V1), `lineIds` — строки заказа ответа, `patient` — и `full_name`, `last_name`, `first_name`, `middle_name`.

- [ ] **Шаг 4.** `node --test server/lis/orders-worklist.test.js` — PASS (4). Затем прежние тесты рабочего списка и приёма: `node --test server/lis/lisproxy-worklist.test.js server/lis/one-barcode.test.js server/lis/tube-anchor.test.js server/lis/lisproxy-label-digits.test.js` — PASS (они сверяют `why` и `codes`; `deepEqual` всего ответа, если где-то есть, обновить на новые поля и сказать об этом в отчёте).

- [ ] **Шаг 5. Коммит** (`server/lis/ingest.js`, `server/lis/orders-worklist.test.js`): `LIS_TWO_WAY_V1: рабочий список говорит причину отказа кодом, называет строки заказа и отдаёт ФИО (правила отбора прежние)`.

---

### Задача A3: провод вопроса — `orders-wire.js`

**Файлы:** создать `server/lis/orders-wire.js`, `server/lis/orders-wire.test.js`.

- [ ] **Шаг 1. Тест (падает).** `server/lis/orders-wire.test.js`:

```js
// LIS_TWO_WAY_V1 — ZQO^Z01 / ZRO^Z02 (спецификация, 2.1–2.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseZqo, buildZro, nameComponents } from './orders-wire.js';

const NOW = new Date(2026, 11, 23, 10, 15, 0);

test('вопрос: модель, номер, вид; экранирование снимается', () => {
  const q = parseZqo('MSH|^~\\&|XN-350|LabPC|EasyMed||20261223101500||ZQO^Z01|Q123|P|2.3.1\rZQO|1|ONE|90000100\r');
  assert.deepEqual(q, { ok: true, app: 'XN-350', facility: 'LabPC', controlId: 'Q123', mode: 'ONE', number: '90000100' });
  assert.equal(parseZqo('MSH|^~\\&|BS-200|LabPC|EasyMed||1||ZQO^Z01|Q9|P|2.3.1\rZQO|1|day|\r').mode, 'DAY');
  assert.equal(parseZqo('MSH|^~\\&|A\\S\\B|LabPC|EasyMed||1||ZQO^Z01|Q9|P|2.3.1\rZQO|1|ONE|7\\F\\8\r').number, '7|8');
  assert.equal(parseZqo('MSH|^~\\&|X|LabPC|||1||ORU^R01|1|P|2.3.1').ok, false);
  assert.equal(parseZqo('MSH|^~\\&|X|LabPC|||1||ZQO^Z01|1|P|2.3.1\rZQO|1|ALL|5').ok, false);
});

test('ответ «нашлось»: ФИО компонентами, пол, дата, материал, тесты по пробе', () => {
  const text = buildZro({
    queryId: 'Q123', app: 'XN-350', now: NOW,
    samples: [{ number: '90000100', specimen: 'Кровь', codes: ['WBC', 'RBC'],
      patient: { last_name: 'Тестова', first_name: 'Анна', middle_name: 'Сергеевна', full_name: 'x', gender: 'female', date_of_birth: '1990-01-15' } }],
  });
  assert.equal(text, [
    'MSH|^~\\&|EasyMed||XN-350|LabPC|20261223101500||ZRO^Z02|RQ123|P|2.3.1',
    'MSA|AA|Q123',
    'ZRS|1|FOUND|1|',
    'ZPT|1|90000100|Тестова^Анна^Сергеевна|F|19900115|Кровь',
    'ZTS|1|1|WBC',
    'ZTS|2|1|RBC',
    '',
  ].join('\r'));
});

test('ответ «заказов нет» с причиной; список с MORE; пол и дата неизвестны — U и пусто', () => {
  assert.equal(buildZro({ queryId: 'Q1', app: 'BS-200', now: NOW, reason: 'unpaid' }),
    'MSH|^~\\&|EasyMed||BS-200|LabPC|20261223101500||ZRO^Z02|RQ1|P|2.3.1\rMSA|AA|Q1\rZRS|1|NONE|0|unpaid\r');
  const list = buildZro({ queryId: 'Q2', app: 'BS-200', now: NOW, more: true, samples: [
    { number: '90000100', specimen: '', codes: ['GLU'], patient: { full_name: 'Пробный Борис', gender: 'other', date_of_birth: null } },
    { number: '90000101', specimen: 'Сыворотка', codes: ['GLU', 'UREA'], patient: { full_name: 'Б', gender: 'male' } },
  ] }).split('\r');
  assert.equal(list[2], 'ZRS|1|FOUND|2|MORE');
  assert.equal(list[3], 'ZPT|1|90000100|Пробный Борис^^|U||');
  assert.deepEqual(list.slice(4), ['ZTS|1|1|GLU', 'ZPT|2|90000101|Б^^|M||Сыворотка', 'ZTS|2|2|GLU', 'ZTS|3|2|UREA', '']);
});

test('разделители и переводы строк в имени и кодах не ломают ответ', () => {
  assert.deepEqual(nameComponents({ last_name: 'А|Б', first_name: 'В^Г', middle_name: 'Д\r\nЕ' }), ['А|Б', 'В^Г', 'Д Е']);
  const z = buildZro({ queryId: 'Q', app: 'X', now: NOW, samples: [{ number: '1', specimen: '', codes: ['A^B'], patient: { last_name: 'А|Б', first_name: 'В^Г' } }] });
  assert.match(z, /\rZPT\|1\|1\|А\\F\\Б\^В\\S\\Г\^\|U\|\|\r/);
  assert.match(z, /\rZTS\|1\|1\|A\\S\\B\r/);
});
```

- [ ] **Шаг 2.** `node --test server/lis/orders-wire.test.js` — FAIL (нет модуля).

- [ ] **Шаг 3. Код.** `server/lis/orders-wire.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — ВОПРОС ПЕРЕАДРЕСАТОРА И ОТВЕТ EASY-MED
// (docs/specs/2026-12-23-lis-two-way-design.md, 2.1–2.2). Чистые функции.
//
//   ZQO^Z01: MSH-3 — модель (как у результатов этого прибора), MSH-4 — LabPC,
//            ZQO-2 — ONE / DAY / NEW, ZQO-3 — номер пробы, как его прислал прибор.
//   ZRO^Z02: MSA|AA|<MSH-10 вопроса>; ZRS-2 FOUND / NONE, ZRS-3 — сколько проб,
//            ZRS-4 — MORE или код причины; ZPT — проба (номер, ФИО компонентами,
//            пол M/F/U, дата YYYYMMDD, материал); ZTS — код поля прибора.
// Тип Z… выбран нарочно: прямой QRY^Q02 прибора остаётся вопросом прибора
// («заказов нет», D4), а Easy-Med до 3.33.0 отвечает на ZQO отказом AR.
import { escapeHl7, hl7Stamp } from './lisproxy-form.js';

export const ZQO_TYPE = 'ZQO^Z01';
export const MODES = Object.freeze(['ONE', 'DAY', 'NEW']);
const SEG = /\r\n|\r|\n/;
const UNESC = { F: '|', S: '^', T: '&', R: '~', E: '\\' };
const unesc = (v) => String(v == null ? '' : v).replace(/\\([FSTRE])\\/g, (_, c) => UNESC[c]);
const line = (v) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim();

/** @returns {{ok:true, app:string, facility:string, controlId:string, mode:string, number:string} | {ok:false, why:string}} */
export function parseZqo(text) {
  const segs = String(text == null ? '' : text).split(SEG).filter(Boolean).map((s) => s.split('|'));
  const msh = segs.find((s) => s[0] === 'MSH');
  if (!msh || String(msh[8] || '').trim() !== ZQO_TYPE) return { ok: false, why: 'не вопрос ' + ZQO_TYPE };
  const zqo = segs.find((s) => s[0] === 'ZQO');
  const mode = zqo ? String(zqo[2] || '').trim().toUpperCase() : '';
  if (!MODES.includes(mode)) return { ok: false, why: 'вид вопроса не ONE / DAY / NEW' };
  return { ok: true, app: unesc(msh[2]).trim(), facility: unesc(msh[3]).trim(), controlId: String(msh[9] || '').trim(), mode, number: unesc(zqo[3]).trim() };
}

/** Фамилия, имя, отчество; все поля пусты — full_name целиком первым компонентом. */
export function nameComponents(p = {}) {
  const parts = [p.last_name, p.first_name, p.middle_name].map(line);
  if (!parts.some(Boolean)) parts[0] = line(p.full_name);
  return parts;
}

const SEX = { male: 'M', female: 'F' };
const ymd = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v == null ? '' : v)); return m ? m[1] + m[2] + m[3] : ''; };

/**
 * @param {{queryId?:string, app?:string, now?:Date, more?:boolean, reason?:string,
 *          samples?:Array<{number:string, patient:object, specimen:string, codes:string[]}>}} o
 * @returns {string} ответ без кадра MLLP; сегменты через CR, CR в конце
 */
export function buildZro({ queryId = '', app = '', now = new Date(), samples = [], more = false, reason = '' } = {}) {
  const out = [
    'MSH|^~\\&|EasyMed||' + escapeHl7(app) + '|LabPC|' + hl7Stamp(now) + '||ZRO^Z02|R' + escapeHl7(queryId) + '|P|2.3.1',
    'MSA|AA|' + escapeHl7(queryId),
  ];
  if (!samples.length) {
    out.push('ZRS|1|NONE|0|' + escapeHl7(reason || 'unknown'));
    return out.join('\r') + '\r';
  }
  out.push('ZRS|1|FOUND|' + samples.length + '|' + (more ? 'MORE' : ''));
  let k = 0;
  samples.forEach((s, i) => {
    const p = s.patient || {};
    out.push(['ZPT', i + 1, escapeHl7(s.number), nameComponents(p).map(escapeHl7).join('^'), SEX[p.gender] || 'U', ymd(p.date_of_birth), escapeHl7(line(s.specimen))].join('|'));
    for (const c of s.codes) out.push(['ZTS', ++k, i + 1, escapeHl7(c)].join('|'));
  });
  return out.join('\r') + '\r';
}
```

- [ ] **Шаг 4.** `node --test server/lis/orders-wire.test.js` — PASS (4).

- [ ] **Шаг 5. Коммит** (`server/lis/orders-wire.js`, `server/lis/orders-wire.test.js`): `LIS_TWO_WAY_V1: вопрос переадресатора ZQO^Z01 и ответ Easy-Med ZRO^Z02 — разбор и сборка`.

---

### Задача A4: ответ на вопрос об одной пробе — `orders.js`

**Файлы:** создать `server/lis/orders.js`, `server/lis/orders.test.js`. Список дня — задача A5; здесь `DAY`/`NEW` зовут `dayList` из `orders-day.js`, поэтому в этой задаче создаётся и заготовка `server/lis/orders-day.js` (шаг 3), которую A5 заменяет.

Правила:
- Прибор — строка `lab_devices` с `host` = адрес отправителя, `via IS NULL`, и `sending_app` = MSH-3 вопроса (без регистра); если на адресе одна строка без имени — она. Иначе `device_unknown`. Прибор не заводится и не «присваивается» (в отличие от результатов).
- Не добавлен (`added` ≠ 1) или выключен (`enabled` ≠ 1) — `device_unknown`; `orders_out` ≠ 1 — `switched_off`, ничего не ищется.
- `ONE`: номер → `normaliseProxyBarcode` (LAB-…, 8 цифр, у A1000 — обрезанная этикетка); не номер пробирки: 1–7 цифр — `short_number`, иначе `unknown`; номер пробирки — `worklistLines`.
- Всегда: `lab_devices.last_query_at` / `last_query_note` (JSON без имени), строка журнала `lab_device_messages` (`kind = 'query'`, разрешена сразу, `raw` = вопрос — в нём нет имени), прибор «на связи».

- [ ] **Шаг 1. Тест (падает).** `server/lis/orders.test.js`:

```js
// LIS_TWO_WAY_V1 — Easy-Med отвечает на вопрос переадресатора об одной пробе.
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerOrderQuery, findOrdersDevice } from './orders.js';
import { freshDb, bindPanel } from '../test-helpers/lisproxy-clinic.js';
import { dayLabelValue } from '../../public/js/shared/lab-day-label.js';

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
const AT = new Date(2026, 11, 23, 10, 15, 0);
function clinic({ ordersOut = 1 } = {}) {
  const db = freshDb();
  db.exec(`
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (1, 'Тестова Анна Сергеевна', 'Тестова', 'Анна', 'Сергеевна', '1990-01-15', 'female');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES (10, 1, ${NOW}, 'scheduled'), (11, 1, ${NOW}, 'scheduled');
    INSERT INTO services (id, name, is_lab, specimen) VALUES (1, 'ОАК', 1, 'Кровь');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (100, 10, 1, 'collected', ${NOW}), (104, 11, 1, 'added', ${NOW});
  `);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app, orders_out)
              VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1, 'XN-350', ?)`).run(ordersOut);
  bindPanel(db, { id: 1, serviceId: 1, deviceId: 1, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['RBC', 'Эритроциты', 'RBC']] });
  return db;
}
const zqo = (number, { app = 'XN-350', mode = 'ONE' } = {}) => `MSH|^~\\&|${app}|LabPC|EasyMed||20261223101500||ZQO^Z01|Q7|P|2.3.1\rZQO|1|${mode}|${number}\r`;
const segs = (reply) => reply.split('\r').filter(Boolean);
const note = (db) => JSON.parse(db.prepare('SELECT last_query_note FROM lab_devices WHERE id = 1').get().last_query_note);
const lastMsg = (db) => db.prepare('SELECT * FROM lab_device_messages ORDER BY id DESC LIMIT 1').get();

test('этикетка дня: пациент и подтверждённые тесты; записан последний вопрос; журнал без имени', () => {
  const db = clinic();
  const label = dayLabelValue(100);
  const r = answerOrderQuery(db, zqo(label), { peer: '10.0.0.5', now: AT });
  assert.equal(r.code, 'AA');
  assert.equal(r.kind, 'query');
  assert.deepEqual(segs(r.reply).slice(1), ['MSA|AA|Q7', 'ZRS|1|FOUND|1|', `ZPT|1|${label}|Тестова^Анна^Сергеевна|F|19900115|Кровь`, 'ZTS|1|1|WBC', 'ZTS|2|1|RBC']);
  assert.deepEqual(note(db), { mode: 'ONE', number: label, tests: 2, samples: 1, reason: '' });
  assert.ok(db.prepare('SELECT last_query_at FROM lab_devices WHERE id = 1').get().last_query_at);
  const m = lastMsg(db);
  assert.deepEqual([m.kind, m.status, m.device_id, m.sample_id, !!m.resolved_at, m.visit_service_id], ['query', 'unmatched', 1, label, true, null]);
  assert.doesNotMatch(m.detail + m.raw + JSON.stringify(note(db)), /Тестова|Анна/);
  db.close();
});

test('восемь цифр этикетки строки и LAB-: тот же ответ', () => {
  const db = clinic();
  for (const n of ['00000100', 'LAB-000100']) {
    const s = segs(answerOrderQuery(db, zqo(n), { peer: '10.0.0.5', now: AT }).reply);
    assert.equal(s[2], 'ZRS|1|FOUND|1|', n);
    assert.equal(s[3].split('|')[2], n, 'номер — как спросил прибор');
  }
  db.close();
});

test('заказов нет: короткий номер, неоплаченный, чужой номер — с причиной', () => {
  const db = clinic();
  const reason = (n) => segs(answerOrderQuery(db, zqo(n), { peer: '10.0.0.5', now: AT }).reply)[2];
  assert.equal(reason('23'), 'ZRS|1|NONE|0|short_number');
  assert.deepEqual(note(db), { mode: 'ONE', number: '23', tests: 0, samples: 0, reason: 'short_number' });
  assert.equal(reason('00000104'), 'ZRS|1|NONE|0|unpaid');
  assert.equal(reason('ABC-1'), 'ZRS|1|NONE|0|unknown');
  assert.equal(reason(''), 'ZRS|1|NONE|0|unknown');
  db.close();
});

test('выключатель выключен — switched_off, тесты не ищутся; чужой адрес и чужое имя — device_unknown', () => {
  const db = clinic({ ordersOut: 0 });
  assert.equal(segs(answerOrderQuery(db, zqo('00000100'), { peer: '10.0.0.5', now: AT }).reply)[2], 'ZRS|1|NONE|0|switched_off');
  db.prepare('UPDATE lab_devices SET orders_out = 1').run();
  const before = db.prepare('SELECT COUNT(*) AS n FROM lab_devices').get().n;
  assert.equal(segs(answerOrderQuery(db, zqo('00000100'), { peer: '10.0.0.9', now: AT }).reply)[2], 'ZRS|1|NONE|0|device_unknown');
  assert.equal(segs(answerOrderQuery(db, zqo('00000100', { app: 'BS-200' }), { peer: '10.0.0.5', now: AT }).reply)[2], 'ZRS|1|NONE|0|device_unknown');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lab_devices').get().n, before, 'вопрос прибор не заводит');
  db.prepare('UPDATE lab_devices SET added = 0').run();
  assert.equal(segs(answerOrderQuery(db, zqo('00000100'), { peer: '10.0.0.5', now: AT }).reply)[2], 'ZRS|1|NONE|0|device_unknown');
  db.close();
});

test('findOrdersDevice: имя без регистра; единственная строка без имени на адресе; ::ffff:', () => {
  const db = clinic();
  assert.equal(findOrdersDevice(db, { peer: '::ffff:10.0.0.5', app: 'xn-350' }).id, 1);
  db.prepare("UPDATE lab_devices SET sending_app = ''").run();
  assert.equal(findOrdersDevice(db, { peer: '10.0.0.5', app: 'XN-350' }).id, 1);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, host, sending_app) VALUES (2, 'BS', 'mindray-bs-200', '10.0.0.5', '')`).run();
  assert.equal(findOrdersDevice(db, { peer: '10.0.0.5', app: 'XN-350' }), null, 'две строки без имени — не угадываем');
  db.close();
});

test('непонятный вопрос — ответ NONE unknown, без строки прибора', () => {
  const db = clinic();
  const r = answerOrderQuery(db, 'MSH|^~\\&|XN-350|LabPC|||1||ZQO^Z01|Q8|P|2.3.1\rZQO|1|ALL|1\r', { peer: '10.0.0.5', now: AT });
  assert.equal(segs(r.reply)[2], 'ZRS|1|NONE|0|unknown');
  db.close();
});
```

- [ ] **Шаг 2.** `node --test server/lis/orders.test.js` — FAIL (нет модуля).

- [ ] **Шаг 3. Заготовка списка дня** (A5 её заменит): `server/lis/orders-day.js`:

```js
// LIS_TWO_WAY_V1 — список дня (DAY / NEW). Заготовка: задача A5 плана.
export const DAY_LIST_MAX = 100;
export function dayList() {
  return { samples: [], more: false, reason: 'empty' };
}
```

- [ ] **Шаг 4. Код.** `server/lis/orders.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — EASY-MED ОТВЕЧАЕТ НА ВОПРОС ПРИБОРА
// (docs/specs/2026-12-23-lis-two-way-design.md, разделы 2.3–2.6).
//
// Вопрос приходит от переадресатора (ZQO^Z01, orders-wire.js) на порт
// анализаторов. Тесты пробирки — по ТЕМ ЖЕ правилам, по которым приём примет её
// результат (ingest.js worklistLines): одно правило, а не копия. Прибор здесь
// не заводится и не присваивается: вопрос — не результат. Имени пациента нет
// ни в строке «Последний вопрос», ни в журнале сообщений.
import { parseZqo, buildZro } from './orders-wire.js';
import { worklistLines } from './ingest.js';
import { normaliseProxyBarcode } from './lisproxy-form.js';
import { recordMessage, touchDevice } from './inbox.js';
import { AUTOLUMO } from './lisproxy.js';
import { dayList } from './orders-day.js';

/** Причина «заказов нет» словами — для строки журнала сообщений (экран переводит код сам). */
export const REASON_RU = Object.freeze({
  unknown: 'номер не найден', not_lab: 'услуга не лабораторная', unpaid: 'не оплачено',
  cancelled: 'отменено', refunded: 'возврат', released: 'результат уже выдан',
  no_codes: 'у панели нет подтверждённых полей этого прибора', short_number: 'короткий номер — не этикетка Easy-Med',
  ambiguous: 'на пробирке неоднозначно', switched_off: 'выключено «Отдавать заказы прибору»',
  device_unknown: 'прибор не найден, не добавлен или выключен', empty: 'ждущих проб нет',
  stale: 'номер старого или закрытого заказа', other: 'заказ не в работе лаборатории',
});

const appKey = (s) => String(s == null ? '' : s).trim().toLowerCase();
const SHORT_NUMBER = /^\d{1,7}$/;

/** Строка прибора, который спрашивает, — только поиск, без записи. */
export function findOrdersDevice(db, { peer = '', app = '' } = {}) {
  const ip = String(peer || '').replace(/^::ffff:/, '');
  if (!ip) return null;
  const rows = db.prepare('SELECT * FROM lab_devices WHERE host = ? AND via IS NULL ORDER BY id').all(ip);
  const key = appKey(app);
  const named = key ? rows.find((d) => appKey(d.sending_app) === key) : null;
  if (named) return named;
  const unnamed = rows.filter((d) => !appKey(d.sending_app));
  return rows.length === 1 && unnamed.length === 1 ? unnamed[0] : null;
}

function oneSample(db, device, number) {
  const bc = normaliseProxyBarcode(number, { autolumo: device.profile === AUTOLUMO });
  if (!bc.ok) return { samples: [], reason: SHORT_NUMBER.test(number) ? 'short_number' : 'unknown' };
  const w = worklistLines(db, { deviceId: device.id, orderId: bc.orderId, bare: bc.bare, shown: bc.barcode });
  if (!w.ok) return { samples: [], reason: w.reason || 'other' };
  return { samples: [{ number, patient: w.patient, specimen: w.specimen, codes: w.codes }] };
}

function journalText(n) {
  const head = n.mode === 'ONE' ? 'вопрос прибора о пробе ' + (n.number || '(без номера)') : n.mode === 'NEW' ? 'вопрос прибора: новые пробы дня' : 'вопрос прибора: список дня';
  if (n.samples) return head + (n.mode === 'ONE' ? ' — отдано тестов: ' + n.tests : ' — отдано проб: ' + n.samples);
  return head + ' — заказов нет: ' + (REASON_RU[n.reason] || n.reason);
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} text  ZQO^Z01 целиком
 * @param {{peer?:string, now?:Date}} [o]
 * @returns {{code:'AA', kind:'query', reply:string}}  reply — ZRO^Z02 без кадра MLLP
 */
export function answerOrderQuery(db, text, { peer = '', now = new Date() } = {}) {
  const q = parseZqo(text);
  if (!q.ok) return { code: 'AA', kind: 'query', reply: buildZro({ now, reason: 'unknown' }) };
  const device = findOrdersDevice(db, { peer, app: q.app });
  let res;
  if (!device || Number(device.added) !== 1 || Number(device.enabled) !== 1) res = { samples: [], reason: 'device_unknown' };
  else if (Number(device.orders_out) !== 1) res = { samples: [], reason: 'switched_off' };
  else if (q.mode === 'ONE') res = oneSample(db, device, q.number);
  else res = dayList(db, device, { onlyNew: q.mode === 'NEW' });
  const reply = buildZro({ queryId: q.controlId, app: q.app, now, ...res });
  const tests = res.samples.reduce((n, s) => n + s.codes.length, 0);
  const n = { mode: q.mode, number: q.mode === 'ONE' ? q.number : '', tests, samples: res.samples.length, reason: res.samples.length ? '' : res.reason || 'unknown' };
  if (device) {
    db.prepare('UPDATE lab_devices SET last_query_at = ?, last_query_note = ? WHERE id = ?')
      .run(now.toISOString().replace(/\.\d{3}Z$/, 'Z'), JSON.stringify(n), device.id);
  }
  recordMessage(db, { deviceId: device ? device.id : null, peer, raw: text, sampleId: n.number, visitServiceId: null,
    status: 'unmatched', detail: journalText(n), kind: 'query', resolved: true });
  if (device) touchDevice(db, device.id);
  return { code: 'AA', kind: 'query', reply };
}
```

Проверить, что `AUTOLUMO` экспортирован из `./lisproxy.js` (`export const AUTOLUMO = 'autobio-autolumo-a1000'`, строка 18) и что импорт `lisproxy.js` не создаёт круга (`lisproxy.js` не импортирует `orders.js`). Если круг есть — объявить в `orders.js` свою константу `const AUTOLUMO = 'autobio-autolumo-a1000';` с комментарием «то же, что lisproxy.js».

- [ ] **Шаг 5.** `node --test server/lis/orders.test.js` — PASS (6).

- [ ] **Шаг 6. Коммит** (`server/lis/orders.js`, `server/lis/orders-day.js`, `server/lis/orders.test.js`): `LIS_TWO_WAY_V1: Easy-Med отвечает на вопрос прибора об одной пробе — правила рабочего списка, выключатель, «Последний вопрос» без имени`.

---

### Задача A5: список дня — `orders-day.js`

**Файлы:** заменить `server/lis/orders-day.js`; создать `server/lis/orders-day.test.js`.

Правила (спецификация, 2.4): визиты сегодняшнего местного дня; ключ пробирки — самая старая открытая оплаченная лабораторная строка визита (`queued`, `collected`, `in_progress`, `resulted`), номер — этикетка дня (`dayLabelValue`); проба идёт в список, только если `worklistLines` по этой этикетке её принимает и ни у одной её строки (`lineIds`) нет сохранённого значения; от старой к новой; не больше 100 — остальное `MORE`; `NEW` пропускает этикетки, уже отданные этому прибору списком сегодня; каждая отданная этикетка записывается в `lab_device_orders_sent`, записи старше 7 дней удаляются.

- [ ] **Шаг 1. Тест (падает).** `server/lis/orders-day.test.js`:

```js
// LIS_TWO_WAY_V1 — список дня для прибора без сканера (DAY) и «только новые» (NEW).
import test from 'node:test';
import assert from 'node:assert/strict';
import { dayList } from './orders-day.js';
import { freshDb, bindPanel } from '../test-helpers/lisproxy-clinic.js';

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
function clinic() {
  const db = freshDb();
  db.exec(`
    INSERT INTO patients (id, full_name, last_name, first_name, middle_name, date_of_birth, gender) VALUES
      (1, 'Тестова Анна Сергеевна', 'Тестова', 'Анна', 'Сергеевна', '1990-01-15', 'female'),
      (2, 'Пробный Борис', '', '', '', NULL, 'male');
    INSERT INTO visits (id, patient_id, visit_date, status) VALUES
      (10, 1, ${NOW}, 'scheduled'), (11, 2, ${NOW}, 'scheduled'), (12, 1, '2026-01-05', 'completed'), (13, 2, ${NOW}, 'scheduled');
    INSERT INTO services (id, name, is_lab, specimen) VALUES (1, 'ОАК', 1, 'Кровь'), (2, 'Глюкоза', 1, 'Сыворотка');
    INSERT INTO visit_services (id, visit_id, service_id, status, created_at) VALUES
      (100, 10, 1, 'collected', ${NOW}), (101, 11, 1, 'collected', ${NOW}),
      (102, 12, 1, 'collected', '2026-01-05T08:00:00Z'), (103, 13, 2, 'collected', ${NOW});
  `);
  db.prepare(`INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed, sending_app, orders_out)
              VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1, 'XN-350', 1)`).run();
  bindPanel(db, { id: 1, serviceId: 1, deviceId: 1, name: 'ОАК', lines: [['WBC', 'Лейкоциты', 'WBC'], ['RBC', 'Эритроциты', 'RBC']] });
  return { db, device: db.prepare('SELECT * FROM lab_devices WHERE id = 1').get() };
}

test('DAY: сегодняшние пробы этого прибора от старой к новой; чужой прибор и вчерашние — нет', () => {
  const { db, device } = clinic();
  const r = dayList(db, device);
  assert.deepEqual(r.samples.map((s) => s.number), ['90000100', '90000101']);
  assert.equal(r.more, false);
  assert.deepEqual(r.samples[0].codes, ['WBC', 'RBC']);
  assert.equal(r.samples[1].patient.full_name, 'Пробный Борис');
  db.close();
});

test('DAY: проба с сохранённым значением не идёт', () => {
  const { db, device } = clinic();
  db.prepare("INSERT INTO lab_results (visit_service_id, value) VALUES (101, '5.1')").run();
  assert.deepEqual(dayList(db, device).samples.map((s) => s.number), ['90000100']);
  db.close();
});

test('NEW: второй раз — пусто; DAY по-прежнему отдаёт всё; учёт старше 7 дней удаляется', () => {
  const { db, device } = clinic();
  db.prepare("INSERT INTO lab_device_orders_sent (device_id, barcode, sent_at) VALUES (1, '90000999', '2026-01-01T00:00:00Z')").run();
  assert.equal(dayList(db, device, { onlyNew: true }).samples.length, 2);
  const again = dayList(db, device, { onlyNew: true });
  assert.deepEqual([again.samples.length, again.reason], [0, 'empty']);
  assert.equal(dayList(db, device).samples.length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lab_device_orders_sent WHERE barcode = '90000999'").get().n, 0);
  db.close();
});

test('предел: max проб и MORE', () => {
  const { db, device } = clinic();
  const r = dayList(db, device, { max: 1 });
  assert.deepEqual([r.samples.length, r.more], [1, true]);
  db.close();
});

test('нет ждущих проб — reason empty', () => {
  const { db, device } = clinic();
  db.prepare("UPDATE visit_services SET status = 'completed'").run();
  assert.deepEqual(dayList(db, device), { samples: [], more: false, reason: 'empty' });
  db.close();
});
```

- [ ] **Шаг 2.** `node --test server/lis/orders-day.test.js` — FAIL (заготовка отдаёт пусто).

- [ ] **Шаг 3. Код.** `server/lis/orders-day.js` целиком:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23, D3) — СПИСОК ДНЯ ДЛЯ ПРИБОРА
// (docs/specs/2026-12-23-lis-two-way-design.md, 2.4).
//
// Прибор без сканера спрашивает «все пробы дня» (DAY) или «новые с прошлого
// раза» (NEW). Номер пробы в списке — этикетка дня визита (LAB_ONE_BARCODE_V1),
// и каждая проба проверяется ТЕМ ЖЕ worklistLines, что и вопрос об одной
// пробирке: что приём не примет, в список не идёт (в том числе «неоднозначно»
// — пробирки повторного забора и мочи со своими этикетками).
import { worklistLines } from './ingest.js';
import { dayLabelValue } from '../../public/js/shared/lab-day-label.js';
import { today, localDate } from '../services/domain/day.js';

export const DAY_LIST_MAX = 100;
/** Открытые оплаченные статусы — те же, по которым карточка выбирает строку этикетки дня. */
const DAY_KEY_STATUSES = Object.freeze(['queued', 'collected', 'in_progress', 'resulted']);
const KEEP_DAYS = 7;

/**
 * @param {import('better-sqlite3').Database} db
 * @param {object} device  строка lab_devices
 * @param {{onlyNew?:boolean, max?:number}} [o]
 * @returns {{samples:Array<{number:string, patient:object, specimen:string, codes:string[]}>, more:boolean, reason?:string}}
 */
export function dayList(db, device, { onlyNew = false, max = DAY_LIST_MAX } = {}) {
  const t = today(db);
  const holes = DAY_KEY_STATUSES.map(() => '?').join(',');
  const keys = db.prepare(`SELECT MIN(vs.id) AS id FROM visit_services vs
                             JOIN services s ON s.id = vs.service_id AND s.is_lab = 1
                             JOIN visits v ON v.id = vs.visit_id
                            WHERE vs.status IN (${holes})
                              AND (${localDate('v.visit_date')} = ? OR ${localDate('vs.created_at')} = ?)
                            GROUP BY vs.visit_id ORDER BY 1`).all(...DAY_KEY_STATUSES, t, t);
  const sentToday = onlyNew
    ? new Set(db.prepare(`SELECT barcode FROM lab_device_orders_sent WHERE device_id = ? AND ${localDate('sent_at')} = ?`).all(device.id, t).map((r) => r.barcode))
    : new Set();
  const hasValue = db.prepare("SELECT 1 FROM lab_results WHERE visit_service_id = ? AND TRIM(COALESCE(value, '')) <> '' LIMIT 1");
  const samples = [];
  let more = false;
  for (const { id } of keys) {
    const label = dayLabelValue(id);
    if (!label || sentToday.has(label)) continue;
    const w = worklistLines(db, { deviceId: device.id, orderId: Number(label), bare: true, shown: label });
    if (!w.ok || w.lineIds.some((lineId) => hasValue.get(lineId))) continue;
    if (samples.length >= max) { more = true; break; }
    samples.push({ number: label, patient: w.patient, specimen: w.specimen, codes: w.codes });
  }
  if (!samples.length) return { samples, more: false, reason: 'empty' };
  const mark = db.prepare('INSERT INTO lab_device_orders_sent (device_id, barcode) VALUES (?, ?)');
  db.transaction(() => {
    for (const s of samples) mark.run(device.id, s.number);
    db.prepare("DELETE FROM lab_device_orders_sent WHERE device_id = ? AND sent_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)").run(device.id, '-' + KEEP_DAYS + ' days');
  })();
  return { samples, more };
}
```

- [ ] **Шаг 4.** `node --test server/lis/orders-day.test.js server/lis/orders.test.js` — PASS. Дописать в `orders.test.js` один тест `DAY` через `answerOrderQuery`:

```js
test('DAY через вопрос: список, «Последний вопрос» — число проб', () => {
  const db = clinic();
  const s = segs(answerOrderQuery(db, zqo('', { mode: 'DAY' }), { peer: '10.0.0.5', now: AT }).reply);
  assert.equal(s[2], 'ZRS|1|FOUND|1|');
  assert.deepEqual(note(db), { mode: 'DAY', number: '', tests: 2, samples: 1, reason: '' });
  db.close();
});
```
и снова `node --test server/lis/orders.test.js` — PASS (7).

- [ ] **Шаг 5. Коммит** (`server/lis/orders-day.js`, `server/lis/orders-day.test.js`, `server/lis/orders.test.js`): `LIS_TWO_WAY_V1: список дня для прибора — этикетки дня, те же правила, без проб с результатами; «только новые» по учёту за сегодня`.

---

### Задача A6: слушатель анализаторов отвечает на `ZQO^Z01`

**Файлы:** изменить `server/lis/index.js` (слушатель, около строки 366); создать `server/lis/orders-listener.test.js`.

- [ ] **Шаг 1. Тест (падает).** `server/lis/orders-listener.test.js`:

```js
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
```

- [ ] **Шаг 2.** `node --test server/lis/orders-listener.test.js` — FAIL (ответ ACK^R01 AR вместо ZRO).

- [ ] **Шаг 3. Код.** В `server/lis/index.js`:
  - импорт рядом с `receiveMessage`: `import { answerOrderQuery } from './orders.js';   // LIS_TWO_WAY_V1 — вопрос переадресатора о пробирке` и `import { ZQO_TYPE } from './orders-wire.js';   // LIS_TWO_WAY_V1`;
  - в `onMessage` слушателя сразу после `const env = readEnvelope(text);` (около строки 366):
    ```js
          // LIS_TWO_WAY_V1 — вопрос переадресатора о пробирке (ZQO^Z01): ответ ZRO^Z02.
          // Прибор не заводится и не присваивается — вопрос не результат (orders.js).
          if (env.type === ZQO_TYPE) return answerOrderQuery(db, text, { peer: ip });
    ```
  Проверить: `readEnvelope` кладёт в `env` поля `mshOf` (в том числе `type`) — строка 240 `wire.js` (`{ ...msh, kind: … }`). Если у объекта `mshOf` поле типа называется иначе — взять его имя оттуда.

- [ ] **Шаг 4.** `node --test server/lis/orders-listener.test.js server/lis/index.test.js` — PASS (прежний тест «QRY^Q02 по проводу» — без изменений).

- [ ] **Шаг 5. Коммит** (`server/lis/index.js`, `server/lis/orders-listener.test.js`): `LIS_TWO_WAY_V1: порт анализаторов отвечает на вопрос переадресатора ZQO^Z01; вопрос прибор не заводит`.

---

### Задача A7: LIS Proxy отдаёт ФИО (D2)

**Файлы:** изменить `server/lis/lisproxy-form.js` (`worklistEntries`, около строки 161); тесты: `server/lis/lisproxy-form.test.js`, `server/lis/lisproxy-worklist.test.js` и все прочие, где ждут `surname: ''`.

- [ ] **Шаг 1. Тест (падает).** В конец `server/lis/lisproxy-form.test.js`:

```js
// LIS_TWO_WAY_V1 (D2, владелец 2026-12-23) — прокси тоже отдаёт ФИО (отменяет «имён нет» 2026-10-09).
test('worklistEntries: фамилия; имя и отчество через пробел; без полей — full_name в фамилии', async () => {
  const { worklistEntries, proxyNames } = await import('./lisproxy-form.js');
  assert.deepEqual(proxyNames({ last_name: 'Тестова', first_name: 'Анна', middle_name: 'Сергеевна' }), { surname: 'Тестова', name: 'Анна Сергеевна' });
  assert.deepEqual(proxyNames({ full_name: 'Пробный Борис' }), { surname: 'Пробный Борис', name: '' });
  assert.deepEqual(proxyNames({ last_name: 'А\r\nБ' }), { surname: 'А Б', name: '' });
  const e = worklistEntries({ barcode: 'LAB-000100', codes: ['GLU'], patient: { last_name: 'Тестова', first_name: 'Анна', date_of_birth: '1990-01-15', gender: 'female' }, specimen: 'Сыворотка' });
  assert.equal(e[0].surname, 'Тестова');
  assert.equal(e[0].name, 'Анна');
});
```
(Если в файле нет `import assert` / `import test` с этими именами — использовать те, что уже импортированы в его начале.)

- [ ] **Шаг 2.** `node --test server/lis/lisproxy-form.test.js` — FAIL.

- [ ] **Шаг 3. Код.** В `server/lis/lisproxy-form.js` перед `worklistEntries`:

```js
/**
 * LIS_TWO_WAY_V1 (D2, владелец 2026-12-23) — ФИО для прокси: фамилия; имя и
 * отчество через пробел; поля пусты — full_name целиком в фамилии. Отменяет
 * «имён нет» (решение 2026-10-09, п. 2): обе связи отдают одно и то же.
 */
export function proxyNames(p = {}) {
  const one = (v) => t(v).replace(/[\r\n]+/g, ' ');
  const last = one(p && p.last_name), first = one(p && p.first_name), middle = one(p && p.middle_name);
  if (!last && !first && !middle) return { surname: one(p && p.full_name), name: '' };
  return { surname: last, name: [first, middle].filter(Boolean).join(' ') };
}
```
и в `worklistEntries`: перед `codes.forEach` — `const names = proxyNames(patient || {});`, поля `surname: names.surname, name: names.name,`. JSDoc функции: «Имён нет (решение владельца 2)» → «ФИО — proxyNames (LIS_TWO_WAY_V1, D2)».

- [ ] **Шаг 4. Прежние тесты.** `grep -rn "surname: ''" server --include=*.test.js` и в фикстурах `grep -rn '"surname":""' server/test-helpers`. Пациенты фикстур (`test-helpers/lisproxy-clinic.js` `seedOrders`) заданы только `full_name`, значит ожидание становится `surname: '<full_name пациента>', name: ''`: пациент 3 — `'Иванов Иван'`, 4 — `'Каримова Азиза'`, 5 — `'Петров Пётр'`. Если ожидаемые ответы лежат в `server/test-helpers/lisproxy-fixtures.json` — обновить там так же. Затем `node --test server/lis/lisproxy-form.test.js server/lis/lisproxy-worklist.test.js server/lis/lisproxy-fixtures.test.js server/lis/lisproxy-label-digits.test.js server/lis/lisproxy-model-rules.test.js server/routes/lisproxy.test.js` — PASS.

- [ ] **Шаг 5. Коммит** (названные файлы): `LIS_TWO_WAY_V1 (D2): LIS Proxy отдаёт прибору ФИО — как и переадресатор`.

---

### Задача A8: экран «Анализаторы» — флажок и «Последний вопрос»

**Файлы:** изменить `public/js/admin/views/lab-devices-lists.js`, `public/js/admin/views/lab-devices-lists.test.mjs`, `public/js/admin/views/lab-devices.js` (форма `openForm`, около строк 595–737), `public/js/admin/i18n-strings.js`; создать `server/routes/lab-devices-orders-db.test.js`.

- [ ] **Шаг 1. Тест чистой части (падает).** В конец `public/js/admin/views/lab-devices-lists.test.mjs` (импорт — из того же файла `./lab-devices-lists.js`, как у прочих тестов в нём):

```js
// LIS_TWO_WAY_V1 — строка «Последний вопрос»: запись сервера читается без ошибок.
test('queryNote: JSON сервера; мусор и пусто — null; список причин — как у сервера', async () => {
  const { queryNote, QUERY_REASONS } = await import('./lab-devices-lists.js');
  assert.deepEqual(queryNote('{"mode":"ONE","number":"90000100","tests":5,"samples":1,"reason":""}'), { mode: 'ONE', number: '90000100', tests: 5, samples: 1, reason: '' });
  assert.equal(queryNote(''), null);
  assert.equal(queryNote('{bad'), null);
  assert.equal(queryNote('{"mode":"ALL"}'), null);
  assert.deepEqual([...QUERY_REASONS].sort(), ['ambiguous', 'cancelled', 'device_unknown', 'empty', 'no_codes', 'not_lab', 'other', 'refunded', 'released', 'short_number', 'stale', 'switched_off', 'unknown', 'unpaid']);
});
```

- [ ] **Шаг 2.** `node --test public/js/admin/views/lab-devices-lists.test.mjs` — FAIL.

- [ ] **Шаг 3. Чистая часть.** В конец `public/js/admin/views/lab-devices-lists.js`:

```js
// LIS_TWO_WAY_V1 — «Последний вопрос» прибора. Сервер (server/lis/orders.js) пишет
// JSON без имени пациента: вид (ONE / DAY / NEW), номер, сколько тестов и проб, причину.
// Коды причин — те же, что у сервера; слова — в lab-devices.js (tr() только с текстом).
export const QUERY_REASONS = Object.freeze(['unknown', 'not_lab', 'unpaid', 'cancelled', 'refunded', 'released', 'no_codes',
    'short_number', 'ambiguous', 'switched_off', 'device_unknown', 'empty', 'stale', 'other']);
const QUERY_MODES = new Set(['ONE', 'DAY', 'NEW']);
/** @returns {{mode:string, number:string, tests:number, samples:number, reason:string} | null} */
export function queryNote(raw) {
    try {
        const n = JSON.parse(String(raw == null ? '' : raw));
        return n && typeof n === 'object' && QUERY_MODES.has(n.mode) ? n : null;
    } catch { return null; }
}
```

- [ ] **Шаг 4.** `node --test public/js/admin/views/lab-devices-lists.test.mjs` — PASS.

- [ ] **Шаг 5. Тест записи через /api/db (падает).** `server/routes/lab-devices-orders-db.test.js` — по образцу `server/routes/lab-devices-db.test.js` (скопировать оттуда `startServer`, `login`, `post`, `dbCall`, `update` без изменений), затем:

```js
test('LIS_TWO_WAY_V1: лаборант включает «Отдавать заказы прибору»; «Последний вопрос» с экрана не пишется', async () => {
  const { db, server, base } = await startServer();
  try {
    db.prepare("INSERT INTO lab_devices (id, name, profile, transport, host, port, enabled, added, model_confirmed) VALUES (1, 'XN-350', 'sysmex-xn-350', 'mllp', '10.0.0.5', 2575, 1, 1, 1)").run();
    const cookie = await login(base);
    const ok = await update(base, cookie, 1, { orders_out: 1 });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(db.prepare('SELECT orders_out FROM lab_devices WHERE id = 1').get().orders_out, 1);
    const bad = await update(base, cookie, 1, { last_query_note: '{"mode":"ONE"}' });
    assert.notEqual(bad.status, 200);
    assert.equal(db.prepare('SELECT last_query_note FROM lab_devices WHERE id = 1').get().last_query_note, null);
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
});
```
`node --test server/routes/lab-devices-orders-db.test.js` — PASS после A1 (реестр уже поправлен). Если FAIL на первом `update` — проверить шаг 6 задачи A1.

- [ ] **Шаг 6. Экран.** В `public/js/admin/views/lab-devices.js`:
  - в импорт из `./lab-devices-lists.js?v=lists4` (строка 25) добавить `queryNote`. Строку `?v=lists4` НЕ менять: JS идёт без кэша (память «EasyMed Cloudflare cache» — номера `?v=` не поднимаем), а разные `?v=` у одного модуля загрузили бы его дважды;
  - в `openForm` после `const enabledInp = …` (строка 595):
    ```js
        // LIS_TWO_WAY_V1 — «Отдавать заказы прибору»: выключено у всех, включают по одному.
        const ordersInp = h('input', { type: 'checkbox', checked: Number(d.orders_out) === 1 ? true : null });
    ```
  - после `body.appendChild(h('label', … enabledInp …))` (строки 712–713):
    ```js
        body.appendChild(h('label', { class: 'ld-form-check' }, ordersInp,
            h('span', null, tr('Отдавать заказы прибору'),
                h('span', { class: 'muted', style: { marginLeft: '6px' } },
                    tr('Прибор получит ФИО, пол, дату рождения и тесты пробирки. Нужен новый пакет переадресатора')))));
        if (device) body.appendChild(h('p', { class: 'muted' }, lastQueryLine(device)));   // LIS_TWO_WAY_V1
    ```
  - в `payload` функции `save()` (строка 735) после `enabled: …`: `orders_out: ordersInp.checked ? 1 : 0,   // LIS_TWO_WAY_V1`;
  - функция рядом с `openForm` (внутри того же замыкания экрана):
    ```js
    // LIS_TWO_WAY_V1 — строка «Последний вопрос»: время, номер и итог; имени пациента в записи нет.
    function lastQueryLine(d) {
        const n = queryNote(d.last_query_note);
        if (!n || !d.last_query_at) return tr('Вопросов от прибора ещё не было');
        const when = fmtDateTime(d.last_query_at);
        const why = reasonText(n.reason);
        if (n.mode === 'ONE') {
            return n.samples
                ? trf('Последний вопрос: {when}, проба {number} — отдано тестов: {count}', { when, number: n.number, count: n.tests })
                : trf('Последний вопрос: {when}, проба {number} — заказов нет: {why}', { when, number: n.number, why });
        }
        return n.samples
            ? trf('Последний вопрос: {when}, список дня — отдано проб: {count}', { when, count: n.samples })
            : trf('Последний вопрос: {when}, список дня — заказов нет: {why}', { when, why });
    }
    // Слова причин — литералами: проверка словаря ищет tr('…') в тексте экрана.
    function reasonText(code) {
        switch (code) {
            case 'unknown': return tr('номер не найден');
            case 'not_lab': return tr('услуга не лабораторная');
            case 'unpaid': return tr('не оплачено');
            case 'cancelled': return tr('отменено');
            case 'refunded': return tr('возврат');
            case 'released': return tr('результат уже выдан');
            case 'no_codes': return tr('у панели нет подтверждённых полей этого прибора');
            case 'short_number': return tr('короткий номер — не этикетка Easy-Med');
            case 'ambiguous': return tr('на пробирке неоднозначно');
            case 'switched_off': return tr('выключено «Отдавать заказы прибору»');
            case 'device_unknown': return tr('прибор не добавлен или выключен');
            case 'empty': return tr('ждущих проб нет');
            case 'stale': return tr('номер старого или закрытого заказа');
            default: return tr('заказ не в работе лаборатории');
        }
    }
    ```
  Форма прибора LIS Proxy (`openProxyForm`) не меняется: у прокси свой рабочий список.

- [ ] **Шаг 7. Строки.** В `public/js/admin/i18n-strings.js` рядом с `"Включён — слушать этот прибор"` добавить (узбекский — латиница, апостроф ‘ U+2018; в uz/en нет кириллицы):

```js
  "Отдавать заказы прибору": {"en":"Send orders to the analyzer","ru":"Отдавать заказы прибору","uz":"Buyurtmalarni analizatorga berish"},
  "Прибор получит ФИО, пол, дату рождения и тесты пробирки. Нужен новый пакет переадресатора": {"en":"The analyzer gets the patient's full name, sex, date of birth and the tube's tests. Needs the new forwarder package","ru":"Прибор получит ФИО, пол, дату рождения и тесты пробирки. Нужен новый пакет переадресатора","uz":"Analizator bemorning F.I.Sh., jinsi, tug‘ilgan sanasi va probirka testlarini oladi. Yangi uzatuvchi paketi kerak"},
  "Вопросов от прибора ещё не было": {"en":"No questions from the analyzer yet","ru":"Вопросов от прибора ещё не было","uz":"Analizatordan hali savol bo‘lmagan"},
  "Последний вопрос: {when}, проба {number} — отдано тестов: {count}": {"en":"Last question: {when}, sample {number} — tests sent: {count}","ru":"Последний вопрос: {when}, проба {number} — отдано тестов: {count}","uz":"Oxirgi savol: {when}, namuna {number} — yuborilgan testlar: {count}"},
  "Последний вопрос: {when}, проба {number} — заказов нет: {why}": {"en":"Last question: {when}, sample {number} — no orders: {why}","ru":"Последний вопрос: {when}, проба {number} — заказов нет: {why}","uz":"Oxirgi savol: {when}, namuna {number} — buyurtma yo‘q: {why}"},
  "Последний вопрос: {when}, список дня — отдано проб: {count}": {"en":"Last question: {when}, day list — samples sent: {count}","ru":"Последний вопрос: {when}, список дня — отдано проб: {count}","uz":"Oxirgi savol: {when}, kun ro‘yxati — yuborilgan namunalar: {count}"},
  "Последний вопрос: {when}, список дня — заказов нет: {why}": {"en":"Last question: {when}, day list — no orders: {why}","ru":"Последний вопрос: {when}, список дня — заказов нет: {why}","uz":"Oxirgi savol: {when}, kun ro‘yxati — buyurtma yo‘q: {why}"},
  "номер не найден": {"en":"number not found","ru":"номер не найден","uz":"raqam topilmadi"},
  "услуга не лабораторная": {"en":"not a lab service","ru":"услуга не лабораторная","uz":"xizmat laboratoriya xizmati emas"},
  "не оплачено": {"en":"not paid","ru":"не оплачено","uz":"to‘lanmagan"},
  "отменено": {"en":"cancelled","ru":"отменено","uz":"bekor qilingan"},
  "возврат": {"en":"refunded","ru":"возврат","uz":"qaytarilgan"},
  "результат уже выдан": {"en":"result already issued","ru":"результат уже выдан","uz":"natija allaqachon berilgan"},
  "у панели нет подтверждённых полей этого прибора": {"en":"the panel has no confirmed fields for this analyzer","ru":"у панели нет подтверждённых полей этого прибора","uz":"panelda bu analizatorning tasdiqlangan maydonlari yo‘q"},
  "короткий номер — не этикетка Easy-Med": {"en":"short number — not an Easy-Med label","ru":"короткий номер — не этикетка Easy-Med","uz":"qisqa raqam — Easy-Med yorlig‘i emas"},
  "на пробирке неоднозначно": {"en":"the tube is ambiguous","ru":"на пробирке неоднозначно","uz":"probirka bo‘yicha noaniq"},
  "выключено «Отдавать заказы прибору»": {"en":"«Send orders to the analyzer» is off","ru":"выключено «Отдавать заказы прибору»","uz":"«Buyurtmalarni analizatorga berish» o‘chirilgan"},
  "прибор не добавлен или выключен": {"en":"the analyzer is not added or is off","ru":"прибор не добавлен или выключен","uz":"analizator qo‘shilmagan yoki o‘chirilgan"},
  "ждущих проб нет": {"en":"no samples waiting","ru":"ждущих проб нет","uz":"kutayotgan namunalar yo‘q"},
  "номер старого или закрытого заказа": {"en":"number of an old or closed order","ru":"номер старого или закрытого заказа","uz":"eski yoki yopilgan buyurtma raqami"},
  "заказ не в работе лаборатории": {"en":"the order is not in lab work","ru":"заказ не в работе лаборатории","uz":"buyurtma laboratoriyada ishda emas"},
```
Если какой-то ключ в файле уже есть — не дублировать (поиск по ключу перед вставкой).

- [ ] **Шаг 8.** `node --test public/js/admin/views/lab-devices-lists.test.mjs public/js/admin/views/lab-devices.test.mjs server/routes/lab-devices-orders-db.test.js server/routes/lab-devices-db.test.js` и тесты словаря: `ls public/js/admin/*i18n*.test.* scripts/*i18n*.test.* 2>/dev/null` — запустить найденные. Всё PASS.

- [ ] **Шаг 9. Посмотреть глазами** на :8000 нельзя до общей проверки (C3) — дерево :8000 обновляется только там. Здесь — только тесты.

- [ ] **Шаг 10. Коммит** (названные файлы): `LIS_TWO_WAY_V1: «Анализаторы» — флажок «Отдавать заказы прибору» и строка «Последний вопрос» (ru/uz/en)`.

---

## Часть B — переадресатор (`C:\Users\user\Desktop\new lis`)

Перед задачей B1: `cd "C:\Users\user\Desktop\new lis"`, `git status --short` (должно быть чисто), `git switch -c feat/two-way master`. Все команды части B — из корня этого репозитория. Номера проб в тестах — выдуманные (`LAB-000123`, `90000100`, `00000100`); серийный номер XN — `00-99^99999^^^^AB123456`.

Общее для части B:
- Ответ прибору с именем пациента **никуда не пишется**: ни в `raw\`, ни в журнал. В `raw\` по-прежнему ложится только вопрос прибора (в нём номер, имени нет).
- Код работает и на Node 16 (Windows 7, `runtime\win7\node.exe`): в `src\` — только то, что уже встречается в `src\` (без `fs.readdirSync(..., {recursive})`, `Array.prototype.findLast` и подобного). Тесты запускаются на Node 24.

### Задача B1: имя для прибора — `src/orders/names.js`

**Файлы:** создать `src/orders/names.js`, `tests/orders-names.test.js`.

- [ ] **Шаг 1. Тест (падает).** `tests/orders-names.test.js`:

```js
// LIS_TWO_WAY_V1 — имя пациента для прибора: латиница по узбекской таблице,
// без разделителей HL7/ASTM, windows-1251 для BS-200 и CL-900i. Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { latinName, stripDelims, encode1251, personName } from '../src/orders/names.js';

test('латиница по узбекской таблице; заглавное слово — заглавными; знаки вне ASCII уходят', () => {
  assert.equal(latinName('Шартлиева Ўғилой Қаҳҳоровна'), "Shartlieva O'g'iloy Qahhorovna");
  assert.equal(latinName('ХОЛМАТОВ ЖАСУР'), 'XOLMATOV JASUR');
  assert.equal(latinName('Маъруфа Игоревна'), "Ma'rufa Igorevna");
  assert.equal(latinName('Юрьева Ёқутхон Щукина Цой'), 'Yureva Yoqutxon Shukina Tsoy');
  assert.equal(latinName('Oʻgʻiloy G‘ulom'), "O'g'iloy G'ulom");
  assert.equal(latinName('Анна 😀 №5'), 'Anna 5');
  assert.equal(latinName(null), '');
});

test('разделители HL7 и ASTM, переводы строк — пробелом', () => {
  assert.equal(stripDelims('А|Б^В\\Г&Д~Е\r\nЖ'), 'А Б В Г Д Е Ж');
});

test('windows-1251: кириллица, Ё, №, Ў; Қ Ғ Ҳ — ближайшей русской; прочее — «?»', () => {
  assert.deepEqual([...encode1251('АяЁё№ Ўў Қ ғ Ҳ x ✓')],
    [0xc0, 0xff, 0xa8, 0xb8, 0xb9, 0x20, 0xa1, 0xa2, 0x20, 0xca, 0x20, 0xe3, 0x20, 0xd5, 0x20, 0x78, 0x20, 0x3f]);
});

test('personName: латиница с пределом длины; кириллица — только без разделителей', () => {
  assert.deepEqual(personName({ last: 'Абдурахмонова-Шарипова', first: 'Ўғилой' }, { script: 'latin', max: 20 }),
    { last: 'Abduraxmonova-Sharip', first: "O'g'iloy", middle: '' });
  assert.deepEqual(personName({ last: 'А|Б', first: 'Вера' }, { script: 'cyrillic' }), { last: 'А Б', first: 'Вера', middle: '' });
});
```

- [ ] **Шаг 2.** `node --test tests/orders-names.test.js` — FAIL (нет модуля).

- [ ] **Шаг 3. Код.** `src/orders/names.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — ИМЯ ПАЦИЕНТА ДЛЯ ПРИБОРА.
//
// Easy-Med отдаёт ФИО полями (фамилия, имя, отчество). Кириллицу показывают
// только BS-200 и CL-900i (windows-1251); BC, A1000 и XN — латиницей по
// узбекской таблице (Ш → Sh, Ў → O', Х → X, Ъ → '). Разделители HL7 и ASTM
// в имени заменяются пробелом — иначе они сломали бы ответ прибору.
const BASE = {
  А: 'A', Б: 'B', В: 'V', Г: 'G', Д: 'D', Е: 'E', Ё: 'Yo', Ж: 'J', З: 'Z', И: 'I', Й: 'Y', К: 'K', Л: 'L',
  М: 'M', Н: 'N', О: 'O', П: 'P', Р: 'R', С: 'S', Т: 'T', У: 'U', Ф: 'F', Х: 'X', Ц: 'Ts', Ч: 'Ch', Ш: 'Sh',
  Щ: 'Sh', Ъ: "'", Ы: 'I', Ь: '', Э: 'E', Ю: 'Yu', Я: 'Ya', Ў: "O'", Қ: 'Q', Ғ: "G'", Ҳ: 'H',
};
const APOSTROPHES = /[‘’ʻʼ`´]/g;

function latinChar(ch) {
  const up = ch.toUpperCase();
  if (!Object.hasOwn(BASE, up)) return ch;
  return ch === up ? BASE[up] : BASE[up].toLowerCase();
}

/** Латиница по узбекской таблице; слово целиком заглавными — заглавными; вне ASCII — убрать. */
export function latinName(s) {
  return String(s ?? '').replace(APOSTROPHES, "'").split(/(\s+)/).map((word) => {
    const caps = word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase();
    const t = [...word].map(latinChar).join('');
    return caps ? t.toUpperCase() : t;
  }).join('').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();
}

/** Разделители HL7 (| ^ ~ \ &) и ASTM, управляющие байты — пробелом. */
export function stripDelims(s) {
  return String(s ?? '').replace(/[|^\\&~\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
}

const NEAREST = { Қ: 'К', қ: 'к', Ғ: 'Г', ғ: 'г', Ҳ: 'Х', ҳ: 'х' };
const EXTRA_1251 = new Map([['Ё', 0xa8], ['ё', 0xb8], ['№', 0xb9], ['«', 0xab], ['»', 0xbb], ['–', 0x96], ['—', 0x97],
  ['‘', 0x91], ['’', 0x92], ['Ў', 0xa1], ['ў', 0xa2]]);

/** Текст → байты windows-1251 (так пишут BS-200 и CL-900i); чего нет в таблице — «?». */
export function encode1251(text) {
  const out = [];
  for (const raw of String(text ?? '')) {
    const ch = NEAREST[raw] || raw;
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c >= 0x410 && c <= 0x44f) out.push(c - 0x410 + 0xc0);
    else if (EXTRA_1251.has(ch)) out.push(EXTRA_1251.get(ch));
    else out.push(0x3f);
  }
  return Buffer.from(out);
}

/**
 * ФИО для прибора. script: 'latin' | 'cyrillic'; max — предел длины каждого поля (0 — без предела).
 * @returns {{last:string, first:string, middle:string}}
 */
export function personName(name = {}, { script = 'latin', max = 0 } = {}) {
  const one = (v) => {
    let t = stripDelims(v);
    if (script === 'latin') t = latinName(t);
    return max ? t.slice(0, max).trim() : t;
  };
  const n = name || {};
  return { last: one(n.last), first: one(n.first), middle: one(n.middle) };
}
```

- [ ] **Шаг 4.** `node --test tests/orders-names.test.js` — PASS (4).

- [ ] **Шаг 5. Коммит** (`src/orders/names.js`, `tests/orders-names.test.js`): `LIS_TWO_WAY_V1: имя пациента для прибора — латиница по узбекской таблице, windows-1251, без разделителей`.

---

### Задача B2: вопрос Easy-Med — `src/orders/ask.js` и поддельный Easy-Med

**Файлы:** создать `src/orders/ask.js`, `tests/helpers/fake-orders.js`, `tests/orders-ask.test.js`.

- [ ] **Шаг 1. Поддельный Easy-Med 3.33.** `tests/helpers/fake-orders.js`:

```js
// Поддельный Easy-Med 3.33+ для двусторонней связи (LIS_TWO_WAY_V1): на результат —
// ACK AA; на вопрос ZQO^Z01 — answer(вопрос): текст ZRO^Z02, 'AR' — как Easy-Med
// до 3.33.0, null — молчать. Форма ZRO — как server/lis/orders-wire.js Easy-Med.
import net from 'node:net';
import { MllpReceiver, frame } from '../../src/mllp.js';

/** Что спросил переадресатор. */
export function zqoOf(text) {
  const segs = String(text).split('\r').filter(Boolean).map((s) => s.split('|'));
  const msh = segs[0] || [];
  const z = segs.find((s) => s[0] === 'ZQO') || [];
  return { app: msh[2] || '', id: msh[9] || '', mode: z[2] || '', number: z[3] || '' };
}

/** Ответ Easy-Med: samples — [{number, last, first, middle, sex, dob, specimen, codes}]. */
export function zro(q, { samples = [], reason = 'unknown', more = false } = {}) {
  const out = [`MSH|^~\\&|EasyMed||${q.app}|LabPC|20261223101500||ZRO^Z02|R${q.id}|P|2.3.1`, `MSA|AA|${q.id}`];
  if (!samples.length) {
    out.push(`ZRS|1|NONE|0|${reason}`);
    return out.join('\r') + '\r';
  }
  out.push(`ZRS|1|FOUND|${samples.length}|${more ? 'MORE' : ''}`);
  let k = 0;
  samples.forEach((s, i) => {
    out.push(`ZPT|${i + 1}|${s.number}|${s.last || ''}^${s.first || ''}^${s.middle || ''}|${s.sex || 'U'}|${s.dob || ''}|${s.specimen || ''}`);
    for (const c of s.codes) out.push(`ZTS|${++k}|${i + 1}|${c}`);
  });
  return out.join('\r') + '\r';
}

export function fakeOrdersEasymed({ answer = (q) => zro(q) } = {}) {
  const got = [];
  const questions = [];
  const socks = new Set();
  const server = net.createServer((sock) => {
    socks.add(sock);
    sock.on('close', () => socks.delete(sock));
    sock.on('error', () => {});
    const r = new MllpReceiver();
    sock.on('data', async (d) => {
      for (const ev of r.feed(d)) {
        if (!ev.body) continue;
        const t = ev.body.toString('utf8');
        got.push(t);
        const msh = (t.split('\r')[0] || '').split('|');
        if (msh[8] !== 'ZQO^Z01') {
          sock.write(frame(`MSH|^~\\&|EASYMED|CLINIC|||20261223101500||ACK^R01|${msh[9]}|P|2.3.1\rMSA|AA|${msh[9]}`));
          continue;
        }
        const q = zqoOf(t);
        questions.push(q);
        const a = await answer(q);
        if (a === null || sock.destroyed) continue;
        sock.write(frame(a === 'AR' ? `MSH|^~\\&|EASYMED|CLINIC|||20261223101500||ACK^R01|${q.id}|P|2.3.1\rMSA|AR|${q.id}` : a));
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    got,
    questions,
    close: () => new Promise((res) => { for (const s of socks) s.destroy(); server.close(() => res()); }),
  })));
}
```

- [ ] **Шаг 2. Тест (падает).** `tests/orders-ask.test.js`:

```js
// LIS_TWO_WAY_V1 — вопрос Easy-Med о пробирке: ZQO^Z01 → ZRO^Z02; срок; пауза
// на час после «не знаю такого вопроса» (Easy-Med до 3.33.0). Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeAsker, parseZro, OLD_PAUSE_MS } from '../src/orders/ask.js';
import { zro, zqoOf } from './helpers/fake-orders.js';

const NOW = new Date(2026, 11, 23, 10, 15, 0);
const ANNA = { number: 'LAB-000123', last: 'Тестова', first: 'Анна', middle: 'Сергеевна', sex: 'F', dob: '19900115', specimen: 'Сыворотка', codes: ['GLU', 'UREA'] };
const OLD = (m) => `MSH|^~\\&|EASYMED|CLINIC|||20261223101500||ACK^R01|${zqoOf(m).id}|P|2.3.1\rMSA|AR|${zqoOf(m).id}`;
function fakeSend(reply) {
  const sent = [];
  return { sent, send: async (o) => { sent.push(o); return typeof reply === 'function' ? reply(o.message) : reply; } };
}

test('вопрос: модель, вид, номер; ответ разобран: ФИО полями, пол, дата, материал, коды', async () => {
  const f = fakeSend((m) => zro(zqoOf(m), { samples: [ANNA] }));
  const a = makeAsker({ host: '10.0.0.2', port: 2575, send: f.send, now: () => NOW });
  const r = await a.ask({ model: 'BS-200', mode: 'ONE', number: 'LAB-000123' });
  assert.match(f.sent[0].message, /^MSH\|\^~\\&\|BS-200\|LabPC\|EasyMed\|\|20261223101500\|\|ZQO\^Z01\|Q\d+\|P\|2\.3\.1\rZQO\|1\|ONE\|LAB-000123\r$/);
  assert.deepEqual([f.sent[0].host, f.sent[0].port], ['10.0.0.2', 2575]);
  assert.deepEqual(r, { ok: true, more: false, reason: '', samples: [{ number: 'LAB-000123', name: { last: 'Тестова', first: 'Анна', middle: 'Сергеевна' }, sex: 'F', dob: '19900115', specimen: 'Сыворотка', codes: ['GLU', 'UREA'] }] });
});

test('заказов нет — с причиной Easy-Med; разделитель в номере экранирован', async () => {
  const f = fakeSend((m) => zro(zqoOf(m), { reason: 'unpaid' }));
  const a = makeAsker({ send: f.send, now: () => NOW });
  assert.deepEqual(await a.ask({ model: 'XN-350', mode: 'ONE', number: 'A|B' }), { ok: true, samples: [], more: false, reason: 'unpaid' });
  assert.match(f.sent[0].message, /\rZQO\|1\|ONE\|A\\F\\B\r$/);
});

test('Easy-Med до 3.33.0 (AR): час не спрашиваем, потом снова', async () => {
  let t = NOW.getTime();
  const f = fakeSend(OLD);
  const a = makeAsker({ send: f.send, now: () => new Date(t) });
  assert.deepEqual(await a.ask({ model: 'BS-200', number: '1' }), { ok: false, reason: 'easymed_old' });
  assert.deepEqual(await a.ask({ model: 'BS-200', number: '2' }), { ok: false, reason: 'easymed_old', paused: true });
  assert.equal(f.sent.length, 1);
  t += OLD_PAUSE_MS + 1000;
  await a.ask({ model: 'BS-200', number: '3' });
  assert.equal(f.sent.length, 2);
});

test('прочий ответ без ZRO — ошибка без паузы; молчание — срок; нет связи — недоступен', async () => {
  const ack = fakeSend('MSH|^~\\&|EASYMED|CLINIC|||1||ACK^R01|Q1|P|2.3.1\rMSA|AE|Q1');
  const a = makeAsker({ send: ack.send, now: () => NOW });
  assert.deepEqual(await a.ask({ number: '1' }), { ok: false, reason: 'easymed_error' });
  await a.ask({ number: '2' });
  assert.equal(ack.sent.length, 2, 'без паузы');
  const silent = makeAsker({ waitMs: 50, send: () => new Promise(() => {}), now: () => NOW });
  assert.deepEqual(await silent.ask({ number: '1' }), { ok: false, reason: 'easymed_timeout' });
  const down = makeAsker({ send: async () => { throw new Error('никто не слушает 10.0.0.2:2575'); }, now: () => NOW });
  assert.deepEqual(await down.ask({ number: '1' }), { ok: false, reason: 'easymed_down' });
});

test('parseZro: MORE; код без пробы и проба без кодов — отброшены; экранирование снято', () => {
  const z = parseZro('MSH|^~\\&|EasyMed||X|LabPC|1||ZRO^Z02|RQ|P|2.3.1\rMSA|AA|Q\rZRS|1|FOUND|2|MORE\rZPT|1|90000100|А\\S\\Б^^|M|19800101|\rZTS|1|1|GLU\rZTS|2|9|UREA\rZPT|2|90000101|Б^^|U||\r');
  assert.equal(z.more, true);
  assert.deepEqual(z.samples.map((s) => [s.number, s.name.last, s.codes]), [['90000100', 'А^Б', ['GLU']]]);
});
```

- [ ] **Шаг 3.** `node --test tests/orders-ask.test.js` — FAIL (нет модуля).

- [ ] **Шаг 4. Код.** `src/orders/ask.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — ВОПРОС EASY-MED О ПРОБИРКЕ
// (спецификация Easy-Med docs/specs/2026-12-23-lis-two-way-design.md, 2.1–2.2).
//
// На каждый вопрос прибора — одно короткое соединение MLLP к порту анализаторов
// Easy-Med: ZQO^Z01 туда, ZRO^Z02 обратно. Ждём не дольше waitMs (4 с): BS-200 и
// A1000 ждут ЛИС около 9–10 с, ответить им надо успеть самим.
// Easy-Med до 3.33.0 не знает ZQO: отвечает AR и кладёт вопрос в лоток. Тогда
// час не спрашиваем — прибору «заказов нет», как до двусторонней связи.
import { sendMllp } from '../send.js';
import { stamp } from '../replies.js';

export const ASK_WAIT_MS = 4000;
export const OLD_PAUSE_MS = 3600 * 1000;

const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, '');
const esc = (s) => clean(s).replace(/\\/g, '\\E\\').replace(/\|/g, '\\F\\').replace(/\^/g, '\\S\\').replace(/&/g, '\\T\\').replace(/~/g, '\\R\\');
const UNESC = { F: '|', S: '^', T: '&', R: '~', E: '\\' };
const unesc = (v) => String(v ?? '').replace(/\\([FSTRE])\\/g, (_, c) => UNESC[c]);

/**
 * Ответ Easy-Med → пробы.
 * @returns {{ok:true, samples:Array<{number:string, name:{last:string, first:string, middle:string},
 *            sex:'M'|'F'|'U', dob:string, specimen:string, codes:string[]}>, more:boolean, reason:string}
 *          | {ok:false, reason:'easymed_old'|'easymed_error'}}
 */
export function parseZro(text) {
  const segs = String(text ?? '').split(/\r\n|\r|\n/).filter(Boolean).map((s) => s.split('|'));
  const msh = segs[0] && segs[0][0] === 'MSH' ? segs[0] : [];
  const msa = segs.find((s) => s[0] === 'MSA') || [];
  const code = String(msa[1] || '').trim();
  if (String(msh[8] || '').trim() !== 'ZRO^Z02' || code !== 'AA') return { ok: false, reason: code === 'AR' ? 'easymed_old' : 'easymed_error' };
  const zrs = segs.find((s) => s[0] === 'ZRS') || [];
  const tail = String(zrs[4] || '').trim();
  const all = [];
  for (const s of segs) {
    if (s[0] === 'ZPT') {
      const [last = '', first = '', middle = ''] = String(s[3] || '').split('^').map(unesc);
      const sex = String(s[4] || '').trim();
      const dob = String(s[5] || '').trim();
      all.push({ number: unesc(s[2]).trim(), name: { last, first, middle }, sex: sex === 'M' || sex === 'F' ? sex : 'U',
        dob: /^\d{8}$/.test(dob) ? dob : '', specimen: unesc(s[6]).trim(), codes: [] });
    } else if (s[0] === 'ZTS') {
      const owner = all[Number(s[2]) - 1];
      const c = unesc(s[3]).trim();
      if (owner && c) owner.codes.push(c);
    }
  }
  const samples = all.filter((x) => x.number && x.codes.length);
  if (String(zrs[2] || '').trim() !== 'FOUND' || !samples.length) return { ok: true, samples: [], more: false, reason: tail || 'unknown' };
  return { ok: true, samples, more: tail === 'MORE', reason: '' };
}

/**
 * @param {{host?:string, port?:number, waitMs?:number, send?:Function, now?:()=>Date}} o
 * @returns {{ask:(q:{model?:string, mode?:'ONE'|'DAY'|'NEW', number?:string}) => Promise<object>}}
 *   ask → parseZro(...) | {ok:false, reason:'easymed_timeout'|'easymed_down'} | {ok:false, reason:'easymed_old', paused:true}
 */
export function makeAsker({ host = '127.0.0.1', port = 2575, waitMs = ASK_WAIT_MS, send = sendMllp, now = () => new Date() } = {}) {
  let seq = 0;
  let pausedUntil = 0;
  return {
    async ask({ model = '', mode = 'ONE', number = '' } = {}) {
      if (now().getTime() < pausedUntil) return { ok: false, reason: 'easymed_old', paused: true };
      const id = `Q${now().getTime() % 1e9}${++seq}`;
      const message = `MSH|^~\\&|${esc(model)}|LabPC|EasyMed||${stamp(now())}||ZQO^Z01|${id}|P|2.3.1\rZQO|1|${mode}|${esc(number)}\r`;
      let timer = null;
      const reply = Promise.resolve().then(() => send({ host, port, message, timeoutMs: waitMs }));
      reply.catch(() => {});   // отказ после срока — не ошибка процесса
      try {
        const text = await Promise.race([reply, new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); })]);
        if (text === null) return { ok: false, reason: 'easymed_timeout' };
        const z = parseZro(text);
        if (!z.ok && z.reason === 'easymed_old') pausedUntil = now().getTime() + OLD_PAUSE_MS;
        return z;
      } catch (e) {
        return { ok: false, reason: /не ответил/.test(e.message) ? 'easymed_timeout' : 'easymed_down' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
```

- [ ] **Шаг 5.** `node --test tests/orders-ask.test.js` — PASS (5).

- [ ] **Шаг 6. Коммит** (`src/orders/ask.js`, `tests/orders-ask.test.js`, `tests/helpers/fake-orders.js`): `LIS_TWO_WAY_V1: вопрос Easy-Med о пробирке (ZQO^Z01 → ZRO^Z02), срок 4 с, пауза на час у старого Easy-Med`.

---

### Задача B3: BS-200 и CL-900i — `src/orders/mindray-chem.js`

Форма — руководство «Mindray BS-120 … BS-350E Host Interface Manual v5.0» (`analyzer-research\docs\_text`, разделы QCK^Q02 / DSR^Q03 / ACK^Q03 и примеры, строки 1795–2141): на вопрос `QRY^Q02` — `QCK^Q02` (`QAK|SR|OK|` или `NF|`); при «нашлось» — по `DSR^Q03` на пробу, прибор подтверждает каждый `ACK^Q03`. В `DSP` 1–28 — данные пробы (3 — имя, 4 — дата рождения `YYYYMMDDHHmmSS`, 5 — пол M/F/O, 21 — штрихкод, 23 — время, 24 — срочно N, 26 — serum/plasma/urine), с 29 — тесты `код^^^`. Групповой вопрос (QRD-8 пуст): начало QRF-2 в 00:00:00 — все пробы дня, иначе — новые с прошлого вопроса; у каждого DSR, кроме последнего, `DSC|<номер>|`, у последнего — `DSC||`.

**Файлы:** создать `src/orders/mindray-chem.js`, `tests/orders-chem.test.js`.

- [ ] **Шаг 1. Тест (падает).** `tests/orders-chem.test.js`:

```js
// LIS_TWO_WAY_V1 — ответ BS-200 / CL-900i на вопрос о пробе (QCK^Q02 + DSR^Q03). Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { questionOf, answerOf, sampleType } from '../src/orders/mindray-chem.js';
import { replyFor } from '../src/replies.js';
import * as fx from './helpers/fixtures.js';

const NOW = new Date(2026, 11, 23, 10, 15, 0);
const TS = '20261223101500';
const ANNA = { number: 'LAB-000123', name: { last: 'Тестова', first: 'Анна', middle: 'Сергеевна' }, sex: 'F', dob: '19900115', specimen: 'Сыворотка', codes: ['GLU', 'UREA'] };
const BORIS = { number: '90000101', name: { last: 'Пробный', first: 'Борис', middle: '' }, sex: 'M', dob: '', specimen: 'Моча', codes: ['MALB'] };
const found = (...samples) => ({ ok: true, samples, more: false, reason: '' });

test('вопрос: одна проба по штрихкоду; группа — весь день или новые', () => {
  assert.deepEqual(questionOf(fx.bs200Query({ barcode: 'LAB-000123' })), { mode: 'ONE', number: 'LAB-000123' });
  assert.deepEqual(questionOf(fx.bs200Query({ barcode: '' })), { mode: 'DAY', number: '' });
  assert.deepEqual(questionOf(fx.bs200Query({ barcode: '' }).replace('|20261017000000|', '|20261017093000|')), { mode: 'NEW', number: '' });
  assert.equal(questionOf('MSH|^~\\&|||||1||QRY^Q02|1|P|2.3.1'), null);
});

test('нашлось: QCK OK, затем DSR^Q03 по руководству — ФИО, дата, пол, штрихкод, материал, тесты', () => {
  const out = answerOf(fx.bs200Query({ id: '18', barcode: 'LAB-000123' }), found(ANNA), { now: NOW });
  assert.deepEqual(out.map((m) => m.waitAck), [false, true]);
  assert.equal(out[0].text, `MSH|^~\\&|||Mindray|BS-200|${TS}||QCK^Q02|18|P|2.3.1||||||ASCII|||\rMSA|AA|18|Message accepted|||0|\rERR|0|\rQAK|SR|OK|\r`);
  const d = out[1].text.split('\r');
  assert.equal(d[0], `MSH|^~\\&|||Mindray|BS-200|${TS}||DSR^Q03|18|P|2.3.1||||||ASCII|||`);
  assert.deepEqual(d.slice(1, 6), ['MSA|AA|18|Message accepted|||0|', 'ERR|0|', 'QAK|SR|OK|',
    'QRD|20261017120000|R|D|1|||RD|LAB-000123|OTH|||T|', 'QRF|BS-200|20261017000000|20261017235959|||RCT|COR|ALL||']);
  assert.equal(d[6], 'DSP|1|||||');
  assert.equal(d[8], 'DSP|3||Тестова Анна Сергеевна|||');
  assert.equal(d[9], 'DSP|4||19900115000000|||');
  assert.equal(d[10], 'DSP|5||F|||');
  assert.equal(d[26], 'DSP|21||LAB-000123|||');
  assert.equal(d[28], `DSP|23||${TS}|||`);
  assert.equal(d[29], 'DSP|24||N|||');
  assert.equal(d[31], 'DSP|26||serum|||');
  assert.deepEqual(d.slice(34), ['DSP|29||GLU^^^|||', 'DSP|30||UREA^^^|||', 'DSC||', '']);
});

test('группа: по DSR на пробу, номер сообщения по порядку, DSC|n| у всех, кроме последнего', () => {
  const out = answerOf(fx.bs200Query({ id: '20', barcode: '' }), found(ANNA, BORIS), { now: NOW });
  assert.equal(out.length, 3);
  assert.match(out[1].text, /\|DSR\^Q03\|1\|/);
  assert.match(out[1].text, /\rDSC\|1\|\r$/);
  assert.match(out[2].text, /\|DSR\^Q03\|2\|/);
  assert.match(out[2].text, /\rDSP\|5\|\|M\|\|\|\r/);
  assert.match(out[2].text, /\rDSP\|26\|\|urine\|\|\|\r/);
  assert.match(out[2].text, /\rDSC\|\|\r$/);
});

test('заказов нет и Easy-Med не ответил — тот же QCK NF, что и раньше', () => {
  const q = fx.bs200Query({ id: '18' });
  const old = replyFor('mindray-chem', q, NOW);
  assert.deepEqual(answerOf(q, { ok: true, samples: [], reason: 'unpaid' }, { now: NOW }), [{ text: old, waitAck: false }]);
  assert.deepEqual(answerOf(q, { ok: false, reason: 'easymed_down' }, { now: NOW }), [{ text: old, waitAck: false }]);
});

test('материал: моча, плазма; прочее — сыворотка; разделитель в коде не ломает DSP', () => {
  assert.deepEqual(['Моча', 'Плазма', 'Кровь', ''].map(sampleType), ['urine', 'plasma', 'serum', 'serum']);
  const out = answerOf(fx.bs200Query({ barcode: 'LAB-000123' }), found({ ...ANNA, codes: ['A^B'] }), { now: NOW });
  assert.match(out[1].text, /\rDSP\|29\|\|A B\^\^\^\|\|\|\r/);
});
```

- [ ] **Шаг 2.** `node --test tests/orders-chem.test.js` — FAIL.

- [ ] **Шаг 3. Код.** `src/orders/mindray-chem.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — BS-200 И CL-900i СПРАШИВАЮТ ПРОБУ.
//
// Форма — Mindray BS-120 … BS-350E Host Interface Manual v5.0 (QCK^Q02, DSR^Q03,
// ACK^Q03 и примеры; analyzer-research\docs\_text):
//   прибор: QRY^Q02 (QRD-8 — штрихкод; пусто — групповой вопрос: QRF-2 в
//           00:00:00 — все пробы дня, иначе — новые с прошлого вопроса)
//   мы:     QCK^Q02 — QAK|SR|OK| (есть) или QAK|SR|NF| (нет — как до 3.33.0)
//   мы:     по DSR^Q03 на пробу; прибор отвечает ACK^Q03 на каждую (станция
//           ждёт его перед следующей); DSC|n| — будут ещё, DSC|| — последняя.
// Имя — кириллицей (прибор пишет windows-1251; кодирует станция).
import { parse, field, segments } from '../hl7.js';
import { stamp } from '../replies.js';
import { personName, stripDelims } from './names.js';

const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, '');

/** @returns {{mode:'ONE'|'DAY'|'NEW', number:string} | null} */
export function questionOf(text) {
  const m = parse(text);
  const qrd = segments(m, 'QRD')[0];
  if (!qrd) return null;
  const number = clean(field(qrd, 8)).trim();
  if (number) return { mode: 'ONE', number };
  const from = clean(field(segments(m, 'QRF')[0], 2)).trim();
  return { mode: /000000$/.test(from) ? 'DAY' : 'NEW', number: '' };
}

/** Материал Easy-Med → тип пробы BS-200 (serum, plasma, urine). */
export function sampleType(specimen) {
  const s = String(specimen || '').toLowerCase();
  if (/моч|urine|siydik/.test(s)) return 'urine';
  if (/плазм|plasma/.test(s)) return 'plasma';
  return 'serum';
}

/**
 * @param {string} text  вопрос прибора, как пришёл
 * @param {object} res   makeAsker().ask(...)
 * @returns {Array<{text:string, waitAck:boolean}>}  по порядку; waitAck — дождаться ACK прибора перед следующим
 */
export function answerOf(text, res, { now = new Date() } = {}) {
  const m = parse(text);
  const msh = m.segs[0];
  const id = clean(field(msh, 10));
  const app = clean(field(msh, 3));
  const fac = clean(field(msh, 4));
  const ts = stamp(now);
  const head = (type, n) => `MSH|^~\\&|||${app}|${fac}|${ts}||${type}|${n}|P|2.3.1||||||ASCII|||`;
  const msa = `MSA|AA|${id}|Message accepted|||0|`;
  const samples = res && res.ok ? res.samples : [];
  const qck = [head('QCK^Q02', id), msa, 'ERR|0|', `QAK|SR|${samples.length ? 'OK' : 'NF'}|`].join('\r') + '\r';
  const out = [{ text: qck, waitAck: false }];
  if (!samples.length) return out;
  const echo = m.segs.filter((s) => s[0] === 'QRD' || s[0] === 'QRF').map((s) => clean(s.join(m.sep)));
  const q = questionOf(text);
  const group = !q || q.mode !== 'ONE';
  samples.forEach((s, i) => {
    const n = personName(s.name, { script: 'cyrillic' });
    const dsp = Array.from({ length: 28 }, () => '');
    dsp[2] = [n.last, n.first, n.middle].filter(Boolean).join(' ');
    dsp[3] = s.dob ? s.dob + '000000' : '';
    dsp[4] = s.sex === 'M' || s.sex === 'F' ? s.sex : 'O';
    dsp[20] = stripDelims(s.number);
    dsp[22] = ts;
    dsp[23] = 'N';
    dsp[25] = sampleType(s.specimen);
    const last = i === samples.length - 1;
    const lines = [
      head('DSR^Q03', group ? String(i + 1) : id), msa, 'ERR|0|', 'QAK|SR|OK|', ...echo,
      ...dsp.map((v, k) => `DSP|${k + 1}||${v}|||`),
      ...s.codes.map((c, k) => `DSP|${29 + k}||${stripDelims(c)}^^^|||`),
      `DSC|${group && !last ? i + 1 : ''}|`,
    ];
    out.push({ text: lines.join('\r') + '\r', waitAck: true });
  });
  return out;
}
```

- [ ] **Шаг 4.** `node --test tests/orders-chem.test.js` — PASS (5).

- [ ] **Шаг 5. Коммит**: `LIS_TWO_WAY_V1: BS-200 / CL-900i — ответ на вопрос о пробе по руководству (QCK + DSR^Q03, группа дня)`.

---

### Задача B4: гематология Mindray — `src/orders/mindray-heme.js`

Форма — приложение C руководства BC-5300 (`ORM^O01` с `ORC|RF||<номер>||IP`; ответ `ORR^O02`, `ORC|AF|<номер>`, OBR-2 = номер, OBR-24 `HM`, OBX 08001–08003 — режимы забора, крови и измерения: `CBC` или `CBC+DIFF`). Нет заказа — прежний `ORR^O02 MSA|AR` (replies.js). BC-20 умеет только `CBC`.

**Файлы:** создать `src/orders/mindray-heme.js`, `tests/orders-heme.test.js`.

- [ ] **Шаг 1. Тест (падает).** `tests/orders-heme.test.js`:

```js
// LIS_TWO_WAY_V1 — BC-20 / BC-5300 / BC-780 спрашивают пробу (ORM^O01 → ORR^O02). Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { questionOf, answerOf, isDiffCode } from '../src/orders/mindray-heme.js';
import { replyFor } from '../src/replies.js';

const NOW = new Date(2026, 11, 23, 10, 15, 0);
const TS = '20261223101500';
const ORM = 'MSH|^~\\&|BC-5300|Mindray|||20261223101500||ORM^O01|7|P|2.3.1||||||UNICODE\rORC|RF||00000100||IP';
const SAMPLE = { number: '00000100', name: { last: 'Шартлиева', first: 'Ўғилой', middle: '' }, sex: 'F', dob: '19900115', specimen: 'Кровь', codes: ['6690-2', '770-8'] };
const FIVE = { orders: { family: 'mindray-heme', names: 'latin', modes: ['CBC', 'CBC+DIFF'] } };
const BC20 = { orders: { family: 'mindray-heme', names: 'latin', modes: ['CBC'] } };

test('вопрос: номер из ORC-3; без номера — пустой', () => {
  assert.deepEqual(questionOf(ORM), { mode: 'ONE', number: '00000100' });
  assert.deepEqual(questionOf('MSH|^~\\&|||||1||ORM^O01|5|P|2.3.1\rORC|RF'), { mode: 'ONE', number: '' });
  assert.equal(questionOf('MSH|^~\\&|||||1||ORM^O01|5|P|2.3.1'), null);
});

test('нашлось: ORR^O02 AA, имя латиницей, режим CBC+DIFF при тестах формулы', () => {
  const out = answerOf(ORM, { ok: true, samples: [SAMPLE], more: false }, { now: NOW, analyzer: FIVE });
  assert.deepEqual(out, [{ waitAck: false, text: [
    `MSH|^~\\&|LIS||||${TS}||ORR^O02|7|P|2.3.1||||||UNICODE`,
    'MSA|AA|7',
    "PID|1||||^Shartlieva O'g'iloy||19900115000000|Female",
    'PV1|1',
    'ORC|AF|00000100|||',
    `OBR|1|00000100${'|'.repeat(22)}HM`,
    'OBX|1|IS|08001^Take Mode^99MRC||O||||||F',
    'OBX|2|IS|08002^Blood Mode^99MRC||W||||||F',
    'OBX|3|IS|08003^Test Mode^99MRC||CBC+DIFF||||||F',
    '',
  ].join('\r') }]);
});

test('BC-20 — только CBC; без тестов формулы — CBC', () => {
  assert.match(answerOf(ORM, { ok: true, samples: [SAMPLE] }, { now: NOW, analyzer: BC20 })[0].text, /08003\^Test Mode\^99MRC\|\|CBC\|/);
  assert.match(answerOf(ORM, { ok: true, samples: [{ ...SAMPLE, codes: ['6690-2'] }] }, { now: NOW, analyzer: FIVE })[0].text, /08003\^Test Mode\^99MRC\|\|CBC\|/);
});

test('заказов нет и Easy-Med не ответил — прежний ORR^O02 AR', () => {
  const old = replyFor('mindray-heme', ORM, NOW);
  assert.deepEqual(answerOf(ORM, { ok: true, samples: [], reason: 'unknown' }, { now: NOW, analyzer: FIVE }), [{ text: old, waitAck: false }]);
  assert.deepEqual(answerOf(ORM, { ok: false, reason: 'easymed_timeout' }, { now: NOW, analyzer: FIVE }), [{ text: old, waitAck: false }]);
});

test('коды формулы: имена NEU/LYM/MON/EOS/BAS (с % и #), GRAN, MID и коды LOINC', () => {
  for (const c of ['NEU%', 'LYM#', 'mon%', 'EOS', 'BAS#', 'GRAN%', 'MID#', '770-8', '736-9', '5905-5', '713-8', '706-2', '751-8', '731-0', '742-7', '711-2', '704-7']) assert.ok(isDiffCode(c), c);
  for (const c of ['WBC', 'HGB', '6690-2', 'PLT']) assert.ok(!isDiffCode(c), c);
});
```

- [ ] **Шаг 2.** `node --test tests/orders-heme.test.js` — FAIL.

- [ ] **Шаг 3. Код.** `src/orders/mindray-heme.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — BC-20, BC-5300, BC-780 СПРАШИВАЮТ ПРОБУ.
//
// Форма — приложение C руководства BC-5300 (analyzer-research\docs\_text) и
// открытый драйвер BC-6200: вопрос ORM^O01 (ORC|RF||<номер>||IP), ответ ORR^O02:
// ORC|AF|<номер>, OBR-2 = тот же номер, OBR-24 «HM»; OBX 08001–08003 — режим
// забора (O — открытая пробирка), крови (W — цельная) и измерения (CBC или
// CBC+DIFF; BC-20 умеет только CBC — analyzers.js orders.modes). Отвечать надо
// за 10 с. Нет заказа — прежний ORR^O02 MSA|AR (replies.js). Имя — латиницей.
import { parse, field, comp, segments } from '../hl7.js';
import { stamp, replyFor } from '../replies.js';
import { personName, stripDelims } from './names.js';

const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, '');
const DIFF_NAMES = new Set(['NEU', 'LYM', 'MON', 'EOS', 'BAS', 'GRAN', 'MID']);
const DIFF_LOINC = new Set(['770-8', '736-9', '5905-5', '713-8', '706-2', '751-8', '731-0', '742-7', '711-2', '704-7']);

/** Тест лейкоцитарной формулы — нужен режим CBC+DIFF. */
export function isDiffCode(code) {
  const c = String(code || '').trim().toUpperCase();
  return DIFF_LOINC.has(c) || DIFF_NAMES.has(c.replace(/[%#]$/, ''));
}

/** @returns {{mode:'ONE', number:string} | null} */
export function questionOf(text) {
  const orc = segments(parse(text), 'ORC')[0];
  if (!orc) return null;
  return { mode: 'ONE', number: clean(comp(field(orc, 3), 1)).trim() };
}

/** @returns {Array<{text:string, waitAck:boolean}>} */
export function answerOf(text, res, { now = new Date(), analyzer = {} } = {}) {
  const s = res && res.ok && res.samples[0];
  if (!s) return [{ text: replyFor('mindray-heme', text, now), waitAck: false }];
  const id = clean(field(parse(text).segs[0], 10));
  const n = personName(s.name, { script: 'latin' });
  const modes = (analyzer.orders && analyzer.orders.modes) || ['CBC'];
  const mode = modes.includes('CBC+DIFF') && s.codes.some(isDiffCode) ? 'CBC+DIFF' : 'CBC';
  const sex = { M: 'Male', F: 'Female' }[s.sex] || '';
  const num = stripDelims(s.number);
  const lines = [
    `MSH|^~\\&|LIS||||${stamp(now)}||ORR^O02|${id}|P|2.3.1||||||UNICODE`,
    `MSA|AA|${id}`,
    `PID|1||||^${[n.last, n.first, n.middle].filter(Boolean).join(' ')}||${s.dob ? s.dob + '000000' : ''}|${sex}`,
    'PV1|1',
    `ORC|AF|${num}|||`,
    `OBR|1|${num}${'|'.repeat(22)}HM`,
    'OBX|1|IS|08001^Take Mode^99MRC||O||||||F',
    'OBX|2|IS|08002^Blood Mode^99MRC||W||||||F',
    `OBX|3|IS|08003^Test Mode^99MRC||${mode}||||||F`,
  ];
  return [{ text: lines.join('\r') + '\r', waitAck: false }];
}
```

- [ ] **Шаг 4.** `node --test tests/orders-heme.test.js` — PASS (5).

- [ ] **Шаг 5. Коммит**: `LIS_TWO_WAY_V1: BC-20 / BC-5300 / BC-780 — ответ ORR^O02 с пациентом и режимом CBC / CBC+DIFF`.

---

### Задача B5: AutoLumo A1000 — `src/orders/autobio.js`

Форма — та, что 2026-10-05 разобрал собственный декодер A1000 (`analyzer-research\notes\clinic-programs-tools\a1000-verify-probe.ps1`, случай P: «Command 10»): `DSR^Q01` с тем же MSH-10, `MSA|AA`, `ERR|^^^0` (не `ERR|0`), `QAK|SR|OK`, эхо QRD (QRD-8 должен совпасть со штрихкодом) и QRF, `DSP|1||<штрихкод>`, `DSP|2||1`, `DSP|3||0`, `DSP|4||1`, `DSP|5||<число тестов>`, дальше пары `код`, `разведение 1`. Форма LiveMachine (A2000 Plus) декодер A1000 роняет — её не берём. **Имени в этой форме нет** — A1000 получает только тесты. Без DSP декодер падает, поэтому **«заказов нет» — молчание**, как сейчас: прибор ждёт свои 9 с, проба с местными заказами идёт дальше.

**Файлы:** создать `src/orders/autobio.js`, `tests/orders-autobio.test.js`.

- [ ] **Шаг 1. Тест (падает).** `tests/orders-autobio.test.js`:

```js
// LIS_TWO_WAY_V1 — AutoLumo A1000 спрашивает пробу (QRY^Q01 → DSR^Q01, форма, которую разбирает его декодер).
import test from 'node:test';
import assert from 'node:assert/strict';
import { questionOf, answerOf } from '../src/orders/autobio.js';

const NOW = new Date(2026, 11, 23, 10, 15, 0);
const Q = 'MSH|^~\\&|||||20261223101500||QRY^Q01|9|P|2.3.1\rQRD|20261223101500|R|I|101500123|||RD|LAB-000123|OTH||T\rQRF|SYSID|20261223000000|20261223101500|||RCT|COR|ALL';

test('вопрос — по штрихкоду QRD-8; без штрихкода (стойка и место) — не спрашиваем', () => {
  assert.deepEqual(questionOf(Q), { mode: 'ONE', number: 'LAB-000123' });
  assert.equal(questionOf(Q.replace('|LAB-000123|', '||')), null);
});

test('нашлось: DSR^Q01, ERR|^^^0, эхо QRD/QRF, DSP 1–5 и пары «код, разведение»', () => {
  const out = answerOf(Q, { ok: true, samples: [{ number: 'LAB-000123', name: { last: 'Тестова' }, sex: 'F', dob: '', specimen: '', codes: ['107', '112'] }] }, { now: NOW });
  assert.deepEqual(out, [{ waitAck: false, text: [
    'MSH|^~\\&|EASYMED|CLINIC|||20261223101500||DSR^Q01|9|P|2.3.1',
    'MSA|AA|9', 'ERR|^^^0', 'QAK|SR|OK',
    'QRD|20261223101500|R|I|101500123|||RD|LAB-000123|OTH||T',
    'QRF|SYSID|20261223000000|20261223101500|||RCT|COR|ALL',
    'DSP|1||LAB-000123', 'DSP|2||1', 'DSP|3||0', 'DSP|4||1', 'DSP|5||2',
    'DSP|6||107', 'DSP|7||1', 'DSP|8||112', 'DSP|9||1',
  ].join('\r') }]);
  assert.doesNotMatch(out[0].text, /Тестова/, 'имени в этой форме нет');
});

test('заказов нет или Easy-Med не ответил — молчим (прибор ждёт свои 9 с, как раньше)', () => {
  assert.deepEqual(answerOf(Q, { ok: true, samples: [], reason: 'unknown' }, { now: NOW }), []);
  assert.deepEqual(answerOf(Q, { ok: false, reason: 'easymed_down' }, { now: NOW }), []);
});
```

- [ ] **Шаг 2.** `node --test tests/orders-autobio.test.js` — FAIL.

- [ ] **Шаг 3. Код.** `src/orders/autobio.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — AUTOLUMO A1000 СПРАШИВАЕТ ПРОБУ.
//
// Вопрос — QRY^Q01, штрихкод в QRD-8 (по стойке и месту QRD-8 пуст — не
// спрашиваем). Ответ — форма, которую 2026-10-05 разобрал собственный декодер
// A1000 (analyzer-research\notes\clinic-programs-tools\a1000-verify-probe.ps1,
// случай P): DSR^Q01 с тем же MSH-10, ERR|^^^0 (не ERR|0), QAK|SR|OK, эхо QRD
// (QRD-8 = штрихкод, иначе ответ выброшен) и QRF, DSP-1 штрихкод, DSP-2…4 —
// 1, 0, 1 как в проверке, DSP-5 — число тестов, дальше пары «код, разведение».
// Имени пациента в этой форме нет. Без DSP декодер падает — поэтому на «заказов
// нет» молчим, как до 3.33.0: прибор ждёт свои 9 с.
import { parse, field, segments } from '../hl7.js';
import { stamp } from '../replies.js';
import { stripDelims } from './names.js';

const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, '');

/** @returns {{mode:'ONE', number:string} | null} */
export function questionOf(text) {
  const qrd = segments(parse(text), 'QRD')[0];
  const number = qrd ? clean(field(qrd, 8)).trim() : '';
  return number ? { mode: 'ONE', number } : null;
}

/** @returns {Array<{text:string, waitAck:boolean}>}  пусто — не отвечать */
export function answerOf(text, res, { now = new Date() } = {}) {
  const s = res && res.ok && res.samples[0];
  if (!s) return [];
  const m = parse(text);
  const msh = m.segs[0];
  const id = clean(field(msh, 10));
  const app = clean(field(msh, 3));
  const fac = clean(field(msh, 4));
  const echo = m.segs.filter((x) => x[0] === 'QRD' || x[0] === 'QRF').map((x) => clean(x.join(m.sep)));
  const lines = [
    `MSH|^~\\&|EASYMED|CLINIC|${app}|${fac}|${stamp(now)}||DSR^Q01|${id}|P|2.3.1`,
    `MSA|AA|${id}`, 'ERR|^^^0', 'QAK|SR|OK', ...echo,
    `DSP|1||${clean(field(segments(m, 'QRD')[0], 8)).trim()}`, 'DSP|2||1', 'DSP|3||0', 'DSP|4||1', `DSP|5||${s.codes.length}`,
  ];
  let k = 6;
  for (const c of s.codes) { lines.push(`DSP|${k++}||${stripDelims(c)}`, `DSP|${k++}||1`); }
  return [{ text: lines.join('\r'), waitAck: false }];
}
```

(Ответ без CR в конце — как подтверждение результатов `replyFor('autobio', …)`, которое A1000 принимает в клинике.)

- [ ] **Шаг 4.** `node --test tests/orders-autobio.test.js` — PASS (3).

- [ ] **Шаг 5. Коммит**: `LIS_TWO_WAY_V1: AutoLumo A1000 — тесты пробы в форме, которую разбирает его декодер; «заказов нет» — молчание, как раньше`.

---

### Задача B6: передача ASTM от хоста — `src/astm/send.js`

**Файлы:** создать `src/astm/send.js`, `tests/astm-send.test.js`.

- [ ] **Шаг 1. Тест (падает).** `tests/astm-send.test.js`:

```js
// LIS_TWO_WAY_V1 — переадресатор сам начинает сеанс E1381 (ответ XN на запрос заказа).
import test from 'node:test';
import assert from 'node:assert/strict';
import { AstmSender, framesOf } from '../src/astm/send.js';
import { ENQ, ACK, NAK, EOT, STX, ETB, ETX, astmFrame } from '../src/astm/link.js';

const B = (...b) => Buffer.from(b);
function rig(o = {}) {
  const wrote = [];
  const s = new AstmSender({ write: (b) => wrote.push(Buffer.from(b)), ...o });
  return { s, wrote };
}

test('ENQ → ACK → кадры по одному на ACK → EOT; кадры — как у прибора (astmFrame)', async () => {
  const { s, wrote } = rig();
  const done = s.send('H|\\^&\rL|1|N\r');
  assert.equal(s.busy, true);
  assert.deepEqual(wrote, [B(ENQ)]);
  assert.equal(s.feed(B(ACK)).length, 0);
  assert.deepEqual(wrote[1], astmFrame(1, 'H|\\^&\r'));
  s.feed(B(ACK));
  assert.deepEqual(wrote[2], astmFrame(2, 'L|1|N\r'));
  s.feed(B(ACK));
  assert.deepEqual(wrote[3], B(EOT));
  assert.deepEqual(await done, { ok: true });
  assert.equal(s.busy, false);
});

test('NAK — тот же кадр снова; шестой NAK — EOT и отказ', async () => {
  const { s, wrote } = rig();
  const done = s.send('L|1|N\r');
  s.feed(B(ACK));
  for (let i = 0; i < 6; i++) s.feed(B(NAK));
  assert.equal(wrote.filter((w) => w[0] === STX).length, 6);
  assert.deepEqual(wrote.at(-1), B(EOT));
  assert.deepEqual(await done, { ok: false, why: 'nak' });
});

test('встречный ENQ: уступаем — байты прибора идут приёмнику, наш сеанс не начат', async () => {
  const { s, wrote } = rig();
  const done = s.send('L|1|N\r');
  const rest = s.feed(B(ENQ, STX, 0x31));
  assert.deepEqual(rest, B(ENQ, STX, 0x31));
  assert.deepEqual(await done, { ok: false, why: 'contention' });
  assert.deepEqual(wrote, [B(ENQ)]);
});

test('прибор занят (NAK на ENQ) и молчание — отказ; молчание — с EOT', async () => {
  const a = rig();
  const d1 = a.s.send('L|1|N\r');
  a.s.feed(B(NAK));
  assert.deepEqual(await d1, { ok: false, why: 'busy' });
  const b = rig({ stepMs: 30 });
  assert.deepEqual(await b.s.send('L|1|N\r'), { ok: false, why: 'timeout' });
  assert.deepEqual(b.wrote.at(-1), B(EOT));
});

test('не занят — всё приёмнику; ACK и следующий ENQ в одном куске разделяются', async () => {
  const { s } = rig();
  assert.deepEqual(s.feed(B(ACK, ENQ)), B(ACK, ENQ));
  const done = s.send('L|1|N\r');
  s.feed(B(ACK));
  assert.deepEqual(s.feed(B(ACK, ENQ)), B(ENQ));
  assert.deepEqual(await done, { ok: true });
});

test('framesOf: длинная запись — куски по 240 знаков (ETB), последний — ETX; номера по кругу', () => {
  const f = framesOf('O|' + 'x'.repeat(500) + '\rL|1|N\r');
  assert.deepEqual(f.map((x) => x[x.length - 5]), [ETB, ETB, ETX, ETX]);
  assert.deepEqual(f.map((x) => String.fromCharCode(x[1])), ['1', '2', '3', '4']);
  assert.deepEqual(new AstmSender({ write() {} }).abort(), undefined);
});
```

- [ ] **Шаг 2.** `node --test tests/astm-send.test.js` — FAIL.

- [ ] **Шаг 3. Код.** `src/astm/send.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — ASTM E1381 ОТ ХОСТА: ОТВЕТ ПРИБОРУ
// НА ЕГО ЗАПРОС ЗАКАЗА (XN-350).
//
//   мы: ENQ        прибор: ACK — готов; NAK — занят; ENQ — сам начал говорить
//   мы: кадр       прибор: ACK — следующий; NAK — тот же снова (до 6 раз)
//   мы: EOT
// Встречный ENQ: по E1381 хост уступает — прибор говорит первым, байты отдаются
// приёмнику (astm/link.js), станция повторит ответ после его сеанса. На каждый
// шаг — 15 с; не ответил — EOT и отказ. Кадры — те же, что шлёт прибор
// (astmFrame): запись — свой кадр, длинная — кусками по 240 знаков.
import { ENQ, ACK, NAK, EOT, astmFrame } from './link.js';

export const STEP_MS = 15000;
export const MAX_TRIES = 6;
const ONE = (b) => Buffer.from([b]);

/** Кадры сеанса из текста записей (через CR). */
export function framesOf(text, splitAt = 240) {
  const out = [];
  let fn = 1;
  for (const rec of String(text).split('\r').filter(Boolean)) {
    const t = rec + '\r';
    for (let i = 0; i < t.length; i += splitAt) out.push(astmFrame(fn++, t.slice(i, i + splitAt), i + splitAt >= t.length));
  }
  return out;
}

export class AstmSender {
  /** @param {{write:(b:Buffer)=>void, stepMs?:number, maxTries?:number}} o */
  constructor({ write, stepMs = STEP_MS, maxTries = MAX_TRIES } = {}) {
    this.write = write;
    this.stepMs = stepMs;
    this.maxTries = maxTries;
    this.job = null;   // { frames, i (-1 — ждём ответа на ENQ), tries, resolve, timer }
  }

  get busy() { return this.job !== null; }

  /** @returns {Promise<{ok:true} | {ok:false, why:'busy'|'contention'|'nak'|'timeout'|'closed'}>} */
  send(text) {
    if (this.job) return Promise.resolve({ ok: false, why: 'busy' });
    return new Promise((resolve) => {
      this.job = { frames: framesOf(text), i: -1, tries: 0, resolve, timer: null };
      this.step(ONE(ENQ));
    });
  }

  step(bytes) {
    const j = this.job;
    clearTimeout(j.timer);
    j.timer = setTimeout(() => this.end(false, 'timeout', true), this.stepMs);
    if (j.timer.unref) j.timer.unref();
    this.write(bytes);
  }

  end(ok, why, eot) {
    const j = this.job;
    if (!j) return;
    clearTimeout(j.timer);
    this.job = null;
    if (eot) this.write(ONE(EOT));
    j.resolve(ok ? { ok: true } : { ok: false, why });
  }

  /** Байты прибора: свои ответы (ACK, NAK) забирает, остальное — приёмнику. */
  feed(buf) {
    for (let k = 0; k < buf.length; k++) {
      const j = this.job;
      if (!j) return buf.subarray(k);
      const b = buf[k];
      if (j.i < 0) {
        if (b === ACK) { j.i = 0; j.tries = 1; this.step(j.frames[0]); }
        else if (b === NAK) this.end(false, 'busy', false);
        else if (b === ENQ) { this.end(false, 'contention', false); return buf.subarray(k); }
        continue;
      }
      if (b === ACK || b === EOT) {   // EOT прибора посреди передачи по E1381 можно считать ACK
        j.i++;
        if (j.i >= j.frames.length) { this.end(true, '', true); continue; }
        j.tries = 1;
        this.step(j.frames[j.i]);
      } else if (b === NAK) {
        if (j.tries >= this.maxTries) { this.end(false, 'nak', true); continue; }
        j.tries++;
        this.step(j.frames[j.i]);
      }
    }
    return Buffer.alloc(0);
  }

  /** Связь прервалась — бросить передачу без EOT. */
  abort(why = 'closed') { this.end(false, why, false); }
}
```

- [ ] **Шаг 4.** `node --test tests/astm-send.test.js tests/astm-link.test.js` — PASS.

- [ ] **Шаг 5. Коммит**: `LIS_TWO_WAY_V1: передача ASTM E1381 от хоста — ENQ, кадры с ACK/NAK, EOT, уступка встречному ENQ`.

---

### Задача B7: Sysmex XN-350 — `src/orders/sysmex-xn.js`

Форма — документы Sysmex XS/XN (ASTM E1394-97) и запись клиники 2026-12-23. Нумерация полей ASTM: поле n записи — элемент n массива `split('|')`, где элемент 0 — буква записи; так O-2 (номер пробы хоста) — `[2]`, O-3 (номер прибора, в результатах XN) — `[3]`, тесты — `[4]`, действие — `[11]`, тип отчёта — `[25]`. В вопросе `Q|1|^^<номер, 22 знака>^<атрибут>||||18991230000000||||||F` номер — `[2]`. Ответ: `O-2` повторяет `Q[2]` как пришло, тип отчёта `Q` — заказ есть, `Y` — заказа нет. Проверить на приборе — задача C1 и раздел 10 спецификации.

**Файлы:** создать `src/orders/sysmex-xn.js`, `tests/orders-xn.test.js`.

- [ ] **Шаг 1. Тест (падает).** `tests/orders-xn.test.js`:

```js
// LIS_TWO_WAY_V1 — XN-350 спрашивает пробу (запись Q) → сеанс хоста H, P, O, L. Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { questionsOf, answerOf } from '../src/orders/sysmex-xn.js';

const NOW = new Date(2026, 11, 23, 10, 15, 0);
const ASKED = `^^${'90000100'.padStart(22)}^M`;
const Q = `H|\\^&|||XN-350^00-99^99999^^^^AB123456||||||||E1394-97\rQ|1|${ASKED}||||18991230000000||||||F\rL|1|N\r`;
const SAMPLE = { number: '90000100', name: { last: 'Шартлиева', first: 'Ўғилой', middle: '' }, sex: 'F', dob: '19900115', specimen: 'Кровь', codes: ['WBC', 'RBC'] };
const O = (asked, tests, type) => `O|1|${asked}||${tests}${'|'.repeat(7)}N${'|'.repeat(14)}${type}`;

test('вопросы: номер без пробелов и Q-3 как пришло', () => {
  assert.deepEqual(questionsOf(Q), [{ asked: ASKED, number: '90000100' }]);
  assert.deepEqual(questionsOf('H|\\^&\rL|1|N\r'), []);
});

test('нашлось: H, P (ФИО латиницей, дата, пол), O (номер как спросили, тесты, тип Q), L', () => {
  assert.equal(answerOf(questionsOf(Q), [{ ok: true, samples: [SAMPLE] }], { now: NOW }), [
    'H|\\^&|||EasyMed||||||||E1394-97',
    "P|1||||Shartlieva^O'g'iloy^||19900115|F",
    O(ASKED, '^^^^WBC\\^^^^RBC', 'Q'),
    'L|1|N',
    '',
  ].join('\r'));
});

test('заказа нет и Easy-Med не ответил — O с типом Y и без тестов', () => {
  const none = ['H|\\^&|||EasyMed||||||||E1394-97', 'P|1', O(ASKED, '', 'Y'), 'L|1|N', ''].join('\r');
  assert.equal(answerOf(questionsOf(Q), [{ ok: true, samples: [], reason: 'unpaid' }], { now: NOW }), none);
  assert.equal(answerOf(questionsOf(Q), [{ ok: false, reason: 'easymed_timeout' }], { now: NOW }), none);
});

test('длинное имя — 20 знаков в поле; разделители ASTM в коде — пробел', () => {
  const long = { ...SAMPLE, name: { last: 'Абдурахмонова-Шарипова', first: 'Ўғилой', middle: '' }, codes: ['A^B'] };
  const t = answerOf(questionsOf(Q), [{ ok: true, samples: [long] }], { now: NOW });
  assert.match(t, /\rP\|1\|\|\|\|Abduraxmonova-Sharip\^O'g'iloy\^\|\|19900115\|F\r/);
  assert.match(t, /\|\|\^\^\^\^A B\|/);
});
```

- [ ] **Шаг 2.** `node --test tests/orders-xn.test.js` — FAIL.

- [ ] **Шаг 3. Код.** `src/orders/sysmex-xn.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — SYSMEX XN-350 СПРАШИВАЕТ ПРОБУ (ASTM).
//
// Вопрос — свой сеанс прибора: H, Q|1|^^<номер, 22 знака>^<атрибут>||||18991230000000||||||F, L.
// Ответ — наш сеанс (astm/send.js): H, P (ФИО латиницей до 20 знаков в поле,
// дата рождения, пол), O (O-2 — номер, как прибор спросил; O-4 — тесты
// ^^^^WBC\^^^^RBC…; O-12 — N; тип отчёта O-26 — Q: заказ есть, Y: нет), L.
// Поле n записи — элемент n массива split('|') (элемент 0 — буква записи).
// Форма — по документам Sysmex XS/XN и записи клиники 2026-12-23; на приборе
// её подтверждает раздел 10 спецификации Easy-Med. Без ответа XN пишет
// «cannot connect to host computer» и через минуты измеряет без заказа.
import { personName, stripDelims } from './names.js';

const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, '');

/** @returns {Array<{asked:string, number:string}>} по записи Q */
export function questionsOf(text) {
  const out = [];
  for (const rec of String(text ?? '').split(/\r\n|\r|\n/)) {
    if (rec[0] !== 'Q') continue;
    const asked = clean(rec.split('|')[2] || '');
    out.push({ asked, number: (asked.split('^')[2] || '').trim() });
  }
  return out;
}

/**
 * @param {Array<{asked:string}>} questions
 * @param {object[]} answers  makeAsker().ask(...) по каждому вопросу
 * @returns {string} записи через CR, CR в конце
 */
export function answerOf(questions, answers, { now = new Date() } = {}) {
  void now;
  const out = ['H|\\^&|||EasyMed||||||||E1394-97'];
  questions.forEach((q, i) => {
    const res = answers[i];
    const s = res && res.ok && res.samples[0];
    if (s) {
      const n = personName(s.name, { script: 'latin', max: 20 });
      out.push(`P|${i + 1}||||${n.last}^${n.first}^${n.middle}||${s.dob || ''}|${s.sex || 'U'}`);
    } else {
      out.push(`P|${i + 1}`);
    }
    const tests = s ? s.codes.map((c) => '^^^^' + stripDelims(c)).join('\\') : '';
    out.push(`O|1|${q.asked}||${tests}${'|'.repeat(7)}N${'|'.repeat(14)}${s ? 'Q' : 'Y'}`);
  });
  out.push('L|1|N');
  return out.join('\r') + '\r';
}
```

- [ ] **Шаг 4.** `node --test tests/orders-xn.test.js` — PASS (4).

- [ ] **Шаг 5. Коммит**: `LIS_TWO_WAY_V1: XN-350 — ответ хоста на запрос заказа (H, P, O с типом Q/Y, L)`.

---

### Задача B8: таблица приборов — поле `orders`

**Файлы:** изменить `src/analyzers.js`, `tests/analyzers.test.js`.

- [ ] **Шаг 1. Тест (падает).** В конец `tests/analyzers.test.js` (импорт `getAnalyzer` и `ANALYZERS` — как в начале файла; если `ANALYZERS` не импортирован — добавить в тот же импорт):

```js
// LIS_TWO_WAY_V1 — кто отвечает на вопрос о пробе и на каком языке.
test('orders: семьи и имена; CA-660 и Roche — без ответа (вопрос не записан)', () => {
  const o = (k) => getAnalyzer(k).orders;
  assert.deepEqual(o('bc-20'), { family: 'mindray-heme', names: 'latin', modes: ['CBC'] });
  assert.deepEqual(o('bc-5300'), { family: 'mindray-heme', names: 'latin', modes: ['CBC', 'CBC+DIFF'] });
  assert.deepEqual(o('bc-780'), { family: 'mindray-heme', names: 'latin', modes: ['CBC', 'CBC+DIFF'] });
  assert.deepEqual(o('bs-200'), { family: 'mindray-chem', names: 'cyrillic' });
  assert.deepEqual(o('cl-900i'), { family: 'mindray-chem', names: 'cyrillic' });
  assert.deepEqual(o('autolumo-a1000'), { family: 'autobio', names: 'none' });
  assert.deepEqual(o('xn-350'), { family: 'sysmex-xn', names: 'latin' });
  for (const k of ['ca-660', 'cobas-c311', 'cobas-e411']) assert.equal(o(k), undefined, k);
  assert.ok(Object.isFrozen(ANALYZERS['bc-20'].orders) && Object.isFrozen(ANALYZERS['bc-20'].orders.modes));
});
```

- [ ] **Шаг 2.** `node --test tests/analyzers.test.js` — FAIL.

- [ ] **Шаг 3. Код.** В `src/analyzers.js`:
  - в шапку, после строки про `resends`:
    ```js
    //   orders       — LIS_TWO_WAY_V1: ответ на вопрос прибора о пробе (orders/*.js):
    //                  family — семья ответа; names — 'latin' | 'cyrillic' | 'none'
    //                  (A1000 — имени в его форме нет); modes — режимы гематологии.
    //                  Нет поля — вопрос не записан (CA-660, Roche): как раньше.
    ```
  - в записи: `bc-20` — `orders: { family: 'mindray-heme', names: 'latin', modes: ['CBC'] },`; `bc-5300` и `bc-780` — `orders: { family: 'mindray-heme', names: 'latin', modes: ['CBC', 'CBC+DIFF'] },`; `bs-200` и `cl-900i` — `orders: { family: 'mindray-chem', names: 'cyrillic' },`; `autolumo-a1000` — `orders: { family: 'autobio', names: 'none' },`; `xn-350` — `orders: { family: 'sysmex-xn', names: 'latin' },`. Строку XN «Заказы у хоста не спрашивать («Realtime Host Order» выкл.)» заменить на: `«Realtime Host Order» — включать только вместе с «Отдавать заказы прибору» в Easy-Med 3.33.0+ (LIS_TWO_WAY_V1); иначе выключен.`
  - в цикле заморозки: `if (a.orders) { if (a.orders.modes) Object.freeze(a.orders.modes); Object.freeze(a.orders); }` — перед `Object.freeze(a)`.

- [ ] **Шаг 4.** `node --test tests/analyzers.test.js tests/setup.test.js tests/config.test.js` — PASS. Если какой-то прежний тест сверяет запись прибора целиком (`deepEqual` со всеми полями) — добавить в ожидание поле `orders` и сказать об этом в отчёте.

- [ ] **Шаг 5. Коммит**: `LIS_TWO_WAY_V1: таблица приборов — кто и как отвечает на вопрос о пробе`.

---

### Задача B9: склейка — `src/orders/answer.js`

Одно место решает: что спросил прибор, кого спросить, что ответить, что написать в журнал (без имени).

**Файлы:** создать `src/orders/answer.js`, `tests/orders-answer.test.js`.

- [ ] **Шаг 1. Тест (падает).** `tests/orders-answer.test.js`:

```js
// LIS_TWO_WAY_V1 — вопрос прибора → вопрос Easy-Med → ответ прибору; строка журнала без имени.
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerHl7, answerAstm, senderOf } from '../src/orders/answer.js';
import { getAnalyzer } from '../src/analyzers.js';
import * as fx from './helpers/fixtures.js';

const NOW = new Date(2026, 11, 23, 10, 15, 0);
const ANNA = { number: 'LAB-000123', name: { last: 'Тестова', first: 'Анна', middle: 'Сергеевна' }, sex: 'F', dob: '19900115', specimen: 'Сыворотка', codes: ['GLU', 'UREA'] };
function asker(res) {
  const calls = [];
  return { calls, ask: async (q) => { calls.push(q); return typeof res === 'function' ? res(q) : res; } };
}

test('имя прибора в вопросе — то же, что у его результатов', () => {
  assert.equal(senderOf(getAnalyzer('bs-200'), fx.bs200Query()), 'Mindray');
  assert.equal(senderOf(getAnalyzer('cl-900i'), 'MSH|^~\\&|||||1||QRY^Q02|1|P|2.3.1'), 'CL-900i');
  assert.equal(senderOf(getAnalyzer('bc-20'), 'MSH|^~\\&|||||1||ORM^O01|1|P|2.3.1'), 'BC-20');
  assert.equal(senderOf(getAnalyzer('autolumo-a1000'), 'MSH|^~\\&|||||1||QRY^Q01|9|P|2.3.1'), 'AutoLumo A1000');
  assert.equal(senderOf(getAnalyzer('xn-350'), ''), 'XN-350');
});

test('BS-200: спросили Easy-Med, ответ по руководству, журнал — номер и число тестов, без имени', async () => {
  const a = asker({ ok: true, samples: [ANNA], more: false, reason: '' });
  const r = await answerHl7(getAnalyzer('bs-200'), fx.bs200Query({ barcode: 'LAB-000123' }), { asker: a, now: NOW });
  assert.deepEqual(a.calls, [{ model: 'Mindray', mode: 'ONE', number: 'LAB-000123' }]);
  assert.equal(r.messages.length, 2);
  assert.equal(r.note, 'Прибор спрашивает пробу LAB-000123 — Easy-Med: тестов 2; заказ передан прибору');
  assert.doesNotMatch(r.note, /Тестова|Анна/);
});

test('без номера — Easy-Med не спрашиваем; заказов нет — причина словами', async () => {
  const a = asker({ ok: true, samples: [], reason: 'unpaid' });
  const none = await answerHl7(getAnalyzer('bc-20'), 'MSH|^~\\&|||||1||ORM^O01|5|P|2.3.1\rORC|RF', { asker: a, now: NOW });
  assert.equal(a.calls.length, 0);
  assert.equal(none.note, 'Прибор спрашивает пробу (без номера) — заказов нет: прибор не назвал номер пробы; ответил «заказов нет»');
  const unpaid = await answerHl7(getAnalyzer('bs-200'), fx.bs200Query(), { asker: a, now: NOW });
  assert.equal(unpaid.note, 'Прибор спрашивает пробу LAB-000123 — заказов нет: не оплачено; ответил «заказов нет»');
});

test('A1000 без заказа — не отвечаем; группа BS-200 — число проб; старый Easy-Med — словами', async () => {
  const q1 = 'MSH|^~\\&|||||1||QRY^Q01|9|P|2.3.1\rQRD|1|R|I|1|||RD|LAB-000123|OTH||T\rQRF|S|1|1|||RCT|COR|ALL';
  const silent = await answerHl7(getAnalyzer('autolumo-a1000'), q1, { asker: asker({ ok: false, reason: 'easymed_down' }), now: NOW });
  assert.deepEqual(silent.messages, []);
  assert.match(silent.note, /заказов нет: Easy-Med недоступен; не отвечаю: прибор подождёт и продолжит$/);
  const day = await answerHl7(getAnalyzer('bs-200'), fx.bs200Query({ barcode: '' }), { asker: asker({ ok: true, samples: [ANNA, ANNA], more: true }), now: NOW });
  assert.equal(day.note, 'Прибор спрашивает все пробы дня — Easy-Med: проб 2 (есть ещё — прибор спросит снова); заказ передан прибору');
  const old = await answerHl7(getAnalyzer('bs-200'), fx.bs200Query(), { asker: asker({ ok: false, reason: 'easymed_old' }), now: NOW });
  assert.match(old.note, /Easy-Med старый — не знает вопроса о заказах \(нужна 3\.33\.0 или новее\)/);
});

test('XN: каждый Q — свой вопрос Easy-Med, ответ — сеанс H P O L', async () => {
  const a = asker({ ok: true, samples: [{ ...ANNA, number: '90000100', codes: ['WBC'] }] });
  const q = `H|\\^&|||XN-350||||||||E1394-97\rQ|1|^^${'90000100'.padStart(22)}^M||||18991230000000||||||F\rL|1|N\r`;
  const r = await answerAstm(getAnalyzer('xn-350'), q, { asker: a, now: NOW });
  assert.deepEqual(a.calls, [{ model: 'XN-350', mode: 'ONE', number: '90000100' }]);
  assert.match(r.text, /^H\|.*\rP\|1\|\|\|\|Testova\^Anna\^Sergeevna\|\|19900115\|F\rO\|1\|/);
  assert.equal(r.note, 'Прибор спрашивает пробу 90000100 — Easy-Med: тестов 1; заказ передан прибору');
  assert.equal(await answerAstm(getAnalyzer('xn-350'), 'H|\\^&\rL|1|N\r', { asker: a, now: NOW }), null);
});
```

- [ ] **Шаг 2.** `node --test tests/orders-answer.test.js` — FAIL.

- [ ] **Шаг 3. Код.** `src/orders/answer.js`:

```js
// LIS_TWO_WAY_V1 (владелец, 2026-12-23) — ВОПРОС ПРИБОРА → EASY-MED → ОТВЕТ ПРИБОРУ.
//
// Семья ответа — analyzers.js orders.family. Имя прибора в вопросе Easy-Med —
// то же, что у его результатов (MSH-3 после правил F1 и F5), иначе Easy-Med не
// узнает строку прибора. Строка журнала — номер, число тестов или проб,
// причина «заказов нет»; имени пациента в ней нет никогда.
import { parse, field } from '../hl7.js';
import * as chem from './mindray-chem.js';
import * as heme from './mindray-heme.js';
import * as autobio from './autobio.js';
import * as xn from './sysmex-xn.js';

const HL7_FAMILIES = { 'mindray-chem': chem, 'mindray-heme': heme, autobio };
const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, '');

/** «Заказов нет» словами: коды Easy-Med (server/lis/orders.js) и свои. */
export const REASON_RU = Object.freeze({
  unknown: 'номер не найден', not_lab: 'услуга не лабораторная', unpaid: 'не оплачено', cancelled: 'отменено',
  refunded: 'возврат', released: 'результат уже выдан', no_codes: 'у панели нет подтверждённых полей этого прибора',
  short_number: 'короткий номер — не этикетка Easy-Med', ambiguous: 'на пробирке неоднозначно',
  switched_off: 'в Easy-Med выключено «Отдавать заказы прибору»', device_unknown: 'Easy-Med не знает этот прибор (не добавлен или выключен)',
  empty: 'ждущих проб нет', stale: 'номер старого или закрытого заказа', other: 'заказ не в работе лаборатории',
  easymed_old: 'Easy-Med старый — не знает вопроса о заказах (нужна 3.33.0 или новее); час не спрашиваю',
  easymed_error: 'Easy-Med ответил ошибкой', easymed_timeout: 'Easy-Med не ответил вовремя', easymed_down: 'Easy-Med недоступен',
  no_number: 'прибор не назвал номер пробы',
});

/** MSH-3, с которым приходят результаты этого прибора. */
export function senderOf(analyzer, text) {
  if (analyzer.protocol === 'astm' || analyzer.fixes.includes('autolumo')) return analyzer.model;
  const app = clean(field(parse(text).segs[0], 3)).trim();
  if (app) return app;
  return analyzer.fixes.includes('name') ? analyzer.model : '';
}

const NO_NUMBER = Object.freeze({ ok: true, samples: [], more: false, reason: 'no_number' });

function noteOf(q, res, answered) {
  const what = !q || q.mode === 'ONE' ? `пробу ${q && q.number ? q.number : '(без номера)'}` : q.mode === 'NEW' ? 'новые пробы дня' : 'все пробы дня';
  const has = res.ok && res.samples.length > 0;
  const got = !has ? `заказов нет: ${REASON_RU[res.reason] || res.reason}`
    : q && q.mode !== 'ONE' ? `Easy-Med: проб ${res.samples.length}${res.more ? ' (есть ещё — прибор спросит снова)' : ''}`
      : `Easy-Med: тестов ${res.samples[0].codes.length}`;
  const tail = !answered ? 'не отвечаю: прибор подождёт и продолжит' : has ? 'заказ передан прибору' : 'ответил «заказов нет»';
  return `Прибор спрашивает ${what} — ${got}; ${tail}`;
}

/**
 * HL7-прибор (BS-200, CL-900i, BC-…, A1000).
 * @returns {Promise<{messages:Array<{text:string, waitAck:boolean}>, note:string}>}
 */
export async function answerHl7(analyzer, text, { asker, now = new Date() }) {
  const fam = HL7_FAMILIES[analyzer.orders.family];
  const q = fam.questionOf(text);
  const res = !q || (q.mode === 'ONE' && !q.number) ? NO_NUMBER : await asker.ask({ model: senderOf(analyzer, text), ...q });
  const messages = fam.answerOf(text, res, { now, analyzer });
  return { messages, note: noteOf(q, res, messages.length > 0) };
}

/**
 * ASTM-прибор (XN-350): по записи Q — свой вопрос Easy-Med; ответ — одно сообщение.
 * @returns {Promise<{text:string, note:string} | null>}  null — вопросов в сообщении нет
 */
export async function answerAstm(analyzer, text, { asker, now = new Date() }) {
  const qs = xn.questionsOf(text);
  if (!qs.length) return null;
  const answers = [];
  for (const q of qs) answers.push(q.number ? await asker.ask({ model: analyzer.model, mode: 'ONE', number: q.number }) : NO_NUMBER);
  const notes = qs.map((q, i) => noteOf({ mode: 'ONE', number: q.number }, answers[i], true));
  return { text: xn.answerOf(qs, answers, { now }), note: notes.join('; ') };
}
```

- [ ] **Шаг 4.** `node --test tests/orders-answer.test.js` — PASS (5).

- [ ] **Шаг 5. Коммит**: `LIS_TWO_WAY_V1: вопрос прибора → Easy-Med → ответ прибору; строка журнала без имени`.

---

### Задача B10: станция — ответы HL7-приборам

**Файлы:** изменить `src/station.js`, `tests/helpers/analyzer-client.js`, `tests/station.test.js`; создать `tests/station-orders.test.js`.

- [ ] **Шаг 1. Клиент-прибор читает свою кодировку.** В `tests/helpers/analyzer-client.js`: подпись `export function analyzerClient(port, { host = '127.0.0.1', decode = (b) => b.toString('utf8') } = {})` и в обработчике `const t = decode(ev.body);` вместо `ev.body.toString('utf8')`. В `tests/station.test.js` ничего не меняется (по умолчанию — UTF-8).

- [ ] **Шаг 2. Тест (падает).** `tests/station-orders.test.js`:

```js
// LIS_TWO_WAY_V1 — станция отвечает HL7-прибору на вопрос о пробе: спрашивает
// Easy-Med, отвечает в форме прибора, ответ с именем нигде не хранит. Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStation } from '../src/station.js';
import { getAnalyzer } from '../src/analyzers.js';
import { frame } from '../src/mllp.js';
import { encode1251 } from '../src/orders/names.js';
import { replyFor } from '../src/replies.js';
import { fakeOrdersEasymed, zro } from './helpers/fake-orders.js';
import { analyzerClient } from './helpers/analyzer-client.js';
import { waitFor } from './helpers/wait.js';
import * as fx from './helpers/fixtures.js';

const NOW = new Date(2026, 9, 17, 12, 0, 0);
const TS = '20261017120000';
const ANNA = { number: 'LAB-000123', last: 'Тестова', first: 'Анна', middle: 'Сергеевна', sex: 'F', dob: '19900115', specimen: 'Сыворотка', codes: ['GLU', 'UREA'] };
const cp1251 = (b) => new TextDecoder('windows-1251').decode(b);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const ACK_Q03 = (id) => frame(`MSH|^~\\&|Mindray|BS-200|||${TS}||ACK^Q03|${id}|P|2.3.1||||||ASCII|||\rMSA|AA|${id}|Message accepted|||0|\rERR|0|`);

async function rig(key, cfg, t, { answer, askWaitMs } = {}) {
  const em = await fakeOrdersEasymed({ answer });
  const log = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newlis-o-'));
  const s = await startStation({
    analyzer: getAnalyzer(key), cfg: { easymedHost: '127.0.0.1', easymedPort: em.port, ...cfg },
    dataDir: path.join(root, key), log: (m) => log.push(m), deliverEveryMs: 100, now: () => NOW, ...(askWaitMs ? { askWaitMs } : {}),
  });
  t.after(async () => { await s.close(); await em.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { em, s, log, root };
}
const client = async (port, t, o) => { const an = await analyzerClient(port, o); t.after(() => an.destroy()); return an; };

/** Имени пациента нет ни в одном файле станции и ни в одной строке журнала. */
function noName(r, words) {
  for (const f of fs.readdirSync(r.root, { recursive: true }).map((x) => path.join(r.root, String(x)))) {
    if (!fs.statSync(f).isFile()) continue;
    const b = fs.readFileSync(f);
    for (const w of words) assert.ok(!b.includes(Buffer.from(w, 'utf8')) && !b.includes(encode1251(w)), `«${w}» в ${f}`);
  }
  for (const w of words) assert.ok(!r.log.some((l) => l.includes(w)), `«${w}» в журнале`);
}

test('BS-200: проба нашлась — QCK OK, DSR^Q03 с ФИО в windows-1251; в Easy-Med — только вопрос', async (t) => {
  const r = await rig('bs-200', { link: 'listen', listenPort: 0 }, t, { answer: (q) => zro(q, { samples: [ANNA] }) });
  const an = await client(r.s.port, t, { decode: cp1251 });
  assert.match(await an.send(fx.bs200Query({ id: '18' })), /\|QCK\^Q02\|18\|[\s\S]*\rQAK\|SR\|OK\|\r$/);
  const dsr = await an.nextReply();
  assert.match(dsr, /\|DSR\^Q03\|18\|/);
  assert.match(dsr, /\rDSP\|3\|\|Тестова Анна Сергеевна\|\|\|\r/);
  assert.match(dsr, /\rDSP\|29\|\|GLU\^\^\^\|\|\|\rDSP\|30\|\|UREA\^\^\^\|\|\|\rDSC\|\|\r$/);
  an.sock.write(ACK_Q03('18'));
  await waitFor(() => r.log.some((l) => /Прибор спрашивает пробу LAB-000123 — Easy-Med: тестов 2; заказ передан прибору/.test(l)));
  assert.deepEqual(r.em.questions.map((q) => [q.app, q.mode, q.number]), [['Mindray', 'ONE', 'LAB-000123']]);
  assert.equal(r.em.got.filter((m) => /\|ORU\^/.test(m)).length, 0);
  assert.deepEqual(r.s.queue.pending(), []);
  noName(r, ['Тестова', 'Анна']);
});

test('BS-200: список дня — следующий DSR только после ACK^Q03 прибора', async (t) => {
  const r = await rig('bs-200', { link: 'listen', listenPort: 0 }, t, { answer: (q) => zro(q, { samples: [ANNA, { ...ANNA, number: '90000101' }] }) });
  const an = await client(r.s.port, t, { decode: cp1251 });
  assert.match(await an.send(fx.bs200Query({ id: '20', barcode: '' })), /QAK\|SR\|OK\|/);
  assert.match(await an.nextReply(), /\|DSR\^Q03\|1\|[\s\S]*\rDSC\|1\|\r$/);
  assert.equal(await an.nextReply(400), null, 'второй — не раньше подтверждения');
  an.sock.write(ACK_Q03('1'));
  assert.match(await an.nextReply(), /\|DSR\^Q03\|2\|[\s\S]*\rDSP\|21\|\|90000101\|\|\|[\s\S]*\rDSC\|\|\r$/);
  an.sock.write(ACK_Q03('2'));
  assert.equal(r.em.questions[0].mode, 'DAY');
});

test('BS-200: заказов нет — прежний QCK NF; Easy-Med молчит — тот же NF после срока', async (t) => {
  const r = await rig('bs-200', { link: 'listen', listenPort: 0 }, t, { answer: (q) => (q.number === 'LAB-000124' ? null : zro(q, { reason: 'unpaid' })), askWaitMs: 200 });
  const an = await client(r.s.port, t);
  const old = replyFor('mindray-chem', fx.bs200Query({ id: '18' }), NOW);
  assert.equal(await an.send(fx.bs200Query({ id: '18' })), old);
  assert.equal(await an.send(fx.bs200Query({ id: '19', barcode: 'LAB-000124' })), replyFor('mindray-chem', fx.bs200Query({ id: '19', barcode: 'LAB-000124' }), NOW));
  assert.ok(r.log.some((l) => /пробу LAB-000123 — заказов нет: не оплачено; ответил «заказов нет»/.test(l)));
  assert.ok(r.log.some((l) => /пробу LAB-000124 — заказов нет: Easy-Med не ответил вовремя/.test(l)));
});

test('Easy-Med до 3.33.0 (AR): второй вопрос в течение часа в Easy-Med не идёт', async (t) => {
  const r = await rig('bs-200', { link: 'listen', listenPort: 0 }, t, { answer: () => 'AR' });
  const an = await client(r.s.port, t);
  assert.match(await an.send(fx.bs200Query({ id: '18' })), /QAK\|SR\|NF\|/);
  assert.match(await an.send(fx.bs200Query({ id: '19' })), /QAK\|SR\|NF\|/);
  assert.equal(r.em.questions.length, 1);
  assert.ok(r.log.some((l) => /нужна 3\.33\.0 или новее/.test(l)));
});

test('BC-5300: ORR^O02 AA — имя латиницей, CBC+DIFF; A1000: тесты в его форме, без заказа — молчание', async (t) => {
  const bc = await rig('bc-5300', { link: 'listen', listenPort: 0 }, t, { answer: (q) => zro(q, { samples: [{ ...ANNA, number: '00000100', codes: ['6690-2', '770-8'] }] }) });
  const b = await client(bc.s.port, t);
  const orr = await b.send(`MSH|^~\\&|BC-5300|Mindray|||${TS}||ORM^O01|7|P|2.3.1||||||UNICODE\rORC|RF||00000100||IP`);
  assert.match(orr, /\|ORR\^O02\|7\|[\s\S]*\rMSA\|AA\|7\rPID\|1\|\|\|\|\^Testova Anna Sergeevna\|\|19900115000000\|Female\r/);
  assert.match(orr, /08003\^Test Mode\^99MRC\|\|CBC\+DIFF\|/);
  assert.equal(bc.em.questions[0].app, 'BC-5300');
  const al = await rig('autolumo-a1000', { link: 'listen', listenPort: 0 }, t, { answer: (q) => (q.number === 'LAB-000123' ? zro(q, { samples: [{ ...ANNA, codes: ['107'] }] }) : zro(q)) });
  const a = await client(al.s.port, t);
  const q = (bc_) => `MSH|^~\\&|||||${TS}||QRY^Q01|9|P|2.3.1\rQRD|${TS}|R|I|120000123|||RD|${bc_}|OTH||T\rQRF|SYSID|20261017000000|${TS}|||RCT|COR|ALL`;
  assert.match(await a.send(q('LAB-000123')), /\|DSR\^Q01\|9\|[\s\S]*\rDSP\|5\|\|1\rDSP\|6\|\|107\rDSP\|7\|\|1$/);
  assert.equal(await a.send(q('LAB-000999'), 500), null);
  assert.ok(al.log.some((l) => /пробу LAB-000999 — заказов нет: номер не найден; не отвечаю/.test(l)));
  assert.equal(al.em.questions[0].app, 'AutoLumo A1000');
  noName(bc, ['Testova', 'Тестова']);
  noName(al, ['Testova', 'Тестова']);
});
```

- [ ] **Шаг 3.** `node --test tests/station-orders.test.js` — FAIL (станция отвечает «заказов нет» сама).

- [ ] **Шаг 4. Код станции.** В `src/station.js`:
  - шапка, строки 7–8 («Запросы прибора (QRY, ORM) в Easy-Med не идут…») заменить на:
    ```js
    // Ответ Easy-Med на РЕЗУЛЬТАТ прибору не передаётся никогда. Вопрос прибора о
    // пробе (QRY, ORM; у XN — запись Q) — LIS_TWO_WAY_V1: спрашиваем Easy-Med
    // своим вопросом ZQO (orders/ask.js) и отвечаем прибору в его форме
    // (orders/*.js); не ответил — «заказов нет», как до 3.33.0. Ответ с именем
    // пациента не пишется ни в raw\, ни в журнал.
    ```
  - импорты:
    ```js
    import { makeAsker } from './orders/ask.js';
    import { answerHl7, answerAstm } from './orders/answer.js';
    import { encode1251 } from './orders/names.js';
    import { AstmSender } from './astm/send.js';
    ```
  - в JSDoc параметров: `@param {number} [o.askWaitMs]  сколько ждать ответа Easy-Med на вопрос прибора (LIS_TWO_WAY_V1)`; в подписи `startStation({ …, askWaitMs = 4000, … })`;
  - после `const encoding = …`:
    ```js
      // LIS_TWO_WAY_V1 — вопросы прибора о пробе. Ответы по одному (answering), чтобы
      // ответ на второй вопрос не вклинился в DSR первого.
      const asker = analyzer.orders ? makeAsker({ host: easymed.host, port: easymed.port, waitMs: askWaitMs, now }) : null;
      const toBytes = (t) => (encoding === 'windows-1251' ? encode1251(t) : Buffer.from(t, 'utf8'));
      const ACK_WAIT_MS = 10000;
      let answering = Promise.resolve();
      let ackWaiter = null;
      const waitAck = (ms) => new Promise((resolve) => {
        const done = (t) => { clearTimeout(timer); resolve(t); };
        const timer = setTimeout(() => { if (ackWaiter === done) ackWaiter = null; resolve(null); }, ms);
        ackWaiter = done;
      });
      function answerQuestion(text, send, rn, ok) {
        answering = answering.then(async () => {
          const a = await answerHl7(analyzer, text, { asker, now: now() });
          for (const [i, m] of a.messages.entries()) {
            if (i > 0 && a.messages[i - 1].waitAck && !(await waitAck(ACK_WAIT_MS))) {
              log(`Прибор не подтвердил ответ с заказом за ${ACK_WAIT_MS / 1000} с — остальные пробы списка не отправлены.`);
              break;
            }
            send(frame(toBytes(m.text)));
          }
          const last = a.messages[a.messages.length - 1];
          if (last && last.waitAck) await waitAck(ACK_WAIT_MS);
          log(`${a.note}; ${saved(ok, rn)}.`);
        }).catch((e) => log(`Ответ прибору на вопрос о пробе: ${e.message}`));
      }
    ```
  - в `onFrame`, ветка `if (kind === 'ACK')` — после `queue.saveRawFile(...)`:
    ```js
          // LIS_TWO_WAY_V1 — прибор подтвердил наш ответ с заказом (ACK^Q03 у BS-200): можно следующий.
          if (ackWaiter) { const w = ackWaiter; ackWaiter = null; w(text); }
    ```
  - в ветке `if (kind !== 'ORU')` — сразу после `const ok = queue.saveRawFile(rn, raw);`:
    ```js
          if (isQuery && hasMsh && asker) { answerQuestion(text, send, rn, ok); return; }   // LIS_TWO_WAY_V1
    ```
  - в `hooks.onClose` (сейчас `() => flushPartial('связь прервалась')`) — функция из двух шагов: `flushPartial('связь прервалась');` и `if (ackWaiter) { const w = ackWaiter; ackWaiter = null; w(null); }` (задача B11 добавит сюда третий шаг);
  - в `close` после `await link.close();`: `try { await answering; } catch { /* журнал уже записан */ }`.

- [ ] **Шаг 5. Прежние тесты станции.** В `tests/station.test.js`:
  - тест «BS-200: запрос заказов → «нет заказов», в очередь и в Easy-Med не идёт» → название «BS-200: запрос заказов — Easy-Med не понял вопроса (поддельный отвечает ACK) → «нет заказов», в очередь не идёт»; строку `assert.equal(r.em.got.length, 0);` заменить на:
    ```js
      await waitFor(() => r.em.got.length === 1);
      assert.match(r.em.got[0], /\|ZQO\^Z01\|/, 'в Easy-Med — только вопрос, не результат');
    ```
  - тест «AutoLumo: QRY^Q01 → без ответа…» — так же: `await waitFor(() => r.em.got.length === 1); assert.match(r.em.got[0], /\|ZQO\^Z01\|/);` вместо `assert.equal(r.em.got.length, 0);`.
  - тест «BC-20: ORM^O01 → точный ответ ORR^O02» не меняется (в вопросе нет номера — Easy-Med не спрашиваем).

- [ ] **Шаг 6.** `node --test tests/station-orders.test.js tests/station.test.js tests/replies.test.js` — PASS.

- [ ] **Шаг 7. Коммит** (`src/station.js`, `tests/station-orders.test.js`, `tests/station.test.js`, `tests/helpers/analyzer-client.js`): `LIS_TWO_WAY_V1: станция отвечает HL7-приборам на вопрос о пробе — через Easy-Med, по одному, с ожиданием ACK прибора`.

---

### Задача B11: станция — ответ XN-350 своим сеансом ASTM

**Файлы:** изменить `src/station.js`, `src/astm/link.js` (только шапка); создать `tests/helpers/astm-duplex.js`, `tests/station-orders-astm.test.js`.

- [ ] **Шаг 1. Поддельный XN, который и спрашивает, и принимает ответ.** `tests/helpers/astm-duplex.js`:

```js
// Поддельный XN-350 для двусторонней связи (LIS_TWO_WAY_V1): send() — свой сеанс
// (запрос, результат), как astmTalker; nextHostMessage() — принять сеанс хоста:
// на ENQ и каждый кадр — ACK, по EOT — текст записей.
import net from 'node:net';
import { ENQ, ACK, EOT, STX, LF } from '../../src/astm/link.js';
import { astmTalker } from './astm-fixtures.js';

export function xnDuplex(port) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      const write = (b) => { if (!sock.destroyed) sock.write(b); };
      const talker = astmTalker(write);
      const sessions = [];
      const waiters = [];
      let inFrame = false;
      let bytes = [];
      let text = '';
      let enqs = 0;
      sock.on('data', (d) => {
        for (const b of d) {
          if (inFrame) {
            bytes.push(b);
            if (b === LF) {
              inFrame = false;
              text += Buffer.from(bytes).subarray(2, bytes.length - 5).toString('latin1');
              bytes = [];
              write(Buffer.from([ACK]));
            }
            continue;
          }
          if (b === STX) { inFrame = true; bytes = [b]; continue; }
          if (b === ENQ) { enqs++; text = ''; write(Buffer.from([ACK])); continue; }
          if (b === EOT) { const w = waiters.shift(); if (w) w(text); else sessions.push(text); text = ''; continue; }
          talker.feed(Buffer.from([b]));
        }
      });
      resolve({
        send: (m, o) => talker.send(m, o),
        nextHostMessage(ms = 8000) {
          return new Promise((res) => {
            if (sessions.length) return res(sessions.shift());
            const fn = (t) => { clearTimeout(timer); res(t); };
            const timer = setTimeout(() => { const i = waiters.indexOf(fn); if (i >= 0) waiters.splice(i, 1); res(null); }, ms);
            waiters.push(fn);
          });
        },
        get enqs() { return enqs; },
        destroy: () => sock.destroy(),
      });
    });
    sock.on('error', reject);
  });
}
```

- [ ] **Шаг 2. Тест (падает).** `tests/station-orders-astm.test.js`:

```js
// LIS_TWO_WAY_V1 — XN-350 спрашивает пробу: станция спрашивает Easy-Med и отвечает
// своим сеансом ASTM после EOT прибора; потом прибор шлёт результат как обычно.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStation } from '../src/station.js';
import { getAnalyzer } from '../src/analyzers.js';
import { fakeOrdersEasymed, zro } from './helpers/fake-orders.js';
import { xnDuplex } from './helpers/astm-duplex.js';
import { waitFor } from './helpers/wait.js';
import * as afx from './helpers/astm-fixtures.js';

const NOW = new Date(2026, 11, 23, 10, 15, 0);
const ASKED = `^^${'90000100'.padStart(22)}^M`;
const QUERY = `H|\\^&|||XN-350^00-99^99999^^^^AB123456||||||||E1394-97\rQ|1|${ASKED}||||18991230000000||||||F\rL|1|N\r`;
const O = (tests, type) => `O|1|${ASKED}||${tests}${'|'.repeat(7)}N${'|'.repeat(14)}${type}`;

async function rig(t, { answer, askWaitMs } = {}) {
  const em = await fakeOrdersEasymed({ answer });
  const log = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newlis-oa-'));
  const s = await startStation({
    analyzer: getAnalyzer('xn-350'), cfg: { easymedHost: '127.0.0.1', easymedPort: em.port, link: 'listen', listenPort: 0 },
    dataDir: path.join(root, 'xn-350'), log: (m) => log.push(m), deliverEveryMs: 100, now: () => NOW, ...(askWaitMs ? { askWaitMs } : {}),
  });
  const xn = await xnDuplex(s.port);
  t.after(async () => { xn.destroy(); await s.close(); await em.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { em, s, log, root, xn };
}

test('XN: заказ есть — сеанс хоста H P O L с ФИО латиницей и тестами; результат потом — как обычно', async (t) => {
  const r = await rig(t, { answer: (q) => zro(q, { samples: [{ number: '90000100', last: 'Шартлиева', first: 'Ўғилой', sex: 'F', dob: '19900115', specimen: 'Кровь', codes: ['WBC', 'RBC'] }] }) });
  assert.equal((await r.xn.send(QUERY)).ok, true);
  assert.equal(await r.xn.nextHostMessage(), ['H|\\^&|||EasyMed||||||||E1394-97', "P|1||||Shartlieva^O'g'iloy^||19900115|F", O('^^^^WBC\\^^^^RBC', 'Q'), 'L|1|N', ''].join('\r'));
  assert.deepEqual(r.em.questions.map((q) => [q.app, q.number]), [['XN-350', '90000100']]);
  assert.equal((await r.xn.send(afx.xn350({ sample: '90000100' }))).ok, true);
  await waitFor(() => r.em.got.some((m) => /\|ORU\^R01\|/.test(m)));
  assert.ok(r.log.some((l) => /Прибор спрашивает пробу 90000100 — Easy-Med: тестов 2; заказ передан прибору/.test(l)));
  for (const f of fs.readdirSync(r.root, { recursive: true }).map((x) => path.join(r.root, String(x))).filter((f) => fs.statSync(f).isFile())) {
    assert.ok(!fs.readFileSync(f).includes(Buffer.from('Shartlieva')), f);
  }
  assert.ok(!r.log.some((l) => /Shartlieva|Шартлиева/.test(l)));
});

test('XN: Easy-Med молчит — после срока ответ «заказа нет» (O-26 Y), сообщение на приборе не повиснет', async (t) => {
  const r = await rig(t, { answer: () => null, askWaitMs: 200 });
  assert.equal((await r.xn.send(QUERY)).ok, true);
  assert.equal(await r.xn.nextHostMessage(), ['H|\\^&|||EasyMed||||||||E1394-97', 'P|1', O('', 'Y'), 'L|1|N', ''].join('\r'));
  assert.ok(r.log.some((l) => /заказов нет: Easy-Med не ответил вовремя; ответил «заказов нет»/.test(l)));
});

test('XN: связь оборвалась до ответа — ответ не уходит в новое соединение', async (t) => {
  let release;
  const r = await rig(t, { answer: (q) => new Promise((res) => { release = () => res(zro(q)); }) });
  assert.equal((await r.xn.send(QUERY)).ok, true);
  await waitFor(() => r.em.questions.length === 1);
  r.xn.destroy();
  await new Promise((res) => setTimeout(res, 100));
  const again = await xnDuplex(r.s.port);
  t.after(() => again.destroy());
  release();
  assert.equal(await again.nextHostMessage(600), null);
  assert.equal(again.enqs, 0);
});
```

- [ ] **Шаг 3.** `node --test tests/station-orders-astm.test.js` — FAIL.

- [ ] **Шаг 4. Код станции.** В `src/station.js`, блок «ASTM»:
  - после `let partlySaved = null;`:
    ```js
      // LIS_TWO_WAY_V1 — ответ XN на запрос заказа: свой сеанс E1381 (astm/send.js),
      // только когда прибор закончил свой (EOT, receiver.session === null). Пока наш
      // сеанс идёт, байты прибора (ACK/NAK) — отправителю. Связь оборвалась — ответ
      // выброшен: на новом соединении прибор спросит снова.
      const sender = astm ? new AstmSender({ write: (b) => { if (astmSend) astmSend(b); } }) : null;
      let astmSend = null;   // send текущей связи; обрыв — null
      let linkEpoch = 0;     // номер соединения: ответ старому соединению новому не отдаём
      const outbox = [];     // { text, tries, epoch }
      const BUSY_RETRY_MS = 10000;
      const SEND_WHY = { contention: 'прибор начал свой сеанс', busy: 'прибор занят', nak: 'прибор шесть раз отказал в кадре', timeout: 'прибор не ответил за 15 с', closed: 'связь прервалась' };
      function pump() {
        if (!sender || sender.busy || !outbox.length || !astmSend || astmReceiver.session) return;
        const job = outbox.shift();
        if (job.epoch !== linkEpoch) { pump(); return; }
        sender.send(job.text).then((res) => {
          if (!res.ok && res.why === 'busy' && job.tries < 3) {
            const t = setTimeout(() => { outbox.unshift({ ...job, tries: job.tries + 1 }); pump(); }, BUSY_RETRY_MS);
            if (t.unref) t.unref();
            return;
          }
          if (!res.ok && res.why === 'contention' && job.tries < 3) outbox.unshift({ ...job, tries: job.tries + 1 });
          else if (!res.ok) log(`Ответ прибору на запрос заказа не передан: ${SEND_WHY[res.why] || res.why}.`);
          pump();
        });
      }
    ```
  - в `onAstmMessage`, ветка `if (!parsed.samples.length)` — после `const ok = queue.saveRawFile(rn, raw);`:
    ```js
          if (isQuery && asker) {
            // LIS_TWO_WAY_V1 — спросить Easy-Med; ответ уйдёт своим сеансом после EOT прибора.
            const epoch = linkEpoch;
            answering = answering.then(async () => {
              const a = await answerAstm(analyzer, text, { asker, now: now() });
              if (!a) return;
              log(`${a.note}; ${saved(ok, rn)}.`);
              if (epoch !== linkEpoch) return;
              outbox.push({ text: a.text, tries: 0, epoch });
              pump();
            }).catch((e) => log(`Ответ прибору на запрос заказа: ${e.message}`));
            return true;
          }
    ```
  - `onAstmData` — первой строкой: `astmSend = send;` и `if (sender.busy) { chunk = sender.feed(chunk); if (!chunk.length) return; }`; последней строкой функции (после цикла событий): `pump();`. В ветке `catch` перед `return;` тоже `pump();` не нужен — оставить как есть.
  - `hooks.onConnect` — функция из двух шагов: `linkEpoch++;` и прежнее `flushPartial('новое соединение')`;
  - `hooks.onClose` — третий шаг: `if (sender) { linkEpoch++; sender.abort('closed'); outbox.length = 0; astmSend = null; }`;
  - в `close` перед `await link.close();`: `if (sender) sender.abort('closed');`.
  - журнальная строка «переадресатор заказов не отдаёт … выключите на приборе запрос заказов у хоста» остаётся для приборов без `orders` (CA-660, cobas): тест cobas c 311 в `station-astm.test.js` не меняется.

- [ ] **Шаг 5. Шапка `src/astm/link.js`.** Последнее предложение шапки («Мы никогда не начинаем передачу сами: заказов переадресатор не отдаёт.») заменить на: `Передачу начинаем сами только для ответа на запрос заказа (LIS_TWO_WAY_V1, astm/send.js) — и только после EOT прибора; приёмник об этом не знает: байты на время нашего сеанса забирает отправитель.`

- [ ] **Шаг 6.** `node --test tests/station-orders-astm.test.js tests/station-astm.test.js tests/astm-link.test.js tests/astm-review-fixes.test.js` — PASS.

- [ ] **Шаг 7. Коммит** (`src/station.js`, `src/astm/link.js`, `tests/helpers/astm-duplex.js`, `tests/station-orders-astm.test.js`): `LIS_TWO_WAY_V1: XN-350 — ответ на запрос заказа своим сеансом ASTM после EOT прибора; обрыв связи ответ выбрасывает`.

---

### Задача B12: инструкции — README, CLAUDE.md пакета, комментарии

**Файлы:** изменить `README.md`, `package/CLAUDE.md`, `src/replies.js` (шапка).

- [ ] **Шаг 1. `README.md`** — новый раздел после раздела о журнале (заголовок найти: `grep -n "^## " README.md`):

```markdown
## Прибор спрашивает пробирку (двусторонняя связь, Easy-Med 3.33.0+)

Прибор сканирует пробирку и спрашивает: «кто это и какие тесты?». Переадресатор
спрашивает Easy-Med и отвечает прибору на его языке. Включается в двух местах:

1. **Easy-Med → «Анализаторы» → прибор → «Отдавать заказы прибору».** Выключено у
   всех; включают по одному прибору. Ниже — «Последний вопрос»: что спросил прибор
   и что ему ответили.
2. **На приборе — запрос заказов у ЛИС.** XN-350: Setting → Output Setting → Host
   Computer → «Realtime Host Order». BS-200, CL-900i, BC, A1000 — запрос заказов
   (worklist / host query) в настройках ЛИС прибора.

Порядок важен: сначала новый пакет переадресатора и Easy-Med 3.33.0, потом
выключатель в Easy-Med, потом прибор. Если Easy-Med старый или выключатель
выключен, прибор получает «заказов нет» — как раньше, и измеряет по своим заказам.

Что получает прибор: BS-200 и CL-900i — ФИО кириллицей, пол, дату рождения, тип
пробы и тесты; BC-20, BC-5300, BC-780 — ФИО латиницей, пол, дату рождения и режим
(BC-20 — только CBC); XN-350 — ФИО латиницей, пол, дату рождения и тесты;
AutoLumo A1000 — только тесты (имени в его форме нет; на «заказов нет» он ждёт
свои 9 секунд, как раньше). CA-660 и cobas c 311 / e 411 заказов не получают.

В журнале: «Прибор спрашивает пробу … — Easy-Med: тестов N; заказ передан прибору»
или «… — заказов нет: <причина>». Имени пациента в журнале нет.
```

- [ ] **Шаг 2. `package/CLAUDE.md`**, раздел «Как разбираться», пункт 4 «Журнал»: после перечня важных строк дописать предложение: `С двусторонней связью (Easy-Med 3.33.0+): «Прибор спрашивает пробу … — Easy-Med: тестов N» / «— заказов нет: <причина>» (причина — словами: не оплачено, короткий номер, в Easy-Med выключено «Отдавать заказы прибору», Easy-Med старый…).` Строк о файлах результатов не трогать.

- [ ] **Шаг 3. Шапка `src/replies.js`** — после строки «Семьи:» … в абзац `autobio` дописать: `Ответ на вопросы о пробе (QRY, ORM) с 3.33.0 собирает orders/*.js (LIS_TWO_WAY_V1); здесь — «заказов нет» на случай, когда Easy-Med не ответил.`

- [ ] **Шаг 4.** `node --test tests/package-files.test.js tests/launchers.test.js` — PASS (если тест пакета перечисляет файлы `src\` поимённо и падает на новых `src/orders/*.js`, `src/astm/send.js` — добавить их в его список и сказать об этом в отчёте).

- [ ] **Шаг 5. Коммит** (названные файлы): `LIS_TWO_WAY_V1: README и CLAUDE.md пакета — как включить вопрос прибора и что писать в журнале`.

---

## Часть C — вместе, проверка, отчёт

### Задача C1: сквозная проверка с настоящим Easy-Med

**Файлы:** создать `C:\Users\user\Desktop\new lis\tests\e2e-two-way.test.js`.

- [ ] **Шаг 1. Тест.** Стенд Easy-Med (`tests/helpers/bench.mjs`) поднимает настоящий приём Easy-Med на свежей базе; `EASYMED_ROOT` указывает на рабочее дерево ветки `feat/lis-two-way` (там миграция 305 и ответ на ZQO). Пациент стенда по умолчанию — выдуманный «Тестов Анализатор».

```js
// LIS_TWO_WAY_V1 — сквозная проверка: поддельный прибор → настоящий переадресатор →
// настоящий Easy-Med (EASYMED_ROOT — дерево ветки feat/lis-two-way) на свежей базе.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { getAnalyzer } from '../src/analyzers.js';
import { startStation } from '../src/station.js';
import { waitFor } from './helpers/wait.js';
import { haveEasymed, addFound, EASYMED_ROOT, EASYMED_VERSION } from './helpers/easymed-build.js';
import { xnDuplex } from './helpers/astm-duplex.js';
import { analyzerClient } from './helpers/analyzer-client.js';
import { frame } from '../src/mllp.js';
import * as afx from './helpers/astm-fixtures.js';
import * as fx from './helpers/fixtures.js';

const twoWay = haveEasymed && fs.existsSync(path.join(EASYMED_ROOT, 'server/lis/orders.js'));
const skip = !twoWay && 'нет сборки Easy-Med с двусторонней связью (server/lis/orders.js)';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'newlis-tw-')); made.push(d); return d; };
const sentCount = (s) => fs.readdirSync(s.queue.dirs.sent).filter((f) => f.endsWith('.hl7')).length;
const label8 = (order) => String(order.id).padStart(8, '0');

async function withBench(name, fn) {
  const { createBench } = await import('./helpers/bench.mjs');
  const ctx = { bench: null, lisPort: await freePort(), stations: [] };
  const benchLog = [];
  try {
    ctx.bench = await createBench({ name, dir: tmp(), lisPort: ctx.lisPort, log: (m) => benchLog.push(m) });
    await ctx.bench.start();
    await fn(ctx);
  } catch (e) {
    console.log(`Easy-Med ${EASYMED_VERSION}:\n` + benchLog.slice(-30).join('\n'));
    for (const s of ctx.stations) console.log(`--- станция ${s.key}:\n` + s.log.slice(-20).join('\n'));
    throw e;
  } finally {
    for (const s of ctx.stations) await s.close();
    if (ctx.bench) await ctx.bench.close();
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  }
}
async function station(ctx, key, cfg) {
  const log = [];
  const s = await startStation({ analyzer: getAnalyzer(key), cfg: { easymedHost: '127.0.0.1', easymedPort: ctx.lisPort, ...cfg },
    dataDir: path.join(tmp(), key), log: (m) => log.push(m), deliverEveryMs: 200 });
  Object.assign(s, { key, log });
  ctx.stations.push(s);
  return s;
}

test('XN-350 ↔ Easy-Med: выключено — «заказа нет»; включено — пациент и подтверждённые тесты', { skip }, async () => {
  await withBench('e2e-xn-two-way', async (ctx) => {
    const panel = ctx.bench.makePanel('ОАК XN (тест)', [['WBC', '10^9/л', 4, 10], ['HGB', 'г/л', 120, 160]]);
    const order = ctx.bench.order(panel.serviceId);
    const port = await freePort();
    const s = await station(ctx, 'xn-350', { link: 'listen', listenPort: port });
    const xn = await xnDuplex(port);
    try {
      await xn.send(afx.xn350({ sample: '00000999' }));   // первая проба — прибор появился в «Найдены в сети»
      await waitFor(() => sentCount(s) >= 1, { timeoutMs: 10000 });
      const dev = ctx.bench.devices().find((d) => d.screen === 'found');
      await addFound(ctx.bench, dev.id, { name: 'XN-350' });
      ctx.bench.confirmCodes(panel.panelId, dev.id, { WBC: 'WBC', HGB: 'HGB' }, { strict: false });
      const ask = `H|\\^&|||XN-350^00-99^99999^^^^AB123456||||||||E1394-97\rQ|1|^^${label8(order).padStart(22)}^M||||18991230000000||||||F\rL|1|N\r`;
      await xn.send(ask);
      const off = await xn.nextHostMessage();
      assert.match(off, /\rO\|1\|[^\r]*\|Y\r/, 'выключатель выключен — заказа нет');
      ctx.bench.db.prepare('UPDATE lab_devices SET orders_out = 1 WHERE id = ?').run(dev.id);
      await xn.send(ask);
      const on = await xn.nextHostMessage();
      assert.match(on, /\rP\|1\|\|\|\|Testov\^Analizator\^\|\|19900101\|M\r/);
      assert.match(on, /\|\|\^\^\^\^WBC\\\^\^\^\^HGB\|/);
      assert.match(on, /\|Q\r/);
      const note = JSON.parse(ctx.bench.db.prepare('SELECT last_query_note FROM lab_devices WHERE id = ?').get(dev.id).last_query_note);
      assert.deepEqual([note.mode, note.number, note.tests], ['ONE', label8(order), 2]);
      assert.ok(s.log.some((l) => /Easy-Med: тестов 2; заказ передан прибору/.test(l)), s.log.join('\n'));
    } finally { xn.destroy(); }
  });
});

test('BS-200 ↔ Easy-Med: вопрос о пробе — QCK OK и DSR с подтверждёнными тестами', { skip }, async () => {
  await withBench('e2e-bs200-two-way', async (ctx) => {
    const panel = ctx.bench.makePanel('Глюкоза (тест)', [['Глюкоза', 'ммоль/л', 3.9, 6.1]]);
    const order = ctx.bench.order(panel.serviceId);
    const port = await freePort();
    const s = await station(ctx, 'bs-200', { link: 'listen', listenPort: port });
    const an = await analyzerClient(port, { decode: (b) => new TextDecoder('windows-1251').decode(b) });
    try {
      await an.send(frame(fx.encode1251(fx.bs200Oru({ barcode: 'LAB-000999' }))));
      await waitFor(() => sentCount(s) >= 1, { timeoutMs: 10000 });
      const dev = ctx.bench.devices().find((d) => d.screen === 'found');
      await addFound(ctx.bench, dev.id, { name: 'BS-200' });
      ctx.bench.confirmCodes(panel.panelId, dev.id, { GLU: 'Глюкоза' }, { strict: false });
      ctx.bench.db.prepare('UPDATE lab_devices SET orders_out = 1 WHERE id = ?').run(dev.id);
      assert.match(await an.send(fx.bs200Query({ id: '18', barcode: label8(order) })), /QAK\|SR\|OK\|/);
      const dsr = await an.nextReply(8000);
      assert.match(dsr, /\rDSP\|3\|\|Тестов Анализатор\|\|\|\r/);
      assert.match(dsr, /\rDSP\|29\|\|GLU\^\^\^\|\|\|\rDSC\|\|\r$/);
    } finally { an.destroy(); }
  });
});
```

- [ ] **Шаг 2. Запуск.** Из `C:\Users\user\Desktop\new lis`:
  ```
  EASYMED_ROOT="C:/Users/user/Desktop/implementation workflow/easymed.symptex" node --test tests/e2e-two-way.test.js
  ```
  Ожидается: 2 теста PASS, не SKIP (если SKIP — `EASYMED_ROOT` не тот). Если стенд не находит прибор в «Найдены в сети» — посмотреть `ctx.bench.devices()` в выводе и поправить ожидание (имя `sending_app` у BS-200 — `Mindray`, у XN — `XN-350`); правила приёма не менять.

- [ ] **Шаг 3.** Без `EASYMED_ROOT` тест должен пропускаться (старые сборки клиники без `orders.js`): `node --test tests/e2e-two-way.test.js` → `ℹ skipped 2`.

- [ ] **Шаг 4. Коммит** (переадресатор): `LIS_TWO_WAY_V1: сквозная проверка XN-350 и BS-200 с настоящим Easy-Med`.

### Задача C2: уточнения в спецификацию

**Файлы:** изменить `docs/specs/2026-12-23-lis-two-way-design.md` (Easy-Med).

- [ ] **Шаг 1.** Добавить в конец раздел «## 11. Уточнения плана (2026-12-23)»:
  - коды причин `stale` (номер старого или закрытого заказа) и `other` (заказ не в работе лаборатории) — к списку 2.5;
  - причины переадресателя для журнала: `easymed_old` (Easy-Med до 3.33.0 — час не спрашивать), `easymed_error`, `easymed_timeout`, `easymed_down`, `no_number`;
  - A1000: форма ответа — та, что разобрал его декодер 2026-10-05 (DSP-1 штрихкод, DSP-5 число тестов, пары «код, разведение»); имени в ней нет; «заказов нет» — молчание (без DSP декодер падает);
  - BC: OBX 08001 «O», 08002 «W» — проверить на приборе; PID-3 пуст;
  - XN: номер в ответе — в O-2 (как спросили), тип отчёта O-26 `Q` / `Y`; проверить на приборе вместе с вопросами раздела 10;
  - BS-200: DSP-22 (Sample ID прибора) пуст; группа «новые» — по учёту `lab_device_orders_sent`;
  - не входят: CA-660, cobas c 311 / e 411 (вопрос не записан), BS-240 (сначала проверить его результаты через переадресатор: штрихкод в OBR-2);
  - Easy-Med до 3.33.0 кладёт первый вопрос в лоток как «неизвестный тип» — раз в час на прибор, пока Easy-Med не обновят.
- [ ] **Шаг 2.** Проверка на личные данные (`git diff` — нет имён людей, телефонов, дат рождения, названий клиник, номеров с этикеток клиники).
- [ ] **Шаг 3. Коммит** (Easy-Med): `LIS_TWO_WAY_V1: спецификация — уточнения по плану (A1000, BC, XN, причины, что не входит)`.

### Задача C3: полные наборы тестов

- [ ] **Шаг 1. Easy-Med.** Из корня `easymed.symptex`: `node --experimental-vm-modules --test --test-concurrency=4 2>&1 | tail -15` — строка `ℹ fail 0`. Известная нестабильность — тест ретранслятора e2e (память `easymed-lis-panel-prefill`): упал — перезапустить его одного; упал снова — разбирать.
- [ ] **Шаг 2. Переадресатор.** Из корня `new lis`: `node --test --test-concurrency=4 2>&1 | tail -15` — `ℹ fail 0`.
- [ ] **Шаг 3.** Пока идёт набор, дерево не править.

### Задача C4: проверка опровержением

Каждое правило должно ловиться тестом. Поправить вручную (инструментом Edit), запустить названный тест, убедиться, что он ПАДАЕТ, вернуть правку тем же Edit (никаких `git restore`/`checkout`), запустить снова — PASS:
- [ ] `server/lis/orders.js`: убрать проверку `orders_out` → падает `orders.test.js` («выключатель выключен»).
- [ ] `server/lis/orders-day.js`: убрать пропуск проб с результатами → падает `orders-day.test.js`.
- [ ] `server/lis/orders.js`: записать в `last_query_note` поле `name: w.patient.full_name` → падает «журнал без имени».
- [ ] `src/station.js`: отправлять второй DSR без `waitAck` → падает «следующий DSR только после ACK^Q03».
- [ ] `src/station.js`: не проверять `astmReceiver.session` в `pump` → падает тест XN (ответ во время сеанса прибора).

### Задача C5: независимый обзор

- [ ] Отдельный агент-рецензент (без этой переписки) получает: спецификацию, этот план, `git diff v3.32.0..feat/lis-two-way` Easy-Med и `git diff master..feat/two-way` переадресателя. Задача — найти ошибки: имя пациента вне ответа прибору, ответ прибору раньше записи на диск, вопрос, который заводит прибор в Easy-Med, гонки ответа и сеанса прибора, Node 16 в `src\`. Находки — проверить и исправить; каждое исправление — с тестом и своим коммитом.

### Задача C6: выкладка ветки (без тега)

- [ ] **Шаг 1.** Easy-Med, перед отправкой: проверка всех неотправленных коммитов и их сообщений — нет настоящих имён, номеров +998, дат рождения, названий клиник («MDS», «Novo Medics», «Corel»), серийного номера XN из файлов клиники и номеров с этикеток клиники: `git log origin/feat/lis-two-way..feat/lis-two-way -p | grep -nE '\+998|MDS|Novo|Corel|BV3|9000002[0-9]'` — пусто, кроме строки этой самой инструкции в плане (номера `90000100`/`90000101` из тестов — выдуманные).
- [ ] **Шаг 2.** :8000 (easymed.local) — сначала обновить его на эту ветку (fetch + ff-only, копия базы до перезапуска, остановка только своего процесса по проверенному PID) и открыть «Анализаторы» → прибор: флажок «Отдавать заказы прибору» и строка «Вопросов от прибора ещё не было».
- [ ] **Шаг 3.** `git push origin feat/lis-two-way`. `main` не трогать. Тег 3.33.0 — только по слову владельца.
- [ ] **Шаг 4.** Переадресатор: ветка `feat/two-way` остаётся неслитой (удалённого репозитория нет); пакет для клиник — только при выпуске.

### Задача C7: память и отчёт владельцу

- [ ] Обновить память `easymed-lis-two-way.md`: коммиты, что сделано, что проверить на месте (раздел 10 и C2), что не входит.
- [ ] Отчёт владельцу простыми словами: что теперь умеет Easy-Med и переадресатор; что включить и в каком порядке; что до выпуска на XN «Realtime Host Order» лучше держать выключенным; что BS-240, CA-660 и Roche — позже; что нужно слово на выпуск 3.33.0.
