import {
  formatClock,
  formatDuration,
  niceTickStep,
  parseTrace,
} from "./trace-parser.mjs";
import {
  buildStageAssignments,
  buildScheduleView,
  deriveStageName,
  filterScheduleViewByStages,
  resolveStageName,
  trackHasActivityInRange,
} from "./schedule-model.mjs";
import { buildDagModel } from "./dag-model.mjs";
import { createDagView } from "./dag-view.mjs";
import {
  fetchRayOperatorOrder,
  selectRayOperatorOrder,
  shouldUseRayDashboardProxy,
} from "./ray-data-api.mjs";
import { parseRayJobUrl } from "./ray-job-url.mjs";

const PROCESS_HEADER_HEIGHT = 44;
const MIN_ZOOM_DURATION = 10;
const FILE_SIZE_LIMIT = 100 * 1024 * 1024;
const MAX_DPR = 2;
const DEFAULT_DETAIL_HEIGHT = 190;
const MIN_DETAIL_HEIGHT = 100;
const MIN_TIMELINE_HEIGHT = 220;
const PANEL_KEYBOARD_STEP = 20;
const OVERVIEW_MOUSE_DRAG_THRESHOLD = 1;
const OVERVIEW_TOUCH_DRAG_THRESHOLD = 6;

const refs = {
  pageHeader: document.querySelector(".page-header"),
  rayImportBar: document.querySelector("#rayImportBar"),
  rayImportForm: document.querySelector("#rayImportForm"),
  rayJobUrlInput: document.querySelector("#rayJobUrlInput"),
  rayJobLoadButton: document.querySelector("#rayJobLoadButton"),
  rayJobRefreshButton: document.querySelector("#rayJobRefreshButton"),
  rayImportStatus: document.querySelector("#rayImportStatus"),
  timelinePageContent: document.querySelector(
    ".timeline-page > .container-fluid",
  ),
  fileInput: document.querySelector("#fileInput"),
  headerUploadButton: document.querySelector("#headerUploadButton"),
  emptyUploadButton: document.querySelector("#emptyUploadButton"),
  searchInput: document.querySelector("#searchInput"),
  searchResult: document.querySelector("#searchResult"),
  summaryButton: document.querySelector("#summaryButton"),
  summaryPopover: document.querySelector("#summaryPopover"),
  summaryCloseButton: document.querySelector("#summaryCloseButton"),
  summaryFileName: document.querySelector("#summaryFileName"),
  summaryFileMeta: document.querySelector("#summaryFileMeta"),
  summaryJob: document.querySelector("#summaryJob"),
  summaryDuration: document.querySelector("#summaryDuration"),
  summaryNodesLabel: document.querySelector("#summaryNodesLabel"),
  summaryNodes: document.querySelector("#summaryNodes"),
  summaryWorkersLabel: document.querySelector("#summaryWorkersLabel"),
  summaryWorkers: document.querySelector("#summaryWorkers"),
  summaryEvents: document.querySelector("#summaryEvents"),
  eventMixSection: document.querySelector("#eventMixSection"),
  eventMix: document.querySelector("#eventMix"),
  viewTabs: [...document.querySelectorAll(".view-tab")],
  statGrid: document.querySelector("#statGrid"),
  workerTabCount: document.querySelector("#workerTabCount"),
  datasetTabCount: document.querySelector("#datasetTabCount"),
  scheduleTabCount: document.querySelector("#scheduleTabCount"),
  dagTabCount: document.querySelector("#dagTabCount"),
  jobStat: document.querySelector("#jobStat"),
  durationStat: document.querySelector("#durationStat"),
  nodeStatLabel: document.querySelector("#nodeStatLabel"),
  nodeStat: document.querySelector("#nodeStat"),
  workerStatLabel: document.querySelector("#workerStatLabel"),
  workerStat: document.querySelector("#workerStat"),
  eventStat: document.querySelector("#eventStat"),
  timelineCard: document.querySelector("#timelineCard"),
  fitButton: document.querySelector("#fitButton"),
  rangeZoomButton: document.querySelector("#rangeZoomButton"),
  zoomInButton: document.querySelector("#zoomInButton"),
  zoomOutButton: document.querySelector("#zoomOutButton"),
  viewWindow: document.querySelector("#viewWindow"),
  viewHint: document.querySelector("#viewHint"),
  nodeFilterControl: document.querySelector("#nodeFilterControl"),
  nodeFilter: document.querySelector("#nodeFilter"),
  eventTypeFilter: document.querySelector("#eventTypeFilter"),
  timelineToolbar: document.querySelector("#timelineToolbar"),
  timelineFrame: document.querySelector("#timelineFrame"),
  dagView: document.querySelector("#dagView"),
  scheduleGuide: document.querySelector("#scheduleGuide"),
  scheduleStageSummary: document.querySelector("#scheduleStageSummary"),
  trackCount: document.querySelector("#trackCount"),
  trackSidebar: document.querySelector("#trackSidebar"),
  trackLabels: document.querySelector("#trackLabels"),
  trackLabelViewport: document.querySelector("#trackLabelViewport"),
  timelineScroll: document.querySelector("#timelineScroll"),
  timelineSpacer: document.querySelector("#timelineSpacer"),
  rulerCanvas: document.querySelector("#rulerCanvas"),
  timelineCanvas: document.querySelector("#timelineCanvas"),
  minimapCanvas: document.querySelector("#minimapCanvas"),
  emptyState: document.querySelector("#emptyState"),
  dropOverlay: document.querySelector("#dropOverlay"),
  detailPanel: document.querySelector("#detailPanel"),
  panelResizer: document.querySelector("#panelResizer"),
  detailCloseButton: document.querySelector("#detailCloseButton"),
  detailEmpty: document.querySelector("#detailEmpty"),
  detailContent: document.querySelector("#detailContent"),
  detailSwatch: document.querySelector("#detailSwatch"),
  detailName: document.querySelector("#detailName"),
  detailGrid: document.querySelector("#detailGrid"),
  argumentGrid: document.querySelector("#argumentGrid"),
  tooltip: document.querySelector("#tooltip"),
  toast: document.querySelector("#toast"),
};

const dagView = createDagView(refs.dagView);

const state = {
  analysis: null,
  alternativeViews: null,
  viewMode: "schedule",
  view: { start: 0, end: 1 },
  selectedId: null,
  selectedEvent: null,
  hoveredId: null,
  hiddenTracks: new Set(),
  collapsedProcesses: new Set(),
  expandedScheduleTracks: new Set(),
  selectedScheduleStages: new Set(),
  matchedIds: null,
  rows: [],
  hits: [],
  pointer: null,
  drag: null,
  rangeDrag: null,
  rangeSelection: null,
  overviewDrag: null,
  overviewSelection: null,
  panelDrag: null,
  rangeZoomActive: false,
  toastTimer: null,
  fileSize: 0,
  traceRevision: 0,
  rayImportUrl: "",
  renderQueued: false,
};

function escapeText(value) {
  return String(value ?? "");
}

