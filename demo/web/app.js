/* Local-only UI. All detections and attributes come from the inference adapter. */
"use strict";

const $ = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  "adapter-name", "adapter-description", "model-status", "service-message", "service-diagnostics", "capabilities", "file-input", "dropzone",
  "sample-picker", "sample-select", "load-sample", "source-info", "source-name", "source-detail",
  "video-options", "interval", "max-frames", "sampling-plan", "analyze", "cancel", "progress-text",
  "progress-count", "progress", "frame-caption", "show-overlay", "empty-state", "source-image",
  "source-video", "result-canvas", "viewer-note", "show-source", "frame-strip", "metric-count",
  "metric-count-note", "metric-maturity", "metric-maturity-note", "metric-size", "metric-size-note",
  "metric-markers", "metric-marker-note", "result-warning", "result-notes", "result-diagnostics", "detail-state", "object-rows",
  "marker-details", "export-json", "export-csv", "export-image", "observation-value", "observation-label", "observation-note"
].map((id) => [id, $(id)]));

const state = {
  service: null, source: null, sourceEpoch: 0, analysisEpoch: 0, drawEpoch: 0,
  ready: false, running: false, stopRequested: false, controller: null,
  results: [], failures: [], selected: -1, drawingReady: false, sampling: null,
  sourceLoading: false, serviceError: false, mode: "real", archive: null,
  operation: {phase:"idle", planned:0, sampled:0, submitted:0, processed:0, successful:0, failed:0, measuredDurationMS:null},
  replayRequest: 0, selectedFruit: null,
  retainedFrameReady: false, retainedFrameSource: null, pendingFrameIndex: -1, samplingDecoder: null, analysisView: "snapshot"
};
const capabilityNames = {
  detection: "草莓检测", segmentation: "实例分割", maturity: "成熟度类别",
  pixel_size: "像素几何", physical_size: "物理尺寸", markers: "码牌候选"
};
const maturityNames = {immature: "青果", semi_ripe: "转色果", ripe: "成熟果", unknown: "未知"};
const maturityStyles = {immature: {className: "stage-green", color: "#9ade6d"}, semi_ripe: {className: "stage-pink", color: "#f4b64f"}, ripe: {className: "stage-red", color: "#ff6b70"}};
const rtsp = {epoch: 0, active: false, connected: false, paused: false, timer: null, previewURL: null, frameSeq: null, controller: null, status:"idle"};

