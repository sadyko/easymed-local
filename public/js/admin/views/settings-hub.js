// Settings hub — SETTINGS_HUB_V2 — grouped card-grid config landing page that
// mirrors easymed's «Настройки» page 1:1. Group headings use easymed's exact
// Russian titles (Основное, Настройки услуг, Управление персоналом, Управление
// филиалами, Управление плательщиками, Кабинеты и этажи, Стационар, Направления,
// Зарплата врача — see public/js/admin/sections.js `group` fields + i18n-strings.js),
// with English one-line sub-descriptions per item, matching the surrounding
// English app chrome. Structure mirrors public/js/admin/views/services.js
// (mount / fetchAndPaint / DOM via h()) and its modal chrome.
//
// «Управление филиалами» is the ONE heading from that list that is deliberately
// gone — SETTINGS_ONE_COMPANY_V1, see the long note above GROUPS for why.
//
// Two internal states, both driven by one module-level `state` object:
//   state.section === null            -> HUB (card grid of groups/items)
//   state.section === '<LOOKUP key>'  -> shared, config-driven lookup editor
//
// The lookup tables are admin-writable via /api/db (see
// server/db/schema-registry.js) — insert does NOT accept `active` (DB defaults
// it to 1); update may send it. The settings-match config tables
// (payer_policies / payment_providers / cashback_rules /
// referral_source_categories / patient_discounts /
// doctor_rates) were added in migration 012 (api_tokens — облачная заглушка,
// с CLINIC_API_STEP7_V1 недостижима: ключи — экран «API и подключения»).

import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, Tag, field, checkField } from '../ui.js';
import { getLang, tr, trf } from '../i18n.js';
import { phoneInput } from '../phone-input.js?v=ph1';
import { searchableSelect } from './searchable-select.js';   // REFERRAL_SERVICE_RATES_V1 — выбор услуги для особой ставки
// GROUPS_FIVE_REFERRAL_V1 — ставки направлений по пяти группам услуг: ключи из
// общего правила расчёта, подписи — те же, что у группировки услуг.
import { REFERRAL_GROUPS, referralGroupOf, serviceRateEntryProblem } from '../../shared/referral-reward.js';   // serviceRateEntryProblem: REFERRAL_RATE_CAP_V1
import { TYPE_TO_GROUP_NAME } from './service-group.js?v=aug17e';
// ROLES_EDITOR_V2 — «Роли» — свой файл экрана (views/roles-editor.js). Он жил
// здесь и тянул за собой NAV_MODULES; вынесен по конвенции «один файл на
// экран» и чтобы правки прав не задевали этот файл. Хаб только монтирует
// экран и даёт ему дорогу назад.
import { renderRolesEditor } from './roles-editor.js?v=roles12';   // ROLES_SAVE_TRUTH_V1 — правда сервера, «Сохранить роль» пишет тронутое, плашка мигр. 230; ROLES_REVIEW_V1
// ROLE_REPORTS_SETTINGS_V1 — какие плитки видит роль и можно ли в них менять.
import { isRouteAllowed, settingsTileLevel, hasRestriction, actorIsAdmin, settingsGrantColumns } from '../permissions.js';

// BRANCH_SYNC_V1 — «Филиалы» отвечают теперь на два разных вопроса: какие у
// клиники адреса (таблица branches, редактор ниже) и как связаны ОТДЕЛЬНЫЕ
// установки Easy-Med в разных зданиях. Второе живёт своим файлом-экраном по
// той же конвенции, что и «Роли», и монтируется НАД списком — разводить их по
// двум пунктам меню значило бы вернуть путаницу «две плитки про одно и то же»,
// которую SETTINGS_ONE_COMPANY_V1 только что убрал.
import { packageValidityParts } from './service-templates.js?v=tpl1';   // PACKAGES_V1
// SERVICES_PACKAGES_V1 — «Пакеты услуг» и «Услуги для сайта и партнёров» — свои
// экраны (как «Филиалы»): общий редактор справочника цену пакета, его
// раскладку и показ не держит.
import { renderPackagesEditor } from './packages-editor.js';   // SERVICES_PACKAGES_V1
import { renderServicesPublic } from './services-public.js';   // SERVICES_PACKAGES_V1
import { renderBranchSyncCard } from './branch-sync.js?v=bsync4';   // bsync4: филиалы таблицей, предупреждения — в окна подтверждения (BRANCH_LIST_V2)
import { prepareConsultTypeSave } from '../../shared/consultation-price.js';   // DOCTOR_PROFILE_V1
// BRANCH_PROFILE_V1 — «Филиалы» — свой экран (views/branches-editor.js: список
// зданий карточками и страница здания) вместо общего редактора справочника;
// карточку связи зданий он монтирует над списком, как раньше.
import { renderBranchesEditor } from './branches-editor.js';
import { setRailTools } from '../rail-tools.js';   // SETTINGS_SUBNAV_V1 — группы хаба в боковой колонке
import { discountServicesField, discountRatesField, ratesSummaryText } from './discount-service-picker.js';   // DISCOUNT_V2 — «Только на эти услуги»: окно выбора   // BRANCH_PROFILE_V1 · DISCOUNT_RATES_V1 — ставки по услугам
import { promoRatesApply, promoRatesEditable, hasRates } from '../discount-rates.js';   // ревью S5 L-2; DISCOUNT_RATES_NEW_FORM_V1
import { specialtyOptions, canonicalSpecialty } from '../specialties.js?v=spec2';   // REFERRAL_SPECIALTY_SELECT_V1 — тот же список, что у «Сотрудников»

let state = { section: null, readOnly: false };   // null = hub; else one of LOOKUP_CONFIG's keys

const refs = { container: null, onNavigate: null };

export async function renderSettingsHub(container, { onNavigate, payload = null, onPayload = null, tabId = null } = {}) {
    refs.container  = container;
    refs.onNavigate = onNavigate;
    state = { section: null, readOnly: false };
    hubQuery = '';
    // SETTINGS_SUBNAV_V1 — группа из адреса (#settings/<key>), её выбирают в
    // боковой колонке; без подмаршрута — первая видимая группа.
    selectedGroup = payload && typeof payload.sub === 'string' ? payload.sub : null;
    // Без подмаршрута адрес обязан назвать показанную группу (HASH_TRUTH_V1):
    // иначе «Назад» на запись «#settings» показал бы ту группу, что была
    // открыта последней, а F5 по тому же адресу — первую.
    if (!selectedGroup) {
        const key = settingsGroupFor(null);
        if (key) {
            selectedGroup = key;
            try { if (tabId && typeof window.easymedSetTabSub === 'function') window.easymedSetTabSub(tabId, key); } catch (_) {}
            try {
                if (String(location.hash || '') === '#settings') {
                    const st = history.state && typeof history.state === 'object' ? history.state : { view: 'settings' };
                    history.replaceState({ ...st, payload: { ...(st.payload || {}), sub: key } }, '', '#settings/' + key);
                }
            } catch (_) {}
        }
    }
    // CLINIC_API_STEP7_V1 — дорога в «Филиалы» из окна подключения (решение владельца
    // 11 по зданиям): переход с { section: 'branches' } открывает раздел сразу; хаб
    // из кэша оболочки получает такой переход через onPayload. Только «Филиалы»:
    // остальные разделы открываются плитками.
    // Ревью слияния №4 — хаб уже в «Филиалах»: «к списку» через защиту открытой
    // страницы здания (несохранённое не пропадает молча); иначе — открыть раздел.
    if (typeof onPayload === 'function') onPayload((p) => {
        if (!(p && p.section === 'branches' && refs.container === container)) return;
        if (state.section === 'branches' && refs.branches && typeof refs.branches.toList === 'function') refs.branches.toList();
        else openSection('branches');
    });
    await repaint();
    if (payload && payload.section === 'branches') openSection('branches');
}

async function repaint() {
    clear(refs.container);
    if (state.section === 'roles') await renderRolesEditor(refs.container, { onBack: backToHub, readOnly: state.readOnly });   // ADMIN_ROWS_GRANTABLE_V1 — «Роли: Просмотр»
    else if (state.section === 'service_packages') await renderPackagesEditor(refs.container, { onBack: backToHub, readOnly: state.readOnly });   // SERVICES_PACKAGES_V1
    else if (state.section === 'services_public') await renderServicesPublic(refs.container, { onBack: backToHub,   // SERVICES_PACKAGES_V1
        onOpenConsultTypes: refs.onNavigate && isRouteAllowed('consultation-types') ? () => refs.onNavigate('consultation-types') : null });
    else if (state.section === 'branches') refs.branches = await renderBranchesEditor(refs.container, { onBack: backToHub, onNavigate: refs.onNavigate, readOnly: state.readOnly, renderSyncCard: renderBranchSyncCard });   // BRANCH_PROFILE_V1; CLINIC_API_STEP7_V1 — refs.branches.toList()
    else if (state.section) await renderEditor(refs.container, state.section);
    else renderHub(refs.container);
    if (!state.section) paintUpdateStatus();   // UPDATE_STATUS_ROW_V1
}

// ROLE_REPORTS_SETTINGS_V1 (2026-09-25) — НАСТРОЙКИ ПО РАЗДЕЛАМ.
//
// Справочники этого хаба открывались НЕ маршрутом, а openSection() — то есть
// мимо isRouteAllowed: любой, кто дошёл до хаба, открывал любой справочник, а
// сохранить не мог (реестр пускал только администратора), и узнавал об этом
// ошибкой после заполненной формы. Теперь у каждой плитки есть окно раздела
// «Настройки» в «Ролях» (SECTION_GRANT), хаб прячет плитки, которых роль не
// видит, а справочник ниже «Изменения» открывается только для чтения.
// «Изменение» сохраняет по-настоящему: тот же ключ у таблицы в реестре
// (server/db/schema-registry.js `write.grant`).
const SECTION_GRANT = {
    roles: 'settings.roles',
    service_types: 'settings.service_types',
    consultation_types: 'settings.consultation_types',
    service_packages: 'settings.service_packages',   // PACKAGES_V1
    services_public: 'settings.services',   // SERVICES_PACKAGES_V1 — смотрит тот, кому выдан «Список услуг»; показ меняет администратор (сервер)
    patient_categories: 'settings.patient_categories',
    chronic_conditions_ref: 'settings.chronic_conditions',
    patient_discounts: 'settings.patient_discounts',
    branches: 'settings.branches',
    payers: 'settings.payers',
    payer_policies: 'settings.payer_policies',
    payment_providers: 'settings.payment_providers',
    cashback_rules: 'settings.cashback_rules',
    referral_sources: 'settings.referral_sources',
    referral_source_categories: 'settings.referral_source_categories',
    doctor_rates: 'settings.doctor_rates',
};

/** Уровень плитки-справочника: 'none' | 'view' | 'edit' | 'delete'. Справочник без окна — только полному доступу. */
export function sectionLevel(key) {
    const g = SECTION_GRANT[key];
    if (g) return settingsTileLevel(g);
    return (!hasRestriction() || actorIsAdmin()) ? 'edit' : 'none';   // ревью C1 — и администратор-врач
}

/** Видна ли плитка хаба: экран — по воротам маршрута, справочник — по своему окну. */
export function tileVisible(item) {
    if (item.route) return isRouteAllowed(item.route);
    if (item.section) return sectionLevel(item.section) !== 'none';
    return true;
}

function openSection(key) {
    const lvl = sectionLevel(key);
    if (lvl === 'none') { toast(tr('Этот раздел настроек недоступен вашей роли.'), 'fail'); return; }
    state.section = key;
    // ADMIN_ROWS_GRANTABLE_V1 — «Удаление» включает «Изменение».
    state.readOnly = lvl !== 'edit' && lvl !== 'delete';
    repaint();
}
function backToHub()      { state.section = null; state.readOnly = false; repaint(); }

// REFERRALS_CRM_V1 (2026-10-26) — справочник внутри чужого экрана («Реферирование» →
// «Врачи-источники» / «Категории источников»): тот же редактор, те же права
// (SECTION_GRANT), без кнопки «К плиткам настроек»; extraActions — кнопки хозяина
// в шапке карточки (Шаблон / Импорт / Экспорт). Роли без права на раздел —
// честная строка вместо таблицы, как и у плитки раньше.
export async function renderLookupEditor(container, key, { embedded = true, extraActions = null } = {}) {
    const lvl = sectionLevel(key);
    clear(container);
    if (lvl === 'none') {
        container.appendChild(h('div', { class: 'empty', style: { padding: '30px' } }, tr('Этот раздел настроек недоступен вашей роли.')));
        return;
    }
    refs.container = container;
    state = { section: key, readOnly: lvl !== 'edit' && lvl !== 'delete', embedded, extraActions };
    await renderEditor(container, key);
}

const nav = (route) => () => { if (refs.onNavigate) refs.onNavigate(route); };
// SETTINGS_SPLIT_V1 — navSub() lived here for one caller, «Подписка», which
// opened '#updates/subscription' back when subscription was a card inside
// «Система». It has its own route now, so the helper went with its only user
// rather than staying as a convention nothing in this file follows. The
// HASH_SUBROUTE_V1 convention itself is alive and documented in admin.js
// (views/laboratory.js still uses it for '#labs/panels'), and the old hash is
// still answered — by views/updates.js, see its renderUpdates().
const goto = (url) => () => { window.location.href = url; };