function setText(element, value) {
  element.textContent = escapeText(value);
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${
    units[exponent]
  }`;
}

function packEvents(events) {
  const packed = events.map((event) => ({ ...event, depth: 0 }));
  const sorted = packed.sort(
    (left, right) =>
      left.start - right.start ||
      right.duration - left.duration ||
      left.index - right.index,
  );
  const laneEnds = [];
  let maxDepth = 1;

  for (const event of sorted) {
    let lane = laneEnds.findIndex(
      (laneEnd) => laneEnd <= event.start + 0.001,
    );

    if (lane === -1) {
      lane = laneEnds.length;
    }

    event.depth = lane;
    laneEnds[lane] = event.end;
    maxDepth = Math.max(maxDepth, lane + 1);
  }

  packed.sort(
    (left, right) =>
      left.start - right.start ||
      left.depth - right.depth ||
      left.index - right.index,
  );

  return {
    events: packed,
    maxDepth,
    height: Math.max(50, maxDepth * 22 + 9),
  };
}

function taskCount(events) {
  return new Set(
    events.map((event) => event.args?.task_id).filter(Boolean),
  ).size;
}

function buildAlternativeViews(analysis, options = {}) {
  const datasets = new Map();
  const stageAssignments = buildStageAssignments(analysis.events);

  for (const event of analysis.events) {
    event.stageName = resolveStageName(event, stageAssignments);
  }

  for (const event of analysis.events) {
    const stage = event.stageName;
    if (!datasets.has(stage)) {
      datasets.set(stage, []);
    }
    datasets.get(stage).push(event);
  }

  const datasetTracks = [...datasets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([stage, events], index) => {
      const packed = packEvents(events);
      const nodes = [...new Set(events.map((event) => event.pid))];
      const namedActors = new Set(
        events
          .map((event) => event.args?.actor_id)
          .filter((actorId) => Boolean(actorId)),
      );

      return {
        key: `dataset:${stage}`,
        pid: "dataset-view",
        tid: index,
        name: stage,
        fullName: stage,
        description: `${taskCount(events)} tasks · ${
          events.length
        } events · ${nodes.length} nodes · ${namedActors.size} actors`,
        events: packed.events,
        maxDepth: packed.maxDepth,
        height: packed.height,
      };
    });

  const schedule = buildScheduleView(analysis, { stageAssignments });

  return {
    worker: {
      hint: "By Node / worker thread",
      firstLabel: "Nodes",
      firstValue: analysis.summary.processCount,
      secondLabel: "Workers",
      secondValue: analysis.summary.trackCount,
      tabCount: analysis.summary.trackCount,
    },
    dataset: {
      groups: [
        {
          pid: "dataset-view",
          badge: String(datasetTracks.length),
          name: "Ray Data stages",
          tracks: datasetTracks,
        },
      ],
      hint: "Inferred from operator stage",
      firstLabel: "Datasets",
      firstValue: datasetTracks.length,
      secondLabel: "Tasks",
      secondValue: taskCount(analysis.events),
      tabCount: datasetTracks.length,
    },
    schedule,
    dag: buildDagModel(analysis, {
      scheduleView: schedule,
      operatorOrder: options.operatorOrder,
    }),
  };
}

function installAnalysis(
  analysis,
  {
    fileSize = 0,
    operatorOrder = null,
    alternativeViews = null,
    preserveView = false,
  } = {},
) {
  const previousViewMode = state.viewMode;
  state.analysis = analysis;
  state.alternativeViews =
    alternativeViews ||
    buildAlternativeViews(analysis, {
      operatorOrder,
    });
  dagView.setModel(state.alternativeViews.dag);
  state.fileSize = fileSize;
  state.view = { start: analysis.start, end: analysis.end };
  resetTraceUi();
  if (preserveView) {
    state.viewMode = previousViewMode;
  }
  populateFilters();
  updateSummary();
  refs.emptyState.hidden = true;
  refs.timelineCard.classList.add("has-trace");
  setText(refs.searchResult, `${analysis.events.length} events`);
  queueRender(true);
}

async function hydrateRayOperatorOrder({
  analysis,
  schedule,
  revision,
}) {
  const jobId = analysis.summary.jobId;
  if (!jobId || jobId === "—") {
    return;
  }

  try {
    const apiOrder = await fetchRayOperatorOrder({
      jobId,
      traceStages: schedule.groups.map((group) => group.name),
    });
    if (!apiOrder || revision !== state.traceRevision) {
      return;
    }

    const dag = buildDagModel(analysis, {
      scheduleView: schedule,
      operatorOrder: apiOrder.operatorOrder,
    });
    state.alternativeViews = {
      ...state.alternativeViews,
      dag,
    };
    dagView.setModel(dag);
    updateSummary();
    if (state.viewMode === "dag") {
      updateDagSearchResult();
    }
  } catch (error) {
    console.warn("Ray Dashboard operator order unavailable; using fallback.", error);
  }
}

function setRayImportStatus(message, tone = "") {
  setText(refs.rayImportStatus, message);
  refs.rayImportStatus.classList.toggle("is-error", tone === "error");
  refs.rayImportStatus.classList.toggle("is-success", tone === "success");
}

function setRayImportBusy(busy) {
  refs.rayJobUrlInput.readOnly = busy;
  refs.rayJobLoadButton.disabled = busy;
  refs.rayJobRefreshButton.disabled = busy || !state.rayImportUrl;
}

function formatImportTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return new Date().toLocaleTimeString("zh-CN", { hour12: false });
  }
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

async function importRayJobUrl(rawUrl, { preserveView = false } = {}) {
  let parsedUrl;
  try {
    parsedUrl = parseRayJobUrl(rawUrl);
  } catch (error) {
    setRayImportStatus(error.message, "error");
    showToast(error.message, true);
    return false;
  }

  refs.rayJobUrlInput.value = parsedUrl.dashboardUrl;
  state.rayImportUrl = parsedUrl.dashboardUrl;
  setRayImportBusy(true);
  setRayImportStatus(`Loading job ${parsedUrl.jobId}...`);

  try {
    const response = await fetch("./api/ray/import", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url: parsedUrl.dashboardUrl }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        payload.error || `Ray snapshot request failed (${response.status})`,
      );
    }

    const jobId = payload.jobId || parsedUrl.jobId;
    const analysis = parseTrace(payload.timeline, {
      fileName: `ray-job-${jobId}-live.json`,
    });
    const alternativeViews = buildAlternativeViews(analysis);
    const selectedOrder = selectRayOperatorOrder(
      payload.datasets,
      alternativeViews.schedule.groups.map((group) => group.name),
      jobId,
    );

    if (selectedOrder) {
      alternativeViews.dag = buildDagModel(analysis, {
        scheduleView: alternativeViews.schedule,
        operatorOrder: selectedOrder.operatorOrder,
      });
    }

    installAnalysis(analysis, {
      fileSize: Number(payload.timelineBytes) || 0,
      alternativeViews,
      preserveView,
    });
    state.rayImportUrl = payload.dashboardUrl || parsedUrl.dashboardUrl;
    refs.rayJobUrlInput.value = state.rayImportUrl;
    try {
      localStorage.setItem("ray-job-ui:last-url", state.rayImportUrl);
    } catch {
      // localStorage may be disabled; the URL remains available for this load.
    }

    const jobState = String(payload.job?.status || "Loaded");
    setRayImportStatus(
      `${jobState} · refreshed ${formatImportTime(payload.fetchedAt)}`,
      "success",
    );
    showToast(
      `Ray Job ${jobId} 已刷新：${analysis.events.length} 个事件，${
        analysis.summary.processCount
      } 个 Node。`,
    );
    return true;
  } catch (error) {
    const message = error.message || "无法加载 Ray Job 快照。";
    setRayImportStatus(message, "error");
    showToast(message, true);
    return false;
  } finally {
    setRayImportBusy(false);
  }
}

async function initializeRayJobImport() {
  if (!shouldUseRayDashboardProxy()) {
    return;
  }

  refs.rayImportBar.hidden = false;
  try {
    const lastUrl = localStorage.getItem("ray-job-ui:last-url");
    if (lastUrl) {
      refs.rayJobUrlInput.value = lastUrl;
    }
  } catch {
    // Ignore unavailable localStorage and keep the empty input.
  }

  try {
    const response = await fetch("./api/health", {
      headers: { Accept: "application/json" },
    });
    const health = await response.json();
    if (!response.ok || !health.rayJobUrlImport) {
      setRayImportStatus(
        "Proxy disabled · set RAY_DASHBOARD_BASE_URL in .env.local",
        "error",
      );
      refs.rayJobLoadButton.disabled = true;
      return;
    }
    setRayImportStatus("Paste a complete Ray Job URL");
  } catch {
    setRayImportStatus("Local Ray proxy unavailable", "error");
    refs.rayJobLoadButton.disabled = true;
  }
}

function activeGroups() {
  if (!state.analysis || !state.alternativeViews) {
    return [];
  }
  if (state.viewMode === "dataset") {
    return state.alternativeViews.dataset.groups;
  }
  if (state.viewMode === "schedule") {
    return filteredScheduleView().groups;
  }
  return state.analysis.processes;
}

function filteredScheduleView() {
  return filterScheduleViewByStages(
    state.alternativeViews.schedule,
    state.selectedScheduleStages,
  );
}

function showToast(message, isError = false) {
  window.clearTimeout(state.toastTimer);
  setText(refs.toast, message);
  refs.toast.classList.toggle("error", isError);
  refs.toast.hidden = false;
  state.toastTimer = window.setTimeout(() => {
    refs.toast.hidden = true;
  }, isError ? 6500 : 3800);
}

function setSummaryOpen(open) {
  refs.summaryPopover.hidden = !open;
  refs.summaryButton.setAttribute("aria-expanded", String(open));
  refs.summaryButton.classList.toggle("active", open);
  if (open) {
    refs.summaryCloseButton.focus({ preventScroll: true });
  }
}

function setSearchExpanded(expanded) {
  const active = Boolean(expanded);
  refs.pageHeader.classList.toggle("search-active", active);
  refs.statGrid.setAttribute("aria-hidden", String(active));
}

function openFilePicker() {
  refs.fileInput.click();
}

function viewDuration() {
  return Math.max(1, state.view.end - state.view.start);
}

function fullDuration() {
  return Math.max(1, state.analysis?.duration || 1);
}

function fitView() {
  if (!state.analysis) {
    return;
  }
  setRangeZoomActive(false);
  state.view = {
    start: state.analysis.start,
    end: state.analysis.end,
  };
  queueRender();
}

function setRangeZoomActive(active) {
  state.rangeZoomActive = Boolean(active && state.analysis);
  state.rangeDrag = null;
  state.rangeSelection = null;
  refs.rangeZoomButton.classList.toggle("active", state.rangeZoomActive);
  refs.rangeZoomButton.setAttribute(
    "aria-pressed",
    String(state.rangeZoomActive),
  );
  refs.timelineCanvas.classList.toggle(
    "range-zoom",
    state.rangeZoomActive,
  );
  refs.timelineCanvas.style.cursor = state.rangeZoomActive
    ? "crosshair"
    : "grab";
  queueRender();
}

function clampView(view) {
  if (!state.analysis) {
    return view;
  }

  const traceStart = state.analysis.start;
  const traceEnd = state.analysis.end;
  const traceDuration = fullDuration();
  let duration = clamp(view.end - view.start, MIN_ZOOM_DURATION, traceDuration);

  if (duration >= traceDuration - 0.001) {
    return { start: traceStart, end: traceEnd };
  }

  let start = clamp(view.start, traceStart, traceEnd - duration);
  let end = start + duration;

  if (end > traceEnd) {
    end = traceEnd;
    start = end - duration;
  }

  return { start, end };
}

function detailPanelLimits() {
  const stackHeight =
    refs.timelinePageContent.clientHeight -
    refs.pageHeader.getBoundingClientRect().height;
  const resizerHeight = refs.panelResizer.getBoundingClientRect().height;
  const maximum = Math.max(
    MIN_DETAIL_HEIGHT,
    stackHeight - resizerHeight - MIN_TIMELINE_HEIGHT,
  );

  return { minimum: MIN_DETAIL_HEIGHT, maximum };
}

function applyDetailPanelHeight(height) {
  const { minimum, maximum } = detailPanelLimits();
  const nextHeight = clamp(Number(height) || DEFAULT_DETAIL_HEIGHT, minimum, maximum);
  refs.timelinePageContent.style.setProperty(
    "--detail-panel-height",
    `${nextHeight}px`,
  );
  refs.panelResizer.setAttribute("aria-valuemin", String(minimum));
  refs.panelResizer.setAttribute("aria-valuemax", String(Math.round(maximum)));
  refs.panelResizer.setAttribute("aria-valuenow", String(Math.round(nextHeight)));
  queueRender();
  return nextHeight;
}

function clampDetailPanelHeight() {
  if (!panelResizeEnabled()) {
    return;
  }
  const currentHeight = refs.detailPanel.getBoundingClientRect().height;
  applyDetailPanelHeight(currentHeight || DEFAULT_DETAIL_HEIGHT);
}

function zoomAt(factor, anchorRatio = 0.5) {
  if (!state.analysis) {
    return;
  }
  const currentDuration = viewDuration();
  const anchorTime = state.view.start + currentDuration * anchorRatio;
  const nextDuration = currentDuration * factor;
  state.view = clampView({
    start: anchorTime - nextDuration * anchorRatio,
    end: anchorTime + nextDuration * (1 - anchorRatio),
  });
  queueRender();
}

function filterVisibleEvents(events) {
  const eventType = refs.eventTypeFilter.value;
  if (!eventType || eventType === "all") {
    return events;
  }
  return events.filter((event) => event.name === eventType);
}

function displayTrack(track) {
  if (
    state.viewMode !== "schedule" ||
    !track.expandable ||
    !state.expandedScheduleTracks.has(track.key)
  ) {
    return track;
  }

  return {
    ...track,
    events: track.expandedEvents,
    height: track.expandedHeight,
  };
}

function buildRows() {
  if (!state.analysis) {
    return [];
  }

  const nodeValue =
    state.viewMode === "worker" ? refs.nodeFilter.value : "all";
  const rows = [];

  for (const process of activeGroups()) {
    if (nodeValue !== "all" && String(process.pid) !== nodeValue) {
      continue;
    }

    rows.push({
      type: "process",
      process,
      height: PROCESS_HEADER_HEIGHT,
    });

    if (state.collapsedProcesses.has(process.pid)) {
      if (state.viewMode === "schedule" && process.summaryTrack) {
        rows.push({
          type: "track",
          process,
          track: process.summaryTrack,
          height: process.summaryTrack.height,
        });
      }
      continue;
    }

    for (const track of process.tracks) {
      if (
        state.viewMode === "schedule" &&
        track.actorId &&
        !trackHasActivityInRange(track, state.view.start, state.view.end)
      ) {
        continue;
      }
      const visibleTrack = displayTrack(track);
      rows.push({
        type: "track",
        process,
        track: visibleTrack,
        height: visibleTrack.height,
      });
    }
  }

  return rows;
}

function visibleTrackCount() {
  return state.rows.filter(
    (row) =>
      row.type === "track" && !state.hiddenTracks.has(row.track.key),
  ).length;
}

function createIcon(className) {
  const icon = document.createElement("i");
  icon.className = className;
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

function createTrackLabels() {
  const totalHeight = state.rows.reduce(
    (total, row) => total + row.height,
    0,
  );
  const viewportHeight = Math.max(1, refs.trackSidebar.clientHeight);
  const contentHeight = Math.max(totalHeight, viewportHeight);
  const scrollTop = clamp(
    refs.trackSidebar.scrollTop,
    0,
    Math.max(0, totalHeight - viewportHeight),
  );

  refs.trackLabels.style.height = `${contentHeight}px`;
  refs.trackLabelViewport.style.height = `${Math.min(
    viewportHeight,
    contentHeight,
  )}px`;
  refs.trackLabelViewport.replaceChildren();

  let y = -scrollTop;

  for (const row of state.rows) {
    const rowTop = y;
    const rowBottom = y + row.height;

    if (rowBottom < 0 || rowTop > viewportHeight) {
      y += row.height;
      continue;
    }

    if (row.type === "process") {
      const element = document.createElement("div");
      element.className = "process-label";
      element.style.top = `${rowTop}px`;
      element.style.height = `${row.height}px`;

      const toggle = document.createElement("button");
      toggle.className =
        "btn btn-sm btn-icon btn-ghost-secondary process-toggle";
      toggle.type = "button";
      const collapsed = state.collapsedProcesses.has(row.process.pid);
      toggle.replaceChildren(
        createIcon(
          collapsed ? "ti ti-chevron-right" : "ti ti-chevron-down",
        ),
      );
      toggle.title = collapsed
        ? "展开分组"
        : "折叠分组";
      toggle.setAttribute("aria-label", toggle.title);
      toggle.addEventListener("click", () => {
        if (state.collapsedProcesses.has(row.process.pid)) {
          state.collapsedProcesses.delete(row.process.pid);
        } else {
          state.collapsedProcesses.add(row.process.pid);
        }
        queueRender(true);
      });

      const name = document.createElement("span");
      name.className = "process-name";
      setText(name, row.process.name);
      name.title = row.process.name;

      const pid = document.createElement("span");
      pid.className = "process-pid badge bg-secondary-lt";
      setText(pid, row.process.badge ?? row.process.pid);

      element.append(toggle, name, pid);
      refs.trackLabelViewport.append(element);
      y += row.height;
      continue;
    }

    const summary = row.track.summary === true;
    const hidden =
      !summary && state.hiddenTracks.has(row.track.key);
    const element = document.createElement("div");
    element.className = `track-label${hidden ? " hidden-track" : ""}${
      summary ? " summary-track-label" : ""
    }`;
    element.style.top = `${rowTop}px`;
    element.style.height = `${row.height}px`;

    const copy = document.createElement("span");
    copy.className = "track-copy";

    const name = document.createElement("span");
    name.className = "track-name";
    setText(name, row.track.name);
    name.title = row.track.fullName || row.track.name;

    const meta = document.createElement("span");
    meta.className = "track-meta";
    setText(
      meta,
      row.track.description ||
        `tid ${row.track.tid} · ${row.track.events.length} events · ${
          row.track.maxDepth
        } lane${row.track.maxDepth === 1 ? "" : "s"}`,
    );

    copy.append(name, meta);

    let expandToggle = null;
    if (
      state.viewMode === "schedule" &&
      !summary &&
      row.track.expandable
    ) {
      const expanded = state.expandedScheduleTracks.has(row.track.key);
      expandToggle = document.createElement("button");
      expandToggle.className =
        "btn btn-sm btn-icon btn-ghost-secondary track-toggle";
      expandToggle.type = "button";
      expandToggle.replaceChildren(
        createIcon(
          expanded ? "ti ti-chevron-down" : "ti ti-chevron-right",
        ),
      );
      expandToggle.title = expanded
        ? "折叠任务阶段"
        : "展开任务阶段";
      expandToggle.setAttribute("aria-label", expandToggle.title);
      expandToggle.setAttribute(
        "aria-expanded",
        String(expanded),
      );
      expandToggle.addEventListener("click", () => {
        if (state.expandedScheduleTracks.has(row.track.key)) {
          state.expandedScheduleTracks.delete(row.track.key);
        } else {
          state.expandedScheduleTracks.add(row.track.key);
        }
        queueRender(true);
      });
    }

    if (summary) {
      element.append(copy);
    } else if (expandToggle) {
      const toggle = document.createElement("button");
      toggle.className =
        "btn btn-sm btn-icon btn-ghost-secondary track-toggle";
      toggle.type = "button";
      toggle.replaceChildren(
        createIcon(hidden ? "ti ti-eye-off" : "ti ti-eye"),
      );
      toggle.title = hidden ? "显示轨道" : "隐藏轨道";
      toggle.setAttribute("aria-label", toggle.title);
      toggle.addEventListener("click", () => {
        if (state.hiddenTracks.has(row.track.key)) {
          state.hiddenTracks.delete(row.track.key);
        } else {
          state.hiddenTracks.add(row.track.key);
        }
        queueRender(true);
      });
      element.append(copy, expandToggle, toggle);
    } else {
      const toggle = document.createElement("button");
      toggle.className =
        "btn btn-sm btn-icon btn-ghost-secondary track-toggle";
      toggle.type = "button";
      toggle.replaceChildren(
        createIcon(hidden ? "ti ti-eye-off" : "ti ti-eye"),
      );
      toggle.title = hidden ? "显示轨道" : "隐藏轨道";
      toggle.setAttribute("aria-label", toggle.title);
      toggle.addEventListener("click", () => {
        if (state.hiddenTracks.has(row.track.key)) {
          state.hiddenTracks.delete(row.track.key);
        } else {
          state.hiddenTracks.add(row.track.key);
        }
        queueRender(true);
      });
      element.append(copy, toggle);
    }
    refs.trackLabelViewport.append(element);
    y += row.height;
  }
}

function updateSearchMatches() {
  const query = refs.searchInput.value.trim().toLowerCase();

  if (!state.analysis || !query) {
    state.matchedIds = null;
    setText(
      refs.searchResult,
      state.analysis ? `${state.analysis.events.length} events` : "",
    );
    return;
  }

  const matches = new Set();

  for (const event of state.analysis.events) {
    const searchText = [
      event.name,
      event.category,
      event.colorName,
      ...Object.values(event.args),
    ]
      .join(" ")
      .toLowerCase();
    if (searchText.includes(query)) {
      matches.add(event.id);
    }
  }

  state.matchedIds = matches;
  setText(refs.searchResult, `${matches.size} matches`);
}

function updateDagSearchResult() {
  const visible = dagView.setSearch(refs.searchInput.value);
  setText(
    refs.searchResult,
    `${visible} operator${visible === 1 ? "" : "s"}`,
  );
}

function zoomToSearchMatches() {
  if (!state.analysis || !state.matchedIds || state.matchedIds.size === 0) {
    return;
  }

  const events = state.analysis.events.filter((event) =>
    state.matchedIds.has(event.id),
  );
  const start = Math.min(...events.map((event) => event.start));
  const end = Math.max(...events.map((event) => event.end));
  const padding = Math.max((end - start) * 0.08, 50);
  state.view = clampView({ start: start - padding, end: end + padding });
  queueRender();
}

function calculateNiceTicks(start, end, width) {
  const targetTicks = Math.max(3, Math.floor(width / 115));
  const span = Math.max(1, end - start);
  const step = niceTickStep(span, targetTicks);
  const first = Math.ceil(start / step) * step;
  const ticks = [];

  for (let value = first; value <= end + step * 0.001; value += step) {
    ticks.push(value);
    if (ticks.length > 1000) {
      break;
    }
  }

  return { ticks, step };
}

function prepareCanvas(canvas, width, height) {
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  const roundedWidth = Math.max(1, Math.round(width));
  const roundedHeight = Math.max(1, Math.round(height));
  const backingWidth = Math.round(roundedWidth * dpr);
  const backingHeight = Math.round(roundedHeight * dpr);

  if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
  }

  canvas.style.width = `${roundedWidth}px`;
  canvas.style.height = `${roundedHeight}px`;

  const context = canvas.getContext("2d");
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, roundedWidth, roundedHeight);
  return { context, width: roundedWidth, height: roundedHeight };
}

function canvasPalette() {
  const styles = window.getComputedStyle(document.documentElement);
  const read = (name, fallback) =>
    styles.getPropertyValue(name).trim() || fallback;

  return {
    canvas: read("--trace-canvas-bg", "#ffffff"),
    alternate: read("--trace-canvas-alt", "#f8fafc"),
    process: read("--trace-canvas-process", "#f1f4f8"),
    grid: read("--trace-grid-minor", "#edf0f4"),
    gridStrong: read("--trace-grid-major", "#d9dee6"),
    muted: read("--trace-muted", "#687385"),
    selection: read("--trace-selection", "#206bc4"),
    selectionSoft: read("--trace-selection-soft", "rgb(32 107 196 / 14%)"),
  };
}

function roundedRectangle(context, x, y, width, height, radius) {
  const safeRadius = Math.min(radius, height / 2, width / 2);
  context.beginPath();
  context.roundRect(x, y, width, height, safeRadius);
}

function renderRuler(width, palette) {
  const { context, height } = prepareCanvas(refs.rulerCanvas, width, 39);
  context.fillStyle = palette.alternate;
  context.fillRect(0, 0, width, height);

  if (!state.analysis) {
    return;
  }

  const { ticks, step } = calculateNiceTicks(
    state.view.start,
    state.view.end,
    width,
  );
  const duration = viewDuration();
  const traceStart = state.analysis.start;

  context.font = "10px SFMono-Regular, Consolas, monospace";
  context.textBaseline = "middle";
  context.textAlign = "left";

  for (const tick of ticks) {
    const x = ((tick - state.view.start) / duration) * width;

    context.strokeStyle = palette.gridStrong;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(x + 0.5, 24);
    context.lineTo(x + 0.5, height);
    context.stroke();

    context.fillStyle = palette.muted;
    context.fillText(formatClock(tick - traceStart), x + 5, 13);
  }

  const minorStep = step / 5;
  const minorFirst = Math.ceil(state.view.start / minorStep) * minorStep;
  context.strokeStyle = palette.grid;
  context.lineWidth = 1;

  for (
    let tick = minorFirst;
    tick <= state.view.end;
    tick += minorStep
  ) {
    const x = ((tick - state.view.start) / duration) * width;
    context.beginPath();
    context.moveTo(x + 0.5, 32);
    context.lineTo(x + 0.5, height);
    context.stroke();
  }
}

function eventMatchesSearch(event) {
  return !state.matchedIds || state.matchedIds.has(event.id);
}

function drawEventLabel(context, event, x, y, width, height, matching) {
  if (width < 52 || height < 14) {
    return;
  }

  context.save();
  context.beginPath();
  context.rect(x + 4, y, Math.max(0, width - 8), height);
  context.clip();
  context.fillStyle = matching
    ? "rgba(255, 255, 255, 0.94)"
    : "rgba(255, 255, 255, 0.45)";
  context.font = "9px Inter, sans-serif";
  context.textBaseline = "middle";
  context.fillText(
    event.displayName || event.name,
    x + 6,
    y + height / 2 + 0.5,
  );
  context.restore();
}

function renderTimeline(width, palette) {
  const totalHeight = state.rows.reduce(
    (total, row) => total + row.height,
    0,
  );
  const viewportHeight = Math.max(1, refs.timelineScroll.clientHeight);
  const contentHeight = Math.max(1, totalHeight);
  refs.timelineSpacer.style.height = `${Math.max(
    viewportHeight,
    contentHeight,
  )}px`;
  const visibleHeight = Math.min(viewportHeight, contentHeight);
  const scrollTop = clamp(
    refs.timelineScroll.scrollTop,
    0,
    Math.max(0, contentHeight - visibleHeight),
  );
  const { context } = prepareCanvas(
    refs.timelineCanvas,
    width,
    visibleHeight,
  );

  state.hits = [];
  context.fillStyle = palette.canvas;
  context.fillRect(0, 0, width, visibleHeight);

  if (!state.analysis) {
    return;
  }

  const duration = viewDuration();
  const { step } = calculateNiceTicks(
    state.view.start,
    state.view.end,
    width,
  );
  const minorStep = step / 5;
  const minorFirst = Math.ceil(state.view.start / minorStep) * minorStep;

  context.strokeStyle = palette.grid;
  context.lineWidth = 1;
  for (
    let tick = minorFirst;
    tick <= state.view.end;
    tick += minorStep
  ) {
    const x = ((tick - state.view.start) / duration) * width;
    context.beginPath();
    context.moveTo(x + 0.5, 0);
    context.lineTo(x + 0.5, visibleHeight);
    context.stroke();
  }

  let y = -scrollTop;
  let rowIndex = 0;

  for (const row of state.rows) {
    const rowTop = y;
    const rowBottom = y + row.height;

    if (rowBottom < 0 || rowTop > visibleHeight) {
      y += row.height;
      rowIndex += 1;
      continue;
    }

    if (row.type === "process") {
      context.fillStyle = palette.process;
      context.fillRect(0, y, width, row.height);
      context.strokeStyle = palette.grid;
      context.beginPath();
      context.moveTo(0, y + row.height - 0.5);
      context.lineTo(width, y + row.height - 0.5);
      context.stroke();
      y += row.height;
      rowIndex += 1;
      continue;
    }

    const hidden = state.hiddenTracks.has(row.track.key);
    context.fillStyle =
      rowIndex % 2 === 0 ? palette.canvas : palette.alternate;
    context.fillRect(0, y, width, row.height);

    context.strokeStyle = palette.grid;
    context.beginPath();
    context.moveTo(0, y + row.height - 0.5);
    context.lineTo(width, y + row.height - 0.5);
    context.stroke();

    if (!hidden) {
      const events = filterVisibleEvents(row.track.events);

      for (const event of events) {
        if (
          event.end < state.view.start ||
          event.start > state.view.end
        ) {
          continue;
        }

        const matching = eventMatchesSearch(event);
        const x =
          ((event.start - state.view.start) / duration) * width;
        const rawWidth = (event.duration / duration) * width;
        const barWidth = Math.max(2, rawWidth);
        const barHeight = 16;
        const barY = y + 6 + event.depth * 22;
        const clippedX = Math.max(0, x);
        const clippedRight = Math.min(width, x + barWidth);

        if (clippedRight <= clippedX) {
          continue;
        }

        context.save();
        context.globalAlpha = matching ? 1 : 0.16;
        context.fillStyle = event.color;
        roundedRectangle(
          context,
          clippedX,
          barY,
          Math.max(1, clippedRight - clippedX),
          barHeight,
          3,
        );
        context.fill();

        if (state.selectedId === event.id) {
          context.strokeStyle = palette.selection;
          context.lineWidth = 2;
          roundedRectangle(
            context,
            clippedX,
            barY,
            Math.max(1, clippedRight - clippedX),
            barHeight,
            3,
          );
          context.stroke();
        } else if (state.hoveredId === event.id) {
          context.strokeStyle = "rgba(24, 45, 73, 0.7)";
          context.lineWidth = 1;
          roundedRectangle(
            context,
            clippedX,
            barY,
            Math.max(1, clippedRight - clippedX),
            barHeight,
            3,
          );
          context.stroke();
        }

        drawEventLabel(
          context,
          event,
          clippedX,
          barY,
          clippedRight - clippedX,
          barHeight,
          matching,
        );
        context.restore();

        state.hits.push({
          event,
          x: clippedX,
          y: barY,
          width: Math.max(1, clippedRight - clippedX),
          height: barHeight,
        });
      }
    }

    y += row.height;
    rowIndex += 1;
  }

  if (state.rangeSelection) {
    const startX = clamp(
      Math.min(
        state.rangeSelection.startX,
        state.rangeSelection.endX,
      ),
      0,
      width,
    );
    const endX = clamp(
      Math.max(
        state.rangeSelection.startX,
        state.rangeSelection.endX,
      ),
      0,
      width,
    );

    context.fillStyle = palette.selectionSoft;
    context.fillRect(
      startX,
      0,
      Math.max(1, endX - startX),
      visibleHeight,
    );
    context.strokeStyle = palette.selection;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(startX + 0.5, 0);
    context.lineTo(startX + 0.5, visibleHeight);
    context.moveTo(endX - 0.5, 0);
    context.lineTo(endX - 0.5, visibleHeight);
    context.stroke();
  }
}

function renderMinimap(width, palette) {
  const { context, height } = prepareCanvas(
    refs.minimapCanvas,
    width,
    57,
  );
  context.fillStyle = palette.alternate;
  context.fillRect(0, 0, width, height);

  if (!state.analysis) {
    return;
  }

  const traceStart = state.analysis.start;
  const traceDuration = fullDuration();
  const groups = activeGroups();
  const processCount = Math.max(1, groups.length);
  const bandHeight = 42 / processCount;

  groups.forEach((process, processIndex) => {
    const bandY = 5 + processIndex * bandHeight;

    for (const track of process.tracks) {
      for (const event of track.events) {
        const x = ((event.start - traceStart) / traceDuration) * width;
        const eventWidth = Math.max(
          1,
          (event.duration / traceDuration) * width,
        );
        context.globalAlpha = state.hiddenTracks.has(track.key) ? 0.18 : 0.72;
        context.fillStyle = event.color;
        context.fillRect(
          x,
          bandY + 2,
          Math.max(1, eventWidth),
          Math.max(3, bandHeight - 4),
        );
      }
    }
  });

  context.globalAlpha = 1;
  const overviewSelection = state.overviewSelection;
  const selectionStartRatio = overviewSelection
    ? Math.min(overviewSelection.startRatio, overviewSelection.endRatio)
    : (state.view.start - traceStart) / traceDuration;
  const selectionEndRatio = overviewSelection
    ? Math.max(overviewSelection.startRatio, overviewSelection.endRatio)
    : (state.view.end - traceStart) / traceDuration;
  const selectedViewX = selectionStartRatio * width;
  const selectedViewWidth = Math.max(
    overviewSelection ? 1 : 2,
    (selectionEndRatio - selectionStartRatio) * width,
  );

  context.fillStyle = "rgba(17, 32, 53, 0.12)";
  context.fillRect(0, 0, selectedViewX, height);
  context.fillRect(
    selectedViewX + selectedViewWidth,
    0,
    Math.max(0, width - selectedViewX - selectedViewWidth),
    height,
  );

  context.strokeStyle = palette.selection;
  context.fillStyle = palette.selectionSoft;
  context.lineWidth = 1.5;
  context.fillRect(selectedViewX, 0, selectedViewWidth, height);
  context.strokeRect(
    selectedViewX + 0.75,
    0.75,
    Math.max(1, selectedViewWidth - 1.5),
    height - 1.5,
  );
}

function updateViewLabel() {
  if (!state.analysis) {
    setText(refs.viewWindow, "—");
    return;
  }

  setText(
    refs.viewWindow,
    `${formatClock(state.view.start - state.analysis.start)} — ${formatClock(
      state.view.end - state.analysis.start,
    )}`,
  );
}

function render() {
  state.renderQueued = false;

  if (state.viewMode === "dag") {
    return;
  }

  if (!state.analysis) {
    createTrackLabels();
    refs.timelineSpacer.style.height = "1px";
    prepareCanvas(refs.rulerCanvas, 1, 39);
    prepareCanvas(refs.timelineCanvas, 1, 1);
    prepareCanvas(refs.minimapCanvas, 1, 57);
    return;
  }

  state.rows = buildRows();
  createTrackLabels();
  const width = Math.max(1, refs.timelineScroll.clientWidth);
  const palette = canvasPalette();
  renderRuler(width, palette);
  renderTimeline(width, palette);
  renderMinimap(
    Math.max(1, refs.minimapCanvas.parentElement.clientWidth),
    palette,
  );
  updateViewLabel();
  setText(refs.trackCount, visibleTrackCount());
}

function queueRender(rebuildLabels = false) {
  if (rebuildLabels) {
    state.rows = buildRows();
    createTrackLabels();
  }
  if (state.renderQueued) {
    return;
  }
  state.renderQueued = true;
  window.requestAnimationFrame(render);
}

function findHit(clientX, clientY) {
  const rectangle = refs.timelineCanvas.getBoundingClientRect();
  const x = clientX - rectangle.left;
  const y = clientY - rectangle.top;

  for (let index = state.hits.length - 1; index >= 0; index -= 1) {
    const hit = state.hits[index];
    if (
      x >= hit.x &&
      x <= hit.x + hit.width &&
      y >= hit.y &&
      y <= hit.y + hit.height
    ) {
      return hit;
    }
  }

  return null;
}

function showTooltip(event, clientX, clientY) {
  refs.tooltip.replaceChildren();

  const title = document.createElement("strong");
  setText(title, event.displayName || event.name);

  const category = document.createElement("span");
  setText(category, `${event.category} · ${formatDuration(event.duration)}`);
  category.style.display = "block";

  const context = document.createElement("span");
  const scheduleContext = event.scheduleMeta
    ? ` · ${event.scheduleMeta.stageName} · ${
        event.scheduleMeta.taskOrdinal
          ? `task #${event.scheduleMeta.taskOrdinal}`
          : event.scheduleMeta.taskKind
      }`
    : "";
  setText(
    context,
    `${event.fileName || ""} · pid ${event.pid} · tid ${event.tid}${scheduleContext}`,
  );
  context.style.display = "block";

  refs.tooltip.append(title, category, context);
  refs.tooltip.hidden = false;

  const tooltipWidth = Math.min(380, refs.tooltip.offsetWidth);
  const tooltipHeight = refs.tooltip.offsetHeight;
  const left = Math.min(
    window.innerWidth - tooltipWidth - 14,
    clientX + 14,
  );
  const top = Math.min(
    window.innerHeight - tooltipHeight - 14,
    clientY + 14,
  );
  refs.tooltip.style.left = `${Math.max(8, left)}px`;
  refs.tooltip.style.top = `${Math.max(8, top)}px`;
}

function hideTooltip() {
  refs.tooltip.hidden = true;
}

function addDetailRow(container, term, description, useCode = true) {
  const dt = document.createElement("dt");
  setText(dt, term);
  const dd = document.createElement("dd");
  setText(dd, description ?? "—");
  if (useCode) {
    dd.style.fontFamily = "var(--mono)";
  }
  container.append(dt, dd);
}

function renderDetails() {
  const selected =
    state.selectedEvent ||
    state.analysis?.events.find((event) => event.id === state.selectedId);

  if (!selected) {
    refs.detailPanel.hidden = true;
    refs.panelResizer.hidden = true;
    refs.detailEmpty.hidden = true;
    refs.detailContent.hidden = true;
    return;
  }

  refs.detailPanel.hidden = false;
  refs.panelResizer.hidden = false;
  refs.detailEmpty.hidden = true;
  refs.detailContent.hidden = false;
  refs.detailSwatch.style.background = selected.color;
  setText(refs.detailName, selected.displayName || selected.name);

  refs.detailGrid.replaceChildren();
  const process = state.analysis.processes.find(
    (candidate) => candidate.pid === selected.pid,
  );
  const track = process?.tracks.find(
    (candidate) => candidate.tid === selected.tid,
  );
  const relativeStart = selected.start - state.analysis.start;
  const relativeEnd = selected.end - state.analysis.start;

  if (selected.scheduleMeta) {
    const meta = selected.scheduleMeta;
    addDetailRow(refs.detailGrid, "Stage", meta.stageName);
    addDetailRow(refs.detailGrid, "Schedule track", meta.trackLabel);
    addDetailRow(
      refs.detailGrid,
      "Actor task",
      meta.taskOrdinal ? `#${meta.taskOrdinal}` : meta.taskKind,
    );
    addDetailRow(
      refs.detailGrid,
      "Task phase",
      meta.phase || meta.taskKind,
    );
    addDetailRow(refs.detailGrid, "Task ID", meta.taskId);
    addDetailRow(
      refs.detailGrid,
      "Trace completeness",
      meta.complete ? "Complete lifecycle" : "Partial lifecycle",
    );
    if (meta.derived) {
      addDetailRow(
        refs.detailGrid,
        "Evidence",
        "Derived from the available lifecycle spans",
      );
    }
  }

  addDetailRow(refs.detailGrid, "Category", selected.category);
  addDetailRow(
    refs.detailGrid,
    "Start time",
    `${formatClock(relativeStart)} (+${relativeStart.toFixed(2)} µs)`,
  );
  addDetailRow(
    refs.detailGrid,
    "End time",
    `${formatClock(relativeEnd)} (+${relativeEnd.toFixed(2)} µs)`,
  );
  addDetailRow(
    refs.detailGrid,
    "Duration",
    formatDuration(selected.duration),
  );
  addDetailRow(
    refs.detailGrid,
    "Node",
    `${process?.name || `Process ${selected.pid}`} [${selected.pid}]`,
  );
  addDetailRow(
    refs.detailGrid,
    "Worker",
    `${track?.name || `Thread ${selected.tid}`} [${selected.tid}]`,
  );
  addDetailRow(
    refs.detailGrid,
    "Actor",
    selected.args.actor_id || "Unassigned",
  );
  addDetailRow(
    refs.detailGrid,
    "Dataset",
    deriveStageName(selected),
  );
  addDetailRow(
    refs.detailGrid,
    "Worker lane",
    String(selected.depth + 1),
  );

  refs.argumentGrid.replaceChildren();
  const entries = Object.entries(selected.args);

  if (entries.length === 0) {
    addDetailRow(refs.argumentGrid, "—", "No arguments", false);
  } else {
    for (const [key, value] of entries) {
      addDetailRow(refs.argumentGrid, key, value);
    }
  }
}

