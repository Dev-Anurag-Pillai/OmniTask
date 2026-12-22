const { setTimeout: delay } = require("node:timers/promises");
const { extractJsonObject } = require("../brain/skill-compiler");
const { requiresConfirmation } = require("./autonomy");
const { createOsUtilities } = require("./utilities");
const { verifyTransition } = require("./verifier");
const { logIncident, saveScreenshot } = require("./incident-log");
const { createStageTracker } = require("./stage-tracker");
const { searchKnowledge, formatKnowledgeForPrompt } = require("../brain/knowledge");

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

const NON_CACHEABLE_ACTIONS = new Set(["done", "incident", "wait", "web_search", "utility_exec"]);

const KNOWN_ACTIONS = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "scroll",
  "type",
  "press",
  "launch_app",
  "focus_window",
  "web_search",
  "wait",
  "clipboard_read",
  "clipboard_write",
  "fs_list",
  "fs_read_text",
  "fs_mkdir",
  "fs_write_text",
  "fs_append_text",
  "fs_move",
  "utility_exec",
  "done",
  "incident",
]);

const MAX_BATCH_ACTIONS = 6;

const RUNTIME_SYSTEM_PROMPT = `You are OmniTask, a thoughtful, reliable autonomous desktop AI employee.
Work like a careful human sitting at this PC: understand the goal, look closely at the live screen, OPEN WINDOWS, and RECENT actions, adapt intelligently, and verify real facts before writing output.

RELIABILITY & HUMAN EFFORT:
- NEVER hallucinate or invent facts from memory when asked to look up, search, read, or extract info from the screen/web/files. Read only what is actually visible or returned by tools. NEVER type placeholders like "Paste content here" or narration into apps.
- On webpages or long documents, act like a real human: scroll down (scroll dy=500), click "Show more" / "Read more" / "Expand" / pagination, open promising articles/links to read full details, store verified facts incrementally in "mem" (op:"append"), and only write the final output once your gathered facts are genuinely complete.
- Check OPEN WINDOWS and RECENT before acting. NEVER re-launch an app that is already open (use focus_window), and NEVER repeat a step that already succeeded.
- Batch only actions inside the SAME focused window (e.g. ["press ctrl+l","type https://...","press enter"]). Do NOT mix launch_app/focus_window with blind typing in one batch — switch first, observe, then act.
- Use "press" for shortcuts (ctrl+l, ctrl+a, ctrl+c, ctrl+v, enter, esc), NEVER "type".
- launch_app opens aliases (word, excel, powerpoint, files, browser, chrome, edge, brave, firefox, ulaa, notepad, settings, terminal), installed apps, ms-settings:, or https:// URLs directly.
- Need unfamiliar facts or app shortcuts? Use web_search (checks local memory first, caches online answers permanently).
- Frame has faint 0-1000 x/y ruler lines (100..900). Complete ALL stages in order; mark finished IDs in "doneStages". Do NOT return "done" while stages remain.
- Never click/type inside OmniTask's own window unless the goal is about OmniTask. Never write memory keys starting with "_".

Return ONLY compact JSON (omit unused keys):
{"thought":"<=18 words","stageStatus":"in_progress|completed","doneStages":[],"mem":[{"op":"set|append|delete","key":"","value":""}],"actions":[...]}
Action formats (put app/window/key/typed text in "text"):
- {"type":"launch_app","text":"ulaa"}  (app name, alias, ms-settings:, or https:// URL)
- {"type":"focus_window","text":"Chrome"}
- {"type":"click|double_click|right_click","x":500,"y":300,"targetLabel":"Show more"}
- {"type":"drag","x":100,"y":200,"toX":500,"toY":200} | {"type":"scroll","dy":500}
- {"type":"type","text":"hello"} | {"type":"press","text":"ctrl+l"}
- {"type":"web_search","query":"shortcut for ..."} | {"type":"wait","ms":500}
- {"type":"clipboard_read|clipboard_write|fs_list|fs_read_text|fs_mkdir|fs_write_text|fs_append_text|fs_move|utility_exec",...}
- {"type":"done","summary":"..."} | {"type":"incident","summary":"..."}`;

const LIVE_STREAM_SYSTEM_PROMPT = `You are OmniTask's real-time autonomous desktop AI watching a live screen stream.
Work smoothly like a skilled human: use launch_app (aliases, installed apps, or https:// URLs) or focus_window instead of clicking Start, prefer shortcuts, call web_search when unsure (cached permanently), call complete_stage as each stage is confirmed (skipping none, never redoing done stages), keep state with memory_op, never click OmniTask's own window, and call finish_job ONLY after every stage is done.`;

