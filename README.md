# Zabbix vendor status wall

Two JavaScript preprocessing normalizers for Zabbix 7.0, plus the test harness that checked them against 34 cases.

The normalizers turn a vendor status feed into one flat JSON object that a wall of Zabbix items can consume. The state scale is ordered so a broken feed can never read as all clear:

| Value | State | Meaning |
|---|---|---|
| 0 | Operational | selected components all report operational |
| 1 | Unknown | feed broken, include-list unset, token unmatched, or unrecognized status word |
| 2 | Maintenance | in-progress maintenance |
| 3 | Degraded | degraded performance |
| 4 | Partial outage | partial outage |
| 5 | Major outage | major outage |

Unknown sits above operational so a dead feed cannot show green, and below every real issue so it never outranks one.

## Files

- `vendor_status_statuspage.js`: Atlassian Statuspage v2 `summary.json` normalizer.
- `vendor_status_oci.js`: Oracle Cloud Infrastructure `components.json` normalizer.
- `vendor_status_cases.py`: the 34-case test harness.
- `duknode`: a small Node shim for the harness's development mode.

## Quick start

1. Create an HTTP agent item in Zabbix 7.0 that polls the vendor endpoint.
2. Add a preprocessing step of type `Check for not supported value`, params `-1`, error handler `Set value` with `{"poll_error":1}`.
3. Add a `JavaScript` preprocessing step whose body is the matching normalizer file.
4. Set the required user macros on the host or template:
   - Statuspage: `{$VENDOR.COMPONENTS}`
   - OCI: `{$OCI.REGIONS}`, and optionally `{$OCI.SERVICES}`
5. Add dependent items against `$.state`, `$.headline`, `$.phase`, `$.next_maintenance`, `$.update_age_minutes`, `$.update_text`, `$.phase_path`, and `$.components`.
6. Run the harness before you change either script.

## Tests

Python 3 stdlib only. The preferred engine is Zabbix's own `zabbix_js`; the harness substitutes user macros into a temporary copy first because `zabbix_js` does not resolve them. A Node shim is included for development.

```bash
python3 vendor_status_cases.py --zabbix-js /usr/sbin/zabbix_js
# or
python3 vendor_status_cases.py --duk ./duknode
```

Last run: `34/34 v3 checks pass`.

Inspect one captured body:

```bash
python3 vendor_status_cases.py --show statuspage sample_summary.json VEND1
python3 vendor_status_cases.py --show oci sample_components.json "us-example-1,us-example-2" ""
```

## Contract

The normalizer returns a JSON string with:

- `ok`: `1` when the body parsed and the catalog was non-empty; `0` on a failed poll, non-JSON body, HTML with a 200, an empty catalog, or a caught error.
- `state`: `0` to `5` as above.
- `headline`, `phase`, `update_age_minutes`, `next_maintenance`, `update_text`, `phase_path`.
- `components`: one flat object per selected component. The key is omitted when `ok` is `0` so discovery cannot mistake a failed feed for an empty catalog.

Vendor text is treated as untrusted: HTML tags, control characters and bidi override characters are stripped. The failure branch always sets `state` to `1`.

## Scope

The Statuspage and OCI normalizers are complete and tested. The Azure RSS and Microsoft 365 Graph feeds from the accompanying Field Note use separate normalizers and are not included here.

The code is written for Zabbix 7.0's Duktape ES5 preprocessing step. No lookahead regex, no timezone functions, no `Date.parse` for RFC 822 dates; the scripts carry their own timestamp parsers.
