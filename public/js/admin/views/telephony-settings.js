// TELEPHONY_V1 — Настройки → «Телефония» (docs/plans/2026-08-23-binotel-telephony.md, Task 2).
//
// Стандартная интеграция колл-центра: администратор вводит ключи Binotel,
// проверяет связь, включает опрос звонков и — если у клиники есть публичный
// адрес — WebHook-и. Дальше «Звонки → заявки»: из каких исходов звонка
// система сама делает карточку в CRM. Внизу журнал последних звонков как
// доказательство, что интеграция живёт.
//
// TELEPHONY_ROUTING_V1 (docs/plans/2026-08-24-telephony-owns-its-routing.md)
// — карточка «Звонки → заявки» приехала сюда из настроек CRM-канбана по
// поправке владельца, и поправка верная: правило «звонок → заявка» — это
// свойство ИСТОЧНИКА, а не доски. У Binotel есть исходы звонка, у формы на
// сайте будут свои, у Instagram нет никаких. Каждый источник настраивает
// свою маршрутизацию сам, рядом со своими ключами. Хранилище не менялось:
// таблица crm_call_routing и контракт crm_config_save {routing} те же, они
// с самого начала ключевались по provider — потому переезд и оказался
// чистым переносом UI. Экран продаётся модулем «callcenter»: маршрутизатор в
// admin.js сам показывает стандартный экран «Модуль не подключён» (см. запись
// в licensed-modules.js), сюда невыкупленная клиника не доходит.
//
// Secret НИКОГДА не приезжает в браузер: сервер отдаёт только api_secret_set
// true/false (та же поза, что token_hint у Telegram-бота), поэтому поле secret
// всегда пустое, а о сохранённом значении говорит placeholder.
//
// Серверная часть строится ПАРАЛЛЕЛЬНО по тому же плану: пока её RPC не
// смержены, маршрут отвечает 501 rpc_not_implemented — на это экран отвечает
// спокойной строкой «недоступно», а не падением (isNotImplemented ниже).
// Все решения отображения — telephony-logic.js; здесь только DOM.
//
// TELEPHONY_PROVIDERS_V1 (2026-09-14) — владелец: «make in the telephony
// settings section a cards of the companies (now we have binotel with their
// settings) and we will add another (onlinePBX) … flow should be exactly
// like that». Экран стал рядом карточек-провайдеров: Binotel (своя строка
// telephony_settings, свои три карточки ниже — они не менялись), каждый
// onlinePBX (строка telephony_providers, две карточки: подключение и опрос)
// и плитка «Добавить». Выбранная плитка раскрывает свои настройки; журнал и
// маршрут «звонок → заявка» общие: все провайдеры пишут в один журнал и в
// один словарь исходов. Секреты любого провайдера — та же поза, что у
// Binotel: наружу только «ключ сохранён».

import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, Tag, clear, toast, field, checkField } from '../ui.js';
// h() прогоняет текстовые дети через tr() сам; но всё, что меняет текст ПОСЛЕ
// отрисовки через .textContent, обходит h() — те места зовут tr() явно
// (тот же приём, что в locked-module.js).
import { tr, trf } from '../i18n.js';
import {
    DASH, secretPlaceholder, normalizeInterval, webhookUrl, shapeCalls,
    statusTime, textOrDash, isNotImplemented, shapeDispositions, pluralRu,
    providerLabel, providerStatus, reasonLabel, shapeProviders,
    routingRowsFor, mzOutcomeLabel,   // MOIZVONKI_IN_TELEPHONY_V1
    shapeStationCalls,   // ASTERISK_V1
} from '../telephony-logic.js';
// Плитка провайдера несёт устойчивый пастельный оттенок по своему виду —
// тот же приём, что у карточек врачей: Binotel всегда одного цвета.
import { pastelFor } from '../pastel.js';
// Словарь исходов звонка и список действий берутся из CRM-логики, а не
// переписываются здесь: карточка переехала, ПРАВИЛА не менялись. Второй
// экземпляр DISPOSITION_RU разошёлся бы с сервером через один релиз —
// ровно та причина, по которой crm-settings-logic.js сам импортирует
// isNotImplemented отсюда, а не копирует его.
import {
    dispositionRu, ROUTING_ACTIONS, validateRouting, shapeConfig,
} from '../crm-settings-logic.js';

const state = {
    s: null, calls: null, callsError: null, busy: false,
    // «Звонки → заявки»: исходы с их правилами (telephony_dispositions) и
    // видимые колонки канбана для выпадающего списка (crm_config_get).
    // null = ещё грузится, [] = загрузилось и пусто — разные экраны.
    routing: null, stages: [], routingError: null,
    routingFor: undefined,   // MOIZVONKI_IN_TELEPHONY_V1 — чьи правила в карточке: 'moizvonki' или null (общие); undefined до первой загрузки
    // TELEPHONY_PROVIDERS_V1 — карточки провайдеров кроме Binotel. kinds —
    // какие виды сервер умеет подключать; providers — заведённые строки;
    // selected — чья плитка раскрыта: 'binotel', id строки или 'new' (черновик
    // ещё не сохранённого провайдера вида draftKind). providersError —
    // старый сервер (501): ряд остаётся одной плиткой Binotel.
    kinds: [], providers: [], providersError: null, selected: 'binotel', draftKind: null, picking: false,
};
let refs = { root: null, body: null, callsBody: null, routingBody: null, onNavigate: null };

async function rpc(name, args = {}) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) {
        const e = new Error(error.message || 'Не удалось выполнить запрос.');
        // Код нужен isNotImplemented(): по нему «сервер старее экрана»
        // отличается от настоящей ошибки. new Error() его теряет — переносим.
        e.code = error.code;
        throw e;
    }
    return data;
}

export async function renderTelephonySettings(container, { onNavigate } = {}) {
    clear(container);
    refs = { root: null, body: null, callsBody: null, routingBody: null, onNavigate: onNavigate || null };
    // tel-set — область действия базовых стилей полей ввода этого экрана.
    // Причина — в public/css/admin-views.css рядом с самим блоком: admin.html
    // не задаёт <input>/<select> ВООБЩЕ, и без этого класса каждое поле здесь
    // рисуется голым браузерным прямоугольником.
    refs.root = h('div', { class: 'fade-in tel-set' });
    container.appendChild(refs.root);

    refs.root.appendChild(PageHead({
        title: 'Телефония',
        subtitle: 'Подключите АТС клиники: звонки попадают в журнал, находят карту пациента по номеру и становятся заявками.',
    }));

    const body = h('div');
    refs.root.appendChild(body);
    refs.body = body;

    body.appendChild(h('div', { class: 'muted', style: { padding: '24px' } }, 'Загрузка…'));
    try {
        // Настройки Binotel и список остальных провайдеров — параллельно: два
        // независимых источника, и старый сервер без второго (501) — не
        // повод не показать первый.
        const [settings, providers] = await Promise.all([
            rpc('telephony_settings_get', {}),
            rpc('telephony_providers_list', {}).then((d) => ({ ok: true, d }), (e) => ({ ok: false, e })),
        ]);
        state.s = settings;
        if (providers.ok) {
            const shaped = shapeProviders(providers.d);
            state.kinds = shaped.kinds; state.providers = shaped.providers; state.providersError = null;
        } else {
            state.kinds = []; state.providers = []; state.providersError = providers.e;
        }
        // Выбранная плитка переживает перерисовку, но не исчезнувшую строку.
        if (state.selected !== 'binotel' && state.selected !== 'new'
            && !state.providers.some((p) => p.id === state.selected)) state.selected = 'binotel';
        state.draftKind = null; state.picking = false;
    } catch (e) {
        clear(body);
        if (isNotImplemented(e)) {
            // Сервер ещё без телефонии (задача строится параллельно) — это не
            // авария, и пугать клинику красным нечем.
            body.appendChild(h('div', { class: 'empty', style: { padding: '30px' } },
                'Телефония недоступна: сервер ещё не обновлён до этой версии.'));
        } else {
            body.appendChild(h('div', { class: 'empty', style: { padding: '30px' } },
                trf('Не удалось загрузить настройки: {msg}', { msg: e.message })));
        }
        return;
    }
    state.calls = null;
    state.callsError = null;
    state.routing = null;
    state.stages = [];
    state.routingError = null;
    state.routingFor = undefined;   // MOIZVONKI_IN_TELEPHONY_V1
    paint();
    // Журнал и маршрут грузятся ПОСЛЕ отрисовки настроек и перекрашивают
    // только свои карточки: полный paint() здесь стёр бы ключ, который
    // администратор уже начал вводить, пока списки ехали.
    loadCalls();
    loadRouting();
}

function paint() {
    clear(refs.body);
    // Ряд плиток-провайдеров, затем настройки той, что выбрана.
    refs.body.appendChild(providersCard());
    if (state.selected === 'binotel') {
        refs.body.appendChild(connectionCard());
        refs.body.appendChild(pollingCard());
        refs.body.appendChild(webhooksCard());
    } else if (state.selected === 'new') {
        refs.body.appendChild(pbxConnectionCard(null));
    } else {
        const p = state.providers.find((x) => x.id === state.selected);
        if (p) {
            refs.body.appendChild(pbxConnectionCard(p));
            refs.body.appendChild(pbxPollingCard(p));
            if (p.kind === 'moizvonki') refs.body.appendChild(mzHelpCard());   // MOIZVONKI_IN_TELEPHONY_V1
            if (p.kind === 'asterisk') {   // ASTERISK_V1 — как понята каждая запись станции и что завести на самой АТС
                refs.body.appendChild(stationCheckCard(p));
                refs.body.appendChild(asteriskHelpCard());
            }
            if (p.kind === 'onlinepbx') refs.body.appendChild(ringAddressCard());   // CALL_RING_V1 — адрес событий звонков для кабинета станции
        }
    }
    // Маршрут стоит ПОСЛЕ подключения и опроса и ПЕРЕД журналом: правила
    // бессмысленны, пока связь не работает (потому не выше), но это всё ещё
    // настройка, а журнал — не настройка, а доказательство жизни (потому не
    // ниже него).
    // DIAL_LINE_V1 — «с какой линии звонит программа». Стоит рядом с маршрутом:
    // обе карточки отвечают на вопрос «что программа делает сама», и обе нужны
    // только когда связь уже работает.
    refs.body.appendChild(dialLineCard());
    // MOIZVONKI_IN_TELEPHONY_V1 — правила «Звонки → заявки» зависят от плитки:
    // у «Моих Звонков» свои строки (их ищет leadFromCall по провайдеру звонка),
    // у остальных — общие. Переключили плитку между этими двумя мирами —
    // карточка перечитывается; между Binotel и onlinePBX — нет, словарь один.
    const want = routingKind();
    if (state.routingFor !== undefined && want !== state.routingFor) {
        state.routing = null; state.routingError = null;
        loadRouting();
    }
    refs.body.appendChild(routingCard());
    refs.body.appendChild(callsCard());
}

