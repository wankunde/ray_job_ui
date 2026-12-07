import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
const currentDirectory = path.dirname(currentFile);
const publicDirectory = path.join(currentDirectory, "public");

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.use(
    express.static(publicDirectory, {
      extensions: ["html"],
      maxAge: 0,
    }),
  );

  app.get("/api/health", (_request, response) => {
    response.json({
      status: "ok",
      service: "ray-job-ui",
    });
  });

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
