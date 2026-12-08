import fs from "node:fs";
import { spawn } from "node:child_process";

const [rootDirectory, logFile, pidFile] = process.argv.slice(2);

if (!rootDirectory || !logFile || !pidFile) {
  console.error(
    "Usage: node scripts/launch-detached.mjs <root-dir> <log-file> <pid-file>",
  );
  process.exit(1);
}

const logDescriptor = fs.openSync(logFile, "a");
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: rootDirectory,
  env: process.env,
  detached: true,
  stdio: ["ignore", logDescriptor, logDescriptor],
});

child.unref();
fs.writeFileSync(pidFile, `${child.pid}\n`);
fs.closeSync(logDescriptor);
console.log(child.pid);
