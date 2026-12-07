const COMPLETE_EVENT = "X";
const METADATA_EVENT = "M";
const LANE_EPSILON = 0.001;

const COLORS = {
  generic_work: "#2563eb",
  rail_load: "#c2410c",
  rail_animation: "#0e7490",
  rail_idle: "#475569",
  background_memory_dump: "#7e22ce",
};

const FALLBACK_COLORS = [
  "#15803d",
  "#b91c1c",
  "#a16207",
  "#be185d",
  "#4338ca",
  "#4d7c0f",
  "#0369a1",
  "#a21caf",
  "#92400e",
  "#0f766e",
  "#6d28d9",
  "#be123c",
];

export class TraceParseError extends Error {
  constructor(message) {
    super(message);
    this.name = "TraceParseError";
  }
}

function asText(value, fallback = "") {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  return String(value);
}

function stableColor(value) {
  let hash = 0;
  for (const character of String(value || "event")) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
}

function parseRoot(input) {
  let root = input;

  if (typeof input === "string") {
    try {
      root = JSON.parse(input);
    } catch (error) {
      throw new TraceParseError(`JSON 解析失败：${error.message}`);
    }
  }

  if (Array.isArray(root)) {
    return { root, events: root, sourceFormat: "array" };
  }

  if (root && Array.isArray(root.traceEvents)) {
    return {
      root,
      events: root.traceEvents,
      sourceFormat: "traceEvents",
    };
  }

  throw new TraceParseError(
    "无法识别 trace 格式。请选择顶层为事件数组或包含 traceEvents 的 JSON 文件。",
  );
}

function buildMetadata(events) {
  const processNames = new Map();
  const threadNames = new Map();
  const metadata = [];

  for (const event of events) {
    if (!event || event.ph !== METADATA_EVENT) {
      continue;
    }

    const name = asText(event.args?.name);
    if (!name) {
      continue;
    }

    metadata.push({
      name: asText(event.name),
      pid: Number(event.pid),
      tid: Number.isFinite(Number(event.tid)) ? Number(event.tid) : null,
      value: name,
    });

    if (event.name === "process_name") {
      processNames.set(Number(event.pid), name);
    }
    if (event.name === "thread_name") {
      threadNames.set(`${Number(event.pid)}:${Number(event.tid)}`, name);
    }
  }

  return { processNames, threadNames, metadata };
}

function buildSlices(events, fileName) {
  const slices = [];
  const unsupportedByPhase = new Map();
  let invalidCount = 0;

  events.forEach((event, index) => {
    if (!event || typeof event !== "object") {
      invalidCount += 1;
      return;
    }

    if (event.ph === METADATA_EVENT) {
      return;
    }

    if (event.ph !== COMPLETE_EVENT) {
      const phase = asText(event.ph, "unknown");
      unsupportedByPhase.set(
        phase,
        (unsupportedByPhase.get(phase) || 0) + 1,
      );
      return;
    }

    const start = Number(event.ts);
    const duration = Number(event.dur ?? 0);
    const pid = Number(event.pid ?? 0);
    const tid = Number(event.tid ?? 0);

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(duration) ||
      !Number.isFinite(pid) ||
      !Number.isFinite(tid)
    ) {
      invalidCount += 1;
      return;
    }

    const safeDuration = Math.max(0, duration);
    const name = asText(event.name, "(unnamed event)");
    const category = asText(event.cat, "(uncategorized)");
    const colorKey = asText(event.cname, category);

    slices.push({
      id: `slice-${index}`,
      index,
      name,
      category,
      colorName: asText(event.cname),
      color: COLORS[colorKey] || stableColor(colorKey),
      pid,
      tid,
      start,
      duration: safeDuration,
      end: start + safeDuration,
      args: event.args && typeof event.args === "object" ? event.args : {},
      raw: event,
      depth: 0,
      fileName,
    });
  });

  return { slices, invalidCount, unsupportedByPhase };
}

function assignLanes(slices) {
  const sorted = [...slices].sort(
    (left, right) =>
      left.start - right.start ||
      right.duration - left.duration ||
      left.index - right.index,
  );

  const laneEnds = [];
  let maxDepth = 0;

  for (const slice of sorted) {
    let lane = laneEnds.findIndex(
      (laneEnd) => laneEnd <= slice.start + LANE_EPSILON,
    );

    if (lane === -1) {
      lane = laneEnds.length;
    }

    slice.depth = lane;
    laneEnds[lane] = slice.end;
    maxDepth = Math.max(maxDepth, lane + 1);
  }

  return maxDepth;
}

function collectJobIds(slices) {
  const jobIds = new Set();

  for (const slice of slices) {
    const jobId = asText(slice.args.job_id);
    if (jobId) {
      jobIds.add(jobId);
    }
  }

  return [...jobIds].sort((left, right) =>
    left.localeCompare(right, undefined, { numeric: true }),
  );
}

