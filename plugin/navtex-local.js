// Structured output from the Node-RED /navtex/local endpoint.
const FRESH_MS = 24 * 60 * 60 * 1000;
const LOCAL_PATH = /\/navtex\/local\/(?:txt|md|json)\/?$/;
const EMBEDDED_NAVTEX_EVENT = "passage-briefing:embedded-navtex";
const WARNING_LIST =
  /\b(?:(?:SEVERE|NEAR)\s+)?(?:GALE(?:\s+OR\s+NEAR GALE)?|STORM|HURRICANE)\s+WARNINGS?\s*:\s*([^.!?\n=]+)/gi;
const HAZARD_WARNING =
  /^(?:\*+\s*)?(?:(?:SEVERE|NEAR)\s+)?(?:GALE|STORM|HURRICANE|TROPICAL (?:STORM|CYCLONE)|TSUNAMI|SEVERE THUNDERSTORM)\s+WARNING\b/i;

function localNavtexJsonUrl(value) {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    !LOCAL_PATH.test(url.pathname)
  ) {
    return null;
  }
  url.pathname = url.pathname.replace(/(?:txt|md|json)\/?$/, "json");
  return url.href;
}

function needsNavtexPosition(value) {
  const localUrl = localNavtexJsonUrl(value);
  if (!localUrl) return false;
  const { searchParams } = new URL(localUrl);
  return (
    searchParams.get("mode") === "radius" &&
    searchParams.get("position") === "signalk"
  );
}

function localNavtexRequestUrl(url, position) {
  if (!needsNavtexPosition(url)) return url;
  if (!position) throw new Error("No fresh Signal K position for NAVTEX");
  const request = new URL(url);
  request.searchParams.set("lat", position.lat.toFixed(5));
  request.searchParams.set("lon", position.lon.toFixed(5));
  if (position.timestamp) {
    request.searchParams.set("positionTime", position.timestamp);
  } else {
    request.searchParams.delete("positionTime");
  }
  return request.href;
}

function embeddedNavtexResponse(app, value) {
  const url = new URL(value);
  if (
    url.searchParams.get("transport") !== "embedded" ||
    url.pathname !== "/plugins/signalk-node-red/redApi/navtex/local/json"
  )
    return null;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Embedded NAVTEX requires a loopback URL");
  }
  const request = { query: Object.fromEntries(url.searchParams) };
  app.emit?.(EMBEDDED_NAVTEX_EVENT, request);
  if (!request.result || typeof request.result.payload !== "string") {
    throw new Error(
      "Embedded NAVTEX flow is unavailable. Import and deploy the embedded flow.",
    );
  }
  const { statusCode, payload } = request.result;
  if (statusCode !== 200) {
    let detail = payload;
    try {
      detail = JSON.parse(payload).error ?? payload;
    } catch {
      // Some input validation errors are plain text.
    }
    throw new Error(`Embedded NAVTEX returned ${statusCode}: ${detail}`);
  }
  return { ok: true, text: async () => payload };
}

function isFresh(timestamp, now) {
  const age = now - Date.parse(timestamp);
  return age >= 0 && age < FRESH_MS;
}

function areaKey(name) {
  return name
    .trim()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .replace(/^\d+\s*[-–:]\s*/, "")
    .replace(/[.:]+$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^S\.?\s*VICENTE$/, "SAO VICENTE")
    .replace(/^ALGER$/, "ALGERIA");
}

// Keep selected blocks and their provenance in the parsed cache. Duplicate
// suppression is presentation-only and only applies within one fresh feed.
function forecastBlock(block, entry) {
  const areas = block.areaNames ?? block.areas;
  return {
    text: block.text.trim(),
    areas: Array.isArray(areas)
      ? [
          ...new Set(
            areas
              .filter((name) => typeof name === "string")
              .map(areaKey)
              .filter(Boolean),
          ),
        ].sort()
      : [],
    // Distinguish identically named areas in different METAREAs when the
    // upstream scope is provided. An absent scope is kept unknown.
    metarea: Number.isInteger(entry.area) && entry.area > 0 ? entry.area : null,
    // Retrieval timestamps and publication IDs are not forecast validity.
    issuedAt: block.issuedAt ?? entry.issuedAt ?? null,
    validFrom: block.validFrom ?? entry.validFrom ?? null,
    validTo: block.validTo ?? entry.validTo ?? null,
  };
}

function isSafetyBlock(text) {
  return /\b(?:WARNINGS?|CANCEL(?:LED|ED|LATION)?|DISTRESS|MAYDAY)\b/i.test(
    text,
  );
}

