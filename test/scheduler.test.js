const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../src/omnitask/brain/db");
const { createMemoryStore } = require("../src/omnitask/brain/memory");
const { nextCronRun } = require("../src/omnitask/scheduler/cron");
const { createResourceArbiter } = require("../src/omnitask/scheduler/arbiter");
const { createWorkdayScheduler } = require("../src/omnitask/scheduler/scheduler");

test("Two simultaneously triggered jobs execute strictly sequentially via Resource Arbiter respecting priority", async () => {
  const trace = [];
  let inFlight = 0;
  let maxConcurrent = 0;

  const arbiter = createResourceArbiter({
    executor: async (item) => {
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      trace.push(`start:${item.jobId}:${item.priority}`);
      await new Promise((r) => setTimeout(r, 25));
      trace.push(`end:${item.jobId}:${item.priority}`);
      inFlight--;
      return { run: { status: "completed" } };
    },
  });

  const a = arbiter.enqueue({ jobId: "job_bg", priority: "background" });
  const b = arbiter.enqueue({ jobId: "job_crit", priority: "critical" });
  const c = arbiter.enqueue({ jobId: "job_norm", priority: "normal" });

  await Promise.all([a.promise, b.promise, c.promise]);
  assert.equal(maxConcurrent, 1, "Jobs must NEVER overlap desktop control");
  assert.equal(trace[0], "start:job_bg:background"); // First popped synchronously before queue filled
  assert.equal(trace[2], "start:job_crit:critical"); // Higher priority ran next
  assert.equal(trace[4], "start:job_norm:normal");
});

test("Cron next-run calculation handles weekday morning schedule", () => {
  // Friday 2026-12-18 10:00 local -> next 09:00 Mon-Fri should be Monday 2026-12-21 09:00 local
  const friday = new Date(2026, 11, 18, 10, 0, 0, 0);
  const nextIso = nextCronRun("0 9 * * 1-5", friday);
  assert.ok(nextIso);
  const next = new Date(nextIso);
  assert.equal(next.getDay(), 1);
  assert.equal(next.getHours(), 9);
  assert.equal(next.getMinutes(), 0);
});

test("Scheduler fires due schedules, chains downstream jobs, and respects master pause", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const jobA = memory.createJob({ name: "Shift Alpha" });
  const jobB = memory.createJob({ name: "Shift Beta" });

  const executed = [];
  const fakeRuntime = {
    runJob: async ({ jobId }) => {
      executed.push(jobId);
      return { run: { status: "completed" } };
    },
  };

  const scheduler = createWorkdayScheduler({
    memory,
    runtime: fakeRuntime,
    tickMs: 60_000,
  });

  scheduler.addSchedule({
    jobId: jobA.id,
    type: "interval",
    config: { intervalMs: 60_000 },
    priority: "normal",
    nextRunAt: new Date(Date.now() - 1000).toISOString(),
  });
  scheduler.addSchedule({
    jobId: jobB.id,
    type: "chain",
    config: { afterJobId: jobA.id, onStatus: "completed" },
    priority: "normal",
  });

  // Master pause blocks scheduled triggers
  scheduler.setMasterPaused(true);
  assert.equal(scheduler.tick(new Date()), 0);
  assert.equal(executed.length, 0);

  // Resume fires jobA and automatically chains jobB
  scheduler.setMasterPaused(false);
  assert.equal(scheduler.tick(new Date()), 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(executed, [jobA.id, jobB.id]);

  await scheduler.stop();
  db.close();
});

test("Folder watcher handles Windows temp paths cleanly without crashing", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { createFolderWatcher } = require("../src/omnitask/scheduler/watchers");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omnitask-fw-"));
  let fired = false;
  const watcher = createFolderWatcher({
    directory: dir,
    debounceMs: 80,
    onTrigger: () => {
      fired = true;
    },
  });
  fs.writeFileSync(path.join(dir, "sample.txt"), "ok");
  await new Promise((r) => setTimeout(r, 350));
  watcher.close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(fired, true);
});

test("Once schedule fires before disabling itself and manual autonomyModeOverride does not mutate job row", async () => {
  const db = openDatabase(":memory:");
  const memory = createMemoryStore(db);
  const job = memory.createJob({ name: "One-Shot Check", autonomyMode: "supervised" });

  const seenModes = [];
  const fakeRuntime = {
    runJob: async ({ autonomyModeOverride }) => {
      seenModes.push(autonomyModeOverride || memory.getJob(job.id).autonomyMode);
      return { run: { status: "completed" } };
    },
  };
  const scheduler = createWorkdayScheduler({ memory, runtime: fakeRuntime, tickMs: 60_000 });

  const sch = scheduler.addSchedule({
    jobId: job.id,
    type: "once",
    config: { runAt: new Date(Date.now() - 2000).toISOString() },
    priority: "normal",
    nextRunAt: new Date(Date.now() - 2000).toISOString(),
  });

  const fired = scheduler.tick(new Date());
  assert.equal(fired, 1, "Due 'once' schedule MUST fire before being disabled");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(seenModes.length, 1);
  assert.equal(memory.getSchedule(sch.id).enabled, false, "Once schedule must be disabled after firing");

  // Manual dry-run override must NOT mutate jobs.autonomy_mode in SQLite
  const q = scheduler.enqueueManualJob(job.id, {
    priority: "critical",
    triggerReason: "manual:dry_run",
    autonomyModeOverride: "dry_run",
  });
  await q.promise;
  assert.equal(seenModes[1], "dry_run");
  assert.equal(memory.getJob(job.id).autonomyMode, "supervised");

  await scheduler.stop();
  db.close();
});
