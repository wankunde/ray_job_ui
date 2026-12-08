import assert from "node:assert/strict";
import test from "node:test";

import { orderOperatorStages } from "../public/js/operator-order.mjs";

function group(name, start) {
  return {
    name,
    tracks: [
      {
        workTasks: [
          {
            envelope: {
              start,
              end: start + 100,
            },
          },
        ],
        events: [],
      },
    ],
  };
}

test("restores the logical order of the windowed Lance vocal pipeline", () => {
  const observedOrder = [
    group("MapBatches(ChunkDenoiseMapper)", 0),
    group("MapBatches(FireRedS3Mapper)", 109),
    group("MapBatches(VadModelRayMapper)", 125),
    group("MapBatches(AudioSignalProbeMapper)", 140),
    group("MapBatches(DnsmosGpuMapper)", 142),
    group("MapBatches(SDMergeMapper)", 154),
    group("MapBatches(SegmentFilterMapper)", 217),
    group("ReadWindowedLanceSource", 5658),
    group("MapBatches(ChunkPreprocessMapper)", 88),
  ];

  const ordered = orderOperatorStages(observedOrder);

  assert.deepEqual(
    ordered.groups.map((item) => item.name),
    [
      "ReadWindowedLanceSource",
      "MapBatches(ChunkPreprocessMapper)",
      "MapBatches(VadModelRayMapper)",
      "MapBatches(AudioSignalProbeMapper)",
      "MapBatches(SDMergeMapper)",
      "MapBatches(ChunkDenoiseMapper)",
      "MapBatches(DnsmosGpuMapper)",
      "MapBatches(FireRedS3Mapper)",
      "MapBatches(SegmentFilterMapper)",
    ],
  );
  assert.equal(ordered.evidence.kind, "pipeline-profile");
  assert.equal(ordered.evidence.profileId, "lance-vocal-pipeline");
  assert.equal(ordered.evidence.matchedStages, 9);
});

test("falls back to observed start order for an unknown pipeline", () => {
  const ordered = orderOperatorStages([
    group("UnknownBeta", 200),
    group("UnknownAlpha", 100),
  ]);

  assert.deepEqual(
    ordered.groups.map((item) => item.name),
    ["UnknownAlpha", "UnknownBeta"],
  );
  assert.equal(ordered.evidence.kind, "observed-start");
});

test("prefers Ray Dashboard operator order over a pipeline profile", () => {
  const groups = [
    group("MapBatches(SegmentFilterMapper)", 0),
    group("MapBatches(FireRedS3Mapper)", 100),
    group("MapBatches(ChunkDenoiseMapper)", 200),
    group("MapBatches(VadModelRayMapper)", 300),
    group("ReadWindowedLanceSource", 400),
  ];

  const ordered = orderOperatorStages(groups, {
    operatorOrder: {
      datasetId: "dataset_514_0",
      jobId: "25000000",
      operatorNames: [
        "ReadWindowedLanceSource",
        "MapBatches(VadModelRayMapper)",
        "MapBatches(ChunkDenoiseMapper)",
        "MapBatches(FireRedS3Mapper)",
        "MapBatches(SegmentFilterMapper)",
      ],
    },
  });

  assert.deepEqual(
    ordered.groups.map((item) => item.name),
    [
      "ReadWindowedLanceSource",
      "MapBatches(VadModelRayMapper)",
      "MapBatches(ChunkDenoiseMapper)",
      "MapBatches(FireRedS3Mapper)",
      "MapBatches(SegmentFilterMapper)",
    ],
  );
  assert.equal(ordered.evidence.kind, "ray-dashboard-api");
  assert.equal(ordered.evidence.datasetId, "dataset_514_0");
  assert.equal(ordered.evidence.matchedStages, 5);
  assert.deepEqual(ordered.evidence.unmatchedTraceStages, []);
});