function countNames(slices) {
  const counts = new Map();

  for (const slice of slices) {
    counts.set(slice.name, (counts.get(slice.name) || 0) + 1);
  }

  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort(
      (left, right) =>
        right.count - left.count || left.name.localeCompare(right.name),
    );
}

export function parseTrace(input, options = {}) {
  const fileName = asText(options.fileName, "trace.json");
  const { root, events, sourceFormat } = parseRoot(input);
  const { processNames, threadNames, metadata } = buildMetadata(events);
  const { slices, invalidCount, unsupportedByPhase } = buildSlices(
    events,
    fileName,
  );

  if (slices.length === 0) {
    throw new TraceParseError("trace 中没有可绘制的完整事件（ph = \"X\"）。");
  }

  const processMap = new Map();

  for (const slice of slices) {
    if (!processMap.has(slice.pid)) {
      processMap.set(slice.pid, {
        pid: slice.pid,
        name: processNames.get(slice.pid) || `Process ${slice.pid}`,
        tracks: new Map(),
      });
    }

    const process = processMap.get(slice.pid);
    if (!process.tracks.has(slice.tid)) {
      process.tracks.set(slice.tid, {
        key: `${slice.pid}:${slice.tid}`,
        pid: slice.pid,
        tid: slice.tid,
        name:
          threadNames.get(`${slice.pid}:${slice.tid}`) ||
          `Thread ${slice.tid}`,
        events: [],
        maxDepth: 1,
        height: 30,
      });
    }

    process.tracks.get(slice.tid).events.push(slice);
  }

  const processes = [...processMap.values()]
    .sort((left, right) => left.pid - right.pid)
    .map((process) => {
      const tracks = [...process.tracks.values()]
        .sort((left, right) => left.tid - right.tid)
        .map((track) => {
          const maxDepth = assignLanes(track.events);
          track.events.sort(
            (left, right) =>
              left.start - right.start ||
              left.depth - right.depth ||
              left.index - right.index,
          );
          return {
            ...track,
            maxDepth,
            height: Math.max(50, maxDepth * 22 + 9),
          };
        });

      return {
        ...process,
        tracks,
      };
    });

  const start = Math.min(...slices.map((slice) => slice.start));
  const end = Math.max(...slices.map((slice) => slice.end));
  const jobIds = collectJobIds(slices);
  const uniqueCategories = [...new Set(slices.map((slice) => slice.category))]
    .filter(Boolean)
    .sort();
  const nameCounts = countNames(slices);
  const unsupportedEntries = [...unsupportedByPhase.entries()]
    .map(([phase, count]) => ({ phase, count }))
    .sort((left, right) => right.count - left.count);

  return {
    root,
    sourceFormat,
    fileName,
    events: slices,
    processes,
    metadata,
    start,
    end,
    duration: end - start,
    jobIds,
    uniqueCategories,
    nameCounts,
    invalidCount,
    unsupportedEvents: unsupportedEntries,
    unsupportedCount: unsupportedEntries.reduce(
      (total, entry) => total + entry.count,
      0,
    ),
    summary: {
      eventCount: slices.length,
      metadataCount: metadata.length,
      processCount: processes.length,
      trackCount: processes.reduce(
        (total, process) => total + process.tracks.length,
        0,
      ),
      jobId: jobIds[0] || "—",
    },
  };
}

export function formatDuration(microseconds, options = {}) {
  const value = Math.max(0, Number(microseconds) || 0);
  const compact = options.compact === true;

  if (value >= 1_000_000) {
    const seconds = value / 1_000_000;
    return `${seconds.toFixed(compact ? 2 : 6)} s`;
  }
  if (value >= 1_000) {
    const milliseconds = value / 1_000;
    return `${milliseconds.toFixed(compact ? 2 : 3)} ms`;
  }
  if (value >= 1) {
    return `${value.toFixed(compact ? 1 : 2)} µs`;
  }
  return "0 µs";
}

export function formatClock(microseconds, options = {}) {
  const value = Math.max(0, Number(microseconds) || 0);
  const totalMilliseconds = Math.floor(value / 1_000);
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMilliseconds % 60_000) / 1_000);
  const milliseconds = totalMilliseconds % 1_000;
  const precision = options.precision ?? 3;

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(
    2,
    "0",
  )}:${String(seconds).padStart(2, "0")}.${String(milliseconds).padStart(
    3,
    "0",
  )}`.slice(0, precision === 0 ? 8 : undefined);
}

export function niceTickStep(span, targetTicks = 8) {
  const safeSpan = Math.max(1, Number(span) || 1);
  const rawStep = safeSpan / Math.max(1, targetTicks);
  const exponent = Math.floor(Math.log10(rawStep));
  const fraction = rawStep / 10 ** exponent;
  let niceFraction = 10;

  if (fraction <= 1) {
    niceFraction = 1;
  } else if (fraction <= 2) {
    niceFraction = 2;
  } else if (fraction <= 5) {
    niceFraction = 5;
  }

  return niceFraction * 10 ** exponent;
}