function text(id, value) { ui[id].textContent = value; }
function notice(message, type = "") {
  text("service-message", message);
  ui["service-message"].className = `notice ${type}`;
  ui["service-message"].hidden = !message;
}
function capabilities(result = null) {
  return result?.adapter?.capabilities || (state.mode === "demo" ? state.archive?.frames?.[0]?.result?.adapter?.capabilities : state.service?.adapter?.capabilities) || {};
}
function availableCounts(result) { return result?.status === "ok" && capabilities(result).detection === true; }
function observationReading(result = null, mode = "") {
  if (mode === "source") return {value: "原始影像", label: "当前视图", note: "结果仍对应已选观察帧。", numeric: false};
  if (mode === "error") return {value: "未提供", label: "当前观测", note: "未完成当前观察，请查看状态提示。", numeric: false};
  if (mode === "offline") return {value: "未连接", label: "当前观测", note: "等待本地服务连接。", numeric: false};
  if (!result) return {value: "待观察", label: "当前观测", note: "载入影像后显示真实结果。", numeric: false};
  const caps = capabilities(result);
  if (availableCounts(result) && Array.isArray(result.objects)) {
    return {value: String(result.objects.length), label: "本帧草莓实例", note: "独立帧计数，未跨帧去重。", numeric: true};
  }
  if (result.status === "ok" && !caps.detection && !caps.segmentation && caps.markers === true && Array.isArray(result.markers)) {
    return {value: String(result.markers.length), label: "本帧码牌候选", note: "待核验，不能确认果实身份。", numeric: true};
  }
  if (!caps.detection && !caps.segmentation && !caps.markers) {
    return {value: "未启用", label: "当前观测", note: "当前服务仅可预览影像。", numeric: false};
  }
  return {value: "未提供", label: "当前观测", note: "当前帧未返回可用计数。", numeric: false};
}
function renderObservation(result = null, mode = "") {
  const reading = observationReading(result, mode);
  text("observation-value", reading.value);
  text("observation-label", reading.label);
  text("observation-note", reading.note);
  ui["observation-value"].classList.toggle("is-numeric", reading.numeric);
}
function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  const ms = Math.max(0, Math.round(seconds * 1000));
  const hour = Math.floor(ms / 3600000);
  const minute = Math.floor(ms / 60000) % 60;
  const second = Math.floor(ms / 1000) % 60;
  return `${hour ? `${hour}:` : ""}${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}
function confidence(value) { return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "—"; }
function observationTime(seconds) { return formatTime(seconds).replace(/\.000$/, ""); }
function maturityLabel(value) {
  if (!value) return "未返回";
  if(value.label==="immature"&&globalThis.pcDemo&&state.mode==="real"&&state.service?.adapter?.profile==="pc-sdk-1")return "未成熟果";
  return Object.hasOwn(maturityNames, value.label) ? maturityNames[value.label] : value.label;
}
function maturityStyle(label) { return Object.hasOwn(maturityStyles, label) ? maturityStyles[label] : null; }
function setProgress(message, done = null, total = null) {
  text("progress-text", message);
  const countVisible = state.running && total > 1 && done > 0 && done < total;
  text("progress-count", countVisible ? `${done} / ${total}` : "");
  ui["progress-count"].hidden = !countVisible;
  if (total !== null) ui.progress.max = Math.max(1, total);
  if (done !== null) ui.progress.value = done;
  renderOperationProgress();
  queueDashboardRefresh();
}
// The button offers exactly the configured service capability. A lazy-loadable
// model can be attempted, but is not reported ready before its first real run.
function analysisAction(session, caps = session.service?.adapter?.capabilities || {}) {
  const fruit = caps.detection === true || caps.segmentation === true;
  const marker = !fruit && caps.markers === true;
  const base = fruit ? "开始分析" : marker ? "开始码牌分析" : "模型未接入";
  if (session.mode === "demo") return {label:"已确认档案回放",disabled:true,note:"演示档案不是本次实时推理。"};
  if (session.running) return {label:marker?"码牌分析中…":"分析中…",disabled:true,note:"可切换页面、主题；不改变当前任务。"};
  if (session.serviceError || !session.service) return {label:"等待模型服务",disabled:true,note:session.serviceError?"连接异常，请刷新检查本地服务。":"正在确认本机服务能力。"};
  if (!fruit && !marker) return {label:base,disabled:true,note:"当前只能查看原始影像；尚无可用的检测服务。"};
  if (session.sourceLoading) return {label:"读取影像中…",disabled:true,note:"原始画面准备完成后即可开始。"};
  if (!session.ready || !session.source) return {label:base,disabled:true,note:"请先导入影像或连接视频流。"};
  if (session.service.adapter?.ready === false) return {label:marker?"加载码牌服务并分析":"加载模型并分析",disabled:false,note:"模型尚未就绪；点击后先尝试加载与验证运行环境。"};
  return {label:base,disabled:false,note:marker?"仅分析码牌候选，不是草莓检测。":"当前模型就绪，可开始真实分析。"};
}
function syncButtons() {
  const action = analysisAction(state,capabilities());
  ui.analyze.disabled = action.disabled;
  ui.cancel.disabled = !state.running;
  ui.interval.disabled = state.running || state.mode !== "real";
  ui["max-frames"].disabled = state.running || state.mode !== "real";
  const hasExport = state.results.length > 0 || state.failures.length > 0;
  ui["export-json"].disabled = !hasExport;
  ui["export-csv"].disabled = !hasExport;
  ui["export-image"].disabled = !state.drawingReady || state.selected < 0;
  const captureButton = $("export-replay-capture");
  if (captureButton) captureButton.disabled = state.replayExporting === true || !canCaptureReplay(state);
  const retainedOnly = state.retainedFrameReady && !$("result-base")?.hidden && state.mode === "real";
  ui["show-source"].disabled = !state.source || !state.ready || (state.selected < 0 && !retainedOnly) || (state.running && state.source.kind !== "video") || (state.source.kind === "rtsp" && !rtsp.connected);
  text("analyze",action.label);
  ui.analyze.title = [action.note,state.service?.adapter?.readiness_note,state.service?.adapter?.input_constraint].filter(Boolean).join(" · ");
  dashboardText("analysis-action-note",action.note);
  globalThis.pcDemo?.sync(action);
  const reviewJump=$("review-goto-viewer");
  if(reviewJump)reviewJump.disabled=ui["show-source"].disabled||state.selected<0;
  text("show-source", ui["result-canvas"].hidden && !retainedOnly ? "查看识别叠加" : ui["result-canvas"].hidden && state.selected >= 0 ? "查看识别叠加" : "原始画面");
  syncRunMode();
  syncOverlayControls();
  syncFruitControls();
  renderOperationProgress();
  syncReviewPreview();
  queueDashboardRefresh();
}
function resetMetrics() {
  renderObservation();
  const caps = capabilities();
  for (const [metric, cap] of [["count", "detection"], ["maturity", "maturity"], ["size", "physical_size"], ["markers", "markers"]]) {
    text(`metric-${metric}`, "—");
    text(metric === "markers" ? "metric-marker-note" : `metric-${metric}-note`, caps[cap] ? "等待分析" : "未接入");
  }
  text("detail-state", "尚未分析");
  ui["object-rows"].replaceChildren(emptyRow("打开影像后，查看实际果实结果。"));
  ui["marker-details"].hidden = true;
  ui["result-warning"].hidden = true;
  ui["result-notes"].hidden = true;
  ui["result-notes"].open = false;
}
function emptyRow(message) {
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.colSpan = 5; cell.className = "empty-cell"; cell.textContent = message;
  row.append(cell); return row;
}
function renderAdapter(adapter) {
  text("adapter-name", `${adapter.name}${adapter.version ? ` · ${adapter.version}` : ""}`);
  text("adapter-description", [adapter.description || "通过标准接口返回推理结果", adapter.readiness_note, adapter.input_constraint].filter(Boolean).join(" · "));
  ui.capabilities.replaceChildren(...Object.entries(capabilityNames).map(([key, label]) => {
    const item = document.createElement("div");
    item.className = `capability${adapter.capabilities[key] ? " available" : ""}`;
    item.append(document.createTextNode(label));
    const value = document.createElement("span");
    value.textContent = adapter.capabilities[key] ? adapter.ready === false ? "支持 · 待验证" : "已提供" : "未接入";
    item.append(value); return item;
  }));
}
function renderServiceStatus() {
  const adapter = state.service?.adapter;
  if (!adapter) return;
  const caps = adapter.capabilities;
  const warnings = Array.isArray(state.service.warnings) ? state.service.warnings.filter(Boolean) : [];
  text("service-diagnostics", warnings.join("\n"));
  ui["service-diagnostics"].hidden = !warnings.length;
  let status = "", message = "";
  let type = "";
  if (!caps.detection && !caps.segmentation) {
    status = caps.markers ? "码牌识别" : "影像预览";
    message = caps.markers ? "当前仅识别码牌；草莓成熟度模型未启用。" : "草莓模型尚未启用，当前仅可预览影像。";
    type = "warning";
  } else if (adapter.ready === false) {
    status = "模型待验证";
    message = "草莓模型尚未就绪，开始观察时将验证运行环境。";
    type = "warning";
  } else if (!caps.maturity) {
    status = "草莓模型已连接";
    message = "当前模型不提供成熟度类别。";
    type = "warning";
  } else {
    status = "草莓模型已连接";
  }
  if (!message && warnings.length) { message = "模型有运行提示，可展开查看。"; type = "warning"; }
  text("model-status", status);
  ui["model-status"].className = `model-status${type ? ` ${type}` : " ready"}`;
  // The compact observation-window phase is the primary model status. Keep
  // diagnostics and actionable errors, not a second global banner for the
  // same marker-only / not-loaded / replay state.
  if (message && !caps.maturity && (caps.detection || caps.segmentation) && adapter.ready !== false) notice(message, type);
  else notice("");
}
// The retained base never contains inference paint.  The existing interaction
// canvas is transparent and receives only a fully prepared overlay.  Resizing
// or clearing either visible canvas before an asynchronous decode is complete
// used to produce a black flash (and briefly mismatched the result statistics).
function setViewerLoading(message = "") {
  const badge = $("viewer-loading");
  if (badge) { if (badge.textContent !== message) badge.textContent = message; badge.hidden = !message; }
}
function prepareCanvas(width, height, alpha = true) {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d", {alpha});
  if (!ctx) throw new Error("浏览器无法创建观察画布");
  return {canvas, ctx};
}
function commitCanvas(destination, buffer) {
  const ctx = destination.getContext("2d");
  if (!ctx) throw new Error("浏览器无法绘制观察画布");
  if (destination.width !== buffer.width) destination.width = buffer.width;
  if (destination.height !== buffer.height) destination.height = buffer.height;
  ctx.clearRect(0, 0, buffer.width, buffer.height);
  ctx.drawImage(buffer, 0, 0);
}
function retainVisibleFrame() {
  const base = $("result-base");
  if (!base) return false;
  if (!base.hidden && state.retainedFrameReady) return true;
  const video = ui["source-video"], image = ui["source-image"];
  let source, width, height;
  if (!video.hidden && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
    source = video; width = video.videoWidth; height = video.videoHeight;
  } else if (!image.hidden && image.complete && image.naturalWidth && image.naturalHeight) {
    source = image; width = image.naturalWidth; height = image.naturalHeight;
  }
  if (!source) return false;
  try {
    const buffer = prepareCanvas(width, height, false);
    buffer.ctx.drawImage(source, 0, 0, width, height);
    commitCanvas(base, buffer.canvas);
    state.retainedFrameReady = true;
    state.retainedFrameSource = state.source;
    return true;
  } catch { return false; }
}
function exposeRetainedFrame() {
  const base = $("result-base");
  if (!base || !state.retainedFrameReady) return false;
  base.hidden = false;
  ui["source-image"].hidden = true; ui["source-video"].hidden = true;
  ui["empty-state"].hidden = true;
  return true;
}
function clearResults(keepRetained = false) {
  globalThis.v7?.reset();
  globalThis.pcDemo?.clear();
  state.drawEpoch++;
  clearFruitSelection(false);
  clearPendingSample();hideFrameHover();
  for (const item of state.results) if (item.previewURL?.startsWith("blob:")) URL.revokeObjectURL(item.previewURL);
  state.results = []; state.failures = []; state.selected = -1; state.pendingFrameIndex = -1; state.drawingReady = false;
  ui["frame-strip"].replaceChildren(); ui["frame-strip"].hidden = true;
  $("review-frame-list")?.replaceChildren();
  const reviewEmpty=$("review-frame-empty");if(reviewEmpty)reviewEmpty.hidden=false;
  dashboardText("review-current-caption","尚无采样画面");
  ui["result-canvas"].hidden = true;
  ui["result-canvas"].setAttribute("aria-busy", "false");
  const base = $("result-base");
  if (base) base.hidden = !(keepRetained && state.retainedFrameReady);
  if (!keepRetained) { state.retainedFrameReady = false; state.retainedFrameSource = null; }
  setViewerLoading();
  resetMetrics(); renderReviewControls(null); syncButtons();
}

// Run modes intentionally share only display/result rendering. A recorded
// archive is never transmitted to /api/infer or substituted for a real run.
function isConfirmedReplay(body) {
  const p = body?.provenance;
  return body?.available === true && p?.kind === "recorded_model_inference" &&
    Boolean(p.reviewed_by && p.reviewed_at && p.model_version && p.model_sha256) &&
    Array.isArray(body.frames) && body.frames.length > 0 &&
    body.frames.every((f) => {
      const r = f?.result, c = r?.context;
      return typeof f.image_url === "string" && /^\/api\/demo-replay\/frame\/\d+$/.test(f.image_url) &&
        r?.status === "ok" && r.adapter?.capabilities?.detection === true &&
        Array.isArray(r.objects) && Array.isArray(r.markers) &&
        Number.isInteger(c?.frame_index) && Number.isInteger(c.width) && c.width > 0 &&
        Number.isInteger(c.height) && c.height > 0;
    }) && new Set(body.frames.map((f) => f.result.context.frame_index)).size === body.frames.length;
}
async function loadReplayManifest() {
  try {
    const response = await fetch("/api/demo-replay", {cache:"no-store"});
    if (!response.ok) throw new Error("无法读取已确认演示档案");
    const body = await response.json();
    state.archive = isConfirmedReplay(body) ? body : {available:false, frames:[], reason:body?.reason || "演示档案尚未通过来源与审核确认。"};
  } catch {
    state.archive = {available:false,frames:[],reason:"尚无可读取的已确认草莓检测档案。"};
  }
  syncRunMode();
}
function syncRunMode() {
  if (typeof document.querySelectorAll === "function") {
    for (const button of document.querySelectorAll("[data-run-mode]")) {
      if (!["real","demo"].includes(button.dataset.runMode)) continue;
      const selected = state.mode === button.dataset.runMode;
      button.setAttribute("aria-pressed", String(selected));
        button.disabled = state.running || state.sourceLoading || (button.dataset.runMode === "demo" && state.archive?.available !== true);
      if (button.dataset.runMode === "demo" && !state.archive?.available) button.title = state.archive?.reason || "正在核对演示档案";
      else button.removeAttribute("title");
    }
  }
  const p = state.archive?.provenance;
  const confirmed = state.archive?.available === true;
  const actual = state.mode === "real";
  dashboardText("mode-summary", actual ? state.source?.sampleId==="pc-rack" || state.source?.synthetic ? "合成素材 · 模型实跑" : "当前素材 · 本机推理" : "演示模式 · 已核对历史检测（非当前推理）");
  const archiveDetail = confirmed ? `${p.model_version} · ${p.reviewed_at}${p.source_description ? " · " + p.source_description : ""}。仅回放已审核的检测记录。` :
    state.archive ? state.archive.reason || "未确认草莓识别结果。" : "正在核对演示档案。";
  dashboardText("archive-provenance",confirmed?(actual?"演示档案就绪":"已核对历史结果"):state.archive?"演示档案待提供":"核对演示档案中");
  dashboardText("archive-explanation",archiveDetail);
  const archiveProvenance=$("archive-provenance");if(archiveProvenance)archiveProvenance.title=archiveDetail;
}
async function loadDefaultVideo() {
  if (!state.service || state.source || state.sourceLoading || state.mode !== "real") return;
  const sample = state.service.samples?.find((item) => item.kind === "video");
  if (sample) {
    await loadSource({name:sample.name,kind:sample.kind,url:sample.url,ownedURL:false,defaultPreview:true,...sampleVideoMetadata(sample)});
    if (state.source?.defaultPreview && state.ready && state.selected < 0) {
      text("viewer-note", capabilities().detection || capabilities().segmentation ? "企业实拍样例 · 尚未运行本次草莓算法。" : "企业实拍样例 · 仅原始观测，草莓模型未接入。");
    }
  }
}
function resetMediaForRunMode() {
  const retained = retainVisibleFrame();
  requestCancellation();
  if (rtsp.active || state.source?.kind === "rtsp") void disconnectRTSP(false);
  state.sourceEpoch++; state.analysisEpoch++;
  if (state.source?.ownedURL) URL.revokeObjectURL(state.source.url);
  ui["source-video"].pause();
  ui["source-video"].removeAttribute("src");
  ui["source-video"].load();
  ui["source-image"].removeAttribute("src");
  ui["source-video"].hidden = true; ui["source-image"].hidden = true;
  ui["empty-state"].hidden = retained;
  ui["video-options"].hidden = true; ui["source-info"].hidden = true;
  state.source = null; state.ready = false; state.running = false;
  state.sourceLoading = false; state.stopRequested = false; state.sampling = null;
  clearResults(retained);
  if (retained) { exposeRetainedFrame(); setViewerLoading("切换运行模式 · 保留上一原始画面"); }
}
async function selectRunMode(mode) {
  if (!["real","demo"].includes(mode) || state.mode === mode || state.running || state.sourceLoading) return;
  if (mode === "demo" && !state.archive?.available) {
    dashboardText("mode-summary", "真实运行 · 演示模式暂不可用");
    return;
  }
  if (state.results.length && (state.mode === "real" || state.results.some((item)=>item.review?.updated_at)) &&
      typeof window.confirm === "function" && !window.confirm("切换模式会清空当前页面的分析和人工复核记录。请先导出需要保留的结果；确认切换吗？")) return;
  const ticket = ++state.replayRequest;
  state.mode = mode;
  resetOperation(mode === "demo" ? "replay_loading" : "idle");
  resetMediaForRunMode();
  if (mode === "real") {
    if (state.service?.adapter) { renderAdapter(state.service.adapter); renderServiceStatus(); }
    setProgress("请选择真实素材或载入企业视频",0,1);
    await loadDefaultVideo();
    return;
  }
  const frames = state.archive.frames;
  const items = [];
  state.sourceLoading = true;
  state.source = {name:state.archive.source_name || state.archive.source?.name || "已确认检测档案",kind:"replay",ownedURL:false};
  ui["source-info"].hidden = false;
  text("source-name",state.source.name);
  text("source-detail","已确认历史结果 · 正在读取原始画面");
  text("frame-caption","历史检测档案");
  setProgress("读取已核对档案…",0,frames.length);
  syncButtons();
  try {
    for (const frame of frames) {
      const response = await fetch(frame.image_url, {cache:"no-store"});
      if (!response.ok) throw new Error("档案的原始画面不可用");
      const url = URL.createObjectURL(await response.blob());
      try {
        const image = await loadImage(url);
        if (state.replayRequest !== ticket || state.mode !== "demo") { URL.revokeObjectURL(url); break; }
        if (image.naturalWidth !== frame.result.context.width || image.naturalHeight !== frame.result.context.height) throw new Error("档案原始画面尺寸与检测结果不一致");
        items.push({response:frame.result,previewURL:url});
        setProgress("读取已确认历史档案",items.length,frames.length);
      } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
      }
    }
    if (state.replayRequest !== ticket || state.mode !== "demo") {
      for (const item of items) URL.revokeObjectURL(item.previewURL);
      return;
    }
    if (items.length !== frames.length) throw new Error("档案不完整");
    state.results = items;
    state.ready = true; state.sourceLoading = false;
    state.source.width = items[0].response.context.width;
    state.source.height = items[0].response.context.height;
    resetOperation("replay_ready");
    renderAdapter(items[0].response.adapter);
    text("model-status","已确认历史检测回放");
    ui["model-status"].className = "model-status ready";
    notice("");
    text("source-detail",`原始档案 · ${items.length} 个已确认画面`);
    ui["empty-state"].hidden = true;
    items.forEach((_, index)=>appendFrameButton(index));
    await selectFrame(0);
    setProgress("历史档案已就绪；未运行本次模型",0,1);
  } catch (error) {
    for (const item of items) URL.revokeObjectURL(item.previewURL);
    if (state.replayRequest !== ticket || state.mode !== "demo") return;
    state.archive = {available:false,frames:[],reason:`演示档案无法核验：${error.message}`};
    state.sourceLoading = false; state.ready = false; state.mode = "real";
    resetMediaForRunMode(); resetOperation("idle");
    if (state.service?.adapter) { renderAdapter(state.service.adapter); renderServiceStatus(); }
    await loadDefaultVideo();
  } finally { if (state.replayRequest === ticket) syncButtons(); }
}
function initRunMode() {
  if (typeof document.querySelectorAll !== "function") return;
  for (const button of document.querySelectorAll("[data-run-mode]")) button.addEventListener("click",()=>void selectRunMode(button.dataset.runMode));
  syncRunMode();
}

// Media clock, acquisition count and completed requests deliberately describe
// different things. Browser media metadata does not imply a source frame count.
function clockMS() { return typeof performance !== "undefined" ? performance.now() : Date.now(); }
function resetOperation(phase = "idle", planned = 0) {
  state.operation = {phase, planned, sampled:0, submitted:0, processed:0, successful:0, failed:0,
    measuredDurationMS:null, successfulFruit:0, startedAt:null, lastMeasuredAt:null};
  renderOperationProgress();
}
function measuredSampleThroughput(operation, mode = "real") {
  if (mode !== "real" || operation.successfulFruit < 2 || !Number.isFinite(operation.startedAt) ||
      !Number.isFinite(operation.lastMeasuredAt) || operation.lastMeasuredAt <= operation.startedAt) return null;
  return operation.successfulFruit * 1000 / (operation.lastMeasuredAt - operation.startedAt);
}
function updateProgressBar(id, value, maximum) {
  const progress = $(id);
  if (!progress) return;
  progress.max = Math.max(1, maximum || 1);
  progress.value = Math.max(0,Math.min(progress.max,value || 0));
}
function renderMediaProgress() {
  const source = state.source;
  const video = ui["source-video"];
  if (source?.kind === "video" && state.ready && Number.isFinite(source.duration)) {
    const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const totalFrames = Number.isInteger(source.total_frames) && source.total_frames > 0 ? ` · 总 ${source.total_frames} 帧` : " · 源总帧数未提供";
    dashboardText("media-progress-text", `${observationTime(current)} / ${observationTime(source.duration)}${totalFrames}`);
    const mediaProgress = $("media-progress-text");
    if (mediaProgress) mediaProgress.title = source.source_metadata_basis === "sha256_verified_offline_video_scan" ?
      `素材字节 SHA-256 已核验，原视频实扫 ${source.total_frames} 帧；源编码帧率 ${source.source_fps} FPS（不是模型推理 FPS）` :
      source.source_metadata_basis==="sdk_video_header"?"原片容器记录的帧数，巡检结束后核对。":
      source.source_metadata_basis==="sdk_original_pts"?"全片已逐帧核对原始时间戳。":"浏览器媒体时长，源总帧数未核验。";
    updateProgressBar("media-progress", current, source.duration);
  } else if (source?.kind === "rtsp") {
    dashboardText("media-progress-text",rtsp.connected ? "RTSP 实时源 · 未知总长度" : "RTSP 未接入");
    updateProgressBar("media-progress",0,1);
  } else if (source?.kind === "replay") {
    dashboardText("media-progress-text",state.results.length ? `档案画面 ${state.selected+1} / ${state.results.length}` : "读取历史画面");
    updateProgressBar("media-progress",state.selected+1,state.results.length);
  } else {
    dashboardText("media-progress-text",source?.kind === "image" && state.ready ? "图片 · 单画面" : "等待媒体");
    updateProgressBar("media-progress",source?.kind === "image" && state.ready ? 1 : 0,1);
  }
}

// Image navigation is intentionally a presentation-only transform. The actual
// native image and both retained canvases keep their source dimensions, bytes
// and inference coordinates. Video controls/clock are never transformed.
const imageView = {source:null, frame:null, enabled:false, scale:1, x:0, y:0, drag:null, suppressUntil:0};
const IMAGE_ZOOM_MIN = 1, IMAGE_ZOOM_MAX = 4, IMAGE_ZOOM_STEP = .25;

// Display white balance never changes an acquired frame. SVG filters render
// both halves of comparison from the SAME SourceGraphic: no cloned video,
// secondary clock, decoder, seek, redraw or canvas acquisition is involved.
const COLOR_BALANCE_PRESET = Object.freeze({r:.88,g:1.18,b:.92});
const colorView = {source:null,mode:"original",strength:65,split:50,drag:null};
const COLOR_MODES = ["original","balanced","compare"];
function balanceGains(strength) {
  const fraction=Math.max(0,Math.min(100,Number.isFinite(strength)?strength:65))/100;
  return Object.fromEntries(Object.entries(COLOR_BALANCE_PRESET).map(([channel,gain])=>[channel,1+(gain-1)*fraction]));
}
function opticalMediaPresentation(session,layers) {
  const base=layers.base,image=layers.image,video=layers.video;
  const visibleBase=base?.hidden===false&&session.retainedFrameReady&&base.width>0&&base.height>0;
  const visibleImage=image?.hidden===false&&image.complete&&image.naturalWidth>0&&image.naturalHeight>0;
  // A playing native source may briefly report metadata-only during a stall;
  // its already-presented frame and chosen view must not reset on buffering.
  const visibleVideo=video?.hidden===false&&video.videoWidth>0&&video.videoHeight>0&&(video.readyState>=2||(session.ready&&video.readyState>=1));
  const active=Boolean(visibleBase||visibleImage||visibleVideo);
  const visibleSource=active?(visibleBase?(session.retainedFrameSource||session.source):session.source):null;
  return {active,source:visibleSource,kind:visibleSource?.kind||null,
    available:Boolean(active&&visibleSource&&visibleSource===session.source&&session.ready&&!session.sourceLoading),
    layer:visibleBase?"result-base":visibleImage?"source-image":visibleVideo?"source-video":null,
    width:visibleBase?base.width:visibleImage?image.naturalWidth:visibleVideo?video.videoWidth:0,
    height:visibleBase?base.height:visibleImage?image.naturalHeight:visibleVideo?video.videoHeight:0};
}
function currentOpticalMediaPresentation() {
  return opticalMediaPresentation(state,{base:$("result-base"),image:ui["source-image"],video:ui["source-video"]});
}
function balanceComparisonGeometry(viewWidth,viewHeight,sourceWidth,sourceHeight,zoom,panX,panY,split) {
  if(![viewWidth,viewHeight,sourceWidth,sourceHeight,zoom].every(value=>Number.isFinite(value)&&value>0))return null;
  const fit=Math.min(viewWidth/sourceWidth,viewHeight/sourceHeight)*zoom;
  const mediaWidth=sourceWidth*fit;
  const mediaLeft=(viewWidth-mediaWidth)/2+(Number.isFinite(panX)?panX:0);
  const visibleLeft=Math.max(0,mediaLeft),visibleRight=Math.min(viewWidth,mediaLeft+mediaWidth);
  if(visibleRight<=visibleLeft)return null;
  // The split slider spans only visible image pixels, not portrait padding.
  const fraction=Math.max(.05,Math.min(.95,(Number.isFinite(split)?split:50)/100));
  const dividerX=visibleLeft+(visibleRight-visibleLeft)*fraction;
  // SVG primitive coordinates are from the untransformed element bounding
  // box. Undo the common CSS pan/zoom before setting the filter split.
  const transformedLeft=(viewWidth-viewWidth*zoom)/2+(Number.isFinite(panX)?panX:0);
  const maskX=Math.max(0,Math.min(1,(dividerX-transformedLeft)/(viewWidth*zoom)));
  return {visibleLeft,visibleRight,dividerX,maskX};
}
function currentBalanceComparisonGeometry(media=currentOpticalMediaPresentation()) {
  const viewer=$("viewer");if(!viewer||!media.active)return null;
  const still=(media.kind==="image"||media.kind==="replay")&&imageView.source===media.source;
  return balanceComparisonGeometry(viewer.clientWidth,viewer.clientHeight,media.width,media.height,
    still?imageView.scale:1,still?imageView.x:0,still?imageView.y:0,colorView.split);
}
function setOpticalAttribute(element,name,value) {
  if(!element?.setAttribute)return;
  const next=String(value);if(element.getAttribute?.(name)!==next)element.setAttribute(name,next);
}
function syncBalanceFilterGains() {
  const gains=balanceGains(colorView.strength);
  for(const [channel,gain] of Object.entries(gains))for(const scope of ["full","compare"])
    setOpticalAttribute($(`balance-${scope}-${channel}`),"slope",gain.toFixed(3));
  const output=$("balance-strength-value"),control=$("balance-strength");
  if(output){const next=`${Math.round(colorView.strength)}%`;if(output.textContent!==next)output.textContent=next;}
  if(control){control.value=String(colorView.strength);setOpticalAttribute(control,"aria-valuetext",`${Math.round(colorView.strength)}% 视觉增益强度`);}
}
function syncBalanceComparisonGeometry(media=currentOpticalMediaPresentation()) {
  const viewer=$("viewer");if(!viewer?.style?.setProperty||colorView.mode!=="compare"||!media.active)return;
  const geometry=currentBalanceComparisonGeometry(media);if(!geometry)return;
  // Set a dynamic right-half mask using full primitive region coordinates.
  // SourceGraphic and its corrected twin are combined without moving either.
  const mask=$("balance-split-mask");
  setOpticalAttribute(mask,"x",`${(100*geometry.maskX).toFixed(5)}%`);
  setOpticalAttribute(mask,"width",`${(100*(1-geometry.maskX)).toFixed(5)}%`);
  viewer.style.setProperty("--balance-divider-x",`${geometry.dividerX}px`);
  const control=$("balance-split");if(control){
    control.value=String(colorView.split);setOpticalAttribute(control,"aria-valuetext",`原图占可见画面的 ${Math.round(colorView.split)}%`);
  }
}
function syncColorViewer() {
  const viewer=$("viewer");if(!viewer?.style?.setProperty)return;
  const media=currentOpticalMediaPresentation();
  if(colorView.source!==media.source){Object.assign(colorView,{source:media.source,mode:"original",split:50,drag:null});}
  if(!media.available)colorView.drag=null;
  const mode=media.active?colorView.mode:"original";
  setOpticalAttribute(viewer,"data-color-mode",mode);
  for(const choice of COLOR_MODES){const button=$(`color-mode-${choice}`);if(button){
    button.disabled=!media.available;
    setOpticalAttribute(button,"aria-pressed",String(choice===mode));
  }}
  const label=$("balance-display-label");if(label)label.hidden=mode==="original";
  const chrome=$("balance-compare-chrome"),splitControl=$("balance-split-control"),splitInput=$("balance-split");
  if(chrome)chrome.hidden=mode!=="compare";
  if(splitControl)splitControl.hidden=mode!=="compare";
  if(splitInput)splitInput.disabled=!media.available||mode!=="compare";
  const strength=$("balance-strength");if(strength)strength.disabled=!media.available;
  syncBalanceFilterGains();syncBalanceComparisonGeometry(media);
}
function selectColorViewMode(mode) {
  const media=currentOpticalMediaPresentation();if(!COLOR_MODES.includes(mode)||!media.available)return false;
  colorView.source=media.source;colorView.mode=mode;colorView.drag=null;
  // Pure presentation changes: this must not call showSource/selectFrame,
  // start/pause the player, or interfere with ongoing model acquisition.
  syncColorViewer();return true;
}
function setBalanceStrength(value) {
  if(!Number.isFinite(value))return false;
  colorView.strength=Math.max(0,Math.min(100,value));syncBalanceFilterGains();return true;
}
function setBalanceSplit(value) {
  if(colorView.mode!=="compare"||!Number.isFinite(value))return false;
  colorView.split=Math.max(5,Math.min(95,Math.round(value)));syncBalanceComparisonGeometry();return true;
}
function initColorViewer() {
  for(const choice of COLOR_MODES)$(`color-mode-${choice}`)?.addEventListener("click",()=>selectColorViewMode(choice));
  $("balance-strength")?.addEventListener("input",event=>setBalanceStrength(Number(event.target.value)));
  $("balance-split")?.addEventListener("input",event=>setBalanceSplit(Number(event.target.value)));
  const viewer=$("viewer"),handle=$("balance-divider-handle");if(!viewer?.style?.setProperty||!handle)return;
  const dragPosition=event=>{
    const bounds=currentBalanceComparisonGeometry();if(!bounds)return;
    const x=event.clientX-viewer.getBoundingClientRect().left-(viewer.clientLeft||0);
    setBalanceSplit(100*(x-bounds.visibleLeft)/(bounds.visibleRight-bounds.visibleLeft));
  };
  handle.addEventListener("pointerdown",event=>{
    if(event.button!==0||colorView.mode!=="compare"||!currentOpticalMediaPresentation().available)return;
    event.preventDefault();event.stopPropagation();colorView.drag=event.pointerId;
    try{handle.setPointerCapture?.(event.pointerId);}catch{/* still draggable in its hit region */}
    dragPosition(event);
  });
  handle.addEventListener("pointermove",event=>{
    if(colorView.drag!==event.pointerId)return;event.preventDefault();event.stopPropagation();dragPosition(event);
  });
  const finish=event=>{
    if(colorView.drag!==event.pointerId)return;colorView.drag=null;
    try{handle.releasePointerCapture?.(event.pointerId);}catch{/* capture already released */}
  };
  for(const name of ["pointerup","pointercancel","lostpointercapture"])handle.addEventListener(name,finish);
  handle.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();});
  syncColorViewer();
}
function imagePanBounds(viewWidth, viewHeight, sourceWidth, sourceHeight, zoom) {
  if (![viewWidth,viewHeight,sourceWidth,sourceHeight,zoom].every(value=>Number.isFinite(value)&&value>0)) return null;
  const fitted = Math.min(viewWidth/sourceWidth,viewHeight/sourceHeight)*zoom;
  return {x:Math.max(0,(sourceWidth*fitted-viewWidth)/2),y:Math.max(0,(sourceHeight*fitted-viewHeight)/2)};
}
function clampImagePan(x,y,bounds) {
  if(!bounds)return {x:0,y:0};
  return {x:Math.max(-bounds.x,Math.min(bounds.x,Number.isFinite(x)?x:0)),y:Math.max(-bounds.y,Math.min(bounds.y,Number.isFinite(y)?y:0))};
}
function imageViewerPresentation(session, layers) {
  const baseVisible=layers.base?.hidden===false&&session.retainedFrameReady&&layers.base.width>0&&layers.base.height>0;
  const rawVisible=layers.image?.hidden===false&&layers.image.complete&&layers.image.naturalWidth>0&&layers.image.naturalHeight>0;
  const visibleSource=baseVisible?(session.retainedFrameSource||session.source):session.source;
  const kind=visibleSource?.kind;
  const still=kind==="image"||kind==="replay";
  const pixels=still&&(baseVisible||rawVisible);
  const ownSource=visibleSource===session.source;
  const selectedReplay=pixels&&ownSource&&kind==="replay"?session.results[session.selected]||null:null;
  return {kind:pixels?"image":kind==="video"?"video":kind==="rtsp"?"rtsp":still?"image":"none",pixels,
    source:pixels?visibleSource:null,frame:selectedReplay,
    enabled:pixels&&ownSource&&session.ready&&!session.sourceLoading,
    width:baseVisible?layers.base.width:rawVisible?layers.image.naturalWidth:0,
    height:baseVisible?layers.base.height:rawVisible?layers.image.naturalHeight:0,
    backdrop:pixels?(kind==="replay"?selectedReplay?.previewURL||null:visibleSource?.url||null):null};
}
function currentImageViewerPresentation() {
  return imageViewerPresentation(state,{base:$("result-base"),image:ui["source-image"]});
}
function applyImageViewerTransform(presentation=currentImageViewerPresentation()) {
  const viewer=$("viewer"); if(!viewer?.style?.setProperty)return;
  const scale=presentation.pixels?imageView.scale:1;
  const bounds=imagePanBounds(viewer.clientWidth,viewer.clientHeight,presentation.width,presentation.height,scale);
  if(!presentation.pixels||scale===1){imageView.x=0;imageView.y=0;}
  else if(bounds)Object.assign(imageView,clampImagePan(imageView.x,imageView.y,bounds));
  viewer.style.setProperty("--image-view-scale",String(scale));
  viewer.style.setProperty("--image-view-x",`${imageView.x}px`);
  viewer.style.setProperty("--image-view-y",`${imageView.y}px`);
  viewer.setAttribute("data-image-zoomed",String(presentation.enabled&&scale>1));
  viewer.setAttribute("data-image-panning",String(Boolean(imageView.drag?.moved)));
  const output=$("image-zoom-value"),out=$("image-zoom-out"),inc=$("image-zoom-in"),reset=$("image-zoom-reset");
  if(output){const value=`${Math.round(scale*100)}%`;if(output.textContent!==value)output.textContent=value;}
  if(out)out.disabled=!presentation.enabled||scale<=IMAGE_ZOOM_MIN;
  if(inc)inc.disabled=!presentation.enabled||scale>=IMAGE_ZOOM_MAX;
  if(reset)reset.disabled=!presentation.enabled||(scale===1&&imageView.x===0&&imageView.y===0);
  syncBalanceComparisonGeometry();
}
function syncImageViewer() {
  const viewer=$("viewer");if(!viewer?.style?.setProperty)return;
  const mode=currentImageViewerPresentation();
  // Switching raw/result of the same still preserves zoom. A different source
  // or a different replay image starts fitted instead of inheriting the pan.
  if(imageView.source!==mode.source||imageView.frame!==mode.frame){
    Object.assign(imageView,{source:mode.source,frame:mode.frame,scale:1,x:0,y:0,drag:null,suppressUntil:0});
  }
  imageView.enabled=mode.enabled;
  if(!mode.enabled)imageView.drag=null;
  viewer.setAttribute("data-media-kind",mode.kind);
  viewer.closest?.(".review-panel")?.setAttribute("data-media-mode",state.source?.kind||"none");
  const tools=$("image-tools");if(tools)tools.hidden=!mode.enabled;
  const backdrop=$("media-backdrop");
  if(backdrop){
    if(mode.pixels&&mode.backdrop){if(backdrop.getAttribute("src")!==mode.backdrop)backdrop.setAttribute("src",mode.backdrop);backdrop.hidden=false;}
    else if(!mode.pixels){backdrop.hidden=true;backdrop.removeAttribute("src");}
    // In a replay-source transition an already decoded retained image still
    // has its previous backdrop; keep that until the new image commits.
  }
  applyImageViewerTransform(mode);
}
function setImageViewerZoom(value) {
  const mode=currentImageViewerPresentation();if(!mode.enabled||!Number.isFinite(value))return false;
  const zoom=Math.max(IMAGE_ZOOM_MIN,Math.min(IMAGE_ZOOM_MAX,value));
  const ratio=zoom/imageView.scale;
  imageView.x*=ratio;imageView.y*=ratio;imageView.scale=zoom;
  imageView.drag=null;imageView.suppressUntil=0;
  applyImageViewerTransform(mode);return true;
}
function initImageViewer() {
  const viewer=$("viewer");if(!viewer)return;
  $("image-zoom-out")?.addEventListener("click",()=>setImageViewerZoom(imageView.scale-IMAGE_ZOOM_STEP));
  $("image-zoom-in")?.addEventListener("click",()=>setImageViewerZoom(imageView.scale+IMAGE_ZOOM_STEP));
  $("image-zoom-reset")?.addEventListener("click",()=>setImageViewerZoom(1));
  if(!viewer.style?.setProperty)return;
  viewer.addEventListener("pointerdown",event=>{
    if(!imageView.enabled||imageView.scale<=1||event.button!==0||imageView.drag)return;
    const id=event.target?.id;
    if(!["source-image","result-base","result-canvas","viewer","media-backdrop"].includes(id))return;
    imageView.drag={id:event.pointerId,target:event.target,startX:event.clientX,startY:event.clientY,x:imageView.x,y:imageView.y,moved:false};
  });
  viewer.addEventListener("pointermove",event=>{
    const drag=imageView.drag;if(!drag||drag.id!==event.pointerId)return;
    const dx=event.clientX-drag.startX,dy=event.clientY-drag.startY;
    if(!drag.moved&&Math.hypot(dx,dy)<4)return;
    if(!drag.moved){drag.moved=true;try{drag.target.setPointerCapture?.(event.pointerId);}catch{/* no capture required */}}
    if(event.cancelable)event.preventDefault();
    imageView.x=drag.x+dx;imageView.y=drag.y+dy;
    applyImageViewerTransform();
  });
  const finish=event=>{
    const drag=imageView.drag;if(!drag||drag.id!==event.pointerId)return;
    imageView.drag=null;
    if(drag.moved){imageView.suppressUntil=clockMS()+300;try{drag.target.releasePointerCapture?.(event.pointerId);}catch{/* capture already released */}}
    applyImageViewerTransform();
  };
  for(const name of ["pointerup","pointercancel","lostpointercapture"])viewer.addEventListener(name,finish);
  viewer.addEventListener("pointerleave",event=>{if(imageView.drag&&!imageView.drag.moved)finish(event);});
  viewer.addEventListener("dragstart",event=>{if(imageView.enabled)event.preventDefault();});
  viewer.addEventListener("click",event=>{
    if(imageView.suppressUntil>clockMS()){event.preventDefault();event.stopPropagation();imageView.suppressUntil=0;}
  },true);
  if(typeof window.ResizeObserver==="function")new window.ResizeObserver(()=>{applyImageViewerTransform();}).observe(viewer);
  else window.addEventListener("resize",()=>applyImageViewerTransform());
  syncImageViewer();
  syncColorViewer();
}
function syncViewerState() {
  const viewer=$("viewer"); if(!viewer)return;
  const phase=state.operation.phase, caps=capabilities();
  const status=state.source?.kind==="rtsp"&&rtsp.status==="error"?"rtsp-error":state.serviceError||phase==="error"?"error":
    state.sourceLoading||phase==="model_loading"?"loading":state.running?"running":
    !state.source?"idle":!caps.detection&&!caps.segmentation?"unavailable":phase==="complete"||phase==="replay_ready"?"complete":state.ready?"ready":"idle";
  viewer.setAttribute("data-state",status);
  const empty=ui["empty-state"];
  if(empty&&!empty.hidden&&empty.querySelector) {
    const heading=empty.querySelector(".study-copy strong"), description=empty.querySelector(".study-copy p");
    const message=status==="rtsp-error"?["RTSP 连接失败","检查相机地址、网络和本地视频桥后重试；未生成模拟画面。"]:
      status==="error"?["影像暂不可用","请检查文件、推理服务或连接状态。"]:
      status==="loading"?["正在读取影像","等待解码完成后即可开启观测。"]:
      ["开始果实观测","选择演示模式或导入本地视频，查看实际识别结果。"];
    if(heading&&heading.textContent!==message[0])heading.textContent=message[0];
    if(description&&description.textContent!==message[1])description.textContent=message[1];
  }
  syncImageViewer();
  syncColorViewer();
}
function modelPhasePresentation(session, caps) {
  const phase = session.operation?.phase || "idle";
  const modelEnabled = Boolean(caps?.detection || caps?.segmentation);
  if (session.mode === "demo") return {label:phase === "replay_loading" ? "读取历史档案" : "已确认档案 · 非实时推理", tone:"demo"};
  if (session.serviceError) return {label:"服务未连接",tone:"error"};
  if (!session.service) return {label:"连接模型服务",tone:"loading"};
  if (!modelEnabled) {
    const activity = caps?.markers ? phase === "error" ? "码牌分析失败" : session.running ? "仅码牌分析中" : phase === "complete" ? "码牌分析完成" : "仅码牌候选" : "仅影像预览";
    return {label:`草莓模型未接入 · ${activity}`,tone:phase === "error" ? "error" : "unavailable"};
  }
  const waiting = session.service.adapter?.ready === false;
  const label = ({idle:waiting?"模型待加载/验证":"模型就绪 · 等待影像",loading:"载入影像",ready:waiting?"模型待加载/验证":"模型就绪 · 待推理",
    sampling:"算法采样中",model_loading:"模型加载/验证中",inferencing:"模型推理中",complete:"模型推理完成",unavailable:"模型结果未提供",
    cancelled:"推理已取消",error:"推理失败"})[phase] || "模型待运行";
  return {label,tone:waiting && ["idle","ready"].includes(phase) ? "unavailable" : phase};
}
function observationModelReadout(session) {
  const result = session.selected >= 0 ? session.results[session.selected]?.response : null;
  const adapter = result?.adapter || session.service?.adapter;
  const caps = adapter?.capabilities || {};
  const name = adapter?.name ? `${adapter.name}${adapter.version ? ` · ${adapter.version}` : ""}` : "等待模型服务";
  const isFruit = caps.detection === true && result?.status === "ok" && Array.isArray(result.objects);
  const isMarker = !caps.detection && !caps.segmentation && caps.markers === true && result?.status === "ok" && Array.isArray(result.markers);
  const prefix = result ? `第 ${session.selected + 1} 个采样画面 · ` : "";
  const decoded = isMarker ? result.markers.filter(marker=>marker?.status==="decoded_unverified"&&Number.isInteger(marker.marker_id_candidate)).length : 0;
  const frame = isFruit ? `${prefix}草莓 ${result.objects.length} 个` : isMarker ? `${prefix}码牌候选 ${result.markers.length} 个（非果实）${decoded?` · ${decoded} 个已解码、身份待核`:""}` :
    result ? `${prefix}草莓计数未提供` : caps.detection ? "尚无模型检测画面" : "草莓检测未接入";
  let duration = "暂无实测耗时";
  if (result?.status === "ok" && Number.isFinite(result.duration_ms) && result.duration_ms >= 0) {
    const kind = isMarker ? "码牌服务" : isFruit || caps.segmentation ? "模型服务" : "预览服务";
    duration = `${session.mode === "demo" ? "历史" : "本帧"}${kind} ${result.duration_ms.toFixed(0)} ms`;
  }
  return {name, frame, duration};
}
// Keep the six distinct stages visible. The current marker contract deliberately
// only accepts decoded_unverified; it never supplies a confirmed fruit identity.
function processingLaneReadout(session) {
  const result=session.selected>=0?session.results[session.selected]?.response:null;
  const caps=result?.adapter?.capabilities||session.service?.adapter?.capabilities||{};
  const usable=result?.status==="ok";
  const objects=usable&&Array.isArray(result.objects)?result.objects:[];
  const markers=usable&&Array.isArray(result.markers)?result.markers:[];
  const reading=(enabled,value)=>!enabled?"未接入":!usable?(result?"未返回":"待分析"):value;
  return {
    markers:reading(caps.markers,`${markers.length} 个`),
    decoded:reading(caps.markers,`${markers.filter(m=>m.status==="decoded_unverified"&&Number.isInteger(m.marker_id_candidate)).length} 个`),
    identity:!caps.markers?"未接入":!usable?"待核验":markers.length?"未确认":"无候选",
    detection:reading(caps.detection,`${objects.length} 个`),
    segmentation:reading(caps.segmentation,`${objects.filter(o=>o.mask||Array.isArray(o.polygon)&&o.polygon.length>2).length}/${objects.length} 个`),
    maturity:reading(caps.maturity,`${objects.filter(o=>o.maturity&&typeof o.maturity.label==="string").length}/${objects.length} 个`)
  };
}
function renderOperationProgress() {
  renderMediaProgress();
  const phase = state.operation.phase;
  const p = state.operation;
  const caps = capabilities();
  const modelEnabled = Boolean(caps.detection || caps.segmentation);
  const fps = $("inference-fps");
  const rate = measuredSampleThroughput(p,state.mode);
  if (fps) {
    if (fps.textContent !== (rate === null ? "未实测" : rate.toFixed(2))) fps.textContent = rate === null ? "未实测" : rate.toFixed(2);
    fps.setAttribute("data-unavailable",String(rate===null));
    fps.title = rate === null ? "没有足够的实际草莓推理吞吐测量；不是视频播放 FPS。" : "本次实际成功草莓采样帧数 / 处理用时（含取帧和服务），不是视频实时 FPS。";
  }
  if (state.mode === "demo") {
    dashboardText("sampling-progress-text",state.results.length ? `档案 ${state.results.length} 帧 · 无实时采样` : "正在读取档案");
    dashboardText("inference-progress-text","历史结果 · 未运行本次模型");
    updateProgressBar("sampling-progress",state.results.length,state.results.length);
    updateProgressBar("inference-progress",0,1);
  } else {
    dashboardText("sampling-progress-text",p.planned ? `${p.sampled} / ${p.planned} 帧 · ${p.phase === "sampling" ? "正在采样" : p.sampled === p.planned ? "采样完成" : "按设定间隔"}` : "未设定采样计划");
    const type = modelEnabled ? "模型" : caps.markers ? "码牌" : "预览";
    const working = state.running&&p.submitted>p.processed ? ` · 第 ${p.submitted} 帧处理中` : "";
    dashboardText("inference-progress-text",p.planned ? `${type}已处理 ${p.processed} / ${p.planned} 帧${p.failed ? ` · ${p.failed} 失败` : ""}${working}` : "等待分析");
    updateProgressBar("sampling-progress",p.sampled,p.planned);
    updateProgressBar("inference-progress",p.processed,p.planned);
  }
  const presentation = modelPhasePresentation(state,caps);
  dashboardText("model-phase",presentation.label);
  const model = $("model-phase");
  if (model) model.setAttribute("data-state",presentation.tone);
  const readout = observationModelReadout(state);
  dashboardText("viewer-adapter-name",readout.name);
  dashboardText("viewer-frame-result",readout.frame);
  dashboardText("viewer-inference-time",readout.duration);
  globalThis.pcDemo?.progress();
  globalThis.v7?.progress();
  for(const [key,value] of Object.entries(processingLaneReadout(state)))dashboardText(`pipe-${key}`,value);
  syncViewerState();
}

async function loadService() {
  try {
    const response = await fetch("/api/status", {cache: "no-store"});
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "无法读取服务状态");
    if (!body.adapter || !body.adapter.capabilities) throw new Error("服务未返回有效的能力声明");
    state.service = body;
    state.serviceError = false;
    renderAdapter(body.adapter);
    renderServiceStatus();
    const samples = Array.isArray(body.samples) ? body.samples : [];
    ui["sample-select"].replaceChildren(...samples.map((sample, index) => {
      const option = document.createElement("option"); option.value = String(index); option.textContent = sample.name; return option;
    }));
    ui["sample-picker"].hidden = samples.length === 0;
    if (body.limits?.max_frames) ui["max-frames"].max = body.limits.max_frames;
    resetMetrics(); syncButtons();
    await loadReplayManifest();
    if (!state.source && !state.sourceLoading && !state.running) {
      if (state.archive?.available) await selectRunMode("demo");
      else await loadDefaultVideo();
    }
  } catch (error) {
    state.serviceError = true;
    notice(`${error.message}。请确认本地服务仍在运行，然后刷新页面。`, "error");
    renderObservation(null, "offline");
    text("model-status", "服务未连接");
    ui["model-status"].className = "model-status error";
    text("adapter-name", "服务未连接");
    text("adapter-description", "无法读取当前能力");
    syncRunMode();
    renderOperationProgress();
    queueDashboardRefresh();
  }
}

function requestCancellation() {
  if (!state.running) return;
  globalThis.pcDemo?.cancel();
  state.stopRequested = true;
  state.controller?.abort();
  setProgress("正在取消；已完成的帧可以导出");
}
function sourceKind(file) {
  if (file.type.startsWith("image/") || /\.(jpe?g|png|webp|bmp)$/i.test(file.name)) return "image";
  if (file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|ogv|ogg|avi|mkv)$/i.test(file.name)) return "video";
  throw new Error("请选择图片或视频文件");
}

function sampleVideoMetadata(sample) {
  if (sample?.kind !== "video" || sample.source_metadata_basis !== "sha256_verified_offline_video_scan" ||
      !Number.isInteger(sample.total_frames) || sample.total_frames <= 0 ||
      !Number.isFinite(sample.source_fps) || sample.source_fps <= 0 || !/^[a-f0-9]{64}$/.test(sample.source_sha256 || "")) return {};
  return {total_frames: sample.total_frames, source_fps: sample.source_fps, source_sha256: sample.source_sha256,
    source_metadata_basis: sample.source_metadata_basis};
}

async function verifyKnownLocalVideo(file, source) {
  // Only fingerprint files matching a known reference length; do not hash an
  // unrelated large upload or derive frame totals from nominal duration*FPS.
  const candidates = (state.service?.samples || []).filter(sample => sample.kind === "video" &&
    sample.source_bytes === file.size && sampleVideoMetadata(sample).total_frames);
  if (!candidates.length || !globalThis.crypto?.subtle || typeof file.arrayBuffer !== "function") return;
  try {
    const bytes = await file.arrayBuffer();
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join("");
    const reference = candidates.find(sample => sample.source_sha256 === hash);
    if (!reference || state.source !== source || state.mode !== "real") return;
    Object.assign(source, sampleVideoMetadata(reference));
    renderMediaProgress();
  } catch { /* unknown media metadata remains explicitly unavailable */ }
}
function validDimensions(width, height) {
  const max = state.service?.limits?.max_pixels || 20000000;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error("无法读取画面尺寸");
  if (width * height > max) throw new Error(`画面超过 ${Math.floor(max / 1000000)} 百万像素限制，请先缩小素材`);
}
function confirmReplaceReviews() {
  return !state.results.some((item)=>item.review?.updated_at) || typeof window.confirm !== "function" ||
    window.confirm("更换本次分析会清空当前人工复核记录。需要保留时请先导出 JSON/CSV；确认继续吗？");
}
async function loadSource(source) {
  if (!confirmReplaceReviews()) {
    if (source.ownedURL) URL.revokeObjectURL(source.url);
    return;
  }
  const retained = retainVisibleFrame();
  if (rtsp.active || state.source?.kind === "rtsp") void disconnectRTSP(false);
  requestCancellation();
  state.replayRequest++;
  state.mode = "real";
  if (state.service?.adapter) { renderAdapter(state.service.adapter); renderServiceStatus(); }
  resetOperation("loading");
  const epoch = ++state.sourceEpoch;
  state.analysisEpoch++;
  state.running = false; state.ready = false; state.stopRequested = false; state.sourceLoading = true;
  if (state.source?.ownedURL) URL.revokeObjectURL(state.source.url);
  ui["source-video"].pause();
  state.source = source;
  state.sampling = null;
  clearResults(retained);
  ui["source-info"].hidden = false;
  text("source-name", source.name);
  text("source-detail", "正在读取素材…");
  text("frame-caption", source.kind === "image" ? "原始图片" : "原始视频");
  ui["empty-state"].hidden = retained;
  ui["source-image"].hidden = true;
  ui["source-video"].hidden = true;
  if (retained) exposeRetainedFrame();
  ui["video-options"].hidden = source.kind !== "video";
  text("viewer-note", retained ? "保留上一有效原始画面，正在读取新素材。" : "正在读取原始影像");
  setViewerLoading(retained ? "正在读取新影像 · 保留上次画面" : "正在读取影像");
  setProgress("载入影像…", 0, 1);
  syncButtons();
  try {
    if (source.kind === "image") {
      const image = ui["source-image"];
      await new Promise((resolve, reject) => {
        const clean = () => { clearTimeout(timer); image.removeEventListener("load", loaded); image.removeEventListener("error", failed); };
        const loaded = () => { clean(); resolve(); };
        const failed = () => { clean(); reject(new Error("图片无法解码，请检查格式和文件完整性")); };
        const timer = setTimeout(() => { clean(); reject(new Error("图片载入超时")); }, 20000);
        image.addEventListener("load", loaded, {once: true});
        image.addEventListener("error", failed, {once: true});
        image.src = source.url;
      });
      if (epoch !== state.sourceEpoch) return;
      validDimensions(image.naturalWidth, image.naturalHeight);
      source.width = image.naturalWidth; source.height = image.naturalHeight;
    } else {
      const video = ui["source-video"];
      await loadVideoData(video, source.url, () => epoch !== state.sourceEpoch);
      if (epoch !== state.sourceEpoch) return;
      validDimensions(video.videoWidth, video.videoHeight);
      if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error("无法读取视频时长；暂不支持直播流或未知时长视频");
      source.width = video.videoWidth; source.height = video.videoHeight; source.duration = video.duration;
    }
    if (epoch !== state.sourceEpoch) return;
    state.ready = true; state.sourceLoading = false;
    // The new source becomes visible only after its first frame has decoded.
    ui["source-image"].hidden = source.kind !== "image";
    ui["source-video"].hidden = source.kind !== "video";
    ui["empty-state"].hidden = true;
    const base = $("result-base"); if (base) base.hidden = true;
    state.retainedFrameReady = false; state.retainedFrameSource = null;
    setViewerLoading(); text("viewer-note", "原始影像");
    resetOperation("ready");
    text("source-detail", source.kind === "video" ? `视频｜${observationTime(source.duration)}` : "图片");
    ui["source-detail"].title = `${source.width} × ${source.height} 像素`;
    setProgress("影像已就绪", 0, 1);
    if (source.kind === "video") updateVideoPlaybackState();
    updateSamplingPlan(); syncButtons();
  } catch (error) {
    if (epoch !== state.sourceEpoch) return;
    text("source-detail", error.message);
    setProgress(error.message);
    renderObservation(null, "error");
    setViewerLoading(retained ? "新素材读取失败 · 上次画面" : "影像读取失败");
    text("viewer-note", retained ? "新素材读取失败；保留上一有效原始画面，并非当前素材。" : "请检查影像文件及编码后重试。");
    state.ready = false; state.sourceLoading = false; resetOperation("error"); syncButtons();
  }
}
async function loadFile(file) {
  if (!file) return;
  try {
    const kind = sourceKind(file);
    const clip = state.service?.samples?.find(sample=>sample.id==="pc-rack");
    if (kind === "video" && clip?.synthetic_files?.some(s=>s.size===file.size) && globalThis.crypto?.subtle && file.arrayBuffer) {
      const epoch = state.sourceEpoch;
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await file.arrayBuffer())), b=>b.toString(16).padStart(2,"0")).join("");
      if(epoch!==state.sourceEpoch)return;
      if(clip.synthetic_files.some(s=>s.sha256===hash)){
        return loadSource({name:clip.name,sampleId:clip.id,kind,url:clip.url,ownedURL:false});
      }
    }
    const source = {name: file.name, kind, file, url: URL.createObjectURL(file), ownedURL: true};
    void loadSource(source);
    if (kind === "video" && state.source === source) void verifyKnownLocalVideo(file, source);
  } catch (error) { setProgress(error.message); }
}
function samplingTimes() {
  if (!["video", "rtsp"].includes(state.source?.kind)) return [null];
  const interval = Number(ui.interval.value);
  const maxFrames = Number(ui["max-frames"].value);
  const serviceMax = state.service?.limits?.max_frames || 60;
  if (!Number.isFinite(interval) || interval < 0.1 || interval > 3600) throw new Error("抽帧间隔需为 0.1 至 3600 秒");
  if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > serviceMax) throw new Error(`最多帧数需为 1 至 ${serviceMax} 的整数`);
  if (state.source.kind === "rtsp") return Array(maxFrames).fill(null);
  const times = [];
  for (let i = 0; i < maxFrames; i++) {
    const time = i * interval;
    if (time >= state.source.duration) break;
    times.push(time);
  }
  return times;
}
function updateSamplingPlan() {
  if (state.mode !== "real" || !state.ready || !state.source) return;
  if (!["video", "rtsp"].includes(state.source.kind)) {
    if (state.operation.phase === "ready") state.operation.planned = 1;
    renderOperationProgress(); return;
  }
  try {
    const times = samplingTimes();
    if (!state.running && state.operation.phase === "ready") {
      state.operation.planned = times.length;
      renderOperationProgress();
    }
    text("sampling-plan", state.source.kind === "rtsp" ? `最多 ${times.length} 帧；按间隔抽样最新流帧，不含视频时间戳。` : `预计 ${times.length} 帧，按近似时间取帧。`);
  } catch (error) {
    text("sampling-plan", error.message);
    if (state.operation.phase === "ready") { state.operation.planned = 0; renderOperationProgress(); }
  }
}

// Wait for actual decoded pixels rather than metadata only. A readyState of
// HAVE_METADATA can expose a perfectly sized but painted-black video surface.
async function loadVideoData(video, url, cancelled = () => false) {
  await new Promise((resolve, reject) => {
    const clean = () => {
      clearTimeout(timer); clearInterval(cancellation);
      video.removeEventListener("loadeddata", loaded); video.removeEventListener("canplay", loaded);
      video.removeEventListener("error", failed);
    };
    const loaded = () => {
      if (cancelled()) { clean(); reject(new DOMException("已取消", "AbortError")); }
      else if (video.readyState >= 2 && video.videoWidth && video.videoHeight) { clean(); resolve(); }
    };
    const failed = () => { clean(); reject(new Error("视频无法解码。请尝试 H.264 编码的 MP4 或 WebM")); };
    const timer = setTimeout(() => { clean(); reject(new Error("等待视频首个解码画面超时")); }, 30000);
    const cancellation = setInterval(() => { if (cancelled()) { clean(); reject(new DOMException("已取消", "AbortError")); } },100);
    video.addEventListener("loadeddata", loaded); video.addEventListener("canplay", loaded); video.addEventListener("error", failed);
    try { video.preload = "auto"; video.src = url; video.load(); }
    catch(error) { clean(); reject(error); }
  });
}
function disposeSamplingVideo(video) {
  if (!video) return;
  video.pause(); video.removeAttribute("src"); video.load(); video.remove?.();
  if (state.samplingDecoder === video) state.samplingDecoder = null;
}
async function openSamplingVideo(source, sourceEpoch, runEpoch) {
  // Independent decoder: seek requests for inference never seek or reload the
  // player's media element. Hidden decoder frames are encoded unmodified.
  const video = document.createElement("video");
  video.hidden = true; video.muted = true; video.playsInline = true;
  video.setAttribute("aria-hidden", "true");
  document.body.append(video);
  state.samplingDecoder = video;
  try {
    await loadVideoData(video, source.url, () => state.stopRequested || sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch);
    if (video.videoWidth !== source.width || video.videoHeight !== source.height) throw new Error("独立取帧解码器的影像尺寸与原始素材不一致");
    return video;
  } catch (error) { disposeSamplingVideo(video); throw error; }
}
async function seekVideo(time, sourceEpoch, video = ui["source-video"], extraCancelled = () => state.stopRequested) {
  video.pause();
  const cancelled = () => sourceEpoch !== state.sourceEpoch || extraCancelled();
  if (cancelled()) throw new DOMException("已取消", "AbortError");
  // The first visible frame may be decoded but not presented yet. Register
  // before the seek; a paused/hidden browser need not issue a callback, so
  // bound the extra wait and retain the normal rendering fallback.
  let frameCallback = null, presentationClosed = false, presentationTimeout, presentationCancellation;
  let presentation = null;
  if (time === 0 && !video.hidden && typeof video.requestVideoFrameCallback === "function" && typeof video.cancelVideoFrameCallback === "function") {
    presentation = new Promise((resolve) => {
      const presented = (_, metadata) => {
        frameCallback = null;
        if (presentationClosed) return;
        if (cancelled() || (Math.abs(video.currentTime - time) < 0.05 && (!Number.isFinite(metadata?.mediaTime) || Math.abs(metadata.mediaTime - time) < 0.25))) resolve();
        else {
          try { frameCallback = video.requestVideoFrameCallback(presented); }
          catch { resolve(); }
        }
      };
      try { frameCallback = video.requestVideoFrameCallback(presented); }
      catch { resolve(); }
    });
  }
  try {
    await new Promise((resolve, reject) => {
      const clean = () => {
        clearTimeout(timer); clearInterval(cancellation);
        video.removeEventListener("seeked", seeked); video.removeEventListener("loadeddata", loaded);
        video.removeEventListener("error", failed);
      };
      const finish = () => { clean(); resolve(); };
      const loaded = () => { if (Math.abs(video.currentTime - time) < 0.05 && !video.seeking && video.readyState >= 2) finish(); };
      const seeked = () => { if (Math.abs(video.currentTime - time) < 0.05 && !video.seeking && video.readyState >= 2) finish(); };
      const failed = () => { clean(); reject(new Error(`无法解码 ${formatTime(time)} 附近的视频画面`)); };
      const timer = setTimeout(() => { clean(); reject(new Error(`${formatTime(time)} 取帧超时，请尝试其他视频编码`)); }, 15000);
      const cancellation = setInterval(() => {
        if (cancelled()) { clean(); reject(new DOMException("已取消", "AbortError")); }
      }, 100);
      video.addEventListener("seeked", seeked);
      video.addEventListener("loadeddata", loaded);
      video.addEventListener("error", failed);
      if (Math.abs(video.currentTime - time) < 0.001 && !video.seeking && video.readyState >= 2) finish();
      else video.currentTime = time;
    });
    if (presentation) {
      await Promise.race([presentation, new Promise((resolve, reject) => {
        presentationTimeout = setTimeout(resolve, 450);
        presentationCancellation = setInterval(() => { if (cancelled()) reject(new DOMException("已取消", "AbortError")); }, 100);
      })]);
    }
    if (cancelled()) throw new DOMException("已取消", "AbortError");
    // Allow the media element to present its seeked frame before reading the canvas.
    // Hidden/off-page tabs can throttle animation frames; do not make the
    // acquisition loop depend on navigation or current theme visibility.
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 100);
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
    });
    if (cancelled()) throw new DOMException("已取消", "AbortError");
    if (video.seeking || video.readyState < 2 || Math.abs(video.currentTime - time) >= .05) throw new Error(`无法取得 ${formatTime(time)} 附近的已解码画面`);
  } finally {
    presentationClosed = true;
    clearTimeout(presentationTimeout); clearInterval(presentationCancellation);
    if (frameCallback !== null) {
      try { video.cancelVideoFrameCallback(frameCallback); } catch { /* optional browser signal */ }
    }
  }
}
function canvasBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("无法编码当前画面")), type, quality));
}
function encodedPNGBlob(base64) {
  const bytes = atob(base64);
  const data = new Uint8Array(bytes.length);
  for (let index = 0; index < bytes.length; index++) data[index] = bytes.charCodeAt(index);
  return new Blob([data], {type:"image/png"});
}
async function inferFrame(canvas, context, onEncoded = null, prepared = null) {
  if (state.service?.adapter?.profile === "pc-sdk-1" && (context.width !== 1920 || context.height !== 1080)) {
    if (!state.operation.pcFit) throw new Error("画面尺寸发生变化，请重新确认适配预览。");
    context.pc_fit = true;
  }
  const binary=state.service?.adapter?.profile==="pc-sdk-1";
  const startEncode=clockMS();
  const inputBlob=prepared || await canvasBlob(canvas,"image/png");
  if(inputBlob.size > (state.service?.limits?.max_image_bytes || 16777216)) throw new Error("当前图像帧超过服务大小限制，请先缩小素材");
  const metrics = state.operation.metrics;
  if(metrics && !prepared) metrics.encode_ms+=clockMS()-startEncode;
  const previewURL=URL.createObjectURL(inputBlob);
  if(typeof onEncoded==="function")onEncoded(previewURL);
  const controller = new AbortController();
  state.controller = controller;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 120000);
  try {
    const headers=binary?{"Content-Type":"image/png","X-Frame-Context":encodeURIComponent(JSON.stringify(context))}:{"Content-Type":"application/json"};
    let payload=inputBlob;
    if(!binary){
      const encoded=await new Promise((resolve,reject)=>{
        const file=new FileReader();file.onload=()=>resolve(file.result.split(",")[1]);file.onerror=reject;
        file.readAsDataURL(inputBlob);
      });
      payload=JSON.stringify({image_base64:encoded,context});
    }
    if(state.stopRequested)throw new DOMException("已取消","AbortError");
    const sent=clockMS();
    const response=await fetch("/api/infer",{method:"POST",headers,signal:controller.signal,body:payload});
    const body = await response.json();
    if(metrics){
      metrics.request_ms+=clockMS()-sent;
      metrics.bytes+=inputBlob.size;
      metrics.service_ms+=body.duration_ms||0;
      metrics.hits+=Number(body.performance?.cache_hit===true);
    }
    if (!response.ok) throw new Error(body.error || `推理服务错误 (${response.status})`);
    if (!["ok", "unavailable"].includes(body.status) || !Array.isArray(body.objects) || !Array.isArray(body.markers)) throw new Error("推理服务返回格式不完整");
    // Decode the exact POST payload once; never re-encode the canvas for the
    // preview/archive, because the server hashes these original encoded bytes.
    return {response:body, inputBlob};
  } catch (error) {
    if (timedOut) throw new Error("推理请求超过 120 秒，请检查本地模型服务");
    throw error;
  } finally {
    URL.revokeObjectURL(previewURL);
    clearTimeout(timer);
    if (state.controller === controller) state.controller = null;
  }
}
function rtspFrameContext(source, index, width, height) {
  return {source_name: source.name, source_kind: "image", frame_index: index, timestamp_s: null, width, height};
}
async function waitForStreamSample(milliseconds, sourceEpoch, runEpoch) {
  const end = Date.now() + milliseconds;
  while (Date.now() < end) {
    if (state.stopRequested || sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch) throw new DOMException("已取消", "AbortError");
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, Math.max(1, end - Date.now()))));
  }
}
async function analyze() {
  const action=analysisAction(state,capabilities());
  if(action.disabled) {dashboardText("analysis-action-note",action.note);return;}
  if (!confirmReplaceReviews()) return;
  if (globalThis.pcDemo?.isFull()) return globalThis.pcDemo.inspect();
  let times;
  try { times = samplingTimes(); } catch (error) { setProgress(error.message); return; }
  const source = state.source;
  const sourceEpoch = state.sourceEpoch;
  const runEpoch = ++state.analysisEpoch;
  state.running = true; state.stopRequested = false;
  resetOperation("sampling",times.length);
  state.operation.pcFit = state.service?.adapter?.profile === "pc-sdk-1" && (source.width !== 1920 || source.height !== 1080);
  state.operation.startedAt = clockMS();
  const metrics=state.operation.metrics={acquire_ms:0,encode_ms:0,request_ms:0,bytes:0,service_ms:0,render_ms:0,hits:0};
  const player = ui["source-video"];
  const keepPlayback = source.kind === "video" && !player.hidden && !player.paused && !player.ended;
  state.analysisView = keepPlayback ? "raw" : "snapshot";
  const retained = retainVisibleFrame();
  if (!keepPlayback) player.pause();
  clearResults(retained);
  // The source player is never seeked by analysis. Hold an available original
  // frame while the independent decoder or model works; never expose an empty
  // result canvas between media acquisition and the first valid observation.
  if (keepPlayback) { const base = $("result-base"); if (base) base.hidden = true; player.hidden = false; }
  else if (retained) exposeRetainedFrame();
  else {
    ui["source-image"].hidden = !["image", "rtsp"].includes(source.kind);
    ui["source-video"].hidden = source.kind !== "video";
  }
  text("frame-caption", source.kind === "rtsp" ? "RTSP 流 · 独立采样" : source.kind === "video" ? "原始视频 · 独立采样" : "原始图片 · 正在分析");
  const fruitModel = capabilities().detection || capabilities().segmentation;
  const markerModel = !fruitModel && capabilities().markers;
  text("viewer-note", fruitModel ? "等待本次实际草莓识别结果。" : markerModel ? "正在观测码牌；草莓模型尚未接入。" : "只预览实际原始影像；草莓模型尚未接入。");
  setViewerLoading(keepPlayback ? "独立采样 · 原始视频可正常播放" : "正在采样 · 保留有效画面");
  if (source.kind === "video") updateVideoPlaybackState();
  state.sampling = ["video", "rtsp"].includes(source.kind) ? {interval_s: Number(ui.interval.value), max_frames: Number(ui["max-frames"].value), planned_frames: times.length, timestamp_precision: source.kind === "video" ? "approximate_browser_seek" : "no_video_timestamp_live_snapshots"} : null;
  const canvas = document.createElement("canvas"); canvas.width = source.width; canvas.height = source.height;
  const context2d = canvas.getContext("2d", {alpha: false});
  let completed = 0;
  let failed = false;
  let previousStreamSequence = null;
  let samplingVideo = null;
  try {
    const pcVideo=source.kind==="video" && state.service?.adapter?.profile==="pc-sdk-1";
    const old=source.frameCache||new Map(), cache=new Map();
    if(pcVideo)source.frameCache=cache;
    let size=0;
    const acquire=async index=>{
      const time=times[index];
      if(old.has(time)){const blob=old.get(time);cache.set(time,blob);size+=blob.size;return {blob};}
      const start=clockMS();
      try{
        if(!samplingVideo)samplingVideo=await openSamplingVideo(source,sourceEpoch,runEpoch);
        await seekVideo(time,sourceEpoch,samplingVideo,()=>state.stopRequested||runEpoch!==state.analysisEpoch);
        context2d.drawImage(samplingVideo,0,0,source.width,source.height);
        const encoded=clockMS();
        metrics.acquire_ms+=encoded-start;
        const blob=await canvasBlob(canvas,"image/png");
        metrics.encode_ms+=clockMS()-encoded;
        if((size+=blob.size)<=64*1024**2)cache.set(time,blob);
        return {blob};
      }catch(error){return {error};}
    };
    let next=null;
    if(source.kind==="video"&&!pcVideo)samplingVideo=await openSamplingVideo(source,sourceEpoch,runEpoch);
    for (let index = 0; index < times.length; index++) {
      if (state.stopRequested || sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch) break;
      state.operation.phase = "sampling";
      setViewerLoading(`正在获取第 ${index + 1} 帧 · 保留有效画面`);
      setProgress(source.kind === "video" ? `正在采样约 ${observationTime(times[index])}` : source.kind === "rtsp" ? `采样 RTSP 流帧 ${index + 1}…` : "正在获取图片…", completed, times.length);
      const captureStart=clockMS();
      const ready=pcVideo?await (next||acquire(index)):null;
      if(ready?.error)throw ready.error;
      if (source.kind === "video" && !pcVideo) await seekVideo(times[index], sourceEpoch, samplingVideo, () => state.stopRequested || runEpoch !== state.analysisEpoch);
      if (source.kind === "rtsp" && index) await waitForStreamSample(Number(ui.interval.value) * 1000, sourceEpoch, runEpoch);
      if (state.stopRequested || sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch) break;
      let frameContext;
      if (source.kind === "rtsp") {
        const controller = new AbortController(); state.controller = controller;
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 12000);
        try {
          let capture;
          for (let attempt = 0; attempt < 20; attempt++) {
            if (state.stopRequested || sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch) throw new DOMException("已取消", "AbortError");
            capture = await fetchRTSPFrame(controller.signal);
            if (capture.sequence !== previousStreamSequence || capture.sequence == null) break;
            URL.revokeObjectURL(capture.url); capture = null;
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
          if (!capture) throw new Error("未取得新的 RTSP 流帧");
          try {
            if (state.stopRequested || sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch) throw new DOMException("已取消", "AbortError");
            canvas.width = capture.image.naturalWidth; canvas.height = capture.image.naturalHeight;
            context2d.drawImage(capture.image, 0, 0, canvas.width, canvas.height);
            frameContext = rtspFrameContext(source, index, canvas.width, canvas.height);
            previousStreamSequence = capture.sequence;
          } finally { URL.revokeObjectURL(capture.url); }
        } catch (error) {
          if (timedOut && !state.stopRequested) throw new Error("RTSP 取帧超时，请检查相机连接");
          throw error;
        } finally { clearTimeout(timer); if (state.controller === controller) state.controller = null; }
      } else {
        if(!pcVideo)context2d.drawImage(source.kind === "video" ? samplingVideo : ui["source-image"], 0, 0, source.width, source.height);
        frameContext = {source_name: source.name, source_kind: source.kind, frame_index: index,
          timestamp_s: times[index], width: source.width, height: source.height};
      }
      if(!pcVideo)metrics.acquire_ms+=clockMS()-captureStart;
      if(pcVideo&&index+1<times.length)next=acquire(index+1);
      let result, inputBlob;
      state.operation.sampled++;
      state.operation.submitted++;
      state.operation.phase = state.service?.adapter?.ready === false && (capabilities().detection || capabilities().segmentation) ? "model_loading" : "inferencing";
      setViewerLoading(state.operation.phase === "model_loading" ? "加载模型 · 保留有效画面" : fruitModel ? "推理中 · 保留有效画面" : markerModel ? "码牌分析中 · 保留有效画面" : "观测中 · 保留有效画面");
      setProgress(state.operation.phase === "model_loading" ? "正在加载/验证草莓模型" : fruitModel ? "等待本次真实草莓推理返回" : markerModel ? "等待实际码牌分析返回" : "正在取得原始预览结果",completed,times.length);
      try { ({response:result, inputBlob} = await inferFrame(canvas, frameContext,rawData=>{
        if(sourceEpoch===state.sourceEpoch&&runEpoch===state.analysisEpoch)appendPendingSample(frameContext,rawData);
      },ready?.blob)); }
      catch (error) {
        if (error.name !== "AbortError" && sourceEpoch === state.sourceEpoch && runEpoch === state.analysisEpoch) {
          state.failures.push({context: frameContext, error: error.message});
          state.operation.processed++; state.operation.failed++;
          finishPendingSample("处理失败 · 无结果");
        } else if(sourceEpoch===state.sourceEpoch&&runEpoch===state.analysisEpoch){
          finishPendingSample("已取消 · 无结果");
        }
        throw error;
      }
      if (state.stopRequested || sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch) break;
      state.operation.processed++;
      if (result.status === "ok") state.operation.successful++;
      if (availableCounts(result)) {
        state.operation.successfulFruit++;
        state.operation.lastMeasuredAt = clockMS();
        state.operation.measuredDurationMS = Number.isFinite(result.duration_ms) && result.duration_ms > 0 ? result.duration_ms : null;
      }
      if (result.adapter?.capabilities) {
        state.service.adapter = {...state.service.adapter, ...result.adapter};
        renderAdapter(state.service.adapter);
        renderServiceStatus();
      }
      if (sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch) break;
      const item = {response: result, inputBlob, previewURL: URL.createObjectURL(inputBlob)};
      state.results.push(item); completed++;
      appendFrameButton(state.results.length - 1);
      const startRender=clockMS();
      if (state.analysisView === "snapshot" && (!pcVideo || completed===1)) await selectFrame(state.results.length - 1, false);
      else if (state.analysisView === "raw" && !player.hidden) showLatestSampleWithRawPlayback(state.results.length-1);
      if (sourceEpoch !== state.sourceEpoch || runEpoch !== state.analysisEpoch) break;
      metrics.render_ms+=clockMS()-startRender;
      setProgress("正在观察…", completed, times.length);
    }
  } catch (error) {
    if (sourceEpoch === state.sourceEpoch && runEpoch === state.analysisEpoch && error.name !== "AbortError") {
      failed = true; state.operation.phase = "error"; setProgress(`观察停止：${error.message}`, completed, times.length);
      renderObservation(null, "error");
      ui["result-warning"].hidden = false;
      text("result-warning", `${error.message}\n已完成的帧可以导出。请检查素材和模型服务后重试。`);
    }
  } finally {
    disposeSamplingVideo(samplingVideo);
    if (sourceEpoch === state.sourceEpoch && runEpoch === state.analysisEpoch && !failed && !state.stopRequested &&
        state.analysisView==="snapshot" && state.results.length>1 && state.service?.adapter?.profile==="pc-sdk-1") {
      const chosen=state.results.reduce((best,item,i,arr)=>item.response.objects.length>arr[best].response.objects.length?i:best,0);
      if(state.selected!==chosen) {
        const begin=clockMS();await selectFrame(chosen,false);metrics.render_ms+=clockMS()-begin;
      }
    }
    metrics.total_ms=clockMS()-state.operation.startedAt;
    metrics.transport_and_parse_ms=Math.max(0,metrics.request_ms-metrics.service_ms);
    if (sourceEpoch === state.sourceEpoch && runEpoch === state.analysisEpoch) {
      state.running = false;
      if(state.operation.successfulFruit)state.operation.lastMeasuredAt=clockMS();
      if(state.stopRequested)finishPendingSample("已取消 · 无结果");
      setViewerLoading();
      if (source.kind === "video") updateVideoPlaybackState();
      if (!failed) {
        const anyUnavailable = state.results.some((item) => item.response.status === "unavailable");
        state.operation.phase = state.stopRequested ? "cancelled" : anyUnavailable ? "unavailable" : "complete";
        setProgress(state.stopRequested ? "已取消；保留已完成的帧" : anyUnavailable ? "预览完成 · 未返回模型结果" : markerModel ? "码牌分析完成 · 非果实识别" : fruitModel ? "草莓观测完成" : "原始预览完成", completed, times.length);
      }
      syncButtons();
    }
  }
}

const frameUI = new WeakMap();
let pendingSampleUI=null;
function framePresentation(item,index,mode=state.mode,kind=state.source?.kind) {
  const result=item.response,context=result.context||{},caps=capabilities(result);
  const caption=mode==="demo"?`档案 ${index+1}${Number.isFinite(context.timestamp_s)?" · "+observationTime(context.timestamp_s):""}`:context.source_kind==="video"?(context.timestamp_kind==="source_pts"?"":"约 ")+observationTime(context.timestamp_s):kind==="rtsp"?`流帧 ${index+1}`:"图片观察";
  const status=result.status!=="ok"?"本帧结果待提供":availableCounts(result)?`${result.objects.length} 个本帧实例`:caps.markers?`${result.markers.length} 个码牌候选（非果实）`:"草莓检测未启用";
  const compact=result.status!=="ok"?"结果未提供":availableCounts(result)?`果实 ${result.objects.length}`:caps.markers?`码牌 ${result.markers.length}`:"未接入";
  const phase=mode==="demo"?"档案结果":result.status!=="ok"?"未提供":caps.detection||caps.segmentation?"推理返回":caps.markers?"码牌返回":"原图返回";
  const review=item.review?.frame_status||"pending";
  return {caption,status,compact,phase,review,reviewLabel:frameReviewLabels[review]||frameReviewLabels.pending};
}
function refreshFrameReviewBadge(item) {
  const refs=frameUI.get(item);if(!refs)return;
  const info=framePresentation(item,refs.index);
  for(const [button,badge,prefix] of [[refs.button,refs.badge,""],[refs.reviewButton,refs.reviewBadge,"复核 "]]){
    if(!button||!badge)continue;
    badge.textContent=info.reviewLabel;button.setAttribute("data-review-state",info.review);
    button.setAttribute("aria-label",`${prefix}${info.caption}；${info.status}；${info.phase}；${info.reviewLabel}`);
    button.title=`${info.caption} · ${info.status} · ${info.phase} · ${info.reviewLabel}`;
  }
}
function hideFrameHover(){const host=$("frame-hover-preview");if(host)host.hidden=true;}
function displayFrameHover(button,item,index){
  const host=$("frame-hover-preview"); if(!host||typeof button.getBoundingClientRect!=="function")return;
  const info=framePresentation(item,index),image=$("frame-hover-image");if(!image)return;
  image.src=item.previewURL;dashboardText("frame-hover-title",`${info.caption} · ${info.phase}`);dashboardText("frame-hover-note",`${info.status} · ${info.reviewLabel}`);
  const rect=button.getBoundingClientRect();host.hidden=false;
  const width=host.offsetWidth||245,height=host.offsetHeight||176;
  host.style.left=`${Math.max(8,Math.min(window.innerWidth-width-8,rect.left+(rect.width-width)/2))}px`;
  host.style.top=`${Math.max(8,rect.top>=height+12?rect.top-height-8:Math.min(window.innerHeight-height-8,rect.bottom+8))}px`;
}
function clearPendingSample(){if(pendingSampleUI){pendingSampleUI.node.remove?.();pendingSampleUI=null;}}
function appendPendingSample(context,dataURL){
  clearPendingSample();const node=document.createElement("div");node.className="frame-button pending-frame";node.setAttribute("aria-label","已完成采样，正在等待结果，尚不可选择");
  const thumbnail=document.createElement("img");thumbnail.src=dataURL;thumbnail.alt="";thumbnail.className="frame-thumb";
  const caption=document.createElement("span");caption.className="frame-time";caption.textContent=context.source_kind==="video"?`约 ${observationTime(context.timestamp_s)}`:`采样 ${context.frame_index+1}`;
  const badge=document.createElement("small");badge.className="frame-review-badge";badge.textContent="已采样 · 处理中";
  node.append(thumbnail,caption,badge);ui["frame-strip"].append(node);ui["frame-strip"].hidden=false;pendingSampleUI={node,badge};
}
function finishPendingSample(label){if(!pendingSampleUI)return;pendingSampleUI.badge.textContent=label;pendingSampleUI.node.setAttribute("aria-label",label);pendingSampleUI.node.setAttribute("data-review-state","issues");}
function appendFrameButton(index) {
  const item = state.results[index];
  clearPendingSample();
  const info=framePresentation(item,index);
  const button = document.createElement("button"); button.type = "button"; button.className = "frame-button";
  const thumbnail = document.createElement("img"); thumbnail.className = "frame-thumb";
  thumbnail.src = item.previewURL; thumbnail.alt = ""; thumbnail.loading = "lazy"; thumbnail.draggable = false;
  const caption = document.createElement("span"); caption.className = "frame-time";
  caption.textContent = info.caption;
  const meta=document.createElement("small"),badge=document.createElement("small");meta.className="frame-count-badge";meta.textContent=info.compact;badge.className="frame-review-badge";
  button.setAttribute("data-processing-phase",info.phase);
  button.append(thumbnail, caption,meta,badge); button.addEventListener("click", () => {hideFrameHover();void selectFrame(index);});
  for(const event of ["pointerenter","focus"])button.addEventListener(event,()=>displayFrameHover(button,item,index));
  for(const event of ["pointerleave","blur"])button.addEventListener(event,hideFrameHover);
  ui["frame-strip"].append(button); ui["frame-strip"].hidden = false;
  const refs={index,button,badge}; frameUI.set(item,refs);
  const reviewList=$("review-frame-list");
  if(reviewList){
    const reviewButton=document.createElement("button");reviewButton.type="button";reviewButton.className="review-frame-button";
    const image=document.createElement("img");image.src=item.previewURL;image.alt="";image.loading="lazy";image.draggable=false;
    const copy=document.createElement("span"),label=document.createElement("strong"),detail=document.createElement("small"),reviewBadge=document.createElement("small");
    label.textContent=caption.textContent;detail.textContent=info.status;reviewBadge.className="review-list-badge";copy.append(label,detail,reviewBadge);reviewButton.append(image,copy);
    refs.reviewButton=reviewButton;refs.reviewBadge=reviewBadge;
    reviewButton.setAttribute("aria-pressed",String(state.selected===index));
    reviewButton.addEventListener("click",()=>{ if(state.results[index]===item)void selectFrame(index); });
    reviewList.append(reviewButton);
    const empty=$("review-frame-empty");if(empty)empty.hidden=true;
  }
  refreshFrameReviewBadge(item);
}
async function loadImage(url) {
  const image = new Image(); image.src = url;
  await image.decode(); return image;
}
// RTSP is an explicit local bridge. The browser receives only decoded stream
// snapshots; never use the supplied URL as a file name, observation or export value.
function rtspStatus(message, phase="idle") {
  rtsp.status=phase;
  dashboardText("rtsp-status", message);
  $("rtsp-status")?.setAttribute("data-state",phase);
  syncViewerState();
}
function syncRTSPControls() {
  if ($("rtsp-connect")) $("rtsp-connect").disabled = rtsp.active;
  if ($("rtsp-disconnect")) $("rtsp-disconnect").disabled = !rtsp.active;
  const play = $("rtsp-play");
  if (play) {
    play.disabled = !rtsp.connected;
    play.textContent = rtsp.paused ? "继续预览" : "暂停预览";
    play.setAttribute("aria-pressed", String(rtsp.paused));
  }
}
async function fetchRTSPFrame(signal) {
  const response = await fetch("/api/rtsp/frame", {cache: "no-store", signal});
  if (!response.ok) throw new Error("RTSP 流尚未提供有效画面");
  const blob = await response.blob();
  if (!blob.size) throw new Error("RTSP 流帧为空");
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadImage(url);
    validDimensions(image.naturalWidth, image.naturalHeight);
    const rawSequence = response.headers.get("X-Frame-Sequence");
    return {url, image, sequence: rawSequence !== null ? rawSequence : null};
  } catch (error) { URL.revokeObjectURL(url); throw error; }
}
async function disconnectRTSP(clearSource = true) {
  const wasActive = rtsp.active;
  const retained = clearSource && state.source?.kind === "rtsp" && retainVisibleFrame();
  rtsp.epoch++;
  rtsp.active = false; rtsp.connected = false; rtsp.paused = false; rtsp.frameSeq = null;
  clearTimeout(rtsp.timer); rtsp.timer = null;
  rtsp.controller?.abort(); rtsp.controller = null;
  if (rtsp.previewURL) { URL.revokeObjectURL(rtsp.previewURL); rtsp.previewURL = null; }
  rtspStatus("视频流已断开","idle");
  syncRTSPControls();
  if (clearSource && state.source?.kind === "rtsp") {
    requestCancellation(); state.analysisEpoch++; state.sourceEpoch++;
    state.running = false; state.ready = false; state.sourceLoading = false;
    ui["source-image"].hidden = true; ui["source-image"].removeAttribute("src");
    if (state.selected >= 0) void selectFrame(state.selected, false);
    else {
      ui["empty-state"].hidden = Boolean(retained);
      if (retained) exposeRetainedFrame();
      text("frame-caption", "视频流已断开");
      text("viewer-note",retained ? state.retainedFrameSource === state.source ? "实时流已断开 · 保留上一次有效流帧，非实时画面。" : "流未接入 · 保留之前素材的有效画面，并非当前流。" : "未取得可用的实际流帧。");
    }
    text("source-detail", "RTSP 已断开；已完成的流帧仍可导出");
    setProgress("视频流已断开");
    syncButtons();
  }
  if (wasActive) {
    const pending = fetch("/api/rtsp/disconnect", {method: "POST", headers: {"Content-Type": "application/json"}, body: "{}", keepalive: true}).catch(() => {});
    rtsp.pendingDisconnect = pending;
    await pending;
    if (rtsp.pendingDisconnect === pending) rtsp.pendingDisconnect = null;
  }
}
async function pollRTSP(epoch, connectDeadline) {
  if (!rtsp.active || epoch !== rtsp.epoch) return;
  const controller = new AbortController(); rtsp.controller = controller;
  const timer = setTimeout(() => controller.abort(), 5000);
  let failure = null;
  try {
    const response = await fetch("/api/rtsp/status", {cache: "no-store", signal: controller.signal});
    if (!response.ok) throw new Error("无法读取 RTSP 状态");
    const status = await response.json();
    if (!rtsp.active || epoch !== rtsp.epoch) return;
    if (["error", "unavailable", "disconnected", "idle"].includes(status.status)) {
      throw new Error(status.status === "unavailable" ? "本地视频桥不可用，请检查 OpenCV / FFmpeg 支持" : "RTSP 视频流无法连接或已中断");
    }
    if (status.status !== "streaming") {
      if (Date.now() >= connectDeadline) throw new Error("RTSP 等待画面超时；请核对流地址与相机连接");
      rtspStatus("正在等待实时画面…","loading");
    } else if (!rtsp.connected || (!rtsp.paused && !state.running && !ui["source-image"].hidden)) {
      const fresh = status.frame_seq == null ? null : String(status.frame_seq);
      if (!rtsp.connected || fresh !== rtsp.frameSeq || fresh === null) {
        const capture = await fetchRTSPFrame(controller.signal);
        if (!rtsp.active || epoch !== rtsp.epoch || state.source?.kind !== "rtsp") { URL.revokeObjectURL(capture.url); return; }
        const displayEpoch = state.drawEpoch;
        const retained = retainVisibleFrame();
        if (retained) exposeRetainedFrame();
        const old = rtsp.previewURL; rtsp.previewURL = capture.url; rtsp.frameSeq = capture.sequence;
        const liveImage = ui["source-image"];
        liveImage.src = capture.url;
        // The decoded image is already validated; wait for its actual display
        // element too, so swapping stream snapshots cannot clear the window.
        try { await liveImage.decode(); } finally { if (old) URL.revokeObjectURL(old); }
        if (!rtsp.active || epoch !== rtsp.epoch || state.source?.kind !== "rtsp") return;
        if (displayEpoch === state.drawEpoch && !state.running && ui["result-canvas"].hidden) {
          liveImage.hidden = false;
          const base = $("result-base"); if (base) base.hidden = true;
          state.retainedFrameReady = false; state.retainedFrameSource = null;
          ui["empty-state"].hidden = true; setViewerLoading();
        }
        if (!rtsp.connected) {
          rtsp.connected = true; state.ready = true; state.sourceLoading = false;
          resetOperation("ready");
          state.source.width = capture.image.naturalWidth; state.source.height = capture.image.naturalHeight;
          text("source-detail", `实时流采样 · ${state.source.width} × ${state.source.height}`);
          ui["empty-state"].hidden = true; ui["source-image"].hidden = false;
          text("frame-caption", "RTSP 实时流 · 快照预览");
          text("viewer-note", "点击开始分析，按间隔采样真实流帧。");
          setProgress("流帧已就绪", 0, 1);
          updateSamplingPlan(); syncButtons();
          syncRTSPControls();
        }
        if (dashboardCurrent==="prediction"&&state.selected<0) void renderPredictionCurrentCrop(predictionObservationPlan(state));
      }
      rtspStatus("已接入 · 快照预览","ready");
    }
  } catch (error) {
    if (!rtsp.active || epoch !== rtsp.epoch) return;
    failure = error.name === "AbortError" ? "RTSP 读取超时" : error.message;
  } finally {
    clearTimeout(timer);
    if (rtsp.controller === controller) rtsp.controller = null;
  }
  if (failure) {
    const stoppingEpoch = rtsp.epoch + 1;
    void disconnectRTSP(true);
    if (rtsp.epoch === stoppingEpoch) {
      rtspStatus(failure,"error"); setProgress(failure);
    }
  } else if (rtsp.active && epoch === rtsp.epoch) {
    rtsp.timer = setTimeout(() => pollRTSP(epoch, connectDeadline), rtsp.connected ? 400 : 300);
  }
}
async function connectRTSP() {
  if (rtsp.active) return;
  const input = $("rtsp-url"), value = input?.value?.trim() || "";
  if (!/^rtsps?:\/\/[^\s]+$/i.test(value)) { rtspStatus("请输入有效的 RTSP 地址","error"); return; }
  if (!confirmReplaceReviews()) return;
  const retained = retainVisibleFrame();
  input.value = "";
  state.replayRequest++;
  state.mode = "real";
  resetOperation("loading");
  if (state.service?.adapter) { renderAdapter(state.service.adapter); renderServiceStatus(); }
  rtsp.active = true; rtsp.connected = false; rtsp.paused = false;
  const epoch = ++rtsp.epoch;
  requestCancellation(); state.sourceEpoch++; state.analysisEpoch++;
  state.running = false; state.ready = false; state.stopRequested = false; state.sourceLoading = true;
  if (state.source?.ownedURL) URL.revokeObjectURL(state.source.url);
  ui["source-video"].pause(); ui["source-video"].hidden = true;
  ui["source-image"].hidden = true;
  state.source = {name: "RTSP 实时流", kind: "rtsp"};
  state.sampling = null;
  clearResults(retained);
  ui["source-info"].hidden = false; ui["video-options"].hidden = false; ui["empty-state"].hidden = retained;
  if (retained) exposeRetainedFrame();
  setViewerLoading(retained ? "正在连接 RTSP · 保留上一原始画面" : "等待实际流帧");
  text("source-name", state.source.name); text("source-detail", "正在连接");
  text("frame-caption", "正在连接 RTSP 流");
  text("viewer-note", "等待实际流帧，不显示模拟推理结果。");
  rtspStatus("正在连接…","loading"); setProgress("正在连接…", 0, 1); syncButtons(); syncRTSPControls();
  const controller = new AbortController(); rtsp.controller = controller;
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    if (rtsp.pendingDisconnect) await rtsp.pendingDisconnect;
    if (epoch !== rtsp.epoch || !rtsp.active) return;
    const response = await fetch("/api/rtsp/connect", {method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({url: value}), signal: controller.signal});
    if (!response.ok) throw new Error("无法启动 RTSP 视频桥；请检查本地服务与地址");
    if (epoch !== rtsp.epoch || !rtsp.active) return;
    void pollRTSP(epoch, Date.now() + 15000);
  } catch {
    if (epoch !== rtsp.epoch || !rtsp.active) return;
    void disconnectRTSP(true);
    rtspStatus("无法接入 RTSP；请检查本地服务、相机与连接信息","error");
    setProgress("RTSP 视频流未接入");
  } finally { clearTimeout(timer); if (rtsp.controller === controller) rtsp.controller = null; }
}
function initRTSP() {
  $("rtsp-connect")?.addEventListener("click", connectRTSP);
  $("rtsp-disconnect")?.addEventListener("click", () => void disconnectRTSP(true));
  $("rtsp-play")?.addEventListener("click", () => {
    if (!rtsp.connected) return;
    rtsp.paused = !rtsp.paused;
    if (!rtsp.paused && state.source?.kind === "rtsp" && !state.running && state.selected >= 0) showSource(true);
    rtspStatus(rtsp.paused ? "流预览已暂停 · 仍可分析" : "已接入 · 快照预览","ready"); syncRTSPControls();
  });
}

// Inspection is local to the selected frame. Source-space hit testing is kept
// independent of the display overlay and of the original inference document.
function containedSourcePoint(rect, sourceWidth, sourceHeight, clientX, clientY) {
  if (![rect?.left,rect?.top,rect?.width,rect?.height,sourceWidth,sourceHeight,clientX,clientY].every(Number.isFinite) ||
      rect.width <= 0 || rect.height <= 0 || sourceWidth <= 0 || sourceHeight <= 0) return null;
  const scale = Math.min(rect.width / sourceWidth, rect.height / sourceHeight);
  const x = (clientX - rect.left - (rect.width - sourceWidth * scale) / 2) / scale;
  const y = (clientY - rect.top - (rect.height - sourceHeight * scale) / 2) / scale;
  if (x < 0 || y < 0 || x > sourceWidth || y > sourceHeight) return null;
  return {x,y};
}
function validFruitBox(box) {
  return Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > box[0] && box[3] > box[1];
}
function fruitPolygonArea(polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3 || !polygon.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))) return 0;
  let area = 0;
  for (let i=0,j=polygon.length-1; i<polygon.length; j=i++) area += polygon[j][0]*polygon[i][1]-polygon[i][0]*polygon[j][1];
  return Math.abs(area)/2;
}
function fruitGeometryBounds(object) {
  if (validFruitBox(object?.bbox_xyxy)) return object.bbox_xyxy;
  const points=object?.polygon;
  if(fruitPolygonArea(points)>0) {
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    for(const [x,y] of points){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
    return [x0,y0,x1,y1];
  }
  return validFruitBox(object?.mask?.roi)?object.mask.roi:null;
}
function sourcePointInPolygon(point, polygon) {
  if (!fruitPolygonArea(polygon)) return false;
  let inside=false;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const [x1,y1]=polygon[j], [x2,y2]=polygon[i];
    // Include the boundary, including a point exactly on a segment endpoint.
    const cross=(point.x-x1)*(y2-y1)-(point.y-y1)*(x2-x1);
    if(Math.abs(cross)<1e-6 && point.x>=Math.min(x1,x2)-1e-6 && point.x<=Math.max(x1,x2)+1e-6 &&
      point.y>=Math.min(y1,y2)-1e-6 && point.y<=Math.max(y1,y2)+1e-6) return true;
    if ((y1>point.y)!==(y2>point.y) && point.x < (x2-x1)*(point.y-y1)/(y2-y1)+x1) inside=!inside;
  }
  return inside;
}
function fruitHitTest(objects, point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const hits=[];
  for (const [index,object] of (Array.isArray(objects) ? objects : []).entries()) {
    if (!object || typeof object!=="object") continue;
    const area=fruitPolygonArea(object.polygon);
    if (area>0) {
      if (sourcePointInPolygon(point,object.polygon)) hits.push({object,rank:0,area,index});
      continue; // A supplied segmentation polygon is more precise than its bounding rectangle.
    }
    const box=validFruitBox(object.bbox_xyxy) ? object.bbox_xyxy : validFruitBox(object.mask?.roi) ? object.mask.roi : null;
    if (box && point.x>=box[0] && point.x<=box[2] && point.y>=box[1] && point.y<=box[3]) {
      hits.push({object,rank:1,area:(box[2]-box[0])*(box[3]-box[1]),index});
    }
  }
  hits.sort((a,b)=>a.rank-b.rank||a.area-b.area||a.index-b.index);
  return hits[0]?.object || null;
}
function selectableFruitObjects(result) {
  if (result?.status !== "ok" || (!result.adapter?.capabilities?.detection && !result.adapter?.capabilities?.segmentation)) return [];
  return Array.isArray(result.objects) ? result.objects.filter(object=>typeof object?.id === "string" && object.id.length) : [];
}
function fruitDetailFields(result, object) {
  if (!selectableFruitObjects(result).includes(object)) return [];
  const caps=result.adapter.capabilities, context=result.context||{};
  const dimensions=(object.measurements||[]).filter(m=>Number.isFinite(m.value)&&m.value>=0&&m.calibration_reference&&m.method&&/^(mm|cm)(?:2|²)?$/.test(m.unit));
  const mask=caps.pixel_size ? (object.measurements||[]).find(m=>m.name==="mask_area"&&Number.isFinite(m.value)&&m.value>=0&&/^px(?:2|²)$/.test(m.unit)) : null;
  const valueWithUnit=m=>`${dashboardNumber(m.value,3)} ${m.unit === "px2" ? "px²" : m.unit}`;
  const fields=[
    {label:"果实 ID（帧内）",value:object.id},
    {label:"跨帧 Fruit ID",value:"待追踪接入",pending:true,note:"现有帧内实例编号不代表跨帧身份"},
    {label:"成熟度",value: caps.maturity && object.maturity ? maturityLabel(object.maturity) : caps.maturity ? "未返回" : "未接入", pending:!caps.maturity||!object.maturity},
    {label:"检测置信度",value:Number.isFinite(object.confidence)?confidence(object.confidence):"未返回",pending:!Number.isFinite(object.confidence)},
    {label:"成熟度置信度",value:caps.maturity&&Number.isFinite(object.maturity?.confidence)?confidence(object.maturity.confidence):caps.maturity?"未返回":"未接入",pending:!caps.maturity||!Number.isFinite(object.maturity?.confidence)},
    {label:"分割像素面积",value:mask?valueWithUnit(mask):"待计算",pending:!mask,note:mask?`${mask.method || "模型返回"} · 非实物面积`:undefined},
    {label:"估计尺寸 / 实物量测",value:caps.physical_size&&dimensions.length?dimensions.map(m=>`${m.name} ${valueWithUnit(m)}`).join(" · "):"待标定",pending:!caps.physical_size||!dimensions.length,
      note:caps.physical_size&&dimensions.length?dimensions.map(m=>`${m.method} / ${m.calibration_reference}`).join("；"):undefined},
    {label:"重量估计区间",value:"待计算",pending:true,note:"当前模型契约未提供果重"},
    {label:"当前采样位置",value:Number.isInteger(context.frame_index)?`采样序号 ${context.frame_index}${Number.isFinite(context.timestamp_s)?` · 约 ${observationTime(context.timestamp_s)}`:""}`:"未提供",pending:!Number.isInteger(context.frame_index)},
    {label:"首次出现帧",value:"待跟踪",pending:true},
    {label:"最近出现帧",value:"待跟踪",pending:true},
    {label:"历史观测记录",value:"待建立可靠身份关联",pending:true}
  ];
  return globalThis.pcDemo?.details(result,object,fields) || fields;
}
function selectedFruitObject() {
  const selection=state.selectedFruit;
  const item=state.results[state.selected];
  return selection?.item===item ? selectableFruitObjects(item?.response).find(object=>object.id===selection.id) || null : null;
}
function syncFruitControls() {
  const item=state.results[state.selected];
  const canvas=ui["result-canvas"];
  const selectable=Boolean(item && state.drawingReady && !canvas.hidden && selectableFruitObjects(item.response).length);
  canvas.tabIndex=selectable?0:-1;
  canvas.setAttribute("data-fruit-selectable",String(selectable));
  canvas.setAttribute("aria-label",selectable?"当前识别画面：点击果实查看详情，或用方向键选择、回车打开详情。":"当前帧及推理叠加结果");
  globalThis.v7?.controls();
  const quick=$("fruit-review-quick");
  if (quick) {
    quick.disabled=!item;
    const detectionReview=item?availableCounts(item.response):capabilities().detection===true;
    const title=detectionReview?"漏误检复核":"观测复核";
    if (quick.textContent!==title) quick.textContent=title;
    quick.title=detectionReview?"复核当前采样帧的漏检与疑似误检":"本帧未提供草莓检测，可记录人工观察备注";
  }
}
function updateFruitTableSelection() {
  const id=selectedFruitObject()?.id;
  for (const button of ui["object-rows"].querySelectorAll?.(".fruit-select") || []) {
    const selected=button.dataset.fruitId===id;
    button.setAttribute("aria-pressed",String(selected));
    button.closest("tr")?.classList.toggle("is-selected-fruit",selected);
  }
}
function renderFruitHighlight() {
  const viewer=$("viewer"), canvas=ui["result-canvas"];
  if(globalThis.v7?.highlight())return;
  if (!viewer?.querySelector || typeof document.createElementNS !== "function") return;
  let layer=viewer.querySelector(".fruit-highlight-layer");
  const object=selectedFruitObject();
  if (!object || !state.drawingReady || canvas.hidden || !overlayOptions().enabled) { if (layer) layer.setAttribute("hidden",""); return; }
  if (!layer) {
    layer=document.createElementNS("http://www.w3.org/2000/svg","svg");
    layer.setAttribute("class","fruit-highlight-layer"); layer.setAttribute("aria-hidden","true");
    layer.setAttribute("preserveAspectRatio","xMidYMid meet"); viewer.append(layer);
  }
  const context=state.selectedFruit.item.response.context;
  const polygon=fruitPolygonArea(object.polygon)>0?object.polygon:null;
  const box=validFruitBox(object.bbox_xyxy)?object.bbox_xyxy:validFruitBox(object.mask?.roi)?object.mask.roi:null;
  if (!polygon&&!box) { layer.setAttribute("hidden",""); return; }
  layer.setAttribute("viewBox",`0 0 ${context.width} ${context.height}`);
  const shape=document.createElementNS("http://www.w3.org/2000/svg",polygon?"polygon":"rect");
  shape.setAttribute("class","fruit-selection-outline");
  if (polygon) shape.setAttribute("points",polygon.map(([x,y])=>`${x},${y}`).join(" "));
  else { shape.setAttribute("x",box[0]); shape.setAttribute("y",box[1]); shape.setAttribute("width",box[2]-box[0]); shape.setAttribute("height",box[3]-box[1]); }
  layer.replaceChildren(shape); layer.removeAttribute("hidden");
}
function syncFruitReviewFields(item, objectId, value) {
  const inline=$("fruit-inspector-review-select");
  if (inline && state.selectedFruit?.item===item&&state.selectedFruit.id===objectId) inline.value=value;
  const reviewDecision=$("review-instance-decision");
  if(reviewDecision&&state.selectedFruit?.item===item&&state.selectedFruit.id===objectId)reviewDecision.value=value;
  if (state.results[state.selected]===item) {
    for(const field of ui["object-rows"].querySelectorAll?.(".review-instance-select")||[]) if(field.dataset.fruitId===objectId) field.value=value;
  }
}
function syncReviewInstanceControls() {
  const object=selectedFruitObject(),selection=state.selectedFruit;
  const decision=$("review-instance-decision"), correction=$("review-instance-correction");
  dashboardText("review-instance-current",object?`本帧实例 · ${object.id}`:"选择果实后复核");
  const allowed=Boolean(object&&selection?.item);
  if(decision){decision.disabled=!allowed;decision.value=allowed?selection.item.review?.object_reviews?.[object.id]||"pending":"pending";}
  if(correction){correction.disabled=!allowed||!selection?.item?.response?.adapter?.capabilities?.maturity;correction.value=allowed?selection.item.review?.object_maturity_corrections?.[object.id]||"":"";}
}
function renderFruitInspector() {
  const panel=$("fruit-inspector"), body=$("fruit-inspector-body"), reviewButton=$("fruit-inspector-review");
  if (!panel||!body) return;
  const object=selectedFruitObject();
  const selection=state.selectedFruit;
  if (object && globalThis.v7Work?.inspector(selection.item,object)) {
    panel.hidden=false;reviewButton.disabled=false;
    updateFruitTableSelection();renderFruitHighlight();syncReviewInstanceControls();return;
  }
  if (!object) { panel.hidden=true; if(reviewButton) reviewButton.disabled=true; body.replaceChildren(); updateFruitTableSelection(); renderFruitHighlight(); syncReviewInstanceControls();return; }
  const result=selection.item.response;
  const grid=document.createElement("dl"); grid.className="fruit-detail-grid";
  for(const field of fruitDetailFields(result,object)) {
    const group=document.createElement("div"), title=document.createElement("dt"), value=document.createElement("dd");
    title.textContent=field.label; value.textContent=field.value;
    if(field.pending) value.setAttribute("data-unavailable","true");
    if(field.note) { const note=document.createElement("small"); note.textContent=field.note; value.append(note); }
    group.append(title,value); grid.append(group);
  }
  const note=document.createElement("p"); note.className="fruit-detail-note";
  note.textContent="帧内 ID 不代表跨帧身份；未接入跟踪和果重模型，不推算首次/最近出现帧及重量。";
  const history=document.createElement("div"); history.className="fruit-history";
  const historyTitle=document.createElement("strong"), historyCurrent=document.createElement("span"),historyNote=document.createElement("small");
  historyTitle.textContent="观测轨迹 · 仅本帧实况";
  historyCurrent.textContent=`${Number.isFinite(result.context?.timestamp_s)?`约 ${observationTime(result.context.timestamp_s)}`:"当前采样"} · ${object.id} · ${result.adapter?.capabilities?.maturity ? maturityLabel(object.maturity) : "成熟度未接入"}`;
  historyNote.textContent="跨帧追踪待接入：不连接重复帧内 ID，不累加同果数量。";
  if (result.adapter?.profile === "pc-sdk-1") {
    note.textContent="原始框及分类保留不变。下方为本帧备注，巡检归并修订请在逐果复核处提交。";
    historyTitle.textContent=result.sdk_links?"本次巡检 · 当前观测":"抽样观测 · 无跨帧身份";
    historyNote.textContent=result.sdk_links?"原始检测与归并类别分别保留，编号仅在本次巡检内有效。":"请用 1080p、30 fps 原片运行完整巡检以获取跨帧记录。";
  }
  history.append(historyTitle,historyCurrent,historyNote);
  const reviewLabel=document.createElement("label"); reviewLabel.className="fruit-review-inline";
  reviewLabel.append(document.createTextNode("本帧实例复核"));
  const select=document.createElement("select"); select.id="fruit-inspector-review-select";
  select.setAttribute("aria-label",`果实 ${object.id} 人工复核`);
  for(const [value,label] of Object.entries(instanceReviewLabels)){const option=document.createElement("option"); option.value=value; option.textContent=label; select.append(option);}
  select.value=selection.item.review?.object_reviews?.[object.id]||"pending";
  select.addEventListener("change",()=>{if(selectedFruitObject()===object)setInstanceReview(selection.item,object.id,select.value);});
  reviewLabel.append(select);
  const correctionLabel=document.createElement("label"); correctionLabel.className="fruit-correction-inline";
  correctionLabel.append(document.createTextNode("人工修正成熟度（独立备注）"));
  const correction=document.createElement("select"); correction.id="fruit-inspector-correction-select";
  correction.setAttribute("aria-label",`果实 ${object.id} 人工成熟度修正`);
  for(const [value,label] of Object.entries(maturityCorrectionChoices)){ const option=document.createElement("option"); option.value=value; option.textContent=label; correction.append(option); }
  correction.disabled=!result.adapter?.capabilities?.maturity;
  correction.value=selection.item.review?.object_maturity_corrections?.[object.id]||"";
  correction.addEventListener("change",()=>{
    if(selectedFruitObject()===object)setMaturityCorrection(selection.item,object.id,correction.value);
  });
  correctionLabel.append(correction);
  body.replaceChildren(grid,history,note,reviewLabel,correctionLabel); panel.hidden=false;
  if(reviewButton) reviewButton.disabled=false;
  updateFruitTableSelection(); renderFruitHighlight();syncReviewInstanceControls();
}
function setFruitSelection(item,id) {
  if (state.results[state.selected]!==item || !selectableFruitObjects(item?.response).some(object=>object.id===id)) return false;
  state.selectedFruit={item,id};
  globalThis.v7?.stopReplay();
  globalThis.pcDemo?.selectFruit(item.response,id);
  renderFruitInspector(); queueDashboardRefresh(); return true;
}
function clearFruitSelection(refresh=true) {
  state.selectedFruit=null;
  renderFruitInspector();
  if(refresh) queueDashboardRefresh();
}
function initFruitInteraction() {
  const canvas=ui["result-canvas"];
  canvas.addEventListener("click",event=>{
    const item=state.results[state.selected];
    if(!item||!state.drawingReady||canvas.hidden||imageView.suppressUntil>clockMS()) return;
    // Canvas is a centered contain-fit replaced element. Remove its CSS border
    // and padding (if any) so the hit math matches its actual image content.
    const box=canvas.getBoundingClientRect(), css=window.getComputedStyle?.(canvas);
    // getBoundingClientRect includes the uniform CSS zoom/translation, which
    // is shared by raw pixels and overlay. Convert any unscaled CSS insets to
    // their displayed size before mapping back to true source coordinates.
    const zoom=imageView.enabled?imageView.scale:1;
    const pixels=key=>(Number.parseFloat(css?.[key])||0)*zoom;
    const left=pixels("borderLeftWidth")+pixels("paddingLeft"), right=pixels("borderRightWidth")+pixels("paddingRight");
    const top=pixels("borderTopWidth")+pixels("paddingTop"), bottom=pixels("borderBottomWidth")+pixels("paddingBottom");
    const rect={left:box.left+left,top:box.top+top,width:box.width-left-right,height:box.height-top-bottom};
    const point=containedSourcePoint(rect,canvas.width,canvas.height,event.clientX,event.clientY);
    const object=globalThis.v7?.hit(item.response,point) || fruitHitTest(selectableFruitObjects(item.response),point);
    if(object)setFruitSelection(item,object.id);
  });
  canvas.addEventListener("keydown",event=>{
    if(event.key==="Escape"){event.preventDefault();clearFruitSelection();return;}
    if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Enter"," "].includes(event.key))return;
    const item=state.results[state.selected], objects=selectableFruitObjects(item?.response);
    if(!state.drawingReady||canvas.hidden||!objects.length)return;
    event.preventDefault();
    const current=objects.indexOf(selectedFruitObject());
    let next=current<0?0:current;
    if(event.key==="ArrowRight"||event.key==="ArrowDown")next=current<0?0:(current+1)%objects.length;
    if(event.key==="ArrowLeft"||event.key==="ArrowUp")next=current<0?objects.length-1:(current-1+objects.length)%objects.length;
    setFruitSelection(item,objects[next].id);
  });
  $("fruit-inspector-close")?.addEventListener("click",()=>{clearFruitSelection(); if(canvas.tabIndex===0)canvas.focus?.();});
  $("fruit-inspector-review")?.addEventListener("click",()=>{
    if(globalThis.v7Work?.toReview())return;
    const object=selectedFruitObject();
    const field=Array.from(ui["object-rows"].querySelectorAll?.(".review-instance-select")||[]).find(select=>select.dataset.fruitId===object?.id);
    if(field&&!field.disabled){field.scrollIntoView?.({block:"center"});field.focus?.({preventScroll:true});}
  });
  $("fruit-review-quick")?.addEventListener("click",()=>{
    const item=state.results[state.selected]; if(!item)return;
    if(globalThis.v7Work?.toReview())return;
    const field=$(availableCounts(item.response)?"review-missed-notes":"review-frame-notes");
    field?.scrollIntoView?.({block:"center"});field?.focus?.({preventScroll:true});
  });
  syncFruitControls();
}
function markSelectedFrame(index) {
  for (const [i, button] of [...ui["frame-strip"].children].entries()) {
    button.classList.toggle("selected", i === index); button.setAttribute("aria-pressed", String(i === index));
  }
  const reviewList=$("review-frame-list");
  for (const [i,button] of [...(reviewList?.children||[])].entries()){
    button.classList.toggle("selected",i===index);button.setAttribute("aria-pressed",String(i===index));
  }
  const frame=state.results[index]?.response?.context;
  dashboardText("review-current-caption",frame?`已选第 ${index+1} 个采样${Number.isFinite(frame.timestamp_s)?` · ${observationTime(frame.timestamp_s)}`:""}`:"尚无采样画面");
}
function showLatestSampleWithRawPlayback(index) {
  const item = state.results[index];
  if (!item || ui["source-video"].hidden || state.analysisView !== "raw") return false;
  state.drawEpoch++; state.pendingFrameIndex = -1;
  if (state.selectedFruit?.item !== item) clearFruitSelection(false);
  state.selected = index; state.drawingReady = false;
  ui["result-canvas"].hidden = true; ui["result-canvas"].setAttribute("aria-busy", "false");
  markSelectedFrame(index);
  renderDetails(item.response); renderReviewControls(item);
  renderObservation(null,"source");
  const time = observationTime(item.response.context.timestamp_s);
  text("frame-caption","原始视频 · 独立采样");
  text("viewer-note",`原始视频可继续播放；统计对应最近返回的采样 ${time}，不是当前播放帧。`);
  setViewerLoading(); syncButtons();
  return true;
}
async function selectFrame(index, locatePlayback = true) {
  const item = state.results[index]; if (!item) return;
  if(locatePlayback)globalThis.v7?.stopReplay();
  if (locatePlayback && state.running) state.analysisView = "manual";
  const committed = await drawFrame(item,index);
  // A user's explicit keyframe choice may locate the paused player. Automatic
  // sampling must never advance the player's independent playback clock.
  const context = item.response.context;
  if (committed && locatePlayback && !state.running && state.selected === index && state.results[index] === item && state.source?.kind === "video" && context.source_kind === "video" && Number.isFinite(context.timestamp_s)) {
    try { ui["source-video"].currentTime = context.timestamp_s; } catch { /* retained observation stays visible */ }
  }
  return committed;
}
async function drawFrame(item, index=state.results.indexOf(item)) {
  if (index < 0 || state.results[index] !== item) return false;
  const epoch = ++state.drawEpoch;
  const canvas = ui["result-canvas"], base = $("result-base");
  const context = item.response.context;
  state.pendingFrameIndex = index;
  canvas.setAttribute("aria-busy", "true");
  // Existing base, overlay, selected-frame counters and inspector remain paired
  // until the replacement pixels and annotations are ready together.
  setViewerLoading(`读取第 ${index + 1} 个采样画面` + (state.drawingReady ? " · 保留当前结果" : ""));
  try {
    const image = await loadImage(item.previewURL);
    if (image.naturalWidth !== context.width || image.naturalHeight !== context.height) throw new Error("原始采样画面尺寸与模型坐标不一致");
    const options = overlayOptions(item.response);
    const maskImages = [];
    let maskErrors = 0;
    const managed=globalThis.v7?.supported(item.response);
    if(managed){
      if(options.enabled)maskErrors=await globalThis.v7.prepare(item.response);
    }else if (options.mask) {
      for (const object of item.response.objects) {
        if (epoch !== state.drawEpoch) return false;
        if (object.mask?.png_base64 && Array.isArray(object.mask.roi)) {
          try { maskImages.push({mask: object.mask, image: await loadImage(`data:image/png;base64,${object.mask.png_base64}`)}); }
          catch { maskErrors++; }
        }
      }
    }
    if (epoch !== state.drawEpoch || state.results[index] !== item) return false;
    const preparedBase = prepareCanvas(context.width,context.height,false);
    const preparedOverlay = prepareCanvas(context.width,context.height,true);
    preparedBase.ctx.drawImage(image,0,0,context.width,context.height);
    const ctx = preparedOverlay.ctx;
    if(managed) globalThis.v7.paint(ctx,item.response,options);
    else if (options.enabled) {
      ctx.globalAlpha = 0.32;
      for (const entry of maskImages) {
        const [x0, y0, x1, y1] = entry.mask.roi;
        ctx.drawImage(entry.image, x0, y0, x1 - x0, y1 - y0);
      }
      ctx.globalAlpha = 1;
      drawOverlays(ctx, item.response, context.width, options);
    }
    if (epoch !== state.drawEpoch || state.results[index] !== item) return false;
    if (!base?.getContext("2d") || !canvas.getContext("2d")) throw new Error("观察窗画布不可用");
    // Same task, no await between the two commits or between frame/metric
    // selection; neither layer is ever exposed in a partially updated state.
    commitCanvas(base,preparedBase.canvas);
    commitCanvas(canvas,preparedOverlay.canvas);
    state.retainedFrameReady = true; state.retainedFrameSource = state.source;
    if (state.selectedFruit?.item !== item) clearFruitSelection(false);
    state.selected = index;
    state.drawingReady = true;
    state.pendingFrameIndex = -1;
    ui["source-video"].pause();
    exposeRetainedFrame(); canvas.hidden = false;
    markSelectedFrame(index);
    text("frame-caption", state.mode === "demo" ? `已确认档案 · 画面 ${index + 1}` : context.timestamp_kind === "source_pts" ? `F${context.source_frame_index} · ${observationTime(context.timestamp_s)}` : context.source_kind === "video" ? `约 ${observationTime(context.timestamp_s)}` : state.source?.kind === "rtsp" ? `流帧 ${index + 1} · 采样快照` : "图片观察");
    renderDetails(item.response); renderReviewControls(item);
    const selectable=selectableFruitObjects(item.response).length>0;
    text("viewer-note", overlayCaption(options) + (selectable ? " · 点击果实查看详情" : "") + (maskErrors ? ` · ${maskErrors} 项栅格掩膜未能显示` : ""));
    renderObservation(item.response);
    renderFruitHighlight();
    return true;
  } catch (error) {
    if (epoch === state.drawEpoch) {
      // Keep the last committed picture/metrics. Failed decoded items remain in
      // the timeline for retry and raw JSON export; they do not become selected.
      text("viewer-note", `第 ${index + 1} 个画面绘制失败；保留已有有效画面，可导出原始结果。`);
      ui["result-warning"].hidden = false;
      text("result-warning", `无法绘制当前帧：${error.message}。原始返回仍可导出为 JSON。`);
    }
    return false;
  } finally { if (epoch === state.drawEpoch) { state.pendingFrameIndex = -1; setViewerLoading(); canvas.setAttribute("aria-busy", "false"); syncButtons(); } }
}
function resolveOverlayOptions(enabled, box = true, mask = true, confidence = true) {
  return {enabled: Boolean(enabled), box: Boolean(enabled && box), mask: Boolean(enabled && mask), confidence: Boolean(enabled && confidence)};
}
function overlayAvailability(caps) {
  const box=caps?.detection===true, mask=caps?.segmentation===true;
  const confidence=box||mask;
  const markers=caps?.markers===true;
  return {box,mask,confidence,markers,enabled:box||mask||markers};
}
function syncOverlayControls() {
  const allowed=overlayAvailability(capabilities(state.results[state.selected]?.response));
  for (const [id,field] of [["show-overlay","enabled"],["show-box","box"],["show-mask","mask"],["show-confidence","confidence"]]) {
    const control=$(id);
    if (!control) continue;
    control.disabled=!allowed[field];
    control.title=allowed[field]?(field==="enabled"&&allowed.markers&&!allowed.confidence?"仅控制码牌候选叠加，不是草莓检测":""):"当前适配器未提供此可视化能力";
    if (control.closest) { const label=control.closest("label"); if(label)label.title=control.title; }
  }
}
function overlayOptions(result = state.results[state.selected]?.response) {
  const allowed=overlayAvailability(capabilities(result));
  const enabled=allowed.enabled&&ui["show-overlay"].checked;
  return {...resolveOverlayOptions(enabled, allowed.box&&($("show-box")?.checked??true), allowed.mask&&($("show-mask")?.checked??true), allowed.confidence&&($("show-confidence")?.checked??true)),markers:Boolean(enabled&&allowed.markers&&(!allowed.box||!$("v7-marker")||$("v7-marker").checked))};
}
function overlayCaption(options) {
  const content=options.box||options.mask||options.confidence?"果实识别叠加":options.markers?"码牌候选叠加 · 非果实识别":"原始采样画面";
  return (state.mode==="demo"?"历史检测 · ":"")+content;
}
function objectOverlayLabel(object, options) {
  const name = object.maturity ? maturityLabel(object.maturity) : (object.label === "strawberry" ? "草莓" : object.label || "果实");
  // When maturity is returned separately, use the matching confidence only; a detection score is not a maturity score.
  const score = object.maturity ? object.maturity.confidence : object.confidence;
  let details = options.confidence && Number.isFinite(score) ? ` ${confidence(score)}` : "";
  if (!details && options.confidence && object.maturity && Number.isFinite(object.confidence)) details = ` · 检测 ${confidence(object.confidence)}`;
  return options.box || options.mask || details ? name + details : "";
}
function drawOverlays(ctx, result, width, options = resolveOverlayOptions(true)) {
  const drawWidth = Math.max(width, (result.context?.height || 0) * 1.15);
  const lineWidth = Math.max(2, drawWidth / 550);
  const clustered = result.adapter?.profile==="pc-sdk-1" && result.objects.length > 5;
  const fontSize = Math.max(16, drawWidth / (clustered ? 70 : 60));
  const occupied = clustered ? result.objects.map(obj=>obj.bbox_xyxy).filter(Boolean) : [];
  ctx.lineWidth = lineWidth; ctx.font = `500 ${fontSize}px "Times New Roman", FangSong, SimSun, serif`;
  function polygon(points, color, fill = true) {
    if (!points?.length) return;
    ctx.beginPath(); points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath();
    if (fill) { ctx.fillStyle = `${color}25`; ctx.fill(); }
    ctx.strokeStyle = color; ctx.stroke();
  }
  function label(value, x, y, color, box) {
    const padding = fontSize * 0.3; const height = fontSize * 1.5;
    const textWidth = ctx.measureText(value).width;
    x = Math.max(0, Math.min(x, width - textWidth - padding * 2)); y = Math.max(height, y);
    if(clustered && box && result.context?.height){
      const [x0,y0,x1,y1]=box, mid=(x0+x1)/2, span=textWidth+padding*2;
      const clampX=v=>Math.max(0,Math.min(v,width-span));
      // Spread labels over nearby free lanes. Never move the model geometry.
      let placed=false;
      for(let row=0;row<8&&!placed;row++){
        for(const below of [false,true]){
          const edge=below?y1:y0, base=edge+(below?height+row*(height+3):-row*(height+3));
          if(base<height||base>result.context.height)continue;
          for(const offset of [.5,.1,.9]){
            const left=clampX(mid-span*offset);
            if(occupied.some(([a,b,c,d])=>a<left+span+2&&c>left-2&&b<base&&d>base-height))continue;
            x=left;y=base;placed=true;
            if(row){
              ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=lineWidth*.6;
              ctx.moveTo(mid,edge);ctx.lineTo(mid,below?base-height:base);ctx.stroke();ctx.lineWidth=lineWidth;
            }
            break;
          }
          if(placed)break;
        }
      }
      occupied.push([x,y-height,x+span,y]);
    }
    ctx.fillStyle = "#152820"; ctx.fillRect(x, y - height, textWidth + padding * 2, height);
    ctx.fillStyle = color; ctx.fillText(value, x + padding, y - fontSize * 0.32);
  }
  for (const object of result.objects) {
    const maturity = object.maturity;
    const stageColor = maturityStyle(maturity?.label)?.color || "#d2e8c4";
    if (options.mask && object.polygon) polygon(object.polygon, stageColor, !object.mask);
    if (options.box && object.bbox_xyxy) {
      const [x0, y0, x1, y1] = object.bbox_xyxy;
      ctx.strokeStyle = stageColor; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
    const anchor = object.bbox_xyxy || (object.polygon?.length ? [Math.min(...object.polygon.map((p) => p[0])), Math.min(...object.polygon.map((p) => p[1]))] : object.mask?.roi);
    const value = objectOverlayLabel(object, options);
    if (anchor && value) label(value, anchor[0], anchor[1], stageColor,object.bbox_xyxy);
  }
  ctx.setLineDash([lineWidth * 3, lineWidth * 2]);
  for (const marker of (options.markers ?? options.box) ? result.markers : []) {
    polygon(marker.corners, "#74d9fa", false);
    if (marker.corners?.length) label(`码牌候选 ${marker.marker_id_candidate}`, Math.min(...marker.corners.map((p) => p[0])), Math.min(...marker.corners.map((p) => p[1])), "#74d9fa");
  }
  ctx.setLineDash([]);
}

// Manual review annotations are stored next to (not inside) the returned result.
const frameReviewLabels = {pending:"待复核",reviewed:"已复核",issues:"有待核问题"};
const instanceReviewLabels = {pending:"待核",accepted:"确认正确",false_positive:"疑似误检",uncertain:"需核实",ignored:"忽略此样本"};
const maturityCorrectionChoices={"":"不修正（保留原模型类别）",immature:"青果",semi_ripe:"转色果",ripe:"成熟果",unknown:"无法确认"};
function ensureFrameReview(item) {
  if (!item.review) item.review = {frame_status:"pending",missed_detection_notes:"",frame_notes:"",object_reviews:Object.create(null),object_maturity_corrections:Object.create(null),updated_at:null};
  if (!item.review.object_maturity_corrections) item.review.object_maturity_corrections=Object.create(null);
  return item.review;
}
function recordFrameReview(item, field, value) {
  if (!item || !["frame_status","missed_detection_notes","frame_notes"].includes(field)) return false;
  if (field === "frame_status" && !Object.hasOwn(frameReviewLabels,value)) return false;
  if (field === "missed_detection_notes" && !availableCounts(item.response)) return false;
  const review = ensureFrameReview(item);
  globalThis.v7Work?.remember(item,field);
  review[field] = field === "frame_status" ? value : String(value || "").slice(0,1200);
  review.updated_at = new Date().toISOString();
  return true;
}
function recordInstanceReview(item, objectId, value) {
  if (!item || !Object.hasOwn(instanceReviewLabels,value) || !selectableFruitObjects(item.response).some((object)=>object.id===objectId)) return false;
  const review = ensureFrameReview(item);
  globalThis.v7Work?.remember(item);
  if (value === "pending") delete review.object_reviews[objectId];
  else review.object_reviews[objectId] = value;
  review.updated_at = new Date().toISOString();
  return true;
}
function recordMaturityCorrection(item,objectId,value) {
  if (!item||item.response?.status!=="ok"||!capabilities(item.response).maturity||
      !selectableFruitObjects(item.response).some(object=>object.id===objectId)||
      !["","immature","semi_ripe","ripe","unknown"].includes(value)) return false;
  const corrections=ensureFrameReview(item).object_maturity_corrections;
  globalThis.v7Work?.remember(item);
  if(value)corrections[objectId]=value;else delete corrections[objectId];
  item.review.updated_at=new Date().toISOString();
  return true;
}
function setMaturityCorrection(item,objectId,value){
  if(!recordMaturityCorrection(item,objectId,value))return false;
  if(state.selectedFruit?.item===item&&state.selectedFruit.id===objectId){
    const inspector=$("fruit-inspector-correction-select");if(inspector)inspector.value=value;
    syncReviewInstanceControls();
  }
  renderReviewSummary(item);renderReviewQueue();return true;
}
// This is a human review worklist, not a detector, tracker, or ground-truth score.
// A missing-detection entry exists only when a human recorded an observation.
function buildReviewQueue(items,threshold=.6) {
  const cutoff=Number.isFinite(threshold)?Math.max(0,Math.min(1,threshold)):.6;
  const queue=[];
  for(const [index,item] of (Array.isArray(items)?items:[]).entries()) {
    const result=item?.response;
    if(!result||result.status!=="ok"||!Array.isArray(result.objects))continue;
    const review=item.review,context=result.context||{};
    const position=Number.isFinite(context.timestamp_s)?`约 ${observationTime(context.timestamp_s)}`:`采样 ${Number.isInteger(context.frame_index)?context.frame_index+1:index+1}`;
    if(availableCounts(result)&&review?.missed_detection_notes?.trim())queue.push({item,index,kind:"missed",position,detail:review.missed_detection_notes,objectId:null});
    if(!capabilities(result).detection&&!capabilities(result).segmentation)continue;
    for(const object of selectableFruitObjects(result)) {
      const status=review?.object_reviews?.[object.id]||"pending";
      if(status==="accepted"||status==="ignored")continue;
      const low=Number.isFinite(object.confidence)&&object.confidence>=0&&object.confidence<cutoff;
      if(status==="false_positive")queue.push({item,index,kind:"false",position,detail:"人工标记 · 疑似误检",objectId:object.id,score:object.confidence});
      else if(low||status==="uncertain")queue.push({item,index,kind:low?"low":"uncertain",position,detail:low?`检测置信度 ${confidence(object.confidence)} · 筛查候选`:"人工标记 · 待核实",objectId:object.id,score:object.confidence});
    }
  }
  return queue;
}
function reviewThreshold() {
  const field=$("review-confidence-threshold");
  const value=field?.value==null||field.value===""?60:Number(field.value);
  return Number.isFinite(value)?Math.min(100,Math.max(0,value))/100:.6;
}
function renderReviewQueue() {
  const host=$("review-queue"),empty=$("review-queue-empty");
  if(!host||!empty)return;
  if(globalThis.v7Work?.review())return;
  const filter=$("review-queue-filter")?.value||"all",cutoff=reviewThreshold();
  const all=buildReviewQueue(state.results,cutoff);
  const rows=all.filter(entry=>filter==="all"||entry.kind===filter);
  const haveFruit=state.results.some(item=>availableCounts(item.response)||selectableFruitObjects(item.response).length);
  empty.hidden=rows.length>0;
  empty.textContent=!haveFruit?"尚无可核对的真实草莓检测结果。码牌与原图不自动生成漏误检样本。":!all.length?`未发现待复核样本（低分筛查阈值 ${Math.round(cutoff*100)}%）；这不代表模型没有错误。`:"该筛选条件下暂无待复核样本。";
  const counter=$("review-queue-count"); if(counter)counter.textContent=`${rows.length} 项${rows.length>80?" · 前 80 项":""}`;
  const labels={missed:"人工疑似漏检",false:"人工疑似误检",low:"低置信度",uncertain:"人工待核实"};
  const children=rows.slice(0,80).map(entry=>{
    const button=document.createElement("button");button.type="button";button.className="review-queue-row review-queue-button";
    button.setAttribute("data-kind",entry.kind);button.setAttribute("aria-label",`${labels[entry.kind]}，${entry.position}，${entry.objectId||"帧级复核"}，定位关键帧`);
    const kind=document.createElement("strong"),meta=document.createElement("span"),detail=document.createElement("small");
    kind.className="review-queue-kind";kind.textContent=labels[entry.kind];
    meta.className="review-queue-meta";meta.textContent=`${entry.position}${entry.objectId?` · ${entry.objectId}`:""}`;
    detail.textContent=entry.detail;button.append(kind,meta,detail);
    button.addEventListener("click",async()=>{
      if(state.results[entry.index]!==entry.item)return;
      await selectFrame(entry.index);
      if(state.results[state.selected]!==entry.item)return;
      if(entry.objectId){if(setFruitSelection(entry.item,entry.objectId))$("review-instance-actions")?.scrollIntoView?.({block:"nearest"});}
      else {const field=$("review-missed-notes");field?.scrollIntoView?.({block:"center"});field?.focus?.({preventScroll:true});}
    });
    return button;
  });
  host.replaceChildren(...children);
}
function setInstanceReview(item, objectId, value) {
  if (recordInstanceReview(item,objectId,value)) { renderReviewSummary(item); syncFruitReviewFields(item,objectId,value); renderReviewQueue(); }
}
function renderReviewSummary(item) {
  if(item){refreshFrameReviewBadge(item);globalThis.v7?.countScope?.();}
  if (!item) { dashboardText("review-summary","请先选择关键帧；人工复核不修改原始模型数量。"); return; }
  const review = item.review;
  if (!availableCounts(item.response)) {
    dashboardText("review-summary",`${frameReviewLabels[review?.frame_status||"pending"]} · 本帧未提供草莓检测，不能判断漏误检；可记录人工观察备注。`);
    return;
  }
  const values = Object.values(review?.object_reviews || {});
  const fp = values.filter((status)=>status === "false_positive").length;
  const uncertain = values.filter((status)=>status === "uncertain").length;
  const corrections=Object.keys(review?.object_maturity_corrections||{}).length;
  dashboardText("review-summary",`${frameReviewLabels[review?.frame_status || "pending"]} · 疑似误检 ${fp} · 待核实 ${uncertain} · 人工类别修正 ${corrections} · 漏检备注${review?.missed_detection_notes ? "已记录" : "未填写"}；模型计数不变。`);
}
// Review has its own fixed-frame image; it never seeks or interrupts the main
// playback/overlay. The result preview is a display-only copy of that frame.
const reviewPreview={mode:"raw",key:null,source:null,overlayRequest:null,epoch:0};
function reviewResultAvailable(item){
  const result=item?.response,caps=result?.adapter?.capabilities||{};
  return result?.status==="ok"&&Boolean(caps.detection||caps.segmentation||caps.markers);
}
function fittedPreviewResolution(width,height,limit=780){
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return null;
  const scale=Math.min(1,limit/Math.max(width,height));return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale)),scale};
}
async function renderReviewOverlay(item,canvas){
  const epoch=++reviewPreview.epoch;
  const result=item.response,context=result.context||{},size=fittedPreviewResolution(context.width,context.height);
  if(!size)return;
  const options={...resolveOverlayOptions(true,Boolean(result.adapter.capabilities.detection),Boolean(result.adapter.capabilities.segmentation),true),markers:Boolean(result.adapter.capabilities.markers)};
  const stillCurrent=()=>epoch===reviewPreview.epoch&&state.results[state.selected]===item&&reviewPreview.mode==="result";
  try{
    const buffer=prepareCanvas(size.width,size.height,true),ctx=buffer.ctx;let maskErrors=0;
    ctx.scale(size.width/context.width,size.height/context.height);
    if(globalThis.v7?.supported(result)){
      maskErrors=await globalThis.v7.prepare(result);
      if(!stillCurrent())return;
      globalThis.v7.paint(ctx,result,{...overlayOptions(result),enabled:true,mask:true,confidence:false});
      commitCanvas(canvas,buffer.canvas);canvas.hidden=false;
      dashboardText("review-preview-caption",framePresentation(item,state.selected).caption+" · 原帧实例分割");
      return;
    }
    if(options.mask){ctx.globalAlpha=.32;for(const object of result.objects){
      if(!stillCurrent())return;
      if(object.mask?.png_base64&&Array.isArray(object.mask.roi)){
        try{const image=await loadImage(`data:image/png;base64,${object.mask.png_base64}`);const [x0,y0,x1,y1]=object.mask.roi;ctx.drawImage(image,x0,y0,x1-x0,y1-y0);}catch{maskErrors++;}
      }
    }ctx.globalAlpha=1;}
    if(!stillCurrent())return;drawOverlays(ctx,result,context.width,options);
    commitCanvas(canvas,buffer.canvas);canvas.hidden=false;
    dashboardText("review-preview-caption",`${framePresentation(item,state.selected).caption} · ${options.markers&&!result.adapter.capabilities.detection&&!result.adapter.capabilities.segmentation?"码牌候选叠加（非果实）":"同帧模型结果叠加"}${maskErrors?` · ${maskErrors} 项掩膜未显示`:""}`);
  }catch{if(stillCurrent())dashboardText("review-preview-caption","叠加预览未能绘制；保留本帧原始图像。");}
}
function syncReviewPreview(){
  const image=$("review-preview-image"),live=$("review-preview-live"),overlay=$("review-preview-overlay"),empty=$("review-preview-empty");
  if(!image||!live||!overlay||!empty||typeof live.getContext!=="function")return;
  const item=state.results[state.selected]||null,source=state.source,rawButton=$("review-show-source"),resultButton=$("review-preview-result");
  const allowed=reviewResultAvailable(item);
  if(!allowed&&reviewPreview.mode==="result"){reviewPreview.mode="raw";reviewPreview.epoch++;reviewPreview.overlayRequest=null;}
  if(reviewPreview.key!==item||reviewPreview.source!==source){
    reviewPreview.key=item;reviewPreview.source=source;reviewPreview.epoch++;reviewPreview.overlayRequest=null;overlay.hidden=true;
  }
  const ready=Boolean(item?.previewURL||state.ready&&source&&(source.kind==="image"||source.kind==="video"||source.kind==="rtsp"));
  if(rawButton){rawButton.disabled=!ready;rawButton.setAttribute("aria-pressed",String(reviewPreview.mode==="raw"));}
  if(resultButton){resultButton.disabled=!allowed;resultButton.setAttribute("aria-pressed",String(reviewPreview.mode==="result"));}
  if(item?.previewURL){
    if(image.getAttribute("src")!==item.previewURL)image.src=item.previewURL;
    image.hidden=false;live.hidden=true;empty.hidden=true;
    if(reviewPreview.mode==="raw"){
      overlay.hidden=true;
      dashboardText("review-preview-caption",`${framePresentation(item,state.selected).caption} · 同帧原始影像 · ${framePresentation(item,state.selected).status}`);
    }else if(reviewPreview.overlayRequest!==item){
      overlay.hidden=true;reviewPreview.overlayRequest=item;
      dashboardText("review-preview-caption","正在读取同帧叠加；保留原始画面。");void renderReviewOverlay(item,overlay);
    }
    return;
  }
  overlay.hidden=true;reviewPreview.overlayRequest=null;
  if(state.ready&&(source?.kind==="image"||source?.kind==="rtsp")){
    const src=ui["source-image"].getAttribute("src");if(src){if(image.getAttribute("src")!==src)image.src=src;image.hidden=false;live.hidden=true;empty.hidden=true;dashboardText("review-preview-caption","当前原始影像 · 尚无采样推理结果");return;}
  }
  const video=ui["source-video"];
  if(state.ready&&source?.kind==="video"&&video.readyState>=2){
    const size=fittedPreviewResolution(video.videoWidth,video.videoHeight);
    if(size){
      try{live.width=size.width;live.height=size.height;live.getContext("2d",{alpha:false}).drawImage(video,0,0,size.width,size.height);image.hidden=true;live.hidden=false;empty.hidden=true;
        dashboardText("review-preview-caption",`原始视频画面 · ${observationTime(video.currentTime)} · 尚无采样推理结果`);return;}catch{/* actual media unavailable */}
    }
  }
  image.hidden=true;live.hidden=true;empty.hidden=false;
  dashboardText("review-preview-empty",state.sourceLoading?"正在解码原始影像":"待载入有效影像");
  dashboardText("review-preview-caption",state.operation?.phase==="error"?"处理异常；可返回观察窗查看保留画面。":"导入影像后即可查看实际原图，无需生成识别结果。");
}
function setReviewPreviewMode(mode){
  if(mode!=="raw"&&mode!=="result")return false;
  if(mode==="result"&&!reviewResultAvailable(state.results[state.selected]))return false;
  reviewPreview.mode=mode;reviewPreview.epoch++;reviewPreview.overlayRequest=null;syncReviewPreview();return true;
}
function renderReviewControls(item) {
  const review = item?.review;
  const status = $("review-status-select"), missed = $("review-missed-notes"), notes = $("review-frame-notes");
  if (status) { status.disabled = !item; status.value = review?.frame_status || "pending"; }
  if (missed) { missed.disabled = !item || !availableCounts(item.response); missed.value = review?.missed_detection_notes || ""; }
  if (notes) { notes.disabled = !item; notes.value = review?.frame_notes || ""; }
  renderReviewSummary(item);
  renderReviewQueue();
  syncReviewInstanceControls();
  syncReviewPreview();
}
function initManualReview() {
  for (const [id,field,event] of [["review-status-select","frame_status","change"],["review-missed-notes","missed_detection_notes","input"],["review-frame-notes","frame_notes","input"]]) {
    const el = $(id);
    el?.addEventListener(event,()=>{
      const item = state.results[state.selected];
      if (recordFrameReview(item,field,el.value)) {renderReviewSummary(item);renderReviewQueue();}
    });
  }
  $("review-queue-filter")?.addEventListener("change",renderReviewQueue);
  // Number inputs emit input immediately. Rebuilding on their later blur/change
  // can detach the very queue button the user is clicking after a threshold edit.
  $("review-confidence-threshold")?.addEventListener("input",renderReviewQueue);
  const fillOptions=(field,choices)=>{if(field)field.replaceChildren(...Object.entries(choices).map(([value,label])=>{const option=document.createElement("option");option.value=value;option.textContent=label;return option;}));};
  const decision=$("review-instance-decision"), correction=$("review-instance-correction");
  fillOptions(decision,instanceReviewLabels);fillOptions(correction,maturityCorrectionChoices);
  decision?.addEventListener("change",()=>{const object=selectedFruitObject(),selection=state.selectedFruit;if(object&&selection)setInstanceReview(selection.item,object.id,decision.value);});
  correction?.addEventListener("change",()=>{const object=selectedFruitObject(),selection=state.selectedFruit;if(object&&selection)setMaturityCorrection(selection.item,object.id,correction.value);});
  $("review-show-source")?.addEventListener("click",()=>setReviewPreviewMode("raw"));
  $("review-preview-result")?.addEventListener("click",()=>setReviewPreviewMode("result"));
  $("review-goto-viewer")?.addEventListener("click",async()=>{
    if(state.selected<0||ui["show-source"].disabled)return;
    await showSource(true);$("viewer")?.scrollIntoView?.({block:"center"});
  });
  window.addEventListener?.("scroll",hideFrameHover,true);window.addEventListener?.("resize",hideFrameHover);
  renderReviewControls(null);
}
function exportedReviews(items) {
  return items.filter((item)=>item.review?.updated_at).map((item)=>({
    frame_index:item.response.context.frame_index,
    timestamp_s:item.response.context.timestamp_s ?? null,
    frame_status:item.review.frame_status,
    missed_detection_notes:item.review.missed_detection_notes,
    frame_notes:item.review.frame_notes,
    object_reviews:Object.entries(item.review.object_reviews).map(([object_id,status])=>({object_id,status})),
    object_maturity_corrections:Object.entries(item.review.object_maturity_corrections||{}).map(([object_id,human_maturity_label])=>({object_id,human_maturity_label})),
    updated_at:item.review.updated_at
  }));
}
function renderDetails(result) {
  const caps = capabilities(result);
  const usable = result.status === "ok";
  const objects = result.objects;
  text("metric-count", availableCounts(result) ? String(objects.length) : "—");
  text("metric-count-note", !caps.detection ? "未接入" : !usable ? "服务未返回可用结果" : "独立帧数量，未跨帧去重");
  const maturityCount = objects.filter((object) => object.maturity).length;
  text("metric-maturity", caps.maturity && usable ? `${maturityCount} 个返回` : "—");
  text("metric-maturity-note", !caps.maturity ? "未接入" : usable ? "模型类别，详见明细" : "服务未返回可用结果");
  const physicalCount = objects.filter((object) => object.measurements?.some((m) => !/^px(?:2|²)?$/.test(m.unit))).length;
  text("metric-size", caps.physical_size && usable ? `${physicalCount} 个返回` : "—");
  text("metric-size-note", !caps.physical_size ? caps.pixel_size ? "未接入；像素几何见明细" : "未接入；无标定尺寸" : usable ? "保留服务给出的单位与方法" : "服务未返回可用结果");
  text("metric-markers", caps.markers && usable ? String(result.markers.length) : "—");
  text("metric-marker-note", !caps.markers ? "未接入" : usable ? "待核验，不能确认果实身份" : "服务未返回可用结果");
  const fruitAvailable = usable && (caps.detection || caps.segmentation);
  text("detail-state", fruitAvailable ? "当前画面" : !caps.detection && !caps.segmentation ? "草莓模型未启用" : "草莓结果不可用");
  ui["object-rows"].replaceChildren();
  if (!objects.length) ui["object-rows"].append(emptyRow(!fruitAvailable ? "当前没有草莓模型结果。" : "这幅画面未返回草莓对象。"));
  for (const object of objects) {
    const row = document.createElement("tr");
    const identityCell = document.createElement("td");
    const identity = document.createElement(fruitAvailable ? "button":"span"); identity.className = fruitAvailable ? "fruit-label fruit-select":"fruit-label";
    identity.textContent = object.label === "strawberry" ? "草莓" : object.label;
    if(fruitAvailable) {
      identity.type="button"; identity.dataset.fruitId=object.id;
      identity.setAttribute("aria-label",`查看果实 ${object.id} 的详情`); identity.setAttribute("aria-pressed","false");
      identity.addEventListener("click",()=>{
        if(state.results[state.selected]===item && setFruitSelection(item,object.id) && ui["result-canvas"].hidden) void selectFrame(state.selected);
      });
    }
    const identifier = document.createElement("small"); identifier.className = "class-original"; identifier.textContent = object.id;
    identityCell.append(identity, identifier);
    const confidenceCell = document.createElement("td"); confidenceCell.textContent = confidence(object.confidence);
    const maturityCell = document.createElement("td"); maturityCell.className = "maturity-cell";
    if (!caps.maturity || !object.maturity) maturityCell.textContent = !caps.maturity ? "未接入" : "未返回";
    else {
      const maturity = object.maturity;
      const stage = document.createElement("span"); stage.className = "maturity-name";
      const style = maturityStyle(maturity.label);
      if (style) {
        const fruit = document.createElement("span"); fruit.className = `fruit-dot ${style.className}`; fruit.setAttribute("aria-hidden", "true");
        stage.append(fruit);
      }
      stage.append(document.createTextNode(maturityLabel(maturity)));
      const original = document.createElement("small"); original.className = "class-original"; original.textContent = maturity.label;
      const score = document.createElement("small"); score.className = "class-original";
      score.textContent = `成熟度置信度 ${confidence(maturity.confidence)}`;
      maturityCell.append(stage, original, score);
    }
    const measurementCell = document.createElement("td");
    if (!object.measurements?.length) measurementCell.textContent = caps.pixel_size || caps.physical_size ? "未返回" : "未接入";
    for (const measurement of object.measurements || []) {
      const line = document.createElement("span"); line.className = "measurement";
      const name = measurement.name === "mask_area" ? "掩膜像素面积" : measurement.name;
      line.textContent = `${name}：${Number(measurement.value).toLocaleString("zh-CN", {maximumFractionDigits: 3})} ${measurement.unit}`;
      const method = document.createElement("small"); method.textContent = `${measurement.method}${measurement.calibration_reference ? ` · 依据：${measurement.calibration_reference}` : ""}`;
      line.append(method); measurementCell.append(line);
    }
    const reviewCell = document.createElement("td");
    const reviewSelect = document.createElement("select");
    reviewSelect.className = "review-instance-select";
    reviewSelect.dataset.fruitId = object.id;
    reviewSelect.setAttribute("aria-label", `果实 ${object.id} 人工复核`);
    for (const [value,label] of Object.entries(instanceReviewLabels)) {
      const option = document.createElement("option"); option.value = value; option.textContent = label;
      reviewSelect.append(option);
    }
    const item = state.results[state.selected];
    reviewSelect.disabled = !item || !fruitAvailable;
    reviewSelect.value = item?.review?.object_reviews?.[object.id] || "pending";
    reviewSelect.addEventListener("change",()=> {
      if (item && state.results[state.selected] === item) setInstanceReview(item,object.id,reviewSelect.value);
    });
    reviewCell.append(reviewSelect);
    row.append(identityCell, confidenceCell, maturityCell, measurementCell, reviewCell); ui["object-rows"].append(row);
  }
  updateFruitTableSelection();
  ui["marker-details"].hidden = result.markers.length === 0;
  text("marker-details", result.markers.map((marker) => `码牌候选 ${marker.dictionary}:${marker.marker_id_candidate} · ${marker.status==="decoded_unverified"?"已解码，身份待核验（非果实）":marker.status}`).join("；"));
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const shortWarnings = [];
  if (!fruitAvailable) shortWarnings.push(usable && caps.markers ? "仅识别码牌候选，尚不能确认果实身份。" : "当前没有可用的草莓推理结果。");
  else {
    if (!caps.maturity) shortWarnings.push("当前模型不提供成熟度类别。");
    if (!caps.physical_size) shortWarnings.push("未提供真实尺寸，像素面积不代表实物面积。");
  }
  if (warnings.length && !shortWarnings.length) shortWarnings.push("本帧有返回提示，可展开查看。");
  ui["result-warning"].hidden = shortWarnings.length === 0;
  text("result-warning", shortWarnings.join(" "));
  const notes = [...new Set(warnings)];
  if (Number.isFinite(result.duration_ms)) notes.push(`服务耗时 ${result.duration_ms.toFixed(0)} ms`);
  ui["result-notes"].hidden = !notes.length;
  text("result-diagnostics", notes.join("\n"));
}
async function showSource(forceRaw = false) {
  globalThis.v7?.stopReplay();
  const item = state.results[state.selected];
  if (!item && !state.source) return;
  if (!forceRaw && ui["result-canvas"].hidden && item) {
    return selectFrame(state.selected);
  }
  if (!state.ready || (state.running && state.source?.kind !== "video")) return false;
  if (state.running) state.analysisView = "manual";
  const epoch = ++state.drawEpoch, sourceEpoch = state.sourceEpoch;
  state.pendingFrameIndex = -1;
  setViewerLoading("读取原始影像 · 保留当前画面");
  try {
    const source = state.source;
    const cancelled = () => epoch !== state.drawEpoch || sourceEpoch !== state.sourceEpoch;
    if (source.kind === "video") {
      const video = ui["source-video"];
      const timestamp = item?.response?.context?.timestamp_s;
      await seekVideo(Number.isFinite(timestamp) ? timestamp : video.currentTime, sourceEpoch,video,cancelled);
    } else if (source.kind === "replay" && item) {
      const image = ui["source-image"];
      image.src = item.previewURL;
      await image.decode();
      if (!image.naturalWidth) throw new Error("无法取得原始档案画面");
    } else if (["rtsp","image"].includes(source.kind)) {
      await ui["source-image"].decode();
    }
    if (cancelled()) return false;
    state.drawingReady = false;
    clearFruitSelection(false);
    ui["result-canvas"].setAttribute("aria-busy", "false");
    renderObservation(null, "source");
    // Only switch to the native player/image once it has valid pixels.
    ui["source-image"].hidden = !["image", "rtsp", "replay"].includes(source.kind);
    ui["source-video"].hidden = source.kind !== "video";
    ui["result-canvas"].hidden = true;
    const base = $("result-base"); if (base) base.hidden = true;
    text("frame-caption", source.kind === "rtsp" ? "RTSP 原始流 · 采样预览" : state.mode === "demo" ? "已确认档案原始画面" : "原始影像");
    text("viewer-note", "统计仍对应已选结果，不随原始影像实时变化。");
    return true;
  } catch(error) {
    if (epoch === state.drawEpoch) text("viewer-note", `原始影像暂无法显示；保留有效画面。${error.message}`);
    return false;
  } finally {
    if (epoch === state.drawEpoch) { setViewerLoading(); ui["result-canvas"].setAttribute("aria-busy","false"); syncButtons(); }
  }
}

function exportDocument() {
  const source = state.source;
  const selected = state.results[state.selected]?.response;
  const provenance = resultProvenance();
  return {
    schema_version: 2, exported_at: new Date().toISOString(), run_mode:state.mode, provenance,
    source: source ? {name: source.name, kind: source.kind, decoded_width: source.width, decoded_height: source.height, duration_s: source.duration ?? null,
      total_frames:Number.isInteger(source.total_frames) ? source.total_frames : null,
      source_fps:Number.isFinite(source.source_fps) ? source.source_fps : null, source_sha256:source.source_sha256 ?? null,
      metadata_basis:source.source_metadata_basis ?? null} : null,
    adapter: (state.mode === "demo" ? selected?.adapter || state.archive?.frames?.[0]?.result?.adapter : state.service?.adapter) || null,
    sampling: state.mode === "real" ? state.sampling : null, selected_frame_index:selected?.context?.frame_index ?? null,
    notes: ["所有检测、分割和属性均保留推理服务返回值；未接入能力不填入虚构结果。", "frame_index 为从 0 开始的采样序号，不是原视频帧号；视频 timestamp_s 是浏览器按时间取帧的近似相对时间，档案保留原始时间语义。", "RTSP 流帧以 image 形式送入推理，timestamp_s 为空；不代表原视频时间。", "视频各帧独立分析，不代表跨帧追踪或去重果实总数。", "像素几何不是物理尺寸；物理尺寸必须保留服务给出的测量方法与标定来源。","人工复核仅附加标记与备注，不改写模型框、置信度、成熟度或可见实例数。","颜色校正仅用于浏览器原始画面预览，不写入模型输入或导出。","已确认演示模式只回放历史模型结果；不代表本次推理。"],
    frames: state.results.map((item) => item.response), errors: state.failures, reviews:exportedReviews(state.results),
    metrics:state.operation?.metrics,
    ...globalThis.pcDemo?.exportData()
  };
}
function resultProvenance() {
  const pc = globalThis.pcDemo?.provenance();
  if (pc) return pc;
  return state.mode === "demo" ? state.archive?.provenance || {kind:"unavailable"} : {kind:"live_adapter_inference", source:"当前素材与本次服务实际返回"};
}
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function exportName(extension) { return `strawberry_${state.mode === "demo" ? "confirmed_replay" : "analysis"}_${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`; }
function csvCell(value) {
  let string = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (typeof value === "string" && /^[\s\u0000-\u001f]*[=+\-@]/.test(string)) string = `'${string}`;
  return `"${string.replaceAll('"', '""')}"`;
}
function exportCSV() {
  const columns = ["source_name", "source_kind", "sample_index_0based", "approx_timestamp_s", "frame_status", "row_kind", "adapter_name", "strawberry_count_current_frame", "object_id", "label", "class_confidence", "bbox_xyxy", "polygon", "mask_present", "maturity_label", "maturity_class_confidence", "measurements_json", "marker_dictionary", "marker_id_candidate", "marker_status", "warnings_or_error", "adapter_version", "capabilities_json", "input_sha256", "coordinate_space", "frame_index_kind",
    "run_mode","provenance_kind","provenance_json","service_duration_ms","frame_review_status","missed_detection_notes","frame_review_notes","instance_review_status","review_updated_at","human_maturity_correction",
    "source_frame_index","timestamp_kind","pc_fit","inspection_uid","inspection_number","included","final_class","inspection_axis_mm","display_estimate_g","estimate_grade"];
  const rows = [];
  const provenance = resultProvenance(), modeFields = {run_mode:state.mode,provenance_kind:provenance.kind,provenance_json:provenance};
  for (const item of state.results) {
    const result = item.response, context = result.context;
    const review = item.review;
    const base = {source_name: context.source_name, source_kind: context.source_kind, sample_index_0based: context.frame_index, approx_timestamp_s: context.timestamp_s,
      frame_status: result.status, adapter_name: result.adapter?.name, strawberry_count_current_frame: availableCounts(result) ? result.objects.length : null,
      warnings_or_error: (result.warnings || []).join("; "), adapter_version: result.adapter?.version,
      capabilities_json: result.adapter?.capabilities, input_sha256: context.input_sha256,
      coordinate_space: context.coordinate_space, frame_index_kind: context.frame_index_kind,
      ...modeFields, source_frame_index:context.source_frame_index,timestamp_kind:context.timestamp_kind,pc_fit:context.pc_fit,
      service_duration_ms:result.duration_ms, frame_review_status:review?.frame_status || "pending",
      missed_detection_notes:review?.missed_detection_notes, frame_review_notes:review?.frame_notes, review_updated_at:review?.updated_at};
    if (!result.objects.length && !result.markers.length) rows.push({...base, row_kind: "frame_summary"});
    for (const object of result.objects) rows.push({...base, row_kind: "object", object_id: object.id, label: object.label,
      ...globalThis.pcDemo?.csvFields(result,object),
      class_confidence: object.confidence, bbox_xyxy: object.bbox_xyxy, polygon: object.polygon, mask_present: Boolean(object.mask),
      maturity_label: object.maturity?.label, maturity_class_confidence: object.maturity?.confidence, measurements_json: object.measurements,
      instance_review_status:review?.object_reviews?.[object.id] || "pending", human_maturity_correction:review?.object_maturity_corrections?.[object.id] || null});
    for (const marker of result.markers) rows.push({...base, row_kind: "marker_candidate", marker_dictionary: marker.dictionary,
      marker_id_candidate: marker.marker_id_candidate, marker_status: marker.status});
  }
  for (const failure of state.failures) rows.push({source_name: failure.context.source_name, source_kind: failure.context.source_kind,
    sample_index_0based: failure.context.frame_index, approx_timestamp_s: failure.context.timestamp_s, frame_status: "error", row_kind: "frame_error", warnings_or_error: failure.error,...modeFields});
  const csv = "\ufeff" + [columns.map(csvCell).join(","), ...rows.map((row) => columns.map((key) => csvCell(row[key])).join(","))].join("\r\n") + "\r\n";
  downloadBlob(new Blob([csv], {type: "text/csv;charset=utf-8"}), exportName("csv"));
}

