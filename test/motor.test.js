const test = require("node:test");
const assert = require("node:assert/strict");
const { createOmniMotor, listProtocols, validateBaseUrl } = require("../src/omnitask/motor");

test("OmniMotor exposes strict protocol-neutral LLM catalog", () => {
  const protocols = listProtocols();
  const ids = protocols.map((p) => p.id);
  assert.ok(ids.includes("ollama"));
  assert.ok(ids.includes("lmstudio"));
  assert.ok(ids.includes("local_gguf"));
  assert.ok(ids.includes("chat_completions"));
  assert.ok(ids.includes("messages"));
  assert.ok(ids.includes("generative_vision"));
  assert.ok(ids.includes("custom_rest"));

  const combined = protocols.map((p) => `${p.label} ${p.endpointHint}`).join(" ").toLowerCase();
const { BANNED_TERMS } = require("../scripts/check-brand-hygiene");
  for (const banned of BANNED_TERMS) {
    assert.equal(combined.includes(banned), false, `Protocol metadata leaked banned term: ${banned}`);
  }
});

test("validateBaseUrl enforces loopback for local protocols and HTTPS for cloud", () => {
  assert.equal(validateBaseUrl("ollama", "http://127.0.0.1:11434/"), "http://127.0.0.1:11434");
  assert.throws(() => validateBaseUrl("ollama", "https://example.com"), /loopback/i);
  assert.throws(() => validateBaseUrl("chat_completions", "http://example.com/v1"), /HTTPS/i);
  assert.throws(() => validateBaseUrl("custom_rest", "https://user:pass@example.com/v1"), /credentials/i);
});

test("OmniMotor LLM router dispatches Ollama, Messages, and Generative Vision protocols and redacts keys", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith("/api/chat")) {
      return new Response(
        JSON.stringify({ message: { content: "ollama ok", tool_calls: [] } }),
        { status: 200 },
      );
    }
    if (url.endsWith("/messages")) {
      return new Response(
        JSON.stringify({
          content: [
            { type: "text", text: "messages ok" },
            { type: "tool_use", id: "tu_1", name: "act", input: { x: 1 } },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes(":generateContent")) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "vision ok" }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    throw Error(`Network leak with Bearer super-secret-key-999`);
  };

  const motor = createOmniMotor({ request: fakeFetch });

  const r1 = await motor.llm.complete({
    protocol: "ollama",
    model: "qwen3-vl:2b-instruct",
    messages: [{ role: "user", content: "hi" }],
  });
  assert.equal(r1.text, "ollama ok");

  const r2 = await motor.llm.complete({
    protocol: "messages",
    apiKey: "test-key-123456",
    model: "model-alpha",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "see" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
        ],
      },
    ],
  });
  assert.equal(r2.text, "messages ok");
  assert.equal(r2.toolCalls[0].name, "act");
  assert.equal(calls[1].init.headers["x-api-key"], "test-key-123456");

  const r3 = await motor.llm.complete({
    protocol: "generative_vision",
    apiKey: "test-key-123456",
    model: "vision-fast",
    messages: [{ role: "user", content: "describe" }],
  });
  assert.equal(r3.text, "vision ok");

  await assert.rejects(
    () =>
      motor.llm.complete({
        protocol: "ollama",
        model: "some-model:cloud",
        messages: [{ role: "user", content: "hi" }],
      }),
    /cloud/i,
  );

  await assert.rejects(
    () =>
      motor.llm.complete({
        protocol: "custom_rest",
        baseUrl: "https://invalid.example/v1",
        apiKey: "super-secret-key-999",
        model: "m1",
        messages: [{ role: "user", content: "hi" }],
      }),
    (err) => !err.message.includes("super-secret-key-999"),
  );

  motor.dispose();
});

