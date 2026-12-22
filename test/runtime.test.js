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

test("All 4 modes work properly: Guide highlights & stops in 1 step, Dry-Run simulates without OS input, Supervised confirms high-risk ops, Autonomous executes file loop", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);

  // 1. GUIDE mode — interactively guides across ALL stages (waits for human click, clears old box, advances to Stage 2)
  const guideJob = memory.createJob({
    name: "Guide Check",
    autonomyMode: "guide",
    playbook: {
      goal: "Open menu then click Export",
      context: "",
      stages: [
        { id: "g1", title: "Open menu", intent: "Click menu", guidance: "", verifyCondition: "Menu visible", parameters: [] },
        { id: "g2", title: "Click Export", intent: "Export data", guidance: "", verifyCondition: "Export started", parameters: [] },
      ],
      adaptabilityNotes: [],
      errorPolicy: "",
    },
  });
  const highlights = [];
  let clearsCount = 0;
  let fakeClicks = 0;
  const guideMotor = createOmniMotor({
    driver: {
      clicks: () => fakeClicks,
      strokes: () => 0,
      pressing: () => false,
    },
    wait: async () => {
      // Simulate human clicking after each highlight is shown.
      if (highlights.length > fakeClicks) fakeClicks = highlights.length;
    },
  });
  guideMotor.captureScreen = async () => ({ image: "", activeWindow: { title: "Demo" }, controls: [] });
  guideMotor.pointer.highlight = (mark) => highlights.push(mark);
  guideMotor.pointer.clearMarks = () => {
    clearsCount++;
  };
  const guideRuntime = createAutonomousRuntime({ motor: guideMotor, memory, wait: async () => {} });
  const gRes = await guideRuntime.runJob({
    jobId: guideJob.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async ({ stepIndex }) => {
        if (stepIndex === 0) {
          return {
            observation: "Main screen",
            reasoning: "Click Menu",
            stageStatus: "completed",
            completedStageIds: ["g1"],
            action: { type: "click", x: 100, y: 980, targetLabel: "Menu" },
          };
        }
        return {
          observation: "Menu open",
          reasoning: "Click Export",
          stageStatus: "completed",
          completedStageIds: ["g2"],
          action: { type: "click", x: 500, y: 400, targetLabel: "Export" },
        };
      },
    },
  });
  assert.equal(gRes.run.status, "completed");
  assert.equal(gRes.steps.length, 2, "Interactive Guide must continue past Step 1 to guide Stage 2");
  assert.ok(gRes.steps.every((s) => s.verifyStatus === "guided"));
  assert.equal(highlights.length, 2);
  // Highlight box must be centered around (x, y) and clamped cleanly inside [0..1000].
  assert.ok(highlights[0].x <= 100 && highlights[0].y + highlights[0].h <= 1000);
  assert.ok(clearsCount >= 2, "Old Guide highlight must be cleared before advancing");

  // 2. DRY-RUN mode — completes playbook stages offline with ZERO OS actions
  const dryJob = memory.createJob({
    name: "Dry Run Check",
    autonomyMode: "dry_run",
    playbook: {
      goal: "Test plan",
      context: "",
      stages: [
        { id: "s1", title: "Open folder", intent: "List files", guidance: "", verifyCondition: "", parameters: [] },
        { id: "s2", title: "Move done", intent: "Archive", guidance: "", verifyCondition: "", parameters: [] },
      ],
      adaptabilityNotes: [],
      errorPolicy: "",
    },
  });
  const dryRes = await guideRuntime.runJob({ jobId: dryJob.id });
  assert.equal(dryRes.run.status, "completed");
  assert.ok(dryRes.steps.every((s) => s.verifyStatus === "simulated"));

  // 3. SUPERVISED mode — pauses on high-risk fs_move and stops cleanly when denied
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ot-modes-"));
  const srcFile = path.join(tmpRoot, "item.txt");
  fs.writeFileSync(srcFile, "alpha", "utf8");
  const destDir = path.join(tmpRoot, "trouble_facing");

  const supJob = memory.createJob({ name: "Supervised File Check", autonomyMode: "supervised", allowOsUtilities: true });
  let confirmCalls = 0;
  const supMotor = createOmniMotor({
    wait: async () => {},
    confirmHandler: async () => {
      confirmCalls++;
      return false; // Deny!
    },
  });
  supMotor.captureScreen = async () => ({ image: "", activeWindow: { title: "Demo" }, controls: [] });
  const supRuntime = createAutonomousRuntime({ motor: supMotor, memory, wait: async () => {} });
  const sRes = await supRuntime.runJob({
    jobId: supJob.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async () => ({
        observation: "Missing field",
        reasoning: "Move to trouble_facing",
        action: { type: "fs_move", from: srcFile, to: destDir },
      }),
    },
  });
  assert.equal(confirmCalls, 1);
  assert.equal(sRes.run.status, "stopped");
  assert.equal(fs.existsSync(srcFile), true, "Denied fs_move must not touch the file");

  // 4. AUTONOMOUS mode — executes fs_mkdir + fs_move + fs_append_text cleanly without prompting
  const autoJob = memory.createJob({ name: "Autonomous File Loop", autonomyMode: "autonomous", allowOsUtilities: true });
  const autoRuntime = createAutonomousRuntime({ motor: supMotor, memory, wait: async () => {} });
  const aRes = await autoRuntime.runJob({
    jobId: autoJob.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async ({ stepIndex }) => {
        if (stepIndex === 0) {
          return {
            observation: "File missing metadata",
            reasoning: "Move file to trouble_facing folder",
            action: { type: "fs_move", from: srcFile, to: path.join(destDir, "item.txt") },
          };
        }
        if (stepIndex === 1) {
          return {
            observation: "File moved",
            reasoning: "Append trouble log note",
            action: { type: "fs_append_text", path: path.join(destDir, "troubles.txt"), text: "item.txt: missing ID\n" },
          };
        }
        return {
          observation: "Logged",
          reasoning: "Done",
          action: { type: "done", summary: "Processed and logged trouble." },
        };
      },
    },
  });
  assert.equal(aRes.run.status, "completed");
  assert.equal(fs.existsSync(path.join(destDir, "item.txt")), true);
  assert.match(fs.readFileSync(path.join(destDir, "troubles.txt"), "utf8"), /missing ID/);

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  db.close();
});

