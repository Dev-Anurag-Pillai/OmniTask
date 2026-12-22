const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { verifySources, verifyReleaseIdentity } = require("./verify-sources");
const { verifyPrograms } = require("./verify-programs");

module.exports = async ({
  appOutDir,
  electronPlatformName,
  arch,
  packager,
}) => {
  const cpu = require("builder-util").Arch[arch];
  const root =
    electronPlatformName === "darwin"
      ? join(
          appOutDir,
          packager.appInfo.productFilename + ".app",
          "Contents",
          "Resources",
        )
      : join(appOutDir, "resources");
  verifyResources(root, electronPlatformName, cpu, packager.projectDir);
};

if (require.main === module) {
  const [root, tag] = process.argv.slice(2);
  verifyReleaseIdentity(
    join(root, "app.asar"),
    require("../package.json"),
    tag,
  );
  verifyResources(root, process.platform, process.arch, join(__dirname, ".."));
  console.log("OmniTask packaged archive verified cleanly.");
}

function verifyResources(root, electronPlatformName, cpu, projectDir) {
  const entries = verifySources(join(root, "app.asar"), projectDir, []);
  const extra = entries.find(
    (s) => !/^\/(app|assets|src|node_modules|package\.json)(\/|$)/.test(s),
  );
  if (extra || !entries.includes("/src/omnitask/main/bootstrap.js")) {
    throw Error(
      "Unexpected package contents: " + (extra || "missing src/omnitask/main/bootstrap.js"),
    );
  }
  const buildTool = entries.find((s) =>
    /\/node_modules\/(?:@electron\/asar|electron-builder|electron-winstaller|vite|typescript|glob)\/package\.json$/.test(
      s,
    ),
  );
  if (buildTool) {
    throw Error("Unexpected build dependency in app: " + buildTool);
  }

  for (const file of [
    "/src/omnitask/main/bootstrap.js",
    "/src/omnitask/main/ipc.js",
    "/src/omnitask/main/llm-profiles.js",
    "/src/omnitask/main/preload-studio.js",
    "/src/omnitask/main/preload-capture.js",
    "/src/omnitask/motor/index.js",
    "/src/omnitask/motor/interaction.js",
    "/src/omnitask/motor/live-screen.js",
    "/src/omnitask/motor/llm/live-stream.js",
    "/src/omnitask/brain/db.js",
    "/src/omnitask/brain/knowledge.js",
    "/src/omnitask/brain/researcher.js",
    "/src/omnitask/scheduler/scheduler.js",
    "/src/omnitask/runtime/loop.js",
    "/src/omnitask/runtime/live-loop.js",
    "/src/omnitask/runtime/skill-forge.js",
    "/src/omnitask/runtime/stage-tracker.js",
    "/src/omnitask/recorder/recorder.js",
    "/app/capture.html",
    "/app/capture.js",
    "/app/studio/index.html",
    "/app/overlay.html",
    "/app/controls/windows.js",
    "/app/controls/platform.js",
    "/app/native.js",
    "/app/pointer.js",
    "/app/whisper.js",
    "/assets/icon.png",
    "/assets/icon.ico",
    "/assets/tray.png",
  ]) {
    if (!entries.includes(file)) {
      throw Error("Missing application file: " + file);
    }
  }

  verifyPrograms(root, electronPlatformName, undefined, { required: false });

  if (electronPlatformName === "win32" || electronPlatformName === "darwin") {
    const name = "koffi-" + electronPlatformName + "-" + cpu;
    const koffiPath = join(
      root,
      "app.asar.unpacked",
      "node_modules",
      "@koromix",
      name,
      electronPlatformName + "_" + cpu,
      "koffi.node",
    );
    if (!existsSync(koffiPath)) {
      throw Error(
        `Missing native binding ${name}. Install target dependencies before packaging.`,
      );
    }
  }
}

module.exports.verifyResources = verifyResources;