// ---------------------------------------------------------------------------
// DIAL_LINE_V1 — С КАКОЙ ЛИНИИ ЗВОНИТ ПРОГРАММА.
//
// Владелец: «why i cant call from pbx in the system?» — и это была не поломка
// связи, а выбор программы. Линий включено несколько, а звонок уходил по
// правилу «Binotel — главная»; в клинике Binotel не работал месяц, зато
// onlinePBX принимал по восемь сотен звонков в сутки.
//
// Теперь линию называет клиника. «Сама» осталась как значение по умолчанию, но
// и она больше не гадает по старшинству: берётся линия с самым свежим звонком в
// журнале — то есть та, которой клиника действительно пользуется.
// ---------------------------------------------------------------------------
function dialLineCard() {
    const s = state.s;
    const opts = [['', 'Сама — по той линии, где идут звонки']];
    if (s.api_key && s.api_secret_set) opts.push(['binotel', providerLabel('binotel')]);
    for (const p of state.providers) opts.push(['pbx:' + p.id, p.name || p.kind_label]);

    const sel = h('select', { style: { width: '100%', maxWidth: '360px', height: '38px', padding: '0 10px',
        border: '1px solid var(--ink-200)', borderRadius: '8px', fontSize: '13.5px', fontFamily: 'inherit' } },
        ...opts.map(([v, label]) => h('option', { value: v, selected: (s.dial_provider || '') === v ? true : null }, label)));
    sel.addEventListener('change', async () => {
        try {
            await rpc('telephony_settings_save', { dial_provider: sel.value });
            // Состояние перечитываем, а не додумываем — та же осторожность, что
            // у сохранения ключа Binotel строкой ниже.
            state.s = await rpc('telephony_settings_get', {});
            toast('Сохранено.', 'success');
        } catch (e) {
            toast(e.message || 'Не удалось сохранить.', 'fail');
        }
    });

    const card = h('div', { class: 'tel-form', style: { padding: '18px' } },
        field('Звонки из программы уходят через', sel),
        h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '-6px' } },
            'Это линия, которой программа набирает пациента по кнопке «Позвонить». Приём звонков и журнал работают по всем включённым линиям независимо от этого выбора.'));

    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Phone', { size: 16 }), ' ', tr('Исходящие звонки'))),
        card);
}

// ---------------------------------------------------------------------------
// 0. Провайдеры — ряд карточек: Binotel, каждый onlinePBX, «Добавить»
// ---------------------------------------------------------------------------
function providersCard() {
    const s = state.s;
    const grid = h('div', { class: 'tel-providers', role: 'list' });

    // Binotel — карточка из строки telephony_settings: настроен, если есть
    // ключ и secret; статус — по тем же трём фактам, что у остальных.
    // FORGET_BINOTEL_V1 — плитка есть, пока линия ЖИВА (ключ, включённость) или
    // пока её карточка открыта. Удалённый Binotel из ряда пропадает — иначе
    // «удалить» выглядело бы как «ничего не произошло», — и возвращается через
    // «Добавить», как любая другая линия.
    const binotelLives = !!(s.api_key || s.api_secret_set || s.enabled) || state.selected === 'binotel';
    if (binotelLives) {
        grid.appendChild(providerTile({
            key: 'binotel', kind: 'binotel', name: 'Binotel', kindLabel: providerLabel('binotel'),
            status: providerStatus({ enabled: !!s.enabled, configured: !!(s.api_key && s.api_secret_set), last_error: s.last_error || '' }),
            lastCall: s.last_call_at, lastError: s.last_error || '',
        }));
    }
    for (const p of state.providers) {
        grid.appendChild(providerTile({
            key: p.id, kind: p.kind, name: p.name, kindLabel: p.kind_label,
            // MOIZVONKI_IN_TELEPHONY_V1 — secret_set_any, не auth_key_set: секрет
            // «Моих Звонков» зовётся api_key, и их плитка с сохранённым ключом
            // показывала «Не настроен».
            status: providerStatus({ enabled: p.enabled, configured: !!(p.domain && p.secret_set_any), last_error: p.last_error }),
            lastCall: p.last_call_at, lastError: p.last_error,
        }));
    }
    if (state.selected === 'new' && state.draftKind) {
        grid.appendChild(providerTile({
            key: 'new', kind: state.draftKind, name: providerLabel(state.draftKind), kindLabel: providerLabel(state.draftKind),
            status: { kind: 'warn', label: 'Не сохранён' }, lastCall: null, lastError: '', draft: true,
        }));
    }
    grid.appendChild(addTile());

    const box = h('div', { style: { padding: '14px 18px 18px' } }, grid);
    if (state.picking) box.appendChild(kindPicker());
    if (state.providersError) {
        box.appendChild(h('div', { class: 'muted tel-route-note', style: { marginTop: '10px' } },
            isNotImplemented(state.providersError)
                ? 'Другие провайдеры недоступны: сервер ещё не обновлён до этой версии.'
                : ['Не удалось загрузить провайдеров: ', state.providersError.message]));
    }
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Building', { size: 16 }), ' ', tr('Провайдеры'))),
        box);
}

// Одна плитка. Кнопка, не div: плитку выбирают с клавиатуры так же, как
// мышью, и aria-pressed говорит читалке, чья карточка сейчас раскрыта.
function providerTile({ key, kind, name, kindLabel, status, lastCall, lastError, draft = false }) {
    const on = state.selected === key;
    const tile = h('button', {
        type: 'button', role: 'listitem',
        class: 'tel-prov ' + pastelFor(kind) + (on ? ' is-on' : '') + (draft ? ' is-draft' : ''),
        'aria-pressed': on ? 'true' : 'false',
        onclick: () => { state.selected = key; state.picking = false; paint(); },
    },
        h('div', { class: 'tel-prov-head' },
            h('span', { class: 'tel-prov-mark', 'aria-hidden': 'true' }, String(name || '?').slice(0, 1).toUpperCase()),
            h('div', { class: 'tel-prov-names' },
                h('div', { class: 'tel-prov-name' }, name),
                // Имя и вид совпадают у Binotel — второй строкой его не дублируем.
                name === kindLabel ? null : h('div', { class: 'tel-prov-kind muted' }, kindLabel))),
        h('div', { class: 'tel-prov-status' },
            h('span', { class: 'tel-prov-dot is-' + status.kind, 'aria-hidden': 'true' }),
            status.label),
        // Одна строка фактов: ошибка, если она есть, важнее последнего звонка.
        h('div', { class: 'tel-prov-meta muted' },
            lastError ? [tr('Ошибка'), ': ', reasonLabel(lastError)]
                : [tr('Последний звонок'), ': ', statusTime(lastCall)]));
    return tile;
}

// «Добавить провайдера» — пунктирная плитка. Старый сервер (501) или сервер
// без единого вида — плитка отключена и объясняет почему, а не молчит.
function addTile() {
    const can = !state.providersError && state.kinds.length > 0;
    return h('button', {
        type: 'button', role: 'listitem', class: 'tel-prov tel-prov-add' + (state.picking ? ' is-on' : ''),
        disabled: !can, 'aria-expanded': state.picking ? 'true' : 'false',
        title: can ? '' : tr('Сервер ещё не умеет других провайдеров.'),
        onclick: () => { state.picking = !state.picking; paint(); },
    },
        h('span', { class: 'tel-prov-plus', 'aria-hidden': 'true' }, Icon('Plus', { size: 18 })),
        h('span', { class: 'tel-prov-name' }, 'Добавить провайдера'),
        h('span', { class: 'tel-prov-kind muted' }, can ? 'Другая АТС' : 'Пока только Binotel'));
}

// Выбор вида: один вид сегодня, но список — чтобы второй вид был строкой
// данных, а не переделкой экрана.
function kindPicker() {
    return h('div', { class: 'tel-kinds', role: 'group', 'aria-label': tr('Какую АТС подключить?') },
        h('div', { class: 'tel-kinds-title' }, 'Какую АТС подключить?'),
        h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } },
            // FORGET_BINOTEL_V1 — удалённый Binotel возвращается отсюда же, что и
            // остальные линии. Он не заводит новую строку (она одна и всегда
            // есть) — просто открывается его карточка для ввода ключей.
            ...(!(state.s.api_key || state.s.api_secret_set || state.s.enabled)
                ? [h('button', { class: 'btn', type: 'button',
                    onclick: () => { state.selected = 'binotel'; state.picking = false; paint(); } },
                    providerLabel('binotel'))]
                : []),
            ...state.kinds.map((k) => h('button', { class: 'btn', type: 'button',
                onclick: () => { state.draftKind = k.kind; state.selected = 'new'; state.picking = false; paint(); } },
                Icon('Phone', { size: 13 }), ' ',
                k.kind === 'asterisk' ? 'Своя АТС на Asterisk (FreePBX, Issabel)' : k.label))));   // ASTERISK_V1
}

async function loadProviders() {
    try {
        const shaped = shapeProviders(await rpc('telephony_providers_list', {}));
        state.kinds = shaped.kinds; state.providers = shaped.providers; state.providersError = null;
    } catch (e) {
        state.providersError = e;
    }
}

