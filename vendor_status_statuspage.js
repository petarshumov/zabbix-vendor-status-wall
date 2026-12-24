// Vendor status normalizer v3: Atlassian Statuspage v2 family. Poll <page>/api/v2/summary.json.
// Zabbix 7.0 JavaScript preprocessing step (Duktape, ES5 only). This file is the body of function (value).
//
// Output (JSON string). The first six fields are unchanged since v1; the rest are additive.
//   ok                 1 = body fetched and parsed; 0 = poll error, unusable body or empty catalog (state is 1)
//   state              0 operational, 1 unknown, 2 maintenance, 3 degraded, 4 partial outage, 5 major outage
//   headline           title of the newest relevant unresolved incident, else a component summary
//   phase              status word of that incident's latest update, or "none"
//   update_age_minutes minutes since that update, or -1
//   next_maintenance   coarse relative delta, "none" or "unknown"
//   update_text        "+<offset from incident start> | <latest update body>" (plain text), or ""
//   phase_path         "investigating 0m > identified 29m > monitoring 53m (5 updates)", or ""
//   components         one flat object per selected component (shape below). Omitted when ok is 0 and on
//                      config errors, so a discovery rule guarded on it never sees a false empty list.
//
// Component object (every field always present; scalars only; no nulls):
//   key, name, state       as in v2 (key is [A-Za-z0-9._/-] and unique)
//   status                 raw vendor status word, sanitized (unknown vocabulary stays visible)
//   desc                   component description, plain text, max 200 chars ("" if none)
//   inc_count              unresolved incidents linked to this component
//   inc_id, inc_title, inc_phase, inc_impact   newest linked incident ("" when none)
//   inc_started, inc_updated                   epoch seconds of its start and latest update (0 when none)
//   detail                 one line for a text item: "identified: <title>", "degraded performance, no incident
//                          posted", "under maintenance", "unrecognized status: <word>", or ""
//
// Linking uses the first non-empty source on each incident: components[].id, then component_ids[], then the
// latest update's affected_components[].code. A linked group expands to its children. An incident with no
// link data links to no component; it can still drive the vendor headline through title tokens.
//
// Input: summary.json body, or {"poll_error":1} from a preceding "Check for not supported value" step.
// Parameter: the user macro on the next line is substituted by the server as plain text.
//   Comma-separated, case-insensitive component name tokens; no quotes, backslashes or newlines.
//   Tokens match on word boundaries; a token that matches a group includes the group's children.
//   Do not write that macro anywhere else in this script: every occurrence is substituted, comments included.
var INCLUDE_RAW = '{$VENDOR.COMPONENTS}';

// Policy switches.
var WHOLE_WORDS = true;        // false = plain substring matching
var STRICT_TOKENS = true;      // a token that matches no component raises state to at least 1 (unknown)
var INCIDENT_FLOOR = 0;        // 0 = off; 3 = a relevant unresolved incident forces at least degraded
var MAINT_FLOOR = 0;           // 0 = off; 2 = a relevant in-progress maintenance forces at least maintenance
var MAINT_HORIZON_DAYS = 14;   // upcoming maintenance starting later than this is reported as "none"
var OFFSET_PREFIX = true;      // prefix update_text with the update's offset from incident start
var HEADLINE_MAX = 120;
var UPDATE_TEXT_MAX = 1000;
var DESC_MAX = 200;
var DETAIL_MAX = 120;
var PATH_MAX = 200;

var NOW = Date.now();
var COMPONENT_STATE = {
    operational: 0,
    under_maintenance: 2,
    degraded_performance: 3,
    partial_outage: 4,
    major_outage: 5
};
var STATUS_WORDS = {
    operational: 'operational',
    under_maintenance: 'under maintenance',
    degraded_performance: 'degraded performance',
    partial_outage: 'partial outage',
    major_outage: 'major outage'
};
var CLOSED = {resolved: true, postmortem: true, completed: true};
var TOKENS = parseTokens(INCLUDE_RAW);
var COMPS = [], BYID = {};

try {
    return normalize(value);
}
catch (e) {
    return fail('normalizer error: ' + (e && e.message ? e.message : String(e)));
}

