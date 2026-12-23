const test=require("node:test");
const assert=require("node:assert/strict");
const flow=require("../doc/navtex-metarea-i-ii-iii-embedded.flow.json");
const {areaJobs,discoverBulletins,collectNavtex}=require("../plugin/navtex-source");
const {extractBulletins,normalizeBulletin,toBulletinEntry}=require("../plugin/navtex-parser");
const BASE="https://wwmiws.wmo.int/index.php/metareas/";
const NOW=Date.parse("2026-12-23T12:00:00Z");
const link=(product,id,kind="EGC",title="HIGH SEAS FORECAST")=>
  `<a class="${kind==="NAVTEX"?"bullnavtex":"bullegc"}" href="javascript:ouvre_popup('${BASE}bulletin/${product}/${id}')">${title}</a>`;
const text=(product="FQPS01 NFFN",body="HIGH SEAS FORECAST\nNE WINDS 5 OR 6.")=>product+" 230900\n"+body;
const configure=options=>({requestIntervalMs:0,now:()=>NOW,...options});
const coverage={features:[{properties:{area:14,name:"COLVILLE",aliases:["COLVILLE SEA"]}}]};

function legacy(initial={}) {
  const values=new Map(Object.entries(initial));
  const warnings=[];
  const context={get:key=>values.get(key),set:(key,value)=>values.set(key,value)};
  const node={error:e=>warnings.push(e),warn:e=>warnings.push(e),status(){}};
  return {values,warnings,run:(id,msg)=>new Function("msg","flow","node",flow.find(n=>n.id===id).func)(msg,context,node)};
}

test("explicit global selection preserves VIII-N/S and de-duplicates WMO pages",()=>{
  assert.deepEqual(areaJobs(["XIV","8N","8S",14,8]).map(j=>[j.area,j.pageId]),[[14,"14"],[8,"8N"],[8,"8S"]]);
  for(const scope of [undefined,[],["all"],[0],[22],["2-1"]]) assert.throws(()=>areaJobs(scope));
  assert.equal(areaJobs(["XXI"])[0].url,BASE+"affiche/21");
});

test("discovery is equivalent to legacy for portal links and source metadata",()=>{
  const page=areaJobs(["8N"])[0];
  const html=link("FQXX01_TEST",123,"EGC","FORECAST &amp; WARNING")+link("FQXX02_TEST",124,"NAVTEX","<b>COASTAL</b>")+link("FQXX01_TEST",123);
  const old=legacy().run("97481f7cc9c7b906",{...page,statusCode:200,payload:html})[0];
  assert.deepEqual(discoverBulletins(html,page),old);
});

test("NAVTEX-only mode excludes EGC and duplicate URLs",()=>{
  const page=areaJobs(["2"],{navtexOnly:true})[0];
  const html=link("FQXX01_TEST",123)+link("FQXX02_TEST",124,"NAVTEX")+link("FQXX02_TEST",124,"NAVTEX");
  const jobs=discoverBulletins(html,page);
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].kind,"NAVTEX");
});

test("discovery rejects arbitrary hosts, wrong schemes, malformed paths and commented/script links",()=>{
  const page=areaJobs(["2"])[0];
  const legit=link("FQXX01_TEST",123);
  const malicious=[
    legit.replace("wwmiws.wmo.int","wwmiws.wmo.int.evil.test"),
    legit.replace("https:","http:"),
    legit.replace("wwmiws.wmo.int","wwmiws.wmo.int@evil.test"),
    legit.replace("/123","/123?x=1"),
    legit.replace("/metareas/","/other/"),
    "<!--"+legit+"-->",
    "<script>"+legit+"</script>",
  ].join("");
  assert.throws(()=>discoverBulletins(malicious,page),/No bulletin links/);
  assert.deepEqual(discoverBulletins(malicious+legit,page).map(j=>j.product),["FQXX01_TEST"]);
});

test("discovery supports single-quoted href with encoded popup quotes",()=>{
  const html=`<a href='javascript:ouvre_popup(&quot;${BASE}bulletin/FQXX01_TEST/123&quot;)' class='bullnavtex'>COASTAL &#38; WARNINGS</a>`;
  const jobs=discoverBulletins(html,areaJobs(["21"])[0]);
  assert.equal(jobs[0].title,"COASTAL & WARNINGS");
  assert.equal(jobs[0].kind,"NAVTEX");
});