// An unreviewed hand-off is distinct from a confirmed replay. It is built only
// from real inference records and the exact bytes submitted to the server.
function canCaptureReplay(session) {
  if (session.mode !== "real" || session.running || !session.results?.length || session.results.length > 60) return false;
  const first = session.results[0]?.response?.adapter;
  if (!first?.version || !/^[a-f0-9]{64}$/.test(first.model_sha256 || "")) return false;
  let hasFruit = false;
  for (const [index, item] of session.results.entries()) {
    const result = item.response, info = result?.adapter, context = result?.context;
    if (!item.inputBlob || !item.inputBlob.size || result?.status !== "ok" || !info?.capabilities?.detection || !info.capabilities.maturity ||
        info.version !== first.version || info.model_sha256 !== first.model_sha256 || context?.frame_index !== index ||
        !/^[a-f0-9]{64}$/.test(context.input_sha256 || "") || !Array.isArray(result.objects) || !Array.isArray(result.markers) || result.markers.length) return false;
    for (const object of result.objects) {
      if (object.label !== "strawberry" || !Array.isArray(object.bbox_xyxy) || !Number.isFinite(object.confidence) ||
          !["immature","semi_ripe","ripe"].includes(object.maturity?.label) || !Number.isFinite(object.maturity?.confidence)) return false;
      hasFruit = true;
    }
  }
  return hasFruit;
}
function blobAsBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取原始推理帧"));
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.readAsDataURL(blob);
  });
}
function replayCaptureEnvelope(sourceName, frames, reviews, capturedAt = new Date().toISOString()) {
  return {schema_version:1, kind:"unreviewed_model_capture", reviewed:false,
    source_name:sourceName, captured_at:capturedAt, frames, review_notes:reviews,
    note:"待团队确认；原始帧与模型响应保持原样。本文件不可直接用于演示回放。"};
}
async function exportReplayCapture() {
  if (!canCaptureReplay(state) || state.replayExporting) return;
  const status = $("export-replay-status");
  // Snapshot this session before awaiting FileReader. The user may select a new source.
  const items = state.results.slice(), sourceName = state.source?.name || items[0].response.context.source_name;
  const reviews = exportedReviews(items);
  const name = `strawberry_replay_PENDING_${new Date().toISOString().replace(/[:.]/g,"-")}.json`;
  state.replayExporting = true;
  if (status) status.textContent = "正在保存原始模型输入与同帧响应…";
  syncButtons();
  try {
    const responseBytes = new Blob([JSON.stringify(items.map(item => item.response))]).size;
    if (responseBytes + items.reduce((sum,item)=>sum+item.inputBlob.size,0) > 63*1024*1024)
      throw new Error("待审核素材接近 64 MiB 归档限制，请减少采样帧数后重新运行。");
    const frames = [];
    for (const item of items) frames.push({image_base64:await blobAsBase64(item.inputBlob), result:item.response});
    const payload = replayCaptureEnvelope(sourceName,frames,reviews);
    downloadBlob(new Blob([JSON.stringify(payload)], {type:"application/json;charset=utf-8"}),name);
    if (status) status.textContent = "已生成待审核素材；须经团队核对后才能用于演示回放。";
  } catch (error) {
    if (status) status.textContent = error.message || "待审核素材导出失败";
  } finally { state.replayExporting = false; syncButtons(); }
}

