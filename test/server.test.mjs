import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { createApp } from "../server.mjs";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

test("proxies Ray datasets API under the configured dashboard base path", async (t) => {
  let requestedUrl = "";
  const upstream = http.createServer((request, response) => {
    requestedUrl = request.url;
    response.writeHead(200, {
      "content-type": "application/json",
    });
    response.end(
      JSON.stringify({
        datasets: [
          {
            dataset: "dataset_514_0",
            job_id: "25000000",
            operators: [{ name: "Input" }],
          },
        ],
      }),
    );
  });
  const upstreamPort = await listen(upstream);
  t.after(() => close(upstream));

  const app = createApp({
    rayDashboardBaseUrl: `http://127.0.0.1:${upstreamPort}/ray/cluster-1`,
  });
  const appServer = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => appServer.once("listening", resolve));
  t.after(() => close(appServer));

  const response = await fetch(
    `http://127.0.0.1:${appServer.address().port}/api/data/datasets/25000000`,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(
    requestedUrl,
    "/ray/cluster-1/api/data/datasets/25000000",
  );
  assert.equal(body.datasets[0].dataset, "dataset_514_0");
});

test("returns a clear error when the Ray proxy is not configured", async (t) => {
  const app = createApp({ rayDashboardBaseUrl: "" });
  const appServer = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => appServer.once("listening", resolve));
  t.after(() => close(appServer));

  const response = await fetch(
    `http://127.0.0.1:${appServer.address().port}/api/data/datasets/25000000`,
  );
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.match(body.error, /RAY_DASHBOARD_BASE_URL/);
});

test("loads a complete Ray Job URL snapshot through the proxy", async (t) => {
  const requestedUrls = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    requestedUrls.push(parsed.pathname + parsed.search);

    if (parsed.pathname.endsWith("/api/v0/tasks/timeline")) {
      return new Response(
        JSON.stringify([
          {
            ph: "X",
            name: "task:execute",
            cat: "task:execute",
            ts: 1,
            dur: 2,
            pid: 0,
            tid: 0,
            args: {
              job_id: "25000000",
              task_id: "task-1",
              func_or_class_name: "MapWorker(MapBatches(TestMapper)).submit",
            },
          },
        ]),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (parsed.pathname.endsWith("/api/jobs/25000000")) {
      return new Response(
        JSON.stringify({ job_id: "25000000", status: "RUNNING" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return new Response(
      JSON.stringify({
        datasets: [
          {
            dataset: "dataset_514_0",
            job_id: "25000000",
            operators: [{ name: "MapBatches(TestMapper)" }],
          },
        ],
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  };

  const app = createApp({
    rayDashboardBaseUrl:
      "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390",
    fetchImpl,
  });
  const appServer = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => appServer.once("listening", resolve));
  t.after(() => close(appServer));

  const response = await fetch(
    `http://127.0.0.1:${appServer.address().port}/api/ray/import`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390/#/jobs/25000000",
      }),
    },
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.jobId, "25000000");
  assert.equal(body.job.status, "RUNNING");
  assert.equal(body.timeline.length, 1);
  assert.equal(body.datasets.datasets[0].dataset, "dataset_514_0");
  assert.deepEqual(body.warnings, []);
  assert.deepEqual(requestedUrls.sort(), [
    "/ray/beatsraycluster-7244883-2276390/api/data/datasets/25000000",
    "/ray/beatsraycluster-7244883-2276390/api/jobs/25000000",
    "/ray/beatsraycluster-7244883-2276390/api/v0/tasks/timeline?job_id=25000000",
  ]);
});

test("rejects a Ray Job URL from a different Dashboard", async (t) => {
  const app = createApp({
    rayDashboardBaseUrl:
      "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390",
  });
  const appServer = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => appServer.once("listening", resolve));
  t.after(() => close(appServer));

  const response = await fetch(
    `http://127.0.0.1:${appServer.address().port}/api/ray/import`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "http://ray.bilibili.co/ray/another-cluster/#/jobs/25000000",
      }),
    },
  );
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.match(body.error, /RAY_DASHBOARD_BASE_URL/);
});