function selectEvent(event) {
  state.selectedEvent = event || null;
  state.selectedId = event?.id || null;
  renderDetails();
  queueRender();
}

function zoomToEvent(event) {
  const padding = Math.max(event.duration * 0.5, 50);
  state.view = clampView({
    start: event.start - padding,
    end: event.end + padding,
  });
  queueRender();
}

function handleTimelinePointerDown(event) {
  if (!state.analysis || event.button !== 0) {
    return;
  }

  const rectangle = refs.timelineCanvas.getBoundingClientRect();
  const x = clamp(event.clientX - rectangle.left, 0, rectangle.width);

  if (state.rangeZoomActive) {
    state.rangeDrag = {
      pointerId: event.pointerId,
    };
    state.rangeSelection = { startX: x, endX: x };
    state.hoveredId = null;
    hideTooltip();
    refs.timelineCanvas.setPointerCapture(event.pointerId);
    refs.timelineCanvas.style.cursor = "crosshair";
    queueRender();
    return;
  }

  const hit = findHit(event.clientX, event.clientY);
  state.drag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    lastX: event.clientX,
    startView: { ...state.view },
    hit,
    moved: false,
  };
  refs.timelineCanvas.setPointerCapture(event.pointerId);
}

function handleTimelinePointerMove(event) {
  if (!state.analysis) {
    return;
  }

  if (state.rangeDrag) {
    const rectangle = refs.timelineCanvas.getBoundingClientRect();
    state.rangeSelection = {
      startX: state.rangeSelection?.startX ?? 0,
      endX: clamp(
        event.clientX - rectangle.left,
        0,
        rectangle.width,
      ),
    };
    queueRender();
    return;
  }

  if (state.drag) {
    const totalDistance = Math.abs(event.clientX - state.drag.startX);
    if (totalDistance > 4) {
      state.drag.moved = true;
    }

    if (state.drag.moved) {
      const width = Math.max(1, refs.timelineCanvas.clientWidth);
      const deltaX = event.clientX - state.drag.startX;
      const deltaTime = (deltaX / width) * viewDuration();
      state.view = clampView({
        start: state.drag.startView.start - deltaTime,
        end: state.drag.startView.end - deltaTime,
      });
      state.hoveredId = null;
      hideTooltip();
      refs.timelineCanvas.style.cursor = "grabbing";
      queueRender();
    }
    return;
  }

  const hit = findHit(event.clientX, event.clientY);
  const nextHoveredId = hit?.event.id || null;

  if (nextHoveredId !== state.hoveredId) {
    state.hoveredId = nextHoveredId;
    queueRender();
  }

  refs.timelineCanvas.style.cursor = state.rangeZoomActive
    ? "crosshair"
    : hit
      ? "pointer"
      : "grab";

  if (hit) {
    showTooltip(hit.event, event.clientX, event.clientY);
  } else {
    hideTooltip();
  }
}