// -----------------------------------------------------------------------------
// HUB — SETTINGS_HUB_V4. Grouped card grid mirroring easymed's «Настройки»:
// colored group-icon tiles + «N разделов», a search box and greyed «· Скоро»
// (soon) rows. Group order and labels match the easymed screenshot.
//
// Two things were broken here and are fixed in V4:
//   1. LAYOUT — the grid track was `minmax(640px, 1fr)`, so on a real clinic
//      monitor auto-fill only ever fitted ONE column: cards stretched the full
//      content width and every row became a thin band with its chevron marooned
//      on the far right. Now the layout lives in CSS (.set-* in admin-views.css)
//      on a 400px track, so it lands on 2–3 natural columns and degrades to one
//      only on narrow screens. Cards stretch to their row's tallest and groups
//      are ordered by section count, so each row's cards match in size.
//   2. LANGUAGE — labels/descriptions were a mix of Russian and English source
//      strings, and ui.js `h()` runs every text child through i18n `tr()`. Only
//      the strings that happened to exist in i18n-strings.js got translated, so
//      the card read «Список услуг / Laboratory & diagnostics / Товары и
//      препараты». Every label and description is now a Russian source string
//      with a full ru/en/uz entry in i18n-strings.js, so the whole page renders
//      in one language.
// -----------------------------------------------------------------------------
// SETTINGS_ONE_COMPANY_V1 (2026-08-29, owner: «в настройках два управления
// филиалами — сделать одно, второе убрать») — группа «Управление филиалами»
// удалена целиком, и вот почему.
//
// В хабе стояли ДВЕ плитки со словом «компания», и владелец не мог понять,
// какая из них настоящая:
//   1) «Компания» → documents-settings — запись doc_settings (id=1). Это и есть
//      клиника: название, логотип, фирменный цвет, контакты. Из неё
//      rpc/clinic.js собирает window.CLINIC, ею подписаны шапка приложения и
//      КАЖДАЯ печатная форма.
//   2) «Компании» → openSection('companies') — реестр юридических лиц из
//      облачной (SaaS) версии. По ней вообще НЕЛЬЗЯ БЫЛО КЛИКНУТЬ с пользой:
//      в LOOKUP_CONFIG ниже записи 'companies' нет, поэтому renderEditor()
//      упирался в свою же защиту `if (!cfg) { backToHub(); return; }` и
//      возвращал владельца на тот же экран. Плитка была мёртвой кнопкой.
//
// Проверено по этой базе перед удалением: в `companies` НОЛЬ строк, а её
// локальная схема — 13 «бумажных» колонок (name, legal_name, tax_id, director…).
// Ни одна работающая часть приложения не читает оттуда поведение:
//   • notifications.js берёт companies.eq('id', clinic.id) — clinic.id всегда 1
//     от синтетического get_clinic_by_slug, строки нет, напоминание не
//     возникает НИ РАЗУ;
//   • setup-checklist.js импортирован в admin.js, но renderSetupChecklist()
//     не вызывается ниоткуда (см. шапку notifications.js: «Replaces …
//     renderSetupChecklist»);
//   • cashier-settings.js / procurement.js / verify-banner.js читают
//     companies.cashier_shift_mode, .costing_method, .verification_status —
//     таких колонок нет ни в таблице, ни в schema-registry.js, эти вызовы и так
//     отвечают 4xx (CLAUDE.md, «Cloud leftovers in an offline app»).
//     Из этого списка ушли двое: referral-settings.js удалён вместе с
//     companies.referral_reward_rates (REFERRAL_CATEGORY_RATES_V1, мигр. 120),
//     а выгрузка «Рефералы» в reports-export.js переписана на настоящие
//     колонки — она читала несуществующие commission_mode / commission_rates;
//   • у локальной `branches` НЕТ колонки company_id — внешнего ключа на
//     companies в этой базе не существует вовсе (он есть только в устаревшем
//     облачном описании sections.js).
//
// Поэтому убрана ТОЛЬКО плитка. Таблица, миграция 026, запись в
// schema-registry.js, раздел sections.js и маршрут 'settings:companies' целы:
// схему молча не меняют, данные не удаляют, и ссылка из notifications.js
// по-прежнему открывается. Реестр юрлиц перестал притворяться настройкой
// клиники, а не исчез.
//
// «Список филиалов» переехал в «Настройки Easy-Med» под именем «Филиалы» —
// это и есть то самое «одно управление филиалами». Группа осталась пустой и
// удалена: заголовок над единственной осиротевшей строкой хуже, чем его
// отсутствие.
export const GROUPS = [   // ROLE_REPORTS_SETTINGS_V1 — экспорт ради теста плиток по ролям
    {
        key: 'staff', title: 'Управление пользователями и сотрудниками', icon: 'ID', color: { bg: '#e4f3f1', fg: '#1f8a80' },
        items: [
            { label: 'Сотрудники', desc: 'Врачи, медсёстры, регистратура, администрация', icon: 'ID',       live: true, action: nav('employees'), route: 'employees' },
            { label: 'Роли',       desc: 'Кто что видит: роли и разделы меню',       icon: 'Settings', live: true, action: () => openSection('roles'), section: 'roles' },
            // DEPARTMENTS_V1 — свой экран вместо таблицы из трёх колонок.
            { label: 'Отделы',     desc: 'Руководитель, команда, помещения и снабжение каждого отдела', icon: 'Building', live: true, action: nav('departments'), route: 'departments' },
            // STAFF_HOURS_V1 — график всех сотрудников по отделам; видят право «Рабочие часы» и заведующие отделами.
            { label: 'Рабочие часы', desc: 'График, отпуска и больничные сотрудников', icon: 'Clock', live: true, action: nav('staff-hours'), route: 'staff-hours' },
        ],
    },
    {
        key: 'services', title: 'Настройки услуг', icon: 'Flask', color: { bg: '#efeafb', fg: '#6b4fb0' },
        items: [
            { label: 'Список услуг',        desc: 'Все услуги клиники: цены и куда ведёт каждая', icon: 'Receipt', live: true, action: nav('services'), route: 'services' },
            // SERVICES_PACKAGES_V1 — что из прайса видят сайт, Symptex и партнёры (макет screen-services.js).
            { label: 'Услуги для сайта и партнёров', desc: 'Какие услуги и цены видят пациенты на сайте клиники, в Symptex и у партнёров', icon: 'Globe', live: true, action: () => openSection('services_public'), section: 'services_public' },
            // LAB_PANELS_BY_SECTION_V1 (2026-08-31) — «Лаборатория и диагностика»
            // is gone from this card on purpose (owner: «remove the laboratory
            // and the panels settings from the settings, leave only in the lab
            // section with switch»). The panel editor's one home is the «Панели»
            // mode of Лаборатория, open to every role that can open the section;
            // the old address redirects there (admin.js LEGACY_ROUTES).
            { label: 'Товары и препараты',  desc: 'Что на складе, по какой цене и когда пора заказывать', icon: 'Pill',   live: true, action: nav('inventory'), route: 'inventory' },
            { label: 'Типы услуг',          desc: 'Как услуги сгруппированы в прайсе',           icon: 'Layers', live: true, action: () => openSection('service_types'), section: 'service_types' },
            { label: 'Консультации врачей', desc: 'Виды консультаций и их стоимость',    icon: 'Stethoscope', live: true, action: () => openSection('consultation_types'), section: 'consultation_types' },
            // PACKAGES_V1 — то, что «+Пакеты» предлагает при регистрации.
            { label: 'Пакеты услуг',        desc: 'Наборы услуг со скидкой и сроком действия для «+Пакеты»', icon: 'Copy', live: true, action: () => openSection('service_packages'), section: 'service_packages' },
        ],
    },
    {
        key: 'general', title: 'Основное', icon: 'Folder', color: { bg: '#fdf3e1', fg: '#b07d1f' },
        items: [
            { label: 'Пациенты',            desc: 'Картотека: данные пациента, контакты, номер карты', icon: 'ID',       live: true, action: nav('settings:patients'), route: 'settings:patients' },   // PATIENTS_SECTION_V1 — easymed's section-CRUD register (route, NOT openSection: that's the hub's own lookup editor and has no patients config)
            { label: 'Категории пациентов', desc: 'Группы пациентов и скидка каждой группы',               icon: 'Layers',   live: true, action: () => openSection('patient_categories'), section: 'patient_categories' },
            // CHRONIC_REF_V1 — список, из которого анкета пациента выбирает хронические заболевания.
            { label: 'Хронические заболевания', desc: 'Список для анкеты пациента: выбирают, а не печатают', icon: 'Heart',  live: true, action: () => openSection('chronic_conditions_ref'), section: 'chronic_conditions_ref' },
            // REFERENCE_LISTS_V1 — общие списки с кодами для партнёров: страны, города,
            // районы, специальности. Только просмотр; маршрут открыт тому, кому
            // открыт сам хаб (permissions.js isRouteAllowed).
            { label: 'Справочники', desc: 'Страны, города, районы и специальности: коды и названия на трёх языках', icon: 'ListBullet', live: true, action: nav('reference-lists'), route: 'reference-lists' },
            // COMPANY_SECTION_V1 — «Компания» было НЕКУДА открыть.
            //
            // Печатные формы, шапка приложения и window.CLINIC берут название,
            // логотип и контакты клиники из doc_settings (см. get_clinic_by_slug).
            // Редактор этой записи существовал (views/documents-settings.js,
            // маршрут 'documents-settings'), но на него никто не ссылался: плитка
            // «Документы» вела в дизайнер шаблонов ('documents'). А дизайнер, в
            // свою очередь, писал «данные берутся из раздела «Компания»» —
            // раздела, которого в меню не было. Отсюда и «нельзя изменить
            // название компании»: менять было негде, а правки в дизайнере
            // затирались при следующей загрузке.
            { label: 'Документы',           desc: 'Как выглядят печатные документы',             icon: 'Doc',      live: true, action: nav('documents'), route: 'documents' },
            { label: 'Скидки пациентов',    desc: 'Промокоды и сертификаты: срок, группа пациентов, услуги', icon: 'Coins',    live: true, action: () => openSection('patient_discounts'), section: 'patient_discounts' },
            // NAV_VISIBILITY_V1 (2026-10-26, владелец: «build visibility setting of functions from
            // here, only setting block can not be unvisible») — какие разделы меню есть в
            // этой клинике. Только администратор (isRouteAllowed → false для ролей).
            { label: 'Видимость разделов', desc: 'Какие разделы меню показывать в этой клинике; «Настройки» скрыть нельзя', icon: 'Filter', live: true, action: nav('visibility-settings'), route: 'visibility-settings' },
            // TELEGRAM_BOT_V1 — токен бота и режимы выдачи документов пациентам.
            // Раздел админский: isRouteAllowed('telegram-settings') пускает только
            // полный доступ, остальные упрутся в отказ на самом экране.
            // TELEPHONY_V1 — интеграция колл-центра Binotel: ключи, опрос,
            // WebHook-и, журнал звонков. Раздел админский тем же правилом, что
            // Telegram-бот (isRouteAllowed('telephony-settings') → false для
            // настроенных ролей), а без модуля `callcenter` маршрутизатор сам
            // покажет стандартный экран «Модуль не подключён».
            // UPDATE_DELIVERY_V1 — the approval screen (views/updates.js) is
            // also reachable from its own quiet banner; this row is the
            // other of the two entry points the plan calls for.
            // SYSTEM_SETTINGS_V1 — relabelled «Обновления» → «Система»: the
            // screen behind it grew activation/subscription, backups and the
            // danger zone. The ROUTE ID stays 'updates' on purpose — deep
            // links and admin.js's lockout exemption both key on the id, not
            // this label (see views/updates.js's own header).
        ],
    },
    {
        // SETTINGS_GROUPS_V2 (2026-08-24, owner's own grouping) — the four
        // integration/plumbing tiles moved out of «Основное», which had grown
        // to eleven unrelated rows. These are the ones a technician touches
        // when connecting the clinic to something, not ones a receptionist
        // opens daily.
        key: 'system', title: 'Системные настройки', icon: 'Settings', color: { bg: '#e9ebfb', fg: '#4b52b0' },
        items: [
            { label: 'CRM-канбан',          desc: 'По каким шагам идёт заявка и откуда приходят люди', icon: 'Grid', live: true, action: nav('crm-settings'), route: 'crm-settings' },
            // TELEPHONY_ROUTING_V1 — обе подписи поехали вслед за карточкой
            // «Звонки → заявки»: CRM-канбан обещал маршрут, которого у него
            // больше нет, а Телефония не упоминала маршрут, который теперь её.
            { label: 'Телефония',           desc: 'Звонки Binotel: подключение и как звонки становятся заявками', icon: 'Headset', live: true, action: nav('telephony-settings'), route: 'telephony-settings' },
            { label: 'Telegram-бот',        desc: 'Пациент получает свои документы в Telegram по номеру телефона', icon: 'Bot', live: true, action: nav('telegram-settings'), route: 'telegram-settings' },
            { label: 'API', desc: 'Подключения сайта, Symptex и партнёров: ключи, права, уведомления', icon: 'Key', live: true, action: nav('api-settings'), route: 'api-settings' },   // CLINIC_API_STEP7_V1
        ],
    },
    {
        // SETTINGS_ONE_COMPANY_V1 — «системные настройки одним разделом»
        // (владелец, 2026-08-29): Компания · Филиалы · Система · Подписка.
        // Всё, что описывает САМУ клинику и её установку Easy-Med, в одном
        // месте и в этом порядке — сначала кто мы, потом где мы, потом чем
        // мы это обслуживаем и за что платим. Группа уже существовала с
        // «Компанией» и «Системой»; она расширена, а не заведена третья
        // рядом с ней. «Системные настройки» (CRM, телефония, Telegram, API)
        // остаются отдельной группой: это подключения к чужим сервисам, а не
        // сведения о клинике.
        key: 'easymed', title: 'Настройки Easy-Med', icon: 'Shield', color: { bg: '#e4f3f1', fg: '#1f8a80' },
        items: [
            { label: 'Компания',            desc: 'Название, логотип, фирменный цвет и контакты клиники', icon: 'ID', live: true, action: nav('documents-settings'), route: 'documents-settings' },
            // Единственное «управление филиалами» в системе: один вход, а не
            // собственная группа из двух строк. BRANCH_PROFILE_V1 — экран
            // «Филиалы» (branches-editor.js) вместо LOOKUP_CONFIG.branches.
            { label: 'Филиалы',             desc: 'Адреса, карты и часы работы зданий', icon: 'Building', live: true, action: () => openSection('branches'), section: 'branches' },   // BRANCH_PROFILE_V1
            // SETTINGS_SPLIT_V1 (2026-08-29, владелец: «в подписке оставить
            // только подписку и статус модулей (с запросом), а в системе —
            // только версию и что нового») — «Система» больше не четыре
            // карточки в одном экране. Каждая плитка ведёт на свой маршрут:
            //   Система        → 'updates'      (версия + «что нового»)
            //   Подписка       → 'subscription' (состояние подписки + модули)
            //   Данные клиники → 'clinic-data'  (копии + опасная зона)
            { label: 'Система',             desc: 'Версия системы и что нового в последнем обновлении', icon: 'Shield', live: true, action: nav('updates'), route: 'updates', statusKey: 'update' },   // UPDATE_STATUS_ROW_V1
            // «Подписка» — теперь собственный экран, но карточка внутри него
            // ТА ЖЕ САМАЯ (views/system-subscription.js): экран её импортирует,
            // а не копирует. Второй копии подписки в системе нет.
            { label: 'Подписка',            desc: 'Активация, срок действия и подключённые модули', icon: 'Wallet', live: true, action: nav('subscription'), route: 'subscription' },
            // «Данные клиники» — единственный вход к резервным копиям и к
            // полному удалению данных. Плитка появилась вместе с разделением:
            // без неё обе функции остались бы в коде, но исчезли бы с экрана,
            // а другого пути к backup_create/backup_restore/factory_reset в
            // системе нет вообще.
            { label: 'Данные клиники',      desc: 'Резервные копии и полное удаление данных клиники', icon: 'Database', live: true, action: nav('clinic-data'), route: 'clinic-data' },
            // LAN_ADDRESS_V1 — адрес сервера в сети: роутер клиники после перезапуска выдаёт
            // этому ПК новый номер, и другие компьютеры и анализаторы его теряют. Своя плитка,
            // а не карточка в «Системе»: «Система» — «только версия и что нового» (SETTINGS_SPLIT_V1).
            { label: 'Адрес в сети',        desc: 'Адрес сервера и имя в сети для других компьютеров', icon: 'Globe', live: true, action: nav('lan-address'), route: 'lan-address' },
        ],
    },
    {
        // ROOMS_SETUP_V1 — ОДНА группа, а не две. Помещения клиники стояли
        // двумя карточками («Кабинеты и этажи» + «Стационар») по четырём
        // построчным редакторам, и объединённый экран, попав в обе, дал два
        // одинаковых пункта «Помещения» — ровно ту путаницу, ради устранения
        // которой раздел и делался. Теперь вход один; старые редакторы остались
        // под ним, потому что дают поля, которых нет в мастере, и импорт.
        key: 'rooms', title: 'Помещения', icon: 'Building', color: { bg: '#e8f6ed', fg: '#2e8b52' },
        items: [
            { label: 'Помещения', desc: 'Этажи, кабинеты и палаты в одном месте: койки, цены, врачи', icon: 'Building', live: true, action: nav('rooms-setup'), route: 'rooms-setup' },
            { label: 'Стационар', desc: 'Что обязательно: документы истории болезни, поля титульного листа, порядок шагов', icon: 'Bed', live: true, action: nav('inpatient-settings'), route: 'inpatient-settings' },   // INPATIENT_REQUIRED_V1
            // ROOMS_ONE_ENTRANCE_V1 (2026-09-11) — четыре старых редактора (Этажи,
            // Кабинеты, Палаты, Кровати) из меню убраны: «Помещения» делает всё то же
            // в одном окне и на плане, а два входа в одно и то же читались как два
            // разных раздела. Сами редакторы (openSection) целы — по прямой ссылке
            // #settings/<section> они открываются, это запасной ход, а не парадный.
            // Решение владельца: «go ahead» на «hide, not delete».
        ],
    },
    {
        key: 'payers', title: 'Управление плательщиками', icon: 'Coins', color: { bg: '#e9ebfb', fg: '#4b52b0' },
        items: [
            { label: 'Компании-плательщики',       desc: 'Кто платит за пациента: страховые и компании', icon: 'Coins', live: true, action: () => openSection('payers'), section: 'payers' },
            { label: 'Страховые полисы',           desc: 'Программы страховых и компаний: покрытие и скидка плательщику',    icon: 'Doc',   live: true, action: () => openSection('payer_policies'), section: 'payer_policies' },
            { label: 'Провайдеры онлайн-платежей', desc: 'Payme, Click, Uzum: какую комиссию платит клиника', icon: 'Coins', live: true, action: () => openSection('payment_providers'), section: 'payment_providers' },
            { label: 'Кэшбэк',                     desc: 'Сколько возвращать пациенту и за что',         icon: 'Coins', live: true, action: () => openSection('cashback_rules'), section: 'cashback_rules' },
        ],
    },
    // REFERRALS_CRM_V1 (2026-10-26) — группы «Направления» здесь больше нет. Владелец:
    // «Referal external doctors are in setting now and it should be bring here» —
    // «Список источников» и «Категории источников» живут во вкладках экрана
    // «Реферирование» под CRM (views/referrals-sources.js) тем же редактором
    // (renderLookupEditor ниже, LOOKUP_CONFIG не менялся). Старые маршруты
    // settings:referral_sources / settings:referral_source_categories ведут туда
    // (LEGACY_ROUTES в admin.js). Ключи прав остались прежними.
    {
        key: 'doctor-pay', title: 'Зарплата врача', icon: 'Coins', color: { bg: '#fbeae9', fg: '#b0453b' },
        items: [
            { label: 'Ставки врачей', desc: 'Процент врача по каждой услуге', icon: 'Coins', live: true, action: () => openSection('doctor_rates'), section: 'doctor_rates' },
        ],
    },
    // META_LEADS_V1_HUB (2026-10-16, владелец: «in setting block build separate
    // setting block of commercial instruments after salary of doctors, there
    // start to build integration») — группа для инструментов продаж и рекламы,
    // ПОСЛЕДНЯЯ, сразу после «Зарплата врача». Первая плитка — Meta (Facebook
    // и Instagram): заявки из рекламных форм сами попадают в CRM. Следующие
    // инструменты (Google Ads и т. п.) — плитками сюда же, не новыми группами.
    {
        key: 'commerce', title: 'Коммерческие инструменты', icon: 'Megaphone', color: { bg: '#e7f0fb', fg: '#2f5fb3' },
        items: [
            { label: 'Meta: заявки из рекламы', desc: 'Facebook и Instagram: заявки из рекламных форм сами попадают в CRM', icon: 'Megaphone', live: true, action: nav('meta-settings'), route: 'meta-settings' },
            // TG_DEEPLINK_V1 (2026-10-26, владелец: «and here generation of Deeplink,
            // sample is provided in the photo — go on now») — ссылка на бота для
            // каждого объявления; право — окно «Telegram-бот» в «Ролях».
            { label: 'Ссылки для рекламы в Telegram', desc: 'Своя ссылка на бота для каждого объявления: ответ, файл, кнопка «Оставить заявку», счётчики переходов и заявок', icon: 'Link', live: true, action: nav('telegram-deeplinks'), route: 'telegram-deeplinks' },
            // SMS_INFORM_V1 (2026-10-30, владелец: «in commerce build SMS informing
            // tool integration», провайдер — «Play Mobile») — подключение, проверочное
            // SMS и журнал. Только администратор (permissions.js, rpc/sms.js).
            { label: 'SMS-информирование', desc: 'Play Mobile: подключение, проверочное SMS и журнал отправленного', icon: 'Msg', live: true, action: nav('sms-settings'), route: 'sms-settings' },
            // MOIZVONKI_V2 ставил здесь вторую плитку — «Мои Звонки: звонки с телефонов».
            // MOIZVONKI_IN_TELEPHONY_V1 (2026-10-17): владелец, увидев «Телефонию»
            // с плитками Binotel и onlinePBX, — «all telephony stuff should be done in
            // here». Провайдер и его правила живут там; плитки и маршрута здесь нет.
        ],
    },
];

