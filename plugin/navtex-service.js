// Native NAVTEX orchestration. The Signal K plugin owns the providers and
// calls tick() from its existing scheduler/position/connectivity events.
// Import and construction do not start collection or write to disk.
const { createResolver, DEFAULTS: RESOLVER_DEFAULTS, pageIds } = require("./navtex-metarea");
const { collectNavtex } = require("./navtex-source");
const { createCoverageCatalogue } = require("./navtex-coverage");
const { dedupeEditions, selectNavtex } = require("./navtex-selector");

const DEFAULTS = Object.freeze({
  pollIntervalMs: 60 * 60_000,
  retryIntervalMs: 5 * 60_000,
  tickIntervalMs: 60_000,
  radiusNm: 100,
});

function signalKPosition(raw) {
  const value = raw?.value ?? raw;
  const lat = value?.latitude ?? value?.lat;
  const lon = value?.longitude ?? value?.lon;
  const timestamp = raw?.timestamp ?? value?.timestamp;
  if (!Number.isFinite(lat) || Math.abs(lat)>90 || !Number.isFinite(lon) || Math.abs(lon)>180) return null;
  const time = typeof timestamp==="number" ? timestamp : typeof timestamp==="string" ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(time)) return null;
  try {
    return {lat,lon,timestamp:new Date(time).toISOString()};
  } catch {
    return null;
  }
}

function validEntry(entry) {
  if (!entry || !Number.isInteger(entry.area) || entry.area<1 || entry.area>21 ||
    typeof entry.product!=="string" || !entry.product.trim() ||
    typeof entry.text!=="string" || !entry.text.trim() ||
    ![3,4].includes(entry.paragraphFormatVersion) ||
    !Number.isFinite(Date.parse(entry.lastCheckedAt))) return false;
  try {
    const ids=pageIds(entry.pageId ?? entry.area);
    return ids.every(id=>Number.parseInt(id,10)===entry.area) &&
      (entry.area!==8 || ids.length===1);
  } catch {
    return false;
  }
}
function recordKey(entry) {
  return String(entry.pageId ?? entry.area)+":"+entry.product;
}

// In-memory merge contract, independent of the later persistent store.
// Reject older issues and do not refresh their retrieval timestamps.
// Re-fetching the same edition refreshes lastCheckedAt while preserving
// firstSeenAt. Newer issues are selected using the existing issue-time logic.
function mergeEntries(previous, incoming) {
  const records = new Map(previous.filter(validEntry).map(entry=>[recordKey(entry),entry]));
  for (const entry of incoming) {
    if (!validEntry(entry)) continue;
    const key=recordKey(entry), old=records.get(key);
    if (!old) {
      records.set(key,entry);
      continue;
    }
    const identical=entry.text===old.text && String(entry.publicationId??"")===String(old.publicationId??"");
    const newer=dedupeEditions([old,entry])[0]===entry;
    if (!newer && !identical) continue;
    if (Date.parse(entry.lastCheckedAt)<Date.parse(old.lastCheckedAt)) continue;
    records.set(key,{...entry,firstSeenAt:entry.text===old.text ? old.firstSeenAt??old.lastCheckedAt : entry.firstSeenAt??entry.lastCheckedAt});
  }
  return [...records.values()];
}

