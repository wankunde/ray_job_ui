import assert from "node:assert/strict";
import test from "node:test";

import {
  fetchRayOperatorOrder,
  selectRayOperatorOrder,
  shouldUseRayDashboardProxy,
} from "../public/js/ray-data-api.mjs";

const payload = {
  datasets: [
    {
      dataset: "dataset_523_0",
      job_id: "25000000",
      state: "RUNNING",
      operators: [
        { operator: "Input_0", name: "Input" },
        {
          operator: "ReadWindowedLanceSource_1",
          name: "ReadWindowedLanceSource",
        },
        {
          operator: "MapBatches(ChunkPreprocessMapper)_2",
          name: "MapBatches(ChunkPreprocessMapper)",
        },
      ],
    },
    {
      dataset: "dataset_514_0",
      job_id: "25000000",
      state: "FINISHED",
      operators: [
        { operator: "Input_0", name: "Input" },
        {
          operator: "ReadWindowedLanceSource_1",
          name: "ReadWindowedLanceSource",
        },
        {
          operator: "MapBatches(VadModelRayMapper)_2",
          name: "MapBatches(VadModelRayMapper)",
        },
        {
          operator: "MapBatches(ChunkPreprocessMapper)_3",
          name: "MapBatches(ChunkPreprocessMapper)",
        },
      ],
    },
  ],
};

test("selects the dataset whose operator order best matches trace stages", () => {
  const selected = selectRayOperatorOrder(
    payload,
    [
      "ReadWindowedLanceSource",
      "MapBatches(VadModelRayMapper)",
      "MapBatches(ChunkPreprocessMapper)",
    ],
    "25000000",
  );

  assert.equal(selected.datasetId, "dataset_514_0");
  assert.equal(selected.matchedStages, 3);
  assert.deepEqual(selected.operatorOrder.operatorNames, [
    "Input",
    "ReadWindowedLanceSource",
    "MapBatches(VadModelRayMapper)",
    "MapBatches(ChunkPreprocessMapper)",
  ]);
});

test("keeps GitHub Pages in static mode", () => {
  assert.equal(
    shouldUseRayDashboardProxy({
      protocol: "https:",
      hostname: "wankunde.github.io",
    }),
    false,
  );
  assert.equal(
    shouldUseRayDashboardProxy({
      protocol: "http:",
      hostname: "127.0.0.1",
    }),
    true,
  );
});

test("fetches the Node proxy with a relative URL", async () => {
  let requestedUrl = "";
  const result = await fetchRayOperatorOrder({
    jobId: "25000000",
    traceStages: ["ReadWindowedLanceSource"],
    locationData: {
      protocol: "http:",
      hostname: "127.0.0.1",
    },
    fetchImpl: async (url) => {
      requestedUrl = url;
      return {
        ok: true,
        json: async () => payload,
      };
    },
  });

  assert.equal(requestedUrl, "./api/data/datasets/25000000");
  assert.equal(result.datasetId, "dataset_523_0");
});
