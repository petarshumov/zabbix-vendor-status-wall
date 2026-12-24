#!/usr/bin/env python3
"""Vendor status normalizer v3 - test cases.

Runs the normalizers against realistic Statuspage-shaped and OCI bodies, including empty
catalogs, poll_error JSON, HTML-200 bodies and unknown vocabulary. No assertion depends on the clock,
so results are stable on any date.

  python3 vendor_status_cases.py                       # uses zabbix_js from PATH
  python3 vendor_status_cases.py --zabbix-js /usr/sbin/zabbix_js
  python3 vendor_status_cases.py --show statuspage captured_summary.json VEND1
  python3 vendor_status_cases.py --show oci captured_components.json "us-example-1,us-example-2" ""

zabbix_js does not resolve user macros, so the runner substitutes them into a temporary copy of the
script, exactly as the server does (plain text, unescaped). Scripts are expected next to this file.
"""
import argparse, json, os, shutil, subprocess, sys, tempfile, copy

HERE = os.path.dirname(os.path.abspath(__file__))
SP = os.path.join(HERE, 'vendor_status_statuspage.js')
OCI = os.path.join(HERE, 'vendor_status_oci.js')
M = '{$VENDOR.COMPONENTS}'
R, SV = '{$OCI.REGIONS}', '{$OCI.SERVICES}'
ENGINE = {'zabbix_js': 'zabbix_js', 'duk': None}

def run(script, value, macros=None):
    body = open(script, encoding='utf-8').read()
    for k, v in (macros or {}).items():
        body = body.replace(k, v)
    tmp = tempfile.mkdtemp()
    try:
        inp = os.path.join(tmp, 'input.txt')
        open(inp, 'w', encoding='utf-8').write(value)
        if ENGINE['duk']:                      # local Duktape CLI: wrap the body the way Zabbix does
            js = os.path.join(tmp, 'wrapped.js')
            open(js, 'w', encoding='utf-8').write('var __f = function (value) {\n' + body + '\n};\nprint(__f(' +
                                                  json.dumps(value) + '));')
            cmd = [ENGINE['duk'], js]
        else:
            js = os.path.join(tmp, 'script.js')
            open(js, 'w', encoding='utf-8').write(body)
            cmd = [ENGINE['zabbix_js'], '-s', js, '-i', inp]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if p.returncode != 0:
            raise RuntimeError('engine failed: ' + p.stdout + p.stderr)
        return json.loads(p.stdout.strip()), 0
    finally:
        for f in os.listdir(tmp):
            os.unlink(os.path.join(tmp, f))
        os.rmdir(tmp)

