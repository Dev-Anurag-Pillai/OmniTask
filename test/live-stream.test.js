const test = require("node:test");
const assert = require("node:assert/strict");
const { WebSocketServer } = require("ws");
const { openDatabase } = require("../src/omnitask/brain/db");
const { createMemoryStore } = require("../src/omnitask/brain/memory");
const { createOmniMotor, listProtocols } = require("../src/omnitask/motor");
const { createAutonomousRuntime } = require("../src/omnitask/runtime/loop");
const { computeFastFrameHash } = require("../src/omnitask/runtime/live-loop");

function startMockLiveServer(onConnection) {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    wss.on("listening", () => {
      const addr = wss.address();
      resolve({
        wss,
        url: `ws://127.0.0.1:${addr.port}/ws/live`,
        close: () =>
          new Promise((r) => {
            for (const client of wss.clients) {
              try {
                client.terminate();
              } catch {
                // Ignore.
              }
            }
            wss.close(() => r());
          }),
      });
    });
    wss.on("connection", onConnection);
  });
}

test("Live WebSocket protocol label is brand-neutral and matches requested name", () => {
  const proto = listProtocols().find((p) => p.id === "live_websocket");
  assert.ok(proto);
  assert.equal(proto.label, "Cloud API — Real-Time Live Stream (WebSocket)");
  assert.equal(proto.transport, "websocket");
});

test("computeFastFrameHash distinguishes changed frames and stays identical for idle frames", () => {
  const a1 = computeFastFrameHash("data:image/jpeg;base64,AAAAAA_FRAME_ONE_1111");
  const a2 = computeFastFrameHash("data:image/jpeg;base64,AAAAAA_FRAME_ONE_1111");
  const b1 = computeFastFrameHash("data:image/jpeg;base64,BBBBBB_FRAME_TWO_2222");
  assert.equal(a1, a2);
  assert.notEqual(a1, b1);
});

