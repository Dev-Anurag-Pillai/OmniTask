const { setTimeout: delay } = require("node:timers/promises");
const { requiresConfirmation } = require("./autonomy");
const { logIncident } = require("./incident-log");
const { searchKnowledge, formatKnowledgeForPrompt } = require("../brain/knowledge");
const { formatUserFoldersLine } = require("../motor/apps");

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

const SKILL_TOOL_NAMES = new Set([
  "skill_list",
  "skill_create_and_run",
  "skill_run",
  "skill_install_pkg",
]);

const NON_GUI_TOOL_TYPES = new Set([
  ...UTILITY_TYPES,
  ...SKILL_TOOL_NAMES,
  "web_search",
  "consult_reasoner",
]);

const LIVE_LOOP_SYSTEM_PROMPT = `You are OmniTask's real-time autonomous desktop AI watching a live screen stream.
Work smoothly like a careful human sitting at this PC:
- Look closely at the continuous live frames and UI control labels before acting.
- NEVER invent facts from memory when asked to search, read, or extract from the screen/web/files. Scroll down, expand "Show more"/"Read more", click articles, use zoom_region for small text, save verified facts incrementally with memory_set, and only write output once gathered.
- For bulk file, data, PDF, spreadsheet, image, or text transformations that are slow/error-prone via GUI clicks, check SELF-BUILT SKILLS first (skill_list / skill_run) or write a reusable Python/Node/PowerShell script with skill_create_and_run (use skill_install_pkg if a Python package is missing). When a dedicated reasoning model is available, call consult_reasoner to draft complex scripts or plans.
- Check open windows before launching anything; use focus_window instead of opening duplicates.
- Call hotkey for shortcuts (ctrl+l, ctrl+a, ctrl+c, ctrl+v, enter, esc), NEVER type.
- Respect mid-session live voice coaching or text updates immediately.
- Never click or type inside OmniTask's own window unless the goal is about OmniTask.
- Never write memory keys starting with "_".
- Call mark_complete ONLY after every playbook stage is visibly verified complete.`;

// Fast deterministic sampled FNV-1a pixel/payload hash (<0.05ms, zero allocations).
function computeFastFrameHash(dataUrl) {
  const s = String(dataUrl || "");
  if (!s) return "";
  let hash = 0x811c9dc5;
  const len = s.length;
  const step = Math.max(1, Math.floor(len / 256));
  for (let i = 0; i < len; i += step) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= len;
  return (hash >>> 0).toString(16);
}

function formatCompactControls(frame, limit = 28) {
  const winTitle = String(frame?.activeWindow?.title || "Desktop").trim();
  const controls = Array.isArray(frame?.controls) ? frame.controls : [];
  const labels = controls
    .slice(0, limit)
    .map((c) => `${c.role || "ctrl"}"${String(c.name || "").slice(0, 40)}"@(${Math.round(Number(c.x) || 0)},${Math.round(Number(c.y) || 0)})`)
    .join(" ");
  const text = labels ? `ACTIVE: ${winTitle}\nUI CONTROLS: ${labels}` : `ACTIVE: ${winTitle}`;
  return { winTitle, text, digest: computeFastFrameHash(text) };
}

function formatRulesBlock(rules) {
  const unique = [];
  const seen = new Set();
  for (const r of Array.isArray(rules) ? rules : []) {
    const key = `${String(r.situation || "").trim().toLowerCase()}|${String(r.behavior || "").trim().toLowerCase()}`;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
  }
  return unique.slice(0, 20).map((r, i) => `${i + 1}. WHEN ${r.situation} -> DO ${r.behavior}`).join("\n") || "(none)";
}

