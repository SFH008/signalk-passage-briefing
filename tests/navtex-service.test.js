const test=require("node:test");
const assert=require("node:assert/strict");
const {createCatalogue,loadCatalogue}=require("../plugin/navtex-metarea");
const {createNavtexService,signalKPosition,mergeEntries}=require("../plugin/navtex-service");
const {parseLocalNavtex}=require("../plugin/navtex-local");
const hour=3600000, minute=60000, epoch=Date.parse("2026-12-23T12:00:00Z");
const rect=(w,s,e,n)=>[[w,s],[e,s],[e,n],[w,n],[w,s]];
const geo=(...features)=>({type:"FeatureCollection",features});
const region=(metarea,ring)=>({type:"Feature",properties:{metarea},geometry:{type:"Polygon",coordinates:[ring]}});
const regions=createCatalogue(geo(region("I",rect(-10,0,0,10)),region("II",rect(0,0,10,10)),region("VIII-N",rect(50,0,60,10)),region("VIII-S",rect(50,-10,60,0))),{allowPartial:true});
const coverage=geo({type:"Feature",properties:{area:1,name:"LOCAL SEA",sourceUrl:"https://example.test/coverage"},geometry:{type:"Polygon",coordinates:[rect(-10,0,0,10)]}});
const stamp=t=>new Date(t).toISOString();
const entry=(id,time=epoch,extra={})=>({pageId:id,area:Number.parseInt(id,10),product:"FQXX01_TEST",title:"Forecast",sourceUrl:"https://example.test/bulletin",
  text:"FQXX01 TEST 230900\n\nLOCAL SEA: NE 5.",extractedText:"FQXX01 TEST 230900\nLOCAL SEA: NE 5.",paragraphFormatVersion:3,publicationId:"123",
  lastCheckedAt:stamp(time),firstSeenAt:stamp(time),...extra});
const result=(ids,t)=>({pages:ids.map(pageId=>({pageId,area:Number.parseInt(pageId,10),lastSuccessAt:stamp(t)})),entries:ids.map(id=>entry(id,t)),failures:[],diagnostics:[]});
function harness(overrides={}) {
  let t=epoch, online=true, position={value:{latitude:5,longitude:-5},timestamp:stamp(t)},calls=[];
  const h={calls,advance(ms){t+=ms;},fix(lat=5,lon=-5){position={value:{latitude:lat,longitude:lon},timestamp:stamp(t)};},position(p){position=p;},online(value){online=value;},now:()=>t};
  h.service=createNavtexService({enabled:true,metareaCatalogue:regions,forecastCoverage:coverage,now:h.now,
    getPosition:()=>position,isOnline:()=>online,resolverOptions:{radiusNm:0},
    collect:async(ids,options)=>{calls.push([...ids]);return result(ids,options.now());},...overrides});
  return h;
}

test("Signal K fix uses actual source timestamp and rejects missing or invalid values",()=>{
  assert.deepEqual(signalKPosition({value:{latitude:5,longitude:-5},timestamp:stamp(epoch)}),{lat:5,lon:-5,timestamp:stamp(epoch)});
  assert.equal(signalKPosition({lat:5,lon:-5}),null);
  assert.equal(signalKPosition({lat:"5",lon:0,timestamp:stamp(epoch)}),null);
  assert.equal(signalKPosition({lat:91,lon:0,timestamp:stamp(epoch)}),null);
  assert.equal(signalKPosition({lat:0,lon:0,timestamp:"bad"}),null);
});

test("construction and disabled mode cannot initiate native collection",async()=>{
  const h=harness({enabled:false});
  assert.equal(h.calls.length,0);
  assert.equal((await h.service.start()).running,false);
  await h.service.tick({force:true});
  assert.equal(h.calls.length,0);
});