// Research views project the existing session; they never create an inference
// result, modify a frame, infer fruit identity, or turn reference measurements
// into model estimates. These helpers are also exercised without the DOM.
const dashboardViews = new Set(["analysis", "yield", "prediction"]);
const maturityBuckets = [
  ["immature", "青果", "#7ebc69"], ["semi_ripe", "转色果", "#edac49"],
  ["ripe", "成熟果", "#e76b66"], ["unknown", "未知", "#87958d"],
  ["other", "其他类别", "#b0aa94"], ["missing", "未返回", "#ddd9ce"]
];
const pixelUnits = new Set(["px", "px²", "px2"]);
const physicalUnits = new Set(["mm", "cm", "mm²", "cm²", "mm2", "cm2"]);

function dashboardCapabilities(result, session) {
  return result?.adapter?.capabilities || session?.service?.adapter?.capabilities || {};
}
function dashboardFrameCount(result, kind, fallbackCaps = {}) {
  if (result?.status !== "ok") return null;
  const caps = result.adapter?.capabilities || fallbackCaps;
  const values = kind === "markers" ? result.markers : result.objects;
  const supported = kind === "markers" ? caps.markers === true : caps.detection === true;
  return supported && Array.isArray(values) ? values.length : null;
}
function dashboardMaturity(result, fallbackCaps = {}) {
  const caps = result?.adapter?.capabilities || fallbackCaps;
  const empty = {available: false, total: null, classified: null, missing: null, rows: []};
  if (!caps.maturity || result?.status !== "ok" || !Array.isArray(result.objects)) return empty;
  const counts = Object.fromEntries(maturityBuckets.map(([key]) => [key, 0]));
  for (const object of result.objects) {
    const label = object?.maturity?.label;
    const bucket = typeof label !== "string" || !label ? "missing" :
      ["immature", "semi_ripe", "ripe", "unknown"].includes(label) ? label : "other";
    counts[bucket]++;
  }
  const total = result.objects.length;
  return {available: true, total, classified: total - counts.missing, missing: counts.missing,
    rows: maturityBuckets.map(([key, label, color]) => ({key, label: key==="immature"&&result.adapter?.profile==="pc-sdk-1"?"未成熟":label, color, count: counts[key]}))};
}
// Detection confidence is distinct from maturity probability and marker
// decoding. Report the mean only for finite 0..1 scores actually returned
// by a successful fruit detector, and keep the denominator explicit.
function dashboardDetectionConfidence(result, fallbackCaps = {}) {
  const supported = (result?.adapter?.capabilities || fallbackCaps).detection === true;
  if (!supported || result?.status !== "ok" || !Array.isArray(result.objects))
    return {available:false, mean:null, valid:null, total:null};
  const scores = result.objects.map(object => object?.confidence).filter(score => Number.isFinite(score) && score >= 0 && score <= 1);
  return {available:scores.length>0, mean:scores.length?scores.reduce((sum,score)=>sum+score,0)/scores.length:null,
    valid:scores.length, total:result.objects.length};
}
function dashboardMeasurements(result, fallbackCaps = {}) {
  const caps = result?.adapter?.capabilities || fallbackCaps;
  const projection = {physical: [], pixel: [], physicalObjects: 0, pixelObjects: 0};
  if (result?.status !== "ok" || !Array.isArray(result.objects)) return projection;
  result.objects.forEach((object, index) => {
    let hasPhysical = false, hasPixel = false;
    for (const measurement of Array.isArray(object?.measurements) ? object.measurements : []) {
      if (!measurement || !Number.isFinite(measurement.value) || measurement.value < 0) continue;
      const row = {...measurement, objectId: object.id || `帧内实例 ${index + 1}`};
      if (caps.pixel_size === true && pixelUnits.has(measurement.unit)) {
        projection.pixel.push(row); hasPixel = true;
      }
      if (caps.physical_size === true && physicalUnits.has(measurement.unit) && measurement.method && measurement.calibration_reference) {
        projection.physical.push(row); hasPhysical = true;
      }
    }
    projection.physicalObjects += Number(hasPhysical); projection.pixelObjects += Number(hasPixel);
  });
  return projection;
}
function dashboardSeries(session, allowMarkers = false) {
  const fallback = session?.service?.adapter?.capabilities || {};
  const byIndex = new Map();
  for (const [index, item] of (session?.results || []).entries()) {
    const result = item.response;
    if (!result) continue;
    const context = result.context || {};
    const frameIndex = Number.isInteger(context.frame_index) ? context.frame_index : index;
    byIndex.set(frameIndex, {index: frameIndex, time: Number.isFinite(context.timestamp_s) ? context.timestamp_s : null,
      fruit: dashboardFrameCount(result, "fruit", fallback), markers: dashboardFrameCount(result, "markers", fallback)});
  }
  for (const failure of session?.failures || []) {
    const context = failure.context || {};
    if (Number.isInteger(context.frame_index) && !byIndex.has(context.frame_index))
      byIndex.set(context.frame_index, {index: context.frame_index,
        time: Number.isFinite(context.timestamp_s) ? context.timestamp_s : null, fruit: null, markers: null});
  }
  const entries = [...byIndex.values()].sort((a, b) => a.index - b.index);
  const hasFruit = entries.some((entry) => entry.fruit !== null);
  const hasMarkers = entries.some((entry) => entry.markers !== null);
  const kind = hasFruit ? "fruit" : allowMarkers && hasMarkers ? "markers" : null;
  return {kind, points: kind ? entries.map((entry) => ({index: entry.index, time: entry.time, value: entry[kind]})) : [],
    availableFrames: kind ? entries.filter((entry) => entry[kind] !== null).length : 0,
    returnedFrames: (session?.results || []).length};
}
function dashboardReferenceSummary(reference) {
  if (reference?.available !== true || !Array.isArray(reference.records)) return {available: false, records: [], weights: [], count: null, dimensionRecords: null, withMarker: null, positionOnly: null, confirmedLinks: null, minWeight: null, maxWeight: null};
  const records = reference.records.filter((record) => record && typeof record === "object" && !Array.isArray(record));
  const weights = records.filter((record) => Number.isFinite(record.weight_g) && record.weight_g >= 0)
    .map((record) => ({id: typeof record.measurement_id === "string" ? record.measurement_id : "实测记录", value: record.weight_g}));
  const declared = reference.summary || {};
  const integerOrNull = (value) => Number.isInteger(value) && value >= 0 && value <= records.length ? value : null;
  return {available: true, records, weights, count: records.length,
    dimensionRecords: records.filter((record) => (Number.isFinite(record.dimension_1_cm) && record.dimension_1_cm >= 0) || (Number.isFinite(record.dimension_2_cm) && record.dimension_2_cm >= 0)).length,
    withMarker: integerOrNull(declared.with_marker_candidate), positionOnly: integerOrNull(declared.position_only),
    confirmedLinks: integerOrNull(declared.confirmed_links),
    minWeight: weights.length ? Math.min(...weights.map((item) => item.value)) : null,
    maxWeight: weights.length ? Math.max(...weights.map((item) => item.value)) : null};
}
function dashboardSnapshot(session, reference = null) {
  const result = session.selected >= 0 ? session.results[session.selected]?.response || null : null;
  const caps = dashboardCapabilities(result, session);
  const serviceCaps = session.service?.adapter?.capabilities || {};
  const count = dashboardFrameCount(result, "fruit", caps);
  const maturity = dashboardMaturity(result, caps);
  const detectionConfidence = dashboardDetectionConfidence(result, caps);
  const measurements = dashboardMeasurements(result, caps);
  const referenceSummary = dashboardReferenceSummary(reference);
  const series = dashboardSeries(session, true), yieldSeries = dashboardSeries(session, false);
  const unmeasured = (cap) => !session.service ? session.serviceError ? "未连接" : "待连接" : !cap ? "未接入" : result || session.failures.length || session.stopRequested ? "未提供" : "待分析";
  const countReading = count !== null ? {value: String(count), note: "只计本帧可见实例，不跨帧去重", numeric: true} :
    {value: unmeasured(caps.detection), note: !session.service ? "等待推理服务" : !caps.detection ? "草莓检测未接入；码牌不是果实" : result ? "当前帧未返回可用检测" : "等待草莓模型结果"};
  const maturityReading = maturity.available && maturity.total > 0 ?
    {value: `${maturity.classified}/${maturity.total}`, note: `本帧返回类别；${maturity.missing} 个未返回`, numeric: true} :
    {value: maturity.available ? "—" : unmeasured(caps.maturity), note: maturity.available ? "本帧没有果实对象" : "仅采用模型真实类别"};
  let sizeReading;
  if (measurements.physicalObjects) sizeReading = {value: `${measurements.physicalObjects} 个`, note: "本帧已有物理量测，保留方法与单位", numeric: true};
  else if (referenceSummary.dimensionRecords > 0) sizeReading = {value: "实测参考", note: `${caps.physical_size ? "本帧未返回物理量测" : "模型物理尺寸未接入"}；记录尺寸方向待核对`};
  else if (measurements.pixelObjects) sizeReading = {value: "像素几何", note: `${measurements.pixelObjects} 个对象返回像素量测；无实物尺寸`};
  else sizeReading = {value: unmeasured(caps.physical_size), note: caps.pixel_size ? "像素几何见表型评估；暂无物理量测" : "待标定或尺寸估计模型"};
  const status = session.mode === "demo" ? session.sourceLoading ? "读取已核对档案" : "已确认历史结果回放" : !session.service ? session.serviceError ? "服务未连接" : "连接服务中" :
    session.sourceLoading ? "素材载入中" : session.running ? session.stopRequested ? "正在取消" : "正在观察" :
    !session.source ? "等待影像" : !session.ready ? "影像未就绪" : session.failures.length ? "本次观察中止" :
    session.stopRequested ? "观察已取消" : session.results.length ? session.results.some((item) => item.response?.status === "unavailable") ? "预览/分析已完成" : series.kind === "markers" ? "码牌观察完成" : "观测完成" : "影像已就绪";
  const frames = session.results.length;
  const okFrames = session.results.filter((item) => item.response?.status === "ok").length;
  return {result, caps, serviceCaps, count, maturity, detectionConfidence, measurements, reference: referenceSummary,
    countReading, maturityReading, sizeReading, status,
    source: session.source?.name || "尚未载入影像",
    service: session.mode === "demo" ? `历史档案 · ${session.archive?.provenance?.model_version || "经确认"}` : session.service?.adapter ? `${session.service.adapter.name || "推理服务"}${session.service.adapter.ready === false ? " · 待验证" : ""}` : session.serviceError ? "服务未连接" : "正在连接",
    frames: frames ? `已返回 ${frames} 帧${okFrames !== frames ? `（${okFrames} 帧可用）` : ""}${session.failures.length ? ` · ${session.failures.length} 帧失败` : ""}` : session.running ? "本次采样进行中" : session.failures.length ? "未返回可用画面" : "尚未采样",
    series, yieldSeries};
}

