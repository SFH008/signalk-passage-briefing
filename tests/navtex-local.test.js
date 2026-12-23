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
  assert.equal(display(parsed).bulletinText, "NEW\n\nWIND NE 5");
});

test("legacy cache retains original text", () => {
  const parsed = feed([source("OLD CACHE", [block("WIND NE 5")])]);
  delete parsed.entries[0].forecastBlocks;
  assert.equal(display(parsed).bulletinText, "OLD CACHE\n\nWIND NE 5");
});