test("start collects only current selected scope; hourly refresh does not duplicate each tick",async()=>{
  const h=harness();
  await h.service.start();
  assert.deepEqual(h.calls,[["1"]]);
  h.advance(hour-1);h.fix();
  await h.service.tick();
  assert.equal(h.calls.length,1);
  h.advance(1);h.fix();
  await h.service.tick();
  assert.deepEqual(h.calls,[["1"],["1"]]);
  assert.equal(h.service.snapshot().entries.length,1);
});

test("new METAREA is collected immediately while former region is retained for 30 minutes",async()=>{
  const h=harness();
  await h.service.start();
  h.advance(minute);h.fix(5,5);
  await h.service.tick();
  assert.deepEqual(h.calls,[["1"],["2"]]);
  assert.deepEqual(h.service.status().selection.selectedPageIds,["1","2"]);
  h.advance(30*minute);h.fix(5,5);
  await h.service.tick();
  assert.deepEqual(h.service.status().selection.selectedPageIds,["2"]);
  assert.equal(h.service.snapshot().entries.length,2);
});

test("stale GPS preserves last collection scope but never marks a stale position local",async()=>{
  const h=harness();
  await h.service.start();
  h.advance(6*minute);
  await h.service.tick();
  assert.equal(h.service.status().selection.status,"stale");
  assert.deepEqual(h.service.status().selection.selectedPageIds,["1"]);
  assert.equal(h.service.select().statusCode,503);
  assert.equal(h.service.snapshot().entries.length,1);
});

test("GPS unavailable at startup does not fetch arbitrary METAREAs",async()=>{
  const h=harness();
  h.position(null);
  await h.service.start();
  assert.equal(h.calls.length,0);
  assert.equal(h.service.status().selection.status,"unavailable");
  h.fix(5,5);
  await h.service.tick();
  assert.deepEqual(h.calls,[["2"]]);
});

test("no timestamp, future timestamp and out-of-order fix cannot drive scope",async()=>{
  const h=harness();
  await h.service.start();
  h.advance(minute);
  for(const p of [{lat:5,lon:5},{lat:5,lon:5,timestamp:stamp(h.now()+minute)},{lat:5,lon:5,timestamp:stamp(epoch-1)}]){
    h.position(p);await h.service.tick();
    assert.equal(h.service.status().selection.status,"stale");
    assert.deepEqual(h.service.status().selection.selectedPageIds,["1"]);
  }
  assert.equal(h.calls.length,1);
});

test("offline startup evaluates scope, retains seed cache and fetches only after connectivity returns",async()=>{
  const h=harness({initialEntries:[entry("1",epoch)]});
  h.online(false);
  await h.service.start();
  assert.equal(h.calls.length,0);
  assert.deepEqual(h.service.status().selection.selectedPageIds,["1"]);
  assert.equal(h.service.snapshot().entries.length,1);
  assert.equal(parseLocalNavtex(h.service.select().payload).entries.length,1);
  h.online(true);
  await h.service.tick();
  assert.deepEqual(h.calls,[["1"]]);
});

test("split VIII manual scope works without a catalogue or GPS and does not expand explicit 8N",async()=>{
  const h=harness({metareaCatalogue:undefined,resolverOptions:{manualMetareas:["8N"]}});
  h.position(null);
  await h.service.start();
  assert.deepEqual(h.calls,[["8N"]]);
  assert.equal(h.service.status().selection.status,"manual");
  assert.equal(h.service.select({query:{mode:"metarea",area:"8"}}).statusCode,200);
  assert.equal(h.service.select().statusCode,503);
});

test("partial failures retry only failed METAREA pages after five minutes",async()=>{
  let t=epoch,calls=[];
  const h=harness({resolverOptions:{manualMetareas:[1,2]},collect:async ids=>{
    calls.push([...ids]);
    const r=result(ids,t);
    if(calls.length===1) r.failures.push({pageId:"2",stage:"download",error:"HTTP 503"});
    return r;
  }});
  await h.service.start();
  assert.equal(h.service.status().pages.find(p=>p.pageId==="2").status,"partial");
  assert.equal(h.service.snapshot().entries.length,2);
  h.advance(5*minute-1);t=h.now();await h.service.tick();
  assert.equal(calls.length,1);
  h.advance(1);t=h.now();await h.service.tick();
  assert.deepEqual(calls,[["1","2"],["2"]]);
  assert.equal(h.service.status().pages.find(p=>p.pageId==="2").status,"ok");
});

