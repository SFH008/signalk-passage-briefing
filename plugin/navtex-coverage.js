// Individual named forecast areas: distinct from METAREA collection scope.
const fs = require("node:fs");
const {compileGeometry,geometryDistanceNm} = require("./navtex-metarea");

function screeningAreas() {
  const rows=[
    [2,'SAO VICENTE',[-12,35,-7,40]], [2,'CADIZ',[-9,35,-5.5,37.5]],
    [2,'GIBRALTAR STRAIT',[-6.5,35,-4.5,36.5]], [2,'PORTO',[-12,40,-8,42.5]],
    [2,'FINISTERRE',[-14,41,-7,45]], [2,'CHARCOT',[-22,40,-12,45]],
    [2,'JOSEPHINE',[-22,35,-12,40]], [2,'CASABLANCA',[-13,32,-6,36]],
    [2,'AGADIR',[-14,29,-9,32]], [2,'TARFAYA',[-14,27,-11,30]],
    [2,'CANTABRICO',[-8,43,-1,46.5]], [2,'ROCHEBONNE',[-8,45,-1,47]],
    [2,'YEU',[-8,46,-1,48]], [2,'IROISE',[-10,47,-3,49]],
    [2,'PAZENN',[-16,45,-7,49]], [2,'ROMEO',[-22,45,-12,48.5]],
    [2,'FARADAY',[-35,45,-22,48.5]], [2,'ALTAIR',[-35,40,-22,45]],
    [2,'ACORES',[-35,35,-22,40]], [2,'IRVING',[-35,30,-22,35]],
    [2,'MADEIRA',[-22,30,-13,35]], [2,'METEOR',[-35,25,-22,30]],
    [2,'CANARIAS',[-22,25,-13,30]], [2,'CAPE VERDE',[-35,15,-17,25]],
    [2,'CAP BLANC',[-20,19,-16,25]], [2,'CAP TIMIRIS',[-20,15,-16,20]],
    [2,'SIERRA LEONE',[-25,7,-10,15]], [2,'GULF OF GUINEA',[-10,-6,10,7]],
    [2,'POINTE NOIRE',[-1,-6,15,7]],
    [3,'ALBORAN',[-5.7,35,-1,37]], [3,'PALOS',[-2,35,2,39]],
    [3,'ALGER',[-1,35,5,38]], [3,'ALGERIA',[-1,35,5,38]],
    [3,'WEST OF CABRERA',[0,37,3,40]], [3,'EAST OF CABRERA',[2,37,6,40]],
    [3,'BALEARES',[-1,38,4,42]], [3,'MINORQUE',[3,39,6,42]],
    [3,'LION',[2,41,6,44]], [3,'PROVENCE',[4,41,8,44]],
    [3,'LIGURE',[7,42,11,45]], [3,'CORSE',[7,40,10,43.5]],
    [3,'SARDAIGNE',[5,37,10,42]], [3,'MADDALENA',[8,40,11,42]],
    [3,'ELBE',[9,41,12,43.5]], [3,'ANNABA',[5,36,10,39]],
    [3,'TUNISIE',[8,34,13,38]], [3,'CARBONARA',[9,37,13,40]],
    [3,'LIPARI',[11,37,16,40]], [3,'CIRCEO',[11,39,15,42]],
    [3,'NORTH ADRIATIC',[12,43,16,46]], [3,'CENTRAL ADRIATIC',[13,41,18,44]],
    [3,'SOUTH ADRIATIC',[16,39,20,42]], [3,'BOOT',[15,35,20,40]],
    [3,'MELITA',[11,33,16,37]], [3,'GABES',[9,32,13,35]],
    [3,'SIDRA',[13,30,21,35]], [3,'NORTH IONIO',[18,37,22,41]],
    [3,'SOUTH IONIO',[18,34,23,38]]
  ];
  return rows.map(([area,name,b])=>({type:'Feature',properties:{area,name,approximate:true,sourceUrl:'https://meteofrance.fr/publications/nos-collections/guides-pratiques/guide-marine',boundaryStatus:'Hand-authored coarse screening envelope; NOT an official forecast-area polygon'},geometry:{type:'Polygon',coordinates:[[[b[0],b[1]],[b[2],b[1]],[b[2],b[3]],[b[0],b[3]],[b[0],b[1]]]]}}));
}
const LEGACY_AREA_NAMES=["VIKING","NORTH UTSIRE","SOUTH UTSIRE","FORTIES","CROMARTY","FORTH","TYNE","DOGGER","FISHER","GERMAN BIGHT","HUMBER","THAMES","DOVER","WIGHT","PORTLAND","PLYMOUTH","BISCAY","TRAFALGAR","FITZROY","SOLE","LUNDY","FASTNET","IRISH SEA","SHANNON","ROCKALL","MALIN","HEBRIDES","BAILEY","FAIR ISLE","FAEROES","SOUTHEAST ICELAND","NORTH ICELAND","NORWEGIAN BASIN","DENMARK STRAIT","IRMINGER","SOUTH ICELAND","NORTHWESTERN SECTION","NORTHEASTERN SECTION","WEST CENTRAL SECTION","EAST CENTRAL SECTION","SOUTHWESTERN SECTION","SOUTHEASTERN SECTION","EAST NORTHERN SECTION","WEST NORTHERN SECTION","EAST SOUTHERN SECTION","WEST SOUTHERN SECTION","FARADAY","ROMEO","ALTAIR","ACORES","CHARCOT","JOSEPHINE","IRVING","MADEIRA","PAZENN","IROISE","YEU","ROCHEBONNE","CANTABRICO","FINISTERRE","PORTO","SAO VICENTE","CADIZ","GIBRALTAR STRAIT","CASABLANCA","AGADIR","TARFAYA","CANARIAS","CAPE VERDE","CAP BLANC","CAP TIMIRIS","SIERRA LEONE","GULF OF GUINEA","POINTE NOIRE","NORTH ADRIATIC","CENTRAL ADRIATIC","SOUTH ADRIATIC","BOOT","MELITA","GABES","SIDRA","NORTH IONIO","SOUTH IONIO","PATRAIKOS","KORINTHIAKOS","KITHIRA SEA","SOUTHWEST KRITIKO","SOUTHEAST KRITIKO IERAPETRA","TAURUS","DELTA","CRUSADE","KASTELLORIZO SEA","RODOS SEA","KARPATHIO","WEST KRITIKO","EAST KRITIKO","SOUTHWEST AEGEAN","SOUTHEAST AEGEAN IKARIO","SAMOS SEA","SARONIKOS","SOUTH EVVOIKOS","KAFIREAS STRAIT","CENTRAL AEGEAN","NORTHWEST AEGEAN","NORTHEAST AEGEAN","THRAKIKO","THERMAIKOS","MARMARA","WEST BLACK SEA","EAST BLACK SEA","EAST OF CABRERA","WEST OF CABRERA","BALEARES","MINORQUE","LION","PROVENCE","LIGURE","CORSE","SARDAIGNE","MADDALENA","ELBE","ALBORAN","PALOS","ALGER","ALGERIA","ANNABA","TUNISIE","CARBONARA","LIPARI","CIRCEO","METEOR"];