test("Live Stream Engine over real local WebSocketServer: setup once, change-gated frames, 16kHz PCM audio, UIA labels, async tools, and Supervised gate", async () => {
  const receivedSetup = [];
  const receivedFrames = [];
  const receivedAudio = [];
  const receivedContext = [];
  const receivedToolResponses = [];
  let clientContentCount = 0;

  const server = await startMockLiveServer((ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.setup) {
        receivedSetup.push(msg.setup);
        ws.send(JSON.stringify({ setupComplete: {} }));
        return;
      }
      if (msg.realtimeInput?.mediaChunks) {
        for (const chunk of msg.realtimeInput.mediaChunks) {
          if (chunk.mimeType.startsWith("image/")) receivedFrames.push(chunk.data);
          else if (chunk.mimeType.startsWith("audio/pcm")) receivedAudio.push(chunk);
        }
        return;
      }
      if (msg.clientContent) {
        clientContentCount++;
        const txt = msg.clientContent.turns?.[0]?.parts?.map((p) => p.text || "").join("") || "";
        receivedContext.push(txt);
        // Kick off async tool batch after initial clientContent
        if (clientContentCount === 1) {
          setTimeout(() => {
            ws.send(
              JSON.stringify({
                toolCall: {
                  functionCalls: [
                    { id: "m1", name: "memory_set", args: { key: "found_item", value: "alpha" } },
                    { id: "z1", name: "zoom_region", args: { x: 100, y: 100, w: 200, h: 200 } },
                    { id: "c1", name: "click", args: { x: 500, y: 400, targetLabel: "Open tab" } },
                    { id: "k1", name: "hotkey", args: { keys: "ctrl+l" } },
                  ],
                },
              }),
            );
          }, 120);
        }
        return;
      }
      if (msg.toolResponse?.functionResponses) {
        for (const fr of msg.toolResponse.functionResponses) {
          receivedToolResponses.push(fr);
        }
        // Finish cleanly after all 4 async tools responded
        if (receivedToolResponses.length >= 4 && !receivedToolResponses.some((r) => r.name === "mark_complete")) {
          ws.send(
            JSON.stringify({
              toolCall: {
                functionCalls: [
                  { id: "done1", name: "mark_complete", args: { stageIds: ["s1"], finish: true, summary: "Live stream completed." } },
                ],
              },
            }),
          );
        }
      }
    });
  });

  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({
    name: "Live Engine Test",
    autonomyMode: "autonomous",
    executionMode: "live",
    maxSteps: 10,
    playbook: {
      goal: "Switch tab and record item",
      context: "Desktop browser",
      stages: [{ id: "s1", title: "Open tab", intent: "Click tab", guidance: "", verifyCondition: "Tab open", parameters: [] }],
      adaptabilityNotes: [],
      errorPolicy: "",
    },
  });
  memory.addRule(job.id, { situation: "Cookie banner shows", behavior: "Click Accept" });

  let currentFrame = "data:image/jpeg;base64,SU5JVElBTA==";
  let currentControls = [{ role: "button", name: "Tab One", x: 100, y: 40 }];
  let currentWin = "Browser - Tab One";
  const clicks = [];
  const keys = [];

  const motor = createOmniMotor({
    driver: {
      move: async () => {},
      click: async (p) => clicks.push(p),
      press: async (k) => keys.push(k),
      cursorPixels: () => ({ x: 0, y: 0 }),
    },
    wait: async () => {},
  });
  motor.captureScreen = async ({ cropBox } = {}) => {
    if (cropBox) {
      return {
        image: "data:image/jpeg;base64,Wk9PTUVEX0NST1A=",
        activeWindow: { title: currentWin },
        controls: [],
      };
    }
    return {
      image: currentFrame,
      activeWindow: { title: currentWin },
      controls: currentControls,
      captureMode: "dxgi-stream",
      captureMs: 9,
    };
  };

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
  const runPromise = runtime.runJob({
    jobId: job.id,
    frameIntervalMs: 30,
    actionSettleMs: 15,
    idleTimeoutMs: 5000,
    llmConfig: {
      protocol: "live_websocket",
      baseUrl: server.url,
      model: "live-stream-model",
    },
  });

  // Stream one 16 kHz PCM voice coaching chunk and trigger a screen + UIA change while idle!
  await new Promise((r) => setTimeout(r, 70));
  const audioSent = runtime.pushLiveAudioPcm(Buffer.alloc(320, 1));
  assert.equal(audioSent, true, "Expected live 16 kHz PCM chunk to stream into the same socket");

  // Push a genuine screen & UIA change after initial idle frames
  currentFrame = "data:image/jpeg;base64,Q0hBTkdFRF9GUkFNRQ==";
  currentWin = "Browser - Tab Two";
  currentControls = [{ role: "button", name: "Tab Two", x: 240, y: 40 }];

  try {
    const res = await runPromise;
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(res.run.status, "completed");
    assert.equal(receivedSetup.length, 1, "Setup must be sent EXACTLY ONCE");

    const sysText = receivedSetup[0].systemInstruction.parts[0].text;
    assert.match(sysText, /Switch tab and record item/);
    assert.match(sysText, /WHEN Cookie banner shows -> DO Click Accept/);

    const declaredTools = receivedSetup[0].tools[0].functionDeclarations.map((t) => t.name);
    for (const required of [
      "click",
      "double_click",
      "type",
      "hotkey",
      "scroll",
      "focus_window",
      "memory_set",
      "zoom_region",
      "mark_complete",
      "log_incident",
    ]) {
      assert.ok(declaredTools.includes(required), `Missing tool declaration: ${required}`);
    }

    assert.ok(receivedFrames.includes("Q0hBTkdFRF9GUkFNRQ=="));
    assert.ok(receivedFrames.includes("Wk9PTUVEX0NST1A="));
    const changedCount = receivedFrames.filter((f) => f === "Q0hBTkdFRF9GUkFNRQ==").length;
    assert.equal(changedCount, 1, "Identical changed frame must only be streamed once (change-gated)");

    assert.equal(receivedAudio.length, 1);
    assert.equal(receivedAudio[0].mimeType, "audio/pcm;rate=16000");

    assert.ok(receivedContext.some((c) => c.includes("Tab Two")), "Expected UIA label update on window/control change");

    assert.equal(clicks.length, 1);
    assert.deepEqual(keys, ["ctrl+l"]);
    assert.equal(memory.memoryGet(res.run.id, "found_item"), "alpha");
    assert.ok(receivedToolResponses.length >= 5);
  } finally {
    motor.dispose();
    db.close();
    await server.close();
  }
});

