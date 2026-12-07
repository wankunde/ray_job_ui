import assert from "node:assert/strict";
import test from "node:test";

import {
  formatClock,
  formatDuration,
  niceTickStep,
  parseTrace,
  TraceParseError,
} from "../public/js/trace-parser.mjs";

function complete(name, ts, dur, extras = {}) {
  return {
    ph: "X",
    name,
    cat: extras.cat || "task",
    cname: extras.cname || "generic_work",
    pid: extras.pid ?? 0,
    tid: extras.tid ?? 0,
    ts,
    dur,
    args: extras.args || {},
  };
}

test("parses process and thread metadata", () => {
  const analysis = parseTrace(
    [
      {
        ph: "M",
        name: "process_name",
        pid: 3,
        args: { name: "Node A" },
      },
      {
        ph: "M",
        name: "thread_name",
        pid: 3,
        tid: 7,
        args: { name: "worker:abc" },
      },
      complete("submit", 100, 20, {
        pid: 3,
        tid: 7,
        args: { job_id: "42" },
      }),
    ],
    { fileName: "sample.json" },
  );

  assert.equal(analysis.sourceFormat, "array");
  assert.equal(analysis.summary.eventCount, 1);
  assert.equal(analysis.summary.metadataCount, 2);
  assert.equal(analysis.summary.processCount, 1);
  assert.equal(analysis.summary.trackCount, 1);
  assert.equal(analysis.summary.jobId, "42");
  assert.equal(analysis.processes[0].name, "Node A");
  assert.equal(analysis.processes[0].tracks[0].name, "worker:abc");
  assert.equal(analysis.fileName, "sample.json");
});

test("accepts the Chrome traceEvents wrapper", () => {
  const analysis = parseTrace({
    traceEvents: [complete("execute", 10, 4)],
  });

  assert.equal(analysis.sourceFormat, "traceEvents");
  assert.equal(analysis.events.length, 1);
});

test("keeps color grouping by cname with the high-contrast palette", () => {
  const analysis = parseTrace([
    complete("submit-a", 0, 10, { cname: "generic_work" }),
    complete("submit-b", 20, 10, { cname: "generic_work" }),
    complete("load", 40, 10, { cname: "rail_load", tid: 1 }),
    complete("execute", 60, 10, { cname: "rail_animation", tid: 2 }),
  ]);

  const [submitA, submitB, load, execute] = analysis.events;
  assert.equal(submitA.color, submitB.color);
  assert.equal(submitA.color, "#2563eb");
  assert.equal(load.color, "#c2410c");
  assert.equal(execute.color, "#0e7490");
});

test("assigns nested and sequential slices to the expected lanes", () => {
  const analysis = parseTrace([
    complete("outer", 100, 100),
    complete("inner", 110, 20),
    complete("inner-2", 120, 5),
    complete("later", 250, 10),
  ]);

  const events = analysis.events;
  assert.equal(events.find((event) => event.name === "outer").depth, 0);
  assert.equal(events.find((event) => event.name === "inner").depth, 1);
  assert.equal(events.find((event) => event.name === "inner-2").depth, 2);
  assert.equal(events.find((event) => event.name === "later").depth, 0);
});

test("counts unsupported and invalid events without failing", () => {
  const analysis = parseTrace([
    complete("valid", 0, 10),
    { ph: "C", name: "counter", pid: 0, tid: 0 },
    { ph: "X", name: "broken", pid: 0, tid: 0, ts: "bad", dur: 10 },
  ]);

  assert.equal(analysis.events.length, 1);
  assert.equal(analysis.unsupportedCount, 1);
  assert.equal(analysis.invalidCount, 1);
  assert.deepEqual(analysis.unsupportedEvents, [{ phase: "C", count: 1 }]);
});

test("rejects malformed and empty traces", () => {
  assert.throws(() => parseTrace("{"), TraceParseError);
  assert.throws(() => parseTrace({}), TraceParseError);
  assert.throws(
    () => parseTrace([{ ph: "M", name: "process_name", pid: 0 }]),
    TraceParseError,
  );
});

test("formats duration, clock, and tick values", () => {
  assert.equal(formatDuration(1_500_000), "1.500000 s");
  assert.equal(formatDuration(2_500), "2.500 ms");
  assert.equal(formatDuration(42), "42.00 µs");
  assert.equal(formatClock(3_723_004_000), "01:02:03.004");
  assert.equal(niceTickStep(1_000, 10), 100);
  assert.equal(niceTickStep(15_500_000, 8), 2_000_000);
});
