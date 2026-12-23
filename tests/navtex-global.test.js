const test = require("node:test");
const assert = require("node:assert/strict");
const flow = require("../doc/navtex-metarea-i-ii-iii-embedded.flow.json");
const { EventEmitter } = require("node:events");
const { parseLocalNavtex } = require("../plugin/navtex-local.js");

function runtime(initial = {}, setting) {
  const values = new Map(Object.entries(initial));
  const warnings = [];
  const app = new EventEmitter();
  const context = { get: (name) => values.get(name), set: (name, value) => values.set(name, value) };
  const env = { get: (name) => name === "NAVTEX_METAREAS" ? setting : undefined };
  const node = { id: "test", error: (message) => warnings.push(message), status() {}, warn() {} };
  const execute = (id, msg = {}, field = "func") => {
    const source = flow.find((n) => n.id === id)[field];
    return new Function("msg", "flow", "node", "env", "global", source)(
      msg, context, node, env, { get: (key) => key === "app" ? app : undefined },
    );
  };
  const select = (query) => {
    if (!app.listenerCount("passage-briefing:embedded-navtex")) {
      execute("dc5c74413b7d2a50", {}, "initialize");
    }
    const request = { query };
    app.emit("passage-briefing:embedded-navtex", request);
    assert.ok(request.result);
    return { status: request.result.statusCode, payload: JSON.parse(request.result.payload) };
  };
  return { execute, values, warnings, select };
}

const poll = "eb64caf1417212f8";
const coverage = "41fe7eb92c4dd09e";
const serve = "58cd32e5d21cb703";
const feature = (area = 14) => ({
  type: "Feature",
  properties: { area, name: "COLVILLE", aliases: ["COLVILLE SEA"], sourceUrl: "https://example.test/coverage" },
  geometry: { type: "Polygon", coordinates: [[[173,-35],[175,-35],[175,-33],[173,-33],[173,-35]]] },
});
const entry = (area = 14) => ({
  area, product: "TEST", title: "Test fixture", sourceUrl: "https://example.test/bulletin",
  lastCheckedAt: new Date().toISOString(), paragraphFormatVersion: 3,
  text: "COLVILLE SEA: NORTHEAST 4 TO 5.",
  extractedText: "COLVILLE SEA: NORTHEAST 4 TO 5.",
});

test("collector preserves existing default, but supports any configured METAREA", () => {
  assert.deepEqual(runtime().execute(poll)[0].map((j) => j.area), [1,2,3]);
  const jobs = runtime({}, "14, 21,14").execute(poll)[0];
  assert.deepEqual(jobs.map((j) => j.area), [14,21]);
  assert.match(jobs[1].url, /\/21$/);
});

test("METAREA VIII polls both issuing-service pages and retains page IDs", () => {
  const jobs = runtime({}, "8").execute(poll)[0];
  assert.deepEqual(jobs.map((j) => [j.area,j.pageId]), [[8,"8N"],[8,"8S"]]);
  assert.match(jobs[0].url, /\/8N$/);
  assert.match(jobs[1].url, /\/8S$/);
});

test("invalid collection config fails closed and never downloads all METAREAs", () => {
  for (const setting of ["", "0", "22", "1.5", "all", "2,"]) {
    const r = runtime({}, setting);
    assert.equal(r.execute(poll), null);
    assert.equal(r.warnings.length, 1);
  }
  assert.deepEqual(runtime({ navtexLocalConfig: { metareas: [19] } }, "1").execute(poll)[0].map((j) => j.area), [19]);
});

test("coverage catalogue accepts new geographical areas but rejects invalid geometry scope", () => {
  const r = runtime();
  const valid = { type: "FeatureCollection", features: [feature(14), feature(21)] };
  r.execute(coverage, { payload: valid });
  assert.deepEqual(r.values.get("navtexCoverage"), valid);
  r.execute(coverage, { payload: { type: "FeatureCollection", features: [feature(22)] } });
  assert.equal(r.warnings.length, 1);
  assert.deepEqual(r.values.get("navtexCoverage"), valid);
});

test("manual named-area request parses catalogue-defined name and alias outside Europe", () => {
  const r = runtime({ navtexCache: { sample: entry() }, navtexCoverage: { features: [feature()] } });
  const result = r.select({ mode: "areas", area: "14", names: "COLVILLE" });
  assert.equal(result.status, 200);
  assert.equal(result.payload.entries.length, 1);
  assert.deepEqual(result.payload.entries[0].blocks[0].areas, ["COLVILLE"]);
  assert.equal(parseLocalNavtex(JSON.stringify(result.payload)).area, 14);
});