function duplicateForecastKey(block) {
  if (!block.areas?.length || isSafetyBlock(block.text)) {
    return null; // Never suppress warning/cancellation blocks.
  }
  const normalized = block.text
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .replace(/\s*=\s*$/, "")
    .trim()
    .toUpperCase();
  if (!normalized) return null;
  return JSON.stringify([
    block.metarea ?? null,
    block.areas,
    normalized,
    block.issuedAt,
    block.validFrom,
    block.validTo,
  ]);
}

// Keep the initial relevance order supplied by the geographical selector.
// A combined named-area block is displayed once under its entire area set;
// it must not be copied to each individual area or split heuristically.
function displayBulletinEntries(entries) {
  const seen = new Map();
  const groups = new Map();
  const warnings = [];
  const unscoped = [];
  const legacy = [];
  for (const item of entries) {
    // Older cache snapshots have no area-scoped blocks; render as before.
    if (!Array.isArray(item.forecastBlocks)) {
      legacy.push([item.title, ...item.warnings, item.text].join("\n\n"));
      continue;
    }

    // Keep distinct received warnings by source. A warning which also has
    // a forecast block must appear with its full original body.
    const warningTexts = [...item.warnings];
    for (const block of item.forecastBlocks) {
      if (isSafetyBlock(block.text)) {
        if (!warningTexts.includes(block.text)) warningTexts.push(block.text);
        continue;
      }
      const display = {
        item,
        block,
        repeatedFrom: [],
      };
      if (!block.areas?.length) {
        unscoped.push(display);
        continue;
      }
      const key = duplicateForecastKey(block);
      const previous = key === null ? null : seen.get(key);
      if (previous && previous.item !== item) {
        previous.repeatedFrom.push(item.title);
        continue;
      }
      if (key !== null && !previous) seen.set(key, display);

      const groupKey = JSON.stringify([block.metarea ?? null, block.areas]);
      if (!groups.has(groupKey)) {
        const scope = block.metarea == null ? "" : ` (METAREA ${block.metarea})`;
        groups.set(groupKey, {
          heading: `${block.areas.join(" / ")}${scope}`,
          forecasts: [],
        });
      }
      groups.get(groupKey).forecasts.push(display);
    }
    if (warningTexts.length) {
      warnings.push([item.title, ...warningTexts].join("\n\n"));
    }
  }

  function renderForecast({ item, block, repeatedFrom }) {
    const timing = [
      block.issuedAt != null ? `Issued: ${block.issuedAt}` : null,
      block.validFrom != null ? `Valid from: ${block.validFrom}` : null,
      block.validTo != null ? `Valid to: ${block.validTo}` : null,
    ].filter(Boolean);
    const provenance = repeatedFrom.length
      ? `[Identical forecast text also received from ${[
          ...new Set(repeatedFrom),
        ].join("; ")}${block.validFrom && block.validTo ? "" : "; forecast validity not independently verified"}.]`
      : null;
    return [
      `Source: ${item.title}`,
      timing.length ? timing.join(" | ") : null,
      block.text,
      provenance,
    ].filter(Boolean).join("\n");
  }

  const sections = [];
  if (warnings.length) {
    sections.push(["WARNINGS / SAFETY-RELATED CONTENT", ...warnings].join("\n\n"));
  }
  for (const group of groups.values()) {
    sections.push([
      `AREA: ${group.heading}`,
      ...group.forecasts.map(renderForecast),
    ].join("\n\n"));
  }
  if (unscoped.length) {
    sections.push([
      "OTHER BULLETIN CONTENT (AREA NOT SPECIFIED)",
      ...unscoped.map(renderForecast),
    ].join("\n\n"));
  }
  if (legacy.length) {
    sections.push(...legacy);
  }
  return sections.join("\n\n");
}