let dashboardActive = false, dashboardQueued = false, dashboardCurrent = "analysis";
let dashboardReference = null, dashboardReferenceLoading = true;
let dashboardRenderedReference, dashboardRenderedReferenceLoading;
const dashboardRenderSignatures = new Map();
function dashboardElement(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
function dashboardText(id, value) {
  const node = $(id), textValue = String(value ?? "");
  if (node && node.textContent !== textValue) node.textContent = textValue;
}
function dashboardChanged(id, projection) {
  const signature = JSON.stringify(projection);
  if (dashboardRenderSignatures.get(id) === signature) return false;
  dashboardRenderSignatures.set(id, signature); return true;
}
function dashboardEmpty(container, title, note) {
  if (!container) return;
  const empty = dashboardElement("div", "dashboard-empty chart-empty");
  empty.append(dashboardElement("strong", "dashboard-empty-title", title));
  if (note) empty.append(dashboardElement("p", "dashboard-empty-note", note));
  container.replaceChildren(empty);
}
function dashboardSVG(tag, attributes = {}, value) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, val] of Object.entries(attributes)) element.setAttribute(key, String(val));
  if (value !== undefined) element.textContent = value;
  return element;
}
function dashboardChart(title, description, viewBox, className = "") {
  const svg = dashboardSVG("svg", {viewBox, role: "img", "aria-label": title, class: `research-chart dashboard-chart ${className}`.trim()});
  svg.append(dashboardSVG("title", {}, title), dashboardSVG("desc", {}, description));
  return svg;
}
function dashboardNumber(value, digits = 2) {
  return Number.isFinite(value) ? value.toLocaleString("zh-CN", {maximumFractionDigits: digits}) : "—";
}
// The source has not confirmed a sugar unit; retain the recorded number or
// note verbatim and never convert it to a concentration/estimate.
function dashboardSugarValue(record) {
  if (Number.isFinite(record?.sugar_value)) return String(record.sugar_value);
  return record?.sugar_value == null && typeof record?.sugar_note === "string" && record.sugar_note.trim() ? record.sugar_note : "—";
}
function seriesPointLabel(point, series) {
  if (point.time !== null) return `约 ${observationTime(point.time)}`;
  return series.points.length === 1 ? "单张图像" : `第 ${point.index + 1} 帧`;
}
function renderSeries(containerId, captionId, series, yieldOnly = false) {
  const container = $(containerId);
  if (!container || !dashboardChanged(containerId, series)) return;
  if (!series.kind) {
    dashboardText(captionId, yieldOnly ? "仅使用草莓检测结果，不以码牌候选替代产量" : "连接模型并观察实际影像后显示");
    dashboardEmpty(container, yieldOnly ? "暂无本帧果实统计" : "等待实际观测数据", yieldOnly ? "需要支持草莓检测的模型；不生成模拟产量或趋势。" : "没有可用结果时不绘制曲线。");
    return;
  }
  const isMarkers = series.kind === "markers";
  const name = isMarkers ? "逐帧码牌候选" : "逐帧可见果实实例";
  const count = series.availableFrames;
  const label = isMarkers ? "码牌候选仅待核验，不能确认果实身份。" : "单帧独立计数；不同帧可能重复同一果实，不是产量。";
  dashboardText(captionId, `${name} · ${count} 个可用画面；${label}`);
  const width = 480, height = 162, left = 38, right = 16, top = 16, bottom = 40;
  const x2 = width - right, y2 = height - bottom;
  const values = series.points.filter((point) => point.value !== null);
  const maxValue = Math.max(...values.map((point) => point.value), 1);
  const upper = maxValue <= 4 ? maxValue : Math.ceil(maxValue / 3) * 3;
  const ticks = [...new Set([0, Math.round(upper / 2), upper])];
  const allTimed = series.points.every((point) => point.time !== null);
  const xValue = (point) => allTimed ? point.time : point.index;
  const xmin = Math.min(...series.points.map(xValue)), xmax = Math.max(...series.points.map(xValue));
  const x = (point) => xmin === xmax ? (left + x2) / 2 : left + (xValue(point) - xmin) / (xmax - xmin) * (x2 - left);
  const y = (value) => y2 - value / upper * (y2 - top);
  const svg = dashboardChart(name, `${label} ${series.points.map((point) => `${seriesPointLabel(point, series)} ${point.value === null ? "未提供" : point.value}`).join("；")}`, `0 0 ${width} ${height}`, "trend-chart");
  svg.setAttribute("data-series-kind", series.kind);
  for (const tick of ticks) {
    svg.append(dashboardSVG("line", {x1: left, x2, y1: y(tick), y2: y(tick), class: "chart-grid", stroke: "#cecfc0", "stroke-width": 0.8, "stroke-dasharray": "3 4"}));
    svg.append(dashboardSVG("text", {x: left - 8, y: y(tick) + 3, "text-anchor": "end", class: "chart-tick", fill: "#405345", "font-size": 12}, tick));
  }
  svg.append(dashboardSVG("line", {x1: left, x2, y1: y2, y2, class: "chart-axis", stroke: "#7f8b72", "stroke-width": 1}));
  const color = isMarkers ? "#a77a49" : "#537a4d";
  let segment = [], previous = null;
  const flush = () => {
    if (segment.length > 1) svg.append(dashboardSVG("polyline", {points: segment.map((point) => `${x(point)},${y(point.value)}`).join(" "), class: "chart-line chart-path", fill: "none", stroke: color, "stroke-width": 2.5, "stroke-linecap": "round", "stroke-linejoin": "round"}));
    segment = [];
  };
  for (const point of series.points) {
    if (point.value === null || previous !== null && point.index !== previous + 1) flush();
    if (point.value !== null) segment.push(point);
    previous = point.index;
  }
  flush();
  for (const point of values) {
    const dot = dashboardSVG("circle", {cx: x(point), cy: y(point.value), r: series.points.length > 15 ? 2.7 : 4.4, class: "chart-dot chart-point", fill: color, stroke: "#fffdf7", "stroke-width": 1.6});
    dot.append(dashboardSVG("title", {}, `${seriesPointLabel(point, series)}：${point.value}`)); svg.append(dot);
  }
  const indexes = new Set([0, Math.round((series.points.length - 1) / 2), series.points.length - 1]);
  for (const index of indexes) {
    const p = series.points[index];
    svg.append(dashboardSVG("text", {x: x(p), y: y2 + 18, class: "chart-label", "font-size": 11, fill: "#405345", "text-anchor": "middle"}, seriesPointLabel(p, series)));
  }
  svg.append(dashboardSVG("text", {x: (left + x2) / 2, y: height - 2, class: "chart-label", "font-size": 10, fill: "#59675b", "text-anchor": "middle"}, allTimed ? "视频近似取帧时间" : series.points.length === 1 ? "当前影像" : "抽样序号"));
  container.replaceChildren(svg);
}
function renderMaturityDashboard(maturity) {
  const container = $("dash-maturity-chart");
  if (!container || !dashboardChanged("dash-maturity-chart", maturity)) return;
  if (!maturity.available || maturity.total === 0) {
    dashboardText("dash-maturity-detail", maturity.available ? "本帧无果实对象" : "等待真实成熟度类别");
    dashboardEmpty(container, maturity.available ? "本帧无果实对象" : "成熟度待分析", "不以参考类别示意替代模型分类。");
    return;
  }
  const description = maturity.rows.map((row) => `${row.label} ${row.count}`).join("；");
  const svg = dashboardChart("当前帧成熟类别构成", `${description}。未返回类别单列，不用插值补齐。`, "0 0 144 144", "maturity-chart");
  const r = 48, circumference = Math.PI * 2 * r;
  svg.append(dashboardSVG("circle", {cx: 72, cy: 72, r, fill: "none", stroke: "#e5e1d5", "stroke-width": 17, class: "maturity-ring-track"}));
  let offset = 0;
  const legend = dashboardElement("div", "maturity-legend");
  for (const row of maturity.rows) {
    if (!row.count) continue;
    const length = circumference * row.count / maturity.total;
    const ring = dashboardSVG("circle", {cx: 72, cy: 72, r, fill: "none", stroke: row.color, "stroke-width": 17,
      "stroke-dasharray": `${length} ${Math.max(0, circumference - length)}`, "stroke-dashoffset": -offset, transform: "rotate(-90 72 72)", class: "maturity-ring", "data-category": row.key});
    ring.append(dashboardSVG("title", {}, `${row.label} ${row.count}`)); svg.append(ring); offset += length;
    const legendRow = dashboardElement("div", "maturity-legend-row");
    legendRow.setAttribute("data-category", row.key);
    const label = dashboardElement("span", "maturity-legend-label");
    const dot = dashboardSVG("svg", {viewBox: "0 0 12 12", width: 12, height: 12, "aria-hidden": "true", class: "maturity-legend-dot", "data-category": row.key});
    dot.append(dashboardSVG("circle", {cx: 6, cy: 6, r: 4.4, fill: row.color}));
    label.append(dot, document.createTextNode(row.label));
    legendRow.append(label, dashboardElement("strong", "maturity-legend-value", `${row.count}`)); legend.append(legendRow);
  }
  svg.append(dashboardSVG("text", {x: 72, y: 70, "text-anchor": "middle", class: "maturity-total", fill: "#183323", "font-size": 27}, maturity.total));
  svg.append(dashboardSVG("text", {x: 72, y: 89, "text-anchor": "middle", class: "chart-label", fill: "#405345", "font-size": 10}, "本帧对象"));
  container.replaceChildren(svg, legend);
  dashboardText("dash-maturity-detail", `已返回类别 ${maturity.classified}/${maturity.total}；未分类 ${maturity.missing} 个`);
}
function dashboardDataRow(label, value, note = "") {
  const row = dashboardElement("div", "dashboard-data-row");
  const title = dashboardElement("span", "dashboard-data-label", label);
  const result = dashboardElement("div", "dashboard-data-value", value);
  if (note) result.append(dashboardElement("small", "dashboard-data-note", note));
  row.append(title, result); return row;
}
function recognitionStats(snapshot) {
  const hasCount = Number.isInteger(snapshot.count) && snapshot.count >= 0;
  const hasStages = hasCount && snapshot.maturity?.available === true && snapshot.maturity.total === snapshot.count;
  const keys = ["immature", "semi_ripe", "ripe"];
  const byKey = Object.fromEntries((snapshot.maturity?.rows || []).map((row) => [row.key, row.count]));
  const categories = keys.map((key) => ({key, label: maturityNames[key], count: hasStages ? byKey[key] || 0 : null}));
  const other = hasStages ? ["unknown", "other", "missing"].reduce((sum, key) => sum + (byKey[key] || 0), 0) : null;
  categories.push({key: "other", label: "未确认类别", count: other});
  return {total: hasCount ? snapshot.count : null, hasStages,
    categories: categories.map((row) => ({...row, fraction: hasStages && snapshot.count > 0 ? row.count / snapshot.count : null}))};
}
function renderRecognitionStats(snapshot) {
  const stats = recognitionStats(snapshot);
  if(state.service?.adapter?.profile==="pc-sdk-1"&&state.mode==="real")stats.categories[0].label="未成熟";
  const pendingCount=snapshot.countReading?.value || "待观测";
  dashboardText("stats-total", stats.total === null ? pendingCount : stats.total);
  $("stats-total")?.setAttribute("data-unavailable",String(stats.total===null));
  // The total is primary typography; the separate horizontal bar supplies
  // proportions without implying a distribution when data are unavailable.
  const totalGroup = $("stats-total")?.parentElement;
  if (totalGroup) totalGroup.setAttribute("data-unavailable",String(stats.total===null));
  const confidence = snapshot.detectionConfidence || dashboardDetectionConfidence(snapshot.result, snapshot.caps);
  dashboardText("stats-mean-confidence",confidence.available ? `${(confidence.mean*100).toFixed(1)}%` : "未提供");
  $("stats-mean-confidence")?.setAttribute("data-unavailable",String(!confidence.available));
  dashboardText("stats-confidence-basis",confidence.available ? `本帧检测分数 ${confidence.valid}/${confidence.total} 个${state.mode==="demo"?" · 已确认回放":""}` :
    confidence.total === 0 ? "本帧无果实" : confidence.total !== null ? `本帧 ${confidence.total} 个果实 · 无有效检测分数` : "待检测结果 · 不使用成熟度或码牌分数");
  for (const [index, id] of ["stats-green", "stats-turning", "stats-ripe", "stats-other"].entries()) {
    const row = stats.categories[index];
    const pendingStage=!snapshot.caps.maturity ? "未接入" : snapshot.result?.status === "ok" ? "未返回" : "待识别";
    dashboardText(id, row.count === null ? pendingStage : row.count);
    const element = $(id);
    if (element) {
      element.setAttribute("data-unavailable",String(row.count===null));
      element.title = row.fraction !== null ? `${row.label}占本帧 ${(row.fraction * 100).toFixed(1)}%` : "暂无类别占比";
    }
  }
  dashboardText("stats-note", stats.total === null ? snapshot.countReading.note :
    state.mode === "demo" ? "已确认档案单帧结果 · 非本次推理" :
    ui["result-canvas"].hidden && state.selected >= 0 ? "统计对应已选采样帧，不随原片播放" :
    !stats.hasStages ? "成熟度未提供；仅本帧检测" : stats.total === 0 ? "本帧未检测到果实" : "独立帧计数，不跨帧累加");
  const container = $("stats-distribution");
  if (!container || !dashboardChanged("stats-distribution", stats)) return;
  const track = dashboardElement("div", "distribution-track recognition-distribution-track");
  track.setAttribute("aria-hidden", "true");
  const fractions = dashboardElement("div", "recognition-distribution-labels");
  if (stats.hasStages && stats.total > 0) {
    for (const row of stats.categories) {
      if (row.count > 0) {
        const segment = dashboardElement("span", `recognition-distribution-segment ${row.key}`);
        segment.style.flexBasis = `${row.fraction * 100}%`;
        segment.style.backgroundColor = maturityStyles[row.key]?.color || "#87958d";
        track.append(segment);
      }
      if (row.key === "other" && !row.count) continue;
      const label = dashboardElement("span", "recognition-distribution-label", `${row.label} ${(row.fraction * 100).toFixed(1)}%`);
      label.setAttribute("data-category", row.key); fractions.append(label);
    }
  } else fractions.append(dashboardElement("small", "dashboard-mini-note", stats.total===0&&stats.hasStages?"本帧未检出果实，不计算类别占比":"等待成熟度类别结果"));
  container.setAttribute("data-unavailable",String(!(stats.hasStages&&stats.total>0)));
  container.replaceChildren(...(stats.hasStages&&stats.total>0?[track,fractions]:[fractions]));
}
function renderPhenotype(snapshot) {
  const measurements = snapshot.measurements;
  const container = $("phenotype-measurements");
  const reading = (capability, count) => !capability ? "未接入" : snapshot.result?.status !== "ok" ? "未提供" : count ? `${count} 个对象` : "未返回量测";
  dashboardText("phenotype-summary", snapshot.result ? `当前已选画面 · 物理量测 ${reading(snapshot.caps.physical_size, measurements.physicalObjects)} · 像素量测 ${reading(snapshot.caps.pixel_size, measurements.pixelObjects)}（不同单位不可混算）` : "尚无已选果实观测画面");
  if (!container) return;
  if (!measurements.physical.length && !measurements.pixel.length) {
    dashboardEmpty(container, "暂无模型量测输出", "需启用像素几何或经标定的物理尺寸能力；不以码牌候选或实测表代替模型结果。 ");
    return;
  }
  const list = dashboardElement("div", "dashboard-data-list");
  const rows = [...measurements.physical.map((m) => ({...m, group: "物理量测"})), ...measurements.pixel.map((m) => ({...m, group: "像素几何"}))];
  for (const m of rows.slice(0, 60)) {
    const name = m.name === "mask_area" ? "掩膜像素面积" : m.name || "量测字段";
    list.append(dashboardDataRow(`${m.group} · ${m.objectId}`, `${name} ${dashboardNumber(m.value, 3)} ${m.unit}`,
      `${m.method || ""}${m.calibration_reference ? ` · 标定/估计依据：${m.calibration_reference}` : " · 非物理尺寸"}`));
  }
  if (rows.length > 60) list.append(dashboardElement("p", "dashboard-data-note", `仅展示前 60 项（共 ${rows.length} 项真实量测），完整明细请打开影像分析或导出 JSON。`));
  container.replaceChildren(list);
}
function referenceText(summary) {
  if (!summary.available) return dashboardReferenceLoading ? "正在读取企业实测记录…" : "未取得企业实测参考；不可用不是零条实测。";
  const parts = [`${summary.count} 条企业实测参考`];
  if (summary.withMarker !== null) parts.push(`${summary.withMarker} 条有码牌候选`);
  if (summary.positionOnly !== null) parts.push(`${summary.positionOnly} 条仅位置`);
  if (summary.confirmedLinks !== null) parts.push(`已核对单果关联 ${summary.confirmedLinks} 条`);
  return `${parts.join(" · ")}。待核对，非模型预测；尺寸方向定义待确认。`;
}
// The reference instrument displays recorded centimetres/grams exactly as
// provided. The two unnamed measurement directions are not assigned to a
// longitudinal or transverse fruit axis, nor linked to detection IDs.
function referenceSampleStats(records, field) {
  const points = (Array.isArray(records) ? records : []).filter(record => Number.isFinite(record?.[field]) && record[field] >= 0)
    .map(record => ({id: typeof record.measurement_id === "string" ? record.measurement_id : "实测记录", value: record[field]}));
  return {points, count: points.length, minimum: points.length ? Math.min(...points.map(point => point.value)) : null,
    maximum: points.length ? Math.max(...points.map(point => point.value)) : null};
}
function referenceAxis(values) {
  const actual = values.filter(value => Number.isFinite(value) && value >= 0);
  if (!actual.length) return null;
  const min = Math.min(...actual), max = Math.max(...actual);
  const interval = Math.max(max - min, Math.max(max, 1) * .08) / 5;
  const exponent = Math.pow(10, Math.floor(Math.log10(interval)));
  const step = ([1,2,2.5,5,10].find(n => n * exponent >= interval) || 10) * exponent;
  let low = Math.max(0, Math.floor(min / step) * step), high = Math.ceil(max / step) * step;
  // Leave a measurement half-step at either end when it falls directly
  // on the tick. This also handles identical-valued samples.
  if (min - low < step * .1) low = Math.max(0, low - step);
  if (high - max < step * .1) high += step;
  const ticks = [];
  for (let i=0; i<32 && low+i*step <= high+step*1e-8; i++) ticks.push(Number((low+i*step).toPrecision(12)));
  return {low,high,ticks};
}
function referenceStack(points, x, gap = 15) {
  const lanes = [];
  return [...points].sort((a,b)=>a.value-b.value).map(point => {
    const position = x(point.value);
    let lane = lanes.findIndex(previous => position - previous >= gap);
    if (lane < 0) lane = lanes.length;
    lanes[lane] = position;
    return {...point,position,lane};
  });
}
// Only an explicit original maturity label/note is allowed into a maturity
// bucket. In particular, size, weight, marker and row order cannot imply a
// fruit's growth stage. The current reference has one literal “青果” note.
function referenceMaturity(record) {
  const labels = {immature:"青果",semi_ripe:"转色果",ripe:"成熟果","青果":"青果","转色果":"转色果","成熟果":"成熟果"};
  const raw = typeof record?.maturity_label === "string" ? record.maturity_label.trim() : "";
  const note = typeof record?.sugar_note === "string" ? record.sugar_note.trim() : "";
  const label = Object.hasOwn(labels,raw) ? labels[raw] : Object.hasOwn(labels,note) ? labels[note] : null;
  return label ? {label,source:Object.hasOwn(labels,raw)?"实测类别原值":"原表备注",group:label==="青果"?"immature":label==="转色果"?"semi_ripe":"ripe"} : {label:"未分类",source:"无明确成熟度",group:"unknown"};
}
function referenceRecordLink(record) {
  // The established endpoint currently exposes no verified per-record fruit
  // ID. A marker candidate or global confirmed-link count is not a substitute.
  const valid = value => typeof value === "string" && value.trim() && !/^(unknown|null|none|n\/a|—|-|待核对|待确认|未知|无)$/i.test(value.trim());
  if (record?.review_status === "已确认" && record?.association_confirmed === true && valid(record?.fruit_id)) return `已关联 · ${record.fruit_id}`;
  return record?.review_status === "已确认" ? "单果关联明细未提供" : "未关联";
}
function referenceRecordDetail(point, record = null, direction = null) {
  const measurement = value => Number.isFinite(value) && value >= 0 ? dashboardNumber(value,4) : "未记录";
  const stage = referenceMaturity(record);
  const id = record?.measurement_id || point.id;
  const fields = [`${id}`, direction ? `方向 ${direction} · ${measurement(point.value)} cm` : `果重 ${measurement(point.value)} g`];
  if (record) fields.push(`尺寸：方向1 ${measurement(record.dimension_1_cm)} cm / 方向2 ${measurement(record.dimension_2_cm)} cm（方向含义待确认）`, ...(direction ? [`果重 ${measurement(record.weight_g)} g`] : []));
  else fields.push("尺寸方向未记录");
  fields.push(`${stage.label}${stage.group === "unknown" ? "" : `（${stage.source}）`}`,`视频单果：${referenceRecordLink(record)}`,`实测${record?.review_status === "已确认" ? "已确认" : "待核"}`);
  return fields.join(" · ");
}
function referenceHistogram(dimensions, records = []) {
  const axis=referenceAxis(dimensions.flatMap(row=>row.points.map(point=>point.value)));
  if (!axis || axis.ticks.length < 2) return null;
  const lookup=new Map(records.map(record=>[record.measurement_id,record]));
  const bins=axis.ticks.slice(0,-1).map((low,i)=>({low,high:axis.ticks[i+1],directions:dimensions.map(()=>[])}));
  const order=["unknown","immature","semi_ripe","ripe"];
  for (const [direction,row] of dimensions.entries()) for (const point of row.points) {
    const index=bins.findIndex((bin,i)=>point.value>=bin.low-1e-10 && (i===bins.length-1 ? point.value<=bin.high+1e-10 : point.value<bin.high-1e-10));
    if (index<0) continue;
    const record=lookup.get(point.id)||null;
    bins[index].directions[direction].push({...point,record,maturity:referenceMaturity(record)});
  }
  for (const bin of bins) for (const samples of bin.directions) samples.sort((a,b)=>order.indexOf(a.maturity.group)-order.indexOf(b.maturity.group)||a.value-b.value);
  const total=bins.reduce((sum,bin)=>sum+bin.directions.reduce((n,samples)=>n+samples.length,0),0);
  const maxCount=Math.max(1,...bins.flatMap(bin=>bin.directions.map(points=>points.length)));
  return {axis,bins,total,maxCount};
}
function setReferenceChartDetail(id, value) { dashboardText(id,value); }
const referencePointSelections = new Map(), referenceChartPoints = new Map();
let referenceSelectedId = null;
function referenceSampleReadout(record, point = null) {
  const measurement=(value,unit)=>Number.isFinite(value)&&value>=0?`${dashboardNumber(value,4)} ${unit}`:"未记录";
  const stage=referenceMaturity(record);
  return {id:record?.measurement_id||point?.id||"等待选择",
    d1:measurement(record?.dimension_1_cm,"cm"),d2:measurement(record?.dimension_2_cm,"cm"),
    weight:measurement(record?.weight_g??point?.weight,"g"),maturity:stage.label+(stage.group==="unknown"?"":` · ${stage.source}`),
    link:record||point?referenceRecordLink(record):"待选择",status:record?.review_status||"待核对",
    note:record?.measured_at||"实测日期未提供"};
}
function showReferenceSample(record, point, selected=false) {
  const values=referenceSampleReadout(record,point);
  for(const [key,value] of Object.entries(values))dashboardText(`reference-selected-${key}`,value);
  dashboardText("reference-selected-state",selected?"已固定实测样本":record?"档案首条 · 点击图表固定":"请选择图表中的实测样本");
}
function bindReferencePoint(node, detailId, detail, point, record = null, direction = null) {
  node.setAttribute("tabindex","0"); node.setAttribute("role","button"); node.setAttribute("aria-label",detail);
  node.setAttribute("aria-pressed","false");
  node.append(dashboardSVG("title",{},detail));
  if(!referenceChartPoints.has(detailId))referenceChartPoints.set(detailId,[]);
  referenceChartPoints.get(detailId).push({node,id:point?.id,record,direction,detail});
  if(point?.id&&point.id===referenceSelectedId)node.setAttribute("data-related","true");
  const show=()=>setReferenceChartDetail(detailId,detail);
  const select=()=>{
    referenceSelectedId=point?.id||null;
    for(const [target,candidates] of referenceChartPoints){
      const matched=candidates.filter(candidate=>referenceSelectedId&&candidate.id===referenceSelectedId);
      for(const candidate of candidates){
        candidate.node.setAttribute("data-related",String(matched.includes(candidate)));
        candidate.node.setAttribute("aria-pressed",String(candidate.node===node));
      }
      const pinned=target===detailId?{node,detail}:matched[0];
      if(pinned){referencePointSelections.set(target,pinned);setReferenceChartDetail(target,pinned.detail);}
      else {referencePointSelections.delete(target);setReferenceChartDetail(target,"该实测样本在本图无有效数值。悬停可查看其他样本。");}
    }
    // This is a shared enterprise measurement record, not a persistent video
    // Fruit ID. Both charts highlight only marks with the same archival ID.
    showReferenceSample(record,{id:point?.id,weight:direction?null:point?.value},true);
    show();
  };
  const restore=()=>{const selected=referencePointSelections.get(detailId); if(selected)setReferenceChartDetail(detailId,selected.detail);};
  for (const event of ["mouseenter","focus"]) node.addEventListener(event,show);
  for (const event of ["mouseleave","blur"]) node.addEventListener(event,restore);
  node.addEventListener("click",select);
  node.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();select();}});
}
function renderReferenceSize(container, dimensions, records = []) {
  if (!container) return;
  referencePointSelections.delete("reference-size-detail");
  referenceChartPoints.delete("reference-size-detail");
  const histogram=referenceHistogram(dimensions,records);
  if (!histogram) { dashboardEmpty(container, dashboardReferenceLoading ? "正在读取实测参考" : "暂无可用实测尺寸", "不从果实像素或码牌候选推算尺寸。"); setReferenceChartDetail("reference-size-detail","暂无样本可查看。"); return; }
  const {axis,bins,maxCount}=histogram,width=650,height=232,start=42,end=width-20,top=58,base=195;
  const x=value=>start+(value-axis.low)/(axis.high-axis.low)*(end-start);
  const step=Math.max(1,Math.ceil(maxCount/5)),upper=Math.ceil(maxCount/step)*step,y=count=>base-(count/upper)*(base-top);
  const svg=dashboardChart("企业单果厘米尺寸频数分布", `方向定义待核，纵轴为样本频数，非模型尺寸估算；左柱方向 1、右柱方向 2，成熟度仅采用明确原值或原表备注，未分类不猜测。${dimensions.map((row,i)=>`方向 ${i+1}：${row.count} 条实测`).join("；")}`,`0 0 ${width} ${height}`,"reference-size-chart histogram-chart");
  // An interactive SVG group, rather than img, exposes focusable chart units.
  svg.setAttribute("role","group");
  svg.append(dashboardSVG("text",{x:4,y:13,class:"chart-label","font-size":12},"频数（条）"),dashboardSVG("text",{x:width-10,y:13,"text-anchor":"end",class:"chart-label","font-size":12},"左柱实色：方向1 · 右柱斜纹：方向2"));
  const stageStyles={unknown:{color:"var(--chart-unknown, #97a397)",label:"未分类"},immature:{color:"#79a74c",label:"青果"},semi_ripe:{color:"#ca9b4a",label:"转色果"},ripe:{color:"#ce6262",label:"成熟果"}};
  const defs=dashboardSVG("defs");
  for(const [group,style] of Object.entries(stageStyles)){
    const pattern=dashboardSVG("pattern",{id:`ref-hist-d2-${group}`,patternUnits:"userSpaceOnUse",width:7,height:7});
    pattern.append(dashboardSVG("rect",{width:7,height:7,fill:style.color}),dashboardSVG("path",{d:"M-2 2L2-2M0 7L7 0M5 9L9 5",stroke:"var(--reference-hatch, #fffdf7)","stroke-width":1.3,"stroke-opacity":.85}));
    defs.append(pattern);
  }
  svg.append(defs);
  const present=new Set(bins.flatMap(bin=>bin.directions.flatMap(points=>points.map(point=>point.maturity.group))));
  let lx=start;
  for (const [group,style] of Object.entries(stageStyles)) if(present.has(group)) {
    const count=bins.reduce((n,bin)=>n+bin.directions.reduce((m,points)=>m+points.filter(p=>p.maturity.group===group).length,0),0);
    const label=`${style.label}${group==="unknown"?"":"（原值/备注）"} ${count}`;
    svg.append(dashboardSVG("rect",{x:lx,y:23,width:9,height:9,rx:1,fill:style.color}),dashboardSVG("text",{x:lx+13,y:32,class:"chart-label","font-size":10},label));
    lx+=group==="unknown"?87:118;
  }
  for(let count=0;count<=upper;count+=step){
    const yy=y(count);
    svg.append(dashboardSVG("line",{x1:start,x2:end,y1:yy,y2:yy,class:"chart-grid","stroke-width":.8,"stroke-dasharray":"2 4",stroke:"#a5ad9b"}),dashboardSVG("text",{x:start-8,y:yy+4,"text-anchor":"end",class:"chart-label","font-size":11},count));
  }
  for (const tick of axis.ticks) {
    const xx=x(tick);
    svg.append(dashboardSVG("text",{x:xx,y:base+17,"text-anchor":"middle",class:"chart-label","font-size":11},dashboardNumber(tick,3)));
  }
  for (const bin of bins) {
    const span=x(bin.high)-x(bin.low),barWidth=Math.min(span*.36,44),center=x((bin.low+bin.high)/2);
    for(const [direction,samples] of bin.directions.entries()) {
      const bx=center+(direction===0?-barWidth-2:2);
      for(const [index,point] of samples.entries()) {
        const topY=y(index+1),unit=y(index)-topY;
        const fill=direction===0?stageStyles[point.maturity.group].color:`url(#ref-hist-d2-${point.maturity.group})`;
        const bar=dashboardSVG("rect",{x:bx,y:topY,width:barWidth,height:unit,fill,stroke:"var(--chart-point-stroke, #fffdf7)","stroke-width":.7,class:"histogram-bar","data-direction":direction+1,"data-maturity":point.maturity.group,"data-measurement-id":point.id});
        bindReferencePoint(bar,"reference-size-detail",referenceRecordDetail(point,point.record,direction+1),point,point.record,direction+1); svg.append(bar);
      }
      if(samples.length)svg.append(dashboardSVG("text",{x:bx+barWidth/2,y:y(samples.length)-5,"text-anchor":"middle",class:"chart-label","font-size":10},samples.length));
    }
  }
  svg.append(dashboardSVG("line",{x1:start,x2:end,y1:base,y2:base,class:"chart-axis","stroke-width":1.1,stroke:"#7f8b72"}),dashboardSVG("line",{x1:start,x2:start,y1:top,y2:base,class:"chart-axis","stroke-width":1.1,stroke:"#7f8b72"}),dashboardSVG("text",{x:(start+end)/2,y:height-1,"text-anchor":"middle",class:"chart-label","font-size":10},"原表尺寸（cm） · 每个堆叠单元 = 1 条实测"));
  container.replaceChildren(svg);
  setReferenceChartDetail("reference-size-detail",`方向 1：${dimensions[0]?.count||0} 条，方向 2：${dimensions[1]?.count||0} 条；悬停或键盘聚焦任一堆叠单元查看原始样本。`);
}
function renderReferenceWeight(container, weights, records = []) {
  if (!container) return;
  referencePointSelections.delete("reference-weight-detail");
  referenceChartPoints.delete("reference-weight-detail");
  const axis = referenceAxis(weights.map(point=>point.value));
  if (!axis) { dashboardEmpty(container,dashboardReferenceLoading ? "正在读取实测参考" : "暂无可用实测果重", "不生成示意点，也不推测重量。");setReferenceChartDetail("reference-weight-detail","暂无实测果重样本可查看。"); return; }
  const lookup=new Map(records.map(record=>[record.measurement_id,record]));
  const width=650,height=232,start=42,end=width-20,top=42,base=195;
  const x=index=>weights.length===1?(start+end)/2:start+18+index/(weights.length-1)*(end-start-36);
  const y=value=>base-(value-axis.low)/(axis.high-axis.low)*(base-top);
  const min=Math.min(...weights.map(point=>point.value)),max=Math.max(...weights.map(point=>point.value));
  const svg=dashboardChart("企业实测果重散点",`横轴为档案所返回记录顺序，不是时间轴；纵轴为原始实测克数。实测待核，非模型估算、非总体产量。${weights.map(point=>`${point.id} ${point.value}克`).join("；")}`,`0 0 ${width} ${height}`,"reference-weight-chart");
  svg.setAttribute("role","group");
  svg.append(dashboardSVG("circle",{cx:8,cy:10,r:4,class:"reference-dot chart-dot",fill:"#ad5554"}),
    dashboardSVG("text",{x:18,y:14,class:"chart-label","font-size":11.5},`实测 n = ${weights.length} · ${dashboardNumber(min,3)}–${dashboardNumber(max,3)} g`),
    dashboardSVG("text",{x:width-8,y:14,"text-anchor":"end",class:"chart-label","font-size":11},"每点 = 1 条记录"),
    dashboardSVG("text",{x:4,y:32,class:"chart-label","font-size":11},"g"));
  for (const tick of axis.ticks) {
    const yy=y(tick);
    svg.append(dashboardSVG("line",{x1:start,x2:end,y1:yy,y2:yy,class:"chart-grid",stroke:"#a5ad9b","stroke-width":.8,"stroke-dasharray":"2 4"}),
      dashboardSVG("text",{x:start-8,y:yy+4,"text-anchor":"end",class:"chart-label","font-size":11.5},dashboardNumber(tick,3)));
  }
  svg.append(dashboardSVG("line",{x1:start,x2:end,y1:base,y2:base,class:"chart-axis",stroke:"#7f8b72","stroke-width":1.1}),
    dashboardSVG("line",{x1:start,x2:start,y1:top,y2:base,class:"chart-axis",stroke:"#7f8b72","stroke-width":1.1}));
  const labelStep=Math.max(1,Math.ceil(weights.length/12));
  for (const [index,point] of weights.entries()) {
    const dot=dashboardSVG("circle",{cx:x(index),cy:y(point.value),r:5.5,class:"reference-dot chart-dot",fill:"#ad5554",stroke:"#fffdf7","stroke-width":1.4});
    const record=lookup.get(point.id)||null;
    dot.setAttribute("data-measurement-id",point.id); bindReferencePoint(dot,"reference-weight-detail",referenceRecordDetail(point,record),point,record); svg.append(dot);
    if(index%labelStep===0||index===weights.length-1) svg.append(dashboardSVG("text",{x:x(index),y:base+20,"text-anchor":"middle",class:"chart-label","font-size":11},String(index+1)));
  }
  svg.append(dashboardSVG("text",{x:(start+end)/2,y:height-1,"text-anchor":"middle",class:"chart-label","font-size":10.5},"档案记录顺序（非时间轴）"));
  container.replaceChildren(svg);
  setReferenceChartDetail("reference-weight-detail",referenceRecordDetail(weights[0],lookup.get(weights[0].id)||null));
}
function renderReferenceDashboard(summary) {
  const container = $("reference-chart"), sizeContainer = $("reference-size-chart"), records = $("reference-records");
  dashboardText("reference-summary", referenceText(summary));
  dashboardText("yield-reference-weight",summary.weights.length ? `${dashboardNumber(summary.minWeight)} – ${dashboardNumber(summary.maxWeight)} g` : "—");
  const dimensions = ["dimension_1_cm","dimension_2_cm"].map(key=>referenceSampleStats(summary.records,key));
  const dimensionText = row => row.count ? `${dashboardNumber(row.minimum)}–${dashboardNumber(row.maximum)}` : "暂无";
  dashboardText("yield-reference-size",summary.dimensionRecords ? `方向1 ${dimensionText(dimensions[0])} / 方向2 ${dimensionText(dimensions[1])} cm` : "—");
  if (records) {
    records.replaceChildren();
    if (!summary.available || !summary.records.length) {
      const row = document.createElement("tr"), cell = document.createElement("td");
      cell.colSpan = 6; cell.className = "empty-cell";
      cell.textContent = dashboardReferenceLoading ? "正在读取实测参考…" : summary.available ? "暂无记录" : "实测参考不可用";
      row.append(cell); records.append(row);
    } else for (const record of summary.records) {
      const row = document.createElement("tr");
      for (const value of [record.measurement_id || "—", dashboardNumber(record.dimension_1_cm), dashboardNumber(record.dimension_2_cm), dashboardNumber(record.weight_g), dashboardSugarValue(record), record.review_status || "待核对"]) {
        const cell = document.createElement("td"); cell.textContent = value; row.append(cell);
      }
      records.append(row);
    }
  }
  renderReferenceSize(sizeContainer,dimensions,summary.records);
  renderReferenceWeight(container,summary.weights,summary.records);
  const selected=summary.records.find(record=>record.measurement_id===referenceSelectedId);
  if(!selected)referenceSelectedId=null;
  showReferenceSample(selected||summary.records[0]||null,null,Boolean(selected));
}
function renderOverviewEvidence(summary) {
  const mini = $("dash-reference-mini"), links = $("dash-link-readiness");
  if (mini) {
    if (!summary.available) {
      mini.replaceChildren(dashboardElement("small", "dashboard-mini-note", dashboardReferenceLoading ? "正在读取企业实测参考…" : "企业实测参考暂不可用"));
    } else {
      const meta = dashboardElement("p", "dashboard-mini-meta");
      meta.append(dashboardElement("strong", "", String(summary.count)), document.createTextNode(" 条原始实测"));
      const children = [meta];
      if (summary.weights.length) {
        const min = summary.minWeight, max = summary.maxWeight, pad = Math.max((max - min) * 0.07, 0.5);
        const low = Math.max(0, min - pad), high = max + pad;
        const x = (value) => 12 + (value - low) / Math.max(high - low, 1e-6) * 196;
        const svg = dashboardChart("企业记录中的原始实测果重", `实际果重范围 ${dashboardNumber(min)} 至 ${dashboardNumber(max)} 克，${summary.weights.length} 条记录；非模型重量估计。`, "0 0 220 78", "reference-mini-chart");
        svg.append(dashboardSVG("line", {x1: 12, x2: 208, y1: 52, y2: 52, class: "chart-axis", stroke: "#9bad90", "stroke-width": 0.8}));
        const lanes = [];
        for (const item of [...summary.weights].sort((a, b) => a.value - b.value)) {
          const xx = x(item.value);
          let lane = lanes.findIndex((previous) => xx - previous >= 10);
          if (lane < 0) lane = lanes.length;
          lanes[lane] = xx;
          const dot = dashboardSVG("circle", {cx: xx, cy: Math.max(8, 45 - lane * 9), r: 3.9, fill: "#ad5554", stroke: "#fffdf7", "stroke-width": 1, class: "reference-dot chart-dot"});
          dot.append(dashboardSVG("title", {}, `${item.id}：${dashboardNumber(item.value)} g`)); svg.append(dot);
        }
        for (const bound of min === max ? [min] : [min, max]) {
          svg.append(dashboardSVG("text", {x: x(bound), y: 69, "text-anchor": bound === min && min !== max ? "start" : bound === max && max !== min ? "end" : "middle", class: "chart-label", fill: "#405345", "font-size": 11}, `${dashboardNumber(bound)} g`));
        }
        children.push(svg);
      }
      children.push(dashboardElement("small", "dashboard-mini-note", "原始实测，非估计；未与当前画面单果配对。"));
      mini.replaceChildren(...children);
    }
  }
  if (links) {
    if (!summary.available) links.replaceChildren(dashboardElement("small", "dashboard-mini-note", "未取得实测参考，不能判定关联进度。"));
    else {
      const grid = dashboardElement("div", "dashboard-link-grid");
      for (const [label, value] of [["已核对关联", summary.confirmedLinks === null ? "待核对" : `${summary.confirmedLinks}/${summary.count}`],
        ["有码牌候选", summary.withMarker === null ? "—" : String(summary.withMarker)], ["仅位置", summary.positionOnly === null ? "—" : String(summary.positionOnly)]]) {
        const cell = dashboardElement("div", "dashboard-link-count");
        cell.append(dashboardElement("small", "", label), dashboardElement("strong", "", value)); grid.append(cell);
      }
      links.replaceChildren(grid, dashboardElement("small", "dashboard-mini-note", "候选标记不是已确认单果身份；关联待核对。"));
    }
  }
}
// A workflow stage is only marked available from returned evidence at that
// particular stage. Later stages remain pending even when an earlier adapter
// capability is declared or unrelated enterprise rows are available.
function yieldCalculationStatuses(snapshot) {
  const result=snapshot.result;
  const capSeg=snapshot.caps.segmentation===true;
  const masks=capSeg&&result?.status==="ok"?(result.objects||[]).filter(fruit=>fruit.mask||Array.isArray(fruit.polygon)&&fruit.polygon.length>2).length:0;
  const physical=snapshot.measurements.physicalObjects||0;
  const confirmed=snapshot.reference.confirmedLinks;
  const segregation=masks ? {label:`本帧 ${masks} 个分割`,state:"available"} : !capSeg ? {label:"未接入草莓分割",state:"unavailable"} : {label:result?.status==="ok"&&snapshot.count===0?"本帧无果实":"等待分割结果",state:"pending"};
  const geometry=physical ? {label:`已有 ${physical} 个实物量测`,state:"available"} : {label:snapshot.measurements.pixelObjects?"已有像素 · 待标定":"物理量测待接入",state:"pending"};
  const calibration={label:confirmed>0?`${confirmed} 条已核对 · 当前待关联`:snapshot.reference.available?"实测已读取 · 待关联":"企业实测待提供",state:"pending"};
  return [segregation,geometry,calibration,{label:"果重模型待接入",state:"unavailable"},{label:"独立果实与植株关联待接入",state:"unavailable"}];
}
function renderYield(snapshot) {
  const container = $("yield-frame-summary");
  if (container) {
    const list = dashboardElement("div", "dashboard-data-list");
    list.append(dashboardDataRow("当前帧可见果实", snapshot.count === null ? "未提供" : `${snapshot.count} 个`, snapshot.count === null ? "需要草莓检测结果；码牌候选不是果实" : "仅本帧实例，不是独立果实总数"));
    if (snapshot.maturity.available && snapshot.maturity.total > 0) {
      const classified = snapshot.maturity.rows.filter((row) => row.count > 0).map((row) => `${row.label} ${row.count}`).join(" · ");
      list.append(dashboardDataRow("当前帧成熟分类", classified, "成熟类别不自动等于采收合格判定"));
    } else list.append(dashboardDataRow("当前帧成熟分类", "未提供", "等待实际类别"));
    list.append(dashboardDataRow("跨帧独立果数", "未接入", "需跨帧追踪与核验果实身份"), dashboardDataRow("单株 / 每层 / 每棚产量", "未接入", "需称重、果实关联和有效统计范围"));
    container.replaceChildren(list);
  }
  renderSeries("yield-series", "yield-series-caption", snapshot.yieldSeries, true);
  dashboardText("yield-single-fruit-weight","待估算");
  const stages=yieldCalculationStatuses(snapshot);
  const evidenceCount=stages.filter(stage=>stage.state==="available").length;
  dashboardText("yield-calculation-summary",`${evidenceCount} / 5 环节已有当前证据 · 不代表估算已完成`);
  for (const [index,stage] of stages.entries()) {
    const id=`yield-calculation-status-${index+1}`;
    dashboardText(id,stage.label); $(id)?.setAttribute("data-state",stage.state);
    const labelId=`yield-calculation-mark-${index+1}`;
    dashboardText(labelId,stage.state==="available"?"已有证据":stage.state==="pending"?"待验证":"未接入");
    $(labelId)?.setAttribute("data-state",stage.state);
  }
  dashboardText("yield-reference-summary", `${referenceText(snapshot.reference)} 这些果重原始记录不是单株或整批产量。`);
}
// A prediction-page T0 image is either a crop of a real frame's model object
// or a separately labelled, non-ID-bound raw scene. Neither supplies identity
// persistence, future maturity/weight, or a validated prediction time series.
function predictionObservationPlan(session) {
  const item=session?.selected>=0?session.results?.[session.selected]:null;
  if (typeof item?.previewURL === "string" && item.previewURL) {
    const context=item.response?.context;
    const candidates=selectableFruitObjects(item.response);
    const bounds=fruit=>{
      const b=fruitGeometryBounds(fruit);
      if (!validFruitBox(b) || !(context?.width>0 && context?.height>0)) return null;
      const clipped=b.map((value,index)=>Math.max(0,Math.min(index%2?context.height:context.width,value)));
      return validFruitBox(clipped)?clipped:null;
    };
    const choice=session.selectedFruit?.item===item?candidates.find(fruit=>fruit.id===session.selectedFruit.id):null;
    // Never substitute a different fruit if the user has deliberately picked
    // one whose geometry cannot be cropped; use a raw scene instead.
    const fruit=choice ? bounds(choice)?choice:null : candidates.find(fruit=>Boolean(bounds(fruit))) || null;
    const caps=item.response?.adapter?.capabilities||{};
    return {kind:"frame",url:item.previewURL,context,fruit,box:fruit?bounds(fruit):null,chosen:Boolean(choice&&fruit),caps,
      maturity:fruit&&caps.maturity===true&&fruit.maturity ? maturityLabel(fruit.maturity):null,mode:session.mode,sourceName:context?.source_name||session.source?.name||null};
  }
  if (!session?.ready) return {kind:"none"};
  const sourceName=session.source?.name||null,mode=session.mode;
  if (session.source?.kind==="image"&&typeof session.source.url==="string"&&session.source.url) return {kind:"image",url:session.source.url,sourceName,mode};
  if (session.source?.kind==="video") return {kind:"video",sourceName,mode};
  if (session.source?.kind==="rtsp") return {kind:"rtsp",sourceName,mode};
  return {kind:"none"};
}
function predictionObservationTime(plan, playerTime = null) {
  if (plan.kind==="frame") {
    const c=plan.context;
    if (Number.isFinite(c?.timestamp_s) && c.timestamp_s>=0) return `采样约 ${observationTime(c.timestamp_s)} · 日期未提供`;
    if (c?.source_kind==="rtsp"&&Number.isInteger(c.frame_index)) return `流帧 ${c.frame_index+1} · 日期未提供`;
    return "日期未提供";
  }
  if (plan.kind==="video") return Number.isFinite(playerTime)?`视频 ${observationTime(playerTime)} · 日期未提供`:"待观测 · 日期未提供";
  if (plan.kind==="image"||plan.kind==="rtsp") return "日期未提供";
  return "待观测";
}
let predictionPreviewKey = null;
function predictionCurrentEvidence(plan, fruitVisible) {
  const fruit=fruitVisible?plan.fruit:null;
  const physical=fruit&&plan.caps?.physical_size===true?(fruit.measurements||[]).filter(m=>Number.isFinite(m?.value)&&m.value>=0&&physicalUnits.has(m.unit)&&m.method&&m.calibration_reference):[];
  const size=physical.length?physical.map(m=>`${m.name} ${dashboardNumber(m.value,3)} ${m.unit}`).join(" · ") : fruit?"待标定":"待单果识别";
  const source=plan.kind==="none"?"未载入影像":`${plan.mode==="demo"?"已确认历史档案":"真实观测"}${plan.sourceName?` · ${plan.sourceName}`:""}`;
  return {size,identity:fruit?`${fruit.id}（帧内，未跟踪）`:"未建立单果关联",history:fruit?"本帧 1 条 · 同果时序待接入":"暂无同果实历史",source};
}
function setPredictionSceneLabel(plan, sceneVisible, fruitVisible = false) {
  const label=$("prediction-observation-label");
  if (label) {
    label.hidden=!sceneVisible || fruitVisible;
    label.textContent="当前观测场景，尚无单果关联";
  }
  if (fruitVisible) {
    const caption=plan.mode==="demo"?"已确认档案":"当前观测帧";
    const role=plan.chosen?"已选实例":"本帧示例";
    dashboardText("prediction-current-observation",`${caption} · ${role} ${plan.fruit.id}（未建立跨帧身份）`);
    dashboardText("prediction-current-maturity",plan.maturity || "未提供");
  } else {
    dashboardText("prediction-current-observation",sceneVisible?"尚未识别单果":"等待单果观测");
    dashboardText("prediction-current-maturity","待单果识别");
  }
  const evidence=predictionCurrentEvidence(plan,fruitVisible);
  dashboardText("prediction-current-size",evidence.size);
  dashboardText("prediction-current-identity",evidence.identity);
  dashboardText("prediction-current-history",evidence.history);
  dashboardText("prediction-current-source",evidence.source);
  dashboardText("prediction-timeline-basis",fruitVisible?"已取得当前帧内实例；同果跨日身份尚未核验，未来节点仅为相对时间。":sceneVisible?"当前仅为场景观测；待取得单果及连续记录。":"尚无带身份的连续观测，未来节点仅表示相对时间。");
}
async function renderPredictionCurrentCrop(plan) {
  if(state.mode==="real"&&state.service?.adapter?.profile==="pc-sdk-1")return;
  const preview=$("prediction-current-preview"), scene=$("prediction-observation-preview");
  if (!preview||!scene) return;
  const video = ui["source-video"];
  const videoReady = plan.kind==="video" && !video.seeking && video.readyState>=2 && video.videoWidth>0 && video.videoHeight>0;
  const rtspReady=plan.kind==="rtsp"&&rtsp.connected&&rtsp.previewURL;
  const sourceURL=plan.kind==="frame"||plan.kind==="image"?plan.url:rtspReady?rtsp.previewURL:null;
  const key=JSON.stringify([state.sourceEpoch,plan.kind,sourceURL,plan.fruit?.id,plan.box,plan.maturity,plan.chosen,
    videoReady?Math.floor(video.currentTime||0):null]);
  if (predictionPreviewKey===key) return;
  predictionPreviewKey=key;
  dashboardText("prediction-current-date",predictionObservationTime(plan,videoReady?video.currentTime:null));
  // Reset both display-only previews. The source/inference canvas and the
  // original input blobs are never touched or seeked for this panel.
  for (const img of [preview,scene]) { img.hidden=true; img.removeAttribute("src"); }
  let sceneVisible=false;
  if (sourceURL) {
    scene.src=sourceURL; scene.hidden=false; sceneVisible=true;
  } else if (videoReady) {
    try {
      const scale=Math.min(1,640/Math.max(video.videoWidth,video.videoHeight)), canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
      canvas.getContext("2d").drawImage(video,0,0,canvas.width,canvas.height);
      scene.src=canvas.toDataURL("image/jpeg",.85);scene.hidden=false;sceneVisible=true;
    } catch { /* no decode-ready scene; don't substitute a synthetic picture */ }
  }
  scene.alt="当前观测场景，尚无单果关联";
  setPredictionSceneLabel(plan,sceneVisible);
  if (plan.kind!=="frame"||!plan.fruit||!plan.box) return;
  try {
    const image=await loadImage(plan.url);
    if (predictionPreviewKey!==key) return;
    // Reject any geometric mismatch instead of cropping an unrelated region.
    if (image.naturalWidth!==plan.context.width || image.naturalHeight!==plan.context.height) return;
    const [left,top,right,bottom]=plan.box,w=right-left,h=bottom-top;
    const scale=Math.min(1,360/Math.max(w,h)), canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(w*scale)); canvas.height=Math.max(1,Math.round(h*scale));
    canvas.getContext("2d").drawImage(image,left,top,w,h,0,0,canvas.width,canvas.height);
    preview.src=canvas.toDataURL("image/png");
    preview.alt=`当前观测帧真实果实 ${plan.fruit.id}${plan.maturity?` · ${plan.maturity}`:""}（未建立跨帧身份）`;
    preview.hidden=false;scene.hidden=true;
    setPredictionSceneLabel(plan,false,true);
  } catch { /* Preserve the explicitly labelled raw scene, if available. */ }
}
let realPredictionRange=14;
// A missing forecast isn't a zero curve. Use an explicit evidence/readiness
// state instead of axes which look like a partially returned forecast.
function pendingForecastChart(range, variable) {
  const horizon=Number(range)===7?7:14, count=variable==="mature";
  const metric=count?"成熟果数量":"预计上市量";
  const section=dashboardElement("div","forecast-evidence-pending");
  section.setAttribute("data-prediction-state","unavailable");
  section.setAttribute("aria-label",`未来 ${horizon} 天${metric}待接入`);
  section.append(dashboardElement("small","forecast-evidence-target",`D+${horizon} · ${metric}`),
    dashboardElement("strong","","预测数据未生成"),
    dashboardElement("p","forecast-evidence-note",count?"需要同果追踪、连续成熟记录和经验证的时序模型。":"需要可靠果重、独立果数、植株关联及采收预测模型。"));
  const missing=dashboardElement("div","forecast-requirements");
  for(const label of count?["连续成熟记录","时序模型验证"]:["独立果实计数","可靠果重与采收记录"]){
    const chip=dashboardElement("span","forecast-requirement",label);missing.append(chip);
  }
  section.append(missing);
  return section;
}
function renderRealPredictionRange(range = realPredictionRange) {
  realPredictionRange=Number(range)===7?7:14;
  if (typeof document.querySelectorAll === "function") for (const button of document.querySelectorAll("button[data-real-prediction-range]")) button.setAttribute("aria-pressed",String(Number(button.dataset.realPredictionRange)===realPredictionRange));
  if(!dashboardChanged("real-forecast-range",realPredictionRange))return;
  dashboardText("prediction-real-horizon",`未来 ${realPredictionRange} 天`);
  dashboardText("prediction-mature-horizon",`${realPredictionRange} 天累计成熟果`);
  dashboardText("prediction-harvest-horizon",`${realPredictionRange} 天累计预计上市量`);
  dashboardText("prediction-interval-status","预测区间：未提供 · 数据可信状态：待模型验证（不是零预测，也不是置信区间）");
  const count=$("prediction-real-mature-chart"),harvest=$("prediction-real-harvest-chart");
  if(count)count.replaceChildren(pendingForecastChart(realPredictionRange,"mature"));
  if(harvest)harvest.replaceChildren(pendingForecastChart(realPredictionRange,"harvest"));
}
function renderPrediction(snapshot, session) {
  if (dashboardCurrent === "prediction") void renderPredictionCurrentCrop(predictionObservationPlan(session));
  renderRealPredictionRange();
  dashboardText("prediction-current-weight","待计算");
  const container = $("prediction-readiness");
  if (!container) return;
  const list = dashboardElement("div", "dashboard-readiness");
  const add = (label, status, detail, tone = "pending") => {
    const row = dashboardElement("div", "dashboard-readiness-row");
    const body = dashboardElement("div", "dashboard-readiness-copy");
    body.append(dashboardElement("strong", "dashboard-readiness-title", label), dashboardElement("p", "dashboard-readiness-detail", detail));
    const chip = dashboardElement("span", "dashboard-status", status); chip.setAttribute("data-state", tone);
    row.append(body, chip); list.append(row);
  };
  const available = snapshot.serviceCaps.detection || snapshot.serviceCaps.segmentation;
  add("草莓检测 / 分割模型", !session.service ? "待连接" : !available ? "未接入" : session.service.adapter.ready === false ? "待验证" : "已接入", available ? "按当前适配器所声明的能力运行，不代表预测模型已就绪。" : "需团队草莓模型及已验证运行环境。", available && session.service?.adapter?.ready !== false ? "available" : "pending");
  const detectionFrames = snapshot.yieldSeries.availableFrames;
  add("当前会话观察", detectionFrames ? "已有检测帧" : session.results.length ? "非果实序列" : "待分析", detectionFrames ? `已返回 ${detectionFrames} 个有效草莓检测画面；仍为独立帧。` : session.results.length ? "本次尚无可用于草莓跟踪的检测帧。" : "先载入并观测真实素材。", detectionFrames ? "available" : "pending");
  add("真实尺寸与标定", snapshot.measurements.physicalObjects ? "已有量测" : "待标定", snapshot.measurements.physicalObjects ? "已选帧有真实单位、方法和标定/估计依据。" : "像素几何不能转为实物尺寸，需标定或经验证的尺寸模型。", snapshot.measurements.physicalObjects ? "available" : "pending");
  const linked = snapshot.reference.confirmedLinks;
  add("称重与单果配对", linked > 0 ? "有核对记录" : snapshot.reference.available ? "待核对" : "待数据", snapshot.reference.available ? `${snapshot.reference.count} 条企业实测参考${linked !== null ? `，已核对单果关联 ${linked} 条` : ""}；不自动用于训练或推断。` : "需企业实测、明确采集口径及单果关联证据。");
  add("独立果实与时序身份", "未接入", "需跨帧去重、跨采集日期追踪及经过审核的时间序列。", "unavailable");
  add("成熟期 / 采收 / 产量预测", "未接入", "需定义预测目标、训练及独立验收数据、接入经验证的预测模型；模拟演示与真实数据分开。", "unavailable");
  container.replaceChildren(list);
}
function dashboardViewAllowed(view, session) {
  // A decoded source and active run stay mounted; switching an evaluation view
  // never cancels or recreates the video or inference state.
  return dashboardViews.has(view) && (!session.sourceLoading || view === "analysis");
}
function dashboardSectionVisible(sectionViews, view) { return String(sectionViews || "").split(/\s+/).includes(view); }
function renderDashboardNavigation() {
  for (const button of document.querySelectorAll("[data-dashboard-view],[data-view-target]")) {
    if (!button.matches("button, a")) continue;
    const view = button.dataset.dashboardView || button.dataset.viewTarget;
    if (!dashboardViews.has(view)) continue;
    const disabled = !dashboardViewAllowed(view, state);
    if (button.dataset.dashboardView) button.setAttribute("aria-pressed", String(dashboardCurrent === view));
    button.disabled = disabled;
    if (disabled) {
      button.setAttribute("aria-disabled", "true"); button.title = "当前影像尚在解码，载入后可切换";
    } else {
      button.removeAttribute("aria-disabled"); button.removeAttribute("title");
    }
  }
  const hint = $("dashboard-nav-status");
  if (hint) {
    hint.hidden = dashboardCurrent==="analysis" || (!state.running && !state.sourceLoading);
    hint.textContent = state.sourceLoading ? "影像载入中；完成后可切换评估页面。" : state.running ? "识别在后台继续，当前页面可正常查看。" : "";
  }
}
function selectDashboardView(view, viaShortcut = false) {
  if (!dashboardActive || !dashboardViewAllowed(view, state)) return false;
  dashboardCurrent = view;
  const main = document.querySelector("main");
  if (main) { main.dataset.dashboardCurrent = view; main.dataset.dashboardView = view; }
  let target = null;
  for (const section of document.querySelectorAll("[data-dashboard-section]")) {
    const visible = dashboardSectionVisible(section.dataset.dashboardSection, view);
    section.hidden = !visible;
    if (visible && !target) target = section;
  }
  renderDashboardNavigation();
  refreshDashboard();
  if (viaShortcut && target) {
    const heading = target.querySelector("h1,h2,h3") || target;
    heading.setAttribute("tabindex", "-1"); heading.focus();
  }
  return true;
}
function refreshDashboard() {
  if (!dashboardActive) return;
  const snapshot = dashboardSnapshot(state, dashboardReference);
  dashboardText("dash-session-status", snapshot.status);
  const sessionIndicator = $("dash-session-status");
  const phase = state.running ? "running" : state.sourceLoading ? "loading" : state.ready ? "ready" : "idle";
  if (sessionIndicator) {
    sessionIndicator.setAttribute("data-state", phase);
    sessionIndicator.parentElement?.setAttribute("data-state", phase);
  }
  dashboardText("dash-source", snapshot.source);
  dashboardText("dash-service", snapshot.service);
  dashboardText("dash-frames", snapshot.frames);
  for (const [id, reading] of [["fruit", snapshot.countReading], ["maturity", snapshot.maturityReading], ["size", snapshot.sizeReading]]) {
    const valueId = `dash-${id}${id === "fruit" ? "-count" : ""}`;
    dashboardText(valueId, reading.value);
    const value = $(valueId);
    if (value) { if (reading.numeric) value.setAttribute("data-numeric", "true"); else value.removeAttribute("data-numeric"); }
    dashboardText(`dash-${id}-note`, reading.note);
  }
  dashboardText("dash-weight", snapshot.reference.weights.length ? "实测参考" : "未接入");
  dashboardText("dash-weight-note", snapshot.reference.weights.length ? `${snapshot.reference.weights.length} 条实测果重，非模型；果重模型未接入` : "待称重关联及果重模型");
  dashboardText("dash-yield", "待身份关联"); dashboardText("dash-yield-note", "产量模型未接入；需跨帧身份关联");
  dashboardText("dash-prediction", "待时序数据"); dashboardText("dash-prediction-note", "预测模型未接入；需训练与验证数据");
  renderRecognitionStats(snapshot);
  renderSeries("dash-series", "dash-series-caption", snapshot.series);
  renderMaturityDashboard(snapshot.maturity);
  renderPhenotype(snapshot);
  if (dashboardRenderedReference !== dashboardReference || dashboardRenderedReferenceLoading !== dashboardReferenceLoading) {
    renderReferenceDashboard(snapshot.reference);
    renderOverviewEvidence(snapshot.reference);
    dashboardRenderedReference = dashboardReference;
    dashboardRenderedReferenceLoading = dashboardReferenceLoading;
  }
  renderYield(snapshot);
  renderPrediction(snapshot, state);
  globalThis.pcDemo?.dashboard();
  globalThis.v7?.dashboard();
  renderDashboardNavigation();
  renderOperationProgress();
}
function queueDashboardRefresh() {
  if (!dashboardActive || dashboardQueued) return;
  if (typeof window.requestAnimationFrame !== "function") { refreshDashboard(); return; }
  dashboardQueued = true;
  window.requestAnimationFrame(() => { dashboardQueued = false; refreshDashboard(); });
}
async function loadDashboardReference() {
  try {
    const response = await fetch("/api/measurement-reference", {cache: "no-store"});
    const reference = await response.json();
    if (!response.ok || reference?.available !== true || !Array.isArray(reference.records)) throw new Error("实测参考不可用");
    dashboardReference = reference;
  } catch { dashboardReference = {available: false}; }
  finally { dashboardReferenceLoading = false; queueDashboardRefresh(); }
}
function initDashboard() {
  if (typeof document.querySelectorAll !== "function" || typeof document.createElementNS !== "function" || !$("dash-session-status")) return;
  dashboardActive = true;
  for (const button of document.querySelectorAll("button[data-dashboard-view],button[data-view-target],a[data-view-target]")) {
    button.addEventListener("click", (event) => {
      if (button.tagName === "A") event.preventDefault();
      selectDashboardView(button.dataset.dashboardView || button.dataset.viewTarget, Boolean(button.dataset.viewTarget));
    });
  }
  for(const button of document.querySelectorAll("button[data-real-prediction-range]")) button.addEventListener("click",()=>renderRealPredictionRange(button.dataset.realPredictionRange));
  selectDashboardView("analysis");
  loadDashboardReference();
}

