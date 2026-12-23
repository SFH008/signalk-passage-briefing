// METAREA collection scope only; not a NAVTEX station or local forecast-area
// catalogue. No external dependencies and no bundled third-party geometry.
const fs = require("node:fs");
const ROMAN = "I II III IV V VI VII VIII IX X XI XII XIII XIV XV XVI XVII XVIII XIX XX XXI".split(" ");
const PAGE_IDS = ROMAN.flatMap((_, i) => i === 7 ? ["8N", "8S"] : [String(i + 1)]);
const EARTH_NM = 3440.065;
const RAD = Math.PI / 180;
const EPS = 1e-6; // ArcGIS export coordinates may overshoot ±180/90 very slightly.
const DEFAULTS = Object.freeze({
  radiusNm: 100,
  reevaluateMs: 60_000,
  movementNm: 5,
  retentionMs: 30 * 60_000,
  maxGpsAgeMs: 5 * 60_000,
});

function pageIds(value) {
  const name = String(value).trim().toUpperCase().replace(/^METAREA\s+/, "")
    .replace(/^(VIII|8)\s*(?:-\s*([NS])|\(\s*([NS])\s*\)|\s+([NS]))$/, (_, base, a, b, c) => base+(a??b??c));
  if (name === "8" || name === "VIII") return ["8N", "8S"];
  if (name === "VIIIN" || name === "8N") return ["8N"];
  if (name === "VIIIS" || name === "8S") return ["8S"];
  if (PAGE_IDS.includes(name)) return [name];
  const index = ROMAN.indexOf(name);
  if (index >= 0) return [String(index + 1)];
  throw new Error("Invalid METAREA identifier: " + value);
}

function sortedIds(ids) {
  return [...new Set(ids)].sort((a, b) => PAGE_IDS.indexOf(a) - PAGE_IDS.indexOf(b));
}

function numericAreas(ids) {
  return [...new Set(ids.map(id => Number.parseInt(id, 10)))];
}

function wrap(lon) {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

function position(value) {
  if (!value || typeof value !== "object") return null;
  const lat = value.lat ?? value.latitude;
  const lon = value.lon ?? value.longitude;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon: wrap(lon) };
}

function vector(lon, lat) {
  const p = lat * RAD, l = lon * RAD;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const norm = a => Math.hypot(...a);
const angle = (a, b) => Math.atan2(norm(cross(a,b)), dot(a,b));

function distanceNm(a, b) {
  return angle(vector(a.lon, a.lat), vector(b.lon, b.lat)) * EARTH_NM;
}

// RFC 7946 coordinates define straight segments in longitude/latitude.
// Approximate those lines with short great-circle arcs, NOT a single great
// circle between distant corners (which would bow away from latitude lines).
function arcs(ring) {
  const result = [];
  for (let i = 1; i < ring.length; i++) {
    const [x,y] = ring[i-1], [xx,yy] = ring[i];
    const count = Math.max(1, Math.ceil(Math.max(Math.abs(xx-x), Math.abs(yy-y))));
    let a = vector(x,y);
    for (let j = 1; j <= count; j++) {
      const b = vector(x+(xx-x)*j/count, y+(yy-y)*j/count);
      const n = cross(a,b), len = norm(n);
      result.push({ a, b, n: len > 1e-12 ? n.map(v => v/len) : null });
      a = b;
    }
  }
  return result;
}

function arcDistance(p, {a,b,n}) {
  if (n && dot(cross(a,p),n) >= 0 && dot(cross(p,b),n) >= 0) {
    return Math.asin(Math.min(1, Math.abs(dot(p,n))));
  }
  return Math.min(angle(p,a), angle(p,b));
}

function readRing(raw) {
  if (!Array.isArray(raw) || raw.length < 4) throw new Error("Invalid polygon ring");
  const ring = raw.map(v => {
    if (!Array.isArray(v) || v.length < 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1])
      || Math.abs(v[0]) > 180+EPS || Math.abs(v[1]) > 90+EPS) {
      throw new Error("Invalid WGS84 polygon coordinate");
    }
    return [Math.max(-180,Math.min(180,v[0])), Math.max(-90,Math.min(90,v[1]))];
  });
  const first = ring[0], last = ring[ring.length-1];
  if (first[0] !== last[0] || first[1] !== last[1]) throw new Error("Unclosed polygon ring");
  // Unwrap dateline-crossing rings; already split source rings remain intact.
  for (let i=1;i<ring.length;i++) {
    const prev=ring[i-1][0], x=ring[i][0];
    ring[i][0] = x + 360*Math.round((prev-x)/360);
  }
  if (ring[0][0] !== ring[ring.length-1][0]) throw new Error("Unsupported world-wrapping polygon ring; split at dateline");
  let area = 0;
  for (let i=1;i<ring.length;i++) area += ring[i-1][0]*ring[i][1]-ring[i][0]*ring[i-1][1];
  if (Math.abs(area) < 1e-10) throw new Error("Degenerate polygon ring");
  return ring;
}