// ---------------------------------------------------------------------------
// onlinePBX — подключение: домен, ключ API, внутренний номер по умолчанию.
// Тот же сценарий, что у Binotel: ввёл ключи → проверил → сохранил → включил
// опрос. `p` = null — черновик: первое сохранение заводит строку.
// ---------------------------------------------------------------------------
// MOIZVONKI_V1 — ЧЕМ ПОДКЛЮЧЕНИЯ ОТЛИЧАЮТСЯ ДРУГ ОТ ДРУГА, описано данными, а
// не разветвлениями по всей карточке. У обеих телефоний три поля: адрес, ключ
// и третье — своё. У onlinePBX это внутренний номер по умолчанию, у «Моих
// Звонков» — почта сотрудника, от чьего имени уходит звонок (у них нет АТС:
// звонит смартфон этого человека).
const CONNECTION_FIELDS = {
    onlinepbx: {
        hint: 'Домен показан вверху панели onlinePBX. Ключ — в разделе «Интеграция → API»; там же снимите галочку «Проверка IP», иначе АТС не будет отвечать клинике.',
        domainLabel: 'Домен АТС из панели onlinePBX',
        domainPlaceholder: 'например, pbx38631.onpbx.ru',
        secretField: 'auth_key',
        secretLabel: 'Ключ API из панели onlinePBX',
        secretSavedLabel: 'Ключ API из панели onlinePBX: сохранён (заменить)',
        secretPlaceholder: 'ключ из раздела «Интеграция → API» панели onlinePBX',
        extraField: 'default_extension',
        extraLabel: 'Внутренний номер, с которого звонить пациенту',
        extraPlaceholder: 'например, 101',
        extraHint: 'Номер клиники в АТС, с которого уходят звонки пациентам. Если у сотрудника в карточке указан свой внутренний номер, звонок пойдёт с него — тогда в журнале видно, кто звонил. Пусто и там и тут — позвонить из программы не получится.',
    },
    moizvonki: {
        hint: 'Адрес — тот, по которому вы входите в личный кабинет «Моих Звонков». Ключ API и почта сотрудника — в личном кабинете, раздел «Интеграция».',
        domainLabel: 'Адрес кабинета «Моих Звонков»',
        domainPlaceholder: 'например, clinic.moizvonki.ru',
        secretField: 'api_key',
        secretLabel: 'Ключ API из личного кабинета',
        secretSavedLabel: 'Ключ API из личного кабинета: сохранён (заменить)',
        secretPlaceholder: 'ключ из раздела «Интеграция»',
        extraField: 'user_name',
        extraLabel: 'Почта сотрудника, с чьего телефона звонить',
        extraPlaceholder: 'например, registratura@clinic.uz',
        extraHint: 'У «Моих Звонков» нет АТС: команда уходит на смартфон этого сотрудника, и звонит его сим-карта.',
        testNeedsExtra: true,
        // MOIZVONKI_IN_TELEPHONY_V1 — «домен АТС» у кабинета без АТС читался как чужая ошибка.
        domainRequired: 'Введите адрес кабинета.',
        extraRequired: 'Введите почту сотрудника.',
    },
    // ASTERISK_V1 — АТС стоит в самой клинике. Полей больше трёх (more): станции
    // звонят наружу по-разному, а свои номера программа обязана отличать от
    // пациентов — владелец: «internal calls … wont show on the crm».
    asterisk: {
        hint: 'АТС стоит в клинике и работает на Asterisk: FreePBX, Issabel и другие. Для программы на ней заводят отдельного пользователя AMI — как это сделать, написано ниже, в «Как подключить».',
        domainLabel: 'Адрес АТС в сети клиники',
        domainPlaceholder: 'например, 192.168.1.50',
        secretField: 'ami_secret',
        secretLabel: 'Пароль пользователя AMI',
        secretSavedLabel: 'Пароль пользователя AMI: сохранён (заменить)',
        secretPlaceholder: 'пароль, который задали этому пользователю на АТС',
        extraField: 'user_name',
        extraLabel: 'Имя пользователя AMI',
        extraPlaceholder: 'например, easymed',
        testNeedsExtra: true,
        domainRequired: 'Введите адрес АТС.',
        extraRequired: 'Введите имя пользователя AMI.',
        secretRequired: 'Введите пароль пользователя AMI.',
        more: [
            { f: 'staff_numbers', label: 'Номера сотрудников: звонки с ними в CRM не идут', placeholder: 'например, 100000-100099, 998901234567',
              hint: 'Короткие номера, от 2 до 5 цифр, считаются внутренними всегда. Допишите через запятую длинные внутренние номера и мобильные врачей и администраторов.' },
            { f: 'default_extension', width: '160px', label: 'Внутренний номер, с которого звонить пациенту', placeholder: 'например, 101',
              hint: 'С него звонит программа, если у сотрудника в карточке нет своего внутреннего номера.' },
            { f: 'number_format', label: 'Как АТС набирает номер пациента', options: [['full', '998901234567 — с кодом страны'], ['short', '901234567 — девять цифр']] },
            { f: 'out_prefix', width: '160px', label: 'Цифра для выхода на городскую линию', placeholder: 'если нужна: 9' },
            { f: 'context', width: '240px', label: 'Контекст исходящих звонков', placeholder: 'from-internal',
              hint: 'У FreePBX и Issabel это from-internal: оставьте поле пустым. Другое имя подскажет техник АТС.' },
        ],
    },
};
const connFields = (kind) => CONNECTION_FIELDS[kind] || CONNECTION_FIELDS.onlinepbx;

function pbxConnectionCard(p) {
    const kind = p ? p.kind : state.draftKind;
    const F = connFields(kind);
    const card = h('div', { class: 'tel-form', style: { padding: '18px' } });

    card.appendChild(field('Провайдер', h('div', { style: { fontWeight: '600' } }, providerLabel(kind))));
    // TEL_FIELDS_PLAIN_V1 — где взять: домен — вверху панели onlinePBX, ключ —
    // «Интеграция → API» (и там же снять «Проверка IP», иначе АТС отвечает
    // только адресам из своего списка, а адрес клиники меняется).
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 14px' } }, F.hint));

    const nameInput = h('input', {
        type: 'text', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' },
        value: p ? p.name : providerLabel(kind), placeholder: 'например, Регистратура',
    });
    card.appendChild(field('Название (как показывать в списке провайдеров)', nameInput));

    const domainInput = h('input', {
        type: 'text', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' },
        value: p ? p.domain : '', placeholder: F.domainPlaceholder,
    });
    card.appendChild(field(F.domainLabel, domainInput));

    const keyInput = h('input', {
        type: 'password', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' },
        placeholder: p && p.secret_set_any ? 'сохранён — введите новый, чтобы заменить' : F.secretPlaceholder,
    });
    const showBtn = h('button', { class: 'btn btn-sm', type: 'button',
        onclick: () => {
            keyInput.type = keyInput.type === 'password' ? 'text' : 'password';
            showBtn.textContent = tr(keyInput.type === 'password' ? 'Показать' : 'Скрыть');
        } }, 'Показать');
    card.appendChild(field(
        p && p.secret_set_any ? F.secretSavedLabel : F.secretLabel,
        h('div', { class: 'row', style: { gap: '8px' } },
            h('div', { style: { flex: '1' } }, keyInput), showBtn)));

    const extInput = h('input', {
        type: 'text', autocomplete: 'off', spellcheck: 'false',
        style: { width: F.extraField === 'user_name' ? '100%' : '160px' },
        value: (p && p[F.extraField]) || '', placeholder: F.extraPlaceholder,
    });
    card.appendChild(field(F.extraLabel, extInput));
    if (F.extraHint) card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 14px' } }, F.extraHint));

    // ASTERISK_V1 — остальные поля подключения, если они у этого вида есть.
    const moreInputs = (F.more || []).map((m) => {
        const cur = p && p[m.f] != null ? String(p[m.f]) : '';
        const el = m.options
            ? h('select', { 'data-tel-more': m.f, style: { width: '100%', maxWidth: '360px' } },
                ...m.options.map(([v, label]) => h('option', { value: v, selected: (cur || m.options[0][0]) === v ? true : null }, label)))
            : h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-tel-more': m.f,
                style: { width: m.width || '100%' }, value: cur, placeholder: m.placeholder || '' });
        card.appendChild(field(m.label, el));
        if (m.hint) card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 14px' } }, m.hint));
        return [m.f, el];
    });
    const moreConfig = () => Object.fromEntries(moreInputs.map(([f, el]) => [f, String(el.value || '').trim()]));

    const resultLine = h('div', { role: 'status', style: { marginTop: '10px', fontSize: '13.5px', minHeight: '18px' } });
    const setResult = (ok, text) => {
        resultLine.style.color = ok ? 'var(--ok-700, #2e8b52)' : 'var(--crit-700, #b03a3a)';
        resultLine.textContent = text;
    };

    // Что уходит на сервер: ключ — ТОЛЬКО если введён новый (пустое поле =
    // «оставить сохранённый», как secret у Binotel).
    const payload = () => {
        const out = {
            kind, name: nameInput.value.trim(),
            config: { domain: domainInput.value.trim(), [F.extraField]: extInput.value.trim(), ...moreConfig() },   // ASTERISK_V1
        };
        if (p) out.id = p.id;
        const key = keyInput.value.trim();
        if (key) out.secret = { [F.secretField]: key };
        return out;
    };

    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button',
        onclick: async () => {
            if (!domainInput.value.trim()) return toast(F.domainRequired || 'Введите домен АТС.', 'warn');
            if (F.extraRequired && !extInput.value.trim()) return toast(F.extraRequired, 'warn');   // MOIZVONKI_IN_TELEPHONY_V1 — без почты опрос не включится
            if (!p && !keyInput.value.trim()) return toast(F.secretRequired || 'Введите ключ API.', 'warn');
            await run(saveBtn, async () => {
                const saved = await rpc('telephony_provider_save', payload());
                await loadProviders();
                // Черновик стал строкой — раскрываем уже её.
                state.selected = saved && saved.id != null ? saved.id : state.selected;
                if (state.selected === 'new') state.selected = 'binotel';
                state.draftKind = null;
                toast('Сохранено.', 'success');
                paint();
            });
        } }, Icon('Check', { size: 13 }), ' ', tr('Сохранить подключение'));

    const testBtn = h('button', { class: 'btn', type: 'button',
        onclick: async () => {
            await run(testBtn, async () => {
                const args = {};
                if (p) args.id = p.id;
                const domain = domainInput.value.trim();
                const key = keyInput.value.trim();
                // Третье поле уходит на проверку ТОЛЬКО там, где оно часть
                // доступа: у «Моих Звонков» запрос подписывается почтой
                // сотрудника, без неё проверять нечего. Внутренний номер
                // onlinePBX к доступу отношения не имеет.
                if (domain) args.config = F.testNeedsExtra
                    ? { domain, [F.extraField]: extInput.value.trim() }
                    : { domain };
                if (key) args.secret = { [F.secretField]: key };
                args.kind = kind;   // черновик ещё без id — сервер иначе не знает, что проверять
                resultLine.style.color = '';
                resultLine.textContent = tr('Проверка…');
                try {
                    const res = await rpc('telephony_provider_test', args);
                    // ASTERISK_V1 — note: вошли, но чего-то этому пользователю АТС не разрешено.
                    if (res && res.ok) setResult(true, [tr('Подключение работает.'), res.note ? tr(res.note) : ''].filter(Boolean).join(' '));
                    // res.message — человеческая русская фраза от сервера.
                    else setResult(false, (res && res.message && tr(res.message)) || tr('Не удалось подключиться.'));
                } catch (e) {
                    if (isNotImplemented(e)) setResult(false, tr('Проверка недоступна: сервер ещё не обновлён.'));
                    else setResult(false, e.message || tr('Не удалось подключиться.'));
                }
            });
        } }, Icon('Refresh', { size: 13 }), ' ', tr('Проверить подключение'));

    const actions = h('div', { class: 'row', style: { gap: '8px', marginTop: '12px' } }, saveBtn, testBtn);
    if (!p) {
        actions.appendChild(h('button', { class: 'btn btn-ghost', type: 'button',
            onclick: () => { state.selected = 'binotel'; state.draftKind = null; paint(); } }, 'Отмена'));
    } else {
        // TEL_FIELDS_PLAIN_V1 — удаление рядом с сохранением, в первой карточке:
        // внизу второй его не находили (владелец: «can I able to delete?»).
        actions.appendChild(h('span', { class: 'grow' }));
        actions.appendChild(deleteProviderButton(p));
    }
    card.appendChild(actions);
    card.appendChild(resultLine);

    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Phone', { size: 16 }), ' ', tr('Подключение'))),
        card);
}

