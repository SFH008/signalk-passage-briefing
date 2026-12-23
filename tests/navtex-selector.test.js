const test=require("node:test");
const assert=require("node:assert/strict");
const flow=require("../doc/navtex-metarea-i-ii-iii-embedded.flow.json");
const {EventEmitter}=require("node:events");
const {createCatalogue}=require("../plugin/navtex-metarea");
const {createCoverageCatalogue,candidatesFor,distanceToFeature}=require("../plugin/navtex-coverage");
const {parseAreaBlocks,dedupeEditions,selectNavtex}=require("../plugin/navtex-selector");
const {parseLocalNavtex}=require("../plugin/navtex-local");
const now=Date.now();
const time=new Date(now).toISOString();
const rect=(w,s,e,n)=>[[w,s],[e,s],[e,n],[w,n],[w,s]];
const geo=(...features)=>({type:"FeatureCollection",features});
const coverage=(area,name,ring,extra={})=>({type:"Feature",properties:{area,name,sourceUrl:"https://example.test/coverage",...extra},geometry:{type:"Polygon",coordinates:[ring]}});
const entry=(area=14,body="COLVILLE SEA: NORTHEAST 4 TO 5.",extra={})=>({area,pageId:String(area),product:"FQPS01_NFFN",title:"Test forecast",sourceUrl:"https://example.test/bulletin",lastCheckedAt:time,paragraphFormatVersion:3,text:body,extractedText:body,...extra});
const make=(options={})=>selectNavtex({now,...options});
const body=r=>JSON.parse(r.payload);
const gps=(lat,lon)=>({lat,lon,timestamp:time});
const request=(lat,lon)=>({mode:"radius",position:"signalk",lat:String(lat),lon:String(lon),positionTime:time,radiusNm:"100",strict:"1"});
const nz=coverage(14,"COLVILLE",rect(173,-35,175,-33),{aliases:["COLVILLE SEA"]});
function legacy(entries,features,query,format="json") {
  const values=new Map([["navtexCache",Object.fromEntries(entries.map((e,i)=>[i,e]))],["navtexCoverage",geo(...features)]]);
  const app=new EventEmitter();
  const ctx={get:key=>values.get(key),set:(key,value)=>values.set(key,value)};
  const node={id:"test",error:message=>{throw new Error(message);}};
  const init=flow.find(n=>n.id==="dc5c74413b7d2a50").initialize;
  new Function("flow","global","node",init)(ctx,{get:()=>app},node);
  const event={msg:{req:{params:{format},query}}};
  app.emit("passage-briefing:embedded-navtex",event);
  return event.result;
}

test("native strict radius output matches legacy for supplied New Zealand coverage",()=>{
  const entries=[entry()];
  const query=request(-34,174);
  const old=legacy(entries,[nz],query);
  const result=make({entries,catalogue:createCoverageCatalogue(geo(nz)),query});
  assert.equal(result.statusCode,200);
  assert.deepEqual(body(result).entries,body(old).entries);
  assert.deepEqual(body(result).unresolved,body(old).unresolved);
  assert.equal(body(result).servedCount,body(old).servedCount);
  assert.equal(body(result).positionSource,"request");
  assert.equal(parseLocalNavtex(result.payload,{lat:-34,lon:174}).entries.length,1);
});

test("native explicit named-area selection preserves legacy alias output",()=>{
  const entries=[entry()];
  const query={mode:"areas",area:"14",names:"COLVILLE"};
  const result=make({entries,catalogue:createCoverageCatalogue(geo(nz)),query});
  assert.deepEqual(body(result).entries,body(legacy(entries,[nz],query)).entries);
});

test("native legacy Iberian fallback selects same blocks as former flow",()=>{
  const entries=[entry(2,"SAO VICENTE: WIND 5.\nCADIZ: NE 6.\nCANARIAS: NE 7.")];
  const query={...request(37.1,-8.67),strict:"0"};
  const old=body(legacy(entries,[],query));
  const result=body(make({entries,query}));
  assert.deepEqual(result.entries.flatMap(e=>e.blocks.map(b=>b.text)),old.entries.flatMap(e=>e.blocks.map(b=>b.text)));
  assert.equal(result.approximateProducts,1);
});