function handleTimelinePointerUp(event) {
  if (state.rangeDrag) {
    const rangeDrag = state.rangeDrag;
    const selection = state.rangeSelection;
    state.rangeDrag = null;

    if (refs.timelineCanvas.hasPointerCapture(rangeDrag.pointerId)) {
      refs.timelineCanvas.releasePointerCapture(rangeDrag.pointerId);
    }

    if (selection) {
      const width = Math.max(
        1,
        refs.timelineCanvas.getBoundingClientRect().width,
      );
      const startX = Math.min(selection.startX, selection.endX);
      const endX = Math.max(selection.startX, selection.endX);
      const selectedDuration = ((endX - startX) / width) * viewDuration();

      if (endX - startX >= 5 && selectedDuration >= MIN_ZOOM_DURATION) {
        state.view = clampView({
          start:
            state.view.start + (startX / width) * viewDuration(),
          end: state.view.start + (endX / width) * viewDuration(),
        });
      }
    }

    setRangeZoomActive(false);
    return;
  }

  if (!state.drag) {
    return;
  }

  const drag = state.drag;
  state.drag = null;
  refs.timelineCanvas.style.cursor = "grab";

  if (refs.timelineCanvas.hasPointerCapture(event.pointerId)) {
    refs.timelineCanvas.releasePointerCapture(event.pointerId);
  }

  if (!drag.moved) {
    selectEvent(drag.hit?.event || null);
  }
}

