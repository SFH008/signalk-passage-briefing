const test = require("node:test");
const assert = require("node:assert/strict");
const { pageIds, createCatalogue, loadCatalogue, resolveMetareas, createResolver, distanceNm } = require("../plugin/navtex-metarea");
const box = (west,south,east,north) => [[west,south],[east,south],[east,north],[west,north],[west,south]];
const feature = (metarea,...rings) => ({type:"Feature", properties:{metarea},geometry:{type:"Polygon",coordinates:rings}});
const collection = (...features) => ({type:"FeatureCollection", features});
const catalogue = (...features) => createCatalogue(collection(...features),{allowPartial:true});
const p = (lat,lon,timestamp) => ({lat,lon,timestamp});
const epoch = Date.parse("2026-12-23T12:00:00Z");
const two = () => catalogue(feature("I",box(-10,0,0,10)),feature("II",box(0,0,10,10)));

test("WMO page identifiers normalize Roman numerals and explicit VIII services",()=>{
  assert.deepEqual(pageIds("METAREA VIII (N)"),["8N"]);
  assert.deepEqual(pageIds("VIII-S"),["8S"]);
  assert.deepEqual(pageIds(8),["8N","8S"]);
  assert.deepEqual(pageIds("XXI"),["21"]);
  for(const id of ["1-2","2 1","0","22","XIIX",null]) assert.throws(()=>pageIds(id),/Invalid/);
});

test("global catalogue rejects missing regions by default and invalid CRS or coordinates",()=>{
  assert.throws(()=>createCatalogue(collection(feature("I",box(0,0,1,1)))),/Missing METAREA/);
  assert.throws(()=>catalogue(feature("VIII",box(0,0,1,1))),/north or south/);
  assert.throws(()=>catalogue(feature("I",box(0,0,181,1))),/coordinate/);
  assert.throws(()=>catalogue(feature("I",[[0,0],[1,1],[1,0],[0,1]])),/Unclosed/);
  assert.throws(()=>catalogue(feature("I",[[0,0],[1,1],[2,2],[0,0]])),/Degenerate/);
  assert.throws(()=>createCatalogue({...collection(feature("I",box(0,0,1,1))),crs:{properties:{name:"EPSG:3857"}}},{allowPartial:true}),/WGS84/);
});

test("duplicates with different vertex order are consolidated; additional components retained",()=>{
  const ring=box(0,0,10,10);
  const c=catalogue(feature("I",ring),feature("I",[...ring].reverse()),feature("I",box(20,0,30,10)));
  assert.equal(c.metadata.duplicatePolygons,1);
  assert.equal(c.groups.get("1").length,2);
  assert.deepEqual(resolveMetareas(c,p(5,25),0).primaryPageIds,["1"]);
});

test("nearby adjacent METAREA uses nautical miles not degree units",()=>{
  const result=resolveMetareas(two(),p(5,-1),100);
  assert.deepEqual(result.primaryPageIds,["1"]);
  assert.deepEqual(result.selectedPageIds,["1","2"]);
  const adjacent=result.matches.find(m=>m.pageId==="2");
  assert.equal(adjacent.reason,"adjacent");
  assert.ok(adjacent.distanceNm>59 && adjacent.distanceNm<61);
  assert.deepEqual(resolveMetareas(two(),p(5,-5),100).selectedPageIds,["1"]);
});

test("shared boundary and true overlap return all primary METAREAs",()=>{
  assert.deepEqual(resolveMetareas(two(),p(5,0),0).primaryPageIds,["1","2"]);
  const c=catalogue(feature("I",box(0,0,10,10)),feature("II",box(5,5,15,15)));
  assert.deepEqual(resolveMetareas(c,p(6,6),0).primaryPageIds,["1","2"]);
});

test("geometry gaps return candidates, explicitly distinguishing nearby from distant fallback",()=>{
  const c=catalogue(feature("I",box(-10,0,-0.1,10)),feature("II",box(0.1,0,10,10)),feature("III",box(50,0,60,10)));
  const near=resolveMetareas(c,p(5,0),100);
  assert.equal(near.status,"gap");
  assert.deepEqual(near.primaryPageIds,[]);
  assert.deepEqual(near.selectedPageIds,["1","2"]);
  assert.ok(near.matches.every(m=>m.reason==="gap-nearby"));
  const far=resolveMetareas(c,p(50,0),100);
  assert.equal(far.status,"gap");
  assert.equal(far.selectedPageIds.length,2);
  assert.ok(far.matches.every(m=>m.reason==="gap-nearest"));
});

test("dateline-crossing ring and split MultiPolygon both resolve east and west",()=>{
  const cross=catalogue(feature("XIV",box(170,-25,-170,-10)),feature("X",box(-10,-25,10,-10)));
  const multi=feature("XIV",box(170,-25,180,-10));
  multi.geometry={type:"MultiPolygon",coordinates:[[box(170,-25,180,-10)],[box(-180,-25,-170,-10)]]};
  const split=catalogue(multi,feature("X",box(-10,-25,10,-10)));
  for(const c of [cross,split]) {
    for(const lon of [179.9,-179.9,180,-180]) assert.deepEqual(resolveMetareas(c,p(-18,lon),0).primaryPageIds,["14"]);
    assert.deepEqual(resolveMetareas(c,p(-18,0),0).primaryPageIds,["10"]);
  }
  assert.ok(distanceNm(p(-18,179.9),p(-18,-179.9))<12);
});