test("strict mode suppresses approximate catalogue features as well as fallbacks",()=>{
  const approximate={...nz,properties:{...nz.properties,approximate:true}};
  const result=body(make({entries:[entry()],catalogue:createCoverageCatalogue(geo(approximate)),query:request(-34,174)}));
  assert.equal(result.entries.length,0);
  assert.equal(result.unresolved.length,1);
  assert.equal(result.coverageFeatureCount,0);
});

test("coverage validates geometry, CRS and scope atomically",()=>{
  for(const f of [coverage(22,"BAD",rect(0,0,1,1)),coverage(14,"BAD",rect(0,0,181,1)),coverage(14,"BAD",[[0,0],[1,1],[2,2],[0,0]]),coverage(14,"BAD",[[0,0],[1,1],[2,2],[3,3]])]) assert.throws(()=>createCoverageCatalogue(geo(f)));
  assert.throws(()=>createCoverageCatalogue({...geo(nz),crs:{properties:{name:"EPSG:3857"}}}),/WGS84/);
  assert.throws(()=>createCoverageCatalogue(geo({...nz,properties:{...nz.properties,sourceUrl:"file:///etc/passwd"}})),/HTTP/);
});

test("multi-part named features use nearest piece, not first polygon or alias",()=>{
  const far=coverage(14,"COLVILLE",rect(140,-35,142,-33),{aliases:["COLVILLE SEA"]});
  const result=body(make({entries:[entry()],catalogue:createCoverageCatalogue(geo(far,nz)),query:request(-34,174)}));
  assert.equal(result.entries[0].blocks[0].distanceNm,0);
  assert.deepEqual(result.entries[0].blocks[0].areaNames,["COLVILLE"]);
});

test("product-scoped coverage supersedes generic area and does not apply to other products",()=>{
  const special=coverage(14,"COLVILLE",rect(140,-35,142,-33),{aliases:["COLVILLE SEA"],product:"FQPS01_NFFN"});
  const catalogue=createCoverageCatalogue(geo(nz,special));
  assert.equal(candidatesFor(catalogue,entry(),true).length,1);
  const result=body(make({entries:[entry(),entry(14,undefined,{product:"FQPS02_NFFN"})],catalogue,query:request(-34,174)}));
  assert.deepEqual(result.entries.map(e=>e.product),["FQPS02_NFFN"]);
});

test("forecast area polygons cross the antimeridian with correct local membership",()=>{
  const f=coverage(14,"DATELINE SEA",rect(170,-25,-170,-10));
  const catalogue=createCoverageCatalogue(geo(f));
  for(const lon of [179.9,-179.9,180,-180]) {
    const result=body(make({entries:[entry(14,"DATELINE SEA: WIND 5.")],catalogue,query:request(-18,lon)}));
    assert.equal(result.entries[0].blocks[0].distanceNm,0);
  }
  assert.equal(body(make({entries:[entry(14,"DATELINE SEA: WIND 5.")],catalogue,query:request(-18,0)})).entries.length,0);
});

test("polygon holes exclude interior and shared edges are included",()=>{
  const f=coverage(14,"TEST SEA",rect(0,0,10,10));
  f.geometry.coordinates.push(rect(3,3,7,7));
  const [compiled]=createCoverageCatalogue(geo(f)).supplied;
  assert.ok(distanceToFeature(compiled,gps(5,5))>100);
  assert.equal(distanceToFeature(compiled,gps(3,5)),0);
});

test("named selection handles exact boundaries, grouped aliases and retains only local member names",()=>{
  const other=coverage(14,"OTHER SEA",rect(150,-35,152,-33));
  const result=body(make({entries:[entry(14,"COLVILLE SEA AND OTHER SEA: WIND 5.")],catalogue:createCoverageCatalogue(geo(nz,other)),query:request(-34,174)}));
  const b=result.entries[0].blocks[0];
  assert.deepEqual(b.areaNames,["COLVILLE"]);
  assert.deepEqual(b.headingAreaNames,["COLVILLE","OTHER SEA"]);
  assert.match(b.text,/OTHER SEA/);
});