// Returns 0 = boundary, 1 = interior, -1 = exterior. Include boundaries to
// avoid excluding a METAREA when the vessel lies on a shared edge.
function ringRelation(ring, lon, lat) {
  let inside = false;
  for (let i=1;i<ring.length;i++) {
    const [x,y]=ring[i-1], [xx,yy]=ring[i];
    const dx=xx-x, dy=yy-y, length=Math.hypot(dx,dy);
    if (length > 0 && Math.abs(dx*(lat-y)-dy*(lon-x))/length <= EPS
      && lon >= Math.min(x,xx)-EPS && lon <= Math.max(x,xx)+EPS
      && lat >= Math.min(y,yy)-EPS && lat <= Math.max(y,yy)+EPS) return 0;
    if ((y>lat)!==(yy>lat) && lon < x+(lat-y)*dx/dy) inside=!inside;
  }
  return inside ? 1 : -1;
}

function contains(rings, p) {
  const outer = rings[0];
  const base = p.lon+360*Math.round((outer[0][0]-p.lon)/360);
  for (const lon of [base,base-360,base+360]) {
    const relation = ringRelation(outer,lon,p.lat);
    if (relation === 0) return true;
    if (relation !== 1) continue;
    let hole = false;
    for (const r of rings.slice(1)) {
      const h = ringRelation(r,lon+360*Math.round((r[0][0]-lon)/360),p.lat);
      if (h === 0) return true;
      if (h === 1) hole = true;
    }
    if (!hole) return true;
  }
  return false;
}

function polygon(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new Error("Empty polygon");
  const rings = raw.map(readRing);
  return { rings, arcs: rings.flatMap(arcs) };
}

// Geometry signature ignores ring start, direction, and ordering of holes.
// Different geometries for the same page are retained, not overwritten.
function ringKey(ring) {
  const points = ring.slice(0,-1).map(([lon,lat]) => JSON.stringify([wrap(lon),lat]));
  const rotations = arr => arr.map((_,i)=>arr.slice(i).concat(arr.slice(0,i)).join(";"));
  return rotations(points).concat(rotations([...points].reverse())).sort()[0];
}
function polygonKey(p) {
  return JSON.stringify([ringKey(p.rings[0]), p.rings.slice(1).map(ringKey).sort()]);
}

function createCatalogue(geojson, { allowPartial = false } = {}) {
  if (geojson?.type !== "FeatureCollection" || !Array.isArray(geojson.features) || !geojson.features.length) {
    throw new Error("Expected non-empty METAREA GeoJSON FeatureCollection");
  }
  if (geojson.crs && !["EPSG:4326","urn:ogc:def:crs:OGC:1.3:CRS84","urn:ogc:def:crs:EPSG::4326"].includes(geojson.crs.properties?.name)) {
    throw new Error("METAREA catalogue must be WGS84 longitude/latitude");
  }
  const groups = new Map(), signatures = new Map();
  let duplicates = 0;
  for (const feature of geojson.features) {
    const g = feature?.geometry;
    if (feature?.type !== "Feature" || !["Polygon","MultiPolygon"].includes(g?.type)) throw new Error("Expected Polygon or MultiPolygon feature");
    const ids = pageIds(feature.properties?.metarea);
    // Geometry for VIII must explicitly identify N/S; do not silently make both equal.
    if (ids.length !== 1) throw new Error("METAREA VIII geometry must identify north or south");
    const id = ids[0], raw = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    if (!Array.isArray(raw) || !raw.length) throw new Error("Empty METAREA geometry");
    if (!groups.has(id)) { groups.set(id,[]); signatures.set(id,new Set()); }
    for (const coordinates of raw) {
      const poly = polygon(coordinates), key=polygonKey(poly);
      if (signatures.get(id).has(key)) { duplicates++; continue; }
      signatures.get(id).add(key); groups.get(id).push(poly);
    }
  }
  const missing = PAGE_IDS.filter(id=>!groups.has(id));
  if (missing.length && !allowPartial) throw new Error("Missing METAREA regions: " + missing.join(", "));
  const metadata = { featureCount: geojson.features.length, regionCount: groups.size, duplicatePolygons: duplicates, missingPageIds: missing };
  return { groups, metadata };
}

function loadCatalogue(filename, options) {
  return createCatalogue(JSON.parse(fs.readFileSync(filename,"utf8")), options);
}

function regionDistance(polygons, p, v) {
  if (polygons.some(poly=>contains(poly.rings,p))) return 0;
  let min = Infinity;
  for (const poly of polygons) for (const arc of poly.arcs) min=Math.min(min,arcDistance(v,arc));
  const nm = min*EARTH_NM;
  return nm < 1e-5 ? 0 : nm;
}

// Shared WGS84 polygon kernel, also used for individual forecast-area coverage.
// Coordinates are GeoJSON longitude/latitude; result is nautical miles.
function compileGeometry(geometry) {
  if (!["Polygon","MultiPolygon"].includes(geometry?.type)) throw new Error("Expected Polygon or MultiPolygon");
  const raw = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  if (!Array.isArray(raw) || !raw.length) throw new Error("Empty polygon geometry");
  return raw.map(polygon);
}

