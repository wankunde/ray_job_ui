const STAGE_COLORS = [
  "#b45309",
  "#2563eb",
  "#b42318",
  "#047857",
  "#7c3aed",
  "#0e7490",
  "#a21caf",
  "#4d7c0f",
];

const LANE_EPSILON = 0.001;

function asText(value, fallback = "") {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  return String(value);
}

export function deriveStageName(event) {
  if (event?.stageName) {
    return event.stageName;
  }

  const functionName = asText(
    event.args?.func_or_class_name,
    event.name || "",
  );

  if (event.category === "task::ReadRange") {
    return "ReadRange";
  }

  const mapBatchMatch = functionName.match(/MapBatches\(([^)]+)\)/);
  if (mapBatchMatch) {
    return `MapBatches(${mapBatchMatch[1]})`;
  }

  const categoryStage = asText(event.category).match(/^task::([^(:]+)/);
  if (functionName === "_map_task" && categoryStage) {
    return categoryStage[1];
  }

  return functionName || event.category || "Uncategorized";
}

function lifecyclePhase(event) {
  const category = asText(event.category);

  if (category === "task:deserialize_arguments") {
    return "deserialize";
  }
  if (category === "task:execute") {
    return "execute";
  }
  if (category === "task:store_outputs") {
    return "store";
  }
  if (event.name === "submit_task") {
    return "submit_task";
  }
  return "";
}

function isEnvelopeEvent(event) {
  if (lifecyclePhase(event)) {
    return false;
  }

  const functionName = asText(event.args?.func_or_class_name);
  return (
    event.name === "submit" ||
    event.name === "__init__" ||
    event.name === "get_location" ||
    functionName === "_map_task"
  );
}

function taskKind(envelope, events) {
  const functionName = asText(
    envelope.args?.func_or_class_name,
    events[0]?.args?.func_or_class_name,
  );

  if (functionName.endsWith(".__init__")) {
    return "init";
  }
  if (functionName.endsWith(".get_location")) {
    return "location";
  }
  return "work";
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
      (laneEnd) => laneEnd <= event.start + LANE_EPSILON,
    );

    if (lane === -1) {
      lane = laneEnds.length;
    }

    event.depth = lane;
    laneEnds[lane] = event.end;
    maxDepth = Math.max(maxDepth, lane + 1);
  }

  return {
    events: packed.sort(
      (left, right) =>
        left.start - right.start ||
        left.depth - right.depth ||
        left.index - right.index,
    ),
    maxDepth,
    height: Math.max(50, maxDepth * 22 + 9),
  };
}

function taskGroups(events) {
  const groups = new Map();

  for (const event of events) {
    const taskId = asText(event.args?.task_id);
    if (!taskId) {
      continue;
    }
    if (!groups.has(taskId)) {
      groups.set(taskId, []);
    }
    groups.get(taskId).push(event);
  }

  return [...groups.entries()].map(([taskId, groupedEvents]) => ({
    taskId,
    events: groupedEvents.sort(
      (left, right) => left.start - right.start || left.index - right.index,
    ),
  }));
}

export function buildStageAssignments(events) {
  const assignments = new Map();

  for (const group of taskGroups(events)) {
    const envelope =
      group.events.find(isEnvelopeEvent) ||
      group.events.find((event) =>
        asText(event.args?.func_or_class_name).includes("MapBatches("),
      ) ||
      group.events[0];
    assignments.set(group.taskId, deriveStageName(envelope));
  }

  return assignments;
}

export function resolveStageName(event, assignments) {
  const taskId = asText(event?.args?.task_id);
  if (taskId && assignments?.has(taskId)) {
    return assignments.get(taskId);
  }
  return deriveStageName(event);
}

export function trackHasActivityInRange(track, start, end) {
  return track.events.some(
    (event) => event.end >= start && event.start <= end,
  );
}

function phaseLabel(phase) {
  if (phase === "deserialize") {
    return "Deserialize";
  }
  if (phase === "execute") {
    return "Execute";
  }
  if (phase === "store") {
    return "Store outputs";
  }
  if (phase === "submit_task") {
    return "Submit task";
  }
  return "";
}

function buildTaskRecord(group, stageColor, trackLabel) {
  const explicitEnvelope = group.events.find(isEnvelopeEvent);
  const firstEvent = group.events[0];
  const start = Math.min(...group.events.map((event) => event.start));
  const end = Math.max(...group.events.map((event) => event.end));
  const envelope = explicitEnvelope
    ? { ...explicitEnvelope }
    : {
        ...firstEvent,
        id: `schedule-derived-${group.taskId}`,
        start,
        end,
        duration: Math.max(0, end - start),
        name: "submit",
        category: firstEvent.category,
      };
  const kind = taskKind(envelope, group.events);
  const complete = group.events.some(
    (event) => lifecyclePhase(event) === "store",
  );

  return {
    taskId: group.taskId,
    kind,
    complete,
    ordinal: null,
    envelope: {
      ...envelope,
      color: stageColor,
      displayName: "",
      derived: !explicitEnvelope,
      scheduleMeta: null,
    },
    events: group.events,
    trackLabel,
  };
}

