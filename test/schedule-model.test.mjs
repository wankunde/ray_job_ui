import assert from "node:assert/strict";
import test from "node:test";

import { parseTrace } from "../public/js/trace-parser.mjs";
import {
  buildScheduleView,
  filterScheduleViewByStages,
  trackHasActivityInRange,
} from "../public/js/schedule-model.mjs";

function event({
  name,
  category,
  start,
  duration,
  pid = 0,
  tid = 0,
  taskId,
  actorId = null,
  functionName = name,
}) {
  return {
    ph: "X",
    name,
    cat: category,
    cname: "generic_work",
    pid,
    tid,
    ts: start,
    dur: duration,
    args: {
      task_id: taskId,
      actor_id: actorId,
      func_or_class_name: functionName,
      job_id: "42",
    },
  };
}

function actorTask({
  actorId,
  taskId,
  start,
  duration,
  stage,
  tid,
}) {
  return [
    event({
      name: "submit",
      category: `task::MapWorker(MapBatches(${stage})).submit`,
      start,
      duration,
      tid,
      taskId,
      actorId,
      functionName: `MapWorker(MapBatches(${stage})).submit`,
    }),
    event({
      name: "task:deserialize_arguments",
      category: "task:deserialize_arguments",
      start,
      duration: duration * 0.1,
      tid,
      taskId,
      actorId,
      functionName: `MapWorker(MapBatches(${stage})).submit`,
    }),
    event({
      name: "task:execute",
      category: "task:execute",
      start: start + duration * 0.1,
      duration: duration * 0.8,
      tid,
      taskId,
      actorId,
      functionName: `MapWorker(MapBatches(${stage})).submit`,
    }),
    event({
      name: "task:store_outputs",
      category: "task:store_outputs",
      start: start + duration * 0.9,
      duration: duration * 0.1,
      tid,
      taskId,
      actorId,
      functionName: `MapWorker(MapBatches(${stage})).submit`,
    }),
  ];
}

test("builds pipeline stages, actor tracks, and task ordinals", () => {
  const analysis = parseTrace([
    ...actorTask({
      actorId: "fast-a",
      taskId: "fast-a-1",
      start: 200,
      duration: 100,
      stage: "FastStage",
      tid: 0,
    }),
    ...actorTask({
      actorId: "fast-a",
      taskId: "fast-a-2",
      start: 320,
      duration: 100,
      stage: "FastStage",
      tid: 0,
    }),
    ...actorTask({
      actorId: "slow-a",
      taskId: "slow-a-1",
      start: 260,
      duration: 400,
      stage: "SlowStage",
      tid: 1,
    }),
  ]);
  const schedule = buildScheduleView(analysis);

  assert.deepEqual(
    schedule.groups.map((group) => group.name),
    ["MapBatches(FastStage)", "MapBatches(SlowStage)"],
  );
  assert.equal(schedule.actors, 2);
  assert.equal(schedule.actorTasks, 3);

  const fastTrack = schedule.groups[0].tracks[0];
  assert.equal(fastTrack.workTasks.length, 2);
  assert.deepEqual(
    fastTrack.events
      .filter((item) => item.scheduleMeta.taskKind === "work")
      .map((item) => item.displayName),
    ["#1 submit", "#2 submit"],
  );
  assert.equal(fastTrack.expandable, true);
  assert.ok(fastTrack.expandedEvents.length > fastTrack.events.length);
  assert.ok(
    fastTrack.events.every((item) => item.scheduleMeta.stageName === "MapBatches(FastStage)"),
  );
  assert.equal(schedule.groups[0].summaryTrack.summary, true);
  assert.equal(schedule.groups[0].summaryTrack.actorId, null);
  assert.equal(schedule.groups[0].actorCount, 1);
  assert.equal(schedule.groups[0].activeActorCount, 1);
  assert.equal(
    schedule.groups[0].summaryTrack.events.length,
    fastTrack.events.length,
  );
});

test("keeps unassigned ReadRange tasks in their own track", () => {
  const analysis = parseTrace([
    event({
      name: "ray.data._internal.execution.operators.map_operator._map_task",
      category: "task::ReadRange",
      start: 100,
      duration: 50,
      taskId: "read-1",
      functionName: "_map_task",
    }),
    event({
      name: "task:execute",
      category: "task:execute",
      start: 110,
      duration: 30,
      taskId: "read-1",
      functionName: "_map_task",
    }),
    event({
      name: "task:store_outputs",
      category: "task:store_outputs",
      start: 142,
      duration: 8,
      taskId: "read-1",
      functionName: "_map_task",
    }),
  ]);
  const schedule = buildScheduleView(analysis);

  assert.equal(schedule.groups[0].name, "ReadRange");
  assert.equal(schedule.groups[0].tracks[0].name, "_map_task");
  assert.equal(schedule.groups[0].tracks[0].workTasks.length, 1);
  assert.equal(schedule.actorTasks, 0);
  assert.equal(schedule.taskCount, 1);
});