test("Global Esc kill switch tears down real WebSocket immediately and Supervised mode gates destructive tools", async () => {
  let serverClosed = false;
  let serverWs = null;
  const server = await startMockLiveServer((ws) => {
    serverWs = ws;
    ws.on("close", () => {
      serverClosed = true;
    });
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.setup) ws.send(JSON.stringify({ setupComplete: {} }));
    });
  });

  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Esc Teardown Check", autonomyMode: "supervised", executionMode: "live" });

  let escCallback = null;
  const motor = createOmniMotor({
    globalShortcut: {
      register: (k, fn) => {
        if (k === "Escape") escCallback = fn;
        return true;
      },
      unregister: () => {
        escCallback = null;
      },
      isRegistered: () => !!escCallback,
    },
    confirmHandler: async () => false,
    wait: async () => {},
  });
  motor.captureScreen = async () => ({
    image: "data:image/jpeg;base64,U1RBVElD",
    activeWindow: { title: "Desktop" },
    controls: [],
  });

  const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });

  // 1. Live mode with HTTP-only protocol fails clearly instead of silent fallback
  await assert.rejects(
    async () => {
      const bad = await runtime.runJob({
        jobId: job.id,
        llmConfig: { protocol: "ollama", baseUrl: "http://127.0.0.1:11434", model: "qwen3.5:4b" },
      });
      if (bad.run.status === "failed") throw Error(bad.run.errorMessage);
    },
    /Real-Time Live Stream/i,
  );

  // 2. Esc immediately terminates the live WebSocket
  const liveRun = runtime.runJob({
    jobId: job.id,
    frameIntervalMs: 50,
    idleTimeoutMs: 5000,
    llmConfig: { protocol: "live_websocket", baseUrl: server.url, model: "live-stream-model" },
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(escCallback, "Escape kill switch must be armed");
  escCallback();
  const stoppedRes = await liveRun;
  assert.equal(stoppedRes.run.status, "stopped");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(serverClosed || serverWs?.readyState >= 2, true, "Esc must close the live WebSocket immediately");

  motor.dispose();
  db.close();
  await server.close();
});

test("Live Stream Supervised mode blocks destructive click when confirmation is denied", async () => {
  const toolReplies = [];
  const server = await startMockLiveServer((ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.setup) {
        ws.send(JSON.stringify({ setupComplete: {} }));
        return;
      }
      if (msg.clientContent) {
        ws.send(
          JSON.stringify({
            toolCall: {
              functionCalls: [
                { id: "del1", name: "click", args: { x: 400, y: 300, targetLabel: "Delete account permanently" } },
              ],
            },
          }),
        );
        return;
      }
      if (msg.toolResponse?.functionResponses) {
        toolReplies.push(...msg.toolResponse.functionResponses);
      }
    });
  });

  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Supervised Live", autonomyMode: "supervised", executionMode: "live" });
  let clicks = 0;
  let confirmCount = 0;
  const motor = createOmniMotor({
    driver: { click: async () => { clicks++; }, move: async () => {}, cursorPixels: () => ({ x: 0, y: 0 }) },
    confirmHandler: async () => {
      confirmCount++;
      return false;
    },
    wait: async () => {},
  });
  try {
    motor.captureScreen = async () => ({
      image: "data:image/jpeg;base64,U0FGRQ==",
      activeWindow: { title: "Account Settings" },
      controls: [],
    });

    const runtime = createAutonomousRuntime({ motor, memory, wait: async () => {} });
    const res = await runtime.runJob({
      jobId: job.id,
      frameIntervalMs: 50,
      idleTimeoutMs: 5000,
      llmConfig: { protocol: "live_websocket", baseUrl: server.url, model: "live-stream-model" },
    });

    assert.equal(confirmCount, 1);
    assert.equal(clicks, 0, "Denied destructive click must NEVER execute");
    assert.equal(res.run.status, "stopped");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(toolReplies[0]?.response?.ok, false);
  } finally {
    motor.dispose();
    db.close();
    await server.close();
  }
});