test("Runtime executes multi-action batch with fast waitForFrameChange and stops cleanly on mid-batch Esc", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Batch Job", autonomyMode: "autonomous", maxSteps: 4 });
  const events = [];
  let waitForChangeCalls = 0;

  const motor = createOmniMotor({
    driver: {
      move: async () => {},
      click: async (p) => events.push(["click", p.x, p.y]),
      type: async (t) => events.push(["type", t]),
      press: async (k) => events.push(["press", k]),
      scroll: async () => {},
      cursorPixels: () => ({ x: 0, y: 0 }),
    },
    wait: async () => {},
  });
  motor.captureScreen = async () => ({
    image: "data:image/jpeg;base64,BEFORE",
    activeWindow: { title: "Form" },
    controls: [],
    captureMode: "dxgi-stream",
    captureMs: 14,
  });
  motor.waitForFrameChange = async () => {
    waitForChangeCalls++;
    return {
      changed: true,
      waitedMs: 110,
      frame: {
        image: "data:image/jpeg;base64,AFTER",
        activeWindow: { title: "Form - Submitted" },
        controls: [],
        captureMode: "dxgi-stream",
        captureMs: 12,
      },
    };
  };
  motor.diffFrames = (a, b) => a === b;

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  const res = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock-vision",
      overrideComplete: async ({ stepIndex }) => {
        if (stepIndex === 0) {
          return {
            observation: "Input field visible",
            reasoning: "Click, type query, submit in one turn",
            actions: [
              { type: "click", x: 300, y: 200, targetLabel: "Search box" },
              { type: "type", text: "hello" },
              { type: "press", text: "enter" },
            ],
          };
        }
        return {
          observation: "Results shown",
          reasoning: "Done",
          action: { type: "done", summary: "Submitted batch." },
        };
      },
    },
  });

  assert.equal(res.run.status, "completed");
  assert.equal(events[0][0], "click");
  const typed = events.filter((e) => e[0] === "type").map((e) => e[1]).join("");
  assert.equal(typed, "hello");
  assert.equal(events.filter((e) => e[0] === "type").length, 5);
  assert.deepEqual(events[events.length - 1], ["press", "enter"]);
  assert.equal(waitForChangeCalls, 1);
  assert.equal(res.steps[0].action.type, "batch");
  assert.ok(res.steps[0].verifyDetail.includes("batch 3/3"));
  db.close();
});

