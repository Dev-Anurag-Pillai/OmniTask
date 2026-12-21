const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..");
const packagedExe = path.join(root, "release", "win-unpacked", "OmniTask.exe");
const devElectron = path.join(root, "node_modules", "electron", "dist", "electron.exe");

const targetExe = fs.existsSync(packagedExe) ? packagedExe : devElectron;
const targetArgs = fs.existsSync(packagedExe) ? ["--omnitask-smoke"] : [".", "--omnitask-smoke"];
const reportFile = path.join(os.tmpdir(), `omnitask-smoke-${Date.now()}.json`);

const env = { ...process.env, OMNITASK_SMOKE_REPORT: reportFile };
delete env.ELECTRON_RUN_AS_NODE;

console.log(`Running OmniTask startup smoke check: ${targetExe}`);
const child = spawn(targetExe, targetArgs, { cwd: root, env, stdio: "inherit" });

const timeout = setTimeout(() => {
  child.kill();
  console.error("Smoke test timed out.");
  process.exitCode = 1;
}, 25_000);

child.on("exit", (code) => {
  clearTimeout(timeout);
  if (!fs.existsSync(reportFile)) {
    console.error(`Smoke report missing (exit code ${code}).`);
    process.exitCode = 1;
    return;
  }
  const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  fs.rmSync(reportFile, { force: true });
  console.log("Smoke report:", JSON.stringify(report, null, 2));
  if (code !== 0 || !report.ok) {
    process.exitCode = 1;
  }
});
