// Stateless native forecast selector. Returns the existing local-5 response
// shape without depending on Node-RED, network access, timers or cache writes.
const {resolveMetareas}=require("./navtex-metarea");
const {
  canonicalName,createCoverageCatalogue,candidatesFor,catalogueCount,namesFor,
  matchingFeatures,distanceToFeature,declaredProductCoverage,
}=require("./navtex-coverage");
const EMPTY_COVERAGE=createCoverageCatalogue();
const DAY=86400000;
const escapeRegex=s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");

function parseAreaBlocks(text,areaNames) {
  const input=String(text).replace(/\r\n?/g,"\n");
  const names=[...new Set(areaNames.map(canonicalName).filter(Boolean))];
  const aliases=[...new Set([...areaNames,...names,...(names.includes("SAO VICENTE")?["S.VICENTE","S. VICENTE","S VICENTE","SÃO VICENTE"]:[])].filter(Boolean))];
  if (!aliases.length) return {prefix:input.trim(),blocks:[],unassigned:[]};
  const namePattern=aliases.sort((a,b)=>b.length-a.length).map(escapeRegex).join("|");
  const named=new RegExp("(?:"+namePattern+")(?=$|[,\\s])","iy");
  const pattern=new RegExp("(^|[\\n\\s])((?:\\d{1,2}\\s*-\\s*)?(?:"+namePattern+")(?:\\s*(?:,|\\bAND\\b)\\s*(?:"+namePattern+"))*\\s*[:.]|(?:"+namePattern+")(?:\\s+(?:"+namePattern+"))*\\s*(?=\\n|$))","gim");
  const starts=[];
  for(const m of input.matchAll(pattern)) {
    const at=m.index+m[1].length,heading=m[2].trim();
    const lineStart=input.lastIndexOf("\n",at-1)+1;
    const inline=at>lineStart&&input.slice(lineStart,at).trim().length>0;
    if(inline&&!/:$/.test(heading)&&!/^\d+\s*-/.test(heading))continue;
    let rest=heading.replace(/^\d+\s*-\s*/,"").replace(/[.:]$/,"").trim();
    const areas=[];
    while(rest) {
      named.lastIndex=0;
      const hit=named.exec(rest);
      if(!hit)break;
      areas.push(canonicalName(hit[0]));
      rest=rest.slice(hit[0].length).replace(/^[,\s]+/,"").replace(/^AND\s+/i,"");
    }
    if(areas.length&&rest==="") starts.push({at,heading,areas:[...new Set(areas)]});
  }
  // An unfamiliar standalone colon heading could introduce a different area.
  // Break location attribution conservatively; leave it unresolved instead of
  // appending it to the preceding known area. Ordinary meteo field labels
  // remain part of the current block.
  for(const m of input.matchAll(/^(?:[ \t]*\d{1,2}\s*-\s*)?[ \t]*([A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ /,'.-]{1,70}):[ \t]*/gm)) {
    const at=m.index+ m[0].search(/\S/);
    if(starts.some(b=>Math.abs(b.at-at)<=2))continue;
    const key=canonicalName(m[1]);
    if(/^(?:WIND|WINDS|SEA|SEAS|SEA STATE|WEATHER|VISIBILITY|SWELL|WAVES|GUSTS|TEMPERATURE|PRESSURE|FORECAST|VALIDITY|VALID|WARNINGS?|(?:SEVERE |NEAR )?(?:GALE|STORM|HURRICANE|TROPICAL STORM|TROPICAL CYCLONE) WARNINGS?|GENERAL SYNOPSIS|OUTLOOK|SOURCE|FORECASTER(?:S)?)$/.test(key))continue;
    starts.push({at,heading:m[0].trim(),areas:[]});
  }
  starts.sort((a,b)=>a.at-b.at);
  const blocks=[],unassigned=[];
  const prefix=input.slice(0,starts[0]?.at??input.length).trim();
  for(let i=0;i<starts.length;i++) {
    let body=input.slice(starts[i].at,starts[i+1]?.at??input.length).trim();
    const end=body.search(/\n\s*(?:PART\s+[12456]\b|OUTLOOK\b|GENERAL SYNOPSIS\b|(?:(?:SEVERE|NEAR)\s+)?(?:GALE|STORM|HURRICANE|TROPICAL STORM|TROPICAL CYCLONE)\s+WARNINGS?\s*:|FORECASTERS?:|METEOROLOGISTA:|SOURCE:)/i);
    if(end>=0) {
      unassigned.push(body.slice(end).trim());
      body=body.slice(0,end).trim();
    }
    if(starts[i].areas.length)blocks.push({...starts[i],text:body});
    else if(body)unassigned.push(body);
  }
  return {prefix,blocks,unassigned};
}

function issueTime(entry) {
  const h=String(entry.extractedText||entry.text).match(/^[A-Z]{4}\d{2}\s+[A-Z]{4}\s+(\d{2})(\d{2})(\d{2})/);
  const base=Date.parse(entry.lastCheckedAt);
  if(!h||!Number.isFinite(base)||Number(h[1])<1||Number(h[1])>31||Number(h[2])>23||Number(h[3])>59)return base||0;
  let best=null;
  for(const offset of [-1,0,1]) {
    const d=new Date(base);
    d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+offset);
    const month=d.getUTCMonth();
    d.setUTCDate(+h[1]);d.setUTCHours(+h[2],+h[3],0,0);
    if(d.getUTCMonth()!==month)continue;
    if(best===null||Math.abs(+d-base)<Math.abs(best-base))best=+d;
  }
  return best??base;
}

function dedupeEditions(entries) {
  // Existing issuer-specific edition families, not a geographical filter.
  const family=p=>({FQNT50_LFPW:"FQNT5X_LFPW",FQNT52_LFPW:"FQNT5X_LFPW",FQNT51_LFPW:"FQNT5NAV_LFPW",FQNT53_LFPW:"FQNT5NAV_LFPW"}[p]||p);
  const latest=new Map();
  const newer=(a,b)=>{
    const ta=issueTime(a),tb=issueTime(b);
    if(ta!==tb)return ta>tb;
    const aa=String(a.publicationId||""),bb=String(b.publicationId||"");
    return /^\d+$/.test(aa)&&/^\d+$/.test(bb)?BigInt(aa)>BigInt(bb):aa>bb;
  };
  for(const e of entries) {
    const key=(e.pageId??String(e.area))+":"+family(e.product);
    const old=latest.get(key);
    if(!old||newer(e,old))latest.set(key,e);
  }
  return [...latest.values()];
}
const validPosition=p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180;
function fallbackArea(p) {
  // Legacy non-radius convenience only when no global catalogue was supplied.
  if(p.lon>=-5.6&&p.lon<=42&&p.lat>=30&&p.lat<=47.5)return 3;
  if(p.lon>=-35&&p.lon<=30&&p.lat>=48.45&&p.lat<65)return 1;
  if(p.lon>=-35&&p.lon< -5.6&&p.lat>=7&&p.lat<48.45)return 2;
  if(p.lon>=-20&&p.lon< -5.6&&p.lat>=-6&&p.lat<7)return 2;
  return null;
}
const unique=values=>[...new Set(values)];
const entryHeading=e=>(String(e.text).match(/^[A-Z]{4}\d{2}\s+[A-Z]{4}\s+\d{6}[^\n]*/)||[])[0]||e.product;
const unresolvedEntry=(e,text,reason)=>({area:e.area,pageId:e.pageId,product:e.product,title:e.title,sourceUrl:e.sourceUrl,lastCheckedAt:e.lastCheckedAt,text,reason});
const roundedDistance=d=>({distanceNm:Math.round(d*10)/10,distanceKm:Math.round(d*1.852)});

function selectNavtex({entries=[],catalogue=EMPTY_COVERAGE,metareaCatalogue,config={},query={},format="json",position=null,now=Date.now()}={}) {
  const defaults={mode:"radius",maxPositionAgeMinutes:15,manualArea:null};
  const settings={...defaults,...config};
  const mode=query.mode||settings.mode;
  const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-NAVTEX-Format":"local-5"};
  const finish=(statusCode,body,json=false)=>({statusCode,headers:{...headers,"Content-Type":json?"application/json; charset=utf-8":"text/plain; charset=utf-8"},payload:json?JSON.stringify(body,null,2):body});
  if(query.radiusKm!==undefined&&query.radiusNm!==undefined)return finish(400,"Specify radiusNm OR radiusKm, not both");
  const radiusNm=Number(query.radiusNm??(query.radiusKm!==undefined?Number(query.radiusKm)/1.852:config.radiusNm??(config.radiusKm!==undefined?Number(config.radiusKm)/1.852:500)));
  const radius=radiusNm*1.852;
  const manual=query.area!==undefined?Number(query.area):settings.manualArea;
  if(!["txt","md","json","status"].includes(format)||!["metarea","radius","areas"].includes(mode)||!Number.isFinite(radius)||radius<=0||radius>5000)return finish(400,"Use txt/md/json/status, mode=areas|metarea|radius, radiusKm >0 and <=5000");
  if(manual!=null&&(!Number.isInteger(manual)||manual<1||manual>21))return finish(400,"Manual area must be an integer 1–21");
  if(!Number.isFinite(now)||!Number.isFinite(settings.maxPositionAgeMinutes)||settings.maxPositionAgeMinutes<0)return finish(400,"Invalid clock or GPS freshness configuration");
  let pos=position,positionSource="live-cache";
  if(query.position==="signalk") {
    const lat=Number(query.lat),lon=Number(query.lon);
    if(mode!=="radius"||typeof query.lat!=="string"||!query.lat.trim()||typeof query.lon!=="string"||!query.lon.trim()||!validPosition({lat,lon}))return finish(400,{error:"Signal K position requires radius mode and valid lat/lon coordinates."},true);
    if(query.positionTime!==undefined&&typeof query.positionTime!=="string")return finish(400,{error:"Invalid Signal K position timestamp."},true);
    // Compatibility callers omit positionTime; native service must pass its
    // original observation timestamp. Mark receipt-time substitution explicitly.
    pos={lat,lon,timestamp:query.positionTime??new Date(now).toISOString()};
    positionSource="request";
  }
  const age=pos?(now-(typeof pos.timestamp==="number"?pos.timestamp:Date.parse(pos.timestamp)))/60000:Infinity;
  const positionFresh=!!validPosition(pos)&&Number.isFinite(age)&&age>=-1&&age<=settings.maxPositionAgeMinutes;
  const explicitNames=query.names||settings.names;
  let region=query.region||settings.region||null;
  if(mode==="areas"&&!region&&!explicitNames&&positionFresh&&pos.lat>=36&&pos.lat<=40.5&&pos.lon>=-11&&pos.lon<=-6)region="sw-iberia";
  if(region&&region!=="sw-iberia")return finish(400,"Unknown region. Supported preset: sw-iberia; otherwise supply names=AREA,AREA");
  const explicitScope=mode==="areas"&&manual!=null&&(explicitNames||query.region||settings.region);
  if(!positionFresh&&!explicitScope&&(mode!=="metarea"||manual==null))return finish(503,{error:"Vessel position missing or stale. Supply a valid position or explicit METAREA and named-area selection.",position:pos||null,positionAgeMinutes:Number.isFinite(age)?age:null},true);
  let area=manual??null,areaSelection=manual!=null?"manual":"approximate-sea-region";
  if(mode!=="radius"&&area===null&&positionFresh) {
    if(metareaCatalogue) {
      const result=resolveMetareas(metareaCatalogue,pos,0);
      const primary=unique(result.primaryPageIds.map(id=>Number.parseInt(id,10)));
      area=primary.length===1?primary[0]:null;
      areaSelection="global-polygon";
    } else area=fallbackArea(pos);
  }
  const wanted=explicitNames?String(explicitNames).split(",").map(canonicalName).filter(Boolean):region==="sw-iberia"?["SAO VICENTE","CADIZ","GIBRALTAR STRAIT","CASABLANCA","PORTO"]:[];
  if(mode==="areas"&&(!wanted.length||area===null))return finish(422,{error:"No unambiguous named-area scope. Supply area=1..21 and names=AREA,AREA. No unfiltered fallback."},true);
  if(mode==="metarea"&&area===null)return finish(422,{error:"No unambiguous METAREA. Set an explicit METAREA 1–21. No unfiltered fallback.",position:pos},true);
  const all=Array.isArray(entries)?entries:Object.values(entries||{});
  const retrieved=all.filter(e=>e&&typeof e.text==="string"&&typeof e.product==="string"&&Number.isInteger(e.area)&&e.area>=1&&e.area<=21&&[3,4].includes(e.paragraphFormatVersion)&&now-Date.parse(e.lastCheckedAt)>=0&&now-Date.parse(e.lastCheckedAt)<DAY);
  const fresh=dedupeEditions(retrieved);
  const strict=["true","1"].includes(String(query.strict??settings.strict??false));
  const selected=[],unresolved=[];
  let locatedOutside=0,declaredCoverageProducts=0;
  for(const e of fresh.sort((a,b)=>a.area-b.area||a.product.localeCompare(b.product))) {
    if(mode==="metarea") {
      if(e.area===area)selected.push({...e,relevance:{method:"metarea",area}});
      continue;
    }
    if(mode==="areas"&&e.area!==area)continue;
    const candidates=candidatesFor(catalogue,e,strict);
    const source=e.extractedText||e.text;
    const whole=candidates.filter(f=>f.properties.product&&!f.properties.name);
    const declared=mode==="radius"?declaredProductCoverage(source):null;
    const hasNamed=candidates.some(f=>f.properties.name);
    if(mode==="radius"&&declared&&!whole.length&&!hasNamed) {
      whole.push({...declared,properties:{sourceUrl:e.sourceUrl}});declaredCoverageProducts++;
    }
    if(mode==="radius"&&whole.length) {
      const d=Math.min(...whole.map(f=>distanceToFeature(f,pos)));
      if(d<=radiusNm)selected.push({...e,relevance:{
        method:whole.some(f=>f.declaration)?"declared-product-bounds":"product-coverage",
        ...roundedDistance(d),coverageDeclaration:declared?.declaration||null,
        coverageGranularity:"whole product; individual subareas are not distance-filtered",
        coverageSources:unique(whole.map(f=>f.properties.sourceUrl)),
        ...(whole.some(f=>f.properties.approximate)?{approximate:true}:{}),
      }});
      else locatedOutside++;
      continue;
    }
    const parsed=parseAreaBlocks(source,namesFor(candidates,mode==="areas"?wanted:[],e.area));
    const kept=[],unknown=[...parsed.unassigned];
    const official=name=>{
      const matches=matchingFeatures(candidates,name);
      return unique(matches.length?matches.map(f=>canonicalName(f.properties.name)):[canonicalName(name)]);
    };
    const wantedOfficial=new Set(wanted.flatMap(official));
    for(const b of parsed.blocks) {
      if(mode==="areas") {
        const areas=unique(b.areas.flatMap(official));
        const matched=areas.filter(a=>wantedOfficial.has(a));
        if(matched.length)kept.push({...b,areas:matched,...(matched.length<areas.length?{headingAreaNames:areas}:{})});
        else locatedOutside++;
        continue;
      }
      const located=[],unlocated=[];
      for(const name of b.areas) {
        const features=matchingFeatures(candidates,name);
        if(!features.length){unlocated.push(name);continue;}
        for(const f of features)located.push({feature:f,distance:distanceToFeature(f,pos)});
      }
      // Multiple pieces of an unambiguous area are valid. Never label a
      // distant, ambiguous or unlocated grouped member as local.
      const near=located.filter(f=>f.distance<=radiusNm);
      if(near.length) {
        const matched=unique(near.map(f=>canonicalName(f.feature.properties.name)));
        const headings=unique(b.areas.flatMap(official));
        kept.push({text:b.text,...roundedDistance(Math.min(...near.map(f=>f.distance))),areaNames:matched,
          approximate:near.some(f=>f.feature.properties.approximate),
          coverageSources:unique(near.map(f=>f.feature.properties.sourceUrl)),
          ...(matched.length<headings.length?{headingAreaNames:headings}:{}),
          ...(unlocated.length?{unresolvedAreaNames:unlocated}:{})});
      }
      if(unlocated.length)unknown.push(b.text);
      else if(!near.length&&located.length)locatedOutside++;
    }
    if(kept.length) {
      const heading=entryHeading(e);
      const context=parsed.prefix.replace(heading,"").trim();
      const label=mode==="areas"?"BULLETIN CONTEXT — may mention other waters":"BULLETIN CONTEXT (may mention other waters)";
      const prefix=mode==="radius"?heading+"\n\n"+(parsed.prefix?label+"\n"+context+"\n\n":""):heading+(context?"\n\n"+label+"\n"+context:"")+"\n\n";
      selected.push({...e,raw:undefined,extractedText:undefined,markdown:undefined,text:prefix+kept.map(b=>b.text).join("\n\n"),blocks:kept,
        relevance:mode==="areas"?{method:"named-area-list",areaNames:wanted,region,spatialPrecision:"named selection; not a measured distance"}:{method:kept.some(b=>b.approximate)?"approximate-area-screening":"named-area-coverage"}});
    }
    // Never silently discard unassigned warnings or context when no local
    // block survives. Entire unparsed products are kept separately.
    if(!parsed.blocks.length)unresolved.push(unresolvedEntry(e,e.text,mode==="areas"?"No recognized named-area headings":"No configured coverage geometry for this block"));
    else {
      if(!kept.length&&parsed.prefix)unknown.unshift(parsed.prefix);
      if(unknown.length)unresolved.push(unresolvedEntry(e,unique(unknown).join("\n\n"),"No configured coverage geometry or unassigned bulletin context"));
    }
  }
  const summary={mode,area:mode==="radius"?null:area,areaNames:mode==="areas"?wanted:null,region:mode==="areas"?region:null,
    spatialPrecision:mode==="areas"?"named selection; not a measured distance":mode==="radius"?"mixed: supplied geometry, explicitly stated product bounds, or labelled approximate screening envelopes":null,
    strict,approximateProducts:selected.filter(e=>e.relevance?.method==="approximate-area-screening"||e.relevance?.approximate).length,
    suppliedCoverageFeatureCount:catalogue.supplied.length,areaSelection:mode==="radius"?"not-applied":areaSelection,
    radiusNm:mode==="radius"?radiusNm:null,radiusKm:mode==="radius"?radius:null,position:pos||null,positionFresh,positionSource,
    positionAgeMinutes:Number.isFinite(age)?Math.round(age*10)/10:null,servedCount:selected.length,unresolvedCount:mode==="metarea"?null:unresolved.length,
    locationResolutionPerformed:mode!=="metarea",deduplicatedEditions:retrieved.length-fresh.length,locatedOutsideCount:locatedOutside,
    excludedOldCount:all.length-retrieved.length,coverageFeatureCount:catalogueCount(catalogue,strict),declaredCoverageProducts,
    freshnessPolicy:"Retrieved in last 24h; not a bulletin validity assessment",
    boundaryNote:"Approximate screening envelopes are NOT official forecast boundaries. Radius membership near their edges is uncertain. strict=1 disables them."};
  headers["X-Bulletin-Count"]=String(selected.length);headers["X-Unresolved-Count"]=mode==="metarea"?"not-assessed":String(unresolved.length);
  if(format==="status")return finish(200,summary,true);
  if(format==="json")return finish(200,{...summary,entries:selected,unresolved},true);
  const heading="Local marine bulletins — "+(mode==="metarea"?"METAREA "+area:mode==="areas"?wanted.join(", ")+" (named selection, not a km radius)":radiusNm+" nautical mile radius ("+radius.toFixed(1)+" km)")+
    "\n"+selected.length+" products selected; "+(retrieved.length-fresh.length)+" older editions suppressed.\n"+(mode==="metarea"?"Block-level location resolution not performed.":unresolved.length+" products contain unresolved content.")+
    "\nDistance applies to available coverage geometry; whole-product matches may include more distant subareas.\nRetrieval freshness is not bulletin validity.\n";
  const show=e=>[e.title||e.product,"METAREA "+e.area+" | "+e.product,"Source: "+e.sourceUrl,e.relevance?.method==="approximate-area-screening"||e.relevance?.approximate?"LOCATION: approximate area screening; NOT verified radius membership.":null,e.text].filter(Boolean).join("\n");
  let body=heading+"\n"+(selected.length?selected.map(show).join("\n\n---\n\n"):"No geographically matched bulletins.");
  if(unresolved.length) {
    body+="\n\nLocation-unresolved content is separate: JSON feed (or ?unresolved=include).";
    if(query.unresolved==="include")body+="\n\nLOCATION UNRESOLVED — NOT CONFIRMED WITHIN RADIUS\n\n"+unresolved.map(show).join("\n\n---\n\n");
  }
  if(format==="md") {
    const result=finish(200,"# Local marine bulletins\n\n");
    const fence="~".repeat(Math.max(3,...(body.match(/~+/g)||[]).map(s=>s.length+1)));
    result.headers["Content-Type"]="text/markdown; charset=utf-8";
    result.payload+=fence+"text\n"+body+"\n"+fence;
    return result;
  }
  return finish(200,body);
}

module.exports={parseAreaBlocks,dedupeEditions,selectNavtex};
