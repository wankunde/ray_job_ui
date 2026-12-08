import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
const currentDirectory = path.dirname(currentFile);
const publicDirectory = path.join(currentDirectory, "public");
const DEFAULT_RAY_TIMEOUT_MS = 8000;

function rayDatasetEndpoint(baseUrl, jobId) {
  const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  return new URL(
    `api/data/datasets/${encodeURIComponent(jobId)}`,
    base,
  );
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
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  app.disable("x-powered-by");

  app.get("/api/health", (_request, response) => {
    response.json({
      status: "ok",
      service: "ray-job-ui",
      rayDashboardProxy: Boolean(rayDashboardBaseUrl),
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
        rayDatasetEndpoint(rayDashboardBaseUrl, jobId),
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