function firstNonEmpty(...values) {
  for (const v of values) {
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return "";
}

function firstNonEmptyRaw(...values) {
  for (const v of values) {
    if (typeof v === "string" && v.length > 0) return v;
  }
  return "";
}

function extractAppTargetFromSummary(summary) {
  const s = String(summary || "").trim();
  const match = s.match(/^(?:launch|open|start|run)\s+(.+)$/i);
  if (!match) return "";
  return match[1]
    .replace(/\s+(?:to|in order to|so that|for searching|for looking|and\s+(?:search|open|go|navigate|find|check|perform))\b.*$/i, "")
    .replace(/[.,!;]+$/g, "")
    .trim();
}

function normalizeAction(raw) {
  if (!raw) return null;
  if (typeof raw === "string" && raw.trim()) return null;
  if (typeof raw !== "object") return null;
  const type = String(raw.type || raw.action || "").trim().toLowerCase();
  if (!type || !KNOWN_ACTIONS.has(type)) return null;
  const out = { ...raw, type };
  // Pick the first NON-EMPTY string (not ??) so echoed empty keys like text:"" never mask aliases or summary.
  if (type === "press") {
    out.text = firstNonEmpty(raw.text, raw.chord, raw.key, raw.keys, raw.hotkey, raw.shortcut);
  } else if (type === "type") {
    out.text = firstNonEmptyRaw(raw.text, raw.value, raw.content, raw.url, raw.input);
  } else if (type === "launch_app") {
    out.text =
      firstNonEmpty(
        raw.text,
        raw.app,
        raw.name,
        raw.target,
        raw.application,
        raw.program,
        raw.uri,
        raw.url,
        raw.path,
        raw.command,
        raw.targetLabel,
      ) || extractAppTargetFromSummary(raw.summary);
  } else if (type === "focus_window") {
    out.text =
      firstNonEmpty(raw.text, raw.window, raw.title, raw.target, raw.app, raw.name, raw.targetLabel) ||
      extractAppTargetFromSummary(raw.summary);
  } else if (type === "web_search") {
    out.query = firstNonEmpty(raw.query, raw.text, raw.q, raw.topic, raw.targetLabel, raw.summary);
  } else if (type === "done" || type === "incident") {
    out.summary = firstNonEmpty(raw.summary, raw.message, raw.reason, raw.result, raw.text);
  }
  if (!out.targetLabel && firstNonEmpty(raw.label, raw.target)) {
    out.targetLabel = firstNonEmpty(raw.label, raw.target);
  }
  if (Array.isArray(raw.coords) && raw.coords.length >= 2) {
    out.x = Number(raw.coords[0]);
    out.y = Number(raw.coords[1]);
  } else if (Array.isArray(raw.coordinate) && raw.coordinate.length >= 2) {
    out.x = Number(raw.coordinate[0]);
    out.y = Number(raw.coordinate[1]);
  } else if (raw.point && typeof raw.point === "object") {
    out.x = Number(raw.point.x);
    out.y = Number(raw.point.y);
  }
  return out;
}

function normalizeDecisionActions(decision) {
  if (!decision || typeof decision !== "object") return [];
  if (Array.isArray(decision.actions) && decision.actions.length > 0) {
    return decision.actions.map(normalizeAction).filter(Boolean).slice(0, MAX_BATCH_ACTIONS);
  }
  if (decision.action) {
    const single = normalizeAction(
      typeof decision.action === "string" ? { ...decision, type: decision.action } : decision.action,
    );
    if (single) return [single];
  }
  if (typeof decision.type === "string" && decision.type.trim()) {
    const top = normalizeAction(decision);
    if (top) return [top];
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
      name: "complete_stage",
      description: "Mark one or more playbook stages as completed once their verifyCondition is confirmed on screen.",
      parameters: {
        type: "object",
        properties: {
          stageIds: {
            type: "array",
            items: { type: "string" },
            description: "Stage IDs (or 1-based stage numbers) that have been verified complete.",
          },
        },
        required: ["stageIds"],
      },
    },
    {
      name: "finish_job",
      description: "Finish the job ONLY after ALL playbook stages are completed and visually verified on the live screen.",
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
    {
      name: "web_search",
      description: "Look up how to perform an unfamiliar task or app shortcut (checks local cached memory first, then searches HTTPS and saves permanently).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
        },
        required: ["query"],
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

function applyMemoryOps(memory, runId, jobId, ops) {
  if (!Array.isArray(ops)) return;
  for (const op of ops) {
    if (!op || !op.key) continue;
    const key = String(op.key).trim();
    // Protect internal runtime keys (_stage_progress, _last_utility_result, etc.).
    if (!key || key.startsWith("_")) continue;
    if (op.op === "set") memory.memorySet(runId, jobId, key, op.value);
    else if (op.op === "append") memory.memoryAppend(runId, jobId, key, op.value);
    else if (op.op === "delete") memory.memoryDelete(runId, key);
  }
}

function clampGrid(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 500;
  return Math.max(0, Math.min(1000, Math.round(n)));
}

function isActionInsideSelfWindow(frame, action, job) {
  const title = String(frame?.activeWindow?.title || "");
  if (!/^omnitask\b/i.test(title)) return false;
  if (/\bomnitask\b/i.test(String(job?.playbook?.goal || ""))) return false;
  const type = String(action?.type || "");
  if (type === "type") return true;
  if (!["click", "double_click", "right_click"].includes(type)) return false;
  const wb = frame?.activeWindow?.bounds;
  const sb = frame?.bounds;
  if (!wb || !sb || !sb.width || !sb.height) return false;
  const gx = clampGrid(action.x);
  const gy = clampGrid(action.y);
  const px = sb.x + (gx * sb.width) / 1000;
  const py = sb.y + (gy * sb.height) / 1000;
  // Allow clicking outside OmniTask's rectangle (e.g., Windows taskbar below it).
  return px >= wb.x && px <= wb.x + wb.width && py >= wb.y && py <= wb.y + wb.height;
}

function bindSemanticActions(actions, frame) {
  const controls = Array.isArray(frame?.controls) ? frame.controls : [];
  return (Array.isArray(actions) ? actions : [])
    .filter((a) => a && a.type && !NON_CACHEABLE_ACTIONS.has(a.type))
    .slice(0, MAX_BATCH_ACTIONS)
    .map((a) => {
      const clean = { type: a.type };
      if (Number.isFinite(a.x)) clean.x = clampGrid(a.x);
      if (Number.isFinite(a.y)) clean.y = clampGrid(a.y);
      if (Number.isFinite(a.toX)) clean.toX = clampGrid(a.toX);
      if (Number.isFinite(a.toY)) clean.toY = clampGrid(a.toY);
      if (Number.isFinite(a.dy)) clean.dy = Number(a.dy);
      if (a.text !== undefined && a.text !== "") clean.text = String(a.text);
      if (a.targetLabel) clean.targetLabel = String(a.targetLabel);
      if (a.path) clean.path = String(a.path);
      if (a.from) clean.from = String(a.from);
      if (a.to) clean.to = String(a.to);
      if (a.controlName) clean.controlName = String(a.controlName);
      if (a.controlRole) clean.controlRole = String(a.controlRole);
      if (
        ["click", "double_click", "right_click"].includes(a.type) &&
        !clean.controlName &&
        Number.isFinite(clean.x) &&
        Number.isFinite(clean.y) &&
        controls.length > 0
      ) {
        let best = null;
        let bestDist = 40;
        for (const c of controls) {
          if (!c?.name || !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
          const d = Math.hypot(c.x - clean.x, c.y - clean.y);
          if (d < bestDist) {
            bestDist = d;
            best = c;
          }
        }
        if (best) {
          clean.controlRole = String(best.role || "");
          clean.controlName = String(best.name);
        }
      }
      return clean;
    });
}

function resolveProcedureActions(proc, frame) {
  if (!proc || !Array.isArray(proc.actions) || proc.actions.length === 0) return null;
  const activeTitle = String(frame?.activeWindow?.title || "").toLowerCase();
  const openTitles = Array.isArray(frame?.openWindows)
    ? frame.openWindows.map((w) => String(w?.title || "").toLowerCase())
    : [];
  const firstType = String(proc.actions[0]?.type || "");
  const isSelfStarting =
    firstType === "launch_app" ||
    firstType === "focus_window" ||
    UTILITY_TYPES.has(firstType) ||
    (firstType === "press" && /^(meta|win|super)/i.test(String(proc.actions[0]?.text || "")));

  // If the procedure assumes a specific foreground window and it isn't open/active, defer to AI.
  if (proc.windowHint && !isSelfStarting) {
    const hint = proc.windowHint.toLowerCase();
    const matchesActive = activeTitle.includes(hint);
    const matchesOpen = openTitles.some((t) => t.includes(hint));
    if (!matchesActive && !matchesOpen && (activeTitle || openTitles.length)) {
      return null;
    }
  }

  const controls = Array.isArray(frame?.controls) ? frame.controls : [];
  const resolved = [];
  for (const act of proc.actions) {
    if (!act || !act.type || NON_CACHEABLE_ACTIONS.has(act.type)) return null;
    const copy = { ...act };
    if (copy.controlName && ["click", "double_click", "right_click"].includes(copy.type)) {
      const targetName = copy.controlName.toLowerCase();
      const targetRole = String(copy.controlRole || "").toLowerCase();
      const match =
        controls.find(
          (c) =>
            String(c?.name || "").toLowerCase() === targetName &&
            (!targetRole || String(c?.role || "").toLowerCase() === targetRole),
        ) || controls.find((c) => String(c?.name || "").toLowerCase() === targetName);
      if (match && Number.isFinite(match.x) && Number.isFinite(match.y)) {
        copy.x = Math.round(match.x);
        copy.y = Math.round(match.y);
      } else if (controls.length > 0 && proc.windowHint && activeTitle.includes(proc.windowHint.toLowerCase())) {
        // The foreground window matches but the expected UI control disappeared — fall back to AI.
        return null;
      }
    }
    resolved.push(copy);
  }
  return resolved;
}

function summarizeAction(action) {
  if (!action || typeof action !== "object") return "unknown";
  if (action.type === "batch" && Array.isArray(action.actions)) {
    return `batch[${action.actions.map(summarizeAction).join(" → ")}]`;
  }
  const t = String(action.type || "unknown");
  if (t === "launch_app" || t === "focus_window" || t === "press") {
    return `${t}("${String(action.text || "").slice(0, 32)}")`;
  }
  if (t === "type") {
    const txt = String(action.text || "").replace(/\s+/g, " ");
    return `type("${txt.slice(0, 36)}${txt.length > 36 ? "…" : ""}")`;
  }
  if (t === "click" || t === "double_click" || t === "right_click") {
    const lbl = action.targetLabel ? `"${String(action.targetLabel).slice(0, 24)}" ` : "";
    return `${t}(${lbl}@${clampGrid(action.x)},${clampGrid(action.y)})`;
  }
  if (t === "scroll") return `scroll(dy=${Number(action.dy) || 240})`;
  if (t === "web_search") return `web_search("${String(action.query || "").slice(0, 36)}")`;
  if (t === "wait") return `wait(${Number(action.ms) || 500}ms)`;
  return t;
}

function actionSignature(actions) {
  if (!Array.isArray(actions) || !actions.length) return "";
  return actions
    .map((a) => `${a.type}|${String(a.text || a.query || "").trim().toLowerCase().slice(0, 60)}|${a.x ?? ""}|${a.y ?? ""}|${a.dy ?? ""}`)
    .join(";");
}

function findMatchingOpenWindow(target, openWindows) {
  const q = String(target || "").trim().toLowerCase();
  if (!q || !Array.isArray(openWindows) || !openWindows.length) return null;
  if (/^https?:\/\//i.test(q) || /^ms-settings:/i.test(q) || /^mailto:/i.test(q)) return null;
  // Ignore generic alias "browser" when multiple browsers might exist, unless matching specific app.
  if (q === "browser") return null;
  const cleaned = q
    .replace(/^(?:launch|open|start|run)\s+/i, "")
    .replace(/\b(?:app|application|browser|window|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const needle = cleaned.length >= 3 ? cleaned : q;
  if (needle.length < 3) return null;
  return (
    openWindows.find((w) => {
      const title = String(w?.title || "").trim();
      if (!title || /^omnitask\b/i.test(title)) return false;
      const proc = String(w?.processName || "").replace(/\.exe$/i, "").toLowerCase();
      return title.toLowerCase().includes(needle) || (proc && proc.includes(needle));
    }) || null
  );
}

function buildStepPrompt({
  job,
  rules,
  memoryEntries,
  history,
  frame,
  recoveryHint,
  autonomyMode,
  stageTracker,
  knowledgeBlock,
}) {
  const controlsPreview = (frame.controls || [])
    .slice(0, 32)
    .map((c, i) => `${i + 1}.${c.role}"${c.name}"@(${Math.round(c.x)},${Math.round(c.y)})`)
    .join(" ");

  const activeTitle = String(frame.activeWindow?.title || "unknown");
  const openTitles = Array.isArray(frame.openWindows)
    ? [...new Set(frame.openWindows.map((w) => String(w.title || "").trim()).filter((t) => t && !/^omnitask\b/i.test(t)))].slice(0, 12)
    : [];
  const isOmniTaskFocused =
    /^omnitask\b/i.test(activeTitle) && !/\bomnitask\b/i.test(String(job.playbook?.goal || ""));

  const modeNote =
    autonomyMode === "dry_run"
      ? "MODE: DRY-RUN (simulate without touching OS; mark doneStages as simulated)."
      : autonomyMode === "guide"
        ? "MODE: GUIDE (recommend exact next x,y step for the human; mark doneStages once visually met)."
        : `MODE: ${String(autonomyMode || "supervised").toUpperCase()}`;

  const stageSection = stageTracker?.hasStages()
    ? `STAGES (${stageTracker.completed().length}/${stageTracker.stages.length} done):\n${stageTracker.formatChecklist()}`
    : "";

  const userMem = {};
  for (const [k, v] of Object.entries(memoryEntries || {})) {
    if (!k.startsWith("_")) userMem[k] = v;
  }
  const lastResearch = memoryEntries?._last_research
    ? String(memoryEntries._last_research).slice(0, 260)
    : "";

  return [
    `${modeNote} | OS_UTILS: ${job.allowOsUtilities ? "yes" : "no"}`,
    `GOAL: ${job.playbook?.goal || job.name}`,
    stageSection,
    knowledgeBlock ? `KNOWLEDGE:\n${knowledgeBlock}` : "",
    lastResearch ? `RESEARCH: ${lastResearch}` : "",
    isOmniTaskFocused ? "SELF-WINDOW: OmniTask is focused. Use press meta / launch_app / focus_window / taskbar." : "",
    openTitles.length ? `OPEN WINDOWS: ${openTitles.join(" | ")}` : "",
    `ACTIVE: ${activeTitle}`,
    controlsPreview ? `CONTROLS: ${controlsPreview}` : "",
    Object.keys(userMem).length ? `MEMORY: ${JSON.stringify(userMem)}` : "",
    rules.length ? `RULES:\n${formatRulesBlock(rules)}` : "",
    history.length
      ? `RECENT (what ACTUALLY ran):\n${history.slice(-8).map((h) => `#${h.stepIndex + 1}[${h.verifyStatus}] ${summarizeAction(h.action)} -> ${String(h.verifyDetail || "").slice(0, 90)}`).join("\n")}`
      : "",
    recoveryHint ? `FIX: ${recoveryHint}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function createAutonomousRuntime({
  motor,
  memory,
  researcher,
  getRuntimePrefs = () => ({ allowWebResearch: true, enableFastPath: true }),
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

  async function executeAction(job, action, autonomyMode, frame, { llmConfig, runId } = {}) {
    const type = action?.type;

    // Never allow accidental clicks/typing inside OmniTask Studio during unrelated jobs.
    if (isActionInsideSelfWindow(frame, action, job)) {
      return {
        ok: false,
        detail:
          `Blocked ${type} inside OmniTask's own window. ` +
          `Use press "meta", launch_app (alias/URI/exe), focus_window, or click outside OmniTask (e.g. taskbar).`,
      };
    }

    try {
      if (type === "wait") {
        await wait(Math.min(5000, Math.max(100, Number(action.ms) || 500)));
        return { ok: true, detail: "Waited." };
      }
      if (type === "web_search") {
        if (!researcher?.researchAndRemember) {
          return { ok: false, detail: "Web research is not configured." };
        }
        const prefs = getRuntimePrefs?.() || {};
        const query = String(action.query || action.text || "").trim();
        const res = await researcher.researchAndRemember({
          query,
          llmConfig,
          allowWeb: prefs.allowWebResearch !== false,
          signal: motor?.safety?.getSignal?.(),
        });
        if (!res.ok) {
          return { ok: false, detail: res.error || `No results for "${query}".` };
        }
        const tag = res.cached ? "cached memory" : "web (saved to memory)";
        const summary = String(res.summary || "").slice(0, 360);
        if (runId && memory?.memorySet) {
          memory.memorySet(runId, job.id, "_last_research", `[${tag}] ${summary}`);
        }
        return {
          ok: true,
          detail: `Research (${tag}): ${summary}`,
          researchResult: res,
        };
      }
      if (type === "click") {
        const x = clampGrid(action.x);
        const y = clampGrid(action.y);
        await motor.pointer.click({ x, y });
        return { ok: true, detail: `Clicked ${action.targetLabel || `(${x}, ${y})`}.` };
      }
      if (type === "double_click") {
        const x = clampGrid(action.x);
        const y = clampGrid(action.y);
        await motor.pointer.doubleClick({ x, y });
        return { ok: true, detail: `Double-clicked ${action.targetLabel || `(${x}, ${y})`}.` };
      }
      if (type === "right_click") {
        const x = clampGrid(action.x);
        const y = clampGrid(action.y);
        await motor.pointer.rightClick({ x, y });
        return { ok: true, detail: `Right-clicked ${action.targetLabel || `(${x}, ${y})`}.` };
      }
      if (type === "drag") {
        await motor.pointer.drag(
          { x: clampGrid(action.x), y: clampGrid(action.y) },
          { x: clampGrid(action.toX), y: clampGrid(action.toY) },
        );
        return { ok: true, detail: `Dragged to (${clampGrid(action.toX)}, ${clampGrid(action.toY)}).` };
      }
      if (type === "scroll") {
        const point = Number.isFinite(action.x) && Number.isFinite(action.y)
          ? { x: clampGrid(action.x), y: clampGrid(action.y) }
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
        const target = String(action.text || "").trim();
        if (!target) {
          return {
            ok: false,
            detail: 'launch_app requires a non-empty app name or URL in "text", e.g. {"type":"launch_app","text":"notepad"}.',
          };
        }
        // Prevent duplicate browser/editor windows: focus an already-open matching window instead.
        if (!action.allowNewWindow && motor?.apps?.focusWindow) {
          const existing = findMatchingOpenWindow(target, frame?.openWindows);
          if (existing) {
            const focused = await motor.apps.focusWindow(existing.handle || existing.title);
            if (focused) {
              return {
                ok: true,
                detail: `Focused already-open window "${existing.title}" instead of opening a duplicate.`,
                redirectedToFocus: true,
              };
            }
          }
        }
        const launched = await motor.apps.launchApp(target, action.args);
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
    } catch (err) {
      if (motor?.safety?.isAborted?.()) throw err;
      return { ok: false, detail: `${type} failed: ${err?.message || "Unknown action error."}` };
    }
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

  // Interactive Guide mode waits for the human to actually click, type, or switch windows
  // before advancing to the next highlight.
  async function waitForHumanGuideAction({ beforeFrame, signal, maxWaitMs = 90_000, pollMs = 120 }) {
    const startMs = Date.now();
    // Brief grace window so clicking OmniTask's own Run button never falsely triggers Step 1.
    await wait(250);
    if (signal?.aborted) return { kind: "aborted" };

    const baselineHands = motor.safety.snapshotHands ? motor.safety.snapshotHands() : { clicks: null, strokes: null };
    const hasHandCounters = baselineHands.clicks != null || baselineHands.strokes != null;
    const beforeTitle = beforeFrame?.activeWindow?.title || "";
    const beforeHandle = beforeFrame?.activeWindow?.handle || "";

    while (Date.now() - startMs < maxWaitMs) {
      if (signal?.aborted) return { kind: "aborted" };
      await wait(pollMs);
      if (signal?.aborted) return { kind: "aborted" };

      if (hasHandCounters && motor.safety.checkTakeover?.(baselineHands)) {
        // Wait briefly for mouse release & OS repaint so the next observation sees the new state.
        await wait(280);
        if (signal?.aborted) return { kind: "aborted" };
        if (
          typeof motor.waitForFrameChange === "function" &&
          (beforeFrame?.captureMode === "dxgi-stream" ||
            beforeFrame?.captureMode === "capturer-fallback" ||
            motor.liveScreen?.isActive?.())
        ) {
          const settled = await motor.waitForFrameChange(beforeFrame, {
            maxWaitMs: 650,
            pollMs: 55,
            settleMs: 110,
            includeControls: true,
            signal,
          });
          return { kind: "acted", trigger: "user-input", frame: settled.frame };
        }
        return { kind: "acted", trigger: "user-input", frame: null };
      }

      if (motor.apps?.getActiveWindow && (beforeTitle || beforeHandle)) {
        const win = await motor.apps.getActiveWindow().catch(() => null);
        if (win && (win.title !== beforeTitle || (beforeHandle && win.handle !== beforeHandle))) {
          await wait(160);
          return { kind: "acted", trigger: "window-change", frame: null };
        }
      }

      // Fallback when native input counters are unavailable (e.g., headless tests or touch).
      if (!hasHandCounters && beforeFrame?.image && typeof motor.diffFrames === "function") {
        const nextFrame = await motor.captureScreen({ includeControls: true });
        if (nextFrame?.image && !motor.diffFrames(beforeFrame.image, nextFrame.image)) {
          return { kind: "acted", trigger: "screen-change", frame: nextFrame };
        }
      }
    }

    return { kind: "timeout" };
  }

  async function runLiveStreamJob({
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

      const liveKnowledge = formatKnowledgeForPrompt(
        searchKnowledge(memory, `${job.name} ${job.playbook?.goal || ""}`, { limit: 3 }),
        { maxChars: 650 },
      );
      const introPrompt = [
        `AUTONOMY MODE: ${autonomyMode.toUpperCase()}`,
        stageTracker?.hasStages()
          ? `STAGE PROGRESS (0/${stageTracker.stages.length} completed — call complete_stage for each stage, NEVER call finish_job early!):\nNOTE: Job title "${job.name}" may only describe Stage 1.\n${stageTracker.formatChecklist()}`
          : "",
        `JOB GOAL: ${job.playbook?.goal || job.name}`,
        liveKnowledge ? `BASELINE KNOWLEDGE:\n${liveKnowledge}` : "",
        `PLAYBOOK:\n${JSON.stringify(job.playbook, null, 2)}`,
        `PERMANENT LEARNED RULES:\n${formatRulesBlock(rules)}`,
        `WORKING MEMORY:\n${JSON.stringify(memory.memorySnapshot(run.id), null, 2)}`,
        `ACTIVE WINDOW: ${initialFrame.activeWindow?.title || "unknown"}`,
        /^omnitask\b/i.test(String(initialFrame.activeWindow?.title || ""))
          ? "WARNING: OmniTask itself is focused. Do NOT click OmniTask's Run/Stop/UI buttons — use OS shortcuts, launch_app, or focus_window."
          : "",
        `OS UTILITIES ALLOWED: ${job.allowOsUtilities ? "yes" : "no"}`,
        "Execute ALL stages step by step using the provided tools while watching the live screen stream.",
      ]
        .filter(Boolean)
        .join("\n\n");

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

          if (call.name === "complete_stage") {
            const newly = stageTracker?.markCompleted(args.stageIds) || [];
            if (stageTracker?.hasStages()) {
              memory.memorySet(run.id, job.id, "_stage_progress", stageTracker.snapshot());
              recordTrace(
                newly.length ? `Stage completed (${stageTracker.completed().length}/${stageTracker.stages.length})` : "Stage tracker checked",
                stageTracker.progressLabel(),
              );
            }
            responses.push({
              id: call.id,
              name: call.name,
              response: {
                ok: true,
                marked: newly,
                progress: stageTracker?.snapshot() || null,
                nextStage: stageTracker?.currentStage() || null,
              },
            });
            continue;
          }

          if (call.name === "finish_job") {
            const mustFinishStages =
              stageTracker?.hasStages() &&
              !stageTracker.allCompleted() &&
              (stageTracker.stages.length >= 2 || history.length === 0);
            if (mustFinishStages) {
              const cur = stageTracker.currentStage();
              const remCount = stageTracker.remaining().length;
              recordTrace(
                `Blocked early finish — ${remCount} stage(s) left`,
                `Next: ${stageTracker.progressLabel()}`,
              );
              responses.push({
                id: call.id,
                name: call.name,
                response: {
                  ok: false,
                  error: `Cannot finish yet: ${remCount} playbook stage(s) remain uncompleted. Next stage is Stage ${(cur?.index ?? 0) + 1}/${stageTracker.stages.length}: "${cur?.title || ""}". Execute it and call complete_stage before finish_job.`,
                  nextStage: cur,
                  progress: stageTracker.snapshot(),
                },
              });
              continue;
            }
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

          if (call.name === "web_search") {
            const execRes = await executeAction(
              job,
              { type: "web_search", query: args.query },
              autonomyMode,
              initialFrame,
              { llmConfig, runId: run.id },
            );
            recordTrace(
              execRes.researchResult?.cached ? "Research (cached memory)" : "Research (web -> memory)",
              String(args.query || "").slice(0, 80),
            );
            responses.push({
              id: call.id,
              name: call.name,
              response: {
                ok: execRes.ok,
                cached: !!execRes.researchResult?.cached,
                detail: execRes.detail,
              },
            });
            continue;
          }

          if (call.name === "desktop_action" || call.name === "os_utility") {
            const action = normalizeAction(args) || { ...args };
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
            const execRes = await executeAction(job, action, autonomyMode, beforeFrame, { llmConfig, runId: run.id });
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
    const stageTracker = createStageTracker(job.playbook);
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
    if (stageTracker.hasStages()) {
      memory.memorySet(run.id, jobId, "_stage_progress", stageTracker.snapshot());
    }
    const maxSteps = Math.max(
      1,
      job.maxSteps || 25,
      autonomyMode === "dry_run" ? stageTracker.stages.length * 2 + 2 : 0,
    );
    let recoveryHint = "";
    let failedAttempts = 0;
    let prematureDoneAttempts = 0;
    let lastPrematureStageId = null;
    let lastExecutedSig = "";
    let repeatSigCount = 0;
    const fastPathTriedStageIds = new Set();
    let trackedStageId = null;
    let trackedStageActions = [];
    const runtimePrefs = getRuntimePrefs?.() || {};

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
          stageTracker,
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
        const isLocalModel = ["ollama", "lmstudio", "local_gguf"].includes(llmConfig?.protocol);
        const beforeFrame = await motor.captureScreen({
          includeControls: true,
          includeOpenWindows: true,
          includeBadges: autonomyMode === "guide",
          annotateGrid: true,
          maxWidth: 1280,
          quality: isLocalModel ? 0.72 : 0.74,
        });
        recordTrace(
          `Step ${stepIndex + 1} · Frame ${beforeFrame.captureMode || "live"} · ${beforeFrame.captureMs ?? 0}ms`,
          `Active window: ${beforeFrame.activeWindow?.title || "Desktop"} · ${beforeFrame.controls?.length || 0} control(s)`,
        );

        const memEntries = memory.memorySnapshot(run.id);

        const curStage = stageTracker.currentStage();
        if (curStage?.id !== trackedStageId) {
          trackedStageId = curStage?.id || null;
          trackedStageActions = [];
        }
        const stageTag = stageTracker.hasStages()
          ? ` [${stageTracker.progressLabel()}]`
          : "";

        // Verified Fast-Path Procedure Replay: repeat proven deterministic stages with 0 LLM calls.
        if (
          (autonomyMode === "supervised" || autonomyMode === "autonomous") &&
          runtimePrefs.enableFastPath !== false &&
          stageTracker.hasStages() &&
          curStage &&
          !recoveryHint &&
          !fastPathTriedStageIds.has(curStage.id) &&
          typeof memory.getProcedure === "function"
        ) {
          const proc = memory.getProcedure(jobId, curStage.id);
          if (proc && proc.successCount >= 1 && proc.failCount < 2) {
            const resolvedActs = resolveProcedureActions(proc, beforeFrame);
            if (resolvedActs && resolvedActs.length > 0) {
              fastPathTriedStageIds.add(curStage.id);
              recordTrace(
                `Step ${stepIndex + 1}${stageTag} · Replaying cached fast-path`,
                `${resolvedActs.map((a) => a.type).join(" → ")} (0 LLM call)`,
              );
              await motor.liveScreen?.markBaseline?.();
              const fpExecuted = [];
              let fpExecRes = { ok: true, detail: "Fast-path replayed." };
              let fpDenied = false;

              for (let bi = 0; bi < resolvedActs.length; bi++) {
                if (motor.safety.isAborted()) break;
                const fpAct = resolvedActs[bi];
                if (requiresConfirmation(autonomyMode, fpAct, `Fast-path replay for ${curStage.title}`)) {
                  const approved = await motor.safety.requestConfirmation({
                    kind: "custom",
                    title: `Approve ${fpAct.type}: ${fpAct.targetLabel || fpAct.text || fpAct.to || fpAct.path || ""}`.trim(),
                    details: `Cached fast-path replay for stage: ${curStage.title}`,
                    previewImage: beforeFrame.image,
                    riskLevel: "high",
                    signal: motor.safety.getSignal(),
                  });
                  if (!approved) {
                    fpDenied = true;
                    break;
                  }
                }
                fpExecRes = await executeAction(job, fpAct, autonomyMode, beforeFrame, {
                  llmConfig,
                  runId: run.id,
                });
                fpExecuted.push(fpAct);
                if (fpExecRes.utilityResult !== undefined) {
                  memory.memorySet(run.id, jobId, "_last_utility_result", fpExecRes.utilityResult);
                }
                if (!fpExecRes.ok) break;
                if (bi + 1 < resolvedActs.length && !UTILITY_TYPES.has(fpAct.type)) {
                  const nextAct = resolvedActs[bi + 1];
                  if (fpAct.type === "launch_app" || fpAct.type === "focus_window") await wait(250);
                  else if (nextAct.type === "type") await wait(120);
                  else await wait(80);
                }
              }

              if (fpDenied) {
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

              if (motor.safety.isAborted()) {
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

              const fpGui = fpExecuted.filter((a) => !UTILITY_TYPES.has(a.type));
              const fpAllUtil = fpExecuted.length > 0 && fpGui.length === 0;
              let fpAfter = beforeFrame;
              let fpWaitedMs = 0;
              if (!fpAllUtil && fpGui.length > 0) {
                const waitRes = await waitAfterGuiActions({
                  actions: fpGui,
                  beforeFrame,
                  signal: motor.safety.getSignal(),
                });
                fpAfter = waitRes.frame;
                fpWaitedMs = waitRes.waitedMs;
              }
              const fpCheck = !fpExecRes.ok
                ? { ok: false, detail: fpExecRes.detail }
                : fpAllUtil
                  ? { ok: true, detail: fpExecRes.detail }
                  : verifyTransition({
                      action: fpExecuted[fpExecuted.length - 1] || resolvedActs[0],
                      beforeFrame,
                      afterFrame: fpAfter,
                      motor,
                      expectedPostcondition: curStage.verifyCondition,
                    });

              if (fpCheck.ok) {
                const elapsed = Date.now() - startedAt;
                memory.recordProcedureOutcome?.(jobId, curStage.id, true);
                stageTracker.markCompleted([curStage.id]);
                memory.memorySet(run.id, jobId, "_stage_progress", stageTracker.snapshot());
                const step = memory.addRunStep(run.id, {
                  stepIndex,
                  observeSummary: `${beforeFrame.captureMode || "live"} · cached fast-path`,
                  thinkReason: `Replayed verified shortcut for "${curStage.title}" (0 LLM call).`,
                  action: fpExecuted.length > 1 ? { type: "batch", actions: fpExecuted } : fpExecuted[0],
                  expectedPostcondition: curStage.verifyCondition || "",
                  verifyStatus: "verified",
                  verifyDetail: `${fpCheck.detail} [fast-path · ${elapsed}ms${fpWaitedMs ? ` · wait ${fpWaitedMs}ms` : ""} · 0 LLM call]`,
                  memorySnapshot: memory.memorySnapshot(run.id),
                  durationMs: elapsed,
                });
                history.push(step);
                recordTrace(
                  `Fast-path replay (${elapsed}ms, 0 LLM call)`,
                  `${curStage.title} verified`,
                );
                onEvent({ type: "step_completed", run, step });
                failedAttempts = 0;
                recoveryHint = "";
                trackedStageActions = [];

                if (stageTracker.allCompleted()) {
                  const doneSummary = `Completed all ${stageTracker.stages.length} stage(s) using verified fast-path memory.`;
                  const doneRun = memory.updateRun(run.id, {
                    status: "completed",
                    summary: doneSummary,
                  });
                  memory.addMessage(jobId, {
                    role: "assistant",
                    kind: "execution_event",
                    content: doneSummary,
                    metadata: {
                      runId: run.id,
                      status: "completed",
                      steps: history.length,
                      durationMs: Date.now() - runStartMs,
                      trace,
                    },
                  });
                  onEvent({ type: "run_finished", run: doneRun, job });
                  return { run: doneRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
                }
                continue;
              }

              // Fast-path missed — record failure and fall through cleanly to AI reasoning on this step.
              memory.recordProcedureOutcome?.(jobId, curStage.id, false);
              recordTrace(
                "Fast-path missed — switching to AI reasoning",
                fpCheck.detail || curStage.title,
              );
              recoveryHint = `Cached shortcut for "${curStage.title}" did not match current screen (${fpCheck.detail}). Adapt with live vision.`;
            }
          }
        }

        // 2. THINK
        recordTrace(
          `Step ${stepIndex + 1}${stageTag} · Thinking`,
          llmConfig?.model ? `${llmConfig.protocol} / ${llmConfig.model}` : "Local simulation",
        );
        let decision = null;
        if (!llmConfig?.protocol || !llmConfig?.model) {
          if (autonomyMode === "dry_run") {
            const stage = curStage;
            decision = {
              observation: `Active window: ${beforeFrame.activeWindow?.title || "Desktop"}.`,
              reasoning: stage
                ? `Dry-run simulation of Stage ${stage.index + 1}/${stageTracker.stages.length}: ${stage.title}.`
                : "Dry-run plan complete (all stages simulated without touching the OS).",
              expectedPostcondition: stage?.verifyCondition || "Complete",
              stageStatus: stage ? "completed" : "in_progress",
              completedStageIds: stage ? [stage.id] : [],
              memoryOps: [],
              action: stage
                ? { type: "wait", targetLabel: stage.title, summary: stage.guidance }
                : { type: "done", summary: `Dry-run simulated all ${stageTracker.stages.length} playbook stage(s) without touching the OS.` },
            };
          } else if (autonomyMode === "guide") {
            const stage = curStage;
            decision = {
              observation: `Active window: ${beforeFrame.activeWindow?.title || "Desktop"}.`,
              reasoning: stage
                ? `Stage ${stage.index + 1}/${stageTracker.stages.length}: ${stage.title} — ${stage.guidance || stage.intent || "Perform this step on screen."}`
                : stageTracker.hasStages()
                  ? `All ${stageTracker.stages.length} playbook stage(s) guided.`
                  : "No model or playbook stages configured yet. Teach this job or connect a model in Settings.",
              expectedPostcondition: stage?.verifyCondition || "",
              stageStatus: stage ? "completed" : "in_progress",
              completedStageIds: stage ? [stage.id] : [],
              action: stage
                ? { type: "wait", targetLabel: `Stage ${stage.index + 1}/${stageTracker.stages.length}: ${stage.title}` }
                : { type: "done", summary: `Guided through ${stageTracker.stages.length} playbook stage(s).` },
            };
          } else {
            throw Error("Configure a local or cloud model endpoint in Settings before running this job.");
          }
        } else {
          const knowledgeHits = searchKnowledge(
            memory,
            `${job.name} ${job.playbook?.goal || ""} ${curStage?.title || ""} ${curStage?.intent || ""}`,
            { limit: 3, recordUse: stepIndex === 0 },
          );
          const knowledgeBlock = formatKnowledgeForPrompt(knowledgeHits, { maxChars: 650 });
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
                stageTracker,
                knowledgeBlock,
              }),
            },
          ];
          const llmImage = beforeFrame.annotatedImage || beforeFrame.image;
          if (llmImage) {
            userContent.push({ type: "image_url", image_url: { url: llmImage } });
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
                maxTokens: 768,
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
            typeof llmRes === "object" && (llmRes?.action || Array.isArray(llmRes?.actions) || llmRes?.type)
              ? llmRes
              : extractJsonObject(llmRes?.text || "");

          // One-shot automatic repair retry instead of crashing on malformed/truncated JSON.
          if ((!decision || normalizeDecisionActions(decision).length === 0) && !llmConfig.overrideComplete && !motor.safety.isAborted()) {
            recordTrace(`Step ${stepIndex + 1} · Repairing response format`);
            const repairRes = await motor.llm.complete({
              ...llmConfig,
              jsonMode: true,
              maxTokens: 384,
              maxRetries: 0,
              signal: motor.safety.getSignal(),
              messages: [
                { role: "system", content: RUNTIME_SYSTEM_PROMPT },
                {
                  role: "user",
                  content: [
                    {
                      type: "text",
                      text:
                        buildStepPrompt({
                          job,
                          rules,
                          memoryEntries: memEntries,
                          history,
                          frame: beforeFrame,
                          recoveryHint: "Your previous reply had invalid JSON or missing actions[]. Return ONLY valid JSON with a non-empty actions array.",
                          autonomyMode,
                          stageTracker,
                        }),
                    },
                  ],
                },
              ],
            });
            decision = extractJsonObject(repairRes?.text || "");
          }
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

        const decisionReason = String(decision.reasoning || decision.thought || "").trim();
        const decisionMem = Array.isArray(decision.memoryOps) ? decision.memoryOps : decision.mem;
        const decisionDoneStages = Array.isArray(decision.completedStageIds)
          ? decision.completedStageIds
          : Array.isArray(decision.doneStages)
            ? decision.doneStages
            : [];
        const markedCurrentDoneByIds = !!(curStage && decisionDoneStages.includes(curStage.id));

        applyMemoryOps(memory, run.id, jobId, decisionMem);
        const action = plannedActions[0];

        // Update deterministic stage tracker from explicit model markers (never blindly on done).
        if (stageTracker.hasStages()) {
          if (decisionDoneStages.length > 0) {
            const newly = stageTracker.markCompleted(decisionDoneStages);
            if (newly.length) {
              memory.memorySet(run.id, jobId, "_stage_progress", stageTracker.snapshot());
              recordTrace(
                `Stage progress: ${stageTracker.completed().length}/${stageTracker.stages.length}`,
                stageTracker.progressLabel(),
              );
              prematureDoneAttempts = 0;
              lastPrematureStageId = null;
            }
          } else if (decision.stageStatus === "completed" && action.type !== "done") {
            // In supervised/autonomous modes we wait until verification passes before advancing the stage.
            if (autonomyMode === "dry_run" || autonomyMode === "guide") {
              const newly = stageTracker.markCompleted();
              if (newly.length) {
                memory.memorySet(run.id, jobId, "_stage_progress", stageTracker.snapshot());
                prematureDoneAttempts = 0;
                lastPrematureStageId = null;
              }
            }
          }
        }

        const postMem = memory.memorySnapshot(run.id);
        recordTrace(
          plannedActions.length > 1
            ? `Step ${stepIndex + 1} · Decision: batch(${plannedActions.map((a) => a.type).join(" → ")})`
            : `Step ${stepIndex + 1} · Decision: ${action.type}`,
          decisionReason || decision.observation || "",
        );

        // Terminal actions
        if (action.type === "done") {
          const mustFinishStages =
            stageTracker.hasStages() &&
            !stageTracker.allCompleted() &&
            (stageTracker.stages.length >= 2 ||
              !history.some((h) => ["verified", "recovered", "simulated", "guided"].includes(h.verifyStatus)));

          if (mustFinishStages) {
            const pendingStage = stageTracker.currentStage();
            const pendingCount = stageTracker.remaining().length;
            if (lastPrematureStageId === pendingStage?.id) prematureDoneAttempts++;
            else {
              lastPrematureStageId = pendingStage?.id || null;
              prematureDoneAttempts = 1;
            }

            const msg =
              `Refused early completion: ${pendingCount}/${stageTracker.stages.length} stage(s) remain. ` +
              `Next stage is Stage ${(pendingStage?.index ?? 0) + 1}/${stageTracker.stages.length}: "${pendingStage?.title || ""}".`;
            recordTrace("Blocked early done", msg);

            if (prematureDoneAttempts >= 3) {
              const incident = logIncident({
                memory,
                screenshotsDir,
                runId: run.id,
                jobId,
                stepIndex,
                title: `Stopped early: model tried to finish with ${pendingCount} uncompleted stage(s) (next: ${pendingStage?.title || ""}).`,
                context: {
                  stageProgress: stageTracker.snapshot(),
                  observation: decision.observation,
                  reasoning: decisionReason,
                  memory: postMem,
                },
                screenshotDataUrl: beforeFrame.image,
              });
              const failedRun = memory.updateRun(run.id, {
                status: "failed",
                summary: incident.title,
                errorMessage: incident.title,
              });
              memory.addMessage(jobId, {
                role: "assistant",
                kind: "execution_event",
                content: incident.title,
                metadata: { runId: run.id, status: "failed", durationMs: Date.now() - runStartMs, trace },
              });
              onEvent({ type: "run_finished", run: failedRun, job, incident });
              return { run: failedRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
            }

            recoveryHint =
              `DO NOT return "done" yet! Only ${stageTracker.completed().length}/${stageTracker.stages.length} stage(s) are completed. ` +
              `Continue with Stage ${(pendingStage?.index ?? 0) + 1}/${stageTracker.stages.length}: "${pendingStage?.title || ""}" ` +
              `(Intent: ${pendingStage?.intent || ""}; Verify: ${pendingStage?.verifyCondition || ""}). ` +
              `Set "stageStatus": "completed" only once verified (or include already-completed stage IDs in "completedStageIds").`;

            const step = memory.addRunStep(run.id, {
              stepIndex,
              observeSummary: decision.observation || "",
              thinkReason: decisionReason || "",
              action,
              expectedPostcondition: decision.expectedPostcondition || "",
              verifyStatus: "failed",
              verifyDetail: msg,
              memorySnapshot: postMem,
              durationMs: Date.now() - startedAt,
            });
            history.push(step);
            onEvent({ type: "step_completed", run, step });
            continue;
          }

          const step = memory.addRunStep(run.id, {
            stepIndex,
            observeSummary: decision.observation || "",
            thinkReason: decisionReason || "",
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
            title: action.summary || decisionReason || "Job reported an obstacle",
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
        let recordedAction = plannedActions.length > 1 ? { type: "batch", actions: plannedActions } : action;

        if (autonomyMode === "guide") {
          const activeStage = curStage;
          const prefix = activeStage
            ? `Stage ${activeStage.index + 1}/${stageTracker.stages.length} · `
            : "";
          const label = `${prefix}${action.targetLabel || decisionReason || action.type}`.slice(0, 140);

          // Always clear previous Guide box before placing the new centered highlight.
          motor.pointer.clearMarks();
          if (Number.isFinite(action.x) && Number.isFinite(action.y)) {
            const boxW = 64;
            const boxH = 44;
            motor.pointer.highlight({
              action: "box",
              x: Math.max(0, Math.min(1000 - boxW, Number(action.x) - boxW / 2)),
              y: Math.max(0, Math.min(1000 - boxH, Number(action.y) - boxH / 2)),
              w: boxW,
              h: boxH,
              text: label,
            });
          } else {
            motor.pointer.highlight({
              action: "label",
              x: 500,
              y: 120,
              text: `${label} (Esc to exit Guide)`,
            });
          }

          verifyStatus = "guided";
          verifyDetail = `Waiting for you to perform: ${label}`;
          recordTrace("Guide · waiting for your action", label);

          const step = memory.addRunStep(run.id, {
            stepIndex,
            observeSummary: decision.observation || "",
            thinkReason: decisionReason || "",
            action,
            expectedPostcondition: decision.expectedPostcondition || "",
            verifyStatus,
            verifyDetail,
            memorySnapshot: postMem,
            durationMs: Date.now() - startedAt,
          });
          history.push(step);
          onEvent({ type: "step_completed", run, step });

          // Wait for the human to click/type/switch windows before guiding the next stage.
          const humanWait = await waitForHumanGuideAction({
            beforeFrame,
            signal: motor.safety.getSignal(),
            maxWaitMs: 90_000,
          });

          if (humanWait.kind === "aborted" || motor.safety.isAborted()) {
            const stopped = memory.updateRun(run.id, {
              status: "stopped",
              summary: motor.safety.getAbortReason() || "Guide stopped by user (Esc).",
            });
            memory.addMessage(jobId, {
              role: "assistant",
              kind: "execution_event",
              content: stopped.summary,
              metadata: { runId: run.id, status: "stopped", steps: history.length, durationMs: Date.now() - runStartMs, trace },
            });
            onEvent({ type: "run_finished", run: stopped, job });
            return { run: stopped, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
          }

          if (humanWait.kind === "timeout") {
            preserveGuideOverlay = true;
            const paused = memory.updateRun(run.id, {
              status: "stopped",
              summary: `Guide paused waiting on ${label}. Click Run to resume.`,
            });
            memory.addMessage(jobId, {
              role: "assistant",
              kind: "execution_event",
              content: paused.summary,
              metadata: { runId: run.id, status: "stopped", steps: history.length, durationMs: Date.now() - runStartMs, trace },
            });
            onEvent({ type: "run_finished", run: paused, job });
            return { run: paused, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
          }

          // Human acted! Clear the old highlight and advance directly to the next step/stage.
          motor.pointer.clearMarks();
          recordTrace(
            `Step ${stepIndex + 1} · Detected your action (${humanWait.trigger})`,
            stageTracker.hasStages() ? `Next: ${stageTracker.progressLabel()}` : "Observing next step",
          );
          recoveryHint = "";
          prematureDoneAttempts = 0;

          if (stageTracker.hasStages() && stageTracker.allCompleted()) {
            const doneRun = memory.updateRun(run.id, {
              status: "completed",
              summary: `Guided all ${stageTracker.stages.length} playbook stage(s).`,
            });
            memory.addMessage(jobId, {
              role: "assistant",
              kind: "execution_event",
              content: doneRun.summary,
              metadata: { runId: run.id, status: "completed", steps: history.length, durationMs: Date.now() - runStartMs, trace },
            });
            onEvent({ type: "run_finished", run: doneRun, job });
            return { run: doneRun, steps: history, incidents: memory.listIncidents({ runId: run.id }) };
          }
          continue;
        } else if (autonomyMode === "dry_run") {
          verifyStatus = "simulated";
          verifyDetail = `Simulated ${action.type}${action.targetLabel ? ` (${action.targetLabel})` : ""} without touching OS.`;
          prematureDoneAttempts = 0;
          // Generous cap so multi-stage playbooks simulate cleanly without looping forever.
          const cap = Math.max(4, stageTracker.stages.length * 2 + 2);
          if (stepIndex + 1 >= cap) {
            const step = memory.addRunStep(run.id, {
              stepIndex,
              observeSummary: decision.observation || "",
              thinkReason: decisionReason || "",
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
              summary: `Dry-run simulated ${history.length} step(s) (${stageTracker.completed().length}/${stageTracker.stages.length} stage(s)) without touching the OS.`,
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
            if (requiresConfirmation(autonomyMode, batchAct, decisionReason)) {
              const approved = await motor.safety.requestConfirmation({
                kind: batchAct.type === "utility_exec" ? "utility" : "custom",
                title: `Approve ${batchAct.type}: ${batchAct.targetLabel || batchAct.text || batchAct.to || batchAct.path || ""}`.trim(),
                details: decisionReason,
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

            lastExecRes = await executeAction(job, batchAct, autonomyMode, beforeFrame, {
              llmConfig,
              runId: run.id,
            });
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
              // Pause after pressing Enter following a typed URL so the page loads before the next action.
              const prevAct = bi > 0 ? nonTerminalActions[bi - 1] : null;
              if (
                batchAct.type === "press" &&
                /^enter$/i.test(String(batchAct.text || "").trim()) &&
                prevAct?.type === "type" &&
                /^https?:\/\//i.test(String(prevAct.text || "").trim())
              ) {
                recordTrace("Batch paused after navigation", "Waiting to observe loaded page");
                break;
              }
              const nextAct = nonTerminalActions[bi + 1];
              // Give Start Menu / address bar / clicked inputs just enough time to accept keystrokes.
              const chord = String(batchAct.text || "").toLowerCase();
              if (batchAct.type === "press" && (chord === "meta" || chord === "super" || chord === "win")) {
                await wait(350);
              } else if (nextAct.type === "type") {
                await wait(140);
              } else {
                await wait(80);
              }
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

          const guiActions = executedActions.filter((a) => !UTILITY_TYPES.has(a.type) && a.type !== "web_search");
          const allUtilities = executedActions.length > 0 && guiActions.length === 0;
          // Store ONLY actions that actually executed so RECENT history never misleads the model.
          recordedAction =
            executedActions.length > 1
              ? { type: "batch", actions: executedActions }
              : executedActions[0] || action;
          const skippedCount = Math.max(0, nonTerminalActions.length - executedActions.length);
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
            const skippedNote =
              skippedCount > 0
                ? ` (ran ${executedActions.length}/${nonTerminalActions.length}; skipped rest to re-observe screen)`
                : "";
            const redirectNote = lastExecRes.redirectedToFocus ? ` ${lastExecRes.detail}` : "";
            verifyDetail = `${check.detail}${redirectNote}${skippedNote}${batchNote}`;
            failedAttempts = 0;
            prematureDoneAttempts = 0;
            lastPrematureStageId = null;
            recoveryHint = "";

            // Anti-loop guard: alert the model when it repeats the exact same step back-to-back.
            const sig = actionSignature(executedActions);
            if (sig && sig === lastExecutedSig) repeatSigCount++;
            else {
              lastExecutedSig = sig;
              repeatSigCount = 0;
            }
            const isBrowsingScroll = executedActions.every((a) => a.type === "scroll" || a.type === "wait");
            if (repeatSigCount >= (isBrowsingScroll ? 4 : 1)) {
              recoveryHint =
                `LOOP ALERT: You just ran ${summarizeAction(recordedAction)} ${repeatSigCount + 1}x in a row. ` +
                `Do NOT repeat it again — observe the current screen carefully and take a DIFFERENT human step (scroll to read more, click a link/Show more button, switch window, save facts to mem, or report incident if blocked).`;
              recordTrace("Loop guard triggered", summarizeAction(recordedAction));
            }

            const boundActions = bindSemanticActions(executedActions, beforeFrame);
            if (curStage && boundActions.length > 0) {
              trackedStageActions = [...trackedStageActions, ...boundActions].slice(-MAX_BATCH_ACTIONS);
            }

            const stageCompletedNow =
              stageTracker.hasStages() &&
              (decision.stageStatus === "completed" || markedCurrentDoneByIds);
            if (stageCompletedNow && curStage) {
              const newly = stageTracker.markCompleted([curStage.id]);
              if (newly.length) {
                memory.memorySet(run.id, jobId, "_stage_progress", stageTracker.snapshot());
                recordTrace(
                  `Stage completed (${stageTracker.completed().length}/${stageTracker.stages.length})`,
                  stageTracker.progressLabel(),
                );
              }
              if (
                typeof memory.saveProcedure === "function" &&
                trackedStageActions.length > 0 &&
                !executedActions.some((a) => NON_CACHEABLE_ACTIONS.has(a.type))
              ) {
                const winHint = String(beforeFrame.activeWindow?.title || "")
                  .split(/\s[-—|]\s/)
                  .pop()
                  .trim();
                memory.saveProcedure({
                  jobId,
                  stageId: curStage.id,
                  windowHint: winHint,
                  actions: trackedStageActions,
                });
                trackedStageActions = [];
              }
            }

            if (
              trailingTerminal?.type === "done" &&
              executedActions.length === nonTerminalActions.length &&
              (stageTracker.allCompleted() || stageTracker.stages.length < 2)
            ) {
              const step = memory.addRunStep(run.id, {
                stepIndex,
                observeSummary: decision.observation || "",
                thinkReason: decisionReason || "",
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
                thinkReason: decisionReason || "",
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
          thinkReason: decisionReason || "",
          action: recordedAction,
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
  normalizeAction,
  normalizeDecisionActions,
  bindSemanticActions,
  resolveProcedureActions,
  summarizeAction,
  findMatchingOpenWindow,
};