test("holes exclude the interior but include their boundary",()=>{
  const c=catalogue(feature("I",box(0,0,10,10),box(3,3,7,7)),feature("II",box(3,3,7,7)));
  assert.deepEqual(resolveMetareas(c,p(5,5),0).primaryPageIds,["2"]);
  assert.deepEqual(resolveMetareas(c,p(3,5),0).primaryPageIds,["1","2"]);
});

test("distance respects high-latitude constant-parallel edges",()=>{
  const c=catalogue(feature("I",box(-50,60,50,70)));
  const result=resolveMetareas(c,p(59,0),100);
  assert.equal(result.status,"gap");
  assert.ok(Math.abs(result.matches[0].distanceNm-60.04)<0.2);
});

test("tiny coordinate roundoff is tolerated but invalid GPS never coerced",()=>{
  const c=catalogue(feature("I",box(100,80,180.0000001,90.0000001)));
  assert.deepEqual(resolveMetareas(c,p(90,180),0).primaryPageIds,["1"]);
  for(const input of [p("5",0),p(91,0),p(5,181),null]) assert.throws(()=>resolveMetareas(c,input),/GPS/);
});

test("separate VIII regions preserve per-service page IDs and numeric collector compatibility",()=>{
  const c=catalogue(feature("VIII-N",box(0,0,10,10)),feature("VIII-S",box(0,-10,10,0)));
  const n=resolveMetareas(c,p(5,5),0);
  assert.deepEqual(n.selectedPageIds,["8N"]);
  assert.deepEqual(n.metareas,[8]);
  assert.deepEqual(resolveMetareas(c,p(0,5),0).selectedPageIds,["8N","8S"]);
});

test("stateful resolver re-evaluates on interval or movement, not every GPS event",()=>{
  const r=createResolver(two(),{radiusNm:0});
  assert.equal(r.update(p(5,-5,epoch),epoch).evaluatedAt,epoch);
  assert.equal(r.update(p(5,-4.99,epoch+1000),epoch+1000).evaluatedAt,epoch);
  assert.equal(r.update(p(5,-4.8,epoch+2000),epoch+2000).evaluatedAt,epoch+2000);
  assert.equal(r.update(p(5,-4.8,epoch+62000),epoch+62000).evaluatedAt,epoch+62000);
});

test("retains old scope for 30 minutes from transition, then expires",()=>{
  const r=createResolver(two(),{radiusNm:0});
  r.update(p(5,-5,epoch),epoch);
  const t=epoch+1000;
  let result=r.update(p(5,5,t),t);
  assert.deepEqual(result.primaryPageIds,["2"]);
  assert.deepEqual(result.selectedPageIds,["1","2"]);
  assert.equal(result.matches.find(m=>m.pageId==="1").reason,"retained");
  result=r.update(p(5,5,t+1799999),t+1799999);
  assert.equal(result.retentionActive,true);
  result=r.update(p(5,5,t+1800000),t+1800000);
  assert.deepEqual(result.selectedPageIds,["2"]);
});

test("no GPS at startup is unavailable; stale, future or out-of-order GPS preserves last scope",()=>{
  const r=createResolver(two());
  assert.equal(r.update(null,epoch).status,"unavailable");
  r.update(p(5,-5,epoch),epoch);
  for(const input of [null,p(5,5,epoch-1),p(5,5,epoch+9999999),p(5,5),p(5,5,epoch)]) {
    const result=r.update(input,epoch+300001);
    assert.equal(result.status,"stale");
    assert.deepEqual(result.selectedPageIds,["1"]);
  }
  assert.equal(r.update(p(5,5,epoch+300002),epoch+300002).gpsStatus,"fresh");
});

test("manual override works without GPS and is never mistaken for primary location",()=>{
  const r=createResolver(two(),{manualMetareas:[8,"XIV","8N"]});
  const result=r.update(null,epoch);
  assert.equal(result.status,"manual");
  assert.deepEqual(result.selectedPageIds,["8N","8S","14"]);
  assert.deepEqual(result.metareas,[8,14]);
  assert.deepEqual(result.primaryPageIds,[]);
  assert.throws(()=>createResolver(two(),{manualMetareas:[]}),/non-empty/);
  assert.throws(()=>createResolver(two(),{radiusNm:-1}),/Invalid/);
});

const dataset=process.env.NAVTEX_METAREA_TEST_FILE;
test("external candidate dataset smoke test (optional)",{skip:!dataset},()=>{
  const c=loadCatalogue(dataset);
  assert.equal(c.metadata.regionCount,22);
  assert.equal(c.metadata.featureCount,26);
  assert.equal(c.metadata.duplicatePolygons,4);
  const cases=[
    [55.27,9.9,"1"],[37.1086,-8.6742,"2"],[38,-28,"2"],[36,15,"3"],[18,-67,"4"],
    [-40,-30,"6"],[-35,18,"7"],[18.8,72.5,"8N"],[-20,57,"8S"],[20,38,"9"],
    [-34,152,"10"],[1.2,103.8,"11"],[20,-155,"12"],[-36,175,"14"],[-18,179.9,"14"],
    [-18,-179.9,"14"],[-12,-80,"16"],[71,-150,"17"],[78,15,"19"],[78,150,"21"],
  ];
  for(const [lat,lon,id] of cases) assert.ok(resolveMetareas(c,p(lat,lon)).primaryPageIds.includes(id),lat+","+lon+" expected "+id);
  for(const [lat,lon,ids] of [[48.445,-20,["1","2"]],[56.07,175.46,["12","13"]]]) {
    const result=resolveMetareas(c,p(lat,lon));
    assert.equal(result.status,"gap");
    assert.deepEqual(result.selectedPageIds,ids);
  }
});