test("OmniMotor pointer drag, keyboard, and Escape kill switch work safely", async () => {
  const events = [];
  let escCallback = null;
  const fakeDriver = {
    move: async (p) => events.push(["move", p.x, p.y]),
    click: async (p, btn, cnt) => events.push(["click", p.x, p.y, btn, cnt]),
    mouseDown: async (p, btn) => events.push(["down", p.x, p.y, btn]),
    mouseUp: async (p, btn) => events.push(["up", p.x, p.y, btn]),
    scroll: async (dy) => events.push(["scroll", dy]),
    type: async (txt) => events.push(["type", txt]),
    press: async (ch) => events.push(["press", ch]),
    cursorPixels: () => ({ x: 10, y: 10 }),
    clicks: () => 5,
    strokes: () => 12,
    pressing: () => false,
  };
  const fakeShortcut = {
    register: (key, fn) => {
      if (key === "Escape") escCallback = fn;
      return true;
    },
    unregister: () => {
      escCallback = null;
    },
    isRegistered: () => !!escCallback,
  };

  const motor = createOmniMotor({
    driver: fakeDriver,
    globalShortcut: fakeShortcut,
    getBounds: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    wait: async () => {},
  });

  await motor.pointer.drag({ x: 100, y: 100 }, { x: 300, y: 300 }, { steps: 4, stepDelayMs: 0 });
  assert.equal(events.some((e) => e[0] === "down"), true);
  assert.equal(events.some((e) => e[0] === "up"), true);

  await motor.keyboard.type("hello world");
  await motor.keyboard.press("ctrl+c");
  const typedText = events.filter((e) => e[0] === "type").map((e) => e[1]).join("");
  assert.equal(typedText, "hello world");
  assert.ok(events.filter((e) => e[0] === "type").length > 1, "Default typing should emit visible per-character keystrokes");
  assert.deepEqual(events[events.length - 1], ["press", "ctrl+c"]);

  let aborted = false;
  motor.safety.armEscape(() => {
    aborted = true;
  });
  assert.equal(motor.safety.isArmed(), true);
  escCallback();
  assert.equal(aborted, true);
  assert.equal(motor.safety.isAborted(), true);

  await assert.rejects(() => motor.keyboard.type("blocked"), /emergency stop/i);
  await assert.rejects(() => motor.pointer.click({ x: 50, y: 50 }), /emergency stop/i);

  // Fail-closed confirmation when no human handler is registered
  motor.safety.resetAbort();
  const approved = await motor.safety.requestConfirmation({
    kind: "delete",
    title: "Delete file?",
  });
  assert.equal(approved, false);

  motor.dispose();
});

test("OmniMotor audio status degrades cleanly when local Whisper is offline", async () => {
  const motor = createOmniMotor({
    whisperVendorDir: "Z:/nonexistent-whisper-dir",
    request: async () => {
      throw Error("ECONNREFUSED");
    },
  });
  const st = await motor.audio.status();
  if (process.platform === "win32") {
    assert.equal(st.available, true);
    assert.equal(st.mode, "windows-offline-speech");
  } else {
    assert.equal(st.available, false);
    assert.equal(st.mode, "web-speech-fallback");
  }
  motor.dispose();
});

test("OmniMotor LLM retries transient HTTP 503 and surfaces sanitized error details", async () => {
  let attempts = 0;
  const retryNotices = [];
  const flakyFetch = async () => {
    attempts++;
    if (attempts < 3) {
      return new Response(
        JSON.stringify({ error: { message: "Model temporarily overloaded" } }),
        { status: 503 },
      );
    }
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: "recovered on retry" }] } }],
      }),
      { status: 200 },
    );
  };
  const motor = createOmniMotor({ request: flakyFetch });
  const { createLLMRouter } = require("../src/omnitask/motor/llm/router");
  const router = createLLMRouter({ request: flakyFetch, wait: async () => {} });
  const res = await router.complete({
    protocol: "generative_vision",
    apiKey: "secret-key-xyz",
    model: "test-model",
    messages: [{ role: "user", content: "hi" }],
    onRetry: (info) => retryNotices.push(info),
  });
  assert.equal(res.text, "recovered on retry");
  assert.equal(attempts, 3);
  assert.equal(retryNotices.length, 2);

  // Also test generative_vision model list filtering excludes embedding/tts/imagen
  const filterRouter = createLLMRouter({
    request: async () =>
      new Response(
        JSON.stringify({
          models: [
            { name: "models/vision-pro", supportedGenerationMethods: ["generateContent"] },
            { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
            { name: "models/imagen-3", supportedGenerationMethods: ["generateContent"] },
          ],
        }),
        { status: 200 },
      ),
  });
  const models = await filterRouter.listModels({
    protocol: "generative_vision",
    apiKey: "secret-key-xyz",
  });
  assert.deepEqual(models, ["vision-pro"]);

  // Test error body extraction + 503 guidance when all retries exhaust
  const deadRouter = createLLMRouter({
    request: async () =>
      new Response(
        JSON.stringify({ error: { message: "Capacity exceeded for secret-key-xyz" } }),
        { status: 503 },
      ),
    wait: async () => {},
  });
  await assert.rejects(
    () =>
      deadRouter.complete({
        protocol: "generative_vision",
        apiKey: "secret-key-xyz",
        model: "overloaded-model",
        messages: [{ role: "user", content: "hi" }],
      }),
    (err) =>
      err.message.includes("HTTP 503") &&
      err.message.includes("Capacity exceeded") &&
      !err.message.includes("secret-key-xyz"),
  );
  motor.dispose();
});

