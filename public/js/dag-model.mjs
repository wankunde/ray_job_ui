import { orderOperatorStages } from "./operator-order.mjs";

const MICROSECONDS_PER_SECOND = 1_000_000;
const INCOMPLETE_THRESHOLD = 95;
const GPU_NAME_PATTERN =
  /(gpu|qwen|transcrib|embedding|model|inference|vision)/i;

function asText(value, fallback = "") {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  return String(value);
}

function taskWorkRecords(group) {
  return group.tracks.flatMap((track) => track.workTasks);
}

function percentile(sortedValues, fraction) {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil(sortedValues.length * fraction) - 1),
  );
  return sortedValues[index];
}

function round(value, digits = 1) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function operatorLabel(stageName) {
  const mapBatches = stageName.match(/^MapBatches\((.*)\)$/);
  const inner = mapBatches ? mapBatches[1] : stageName;
  return inner.replace(/Mapper$/, "");
}

function operatorKind(stageName, actorPoolStrategy) {
  if (/^MapBatches\(/.test(stageName)) {
    return actorPoolStrategy ? "Actor Map" : "MapBatches";
  }
  if (/^Sink/i.test(stageName)) {
    return "Sink";
  }
  if (/^StreamingRepartition/i.test(stageName)) {
    return "Repartition";
  }
  if (/^ReadRange/i.test(stageName)) {
    return "Read";
  }
  if (/^Map(?:\(|$)/i.test(stageName)) {
    return "Map";
  }
  return "Operator";
}

export function inferDagDevice(stageName) {
  return GPU_NAME_PATTERN.test(asText(stageName)) ? "gpu" : "cpu";
}

function buildNode(group, order, analysis) {
  const taskRecords = taskWorkRecords(group);
  const durations = taskRecords
    .map(
      (task) =>
        Math.max(0, Number(task.envelope.duration) || 0) /
        MICROSECONDS_PER_SECOND,
    )
    .sort((left, right) => left - right);
  const taskIds = new Set(
    taskRecords.map((task) => asText(task.taskId)).filter(Boolean),
  );
  const actorIds = new Set(
    taskRecords
      .map((task) => asText(task.envelope.args?.actor_id))
      .filter(Boolean),
  );
  const actorPoolStrategy =
    /^MapBatches\(/.test(group.name) && actorIds.size > 0;
  const observedEvents = group.tracks.reduce(
    (total, track) => total + track.events.length,
    0,
  );
  const startValues = taskRecords.map((task) => task.envelope.start);
  const endValues = taskRecords.map((task) => task.envelope.end);
  const fallbackStart = Math.min(
    Infinity,
    ...group.tracks.flatMap((track) =>
      track.events.map((event) => event.start),
    ),
  );
  const fallbackEnd = Math.max(
    -Infinity,
    ...group.tracks.flatMap((track) =>
      track.events.map((event) => event.end),
    ),
  );
  const tasks = group.taskCount || taskIds.size;
  const complete = group.completeTaskCount || 0;
  const completePct = tasks > 0 ? round((complete / tasks) * 100, 1) : 0;
  const totalDuration = durations.reduce(
    (total, duration) => total + duration,
    0,
  );
  const start = Number.isFinite(fallbackStart)
    ? Math.min(fallbackStart, ...startValues)
    : analysis.start;
  const end = Number.isFinite(fallbackEnd)
    ? Math.max(fallbackEnd, ...endValues)
    : analysis.end;
  const kind = operatorKind(group.name, actorPoolStrategy);

  return {
    id: `dag-operator-${order}`,
    order,
    label: operatorLabel(group.name),
    fullName: group.name,
    kind,
    actorPoolStrategy,
    device: inferDagDevice(group.name),
    deviceInference: "name-heuristic",
    tasks,
    complete,
    completePct,
    events: observedEvents,
    avgSec: tasks > 0 ? totalDuration / tasks : 0,
    p95Sec: percentile(durations, 0.95),
    maxSec: durations.at(-1) || 0,
    startSec: Math.max(0, (start - analysis.start) / MICROSECONDS_PER_SECOND),
    endSec: Math.max(0, (end - analysis.start) / MICROSECONDS_PER_SECOND),
    incomplete: tasks > 0 && completePct < INCOMPLETE_THRESHOLD,
  };
}

export function buildDagEdges(nodes) {
  return nodes.slice(0, -1).map((node, index) => ({
    id: `dag-edge-${index}`,
    from: node.id,
    to: nodes[index + 1].id,
    evidence: "adjacent-stage-order",
  }));
}

export function buildDagModel(analysis, options = {}) {
  const groups =
    options.scheduleView?.groups ||
    options.scheduleGroups ||
    [];
  const eligibleGroups = groups.filter((group) => group.taskCount > 0);
  const orderResult = orderOperatorStages(eligibleGroups, {
    operatorOrder: options.operatorOrder,
  });
  const nodes = orderResult.groups.map((group, order) =>
    buildNode(group, order, analysis),
  );
  const edges = buildDagEdges(nodes);
  const taskCount = nodes.reduce((total, node) => total + node.tasks, 0);
  const completeTaskCount = nodes.reduce(
    (total, node) => total + node.complete,
    0,
  );
  const incompleteCount = nodes.filter((node) => node.incomplete).length;
  const gpuCount = nodes.filter((node) => node.device === "gpu").length;

  return {
    nodes,
    edges,
    operatorCount: nodes.length,
    edgeCount: edges.length,
    taskCount,
    completeTaskCount,
    incompleteCount,
    gpuCount,
    orderEvidence: orderResult.evidence,
    hint:
      orderResult.evidence.kind === "ray-dashboard-api"
        ? "Ray Dashboard operator order · candidate topology"
        : "Logical operator order · candidate topology",
    firstLabel: "Operators",
    firstValue: nodes.length,
    secondLabel: "Tasks",
    secondValue: taskCount,
    tabCount: nodes.length,
  };
}