function minimapPointerPosition(event) {
  const rectangle = refs.minimapCanvas.getBoundingClientRect();
  const x = clamp(event.clientX - rectangle.left, 0, rectangle.width);

  return {
    x,
    ratio: x / Math.max(1, rectangle.width),
  };
}

function setMinimapViewFromPointer(event) {
  if (!state.analysis) {
    return;
  }
  const { ratio } = minimapPointerPosition(event);
  const center = state.analysis.start + fullDuration() * ratio;
  const duration = viewDuration();
  state.view = clampView({
    start: center - duration / 2,
    end: center + duration / 2,
  });
  queueRender();
}

function clearOverviewSelection() {
  state.overviewDrag = null;
  state.overviewSelection = null;
  refs.minimapCanvas.classList.remove("overview-selecting");
  queueRender();
}

function updateOverviewSelection(event) {
  if (
    !state.overviewDrag ||
    state.overviewDrag.pointerId !== event.pointerId ||
    !state.analysis
  ) {
    return;
  }

  event.preventDefault();
  const position = minimapPointerPosition(event);
  state.overviewDrag.endX = position.x;
  state.overviewDrag.endRatio = position.ratio;
  state.overviewSelection = {
    startRatio: state.overviewDrag.startRatio,
    endRatio: position.ratio,
  };
  queueRender();
}