let hubQuery = '';

// SETTINGS_HUB_LIST_V1 (2026-10-16, владелец по снимку сетки 3×3: «make groups
// as a list and foldable, default view is folded») — группы идут списком, одна
// под другой, и каждая сворачивается щелчком по своей шапке.
//
// Здесь — названия групп, которые человек раскрыл. При загрузке страницы
// пусто: всё свёрнуто, как просил владелец. Живёт в памяти модуля, как
// hubQuery, а НЕ в localStorage — нарочно: возврат из справочника в хаб
// (backToHub -> repaint -> renderHub) не закрывает группу, из которой только
// что ушли, а перезагрузка страницы снова сворачивает всё.
const openGroups = new Set();

// SETTINGS_SUBNAV_V1 (2026-11-21, владелец со снимком хаба: «all block of
// setting should be seen in right navigation and drop down items in main
// block»). Группы хаба стали функциями раздела «Настройки» в боковой колонке,
// а здесь показывается ОДНА выбранная группа — её строки сразу, без гармошки.
// Адрес — #settings/<key>, поэтому F5, ссылка и «Назад» открывают ту же
// группу. Поиск по-прежнему ищет по всем группам.
let selectedGroup = null;

/** Группы, у которых роль видит хоть одну строку. */
export function settingsGroupsVisible() {
    return GROUPS.filter((g) => g.items.some(tileVisible));
}
/** Ключ группы для подмаршрута: своя, если видна, иначе первая видимая. */
export function settingsGroupFor(sub) {
    const vis = settingsGroupsVisible();
    const g = vis.find((x) => x.key === sub) || vis[0];
    return g ? g.key : null;
}

// Кнопки колонки — тем же реестром, что у CRM (RAIL_TOOLS_V1): колонка рисует
// их вместо пункта «Настройки», пока открыт он или любой его подэкран.
// Регистрация — при загрузке модуля (admin.js импортирует его при старте), а
// не при отрисовке хаба: человек, пришедший прямо в #employees, тоже видит
// группы. Список и выделение считаются при каждой отрисовке колонки — права и
// маршрут на этот момент. Открыта группа, если открыт хаб на ней, или экран,
// на который ведёт одна из её строк (Сотрудники → «Управление пользователями»).
function settingsRailGroups() {
    const shell = (typeof window !== 'undefined' && window.easymed) || null;
    const st = (shell && shell.state) || {};
    const onHub = st.view === 'settings';
    // Подэкран, у которого нет своей строки в хабе («Консультации врачей»
    // открывают изнутри «Услуг для сайта»), держит выделенной группу, из
    // которой пришли; прямой ссылкой — первую.
    const owner = onHub ? null : settingsGroupsVisible().find((g) => g.items.some((i) => i.route && i.route === st.view));
    const current = onHub ? settingsGroupFor(st.payload && st.payload.sub)
        : (owner ? owner.key : settingsGroupFor(selectedGroup));
    return [settingsGroupsVisible().map((g) => {
        const on = g.key === current;
        const label = tr(g.title);
        return h('button', {
            class: 'nav-item' + (on ? ' active' : ''), type: 'button', title: label,
            'data-settings-group': g.key,
            ...(on ? { 'aria-current': 'page' } : {}),
            onclick: () => { if (shell && typeof shell.navigate === 'function') shell.navigate('settings', { sub: g.key }); },
        }, h('span', { class: 'nav-icon' }, Icon(g.icon, { size: 18 })), h('span', null, label));
    })];
}
setRailTools('settings', settingsRailGroups);

// «N разделов» — Russian needs 3 plural forms, so build the count outside tr()
// (which keys on whole source strings and cannot interpolate).
function sectionsLabel(n) {
    const lang = getLang();
    if (lang === 'en') return n + (n === 1 ? ' section' : ' sections');
    if (lang === 'uz') return n + " bo'lim";
    const d10 = n % 10, d100 = n % 100;
    const word = (d10 === 1 && d100 !== 11) ? 'раздел'
        : (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) ? 'раздела'
        : 'разделов';
    return n + ' ' + word;
}

function renderHub(container) {
    const searchInp = h('input', { type: 'search', class: 'set-search', placeholder: 'Поиск настроек…', value: hubQuery });
    const list = h('div', { class: 'set-list' });
    // SETTINGS_HUB_LIST_V1 — одна кнопка на все группы. Подпись и видимость
    // пересчитывает renderList(): пока хоть одна показанная группа свёрнута —
    // «Развернуть все», иначе «Свернуть все»; во время поиска кнопки нет,
    // потому что найденное и так раскрыто.
    const foldAll = h('button', { type: 'button', class: 'btn btn-ghost btn-sm set-fold-all' }, 'Развернуть все');
    foldAll.addEventListener('click', () => {
        const shown = visibleGroups();
        if (shown.every(v => openGroups.has(v.group.title))) openGroups.clear();
        else for (const v of shown) openGroups.add(v.group.title);
        renderList(list, foldAll);
    });
    searchInp.addEventListener('input', () => { hubQuery = searchInp.value; renderList(list, foldAll); });

    // SETTINGS_SUBNAV_V1 (2026-11-21, владелец: «optimize the space in each place
    // of setting, and search place should be on the left side, remove all the
    // text repeating that it is setting block») — ни имени «Настройки», ни
    // подписи под ним: раздел назван вкладкой сверху и заголовком колонки,
    // группа — выделенным пунктом и шапкой карточки. Над карточкой — только
    // поиск, слева.
    container.appendChild(h('div', { class: 'fade-in' },
        h('div', { class: 'set-toolbar' }, searchInp, foldAll),
        list,
    ));
    renderList(list, foldAll);
}

// Группы с их видимыми строками, в порядке объявления GROUPS.
// ROLE_REPORTS_SETTINGS_V1 — сначала права, потом поиск: плитка, которой
// роль не видит, не находится и поиском, а «N разделов» считает видимые.
// Сортировки по числу разделов больше нет (SETTINGS_HUB_LIST_V1): она держала
// карточки одной строки СЕТКИ близкими по высоте, а у списка строк сетки нет —
// порядок владельца из GROUPS и есть порядок на экране.
function visibleGroups() {
    const q = hubQuery.trim().toLowerCase();
    // Search both the Russian source strings and what is actually on screen, so
    // typing "patients" finds Пациенты while the app is in English.
    const haystack = (it) => [it.label, it.desc, tr(it.label), tr(it.desc || '')].join(' ').toLowerCase();
    const match = (it) => !q || haystack(it).includes(q);
    return GROUPS
        .map(group => ({ group, items: group.items.filter(tileVisible).filter(match) }))
        .filter(x => x.items.length);
}

function renderList(list, foldAll) {
    clear(list);
    const searching = !!hubQuery.trim();
    // SETTINGS_SUBNAV_V1 — без поиска на экране одна группа, выбранная в колонке;
    // кнопка «Развернуть все» нужна только результатам поиска.
    const all = visibleGroups();
    const pick = settingsGroupFor(selectedGroup);
    // Строки ВСЕХ групп остаются в разметке (невыбранные — hidden), как и при
    // гармошке: статус обновления (paintUpdateStatus) пишет в строку «Система»,
    // где бы она ни лежала, и тесты хаба читают все строки.
    const shown = all;
    const syncFoldAll = () => {
        // SETTINGS_SUBNAV_V1 — гармошки больше нет: выбранная группа раскрыта
        // всегда, результаты поиска — тоже. Кнопке нечего сворачивать.
        foldAll.hidden = true;
        foldAll.textContent = tr(shown.every(v => openGroups.has(v.group.title)) ? 'Свернуть все' : 'Развернуть все');
    };
    syncFoldAll();
    if (!shown.length) { list.appendChild(h('div', { class: 'empty set-empty' }, 'Ничего не найдено.')); return; }
    shown.forEach((v, i) => {
        const title = v.group.title;
        const card = list.appendChild(buildGroupCard(v.group, v.items, {
            // Во время поиска каждая найденная группа раскрыта: свёрнутый
            // результат поиска бесполезен. Пустой запрос возвращает прежнее.
            open: true,
            fixed: !searching,   // SETTINGS_SUBNAV_V1 — выбранная группа не сворачивается
            id: 'set-group-' + i,
            onToggle: (isOpen) => { if (isOpen) openGroups.add(title); else openGroups.delete(title); syncFoldAll(); },
        }));
        if (!searching && v.group.key !== pick) card.hidden = true;
    });
}

// Шапка — настоящая <button>: клавиатура, фокус и Enter/Space достаются даром.
// Сворачивание — на месте, без перерисовки списка: перерисовка убила бы
// кнопку под пальцем (фокус улетел бы в body) и стёрла бы живой статус
// обновления, который paintUpdateStatus() уже вписал в строку «Система».
// Строки свёрнутой группы остаются в DOM под `hidden` — по ним же читают хаб
// тесты и ищет свою строку статус обновления.
function buildGroupCard(group, items, { open, fixed = false, id, onToggle }) {
    const c = group.color || { bg: 'var(--ink-50)', fg: 'var(--ink-600)' };
    const body = h('div', { class: 'set-card-body', id }, ...items.map(buildItemRow));
    body.hidden = !open;
    // SETTINGS_SUBNAV_V1 — группа, выбранная в колонке: шапка — заголовок, а не
    // кнопка, строки видны всегда.
    if (fixed) {
        return h('div', { class: 'card set-card is-open set-card--fixed' },
            h('div', { class: 'set-card-head' },
                h('span', { class: 'set-card-ico', style: { background: c.bg, color: c.fg } }, Icon(group.icon, { size: 17 })),
                h('div', { class: 'set-card-txt' },
                    h('h2', { class: 'set-card-title' }, group.title),
                    h('div', { class: 'set-card-sub' }, sectionsLabel(items.length)),
                ),
            ),
            body);
    }
    const head = h('button', {
        type: 'button', class: 'set-card-head', title: 'Свернуть или развернуть',
        'aria-expanded': open ? 'true' : 'false', 'aria-controls': id,
    },
        h('span', { class: 'set-card-ico', style: { background: c.bg, color: c.fg } }, Icon(group.icon, { size: 17 })),
        h('div', { class: 'set-card-txt' },
            h('div', { class: 'set-card-title' }, group.title),
            // Counts what is on screen, so it stays honest while searching.
            h('div', { class: 'set-card-sub' }, sectionsLabel(items.length)),
        ),
        h('span', { class: 'set-card-chev' }, Icon('ChevronDown', { size: 16 })),
    );
    const card = h('div', { class: 'card set-card' + (open ? ' is-open' : '') }, head, body);
    head.addEventListener('click', () => {
        const isOpen = body.hidden;          // было свёрнуто -> раскрываем
        body.hidden = !isOpen;
        head.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        card.classList.toggle('is-open', isOpen);
        onToggle(isOpen);
    });
    return card;
}

// FIX_318_V1 (B5) — скрыт ли для клиники раздел, куда ведёт плитка («Видимость
// разделов»). Правило — оболочки (window.easymed.isNavHidden), то же, что прячет
// пункт меню. Нет оболочки — не скрыт.
function tileRouteHidden(route) {
    const fn = typeof window !== 'undefined' && window.easymed && window.easymed.isNavHidden;
    return typeof fn === 'function' ? !!fn(route) : false;
}

function buildItemRow(item) {
    const chip = h('span', { class: 'set-row-ico' }, Icon(item.icon, { size: 15 }));
    const name = item.live
        ? item.label
        : h('span', null, item.label, h('span', { class: 'set-soon-tag' }, ' · Скоро'));
    // FIX_318_V1 (B5) — плитка в скрытый раздел («Товары и препараты» →
    // «Закупки») открывала «Раздел скрыт». Она остаётся на месте — пропавшая
    // плитка читалась бы как поломка, — но неактивна и говорит, где раздел вернуть.
    const hiddenTarget = !!(item.live && item.route && tileRouteHidden(item.route));
    // Both lines ellipsize, and at three columns there is less room to do it in —
    // so each carries its full text as a tooltip rather than being unreadable.
    const desc = hiddenTarget ? 'Раздел скрыт в «Настройки → Видимость разделов».'
        : (item.live ? item.desc : 'Раздел скоро будет доступен');
    // UPDATE_STATUS_ROW_V1 — строка «Система» несёт живой статус обновления,
    // чтобы не нужно было открывать экран ради ответа «а мы обновлены?».
    const descEl = h('div', { class: 'set-row-desc', title: desc }, desc);
    if (item.statusKey === 'update') descEl.setAttribute('data-update-status', '1');
    const text = h('div', { class: 'set-row-txt' },
        h('div', { class: 'set-row-name', title: item.label }, name),
        descEl,
    );

    if (!item.live) return h('div', { class: 'set-row set-row-soon' }, chip, text);
    if (hiddenTarget) return h('div', { class: 'set-row set-row-soon', 'aria-disabled': 'true', 'data-tile-hidden': item.route }, chip, text);

    const row = h('div', {
        class: 'set-row set-row-link',
        title: desc ? item.label + ' — ' + desc : item.label,   // SETTINGS_ROW_ONE_LINE_V1 — описание в подсказке
        role: 'button',
        tabindex: '0',
        onclick: item.action,
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); item.action(); } },
    },
        chip, text,
        h('span', { class: 'set-row-chev' }, Icon('ChevronRight', { size: 14 })));
    return row;
}


