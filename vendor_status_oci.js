// Vendor status normalizer v3: Oracle Cloud Infrastructure. Poll https://ocistatus.oraclecloud.com/api/v2/components.json
// Zabbix 7.0 JavaScript preprocessing step (Duktape, ES5 only). This file is the body of function (value).
//
// Output (JSON string, fixed shape):
//   {"ok":1,"state":4,"headline":"us-ashburn-1: Object Storage - service disruption","phase":"n/a",
//    "update_age_minutes":-1,"next_maintenance":"n/a"}
//   state: 0 operational, 1 unknown, 2 maintenance, 3 degraded, 4 partial outage, 5 major outage
//   This feed carries no incident titles, phases, timestamps or maintenance windows, so phase and
//   next_maintenance are always "n/a" and update_age_minutes is always -1.
// Additive keys: update_text and phase_path are always "n/a"; components holds one flat object per scored
//   region/service row, omitted on failures and config errors. Component object (same keys as the Statuspage
//   family; scalars only, no nulls):
//     key, name, state     key = region/serviceCanonicalName, name = "region / Service Name"
//     status               raw serviceStatus, sanitized (unknown vocabulary stays visible)
//     desc                 serviceCategoryName (OCI has no per-service description)
//     inc_count            entries in the service's incidents[]
//     inc_id               first listed incidentId; inc_impact = worst incident severity label
//     inc_title, inc_phase "" (this feed carries no incident titles or phases)
//     inc_started, inc_updated  0 (no timestamps in this feed)
//     detail               "service disruption, 1 event", "service down, no event listed",
//                          "unrecognized status: <word>", or ""
//   Accepts services[] as an alias for serviceHealthReports[]. An empty regionHealthReports[] is a feed
//   failure (ok 0), not an empty selection.
//
// Input: the components.json body (region x service health report), or {"poll_error":1} from a preceding
//        "Check for not supported value" step. Also accepts a bare array of region reports, so you can put a
//        JSONPath pre-filter step in front of this one.
//
// Parameters: the two user macros below are substituted by the server as plain text.
//   No quotes, backslashes or newlines. Do not write either macro anywhere else in this script.
//   Regions (required): comma-separated regionCanonicalName values, exact match, e.g. us-ashburn-1,us-phoenix-1
//   Services (optional): comma-separated service name tokens (word-boundary match on serviceName or
//                        serviceCanonicalName). Empty or undefined = every service in the selected regions.
var REGIONS_RAW = '{$OCI.REGIONS}';
var SERVICES_RAW = '{$OCI.SERVICES}';

// Policy switches.
var INFORMATIONAL_STATE = 0;   // OCI "Informational" is advisory only: keep it out of the state.
var WHOLE_WORDS = true;        // false = plain substring matching for service tokens
var STRICT_TOKENS = true;      // a region or service token that matches nothing raises state to at least 1
var MAX_COMPONENTS = 220;      // keep the serialized JSON under Zabbix's 64 KB Text limit
var HEADLINE_MAX = 120;

var STATUS_STATE = {
    normalperformance: 0,
    informational: INFORMATIONAL_STATE,
    servicedisruption: 4,
    partialoutage: 4,
    servicedown: 5
};
var STATUS_LABEL = {
    normalperformance: 'normal performance',
    informational: 'informational',
    servicedisruption: 'service disruption',
    partialoutage: 'partial outage',
    servicedown: 'service down'
};
// Status keys treated as "service not offered in this region" and skipped. Assumption: confirm against samples.
var NOT_OFFERED = {notavailable: true, notapplicable: true, na: true};

var REGIONS = parseTokens(REGIONS_RAW, false);
var SERVICES = parseTokens(SERVICES_RAW, true);

try {
    return normalize(value);
}
catch (e) {
    return fail('normalizer error: ' + (e && e.message ? e.message : String(e)));
}

