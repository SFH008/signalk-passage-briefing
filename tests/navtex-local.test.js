const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLocalNavtex, localNavtexBulletin } = require("../plugin/navtex-local.js");

const time = "2026-12-23T09:00:00Z";
const now = Date.parse("2026-12-23T10:00:00Z");
const position = { lat: 37.1, lon: -8.67 };

function source(title, blocks, metadata = {}) {
  return {
    title,
    text: blocks.map((block) => block.text).join("\n\n"),
    lastCheckedAt: time,
    blocks,
    ...metadata,
  };
}

function block(text, area = "CASABLANCA") {
  return { text, areaNames: [area] };
}

function feed(entries, pos = position) {
  return parseLocalNavtex(JSON.stringify({
    mode: "radius", positionFresh: true, positionSource: "request",
    position: pos, radiusNm: 150, entries,
  }), pos);
}

function display(parsed, point = position) {
  return localNavtexBulletin(
    { text: JSON.stringify(parsed), fetchedAt: time, source: "NAVTEX" },
    [[point.lon, point.lat]],
    { distanceNm: (lat, lon, targetLat, targetLon) =>
        Math.hypot(lat - targetLat, lon - targetLon) * 60,
      resolveZones: () => [] },
    now,
  );
}

test("identical cross-source forecast is displayed once with provenance", () => {
  const message = "CASABLANCA: N OR NE 5 OR 6 INCR OCNL TO 7 IN FAR S.";
  const parsed = feed([
    source("TARIFA FORECAST", [block(message + "=")]),
    source("LAS PALMAS FORECAST", [block(message.replace("INCR", "\n\nINCR"))]),
  ]);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[1].forecastBlocks.length, 1);
  assert.equal(parsed.entries[1].text, message.replace("INCR", "\n\nINCR"));
  const text = display(parsed).bulletinText;
  assert.equal(text.match(/CASABLANCA: N OR NE/g).length, 1);
  assert.match(text, /LAS PALMAS FORECAST; forecast validity not independently verified/);
});

test("differing weather conditions and geographical scopes are kept", () => {
  const parsed = feed([
    source("A", [block("WIND NE 5")]),
    source("B", [block("WIND NE 7"), block("WIND NE 5", "CADIZ")]),
  ]);
  const text = display(parsed).bulletinText;
  assert.equal(text.match(/WIND NE 5/g).length, 2);
  assert.match(text, /WIND NE 7/);
});

test("explicitly different forecast periods are not collapsed", () => {
  const parsed = feed([
    source("A", [block("WIND NE 5")], { validFrom: time, validTo: "2026-12-24T09:00:00Z" }),
    source("B", [block("WIND NE 5")], { validFrom: "2026-12-24T09:00:00Z", validTo: "2026-12-25T09:00:00Z" }),
  ]);
  assert.equal(display(parsed).bulletinText.match(/WIND NE 5/g).length, 2);
});

test("warning blocks and warning list remain visible and in warning output", () => {
  const parsed = feed([
    source("A", [block("GALE WARNING FOR CASABLANCA")]),
    source("B", [block("GALE WARNING FOR CASABLANCA")]),
  ]);
  const result = display(parsed);
  assert.equal(result.blocks.length, 2);
  assert.ok(result.bulletinText.includes("A"));
  assert.ok(result.bulletinText.includes("B"));
  assert.doesNotMatch(result.bulletinText, /Identical forecast text/);
});

test("normalizes numbered and accented names without geographic restriction", () => {
  const parsed = feed([
    source("A", [block("NORTH WIND 5", "18 - S.VICENTE")]),
    source("B", [block("NORTH WIND 5", "São Vicente")]),
    source("C", [block("SOUTH WIND 6", "SOUTH PACIFIC AREA")]),
  ]);
  const text = display(parsed).bulletinText;
  assert.equal(text.match(/NORTH WIND 5/g).length, 1);
  assert.match(text, /SOUTH WIND 6/);
});

test("radius request and display work for a non-European vessel position", () => {
  const point = { lat: -34, lon: 174 };
  const parsed = feed([source("NZ", [block("SOUTH WIND 6", "COLVILLE")])], point);
  assert.match(display(parsed, point).bulletinText, /SOUTH WIND 6/);
  assert.equal(display(parsed, position), null);
});

test("stale entries cannot suppress fresh identical ones", () => {
  const parsed = feed([
    source("OLD", [block("WIND NE 5")], { lastCheckedAt: "2026-12-21T09:00:00Z" }),
    source("NEW", [block("WIND NE 5")]),
  ]);
  assert.equal(display(parsed).bulletinText, "AREA: CASABLANCA\n\nSource: NEW\nWIND NE 5");
});

test("legacy cache retains original text", () => {
  const parsed = feed([source("OLD CACHE", [block("WIND NE 5")])]);
  delete parsed.entries[0].forecastBlocks;
  assert.equal(display(parsed).bulletinText, "OLD CACHE\n\nWIND NE 5");
});