test("thrown collection failure preserves existing entries and backs off",async()=>{
  let calls=0;
  const h=harness({initialEntries:[entry("1")],collect:async()=>{calls++;throw new Error("offline");}});
  await h.service.start();
  assert.equal(h.service.status().lastError,"offline");
  assert.equal(h.service.snapshot().entries.length,1);
  h.advance(minute);h.fix();await h.service.tick();
  assert.equal(calls,1);
  h.advance(4*minute);h.fix();await h.service.tick();
  assert.equal(calls,2);
});

test("missing page and no complete products are treated as failed, not successful empty collection",async()=>{
  const h=harness({collect:async()=>({pages:[],entries:[],failures:[],diagnostics:[]})});
  await h.service.start();
  const status=h.service.status();
  assert.equal(status.pages[0].status,"failed");
  assert.equal(status.lastCycle.failureCount,1);
});

test("a single outstanding collection prevents overlapping ticks; movement queues new scope for next tick",async()=>{
  let release,calls=[];
  const h=harness({collect:async ids=>{
    calls.push([...ids]);
    if(calls.length===1) await new Promise(resolve=>{release=resolve;});
    return result(ids,h.now());
  }});
  const first=h.service.start();
  await Promise.resolve();
  h.advance(minute);h.fix(5,5);
  const second=h.service.tick();
  assert.deepEqual(calls,[["1"]]);
  assert.deepEqual(h.service.status().selection.selectedPageIds,["1","2"]);
  release();await first;await second;
  await h.service.tick();
  assert.deepEqual(calls,[["1"],["2"]]);
});

test("connectivity loss aborts the outstanding cycle and preserves previously cached entries",async()=>{
  let receivedSignal,release;
  const h=harness({initialEntries:[entry("1")],collect:async(ids,{signal})=>{
    receivedSignal=signal;
    await new Promise(resolve=>{release=resolve;});
    return result(ids,h.now());
  }});
  const pending=h.service.start();
  await Promise.resolve();
  h.online(false);await h.service.tick();
  assert.equal(receivedSignal.aborted,true);
  release();await pending;
  assert.equal(h.service.snapshot().entries.length,1);
  assert.equal(h.service.status().pages[0].status,"cancelled");
});

test("stop aborts pending requests, ignores late response and allows restart after settling",async()=>{
  let release,signal;
  let calls=0;
  const h=harness({collect:async(ids,options)=>{
    calls++;signal=options.signal;
    if(calls===1) await new Promise(resolve=>{release=resolve;});
    return result(ids,h.now());
  }});
  const pending=h.service.start();await Promise.resolve();
  const stopped=h.service.stop();
  assert.equal(signal.aborted,true);
  release();await stopped;await pending;
  assert.equal(h.service.snapshot().entries.length,0);
  await h.service.tick();
  assert.equal(calls,1);
  await h.service.start();
  assert.equal(calls,2);
  assert.equal(h.service.snapshot().entries.length,1);
});

test("stop before dispatch does not call the collector",async()=>{
  const h=harness();
  const started=h.service.start();
  await h.service.stop();await started;
  assert.equal(h.calls.length,0);
});

test("force refresh still honors offline and single-flight gates",async()=>{
  const h=harness();
  await h.service.start();
  await h.service.tick({force:true});
  assert.equal(h.calls.length,2);
  h.online(false);await h.service.tick({force:true});
  assert.equal(h.calls.length,2);
});

