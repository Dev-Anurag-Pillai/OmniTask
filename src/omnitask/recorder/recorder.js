const { startWin32InputHook } = require("./hook-win32");
const { createIntentCompiler } = require("./intent-compiler");

function createWatchRecorder({
  motor,
  memory,
  hookStarter = startWin32InputHook,
  getLlmConfig = () => ({}),
  onStatus = () => {},
} = {}) {
  const compiler = createIntentCompiler({ llm: motor?.llm, memory });
  let session = null;
  let stopPromise = null;

  function isRecording() {
    return !!session;
  }

  function start(jobId) {
    if (session) return { id: session.id, jobId: session.jobId, status: "recording" };
    const job = memory.getJob(jobId);
    if (!job) throw Error(`Job not found: ${jobId}`);

    const rec = memory.createRecording(jobId);
    const timeline = [];
    const startedAt = Date.now();
    let currentHook = null;
    let capturing = false;

    const currentSession = {
      id: rec.id,
      jobId,
      startedAt,
      timeline,
      stopHook: () => currentHook?.stop?.(),
    };
    session = currentSession;

    motor?.safety?.armEscape(() => {
      if (session === currentSession) {
        stopAndCompile({ llmConfig: getLlmConfig() }).catch(() => {});
      }
    });

    currentHook = hookStarter(async (rawEvent) => {
      if (session !== currentSession) return;
      if (rawEvent?.type === "ready") return;
      if (rawEvent?.type === "escape") {
        stopAndCompile({ llmConfig: getLlmConfig() }).catch(() => {});
        return;
      }

      const t = Date.now() - startedAt;
      if (rawEvent.type === "left_click" || rawEvent.type === "right_click") {
        // Record immediately without stalling behind slow screen captures.
        const entry = {
          t,
          kind: "click",
          button: rawEvent.type === "right_click" ? "right" : "left",
          windowTitle: "",
          control: null,
          afterImage: "",
        };
        timeline.push(entry);
        onStatus({ recording: true, jobId, eventCount: timeline.length });

        if (!capturing) {
          capturing = true;
          try {
            const activeWin = motor?.apps
              ? await motor.apps.getActiveWindow().catch(() => null)
              : null;
            if (activeWin?.title) entry.windowTitle = activeWin.title;
            if (session !== currentSession) return;
            const control = motor?.probeControlAt
              ? await motor.probeControlAt({ x: rawEvent.x, y: rawEvent.y }).catch(() => null)
              : null;
            if (control) entry.control = { role: control.role, name: control.name };
            if (session !== currentSession) return;
            const shot = motor?.captureScreen
              ? await motor.captureScreen({ includeControls: false }).catch(() => null)
              : null;
            if (shot?.image) entry.afterImage = shot.image;
          } finally {
            capturing = false;
          }
        }
      } else if (rawEvent.type === "key") {
        const activeWin = motor?.apps
          ? await motor.apps.getActiveWindow().catch(() => null)
          : null;
        if (session !== currentSession) return;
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
        onStatus({ recording: true, jobId, eventCount: timeline.length });
      }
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
    if (stopPromise) return stopPromise;
    if (!session) {
      onStatus({ recording: false, compiling: false, eventCount: 0 });
      return null;
    }

    const active = session;
    // Detach immediately so UI Eye toggle and Escape ALWAYS exit recording instantaneously.
    session = null;
    active.stopHook();
    motor?.safety?.disarmEscape();
    onStatus({
      recording: false,
      compiling: true,
      jobId: active.jobId,
      eventCount: active.timeline.length,
    });

    stopPromise = (async () => {
      try {
        const cfg = llmConfig !== undefined ? llmConfig : getLlmConfig();
        const isLocal = cfg && ["ollama", "lmstudio", "local_gguf"].includes(cfg.protocol);
        const effectiveCfg =
          cfg && cfg.protocol && cfg.model
            ? { ...cfg, timeoutMs: isLocal ? 60_000 : 20_000, maxRetries: 0 }
            : undefined;
        const { job, compiled } = await compiler.compileAndMerge({
          jobId: active.jobId,
          timeline: active.timeline,
          llmConfig: effectiveCfg,
        });
        const record = memory.updateRecording(active.id, {
          status: "completed",
          timeline: active.timeline,
          compiledStages: compiled.stages,
        });
        return { recording: record, job, compiled };
      } finally {
        stopPromise = null;
        onStatus({
          recording: false,
          compiling: false,
          jobId: active.jobId,
          eventCount: active.timeline.length,
        });
      }
    })();

    return stopPromise;
  }

  function cancel() {
    if (!session) {
      onStatus({ recording: false, compiling: false, eventCount: 0 });
      return false;
    }
    const active = session;
    session = null;
    active.stopHook();
    motor?.safety?.disarmEscape();
    memory.updateRecording(active.id, { status: "cancelled", timeline: active.timeline });
    onStatus({ recording: false, compiling: false, jobId: active.jobId, eventCount: 0 });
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