test("Runtime runs live_websocket end-to-end streaming frames and executing tool calls", async () => {
  const { EventEmitter } = require("node:events");
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Live Stream Job", autonomyMode: "autonomous", maxSteps: 5 });

  const pressed = [];
  const pushedFrames = [];
  let frameListener = null;

  class MockWS extends EventEmitter {
    constructor() {
      super();
      this.readyState = 0;
      setImmediate(() => {
        this.readyState = 1;
        this.emit("open");
      });
    }
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.setup) {
        setImmediate(() => this.emit("message", JSON.stringify({ setupComplete: {} })));
      }
      if (msg.realtimeInput?.mediaChunks?.[0]) {
        pushedFrames.push(msg.realtimeInput.mediaChunks[0].data);
      }
      if (msg.clientContent?.turnComplete) {
        setImmediate(() => {
          frameListener?.({ image: "data:image/jpeg;base64,QUFBQQ==", timestamp: Date.now() });
          this.emit(
            "message",
            JSON.stringify({
              toolCall: {
                functionCalls: [{ id: "tc_1", name: "desktop_action", args: { type: "press", text: "meta+i" } }],
              },
            }),
          );
        });
      }
      if (msg.toolResponse) {
        setImmediate(() => {
          this.emit(
            "message",
            JSON.stringify({
              toolCall: {
                functionCalls: [{ id: "tc_2", name: "finish_job", args: { summary: "Settings opened live." } }],
              },
            }),
          );
        });
      }
    }
    close() {
      this.readyState = 3;
      this.emit("close", 1000, Buffer.from("ok"));
    }
  }

  const motor = createOmniMotor({
    driver: {
      press: async (k) => pressed.push(k),
      cursorPixels: () => ({ x: 0, y: 0 }),
    },
    wait: async () => {},
    WebSocketImpl: MockWS,
  });
  motor.liveScreen.start = async () => ({ ok: true, mode: "dxgi-stream", initMs: 5 });
  motor.liveScreen.subscribeFrames = async (fn) => {
    frameListener = fn;
    return () => {
      frameListener = null;
    };
  };
  let afterPress = false;
  motor.captureScreen = async () => ({
    image: afterPress ? "data:image/jpeg;base64,QkJCQg==" : "data:image/jpeg;base64,INIT",
    activeWindow: { title: afterPress ? "Settings" : "Desktop" },
    controls: [],
    captureMode: "dxgi-stream",
    captureMs: 11,
  });
  const origPress = motor.keyboard.press;
  motor.keyboard.press = async (k) => {
    afterPress = true;
    return origPress(k);
  };

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  const res = await runtime.runJob({
    jobId: job.id,
    frameIntervalMs: 30,
    actionSettleMs: 10,
    llmConfig: {
      protocol: "live_websocket",
      baseUrl: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
      apiKey: "ws-test-key-9999",
      model: "live-model",
    },
  });

  assert.equal(res.run.status, "completed");
  assert.equal(res.run.summary, "Settings opened live.");
  assert.deepEqual(pressed, ["meta+i"]);
  assert.ok(pushedFrames.includes("QkJCQg=="), "Expected changed post-action frame to be streamed");
  motor.dispose();
  db.close();
});

