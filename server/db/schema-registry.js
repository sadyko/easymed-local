// CALLCENTER_ROLE_V1 — 'callcenter' joins the staff READ set like every other
// role: the CRM board needs patients, users and services, and the app shell
// loads reference tables for whoever is logged in. What makes the role narrow
// is its WRITE grants (the CRM pair plus the patient card it registers), not a
// bespoke read surface.
const ALL_STAFF = ['admin','registrar','doctor','cashier','lab','nurse','inventory','callcenter'];

// TREATMENT_ORDERS_V1 — кто ведёт пациента в отделении. Лист назначений
// читают они; касса, склад, лаборатория и колл-центр — нет.
const INPATIENT_CARE_ROLES = ['admin','doctor','head_doctor','nurse','senior_nurse'];

// LAB_PANELS_BY_SECTION_V1 (2026-08-31, owner: «who ever will have permission
// of the lab section will be able to edit the panels») — the roles whose
// seeded role_permissions row (migration 013/016) carries the 'labs' section,
// i.e. everyone the client shows Лаборатория to. Panel-catalog writes key on
// THIS set so the door the sidebar shows and the door the server opens are the
// same door. If a clinic re-grants 'labs' to another role in Настройки → Роли,
// this static list must follow — the ACL layer reads roles, not sections.
// Exported (LAB_STATS_V1): rpc/lab-stats.js gates the read-only usage
// statistics on the SAME constant, so the panel writes and the stats read can
// never disagree about who holds the lab section.
export const LAB_SECTION_ROLES = ['admin','doctor','lab','nurse'];

