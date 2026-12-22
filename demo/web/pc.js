/* The PC SDK's full-video entities are separate from sample-local detection IDs. */
"use strict";
globalThis.pcDemo = (() => {
  const el = dashboardElement, num = dashboardNumber;
  const active = () => state.mode === "real" && state.service?.adapter?.profile === "pc-sdk-1";
  const synthetic = () => state.source?.sampleId === "pc-rack" || state.source?.synthetic === true;
  const native = () => state.source?.width === 1920 && state.source?.height === 1080;
  const canInspect = () => active() && state.ready && native() && state.source.kind === "video" &&
    (!Number.isFinite(state.source.source_fps)||Math.abs(state.source.source_fps-30)<=.05) && !!(synthetic() || state.source.file);
  const isFull = () => canInspect() && $("pc-kind").value === "full";
  const fruitName = v => ["未成熟果","转色果","成熟果"][v] || "未定级";
  const grams = v => Number.isFinite(v) ? num(v,2)+" g" : "暂无依据";
  const dimensions = e => e.axis_mm?.length === 2 ? e.axis_mm.map(v=>num(v,1)).join(" × ")+" mm" : "缺少可用标尺";
  const jobURL = id => "/api/pc/" + id;
  let source, task, inspection, selectedUid, rendered, modeSource, range = 14;
  const result = () => inspection?.result;
  const origin = () => synthetic() ? "演示数据 · 模型组合成短片" : "本地原片";
  const mode = $("pc-kind"), day = $("pc-day");
  const showStatus = message => {
    const target = $("pc-status");
    target.hidden = !message;
    target.textContent = message;
  };
  async function request(path,body,date,identity) {
    const binary = body instanceof Blob;
    const headers = {"Content-Type":binary?"application/octet-stream":"application/json"};
    if(identity)headers["X-Playback-Identity"]=JSON.stringify(identity);
    if(date)headers["X-Inspection-Date"]=date;
    const response = await fetch(path,body===undefined?{cache:"no-store"}:{
      method:"POST",headers,body:binary?body:JSON.stringify(body)
    });
    const data=await response.json();
    if(!response.ok) throw Object.assign(Error(data.error || "巡检服务异常"),{refresh:!!data.refresh});
    return data;
  }
  function sync(action) {
    const enabled = active();
    if (source !== state.source) {
      source = state.source;
      modeSource=null;
      mode.value="sample";
      day.value = "";
      showStatus("");
    }
    $("pc-source").hidden = !enabled;
    $("pc-manual").hidden = !enabled;
    $("pc-mode").hidden = !enabled || source?.kind!=="video";
    if(state.ready&&source&&source!==modeSource&&enabled){
      modeSource=source;
      mode.value=canInspect()?"full":"sample";
    }
    mode.querySelector('[value="full"]').disabled=!canInspect();
    if(state.ready&&!canInspect())mode.value="sample";
    $("pc-day-label").hidden = !isFull() || synthetic();
    if (!enabled) return;
    const sample = $("pc-sample");
    sample.disabled = day.disabled = mode.disabled = state.running || state.sourceLoading;
    sample.textContent = synthetic() ? "返回企业视频" : "合成测试样片 · 体验完整巡检";
    $("pc-origin").textContent = synthetic() && isFull() ? "整段分析使用 SDK 原片" : "";
    ui["video-options"].hidden = !["video","rtsp"].includes(state.source?.kind) || isFull();
    if (!action.disabled) {
      let label = "开始识别", note = "原彩输入 · 点击果实查看像素量测";
      if (isFull()) {
        label = "开始完整巡检";
        note = "逐帧识别 · 全片归并后确认独立果数";
      } else if (source.kind === "video") {
        label = "开始快速预览";
        note = native()?"独立抽帧 · 不统计全片去重数":"兼容预览 · 仅统计采样画面";
      } else if (!native()) {
        label = "等比适配并识别";
        note = `${source.width}×${source.height} → 1080p 兼容预览，仅作识别参考`;
      }
      text("analyze",label);
      dashboardText("analysis-action-note",note);
      ui.analyze.title = note;
    }
    if (!state.running && state.operation.phase==="error" && state.failures.length) showStatus(state.failures.at(-1).error);
  }
  function clear() {
    task = inspection = rendered = selectedUid = null;
    $("pc-review-link").hidden=$("pc-formal").hidden=true;
    $("pc-save-event").disabled=false;
    $("pc-events").replaceChildren();$("pc-number").value="";$("pc-index").value="0";
    $("pc-position").textContent="";
    $("pc-segment").checked=false;
    $("pc-fruit").replaceChildren();$("pc-entity").replaceChildren();
    $("pc-plots").replaceChildren();$("pc-fruit-forecast").replaceChildren();
    form.reset();edit++;answer.textContent="手工实测单独计算，超出标定范围时不出重量。结果不计入视频巡检或产量。";
    rulerImage=null;
    points=[];
    rulerCanvas.getContext("2d").clearRect(0,0,1920,1080);
    for (const id of ["pc-review","pc-yield","pc-projection"]) $(id).hidden = true;
    document.documentElement.removeAttribute("data-inspected");
    dashboardText("pc-revision-status","");
    $("pc-reason").value=$("pc-value").value="";
    $("pc-change").value="restore";
    $("frame-strip").setAttribute("aria-label","采样画面");
    document.querySelector(".run-throughput span").textContent="FPS · 含采样与服务";
    showStatus("");
    renderDemoBrief("yield");
    renderDemoBrief("prediction");
  }
  function progress() {
    const job = inspection || task;
    if (!job) return;
    const complete = !!inspection;
    const total = job.total || 0, processed = complete?total:job.processed||0;
    const label = ({submitting:"提交原片",loading:"启动巡检进程",initializing:"初始化模型",weights:"加载权重",warmup:"正在预热",processing:"全帧推理中",grouping:"逐果归并中",
      indexing:"提取关键帧",done:"巡检完成",error:"巡检失败",cancelled:"巡检已取消"})[job.phase] || "完整巡检";
    dashboardText("model-phase",label);
    dashboardText("sampling-progress-text",complete ? `全片 ${total} 帧 · ${job.frames.length} 关键帧` : "原始视频 · 逐帧顺序解码");
    dashboardText("inference-progress-text",`${label} · ${processed} / ${total||"待核"} 帧`);
    updateProgressBar("sampling-progress",complete?total:0,total);
    if(!complete && state.running)$("sampling-progress").removeAttribute("value");
    updateProgressBar("inference-progress",processed,total);
    if(!complete&&!processed)$("inference-progress").removeAttribute("value");
    if(!processed&&!complete)dashboardText("inference-progress-text",label);
    if(complete){
      document.querySelector(".run-throughput span").textContent="FPS · 全片平均处理率";
      $("frame-strip").setAttribute("aria-label","按原片时间戳定位关键帧");
      const frame = state.results[state.selected]?.response;
      if(frame){
        dashboardText("viewer-frame-result",`原帧 ${frame.context.source_frame_index} · ${frame.objects.length} 个强观测`);
        dashboardText("viewer-inference-time",Number.isFinite(frame.duration_ms) ? `本帧推理 ${num(frame.duration_ms,1)} ms` : "本帧未计时");
      }
      const fps = $("inference-fps");
      if (job.elapsed_s>0 && fps){
        fps.textContent = (total/job.elapsed_s).toFixed(2);
        fps.dataset.unavailable="false";
        fps.title="整段平均处理帧率，包含模型加载、归并及关键帧整理";
      }
    }
  }
  function cancel() {
    if(!task || !state.running) return;
    task.stopping=true;
    if(task.id) void request(jobURL(task.id)+"/cancel",{}).catch(()=>{});
  }
  async function inspect() {
    const src=state.source, sample=synthetic(), epoch=++state.analysisEpoch, begin=clockMS();
    if(!sample && src.file.size>1024**3){showStatus("完整巡检支持 1 GiB 以内的 MP4。");return;}
    const original=retainVisibleFrame();
    state.running=true; state.stopRequested=false;
    clearResults(original);
    if(original && ui["source-video"].paused)exposeRetainedFrame();
    else if(!ui["source-video"].paused){$("result-base").hidden=true;ui["source-video"].hidden=false;}
    state.sampling=null;
    const current=()=>state.source===src && state.analysisEpoch===epoch;
    const work=task={phase:"submitting"};
    resetOperation("model_loading");
    state.operation.startedAt=begin;
    const metrics=state.operation.metrics={};
    syncButtons();
    showStatus(sample?"正在读取 SDK 合成原片…":"正在将原片交给本机模型…");
    try {
      const started = sample?await request("/api/pc/sample",{}):await request("/api/pc/inspect",src.file,day.value);
      metrics.submit_ms=clockMS()-begin;
      Object.assign(work,started);
      if(current()&&Number.isInteger(started.total)&&started.total>0){
        src.total_frames=started.total;
        src.source_metadata_basis="sdk_video_header";
        renderMediaProgress();
      }
      if(work.stopping || !current()) {
        await request(jobURL(work.id)+"/cancel",{}).catch(()=>{});
        if(!current())return;
      }
      let job, lastChange=clockMS(), lastDone=0;
      while(current()) {
        job = await request(jobURL(work.id));
        if(!current())return;
        Object.assign(work,job);
        if(job.phase==="error")throw Error(job.error);
        if(job.phase==="cancelled" || work.stopping && job.phase==="done") {
          state.operation.phase=work.phase="cancelled";showStatus("巡检已取消。"); return;
        }
        if(job.phase==="done")break;
        state.operation.phase = ["initializing","loading","weights","warmup"].includes(job.phase)?"model_loading":"inferencing";
        if(job.processed>lastDone){lastChange=clockMS();lastDone=job.processed;}
        showStatus(work.stopping?"正在停止巡检…":clockMS()-lastChange>45000?"进度较久未更新，检查运行详情或取消后重试":"");
        renderOperationProgress();
        await new Promise(resolve=>setTimeout(resolve,400));
      }
      if(!current())return;
      work.phase="indexing";
      const items=[], reading=clockMS();
      job.cache_hit=!!started.cache_hit;
      const frames=await Promise.all(job.frames.map(n=>request(jobURL(job.id)+"/"+n+".json")));
      metrics.read_ms=clockMS()-reading;
      for(const [i,n] of job.frames.entries()) {
        const response=frames[i];
        if(!current()||work.stopping){if(current()){state.operation.phase=work.phase="cancelled";showStatus("已停止读取。");}return;}
        response.context.source_name=src.name;
        items.push({response,previewURL:jobURL(job.id)+"/"+n+".png"});
      }
      inspection=job;
      const r=job.result;
      Object.assign(src,{total_frames:job.total,source_fps:job.fps,source_sha256:r.video,source_metadata_basis:"sdk_original_pts",synthetic:job.synthetic});
      state.sampling={kind:"pc_sdk_full_video",source_frames:job.total,keyframes:job.frames,timestamp_precision:"source_pts"};
      Object.assign(state.operation,{phase:"complete",processed:job.total,planned:job.total,successful:job.total});
      state.results=items;
      items.forEach((item,i)=>appendFrameButton(i));
      const rendering=clockMS();
      if(ui["source-video"].paused) await selectFrame(0,false);
      else {state.analysisView="raw";showLatestSampleWithRawPlayback(0);}
      if(!current())return;
      metrics.render_ms=clockMS()-rendering;
      metrics.total_ms=clockMS()-begin;
      showStatus("");
      setProgress("完整巡检已完成",job.total,job.total);
    } catch(error) {
      if(!current())return;
      state.operation.phase=work.phase="error";
      showStatus(error.message);
      text("viewer-note","巡检未完成 · 原始画面已保留");
    } finally {
      if(current()){
        state.running=false; state.stopRequested=false;
        setViewerLoading(); syncButtons();
      }
    }
  }

  function identityLabel(e){
    if("official" in e)return (e.official==null?"未入账":"正式 #"+e.official)+" · UID "+e.uid;
    return "#"+e.number+" · UID "+e.uid;
  }
  function formalLink(frame,object){
    return result()?.formal_links?.[frame?.context?.source_frame_index]?.[object?.id];
  }
  function entityFor(frame,object) {
    if(!inspection || !frame?.sdk_links || !object)return null;
    if(result().identity){
      const link=formalLink(frame,object);
      return link&&!link.weak?result().entities.find(e=>e.uid===link.uid&&e.official===link.official):null;
    }
    const k=frame.sdk_links[object.id]?.k, n=frame.context.source_frame_index;
    return k==null ? null : result().entities.find(e=>e.members.includes(k)&&e.start<=n&&n<=e.end);
  }
  function details(frame,object,fields) {
    if(frame.adapter?.profile!=="pc-sdk-1")return fields;
    const entity=entityFor(frame,object);
    const set=(label,value,note,pending=false)=>{
      const f=fields.find(f=>f.label===label);
      if(f)Object.assign(f,{value,note,pending});
    };
    const px=object.measurements.filter(m=>m.unit==="px");
    if(px.length)fields.splice(6,0,{label:"可见轮廓",value:px.map(m=>m.name+" "+num(m.value,1)+" px").join(" · ")});
    const n=frame.context.source_frame_index;
    if(Number.isInteger(n))set("当前采样位置","原帧 "+n+" · "+observationTime(frame.context.timestamp_s));
    if(!entity){
      const tracking = frame.sdk_links?.[object.id]?.public;
      if(tracking)fields.push({label:"在线临时轨迹",value:"T"+tracking,note:"未形成离线实体，不参与统计"});
      set("跨帧 Fruit ID",inspection?"未归并":"独立抽帧",undefined,true);
      set("重量估计区间","暂无依据","需完整巡检与有效标尺",true);
      return fields;
    }
    set("跨帧 Fruit ID",identityLabel(entity),entity.included?"本片纳入统计":"未纳入统计");
    fields.splice(3,0,{label:"巡检归并类别",value:fruitName(entity.cls)});
    set("首次出现帧","F"+entity.start);
    set("最近出现帧","F"+entity.end);
    set("历史观测记录","代表帧 F"+entity.best+" · "+entity.views+" 次有效量测");
    set("估计尺寸 / 实物量测",dimensions(entity),entity.scale_source?`${entity.scale_source} · ${num(entity.mm_px,4)} mm/px · F${entity.measure_frame}`:"未取得尺度",!entity.axis_mm);
    const weight=fields.find(f=>f.label==="重量估计区间");
    weight.label="条件估重";
    weight.value=grams(entity.display_estimate_g);
    weight.pending=entity.display_estimate_g==null;
    weight.note=[entity.estimate_grade,...entity.risk_flags].join(" · ");
    if(entity.range_g && !weight.pending)fields.push({label:"视角估重范围", value:entity.range_g.map(g=>num(g,2)).join(" – ")+" g",note:"观测范围，非置信区间"});
    return fields;
  }
  function csvFields(frame,object){
    const e=entityFor(frame,object);
    return e ? {inspection_uid:e.uid,inspection_number:"official" in e?e.official:e.number,included:e.included,final_class:e.cls,inspection_axis_mm:e.axis_mm,display_estimate_g:e.display_estimate_g,estimate_grade:e.estimate_grade} : {};
  }
  function selectFruit(frame,id){
    const entity = entityFor(frame,{id});
    if(!inspection)return;
    if(entity){$("pc-entity").value=entity.uid;revisionForm();}
    $("pc-fruit").value=entity?String(entity.uid):"";
    renderSingle();
  }
  function provenance() {
    if(!active())return null;
    return {kind:inspection?"pc_sdk_inspection":"live_adapter_inference",source:synthetic()?origin():"当前素材 · 模型实际推理",
       synthetic:synthetic(),job:result()?.job,rev:result()?.rev,adapted:!!state.operation.pcFit};
  }
  function exportData(){
    if(!inspection)return {};
    return {inspection, notes:["frames 为完整视频的关键帧子集，按原视频 PTS 解码。强观测为当前帧原始检测，不累加。",
      "整段结果按 inspection.result 内 job、rev、uid 关联，只统计 included。人工帧备注独立于版本修订。",
      "条件估重包含参考粗估，逐日预计达熟基于阶段假设，不是实际采收量、整株或棚级产量。",origin()]};
  }

  function brief(type) {
    if(!inspection)return false;
    const r=result(), target=$(type+"-brief");
    const line=(label,value,main=false)=>{
      const row=el("div",main?"brief-primary":"brief-line");
      row.append(el("span","",label),el("strong","",value)); return row;
    };
    const group=el("div","ledger-lines");
    if(type==="yield"){
      const w=pcCounts.weight(r);
      group.append(line("有效估重",w.n+" / "+r.n+" 颗"),line("单果平均",w.g==null?"待标定":grams(w.average)),
        line("当前估计总重",w.g==null?"待标定":grams(w.g),true));
      target.replaceChildren(group);
      if(w.g!=null)target.append(el("small","brief-credibility","仅计有量尺的纳入果实"+(r.rough_g>0?" · 含参考粗估 "+grams(r.rough_g):"")));
    }else{
      const forecast=pcCounts.harvest(r);
      const value=p=>p.weight!=null?grams(p.weight):p.n!=null?num(p.n,2)+" 颗":"待计算";
      const hasMass=forecast.fortnight.weight!=null;
      group.append(line("7 天新增达熟",value(forecast.week)),line("14 天新增达熟",value(forecast.fortnight)),
        line("7 / 14 天采收量","待计算"),line("预计采收高峰","待计算"));
      target.replaceChildren(group);
      if(hasMass)target.append(el("small","brief-credibility","条件重量仅含可估重的达熟果实"));
    }
    return true;
  }
  function metric(label,value,subtext){
    const m=el("div","pc-metric");
    m.append(el("span","",label),el("strong","",value),el("small","",subtext)); return m;
  }
  function renderYieldPanel() {
    const r=result(),host=$("pc-yield"), totals=el("div","pc-metrics");
    totals.append(metric("巡检纳入",r.n+" 个",`待核或排除 ${r.pending} 个`),
      metric("可见果条件总重",grams(r.sum_g),r.estimated?`覆盖 ${r.estimated} 个 · 含参考粗估 ${grams(r.rough_g)}`:"缺少合格量测"),
      metric("其中成熟果估重",grams(r.ripe_g),"仅计可估重的成熟果"),
      metric("严格产量 / 采收量",grams(r.strict_total_g),"未建立植株与棚级关联"));
    const title=el("header"), caption=el("span","",origin()+" · 版本 "+r.rev);
    title.append(el("h3","","整段巡检结果"),caption);
    const distribution=r.classes.map((n,i)=>fruitName(i)+" "+n).join("　");
    const note=el("p","",distribution+"　未分级 "+r.unknown+"　·　码体黑边 "+num(r.side)+" mm"+(r.events.some(e=>e.action==="side")?"（人工修订）":"（名义值）")+" · R18 条件估重，需现场复核。");
    const table=el("table"),head=table.createTHead().insertRow();
    for(const name of ["巡检编号","归并类别","原始帧范围","短轴 × 长轴","估计重量","依据与风险"])head.append(el("th","",name));
    const body=table.createTBody();
    for(const e of r.entities){
      const tr=body.insertRow();
      for(const val of [identityLabel(e),fruitName(e.cls),e.start+" – "+e.end,dimensions(e),grams(e.display_estimate_g),
        [e.included?e.estimate_grade:"未纳入",e.review_link?"关联待核":"",...e.risk_flags].filter(Boolean).join(" · ")])
        tr.insertCell().textContent=val;
    }
    const scroll=el("div","pc-table");
    scroll.append(table);
    host.replaceChildren(title,totals,note);
    if(r.entities.length)host.append(scroll);
    host.hidden=false;
  }
  function chart(rows,field,title,unit) {
    const wrap=el("section","pc-plot");
    wrap.append(el("h4","",title+" / "+unit));
    if(!rows.length || !result().probabilities.length || !rows.every(row=>Number.isFinite(row[field]))){
      wrap.append(el("p","pc-data-note",field==="expected"?"没有已纳入且可分级的果实。":"没有满足直接量尺与尺寸范围要求的果实，暂不估算逐日重量。"));
      return wrap;
    }
    const vals=rows.map(row=>row[field]);
    const svg=dashboardChart(title,"各日首次达熟分配，不是累计曲线","0 0 560 188","pc-chart");
    const top=Math.max(...vals) || 1;
    const x=i=>42+(i+.5)*506/vals.length,y=v=>146-v*124/top;
    for(const v of [0,top/2,top]){
      svg.append(dashboardSVG("line",{x1:42,x2:548,y1:y(v),y2:y(v),stroke:"currentColor",opacity:".2"}),
                 dashboardSVG("text",{x:35,y:y(v)+4,"text-anchor":"end"},num(v,3)));
    }
    vals.forEach((v,i)=>{
      const width=280/vals.length;
      const bar=dashboardSVG("rect",{x:x(i)-width/2,y:y(v),width,height:146-y(v),rx:2,fill:i?"var(--accent-strong)":"#d99045"});
      bar.append(dashboardSVG("title",{},rows[i].day+" · "+num(v,4)+" "+unit));
      svg.append(bar,dashboardSVG("text",{x:x(i),y:168,"text-anchor":"middle"},rows[i].day));
      if(v>0)svg.append(dashboardSVG("text",{x:x(i),y:y(v)-6,"text-anchor":"middle"},num(v,2)));
    });
    const sum=vals.slice(1).reduce((a,b)=>a+b,0);
    wrap.append(svg,el("p","",`D1–D${range} 合计 ${num(sum,3)} ${unit} · D0 为本次已熟`));
    return wrap;
  }
  function renderSingle() {
    const uid=$("pc-fruit").value;
    const selected=result().entities.find(e=>String(e.uid)===uid);
    const prob=selected && result().probabilities.find(p=>p.uid===selected.uid);
    const current=state.results[state.selected],fruit=selectedFruitObject();
    const match=selected && entityFor(current?.response,fruit)?.uid===selected.uid;
    const best=match?{item:current,object:fruit,index:state.selected}:findObservation(selected);
    globalThis.v7Work?.forecast(selected,prob,best);
  }
  function renderProjection() {
    const r=result(),rows=r.daily_rows.slice(0,range+1);
    for(const button of document.querySelectorAll("[data-pc-range]"))button.setAttribute("aria-pressed",String(Number(button.dataset.pcRange)===range));
    dashboardText("pc-forecast-title",`未来 ${range} 天 · 首次达熟分布`);
    dashboardText("pc-basis",`${origin()} · ${r.date||"巡检日未提供，使用相对天数"} · ${r.probabilities.length} 个可分级果实，${r.conditional_n} 个可分配重量。阶段概率和增重为 SDK 条件推算，未经跨日实测验证，不代表上市量。`);
    $("pc-plots").replaceChildren(chart(rows,"expected","逐日首次达熟","颗"),chart(rows,"growth_g","逐日条件重量（含增重）","g"));
    globalThis.v7Work?.periods(r);
    const fruits=[...r.entities].sort((a,b)=>Number(b.included)-Number(a.included));
    const select=$("pc-fruit"),old=select.value;
    select.replaceChildren(...fruits.map(option));
    select.disabled=!fruits.length;
    if(fruits.some(e=>String(e.uid)===old))select.value=old;
    else if(old)select.selectedIndex=-1;
    renderSingle();
    $("pc-projection").hidden=false;
  }
  function option(entity){
    const item=el("option","",`${identityLabel(entity)} · ${fruitName(entity.cls)}${entity.included?"":" · 未纳入"}`);
    item.value=entity.uid; return item;
  }
  function findObservation(entity) {
    if(!entity)return;
    let hit;
    for(const [index,item] of state.results.entries()){
      const object=item.response.objects.find(o=>entityFor(item.response,o)?.uid===entity.uid);
      if(object){
        hit={item,index,object};
        if(item.response.context.source_frame_index===entity.best)return hit;
      }
    }
    return hit;
  }
  let rulerImage, points=[];
  const rulerCanvas=$("pc-ruler-image"), measureSelect=$("pc-measure-frame");
  function drawRuler() {
    if(!rulerImage?.naturalWidth)return;
    const ctx=rulerCanvas.getContext("2d");
    ctx.drawImage(rulerImage,0,0);
    ctx.strokeStyle="#ffef70";ctx.lineWidth=5;ctx.fillStyle="#ffef70";
    ctx.beginPath();
    points.forEach(([x,y],i)=>{if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);ctx.fillRect(x-6,y-6,12,12);});
    ctx.stroke();
    dashboardText("pc-distance",points.length===2?num(Math.hypot(points[1][0]-points[0][0],points[1][1]-points[0][1]),1)+" px":"已选 "+points.length+" / 2");
  }
  function displayRuler(){
    points=[];rulerImage=null;rulerCanvas.hidden=true;
    const item=state.results[Number(measureSelect.value)];
    if(!measureSelect.value || !item){dashboardText("pc-distance","没有具备可分离轮廓的关键帧");return;}
    const image=rulerImage=new Image();
    image.onload=()=>{if(image===rulerImage){rulerCanvas.hidden=false;drawRuler();}};
    image.src=item.previewURL;
  }
  rulerCanvas.addEventListener("click",event=>{
    const point=containedSourcePoint(rulerCanvas.getBoundingClientRect(),1920,1080,event.clientX,event.clientY);
    if(!point || point.x>=1920 || point.y>=1080)return;
    if(points.length===2)points=[];
    points.push([point.x,point.y]);drawRuler();
  });
  $("pc-reset").addEventListener("click",()=>{points=[];drawRuler();});
  measureSelect.addEventListener("change",displayRuler);
  function revisionForm() {
    const r=result();
    if(!r)return;
    const id=Number($("pc-entity").value), e=r.entities.find(e=>e.uid===id);
    selectedUid=e?.uid;
    const choice=$("pc-change").value;
    $("pc-locate").disabled=!(r.identity && Number.isInteger(e?.best)) && !findObservation(e);
    $("pc-value").hidden=!["side","split","ruler"].includes(choice);
    $("pc-value").placeholder=choice==="split"?"后段首帧":"实测 mm";
    $("pc-ruler").hidden=choice!=="ruler";
    if(choice==="ruler"){
      measureSelect.replaceChildren();
      state.results.forEach(({response},i)=>{
        const obj=response.objects.find(o=>response.sdk_links[o.id]?.usable_ruler&&entityFor(response,o)?.uid===id);
        if(obj){
          const opt=el("option","","F"+response.context.source_frame_index+" · "+observationTime(response.context.timestamp_s));
          opt.value=i; measureSelect.append(opt);
        }
      });
      displayRuler();
    }
    $("pc-other").hidden=choice!=="merge";
    if(choice==="merge")$("pc-other").replaceChildren(...r.entities.filter(v=>v.uid!==id).map(option));
    $("pc-apply").disabled=$("pc-save-event").disabled||(choice==="undo"?!(r.can_undo??r.events.length):["side","auto"].includes(choice)?false:!e || (choice==="merge" && r.entities.length<2) || (choice==="ruler"&&!measureSelect.value));
  }
  const notices={open:"待核",defer:"稍后复核",raise:"已上调",ignore:"已忽略",keep:"保留原判",reopen:"重开"};
  const tiers={priority:"重点",optional:"可选",archive:"归档"};
  const currentEvent=()=>result()?.reviews?.[$("pc-events").value];
  function renderFormal(r){
    $("pc-review-link").hidden=$("pc-formal").hidden=!r.identity;
    if(!r.identity)return;
    const h=r.home, events=$("pc-events"), previous=events.value;
    $("pc-review-link").textContent="全片待复核事件 "+h.review_pending+" 项 ↘";
    $("pc-review-note").textContent=origin()+" · F3 v"+r.rev+"　纳入 "+h.n+" 颗，待核或排除 "+h.pending_K+
      " 颗　·　重点 "+h.priority+" / 可选 "+h.optional+"　·　"+(h.audit_loaded?"已载入外部审计":"外部审计未载入")+"。关键帧备注单独保存。";
    const rank=e=>["open","defer","raise"].includes(e.status)?({priority:0,optional:1}[e.level]??2):3;
    const list=Object.values(r.reviews).sort((a,b)=>rank(a)-rank(b));
    $("pc-queue").hidden=!list.length;
    events.replaceChildren(...list.map(e=>new Option([tiers[e.level]||e.level,e.rid,e.title,notices[e.status]||e.status].join(" · "),e.rid)));
    if(r.reviews[previous])events.value=previous;
    $("pc-index").max=inspection.timeline.length-1;
    $("pc-index").title="原片编号 0 – "+$("pc-index").max+"，按原始时间戳定位";
    renderEvidence();
  }
  function renderEvidence(){
    const e=currentEvent(), host=$("pc-shots");
    host.replaceChildren();
    if(!e){dashboardText("pc-evidence","本版本没有复核事件。");return;}
    $("pc-verdict").value=["ignore","keep"].includes(e.status)?"reopen":"defer";
    for(const shot of e.shots){
      const b=el("button","text-button","F"+shot.frame+" · "+num(shot.pts,3)+" s");
      b.type="button";b.title="查看原帧 "+shot.frame+" 的 "+shot.id+" · UID "+shot.uid;
      b.onclick=()=>locate(shot.frame,shot.uid,shot.id);
      host.append(b);
    }
    const affected=e.uids.map(uid=>result().entities.find(v=>v.uid===uid)).filter(Boolean);
    const note=affected.map(identityLabel).join("、");
    dashboardText("pc-evidence",[note,e.action,e.shots.length?"":"暂无定位帧","事件处理仅记录复核意见，改变计数请用下方逐果修订。"].filter(Boolean).join("　"));
  }
  function updateResult(data){
    inspection.result=data;
    dashboardText("pc-position","");
    refreshDashboard();renderFruitInspector();globalThis.v7?.highlight();
  }
  async function reloadVersion(){
    const current=inspection, r=result();
    if(!r?.identity)return;
    try{
      const latest=await request(jobURL(current.id));
      if(current!==inspection||r!==result())return;
      if(latest.result?.job!==r.job||latest.result.video!==r.video||latest.result.rev<r.rev)
        throw Error("底稿分支改变，请重新巡检原片。");
      updateResult(latest.result);
      dashboardText("pc-revision-status","已同步版本 "+latest.result.rev+"，请核对后继续。");
    }catch(error){if(current===inspection)dashboardText("pc-revision-status",error.message);}
  }
  function addObservation(n,record,links){
    const current=state.results[state.selected];
    record.context.source_name=state.source.name;
    result().formal_links[n]=links;
    state.results.push({response:record,previewURL:jobURL(inspection.id)+"/"+n+".png"});
    state.results.sort((a,b)=>a.response.context.source_frame_index-b.response.context.source_frame_index);
    state.selected=state.results.indexOf(current);
    state.sampling.keyframes=inspection.frames=state.results.map(t=>t.response.context.source_frame_index);
    $("frame-strip").replaceChildren();$("review-frame-list").replaceChildren();
    state.results.forEach(({response},i)=>{
      Object.assign(response.context,{frame_index:i,frame_index_kind:"keyframe_ordinal"});
      appendFrameButton(i);
    });
    revisionForm();
  }
  let locating=0;
  async function locate(n,uid,id,number){
    const r=result(), current=inspection, seq=++locating;
    const valid=()=>current===inspection&&r===result()&&seq===locating;
    const position=msg=>dashboardText("pc-position",msg);
    try{
      if(!r?.identity)return;
      globalThis.v7?.stopReplay();
      if(number!==undefined){
        if(!Number.isSafeInteger(number)||number<1)throw Error("请输入有效的正式果号。");
        position("正在查找正式果号…");
        const hit=await request(jobURL(current.id)+"/find",{number,identity:r.identity});
        if(!valid())return;
        uid=hit.uid;
        const entity=r.entities.find(e=>e.uid===uid&&e.official===hit.official);
        if(!entity||!hit.frames.length)throw Error("该正式果号暂无可定位观测。");
        n=hit.frames.includes(entity.best)?entity.best:hit.frames[0];
        if(hit.events.length){$("pc-events").value=hit.events[0];renderEvidence();}
      }
      const t=current.timeline[n];
      if(!Number.isInteger(n)||t?.frame!==n)throw Error("请输入原帧号 0 – "+(current.timeline.length-1));
      const indexOf=()=>state.results.findIndex(it=>it.response.context.source_frame_index===n);
      if(indexOf()<0){
        position("按原始时间戳读取 F"+n+"…");
        const data=await request(jobURL(current.id)+"/formal/"+n,r.formal_links[n]?new Blob():(state.source.file||new Blob()),null,r.identity);
        if(!valid())return;
        const ctx=data.record.context;
        if(["job","video","rev"].some(k=>r.identity[k]!==data.identity[k])||
            ctx.source_frame_index!==n||ctx.pts!==t.pts||ctx.time_base!==t.time_base)
          throw Error("原帧或版本不匹配，请刷新版本。");
        if(indexOf()<0)addObservation(n,data.record,data.links);
      }
      const index=indexOf(), item=state.results[index];
      if(!await selectFrame(index)||!valid())return;
      const object=uid!=null&&item.response.objects.find(o=>(!id||o.id===id)&&entityFor(item.response,o)?.uid===uid);
      if(object)setFruitSelection(item,object.id);
      else if(uid!=null&&r.entities.some(e=>e.uid===uid)){$("pc-entity").value=uid;revisionForm();}
      $("pc-index").value=n;
      position("F"+n+" · "+num(t.source_s,3)+" s · PTS "+t.pts+(uid==null?"":object?" · "+identityLabel(entityFor(item.response,object)):" · 本帧无匹配的强观测"));
      $("viewer").scrollIntoView({block:"center"});
    }catch(error){
      if(!valid())return;
      position(error.message);
      if(error.refresh)await reloadVersion();
    }
  }
  function renderReview() {
    const r=result(),entity=$("pc-entity");
    const nav=$("pc-downloads");
    nav.replaceChildren();
    const files=[["result.json","巡检 JSON"],["entities.csv","逐果 CSV"],["daily.csv","逐日 CSV"],["fruit_probability.csv","概率 CSV"]];
    if(r.identity)files.push(["events.csv","事件 CSV"],["map.csv","关联 CSV"],["timeline.csv","时间轴 CSV"],["manifest.json","校验清单"]);
    const version=r.identity?r.job+"/v"+r.rev:"r"+String(r.rev).padStart(4,"0");
    for(const [name,label] of files){
      const link=el("a","",label);
      link.href=jobURL(inspection.id)+"/"+version+"/"+name;
      link.download=name; nav.append(link);
    }
    dashboardText("pc-review-note",`${origin()} · 版本 ${r.rev} · 已纳入 ${r.n} 个，待核或排除 ${r.pending} 个。此处修订会重新汇总。下方关键帧的人工备注单独保存。`);
    renderFormal(r);
    entity.replaceChildren(...r.entities.map(option));
    if(r.entities.some(e=>e.uid===selectedUid))entity.value=selectedUid;
    entity.disabled=!r.entities.length;
    revisionForm();
    $("pc-review").hidden=false;
  }
  async function revise() {
    const choice=$("pc-change").value;
    const op={action:choice,reason:$("pc-reason").value.trim()};
    if(!["side","auto","undo"].includes(choice))op.uid=selectedUid;
    if(["0","1","2"].includes(choice)){op.action="class";op.value=Number(choice);}
    if(choice==="merge")op.other=Number($("pc-other").value);
    if(choice==="ruler"){
      if(points.length!==2){dashboardText("pc-revision-status","请先点选标尺两端。");return;}
      Object.assign(op,{points,frame:state.results[Number(measureSelect.value)].response.context.source_frame_index,segment:$("pc-segment").checked});
    }
    if(["split","side","ruler"].includes(choice)){
      const value=$("pc-value").valueAsNumber;
      if(!Number.isFinite(value)){dashboardText("pc-revision-status","请填写有效数值。");return;}
      op[choice==="split"?"frame":"mm"]=value;
    }
    return saveChange(op);
  }
  async function saveChange(op){
    const current=inspection,r=result(),buttons=[$("pc-apply"),$("pc-save-event")];
    if(!r)return;
    for(const b of buttons)b.disabled=true;
    const url=jobURL(current.id)+"/revise", payload={op,key:r.key,rev:r.rev};
    if(r.identity)Object.assign(payload,{identity:r.identity,request:crypto.randomUUID()});
    try {
      const entity=r.entities.find(e=>e.uid===op.uid);
      const action=op.rid?op.rid+" · "+$("pc-verdict").selectedOptions[0].textContent:
        (entity?identityLabel(entity)+" · ":"")+$("pc-change").selectedOptions[0].textContent;
      const preview=await request(url,{...payload,preview:true});
      const impact=["纳入 "+preview.n+" 颗","青果 / 转色果 / 成熟果　"+preview.classes.join(" / "),
        "条件估重 "+grams(preview.sum_g)];
      if(Number.isFinite(preview.D7))impact.push("未来 7 天预计首次达熟 "+num(preview.D7,2)+" 颗");
      if(current!==inspection||r!==result()||!window.confirm([action,...impact,"确认保存新版本？"].join("\n")))return;
      let updated;
      try{updated=await request(url,payload);}
      catch(error){
        if(!r.identity||!(error instanceof TypeError)||current!==inspection)throw error;
        updated=await request(url,payload); // Same request ID in case the first reply was lost.
      }
      if(current!==inspection||r!==result())return;
      if(!op.rid)$("pc-reason").value="";
      updateResult(updated);
      dashboardText("pc-revision-status","已保存版本 "+updated.rev+"，统计、预测和下载文件已更新。");
    } catch(error) {
      if(current!==inspection)return;
      if(error.refresh)await reloadVersion();
      else dashboardText("pc-revision-status",error.message);
    } finally {
      if(current===inspection){$("pc-save-event").disabled=false;revisionForm();}
    }
  }
  function dashboard() {
    if(!active())return;
    if(!inspection){
      const hint="导入 1920×1080、30 fps 原片后，选择完整巡检。";
      const waiting=task && state.running;
      const status=waiting?"正在处理整段视频":"等待完整巡检";
      for(const node of document.querySelectorAll(".growth-future .future-state strong,#prediction-real-hero .forecast-hero-heading .pending,#prediction-real-trend .forecast-range .pending"))node.textContent=status;
      dashboardText("prediction-interval-status",hint+" SDK 根据已纳入的果实估算首次达熟分布，实际上市量仍需采收依据。");
      dashboardText("yield-calculation-status-4","R18 已接入 · 需标尺和完整巡检");
      dashboardText("yield-calculation-mark-4","待量测");
      dashboardText("yield-calculation-status-5","需完整巡检与植株关联");
      const scope = document.querySelector(".yield-ledger .yield-lead .module-chip");
      if(scope)scope.textContent="单株产量待标定 · "+status;
      for(const type of ["yield","prediction"]){
        const note=document.querySelector("#"+type+"-brief .brief-credibility");
        if(note)note.textContent=waiting?"整段归并完成后显示条件估算":type==="yield"?"完整巡检可逐果估重，需有效标尺":"完整巡检可分析首次达熟时间";
      }
      return;
    }
    const r=result();
    if(rendered!==r){
      rendered=r;
      document.documentElement.dataset.inspected="true";
      brief("yield");brief("prediction");renderReview();renderYieldPanel();renderProjection();
    }
    dashboardText("dash-session-status",`完整巡检 · ${inspection.total} 帧`);
    const tally=r.entities.filter(e=>e.included && e.axis_mm).length;
    dashboardText("yield-calculation-summary","整段可见实体 · 独立于企业称重档案");
    const stages=[["已运行","原始视频 "+inspection.total+" 帧"],[tally?"已量测":"待标定",tally+" 个入选实体有物理量测"],
      ["待核对","未自动关联企业档案"],[r.estimated?"条件估重":"依据不足","纳入估重 "+r.estimated+" 个"],["待关联","尚缺植株及棚层映射"]];
    stages.forEach(([title,detail],i)=>{
      dashboardText("yield-calculation-mark-"+(i+1),title);
      dashboardText("yield-calculation-status-"+(i+1),detail);
    });
  }
  $("pc-sample").addEventListener("click",()=>{
    const id=synthetic()?"enterprise-video":"pc-rack";
    const sample=state.service.samples.find(s=>s.id===id);
    if(!sample){showStatus("未找到原始样例。");return;}
    void loadSource({name:sample.name,kind:"video",url:sample.url,sampleId:id,ownedURL:false,...sampleVideoMetadata(sample)});
  });
  mode.addEventListener("change",()=>{updateSamplingPlan();syncButtons();queueDashboardRefresh();});
  $("pc-review-link").onclick=()=>{
    if(document.documentElement.classList.contains("showcase"))$("focus-mode").click();
    $("pc-review").scrollIntoView({block:"start"});
  };
  $("pc-events").onchange=()=>{
    renderEvidence();
    const uids=currentEvent()?.uids;
    if(uids?.length===1&&result().entities.some(e=>e.uid===uids[0])){
      $("pc-entity").value=uids[0];revisionForm();
    }
  };
  $("pc-save-event").onclick=()=>{if(currentEvent())void saveChange({action:$("pc-verdict").value,rid:currentEvent().rid});};
  $("pc-refresh").onclick=reloadVersion;
  $("pc-find").onclick=()=>locate(null,null,null,$("pc-number").valueAsNumber);
  $("pc-jump").onclick=()=>locate($("pc-index").valueAsNumber);
  for(const [input,button] of [["pc-number","pc-find"],["pc-index","pc-jump"]]){
    $(input).onkeydown=event=>{if(event.key==="Enter"){event.preventDefault();$(button).click();}};
  }
  $("pc-entity").addEventListener("change",()=>{
    revisionForm();
    $("pc-fruit").value=$("pc-entity").value;
    renderSingle();
  });
  $("pc-change").addEventListener("change",()=>{$("pc-value").value="";$("pc-segment").checked=false;revisionForm();});
  $("pc-apply").addEventListener("click",revise);
  $("pc-locate").addEventListener("click",async()=>{
    const target=result().entities.find(e=>e.uid===selectedUid);
    if(result().identity&&Number.isInteger(target?.best))return locate(target.best,target.uid);
    const match=findObservation(target);
    if(match && await selectFrame(match.index)){
      setFruitSelection(match.item,match.object.id);
      $("review-title").scrollIntoView({block:"start"});
    }
  });
  $("pc-fruit").addEventListener("change",renderSingle);
  const form=$("pc-estimate"), answer=$("pc-estimate-answer");
  let edit=0;
  form.addEventListener("input",()=>{edit++;answer.textContent="结果仅用于手工实测对照，不计入巡检统计。";});
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    const current=++edit;
    const reasons={outside_axis_range:"尺寸超出标定样本范围",outside_joint_hull:"长短轴组合超出标定范围",
      single_sample_support:"附近的标定样本偏少",sparse_small_fruit:"小果样本偏少",immature_underrepresented:"未成熟果样本偏少"};
    try{
      const value=await request("/api/pc/estimate",{short_mm:$("pc-short").valueAsNumber,long_mm:$("pc-long").valueAsNumber,
        complete:$("pc-complete").checked,immature:$("pc-green").checked});
      if(edit!==current)return;
      const notes=[...value.reject,...value.warnings].map(code=>reasons[code]||code);
      answer.replaceChildren(el("strong","",value.reject.length?"不予估重":"手测条件估重 "+grams(value.estimated_g)),
        "　"+[...notes,"仅作对照，不计入视频巡检"].join(" · "));
    }catch(error){if(edit===current)answer.textContent=error.message;}
  });
  for(const b of document.querySelectorAll("[data-pc-range]")) b.addEventListener("click",()=>{range=Number(b.dataset.pcRange);renderProjection();});
  if(state.service)sync(analysisAction(state,capabilities()));
  return {sync,clear,cancel,progress,isFull,inspect,brief,details,provenance,exportData,csvFields,dashboard,selectFruit,
    job:()=>inspection, runningJob:()=>task, entityFor, identityLabel, formalLink, locate, canInspect, synthetic};
})();