test("12-stage playbook blocks premature done after Stage 1, executes all 12 stages, and logs incident if model refuses to continue", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const stages = Array.from({ length: 12 }, (_, i) => ({
    id: `stg_${i + 1}`,
    title: `Stage ${i + 1} task`,
    intent: `Perform step ${i + 1}`,
    guidance: `Do ${i + 1}`,
    verifyCondition: `State ${i + 1} visible`,
    parameters: [],
  }));
  const job = memory.createJob({
    name: "Click Start Button",
    autonomyMode: "autonomous",
    maxSteps: 30,
    playbook: { goal: "Complete all 12 stages", context: "", stages, adaptabilityNotes: [], errorPolicy: "" },
  });

  let frameCounter = 0;
  const motor = createOmniMotor({
    driver: {
      move: async () => {},
      click: async () => {},
      cursorPixels: () => ({ x: 0, y: 0 }),
    },
    wait: async () => {},
  });
  motor.captureScreen = async () => ({
    image: `data:image/jpeg;base64,FRAME_${frameCounter++}`,
    activeWindow: { title: `App ${frameCounter}` },
    controls: [],
  });
  motor.diffFrames = (a, b) => a === b;

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  let triedEarlyDone = false;
  let stagePtr = 0;
  const res = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock-vision",
      overrideComplete: async ({ stepIndex, recoveryHint }) => {
        if (stepIndex === 1 && !triedEarlyDone) {
          triedEarlyDone = true;
          return {
            observation: "Start opened",
            reasoning: "Looks done after stage 1",
            action: { type: "done", summary: "Prematurely finished!" },
          };
        }
        if (recoveryHint && recoveryHint.includes("DO NOT return \"done\" yet")) {
          assert.ok(recoveryHint.includes("Stage 2/12"));
        }
        if (stagePtr < 12) {
          stagePtr++;
          return {
            observation: `At stage ${stagePtr}`,
            reasoning: `Completing stage ${stagePtr}`,
            stageStatus: "completed",
            action: { type: "click", x: 100 + stagePtr * 10, y: 200, targetLabel: `Stage ${stagePtr}` },
          };
        }
        return {
          observation: "All 12 stages done",
          reasoning: "Verified all stages complete",
          action: { type: "done", summary: "Completed all 12 stages." },
        };
      },
    },
  });

  assert.equal(triedEarlyDone, true);
  assert.equal(stagePtr, 12);
  assert.equal(res.run.status, "completed");
  assert.equal(res.run.summary, "Completed all 12 stages.");

  // Stubborn model returning done 3x in a row with pending stages logs an incident instead of silently succeeding.
  // Clear fast-path procedures cached by Run 1 so this checks an uncached stubborn model.
  memory.clearProcedures(job.id);
  const stubbornRes = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock-vision",
      overrideComplete: async () => ({
        observation: "Still on screen",
        reasoning: "Done already",
        action: { type: "done", summary: "Early stop" },
      }),
    },
  });
  assert.equal(stubbornRes.run.status, "failed");
  assert.equal(stubbornRes.incidents.length, 1);
  assert.match(stubbornRes.incidents[0].title, /uncompleted stage/i);

  // Offline Dry-Run simulates ALL 12 stages cleanly.
  const dryRes = await runtime.runJob({
    jobId: job.id,
    autonomyModeOverride: "dry_run",
  });
  assert.equal(dryRes.run.status, "completed");
  assert.equal(dryRes.steps.filter((s) => s.action?.type === "wait").length, 12);
  db.close();
});

