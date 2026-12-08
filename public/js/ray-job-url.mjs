function dashboardPath(pathname) {
  const trimmed = String(pathname || "/").replace(/\/+$/, "");
  return trimmed || "/";
}

export function parseRayJobUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) {
    throw new Error("请输入完整的 Ray Job URL。");
  }

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(
      "URL 格式无效，必须包含协议、主机和 #/jobs/{job_id}。",
    );
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Ray Job URL 只支持 http 或 https。");
  }
  if (url.username || url.password) {
    throw new Error("Ray Job URL 不能包含用户名或密码。");
  }

  const match = url.hash.match(/^#\/jobs\/([A-Za-z0-9_-]+)(?:\/.*)?$/);
  if (!match) {
    throw new Error(
      "URL 必须包含完整的 #/jobs/{job_id} 路径，例如 http://host/ray/cluster/#/jobs/25000000。",
    );
  }

  const jobId = match[1];
  const path = dashboardPath(url.pathname);
  const basePath = path === "/" ? "" : path;

  return {
    jobId,
    dashboardBase: `${url.origin}${basePath}`,
    dashboardUrl: `${url.origin}${basePath}/#/jobs/${jobId}`,
  };
}

export function dashboardBaseKey(value) {
  const url = new URL(value);
  return `${url.origin}${dashboardPath(url.pathname)}`;
}