test("merge retains latest issue, preserves first-seen time and refreshes identical issue",()=>{
  const old=entry("1",epoch);
  const newer=entry("1",epoch+minute,{publicationId:"124",text:"FQXX01 TEST 231000\nNEW",extractedText:"FQXX01 TEST 231000\nNEW"});
  const late=entry("1",epoch+2*minute);
  assert.deepEqual(mergeEntries([newer],[late]),[newer]);
  const [same]=mergeEntries([old],[{...old,lastCheckedAt:stamp(epoch+minute),firstSeenAt:stamp(epoch+minute)}]);
  assert.equal(same.firstSeenAt,old.firstSeenAt);
  assert.equal(same.lastCheckedAt,stamp(epoch+minute));
  assert.deepEqual(mergeEntries([old],[newer]),[newer]);
});

test("cache keeps VIII issuing pages distinct and rejects ambiguous VIII records",()=>{
  const records=mergeEntries([],[entry("8N"),entry("8S"),entry("8")]);
  assert.deepEqual(records.map(e=>e.pageId),["8N","8S"]);
});

test("collector cannot insert records from unrequested scope or future retrieval timestamps",async()=>{
  const h=harness({collect:async ids=>{
    const r=result(ids,epoch);
    r.entries.push(entry("2"),entry("1",epoch+minute,{product:"FUTURE"}));
    return r;
  }});
  await h.service.start();
  assert.deepEqual(h.service.snapshot().entries.map(e=>[e.pageId,e.product]),[["1","FQXX01_TEST"]]);
});

test("local selector reads native cache and cannot use caller-supplied fabricated GPS",async()=>{
  const h=harness();
  await h.service.start();
  const response=h.service.select();
  assert.equal(response.statusCode,200);
  const parsed=parseLocalNavtex(response.payload);
  assert.equal(parsed.entries.length,1);
  assert.equal(parsed.radiusNm,100);
  assert.equal(h.service.select({query:{position:"signalk",lat:"5",lon:"5"}}).statusCode,400);
  const snap=h.service.snapshot();
  snap.entries[0].text="corrupted";
  assert.notEqual(h.service.snapshot().entries[0].text,"corrupted");
});

test("provider exceptions fail safely without fetching",async()=>{
  const h=harness({isOnline:()=>{throw new Error("no state");},getPosition:()=>{throw new Error("no fix");}});
  await h.service.start();
  assert.equal(h.calls.length,0);
  assert.equal(h.service.status().providerErrors.length,2);
});

test("optional owned scheduler is stopped cleanly",async()=>{
  const h=harness({ownTimer:true,tickIntervalMs:10});
  await h.service.start();
  await h.service.stop();
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(h.calls.length,1);
  assert.equal(h.service.status().running,false);
});

test("invalid service configuration is rejected before collection",()=>{
  assert.throws(()=>harness({metareaCatalogue:undefined}),/catalogue/);
  assert.throws(()=>harness({retryIntervalMs:0}),/interval/);
  assert.throws(()=>harness({radiusNm:-1}),/radius/);
});

const dataset=process.env.NAVTEX_METAREA_TEST_FILE;
test("service uses real global catalogue to follow simulated yacht across worldwide positions",{skip:!dataset},async()=>{
  const h=harness({metareaCatalogue:loadCatalogue(dataset)});
  h.fix(37.1086,-8.6742);
  await h.service.start();
  assert.ok(h.service.status().selection.primaryPageIds.includes("2"));
  h.advance(hour);h.fix(-36,175);await h.service.tick();
  assert.ok(h.service.status().selection.primaryPageIds.includes("14"));
  h.advance(hour);h.fix(20,-155);await h.service.tick();
  assert.ok(h.service.status().selection.primaryPageIds.includes("12"));
  assert.ok(h.calls.flat().includes("14"));
  assert.ok(h.calls.flat().includes("12"));
});

