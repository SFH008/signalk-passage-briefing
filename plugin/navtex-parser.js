// Native extraction of WWMIWS text/HTML. No networking, cache or GPS side effects.
const { pageIds } = require("./navtex-metarea");

const LEGACY_AREA_NAMES = (
 'VIKING|NORTH UTSIRE|SOUTH UTSIRE|FORTIES|CROMARTY|FORTH|TYNE|DOGGER|FISHER|GERMAN BIGHT|HUMBER|THAMES|DOVER|WIGHT|PORTLAND|PLYMOUTH|BISCAY|TRAFALGAR|FITZROY|SOLE|LUNDY|FASTNET|IRISH SEA|SHANNON|ROCKALL|MALIN|HEBRIDES|BAILEY|FAIR ISLE|FAEROES|SOUTHEAST ICELAND|NORTH ICELAND|NORWEGIAN BASIN|DENMARK STRAIT|IRMINGER|SOUTH ICELAND|NORTHWESTERN SECTION|NORTHEASTERN SECTION|WEST CENTRAL SECTION|EAST CENTRAL SECTION|SOUTHWESTERN SECTION|SOUTHEASTERN SECTION|EAST NORTHERN SECTION|WEST NORTHERN SECTION|EAST SOUTHERN SECTION|WEST SOUTHERN SECTION|'+
 'FARADAY|ROMEO|ALTAIR|ACORES|CHARCOT|JOSEPHINE|IRVING|MADEIRA|PAZENN|IROISE|YEU|ROCHEBONNE|CANTABRICO|FINISTERRE|PORTO|SAO VICENTE|CADIZ|GIBRALTAR STRAIT|CASABLANCA|AGADIR|TARFAYA|CANARIAS|CAPE VERDE|CAP BLANC|CAP TIMIRIS|SIERRA LEONE|GULF OF GUINEA|POINTE NOIRE|'+
 'NORTH ADRIATIC|CENTRAL ADRIATIC|SOUTH ADRIATIC|BOOT|MELITA|GABES|SIDRA|NORTH IONIO|SOUTH IONIO|PATRAIKOS|KORINTHIAKOS|KITHIRA SEA|SOUTHWEST KRITIKO|SOUTHEAST KRITIKO IERAPETRA|TAURUS|DELTA|CRUSADE|KASTELLORIZO SEA|RODOS SEA|KARPATHIO|WEST KRITIKO|EAST KRITIKO|SOUTHWEST AEGEAN|SOUTHEAST AEGEAN IKARIO|SAMOS SEA|SARONIKOS|SOUTH EVVOIKOS|KAFIREAS STRAIT|CENTRAL AEGEAN|NORTHWEST AEGEAN|NORTHEAST AEGEAN|THRAKIKO|THERMAIKOS|MARMARA|WEST BLACK SEA|EAST BLACK SEA|EAST OF CABRERA|WEST OF CABRERA|BALEARES|MINORQUE|LION|PROVENCE|LIGURE|CORSE|SARDAIGNE|MADDALENA|ELBE|ALBORAN|PALOS|ALGER|ALGERIA|ANNABA|TUNISIE|CARBONARA|LIPARI|CIRCEO'
).split('|');
LEGACY_AREA_NAMES.push('METEOR');

const HEADING = /^([A-Z]{4}\d{2})[ _]([A-Z]{4})[ \t]+(\d{6})Z?(?:[ \t]+[A-Z]{3})?[ \t]*$/gm;

function decodeEntities(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
    if (entity[0] === "#") {
      const n = entity[1].toLowerCase() === "x" ? Number.parseInt(entity.slice(2),16) : Number.parseInt(entity.slice(1),10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : whole;
    }
    return {amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" "}[entity.toLowerCase()];
  });
}

function scope(value) {
  try {
    const ids = pageIds(value);
    return { area:Number.parseInt(ids[0],10), pageId:ids.length===1 ? ids[0] : "8" };
  } catch {
    return null;
  }
}

