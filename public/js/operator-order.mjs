const PIPELINE_PROFILES = [
  {
    id: "lance-vocal-pipeline",
    name: "Windowed Lance vocal pipeline",
    stages: [
      "Input",
      "ReadWindowedLanceSource",
      "ChunkPreprocess",
      "VadModelRay",
      "AudioSignalProbe",
      "SDMerge",
      "ChunkDenoise",
      "DnsmosGpu",
      "FireRedS3",
      "SegmentFilter",
    ],
  },
  {
    id: "moss-media-pipeline",
    name: "MOSS media pipeline",
    stages: [
      "RenameCastColumns",
      "StreamingRepartition",
      "MossTranscribeDiarize",
      "MossEmbeddingCluster",
      "MossQwenVerify",
      "MossIntervalSelector",
      "DedupOp",
      "UgcChunkPlan",
      "UgcCidAudio",
      "ChunkAudioFetch",
      "Project",
      "SinkWrite",
    ],
  },
];

export function normalizeOperatorName(value) {
  const mapBatches = String(value || "").match(/^MapBatches\((.*)\)$/);
  const inner = mapBatches ? mapBatches[1] : String(value || "");
  return inner
    .replace(/Mapper$/, "")
    .replace(/[^a-z0-9]+/gi, "")
    .toLowerCase();
}

function groupRuntimeStart(group) {
  const workTasks = group.tracks.flatMap((track) => track.workTasks);
  if (workTasks.length > 0) {
    return Math.min(...workTasks.map((task) => task.envelope.start));
  }
  return Math.min(
    ...group.tracks.flatMap((track) =>
      track.events.map((event) => event.start),
    ),
  );
}

function matchedProfile(groups) {
  const groupLabels = new Map(
    groups.map((group) => [normalizeOperatorName(group.name), group]),
  );
  let bestMatch = null;

  for (const profile of PIPELINE_PROFILES) {
    const matched = profile.stages.filter((stage) =>
      groupLabels.has(normalizeOperatorName(stage)),
    );
    if (
      !bestMatch ||
      matched.length > bestMatch.matched.length ||
      (matched.length === bestMatch.matched.length &&
        matched.length / profile.stages.length >
          bestMatch.matched.length / bestMatch.profile.stages.length)
    ) {
      bestMatch = { profile, matched };
    }
  }

  if (!bestMatch || bestMatch.matched.length < 2) {
    return null;
  }

  const coverage = bestMatch.matched.length / groups.length;
  return coverage >= 0.5 ? bestMatch : null;
}

function profileRankResolver(match) {
  const rank = new Map(
    match.profile.stages.map((stage, index) => [
      normalizeOperatorName(stage),
      index,
    ]),
  );
  let fallback = match.profile.stages.length;

  return (group) => {
    const knownRank = rank.get(normalizeOperatorName(group.name));
    if (knownRank !== undefined) {
      return knownRank;
    }
    fallback += 1;
    return fallback;
  };
}

function orderByOperatorNames(groups, operatorOrder) {
  const operatorNames = operatorOrder?.operatorNames || [];
  if (operatorNames.length === 0) {
    return null;
  }

  const groupsByName = new Map();
  for (const group of groups) {
    const key = normalizeOperatorName(group.name);
    if (!groupsByName.has(key)) {
      groupsByName.set(key, []);
    }
    groupsByName.get(key).push(group);
  }

  const ordered = [];
  const used = new Set();

  for (const name of operatorNames) {
    const matches = groupsByName.get(normalizeOperatorName(name));
    if (!matches) {
      continue;
    }
    for (const group of matches) {
      ordered.push(group);
      used.add(group);
    }
  }

  if (ordered.length === 0) {
    return null;
  }

  const unmatched = groups
    .filter((group) => !used.has(group))
    .sort(
      (left, right) =>
        groupRuntimeStart(left) - groupRuntimeStart(right) ||
        left.name.localeCompare(right.name),
    );

  return {
    groups: [...ordered, ...unmatched],
    evidence: {
      kind: "ray-dashboard-api",
      profileId: null,
      profileName: null,
      datasetId: operatorOrder.datasetId || null,
      jobId: operatorOrder.jobId || null,
      matchedStages: ordered.length,
      totalApiOperators: operatorNames.length,
      unmatchedTraceStages: unmatched.map((group) => group.name),
    },
  };
}

export function orderOperatorStages(groups, options = {}) {
  const apiOrder = orderByOperatorNames(groups, options.operatorOrder);
  if (apiOrder) {
    return apiOrder;
  }

  const match = matchedProfile(groups);
  const rankFor = match
    ? profileRankResolver(match)
    : () => 0;
  const ordered = [...groups].sort(
    (left, right) =>
      rankFor(left) - rankFor(right) ||
      groupRuntimeStart(left) - groupRuntimeStart(right) ||
      left.name.localeCompare(right.name),
  );

  return {
    groups: ordered,
    evidence: match
      ? {
          kind: "pipeline-profile",
          profileId: match.profile.id,
          profileName: match.profile.name,
          matchedStages: match.matched.length,
        }
      : {
          kind: "observed-start",
          profileId: null,
          profileName: null,
          matchedStages: 0,
        },
  };
}

export function operatorOrderProfiles() {
  return PIPELINE_PROFILES.map((profile) => ({
    id: profile.id,
    name: profile.name,
    stages: [...profile.stages],
  }));
}
