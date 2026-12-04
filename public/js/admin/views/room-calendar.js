// «Календарь записи» — CALENDAR_BOOKING_V1.
//
// ─── ЧТО С ЭТИМ ЭКРАНОМ БЫЛО ────────────────────────────────────────────────
//
// Он существовал с RESCAL_V2 — рейка ресурсов, сетка «день × ресурс»,
// затенение нерабочих часов, перетаскивание, цветные статусы, подсказка — и
// НИ РАЗУ, НИ В ОДНОЙ КЛИНИКЕ не показал ни одного приёма. Причина не в
// разметке: каждый его запрос просил колонки, которых нет
// (branches.name_ru, floors.branch_id, rooms.working_hours, rooms.department_id,
// users.branch_id, visits.service_id, visits.room_id), сервер отвечал
// «unknown column» (400), ответ гасился в catch — и сетка была пустой ВСЕГДА.
// Пустая сетка выглядит как «на сегодня никого не записали», поэтому ошибку
// два года никто не видел.
//
// Отсюда два правила этого файла:
//   1. НИ ОДНОГО «catch → console.warn». Не загрузилось — экран говорит, ЧТО
//      именно не загрузилось, и не притворяется пустым расписанием.
//   2. Ни одной колонки, которой нет в реестре (server/db/schema-registry.js).
//
// ─── ГДЕ ЖИВЁТ ПРАВИЛО, А ГДЕ ЭКРАН ─────────────────────────────────────────
//
// Экран НЕ ЗНАЕТ, что такое рабочий день, обед, часы клиники и занятость. Всё
// это считает один общий движок на сервере (server/services/rpc/slot-engine.js):
//
//   calendar_windows — рабочие окна пачкой на «ресурс × день» (затенение);
//   calendar_book    — записать / перенести / растянуть, с проверкой
//                      «ОДИН ПАЦИЕНТ НА ВРАЧА НА СЛОТ» (решение владельца
//                      2026-09-05) и отказом, который НАЗЫВАЕТ занятое время.
//
// Раньше то же правило считалось в браузере в трёх местах сразу, и три ответа
// расходились (разбор — в шапке slot-engine.js). Проверка, которую можно
// обойти, выключив JavaScript, запретом не является: перетаскивание карточки
// уходит в тот же calendar_book, что и сохранение в диалоге.
//
// ─── ВСЕ ЗДАНИЯ (CROSS_BRANCH_CALENDAR_V1) ──────────────────────────────────
//
// Раньше здесь стояло `.is('sync_origin', null)` — «показываем только своё
// здание», и шов был назван вслух: чужая запись приехала бы БЕЗ ВРАЧА, потому
// что SHIPPED.visits не вёз doctor_id. Теперь везёт (ссылкой по логину,
// branch-sync/journal.js), владелец выбрал «видеть и записывать в любой», и
// фильтр снят.
//
// ЧТО ЭКРАН ОБЯЗАН ГОВОРИТЬ ВСЛУХ, И ПОЧЕМУ ИМЕННО ОН. Здания обмениваются раз
// в час. Значит картинка чужого филиала — не живая, и человек, который об этом
// не знает, продаст занятое время. Поэтому:
//
//   • у чужой карточки БУКВА ЗДАНИЯ и «данные на HH:MM» — возраст той копии,
//     а не время последней синхронизации вообще;
//   • наша запись в чужое здание помечена «подтверждается», пока оттуда не
//     придёт квитанция, и слот всё это время занят у обеих сторон;
//   • не уехало — оператор читает «не подтверждено», а не «записано»;
//   • настоящее столкновение внутри часа НЕ ПРЯЧЕТСЯ: обе записи видны, поздняя
//     помечена, и рядом написано, кто считается первым.
//
// НИ ОДНО ИЗ ЭТИХ ЧЕТЫРЁХ ЗНАНИЙ ЭКРАН НЕ СЧИТАЕТ САМ. «Подтверждено» живёт в
// горизонте квитанций, «данные на» — в возрасте последнего блоба, «кто первый» —
// это правило. Всё считает сервер и отдаёт одним ответом calendar_windows.cross
// (services/rpc/calendar.js) — по той же причине, по которой окна рабочего дня
// считает slot-engine.js: вторая реализация правила в браузере разошлась бы с
// первой, и разошлась бы молча.
//
// ─── ЧЕГО ЗДЕСЬ ПОКА НЕТ ────────────────────────────────────────────────────
//
// ОСИ КАБИНЕТОВ ПО ЧУЖОМУ ЗДАНИЮ. Правило владельца: кабинеты — принадлежность
// здания, и room_id между зданиями не ездит намеренно (миграция 100). «Кабинет
// 5» соседа в нашей базе означал бы случайную местную комнату, поэтому при
// выбранном чужом филиале ось кабинетов честно говорит, что её нет.
import { supabase } from '../../supabase.js';
import { takeCalendarFocus } from './calendar-focus.js';   // CRM_LINK_ALL_V1 (ред. 2) — день записи из карточки CRM
import { h, Icon, clear, toast, initials, avColor, Avatar } from '../ui.js';
import { tr, trf, monthName } from '../i18n.js';   // I18N_COVERAGE_V1 — перевод СНАЧАЛА, подстановка ПОТОМ
import { loadPatientById } from '../data.js';
// CRM_CALENDAR_MIRROR_V1 — кто правит услуги записи в окне приёма.
import { hasActorRole } from '../permissions.js';
// PASTEL_IDENTITY_V1 — оттенок карточки приёма. Выбор оттенка живёт в одном
// модуле на три доски (календарь, очередь, канбан), чтобы «мятный» везде
// означал одно и то же.
import { pastelFor } from '../pastel.js?v=pastel1';
import { openServicePickerModal, forgetSlots } from './service-picker-modal.js?v=ownrep4';   // RESCAL_WIRE_V1 — same URL as other importers (one instance) · REPEAT_VISIT_V1 (ревью) — forgetSlots
import { registrarHeader } from './registrar-header.js?v=aurora5';   // NO_GREETING_V1 — same URL as patients.js (one instance)
import { doctorPoolFor, performerRequired, performerCandidates, soleCandidate, ROUTE_SELECT } from './doctor-pool.js?v=dp1';   // LAB_NO_DOCTOR_V1 — performerRequired вместо needsPerformer   // DIAG_ROUTE_V1 (D1) — исполнитель строки «Добавить»
// RCAL_REFERENCE_LAYOUT_V1 — счётная часть новой раскладки (мини-месяц, сколько
// дней помещается, загрузка колонки, рабочий набор оператора). Отдельным
// файлом: этот в node не загружается, а те правила надо проверять числами.
import {
    STEP_CHOICES, rowPx, pxPerMin, showsSlotLabel,
    // RCAL_MAX_COLUMNS_IMPORT_V1 — MAX_COLUMNS читается в подсказке степпера
    // «Больше дней», когда следующий день уже не помещается по колонкам; без
    // импорта это ReferenceError на отрисовке — регистратор с шестью врачами и
    // четырьмя днями видел «Календарь записи не открылся», администратор нет.
    MAX_DAYS, MAX_COLUMNS, maxDaysFor, dayStepBlock,
    monthKey, monthGrid, monthRange, countByDay,
    groupByBranch, keepsWorkingFilter, columnLoad, buildColumns,
    absenceOn,   // STAFF_HOURS_V1 (шаг 15) — отпуск / больничный / выходной врача в шапке колонки
    slotMode, MODE_LIVE_QUEUE,
    readWorkingSet, writeWorkingSet, restoreSelection,
} from './rcal-layout.js?v=rcal1';
import { EXCEPTION_LABELS } from '../../shared/staff-hours-format.js';   // STAFF_HOURS_V1 — слова причины, те же, что на экране «Рабочие часы»

const WD_KEY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const RU_WD_L = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
const RU_WD_S = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

// Полотно сетки, когда о часах не известно ничего (ни окон, ни записей у выбранных
// колонок). RCAL_TRIM_V1 (3.22.0, владелец: «remove this gray areas … not more than
// one line») — раньше это был ПОЛ полотна: сетка всегда начиналась с 08:00, и если
// все кабинеты открываются в 09:00, час до открытия рисовался штриховкой (три ряда
// при шаге 20). Теперь полотно — ровно окна и записи выбранных колонок в показанные
// дни, по шагу сетки: общей для всех колонок нерабочей полосы сверху и снизу нет,
// а неровный край окна (09:10 при шаге 20) даёт не больше одного ряда.
const CANVAS_FROM = 8 * 60;
const CANVAS_TO = 20 * 60;

// RCAL_TRIM_V1 — тип кабинета СЛОВОМ, а не ключом базы: шапка колонки показывала
// «consultation · 1 этаж». Слова — те же, что на экране «Кабинеты» (rooms-setup.js).
// Иконка вместо инициалов: «Кабинет 101» и «Кабинет 102» давали одинаковое «К1».
const ROOM_TYPE_LABEL = {
    consultation: () => tr('Консультация'),
    procedure: () => tr('Процедурная'),
    diagnostics: () => tr('Диагностика'),
    lab: () => tr('Лаборатория'),
    surgery: () => tr('Операционная'),
};
const ROOM_TYPE_ICON = { consultation: 'Stethoscope', procedure: 'Plus', diagnostics: 'Activity', lab: 'Flask', surgery: 'Pulse' };
const roomTypeLabel = (key) => (ROOM_TYPE_LABEL[key] ? ROOM_TYPE_LABEL[key]() : (key || ''));

// СТАТУСЫ — ПЯТЬ, И ЭТО ВСЕ, ЧТО МОЖЕТ БЫТЬ В БАЗЕ. visits.status несёт
// CHECK (status IN ('scheduled','confirmed','arrived','cancelled','no_show'))
// с миграции 003, и владелец назвал ровно эти пять: записан / подтверждён /
// пришёл / отменён / не пришёл. Прежняя версия экрана рисовала ещё «Заявка»,
// «Завершён» и «Запланирован» — состояния из старшей системы, которых локальная
// база принять не может физически; кнопка «Заявка» не могла сработать никогда.
const STATUS_META = {
    scheduled: { label: 'Записан',     color: 'var(--primary-600)' },
    confirmed: { label: 'Подтверждён', color: 'var(--info-700)' },
    arrived:   { label: 'Пришёл',      color: 'var(--ok-700)' },
    cancelled: { label: 'Отменён',     color: 'var(--ink-300)' },
    no_show:   { label: 'Не пришёл',   color: 'var(--warn-700)' },
};
const STATUS_ORDER = ['scheduled', 'confirmed', 'arrived', 'no_show', 'cancelled'];
// Время занимают только эти три — как и на сервере (BUSY_STATUSES).
const BUSY = ['scheduled', 'confirmed', 'arrived'];

function normStatus(s) {
    const k = String(s || '').toLowerCase();
    return STATUS_META[k] ? k : 'scheduled';
}

// Отказы calendar_book с динамикой. Склеенная фраза непереводима в принципе
// (tr() ищет строку целиком), поэтому сервер шлёт {code, params}, а экран
// переводит ШАБЛОН и подставляет значения ПОСЛЕ перевода — тот же приём, что у
// service-editor-logic.js.
const RPC_ERROR_TEMPLATES = {
    slot_taken: 'Это время занято: у врача {doctor} уже есть приём {from}–{to}. Выберите другое время.',
    emergency_reason_required: 'Экстренная запись поверх занятого времени требует причины — укажите её.',
    // V3120_FIX — второй визит пациенту на день не заводится (DAY_VISIT_V1).
    day_visit_busy: 'У пациента на этот день уже есть визит ({start}, врач {doctor}), и по нему уже идёт работа. Второй визит на день не заводится — добавьте услугу в этот визит.',
    // REPEAT_VISIT_V1 (поправка 2) — визит дня — пустая запись к другому врачу: работы нет.
    day_visit_other_doctor: 'У пациента в этот день уже есть запись к {doctor} в {start}. Перенесите её или выберите другой день.',
};
function rpcErrorText(error) {
    const tpl = error && error.code ? RPC_ERROR_TEMPLATES[error.code] : null;
    if (tpl) return trf(tpl, (error && error.params) || {});
    return (error && error.message) ? tr(error.message) : tr('Не удалось сохранить запись.');
}

function isoToLocalDay(iso) { const [y, m, d] = String(iso).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); }
function dateToIso(dt) { return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`; }
function todayIso() { return dateToIso(new Date()); }
function minutesOfLocal(dt) { return dt.getHours() * 60 + dt.getMinutes(); }
function fmtHM(min) { return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`; }
function hhmmToMin(s) { const [hh, mm] = String(s || '').split(':').map(Number); return (hh || 0) * 60 + (mm || 0); }
function ruDay(iso) { const d = isoToLocalDay(iso); return `${RU_WD_L[d.getDay()]}, ${d.getDate()} ${monthName(d.getMonth())} ${d.getFullYear()}`; }
/** Местное настенное время дня → ISO. Единственный перевод в сторону сервера. */
function localIso(dayIso, min) {
    const d = isoToLocalDay(dayIso);
    d.setHours(Math.floor(min / 60), min % 60, 0, 0);
    return d.toISOString();
}
// pxPerMin/rowPx приехали из rcal-layout.js: одну и ту же высоту строки считают
// и сетка, и перетаскивание, и порог, за которым в клетке помещается подпись.
// Шапка мини-месяца: тот же словарь коротких дней, но с понедельника — как в
// референсе и как в любом бумажном календаре здесь.
const MINI_WD = [1, 2, 3, 4, 5, 6, 0];

/**
 * localStorage, у которого в приватном режиме кидается САМ ДОСТУП к свойству —
 * не чтение, а обращение к window.localStorage. Настройка вида не стоит того,
 * чтобы уронить экран записи, поэтому обращение обёрнуто здесь один раз.
 */
function safeStorage() {
    try { return typeof localStorage === 'undefined' ? null : localStorage; }
    catch (e) { return null; }
}

/**
 * Минуты ожидания → «25 мин» / «3 ч 10 мин». СКОЛЬКО, а не «давно»: оператор
 * решает по числу, звонить ли, и «давно» этого решения не поддерживает.
 *
 * Само число считает сервер (rpc/calendar.js confirming_minutes) — здесь только
 * его написание словами, потому что склейка «3» + «ч» непереводима целиком.
 */
function ageText(minutes) {
    const m = Math.max(0, Math.round(Number(minutes) || 0));
    if (m < 60) return trf('{n} мин', { n: m });
    const h = Math.floor(m / 60), rest = m % 60;
    return rest ? trf('{h} ч {n} мин', { h, n: rest }) : trf('{h} ч', { h });
}

// CROSS_BRANCH_CALENDAR_V1 — вид межфилиальных подписей. Живёт здесь, а не в
// admin.css: это свойства ОДНОГО экрана, а таблица стилей общая на все сто с
// лишним. Размеры — нижняя ступень шкалы (12.5 px), ниже неё не опускаемся.
// PASTEL_IDENTITY_V1 — ink-400 давал 3.64:1 даже на белой карточке (норма
// 4.5:1), а на пастельной заливке падал до 3.19:1. Ступень ink-500 — 6.40:1
// на белом и 5.37:1 на самой светлой пастели. Приписка мелкая, её и так
// читают в последнюю очередь.
const AGE_CSS = { fontSize: '12.5px', color: 'var(--ink-500, #55636d)', lineHeight: '1.25' };
const FAR_NOTE_CSS = {
    padding: '9px 12px', margin: '0 0 10px', borderRadius: '8px', fontSize: '13.5px',
    background: 'var(--warn-50, #fff7ed)', border: '1px solid var(--warn-200, #fed7aa)',
    color: 'var(--ink-700, #334155)',
};

