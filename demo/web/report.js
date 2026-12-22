/* Optional selected-frame PDF download. Keep reports separate from model inference. */
(() => {
  "use strict";
  const button = document.getElementById("report-pdf");
  const jsonButton = document.getElementById("export-json");
  if (!button || !jsonButton || typeof exportDocument !== "function") return;
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.className = "report-status";
  status.style.fontSize = "12px";
  status.style.color = "var(--muted)";
  button.parentElement?.append(status);
  let running = false;
  const sync = () => { button.disabled = running || jsonButton.disabled; };
  new MutationObserver(sync).observe(jsonButton, {attributes: true, attributeFilter: ["disabled"]});
  sync();

  function selectedFrame(document) {
    const frames = Array.isArray(document.frames) ? document.frames : [];
    return frames.find(frame => frame?.context?.frame_index === document.selected_frame_index) || frames.at(-1);
  }

  function makeDocument(record) {
    const frame = selectedFrame(record);
    if (!frame || !["ok", "unavailable"].includes(frame.status)) {
      throw new Error("当前没有可报告的采样帧；请先完成一次实际分析或已确认结果回放。");
    }
    // Copy only the selected frame's small report fields. Masks, geometry and
    // complete inference payload remain in the unchanged JSON export.
    const objects = (frame.objects || []).map(object => ({id: object.id, label: object.label,
      confidence: object.confidence, maturity: object.maturity, measurements: object.measurements || []}));
    const summary = {schema_version: 1, run_mode: record.run_mode || "real", provenance: record.provenance || null,
      exported_at: record.exported_at, source: record.source, completed_frames: record.frames.length,
      error_count: Array.isArray(record.errors) ? record.errors.length : 0,
      frame: {status: frame.status, context: frame.context, adapter: frame.adapter || record.adapter, objects,
        marker_count: (frame.markers || []).length},
      reviews: Array.isArray(record.reviews) ? record.reviews.filter(review => review.frame_index === frame.context.frame_index) : [],
      image_jpeg: null};
    // The observation is now two synchronized canvases: opaque source frame
    // and transparent inference overlay. Composite them for export only;
    // CSS color preview is never baked into this report.
    const original = document.getElementById("result-canvas");
    const base = document.getElementById("result-base");
    const imageExport = document.getElementById("export-image");
    if (record.selected_frame_index === frame.context.frame_index && original && !original.hidden && base && !base.hidden && !imageExport?.disabled && original.width && original.height && base.width === original.width && base.height === original.height) {
      try {
        const scale = Math.min(1, 1000 / Math.max(original.width, original.height));
        const preview = document.createElement("canvas");
        preview.width = Math.max(1, Math.round(original.width * scale));
        preview.height = Math.max(1, Math.round(original.height * scale));
        const ctx = preview.getContext("2d");
        ctx.drawImage(base, 0, 0, preview.width, preview.height);
        ctx.drawImage(original, 0, 0, preview.width, preview.height);
        summary.image_jpeg = preview.toDataURL("image/jpeg", .78).split(",")[1];
      } catch { /* the report will explicitly show no saved observation image */ }
    }
    return summary;
  }

  button.addEventListener("click", async () => {
    if (running) return;
    running = true;
    sync();
    status.textContent = "正在生成单页报告…";
    try {
      const summary = makeDocument(exportDocument());
      const response = await fetch("/api/report", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(summary), cache: "no-store"
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "PDF 报告生成失败");
      }
      const blob = await response.blob();
      if (blob.type !== "application/pdf") throw new Error("服务未返回 PDF 文件");
      const url = URL.createObjectURL(blob);
      const download = document.createElement("a");
      download.href = url;
      download.download = "strawberry-observation.pdf";
      document.body.append(download);
      download.click();
      download.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      status.textContent = "单页 PDF 已生成 · 所选采样帧";
    } catch (error) {
      status.textContent = error?.message || "报告不可用，请查看 JSON / CSV 导出。";
    } finally { running = false; sync(); }
  });
})();