// onlinePBX — опрос: выключатель (сохраняется сразу), интервал, жизнь
// подключения и удаление карточки.
function pbxPollingCard(p) {
    const card = h('div', { class: 'tel-form', style: { padding: '18px' } });

    const enabled = h('input', { type: 'checkbox', checked: !!p.enabled,
        onchange: async () => {
            enabled.disabled = true;
            try {
                await rpc('telephony_provider_save', { id: p.id, enabled: enabled.checked });
                p.enabled = enabled.checked;
                toast(enabled.checked ? 'Опрос звонков включён.' : 'Опрос звонков выключен.', 'success');
                await loadProviders();
                paint();   // плитка провайдера показывает новый статус
            } catch (e) {
                enabled.checked = !enabled.checked;   // не сохранилось — не врём галочкой
                toast(e.message || 'Не удалось сохранить.', 'error');
            } finally { enabled.disabled = false; }
        } });
    card.appendChild(checkField('Опрос включён', enabled));
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 12px 26px' } },
        p.kind === 'moizvonki'   // MOIZVONKI_IN_TELEPHONY_V1 — у кабинета без АТС своя фраза
            ? 'Сохраняется сразу. Сервер клиники сам забирает новые звонки из кабинета «Моих Звонков» и записывает их в журнал; пропущенные и отвеченные становятся заявками CRM по правилам «Звонки → заявки».'
            : p.kind === 'asterisk'   // ASTERISK_V1 — у своей АТС нет истории: записывается то, что программа слышала сама
                ? 'Сохраняется сразу. Главный компьютер держит связь с АТС и записывает звонок, как только он закончился. Звонки, которые прошли, пока главный компьютер был выключен, в журнал не попадут.'
                : 'Сохраняется сразу. Система сама опрашивает АТС и записывает новые звонки в журнал.'));

    const intInput = h('input', {
        type: 'number', min: '10', step: '1', style: { width: '120px' },
        value: String(p.poll_interval_sec),
    });
    const intBtn = h('button', { class: 'btn', type: 'button',
        onclick: async () => {
            const v = normalizeInterval(intInput.value);
            if (v == null) return toast('Интервал опроса — целое число, не меньше 10 секунд.', 'warn');
            await run(intBtn, async () => {
                await rpc('telephony_provider_save', { id: p.id, poll_interval_sec: v });
                p.poll_interval_sec = v;
                toast('Сохранено.', 'success');
            });
        } }, 'Сохранить интервал');
    // ASTERISK_V1 — свою АТС не опрашивают: она присылает звонки сама, интервала нет.
    if (p.kind !== 'asterisk') card.appendChild(field('Интервал опроса, секунд',
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, intInput, intBtn)));

    const statusRow = (label, value) => h('div', { class: 'muted', style: { fontSize: '13.5px', marginTop: '4px' } },
        label, ': ', h('span', { style: { color: 'var(--ink-700, inherit)' } }, value));
    card.appendChild(h('div', { style: { marginTop: '10px' } },
        statusRow('Последняя проверка', statusTime(p.last_poll_at)),
        statusRow('Последний звонок', statusTime(p.last_call_at)),
        statusRow('Последняя ошибка', reasonLabel(p.last_error))));

    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '12px' } },
        p.kind === 'asterisk' ? 'Звонок появляется в журнале сразу после завершения. Записи разговоров с этой АТС программа пока не получает.'   // ASTERISK_V1
            : 'Звонок появляется в журнале в течение минуты после завершения плюс один интервал опроса.'));

    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Refresh', { size: 16 }), ' ', tr('Опрос звонков'))),
        card);
}

// Удаление убирает карточку и её ключи; звонки в журнале остаются (ссылка
// на провайдера снимается, сам звонок — нет).
function deleteProviderButton(p) {
    const delBtn = h('button', { class: 'btn btn-ghost tel-prov-del', type: 'button',
        onclick: async () => {
            if (!window.confirm(tr('Удалить эту карточку провайдера? Звонки в журнале останутся.'))) return;
            await run(delBtn, async () => {
                await rpc('telephony_provider_delete', { id: p.id });
                await loadProviders();
                state.selected = 'binotel';
                toast('Провайдер удалён.', 'success');
                paint();
            });
        } }, Icon('Trash', { size: 13 }), ' ', tr('Удалить провайдера'));
    return delBtn;
}

