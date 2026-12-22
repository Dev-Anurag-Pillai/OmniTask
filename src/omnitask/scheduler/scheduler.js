const { computeNextRunAt } = require("./cron");
const { createResourceArbiter } = require("./arbiter");
const { createFolderWatcher, createWindowWatcher, createWebhookServer } = require("./watchers");

function createWorkdayScheduler({
  memory,
  runtime,
  motor,
  getLlmConfig = () => ({}),
  resolveRoleConfig,
  tickMs = 15_000,
  onUpdate = () => {},
} = {}) {
  const watchers = new Map();
  let timer = null;
  let webhookServer = null;

  const arbiter = createResourceArbiter({
    executor: async (item) => {
      const job = memory.getJob(item.jobId);
      const execMode = job?.executionMode || "standard";
      const llmConfig =
        typeof resolveRoleConfig === "function"
          ? resolveRoleConfig(execMode === "live" ? "live" : "standard")
          : getLlmConfig();
      const result = await runtime.runJob({
        jobId: item.jobId,
        triggerSource: item.triggerReason,
        autonomyModeOverride: item.autonomyModeOverride,
        llmConfig,
        abortSignal: item.abortSignal,
        seedMemory: item.payload && Object.keys(item.payload).length ? { trigger_payload: item.payload } : undefined,
      });

      if (item.scheduleId) {
        memory.updateSchedule(item.scheduleId, {
          lastRunAt: new Date().toISOString(),
          lastStatus: result?.run?.status || "unknown",
        });
      }

      handleChains(item.jobId, result?.run?.status || "completed");
      onUpdate(getStatus());
      return result;
    },
    onQueueChange: () => onUpdate(getStatus()),
  });

  function handleChains(completedJobId, status) {
    if (arbiter.isPaused()) return;
    const chains = memory.listSchedules({ enabledOnly: true }).filter((s) => s.type === "chain");
    for (const s of chains) {
      if (s.config?.afterJobId !== completedJobId) continue;
      const expected = s.config?.onStatus || "completed";
      if (expected !== "any" && expected !== status) continue;
      triggerSchedule(s.id, { chainFrom: completedJobId, status }, `chain:${completedJobId}`);
    }
  }

  function triggerSchedule(scheduleId, payload = {}, reasonOverride, { allowDisabled = false } = {}) {
    const s = memory.getSchedule(scheduleId);
    if (!s || (!s.enabled && !allowDisabled)) return null;
    return arbiter.enqueue({
      jobId: s.jobId,
      scheduleId: s.id,
      priority: s.priority,
      triggerReason: reasonOverride || `schedule:${s.type}`,
      maxRuntimeMs: s.maxRuntimeMs,
      retryPolicy: s.retryPolicy,
      payload,
    });
  }

  function enqueueManualJob(
    jobId,
    { priority = "critical", triggerReason = "manual", autonomyModeOverride, payload = {} } = {},
  ) {
    return arbiter.enqueue({
      jobId,
      scheduleId: null,
      priority,
      triggerReason,
      autonomyModeOverride,
      allowWhenPaused: true,
      payload,
    });
  }

  function refreshWatchers() {
    for (const w of watchers.values()) w.close();
    watchers.clear();
    if (arbiter.isPaused()) return;

    const schedules = memory.listSchedules({ enabledOnly: true });
    for (const s of schedules) {
      if (s.type === "folder" && s.config?.directory) {
        const w = createFolderWatcher({
          directory: s.config.directory,
          debounceMs: s.config.debounceMs || 1500,
          onTrigger: (meta) => triggerSchedule(s.id, meta, "watcher:folder"),
        });
        if (w) watchers.set(s.id, w);
      } else if (s.type === "window" && s.config?.titlePattern && motor?.apps) {
        const w = createWindowWatcher({
          apps: motor.apps,
          titlePattern: s.config.titlePattern,
          pollMs: s.config.pollMs || 5000,
          onTrigger: (meta) => triggerSchedule(s.id, meta, "watcher:window"),
        });
        if (w) watchers.set(s.id, w);
      }
    }
  }

  function tick(now = new Date()) {
    if (arbiter.isPaused()) return 0;
    let triggered = 0;
    const due = memory
      .listSchedules({ enabledOnly: true })
      .filter((s) => ["once", "cron", "interval"].includes(s.type) && s.nextRunAt && new Date(s.nextRunAt) <= now);

    for (const s of due) {
      triggered++;
      const nextRunAt = s.type === "once" ? null : computeNextRunAt(s, now);
      // Enqueue before disabling `once` schedules so triggerSchedule sees and runs it.
      triggerSchedule(s.id, { scheduledFor: s.nextRunAt }, `schedule:${s.type}`, { allowDisabled: true });
      memory.updateSchedule(s.id, {
        nextRunAt,
        enabled: s.type === "once" ? false : s.enabled,
      });
    }
    if (triggered) onUpdate(getStatus());
    return triggered;
  }

  function addSchedule(input) {
    const nextRunAt =
      input.nextRunAt !== undefined
        ? input.nextRunAt
        : ["once", "cron", "interval"].includes(input.type)
          ? computeNextRunAt(input)
          : null;
    const created = memory.createSchedule({ ...input, nextRunAt });
    refreshWatchers();
    onUpdate(getStatus());
    return created;
  }

  function removeSchedule(id) {
    const ok = memory.deleteSchedule(id);
    refreshWatchers();
    onUpdate(getStatus());
    return ok;
  }

  function toggleSchedule(id, enabled) {
    const s = memory.getSchedule(id);
    if (!s) return null;
    const nextRunAt =
      enabled && ["once", "cron", "interval"].includes(s.type)
        ? computeNextRunAt(s)
        : s.nextRunAt;
    const updated = memory.updateSchedule(id, { enabled: !!enabled, nextRunAt });
    refreshWatchers();
    onUpdate(getStatus());
    return updated;
  }

  function setMasterPaused(paused) {
    memory.setSetting("schedulerPaused", !!paused);
    arbiter.setPaused(!!paused);
    refreshWatchers();
    onUpdate(getStatus());
  }

  function getStatus() {
    const schedules = memory.listSchedules({ enabledOnly: true });
    const upcoming = schedules
      .filter((s) => s.nextRunAt)
      .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))[0] || null;
    return {
      paused: arbiter.isPaused(),
      queue: arbiter.snapshot(),
      nextScheduled: upcoming
        ? {
            scheduleId: upcoming.id,
            jobId: upcoming.jobId,
            jobName: memory.getJob(upcoming.jobId)?.name || "Job",
            nextRunAt: upcoming.nextRunAt,
            priority: upcoming.priority,
          }
        : null,
      webhookUrl: webhookServer?.url || null,
    };
  }

  async function enableWebhook({ port = 0, token } = {}) {
    if (webhookServer) await webhookServer.close();
    webhookServer = await createWebhookServer({
      port,
      token,
      onTrigger: (scheduleId, payload) => triggerSchedule(scheduleId, payload, "webhook"),
    });
    onUpdate(getStatus());
    return webhookServer;
  }

  function start() {
    const savedPaused = memory.getSetting("schedulerPaused", false);
    arbiter.setPaused(!!savedPaused);
    refreshWatchers();
    if (!timer) {
      timer = setInterval(() => tick(), tickMs);
      timer.unref?.();
    }
    onUpdate(getStatus());
  }

  async function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    for (const w of watchers.values()) w.close();
    watchers.clear();
    if (webhookServer) {
      await webhookServer.close();
      webhookServer = null;
    }
  }

  return {
    start,
    stop,
    tick,
    addSchedule,
    removeSchedule,
    toggleSchedule,
    triggerSchedule,
    enqueueManualJob,
    setMasterPaused,
    enableWebhook,
    refreshWatchers,
    getStatus,
    arbiter,
  };
}

module.exports = { createWorkdayScheduler };
