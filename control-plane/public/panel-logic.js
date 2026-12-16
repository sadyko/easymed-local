// CONTROL_PLANE_PANEL_V1 — every decision the panel makes, kept pure and DOM-
// free so it is testable with plain `node --test`, no browser/jsdom needed.
// panel-clinics.js / panel-requests.js / panel.js call these; they hold no
// decisions of their own beyond "call the right pure function and paint the
// result" — see panel-logic.test.js for the behaviour this pins.

// Mirrors SELLABLE_MODULES in server/services/rpc/licence.js (the one real
// vocabulary the clinic app and admin.js both key off). There is no admin
// route today that publishes this list to the panel over HTTP, so this is a
// small, deliberately duplicated constant rather than a derived one — if
// SELLABLE_MODULES ever grows a key, this needs a matching edit.
//
// That prediction came true on 2026-08-23: 'callcenter' was added server-side
// with the Binotel integration, and the panel — holding this stale copy —
// showed no toggle for it, so the owner could not sell the module even though
// every server route already accepted it. The duplication is the cost of
// having no list-publishing route; the fix is to edit BOTH places in the same
// commit, always. (A /cp/v1/admin/modules route that derives this list would
// retire the problem — worth doing the next time this file is touched.)
//
// Passed through moduleToggles() UNFILTERED (marketing included) so that
// function's own exclusion is what actually gets exercised, rather than
// trusting every caller to remember to filter first.
export const SELLABLE_MODULES = ['crm', 'telegram', 'marketing', 'callcenter', 'ai'];   // AI_CHAT_V1