// UPDATE_STATUS_ROW_V1 — статус обновления прямо в строке «Система».
//
// Механика обновления есть давно (update_status + экран views/updates.js), но
// узнать «мы обновлены или нет» можно было ТОЛЬКО открыв экран. Здесь тот же
// RPC зовётся один раз при отрисовке хаба и переписывает подпись строки.
//
// Ошибку глотаем молча: это подпись в списке настроек, а не операция. Если
// сервер не ответил (нет сети до control plane, роль без прав), строка просто
// остаётся со своим обычным описанием — лучше, чем «ошибка» там, где человек
// искал версию.
async function paintUpdateStatus() {
    const el = refs.container && refs.container.querySelector('[data-update-status]');
    if (!el) return;
    let d;
    try {
        const res = await supabase.rpc('update_status', {});
        if (res.error) return;
        d = res.data;
    } catch (e) { return; }
    if (!d) return;

    const ver = d.current_version ? trf('Версия {v}', { v: d.current_version }) : '';
    const parts = [ver];
    let kind = '';
    // Запись прогресса несёт phase/bytes/total (см. control/update-progress.js),
    // а НЕ state/percent — процент считаем сами и только когда известен размер.
    const LIVE = ['downloading', 'verifying', 'unpacking', 'snapshot', 'switching'];
    const prog = d.progress;
    if (prog && LIVE.indexOf(prog.phase) !== -1) {
        // Идёт прямо сейчас — это важнее всего остального в строке.
        const pct = (prog.total > 0 && prog.bytes >= 0)
            ? Math.min(100, Math.round(prog.bytes / prog.total * 100)) : null;
        parts.push(pct != null
            ? trf('обновление устанавливается — {n}%', { n: pct })
            : tr('обновление устанавливается'));
        kind = 'busy';
    } else if (prog && prog.phase === 'failed') {
        parts.push(tr('последнее обновление не установилось'));
        kind = 'fail';
    } else if (d.offer && d.offer.version && d.offer.version !== d.current_version) {
        parts.push(d.approved
            ? trf('запланировано обновление до {v}', { v: d.offer.version })
            : trf('доступно обновление до {v}', { v: d.offer.version }));
        kind = d.approved ? 'busy' : 'offer';
    } else if (d.last_result && d.last_result.ok === false) {
        parts.push(tr('последнее обновление не установилось'));
        kind = 'fail';
    } else if (d.current_version) {
        parts.push(tr('актуальная версия'));
        kind = 'ok';
    }
    const line = parts.filter(Boolean).join(' · ');
    if (!line) return;
    el.textContent = line;
    el.setAttribute('title', line);
    if (kind) el.setAttribute('data-update-kind', kind);

    // UPDATE_BADGE_V1 — та же точка, что в меню, но на строке: пользователь
    // пришёл в настройки по бейджу и должен увидеть, ЧТО именно его позвало, а
    // не искать глазами среди двух десятков строк. Показываем только когда есть
    // что ставить — 'актуальная версия' бейджа не заслуживает.
    if (kind === 'offer' || kind === 'busy') {
        const row = el.closest ? el.closest('.set-row') : null;
        const nameEl = row && row.querySelector ? row.querySelector('.set-row-name') : null;
        if (nameEl && !nameEl.querySelector('.set-row-dot')) {
            nameEl.appendChild(h('span', { class: 'set-row-dot' + (kind === 'busy' ? ' is-busy' : '') }, '1'));
        }
    }
}
// -----------------------------------------------------------------------------
// LOOKUP EDITOR — shared, config-driven CRUD.
//   field types: text | number | select (static options) | fk (async options)
//     fk fields: { fkTable, fkLabel, fkActiveCol?='active', fkFilter?={col:val} }
//   column types: plain (row[key]) | embed (row[key][embedLabel||'name'])
//     embed cfg: cfg.embed = 'table(col)[, table2(col2)]'  (matches select())
// -----------------------------------------------------------------------------
export const LOOKUP_CONFIG = {   // DISCOUNT_V2 — экспорт ради теста полей скидки
    // ---- Основное / General ----------------------------------------------
    patient_categories: {
        table: 'patient_categories', title: 'Категории пациентов', icon: 'ID',
        // CATEGORY_DISCOUNT_V1 — скидка группы видна в списке: ради неё
        // категорию и заводят. Считается на сервере при выставлении счёта
        // (billing.js) и подставляется в смету сама.
        columns: [{ key: 'name', label: 'Название' }, { key: 'discount_percent', label: 'Скидка, %' },
            // DISCOUNT_RATES_V1 — сводка ставок по услугам: «По умолчанию 20 %, Консультации 100 %, …».
            { key: 'discount_rates', label: 'По услугам', format: (row) => ratesSummaryText(Number(row && row.discount_percent) || 0, row && row.discount_rates) || '—' },
            { key: 'tier', label: 'Уровень' }],
        fields: [
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'discount_percent', label: 'Скидка группы, % — применяется к счетам пациентов этой категории сама', type: 'number' },
            // DISCOUNT_RATES_V1 (владелец 2026-11-07) — своя скидка на группы, категории и услуги: «Консультации 100 %, остальное 20 %».
            { key: 'discount_rates', label: 'Скидка по услугам (пусто — процент группы)', type: 'discount_rates', full: true },
            // DISCOUNT_V2 (решение владельца 2026-11-07, п. 5) — снята: доля врача — от цены до скидки (клиника берёт скидку на себя).
            { key: 'reduces_doctor_share', label: 'Скидка уменьшает долю врача', type: 'checkbox', checkedValue: 1, uncheckedValue: 0, default: 1, full: true },
            { key: 'tier', label: 'Уровень (необязательно)', type: 'text' },
        ],
    },
    // CHRONIC_REF_V1 — справочник для анкеты пациента.
    chronic_conditions_ref: {
        table: 'chronic_conditions_ref', title: 'Хронические заболевания', icon: 'Heart',
        columns: [{ key: 'name', label: 'Название' }, { key: 'code', label: 'Код' }],
        fields: [
            { key: 'name', label: 'Название (как в анкете)', type: 'text', required: true },
            { key: 'code', label: 'Код МКБ-10 (необязательно)', type: 'text' },
        ],
    },
    // DISCOUNT_RULES_V1 — срок, группа пациентов и услуги у скидки. Пустое поле
    // = без ограничения. Смета показывает пациенту только те скидки, что
    // подходят ему сегодня (visit-wizard.js eligibleDiscounts).
    patient_discounts: {
        table: 'patient_discounts', title: 'Скидки и сертификаты', icon: 'Coins',
        intro: 'Карта или сертификат, заведённые здесь, выдаются без оплаты (промо, подарок клиники) — в выручку они не попадают. Продажа карты за деньги — в кассе: «Продать карту».',
        embed: 'patient_categories(name)',
        columns: [
            { key: 'name', label: 'Название' }, { key: 'kind', label: 'Вид' }, { key: 'percent', label: 'Скидка, %' }, { key: 'amount', label: 'Сумма' },
            // CARD_BALANCE_V1 — остаток карты/сертификата; уменьшается оплатами
            // в кассе, пишет его только сервер. У промокода остатка нет.
            { key: 'remaining', label: 'Остаток', format: (row) => cardRemainingText(row) },
            // CARD_SALE_V1 — продана в кассе (номер счёта CARD-…) или выдана
            // здесь без оплаты (промо / подарок клиники).
            { key: 'sale_number', label: 'Продажа', format: (row) => cardSaleText(row) },
            { key: 'valid_until', label: 'Действует', format: (row) => discountValidityText(row) },
            { key: 'patient_categories', label: 'Группа', embed: true },
            { key: 'service_ids', label: 'Услуги', format: (row) => discountScopeText(row) },
            // DISCOUNT_RATES_V1 — сводка ставок по услугам.
            // Ревью S5 L-2 — только там, где ставки действуют (промокод с процентом).
            { key: 'discount_rates', label: 'По услугам', format: (row) => (promoRatesApply(row) && ratesSummaryText(Number(row && row.percent) || 0, row && row.discount_rates)) || '—' },
        ],
        fields: [
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'kind', label: 'Вид', type: 'select', options: [['promo', 'Промокод'], ['gift_card', 'Подарочная карта'], ['certificate', 'Сертификат']] },
            { key: 'percent', label: 'Скидка, %', type: 'number' },
            // CARD_BALANCE_V1 — у карты и сертификата это НОМИНАЛ: остаток
            // рождается равным ему и уменьшается оплатами (миграция 158).
            { key: 'amount', label: 'Сумма скидки (промокод) или номинал карты / сертификата, UZS', type: 'number' },
            { key: 'valid_from', label: 'Действует с (пусто — сразу)', type: 'date' },
            { key: 'valid_until', label: 'Действует по (пусто — бессрочно)', type: 'date' },
            { key: 'category_id', label: 'Только для группы пациентов (пусто — для всех)', type: 'fk', fkTable: 'patient_categories', fkLabel: 'name',
              noneLabel: '— все —' },   // DISCOUNT_RATES_NEW_FORM_V1 — пусто здесь значит «для всех»
            { key: 'service_ids', label: 'Только на эти услуги (ничего не отмечено — на весь счёт)', type: 'services', full: true, ratesKey: 'discount_rates',   // ratesKey: DISCOUNT_RATES_V1 — ставки в том же окне
              // ревью S5 L-2 — ставок нет у карты и промокода суммой. DISCOUNT_RATES_NEW_FORM_V1 (3.22.0,
              // владелец 2026-11-08) — в новом окне они видны и до процента: прежде их прятал пустой
              // «Скидка, %», и владелец решил, что новой скидке ставки не задать.
              ratesWhen: (v) => promoRatesEditable(v),
              // Ставки без процента счёт не видит (promoRatesApply) — молча их не пишем, а называем, что указать.
              ratesProblem: (v, rates) => (hasRates(rates) && !promoRatesApply(v)
                  ? 'Ставки по услугам действуют вместе с процентом скидки: укажите «Скидка, %» — его получат остальные услуги.' : null) },
            // DISCOUNT_V2 (решение владельца 2026-11-07, п. 5) — снята: доля врача — от цены до скидки (клиника берёт скидку на себя).
            { key: 'reduces_doctor_share', label: 'Скидка уменьшает долю врача', type: 'checkbox', checkedValue: 1, uncheckedValue: 0, default: 1, full: true },
            { key: 'note', label: 'Примечание', type: 'text', full: true },
        ],
    },

    // ---- Настройки услуг / Service settings -------------------------------
    // PACKAGES_V1 → SERVICES_PACKAGES_V1 — «Пакеты услуг» — свой экран
    // (views/packages-editor.js, repaint выше); записи здесь больше нет.
    service_types: {
        table: 'service_types', title: 'Типы услуг', icon: 'Layers',
        columns: [{ key: 'name', label: 'Название' }, { key: 'code', label: 'Код' }, { key: 'billing_mode', label: 'Оплата' }],
        fields: [
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'code', label: 'Код', type: 'text' },
            { key: 'billing_mode', label: 'Как оплачивается', type: 'select', options: [['one_time', 'Разовая'], ['continuable', 'Продлеваемая']] },
        ],
    },
    consultation_types: {
        table: 'consultation_types', title: 'Виды консультаций', icon: 'Flask',
        // DOCTOR_PROFILE_V1 (мигр. 243) — названия на трёх языках (наружу),
        // длительность приёма вида (её берут окно записи и движок, 30 — как
        // раньше) и вид для партнёров (initial / repeat — /slots API, шаг 8).
        // name — русское; name_ru, которое читают касса и окно записи, держится
        // тем же (prepareConsultTypeSave). «—» в «Для партнёров» — снять.
        columns: [{ key: 'name', label: 'Название' }, { key: 'price', label: 'Цена' }, { key: 'duration_minutes', label: 'Длительность, мин' }],
        fields: [
            { key: 'name', label: 'Название (RU)', type: 'text', required: true },
            { key: 'name_uz', label: 'Название (UZ)', type: 'text' },
            { key: 'name_en', label: 'Название (EN)', type: 'text' },
            { key: 'price', label: 'Цена', type: 'number' },
            { key: 'duration_minutes', label: 'Длительность, мин', type: 'number' },
            { key: 'api_kind', label: 'Для партнёров', type: 'select', options: [['initial', 'Первичный приём'], ['repeat', 'Повторный приём']] },
        ],
        // DOCTOR_PROFILE_V1 (ревью шага 5, №6) — общее окно пустые поля не шлёт
        // (skip empties), и стёртое UZ / EN название оставалось в базе. При правке
        // стёртое прежнее название уходит null — стирается.
        beforeSave: (p, { isEdit, row } = {}) => {
            if (isEdit && row) for (const k of ['name_uz', 'name_en']) if (!(k in p) && row[k]) p[k] = null;
            return prepareConsultTypeSave(p);
        },
    },

    // ---- Управление персоналом / Staff -----------------------------------
    departments: {
        table: 'departments', title: 'Отделения', icon: 'Building',
        columns: [{ key: 'name', label: 'Название' }, { key: 'code', label: 'Код' }, { key: 'kind', label: 'Вид' }],
        fields: [
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'code', label: 'Код', type: 'text' },
            { key: 'kind', label: 'Вид', type: 'select', options: [['clinical', 'Клиническое'], ['laboratory', 'Лабораторное'], ['diagnostics', 'Диагностическое'], ['procedure', 'Процедурное'], ['inpatient', 'Стационарное'], ['administrative', 'Административное']] },
        ],
    },

    // BRANCH_PROFILE_V1 — «Филиалы» больше не справочник: свой экран
    // (views/branches-editor.js, repaint() выше) — профиль здания, часы работы
    // с предупреждением о врачах, показ на сайте.

    // ---- Управление плательщиками / Payer management ---------------------
    payers: {
        table: 'payers', title: 'Компании-плательщики', icon: 'Coins',
        columns: [{ key: 'name', label: 'Название' }, { key: 'kind', label: 'Вид' }],
        fields: [
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'kind', label: 'Вид', type: 'select', options: [['insurance', 'Страховая'], ['corporate', 'Корпоративный'], ['government', 'Государственный']] },
        ],
    },
    payer_policies: {
        table: 'payer_policies', title: 'Страховые полисы', icon: 'Doc', embed: 'payers(name)',
        // INSURANCE_POLICY_V1 (решение владельца 2026-12-16) — покрытие стало действовать: остаток до 100 %
        // — скидка плательщику, и программу выбирают в визите. Экран говорит об этом там, где процент вводят.
        intro: 'Покрытие 85% значит: счёт плательщику выставляется со скидкой 15% — только за услуги, которые платит он. Пациент эту разницу не доплачивает. Программу выбирают в визите, на шаге «Кто платит».',
        columns: [{ key: 'name', label: 'Полис' }, { key: 'payers', label: 'Плательщик', embed: true }, { key: 'coverage_percent', label: 'Покрытие, %' }],
        fields: [
            { key: 'name', label: 'Название полиса (например, Gold 2026)', type: 'text', required: true },
            { key: 'payer_id', label: 'Компания-плательщик', type: 'fk', fkTable: 'payers', fkLabel: 'name', required: true },
            { key: 'coverage_percent', label: 'Покрытие, % (платит страховая)', type: 'number' },
        ],
        // Программу без процента в визите не предложат — такая запись молча не работала бы. Прежнюю
        // запись с нулём можно выключить (снять «Активен»), не придумывая ей процент.
        beforeSave: (p) => {
            if (p.active === 0) return undefined;
            const n = Number(p.coverage_percent);
            return n > 0 && n <= 100 ? undefined : tr('Укажите покрытие: больше 0 и не больше 100%. Без процента программу нельзя выбрать в визите.');
        },
    },
    payment_providers: {
        table: 'payment_providers', title: 'Провайдеры онлайн-платежей', icon: 'Coins',
        columns: [{ key: 'name', label: 'Провайдер' }, { key: 'fee_percent', label: 'Комиссия, %' }],
        fields: [
            { key: 'name', label: 'Название провайдера (Payme, Click, Uzum…)', type: 'text', required: true },
            { key: 'fee_percent', label: 'Комиссия с клиники, %', type: 'number' },
        ],
    },
    // CASHBACK_BY_GROUP_V1 — у правила есть группа пациентов (пусто — «для
    // всех»). Пациент группы со своим правилом получает только правила группы;
    // группа без правила и пациент без группы — правила «для всех» (сервер,
    // rpc/cashback.js cashbackRuleFor).
    cashback_rules: {
        table: 'cashback_rules', title: 'Кэшбэк', icon: 'Coins',
        embed: 'patient_categories(name)',
        intro: 'Пациент группы, у которой есть своё правило, получает только правила своей группы (наибольший процент). Пациенты без группы и группы без своего правила получают правила «для всех». Правило группы с 0 % — этой группе кэшбэка нет.',
        columns: [
            { key: 'name', label: 'Правило' }, { key: 'percent', label: 'Кэшбэк, %' },
            // CASHBACK_LIMIT_V1 — сколько кэшбэка можно потратить (мигр. 304).
            { key: 'spend_percent', label: 'Оплата кэшбэком, % счёта', format: (row) => cashbackSpendText(row && row.spend_percent, (v) => v + '%') },
            { key: 'spend_max', label: 'Оплата кэшбэком за визит', format: (row) => cashbackSpendText(row && row.spend_max, (v) => trf('{sum} сум', { sum: v.toLocaleString('ru-RU') })) },
            { key: 'patient_categories', label: 'Группа', embed: true, format: (row) => cashbackGroupText(row) },
        ],
        fields: [
            { key: 'name', label: 'Название правила (например, «Самоплательщик 3%»)', type: 'text', required: true },
            { key: 'percent', label: 'Кэшбэк, % (возвращается пациенту)', type: 'number' },
            { key: 'spend_percent', label: 'Сколько % счёта можно оплатить кэшбэком (пусто — без ограничения)', type: 'number' },
            { key: 'spend_max', label: 'Сколько кэшбэка можно потратить за один визит, сум (пусто — без ограничения)', type: 'number' },
            { key: 'category_id', label: 'Группа пациентов (пусто — для всех)', type: 'fk', fkTable: 'patient_categories', fkLabel: 'name',
              noneLabel: '— все —' },   // DISCOUNT_RATES_NEW_FORM_V1 — пусто здесь значит «для всех»
        ],
        // CASHBACK_LIMIT_V1 — пустое поле и ноль — одно и то же: ограничения нет.
        beforeSave: (p) => {
            const pct = Number(p.spend_percent) || 0, max = Number(p.spend_max) || 0;
            if (!(Number(p.percent || 0) >= 0 && Number(p.percent || 0) <= 100)) return tr('Процент кэшбэка должен быть от 0 до 100.');
            if (pct < 0 || pct > 100) return tr('Процент счёта, который можно оплатить кэшбэком, — от 0 до 100.');
            if (max < 0) return tr('Сумма кэшбэка за визит не может быть меньше нуля.');
            p.spend_percent = pct || null;
            p.spend_max = max || null;
            return undefined;
        },
    },

    // ---- Кабинеты и этажи / Rooms & floors -------------------------------
    floors: {
        table: 'floors', title: 'Этажи', icon: 'Layers',
        columns: [{ key: 'name', label: 'Название' }, { key: 'level', label: 'Уровень' }],
        fields: [
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'level', label: 'Уровень', type: 'number' },
        ],
    },
    rooms: {
        table: 'rooms', title: 'Кабинеты', icon: 'Grid', embed: 'floors(name)',
        columns: [{ key: 'name', label: 'Название' }, { key: 'floors', label: 'Этаж', embed: true }],
        fields: [
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'floor_id', label: 'Этаж', type: 'fk', fkTable: 'floors', fkLabel: 'name' },
        ],
    },

    // ---- Стационар / Inpatient -------------------------------------------
    wards: {
        table: 'wards', title: 'Палаты', icon: 'Bed',
        columns: [{ key: 'name', label: 'Название' }, { key: 'type', label: 'Тип' }, { key: 'billing_mode', label: 'Оплата' }, { key: 'price_per_day', label: 'Цена в сутки' }],
        fields: [
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'type', label: 'Тип', type: 'select', options: [['general', 'Общая'], ['icu', 'Реанимация'], ['maternity', 'Родильная'], ['pediatrics', 'Детская'], ['surgery', 'Хирургическая'], ['oncology', 'Онкологическая'], ['isolation', 'Изолятор'], ['other', 'Прочая']] },
            { key: 'billing_mode', label: 'Оплата проживания', type: 'select', options: [['daily', 'Посуточно'], ['hourly', 'Почасово']] },
            { key: 'price_per_day', label: 'Цена в сутки, UZS', type: 'number' },
            { key: 'price_per_hour', label: 'Цена в час, UZS', type: 'number' },
        ],
    },
    beds: {
        // `status` is operational (managed on the Ward & beds board via the inpatient
        // RPCs), not config — so it is shown read-only in the list but not editable here.
        table: 'beds', title: 'Койки', icon: 'Bed', embed: 'wards(name)', orderBy: 'code',   // beds has no `name` column — order by `code`
        columns: [{ key: 'code', label: 'Код' }, { key: 'wards', label: 'Палата', embed: true }, { key: 'type', label: 'Тип' }, { key: 'status', label: 'Статус' }],
        fields: [
            { key: 'code', label: 'Код', type: 'text', required: true },
            { key: 'ward_id', label: 'Палата', type: 'fk', fkTable: 'wards', fkLabel: 'name' },
            { key: 'type', label: 'Тип', type: 'select', options: [['standard', 'Обычная'], ['icu', 'Реанимационная'], ['isolation', 'Изоляционная'], ['vip', 'VIP'], ['recovery', 'Послеоперационная'], ['observation', 'Наблюдения']] },
            { key: 'price_per_day', label: 'Своя цена в сутки (0 — как у палаты)', type: 'number' },
            { key: 'price_per_hour', label: 'Своя цена в час (0 — как у палаты)', type: 'number' },
        ],
    },

    // ---- Направления / Referrals -----------------------------------------
    // REFERRAL_SOURCE_PERSON_V1 (mig 058) — a source is normally a PERSON the
    // clinic pays a commission to, so the card carries ФИО in three parts, how to
    // reach them, where they work, and the payout details. The `name` column is
    // still what every consumer displays (визит-мастер «Кто направил», отчёт
    // «Рефералы», подбор услуг) — beforeSave composes it from the ФИО parts, so
    // none of them had to change and non-person rows («Instagram») keep working.
    referral_sources: {
        table: 'referral_sources', title: 'Source list', icon: 'MapPin',
        addTitle: 'Новый источник направления',
        // REFERRAL_SOURCE_FORM_V2 — номер в заголовке правки, а не полем формы:
        // его присваивает триггер (мигр. 121), и поле «присвоится при
        // сохранении» на новой карточке было пустым местом.
        editTitle: (row) => (row && row.code ? trf('Источник направления № {code}', { code: row.code }) : tr('Источник направления')),
        modalWidth: '920px',
        // REFERRAL_SOURCE_FORM_V2 (2026-11-07) — владелец: «Surname, Name, Middle
        // Name, then phone, speciality, region, place of work, then type of
        // payment (cash — no card number, card — card number), then category».
        // Разделы вместо одной сетки «1fr 1fr»: в ней поля шли парами слева
        // направо, «Номер» стоял рядом с «Фамилией», а «Тип оплаты» и «Номер
        // карты» — в разных строках. Поля, не названные ни в одном разделе,
        // редактор дорисовывает в конце — ничего не пропадает молча (modalGroups).
        groups: [
            { title: 'Кто направляет', cols: '1fr 1fr 1fr',
              fields: ['last_name', 'first_name', 'middle_name', 'phone', 'specialty', 'district', 'workplace'] },
            { title: 'Выплата вознаграждения', cols: '1fr 1fr', fields: ['payment_type', 'card_number'] },
            { title: 'Категория и представитель', cols: '1fr 1fr', fields: ['category_id', 'representative_id'] },
            { title: 'Вознаграждение за направления', cols: '1fr 1fr',
              fields: ['reward_mode', 'own_percent', 'own_rates', 'service_rates', 'inpatient_bonus_enabled', 'inpatient_pct', 'inpatient_fixed'] },
        ],
        // REFERRAL_SOURCES_REP_COLUMN_V1 — representative(full_name): имя медпредставителя
        // по representative_id (embed в реестре), в том числе уже уволенного.
        embed: 'referral_source_categories(name), representative(full_name)',
        filterRow: true,   // LOOKUP_COLUMN_FILTERS_V1 — с мигр. 117 здесь ещё и все врачи клиники
        // REFERRALS_CRM_V1 — врачи клиники (doctor_id, строка от триггера) в списке
        // внешних врачей не показываются: у них своя вкладка «Внутренние врачи», а
        // править их источник можно из карточки сотрудника.
        rowFilter: (r) => r.doctor_id == null,

        columns: [
            { key: 'code', label: 'Номер' },
            { key: 'name', label: 'ФИО' },
            { key: 'phone', label: 'Телефон' },
            { key: 'workplace', label: 'Место работы' },
            { key: 'district', label: 'Район' },
            { key: 'specialty', label: 'Специальность' },   // REFERRALS_CRM_V1 — колонка снимка владельца (мигр. 252)
            { key: 'referral_source_categories', label: 'Категория', embed: true },
            // REFERRAL_SOURCES_REP_COLUMN_V1 (владелец, 2026-11-20: «add here who is med
            // rep of doctor») — за кем закреплён врач, прямо в списке, а не только во
            // вкладке «Представители».
            { key: 'representative', label: 'Медпредставитель', embed: true, embedLabel: 'full_name' },
        ],
        // LOOKUP_EXTRA_COLUMNS_V1 (владелец, 2026-11-20: «add here filter at the end to
        // see other information about doctor») — колонки по выбору, кнопка «Колонки» в
        // конце шапки таблицы; выбор помнится на этом компьютере.
        extraColumns: [
            { key: 'payment_type', label: 'Тип оплаты' },
            { key: 'card_number', label: 'Номер карты' },
            { key: 'reward_mode', label: 'Вознаграждение',
              format: (r) => (r.reward_mode === 'own' ? tr('Своя ставка') : r.reward_mode ? tr('По категории') : '') },
            { key: 'own_percent', label: 'Свой процент',
              format: (r) => (r.reward_mode === 'own' && r.own_percent != null ? r.own_percent + '%' : '') },
        ],
        fields: [
            { key: 'last_name',   label: 'Фамилия', type: 'text' },
            { key: 'first_name',  label: 'Имя', type: 'text', required: true },
            { key: 'middle_name', label: 'Отчество', type: 'text' },
            { key: 'phone',       label: 'Телефон', type: 'phone' },
            // REFERRAL_SPECIALTY_SELECT_V1 (владелец, 2026-11-07: «speciality should be
            // dropdown») — тот же закрытый список, что у «Сотрудников» (specialties.js:
            // хранится русское название, показывается на языке экрана). Написание «не из
            // списка» у старой записи остаётся отдельным пунктом с пометкой.
            { key: 'specialty',   label: 'Специальность', type: 'select',
              options: (row) => specialtyOptions(row && row.specialty).filter(([v]) => v !== ''),
              canon: canonicalSpecialty },   // REFERRALS_CRM_V1
            { key: 'district',    label: 'Район', type: 'text' },
            { key: 'workplace',   label: 'Место работы', type: 'text', full: true },   // REFERRAL_SOURCE_FORM_V2 — названия учреждений длинные
            { key: 'payment_type', label: 'Тип оплаты', type: 'select',
              options: [['cash', 'Наличные'], ['card', 'На карту'], ['transfer', 'Перечислением']] },
            // REFERRAL_SOURCE_FORM_V2 — номер карты есть только у выплаты на
            // карту, и тогда без него платить некуда: виден и обязателен
            // вместе. При другом типе beforeSave ниже стирает прежний номер.
            { key: 'card_number', label: 'Номер карты', type: 'text',
              visibleWhen: (v) => v.payment_type === 'card', requiredWhen: (v) => v.payment_type === 'card' },
            // REFERRAL_REP_ON_CREATE_V1 (2026-10-31) — владелец: «when referral
            // doctor creates it should be linked to medical representative … only
            // medical rep can be chosen». Новый врач-источник заводится сразу за
            // медпредставителем; в списке — только действующие сотрудники с ролью
            // «Медпредставитель» (rpc/referrals.js referralsRepresentativeOptions),
            // и сервер ещё раз проверяет роль при закреплении. Колонку пишет не
            // общая запись таблицы (в реестре она только читается), а тот же RPC,
            // что закрепляет врача на вкладке «Представители»: одно правило в
            // одном месте. Обязателен при СОЗДАНИИ; у старых источников без
            // представителя правка остальных полей его не требует.
            { key: 'representative_id', label: 'Медпредставитель', type: 'fk', requiredOnCreate: true,
              optionsRpc: { name: 'referrals_representative_options', list: 'representatives', label: 'full_name' },
              emptyHint: 'Нет сотрудников с ролью «Медпредставитель» — назначьте её в «Настройки → Сотрудники»',
              saveVia: (sourceId, userId) => supabase.rpc('referrals_assign_representative', { source_id: sourceId, user_id: userId }) },
            // REFERRAL_CATEGORY_RATES_V1 (мигр. 120) — НАСТОЯЩАЯ ссылка вместо
            // свободного текста. Текст выбирали потому, что визит-мастер
            // группирует источники по категории, и список подсказок казался
            // достаточным. Достаточным он не был: на категории теперь висит
            // ставка вознаграждения, и три написания одного названия — это уже
            // не три группы в списке, а деньги, которых партнёр не получил.
            // REFERRAL_SOURCE_FORM_V2 — без категории «Внутренние врачи»
            // (is_internal, мигр. 122): внутреннего врача заводит триггер из
            // списка сотрудников, и внешний партнёр в ней — врач, которого
            // кадровый список не знает. Фильтр разрешён в реестре.
            { key: 'category_id', label: 'Категория', type: 'fk',
              fkTable: 'referral_source_categories', fkLabel: 'name', fkFilter: { is_internal: 0 } },
            // Стоит галочка — платим по ставке категории; снята — у источника
            // свои ставки, и категория не читается вовсе.
            { key: 'reward_mode', label: 'Вознаграждение по категории (общая ставка)', type: 'checkbox',
              checkedValue: 'category', uncheckedValue: 'own', default: 'category', full: true },
            { key: 'own_percent', label: 'Свой процент — со всех услуг, кроме перечисленных ниже',
              type: 'number', full: true, visibleWhen: (v) => v.reward_mode === 'own' },
            // RATES_MODE_TYPED_V1 — в режиме своих ставок пустая группа — «Свой
            // процент», а не стандарт категории (категория не читается вовсе).
            // У КАТЕГОРИИ ниже «пусто — стандартный процент» верно и остаётся.
            { key: 'own_rates',   label: 'Свои ставки по группам услуг', type: 'group_rates',
              hint: 'Пусто — действует «Свой процент» выше (если и он пуст — 0 %); ставка категории в этом режиме не применяется. Заполненная строка его перекрывает: % — доля от стоимости услуги, сум — фиксированная сумма за услугу.',
              ratePlaceholder: 'как «Свой процент»',   // RATES_MODE_TYPED_V1 — пустое поле: «Свой процент», не стандарт
              visibleWhen: (v) => v.reward_mode === 'own' },
            // REFERRAL_SERVICE_RATES_V1 (мигр. 282) — особые ставки за ОТДЕЛЬНЫЕ
            // услуги. Владелец (2026-11-07): «за некоторые услуги платим больше
            // общего». Действуют в любом режиме — поверх категории и поверх
            // своих групп (shared/referral-reward.js), поэтому видны всегда.
            { key: 'service_rates', label: 'Особые ставки по отдельным услугам', type: 'service_rates', full: true,
              hint: 'Действуют при любом режиме — и «по категории», и со своими ставками — и перекрывают ставку группы и общий процент. Пусто — особых ставок нет.' },
            // INPATIENT_BONUS_V1 (мигр. 155) — стационарное вознаграждение
            // партнёра. Выключено — за стационар не платится НИЧЕГО: обычные
            // ставки групп к счёту госпитализации не применяются. Источник,
            // связанный с сотрудником, по этой карточке за стационар не платит —
            // сотруднику платит вкладка «Стационар» его карточки (reports.js).
            { key: 'inpatient_bonus_enabled', label: 'Вознаграждение за стационар', type: 'checkbox',
              checkedValue: 1, uncheckedValue: 0, default: 0, full: true },
            { key: 'inpatient_pct', label: 'За стационар: % от оплаченного счёта (услуги и койко-дни, без медикаментов)',
              type: 'number', visibleWhen: (v) => v.inpatient_bonus_enabled === 1 },
            { key: 'inpatient_fixed', label: 'За стационар: фиксированная сумма за госпитализацию',
              type: 'number', visibleWhen: (v) => v.inpatient_bonus_enabled === 1 },
        ],
        // `name` — производная колонка: её не показываем, но она NOT NULL и
        // остаётся тем, что видят все остальные экраны.
        beforeSave(payload, { isEdit, row } = {}) {
            // REFERRAL_SOURCE_FORM_V2 — номер карты живёт только у выплаты на
            // карту: сменили тип — прежний номер стирается, а не лежит молча
            // у партнёра, которому теперь платят наличными.
            // REFERRAL_FORM_NO_MONEY_EDIT_V1 (3.22.0, ревью) — стирается, только
            // когда тип оплаты ПРИСЛАН. Роли без «Цен и процентов» поля типа
            // оплаты в окне нет, и null в card_number сервер отклонял 403 — она
            // не могла сохранить ни одной правки; «—» в типе тоже не шлёт ничего,
            // и прежний тип в базе остаётся, а с ним и номер.
            if (payload.payment_type !== 'card') {
                if (isEdit && Object.prototype.hasOwnProperty.call(payload, 'payment_type')) payload.card_number = null;
                else delete payload.card_number;
            }
            const full = [payload.last_name, payload.first_name, payload.middle_name]
                .map(v => (v || '').trim()).filter(Boolean).join(' ');
            // REFERRALS_CRM_V1 — строка, пришедшая импортом, несёт ФИО одной колонкой
            // name и пустые части: правка такой строки без частей оставляет имя как есть.
            if (!full) {
                if (isEdit && row && row.name) { payload.name = row.name; return; }
                return 'Укажите хотя бы имя источника.';
            }
            payload.name = full;
        },
    },
    // REFERRAL_CATEGORY_RATES_V1 (мигр. 120) — категория несёт СТАНДАРТНУЮ
    // ставку: процент со всего плюс строки по группам услуг, которые его
    // перекрывают. Раньше это делала отдельная плитка «Реферальное
    // вознаграждение»: правило вознаграждения, названное точно так же, как
    // категория, и найденное отчётом сравнением строк. Опечатка в названии
    // молча означала 0%. Плитки больше нет — миграция перенесла каждое активное
    // правило на категорию или источник, чьё имя оно повторяло.
    referral_source_categories: {
        table: 'referral_source_categories', title: 'Source categories', icon: 'Folder',
        modalWidth: '920px',
        columns: [
            { key: 'name', label: 'Название' },
            { key: 'standard_percent', label: 'Стандартный %' },
        ],
        fields: [
            { key: 'name', label: 'Category name', type: 'text', required: true },
            { key: 'standard_percent', label: 'Стандартный процент — со всех услуг, кроме перечисленных ниже',
              type: 'number', full: true },
            { key: 'rates', label: 'Ставки по группам услуг', type: 'group_rates',
              hint: 'Пусто — действует стандартный процент сверху. Заполненная строка его перекрывает: % — доля от стоимости услуги, сум — фиксированная сумма за услугу.' },
        ],
    },

    // ---- Зарплата врача / Doctor salary ----------------------------------
    doctor_rates: {
        table: 'doctor_rates', title: 'Doctor rates', icon: 'Coins',
        embed: 'users(full_name), services(name)', orderBy: 'id',   // doctor_rates has no `name` column
        columns: [
            { key: 'users', label: 'Doctor', embed: true, embedLabel: 'full_name' },
            { key: 'services', label: 'Service', embed: true },
            { key: 'percent', label: 'Скидка, %' },
        ],
        fields: [
            { key: 'doctor_id', label: 'Doctor', type: 'fk', fkTable: 'users', fkLabel: 'full_name', fkActiveCol: 'is_active', fkFilter: { role: 'doctor' }, required: true },
            { key: 'service_id', label: 'Service', type: 'fk', fkTable: 'services', fkLabel: 'name', required: true },
            { key: 'percent', label: 'Doctor % of service price', type: 'number' },
        ],
    },
};

