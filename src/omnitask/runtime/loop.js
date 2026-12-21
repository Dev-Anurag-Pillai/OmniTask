const { setTimeout: delay } = require("node:timers/promises");
const { extractJsonObject } = require("../brain/skill-compiler");
const { requiresConfirmation } = require("./autonomy");
const { createOsUtilities } = require("./utilities");
const { verifyTransition } = require("./verifier");
const { logIncident, saveScreenshot } = require("./incident-log");

const RUNTIME_SYSTEM_PROMPT = `You are OmniTask's autonomous execution brain.
Execute ANY trained job across ANY desktop app, browser, spreadsheet, terminal, or remote session using the Observe -> Think -> Act -> Verify loop.
Follow the job's Living Skill Playbook, obey ALL permanent WHEN -> DO rules, and use working memory ops to track dynamic state across apps and loops.

You can interact via:
- Real desktop GUI input: click/double_click/right_click/drag/scroll (0-1000 screen coordinates), type (text), press (keyboard shortcut or single key like "meta", "meta+i", "ctrl+l", "enter", "escape").
- Window & app actions: focus_window (title substring), launch_app (OS alias like "settings", "calculator", "notes", "files", URI like "ms-settings:", or executable path like "notepad.exe").
- Optional OS file/clipboard utilities (ONLY when OS UTILITIES ALLOWED is "yes"): clipboard_read, clipboard_write, fs_list (path), fs_read_text (path), fs_mkdir (path), fs_write_text (path, text), fs_append_text (path, text), fs_move (from, to), utility_exec (program, args).
- When an action opens an app or navigates, verify the active window/screen updated on the next step before finishing with type "done".

Respond ONLY with valid JSON:
{
  "observation": "Concise summary of what is visible on screen right now",
  "reasoning": "Why this exact next step advances the goal (note any permanent rules applied)",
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
  }
}`;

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
        recordTrace(`Step ${stepIndex + 1} · Observing screen`);
        const beforeFrame = await motor.captureScreen({
          includeControls: true,
          includeBadges: autonomyMode === "guide",
        });
        recordTrace(
          `Step ${stepIndex + 1} · Captured ${beforeFrame.bounds?.width || "?"}×${beforeFrame.bounds?.height || "?"}`,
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
            typeof llmRes === "object" && llmRes?.action
              ? llmRes
              : extractJsonObject(llmRes?.text || "");
        }

        if (!decision || !decision.action || !decision.action.type) {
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
        const action = decision.action;
        recordTrace(
          `Step ${stepIndex + 1} · Decision: ${action.type}`,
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
          if (requiresConfirmation(autonomyMode, action, decision.reasoning)) {
            const approved = await motor.safety.requestConfirmation({
              kind: action.type === "utility_exec" ? "utility" : "custom",
              title: `Approve ${action.type}: ${action.targetLabel || action.text || action.to || action.path || ""}`.trim(),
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

          const execRes = await executeAction(job, action, autonomyMode, beforeFrame);
          if (execRes.utilityResult !== undefined) {
            memory.memorySet(run.id, jobId, "_last_utility_result", execRes.utilityResult);
          }

          // Smart settle wait so Windows finishes painting/launching before verification.
          const isUtility = [
            "clipboard_read",
            "clipboard_write",
            "fs_list",
            "fs_read_text",
            "fs_mkdir",
            "fs_write_text",
            "fs_append_text",
            "fs_move",
            "utility_exec",
          ].includes(action.type);
          let afterFrame = beforeFrame;
          if (!isUtility) {
            if (action.type === "launch_app" || action.type === "focus_window") {
              await wait(1200);
            } else if (["click", "double_click", "right_click", "drag", "press"].includes(action.type)) {
              await wait(500);
            } else if (["type", "scroll"].includes(action.type)) {
              await wait(300);
            }
            afterFrame = await motor.captureScreen({ includeControls: true });
          }

          // 4. VERIFY & SELF-HEAL
          const check = !execRes.ok
            ? { ok: false, status: "failed", detail: execRes.detail }
            : isUtility
              ? { ok: true, status: "verified", detail: execRes.detail }
              : verifyTransition({
                  action,
                  beforeFrame,
                  afterFrame,
                  motor,
                  expectedPostcondition: decision.expectedPostcondition,
                });

          if (check.ok) {
            verifyStatus = failedAttempts > 0 ? "recovered" : "verified";
            verifyDetail = check.detail;
            failedAttempts = 0;
            recoveryHint = "";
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
          action,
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

module.exports = { createAutonomousRuntime, RUNTIME_SYSTEM_PROMPT };