test("live_websocket blocks premature finish_job until complete_stage marks all stages done", async () => {
  const { EventEmitter } = require("node:events");
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({
    name: "Stage 1 title",
    autonomyMode: "autonomous",
    maxSteps: 10,
    playbook: {
      goal: "Two stage live workflow",
      context: "",
      stages: [
        { id: "s1", title: "First", intent: "Do first", guidance: "", verifyCondition: "", parameters: [] },
        { id: "s2", title: "Second", intent: "Do second", guidance: "", verifyCondition: "", parameters: [] },
      ],
      adaptabilityNotes: [],
      errorPolicy: "",
    },
  });

  const toolReplies = [];
  let turn = 0;
  class MockWS extends EventEmitter {
    constructor() {
      super();
      this.readyState = 0;
      setImmediate(() => {
        this.readyState = 1;
        this.emit("open");
      });
    }
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.setup) setImmediate(() => this.emit("message", JSON.stringify({ setupComplete: {} })));
      if (msg.clientContent) {
        setImmediate(() =>
          this.emit("message", JSON.stringify({ toolCall: { functionCalls: [{ id: "c1", name: "finish_job", args: { summary: "too early" } }] } })),
        );
      }
      if (msg.toolResponse) {
        const resp = msg.toolResponse.functionResponses[0];
        toolReplies.push(resp);
        turn++;
        setImmediate(() => {
          if (turn === 1) {
            this.emit("message", JSON.stringify({ toolCall: { functionCalls: [{ id: "c2", name: "complete_stage", args: { stageIds: ["s1", "s2"] } }] } }));
          } else if (turn === 2) {
            this.emit("message", JSON.stringify({ toolCall: { functionCalls: [{ id: "c3", name: "finish_job", args: { summary: "All 2 stages done." } }] } }));
          }
        });
      }
    }
    close() {
      this.readyState = 3;
      this.emit("close", 1000, Buffer.from("ok"));
    }
  }

  const motor = createOmniMotor({ wait: async () => {}, WebSocketImpl: MockWS });
  motor.liveScreen.start = async () => ({ ok: true, mode: "dxgi-stream", initMs: 1 });
  motor.liveScreen.subscribeFrames = async () => () => {};
  motor.captureScreen = async () => ({
    image: "data:image/jpeg;base64,AAAA",
    activeWindow: { title: "Desktop" },
    controls: [],
    captureMode: "dxgi-stream",
    captureMs: 5,
  });

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  const res = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "live_websocket",
      baseUrl: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
      apiKey: "ws-test-key-9999",
      model: "live-model",
    },
  });

  assert.equal(toolReplies[0].response.ok, false, "Premature finish_job must be rejected");
  assert.equal(res.run.status, "completed");
  assert.equal(res.run.summary, "All 2 stages done.");
  motor.dispose();
  db.close();
});

test("Runtime blocks self-window clicks, protects internal _ memory keys, and recovers from failed launch_app", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({
    name: "Open external app",
    autonomyMode: "autonomous",
    maxSteps: 6,
    playbook: {
      goal: "Open notepad and confirm",
      context: "",
      stages: [{ id: "s1", title: "Open notepad", intent: "Launch", guidance: "", verifyCondition: "Opened", parameters: [] }],
      adaptabilityNotes: [],
      errorPolicy: "",
    },
  });

  let clicks = 0;
  const motor = createOmniMotor({
    driver: {
      move: async () => {},
      click: async () => { clicks++; },
      press: async () => {},
      cursorPixels: () => ({ x: 0, y: 0 }),
    },
    wait: async () => {},
  });
  motor.apps.launchApp = async (name) => {
    if (name === "missing_app") throw Error("Application not found: missing_app");
    return { launched: true, name };
  };
  motor.captureScreen = async () => ({
    image: "data:image/jpeg;base64,AAAA",
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    activeWindow: { title: "OmniTask", bounds: { x: 100, y: 50, width: 800, height: 800 } },
    controls: [],
  });
  motor.diffFrames = () => false;

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  const hintsSeen = [];
  const res = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async ({ stepIndex, recoveryHint }) => {
        if (recoveryHint) hintsSeen.push(recoveryHint);
        if (stepIndex === 0) {
          return {
            observation: "OmniTask focused",
            reasoning: "Try clicking inside OmniTask",
            memoryOps: [{ op: "set", key: "_stage_progress", value: "CORRUPTED" }],
            action: { type: "click", x: 500, y: 500, targetLabel: "Run button" },
          };
        }
        if (stepIndex === 1) {
          return {
            observation: "Blocked self-click",
            reasoning: "Try launching unknown app",
            action: { type: "launch_app", text: "missing_app" },
          };
        }
        if (stepIndex === 2) {
          return {
            observation: "Recovered from launch_app error",
            reasoning: "Press Windows key instead",
            stageStatus: "completed",
            action: { type: "press", text: "meta" },
          };
        }
        return {
          observation: "Done",
          reasoning: "Recovered",
          action: { type: "done", summary: "Recovered safely." },
        };
      },
    },
  });

  assert.equal(clicks, 0, "Click inside OmniTask Studio must be blocked");
  assert.equal(res.run.status, "completed", "Failed launch_app must recover instead of aborting the run");
  assert.ok(hintsSeen.some((h) => h.includes("Blocked click inside OmniTask")));
  assert.ok(hintsSeen.some((h) => h.includes("Application not found: missing_app")));
  const latestMem = memory.memorySnapshot(res.run.id);
  assert.equal(typeof latestMem._stage_progress, "object", "Internal _stage_progress must never be overwritten by LLM");
  db.close();
});

