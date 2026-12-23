# Native NAVTEX migration and acceptance

Development baseline: `d0c90bb` (December 23, 2026).
The implementation is opt-in. The existing external feed remains the default.
This is a supplementary weather service, not a substitute for official maritime
safety broadcasts, GMDSS equipment, or the issuing authorities' bulletins.

## What changes

Passage Briefing reads authentic Signal K GPS observations and the existing
`network.internet.state` value, resolves global METAREA collection scope,
discovers current WWMIWS EGC/NAVTEX products, downloads and parses them, and
maintains a persistent offline snapshot. It uses the existing plugin scheduler,
not a separate Node-RED poller. Local selection, geographical grouping and
cross-source duplicate suppression are integrated with Conditions Here.

- Global collection: 21 METAREAs, 22 collection page IDs (VIII-N and VIII-S).
- Default collection and local screening radii: 100 NM each, independently
  configurable.
- Scope is reassessed every minute or after 5 NM movement. Adjacent areas
  within the collection radius are included; previous collection scope is
  retained for 30 minutes once it leaves selection. A geographical gap is
  labelled, not silently treated as an exact match.
- GPS fixes older than five minutes cannot support a fresh local forecast.
  Last known collection scope may be retained when GPS is stale.
- Polls are hourly after successful collection; incomplete collections retry
  after five minutes by default. Offline means no WWMIWS request.
- Cached products are eligible for local selection when retrieved less than
  24 hours earlier. Retrieval age is **not** an assessment of issue or
  validity time. Read the actual forecast's issue/validity period.
- Identical cross-source forecast blocks with compatible metadata are rendered
  once, with provenance; distinct periods, areas, forecasts and warnings
  remain separate. Unknown validity is explicitly not independently verified.

## Deployment prerequisites

An existing, working Signal K installation, authenticated Admin access, fresh
`navigation.position` and available `network.internet.state`. Install the
specific reviewed development archive, not an earlier upstream npm release.
Use the archive/backup procedure in the main README for Docker or native Linux.
The unchanged package version alone does not identify a development commit.

Supply the global METAREA GeoJSON independently of the npm package. The
candidate tested on the NUC has 26 features, 22 normalized regions, four
duplicate polygons, no missing page IDs and SHA-256:

`6205a64b0b22c66c3078ce9b1901b9c82816d4ff0b3f20fe382ffe6ac31b1f1b`

This identifies the tested candidate, not an endorsement of its exact
boundaries. Retain the source provenance and review redistribution rights
before bundling third-party geometry. No official local forecast-area polygon
catalogue is supplied for worldwide coverage.

Validate the dataset with the code actually installed in the Signal K
environment, for example on Docker (substitute container and file paths):

```sh
docker exec -w /home/node/.signalk signalk-server node -e '
const {loadCatalogue} = require("./node_modules/@meri-imperiumi/signalk-passage-briefing/plugin/navtex-metarea.js");
console.log(loadCatalogue("./metarea-global.geojson").metadata);
'
```

## Migration checklist

1. Record the current installed archive/commit and back up the npm manifests,
   installed package, configuration and persistent data using the existing
   installation procedure. Keep the prior archive accessible for npm rollback.
2. Install the reviewed package in external mode, restart if necessary and
   verify normal Signal K health and plugin operation.
3. Place the validated METAREA file in persistent storage. In Docker use the
   container's path in plugin settings, not the host bind-mount path. On the
   tested NUC, host `/opt/signalk/metarea-global.geojson` maps to
   container `/home/node/.signalk/metarea-global.geojson`.
4. Disable only the NAVTEX collector tab in Node-RED and deploy. Retain the
   original deployed flow for rollback; do not delete the whole Node-RED service.
5. In Passage Briefing configuration set the following values:

   | Setting | Recommended initial value |
   | --- | --- |
   | `navtex_mode` | `native` |
   | `navtex_legacy_flow_disabled` | `true` (only after actually stopping legacy polling) |
   | `navtex_metarea_file` | absolute server-side path to validated GeoJSON |
   | `navtex_coverage_file` | optional documented provider-specific area polygons; blank if unavailable |
   | `navtex_manual_metareas` | blank (automatic GPS collection) |
   | `navtex_collection_radius_nm` | 100 |
   | `navtex_local_radius_nm` | 100 |
   | `navtex_poll_minutes` | 60 |
   | `navtex_retry_minutes` | 5 |
   | `navtex_strict` | false (labelled approximations); true excludes approximate geometry |

   Do not change automatic METAREA/UKHO or spool settings unless separately
   intended. Retain legacy local URLs for rollback; confirmed native mode ignores
   recognized local NAVTEX URLs.
6. Save configuration and check native status, first collection, Conditions Here,
   and the persistent cache. Restart/plugin reload must preserve data and settings.