function createNavtexService(options={}) {
  const {
    enabled=false,
    getPosition,
    isOnline,
    metareaCatalogue,
    forecastCoverage,
    resolverOptions={},
    collect=collectNavtex,
    collectionOptions={},
    initialEntries=[],
    initialPages=[],
    now=Date.now,
    ownTimer=false,
  }=options;
  const config={...DEFAULTS,...options};
  for (const k of ["pollIntervalMs","retryIntervalMs","tickIntervalMs"]) {
    if (!Number.isSafeInteger(config[k]) || config[k]<=0 || config[k]>2147483647) throw new Error("Invalid NAVTEX interval: "+k);
  }
  if (!Number.isFinite(config.radiusNm)||config.radiusNm<=0||config.radiusNm*1.852>5000) throw new Error("Invalid local forecast radius");
  if (typeof getPosition!=="function" || typeof isOnline!=="function" || typeof collect!=="function" || typeof now!=="function") throw new Error("NAVTEX requires GPS, connectivity, collector and clock providers");
  if (!metareaCatalogue && resolverOptions.manualMetareas===undefined) throw new Error("NAVTEX requires a global METAREA catalogue or explicit manual scope");
  if (!Array.isArray(initialEntries)||!Array.isArray(initialPages)) throw new Error("NAVTEX initialEntries and initialPages must be arrays");
  const resolver=createResolver(metareaCatalogue,resolverOptions);
  const catalogue=createCoverageCatalogue(forecastCoverage);
  const maxGpsAgeMs=resolverOptions.maxGpsAgeMs??RESOLVER_DEFAULTS.maxGpsAgeMs;
  let cache=mergeEntries([],structuredClone(initialEntries));
  let selection=null, livePosition=null, lastGpsTime=null, online=false;
  let running=false,timer=null,flight=null,lastCycle=null,lastError=null,providerErrors=[];
  const pageState=new Map(), pages=new Map();
  for (const p of initialPages) {
    if (!p || typeof p.pageId!=="string" || !Number.isFinite(Date.parse(p.lastSuccessAt))) continue;
    try {
      const ids=pageIds(p.pageId);
      if(ids.length===1 && ids[0]===p.pageId && Number.parseInt(p.pageId,10)===p.area) pages.set(p.pageId,structuredClone(p));
    } catch { /* Invalid persisted page; do not make a new collection scope. */ }
  }
  const status=()=>structuredClone({
    enabled:enabled===true,running,online,selection,position:livePosition,
    collecting:!!flight,collectingPageIds:flight?.ids??[],
    pages:[...pageState.values()],cachedPageCount:pages.size,cachedEntryCount:cache.length,
    lastCycle,lastError,providerErrors,
  });
  const snapshot=()=>structuredClone({entries:cache,pages:[...pages.values()]});
  function readProviders(t) {
    providerErrors=[];
    try {online=isOnline()===true;} catch (error) {
      online=false;providerErrors.push({provider:"connectivity",error:String(error?.message??error)});
    }
    let position=null;
    try {position=signalKPosition(getPosition());} catch (error) {
      providerErrors.push({provider:"position",error:String(error?.message??error)});
    }
    const stamp=position?Date.parse(position.timestamp):NaN;
    // Do not turn a future, repeated stale or out-of-order observation into
    // a newly received fix. Manual collection also uses this independent
    // GPS validity check for local radius filtering.
    if (!position || stamp>t || t-stamp>maxGpsAgeMs || (lastGpsTime!==null && stamp<lastGpsTime)) position=null;
    if (position) lastGpsTime=stamp;
    livePosition=position;
    selection=resolver.update(position,t);
  }
  function markCancelled(ids) {
    for (const id of ids) {
      const current=pageState.get(id);
      pageState.set(id,{...current,status:"cancelled",nextDueAt:now()});
    }
  }
  async function runCycle(task) {
    const {ids,controller,startedAt}=task;
    try {
      if (!running||controller.signal.aborted) {markCancelled(ids);return;}
      const result=await collect(ids,{
        ...collectionOptions,coverage:forecastCoverage,now,signal:controller.signal,
      });
      if (!running||controller.signal.aborted) {
        markCancelled(ids);return;
      }
      if (!result || !Array.isArray(result.entries)||!Array.isArray(result.pages)||!Array.isArray(result.failures)||!Array.isArray(result.diagnostics)) throw new Error("Invalid native collection result");
      const completedAt=now();
      const allowed=new Set(ids);
      const accepted=result.entries.filter(e=>validEntry(e)&&allowed.has(String(e.pageId??e.area))&&Date.parse(e.lastCheckedAt)<=completedAt);
      cache=mergeEntries(cache,structuredClone(accepted));
      for (const p of result.pages) if (p && allowed.has(p.pageId)) pages.set(p.pageId,structuredClone(p));
      const failures=result.failures.filter(f=>f&&allowed.has(f.pageId));
      for (const id of ids) {
        const current=pageState.get(id);
        const pageFailures=failures.filter(f=>f.pageId===id);
        const count=accepted.filter(e=>String(e.pageId??e.area)===id).length;
        if (!result.pages.some(p=>p?.pageId===id) || !count) {
          if (!pageFailures.length) pageFailures.push({pageId:id,stage:"collection",error:"No complete bulletin returned"});
        }
        const ok=pageFailures.length===0;
        pageState.set(id,{...current,status:ok?"ok":count?"partial":"failed",
          lastCompletedAt:completedAt,lastSuccessAt:ok?completedAt:current.lastSuccessAt,
          nextDueAt:completedAt+(ok?config.pollIntervalMs:config.retryIntervalMs),
          receivedCount:count,failures:structuredClone(pageFailures)});
        if (!ok&&!failures.some(f=>f.pageId===id)) failures.push(...pageFailures);
      }
      lastCycle={startedAt,completedAt,pageIds:[...ids],receivedCount:accepted.length,
        failureCount:failures.length,diagnosticCount:result.diagnostics.length,
        failures:structuredClone(failures)};
      lastError=failures.length ? "One or more METAREA collections incomplete" : null;
    } catch (error) {
      if (!running||controller.signal.aborted) {
        markCancelled(ids);return;
      }
      const completedAt=now(),message=String(error?.message??error);
      lastError=message;
      for (const id of ids) pageState.set(id,{...pageState.get(id),status:"failed",lastCompletedAt:completedAt,
        nextDueAt:completedAt+config.retryIntervalMs,receivedCount:0,failures:[{pageId:id,stage:"collection",error:message}]});
      lastCycle={startedAt,completedAt,pageIds:[...ids],receivedCount:0,failureCount:ids.length,diagnosticCount:0,
        failures:ids.map(pageId=>({pageId,stage:"collection",error:message}))};
    } finally {
      if (flight===task) flight=null;
    }
  }
  function tick({force=false}={}) {
    if (!running) return Promise.resolve(status());
    const t=now();
    if (!Number.isFinite(t)) return Promise.reject(new Error("Invalid NAVTEX clock"));
    readProviders(t);
    if (!online) {
      flight?.controller.abort();
      return Promise.resolve(status());
    }
    // A movement during a cycle updates selection immediately. Newly selected
    // pages are picked up at the next tick after this single flight completes.
    if (flight) return flight.promise;
    const ids=selection.selectedPageIds.filter(id=>force||!pageState.has(id)||pageState.get(id).nextDueAt<=t);
    if (!ids.length) return Promise.resolve(status());
    for (const id of ids) pageState.set(id,{...pageState.get(id),pageId:id,status:"collecting",
      lastAttemptAt:t,lastSuccessAt:pageState.get(id)?.lastSuccessAt??null,nextDueAt:t});
    const task={ids,controller:new AbortController(),startedAt:t,promise:null};
    flight=task;
    task.promise=Promise.resolve().then(()=>runCycle(task)).then(status);
    return task.promise;
  }
  function start() {
    if (enabled!==true) return Promise.resolve(status());
    if (running) return tick();
    if (flight) return Promise.reject(new Error("NAVTEX stop still in progress"));
    running=true;
    if (ownTimer) {
      timer=setInterval(()=>{tick().catch(error=>{lastError=String(error?.message??error);});},config.tickIntervalMs);
      timer.unref?.();
    }
    return tick();
  }
  async function stop() {
    running=false;
    if (timer!==null) {clearInterval(timer);timer=null;}
    const task=flight;
    if (task) {task.controller.abort();await task.promise;}
    return status();
  }
  function select({query={},format="json"}={}) {
    // The native service uses its own observed GPS. Do not allow an external
    // request to fabricate receipt-time GPS or override live coordinates.
    if (query.position==="signalk") return {statusCode:400,headers:{"Content-Type":"application/json; charset=utf-8"},payload:JSON.stringify({error:"Native NAVTEX uses the vessel GPS observation directly"})};
    return selectNavtex({entries:cache,catalogue,metareaCatalogue,
      config:{radiusNm:config.radiusNm,maxPositionAgeMinutes:maxGpsAgeMs/60000},
      query,format,position:livePosition,now:now()});
  }
  return {start,stop,tick,status,snapshot,select};
}

module.exports={DEFAULTS,signalKPosition,mergeEntries,createNavtexService};
