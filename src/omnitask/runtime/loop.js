const { setTimeout: delay } = require("node:timers/promises");
const { extractJsonObject } = require("../brain/skill-compiler");
const { requiresConfirmation } = require("./autonomy");
const { createOsUtilities } = require("./utilities");
const { verifyTransition } = require("./verifier");
const { logIncident, saveScreenshot } = require("./incident-log");

const UTILITY_TYPES = new Set([
  "clipboard_read",
  "clipboard_write",
  "fs_list",
  "fs_read_text",
  "fs_mkdir",
  "fs_write_text",
  "fs_append_text",
  "fs_move",
  "utility_exec",
]);

const MAX_BATCH_ACTIONS = 6;

const RUNTIME_SYSTEM_PROMPT = `You are OmniTask's autonomous execution brain.
Execute ANY trained job across ANY desktop app, browser, spreadsheet, terminal, or remote session using the Observe -> Think -> Act -> Verify loop on a live screen feed.
Follow the job's Living Skill Playbook, obey ALL permanent WHEN -> DO rules, and use working memory ops to track dynamic state across apps and loops.

You can interact via:
- Real desktop GUI input: click/double_click/right_click/drag/scroll (0-1000 screen coordinates), type (text), press (keyboard shortcut or single key like "meta", "meta+i", "ctrl+l", "enter", "escape").
- Window & app actions: focus_window (title substring), launch_app (OS alias like "settings", "calculator", "notes", "files", URI like "ms-settings:", or executable path like "notepad.exe").
- Optional OS file/clipboard utilities (ONLY when OS UTILITIES ALLOWED is "yes"): clipboard_read, clipboard_write, fs_list (path), fs_read_text (path), fs_mkdir (path), fs_write_text (path, text), fs_append_text (path, text), fs_move (from, to), utility_exec (program, args).
- Fast multi-action batching: when 2-6 deterministic steps do NOT require re-inspecting the screen in between (for example, click a visible input field -> type text -> press enter), return them together in "actions": [ ... ]. Stop a batch before or after launch_app/focus_window so you observe the new screen.
- When an action opens an app or navigates, verify the active window/screen updated before finishing with type "done".

Respond ONLY with valid JSON (use either "action" for one step or "actions" for up to 6 fast steps):
{
  "observation": "Concise summary of what is visible on screen right now",
  "reasoning": "Why this step or short batch advances the goal (note any permanent rules applied)",
  "expectedPostcondition": "What visual/window change should occur immediately after acting",
  "memoryOps": [
    { "op": "set"|"append"|"delete", "key": "dynamic_key", "value": any }
  ],
  "action": {
    "type": "click"|"double_click"|"right_click"|"drag"|"scroll"|"type"|"press"|"launch_app"|"focus_window"|"wait"|"clipboard_read"|"clipboard_write"|"fs_list"|"fs_read_text"|"fs_mkdir"|"fs_write_text"|"fs_append_text"|"fs_move"|"utility_exec"|"done"|"incident",
    "x": 0-1000,
    "y": 0-1000,
    "toX": 0-1000,
    "toY": 0-1000,
    "dy": number,
    "text": "text or chord or app target",
    "targetLabel": "semantic description of target",
    "path": "optional path for allowed fs_* utility",
    "from": "source path for fs_move",
    "to": "destination path for fs_move",
    "program": "optional executable for allowed utility_exec",
    "args": ["optional args"],
    "sensitive": false,
    "summary": "final summary when type is done or obstacle title when type is incident"
  },
  "actions": []
}`;

const LIVE_STREAM_SYSTEM_PROMPT = `You are OmniTask's real-time autonomous desktop execution brain watching a live screen stream.
Execute the user's trained job using tool calls, obeying the Living Skill Playbook and ALL permanent WHEN -> DO rules.
Prefer direct desktop_action calls (0-1000 normalized screen coordinates), inspect each tool response and the fresh live screen frame immediately pushed after acting, use memory_op to retain state across apps/loops, and finish with finish_job (or report_incident if genuinely blocked).`;

function normalizeDecisionActions(decision) {
  if (!decision || typeof decision !== "object") return [];
  if (Array.isArray(decision.actions) && decision.actions.length > 0) {
    return decision.actions.filter((a) => a && typeof a.type === "string" && a.type.trim()).slice(0, MAX_BATCH_ACTIONS);
  }
  if (decision.action && typeof decision.action.type === "string" && decision.action.type.trim()) {
    return [decision.action];
  }
  return [];
}

function buildLiveTools(job) {
  const tools = [
    {
      name: "desktop_action",
      description: "Execute one GUI desktop action or window action on the live screen (0-1000 coordinates).",
      parameters: {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: ["click", "double_click", "right_click", "drag", "scroll", "type", "press", "launch_app", "focus_window", "wait"],
          },
          x: { type: "number" },
          y: { type: "number" },
          toX: { type: "number" },
          toY: { type: "number" },
          dy: { type: "number" },
          text: { type: "string" },
          targetLabel: { type: "string" },
          expectedPostcondition: { type: "string" },
          reasoning: { type: "string" },
        },
        required: ["type"],
      },
    },
    {
      name: "memory_op",
      description: "Read/update working memory scratchpad for dynamic values across apps and loops.",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["set", "append", "delete"] },
          key: { type: "string" },
          value: { type: "string" },
        },
        required: ["op", "key"],
      },
    },
    {
      name: "finish_job",
      description: "Finish the job once the goal is visually verified on the live screen.",
      parameters: {
        type: "object",
        properties: { summary: { type: "string" } },
        required: ["summary"],
      },
    },
    {
      name: "report_incident",
      description: "Stop and log an incident when genuinely blocked after trying recovery.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          details: { type: "string" },
        },
        required: ["title"],
      },
    },
  ];
  if (job.allowOsUtilities) {
    tools.push({
      name: "os_utility",
      description: "Run an allowed file or clipboard utility directly without shell execution.",
      parameters: {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [...UTILITY_TYPES],
          },
          text: { type: "string" },
          path: { type: "string" },
          from: { type: "string" },
          to: { type: "string" },
          program: { type: "string" },
          args: { type: "array", items: { type: "string" } },
          reasoning: { type: "string" },
        },
        required: ["type"],
      },
    });
  }
  return tools;
}