test("discovery fails explicitly on missing links or excessive products",()=>{
  const page=areaJobs(["2"])[0];
  assert.throws(()=>discoverBulletins("<html>Portal temporarily unavailable</html>",page),/No bulletin links/);
  assert.throws(()=>discoverBulletins(link("FQXX01_TEST",123)+link("FQXX02_TEST",124),page,{maxProductsPerPage:1}),/product limit/);
});

test("native extraction, normalization and entry fields match legacy flow",()=>{
  const r=legacy({navtexCoverage:coverage});
  const raw="\uFEFF"+text("FQPS01 NFFN","HIGH SEAS FORECAST\r\nCOLVILLE SEA:\r\nNE 4 TO 5.\r\nGENERAL SYNOPSIS\r\nLOW TO THE EAST.");
  const job=discoverBulletins(link("FQPS01_NFFN",123),areaJobs(["14"])[0])[0];
  const [oldMessages]=r.run("5028b47ee6c30769",{...job,statusCode:200,payload:raw});
  const oldNormalized=r.run("a97c4d020928c0dc",oldMessages[0]);
  const oldEntry=r.run("7a80b401f218f0c9",oldNormalized).payload;
  const {messages,diagnostics}=extractBulletins(raw,job);
  assert.deepEqual(diagnostics,[]);
  const normalized=normalizeBulletin(messages[0],coverage);
  const entry=toBulletinEntry(normalized,NOW);
  assert.deepEqual(entry,{...oldEntry,firstSeenAt:new Date(NOW).toISOString(),lastCheckedAt:new Date(NOW).toISOString()});
  assert.match(entry.text,/\n\nCOLVILLE SEA: NE 4 TO 5\.\n\nGENERAL SYNOPSIS/);
});

test("HTML bulletinsets preserve all accepted products and exclude prefix/footer fragments",()=>{
  const raw="<html><head>noise</head><body><p>UNASSIGNED</p><h1>METAREA XXI bulletinset</h1>"+
    "<p>FQRA01 RUMS 230900</p><p>ICE EDGE &amp; SEA STATE.</p><hr>"+
    "<p>FQRA02 RUMS 230900</p><p>HIGH SEAS FORECAST</p><p>WIND 4</p>"+
    "<div class='container'>FOOTER</div></body></html>";
  const native=extractBulletins(raw,{publicationId:"123"});
  const [old,oldDiagnostics]=legacy().run("5028b47ee6c30769",{payload:raw,publicationId:"123"});
  assert.equal(native.messages.length,2);
  assert.deepEqual(native.messages.map(m=>[m.area,m.product,m.payload,m.publicationId]),old.map(m=>[m.area,m.product,m.payload,m.publicationId]));
  assert.deepEqual(native.diagnostics,oldDiagnostics.map(d=>d.payload));
  assert.ok(native.messages.every(m=>m.pageId==="21" && m.publicationId===""));
  assert.doesNotMatch(native.messages[1].payload,/FOOTER/);
});

test("empty WWMIWS envelope heading is skipped in favor of issuer heading",()=>{
  const raw="FQPS01 NFFN 230901\nFQPS01 NFFN 230900\nHIGH SEAS FORECAST\nWIND 5.";
  const result=extractBulletins(raw,{area:14,pageId:"14",publicationId:"123"});
  assert.equal(result.messages.length,1);
  assert.match(result.messages[0].payload,/^FQPS01 NFFN 230900/);
  assert.equal(result.messages[0].publicationId,"123");
});

test("known collection scope prevails over prose or embedded METAREA and VIII manual split is recognized",()=>{
  const raw=text("FQPS01 NFFN","HIGH SEAS FORECAST\nSEE METAREA II FOR OTHER WATERS.");
  assert.equal(extractBulletins(raw,{area:14,pageId:"14"}).messages[0].area,14);
  assert.equal(extractBulletins("<h1>METAREA VIII (S) bulletinset</h1><p>FQXX01 TEST 230900</p><p>FORECAST</p>").messages[0].pageId,"8S");
  assert.throws(()=>extractBulletins(raw,{area:14,pageId:"8N"}),/conflicting/);
});

test("malformed, incomplete or unavailable bulletins produce diagnostics, not entries",()=>{
  for(const raw of ["<html>Login</html>","FQPS01 NFFN 230900","FQPS01 NFFN 230900\nNOT AVAILABLE","Unassigned winds 5"]) {
    const r=extractBulletins(raw,{area:14});
    assert.equal(r.messages.length,0);
    assert.ok(r.diagnostics.length);
  }
  assert.throws(()=>extractBulletins({},{}),/Expected text/);
});

test("plain bulletin with no source area is not silently assigned to an area",()=>{
  const r=extractBulletins(text());
  assert.equal(r.messages.length,0);
  assert.match(r.diagnostics[0].reason,/Missing area/);
});

