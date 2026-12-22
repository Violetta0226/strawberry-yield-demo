/* Optional acceptance test. One process + one Edge page per comparison. */
const {chromium}=require("playwright"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const label=process.argv[2]||"retest", dest=path.resolve(__dirname,"../checks/v7");
fs.mkdirSync(dest,{recursive:true});
const log={test:label,errors:[],runs:[],progress:[]};
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true});
 page.setDefaultTimeout(30000);page.setDefaultNavigationTimeout(60000);
 const $=s=>page.locator(s), click=s=>$(s).click(), wait=fn=>page.waitForFunction(fn,null,{timeout:180000});
 page.on("pageerror",e=>{log.errors.push(e.message);console.error(e)});
 page.on("response",async res=>{
  if(/\/api\/pc\/[0-9a-f]{32}$/.test(res.url())) {
   const s=await res.json().catch(()=>null);
   if(s)log.progress.push([s.phase,s.processed,s.elapsed_s,s.stage]);
  }
 });
 const save=()=>fs.writeFileSync(path.join(dest,label+".json"),JSON.stringify(log,null,2));
 const shot=async name=>{await page.evaluate(()=>scrollTo(0,0));await page.waitForTimeout(350);await page.screenshot({path:path.join(dest,name+".jpg"),quality:91});};
 const run=async(name)=>{
   const item=await page.evaluate(async name=>{
     const started=performance.now();
     await analyze();
     const ms=performance.now()-started;
     const frames=state.results.map(({response:r})=>({n:r.objects.length,ms:r.duration_ms,hash:r.context.input_sha256,metric:r.performance,classes:r.objects.map(o=>[o.id,o.maturity?.label,o.confidence,o.bbox_xyxy,o.mask?.roi,o.measurements?.[0]?.value]),markers:r.markers.length}));
     const r=exportDocument().inspection;
     return {name,ms,frames,phase:state.operation.phase,failures:state.failures,metrics:state.operation.metrics,
       full:r&&{id:r.id,n:r.result.n,classes:r.result.classes,pending:r.result.pending,inference:r.inference,stats:r.stats,source:r.result.video,elapsed:r.elapsed_s,cache:r.cache_hit}};
   },name);
   log.runs.push(item);save();console.log(name,item.phase,item.ms,item.frames.map(x=>x.n),item.full?.id);assert.equal(item.phase,"complete");
 };
 try{
  await page.goto(process.env.DEMO_URL); await wait(()=>state.ready && window.pcDemo);
  await click(".advanced-controls>summary");await $("#max-frames").fill("3");await click(".advanced-controls>summary");
  await run("sample-cold");await shot(label+"-sample");
  await run("sample-repeat");
  await page.evaluate(()=>document.getElementById("pc-sample").click());
  await wait(()=>state.ready && document.querySelector("#pc-kind").value==="full");
  await run("full-cold");
  assert.equal(log.runs[2].full.n,2);
  if(label!=="before")await run("full-repeat");
  await shot(label+"-full");assert.deepEqual(log.errors,[]);
 }finally{save();await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