7. Validate offline behaviour without changing navigation data used by operational
   onboard systems. Use an isolated service with a copied cache and injected
   connectivity/GPS providers, as in the regression suite. Do not disconnect
   critical maritime systems solely to test.

## Authenticated diagnostics

Use your existing authenticated Signal K session. For a terminal-only check,
log in on the local Signal K host with a temporary cookie:

```bash
(
  cookie=$(mktemp)
  trap 'rm -f "$cookie"' EXIT
  read -rp "Signal K username: " username
  read -rsp "Signal K password: " password
  echo
  printf '%s' "$password" | curl -fsS -c "$cookie" \
    --data-urlencode "username=$username" --data-urlencode "password@-" \
    -o /dev/null http://localhost:3000/signalk/v1/auth/login || exit 1
  unset password
  base=http://localhost:3000/plugins/signalk-passage-briefing
  curl -fsS -b "$cookie" "$base/api/navtex/status" | python3 -m json.tool
  curl -fsS -b "$cookie" "$base/api/navtex/local/txt"
)
```

Check `state: ready`, `selected: true`, fresh GPS, the expected page IDs,
a successful collection cycle and any failures, as well as cache/publication
errors. `GET /api/navtex/local/json` provides selected and unresolved content;
`GET /api/bulletin` provides the grouped presentation used by Conditions Here.
`POST /api/navtex/refresh` requests an immediate online refresh of the current
scope. A 401 means authentication is required: do not disable security.

Persistent snapshot: `weather/navtex-native.json` relative to the Passage
Briefing data directory. On the tested NUC it is
`/opt/signalk/plugin-config-data/signalk-passage-briefing/weather/navtex-native.json`
on the host. The plugin atomically writes the snapshot and retains prior
retrieved records on collection failure; it reports and does not overwrite an
unreadable/corrupt snapshot.

## Recorded acceptance (NUC, 2026-12-23, build d0c90bb)

| Verification | Observed result |
| --- | --- |
| Complete Windows regression suite | 980 passed, zero failures or skips |
| NUC, Debian/Docker Signal K, Node 24.24.0 | Installed and authenticated API operational |
| Live GPS near southern Portugal | METAREA II automatically selected |
| Live WWMIWS discovery, download and parse | 9 products, zero failures; 2 EGC, 7 NAVTEX |
| Native persistent snapshot | 75 KB, 9 cached products |
| Conditions Here | 5 selected products; 12 source-area blocks rendered as 11 grouped blocks with duplicate source provenance |
| Coverage precision | 100 NM screening radius, approximate and unresolved content notices visible |
| Isolated offline startup using actual cache copy | 9 cached products restored, 5 selected, zero network calls |
| Simulated expiry at +24 h | No fresh local forecast, zero network calls |
| Simulated connectivity recovery with real WWMIWS | 1 cycle, 9 products, zero failures; no further cycle offline |
| Worldwide simulated GPS transitions | All 22 regions identified and scheduled; previous scope retained then expired |
| Stale GPS | Prior collection scope retained; local selection returned HTTP 503 |

The worldwide movement replay used the actual candidate geometry and installed
resolver/scheduler with synthetic collector results. Only METAREA II live product
availability was demonstrated in this deployment. An actual physical internet
outage of the complete production Signal K server was not performed. The tests
above do not establish end-to-end forecast accuracy or local coverage worldwide.

Run the repeatable regression suite with the same validated dataset, e.g.:

```powershell
$env:NAVTEX_METAREA_TEST_FILE = "$env:USERPROFILE\Downloads\metarea-global.geojson"
Test-Path $env:NAVTEX_METAREA_TEST_FILE
npm test
```

The dataset-dependent tests are optional when the variable is absent; do not
count a skipped global-data test as a pass when evaluating worldwide scope.

## Coverage limitation

METAREA boundaries decide **what to collect**. They do not establish individual
forecast-area boundaries or exact proximity of forecast blocks. Supply
provider-specific named-area polygons, validate their names and aliases and
source/version, and use strict mode for non-approximate selection. Even supplied
geometry must be reviewed independently. Approximate screening and unresolved
content remain explicitly identified; a diagnostic-only result is not proof
that there are no warnings. Unresolved data are accessible in diagnostics but
not silently promoted into verified local forecasts.

## Rollback

Switch Passage Briefing to `external`, clear the legacy-disabled confirmation,
save, and only then re-enable/deploy the old NAVTEX Node-RED tab. Confirm the
external source URL is still configured and the existing local feed is fresh.
Both collection modes retain independent caches. If a package rollback is
necessary use the npm manifest/package backup and saved archive procedure in the
main README; do not replace newer runtime data without a separate reason and
backup. Revalidate normal Signal K services.

Retain the native-mode prototype as an opt-in supplementary source until
remaining local-coverage and operational tests appropriate to the vessel have
been completed. The decision to publish or merge a development build is
separate from these acceptance results.