function normalize(raw) {
    var doc, i, j, c, hits, kids, s, t, inc, ids;

    try {
        doc = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
    }
    catch (e) {
        return fail('response is not JSON');
    }
    if (doc === null || typeof doc !== 'object') {
        return fail('empty response');
    }
    if (doc.poll_error) {
        return fail('HTTP or collection error');
    }
    if (!Array.isArray(doc.components)) {
        return fail('no components array in response');
    }
    if (doc.components.length === 0) {
        return fail('empty component catalog');     // a vendor-side glitch, not an empty selection
    }
    if (TOKENS === null) {
        return result(1, 1, 'Status unknown: component include-list macro is not defined on this host',
            'none', -1, 'unknown', '', '');
    }
    if (TOKENS.length === 0) {
        return result(1, 1, 'Status unknown: component include-list is empty', 'none', -1, 'unknown', '', '');
    }

    COMPS = doc.components;
    BYID = {};
    for (i = 0; i < COMPS.length; i++) {
        if (COMPS[i] && COMPS[i].id !== undefined && COMPS[i].id !== null) {
            BYID[String(COMPS[i].id)] = COMPS[i];
        }
    }

    // 1. Selection (group containers are expanded, never scored).
    var included = {}, list = [], tokenHit = [];

    for (i = 0; i < TOKENS.length; i++) {
        tokenHit.push(false);
    }
    for (i = 0; i < COMPS.length; i++) {
        c = COMPS[i];
        if (!c) {
            continue;
        }
        hits = matchTokens(c.name);
        if (hits.length === 0) {
            continue;
        }
        kids = c.group === true ? childrenOf(c) : [c];
        if (kids.length === 0) {
            continue;
        }
        for (j = 0; j < hits.length; j++) {
            tokenHit[hits[j]] = true;
        }
        for (j = 0; j < kids.length; j++) {
            if (!included.hasOwnProperty(String(kids[j].id))) {
                included[String(kids[j].id)] = true;
                list.push(kids[j]);
            }
        }
    }

    // 2. Vendor state from the selected components only.
    var compState = -1, worst = [], odd = [], why = [], missing = [];

    for (i = 0; i < list.length; i++) {
        c = list[i];
        s = stateOf(c.status);
        if (s === 1) {
            odd.push(plain(c.name, 60) + ' (' + plain(c.status, 40) + ')');
        }
        if (s > compState) {
            compState = s;
            worst = [c];
        }
        else if (s === compState) {
            worst.push(c);
        }
    }
    for (i = 0; i < TOKENS.length; i++) {
        if (!tokenHit[i]) {
            missing.push(TOKENS[i]);
        }
    }
    if (list.length === 0) {
        why.push('include-list matched no components');
        compState = 1;
    }
    else {
        if (STRICT_TOKENS && missing.length > 0) {
            why.push('no component matches ' + missing.join(', '));
        }
        if (odd.length > 0) {
            why.push('unrecognized status ' + odd.join(', '));
        }
        if (why.length > 0 && compState < 1) {
            compState = 1;
        }
    }
    var state = compState;

    // 3. Unresolved incidents: link to selected components, and collect the vendor-relevant ones.
    var incs = Array.isArray(doc.incidents) ? doc.incidents : [], linked = {}, rel = [];

    for (i = 0; i < incs.length; i++) {
        inc = incs[i];
        if (!inc || CLOSED[word(inc.status)]) {
            continue;
        }
        ids = linkedIds(inc);
        for (j = 0; j < ids.length; j++) {
            if (included.hasOwnProperty(ids[j])) {
                if (!linked.hasOwnProperty(ids[j])) {
                    linked[ids[j]] = [];
                }
                linked[ids[j]].push(inc);
            }
        }
        if (isRelevant(inc, included, ids)) {
            t = startTime(inc);
            rel.push({inc: inc, t: isNaN(t) ? -1 : t});
        }
    }
    rel.sort(function (a, b) { return b.t - a.t; });

    // 4. Component objects.
    var outComps = [], seenKeys = {};

    for (i = 0; i < list.length; i++) {
        c = list[i];
        outComps.push(componentObject(c, stateOf(c.status),
            linked.hasOwnProperty(String(c.id)) ? newestFirst(linked[String(c.id)]) : [], seenKeys));
    }

    // 5. Vendor-level incident fields from the newest relevant incident.
    var phase = 'none', age = -1, text = '', path = '', top = null, lu;

    if (rel.length > 0) {
        top = rel[0].inc;
        lu = latestUpdate(top);
        phase = word(lu.u !== null && lu.u.status ? lu.u.status : top.status) || 'unknown';
        age = isNaN(lu.t) ? -1 : Math.max(0, Math.floor((NOW - lu.t) / 60000));
        text = updateText(top, lu);
        path = phasePath(top);
        if (INCIDENT_FLOOR > state && list.length > 0) {
            state = INCIDENT_FLOOR;
        }
    }

    // 6. Maintenance: in-progress first, otherwise the soonest upcoming inside the horizon.
    var mts = Array.isArray(doc.scheduled_maintenances) ? doc.scheduled_maintenances : [];
    var act = null, actEnd = NaN, nxt = null, nxtStart = NaN, nxtEnd = NaN, m, ms, start, end;
    var horizon = MAINT_HORIZON_DAYS * 86400000, maint;

    for (i = 0; i < mts.length; i++) {
        m = mts[i];
        if (!m || !isRelevant(m, included, linkedIds(m))) {
            continue;
        }
        ms = word(m.status);
        start = parseIso(m.scheduled_for);
        end = parseIso(m.scheduled_until);
        if (ms === 'in_progress' || ms === 'verifying') {
            if (act === null || (!isNaN(end) && (isNaN(actEnd) || end > actEnd))) {
                act = m;
                actEnd = end;
            }
        }
        else if (ms === 'scheduled' && !isNaN(start) && start - NOW <= horizon) {
            if (nxt === null || start < nxtStart) {
                nxt = m;
                nxtStart = start;
                nxtEnd = end;
            }
        }
    }
    if (act !== null) {
        if (isNaN(actEnd)) {
            maint = 'in progress';
        }
        else if (actEnd <= NOW) {
            maint = 'in progress, past scheduled end';
        }
        else {
            maint = 'in progress, ends in ' + span(actEnd - NOW);
        }
        if (MAINT_FLOOR > state && list.length > 0) {
            state = MAINT_FLOOR;
        }
    }
    else if (nxt !== null) {
        maint = (nxtStart <= NOW ? 'due now' : 'in ' + span(nxtStart - NOW)) +
            (!isNaN(nxtEnd) && nxtEnd > nxtStart ? ' (' + about(nxtEnd - nxtStart) + ')' : '');
    }
    else {
        maint = 'none';
    }

    // 7. Headline.
    var headline, more;

    if (state === 1) {
        headline = truncate('Status unknown: ' + why.join('; '), HEADLINE_MAX);
    }
    else if (top !== null) {
        more = rel.length > 1 ? ' (+' + (rel.length - 1) + ' more)' : '';
        headline = truncate(plain(top.name) || '(untitled incident)', HEADLINE_MAX - more.length) + more;
    }
    else if (compState >= 2) {
        more = worst.length > 1 ? ' (+' + (worst.length - 1) + ' more)' : '';
        headline = truncate(plain(worst[0].name) + ': ' + (STATUS_WORDS[worst[0].status] || plain(worst[0].status)),
            HEADLINE_MAX - more.length) + more;
    }
    else if (act !== null && state === 2) {
        headline = truncate('Maintenance in progress: ' + plain(act.name), HEADLINE_MAX);
    }
    else {
        headline = 'No active incident';
    }

    return result(1, state, headline, phase, age, maint, text, path, outComps);
}

