const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../src/omnitask/brain/db");
const { createMemoryStore } = require("../src/omnitask/brain/memory");
const { createCoachingEngine } = require("../src/omnitask/brain/coaching");
const { createAutonomousRuntime } = require("../src/omnitask/runtime/loop");
const { createOmniMotor } = require("../src/omnitask/motor");

test("Runtime detects failed visual transition, triggers self-recovery, and preserves working memory", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Adaptive Task", autonomyMode: "autonomous", maxSteps: 6 });

  let captureCall = 0;
  const frames = [
    { image: "data:image/png;base64,FRAME_A", activeWindow: { title: "App" }, controls: [] },
    { image: "data:image/png;base64,FRAME_A", activeWindow: { title: "App" }, controls: [] }, // No change!
    { image: "data:image/png;base64,FRAME_A", activeWindow: { title: "App" }, controls: [] }, // Observe recovery
    { image: "data:image/png;base64,FRAME_B", activeWindow: { title: "App - Next" }, controls: [] }, // Recovered!
    { image: "data:image/png;base64,FRAME_B", activeWindow: { title: "App - Next" }, controls: [] }, // Done observe
  ];

  const motor = createOmniMotor({
    driver: {
      move: async () => {},
      click: async () => {},
      type: async () => {},
      press: async () => {},
      scroll: async () => {},
      cursorPixels: () => ({ x: 0, y: 0 }),
    },
    wait: async () => {},
  });
  motor.captureScreen = async () => frames[Math.min(captureCall++, frames.length - 1)];
  motor.diffFrames = (a, b) => a === b;

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  const recoveryPrompts = [];

  const result = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock-vision",
      overrideComplete: async ({ stepIndex, recoveryHint, memoryEntries }) => {
        if (recoveryHint) recoveryPrompts.push(recoveryHint);
        if (stepIndex === 0) {
          return {
            observation: "Initial screen",
            reasoning: "Click Next button and remember marker",
            expectedPostcondition: "Window advances to App - Next",
            memoryOps: [{ op: "set", key: "visited_stage", value: "alpha" }],
            action: { type: "click", x: 500, y: 500, targetLabel: "Next" },
          };
        }
        if (stepIndex === 1) {
          assert.equal(memoryEntries.visited_stage, "alpha");
          assert.ok(recoveryHint.includes("did not produce the expected transition"));
          return {
            observation: "Still on App",
            reasoning: "Retry via Enter hotkey",
            expectedPostcondition: "Window advances",
            memoryOps: [{ op: "append", key: "notes", value: "recovered" }],
            action: { type: "press", text: "enter" },
          };
        }
        assert.deepEqual(memoryEntries.notes, ["recovered"]);
        return {
          observation: "Now on App - Next",
          reasoning: "Goal achieved",
          action: { type: "done", summary: "Recovered and finished." },
        };
      },
    },
  });

  assert.equal(result.run.status, "completed");
  assert.equal(recoveryPrompts.length, 1);
  assert.equal(result.steps[0].verifyStatus, "failed");
  assert.equal(result.steps[1].verifyStatus, "recovered");
  assert.equal(result.steps[2].verifyStatus, "verified");
  const msgs = memory.listMessages(job.id);
  const doneMsg = msgs.find((m) => m.kind === "execution_event");
  assert.ok(doneMsg && Array.isArray(doneMsg.metadata?.trace) && doneMsg.metadata.trace.length >= 4);
  assert.ok(typeof doneMsg.metadata?.durationMs === "number");
  db.close();
});

test("Coached incident rule is automatically injected into subsequent run prompts", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const coaching = createCoachingEngine({ memory });
  const job = memory.createJob({ name: "Coached Job", autonomyMode: "autonomous" });

  const prevRun = memory.createRun(job.id);
  const inc = memory.createIncident({
    runId: prevRun.id,
    jobId: job.id,
    stepIndex: 0,
    title: "Unexpected confirmation dialog",
  });
  coaching.coachIncident({
    incidentId: inc.id,
    situation: "Unexpected confirmation dialog blocks flow",
    behavior: "Press Escape then wait 1 second",
  });

  const motor = createOmniMotor({ wait: async () => {} });
  motor.captureScreen = async () => ({
    image: "",
    activeWindow: { title: "Workspace" },
    controls: [],
  });

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  let seenRules = [];

  const res = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async ({ rules }) => {
        seenRules = rules;
        return {
          observation: "Clean screen",
          reasoning: "Rule loaded and checked",
          action: { type: "done", summary: "Verified rule injection." },
        };
      },
    },
  });

  assert.equal(res.run.status, "completed");
  assert.equal(seenRules.length, 1);
  assert.equal(seenRules[0].behavior, "Press Escape then wait 1 second");
  db.close();
});