test("Live WebSocket automatically retries with AUDIO modality when endpoint rejects TEXT with code 1007", async () => {
  const { createLiveStreamSession } = require("../src/omnitask/motor/llm/live-stream");
  const seenModalities = [];
  const server = await startMockLiveServer((ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.setup) {
        const mods = msg.setup.generationConfig?.responseModalities || [];
        seenModalities.push(mods);
        if (mods.includes("TEXT")) {
          ws.close(1007, "The requested combination of response modalities (TEXT) is not supported by the model.");
          return;
        }
        ws.send(JSON.stringify({ setupComplete: {} }));
      }
    });
  });

  try {
    const session = createLiveStreamSession({
      wsUrl: server.url,
      model: "live-audio-only-model",
    });
    const info = await session.connect({ timeoutMs: 3000 });
    assert.deepEqual(seenModalities, [["TEXT"], ["AUDIO"]]);
    assert.deepEqual(info.modalities, ["AUDIO"]);
    assert.equal(session.isOpen(), true);
    session.close();
  } finally {
    await server.close();
  }
});

test("Live Stream falls back seamlessly to backup HTTP/local model on WebSocket code 1011 quota error and sends USER FOLDERS", async () => {
  const { buildLiveSetupInstruction } = require("../src/omnitask/runtime/live-loop");
  const setupText = buildLiveSetupInstruction({
    job: { name: "Folder Job", playbook: { goal: "Open Desktop temp" }, allowOsUtilities: false },
    rules: [],
  });
  assert.match(setupText, /USER FOLDERS.*Desktop=/);

  const server = await startMockLiveServer((ws) => {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.setup) {
        ws.close(1011, "You exceeded your current quota, please check your plan and billing details.");
      }
    });
  });

  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "Quota Fallback Job", autonomyMode: "autonomous", executionMode: "live" });
  const motor = createOmniMotor({ wait: async () => {} });
  motor.captureScreen = async () => ({
    image: "data:image/jpeg;base64,U1RBVElD",
    activeWindow: { title: "Desktop" },
    openWindows: [],
    controls: [],
  });

  let backupInvoked = false;
  const runtime = createAutonomousRuntime({
    motor,
    memory,
    resolveFallbackConfig: async (err) => {
      assert.match(err.message, /quota/i);
      backupInvoked = true;
      return {
        protocol: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        model: "local-backup",
        overrideComplete: async () => ({
          thought: "Completed via backup model",
          actions: [{ type: "done", summary: "Finished on local backup after quota hit." }],
        }),
      };
    },
    wait: async () => {},
  });

  try {
    const res = await runtime.runJob({
      jobId: job.id,
      llmConfig: { protocol: "live_websocket", baseUrl: server.url, model: "live-model" },
    });
    assert.equal(backupInvoked, true, "Expected automatic fallback to backup model on code 1011 quota error");
    assert.equal(res.run.status, "completed");
    assert.match(res.run.summary, /local backup/i);
  } finally {
    motor.dispose();
    db.close();
    await server.close();
  }
});