test("unassigned headings and outlook warnings are not attached to previous local forecast",()=>{
  const result=body(make({entries:[entry(14,"COLVILLE SEA: WIND 5.\nUNKNOWN PLACE: GALE 8.\nOUTLOOK\nSTORM WARNING.")],catalogue:createCoverageCatalogue(geo(nz)),query:request(-34,174)}));
  assert.equal(result.entries[0].blocks[0].text,"COLVILLE SEA: WIND 5.");
  assert.match(result.unresolved[0].text,/UNKNOWN PLACE/);
  assert.match(result.unresolved[0].text,/STORM WARNING/);
});

test("unknown area-only input remains unresolved without inventing coverage",()=>{
  const result=body(make({entries:[entry(14,"UNASSIGNED AREA: GALE 8.")],catalogue:createCoverageCatalogue(),query:request(-34,174)}));
  assert.equal(result.entries.length,0);
  assert.match(result.unresolved[0].text,/GALE 8/);
});

test("warning context remains inspectable when all known areas are distant",()=>{
  const result=body(make({entries:[entry(14,"GALE WARNINGS: COLVILLE SEA.\nCOLVILLE SEA: NE 5.")],catalogue:createCoverageCatalogue(geo(nz)),query:request(-34,140)}));
  assert.equal(result.entries.length,0);
  assert.match(result.unresolved[0].text,/GALE WARNINGS/);
});

test("explicit product-only geography is not promoted to block-level relevance",()=>{
  const f=coverage(14,undefined,rect(173,-35,175,-33),{product:"FQPS01_NFFN"});
  const result=make({entries:[entry()],catalogue:createCoverageCatalogue(geo(f)),query:request(-34,174)});
  assert.equal(body(result).entries[0].relevance.method,"product-coverage");
  assert.equal(parseLocalNavtex(result.payload).entries.length,0);
});

test("declared product bounds are accepted, arbitrary storm coordinates are not",()=>{
  const declared=entry(2,"FOR THE ATLANTIC ZONES LIMITED BY MERIDIANS 10W - 8W AND BY PARALLELS 35N - 39N. WIND 5.");
  const arbitrary=entry(2,"LOW 37N 9W. STORM WARNING.",{product:"FQNT99_TEST"});
  const result=body(make({entries:[declared,arbitrary],query:request(37,-9)}));
  assert.equal(result.entries[0].relevance.method,"declared-product-bounds");
  assert.equal(result.entries.length,1);
  assert.equal(result.unresolved.length,1);
});

test("explicit METAREA mode works globally without GPS, global polygon supports automatic named/metarea mode",()=>{
  const e=entry();
  const explicit=body(make({entries:[e],query:{mode:"metarea",area:"14"}}));
  assert.equal(explicit.entries.length,1);
  const g=createCatalogue(geo({type:"Feature",properties:{metarea:"XIV"},geometry:{type:"Polygon",coordinates:[rect(170,-40,178,-30)]}}),{allowPartial:true});
  const automatic=body(make({entries:[e],metareaCatalogue:g,position:gps(-34,174),query:{mode:"metarea"}}));
  assert.equal(automatic.area,14);
  assert.equal(automatic.areaSelection,"global-polygon");
  const named=body(make({entries:[e],catalogue:createCoverageCatalogue(geo(nz)),metareaCatalogue:g,position:gps(-34,174),query:{mode:"areas",names:"COLVILLE"}}));
  assert.equal(named.entries.length,1);
});

test("global METAREA ambiguity does not guess an area or fall back to European boxes",()=>{
  const g=createCatalogue(geo(...["I","II"].map(metarea=>({type:"Feature",properties:{metarea},geometry:{type:"Polygon",coordinates:[rect(-10,36,-8,39)]}}))),{allowPartial:true});
  const overlap=make({metareaCatalogue:g,position:gps(37,-9),query:{mode:"metarea"}});
  assert.equal(overlap.statusCode,422);
  assert.equal(make({metareaCatalogue:g,position:gps(37,-7),query:{mode:"metarea"}}).statusCode,422);
});

