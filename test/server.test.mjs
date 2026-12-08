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