function geometryDistanceNm(compiled, input) {
  const p = position(input);
  if (!p) throw new Error("Invalid vessel GPS position");
  return regionDistance(compiled,p,vector(p.lon,p.lat));
}

function resolveMetareas(catalogue, input, radiusNm = DEFAULTS.radiusNm) {
  const p = position(input);
  if (!p) throw new Error("Invalid vessel GPS position");
  if (!Number.isFinite(radiusNm) || radiusNm < 0) throw new Error("Invalid METAREA selection radius");
  const v = vector(p.lon,p.lat);
  const distances = [...catalogue.groups].map(([pageId,polygons])=>({ pageId, distanceNm: regionDistance(polygons,p,v) }))
    .sort((a,b)=>a.distanceNm-b.distanceNm || PAGE_IDS.indexOf(a.pageId)-PAGE_IDS.indexOf(b.pageId));
  const primaryPageIds = sortedIds(distances.filter(d=>d.distanceNm===0).map(d=>d.pageId));
  let selection = distances.filter(d=>d.distanceNm<=radiusNm);
  // A gap or a coarse coastline must not leave the collector with no scope.
  // If outside every radius, keep the two closest candidates but flag degraded scope.
  if (!selection.length) selection = distances.slice(0,2);
  const matches = selection.map(d=>({...d, reason: d.distanceNm===0 ? "inside" : primaryPageIds.length ? "adjacent" : d.distanceNm<=radiusNm ? "gap-nearby" : "gap-nearest"}));
  const selectedPageIds = sortedIds(matches.map(d=>d.pageId));
  return { status: primaryPageIds.length ? "resolved" : "gap", position:p, primaryPageIds, selectedPageIds, metareas:numericAreas(selectedPageIds), matches };
}

function timestamp(value) {
  return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
}

// Stateful collector scope policy. Caller supplies Signal K position and its
// observation timestamp. This module never starts polling or changes the flow.
function createResolver(catalogue, options = {}) {
  const config = {...DEFAULTS,...options};
  for (const key of Object.keys(DEFAULTS)) {
    if (!Number.isFinite(config[key]) || config[key] < 0) throw new Error("Invalid METAREA option: "+key);
  }
  const manual = config.manualMetareas === undefined ? null : (() => {
    if (!Array.isArray(config.manualMetareas) || !config.manualMetareas.length) throw new Error("Manual METAREAs must be a non-empty array");
    return sortedIds(config.manualMetareas.flatMap(pageIds));
  })();
  let last = null, evaluatedAt = null, lastGpsTime = null;
  const retained = new Map();
  function result(gpsStatus) {
    const selectedPageIds = sortedIds([...retained.keys()]);
    const active = new Set(last?.selectedPageIds ?? []);
    const matches = selectedPageIds.map(id=>active.has(id)
      ? {...last.matches.find(m=>m.pageId===id)}
      : {pageId:id,distanceNm:null,reason:"retained"});
    return {
      status: gpsStatus === "stale" ? "stale" : last?.status ?? "unavailable",
      gpsStatus, evaluatedAt, lastGpsTime,
      position: last?.position ? {...last.position} : null,
      primaryPageIds: [...(last?.primaryPageIds ?? [])],
      selectedPageIds, metareas:numericAreas(selectedPageIds), matches,
      retentionActive: matches.some(m=>m.reason==="retained"),
    };
  }
  return {
    update(input, now = Date.now()) {
      if (!Number.isFinite(now)) throw new Error("Invalid resolver clock");
      if (manual) return {status:"manual",gpsStatus:"not-required",evaluatedAt:null,lastGpsTime:null,position:null,primaryPageIds:[],selectedPageIds:[...manual],metareas:numericAreas(manual),matches:manual.map(pageId=>({pageId,distanceNm:null,reason:"manual"})),retentionActive:false};
      const p=position(input), observed=timestamp(input?.timestamp);
      const fresh=p && Number.isFinite(observed) && observed<=now && now-observed<=config.maxGpsAgeMs
        && (lastGpsTime===null || observed>=lastGpsTime);
      // Do not discard previous scope during GPS loss. With no valid fix and
      // no manual override, report unavailable rather than pretend to know.
      if (!fresh) return result(last ? "stale" : "unavailable");
      lastGpsTime=observed;
      if (!last || now-evaluatedAt>=config.reevaluateMs || distanceNm(p,last.position)>=config.movementNm) {
        const previous = last;
        last=resolveMetareas(catalogue,p,config.radiusNm);
        evaluatedAt=now;
        const active=new Set(last.selectedPageIds);
        // Start retention when a previously active page is first found absent.
        for (const id of previous?.selectedPageIds ?? []) if (!active.has(id)) retained.set(id,now+config.retentionMs);
        for (const id of active) retained.set(id,Infinity);
      }
      for (const [id,expires] of retained) if (expires<=now) retained.delete(id);
      return result("fresh");
    },
  };
}

module.exports = { DEFAULTS, pageIds, createCatalogue, loadCatalogue, resolveMetareas, createResolver, distanceNm, compileGeometry, geometryDistanceNm };