function normalize(raw) {
    var doc, regions, i, j, r, p, svcs, sv, k, s;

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
    regions = Array.isArray(doc) ? doc : doc.regionHealthReports;
    if (!Array.isArray(regions)) {
        return fail('no regionHealthReports array in response');
    }
    if (regions.length === 0) {
        return fail('empty region catalog');        // a vendor-side glitch, not an empty selection
    }
    if (REGIONS === null) {
        return result(1, 1, 'Status unknown: region list macro is not defined on this host', undefined);
    }
    if (REGIONS.length === 0) {
        return result(1, 1, 'Status unknown: region list is empty', undefined);
    }

    // 1. Pick our regions (exact canonical name; display name accepted as a fallback).
    var byCanon = {}, byName = {}, picked = [], missing = [];

    for (i = 0; i < regions.length; i++) {
        r = regions[i];
        if (!r) {
            continue;
        }
        if (r.regionCanonicalName) {
            byCanon[clean(r.regionCanonicalName).toLowerCase()] = r;
        }
        if (r.regionName) {
            byName[clean(r.regionName).toLowerCase()] = r;
        }
    }
    for (i = 0; i < REGIONS.length; i++) {
        r = byCanon[REGIONS[i]] || byName[REGIONS[i]];
        if (r) {
            picked.push({key: REGIONS[i], r: r});
        }
        else {
            missing.push(REGIONS[i]);
        }
    }

    // 2. Score services in those regions.
    var svcHit = [], rows = [], odd = [], why = [], unmatched = [], state = -1, counted = 0,
        outComps = [], seenKeys = {};

    for (i = 0; i < SERVICES.length; i++) {
        svcHit.push(false);
    }
    for (i = 0; i < picked.length; i++) {
        p = picked[i];
        svcs = Array.isArray(p.r.serviceHealthReports) ? p.r.serviceHealthReports :
            (Array.isArray(p.r.services) ? p.r.services : []);
        for (j = 0; j < svcs.length; j++) {
            sv = svcs[j];
            if (!sv || (SERVICES.length > 0 && !serviceSelected(sv, svcHit))) {
                continue;
            }
            k = String(sv.serviceStatus === undefined || sv.serviceStatus === null ? '' : sv.serviceStatus)
                .toLowerCase().replace(/[^a-z]/g, '');
            if (k === '' || NOT_OFFERED[k]) {
                continue;
            }
            s = STATUS_STATE.hasOwnProperty(k) ? STATUS_STATE[k] : 1;
            if (s === 1) {
                odd.push(clean(sv.serviceName) + ' (' + clean(sv.serviceStatus) + ')');
            }
            counted++;
            outComps.push(serviceObject(p, sv, s, seenKeys));
            rows.push({
                s: s,
                region: clean(p.r.regionCanonicalName) || p.key,
                name: clean(sv.serviceName) || clean(sv.serviceCanonicalName) || '(unnamed service)',
                label: STATUS_LABEL[k] || clean(sv.serviceStatus)
            });
            if (s > state) {
                state = s;
            }
        }
    }
    for (i = 0; i < SERVICES.length; i++) {
        if (!svcHit[i]) {
            unmatched.push(SERVICES[i]);
        }
    }
    if (missing.length > 0) {
        why.push('region not in feed: ' + missing.join(', '));
    }
    if (counted === 0) {
        why.push('no services matched in the selected regions');
        state = 1;
    }
    else {
        if (STRICT_TOKENS && unmatched.length > 0) {
            why.push('no service matches ' + unmatched.join(', '));
        }
        if (odd.length > 0) {
            why.push('unrecognized status ' + odd.join(', '));
        }
        if (why.length > 0 && state < 1) {
            state = 1;
        }
    }

    // 3. Headline.
    if (outComps.length > MAX_COMPONENTS) {
        return fail('too many components for one text value');
    }
    var headline, worst, others = 0, more;

    if (state === 1) {
        headline = truncate('Status unknown: ' + why.join('; '), HEADLINE_MAX);
    }
    else if (state >= 2) {
        rows.sort(function (a, b) { return b.s - a.s; });
        worst = rows[0];
        for (i = 1; i < rows.length; i++) {
            if (rows[i].s >= 2) {
                others++;
            }
        }
        more = others > 0 ? ' (+' + others + ' more)' : '';
        headline = truncate(worst.region + ': ' + worst.name + ' - ' + worst.label, HEADLINE_MAX - more.length) + more;
    }
    else {
        headline = 'No active incident';
    }

    return result(1, state, headline, outComps);
}

