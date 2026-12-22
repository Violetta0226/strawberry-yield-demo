/* UI uses immutable SDK observations. All mask operations are in native frame coordinates. */
"use strict";
globalThis.v7=(()=>{
 const canvas=$("result-canvas"), viewer=$("viewer"), raw=$("source-video"), tip=$("fruit-tip");
 const frame=()=>state.results[state.selected]?.response;
 const supported=r=>r?.adapter?.profile==="pc-sdk-1";
 const masks=new WeakMap(),seen=new Set();
 let pulse=null, tick=0;
 const track=(r,o)=>pcCounts.number(pcDemo.entityFor(r,o));
 const trackVisible=()=>$("show-track-ids").checked&&!!pcDemo.job()?.result.identity;
 const colors={
   immature:["#72cf69","#225f35","未成熟"],
   semi_ripe:["#ffb335","#844308","转色"],
   ripe:["#ff5b60","#a32636","成熟"]
 };
 const color=o=>colors[o.maturity?.label]||["#f8f6e4","#30493b","未定"];
 const buttons=[...document.querySelectorAll("[data-layer]")];
 const visible=()=>state.drawingReady && !canvas.hidden && supported(frame());
 const pixels=(r)=>Math.max(1,Math.max(r.context.width/(viewer.clientWidth||960),r.context.height/(viewer.clientHeight||540)));
 let hover=null, replay=false, timer=null, generation=0;
 async function prepare(r){
   let failures=0;
   await Promise.all(r.objects.filter(o=>o.mask).map(async o=>{
     if(!masks.has(o)){
       masks.set(o,loadImage("data:image/png;base64,"+o.mask.png_base64).then(image=>{
         const w=image.naturalWidth,h=image.naturalHeight;
         const {ctx,canvas:layer}=prepareCanvas(w,h,true);
         ctx.drawImage(image,0,0);
         const data=ctx.getImageData(0,0,w,h), a=data.data;
         const tone=color(o)[0], rgb=[1,3,5].map(i=>parseInt(tone.slice(i,i+2),16));
         // Inner edge only. Never dilate the supplied ROI.
         const stride=Math.max(1,Math.min(Math.round(pixels(r)*1.25),Math.ceil(Math.min(w,h)/8)));
         for(let y=0;y<h;y++)for(let x=0;x<w;x++){
           const i=(x+y*w)*4;
           if(!a[i+3])continue;
           const edge=x<stride||x>=w-stride||y<stride||y>=h-stride||
             !a[i-4*stride+3]||!a[i+4*stride+3]||!a[i-4*w*stride+3]||!a[i+4*w*stride+3];
           a[i]=rgb[0];a[i+1]=rgb[1];a[i+2]=rgb[2];a[i+3]=edge?228:49;
         }
         ctx.putImageData(data,0,0);
         const edge=prepareCanvas(w,h,true);
         const outline=new ImageData(new Uint8ClampedArray(a),w,h);
         for(let i=3;i<a.length;i+=4){
           if(a[i]===228)outline.data[i-3]=outline.data[i-2]=outline.data[i-1]=255;
           else outline.data[i]=0;
         }
         edge.ctx.putImageData(outline,0,0);
         const entry={layer,a,w,h,edge:edge.canvas};masks.set(o,entry);return entry;
       }).catch(()=>{masks.delete(o);return null;}));
     }
     if(!await masks.get(o))failures++;
   }));
   return failures;
 }
 function hit(r,p){
   if(!p||!supported(r))return null;
   return r.objects.filter(o=>{
     const m=masks.get(o);if(!m?.a)return false;
     const [x,y]=o.mask.roi,i=Math.floor(p.x)-x,j=Math.floor(p.y)-y;
     return i>=0&&i<m.w&&j>=0&&j<m.h&&m.a[4*(i+j*m.w)+3];
   }).sort((a,b)=>masks.get(a).a.length-masks.get(b).a.length)[0]||null;
 }
 function mask(ctx,o,lit=false){
   const entry=masks.get(o);
   if(!entry?.layer)return;
   const [x,y]=o.mask.roi;
   ctx.drawImage(entry.layer,x,y);
   if(lit)ctx.drawImage(entry.layer,x,y);
 }
 function paint(ctx,r,opt,active=null,accent=null){
   if(!opt.enabled)return;
   const w=r.context.width,h=r.context.height,u=pixels(r);
   const zones=r.objects.map(o=>o.bbox_xyxy).filter(Boolean);
   const ids=new Map();
   if(trackVisible())for(const o of r.objects){
     const id=track(r,o);if(id)ids.set(o,id);
   }
   // Stable label order by confirmed number. Never number a temporary track or frame-local ID.
   const fruit=[...r.objects].sort((a,b)=>Number(b===active)-Number(a===active)||
     (ids.has(a)&&ids.has(b)?ids.get(a).localeCompare(ids.get(b)):Number(ids.has(b))-Number(ids.has(a)))||
     b.confidence-a.confidence);
   const dense=fruit.length>6;
   ctx.save();
   ctx.lineJoin="round";ctx.font='600 '+(12*u)+'px "Microsoft YaHei", sans-serif';ctx.textBaseline="middle";
   const boxes=[];
   // Test all four sides, protecting every fruit and previously placed label.
   function label(text,rect,fill){
     const [l,t,right,b]=rect,mx=(l+right)/2,my=(t+b)/2;
     const tw=ctx.measureText(text).width+12*u,th=20*u,g=4*u;
     if(tw>w||th>h)return false;
     for(const [x0,y0] of [[mx-tw/2,t-g-th],[mx-tw/2,b+g],[right+g,my-th/2],[l-g-tw,my-th/2],[l,t-th-g],[right-tw,b+g]]){
       const x=Math.max(0,Math.min(x0,w-tw)),y=Math.max(0,Math.min(y0,h-th));
       if(zones.some(([a,b,c,d])=>a<x+tw+u&&b<y+th+u&&c>x-u&&d>y-u))continue;
       const area=[x,y,x+tw,y+th];zones.push(area);boxes.push(area);
       ctx.fillStyle=fill;ctx.beginPath();ctx.roundRect(x,y,tw,th,3*u);ctx.fill();
       ctx.fillStyle="#fff";ctx.fillText(text,x+6*u,y+th/2);return true;
     }
     return false;
   }
   for(const o of fruit){
     const [stroke]=color(o),[x,y,a,b]=o.bbox_xyxy;
     if(opt.mask)mask(ctx,o,o===active);
     if(accent?.objects.has(o)&&opt.mask){
       const m=masks.get(o);
       if(m?.edge){ctx.save();ctx.globalAlpha=accent.opacity;ctx.drawImage(m.edge,o.mask.roi[0],o.mask.roi[1]);ctx.restore();}
     }
     if(opt.box || o===active&&(opt.mask||opt.box)){
       ctx.lineWidth=(o===active?2.15:1.25+(accent?.objects.has(o)?accent.opacity:0))*u;
       ctx.strokeStyle=o===active?"#fffde4":stroke;
       ctx.strokeRect(x,y,a-x,b-y);
     }
   }
   if(opt.markers)for(const marker of r.markers){
     const pts=marker.corners;
     ctx.strokeStyle="#28d5ea";ctx.lineWidth=1.7*u;ctx.beginPath();
     pts.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();ctx.stroke();
     const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]);
     const rect=[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
     zones.push(rect);label("码牌 "+marker.marker_id_candidate,rect,"#075a70");
   }
   const shown=new Set();
   if(opt.box||opt.mask)for(const o of fruit){
     const [x,y,a,b]=o.bbox_xyxy;
     const id=ids.get(o);
     if(id&&shown.has(id))continue;
     if(!id&&o!==active&&!opt.confidence&&(o.confidence<.5||Math.min(a-x,b-y)<9*u||dense&&boxes.length>=5))continue;
     const [,bg,name]=color(o);
     const title=(id?id+" ":"")+name;
     if(label(title+(opt.confidence?" "+confidence(o.confidence):""),o.bbox_xyxy,bg)||
        id&&label(id,o.bbox_xyxy,bg))shown.add(id);
   }
   ctx.restore();
   return boxes;
 }
 function highlight(){
   if(!visible())return false;
   viewer.querySelector(".fruit-highlight-layer")?.setAttribute("hidden","");
   const ctx=canvas.getContext("2d");
   ctx.clearRect(0,0,canvas.width,canvas.height);
   const r=frame(),opts=overlayOptions();
   if(opts.enabled&&(opts.box||opts.mask)&&pcDemo.job()?.result.identity){
     const objects=new Set();
     for(const o of r.objects){
       const id=track(r,o);
       if(id&&!seen.has(id)){seen.add(id);objects.add(o);}
     }
     if(objects.size&&!matchMedia("(prefers-reduced-motion: reduce)").matches)pulse={r,objects,start:clockMS()};
   }
   cancelAnimationFrame(tick);
   if(pulse?.r===r&&clockMS()-pulse.start<230){
     pulse.opacity=1-(clockMS()-pulse.start)/230;
     tick=requestAnimationFrame(highlight);
   }else pulse=null;
   paint(ctx,r,opts,hover||selectedFruitObject(),pulse);
   return true;
 }
 function leave(){if(hover){hover=null;highlight();}tip.hidden=true;}
 let pendingHover=0;
 canvas.addEventListener("pointermove",e=>{
   if(!visible()||e.buttons||!overlayOptions().enabled||replay){leave();return;}
   cancelAnimationFrame(pendingHover);
   pendingHover=requestAnimationFrame(()=>{
     if(!visible())return;
     const p=containedSourcePoint(canvas.getBoundingClientRect(),canvas.width,canvas.height,e.clientX,e.clientY);
     const obj=hit(frame(),p)||fruitHitTest(frame().objects,p);
     if(obj!==hover){hover=obj;highlight();}
     if(!obj){tip.hidden=true;return;}
     const box=viewer.getBoundingClientRect();
     tip.textContent=[trackVisible()?track(frame(),obj):null,color(obj)[2],confidence(obj.confidence),"帧内 "+obj.id].filter(Boolean).join(" · ");
     tip.hidden=false;
     tip.style.left=Math.max(6,Math.min(box.width-tip.offsetWidth-6,e.clientX-box.left+14))+"px";
     tip.style.top=Math.max(6,e.clientY-box.top-38)+"px";
   });
 });
 canvas.addEventListener("pointerleave",()=>{cancelAnimationFrame(pendingHover);leave();});
 function controls(){
   const can=capabilities(frame());
   if(supported(frame()))document.querySelector(".stats-total small").textContent=canvas.hidden?"所选关键帧":"当前帧";
   const layer=!$("show-overlay").checked?"raw":$("show-box").checked?$("show-mask").checked?"both":"box":$("show-mask").checked?"mask":"raw";
   for(const b of buttons){
     b.disabled=b.dataset.layer==="both"?!(can.detection&&can.segmentation):b.dataset.layer==="box"?!can.detection:b.dataset.layer==="mask"?!can.segmentation:false;
     b.setAttribute("aria-pressed",String(b.dataset.layer===layer));
   }
   $("marker-toggle").hidden=!can.markers;
   $("play-results").hidden=state.running||state.results.length<2||state.source?.kind!=="video";
   if(!visible()||hover&&!frame()?.objects?.includes(hover))leave();
 }
 for(const b of buttons)b.addEventListener("click",()=>{
   const kind=b.dataset.layer;
   $("show-overlay").checked=kind!=="raw";
   $("show-box").checked=kind==="box"||kind==="both";
   $("show-mask").checked=kind==="mask"||kind==="both";
   controls();leave();
   if(state.selected>=0)void selectFrame(state.selected,false);
 });
 $("show-track-ids").addEventListener("change",()=>{leave();highlight();});
 $("v7-marker").addEventListener("change",()=>{if(state.selected>=0)void selectFrame(state.selected,false);});
 function stopReplay(){
   replay=false;generation++;clearTimeout(timer);
   $("play-results").textContent="回放关键帧";
 }
 $("play-results").addEventListener("click",()=>{
   if(replay)return stopReplay();
   if(state.running||!state.results.length)return;
   leave();raw.pause();replay=true;
   $("play-results").textContent="暂停回放";
   const token=++generation,items=state.results;
   let i=state.selected>=0 && state.selected<items.length-1?state.selected:0;
   async function next(){
     if(token!==generation||items!==state.results)return;
     const t=clockMS(), item=items[i];
     if(!await selectFrame(i,false)||token!==generation){if(token===generation)stopReplay();return;}
     dashboardText("viewer-note","缓存关键帧回放 · "+observationTime(item.response.context.timestamp_s));
     if(++i===items.length)return stopReplay();
     timer=setTimeout(next,Math.max(25,960-(clockMS()-t)));
   }
   void next();
 });
 $("v7-retry").addEventListener("click",()=>{if(!state.running)void analyze();});
 function reset(){seen.clear();pulse=null;cancelAnimationFrame(tick);stopReplay();hover=null;tip.hidden=true;globalThis.v7Work?.reset();}

 const stages={initializing:"初始化模型",weights:"加载权重",warmup:"模型预热",processing:"识别中",decoding:"读取画面",postprocessing:"整理分割结果"};
 const time=n=>Number.isFinite(n)?(n>=1000?(n/1000).toFixed(2)+" s":n.toFixed(1)+" ms"):"";
 let polling=false, sampledRuntime=null;
 function displayMetrics(){
   const job=pcDemo.job(), m=state.operation.metrics||{}, p=frame()?.performance||{};
   const first=state.results[0]?.response.performance || {};
   const s=job?.stats||p, cold=job?.stats||first, backend=job?.inference||p;
   const items=[], add=(name,value)=>{if(value)items.push(name+" "+value);};
   add("后端",backend.engine?[backend.gpu||backend.device||"CPU",backend.engine,backend.precision].join(" · "):null);
   add("缓存",job?.cache_hit||p.cache_hit?"命中，未执行新推理":state.results.length?"本次计算":"待分析");
   if(state.source?.width)add("原始画幅",state.source.width+" × "+state.source.height+(state.operation.pcFit?" · 等比适配至 1080p，仅作识别参考":""));
   if(job?.cache_hit)add("以下为原巡检记录",time(job.elapsed_s*1000));
   add("首次初始化",time(cold.backend_ms));add("载入",time(cold.load_ms));add("预热",time(cold.warm_ms));
   add("视频解码",time(s.video_decode_ms));add("当前帧解码",time(p.decode_ms));add("画幅适配",time(p.fit_ms));
   add("预处理",time(s.preprocess_ms));add("网络前向",time(s.inference_ms));
   if(s.network_fps)add("纯前向",s.network_fps.toFixed(2)+" FPS");
   add("后处理与封装",time(s.post_total_ms));add("量测与掩膜输出",time(p.output_ms));
   add("前端取帧",time(m.acquire_ms));add("PNG 编码",time(m.encode_ms));
   add("请求往返与解析（扣除服务计时）",time(m.transport_and_parse_ms));
   add("提交原片",time(m.submit_ms));add("索引原帧",time(s.index_ms));add("关键帧结果传输",time(m.read_ms));
   add("画面提交",time(m.render_ms));add("端到端",time(m.total_ms));
   if(m.total_ms && !job?.cache_hit && !m.hits)add("端到端处理率",((job?.total||state.results.length)*1000/m.total_ms).toFixed(2)+" FPS");
   if(state.source?.source_fps)add("原片帧率",state.source.source_fps.toFixed(2)+" FPS");
   const node=$("timing-list");
   node.replaceChildren(...items.map(t=>dashboardElement("span","",t)));
   if(items.length)node.append(dashboardElement("small","",job?"计算时间按整片累计。解码、前向、关联可并行。":"模型耗时对应所选帧，初始化和浏览器耗时按任务统计。预取与推理重叠。"));
 }
 function progress(){
   pcCounts.line();
   const job=pcDemo.job(),work=pcDemo.runningJob(),m=state.operation.metrics;
   const op=state.operation,full=work||job;
   const passed=Number.isFinite(op.startedAt)?(clockMS()-op.startedAt)/1000:0;
   const source=pcDemo.synthetic()?"合成测试 · ":"";
   let msg="";
   if(state.running){
     const stage=(full?$("model-phase").textContent:stages[sampledRuntime]||$("model-phase").textContent);
     const eta=full&&work.processed>=8&&work.processed<work.total&&work.phase==="processing"?
       " · 余帧约 "+Math.ceil((work.total-work.processed)*work.elapsed_s/work.processed)+" 秒":"";
     const stale=!full&&op.submitted>op.processed&&passed-((op.lastMeasuredAt||op.startedAt)-op.startedAt)/1000>45;
     msg=(state.stopRequested?"正在取消":stage)+" · "+passed.toFixed(0)+" 秒"+eta+(stale?" · 请检查运行详情，可取消后重试":"");
     if(!full&&op.phase==="model_loading"&&!op.processed)$("inference-progress").removeAttribute("value");
   }else if(op.phase==="error"||op.phase==="cancelled"){
     msg=op.phase==="cancelled"?"已取消 · 保留已完成画面":"本次分析未完成";
   }else if(job)msg="全片 "+job.total+" 帧 · "+job.frames.length+" 个关键帧";
   else if(state.results.length){
     const done=state.source?.kind==="video"?"快速预览":"识别完成";
     msg=state.mode==="demo"?"已确认档案回放":done+" · "+state.results.length+" 帧";
   }else msg=state.ready?(state.source.kind==="video"?pcDemo.isFull()?"全片逐帧处理":"原片播放 · 采样分析独立运行":"原始画面"):"等待载入";
   dashboardText("run-summary",source+msg);
   $("v7-retry").hidden=state.running||!["error","cancelled"].includes(op.phase);
   if(m?.hits||job?.cache_hit){
     dashboardText("inference-fps","缓存");document.querySelector(".run-throughput span").textContent="复用结果，不计算推理帧率";
   }
   if($("run-details").open)displayMetrics();
   controls();
 }
 $("run-details").addEventListener("toggle",displayMetrics);
 setInterval(async()=>{
   if(!state.running){sampledRuntime=null;return;}
   const op=state.operation;
   progress();
   if(polling||pcDemo.runningJob()||state.service?.adapter?.profile!=="pc-sdk-1")return;
   polling=true;
   try{
     const r=await fetch("/api/pc/runtime",{cache:"no-store",signal:AbortSignal.timeout(3000)});
     const data=await r.json();
     if(state.operation===op&&state.running)sampledRuntime=data.stage;
   }catch{sampledRuntime=null;}finally{polling=false;}
 },500);
 function countScope(){
   const r=frame(), job=pcDemo.job(), host=$("count-scope");
   pcCounts.render();
   host.replaceChildren();
   const extra=$("selected-measurements");
   extra.replaceChildren();
   if(!supported(r))return;
   const o=selectedFruitObject();
   if(o){
     const entity=pcDemo.entityFor(r,o),t=pcDemo.formalLink(r,o)?.T;
     const area=o.measurements.find(m=>m.name==="mask_area")?.value;
     const axes=o.measurements.filter(m=>m.unit==="px").map(m=>dashboardNumber(m.value,1));
     const [x,y,u,v]=o.bbox_xyxy;
     extra.textContent=["当前单果 · 帧内 "+o.id,entity?pcDemo.identityLabel(entity):null,t!=null?"临时 T"+t:null,
       area!=null?"掩膜 "+area.toLocaleString()+" px²":null,"框 "+dashboardNumber(u-x,1)+" × "+dashboardNumber(v-y,1)+" px",
       axes.length?"短轴 × 长轴 "+axes.join(" × ")+" px":null].filter(Boolean).join("　");
   }
   const info=job?.result;
   const fields=state.source?.kind==="image"?[]:[[job?"全片累计检出":"采样累计检出",(job?.stats?.instances??pcCounts.samples(state.results).observations)+" 次"]];
   if(info)fields.push(["全片待核或排除实体",info.pending+" 颗"]);
   const current=state.results[state.selected];
   const confirmed=r.objects.filter(o=>current.review?.object_reviews?.[o.id]==="accepted"&&
     (current.review.object_maturity_corrections?.[o.id]||o.maturity?.label)==="ripe");
   fields.push(["本帧人工确认成熟",confirmed.length+" 颗"]);
   for(const [name,val] of fields){
     const row=dashboardElement("div");row.append(dashboardElement("span","",name),dashboardElement("b","",val));host.append(row);
   }
   dashboardText("stats-confidence-basis","检测分数不代表准确率");
   document.querySelector(".stats-total small").textContent=canvas.hidden?"所选关键帧":"当前帧";
 }
 function dashboard(){
   const pc=state.mode==="real"&&state.service?.adapter?.profile==="pc-sdk-1";
   document.documentElement.toggleAttribute("data-v7-pc",pc);
   document.documentElement.toggleAttribute("data-v7-ready",!!frame());
   document.documentElement.toggleAttribute("data-v7-photo",pc&&state.source?.kind==="image");
   countScope();globalThis.v7Work?.refresh();controls();
 }
 function focus(on){
   document.documentElement.classList.toggle("showcase",on);
   $("focus-mode").setAttribute("aria-pressed",String(on));
   $("focus-mode").textContent=on?"退出专注":"专注展示";
   requestAnimationFrame(()=>{syncViewerState();highlight();});
 }
 $("focus-mode").onclick=()=>focus(!document.documentElement.classList.contains("showcase"));
 $("fullscreen").onclick=async()=>{
   try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}
   catch{dashboardText("run-summary","当前浏览器未允许全屏，可使用 F11");}
 };
 document.addEventListener("fullscreenchange",()=>{if(!document.fullscreenElement)focus(false);});
 document.addEventListener("keydown",e=>{
   if(e.defaultPrevented||e.isComposing)return;
   if(e.key==="Escape"){
     if(selectedFruitObject()){clearFruitSelection();return;}
     stopReplay();focus(false);if(document.fullscreenElement)void document.exitFullscreen();
   }
   if(!["ArrowRight","ArrowLeft"].includes(e.key)||!visible()||!selectedFruitObject()||
     e.ctrlKey||e.altKey||e.metaKey||e.target.closest("select,input,textarea,[contenteditable=true]")||
     $("fruit-inspector").offsetParent===null)return;
   const all=selectableFruitObjects(frame()),i=all.indexOf(selectedFruitObject());
   if(i>=0&&all.length>1){e.preventDefault();setFruitSelection(state.results[state.selected],all[(i+(e.key==="ArrowRight"?1:-1)+all.length)%all.length].id);}
 });
 window.addEventListener("resize",()=>{leave();highlight();});
 return {reset,progress,dashboard,controls,hit,highlight,paint,mask,prepare,supported,stopReplay,countScope};
})();
