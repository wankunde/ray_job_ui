import assert from "node:assert/strict";
import test from "node:test";

import {
  dashboardBaseKey,
  parseRayJobUrl,
} from "../public/js/ray-job-url.mjs";

test("parses a complete Ray Dashboard job URL", () => {
  const parsed = parseRayJobUrl(
    "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390/#/jobs/25000000",
  );

  assert.equal(parsed.jobId, "25000000");
  assert.equal(
    parsed.dashboardBase,
    "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390",
  );
  assert.equal(
    parsed.dashboardUrl,
    "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390/#/jobs/25000000",
  );
});

test("rejects job IDs and URLs without the complete jobs route", () => {
  assert.throws(() => parseRayJobUrl("25000000"), /URL 格式无效/);
  assert.throws(
    () =>
      parseRayJobUrl(
        "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390/",
      ),
    /#\/jobs/,
  );
});

test("normalizes the configured Dashboard base", () => {
  assert.equal(
    dashboardBaseKey(
      "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390/",
    ),
    "http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390",
  );
});