test("uses the task envelope to separate actorless Ray Data stages", () => {
  const analysis = parseTrace([
    event({
      name: "ray.data._internal.execution.operators.map_operator._map_task",
      category: "task::Project",
      start: 100,
      duration: 50,
      taskId: "project-1",
      functionName: "_map_task",
    }),
    event({
      name: "task:execute",
      category: "task:execute",
      start: 110,
      duration: 30,
      taskId: "project-1",
      functionName: "_map_task",
    }),
    event({
      name: "ray.data._internal.execution.operators.map_operator._map_task",
      category: "task::StreamingRepartition",
      start: 200,
      duration: 50,
      taskId: "repartition-1",
      functionName: "_map_task",
    }),
    event({
      name: "task:execute",
      category: "task:execute",
      start: 210,
      duration: 30,
      taskId: "repartition-1",
      functionName: "_map_task",
    }),
    event({
      name: "ray.data._internal.execution.operators.map_operator._map_task",
      category: "task::SinkWrite",
      start: 300,
      duration: 50,
      taskId: "sink-1",
      functionName: "_map_task",
    }),
    event({
      name: "task:execute",
      category: "task:execute",
      start: 310,
      duration: 30,
      taskId: "sink-1",
      functionName: "_map_task",
    }),
  ]);
  const schedule = buildScheduleView(analysis);

  assert.deepEqual(
    schedule.groups.map((group) => group.name),
    ["Project", "StreamingRepartition", "SinkWrite"],
  );
  assert.deepEqual(
    schedule.groups.map((group) => group.tracks[0].workTasks.length),
    [1, 1, 1],
  );
  assert.ok(
    schedule.groups.every((group) =>
      group.tracks[0].events.every(
        (item) => item.scheduleMeta.stageName === group.name,
      ),
    ),
  );
});

test("represents a task cut off by the trace end as incomplete", () => {
  const analysis = parseTrace([
    event({
      name: "task:deserialize_arguments",
      category: "task:deserialize_arguments",
      start: 100,
      duration: 20,
      taskId: "slow-partial",
      actorId: "slow-a",
      functionName: "MapWorker(MapBatches(SlowStage)).submit",
    }),
  ]);
  const schedule = buildScheduleView(analysis);
  const task = schedule.groups[0].tracks[0].events[0];

  assert.equal(task.derived, true);
  assert.match(task.displayName, /#1 submit \(incomplete\)/);
  assert.equal(task.scheduleMeta.complete, false);
});

test("filters schedule groups by one or more selected stages", () => {
  const analysis = parseTrace([
    ...actorTask({
      actorId: "fast-a",
      taskId: "fast-a-1",
      start: 100,
      duration: 50,
      stage: "FastStage",
      tid: 0,
    }),
    ...actorTask({
      actorId: "slow-a",
      taskId: "slow-a-1",
      start: 200,
      duration: 90,
      stage: "SlowStage",
      tid: 1,
    }),
  ]);
  const schedule = buildScheduleView(analysis);
  const fastOnly = filterScheduleViewByStages(schedule, [
    "MapBatches(FastStage)",
  ]);
  const both = filterScheduleViewByStages(schedule, [
    "MapBatches(FastStage)",
    "MapBatches(SlowStage)",
  ]);

  assert.deepEqual(
    fastOnly.groups.map((group) => group.name),
    ["MapBatches(FastStage)"],
  );
  assert.equal(fastOnly.firstValue, 1);
  assert.equal(fastOnly.actorTasks, 1);
  assert.equal(fastOnly.secondValue, 1);
  assert.equal(both.groups.length, 2);
  assert.equal(both.actorTasks, 2);
  assert.equal(
    filterScheduleViewByStages(schedule, []),
    schedule,
  );
});

test("detects whether an actor track has activity in the selected range", () => {
  const analysis = parseTrace(
    actorTask({
      actorId: "fast-a",
      taskId: "fast-a-1",
      start: 100,
      duration: 50,
      stage: "FastStage",
      tid: 0,
    }),
  );
  const schedule = buildScheduleView(analysis);
  const track = schedule.groups[0].tracks[0];

  assert.equal(trackHasActivityInRange(track, 90, 160), true);
  assert.equal(trackHasActivityInRange(track, 150, 220), true);
  assert.equal(trackHasActivityInRange(track, 151, 220), false);
  assert.equal(trackHasActivityInRange(track, 0, 99), false);
});