// Render a table cell, treating 0 as a real value (not "empty").
function fmtCell(v) {
    if (v === 0) return '0';
    return (v === null || v === undefined || v === '') ? '—' : String(v);
}

// ENUM_LABELS_V1 — a select's options as [storedValue, humanLabel] pairs.
// Older entries were bare strings used as BOTH, which is how «insurance» and
// «gift_card» ended up in front of a registrar. Bare strings still work (they
// become their own label) so a config can be migrated one list at a time.
// REFERRAL_SPECIALTY_SELECT_V1 — options может быть функцией записи: список,
// в который должно попасть ТЕКУЩЕЕ значение строки, даже если его в общем списке
// нет (специальность, введённая до списка), — иначе открытие карточки молча
// «стирало» бы его при следующем сохранении.
function optionPairs(f, row = null) {
    const list = typeof f.options === 'function' ? (f.options(row) || []) : (f.options || []);
    return list.map(o => (Array.isArray(o) ? o : [o, o]));
}

// DISCOUNT_RULES_V1 — «с 01.09 по 30.09» / «бессрочно» / «услуг: 3» / «на весь счёт».
function ruDate(iso) {
    const s = String(iso || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4) : '';
}
// CASHBACK_BY_GROUP_V1 — группа правила кэшбэка; пусто — «для всех».
export function cashbackGroupText(row) {
    const g = row && row.patient_categories && row.patient_categories.name;
    return g ? String(g) : tr('для всех');
}
// CASHBACK_LIMIT_V1 — ограничение траты кэшбэка в списке правил; пусто или 0 — его нет.
export function cashbackSpendText(v, fmt) {
    return Number(v) > 0 ? fmt(Number(v)) : tr('без ограничения');
}
// CARD_SALE_V1 — «CARD-A-26-00001» у проданной в кассе карты, «без оплаты» —
// у заведённой в настройках; у промокода — прочерк.
export function cardSaleText(row) {
    if (!row || !['gift_card', 'certificate'].includes(row.kind)) return '—';
    return row.sale_number ? String(row.sale_number) : tr('без оплаты');
}
// CARD_BALANCE_V1 — «120 000 из 300 000» у карты и сертификата; у промокода —
// прочерк (остатка у скидки нет); исчерпанная карта называется словом.
export function cardRemainingText(row) {
    if (!row || !['gift_card', 'certificate'].includes(row.kind)) return '—';
    const rem = Math.max(0, Number(row.remaining != null ? row.remaining : row.amount) || 0);
    if (rem <= 0) return tr('исчерпана');
    return trf('{rem} из {amount}', { rem: rem.toLocaleString('ru-RU'), amount: (Number(row.amount) || 0).toLocaleString('ru-RU') });
}
export function discountValidityText(row) {
    const from = ruDate(row && row.valid_from), to = ruDate(row && row.valid_until);
    if (from && to) return trf('с {from} по {to}', { from, to });
    if (to) return trf('по {to}', { to });
    if (from) return trf('с {from}', { from });
    return tr('бессрочно');
}
// PACKAGES_V1 — «действует до 30.09.2026» / «истёк 31.08.2026» / «ещё не начался — с …».
export function packageValidityText(row) {
    const [text, params] = packageValidityParts(row);
    return trf(text, params);
}
// SERVICES_PACKAGES_V1 — проверка формы пакета — shared/package-price.js
// packageProblem (одна с сервером); прежняя packageFormProblem ушла с общим редактором.
export function discountScopeText(row) {
    const ids = Array.isArray(row && row.service_ids) ? row.service_ids : [];
    return ids.length ? trf('услуг: {n}', { n: ids.length }) : tr('на весь счёт');
}

