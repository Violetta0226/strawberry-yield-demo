/* Linked result views reuse original images and SDK IDs. */
"use strict";
globalThis.v7Work=(()=>{
 const el=dashboardElement, job=()=>pcDemo.job(), result=()=>job()?.result;
 const item=()=>state.results[state.selected], obj=()=>selectedFruitObject()||item()?.response.objects?.[0];
 const counts=()=>state.results.reduce((s,it)=>s+it.response.objects.length,0);
 const action=(label,fn,cls="v7-link")=>{const b=el("button",cls,label);b.type="button";b.onclick=fn;return b;};
 function pathToFull(){
   selectDashboardView("analysis");
   if(pcDemo.canInspect()){
     $("pc-kind").value="full";$("pc-kind").dispatchEvent(new Event("change"));$("analyze").focus();
   }else $("file-input").click();
 }
 function refresh(){
   if(!document.documentElement.hasAttribute("data-v7-pc")){
     if(reviewMounted){
       document.querySelector(".review-action-rail").append(document.querySelector(".review-queue-section"));
       $("review-queue-title").textContent="疑似样本";
       if(["pending","done"].includes(filter.value))filter.value="all";
       for(const option of filter.options)if(["pending","done"].includes(option.value))option.hidden=true;
       renderReviewQueue();
     }
     return;
   }
   if(reviewMounted&&!document.querySelector(".review-frames-rail .review-queue-section")){
     queue.before(document.querySelector(".review-queue-section"));$("review-queue-title").textContent="复核队列";
     for(const option of filter.options)option.hidden=false;
     queueKey=null;
   }
   $("v7-ledger").hidden=!result();
   if(dashboardCurrent==="analysis")review();
   if(dashboardCurrent==="yield")quantity();
   if(dashboardCurrent==="prediction")prospect();
   if(!job())for(const type of ["yield","prediction"]){
     const target=$(type+"-brief");
     const message=state.running&&pcDemo.runningJob()?"全片归并后更新":type==="yield"?
       "待标定 · 需要去重结果与有效标尺":"采收量待计算 · 需要全片果实身份与采收依据";
     if(target.textContent!==message)target.replaceChildren(el("p","",message));
   }
 }
 const active=()=>document.documentElement.hasAttribute("data-v7-pc");
 const fruitClass=i=>["未成熟果","转色果","成熟果"][i]||"未分级";
 const label=o=>o?.maturity?.label==="immature"?"未成熟果":maturityLabel(o?.maturity);
 const num=dashboardNumber, mm=e=>e?.axis_mm?.map(v=>num(v,1)).join(" × ")+" mm";
 const time=it=>{const c=it.response.context;return state.source?.kind==="image"?"原始照片":
   [Number.isInteger(c.source_frame_index)?"F"+c.source_frame_index:"",Number.isFinite(c.timestamp_s)?observationTime(c.timestamp_s):""].filter(Boolean).join(" · ");};
 const px=o=>o?.measurements.filter(m=>m.unit==="px").map(m=>num(m.value,1)).join(" × ");
 const tag=(id,b)=>{b.id=id;return b;};
 const links=(...a)=>{const host=el("div","v7-links");host.append(...a);return host;};
 const go=view=>{if(selectDashboardView(view))window.scrollTo({top:0});};
 function observation(it,o){
   const figure=el("figure","v7-crop"),c=el("canvas"),note=el("figcaption");
   const [x,y,u,v]=o.bbox_xyxy,w=u-x,h=v-y,r=it.response;
   c.setAttribute("aria-label",o.id+" 原帧局部与分割轮廓");
   figure.append(c,note);
   // Native frame only. Bound the crop, expand context instead of enlarging a tiny instance.
   loadImage(it.previewURL).then(async image=>{
     if(image.naturalWidth!==r.context.width||image.naturalHeight!==r.context.height||
         !validFruitBox(o.bbox_xyxy)||u<=0||v<=0||x>=image.naturalWidth||y>=image.naturalHeight)throw Error();
     const span=Math.max(240,Math.ceil(w*1.6),Math.ceil(h*2.6));
     c.width=Math.min(image.naturalWidth,span);c.height=Math.min(image.naturalHeight,Math.round(span*.59));
     const left=Math.max(0,Math.min(image.naturalWidth-c.width,Math.round((x+u-c.width)/2)));
     const top=Math.max(0,Math.min(image.naturalHeight-c.height,Math.round((y+v-c.height)/2)));
     const ctx=c.getContext("2d");ctx.drawImage(image,left,top,c.width,c.height,0,0,c.width,c.height);
     await v7.prepare(r);ctx.translate(-left,-top);v7.mask(ctx,o);
     note.textContent=Math.min(w,h)<32?"小目标 · 细节不足以可靠观察":"原帧局部 · "+time(it);
   }).catch(()=>{c.hidden=true;note.textContent="无法核对原帧尺寸，请查看原图。";});
   return figure;
 }
 function facts(rows){
   const list=el("dl","v7-facts");
   for(const [k,v] of rows)if(v!=null&&v!=="")list.append(el("dt","",k),el("dd","",v));
   return list;
 }
 function inspector(it,o){
   if(!v7.supported(it.response)||state.mode!=="real")return false;
   const all=selectableFruitObjects(it.response),i=all.indexOf(o),e=pcDemo.entityFor(it.response,o);
   const move=d=>()=>setFruitSelection(it,all[(i+d+all.length)%all.length].id);
   const prev=tag("v7-prev",action("← 上一颗",move(-1))),next=tag("v7-next",action("下一颗 →",move(1)));
   prev.disabled=next.disabled=all.length<2;
   const info=el("div","v7-work v7-specimen");
   const official=pcCounts.number(e), clip=job(), times=clip?.timeline;
   const stamp=n=>Number.isFinite(times?.[n]?.source_s)?observationTime(times[n].source_s)+" · F"+n:null;
   const specimen=el("div","specimen-heading"),identity=el("div");
   identity.append(el("strong","",label(o)),el("span","","检测置信度 "+confidence(o.confidence)));
   if(official)identity.append(el("b","","全视频果实编号 "+official));
   else if(clip)identity.append(el("span","",e?"未入账 · 待核或排除":"无正式关联"));
   specimen.append(observation(it,o),identity);
   const ordinal=state.source.kind==="image"?"图中第 ":"当前帧第 ";
   info.append(links(prev,el("span","",ordinal+(i+1)+"/"+all.length+" 颗"),next),specimen,
     facts([["当前观测",time(it)],["全片成熟度",e?fruitClass(e.cls):null],
       ["首次出现",e?stamp(e.start):null],["最后出现",e?stamp(e.end):null],
       ["标定尺寸",e?.axis_mm?mm(e):null],
       ["条件估重",e?.display_estimate_g!=null?num(e.display_estimate_g,2)+" g":null],
       ["多视角范围",e?.range_g?.length?e.range_g.map(g=>num(g,2)).join(" – ")+" g":null],
       ["达熟概率峰值",e?.included?e.peak_date||e.peak_bin:null]]));
   if(!clip&&state.source.kind==="video")info.append(el("p","v7-caption","快速预览仅有帧内序号，完整巡检后可查看正式果号。"));
   if(e&&!e.axis_mm)info.append(el("p","v7-caption","缺少有效标尺，果重待标定。"));
   const controls=links(action("定位原图",()=>showSource(true)),tag("v7-yield-link",action("估算依据 ↗",()=>go("yield"))));
   if(Number.isInteger(e?.best))controls.prepend(tag("fruit-best",action("代表帧 F"+e.best,()=>pcDemo.locate(e.best,e.uid))));
   info.append(controls);
   $("fruit-inspector-close").textContent="返回统计";
   $("fruit-inspector-body").replaceChildren(info);
   return true;
 }
 function toReview(){
   if(!active()||!selectedFruitObject())return false;
   document.querySelector(".result-panel").scrollIntoView({block:"start"});
   $("review-instance-decision").focus({preventScroll:true});return true;
 }
 const gram=value=>Number.isFinite(value)?num(value,2)+" g":null;
 const summary=(title,reading,detail)=>{
   const box=el("div","v7-metric");
   box.append(el("span","",title),el("strong",typeof reading==="string"&&!/\d/.test(reading)?"v7-word":"",reading),el("small","",detail));
   return box;
 };
 const stage=o=>["immature","semi_ripe","ripe"].indexOf(o.maturity?.label);
 const scope=()=>pcDemo.synthetic()?"合成测试片 · 实际推理":state.source?.name||"本次观测";
 function series(title,unit,samples,empty){
   const section=el("section","v7-series"),group=el("div","v7-groups");
   section.append(el("h3","",title));
   const rows=samples.filter(d=>Number.isFinite(d.value));
   if(!rows.length){section.append(el("p","v7-caption",empty));return section;}
   const high=Math.max(...rows.map(r=>r.value)),low=Math.min(...rows.map(r=>r.value));
   const n=Math.min(6,Math.ceil(Math.sqrt(rows.length)));
   const step=Math.max(1,Math.ceil((high-Math.floor(low)+.001)/n));
   const frequencies=new Map();
   for(const row of rows){const bin=Math.floor((row.value-Math.floor(low))/step);frequencies.set(bin,(frequencies.get(bin)||0)+1);}
   const peak=Math.max(...frequencies.values());
   // Disjoint [left,right) classes. Retain source identifiers in the tooltip.
   for(let start=Math.floor(low);start<=high;start+=step){
     const bin=rows.filter(r=>r.value>=start&&r.value<start+step);
     const col=el("div","v7-bin"),bars=el("div","v7-bars");
     for(const k of [0,1,2,null]){
       const subset=bin.filter(r=>([0,1,2].includes(r.cls)?r.cls:null)===k);
       if(!subset.length)continue;
       const bar=el("span");bar.dataset.cls=k;bar.style.height=(subset.length/peak*100)+"%";
       bars.append(bar);
     }
     col.title=bin.map(d=>d.id+" · "+fruitClass(d.cls)+" · "+num(d.value,2)+" "+unit).join("\n")||"无样本";
     col.append(el("b","",String(bin.length)),bars,el("small","",start+"–"+(start+step)));
     group.append(col);
   }
   section.append(group,el("p","v7-caption",unit+" · "+rows.length+" 份量测 · 区间含左端，柱上为数量"));
   return section;
 }
 let displayed;
 function quantity(){
   const host=$("v7-yield"),cur=item(),o=obj(),r=result(),e=pcDemo.entityFor(cur?.response,o);
   if(displayed?.it===cur&&displayed?.o===o&&displayed?.r===r&&displayed?.source===state.source&&displayed?.running===state.running&&displayed?.ready===state.ready)return;
   displayed={it:cur,o,r,source:state.source,running:state.running,ready:state.ready};
   const lead=el("div","v7-lead"),body=el("div","v7-amounts");
   host.hidden=false;host.replaceChildren();
   const included=r?.entities.filter(d=>d.included)||[],valid=included.filter(d=>d.axis_mm?.length===2);
   const objects=cur?.response.objects||[],markers=cur?.response.markers?.length||0;
   const note=r?scope()+" · 全片 "+job().total+" 帧 · "+r.estimated+" 颗有条件估重 · 排除或待核 "+r.pending+" 颗":
     scope()+" · "+(cur?time(cur)+" · 独立帧，未跨帧去重":"尚无本次量测");
   $("yield-title").nextElementSibling.textContent=note;
   if(o)lead.append(observation(cur,o));
   if(r){
     const w=pcCounts.weight(r);
     body.append(summary("当前估计总重",gram(w.g)||"待标定","全片去重 "+r.n+" 颗 · "+w.n+" 颗可估重"),
       summary("单果平均估重",gram(w.average)||"待标定","仅包含已纳入且可估重的果实"),
       summary("当前单果",gram(e?.display_estimate_g)||"未估重",e?pcDemo.identityLabel(e)+" · "+fruitClass(e.cls):"当前帧未选中巡检实体"),
       summary("可见成熟果估重",gram(r.ripe_g)||"待标定","仅计合格量测，采收量需实采验证"));
   }else if(o){
     body.append(summary("当前果实 · 短轴 × 长轴",px(o)?px(o)+" px":"无量测",o.id+" · "+label(o)),
       summary("本帧识别",objects.length+" 颗","掩膜按原帧量测"),
       summary("码牌候选",markers+" 处","解码结果单独核验"));
   }
   if(body.childElementCount){lead.append(body);host.append(lead);}
   let detail=r?"码体黑边 "+num(r.side,1)+" mm"+(r.events.some(x=>x.action==="side")?"（人工修订）":"（名义值）")+" · 逐果 R18 条件估重。缺少植株与层架映射，不能据此推算棚产量。":
     state.running?"正在处理观测，完成后自动更新。":"实物尺寸与重量需要完整巡检和有效标尺。企业实测样本独立列示。";
   const flow=links(el("p","v7-caption",detail));
   if(!state.running)flow.append(r?action("查看巡检依据 ↓",()=>{$("v7-ledger").open=true;$("v7-ledger").scrollIntoView({block:"start"});}):
     action(pcDemo.canInspect()?"切换完整巡检 →":"导入 1080p / 30 fps 原片 →",pathToFull));
   host.append(flow);
   if(o||valid.length||r?.estimated){
     const plots=el("div","v7-distributions");
     const legend=el("p","v7-legend");
     for(const k of [0,1,2]){const l=el("span","",fruitClass(k));l.dataset.cls=k;legend.append(l);}
     const entries=valid.length?valid.map(d=>({cls:d.cls,value:d.axis_mm[0],id:pcDemo.identityLabel(d)})):
       objects.map(a=>({cls:stage(a),value:a.measurements.find(m=>m.name==="短轴")?.value,id:a.id}));
     plots.append(series(valid.length?"巡检短轴分布":"本帧短轴分布",valid.length?"mm":"px",entries,"缺少有效轮廓"),
       series("单果重量分布","g",included.map(d=>({cls:d.cls,value:d.display_estimate_g,id:pcDemo.identityLabel(d)})),
        r?"本片没有通过量测和估重条件的实体。可在逐果复核中核对标尺。":"采样仅提供可见轮廓。完成巡检后按成熟度汇总单果估重。"));
     plots.lastChild.append(legend);host.append(plots);
   }
 }
 let preview;
 function prospect(){
   const host=$("v7-prospect"),it=item(),o=obj(),r=result();
   host.hidden=!!r;
   $("prediction-title").nextElementSibling.textContent=scope()+(r?" · "+r.n+" 颗巡检实体 · 按归并成熟度估算":" · 单帧识别与整段预测分开统计");
   if(r||preview?.it===it&&preview?.o===o&&preview?.source===state.source&&preview?.ready===state.ready&&preview?.running===state.running)return;
   preview={it,o,source:state.source,ready:state.ready,running:state.running};
   const lead=el("div","v7-lead"),body=el("div","v7-forecast-guide");
   if(o)lead.append(observation(it,o));
   body.append(el("h3","",o?"本次观测 · "+o.id+"  "+label(o)+(px(o)?"  "+px(o)+" px":""):"逐果达熟时间与日分布"),
     el("p","",state.running&&pcDemo.runningJob()?"正在逐帧分析。结果归并完成后自动更新。":
     "D+7、D+14 需要整段巡检归并的果实身份。"+(pcDemo.canInspect()?"当前为独立采样。":"请选择原生 1920 × 1080、30 fps 的巡检视频。")));
   const controls=links(action("查看识别 →",()=>go("analysis")),action("核对标定依据 →",()=>go("yield")));
   if(!state.running)controls.prepend(action(pcDemo.canInspect()?"切换完整巡检":"导入巡检原片",pathToFull,"button primary"));
   body.append(controls);lead.append(body);host.replaceChildren(lead);
 }
 function forecast(e,prob,best){
   const host=$("pc-fruit-forecast"),curr=el("div","v7-current v7-work");
   host.replaceChildren(curr);
   if(!e){
     curr.append(el("p","","未关联到本片实体。可从列表选择已纳入的巡检果实。"),action("查看观测 →",()=>go("analysis")));return;
   }
   const copy=el("div","v7-current-copy");
   if(best)curr.append(observation(best.item,best.object));
   copy.append(el("span","","当前 · "+pcDemo.identityLabel(e)),el("strong","",fruitClass(e.cls)),
     el("p","v7-caption",[e.axis_mm?mm(e):null,gram(e.display_estimate_g),prob&&e.peak_bin?"达熟峰值 "+(e.peak_date||e.peak_bin):null].filter(Boolean).join(" · ")));
   if(best)copy.append(action("定位原帧 →",async()=>{
     go("analysis");
     if(state.results[best.index]===best.item&&await selectFrame(best.index))setFruitSelection(best.item,best.object.id);
   }));
   else copy.append(el("p","v7-caption","返回的关键帧无此果实图像"));
   curr.append(copy);
   if(!prob){
     const alert=el("div","v7-work");
     alert.append(el("p","",e.included?"该实体未分级，无法分配达熟概率。":"该实体未纳入本次预测。"),
       action("查看逐果复核 →",()=>{go("analysis");$("pc-entity").value=e.uid;$("pc-entity").dispatchEvent(new Event("change"));$("pc-review").scrollIntoView({block:"start"});}));
     host.append(alert);return;
   }
   for(const d of [7,14]){
     const part=prob.p.slice(0,d+1);
     const probability=part.length===d+1&&part.every(Number.isFinite)?part.reduce((n,x)=>n+x,0):null;
     host.append(summary("D+"+d+" · 累计达熟概率",probability==null?"待计算":num(100*probability,1)+"%",
       "含 D0 已熟 · 同一果实的阶段估计"));
   }
 }
 function periods(r){
   const host=$("v7-periods");host.replaceChildren();
   const outlook=pcCounts.harvest(r);
   for(const [d,p] of [[7,outlook.week],[14,outlook.fortnight]]){
     host.append(summary("D1 – D"+d+" · 新增达熟",p.n!=null?num(p.n,3)+" 颗":"待计算",
       p.weight!=null?"累计条件重量 "+gram(p.weight):"预计采收量待计算"));
   }
   const peak=outlook.days;
   const when=peak.length>2?"多个并列日期":peak.map(n=>"D+"+n).join(" / ");
   host.append(summary("预计采收高峰","待计算",when?"首次达熟高峰 "+when+" · 缺少采收记录":"缺少可核验的采收计划与记录"));
 }
 // Frame decisions are session annotations. They never edit detector records or SDK revisions.
 const history=[],queue=tag("v7-queue",el("div","v7-work")),crop=tag("v7-review-crop",el("div","v7-work"));
 let reviewMounted=false,cropObject,queueKey,page=0,visible=[];
 const filter=$("review-queue-filter"),undo=tag("v7-undo",action("撤销上一步",async()=>{
   const last=history.pop();if(!last||!state.results.includes(last.it))return;
   last.it.review=last.snapshot;refreshFrameReviewBadge(last.it);
   await locate({it:last.it,o:last.o});
   if(item()===last.it){renderDetails(last.it.response);renderReviewControls(last.it);renderFruitInspector();queueDashboardRefresh();}
 }));
 const change=val=>()=>{const o=selectedFruitObject();if(o)setInstanceReview(item(),o.id,val);};
 const accept=tag("v7-accept",action("确认正确",change("accepted"),"button primary")),
   reject=tag("v7-reject",action("标记误检",change("false_positive"),"button secondary")),
   ignore=tag("v7-ignore",action("忽略",change("ignored"),"button secondary"));
 const previous=tag("v7-back",action("← 上一条",()=>step(-1))),next=tag("v7-forward",action("下一条 →",()=>step(1)));
 function mountReview(){
   if(reviewMounted)return;reviewMounted=true;
   const rail=document.querySelector(".review-frames-rail"),original=el("details","v7-records");
   original.append(el("summary","","按关键帧浏览"),...rail.children);
   const filters=document.querySelector(".review-queue-section");
   rail.append(filters,queue,original);
   $("review-queue-title").textContent="复核队列";
   filters.querySelector(".review-queue-explain").textContent="低分只用于筛查，误检需人工核对。";
   filter.add(new Option("待复核","pending"));filter.add(new Option("已处理","done"));
   filter.onchange=()=>{page=0;queueKey=null;review();};
   const middle=document.querySelector(".review-result-rail"),tech=el("details","v7-records");
   tech.append(el("summary","","实例量测、码牌与技术详情"),$("result-warning"),middle.querySelector(".table-wrap"),$("marker-details"),$("result-notes"));
   middle.append(crop,tech);
   const actions=tag("v7-decisions",links(accept,reject,ignore,action("补充漏检",()=>$("review-missed-notes").focus())));
   $("review-instance-actions").before(tag("v7-walk",links(previous,undo,next)),actions);
 }
 function remember(it,field){
   if(!v7.supported(it.response))return;
   const prev=history.at(-1);
   const typing=field&&field.endsWith("_notes");
   if(typing&&prev?.field===field&&prev.it===it&&Date.now()-prev.when<1800){prev.when=Date.now();return;}
   history.push({it,field,when:Date.now(),o:selectedFruitObject(),snapshot:structuredClone(it.review)});
   if(history.length>50)history.shift();
 }
 async function locate({it,o}){
   const index=state.results.indexOf(it);if(index<0)return;
   if((item()!==it||!state.drawingReady)&&!await selectFrame(index))return;
   if(item()!==it)return;
   if(o)setFruitSelection(it,o.id);else clearFruitSelection();
   review();
 }
 function step(delta){
   const current=visible.findIndex(row=>row.it===item()&&row.o===selectedFruitObject());
   if(!visible.length)return;
   void locate(visible[current<0?delta<0?visible.length-1:0:(current+delta+visible.length)%visible.length]);
 }
 function thumbnail(it,o){
   const crop=el("span","v7-thumb"),image=el("img");image.alt="";image.src=it.previewURL;
   if(o){
     const {width,height}=it.response.context,[x,y,u,v]=o.bbox_xyxy;
     const side=Math.min(width,height,Math.max(84,Math.ceil(Math.max(u-x,v-y)*1.9)));
     const offset=(a,b,max)=>Math.max(0,Math.min(max-side,(a+b-side)/2));
     Object.assign(image.style,{width:(100*width/side)+"%",height:(100*height/side)+"%",
       left:(-100*offset(x,u,width)/side)+"%",top:(-100*offset(y,v,height)/side)+"%"});
   }
   crop.append(image);return crop;
 }
 function review(){
   if(!active())return false;
   mountReview();
   const it=item(),o=selectedFruitObject(),cut=reviewThreshold();
   const key=[state.results.length,state.selected,o?.id,filter.value,cut,history.length,it?.review?.updated_at].join("|");
   if(key===queueKey)return true;
   queueKey=key;
   const rows=[];
   for(const rec of state.results){
     const annotations=rec.review;
     if(annotations?.missed_detection_notes?.trim())rows.push({it:rec,o:null,kind:"missed",detail:"漏检备注"});
     for(const fruit of selectableFruitObjects(rec.response)){
       const decision=annotations?.object_reviews?.[fruit.id]||"pending";
       const kind=decision==="false_positive"?"false":decision==="accepted"||decision==="ignored"?"done":
         Number.isFinite(fruit.confidence)&&fruit.confidence<cut?"low":"pending";
       rows.push({it:rec,o:fruit,kind,detail:(kind==="low"?"低分 · ":"")+instanceReviewLabels[decision]});
     }
   }
   visible=rows.filter(row=>filter.value==="all"||row.kind===filter.value||filter.value==="pending"&&["low","false","missed"].includes(row.kind));
   const pos=visible.findIndex(row=>row.it===it&&row.o===o);
   if(pos>=0)page=Math.floor(pos/8);
   page=Math.min(page,Math.max(0,Math.ceil(visible.length/8)-1));
   const draw=()=>{
     queue.replaceChildren();
     const list=el("div","v7-list");
     for(const row of visible.slice(page*8,page*8+8)){
       const b=action("",()=>locate(row),"v7-row");
       b.setAttribute("aria-pressed",String(row.o===o&&row.it===it));
       const meta=el("span");
       meta.append(el("b","",row.o?label(row.o)+" · "+confidence(row.o.confidence):"疑似漏检"),
         el("small","",[time(row.it),row.o?.id,row.detail].filter(Boolean).join(" · ")));
       b.append(thumbnail(row.it,row.o),meta);list.append(b);
     }
     if(visible.length>8){
       const back=action("上页",()=>{page--;draw();}),forward=action("下页",()=>{page++;draw();});
       back.disabled=page===0;forward.disabled=(page+1)*8>=visible.length;
       queue.append(links(back,el("span","",(page+1)+" / "+Math.ceil(visible.length/8)),forward));
     }
     if(!visible.length)list.append(el("p","v7-caption",rows.length?"此筛选条件下没有样本。":"可按关键帧浏览原始画面。"));
     queue.append(list);
     const chosen=list.querySelector('[aria-pressed="true"]');
     if(chosen)list.scrollTop=chosen.offsetTop-list.offsetTop-90;
   };
   draw();dashboardText("review-queue-count",visible.length+" 项");
   undo.disabled=!history.length;
   previous.disabled=next.disabled=!visible.length||visible.length===1&&pos===0;
   accept.disabled=reject.disabled=ignore.disabled=!o;
   $("v7-decisions").lastChild.disabled=!it||!availableCounts(it.response);
   if(cropObject!==o||!o){
     cropObject=o;crop.replaceChildren();
     if(o)crop.append(observation(it,o),el("div","v7-annotation"));
     else crop.append(el("p","v7-caption",it?.response.objects.length?"选择左侧样本，核对局部轮廓与模型结果。":"原始画面可供人工核查。"));
   }
   if(o){
     const correction=it.review?.object_maturity_corrections?.[o.id];
     crop.lastChild.replaceChildren(el("strong","",label(o)+"  "+confidence(o.confidence)),
       el("p","v7-caption",time(it)+" · "+o.id+" · 原始模型结果"),
       el("p","",instanceReviewLabels[it.review?.object_reviews?.[o.id]||"pending"]+(correction?" · 人工类别 "+maturityCorrectionChoices[correction]:"")));
   }
   return true;
 }
 function reset(){
   history.length=0;queueKey=cropObject=null;visible=[];page=0;queue.replaceChildren();crop.replaceChildren();
   for(const type of ["yield","prediction"]){
     if(!$(type+"-demo-content").hidden)$(type+"-demo-toggle").click();
   }
   preview=displayed=null;$("v7-prospect").replaceChildren();$("v7-yield").replaceChildren();$("v7-ledger").open=false;}
 return {refresh,reset,inspector,toReview,observation,forecast,periods,remember,review};
})();