export async function renderRoomCalendar(container, { onNavigate, embedded = false } = {}) {
    // РАБОЧИЙ НАБОР ОПЕРАТОРА ЧИТАЕТСЯ ДО ПЕРВОЙ ОТРИСОВКИ: врачи, число дней и
    // шаг сетки переживают перезагрузку, потому что это устройство рабочего
    // места, а не вопрос к одной картинке (разбор — в rcal-layout.js).
    const stored = readWorkingSet(safeStorage());
    // CRM_LINK_ALL_V1 (редакция 2) — «Открыть в календаре» из карточки CRM: день записи (один раз).
    const focus = takeCalendarFocus();
    const startDay = (focus && focus.day) || todayIso();
    const state = {
        resType: stored.resType, napr: '', q: '', step: stored.step, period: stored.period,
        dayIso: startDay, showCancelled: false,   // CRM_LINK_ALL_V1 — startDay
        // «Работают сегодня» из референса: рейка и сетка оставляют только тех,
        // у кого на открытый день ЕСТЬ рабочее окно (ответ сервера, не догадка).
        onlyWorking: false,
        // Поиск по записям верхней панели — по пациенту, услуге и телефону.
        apptQ: '',
        doctors: [], rooms: [], servicesList: [], appts: [], windows: {},
        selected: new Set(), failed: [], loaded: false,
        // Запомненные отметки по типам осей: переключение «Врачи ⇄ Кабинеты» не
        // должно терять набор соседней оси.
        storedSel: stored.selected,
        // Мини-месяц: какой месяц открыт и его записи ОДНИМ ответом на месяц.
        miniYear: isoToLocalDay(startDay).getFullYear(),
        miniMonth: isoToLocalDay(startDay).getMonth(),
        monthKeyLoaded: '', monthItems: [],
        // CROSS_BRANCH_CALENDAR_V1. branch — БУКВА выбранного здания ('' = все).
        // cross — то, что про эти записи знает только сервер (см. шапку).
        branch: '', cross: { self: '', buildings: [], visits: {} },
        // CRM_REAL_BOOKING_V1 — из какой заявки колл-центра эта запись:
        // id визита -> номер заявки. Одним ответом на всё видимое окно.
        crmByVisit: {},
        // DOCTOR_REFERRAL_DESK_V1 — в каких записях услуга по направлению врача: id визита -> имя
        // направившего. Одним ответом на всё видимое окно (referral_visit_links).
        refByVisit: {},
        // SLOT_BUSY_LINES_V1 — строки визитов, держащие время врачей сетки: 'doctor:<id>' ->
        // [{ day, from_min, to_min, from, to, patient_name, service, visit_id, … }]
        // (calendar_windows.busy_lines; считает сервер, экран только рисует и сверяет щелчок).
        lineBusy: {},
    };

    clear(container);
    const wrap = h('div', { class: 'fade-in' });
    container.appendChild(wrap);
    // Своя шапка — только когда экран открыт сам по себе. Внутри вкладок
    // «Пациенты» её рисует хост (та же договорённость, что у patients.js с его
    // `embedded`): заголовок и полоса вкладок там принадлежат хосту, иначе на
    // экране окажется две шапки.
    if (!embedded) {
        wrap.appendChild(h('div', { class: 'page-head' },
            h('div', null,
                h('h1', { class: 'page-title' }, 'Записи'),
                h('p', { class: 'page-subtitle' }, 'Кто к кому и когда записан. Колонки — врачи или кабинеты, длительность — из услуги, перенос — перетаскиванием.'))));
        wrap.appendChild(registrarHeader({ active: 'appointments', onNavigate }));
    }
    const root = h('div', { class: 'rcal' });
    wrap.appendChild(root);

    // ---- data ----------------------------------------------------------
    // Каждый запрос ПРОВЕРЯЕТСЯ. Молчаливый catch — ровно то, из-за чего этот
    // экран два года показывал пустую сетку вместо ошибки.
    function take(res, tableLabel) {
        if (res && res.error) { state.failed.push(tableLabel); return []; }
        return (res && res.data) || [];
    }

    async function loadResources() {
        state.failed = [];
        const [brs, floors, rms, docs, svcs] = await Promise.all([
            supabase.from('branches').select('id, name').eq('active', true),
            supabase.from('floors').select('id, name, level').eq('active', true),
            supabase.from('rooms').select('id, name, code, room_type, floor_id').eq('active', true).order('code', { ascending: true }),
            supabase.from('users').select('id, full_name, specialty, role, branch_id, is_doctor, scheduling_mode, service_rates').eq('active', true).order('full_name', { ascending: true }),   // service_rates: DIAG_ROUTE_V1 (D1)
            supabase.from('services').select('id, name, duration_minutes, requires_doctor, ' + ROUTE_SELECT).eq('active', true).order('name', { ascending: true }),   // ROUTE_SELECT: DIAG_ROUTE_V1 (D1) — нужен ли строке исполнитель (маршрут группы «Консультации»)
        ]);
        const branchName = {}, floorName = {};
        for (const b of take(brs, tr('филиалы'))) branchName[b.id] = b.name || '';
        for (const f of take(floors, tr('этажи'))) floorName[f.id] = f.name || '';

        // У кабинета подписывается ЭТАЖ, а не здание: календарь показывает
        // работу своего здания, поэтому буква здания была бы одинаковой на всех
        // карточках, а этаж — то, чем регистратура отличает кабинет от кабинета.
        // Подробный разбор — в шапке миграции 099.
        state.rooms = take(rms, tr('кабинеты')).map(r => ({
            id: r.id,
            name: r.name || trf('Каб. {code}', { code: r.code || '' }),
            spec: roomTypeLabel(r.room_type),   // RCAL_TRIM_V1 — словом, а не ключом
            napr: r.room_type || '',
            place: floorName[r.floor_id] || '',
        }));
        // ADMIN_DOCTOR_LIST_V1 — администратор клиники может быть и врачом; у
        // такой учётки role='admin', поэтому проверять надо is_doctor.
        // DIAG_ROUTE_V1 (D1) — кандидаты в исполнители строки записи: врачи (is_doctor) и все,
        // кому услуга отмечена в «Услугах и ставках».
        // DIAG_ROUTE_V1 (3.22.0, ревью L-4) — медсестра, отмеченная услуге, — тоже: сервер
        // (booking_lines_add, bookingPerformerOk) принимает тот же круг, что мастер записи. Прежде
        // здесь оставались только врачи, и ЭКГ, отмеченное одной медсестре, календарь отдавал
        // любому врачу — строка уходила не в тот кабинет.
        const staff = take(docs, tr('сотрудники'));
        state.performers = performerCandidates(staff);
        state.doctors = staff
            .filter(u => u.is_doctor === true || u.is_doctor === 1 || (u.role || '').toLowerCase() === 'doctor' || (u.specialty || '').trim())
            .map(u => ({
                id: u.id, name: u.full_name || '—',
                spec: u.specialty || '',
                napr: u.specialty || '',
                place: branchName[u.branch_id] || '',
                // CROSS_BRANCH_CALENDAR_V1 — id здания сотрудника. Буква из него
                // берётся ПРИ ОТРИСОВКЕ, а не здесь: справочник зданий приезжает
                // тем же ответом, что и записи, и порядок загрузок не должен
                // решать, окажется ли врач приписан к филиалу.
                branchId: u.branch_id || null,
                liveQueue: (u.scheduling_mode || '') === 'live_queue',
            }));
        state.servicesList = take(svcs, tr('услуги')).map(s => ({ id: s.id, name: s.name || '—', dur: s.duration_minutes, needsDoctor: !!Number(s.requires_doctor),
            requires_doctor: s.requires_doctor, type: s.type, is_lab: s.is_lab,
            departments: s.departments || null, service_types: s.service_types || null }));   // DIAG_ROUTE_V1 (D1) — needsPerformer (отделение и тип — маршрут «Консультаций»)
    }

    async function loadAppts() {
        const start = isoToLocalDay(state.dayIso);
        const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + state.period);
        // ВСЕ ЗДАНИЯ. Фильтра «только своё» здесь больше нет: врач едет вместе с
        // записью, поэтому чужая запись попадает в колонку своего врача, а не в
        // «Не назначено». sync_origin читается, чтобы отличить приехавшую строку
        // от своей — на приехавшую нельзя ссылаться как на «нашу работу».
        const { data, error } = await supabase.from('visits')
            .select('id, patient_id, doctor_id, service_id, room_id, branch_id, sync_origin, visit_date, duration_minutes, status')
            .gte('visit_date', start.toISOString()).lt('visit_date', end.toISOString())
            .order('visit_date', { ascending: true });
        if (error) { state.appts = []; state.failed = [tr('записи')]; return; }
        const visits = data || [];

        const pids = [...new Set(visits.map(v => v.patient_id).filter(Boolean))];
        const pn = pids.length
            ? await supabase.from('patients').select('id, full_name, first_name, last_name, phone').in('id', pids)
            : { data: [] };
        const pm = {}, ph = {};
        for (const r of take(pn, tr('пациенты'))) {
            pm[r.id] = r.full_name || [r.last_name, r.first_name].filter(Boolean).join(' ') || '—';
            ph[r.id] = r.phone || '';
        }
        const sm = {};
        for (const s of state.servicesList) sm[s.id] = s.name;
        const lines = await loadVisitLines(visits.map((v) => v.id), sm);

        state.appts = visits.map(v => {
            const dt = new Date(v.visit_date);
            const names = lines[v.id] || [];
            return {
                id: v.id, patientId: v.patient_id, doctorId: v.doctor_id, roomId: v.room_id,
                branchId: v.branch_id || null, origin: v.sync_origin || null,
                date: dateToIso(dt), start: minutesOfLocal(dt), dur: Number(v.duration_minutes) || 15,
                patient: pm[v.patient_id] || '—', phone: ph[v.patient_id] || '',
                // CRM_CALENDAR_MIRROR_V1 — ВСЕ услуги записи, а не одна головная:
                // запись из CRM и запись колл-центра несут свои строки, и сетка
                // обязана показать то же, что видит заявка.
                serviceId: v.service_id, service: names.length ? names.join(', ') : (sm[v.service_id] || ''),
                services: names,
                status: normStatus(v.status),
            };
        });
        await loadCrmLinks(visits.map((v) => v.id));
        await loadReferralLinks(visits.map((v) => v.id));   // DOCTOR_REFERRAL_DESK_V1
    }

    // CRM_CALENDAR_MIRROR_V1 (2026-09-27) — УСЛУГИ ЗАПИСИ.
    //
    // Сетка показывала только visits.service_id — «головную» услугу, по которой
    // считается длительность. Запись из CRM и запись колл-центра теперь несут
    // строки своих услуг (visit_services), и владелец хочет видеть их в
    // календаре: запись, созданная в заявке, выглядит здесь той же записью.
    // Один запрос пачками по 200 — как у меток заявок ниже. Отказ — не «услуг
    // нет»: карточка остаётся с головной услугой, а полоса «Не загрузилось»
    // называет, чего не хватает.
    // Строки записи целиком (state.linesByVisit) — их показывает и правит окно
    // приёма; консультация по виду приёма (service_id NULL) называется своим
    // видом приёма.
    async function consultNames() {
        if (state.consultTypes) return state.consultTypes;
        const { data, error } = await supabase.from('consultation_types').select('id, name, name_ru, active');
        if (error) return {};
        state.consultTypes = {};
        state.consultList = [];
        for (const c of (data || [])) {
            state.consultTypes[c.id] = c.name_ru || c.name || '—';
            if (c.active !== false && c.active !== 0) state.consultList.push({ id: c.id, name: c.name_ru || c.name || '—' });
        }
        return state.consultTypes;
    }
    function lineName(r, names, cnames) {
        if (r.service_id != null) return names[r.service_id] || null;
        if (r.consultation_type_id != null) return (cnames || {})[r.consultation_type_id] || null;
        return null;
    }
    async function fetchLines(ids) {
        const rows = [];
        for (let i = 0; i < ids.length; i += CRM_LINK_CHUNK) {
            const { data, error } = await supabase.from('visit_services')
                .select('id, visit_id, service_id, consultation_type_id, clinic_item_id, status, invoice_item_id').in('visit_id', ids.slice(i, i + CRM_LINK_CHUNK));
            if (error) return null;
            rows.push(...(data || []));
        }
        return rows;
    }
    async function loadVisitLines(visitIds, names) {
        const out = {};
        state.linesByVisit = {};
        const ids = [...new Set((visitIds || []).filter(Boolean))];
        if (!ids.length) return out;
        const rows = await fetchLines(ids);
        if (!rows) { state.failed = [...new Set([...(state.failed || []), tr('услуги')])]; return out; }
        const cnames = rows.some((r) => r.service_id == null && r.consultation_type_id != null) ? await consultNames() : {};
        for (const r of rows) {
            if (!state.linesByVisit[r.visit_id]) state.linesByVisit[r.visit_id] = [];
            state.linesByVisit[r.visit_id].push(Object.assign({}, r, { name: lineName(r, names, cnames) || '—' }));
            const n = lineName(r, names, cnames);
            if (!n) continue;
            if (!out[r.visit_id]) out[r.visit_id] = [];
            if (!out[r.visit_id].includes(n)) out[r.visit_id].push(n);
        }
        return out;
    }

    // CRM_REAL_BOOKING_V1 (2026-09-21) — ИЗ КАКОЙ ЗАЯВКИ ЭТА ЗАПИСЬ.
    //
    // Запись колл-центра — обычная строка visits, и в сетке она видна без
    // всякой доработки. Но регистратуре важно ОТКУДА она: по этому человеку
    // звонили, его обещали ждать, и за записью стоит заявка с её комментарием
    // и оператором. Метка на блоке отвечает на это одним взглядом, а номер
    // заявки в карточке приёма говорит, какую именно открыть.
    //
    // ОДИН ЗАПРОС НА ВСЁ ОКНО, а не по запросу на блок: ссылка живёт на СТРОКЕ
    // заявки (миграция 142), и обратный вопрос «чьи это визиты» — это ровно
    // один `in('visit_id', …)`, ради которого там и стоит индекс. Пачками по
    // 200: список `in (…)` на тысячу значений упирается в предел параметров
    // SQLite, и тем же потолком ограничены окна расписания выше.
    //
    // Отказ — НЕ «заявок нет»: метка просто не появляется, а полоса «Не
    // загрузилось» называет, чего не хватает. Молча пустая метка читалась бы
    // как «этот пациент пришёл сам».
    const CRM_LINK_CHUNK = 200;
    async function loadCrmLinks(visitIds) {
        state.crmByVisit = {};
        const ids = [...new Set((visitIds || []).filter(Boolean))];
        if (!ids.length) return;
        for (let i = 0; i < ids.length; i += CRM_LINK_CHUNK) {
            // CRM_HEAD_MERGE_TAGS_V1 (ревью I5) — не /api/db, а RPC: строки
            // заявок видны только вместе со своей заявкой, а метку смотрят и
            // регистратура с врачами, которые заявок не ведут. Сервер отдаёт им
            // ровно факт — номер визита и номер заявки (crm_visit_links).
            const { data, error } = await supabase.rpc('crm_visit_links', { visit_ids: ids.slice(i, i + CRM_LINK_CHUNK) });
            if (error) { state.failed = [...new Set([...state.failed, tr('заявки')])]; return; }
            for (const l of (data || [])) {
                // Заявка на три дня — три строки и три визита; на ОДИН визит их
                // может лечь несколько (все услуги дня). Номер заявки у них
                // один и тот же, поэтому берём первый и не спорим.
                if (l.visit_id != null && state.crmByVisit[l.visit_id] == null) {
                    state.crmByVisit[l.visit_id] = l.request_id;
                }
            }
        }
    }

    // DOCTOR_REFERRAL_DESK_V1 — «ОТ ВРАЧА»: в визите есть услуга, на которую направил врач
    // (строка со своим направившим или заведённая врачом к другому исполнителю). Тем же
    // порядком, что метка колл-центра: одним RPC на окно, пачками; отказ — не «направлений
    // нет», а строка «Не загрузилось».
    async function loadReferralLinks(visitIds) {
        state.refByVisit = {};
        const ids = [...new Set((visitIds || []).filter(Boolean))];
        if (!ids.length) return;
        for (let i = 0; i < ids.length; i += CRM_LINK_CHUNK) {
            const { data, error } = await supabase.rpc('referral_visit_links', { visit_ids: ids.slice(i, i + CRM_LINK_CHUNK) });
            if (error) { state.failed = [...new Set([...state.failed, tr('направления врача')])]; return; }
            for (const l of (data || [])) {
                if (l.visit_id != null && state.refByVisit[l.visit_id] == null) state.refByVisit[l.visit_id] = l.doctor_name || '';
            }
        }
    }

    /** Имя врача, направившего на услугу этой записи, или null. */
    function referralOf(a) {
        const n = a && a.id != null ? state.refByVisit[a.id] : undefined;
        return n === undefined ? null : n;
    }

    /** Номер заявки колл-центра, из которой эта запись (или null). */
    function crmRequestOf(a) {
        const n = a && a.id != null ? state.crmByVisit[a.id] : null;
        return n == null ? null : n;
    }

    // Рабочие окна и МЕЖФИЛИАЛЬНЫЙ КОНТЕКСТ — ОДНИМ запросом на всю видимую
    // сетку. Экран не считает ни графики, обеды и часы клиники, ни «кто первый»,
    // ни «подтверждено ли»: всё это считает сервер (slot-engine.js и
    // rpc/calendar.js), потому что вторая реализация правила в браузере
    // разошлась бы с первой молча.
    //
    // ЗАПРОС УХОДИТ ДАЖЕ БЕЗ ВЫБРАННЫХ РЕСУРСОВ, и это не расточительство:
    // список зданий нужен переключателю филиалов ДО того, как в сетке
    // что-нибудь выбрано.
    //
    // ОКНА СПРАШИВАЮТСЯ НЕ ТОЛЬКО ЗА ВЫБРАННЫХ. «Работают сегодня» — фильтр
    // РЕЙКИ, то есть ему нужно окно каждого, кто в рейке стоит, а не каждого,
    // кто уже отмечен. Второй запрос завёл бы второй ответ на один вопрос,
    // поэтому в тот же вызов уходит объединение «отмеченные + рейка», а
    // сервер сам считает их пачкой (у него потолок 200 ресурсов — за ним
    // остаются только отмеченные, и фильтр про остальных честно молчит:
    // неизвестное окно НЕ ПРЯЧЕТ ресурс, см. keepsWorkingFilter).
    const WINDOWS_LIMIT = 200;
    async function loadWindows() {
        const pick = resources().filter(r => state.selected.has(r.id) && r.id !== UNASSIGNED_ID);
        // Пул, а не отфильтрованная рейка: спрашивать окна через фильтр,
        // который сам построен на окнах, значит закрепить первую ошибку.
        const rail = railPool().filter(r => r.id !== UNASSIGNED_ID);
        const ids = [];
        const seen = new Set();
        for (const r of [...pick, ...rail]) {
            if (seen.has(r.id) || ids.length >= WINDOWS_LIMIT) continue;
            seen.add(r.id); ids.push(r.id);
        }
        const args = { date: state.dayIso, days: state.period };
        if (state.resType === 'doctor') args.doctor_ids = ids;
        else args.room_ids = ids;
        const { data, error } = await supabase.rpc('calendar_windows', args);
        state.windows = (!error && data && data.windows) ? data.windows : {};
        // SLOT_BUSY_LINES_V1 — отказ: пусто (блоков строк нет, а занятость всё равно проверит
        // calendar_book); сам отказ назван ниже полосой «Не загрузилось».
        state.lineBusy = (!error && data && data.busy_lines) ? data.busy_lines : {};
        // Контекст НЕ обнуляется молча при отказе: пустой контекст означал бы
        // «чужих записей нет и всё подтверждено» — самая опасная из возможных
        // неправд на этом экране. Отказ виден в полосе «Не загрузилось».
        if (!error && data && data.cross) state.cross = data.cross;
        else if (error) state.failed = [...new Set([...state.failed, tr('филиалы')])];
    }

    /**
     * ТОЧКИ МИНИ-МЕСЯЦА — ОДИН ЗАПРОС НА МЕСЯЦ, а не по запросу на день.
     *
     * Требование владельца — «точки на днях, где есть записи». Наивно это
     * тридцать с лишним запросов на каждое перелистывание месяца, и ещё
     * столько же на каждую галочку в рейке. Поэтому месяц (вместе с
     * прилипшими к сетке днями соседних месяцев) приезжает ОДНИМ ответом и
     * лежит в state.monthItems, а пересчёт под текущий набор ресурсов идёт
     * в браузере — countByDay().
     *
     * Отказ НЕ ПРЯЧЕТСЯ в пустых точках: «записей нет» и «мы не смогли
     * спросить» — разные новости, и вторая уходит в полосу «Не загрузилось».
     */
    async function loadMonth(force = false) {
        const key = monthKey(state.miniYear, state.miniMonth);
        if (!force && state.monthKeyLoaded === key) return;
        const { from, to } = monthRange(state.miniYear, state.miniMonth);
        const { data, error } = await supabase.from('visits')
            .select('doctor_id, room_id, visit_date, status')
            .gte('visit_date', from.toISOString()).lt('visit_date', to.toISOString());
        if (error) {
            state.monthItems = []; state.monthKeyLoaded = '';
            state.failed = [...new Set([...state.failed, tr('записи')])];
            return;
        }
        state.monthKeyLoaded = key;
        state.monthItems = (data || []).map(v => ({
            day: dateToIso(new Date(v.visit_date)),
            doctorId: v.doctor_id || null, roomId: v.room_id || null,
            status: normStatus(v.status),
        }));
    }

    function windowFor(res, dayIso) {
        if (res.id === UNASSIGNED_ID) return null;
        const byDay = state.windows[state.resType + ':' + res.id];
        const w = byDay && byDay[dayIso];
        // STAFF_HOURS_V1 (шаг 15) — день отсутствия ({ closed: true, absence }) — окна нет вовсе,
        // как у выходного по графику: ни рабочих клеток, ни «0/0» с выдуманным окном 00:00–00:00.
        if (!w || w.closed) return null;
        return { from: hhmmToMin(w.from), to: hhmmToMin(w.to), breaks: (w.breaks || []).map(b => ({ from: hhmmToMin(b.from), to: hhmmToMin(b.to) })) };
    }
    /**
     * STAFF_HOURS_V1 (шаг 15) — врач в отпуске, на больничном или в выходной по исключению
     * «Рабочих часов»: причина словом в шапке колонки, цветом экрана «Рабочие часы»
     * (.sh-chip-*). Регистратура говорит человеку у стойки «врач в отпуске», а не «не работает».
     * Причину называет сервер (calendar_windows → absence); у выходного по графику её нет.
     */
    function absenceChip(res, dayIso) {
        if (res.id === UNASSIGNED_ID) return null;
        const kind = absenceOn(state.windows, state.resType, res.id, dayIso);
        if (!kind || !EXCEPTION_LABELS[kind] || kind === 'hours') return null;
        return h('div', { class: 'rcal-colabs-row' },
            h('span', { class: 'sh-chip sh-chip-' + kind + ' rcal-colabs' }, tr(EXCEPTION_LABELS[kind])));
    }
    function isOffHour(win, min) {
        if (!win) return true;
        if (min < win.from || min >= win.to) return true;
        return (win.breaks || []).some(b => min >= b.from && min < b.to);
    }

    // RCAL_UNASSIGNED_V1 — запись без врача (и без кабинета) должна быть видна:
    // иначе строго разложенная по дорожкам сетка её ПРЯЧЕТ, и человек не
    // приходит потому, что о нём забыли. Синтетическая дорожка ловит такие
    // записи, и регистратура перетаскивает их на врача, чтобы назначить.
    const UNASSIGNED_ID = '__unassigned__';
    const UNASSIGNED = { id: UNASSIGNED_ID, name: 'Не назначено', spec: 'ждут назначения', napr: '', place: '' };
    const resources = () => [UNASSIGNED, ...(state.resType === 'doctor' ? state.doctors : state.rooms)];
    const filteredRail = () => {
        const ql = state.q.trim().toLowerCase();
        return resources().filter(r => (!state.napr || r.napr === state.napr)
            && railBranchOk(r)
            // «Работают сегодня»: окно приехало пустым — врач в этот день не
            // принимает. Про кого не спрашивали — тот остаётся (rcal-layout.js).
            && (r.id === UNASSIGNED_ID
                || keepsWorkingFilter(state.windows, state.resType, r.id, state.dayIso, state.onlyWorking))
            && (!ql || (r.name + ' ' + r.spec).toLowerCase().includes(ql)));
    };
    /** Рейка БЕЗ фильтра «работают сегодня» — из неё восстанавливается запомненный набор. */
    const railPool = () => {
        const ql = state.q.trim().toLowerCase();
        return resources().filter(r => (!state.napr || r.napr === state.napr)
            && railBranchOk(r)
            && (!ql || (r.name + ' ' + r.spec).toLowerCase().includes(ql)));
    };
    function defaultSelect() { state.selected = new Set(railPool().slice(0, 6).map(r => r.id)); }
    /**
     * Отметки после загрузки справочника: сперва запомненные, и только если от
     * них ничего не осталось — обычные «первые шесть» (rcal-layout.js).
     */
    function restoreSelect() {
        // Пул ВМЕСТЕ с «Не назначено»: дорожка приехавших без врача записей —
        // такая же отметка, как врач, и на первом открытии она обязана попасть
        // в набор ровно так же, как попадала до появления памяти.
        state.selected = new Set(restoreSelection(state.storedSel[state.resType] || [], railPool(), 6));
    }
    /** Запомнить рабочий набор. Зовётся из каждого места, где он меняется. */
    function persist() {
        state.storedSel = { ...state.storedSel, [state.resType]: [...state.selected] };
        writeWorkingSet(safeStorage(), {
            resType: state.resType, selected: state.storedSel,
            period: state.period, step: state.step,
        });
    }
    const doctorName = (id) => (state.doctors.find(d => d.id === id) || {}).name || '';
    const roomName = (id) => (state.rooms.find(r => r.id === id) || {}).name || '';

    // ---- здания (CROSS_BRANCH_CALENDAR_V1) ------------------------------
    // Всё, что экран знает о зданиях, приезжает в calendar_windows.cross. Своих
    // домыслов здесь нет ни одного: буква здания, возраст его картинки, «ждём
    // подтверждения» и «кто первый в споре» — ответы сервера, а не вычисления.
    const myLetter = () => state.cross.self || '';
    const buildings = () => state.cross.buildings || [];
    const letterOfBranchId = (id) => (buildings().find(b => b.id === id) || {}).letter || '';
    const buildingByLetter = (l) => buildings().find(b => b.letter === l) || null;
    const buildingName = (l) => { const b = buildingByLetter(l); return (b && b.name) || l || ''; };
    const apptCross = (a) => (state.cross.visits || {})[a.id] || null;
    /** Здание ПРИЁМА (не автора записи): ответ сервера, иначе приписка, иначе своё. */
    const apptLetter = (a) => {
        const i = apptCross(a);
        return (i && i.building) || letterOfBranchId(a.branchId) || myLetter();
    };
    const inBranch = (a) => !state.branch || apptLetter(a) === state.branch;
    /**
     * Куда запишет клик по этой дорожке. Приписка врача сильнее выбранного
     * фильтра: врач здания B остаётся врачом здания B, даже когда в сетке
     * смотрят «все здания».
     *
     * ЭТА ФУНКЦИЯ ДОЛГО ОТВЕЧАЛА ВСЕГДА ОДНО И ТО ЖЕ — «своё здание», — и весь
     * межфилиальный путь ниже (far, commitToBuilding) из-за этого не исполнялся
     * ни разу на настоящих данных: приписка приезжающих врачей была пуста,
     * потому что справочник её не вёз. Теперь везёт буквой здания
     * (branch-sync/catalogue.js), и ответ здесь наконец зависит от врача.
     */
    const targetLetter = (r) => {
        if (state.resType !== 'doctor') return myLetter();
        return letterOfBranchId(r.branchId) || state.branch || myLetter();
    };
    const hhmmOf = (iso) => {
        const d = new Date(iso || '');
        return Number.isNaN(d.getTime()) ? '' : fmtHM(minutesOfLocal(d));
    };
    /**
     * Пускать ли ресурс в рейку при выбранном здании.
     *
     * Сотрудник БЕЗ приписки показывается в ЛЮБОМ филиале, и это честнее, чем
     * спрятать его: пустая приписка означает «здание неизвестно», а не «здание
     * чужое». Раньше пустой она была У ВСЕХ приехавших врачей (справочник не
     * вёз колонку), то есть это правило было единственным, что вообще держало
     * рейку непустой; теперь приписка едет буквой (catalogue.js), пустой она
     * остаётся у редких строк — и правило из подпорки стало тем, чем должно
     * быть: обращением с неизвестным как с неизвестным.
     */
    const railBranchOk = (r) => {
        if (!state.branch || r.id === UNASSIGNED_ID) return true;
        if (state.resType === 'room') return state.branch === myLetter();
        const l = letterOfBranchId(r.branchId);
        return !l || l === state.branch;
    };

    // ---- сервер решает, можно ли ---------------------------------------
    /** Единственный путь записи/переноса/растягивания. Возвращает true при успехе. */
    async function commit(args, { onSlotTaken = null } = {}) {
        const { data, error } = await supabase.rpc('calendar_book', args);
        // REPEAT_VISIT_V1 (ревью) — запись, перенос или смена статуса меняют свободное
        // время: кэш дней каталога (мастер, окно «Повторный визит», CRM) больше не
        // правда — как после записи через visit-booking.js.
        if (!error) { forgetSlots(); return data || true; }
        // REPEAT_VISIT_V1 (полировка 3.21.0, п. 18) — «время занято» — значит, кэш свободных дней
        // каталога врёт: время занял кто-то другой. Забываем его и при отказе, иначе мастер и окна
        // записи снова предлагали бы это время свободным.
        if (error.code === 'slot_taken') forgetSlots();
        if (error.code === 'slot_taken' && onSlotTaken) { onSlotTaken(error); return false; }
        toast(rpcErrorText(error), 'fail');
        return false;
    }

    // ЭКСТРЕННАЯ ЗАПИСЬ — ОТДЕЛЬНОЕ ДЕЙСТВИЕ С ПРИЧИНОЙ, а не галочка, снимающая
    // проверку. Причина уходит в саму запись (visits.notes) и уезжает вместе с
    // ней филиалам, то есть остаётся у пациента, а не в логе на этом компьютере.
    function openEmergencyDialog(conflictText, onConfirm) {
        const overlay = h('div', { class: 'modal', style: { zIndex: '150' } });
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc); };
        const onEsc = (e) => { if (e.key === 'Escape') close(); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        const reason = h('textarea', { class: 'rcal-reason', rows: '3', placeholder: tr('Например: острая боль, направлен из приёмного отделения') });
        overlay.appendChild(h('div', { class: 'modal-card', style: { width: '460px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('Warning', { size: 16 }), ' ', tr('Экстренная запись')),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                h('div', { class: 'rcal-conflict' }, conflictText),
                h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '12px 0 6px' } },
                    'Запись поверх занятого времени сохраняется вместе с причиной — она останется в карточке приёма.'),
                reason),
            h('footer', { class: 'modal-foot' },
                h('span', { class: 'grow' }),
                h('button', { class: 'btn btn-outline', onclick: close }, 'Отмена'),
                h('button', {
                    class: 'btn btn-primary', onclick: async (ev) => {
                        // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                        // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                        const btn = ev.currentTarget;
                        const text = (reason.value || '').trim();
                        if (text.length < 3) { toast('Укажите причину экстренной записи.', 'fail'); return; }
                        btn.disabled = true;
                        const ok = await onConfirm(text);
                        if (ok) close(); else btn.disabled = false;
                    },
                }, 'Записать экстренно'))));
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onEsc);
        reason.focus();
    }

    /** Отказ «занято» → предложить экстренную запись тем же вызовом с причиной. */
    function offerEmergency(args, error, after) {
        openEmergencyDialog(rpcErrorText(error), async (reasonText) => {
            const ok = await commit({ ...args, emergency: true, emergency_reason: reasonText });
            if (ok) { toast('Запись сохранена как экстренная'); if (after) after(); }
            return !!ok;
        });
    }

    // ---- booking + open -------------------------------------------------
    /**
     * SLOT_BUSY_LINES_V1 — время врача, которое держит строка визита пациента, записанного к
     * ДРУГОМУ врачу («Добавить в этот визит»), в этот день. Только у оси врачей.
     */
    function lineBusyFor(resId, dayIso) {
        if (state.resType !== 'doctor') return [];
        return ((state.lineBusy || {})['doctor:' + resId] || []).filter(b => b && b.day === dayIso);
    }

    function bookAt(res, dayIso, min) {
        if (res.id === UNASSIGNED_ID) { toast('Перетащите запись на врача или кабинет, чтобы её назначить.', 'info'); return; }
        // Мгновенная подсказка по уже загруженным записям дня. НЕ ЗАМЕНА
        // серверной проверки: мастер визита пишет визит сам, и последнее слово
        // о занятости всё равно за сервером.
        const key = state.resType === 'doctor' ? 'doctorId' : 'roomId';
        const clash = state.appts.find(a => a[key] === res.id && a.date === dayIso
            && BUSY.includes(a.status) && min < a.start + a.dur && a.start < min + state.step);
        if (clash && state.resType === 'doctor') {
            toast(trf('Это время занято: у врача {doctor} уже есть приём {from}–{to}. Выберите другое время.',
                { doctor: res.name, from: fmtHM(clash.start), to: fmtHM(clash.start + clash.dur) }), 'fail');
            return;
        }
        // SLOT_BUSY_LINES_V1 — и строка визита другого пациента к этому врачу (тот же отказ).
        const lineClash = lineBusyFor(res.id, dayIso).find(b => min < b.to_min && b.from_min < min + state.step);
        if (lineClash) {
            toast(trf('Это время занято: у врача {doctor} уже есть приём {from}–{to}. Выберите другое время.',
                { doctor: res.name, from: lineClash.from, to: lineClash.to }), 'fail');
            return;
        }
        const letter = targetLetter(res);
        const far = !!(letter && myLetter() && letter !== myLetter());
        const open = () => openServicePickerModal({
            calculator: true,
            roomId: state.resType === 'room' ? res.id : null,
            lockedDoctor: state.resType === 'doctor' ? { id: res.id, name: res.name, spec: res.spec } : null,   // CATALOG_WIZARD_V1
            scheduledISO: localIso(dayIso, min),
            // CRM_LINKS_V1 — ДЕНЬ ЗАПИСИ. Подстановка услуг из заявки колл-центра
            // сверяет дату строки заявки с днём, на который открыт мастер: без
            // дня ей не с чем сверять, и она молча выходит первой же строкой.
            // Записанный по телефону пациент не видел своей услуги в смете
            // именно в тот день, на который его и записали.
            //
            // Берём день ДОРОЖКИ, а не первые десять знаков scheduledISO:
            // scheduledISO — время в UTC, и у ранних часов его дата отличается
            // от местной на сутки, а строка заявки датирована местным днём.
            initialDateIso: String(dayIso).slice(0, 10),
            onCreatePatient: () => { if (onNavigate) onNavigate('registration'); },
            // BOOK_WIZARD_V1 — новая запись видна сразу. CROSS_BRANCH_CALENDAR_V1
            // — а если она в чужое здание, то ещё и привязывается к нему и
            // немедленно уезжает (commitToBuilding).
            onBooked: () => { if (far) commitToBuilding(res, dayIso, min, letter); else reloadAndRepaint(); },
        });
        // ПРЕДУПРЕЖДЕНИЕ ДОСТАЁТСЯ ТОМУ, КТО ЕЩЁ НЕ ЗАПИСАЛ. Остаточный риск
        // решения владельца — слот, занятый в том здании внутри последнего часа,
        // — устранить нельзя: забирает сосед своим тактом. Значит единственное
        // честное действие — назвать возраст картинки и приехавшую запись без
        // врача ЗДЕСЬ, до открытия мастера, а не в ответе после сохранения.
        // Полоса над сеткой говорила это тому, кто уже записал.
        if (!far) { open(); return; }
        farBookingWarning(letter, dayIso, min, open);
    }

    /**
     * Что оператор слышит ПЕРЕД записью в чужое здание.
     *
     * Три случая, и порог между ними — не вкус:
     *   • приехавшая запись без врача на это же время — спрашиваем подтверждение
     *     кнопкой: там кого-то ждут, и кто именно врач, не знает никто;
     *   • картинки того здания у нас нет вовсе или она старше порога — тоже
     *     кнопкой: сетка, которую сейчас видит оператор, ничего не обещает;
     *   • картинка свежая — обычное уведомление с её возрастом, без остановки:
     *     останавливать на каждой записи в соседний корпус значило бы приучить
     *     нажимать «продолжить» не читая.
     */
    function farBookingWarning(letter, dayIso, min, proceed) {
        const b = buildingByLetter(letter);
        const name = buildingName(letter);
        // ПОРОГ — ОТВЕТ СЕРВЕРА, И ВТОРОЙ ЕГО КОПИИ ЗДЕСЬ НЕТ. Сервер старой
        // сборки его не пришлёт; тогда экран НЕ ОБЪЯВЛЯЕТ картинку устаревшей
        // сам (0 — «правила не знаю»), но отсутствие картинки вовсе остаётся
        // поводом спросить: для этого правило не нужно.
        const stale = Number(state.cross.stale_after_minutes) || 0;
        const ageMin = b && b.as_of ? Math.floor((Date.now() - Date.parse(b.as_of)) / 60000) : null;
        const blind = !(b && b.as_of) || !Number.isFinite(ageMin) || (stale > 0 && ageMin >= stale);
        // Приехавшие записи без врача этого здания, попадающие на это время.
        const nodoc = (state.appts || []).filter(a => !a.doctorId && a.date === dayIso
            && BUSY.includes(a.status) && (apptCross(a) || {}).unassigned
            && apptLetter(a) === letter
            && min < a.start + a.dur && a.start < min + state.step);

        if (!blind && !nodoc.length) {
            toast(trf('Здание {b}: данные на {t}. Внутри этого часа слот могли занять и там.',
                { b: name, t: hhmmOf(b.as_of) }), 'info');
            proceed();
            return;
        }
        const lines = [];
        if (nodoc.length) {
            lines.push(trf('В здании {b} на {from}–{to} уже ждут пациента, а врач у этой записи не определён: её время у нас не занято ни у кого.',
                { b: name, from: fmtHM(nodoc[0].start), to: fmtHM(nodoc[0].start + nodoc[0].dur) }));
        }
        if (blind) {
            lines.push(b && b.as_of
                ? trf('Данные здания {b} — на {t}, это дольше обычного обмена. Что там сейчас занято, мы не знаем.', { b: name, t: hhmmOf(b.as_of) })
                : trf('Данных из здания {b} ещё не было ни разу. Что там занято, мы не знаем.', { b: name }));
        }
        openConfirmDialog({
            title: trf('Запись в здание {b}', { b: name }),
            lines,
            note: tr('Записать можно — время там, скорее всего, свободно. Но обещать его пациенту как подтверждённое нельзя: подтверждение придёт из того здания.'),
            okLabel: tr('Всё равно записать'),
            onConfirm: proceed,
        });
    }

    /**
     * Спросить и продолжить. Тот же костяк, что у диалога экстренной записи, но
     * БЕЗ поля причины: там причина уходит в запись и остаётся с пациентом, а
     * здесь спрашивают не «зачем», а «вы это прочитали». Поле, которое никуда
     * не пишется, было бы бутафорией.
     */
    function openConfirmDialog({ title, lines, note, okLabel, onConfirm }) {
        const overlay = h('div', { class: 'modal', style: { zIndex: '150' } });
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc); };
        const onEsc = (e) => { if (e.key === 'Escape') close(); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        // Фокус — на «Отмене», а не на «Всё равно записать»: диалог открылся
        // потому, что что-то не в порядке, и Enter по привычке не должен
        // означать «продолжить».
        const cancel = h('button', { class: 'btn btn-outline', onclick: close }, tr('Отмена'));
        overlay.appendChild(h('div', { class: 'modal-card rcal-confirm', style: { width: '460px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('Warning', { size: 16 }), ' ', title),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                ...lines.map(t => h('div', { class: 'rcal-conflict', style: { marginBottom: '8px' } }, t)),
                note ? h('div', { class: 'muted', style: { fontSize: '12.5px' } }, note) : null),
            h('footer', { class: 'modal-foot' },
                h('span', { class: 'grow' }),
                cancel,
                h('button', {
                    class: 'btn btn-primary',
                    onclick: () => { close(); onConfirm(); },
                }, okLabel))));
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onEsc);
        cancel.focus();
    }

    /**
     * ЗАПИСЬ В ЧУЖОЕ ЗДАНИЕ — вторым шагом и ТЕМ ЖЕ calendar_book.
     *
     * Мастер визита пишет визит сам (он же собирает услуги и деньги), и он общий
     * для полудюжины экранов — трогать его ради филиалов нельзя. Поэтому
     * календарь делает свою половину после него: привязывает только что
     * созданную запись к зданию тем же вызовом, что и любой перенос. Проверка
     * занятости, срочная выгрузка и пометка «подтверждается» приходят оттуда же,
     * а не отсюда.
     *
     * Запись ищется по врачу, дню и минуте — ровно по тем трём, которые мастеру
     * и назвали (lockedDoctor + scheduledISO). Не нашли (оператор поменял время
     * внутри мастера) — говорим вслух: запись есть, к зданию не привязана.
     * Промолчать здесь значило бы оставить в чужом здании невидимый приём.
     */
    async function commitToBuilding(res, dayIso, min, letter) {
        await loadAppts();
        const b = buildingByLetter(letter);
        const fresh = state.appts
            .filter(a => !a.origin && a.doctorId === res.id && a.date === dayIso && a.start === min)
            .sort((x, y) => y.id - x.id)[0];
        if (!fresh || !b || !b.id) {
            toast(trf('Запись создана, но привязать её к зданию {b} не удалось — откройте карточку и повторите.',
                { b: buildingName(letter) }), 'fail');
            await reloadAndRepaint();
            return;
        }
        const out = await commit({ visit_id: fresh.id, branch_id: b.id, start: localIso(dayIso, min) });
        const cx = out && out.cross_branch;
        // СЛОВА «ЗАПИСАНО» ЗДЕСЬ НЕТ НИ В ОДНОЙ ВЕТКЕ. Уехало — «отправлено,
        // ждём подтверждения»; не уехало — «не подтверждено». Оператор стоит
        // перед человеком, и обещать за соседнее здание он не должен.
        if (cx && cx.published === false) {
            toast(trf('Не подтверждено: связи со зданием {b} нет. Слот держим здесь, но там о записи ещё не знают — не обещайте пациенту это время.',
                { b: buildingName(letter) }), 'fail');
        } else if (cx) {
            toast(trf('Запись отправлена в здание {b}. Пока оно не подтвердит, карточка помечена «подтверждается».',
                { b: buildingName(letter) }), 'info');
        }
        await reloadAndRepaint();
    }

    async function openCard(a) {
        if (!a.patientId) { toast('У записи нет пациента.', 'info'); return; }
        try {
            const p = await loadPatientById(a.patientId);
            if (p && onNavigate) onNavigate('patient-card', p); else toast('Не удалось открыть карту.', 'fail');
        } catch (e) { toast('Не удалось открыть карту.', 'fail'); }
    }

    // ---- диалог записи: правки + статусы --------------------------------
    function openApptModal(a) {
        const overlay = h('div', { class: 'modal', style: { zIndex: '140' } });
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc); reloadAndRepaint(); };
        const onEsc = (e) => { if (e.key === 'Escape') close(); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

        const _ecss = { fontSize: '13.5px', padding: '7px 9px', border: '1px solid var(--ink-200, #e2e8f0)', borderRadius: '8px', background: '#fff', color: 'var(--ink-800, #1e293b)', width: '100%', boxSizing: 'border-box' };
        const svcSel = h('select', { class: 'rcal-edit', style: _ecss },
            h('option', { value: '' }, tr('— без услуги —')),
            ...(state.servicesList || []).map(s => h('option', Object.assign({ value: s.id }, String(s.id) === String(a.serviceId) ? { selected: true } : {}), s.name || '—')));
        const docSel = h('select', { class: 'rcal-edit', style: _ecss },
            h('option', { value: '' }, tr('— без врача —')),
            ...(state.doctors || []).map(d => h('option', Object.assign({ value: d.id }, String(d.id) === String(a.doctorId) ? { selected: true } : {}), (d.name || '—') + (d.spec ? ' · ' + d.spec : ''))));
        const dateInp = h('input', { type: 'date', class: 'rcal-edit', style: _ecss, value: a.date });
        const timeInp = h('input', { type: 'time', class: 'rcal-edit', style: Object.assign({}, _ecss, { width: '120px' }), value: fmtHM(a.start) });
        const durInp = h('input', { type: 'number', min: '5', step: '5', class: 'rcal-edit', style: Object.assign({}, _ecss, { width: '90px' }), value: String(a.dur) });

        // Длительность подтягивается за услугой: владелец назвал её источником
        // длительности («по умолчанию 15, лабораторные — свои»).
        svcSel.addEventListener('change', () => {
            const s = state.servicesList.find(x => String(x.id) === String(svcSel.value));
            if (s && Number(s.dur) > 0) durInp.value = String(Number(s.dur));
        });

        function editArgs() {
            const dv = dateInp.value || a.date;
            const tv = timeInp.value || fmtHM(a.start);
            return {
                visit_id: a.id,
                start: localIso(dv, hhmmToMin(tv)),
                duration_minutes: Math.max(5, parseInt(durInp.value, 10) || a.dur),
                doctor_id: docSel.value ? Number(docSel.value) : null,
                service_id: svcSel.value ? Number(svcSel.value) : null,
            };
        }

        // ═══ CRM_CALENDAR_MIRROR_V1 — УСЛУГИ ЗАПИСИ В ОКНЕ ПРИЁМА ═══════════
        //
        // Владелец: заявка и календарь — одна запись, «and the services». До
        // прихода услуги записи правят колл-центр и регистратура прямо здесь,
        // узкой дверью сервера (booking_lines_add / booking_line_remove): только
        // «в смете», без счёта и оплаты, без хирургии, — и те же строки сами
        // появляются или снимаются в заявке CRM (booking-mirror.js). Строка уже
        // в счёте или в работе здесь не снимается — это дело кассы.
        const canEditLines = hasActorRole(['admin', 'registrar', 'callcenter'])
            && (a.status === 'scheduled' || a.status === 'confirmed');
        const linesBox = h('div', { 'data-booking-lines': '', style: { display: 'flex', flexDirection: 'column', gap: '4px' } });
        const svcNameMap = () => { const m = {}; for (const s of (state.servicesList || [])) m[s.id] = s.name; return m; };
        async function refreshLines() {
            const rows = await fetchLines([a.id]);
            if (!rows) return;
            const cnames = await consultNames();
            state.linesByVisit[a.id] = rows.map((r) => Object.assign({}, r, { name: lineName(r, svcNameMap(), cnames) || '—' }));
            paintLines();
        }
        function paintLines() {
            clear(linesBox);
            const rows = (state.linesByVisit && state.linesByVisit[a.id]) || [];
            if (!rows.length) linesBox.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, tr('Услуг в записи нет.')));
            for (const r of rows) {
                // Разбор ревью (M4) — подпись по правде: «в счёте» только у
                // выставленной строки, «в работе» у начатой, «товар» у выданного
                // со склада. Снять здесь можно только свободную УСЛУГУ.
                const product = r.clinic_item_id != null;
                const free = !product && r.status === 'added' && r.invoice_item_id == null;
                const why = product ? tr('товар') : (r.invoice_item_id != null ? tr('в счёте') : (r.status !== 'added' ? tr('в работе') : null));
                linesBox.appendChild(h('div', { class: 'row', 'data-booking-line': String(r.id), style: { gap: '8px', alignItems: 'center', fontSize: '13.5px' } },
                    h('span', { style: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' } }, r.name),
                    why ? h('span', { class: 'muted', 'data-line-state': '', style: { fontSize: '12.5px' } }, why) : null,
                    canEditLines && free ? h('button', {
                        type: 'button', class: 'btn btn-sm', title: tr('Снять услугу с записи'), 'aria-label': tr('Снять услугу с записи'),
                        style: { color: 'var(--crit-700, #b91c1c)' },
                        onclick: async (ev) => {
                            // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                            // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                            const btn = ev.currentTarget;
                            btn.disabled = true;
                            const { error } = await supabase.rpc('booking_line_remove', { visit_service_id: r.id });
                            if (error) { toast(error.message || String(error), 'fail'); btn.disabled = false; return; }
                            toast(tr('Услуга снята с записи.'), 'ok');
                            await refreshLines();
                        },
                    }, Icon('X', { size: 12 })) : null));
            }
        }
        paintLines();
        const addSel = h('select', { class: 'rcal-edit', 'data-booking-add': '', style: _ecss },
            h('option', { value: '' }, tr('— добавить услугу —')),
            ...(state.servicesList || []).map((s) => h('option', { value: 's:' + s.id }, s.name || '—')));
        consultNames().then(() => {
            for (const c of (state.consultList || [])) addSel.appendChild(h('option', { value: 'c:' + c.id }, c.name));
        });
        // DIAG_ROUTE_V1 (D1, решение владельца 2026-11-03) — ИСПОЛНИТЕЛЬ СТРОКИ «ДОБАВИТЬ».
        // Прежде услуга «без врача» ложилась сюда без исполнителя ВСЕГДА — даже в запись
        // самого сонолога — и в кабинете её не видел никто (SERVICE_SCOPE_V3). Теперь у
        // каждой услуги, кроме групп «Лаборатория» и «Процедуры», исполнитель выбирается
        // здесь: отмеченные ей в «Услугах и ставках», иначе все врачи; один — сам.
        const perfSel = h('select', { class: 'rcal-edit', 'data-booking-performer': '', style: Object.assign({}, _ecss, { display: 'none' }) });
        const addSvcOf = () => {
            const v = String(addSel.value || '');
            return v.startsWith('s:') ? (state.servicesList || []).find((x) => String(x.id) === v.slice(2)) || null : null;
        };
        const paintPerf = () => {
            clear(perfSel);
            const svc = addSvcOf();
            if (!svc || !performerRequired(svc)) { perfSel.style.display = 'none'; perfSel.value = ''; return; }   // LAB_NO_DOCTOR_V1
            const pool = doctorPoolFor(state.performers || [], svc);
            perfSel.appendChild(h('option', { value: '' }, pool.length ? tr('— выберите врача —') : tr('нет врачей для этой услуги')));
            for (const d of pool) perfSel.appendChild(h('option', { value: String(d.id) }, (d.full_name || '—') + (d.specialty ? ' · ' + d.specialty : '')));
            const one = soleCandidate(pool);
            perfSel.value = one ? String(one.id) : '';
            perfSel.style.display = '';
        };
        addSel.addEventListener('change', paintPerf);
        const addBtn = h('button', {
            type: 'button', class: 'btn btn-sm btn-outline',
            onclick: async (ev) => {
                // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                const btn = ev.currentTarget;
                const v = String(addSel.value || '');
                if (!v) return;
                const id = Number(v.slice(2));
                // Разбор ревью (M3) — врач записи ставится только той строке,
                // которой без врача не бывает (консультация, услуга с
                // requires_doctor). Анализ крови «к терапевту» не пишем.
                // DIAG_ROUTE_V1 (D1) — у услуги исполнитель — выбранный в perfSel, не врач записи.
                const svc = (state.servicesList || []).find((x) => String(x.id) === String(id));
                const consult = v.startsWith('c:');
                const perfNeeded = !consult && performerRequired(svc || { id });   // LAB_NO_DOCTOR_V1
                if (perfNeeded && !perfSel.value) {
                    toast(trf('Укажите врача для услуги «{name}»', { name: (svc && svc.name) || '' }), 'fail');
                    return;
                }
                btn.disabled = true;
                const doctorId = consult ? (docSel.value ? Number(docSel.value) : (a.doctorId || null))
                    : (perfNeeded ? Number(perfSel.value) : null);
                const line = consult ? { consultation_type_id: id, doctor_id: doctorId } : { service_id: id, doctor_id: doctorId };
                const { error } = await supabase.rpc('booking_lines_add', { visit_id: a.id, patient_id: a.patientId || undefined, lines: [line] });
                btn.disabled = false;
                if (error) { toast(error.message || String(error), 'fail'); return; }
                addSel.value = '';
                paintPerf();
                toast(tr('Услуга добавлена к записи.'), 'ok');
                await refreshLines();
            },
        }, Icon('Plus', { size: 12 }), ' ', tr('Добавить'));
        const linesSection = h('div', { style: { padding: '8px 0', borderBottom: '1px solid var(--ink-50)' } },
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '4px' } }, tr('Услуги записи')),
            linesBox,
            canEditLines ? h('div', { class: 'row', style: { gap: '8px', marginTop: '6px', alignItems: 'center' } }, addSel, perfSel, addBtn) : null);

        const pillsBox = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } });
        function paintPills() {
            clear(pillsBox);
            for (const k of STATUS_ORDER) {
                const m = STATUS_META[k];
                pillsBox.appendChild(h('button', {
                    class: 'rcal-stbtn' + (a.status === k ? ' on' : ''), type: 'button',
                    onclick: async (ev) => {
                        // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                        // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                        const btn = ev.currentTarget;
                        btn.disabled = true;
                        // Смена статуса идёт ТЕМ ЖЕ обработчиком: возврат
                        // отменённой записи в «Записан» обязан спросить, свободен
                        // ли ещё её слот.
                        const args = { visit_id: a.id, start: localIso(a.date, a.start), status: k };
                        const ok = await commit(args, { onSlotTaken: (err) => offerEmergency(args, err, () => { a.status = k; paintPills(); }) });
                        if (ok) { a.status = k; toast(trf('Статус: {status}', { status: tr(m.label) })); paintPills(); }
                        else btn.disabled = false;
                    },
                }, h('span', { class: 'rcal-dot', style: { background: m.color } }), tr(m.label)));
            }
        }
        paintPills();

        const row = (label, value) => h('div', { class: 'row', style: { gap: '10px', padding: '7px 0', borderBottom: '1px solid var(--ink-50)', fontSize: '13.5px', alignItems: 'baseline' } },
            h('span', { class: 'muted', style: { flex: '0 0 110px', fontSize: '12.5px' } }, label),
            h('span', { style: { fontWeight: 500 } }, value || '—'));
        const editRow = (label, control) => h('div', { style: { padding: '8px 0', borderBottom: '1px solid var(--ink-50)' } },
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '4px' } }, label), control);

        overlay.appendChild(h('div', { class: 'modal-card', style: { width: '480px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('Calendar', { size: 16 }), ' ', tr('Запись')),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                h('div', { class: 'row', style: { gap: '11px', alignItems: 'center', marginBottom: '12px' } },
                    Avatar({ initials: initials(a.patient), color: avColor(a.patientId || a.patient) }),
                    h('div', { style: { minWidth: 0 } },
                        h('div', { style: { fontWeight: 700, fontSize: '13.5px' } }, a.patient),
                        a.phone ? h('div', { class: 'muted', style: { fontSize: '12.5px' } }, a.phone) : null)),
                // CRM_REAL_BOOKING_V1 — ЧЕЙ ЭТО ЗВОНОК. Номер заявки стоит
                // рядом с пациентом и услугой, потому что отвечает на тот же
                // вопрос «кто это и зачем»: по нему заявку открывают в
                // колл-центре и читают, о чём с человеком договаривались.
                crmRequestOf(a) ? row(tr('Колл-центр'), trf('Заявка №{n}', { n: crmRequestOf(a) })) : null,
                editRow(tr('Услуга'), svcSel),
                linesSection,
                editRow(tr('Врач'), docSel),
                a.roomId ? row(tr('Кабинет'), roomName(a.roomId)) : null,
                editRow(tr('Дата'), dateInp),
                editRow(tr('Время и длительность'), h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                    timeInp, durInp, h('span', { class: 'muted', style: { fontSize: '12.5px' } }, tr('мин')))),
                h('div', { class: 'rcal-sechead' }, 'Статус приёма'),
                pillsBox,
                h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '12px' } },
                    'Перетащите запись в сетке, чтобы перенести время, день или ресурс.')),
            h('footer', { class: 'modal-foot' },
                h('button', {
                    class: 'btn', style: { color: 'var(--crit-700)' }, onclick: async (ev) => {
                        // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                        // event.currentTarget уже null, и разблокировка кнопки не срабатывала.
                        const btn = ev.currentTarget;
                        btn.disabled = true;
                        const ok = await commit({ visit_id: a.id, start: localIso(a.date, a.start), status: 'cancelled' });
                        if (ok) { toast('Запись отменена'); close(); } else btn.disabled = false;
                    },
                }, 'Отменить запись'),
                h('span', { class: 'grow' }),
                h('button', { class: 'btn btn-outline', onclick: () => { overlay.remove(); document.removeEventListener('keydown', onEsc); openCard(a); } },
                    Icon('ID', { size: 13 }), ' ', tr('Карта пациента')),
                h('button', {
                    class: 'btn btn-primary', onclick: async (ev) => {
                        // BUTTON_REENABLE_V1 — кнопка берётся ДО ожидания: после await
                        // event.currentTarget уже null — в т.ч. внутри onSlotTaken,
                        // колбэка, который commit() вызывает уже после своего await.
                        const btn = ev.currentTarget;
                        btn.disabled = true;
                        const args = editArgs();
                        const ok = await commit(args, { onSlotTaken: (err) => { btn.disabled = false; offerEmergency(args, err, close); } });
                        if (ok) { toast('Запись сохранена'); close(); } else btn.disabled = false;
                    },
                }, 'Готово'))));
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onEsc);
    }

    // ---- подсказка со статусом ------------------------------------------
    let _tipEl = null;
    function hideTip() { if (_tipEl) { _tipEl.remove(); _tipEl = null; } }
    function showTip(a, rect) {
        hideTip();
        if (_drag) return;
        const m = STATUS_META[a.status];
        const cx = apptCross(a);
        const line = (icon, text) => h('div', { class: 'row', style: { gap: '7px', fontSize: '12.5px', alignItems: 'baseline' } },
            h('span', { style: { color: 'var(--ink-400)', flex: '0 0 14px' } }, Icon(icon, { size: 12 })), h('span', null, text));
        _tipEl = h('div', { class: 'rcal-tip' },
            h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '6px' } },
                h('span', { style: { fontWeight: 700, fontSize: '12.5px', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, a.patient),
                h('span', { class: 'rcal-tip-st', 'data-status': a.status },
                    h('span', { class: 'rcal-dot', style: { background: m.color } }), tr(m.label))),
            line('Clock', fmtHM(a.start) + '–' + fmtHM(a.start + a.dur) + ' · ' + trf('{n} мин', { n: a.dur })),
            a.service ? line('Doc', a.service) : null,
            a.doctorId ? line('Stethoscope', doctorName(a.doctorId)) : null,
            a.roomId ? line('Grid', roomName(a.roomId)) : null,
            a.phone ? line('Phone', a.phone) : null,
            state.period > 1 ? line('Calendar', ruDay(a.date)) : null,
            // Межфилиальное — в подсказке целиком и словами: на карточке для
            // этого места нет, а решение «звонить или не звонить» принимают
            // именно здесь.
            cx && cx.building && cx.building !== myLetter()
                ? line('Building', trf('Здание {b}', { b: buildingName(cx.building) })) : null,
            cx && cx.foreign && cx.as_of
                ? line('Clock', trf('данные на {t}', { t: hhmmOf(cx.as_of) })) : null,
            cx && cx.confirming
                ? line('Warning', trf('Ждём подтверждения здания {b}', { b: buildingName(cx.cross || cx.building) })) : null,
            cx && cx.collision && cx.collision.loses
                ? line('Warning', trf('Эта запись позже — время занято записью здания {b}. Позвоните пациенту.', { b: buildingName(cx.collision.building) })) : null,
            cx && cx.collision && !cx.collision.loses
                ? line('Warning', trf('Это же время заняли в здании {b}, но позже — приём остаётся за этим пациентом.', { b: buildingName(cx.collision.building) })) : null,
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '6px' } }, 'Клик — детали · тяни — перенести'));
        document.body.appendChild(_tipEl);
        const tw = 270;
        let left = rect.right + 8;
        if (left + tw > window.innerWidth - 8) left = rect.left - tw - 8;
        _tipEl.style.left = Math.max(8, left) + 'px';
        _tipEl.style.top = Math.max(8, Math.min(rect.top, window.innerHeight - 220)) + 'px';
    }

    // ---- перетаскивание: перенос и растягивание -------------------------
    // Оба заканчиваются ОДНИМ вызовом calendar_book — тем же, что и «Готово» в
    // диалоге. Экран не решает, свободно ли: он показывает, куда тянут, и
    // спрашивает сервер, когда отпустили.
    let _drag = null;
    function startDrag(e, a, el, mode) {
        e.preventDefault(); e.stopPropagation();
        hideTip();
        const ppm = pxPerMin(state.step);
        const lanes = [...gridWrapEl.querySelectorAll('.rcal-lane')].map(L => ({ el: L, rect: L.getBoundingClientRect(), res: L.dataset.res, day: L.dataset.day }));
        _drag = {
            a, el, mode, ppm, lanes, startY: e.clientY, startX: e.clientX,
            origStart: a.start, origDur: a.dur, curStart: a.start, curDur: a.dur,
            curRes: (state.resType === 'doctor' ? a.doctorId : a.roomId), curDay: a.date, moved: false,
        };
        document.addEventListener('mousemove', onDragMove);
        document.addEventListener('mouseup', onDragUp);
    }
    function onDragMove(e) {
        const d = _drag; if (!d) return;
        if (!d.moved && Math.abs(e.clientY - d.startY) + Math.abs(e.clientX - d.startX) < 4) return;
        d.moved = true;
        d.el.classList.add('dragging');
        const dMin = Math.round((e.clientY - d.startY) / d.ppm / state.step) * state.step;
        if (d.mode === 'resize') {
            d.curDur = Math.max(state.step, Math.min(d.origDur + dMin, canvas.to - d.curStart));
            d.el.style.height = (d.curDur * d.ppm - 2) + 'px';
            return;
        }
        d.curStart = Math.max(canvas.from, Math.min(d.origStart + dMin, canvas.to - d.origDur));
        d.el.style.top = ((d.curStart - canvas.from) * d.ppm) + 'px';
        const lane = d.lanes.find(L => e.clientX >= L.rect.left && e.clientX < L.rect.right);
        if (lane && (lane.res !== String(d.curRes) || lane.day !== d.curDay)) {
            d.curRes = lane.res; d.curDay = lane.day;
            lane.el.appendChild(d.el);
        }
    }
    async function onDragUp() {
        const d = _drag; _drag = null;
        document.removeEventListener('mousemove', onDragMove);
        document.removeEventListener('mouseup', onDragUp);
        if (!d) return;
        d.el.classList.remove('dragging');
        if (!d.moved) { openApptModal(d.a); return; }

        const args = { visit_id: d.a.id };
        let done;
        if (d.mode === 'resize') {
            args.start = localIso(d.a.date, d.a.start);
            args.duration_minutes = d.curDur;
            done = () => toast(trf('Длительность: {n} мин', { n: d.curDur }));
        } else {
            args.start = localIso(d.curDay, d.curStart);
            const origRes = state.resType === 'doctor' ? d.a.doctorId : d.a.roomId;
            if (d.curRes != null && String(d.curRes) !== String(origRes)) {
                const val = d.curRes === UNASSIGNED_ID ? null : Number(d.curRes);
                if (state.resType === 'doctor') args.doctor_id = val; else args.room_id = val;
            }
            done = () => toast(trf('Перенесено: {day}, {time}', { day: ruDay(d.curDay), time: fmtHM(d.curStart) }));
        }
        const ok = await commit(args, { onSlotTaken: (err) => offerEmergency(args, err, () => reloadAndRepaint()) });
        if (ok) done();
        reloadAndRepaint();   // отказ — карточка возвращается на своё место
    }

    // ---- render ---------------------------------------------------------
    /**
     * RCAL_TRIM_V1 — квадратик у фамилии / кабинета. Был `style.background =
     * avColor(...)`, но avColor() отдаёт ИМЯ КЛАССА ('av-3'), а не цвет: браузер
     * отбрасывал такой фон, и белые инициалы стояли на светлой шапке — «К1» почти
     * не было видно. Теперь у врача — его пастель (PASTEL_IDENTITY_V1, та же, что
     * у его карточек в сетке) с читаемыми инициалами, у кабинета — нейтральный
     * квадрат с иконкой типа: цвет в сетке кабинетов — это врач, а не кабинет.
     */
    function resAvatar(res) {
        if (state.resType === 'room' && res.id !== UNASSIGNED_ID) {
            return h('span', { class: 'rcal-av rcal-av-room' }, Icon(ROOM_TYPE_ICON[res.napr] || 'Building', { size: 16 }));
        }
        const hue = state.resType === 'doctor' && res.id !== UNASSIGNED_ID ? pastelFor(res.id) : '';
        return h('span', { class: 'rcal-av' + (hue ? ' ' + hue : '') }, initials(res.name));
    }

    let railListEl, gridWrapEl, countEl, naprSelEl, dayLabelEl, dateInputEl, branchSelEl;
    let miniEl, stepperEl, stepSelEl;
    // Полотно, посчитанное под то, что реально надо показать.
    let canvas = { from: CANVAS_FROM, to: CANVAS_TO };

    // RCAL_TRIM_V1 (3.22.0) — полотно = окна и записи ВЫБРАННЫХ колонок в ПОКАЗАННЫЕ дни,
    // по шагу сетки. Раньше: все окна всех ресурсов и пол 08:00–20:00, по целым часам —
    // и сверху стоял час штриховки, хотя все выбранные кабинеты открываются в 09:00.
    // Шаг (5…60) делит час, поэтому клетки по-прежнему встают на часы (.hr).
    function recomputeCanvas() {
        const step = Math.max(5, Number(state.step) || 15);
        const days = new Set(colDays());
        const sel = resources().filter(r => state.selected.has(r.id));
        const selIds = new Set(sel.map(r => r.id));
        const resKey = state.resType === 'doctor' ? 'doctorId' : 'roomId';
        let from = Infinity, to = -Infinity;
        for (const r of sel) {
            for (const d of days) {
                const w = windowFor(r, d);
                if (!w || !(w.to > w.from)) continue;
                from = Math.min(from, w.from);
                to = Math.max(to, w.to);
            }
        }
        // Запись за пределами окна (приём в 21:00) должна быть видна — полотно растёт под неё.
        for (const a of state.appts) {
            if (!state.showCancelled && a.status === 'cancelled') continue;
            if (!days.has(a.date) || !inBranch(a)) continue;
            if (!selIds.has(a[resKey] || UNASSIGNED_ID)) continue;
            from = Math.min(from, a.start);
            to = Math.max(to, a.start + a.dur);
        }
        // SLOT_BUSY_LINES_V1 — и блок строки визита в колонке врача.
        for (const r of sel) {
            for (const d of days) {
                for (const b of lineBusyFor(r.id, d)) { from = Math.min(from, b.from_min); to = Math.max(to, b.to_min); }
            }
        }
        if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) { from = CANVAS_FROM; to = CANVAS_TO; }
        canvas = { from: Math.max(0, Math.floor(from / step) * step), to: Math.min(24 * 60, Math.ceil(to / step) * step) };
        if (canvas.to <= canvas.from) canvas = { from: CANVAS_FROM, to: CANVAS_TO };
    }

    /** Записей у ресурса в открытый день — число рядом с фамилией в рейке. */
    function railCount(r) {
        const key = state.resType === 'doctor' ? 'doctorId' : 'roomId';
        return state.appts.filter(a => a.date === state.dayIso && a.status !== 'cancelled'
            && (r.id === UNASSIGNED_ID ? !a[key] : a[key] === r.id)).length;
    }

    /**
     * РЕЙКА ПО ЗДАНИЯМ — то, что владелец показал на референсе: «MEDION LABZAK ·
     * ML 3/6». Заголовок группы несёт название здания, букву и сколько врачей
     * этого здания отмечено из скольких — операторy это отвечает на «а у меня
     * вообще выбраны врачи второго корпуса?» без пересчёта галочек глазами.
     *
     * Когда здание одно (обычная клиника), заголовков нет вовсе: одна группа с
     * одинаковой подписью над всем списком — это не структура, а шум.
     */
    function repaintRailList() {
        clear(railListEl);
        const list = filteredRail();
        if (countEl) countEl.textContent = String(state.selected.size);
        if (!list.length) {
            railListEl.appendChild(h('div', { class: 'muted', style: { padding: '16px', fontSize: '12.5px' } },
                state.onlyWorking ? tr('Никто из них сегодня не принимает.') : tr('Ничего не найдено')));
            return;
        }
        const groups = groupByBranch(list, {
            letterOf: (r) => (state.resType === 'doctor' ? letterOfBranchId(r.branchId) : myLetter()),
            selected: state.selected,
        });
        const manyBuildings = buildings().length > 1;
        for (const g of groups) {
            if (manyBuildings) {
                railListEl.appendChild(h('div', { class: 'rcal-grp' },
                    h('span', { class: 'rcal-grp-nm' },
                        g.letter ? buildingName(g.letter) : tr('Здание не указано'),
                        g.letter ? h('span', { class: 'rcal-grp-l' }, g.letter) : null),
                    h('span', { class: 'rcal-grp-n', title: tr('Отмечено из показанных') },
                        `${g.selectedCount}/${g.items.length}`)));
            }
            for (const r of g.items) {
                const on = state.selected.has(r.id);
                const n = on ? railCount(r) : 0;
                railListEl.appendChild(h('label', { class: 'rcal-pick' + (on ? ' on' : '') },
                    h('input', {
                        type: 'checkbox', checked: on ? true : null,
                        onchange: () => {
                            if (state.selected.has(r.id)) state.selected.delete(r.id); else state.selected.add(r.id);
                            persist(); repaintRailList(); repaintMini(); reloadWindowsAndRepaint();
                        },
                    }),
                    resAvatar(r),
                    h('span', { class: 'rcal-pick-tx' },
                        h('span', { class: 'rcal-pick-nm' }, r.name),
                        h('span', { class: 'rcal-pick-sp' }, [r.spec, r.place].filter(Boolean).join(' · '))),
                    n ? h('span', { class: 'rcal-pick-cnt', title: tr('Записей в открытый день') }, String(n)) : null));
            }
        }
    }

    /**
     * МИНИ-МЕСЯЦ. Точка под днём означает «в этот день у выбранных ресурсов
     * есть записи»; выбранный день и весь показанный период подсвечены, чтобы
     * «показываю три дня» было видно на календаре, а не только в счётчике.
     *
     * Точки считаются из ОДНОГО ответа на месяц (loadMonth) — пересчёт под
     * новый набор врачей идёт здесь, без похода на сервер.
     */
    function repaintMini() {
        if (!miniEl) return;
        clear(miniEl);
        const sel = [...state.selected].filter(id => id !== UNASSIGNED_ID);
        const key = state.resType === 'doctor' ? 'doctorId' : 'roomId';
        const marks = countByDay(state.monthItems.map(it => ({ day: it.day, resId: it[key], status: it.status })),
            { ids: sel, showCancelled: state.showCancelled });
        const { cells } = monthGrid(state.miniYear, state.miniMonth);
        const selIso = state.dayIso, today = todayIso();
        const range = new Set(colDays());

        const nav = (delta, icon, label) => h('button', {
            class: 'rcal-mini-nav', type: 'button', title: label, 'aria-label': label,
            onclick: async () => {
                const d = new Date(state.miniYear, state.miniMonth + delta, 1);
                state.miniYear = d.getFullYear(); state.miniMonth = d.getMonth();
                await loadMonth(); repaintMini(); repaintGrid();
            },
        }, Icon(icon, { size: 14 }));

        miniEl.appendChild(h('div', { class: 'rcal-mini-h' },
            h('b', null, `${monthName(state.miniMonth, { standalone: true })} ${state.miniYear}`),
            h('span', { class: 'rcal-mini-navs' }, nav(-1, 'ChevronLeft', tr('Предыдущий месяц')), nav(1, 'ChevronRight', tr('Следующий месяц')))));
        miniEl.appendChild(h('div', { class: 'rcal-mini-dow' },
            ...MINI_WD.map(wd => h('span', null, tr(RU_WD_S[wd])))));

        const daysBox = h('div', { class: 'rcal-mini-days' });
        for (const c of cells) {
            const n = marks[c.iso] || 0;
            daysBox.appendChild(h('button', {
                type: 'button',
                class: 'rcal-mini-d' + (c.inMonth ? '' : ' out') + (c.iso === today ? ' today' : '')
                    + (c.iso === selIso ? ' sel' : '') + (range.has(c.iso) ? ' inr' : '') + (n ? ' has' : ''),
                title: n ? trf('Записей: {n}', { n }) : tr('Записей нет'),
                onclick: () => {
                    state.dayIso = c.iso;
                    if (dateInputEl) dateInputEl.value = c.iso;
                    if (dayLabelEl) dayLabelEl.textContent = mainLabel();
                    repaintMini(); reloadAndRepaint();
                },
            }, String(c.day), h('span', { class: 'rcal-mini-dot' })));
        }
        miniEl.appendChild(daysBox);
    }

    /**
     * ШАГ «— N дней +». Кнопка «+» гаснет не молча: рядом написано, ЧТО
     * упёрлось — неделя или ширина сетки (rcal-layout.js dayStepBlock).
     */
    function repaintStepper() {
        if (!stepperEl) return;
        clear(stepperEl);
        const selCount = resources().filter(r => state.selected.has(r.id)).length;
        const block = dayStepBlock(state.period, selCount);
        const setPeriod = (n) => {
            state.period = n; persist();
            if (dayLabelEl) dayLabelEl.textContent = mainLabel();
            repaintStepper(); repaintMini(); reloadAndRepaint();
        };
        stepperEl.appendChild(h('button', {
            class: 'rcal-step-b', type: 'button', title: tr('Меньше дней'), 'aria-label': tr('Меньше дней'),
            disabled: state.period <= 1 ? true : null,
            onclick: () => setPeriod(Math.max(1, state.period - 1)),
        }, Icon('Minus', { size: 13 })));
        stepperEl.appendChild(h('span', { class: 'rcal-step-n' },
            h('b', null, String(state.period)), ' ', tr(daysWord(state.period))));
        stepperEl.appendChild(h('button', {
            class: 'rcal-step-b', type: 'button', 'aria-label': tr('Больше дней'),
            disabled: block ? true : null,
            title: block === 'week'
                ? trf('Дальше недели сетку не растягиваем: {n} дней уже не прочитать целиком — выберите день в календаре.', { n: MAX_DAYS })
                : (block === 'columns'
                    ? trf('Больше не поместится: {n} колонок — предел читаемой сетки. Снимите отметки с врачей или уменьшите число дней.', { n: MAX_COLUMNS })
                    : tr('Больше дней')),
            onclick: () => setPeriod(Math.min(maxDaysFor(selCount), state.period + 1)),
        }, Icon('Plus', { size: 13 })));
    }

    /** «1 день / 2 дня / 5 дней» — склеить нельзя, поэтому три отдельных ключа. */
    function daysWord(n) {
        const m = n % 10, h100 = n % 100;
        if (h100 >= 11 && h100 <= 14) return 'дней';
        if (m === 1) return 'день';
        if (m >= 2 && m <= 4) return 'дня';
        return 'дней';
    }

    /**
     * ПЕРЕКЛЮЧАТЕЛЬ ЗДАНИЙ. Прячется, когда зданий одно: выпадающий список с
     * единственным пунктом — это не выбор, а лишний вопрос к оператору.
     */
    function refreshBranchOptions() {
        if (!branchSelEl) return;
        const list = buildings();
        clear(branchSelEl);
        branchSelEl.appendChild(h('option', { value: '' }, tr('Все здания')));
        for (const b of list) {
            branchSelEl.appendChild(h('option', {
                value: b.letter, selected: b.letter === state.branch ? true : null,
            }, b.name || b.letter));
        }
        branchSelEl.style.display = list.length > 1 ? '' : 'none';
    }

    function refreshNaprOptions() {
        if (!naprSelEl) return;
        const naprs = [...new Set(resources().map(r => r.napr).filter(Boolean))];
        clear(naprSelEl);
        naprSelEl.appendChild(h('option', { value: '' }, tr('Все направления')));
        // RCAL_TRIM_V1 — у кабинетов направление — ключ типа: в списке показываем слово.
        for (const n of naprs) naprSelEl.appendChild(h('option', { value: n, selected: n === state.napr ? true : null }, state.resType === 'room' ? roomTypeLabel(n) : n));
    }

    function mainLabel() {
        const s = isoToLocalDay(state.dayIso);
        if (state.period === 1) return ruDay(state.dayIso);
        const e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + state.period - 1);
        return `${s.getDate()} ${monthName(s.getMonth())} – ${e.getDate()} ${monthName(e.getMonth())} ${e.getFullYear()}`;
    }
    function shiftDay(n) {
        const d = isoToLocalDay(state.dayIso); d.setDate(d.getDate() + n); state.dayIso = dateToIso(d);
        if (dateInputEl) dateInputEl.value = state.dayIso;
        if (dayLabelEl) dayLabelEl.textContent = mainLabel();
        reloadAndRepaint();
    }
    function colDays() {
        const s = isoToLocalDay(state.dayIso);
        return Array.from({ length: state.period }, (_, i) => dateToIso(new Date(s.getFullYear(), s.getMonth(), s.getDate() + i)));
    }

    function laneBody(res, dayIso, firstOfDay) {
        const ppm = pxPerMin(state.step);
        const laneH = (canvas.to - canvas.from) * ppm;
        const body = h('div', { class: 'rcal-lane' + (firstOfDay ? ' rcal-dayfirst' : ''), style: { height: laneH + 'px' } });
        body.dataset.res = res.id;
        body.dataset.day = dayIso;

        const win = windowFor(res, dayIso);
        // ПОДПИСЬ СЛОТА — «ML · по записи» / «MFH · живая очередь» из
        // референса. Она отвечает на вопрос, из-за которого оператор ошибается
        // чаще всего: у этого врача время продают или к нему просто приходят.
        // Режим — настоящий scheduling_mode сотрудника (тот же, по которому
        // мастер визита прячет выбор времени), а не украшение.
        //
        // БУКВА ЗДАНИЯ ПОЯВЛЯЕТСЯ, ТОЛЬКО КОГДА ЗДАНИЙ НЕСКОЛЬКО. В обычной
        // клинике она была бы одинаковой во всех клетках всех колонок, то есть
        // не информацией, а фоном — то же правило, что у карточки приёма.
        const label = showsSlotLabel(state.step) && res.id !== UNASSIGNED_ID;
        const letter = state.resType === 'doctor' ? (letterOfBranchId(res.branchId) || myLetter()) : myLetter();
        const modeText = slotMode(res) === MODE_LIVE_QUEUE ? tr('живая очередь') : tr('по записи');
        const showLetter = buildings().length > 1 && !!letter;
        // SLOT_LABEL_HOURLY_V1 (владелец, 2026-11-08: «too sharp to eyes») —
        // подпись в КАЖДОЙ четверти часа давала стену одинакового текста на
        // весь экран. Теперь она стоит раз в час и на первой рабочей клетке
        // после нерабочего промежутка (приём с 09:15 не остаётся без неё).
        // OFFHOURS_LABEL_EVERY_STEP_V1 (3.22.0, ревью) — подпись «Не работает» не
        // зависит от высоты строки: заливка закрытого часа намеренно тихая
        // (владелец отверг штриховку и тонкие линии), и смысл несёт только этот
        // текст. На шаге 5 и 10 минут его не было вовсе — правило высоты строки
        // для подписи слота гасило и её. В низкой клетке текст выходит за неё
        // вниз, на соседние клетки того же закрытого промежутка (.rcal-off-info).
        // Дорожка «Не назначено» графика не имеет — «не работает» там неправда.
        const offLabel = res.id !== UNASSIGNED_ID;
        let prevOff = null;   // null — «до первой клетки»: и рабочая, и закрытая подписываются
        // SLOT_LABEL_SPACING_V1 (3.22.0, ревью) — минута последней подписи дорожки:
        // повтор на целом часе — не ближе часа к ней (полотно с 08:40 при шаге 20
        // подписывало 08:40 и 09:00 соседними рядами; то же — после перерыва до :45).
        let lastLabel = -Infinity;
        for (let m = canvas.from; m < canvas.to; m += state.step) {
            const off = isOffHour(win, m);
            const hourly = m % 60 === 0 && m - lastLabel >= 60;
            // Начало промежутка (первая клетка полотна, первая рабочая после
            // закрытого, первая закрытая после рабочего) подписывается всегда.
            const startsRun = prevOff !== off;
            const labelHere = label && !off && (startsRun || hourly);
            // OFFHOURS_CALM_V3 — закрытый час теперь тихая заливка, а не
            // штриховка; что он закрыт, говорит подпись на первой его клетке.
            // OFFHOURS_LABEL_EVERY_STEP_V1 — и на каждом целом часе внутри длинного
            // промежутка (обед, полдня): прокрутил — и подпись снова на экране.
            const offLabelHere = offLabel && off && (startsRun || hourly);
            if (labelHere || offLabelHere) lastLabel = m;
            prevOff = off;
            body.appendChild(h('div', {
                class: 'rcal-slot' + (off ? ' off' : '') + (m % 60 === 0 ? ' hr' : ''),
                // Минута клетки — на самой клетке. Дорожка уже подписана
                // ресурсом и днём (dataset выше); без минуты «куда именно
                // нажали» приходилось выводить из порядка клеток, а полотно
                // сетки раздвигается под окна и записи.
                'data-min': String(m),
                style: { height: (state.step * ppm) + 'px' },
                onclick: () => { if (off) { toast('Вне рабочих часов.', 'info'); return; } bookAt(res, dayIso, m); },
            }, labelHere
                ? h('span', { class: 'rcal-slot-info' },
                    showLetter ? h('b', null, letter) : null,
                    showLetter ? ' · ' : null,
                    modeText)
                : offLabelHere ? h('span', { class: 'rcal-off-info' }, tr('Не работает'))
                : null));
        }
        if (dayIso === todayIso()) {
            const nm = minutesOfLocal(new Date());
            if (nm >= canvas.from && nm <= canvas.to) body.appendChild(h('div', { class: 'rcal-now', style: { top: ((nm - canvas.from) * ppm) + 'px' } }));
        }

        const resKey = state.resType === 'doctor' ? 'doctorId' : 'roomId';
        const matchRes = (a) => res.id === UNASSIGNED_ID ? !a[resKey] : a[resKey] === res.id;
        // ПОИСК ПО ЗАПИСЯМ (верхняя панель референса) сужает СЕТКУ, а не рейку:
        // ищут «где сегодня Ахмедов», и ответ — карточка на своём месте в своей
        // колонке, а не отдельный список, из которого не видно ни времени
        // соседей, ни свободного окна рядом.
        const aq = state.apptQ.trim().toLowerCase();
        const items = state.appts.filter(a => matchRes(a) && a.date === dayIso && inBranch(a)
            && (state.showCancelled || a.status !== 'cancelled')
            && (!aq || (a.patient + ' ' + a.service + ' ' + (a.phone || '')).toLowerCase().includes(aq)));
        for (const a of items) {
            const vs = Math.max(a.start, canvas.from), ve = Math.min(a.start + a.dur, canvas.to);
            if (ve <= vs) continue;
            const meta = STATUS_META[a.status];
            const cx = apptCross(a);
            const clash = cx && cx.collision && cx.collision.loses;
            const block = h('div', {
                // PASTEL_IDENTITY_V1 — заливка по ВРАЧУ, устойчиво: pastelFor()
                // считает оттенок из doctor_id, поэтому один и тот же врач
                // одного цвета и завтра, и на соседней машине. Без врача класса
                // нет — карточка остаётся белой, личности у неё пока нет.
                // Статус заливкой НЕ передаётся: он ниже, полоской слева.
                class: 'rcal-appt' + (a.status === 'cancelled' ? ' rcal-appt-x' : '')
                    + (a.doctorId ? ' ' + pastelFor(a.doctorId) : '')
                    + (cx && cx.foreign ? ' rcal-appt-far' : '')
                    + (cx && cx.confirming ? ' rcal-appt-wait' : '')
                    + (clash ? ' rcal-appt-clash' : ''),
                'data-status': a.status,
                // Стили межфилиальных состояний ЗДЕСЬ, а не в admin.css: пунктир
                // «ждём подтверждения» и рамка «двойная запись» — свойства
                // ЭТОГО экрана и больше ничьи, а таблица стилей общая.
                style: Object.assign(
                    { top: ((vs - canvas.from) * ppm) + 'px', height: (Math.max((ve - vs) * ppm, 22) - 2) + 'px', borderLeft: `3px solid ${meta.color}` },
                    cx && cx.confirming ? { outline: '1px dashed var(--warn-500, #f59e0b)', outlineOffset: '-1px' } : {},
                    clash ? { outline: '2px solid var(--crit-500, #ef4444)', outlineOffset: '-2px' } : {},
                ),
            },
                // ПЕРВАЯ СТРОКА — ВРЕМЯ И ВРАЧ, В ОДНУ СТРОКУ.
                //
                // Раньше это были две строки из четырёх (время, пациент, врач,
                // услуга), и в карточку получасового приёма четыре строки
                // ФИЗИЧЕСКИ НЕ ВЛЕЗАЛИ: нижняя обрезалась на полбуквы. Обрезанная
                // строка — это не «мелкий шрифт», это неизвестно что: обрезаться
                // могла и услуга, и фамилия. Врач переехал к времени (справа,
                // многоточием), и карточка на 30 минут снова помещает всё, что
                // на ней написано. Ни одно из четырёх знаний не потеряно —
                // владелец назвал карточку «пациент + врач», и оба на месте.
                h('div', { class: 'rcal-appt-t' },
                    h('span', null, `${fmtHM(a.start)}–${fmtHM(a.start + a.dur)}`),
                    // БУКВА ЗДАНИЯ — только у чужого. На своём она была бы
                    // одинаковой на всех карточках, то есть не информацией.
                    cx && cx.building && cx.building !== myLetter()
                        ? h('span', {
                            class: 'rcal-appt-bld', title: buildingName(cx.building),
                            style: { marginLeft: '5px', padding: '0 4px', borderRadius: '4px', fontWeight: 700, fontSize: '12.5px', background: 'var(--ink-100, #eef2f7)', color: 'var(--ink-600, #475569)' },
                        }, cx.building)
                        : null,
                    // CRM_REAL_BOOKING_V1 — записал колл-центр. Метка той же
                    // формы, что и буква здания рядом: это факт о происхождении
                    // записи, а не её состояние.
                    crmRequestOf(a)
                        ? h('span', {
                            class: 'rcal-appt-crm', title: trf('Заявка №{n}', { n: crmRequestOf(a) }),
                            style: { marginLeft: '5px', padding: '0 4px', borderRadius: '4px', fontWeight: 700, fontSize: '12.5px', background: 'var(--teal-50, #e0f2f1)', color: 'var(--teal-700, #00796b)' },
                        }, 'колл-центр')
                        : null,
                    // DOCTOR_REFERRAL_DESK_V1 — в записи услуга по направлению врача; кто — в подсказке.
                    referralOf(a) != null
                        ? h('span', {
                            class: 'rcal-appt-ref', title: trf('Направил: {name}', { name: referralOf(a) || '—' }),
                            style: { marginLeft: '5px', padding: '0 4px', borderRadius: '4px', fontWeight: 700, fontSize: '12.5px', background: 'var(--info-50, #eef4ff)', color: 'var(--info-700, #1d4ed8)' },
                        }, 'от врача')
                        : null,
                    a.doctorId ? h('span', { class: 'rcal-appt-d', title: doctorName(a.doctorId) }, doctorName(a.doctorId)) : null),
                h('div', { class: 'rcal-appt-p' }, a.patient),
                a.service ? h('div', { class: 'rcal-appt-s', title: a.service }, a.service) : null,
                // ВОЗРАСТ КАРТИНКИ — на самой карточке, а не в углу экрана: её
                // читают по одной, и «час назад так было» должно стоять рядом с
                // тем, о чём это сказано.
                cx && cx.foreign && cx.as_of
                    ? h('div', { class: 'rcal-appt-age', style: AGE_CSS }, trf('данные на {t}', { t: hhmmOf(cx.as_of) }))
                    : null,
                // «ПОДТВЕРЖДАЕТСЯ» С ВОЗРАСТОМ. Без возраста запись пятиминутной
                // давности и запись, висящая вторые сутки, выглядели одинаково —
                // а это разные новости: первая нормальна, вторая означает, что
                // там о пациенте не знают. Перешедшая порог читается ИНАЧЕ и
                // красным: это уже не «идёт обмен», а повод звонить.
                cx && cx.confirming
                    ? h('div', {
                        class: 'rcal-appt-age' + (cx.confirming_stale ? ' rcal-appt-late' : ''),
                        style: Object.assign({}, AGE_CSS, cx.confirming_stale
                            ? { color: 'var(--crit-700, #b91c1c)', fontWeight: 700 }
                            // PASTEL_IDENTITY_V1 — на пастельной заливке warn-700
                            // даёт 4.40:1; ступень warn-800 — 6.37:1, тот же янтарь.
                            : { color: 'var(--warn-800, #8a4309)' }),
                    }, cx.confirming_stale
                        ? trf('не подтверждено {age}', { age: ageText(cx.confirming_minutes) })
                        : (cx.confirming_minutes == null
                            ? tr('подтверждается')
                            : trf('подтверждается · {age}', { age: ageText(cx.confirming_minutes) })))
                    : null,
                // ЧУЖАЯ ЗАПИСЬ БЕЗ ВРАЧА. Её время НЕ ЗАНЯТО ни у кого — сказать
                // это на самой карточке дешевле, чем объяснять потом, почему
                // сетка показывала свободное время, куда уже едет пациент.
                cx && cx.unassigned
                    ? h('div', { class: 'rcal-appt-age rcal-appt-nodoc', style: Object.assign({}, AGE_CSS, { color: 'var(--crit-700, #b91c1c)', fontWeight: 700 }) },
                        tr('врач не определён — время не занято'))
                    : null,
                clash
                    ? h('div', { class: 'rcal-appt-age', style: Object.assign({}, AGE_CSS, { color: 'var(--crit-700, #b91c1c)', fontWeight: 700 }) }, tr('двойная запись'))
                    : null,
                h('div', { class: 'rcal-appt-rs', onmousedown: (e) => startDrag(e, a, block, 'resize') }));
            block.addEventListener('mousedown', (e) => { if (e.target.classList.contains('rcal-appt-rs')) return; startDrag(e, a, block, 'move'); });
            block.addEventListener('mouseenter', () => showTip(a, block.getBoundingClientRect()));
            block.addEventListener('mouseleave', hideTip);
            body.appendChild(block);
        }
        // SLOT_BUSY_LINES_V1 — ВРЕМЯ ВРАЧА ДЕРЖИТ СТРОКА ВИЗИТА ПАЦИЕНТА, ЗАПИСАННОГО К ДРУГОМУ
        // ВРАЧУ («Добавить в этот визит»): визит стоит в колонке своего врача, а здесь — блок
        // строки, чтобы 15:00 врача Б не выглядело свободным. Блок — не запись: его не тянут и
        // не растягивают, в счёт и статистику он не входит; щелчок открывает визит пациента,
        // если тот в загруженном окне. Пунктир — отличие от записи без опоры на цвет.
        for (const b of lineBusyFor(res.id, dayIso)) {
            if (aq && !((b.patient_name || '') + ' ' + (b.service || '')).toLowerCase().includes(aq)) continue;
            const vs = Math.max(b.from_min, canvas.from), ve = Math.min(b.to_min, canvas.to);
            if (ve <= vs) continue;
            const owner = state.appts.find(a => a.id === b.visit_id) || null;
            const meta = STATUS_META[normStatus(b.status)] || STATUS_META.scheduled;
            body.appendChild(h('div', {
                class: 'rcal-appt rcal-appt-line ' + pastelFor(res.id),
                'data-line-busy': String(b.visit_id),
                'data-status': normStatus(b.status),
                title: trf('Добавлено в визит: {name}, {time}', { name: b.patient_name || '—', time: b.from }),
                style: {
                    top: ((vs - canvas.from) * ppm) + 'px', height: (Math.max((ve - vs) * ppm, 22) - 2) + 'px',
                    borderStyle: 'dashed', borderLeft: `3px dashed ${meta.color}`, cursor: owner ? 'pointer' : 'default',
                },
                ...(owner ? { onclick: () => openApptModal(owner) } : {}),
            },
                h('div', { class: 'rcal-appt-t' }, h('span', null, `${b.from}–${b.to}`)),
                h('div', { class: 'rcal-appt-p' }, b.patient_name || '—'),
                b.service ? h('div', { class: 'rcal-appt-s', title: b.service }, b.service) : null));
        }
        return body;
    }

    /**
     * ПОЛОСА ЧЕСТНОСТИ. Показывается ровно тогда, когда в сетке есть чужое
     * здание — своё её не заслуживает и не получает.
     *
     * Говорит две вещи, и обе обязаны быть сказаны здесь, а не в справке:
     * НАСКОЛЬКО СТАРА картинка каждого здания и ЧТО БУДЕТ, если внутри этого
     * часа слот займут и там. Второе — остаточный риск решения владельца
     * «видеть и записывать в любой»: он не устраняется, поэтому называется.
     */
    function farNote() {
        const mine = myLetter();
        const shown = (state.appts || []).filter(a => inBranch(a) && (state.showCancelled || a.status !== 'cancelled'));
        // Здание попадает в полосу не только когда его записи ВИДНЫ, но и когда
        // мы чего-то от него ЖДЁМ: неподтверждённая запись в чужой корпус —
        // наша карточка, чужих среди них может не быть ни одной, а сказать про
        // неё надо ровно то же самое.
        const seen = shown.filter(a => { const i = apptCross(a) || {}; return i.foreign || i.confirming; })
            .map(a => apptLetter(a));
        const picked = state.branch && mine && state.branch !== mine ? [state.branch] : [];
        const letters = [...new Set([...seen, ...picked])].filter(Boolean).filter(l => l !== mine);
        if (!letters.length) return null;
        const stamps = letters.map((l) => {
            const b = buildingByLetter(l);
            return b && b.as_of
                ? trf('{b} — данные на {t}', { b: buildingName(l), t: hhmmOf(b.as_of) })
                : trf('{b} — данных оттуда ещё не было', { b: buildingName(l) });
        }).join(' · ');
        // ДВЕ ТРЕВОГИ, КОТОРЫЕ ПОЛОСА ОБЯЗАНА ПОДНЯТЬ ОТДЕЛЬНО от возраста
        // картинки: они требуют не осторожности, а ДЕЙСТВИЯ — позвонить.
        const waiting = shown.filter(a => (apptCross(a) || {}).confirming_stale);
        const nodoc = shown.filter(a => (apptCross(a) || {}).unassigned);
        const alarms = [];
        if (waiting.length) {
            const oldest = waiting.reduce((m, a) => Math.max(m, apptCross(a).confirming_minutes || 0), 0);
            alarms.push(trf('{n} записей в чужие здания не подтверждены дольше {age} — там о них, возможно, не знают. Проверьте связь в «Синхронизации» или позвоните туда.',
                { n: waiting.length, age: ageText(oldest) }));
        }
        if (nodoc.length) {
            alarms.push(trf('{n} приехавших записей без врача: пациента ждут, но время у нас не занято ни у кого. Уточните врача в том здании, прежде чем записывать туда.',
                { n: nodoc.length }));
        }
        return h('div', { class: 'rcal-far-note', style: FAR_NOTE_CSS },
            h('div', { class: 'row', style: { gap: '7px', alignItems: 'center', fontWeight: 600 } },
                Icon('Building', { size: 14 }), h('span', null, stamps)),
            ...alarms.map(t => h('div', {
                class: 'rcal-far-alarm',
                style: { fontSize: '12.5px', marginTop: '5px', fontWeight: 600, color: 'var(--crit-700, #b91c1c)' },
            }, t)),
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
                tr('Здания обмениваются раз в час: внутри этого часа тот же слот могут занять и там. Тогда первой считается более ранняя запись — видны обе, поздняя помечена «двойная запись», и звонить нужно её пациенту.')));
    }

    function repaintGrid() {
        recomputeCanvas();
        hideTip();
        clear(gridWrapEl);
        if (state.failed.length) {
            gridWrapEl.appendChild(h('div', { class: 'rcal-fail' },
                Icon('Warning', { size: 15 }), ' ',
                trf('Не загрузилось: {what}. Обновите страницу — если не поможет, сообщите администратору.', { what: state.failed.join(', ') })));
            return;
        }
        // ЧУЖОЕ ЗДАНИЕ — СНАЧАЛА СЛОВАМИ. Полоса стоит НАД сеткой, потому что
        // читать сетку, не зная возраста её данных, опаснее, чем не читать вовсе.
        const note = farNote();
        if (note) gridWrapEl.appendChild(note);
        if (state.resType === 'room' && state.branch && myLetter() && state.branch !== myLetter()) {
            gridWrapEl.appendChild(h('div', { class: 'empty', style: { padding: '60px 20px' } },
                tr('Кабинеты — только своего здания: кабинет соседнего филиала в этой базе ничего не значит. Переключитесь на врачей.')));
            return;
        }
        const sel = resources().filter(r => state.selected.has(r.id));
        if (!sel.length) {
            gridWrapEl.appendChild(h('div', { class: 'empty', style: { padding: '60px 20px' } },
                state.resType === 'doctor' ? tr('Выберите врачей слева, чтобы увидеть расписание.') : tr('Выберите кабинеты слева, чтобы увидеть расписание.')));
            return;
        }
        const days = colDays();
        const ppm = pxPerMin(state.step), laneH = (canvas.to - canvas.from) * ppm;
        // Колонки строит rcal-layout.js: день снаружи, ресурс внутри, и
        // «Работают сегодня» убирает колонку того, у кого в ЭТОТ день окна нет
        // (в многодневном виде — только те дни, где он не принимает).
        const cols = buildColumns({
            days, resources: sel, resType: state.resType,
            windows: state.windows, onlyWorking: state.onlyWorking,
        });
        if (!cols.length) {
            gridWrapEl.appendChild(h('div', { class: 'empty', style: { padding: '60px 20px' } },
                tr('Никто из выбранных в эти дни не принимает. Снимите «Работают сегодня» или выберите другой день.')));
            return;
        }
        const tmpl = `52px repeat(${cols.length}, minmax(150px, 1fr))`;
        const grid = h('div', { class: 'rcal-grid', style: { gridTemplateColumns: tmpl } });
        const head = h('div', { class: 'rcal-headrow', style: { gridTemplateColumns: tmpl } });
        head.appendChild(h('div', { class: 'rcal-corner' }));
        const resKey = state.resType === 'doctor' ? 'doctorId' : 'roomId';
        for (const c of cols) {
            // ЗАГРУЗКА КОЛОНКИ — «6/32» из референса: занятые клетки из
            // рабочих. Считает rcal-layout.js, потому что «сколько это клеток»
            // — правило, а не разметка (приём на 30 минут при шаге 15 занимает
            // две, и «1 запись» на этом месте врала бы про свободный день).
            const load = columnLoad({
                appts: state.appts.filter(a => inBranch(a)), resKey, resId: c.res.id,
                dayIso: c.dayIso, step: state.step, win: windowFor(c.res, c.dayIso),
                canvas, unassignedId: UNASSIGNED_ID,
            });
            const full = load.workingSlots > 0 && load.busySlots >= load.workingSlots;
            const bLetter = state.resType === 'doctor' ? letterOfBranchId(c.res.branchId) : '';
            head.appendChild(h('div', { class: 'rcal-colhead' + (c.firstOfDay ? ' rcal-dayfirst' : '') + (c.dayIso === todayIso() ? ' rcal-today' : '') },   // RCAL_TRIM_V1 — сегодня видно в шапке
                h('div', { class: 'rcal-colday-row' },
                    h('span', { class: 'rcal-colday' }, state.period > 1
                        ? `${tr(RU_WD_S[isoToLocalDay(c.dayIso).getDay()])} ${c.dayIso.slice(8)}.${c.dayIso.slice(5, 7)}`
                        : ruDay(c.dayIso)),
                    h('span', {
                        class: 'rcal-colcnt' + (full ? ' full' : ''),
                        title: trf('Занято слотов: {busy} из {all}. Записей: {n}.',
                            { busy: load.busySlots, all: load.workingSlots, n: load.bookings }),
                    // У синтетической дорожки «Не назначено» рабочих часов нет
                    // и быть не может — дробь «0/0» там означала бы поломку,
                    // поэтому она показывает просто число записей.
                    }, c.res.id === UNASSIGNED_ID ? String(load.bookings) : `${load.busySlots}/${load.workingSlots}`)),
                h('div', { class: 'rcal-colhead-in' },
                    resAvatar(c.res),
                    h('div', { class: 'rcal-colhead-tx' },
                        h('div', { class: 'rcal-colnm' }, c.res.name),
                        h('div', { class: 'rcal-colsp' },
                            [c.res.spec, c.res.place].filter(Boolean).join(' · '),
                            // Буква здания у колонки — только когда зданий
                            // несколько: иначе она одинакова у всех.
                            bLetter && buildings().length > 1
                                ? h('span', { class: 'rcal-colbr', title: buildingName(bLetter) }, bLetter) : null),
                        absenceChip(c.res, c.dayIso)))));
        }
        const bodyRow = h('div', { class: 'rcal-bodyrow', style: { gridTemplateColumns: tmpl } });
        const timeCol = h('div', { class: 'rcal-timecol', style: { height: laneH + 'px' } });
        // RCAL_TRIM_V1 — полотно начинается по шагу, а не по часу (08:40): первая подпись —
        // начало полотна, дальше — целые часы, как раньше.
        const tlabel = (m) => timeCol.appendChild(h('div', { class: 'rcal-tlabel', style: { top: ((m - canvas.from) * ppm) + 'px' } }, fmtHM(m)));
        if (canvas.from % 60) tlabel(canvas.from);
        for (let m = Math.ceil(canvas.from / 60) * 60; m <= canvas.to; m += 60) tlabel(m);
        bodyRow.appendChild(timeCol);
        for (const c of cols) bodyRow.appendChild(laneBody(c.res, c.dayIso, c.firstOfDay));
        grid.appendChild(head); grid.appendChild(bodyRow);
        gridWrapEl.appendChild(grid);
    }

    /** Мини-месяц идёт за выбранным днём: ушли в соседний месяц — он листается сам. */
    function syncMiniMonth() {
        const d = isoToLocalDay(state.dayIso);
        if (d.getFullYear() === state.miniYear && d.getMonth() === state.miniMonth) return false;
        state.miniYear = d.getFullYear(); state.miniMonth = d.getMonth();
        return true;
    }
    async function reloadAndRepaint() {
        await loadAppts(); await loadWindows();
        // Записи месяца перечитываются вместе с днём: только что созданная
        // запись обязана зажечь точку, а не ждать перелистывания месяца.
        syncMiniMonth();
        await loadMonth(true);
        // Рейка перерисовывается ВМЕСТЕ с сеткой: и число записей у врача, и
        // фильтр «Работают сегодня» — свойства ОТКРЫТОГО ДНЯ, а не списка.
        // Без этого рейка показывала счётчики предыдущего дня.
        refreshBranchOptions(); repaintStepper(); repaintMini(); repaintRailList(); repaintGrid();
    }
    async function reloadWindowsAndRepaint() {
        await loadWindows();
        refreshBranchOptions(); repaintStepper(); repaintMini(); repaintRailList(); repaintGrid();
    }

    /**
     * ПЕРВАЯ СВОБОДНАЯ КЛЕТКА У ПЕРВОГО ОТМЕЧЕННОГО — за кнопкой «Записать» из
     * референса. Кнопка не заводит запись сама: она открывает мастер там же,
     * куда попал бы клик по клетке, и дальше работает тот же bookAt со всеми
     * его проверками (занятость, чужое здание, экстренная запись).
     */
    function quickBook() {
        const sel = resources().filter(r => state.selected.has(r.id) && r.id !== UNASSIGNED_ID);
        const res = sel[0];
        if (!res) { toast(state.resType === 'doctor' ? 'Выберите врача слева.' : 'Выберите кабинет слева.', 'info'); return; }
        const win = windowFor(res, state.dayIso);
        const key = state.resType === 'doctor' ? 'doctorId' : 'roomId';
        const busy = state.appts.filter(a => a[key] === res.id && a.date === state.dayIso && BUSY.includes(a.status));
        const lines = lineBusyFor(res.id, state.dayIso);   // SLOT_BUSY_LINES_V1
        const floor = state.dayIso === todayIso() ? minutesOfLocal(new Date()) : canvas.from;
        for (let m = canvas.from; m < canvas.to; m += state.step) {
            if (m < floor) continue;
            if (isOffHour(win, m)) continue;
            if (busy.some(a => m < a.start + a.dur && a.start < m + state.step)) continue;
            if (lines.some(b => m < b.to_min && b.from_min < m + state.step)) continue;
            bookAt(res, state.dayIso, m);
            return;
        }
        toast(trf('У {res} на этот день свободных слотов нет.', { res: res.name }), 'info');
    }

    function buildShell() {
        clear(root);
        // ───── ЛЕВАЯ КОЛОНКА: месяц → сколько дней → шаг → поиск → ресурсы ─────
        miniEl = h('div', { class: 'rcal-mini' });
        stepperEl = h('span', { class: 'rcal-stepper' });
        stepSelEl = h('select', {
            class: 'rcal-stepsel', title: tr('Шаг сетки'),
            onchange: (e) => {
                // ШАГ МЕНЯЕТ ТОЛЬКО КАРТИНКУ. Длительность приёма приходит из
                // услуги, занятость считает сервер — шаг решает, какой высоты
                // клетка и с какой точностью ложится клик, и ничего больше.
                state.step = Number(e.target.value); persist(); repaintGrid();
            },
        }, ...STEP_CHOICES.map(v => h('option', { value: v, selected: v === state.step ? true : null },
            trf('{n} мин', { n: v }))));
        const miniFoot = h('div', { class: 'rcal-mini-foot' }, stepperEl, stepSelEl);

        const searchEl = h('input', {
            class: 'rcal-search', type: 'search',
            placeholder: state.resType === 'doctor' ? tr('Поиск врача…') : tr('Поиск кабинета…'),
            oninput: (e) => { state.q = e.target.value; repaintRailList(); },
        });
        countEl = h('span', { class: 'rcal-cnt' }, '0');
        const acts = h('div', { class: 'rcal-acts' },
            h('button', {
                class: 'rcal-link', type: 'button',
                onclick: () => { for (const r of filteredRail()) state.selected.add(r.id); persist(); repaintRailList(); repaintStepper(); repaintMini(); reloadWindowsAndRepaint(); },
            }, 'Выбрать все'),
            h('button', {
                class: 'rcal-link', type: 'button',
                onclick: () => { state.selected.clear(); persist(); repaintRailList(); repaintStepper(); repaintMini(); repaintGrid(); },
            }, 'Очистить'),
            h('span', { class: 'rcal-selcnt' }, tr('выбрано'), ' ', countEl));
        railListEl = h('div', { class: 'rcal-list' });
        const rail = h('div', { class: 'rcal-rail' },
            miniEl, miniFoot,
            h('div', { class: 'rcal-search-w' }, Icon('Search', { size: 14 }), searchEl), acts, railListEl);

        // ───── ВЕРХНЯЯ ПАНЕЛЬ ────────────────────────────────────────────────
        const setResType = (tp) => {
            if (state.resType === tp) return;
            state.resType = tp; state.napr = ''; state.q = '';
            segDocBtn.className = (tp === 'doctor' ? 'on' : '');
            segRoomBtn.className = (tp === 'room' ? 'on' : '');
            if (searchEl) { searchEl.value = ''; searchEl.placeholder = tp === 'doctor' ? tr('Поиск врача…') : tr('Поиск кабинета…'); }
            // Отметки соседней оси не теряются: они запомнены по типу.
            restoreSelect(); persist();
            refreshNaprOptions(); repaintRailList(); repaintStepper(); repaintMini(); reloadWindowsAndRepaint();
        };
        const segDocBtn = h('button', { class: state.resType === 'doctor' ? 'on' : '', onclick: () => setResType('doctor') }, Icon('Stethoscope', { size: 14 }), ' ', tr('Врачи'));
        const segRoomBtn = h('button', { class: state.resType === 'room' ? 'on' : '', onclick: () => setResType('room') }, Icon('Grid', { size: 14 }), ' ', tr('Кабинеты'));
        // «ОБОРУДОВАНИЕ» ЕСТЬ В РЕФЕРЕНСЕ И НЕТ В ЭТОЙ БАЗЕ.
        //
        // У референса аппараты — отдельный справочник ресурсов со своими часами
        // и своей занятостью; здесь такой таблицы нет, и завести её росчерком
        // означало бы выдумать миграцию, номенклатуру аппаратов и правило «чем
        // занят томограф» — работу, которой владелец не заказывал. Молча
        // показать две кнопки вместо трёх тоже нельзя: владелец видел третью и
        // будет её искать.
        //
        // Поэтому кнопка стоит на месте, не работает и ОБЪЯСНЯЕТ ПОЧЕМУ. Как
        // только появится справочник аппаратов, здесь снимется disabled — ось
        // строится тем же кодом, что и кабинеты.
        const segEquipBtn = h('button', {
            class: 'off', disabled: true, type: 'button',
            title: tr('Оборудования как отдельного ресурса в этой базе нет: аппарат записывается своим кабинетом. Появится справочник аппаратов — появится и ось.'),
        }, Icon('Scan', { size: 14 }), ' ', tr('Оборудование'));
        const seg = h('div', { class: 'segmented rcal-typeseg' }, segDocBtn, segRoomBtn, segEquipBtn);

        naprSelEl = h('select', {
            class: 'rcal-sel rcal-napr',
            // «НАПРАВЛЕНИЕ» — ЭТО СПЕЦИАЛЬНОСТЬ ВРАЧА (и тип кабинета), потому
            // что больше в этих данных ничего нет: колонка departments у
            // сотрудника наружу не отдаётся (schema-registry), то есть
            // отделения регистратуре не видны вовсе. Список собирается из
            // ТОГО, ЧТО ЕСТЬ в справочнике, — пустой пункт «Все направления»
            // остаётся единственным, если специальности не заполнены, и это
            // честнее выдуманного дерева отделений.
            onchange: (e) => { state.napr = e.target.value; repaintRailList(); reloadWindowsAndRepaint(); },
        });
        branchSelEl = h('select', {
            class: 'rcal-sel', title: tr('Филиалы'),
            onchange: (e) => {
                state.branch = e.target.value;
                // Выбор здания меняет и рейку (врачи того здания), поэтому
                // отметки набираются заново — держать выбранными врачей,
                // которых больше не видно, значит рисовать пустые дорожки.
                defaultSelect(); persist(); repaintRailList(); repaintStepper(); repaintMini(); reloadWindowsAndRepaint();
            },
        });
        const apptSearchEl = h('input', {
            class: 'rcal-search', type: 'search', placeholder: tr('Поиск пациента или записи…'),
            oninput: (e) => { state.apptQ = e.target.value; repaintGrid(); },
        });
        // Переключатели остались НАСТОЯЩИМИ ГАЛОЧКАМИ под видом фишек: кнопка
        // с состоянием «нажата» не читается ни клавиатурой, ни экранным
        // диктором без лишних атрибутов, а checkbox читается сам.
        const cancelChk = h('label', { class: 'rcal-chk rcal-tgl' },
            h('input', { type: 'checkbox', onchange: (e) => { state.showCancelled = e.target.checked; repaintMini(); repaintGrid(); } }),
            ' ', tr('Отменённые'));
        const workingChk = h('label', { class: 'rcal-chk rcal-tgl', title: tr('Только те, у кого на этот день есть рабочее окно') },
            h('input', {
                type: 'checkbox',
                onchange: (e) => { state.onlyWorking = e.target.checked; repaintRailList(); repaintGrid(); },
            }), ' ', tr('Работают сегодня'));

        dateInputEl = h('input', { type: 'date', class: 'rcal-date', value: state.dayIso, onchange: (e) => { if (e.target.value) { state.dayIso = e.target.value; dayLabelEl.textContent = mainLabel(); repaintMini(); reloadAndRepaint(); } } });
        dayLabelEl = h('span', { class: 'rcal-daylabel' }, mainLabel());
        const toolbar = h('div', { class: 'rcal-toolbar' },
            h('div', { class: 'rcal-nav' },
                h('button', { class: 'btn btn-outline btn-sm', title: tr('Назад'), onclick: () => { shiftDay(-state.period); repaintMini(); } }, Icon('ChevronLeft', { size: 15 })),
                h('button', { class: 'btn btn-outline btn-sm', onclick: () => { state.dayIso = todayIso(); dateInputEl.value = state.dayIso; dayLabelEl.textContent = mainLabel(); repaintMini(); reloadAndRepaint(); } }, 'Сегодня'),
                h('button', { class: 'btn btn-outline btn-sm', title: tr('Вперёд'), onclick: () => { shiftDay(state.period); repaintMini(); } }, Icon('ChevronRight', { size: 15 })),
                dateInputEl, dayLabelEl),
            h('div', { class: 'rcal-tools' },
                h('div', { class: 'rcal-search-w rcal-tb-search' }, Icon('Search', { size: 14 }), apptSearchEl),
                naprSelEl, branchSelEl, cancelChk, workingChk, seg,
                h('button', { class: 'btn btn-primary btn-sm rcal-book', onclick: quickBook }, Icon('Plus', { size: 14 }), ' ', tr('Записать'))));
        const legend = h('div', { class: 'rcal-legend' },
            ...STATUS_ORDER.map(k => h('span', { class: 'rcal-leg' }, h('span', { class: 'rcal-dot', style: { background: STATUS_META[k].color } }), tr(STATUS_META[k].label))),
            h('span', { class: 'rcal-leg' }, h('span', { class: 'rcal-leg-off' }), tr('вне приёма')));
        gridWrapEl = h('div', { class: 'rcal-gridwrap' });
        // RCAL_NO_STATS_V1 (2026-11-22, владелец со снимком полосы «Всего · Записан ·
        // Подтверждён · Пришёл · Не пришёл · Отменён»: «remove this») — полосы счётчиков
        // над сеткой больше нет; статусы называет легенда, а записи видны в самой сетке.
        const main = h('div', { class: 'rcal-main' }, toolbar, legend, gridWrapEl);

        root.appendChild(h('div', { class: 'rcal-page' }, rail, main));
        refreshBranchOptions();
        refreshNaprOptions();
        repaintStepper();
        repaintMini();
        repaintRailList();
        repaintGrid();
    }

    root.appendChild(h('div', { class: 'empty', style: { padding: '50px' } }, 'Загрузка…'));
    await loadResources();
    restoreSelect();
    await loadAppts();
    await loadWindows();
    await loadMonth();
    state.loaded = true;
    buildShell();
}