function parseLocalNavtex(text, requestedPosition) {
  const feed = JSON.parse(text);
  if (
    !["areas", "radius"].includes(feed?.mode) ||
    !Array.isArray(feed.entries)
  ) {
    throw new Error(
      "Expected Node-RED local NAVTEX JSON in areas or radius mode",
    );
  }
  if (
    feed.mode === "areas" &&
    (!Number.isInteger(feed.area) || feed.area < 1 || feed.area > 21)
  ) {
    throw new Error("Local NAVTEX named-area feed requires METAREA 1–21");
  }
  if (
    feed.mode === "radius" &&
    (feed.positionFresh !== true ||
      !Number.isFinite(feed.position?.lat) ||
      !Number.isFinite(feed.position?.lon) ||
      !Number.isFinite(feed.radiusNm) ||
      feed.radiusNm <= 0)
  ) {
    throw new Error(
      "Local NAVTEX radius feed requires a fresh vessel position",
    );
  }
  if (
    requestedPosition &&
    (feed.mode !== "radius" ||
      feed.positionSource !== "request" ||
      Math.abs(feed.position.lat - requestedPosition.lat) > 0.00001 ||
      Math.abs(feed.position.lon - requestedPosition.lon) > 0.00001)
  ) {
    throw new Error("Node-RED did not use the requested Signal K position");
  }

  const entries = [];
  for (const entry of feed.entries) {
    if (typeof entry?.text !== "string" || !Array.isArray(entry.blocks)) {
      continue; // Only the individually matched blocks have subarea scope.
    }
    const blocks = entry.blocks.filter(
      (block) => typeof block?.text === "string" && block.text.trim(),
    );
    const names = new Map();
    for (const block of blocks) {
      const areas = block.areaNames ?? block.areas;
      if (!Array.isArray(areas)) continue;
      for (const name of areas) {
        if (typeof name === "string") names.set(areaKey(name), name);
      }
    }
    if (!names.size) continue;

    // The local flow puts the issuer's area lists in its bulletin context.
    // Only keep explicitly named areas that also occur in selected blocks.
    const warnings = [];
    for (const match of entry.text.matchAll(WARNING_LIST)) {
      const lineStart = entry.text.lastIndexOf("\n", match.index - 1) + 1;
      const preceding = entry.text.slice(lineStart, match.index);
      if (/\b(?:OUTLOOK\b|NO\s*$)/i.test(preceding)) continue;
      const matched = match[1]
        .split(/[,;]|\s+AND\s+/i)
        .map((name) => names.get(areaKey(name)))
        .filter(Boolean);
      if (matched.length) {
        const label = match[0].slice(0, match[0].indexOf(":"));
        warnings.push(`${label}: ${[...new Set(matched)].join(", ")}.`);
      }
    }
    for (const block of blocks) {
      const body = block.text.trim();
      if (
        HAZARD_WARNING.test(body) &&
        !/\b(?:NONE|NIL|CANCEL(?:LED|ED|LATION)?)\b/i.test(body)
      ) {
        warnings.push(body);
      }
    }
    entries.push({
      title: entry.title || entry.product || "Local marine bulletin",
      sourceUrl: entry.sourceUrl,
      lastCheckedAt: entry.lastCheckedAt,
      text: blocks.map((block) => block.text.trim()).join("\n\n"),
      forecastBlocks: blocks.map((block) => forecastBlock(block, entry)),
      warnings,
    });
  }
  return {
    mode: feed.mode,
    area: feed.area,
    region: feed.region,
    position: feed.position,
    radiusNm: feed.radiusNm,
    entries,
  };
}

function localNavtexBulletin(
  entry,
  track,
  { distanceNm, resolveZones },
  now = Date.now(),
) {
  let feed;
  try {
    feed = JSON.parse(entry.text);
  } catch {
    return null;
  }
  if (
    !Array.isArray(feed?.entries) ||
    !track.length ||
    !isFresh(entry.fetchedAt, now)
  ) {
    return null;
  }
  if (feed.mode === "areas" && !resolveZones(track).includes(feed.area)) {
    return null;
  }
  if (
    feed.mode === "radius" &&
    !track.some(
      ([lon, lat]) =>
        distanceNm(lat, lon, feed.position.lat, feed.position.lon) <=
        feed.radiusNm,
    )
  ) {
    return null;
  }
  const entries = feed.entries.filter((item) =>
    isFresh(item.lastCheckedAt, now),
  );
  if (!entries.length) return null;
  return {
    header: "Local NAVTEX bulletins",
    localFeeds: [
      {
        label:
          feed.region === "sw-iberia" ? "SW Iberia NAVTEX" : "Local NAVTEX",
        count: entries.length,
      },
    ],
    issuedAt: entry.fetchedAt,
    bulletinText: displayBulletinEntries(entries),
    source: entry.source,
    blocks: entries.flatMap((item) =>
      item.warnings.map((text) => ({
        text,
        subject: null,
        geometryType: null,
        geometry: null,
        source: entry.source,
        sourceUrl: /^https?:\/\//i.test(item.sourceUrl ?? "")
          ? item.sourceUrl
          : entry.url,
      })),
    ),
  };
}

module.exports = {
  localNavtexJsonUrl,
  needsNavtexPosition,
  localNavtexRequestUrl,
  embeddedNavtexResponse,
  parseLocalNavtex,
  localNavtexBulletin,
};
