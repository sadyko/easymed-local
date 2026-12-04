// STAFF_HOURS_V1 (ревью шагов 1–10) — СООБЩЕНИЯ ПРОВЕРКИ ГРАФИКА НА ЯЗЫКЕ ЭКРАНА.
//
// Проверки staff-hours-format.js зовут и сервер (staff_hours_*), и экран. Каждое их
// сообщение — ключ словаря i18n-strings.js (ru / uz / en, uz и en без кириллицы); «Пт: …»
// — шаблон '{day}: {problem}', где и день, и причина — сами ключи словаря. Переводится оно
// двумя путями: отказ сервера — слоем запросов (shared/server-messages.js → tr), проверка в
// браузере — problemText(problem, tr).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.localStorage.setItem('admin.lang', 'ru');
globalThis.document = { documentElement: { lang: 'ru' } };
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } };
globalThis.window = { dispatchEvent() {}, addEventListener() {} };
if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { languages: ['ru'], language: 'ru' }, configurable: true });
const { tr, setLang } = await import('../i18n.js');
const { STRINGS } = await import('../i18n-strings.js');
const { rememberServerMessage, _resetServerMessages } = await import('../../shared/server-messages.js');
const F = await import('../../shared/staff-hours-format.js');

const CYR = /[Ѐ-ӿ]/;
const holes = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const STATIC = new Set(Object.values(F.STAFF_HOURS_PROBLEMS));
const TEMPLATES = new Set(Object.values(F.WEEK_PROBLEM_TEMPLATES));

test('каждое сообщение проверок и каждый шаблон — статья словаря ru / uz / en с теми же дырками', () => {
  assert.ok(STATIC.size >= 14, 'список сообщений проверок');
  const bad = [];
  for (const s of [...STATIC, ...TEMPLATES, ...Object.values(F.WEEK_LABELS)]) {
    const e = STRINGS[s];
    if (!e || !e.ru || !e.uz || !e.en) { bad.push(s + ' — нет статьи'); continue; }
    for (const l of ['uz', 'en']) {
      if (CYR.test(e[l])) bad.push(`${s} — кириллица [${l}]`);
      if (holes(e[l]) !== holes(s)) bad.push(`${s} — дырки [${l}]`);
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(F.STAFF_HOURS_PROBLEMS.tooLong.includes(String(F.MAX_EXCEPTION_DAYS)), 'число дней в сообщении — то же, что в проверке');
});

test('проверки отдают только эти сообщения: день, неделя, исключение — на сотнях форм', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const T = ['00:00', '08:00', '09:00', '13:00', '14:00', '18:00', '20:00', '23:59', '', null, 'x', '24:00', '09:00:00', undefined, '7:5'];
  const day = () => {
    const shape = pick(['obj', 'obj', 'obj', 'null', 'num', 'arr', 'str']);
    if (shape === 'null') return null;
    if (shape === 'num') return 5;
    if (shape === 'arr') return ['09:00', '18:00'];
    if (shape === 'str') return '09:00-18:00';
    const e = {};
    if (rnd() < 0.5) e.enabled = pick([true, false, 1, 0]); else if (rnd() < 0.5) e.on = pick([true, false]);
    if (rnd() < 0.9) e.from = pick(T);
    if (rnd() < 0.9) e.to = pick(T);
    if (rnd() < 0.4) e.overnight = pick([true, false]);
    if (rnd() < 0.5) { e.lunchEnabled = pick([true, false]); e.lunchFrom = pick(T); e.lunchTo = pick(T); }
    return e;
  };
  const keys = [...F.WEEK_KEYS, 'monday', 'extra'];
  let seen = 0;
  for (let i = 0; i < 3000; i++) {
    const d = day();
    const p = F.dayEntryProblem(d);
    if (p != null) { assert.ok(STATIC.has(p), 'dayEntryProblem: ' + p); seen++; }
    const week = Object.fromEntries(keys.filter(() => rnd() < 0.3).map((k) => [k, day()]));
    const raw = pick([week, JSON.stringify(week), '[]', '{not json', '', null]);
    const w = F.weekProblemOf(raw);
    if (w != null) {
      seen++;
      assert.ok(TEMPLATES.has(w.template) || STATIC.has(w.template), 'weekProblemOf: ' + w.template);
      if (w.template === F.WEEK_PROBLEM_TEMPLATES.dayPrefix) {
        assert.ok(Object.values(F.WEEK_LABELS).includes(w.params.day), 'день — подпись словаря: ' + w.params.day);
        assert.ok(STATIC.has(w.params.problem), 'причина — ключ словаря: ' + w.params.problem);
      }
      assert.equal(F.weekProblem(raw), F.problemText(w), 'weekProblem — та же фраза по-русски');
    }
    const x = { kind: pick(['vacation', 'sick', 'day_off', 'hours', 'trip', undefined]),
      date_from: pick(['2026-12-01', '2026-02-30', '2026-13-45', '', 'вчера', '2026-12-10']),
      date_to: pick(['2026-12-01', '2027-12-31', '2026-11-31', '2026-12-10', null]),
      hours: pick([undefined, d, JSON.stringify(d), '{}', '[]']) };
    const xp = F.exceptionProblem(pick([x, x, x, null, 'x']));
    if (xp != null) { assert.ok(STATIC.has(xp), 'exceptionProblem: ' + xp); seen++; }
  }
  assert.ok(seen > 1000, 'отказов на проверку — ' + seen);
});

const FRI = { fri: { enabled: true, from: '18:00', to: '09:00' } };
const REVERSED = 'Конец смены раньше начала — отметьте «Ночная смена», если смена кончается на следующий день.';

test('браузер: problemText переводит и день, и причину на языке экрана', () => {
  const p = F.weekProblemOf(FRI);
  assert.deepEqual(p, { template: '{day}: {problem}', params: { day: 'Пт', problem: REVERSED } });
  setLang('ru');
  assert.equal(F.problemText(p, tr), 'Пт: ' + REVERSED);
  setLang('uz');
  assert.equal(F.problemText(p, tr), STRINGS['Пт'].uz + ': ' + STRINGS[REVERSED].uz);
  assert.equal(F.problemText(F.dayEntryProblem({ enabled: true, from: 'x' }), tr), STRINGS['Укажите время в виде ЧЧ:ММ, например 09:00.'].uz);
  setLang('en');
  assert.equal(F.problemText(p, tr), 'Fr: ' + STRINGS[REVERSED].en);
  assert.equal(F.problemText(null, tr), null);
  setLang('ru');
});

test('сервер: отказ «Пт: …» с шаблоном переводится слоем запросов (tr готовой фразы)', () => {
  _resetServerMessages();
  const p = F.weekProblemOf(FRI);
  rememberServerMessage({ code: 'bad_request', message: F.weekProblem(FRI), template: p.template, params: p.params });
  setLang('uz');
  assert.equal(tr(F.weekProblem(FRI)), STRINGS['Пт'].uz + ': ' + STRINGS[REVERSED].uz);
  setLang('en');
  assert.equal(tr(F.weekProblem(FRI)), 'Fr: ' + STRINGS[REVERSED].en);
  setLang('ru');
  _resetServerMessages();
});

// STAFF_HOURS_V1 (шаг 16) — ВСЕ СЛОВА «РАБОЧИХ ЧАСОВ» НА ТРЁХ ЯЗЫКАХ.
//
// i18n-coverage.test.mjs ходит только по public/js/admin, а слова дня графика («Выходной»,
// «Сутки», «Отпуск», «Пн») живут в shared/staff-hours-format.js — их же рисуют экран, карточка
// сотрудника и шапка колонки календаря записи. Здесь каждый русский литерал модулей «Рабочих
// часов» — статья словаря ru / uz / en без кириллицы в uz и en; подписи пункта меню
// заведующего (#my-staff-hours) — на трёх языках.
// Ревью 3: прежний разбор /'((?:[^'\\n]|\.)*)'/ внутри литерала регулярки исключал БУКВУ n
// (а не перевод строки) — литерал с '{n}', '{name}', '{kind}' не проверялся вовсе. LITERAL —
// одинарные и двойные кавычки и шаблоны без ${…}; «\'» внутри — кавычка; хвост « // …» строки
// (комментарий) отрезается.
const LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
const literalsOf = (src) => [...src.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s\/\/\s.*$/, '')).join('\n')
  .matchAll(LITERAL)].map((m) => (m[1] ?? m[2] ?? m[3]).replace(/\\'/g, "'").replace(/\\"/g, '"')).filter((s) => !s.includes('${'));