function parseDate(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

function asMs(now) {
  return now instanceof Date ? now.getTime() : new Date(now).getTime();
}

/** "2 h ago" / "5 days ago" / "never" — human-readable, never a raw ISO string. */
export function formatLastSeen(lastSeenIso, now = new Date()) {
  const t = parseDate(lastSeenIso);
  if (t === null) return 'never';
  const diffMs = Math.max(0, asMs(now) - t);
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} h ago`;
  const days = Math.floor(hr / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

const MODULE_LABELS = { crm: 'CRM', telegram: 'Telegram', callcenter: 'Колл-центр', ai: 'ИИ-помощник' };   // AI_CHAT_V1

function moduleLabel(key) {
  return MODULE_LABELS[key] || (key.charAt(0).toUpperCase() + key.slice(1));
}

// MARKETING_NOT_OFFERABLE_V1 (panel side) — mirrors OFFERABLE_MODULES in
// server/routes/admin.js: no screen exists for it in the clinic app, and the
// API rejects granting it even if this UI somehow offered it. Filtered here,
// unconditionally, so a stray marketing entry in either `allSellable` or
// `granted` can never produce a chip that always fails when clicked.
export function moduleToggles(allSellable, granted) {
  const grantedSet = new Set(Array.isArray(granted) ? granted : (granted instanceof Set ? granted : []));
  return [...(allSellable || [])]
    .filter((key) => key !== 'marketing')
    .sort()
    .map((key) => ({ key, label: moduleLabel(key), granted: grantedSet.has(key) }));
}

// LEGACY_MARKETING_VISIBILITY_V1 — moduleToggles() above never renders a
// marketing chip, by design. But server/routes/admin.js's revoke path
// deliberately checks the FULL sellable vocabulary, not the offerable
// subset — so if a stray 'marketing' grant ever exists (hand-edited data, a
// bug elsewhere), the SERVER still lets it be revoked even though this panel
// gives it no toggle. This flag lets the detail view say so as a read-only
// fact instead of either silently hiding it or offering a button that
// implies it could be re-granted.
export function hasUnmanageableMarketingGrant(granted) {
  if (Array.isArray(granted)) return granted.includes('marketing');
  if (granted instanceof Set) return granted.has('marketing');
  return false;
}

// MARKETING_NOT_OFFERABLE_V1 (requests inbox) — a lead can legitimately ask
// for 'marketing' (module_request's own vocabulary is the full
// SELLABLE_MODULES set), but POST /requests/:id/grant always 400s for it —
// see admin.js's own attack test. The inbox must not render a Grant button
// that is guaranteed to fail; this is the one-key version of the same rule
// moduleToggles() enforces for the whole clinic-detail vocabulary.
export function isGrantable(moduleKey) {
  return moduleKey !== 'marketing';
}

function todayStr(now) {
  const d = now instanceof Date ? now : new Date(now);
  return d.toISOString().slice(0, 10);
}

/**
 * { label, tone } for the subscription column/badge. `tone` is 'ok' | 'danger'.
 *
 * subscription_until is inclusive of the day itself (matches
 * services/checkin.js's own isEntitled) — only a date strictly before today
 * is actually a problem. An 'active' row whose date HAS lapsed must read as
 * a problem, never as a healthy "Active" — that is the whole reason this
 * function exists instead of the view just echoing the raw column.
 */
export function subscriptionBadge(subscription, until, now = new Date()) {
  if (subscription !== 'active') return { label: 'Unpaid', tone: 'danger' };
  if (!until) return { label: 'Active', tone: 'ok' };
  if (until < todayStr(now)) return { label: `Active — expired ${until}`, tone: 'danger' };
  return { label: `Active · paid until ${until}`, tone: 'ok' };
}

// Codes read aloud over a phone (enrollment: EM-XXXX-XXXX, unlock:
// XXXXX-XXXXX — see enrollment.js / control/unlock.js) are shown "large,
// monospaced, letter-spaced", grouped exactly as the server formatted them —
// never reflowed into a different grouping than what the owner is meant to
// read out.
export function codeGroups(code) {
  return String(code || '').split('-').filter(Boolean);
}

// EMPTY_MEANS_NO_DATE_V1 — an <input type="date"> reports '' when cleared.
// That must serialise to null (no end date), never to "" and never silently
// to today — an admin who explicitly picks today's date in the picker IS
// saying "paid through today", which is a different, distinguishable fact
// from never having set a date at all.
export function subscriptionUntilPayload(rawValue) {
  const v = typeof rawValue === 'string' ? rawValue.trim() : '';
  return v === '' ? null : v;
}

// --- STATS_V1 (docs/plans/2026-08-22-statistics.md) -------------------------
//
// The Statistics card: a checkbox list editing collect_set, and the latest
// reported numbers. Same split as everything above — the view (panel-clinic-
// detail.js) only calls these and paints the result.

// Which of the CURRENT catalogue's counter names should render checked, given
// a clinic's own collect_set. null/undefined means "never touched" — the
// server-side default is every known counter (see services/checkin.js's
// resolveCollectSet), so the checkbox list must show that same default as
// all-checked, not all-UNchecked — an empty picklist would look identical to
// "collect nothing", which is a real, different, explicit choice (a real
// array, even an empty one). Filtered against counterNames on the way in too:
// a stale collect_set entry naming a since-removed counter must not produce
// a checkbox for a row that no longer exists in the list being rendered.
export function counterCheckedState(counterNames, collectSet) {
  const names = Array.isArray(counterNames) ? counterNames : [];
  if (collectSet === null || collectSet === undefined) return new Set(names);
  const picked = Array.isArray(collectSet) ? collectSet : [];
  return new Set(picked.filter((n) => names.includes(n)));
}

// Turns a clinic's latest_stats object (from GET /admin/clinics/:id) plus the
// current /admin/counters catalogue into rows ready to render, sorted by
// name for a stable display order. A reported name the catalogue no longer
// has (removed in a later release — see this task's own attack list) still
// gets a row: its raw key stands in for the missing describe text, rather
// than the row vanishing or the view throwing on a lookup miss.
export function statsRows(latestStats, counters) {
  const describeByName = new Map((Array.isArray(counters) ? counters : []).map((c) => [c.name, c.describe]));
  const stats = latestStats && typeof latestStats === 'object' ? latestStats : {};
  return Object.keys(stats)
    .sort()
    .map((name) => ({ name, describe: describeByName.get(name) || name, value: stats[name] }));
}

// --- CONTROL_PLANE_V2: the board's bands -------------------------------------
//
// Every rule the card board applies lives here, as a pure function with a test,
// for the same reason the rest of this file does: a rule embedded in a render
// function can only be checked by looking at a screen.

export const QUIET_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
export const EXPIRING_WITHIN_DAYS = 30;
export const FAR_BEHIND_RELEASES = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

// Whole days from `now` to a YYYY-MM-DD, inclusive of the day itself — matching
// subscriptionBadge() above and services/checkin.js's own parseDateOnly, which
// is what actually decides whether a licence is re-armed. Null for anything
// unparseable, so a malformed date never becomes a confident countdown.
function daysUntilDateOnly(until, now) {
  if (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(until)) return null;
  const end = Date.parse(until + 'T00:00:00Z');
  if (Number.isNaN(end)) return null;
  const today = Date.parse(now.toISOString().slice(0, 10) + 'T00:00:00Z');
  return Math.round((end - today) / DAY_MS);
}

/**
 * Why this clinic is in the "needs attention" band, in the owner's words.
 * An empty array means nothing is wrong.
 */
export function attentionReasons(clinic, now = new Date()) {
  const out = [];

  if (!clinic.last_seen_at) {
    // Distinct from "gone quiet": these never arrived at all. The live registry
    // holds three — enrollment codes issued in August and never claimed.
    out.push('never installed');
  } else {
    const seen = Date.parse(clinic.last_seen_at);
    if (Number.isFinite(seen) && now.getTime() - seen > QUIET_AFTER_MS) out.push('gone quiet');
  }

  if (clinic.subscription !== 'active') {
    out.push('unpaid');
  } else {
    const days = daysUntilDateOnly(clinic.subscription_until, now);
    if (days !== null && days <= EXPIRING_WITHIN_DAYS) {
      out.push(days < 0 ? 'subscription lapsed' : `subscription ends in ${days} days`);
    }
  }

  // null means the clinic has never reported a version — unknown distance. An
  // unknown is not an alarm.
  if (typeof clinic.versions_behind === 'number' && clinic.versions_behind >= FAR_BEHIND_RELEASES) {
    out.push('far behind on updates');
  }

  // PUBLIC_LICENCE_V1 — the clinic's online-booking key changed (a new computer,
  // a reinstall — or a copied install_token). Nothing happens until a human
  // accepts it on the clinic's page, so the board must say so. Several new
  // keys from one install (step 8c review) cannot be accepted at all — that is
  // a possible copy of the clinic's data, and the board says that instead.
  if (clinic.api_key_competing) out.push('several new API keys — possible copy');
  else if (clinic.api_key_pending) out.push('new API key waiting');

  return out;
}

/** 'retired' | 'attention' | 'live' — which band this card is drawn in. */
export function clinicBand(clinic, now = new Date()) {
  // Retired first and unconditionally: a retired clinic is not a problem to
  // solve, it is a decision already taken. Ranking it by its faults would fill
  // the top of the board with clinics the owner has finished with.
  if (!clinic.active) return 'retired';
  return attentionReasons(clinic, now).length > 0 ? 'attention' : 'live';
}

// RETIRE_WORDING_V1 — one sentence for one concept, used by both
// panel-card-menu.js's kebab-menu confirm() and panel-clinic-detail.js's own
// "Retire clinic" button, so the two places that can retire a clinic never
// say two different things about what retiring does. Branches on whether the
// clinic has ever checked in: a clinic that never enrolled has no licence
// sitting on any machine and will never have "another check-in" to speak
// of — telling the owner it "keeps working until its licence runs out"
// would read as a promise that hasn't happened yet, when in fact retiring
// takes effect immediately. `now` is accepted only for symmetry with the
// other clinic-shaped functions above; the wording itself does not depend
// on it.
export function retireConfirmText(clinic) {
  if (!clinic.last_seen_at) {
    return `Retire "${clinic.name}"? This clinic was never installed, so retiring it takes effect immediately. This cannot be undone from here.`;
  }
  return `Retire "${clinic.name}"? The clinic keeps working normally until its current licence runs out — this only stops it from renewing again. This cannot be undone from here.`;
}

// KEY_REPLACEMENT_V1 — the question before a new key is issued for an existing clinic.
export function newKeyConfirmText(clinic) {
  if (!clinic.last_seen_at) {
    return `Make a new key for "${clinic.name}"? The key given earlier stops working.`;
  }
  return `Make a new key for "${clinic.name}"? Its current computer keeps working until the new key is entered. After that only the computer with the new key renews its licence; the old one can still run on its saved licence for up to 14 days. Modules, paid date and history stay.`;
}

/** KEY_REPLACEMENT_V1 — the key waiting to be entered: null, or { expired, issuedAt, validUntil }. */
export function waitingKey(clinic, now = Date.now()) {
  if (!clinic || !clinic.key_issued_at) return null;
  return { expired: !(Date.parse(clinic.key_valid_until) > now), issuedAt: clinic.key_issued_at, validUntil: clinic.key_valid_until };
}

const clinicNameKey = (name) => String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/**
 * KEY_REPLACEMENT_V1 — a working clinic already carries this name. Creating a
 * second one is almost always "they need a new key", and the second one starts
 * without modules, paid date and history.
 */
export function clinicWithSameName(clinics, name) {
  const key = clinicNameKey(name);
  return key ? (clinics || []).find((c) => c.active && clinicNameKey(c.name) === key) || null : null;
}

/** The chip beside a clinic's version, or null when the distance is unknown. */
export function versionChip(versionsBehind) {
  if (typeof versionsBehind !== 'number' || !Number.isFinite(versionsBehind)) return null;
  if (versionsBehind <= 0) return { label: 'current', tone: 'ok' };
  if (versionsBehind >= FAR_BEHIND_RELEASES) return { label: 'far behind', tone: 'bad' };
  return { label: `${versionsBehind} behind`, tone: 'warn' };
}

/**
 * A counter for the card's stats strip. Absent reads as an em dash, NEVER as 0:
 * "0 billed today" is a different and alarming claim from "this clinic does not
 * report that figure" — and three clinics on the live registry report nothing
 * at all.
 */
export function formatStat(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000) {
    return String(Number((value / 1_000_000).toFixed(1))) + 'M';
  }
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** "31 Aug 2026", or "date unknown" — migration 010 deliberately backfills nothing. */
export function formatRetiredAt(iso) {
  if (!iso) return 'date unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'date unknown';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

// --- PUBLIC_LICENCE_V1: the "Online booking / API" card ----------------------
//
// What partners (med24.uz, Symptex, the clinic's own site) get for this clinic,
// in the owner's words. The code comes from the server (services/public-api.js
// partnersSee — the same rule that builds the public server's feed).
const PARTNERS_SEE = {
  visible: { label: 'Partners see this clinic', tone: 'ok' },
  off:     { label: 'Hidden from partners — online booking is switched off', tone: 'muted' },
  no_key:  { label: "Hidden from partners — waiting for the clinic's API key", tone: 'warn' },
  unpaid:  { label: 'Hidden from partners — they get "temporarily unavailable" (unpaid)', tone: 'danger' },
  retired: { label: 'Hidden from partners — clinic retired', tone: 'danger' },
};
export function partnersSeeText(code) {
  return PARTNERS_SEE[code] || { label: 'Unknown — reload the page', tone: 'danger' };
}

/** "46de4fe9…696a" — a partner key's SHA-256, short enough to recognise. */
export function shortFp(fp) {
  if (typeof fp !== 'string' || !fp) return '—';
  return fp.length > 12 ? fp.slice(0, 8) + '…' + fp.slice(-4) : fp;
}

/**
 * The clinic's API (sync) key code: the first 8 hex of its fingerprint as
 * "xxxx-xxxx" — the same code the clinic's own Settings → API screen shows and
 * the server computes (control-plane/server/services/public-api.js keyCode;
 * panel-public-api.test.js pins the two equal). Read out on the phone.
 */
export function keyCode(fp) {
  if (typeof fp !== 'string' || !/^[0-9a-f]{32}$/.test(fp)) return '—';
  return fp.slice(0, 4) + '-' + fp.slice(4, 8);
}

/**
 * What the clinic's computer was last told, in one line. partnersSee (the
 * server's code, apiViewOf.partners_see) matters because an unpaid or retired
 * clinic is issued no licence at all (plan 8c R14): without it the card would
 * say "has not checked in" about a clinic that checks in every hour.
 */
export function licenceLine(licence, partnersSee) {
  if (!licence || !licence.issued_at) {
    if (partnersSee === 'unpaid') return 'No licence is issued while the clinic is unpaid (the clinic keeps the one it has).';
    if (partnersSee === 'retired') return 'No licence is issued to a retired clinic.';
    return 'No licence issued with these settings yet — the clinic has not checked in since.';
  }
  const api = licence.api_sync_key ? `online booking on (key ${keyCode(licence.api_sync_key)})` : 'online booking off';
  const when = `issued ${formatRetiredAt(licence.issued_at)} ${String(licence.issued_at).slice(11, 16)} UTC`;
  if (partnersSee === 'unpaid') return `Clinic's last licence, ${when}: ${api}. No new licence is issued while the clinic is unpaid.`;
  return `Clinic's licence, ${when}: ${api}.`;
}

// The partner-key shape, mirrored from public/js/shared/api-connections.js
// KEY_RE (the panel is served from control-plane/public and cannot import it).
// panel-public-api.test.js pins the two sources equal.
export const PARTNER_KEY_RE = new RegExp('^em_live_[ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789]{32}$');
const HASH_RE = /^[0-9a-fA-F]{64}$/;

/**
 * What the owner pasted into "Block a partner key": the key itself (to be
 * hashed HERE, in the browser — the key never travels to the server), its
 * SHA-256, or neither.
 * @returns {{kind:'key', value:string} | {kind:'hash', value:string} | {kind:'bad'}}
 */
export function revocationInput(text) {
  const v = typeof text === 'string' ? text.trim() : '';
  if (PARTNER_KEY_RE.test(v)) return { kind: 'key', value: v };
  if (HASH_RE.test(v)) return { kind: 'hash', value: v.toLowerCase() };
  return { kind: 'bad' };
}

/** SHA-256 hex of a string, in the browser (crypto.subtle) — the same digest as the clinic's keyHash(). */
export async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
