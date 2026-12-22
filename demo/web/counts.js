/* Three distinct measures. No progress event, frame or temporary track can increment the ledger. */
"use strict";
globalThis.pcCounts=(()=>{
  const categories=["未成熟果","转色果","成熟果","未定类别"];
  const labels=["未成熟","转色","成熟","未定"];
  const valid=n=>Number.isSafeInteger(n)&&n>=0;
  function totals(job){
    const r=job?.result;
    if(!r||job.phase!=="done")return null;
    const h=r.home??r;
    if(!valid(h.n)||!valid(h.unknown)||!Array.isArray(h.classes)||h.classes.length!==3||
       !h.classes.every(valid)||h.classes.reduce((a,b)=>a+b,h.unknown)!==h.n)return null;
    return {n:h.n,counts:[...h.classes,h.unknown]};
  }
  function current(r){
    if(r?.status!=="ok"||!r.adapter?.capabilities?.detection||!Array.isArray(r.objects))return null;
    const counts=[0,0,0,0];
    for(const o of r.objects){
      const i=["immature","semi_ripe","ripe"].indexOf(o.maturity?.label);
      counts[i<0?3:i]++;
    }
    return {n:r.objects.length,counts,seconds:r.context.timestamp_s};
  }
  function samples(items){
    let frames=0,observations=0,pending=0;
    for(const {response:r,review} of items){
      if(r?.status!=="ok"||!r.adapter?.capabilities?.detection)continue;
      frames++;
      observations+=r.objects.length;
      for(const o of r.objects){
        const verdict=review?.object_reviews?.[o.id]||"pending";
        if(["pending","uncertain","false_positive"].includes(verdict))pending++;
      }
      if(review?.missed_detection_notes?.trim())pending++;
    }
    return {frames,observations,pending};
  }
  function harvest(r){
    const rows=r?.daily_rows?.slice(1,15)||[];
    const possible=r?.probabilities?.length&&rows.length===14;
    function interval(days){
      const series=rows.slice(0,days);
      const sum=k=>possible&&series.every(row=>Number.isFinite(row[k]))?
        series.reduce((s,row)=>s+row[k],0):null;
      return {n:sum("expected"),weight:r.conditional_n>0?sum("growth_g"):null};
    }
    const week=interval(7),fortnight=interval(14);
    const peak=fortnight.n>0?Math.max(...rows.map(t=>t.expected)):null;
    const days=peak?rows.flatMap((t,i)=>t.expected===peak?[i+1]:[]):[];
    // D0 is excluded. First ripeness is a proxy. This SDK has no harvest calendar.
    return {week,fortnight,days};
  }
  const number=e=>e?.included&&valid(e.official)&&e.official>0?"#"+String(e.official).padStart(3,"0"):null;
  function weight(r){
    const n=r.estimated;
    const g=valid(n)&&n>0&&n<=r.n&&Number.isFinite(r.sum_g)?r.sum_g:null;
    return {n,g,average:g==null?null:g/n};
  }
  function displayClasses(ledger){
    const list=$("video-classes"),bar=$("video-ratio");
    const key=ledger?ledger.counts.join("-"):"";
    if(list.dataset.key===key)return;
    list.dataset.key=key;list.replaceChildren();bar.replaceChildren();
    dashboardText("video-total",ledger?.n);
    if(!ledger){bar.removeAttribute("aria-label");return;}
    const description=[];
    ledger.counts.forEach((n,i)=>{
      if(i===3&&!n)return;
      const portion=ledger.n?100*n/ledger.n:0;
      const ratio=ledger.n?portion.toFixed(1).replace(/\.0$/,"")+"%":"";
      const row=dashboardElement("div","stage-"+i);
      row.append(dashboardElement("span","",categories[i]),dashboardElement("b","",n+" 颗"),dashboardElement("span","",ratio));
      list.append(row);
      if(n){
        const part=dashboardElement("i","stage-"+i);
        part.style.flexGrow=String(n);bar.append(part);
      }
      description.push(categories[i]+n+" 颗 "+ratio);
    });
    bar.hidden=!ledger.n;
    bar.setAttribute("aria-label",description.join("，"));
  }
  function line(){
    const job=pcDemo.job(),work=pcDemo.runningJob(),ledger=totals(job);
    const run=state.running&&work&&!job;
    $("inspection-line").hidden=!(run||ledger);
    if(!(run||ledger)){
      if(!job&&state.mode==="real"&&state.source?.kind==="video"&&state.operation.phase==="complete"&&state.results.length&&
         state.service?.adapter?.profile==="pc-sdk-1")dashboardText("model-phase","快速预览完成");
      return;
    }
    const end=!!ledger;
    const progress=work?.total>0&&valid(work.processed)?Math.min(100,Math.floor(100*work.processed/work.total)):null;
    const phase=work?.stopping?"正在取消":work?.phase==="grouping"?"逐果归并":work?.phase==="indexing"?"核对原帧":"巡检中";
    dashboardText("inspection-stage",end?"巡检完成":phase+(progress!=null?" "+progress+"%":""));
    dashboardText("inspection-unique",end?"共识别 "+ledger.n+" 颗独立草莓":
      valid(work.confirmed)?"已确认去重 "+work.confirmed+" 颗":"去重待全片归并");
    const now=current(state.results[state.selected]?.response);
    const last=work?.last_frame;
    const tag=end?(now?($("result-canvas").hidden?"所选帧 ":"当前画面 ")+now.n+" 颗":""):
      last&&valid(last.visible)?"处理帧 F"+last.frame+" · "+last.visible+" 颗":"等待读取";
    dashboardText("inspection-visible",tag);
  }
  function preview(sample,job){
    const running=state.running&&pcDemo.runningJob(),can=pcDemo.canInspect(),has=sample.frames>0;
    const pending=job?"统计需核对":running?"全片去重中":state.operation.phase==="cancelled"?"分析未完成":"去重数量待统计";
    dashboardText("video-pending",pending);
    const note=job?"果号与类别汇总不一致，请刷新版本。":running?"全片归并后公布正式果数。":
      has?"已采样 "+sample.frames+" 帧 · 累计检出 "+sample.observations+" 次":
      state.running?"正在分析采样画面…":can?"完整巡检会逐帧识别并合并同一果实。":"快速预览仅统计所选画面。";
    dashboardText("preview-summary",note);
    const action=$("full-action");
    action.hidden=!!job||state.running||!state.ready||can&&pcDemo.isFull()&&!has;
    action.dataset.canStart=String(can);
    action.textContent=can?"开始完整巡检":"导入原片，开始完整巡检 ↗";
    action.title=can?"使用当前原片运行全片识别与去重":"完整巡检需要原生 1920 × 1080、30 fps 横屏 MP4";
    $("original-hint").hidden=can||!state.ready||!!job;
  }
  function reviewCount(n,job){
    const b=$("observation-queue");
    b.hidden=!n;
    dashboardText("observation-queue",(job?"关键帧":"采样帧")+"待复核记录 "+n+" 条 ↘");
  }
  function render(){
    const enabled=state.mode==="real"&&state.service?.adapter?.profile==="pc-sdk-1"&&state.source?.kind==="video";
    document.documentElement.toggleAttribute("data-count-video",enabled);
    $("video-results").hidden=!enabled;
    const job=pcDemo.job(),ledger=totals(job);
    $("ids-toggle").hidden=!enabled;
    $("show-track-ids").disabled=!(ledger&&job.result.identity&&ledger.n);
    $("ids-toggle").title=$("show-track-ids").disabled?"完整巡检有正式果号后可用":"只显示本片已纳入的正式果号";
    if(!enabled){displayClasses(null);return;}
    const sample=samples(state.results),now=current(state.results[state.selected]?.response);
    const raw=$("result-canvas").hidden;
    const inspected=!!(job||state.running&&pcDemo.runningJob());
    const mode=inspected||(!sample.frames&&pcDemo.isFull())?"完整巡检":"快速预览";
    dashboardText("video-mode",pcDemo.synthetic()?"合成 · "+mode:mode);
    $("video-ledger").hidden=!ledger;
    $("video-preview").hidden=!!ledger;
    displayClasses(ledger);
    if(!ledger)preview(sample,job);
    $("frame-observation").hidden=!now;
    dashboardText("visible-total",now?.n);
    dashboardText("visible-time",Number.isFinite(now?.seconds)?observationTime(now.seconds):"");
    dashboardText("frame-origin",raw?"所选关键帧":"当前画面");
    dashboardText("visible-name",raw?"该帧可见":"当前可见");
    const stages=$("visible-classes");
    const signature=now?.counts.join("-")||"";
    if(stages.dataset.counts!==signature){
      stages.dataset.counts=signature;
      stages.replaceChildren(...(now?.counts.flatMap((n,i)=>i===3&&!n?[]:[dashboardElement("span","stage-"+i,labels[i]+" "+n)])||[]));
    }
    const r=state.results[state.selected]?.response;
    const matches=ledger&&now?r.objects.map(o=>pcDemo.entityFor(r,o)).filter(e=>e?.included):[];
    const ids=new Set(matches.map(e=>e.uid));
    const difference=ledger&&now?now.n-ids.size:0;
    $("frame-clarifier").hidden=!ledger||!now||now.n===0;
    dashboardText("frame-clarifier",ledger&&now&&now.n?
        "对应 "+ids.size+" 颗全片独立果"+(difference?" · "+difference+" 次观测未单独计入":""):"");
    reviewCount(sample.pending,job);
    line();
  }
  function bind(){
    $("full-action").onclick=()=>{
      if(state.running)return;
      if(!pcDemo.canInspect()){$("file-input").click();return;}
      $("pc-kind").value="full";$("pc-kind").dispatchEvent(new Event("change"));
      if(pcDemo.isFull())void analyze();
    };
    $("observation-queue").onclick=()=>{
      if(document.documentElement.classList.contains("showcase"))$("focus-mode").click();
      const filter=$("review-queue-filter");filter.value="pending";filter.dispatchEvent(new Event("change"));
      $("v7-queue").scrollIntoView({block:"center"});
    };
  }
  if(typeof document!=="undefined")bind();
  return {render,line,current,samples,totals,number,weight,harvest};
})();
