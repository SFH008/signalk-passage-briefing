const test=require("node:test");
const assert=require("node:assert/strict");
const {mkdtemp,writeFile,readFile,mkdir,rm}=require("node:fs/promises");
const {tmpdir}=require("node:os");
const {join}=require("node:path");
const {createNavtexIntegration,effectiveBulletinUrls}=require("../plugin/navtex-integration");
const {localNavtexBulletin}=require("../plugin/navtex-local");

const legacy="http://localhost:3000/plugins/signalk-node-red/redApi/navtex/local/json?mode=radius";
const config={navtex_mode:"native",navtex_legacy_flow_disabled:true,navtex_manual_metareas:"1",navtex_coverage_file:"coverage.json"};
const coverage={type:"FeatureCollection",features:[{type:"Feature",properties:{area:1,name:"LOCAL SEA",sourceUrl:"https://example.test/coverage"},geometry:{type:"Polygon",coordinates:[[[-10,0],[0,0],[0,10],[-10,10],[-10,0]]]}}]};
const stamp=t=>new Date(t).toISOString();
const entry=(t)=>({pageId:"1",area:1,product:"FQXX01_TEST",title:"Forecast",sourceUrl:"https://example.test/bulletin",
  text:"FQXX01 TEST 230900\n\nLOCAL SEA: NE 5.",extractedText:"FQXX01 TEST 230900\nLOCAL SEA: NE 5.",paragraphFormatVersion:3,publicationId:"123",
  lastCheckedAt:stamp(t),firstSeenAt:stamp(t)});