test("Verified fast-path procedure replay skips LLM calls on repeat runs and falls back to AI when verification fails", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({
    name: "Repeated App Workflow",
    autonomyMode: "autonomous",
    maxSteps: 6,
    playbook: {
      goal: "Open app and submit shortcut",
      context: "",
      stages: [
        { id: "fp1", title: "Open target app", intent: "Launch window", guidance: "", verifyCondition: "Window visible", parameters: [] },
      ],
      adaptabilityNotes: [],
      errorPolicy: "",
    },
  });

  let llmCalls = 0;
  let frameTick = 0;
  let shouldChangeFrame = true;
  const pressed = [];
  const motor = createOmniMotor({
    driver: {
      press: async (k) => pressed.push(k),
      click: async () => {},
      move: async () => {},
      cursorPixels: () => ({ x: 0, y: 0 }),
    },
    wait: async () => {},
  });
  motor.captureScreen = async () => {
    const id = shouldChangeFrame ? ++frameTick : 999;
    return {
      image: `data:image/jpeg;base64,F_${id}`,
      activeWindow: { title: id === 999 ? "Unchanged" : `App ${id}` },
      controls: [{ role: "button", name: "Continue", x: 500, y: 400 }],
    };
  };
  motor.diffFrames = (a, b) => a === b;

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });

  // Run 1: Uses LLM, completes stage fp1, and caches the verified procedure.
  const run1 = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async ({ stepIndex }) => {
        llmCalls++;
        if (stepIndex === 0) {
          return {
            thought: "Press shortcut to open target",
            stageStatus: "completed",
            actions: [{ type: "press", text: "meta+i" }],
          };
        }
        return {
          thought: "Stage completed",
          actions: [{ type: "done", summary: "Opened target." }],
        };
      },
    },
  });
  assert.equal(run1.run.status, "completed");
  assert.equal(llmCalls, 2);
  assert.equal(memory.listProcedures(job.id).length, 1);

  // Run 2: Replays cached fast-path with ZERO LLM calls!
  const run2 = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async () => {
        llmCalls++;
        throw Error("LLM should NOT be called on verified fast-path replay!");
      },
    },
  });
  assert.equal(run2.run.status, "completed");
  assert.equal(llmCalls, 2, "Repeat run must execute with 0 LLM calls");
  assert.match(run2.steps[0].verifyDetail, /fast-path.*0 LLM call/);

  // Run 3: Verification fails (screen unchanged) -> records failCount and falls back seamlessly to AI reasoning.
  shouldChangeFrame = false;
  let fallbackUsed = false;
  const run3 = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async ({ recoveryHint }) => {
        llmCalls++;
        if (!fallbackUsed) {
          fallbackUsed = true;
          assert.match(recoveryHint, /Cached shortcut/i);
          shouldChangeFrame = true;
          return {
            thought: "Fallback recovered via press",
            stageStatus: "completed",
            actions: [{ type: "press", text: "enter" }],
          };
        }
        return {
          thought: "Recovered and finished",
          actions: [{ type: "done", summary: "Recovered." }],
        };
      },
    },
  });
  assert.equal(fallbackUsed, true);
  assert.equal(run3.run.status, "completed");
  assert.equal(pressed.includes("enter"), true);
  db.close();
});