function componentObject(c, s, li, seen) {
    var o = {
        key: uniqueKey(c.id, seen),
        name: plain(c.name, 100) || '(unnamed component)',
        state: s,
        status: plain(c.status, 40),
        desc: plain(c.description, DESC_MAX),
        inc_count: li.length,
        inc_id: '',
        inc_title: '',
        inc_phase: '',
        inc_impact: '',
        inc_started: 0,
        inc_updated: 0,
        detail: ''
    }, top, lu, more;

    if (li.length > 0) {
        top = li[0];
        lu = latestUpdate(top);
        o.inc_id = plain(top.id, 40);
        o.inc_title = plain(top.name, HEADLINE_MAX) || '(untitled incident)';
        o.inc_phase = word(lu.u !== null && lu.u.status ? lu.u.status : top.status) || 'unknown';
        o.inc_impact = word(top.impact);
        o.inc_started = epochSec(incidentStart(top));     // vendor-declared start, same anchor as the offsets
        o.inc_updated = epochSec(lu.t);
        more = li.length > 1 ? ' (+' + (li.length - 1) + ' more)' : '';
        o.detail = truncate(o.inc_phase + ': ' + o.inc_title, DETAIL_MAX - more.length) + more;
    }
    else if (s === 1) {
        o.detail = truncate('unrecognized status: ' + (o.status || '(none)'), DETAIL_MAX);
    }
    else if (s === 2) {
        o.detail = 'under maintenance';
    }
    else if (s >= 3) {
        o.detail = STATUS_WORDS[c.status] + ', no incident posted';
    }
    return o;
}

