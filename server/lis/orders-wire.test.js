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
