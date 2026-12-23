// Passage Briefing adapter: configuration, on-disk snapshot and lifecycle.
// The server supplies its existing GPS/connectivity providers and scheduler.
const { join, isAbsolute, dirname }=require("node:path");
const { mkdir, readFile }=require("node:fs/promises");
const { readFileAtomic, writeFileAtomic }=require("./fs-atomic");
const { loadCatalogue }=require("./navtex-metarea");
const { createNavtexService }=require("./navtex-service");
const { localNavtexJsonUrl, parseLocalNavtex }=require("./navtex-local");

const SETTINGS=Object.freeze({
  navtex_mode:"external",
  navtex_legacy_flow_disabled:false,
  navtex_metarea_file:"metarea-global.geojson",
  navtex_coverage_file:"",
  navtex_manual_metareas:"",
  navtex_collection_radius_nm:100,
  navtex_local_radius_nm:100,
  navtex_poll_minutes:60,
  navtex_retry_minutes:5,
  navtex_strict:false,
});

const SCHEMA={
  navtex_mode:{type:"string",title:"Local NAVTEX collection",enum:["external","native"],default:SETTINGS.navtex_mode,description:"External preserves configured feeds. Native uses Passage Briefing's own GPS-driven collector."},
  navtex_legacy_flow_disabled:{type:"boolean",title:"Legacy NAVTEX polling stopped",default:false,description:"Required for native mode. Disable the independent Node-RED NAVTEX collector before confirming; the plugin cannot disable it for you."},
  navtex_metarea_file:{type:"string",title:"Global METAREA GeoJSON file",default:SETTINGS.navtex_metarea_file,description:"Absolute server path or relative to the Passage Briefing data directory."},
  navtex_coverage_file:{type:"string",title:"Local forecast area GeoJSON file (optional)",default:"",description:"Separate provider-specific named-area catalogue; absolute path or relative to the plugin data directory."},
  navtex_manual_metareas:{type:"string",title:"Manual METAREA override (optional)",default:"",description:"Blank selects by GPS. Comma-separated METAREA IDs, e.g. 2,3 or 8N."},
  navtex_collection_radius_nm:{type:"number",title:"METAREA proximity radius (NM)",minimum:0,maximum:2700,default:100},
  navtex_local_radius_nm:{type:"number",title:"Local forecast selection radius (NM)",minimum:1,maximum:2700,default:100},
  navtex_poll_minutes:{type:"integer",title:"NAVTEX collection interval (minutes)",minimum:1,maximum:1440,default:60},
  navtex_retry_minutes:{type:"integer",title:"NAVTEX retry interval (minutes)",minimum:1,maximum:1440,default:5},
  navtex_strict:{type:"boolean",title:"Require non-approximate forecast coverage",default:false},
};
const wantsNative=config=>config.navtex_mode==="native";
const nativeSelected=config=>wantsNative(config)&&config.navtex_legacy_flow_disabled===true;
// Other external marine sources, UKHO and spool inputs are intentionally
// independent. Do not fetch a second local NAVTEX feed in native mode.
function effectiveBulletinUrls(config,urls) {
  return nativeSelected(config)?urls.filter(url=>!localNavtexJsonUrl(url)):urls;
}
function filePath(dataDir,value) {
  if(typeof value!=="string"||!value.trim())throw new Error("Missing NAVTEX dataset path");
  return isAbsolute(value)?value:join(dataDir,value);
}
function optionsFor(config) {
  const c={...SETTINGS,...config};
  for(const key of ["navtex_collection_radius_nm","navtex_local_radius_nm","navtex_poll_minutes","navtex_retry_minutes"]) {
    const value=c[key],schema=SCHEMA[key];
    if(!Number.isFinite(value)||value<schema.minimum||value>schema.maximum||(schema.type==="integer"&&!Number.isInteger(value)))throw new Error("Invalid NAVTEX setting: "+key);
  }
  if(typeof c.navtex_manual_metareas!=="string")throw new Error("Invalid manual METAREA setting");
  const manual=c.navtex_manual_metareas.trim()?c.navtex_manual_metareas.split(",").map(s=>s.trim()):undefined;
  return {c,manual};
}