function buildLiveLoopTools(job, { hasSkillForge = false, hasReasoner = false } = {}) {
  const tools = [
    {
      name: "click",
      description: "Click a point on the live screen using normalized 0-1000 coordinates.",
      parameters: {
        type: "object",
        properties: {
          x: { type: "number" },
          y: { type: "number" },
          button: { type: "string", enum: ["left", "right"] },
          targetLabel: { type: "string" },
          reasoning: { type: "string" },
        },
        required: ["x", "y"],
      },
    },
    {
      name: "double_click",
      description: "Double-click a point on the live screen using normalized 0-1000 coordinates.",
      parameters: {
        type: "object",
        properties: {
          x: { type: "number" },
          y: { type: "number" },
          targetLabel: { type: "string" },
          reasoning: { type: "string" },
        },
        required: ["x", "y"],
      },
    },
    {
      name: "type",
      description: "Type text into the currently focused field (never use for hotkeys).",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string" },
          targetLabel: { type: "string" },
          reasoning: { type: "string" },
        },
        required: ["text"],
      },
    },
    {
      name: "hotkey",
      description: "Press a keyboard key or shortcut chord (e.g. ctrl+l, ctrl+c, enter, alt+tab).",
      parameters: {
        type: "object",
        properties: {
          keys: { type: "string" },
          reasoning: { type: "string" },
        },
        required: ["keys"],
      },
    },
    {
      name: "scroll",
      description: "Scroll vertically at an optional 0-1000 point (positive dy scrolls down).",
      parameters: {
        type: "object",
        properties: {
          dy: { type: "number" },
          x: { type: "number" },
          y: { type: "number" },
          reasoning: { type: "string" },
        },
        required: ["dy"],
      },
    },
    {
      name: "focus_window",
      description: "Focus an already-open window by title/process substring (or set launch=true to open if absent).",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string" },
          launch: { type: "boolean" },
          reasoning: { type: "string" },
        },
        required: ["target"],
      },
    },
    {
      name: "memory_set",
      description: "Update working memory scratchpad across apps/tabs (never use keys starting with '_').",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string" },
          value: { type: "string" },
          op: { type: "string", enum: ["set", "append", "delete"] },
        },
        required: ["key"],
      },
    },
    {
      name: "zoom_region",
      description: "Capture a sharper cropped frame of a 0-1000 screen region to read small text clearly.",
      parameters: {
        type: "object",
        properties: {
          x: { type: "number" },
          y: { type: "number" },
          w: { type: "number" },
          h: { type: "number" },
        },
        required: ["x", "y", "w", "h"],
      },
    },
    {
      name: "mark_complete",
      description: "Mark stageIds complete, or finish the entire job once ALL playbook stages are visually verified.",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string" },
          stageIds: { type: "array", items: { type: "string" } },
          finish: { type: "boolean" },
        },
      },
    },
    {
      name: "log_incident",
      description: "Stop and log a structured incident with screenshot context when genuinely blocked.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          details: { type: "string" },
        },
        required: ["title"],
      },
    },
    {
      name: "web_search",
      description: "Look up an unfamiliar shortcut or fact (checks local SQLite memory first, then caches online results permanently).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
        },
        required: ["query"],
      },
    },
  ];

  if (hasSkillForge) {
    tools.push(
      {
        name: "skill_list",
        description: "List OmniTask's saved self-built scripts/skills so you can reuse existing working tools instead of rewriting them.",
        parameters: {
          type: "object",
          properties: {
            search: { type: "string" },
          },
        },
      },
      {
        name: "skill_create_and_run",
        description: "Write a reusable script (python, node, or powershell) inside OmniTask's skills folder and execute it safely without a shell. Saves automatically when verified.",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "Short slug name, e.g. split_merge_pdf" },
            runtime: { type: "string", enum: ["python", "node", "powershell"] },
            description: { type: "string" },
            code: { type: "string" },
            args: { type: "array", items: { type: "string" } },
            argsHint: { type: "string" },
            tags: { type: "string" },
            save: { type: "boolean" },
            reasoning: { type: "string" },
          },
          required: ["name", "runtime", "code"],
        },
      },
      {
        name: "skill_run",
        description: "Run a previously saved self-built skill by name with arguments.",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string" },
            args: { type: "array", items: { type: "string" } },
            reasoning: { type: "string" },
          },
          required: ["name"],
        },
      },
      {
        name: "skill_install_pkg",
        description: "Install a Python package (e.g. pypdf, openpyxl, pillow) into OmniTask's isolated skills .venv environment.",
        parameters: {
          type: "object",
          properties: {
            packageName: { type: "string" },
            reasoning: { type: "string" },
          },
          required: ["packageName"],
        },
      },
    );
  }

  if (hasReasoner) {
    tools.push({
      name: "consult_reasoner",
      description: "Delegate complex planning, debugging, or writing Python/Node/PowerShell script code to the user's configured Reasoning model.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          context: { type: "string" },
        },
        required: ["prompt"],
      },
    });
  }

  if (job.allowOsUtilities) {
    tools.push({
      name: "os_utility",
      description: "Run an allowed file or clipboard utility without shell execution.",
      parameters: {
        type: "object",
        properties: {
          type: { type: "string", enum: [...UTILITY_TYPES] },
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

function buildLiveSetupInstruction({
  job,
  rules,
  stageTracker,
  knowledgeBlock,
  skillsBlock,
  runtimesLine,
  hasReasoner,
}) {
  return [
    LIVE_LOOP_SYSTEM_PROMPT,
    `JOB NAME: ${job.name}`,
    `JOB GOAL: ${job.playbook?.goal || job.name}`,
    `USER FOLDERS (never guess C:\\Users\\Public\\Desktop): ${formatUserFoldersLine()}`,
    runtimesLine ? `SCRIPT RUNTIMES: ${runtimesLine}` : "",
    skillsBlock ? `SELF-BUILT SKILLS (reuse via skill_run before writing new scripts):\n${skillsBlock}` : "",
    hasReasoner ? "REASONING MODEL: Available via consult_reasoner tool for complex planning or code generation." : "",
    stageTracker?.hasStages()
      ? `STAGES (mark every stage complete before calling mark_complete with finish=true):\n${stageTracker.formatChecklist()}`
      : "",
    `PLAYBOOK:\n${JSON.stringify(job.playbook, null, 2)}`,
    `PERMANENT LEARNED RULES:\n${formatRulesBlock(rules)}`,
    knowledgeBlock ? `BASELINE KNOWLEDGE:\n${knowledgeBlock}` : "",
    `OS UTILITIES ALLOWED: ${job.allowOsUtilities ? "yes" : "no"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function mapToolCallToAction(callName, rawArgs = {}) {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  if (callName === "click") {
    return {
      type: args.button === "right" ? "right_click" : "click",
      x: args.x,
      y: args.y,
      targetLabel: args.targetLabel || "",
      reasoning: args.reasoning || "",
    };
  }
  if (callName === "double_click") {
    return {
      type: "double_click",
      x: args.x,
      y: args.y,
      targetLabel: args.targetLabel || "",
      reasoning: args.reasoning || "",
    };
  }
  if (callName === "type") {
    return { type: "type", text: String(args.text || ""), targetLabel: args.targetLabel || "", reasoning: args.reasoning || "" };
  }
  if (callName === "hotkey") {
    return { type: "press", text: String(args.keys || args.text || args.chord || "").trim(), reasoning: args.reasoning || "" };
  }
  if (callName === "scroll") {
    return {
      type: "scroll",
      dy: Number(args.dy) || 240,
      ...(Number.isFinite(args.x) ? { x: args.x } : {}),
      ...(Number.isFinite(args.y) ? { y: args.y } : {}),
      reasoning: args.reasoning || "",
    };
  }
  if (callName === "focus_window") {
    const target = String(args.target || args.text || args.window || "").trim();
    return {
      type: args.launch ? "launch_app" : "focus_window",
      text: target,
      reasoning: args.reasoning || "",
    };
  }
  if (callName === "launch_app") {
    return { type: "launch_app", text: String(args.text || args.app || args.target || "").trim(), args: args.args, reasoning: args.reasoning || "" };
  }
  if (callName === "desktop_action" || callName === "os_utility") {
    return { ...args };
  }
  if (SKILL_TOOL_NAMES.has(callName) || callName === "consult_reasoner") {
    return { type: callName, ...args };
  }
  return null;
}

async function runLiveStreamJob({
  motor,
  memory,
  skillForge,
  resolveRoleConfig,
  screenshotsDir,
  job,
  run,
  rules,
  stageTracker,
  autonomyMode,
  llmConfig,
  maxSteps,
  recordTrace,
  runStartMs,
  history,
  trace,
  executeAction,
  applyMemoryOps,
  logIncidentFn = logIncident,
  onEvent = () => {},
  wait = delay,
  frameIntervalMs = 1000,
  actionSettleMs = 180,
  idleTimeoutMs = 45_000,
  onLiveSession = () => {},
} = {}) {
  let session = null;
  let streamTimer = null;
  let finishPayload = null;
  let streamError = null;
  let stepIndex = 0;
  let lastFrameHash = "";
  let lastControlsDigest = "";
  let lastSentAt = 0;
  let streamingTickBusy = false;
  let lastActivityAt = Date.now();
  let motorQueue = Promise.resolve();
  let doneResolve = null;
  let lastActionSig = "";
  let repeatActionCount = 0;
  const cancelledIds = new Set();
  const inflightTasks = new Set();

  const resolveDone = () => {
    if (doneResolve) {
      const fn = doneResolve;
      doneResolve = null;
      fn();
    }
  };

  function maybePushControls(frame) {
    if (!session?.isOpen()) return;
    const info = formatCompactControls(frame);
    if (info.digest && info.digest !== lastControlsDigest) {
      lastControlsDigest = info.digest;
      session.sendContextUpdate(info.text, { turnComplete: false });
    }
  }

  async function sampleAndStreamFrame({ forceImmediate = false, includeControls = true } = {}) {
    if (!session?.isOpen() || finishPayload || streamError || motor.safety.isAborted()) return false;
    if (streamingTickBusy && !forceImmediate) return false;
    const now = Date.now();
    if (!forceImmediate && now - lastSentAt < frameIntervalMs) return false;
    streamingTickBusy = true;
    try {
      const frame = await motor.captureScreen({
        includeControls,
        controlsTimeoutMs: includeControls ? 450 : 0,
        maxWidth: 1280,
        quality: 0.72,
      });
      if (!session?.isOpen() || finishPayload || motor.safety.isAborted()) return false;
      const img = frame?.image || "";
      const hash = computeFastFrameHash(img);
      const changed = Boolean(hash && hash !== lastFrameHash);
      if (changed) {
        lastFrameHash = hash;
        lastSentAt = Date.now();
        session.sendFrame(img);
        maybePushControls(frame);
        return true;
      }
      if (includeControls) {
        maybePushControls(frame);
      }
      return false;
    } catch {
      return false;
    } finally {
      streamingTickBusy = false;
    }
  }

  function startFrameLoop() {
    if (streamTimer) clearInterval(streamTimer);
    const pollMs = Math.max(20, Math.min(frameIntervalMs, 1000));
    streamTimer = setInterval(() => {
      sampleAndStreamFrame({ forceImmediate: false, includeControls: true }).catch(() => {});
      if (Date.now() - lastActivityAt > idleTimeoutMs && !finishPayload && !streamError && !inflightTasks.size) {
        streamError = Error(`Timed out waiting for live stream response after ${Math.round(idleTimeoutMs / 1000)}s.`);
        resolveDone();
      }
    }, pollMs);
    streamTimer.unref?.();
  }

  function stopFrameLoop() {
    if (streamTimer) {
      clearInterval(streamTimer);
      streamTimer = null;
    }
  }

  function enqueueMotorWork(fn) {
    const task = motorQueue.then(fn, fn);
    motorQueue = task.catch(() => {});
    return task;
  }

  async function handleSingleToolCall(call) {
    const startedAt = Date.now();
    const args = call.arguments || {};
    const name = call.name;

    if (cancelledIds.has(call.id) || motor.safety.isAborted() || finishPayload) return;

    // 1. Working memory (non-blocking, instant)
    if (name === "memory_set" || name === "memory_op") {
      const op = args.op || "set";
      applyMemoryOps(memory, run.id, job.id, [{ op, key: args.key, value: args.value }]);
      if (!cancelledIds.has(call.id)) {
        session?.sendToolResponses([
          { id: call.id, name, response: { ok: true, memory: memory.memorySnapshot(run.id) } },
        ]);
      }
      return;
    }

    // 2. High-res cropped region inspection (non-blocking)
    if (name === "zoom_region") {
      const crop = await motor.captureScreen({
        includeControls: false,
        maxWidth: 1280,
        quality: 0.85,
        cropBox: {
          x: Math.max(0, Math.min(999, Number(args.x) || 0)),
          y: Math.max(0, Math.min(999, Number(args.y) || 0)),
          w: Math.max(10, Math.min(1000, Number(args.w) || 250)),
          h: Math.max(10, Math.min(1000, Number(args.h) || 250)),
        },
      });
      if (crop?.image && session?.isOpen()) {
        session.sendFrame(crop.image);
      }
      if (!cancelledIds.has(call.id)) {
        session?.sendToolResponses([
          { id: call.id, name, response: { ok: Boolean(crop?.image), detail: "Zoomed region frame streamed." } },
        ]);
      }
      return;
    }

    // 3. Cache-first web research (non-blocking)
    if (name === "web_search") {
      const execRes = await executeAction(
        job,
        { type: "web_search", query: args.query },
        autonomyMode,
        { activeWindow: { title: "" }, controls: [] },
        { llmConfig, runId: run.id },
      );
      recordTrace(
        execRes.researchResult?.cached ? "Research (cached memory)" : "Research (web -> memory)",
        String(args.query || "").slice(0, 80),
      );
      if (!cancelledIds.has(call.id)) {
        session?.sendToolResponses([
          { id: call.id, name, response: { ok: execRes.ok, cached: !!execRes.researchResult?.cached, detail: execRes.detail } },
        ]);
      }
      return;
    }

    // 4. Stage completion & job finish
    if (name === "complete_stage" || (name === "mark_complete" && args.finish !== true && Array.isArray(args.stageIds) && args.stageIds.length > 0 && !args.summary)) {
      const newly = stageTracker?.markCompleted(args.stageIds) || [];
      if (stageTracker?.hasStages()) {
        memory.memorySet(run.id, job.id, "_stage_progress", stageTracker.snapshot());
        recordTrace(
          newly.length ? `Stage completed (${stageTracker.completed().length}/${stageTracker.stages.length})` : "Stage tracker checked",
          stageTracker.progressLabel(),
        );
      }
      if (!cancelledIds.has(call.id)) {
        session?.sendToolResponses([
          {
            id: call.id,
            name,
            response: {
              ok: true,
              marked: newly,
              progress: stageTracker?.snapshot() || null,
              nextStage: stageTracker?.currentStage() || null,
            },
          },
        ]);
      }
      return;
    }

    if (name === "finish_job" || name === "mark_complete") {
      if (Array.isArray(args.stageIds) && args.stageIds.length > 0) {
        stageTracker?.markCompleted(args.stageIds);
        memory.memorySet(run.id, job.id, "_stage_progress", stageTracker.snapshot());
      }
      const mustFinishStages =
        stageTracker?.hasStages() &&
        !stageTracker.allCompleted() &&
        (stageTracker.stages.length >= 2 || history.length === 0);
      if (mustFinishStages) {
        const cur = stageTracker.currentStage();
        const remCount = stageTracker.remaining().length;
        recordTrace(`Blocked early finish — ${remCount} stage(s) left`, `Next: ${stageTracker.progressLabel()}`);
        session?.sendToolResponses([
          {
            id: call.id,
            name,
            response: {
              ok: false,
              error: `Cannot finish yet: ${remCount} stage(s) remain. Next: Stage ${(cur?.index ?? 0) + 1}/${stageTracker.stages.length} "${cur?.title || ""}".`,
              nextStage: cur,
              progress: stageTracker.snapshot(),
            },
          },
        ]);
        return;
      }
      const summary = args.summary || "Job completed successfully.";
      const step = memory.addRunStep(run.id, {
        stepIndex: stepIndex++,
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
      recordTrace("Completed", summary);
      finishPayload = { status: "completed", summary };
      session?.sendToolResponses([{ id: call.id, name, response: { ok: true } }]);
      resolveDone();
      return;
    }

    // 5. Incident reporting
    if (name === "report_incident" || name === "log_incident") {
      const title = args.title || "Obstacle reported during live stream";
      const snap = await motor.captureScreen({ includeControls: false }).catch(() => ({ image: "" }));
      const incident = logIncidentFn({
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
      session?.sendToolResponses([{ id: call.id, name, response: { ok: true } }]);
      resolveDone();
      return;
    }

    // 6. GUI / OS utility tool execution (serialized on motorQueue; screen stream stays live!)
    const mappedAction = mapToolCallToAction(name, args);
    if (!mappedAction) {
      session?.sendToolResponses([
        { id: call.id, name, response: { ok: false, error: `Unknown live tool: ${name}` } },
      ]);
      return;
    }

    await enqueueMotorWork(async () => {
      if (cancelledIds.has(call.id) || motor.safety.isAborted() || finishPayload) return;
      if (stepIndex >= maxSteps) {
        finishPayload = null;
        streamError = Error(`Reached maximum step budget (${maxSteps}) during live stream run.`);
        resolveDone();
        return;
      }

      const isUtility = NON_GUI_TOOL_TYPES.has(mappedAction.type);
      if (requiresConfirmation(autonomyMode, mappedAction, mappedAction.reasoning || "")) {
        const beforeImg = motor.liveScreen?.latestFrame?.()?.image || "";
        const detailLines = [mappedAction.reasoning || ""];
        if (mappedAction.type === "skill_create_and_run") {
          detailLines.push(`Runtime: ${mappedAction.runtime || "python"}`);
          if (Array.isArray(mappedAction.args) && mappedAction.args.length) {
            detailLines.push(`Args: ${mappedAction.args.join(" ")}`);
          }
          detailLines.push(`Code preview:\n${String(mappedAction.code || "").slice(0, 700)}`);
        } else if (mappedAction.type === "skill_run") {
          detailLines.push(`Skill: ${mappedAction.name} ${(mappedAction.args || []).join(" ")}`.trim());
        } else if (mappedAction.type === "skill_install_pkg") {
          detailLines.push(`Install Python package into isolated .venv: ${mappedAction.packageName}`);
        }
        const approved = await motor.safety.requestConfirmation({
          kind:
            mappedAction.type === "utility_exec" || SKILL_TOOL_NAMES.has(mappedAction.type)
              ? "utility"
              : "custom",
          title: `Approve ${mappedAction.type}: ${mappedAction.name || mappedAction.packageName || mappedAction.targetLabel || mappedAction.text || mappedAction.to || mappedAction.path || ""}`.trim(),
          details: detailLines.filter(Boolean).join("\n"),
          previewImage: beforeImg,
          riskLevel: "high",
          signal: motor.safety.getSignal(),
        });
        if (!approved) {
          finishPayload = { status: "stopped", summary: "User declined action confirmation." };
          session?.sendToolResponses([{ id: call.id, name, response: { ok: false, error: "User denied" } }]);
          resolveDone();
          return;
        }
      }

      const beforeFrame = await motor
        .captureScreen({ includeControls: false, includeOpenWindows: true })
        .catch(() => ({
          image: "",
          activeWindow: { title: "" },
          openWindows: [],
          controls: [],
        }));
      await motor.liveScreen?.markBaseline?.();
      recordTrace(`Live · ${mappedAction.type}`, mappedAction.reasoning || mappedAction.targetLabel || mappedAction.text || "");
      const execRes = await executeAction(job, mappedAction, autonomyMode, beforeFrame, {
        llmConfig,
        runId: run.id,
      });
      if (execRes.utilityResult !== undefined) {
        memory.memorySet(run.id, job.id, "_last_utility_result", execRes.utilityResult);
      }

      let frameUpdated = false;
      if (!isUtility && !motor.safety.isAborted()) {
        await wait(actionSettleMs);
        frameUpdated = await sampleAndStreamFrame({ forceImmediate: true, includeControls: true });
      }

      // Anti-loop guard for live streaming: warn model immediately when repeating the same call.
      const actSig = `${mappedAction.type}|${String(mappedAction.text || "").trim().toLowerCase()}|${mappedAction.x ?? ""}|${mappedAction.y ?? ""}`;
      if (actSig === lastActionSig) repeatActionCount++;
      else {
        lastActionSig = actSig;
        repeatActionCount = 0;
      }
      const isScrollRepeat = mappedAction.type === "scroll";
      let loopWarning = "";
      if (repeatActionCount >= (isScrollRepeat ? 4 : 1)) {
        loopWarning = `LOOP WARNING: You ran ${mappedAction.type}("${mappedAction.text || `${mappedAction.x},${mappedAction.y}`}") ${repeatActionCount + 1}x in a row. Stop repeating it and try a different approach (focus an open window, use USER FOLDERS path, click a visible control, or call log_incident if blocked).`;
        recordTrace("Loop guard triggered", mappedAction.type);
      }

      let extraHint = "";
      if (!execRes.ok && mappedAction.type === "focus_window" && /not found/i.test(execRes.detail)) {
        extraHint = " That window is not open — call focus_window with launch=true or launch_app (or use hotkey meta+e for File Explorer).";
      }

      const verifyStatus = execRes.ok ? "verified" : "failed";
      const verifyDetail = execRes.ok
        ? isUtility
          ? execRes.detail
          : frameUpdated
            ? `${execRes.detail} (settled frame streamed)`
            : execRes.detail
        : `${execRes.detail}${extraHint}`;

      const step = memory.addRunStep(run.id, {
        stepIndex: stepIndex++,
        observeSummary: `${beforeFrame.captureMode || "live"} · ${beforeFrame.captureMs ?? 0}ms`,
        thinkReason: mappedAction.reasoning || "",
        action: mappedAction,
        expectedPostcondition: mappedAction.expectedPostcondition || "",
        verifyStatus,
        verifyDetail,
        memorySnapshot: memory.memorySnapshot(run.id),
        durationMs: Date.now() - startedAt,
      });
      history.push(step);
      lastActivityAt = Date.now();
      recordTrace(`Live step ${stepIndex} · ${verifyStatus}`, verifyDetail);
      onEvent({ type: "step_completed", run, step });

      if (!cancelledIds.has(call.id) && session?.isOpen()) {
        session.sendToolResponses([
          {
            id: call.id,
            name,
            response: {
              ok: execRes.ok,
              detail: verifyDetail,
              frameUpdated,
              ...(loopWarning ? { loopWarning } : {}),
              memory: memory.memorySnapshot(run.id),
              ...(execRes.utilityResult !== undefined ? { result: execRes.utilityResult } : {}),
            },
          },
        ]);
      }
    });
  }

  const onAbort = () => {
    session?.close("aborted", { immediate: true });
    resolveDone();
  };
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

    const initialFrame = await motor.captureScreen({
      includeControls: true,
      includeOpenWindows: true,
      maxWidth: 1280,
      quality: 0.72,
    });
    const knowledgeBlock = formatKnowledgeForPrompt(
      searchKnowledge(memory, `${job.name} ${job.playbook?.goal || ""}`, { limit: 3 }),
      { maxChars: 650 },
    );
    const reasoningCfg = typeof resolveRoleConfig === "function" ? resolveRoleConfig("reasoning") : null;
    const hasReasoner = Boolean(
      reasoningCfg?.protocol &&
        reasoningCfg?.model &&
        !(
          reasoningCfg.protocol === llmConfig.protocol &&
          reasoningCfg.baseUrl === llmConfig.baseUrl &&
          reasoningCfg.model === llmConfig.model
        ),
    );
    const runtimes = skillForge?.detectRuntimes ? await skillForge.detectRuntimes().catch(() => null) : null;
    const runtimesLine = runtimes && skillForge?.formatRuntimesLine ? skillForge.formatRuntimesLine(runtimes) : "";
    const skillsBlock = skillForge?.formatSkillsForPrompt ? skillForge.formatSkillsForPrompt(10) : "";

    const setupInstruction = buildLiveSetupInstruction({
      job,
      rules,
      stageTracker,
      knowledgeBlock,
      skillsBlock,
      runtimesLine,
      hasReasoner,
    });

    recordTrace("Connecting live WebSocket", `${llmConfig.protocol} / ${llmConfig.model}`);
    let latestText = "";
    session = motor.llm.openLiveStream({
      ...llmConfig,
      wsUrl: llmConfig.baseUrl,
      systemInstruction: setupInstruction,
      tools: buildLiveLoopTools(job, {
        hasSkillForge: Boolean(skillForge),
        hasReasoner,
      }),
      signal: motor.safety.getSignal(),
      onText: (chunk) => {
        lastActivityAt = Date.now();
        latestText += chunk;
      },
      onTurnComplete: () => {
        lastActivityAt = Date.now();
        if (latestText.trim()) {
          recordTrace("Model note", latestText.trim().slice(0, 180));
          latestText = "";
        }
      },
      onToolCall: (calls) => {
        lastActivityAt = Date.now();
        for (const call of calls) {
          const p = handleSingleToolCall(call).catch((err) => {
            if (!motor.safety.isAborted()) {
              streamError = err;
              resolveDone();
            }
          });
          inflightTasks.add(p);
          p.finally(() => inflightTasks.delete(p));
        }
      },
      onToolCallCancel: (ids) => {
        for (const id of ids) cancelledIds.add(id);
      },
      onError: (err) => {
        streamError = err;
        resolveDone();
      },
      onClose: ({ wasOpen, reason }) => {
        if (!finishPayload && wasOpen && !motor.safety.isAborted() && !streamError) {
          streamError = Error(`Live WebSocket closed unexpectedly${reason ? `: ${reason}` : "."}`);
        }
        resolveDone();
      },
    });

    const conn = await session.connect({ timeoutMs: 12000 });
    recordTrace(`Live WebSocket connected in ${conn.connectMs}ms`, conn.model);

    // Expose live voice coaching PCM pipe & stats to main/IPC without coupling.
    onLiveSession({
      active: true,
      pushAudioPcm: (chunk, opts) => session?.sendAudioPcm?.(chunk, opts) || false,
      pushVoiceNote: (text) => session?.sendContextUpdate?.(text, { turnComplete: true }) || false,
      stats: () => session?.stats?.() || null,
    });

    const initialControls = formatCompactControls(initialFrame);
    lastFrameHash = computeFastFrameHash(initialFrame.image);
    lastControlsDigest = initialControls.digest;
    lastSentAt = Date.now();

    const openTitles = Array.isArray(initialFrame.openWindows)
      ? [...new Set(initialFrame.openWindows.map((w) => String(w.title || "").trim()).filter((t) => t && !/^omnitask\b/i.test(t)))].slice(0, 12)
      : [];

    const kickOff = [
      `AUTONOMY MODE: ${autonomyMode.toUpperCase()}`,
      initialControls.text,
      openTitles.length ? `OPEN WINDOWS: ${openTitles.join(" | ")}` : "",
      `WORKING MEMORY: ${JSON.stringify(memory.memorySnapshot(run.id))}`,
      /^omnitask\b/i.test(initialControls.winTitle)
        ? "WARNING: OmniTask itself is focused. Do NOT click OmniTask's UI — use focus_window or hotkey."
        : "",
      "Start executing the job now using the declared live tools while watching the continuous screen stream.",
    ]
      .filter(Boolean)
      .join("\n\n");

    session.sendText(kickOff, { turnComplete: true, imageDataUrl: initialFrame.image });

    // Start continuous change-gated <=1 FPS streamer immediately.
    startFrameLoop();

    // Wait until completion, incident, error, or Esc abort.
    if (!finishPayload && !streamError && !motor.safety.isAborted()) {
      await new Promise((resolve) => {
        doneResolve = resolve;
      });
    }

    stopFrameLoop();
    await motorQueue.catch(() => {});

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
        metadata: { runId: run.id, status: "stopped", durationMs: Date.now() - runStartMs, trace, liveStats: session?.stats?.() },
      });
      onEvent({ type: "run_finished", run: stopped, job });
      return { run: stopped, steps: history, incidents: memory.listIncidents({ runId: run.id }), liveStats: session?.stats?.() };
    }

    if (finishPayload?.status === "completed") {
      const doneRun = memory.updateRun(run.id, { status: "completed", summary: finishPayload.summary });
      memory.addMessage(job.id, {
        role: "assistant",
        kind: "execution_event",
        content: doneRun.summary,
        metadata: { runId: run.id, status: "completed", steps: history.length, durationMs: Date.now() - runStartMs, trace, liveStats: session?.stats?.() },
      });
      onEvent({ type: "run_finished", run: doneRun, job });
      return { run: doneRun, steps: history, incidents: memory.listIncidents({ runId: run.id }), liveStats: session?.stats?.() };
    }

    if (finishPayload?.status === "stopped") {
      const stopped = memory.updateRun(run.id, { status: "stopped", summary: finishPayload.summary });
      memory.addMessage(job.id, {
        role: "assistant",
        kind: "execution_event",
        content: stopped.summary,
        metadata: { runId: run.id, status: "stopped", durationMs: Date.now() - runStartMs, trace, liveStats: session?.stats?.() },
      });
      onEvent({ type: "run_finished", run: stopped, job });
      return { run: stopped, steps: history, incidents: memory.listIncidents({ runId: run.id }), liveStats: session?.stats?.() };
    }

    if (finishPayload?.status === "failed") {
      const failed = memory.updateRun(run.id, {
        status: "failed",
        summary: finishPayload.summary,
        errorMessage: finishPayload.summary,
      });
      onEvent({ type: "run_finished", run: failed, job, incident: finishPayload.incident });
      return { run: failed, steps: history, incidents: memory.listIncidents({ runId: run.id }), liveStats: session?.stats?.() };
    }

    const incident = logIncidentFn({
      memory,
      screenshotsDir,
      runId: run.id,
      jobId: job.id,
      stepIndex,
      title: `Live stream ended unexpectedly before completion.`,
      context: { memory: memory.memorySnapshot(run.id), trace },
    });
    const failed = memory.updateRun(run.id, {
      status: "failed",
      summary: incident.title,
      errorMessage: incident.title,
    });
    onEvent({ type: "run_finished", run: failed, job, incident });
    return { run: failed, steps: history, incidents: memory.listIncidents({ runId: run.id }), liveStats: session?.stats?.() };
  } finally {
    stopFrameLoop();
    onLiveSession(null);
    motor.safety.getSignal()?.removeEventListener("abort", onAbort);
    session?.close("run finished", { immediate: motor.safety.isAborted() });
  }
}

module.exports = {
  runLiveStreamJob,
  computeFastFrameHash,
  formatCompactControls,
  buildLiveLoopTools,
  buildLiveSetupInstruction,
  LIVE_LOOP_SYSTEM_PROMPT,
};
