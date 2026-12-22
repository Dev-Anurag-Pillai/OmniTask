const { randomUUID } = require("node:crypto");

const PRIORITY_RANK = {
  critical: 0,
  normal: 1,
  background: 2,
};

// Priority-aware single-seat desktop Resource Arbiter.
// Guarantees scheduled and manual jobs NEVER overlap mouse, keyboard, or focus control.
function createResourceArbiter({
  executor,
  onQueueChange = () => {},
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const queue = [];
  let active = null;
  let paused = false;
  let pumping = false;
  let seq = 0;

  function snapshot() {
    return {
      paused,
      active: active
        ? {
            id: active.id,
            jobId: active.jobId,
            scheduleId: active.scheduleId,
            priority: active.priority,
            triggerReason: active.triggerReason,
            startedAt: active.startedAt,
            attempt: active.attempt,
          }
        : null,
      queued: queue.map((item) => ({
        id: item.id,
        jobId: item.jobId,
        scheduleId: item.scheduleId,
        priority: item.priority,
        triggerReason: item.triggerReason,
        enqueuedAt: item.enqueuedAt,
        attempt: item.attempt,
      })),
    };
  }

  function emit() {
    onQueueChange(snapshot());
  }

  function sortQueue() {
    queue.sort((a, b) => {
      const pr = (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1);
      return pr !== 0 ? pr : a.seq - b.seq;
    });
  }

  function enqueue({
    jobId,
    scheduleId = null,
    priority = "normal",
    triggerReason = "manual",
    autonomyModeOverride,
    maxRuntimeMs = 600_000,
    retryPolicy = { maxRetries: 0, backoffMs: 1000 },
    payload = {},
    allowWhenPaused = false,
  }) {
    let resolveDone, rejectDone;
    const promise = new Promise((res, rej) => {
      resolveDone = res;
      rejectDone = rej;
    });

    const item = {
      id: `q_${randomUUID()}`,
      seq: ++seq,
      jobId,
      scheduleId,
      priority: PRIORITY_RANK[priority] !== undefined ? priority : "normal",
      triggerReason,
      autonomyModeOverride,
      maxRuntimeMs: Math.max(100, Number(maxRuntimeMs) || 600_000),
      retryPolicy: {
        maxRetries: Math.max(0, Number(retryPolicy?.maxRetries) || 0),
        backoffMs: Math.max(0, Number(retryPolicy?.backoffMs) || 1000),
      },
      payload,
      allowWhenPaused,
      attempt: 0,
      enqueuedAt: new Date().toISOString(),
      startedAt: null,
      resolveDone,
      rejectDone,
    };

    queue.push(item);
    sortQueue();
    emit();
    pump();
    return { itemId: item.id, promise };
  }

  async function runItem(item) {
    const maxAttempts = 1 + item.retryPolicy.maxRetries;
    let lastResult = null;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      item.attempt = attempt;
      const watchdog = new AbortController();
      const timer = setTimeout(
        () => watchdog.abort(Error(`Max runtime exceeded (${item.maxRuntimeMs}ms)`)),
        item.maxRuntimeMs,
      );
      timer.unref?.();

      try {
        lastResult = await executor({
          ...item,
          abortSignal: watchdog.signal,
        });
        clearTimeout(timer);
        if (lastResult?.run?.status === "failed" && attempt < maxAttempts) {
          await wait(item.retryPolicy.backoffMs * attempt);
          continue;
        }
        return lastResult;
      } catch (err) {
        clearTimeout(timer);
        lastError = err;
        if (attempt < maxAttempts) {
          await wait(item.retryPolicy.backoffMs * attempt);
          continue;
        }
      }
    }
    if (lastError) throw lastError;
    return lastResult;
  }

  async function pump() {
    if (pumping || active) return;
    pumping = true;
    try {
      while (queue.length > 0) {
        const nextIdx = queue.findIndex((q) => !paused || q.allowWhenPaused);
        if (nextIdx === -1) break;
        const [item] = queue.splice(nextIdx, 1);
        active = item;
        item.startedAt = new Date().toISOString();
        emit();
        try {
          const result = await runItem(item);
          item.resolveDone(result);
        } catch (err) {
          item.rejectDone(err);
        } finally {
          active = null;
          emit();
        }
      }
    } finally {
      pumping = false;
    }
  }

  function setPaused(value) {
    paused = !!value;
    emit();
    if (!paused) pump();
  }

  function cancelQueued(itemId) {
    const idx = queue.findIndex((q) => q.id === itemId);
    if (idx === -1) return false;
    const [removed] = queue.splice(idx, 1);
    removed.rejectDone(Error("Removed from queue."));
    emit();
    return true;
  }

  return {
    enqueue,
    setPaused,
    isPaused: () => paused,
    isBusy: () => !!active,
    cancelQueued,
    snapshot,
  };
}

module.exports = { createResourceArbiter, PRIORITY_RANK };
