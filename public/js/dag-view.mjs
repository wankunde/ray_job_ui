const SVG_NS = "http://www.w3.org/2000/svg";
const VIEWBOX_WIDTH = 1000;
const VIEWBOX_HEIGHT = 720;
const NODE_WIDTH = 300;
const NODE_HEIGHT = 148;
const NODE_X = (VIEWBOX_WIDTH - NODE_WIDTH) / 2;
const NODE_START_Y = 64;
const NODE_GAP = 26;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 3.2;
const VIEW_PADDING = 36;

function svgElement(tag, attributes = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, String(value));
  }
  return element;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );
}

function formatInteger(value) {
  return new Intl.NumberFormat("en-US").format(Number(value) || 0);
}

function formatSeconds(value) {
  const seconds = Math.max(0, Number(value) || 0);
  if (seconds >= 3600) {
    return `${(seconds / 3600).toFixed(1)}h`;
  }
  if (seconds >= 100) {
    return `${seconds.toFixed(0)}s`;
  }
  if (seconds >= 10) {
    return `${seconds.toFixed(1)}s`;
  }
  if (seconds >= 1) {
    return `${seconds.toFixed(2)}s`;
  }
  if (seconds >= 0.01) {
    return `${seconds.toFixed(3)}s`;
  }
  return `${Math.max(1, Math.round(seconds * 1000))}ms`;
}