function handleOverviewPointerDown(event) {
  if (!state.analysis || event.button !== 0) {
    return;
  }

  event.preventDefault();
  const position = minimapPointerPosition(event);
  state.overviewDrag = {
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    startX: position.x,
    startRatio: position.ratio,
    endX: position.x,
    endRatio: position.ratio,
  };
  state.overviewSelection = {
    startRatio: position.ratio,
    endRatio: position.ratio,
  };
  refs.minimapCanvas.classList.add("overview-selecting");
  try {
    refs.minimapCanvas.setPointerCapture(event.pointerId);
  } catch {
    // Window-level pointer handlers still keep the drag usable.
  }
  queueRender();
}

function handleOverviewPointerUp(event) {
  if (!state.overviewDrag || !state.analysis) {
    return;
  }

  event.preventDefault();
  updateOverviewSelection(event);
  const drag = state.overviewDrag;

  if (refs.minimapCanvas.hasPointerCapture(drag.pointerId)) {
    refs.minimapCanvas.releasePointerCapture(drag.pointerId);
  }

  const dragThreshold =
    drag.pointerType === "mouse"
      ? OVERVIEW_MOUSE_DRAG_THRESHOLD
      : OVERVIEW_TOUCH_DRAG_THRESHOLD;

  if (Math.abs(drag.endX - drag.startX) >= dragThreshold) {
    const startRatio = Math.min(drag.startRatio, drag.endRatio);
    const endRatio = Math.max(drag.startRatio, drag.endRatio);
    state.view = clampView({
      start: state.analysis.start + fullDuration() * startRatio,
      end: state.analysis.start + fullDuration() * endRatio,
    });
    clearOverviewSelection();
    return;
  }

  clearOverviewSelection();
  setMinimapViewFromPointer(event);
}

function handleOverviewPointerCancel(event) {
  if (!state.overviewDrag) {
    return;
  }

  if (refs.minimapCanvas.hasPointerCapture(event.pointerId)) {
    refs.minimapCanvas.releasePointerCapture(event.pointerId);
  }
  clearOverviewSelection();
}

function panelResizeEnabled() {
  return (
    !refs.detailPanel.hidden &&
    window.matchMedia("(min-width: 701px)").matches
  );
}

function handlePanelPointerDown(event) {
  if (!panelResizeEnabled() || event.button !== 0) {
    return;
  }

  state.panelDrag = {
    pointerId: event.pointerId,
    startY: event.clientY,
    startHeight: refs.detailPanel.getBoundingClientRect().height,
  };
  refs.panelResizer.setPointerCapture(event.pointerId);
  document.body.classList.add("panel-resizing");
}

function handlePanelPointerMove(event) {
  if (!state.panelDrag || state.panelDrag.pointerId !== event.pointerId) {
    return;
  }

  const nextHeight =
    state.panelDrag.startHeight - (event.clientY - state.panelDrag.startY);
  applyDetailPanelHeight(nextHeight);
}

function handlePanelPointerUp(event) {
  if (!state.panelDrag || state.panelDrag.pointerId !== event.pointerId) {
    return;
  }

  if (refs.panelResizer.hasPointerCapture(event.pointerId)) {
    refs.panelResizer.releasePointerCapture(event.pointerId);
  }
  state.panelDrag = null;
  document.body.classList.remove("panel-resizing");
  queueRender();
}