test('разбор литералов видит строки с буквой n и с дырками', () => {
  const got = literalsOf("trf('Выбрано: {n}', { n }); tr(\"Сотрудник\"); x = `Неделя: {n}`; y = 'it\\'s'; // 'в комментарии'");
  assert.deepEqual(got, ['Выбрано: {n}', 'Сотрудник', 'Неделя: {n}', "it's"]);
});

test('каждый русский литерал модулей «Рабочих часов» — статья словаря; подпись пункта меню — на трёх языках', async () => {
  const fs = await import('node:fs');
  const files = ['../../shared/staff-hours-format.js', '../views/staff-hours.js', '../views/staff-hours-day.js', '../views/staff-hours-logic.js'];
  const bad = [];
  let seen = 0;
  for (const f of files) {
    for (const s of literalsOf(fs.readFileSync(new URL(f, import.meta.url), 'utf8'))) {
      if (!CYR.test(s)) continue;
      seen++;
      const e = STRINGS[s] || STRINGS[s.trim()];
      if (!e || !e.uz || !e.en) { bad.push(f + ': нет статьи: ' + s); continue; }
      for (const l of ['uz', 'en']) if (CYR.test(e[l])) bad.push(`${f}: кириллица [${l}]: ${s}`);
    }
  }
  assert.ok(seen > 100, 'разбор литералов сломан: ' + seen);
  for (const s of [...Object.values(F.EXCEPTION_LABELS), F.dayLabel({ enabled: false }), F.dayLabel({ enabled: true, from: '08:00', to: '08:00', overnight: true })]) {
    const e = STRINGS[s];
    if (!e || !e.uz || !e.en || CYR.test(e.uz + e.en)) bad.push('подпись дня / исключения: ' + s);
  }
  assert.deepEqual(bad, []);

  const { t } = await import('../i18n.js');
  const label = {};
  for (const l of ['ru', 'uz', 'en']) { setLang(l); label[l] = t('sidebar.nav.my-staff-hours', null); }
  setLang('ru');
  assert.deepEqual(label, { ru: 'Рабочие часы', uz: 'Ish soatlari', en: 'Working hours' });
});