function result(ok, state, headline, components) {
    return JSON.stringify({
        ok: ok,
        state: state,
        headline: headline,
        phase: 'n/a',
        update_age_minutes: -1,
        next_maintenance: 'n/a',
        update_text: 'n/a',
        phase_path: 'n/a',
        components: components
    });
}

function serviceObject(p, sv, s, seen) {
    var incs = Array.isArray(sv.incidents) ? sv.incidents : [], n = 0, worst = -1, impact = '', firstId = '',
        i, k, is, label, o;

    for (i = 0; i < incs.length; i++) {
        if (!incs[i]) {
            continue;
        }
        n++;
        if (firstId === '') {
            firstId = plain(incs[i].incidentId, 120);
        }
        k = String(incs[i].severity === undefined || incs[i].severity === null ? '' : incs[i].severity)
            .toLowerCase().replace(/[^a-z]/g, '');
        is = STATUS_STATE.hasOwnProperty(k) ? STATUS_STATE[k] : 1;
        label = STATUS_LABEL[k] || ('unrecognized severity ' + (plain(incs[i].severity, 40) || '(none)'));
        if (is > worst) {
            worst = is;
            impact = label;
        }
    }
    o = {
        key: uniqueKey(clean(p.r.regionCanonicalName || p.key) + '/' +
            clean(sv.serviceCanonicalName || sv.serviceId || sv.serviceName), seen),
        name: truncate((clean(p.r.regionCanonicalName) || p.key) + ' / ' +
            (plain(sv.serviceName) || plain(sv.serviceCanonicalName) || '(unnamed service)'), 100),
        state: s,
        status: plain(sv.serviceStatus, 40),
        desc: plain(sv.serviceCategoryName, 200),
        inc_count: n,
        inc_id: firstId,
        inc_title: '',
        inc_phase: '',
        inc_impact: impact,
        inc_started: 0,
        inc_updated: 0,
        detail: ''
    };
    if (s === 1) {
        o.detail = truncate('unrecognized status: ' + (o.status || '(none)'), 120);
    }
    else if (n > 0) {
        o.detail = truncate(impact + ', ' + n + (n === 1 ? ' event' : ' events'), 120);
    }
    else if (s >= 2) {
        o.detail = (STATUS_LABEL[String(sv.serviceStatus).toLowerCase().replace(/[^a-z]/g, '')] || o.status) +
            ', no event listed';
    }
    return o;
}

// Vendor text is untrusted: tags, control and bidi characters removed.
function plain(s, max) {
    var t = String(s === undefined || s === null ? '' : s)
        .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');

    return max ? truncate(t, max) : clean(t);
}

function fail(why) {
    return result(0, 1, truncate('Status feed unavailable: ' + why, HEADLINE_MAX), undefined);
}

function uniqueKey(raw, seen) {
    var base = String(raw).replace(/[^A-Za-z0-9._\/\-]/g, '_').substring(0, 120) || 'service', k = base, n = 2;

    while (seen.hasOwnProperty(k)) {
        k = base + '_' + n;
        n++;
    }
    seen[k] = true;
    return k;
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

// optional = true: an undefined macro means "no filter" instead of "not configured".
function parseTokens(raw, optional) {
    var parts, out = [], i, tok;

    if (raw.indexOf('{' + '$') === 0) {
        return optional ? [] : null;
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

function serviceSelected(sv, svcHit) {
    var name = clean(sv.serviceName).toLowerCase(), canon = clean(sv.serviceCanonicalName).toLowerCase(),
        k, hit = false;

    for (k = 0; k < SERVICES.length; k++) {
        if (hasToken(name, SERVICES[k]) || hasToken(canon, SERVICES[k])) {
            svcHit[k] = true;
            hit = true;
        }
    }
    return hit;
}