// "+29m | body" (offset from incident start; vendor time, so it never changes for a given update).
function updateText(inc, lu) {
    var start, body;

    if (lu.u === null) {
        return '';
    }
    body = plain(lu.u.body) || '(no text)';
    if (!OFFSET_PREFIX) {
        return truncate(body, UPDATE_TEXT_MAX);
    }
    start = incidentStart(inc);
    return truncate((isNaN(start) || isNaN(lu.t) ? '' : '+' + offsetText(lu.t - start) + ' | ') + body,
        UPDATE_TEXT_MAX);
}

// Phase changes in vendor order with offsets from incident start; nothing is lost between polls.
function phasePath(inc) {
    var ups = Array.isArray(inc.incident_updates) ? inc.incident_updates : [], pts = [], segs = [], k, t,
        last = null, start, tail, out;

    for (k = 0; k < ups.length; k++) {
        if (!ups[k]) {
            continue;
        }
        t = firstTime(ups[k].display_at, ups[k].created_at, ups[k].updated_at);
        if (!isNaN(t)) {
            pts.push({t: t, p: word(ups[k].status) || 'unknown'});
        }
    }
    if (pts.length === 0) {
        return '';
    }
    pts.sort(function (a, b) { return a.t - b.t; });
    start = incidentStart(inc);
    if (isNaN(start)) {
        start = pts[0].t;
    }
    for (k = 0; k < pts.length; k++) {
        if (pts[k].p !== last) {
            segs.push(pts[k].p + ' ' + offsetText(pts[k].t - start));
            last = pts[k].p;
        }
    }
    tail = ' (' + pts.length + (pts.length === 1 ? ' update)' : ' updates)');
    out = segs.join(' > ') + tail;
    while (out.length > PATH_MAX && segs.length > 1) {
        segs.shift();
        out = '... > ' + segs.join(' > ') + tail;
    }
    return truncate(out, PATH_MAX);
}

function offsetText(ms) {
    var m = Math.floor(Math.max(0, ms) / 60000), h;

    if (m < 60) {
        return m + 'm';
    }
    if (m < 1440) {
        h = Math.floor(m / 60);
        m = m % 60;
        return h + 'h' + (m < 10 ? '0' : '') + m + 'm';
    }
    return Math.floor(m / 1440) + 'd' + Math.floor((m % 1440) / 60) + 'h';
}

function result(ok, state, headline, phase, age, maint, text, path, components) {
    return JSON.stringify({
        ok: ok,
        state: state,
        headline: headline,
        phase: phase,
        update_age_minutes: age,
        next_maintenance: maint,
        update_text: text,
        phase_path: path,
        components: components        // undefined -> key omitted by JSON.stringify
    });
}

function fail(why) {
    return result(0, 1, truncate('Status feed unavailable: ' + why, HEADLINE_MAX), 'none', -1, 'unknown', '', '');
}

// --- linking ---

// Raw {id, name} refs from the first non-empty link source on an incident or maintenance.
function linkRefs(obj) {
    var refs = [], k, lu, ac;

    if (Array.isArray(obj.components) && obj.components.length > 0) {
        for (k = 0; k < obj.components.length; k++) {
            if (obj.components[k]) {
                refs.push({id: obj.components[k].id, name: obj.components[k].name});
            }
        }
        return refs;
    }
    if (Array.isArray(obj.component_ids) && obj.component_ids.length > 0) {
        for (k = 0; k < obj.component_ids.length; k++) {
            refs.push({id: obj.component_ids[k], name: ''});
        }
        return refs;
    }
    lu = latestUpdate(obj);
    ac = lu.u !== null && Array.isArray(lu.u.affected_components) ? lu.u.affected_components : [];
    for (k = 0; k < ac.length; k++) {
        if (ac[k]) {
            refs.push({id: ac[k].code, name: ac[k].name});
        }
    }
    return refs;
}