const result=(t)=>({pages:[{pageId:"1",area:1,lastSuccessAt:stamp(t)}],entries:[entry(t)],failures:[],diagnostics:[]});
async function harness(t) {
  const dataDir=await mkdtemp(join(tmpdir(),"navtex-native-"));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  await writeFile(join(dataDir,"coverage.json"),JSON.stringify(coverage));
  const cache=join(dataDir,"weather","navtex-native.json");
  let time=Date.now()-1000, online=true, calls=0;
  const make=(overrides={})=>createNavtexIntegration({
    config,dataDir,getPosition:()=>({value:{latitude:5,longitude:-5},timestamp:stamp(time)}),
    isOnline:()=>online,now:()=>time,collect:async(ids)=>{calls++;assert.deepEqual(ids,["1"]);return result(time);},...overrides});
  return {dataDir,cache,make,now:()=>time,calls:()=>calls,advance:n=>{time+=n;},online:v=>{online=v;}};
}
test("external default and unconfirmed native leave legacy URL and cannot poll",async t=>{
  const h=await harness(t), urls=[legacy,"https://other.example/text"];
  for(const settings of [{},{...config,navtex_legacy_flow_disabled:false}]){
    const c=h.make({config:settings});
    assert.deepEqual(effectiveBulletinUrls(settings,urls),urls);
    assert.equal((await c.start()).selected,false);
    assert.equal(c.select().statusCode,503);
    await c.tick({force:true});await c.stop();
  }
  assert.equal(h.calls(),0);
  assert.deepEqual(effectiveBulletinUrls(config,urls),[urls[1]]);
});
test("missing global file or invalid interval reports configuration error",async t=>{
  const h=await harness(t);
  for(const settings of [{...config,navtex_manual_metareas:"",navtex_metarea_file:"missing.json"},{...config,navtex_poll_minutes:0}]){
    const c=h.make({config:settings});
    assert.equal((await c.start()).state,"configuration-error");
    assert.equal(c.localEntry(),null);await c.stop();
  }
  assert.equal(h.calls(),0);
});
test("native snapshot persists atomically and restarts offline into existing local bulletin contract",async t=>{
  const h=await harness(t), changes=[];
  const c=h.make({onChange:s=>changes.push(s)});
  const s=await c.start();
  assert.equal(s.state,"ready");
  assert.equal(s.service.cachedEntryCount,1);
  assert.equal(changes.length,1);
  const local=c.localEntry();
  assert.equal(local.fetchedAt,stamp(h.now()));
  const bulletin=localNavtexBulletin(local,[[-5,5]],{distanceNm:()=>0,resolveZones:()=>[1]},h.now());
  assert.match(bulletin.bulletinText,/LOCAL SEA/);
  const snapshot=JSON.parse(await readFile(h.cache,"utf8"));
  assert.equal(snapshot.version,1);assert.equal(snapshot.entries.length,1);assert.equal(snapshot.pages.length,1);
  await c.stop();
  h.online(false);h.advance(60000);
  const d=h.make();
  const restored=await d.start();
  assert.equal(restored.service.online,false);
  assert.equal(restored.service.cachedPageCount,1);
  assert.equal(restored.service.cachedEntryCount,1);
  assert.equal(d.localEntry().fetchedAt,local.fetchedAt);
  assert.equal(h.calls(),1);
  assert.equal(d.select({query:{position:"signalk",lat:"5",lon:"5"}}).statusCode,400);
  h.advance(24*60*60*1000);await d.tick();
  assert.equal(d.localEntry(),null);await d.stop();
});
test("corrupt cache is reported without replacing original bytes",async t=>{
  const h=await harness(t);
  await mkdir(join(h.dataDir,"weather"),{recursive:true});
  await writeFile(h.cache,"broken");
  const c=h.make();
  const s=await c.start();
  assert.equal(s.state,"ready");assert.equal(s.cacheWriteBlocked,true);
  assert.ok(s.cacheError);assert.equal(s.service.cachedEntryCount,1);
  await c.stop();assert.equal(await readFile(h.cache,"utf8"),"broken");
});
test("shared flight publishes only once; publication failure does not disable collection",async t=>{
  const h=await harness(t);
  let release,started;
  const startedPromise=new Promise(r=>{started=r;});
  let changes=0;
  const c=h.make({collect:async()=>{started();return new Promise(r=>{release=()=>r(result(h.now()));});},
    onChange:()=>{changes++;throw Error("publication failed");}});
  const init=c.start();await startedPromise;
  const a=c.tick(),b=c.tick({force:true});assert.equal(a,b);
  release();await Promise.all([a,b,init]);
  assert.equal(changes,1);assert.equal(c.status().publicationError,"publication failed");
  assert.equal(c.status().state,"ready");await c.stop();
});
test("stopping cancels in-flight collection before late result is stored",async t=>{
  const h=await harness(t);let release,started,signal;
  const beginning=new Promise(r=>{started=r;});
  const c=h.make({collect:async(_ids,o)=>{signal=o.signal;started();return new Promise(r=>{release=()=>r(result(h.now()));});}});
  const start=c.start();await beginning;
  const stop=c.stop();assert.equal(signal.aborted,true);
  release();await Promise.all([start,stop]);
  assert.equal(c.status().service.cachedEntryCount,0);
  await assert.rejects(readFile(h.cache),{code:"ENOENT"});
});

test("native integration keeps a fresh unresolved-only diagnostic visible without promoting its forecast",async t=>{
  const h=await harness(t);
  const c=h.make({config:{...config,navtex_coverage_file:"",navtex_strict:true}});
  await c.start();
  const local=c.localEntry();
  assert.ok(local);
  assert.equal(local.fetchedAt,stamp(h.now()));
  const bulletin=localNavtexBulletin(local,[[-5,5]],{distanceNm:()=>0,resolveZones:()=>[1]},h.now());
  assert.equal(bulletin.localFeeds[0].count,0);
  assert.equal(bulletin.localFeeds[0].unresolvedCount,1);
  assert.equal(bulletin.blocks.length,0);
  assert.match(bulletin.bulletinText,/No geographically resolved local forecast/);
  assert.doesNotMatch(bulletin.bulletinText,/LOCAL SEA: NE 5/);
  h.advance(24*60*60*1000);h.online(false);await c.tick();
  assert.equal(c.localEntry(),null);
  await c.stop();
});
