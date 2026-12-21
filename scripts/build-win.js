const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const arch = process.arch === "arm64" ? "arm64" : "x64";

const extraResources = ["THIRD_PARTY_NOTICES.md"];
const optionalWhisper = path.join(root, "vendor", "whisper", `win-${arch}`);
const optionalLlama = path.join(root, "vendor", "llama", `win-${arch}`);

if (fs.existsSync(path.join(optionalWhisper, "whisper-server.exe"))) {
  extraResources.push({
    from: `vendor/whisper/win-${arch}`,
    to: "whisper",
    filter: ["whisper-server.exe", "whisper-server-compat.exe", "ggml-base-q5_1.bin", "LICENSE"],
  });
}
if (fs.existsSync(path.join(optionalLlama, "llama-server.exe"))) {
  extraResources.push({
    from: `vendor/llama/win-${arch}`,
    to: "llama",
    filter: ["llama-server.exe", "LICENSE"],
  });
}

const configPath = path.join(root, "electron-builder.win.json");
const pkg = require("../package.json");
const winConfig = {
  ...pkg.build,
  extraResources,
  win: {
    ...pkg.build.win,
    signExecutable: false,
    target: ["nsis"],
    icon: "assets/icon.ico",
  },
};
fs.writeFileSync(configPath, JSON.stringify(winConfig, null, 2) + "\n", "utf8");

try {
  const env = {
    ...process.env,
    CSC_IDENTITY_AUTO_DISCOVERY: "false",
    WIN_CSC_LINK: "",
  };
  const cliEntry = require.resolve("electron-builder/out/cli/cli.js");
  const args = [cliEntry, "--win", "nsis", "--x64", "--publish", "never", "--config", configPath];
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env,
    stdio: "inherit",
    shell: false,
  });
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }
  require("./generate-checksums").main();
} finally {
  fs.rmSync(configPath, { force: true });
}
