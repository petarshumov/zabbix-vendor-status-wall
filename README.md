# Zabbix vendor status wall

Two JavaScript preprocessing normalizers for Zabbix 7.0, plus the test harness that checked them against 35 cases. Companion code for [Build a Vendor Status Wall in Zabbix](https://pshumov.dev/blog/zabbix-vendor-status-wall/).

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
- `vendor_status_cases.py`: the 35-case test harness.
- `duknode`: a small Node shim for the harness's development mode.

## Requirements

- Python 3 for the harness.
- Node only when using the `--duk ./duknode` development path.
- Zabbix's `zabbix_js` binary, or a Zabbix 7.0 server, for the authoritative engine check.

## Quick start

1. Create an HTTP agent item in Zabbix 7.0 that polls the vendor endpoint.
2. Add a preprocessing step of type `Check for not supported value`, params `-1`, error handler `Set value` with `{"poll_error":1}`.
3. Add a `JavaScript` preprocessing step whose body is the matching normalizer file.
4. Set the required user macros on the host or template:
   - Statuspage: `{$VENDOR.COMPONENTS}`
   - OCI: `{$OCI.REGIONS}`, and optionally `{$OCI.SERVICES}`
   - Macro values must not contain a single quote, backslash, CR or newline. Zabbix substitutes the macro as plain text before the script is parsed; a quote in a name token makes the item unsupported rather than returning the `ok:0` failure object. Use tokens without apostrophes.
   - Macro values are comma-separated component or service name tokens exactly as they appear in the feed, matched on whole words. An empty macro reads Unknown; an unmatched token raises state.
5. Add scalar dependent items against `$.ok`, `$.state`, `$.headline`, `$.phase`, `$.next_maintenance`, `$.update_age_minutes`, `$.update_text` and `$.phase_path`. Add a dependent discovery rule against `$.components` for the per-component items; `components` is an array, not a text item.
6. Run the harness before you change either script.

## Tests

Python 3 stdlib only. The preferred engine is Zabbix's own `zabbix_js`; the harness substitutes user macros into a temporary copy first because `zabbix_js` does not resolve them. A Node shim is included for development. The Node shim accepts ES6 syntax, so passing it does not prove the scripts are ES5; use the real Zabbix engine before deploying.

```bash
python3 vendor_status_cases.py --duk ./duknode
# on a Zabbix host, or with zabbix_js on PATH:
python3 vendor_status_cases.py --zabbix-js /usr/sbin/zabbix_js
```

Last run: `35/35 v3 checks pass` using the Node shim. The real `zabbix_js` engine was not exercised here. `v3` is the normalizer schema version, not the release tag.

Inspect one captured body. Pass the path to your own captured response; the repository does not ship a sample response file.

```bash
python3 vendor_status_cases.py --duk ./duknode --show statuspage /path/to/summary.json VEND1
python3 vendor_status_cases.py --duk ./duknode --show oci /path/to/components.json "us-example-1,us-example-2" ""
```

## Contract

The normalizer returns a JSON string with:

- `ok`: `1` when the body parsed and the catalog was non-empty; `0` on a failed poll, non-JSON body, HTML with a 200, an empty catalog, or a caught error.
- `state`: `0` to `5` as above.
- `headline`, `phase`, `update_age_minutes`, `next_maintenance`, `update_text`, `phase_path`.
- `components`: one flat object per selected component. The key is omitted when `ok` is `0` so discovery cannot mistake a failed feed for an empty catalog.

Vendor text is treated as untrusted: HTML tags, control characters and bidi override characters are stripped. The failure branch sets `state` to `1`, except when a macro value breaks the script at parse time before that branch exists.

The Statuspage switch defaults are `INCIDENT_FLOOR = 0` and `MAINT_FLOOR = 0`: the state follows the selected component status unless those switches are raised to 3 and 2. The OCI normalizer refuses more than 220 component objects with `ok:0`; keep each OCI item to two regions, because the serialized JSON exceeds Zabbix's 64 KB Text limit with three.

## Scope

The Statuspage and OCI normalizers are complete and tested under the Node shim. The Azure RSS and Microsoft 365 Graph feeds from the [Field Note](https://pshumov.dev/blog/zabbix-vendor-status-wall/) use separate normalizers and are not included here.

The code is written for Zabbix 7.0's Duktape ES5 preprocessing step. No lookahead regex, no timezone functions, no `Date.parse` for RFC 822 dates; the scripts carry their own timestamp parsers.

## License

MIT
