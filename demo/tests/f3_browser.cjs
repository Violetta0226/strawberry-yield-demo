// Exercise only the SDK synthetic clip. Does not modify enterprise video jobs.
const {chromium}=require("playwright"),fs=require("node:fs"),path=require("node:path");
const assert=require("node:assert/strict"),{createHash,randomUUID}=require("node:crypto");
const out=path.resolve(__dirname,process.env.DEMO_CHECKS||"../checks/f3-1221");
fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 const errors=[],prompts=[],requests=[];
 const $=s=>page.locator(s), click=s=>$(s).click(), wait=(fn,arg)=>page.waitForFunction(fn,arg,{timeout:25000});
 page.on("pageerror",e=>{errors.push(e.message);console.error(e.message)});
 page.on("dialog",d=>{prompts.push(d.message());return d.accept()});
 page.on("request",req=>{if(req.url().endsWith("/revise"))requests.push(req.postDataJSON());});
 const shot=async(name,target)=>{
   await page.evaluate(s=>document.querySelector(s).scrollIntoView({block:"start"}),target);
   await page.waitForTimeout(500);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.screenshot({path:path.join(out,name+".jpg"),quality:89});
 };
 try{
   await page.goto(process.env.DEMO_URL||"http://127.0.0.1:8765/");
   await wait(()=>state.ready);
   assert.equal(await page.evaluate(()=>state.service.adapter.version),"2026.12.21");
   await click(".advanced-controls>summary");await click("#pc-sample");
   await wait(()=>state.ready&&pcDemo.isFull()&&pcDemo.synthetic());
   await click(".advanced-controls>summary");await click("#analyze");
   await page.waitForFunction(()=>!state.running,null,{timeout:360000});
   const data=()=>page.evaluate(()=>{const j=pcDemo.job(),r=j.result;return {id:j.id,rev:r.rev,n:r.n,video:r.video,sample:j.synthetic,ver:j.sdk_version,job:r.job,
     classes:r.classes,instances:j.stats.instances,priority:r.home.priority,total:j.total,status:r.reviews.R01?.status};});
   const first=await data(), base=new URL("/api/pc/"+first.id,page.url()).href;
   console.log("synthetic F3",first);
   assert.equal(first.sample,true);assert.equal(first.ver,"2026.12.21");
   assert.deepEqual([first.rev,first.n,first.priority,first.total,first.instances,first.classes],[0,2,2,60,204,[0,0,2]]);
   await click("#pc-review-link");
   await shot("f3-review",".result-panel");
   assert.equal(await $("#pc-events").inputValue(),"R01");
   await $("#pc-shots button").first().click();
   await wait(()=>state.selectedFruit?.id==="M0");
   assert.match(await $("#fruit-inspector-body").innerText(),/未入账/);
   assert.match(await $("#selected-measurements").textContent(),/UID 3/);
   assert.equal(await $("#pc-entity").inputValue(),"3");
   await $("#pc-number").fill("1");await click("#pc-find");
   await wait(()=>document.getElementById("pc-position").textContent.includes("正式 #1"));
   assert.equal(await $("#pc-entity").inputValue(),"1");
   assert.match(await $("#fruit-inspector-body").innerText(),/全视频果实编号 #001/);
   assert.match(await $("#selected-measurements").textContent(),/UID 1/);
   await shot("f3-official",".workspace");
   await $("#pc-index").fill("18");await click("#pc-jump");
   await wait(()=>state.results[state.selected]?.response.context.source_frame_index===18);
   assert.ok(await page.evaluate(()=>{
     const j=pcDemo.job(),f=state.results[state.selected].response;
     return f.context.pts===j.timeline[18].pts&&f.context.time_base===j.timeline[18].time_base&&
      j.frames.includes(18)&&j.frames.every((n,i)=>state.results[i].response.context.source_frame_index===n)&&
      f.objects.some(o=>pcDemo.entityFor(f,o)?.official===1);
   }));
   assert.equal((await data()).instances,204);
   await $("#pc-events").selectOption("R01");await $("#pc-verdict").selectOption("keep");
   const revision=async(n,button="#pc-apply")=>{
     await click(button);await wait(rev=>pcDemo.job().result.rev===rev,n);
     const [preview,saved]=requests.slice(-2);
     assert.equal(preview.preview,true);assert.equal(preview.request,saved.request);
     assert.deepEqual(preview.op,saved.op);assert.equal(saved.rev,n-1);
     assert.equal((await data()).rev,n);
   };
   await revision(1,"#pc-save-event");assert.equal((await data()).status,"keep");
   const saved=requests.at(-1);
   const again=await page.request.post(base+"/revise",{data:saved});
   assert.equal(again.status(),200);assert.equal((await again.json()).receipt.repeated,true);
   const stale=await page.request.post(base+"/revise",{data:{...saved,request:randomUUID()}});
   assert.equal(stale.status(),409);
   const invalid=await page.request.post(base+"/find",{data:{number:1,identity:saved.identity}});
   assert.equal(invalid.status(),409);
   await $("#pc-change").selectOption("undo");await revision(2);assert.equal((await data()).priority,2);
   await $("#pc-entity").selectOption("1");await $("#pc-change").selectOption("exclude");await revision(3);
   assert.equal(await $("#video-total").innerText(),"1");
   assert.equal((await data()).n,1);assert.match(await $("#pc-entity option:checked").innerText(),/未入账/);
   await $("#pc-change").selectOption("undo");await revision(4);
   assert.equal((await data()).n,2);assert.equal(await $("#video-total").innerText(),"2");assert.equal(prompts.length,4);
   assert.ok(prompts.every(t=>!t.includes("undefined")&&!t.includes("null")));
   const links=await $("#pc-downloads a").evaluateAll(nodes=>nodes.map(n=>[n.download,n.href]));
   assert.equal(links.length,8);
   const responses={};
   for(const [name,url] of links){
     assert.ok(url.endsWith("/"+first.job+"/v4/"+name));
     const response=await page.request.get(url);assert.equal(response.status(),200);responses[name]=await response.body();
   }
   const manifest=JSON.parse(responses["manifest.json"]),r=JSON.parse(responses["result.json"]);
   for(const [name,hash] of Object.entries(manifest.files))assert.equal(createHash("sha256").update(responses[name]).digest("hex"),hash);
   assert.deepEqual([r.rev,r.n,r.classes,r.home.priority,r.home.grams],[4,2,[0,0,2],2,null]);
   await click("#pc-refresh");await wait(()=>document.querySelector("#pc-revision-status").textContent.includes("已同步"));
   await click("[data-theme-choice=night]");await shot("f3-review-night",".result-panel");
   assert.deepEqual(errors,[]);console.log("PASS formal, PTS, event/fruit revision + undo, replay protection, 7 exports + manifest");
 }catch(e){
   console.error(e,await page.evaluate(()=>["pc-position","pc-revision-status","pc-status"].map(id=>document.getElementById(id)?.textContent)));
   await page.screenshot({path:path.join(out,"f3-failure.jpg")});throw e;
 }finally{await browser.close()}
})().catch(()=>process.exitCode=1);