// Catalog component ids (groups expanded to children), de-duplicated.
function linkedIds(obj) {
    var refs = linkRefs(obj), out = [], seen = {}, k, n, ref, kids;

    for (k = 0; k < refs.length; k++) {
        ref = BYID[String(refs[k].id)];
        if (!ref) {
            continue;
        }
        kids = ref.group === true ? childrenOf(ref) : [ref];
        for (n = 0; n < kids.length; n++) {
            if (!seen[String(kids[n].id)]) {
                seen[String(kids[n].id)] = true;
                out.push(String(kids[n].id));
            }
        }
    }
    return out;
}

// Relevant = links a selected component, or links a component whose name matches a token,
// or has no link data at all and its own name matches a token.
function isRelevant(obj, included, ids) {
    var refs = linkRefs(obj), k;

    if (refs.length > 0) {
        for (k = 0; k < ids.length; k++) {
            if (included.hasOwnProperty(ids[k])) {
                return true;
            }
        }
        for (k = 0; k < refs.length; k++) {
            if (refs[k].name && matchTokens(refs[k].name).length > 0) {
                return true;
            }
        }
        return false;
    }
    return matchTokens(obj.name).length > 0;
}

function childrenOf(group) {
    var out = [], seen = {}, ids = Array.isArray(group.components) ? group.components : [], k, ch;

    for (k = 0; k < ids.length; k++) {
        ch = BYID[String(ids[k])];
        if (ch && ch.group !== true && !seen[String(ch.id)]) {
            seen[String(ch.id)] = true;
            out.push(ch);
        }
    }
    for (k = 0; k < COMPS.length; k++) {
        ch = COMPS[k];
        if (ch && ch.group !== true && group.id !== undefined && group.id !== null &&
                ch.group_id === group.id && !seen[String(ch.id)]) {
            seen[String(ch.id)] = true;
            out.push(ch);
        }
    }
    return out;
}

function latestUpdate(obj) {
    var ups = Array.isArray(obj.incident_updates) ? obj.incident_updates : [], best = null, bestT = NaN, k, t;

    for (k = 0; k < ups.length; k++) {
        if (!ups[k]) {
            continue;
        }
        t = firstTime(ups[k].display_at, ups[k].created_at, ups[k].updated_at);
        if (!isNaN(t) && (best === null || t > bestT)) {
            best = ups[k];
            bestT = t;
        }
    }
    if (best === null) {
        bestT = firstTime(obj.updated_at, obj.created_at);
    }
    return {u: best, t: bestT};
}

function startTime(obj) {
    return firstTime(obj.created_at, obj.started_at, obj.updated_at);
}

function incidentStart(obj) {
    return firstTime(obj.started_at, obj.created_at);
}

function newestFirst(arr) {
    var copy = arr.slice(0);

    copy.sort(function (a, b) {
        var ta = startTime(a), tb = startTime(b);
        return (isNaN(tb) ? -1 : tb) - (isNaN(ta) ? -1 : ta);
    });
    return copy;
}

function stateOf(status) {
    return COMPONENT_STATE.hasOwnProperty(status) ? COMPONENT_STATE[status] : 1;
}

// --- text helpers (vendor text is untrusted: tags, control and bidi characters removed) ---

function plain(s, max) {
    var t = String(s === undefined || s === null ? '' : s)
        .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');

    return max ? truncate(t, max) : clean(t);
}

// Vocabulary word: lower case, [a-z0-9_ -] only, max 40 chars.
function word(s) {
    return clean(plain(s)).toLowerCase().replace(/[^a-z0-9_ \-]/g, '').substring(0, 40);
}

function epochSec(ms) {
    return isNaN(ms) ? 0 : Math.floor(ms / 1000);
}

function clean(s) {
    return String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').replace(/^ | $/g, '');
}

function truncate(s, max) {
    var cut, sp;

    s = clean(s);
    if (s.length <= max) {
        return s;
    }
    cut = s.substring(0, max - 3);
    sp = cut.lastIndexOf(' ');
    if (sp >= Math.floor(max / 2)) {
        cut = cut.substring(0, sp);
    }
    return cut.replace(/[ ,;:.|>\-]+$/, '') + '...';
}