function formatTraceTime(value) {
  const totalSeconds = Math.max(0, Math.round(Number(value) || 0));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h${String(minutes).padStart(2, "0")}m`;
  }
  if (minutes > 0) {
    return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  }
  return `${seconds}s`;
}

function formatSpan(start, end) {
  return `${formatTraceTime(start)} → ${formatTraceTime(end)}`;
}

function truncateLabel(value, maximum = 27) {
  const text = String(value ?? "");
  return text.length > maximum ? `${text.slice(0, maximum - 1)}…` : text;
}

function nodeTypeLabel(operator) {
  const implementation =
    operator.kind === "Actor Map"
      ? "MapBatches · ActorPoolStrategy"
      : operator.kind;
  return `${operator.device.toUpperCase()} · ${implementation}`;
}

function orderEvidenceText(model) {
  const evidence = model?.orderEvidence;
  if (evidence?.kind === "ray-dashboard-api") {
    return `算子顺序来自 Ray Dashboard /api/data/datasets/${
      evidence.jobId || "{job_id}"
    } 的 ${evidence.datasetId || "dataset"}，匹配 ${
      evidence.matchedStages
    } / ${evidence.totalApiOperators} 个 API 算子。`;
  }
  if (evidence?.kind === "pipeline-profile") {
    return `算子顺序匹配到已知 pipeline profile「${evidence.profileName}」，共匹配 ${evidence.matchedStages} 个 Stage。`;
  }
  return "未识别到 Ray Dashboard 算子顺序或已知 pipeline profile，算子顺序回退为 Stage 首次出现顺序。";
}

export function createDagView(root) {
  const svg = root.querySelector("#dagSvg");
  const background = root.querySelector("#dagBackground");
  const viewport = root.querySelector("#dagViewport");
  const edgeLayer = root.querySelector("#dagEdgeLayer");
  const nodeLayer = root.querySelector("#dagNodeLayer");
  const canvas = root.querySelector("#dagCanvas");
  const inspector = root.querySelector("#dagInspector");
  const inspectorBody = root.querySelector("#dagInspectorBody");
  const inspectorClose = root.querySelector("#dagInspectorClose");
  const visibleCount = root.querySelector("#dagVisibleCount");
  const operatorCount = root.querySelector("#dagOperatorCount");
  const edgeCount = root.querySelector("#dagEdgeCount");
  const incompleteCount = root.querySelector("#dagIncompleteCount");
  const riskButton = root.querySelector("#dagRiskButton");
  const clearButton = root.querySelector("#dagClearButton");
  const zoomInButton = root.querySelector("#dagZoomInButton");
  const zoomOutButton = root.querySelector("#dagZoomOutButton");
  const zoomFitButton = root.querySelector("#dagZoomFitButton");
  const zoomLevel = root.querySelector("#dagZoomLevel");

  let model = null;
  let selectedId = null;
  let searchQuery = "";
  let riskOnly = false;
  let operatorById = new Map();
  let incoming = new Map();
  let outgoing = new Map();
  let nodeElements = new Map();
  let edgeElements = [];
  let visibleNodeCount = 0;
  let viewportTransform = { scale: 1, x: 0, y: 0 };
  let panGesture = null;

  function graphBounds() {
    const nodes = model?.nodes || [];
    const bottom =
      nodes.length > 0
        ? NODE_START_Y +
          (nodes.length - 1) * (NODE_HEIGHT + NODE_GAP) +
          NODE_HEIGHT
        : VIEWBOX_HEIGHT;
    return {
      left: NODE_X,
      right: NODE_X + NODE_WIDTH,
      top: NODE_START_Y,
      bottom,
      width: NODE_WIDTH,
      height: Math.max(1, bottom - NODE_START_Y),
    };
  }

  function nodePosition(operator) {
    return {
      x: NODE_X,
      y: NODE_START_Y + operator.order * (NODE_HEIGHT + NODE_GAP),
    };
  }

  function normalizeViewport(next) {
    const scale = clamp(next.scale, MIN_ZOOM, MAX_ZOOM);
    const bounds = graphBounds();
    const scaledWidth = bounds.width * scale;
    const scaledHeight = bounds.height * scale;
    let x;
    let y;

    if (scaledWidth <= VIEWBOX_WIDTH - VIEW_PADDING * 2) {
      x = (VIEWBOX_WIDTH - scaledWidth) / 2 - bounds.left * scale;
    } else {
      const minimumX = VIEW_PADDING - bounds.right * scale;
      const maximumX = VIEWBOX_WIDTH - VIEW_PADDING - bounds.left * scale;
      x = clamp(next.x, minimumX, maximumX);
    }

    if (scaledHeight <= VIEWBOX_HEIGHT - VIEW_PADDING * 2) {
      y =
        (VIEWBOX_HEIGHT - scaledHeight) / 2 -
        bounds.top * scale;
    } else {
      const minimumY = VIEW_PADDING - bounds.bottom * scale;
      const maximumY = VIEWBOX_HEIGHT - VIEW_PADDING - bounds.top * scale;
      y = clamp(next.y, minimumY, maximumY);
    }

    return { scale, x, y };
  }

  function applyViewportTransform(next) {
    viewportTransform = normalizeViewport(next);
    viewport.setAttribute(
      "transform",
      `translate(${viewportTransform.x} ${viewportTransform.y}) scale(${viewportTransform.scale})`,
    );
    zoomLevel.textContent = `${Math.round(viewportTransform.scale * 100)}%`;
  }

  function resetViewport() {
    const bounds = graphBounds();
    applyViewportTransform({
      scale: 1,
      x: (VIEWBOX_WIDTH - bounds.width) / 2 - bounds.left,
      y: VIEW_PADDING - bounds.top,
    });
  }

  function fitViewport() {
    const bounds = graphBounds();
    const scale = clamp(
      Math.min(
        (VIEWBOX_WIDTH - VIEW_PADDING * 2) / bounds.width,
        (VIEWBOX_HEIGHT - VIEW_PADDING * 2) / bounds.height,
      ),
      MIN_ZOOM,
      MAX_ZOOM,
    );
    applyViewportTransform({
      scale,
      x: (VIEWBOX_WIDTH - bounds.width * scale) / 2 - bounds.left * scale,
      y: (VIEWBOX_HEIGHT - bounds.height * scale) / 2 - bounds.top * scale,
    });
  }

  function clientPointToSvg(clientX, clientY) {
    const matrix = svg.getScreenCTM();
    if (!matrix) {
      return { x: VIEWBOX_WIDTH / 2, y: VIEWBOX_HEIGHT / 2 };
    }
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    return point.matrixTransform(matrix.inverse());
  }

  function zoomAt(nextScale, anchor = {
    x: VIEWBOX_WIDTH / 2,
    y: VIEWBOX_HEIGHT / 2,
  }) {
    const scale = clamp(nextScale, MIN_ZOOM, MAX_ZOOM);
    const ratio = scale / viewportTransform.scale;
    applyViewportTransform({
      scale,
      x: anchor.x - (anchor.x - viewportTransform.x) * ratio,
      y: anchor.y - (anchor.y - viewportTransform.y) * ratio,
    });
  }

  function edgePath(from, to) {
    const start = nodePosition(from);
    const end = nodePosition(to);
    const x1 = start.x + NODE_WIDTH / 2;
    const y1 = start.y + NODE_HEIGHT;
    const x2 = end.x + NODE_WIDTH / 2;
    const y2 = end.y;
    const bendY = y1 + (y2 - y1) * 0.52;
    return `M ${x1} ${y1} C ${x1} ${bendY}, ${x2} ${bendY}, ${x2} ${y2}`;
  }

  function metricText(parent, x, y, label, value) {
    const labelElement = svgElement("text", {
      x,
      y,
      class: "dag-metric-label",
    });
    labelElement.textContent = label;
    const valueElement = svgElement("text", {
      x,
      y: y + 17,
      class: "dag-metric-value",
    });
    valueElement.textContent = value;
    parent.append(labelElement, valueElement);
  }

  function riskBadge(parent, position) {
    const badge = svgElement("g", { class: "dag-risk-mark" });
    badge.append(
      svgElement("rect", {
        x: position.x + NODE_WIDTH - 88,
        y: position.y + 9,
        width: 74,
        height: 16,
        rx: 8,
        class: "dag-risk-badge-bg",
      }),
    );
    const text = svgElement("text", {
      x: position.x + NODE_WIDTH - 51,
      y: position.y + 20.5,
      class: "dag-risk-badge-text",
      "text-anchor": "middle",
    });
    text.textContent = "INCOMPLETE";
    badge.append(text);
    parent.append(badge);
  }

  function renderEdges() {
    edgeLayer.replaceChildren();
    edgeElements = [];
    for (const edge of model?.edges || []) {
      const from = operatorById.get(edge.from);
      const to = operatorById.get(edge.to);
      if (!from || !to) {
        continue;
      }
      const path = svgElement("path", {
        d: edgePath(from, to),
        class: "dag-edge",
        "marker-end": "url(#dagArrow)",
      });
      path.dataset.from = edge.from;
      path.dataset.to = edge.to;
      edgeLayer.append(path);
      edgeElements.push(path);
    }
  }

  function renderNodes() {
    nodeLayer.replaceChildren();
    nodeElements = new Map();

    for (const operator of model?.nodes || []) {
      const position = nodePosition(operator);
      const group = svgElement("g", {
        class: `dag-node ${operator.device}${
          operator.incomplete ? " risk" : ""
        }`,
        tabindex: "0",
        role: "button",
        "aria-label": `${operator.device.toUpperCase()} operator ${
          operator.label
        }, ${operator.tasks} tasks, ${operator.completePct}% complete`,
        "data-id": operator.id,
      });
      const accessibilityTitle = svgElement("title");
      accessibilityTitle.textContent = `${operator.fullName} · ${formatInteger(
        operator.tasks,
      )} tasks · ${operator.completePct}% complete`;

      const mask = svgElement("rect", {
        x: position.x - 3,
        y: position.y - 3,
        width: NODE_WIDTH + 6,
        height: NODE_HEIGHT + 6,
        rx: 14,
        class: "dag-node-mask",
      });
      const surface = svgElement("rect", {
        x: position.x,
        y: position.y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        rx: 11,
        class: "dag-node-surface",
      });
      const accent = svgElement("rect", {
        x: position.x,
        y: position.y,
        width: 5,
        height: NODE_HEIGHT,
        rx: 2.5,
        class: "dag-node-accent",
      });
      const title = svgElement("text", {
        x: position.x + 15,
        y: position.y + 22,
        class: "dag-node-title",
      });
      title.textContent = truncateLabel(operator.label);
      const type = svgElement("text", {
        x: position.x + 15,
        y: position.y + 39,
        class: "dag-node-type",
      });
      type.textContent = nodeTypeLabel(operator);
      const divider = svgElement("line", {
        x1: position.x + 15,
        y1: position.y + 48,
        x2: position.x + NODE_WIDTH - 15,
        y2: position.y + 48,
        class: "dag-node-divider",
      });
      group.append(
        accessibilityTitle,
        mask,
        surface,
        accent,
        title,
        type,
        divider,
      );

      const metricX = [
        position.x + 15,
        position.x + 116,
        position.x + 217,
      ];
      metricText(
        group,
        metricX[0],
        position.y + 61,
        "Tasks",
        formatInteger(operator.tasks),
      );
      metricText(
        group,
        metricX[1],
        position.y + 61,
        "Done",
        `${operator.completePct}%`,
      );
      metricText(
        group,
        metricX[2],
        position.y + 61,
        "Events",
        formatInteger(operator.events),
      );
      metricText(
        group,
        metricX[0],
        position.y + 88,
        "Avg",
        formatSeconds(operator.avgSec),
      );
      metricText(
        group,
        metricX[1],
        position.y + 88,
        "P95",
        formatSeconds(operator.p95Sec),
      );
      metricText(
        group,
        metricX[2],
        position.y + 88,
        "Max",
        formatSeconds(operator.maxSec),
      );

      group.append(
        svgElement("rect", {
          x: position.x + 15,
          y: position.y + 111,
          width: NODE_WIDTH - 30,
          height: 5,
          rx: 2.5,
          class: "dag-progress-bg",
        }),
        svgElement("rect", {
          x: position.x + 15,
          y: position.y + 111,
          width:
            (NODE_WIDTH - 30) * clamp(operator.completePct / 100, 0, 1),
          height: 5,
          rx: 2.5,
          class: "dag-progress-value",
        }),
      );

      const span = svgElement("text", {
        x: position.x + 15,
        y: position.y + 138,
        class: "dag-node-meta",
      });
      span.textContent = formatSpan(operator.startSec, operator.endSec);
      const completed = svgElement("text", {
        x: position.x + NODE_WIDTH - 15,
        y: position.y + 138,
        class: "dag-node-meta",
        "text-anchor": "end",
      });
      completed.textContent = `${formatInteger(
        operator.complete,
      )} / ${formatInteger(operator.tasks)} done`;
      group.append(span, completed);

      if (operator.incomplete) {
        riskBadge(group, position);
      }

      group.addEventListener("click", (event) => {
        event.stopPropagation();
        selectOperator(operator.id);
      });
      group.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectOperator(operator.id);
        }
      });

      nodeLayer.append(group);
      nodeElements.set(operator.id, group);
    }
  }

  function collectRelated(startId, adjacency) {
    const seen = new Set();
    const queue = [...(adjacency.get(startId) || [])];
    while (queue.length > 0) {
      const id = queue.shift();
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      queue.push(...(adjacency.get(id) || []));
    }
    return seen;
  }

  function operatorOrder(leftId, rightId) {
    return (
      (operatorById.get(leftId)?.order || 0) -
      (operatorById.get(rightId)?.order || 0)
    );
  }

  function renderInspector(upstream, downstream) {
    if (!selectedId) {
      inspector.hidden = true;
      return;
    }

    const operator = operatorById.get(selectedId);
    if (!operator) {
      inspector.hidden = true;
      return;
    }

    const upstreamLabels =
      upstream.size > 0
        ? [...upstream]
            .sort(operatorOrder)
            .map((id) => operatorById.get(id)?.label)
            .filter(Boolean)
            .join(" → ")
        : "Source";
    const downstreamLabels =
      downstream.size > 0
        ? [...downstream]
            .sort(operatorOrder)
            .reverse()
            .map((id) => operatorById.get(id)?.label)
            .filter(Boolean)
            .join(" → ")
        : "Terminal";
    const status = operator.incomplete ? "Incomplete" : "Complete";
    const evidence = [
      "节点指标来自当前 trace 的 task lifecycle。",
      orderEvidenceText(model),
      "连接线连接逻辑顺序中的相邻算子，是候选拓扑；trace 不含 operator_id、block_id 或 parent_task_id。",
      operator.actorPoolStrategy
        ? "ActorPoolStrategy 由 actor_id 与 MapWorker(MapBatches(...)) 任务名推断，trace 不含 min_size / max_size。"
        : "",
      "CPU/GPU 归属根据算子名推断；trace 不含资源类型字段。",
    ]
      .filter(Boolean)
      .join(" ");

    inspectorBody.innerHTML = `
      <div class="dag-inspector-kicker">
        <span>${escapeHtml(nodeTypeLabel(operator))}</span>
        <span class="badge ${
          operator.incomplete ? "bg-orange-lt" : "bg-green-lt"
        }">${status}</span>
      </div>
      <h3 class="dag-inspector-title">${escapeHtml(operator.label)}</h3>
      <p class="dag-inspector-fullname">${escapeHtml(operator.fullName)}</p>

      <div class="dag-metric-grid">
        <div><span>Tasks</span><strong>${formatInteger(
          operator.tasks,
        )}</strong></div>
        <div><span>Average</span><strong>${formatSeconds(
          operator.avgSec,
        )}</strong></div>
        <div><span>P95</span><strong>${formatSeconds(
          operator.p95Sec,
        )}</strong></div>
        <div><span>Max</span><strong>${formatSeconds(
          operator.maxSec,
        )}</strong></div>
      </div>

      <div class="dag-progress-section">
        <div class="dag-progress-heading">
          <span>Task completion</span>
          <strong>${formatInteger(operator.complete)} / ${formatInteger(
            operator.tasks,
          )}</strong>
        </div>
        <div class="progress progress-sm">
          <div class="progress-bar" style="width:${operator.completePct}%"></div>
        </div>
      </div>

      <section class="dag-inspector-section">
        <h4>Dependency path</h4>
        <div class="dag-path-chip"><span>Up</span><strong>${escapeHtml(
          upstreamLabels,
        )}</strong></div>
        <div class="dag-path-chip"><span>Now</span><strong>${escapeHtml(
          operator.label,
        )}</strong></div>
        <div class="dag-path-chip"><span>Down</span><strong>${escapeHtml(
          downstreamLabels,
        )}</strong></div>
      </section>

      <section class="dag-inspector-section">
        <h4>Observed span</h4>
        <div class="dag-path-chip"><span>Trace</span><strong>${formatSpan(
          operator.startSec,
          operator.endSec,
        )}</strong></div>
      </section>

      <p class="dag-evidence-note"><strong>Evidence:</strong> ${escapeHtml(
        evidence,
      )}</p>
    `;
    inspector.hidden = false;
  }

  function updateSelection() {
    const hasSelection = Boolean(selectedId);
    svg.classList.toggle("has-selection", hasSelection);
    const upstream = hasSelection
      ? collectRelated(selectedId, incoming)
      : new Set();
    const downstream = hasSelection
      ? collectRelated(selectedId, outgoing)
      : new Set();
    const related = new Set(
      [selectedId, ...upstream, ...downstream].filter(Boolean),
    );

    for (const [id, element] of nodeElements) {
      element.classList.toggle("selected", id === selectedId);
      element.classList.toggle("related", related.has(id));
    }

    for (const edge of edgeElements) {
      const active =
        hasSelection &&
        related.has(edge.dataset.from) &&
        related.has(edge.dataset.to);
      edge.classList.toggle("active", active);
      edge.setAttribute(
        "marker-end",
        active ? "url(#dagArrowActive)" : "url(#dagArrow)",
      );
    }

    renderInspector(upstream, downstream);
  }

  function selectOperator(id) {
    selectedId = selectedId === id ? null : id;
    updateSelection();
  }

  function clearSelection() {
    if (!selectedId) {
      return;
    }
    selectedId = null;
    updateSelection();
  }

  function operatorMatches(operator) {
    if (riskOnly && !operator.incomplete) {
      return false;
    }
    if (!searchQuery) {
      return true;
    }
    return [
      operator.label,
      operator.fullName,
      operator.kind,
      operator.device,
      operator.tasks,
      operator.completePct,
    ]
      .join(" ")
      .toLowerCase()
      .includes(searchQuery);
  }

  function applyFilters() {
    const visibleIds = new Set();
    for (const operator of model?.nodes || []) {
      if (operatorMatches(operator)) {
        visibleIds.add(operator.id);
      }
      nodeElements
        .get(operator.id)
        ?.classList.toggle("filtered", !visibleIds.has(operator.id));
    }

    for (const edge of edgeElements) {
      const visible =
        visibleIds.has(edge.dataset.from) &&
        visibleIds.has(edge.dataset.to);
      edge.classList.toggle("filtered", !visible);
    }

    if (selectedId && !visibleIds.has(selectedId)) {
      selectedId = null;
    }
    updateSelection();

    visibleNodeCount = visibleIds.size;
    const total = model?.operatorCount || 0;
    visibleCount.textContent =
      visibleNodeCount === total
        ? `${total} nodes`
        : `${visibleNodeCount} / ${total} nodes`;
    svg.classList.toggle(
      "searching",
      Boolean(searchQuery || riskOnly),
    );
    riskButton.classList.toggle("active", riskOnly);
    riskButton.setAttribute("aria-pressed", String(riskOnly));
    return visibleNodeCount;
  }

  function updateModelSummary() {
    const total = model?.operatorCount || 0;
    operatorCount.textContent = `${total} operator${total === 1 ? "" : "s"}`;
    edgeCount.textContent = `${model?.edgeCount || 0} candidate edges`;
    edgeCount.title =
      model?.orderEvidence?.kind === "ray-dashboard-api"
        ? `Ray Dashboard order: ${model.orderEvidence.datasetId}`
        : model?.orderEvidence?.kind === "pipeline-profile"
          ? `Logical order profile: ${model.orderEvidence.profileName}`
          : "Fallback order: first observed Stage start";
    incompleteCount.textContent = `${model?.incompleteCount || 0} incomplete`;
    incompleteCount.classList.toggle(
      "is-clear",
      (model?.incompleteCount || 0) === 0,
    );
  }

  function render() {
    operatorById = new Map(
      (model?.nodes || []).map((operator) => [operator.id, operator]),
    );
    incoming = new Map(
      (model?.nodes || []).map((operator) => [operator.id, []]),
    );
    outgoing = new Map(
      (model?.nodes || []).map((operator) => [operator.id, []]),
    );
    for (const edge of model?.edges || []) {
      outgoing.get(edge.from)?.push(edge.to);
      incoming.get(edge.to)?.push(edge.from);
    }

    background.setAttribute("width", VIEWBOX_WIDTH);
    background.setAttribute("height", VIEWBOX_HEIGHT);
    renderEdges();
    renderNodes();
    updateModelSummary();
    applyFilters();
    resetViewport();
  }

  function setModel(nextModel) {
    model = nextModel;
    selectedId = null;
    inspector.hidden = true;
    render();
  }

  function setSearch(value) {
    searchQuery = String(value || "").trim().toLowerCase();
    return applyFilters();
  }

  function setRiskOnly(value) {
    riskOnly = Boolean(value);
    return applyFilters();
  }

  riskButton.addEventListener("click", () => {
    setRiskOnly(!riskOnly);
  });
  clearButton.addEventListener("click", clearSelection);
  inspectorClose.addEventListener("click", clearSelection);
  zoomInButton.addEventListener("click", () =>
    zoomAt(viewportTransform.scale * 1.2),
  );
  zoomOutButton.addEventListener("click", () =>
    zoomAt(viewportTransform.scale / 1.2),
  );
  zoomFitButton.addEventListener("click", fitViewport);
  zoomLevel.addEventListener("click", resetViewport);

  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const normalizedDelta = clamp(event.deltaY, -120, 120);
      const factor = Math.exp(-normalizedDelta * 0.002);
      zoomAt(
        viewportTransform.scale * factor,
        clientPointToSvg(event.clientX, event.clientY),
      );
    },
    { passive: false },
  );

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest?.(".dag-node")) {
      return;
    }
    event.preventDefault();
    panGesture = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: viewportTransform.x,
      originY: viewportTransform.y,
      moved: false,
    };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add("panning");
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!panGesture || panGesture.pointerId !== event.pointerId) {
      return;
    }
    const screenScale = svg.getScreenCTM()?.a || 1;
    const deltaX = (event.clientX - panGesture.startX) / screenScale;
    const deltaY = (event.clientY - panGesture.startY) / screenScale;
    panGesture.moved =
      panGesture.moved ||
      Math.hypot(
        event.clientX - panGesture.startX,
        event.clientY - panGesture.startY,
      ) > 3;
    applyViewportTransform({
      scale: viewportTransform.scale,
      x: panGesture.originX + deltaX,
      y: panGesture.originY + deltaY,
    });
  });

  function endPan(event) {
    if (!panGesture || panGesture.pointerId !== event.pointerId) {
      return;
    }
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    const moved = panGesture.moved;
    panGesture = null;
    canvas.classList.remove("panning");
    if (!moved) {
      clearSelection();
    }
  }

  canvas.addEventListener("pointerup", endPan);
  canvas.addEventListener("pointercancel", endPan);
  canvas.addEventListener("dblclick", (event) => {
    if (event.target.closest?.(".dag-node")) {
      return;
    }
    event.preventDefault();
    zoomAt(
      viewportTransform.scale * 1.35,
      clientPointToSvg(event.clientX, event.clientY),
    );
  });

  setModel(null);

  return {
    setModel,
    setSearch,
    setRiskOnly,
    clearSelection,
    fit: fitViewport,
    reset: resetViewport,
    zoomIn: () => zoomAt(viewportTransform.scale * 1.2),
    zoomOut: () => zoomAt(viewportTransform.scale / 1.2),
    hasSelection: () => Boolean(selectedId),
    visibleCount: () => visibleNodeCount,
  };
}
