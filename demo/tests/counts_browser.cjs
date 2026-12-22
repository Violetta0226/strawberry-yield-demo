// End-to-end on V001 and SDK-provided original rack.mp4, with real HTTP + model responses.
const {chromium}=require("playwright"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const out=path.resolve(__dirname,process.env.DEMO_CHECKS||"../checks/counts");
fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 const p=await browser.newPage({viewport:{width:1440,height:900}});
 const errors=[],checks={};
 p.on("pageerror",e=>{errors.push(e.message);console.error(e.stack?.slice(0,300))});
 p.on("dialog",d=>d.accept());
 const $=s=>p.locator(s),click=s=>$(s).click(), wait=(fn,arg,timeout=30000)=>p.waitForFunction(fn,arg,{timeout});
 const theme=m=>click("[data-theme-choice="+m+"]");
 const select=async i=>{
   await $(".frame-button").nth(i).click();await wait(n=>state.selected===n&&state.drawingReady&&state.pendingFrameIndex===-1,i);
   await p.mouse.move(0,0);await p.waitForTimeout(180);
 };
 const shot=async(name,width=1440,height=900)=>{
   await p.setViewportSize({width,height});await p.evaluate(()=>scrollTo(0,0));await p.mouse.move(0,0);await p.waitForTimeout(480);
   const info=await p.evaluate(()=>{
     const box=s=>document.querySelector(s).getBoundingClientRect();
     const baselines=["#input-title","#review-title","#video-title"].map(s=>Math.round(box(s).y));
     const sizes=["#video-total","#visible-total"].map(s=>parseFloat(getComputedStyle(document.querySelector(s)).fontSize));
     const over=[...document.querySelectorAll("#video-results *,#inspection-line,#fruit-inspector .v7-facts dd")].filter(n=>n.offsetWidth&&n.scrollWidth>n.clientWidth+2&&getComputedStyle(n).display!=="inline").map(e=>e.id||e.className);
     return {viewport:innerWidth,scroll:document.documentElement.scrollWidth,alignment:Math.abs(box("#viewer").left-box("#frame-strip").left)+Math.abs(box("#viewer").right-box("#frame-strip").right),baselines,sizes,over};
   });
   await p.screenshot({path:path.join(out,name+".jpg"),quality:94});
   assert.equal(info.scroll,info.viewport);assert.deepEqual(info.over,[],name+" text overflow");
   assert.ok(Math.max(...info.baselines)-Math.min(...info.baselines)<4,JSON.stringify(info));
   if(await $("#frame-strip").isVisible())assert.ok(info.alignment<1);
   assert.ok(info.sizes[0]>=48&&info.sizes[0]<=56&&info.sizes[1]>=20&&info.sizes[1]<=24);
   checks[name]=info;
 };
 const summary=()=>p.evaluate(()=>({
    n:document.querySelector("#video-total").textContent, ledger:!document.querySelector("#video-ledger").hidden,
    quantity:document.querySelector("#visible-total").textContent,frame:state.results[state.selected]?.response.context.source_frame_index,
    current:state.results[state.selected]?.response.objects.length,inspections:pcDemo.job()?.stats.instances,
    samples:pcCounts.samples(state.results),headline:document.querySelector("#preview-summary").textContent
 }));
 async function full(){
   await click(".advanced-controls>summary");await click("#pc-sample");
   await wait(()=>state.ready&&pcDemo.synthetic()&&pcDemo.isFull());await click(".advanced-controls>summary");
   await $("#pc-kind").selectOption("sample");
   await wait(()=>!document.querySelector("#full-action").hidden);
   assert.equal(await $("#full-action").textContent(),"开始完整巡检");
   await click("#full-action");await wait(()=>!!pcDemo.runningJob()?.id);
   const cached=await p.evaluate(()=>pcDemo.runningJob().cache_hit);
   if(!cached){
     await wait(()=>pcDemo.runningJob()?.processed>=3||!state.running,null,180000);
     if(await p.evaluate(()=>state.running&&pcDemo.runningJob().phase==="processing")){
       await shot("processing");
       assert.match(await $("#inspection-unique").innerText(),/待全片归并/);
       assert.match(await $("#inspection-visible").innerText(),/处理帧 F\d+ · \d+ 颗/);
       assert.equal(await $("#video-total").textContent(),"");
       await theme("night");await p.waitForTimeout(400);await theme("day");
     }
   }
   await wait(()=>!state.running,null,450000);
   await wait(()=>state.drawingReady&&document.querySelector("#video-total").textContent==="2");
   assert.equal(await p.evaluate(()=>pcDemo.job().result.home.n),2);
   await shot("full-day",1920,1080);await theme("night");await shot("full-night");
   await shot("full-compact",1366,768);await p.setViewportSize({width:1440,height:900});
   const confirmed=await p.evaluate(()=>{const j=pcDemo.job(),r=j.result;return {frames:j.total,observations:j.stats.instances,classes:r.home.classes,unknown:r.home.unknown,
     identities:r.entities.filter(e=>e.included).map(e=>[e.uid,e.official,e.start,e.end]),raw:state.results.map(it=>it.response.objects.length),
     visible:state.results.map(it=>it.response.objects.flatMap(o=>{const e=pcDemo.entityFor(it.response,o);return e?.included?[pcCounts.number(e)]:[]}))};});
   console.log("inspection",JSON.stringify(confirmed));checks.full=confirmed;
   assert.equal(confirmed.classes.reduce((a,b)=>a+b,0)+confirmed.unknown,2);assert.equal(confirmed.observations,204);
   for(const ids of confirmed.visible)assert.deepEqual(new Set(ids),new Set(["#001","#002"]));
   for(const i of [1,4,0]){
     await select(i);const s=await summary();assert.equal(s.n,"2");assert.equal(+s.quantity,s.current);assert.equal(s.inspections,204);
   }
   const overlay=()=>p.evaluate(()=>{
      const r=state.results[state.selected].response,{ctx}=prepareCanvas(r.context.width,r.context.height,true),labels=[];
      const fill=ctx.fillText.bind(ctx);ctx.fillText=(s,...arg)=>{labels.push(s);fill(s,...arg)};
      const boxes=v7.paint(ctx,r,overlayOptions(r));
      return {labels,collision:boxes.some(([l,t,u,v],i)=>boxes.slice(i+1).some(([a,b,x,y])=>l<x&&t<y&&u>a&&v>b))};
   });
   const on=await overlay();assert.ok(on.labels.some(s=>s.includes("#001")));assert.equal(on.collision,false);
   await click("#ids-toggle");assert.ok(!(await overlay()).labels.some(s=>s.includes("#")));await click("#ids-toggle");
   const pos=await p.evaluate(()=>{
     const r=state.results[state.selected].response,canvas=document.getElementById("result-canvas"),rect=canvas.getBoundingClientRect();
     const o=r.objects.find(o=>pcDemo.entityFor(r,o)?.official===1),[x,y,a,b]=o.bbox_xyxy,k=Math.min(rect.width/canvas.width,rect.height/canvas.height);
     return [rect.x+rect.width/2+(x+a-canvas.width)*k/2,rect.y+rect.height/2+(y+b-canvas.height)*k/2];
   });
   await p.mouse.click(...pos);await wait(()=>!!selectedFruitObject());
   assert.equal(await $("#video-ratio").isVisible(),true);
   assert.equal(await $("#frame-observation").isVisible(),false);
   assert.match(await $("#fruit-inspector").innerText(),/#001/);assert.match(await $("#fruit-inspector").innerText(),/首次出现/);
   await shot("fruit-night");await theme("day");await shot("fruit-day",1920,1080);
   const id=await p.evaluate(()=>state.selectedFruit.id);
   await p.keyboard.press("ArrowRight");await wait(x=>state.selectedFruit.id!==x,id);
   await p.keyboard.press("ArrowLeft");await wait(x=>state.selectedFruit.id===x,id);
   await click("#fruit-best");await wait(()=>state.results[state.selected].response.context.source_frame_index===pcDemo.job().result.entities.find(e=>e.official===1).best);
   await p.keyboard.press("Escape");await wait(()=>!state.selectedFruit);assert.equal(await $("#video-total").textContent(),"2");
   for(let k=0;k<2;k++){
     await select(0);await click("#play-results");
     await wait(()=>state.selected>=2);assert.equal((await summary()).n,"2");
     await wait(()=>document.getElementById("play-results").textContent==="回放关键帧");
     const s=await summary();assert.equal(s.n,"2");assert.equal(s.inspections,204);assert.equal(+s.quantity,s.current);
   }
   await click("#run-details summary");assert.match(await $("#run-details").innerText(),/全片累计检出\s*204 次/);
   await click("#run-details summary");await theme("day");
   await click(".advanced-controls>summary");await click("#pc-sample");await wait(()=>state.ready&&!pcDemo.synthetic());
   await click(".advanced-controls>summary");await wait(()=>!pcDemo.job()&&!state.results.length&&document.querySelector("#video-total").textContent==="");
   assert.equal(await $("#video-ledger").isVisible(),false);
   assert.equal(await $("#inspection-line").isVisible(),false);
 }
 async function quick(){
   assert.equal(await p.evaluate(()=>state.source.width),1280);assert.equal(await p.evaluate(()=>pcDemo.canInspect()),false);
   await click(".advanced-controls>summary");await $("#interval").fill("5");await $("#max-frames").fill("10");await click(".advanced-controls>summary");
   await click("#analyze");await wait(()=>!state.running,null,260000);
   await wait(()=>state.drawingReady);await select(2);
   const s=await summary(),counts=await p.evaluate(()=>state.results.map(it=>it.response.objects.length));
   console.log("V001",counts,s);checks.quick={counts,...s};
   assert.deepEqual(counts,[1,0,15,8,8,2,6,6,12,5]);
   assert.equal(counts.length,10);assert.equal(s.ledger,false);assert.equal(s.n,"");assert.equal(s.quantity,"15");
   assert.equal(s.headline,"已采样 10 帧 · 累计检出 "+counts.reduce((a,b)=>a+b,0)+" 次");
   assert.equal(await $("#show-track-ids").isDisabled(),true);assert.equal(await $("#run-details").getAttribute("open"),null);
   assert.equal(await $("#model-phase").innerText(),"快速预览完成");
   assert.deepEqual(await $("#visible-classes span").allTextContents(),["未成熟 8","转色 4","成熟 3"]);
   await theme("day");await shot("v001-day",1920,1080);await theme("night");await shot("v001-night");
   await select(1);const z=await summary();assert.equal(z.quantity,"0");assert.equal(z.headline,s.headline);
   await select(2);await click("#observation-queue");assert.equal(await $("#review-queue-filter").inputValue(),"pending");
   await click("#show-source");await wait(()=>document.querySelector("#frame-origin").textContent==="所选关键帧");
   await click("#show-source");await wait(()=>state.drawingReady);
   await theme("day");
 }
 try{
   await p.goto(process.env.DEMO_URL||"http://127.0.0.1:8765/");
   await wait(()=>state.ready);
   const mode=process.argv[2]||"all";
   if(mode!=="quick")await full();
   if(mode!=="full")await quick();
   assert.deepEqual(errors,[]);
   fs.writeFileSync(path.join(out,mode+"-checks.json"),JSON.stringify(checks,null,2));
   console.log("PASS",mode);
 }catch(e){console.error(e,await p.evaluate(()=>["pc-status","inspection-line","frame-origin","video-mode"].map(id=>document.getElementById(id)?.textContent)));await p.screenshot({path:path.join(out,"failed-"+process.argv[2]+".jpg")});throw e}
 finally{await browser.close();}
})().catch(()=>process.exitCode=1);
