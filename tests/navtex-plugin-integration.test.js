const test=require("node:test");
const assert=require("node:assert/strict");
const {mkdtempSync,mkdirSync,writeFileSync}=require("node:fs");
const {tmpdir}=require("node:os");
const {join}=require("node:path");
const pluginFactory=require("../plugin/index.js");

test("native offline cache reaches the actual plugin bulletin and NAVTEX routes",async()=>{
  const dataDir=mkdtempSync(join(tmpdir(),"passage-native-navtex-"));
  const timestamp=new Date(Date.now()-1000).toISOString();
  const routes=new Map();
  const app={
    selfId:"urn:mrn:imo:mmsi:123456789",
    debug(){},error(){},setPluginStatus(){},getDataDirPath:()=>dataDir,
    subscriptionmanager:{subscribe(){}},handleMessage(){},
    setDefaultMetadata:()=>Promise.resolve(true),
    registerResourceProvider(){},registerPutHandler(){},use(){},
    getSelfPath:path=>path==="navigation.position"?{value:{latitude:5,longitude:-5},timestamp}:undefined,
    router:{get:(path,handler)=>routes.set("get "+path,handler),post:(path,handler)=>routes.set("post "+path,handler)},
  };
  mkdirSync(join(dataDir,"weather"),{recursive:true});
  writeFileSync(join(dataDir,"coverage.json"),JSON.stringify({type:"FeatureCollection",features:[
    {type:"Feature",properties:{area:1,name:"LOCAL SEA",sourceUrl:"https://example.test/coverage"},
      geometry:{type:"Polygon",coordinates:[[[-10,0],[0,0],[0,10],[-10,10],[-10,0]]]}}
  ]}));
  writeFileSync(join(dataDir,"weather","navtex-native.json"),JSON.stringify({version:1,pages:[{pageId:"1",area:1,lastSuccessAt:timestamp}],entries:[
    {pageId:"1",area:1,product:"FQXX01_TEST",title:"Forecast",sourceUrl:"https://example.test/bulletin",
      text:"FQXX01 TEST 230900\n\nLOCAL SEA: NE 5.",extractedText:"FQXX01 TEST 230900\nLOCAL SEA: NE 5.",
      paragraphFormatVersion:3,publicationId:"123",lastCheckedAt:timestamp,firstSeenAt:timestamp}
  ]}));
  const plugin=pluginFactory(app);
  async function get(path,query={},params={}){
    let body,code=200;
    const res={json:value=>{body=value;},send:value=>{body=value;},setHeader(){},status(value){code=value;return this;}};
    await routes.get("get "+path)({query,params},res);
    return {body,code};
  }
  try{
    plugin.start({navtex_mode:"native",navtex_legacy_flow_disabled:true,navtex_manual_metareas:"1",
      navtex_coverage_file:"coverage.json",bulletin_auto_sources:false,bulletin_urls:[],publish_metarea_notes:false});
    plugin.registerWithRouter(app.router);
    await plugin.__settle();
    const status=(await get("/api/navtex/status")).body;
    assert.equal(status.state,"ready");
    assert.equal(status.service.online,false);
    assert.equal(status.service.cachedEntryCount,1);
    const local=await get("/api/navtex/local");
    assert.equal(local.code,200);
    assert.match(local.body,/LOCAL SEA/);
    const bulletin=(await get("/api/bulletin")).body;
    assert.match(bulletin.bulletinText,/LOCAL SEA/);
    assert.equal(bulletin.localFeeds[0].count,1);
  }finally{plugin.stop();await plugin.__settle();}
});