// Item-key- and JSONPath-safe key: [A-Za-z0-9._/-] only, unique per poll.
function uniqueKey(raw, seen) {
    var base = String(raw === undefined || raw === null ? '' : raw).replace(/[^A-Za-z0-9._\/\-]/g, '_')
            .substring(0, 120) || 'component', k = base, n = 2;

    while (seen.hasOwnProperty(k)) {
        k = base + '_' + n;
        n++;
    }
    seen[k] = true;
    return k;
}

function parseTokens(raw) {
    var parts, out = [], i, tok;

    if (raw.indexOf('{' + '$') === 0) {
        return null;    // macro not defined on the host: the server left it unsubstituted
    }
    parts = raw.split(',');
    for (i = 0; i < parts.length; i++) {
        tok = clean(parts[i]).toLowerCase();
        if (tok !== '') {
            out.push(tok);
        }
    }
    return out;
}

function isWordChar(ch) {
    return ch !== '' && /[a-z0-9]/.test(ch);
}

function hasToken(hay, tok) {
    var at = hay.indexOf(tok), before, after;

    if (!WHOLE_WORDS) {
        return at !== -1;
    }
    while (at !== -1) {
        before = at > 0 ? hay.charAt(at - 1) : '';
        after = hay.charAt(at + tok.length);
        if ((!isWordChar(tok.charAt(0)) || !isWordChar(before)) &&
                (!isWordChar(tok.charAt(tok.length - 1)) || !isWordChar(after))) {
            return true;
        }
        at = hay.indexOf(tok, at + 1);
    }
    return false;
}

function matchTokens(name) {
    var n = clean(plain(name)).toLowerCase(), hits = [], k;

    for (k = 0; k < TOKENS.length; k++) {
        if (hasToken(n, TOKENS[k])) {
            hits.push(k);
        }
    }
    return hits;
}

function firstTime() {
    var k, t;

    for (k = 0; k < arguments.length; k++) {
        if (arguments[k]) {
            t = parseIso(arguments[k]);
            if (!isNaN(t)) {
                return t;
            }
        }
    }
    return NaN;
}

// Days since 1970-01-01 for a proleptic Gregorian date (no Date object, no time zones).
function daysFromCivil(y, m, d) {
    var era, yoe, doy, doe;

    y -= m <= 2 ? 1 : 0;
    era = Math.floor(y / 400);
    yoe = y - era * 400;
    doy = Math.floor((153 * ((m + 9) % 12) + 2) / 5) + d - 1;
    doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
}

// ISO 8601 / RFC 3339 -> epoch ms. Missing zone is treated as UTC. Returns NaN when unparseable.
function parseIso(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|[+\-]\d{2}(?::?\d{2})?)?$/i
            .exec(clean(s)), t, z, off;

    if (!m) {
        return NaN;
    }
    t = (daysFromCivil(+m[1], +m[2], +m[3]) * 86400 + (+m[4]) * 3600 + (+m[5]) * 60 + (m[6] ? +m[6] : 0)) * 1000 +
        (m[7] ? Math.floor(+('0.' + m[7]) * 1000) : 0);
    z = m[8] ? m[8].toUpperCase() : 'Z';
    if (z !== 'Z') {
        off = z.replace(/[^0-9]/g, '');
        off = (+off.substring(0, 2)) * 60 + (off.length > 2 ? +off.substring(2, 4) : 0);
        t -= (z.charAt(0) === '-' ? -off : off) * 60000;
    }
    return t;
}

// Coarse relative spans, so "discard unchanged" keeps the history small.
function span(ms) {
    var h = ms / 3600000;

    if (h < 1) {
        return 'under 1 h';
    }
    if (h < 24) {
        return Math.floor(h) + ' h';
    }
    if (h < 48) {
        return '1 day';
    }
    return Math.floor(h / 24) + ' days';
}

function about(ms) {
    var h = ms / 3600000;

    if (h < 1) {
        return 'under 1 h';
    }
    if (h < 48) {
        return 'about ' + Math.round(h) + ' h';
    }
    return 'about ' + Math.round(h / 24) + ' days';
}