test("stale or invalid GPS, invalid radius and missing explicit named scope are rejected",()=>{
  assert.equal(make({position:{lat:1,lon:1,timestamp:new Date(now-3600000).toISOString()}}).statusCode,503);
  assert.equal(make({position:gps(91,0)}).statusCode,503);
  assert.equal(make({query:{...request(1,1),radiusKm:"10"}}).statusCode,400);
  assert.equal(make({query:{...request(1,1),lat:" "}}).statusCode,400);
  assert.equal(make({query:{mode:"areas",area:"14"}}).statusCode,503);
});

test("retrieval freshness and newest editions are enforced, with distinct VIII issuing pages",()=>{
  const a=entry(8,"FQXX01 TEST 230900\nOLD",{pageId:"8N",product:"FQXX01_TEST",publicationId:"9"});
  const b={...a,text:"FQXX01 TEST 230900\nNEW",extractedText:undefined,publicationId:"10"};
  const south={...a,pageId:"8S"};
  const stale={...a,product:"STALE",lastCheckedAt:new Date(now-86400000).toISOString()};
  const future={...a,product:"FUTURE",lastCheckedAt:new Date(now+1000).toISOString()};
  assert.deepEqual(dedupeEditions([a,b,south]),[b,south]);
  const result=body(make({entries:[a,b,south,stale,future],query:{mode:"metarea",area:"8"}}));
  assert.equal(result.entries.length,2);
  assert.equal(result.excludedOldCount,2);
  assert.equal(result.deduplicatedEditions,1);
});

test("all formats preserve status contract, unresolved separately in text/Markdown",()=>{
  const options={entries:[entry(14,"UNKNOWN AREA: STORM WARNING.")],query:{...request(-34,174),unresolved:"include"}};
  assert.equal(body(make({...options,format:"status"})).unresolvedCount,1);
  assert.match(make({...options,format:"txt"}).payload,/LOCATION UNRESOLVED/);
  const md=make({...options,format:"md"});
  assert.equal(md.headers["Content-Type"],"text/markdown; charset=utf-8");
  assert.match(md.payload,/STORM WARNING/);
});

test("empty vocabulary, ordinary prose and an unknown colon heading do not fabricate local areas",()=>{
  assert.deepEqual(parseAreaBlocks("WIND 5.",[]).blocks,[]);
  assert.deepEqual(parseAreaBlocks("GALE OVER COLVILLE SEA.",["COLVILLE SEA"]).blocks,[]);
  const parsed=parseAreaBlocks("COLVILLE SEA: WIND 5.\nUNKNOWN AREA: WIND 6.",["COLVILLE SEA"]);
  assert.equal(parsed.blocks.length,1);
  assert.equal(parsed.unassigned.length,1);
});

test("explicit warning list in prefix remains available to Conditions Here warning parser",()=>{
  const result=make({entries:[entry(14,"GALE WARNINGS: COLVILLE.\nCOLVILLE SEA: NE 5.")],catalogue:createCoverageCatalogue(geo(nz)),query:request(-34,174)});
  const parsed=parseLocalNavtex(result.payload);
  assert.deepEqual(parsed.entries[0].warnings,["GALE WARNINGS: COLVILLE."]);
});

test("warning list after local block remains unresolved instead of being assigned to preceding area",()=>{
  const result=body(make({entries:[entry(14,"COLVILLE SEA: NE 5.\nGALE WARNINGS: OTHER SEA.")],catalogue:createCoverageCatalogue(geo(nz)),query:request(-34,174)}));
  assert.equal(result.entries[0].blocks[0].text,"COLVILLE SEA: NE 5.");
  assert.match(result.unresolved[0].text,/GALE WARNINGS: OTHER SEA/);
});

test("alias shared by different official areas is unresolved rather than guessed",()=>{
  const a=coverage(14,"FIRST SEA",rect(173,-35,175,-33),{aliases:["SHARED SEA"]});
  const b=coverage(14,"SECOND SEA",rect(140,-35,142,-33),{aliases:["SHARED SEA"]});
  const result=body(make({entries:[entry(14,"SHARED SEA: WIND 5.")],catalogue:createCoverageCatalogue(geo(a,b)),query:request(-34,174)}));
  assert.equal(result.entries.length,0);
  assert.match(result.unresolved[0].text,/SHARED SEA/);
});