function canonicalName(value) {
  return String(value).normalize("NFD").replace(/\p{Diacritic}/gu,"").toUpperCase()
    .replace(/\bS\.?\s*VICENTE\b/g,"SAO VICENTE").replace(/\bALGER\b/g,"ALGERIA")
    .replace(/[.:]/g," ").replace(/\s+/g," ").trim();
}

function compileFeature(feature) {
  const p=feature?.properties;
  if (feature?.type!=="Feature" || !p || !Number.isInteger(p.area) || p.area<1 || p.area>21 ||
    (typeof p.sourceUrl!=="string" || !p.sourceUrl.trim()) ||
    (!p.name && !p.product) ||
    (p.name!==undefined && (typeof p.name!=="string" || !p.name.trim())) ||
    (p.product!==undefined && (typeof p.product!=="string" || !p.product.trim())) ||
    (p.aliases!==undefined && (!Array.isArray(p.aliases) || p.aliases.some(a=>typeof a!=="string" || !a.trim()))) ||
    (p.approximate!==undefined && typeof p.approximate!=="boolean")) {
    throw new Error("Coverage requires METAREA 1–21, sourceUrl, product or name, and valid aliases");
  }
  if (!/^https?:\/\//i.test(p.sourceUrl)) throw new Error("Coverage sourceUrl must be HTTP(S)");
  const compiled=compileGeometry(feature.geometry);
  return {properties:{...p,aliases:[...(p.aliases||[])]},compiled};
}

function createCoverageCatalogue(geojson={type:"FeatureCollection",features:[]}) {
  if (geojson?.type!=="FeatureCollection" || !Array.isArray(geojson.features)) throw new Error("Expected forecast coverage GeoJSON FeatureCollection");
  if (geojson.crs && !["EPSG:4326","urn:ogc:def:crs:OGC:1.3:CRS84","urn:ogc:def:crs:EPSG::4326"].includes(geojson.crs.properties?.name)) throw new Error("Coverage must be WGS84 longitude/latitude");
  // Fail atomically on invalid input. Caller may retain its previous catalogue.
  return {supplied:geojson.features.map(compileFeature),fallback:screeningAreas().map(compileFeature)};
}
function loadCoverageCatalogue(filename) {
  return createCoverageCatalogue(JSON.parse(fs.readFileSync(filename,"utf8")));
}
function applicable(feature,entry) {
  const p=feature.properties;
  return p.area===entry.area && (!p.product || p.product===entry.product);
}

function candidatesFor(catalogue,entry,strict=false) {
  // A product-specific area overrides a generic polygon with the same name;
  // distinct pieces of the same scoped polygon are all retained.
  const relevant=catalogue.supplied.filter(f=>applicable(f,entry)&&(!strict||!f.properties.approximate));
  const accurate=relevant.filter(f=>!f.properties.approximate);
  const preferred=relevant.filter(f=>{
    const p=f.properties;
    if (!p.name) return !p.approximate||!accurate.some(g=>!g.properties.name&&g.properties.product===p.product);
    const same=g=>g.properties.name && canonicalName(g.properties.name)===canonicalName(p.name);
    if (p.approximate&&accurate.some(same)) return false;
    return !!p.product||!relevant.some(g=>g.properties.product&&same(g)&&(!g.properties.approximate||p.approximate));
  });
  const fallback=strict?[]:catalogue.fallback.filter(f=>applicable(f,entry)&&!preferred.some(g=>g.properties.name&&canonicalName(g.properties.name)===canonicalName(f.properties.name)));
  return [...preferred,...fallback];
}
function catalogueCount(catalogue,strict=false) {
  const supplied=catalogue.supplied.filter(f=>!strict||!f.properties.approximate);
  return supplied.length+(strict?0:catalogue.fallback.filter(f=>!supplied.some(g=>!g.properties.product&&g.properties.area===f.properties.area&&g.properties.name&&canonicalName(g.properties.name)===canonicalName(f.properties.name))).length);
}

function namesFor(candidates,extra=[],area) {
  // The legacy vocabulary is a compatibility aid, not a worldwide catalogue.
  const aliases=candidates.flatMap(f=>[f.properties.name,...f.properties.aliases]).filter(Boolean);
  return [...new Set([...(area>=1&&area<=3?LEGACY_AREA_NAMES:[]),...extra,...aliases])];
}
function matchingFeatures(candidates,name) {
  const canonical=canonicalName(name);
  const exact=candidates.filter(f=>f.properties.name&&canonicalName(f.properties.name)===canonical);
  if(exact.length)return exact;
  const aliases=candidates.filter(f=>f.properties.name&&f.properties.aliases.some(n=>canonicalName(n)===canonical));
  // An alias shared by different official area names is ambiguous, not a
  // union of their geography. Multiple polygons of one area remain valid.
  return new Set(aliases.map(f=>canonicalName(f.properties.name))).size<=1?aliases:[];
}
function distanceToFeature(feature,position) {
  return geometryDistanceNm(feature.compiled,position);
}

// Only the already-supported explicit WMO bounds declaration, not arbitrary
// coordinates like storm centres or surface fronts. Never infer a local area.
function declaredProductCoverage(text) {
  const s=String(text).replace(/\s+/g," ");
  const m=s.match(/(?:SHIPPING\s+)?FOR THE ATLANTIC ZONES LIMITED BY MERIDIANS?\s+(\d+(?:\.\d+)?)\s*([EW])\s*[-–]\s*(\d+(?:\.\d+)?)\s*([EW])\s+AND BY PARALLELS\s+(\d+(?:\.\d+)?)\s*([NS])\s*[-–]\s*(\d+(?:\.\d+)?)\s*([NS])/i);
  if(!m)return null;
  const signed=(v,h)=>Number(v)*(/[WS]/i.test(h)?-1:1);
  const lon=[signed(m[1],m[2]),signed(m[3],m[4])].sort((a,b)=>a-b);
  const lat=[signed(m[5],m[6]),signed(m[7],m[8])].sort((a,b)=>a-b);
  if(lon.some(x=>Math.abs(x)>180)||lat.some(x=>Math.abs(x)>90)||lon[0]===lon[1]||lat[0]===lat[1]||lon[1]-lon[0]>180)return null;
  const geometry={type:"Polygon",coordinates:[[[lon[0],lat[0]],[lon[1],lat[0]],[lon[1],lat[1]],[lon[0],lat[1]],[lon[0],lat[0]]]]};
  return {compiled:compileGeometry(geometry),declaration:m[0]};
}
module.exports={canonicalName,createCoverageCatalogue,loadCoverageCatalogue,candidatesFor,catalogueCount,namesFor,matchingFeatures,distanceToFeature,declaredProductCoverage};
