const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../src/omnitask/brain/db");
const { createMemoryStore } = require("../src/omnitask/brain/memory");
const { createWatchRecorder } = require("../src/omnitask/recorder/recorder");

test("Watch & Learn compiles synchronized input/window/narration into semantic intent without raw coordinates and merges cleanly", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({
    name: "Existing Job",
    playbook: {
      goal: "Handle multi-step desktop workflow",
      context: "General OS",
      stages: [
        {
          id: "stg_existing",
          title: "Initial prep",
          intent: "Ensure target workspace is ready",
          guidance: "Verify prerequisites before starting",
          verifyCondition: "Workspace open",
          parameters: [],
        },
      ],
      adaptabilityNotes: [],
      errorPolicy: "Pause and log incident",
    },
  });

  const motor = {
    apps: { getActiveWindow: async () => ({ title: "Workspace App" }) },
    probeControlAt: async () => ({ role: "button", name: "Export Report" }),
    captureScreen: async () => ({ image: "data:image/png;base64,AA==" }),
    safety: { armEscape: () => {}, disarmEscape: () => {} },
    llm: {
      complete: async () => ({
        text: JSON.stringify({
          summary: "Open target report view and export the latest file",
          stages: [
            {
              title: "Trigger report export",
              intent: "Export the currently displayed report for downstream sharing",
              guidance: "Locate and activate the Export Report button semantically",
              verifyCondition: "Export confirmation dialog or file download appears",
              parameters: ["report_period"],
            },
          ],
          adaptabilityNotes: ["Handle delayed export spinner before closing."],
        }),
      }),
    },
  };

  let hookStopped = false;
  const recorder = createWatchRecorder({
    motor,
    memory,
    hookStarter: () => ({
      stop: () => {
        hookStopped = true;
      },
    }),
  });

  recorder.start(job.id);
  recorder.appendEvent({
    kind: "click",
    windowTitle: "Workspace App",
    control: { role: "button", name: "Export Report" },
    x: 423,
    y: 812,
  });
  recorder.appendNarration("Always wait for the spinner after clicking export");

  const result = await recorder.stopAndCompile({
    llmConfig: { protocol: "ollama", model: "mock-vision" },
  });

  assert.equal(hookStopped, true);
  assert.equal(recorder.isRecording(), false);
  // Prior stage preserved AND new semantic stage merged cleanly
  assert.equal(result.job.playbook.stages.length, 2);
  assert.equal(result.job.playbook.stages[0].id, "stg_existing");
  assert.equal(result.job.playbook.stages[1].title, "Trigger report export");
  // Ensure no brittle raw coordinate macro text leaked into guidance
  const guidanceText = result.job.playbook.stages.map((s) => s.guidance).join(" ");
  assert.equal(/423|812/.test(guidanceText), false);
  assert.equal(result.recording.status, "completed");
  db.close();
});