test("Runtime web_search action checks local memory first, caches online result, and feeds prompt RESEARCH", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const { createResearcher } = require("../src/omnitask/brain/researcher");
  let netCalls = 0;
  const researcher = createResearcher({
    memory,
    request: async () => {
      netCalls++;
      return new Response(
        JSON.stringify({ AbstractText: "Press Ctrl+Shift+L in spreadsheets to toggle AutoFilter." }),
        { status: 200 },
      );
    },
  });

  const job = memory.createJob({ name: "Filter Sheet", autonomyMode: "autonomous", maxSteps: 4 });
  const motor = createOmniMotor({ wait: async () => {} });
  motor.captureScreen = async () => ({
    image: "",
    activeWindow: { title: "Workbook" },
    controls: [],
  });
  const runtime = createAutonomousRuntime({ motor, memory, researcher, wait: async () => {} });

  const res = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async ({ stepIndex, memoryEntries }) => {
        if (stepIndex === 0) {
          return {
            thought: "Look up filter shortcut",
            actions: [{ type: "web_search", query: "spreadsheet autofilter shortcut key" }],
          };
        }
        assert.match(String(memoryEntries._last_research || ""), /Ctrl\+Shift\+L/);
        return {
          thought: "Got shortcut",
          actions: [{ type: "done", summary: "Learned shortcut and finished." }],
        };
      },
    },
  });
  assert.equal(res.run.status, "completed");
  assert.equal(netCalls, 1);

  // Saved permanently in SQLite knowledge_entries so subsequent lookup hits cache
  const again = await researcher.researchAndRemember({ query: "spreadsheet autofilter shortcut key" });
  assert.equal(again.cached, true);
  assert.equal(netCalls, 1);
  db.close();
});

test("normalizeDecisionActions normalizes press/type/app/coords aliases and compact AI response format", () => {
  const { normalizeDecisionActions } = require("../src/omnitask/runtime/loop");
  const fromAliases = normalizeDecisionActions({
    thought: "Open URL",
    actions: [
      { type: "press", chord: "ctrl+l" },
      { type: "type", url: "https://example.com" },
      { type: "click", coords: [450, 320], label: "Submit" },
      { type: "launch_app", app: "notes" },
      { type: "focus_window", window: "Chrome" },
    ],
  });
  assert.equal(fromAliases.length, 5);
  assert.equal(fromAliases[0].text, "ctrl+l");
  assert.equal(fromAliases[1].text, "https://example.com");
  assert.equal(fromAliases[2].x, 450);
  assert.equal(fromAliases[2].y, 320);
  assert.equal(fromAliases[2].targetLabel, "Submit");
  assert.equal(fromAliases[3].text, "notes");
  assert.equal(fromAliases[4].text, "Chrome");

  const fromTopLevel = normalizeDecisionActions({ type: "press", key: "enter" });
  assert.equal(fromTopLevel[0].text, "enter");

  // Regression: echoed empty keys (text:"", path:"", targetLabel:"") must NEVER mask aliases or summary.
  const { normalizeAction } = require("../src/omnitask/runtime/loop");
  const fromEchoedLaunch = normalizeAction({
    type: "launch_app",
    x: 0, y: 0, toX: 0, toY: 0, dy: 0,
    text: "", query: "", targetLabel: "", path: "", from: "", to: "",
    summary: "Launch Ulaa browser to perform search.",
  });
  assert.equal(fromEchoedLaunch.text, "Ulaa browser");

  const fromEmptyTextWithAlias = normalizeAction({ type: "launch_app", text: "", app: "excel" });
  assert.equal(fromEmptyTextWithAlias.text, "excel");

  const fromEmptyPress = normalizeAction({ type: "press", text: "", chord: "ctrl+l" });
  assert.equal(fromEmptyPress.text, "ctrl+l");

  const fromEmptyType = normalizeAction({ type: "type", text: "", url: "https://example.com" });
  assert.equal(fromEmptyType.text, "https://example.com");

  const fromEmptyFocus = normalizeAction({ type: "focus_window", text: "", window: "Ulaa" });
  assert.equal(fromEmptyFocus.text, "Ulaa");

  // Regression: malformed garbage types inside actions[] must be rejected cleanly.
  assert.equal(normalizeAction({ type: "Ulaa" }), null);
  assert.equal(normalizeAction({ type: "type press" }), null);
  assert.equal(normalizeAction({ type: "check_memory" }), null);
  assert.equal(normalizeAction("focus_window"), null);
});

