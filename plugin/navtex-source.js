// WWMIWS discovery and transport. Callers explicitly provide collection page
// IDs; no GPS, timers, storage writes or global polling on module load.
const { setTimeout: delay } = require("node:timers/promises");
const { pageIds } = require("./navtex-metarea");
const { decodeEntities, extractBulletins, normalizeBulletin, toBulletinEntry } = require("./navtex-parser");
const BASE = "https://wwmiws.wmo.int/index.php/metareas/";
const DEFAULTS = Object.freeze({ timeoutMs:30_000, requestIntervalMs:1000, maxResponseBytes:4*1024*1024, maxProductsPerPage:256 });

function areaJobs(selection, {navtexOnly=false}={}) {
  if (!Array.isArray(selection) || !selection.length) throw new Error("Explicit non-empty METAREA scope required");
  return [...new Set(selection.flatMap(pageIds))].map(pageId=>({
    area:Number.parseInt(pageId,10),pageId,navtexOnly,
    url:BASE+"affiche/"+pageId,method:"GET",
  }));
}

function discoverBulletins(html, page, {maxProductsPerPage=DEFAULTS.maxProductsPerPage}={}) {
  if (typeof html!=="string") throw new TypeError("Expected WWMIWS page HTML");
  const jobs = [];
  const seen = new Set();
  // The portal uses javascript:ouvre_popup links rather than stable
  // forecast URLs. Parse as data; never evaluate the link's JavaScript.
  const anchors=html.replace(/<!--[\s\S]*?-->/g,"").replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,"")
    .matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi);
  for (const [,attributes,label] of anchors) {
    const href=attributes.match(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!href) continue;
    const link=decodeEntities(href[1]??href[2]).match(/^javascript:ouvre_popup\(\s*(['"])([^'"]+)\1\s*\)\s*;?$/i);
    if (!link) continue;
    // Exact HTTPS host and endpoint shape. Reject arbitrary links, credentials,
    // fragments, query strings and redirect targets from the remote HTML.
    const match=link[2].match(/^https:\/\/wwmiws\.wmo\.int\/index\.php\/metareas\/(display\/)?bulletin\/([A-Z0-9_]+)\/(\d+)$/);
    if (!match) continue;
    const [,prefix="",product,publicationId]=match;
    const kind=/bullnavtex/i.test(attributes) ? "NAVTEX" : "EGC";
    if (page.navtexOnly && kind!=="NAVTEX") continue;
    // The live portal uses display/bulletin; older pages omit display/.
    // Preserve the accepted path prefix when constructing the download URL.
    const url=BASE+prefix+"bulletin_download/"+product+"/"+publicationId;
    const editionKey=product+"/"+publicationId;
    if (seen.has(editionKey)) continue;
    seen.add(editionKey);
    jobs.push({
      url,method:"GET",area:page.area,pageId:page.pageId,
      product,kind,title:decodeEntities(label.replace(/<[^>]+>/g,"")).trim(),
      publicationId,pageUrl:page.url,
    });
    if (jobs.length>maxProductsPerPage) throw new Error("WWMIWS page exceeds product limit");
  }
  if (!jobs.length) throw new Error("No bulletin links found for area "+page.pageId+"; check WMO page layout/availability");
  return jobs;
}

async function responseText(response, maxBytes) {
  if (!response.ok || response.status!==200) {
    await response.body?.cancel();
    throw new Error("HTTP "+response.status);
  }
  const length=response.headers?.get("content-length");
  if (length && Number(length)>maxBytes) {
    await response.body?.cancel();
    throw new Error("WWMIWS response exceeds size limit");
  }
  if (!response.body) return "";
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let size=0,text="";
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>maxBytes) throw new Error("WWMIWS response exceeds size limit");
      text+=decoder.decode(value,{stream:true});
    }
    return text+decoder.decode();
  } catch (error) {
    await reader.cancel().catch(()=>{});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function optionsWithDefaults(options) {
  const config={...DEFAULTS,...options};
  for (const key of ["timeoutMs","maxResponseBytes","maxProductsPerPage"]) {
    if (!Number.isSafeInteger(config[key]) || config[key]<=0) throw new Error("Invalid WWMIWS option: "+key);
  }
  if (!Number.isSafeInteger(config.requestIntervalMs) || config.requestIntervalMs<0) throw new Error("Invalid WWMIWS request interval");
  if (config.timeoutMs>2147483647 || config.requestIntervalMs>2147483647) throw new Error("WWMIWS timer option is too large");
  return config;
}

// One finite collection cycle. Sequential requests and a one-second default
// spacing avoid concurrent bursts. Caller handles scheduling, single-flight,
// cache merge, online gating and retries. Transport can be injected for tests.
async function collectNavtex(selection, options={}) {
  const config=optionsWithDefaults(options);
  const pages=areaJobs(selection,config);
  const fetchImpl=config.fetchImpl ?? fetch;
  const now=config.now ?? Date.now;
  const result={pages:[],entries:[],failures:[],diagnostics:[]};
  let first=true;
  const request=async url=>{
    config.signal?.throwIfAborted();
    if (!first && config.requestIntervalMs) await delay(config.requestIntervalMs,undefined,{signal:config.signal});
    first=false;
    const timeout=AbortSignal.timeout(config.timeoutMs);
    const signal=config.signal ? AbortSignal.any([config.signal,timeout]) : timeout;
    const response=await fetchImpl(url,{method:"GET",redirect:"error",signal});
    return responseText(response,config.maxResponseBytes);
  };
  const failed=(stage,job,error)=>{
    // Stop immediately on caller cancellation. Timeouts of individual
    // downloads instead become failures and allow other products to proceed.
    config.signal?.throwIfAborted();
    result.failures.push({stage,pageId:job.pageId,area:job.area,url:job.url,
      ...(job.product ? {product:job.product} : {}),error:String(error?.message??error)});
  };
  for (const page of pages) {
    let jobs;
    try {
      jobs=discoverBulletins(await request(page.url),page,config);
      result.pages.push({area:page.area,pageId:page.pageId,url:page.url,lastSuccessAt:new Date(now()).toISOString(),
        discoveredProducts:[...new Set(jobs.map(j=>j.product))]});
    } catch (error) {
      failed("discovery",page,error);
      continue;
    }
    for (const job of jobs) {
      let raw;
      try {
        raw=await request(job.url);
      } catch (error) {
        failed("download",job,error);
        continue;
      }
      try {
        const {messages,diagnostics}=extractBulletins(raw,job);
        result.diagnostics.push(...diagnostics.map(d=>({...d,pageId:job.pageId,product:job.product,url:job.url})));
        if (!messages.length) throw new Error("No complete bulletin in download");
        const fetchedAt=now();
        for (const message of messages) {
          try {
            result.entries.push(toBulletinEntry(normalizeBulletin(message,config.coverage),fetchedAt));
          } catch (error) {
            failed("parse",job,error);
          }
        }
      } catch (error) {
        failed("parse",job,error);
      }
    }
  }
  config.signal?.throwIfAborted();
  return result;
}

module.exports={DEFAULTS,areaJobs,discoverBulletins,collectNavtex};