// A complete WMO heading and body are required. Diagnostics remain separate
// from forecasts; a download failure must not be treated as an empty bulletin.
function extractBulletins(input, metadata = {}) {
  if (typeof input !== "string" && !Buffer.isBuffer(input)) throw new TypeError("Expected text or HTML bulletin");
  const raw = String(input).replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
  const diagnostics = [];
  const diagnostic = (reason,text) => diagnostics.push({reason,text});
  let cleaned = raw.replace(/<!--[\s\S]*?(?:-->|$)/g,"")
    .replace(/<(script|style|head|nav|navigation)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,"");
  const start = cleaned.search(/<h1\b[^>]*>\s*METAREA\s+(?:\d{1,2}[NS]?|[IVX]+(?:\s*\([NS]\))?)\s+bulletinset/i);
  if (start >= 0) {
    if (cleaned.slice(0,start).trim()) diagnostic("Unassigned fragments before bulletinset; excluded",cleaned.slice(0,start));
    cleaned = cleaned.slice(start).split(/<div\b[^>]*class\s*=\s*["']container["'][^>]*>/i)[0];
  }
  const globalArea = (cleaned.match(/METAREA\s+(\d{1,2}[NS]?|[IVX]+(?:\s*\([NS]\))?)\s+bulletinset/i)||[])[1];
  if (/<\/?(?:p|pre|html|body|h[1-6]|div|hr|br)\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/<hr\b[^>]*>/gi,"\n\n---\n\n")
      .replace(/<br\b[^>]*>|<\/?(?:p|pre|div|h[1-6]|section|article|li|tr)\b[^>]*>/gi,"\n")
      .replace(/<[^>]*>/g,"");
  }
  cleaned = decodeEntities(cleaned).replace(/[ \t]+\n/g,"\n").replace(/\n{3,}/g,"\n\n").trim();
  const headers = [...cleaned.matchAll(HEADING)];
  if (!headers.length) {
    diagnostic("No complete WMO bulletin heading found; excluded",cleaned);
    return {messages:[],diagnostics};
  }
  const messages = [];
  const distinctProducts = new Set(headers.map(h=>h[1]+"_"+h[2]));
  const known = scope(metadata.pageId ?? metadata.area);
  if ((metadata.pageId != null || metadata.area != null) &&
    (!known || (metadata.area != null && known.area !== scope(metadata.area)?.area))) {
    throw new Error("Invalid or conflicting bulletin source METAREA");
  }
  for (let i=0;i<headers.length;i++) {
    const h=headers[i];
    const text=cleaned.slice(h.index,headers[i+1]?.index).trim().split(/\n\s*---\s*\n/)[0].trim();
    const body=text.slice(h[0].trimEnd().length).trim();
    const next=headers[i+1];
    if (!body && next && h[1]===next[1] && h[2]===next[2]) continue;
    // The collection page is authoritative for source attribution, not an
    // incidental prose mention of a different METAREA inside a forecast.
    const source=known ?? scope(globalArea ?? (body.match(/^METAREA\s+(\d{1,2}[NS]?|[IVX]+(?:\s*\([NS]\))?)(?:\s|$)/i)||[])[1]);
    if (!source || !body || /NOT AVAILABLE/i.test(text)) {
      diagnostic("Missing area or bulletin body; excluded",text);
      continue;
    }
    messages.push({
      ...source,
      product:h[1]+"_"+h[2],
      kind:metadata.kind || "Unspecified",
      title:metadata.title || text.split("\n").map(s=>s.trim()).filter(Boolean)[1],
      payload:text,
      originalRaw:raw,
      publicationId:distinctProducts.size===1 ? String(metadata.publicationId || "") : "",
      url:metadata.url || metadata.sourceUrl || "manual-input",
      pageUrl:metadata.pageUrl,
    });
  }
  if (headers[0].index>0 && start<0) diagnostic("Unassigned prefix excluded",cleaned.slice(0,headers[0].index));
  return {messages,diagnostics};
}

function normalizeBulletin(message, coverage) {
  // Retain the proven legacy vocabulary until worldwide named-area data is
  // supplied. No unknown name is assigned a geographical location here.
  const names = new Set(LEGACY_AREA_NAMES);
  for (const f of coverage?.features || []) {
    if (f.properties?.area !== message.area) continue;
    for (const name of [f.properties.name,...(f.properties.aliases || [])].filter(Boolean)) {
      names.add(String(name).toUpperCase().replace(/[.:]$/,"").trim());
    }
  }
  const isArea = line => {
    const key=line.toUpperCase().replace(/[.:]$/,"").trim();
    if (names.has(key)) return true;
    const parts=key.split(/,\s*|\s+AND\s+/).filter(Boolean);
    if (parts.length>1 && parts.every(p=>names.has(p))) return true;
    const words=key.split(/\s+/),reachable=new Set([0]);
    for (let i=0;i<words.length;i++) if (reachable.has(i)) {
      for (let j=i+1;j<=words.length;j++) if (names.has(words.slice(i,j).join(" "))) reachable.add(j);
    }
    return reachable.has(words.length);
  };
  const section = line => /^(?:PART\s+\d+\b|GENERAL SYNOPSIS\b|OUTLOOK\b|FORECAST (?:UP TO|FOR|VALID)\b|WARNING NR\b|STORM WARNING$|GALE WARNING$)/i.test(line);
  const lines=String(message.payload).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const blocks=[];
  let current=[];
  const flush=()=>{if(current.length) blocks.push(current.join(" "));current=[];};
  for (let i=0;i<lines.length;i++) {
    const line=lines[i];
    if (i===0 && /^[A-Z]{4}\d{2}\s+[A-Z]{4}\s+\d{6}/.test(line)) {
      flush();blocks.push(line);continue;
    }
    if (isArea(line)||section(line)) flush();
    current.push(line);
  }
  flush();
  return {...message,extractedText:message.payload,payload:blocks.join("\n\n"),paragraphFormatVersion:3};
}

// Candidate record compatible with the legacy flow's cache schema.
// Persistent merge, edition ordering and firstSeenAt preservation belong to
// the later cache integration, not this stateless parser.
function toBulletinEntry(message, fetchedAt) {
  const now=new Date(fetchedAt).toISOString();
  const text=String(message.payload).trim();
  if (text.length<20 || /<(?:!doctype|html|body)\b/i.test(text) || /NOT AVAILABLE/i.test(text)) {
    throw new Error("Rejected missing/HTML bulletin");
  }
  const fence="~".repeat(Math.max(3,...(text.match(/~+/g)||[]).map(s=>s.length+1)));
  return {
    area:message.area,pageId:message.pageId,product:message.product,kind:message.kind,title:message.title,
    sourceUrl:message.url,pageUrl:message.pageUrl,publicationId:message.publicationId,
    firstSeenAt:now,lastCheckedAt:now,
    raw:message.originalRaw,text,extractedText:message.extractedText,paragraphFormatVersion:message.paragraphFormatVersion,
    markdown:"## METAREA "+message.pageId+" — "+message.title+"\n\n"+
      "Transport: "+message.kind+"  \nSource: "+message.url+"\n\n"+fence+"text\n"+text+"\n"+fence+"\n",
  };
}

module.exports = { decodeEntities, extractBulletins, normalizeBulletin, toBulletinEntry };