test("collector requests explicit WMO pages, retains per-page attribution and returns cache-ready entries",async()=>{
  const calls=[];
  const result=await collectNavtex(["8N","8S"],configure({fetchImpl:async(url,options)=>{
    calls.push(url);
    assert.equal(options.method,"GET");
    assert.equal(options.redirect,"error");
    assert.ok(options.signal instanceof AbortSignal);
    return new Response(url.includes("/affiche/")?link("FQXX01_TEST",123):text("FQXX01 TEST"));
  }}));
  assert.deepEqual(calls,[BASE+"affiche/8N",BASE+"bulletin_download/FQXX01_TEST/123",BASE+"affiche/8S",BASE+"bulletin_download/FQXX01_TEST/123"]);
  assert.deepEqual(result.entries.map(e=>[e.pageId,e.area,e.product]),[["8N",8,"FQXX01_TEST"],["8S",8,"FQXX01_TEST"]]);
  assert.equal(result.entries[0].lastCheckedAt,new Date(NOW).toISOString());
  assert.deepEqual(result.failures,[]);
  assert.equal(result.pages.length,2);
});

test("collector keeps successful downloads separate from discovery, HTTP and parse failures",async()=>{
  const result=await collectNavtex([1,2],configure({fetchImpl:async url=>{
    if(url.endsWith("/affiche/1")) return new Response("down",{status:503});
    if(url.endsWith("/affiche/2")) return new Response(link("FQXX01_TEST",1)+link("FQXX02_TEST",2)+link("FQXX03_TEST",3));
    if(url.endsWith("/1")) return new Response(text("FQXX01 TEST"));
    if(url.endsWith("/2")) return new Response("unavailable",{status:404});
    return new Response("<html>Login</html>");
  }}));
  assert.equal(result.entries.length,1);
  assert.deepEqual(result.failures.map(f=>[f.stage,f.pageId]),[["discovery","1"],["download","2"],["parse","2"]]);
  assert.equal(result.pages.length,1);
  assert.ok(result.diagnostics.length);
});

test("collector treats an unexpected 204 as failure and never emits a blank record",async()=>{
  const result=await collectNavtex([2],configure({fetchImpl:async()=>new Response(null,{status:204})}));
  assert.equal(result.entries.length,0);
  assert.match(result.failures[0].error,/HTTP 204/);
});

test("oversized page response is rejected by declared and actual body size",async()=>{
  for(const response of [
    new Response("abc",{headers:{"content-length":"999"}}),
    new Response("abc".repeat(50)),
  ]) {
    const r=await collectNavtex([2],configure({maxResponseBytes:10,fetchImpl:async()=>response}));
    assert.equal(r.entries.length,0);
    assert.match(r.failures[0].error,/size limit/);
  }
});

test("explicit abort cancels the collection instead of reporting a false success",async()=>{
  const controller=new AbortController();
  const calls=[];
  const pending=collectNavtex([1,2],configure({signal:controller.signal,fetchImpl:async url=>{
    calls.push(url);
    controller.abort();
    return new Response(link("FQXX01_TEST",1));
  }}));
  await assert.rejects(pending,{name:"AbortError"});
  assert.equal(calls.length,1);
});

test("invalid empty collection and invalid transport limits fail before network requests",async()=>{
  let called=false;
  const fetchImpl=async()=>{called=true;return new Response("");};
  await assert.rejects(collectNavtex([],configure({fetchImpl})),/scope/);
  await assert.rejects(collectNavtex([2],configure({fetchImpl,timeoutMs:0})),/Invalid/);
  await assert.rejects(collectNavtex([2],configure({fetchImpl,requestIntervalMs:-1})),/Invalid/);
  assert.equal(called,false);
});

test("network failure on one page does not stop another area's successful collection",async()=>{
  const result=await collectNavtex([2,14],configure({fetchImpl:async url=>{
    if(url.endsWith("/affiche/2")) throw new Error("offline");
    if(url.endsWith("/affiche/14")) return new Response(link("FQPS01_NFFN",123));
    return new Response(text());
  }}));
  assert.equal(result.entries[0].area,14);
  assert.equal(result.failures[0].error,"offline");
});

test("individual request timeout is diagnosed and collection continues",async()=>{
  const result=await collectNavtex([2,14],configure({timeoutMs:10,fetchImpl:async(url,{signal})=>{
    if(url.endsWith("/affiche/2")) return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>resolve(new Response("unexpected")),200);
      signal.addEventListener("abort",()=>{clearTimeout(timer);reject(signal.reason);},{once:true});
    });
    if(url.endsWith("/affiche/14")) return new Response(link("FQPS01_NFFN",123));
    return new Response(text());
  }}));
  assert.equal(result.entries.length,1);
  assert.equal(result.failures[0].pageId,"2");
  assert.match(result.failures[0].error,/timeout/i);
});

