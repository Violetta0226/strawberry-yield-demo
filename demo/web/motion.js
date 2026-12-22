/* Shared, non-business motion layer for the three existing workspaces.
 * Uses only presentation mutations; never restarts/pauses media, changes
 * navigation permissions, computes intermediate data, or interpolates boxes.
 */
(() => {
  "use strict";
  const root = document.documentElement;
  const main = document.querySelector("main");
  const nav = document.querySelector(".nav-inner");
  if (!main || !nav || !window.MutationObserver || !window.matchMedia) return;

  const ease = "cubic-bezier(.2,.75,.25,1)";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const canAnimate = typeof Element !== "undefined" && typeof Element.prototype.animate === "function";
  const active = new Set();
  const perElement = new WeakMap();
  const lastAnimated = new WeakMap();
  const now = () => performance.now();

  // A motion is decorative, not a delayed commit: if a newer value arrives
  // rapidly, cancel the earlier effect and leave the latest real value visible.
  function animate(node, keyframes, duration = 240, minSpacing = 0) {
    if (!node || !canAnimate || reduce.matches || document.hidden || !visible(node)) return;
    const previous = perElement.get(node);
    if (previous) previous.cancel();
    const timestamp = now();
    if (minSpacing && timestamp - (lastAnimated.get(node) ?? -Infinity) < minSpacing) return;
    lastAnimated.set(node, timestamp);
    let animation;
    try { animation = node.animate(keyframes, {duration, easing: ease, fill: "none"}); }
    catch { return; }
    perElement.set(node, animation);
    active.add(animation);
    const cleanup = () => {
      active.delete(animation);
      if (perElement.get(node) === animation) perElement.delete(node);
    };
    animation.finished.then(cleanup, cleanup);
  }
  function visible(node) {
    if (!node?.isConnected || node.closest("[hidden]") || node.closest("details:not([open])")) return false;
    return node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
  }
  function cancelAll() {
    for (const animation of [...active]) animation.cancel();
    active.clear();
  }
  if (reduce.addEventListener) reduce.addEventListener("change", () => { if (reduce.matches) cancelAll(); });
  else if (reduce.addListener) reduce.addListener(() => { if (reduce.matches) cancelAll(); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancelAll(); });

  root.classList.add("motion-enhanced");

  // Exactly one indicator, aligned to the real selected button (not to a
  // click request which could be ignored while the source is still loading).
  const navButtons = [...nav.querySelectorAll("button[data-dashboard-view]")];
  if (navButtons.length) {
    const indicator = document.createElement("span");
    indicator.className = "nav-motion-indicator";
    indicator.setAttribute("aria-hidden", "true");
    nav.append(indicator);
    nav.classList.add("motion-ready");
    let navQueued = false;
    let oldGeometry = "";
    function updateNav() {
      navQueued = false;
      const selected = navButtons.find(button => button.getAttribute("aria-pressed") === "true");
      if (!selected || !visible(nav)) { indicator.classList.remove("is-visible"); return; }
      const area = nav.getBoundingClientRect(), item = selected.getBoundingClientRect();
      const left = Math.round((item.left - area.left + nav.scrollLeft - nav.clientLeft) * 10) / 10;
      const width = Math.round(item.width * 10) / 10;
      if (width <= 0) { indicator.classList.remove("is-visible"); return; }
      const geometry = `${left}/${width}`;
      if (geometry !== oldGeometry) {
        indicator.style.setProperty("--nav-indicator-x", `${left}px`);
        indicator.style.setProperty("--nav-indicator-width", `${width}px`);
        oldGeometry = geometry;
      }
      indicator.classList.add("is-visible");
    }
    function scheduleNav() {
      if (!navQueued) { navQueued = true; requestAnimationFrame(updateNav); }
    }
    const navObserver = new MutationObserver(records => {
      // Dashboard refreshes may set identical ARIA values for every frame.
      // Ignore those attribute writes without forcing a layout measurement.
      if (records.some(record => record.oldValue !== record.target.getAttribute("aria-pressed"))) scheduleNav();
    });
    for (const button of navButtons) navObserver.observe(button, {attributeOldValue: true, attributeFilter: ["aria-pressed"]});
    if (window.ResizeObserver) {
      const resize = new ResizeObserver(scheduleNav);
      resize.observe(nav);
      for (const button of navButtons) resize.observe(button);
    }
    window.addEventListener("resize", scheduleNav, {passive: true});
    document.fonts?.ready.then(scheduleNav, () => {});
    updateNav();
    requestAnimationFrame(() => requestAnimationFrame(() => nav.classList.add("motion-nav-live")));
  }

  // Scope observers to the three nav sections and a small, fixed set of chart
  // hosts. Hidden workspaces can continue decoding and updating silently.
  const sections = [...main.querySelectorAll("[data-dashboard-section]")];
  const chartHosts = ["reference-chart", "reference-size-chart", "yield-series", "prediction-demo-chart", "prediction-demo-count-chart", "prediction-real-mature-chart", "prediction-real-harvest-chart", "prediction-brief",
    "dash-maturity-chart", "dash-series-chart"].map(id => document.getElementById(id)).filter(Boolean);
  const shownCharts = new WeakSet();
  let chartQueued = false;
  function revealChart(svg) {
    if (shownCharts.has(svg) || !visible(svg)) return;
    shownCharts.add(svg);
    if (reduce.matches || document.hidden) return;
    // Dash the existing measured / explicitly simulated geometry; no points,
    // paths, coordinates, fills, or data labels are manufactured or rewritten.
    for (const path of svg.querySelectorAll(".chart-path")) {
      if (typeof path.getTotalLength !== "function") continue;
      let length;
      try { length = Number(path.getAttribute("pathLength")) || path.getTotalLength(); }
      catch { continue; }
      if (!Number.isFinite(length) || length <= 0) continue;
      const dash = `${length} ${length}`;
      animate(path, [{strokeDasharray: dash, strokeDashoffset: `${length}`},
        {strokeDasharray: dash, strokeDashoffset: "0"}], 300);
    }
    // A measured distribution / isolated single point has no trend line to
    // draw. Its existing dots may simply become visible once.
    for (const dot of svg.querySelectorAll(".chart-point,.chart-dot,.maturity-ring,.histogram-bar"))
      animate(dot, [{opacity: .45}, {opacity: 1}], 240);
  }
  function revealVisibleCharts() {
    chartQueued = false;
    if (document.hidden || reduce.matches) return;
    for (const host of chartHosts) {
      if (!visible(host)) continue;
      for (const svg of host.querySelectorAll("svg.dashboard-chart")) revealChart(svg);
    }
  }
  function scheduleCharts() {
    if (!chartQueued) { chartQueued = true; requestAnimationFrame(revealVisibleCharts); }
  }
  const chartObserver = new MutationObserver(scheduleCharts);
  for (const host of chartHosts) chartObserver.observe(host, {childList: true});
  for (const id of ["yield-demo-content", "prediction-demo-content"]) {
    const container = document.getElementById(id);
    if (container) chartObserver.observe(container, {attributeFilter: ["hidden"]});
  }
  // Details disclosure is another genuine visibility change, but no scanning
  // of an entire document subtree on each mutation is needed.
  main.addEventListener("toggle", event => { if (event.target.open) scheduleCharts(); }, true);

  let currentView = main.dataset.dashboardCurrent;
  const pageObserver = new MutationObserver(() => {
    const next = main.dataset.dashboardCurrent;
    if (next === currentView) return;
    currentView = next;
    for (const section of sections) {
      if (!section.hidden && section.dataset.dashboardSection.split(/\s+/).includes(next)) {
        animate(section, [{opacity: .78, transform: "translateY(5px)"}, {opacity: 1, transform: "translateY(0)"}], 260);
      } else {
        perElement.get(section)?.cancel();
      }
    }
    scheduleCharts();
  });
  pageObserver.observe(main, {attributeFilter: ["data-dashboard-current"]});

  // Subtle but honest numbers: never count up/down through invented values.
  // The app commits the actual text immediately, and we animate only opacity.
  const numericIds = ["video-total", "visible-total", "inspection-unique", "inspection-visible", "stats-total", "stats-green", "stats-turning", "stats-ripe", "stats-other",
    "metric-count", "metric-maturity", "metric-size", "metric-markers", "observation-value", "inference-fps",
    "yield-reference-size", "yield-reference-weight"];
  const numericTargets = numericIds.map(id => document.getElementById(id)).filter(Boolean);
  const numericPrevious = new WeakMap(numericTargets.map(node => [node, node.textContent.trim()]));
  const containsNumber = text => /[0-9]/.test(text);
  const numericObserver = new MutationObserver(records => {
    const changed = new Set();
    for (const record of records) {
      const owner = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
      if (numericPrevious.has(owner)) changed.add(owner);
    }
    for (const node of changed) {
      const next = node.textContent.trim(), previous = numericPrevious.get(node);
      numericPrevious.set(node, next);
      if (next !== previous && containsNumber(next)) animate(node, [{opacity: .65}, {opacity: 1}], 200, 260);
    }
  });
  for (const node of numericTargets) numericObserver.observe(node, {childList: true, characterData: true, subtree: true});
  // Simulated summaries are replaced as small blocks by the app, with explicit
  // labels intact. Animate only changed numbers, once the block is visible.
  const summaryHosts = ["yield-demo-summary", "prediction-demo-summary", "yield-brief", "prediction-brief"]
    .map(id => document.getElementById(id)).filter(Boolean);
  const summaryPrevious = new WeakMap(summaryHosts.map(host => [host, host.textContent.trim()]));
  const summaryObserver = new MutationObserver(records => {
    for (const host of new Set(records.map(record => record.target))) {
      const text = host.textContent.trim(), previous = summaryPrevious.get(host);
      summaryPrevious.set(host, text);
      if (text === previous || !visible(host)) continue;
      for (const value of host.querySelectorAll(".dashboard-data-value,.brief-line>strong")) {
        if (containsNumber(value.textContent)) animate(value, [{opacity: .7}, {opacity: 1}], 200, 260);
      }
    }
  });
  for (const host of summaryHosts) summaryObserver.observe(host, {childList: true});

  const strip = document.getElementById("frame-strip");
  if (strip) {
    let selected = strip.querySelector("button[aria-pressed=true]");
    const frameObserver = new MutationObserver(() => {
      const next = strip.querySelector("button[aria-pressed=true]");
      if (selected === next) return;
      selected = next;
      if (next) animate(next, [{opacity: .68}, {opacity: 1}], 200, 240);
    });
    frameObserver.observe(strip, {childList: true, subtree: true, attributeFilter: ["aria-pressed"]});
  }

  const canvas = document.getElementById("result-canvas");
  if (canvas) {
    const frameRevealObserver = new MutationObserver(records => {
      if (canvas.hidden || canvas.getAttribute("aria-busy") !== "false") {
        perElement.get(canvas)?.cancel();
        return;
      }
      // Draw is finished; never fade an intermediate empty or stale canvas.
      // The export control is enabled only while the app has a drawn frame.
      if (records.some(record => record.attributeName === "aria-busy" && record.oldValue === "true") &&
          !document.getElementById("export-image")?.disabled) {
        animate(canvas, [{opacity: .77}, {opacity: 1}], 210, 240);
      }
    });
    frameRevealObserver.observe(canvas, {attributeOldValue: true, attributeFilter: ["aria-busy", "hidden"]});
  }
  // Only the inspector slides; the retained media must never fade to an empty state.
  const inspector = document.getElementById("fruit-inspector");
  if (inspector) {
    const inspectorObserver = new MutationObserver(records=>{
      if (inspector.hidden) {perElement.get(inspector)?.cancel();return;}
      if (records.some(record=>record.oldValue!==null)) animate(inspector,[{opacity:.72,transform:"translateX(7px)"},{opacity:1,transform:"translateX(0)"}],260);
    });
    inspectorObserver.observe(inspector,{attributeOldValue:true,attributeFilter:["hidden"]});
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleCharts(); });
  scheduleCharts();
})();