// ---------------------------------------------------------------------------
// 1. Подключение — ключи и проверка связи
// ---------------------------------------------------------------------------
function connectionCard() {
    const s = state.s;
    const card = h('div', { class: 'tel-form', style: { padding: '18px' } });

    card.appendChild(field('Провайдер', h('div', { style: { fontWeight: '600' } }, 'Binotel')));
    // TEL_FIELDS_PLAIN_V1 — владелец: «rename fields and setup placeholders so
    // I can understand what to type». Каждое поле называет, ОТКУДА берётся
    // значение, а подсказка внутри — как оно выглядит.
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 14px' } },
        'Три значения из письма Binotel с данными интеграции: key, secret и Company ID. Письмо присылает поддержка Binotel — support@binotel.ua.'));

    const keyInput = h('input', {
        type: 'text', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' },
        value: s.api_key || '', placeholder: 'строка «key» — ключ из письма Binotel',
    });
    card.appendChild(field('Ключ (key) из письма Binotel', keyInput));

    // type=password — secret не должен светиться на экране в регистратуре
    // (та же причина, что у токена Telegram-бота).
    const secInput = h('input', {
        type: 'password', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' },
        placeholder: secretPlaceholder(!!s.api_secret_set),
    });
    const showBtn = h('button', { class: 'btn btn-sm', type: 'button',
        onclick: () => {
            secInput.type = secInput.type === 'password' ? 'text' : 'password';
            showBtn.textContent = tr(secInput.type === 'password' ? 'Показать' : 'Скрыть');
        } }, 'Показать');
    card.appendChild(field(
        s.api_secret_set ? 'Секрет (secret) из письма Binotel: сохранён (заменить)' : 'Секрет (secret) из письма Binotel',
        h('div', { class: 'row', style: { gap: '8px' } },
            h('div', { style: { flex: '1' } }, secInput), showBtn)));

    // Третий реквизит из письма Binotel — Company ID (короткий номер). Не
    // секрет: обычный text, предзаполняется как ключ. Пустым быть может — он
    // лишь включает дополнительную проверку вебхуков на сервере, поэтому
    // сохраняется вместе с ключом ВСЕГДА, в том числе пустым (очистка поля
    // должна очищать и хранилище, а не молча оставлять старый номер).
    const cidInput = h('input', {
        type: 'text', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' },
        value: s.company_id || '', placeholder: 'например, 95710',
    });
    card.appendChild(field('Номер компании (Company ID) из письма Binotel', cidInput));
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 14px' } },
        'Короткий номер компании в Binotel. Можно оставить пустым — тогда WebHook-и не сверяются с ним.'));

    // role="status" — живая область: результат проверки объявляется читалке,
    // где бы ни был фокус (тот же приём, что на экране «Модуль не подключён»).
    const resultLine = h('div', { role: 'status', style: { marginTop: '10px', fontSize: '13.5px', minHeight: '18px' } });
    const setResult = (ok, text) => {
        resultLine.style.color = ok ? 'var(--ok-700, #2e8b52)' : 'var(--crit-700, #b03a3a)';
        resultLine.textContent = text;
    };

    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button',
        onclick: async () => {
            const key = keyInput.value.trim();
            if (!key) return toast('Введите API-ключ.', 'warn');
            await run(saveBtn, async () => {
                // Secret уходит ТОЛЬКО когда введён новый: пустое поле — это
                // «оставить сохранённый», и контракт RPC перезаписывает secret
                // лишь непустым значением.
                const payload = { api_key: key, company_id: cidInput.value.trim() };
                const sec = secInput.value.trim();
                if (sec) payload.api_secret = sec;
                await rpc('telephony_settings_save', payload);
                // save отвечает {ok} — состояние (api_secret_set и прочее)
                // перечитываем, а не додумываем.
                state.s = await rpc('telephony_settings_get', {});
                toast('Сохранено.', 'success');
                paint();
            });
        } }, Icon('Check', { size: 13 }), ' ', tr('Сохранить подключение'));

    const testBtn = h('button', { class: 'btn', type: 'button',
        onclick: async () => {
            await run(testBtn, async () => {
                // Введённые, но не сохранённые ключи проверяются как есть —
                // так администратор узнаёт про опечатку ДО сохранения. Пустые
                // поля не передаём: сервер проверит сохранённые.
                const args = {};
                const key = keyInput.value.trim();
                const sec = secInput.value.trim();
                if (key) args.api_key = key;
                if (sec) args.api_secret = sec;
                resultLine.style.color = '';
                resultLine.textContent = tr('Проверка…');
                try {
                    const res = await rpc('telephony_test', args);
                    if (res && res.ok) setResult(true, tr('Подключение работает.'));
                    // res.message — человеческая русская фраза от сервера;
                    // reason — машинный код (bad_credentials), его владелец
                    // увидел на экране 2026-09-14 — он только запасной.
                    else setResult(false, (res && (res.message || res.reason)) || tr('Не удалось подключиться.'));
                } catch (e) {
                    // Честная строка вместо тоста: результат проверки должен
                    // остаться на экране, а не растаять через 2,4 секунды.
                    if (isNotImplemented(e)) setResult(false, tr('Проверка недоступна: сервер ещё не обновлён.'));
                    else setResult(false, e.message || tr('Не удалось подключиться.'));
                }
            });
        } }, Icon('Refresh', { size: 13 }), ' ', tr('Проверить подключение'));

    // FORGET_BINOTEL_V1 — владелец: «я не могу удалить бинотел». И правда не мог:
    // у остальных линий карточку можно удалить, а у Binotel кнопки не было, хотя
    // клиника им уже не пользуется. «Удалить» здесь значит забыть ключи и
    // выключить линию: её строка настроек нужна программе всегда, но пустая она
    // ничем не отличается от «не подключено». Кнопки нет, когда и забывать
    // нечего, — пустая линия и так не мешает.
    const actions = h('div', { class: 'row', style: { gap: '8px', marginTop: '12px' } }, saveBtn, testBtn);
    if (s.api_key || s.api_secret_set || s.enabled) {
        const forgetBtn = h('button', { class: 'btn btn-ghost tel-prov-del', type: 'button',
            onclick: async () => {
                if (!window.confirm(tr('Удалить подключение Binotel? Ключи будут стёрты, опрос выключен. Звонки в журнале останутся.'))) return;
                await run(forgetBtn, async () => {
                    await rpc('telephony_forget_binotel', {});
                    state.s = await rpc('telephony_settings_get', {});
                    await loadProviders();
                    // Смотреть на пустую карточку незачем: показываем ту линию,
                    // которая у клиники осталась.
                    state.selected = state.providers.length ? state.providers[0].id : 'binotel';
                    toast('Подключение Binotel удалено.', 'success');
                    paint();
                });
            } }, Icon('Trash', { size: 13 }), ' ', tr('Удалить подключение'));
        actions.appendChild(h('span', { class: 'grow' }));
        actions.appendChild(forgetBtn);
    }
    card.appendChild(actions);
    card.appendChild(resultLine);

    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Phone', { size: 16 }), ' ', tr('Подключение'))),
        card);
}

// ---------------------------------------------------------------------------
// 2. Опрос звонков — работает и в полностью локальной клинике
// ---------------------------------------------------------------------------
function pollingCard() {
    const s = state.s;
    const card = h('div', { class: 'tel-form', style: { padding: '18px' } });

    // Выключатель сохраняется СРАЗУ по щелчку — тот же урок, что у галочки
    // «Бот включён» в telegram-settings.js: выключатель, ждущий отдельной
    // кнопки, оставляют «включённым» и уходят.
    const enabled = h('input', { type: 'checkbox', checked: !!s.enabled,
        onchange: async () => {
            enabled.disabled = true;
            try {
                await rpc('telephony_settings_save', { enabled: enabled.checked });
                state.s.enabled = enabled.checked;
                toast(enabled.checked ? 'Опрос звонков включён.' : 'Опрос звонков выключен.', 'success');
            } catch (e) {
                enabled.checked = !enabled.checked;   // не сохранилось — не врём галочкой
                toast(e.message || 'Не удалось сохранить.', 'error');
            } finally { enabled.disabled = false; }
        } });
    card.appendChild(checkField('Опрос включён', enabled));
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 12px 26px' } },
        'Сохраняется сразу. Система сама опрашивает Binotel и записывает новые звонки в журнал.'));

    const intInput = h('input', {
        type: 'number', min: '10', step: '1', style: { width: '120px' },
        value: s.poll_interval_sec != null ? String(s.poll_interval_sec) : '30',
    });
    const intBtn = h('button', { class: 'btn', type: 'button',
        onclick: async () => {
            const v = normalizeInterval(intInput.value);
            // Отказ, а не подмена: молча превратить «5» в 10 значит сохранить
            // то, чего администратор не вводил.
            if (v == null) return toast('Интервал опроса — целое число, не меньше 10 секунд.', 'warn');
            await run(intBtn, async () => {
                await rpc('telephony_settings_save', { poll_interval_sec: v });
                state.s.poll_interval_sec = v;
                toast('Сохранено.', 'success');
            });
        } }, 'Сохранить интервал');
    card.appendChild(field('Интервал опроса, секунд',
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, intInput, intBtn)));

    const statusRow = (label, value) => h('div', { class: 'muted', style: { fontSize: '13.5px', marginTop: '4px' } },
        label, ': ', h('span', { style: { color: 'var(--ink-700, inherit)' } }, value));
    card.appendChild(h('div', { style: { marginTop: '10px' } },
        statusRow('Последняя проверка', statusTime(s.last_poll_at)),
        statusRow('Последний звонок', statusTime(s.last_call_at)),
        statusRow('Последняя ошибка', textOrDash(s.last_error))));

    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '12px' } },
        'Звонки появляются в журнале с задержкой до одного интервала опроса. Карточка звонка прямо в момент вызова — только через WebHook-и.'));

    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Refresh', { size: 16 }), ' ', tr('Опрос звонков'))),
        card);
}

// ---------------------------------------------------------------------------
// 3. WebHook-и — честно: нужен публичный адрес, у большинства его нет
// ---------------------------------------------------------------------------
function webhooksCard() {
    const s = state.s;
    const card = h('div', { class: 'tel-form', style: { padding: '18px' } });

    const wh = h('input', { type: 'checkbox', checked: !!s.webhooks_enabled,
        onchange: async () => {
            wh.disabled = true;
            try {
                await rpc('telephony_settings_save', { webhooks_enabled: wh.checked });
                state.s.webhooks_enabled = wh.checked;
                toast(wh.checked ? 'WebHook-и включены.' : 'WebHook-и выключены.', 'success');
            } catch (e) {
                wh.checked = !wh.checked;
                toast(e.message || 'Не удалось сохранить.', 'error');
            } finally { wh.disabled = false; }
        } });
    card.appendChild(checkField('WebHook-и включены', wh));
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '-6px 0 12px 26px' } },
        'Сохраняется сразу. По умолчанию выключено — включайте только после настройки адреса у Binotel.'));

    const urlInput = h('input', {
        type: 'text', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' },
        value: s.public_base_url || '', placeholder: 'https://clinic.example.uz',
    });
    const urlBtn = h('button', { class: 'btn', type: 'button',
        onclick: async () => {
            await run(urlBtn, async () => {
                await rpc('telephony_settings_save', { public_base_url: urlInput.value.trim() });
                state.s.public_base_url = urlInput.value.trim();
                toast('Сохранено.', 'success');
                paint();   // строка с адресом для Binotel собирается из этого поля
            });
        } }, 'Сохранить адрес');
    card.appendChild(field('Публичный адрес клиники',
        h('div', { class: 'row', style: { gap: '8px' } },
            h('div', { style: { flex: '1' } }, urlInput), urlBtn)));

    const url = webhookUrl(s.public_base_url);
    if (url) {
        card.appendChild(h('div', { style: { marginTop: '4px' } },
            h('div', { style: { fontWeight: '600', marginBottom: '4px' } }, 'Адрес для Binotel'),
            h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                h('input', { readonly: '', value: url, class: 'cell-mono',
                    style: { flex: '1', height: '34px', padding: '0 10px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontSize: '12.5px' },
                    onclick: (e) => e.target.select() }),
                h('button', { class: 'btn btn-sm', type: 'button',
                    onclick: () => { navigator.clipboard.writeText(url).then(() => toast('Адрес скопирован.', 'success')); } },
                    'Копировать'))));
    } else {
        card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
            'Укажите публичный адрес клиники (https://…) — из него собирается адрес для Binotel.'));
    }

    // Честные ограничения — прямо на экране, не в документации: у большинства
    // локальных установок публичного адреса нет, и обещать им всплывающую
    // карточку звонка было бы враньём.
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '12px', lineHeight: '1.6' } },
        h('div', null, 'WebHook-и работают, только когда клиника доступна из интернета по этому адресу. Большинство локальных установок работают без них — звонки собирает опрос.'),
        h('div', null, 'Binotel присылает события только со своих серверных адресов — приём ограничен этим списком IP, чужие запросы отбрасываются.')));

    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Globe', { size: 16 }), ' WebHook-и')),
        card);
}