test("native end-to-end pipeline discovers, downloads, parses and selects through the real source adapter",async()=>{
  const base="https://wwmiws.wmo.int/index.php/metareas/";
  const calls=[];
  const h=harness({collect:undefined,collectionOptions:{requestIntervalMs:0,fetchImpl:async url=>{
    calls.push(url);
    if(url===base+"affiche/1")return new Response('<a class="bullnavtex" href="javascript:ouvre_popup(\''+base+'bulletin/FQXX01_TEST/123\')">LOCAL FORECAST</a>');
    if(url===base+"bulletin_download/FQXX01_TEST/123")return new Response("FQXX01 TEST 230900\nLOCAL SEA:\nNE 5.");
    throw new Error("Unexpected URL "+url);
  }}});
  await h.service.start();
  assert.deepEqual(calls,[base+"affiche/1",base+"bulletin_download/FQXX01_TEST/123"]);
  assert.equal(h.service.snapshot().entries[0].kind,"NAVTEX");
  const parsed=parseLocalNavtex(h.service.select().payload);
  assert.equal(parsed.entries.length,1);
  assert.match(parsed.entries[0].forecastBlocks[0].text,/NE 5/);
});

test("expired cached retrieval remains inspectable but never appears as fresh local forecast",async()=>{
  const h=harness({initialEntries:[entry("1",epoch-25*hour)]});
  h.online(false);
  await h.service.start();
  assert.equal(h.service.snapshot().entries.length,1);
  assert.equal(parseLocalNavtex(h.service.select().payload).entries.length,0);
});

// Reproduce the deployed NUC's worldwide scope/scheduling validation with a
// simulated clock and collector. No requests to the WWMIWS portal are made.
test("global catalogue schedules all 22 regions, retains prior scope then expires it, and fails closed on stale GPS",{skip:!dataset},async()=>{
  const locations=[
    ["North Sea",55.27,9.9,"1"],["Portugal",37.1086,-8.6742,"2"],
    ["Mediterranean",36,15,"3"],["Caribbean",18,-67,"4"],
    ["Brazil",-15,-35,"5"],["South Atlantic",-40,-30,"6"],
    ["South Africa",-35,18,"7"],["Arabian Sea",18.8,72.5,"8N"],
    ["Indian Ocean South",-20,57,"8S"],["Red Sea",20,38,"9"],
    ["Australia",-34,152,"10"],["Singapore",1.2,103.8,"11"],
    ["Hawaii",20,-155,"12"],["NW Pacific",50,160,"13"],
    ["New Zealand",-36,175,"14"],["Chile",-35,-80,"15"],
    ["Peru",-12,-80,"16"],["Arctic Alaska",71,-150,"17"],
    ["Arctic Canada",72,-90,"18"],["Svalbard",78,15,"19"],
    ["Arctic Russia West",78,70,"20"],["Arctic Russia East",78,150,"21"],
  ];
  const h=harness({metareaCatalogue:loadCatalogue(dataset),resolverOptions:{radiusNm:100}});
  let previous=null;
  h.fix(locations[0][1],locations[0][2]);
  await h.service.start();
  try {
    for(const [name,lat,lon,expected] of locations){
      h.advance(minute);h.fix(lat,lon);await h.service.tick();
      const transition=h.service.status().selection;
      assert.deepEqual(transition.primaryPageIds,[expected],name);
      if(previous){
        assert.ok(transition.selectedPageIds.includes(previous),name+": previous region retained");
        assert.equal(transition.retentionActive,true,name);
      }
      h.advance(31*minute);h.fix(lat,lon);await h.service.tick();
      const settled=h.service.status().selection;
      assert.deepEqual(settled.selectedPageIds,[expected],name+": after retention");
      assert.equal(settled.retentionActive,false,name);
      previous=expected;
    }
    assert.deepEqual(new Set(h.calls.flat()),new Set(locations.map(row=>row[3])));
    h.advance(6*minute);await h.service.tick();
    const stale=h.service.status().selection;
    assert.equal(stale.gpsStatus,"stale");
    assert.deepEqual(stale.selectedPageIds,["21"]);
    assert.equal(h.service.select().statusCode,503);
  } finally {await h.service.stop();}
});
