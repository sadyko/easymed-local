// TELEGRAM_BOT_V1 — какие документы есть у пациента и как собрать каждый.
//
// Пациент опознаётся ТОЛЬКО по номеру телефона, который подтвердил сам
// Telegram, и получает документы ВСЕХ пациентов, записанных на этот номер
// (решение принято осознанно: один номер на семью — обычное дело в клинике).
// Поэтому связка хранит телефон, а не patient_id: пациенты подбираются заново
// на каждый запрос, и новый член семьи попадает в выдачу без синхронизации.
//
// Сопоставление номеров делает crm-phone-match.js — ТОТ ЖЕ модуль, которым
// call-центр ищет пациента по телефону. Иначе два места начали бы считать
// «тот же номер» по-разному, и пациент, найденный оператором, был бы не найден
// ботом (или наоборот, что хуже).

import { digitsOf, uzLocalDigits, phoneLikePattern, MIN_PHONE_DIGITS } from '../../../public/js/admin/views/crm-phone-match.js';
// LAB_PANEL_IS_TRUTH_V1 — бот собирает бланк ТЕМИ ЖЕ правилами, что экранные
// печати: показатели берутся из панели услуги (по имени, остальные по
// порядку), нормы и фазы — из справочника на момент отправки. Раньше бот
// печатал только то, что было сохранено в строке результата, и нормы,
// заведённые после сдачи анализа, до пациента не доходили.
import { matchResultsToAnalytes, labRefText, namedRangeCell, labFlagCell, labPosFor, ageYears,
         labAccession, labIssueDates, labMaxDate }
    from '../../../public/js/admin/views/lab-doc.js';
// TG_LAB_MATRIX_V1 (3.23.0) — посев (панель-таблица) уходит в бот таблицей, а
// значение прибора — с тем же округлением, что на бумаге (LAB_ROUND_V1).
import { matrixGroupPart } from '../../../public/js/shared/lab-matrix.js';
import { labShownValue, labRoundOn } from '../../../public/js/shared/lab-round.js';
import { labSignerData } from '../../../public/js/shared/lab-signer-data.js';   // TG_LAB_BATCH_V1 — подпись, как на стойке
import { labDocs, labRef, labRefIds } from './lab-docs.js';   // TG_LAB_BATCH_V1 — подтверждённые вместе — один документ

export { digitsOf };

// Пациенты, записанные на этот номер.
//
// Сравнение по цифрам: в базе телефон лежит форматированным («+998 90 961 00 04»),
// а Telegram присылает «998909610004». Короткие огрызки не ищем — иначе
// «совпадёт» половина картотеки.
//
// Отбор двухступенчатый, как в CRM, и это не украшение: в этой базе почти
// 70 000 пациентов с телефонами. Тянуть их всех в JS на каждое сообщение бота
// нельзя, поэтому грубый отсев делает SQLite по LIKE-шаблону `%9%0%9%…`
// (разделители между цифрами он пропускает), а точную проверку «цифры идут
// ПОДРЯД» — уже JS на десятке оставшихся строк.
export function findPatientsByPhone(db, rawPhone, limit = 20) {
  const d = digitsOf(rawPhone);
  if (d.length < MIN_PHONE_DIGITS) return [];
  const local = uzLocalDigits(d);

  // Архивные карточки (active = 0) НЕ отсеиваются, и это осознанно: снятие
  // отметки «активен» — административное решение о том, лечится ли человек
  // сейчас, а не о том, чьи это результаты. Пациент с закрытой карточкой
  // всё равно вправе получить свой прошлый анализ. Активные идут первыми.
  const rows = db.prepare(
    `SELECT id, full_name, mrn, phone, date_of_birth, gender, active
       FROM patients
      WHERE phone <> '' AND (phone LIKE ? OR phone LIKE ?)
      ORDER BY (active = 1) DESC, id DESC
      LIMIT 200`).all(phoneLikePattern(local), phoneLikePattern(d));

  return rows.filter((r) => {
    const sf = digitsOf(r.phone);
    return sf && (sf.includes(local) || sf.includes(d));
  }).slice(0, limit);
}


// Положение результата на шкале «норма» — для индикаторной полоски в бланке.

const ruDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? String(iso).slice(0, 10) : d.toLocaleDateString('ru-RU');
};

// Возраст/пол/номер карты в шапку бланка.
function patientHead(p) {
  return {
    patientName: p.full_name || '',
    mrn: p.mrn || String(p.id),
    dob: p.date_of_birth ? ruDate(p.date_of_birth) : '',
    sex: p.gender === 'male' ? 'Мужской' : p.gender === 'female' ? 'Женский' : '',
  };
}

