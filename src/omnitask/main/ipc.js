const { ipcMain, dialog } = require("electron");
const fs = require("node:fs");
const { listProtocols, DEFAULT_INTERACTION_PREFS, normalizeInteractionPrefs } = require("../motor");
const { exportJobBundle, importJobBundle, exportJobMarkdown } = require("../brain/portability");

function registerIpcHandlers({
  app,
  shell,
  motor,
  memory,
  researcher,
  skillForge,
  compiler,
  coaching,
  runtime,
  scheduler,
  recorder,
  secrets,
  profileManager,
  resolveRoleConfig,
  getLlmConfig,
  toggleOmniBar,
  focusStudio,
  broadcast,
  setLoginItem,
} = {}) {
  const handle = (channel, fn) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (_event, payload) => {
      try {
        return { ok: true, data: await fn(payload || {}) };
      } catch (err) {
        return { ok: false, error: err?.message || "Unexpected error." };
      }
    });
  };

  // App state & navigation
  handle("omnitask:bootstrap", async () => {
    const audioStatus = await motor.audio.status().catch(() => ({
      available: false,
      mode: "web-speech-fallback",
      endpoint: "",
      message: "Using built-in microphone dictation fallback.",
    }));
    const llmCfg = getLlmConfig({ redactKey: true });
    const routing = profileManager?.getRoutingSummary?.() || {
      profiles: [],
      roles: { standard: "", live: "", reasoning: "", fallback: "" },
      roleMeta: [],
    };
    return {
      version: app.getVersion(),
      platform: process.platform,
      jobs: memory.listJobs(),
      schedules: memory.listSchedules(),
      runs: memory.listRuns({ limit: 80 }),
      incidents: memory.listIncidents(),
      schedulerStatus: scheduler.getStatus(),
      recording: recorder.isRecording(),
      protocols: listProtocols(),
      llmConfig: llmCfg,
      llmProfiles: routing.profiles,
      llmRoles: routing.roles,
      roleMeta: routing.roleMeta,
      skillsDir: skillForge?.skillsDir || "",
      audioStatus,
      settings: {
        theme: memory.getSetting("theme", "dark"),
        hotkey: memory.getSetting("hotkey", "CommandOrControl+Shift+Space"),
        startAtLogin: memory.getSetting("startAtLogin", false),
        schedulerPaused: memory.getSetting("schedulerPaused", false),
        whisperPort: memory.getSetting("whisperPort", 8178),
        defaultAutonomyMode: memory.getSetting("defaultAutonomyMode", "supervised"),
        defaultExecutionMode: memory.getSetting("defaultExecutionMode", "standard"),
        hasCompletedOnboarding: memory.getSetting("hasCompletedOnboarding", false),
        hideWindowDuringRuns: memory.getSetting("hideWindowDuringRuns", false),
        allowWebResearch: memory.getSetting("allowWebResearch", true),
        enableFastPath: memory.getSetting("enableFastPath", true),
        allowAutoFallback: memory.getSetting("allowAutoFallback", true),
        allowSelfBuiltSkills: memory.getSetting("allowSelfBuiltSkills", true),
        interactionPrefs: normalizeInteractionPrefs(
          memory.getSetting("interactionPrefs", DEFAULT_INTERACTION_PREFS),
        ),
      },
    };
  });

  handle("omnitask:window:toggle-omnibar", () => {
    toggleOmniBar?.();
    return true;
  });

  handle("omnitask:window:focus-studio", () => {
    focusStudio?.();
    return true;
  });

  // Jobs & Playbooks
  handle("omnitask:jobs:list", ({ search } = {}) => memory.listJobs(search));
  handle("omnitask:jobs:create", (input) => memory.createJob(input));
  handle("omnitask:jobs:get", ({ jobId }) => ({
    job: memory.getJob(jobId),
    messages: memory.listMessages(jobId),
    rules: memory.listRules(jobId, { includeInactive: true }),
    schedules: memory.listSchedules({ jobId }),
    workingMemory: memory.getLatestWorkingMemory(jobId),
    runs: memory.listRuns({ jobId, limit: 30 }),
    incidents: memory.listIncidents({ jobId }),
  }));
  handle("omnitask:jobs:update", ({ jobId, patch }) => memory.updateJob(jobId, patch));
  handle("omnitask:jobs:duplicate", ({ jobId }) => memory.duplicateJob(jobId));
  handle("omnitask:jobs:delete", ({ jobId }) => {
    const ok = memory.deleteJob(jobId);
    scheduler.refreshWatchers();
    return ok;
  });

  handle("omnitask:jobs:export-json", async ({ jobId }) => {
    const bundle = exportJobBundle(memory, jobId);
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: `${bundle.job.name.replace(/[^\w-]+/g, "_")}.omnitask.json`,
      filters: [{ name: "OmniTask Job", extensions: ["json"] }],
    });
    if (canceled || !filePath) return { saved: false };
    fs.writeFileSync(filePath, JSON.stringify(bundle, null, 2), "utf8");
    return { saved: true, filePath };
  });

  handle("omnitask:jobs:export-md", async ({ jobId }) => {
    const job = memory.getJob(jobId);
    const md = exportJobMarkdown(memory, jobId);
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: `${(job?.name || "job").replace(/[^\w-]+/g, "_")}.md`,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (canceled || !filePath) return { saved: false };
    fs.writeFileSync(filePath, md, "utf8");
    return { saved: true, filePath };
  });

  handle("omnitask:jobs:import-json", async ({ bundle }) => {
    if (bundle) return importJobBundle(memory, bundle);
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ["openFile"],
      filters: [{ name: "OmniTask Job", extensions: ["json"] }],
    });
    if (canceled || !filePaths?.[0]) return null;
    const raw = JSON.parse(fs.readFileSync(filePaths[0], "utf8"));
    return importJobBundle(memory, raw);
  });

  // Conversational Teaching & Coaching (routes to `reasoning` profile when configured)
  handle("omnitask:teach:send", async ({ jobId, instruction }) => {
    const llmCfg = resolveRoleConfig ? resolveRoleConfig("reasoning") : getLlmConfig();
    return compiler.compileTurn({
      jobId,
      instruction,
      llmConfig: llmCfg,
    });
  });

  handle("omnitask:rules:list", ({ jobId }) => memory.listRules(jobId, { includeInactive: true }));
  handle("omnitask:rules:add", ({ jobId, situation, behavior, source }) =>
    memory.addRule(jobId, { situation, behavior, source: source || "manual" }),
  );
  handle("omnitask:rules:update", ({ ruleId, patch }) => memory.updateRule(ruleId, patch));
  handle("omnitask:rules:delete", ({ ruleId }) => memory.deleteRule(ruleId));

  handle("omnitask:coach:interrupt", ({ jobId, runId, situation, behavior }) =>
    coaching.recordLiveInterruptRule({ jobId, runId, situation, behavior }),
  );
  handle("omnitask:coach:incident", ({ incidentId, situation, behavior }) =>
    coaching.coachIncident({ incidentId, situation, behavior }),
  );

  // Runtime Execution
  handle("omnitask:runtime:run", async ({ jobId, autonomyModeOverride }) => {
    const job = memory.getJob(jobId);
    if (!job) throw Error("Job not found.");
    const mode = autonomyModeOverride || job.autonomyMode;
    const queued = scheduler.enqueueManualJob(jobId, {
      priority: "critical",
      triggerReason: mode === "dry_run" ? "manual:dry_run" : "manual",
      autonomyModeOverride: autonomyModeOverride || undefined,
    });
    return queued.promise;
  });

  handle("omnitask:runtime:stop", () => {
    motor.safety.abort("Emergency stop triggered from UI");
    if (recorder.isRecording()) recorder.cancel();
    broadcast("omnitask:interrupt", { reason: "Emergency stop triggered from UI" });
    return true;
  });

  handle("omnitask:runtime:live-audio", ({ pcmBase64, sampleRate = 16000 }) => {
    if (!pcmBase64 || typeof pcmBase64 !== "string") return { sent: false };
    const sent = runtime?.pushLiveAudioPcm?.(pcmBase64, { sampleRate }) || false;
    return { sent };
  });

  // Runs & Incidents
  handle("omnitask:runs:list", ({ jobId, limit } = {}) => memory.listRuns({ jobId, limit }));
  handle("omnitask:runs:steps", ({ runId }) => memory.listRunSteps(runId));
  handle("omnitask:incidents:list", (filter) => memory.listIncidents(filter || {}));
  handle("omnitask:incidents:dismiss", ({ incidentId }) =>
    memory.resolveIncident(incidentId, { status: "dismissed" }),
  );

  // Watch & Learn Recorder
  handle("omnitask:recorder:start", ({ jobId }) => recorder.start(jobId));
  handle("omnitask:recorder:narrate", ({ text }) => recorder.appendNarration(text));
  handle("omnitask:recorder:stop", () => {
    const llmCfg = resolveRoleConfig ? resolveRoleConfig("reasoning") : getLlmConfig();
    return recorder.stopAndCompile({ llmConfig: llmCfg });
  });
  handle("omnitask:recorder:cancel", () => recorder.cancel());

  // Workday Scheduler & Arbiter
  handle("omnitask:scheduler:status", () => scheduler.getStatus());
  handle("omnitask:scheduler:list", (filter) => memory.listSchedules(filter || {}));
  handle("omnitask:scheduler:add", (input) => scheduler.addSchedule(input));
  handle("omnitask:scheduler:toggle", ({ scheduleId, enabled }) => scheduler.toggleSchedule(scheduleId, enabled));
  handle("omnitask:scheduler:remove", ({ scheduleId }) => scheduler.removeSchedule(scheduleId));
  handle("omnitask:scheduler:pause-all", ({ paused }) => {
    scheduler.setMasterPaused(paused);
    return scheduler.getStatus();
  });
  handle("omnitask:scheduler:cancel-queued", ({ itemId }) => scheduler.arbiter.cancelQueued(itemId));

  // Settings, Model Profiles & Per-Task Role Routing
  handle("omnitask:settings:save", ({ key, value }) => {
    const stored = key === "interactionPrefs" ? normalizeInteractionPrefs(value) : value;
    memory.setSetting(key, stored);
    if (key === "startAtLogin") setLoginItem?.(!!stored);
    if (key === "schedulerPaused") scheduler.setMasterPaused(!!stored);
    return stored;
  });

  handle("omnitask:llm:save", ({ protocol, baseUrl, model, apiKey, clearApiKey }) => {
    if (profileManager) {
      return profileManager.saveLegacyConfig({ protocol, baseUrl, model, apiKey, clearApiKey });
    }
    memory.setSetting("llmConfig", {
      protocol,
      baseUrl: String(baseUrl || "").trim(),
      model: String(model || "").trim(),
    });
    if (clearApiKey) secrets.deleteSecret(`llm:${protocol}`);
    else if (typeof apiKey === "string" && apiKey.trim()) {
      secrets.setSecret(`llm:${protocol}`, apiKey.trim());
    }
    return getLlmConfig({ redactKey: true });
  });

  handle("omnitask:llm:profiles:list", () => {
    return profileManager?.getRoutingSummary?.() || { profiles: [], roles: {}, roleMeta: [] };
  });

  handle("omnitask:llm:profiles:save", (input) => {
    if (!profileManager) throw Error("Profile manager is unavailable.");
    const saved = profileManager.saveProfile(input);
    return { saved, ...profileManager.getRoutingSummary() };
  });

  handle("omnitask:llm:profiles:delete", ({ profileId }) => {
    if (!profileManager) throw Error("Profile manager is unavailable.");
    const deleted = profileManager.deleteProfile(profileId);
    return { deleted, ...profileManager.getRoutingSummary() };
  });

  handle("omnitask:llm:roles:save", ({ roles }) => {
    if (!profileManager) throw Error("Profile manager is unavailable.");
    profileManager.setRoles(roles || {});
    return profileManager.getRoutingSummary();
  });

  handle("omnitask:llm:test", async ({ profileId, protocol, baseUrl, model, apiKey }) => {
    const key = profileManager
      ? profileManager.getSecretForTest({ profileId, protocol, apiKey })
      : apiKey?.trim() || secrets.getSecret(`llm:${protocol}`);
    return motor.llm.testConnection({ protocol, baseUrl, model, apiKey: key });
  });

  handle("omnitask:llm:models", async ({ profileId, protocol, baseUrl, apiKey }) => {
    const key = profileManager
      ? profileManager.getSecretForTest({ profileId, protocol, apiKey })
      : apiKey?.trim() || secrets.getSecret(`llm:${protocol}`);
    return motor.llm.listModels({ protocol, baseUrl, apiKey: key });
  });

  // Audio & offline Windows voice dictation
  handle("omnitask:audio:status", () => motor.audio.status());
  handle("omnitask:audio:transcribe", ({ wavDataUrl, language }) =>
    motor.audio.transcribeWav(wavDataUrl, { language }),
  );
  handle("omnitask:audio:dictate-start", () => {
    const started = motor.audio.startDictation({
      onTranscript: (text, isFinal) => broadcast("omnitask:dictation", { type: "transcript", text, isFinal }),
      onError: (message) => broadcast("omnitask:dictation", { type: "error", message }),
      onEnd: () => broadcast("omnitask:dictation", { type: "end" }),
    });
    return { started };
  });
  handle("omnitask:audio:dictate-stop", () => {
    return { stopped: motor.audio.stopDictation() };
  });

  // Knowledge base & cache-first online research
  handle("omnitask:knowledge:list", ({ category, search } = {}) =>
    memory.listKnowledge({ category, search }),
  );
  handle("omnitask:knowledge:add", ({ topic, category, keywords, content }) =>
    memory.upsertKnowledge({ topic, category: category || "user", keywords, content, source: "user" }),
  );
  handle("omnitask:knowledge:delete", ({ id }) => memory.deleteKnowledge(id));
  handle("omnitask:knowledge:research", async ({ query, forceRefresh }) => {
    if (!researcher?.researchAndRemember) {
      throw Error("Online research is not available.");
    }
    const llmCfg = resolveRoleConfig ? resolveRoleConfig("reasoning") : getLlmConfig();
    return researcher.researchAndRemember({
      query,
      llmConfig: llmCfg,
      allowWeb: true,
      forceRefresh: !!forceRefresh,
    });
  });

  // Autonomous Self-Built Skills Registry
  handle("omnitask:skills:list", ({ search, runtime: rt } = {}) =>
    skillForge?.listSkills ? skillForge.listSkills({ search, runtime: rt }) : [],
  );
  handle("omnitask:skills:delete", ({ idOrName }) =>
    skillForge?.deleteSkill ? skillForge.deleteSkill(idOrName) : false,
  );
  handle("omnitask:skills:runtimes", async () => {
    if (!skillForge?.detectRuntimes) return { skillsDir: "", runtimes: null };
    const rt = await skillForge.detectRuntimes({ force: true });
    return {
      skillsDir: skillForge.skillsDir,
      python: rt.python ? { version: rt.python.version, venv: rt.python.venv } : null,
      node: rt.node ? { version: rt.node.version } : null,
      powershell: rt.powershell ? { version: rt.powershell.version } : null,
    };
  });
  handle("omnitask:skills:open-folder", async () => {
    if (!skillForge?.skillsDir || !shell?.openPath) return false;
    require("node:fs").mkdirSync(skillForge.skillsDir, { recursive: true });
    const err = await shell.openPath(skillForge.skillsDir);
    if (err) throw Error(err);
    return true;
  });

  // Verified fast-path procedure cache
  handle("omnitask:procedures:list", ({ jobId }) => memory.listProcedures(jobId));
  handle("omnitask:procedures:clear", ({ jobId }) => memory.clearProcedures(jobId));
}

module.exports = { registerIpcHandlers };
