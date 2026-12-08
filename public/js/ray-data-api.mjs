import { normalizeOperatorName } from "./operator-order.mjs";

function asText(value, fallback = "") {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  return String(value);
}

function operatorName(operator) {
  return asText(
    operator?.name,
    asText(operator?.operator).replace(/_\d+$/, ""),
  );
}

function datasetCandidates(payload) {
  if (Array.isArray(payload?.datasets)) {
    return payload.datasets;
  }
  if (Array.isArray(payload?.operators)) {
    return [payload];
  }
  return [];
}

export function selectRayOperatorOrder(
  payload,
  traceStages = [],
  fallbackJobId = "",
) {
  const traceNames = new Set(
    traceStages.map((stage) => normalizeOperatorName(stage)),
  );
  let best = null;

  for (const [datasetIndex, dataset] of datasetCandidates(payload).entries()) {
    const names = [];
    const seen = new Set();

    for (const operator of dataset.operators || []) {
      const name = operatorName(operator);
      const normalized = normalizeOperatorName(name);
      if (!name || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      names.push(name);
    }

    if (names.length === 0) {
      continue;
    }

    const matchedStages = names.filter((name) =>
      traceNames.has(normalizeOperatorName(name)),
    ).length;
    const candidate = {
      datasetId: asText(dataset.dataset, `dataset_${datasetIndex}`),
      datasetIndex,
      jobId: asText(dataset.job_id, fallbackJobId),
      state: asText(dataset.state),
      operatorNames: names,
      matchedStages,
    };

    if (
      !best ||
      candidate.matchedStages > best.matchedStages ||
      (candidate.matchedStages === best.matchedStages &&
        candidate.datasetIndex < best.datasetIndex)
    ) {
      best = candidate;
    }
  }

  if (!best || best.matchedStages === 0) {
    return null;
  }

  return {
    ...best,
    operatorOrder: {
      datasetId: best.datasetId,
      jobId: best.jobId,
      operatorNames: best.operatorNames,
    },
  };
}

export function shouldUseRayDashboardProxy(locationData = globalThis.location) {
  const hostname = asText(locationData?.hostname).toLowerCase();
  if (!hostname || locationData?.protocol === "file:") {
    return false;
  }
  return hostname !== "github.io" && !hostname.endsWith(".github.io");
}

export async function fetchRayOperatorOrder({
  jobId,
  traceStages,
  fetchImpl = globalThis.fetch,
  locationData = globalThis.location,
}) {
  if (!jobId || !shouldUseRayDashboardProxy(locationData)) {
    return null;
  }

  const response = await fetchImpl(
    `./api/data/datasets/${encodeURIComponent(jobId)}`,
    {
      headers: {
        Accept: "application/json",
      },
    },
  );

  if (!response.ok) {
    throw new Error(
      `Ray Dashboard API returned HTTP ${response.status} for job ${jobId}`,
    );
  }

  return selectRayOperatorOrder(
    await response.json(),
    traceStages,
    jobId,
  );
}