function createNavtexIntegration({config={},dataDir,getPosition,isOnline,onStatus=()=>{},onChange=()=>{},collect,collectionOptions,now=Date.now}={}) {
  const requested=wantsNative(config), selected=nativeSelected(config);
  const cachePath=join(dataDir,"weather","navtex-native.json");
  let service=null,state=requested?(selected?"starting":"configuration-error"):"external";
  let error=requested&&!selected?"Disable the legacy NAVTEX flow and confirm collection ownership before enabling native mode.":null;
  let cacheError=null,publicationError=null,cacheWriteBlocked=false,stopped=false,init=null;
  let pendingTick=null,wrappedTick=null;
  let saved=null,pendingWrite=null,dirty=false,seenCycle=null,reported=null,reportedChange=null;
  function status() {
    return {mode:requested?"native":"external",selected,state,error,cacheError,publicationError,cacheWriteBlocked,
      service:service?.status()??null};
  }
  function report() {
    if(stopped)return;
    const value=status(),s=value.service;
    const key=JSON.stringify([value.state,value.error,value.cacheError,value.publicationError,s?.online,s?.selection?.status,s?.selection?.selectedPageIds,s?.lastCycle?.completedAt,s?.lastError]);
    if(key===reported)return;
    reported=key;
    onStatus(value);
  }
  async function loadSnapshot() {
    try {
      const raw=await readFileAtomic(cachePath);
      const data=JSON.parse(raw);
      if(data?.version!==1||!Array.isArray(data.entries)||!Array.isArray(data.pages))throw new Error("Unsupported or damaged native NAVTEX snapshot");
      saved=JSON.stringify({version:1,entries:data.entries,pages:data.pages});
      return data;
    } catch (e) {
      if(e.code!=="ENOENT"){
        cacheError=String(e?.message??e);
        // Keep unreadable/corrupt originals intact; continue in memory.
        cacheWriteBlocked=true;
      }
      return {entries:[],pages:[]};
    }
  }
  async function persist() {
    if(!service||cacheWriteBlocked||!dirty)return;
    if(pendingWrite)return pendingWrite;
    const snapshot=JSON.stringify({version:1,...service.snapshot()});
    if(snapshot===saved){dirty=false;return;}
    // New mutations during a write set dirty again and the next tick retries.
    dirty=false;
    pendingWrite=(async()=>{
      try {
        await mkdir(dirname(cachePath),{recursive:true});
        await writeFileAtomic(cachePath,snapshot);
        saved=snapshot;cacheError=null;
      } catch(e) {dirty=true;cacheError=String(e?.message??e);}
      finally {pendingWrite=null;}
    })();
    await pendingWrite;
  }
  async function afterTick(s) {
    if(stopped)return status();
    const cycle=s.lastCycle;
    const key=cycle?JSON.stringify(cycle):null;
    if(key!==null&&key!==seenCycle){seenCycle=key;dirty=true;}
    await persist();
    if(stopped)return status();
    report();
    if(key!==null&&key!==reportedChange){
      reportedChange=key;
      // The application refilters/publishes from the native snapshot.
      try {await onChange(status());publicationError=null;}
      catch(e){publicationError=String(e?.message??e);}
      report();
    }
    return status();
  }
  async function initialize() {
    if(!selected||stopped){report();return status();}
    try {
      const {c,manual}=optionsFor(config);
      const metareaCatalogue=manual?undefined:loadCatalogue(filePath(dataDir,c.navtex_metarea_file));
      const forecastCoverage=c.navtex_coverage_file.trim()?JSON.parse(await readFile(filePath(dataDir,c.navtex_coverage_file),"utf8")):undefined;
      const snapshot=await loadSnapshot();
      if(stopped)return status();
      service=createNavtexService({enabled:true,getPosition,isOnline,metareaCatalogue,forecastCoverage,
        resolverOptions:{radiusNm:c.navtex_collection_radius_nm,...(manual?{manualMetareas:manual}:{})},
        radiusNm:c.navtex_local_radius_nm,pollIntervalMs:c.navtex_poll_minutes*60000,retryIntervalMs:c.navtex_retry_minutes*60000,
        initialEntries:snapshot.entries,initialPages:snapshot.pages,collect,collectionOptions,now});
      state="ready";report();
      return await handleTick(service.start());
    } catch(e) {
      if(!stopped){state="configuration-error";error=String(e?.message??e);report();}
      return status();
    }
  }
  function start() {
    if(!init)init=initialize();
    return init;
  }
  function handleTick(raw) {
    // All GPS ticks during an outstanding collection share its completion,
    // instead of scheduling thousands of redundant cache/publication tasks.
    if(raw===pendingTick)return wrappedTick;
    pendingTick=raw;
    wrappedTick=raw.then(afterTick).finally(()=>{
      if(pendingTick===raw){pendingTick=null;wrappedTick=null;}
    });
    return wrappedTick;
  }
  function tick(options) {
    if(stopped||!service)return Promise.resolve(status());
    return handleTick(service.tick(options));
  }
  async function stop() {
    stopped=true;
    state="stopped";
    // Abort before awaiting initialization, which may be waiting on start's
    // initial collection. No late result can mutate an obsolete service.
    if(service)await service.stop();
    if(init)await init;
    if(pendingWrite)await pendingWrite;
    // Flush successful completed data if a prior write failed.
    if(service?.status().lastCycle)dirty=true;
    if(dirty)await persist();
    return status();
  }
  function select({query={},format="json"}={}) {
    if(!service||state!=="ready")return {statusCode:503,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"},payload:JSON.stringify({error:error??"Native NAVTEX is not available",state})};
    return service.select({query:{strict:config.navtex_strict??false,...query},format});
  }
  function localEntry() {
    const response=select();
    if(response.statusCode!==200)return null;
    const parsed=parseLocalNavtex(response.payload);
    // Retrieval timestamp must be the actual most recent selected message,
    // never the time a user opened Conditions Here.
    const selectedTimes=parsed.entries.map(e=>Date.parse(e.lastCheckedAt)).filter(Number.isFinite);
    // Diagnostic-only local feed: use actual unresolved/excluded retrieval
    // times, not the current clock. No selected forecasts are invented.
    const diagnosticTimes=[...(parsed.coverage?.unresolvedRetrievals??[]),
      ...(parsed.coverage?.excludedRetrievals??[])].map(t=>Date.parse(t)).filter(Number.isFinite);
    const latest=Math.max(...(selectedTimes.length?selectedTimes:diagnosticTimes));
    if(!Number.isFinite(latest))return null;
    return {url:"native:wwmiws",source:"wwmiws-native",format:"navtex-local-json",fetchedAt:new Date(latest).toISOString(),text:JSON.stringify(parsed)};
  }
  return {start,tick,stop,status,select,localEntry};
}

module.exports={SETTINGS,SCHEMA,wantsNative,nativeSelected,effectiveBulletinUrls,createNavtexIntegration};
