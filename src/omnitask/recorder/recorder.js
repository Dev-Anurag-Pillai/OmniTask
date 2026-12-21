const { startWin32InputHook } = require("./hook-win32");
const { createIntentCompiler } = require("./intent-compiler");

function createWatchRecorder({
  motor,
  memory,
  hookStarter = startWin32InputHook,
  onStatus = () => {},
} = {}) {
  const compiler = createIntentCompiler({ llm: motor?.llm, memory });
  let session = null;

  function isRecording() {
    return !!session;
  }

  function start(jobId) {
    if (session) throw Error("A recording session is already active.");
    const job = memory.getJob(jobId);
    if (!job) throw Error(`Job not found: ${jobId}`);

    const rec = memory.createRecording(jobId);
    const timeline = [];
    const startedAt = Date.now();
    let currentHook = null;

    session = {
      id: rec.id,
      jobId,
      startedAt,
      timeline,
      stopHook: () => currentHook?.stop?.(),
    };

    motor?.safety?.armEscape(() => {
      if (session) stopAndCompile().catch(() => {});
    });

    currentHook = hookStarter(async (rawEvent) => {
      if (!session) return;
      const activeWin = motor?.apps ? await motor.apps.getActiveWindow().catch(() => null) : null;
      const t = Date.now() - startedAt;

      if (rawEvent.type === "left_click" || rawEvent.type === "right_click") {
        const control = motor?.probeControlAt
          ? await motor.probeControlAt({ x: rawEvent.x, y: rawEvent.y }).catch(() => null)
          : null;
        const shot = motor?.captureScreen
          ? await motor.captureScreen({ includeControls: false }).catch(() => null)
          : null;
        timeline.push({
          t,
          kind: "click",
          button: rawEvent.type === "right_click" ? "right" : "left",
          windowTitle: activeWin?.title || "",
          control: control ? { role: control.role, name: control.name } : null,
          afterImage: shot?.image || "",
        });
      } else if (rawEvent.type === "key") {
        // Privacy guard: ignore raw password entry or individual key dumps.
        // Group non-modifier activity as redacted burst hints unless narration clarifies.
        const last = timeline[timeline.length - 1];
        if (!last || last.kind !== "text_burst" || t - last.t > 2000) {
          timeline.push({
            t,
            kind: "text_burst",
            windowTitle: activeWin?.title || "",
            redacted: true,
          });
        } else {
          last.t = t;
        }
      }
      onStatus({ recording: true, jobId, eventCount: timeline.length });
    });

    onStatus({ recording: true, jobId, eventCount: 0 });
    return rec;
  }

  function appendEvent(event) {
    if (!session) throw Error("No active recording session.");
    const entry = {
      t: Date.now() - session.startedAt,
      ...event,
    };
    session.timeline.push(entry);
    onStatus({ recording: true, jobId: session.jobId, eventCount: session.timeline.length });
    return entry;
  }

  function appendNarration(text) {
    const clean = String(text || "").trim();
    if (!clean) return null;
    return appendEvent({ kind: "narration", text: clean });
  }

  async function stopAndCompile({ llmConfig } = {}) {
    if (!session) return null;
    const active = session;
    session = null;
    active.stopHook();
    motor?.safety?.disarmEscape();
    onStatus({ recording: false, jobId: active.jobId, eventCount: active.timeline.length });

    const { job, compiled } = await compiler.compileAndMerge({
      jobId: active.jobId,
      timeline: active.timeline,
      llmConfig,
    });

    const record = memory.updateRecording(active.id, {
      status: "completed",
      timeline: active.timeline,
      compiledStages: compiled.stages,
    });

    return { recording: record, job, compiled };
  }

  function cancel() {
    if (!session) return false;
    const active = session;
    session = null;
    active.stopHook();
    motor?.safety?.disarmEscape();
    memory.updateRecording(active.id, { status: "cancelled", timeline: active.timeline });
    onStatus({ recording: false, jobId: active.jobId, eventCount: 0 });
    return true;
  }

  return {
    start,
    appendEvent,
    appendNarration,
    stopAndCompile,
    cancel,
    isRecording,
  };
}

module.exports = { createWatchRecorder };