// ---------------------------------------------------------------------------
// 4. Звонки → заявки — маршрут исходов звонка в колонки канбана
// ---------------------------------------------------------------------------
// Статусы здесь НЕ вписываются руками. Их два источника, и оба честные:
//   наблюдённые — то, что АТС этой клиники реально прислала (таблица calls);
//                 у Binotel нет метода «перечисли все исходы», так что это и
//                 есть настоящий ответ на вопрос «какие статусы мы получаем»;
//   вендорские  — список из документации, засеянный миграцией 077, чтобы
//                 правило можно было задать ДО первого такого звонка.
// Оба приезжают одним вызовом telephony_dispositions, уже с текущим правилом
// в каждой строке — склеивать два ответа в браузере значит однажды нарисовать
// правило напротив чужого исхода.
// MOIZVONKI_IN_TELEPHONY_V1 — выбранная строка провайдера (плитка Binotel и
// черновик «new» — null).
function selectedProvider() {
    return state.providers.find((x) => x.id === state.selected) || null;
}
// Чьи правила показывает карточка «Звонки → заявки»: 'moizvonki' при плитке
// «Моих Звонков», иначе null — общие правила основного провайдера.
function routingKind() {
    const p = selectedProvider();
    return p && (p.kind === 'moizvonki' || p.kind === 'asterisk') ? p.kind : null;   // ASTERISK_V1 — у своей АТС свои статусы
}

// ASTERISK_V1 — ПРОВЕРКА СТАТУСОВ. Станции собирают звонок из каналов по-разному,
// и верно ли программа отличает своих от пациентов, видно только по её же ответу:
// три пробных звонка — и в таблице написано, как понят каждый.
function stationCheckCard(p) {
    const body = h('div', { style: { padding: '18px' }, 'data-station-check': '' });
    const load = async () => {
        let got;
        try { got = shapeStationCalls(await rpc('telephony_station_calls', { id: p.id })); }
        catch (e) {
            clear(body);
            body.appendChild(h('div', { class: 'muted' }, isNotImplemented(e) ? 'Проверка недоступна: сервер ещё не обновлён.' : (e.message || tr('Не удалось выполнить запрос.'))));
            return;
        }
        clear(body);
        body.appendChild(h('div', { style: { fontSize: '13.5px', lineHeight: '1.6' } },
            'Сделайте три пробных звонка: между двумя сотрудниками, с мобильного в клинику и из клиники на мобильный. Каждый появится здесь, как только закончится. Если звонок сотрудника понят как звонок пациента, допишите его номер выше, в «Номера сотрудников».'));
        if (!got.live) {
            body.appendChild(h('div', { style: { marginTop: '10px', fontSize: '13.5px', color: 'var(--crit-700, #b03a3a)' }, 'data-station-off': '' },
                'Связи с АТС сейчас нет: проверьте подключение и включите опрос.'));
        }
        if (got.rows.length) {
            body.appendChild(h('table', { class: 'tbl', style: { width: '100%', marginTop: '12px' } },
                h('thead', null, h('tr', null, ...['Время', 'Кто звонил', 'Кому', 'Как понят', 'Чем закончился'].map((x) => h('th', null, x)))),
                h('tbody', null, ...got.rows.map((r) => h('tr', { 'data-station-kind': r.kind },
                    h('td', null, r.time), h('td', { class: 'cell-mono' }, r.from), h('td', { class: 'cell-mono' }, r.to),
                    h('td', null, Tag(r.kindLabel, { kind: r.tone })), h('td', null, r.outcome))))));
        } else if (got.live) {
            body.appendChild(h('div', { class: 'muted', style: { marginTop: '10px', fontSize: '13.5px' } }, 'После подключения звонков ещё не было.'));
        }
        const again = h('button', { class: 'btn btn-sm', type: 'button', 'data-station-reload': '', onclick: () => run(again, load) },
            Icon('Refresh', { size: 13 }), ' ', tr('Обновить'));
        body.appendChild(h('div', { style: { marginTop: '12px' } }, again));
    };
    load();
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Check', { size: 16 }), ' ', tr('Проверка: как поняты звонки'))),
        body);
}

// ASTERISK_V1 — что завести на самой АТС. Права — ровно те, что нужны: читать
// звонки и звонить; permit — только адрес главного компьютера.
const AMI_SAMPLE = ['[easymed]', 'secret = …', 'deny = 0.0.0.0/0.0.0.0', 'permit = 192.168.1.10/255.255.255.255', 'read = call', 'write = originate,reporting'];
function asteriskHelpCard() {
    const card = h('div', { class: 'tel-form', style: { padding: '18px' } });
    card.appendChild(h('ol', { style: { margin: '0 0 0 18px', padding: '0', lineHeight: '1.8' } },
        h('li', null, 'Это делает техник АТС. Во FreePBX и Issabel откройте раздел «Asterisk Manager Users» и добавьте пользователя.'),
        h('li', null, 'Задайте ему имя и длинный пароль. В «Permit» укажите только адрес главного компьютера клиники, в «Deny» — всех остальных.'),
        h('li', null, 'Права: чтение — call, запись — originate и reporting. Больше ничего не нужно.'),
        h('li', null, 'Откройте на АТС порт 5038 для главного компьютера. В интернет этот порт открывать нельзя.'),
        h('li', null, 'Введите адрес, имя и пароль выше, нажмите «Проверить подключение», сохраните и включите опрос. Затем сделайте пробные звонки.')));
    card.appendChild(h('div', { class: 'muted', style: { margin: '14px 0 6px', fontSize: '13.5px' } }, 'То же самое в файле manager.conf, адрес в «permit» замените на свой:'));
    card.appendChild(h('pre', { class: 'cell-mono', style: { margin: '0', padding: '12px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontSize: '12.5px', overflowX: 'auto' } }, AMI_SAMPLE.join('\n')));
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Help', { size: 16 }), ' ', tr('Как подключить'))),
        card);
}

// MOIZVONKI_IN_TELEPHONY_V1 — инструкция с бывшего отдельного экрана: у
// «Моих Звонков» нет АТС, и человек должен поставить приложение на телефоны
// сотрудников — без этого «подключение» ничего не подключает.
function mzHelpCard() {
    const card = h('div', { class: 'tel-form', style: { padding: '18px' } });
    card.appendChild(h('ol', { style: { margin: '0 0 0 18px', padding: '0', lineHeight: '1.8' } },
        h('li', null, trf('Зарегистрируйте кабинет на {site} и заведите сотрудников, чьи телефоны принимают звонки пациентов.', { site: 'moizvonki.ru' })),
        h('li', null, 'Установите приложение «Мои Звонки» на их Android-телефоны и войдите под учётной записью каждого сотрудника: приложение само отправляет звонки в кабинет.'),
        h('li', null, 'В кабинете откройте «Настройки → Интеграция» и скопируйте ключ API.'),
        h('li', null, 'Вставьте выше адрес кабинета, почту сотрудника-руководителя (ему видны звонки всех) и ключ, нажмите «Проверить подключение», затем «Сохранить подключение».'),
        h('li', null, 'Включите «Опрос включён». Звонки появятся в журнале в течение интервала опроса; пропущенные и отвеченные станут заявками CRM по правилам «Звонки → заявки» ниже.')));
    card.appendChild(h('div', { class: 'muted', style: { marginTop: '14px', fontSize: '13.5px' } },
        'Публичный адрес и webhook не нужны: сервер клиники сам спрашивает кабинет «Моих Звонков». Если телефон сотрудника был без сети, звонок приедет позже — программа заберёт его по сквозному номеру, а не по времени, и ничего не пропустит.'));
    card.appendChild(h('div', { class: 'muted', style: { marginTop: '8px', fontSize: '13.5px' } },
        'Ключ API открывает журнал звонков всех сотрудников кабинета. Не пересылайте его в чатах: на сервере он хранится в закрытой части подключения и в браузер не возвращается.'));
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Help', { size: 16 }), ' ', tr('Как подключить'))),
        card);
}

// CALL_RING_V1 — адрес, на который onlinePBX присылает события «начало / ответ /
// конец звонка»: по ним панель «Телефон» показывает блок «Звонит» в момент
// звонка. Адрес грузится ПОСЛЕ отрисовки карточки (лишний вызов не задерживает
// экран) и честно говорит, через что работает: публичный сервер Easy-Med
// (клиника за NAT) или прямой адрес клиники (если она доступна из интернета).
//
// FIX_318_V1 (C3) — «готово» значит «публичный сервер принял секрет адреса»
// (сервер: api/public-sync.js ringRelayStatus). Пока не принял (pending) —
// адрес виден, но рядом сказано, что он ещё не действует, и почему не дошёл в
// прошлый раз. Каждая причина называет, что делать. C4 — не администратору
// адрес не приходит вовсе (secrets_hidden): видно лишь, что он есть и работает ли.
function relayReasonText(reason) {
    if (reason === 'not_enrolled') return 'Клиника ещё не зарегистрирована у Easy-Med: адрес через публичный сервер появится после регистрации.';
    if (reason === 'not_enabled') return 'Easy-Med ещё не включил обмен с публичным сервером для этой клиники — обратитесь в Easy-Med.';
    if (reason === 'key_broken') return 'Файл ключа обмена повреждён — обратитесь в Easy-Med.';
    if (reason === 'no_sync_key') return 'Программа готовит ключ обмена с публичным сервером — нажмите «Проверить снова» через минуту.';
    if (reason === 'not_main') return 'Это здание — не главное: адрес через публичный сервер передаёт главное здание. Откройте этот экран там.';
    if (reason === 'no_token') return 'Адрес событий станции ещё не создан: его создаёт администратор, открыв этот экран.';
    if (reason === 'pending') return 'Адрес ещё не передан на публичный сервер: пока он не дойдёт, станция получает отказ. Программа передаёт его сама каждые 15 секунд — нажмите «Проверить снова» через минуту.';
    return 'Обмен с публичным сервером сейчас недоступен.';
}
// Последняя неудача обмена (api_sync_state.last_error) — словами, с тем, что делать.
function relayErrorText(error) {
    if (!error) return '';
    if (error === 'offline') return 'Последняя попытка: нет связи с публичным сервером — проверьте интернет на этом компьютере.';
    if (error === 'unauthorized') return 'Последняя попытка: публичный сервер не принял ключ обмена — обратитесь в Easy-Med.';
    if (error === 'paused') return 'Последняя попытка: обмен приостановлен (срок лицензии) — обратитесь в Easy-Med.';
    return 'Последняя попытка не удалась — программа повторит сама.';
}

function ringAddressCard() {
    const body = h('div', { style: { padding: '18px' }, 'data-ring-card': '' },
        h('div', { class: 'muted', style: { fontSize: '13.5px' } }, 'Загружаем…'));
    const addrRow = (label, url, attr) => h('div', { style: { marginTop: '10px' } },
        h('div', { style: { fontWeight: '600', marginBottom: '4px' } }, label),
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
            h('input', { readonly: '', value: url, class: 'cell-mono', [attr]: '',
                style: { flex: '1', height: '34px', padding: '0 10px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontSize: '12.5px' },
                onclick: (e) => e.target.select() }),
            h('button', { class: 'btn btn-sm', type: 'button',
                onclick: () => { navigator.clipboard.writeText(url).then(() => toast('Адрес скопирован.', 'success')); } },
                'Копировать')));
    const note = (text, extra = {}) => h('div', { class: 'muted', style: { fontSize: '13.5px', marginTop: '10px', lineHeight: '1.6' }, ...extra }, text);
    // FIX_318_V1 (C3) — причина, последняя неудача и код ключа для Easy-Med.
    const reasonBlock = (info) => {
        body.appendChild(note(relayReasonText(info.relay_reason), { 'data-ring-reason': info.relay_reason || '' }));
        if (info.relay_reason === 'pending' && relayErrorText(info.relay_error)) body.appendChild(note(relayErrorText(info.relay_error), { 'data-ring-error': info.relay_error }));
        if (info.relay_reason === 'not_enabled' && info.key_code) {
            body.appendChild(note(trf('Назовите Easy-Med код ключа обмена: {code}. После включения адрес заработает со следующей сверкой лицензии (до часа).', { code: info.key_code }), { 'data-ring-key-code': info.key_code }));
        }
        if (info.relay_reason === 'pending' || info.relay_reason === 'no_sync_key' || info.relay_reason === 'not_enabled') {
            const again = h('button', { class: 'btn btn-sm', type: 'button', 'data-ring-recheck': '', style: { marginTop: '8px' },
                onclick: async () => { await run(again, async () => { paintInfo(await rpc('telephony_ring_info', {})); }); } }, 'Проверить снова');
            body.appendChild(h('div', null, again));
        }
    };
    const paintInfo = (info) => {
        clear(body);
        body.appendChild(h('div', { style: { fontSize: '13.5px', lineHeight: '1.6' } },
            'Станция присылает события «начало звонка», «начавшийся разговор» и «завершение звонка», и панель «Телефон» показывает входящего с именем пациента через 1–3 секунды после начала звонка на трубке.'));
        // FIX_318_V1 (C4) — не администратору: есть ли адрес и работает ли он, без самого адреса и без смены.
        if (info.secrets_hidden) {
            body.appendChild(note(info.ring_token_set
                ? 'Адрес событий станции настроен. В адресе — секрет: увидеть и сменить его может только администратор.'
                : 'Адрес событий станции ещё не создан: его создаёт администратор, открыв этот экран.', { 'data-ring-hidden': '' }));
            if (!info.ring_token_set) return;
            if (info.relay_ready) body.appendChild(note('Адрес через публичный сервер Easy-Med работает.', { 'data-ring-reason': '' }));
            else reasonBlock(info);
            return;
        }
        if (info.relay_ready) {
            body.appendChild(addrRow('Адрес для кабинета onlinePBX', info.relay_url, 'data-ring-relay-url'));
            body.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '6px', lineHeight: '1.6' } },
                'В кабинете onlinePBX: Сервисы → Интеграция → Webhooks → «Добавить», вставьте адрес и отметьте три события. Адрес ведёт на публичный сервер Easy-Med: клиника заберёт события сама.'));
        } else if (info.relay_reason === 'pending' && info.relay_url) {
            // FIX_318_V1 (C3) — адрес верный, но сервер его ещё не знает: вписать в кабинет можно уже сейчас.
            body.appendChild(addrRow('Адрес для кабинета onlinePBX', info.relay_url, 'data-ring-relay-url'));
            reasonBlock(info);
        } else {
            reasonBlock(info);
            if (info.direct_url) {
                body.appendChild(addrRow('Прямой адрес клиники (нужен доступ из интернета)', info.direct_url, 'data-ring-direct-url'));
            } else {
                body.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginTop: '6px', lineHeight: '1.6' } },
                    'Прямой адрес появится, если указать публичный адрес клиники в настройках вебхуков Binotel (плитка Binotel): он нужен, только когда клиника доступна из интернета.'));
            }
        }
        const rotate = h('button', { class: 'btn btn-sm', type: 'button', 'data-ring-rotate': '',
            onclick: async () => {
                if (!window.confirm(tr('Сгенерировать новый адрес? Прежний перестанет работать — его нужно будет заменить в кабинете станции.'))) return;
                await run(rotate, async () => {
                    const next = await rpc('telephony_ring_token_rotate', {});
                    toast('Адрес обновлён — замените его в кабинете станции.', 'success');
                    paintInfo(next);
                });
            } }, 'Сгенерировать заново');
        body.appendChild(h('div', { style: { marginTop: '12px' } }, rotate));
    };
    (async () => {
        try { paintInfo(await rpc('telephony_ring_info', {})); }
        catch (e) {
            clear(body);
            body.appendChild(h('div', { class: 'muted', style: { fontSize: '13.5px' } },
                isNotImplemented(e) ? 'Сервер старее экрана: обновите программу, чтобы получать события звонков.' : trf('Адрес недоступен: {msg}', { msg: (e && e.message) || '' })));
        }
    })();
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Bell', { size: 16 }), ' ', tr('События звонков — блок «Звонит»'))),
        body);
}

