const {chromium}=require("playwright"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const dest=path.resolve(__dirname,process.env.DEMO_CHECKS||"../checks/v7");
fs.mkdirSync(dest,{recursive:true});
const mode=process.argv[2]||"all", errors=[];
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 const p=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true});
 p.on("pageerror",e=>{errors.push(e.message);console.error(e.stack?.slice(0,400))});
 p.setDefaultTimeout(30000);p.setDefaultNavigationTimeout(60000);p.on("dialog",d=>d.accept());
 const $=s=>p.locator(s),click=s=>$(s).click(),wait=fn=>p.waitForFunction(fn,null,{timeout:130000});
 const shot=async(name,loc)=>{
  if(loc)await $(loc).scrollIntoViewIfNeeded();else await p.evaluate(()=>scrollTo(0,0));
  await p.waitForTimeout(400);
  const layout=await p.evaluate(()=>{const size=s=>{const {x,y,width,height,bottom}=document.querySelector(s).getBoundingClientRect();return [x,y,width,height,bottom].map(Math.round);};
    return {width:document.documentElement.scrollWidth,viewport:innerWidth,grid:[".input-panel","#viewer",".observation-panel","#frame-strip"].map(size)};});
  console.log(name,JSON.stringify(layout));await p.screenshot({path:path.join(dest,name+".jpg"),quality:91});
  assert.ok(layout.width<=layout.viewport+1);
  const pixels=await p.evaluate(()=>{
   const base=document.getElementById("result-base"),c=document.getElementById("result-canvas");
   if(!state.drawingReady||!base.offsetWidth||!c.offsetWidth)return true;
   const {response:r}=state.results[state.selected];
   const a=base.getBoundingClientRect(),b=c.getBoundingClientRect();
   if(["x","y","width","height"].some(k=>Math.abs(a[k]-b[k])>0.5)||c.width!==r.context.width||c.height!==r.context.height)return false;
   const stats=document.querySelector("#stats-total");
   if(stats.offsetWidth && Number(stats.textContent)!==r.objects.length)return false;
   const tmp=prepareCanvas(c.width,c.height,true);
   const boxes=v7.paint(tmp.ctx,r,overlayOptions(r))||[];
   return !boxes.some(([l,t,u,v],i)=>l<0||t<0||u>c.width+.1||v>c.height+.1||
     boxes.slice(i+1).some(([a,b,x,y])=>l<x&&t<y&&u>a&&v>b));
  });assert.equal(pixels,true,name+" overlay placement");
  if(layout.grid[0][2]&&layout.grid[3][2]){
   assert.equal(layout.grid[3][0],layout.grid[1][0]);
   assert.equal(layout.grid[3][2],layout.grid[1][2]);
   assert.equal(layout.grid[0][1],layout.grid[2][1]);
  }
 };
 const viewport=(width,height)=>p.setViewportSize({width,height});
 const analyse=async()=>{await click("#analyze");await wait(()=>!state.running&&state.operation.phase!=="idle");assert.equal(await p.evaluate(()=>state.operation.phase),"complete")};
 const selectFruit=async()=>{
   const pos=await p.evaluate(()=>{
     const c=document.querySelector("#result-canvas"),b=c.getBoundingClientRect(),r=state.results[state.selected].response;
     const o=[...r.objects].sort((a,b)=>b.measurements[0].value-a.measurements[0].value)[0],box=o.bbox_xyxy;
     const scale=Math.min(b.width/c.width,b.height/c.height);
     return {x:b.x+b.width/2+scale*(box[0]+box[2]-c.width)/2,y:b.y+b.height/2+scale*(box[1]+box[3]-c.height)/2};
   });await p.mouse.click(pos.x,pos.y);
   await wait(()=>state.selectedFruit);await p.mouse.move(0,0);
 };
 try{
  await p.goto(process.env.DEMO_URL||"http://127.0.0.1:8765/");await wait(()=>state.ready);assert.deepEqual(errors,[]);
  await shot(mode+"-open");
  console.log("headings",await p.evaluate(()=>[".panel-heading","#input-title","#review-title","#stats-title"].map(sel=>{
   const e=document.querySelector(sel),css=getComputedStyle(e),rect=e.getBoundingClientRect();
   return [sel,rect.x,rect.y,rect.width,css.display,css.alignItems,css.textAlign,css.justifyContent,css.margin,css.padding,css.flexDirection];
  })));
  if(mode!=="full"&&mode!=="repeat"){
  await click(".advanced-controls>summary");await $("#max-frames").fill("3");await click(".advanced-controls>summary");
  const media=await p.evaluate(async()=>{
    const v=document.getElementById("source-video");await v.play();return v.currentTime;
  });
  await click("[data-theme-choice=night]");await p.waitForTimeout(420);
  assert.ok(await p.evaluate(t=>!document.getElementById("source-video").paused&&document.getElementById("source-video").currentTime>t,media));
  await p.evaluate(()=>{const v=document.getElementById("source-video");v.pause();v.currentTime=0;});
  await wait(()=>!document.getElementById("source-video").seeking);
  await click("[data-theme-choice=day]");
  await click("#analyze");await click("[data-theme-choice=night]");
  assert.ok(await p.evaluate(()=>["result-base","source-video"].some(id=>{const n=document.getElementById(id);return !n.hidden&&(n.width>0||n.videoWidth>0)})));
  await wait(()=>!state.running);console.log(await p.evaluate(()=>[state.operation.phase,state.results.map(o=>o.response.objects.length),state.failures]));
  assert.equal(await p.evaluate(()=>state.operation.phase),"complete");
  await wait(()=>state.drawingReady);
  assert.equal(await p.evaluate(()=>state.results[state.selected].response.objects.length),15);
  const checks=await p.evaluate(async()=>{
   const response=state.results[state.selected].response;
   for(const o of response.objects){
     const [x,y,right,bottom]=o.mask.roi,raw=await loadImage("data:image/png;base64,"+o.mask.png_base64);
     const {ctx}=prepareCanvas(raw.naturalWidth,raw.naturalHeight,true);ctx.drawImage(raw,0,0);
     const actual=ctx.getImageData(0,0,raw.naturalWidth,raw.naturalHeight).data;
     const {ctx:buf}=prepareCanvas(raw.naturalWidth,raw.naturalHeight,true);
     buf.translate(-x,-y);v7.mask(buf,o);
     const shown=buf.getImageData(0,0,raw.naturalWidth,raw.naturalHeight).data;
     if(right-x!==raw.naturalWidth||bottom-y!==raw.naturalHeight||actual.some((v,i)=>i%4===3&&!!v!==!!shown[i]))return false;
   }return true;
  });assert.ok(checks);
  await shot("recognition-night");await click("[data-theme-choice=day]");
  await viewport(1366,768);await shot("compact");
  await viewport(1920,1080);await shot("recognition-day");
  await click("[data-layer=box]");await wait(()=>state.pendingFrameIndex<0);
  await click("[data-layer=raw]");await wait(()=>state.pendingFrameIndex<0);
  assert.equal(await p.evaluate(()=>{const c=document.getElementById("result-canvas");return c.getContext("2d").getImageData(0,0,c.width,c.height).data.some(x=>x>0)}),false);
  await click("[data-layer=both]");await wait(()=>state.pendingFrameIndex<0);
  await click("#color-mode-compare");await shot("compare");
  await click("#color-mode-original");await click("[data-layer=mask]");await wait(()=>state.pendingFrameIndex<0);
  await click("#focus-mode");await shot("focus");await click("#fullscreen");await wait(()=>!!document.fullscreenElement);
  await shot("fullscreen");await click("#fullscreen");await wait(()=>!document.fullscreenElement);
  await click("#play-results");await wait(()=>state.selected===0);await wait(()=>state.selected===1);await wait(()=>state.selected===2);
  await selectFruit();await shot("fruit");
  const original=await p.evaluate(()=>state.selectedFruit.id);
  await click("#v7-next");assert.notEqual(await p.evaluate(()=>state.selectedFruit.id),original);
  await click("#v7-prev");assert.equal(await p.evaluate(()=>state.selectedFruit.id),original);
  await click("#v7-yield-link");await shot("yield");
  assert.ok((await $("#v7-yield").innerText()).includes(original));assert.equal(await $("#reference-records tr").count(),11);
  await click("button[data-dashboard-view=analysis]");
  await click("#fruit-inspector-review");await $("#v7-queue .v7-row").first().waitFor({state:"visible"});
  await click("#v7-forward");await click("#v7-back");
  assert.equal(await p.evaluate(()=>state.selectedFruit.id),original);
  await click("#v7-accept");await $("#review-instance-correction").selectOption("ripe");
  await wait(()=>state.selectedFruit.item.review.object_maturity_corrections[state.selectedFruit.id]==="ripe");
  assert.equal(await p.evaluate(()=>selectedFruitObject().maturity.label),"semi_ripe");
  await click("#v7-undo");assert.equal(await p.evaluate(()=>!!state.selectedFruit.item.review.object_maturity_corrections[state.selectedFruit.id]),false);
  await click("#v7-reject");await click("#v7-undo");
  assert.equal(await p.evaluate(()=>state.selectedFruit.item.review.object_reviews[state.selectedFruit.id]),"accepted");
  await $("#review-queue-filter").selectOption("low");assert.ok(await $("#v7-queue .v7-row").count()>0);
  await $("#review-queue-filter").selectOption("all");
  await click("#review-preview-result");
  await p.evaluate(()=>document.querySelector(".result-panel").scrollIntoView({block:"start"}));
  await shot("review",".review-work-grid");
  await viewport(1366,768);await shot("review-compact",".review-work-grid");
  await viewport(1920,1080);
  for(const [sel,ext] of [["#export-json","json"],["#export-csv","csv"],["#report-pdf","pdf"]]){
    const file=p.waitForEvent("download",{timeout:30000});await click(sel);
    const destFile=path.join(dest,"enterprise."+ext);
    await (await file).saveAs(destFile);assert.ok(fs.statSync(destFile).size>100);
  }
  const json=JSON.parse(fs.readFileSync(path.join(dest,"enterprise.json"),"utf8"));
  assert.ok(JSON.stringify(json).includes("accepted"));
  console.log("review undo + three exports ok");
  await click("#fruit-inspector-close");
  await click("#run-details>summary");await shot("diagnostics");await click("#run-details>summary");
  }
  if(["full","all","repeat"].includes(mode)){
   await click("button[data-dashboard-view=prediction]");await shot("prediction-sampling");
   await click("button[data-dashboard-view=analysis]");
   await click(".advanced-controls>summary");await click("#pc-sample");
   await wait(()=>state.ready && pcDemo.synthetic());assert.equal(await p.evaluate(()=>pcDemo.isFull()),true);await click(".advanced-controls>summary");
   assert.equal(await p.evaluate(()=>state.results.length),0);
   if(mode==="full"){
     await click("#analyze");await wait(()=>!!pcDemo.runningJob()?.id);
     await click("#cancel");await wait(()=>!state.running);
     assert.equal(await p.evaluate(()=>state.operation.phase),"cancelled");console.log("cancel ok");
   }
   await click("#analyze");
   assert.ok(await p.evaluate(()=>["result-base","source-video"].some(id=>{const n=document.getElementById(id);return !n.hidden&&(n.width>0||n.videoWidth>0)})));
   await click("button[data-dashboard-view=prediction]");
   await click("[data-theme-choice=night]");
   await p.waitForFunction(()=>!state.running,null,{timeout:360000});
   console.log("inspection",await p.evaluate(()=>[state.operation.phase,state.results.length,pcDemo.job()?.stats?.instances,pcDemo.job()?.result?.n,document.getElementById('pc-status').textContent]));
   await $("#pc-projection").waitFor({state:'visible'});
   assert.equal(await p.evaluate(()=>pcDemo.job().stats.instances),204);
   await wait(()=>document.querySelector("#pc-fruit-forecast canvas"));
   await shot("prediction");
   await viewport(1366,768);await shot("prediction-compact");
   await viewport(1440,900);
   await click("[data-pc-range='7']");assert.equal(await $("#pc-plots svg rect").count(),8);
   const opt=await p.evaluate(()=>pcDemo.job().result.entities.find(e=>!e.included)?.uid);
   if(opt!=null){await $("#pc-fruit").selectOption(String(opt));assert.ok((await $("#pc-fruit-forecast").innerText()).includes("未纳入"))}
   await click("button[data-dashboard-view=yield]");await shot("yield-full");
   await viewport(1366,768);await shot("yield-compact");
   await viewport(1440,900);
   await click("#pc-manual summary");await $("#pc-short").fill("32");await $("#pc-long").fill("45");await $("#pc-complete").check();await click("#pc-estimate button");
   await wait(()=>document.querySelector("#pc-estimate-answer").textContent.includes("17.46"));
   await click("button[data-dashboard-view=analysis]");await shot("inspection-night");
   await click("[data-theme-choice=day]");await viewport(1366,768);await shot("inspection-compact");
   await viewport(1440,900);await shot("inspection-day");
   await analyse();assert.equal(await p.evaluate(()=>pcDemo.job().cache_hit),true);
   await p.setInputFiles("#file-input",path.resolve("data/raw_photos/P001_harvest_tray_84ef4220.jpg"));
   await wait(()=>state.ready&&state.source.kind==="image");
   assert.equal(await p.evaluate(()=>!pcDemo.job()&&!state.results.length&&!document.getElementById("pc-short").value),true);
   await analyse();await wait(()=>state.drawingReady);
   await shot("segmentation");await click("#image-zoom-in");await click("#color-mode-compare");await shot("zoom");await click("#image-zoom-reset");console.log("image",await p.evaluate(()=>state.results[0].response.objects.length));
   await click("button[data-dashboard-view=prediction]");
   assert.equal(await $("#pc-projection").isVisible(),false);assert.equal(await $("#v7-prospect").isVisible(),true);
  }
  assert.deepEqual(errors,[]);
 }catch(e){console.error(e);await p.screenshot({path:path.join(dest,"error.jpg")});throw e}
 finally{await browser.close()}
})().catch(()=>process.exitCode=1);