test("OmniMotor Win32 apps.listWindows enumerates live windows and focusWindow handles HWND safely without segfaulting", async () => {
  if (process.platform !== "win32") return;
  const motor = createOmniMotor();
  const wins = await motor.apps.listWindows();
  assert.ok(Array.isArray(wins));
  assert.ok(wins.length > 0, "Expected at least one visible titled window on Windows");
  const active = wins.find((w) => w.isActive) || wins[0];
  // Regression: Koffi 3.x must pass HWND as uintptr_t (never ffi.decode(BigInt(hwnd), "void *")).
  const focused = await motor.apps.focusWindow(active.handle);
  assert.equal(typeof focused, "boolean");
  const badHandle = await motor.apps.focusWindow("not_a_handle_xyz");
  assert.equal(badHandle, false);
  const emptyFocus = await motor.apps.focusWindow("   ");
  assert.equal(emptyFocus, false, "Empty focusWindow query must never match an arbitrary window");
  motor.dispose();
});

test("liveScreen fallback grabs frames, detects change via waitForChange, and tracks stats", async () => {
  const { createLiveScreen } = require("../src/omnitask/motor/live-screen");
  let count = 0;
  const frames = [
    "data:image/jpeg;base64,FRAME_1",
    "data:image/jpeg;base64,FRAME_1",
    "data:image/jpeg;base64,FRAME_2",
  ];
  const live = createLiveScreen({
    fallbackGrab: async () => ({
      image: frames[Math.min(count++, frames.length - 1)],
      width: 1280,
      height: 720,
    }),
    diffFrames: (a, b) => a === b,
    wait: async () => {},
  });

  const first = await live.grabFrame();
  assert.equal(first.mode, "capturer-fallback");
  assert.equal(first.image, "data:image/jpeg;base64,FRAME_1");

  const waited = await live.waitForChange(first, { maxWaitMs: 500, pollMs: 1, settleMs: 0 });
  assert.equal(waited.changed, true);
  assert.equal(waited.frame.image, "data:image/jpeg;base64,FRAME_2");

  const st = live.stats();
  assert.ok(st.frameCount >= 3);
  live.stop();
});