function decorateTaskRecords(records, stageName, stageColor, trackLabel) {
  let workOrdinal = 0;

  for (const record of records) {
    if (record.kind === "work") {
      workOrdinal += 1;
      record.ordinal = workOrdinal;
    }
  }

  const envelopePhase = (record) =>
    record.kind === "work" ? "submit" : record.kind;

  const metaFor = (record, phase) => ({
    stageName,
    trackLabel,
    taskId: record.taskId,
    taskOrdinal: record.ordinal,
    taskKind: record.kind,
    phase,
    complete: record.complete,
    derived: record.envelope.derived,
  });

  const collapsed = records.map((record) => {
    const prefix =
      record.kind === "work"
        ? `#${record.ordinal}`
        : record.kind === "init"
          ? "init"
          : "location";
    const incomplete = record.complete ? "" : " (incomplete)";
    const displayName =
      record.kind === "work"
        ? `${prefix} submit${incomplete}`
        : record.kind;

    return {
      ...record.envelope,
      displayName,
      color: stageColor,
      scheduleMeta: metaFor(record, envelopePhase(record)),
    };
  });

  const expanded = [];

  for (const record of records) {
    const prefix =
      record.kind === "work"
        ? `#${record.ordinal}`
        : record.kind === "init"
          ? "init"
          : "location";

    for (const event of record.events) {
      const phase = lifecyclePhase(event);
      let suffix = phaseLabel(phase);

      if (!suffix) {
        suffix = isEnvelopeEvent(event)
          ? envelopePhase(record)
          : event.name;
      }

      expanded.push({
        ...event,
        color: stageColor,
        displayName: `${prefix} ${suffix}`,
        scheduleMeta: metaFor(record, phase || envelopePhase(record)),
      });
    }
  }

  return {
    collapsed,
    expanded,
    workTasks: records.filter((record) => record.kind === "work"),
  };
}

function actorEventsByStage(events, stageAssignments) {
  const stages = new Map();

  for (const event of events) {
    const stageName = resolveStageName(event, stageAssignments);
    if (!stages.has(stageName)) {
      stages.set(stageName, {
        name: stageName,
        events: [],
        actors: new Map(),
        unassigned: [],
      });
    }

    const stage = stages.get(stageName);
    stage.events.push(event);

    const actorId = asText(event.args?.actor_id);
    if (actorId) {
      if (!stage.actors.has(actorId)) {
        stage.actors.set(actorId, []);
      }
      stage.actors.get(actorId).push(event);
    } else {
      stage.unassigned.push(event);
    }
  }

  return stages;
}

function stageSortTime(stage) {
  const workEvents = stage.events.filter((event) => {
    const functionName = asText(event.args?.func_or_class_name);
    return (
      event.name === "submit" ||
      functionName === "_map_task" ||
      event.category === "task::ReadRange"
    );
  });
  const considered = workEvents.length > 0 ? workEvents : stage.events;
  return Math.min(...considered.map((event) => event.start));
}

function shortActorId(actorId) {
  return actorId.length > 12 ? `${actorId.slice(0, 12)}…` : actorId;
}

function buildTrack({
  events,
  trackKey,
  trackName,
  fullName,
  stageName,
  stageColor,
  index,
  actorId = null,
}) {
  const groups = taskGroups(events);
  const records = groups
    .map((group) => buildTaskRecord(group, stageColor, trackName))
    .sort(
      (left, right) =>
        left.envelope.start - right.envelope.start ||
        left.taskId.localeCompare(right.taskId),
    );
  const decorated = decorateTaskRecords(
    records,
    stageName,
    stageColor,
    trackName,
  );
  const collapsedPack = packEvents(decorated.collapsed);
  const expandedPack = packEvents(decorated.expanded);
  const completeTasks = decorated.workTasks.filter(
    (task) => task.complete,
  ).length;

  return {
    key: trackKey,
    pid: `schedule:${stageName}`,
    tid: index,
    name: trackName,
    fullName,
    description: `${decorated.workTasks.length} tasks · ${completeTasks} complete · ${events.length} events`,
    events: collapsedPack.events,
    expandedEvents: expandedPack.events,
    height: collapsedPack.height,
    expandedHeight: expandedPack.height,
    maxDepth: collapsedPack.maxDepth,
    expandable: decorated.expanded.length > decorated.collapsed.length,
    workTasks: decorated.workTasks,
    stageName,
    actorId,
  };
}

function buildStageSummaryTrack({
  tracks,
  stageName,
  stageColor,
  actorCount,
  activeActorCount,
  taskCount,
}) {
  const events = tracks
    .flatMap((track) => track.events)
    .map((event) => ({ ...event, depth: 0 }))
    .sort(
      (left, right) =>
        left.start - right.start ||
        left.duration - right.duration ||
        left.index - right.index,
    );

  const actorSummary =
    actorCount > 0
      ? `${actorCount} actors · ${activeActorCount} active · `
      : "";

  return {
    key: `schedule:${stageName}:summary`,
    pid: `schedule:${stageName}`,
    tid: -1,
    name: "Stage overview",
    fullName: `${stageName} · all actors`,
    description: `${actorSummary}${taskCount} tasks · ${events.length} events`,
    events,
    expandedEvents: events,
    height: 50,
    expandedHeight: 50,
    maxDepth: 1,
    expandable: false,
    workTasks: tracks.flatMap((track) => track.workTasks),
    stageName,
    actorId: null,
    summary: true,
    color: stageColor,
  };
}

