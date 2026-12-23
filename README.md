# signalk-passage-briefing

Offshore passage daily briefing webapp for Signal K: a plugin that plans and reviews passages for a cruising sailing vessel.

## What it does

- Simulates the passage hourly from the boat's actual position: speed from the vessel's polar, current added, ETA percentiles for the remaining route
- Recommends sail changes hour by hour from what the crew actually did, learned from the electronic logbook
- Rates every hour on the Sereno comfort scale and flags when light air in a residual swell will be worse than a gale
- Renders one unified timeline: sail work, tacks and gybes, clock changes, territorial waters, official alerts, sky events, rain showers, hazards and synoptic front crossings in order
- Times the synoptic front crossings of the route from the GRIB run the weather provider has on board: automatic detection and tracking (work doc #50), rendered as informational timeline rows with the crossing position and expected wind shift
- Fetches bulletins, official structured alerts, global disaster events and synoptic charts for the waters the route actually crosses
- Keeps working offline: everything fetches in the online window and survives the other 23 hours from the cache
- Shows a mini summary on the chart plotter and learns from every logbook entry the crew writes
- Publishes weather warning areas as Signal K regions and notes for chartplotter apps to visualize

The plugin fetches weather along the planned route â€” from the server's Weather API when a provider answers, Open-Meteo otherwise; fetched online, or via a GRIB/text spool when offline offshore. It runs a step-forward isochrone simulation with a monohull comfort model, learns the crew's sail preferences from the electronic logbook, and serves a two-screen webapp: a 24-hour tactical dashboard and a strategic passage summary. See [SPEC.md](SPEC.md) for the full design.

Part of the Lille Ã˜ offshore suite, alongside [@meri-imperiumi/signalk-energy-predictor](https://github.com/meri-imperiumi/signalk-energy-predictor) and [@meri-imperiumi/signalk-logbook](https://github.com/meri-imperiumi/signalk-logbook).

## Data sources

### Signal K

- `navigation.course.activeRoute` â€” the route being sailed; wins over the last briefed route when the cron/oneshot fetch window opens
- `navigation.position` â€” vessel position for the conditions-here empty state and position-only bulletin filtering
- `network.internet.state` â€” connectivity gating (weather, bulletins and backfill only fetch while `online` or `metered`)
- `navigation.state`, `electrical.batteries.house.capacity.stateOfCharge` â€” state machine inputs (moored/anchored/sailing, publication windows)
- `polars.activePolar`, `polars.performanceFactor` â€” the canonical polar resource consumed for boat speed (falls back to a bundled default table)
- Resources API â€” route geometries and polar tables
- History API (on board) â€” wind/attempt snapshots for the sail-event backfill
- Published tile paths â€” `navigation.briefing.generatedAt` / `.route` / `.hasNew` / `.comfort` drive the plotter-extension tile (`.acknowledgedAt` is writable to clear the NEW badge)
- `logentries` resource API (for example [signalk-logbook](https://github.com/meri-imperiumi/signalk-logbook)) â€” crewed sail events (reefs, sail changes) that train the preference matrix; any provider implementing the resource contract works
- [signalk-ships-time](https://github.com/meri-imperiumi/signalk-ships-time) â€” `environment.time.timezoneOffset` / `.timezoneRegion`, the vessel's published timezone: briefing stamps render in ship's time when available (the offset rides on every stamp), falling back to UTC `Z` when nothing is published
- [signalk-watch-schedule](https://github.com/hoeken/signalk-watch-schedule) â€” `watch.state.onWatch`, `watch.state.startedAt`, `watch.system` and `watch.schedule`: the running watch rotation. While a watch is running, planned sail changes anchor to the previous watch handover (both teams awake) instead of sunrise/sunset; boundaries are extrapolated across the forecast horizon from the rotation cycle
- [@signalk/sailsconfiguration](https://www.npmjs.com/package/@signalk/sailsconfiguration) â€” sail inventory used to filter free-text noise out of log entries
- Weather API (`app.weatherApi`) â€” waypoint forecasts from the registered provider, the preferred source (`weather_source: auto`) whenever one answers; [signalk-weather-router-plus](https://github.com/motamman/signalk-weather-router-plus) serves it from its decoded ECMWF run, so briefing numbers match what the router planned with. That source carries combined sea only: swell/wind-sea partitions, the upper-air fields behind the convective warnings and the precipitation fields behind the rain-shower episodes degrade to absent rather than being invented

### External

The Open-Meteo entries below are the fallback weather source: used when no Weather API provider answers (or `weather_source` is `open-meteo`), and the only source of the partition, upper-air and precipitation fields the Weather API providers don't publish.

- [Open-Meteo Forecast API](https://open-meteo.com/en/docs) â€” surface wind, gusts, MSL pressure, CAPE, precipitation (hourly rate and probability) and the pressure-layer fields behind the K-index (best-match model)
- [NOAA SWPC planetary K-index forecast](https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json) â€” geomagnetic activity behind the aurora advisories
- [JPL SBDB query API](https://ssd-api.jpl.nasa.gov/doc/sbdb_query.html) â€” comet brightness parameters (M1/K1) behind the Sky Notes comets
- [CelesTrak](https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle) â€” two-line elements for the crewed stations (ISS, Tiangong); bright satellite passes are propagated locally from the fetched TLEs with SGP4, gated to nautical night, clear sky and a 15Â° haze line. The same service's per-catalog queries (`gp.php?CATNR=â€¦`) supply the current elements of decaying satellites named by Space-Track's reentry predictions
- [NOAA TGFTP radiofax tree](https://tgftp.nws.noaa.gov/fax/) and the [BoM difacs charts](http://www.bom.gov.au/difacs/) â€” synoptic surface-analysis charts per METAREA zone (work doc #11), per the schedule in [otherfax.txt](https://tgftp.nws.noaa.gov/fax/otherfax.txt)
- [UKHO Admiralty MSI API](https://msi.admiralty.co.uk/) â€” structured NAVAREA navigational warnings for the resolved zone; the third rung of the GMDSS bulletin fetch ladder (TGFTP raw text, WMO GMDSS portal, then UKHO MSI JSON) and also accepted verbatim as a `bulletin_urls` source
- [GDACS RSS](https://www.gdacs.org/xml/rss.xml) â€” EU JRC global disaster alerts (earthquakes, tropical cyclones, floods, volcanic activity), filtered route-relative by alert level and corridor distance: they ride the unified passage timeline and publish as georeferenced chart notes (work doc #22)
- [Open-Meteo Marine API](https://open-meteo.com/en/docs) â€” NOAA GFS-Wave 0.25Â° combined sea/wind sea/swell partitions, and MÃ©tÃ©o-France SMOC surface currents
- NOAA TGFTP (`tgftp.nws.noaa.gov`) â€” raw METAREA bulletin text for the resolved GMDSS zone's station (e.g. `FQPS01 NFFN` for XIV)
- WMO GMDSS portal (`weather.gmdss.org`) â€” per-zone bulletin pages, fallback when the TGFTP station is not configured
- api.weather.gov product API â€” US High Seas Forecast texts (default `bulletin_urls`: HSF NP/EP1/EP2); extra sources can be added via the `bulletin_urls` configuration (plain text or api.weather.gov product URLs; UKHO MSI JSON works too)

### Install the fork build

Download and extract the [Passage Briefing 0.16.3 installation bundle](https://github.com/SFH008/signalk-passage-briefing/releases/tag/install-080d9c5). It includes the plugin tarball, embedded Node-RED flow, and instructions for Docker and native Linux.

On a Docker host, run the installer with the Signal K container name. Restart the container after the installer reports success.

```sh
sh install.sh docker signalk-server && docker restart signalk-server
```

The installer saves the package under `vendor/` in the Signal K settings volume as a local npm dependency. Keep the saved tarball with the volume so future npm installs can resolve it under the default package policy.

### Install this development branch on another server

The release bundle above is the legacy 0.16.3 build. For the native NAVTEX release, select the appropriate commit-based archive from https://github.com/SFH008/signalk-passage-briefing/releases. It does **not** contain the subsequent Tactical, Strategic and Conditions Here layout changes. To install those changes, package this branch (or a reviewed commit from it) and install the resulting archive. Do not select the upstream npm package expecting it to contain this fork's changes.

Prerequisites:

- An initialized Signal K server and its Admin login.
- Node.js **22.12 or newer**, npm and Git on the machine building the archive.
- For Docker, shell access to the Docker host and permission to run Docker commands.
- A persistent Signal K settings volume. The examples use container `signalk-server` and settings directory `/home/node/.signalk`; substitute your installation's values.

Run the following on a Linux host (with or without Docker). The server address and SSH username are installation-specific; no password or token belongs in the repository.

```sh
ssh YOUR_USER@YOUR_SERVER

git clone --branch main --single-branch \
  https://github.com/SFH008/signalk-passage-briefing.git
cd signalk-passage-briefing
git status --short
git rev-parse HEAD

# Record this commit so the installation can be reproduced later.
# For a particular revision, use: git checkout YOUR_REVIEWED_COMMIT
build=$(git rev-parse --short HEAD)
archive=$(npm pack --ignore-scripts --silent)
artifact="passage-briefing-${build}.tgz"
mv -- "$archive" "../$artifact"
sha256sum "../$artifact"
```

Keep the archive, its checksum and the full commit ID. `npm pack` packages the browser assets and plugin code without installing the plugin into the build machine. Archive installation in the Signal K environment resolves its runtime dependencies, so that environment needs network access or a populated npm cache.

For Docker, inspect the target before installing. For a native Linux installation, continue with **Native Linux installation (without Docker)** below instead.

```sh
container=signalk-server
settings=/home/node/.signalk
docker ps --filter "name=$container"
docker inspect "$container" --format '{{json .Mounts}}'
docker exec "$container" node --version
docker exec -w "$settings" "$container" test -f package.json
```

Confirm that the settings directory is on persistent storage. Back up the settings volume using your normal backup procedure before changing dependencies. The following additionally saves the current npm manifests and installed Passage Briefing package, including any previously applied browser-layout patches:

```sh
docker exec -w "$settings" "$container" sh -eu -c '
  backup=$(mktemp -d ./.passage-install-backup.XXXXXX)
  cp -p package.json "$backup/"
  if [ -f package-lock.json ]; then cp -p package-lock.json "$backup/"; fi
  if [ -d node_modules/@meri-imperiumi/signalk-passage-briefing ]; then
    cp -a node_modules/@meri-imperiumi/signalk-passage-briefing "$backup/plugin"
  fi
  printf "Backup directory: %s/%s\n" "$PWD" "$backup"
'
```

Record the printed backup directory. Copy and install the archive:

```sh
docker cp "../$artifact" "$container:/tmp/$artifact"
docker exec -e ARTIFACT="$artifact" -w "$settings" "$container" sh -eu -c '
  mkdir -p vendor
  cp "/tmp/$ARTIFACT" "vendor/$ARTIFACT"
  npm install --save --no-audit --no-fund "./vendor/$ARTIFACT"
  node -p "require(\"./node_modules/@meri-imperiumi/signalk-passage-briefing/package.json\").version"
'
```

Only restart after installation succeeds. A full package install can change server code and requires a restart; the three-file browser-asset updates used during layout development did not.

```sh
docker restart "$container"
docker logs --since 2m --tail 100 "$container"
docker exec "$container" node -e '
fetch("http://127.0.0.1:3000/signalk", {signal: AbortSignal.timeout(10000)})
  .then(r => { console.log("Signal K HTTP", r.status); if (!r.ok) process.exitCode = 1; })
  .catch(e => { console.error(e.message); process.exitCode = 1; });
'
```

Allow startup to complete before running the HTTP check; repeat it if necessary. In Signal K Admin, enable/configure Passage Briefing and open it from Webapps. A successful `/signalk` response confirms server availability, not that every optional data source is configured.

### Native Linux installation (without Docker)

These commands install the plugin into an **existing, initialized Signal K server**, including a Raspberry Pi or OpenPlotter host. They do not install Signal K itself. Build the archive using the Git checkout and `npm pack` procedure above, or transfer that archive and its recorded checksum to the new host. The native server also needs Node.js **22.12 or newer** and npm, available to the account running Signal K.

Identify the actual service name, service account and settings directory before proceeding. The examples below use `signalk.service`, account `signalk` and `/home/signalk/.signalk`; replace them throughout. OpenPlotter and other installations may run under a different account. The service's command line may override the default settings directory.

```sh
systemctl list-unit-files '*signalk*'
sudo systemctl cat signalk.service
sudo systemctl show signalk.service -p User -p Group -p ExecStart -p WorkingDirectory
```

Back up the complete settings directory using your normal backup procedure. Stop Signal K before changing its dependencies, then open a shell as its service account:

```sh
sudo systemctl stop signalk.service
sudo -iu signalk
```

Run the following **in that service-account shell**. Set `archive` to the absolute path of the archive you built or transferred; the service account must be able to read it. Use the same Node/npm installation as the running server, particularly if it uses a version manager. If this account has no login shell, have the administrator run these commands under that account using the service's configured environment.

```sh
set -eu
settings=/home/signalk/.signalk
archive=/absolute/path/to/passage-briefing-COMMIT.tgz

node --version
npm --version
test -r "$archive"
test -f "$settings/package.json"
test -w "$settings"
sha256sum "$archive"
```

Confirm Node meets the minimum version and the checksum matches the recorded build checksum before continuing. Install locally as this account; running `sudo npm install` can leave files owned by root that Signal K cannot update.

```sh
cd "$settings"
backup=$(mktemp -d ./.passage-install-backup.XXXXXX)
cp -p package.json "$backup/"
if [ -f package-lock.json ]; then cp -p package-lock.json "$backup/"; fi
if [ -d node_modules/@meri-imperiumi/signalk-passage-briefing ]; then
  cp -a node_modules/@meri-imperiumi/signalk-passage-briefing "$backup/plugin"
fi
printf 'Keep this backup path: %s/%s\n' "$PWD" "$backup"

mkdir -p vendor
artifact=$(basename "$archive")
cp "$archive" "vendor/$artifact"
npm install --save --no-audit --no-fund "./vendor/$artifact"
node -p 'require("./node_modules/@meri-imperiumi/signalk-passage-briefing/package.json").version'
exit
```

Record the printed backup path. Keep the archive in `vendor/`: `package.json` now references this local file for subsequent npm installs. Only after installation succeeds, run these commands from your administrator shell:

```sh
sudo systemctl start signalk.service
sudo systemctl status signalk.service --no-pager
sudo journalctl -u signalk.service --since '5 minutes ago' --no-pager -n 100
curl --fail --show-error http://127.0.0.1:3000/signalk
```

Allow startup to complete and repeat the HTTP check if needed. Substitute the configured port, HTTPS URL or reverse-proxy address where applicable. Open Signal K Admin, enable/configure Passage Briefing, open it from Webapps and follow **Configure and verify a new installation** below. Use the journal commands above wherever those instructions mention Docker logs. Hard-refresh existing browser tabs with **Ctrl+F5**.

If Signal K uses a user-level systemd unit, run `systemctl --user` and `journalctl --user` as its service account instead of the system-level commands above. For PM2, another supervisor or a manually started server, use that installation's normal stop/start and log commands, preserving its account, environment and settings directory.

#### Native Linux rollback

Stop Signal K using its service manager. As the same service account, enter the settings directory and set `backup` to the absolute backup path recorded above:

```sh
set -eu
cd /home/signalk/.signalk
backup=/home/signalk/.signalk/.passage-install-backup.REPLACE_ME
test -f "$backup/package.json"
cp -p "$backup/package.json" package.json
if [ -f "$backup/package-lock.json" ]; then
  cp -p "$backup/package-lock.json" package-lock.json
else
  rm -f package-lock.json
fi
npm install --no-audit --no-fund

# Restore any browser patches saved from the previous installation.
if [ -d "$backup/plugin" ]; then
  if [ -e node_modules/@meri-imperiumi/signalk-passage-briefing ]; then
    mv node_modules/@meri-imperiumi/signalk-passage-briefing "$backup/replaced-plugin-$(date +%s)"
  fi
  mkdir -p node_modules/@meri-imperiumi
  cp -a "$backup/plugin" node_modules/@meri-imperiumi/signalk-passage-briefing
fi
```

Keep any older `vendor/` archive referenced by the restored manifest available. Start the service from the administrator shell, check its journal and HTTP endpoint, and hard-refresh the browser. If the dependency install fails, leave the service stopped and restore the complete pre-install settings backup before starting it.

### Configure and verify a new installation

1. Confirm that `navigation.position` updates for `vessels.self`, and that `network.internet.state` is supplied by the internet-state plugin. Configure the house battery SoC source for that vessel; the current code reads `electrical.batteries.house.capacity.stateOfCharge`.
2. Configure the boat's hull, polar and optional logbook/energy/weather providers as described below. An active route is needed for the passage screens; Conditions Here works without one.
3. If using the local NAVTEX flow, import and configure it on the new server as described in **Embedded Node-RED setup** below. Change all hostnames, ports and path prefixes to the new installation. `127.0.0.1` inside a container means that container; it cannot reach a separate Node-RED container without a suitable Docker-network hostname or host address.
4. For an external Node-RED installation, select its authenticated Signal K connection in the live `navigation.position` subscription. A Data Browser value alone does not connect the flow. Do not use the energy predictor's `windProtection.position` as the vessel position. HTTP 401 means authentication is required; do not disable server authentication to fix it.
5. Select the local JSON feed in Passage Briefing settings and disable automatic METAREA/UKHO sources if the local feed is intended to be the only bulletin source. Inspect the flow's `/navtex/local/status` and `/navtex/local/json` endpoints first. `radiusNm=500` means 500 nautical miles (926 km). Approximate screening and unresolved coverage must remain identifiable; use `strict=1` when requiring supplied/declared geometry.
6. Click **Update now**, then hard-refresh the browser with **Ctrl+F5**. Check Data Sources, briefing timestamps and Docker logs. Verify a no-route Conditions Here view and an active-route Tactical/Strategic view. Missing optional alerts/events can hide their panels.

The development layout uses paired 50/50 panels on wider screens and stacks them below 700 px. Tactical pairs Next 24 Hours with Official Alerts and its 640 px map with Logbook Backfill. Strategic pairs Passage Timeline (left) with ETA & Motor Plan (right), the map with METAREA Bulletin, and Official Alerts with Data Sources. Conditions Here pairs conditions with the permanently expanded local bulletin reader, and celestial/space events with Official Alerts.

### Roll back or upgrade later

Keep the last working package archive, the recorded commit/checksum and the printed backup directory. To roll back a package installation, restore the saved `package.json` and `package-lock.json` (if present) from that backup into the Signal K settings directory and run `npm install --no-audit --no-fund` there. If there was no lockfile before installation, remove the newly created lockfile before restoring that previous manifest state. Check that the restored local `file:vendor/...` dependency still has its archive available.

If the previous installation included direct browser-file patches, restore the backed-up `plugin` directory over the installed Passage Briefing package **after** npm has restored dependencies. Preserve its ownership and permissions. Restart Signal K, repeat the health check and hard-refresh the browser. A first installation has no previous package to restore; use the pre-install settings-volume backup to return to its prior state.

For future upgrades, repeat the archive procedure from a clean checkout of the reviewed commit, use a new commit-based archive filename and take another backup. The package version can remain the same across development commits, so version `0.16.3` alone does not identify which layout is installed. Direct edits under `node_modules` survive only while those files remain on persistent storage; a package reinstall can overwrite them. Installing an archive built from the desired commit makes those changes reproducible.

### Use a local Node-RED NAVTEX feed

In the Passage Briefing plugin settings, turn off **Fetch automatic METAREA and UKHO bulletins** and replace the entries under **High Seas Bulletin Sources** with your local Node-RED URL. Automatic sources are enabled by default for existing installations.

- Use `http://<server>:<port>/navtex/local/json?mode=radius&radiusNm=100` for a 100 nautical mile search around the live vessel position. Adjust the radius to suit your passage. Add `&strict=1` to use verified coverage supplied to the flow and declared product coverage in place of its approximate screening envelopes.
- With the matching Node-RED function update, add `&position=signalk` to let Passage Briefing send the vessel's current Signal K coordinates to the configured endpoint. While online, Passage Briefing checks movement every minute and refreshes the local feed after 10 nautical miles of movement or one hour at the same location. This uses the flow's available geographic coverage and leaves planned-route calculation and other bulletin sources on their existing schedules.

#### Embedded Node-RED setup

1. Import [the included NAVTEX flow](doc/navtex-metarea-i-ii-iii-embedded.flow.json) into the embedded Node-RED editor from **Signal K Admin â†’ Webapps â†’ Node-RED**. Enable one NAVTEX tab and deploy. The flow polls WMO at startup and hourly.

The flow filename is retained for compatibility, but collection now accepts any configured METAREA from 1 to 21. Set the Node-RED flow environment variable `NAVTEX_METAREAS` to a comma-separated list (for example `14,15`), or supply an array of numbers in `flow.navtexLocalConfig.metareas` (which takes precedence). An unset configuration preserves the original 1,2,3 polling list; an invalid configuration rejects polling rather than silently fetching all areas. METAREA VIII uses both WMO pages, 8N and 8S, and retains their source identifiers. WMO product availability varies: [WWMIWS portal](https://wwmiws.wmo.int/index.php/metareas/bulletinsetlist).

For any METAREA, use the flow's verified GeoJSON coverage input to supply provider-specific named-area polygons, optional aliases and source URLs. The collector and named-area parser support these names without code changes. Radius filtering uses supplied coverage (the legacy European screening envelopes remain marked approximate and can be disabled with `strict=1`). A missing polygon or unknown forecast heading does not make a product local. This change does not install a validated worldwide polygon catalogue or automatically change the polling list with GPS position; those are separate requirements. Existing automatic METAREA sources may still be used independently. Whole-product coverage matches remain inspectable in the flow but are not promoted to block-level forecasts in Passage Briefing without individual area selection.
2. Set **High Seas Bulletin Sources** to the URL below, save, and click **Update now** after the first poll. Adjust `radiusNm` for your waters.

```text
http://127.0.0.1:3000/plugins/signalk-node-red/redApi/navtex/local/json?mode=radius&radiusNm=100&position=signalk&transport=embedded
```

Passage Briefing supplies the live position inside the Signal K process. The flow uses Signal K's embedded client and contains no credentials.
- Use `http://<server>:<port>/navtex/local/json?mode=areas&area=2&names=SAO%20VICENTE,CADIZ` for a fixed set of named forecast areas. Set the METAREA number and names for your waters.

Existing `/navtex/local/txt` and `/navtex/local/md` URLs use the sibling JSON endpoint with the same query parameters. For this feed, **Warnings for these waters** shows explicit warnings tied to selected named areas. The bulletin reader includes their forecast blocks. Whole-product matches and location-unresolved text are available in Node-RED's feed. Node-RED's retrieval timestamps determine cache freshness, as distinct from the issuing authority's validity period.

#### Global METAREA resolver (standalone, Phase 6B)

`plugin/navtex-metarea.js` validates and loads a locally supplied WGS84 GeoJSON FeatureCollection containing Polygon/MultiPolygon features with `properties.metarea` (Roman numerals or WMO page IDs, including explicit VIII-N and VIII-S). All 22 regions are required by default; identical geometries within a region are consolidated, while distinct parts are retained. The source dataset is not included in this repository. Validation covers structure, coordinates, closed/non-degenerate rings and required identifiers; it does not certify full topology, maritime boundary accuracy, completeness or redistribution rights. Distance uses short great-circle segments approximating the coordinate-linear polygon edges. The METAREA catalogue defines collection scope only; it is not the local forecast-area catalogue used by the radius selector.

```js
const { loadCatalogue, createResolver } = require("./plugin/navtex-metarea");
const catalogue = loadCatalogue("/path/to/metarea-global.geojson");
const resolver = createResolver(catalogue);
const selection = resolver.update({
  latitude: 37.1086,
  longitude: -8.6742,
  timestamp: new Date().toISOString(),
});
console.log(selection);
```

The example is for a synthetic position; actual callers must pass the original observation timestamp from Signal K (ISO string or Unix milliseconds), not the current time. Results contain `primaryPageIds`, `selectedPageIds` (including 8N/8S), numeric `metareas` for the existing collector, per-page selection reasons and distance estimates, position/time diagnostics, and GPS/selection status. Both sides of the Date Line are supported. Adjacent polygons within 100 NM are included, as are all overlapping or shared-boundary areas. If GPS is outside every polygon, the resolver selects all areas within the radius, or the two nearest if none are nearby, and explicitly reports a gap rather than a verified position match.

Options: `radiusNm` (100), `reevaluateMs` (60000), `movementNm` (5), `retentionMs` (1800000), `maxGpsAgeMs` (300000), and optional `manualMetareas` (nonempty array of page identifiers or area numbers). Previous active areas are retained for 30 minutes from detection of a transition. A missing, stale, future or out-of-order fix preserves the last scope with stale status; startup without a fix/override returns unavailable. No automatic global fetch is initiated. Numeric area 8 corresponds to both existing WMO pages; per-page scope is available for future collector integration.

The resolver is not yet wired into operational polling. Phase 6C migrates collection and selection into Passage Briefing itself, then connects live GPS, startup/failure fallback and warning visibility. Current Node-RED polling and UI behavior remain unchanged during migration. METAREA-level proximity does not determine individual local forecast relevance.

Run the standalone synthetic tests with `node --test tests/navtex-metarea.test.js`. For the optional smoke test of the specific 26-feature NGA candidate dataset, set `NAVTEX_METAREA_TEST_FILE` to an absolute path before running the same command. That extra test pins the known candidate's counts and example positions; it is not a certification of the original or future data versions.

#### Native WWMIWS source and bulletin parser (Phase 6C.1)

The native collection adapter is available as `plugin/navtex-source.js` and uses `plugin/navtex-parser.js` for text/HTML extraction, paragraph reconstruction and cache-compatible candidate records. They migrate the embedded flow's discovery, download and extraction rules to testable JavaScript modules without a Node-RED runtime or new package dependencies. The legacy named-area vocabulary is retained for compatibility and can be extended with supplied per-METAREA GeoJSON names/aliases; neither the source nor the parser decides whether a forecast is geographically local.

`collectNavtex(selection, options)` performs exactly one explicit, finite collection cycle. Supply an array of METAREA identifiers or the resolver's `selectedPageIds`; numeric VIII expands to 8N and 8S, while a split page ID collects only that service. It returns `{ pages, entries, failures, diagnostics }`. Source page/product metadata, original normalized raw text, extracted text and paragraph-format version 3 are preserved. Incomplete/failed inputs do not create cache entries. It never writes to the cache, schedules polling, subscribes to GPS or starts fetching on import.

Discovery converts the known WWMIWS popup links to download URLs without executing JavaScript. Requests are restricted to the known HTTPS WWMIWS endpoint and redirects are rejected. By default requests are sequential with one-second spacing, 30-second per-request timeout, 4 MiB maximum response size and 256 discovered products per page. Options include `navtexOnly`, `coverage`, `signal` (caller cancellation), and the transport limits `requestIntervalMs`, `timeoutMs`, `maxResponseBytes`, `maxProductsPerPage`. For deterministic tests the caller can inject `fetchImpl` and `now`. A partial collection reports failures alongside successful entries. Explicit cancellation rejects the cycle. No operational configuration activates the adapter yet.

The later native service must reuse the plugin's internet-state gating, single-flight scheduling, retries and persistent cache, preserve existing first-seen timestamps and newer editions when merging candidate records, and keep warnings/cache visible when collection or GPS fails. Until that integration is validated, the existing Node-RED feed remains the operational source.

Run `node --test tests/navtex-native-source.test.js` for mocked transport and legacy-flow comparison tests. These tests do not contact WWMIWS or certify live availability.

#### Native geographical selection (Phase 6C.2)

`plugin/navtex-coverage.js` compiles the separate **local forecast-area** GeoJSON catalogue (not the global METAREA polygons). Every feature requires `properties.area` (integer 1â€“21), `sourceUrl` (HTTP(S)), at least one of `name` or `product`, optional aliases and a closed non-degenerate WGS84 Polygon or MultiPolygon. Optional `approximate: true` explicitly marks screening geometry. Product-specific named areas override corresponding generic areas, and multiple pieces of a named area remain eligible. The shared Phase 6B geometry kernel handles the Date Line, holes and nautical-mile distance to coverage boundaries. Validation is structural, not a certification of polygon topology or forecast boundaries.

`plugin/navtex-selector.js` exports `selectNavtex({ entries, catalogue, metareaCatalogue, config, query, format, position, now })`. It accepts a cache snapshot, a compiled forecast catalogue from `createCoverageCatalogue()` / `loadCoverageCatalogue()`, the optional global METAREA catalogue, a live GPS observation and the existing local feed query parameters. It returns `{ statusCode, headers, payload }` with the local-5 JSON/status/text/Markdown contract. It never makes HTTP requests, modifies source entries, or changes the live GPS position. Radius selection checks individual forecast polygons across all supplied METAREAs; the global catalogue is used for automatic single-METAREA scope in named/metarea modes. If that position matches multiple METAREAs or none, explicit scope is required. The former approximate European named/metarea fallback and Iberian preset are retained only for compatibility; strict mode excludes approximate local coverage, including supplied features explicitly marked approximate.

The native selector retains recent retrieval and newest-edition rules, the existing explicit Atlantic product-bounds declaration, whole-product versus individual-block distinction, and source attribution. It also keeps unassigned context separate, avoids attaching unfamiliar standalone colon headings to the preceding known area, and labels only the geometrically matched members of grouped forecasts as local. Original grouped forecast wording is retained. Unresolved sections and product-only coverage are available in the JSON feed for inspection, not promoted as confirmed local forecasts. Recognition of arbitrary unknown forecast headings is still limited; a worldwide provider-specific named-area catalogue is required in Phase 7. Retrieval freshness is not bulletin validity.

The new selectors are not yet wired into the live plugin or Node-RED flow. Their response contract retains compatibility with the current local feed parser; Phase 6C.3/6C.4 will connect live GPS, schedule native collection, merge the persistent cache and expose status/unresolved content. For compatibility a request with `position=signalk` and no `positionTime` uses receipt time; the native service must provide the original Signal K observation timestamp and must not manufacture a fresh fix. The default 500 NM radius when no query/config is supplied retains the legacy standalone selector contract (the native operational default is to be 100 NM).

Run `node --test tests/navtex-selector.test.js` for representative legacy-flow comparisons, geographic boundary cases, grouped forecasts, warning-context handling and feed-contract checks. These are deterministic local tests, not validation of worldwide operational coverage.

#### Native service orchestration (Phase 6C.3)

`plugin/navtex-service.js` composes the METAREA resolver, WWMIWS adapter, in-memory cache and geographical selector. Construct it with `createNavtexService({ enabled, getPosition, isOnline, metareaCatalogue, forecastCoverage, resolverOptions, initialEntries })`. Native collection is disabled unless `enabled: true` is passed explicitly. Provide the compiled global METAREA catalogue, or an explicit manual collection scope in `resolverOptions.manualMetareas`; there is no default European or worldwide polling list. `getPosition` returns the existing Signal K observation (including its original timestamp, either nested in the Signal K value wrapper or flat). `isOnline` returns the existing plugin's boolean connectivity state. Unavailable, invalid, future, stale and out-of-order observations do not create a fresh fix.

The service exposes `start()`, `tick({force})`, `stop()`, `status()`, `snapshot()` and `select({query,format})`. The plugin should call `tick()` from its existing minute scheduler and on relevant GPS/connectivity changes, with no second timer. Optional `ownTimer: true` provides a standalone 60-second scheduler; `stop()` clears that timer and aborts and awaits the outstanding collection. No network activity happens during construction. New due METAREA pages are collected on the next tick, and each successful page is scheduled hourly after completion. Failed/partial pages retry after five minutes by default. A single flight prevents overlapping requests; movement during an active collection updates scope but waits until the next tick after completion for new pages. Offline connectivity prevents even forced downloads and aborts a pending cycle when observed. An aborted cycle does not commit its late result. Stale GPS retains the previous collection scope (if any), but does not permit stale local-radius selection.

The service uses a 100 NM local-forecast radius by default and the Phase 6B resolver defaults (100 NM collection proximity, 5 NM movement, 60-second reevaluation, 30-minute retention and 5-minute maximum GPS age). The collector's request pacing remains unchanged. `snapshot()` returns detached copies of cached source pages and raw/normalized bulletin entries; the merge keeps separate VIII-N/S editions, retains a previous newer issue and refreshes the retrieval timestamp of unchanged editions without resetting first-seen time. An expired cached product is still inspectable, not served as fresh. `select()` works without internet from the cache and observed GPS; it rejects caller-supplied GPS overrides rather than manufacturing a new fix. `status()` reports selection, per-page retry scheduling, failures and cache counts. The source adapter may be injected for tests.

This is an isolated native service with an in-memory cache and initial snapshot input, **not an activated Signal K feature**. Phase 6C.4 must wire the service to the actual plugin lifecycle/providers, persist cache snapshots and integrate configuration/API/source status. The independent Node-RED flow cannot be disabled automatically by this module; native mode must remain off until the operator explicitly switches collection ownership and stops the legacy flow. No live settings, existing flow, or UI are changed by this patch.

Run `node --test tests/navtex-service.test.js`. Set `NAVTEX_METAREA_TEST_FILE` to the previously downloaded candidate GeoJSON path to include the optional global movement smoke test. Tests use synthetic observations and mocked WWMIWS responses, including an end-to-end native discovery/download/parser/selector check.




- [Space-Track](https://www.space-track.org) â€” TIP (Trajectory Impact Prediction) messages, the only machine-readable source of satellite reentry predictions; needs a free account configured in the plugin, without which the reentry watch stays off. The predicted decay is refined on board with the object's CelesTrak elements and the vessel-visible geometry (fireball at night, sunlit smoke streak by day) computed from the propagator and the sky, not taken from the message
- [Launch Library 2](https://thespacedevs.com/llapi) â€” upcoming rocket launches with pad coordinates (no account); the briefing names only launches whose twilight geometry would make the plume visible from the vessel's position

All external fetches are online-gated and cached to the plugin data directory, so the last payloads survive the offline hours.

## Telling the plugin about your hull

With the boat's hull known, the comfort model upgrades from the calibrated heuristic to researched physics: Jensen, Mansour & Olsen's (2004) closed-form seakeeping estimates drive the hourly motion rating, the acceleration is weighted with the ISO 2631-1 motion-sickness curve before the comfort bands see it, and every hour carries an RMS roll figure flagged against the crew-action limits (4Â° â€” deck work still possible; 0.2 g â€” tasks and seasickness). Roll also votes in the comfort tier: â‰¥ 5Â° RMS caps the hour at Sporty, â‰¥ 9Â° at Rough, â‰¥ 13Â° at Miserable â€” vertical acceleration alone cannot see a boat rolling its guts out in a beam sea, which is exactly how the worst days happen. Without the hull the hour falls back to the older encounter-period model â€” same scale, coarser physics.

The boat's own Signal K data wins: anything published under `design.*` (beam, waterline length, canoe draught, displacement â€” the Vessel Base Data page) is used as-is. The plugin settings only fill what the boat does not publish, and what nobody provides stays missing â€” the Data Sources checklist carries a "Hull description" row showing which numbers are grounded, which are missing, and which motion kernel is therefore judging your hours. Two notes on meanings: the draught the model wants is the **canoe-body draught** (bare hull, no keel or rudder â€” not the maximum draft on the data plate), and displacement should be the boat **as she sails**, not the empty brochure figure.

What to enter, and how to get it:

- **Waterline length** (`waterline_length_m`) â€” from the builder's specifications; [sailboatdata.com](https://sailboatdata.com) carries most designs. A boat that doesn't publish it falls back to her overall length as a coarse stand-in; a number here overrides both.
- **Hull beam** (`hull_beam_m`) â€” specifications, or a tape measure amidships.
- **Canoe-body draught** (`hull_canoe_draft_m`) â€” the hardest of the four: the immersion of the bare hull. Class documents or lines plans state it; otherwise a depth-sounder reading alongside (checked against a charted depth) and a look at where the boot stripe sits gets you close. For a long-keeler it is typically a bit over half the maximum draft.
- **Displacement** (`hull_displacement_kg`) â€” the specification's light-ship weight, but prefer the figure for the boat as she actually sails: registered tonnage, or light ship plus tanks, gear and the anchor locker's ambitions. A 10 % error here moves the result far less than a missing number does.
- **Roll natural period** (`hull_roll_period_s`) â€” the one that unlocks roll, and measurable in two minutes at the still dock: push the shrouds or swing crew weight side to side, time at least five full roll cycles rail-to-rail, and divide seconds by cycles; repeat until two tries agree. Heavy full-keel cruisers typically roll at 4â€“5 seconds. With this entered, the per-hour RMS roll, the deck-work flags and the roll vote in the comfort tier all come alive â€” it is the boat telling the model her own mind, and it beats the alternative (a metacentric height from stability papers, which the IMO's period formula then misreads for heavy full-keelers) hands down.
- **Metacentric height GM** (`hull_gm_m`) â€” only if you have stability documentation; the roll period above is easier and better. Signal K publishes neither, so these two settings are the only sources.
- **Acceleration evaluation point** (`hull_accel_point_m`) â€” where the crew actually sits, in meters forward of amidships; the after cockpit is around âˆ’2. Default 0.
- **Hull type** (`hull_type`) â€” leave empty for the monohulls this model is built for; a known catamaran or trimaran is told honestly that the motion numbers do not apply rather than being judged by the wrong physics.

All roll figures are model estimates â€” right within a band, not instrument readings â€” and the standing caveat of every forecast applies: the seas a forecast grid describes are open-ocean seas; what an archipelago does to them is the skipper's knowledge, not the model's.

## Pairing with Weather Router Plus

[signalk-weather-router-plus](https://github.com/motamman/signalk-weather-router-plus) plans the passage: isochrone routing against the vessel's polar on the ECMWF open-data run it keeps decoded on disk, with map overlays, tides and currents. Activate the route it publishes to the Resources API, and this plugin briefs it â€” `navigation.course.activeRoute` wins over the last briefed route at the next fetch window, and with `weather_source: auto` (the default) the briefing reads its forecasts from the router's Weather API provider. One forecast on board, planner and briefing in agreement: the router for planning and visualization, the briefing for the underway daily routine (comfort, sail changes, bulletins, energy).

## Pairing with Watch Schedule

[signalk-watch-schedule](https://github.com/hoeken/signalk-watch-schedule) runs the crew's watch rotation and publishes it under `watch.*`. When a watch is running, this plugin reads the schedule at app load and moves planned sail changes (reefs, canvas work) to the *previous* watch handover â€” the moment both teams are awake on deck â€” rather than sunrise/sunset; tacks and gybes stay at their tactical times, since course work can't wait for a handover. The watch boundary wins over sunlight. Without a running watch, canvas work anchors to the next sunrise/sunset. Webapp-side only: no configuration, and the briefing works unchanged when the plugin is absent.

## Pairing with GRIB Downloader and Weather Provider

[signalk-grib-downloader](https://github.com/meri-imperiumi/signalk-grib-downloader) fetches GRIB runs for the boat's area (default boat-centered, or a box you draw) and [signalk-grib-weather-provider](https://github.com/macjl/signalk-grib-weather-provider) decodes them into grid caches. When a cached run reaches the boat's waters, the briefing detects the synoptic fronts, troughs and pressure centres in it, tracks each feature through the forecast steps (first ~5 days), and times the crossings of the boat's *scheduled* position â€” the same simulation the webapp runs â€” as ðŸŒ¬ informational timeline rows pinned to the crossing point. Runs carrying 850 hPa fields (GFS via the downloader's default fetch) type the fronts cold, warm or stationary with the thermal front parameter method; pressure-only runs still give troughs and wind-shift fronts. This is an automatic analysis, not a forecaster's chart: it finds roughly half of the fronts a professional analysis draws, so the rows never raise alerts and the official synoptic charts remain the authoritative picture. The Data Sources checklist reports what the analysis stands on â€” run freshness, step window, the waters covered, typing method and crossing count â€” so an empty result reads as the weather's truth rather than a breakage. Everything degrades quietly: no provider caches, no run reaching the boat, or missing fields simply narrow the result. Configuration: `fronts_enabled`, `fronts_cache_root`.

## Acknowledgments

The comfort model and the whole idea of "what will each departure actually feel like" come from SV Sabado's [passage-weather](https://github.com/sailing12388/passage-weather) ensemble departure planner by Ray Hendricks. Ours is a modified Sereno comfort scale, not a direct copy: the thresholds and the encounter-period motion math are adapted for a monohull (heel and waterline-pitch resonance instead of catamaran beam-roll and bridgedeck slam), the tier names with their meanings are our own â€” Champagne, Easy, Sporty, Rough, Miserable â€” and the slatting penalty (light air over a residual swell snap-rolling the boat, which raw acceleration scores as calm) is a vector upstream lacks entirely; a catamaran slats far less, and few models bother with light-air discomfort. The ISO 2631-1 comfort bands complete the model.

## License

EUPL-1.2

### Native NAVTEX (opt-in)

See [native NAVTEX migration, validation and rollback](doc/navtex-native-migration.md) for the deployment checklist, coverage limits and recorded acceptance results.

The plugin can now collect WWMIWS products directly and use its own Signal K
GPS observation for geographical selection. The existing external/Node-RED
mode remains the default. Native collection is independent of the existing
automatic METAREA/UKHO bulletin and spool sources.

1. Copy the global METAREA GeoJSON (for example the previously validated NGA
   candidate) into the Passage Briefing data directory, or set its absolute
   server-side path in `navtex_metarea_file`. The plugin does not fetch this
   dataset automatically.
2. Disable and deploy the old NAVTEX collector tab in Node-RED. Then select
   `navtex_mode: native` and confirm `navtex_legacy_flow_disabled: true` in
   Passage Briefing configuration. The confirmation is not an automatic check
   of Node-RED. Recognized legacy local NAVTEX URLs are ignored in confirmed
   native mode; other configured bulletin sources are unchanged.
3. Leave `navtex_manual_metareas` empty for GPS-based global collection.
   Optional manual overrides are intended for diagnostics. Configure
   `navtex_coverage_file` with provider-specific named-area polygons when
   available. Global METAREA boundaries alone do not define local forecast
   areas. The existing approximate regional coverage is explicitly labelled;
   `navtex_strict: true` excludes approximations.
4. Save/restart the plugin. Collection runs on connectivity or position
   changes and the existing periodic scheduler, with a default hourly poll
   and five-minute retry. Offline, the plugin serves fresh cached products
   against a fresh GPS fix without contacting WWMIWS. The cache is written
   atomically to `weather/navtex-native.json` in the plugin data directory.
   Unreadable/invalid snapshots are reported and preserved for investigation.

Diagnostics (under `/plugins/signalk-passage-briefing`):

- GET `/api/navtex/status`: ownership, configuration, selected METAREA pages,
  connectivity, last collection result and cache status.
- GET `/api/navtex/local` or `/api/navtex/local/json`: selected local-5
  bulletin JSON, including unresolved coverage; `txt`, `md` and `status`
  formats also supported.
- POST `/api/navtex/refresh`: request an immediate online collection of the
  current scope. This does not bypass GPS selection.
- Conditions Here continues to consume the existing filtered bulletin
  response. The presentation identifies approximate screening, the radius,
  and counts of location-unresolved content; raw unresolved content remains
  in the native cache and diagnostic API, not displayed as local forecasts.

For rollback, set the mode to `external`, clear the confirmation, and only
then re-enable the old Node-RED flow. Both modes retain their own caches.
This is a supplementary weather service, not a replacement for official
maritime safety broadcasts. Local coverage must be validated independently.