// These intentionally fictional assumptions exercise the interface only. They
// remain separate from the session, measurement reference, and exports.
function demoYieldScenario() {
  const fruitPerPlant = 6, weight = [15, 25], plantsPerLayer = 10, layers = 4;
  const plants = plantsPerLayer * layers;
  const range = (count) => weight.map((g) => g * count);
  return {fruitPerPlant, weight, plantsPerLayer, layers, plants,
    singlePlant: range(fruitPerPlant), layer: range(fruitPerPlant * plantsPerLayer),
    greenhouse: range(fruitPerPlant * plants),
    harvestNow: range(2 * plants), harvestDay7: range(4 * plants), harvestDay14: range(6 * plants)};
}
function demoPredictionScenario(range) {
  const days = [0, 3, 7, 10, 14], mature = [80, 105, 160, 200, 240];
  const gPerFruit = 20, total = 240;
  const horizon = Number(range) === 7 ? 7 : 14;
  const points = days.map((day, i) => ({day, mature: mature[i], kg: mature[i] * gPerFruit / 1000})).filter((point) => point.day <= horizon);
  return {horizon, points, total, gPerFruit};
}
function demoRangeText(range, kilograms = false) {
  return range.map((g) => dashboardNumber(kilograms ? g / 1000 : g)).join(" – ") + (kilograms ? " kg" : " g");
}
const demoModes = {yield: false, prediction: false, predictionRange: 14};
function renderDemoBrief(type) {
  if (globalThis.pcDemo?.brief(type)) return;
  const brief = $(`${type}-brief`);
  if (!brief) return;
  // Hypothetical panels stay on their dedicated pages even when explicitly
  // opened. The observation workspace always represents the real adapter
  // session (or a confirmed detection archive), never a fictional scenario.
  const line = (label, value, primary = false) => {
    const row = dashboardElement("div", primary ? "brief-primary" : "brief-line");
    const number=dashboardElement("strong", "", value);
    number.setAttribute("data-unavailable","true");
    row.append(dashboardElement("span", "", label), number); return row;
  };
  const grid=dashboardElement("div","brief-secondary-grid");
  if (type === "yield") {
    grid.append(line("当前可采收量", "待估算"),line("每层预计产量", "待估算"),
      line("每栋棚预计产量", "待估算"),line("未来预计上市量", "待预测"));
    brief.replaceChildren(line("单株预计重量", "待估算",true),grid,
      dashboardElement("small","brief-credibility","待果重模型、单果关联及真实统计口径"));
  } else {
    grid.append(line("7天预计上市量", "待预测"),line("14天预计上市量", "待预测"));
    brief.replaceChildren(grid,line("成熟果数量变化", "待预测"),
      dashboardElement("small","brief-credibility","可信状态：预测模型未接入 · 无可靠区间"));
  }
}
function renderDemoYield() {
  const scenario = demoYieldScenario(), summary = $("yield-demo-summary"), basis = $("yield-demo-assumptions");
  if (!summary || !basis) return;
  const list = dashboardElement("div", "dashboard-data-list demo-scenario-summary");
  for (const [label, range, kilograms, note] of [
    ["模拟单株重量", scenario.singlePlant, false, "每株 6 果"],
    ["模拟每层产量", scenario.layer, true, "每层 10 株"],
    ["模拟每栋棚总量", scenario.greenhouse, true, "每棚 4 层"],
    ["模拟当前可采收量（每棚）", scenario.harvestNow, true, "假设每株当前 2 果成熟"],
    ["模拟第 7 天累计可采收量（每棚）", scenario.harvestDay7, true, "假设每株累计 4 果成熟"],
    ["模拟第 14 天累计可采收量（每棚）", scenario.harvestDay14, true, "假设每株累计 6 果成熟"]
  ]) list.append(dashboardDataRow(label, demoRangeText(range, kilograms), note));
  summary.replaceChildren(list);
  basis.replaceChildren(dashboardElement("div", "demo-scenario-assumptions",
    "演示数据 · 非模型预测｜全部为虚构假设：每株 6 果、每果 15–25 g、每层 10 株、每棚 4 层。估算式 = 假定果数 × 假定单果重量。未采用企业实测重量，未使用标定尺寸，也未关联当前观测或去重结果；不代表实际生产。"));
}
function demoForecastChart(scenario, variable) {
  const {horizon,points}=scenario,count=variable==="mature",metric=count?"模拟成熟果数量（个）":"模拟累计上市量（kg）",upper=count?250:5;
  const width=480,height=175,left=40,top=26,right=20,bottom=32;
  const x=day=>left+day/horizon*(width-left-right),y=value=>height-bottom-value/upper*(height-top-bottom);
  const value=point=>count?point.mature:point.kg,color=count?"var(--green, #79ad75)":"#bc955d";
  const svg=dashboardChart(`演示数据 · 未来 ${horizon} 天 · ${metric}`,`演示数据，非模型预测。固定假定单果 20 g，不代表预测区间；${points.map(point=>`第 ${point.day} 天 ${value(point)} ${count?"个":"kg"}`).join("；")}`,`0 0 ${width} ${height}`,"trend-chart demo-prediction-chart");
  svg.setAttribute("data-prediction-state","simulation");
  for(const tick of (count?[0,50,100,150,200,250]:[0,1,2,3,4,5])){
    svg.append(dashboardSVG("line",{x1:left,x2:width-right,y1:y(tick),y2:y(tick),class:"chart-grid",stroke:"currentColor","stroke-opacity":.19,"stroke-dasharray":"3 4"}),dashboardSVG("text",{x:left-8,y:y(tick)+4,"text-anchor":"end",class:"chart-tick",fill:"currentColor","font-size":11},tick));
  }
  svg.append(dashboardSVG("text",{x:left,y:12,class:"chart-label",fill:"currentColor","font-size":11},metric),
    dashboardSVG("text",{x:width-right,y:12,"text-anchor":"end",class:"chart-label",fill:"currentColor","font-size":10.5},"演示数据"));
  const coords=points.map(point=>[x(point.day),y(value(point))]);
  const path=`M ${coords.map(coord=>coord.join(" ")).join(" L ")}`;
  svg.append(dashboardSVG("path",{d:`${path} L ${coords.at(-1)[0]} ${y(0)} L ${coords[0][0]} ${y(0)} Z`,fill:color,"fill-opacity":.11}),dashboardSVG("path",{d:path,class:"chart-line chart-path",fill:"none",stroke:color,"stroke-width":2.6,"stroke-linecap":"round","stroke-linejoin":"round",pathLength:1}));
  for (const point of points) {
    const dot=dashboardSVG("circle",{cx:x(point.day),cy:y(value(point)),r:4,class:"chart-dot chart-point",fill:color});
    dot.append(dashboardSVG("title",{},`模拟第 ${point.day} 天 · ${dashboardNumber(value(point))} ${count?"个":"kg"}`));
    svg.append(dot,dashboardSVG("text",{x:x(point.day),y:height-bottom+19,fill:"currentColor","font-size":11,"text-anchor":"middle",class:"chart-label"},point.day===0?"当前":`D+${point.day}`));
  }
  return svg;
}
function renderDemoPrediction(range = 14) {
  const scenario = demoPredictionScenario(range);
  const {horizon, points} = scenario;
  demoModes.predictionRange = horizon;
  const chart = $("prediction-demo-chart"), countChart=$("prediction-demo-count-chart"), summary = $("prediction-demo-summary"), states = $("prediction-demo-states");
  if (!chart || !summary || !states) return;
  for (const button of document.querySelectorAll("button[data-prediction-range]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.predictionRange) === horizon));
  }
  const end = points.at(-1);
  const list = dashboardElement("div", "dashboard-data-list demo-scenario-summary");
  list.append(dashboardDataRow(`模拟第 ${horizon} 天成熟果数`, `${end.mature} 个`, `每棚假定 240 果，累计成熟数`),
    dashboardDataRow(`模拟第 ${horizon} 天累计上市量`, `${dashboardNumber(end.kg)} kg`, "假定成熟即可采收，每果固定 20 g"),
    dashboardDataRow("当前假设基线", `80 果 · 1.6 kg`, "虚构基线，不是实时检测"),dashboardDataRow("预测区间与可信状态","无真实区间","纯演示假设，不含模型误差或真实置信区间"));
  summary.replaceChildren(list);
  chart.replaceChildren(demoForecastChart(scenario,"harvest"));
  if(countChart)countChart.replaceChildren(demoForecastChart(scenario,"mature"));
  const timeline = dashboardElement("div", "prediction-example-states");
  for (const [label, stage, name, note] of [["T0 · 当前", "immature", "青果", "假设起点"], ["D+7 · 7 天后", "semi_ripe", "转色果", "假设阶段过渡"], ["D+14 · 14 天后", "ripe", "成熟果", "假设成熟终点"]].slice(0,horizon===7?2:3)) {
    const card = dashboardElement("div", "prediction-example-state");
    const mark=dashboardElement("span","demo-stage-mark");mark.setAttribute("data-stage",stage);mark.setAttribute("aria-hidden","true");
    card.append(mark,dashboardElement("small", "", label), dashboardElement("strong", "", name), dashboardElement("span", "", `${note} · 无实测尺寸/果重`),
      dashboardElement("span","","成熟时间：仅假定至D+14")); timeline.append(card);
  }
  states.replaceChildren(dashboardElement("small", "dashboard-mini-note", "演示数据 · 非模型预测：色标仅表示假设成熟阶段，不是同一果实连续照片；实际时间、尺寸及果重需观测验证。"), timeline);
}
function initDemoModes() {
  if (typeof document.querySelectorAll !== "function") return;
  for (const [type, render] of [["yield", renderDemoYield], ["prediction", () => renderDemoPrediction(realPredictionRange)]]) {
    const button = $(`${type}-demo-toggle`), content = $(`${type}-demo-content`);
    if (!button || !content) continue;
    content.hidden = true;
    button.textContent = "查看演示数据";
    renderDemoBrief(type);
    button.addEventListener("click", () => {
      const enabled = content.hidden;
      demoModes[type] = enabled;
      content.hidden = !enabled;
      button.setAttribute("aria-pressed", String(enabled));
      button.textContent = enabled ? "关闭演示数据" : "查看演示数据";
      if (enabled) render();
      renderDemoBrief(type);
      queueDashboardRefresh();
    });
  }
  for (const button of document.querySelectorAll("button[data-prediction-range]")) {
    button.addEventListener("click", () => renderDemoPrediction(Number(button.dataset.predictionRange)));
  }
}
function normalizeTheme(theme) { return theme === "night" ? "night" : "day"; }
function changeTheme(theme, persist = true) {
  if (!document.documentElement || typeof document.querySelectorAll !== "function") return;
  const next = normalizeTheme(theme);
  document.documentElement.dataset.theme = next;
  for (const button of document.querySelectorAll("button[data-theme-choice]")) {
    button.setAttribute("aria-pressed", String(button.dataset.themeChoice === next));
  }
  if (persist) {
    try { window.localStorage?.setItem("strawberry-theme", next); } catch { /* storage may be restricted */ }
  }
}
function initTheme() {
  if (!document.documentElement || typeof document.querySelectorAll !== "function") return;
  let initial = document.documentElement.dataset.theme;
  try { initial = window.localStorage?.getItem("strawberry-theme") || initial; } catch { /* use document default */ }
  changeTheme(initial, false);
  for (const button of document.querySelectorAll("button[data-theme-choice]")) button.addEventListener("click", () => changeTheme(button.dataset.themeChoice));
}

ui["file-input"].addEventListener("change", (event) => { loadFile(event.target.files?.[0]); event.target.value = ""; });
ui.dropzone.addEventListener("dragover", (event) => { event.preventDefault(); ui.dropzone.classList.add("dragging"); });
ui.dropzone.addEventListener("dragleave", () => ui.dropzone.classList.remove("dragging"));
ui.dropzone.addEventListener("drop", (event) => { event.preventDefault(); ui.dropzone.classList.remove("dragging"); loadFile(event.dataTransfer.files?.[0]); });
ui["load-sample"].addEventListener("click", () => {
  const sample = state.service?.samples?.[Number(ui["sample-select"].value)];
  if (sample) loadSource({name: sample.name, kind: sample.kind, url: sample.url, sampleId:sample.id, ownedURL: false, ...sampleVideoMetadata(sample)});
});
ui.interval.addEventListener("input", updateSamplingPlan);
ui["max-frames"].addEventListener("input", updateSamplingPlan);
function updateVideoPlaybackState() {
  renderMediaProgress();
  if (state.source?.kind !== "video" || !state.ready) return;
  const video = ui["source-video"];
  const playback = video.ended ? "已播完" : video.paused ? "已暂停" : "播放中";
  text("source-detail", `视频｜${observationTime(state.source.duration)} · ${playback}`);
  if (dashboardCurrent==="prediction"&&state.selected<0) void renderPredictionCurrentCrop(predictionObservationPlan(state));
}
for (const event of ["play", "pause", "ended", "timeupdate", "seeked", "loadedmetadata", "loadeddata"]) ui["source-video"].addEventListener(event, updateVideoPlaybackState);
ui.analyze.addEventListener("click", analyze);
ui.cancel.addEventListener("click", requestCancellation);
for (const id of ["show-overlay", "show-box", "show-mask", "show-confidence"]) {
  $(id)?.addEventListener("change", () => { const index = state.pendingFrameIndex >= 0 ? state.pendingFrameIndex : state.selected; if (index >= 0 && (!ui["result-canvas"].hidden || state.pendingFrameIndex >= 0)) selectFrame(index, false); });
}
ui["show-source"].addEventListener("click", ()=>showSource());
ui["export-json"].addEventListener("click", () => downloadBlob(new Blob([JSON.stringify(exportDocument(), null, 2)], {type: "application/json;charset=utf-8"}), exportName("json")));
ui["export-csv"].addEventListener("click", exportCSV);
$("export-replay-capture")?.addEventListener("click", exportReplayCapture);
function composedObservationCanvas() {
  const base = $("result-base"), overlay = ui["result-canvas"];
  if (!state.drawingReady || !base || base.hidden || overlay.hidden || base.width !== overlay.width || base.height !== overlay.height) throw new Error("暂无完整的所选观察画面");
  const combined = prepareCanvas(base.width,base.height,false);
  combined.ctx.drawImage(base,0,0); combined.ctx.drawImage(overlay,0,0);
  return combined.canvas;
}
ui["export-image"].addEventListener("click", async () => {
  if (!state.drawingReady) return;
  try { downloadBlob(await canvasBlob(composedObservationCanvas(), "image/png"), exportName("png")); }
  catch (error) { setProgress(error.message); }
});
window.addEventListener("beforeunload", () => {
  state.controller?.abort();
  if (rtsp.active) void disconnectRTSP(false);
  if (state.source?.ownedURL) URL.revokeObjectURL(state.source.url);
  for (const item of state.results) URL.revokeObjectURL(item.previewURL);
});

// Decorative glass highlights only: no media, inference state or data is touched.
function initGlassTracking() {
  if (typeof window.matchMedia !== "function" || typeof window.requestAnimationFrame !== "function" || typeof document.querySelectorAll !== "function") return;
  const fineHover = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const enabled = () => fineHover.matches && !reducedMotion.matches;
  const resets = [];
  for (const pane of document.querySelectorAll(".panel")) {
    let scheduled = null;
    let point = null;
    const reset = () => {
      if (scheduled !== null) window.cancelAnimationFrame(scheduled);
      scheduled = null;
      point = null;
      pane.classList.remove("glass-tracking");
      pane.style.removeProperty("--glow-x");
      pane.style.removeProperty("--glow-y");
    };
    const update = (event) => {
      if (!enabled() || !["mouse", "pen"].includes(event.pointerType)) return;
      point = [event.clientX, event.clientY];
      if (scheduled !== null) return;
      scheduled = window.requestAnimationFrame(() => {
        scheduled = null;
        if (!enabled() || !point) return;
        const box = pane.getBoundingClientRect();
        if (!box.width || !box.height) return;
        const percentage = (coordinate, start, size) => `${Math.max(0, Math.min(100, (coordinate - start) / size * 100)).toFixed(1)}%`;
        pane.style.setProperty("--glow-x", percentage(point[0], box.left, box.width));
        pane.style.setProperty("--glow-y", percentage(point[1], box.top, box.height));
        pane.classList.add("glass-tracking");
      });
    };
    pane.addEventListener("pointerenter", update, {passive: true});
    pane.addEventListener("pointermove", update, {passive: true});
    pane.addEventListener("pointerleave", reset, {passive: true});
    pane.addEventListener("pointercancel", reset, {passive: true});
    resets.push(reset);
  }
  const resetAll = () => resets.forEach((reset) => reset());
  for (const preference of [fineHover, reducedMotion]) {
    if (typeof preference.addEventListener === "function") preference.addEventListener("change", resetAll);
    else if (typeof preference.addListener === "function") preference.addListener(resetAll);
  }
  window.addEventListener("blur", resetAll);
}
// Third-round motion is centralized in motion.js; the legacy per-panel
// pointer-tracking glow is deliberately not initialized.
initTheme();
initDemoModes();
initRTSP();
initRunMode();
initManualReview();
initFruitInteraction();
initImageViewer();
initColorViewer();
initDashboard();
loadService();