// The label for a stored enum value, for the LIST view — without this the table
// would keep printing the raw value while the editor showed the translated one.
function enumLabel(cfg, key, value) {
    const f = (cfg.fields || []).find(x => x.key === key && x.type === 'select');
    if (!f) return value;
    const hit = optionPairs(f).find(([val]) => val === value);
    return hit ? hit[1] : value;
}

// Конфигурация справочника — для тестов формы (__tests__/settings-hub-referral-form.test.mjs).
export function lookupConfig(key) { return LOOKUP_CONFIG[key]; }

// REFERRAL_SOURCE_FORM_V2 — тело окна РАЗДЕЛАМИ (cfg.groups: заголовок,
// колонки, ключи полей) стилями .mg-section / .mg-grid карточек сотрудника и
// пациента. Поле, не названное ни в одном разделе, не пропадает: хвост
// дорисовывается последним разделом без заголовка; раздел, все поля которого
// сняты правами (ревью I2 — деньги только администратору), не рисуется.
// `tail` — «Активен» на правке. Экспорт — для теста.
export function modalGroups(cfg, fields, fieldEls, tail) {
    const byKey = new Map(fields.map((f, i) => [f.key, fieldEls[i]]));
    const used = new Set();
    const body = h('div', { class: 'modal-body' });
    for (const g of cfg.groups) {
        const els = (g.fields || []).map((k) => { used.add(k); return byKey.get(k); }).filter(Boolean);
        if (!els.length) continue;
        body.appendChild(h('div', { class: 'mg-section' },
            h('h3', null, g.title),
            h('div', { class: 'mg-grid', style: { gridTemplateColumns: g.cols || '1fr 1fr', gap: '0 14px' } }, ...els)));
    }
    const rest = fields.filter((f) => !used.has(f.key)).map((f) => byKey.get(f.key)).filter(Boolean);
    if (rest.length || tail) {
        body.appendChild(h('div', { class: 'mg-section' },
            h('div', { class: 'mg-grid', style: { gridTemplateColumns: '1fr 1fr', gap: '0 14px' } }, ...rest, tail)));
    }
    return body;
}

// REFERRAL_SERVICE_RATES_V1 (мигр. 282) — «строка на ОТДЕЛЬНУЮ услугу»: особая
// ставка источника за неё. Владелец (2026-11-07): «за некоторые услуги платим
// больше общего». Ставки по группам (groupRatesControl ниже) для этого слишком
// крупны. Та же пара «число + единица», то же правило «пустая строка — записи
// нет». Действует в любом режиме (shared/referral-reward.js).
//
// Выбор услуги сразу добавляет строку (без отдельной кнопки) и ставит курсор
// в ставку. Строки живут в массиве, а не читаются из DOM при сохранении:
// «что показано — то и сохранено», и поддельному DOM тестов не нужен
// querySelectorAll. Запись без service_id таблица не показывает и переносит
// как была (ревью M6). Экспорт — для теста.
export function serviceRatesControl(initialRaw, hint) {
    let initial = [];
    try {
        initial = Array.isArray(initialRaw) ? initialRaw
            : (typeof initialRaw === 'string' && initialRaw.trim() ? JSON.parse(initialRaw) : []);
    } catch { initial = []; }
    if (!Array.isArray(initial)) initial = [];
    const known = (e) => e && e.service_id != null && Number.isFinite(Number(e.service_id));
    const hidden = initial.filter((e) => !known(e));
    const rows = [];        // { serviceId, input, unit }
    let services = [];      // активные услуги { id, name, type }

    const tbody = h('tbody');
    const pick = h('select', { 'data-service-pick': '' }, h('option', { value: '' }, 'Выберите услугу…'));

    function paint() {
        clear(tbody);
        if (!rows.length) {
            tbody.appendChild(h('tr', null, h('td', { colspan: '3', class: 'muted', style: { fontSize: '12.5px' } },
                'Особых ставок нет — ставка по общему правилу.')));
            return;
        }
        const byId = new Map(services.map((s) => [Number(s.id), s]));
        for (const r of rows) {
            const s = byId.get(r.serviceId);
            const g = s ? referralGroupOf(s.type) : null;
            const removeBtn = h('button', { class: 'btn btn-sm btn-ghost', type: 'button', title: 'Убрать', 'aria-label': 'Убрать',
                'data-rate-remove': String(r.serviceId),
                onclick: () => { rows.splice(rows.indexOf(r), 1); paint(); } }, '×');
            tbody.appendChild(h('tr', null,
                h('td', null, s ? (s.name || '') : trf('Услуга № {id} (не найдена)', { id: r.serviceId }),
                    g ? h('span', { class: 'muted', style: { fontSize: '12.5px', marginLeft: '6px' } }, tr(TYPE_TO_GROUP_NAME[g])) : null),   // 12.5 — пол шкалы (type-scale.test.mjs)
                h('td', null, h('div', { class: 'rate-cell' }, r.input, r.unit)),
                h('td', { style: { width: '36px', textAlign: 'right' } }, removeBtn)));
        }
    }
    function addRow(serviceId, cur) {
        const existing = rows.find((r) => r.serviceId === serviceId);
        if (existing) return existing;
        const r = {
            serviceId,
            input: h('input', { type: 'number', min: '0', step: '0.01', 'data-rate-service': String(serviceId),
                value: cur && Number.isFinite(Number(cur.value)) ? String(cur.value) : '', placeholder: '0' }),
            unit: h('select', { 'data-rate-unit-service': String(serviceId) },
                h('option', { value: 'pct', selected: !cur || cur.unit !== 'fix' }, '%'),
                h('option', { value: 'fix', selected: !!(cur && cur.unit === 'fix') }, 'сум')),
        };
        // Значение ставится и свойством: .value читает сохранение, а атрибут
        // selected у <option> — только браузер.
        r.unit.value = cur && cur.unit === 'fix' ? 'fix' : 'pct';
        // REFERRAL_RATE_CAP_V1 (3.22.0, ревью) — у процента верхняя граница поля 100,
        // у суммы её нет; саму ошибку называет problem ниже, и «Сохранить» её не пропускает.
        const capInput = () => {
            if (r.unit.value !== 'fix') r.input.setAttribute('max', '100');
            else if (typeof r.input.removeAttribute === 'function') r.input.removeAttribute('max');
        };
        r.unit.addEventListener('change', capInput);
        capInput();
        rows.push(r);
        return r;
    }
    for (const e of initial) if (known(e)) addRow(Number(e.service_id), e);
    pick.addEventListener('change', () => {
        const id = Number(pick.value);
        if (!pick.value || !Number.isFinite(id)) return;
        const r = addRow(id, null);
        pick.value = '';
        paint();
        r.input.focus();
    });

    const wrap = h('div', { style: { display: 'block' } },
        h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 8px' } }, hint),
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Услуга'),
                h('th', { style: { textAlign: 'right', width: '240px' } }, 'Ставка'),
                h('th', { style: { width: '36px' } }, ''))),
            tbody),
        h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', marginTop: '8px' } },
            h('span', { class: 'muted', style: { fontSize: '12.5px', whiteSpace: 'nowrap' } }, 'Добавить услугу'),
            h('div', { style: { flex: '1', minWidth: '0', maxWidth: '420px' } }, searchableSelect(pick, { placeholder: 'Поиск услуги…' }))));

    // load() — список активных услуг. `services` в аргументе — для теста (без сети).
    wrap.load = async ({ services: given } = {}) => {
        if (Array.isArray(given)) services = given;
        else {
            try {
                const { data, error } = await supabase.from('services').select('id,name,type').eq('active', 1).order('name');
                services = error ? [] : (data || []);
            } catch { services = []; }
        }
        clear(pick);
        pick.appendChild(h('option', { value: '' }, 'Выберите услугу…'));
        for (const s of services) pick.appendChild(h('option', { value: String(s.id) }, s.name || ''));
        paint();
    };
    paint();

    // save() читает поле обобщённо через .value — как у ставок групп.
    Object.defineProperty(wrap, 'value', {
        get() {
            const out = hidden.slice();
            for (const r of rows) {
                const raw = String(r.input.value == null ? '' : r.input.value).trim();
                if (raw === '') continue;              // пусто — записи нет
                const value = Number(raw);
                if (!Number.isFinite(value) || value < 0) continue;
                out.push({ service_id: r.serviceId, unit: r.unit.value === 'fix' ? 'fix' : 'pct', value });
            }
            return out;
        },
    });
    // REFERRAL_RATE_CAP_V1 (3.22.0, ревью) — первая ошибка показанных строк (процент вне
    // 0…100, отрицательная сумма) или null: то же правило, что у сервера
    // (shared/referral-reward.js). Прежде «250» вместо «25» сохранялось молча.
    Object.defineProperty(wrap, 'problem', {
        get() {
            for (const r of rows) {
                const p = serviceRateEntryProblem(r.unit.value === 'fix' ? 'fix' : 'pct', String(r.input.value == null ? '' : r.input.value).trim());
                if (p) return p;
            }
            return null;
        },
    });
    return wrap;
}

// REFERRAL_CATEGORY_RATES_V1 — «строка на группу услуг»: число плюс единица.
// Пустая строка записи НЕ создаёт — тогда действует процент уровнем выше;
// заполненная его перекрывает. Явный ноль — это тоже ставка («за эту группу не
// платим»), и он перекрывает процент так же, как любая другая.
//
// Единица у каждой строки своя: % — доля от стоимости услуги, сум —
// фиксированная сумма ЗА УСЛУГУ (умножается на количество в отчёте).
// Экспорт — для теста (__tests__/settings-hub-groups.test.mjs).
export function groupRatesControl(initialRaw, hint) {
    let initial = [];
    try {
        initial = Array.isArray(initialRaw) ? initialRaw
            : (typeof initialRaw === 'string' && initialRaw.trim() ? JSON.parse(initialRaw) : []);
    } catch { initial = []; }
    if (!Array.isArray(initial)) initial = [];
    // GROUPS_FIVE_REFERRAL_V1 (мигр. 153) — строки таблицы — ПЯТЬ групп
    // (services.type), а не записи справочника «Типы услуг»: там их было шесть,
    // одна без единой услуги, и они назывались «группами» вопреки словарю
    // владельца. Список фиксирован — грузить нечего.
    const byGroup = new Map();
    for (const e of initial) {
        const g = e && referralGroupOf(e.group);
        if (g && !byGroup.has(g)) byGroup.set(g, e);
    }
    // Записи, которые таблица не показывает (без группы из пяти), сохраняются
    // как были — редактор правит только то, что видно (ревью M6).
    const hidden = initial.filter(e => !(e && referralGroupOf(e.group)));

    const tbody = h('tbody');
    const wrap = h('div', { style: { display: 'block' } },
        h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 8px' } }, hint),
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Группа услуг'),
                h('th', { style: { textAlign: 'right', width: '240px' } }, 'Ставка'))),
            tbody));

    // load() остаётся: форма передаёт сюда подсказку пустого поля.
    wrap.load = async ({ placeholder } = {}) => {
        clear(tbody);
        for (const g of REFERRAL_GROUPS) {
            const cur = byGroup.get(g);
            const val = cur && Number.isFinite(Number(cur.value)) ? String(cur.value) : '';
            const unit = cur && cur.unit === 'fix' ? 'fix' : 'pct';
            tbody.appendChild(h('tr', null,
                h('td', null, tr(TYPE_TO_GROUP_NAME[g])),
                h('td', null, h('div', { class: 'rate-cell' },
                    h('input', {
                        type: 'number', min: '0', step: '0.01', 'data-rate-group': g,
                        value: val, placeholder: placeholder || '',
                    }),
                    h('select', { 'data-rate-unit': g },
                        h('option', { value: 'pct', selected: unit === 'pct' }, '%'),
                        h('option', { value: 'fix', selected: unit === 'fix' }, 'сум'))))));
        }
    };

    // save() читает поле обобщённо через .value — новый тип ему знать не нужно.
    Object.defineProperty(wrap, 'value', {
        get() {
            const out = hidden.slice();
            for (const inp of tbody.querySelectorAll('input[data-rate-group]')) {
                const raw = inp.value.trim();
                if (raw === '') continue;              // пусто — записи нет
                const value = Number(raw);
                if (!Number.isFinite(value) || value < 0) continue;
                const sel = tbody.querySelector('select[data-rate-unit="' + inp.dataset.rateGroup + '"]');
                out.push({ group: inp.dataset.rateGroup, unit: sel && sel.value === 'fix' ? 'fix' : 'pct', value });
            }
            return out;
        },
    });
    return wrap;
}