test("collector dispatches one request at a time with configurable inter-request pacing",async()=>{
  let active=0,maximum=0;
  const calls=[];
  await collectNavtex([14],configure({requestIntervalMs:20,fetchImpl:async url=>{
    calls.push(performance.now());
    maximum=Math.max(maximum,++active);
    await new Promise(resolve=>setTimeout(resolve,2));
    active--;
    return new Response(url.includes("/affiche/")?link("FQPS01_NFFN",1)+link("FQPS02_NFFN",2):text());
  }}));
  assert.equal(maximum,1);
  assert.equal(calls.length,3);
  assert.ok(calls[1]-calls[0]>=15);
  assert.ok(calls[2]-calls[1]>=15);
});

// Current (2026-12-23) METAREA II HTML shape observed on the vessel server.
// Use captured product identifiers and the multiline anchor structure;
// no live network calls or weather-content dependencies in regression tests.
const liveArea2Products=[
  ["WONT50_LFPW","20261223090228596310","EGC"],
  ["FQNT50_LFPW","20261223090303684833","EGC"],
  ["FQNT51_LFPW","20261223090319769073","NAVTEX"],
  ["WWPO60_LPMG","20261222163554383333","NAVTEX"],
  ["WWMD60_LPMG","20261222163554265331","NAVTEX"],
  ["WWAZ60_LPMG","20261222171923137405","NAVTEX"],
  ["FQNT71_LEMM","20261223075714747717","NAVTEX"],
  ["FQMQ72_LEMM","20261223074844216073","NAVTEX"],
  ["FQNT72_LEMM","20261223075714824718","NAVTEX"],
];
const displayLink=(product,id,kind)=>`<a class="tool pure-u-1 bull bullnormal ${kind==="NAVTEX"?"bullnavtex":""}"
  href="javascript:ouvre_popup('${BASE}display/bulletin/${product}/${id}')" data-tip="Bulletin display in popup" >Forecast ${product}</a>`;

test("live METAREA II display paths discover all nine products and preserve download prefix",()=>{
  const html=liveArea2Products.map(args=>displayLink(...args)).join("\n");
  const page=areaJobs([2])[0];
  const jobs=discoverBulletins(html,page);
  assert.deepEqual(jobs.map(j=>[j.product,j.publicationId,j.kind]),liveArea2Products);
  assert.ok(jobs.every(j=>j.url===BASE+"display/bulletin_download/"+j.product+"/"+j.publicationId));
  assert.deepEqual(jobs,legacy().run("97481f7cc9c7b906",{...page,statusCode:200,payload:html})[0]);
  assert.equal(discoverBulletins(html,areaJobs([2],{navtexOnly:true})[0]).length,7);
});

test("old and current links deduplicate the same edition without relaxing path validation",()=>{
  const page=areaJobs([2])[0], current=displayLink("FQXX01_TEST",123,"EGC");
  const invalid=[
    current.replace("/display/","/anything/"),
    current.replace("/display/","/display/../"),
    current.replace("wwmiws.wmo.int","wwmiws.wmo.int.evil.test"),
    current.replace("/123","/123#fragment"),
    current.replace("/123","/123?query=1"),
  ].join("");
  assert.throws(()=>discoverBulletins(invalid,page),/No bulletin links/);
  const jobs=discoverBulletins(current+link("FQXX01_TEST",123)+invalid,page);
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].url,BASE+"display/bulletin_download/FQXX01_TEST/123");
});

test("native collector downloads current display-path products without redirect fallback",async()=>{
  const calls=[];
  const result=await collectNavtex([2],configure({fetchImpl:async(url,options)=>{
    calls.push(url);
    assert.equal(options.redirect,"error");
    if(url===BASE+"affiche/2") return new Response(displayLink("FQXX01_TEST",123,"NAVTEX"));
    assert.equal(url,BASE+"display/bulletin_download/FQXX01_TEST/123");
    return new Response(text("FQXX01 TEST"));
  }}));
  assert.deepEqual(calls,[BASE+"affiche/2",BASE+"display/bulletin_download/FQXX01_TEST/123"]);
  assert.deepEqual(result.failures,[]);
  assert.equal(result.entries.length,1);
  assert.equal(result.entries[0].pageId,"2");
});