test("live_websocket protocol connects via WebSocket, streams JPEG frames, handles tool calls, and redacts API keys", async () => {
  const { EventEmitter } = require("node:events");
  const { createLiveStreamSession } = require("../src/omnitask/motor/llm/live-stream");

  const sent = [];
  let capturedHeaders = null;
  class MockWebSocket extends EventEmitter {
    constructor(_url, opts) {
      super();
      capturedHeaders = opts?.headers;
      this.readyState = 0;
      setImmediate(() => {
        this.readyState = 1;
        this.emit("open");
      });
    }
    send(raw) {
      const parsed = JSON.parse(raw);
      sent.push(parsed);
      if (parsed.setup) {
        setImmediate(() => this.emit("message", JSON.stringify({ setupComplete: {} })));
      }
      if (parsed.clientContent) {
        setImmediate(() => {
          this.emit(
            "message",
            JSON.stringify({
              serverContent: { modelTurn: { parts: [{ text: "Watching screen" }] } },
            }),
          );
          this.emit(
            "message",
            JSON.stringify({
              toolCall: {
                functionCalls: [{ id: "fc_1", name: "desktop_action", args: { type: "press", text: "meta+i" } }],
              },
            }),
          );
        });
      }
    }
    close() {
      this.readyState = 3;
      this.emit("close", 1000, Buffer.from("done"));
    }
  }

  let toolCallsSeen = [];
  const textSeen = [];
  const session = createLiveStreamSession({
    wsUrl: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    apiKey: "live-secret-key-4242",
    model: "live-vision-model",
    systemInstruction: "Watch live screen.",
    tools: [{ name: "desktop_action", description: "Act", parameters: { type: "object", properties: {} } }],
    onText: (t) => textSeen.push(t),
    onToolCall: (calls) => {
      toolCallsSeen = calls;
    },
    WebSocketImpl: MockWebSocket,
  });

  const info = await session.connect({ timeoutMs: 2000 });
  assert.equal(info.model, "models/live-vision-model");
  assert.equal(capturedHeaders["x-goog-api-key"], "live-secret-key-4242");
  assert.equal(session.isOpen(), true);

  assert.equal(session.sendFrame("data:image/jpeg;base64,AAAA"), true);
  assert.equal(sent.some((m) => m.realtimeInput?.mediaChunks?.[0]?.data === "AAAA"), true);

  session.sendText("Open settings", { turnComplete: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(textSeen.join(""), "Watching screen");
  assert.equal(toolCallsSeen[0].name, "desktop_action");
  assert.equal(toolCallsSeen[0].arguments.text, "meta+i");

  assert.equal(session.sendToolResponses([{ id: "fc_1", name: "desktop_action", response: { ok: true } }]), true);
  assert.equal(sent.some((m) => m.toolResponse?.functionResponses?.[0]?.id === "fc_1"), true);

  session.close();
  assert.equal(session.isOpen(), false);

  // Validate ws:// blocked on cloud live_websocket
  assert.throws(
    () => validateBaseUrl("live_websocket", "ws://insecure.example/ws"),
    /WSS/i,
  );
  // Validate key redaction
  const { redactStreamError } = require("../src/omnitask/motor/llm/live-stream");
  assert.equal(
    redactStreamError("Failed with live-secret-key-4242 and ?key=abc123", "live-secret-key-4242").includes(
      "live-secret-key-4242",
    ),
    false,
  );
});

test("Human-like cursor gliding, click ripple, and typing speed prefs work and respect Esc abort", async () => {
  const {
    normalizeInteractionPrefs,
    computeMoveSteps,
    computeCharDelayMs,
  } = require("../src/omnitask/motor/interaction");

  // Clamping & defaults
  const norm = normalizeInteractionPrefs({ cursorSpeed: 99, typingWpm: 2, typingJitter: 5 });
  assert.equal(norm.cursorSpeed, 3.0);
  assert.equal(norm.typingWpm, 15);
  assert.equal(norm.typingJitter, 0.7);
  assert.equal(norm.showVirtualCursor, true);

  // Curved path ends exactly on destination; instant straight path uses 1 step
  const curved = computeMoveSteps({ x: 0, y: 0 }, { x: 800, y: 400 }, { cursorSpeed: 1, humanCursorPath: true }, () => 0.8);
  assert.ok(curved.points.length >= 10);
  assert.deepEqual(curved.points[curved.points.length - 1], { x: 800, y: 400 });
  const instant = computeMoveSteps({ x: 0, y: 0 }, { x: 800, y: 400 }, { cursorSpeed: 3, humanCursorPath: false });
  assert.equal(instant.points.length, 1);

  // Punctuation pauses longer than plain characters
  const plainDelay = computeCharDelayMs("a", "b", { humanTyping: true, typingWpm: 60, typingJitter: 0 });
  const dotDelay = computeCharDelayMs(".", "a", { humanTyping: true, typingWpm: 60, typingJitter: 0 });
  assert.ok(dotDelay > plainDelay);
  assert.equal(computeCharDelayMs("a", "b", { humanTyping: false }), 0);

  // Pointer moves real cursor smoothly & leaves it at target when moveRealCursor: true
  const moves = [];
  const overlayEvents = [];
  const typedChunks = [];
  const waits = [];
  let cursorPos = { x: 10, y: 10 };
  let prefs = {
    showVirtualCursor: true,
    moveRealCursor: true,
    cursorSpeed: 1.0,
    humanCursorPath: true,
    showClickRipple: true,
    keepCursorVisible: true,
    humanTyping: true,
    typingWpm: 80,
    typingJitter: 0,
  };
  const motor = createOmniMotor({
    driver: {
      move: async (p) => {
        cursorPos = p;
        moves.push(p);
      },
      click: async () => {},
      type: async (t) => typedChunks.push(t),
      press: async () => {},
      scroll: async () => {},
      cursorPixels: () => cursorPos,
      pressing: () => false,
    },
    getBounds: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    overlaySend: (ev) => overlayEvents.push(ev),
    getInteractionPrefs: () => prefs,
    wait: async (ms) => {
      waits.push(ms);
    },
  });

  await motor.pointer.click({ x: 500, y: 400 });
  assert.ok(moves.length >= 5, "Expected multi-step human cursor glide");
  assert.deepEqual(cursorPos, { x: 500, y: 400 }, "Real cursor should stay at clicked target");
  assert.ok(overlayEvents.some((e) => e.action === "tap"), "Expected click ripple event");

  // Type char-by-char when humanTyping is on (including emoji surrogate pair intact)
  await motor.keyboard.type("Hi!🙂");
  assert.deepEqual(typedChunks, ["H", "i", "!", "🙂"]);
  assert.ok(waits.length >= 3);

  // Toggle off live: instant bulk typing + no virtual cursor overlay/ripple
  prefs = {
    ...prefs,
    showVirtualCursor: false,
    moveRealCursor: false,
    showClickRipple: false,
    humanCursorPath: false,
    cursorSpeed: 3.0,
    humanTyping: false,
  };
  overlayEvents.length = 0;
  typedChunks.length = 0;
  cursorPos = { x: 10, y: 10 };
  await motor.pointer.click({ x: 700, y: 700 });
  assert.equal(overlayEvents.length, 0, "Virtual overlay must stay hidden when disabled");
  assert.deepEqual(cursorPos, { x: 10, y: 10 }, "Real cursor should be restored when moveRealCursor is false");
  await motor.keyboard.type("Instant!");
  assert.deepEqual(typedChunks, ["Instant!"]);

  // Abort mid-typing stops immediately
  prefs = { ...prefs, humanTyping: true };
  typedChunks.length = 0;
  const abortMotor = createOmniMotor({
    driver: {
      type: async (t) => {
        typedChunks.push(t);
        if (typedChunks.length === 2) abortMotor.safety.abort("Esc pressed");
      },
      cursorPixels: () => ({ x: 0, y: 0 }),
    },
    getInteractionPrefs: () => prefs,
    wait: async () => {},
  });
  await assert.rejects(() => abortMotor.keyboard.type("abcdef"), /emergency stop/i);
  assert.deepEqual(typedChunks, ["a", "b"]);
  motor.dispose();
  abortMotor.dispose();
});

test("Ollama router disables thinking by default, retries without think on HTTP 400, keeps model warm, and never retries timeouts", async () => {
  const { createLLMRouter, toOllamaPayload } = require("../src/omnitask/motor/llm/router");

  const payload = toOllamaPayload({
    model: "qwen3.5:4b",
    jsonMode: true,
    maxTokens: 512,
    temperature: 0.2,
    messages: [{ role: "user", content: "hi" }],
  });
  assert.equal(payload.think, false);
  assert.equal(payload.keep_alive, "10m");
  assert.equal(payload.options.num_ctx, 8192);
  assert.equal(payload.options.num_predict, 512);
  assert.equal(payload.options.temperature, 0.2);

  // Backwards-compat: if an older Ollama rejects `think`, retry once without it.
  const sentBodies = [];
  const compatRouter = createLLMRouter({
    request: async (_url, init) => {
      const body = JSON.parse(init.body);
      sentBodies.push(body);
      if ("think" in body) {
        return new Response(JSON.stringify({ error: "model does not support think" }), { status: 400 });
      }
      return new Response(JSON.stringify({ message: { content: "{\"ok\":true}" } }), { status: 200 });
    },
    wait: async () => {},
  });
  const res = await compatRouter.complete({
    protocol: "ollama",
    model: "legacy-vision",
    jsonMode: true,
    messages: [{ role: "user", content: "hi" }],
  });
  assert.equal(res.text, "{\"ok\":true}");
  assert.equal(sentBodies.length, 2);
  assert.equal("think" in sentBodies[0], true);
  assert.equal("think" in sentBodies[1], false);

  // TimeoutError must not trigger extra retries.
  let timeoutCalls = 0;
  const timeoutRouter = createLLMRouter({
    request: async () => {
      timeoutCalls++;
      const err = Error("timed out");
      err.name = "TimeoutError";
      throw err;
    },
    wait: async () => {},
  });
  await assert.rejects(
    () =>
      timeoutRouter.complete({
        protocol: "ollama",
        model: "slow-model",
        timeoutMs: 1000,
        messages: [{ role: "user", content: "hi" }],
      }),
    /timed out/i,
  );
  assert.equal(timeoutCalls, 1);
});

test("apps.findInstalledShortcut matches aliases and launchApp enforces safe HTTPS URLs", async () => {
  const { findInstalledShortcut, createAppsAdapter } = require("../src/omnitask/motor/apps");
  const sample = [
    { name: "Microsoft Excel", key: "microsoft excel", path: "C:\\Excel.lnk" },
    { name: "Ulaa Browser", key: "ulaa browser", path: "C:\\Ulaa.lnk" },
    { name: "Visual Studio Code", key: "visual studio code", path: "C:\\Code.lnk" },
  ];
  assert.equal(findInstalledShortcut("excel", sample)?.name, "Microsoft Excel");
  assert.equal(findInstalledShortcut("browser", sample)?.name, "Ulaa Browser");
  assert.equal(findInstalledShortcut("vscode", sample)?.name, "Visual Studio Code");
  assert.equal(findInstalledShortcut("nonexistent_xyz", sample), null);

  // Regression: bare shortcut name like "Ulaa" must match descriptive phrases too
  const bareList = [
    { name: "Ulaa", key: "ulaa", path: "C:\\Ulaa.lnk" },
    { name: "Microsoft Excel", key: "microsoft excel", path: "C:\\Excel.lnk" },
  ];
  assert.equal(findInstalledShortcut("Ulaa browser", bareList)?.name, "Ulaa");
  assert.equal(findInstalledShortcut("Launch Ulaa browser to perform search.", bareList)?.name, "Ulaa");
  assert.equal(findInstalledShortcut("open excel spreadsheet", bareList)?.name, "Microsoft Excel");
  assert.equal(findInstalledShortcut("Slack for Desktop", [{ name: "Slack for Desktop", key: "slack for desktop", path: "C:\\Slack.lnk" }])?.name, "Slack for Desktop");

  const opened = [];
  const adapter = createAppsAdapter({ openExternal: async (uri) => opened.push(uri) });
  await adapter.launchApp("https://example.com/portal");
  assert.deepEqual(opened, ["https://example.com/portal"]);

  await assert.rejects(() => adapter.launchApp("http://insecure.example"), /not found|not allowlisted/i);
  await assert.rejects(() => adapter.launchApp("https://user:pass@example.com"), /not allowlisted/i);
  await assert.rejects(() => adapter.launchApp("javascript:alert(1)"), /not found|not allowlisted/i);

  // User folders discovery and AutoHotkey-style shortcut normalization (#e -> meta+e)
  const { getUserFolders } = require("../src/omnitask/motor/apps");
  const folders = getUserFolders();
  assert.ok(folders.desktop && folders.downloads && folders.documents);
  const { normalizeShortcut } = require("../app/commands");
  assert.equal(normalizeShortcut("#e"), "meta+e");
  assert.equal(normalizeShortcut("^l"), "ctrl+l");
  assert.equal(normalizeShortcut("!tab"), "alt+tab");
  assert.equal(normalizeShortcut("win+e"), "meta+e");
  assert.equal(normalizeShortcut("+delete"), "+delete");
});