test("geographical grouping replaces station-based display without discarding differences", () => {
  const parsed = feed([
    source("TARIFA", [block("CASABLANCA: NE 5"), block("CADIZ: N 4", "CADIZ")]),
    source("HIGH SEAS", [block("CASABLANCA: NE 7"), block("CADIZ: NE 6", "CADIZ")]),
    source("LAS PALMAS", [block("CASABLANCA: NE 5")]),
  ]);
  const text = display(parsed).bulletinText;
  assert.equal(text.match(/^AREA: CASABLANCA$/gm).length, 1);
  assert.equal(text.match(/^AREA: CADIZ$/gm).length, 1);
  const [casablanca, cadiz] = text.split("AREA: CADIZ");
  assert.match(casablanca, /Source: TARIFA\nCASABLANCA: NE 5/);
  assert.match(casablanca, /Source: HIGH SEAS\nCASABLANCA: NE 7/);
  assert.match(casablanca, /also received from LAS PALMAS/);
  assert.match(cadiz, /Source: TARIFA\nCADIZ: N 4/);
  assert.match(cadiz, /Source: HIGH SEAS\nCADIZ: NE 6/);
});

test("a forecast with multiple named areas is rendered once without splitting", () => {
  const combined = { text: "BOTH AREAS: NE 5", areaNames: ["CADIZ", "CASABLANCA"] };
  const parsed = feed([
    source("A", [combined]),
    source("B", [block("CADIZ: N 4", "CADIZ")]),
  ]);
  const text = display(parsed).bulletinText;
  assert.match(text, /^AREA: CADIZ \/ CASABLANCA$/m);
  assert.equal(text.match(/BOTH AREAS: NE 5/g).length, 1);
  assert.match(text, /^AREA: CADIZ$/m);
});

test("warnings are first and cancellations retain original text", () => {
  const parsed = feed([
    source("A", [block("WIND NE 5"), block("GALE WARNING FOR CASABLANCA")]),
    source("B", [block("GALE WARNING CANCELLED FOR CASABLANCA")]),
  ]);
  const result = display(parsed);
  assert.match(result.bulletinText, /^WARNINGS \/ SAFETY-RELATED CONTENT/);
  assert.ok(result.bulletinText.indexOf("GALE WARNING CANCELLED") < result.bulletinText.indexOf("AREA:"));
  assert.equal(result.bulletinText.match(/GALE WARNING FOR CASABLANCA/g).length, 1);
  assert.equal(result.blocks.length, 1); // Cancellation is not an active warning.
});

test("known issue and validity metadata are shown without guessing", () => {
  const parsed = feed([
    source("A", [block("WIND NE 5")], { issuedAt: time, validFrom: time, validTo: "2026-12-24T09:00:00Z" }),
    source("B", [block("WIND NE 5")]),
  ]);
  const text = display(parsed).bulletinText;
  assert.match(text, /Source: A\nIssued: 2026-12-23T09:00:00Z \| Valid from: 2026-12-23T09:00:00Z \| Valid to: 2026-12-24T09:00:00Z/);
  assert.match(text, /Source: B\nWIND NE 5/);
  assert.equal(text.match(/WIND NE 5/g).length, 2);
});

test("unscoped context is retained separately and is not assigned a guessed area", () => {
  const parsed = feed([source("A", [
    block("WIND NE 5"),
    { text: "GENERAL SYNOPSIS", areaNames: [] },
  ])]);
  assert.match(display(parsed).bulletinText, /OTHER BULLETIN CONTENT \(AREA NOT SPECIFIED\)\n\nSource: A\nGENERAL SYNOPSIS/);
});

test("identically named areas in different METAREAs remain separate", () => {
  const parsed = feed([
    source("A", [block("WIND NE 5", "SHARED NAME")], { area: 2 }),
    source("B", [block("WIND NE 5", "SHARED NAME")], { area: 14 }),
  ]);
  const text = display(parsed).bulletinText;
  assert.match(text, /^AREA: SHARED NAME \(METAREA 2\)$/m);
  assert.match(text, /^AREA: SHARED NAME \(METAREA 14\)$/m);
  assert.equal(text.match(/WIND NE 5/g).length, 2);
});

test("the five-bulletin Iberian example produces four area groups and eleven distinct sections", () => {
  const casablanca = "CASABLANCA: MAINLY N OR NE 5 OR 6 INCR OCNL TO 7 IN FAR S.";
  const parsed = feed([
    source("TARIFA FORECAST", [
      block("SAO VICENTE: N OR NE 4 OR 5", "SAO VICENTE"),
      block("CADIZ: N 4 OR 5", "CADIZ"),
      block("GIBRALTAR STRAIT: VRB 1 TO 3", "GIBRALTAR STRAIT"),
      block(casablanca + "="),
    ]),
    source("HIGH SEAS FORECAST", [
      block("SAO VICENTE. In north, East or Northeast 4 or 5", "SAO VICENTE"),
      block("CADIZ. North or Northeast 4 to 6", "CADIZ"),
      block("GIBRALTAR STRAIT. Variable 2 to 4", "GIBRALTAR STRAIT"),
      block("CASABLANCA. Northeast 5 to 7, decreasing 4 to 6 later."),
    ]),
    source("LAS PALMAS FORECAST", [block(casablanca)]),
    source("MONSANTO FORECAST MADEIRA", [block("21 - CASABLANCA: N QUAD 4 TO 5")]),
    source("MONSANTO FORECAST PORTUGAL", [
      block("18 - S.VICENTE: N/NW 4 TO 6", "18 - S.VICENTE"),
      block("19 - CADIZ: N/NW 4 TO 5", "19 - CADIZ"),
    ]),
  ]);
  assert.equal(parsed.entries.reduce((n, item) => n + item.forecastBlocks.length, 0), 12);
  const text = display(parsed).bulletinText;
  assert.equal(text.match(/^AREA: /gm).length, 4);
  assert.equal(text.match(/^Source: /gm).length, 11);
  assert.match(text, /also received from LAS PALMAS FORECAST/);
});