function routingCard() {
    refs.routingBody = h('div');
    paintRouting();
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Headset', { size: 16 }), ' ', tr('Звонки → заявки'),
            routingKind() ? [' · ', providerLabel(routingKind())] : null)),   // MOIZVONKI_IN_TELEPHONY_V1, ASTERISK_V1
        refs.routingBody);
}

async function loadRouting() {
    // MOIZVONKI_IN_TELEPHONY_V1 — при плитке «Моих Звонков» читаются их строки
    // (RPC принимает provider с 2026-10-17); ответ, догнавший уже другую
    // плитку, выбрасывается — иначе правила Binotel легли бы под заголовок
    // «Мои Звонки».
    const kind = routingKind();
    state.routingFor = kind;
    try {
        // Один заход, два вопроса: какие исходы бывают (со своими правилами)
        // и в какие колонки их вообще можно класть. Колонки живут в CRM и
        // читаются её же RPC — второй список колонок здесь разошёлся бы с
        // доской в первый же раз, когда владелец переименует колонку.
        const [disp, cfg] = await Promise.all([
            rpc('telephony_dispositions', kind ? { provider: kind } : {}),   // MOIZVONKI_IN_TELEPHONY_V1
            rpc('crm_config_get', {}),
        ]);
        if (state.routingFor !== kind) return;   // MOIZVONKI_IN_TELEPHONY_V1 — ответ устарел
        state.routing = routingRowsFor(kind, shapeDispositions(disp));
        // Только видимые: правило, ведущее в скрытую колонку, сервер и так
        // отказывается сохранять (saveRouting) — заявка легла бы туда, где её
        // никто не увидит, что для клиники неотличимо от потерянной заявки.
        state.stages = shapeConfig(cfg).stages.filter((s) => s.is_active);
        state.routingError = null;
    } catch (e) {
        state.routing = null;
        state.routingError = e;
    }
    if (refs.routingBody) paintRouting();
}