async function renderEditor(container, key) {
    const cfg = LOOKUP_CONFIG[key];
    if (!cfg) { backToHub(); return; }   // unknown section — safety net, never happens from the hub UI

    const tbody = h('tbody');
    // CLINIC_API_STEP7_V1 — пустой список — русским шаблоном, а не собранной
    // английской фразой с русским названием («No ключи api yet…»).
    const emptyEl = h('div', { class: 'empty', style: { display: 'none' } },
        trf('В разделе «{title}» пока пусто. Нажмите «Добавить», чтобы завести первую запись.', { title: tr(cfg.title) }));

    // LOOKUP_COLUMN_FILTERS_V1 — строка отбора под шапкой, по полю на колонку.
    //
    // Появилась, когда в списке источников направления стало 23 строки: с
    // мигр. 122 каждый врач клиники — тоже источник, и найти среди них одного
    // внешнего партнёра глазами уже нельзя.
    //
    // Отбор КЛИЕНТСКИЙ, по уже загруженным строкам: список и так приезжает
    // целиком (limit 500), и ходить на сервер за каждой набранной буквой значило
    // бы 500 запросов там, где хватает одного. Если справочник когда-нибудь
    // упрётся в этот предел, отбор придётся унести на сервер — и тогда об этом
    // скажет сам предел, а не тихо неполный список.
    //
    // Включается конфигурацией (`filterRow: true`), а не всем подряд: в
    // справочнике из трёх строк строка отбора — лишний шум.
    const filterInputs = new Map();   // column key (или '__active') -> control
    let allRows = [];

    // Текст, по которому колонка ищется. ВАЖНО: это то же самое, что видно в
    // ячейке (подпись перечисления, название по ссылке) — иначе отбор шёл бы по
    // тому, чего на экране нет, и «ничего не нашлось» выглядело бы поломкой.
    function cellText(row, c) {
        if (typeof c.format === 'function') return c.format(row);
        const v = c.embed ? (row[c.key] ? row[c.key][c.embedLabel || 'name'] : null)
                          : enumLabel(cfg, c.key, row[c.key]);
        return v === 0 ? '0' : (v == null ? '' : String(v));
    }

    // toLowerCase(), а не встроенный в базу lower(): здесь JS, и он складывает
    // регистр кириллицы (то же соображение, что у lower_uni в db/connection.js).
    const norm = (s) => String(s == null ? '' : s).toLowerCase().trim();

    function visibleRows() {
        const active = filterInputs.get('__active');
        const wantActive = active ? active.value : '';
        return allRows.filter((row) => {
            if (wantActive === 'yes' && !row.active) return false;
            if (wantActive === 'no' && row.active) return false;
            for (const c of shownColumns()) {
                const q = norm(filterInputs.get(c.key)?.value);
                if (q && !norm(cellText(row, c)).includes(q)) return false;
            }
            return true;
        });
    }

    // LOOKUP_EXTRA_COLUMNS_V1 — колонки по выбору (cfg.extraColumns). Видимые
    // колонки = обязательные + отмеченные; выбор хранится на этом компьютере
    // (localStorage, в обёртке: в приватном окне его может не быть).
    const extraDefs = Array.isArray(cfg.extraColumns) ? cfg.extraColumns : [];
    const extraStoreKey = 'lookup.extraCols.' + key;
    const extraCols = new Set();
    try {
        const saved = JSON.parse(localStorage.getItem(extraStoreKey) || '[]');
        if (Array.isArray(saved)) for (const k of saved) if (extraDefs.some(c => c.key === k)) extraCols.add(k);
    } catch { /* нет хранилища — показываем без дополнительных колонок */ }
    const shownColumns = () => [...cfg.columns, ...extraDefs.filter(c => extraCols.has(c.key))];
    const colCount = () => shownColumns().length + 1 + (extraDefs.length ? 1 : 0);

    function filterRowEl() {
        // Набранный отбор переживает перерисовку шапки (смену колонок).
        const prev = new Map([...filterInputs].map(([k, el]) => [k, el.value]));
        filterInputs.clear();
        const onInput = () => paintRows(visibleRows());
        const cell = (k, control) => {
            if (prev.has(k)) control.value = prev.get(k);
            filterInputs.set(k, control);
            return h('td', { class: 'tbl-filter' }, control);
        };
        return h('tr', { class: 'tbl-filter-row' },
            ...shownColumns().map(c => cell(c.key,
                h('input', { type: 'text', placeholder: tr('Отбор…'), oninput: onInput }))),
            cell('__active', h('select', { onchange: onInput },
                h('option', { value: '' }, tr('Все')),
                h('option', { value: 'yes' }, tr('Только активные')),
                h('option', { value: 'no' }, tr('Только неактивные')))),
            extraDefs.length ? h('td', { class: 'tbl-filter' }) : null,
        );
    }

    let colsPanel = null;
    const colsBadge = h('span', { class: 'lk-cols-badge', style: { display: 'none', marginLeft: '4px', fontWeight: 700, color: 'var(--primary-600)' } });
    function paintColsBadge() {
        colsBadge.style.display = extraCols.size ? '' : 'none';
        colsBadge.textContent = '+' + extraCols.size;
    }
    function buildColsPanel() {
        const boxes = extraDefs.map((c) => h('label', { class: 'row', style: { gap: '6px', cursor: 'pointer' } },
            h('input', { type: 'checkbox', 'data-lookup-col': c.key, checked: extraCols.has(c.key),
                onchange: (e) => {
                    if (e.currentTarget.checked) extraCols.add(c.key); else extraCols.delete(c.key);
                    try { localStorage.setItem(extraStoreKey, JSON.stringify([...extraCols])); } catch { /* не запомнится — не страшно */ }
                    paintColsBadge();
                    paintHead();
                    paintRows(visibleRows());
                } }),
            h('span', null, c.label)));
        return h('div', { class: 'lk-cols-panel', style: { display: 'none', alignItems: 'center', gap: '14px', flexWrap: 'wrap',
            padding: '10px 20px', background: 'var(--ink-50)', borderBottom: '1px solid var(--ink-100)', fontSize: '13.5px' } },
            h('span', { class: 'cell-strong' }, 'Показать колонки:'), ...boxes);
    }
    function headRowEl() {
        return h('tr', null,
            ...shownColumns().map(c => h('th', null, c.label)),
            h('th', null, 'Active'),
            extraDefs.length ? h('th', { style: { width: '1%', whiteSpace: 'nowrap', textAlign: 'right' } },
                h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-act': 'lookup-columns',
                    title: tr('Показать другие сведения'),
                    onclick: () => { if (colsPanel) colsPanel.style.display = colsPanel.style.display === 'none' ? 'flex' : 'none'; } },
                    Icon('Grid', { size: 14 }), ' ', 'Колонки', colsBadge)) : null,
        );
    }
    const thead = h('thead');
    function paintHead() {
        clear(thead);
        thead.appendChild(headRowEl());
        if (cfg.filterRow) thead.appendChild(filterRowEl());
    }

    const anyFilterSet = () => [...filterInputs.values()].some(el => (el.value || '') !== '');

    // ROLE_REPORTS_SETTINGS_V1 — ниже «Изменения» справочник только читают:
    // ни «Добавить», ни окна правки (сервер всё равно не сохранит).
    const readOnly = !!state.readOnly;
    const grantCols = readOnly ? null : settingsGrantColumns(cfg.table);   // ревью I2 — деньги только администратору
    // ADMIN_ROWS_GRANTABLE_V1 — справочник, в который по праву можно только
    // править, но не заводить (ключи API: создаёт администратор).
    const noInsert = !readOnly && !!cfg.adminInsertOnly && hasRestriction() && !actorIsAdmin();
    const addBtn = readOnly
        ? h('span', { class: 'muted', style: { fontSize: '12.5px' } }, Icon('Lock', { size: 14 }), ' ', tr('Только просмотр'))
        : noInsert
            ? h('span', { class: 'muted', style: { fontSize: '12.5px' } }, Icon('Lock', { size: 14 }), ' ', tr(cfg.adminInsertOnly))
            : h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => openRowModal(null) },
                Icon('Plus', { size: 14 }), ' Add');

    // BRANCH_PROFILE_V1 — слот карточки связи зданий жил здесь только для
    // «Филиалов»; он переехал в их экран (branches-editor.js) с тем же правилом
    // ROLE_REPORTS_SETTINGS_V1: только полному доступу.

    container.appendChild(h('div', { class: 'fade-in' },
        // APPBAR_BACK_V1 — это возврат ВНУТРИ раздела (из справочника к плиткам),
        // а не к другому экрану, поэтому кнопка остаётся здесь. Была
        // по-английски посреди русского экрана — теперь на языке интерфейса.
        state.embedded ? null : h('button', { class: 'btn btn-outline btn-sm', type: 'button', style: { marginBottom: '14px' }, onclick: backToHub },   // REFERRALS_CRM_V1 — внутри чужого экрана возврата к плиткам нет
            Icon('ChevronLeft', { size: 14 }), ' ', tr('К плиткам настроек')),
        // REFERRALS_CRM_V1 — внутри чужого экрана своего имени у справочника нет: оболочка
        // поднимает первый h1 в верхнюю строку, и вкладка «Активность» показывала бы
        // имя соседней вкладки «Категории источников».
        state.embedded ? null : h('div', { class: 'page-head' },
            h('div', null, h('h1', { class: 'page-title' }, cfg.title)),
        ),
        // CASHBACK_BY_GROUP_V1 / CARD_SALE_V1 — пояснение справочника одной
        // строкой над таблицей (как работает правило), если оно задано.
        cfg.intro ? h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 12px' } }, tr(cfg.intro)) : null,
        h('div', { class: 'card' },
            h('div', { class: 'card-header' },
                h('h3', null, Icon(cfg.icon, { size: 16 }), ' ', cfg.title),
                grantCols ? h('span', { class: 'muted', style: { fontSize: '12.5px' } }, tr(cfg.grantHint || 'Цены и проценты меняет роль с правом «Цены и проценты».')) : null,
                ...(Array.isArray(state.extraActions) ? state.extraActions : []),   // REFERRALS_CRM_V1 — кнопки хозяина вкладки (Шаблон / Импорт / Экспорт)
                addBtn,
            ),
            extraDefs.length ? (colsPanel = buildColsPanel()) : null,
            h('table', { class: 'tbl' }, thead, tbody),
            emptyEl,
        ),
    ));


    paintHead();
    paintColsBadge();
    await load();

    // REFERRAL_EDIT_FROM_REPS_V1 — открыть карточку ОДНОЙ строки снаружи.
    // Владелец (2026-11-07): номер и способ выплаты внешнего врача меняются, а во
    // «Представителях» карточки не было — только «Подробнее» и «Печать». Чужой
    // экран зовёт ту же форму, что и щелчок по строке (openRowModal), а не свою
    // копию: две формы одного справочника разошлись бы с первой же правкой.
    // Возвращает false, если строки нет (не загрузилась, отфильтрована
    // rowFilter) или справочник только для чтения.
    container.openLookupRow = (id) => {
        if (readOnly) return false;
        const row = allRows.find((r) => String(r.id) === String(id));
        if (!row) return false;
        openRowModal(row);
        return true;
    };

    async function load() {
        clear(tbody);
        tbody.appendChild(h('tr', null,
            h('td', { colspan: String(colCount()), style: { textAlign: 'center', padding: '24px', color: 'var(--ink-500)', fontSize: '12.5px' } }, 'Loading…')));
        emptyEl.style.display = 'none';
        try {
            const cols = cfg.embed ? '*, ' + cfg.embed : '*';
            const { data, error } = await supabase.from(cfg.table).select(cols).order(cfg.orderBy || 'name').limit(500);
            if (error) { toast(`Failed to load ${cfg.title.toLowerCase()}: ` + (error.message || error), 'fail'); allRows = []; paintRows([]); return; }
            allRows = cfg.rowFilter ? (data || []).filter(cfg.rowFilter) : (data || []);   // REFERRALS_CRM_V1 — rowFilter
            paintRows(visibleRows());
        } catch (e) {
            toast(`Failed to load ${cfg.title.toLowerCase()}: ` + (e && e.message || e), 'fail');
            allRows = [];
            paintRows([]);
        }
    }

    function paintRows(rows) {
        clear(tbody);
        if (!rows || rows.length === 0) {
            // LOOKUP_COLUMN_FILTERS_V1 — «отбор ничего не нашёл» и «ничего не
            // заведено» это РАЗНЫЕ факты, и одна фраза на оба отправила бы
            // заводить запись, которая уже есть и просто отфильтрована.
            if (anyFilterSet()) {
                emptyEl.style.display = 'none';
                tbody.appendChild(h('tr', null, h('td', {
                    colspan: String(colCount()),
                    style: { textAlign: 'center', padding: '24px', color: 'var(--ink-500)', fontSize: '12.5px' },
                }, trf('Под отбор не попала ни одна строка из {n}.', { n: allRows.length }))));
            } else {
                emptyEl.style.display = '';
            }
            return;
        }
        emptyEl.style.display = 'none';
        for (const row of rows) tbody.appendChild(rowEl(row));
    }

    function rowEl(row) {
        const inactive = !row.active;
        return h('tr', {
            class: readOnly ? null : 'row-click',
            style: { cursor: readOnly ? 'default' : 'pointer', opacity: inactive ? '0.55' : '' },
            onclick: readOnly ? null : () => openRowModal(row),
        },
            // PACKAGES_V1 — колонка с format показывает то же, по чему её ищет
            // отбор (cellText): у «Скидок пациентов» срок и услуги до сих пор
            // печатались сырыми значениями.
            ...shownColumns().map(c => h('td', null,
                typeof c.format === 'function' ? fmtCell(c.format(row))
                : c.embed ? fmtCell(row[c.key] ? row[c.key][c.embedLabel || 'name'] : null)
                        : fmtCell(enumLabel(cfg, c.key, row[c.key])))),
            h('td', null, Tag(row.active ? 'Yes' : 'No', { kind: row.active ? 'ok' : '', dot: true })),
            extraDefs.length ? h('td') : null,
        );
    }

    // -------------------------------------------------------------------
    // ADD / EDIT MODAL — shared across all tables, built from cfg.fields.
    // -------------------------------------------------------------------
    function openRowModal(row) {
        // ROLE_REPORTS_SETTINGS_V1 (ревью I2) — не администратору форма не
        // показывает цен и процентов: их пишет только администратор, и сервер
        // отказал бы всей записи (db/write-grant.js).
        const fields = grantCols ? cfg.fields.filter(f => grantCols.includes(f.key)) : cfg.fields;
        const isEdit = !!row;
        // DISCOUNT_RATES_NEW_FORM_V1 (3.22.0, владелец 2026-11-08) — пустой выбор ссылки был
        // английским «— none —» посреди русского окна (снимок «Скидки и сертификаты»). Теперь —
        // на языке экрана; поле, у которого пусто значит «для всех», называет это само (noneLabel).
        const fkNoneLabel = (f) => tr(f.noneLabel || '— не выбрано —');
        const overlay = h('div', { class: 'modal' });
        const close = () => overlay.remove();
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

        const controls = {};   // field key -> input/select element
        const fkFields = [];   // fk fields whose <select> options load async, after mount
        const suggestFields = [];   // SUGGEST_FIELD_V1 — datalists filled after mount
        const rateFields = [];      // REFERRAL_CATEGORY_RATES_V1 — таблицы ставок, тоже после монтирования
        const conditional = [];     // CONDITIONAL_FIELDS_V1 — поля с visibleWhen
        const fieldEls = fields.map(f => {
            let control;
            if (f.type === 'select') {
                // ENUM_LABELS_V1 — options are [storedValue, humanLabel]. The
                // value that reaches the DB is unchanged; only what the user
                // reads is different, and h() runs the label through tr(), so
                // the same list serves ru / en / uz.
                control = h('select', null,
                    !f.required ? h('option', { value: '' }, '—') : null,
                    ...optionPairs(f, row).map(([val, label]) =>
                        // REFERRAL_SPECIALTY_SELECT_V1 — canon приводит прежнее написание
                        // («ЛОР») к значению списка, чтобы оно и было выбрано.
                        h('option', { value: val, selected: !!(row && (f.canon ? f.canon(row[f.key]) : row[f.key]) === val) }, label)));
            } else if (f.type === 'number') {
                control = h('input', { type: 'number', value: row && row[f.key] != null ? String(row[f.key]) : '' });
            } else if (f.type === 'date') {
                // DISCOUNT_RULES_V1 — календарная дата; пустая на правке уходит
                // как null, чтобы срок можно было СНЯТЬ, а не только поставить.
                control = h('input', { type: 'date', value: row && row[f.key] ? String(row[f.key]).slice(0, 10) : '' });
            } else if (f.type === 'services') {
                // DISCOUNT_RULES_V1 — отметки по списку активных услуг с поиском;
                // .value отдаёт массив id (колонка объявлена json в реестре).
                control = discountServicesField(Array.isArray(row && row[f.key]) ? row[f.key] : [], f.emptyHint,
                    f.ratesKey ? { rates: row ? row[f.ratesKey] : {} } : {});   // DISCOUNT_V2 — окно выбора; DISCOUNT_RATES_V1 — и ставки
                fkFields.push({ ...f, __services: true });
            } else if (f.type === 'discount_rates') {
                // DISCOUNT_RATES_V1 — ставки скидки группы по услугам; .value — объект ставок (колонка JSON).
                control = discountRatesField(row ? row[f.key] : {});
                fkFields.push({ ...f, __services: true });
            } else if (f.type === 'phone') {
                // PHONE_INPUT_V1 — country picker, Uzbekistan by default. Its
                // .value reads '' while only the dialling code is present, so
                // save() below treats an untouched field as empty.
                control = phoneInput(f.key, f.placeholder || '+998 90 961 00 04', { value: row ? row[f.key] : '' });
            } else if (f.type === 'fk') {
                // Options populated after mount by loadFkOptions() (see below) — starts
                // with just the empty-choice placeholder so the modal can render immediately.
                control = h('select', null, h('option', { value: '' }, fkNoneLabel(f)));   // DISCOUNT_RATES_NEW_FORM_V1
                fkFields.push(f);
            } else if (f.type === 'suggest') {
                // SUGGEST_FIELD_V1 — a plain TEXT column with a <datalist> of the
                // values already in use elsewhere (f.listTable/f.listLabel). Free
                // text still saves, so nothing that groups on the string breaks —
                // the list only stops the same category being spelled three ways.
                const listId = 'sg-' + f.key + '-' + Math.floor(performance.now());
                const dl = h('datalist', { id: listId });
                control = h('span', { style: { display: 'block' } },
                    h('input', { type: 'text', list: listId, value: row ? (row[f.key] || '') : '', style: { width: '100%' } }),
                    dl);
                // .value on the wrapper must read the input's — save() is generic.
                const inner = control.firstChild;
                Object.defineProperty(control, 'value', { get: () => inner.value, set: (v) => { inner.value = v; } });
                suggestFields.push({ f, dl });
            } else if (f.type === 'readonly') {
                // REFERRAL_SOURCE_CODE_V1 — системное значение: показываем, но
                // обратно не отправляем (save() его пропускает). У новой записи
                // его ещё нет — номер присвоит триггер при вставке.
                control = h('input', { type: 'text', disabled: '',
                    value: row ? (row[f.key] || '') : '',
                    placeholder: row ? '' : (f.placeholder || '') });
            } else if (f.type === 'checkbox') {
                // REFERRAL_CATEGORY_RATES_V1 — галочка, хранящая одно из ДВУХ
                // значений перечисления, а не 0/1: «по категории» / «своя».
                const cur = row ? row[f.key] : (f.default !== undefined ? f.default : f.checkedValue);
                control = h('input', { type: 'checkbox', checked: cur !== f.uncheckedValue });
            } else if (f.type === 'group_rates') {
                control = groupRatesControl(row ? row[f.key] : null, f.hint || '');
                rateFields.push({ f, control });
            } else if (f.type === 'service_rates') {
                // REFERRAL_SERVICE_RATES_V1 — особые ставки по услугам; список
                // услуг грузится после монтирования, как у ставок групп.
                control = serviceRatesControl(row ? row[f.key] : null, f.hint || '');
                rateFields.push({ f, control });
            } else {
                control = h('input', { type: 'text', value: row ? (row[f.key] || '') : '' });
            }
            controls[f.key] = control;
            // Поля во всю ширину модалки: таблица ставок в одну колонку сетки —
            // это горизонтальная прокрутка внутри окна.
            // REFERRAL_SOURCE_FORM_V2 — requiredWhen: обязательно при определённом
            // выборе в другом поле (номер карты — при выплате на карту). Такое
            // поле и видно только тогда же (visibleWhen), поэтому звёздочка у
            // него постоянная: раз его видно — оно обязательно.
            const wrapped = f.type === 'checkbox' ? checkField(f.label, control)
                                                  : field(f.label, control, { required: !!(f.required || (f.requiredOnCreate && !isEdit) || f.requiredWhen) });   // REFERRAL_REP_ON_CREATE_V1
            if (f.full || f.type === 'group_rates' || f.type === 'service_rates') wrapped.style.gridColumn = '1 / -1';
            if (f.visibleWhen) conditional.push({ f, el: wrapped });
            return wrapped;
        });

        // Значение поля в том виде, в каком его понимает конфигурация:
        // у галочки это её значение перечисления, а не true/false.
        function readControl(f) {
            const c = controls[f.key];
            if (!c) return undefined;
            if (f.type === 'checkbox') return c.checked ? f.checkedValue : f.uncheckedValue;
            return c.value;
        }
        const formValues = () => Object.fromEntries(fields.map(f => [f.key, readControl(f)]));

        // CONDITIONAL_FIELDS_V1 — поле, которое имеет смысл только при
        // определённом выборе в другом поле (свои ставки — только когда снята
        // галочка «по категории»). Тот же приём, что в sections.js.
        function syncConditional() {
            const v = formValues();
            for (const { f, el } of conditional) el.hidden = !f.visibleWhen(v);
            // Ревью S5 L-2 — ставки по услугам у поля услуг — только когда действуют.
            for (const f of fields) if (f.ratesWhen && controls[f.key] && controls[f.key].setRatesShown) controls[f.key].setRatesShown(!!f.ratesWhen(v));
        }
        for (const f of fields) {
            const c = controls[f.key];
            if (c && c.addEventListener) c.addEventListener('change', syncConditional);
            if (c && c.addEventListener && f.type === 'number') c.addEventListener('input', syncConditional);   // ревью S5 L-2 — процент набирают
        }
        syncConditional();
        const activeChk = h('input', { type: 'checkbox', checked: row ? !!row.active : true });

        // FK_OPTIONS_V2 — load each fk <select>'s options from its lookup table
        // (active rows only, alphabetical), then re-select the row's current value.
        // Supports a custom active column (f.fkActiveCol, e.g. users.is_active) and
        // an extra equality filter (f.fkFilter, e.g. { role: 'doctor' }).
        async function loadFkOptions(f) {
            const select = controls[f.key];
            if (f.__services) { await select.load(); return; }   // DISCOUNT_RULES_V1
            // REFERRAL_REP_ON_CREATE_V1 — варианты от сервера, а не из таблицы:
            // кто годится, решает правило сервера (сотрудники с ролью), а не
            // фильтр по колонке. Пустой список говорит, что делать.
            if (f.optionsRpc) {
                try {
                    const { data, error } = await supabase.rpc(f.optionsRpc.name, {});
                    if (error) throw error;
                    const list = (data && data[f.optionsRpc.list]) || [];
                    const current = row && row[f.key] != null ? Number(row[f.key]) : null;
                    clear(select);
                    select.appendChild(h('option', { value: '' }, list.length || !f.emptyHint ? fkNoneLabel(f) : f.emptyHint));   // DISCOUNT_RATES_NEW_FORM_V1
                    for (const opt of list) {
                        select.appendChild(h('option', { value: String(opt.id), selected: current !== null && current === Number(opt.id) }, opt[f.optionsRpc.label]));
                    }
                } catch (e) {
                    toast(trf('Не удалось загрузить список: {msg}', { msg: (e && e.message) || e }), 'fail');
                }
                return;
            }
            try {
                let q = supabase.from(f.fkTable).select('id,' + f.fkLabel).eq(f.fkActiveCol || 'active', 1);
                if (f.fkFilter) for (const [col, val] of Object.entries(f.fkFilter)) q = q.eq(col, val);
                const { data, error } = await q.order(f.fkLabel);
                if (error) throw error;
                const current = row && row[f.key] != null ? Number(row[f.key]) : null;
                clear(select);
                select.appendChild(h('option', { value: '' }, fkNoneLabel(f)));   // DISCOUNT_RATES_NEW_FORM_V1
                for (const opt of (data || [])) {
                    select.appendChild(h('option', { value: String(opt.id), selected: current !== null && current === Number(opt.id) }, opt[f.fkLabel]));
                }
            } catch (e) {
                toast(`Failed to load ${f.label.toLowerCase()} options: ` + (e && e.message || e), 'fail');
            }
        }

        // SUGGEST_FIELD_V1 — fill a datalist with the distinct values already used
        // in f.listTable. Failure is silent: the field is free text either way.
        async function loadSuggestions({ f, dl }) {
            try {
                const { data } = await supabase.from(f.listTable).select(f.listLabel).limit(300);
                const seen = [...new Set((data || []).map(r => (r[f.listLabel] || '').trim()).filter(Boolean))]
                    .sort((a, b) => a.localeCompare(b, 'ru'));
                for (const v of seen) dl.appendChild(h('option', { value: v }));
            } catch (e) { /* suggestions are a convenience, never a blocker */ }
        }

        const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, isEdit ? 'Save' : 'Add');
        saveBtn.addEventListener('click', save);

        async function save() {
            const payload = {};
            const viaRpc = [];   // REFERRAL_REP_ON_CREATE_V1 — поля, которые пишет свой RPC после записи строки
            for (const f of fields) {
                if (f.saveVia) {
                    const raw = controls[f.key].value;
                    if ((f.required || (f.requiredOnCreate && !isEdit)) && !raw) { toast(trf('Выберите: {field}', { field: tr(f.label) }), 'fail'); return; }
                    const next = raw ? Number(raw) : null;
                    const prev = row && row[f.key] != null ? Number(row[f.key]) : null;
                    if (next !== prev) viaRpc.push({ f, value: next });
                    continue;
                }
                if (f.type === 'readonly') continue;   // REFERRAL_SOURCE_CODE_V1 — присваивает база, не форма
                if (f.type === 'checkbox') { payload[f.key] = readControl(f); continue; }
                // REFERRAL_RATE_CAP_V1 (3.22.0, ревью) — особая ставка вне границ — не сохраняем, а называем.
                if (f.type === 'service_rates' && controls[f.key].problem) { toast(tr(controls[f.key].problem), 'fail'); return; }
                // Массив ставок уходит как есть: колонка объявлена JSON в
                // реестре, компилятор сериализует её сам. Пустой массив — это
                // «ставок нет», его тоже надо записать, чтобы снять прежние.
                if (f.type === 'group_rates' || f.type === 'service_rates') { payload[f.key] = controls[f.key].value; continue; }   // service_rates: REFERRAL_SERVICE_RATES_V1
                if (f.type === 'number') { payload[f.key] = Number(controls[f.key].value) || 0; continue; }
                if (f.type === 'date') { const d = String(controls[f.key].value || '').slice(0, 10); if (d) payload[f.key] = d; else if (isEdit) payload[f.key] = null; continue; }
                if (f.type === 'services') {
                    payload[f.key] = controls[f.key].value;
                    if (f.ratesKey && controls[f.key].rates !== undefined) payload[f.ratesKey] = controls[f.key].rates;   // DISCOUNT_RATES_V1
                    // DISCOUNT_RATES_NEW_FORM_V1 — ставки, которых счёт не увидит (промокод без процента), не пишем
                    // молча: окно остаётся открытым и называет, что указать.
                    const ratesWhy = f.ratesProblem ? f.ratesProblem(formValues(), controls[f.key].rates) : null;
                    if (ratesWhy) { toast(tr(ratesWhy), 'fail'); return; }
                    continue;
                }
                if (f.type === 'discount_rates') { payload[f.key] = controls[f.key].value; continue; }   // DISCOUNT_RATES_V1
                if (f.type === 'fk') {
                    const raw = controls[f.key].value;
                    if (f.required && !raw) { toast(trf('Выберите: {field}', { field: tr(f.label) }), 'fail'); return; }
                    payload[f.key] = raw ? Number(raw) : null;
                    continue;
                }
                const raw = controls[f.key].value;
                const v = typeof raw === 'string' ? raw.trim() : raw;
                if (f.required && !v) { toast(trf('Укажите: {field}', { field: tr(f.label) }), 'fail'); return; }
                // REFERRAL_SOURCE_FORM_V2 — обязательно при условии (номер карты при выплате на карту).
                if (typeof f.requiredWhen === 'function' && !v && f.requiredWhen(formValues())) { toast(trf('Укажите: {field}', { field: tr(f.label) }), 'fail'); return; }
                if (v) payload[f.key] = v;   // skip empties — omitted, never sent as ''
            }
            if (isEdit) payload.active = activeChk.checked ? 1 : 0;   // insert never accepts `active`

            // DERIVED_COLUMN_V1 — a config may compute columns the form does not
            // show (referral_sources.name from the three ФИО parts). Returning a
            // string aborts the save with that message.
            if (cfg.beforeSave) {
                const problem = cfg.beforeSave(payload, { isEdit, row });
                if (typeof problem === 'string') { toast(problem, 'fail'); return; }
            }

            saveBtn.disabled = true;
            const prevLabel = saveBtn.textContent;
            saveBtn.textContent = isEdit ? tr('Сохраняем…') : tr('Добавляем…');
            try {
                const { data: saved, error } = isEdit
                    ? await supabase.from(cfg.table).update(payload).eq('id', row.id).select().single()
                    : await supabase.from(cfg.table).insert(payload).select().single();
                if (error) throw error;
                // REFERRAL_REP_ON_CREATE_V1 — строка записана; теперь поля со
                // своим RPC. Отказ здесь не отменяет запись: строка уже есть, и
                // человек должен знать, что именно не сохранилось.
                const savedId = (saved && saved.id) || (row && row.id);
                for (const { f, value } of viaRpc) {
                    const { error: viaErr } = await f.saveVia(savedId, value);
                    if (viaErr) {
                        toast(trf('Запись сохранена, но поле «{field}» — нет: {msg}', { field: tr(f.label), msg: viaErr.message || viaErr }), 'fail');
                        close();
                        await load();
                        return;
                    }
                }
                toast('Saved', 'ok');
                close();
                await load();
            } catch (e) {
                toast((e && e.message) || 'Failed to save.', 'fail');
                saveBtn.disabled = false;
                saveBtn.textContent = prevLabel;
            }
        }

        // A config with many fields can ask for a wider, two-column body — a
        // nine-field form in the default 440px column is a scrollbar.
        overlay.appendChild(h('div', { class: 'modal-card modal-compact' + (cfg.groups ? ' modal-grouped' : ''), style: { width: (cfg.modalWidth || '440px'), maxWidth: 'calc(100vw - 32px)' } },   // modal-grouped: REFERRAL_SOURCE_FORM_V2 — тело разделами
            h('header', { class: 'modal-head' },
                h('h2', null, Icon(cfg.icon, { size: 16 }), ' ',
                    isEdit ? (typeof cfg.editTitle === 'function' ? cfg.editTitle(row) : (cfg.editTitle || trf('Изменить: {title}', { title: tr(cfg.title) })))   // REFERRAL_SOURCE_FORM_V2 — заголовок может зависеть от строки (номер источника)
                           : (cfg.addTitle || trf('Добавить: {title}', { title: tr(cfg.title) }))),   // CLINIC_API_STEP7_V1
                h('button', { class: 'modal-close', onclick: close }, '×')),
            cfg.groups
                ? modalGroups(cfg, fields, fieldEls, isEdit ? checkField('Active', activeChk) : null)   // REFERRAL_SOURCE_FORM_V2
                : h('div', { class: 'modal-body', style: cfg.modalCols ? { display: 'grid', gridTemplateColumns: cfg.modalCols, gap: '0 14px' } : null },
                    ...fieldEls,
                    isEdit ? checkField('Active', activeChk) : null,
                ),
            h('footer', { class: 'modal-foot' },
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
                h('span', { class: 'grow' }),
                saveBtn),
        ));
        document.body.appendChild(overlay);
        for (const f of fkFields) loadFkOptions(f);
        for (const s of suggestFields) loadSuggestions(s);
        for (const r of rateFields) r.control.load({ placeholder: r.f.ratePlaceholder }).then(syncConditional);
    }
}