export const REGISTRY = {
  // CRM_V1 (mig 044) — журнал обращений; конверсия в пациента выставляет
  // patient_id + status 'converted' (обычный /api/db, денег нет).
  crm_requests: {
    read:  { roles: ALL_STAFF, columns: ['id','full_name','phone','source','note','status','patient_id','assigned_to','created_by','created_at','updated_at','service_id','scheduled_date','call_id','sources'] },   // service_id: CRM_V3 (045); scheduled_date: CRM_V7 (047); call_id: CRM_CONFIG_V1 (077); sources: CRM_MULTI_SOURCE_V1 (231)
    // call_id is READ-ONLY on purpose: only lead-from-call.js writes it, and it
    // is the card's proof that a lead came from a real phone call. A screen
    // able to set it could claim a call that never happened.
    // CALLCENTER_ROLE_V1 — running this board IS the call centre's job. Deleting
    // a request stays admin-only: the operator closes a lead by status, and the
    // journal is what the clinic audits calls with.
    // V3120_FIX — created_by ставит СЕРВЕР (stamps ниже): присланное значение
    // выдавало заявку за чужую. assigned_to «на другого» — только тем, кто видит
    // всю доску (routes/db.js crmAssignRefusal).
    write: { insert: { roles: ['admin','registrar','callcenter'], columns: ['full_name','phone','source','note','status','assigned_to','service_id','patient_id','scheduled_date','sources'] },   // patient_id: CRM_V5; scheduled_date: CRM_V7; sources: CRM_MULTI_SOURCE_V1
             update: { roles: ['admin','registrar','callcenter'], columns: ['full_name','phone','source','note','status','patient_id','assigned_to','service_id','scheduled_date','sources'] },   // sources: CRM_MULTI_SOURCE_V1
             delete: { roles: ['admin'] } },
    filters: ['id','status','source','phone','full_name','created_at','patient_id','scheduled_date','assigned_to'],
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','full_name','mrn'] },
               users:    { table:'users',    fk:'assigned_to', columns:['id','full_name'] },
               services: { table:'services', fk:'service_id',  columns:['id','name','price'] } },
    // CRM_OWNERSHIP_V1 (2026-09-17). Владелец про чужие заявки: «do not show».
    //
    // Заявка принадлежит оператору, который взял её в работу. Оператор видит
    // свои и НИЧЬИ — общую стопку, из которой берут следующую («operator gets
    // his own from batch»); чужие ему не отдаются вовсе, даже по номеру.
    // Администратор видит доску целиком: иначе некому передать заявку и не из
    // чего собрать отчёт по смене.
    //
    // Ограничение накладывает компилятор запросов (query-compiler.js), то есть
    // оно действует на ВСЁ сразу: доску, список, поиск, выгрузку и отчёт. Прятать
    // чужое на экранах поштучно означало бы забыть об этом в седьмом.
    //
    // CRM_HEAD_MERGE_TAGS_V1 (2026-09-25) — «руководитель колл-центра»: доску
    // целиком видит ещё и тот, чьей роли выдано право `crm.all` («Видит все
    // заявки и передаёт их» в «Настройки → Роли»). Задачи (crm_tasks) и метки
    // (crm_request_tags) ограничены через родителя и получают это сами.
    // Удаление заявки от права не зависит: write.delete — только admin.
    scope: { column: 'assigned_to', allRoles: ['admin'], allGrant: 'crm.all', nullVisible: true },
    stamps: { created_by: { on: 'insert' } },   // V3120_FIX
    // CRM_MULTI_SOURCE_V1 (mig 231) — источники заявки JSON-массивом, главный
    // (source) — первый. Сервер проверяет sources и ставит source = sources[0]
    // (routes/db.js → services/crm/sources.js crmSourcesWrite).
    json: ['sources'],   // CRM_MULTI_SOURCE_V1
  },

  // CRM_MULTI_SERVICE_V1 (mig 057) — the services a call-centre request covers,
  // one row per service with its OWN date. The registrar's prefill reads this
  // table; crm_requests.service_id/scheduled_date remain only as a mirror of the
  // first line for the kanban card and the Excel export.
  crm_request_services: {
    // doctor_id: CRM_LINE_DOCTOR_V1 (mig 058) — a service that requires a doctor
    // is booked WITH one; the registrar's prefill carries it into the смета.
    // visit_id: CRM_REAL_BOOKING_V1 (mig 142) — НАСТОЯЩИЙ слот, который держит
    // эта строка. Читается сеткой календаря («из какой заявки эта запись» —
    // одним `in('visit_id', …)` на все блоки дня) и карточкой заявки, которой
    // после записи надо отличить строку со слотом от строки «на дату».
    // visit_service_id: CRM_CALENDAR_MIRROR_V1 (mig 187) — строка визита, которая
    // отвечает этой строке заявки. Ставит только сервер (crm/booking-mirror.js),
    // поэтому в записи колонки нет.
    read:  { roles: ALL_STAFF, columns: ['id','request_id','service_id','scheduled_date','status','note','doctor_id','created_at','visit_id','visit_service_id','consultation_type_id','released_from_visit_id'] },   // consultation_type_id: CRM_CALENDAR_MIRROR_V1 (mig 188) — консультация по виду приёма; released_from_visit_id: CRM_ONE_WAY_V1 (mig 246) — запись отменили, строка ждёт новой даты (пишет только сервер)
    // CALLCENTER_ROLE_V1 — «Сохранить и записать» writes the dated lines here,
    // and re-booking cancels the superseded ones by UPDATE, so the call centre
    // needs insert+update. It never deletes: saveLines() cancels, so that a line
    // the registrar already closed survives an edit of the request.
    //
    // visit_id пишут ТЕ ЖЕ роли, что и саму строку. Сервер проставляет его сам
    // (settleCrmOnBooking в rpc/visits.js, та же транзакция, что заводит визит),
    // но закрывать колонку экрану от этого нельзя: строка и её слот заводятся
    // ОДНИМ действием оператора, и разведи их права — получилась бы строка, у
    // которой слот есть, а ссылки на него нет.
    write: { insert: { roles: ['admin','registrar','callcenter'], columns: ['request_id','service_id','scheduled_date','status','note','doctor_id','visit_id','consultation_type_id'] },
             update: { roles: ['admin','registrar','callcenter'], columns: ['service_id','scheduled_date','status','note','doctor_id','visit_id','consultation_type_id'], bulkBy: ['request_id'] },   // V3120_FIX (M9) — crm.js отменяет/привязывает строки заявки пачкой
             delete: { roles: ['admin','registrar'] } },
    filters: ['id','request_id','service_id','scheduled_date','status','doctor_id','visit_id','consultation_type_id'],
    embed:   { services: { table:'services', fk:'service_id', columns:['id','name','price','requires_doctor'] },
               users:    { table:'users',    fk:'doctor_id',  columns:['id','full_name','specialty'] },
               crm_requests: { table:'crm_requests', fk:'request_id', columns:['id','patient_id','full_name','phone','status'] } },
    // CRM_HEAD_MERGE_TAGS_V1 (ревью I5) — строка услуги — часть заявки и видна
    // (правится, вставляется) ровно тогда, когда видна её заявка, как задачи и
    // метки. Без этого оператор перечислял чужие заявки через их строки (embed
    // crm_requests отдавал имя и номер) и дописывал строки в чужую заявку.
    // Регистратура это не задевает: её подстановка в смету (crm-lines.js
    // pendingCrmLines) и так берёт родителей из crm_requests под тем же
    // правилом. Метка «из заявки» на записи календаря, нужная и тем, кто
    // заявок не ведёт, читается отдельным RPC crm_visit_links — только номер.
    scope: { via: { fk: 'request_id', table: 'crm_requests' } },
  },

  // CRM_DEDUP_SEARCH_TASKS_V1 (mig 148) — задачи на карточке заявки: текст,
  // срок (UTC), ответственный, отметка «сделано». Ведут доску те же три роли,
  // что пишут crm_requests; удаляет задачу только администратор — оператор
  // закрывает её отметкой, и след «кто что обещал» остаётся.
  // done_at/done_by при ВСТАВКЕ не принимаются: новая задача всегда открыта.
  // Счётчик в меню (admin.js) спрашивает count по (assignee_id, done_at, due_at)
  // — ровно по индексу idx_crm_tasks_assignee.
  crm_tasks: {
    read:  { roles: ['admin','registrar','callcenter'], columns: ['id','request_id','text','due_at','assignee_id','done_at','done_by','created_by','created_at'] },
    write: { insert: { roles: ['admin','registrar','callcenter'], columns: ['request_id','text','due_at','assignee_id'] },
             update: { roles: ['admin','registrar','callcenter'], columns: ['text','due_at','assignee_id','done_at'] },
             delete: { roles: ['admin'] } },
    filters: ['id','request_id','assignee_id','done_at','due_at'],
    embed:   { users: { table:'users', fk:'assignee_id', columns:['id','full_name'] },
               // CRM_UNIFY_V1 — вид «Задачи» (views/crm-tasks-view.js): карточка
               // задачи. Ограничение заявок (своя или ничья; всем — администратору
               // и crm.all) ложится в JOIN, поэтому у задачи на невидимой карточке
               // (старое поручение, orOwn) связь приходит пустой.
               crm_requests: { table:'crm_requests', fk:'request_id', columns:['id','full_name','phone','status','assigned_to'] } },
    // Ревью I1: задача — часть заявки и видна ровно тогда, когда видна её
    // заявка (CRM_OWNERSHIP_V1 родителя: своя или ничья, администратору всё).
    // Задача, назначенная оператору Б на заявке оператора А, Б НЕ видна: чужая
    // заявка «do not show» целиком. Вставка — только на видимую заявку.
    // CRM_HEAD_MERGE_TAGS_V1 (ревью M1) — и своему исполнителю (orOwn), даже на
    // чужой заявке: после слияния дублей задача может оказаться на карточке
    // другого оператора, и поручение не должно пропадать у того, кому оно дано.
    scope: { via: { fk: 'request_id', table: 'crm_requests' }, orOwn: 'assignee_id' },
    // «Кто создал» и «кто отметил» — из сессии, не с экрана.
    stamps: { created_by: { on: 'insert' }, done_by: { with: 'done_at' } },
  },

  // CRM_HEAD_MERGE_TAGS_V1 (mig 150) — справочник меток CRM. Читают все, кто
  // видит доску (ALL_STAFF, как crm_requests): метка — подпись на карточке.
  // Пишет его только «Настройки → CRM-канбан» через crm_config_save
  // (services/crm/config.js saveTags: целиком, одной транзакцией, метку на
  // карточках не удалить — только скрыть), поэтому через /api/db — ни одной
  // записи.
  crm_tags: {
    read:  { roles: ALL_STAFF, columns: ['key','label','color','position','is_active'] },
    write: {},
    filters: ['key','is_active'],
  },

  // CRM_HEAD_MERGE_TAGS_V1 (mig 150) — метки на заявке. Ставят и снимают те
  // же три роли, что ведут доску (окно заявки: вставка/удаление строки связи,
  // правки нет — у связи нечего править). Видна и правится ровно тогда, когда
  // видна её заявка (CRM_OWNERSHIP_V1 через родителя, как у crm_tasks):
  // оператору — на своих и ничьих, администратору и руководителю колл-центра
  // (`crm.all`) — на всех. Вставка — только на видимую заявку.
  crm_request_tags: {
    read:  { roles: ALL_STAFF, columns: ['request_id','tag_key'] },
    write: { insert: { roles: ['admin','registrar','callcenter'], columns: ['request_id','tag_key'] },
             delete: { roles: ['admin','registrar','callcenter'], bulkBy: ['request_id'] } },   // V3120_FIX (M9) — снятие меток заявки
    filters: ['request_id','tag_key'],
    scope: { via: { fk: 'request_id', table: 'crm_requests' } },
  },

  patients: {
    // PATIENTS_SECTION_V1 (mig 034) — marital/emergency-relation/insurance
    // columns + writable mrn/active/registration_date so easymed's Settings →
    // Пациенты section (full form + Excel import) round-trips every field.
    read:   { roles: ALL_STAFF, columns: ['id','mrn','full_name','first_name','last_name','middle_name',
              'date_of_birth','gender','blood_type','phone','email','national_id','address','nationality',
              'occupation','emergency_contact_name','emergency_contact_phone','allergies','chronic_conditions','category_id',
              'branch_id','primary_doctor_id','payer_id','referral_source_id','notes','photo_url','active',
              'registration_date','created_by','created_at','updated_at',
              'marital_status','emergency_contact_relation','payer_policy_id','insurance_policy_number','insurance_expiry_date',
              'sync_origin',
              'phone_secondary','language','passport_number','behavior_note','country','region','district','mahalla','citizenship','lead_source'] },   // sync_origin: BRANCH_ORIGIN_V1 — см. комментарий у filters; phone_secondary…citizenship: PATIENT_FORM_ONE_V1 (mig 129) — the registration window's fields finally have columns
    write:  {
      // CALLCENTER_ROLE_V1 — «Зарегистрировать» on a CRM card creates the patient
      // card from the call. INSERT only: the call centre opens a card for the
      // person it is talking to, it does not edit the existing register.
      insert: { roles: ['admin','registrar','callcenter'], columns: ['mrn','full_name','first_name','last_name','middle_name',
                'date_of_birth','gender','blood_type','phone','email','national_id','address','nationality',
                'occupation','emergency_contact_name','emergency_contact_phone','allergies','chronic_conditions','category_id',
                'branch_id','primary_doctor_id','payer_id','referral_source_id','notes','photo_url','created_by',
                'active','registration_date',
                'marital_status','emergency_contact_relation','payer_policy_id','insurance_policy_number','insurance_expiry_date',
                'phone_secondary','language','passport_number','behavior_note','country','region','district','mahalla','citizenship','lead_source'] },
      update: { roles: ['admin','registrar'], columns: ['mrn','full_name','first_name','last_name','middle_name',
                'date_of_birth','gender','blood_type','phone','email','national_id','address','nationality',
                'occupation','emergency_contact_name','emergency_contact_phone','allergies','chronic_conditions','category_id',
                'branch_id','primary_doctor_id','payer_id','referral_source_id','notes','photo_url','created_by',
                'active','registration_date',
                'marital_status','emergency_contact_relation','payer_policy_id','insurance_policy_number','insurance_expiry_date',
                'phone_secondary','language','passport_number','behavior_note','country','region','district','mahalla','citizenship','lead_source'] },
      // Settings → Пациенты exposes per-row + bulk delete (admin only). A
      // patient with clinical history is still protected by FK constraints —
      // the delete errors cleanly and the row survives.
      delete: { roles: ['admin'] },
    },
    // date_of_birth: CRM_V9 — поиск пациента по дате рождения в форме заявки.
    // PAGED_LIST_V1 — email/gender/payer_id/payer_policy_id: раздел «Пациенты»
    // ищет и фильтрует по ним, а на 70k строк это считает SQL, а не браузер;
    // без них серверная фильтрация отвергала бы запрос как unknown column.
    // BRANCH_ORIGIN_V1 (mig 083) — откуда строка: NULL = заведена здесь, буква =
    // приехала от того филиала. Читается, чтобы списки могли ПОКАЗАТЬ метку, и
    // фильтруется, чтобы рабочие списки (лабораторная очередь, кабинет врача)
    // спрашивали `.is('sync_origin', null)` одним запросом, а не отсеивали
    // чужое в браузере после limit. НЕ writable ни в одной операции: метку
    // ставит только приём порции (branch-sync/records.js) — экран, способный её
    // выставить, мог бы выдать чужую работу за свою.
    // PATIENT_DUP_RULE_V2 — поиск дублей ищет по ФАМИЛИИ и ИМЕНИ (префикс + расстояние
    // Левенштейна на экране). Этих двух колонок в списке не было, сервер отвечал
    // «unknown filter column», и предупреждение о дубле не показывалось НИ РАЗУ —
    // хотя окно заведения пациента им прямо обещает защиту от повторной карты.
    // V3120_FIX — middle_name: окно заведения пациента ищет дубль и по отчеству
    // (patient-create-modal.js), и без него каждое нажатие клавиши отвечало 400.
    filters: ['id','mrn','phone','national_id','full_name','last_name','first_name','middle_name','email','gender','date_of_birth','branch_id','primary_doctor_id','payer_id','payer_policy_id','active','created_at','registration_date','sync_origin'],
    // MRN_BEYOND_99999_V1 — сортировка «MRN» (реестр пациентов) по НОМЕРУ, а не
    // по тексту: текстом 'A-26-100000' стоит между 'A-26-10000' и 'A-26-10001'.
    // Ключи — правило триггера номера (миграция 232): окно года после первого
    // дефиса, номер целиком после второго, потом сам mrn. Первые два — ровно
    // выражения индекса idx_patients_mrn_seq, и страница берётся по нему.
    // Постоянный текст SQL, без значений, как read.where (query-compiler.js).
    order: { mrn: [
      `substr("patients"."mrn", instr("patients"."mrn", '-'), 4)`,
      `CAST(substr("patients"."mrn", instr("patients"."mrn", '-') + 4) AS INTEGER)`,
      '"patients"."mrn"',
    ] },   // MRN_BEYOND_99999_V1
    embed:   { branches: { table:'branches', fk:'branch_id', columns:['id','name'] },
               payers:   { table:'payers',   fk:'payer_id',  columns:['id','name'] },
               // creator:created_by(full_name) — кто завёл карту. Имя сотрудника
               // и так открыто всему персоналу; связь просто избавляет от
               // второго запроса на каждую открытую карточку.
               created_by: { table:'users', fk:'created_by', columns:['id','full_name'] },
               // CATEGORY_DISCOUNT_V1 / DISCOUNT_RULES_V1 — the wizard reads the patient's
               // group and its discount in the same request as the patient row.
               patient_categories: { table:'patient_categories', fk:'category_id', columns:['id','name','discount_percent','active','discount_rates'] } },   // discount_rates: DISCOUNT_RATES_V1 — ставки группы по услугам
  },
  // ═══ VISITS_ONE_DOOR_V1 (2026-09-05) — РАСПИСАНИЕ НЕ ПИШЕТСЯ ЧЕРЕЗ /api/db ═══
  //
  // Здесь раньше стояло: «сам ЗАПРЕТ двойной записи живёт не здесь, а в RPC
  // calendar_book: /api/db не умеет и не должен уметь проверять пересечение
  // интервалов». Первая половина была правдой, вторая — самообманом: реестр
  // при этом ПРОДОЛЖАЛ раздавать insert/update на visit_date, doctor_id,
  // duration_minutes и status. То есть правило жило в одной двери, а дверей
  // было две, и вторая стояла открытой. Через неё писали четыре экрана
  // (журнал визитов, кабинет врача, повторный визит, окно визита), и в базе
  // владельца нашлись ДВА живых scheduled-визита одного врача на 10:00.
  //
  // Правило владельца — «один пациент на врача на слот, жёстко». Жёстко
  // значит: время, врач, длительность и статус визита меняются ТОЛЬКО через
  // calendar_book, который умеет проверить пересечение (и назвать занятое
  // время), а таблица их вовсе не отдаёт. Проверку, которую можно обойти,
  // послав тот же запрос curl'ом, запретом называть нельзя.
  //
  // insert: РОЛЕЙ НЕТ ВОВСЕ. Визит без visit_date/doctor_id/status — это не
  // «визит без расписания», а строка, которую база не примет (visit_date NOT
  // NULL, миграция 003). Законной вставки через /api/db не осталось ни одной:
  // регистратура пишет мастером (ensure_visit → calendar_book), календарь и
  // экраны — calendar_book. Пустой список ролей отвечает честным 403, а не
  // невнятной ошибкой ограничения таблицы.
  //
  // update: остались ТОЛЬКО не-расписание — notes (причина экстренной записи,
  // примечание регистратуры) и conclusion/conclusion_type (заключение врача,
  // «Документы пациента» и кабинет врача пишут их и ничего больше).
  //   • status — это тоже расписание: перевод отменённой записи обратно в
  //     scheduled/confirmed/arrived ПЕРЕПРОДАЁТ слот, который она освободила.
  //     Двухкликовый обход («записать отменённым поверх занятого, потом
  //     переключить») ходил именно здесь. Переход НАРУЖУ (отмена, неявка)
  //     проверки не требует, но и он идёт через calendar_book — одна дверь.
  //     Кстати, in_progress/completed сюда никогда и не доезжали: их нет в
  //     CHECK-ограничении visits.status (миграция 003), и «зеркало» статуса
  //     из «Моих услуг» отвергала сама база, молча, в console.warn.
  //   • duration_minutes — растянуть запись значит наехать на соседнюю; это
  //     ровно тот же запрет и та же проверка, что и перенос.
  //   • service_id/room_id — их ставит запись, и меняются они вместе с ней
  //     (calendar_book принимает обе).
  //
  // Читаются все эти колонки по-прежнему: экран обязан ПОКАЗЫВАТЬ расписание.
  // service_id/room_id — CALENDAR_BOOKING_V1 (миграция 099); sync_origin —
  // BRANCH_ORIGIN_V1 (083), ставится только приёмом порции.
  visits: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','doctor_id','branch_id','visit_date',
             'duration_minutes','visit_kind','visit_type','status','referral_source_id','notes',
             'conclusion','conclusion_type','created_by','created_at','updated_at',
             'service_id','room_id',
             'sync_origin',
             'booked_at'] },   // service_id/room_id: CALENDAR_BOOKING_V1 (mig 099); sync_origin: BRANCH_ORIGIN_V1 (mig 083) — откуда строка; ставится только приёмом порции, поэтому не writable; booked_at: CRM_JOIN_NOT_MOVE_V1 (ревью L4) — запись (время ставил calendar_book) или визит дня без времени, только чтение
    write: {
      // VISITS_ONE_DOOR_V1 — визит заводит только RPC (ensure_visit / calendar_book).
      insert: { roles: [], columns: [] },
      // visit_type/visit_kind — ЧТО ЭТО ЗА ПРИЁМ (амбулаторный/экстренный/
      // стационарный; первичный/повторный), а не КОГДА и НЕ У КОГО. Раньше их
      // не было ни в одном списке, и «Тип пациента» в окне визита молча не
      // сохранялся: компилятор выбрасывает ключи вне списка без единого слова.
      update: { roles: ['admin','registrar','doctor'], columns: ['notes','conclusion','conclusion_type','visit_type','visit_kind'] },   // VISITS_ONE_DOOR_V1 — расписания здесь нет
      delete: { roles: ['admin'] },
    },
    // notes: входящие заявки с сайта узнаются по метке в примечании
    // (`.ilike('notes', …)` в requests-inbox) — иначе счётчики «Заявки» считались
    // бы перебором всех визитов в браузере.
    filters: ['id','patient_id','doctor_id','branch_id','status','visit_date','sync_origin','service_id','room_id','notes'],   // sync_origin: BRANCH_ORIGIN_V1; service_id/room_id: CALENDAR_BOOKING_V1
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','mrn','full_name','first_name','last_name','middle_name','phone','date_of_birth','gender'] },
               doctor:   { table:'users',    fk:'doctor_id',  columns:['id','full_name'] },
               // Тот же врач под ИМЕНЕМ ВНЕШНЕГО КЛЮЧА: архив документов пишет
               // `users:doctor_id(full_name)`, и связь ищется по `doctor_id`, а не
               // по `doctor`. Одна и та же таблица, одни и те же колонки —
               // разница только в том, каким именем её зовёт вид.
               doctor_id: { table:'users',   fk:'doctor_id',  columns:['id','full_name','specialty'] },
               // CALENDAR_BOOKING_V1 — карточка календаря это «пациент + врач +
               // услуга»: услуга и кабинет приезжают вместе с записью, а не
               // вторым запросом на каждую перерисовку сетки.
               services: { table:'services', fk:'service_id', columns:['id','name','duration_minutes'] },
               rooms:    { table:'rooms',    fk:'room_id',    columns:['id','name','code'] } },
  },
  services: {
    read:  { roles: ALL_STAFF, columns: ['id','name','code','price','tax_rate','duration_minutes','requires_doctor','active','created_at','updated_at',
             'is_lab','specimen','result_unit','ref_low','ref_high','ref_text','type','type_id','category_id','department_id','tube_color',
             'default_doctor_percent','doctor_tier_from','doctor_tier_percent','doctor_tier_from_2','doctor_tier_percent_2','doctor_tier_from_3','doctor_tier_percent_3','external_lab','room_id',
             'price_secondary','secondary_days_from','secondary_days_to','price_repeat','repeat_days_from','repeat_days_to',
             'name_uz','name_en','online_booking'],
             // FINAL_ROLES_SYNC_FIX_V1 (M1) — доля врача и её ступени — это
             // начисления врачей: остальным ролям колонки приходят пустыми
             // (NULL). Видят их администратор и держатели «Оплаты врачей» /
             // «Ставок врачей» (db/pay-visibility.js). Пишет их только
             // администратор (service_save), так что пустое значение на экране
             // не-администратора никуда не сохраняется.
             restricted: { lift: 'doctor_pay', columns: ['default_doctor_percent','doctor_tier_from','doctor_tier_percent','doctor_tier_from_2','doctor_tier_percent_2','doctor_tier_from_3','doctor_tier_percent_3'] } },   // tube_color: LAB_HANDLING_V1 (mig 041); default_doctor_percent/room_id: SERVICE_EDITOR_V1 (mig 081) — read-only here, written ONLY by the service_save RPC (rates merge must be transactional); price_secondary…price_repeat: VISIT_TIER_PRICING_V1 (mig 127) — written by service_save too; doctor_tier_from/doctor_tier_percent: DOCTOR_TIER_V1 (mig 140) — пишут service_save (пара или 400) и Excel-импортёр; doctor_tier_*_2/_3 (DOCTOR_TIER_V2) и external_lab (EXTERNAL_LAB_V1): mig 147, те же писатели
    // FULL_EXPORT_V1 — the Excel importer writes these directly (admin only);
    // the dialog still goes through service_save, which merges performer rates.
    write: { insert: { roles: ['admin'], columns: ['name','code','price','tax_rate','duration_minutes','requires_doctor','active',
             'is_lab','specimen','result_unit','ref_low','ref_high','ref_text','type','type_id','category_id','department_id','tube_color',
             'price_secondary','secondary_days_from','secondary_days_to','price_repeat','repeat_days_from','repeat_days_to','default_doctor_percent','doctor_tier_from','doctor_tier_percent','doctor_tier_from_2','doctor_tier_percent_2','doctor_tier_from_3','doctor_tier_percent_3','external_lab','room_id',
             'name_uz','name_en','online_booking'] },
             update: { roles: ['admin'], columns: ['name','code','price','tax_rate','duration_minutes','requires_doctor','active',
             'is_lab','specimen','result_unit','ref_low','ref_high','ref_text','type','type_id','category_id','department_id','tube_color',
             'price_secondary','secondary_days_from','secondary_days_to','price_repeat','repeat_days_from','repeat_days_to','default_doctor_percent','doctor_tier_from','doctor_tier_percent','doctor_tier_from_2','doctor_tier_percent_2','doctor_tier_from_3','doctor_tier_percent_3','external_lab','room_id',
             'name_uz','name_en','online_booking'] },
             delete: { roles: [] } },
    // `type` is the routing column ('lab','consultation','procedure','imaging',
    // 'other') and was readable but not filterable, so "give me the lab services"
    // had to fetch everything and sift client-side. It is already exposed on read;
    // allowing it as a filter grants nothing new. LAB_SERVICE_ROUTING_V1.
    filters: ['id','active','code','name','type','type_id','category_id','department_id'],
    // DOCTOR_WORKSPACE_V1 — nested-embed hops used by My services / the workspace:
    // services(service_types(name), departments(kind), service_categories(name)).
    embed: { service_types:      { table:'service_types',      fk:'type_id',       columns:['id','name','code'] },
             departments:        { table:'departments',        fk:'department_id', columns:['id','name','kind'] },
             service_categories: { table:'service_categories', fk:'category_id',   columns:['id','name','code'] } },
  },
  visit_services: {
    read:  { roles: ALL_STAFF, columns: ['id','visit_id','service_id','clinic_item_id','doctor_id','quantity','unit_price','total','status','invoice_item_id','created_by','created_at','consultation_type_id','scheduled_at','queue_key','queue_no','notes',
             'sample_collected_at','verified_by','verified_at','sync_origin',
             'lab_rerun_at',   // LAB_RERUN_V1 (мигр. 310) — «Повторить анализ» по часам СЕРВЕРА (ставят RPC lab_rerun_request / lab_rerun_cancel; в списках записи нет); кнопка лаборатории читает его «*» очереди
             'lab_card_moved_at','lab_card_moved_from','lab_card_moved_drawn',   // LAB_MERGE_TRAY_V1 (мигр. 311) — визит строки перешёл к этой карте при объединении: когда, с какой, взята ли уже; ставит триггер, только чтение — карточка печатает номер оставленной карты
             'lab_swapped_at',   // LAB_LATER_DRAW_V1 (ревью R7, мигр. 309) — «услугу заменили» по часам СЕРВЕРА (ставит триггер; в списках записи нет); карточка лаборатории читает его «*» очереди
             'lab_drawn_at','lab_ready_at',   // LAB_LATER_DRAW_V1 (ревью R6, мигр. 308) — «Проба взята» и «отпущена в лабораторию» по часам СЕРВЕРА (ставят триггеры; в списках записи их нет — браузер их не пишет); карточка лаборатории читает их «*» очереди
             'price_tier','package_id',
             'referred_by_source_id','referral_note',   // REFERRAL_LINE_V1 · DOCTOR_REFERRAL_DESK_V1 (мигр. 270) — направивший строки (ставит сервер, stamps ниже) и рекомендация врача для регистратуры
             'package_full','package_price'] },   // SERVICES_PACKAGES_V1 (мигр. 244) — цена услуги без скидки и цена в пакете, записанные при записи (ставит routes/db.js)   // package_id: PACKAGES_V1 (mig 154) — the package the line came from; price_tier: VISIT_TIER_PRICING_V1 (mig 127) — primary/secondary/repeat, set by the screen from service_price_quote   // queue_* set ONLY by issue_queue_numbers; notes = WS consult document JSON (mig 039); sample/verify: LAB_HANDLING_V1 (mig 041); sync_origin: BRANCH_ORIGIN_V1 (mig 083)
    // FINAL_ROLES_SYNC_FIX_V1 (M3) — created_by ставит СЕРВЕР из сессии
    // (stamps ниже), а не браузер: по нему remove_own_visit_line решает, чья
    // это строка, и присланное значение позволяло бы выдать чужую строку за
    // свою. Поэтому колонки нет в списке записи — ни вставкой, ни upsert.
    // REFERRAL_LINE_V1 (мигр. 270) — направившего строки тоже ставит СЕРВЕР, но не «я», а
    // вычислением (domain/line-referral.js lineReferralStamp): врачу — его включённый
    // внутренний источник (присланное браузером не читается), стойке — только явно
    // присланный и включённый источник; своя строка — пусто. В списках записи колонки нет:
    // правкой её не меняет никто, upsert её не пишет (компилятор штампов в upsert не ставит).
    stamps: { created_by: { on: 'insert' }, referred_by_source_id: { on: 'insert', resolve: 'line_referral' } },
    write: { insert: { roles: ['admin','registrar','doctor'], columns: ['visit_id','service_id','doctor_id','quantity','unit_price','total','status','consultation_type_id','scheduled_at','price_tier','package_id',
                       // SERVICES_PACKAGES_V1 — в списке, чтобы их могла вписать сама дверь /api/db:
                       // routes/db.js затирает присланное и ставит цену пакета (domain/package-lines.js).
                       'package_full','package_price',
                       'referral_note'] },   // DOCTOR_REFERRAL_DESK_V1 (мигр. 270) — «Рекомендация для регистратуры» мастера направления врача
             // V3120_FIX (M2) — doctor_id отсюда убран: врача строки меняет только
             // patient_card_set_doctor (проверяет счёт, закрытый период и что это
             // живой исполнитель). Экранов, писавших его табличным путём, нет.
             update: { roles: ['admin','registrar','doctor','lab','nurse'], columns: ['status','consultation_type_id','notes',
             'sample_collected_at','verified_by','verified_at','package_id','package_full','package_price'],
             // PACKAGES_V1 (ревью I-3) — пометку пакета правкой можно только
             // СНЯТЬ: пакет вне срока визита иначе запирает весь счёт. Ставится
             // пакет лишь при заведении строки (и там проверяется, routes/db.js).
             onlyValues: { package_id: [null], package_full: [null], package_price: [null] } },   // SERVICES_PACKAGES_V1 — снятый пакет снимает и свою цену (routes/db.js)   // LAB_HANDLING_V1 (lab) + PROCEDURES_V1 (nurse отмечает выполнение)
             delete: { roles: ['admin','registrar'], bulkBy: ['visit_id'] } },   // V3120_FIX (M9) — окно визита снимает услугу парой visit_id+service_id
    // BRANCH_ORIGIN_V1 — правило то же, что у patients выше, и здесь оно и
    // работает: кабинет врача и процедуры спрашивают `.is('sync_origin', null)`
    // — «работа этого здания» (решение владельца 2026-09-02). Фильтр серверный:
    // их .limit() иначе тратился бы на чужие строки.
    // LAB_ONE_CLINIC_V1 (миграция 085) — лаборатория с тех пор спрашивает этот фильтр
    // УСЛОВНО: doc_settings.lab_scope решает, обслуживает она всю клинику (по
    // умолчанию) или только своё здание. Фильтр остаётся здесь ради второго
    // случая — см. views/lab-scope.js.
    // created_by/clinic_item_id: аптека, процедуры и рабочий стол врача
    // отбирают СВОИ строки и строки С ТОВАРОМ (`.not('clinic_item_id','is',null)`
    // — это и есть «что списано со склада»). Обе колонки уже читаются.
    filters: ['id','visit_id','service_id','status','invoice_item_id','doctor_id','created_at','notes','sync_origin','created_by','clinic_item_id'],   // notes filter: WS_DERIVED_DOCS_V1 (.not('notes','is',null))
    // DOCTOR_WORKSPACE_V1 — the My-services queue joins the whole clinical
    // context off one row: services (+nested type/department), the booked
    // consultation type, the provider (doctor_id -> users, easymed aliases it
    // `users:doctor_id(...)`), the visit (+nested patient), and the dispensed
    // product (easymed calls that relation clinic_items; the table is products).
    embed:   { services: { table:'services', fk:'service_id', columns:['id','name','code','price','is_lab','result_unit','ref_low','ref_high','ref_text','specimen','type','duration_minutes','tax_rate','type_id','category_id','tube_color','department_id','external_lab'] },   // department_id: PROCEDURES_V1; code — шапка документа приёма; external_lab: EXTERNAL_LAB_V1 (подпись в очереди лаборатории)
               products: { table:'products', fk:'clinic_item_id', columns:['id','name','unit'] },
               clinic_items: { table:'products', fk:'clinic_item_id', columns:['id','name','unit'] },
               consultation_types: { table:'consultation_types', fk:'consultation_type_id', columns:['id','name','name_ru','name_uz','price'] },
               // RECEIPT_DOB_PERFORMER_V1 — `role` нужен чеку: он печатает, КТО оказал
               // услугу — врач, лаборант или медсестра. Специальности хватает только
               // врачам, у медсестры и лаборанта она пустая.
               doctor_id: { table:'users', fk:'doctor_id', columns:['id','full_name','specialty','role'] },
               verified_by: { table:'users', fk:'verified_by', columns:['id','full_name'] },   // performer:verified_by(...) в процедурах
               created_by: { table:'users', fk:'created_by', columns:['id','full_name'] },     // creator:created_by(...) — кто добавил строку в смету
               // PACKAGES_V1 — чек и счёт печатают, из какого пакета строка и его скидку.
               service_templates: { table:'service_templates', fk:'package_id', columns:['id','name','discount_percent','is_package'] },   // SERVICES_PACKAGES_V1 — «пакет» на бланке — только у пакета (is_package)
               // branch_id: отбор по корпусу (branch-filter: visit_services →
               // visits.branch_id); referral_source_id — отчёт по источникам.
               // Обе колонки visits и так отдаёт напрямую тем же ролям.
               visits: { table:'visits', fk:'visit_id', columns:['id','visit_date','patient_id','status','doctor_id','branch_id','referral_source_id'] } },
  },
  lab_results: {
    // LIS_INGEST_V1 — source ('manual' | 'analyzer') стоит ТОЛЬКО в чтении: его
    // ставит сервер при приёме с прибора, и браузер не должен уметь объявить
    // машинное значение набранным руками или наоборот.
    read:  { roles: ALL_STAFF, columns: ['id','visit_service_id','parameter','value','numeric_value','unit','reference_range','flag','notes','entered_by','entered_at','verified_by','verified_at','created_at','ref_low','ref_high','sync_origin','source','raw_value'] },   // ref_low/high: LAB_HANDLING_V1 (mig 041); sync_origin: BRANCH_ORIGIN_V1 (mig 083); source: LIS_INGEST_V1 (mig 123); raw_value: LAB_ROUND_V1 (mig 279) — только чтение, пишет приём
    write: { insert: { roles: ['admin','lab'], columns: ['visit_service_id','parameter','value','numeric_value','unit','reference_range','flag','notes','entered_by','ref_low','ref_high'] },
             update: { roles: ['admin','lab'], columns: ['parameter','value','numeric_value','unit','reference_range','flag','notes','verified_by','verified_at','ref_low','ref_high'] },
             delete: { roles: ['admin'] } },
    filters: ['id','visit_service_id','sync_origin'],   // sync_origin: BRANCH_ORIGIN_V1 — «своё здание» одним запросом
    embed:   {},
  },
  invoices: {
    // payer_id: COVERAGE_SPLIT_V1 (mig 054) — кому выставлен счёт (null = пациенту)
    read:  { roles: ALL_STAFF, columns: ['id','invoice_number','visit_id','patient_id','branch_id','subtotal','discount_amount','post_sale_discount','total_amount','paid_amount','status','created_by','created_at','voided_at','paid_at','admission_id','payer_id',
             'sync_origin','discount_source','discount_note','doctor_discount_share','payer_policy_id','policy_percent'] },   // INSURANCE_POLICY_V1 (мигр. 303) — программа страховой и её процент   // DISCOUNT_V2 (мигр. 273) — какая скидка, почему, доля скидки, уменьшающая долю врача   // admission_id: BED_CONSOLE_V1 (mig 040); sync_origin: BUILDING_REPORTS_V1 — из какого ЗДАНИЯ счёт (мигр. 087); ставится только приёмом порции, поэтому не writable
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // invoices are created/updated ONLY via billing RPCs (server-computed money)
    // created_at/created_by: REPORT_PERIOD_V1 — выручка и «мои счета» считаются
    // ЗА ПЕРИОД и ПО КАССИРУ. Обе колонки и так читаются (см. read выше); без них
    // в этом списке отбор по датам уезжал в браузер после limit, то есть отчёт
    // молча считался по случайной части периода.
    filters: ['id','visit_id','patient_id','branch_id','status','admission_id','payer_id','sync_origin','created_at','created_by'],
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','mrn','full_name','phone'] },   // phone — экспорт реестра счетов
               payers:   { table:'payers',   fk:'payer_id',   columns:['id','name','kind'] },
               branches: { table:'branches', fk:'branch_id',  columns:['id','name'] } },
  },
  invoice_items: {
    // discount_amount: PACKAGES_V1 (mig 154) — the line's OWN discount (package), 0 = none.
    read:  { roles: ALL_STAFF, columns: ['id','invoice_id','service_id','description','quantity','unit_price','total','created_at','discount_amount','discount_rate'] },   // DISCOUNT_RATES_V1 (мигр. 274) — процент строки по ставкам скидки
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // written only by billing RPCs
    filters: ['id','invoice_id','service_id'],
    // INVOICE_PARENT_V1 — строка счёта тянет ШАПКУ счёта: без неё ни экспорт
    // реестра услуг (нужны номер, дата, пациент), ни отбор по филиалу
    // (branch-filter: invoice_items → invoices.branch_id) не собираются. Ролей
    // это не расширяет: та же колонка тем же ALL_STAFF уже отдаётся напрямую из
    // invoices — здесь она лишь становится доступна одним запросом вместо двух.
    embed:   { services: { table:'services', fk:'service_id', columns:['id','name','type','tax_rate','type_id','category_id'] },   // FINAL_ROLES_SYNC_FIX_V1 (M1) — default_doctor_percent отсюда убран: доля врача не для всех, кто читает счета
               invoices: { table:'invoices', fk:'invoice_id', columns:['id','invoice_number','visit_id','admission_id','patient_id','branch_id','payer_id',
                            'subtotal','discount_amount','total_amount','paid_amount','status','created_by','created_at','paid_at','sync_origin'] } },
  },
  payments: {
    read:  { roles: ALL_STAFF, columns: ['id','invoice_id','amount','method','cashier_id','notes','paid_at','created_at','shift_id'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // written only by the record_payment RPC
    // notes: возврат ищет свой платёж по пометке возврата (invoice-actions.js).
    filters: ['id','invoice_id','method','shift_id','notes'],
    // Платёж не носит branch_id — филиал у него только через счёт. Это ровно тот
    // путь, что записан в branch-filter.js (payments → invoices.branch_id), и
    // без этой связи отбор по корпусу для кассы не собирался вовсе.
    embed:   { invoices: { table:'invoices', fk:'invoice_id', columns:['id','invoice_number','branch_id','patient_id','status'] } },
  },
  cash_shifts: {
    // Drawer figures (counted / over-short) are sensitive → cashier + admin only,
    // not ALL_STAFF. The cashier workspace reads its own shift via the
    // cash_shift_summary RPC; this raw read backs the Head-cashier overview.
    // V3120_FIX (мигр. 194) — auto_closed: смена закрыта в полночь без пересчёта.
    // CASHIER_HEAD_V1 (мигр. 219) — closed_by: кто закрыл смену (старший кассир закрывает чужие).
    read:  { roles: ['admin','cashier'], columns: ['id','cashier_id','branch_id','opening_float','opened_at','closed_at','counted_amount','expected_amount','over_short','status','notes','created_at','auto_closed','closed_by'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // written only by the cash-shift RPCs (money)
    filters: ['id','cashier_id','status','branch_id'],
    embed:   { users: { table:'users', fk:'cashier_id', columns:['id','full_name'] },
               closed_by: { table:'users', fk:'closed_by', columns:['id','full_name'] } },
  },
  cash_movements: {
    // «Внести»/«Изъять» drawer movements — read backs the cashier «История»
    // feed (CASHIER_HISTORY_ALL_V1); written only by the cash_move RPC (money).
    read:  { roles: ['admin','cashier'], columns: ['id','shift_id','kind','amount','article','note','created_by','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','shift_id','kind'],
    embed:   {},
  },
  // created_at: список филиалов и выгрузка справочника сортируются по дате
  // заведения (порядок создания = порядок в настройках). Колонка есть в таблице
  // с самого начала; её отсутствие здесь роняло ВЕСЬ запрос, а не только сортировку.
  // BRANCH_PROFILE_V1 (mig 241) — профиль здания для сайта и партнёров:
  // названия uz/en, адрес кодами справочника (мигр. 132) с улицей и ориентиром
  // на трёх языках, карта, показ на сайте. name остаётся тем, что показывает
  // программа. Пишет то же право «Филиалы»; в филиале общее не меняется, у
  // своего здания главного адрес, карта и телефон — в «Компании» (routes/db.js,
  // 409); формат — shared/branch-profile.js storedBranchProblems.
  branches: { read:{roles:ALL_STAFF, columns:['id','name','phone','address','is_24_7','working_hours','active','created_at',
                'name_uz','name_en','country_code','region_code','district_code','street_ru','street_uz','street_en',
                'landmark_ru','landmark_uz','landmark_en','maps_url','show_public']},   // BRANCH_PROFILE_V1 (mig 241)
              write:{ grant:'settings.branches',
                      insert:{roles:['admin'],columns:['name','phone','address','license_number','is_24_7','working_hours',
                        'name_uz','name_en','country_code','region_code','district_code','street_ru','street_uz','street_en',
                        'landmark_ru','landmark_uz','landmark_en','maps_url','show_public']},   // BRANCH_PROFILE_V1
                      update:{roles:['admin'],columns:['name','phone','address','license_number','is_24_7','working_hours','active',
                        'name_uz','name_en','country_code','region_code','district_code','street_ru','street_uz','street_en',
                        'landmark_ru','landmark_uz','landmark_en','maps_url','show_public']},   // BRANCH_PROFILE_V1
                      delete:{roles:[]} },
              filters:['id','active'], embed:{} },
  payers:    { read:{roles:ALL_STAFF,columns:['id','name','kind','active']},
               write:{ grant:'settings.payers',insert:{roles:['admin'],columns:['name','kind']},update:{roles:['admin'],columns:['name','kind','active']},delete:{roles:[]}},
               filters:['id','active','kind'], embed:{} },
  // REFERRAL_SOURCE_PERSON_V1 (mig 058) — a source is usually a person the clinic
  // pays a commission to: ФИО in parts, contact, workplace, district, and the
  // payout details. `name` stays the display label every consumer reads and is
  // composed from the name parts by the editor.
  // REFERRAL_CATEGORY_RATES_V1 (mig 115) — `category_id` is the real link that
  // replaced the free-text `category`; the text column stays readable only so a
  // row the migration could not link is still visible. reward_mode / own_percent
  // / own_rates hold this source's OWN rates when it does not follow its
  // category's. own_rates is JSON — the compiler serialises it, the route parses
  // it back (see `json` below).
  // REFERRAL_SOURCE_CODE_V1 (mig 116) — `code` is readable everywhere and
  // writable NOWHERE: a trigger assigns it. Letting a form send it back would
  // put two partners on one number in a payout sheet already circulating.
  // INPATIENT_BONUS_V1 (mig 155) — inpatient_bonus_enabled / inpatient_pct /
  // inpatient_fixed: the source's reward for sending a patient into the
  // hospital. Money columns — behind «Цены и проценты» like own_percent.
  // INTERNAL_REFERRAL_V1 (mig 117) — `doctor_id` ties a source to a member of
  // staff: an internal referral. Readable, writable NOWHERE — the link is made
  // by a trigger when the doctor is hired, so a form cannot point one doctor's
  // source at another doctor.
  // REFERRAL_RATES_GUARD_V1 (3.22.0, ревью) — регистратура ЗАВОДИТ источник
  // (`nonAdminColumns`: имя, контакты, категория), но ставки и реквизиты выплаты
  // нового источника — те же деньги, что при правке: только по праву плитки
  // «Список источников: Изменение» вместе с «Ценами и процентами» (moneyColumns
  // в permission-catalog.js; query-compiler.js moneyGuard). Прежде вставка по
  // списку ролей денег не проверяла вовсе, и регистратор заводил партнёра с любой
  // особой ставкой. Окно «Настроек» не-администратору денежных полей и так не
  // показывает (settings-hub.js grantCols), импорт пишет только заполненные ячейки.
  referral_sources: { read:{roles:ALL_STAFF,columns:['id','name','code','doctor_id','category','category_id','last_name','first_name','middle_name',
                 'phone','workplace','district','payment_type','card_number','reward_mode','own_percent','own_rates','service_rates','inpatient_bonus_enabled','inpatient_pct','inpatient_fixed','specialty','representative_id','active']},   // REFERRALS_CRM_V1 — specialty (форма), representative_id (только чтение: пишет RPC referrals_assign_representative)
               write:{ grant:'settings.referral_sources',insert:{roles:['admin','registrar'],columns:['name','category','category_id','last_name','first_name','middle_name',
                 'phone','workplace','district','payment_type','card_number','reward_mode','own_percent','own_rates','service_rates','inpatient_bonus_enabled','inpatient_pct','inpatient_fixed','specialty'],
                 nonAdminColumns:['name','category','category_id','last_name','first_name','middle_name','phone','workplace','district','specialty']},   // REFERRAL_RATES_GUARD_V1
                 update:{roles:['admin'],columns:['name','category','category_id','last_name','first_name','middle_name',
                 'phone','workplace','district','payment_type','card_number','reward_mode','own_percent','own_rates','service_rates','inpatient_bonus_enabled','inpatient_pct','inpatient_fixed','specialty','active'],bulkBy:['doctor_id']},delete:{roles:[]}},   // bulkBy: V3120_FIX (M9) — referral-reward-editor.js правит свой источник врача по doctor_id
               filters:['id','active','category_id','doctor_id'], json:['own_rates','service_rates'],   // REFERRAL_SERVICE_RATES_V1 (mig 273) — особые ставки по услугам, JSON как own_rates
               embed:{ referral_source_categories:{table:'referral_source_categories',fk:'category_id',columns:['id','name']},
                       // REFERRAL_SOURCES_REP_COLUMN_V1 — имя медпредставителя в «Списке источников»
                       representative:{table:'users',fk:'representative_id',columns:['id','full_name']} },
               // REP_OWN_DOCTORS_V1 (2026-11-18). Владелец: «Med rep should not see internal doctors and they only
               // have to see only their own doctors on their name, and even they shouldn't see other med rep's
               // doctors». Медпредставитель получает только строки, где representative_id — он сам: ни врачей
               // клиники (у их строк представителя нет), ни ничьих, ни чужих — в любом экране и в embed'ах.
               // Остальным правило снято (lift 'not_representative', pay-visibility.js): их список не меняется.
               scope:{ column:'representative_id', allRoles:['admin'], lift:'not_representative' } },
  // DOCTOR_WORKSPACE_V1 — columns the My-services doctor dashboard and the
  // workspace read. `active` is a generated mirror of is_active (mig 032) so
  // easymed's `.eq('active', true)` filters work unchanged; the rates/KPI
  // columns are JSON blobs. rooms embed = the doctor's cabinet
  // (users:doctor_id(rooms(name, floors(name))) in the queue).
  // CALENDAR_BOOKING_V1 — branch_id ЧИТАЕТСЯ. Колонка существует с миграции
  // 019, но реестр её не отдавал, и «Календарь записи» получал 400 на весь
  // запрос врачей — то есть рисовал пустую рейку. Здание у врача — настоящие
  // данные (сотрудники ездят по зданиям справочником, STAFF_SYNC_V1), и
  // регистратуре надо видеть, чей это врач. Не writable: карточка сотрудника
  // правится своими путями, а не общим табличным редактором (write у users
  // пуст целиком и остаётся пустым).
  users:     { read:{roles:ALL_STAFF, columns:['id','username','full_name','role','is_active','active','extra_roles',
                'phone','email','specialty','is_doctor','doctor_category','salary_type','salary_fixed','salary_percent',
                'service_rates','referral_rates','kpi_links','license_expiry_date','room_id','branch_id',
                'working_hours','scheduling_mode',
                // CLOUD_LEFTOVER_COLUMNS_V1 (2026-09-06) — `license_number` в
                // таблице ЕСТЬ с миграции 002, но читать её было нельзя, и экран
                // профиля врача просил её вместе с двумя десятками облачных
                // полей. Компилятор отвергает запрос целиком из-за любой
                // неизвестной колонки — профиль был пуст всегда. Номер лицензии
                // видит весь персонал: он и так печатается на бланках приёма.
                //
                // `photo_url` СЮДА НЕ ДОБАВЛЯТЬ: этой колонки у сотрудника в
                // офлайн-схеме нет вовсе (проверка соответствия реестра схеме
                // поймала её здесь же). Фото врача офлайн не хранится.
                // CUSTOM_ROLES_V1 (миграция 133) — код своей роли клиники. Читают
                // экраны сотрудников и загрузчик прав; пишет его только
                // routes/users.js (как и саму роль).
                'custom_role_code',
                // CALL_FROM_CRM_V1 (миграция 134) — внутренний номер сотрудника
                // на АТС. Читает его весь персонал, и круга это не расширяет: в
                // журнале звонков internal_number и так видит каждый, кто видит
                // сам журнал, а без сопоставления «номер → человек» разбор по
                // операторам показывал бы четырёхзначные числа вместо имён.
                'pbx_extension',
                'license_number',
                // DOCTOR_PUBLIC_PROFILE_V1 (миграция 159) — публичный профиль
                // врача: хранится офлайн и читается экранами (профиль врача,
                // карточка сотрудника) — основа будущего API для партнёров.
                // Пишут его update_my_doctor_profile и routes/users.js.
                'full_name_ru','full_name_uz','full_name_en',
                'academic_title_ru','academic_title_uz','academic_title_en',
                'bio_ru','bio_uz','bio_en',
                'education_entries','experience_entries','certifications_entries','prof_dev_entries',
                'experience_years','instagram_url','telegram_url','photo_url',
                // CLINIC_API_FIX_V1 — STAFF_SYNC_V1 (миграция 086): 0 — строка
                // приехала из главного здания. «Мой профиль» читает её, чтобы
                // врач сразу видел, что профиль здесь только смотрят (правка
                // переписалась бы синхронизацией; сервер и так отвечает 409).
                // Только чтение: write у users пуст, пишут синхронизация и 086.
                'is_local',
                // DOCTOR_PROFILE_V1 (мигр. 243) — показ врача на сайте и у
                // партнёров, языки приёма, «работает с», срок записи для
                // партнёров, счётчик очереди. Читают карточка сотрудника и «Мой
                // профиль»; пишут routes/users.js и update_my_doctor_profile.
                'is_public','languages','practice_since','booking_days','show_queue_count',
                // SYMPTEX_FIELDS_V1 (мигр. 285) — «Принимает» (взрослых / детей / всех); пишут те же двое.
                'patients_age'],
                // V3120_FIX (F1) — ДЕНЬГИ СОТРУДНИКА ВИДЯТ НЕ ВСЕ. Раньше любой
                // вошедший одним запросом к users забирал оклад, процент и
                // ставки каждого сотрудника. Теперь их видят администратор,
                // держатели «Оплаты врачей» / «Ставок врачей» и «Сотрудники →
                // Цены и проценты» (pay-visibility.js, правило employee_pay) —
                // то же правило, что у routes/users.js. Свою строку (own: id)
                // человек видит всегда. service_rates остаётся «кто какую
                // услугу оказывает» и своей ценой врача (мастер записи и CRM
                // по ним выбирают исполнителя и цену), но без процента и
                // фиксированной оплаты (partial).
                restricted: { lift: 'employee_pay', own: 'id',
                  columns: ['salary_type','salary_fixed','salary_percent','service_rates','referral_rates','kpi_links'],
                  partial: { service_rates: 'rates_public' } } },   // SCHED_V1 — the wizard's slot engine; branch_id — CALENDAR_BOOKING_V1
               write:{insert:{roles:[]},update:{roles:[]},delete:{roles:[]}},
               // room_id: настройки кабинетов спрашивают «кто закреплён за этим
               // кабинетом» — колонка уже читается строкой выше.
               filters:['id','role','is_active','active','is_doctor','room_id'],
               json:['service_rates','referral_rates','kpi_links',
                     'education_entries','experience_entries','certifications_entries','prof_dev_entries','languages'],   // DOCTOR_PUBLIC_PROFILE_V1; DOCTOR_PROFILE_V1 — языки приёма списком
               embed:{ rooms: { table:'rooms', fk:'room_id', columns:['id','name'] } } },
  products: {
    read:  { roles: ALL_STAFF, columns: ['id','name','code','unit','category','sale_price','on_hand','reorder_level','active','created_at','updated_at',
             'base_unit','purchase_unit','pack_factor','consumption_unit','consumption_factor','is_drug','avg_cost','track_batches','procurement_category','supplier_id',
             'vat_rate'],   // SUPPLIERS_VAT_V1 (мигр. 222) — НДС в цене продажи товара
             // OWN_SHELF_ONLY_V1 — остаток СКЛАДА видят те, кто видит склад
             // (администратор, кладовщик, «Закупки»: pay-visibility.js
             // seesWarehouseStock). Врачу и медсестре он приходит пустым: они
             // выдают пациенту только со своих полок (владелец 28.09).
             restricted: { lift: 'warehouse_stock', columns: ['on_hand'] } },
    // SUPPLIERS_VAT_V1 — ЦЕНУ ПРОДАЖИ И НДС ПИШЕТ ТОЛЬКО КАРТОЧКА ТОВАРА
    // (rpc/catalog-goods.js product_save): там проверка ставки, а пишут те же
    // администратор и склад (ревью F1 — как в 3.12.1). sale_price отсюда убрана
    // (её писала только карточка), vat_rate сюда и не добавлялась. Остальные
    // колонки открыты, как были: выбор единицы в
    // окне списания (item-picker-modal.js) пишет unit напрямую.
    write: { insert: { roles: ['admin','inventory'], columns: ['name','code','unit','category','reorder_level','active',
                'base_unit','purchase_unit','pack_factor','consumption_unit','consumption_factor','is_drug','track_batches','procurement_category','supplier_id'] },
             update: { roles: ['admin','inventory'], columns: ['name','code','unit','category','reorder_level','active',
                'base_unit','purchase_unit','pack_factor','consumption_unit','consumption_factor','is_drug','track_batches','procurement_category','supplier_id'] },
             delete: { roles: [] } },
    filters: ['id','active','category','code','name','procurement_category','is_drug'],
    embed:   { suppliers: { table:'suppliers', fk:'supplier_id', columns:['id','name'] } },
  },
  stock_movements: {
    // STOCK_LOG_V1 (mig 128) — holder_type/holder_id это КОМУ выдано: сотруднику,
    // в кабинет или в отдел. До этой строки получатель существовал в базе и не
    // читался ниоткуда, и журналу приходилось вылавливать его имя из начала
    // основания (rpc/departments.js stripRecipient).
    //
    // И ЗДЕСЬ ЖЕ КРУГ ЧИТАЮЩИХ СУЗИЛСЯ ДО СКЛАДА. Пока стоял ALL_STAFF, вся
    // затея с областью видимости («каждый видит своё, заведующая — свой отдел»)
    // держалась на одном RPC, а рядом с ним открытой стояла вторая дверь: любая
    // вошедшая медсестра одним запросом к /api/db забирала ВЕСЬ журнал клиники —
    // вместе с получателями и закупочными ценами, то есть ровно с тем, что RPC у
    // неё и отнял. Решение владельца (23.09) касалось данных, а не экрана,
    // поэтому закрыты обе двери. Кто журнал и так видит целиком (администратор,
    // кладовщик), читает его напрямую; всем остальным его отдаёт
    // rpc/stock-log.js — столько, сколько им положено, и это ЕДИНСТВЕННЫЙ путь.
    // Настроенная клиникой роль «Закупки» сюда не попадает по имени роли — и не
    // должна: её уровень доступа умеет читать только RPC (grants), а реестр
    // знает лишь восемь основных ролей.
    read:  { roles: ['admin','inventory'], columns: ['id','product_id','kind','qty','unit_cost','reference_type','reference_id','note','created_by','created_at','supplier_id','batch_no','expiry_date','branch_id','holder_type','holder_id',
             'vat_rate','vat_amount'] },   // RECEIVE_EASYMED_V1 (mig 037); branch_id — в каком здании движение; SUPPLIERS_VAT_V1 (мигр. 222) — НДС прихода
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    // Карточка товара и «Движения» — это ЖУРНАЛ ЗА ПЕРИОД: отбор по дате, виду
    // документа и ненулевому количеству/цене считает SQL, иначе выборка
    // обрезается limit'ом раньше, чем доходит до нужного месяца. unit_cost
    // фильтруется тем же складом, что её и читает (см. read), — круга это не
    // расширяет, фильтр лишь позволяет её не грузить.
    // STOCK_LOG_V1 — получатель, партия, срок и поставщик стали фильтрами по той
    // же причине: «что лежит у этого отдела», «что из этой партии» и «что
    // просрочено» — это ОТБОР, и считать его должен SQL, а не браузер поверх
    // обрезанной limit'ом выборки (S5, «Сроки годности», читает те же колонки).
    filters: ['id','product_id','kind','created_at','qty','unit_cost','reference_type','branch_id','holder_type','holder_id','batch_no','expiry_date','supplier_id'],
    embed:   { products: { table:'products', fk:'product_id', columns:['id','name','unit','base_unit'] },
               created_by: { table:'users', fk:'created_by', columns:['id','full_name'] } },   // users:created_by(full_name) — кто провёл движение
  },
  // lab_scope: LAB_ONE_CLINIC_V1 (mig 085) — «лаборатория обслуживает всю
  // клинику / только своё здание». ЧИТАЮТ ВСЕ (лаборант должен знать, почему в
  // его очереди пробирки соседнего корпуса — раздел решает это на каждой
  // загрузке), МЕНЯЕТ ТОЛЬКО АДМИНИСТРАТОР: это устройство клиники, и оно
  // уезжает филиалам со справочником (branch-sync/catalogue.js).
  // CLINIC_PROFILE_V1 (mig 240) — профиль клиники: названия и описание на
  // uz/en, адрес здания кодами справочника и улицей на трёх языках, сайт и
  // соцсети, карта, пути к файлам логотипов (корзина clinic-logos). Бланки
  // печатают прежние clinic_name и address; новое идёт наружу (API) и в
  // предпросмотр «Компании». Пишет тот же ключ «Компания».
  doc_settings: {
    read:  { roles: ALL_STAFF, columns: ['id','clinic_name','address','phone','email','license','logo_data_url','accent_color','paper_size','show_watermark','footer_note','legal_note','lab_scope','lab_round_analyzer','updated_at',
                                         'name_uz','name_en','about_ru','about_uz','about_en','country_code','region_code','district_code','street_ru','street_uz','street_en','website','telegram_bot','telegram_channel','instagram','maps_url','logo_square_path','logo_portrait_path','clinic_type'] },   // CLINIC_PROFILE_V1 (mig 240) — профиль клиники; SYMPTEX_FIELDS_V1 (mig 285) — тип клиники
    write: { grant:'settings.company', insert: { roles: [] },
             update: { roles: ['admin'], columns: ['clinic_name','address','phone','email','license','logo_data_url','accent_color','paper_size','show_watermark','footer_note','legal_note','lab_scope','lab_round_analyzer',
                                                   'name_uz','name_en','about_ru','about_uz','about_en','country_code','region_code','district_code','street_ru','street_uz','street_en','website','telegram_bot','telegram_channel','instagram','maps_url','logo_square_path','logo_portrait_path','clinic_type'] },   // CLINIC_PROFILE_V1 (mig 240) — профиль клиники; SYMPTEX_FIELDS_V1 (mig 285) — тип клиники
             delete: { roles: [] } },
    filters: ['id'],
    embed:   {},
  },
  // Clinic-wide print/branding for the rich 6-type document designer (documents.js /
  // doc-settings.js). `settings` is a JSON blob (declared in `json` below), keyed by
  // company_id — allow-listed here so it survives the tenancy no-op and can serve as
  // the upsert conflict target (ON CONFLICT (company_id)).
  doc_branding: {
    read:  { roles: ALL_STAFF, columns: ['id','company_id','settings','updated_at'] },
    write: { grant:'settings.documents', insert: { roles: ['admin'], columns: ['company_id','settings','updated_at'] },
             update: { roles: ['admin'], columns: ['company_id','settings','updated_at'] },
             delete: { roles: [] } },
    filters: ['id','company_id'],
    json:    ['settings'],
    embed:   {},
  },
  // DEPARTMENTS_V1 (mig 138) — head_user_id: руководитель отдела (врач или
  // медсестра — правило проверяет rpc/departments.js, сюда колонка добавлена,
  // чтобы списки и карточки могли её прочитать и показать имя через embed).
  departments: { read:{roles:ALL_STAFF,columns:['id','name','code','kind','active','created_at','head_user_id']},
    write:{insert:{roles:['admin'],columns:['name','code','kind','active','head_user_id']},update:{roles:['admin'],columns:['name','code','kind','active','head_user_id']},delete:{roles:[]}},
    filters:['id','active','kind','head_user_id'], embed:{ users: { table:'users', fk:'head_user_id', columns:['id','full_name'] } } },
  // DEPARTMENTS_V1 — журнал отдела: пишет только сервер (rpc/departments.js,
  // issue_stock_lines, create_requisition); читает карточка отдела.
  department_events: { read:{roles:ALL_STAFF,columns:['id','department_id','kind','actor_id','details','created_at']},
    write:{insert:{roles:[]},update:{roles:[]},delete:{roles:[]}},
    filters:['id','department_id','kind','created_at'], json:['details'],
    embed:{ users: { table:'users', fk:'actor_id', columns:['id','full_name'] } } },
  service_types: { read:{roles:ALL_STAFF,columns:['id','name','code','billing_mode','active','created_at']},
    write:{ grant:'settings.service_types',insert:{roles:['admin'],columns:['name','code','billing_mode','active']},update:{roles:['admin'],columns:['name','code','billing_mode','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  // DOCTOR_PROFILE_V1 (мигр. 243) — английское название, длительность приёма
  // вида и вид для партнёров (initial / repeat). Формат и единственность
  // вида — routes/db.js (consultTypeFormatRefusal / consultKindRefusal);
  // CHECK и UNIQUE — запасной замок.
  consultation_types: { read:{roles:ALL_STAFF,columns:['id','name','name_ru','name_uz','sort_order','price','active','created_at',
                'name_en','duration_minutes','api_kind']},   // DOCTOR_PROFILE_V1
    write:{ grant:'settings.consultation_types',
            insert:{roles:['admin'],columns:['name','name_ru','name_uz','sort_order','price','active','name_en','duration_minutes','api_kind']},
            update:{roles:['admin'],columns:['name','name_ru','name_uz','sort_order','price','active','name_en','duration_minutes','api_kind']},
            delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  // CATEGORY_DISCOUNT_V1 (миграция 107) — discount_percent: скидка группы.
  // Читают все (карта пациента показывает её рядом с категорией), пишет только
  // администратор — это деньги клиники, а не оформление.
  patient_categories: { read:{roles:ALL_STAFF,columns:['id','name','tier','discount_percent','active','created_at','reduces_doctor_share','discount_rates']},   // DISCOUNT_V2 (мигр. 273) — «Скидка уменьшает долю врача»; DISCOUNT_RATES_V1 (мигр. 274) — ставки по услугам
    write:{ grant:'settings.patient_categories',insert:{roles:['admin'],columns:['name','tier','discount_percent','active','reduces_doctor_share','discount_rates']},update:{roles:['admin'],columns:['name','tier','discount_percent','active','reduces_doctor_share','discount_rates']},delete:{roles:[]}},
    filters:['id','active','name'], json:['discount_rates'], embed:{} },   // DISCOUNT_RATES_V1
  floors: { read:{roles:ALL_STAFF,columns:['id','name','level','active','created_at']},
    write:{ grant:'settings.rooms',insert:{roles:['admin'],columns:['name','level','active']},update:{roles:['admin'],columns:['name','level','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  // ROOMS_SETUP_V1 — code/room_type/capacity/queue_mode добавлены миграцией 082;
  // без них объединённый раздел «Помещения» мог создать строку, но не описать её.
  // CALENDAR_BOOKING_V1 (миграция 099) — working_hours: у кабинета свой рабочий
  // день (процедурная открывается позже регистратуры, забор крови закрывается
  // в 11:00). Форма JSON — в точности users.working_hours: окно дня считает
  // один общий движок (services/rpc/slot-engine.js), и две разные формы
  // означали бы две разные правды о том, что свободно. Пустая строка =
  // «часов не задано» → берутся часы клиники.
  // ROOMS_WARDS_DEPT_V1 — `department_id` и `notes`: разметка настроек их уже
  // показывала, а разрешения на них не было, и выбранный отдел молча пропадал.
  rooms: { read:{roles:ALL_STAFF,columns:['id','name','code','room_type','capacity','queue_mode','floor_id','department_id','notes','active','created_at','working_hours','plan_x','plan_y','plan_w','plan_h']},
    write:{ grant:'settings.rooms',insert:{roles:['admin'],columns:['name','code','room_type','capacity','queue_mode','floor_id','department_id','notes','active','working_hours','plan_x','plan_y','plan_w','plan_h']},update:{roles:['admin'],columns:['name','code','room_type','capacity','queue_mode','floor_id','department_id','notes','active','working_hours','plan_x','plan_y','plan_w','plan_h']},delete:{roles:[]}},
    filters:['id','active','floor_id','department_id','room_type','queue_mode'],
    embed:{ floors:{table:'floors',fk:'floor_id',columns:['id','name']},
            departments:{table:'departments',fk:'department_id',columns:['id','name','kind']} } },
  wards: { read:{roles:ALL_STAFF,columns:['id','name','code','floor_id','department_id','active','created_at','type','billing_mode','price_per_day','price_per_hour','color','plan_x','plan_y','plan_w','plan_h','ward_class']},   // ward_class: JOURNALS_V1_WARD_CLASS (мигр. 234)
    write:{ grant:'settings.rooms',insert:{roles:['admin'],columns:['name','code','floor_id','department_id','active','type','billing_mode','price_per_day','price_per_hour','color','plan_x','plan_y','plan_w','plan_h','ward_class']},update:{roles:['admin'],columns:['name','code','floor_id','department_id','active','type','billing_mode','price_per_day','price_per_hour','color','plan_x','plan_y','plan_w','plan_h','ward_class']},delete:{roles:[]}},   // JOURNALS_V1_WARD_CLASS
    filters:['id','active','floor_id','department_id'],
    embed:{ floors:{table:'floors',fk:'floor_id',columns:['id','name']},
            departments:{table:'departments',fk:'department_id',columns:['id','name','kind']} } },
  // FACILITY_PLAN_V1 (миграция 125) — оборудование клиники и что где стоит.
  // Справочник пишет администратор; размещение — тоже он, и удаляет тоже он:
  // строка размещения — связь без истории, снять её безопасно.
  equipment: { read:{roles:ALL_STAFF,columns:['id','name','kind','active','created_at']},
    write:{ grant:'settings.rooms',insert:{roles:['admin'],columns:['name','kind','active']},update:{roles:['admin'],columns:['name','kind','active']},delete:{roles:['admin']}},
    filters:['id','active'], embed:{} },
  room_equipment: { read:{roles:ALL_STAFF,columns:['id','room_id','ward_id','equipment_id','quantity','created_at']},
    write:{ grant:'settings.rooms',insert:{roles:['admin'],columns:['room_id','ward_id','equipment_id','quantity']},update:{roles:['admin'],columns:['quantity']},delete:{roles:['admin']}},
    filters:['id','room_id','ward_id','equipment_id'],
    embed:{ equipment:{table:'equipment',fk:'equipment_id',columns:['id','name','kind']} } },
  // `status` is intentionally NOT writable via /api/db — bed occupancy/housekeeping
  // is changed only by the inpatient RPCs (admit → occupied, discharge → cleaning,
  // set_bed_status → free/cleaning/maintenance), so a config edit can never desync a
  // bed from an active admission. Insert defaults status to 'free' at the DB level.
  beds: { read:{roles:ALL_STAFF,columns:['id','code','ward_id','status','active','created_at','type','price_per_day','price_per_hour','notes']},
    write:{ grant:'settings.rooms',insert:{roles:['admin'],columns:['code','ward_id','active','type','price_per_day','price_per_hour','notes']},update:{roles:['admin'],columns:['code','ward_id','active','type','price_per_day','price_per_hour','notes']},delete:{roles:[]}},
    filters:['id','active','ward_id'], embed:{ wards:{table:'wards',fk:'ward_id',columns:['id','name']} } },
  // INPATIENT_FLOW_V1 (миграция 091) — колонки маршрута ЧИТАЮТСЯ, но по-прежнему
  // не пишутся: write остаётся пустым во всех трёх операциях. Это не
  // формальность — статус двигает ТОЛЬКО машина маршрута
  // (rpc/inpatient-flow.js), которая проверяет и порядок шагов, и роль. Откройте
  // здесь update, и «первичный осмотр» можно будет проставить себе самому одним
  // PATCH'ем мимо всех проверок.
  //
  // attending_doctor_id добавлен в чтение ещё и потому, что кабинет врача и
  // выгрузка отчётов УЖЕ его запрашивали (consultation.js, reports-export.js) —
  // и получали отказ компилятора: колонки не существовало вовсе.
  admissions: {
    read:  { roles: ALL_STAFF, columns: ['id','admission_no','patient_id','bed_id','ward_id','doctor_id','pathway',
             'chief_complaint','admission_diagnosis','admitted_at','discharged_at','status',
             'accommodation_discount_percent','charge_amount','invoice_id','created_by','created_at',
             'ordered_at','ordered_by','admitted_by','examined_at','examined_by','attending_doctor_id',
             // ADMITTING_DOCTOR_V1 (миграция 113) — приёмный врач, которого
             // медсестра назвала при размещении: списки стационара и кабинет
             // врача показывают, кого ждут с осмотром.
             'admitting_doctor_id',
             'admission_type','stay_mode','planned_discharge_at','cancel_reason',
             // ADMISSION_ORDER_V1 (миграция 092) — отделение словами и дата, на
             // которую госпитализация запланирована: окно медсестры сортирует
             // очередь размещения по ним.
             'department','planned_at',
             // TWO_STEP_DISCHARGE_V1 (миграция 097) — обе половины выписки:
             // заявка врача (исход, куда, рекомендации, кто и когда подал) и
             // оформление старшей медсестры (кем, чек-лист, согласованный долг).
             // ТОЛЬКО ЧТЕНИЕ, как и весь остальной маршрут: write остаётся
             // пустым во всех трёх операциях, и «выписан» нельзя проставить
             // себе самому одним PATCH'ем мимо машины маршрута.
             'discharge_outcome','discharge_destination','discharge_recommendations',
             'discharge_requested_by','discharge_requested_at','discharged_by',
             'discharge_orders_closed','discharge_bill_settled','discharge_docs_given',
             'discharge_note','discharge_debt_ack','discharge_debt_ack_by',
             'discharge_debt_ack_at','discharge_debt_amount'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // admissions are created/updated ONLY via inpatient RPCs (server-computed money)
    filters: ['id','patient_id','bed_id','ward_id','status','doctor_id','attending_doctor_id','admitting_doctor_id','admission_type','stay_mode','department',
      // «Покажи выписанных с таким исходом» — отчёт по исходам спрашивает
      // именно это (TWO_STEP_DISCHARGE_V1).
      'discharge_outcome'],
    embed: {
      // EMBED_NAME_PARTS_V1 (2026-09-06) — имя пациента ЧАСТЯМИ и телефон.
      // Кабинет врача (вкладка «Стационар») просит
      // patients(full_name, last_name, first_name, mrn, phone), а список
      // разрешал только три колонки — и весь запрос отклонялся целиком с
      // «admissions — unknown embed column», то есть вкладка оказывалась пустой.
      // Никакого расширения доступа здесь нет: те же колонки та же роль читает
      // прямым запросом к patients; список embed'а просто отстал от экранов.
      patients: { table:'patients', fk:'patient_id', columns:['id','mrn','full_name','first_name','last_name','middle_name','phone','date_of_birth','gender'] },
      beds:     { table:'beds',     fk:'bed_id',     columns:['id','code'] },
      wards:    { table:'wards',    fk:'ward_id',    columns:['id','name'] },
      users:    { table:'users',    fk:'doctor_id',  columns:['id','full_name'] },
      // Лечащий врач — второй JOIN на users в той же строке. Ключ — сама
      // колонка FK (алиасный embed, `users:attending_doctor_id(full_name)`),
      // как у admission_transfers ниже: без него карта госпитализации не может
      // показать имя лечащего рядом с именем направившего.
      attending_doctor_id: { table:'users', fk:'attending_doctor_id', columns:['id','full_name','specialty'] },
      // Кто ПРОВЁЛ первичный осмотр — третий JOIN на users в той же строке
      // (INPATIENT_REVIEW_V1). Карточка госпитализации и очередь «Ждут лечащего
      // врача» называют его по имени: «осмотрен» без имени осмотревшего — это
      // дата без документа.
      examined_by: { table:'users', fk:'examined_by', columns:['id','full_name'] },
      // ADMITTING_DOCTOR_V1 — приёмный врач: `admitting:admitting_doctor_id(full_name)`.
      admitting_doctor_id: { table:'users', fk:'admitting_doctor_id', columns:['id','full_name','specialty'] },
    },
  },
  // ADMIN_ROWS_GRANTABLE_V1 — пять плиток-денег (полисы, провайдеры, кэшбэк,
  // скидки, ставки врачей) выдаются из «Ролей»: `grant` называет плитку, и её
  // «Изменение» пишет таблицу целиком — у этих плиток без денег ничего нет.
  // LIVE_AUDIT_FIX_V1 — регистратура заводит полис пациента при записи (номер
  // полиса = name, service-picker-modal.js wizSave): прежде вставка была только
  // у администратора, отказ глотался, и номер полиса не сохранялся. Процент
  // покрытия — не её решение (`nonAdminColumns`): новый полис регистратуры — 0 %,
  // остальное — плитка «Полисы» в «Ролях» (`grant`).
  payer_policies: { read:{roles:ALL_STAFF,columns:['id','name','payer_id','coverage_percent','active','created_at']},
    write:{ grant:'settings.payer_policies',insert:{roles:['admin','registrar'],columns:['name','payer_id','coverage_percent','active'],nonAdminColumns:['name','payer_id','active']},update:{roles:['admin'],columns:['name','payer_id','coverage_percent','active']},delete:{roles:[]}},
    filters:['id','active','payer_id'], embed:{ payers:{table:'payers',fk:'payer_id',columns:['id','name']} } },
  payment_providers: { read:{roles:ALL_STAFF,columns:['id','name','fee_percent','active','created_at']},
    write:{ grant:'settings.payment_providers',insert:{roles:['admin'],columns:['name','fee_percent','active']},update:{roles:['admin'],columns:['name','fee_percent','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  // CASHBACK_BY_GROUP_V1 (mig 165) — category_id: группа пациентов правила
  // (NULL — «для всех»). Какое правило действует — rpc/cashback.js cashbackRuleFor.
  // CASHBACK_LIMIT_V1 (mig 304) — spend_percent / spend_max: сколько кэшбэка можно потратить (пусто или 0 — без ограничения).
  cashback_rules: { read:{roles:ALL_STAFF,columns:['id','name','percent','active','created_at','category_id','spend_percent','spend_max']},
    write:{ grant:'settings.cashback_rules',insert:{roles:['admin'],columns:['name','percent','active','category_id','spend_percent','spend_max']},update:{roles:['admin'],columns:['name','percent','active','category_id','spend_percent','spend_max']},delete:{roles:[]}},
    filters:['id','active','category_id'], embed:{ patient_categories:{table:'patient_categories',fk:'category_id',columns:['id','name']} } },
  // REFERRAL_CATEGORY_RATES_V1 (mig 115) — the category carries the STANDARD
  // reward: a percent for everything, plus per-service-group rows in `rates`
  // (JSON) that override it. This is what `referral_rewards` used to do by
  // NAME MATCHING, which is why that table no longer has a registry entry: the
  // migration moved every active rule onto the category or the source it was
  // named after, and nothing reads it now.
  // `is_internal` marks the one category whose sources are the clinic's own
  // doctors. A flag, not a name — see mig 117.
  referral_source_categories: { read:{roles:ALL_STAFF,columns:['id','name','standard_percent','rates','is_internal','active','created_at']},
    write:{ grant:'settings.referral_source_categories',insert:{roles:['admin'],columns:['name','standard_percent','rates','active']},
      update:{roles:['admin'],columns:['name','standard_percent','rates','active']},delete:{roles:[]}},
    // REFERRAL_SOURCE_FORM_V2 — is_internal как фильтр: карточка внешнего
    // источника показывает только внешние категории (внутренних врачей заводит
    // триггер из списка сотрудников, мигр. 122).
    filters:['id','active','is_internal'], json:['rates'], embed:{} },
  // DISCOUNT_RULES_V1 (mig 129) — valid_from/valid_until, category_id (apply to a
  // patient group), service_ids (JSON list: apply to these services only), note.
  // CARD_BALANCE_V1 (mig 158) — remaining: остаток карты/сертификата. Только
  // чтение: пишет его сервер (domain/cards.js) и триггеры миграции 158.
  // CARD_SALE_V1 (mig 166) — sale_invoice_id / sale_number: счёт продажи карты
  // в кассе (NULL — выдана без оплаты). Только чтение: пишет rpc/card-sales.js.
  patient_discounts: { read:{roles:ALL_STAFF,columns:['id','name','kind','percent','amount','active','created_at','valid_from','valid_until','category_id','service_ids','note','remaining','sale_invoice_id','sale_number','reduces_doctor_share','discount_rates']},   // DISCOUNT_V2 (мигр. 273); DISCOUNT_RATES_V1 (мигр. 274)
    write:{ grant:'settings.patient_discounts',insert:{roles:['admin'],columns:['name','kind','percent','amount','active','valid_from','valid_until','category_id','service_ids','note','reduces_doctor_share','discount_rates']},
      update:{roles:['admin'],columns:['name','kind','percent','amount','active','valid_from','valid_until','category_id','service_ids','note','reduces_doctor_share','discount_rates']},delete:{roles:[]}},
    filters:['id','active','kind','category_id'], json:['service_ids','discount_rates'],
    embed:{ patient_categories:{table:'patient_categories',fk:'category_id',columns:['id','name']} } },
  // CHRONIC_REF_V1 (mig 129) — the clinic's list of chronic conditions the
  // patient form picks from.
  chronic_conditions_ref: { read:{roles:ALL_STAFF,columns:['id','name','code','active','created_at']},
    write:{ grant:'settings.chronic_conditions',insert:{roles:['admin'],columns:['name','code','active']},update:{roles:['admin'],columns:['name','code','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  // CLINIC_API_STEP7_V1 — api_tokens (мигр. 012, облачная заглушка: значение
  // вписывали руками, сервер его не проверял) из реестра убрана — /api/db её не
  // знает. Таблица в базе осталась (план шага 7, Р2). Ключи подключений — в
  // api_connections, тоже вне реестра: только RPC rpc/api-connections.js.
  // FINAL_ROLES_SYNC_FIX_V1 (M1) — СТАВКИ ВРАЧЕЙ ВИДЯТ НЕ ВСЕ. Раньше их
  // читал весь персонал; теперь все строки — администратор, держатели
  // «Оплаты врачей» (reports.doctor_pay) и плитки «Ставки врачей»
  // (db/pay-visibility.js), а врач — только свои (doctor_id = он сам).
  doctor_rates: { read:{roles:ALL_STAFF,columns:['id','doctor_id','service_id','percent','active','created_at']},
    scope: { column: 'doctor_id', allRoles: ['admin'], lift: 'doctor_pay' },
    write:{ grant:'settings.doctor_rates',insert:{roles:['admin'],columns:['doctor_id','service_id','percent','active']},update:{roles:['admin'],columns:['doctor_id','service_id','percent','active']},delete:{roles:[]}},
    filters:['id','active','doctor_id','service_id'],
    embed:{ users:{table:'users',fk:'doctor_id',columns:['id','full_name']}, services:{table:'services',fk:'service_id',columns:['id','name']} } },
  // STAFF_SYNC_V1 (migration 086) — GOVERNED BY THE MAIN CLINIC, and the role
  // list below is deliberately NOT where that is enforced. See
  // MAIN_CLINIC_TABLES at the bottom of this file for the whole argument.
  // CUSTOM_ROLES_V1 (миграция 133) — СВОИ РОЛИ КЛИНИКИ. Список видит весь
  // персонал (по нему подписывают роль сотрудника на экранах), заводит и правит
  // только администратор. Удаление есть: роль, которую ещё никому не выдали,
  // должно быть можно убрать — routes/users.js не даст удалить занятую.
  custom_roles: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','base_role','active','created_at','updated_at'] },
    // УДАЛЕНИЯ НЕТ НАРОЧНО: роль, которую кому-то уже выдали, удалить значит
    // оставить людей с кодом, которого нет, — и без прав. Ненужную роль
    // ОТКЛЮЧАЮТ (active = 0): её не предложат при найме, а те, кто на ней
    // сидит, продолжат работать по основе, пока их не переведут.
    // ADMIN_ROWS_GRANTABLE_V1 — «Роли: Изменение» заводит и правит свои роли;
    // от самоповышения эту запись бережёт services/role-guard.js (routes/db.js).
    write: { grant: 'settings.roles',
             insert: { roles: ['admin'], columns: ['code','name','base_role','active'] },
             update: { roles: ['admin'], columns: ['name','base_role','active'], bulkBy: ['code'] },   // V3120_FIX (M9) — code уникален
             delete: { roles: [] } },
    filters: ['id','code','active','base_role'], embed: {},
  },

  role_permissions: {
    read:  { roles: ALL_STAFF, columns: ['id','role','permissions','updated_at'] },
    // ADMIN_ROWS_GRANTABLE_V1 — см. custom_roles выше: ключ «Роли» и та же защита.
    write: { grant: 'settings.roles', insert: { roles: ['admin'], columns: ['role','permissions'] },
             update: { roles: ['admin'], columns: ['permissions'], bulkBy: ['role'] },   // V3120_FIX (M9) — role уникальна
             delete: { roles: [] } },
    filters: ['id','role'], embed: {},
  },
  // V3121_ROLES (мигр. 215) — роли, чей «Просмотр» на стационаре или складе
  // совпал с отпечатком старого экрана «Роли» (public/js/shared/old-screen-view.js).
  // Заводит только миграция; администратор в «Ролях» решает: вернуть права по
  // умолчанию или оставить как есть — отметка решения и есть единственная правка.
  role_permission_reviews: {
    read:  { roles: ['admin'], columns: ['id','role','area','found_at','resolution','resolved_at','resolved_by'] },
    write: { insert: { roles: [] },
             update: { roles: ['admin'], columns: ['resolution','resolved_at'] },
             delete: { roles: [] } },
    stamps: { resolved_by: { with: 'resolved_at' } },
    filters: ['id','role','area','resolution'], embed: {},
  },
  // ROLES_SAVE_TRUTH_V1 (мигр. 230) — ключи, у которых записанный уровень выше
  // стандарта основы роли: так их мог выдать сам экран «Роли» до этого
  // выпуска. Заводит только миграция; решает администратор — «Убрать эти
  // права» / «Оставить как есть» (views/roles-grant-review.js); отметка
  // решения — единственная правка. Живёт в главном здании, как и сами права
  // (MAIN_CLINIC_TABLES ниже).
  // ROLES_REVIEW_V1 (ревью m1) — без write.grant: читает и отмечает ТОЛЬКО администратор, как role_permission_reviews выше.
  role_grant_reviews: {
    read:  { roles: ['admin'], columns: ['id','role','key','level','standard','found_at','resolution','resolved_at','resolved_by'],
             // ROLES_REVIEW_V1 (ревью m2) — в филиале строк не видно: решает главная клиника (отметка здесь — 409), и плашка с неработающими кнопками висела бы вечно.
             where: `NOT EXISTS (SELECT 1 FROM "branch_identity" WHERE "branch_identity"."id" = 1 AND "branch_identity"."role" = 'secondary')` },   // ROLES_REVIEW_V1
    write: { insert: { roles: [] },   // ROLES_REVIEW_V1 — grant: 'settings.roles' снят (ревью m1)
             update: { roles: ['admin'], columns: ['resolution','resolved_at'] },
             delete: { roles: [] } },
    stamps: { resolved_by: { with: 'resolved_at' } },
    filters: ['id','role','key','resolution'], embed: {},
  },

  // ─── Clinical spine (migration 024) ──────────────────────────────────────
  // Doctor orders / referrals. consultation.js, service-workspace.js, visit-modal.js.
  recommended_services: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','service_id','service_name','recommended_by',
             'recommended_by_name','source_visit_id','notes','status','closed_at','created_at',
             'visit_service_id'] },   // DOCTOR_REFERRAL_DESK_V1 (мигр. 270) — строка, которой закрыта рекомендация; пишет только referral_recommendation_attach
    // REFERRAL_LINE_V1 · ревью U10 (HIGH-1) — КТО РЕКОМЕНДОВАЛ ставит СЕРВЕР (штамп ниже,
    // domain/line-referral.js recommendationAuthorStamp): врачу — он сам, остальным — никто.
    // Присланный браузером recommended_by не читается: по рекомендации ставят направившего строке
    // (referral_recommendation_attach; visit_set_doctor_referrer снят — ревью полировки N1), и медсестра или стойка
    // записывали её «от врача №12». В списках записи колонки нет — правкой её не меняет никто.
    stamps: { recommended_by: { on: 'insert', resolve: 'recommendation_author' } },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['patient_id','service_id','service_name',
               'recommended_by_name','source_visit_id','notes','status'] },
             update: { roles: ['admin','registrar','doctor','nurse'], columns: ['status','closed_at','notes'] },
             delete: { roles: ['admin'] } },
    filters: ['id','patient_id','service_id','recommended_by','status','created_at'],
    // tax_rate/type_id/category_id — назначение врача превращается в смету:
    // цену без НДС и раздел прайса берут отсюда же, одним запросом.
    embed:   { services: { table:'services', fk:'service_id', columns:['id','name','price','duration_minutes','tax_rate','type_id','category_id'] },
               patients: { table:'patients', fk:'patient_id', columns:['id','full_name','first_name','last_name','mrn'] },
               recommended_by: { table:'users', fk:'recommended_by', columns:['id','full_name','specialty'] } },
  },
  // Signed encounter snapshots + document archive. service-workspace.js, docs-archive.js.
  // V3120_FIX (F2) — ДОКУМЕНТ ВИЗИТА НЕ СТИРАЕТСЯ И НЕ ПЕРЕПИСЫВАЕТСЯ ЧУЖОЙ РУКОЙ.
  // Раньше любой врач через /api/db удалял и переписывал любой документ — в
  // том числе подписанный протокол коллеги. Теперь:
  //   • удаления через /api/db нет вовсе: документ ОТЗЫВАЮТ (patient_card_doc_void,
  //     миграция 105), а повторная подпись в кабинете идёт через RPC
  //     visit_document_archive, который отзывает прежний протокол;
  //   • правка — только своего черновика: автор = я, без файла, не отозван и
  //     не подписанный снимок (protocol / diag / case_file);
  //   • автор (created_by) ставится из сессии;
  //   • отозванные строки через /api/db не видны (read.where) — архив
  //     документов не двоится после повторной подписи; карта пациента видит их
  //     серыми через свой RPC.
  visit_documents: {
    read:  { roles: ALL_STAFF, columns: ['id','title','file_name','file_path','file_size','content_type','doc_type',
             'visit_id','visit_service_id','patient_id','body','created_by','created_at'],
             where: '"visit_documents"."voided_at" IS NULL' },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['title','file_name','file_path','file_size',
               'content_type','doc_type','visit_id','visit_service_id','patient_id','body'],
               // V3120_FINAL — пустой документ не сохраняется: хотя бы вид, название, текст или файл.
               requireAny: { columns: ['doc_type', 'title', 'body', 'file_path'],
                 message: 'Пустой документ не сохраняется: нужен вид документа, название, текст или файл.' } },
             update: { roles: ['admin','doctor'], columns: ['title','doc_type','body'],
                       own: { column: 'created_by', where: `"voided_at" IS NULL AND "file_path" IS NULL AND COALESCE("doc_type",'') NOT IN ('protocol','diag','case_file')` } },
             delete: { roles: [] } },
    stamps: { created_by: { on: 'insert' } },
    filters: ['id','patient_id','visit_id','visit_service_id','doc_type','created_at'],
    json:    ['body'],   // WS sign-archive stores the document snapshot as an object (AURORA_PATIENT_DOCS_V1)
    embed:   {},
  },
  // Vitals strip (latest reading per patient). service-workspace.js.
  patient_vitals: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','visit_id','bp_sys','bp_dia','pulse_bpm','temp_c',
             'spo2','resp_rate','height_cm','weight_kg','notes','recorded_by','recorded_at','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['patient_id','visit_id','bp_sys','bp_dia',
               'pulse_bpm','temp_c','spo2','resp_rate','height_cm','weight_kg','notes','recorded_by'] },
             update: { roles: ['admin','doctor','nurse'], columns: ['bp_sys','bp_dia','pulse_bpm','temp_c','spo2',
               'resp_rate','height_cm','weight_kg','notes'] },
             delete: { roles: ['admin'] } },
    filters: ['id','patient_id','visit_id','recorded_at'],
    embed:   {},
  },
  // Chronic conditions / structured medcard. data.js, service-workspace.js.
  patient_conditions: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','code','label','since_date','resolved_date','status',
             'severity','note','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['patient_id','code','label','since_date',
               'resolved_date','status','severity','note'] },
             update: { roles: ['admin','registrar','doctor','nurse'], columns: ['code','label','since_date','resolved_date',
               'status','severity','note'] },
             delete: { roles: ['admin','doctor'], bulkBy: ['patient_id'] } },   // workspace drops the matching active dx when removed (V3120_FIX M9: by patient_id+code)
    filters: ['id','patient_id','code','status','since_date','created_at'],
    embed:   {},
  },
  // Legal representative / guardian links written at registration. registration.js, data.js.
  patient_guardians: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','guardian_patient_id','name','relationship','phone','created_at'] },
    write: { insert: { roles: ['admin','registrar'], columns: ['patient_id','guardian_patient_id','name','relationship','phone'] },
             update: { roles: ['admin','registrar'], columns: ['patient_id','guardian_patient_id','name','relationship','phone'] },
             delete: { roles: ['admin'] } },
    filters: ['id','patient_id','guardian_patient_id'],
    embed:   {},
  },
  // Prepaid balance ledger. cashier.js, deposit-modal.js, cashback.js, invoice-actions.js, service-picker-modal.js.
  patient_deposits: {
    read:  { roles: ALL_STAFF, columns: ['id','deposit_number','patient_id','branch_id','amount','method','status',
             'notes','refund_amount','created_by','created_by_name','received_by','received_by_name','received_at',
             'closed_at','created_at',
             // DEPOSIT_WALLET_V1 (мигр. 157) — вид строки баланса и откуда она.
             // Пишет их только сервер (domain/wallet.js): в insert/update ниже их нет.
             'kind','invoice_id','payment_id','reason'] },
    // DEPOSIT_WALLET_V1, ревью I1 — КЛИЕНТ БАЛАНС НЕ ПИШЕТ. Строки создают и
    // меняют только серверные двери (rpc/deposits.js, domain/wallet.js,
    // rpc/cashback.js); вставка «received» из браузера была подделкой баланса.
    // Вторая стена — триггеры миграции 160.
    write: { insert: { roles: [], columns: [] }, update: { roles: [], columns: [] }, delete: { roles: [] } },
    filters: ['id','patient_id','status','notes','created_at','kind'],
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','full_name','first_name','last_name','mrn','phone'] } },
  },
  // Shared SOAP templates. documents.js, service-workspace.js. (doctor/admin own them)
  consultation_templates: {
    read:  { roles: ALL_STAFF, columns: ['id','name','doc_type','scope','body','author_id','author_name','created_at','updated_at'] },
    // CABINET_FIX_V1_TPL — author_id из списка вставки убран: его ставит сервер (stamps ниже).
    write: { insert: { roles: ['admin','doctor'], columns: ['name','doc_type','scope','body'] },   // CABINET_FIX_V1_R1 — и имя автора ставит сервер (stamps)
             update: { roles: ['admin','doctor'], columns: ['name','doc_type','scope','body'] },
             delete: { roles: ['admin','doctor'] } },
    filters: ['id','author_id','scope','updated_at'],
    // TPL_BODY_JSON_V1 (2026-09-05) — body это КАРТА РАЗДЕЛОВ документа
    // ({chief_complaint: '…', therapy_text: '…'}), а колонка — TEXT. Без этой
    // строки компилятор видел объект и отвечал 400 «unsupported value type»
    // на КАЖДОЕ сохранение: ни создать шаблон, ни изменить его было нельзя, и
    // окно говорило только «Не удалось сохранить». Механизм существовал и
    // работал у пяти других таблиц — здесь его просто забыли объявить.
    json:    ['body'],
    // CABINET_FIX_V1_TPL (2026-10-02) — «ЛИЧНЫЙ» ЛИЧНЫЙ НА СЕРВЕРЕ. Строки не
    // были ограничены ничем: «Все» в окне шаблонов показывали чужие личные
    // шаблоны, а любой врач через /api/db правил и удалял любой шаблон —
    // «Изменить» и «Удалить» прятал только экран. Теперь (query-compiler.js
    // scopeFor): читает автор, а общий (scope = 'shared') — все; правит и
    // удаляет только автор; администратор — всё. Автора ставит сервер из
    // сессии: подписать шаблон чужим именем — значит положить его в чужие «Мои».
    scope:   { column: 'author_id', allRoles: ['admin'], readAlso: { column: 'scope', value: 'shared' } },   // CABINET_FIX_V1_TPL
    // CABINET_FIX_V1_R1 (ревью п. 8) — и ИМЯ автора — из сессии: экран мог подписать шаблон чужим именем.
    stamps:  { author_id: { on: 'insert' }, author_name: { on: 'insert', from: 'full_name' } },   // CABINET_FIX_V1_TPL · CABINET_FIX_V1_R1
    // CABINET_FIX_V1_R1 (ревью п. 11) — правка или удаление, которые ограничение
    // по автору не пропустило, задевают 0 строк — и отвечали 200: окно говорило
    // «Шаблон обновлён». Для этой таблицы 0 строк — отказ с причиной (routes/db.js).
    zeroRowRefusal: 'Шаблон не изменён: менять и удалять его может только автор или администратор (или шаблон уже удалён).',   // CABINET_FIX_V1_R1
    // CABINET_FIX_V1_TPL — doc_type — код рода ('0' приём, '1' диагностика,
    // '2' история болезни, '3' рецепт) в TEXT-колонке. Окно слало число, и
    // better-sqlite3 связывал его как REAL: в базе dev шаблон лежит как '1.0'.
    // Число в такой колонке пишется строкой (query-compiler.js bindWrite).
    text:    ['doc_type'],   // CABINET_FIX_V1_TPL
    embed:   {},
  },
  // Per-doctor consultation prices (admin config). appointments.js, consultation-types.js, employee-editor.js.
  doctor_consultation_prices: {
    read:  { roles: ALL_STAFF, columns: ['id','doctor_id','consultation_type_id','price','available','is_free',
             'name_ru','name_uz','name_en','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['doctor_id','consultation_type_id','price','available','is_free',
               'name_ru','name_uz','name_en'] },
             update: { roles: ['admin'], columns: ['price','available','is_free','name_ru','name_uz','name_en'] },
             delete: { roles: ['admin'], bulkBy: ['doctor_id'] } },   // save = reconcile (delete this doctor's rows, re-insert)
    filters: ['id','doctor_id','consultation_type_id'],
    embed:   {},
  },
  // Append-only invoice action trail. invoice-actions.js, visit-modal.js, cashier.js.
  invoice_audit_log: {
    read:  { roles: ALL_STAFF, columns: ['id','invoice_id','invoice_number','visit_id','action','from_status','to_status',
             'amount','refund_amount','actor_user_id','actor_name','actor_role','reason','notes','created_at'] },
    write: { insert: { roles: ['admin','registrar','cashier','doctor'], columns: ['invoice_id','invoice_number','visit_id',
               'action','from_status','to_status','amount','refund_amount','actor_user_id','actor_name','actor_role','reason','notes'] },
             update: { roles: [] },     // audit trail is append-only
             delete: { roles: [] } },
    filters: ['id','invoice_id','visit_id','created_at'],
    // `role` — журнал правок счёта показывает, КЕМ был автор действия в момент
    // записи (кассир/администратор). Роль уже читается напрямую из users тем же
    // кругом ролей; здесь она лишь приезжает вместе со строкой журнала.
    embed:   { actor_user_id: { table:'users', fk:'actor_user_id', columns:['id','full_name','role'] } },
  },
  // Queue numbers issued per service. cashier.js, service-picker-modal.js.
  service_queue_tickets: {
    read:  { roles: ALL_STAFF, columns: ['id','visit_service_id','visit_id','service_id','room_id','number','label',
             'queue_key','status','issued_at','created_at'] },
    write: { insert: { roles: ['admin','registrar'], columns: ['visit_service_id','visit_id','service_id','room_id','number',
               'label','queue_key','status'] },
             update: { roles: ['admin','registrar'], columns: ['status','number','label','queue_key','room_id'] },
             delete: { roles: ['admin'] } },
    filters: ['id','visit_service_id','visit_id','number','queue_key','issued_at'],
    embed:   {},
  },

  // ─── Inpatient + lab panels (migration 025) ──────────────────────────────
  // Inpatient line items — services, dispensed products, and accommodation
  // charges. beds.js, admission-modal.js, cashier.js, reports-export.js.
  // Nurses run the bed board; cashier touches these when billing the stay.
  // PROC_PERFORMER_V1 — `performer_id` (миграция 102) это КТО ДЕЛАЕТ палатную
  // процедуру: врач или медсестра. Это НЕ `doctor_id`, и путать их нельзя —
  // doctor_id здесь лечащий врач, по нему billing.js берёт личную цену в счёт
  // пациента (шапка 102). Колонка ЧИТАЕТСЯ экраном и НЕ ПИШЕТСЯ табличным
  // путём: исполнителя назначает один RPC (procedure_assign), который
  // проверяет, вправе ли этот человек вообще выполнять процедуры.
  admission_services: {
    read:  { roles: ALL_STAFF, columns: ['id','admission_id','service_id','clinic_item_id','doctor_id','performer_id','bed_id',
             'ward_id','quantity','unit_price','total','status','notes','billable','performed_at','invoice_item_id','created_at'] },
    // INPATIENT_MONEY_FIX_V1 (D7) — деньги и склад строки табличным путём не
    // пишутся. Заводят строку только RPC: услугу — admission_service_add (цена
    // сервера: личная цена врача, иначе каталог), товар — выдача со склада или
    // из подотчёта (движение склада), проживание — bill_accommodation. Поэтому
    // insert закрыт всем. invoice_item_id и status ставят и снимают только
    // счёт и касса (billing.js, cashier.js): медсестра, стёршая ссылку на счёт
    // у оплаченной строки, выставляла её второй раз. Правка «в счёт / в учёт»
    // и удаление дополнительно проверяются по строке в routes/db.js
    // (refuseAdmissionLineWrite): только невыставленная строка, удаление —
    // только не-товарной строки незакрытой госпитализации.
    write: { insert: { roles: [], columns: [] },
             update: { roles: ['admin','registrar','doctor','nurse','cashier'], columns: ['billable','notes'] },
             delete: { roles: ['admin','registrar','doctor','nurse'] } },   // unbilled lines are removed from the bed detail list
    // clinic_item_id: отчёт «расход препаратов по стационару» отбирает строки
    // С ТОВАРОМ (`.not('clinic_item_id','is',null)`).
    filters: ['id','admission_id','service_id','invoice_item_id','performed_at','performer_id','clinic_item_id'],
    embed:   { services: { table:'services', fk:'service_id',     columns:['id','name','price'] },
               products: { table:'products', fk:'clinic_item_id', columns:['id','name','unit'] },
               users:    { table:'users',    fk:'doctor_id',      columns:['id','full_name'] },
               performer_id: { table:'users', fk:'performer_id',  columns:['id','full_name','role','is_doctor'] },   // PROC_PERFORMER_V1
               beds:     { table:'beds',     fk:'bed_id',         columns:['id','code'] },
               wards:    { table:'wards',    fk:'ward_id',        columns:['id','name'] } },
  },
  // Bed movement log + accommodation billing-segment boundaries. beds.js,
  // admission-modal.js. Append-only (never updated/deleted in the UI).
  // The frontend selects aliased dual embeds (from/to beds, from/to wards, and
  // the acting user) via Supabase `alias:fk(cols)` syntax. The embed map is
  // keyed by the FK COLUMN (from_bed_id/to_bed_id/…), so the compiler resolves
  // `from:from_bed_id(code)` → an ALIASED `LEFT JOIN "beds" AS "from"` and can
  // emit two joins on the same table without colliding (Phase 2 compiler).
  admission_transfers: {
    read:  { roles: ALL_STAFF, columns: ['id','admission_id','from_bed_id','to_bed_id','from_ward_id','to_ward_id',
             'kind','reason','transferred_at','transferred_by','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['admission_id','from_bed_id','to_bed_id',
               'from_ward_id','to_ward_id','kind','reason','transferred_at','transferred_by'] },
             update: { roles: [] },       // movement log is append-only
             delete: { roles: ['admin'] } },
    filters: ['id','admission_id','kind','transferred_at'],
    embed:   { from_bed_id:  { table:'beds',  fk:'from_bed_id',  columns:['id','code'] },
               to_bed_id:    { table:'beds',  fk:'to_bed_id',    columns:['id','code'] },
               from_ward_id: { table:'wards', fk:'from_ward_id', columns:['id','name'] },
               to_ward_id:   { table:'wards', fk:'to_ward_id',   columns:['id','name'] } },
  },
  // Doctor's inpatient orders on a stay. beds.js, admission-modal.js.
  // Cancelled via active=0 (not deleted).
  admission_prescriptions: {
    read:  { roles: ALL_STAFF, columns: ['id','admission_id','patient_id','name','dose','freq','dur','nurse_notes',
             'prescribed_by','prescribed_by_name','active','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['admission_id','patient_id','name','dose',
               'freq','dur','nurse_notes','prescribed_by','prescribed_by_name','active'] },
             update: { roles: ['admin','registrar','doctor','nurse'], columns: ['active','nurse_notes','dose','freq','dur'] },
             delete: { roles: ['admin'] } },
    filters: ['id','admission_id','active','created_at'],
    embed:   {},
  },
  // Nurse execution journal. beds.js, admission-modal.js, pharmacy.js. Append-only.
  med_administrations: {
    read:  { roles: ALL_STAFF, columns: ['id','admission_id','patient_id','med_name','dose','instructions',
             'administered_by','administered_by_name','administered_at','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['admission_id','patient_id','med_name',
               'dose','instructions','administered_by','administered_by_name','administered_at'] },
             update: { roles: [] },       // execution journal is append-only
             delete: { roles: ['admin'] } },
    filters: ['id','admission_id','administered_at','created_at'],
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','full_name','first_name','last_name'] } },
  },
  // TREATMENT_ORDERS_V1 (миграция 093) — лист назначений: назначения врача и
  // отметки медсестры. ТОЛЬКО ЧТЕНИЕ: write.roles пусты во всех трёх
  // операциях, как у admissions выше и по той же причине — каждая запись сюда
  // это проверка маршрута («пациент дошёл до лечения») и проверка роли, и
  // делают её RPC (rpc/treatment-orders.js). Открой здесь insert — и отметку
  // о введённой дозе можно будет поставить одним PATCH'ем мимо расписания,
  // мимо ключа (назначение, дата, слот) и мимо требования причины у отказа.
  //
  // Круг читателей уже, чем ALL_STAFF: лист назначений — история болезни, а не
  // счёт, и кассе со складом в нём делать нечего (тот же список, что
  // READ_ROLES в rpc/treatment-orders.js).
  treatment_orders: {
    read:  { roles: INPATIENT_CARE_ROLES, columns: ['id','admission_id','kind','name','service_id','stock_item_id',
             // MED_ADMIN_CHARGE_V1 (096) — сколько единиц склада на одну дозу.
             'stock_qty',
             'dose','route','freq_code','slots','prn','starts_on','days','ends_on','prescribed_by','prescribed_at',
             'source','status','cancel_reason','cancel_note','cancel_by','cancel_at',
             'volume','rate_ml_h','duration_min','continuous','note','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','admission_id','status','kind','prn','starts_on','ends_on','source'],
    embed:   { services: { table:'services', fk:'service_id',     columns:['id','name','price'] },
               products: { table:'products', fk:'stock_item_id',  columns:['id','name','unit'] },
               users:    { table:'users',    fk:'prescribed_by',  columns:['id','full_name'] } },
  },
  treatment_administrations: {
    read:  { roles: INPATIENT_CARE_ROLES, columns: ['id','order_id','due_date','due_slot','status','given_at',
             'given_by','reason','note','extra_consumption','voided_at','voided_by','void_reason','created_at',
             // MED_ADMIN_CHARGE_V1 (096) — вторая, СКЛАДСКАЯ судьба отметки:
             // списалось ли, и если нет — почему. Экран показывает это рядом с
             // дозой, иначе несписанное видно только при инвентаризации.
             'stock_status','stock_note'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','order_id','due_date','due_slot','status','voided_at','stock_status'],
    embed:   { users: { table:'users', fk:'given_by', columns:['id','full_name'] } },
  },
  // DIET_TABLES_V1 (миграция 094) — лечебные столы.
  //
  // Здесь ДВА разных режима записи, и разница между ними — суть задачи.
  //
  // `diet_tables` — ОБЫЧНЫЙ СПРАВОЧНИК с записью администратора: клиника
  // вправе завести свой стол («1а» после операции на желудке, диету для
  // гемодиализа) и погасить ненужный. Удаление не открыто НИКОМУ, включая
  // администратора: погашенный стол остаётся в истории уже пролеченных
  // пациентов, и DELETE порвал бы её строкой «стол №5» без стола №5.
  //
  // `admission_diets` и `admission_meals` — ТОЛЬКО ЧТЕНИЕ, как у admissions и
  // treatment_orders выше и по той же причине: каждая запись сюда это проверка
  // маршрута («пациент дошёл до лечения», «пациент лежит в койке») и проверка
  // роли, и делают её RPC (rpc/diet.js). Открой здесь update — и стол можно
  // было бы сменить одним PATCH'ем НА МЕСТЕ, стерев предыдущий период, то есть
  // ровно тем способом, от которого эта таблица и заведена.
  diet_tables: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','indication','active','sort_order','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name','indication','active','sort_order'] },
             update: { roles: ['admin'], columns: ['name','indication','active','sort_order'] },
             delete: { roles: [] } },
    filters: ['id','code','active','sort_order'],
    embed:   {},
  },
  admission_diets: {
    read:  { roles: INPATIENT_CARE_ROLES, columns: ['id','admission_id','diet_code','since','ended_at',
             'assigned_by','note','meals_per_day','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','admission_id','diet_code','since','ended_at'],
    embed:   { users: { table:'users', fk:'assigned_by', columns:['id','full_name'] } },
  },
  admission_meals: {
    read:  { roles: INPATIENT_CARE_ROLES, columns: ['id','admission_id','meal_date','meal_key','status',
             'marked_by','marked_at','note','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','admission_id','meal_date','meal_key','status'],
    embed:   { users: { table:'users', fk:'marked_by', columns:['id','full_name'] } },
  },
  // INPATIENT_REVIEW_V1 (миграция 095) — врачебные записи госпитализации:
  // первичный осмотр, обходы, эпикриз.
  //
  // ТОЛЬКО ЧТЕНИЕ, как admissions и treatment_orders выше, и по той же причине:
  // каждая запись сюда — это проверка маршрута («пациент на койке», «пациент
  // дошёл до лечения») и проверка роли (первичный осмотр публикует главный
  // врач), и делает её RPC (rpc/inpatient-reviews.js). Открой здесь insert — и
  // первичный осмотр можно было бы «провести» одним PATCH'ем, не будучи
  // главным врачом; открой update — и опубликованный осмотр переписывался бы
  // на месте, то есть ровно тем способом, от которого эта таблица и построена
  // (superseded_by вместо перезаписи).
  //
  // Круг читателей тот же, что у листа назначений: осмотр — история болезни, а
  // не счёт, и кассе со складом в нём делать нечего.
  //
  // INPATIENT_REVIEW_DRAFT_V1 — НО ТЕКСТ ЗАПИСИ ЧЕРЕЗ /api/db НЕ ОТДАЁТСЯ.
  //
  // Реестр умеет одно: «эта роль читает эти колонки». Строку он не фильтрует, и
  // отдать здесь `body`/`diagnosis` значило отдать ЧЕРНОВИК: `published_at`
  // стоит в filters, поэтому `.is('published_at', null)` одним запросом выдавал
  // любой сестре ненапечатанный диагноз, который RPC (admission_reviews_list)
  // прячет до публикации — и который врач ещё правит. Записать «читать только
  // опубликованные» реестру нечем, поэтому убран сам текст: остаются метаданные
  // (что за запись, чья, когда, опубликована ли, чем заменена) — по ним экраны
  // считают «эпикриз есть / осмотр проведён», а ТЕКСТ приходит одной дорогой,
  // через RPC, где проверка публикации и роли уже написана. Ни один экран этой
  // таблицей через /api/db не пользуется (единственный читатель —
  // views/admission-modal.js, и он зовёт RPC).
  admission_reviews: {
    read:  { roles: INPATIENT_CARE_ROLES, columns: ['id','admission_id','kind',
             'author_id','author_role','created_at','updated_at',
             'published_at','superseded_by'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','admission_id','kind','published_at','superseded_by','author_id'],
    embed:   { users: { table:'users', fk:'author_id', columns:['id','full_name'] } },
  },
  // LIS_INGEST_V1 — анализаторы клиники. views/lab-devices.js, вкладка
  // Лаборатория → «Анализаторы». Принадлежность ЗДАНИЮ: в справочник филиалов
  // не едут, потому что прибор соседнего здания в нашей базе бессмыслен.
  lab_devices: {
    read:  { roles: ALL_STAFF, columns: ['id','name','profile','transport','host','port','folder_path','serial_port','serial_baud','enabled','last_seen_at','created_at','discovered','added','model_confirmed','sending_app','dial','sending_facility','code_epoch','via','proxy_name','proxy_label','proxy_ip','orders_out','last_query_at','last_query_note'] },   // LIS_TWO_WAY_V1 (мигр. 305) — orders_out: «Отдавать заказы прибору»; last_query_*: пишет только сервер   // LIS_PROXY_V1 (мигр. 239) — via, proxy_*: прибор за LIS Proxy; пишет только сервер, в insert/update их нет   // discovered: LIS_AUTODISCOVER_V1 (mig 124) — ставит только сервер; added, model_confirmed: LIS_ANALYZER_LIST_V1 (мигр. 228); sending_app: LIS_DISCOVERY_FIX_V1 (сервер) (мигр. 229) — как прибор назвал себя сам (MSH-3), пишет только сервер, в insert/update её нет; dial, sending_facility: LIS_REAL_ANALYZERS_V1 (мигр. 233) — dial: Easy-Med подключается к прибору сам (пишет человек: «Добавить по адресу», «Изменить»); sending_facility: MSH-4, пишет только сервер, в insert/update её нет; code_epoch (ревью R6): эпоха кодов прибора — пишет только триггер адреса мигр. 233, в insert/update её нет
    // LIS_VENDOR_EXACT_V1 — D2: вставка — это «Добавить по адресу». model_confirmed —
    // выбор «Другой анализатор (общий HL7)» той же записью (раньше — второй).
    // Новый прибор — только с моделью или с этим выбором (requireAny; onlyValues:
    // model_confirmed = 0 выбором не считается). added во вставке нет: строка,
    // заведённая человеком, добавлена сразу (умолчание мигр. 228).
    write: { insert: { roles: LAB_SECTION_ROLES, columns: ['name','profile','transport','host','port','folder_path','serial_port','serial_baud','enabled','dial','model_confirmed','orders_out'],   // dial: LIS_REAL_ANALYZERS_V1; model_confirmed: LIS_VENDOR_EXACT_V1 — D2; orders_out: LIS_TWO_WAY_V1
               requireAny: { columns: ['profile','model_confirmed'],   // LIS_VENDOR_EXACT_V1 — D2: тот же текст, что у экрана и lis_device_add
                 message: 'Выберите модель анализатора: без неё Easy-Med прочитает не те поля. Нет в списке — выберите «Другой анализатор (общий HL7)».' },
               onlyValues: { model_confirmed: [1] } },   // LIS_VENDOR_EXACT_V1 — D2
             // LIS_ANALYZER_LIST_V1 (ревью C1) — discovered в update НЕТ: это
             // правило приёма, а не пометка. discover.js не сверяет модель у
             // строки с discovered = 0 («заведён человеком на этот адрес»);
             // «Добавить» писал 0, и всё с того же адреса ложилось в одну строку.
             // LIS_VENDOR_EXACT_V1 — D2: и added в update НЕТ. «Добавить» находку —
             // только RPC lis_device_add (rpc/lis.js), которая без модели отказывает.
             // Через /api/db вкладка, открытая до обновления ({name, added: 1}), или
             // прямой вызов добавляли прибор без модели: BS-240 и CL-900i читались бы
             // общим правилом, и номер прогона из OBR-3 ложился в чужой заказ.
             update: { roles: LAB_SECTION_ROLES, columns: ['name','profile','transport','host','port','folder_path','serial_port','serial_baud','enabled','model_confirmed','dial','orders_out'] },   // orders_out: LIS_TWO_WAY_V1; model_confirmed — модель проверил человек (пометка, не правило приёма); dial: LIS_REAL_ANALYZERS_V1 — «Изменить»
             delete: { roles: LAB_SECTION_ROLES } },
    filters: ['id','enabled','transport','profile','via'],   // via: LIS_PROXY_V1
    embed:   {},
  },

  // LIS_INGEST_V1 — лоток входящих сообщений. Пишет ТОЛЬКО сервер: строки
  // здесь — свидетельство о том, что пришло по проводу, и правка их из
  // браузера превратила бы журнал в пересказ. Разрешение строки идёт через
  // RPC lis_message_attach / lis_message_dismiss, а не записью в таблицу.
  lab_device_messages: {
    read:  { roles: ALL_STAFF, columns: ['id','device_id','peer','raw','sample_id','visit_service_id','status','detail','received_at','resolved_at','kind'] },   // kind: LIS_REAL_ANALYZERS_V1 (мигр. 233) — проба, контроль, калибровка или запрос
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','status','visit_service_id','device_id','resolved_at','kind'],   // kind: LIS_REAL_ANALYZERS_V1 — лоток и лента берут только пробы
    embed:   {},
  },

  // Lab/diagnostic panel definitions (config). views/lab-panels.js, mounted as
  // the «Панели» mode of Лаборатория. Owned by every labs-section role.
  // LIS_INGEST_V1 — device_id: каким анализатором кормится панель. NULL законно
  // (панель заполняется руками). В справочник филиалов НЕ едет: перечни колонок
  // в branch-sync/catalogue.js явные, а прибор соседнего здания в нашей базе не
  // означает ничего (пин: миграция 123.test.js).
  lab_panels: {
    // LAB_PANEL_DEDUP_V1 (мигр. 272, ревью M1) — retired_at: панель СПИСАНА «Удалить» главного
    // здания с филиалами (rpc/lab-panels.js); экран её не показывает. Пишет только сервер.
    read:  { roles: ALL_STAFF, columns: ['id','name','code','modality','has_narrative','service_id','core_panel_id','active','created_at','device_id','retired_at','kind','matrix_json'] },   // kind, matrix_json: LAB_MATRIX_PANEL_V1 (мигр. 280) — пишет только lab_panel_save
    write: { insert: { roles: LAB_SECTION_ROLES, columns: ['name','code','modality','has_narrative','service_id','core_panel_id','active','device_id'] },
             update: { roles: LAB_SECTION_ROLES, columns: ['name','code','modality','has_narrative','service_id','active','device_id'] },
             delete: { roles: LAB_SECTION_ROLES } },
    filters: ['id','modality','name','active','device_id'],
    embed:   {},
  },
  // Analytes within a panel (config). views/lab-panels.js. Saved by
  // delete-then-insert reconcile, so the labs roles need insert + delete.
  lab_panel_analytes: {
    // LIS_INGEST_V1 — device_code: поле анализатора, кормящее ЭТОТ показатель;
    // device_code_confirmed: человек это сопоставление подтвердил. Приём
    // применяет только подтверждённые (решение владельца D4), поэтому обе
    // колонки обязаны быть и читаемыми, и записываемыми из редактора панелей.
    // LIS_REAL_ANALYZERS_V1 (ревью R4, мигр. 233) — device_code_confirmed_device_id:
    // для какого прибора подтверждено. Редактор читает её и при вставке
    // называет прибор, для которого человек подтвердил; последнее слово — у
    // триггера мигр. 233. Правкой строки её не задать (в update её нет).
    read:  { roles: ALL_STAFF, columns: ['id','panel_id','code','name','unit','value_type','value_options','decimals',
             'ref_low','ref_high','ref_text','ref_low_m','ref_high_m','ref_low_f','ref_high_f','group_label','sort_order','ref_ranges','active','created_at',
             'device_code','device_code_confirmed','device_code_confirmed_device_id','device_code_confirmed_epoch'] },   // LIS_REAL_ANALYZERS_V1 (ревью R4; эпоха — R6)
    write: { insert: { roles: LAB_SECTION_ROLES, columns: ['panel_id','code','name','unit','value_type','value_options','decimals',
               'ref_low','ref_high','ref_text','ref_low_m','ref_high_m','ref_low_f','ref_high_f','group_label','sort_order','ref_ranges','active',
               'device_code','device_code_confirmed','device_code_confirmed_device_id','device_code_confirmed_epoch'] },   // LIS_REAL_ANALYZERS_V1 (ревью R4; эпоха — R6)
             update: { roles: LAB_SECTION_ROLES, columns: ['code','name','unit','value_type','value_options','decimals',
               'ref_low','ref_high','ref_text','ref_low_m','ref_high_m','ref_low_f','ref_high_f','group_label','sort_order','ref_ranges','active',
               'device_code','device_code_confirmed'] },
             delete: { roles: LAB_SECTION_ROLES } },
    // LAB_SVC_ANALYTE_FALLBACK_V1 — поиск по ИМЕНИ показателя: услуга без
    // панели («Д-димер» отдельной строкой в прайсе) берёт единицы и норму у
    // одноимённого показателя из справочника. Только чтение справочной
    // таблицы, доступной всему персоналу и без того.
    filters: ['id','panel_id','sort_order','name','code'],
    // LAB_MULTI_REF_V1 — ref_ranges holds the named age/sex/phase ranges as a JSON
    // array. Without this declaration bindWrite() never serialises it, bindable()
    // rejects the array with a 400, and saving ANY panel that has a named range
    // fails outright. Declaring it here also parses the value back on read, so
    // lab-settings.js and laboratory.js receive the array they expect.
    json:    ['ref_ranges'],
    embed:   {},
  },

  // LAB_TEMPLATES_V1 — the seeded laboratory catalogue (migrations 050/051) that
  // «Из каталога» browses. READ-ONLY through the API: it is reference content, not
  // clinic data, and it changes only by migration. Importing a template COPIES it
  // into lab_panels / lab_panel_analytes, which the clinic then owns and edits.
  lab_panel_templates: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','category','specimen','modality','description','preparation','sort_order','active','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','code','category','specimen','modality','active','name'],
    embed:   {},
  },
  lab_panel_template_analytes: {
    read:  { roles: ALL_STAFF, columns: ['id','template_id','code','name','unit','value_type','value_options','decimals','group_label','sort_order'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','template_id'],
    embed:   {},
  },

  // LAB_ANALYTE_LIBRARY_V1 — the parameter dictionary (migration 052) behind
  // «Из справочника» in the panel editor. Read-only for the same reason as the
  // panel catalogue above: reference content, changed only by migration. Picking a
  // parameter COPIES its name/unit/type into the panel's own analyte row, which the
  // clinic then owns — including the reference ranges, which this table has no
  // columns for and never supplies.
  lab_analyte_templates: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','category','unit','value_type','value_options','decimals','group_label','sort_order','active'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','code','category','value_type','active','name'],
    embed:   {},
  },

  // ─── Staff / RBAC / branch config (migration 026) ─────────────────────────
  // Dynamic RBAC roles (easymed's editable roles; separate from role_permissions).
  // admin.js, sections.js "Roles", section-crud.js, permissions.js. `permissions`
  // is the section_picker JSON blob. Config table → admin owns writes.
  roles: {
    read:  { roles: ALL_STAFF, columns: ['id','name','description','permissions','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['name','description','permissions','active'] },
             update: { roles: ['admin'], columns: ['name','description','permissions','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name'],
    embed:   {},
  },
  // User ↔ branch assignment junction. branch-context.js (selects `branches` embed),
  // employee-editor.js/cashier-shifts.js/consultation-types.js. Staff management → admin.
  user_branches: {
    read:  { roles: ALL_STAFF, columns: ['id','user_id','branch_id','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['user_id','branch_id'] },
             update: { roles: ['admin'], columns: ['user_id','branch_id'] },
             delete: { roles: ['admin'], bulkBy: ['user_id'] } },   // save = delete this user's rows, re-insert the ticked set
    filters: ['id','user_id','branch_id'],
    embed:   { branches: { table:'branches', fk:'branch_id', columns:['id','name','active'] } },
  },
  // Doctor specialties junction. employee-editor.js, doctor-profile.js. Admin-managed.
  user_specialties: {
    read:  { roles: ALL_STAFF, columns: ['id','user_id','specialty_slug','name_ru','name_uz','is_primary','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['user_id','specialty_slug','name_ru','name_uz','is_primary'] },
             update: { roles: ['admin'], columns: ['specialty_slug','name_ru','name_uz','is_primary'] },
             delete: { roles: ['admin'], bulkBy: ['user_id'] } },   // save = delete-then-insert reconcile
    filters: ['id','user_id','is_primary'],
    embed:   {},
  },
  // Job positions (config). sections.js "Positions", employee-editor.js. Admin config.
  positions: {
    read:  { roles: ALL_STAFF, columns: ['id','name','department_id','is_doctor','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['name','department_id','is_doctor','active'] },
             update: { roles: ['admin'], columns: ['name','department_id','is_doctor','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','department_id','is_doctor'],
    embed:   {},
  },
  // Tele-medicine doctor profiles (parked catalog). sections.js "Virtual doctors". Admin config.
  virtual_doctors: {
    read:  { roles: ALL_STAFF, columns: ['id','user_id','specialty','consultation_fee','platforms','availability_note','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['user_id','specialty','consultation_fee','platforms','availability_note','active'] },
             update: { roles: ['admin'], columns: ['user_id','specialty','consultation_fee','platforms','availability_note','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','user_id','created_at'],
    embed:   {},
  },
  // Doctor's saved conditions / quick-picks. doctor-profile.js (doctor self-edit).
  // Doctor owns their own set (delete-then-insert); admin can also manage.
  doctor_conditions: {
    read:  { roles: ALL_STAFF, columns: ['id','doctor_id','kind','slug','name_ru','name_uz','created_at'] },
    // DOCTOR_PROFILE_V1 (ревью шага 5, №3) — через /api/db не пишет никто.
    // «Болезни и симптомы» врача пишет только update_my_doctor_profile
    // (rpc/doctor-profile.js): только свою строку и с 409 врачу главного
    // здания в филиале (решение владельца 10). Здесь стояли роли admin и
    // doctor без правила «своя строка» — любой врач правил, удалял и
    // подсаживал их чужому врачу. Экран «Мой профиль» сам больше не пишет
    // (doctor-profile-save.test.mjs); партнёры получат их в шаге 8.
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','doctor_id','kind'],
    embed:   {},
  },
  // Clinic company / legal entity. sections.js "Companies", cash-shifts-store.js. Admin config.
  companies: {
    read:  { roles: ALL_STAFF, columns: ['id','name','legal_name','tax_id','license_number','director','phone',
             'email','website','logo_url','address','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['name','legal_name','tax_id','license_number','director','phone',
               'email','website','logo_url','address','active'] },
             update: { roles: ['admin'], columns: ['name','legal_name','tax_id','license_number','director','phone',
               'email','website','logo_url','address','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name'],
    embed:   {},
  },

  // ─── Reference / catalog tables (migration 027) ───────────────────────────
  // Mostly read-only dropdown sources. Writes are catalog config → admin only.
  // These ship empty; seeding reference rows is a separate follow-up.

  // Geography — patient-registration country→region→district cascade.
  // registration.js selects id/name filtered by active (+ parent FK for the
  // cascade); sections.js "Geography" maintains the catalog. No frontend embeds.
  countries: {
    read:  { roles: ALL_STAFF, columns: ['id','name','code','active','created_at','name_uz','name_en'] },   // GEO_HARDCODE_V1 (mig 132)
    write: { insert: { roles: ['admin'], columns: ['name','code','active','name_uz','name_en'] },
             update: { roles: ['admin'], columns: ['name','code','active','name_uz','name_en'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','code'],
    embed:   {},
  },
  regions: {
    read:  { roles: ALL_STAFF, columns: ['id','country_id','name','active','created_at','code','name_uz','name_en'] },   // GEO_HARDCODE_V1
    write: { insert: { roles: ['admin'], columns: ['country_id','name','active','code','name_uz','name_en'] },
             update: { roles: ['admin'], columns: ['country_id','name','active','code','name_uz','name_en'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','country_id'],   // registration.js filters by country_id (cascade)
    embed:   {},
  },
  districts: {
    read:  { roles: ALL_STAFF, columns: ['id','region_id','name','active','created_at','code','name_uz','name_en','kind'] },   // GEO_HARDCODE_V1
    write: { insert: { roles: ['admin'], columns: ['region_id','name','active','code','name_uz','name_en','kind'] },
             update: { roles: ['admin'], columns: ['region_id','name','active','code','name_uz','name_en','kind'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','region_id'],     // registration.js filters by region_id (cascade)
    embed:   {},
  },
  // Fiscal IKPU codes. sections.js "IKPU codes", section-import-export.js.
  ikpu_codes: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','group_code','unit','default_tax_rate','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name','group_code','unit','default_tax_rate','active'] },
             update: { roles: ['admin'], columns: ['code','name','group_code','unit','default_tax_rate','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','code','name','group_code'],
    embed:   {},
  },
  // Marked-goods (NNM) catalogue, linked to an IKPU code. sections.js "Product NNM".
  product_nnm: {
    read:  { roles: ALL_STAFF, columns: ['id','nnm_code','name','ikpu_code_id','manufacturer','packaging','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['nnm_code','name','ikpu_code_id','manufacturer','packaging','active'] },
             update: { roles: ['admin'], columns: ['nnm_code','name','ikpu_code_id','manufacturer','packaging','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','nnm_code','name','manufacturer','ikpu_code_id'],
    embed:   {},
  },
  // Service category / direction tree (self-nesting). sections.js "Product categories".
  service_categories: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','parent_id','description','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name','parent_id','description','active'] },
             update: { roles: ['admin'], columns: ['code','name','parent_id','description','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','code','parent_id'],   // tree filters by parent_id
    embed:   {},
  },
  // ICD-10 diagnosis catalogue. service-workspace.js diagnosis picker (read-only in UI).
  icd10: {
    // ICD10_CATALOGUE_V1 (миграция 106) — справочник МКБ-10 в комплекте.
    // parent_code/kind несут ИЕРАРХИЮ: класс → блок → рубрика → подрубрика.
    // Оба в фильтрах, потому что окно диагноза обязано спрашивать «только
    // рубрики и подрубрики»: поставить пациенту блок «A00-A09» нельзя, такого
    // диагноза не существует, а без фильтра он стоял бы в выдаче наравне.
    read:  { roles: ALL_STAFF, columns: ['id','code','name','parent_code','kind','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name','parent_code','kind','active'] },
             update: { roles: ['admin'], columns: ['code','name','parent_code','kind','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','code','name','parent_code','kind'],
    embed:   {},
  },
  // Units of measure (unit-engine catalogue). procurement.js.
  units: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name_ru','name_en','name_uz','kind','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name_ru','name_en','name_uz','kind','active'] },
             update: { roles: ['admin'], columns: ['code','name_ru','name_en','name_uz','kind','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','code','kind'],
    embed:   {},
  },
  // Subscription/price tariffs (read-only plan catalogue). upgrade-modal.js.
  // Uses is_active/visible_in_modal booleans (no `active` column).
  tariffs: {
    read:  { roles: ALL_STAFF, columns: ['id','key','display_name','tagline','price_monthly','currency','sort_order','visible_in_modal','is_active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['key','display_name','tagline','price_monthly','currency','sort_order','visible_in_modal','is_active'] },
             update: { roles: ['admin'], columns: ['key','display_name','tagline','price_monthly','currency','sort_order','visible_in_modal','is_active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','key','is_active','visible_in_modal','sort_order'],
    embed:   {},
  },
  // Reusable service-order templates (bundle of service ids). service-picker-modal.js.
  service_templates: {
    // PACKAGES_V1 (mig 154) — a template is now a PACKAGE: discount_percent and
    // the offer window valid_from/valid_until (local dates, both optional).
    read:  { roles: ALL_STAFF, columns: ['id','name','service_ids','active','created_at','discount_percent','valid_from','valid_until',
             // SERVICES_PACKAGES_V1 (мигр. 244) — отметка пакета, названия UZ/EN, способ и величина скидки, показ на сайте.
             'is_package','name_uz','name_en','discount_mode','discount_value','show_public'] },
    // WIZ_TEMPLATES_REGISTRAR_V1 — saving a смета as a template is done by the
    // role that builds the смета. Retiring one is an UPDATE (active = 0), which
    // is what the template list's «×» sends, so the registrar gets that too;
    // hard DELETE stays admin-only.
    // PACKAGES_V1 — the registrar keeps exactly that and no more
    // (`nonAdminColumns`): a new package from the смета is 0 % and undated, and
    // a retire is `active`. The discount, the dates and a package's service list
    // after creation are the tile «Пакеты услуг» in «Роли» (`grant`): «Изменение»
    // writes name/services/dates, «Цены и проценты» the discount.
    write: { grant: 'settings.service_packages',
             insert: { roles: ['admin','registrar'], columns: ['name','service_ids','active','discount_percent','valid_from','valid_until',
                       'is_package','name_uz','name_en','discount_mode','discount_value','show_public'],   // SERVICES_PACKAGES_V1
                       nonAdminColumns: ['name','service_ids','active'] },
             update: { roles: ['admin','registrar'], columns: ['name','service_ids','active','discount_percent','valid_from','valid_until',
                       'is_package','name_uz','name_en','discount_mode','discount_value','show_public'],   // SERVICES_PACKAGES_V1
                       nonAdminColumns: ['active'],
                       // Ревью M-1: «×» в списке — это active = 0. Вернуть снятый
                       // пакет (active = 1) — решение плитки, а не стойки: иначе
                       // регистратура оживляла бы акцию, которую администратор
                       // закрыл. Право плитки «Изменение» снимает сужение.
                       nonAdminValues: { active: [0] } },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','is_package'],   // SERVICES_PACKAGES_V1 — «Пакеты услуг» спрашивают только пакеты
    // service_ids is a JSON array of service ids in a TEXT column (mig 027).
    // Without this declaration bindWrite() never serialises it, bindable()
    // rejects the array with a 400, and «Сохранить как шаблон» fails for EVERY
    // role — admin included. On read it also parses the value back, so the
    // pickers receive the array they map over instead of the string "[1,2]"
    // (which Array.isArray() rejects, showing every template as «услуг: 0»).
    json:    ['service_ids'],
    embed:   {},
  },

  // ---------------------------------------------------------------------------
  // Procurement documents (migration 028) — single-warehouse model on `products`.
  // These are purchasing/counting PAPERWORK; they never move stock. Receiving a
  // PO, issuing a requisition, and posting a stock count all go through RPCs that
  // write stock_movements + products.on_hand — so on_hand can never desync.
  // ---------------------------------------------------------------------------
  suppliers: {
    read:  { roles: ALL_STAFF, columns: ['id','name','contact_name','phone','email','notes','active','created_at'] },
    write: { insert: { roles: ['admin','inventory'], columns: ['name','contact_name','phone','email','notes','active'] },
             update: { roles: ['admin','inventory'], columns: ['name','contact_name','phone','email','notes','active'] },
             delete: { roles: [] } },   // retired via active=0, never removed (POs reference it)
    filters: ['id','active','name'],
    embed:   {},
  },
  item_suppliers: {
    // SUPPLIERS_VAT_V1 (мигр. 222) — vat_rate: НДС поставщика на этот товар;
    // last_price — цена закупки БЕЗ НДС за единицу закупки.
    read:  { roles: ALL_STAFF, columns: ['id','product_id','supplier_id','last_price','pack_factor','purchase_unit','created_at','vat_rate'] },
    // SUPPLIERS_VAT_V1 — СВЯЗИ ПИШЕТ ТОЛЬКО СЕРВЕР. Карточка товара и карточка
    // поставщика сохраняют их одной транзакцией (rpc/catalog-goods.js
    // product_save / supplier_save), приход и импорт помнят цену поставщика
    // (rememberSupplierPrice). Там — проверка ставки НДС и дублей (пишут те же
    // администратор и склад). Прямая запись отсюда обходила бы обе, а живых
    // писателей у неё больше нет (облачные procurement.js и
    // section-import-export.js пишут item_id/company_id, которых здесь нет).
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','product_id','supplier_id'],
    // Карточка поставщика показывает его товары со всем, что о них надо знать
    // на строке: тип, единица, цена продажи, НДС, активен ли. Те же колонки
    // products тем же ролям (ALL_STAFF) и так отдаёт напрямую.
    embed:   { products:  { table:'products',  fk:'product_id',  columns:['id','name','base_unit','procurement_category','purchase_unit','pack_factor','sale_price','vat_rate','active'] },
               suppliers: { table:'suppliers', fk:'supplier_id', columns:['id','name','active'] } },
  },
  purchase_orders: {
    read:  { roles: ALL_STAFF, columns: ['id','po_number','supplier_id','status','order_date','expected_date','total','notes','created_by','created_at','received_at'] },
    // A PO is a purchasing DOCUMENT (no stock effect). Receiving it — the only
    // step that adds stock — is a Phase-2 RPC, not a write here.
    write: { insert: { roles: ['admin','inventory'], columns: ['po_number','supplier_id','status','order_date','expected_date','total','notes','created_by'] },
             // SUPPLIERS_VAT_V1 (ревью M8) — supplier_id отсюда убран: поставщик
             // заказа задаётся при создании (purchase_order_create), а приход по
             // заказу запоминает цены у поставщика заказа — сменённый мимо
             // сервера, он записал бы цены одного поставщика другому.
             update: { roles: ['admin','inventory'], columns: ['status','order_date','expected_date','total','notes','received_at'] },
             delete: { roles: ['admin','inventory'] } },
    // created_at: закупки выгружаются ЗА ПЕРИОД (реестр строк заказа отбирает
    // `purchase_orders.created_at` через связь ниже — см. EMBED_FILTER_V1).
    filters: ['id','status','supplier_id','created_at'],
    embed:   { suppliers: { table:'suppliers', fk:'supplier_id', columns:['id','name'] },
               users:     { table:'users',     fk:'created_by',  columns:['id','full_name'] } },
  },
  purchase_order_items: {
    // SUPPLIERS_VAT_V1 (мигр. 223) — vat_rate / vat_amount: НДС строки заказа
    // (unit_cost — цена без НДС за базовую единицу).
    read:  { roles: ALL_STAFF, columns: ['id','po_id','product_id','qty_ordered','qty_received','unit_cost','line_total','vat_rate','vat_amount'] },
    // SUPPLIERS_VAT_V1 — СТРОКИ ЗАКАЗА ПИШЕТ ТОЛЬКО СЕРВЕР: purchase_order_create
    // (цена, ставка по умолчанию из связи с поставщиком, НДС строки, сумма заказа
    // с НДС) и receive_purchase_order (принятое количество). Прямая запись
    // отсюда оставила бы НДС строки и сумму заказа устаревшими, а правка
    // qty_received — «принятым» то, чего на складе нет. Живой экран
    // (inventory-docs.js) заводит заказ одним вызовом.
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','po_id','product_id'],
    // Строка заказа тянет ШАПКУ заказа (номер, дата, поставщик) — без неё
    // реестр закупок за период не собрать. Те же колонки тем же ролям уже
    // отдаёт purchase_orders напрямую.
    embed:   { products: { table:'products', fk:'product_id', columns:['id','name','base_unit'] },
               purchase_orders: { table:'purchase_orders', fk:'po_id', columns:['id','po_number','status','order_date','created_at','received_at','supplier_id'] } },
  },
  purchase_requisitions: {
    // STOCK_REQUEST_V1 (mig 145) — держатель (для кого) и «авто» экран «Заявки»
    // ЧИТАЕТ и фильтрует, но не пишет: их ставит сервер (rpc/stock-requests.js),
    // а заявке, названной только отделом, держателя ставит триггер 145.
    read:  { roles: ALL_STAFF, columns: ['id','req_number','status','department_id','notes','reject_reason','requested_by','converted_po_id','created_at','holder_type','holder_id','auto'] },
    // Any department head may raise a requisition; approving/issuing (the stock
    // move) and converting to a PO are Phase-2 RPCs.
    write: { insert: { roles: ['admin','inventory','doctor','nurse'], columns: ['req_number','status','department_id','notes','requested_by'] },
             update: { roles: ['admin','inventory'], columns: ['status','notes','reject_reason','converted_po_id'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','status','department_id','requested_by','holder_type','holder_id','auto'],
    embed:   { departments: { table:'departments', fk:'department_id', columns:['id','name'] },
               users:       { table:'users',       fk:'requested_by',  columns:['id','full_name'] } },
  },
  purchase_requisition_items: {
    read:  { roles: ALL_STAFF, columns: ['id','req_id','product_id','qty','note'] },
    write: { insert: { roles: ['admin','inventory','doctor','nurse'], columns: ['req_id','product_id','qty','note'] },
             update: { roles: ['admin','inventory'], columns: ['qty','note'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','req_id','product_id'],
    embed:   { products: { table:'products', fk:'product_id', columns:['id','name','base_unit'] } },
  },
  stock_counts: {
    read:  { roles: ALL_STAFF, columns: ['id','count_number','status','note','counted_by','posted_at','created_at'] },
    // posted_at / status='posted' are set ONLY by the post_stock_count RPC (which
    // applies variances to on_hand) — hence not in the update column set.
    write: { insert: { roles: ['admin','inventory'], columns: ['count_number','status','note','counted_by'] },
             update: { roles: ['admin','inventory'], columns: ['status','note'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','status'],
    embed:   { users: { table:'users', fk:'counted_by', columns:['id','full_name'] } },
  },
  stock_count_items: {
    read:  { roles: ALL_STAFF, columns: ['id','count_id','product_id','system_qty','counted_qty','variance'] },
    write: { insert: { roles: ['admin','inventory'], columns: ['count_id','product_id','system_qty','counted_qty'] },  // variance is GENERATED
             update: { roles: ['admin','inventory'], columns: ['counted_qty'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','count_id','product_id'],
    embed:   { products: { table:'products', fk:'product_id', columns:['id','name','base_unit'] } },
  },

  // ---------------------------------------------------------------------------
  // Patient history (migration 029). data.js / activity-log.js.
  // ---------------------------------------------------------------------------
  patient_relationships: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id_a','patient_id_b','relation_type','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['patient_id_a','patient_id_b','relation_type'] },
             update: { roles: ['admin','registrar','doctor','nurse'], columns: ['relation_type'] },
             delete: { roles: ['admin','registrar','doctor','nurse'] } },
    filters: ['id','patient_id_a','patient_id_b'],
    embed:   {},
  },
  patient_activity_log: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','visit_id','entity_type','entity_id','entity_label','action','summary','detail','actor_user_id','actor_name','actor_role','created_at'] },
    // Append-only audit trail: any role may record an event; nobody edits/deletes.
    write: { insert: { roles: ALL_STAFF, columns: ['patient_id','visit_id','entity_type','entity_id','entity_label','action','summary','detail','actor_user_id','actor_name','actor_role'] },
             update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','patient_id','visit_id','entity_type','action'],
    // colon-aliased embed: `users:actor_user_id(full_name, role)` — nests under `users`.
    embed:   { actor_user_id: { table:'users', fk:'actor_user_id', columns:['id','full_name','role'] } },
  },
};

export function tableEntry(t) { return Object.prototype.hasOwnProperty.call(REGISTRY, t) ? { table: t, ...REGISTRY[t] } : null; }
// CRM_OWNERSHIP_V1 — правило «чьи это строки», если у таблицы оно есть.
export function rowScope(t) { const e = REGISTRY[t]; return (e && e.scope) || null; }
// FINAL_ROLES_SYNC_FIX_V1 (M1) — колонки, которые читает только тот, кого пускает правило `lift`.
export function restrictedRead(t) { const e = REGISTRY[t]; return (e && e.read && e.read.restricted) || null; }
// CRM_DEDUP_SEARCH_TASKS_V1 — колонки «кто», которые пишет сервер из сессии (query-compiler stampValues).
export function actorStamps(t) { const e = REGISTRY[t]; return (e && e.stamps) || null; }
// V3120_FIX (F2) — постоянное условие чтения (`read.where`): строки, которых
// через /api/db не видно вовсе (отозванный документ визита).
export function readWhere(t) { const e = REGISTRY[t]; return (e && e.read && typeof e.read.where === 'string') ? e.read.where : null; }
// MRN_BEYOND_99999_V1 — ключи сортировки колонки (`order.<col>`: постоянные
// выражения SQL) вместо самой колонки; null — сортировать по колонке как есть.
export function readOrder(t, col) { const e = REGISTRY[t]; const k = e && e.order && Object.prototype.hasOwnProperty.call(e.order, col) ? e.order[col] : null; return Array.isArray(k) && k.length ? [...k] : null; }
// V3120_FIX (F2) — `write.<op>.own`: правится только своя строка ({ column, where }).
export function ownRowsRule(t, op) { const e = REGISTRY[t]; const w = e && e.write && e.write[op]; return (w && typeof w === 'object' && w.own) || null; }
// V3120_FIX (M9) — `write.<op>.bulkBy`: колонки, по которым экран законно
// правит/удаляет пачку строк (кроме id). Пусто — только по id.
// V3120_FINAL — `write.insert.requireAny`: вставка без хотя бы одной из этих
// колонок (непустой) отвергается 400 { columns, message }.
export function insertRequiresAny(t) { const e = REGISTRY[t]; const w = e && e.write && e.write.insert; return (w && typeof w === 'object' && w.requireAny) || null; }
export function bulkWriteKeys(t, op) { const e = REGISTRY[t]; const w = e && e.write && e.write[op]; return (w && typeof w === 'object' && Array.isArray(w.bulkBy)) ? [...w.bulkBy] : []; }
// MULTI_ROLE_SERVER_V1 — `role` is a single role name OR the caller's full
// effective set (primary + extra_roles). A grant to ANY role in the set allows
// the op: that is what «Дополнительные роли» means. An empty set allows nothing.
const asRoles = (role) => (Array.isArray(role) ? role : [role]);
export function canRead(t, role) { const e = REGISTRY[t]; return !!e && asRoles(role).some((r) => e.read.roles.includes(r)); }
// ROLE_REPORTS_SETTINGS_V1 — `write.grant` — не операция, а ключ справочника
// прав (строка), поэтому операцией читается только объект.
export function canWrite(t, op, role) { const e = REGISTRY[t]; return !!e && !!e.write[op] && typeof e.write[op] === 'object' && asRoles(role).some((r) => e.write[op].roles.includes(r)); }
// PACKAGES_V1 (ревью M-1 / I-3) — ЗНАЧЕНИЯ, которые колонка операции вообще
// принимает: `onlyValues` — для любого пишущего, `nonAdminValues` — для роли
// из списка, которая не администратор (право плитки его снимает — это решает
// query-compiler.js). Логические значения сравниваются как 0/1.
// Возвращает { onlyValues, nonAdminValues } (каждое — объект или null).
export function valueLimits(t, op, role) {
  const e = REGISTRY[t];
  const w = e && e.write[op];
  if (!w || typeof w !== 'object') return { onlyValues: null, nonAdminValues: null };
  return {
    onlyValues: w.onlyValues || null,
    nonAdminValues: w.nonAdminValues && !asRoles(role).includes('admin') ? w.nonAdminValues : null,
  };
}
// PACKAGES_V1 — `nonAdminColumns` операции: колонки, которые пишет роль из
// списка НЕ-администратор (регистратура сохраняет смету пакетом), — или null,
// если сужения нет (у операции его нет или среди ролей есть администратор).
// Остальные колонки такой писатель пишет только по праву плитки из «Ролей»
// (query-compiler.js — тот же moneyGuard, что у write.grant).
export function nonAdminColumns(t, op, role) {
  const e = REGISTRY[t];
  const w = e && e.write[op];
  if (!w || typeof w !== 'object' || !Array.isArray(w.nonAdminColumns)) return null;
  return asRoles(role).includes('admin') ? null : [...w.nonAdminColumns];
}
// ROLE_REPORTS_SETTINGS_V1 — НАСТРОЙКИ ПО РАЗДЕЛАМ: КЛЮЧ ПЛИТКИ, КОТОРОЙ
// ПРИНАДЛЕЖИТ ТАБЛИЦА. Таблицы справочников настроек пишет администратор
// (списки ролей выше), а `write.grant` называет окно раздела «Настройки» в
// справочнике прав (public/js/shared/permission-catalog.js). Кому это окно
// выдано на «Изменение», тому компилятор запросов разрешает вставку и правку
// ВМЕСТО администратора — и только их: удаление и операции, которых нет даже у
// администратора, ключ не открывает (db/write-grant.js). Ключ ставится ТОЛЬКО
// у таблиц, которые плитка правит сама; чужую таблицу он не открывает.
export function writeGrantKey(t) { const e = REGISTRY[t]; return e && typeof e.write.grant === 'string' ? e.write.grant : null; }
export function readableColumns(t) { return REGISTRY[t] ? [...REGISTRY[t].read.columns] : []; }
export function writableColumns(t, op) { const e = REGISTRY[t]; return e && e.write[op] ? [...e.write[op].columns] : []; }
export function filterAllowed(t, col) { return !!REGISTRY[t] && REGISTRY[t].filters.includes(col); }
export function jsonColumns(t) { return (REGISTRY[t] && REGISTRY[t].json) ? [...REGISTRY[t].json] : []; }
// CABINET_FIX_V1_TPL — TEXT-колонки с кодом: число из запроса пишется строкой ('1', не '1.0').
// CABINET_FIX_V1_R1 — правка/удаление, задевшие 0 строк, — отказ с этой причиной (только у таблиц, где объявлено).
export function zeroRowRefusal(t) { const e = REGISTRY[t]; return (e && typeof e.zeroRowRefusal === 'string') ? e.zeroRowRefusal : null; }
export function textColumns(t) { return (REGISTRY[t] && REGISTRY[t].text) ? [...REGISTRY[t].text] : []; }
export function embedEntry(t, name) {
  const e = REGISTRY[t];
  return e && e.embed && Object.prototype.hasOwnProperty.call(e.embed, name) ? e.embed[name] : null;   // V3120_FIX — у crm_tags связей нет вовсе
}

// ---------------------------------------------------------------------------
// STAFF_SYNC_V1 (ревью Фазы 3, I3) — ТАБЛИЦЫ, КОТОРЫМИ УПРАВЛЯЕТ ГЛАВНАЯ
// КЛИНИКА: их правит только она, филиал получает их по каналу справочника.
//
// ПОЧЕМУ НЕ СПИСКОМ РОЛЕЙ ВЫШЕ. Роль в этом файле — свойство ЧЕЛОВЕКА, и она
// одинакова во всех установках: администратор есть и в главной клинике, и в
// филиале, и права у него по замыслу одни и те же. А запрет здесь — свойство
// УСТАНОВКИ, и притом такое, которое до запуска неизвестно: одна и та же
// сборка сегодня одиночная клиника, завтра филиал (branch_identity.role,
// миграция 080), а послезавтра снова сама по себе. Записав `update: {roles: []}`,
// мы отняли бы правку у ГЛАВНОЙ клиники, где она и должна жить; оставив
// `['admin']`, мы пускаем правку в филиале, где её через час затрёт приехавший
// справочник. Реестр — статическая таблица, он не видит базу и не может выбрать
// между этими двумя ответами. Поэтому список живёт здесь (рядом с описанием
// таблицы, чтобы автор следующей mainOnly-таблицы его увидел), а СПРАШИВАЕТ его
// маршрут — routes/db.js, у которого база под рукой.
//
// ТОТ ЖЕ ОТВЕТ, ЧТО У СОТРУДНИКОВ. routes/users.js уже отвечает 409 на правку
// строки главной клиники, и по той же причине: правка, принятая сервером,
// дожила бы до ближайшей синхронизации и молча откатилась. Экран показал бы
// «Сохранено», а назавтра — прежние права. Отказ на месте — единственный ответ,
// говорящий правду о том, что произошло бы.
export const MAIN_CLINIC_TABLES = Object.freeze({
  role_permissions: 'Права ролей настраивает главная клиника — там же их и меняйте.'
    + ' Изменение, сделанное здесь, будет отменено при ближайшей синхронизации'
    + ' справочника (в течение часа).',
  // ROLES_SAVE_TRUTH_V1 — проверка прав ролей (мигр. 230) живёт там же, где сами
  // права: «Убрать эти права» пишет role_permissions, и в филиале её всё равно
  // отклонил бы запрет строкой выше.
  role_grant_reviews: 'Проверку прав ролей ведёт главная клиника — там же решайте, убрать права или оставить.',
});