function applyMemoryOps(memory, runId, jobId, ops) {
  if (!Array.isArray(ops)) return;
  for (const op of ops) {
    if (!op || !op.key) continue;
    if (op.op === "set") memory.memorySet(runId, jobId, op.key, op.value);
    else if (op.op === "append") memory.memoryAppend(runId, jobId, op.key, op.value);
    else if (op.op === "delete") memory.memoryDelete(runId, op.key);
  }
}

function buildStepPrompt({ job, rules, memoryEntries, history, frame, recoveryHint, autonomyMode }) {
  const controlsPreview = (frame.controls || [])
    .slice(0, 48)
    .map((c, i) => `[${i + 1}] ${c.role} "${c.name}" @ (${Math.round(c.x)}, ${Math.round(c.y)})`)
    .join("\n");

  const modeNote =
    autonomyMode === "dry_run"
      ? "AUTONOMY MODE: DRY-RUN. Do NOT expect the screen to change between steps. Simulate the next logical unsimulated playbook action, and once all playbook stages have been simulated, call action.type='done' with a concise summary of the simulated plan."
      : autonomyMode === "guide"
        ? "AUTONOMY MODE: GUIDE. Recommend the single best next visible step for the human user to perform, providing exact x/y (0-1000) coordinates if pointing at a control."
        : `AUTONOMY MODE: ${String(autonomyMode || "supervised").toUpperCase()}.`;

  return [
    modeNote,
    `JOB: ${job.name}`,
    `PLAYBOOK:\n${JSON.stringify(job.playbook, null, 2)}`,
    `PERMANENT LEARNED RULES (ALWAYS OBEY):\n${rules.map((r, i) => `${i + 1}. WHEN ${r.situation} -> DO ${r.behavior}`).join("\n") || "(none)"}`,
    `WORKING MEMORY:\n${JSON.stringify(memoryEntries, null, 2)}`,
    `RECENT STEPS:\n${history.slice(-8).map((h) => `#${h.stepIndex + 1} [${h.verifyStatus}] ${h.action?.type}: ${h.thinkReason} (${h.verifyDetail})`).join("\n") || "(first step)"}`,
    `ACTIVE WINDOW: ${frame.activeWindow?.title || "unknown"} (${frame.activeWindow?.processName || ""})`,
    `UI CONTROLS:\n${controlsPreview || "(none reported)"}`,
    recoveryHint ? `RECOVERY REQUIRED: ${recoveryHint}` : "",
    `OS UTILITIES ALLOWED: ${job.allowOsUtilities ? "yes" : "no"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function createAutonomousRuntime({
  motor,
  memory,
  screenshotsDir,
  clipboard,
  allowedRoots,
  onEvent = () => {},
  wait = delay,
} = {}) {
  const osUtils = createOsUtilities({
    clipboard,
    safety: motor?.safety,
    allowedRoots,
  });

  async function executeAction(job, action, autonomyMode, frame) {
    const type = action?.type;

    if (type === "wait") {
      await wait(Math.min(5000, Math.max(100, Number(action.ms) || 500)));
      return { ok: true, detail: "Waited." };
    }
    if (type === "click") {
      await motor.pointer.click({ x: Number(action.x), y: Number(action.y) });
      return { ok: true, detail: `Clicked ${action.targetLabel || `(${action.x}, ${action.y})`}.` };
    }
    if (type === "double_click") {
      await motor.pointer.doubleClick({ x: Number(action.x), y: Number(action.y) });
      return { ok: true, detail: `Double-clicked ${action.targetLabel || `(${action.x}, ${action.y})`}.` };
    }
    if (type === "right_click") {
      await motor.pointer.rightClick({ x: Number(action.x), y: Number(action.y) });
      return { ok: true, detail: `Right-clicked ${action.targetLabel || `(${action.x}, ${action.y})`}.` };
    }
    if (type === "drag") {
      await motor.pointer.drag(
        { x: Number(action.x), y: Number(action.y) },
        { x: Number(action.toX), y: Number(action.toY) },
      );
      return { ok: true, detail: `Dragged to (${action.toX}, ${action.toY}).` };
    }
    if (type === "scroll") {
      const point = Number.isFinite(action.x) && Number.isFinite(action.y)
        ? { x: Number(action.x), y: Number(action.y) }
        : undefined;
      await motor.pointer.scroll(Number(action.dy) || 240, point);
      return { ok: true, detail: `Scrolled ${action.dy || 240}.` };
    }
    if (type === "type") {
      await motor.keyboard.type(String(action.text || ""));
      return { ok: true, detail: `Typed ${String(action.text || "").length} character(s).` };
    }
    if (type === "press") {
      await motor.keyboard.press(String(action.text || ""));
      return { ok: true, detail: `Pressed ${action.text}.` };
    }
    if (type === "launch_app") {
      const launched = await motor.apps.launchApp(String(action.text || ""), action.args);
      return { ok: launched.launched, detail: `Launched ${launched.name}.` };
    }
    if (type === "focus_window") {
      const focused = await motor.apps.focusWindow(String(action.text || ""));
      return { ok: focused, detail: focused ? `Focused "${action.text}".` : `Window "${action.text}" not found.` };
    }
    if (["clipboard_read", "clipboard_write", "fs_list", "fs_read_text", "fs_mkdir", "fs_write_text", "fs_append_text", "fs_move", "utility_exec"].includes(type)) {
      const res = await osUtils.runUtility(job, action, { autonomyMode });
      return { ok: res.ok, detail: JSON.stringify(res.result).slice(0, 400), utilityResult: res.result };
    }

    return { ok: false, detail: `Unsupported action type: ${type || "unknown"} (window: ${frame?.activeWindow?.title || "unknown"}).` };
  }

  async function waitAfterGuiActions({ actions, beforeFrame, signal }) {
    const hasLaunchOrFocus = actions.some(
      (a) => a.type === "launch_app" || a.type === "focus_window",
    );
    const hasClickOrKey = actions.some((a) =>
      ["click", "double_click", "right_click", "drag", "press"].includes(a.type),
    );
    const maxWaitMs = hasLaunchOrFocus ? 1800 : hasClickOrKey ? 750 : 420;

    if (
      typeof motor.waitForFrameChange === "function" &&
      (beforeFrame?.captureMode === "dxgi-stream" ||
        beforeFrame?.captureMode === "capturer-fallback" ||
        motor.liveScreen?.isActive?.())
    ) {
      return motor.waitForFrameChange(beforeFrame, {
        maxWaitMs,
        pollMs: 55,
        settleMs: hasLaunchOrFocus ? 180 : 100,
        includeControls: true,
        signal,
      });
    }

    // Fallback for lightweight mocks without waitForFrameChange.
    const t0 = Date.now();
    await wait(hasLaunchOrFocus ? 250 : hasClickOrKey ? 120 : 80);
    const frame = await motor.captureScreen({ includeControls: true });
    return { frame, changed: true, waitedMs: Date.now() - t0 };
  }

  async function runLiveStreamJob({
    job,
    run,
    rules,
    autonomyMode,
    llmConfig,
    maxSteps,
    recordTrace,
    runStartMs,
    history,
    trace,
  }) {
    let unsubscribeFrames = null;
    let session = null;
    let finishPayload = null;
    let streamError = null;
    let stepIndex = 0;
    let wakeResolve = null;
    const toolQueue = [];

    const wake = () => {
      if (wakeResolve) {
        const fn = wakeResolve;
        wakeResolve = null;
        fn();
      }
    };
    const waitForNextBatch = (timeoutMs = 30000) =>
      new Promise((resolve) => {
        if (toolQueue.length || finishPayload || streamError || motor.safety.isAborted()) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          wakeResolve = null;
          resolve();
        }, timeoutMs);
        timer.unref?.();
        wakeResolve = () => {
          clearTimeout(timer);
          resolve();
        };
      });

    const onAbort = () => wake();
    motor.safety.getSignal()?.addEventListener("abort", onAbort, { once: true });

    try {
      recordTrace("Starting live screen stream");
      if (motor.liveScreen?.start) {
        const info = await motor.liveScreen.start({ maxWidth: 1280, fps: 15 });
        recordTrace(
          info?.ok
            ? `Live stream ready (${info.mode} · init ${info.initMs}ms)`
            : `Capture mode: ${info?.mode || "fallback"}`,
        );
      }

      const initialFrame = await motor.captureScreen({ includeControls: true });
      recordTrace(
        `Connecting live WebSocket`,
        `${llmConfig.protocol} / ${llmConfig.model}`,
      );

      let latestText = "";
      session = motor.llm.openLiveStream({
        ...llmConfig,
        wsUrl: llmConfig.baseUrl,
        systemInstruction: LIVE_STREAM_SYSTEM_PROMPT,
        tools: buildLiveTools(job),
        signal: motor.safety.getSignal(),
        onText: (chunk) => {
          latestText += chunk;
        },
        onTurnComplete: () => {
          if (latestText.trim()) {
            recordTrace("Model note", latestText.trim().slice(0, 180));
            latestText = "";
          }
        },
        onToolCall: (calls) => {
          toolQueue.push(calls);
          wake();
        },
        onError: (err) => {
          streamError = err;
          wake();
        },
        onClose: ({ wasOpen, reason }) => {
          if (!finishPayload && wasOpen && !motor.safety.isAborted() && !streamError) {
            streamError = Error(`Live WebSocket closed unexpectedly${reason ? `: ${reason}` : "."}`);
          }
          wake();
        },
      });

      const conn = await session.connect({ timeoutMs: 12000 });
      recordTrace(`Live WebSocket connected in ${conn.connectMs}ms`, conn.model);

      if (motor.liveScreen?.subscribeFrames) {
        unsubscribeFrames = await motor.liveScreen.subscribeFrames(
          (f) => {
            if (session?.isOpen() && f?.image) session.sendFrame(f.image);
          },
          { intervalMs: 900, quality: 0.68 },
        );
      }

      const introPrompt = [
        `AUTONOMY MODE: ${autonomyMode.toUpperCase()}`,
        `JOB: ${job.name}`,
        `PLAYBOOK:\n${JSON.stringify(job.playbook, null, 2)}`,
        `PERMANENT LEARNED RULES:\n${rules.map((r, i) => `${i + 1}. WHEN ${r.situation} -> DO ${r.behavior}`).join("\n") || "(none)"}`,
        `WORKING MEMORY:\n${JSON.stringify(memory.memorySnapshot(run.id), null, 2)}`,
        `ACTIVE WINDOW: ${initialFrame.activeWindow?.title || "unknown"}`,
        `OS UTILITIES ALLOWED: ${job.allowOsUtilities ? "yes" : "no"}`,
        "Execute the job step by step using the provided tools while watching the live screen stream.",
      ].join("\n\n");

      session.sendText(introPrompt, { turnComplete: true, imageDataUrl: initialFrame.image });

      while (!finishPayload && !streamError && !motor.safety.isAborted() && stepIndex < maxSteps) {
        await waitForNextBatch(35000);
        if (motor.safety.isAborted() || streamError || finishPayload) break;
        if (!toolQueue.length) {
          throw Error("Timed out waiting for next action from live WebSocket model.");
        }

        const calls = toolQueue.shift();
        const responses = [];
        for (const call of calls) {
          if (motor.safety.isAborted()) break;
          const startedAt = Date.now();
          const args = call.arguments || {};

          if (call.name === "memory_op") {
            applyMemoryOps(memory, run.id, job.id, [args]);
            responses.push({
              id: call.id,
              name: call.name,
              response: { ok: true, memory: memory.memorySnapshot(run.id) },
            });
            continue;
          }

          if (call.name === "finish_job") {
            const summary = args.summary || "Job completed successfully.";
            const step = memory.addRunStep(run.id, {
              stepIndex,
              observeSummary: "Live stream verified",
              thinkReason: summary,
              action: { type: "done", summary },
              expectedPostcondition: "",
              verifyStatus: "verified",
              verifyDetail: summary,
              memorySnapshot: memory.memorySnapshot(run.id),
              durationMs: Date.now() - startedAt,
            });
            history.push(step);
            stepIndex++;
            recordTrace("Completed", summary);
            finishPayload = { status: "completed", summary };
            responses.push({ id: call.id, name: call.name, response: { ok: true } });
            break;
          }

          if (call.name === "report_incident") {
            const title = args.title || "Obstacle reported during live stream";
            const snap = await motor.captureScreen({ includeControls: false });
            const incident = logIncident({
              memory,
              screenshotsDir,
              runId: run.id,
              jobId: job.id,
              stepIndex,
              title,
              context: { details: args.details, memory: memory.memorySnapshot(run.id) },
              screenshotDataUrl: snap.image,
            });
            finishPayload = { status: "failed", summary: `Incident logged: ${incident.title}`, incident };
            responses.push({ id: call.id, name: call.name, response: { ok: true } });
            break;
          }

          if (call.name === "desktop_action" || call.name === "os_utility") {
            const action = { ...args };
            const isUtility = UTILITY_TYPES.has(action.type);
            if (requiresConfirmation(autonomyMode, action, action.reasoning || "")) {
              const beforeImg = motor.liveScreen?.latestFrame?.()?.image || "";
              const approved = await motor.safety.requestConfirmation({
                kind: action.type === "utility_exec" ? "utility" : "custom",
                title: `Approve ${action.type}: ${action.targetLabel || action.text || action.to || action.path || ""}`.trim(),
                details: action.reasoning || "",
                previewImage: beforeImg,
                riskLevel: "high",
                signal: motor.safety.getSignal(),
              });
              if (!approved) {
                finishPayload = { status: "stopped", summary: "User declined action confirmation." };
                responses.push({ id: call.id, name: call.name, response: { ok: false, error: "User denied" } });
                break;
              }
            }

            const beforeFrame = await motor.captureScreen({ includeControls: false });
            await motor.liveScreen?.markBaseline?.();
            recordTrace(`Step ${stepIndex + 1} · ${action.type}`, action.reasoning || action.targetLabel || "");
            const execRes = await executeAction(job, action, autonomyMode, beforeFrame);
            if (execRes.utilityResult !== undefined) {
              memory.memorySet(run.id, job.id, "_last_utility_result", execRes.utilityResult);
            }

            let afterFrame = beforeFrame;
            let waitedMs = 0;
            let changed = true;
            if (!isUtility) {
              const waitRes = await waitAfterGuiActions({
                actions: [action],
                beforeFrame,
                signal: motor.safety.getSignal(),
              });
              afterFrame = waitRes.frame;
              waitedMs = waitRes.waitedMs;
              changed = waitRes.changed;
              if (session.isOpen() && afterFrame.image) session.sendFrame(afterFrame.image);
            }

            const verifyStatus = execRes.ok ? (changed || isUtility ? "verified" : "failed") : "failed";
            const verifyDetail = !execRes.ok
              ? execRes.detail
              : isUtility
                ? execRes.detail
                : changed
                  ? `Screen updated in ${waitedMs}ms (${afterFrame.activeWindow?.title || "Desktop"})`
                  : `No pixel/window change within ${waitedMs}ms`;

            const step = memory.addRunStep(run.id, {
              stepIndex,
              observeSummary: `${beforeFrame.captureMode || "live"} · ${beforeFrame.captureMs ?? 0}ms`,
              thinkReason: action.reasoning || "",
              action,
              expectedPostcondition: action.expectedPostcondition || "",
              verifyStatus,
              verifyDetail,
              memorySnapshot: memory.memorySnapshot(run.id),
              durationMs: Date.now() - startedAt,
            });
            history.push(step);
            stepIndex++;
            recordTrace(`Step ${stepIndex} · ${verifyStatus}`, verifyDetail);
            onEvent({ type: "step_completed", run, step });

            responses.push({
              id: call.id,
              name: call.name,
              response: {
                ok: execRes.ok,
                detail: verifyDetail,
                changed,
                waitedMs,
                activeWindow: afterFrame.activeWindow?.title || "",
                memory: memory.memorySnapshot(run.id),
                ...(execRes.utilityResult !== undefined ? { result: execRes.utilityResult } : {}),
              },
            });
          } else {
            responses.push({ id: call.id, name: call.name, response: { ok: false, error: `Unknown tool: ${call.name}` } });
          }
        }

        if (responses.length && session.isOpen()) {
          session.sendToolResponses(responses);
        }
      }

      if (streamError) throw streamError;
      if (motor.safety.isAborted()) {
        const stopped = memory.updateRun(run.id, {
          status: "stopped",
          summary: motor.safety.getAbortReason() || "Stopped by user (Esc).",
        });
        memory.addMessage(job.id, {
          role: "assistant",
          kind: "execution_event",
          content: stopped.summary,
          metadata: { runId: run.id, status: "stopped", durationMs: Date.now() - runStartMs, trace },
        });
        onEvent({ type: "run_finished", run: stopped, job });
        return { run: stopped, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
      }

      if (finishPayload?.status === "completed") {
        const doneRun = memory.updateRun(run.id, { status: "completed", summary: finishPayload.summary });
        memory.addMessage(job.id, {
          role: "assistant",
          kind: "execution_event",
          content: doneRun.summary,
          metadata: { runId: run.id, status: "completed", steps: history.length, durationMs: Date.now() - runStartMs, trace },
        });
        onEvent({ type: "run_finished", run: doneRun, job });
        return { run: doneRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
      }

      if (finishPayload?.status === "stopped") {
        const stopped = memory.updateRun(run.id, { status: "stopped", summary: finishPayload.summary });
        memory.addMessage(job.id, {
          role: "assistant",
          kind: "execution_event",
          content: stopped.summary,
          metadata: { runId: run.id, status: "stopped", durationMs: Date.now() - runStartMs, trace },
        });
        onEvent({ type: "run_finished", run: stopped, job });
        return { run: stopped, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
      }

      if (finishPayload?.status === "failed") {
        const failed = memory.updateRun(run.id, {
          status: "failed",
          summary: finishPayload.summary,
          errorMessage: finishPayload.summary,
        });
        onEvent({ type: "run_finished", run: failed, job, incident: finishPayload.incident });
        return { run: failed, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
      }

      const incident = logIncident({
        memory,
        screenshotsDir,
        runId: run.id,
        jobId: job.id,
        stepIndex,
        title: `Reached maximum step budget (${maxSteps}) during live stream run.`,
        context: { memory: memory.memorySnapshot(run.id), trace },
      });
      const failed = memory.updateRun(run.id, {
        status: "failed",
        summary: incident.title,
        errorMessage: incident.title,
      });
      onEvent({ type: "run_finished", run: failed, job, incident });
      return { run: failed, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
    } finally {
      motor.safety.getSignal()?.removeEventListener("abort", onAbort);
      unsubscribeFrames?.();
      session?.close("run finished");
    }
  }

  async function runJob({
    jobId,
    triggerSource = "manual",
    autonomyModeOverride,
    llmConfig,
    maxRetriesPerStep = 2,
    externalRunId,
    abortSignal,
    seedMemory,
  } = {}) {
    const job = memory.getJob(jobId);
    if (!job) throw Error(`Job not found: ${jobId}`);

    const autonomyMode = autonomyModeOverride || job.autonomyMode || "supervised";
    const run = externalRunId
      ? memory.getRun(externalRunId)
      : memory.createRun(jobId, { triggerSource, autonomyMode, status: "running" });

    if (seedMemory && typeof seedMemory === "object") {
      for (const [k, v] of Object.entries(seedMemory)) {
        memory.memorySet(run.id, jobId, k, v);
      }
    }

    const rules = memory.listRules(jobId);
    const history = [];
    const trace = [];
    const runStartMs = Date.now();
    const recordTrace = (label, detail = "") => {
      const entry = {
        atMs: Date.now() - runStartMs,
        label: String(label || ""),
        detail: String(detail || ""),
      };
      trace.push(entry);
      onEvent({ type: "status", runId: run.id, message: entry.label, entry });
    };
    const maxSteps = Math.max(1, job.maxSteps || 25);
    let recoveryHint = "";
    let failedAttempts = 0;

    let preserveGuideOverlay = false;
    motor.safety.resetAbort();
    motor.pointer.clearMarks();
    const stopListener = () => motor.safety.abort("Cancelled by scheduler/watchdog");
    if (abortSignal) {
      if (abortSignal.aborted) stopListener();
      else abortSignal.addEventListener("abort", stopListener, { once: true });
    }

    motor.safety.armEscape((reason) => {
      recordTrace("Stopped", reason);
      onEvent({ type: "interrupt", runId: run.id, jobId, reason });
    });

    onEvent({ type: "run_started", run, job });

    try {
      if (
        llmConfig?.protocol === "live_websocket" &&
        (autonomyMode === "supervised" || autonomyMode === "autonomous") &&
        !llmConfig.overrideComplete &&
        typeof motor.llm.openLiveStream === "function"
      ) {
        return await runLiveStreamJob({
          job,
          run,
          rules,
          autonomyMode,
          llmConfig,
          maxSteps,
          recordTrace,
          runStartMs,
          history,
          trace,
        });
      }

      if (motor.liveScreen?.start && autonomyMode !== "dry_run") {
        const streamInfo = await motor.liveScreen.start({ maxWidth: 1280, fps: 15 });
        if (streamInfo?.ok) {
          recordTrace(`Live screen ready (${streamInfo.mode} · ${streamInfo.initMs}ms)`);
        }
      }

      for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
        if (motor.safety.isAborted()) {
          recordTrace("Stopped by user", motor.safety.getAbortReason() || "Esc pressed");
          const stopped = memory.updateRun(run.id, {
            status: "stopped",
            summary: motor.safety.getAbortReason() || "Stopped by user (Esc).",
          });
          memory.addMessage(jobId, {
            role: "assistant",
            kind: "execution_event",
            content: stopped.summary,
            metadata: { runId: run.id, status: "stopped", durationMs: Date.now() - runStartMs, trace },
          });
          onEvent({ type: "run_finished", run: stopped, job });
          return { run: stopped, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
        }

        const startedAt = Date.now();
        // 1. OBSERVE
        recordTrace(`Step ${stepIndex + 1} · Observing live screen`);
        const beforeFrame = await motor.captureScreen({
          includeControls: true,
          includeBadges: autonomyMode === "guide",
        });
        recordTrace(
          `Step ${stepIndex + 1} · Frame ${beforeFrame.captureMode || "live"} · ${beforeFrame.captureMs ?? 0}ms`,
          `Active window: ${beforeFrame.activeWindow?.title || "Desktop"} · ${beforeFrame.controls?.length || 0} control(s)`,
        );

        const memEntries = memory.memorySnapshot(run.id);

        // 2. THINK
        recordTrace(
          `Step ${stepIndex + 1} · Thinking`,
          llmConfig?.model ? `${llmConfig.protocol} / ${llmConfig.model}` : "Local simulation",
        );
        let decision = null;
        if (!llmConfig?.protocol || !llmConfig?.model) {
          if (autonomyMode === "dry_run") {
            decision = {
              observation: `Active window: ${beforeFrame.activeWindow?.title || "Desktop"}.`,
              reasoning: "Dry-run plan simulation (no model endpoint configured; stepping through playbook stages).",
              expectedPostcondition: job.playbook?.stages?.[stepIndex]?.verifyCondition || "Complete",
              memoryOps: [],
              action: job.playbook?.stages?.[stepIndex]
                ? { type: "wait", targetLabel: job.playbook.stages[stepIndex].title, summary: job.playbook.stages[stepIndex].guidance }
                : { type: "done", summary: `Dry-run completed ${job.playbook?.stages?.length || 0} playbook stage(s).` },
            };
          } else if (autonomyMode === "guide") {
            const firstStage = job.playbook?.stages?.[0];
            decision = {
              observation: `Active window: ${beforeFrame.activeWindow?.title || "Desktop"}.`,
              reasoning: firstStage
                ? `Next playbook stage: ${firstStage.title} — ${firstStage.guidance}`
                : "No model or playbook stages configured yet. Teach this job or connect a model in Settings.",
              expectedPostcondition: firstStage?.verifyCondition || "",
              action: { type: "wait", targetLabel: firstStage?.title || "Teach job first" },
            };
          } else {
            throw Error("Configure a local or cloud model endpoint in Settings before running this job.");
          }
        } else {
          const userContent = [
            {
              type: "text",
              text: buildStepPrompt({
                job,
                rules,
                memoryEntries: memEntries,
                history,
                frame: beforeFrame,
                recoveryHint,
                autonomyMode,
              }),
            },
          ];
          if (beforeFrame.image) {
            userContent.push({ type: "image_url", image_url: { url: beforeFrame.image } });
          }
          const llmRes = await llmConfig.overrideComplete
            ? await llmConfig.overrideComplete({
                job,
                rules,
                memoryEntries: memEntries,
                history,
                frame: beforeFrame,
                recoveryHint,
                stepIndex,
              })
            : await motor.llm.complete({
                ...llmConfig,
                jsonMode: true,
                signal: motor.safety.getSignal(),
                onRetry: ({ attempt, maxRetries, status, waitMs, detail }) => {
                  recordTrace(
                    `Endpoint busy${status ? ` (HTTP ${status})` : ""}, retrying (${attempt}/${maxRetries}) in ${Math.round(waitMs / 1000)}s`,
                    detail || "",
                  );
                },
                messages: [
                  { role: "system", content: RUNTIME_SYSTEM_PROMPT },
                  { role: "user", content: userContent },
                ],
              });

          decision =
            typeof llmRes === "object" && (llmRes?.action || Array.isArray(llmRes?.actions))
              ? llmRes
              : extractJsonObject(llmRes?.text || "");
        }

        const plannedActions = normalizeDecisionActions(decision);
        if (!decision || plannedActions.length === 0) {
          const incident = logIncident({
            memory,
            screenshotsDir,
            runId: run.id,
            jobId,
            stepIndex,
            title: "Model returned invalid or unparseable action",
            context: { recoveryHint },
            screenshotDataUrl: beforeFrame.image,
          });
          const failed = memory.updateRun(run.id, {
            status: "failed",
            summary: "Stopped due to invalid decision payload.",
            errorMessage: incident.title,
          });
          onEvent({ type: "run_finished", run: failed, job, incident });
          return { run: failed, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
        }

        applyMemoryOps(memory, run.id, jobId, decision.memoryOps);
        const postMem = memory.memorySnapshot(run.id);
        const action = plannedActions[0];
        recordTrace(
          plannedActions.length > 1
            ? `Step ${stepIndex + 1} · Decision: batch(${plannedActions.map((a) => a.type).join(" → ")})`
            : `Step ${stepIndex + 1} · Decision: ${action.type}`,
          decision.reasoning || decision.observation || "",
        );

        // Terminal actions
        if (action.type === "done") {
          const step = memory.addRunStep(run.id, {
            stepIndex,
            observeSummary: decision.observation || "",
            thinkReason: decision.reasoning || "",
            action,
            expectedPostcondition: decision.expectedPostcondition || "",
            verifyStatus: autonomyMode === "dry_run" ? "simulated" : "verified",
            verifyDetail: action.summary || "Job goal achieved.",
            memorySnapshot: postMem,
            durationMs: Date.now() - startedAt,
          });
          history.push(step);
          recordTrace("Completed", action.summary || "Job goal achieved.");
          const doneRun = memory.updateRun(run.id, {
            status: "completed",
            summary: action.summary || "Job completed successfully.",
          });
          memory.addMessage(jobId, {
            role: "assistant",
            kind: "execution_event",
            content: doneRun.summary,
            metadata: {
              runId: run.id,
              status: "completed",
              steps: history.length,
              durationMs: Date.now() - runStartMs,
              trace,
            },
          });
          onEvent({ type: "step_completed", run: doneRun, step });
          onEvent({ type: "run_finished", run: doneRun, job });
          return { run: doneRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
        }

        if (action.type === "incident") {
          const incident = logIncident({
            memory,
            screenshotsDir,
            runId: run.id,
            jobId,
            stepIndex,
            title: action.summary || decision.reasoning || "Job reported an obstacle",
            context: { observation: decision.observation, action, memory: postMem },
            screenshotDataUrl: beforeFrame.image,
          });
          const failedRun = memory.updateRun(run.id, {
            status: "failed",
            summary: `Incident logged: ${incident.title}`,
            errorMessage: incident.title,
          });
          onEvent({ type: "run_finished", run: failedRun, job, incident });
          return { run: failedRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
        }

        // 3. ACT (respecting Autonomy Mode)
        let verifyStatus = "verified";
        let verifyDetail = "";
        let screenshotPath = null;

        if (autonomyMode === "guide") {
          const label = action.targetLabel || decision.reasoning || action.type;
          if (Number.isFinite(action.x) && Number.isFinite(action.y)) {
            motor.pointer.highlight({
              action: "box",
              x: Number(action.x),
              y: Number(action.y),
              w: 64,
              h: 44,
              text: label,
            });
            preserveGuideOverlay = true;
          }
          verifyStatus = "guided";
          verifyDetail = `Highlighted recommended step: ${label}`;
          const step = memory.addRunStep(run.id, {
            stepIndex,
            observeSummary: decision.observation || "",
            thinkReason: decision.reasoning || "",
            action,
            expectedPostcondition: decision.expectedPostcondition || "",
            verifyStatus,
            verifyDetail,
            memorySnapshot: postMem,
            durationMs: Date.now() - startedAt,
          });
          history.push(step);
          recordTrace("Guide ready", label);
          const guidedRun = memory.updateRun(run.id, {
            status: "completed",
            summary: `Guide: ${label}`,
          });
          memory.addMessage(jobId, {
            role: "assistant",
            kind: "execution_event",
            content: `Next recommended step: ${label}${decision.reasoning ? `\n${decision.reasoning}` : ""}`,
            metadata: {
              runId: run.id,
              status: "completed",
              steps: history.length,
              durationMs: Date.now() - runStartMs,
              trace,
            },
          });
          onEvent({ type: "step_completed", run: guidedRun, step });
          onEvent({ type: "run_finished", run: guidedRun, job });
          return { run: guidedRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
        } else if (autonomyMode === "dry_run") {
          verifyStatus = "simulated";
          verifyDetail = `Simulated ${action.type}${action.targetLabel ? ` (${action.targetLabel})` : ""} without touching OS.`;
          // Prevent infinite dry-run loops if a model keeps proposing steps past playbook length + 3.
          const cap = Math.max(3, (job.playbook?.stages?.length || 1) + 2);
          if (stepIndex + 1 >= cap) {
            const step = memory.addRunStep(run.id, {
              stepIndex,
              observeSummary: decision.observation || "",
              thinkReason: decision.reasoning || "",
              action,
              expectedPostcondition: decision.expectedPostcondition || "",
              verifyStatus,
              verifyDetail,
              memorySnapshot: postMem,
              durationMs: Date.now() - startedAt,
            });
            history.push(step);
            const dryDone = memory.updateRun(run.id, {
              status: "completed",
              summary: `Dry-run simulated ${history.length} step(s) without touching the OS.`,
            });
            memory.addMessage(jobId, {
              role: "assistant",
              kind: "execution_event",
              content: dryDone.summary,
              metadata: {
                runId: run.id,
                status: "completed",
                steps: history.length,
                durationMs: Date.now() - runStartMs,
                trace,
              },
            });
            onEvent({ type: "step_completed", run: dryDone, step });
            onEvent({ type: "run_finished", run: dryDone, job });
            return { run: dryDone, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
          }
        } else {
          // Execute single action or short deterministic batch (e.g. click -> type -> enter).
          const nonTerminalActions = plannedActions.filter(
            (a) => a.type !== "done" && a.type !== "incident",
          );
          const trailingTerminal =
            plannedActions.length > 1 &&
            ["done", "incident"].includes(plannedActions[plannedActions.length - 1].type)
              ? plannedActions[plannedActions.length - 1]
              : null;

          await motor.liveScreen?.markBaseline?.();
          const executedActions = [];
          let lastExecRes = { ok: true, detail: "No action executed." };
          const beforeWinTitle = beforeFrame.activeWindow?.title || "";

          for (let bi = 0; bi < nonTerminalActions.length; bi++) {
            if (motor.safety.isAborted()) {
              recordTrace("Stopped by user", motor.safety.getAbortReason() || "Esc pressed");
              const stopped = memory.updateRun(run.id, {
                status: "stopped",
                summary: motor.safety.getAbortReason() || "Stopped by user (Esc).",
              });
              memory.addMessage(jobId, {
                role: "assistant",
                kind: "execution_event",
                content: stopped.summary,
                metadata: { runId: run.id, status: "stopped", durationMs: Date.now() - runStartMs, trace },
              });
              onEvent({ type: "run_finished", run: stopped, job });
              return { run: stopped, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
            }

            const batchAct = nonTerminalActions[bi];
            if (requiresConfirmation(autonomyMode, batchAct, decision.reasoning)) {
              const approved = await motor.safety.requestConfirmation({
                kind: batchAct.type === "utility_exec" ? "utility" : "custom",
                title: `Approve ${batchAct.type}: ${batchAct.targetLabel || batchAct.text || batchAct.to || batchAct.path || ""}`.trim(),
                details: decision.reasoning,
                previewImage: beforeFrame.image,
                riskLevel: "high",
                signal: motor.safety.getSignal(),
              });
              if (!approved) {
                recordTrace("Cancelled", "Action denied by user confirmation.");
                const stopped = memory.updateRun(run.id, {
                  status: "stopped",
                  summary: "User declined action confirmation.",
                });
                memory.addMessage(jobId, {
                  role: "assistant",
                  kind: "execution_event",
                  content: "Stopped — you declined the action confirmation prompt.",
                  metadata: { runId: run.id, status: "stopped", durationMs: Date.now() - runStartMs, trace },
                });
                onEvent({ type: "run_finished", run: stopped, job });
                return { run: stopped, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
              }
            }

            lastExecRes = await executeAction(job, batchAct, autonomyMode, beforeFrame);
            executedActions.push(batchAct);
            if (lastExecRes.utilityResult !== undefined) {
              memory.memorySet(run.id, jobId, "_last_utility_result", lastExecRes.utilityResult);
            }
            if (!lastExecRes.ok) break;

            const hasMore = bi + 1 < nonTerminalActions.length;
            if (hasMore && !UTILITY_TYPES.has(batchAct.type)) {
              if (batchAct.type === "launch_app" || batchAct.type === "focus_window") {
                recordTrace(`Batch paused after ${batchAct.type}`, "Re-observing newly focused window");
                break;
              }
              await wait(80);
              const nextAct = nonTerminalActions[bi + 1];
              if (
                beforeWinTitle &&
                ["click", "double_click", "right_click", "drag"].includes(nextAct.type) &&
                motor.apps?.getActiveWindow
              ) {
                const curWin = await motor.apps.getActiveWindow().catch(() => null);
                if (curWin?.title && curWin.title !== beforeWinTitle) {
                  recordTrace(
                    `Batch paused (${bi + 1}/${nonTerminalActions.length})`,
                    `Active window changed to "${curWin.title}"`,
                  );
                  break;
                }
              }
            }
          }

          const guiActions = executedActions.filter((a) => !UTILITY_TYPES.has(a.type));
          const allUtilities = executedActions.length > 0 && guiActions.length === 0;
          let afterFrame = beforeFrame;
          let waitedMs = 0;

          if (!allUtilities && guiActions.length > 0) {
            const waitRes = await waitAfterGuiActions({
              actions: guiActions,
              beforeFrame,
              signal: motor.safety.getSignal(),
            });
            afterFrame = waitRes.frame;
            waitedMs = waitRes.waitedMs;
          }

          // 4. VERIFY & SELF-HEAL
          const check = !lastExecRes.ok
            ? { ok: false, status: "failed", detail: lastExecRes.detail }
            : allUtilities
              ? { ok: true, status: "verified", detail: lastExecRes.detail }
              : verifyTransition({
                  action: executedActions[executedActions.length - 1] || action,
                  beforeFrame,
                  afterFrame,
                  motor,
                  expectedPostcondition: decision.expectedPostcondition,
                });

          if (check.ok) {
            verifyStatus = failedAttempts > 0 ? "recovered" : "verified";
            const batchNote =
              executedActions.length > 1
                ? ` [batch ${executedActions.length}/${nonTerminalActions.length}${waitedMs ? ` · ${waitedMs}ms` : ""}]`
                : waitedMs
                  ? ` [${waitedMs}ms]`
                  : "";
            verifyDetail = `${check.detail}${batchNote}`;
            failedAttempts = 0;
            recoveryHint = "";

            if (trailingTerminal?.type === "done" && executedActions.length === nonTerminalActions.length) {
              const step = memory.addRunStep(run.id, {
                stepIndex,
                observeSummary: decision.observation || "",
                thinkReason: decision.reasoning || "",
                action: executedActions.length > 1 ? { type: "batch", actions: executedActions } : action,
                expectedPostcondition: decision.expectedPostcondition || "",
                verifyStatus,
                verifyDetail,
                memorySnapshot: memory.memorySnapshot(run.id),
                durationMs: Date.now() - startedAt,
              });
              history.push(step);
              recordTrace("Completed", trailingTerminal.summary || "Job goal achieved.");
              const doneRun = memory.updateRun(run.id, {
                status: "completed",
                summary: trailingTerminal.summary || "Job completed successfully.",
              });
              memory.addMessage(jobId, {
                role: "assistant",
                kind: "execution_event",
                content: doneRun.summary,
                metadata: {
                  runId: run.id,
                  status: "completed",
                  steps: history.length,
                  durationMs: Date.now() - runStartMs,
                  trace,
                },
              });
              onEvent({ type: "step_completed", run: doneRun, step });
              onEvent({ type: "run_finished", run: doneRun, job });
              return { run: doneRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
            }
          } else {
            failedAttempts++;
            verifyStatus = "failed";
            verifyDetail = check.detail;
            screenshotPath = saveScreenshot(screenshotsDir, run.id, stepIndex, afterFrame.image);
            recoveryHint =
              `Previous step (${action.type}) did not produce the expected transition: ${check.detail}. ` +
              `Attempt ${failedAttempts}/${maxRetriesPerStep}. Inspect the screen for loading states, popups, or shifted focus and adapt.`;

            if (failedAttempts > maxRetriesPerStep) {
              const step = memory.addRunStep(run.id, {
                stepIndex,
                observeSummary: decision.observation || "",
                thinkReason: decision.reasoning || "",
                action,
                expectedPostcondition: decision.expectedPostcondition || "",
                verifyStatus,
                verifyDetail,
                screenshotPath,
                memorySnapshot: memory.memorySnapshot(run.id),
                durationMs: Date.now() - startedAt,
              });
              history.push(step);
              onEvent({ type: "step_completed", run, step });

              const incident = logIncident({
                memory,
                screenshotsDir,
                runId: run.id,
                jobId,
                stepIndex,
                title: `Unresolved obstacle after ${maxRetriesPerStep} recovery attempt(s): ${verifyDetail}`,
                context: {
                  observation: decision.observation,
                  lastAction: action,
                  errorPolicy: job.playbook?.errorPolicy,
                  memory: memory.memorySnapshot(run.id),
                },
                screenshotDataUrl: afterFrame.image,
              });
              const failedRun = memory.updateRun(run.id, {
                status: "failed",
                summary: `Paused with incident: ${incident.title}`,
                errorMessage: incident.title,
              });
              onEvent({ type: "run_finished", run: failedRun, job, incident });
              return { run: failedRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
            }
          }
        }

        const step = memory.addRunStep(run.id, {
          stepIndex,
          observeSummary: decision.observation || "",
          thinkReason: decision.reasoning || "",
          action: plannedActions.length > 1 ? { type: "batch", actions: plannedActions } : action,
          expectedPostcondition: decision.expectedPostcondition || "",
          verifyStatus,
          verifyDetail,
          screenshotPath,
          memorySnapshot: memory.memorySnapshot(run.id),
          durationMs: Date.now() - startedAt,
        });
        history.push(step);
        recordTrace(`Step ${stepIndex + 1} · ${verifyStatus}`, verifyDetail);
        onEvent({ type: "step_completed", run, step });
      }

      const incident = logIncident({
        memory,
        screenshotsDir,
        runId: run.id,
        jobId,
        stepIndex: maxSteps,
        title: `Reached maximum step budget (${maxSteps}) before completion.`,
        context: { memory: memory.memorySnapshot(run.id), trace },
      });
      const failedRun = memory.updateRun(run.id, {
        status: "failed",
        summary: incident.title,
        errorMessage: incident.title,
      });
      onEvent({ type: "run_finished", run: failedRun, job, incident });
      return { run: failedRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
    } catch (error) {
      const status = motor.safety.isAborted() ? "stopped" : "failed";
      recordTrace(status === "stopped" ? "Stopped" : "Error", error.message);
      const updated = memory.updateRun(run.id, {
        status,
        summary: error.message,
        errorMessage: status === "failed" ? error.message : null,
      });
      if (status === "failed") {
        logIncident({
          memory,
          screenshotsDir,
          runId: run.id,
          jobId,
          stepIndex: history.length,
          title: error.message,
          context: { memory: memory.memorySnapshot(run.id), trace },
        });
      }
      memory.addMessage(jobId, {
        role: "assistant",
        kind: "execution_event",
        content: error.message,
        metadata: { runId: run.id, status, durationMs: Date.now() - runStartMs, trace },
      });
      onEvent({ type: "run_finished", run: updated, job });
      return { run: updated, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
    } finally {
      if (abortSignal) abortSignal.removeEventListener("abort", stopListener);
      if (!preserveGuideOverlay) {
        motor.pointer.clearMarks();
      } else {
        // Leave Guide highlight visible so the user can actually see it.
        const clearTimer = setTimeout(() => motor.pointer.clearMarks(), 10_000);
        clearTimer.unref?.();
      }
      motor.safety.disarmEscape();
    }
  }

  return { runJob };
}

module.exports = {
  createAutonomousRuntime,
  RUNTIME_SYSTEM_PROMPT,
  normalizeDecisionActions,
};
