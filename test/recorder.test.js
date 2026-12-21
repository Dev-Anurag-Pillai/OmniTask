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

test("Watch & Learn exits recording immediately via Escape event or Eye toggle even if LLM is slow", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Escape Exit Test" });

  let emitHookEvent = null;
  let hookStopCount = 0;
  const statuses = [];
  const motor = {
    safety: { armEscape: () => {}, disarmEscape: () => {} },
    llm: {
      complete: async () => {
        await new Promise((r) => setTimeout(r, 120));
        return { text: "{}" };
      },
    },
  };

  const recorder = createWatchRecorder({
    motor,
    memory,
    getLlmConfig: () => ({ protocol: "ollama", model: "slow-mock" }),
    onStatus: (st) => statuses.push(st),
    hookStarter: (cb) => {
      emitHookEvent = cb;
      return { stop: () => { hookStopCount++; } };
    },
  });

  recorder.start(job.id);
  assert.equal(recorder.isRecording(), true);

  // Trigger Escape from hook — recording MUST detach synchronously (<5ms)
  await emitHookEvent({ type: "escape" });
  assert.equal(recorder.isRecording(), false, "Recorder must exit immediately on Escape");
  assert.equal(hookStopCount, 1);
  assert.ok(statuses.some((s) => s.recording === false && s.compiling === true));

  // Wait for background compile to settle
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(statuses.at(-1).recording, false);
  assert.equal(statuses.at(-1).compiling, false);

  // Double-stopping when already stopped must be safe (no throw)
  assert.equal(await recorder.stopAndCompile({}), null);
  db.close();
});