test("Runtime redirects duplicate launch_app to focusWindow, logs only executed batch actions, and triggers loop guard on repeats", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Anti-Duplicate Check", autonomyMode: "autonomous", maxSteps: 6 });

  let launchCalls = 0;
  let focusCalls = 0;
  let tick = 0;
  const motor = createOmniMotor({
    driver: { move: async () => {}, click: async () => {}, press: async () => {}, scroll: async () => {}, cursorPixels: () => ({ x: 0, y: 0 }) },
    wait: async () => {},
  });
  motor.apps.launchApp = async (name) => {
    launchCalls++;
    return { launched: true, name };
  };
  motor.apps.focusWindow = async () => {
    focusCalls++;
    return true;
  };
  motor.apps.listWindows = async () => [{ id: "1", handle: "100", title: "New Tab - Ulaa", processName: "ulaa.exe" }];
  motor.captureScreen = async () => ({
    image: `data:image/jpeg;base64,FRAME_${++tick}`,
    activeWindow: { title: `Win ${tick}` },
    openWindows: [{ id: "1", handle: "100", title: "New Tab - Ulaa", processName: "ulaa.exe" }],
    controls: [],
  });
  motor.diffFrames = (a, b) => a === b;

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  const hintsSeen = [];
  const res = await runtime.runJob({
    jobId: job.id,
    llmConfig: {
      protocol: "ollama",
      model: "mock",
      overrideComplete: async ({ stepIndex, recoveryHint }) => {
        if (recoveryHint) hintsSeen.push(recoveryHint);
        if (stepIndex === 0) {
          return {
            thought: "Open Ulaa and type",
            actions: [
              { type: "launch_app", text: "ulaa" },
              { type: "wait", ms: 500 },
              { type: "type", text: "should not run yet" },
            ],
          };
        }
        if (stepIndex === 1) {
          return {
            thought: "Accidentally repeat launch_app ulaa",
            actions: [{ type: "launch_app", text: "ulaa" }],
          };
        }
        return {
          thought: "Caught loop warning, finish",
          actions: [{ type: "done", summary: "Finished cleanly without duplicates." }],
        };
      },
    },
  });

  assert.equal(res.run.status, "completed");
  assert.equal(launchCalls, 0, "Already-open Ulaa window must be focused instead of launched again");
  assert.equal(focusCalls, 2);
  // Step 0 paused after launch_app -> MUST store only the 1 executed action and disclose skipped tail.
  assert.equal(res.steps[0].action.type, "launch_app");
  assert.match(res.steps[0].verifyDetail, /ran 1\/3; skipped rest/);
  assert.match(res.steps[0].verifyDetail, /Focused already-open window/);
  // Step 1 repeated the exact same action -> LOOP ALERT must fire in recoveryHint on Step 2.
  assert.ok(hintsSeen.some((h) => /LOOP ALERT/i.test(h)), "Expected LOOP ALERT after repeating identical action");
  const { summarizeAction, findMatchingOpenWindow } = require("../src/omnitask/runtime/loop");
  assert.equal(summarizeAction({ type: "launch_app", text: "ulaa" }), 'launch_app("ulaa")');
  // Must ignore Windows shell "Program Manager" when matching File Explorer, and match real Explorer windows.
  assert.equal(
    findMatchingOpenWindow("File Explorer", [{ title: "Program Manager", processName: "explorer.exe" }]),
    null,
  );
  assert.equal(
    findMatchingOpenWindow("File Explorer", [
      { title: "Program Manager", processName: "explorer.exe" },
      { title: "temp - File Explorer", processName: "explorer.exe" },
    ])?.title,
    "temp - File Explorer",
  );
  assert.equal(
    findMatchingOpenWindow("desktop", [{ title: "temp - File Explorer", processName: "explorer.exe" }]),
    null,
  );
  db.close();
});