export function buildScheduleView(analysis, options = {}) {
  const events = analysis?.events || [];
  const stageAssignments =
    options.stageAssignments || buildStageAssignments(events);
  const stages = actorEventsByStage(events, stageAssignments);
  const orderedStages = [...stages.values()].sort(
    (left, right) =>
      stageSortTime(left) - stageSortTime(right) ||
      left.name.localeCompare(right.name),
  );
  const groups = [];
  const summaries = [];
  const allActors = new Set();
  let actorTaskCount = 0;
  let completeActorTaskCount = 0;
  let taskCount = 0;

  orderedStages.forEach((stage, stageIndex) => {
    const color = STAGE_COLORS[stageIndex % STAGE_COLORS.length];
    const tracks = [];
    const actors = [...stage.actors.entries()].sort(([, left], [, right]) => {
      const leftStart = Math.min(...left.map((event) => event.start));
      const rightStart = Math.min(...right.map((event) => event.start));
      return leftStart - rightStart;
    });

    actors.forEach(([actorId, events], actorIndex) => {
      allActors.add(actorId);
      tracks.push(
        buildTrack({
          events,
          trackKey: `schedule:${stage.name}:${actorId}`,
          trackName: `actor:${shortActorId(actorId)}`,
          fullName: `actor:${actorId}`,
          stageName: stage.name,
          stageColor: color,
          index: actorIndex,
          actorId,
        }),
      );
    });

    if (stage.unassigned.length > 0) {
      const functionNames = [
        ...new Set(
          stage.unassigned.map((event) =>
            asText(event.args?.func_or_class_name),
          ),
        ),
      ].filter(Boolean);
      tracks.push(
        buildTrack({
          events: stage.unassigned,
          trackKey: `schedule:${stage.name}:unassigned`,
          trackName:
            functionNames.length === 1
              ? functionNames[0]
              : `${stage.name} tasks`,
          fullName: `${stage.name} tasks without actor_id`,
          stageName: stage.name,
          stageColor: color,
          index: actors.length,
          actorId: null,
        }),
      );
    }

    const workTasks = tracks.flatMap((track) => track.workTasks);
    taskCount += workTasks.length;
    const actorWorkTasks = tracks
      .filter((track) => track.actorId)
      .flatMap((track) => track.workTasks);
    const activeActorCount = tracks.filter(
      (track) => track.actorId && track.workTasks.length > 0,
    ).length;
    const completeTaskCount = workTasks.filter(
      (task) => task.complete,
    ).length;
    actorTaskCount += actorWorkTasks.length;
    completeActorTaskCount += actorWorkTasks.filter(
      (task) => task.complete,
    ).length;

    groups.push({
      pid: `schedule:${stage.name}`,
      badge: `${actors.length || tracks.length} ${
        actors.length === 1 ? "actor" : actors.length ? "actors" : "track"
      }`,
      name: stage.name,
      tracks,
      summaryTrack: buildStageSummaryTrack({
        tracks,
        stageName: stage.name,
        stageColor: color,
        actorCount: actors.length,
        activeActorCount,
        taskCount: workTasks.length,
      }),
      actorCount: actors.length,
      activeActorCount,
      initOnlyActorCount: actors.length - activeActorCount,
      taskCount: workTasks.length,
      completeTaskCount,
    });
    summaries.push({
      name: stage.name,
      color,
      actorCount: actors.length,
      activeActorCount,
      initOnlyActorCount: actors.length - activeActorCount,
      taskCount: workTasks.length,
      completeTaskCount,
    });
  });

  return {
    groups,
    summaries,
    stages: groups.length,
    actors: allActors.size,
    actorTasks: actorTaskCount,
    completeActorTasks: completeActorTaskCount,
    taskCount,
    hint: "Ray Data control flow · Actor task lifecycle",
    firstLabel: "Stages",
    firstValue: groups.length,
    secondLabel: "Actor tasks",
    secondValue: actorTaskCount,
    tabCount: groups.length,
  };
}

export function filterScheduleViewByStages(scheduleView, stageNames) {
  const selectedStages = new Set(stageNames || []);

  if (selectedStages.size === 0) {
    return scheduleView;
  }

  const groups = scheduleView.groups.filter((group) =>
    selectedStages.has(group.name),
  );
  const actorWorkTasks = groups.flatMap((group) =>
    group.tracks
      .filter((track) => track.actorId)
      .flatMap((track) => track.workTasks),
  );
  const actorTasks = actorWorkTasks.length;
  const completeActorTasks = actorWorkTasks.filter(
    (task) => task.complete,
  ).length;

  return {
    ...scheduleView,
    groups,
    actorTasks,
    completeActorTasks,
    firstValue: groups.length,
    secondValue: actorTasks,
  };
}
