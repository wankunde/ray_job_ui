import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  dashboardBaseKey,
  parseRayJobUrl,
} from "./public/js/ray-job-url.mjs";

const currentFile = fileURLToPath(import.meta.url);
const currentDirectory = path.dirname(currentFile);
const publicDirectory = path.join(currentDirectory, "public");
const DEFAULT_RAY_TIMEOUT_MS = 8000;
const DEFAULT_TIMELINE_TIMEOUT_MS = 60000;
const MAX_TIMELINE_BYTES = 100 * 1024 * 1024;

function rayApiEndpoint(baseUrl, relativePath) {
  const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  return new URL(relativePath, base);
}

export function createApp(options = {}) {
  const app = express();
  const rayDashboardBaseUrl =
    options.rayDashboardBaseUrl ??
    process.env.RAY_DASHBOARD_BASE_URL ??
    "";
  const rayDashboardToken =
    options.rayDashboardToken ??
    process.env.RAY_DASHBOARD_TOKEN ??
    "";
  const rayTimeoutMs = Number(
    options.rayTimeoutMs ??
      process.env.RAY_DASHBOARD_TIMEOUT_MS ??
      DEFAULT_RAY_TIMEOUT_MS,
  );
  const timelineTimeoutMs = Number(
    options.timelineTimeoutMs ??
      process.env.RAY_TIMELINE_TIMEOUT_MS ??
      DEFAULT_TIMELINE_TIMEOUT_MS,
  );
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));

  app.get("/api/health", (_request, response) => {
    response.json({
      status: "ok",
      service: "ray-job-ui",
      rayDashboardProxy: Boolean(rayDashboardBaseUrl),
      rayJobUrlImport: Boolean(rayDashboardBaseUrl),
    });
  });

  app.get("/api/data/datasets/:jobId", async (request, response) => {
    const { jobId } = request.params;
    if (!/^[A-Za-z0-9_-]+$/.test(jobId)) {
      response.status(400).json({ error: "Invalid job ID" });
      return;
    }
    if (!rayDashboardBaseUrl) {
      response.status(503).json({
        error:
          "Ray Dashboard proxy is not configured; set RAY_DASHBOARD_BASE_URL",
      });
      return;
    }

    const headers = {
      Accept: "application/json",
    };
    if (rayDashboardToken) {
      headers.Authorization = rayDashboardToken;
    }

    try {
      const upstream = await fetchImpl(
        rayApiEndpoint(
          rayDashboardBaseUrl,
          `api/data/datasets/${encodeURIComponent(jobId)}`,
        ),
        {
          headers,
          signal: AbortSignal.timeout(rayTimeoutMs),
        },
      );
      const body = await upstream.text();
      response.status(upstream.status);
      response.type(
        upstream.headers.get("content-type") ||
          "application/json; charset=utf-8",
      );
      response.send(body);
    } catch (error) {
      const timedOut =
        error?.name === "TimeoutError" ||
        error?.name === "AbortError";
      response.status(timedOut ? 504 : 502).json({
        error: timedOut
          ? "Ray Dashboard API timed out"
          : "Ray Dashboard API request failed",
      });
    }
  });

  app.post("/api/ray/import", async (request, response) => {
    if (!rayDashboardBaseUrl) {
      response.status(503).json({
        error:
          "Ray Dashboard proxy is not configured; set RAY_DASHBOARD_BASE_URL",
      });
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = parseRayJobUrl(request.body?.url);
    } catch (error) {
      response.status(400).json({ error: error.message });
      return;
    }

    if (
      parsedUrl.dashboardBase !== dashboardBaseKey(rayDashboardBaseUrl)
    ) {
      response.status(400).json({
        error:
          "Ray Job URL 与 RAY_DASHBOARD_BASE_URL 配置的 Dashboard 不一致。",
      });
      return;
    }

    const headers = {
      Accept: "application/json",
    };
    if (rayDashboardToken) {
      headers.Authorization = rayDashboardToken;
    }

    const requestJson = async (relativePath, timeoutMs) => {
      try {
        const upstream = await fetchImpl(
          rayApiEndpoint(rayDashboardBaseUrl, relativePath),
          {
            headers,
            signal: AbortSignal.timeout(timeoutMs),
          },
        );
        const declaredBytes = Number(
          upstream.headers.get("content-length") || 0,
        );
        if (declaredBytes > MAX_TIMELINE_BYTES) {
          return {
            ok: false,
            status: 413,
            error: `Ray response exceeds ${MAX_TIMELINE_BYTES} bytes`,
          };
        }
        const body = await upstream.text();
        if (
          Buffer.byteLength(body, "utf8") > MAX_TIMELINE_BYTES
        ) {
          return {
            ok: false,
            status: 413,
            error: `Ray response exceeds ${MAX_TIMELINE_BYTES} bytes`,
          };
        }
        if (!upstream.ok) {
          return {
            ok: false,
            status: upstream.status,
            error: `Ray API returned HTTP ${upstream.status}`,
          };
        }
        return {
          ok: true,
          status: upstream.status,
          data: JSON.parse(body),
          bytes: Buffer.byteLength(body, "utf8"),
        };
      } catch (error) {
        const timedOut =
          error?.name === "TimeoutError" ||
          error?.name === "AbortError";
        return {
          ok: false,
          status: timedOut ? 504 : 502,
          error: timedOut
            ? "Ray Dashboard API timed out"
            : "Ray Dashboard API request failed",
        };
      }
    };

    const encodedJobId = encodeURIComponent(parsedUrl.jobId);
    const [timeline, job, datasets] = await Promise.all([
      requestJson(
        `api/v0/tasks/timeline?job_id=${encodedJobId}`,
        timelineTimeoutMs,
      ),
      requestJson(`api/jobs/${encodedJobId}`, rayTimeoutMs),
      requestJson(`api/data/datasets/${encodedJobId}`, rayTimeoutMs),
    ]);

    if (!timeline.ok) {
      response.status(timeline.status || 502).json({
        error: timeline.error || "Unable to load Ray timeline",
      });
      return;
    }

    const warnings = [];
    if (!job.ok) {
      warnings.push(`Job metadata unavailable: ${job.error}`);
    }
    if (!datasets.ok) {
      warnings.push(`Dataset operator order unavailable: ${datasets.error}`);
    }

    response.json({
      jobId: parsedUrl.jobId,
      dashboardUrl: parsedUrl.dashboardUrl,
      fetchedAt: new Date().toISOString(),
      timeline: timeline.data,
      timelineBytes: timeline.bytes,
      job: job.ok ? job.data : null,
      datasets: datasets.ok ? datasets.data : null,
      warnings,
    });
  });

  app.use(
    express.static(publicDirectory, {
      extensions: ["html"],
      maxAge: 0,
    }),
  );

  app.use((_request, response) => {
    response.status(404).json({ error: "Not found" });
  });

  return app;
}

if (process.argv[1] === currentFile) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "127.0.0.1";

  createApp().listen(port, host, () => {
    console.log(`Ray Job Timeline listening on http://${host}:${port}`);
  });
}
