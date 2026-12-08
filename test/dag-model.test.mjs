import assert from "node:assert/strict";
import test from "node:test";

import { buildDagModel, inferDagDevice } from "../public/js/dag-model.mjs";
import { buildScheduleView } from "../public/js/schedule-model.mjs";
import { parseTrace } from "../public/js/trace-parser.mjs";

function event({
  name,
  category,
  start,
  duration,
  taskId,
  actorId = null,
  functionName = name,
}) {
  return {
    ph: "X",
    name,
    cat: category,
    cname: "generic_work",
    pid: 0,
    tid: 0,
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
  complete = true,
}) {
  const events = [
    event({
      name: "submit",
      category: `task::MapWorker(MapBatches(${stage})).submit`,
      start,
      duration,
      taskId,
      actorId,
      functionName: `MapWorker(MapBatches(${stage})).submit`,
    }),
    event({
      name: "task:deserialize_arguments",
      category: "task:deserialize_arguments",
      start,
      duration: duration * 0.1,
      taskId,
      actorId,
      functionName: `MapWorker(MapBatches(${stage})).submit`,
    }),
    event({
      name: "task:execute",
      category: "task:execute",
      start: start + duration * 0.1,
      duration: duration * 0.8,
      taskId,
      actorId,
      functionName: `MapWorker(MapBatches(${stage})).submit`,
    }),
  ];
  if (complete) {
    events.push(
      event({
        name: "task:store_outputs",
        category: "task:store_outputs",
        start: start + duration * 0.9,
        duration: duration * 0.1,
        taskId,
        actorId,
        functionName: `MapWorker(MapBatches(${stage})).submit`,
      }),
    );
  }
  return events;
}

test("builds operator nodes, metrics, device colors, and candidate edges", () => {
  const analysis = parseTrace([
    ...actorTask({
      actorId: "rename-a",
      taskId: "rename-1",
      start: 100,
      duration: 100,
      stage: "RenameCastColumnsMapper",
    }),
    ...actorTask({
      actorId: "qwen-a",
      taskId: "qwen-1",
      start: 300,
      duration: 200,
      stage: "MossQwenVerifyMapper",
    }),
    ...actorTask({
      actorId: "qwen-a",
      taskId: "qwen-2",
      start: 550,
      duration: 400,
      stage: "MossQwenVerifyMapper",
      complete: false,
    }),
    ...actorTask({
      actorId: "sink-a",
      taskId: "sink-1",
      start: 1000,
      duration: 100,
      stage: "SinkWriteMapper",
    }),
  ]);
  const schedule = buildScheduleView(analysis);
  const dag = buildDagModel(analysis, { scheduleView: schedule });

  assert.deepEqual(
    dag.nodes.map((node) => node.label),
    ["RenameCastColumns", "MossQwenVerify", "SinkWrite"],
  );
  assert.deepEqual(
    dag.nodes.map((node) => node.device),
    ["cpu", "gpu", "cpu"],
  );
  assert.equal(dag.nodes[0].actorPoolStrategy, true);
  assert.equal(dag.nodes[1].tasks, 2);
  assert.equal(dag.nodes[1].complete, 1);
  assert.equal(dag.nodes[1].completePct, 50);
  assert.equal(dag.nodes[1].incomplete, true);
  assert.equal(dag.nodes[1].p95Sec, 0.0004);
  assert.equal(dag.nodes[1].maxSec, 0.0004);
  assert.equal(dag.operatorCount, 3);
  assert.equal(dag.edgeCount, 2);
  assert.deepEqual(
    dag.edges.map((edge) => [edge.from, edge.to]),
    [
      [dag.nodes[0].id, dag.nodes[1].id],
      [dag.nodes[1].id, dag.nodes[2].id],
    ],
  );
  assert.equal(dag.incompleteCount, 1);
});

test("infers GPU display classes from operator names", () => {
  assert.equal(inferDagDevice("MapBatches(MossTranscribeDiarizeMapper)"), "gpu");
  assert.equal(inferDagDevice("MapBatches(MossEmbeddingClusterMapper)"), "gpu");
  assert.equal(inferDagDevice("MapBatches(MossQwenVerifyMapper)"), "gpu");
  assert.equal(inferDagDevice("MapBatches(ChunkAudioFetchMapper)"), "cpu");
  assert.equal(inferDagDevice("StreamingRepartition"), "cpu");
});