// ---------------------------------------------------------------------------
// Каталог документов пациента
// ---------------------------------------------------------------------------
//
// `kinds` — разрешённые администратором виды (telegram_settings.doc_kinds).
// Каждая запись несёт `ref` вида 'lab:25' — он же ложится в telegram_deliveries
// и служит ключом «этот документ уже отправляли».
export function listDocuments(db, patientId, kinds = ['lab', 'conclusion', 'diag', 'invoice', 'file']) {
  const allow = new Set(kinds);
  const out = [];

  // Анализы: у лаборатории НЕТ строки в visit_documents (результат выводится из
  // lab_results — см. комментарий в laboratory.js), поэтому собираем сами.
  // TG_LAB_BATCH_V1 — единица выдачи — ДОКУМЕНТ анализов (lab-docs.js): готовый
  // заказ — один, подтверждённые порознь — каждый свой. Было — по строке на анализ.
  // 'labo:<анализ>' — «документ, где сейчас этот анализ»: все номера в кнопку не
  // поместились бы (callback_data — 64 байта), а заказ с тех пор мог стать готовым.
  if (allow.has('lab')) {
    for (const d of labDocs(db, { patientId })) {
      const n = d.orderIds.length;
      out.push({ kind: 'lab', ref: n === 1 ? d.ref : 'labo:' + d.orderIds[0],
        title: d.names.join(', '), date: d.readyAt, count: n });
    }
  }

  // Заключения и протоколы: подписанный снимок уже лежит в visit_documents.body
  // — тот же JSON, которым рисует «Архив документов».
  const docTypes = [];
  if (allow.has('conclusion')) docTypes.push('protocol', 'conclusion');
  if (allow.has('diag')) docTypes.push('diag');
  if (docTypes.length) {
    const q = docTypes.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT id, title, doc_type, created_at FROM visit_documents
        WHERE patient_id = ? AND body IS NOT NULL AND body <> '' AND doc_type IN (${q}) AND voided_at IS NULL
        ORDER BY created_at DESC`).all(patientId, ...docTypes);
    for (const r of rows) {
      out.push({ kind: r.doc_type === 'diag' ? 'diag' : 'conclusion',
        ref: `doc:${r.id}`, title: r.title || 'Заключение', date: r.created_at });
    }
  }

  // Загруженные файлы отдаются как есть — их не надо рендерить.
  if (allow.has('file')) {
    const rows = db.prepare(
      `SELECT id, title, file_name, created_at FROM visit_documents
        WHERE patient_id = ? AND file_path IS NOT NULL AND file_path <> '' AND voided_at IS NULL
        ORDER BY created_at DESC`).all(patientId);
    for (const r of rows) {
      out.push({ kind: 'file', ref: `file:${r.id}`,
        title: r.title || r.file_name || 'Файл', date: r.created_at });
    }
  }

  // Счета — только по запросу: автоматическая рассылка счетов отключена в
  // push-конвейере, здесь они появляются, потому что пациент сам открыл раздел.
  if (allow.has('invoice')) {
    const rows = db.prepare(
      `SELECT id, invoice_number, total_amount, status, created_at FROM invoices
        WHERE patient_id = ? ORDER BY created_at DESC LIMIT 20`).all(patientId);
    for (const r of rows) {
      out.push({ kind: 'invoice', ref: `invoice:${r.id}`,
        title: 'Счёт ' + (r.invoice_number || '№' + r.id), date: r.created_at });
    }
  }

  out.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  return out;
}

// ---------------------------------------------------------------------------
// Сборка одного документа
// ---------------------------------------------------------------------------
//
// Возвращает либо {mode:'pdf', type, data, title, idLine} — тогда render.js
// собирает PDF тем же кодом, что и кнопка «Печать», либо
// {mode:'file', path, name} для загруженного файла, который надо просто
// переслать.
export function buildDocument(db, ref, patientId) {
  const [kind, idRaw] = String(ref || '').split(':');
  const id = Number(idRaw);
  const several = kind === 'labs';   // TG_LAB_BATCH_V1 — 'labs:25,26,27'
  if (!kind || (!several && (!Number.isInteger(id) || id <= 0))) return null;

  const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId);
  if (!patient) return null;

  if (several) return buildLabSet(db, labRefIds(ref), patient);
  if (kind === 'labo') {
    const doc = labDocs(db, { patientId: patient.id }).find((d) => d.orderIds.includes(id));
    return doc ? buildLabSet(db, doc.orderIds, patient, doc.complete) : null;
  }
  if (kind === 'lab') return buildLabSet(db, [id], patient);
  if (kind === 'doc') return buildSigned(db, id, patient);
  if (kind === 'file') return buildFile(db, id, patient);
  if (kind === 'invoice') return buildInvoice(db, id, patient);
  return null;
}

// TG_LAB_BATCH_V1 — один документ на несколько анализов: у каждого своя таблица
// со своим номером, как у «Бланка» лаборатории и печати в карте пациента.
// Один анализ — документ прежний (имя услуги, номер заявки в шапке).
// Хоть один анализ не собрался (чужой, снова открыт на правку) — документа нет:
// молча выдать неполный набор хуже, чем не выдать.
function buildLabSet(db, ids, patient, complete = null) {
  if (!ids.length || new Set(ids).size !== ids.length) return null;
  const parts = ids.map((id) => labPart(db, id, patient));
  if (parts.some((p) => !p)) return null;
  const one = parts.length === 1 ? parts[0] : null;
  const rows = parts.flatMap((p) => p.rows);
  // LAB_SHEET_HEAD_V1 — шапка та же, что в лаборатории и карте: «Заявка
  // LAB-xxxxxx» (раньше бот печатал голый номер без префикса), «Приём» —
  // забор или день визита, «Выдан» — проверка или последний ввод. Пациент
  // в Telegram получает ТОТ ЖЕ документ, что и на стойке. Номер заявки — только
  // у одного анализа: общего номера у нескольких нет.
  const { dateIn, dateOut, confirmedAt } = labIssueDates({   // LAB_CONFIRMED_TIME_V1 — и время подтверждения
    visitDate: parts[0].head.visit_date,
    collectedAt: parts.map((p) => p.head.sample_collected_at).filter(Boolean).sort()[0] || null,
    verifiedAt: labMaxDate(rows, 'verified_at'),
    lastEnteredAt: labMaxDate(rows, 'entered_at'),
  });
  const signers = [...new Set(rows.map((r) => r.verified_by).filter((v) => v != null))]
    .map((id) => (db.prepare('SELECT full_name FROM users WHERE id = ?').get(id) || {}).full_name || '');
  const ready = complete != null ? complete
    : !one && labDocs(db, { patientId: patient.id }).some((d) => d.complete && d.ref === labRef(ids));
  return {
    mode: 'pdf', type: 'lab',
    ref: labRef(ids),
    title: one ? one.head.service_name : 'Результаты анализов',
    idLine: one ? labAccession(ids[0]) : '',
    ...(one ? {} : { fileTag: dateOut || '', names: parts.map((p) => p.head.service_name), complete: ready }),
    data: {
      ...patientHead(patient),
      requestNo: one ? labAccession(ids[0]) : '',
      dateIn,
      dateOut,
      confirmedAt,   // LAB_CONFIRMED_TIME_V1
      ...labSignerData(signers),   // PRINT_PERFORMER_V1
      groups: parts.map((p) => p.group),
    },
  };
}

// Один анализ: строка заказа, его подтверждённые показатели и таблица бланка.
function labPart(db, vsid, patient) {
  // Принадлежность услуги пациенту проверяем ЗАПРОСОМ, а не доверяем ссылке:
  // ref приходит из callback-кнопки Telegram, то есть снаружи.
  const head = db.prepare(
    `SELECT vs.id, vs.service_id, vs.sample_collected_at, COALESCE(s.name,'Лабораторное исследование') AS service_name,
            s.ref_low AS s_lo, s.ref_high AS s_hi, s.ref_text AS s_tx,
            v.visit_date, v.patient_id
       FROM visit_services vs
       JOIN visits v        ON v.id = vs.visit_id
       LEFT JOIN services s ON s.id = vs.service_id
      WHERE vs.id = ? AND v.patient_id = ?`).get(vsid, patient.id);
  if (!head) return null;

  const rows = db.prepare(
    `SELECT * FROM lab_results WHERE visit_service_id = ? AND verified_at IS NOT NULL
      ORDER BY id`).all(vsid);
  if (!rows.length) return null;

  // Показатели панели этой услуги, в порядке sort_order.
  const panelList = head.service_id == null ? [] : db.prepare(
    `SELECT a.* FROM lab_panel_analytes a
       JOIN lab_panels p ON p.id = a.panel_id
      WHERE p.service_id = ? ORDER BY a.sort_order`).all(head.service_id);
  const byOrder = matchResultsToAnalytes(panelList, rows.map((r) => r.parameter));
  const gender = String(patient.gender || '').toLowerCase();
  const age = ageYears(patient.date_of_birth);
  const svcFallback = (head.s_lo != null || head.s_hi != null || head.s_tx)
    ? { ref_low: head.s_lo, ref_high: head.s_hi, ref_text: head.s_tx } : null;
  // TG_LAB_MATRIX_V1 — значение прибора — по настройке «Округлять результаты
  // анализаторов до 2 знаков» (doc_settings.lab_round_analyzer), как в
  // лаборатории, карте пациента и «Документах»; ручной ввод — как набран.
  let roundOn = true;
  try {
    const st = db.prepare('SELECT lab_round_analyzer FROM doc_settings WHERE id = 1').get();
    roundOn = labRoundOn(st && st.lab_round_analyzer);
  } catch { roundOn = true; }

  const tests = rows.map((r, ri) => {
    const analyte = byOrder[ri] || svcFallback;
    const named = namedRangeCell(analyte, gender, age);
    const manyRanges = named.count >= 2;
    const shown = labShownValue(r, roundOn);   // TG_LAB_MATRIX_V1
    return {
      name: (r.parameter || '').trim() || '—',
      code: '',
      value: shown == null ? '' : String(shown),
      unit: r.unit || (analyte && analyte.unit) || '',
      ref: labRefText(analyte, named.marked ? '' : gender, r.reference_range, named.texts),
      // Флаг только у числа; при двух и более диапазонах не ставится вовсе —
      // фазу цикла решает врач (те же правила, что на экранных бланках).
      flag: manyRanges ? '' : labFlagCell(r),
      pos: manyRanges ? null : labPosFor(r),
    };
  });

  // TG_LAB_MATRIX_V1 (3.23.0) — панель-таблица (бак. посев) печатается таблицей:
  // активная панель услуги и та же часть группы, что у печати в браузере
  // (shared/lab-matrix.js matrixGroupPart). Обычная, снятая с работы или
  // испорченная панель — {}: бланк списком, как прежде. Сбой чтения документ не
  // роняет — пациент получит список.
  let matrixPart = {};
  if (head.service_id != null) {
    try {
      const panel = db.prepare('SELECT kind, matrix_json FROM lab_panels WHERE service_id = ? AND active = 1').get(head.service_id);
      matrixPart = matrixGroupPart(panel, rows.map((r) => ({ parameter: r.parameter, value: r.value })));
    } catch { matrixPart = {}; }
  }

  return {
    head, rows,
    group: { title: head.service_name + ' · № ' + labAccession(vsid), tests, ...matrixPart },   // TG_LAB_MATRIX_V1
  };
}

function buildSigned(db, id, patient) {
  const row = db.prepare(
    'SELECT * FROM visit_documents WHERE id = ? AND patient_id = ? AND voided_at IS NULL').get(id, patient.id);   // V3120_FIX — отозванный документ пациенту не уходит
  if (!row || !row.body) return null;

  // body — это JSON-снимок, который положил service-workspace при подписании.
  // Ровно он же скармливается рендереру в «Архиве документов».
  let data;
  try { data = typeof row.body === 'string' ? JSON.parse(row.body) : row.body; }
  catch { return null; }
  if (!data || typeof data !== 'object') return null;

  // Режим редактора не должен попасть в выдачу пациенту: он дорисовывает
  // кнопки «+ Добавить раздел» прямо в бланк.
  delete data.__editor;

  return {
    mode: 'pdf',
    type: row.doc_type === 'diag' ? 'diag' : 'conclusion',
    title: row.title || 'Заключение',
    idLine: 'DOC-' + String(id).padStart(6, '0'),
    data: { ...patientHead(patient), ...data },
  };
}

function buildFile(db, id, patient) {
  const row = db.prepare(
    'SELECT * FROM visit_documents WHERE id = ? AND patient_id = ? AND voided_at IS NULL').get(id, patient.id);   // V3120_FIX — отозванный документ пациенту не уходит
  if (!row || !row.file_path) return null;
  return {
    mode: 'file',
    path: row.file_path,
    name: row.file_name || ('document-' + id),
    title: row.title || row.file_name || 'Файл',
  };
}

function buildInvoice(db, id, patient) {
  const inv = db.prepare(
    'SELECT * FROM invoices WHERE id = ? AND patient_id = ?').get(id, patient.id);
  if (!inv) return null;
  const items = db.prepare(
    `SELECT ii.quantity, ii.unit_price, ii.total, COALESCE(s.name, ii.description, 'Услуга') AS name
       FROM invoice_items ii LEFT JOIN services s ON s.id = ii.service_id
      WHERE ii.invoice_id = ?`).all(id);

  return {
    mode: 'pdf', type: 'invoice',
    title: 'Счёт',
    idLine: inv.invoice_number || String(id),
    data: {
      ...patientHead(patient),
      docNo: inv.invoice_number || String(id),
      date: ruDate(inv.created_at),
      items: items.map((i) => ({ name: i.name, qty: i.quantity || 1, price: i.unit_price || 0 })),
      subtotal: inv.subtotal != null ? inv.subtotal : inv.total_amount,
      total: inv.total_amount || 0,
    },
  };
}