results = []
def cases():


    def check(name, cond, detail=''):
        results.append(cond)
        print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '\n     -> ' + str(detail)))

    def comp(out, key):
        return [c for c in out.get('components', []) if c['key'] == key][0]

    FIELDS = {'key': str, 'name': str, 'state': int, 'status': str, 'desc': str, 'inc_count': int, 'inc_id': str,
              'inc_title': str, 'inc_phase': str, 'inc_impact': str, 'inc_started': int, 'inc_updated': int, 'detail': str}
    def typed(out):
        for c in out.get('components', []):
            if set(c) != set(FIELDS): return False, sorted(set(c) ^ set(FIELDS))
            for k, t in FIELDS.items():
                if not isinstance(c[k], t) or isinstance(c[k], bool): return False, (k, c[k])
        return True, ''

    # ---------------- realistic Statuspage-shaped summary.json ----------------
    def upd(id_, inc, status, at, body, affected=None):
        u = {"id": id_, "incident_id": inc, "status": status, "body": body, "created_at": at, "updated_at": at,
             "display_at": at, "deliver_notifications": True}
        if affected is not None: u["affected_components"] = affected
        return u
    AC = lambda code, name, old, new: {"code": code, "name": name, "old_status": old, "new_status": new}
    spdoc = {
     "page": {"id": "x7ka", "name": "Vendor A", "url": "https://status.example.test", "time_zone": "Etc/UTC", "updated_at": "2026-11-20T14:58:02.410Z"},
     "status": {"indicator": "minor", "description": "Minor Service Outage"},
     "components": [
      {"id": "g5", "name": "VEND5", "status": "degraded_performance", "group": True, "components": ["c51", "c52", "c53"],
       "description": None, "position": 5, "showcase": False, "only_show_if_degraded": False, "group_id": None},
      {"id": "c51", "name": "VEND5 - Push Delivery", "status": "degraded_performance", "group": False, "group_id": "g5",
       "description": "Delivery of <b>Vendor Push</b> notifications\u202e to the mobile app.\u0007", "position": 1},
      {"id": "c52", "name": "VEND5 - Admin Panel", "status": "operational", "group": False, "group_id": "g5", "description": "", "position": 2},
      {"id": "c53", "name": "VEND5 - Core Authentication Service", "status": "operational", "group": False, "group_id": "g5", "description": None, "position": 3},
      {"id": "g50", "name": "VEND50", "status": "major_outage", "group": True, "components": ["c501"], "description": None},
      {"id": "c501", "name": "VEND50 - Core Authentication Service", "status": "major_outage", "group": False, "group_id": "g50", "description": None}
     ],
     "incidents": [
      {"id": "kq3vty1", "name": "VEND5: Delayed push notifications", "status": "monitoring", "impact": "minor",
       "created_at": "2026-11-20T14:12:31.000Z", "started_at": "2026-11-20T14:05:00.000Z", "updated_at": "2026-11-20T14:58:00.000Z",
       "shortlink": "https://stspg.io/abc", "page_id": "x7ka",
       "components": [{"id": "c51", "name": "VEND5 - Push Delivery", "status": "degraded_performance"}],
       "incident_updates": [
         upd("u3", "kq3vty1", "monitoring", "2026-11-20T14:58:00.000Z", "A fix has been implemented and we are monitoring the results.",
             [AC("c51", "VEND5 - Push Delivery", "partial_outage", "degraded_performance")]),
         upd("u2", "kq3vty1", "identified", "2026-11-20T14:34:00.000Z", "We have identified the cause:\n a <i>queue backlog</i> in push delivery.",
             [AC("c51", "VEND5 - Push Delivery", "degraded_performance", "partial_outage")]),
         upd("u2b", "kq3vty1", "identified", "2026-11-20T14:41:00.000Z", "Mitigation is being rolled out.", []),
         upd("u1", "kq3vty1", "investigating", "2026-11-20T14:12:31.000Z", "We are investigating reports of delayed push notifications.",
             [AC("c51", "VEND5 - Push Delivery", "operational", "degraded_performance")])]},
      {"id": "zz50", "name": "VEND50: Authentication failures", "status": "investigating", "impact": "major",
       "created_at": "2026-11-20T14:40:00Z", "components": [{"id": "c501", "name": "VEND50 - Core Authentication Service"}],
       "incident_updates": [upd("v1", "zz50", "investigating", "2026-11-20T14:40:00Z", "Investigating.")]}
     ],
     "scheduled_maintenances": []
    }

    out, _ = run(SP, json.dumps(spdoc), {M: 'VEND5'})
    c51 = comp(out, 'c51')
    check('SP1 link via incident.components: inc fields on the affected component',
          c51['inc_id'] == 'kq3vty1' and c51['inc_title'] == 'VEND5: Delayed push notifications' and c51['inc_phase'] == 'monitoring'
          and c51['inc_impact'] == 'minor' and c51['inc_count'] == 1 and c51['detail'] == 'monitoring: VEND5: Delayed push notifications', c51)
    check('SP1b epoch seconds: inc_started = started_at, inc_updated = latest update',
          c51['inc_started'] == 1795183500 and c51['inc_updated'] == 1795186680, (c51['inc_started'], c51['inc_updated']))
    check('SP1c unaffected siblings carry no incident and an empty detail',
          comp(out, 'c52')['inc_count'] == 0 and comp(out, 'c52')['detail'] == '' and comp(out, 'c53')['inc_id'] == '', [comp(out, 'c52'), comp(out, 'c53')])
    check('SP1d VEND50 incident never links to VEND5 tiles; vendor headline unaffected',
          out['headline'] == 'VEND5: Delayed push notifications' and all(c['inc_id'] != 'zz50' for c in out['components']), out['headline'])
    check('SP2 description sanitized (tags, bidi override, control char removed)',
          c51['desc'] == 'Delivery of Vendor Push notifications to the mobile app.', repr(c51['desc']))
    check('SP3 update_text = offset from started_at + latest body', out['update_text'] == '+53m | A fix has been implemented and we are monitoring the results.', out['update_text'])
    check('SP4 phase_path collapses repeats, keeps vendor offsets, counts updates',
          out['phase_path'] == 'investigating 7m > identified 29m > monitoring 53m (4 updates)', out['phase_path'])
    ok, why = typed(out); check('SP5 every component object has the 13 fields with stable types', ok, why)

    d = copy.deepcopy(spdoc); del d['incidents'][0]['components']; d['incidents'][0]['component_ids'] = ['c51']
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP6 link via component_ids when components[] is absent', comp(out, 'c51')['inc_id'] == 'kq3vty1', comp(out, 'c51'))

    d = copy.deepcopy(spdoc); del d['incidents'][0]['components']
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP7 link via latest update affected_components when both are absent', comp(out, 'c51')['inc_id'] == 'kq3vty1', comp(out, 'c51'))

    d = copy.deepcopy(spdoc); d['incidents'][0]['components'] = [{"id": "g5", "name": "VEND5"}]
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP8 a linked group expands to all its children', all(comp(out, k)['inc_id'] == 'kq3vty1' for k in ('c51', 'c52', 'c53')), out['components'])

    d = copy.deepcopy(spdoc)
    d['incidents'].append({"id": "nw2", "name": "VEND5: Push latency in EU", "status": "investigating", "impact": "minor",
       "created_at": "2026-11-20T14:50:00Z", "components": [{"id": "c51"}], "incident_updates": [upd("w1", "nw2", "investigating", "2026-11-20T14:50:00Z", "Looking.")]})
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    c = comp(out, 'c51')
    check('SP9 two incidents on one component: newest wins, count 2, (+1 more)',
          c['inc_id'] == 'nw2' and c['inc_count'] == 2 and c['detail'] == 'investigating: VEND5: Push latency in EU (+1 more)', c)

    d = copy.deepcopy(spdoc)
    d['incidents'] = [{"id": "nl1", "name": "VEND5: Login issues", "status": "investigating", "created_at": "2026-11-20T14:55:00Z",
                       "incident_updates": [upd("x1", "nl1", "investigating", "2026-11-20T14:55:00Z", "Checking reports.")]}]
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP10 incident without link data: drives vendor headline by title token, links to no component',
          out['headline'] == 'VEND5: Login issues' and all(x['inc_count'] == 0 for x in out['components']), out)

    d = copy.deepcopy(spdoc); d['components'][1]['status'] = 'degraded'
    d['incidents'][0]['incident_updates'][0]['status'] = 'update'; d['incidents'][0]['impact'] = 'High'
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    c = comp(out, 'c51')
    check('SP11 unknown vocabulary passes through: status word, phase "update", impact "high"; vendor state unknown',
          c['state'] == 1 and c['status'] == 'degraded' and c['inc_phase'] == 'update' and c['inc_impact'] == 'high' and out['state'] == 1, c)
    d['incidents'] = []
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP11b unknown status with no incident -> detail names the unrecognized word',
          comp(out, 'c51')['detail'] == 'unrecognized status: degraded', comp(out, 'c51'))

    d = copy.deepcopy(spdoc); d['incidents'][0]['incident_updates'][3]['display_at'] = '2026-11-20T13:00:00Z'
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP12 backdated update before started_at clamps to 0m', out['phase_path'].startswith('investigating 0m'), out['phase_path'])

    d = copy.deepcopy(spdoc); d['components'] = []
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP13 empty component catalog = feed failure: ok 0, components omitted', out['ok'] == 0 and 'components' not in out, out)

    d = copy.deepcopy(spdoc); d['incidents'] = []; d['scheduled_maintenances'] = []
    for x in d['components']: x['status'] = 'operational'
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP14 quiet day: state 0, empty detail/update_text/phase_path, 3 components',
          out['state'] == 0 and out['update_text'] == '' and out['phase_path'] == '' and len(out['components']) == 3
          and all(x['detail'] == '' for x in out['components']), out)
    d['components'][2]['status'] = 'under_maintenance'
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP15 maintenance status without incident -> detail "under maintenance"', comp(out, 'c52')['detail'] == 'under maintenance', comp(out, 'c52'))

    out, _ = run(SP, '{"poll_error":1}', {M: 'VEND5'})
    check('SP16 poll_error -> ok 0, state 1, components omitted', out['ok'] == 0 and out['state'] == 1 and 'components' not in out, out)
    out, _ = run(SP, '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>', {M: 'VEND5'})
    check('SP17 HTML 200 body -> ok 0', out['ok'] == 0 and 'components' not in out, out)

    d = copy.deepcopy(spdoc)
    ups = []
    for i, ph in enumerate(['investigating', 'identified', 'investigating', 'identified', 'monitoring', 'investigating', 'identified', 'monitoring',
                            'investigating', 'identified', 'monitoring', 'investigating', 'identified', 'monitoring', 'identified', 'monitoring']):
        ups.append(upd('p%d' % i, 'kq3vty1', ph, '2026-11-20T%02d:%02d:00Z' % (5 + i // 2, (i % 2) * 30), 'step %d' % i))
    d['incidents'][0]['incident_updates'] = ups; d['incidents'][0]['started_at'] = '2026-11-20T05:00:00Z'
    out, _ = run(SP, json.dumps(d), {M: 'VEND5'})
    check('SP18 long phase_path trimmed from the oldest end to <= 200 chars',
          out['phase_path'].startswith('... > ') and len(out['phase_path']) <= 200 and out['phase_path'].endswith('(16 updates)'), out['phase_path'])

    # ---------------- realistic OCI components.json ----------------
    import uuid, random
    random.seed(11)
    def svc(name, canon, cat, status='NormalPerformance', incidents=None):
        return {"serviceId": str(uuid.UUID(int=random.getrandbits(128))), "serviceName": name, "serviceCanonicalName": canon,
                "serviceCategoryId": str(uuid.UUID(int=random.getrandbits(128))), "serviceCategoryName": cat,
                "serviceStatus": status, "incidents": incidents or []}
    cats = ['Compute', 'Storage', 'Networking', 'Database', 'Analytics', 'Identity and Security', 'Developer Services']
    named = [('Object Storage', 'object-storage', 'Storage'), ('Compute', 'compute', 'Compute'),
             ('Identity and Access Management', 'identity-and-access-management', 'Identity and Security')]
    def region(canon, nm, n=103):
        sv = [svc(a, b, c) for a, b, c in named] + [svc('Service %d' % i, 'service-%d' % i, cats[i % len(cats)]) for i in range(4, n + 1)]
        return {"regionId": str(uuid.UUID(int=random.getrandbits(128))), "regionName": nm, "regionCanonicalName": canon,
                "geographicAreaName": "North America", "serviceHealthReports": sv}
    oci = {"realm": "OC1", "regionHealthReports": [region('us-example-1', 'US East (Ashburn)'), region('us-example-2', 'US West (Phoenix)')]
           + [region('xx-other-%d' % i, 'Other %d' % i, 20) for i in range(3, 93)]}
    def setsvc(doc, canon, name, status=None, incidents=None):
        r = [x for x in doc['regionHealthReports'] if x['regionCanonicalName'] == canon][0]
        s = [x for x in r.get('serviceHealthReports', r.get('services', [])) if x['serviceName'] == name][0]
        if status is not None: s['serviceStatus'] = status
        if incidents is not None: s['incidents'] = incidents
    INC = lambda sev, n=1: {"incidentId": "ocid1.oraclecloudincident.oc1.iad.amaaaaaa%04d" % n, "severity": sev}

    d = copy.deepcopy(oci)
    setsvc(d, 'us-example-1', 'Object Storage', 'ServiceDisruption', [INC('ServiceDisruption')])
    setsvc(d, 'us-example-2', 'Compute', 'NormalPerformance', [INC('Informational', 2)])
    setsvc(d, 'us-example-1', 'Compute', 'ServiceDown', [])
    out, ms = run(OCI, json.dumps(d), {R: 'us-example-1,us-example-2', SV: ''})
    c = comp(out, 'us-example-1/object-storage')
    check('OCI1 two regions x 103 services = 206 component objects', len(out['components']) == 206, len(out['components']))
    check('OCI2 disrupted service: count, impact label, OCID, category as desc, detail',
          c['state'] == 4 and c['inc_count'] == 1 and c['inc_impact'] == 'service disruption' and c['inc_id'].startswith('ocid1.')
          and c['desc'] == 'Storage' and c['detail'] == 'service disruption, 1 event' and c['inc_title'] == '' and c['inc_started'] == 0, c)
    c = comp(out, 'us-example-2/compute')
    check('OCI3 normal service with an Informational event keeps state 0 but surfaces it in detail',
          c['state'] == 0 and c['detail'] == 'informational, 1 event', c)
    check('OCI4 service down with no listed event', comp(out, 'us-example-1/compute')['detail'] == 'service down, no event listed', comp(out, 'us-example-1/compute'))
    ok, why = typed(out); check('OCI5 every service object has the 13 fields with stable types', ok, why)
    check('OCI6 vendor fields unchanged in shape: phase/update_text/phase_path n/a', out['phase'] == 'n/a' and out['update_text'] == 'n/a' and out['phase_path'] == 'n/a', out)
    print('     normalized output for 206 services: %d bytes' % len(json.dumps(out)))
    check('OCI1b two-region payload fits the 64 KB Zabbix text limit',
          len(json.dumps(out)) < 65536, len(json.dumps(out)))

    d = copy.deepcopy(oci)
    setsvc(d, 'us-example-1', 'Object Storage', 'SeverelyDegraded', [INC('Degraded')])
    out, _ = run(OCI, json.dumps(d), {R: 'us-example-1', SV: 'Object Storage'})
    c = comp(out, 'us-example-1/object-storage')
    check('OCI7 unknown status and unknown severity both stay visible',
          c['state'] == 1 and c['status'] == 'SeverelyDegraded' and c['inc_impact'] == 'unrecognized severity Degraded'
          and c['detail'] == 'unrecognized status: SeverelyDegraded' and out['state'] == 1, c)

    d = copy.deepcopy(oci)
    setsvc(d, 'us-example-1', 'Object Storage', 'PartialOutage', [INC('PartialOutage')])
    out, _ = run(OCI, json.dumps(d), {R: 'us-example-1', SV: 'Object Storage'})
    c = comp(out, 'us-example-1/object-storage')
    check('OCI12 PartialOutage recognized: state 4 with partial-outage labels',
          c['state'] == 4 and c['status'] == 'PartialOutage' and c['inc_impact'] == 'partial outage'
          and c['detail'] == 'partial outage, 1 event' and out['state'] == 4
          and out['headline'] == 'us-example-1: Object Storage - partial outage', c)

    d = copy.deepcopy(oci)
    for r in d['regionHealthReports']: r['services'] = r.pop('serviceHealthReports')
    setsvc(d, 'us-example-1', 'Object Storage', 'ServiceDisruption', [INC('ServiceDisruption')])
    out, _ = run(OCI, json.dumps(d), {R: 'us-example-1', SV: 'Object Storage'})
    check('OCI8 services[] accepted as an alias for serviceHealthReports[]', out['state'] == 4 and len(out['components']) == 1, out)

    out, _ = run(OCI, json.dumps({"realm": "OC1", "regionHealthReports": []}), {R: 'us-example-1', SV: ''})
    check('OCI9 empty region catalog = feed failure: ok 0, components omitted', out['ok'] == 0 and 'components' not in out, out)
    out, _ = run(OCI, '{"poll_error":1}', {R: 'us-example-1', SV: ''})
    check('OCI10 poll_error -> ok 0, components omitted', out['ok'] == 0 and 'components' not in out, out)
    d = copy.deepcopy(oci)
    r0 = d['regionHealthReports'][0]['serviceHealthReports'][0]; r0['serviceName'] = 'Object\u2066 Storage <script>x</script>'
    out, _ = run(OCI, json.dumps(d), {R: 'us-example-1', SV: 'object-storage'})
    check('OCI11 service name sanitized (bidi isolate and tags removed)', out['components'][0]['name'] == 'us-example-1 / Object Storage x', out['components'][0]['name'])




def main():
    global results
    ap = argparse.ArgumentParser()
    ap.add_argument('--zabbix-js', default='zabbix_js')
    ap.add_argument('--duk', help='path to a Duktape CLI instead of zabbix_js (development only)')
    ap.add_argument('--show', nargs='+', metavar='ARG', help='statuspage BODY TOKENS | oci BODY REGIONS SERVICES')
    a = ap.parse_args()
    ENGINE['zabbix_js'], ENGINE['duk'] = a.zabbix_js, a.duk
    if not a.duk and not shutil.which(a.zabbix_js):
        print('zabbix_js not found; pass --duk ./duknode for the development shim or --zabbix-js PATH', file=sys.stderr)
        sys.exit(2)
    if a.show:
        fam, path = a.show[0], a.show[1]
        val = open(path, encoding='utf-8').read()
        out = run(SP, val, {M: a.show[2]})[0] if fam == 'statuspage' else run(OCI, val, {R: a.show[2], SV: a.show[3] if len(a.show) > 3 else ''})[0]
        print(json.dumps(out, indent=2, ensure_ascii=False))
        return
    cases()
    print('\n%d/%d v3 checks pass' % (sum(results), len(results)))
    sys.exit(0 if all(results) else 1)


if __name__ == '__main__':
    main()