test("strict radius selection uses supplied non-European geometry with live requested GPS", () => {
  const r = runtime({ navtexCache: { sample: entry() }, navtexCoverage: { features: [feature()] } });
  const request = { mode: "radius", position: "signalk", lat: "-34", lon: "174", radiusNm: "50", strict: "1" };
  const result = r.select(request);
  assert.equal(result.status, 200);
  assert.equal(result.payload.entries.length, 1);
  assert.equal(result.payload.entries[0].blocks[0].distanceNm, 0);
  assert.deepEqual(result.payload.entries[0].blocks[0].areaNames, ["COLVILLE"]);
  assert.equal(parseLocalNavtex(JSON.stringify(result.payload), { lat: -34, lon: 174 }).entries.length, 1);
  assert.equal(r.select({ ...request, lat: "37", lon: "-9" }).payload.entries.length, 0);
});

test("unconfigured region does not become a local forecast by guessing", () => {
  const r = runtime({ navtexCache: { sample: entry() } });
  const result = r.select({ mode: "radius", position: "signalk", lat: "-34", lon: "174", radiusNm: "50", strict: "1" });
  assert.equal(result.status, 200);
  assert.equal(result.payload.entries.length, 0);
  assert.equal(result.payload.unresolved.length, 1);
});

test("named area API rejects values outside 1–21", () => {
  for (const area of [0, 22, 14.5, "14"]) {
    assert.throws(() => parseLocalNavtex(JSON.stringify({ mode: "areas", area, entries: [] })), /METAREA/);
  }
  assert.equal(parseLocalNavtex(JSON.stringify({ mode: "areas", area: 21, entries: [] })).area, 21);
});

test("raw METAREA JSON endpoint accepts all 21 valid numbers", () => {
  const r = runtime();
  for (let area=1;area<=21;area++) {
    const result = r.execute(serve, { req: { params: { area: String(area), format: "json" } } });
    assert.equal(JSON.parse(result.payload).area, area);
  }
  assert.equal(r.execute(serve, { req: { params: { area: "22", format: "json" } } }).statusCode, 404);
});

test("bulletin extraction accepts global WMO headers and preserves known source METAREA", () => {
  const r = runtime();
  const extract = "5028b47ee6c30769";
  const msg = { payload: "FQPS01 NFFN 230900\nHIGH SEAS FORECAST\nSEE METAREA II FOR OTHER WATERS.\nCOLVILLE: NE 5.", area: 14, pageId: "14" };
  const [results] = r.execute(extract, msg);
  assert.equal(results.length, 1);
  assert.equal(results[0].area, 14);
  assert.equal(results[0].pageId, "14");
  const [manual] = r.execute(extract, { payload: "<h1>METAREA XXI bulletinset</h1><p>FQRA01 RUMS 230900</p><p>HIGH SEAS FORECAST</p><p>ICE EDGE</p>" });
  assert.equal(manual[0].area, 21);
});

test("METAREA VIII feeds keep both same-product editions in cache and diagnostic pages", () => {
  const r = runtime();
  const discover = "97481f7cc9c7b906";
  const cache = "7a80b401f218f0c9";
  for (const pageId of ["8N", "8S"]) {
    const [jobs] = r.execute(discover, {
      statusCode: 200, area: 8, pageId, url: "https://wwmiws.wmo.int/index.php/metareas/affiche/"+pageId,
      payload: '<a href="javascript:ouvre_popup(\'https://wwmiws.wmo.int/index.php/metareas/bulletin/FQXX01_TEST/123\')">HIGH SEAS FORECAST</a>',
    });
    assert.equal(jobs[0].pageId, pageId);
    r.execute(cache, { ...jobs[0], statusCode: 200, payload: "FQXX01 TEST 230900\nTEST FORECAST FOR " + pageId, paragraphFormatVersion: 3 });
  }
  assert.equal(Object.keys(r.values.get("navtexCache")).length, 2);
  const result = r.execute(serve, { req: { params: { area: "8", format: "json" } } });
  const body = JSON.parse(result.payload);
  assert.equal(body.servedCount, 2);
  assert.equal(body.page.subpages.length, 2);
});