function updateViewChrome() {
  refs.viewTabs.forEach((tab) => {
    const active = tab.dataset.view === state.viewMode;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  });

  const workerMode = state.viewMode === "worker";
  const dagMode = state.viewMode === "dag";
  refs.searchInput.placeholder = dagMode
    ? "Search operator, kind, device or metric"
    : "Search event, category, task or actor";
  refs.searchInput.setAttribute(
    "aria-label",
    dagMode ? "搜索算子、类型、设备或指标" : "搜索事件",
  );
  refs.timelineCard.classList.toggle("dag-mode", dagMode);
  refs.timelineToolbar.hidden = dagMode;
  refs.timelineFrame.hidden = dagMode;
  refs.dagView.hidden = !dagMode || !state.analysis;
  refs.nodeFilterControl.hidden = !workerMode;
  refs.nodeFilter.disabled = !state.analysis || !workerMode;
  refs.scheduleGuide.hidden =
    state.viewMode !== "schedule" || !state.analysis;

  if (!state.analysis || !state.alternativeViews) {
    return;
  }

  const activeView =
    state.viewMode === "schedule"
      ? filteredScheduleView()
      : state.alternativeViews[state.viewMode];
  setText(refs.viewHint, activeView.hint);
  setText(refs.summaryNodesLabel, activeView.firstLabel);
  setText(refs.summaryWorkersLabel, activeView.secondLabel);
  setText(refs.nodeStatLabel, activeView.firstLabel);
  setText(refs.workerStatLabel, activeView.secondLabel);
  setText(refs.summaryNodes, activeView.firstValue);
  setText(refs.summaryWorkers, activeView.secondValue);
  setText(refs.nodeStat, activeView.firstValue);
  setText(refs.workerStat, activeView.secondValue);

  if (state.viewMode === "schedule") {
    refs.scheduleStageSummary.replaceChildren();
    refs.scheduleStageSummary.classList.toggle(
      "is-filtered",
      state.selectedScheduleStages.size > 0,
    );

    const allChip = document.createElement("button");
    allChip.type = "button";
    allChip.className = "badge schedule-stage-chip schedule-stage-all";
    allChip.classList.toggle(
      "is-active",
      state.selectedScheduleStages.size === 0,
    );
    allChip.setAttribute(
      "aria-pressed",
      String(state.selectedScheduleStages.size === 0),
    );
    allChip.title = "显示全部 Stage";

    const allName = document.createElement("strong");
    setText(allName, "All stages");
    const allCount = document.createElement("span");
    setText(allCount, activeView.summaries.length);
    allChip.append(allName, allCount);
    allChip.addEventListener("click", clearScheduleStageFilter);
    refs.scheduleStageSummary.append(allChip);

    for (const stage of activeView.summaries) {
      const selected = state.selectedScheduleStages.has(stage.name);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "badge schedule-stage-chip";
      chip.classList.toggle("is-active", selected);
      chip.style.setProperty("--schedule-stage-color", stage.color);
      chip.title = `${stage.name} · ${stage.actorCount} actors (${
        stage.activeActorCount
      } active, ${stage.initOnlyActorCount} init-only) · ${
        stage.taskCount
      } tasks · ${stage.completeTaskCount} complete`;
      chip.dataset.stageName = stage.name;
      chip.setAttribute("aria-pressed", String(selected));
      chip.setAttribute(
        "aria-label",
        `${selected ? "取消筛选" : "筛选"} Stage ${stage.name}`,
      );
      chip.addEventListener("click", () =>
        toggleScheduleStage(stage.name),
      );

      const dot = document.createElement("span");
      dot.className = "schedule-stage-dot";

      const name = document.createElement("strong");
      setText(name, stage.name);

      const count = document.createElement("span");
      setText(
        count,
        `${
          stage.actorCount
            ? `${stage.actorCount} actor${stage.actorCount === 1 ? "" : "s"} · `
            : ""
        }${stage.taskCount} tasks`,
      );

      chip.append(dot, name, count);
      refs.scheduleStageSummary.append(chip);
    }
  }
}

function selectedEventStageName() {
  const selected = state.selectedEvent;
  if (!selected) {
    return "";
  }
  return (
    selected.scheduleMeta?.stageName ||
    selected.stageName ||
    deriveStageName(selected)
  );
}

function applyScheduleStageFilter() {
  if (
    state.selectedScheduleStages.size > 0 &&
    state.selectedEvent &&
    !state.selectedScheduleStages.has(selectedEventStageName())
  ) {
    selectEvent(null);
  }

  refs.timelineScroll.scrollTop = 0;
  refs.timelineScroll.scrollLeft = 0;
  refs.trackSidebar.scrollTop = 0;
  updateViewChrome();
  queueRender(true);
}

function toggleScheduleStage(stageName) {
  if (state.selectedScheduleStages.has(stageName)) {
    state.selectedScheduleStages.delete(stageName);
  } else {
    state.selectedScheduleStages.add(stageName);
  }
  applyScheduleStageFilter();
}

function clearScheduleStageFilter() {
  if (state.selectedScheduleStages.size === 0) {
    return;
  }
  state.selectedScheduleStages.clear();
  applyScheduleStageFilter();
}

function setViewMode(mode) {
  if (
    !state.analysis ||
    !["schedule", "dag", "worker", "dataset"].includes(mode)
  ) {
    return;
  }

  if (mode === "dag") {
    selectEvent(null);
    setRangeZoomActive(false);
  }

  state.viewMode = mode;
  state.hiddenTracks = new Set();
  state.collapsedProcesses = new Set(
    mode === "schedule"
      ? filteredScheduleView().groups.map((group) => group.pid)
      : [],
  );
  state.expandedScheduleTracks = new Set();
  refs.timelineScroll.scrollTop = 0;
  refs.timelineScroll.scrollLeft = 0;
  refs.trackSidebar.scrollTop = 0;
  refs.nodeFilter.value = "all";
  updateSummary();
  if (mode === "dag") {
    updateDagSearchResult();
  } else {
    updateSearchMatches();
  }
  queueRender(true);
}

function populateFilters() {
  refs.nodeFilter.replaceChildren();
  const allNodes = document.createElement("option");
  allNodes.value = "all";
  allNodes.textContent = "All nodes";
  refs.nodeFilter.append(allNodes);

  refs.eventTypeFilter.replaceChildren();
  const allEvents = document.createElement("option");
  allEvents.value = "all";
  allEvents.textContent = "All events";
  refs.eventTypeFilter.append(allEvents);

  if (!state.analysis) {
    refs.nodeFilter.disabled = true;
    refs.eventTypeFilter.disabled = true;
    return;
  }

  for (const process of state.analysis.processes) {
    const option = document.createElement("option");
    option.value = String(process.pid);
    option.textContent = `${process.name} [${process.pid}]`;
    refs.nodeFilter.append(option);
  }

  for (const entry of state.analysis.nameCounts) {
    const option = document.createElement("option");
    option.value = entry.name;
    option.textContent = `${entry.name} (${entry.count})`;
    refs.eventTypeFilter.append(option);
  }

  refs.nodeFilter.disabled = false;
  refs.eventTypeFilter.disabled = false;
}

function updateSummary() {
  if (!state.analysis) {
    return;
  }

  const analysis = state.analysis;
  setText(refs.summaryFileName, analysis.fileName);
  setText(
    refs.summaryFileMeta,
    `${formatBytes(state.fileSize)} · ${analysis.sourceFormat} · ${
      analysis.events.length
    } complete events`,
  );
  setText(refs.summaryJob, analysis.summary.jobId);
  setText(
    refs.summaryDuration,
    formatDuration(analysis.duration, { compact: true }),
  );
  setText(refs.summaryEvents, analysis.summary.eventCount);

  setText(refs.jobStat, analysis.summary.jobId);
  setText(refs.durationStat, formatDuration(analysis.duration, { compact: true }));
  setText(refs.eventStat, analysis.summary.eventCount);
  setText(refs.workerTabCount, state.alternativeViews.worker.tabCount);
  setText(refs.datasetTabCount, state.alternativeViews.dataset.tabCount);
  setText(refs.scheduleTabCount, state.alternativeViews.schedule.tabCount);
  setText(refs.dagTabCount, state.alternativeViews.dag.tabCount);
  updateViewChrome();

  refs.eventMix.replaceChildren();
  for (const entry of analysis.nameCounts.slice(0, 8)) {
    const event = analysis.events.find((candidate) => candidate.name === entry.name);
    const row = document.createElement("div");
    row.className = "mix-row";
    const dot = document.createElement("span");
    dot.className = "mix-dot";
    dot.style.background = event?.color || "#6b7a90";
    const name = document.createElement("span");
    name.className = "mix-name";
    name.title = entry.name;
    setText(name, entry.name);
    const count = document.createElement("span");
    count.className = "mix-count";
    setText(count, entry.count);
    row.append(dot, name, count);
    refs.eventMix.append(row);
  }
  refs.eventMixSection.hidden = false;
}

function resetTraceUi() {
  state.viewMode = "schedule";
  state.selectedId = null;
  state.selectedEvent = null;
  state.hoveredId = null;
  state.hiddenTracks = new Set();
  state.collapsedProcesses = new Set(
    state.alternativeViews.schedule.groups.map((group) => group.pid),
  );
  state.expandedScheduleTracks = new Set();
  state.selectedScheduleStages = new Set();
  state.matchedIds = null;
  state.rangeZoomActive = false;
  state.rangeDrag = null;
  state.rangeSelection = null;
  state.overviewDrag = null;
  state.overviewSelection = null;
  state.panelDrag = null;
  refs.timelineScroll.scrollTop = 0;
  refs.timelineScroll.scrollLeft = 0;
  refs.trackSidebar.scrollTop = 0;
  refs.rangeZoomButton.classList.remove("active");
  refs.rangeZoomButton.setAttribute("aria-pressed", "false");
  refs.timelineCanvas.classList.remove("range-zoom");
  refs.timelineCanvas.style.cursor = "grab";
  refs.minimapCanvas.classList.remove("overview-selecting");
  refs.searchInput.value = "";
  refs.searchResult.replaceChildren();
  dagView.setSearch("");
  dagView.setRiskOnly(false);
  dagView.clearSelection();
  setSearchExpanded(false);
  hideTooltip();
  renderDetails();
}