function paintRouting() {
    const box = refs.routingBody;
    if (!box) return;
    clear(box);

    if (state.routingError) {
        box.appendChild(h('div', { class: 'muted', style: { padding: '24px' } },
            isNotImplemented(state.routingError)
                ? 'Маршрут звонков недоступен: сервер ещё не обновлён.'
                // Две РАЗНЫЕ текстовые дети, а не склейка: h() прогоняет tr()
                // по каждой строке-источнику отдельно, и «…маршрут: <ошибка>»
                // одним куском не нашлось бы в словаре никогда.
                : ['Не удалось загрузить маршрут: ', state.routingError.message]));
        return;
    }
    if (state.routing === null) {
        box.appendChild(h('div', { class: 'muted', style: { padding: '24px' } }, 'Загрузка…'));
        return;
    }

    // MOIZVONKI_IN_TELEPHONY_V1 — у «Моих Звонков» своя подводка и свои строки;
    // у общих правил — честная оговорка, что «Мои Звонки» в них не входят.
        // Один словарь на всех: исход любой АТС переводится в эти же слова,
        // поэтому правило задаётся один раз, а не на каждого провайдера.
    const mz = state.routingFor === 'moizvonki';
    const mzExists = state.providers.some((x) => x.kind === 'moizvonki');
    const ast = state.routingFor === 'asterisk';   // ASTERISK_V1
    const astExists = state.providers.some((x) => x.kind === 'asterisk');
    const pbxExists = state.providers.some((x) => x.kind !== 'moizvonki' && x.kind !== 'asterisk');
    box.appendChild(h('div', { class: 'muted tel-route-note', style: { padding: '18px 18px 0' } },
        mz
            ? ['Каждый входящий звонок с телефонов сотрудников открывает карточку заявки по этим правилам; второй звонок того же человека в ближайшие три дня дописывается в его открытую карточку, а не заводит новую. Запись разговора остаётся в карточке — в её журнале звонков есть «Прослушать».',
                ' ', 'Правила остальных линий — у их плиток выше.']
            : ast ? ['Это статусы вашей АТС. Решите, из какого система сама делает заявку. Звонков между сотрудниками здесь нет: в CRM они не попадают.',
                ' ', 'Правила остальных линий — у их плиток выше.']
            : ['Телефония сообщает, чем закончился каждый звонок. Здесь решается, из каких звонков система сама делает заявку и в какую колонку её кладёт.',
                pbxExists ? [' ', 'Правила общие для всех подключённых АТС.'] : null,
                astExists ? [' ', 'У своей АТС на Asterisk свои правила: выберите её плитку выше.'] : null,
                mzExists ? [' ', 'У «Моих Звонков» свои правила: выберите их плитку выше.'] : null]));

    if (!state.routing.length) {
        // Ни одного звонка и ни одного правила: у свежей установки такого не
        // бывает (миграция засевает вендорский список), поэтому сюда попадают
        // только клиники с вычищенной таблицей — и им нужна спокойная фраза,
        // а не пустая таблица.
        box.appendChild(h('div', { class: 'empty', style: { padding: '30px 20px' } },
            h('p', null, 'Исходов звонков пока нет.'),
            h('p', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
                'Они появятся сами, как только Binotel пришлёт первый звонок.')));
        box.appendChild(routingFootnote());
        return;
    }

    const tb = h('tbody');
    for (const r of state.routing) {
        // Исход, для которого у экрана нет русского слова, dispositionRu
        // возвращает сырым кодом — и тогда строка ниже его не повторяет.
        // Три SMS-* правила все называются «SMS» и различаются ТОЛЬКО кодом,
        // поэтому для известных исходов код обязателен.
        const ru = state.routingFor === 'moizvonki' ? mzOutcomeLabel(r.disposition) : dispositionRu(r.disposition);   // MOIZVONKI_IN_TELEPHONY_V1
        const nameIsCode = ru === r.disposition;
        // Список действий управляет списком колонок: у «не создавать» колонки
        // нет, и поле выключается, а не притворяется, что выбор ещё важен.
        const stageSel = h('select', { class: 'tel-route-stage', 'data-route-select': 'stage', disabled: r.action !== 'create' },
            ...state.stages.map((st) => h('option', { value: st.key, selected: r.stage_key === st.key }, st.label)));
        stageSel.addEventListener('change', () => { r.stage_key = stageSel.value; });

        const actionSel = h('select', { class: 'tel-route-action', 'data-route-select': 'action' },
            ...ROUTING_ACTIONS.map((a) => h('option', { value: a.value, selected: r.action === a.value }, a.label)));
        actionSel.addEventListener('change', () => {
            r.action = actionSel.value;
            // Переключение на «создать заявку» без колонки собрало бы правило,
            // которое сервер откажется сохранять. Кладём в первую видимую —
            // владелец переставит, а правило до тех пор валидно.
            if (r.action === 'create' && !state.stages.some((st) => st.key === r.stage_key)) {
                r.stage_key = state.stages.length ? state.stages[0].key : null;
            }
            paintRouting();
        });

        tb.appendChild(h('tr', null,
            h('td', null,
                h('div', { class: r.seen_count ? null : 'tel-route-unseen' },
                    ru,
                    // «Новое» — исход, которого нет ни в одном правиле: Binotel
                    // придумал его после установки. Такой звонок сейчас не
                    // создаёт НИЧЕГО, и владелец должен узнать об этом здесь,
                    // а не через три недели по отсутствию карточек.
                    r.documented ? null : [' ', Tag('новое', { kind: 'warn' })]),
                // Сырой код остаётся на виду: им говорят поддержка Binotel и
                // журнал звонков, а исход, которого экран не знает, только им
                // и опознаётся.
                h('div', { class: 'cell-mono muted tel-route-code' },
                    ...(nameIsCode ? [] : [r.disposition, ' · ']),
                    // Число и слово — РАЗНЫЕ текстовые дети: tr() ищет перевод
                    // по всей строке-источнику, и склеенное «15 звонков» не
                    // нашлось бы в словаре никогда, а «звонков» находится.
                    ...(r.seen_count
                        ? [String(r.seen_count), ' ', pluralRu(r.seen_count, 'звонок', 'звонка', 'звонков')]
                        : [h('span', { class: 'tel-route-unseen' }, 'ещё не встречалось')]))),
            h('td', null, actionSel),
            h('td', null, stageSel),
        ));
    }

    box.appendChild(h('table', { class: 'tbl tel-route-tbl', style: { width: '100%' } },
        h('thead', null, h('tr', null,
            h('th', null, 'Исход звонка'),
            h('th', null, 'Что делать'),
            h('th', null, 'В какую колонку'))),
        tb));

    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button',
        onclick: () => run(saveBtn, async () => {
            const routing = state.routing.map((r) => ({
                // Какая АТС — из настроек этого же экрана: строка правила
                // ключуется по (provider, disposition), и второй вендор
                // когда-нибудь — это данные, а не миграция.
                provider: state.routingFor || (state.s && state.s.provider) || 'binotel',   // MOIZVONKI_IN_TELEPHONY_V1 — свои строки у «Моих Звонков»
                disposition: r.disposition,
                action: r.action,
                // «Не создавать» колонку не хранит: правилу, которое ничего не
                // создаёт, некуда её класть, а сохранённый ключ воскресил бы
                // имя удалённой колонки при следующем чтении.
                stage_key: r.action === 'create' ? r.stage_key : null,
            }));
            const v = validateRouting(routing, state.stages, tr);
            if (!v.ok) { toast(v.error, 'warn'); return; }
            await rpc('crm_config_save', { routing });
            toast('Маршрут сохранён.', 'success');
            // Перечитываем, а не догадываемся: значок «новое» и признак
            // «вендорский» считает сервер, и у исхода, которому правило
            // только что задали, значка больше быть не должно.
            await loadRouting();
        }) }, Icon('Check', { size: 13 }), ' ', tr('Сохранить маршрут'));
    box.appendChild(h('div', { class: 'row', style: { gap: '8px', padding: '14px 18px 0' } }, saveBtn));
    box.appendChild(routingFootnote());
}

// Честное ограничение прямо на экране, а не в документации: эти правила не
// делают ничего, пока модуль «Колл-центр» не подключён и опрос звонков не
// включён — иначе звонки в систему не попадают и заявки создавать не из чего.
function routingFootnote() {
    return h('div', { class: 'muted tel-route-note', style: { padding: '12px 18px 18px' } },
        'Правила работают, только пока подключён модуль «Колл-центр» и включён опрос звонков выше — иначе звонки в систему не попадают и заявки создавать не из чего.');
}

// ---------------------------------------------------------------------------
// 5. Последние звонки — доказательство жизни интеграции
// ---------------------------------------------------------------------------
function callsCard() {
    refs.callsBody = h('div');
    paintCalls();
    return h('div', { class: 'card' },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Headset', { size: 16 }), ' ', tr('Последние звонки'))),
        refs.callsBody);
}


async function loadCalls() {
    try {
        state.calls = shapeCalls(await rpc('telephony_recent_calls', {}));
        state.callsError = null;
    } catch (e) {
        state.calls = null;
        state.callsError = e;
    }
    if (refs.callsBody) paintCalls();
}

function paintCalls() {
    const box = refs.callsBody;
    if (!box) return;
    clear(box);

    if (state.callsError) {
        box.appendChild(h('div', { class: 'muted', style: { padding: '24px' } },
            isNotImplemented(state.callsError)
                ? 'Список звонков недоступен: сервер ещё не обновлён.'
                : trf('Не удалось загрузить звонки: {msg}', { msg: state.callsError.message })));
        return;
    }
    if (state.calls === null) {
        box.appendChild(h('div', { class: 'muted', style: { padding: '24px' } }, 'Загрузка…'));
        return;
    }
    if (!state.calls.length) {
        box.appendChild(h('div', { class: 'empty', style: { padding: '34px 20px' } },
            h('p', null, 'Звонков пока нет.'),
            h('p', { class: 'muted', style: { fontSize: '12.5px', marginTop: '4px' } },
                'Включите опрос — новые звонки появятся здесь сами.')));
        return;
    }

    const tb = h('tbody');
    for (const c of state.calls) {
        tb.appendChild(h('tr', null,
            h('td', { class: 'muted', style: { fontSize: '12.5px', whiteSpace: 'nowrap' } }, c.time),
            // Стрелку направления несёт сама иконка (PhoneIn/PhoneOut);
            // слово рядом — для читалки и для того, кто не выучил стрелки.
            h('td', { style: { whiteSpace: 'nowrap' } },
                h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                    Icon(c.direction.icon, { size: 14 }), c.direction.label)),
            h('td', { class: 'muted', style: { fontSize: '12.5px', whiteSpace: 'nowrap' } }, c.provider),
            h('td', { class: 'cell-mono', style: { fontSize: '12.5px' } }, c.external),
            h('td', null, c.patient_id
                ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button',
                    onclick: () => openPatient(c) },
                    c.patient_name || 'Карта пациента')
                : DASH),
            h('td', { class: 'cell-mono', style: { fontSize: '12.5px' } }, c.duration),
            h('td', null, c.disposition),
        ));
    }
    box.appendChild(h('table', { class: 'tbl', style: { width: '100%' } },
        h('thead', null, h('tr', null,
            h('th', null, 'Время'),
            // НЕ голое «Направление»: этот исходный ключ уже занят в словаре
            // медицинским «Referral», и tr() перевёл бы шапку не тем словом.
            h('th', null, 'Направление звонка'),
            h('th', null, 'АТС'),
            h('th', null, 'Номер'),
            h('th', null, 'Пациент'),
            h('th', null, 'Длительность'),
            h('th', null, 'Итог'))),
        tb));
}

// Карта открывается так же, как из CRM (crm.js): добираем пациента из базы и
// отдаём navigate('patient-card', {...}) — журнал звонков хранит только id.
async function openPatient(c) {
    try {
        const { data, error } = await supabase.from('patients')
            .select('id, full_name, mrn, phone').eq('id', c.patient_id).single();
        if (error || !data) { toast('Не удалось открыть карту.', 'fail'); return; }
        if (refs.onNavigate) refs.onNavigate('patient-card', { id: data.id, full_name: data.full_name, mrn: data.mrn, phone: data.phone });
    } catch (_) {
        toast('Не удалось открыть карту.', 'fail');
    }
}

// Одна кнопка за раз: два параллельных сохранения настроек — это гонка,
// в которой побеждает случайное (дословно правило telegram-settings.js).
async function run(btn, fn) {
    if (state.busy) return;
    state.busy = true;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '…';
    try { await fn(); }
    catch (e) { toast(e.message || 'Не удалось выполнить операцию.', 'error'); }
    finally {
        state.busy = false;
        try { btn.disabled = false; btn.textContent = label; } catch (_) { /* перерисовано */ }
    }
}