async function loadFile(file) {
  if (!file) {
    return;
  }

  if (file.size > FILE_SIZE_LIMIT) {
    showToast(
      `文件过大（${formatBytes(
        file.size,
      )}）。首版限制为 ${formatBytes(FILE_SIZE_LIMIT)}。`,
      true,
    );
    return;
  }

  try {
    const revision = ++state.traceRevision;
    const source = await file.text();
    const analysis = parseTrace(source, { fileName: file.name });
    installAnalysis(analysis, { fileSize: file.size });
    void hydrateRayOperatorOrder({
      analysis,
      schedule: state.alternativeViews.schedule,
      revision,
    });

    const warningParts = [];
    if (analysis.unsupportedCount > 0) {
      warningParts.push(`${analysis.unsupportedCount} unsupported events ignored`);
    }
    if (analysis.invalidCount > 0) {
      warningParts.push(`${analysis.invalidCount} invalid events skipped`);
    }
    showToast(
      warningParts.length > 0
        ? `Trace 已加载；${warningParts.join("，")}`
        : `Trace 已加载：${analysis.events.length} 个事件，${analysis.summary.processCount} 个 Node。`,
    );
  } catch (error) {
    console.error(error);
    showToast(error.message || "无法读取 trace 文件。", true);
  } finally {
    refs.fileInput.value = "";
  }
}

function handleFileInput(event) {
  loadFile(event.target.files?.[0]);
}

function isFileDrag(event) {
  return [...(event.dataTransfer?.types || [])].includes("Files");
}

let dragDepth = 0;

document.addEventListener("dragenter", (event) => {
  if (!isFileDrag(event)) {
    return;
  }
  event.preventDefault();
  dragDepth += 1;
  refs.dropOverlay.hidden = false;
});

document.addEventListener("dragover", (event) => {
  if (!isFileDrag(event)) {
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
});

document.addEventListener("dragleave", (event) => {
  if (!isFileDrag(event)) {
    return;
  }
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    refs.dropOverlay.hidden = true;
  }
});

document.addEventListener("drop", (event) => {
  if (!isFileDrag(event)) {
    return;
  }
  event.preventDefault();
  dragDepth = 0;
  refs.dropOverlay.hidden = true;
  const file = [...(event.dataTransfer?.files || [])].find((candidate) =>
    candidate.name.toLowerCase().endsWith(".json"),
  );

  if (!file) {
    showToast("请选择 JSON 格式的 trace 文件。", true);
    return;
  }
  loadFile(file);
});

refs.headerUploadButton.addEventListener("click", openFilePicker);
refs.emptyUploadButton.addEventListener("click", openFilePicker);
refs.fileInput.addEventListener("change", handleFileInput);
refs.rayImportForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void importRayJobUrl(refs.rayJobUrlInput.value);
});
refs.rayJobRefreshButton.addEventListener("click", () => {
  if (!state.rayImportUrl) {
    return;
  }
  void importRayJobUrl(state.rayImportUrl, { preserveView: true });
});

refs.searchInput.addEventListener("input", () => {
  if (state.viewMode === "dag") {
    updateDagSearchResult();
    return;
  }
  updateSearchMatches();
  queueRender();
});

refs.searchInput.addEventListener("focus", () => {
  setSearchExpanded(true);
});
refs.searchInput.addEventListener("blur", () => {
  setSearchExpanded(false);
});

refs.searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    if (state.viewMode === "dag") {
      dagView.fit();
    } else {
      zoomToSearchMatches();
    }
  }
  if (event.key === "Escape") {
    refs.searchInput.value = "";
    if (state.viewMode === "dag") {
      updateDagSearchResult();
    } else {
      updateSearchMatches();
      queueRender();
    }
    refs.searchInput.blur();
  }
});

refs.nodeFilter.addEventListener("change", () => queueRender(true));
refs.eventTypeFilter.addEventListener("change", () => {
  updateSearchMatches();
  queueRender();
});
refs.scheduleStageSummary.addEventListener(
  "wheel",
  (event) => {
    if (
      event.deltaX !== 0 ||
      event.deltaY === 0 ||
      refs.scheduleStageSummary.scrollWidth <=
        refs.scheduleStageSummary.clientWidth
    ) {
      return;
    }
    event.preventDefault();
    refs.scheduleStageSummary.scrollLeft += event.deltaY;
  },
  { passive: false },
);
refs.viewTabs.forEach((tab) => {
  tab.addEventListener("click", () => setViewMode(tab.dataset.view));
  tab.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const currentIndex = refs.viewTabs.indexOf(tab);
    const nextIndex =
      (currentIndex + direction + refs.viewTabs.length) %
      refs.viewTabs.length;
    const nextTab = refs.viewTabs[nextIndex];
    setViewMode(nextTab.dataset.view);
    nextTab.focus();
  });
});
refs.fitButton.addEventListener("click", fitView);
refs.rangeZoomButton.addEventListener("click", () => {
  if (!state.analysis) {
    return;
  }
  setRangeZoomActive(!state.rangeZoomActive);
});
refs.zoomInButton.addEventListener("click", () => zoomAt(0.75));
refs.zoomOutButton.addEventListener("click", () => zoomAt(1.3));

refs.timelineCanvas.addEventListener("pointerdown", handleTimelinePointerDown);
refs.timelineCanvas.addEventListener("pointermove", handleTimelinePointerMove);
refs.timelineCanvas.addEventListener("pointerup", handleTimelinePointerUp);
refs.timelineCanvas.addEventListener("pointercancel", handleTimelinePointerUp);
refs.timelineCanvas.addEventListener("pointerleave", () => {
  if (!state.drag && !state.rangeDrag) {
    state.hoveredId = null;
    hideTooltip();
    queueRender();
  }
});
refs.timelineCanvas.addEventListener("dblclick", (event) => {
  const hit = findHit(event.clientX, event.clientY);
  if (hit) {
    selectEvent(hit.event);
    zoomToEvent(hit.event);
  }
});

refs.timelineScroll.addEventListener("scroll", () => {
  refs.trackSidebar.scrollTop = refs.timelineScroll.scrollTop;
  if (state.analysis) {
    queueRender();
  }
});
refs.trackSidebar.addEventListener("scroll", () => {
  refs.timelineScroll.scrollTop = refs.trackSidebar.scrollTop;
});

refs.minimapCanvas.addEventListener("pointerdown", handleOverviewPointerDown);
window.addEventListener("pointermove", updateOverviewSelection);
window.addEventListener("pointerup", handleOverviewPointerUp);
window.addEventListener("pointercancel", handleOverviewPointerCancel);

refs.panelResizer.addEventListener("pointerdown", handlePanelPointerDown);
refs.panelResizer.addEventListener("pointermove", handlePanelPointerMove);
refs.panelResizer.addEventListener("pointerup", handlePanelPointerUp);
refs.panelResizer.addEventListener("pointercancel", handlePanelPointerUp);
refs.panelResizer.addEventListener("dblclick", () => {
  applyDetailPanelHeight(DEFAULT_DETAIL_HEIGHT);
});
refs.panelResizer.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
    return;
  }

  event.preventDefault();
  const direction = event.key === "ArrowUp" ? 1 : -1;
  applyDetailPanelHeight(
    refs.detailPanel.getBoundingClientRect().height +
      direction * PANEL_KEYBOARD_STEP,
  );
});

refs.summaryButton.addEventListener("click", () => {
  setSummaryOpen(refs.summaryPopover.hidden);
});
refs.summaryCloseButton.addEventListener("click", () => {
  setSummaryOpen(false);
  refs.summaryButton.focus({ preventScroll: true });
});
refs.detailCloseButton.addEventListener("click", () => {
  selectEvent(null);
});

document.addEventListener("pointerdown", (event) => {
  if (
    refs.summaryPopover.hidden ||
    refs.summaryPopover.contains(event.target) ||
    refs.summaryButton.contains(event.target)
  ) {
    return;
  }
  setSummaryOpen(false);
});

document.addEventListener("keydown", (event) => {
  const target = event.target;
  const editing =
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement;

  if (event.key === "/" && !editing) {
    event.preventDefault();
    refs.searchInput.focus();
  }
  if (event.key === "f" && !editing && state.analysis) {
    event.preventDefault();
    if (state.viewMode === "dag") {
      dagView.fit();
    } else {
      fitView();
    }
  }
  if (event.key === "Escape") {
    if (!refs.summaryPopover.hidden) {
      setSummaryOpen(false);
      refs.summaryButton.focus({ preventScroll: true });
      return;
    }
    if (state.rangeZoomActive) {
      setRangeZoomActive(false);
      return;
    }
    if (state.viewMode === "dag" && dagView.hasSelection()) {
      dagView.clearSelection();
      return;
    }
    if (state.selectedId) {
      selectEvent(null);
    }
  }
});

const resizeObserver = new ResizeObserver(() => queueRender());
resizeObserver.observe(refs.timelineScroll);
resizeObserver.observe(refs.minimapCanvas.parentElement);
window.addEventListener("resize", clampDetailPanelHeight);
populateFilters();
render();
void initializeRayJobImport();
window.requestAnimationFrame(clampDetailPanelHeight);
