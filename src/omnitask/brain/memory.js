const { nowIso, uid } = require("./db");

function emptyPlaybook() {
  return {
    goal: "",
    context: "",
    stages: [],
    adaptabilityNotes: [],
    errorPolicy: "Pause and log an incident with screenshot context when blocked after bounded recovery attempts.",
  };
}

function safeParse(str, fallback) {
  if (str == null) return fallback;
  if (typeof str === "object") return str;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function mapJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    autoNamed: !!row.auto_named,
    pinned: !!row.pinned,
    autonomyMode: row.autonomy_mode,
    executionMode: row.execution_mode === "live" ? "live" : "standard",
    summary: row.summary,
    playbook: safeParse(row.playbook_json, emptyPlaybook()),
    allowOsUtilities: !!row.allow_os_utilities,
    maxSteps: row.max_steps,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRule(row) {
  if (!row) return null;
  return {
    id: row.id,
    jobId: row.job_id,
    situation: row.situation,
    behavior: row.behavior,
    source: row.source,
    active: !!row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    jobId: row.job_id,
    triggerSource: row.trigger_source,
    autonomyMode: row.autonomy_mode,
    status: row.status,
    summary: row.summary,
    errorMessage: row.error_message || null,
    startedAt: row.started_at,
    endedAt: row.ended_at || null,
  };
}

function mapStep(row) {
  if (!row) return null;
  return {
    id: row.id,
    runId: row.run_id,
    stepIndex: row.step_index,
    observeSummary: row.observe_summary,
    thinkReason: row.think_reason,
    action: safeParse(row.action_json, {}),
    expectedPostcondition: row.expected_postcondition,
    verifyStatus: row.verify_status,
    verifyDetail: row.verify_detail,
    screenshotPath: row.screenshot_path || null,
    memorySnapshot: safeParse(row.memory_snapshot_json, {}),
    durationMs: row.duration_ms,
    createdAt: row.created_at,
  };
}

function mapIncident(row) {
  if (!row) return null;
  return {
    id: row.id,
    runId: row.run_id,
    jobId: row.job_id,
    stepIndex: row.step_index,
    title: row.title,
    context: safeParse(row.context_json, {}),
    screenshotPath: row.screenshot_path || null,
    status: row.status,
    resolvedRuleId: row.resolved_rule_id || null,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at || null,
  };
}

function mapSchedule(row) {
  if (!row) return null;
  return {
    id: row.id,
    jobId: row.job_id,
    type: row.type,
    config: safeParse(row.config_json, {}),
    priority: row.priority,
    maxRuntimeMs: row.max_runtime_ms,
    retryPolicy: safeParse(row.retry_policy_json, { maxRetries: 1, backoffMs: 5000 }),
    enabled: !!row.enabled,
    nextRunAt: row.next_run_at || null,
    lastRunAt: row.last_run_at || null,
    lastStatus: row.last_status || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function createMemoryStore(db) {
  // -------- Jobs & Procedural Memory (Living Playbooks) --------
  function createJob(input = {}) {
    const id = input.id || uid("job");
    const ts = nowIso();
    const playbook = { ...emptyPlaybook(), ...(input.playbook || {}) };
    db.run(
      `INSERT INTO jobs (id, name, auto_named, pinned, autonomy_mode, execution_mode, summary, playbook_json, allow_os_utilities, max_steps, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      String(input.name || "Untitled Job").trim().slice(0, 120),
      input.autoNamed === false ? 0 : 1,
      input.pinned ? 1 : 0,
      ["guide", "dry_run", "supervised", "autonomous"].includes(input.autonomyMode)
        ? input.autonomyMode
        : "supervised",
      input.executionMode === "live" ? "live" : "standard",
      String(input.summary || "").slice(0, 500),
      JSON.stringify(playbook),
      input.allowOsUtilities ? 1 : 0,
      Math.max(1, Math.min(200, Number(input.maxSteps) || 25)),
      ts,
      ts,
    );
    return getJob(id);
  }

  function getJob(id) {
    return mapJob(db.get("SELECT * FROM jobs WHERE id = ?", id));
  }

  function listJobs(search = "") {
    const q = String(search || "").trim().toLowerCase();
    const rows = db.all("SELECT * FROM jobs ORDER BY pinned DESC, updated_at DESC");
    const jobs = rows.map(mapJob);
    if (!q) return jobs;
    return jobs.filter(
      (j) =>
        j.name.toLowerCase().includes(q) ||
        j.summary.toLowerCase().includes(q) ||
        (j.playbook?.goal || "").toLowerCase().includes(q),
    );
  }

  function updateJob(id, patch = {}) {
    const current = getJob(id);
    if (!current) return null;
    const next = {
      name: patch.name !== undefined ? String(patch.name).trim().slice(0, 120) || current.name : current.name,
      autoNamed: patch.autoNamed !== undefined ? !!patch.autoNamed : current.autoNamed,
      pinned: patch.pinned !== undefined ? !!patch.pinned : current.pinned,
      autonomyMode: ["guide", "dry_run", "supervised", "autonomous"].includes(patch.autonomyMode)
        ? patch.autonomyMode
        : current.autonomyMode,
      executionMode:
        patch.executionMode === "live" || patch.executionMode === "standard"
          ? patch.executionMode
          : current.executionMode,
      summary: patch.summary !== undefined ? String(patch.summary).slice(0, 500) : current.summary,
      playbook: patch.playbook !== undefined ? { ...emptyPlaybook(), ...patch.playbook } : current.playbook,
      allowOsUtilities: patch.allowOsUtilities !== undefined ? !!patch.allowOsUtilities : current.allowOsUtilities,
      maxSteps: patch.maxSteps !== undefined ? Math.max(1, Math.min(200, Number(patch.maxSteps) || 25)) : current.maxSteps,
    };
    const ts = nowIso();
    db.run(
      `UPDATE jobs
       SET name = ?, auto_named = ?, pinned = ?, autonomy_mode = ?, execution_mode = ?, summary = ?, playbook_json = ?,
           allow_os_utilities = ?, max_steps = ?, updated_at = ?
       WHERE id = ?`,
      next.name,
      next.autoNamed ? 1 : 0,
      next.pinned ? 1 : 0,
      next.autonomyMode,
      next.executionMode,
      next.summary,
      JSON.stringify(next.playbook),
      next.allowOsUtilities ? 1 : 0,
      next.maxSteps,
      ts,
      id,
    );
    return getJob(id);
  }

  function duplicateJob(id) {
    const orig = getJob(id);
    if (!orig) return null;
    const copy = createJob({
      name: `${orig.name} (Copy)`,
      autoNamed: false,
      pinned: false,
      autonomyMode: orig.autonomyMode,
      executionMode: orig.executionMode,
      summary: orig.summary,
      playbook: orig.playbook,
      allowOsUtilities: orig.allowOsUtilities,
      maxSteps: orig.maxSteps,
    });
    for (const rule of listRules(id, { includeInactive: true })) {
      addRule(copy.id, {
        situation: rule.situation,
        behavior: rule.behavior,
        source: rule.source,
        active: rule.active,
      });
    }
    return copy;
  }

  function deleteJob(id) {
    const res = db.run("DELETE FROM jobs WHERE id = ?", id);
    return (res?.changes || 0) > 0;
  }

  // -------- Conversational Messages --------
  function addMessage(jobId, { role, kind = "chat", content, metadata = {} }) {
    const id = uid("msg");
    const ts = nowIso();
    db.run(
      `INSERT INTO messages (id, job_id, role, kind, content, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      jobId,
      role,
      kind,
      String(content || ""),
      JSON.stringify(metadata || {}),
      ts,
    );
    db.run("UPDATE jobs SET updated_at = ? WHERE id = ?", ts, jobId);
    return { id, jobId, role, kind, content: String(content || ""), metadata, createdAt: ts };
  }

  function listMessages(jobId) {
    return db
      .all("SELECT * FROM messages WHERE job_id = ? ORDER BY created_at ASC", jobId)
      .map((r) => ({
        id: r.id,
        jobId: r.job_id,
        role: r.role,
        kind: r.kind,
        content: r.content,
        metadata: safeParse(r.metadata_json, {}),
        createdAt: r.created_at,
      }));
  }

  // -------- Tier 1: Working Memory Scratchpad --------
  function memorySet(runId, jobId, key, value) {
    const cleanKey = String(key || "").trim();
    if (!cleanKey) throw Error("Memory key must be non-empty.");
    const ts = nowIso();
    db.run(
      `INSERT INTO working_memory (run_id, job_id, key, value_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(run_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      runId,
      jobId,
      cleanKey,
      JSON.stringify(value ?? null),
      ts,
    );
    return value;
  }

  function memoryGet(runId, key) {
    const row = db.get(
      "SELECT value_json FROM working_memory WHERE run_id = ? AND key = ?",
      runId,
      String(key || "").trim(),
    );
    return row ? safeParse(row.value_json, null) : undefined;
  }

  function memoryAppend(runId, jobId, key, item) {
    const existing = memoryGet(runId, key);
    const list = Array.isArray(existing) ? [...existing] : existing === undefined ? [] : [existing];
    list.push(item);
    return memorySet(runId, jobId, key, list);
  }

  function memoryDelete(runId, key) {
    const res = db.run(
      "DELETE FROM working_memory WHERE run_id = ? AND key = ?",
      runId,
      String(key || "").trim(),
    );
    return (res?.changes || 0) > 0;
  }

  function memorySnapshot(runId) {
    const rows = db.all(
      "SELECT key, value_json FROM working_memory WHERE run_id = ? ORDER BY key ASC",
      runId,
    );
    const out = {};
    for (const r of rows) out[r.key] = safeParse(r.value_json, null);
    return out;
  }

  function getLatestWorkingMemory(jobId) {
    const latestRun = db.get(
      "SELECT id FROM runs WHERE job_id = ? ORDER BY started_at DESC LIMIT 1",
      jobId,
    );
    if (!latestRun) return { runId: null, entries: {} };
    return { runId: latestRun.id, entries: memorySnapshot(latestRun.id) };
  }

  // -------- Tier 3: Permanent Learned Rules (WHEN -> DO) --------
  function addRule(jobId, { situation, behavior, source = "manual", active = true }) {
    let sit = String(situation || "").trim().replace(/^WHEN\s+/i, "");
    let beh = String(behavior || "").trim().replace(/^DO\s+/i, "");
    // Clean malformed rules where a model stuffed "-> DO ..." inside situation.
    const arrowIdx = sit.search(/\s*->\s*DO\s+/i);
    if (arrowIdx > 0) {
      sit = sit.slice(0, arrowIdx).trim();
    }
    if (!sit || !beh) throw Error("Learned rule requires both situation (WHEN) and behavior (DO).");
    // Deduplicate identical active rules (case-insensitive) to avoid prompt bloat.
    const existing = listRules(jobId, { includeInactive: false }).find(
      (r) =>
        r.situation.trim().toLowerCase() === sit.toLowerCase() &&
        r.behavior.trim().toLowerCase() === beh.toLowerCase(),
    );
    if (existing) return existing;
    const id = uid("rule");
    const ts = nowIso();
    db.run(
      `INSERT INTO learned_rules (id, job_id, situation, behavior, source, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      jobId,
      sit,
      beh,
      ["interrupt", "incident", "manual", "chat"].includes(source) ? source : "manual",
      active ? 1 : 0,
      ts,
      ts,
    );
    db.run("UPDATE jobs SET updated_at = ? WHERE id = ?", ts, jobId);
    return mapRule(db.get("SELECT * FROM learned_rules WHERE id = ?", id));
  }

  function listRules(jobId, { includeInactive = false } = {}) {
    const sql = includeInactive
      ? "SELECT * FROM learned_rules WHERE job_id = ? ORDER BY created_at ASC"
      : "SELECT * FROM learned_rules WHERE job_id = ? AND active = 1 ORDER BY created_at ASC";
    return db.all(sql, jobId).map(mapRule);
  }

  function updateRule(id, patch = {}) {
    const row = db.get("SELECT * FROM learned_rules WHERE id = ?", id);
    if (!row) return null;
    const ts = nowIso();
    db.run(
      `UPDATE learned_rules SET situation = ?, behavior = ?, active = ?, updated_at = ? WHERE id = ?`,
      patch.situation !== undefined ? String(patch.situation).trim() || row.situation : row.situation,
      patch.behavior !== undefined ? String(patch.behavior).trim() || row.behavior : row.behavior,
      patch.active !== undefined ? (patch.active ? 1 : 0) : row.active,
      ts,
      id,
    );
    return mapRule(db.get("SELECT * FROM learned_rules WHERE id = ?", id));
  }

  function deleteRule(id) {
    return (db.run("DELETE FROM learned_rules WHERE id = ?", id)?.changes || 0) > 0;
  }

  // -------- Tier 4: Episodic Run History & Incident Log --------
  function createRun(jobId, { triggerSource = "manual", autonomyMode = "supervised", status = "running" } = {}) {
    const id = uid("run");
    const ts = nowIso();
    db.run(
      `INSERT INTO runs (id, job_id, trigger_source, autonomy_mode, status, summary, started_at)
       VALUES (?, ?, ?, ?, ?, '', ?)`,
      id,
      jobId,
      triggerSource,
      autonomyMode,
      status,
      ts,
    );
    return getRun(id);
  }

  function getRun(id) {
    return mapRun(db.get("SELECT * FROM runs WHERE id = ?", id));
  }

  function updateRun(id, patch = {}) {
    const cur = getRun(id);
    if (!cur) return null;
    const terminal = ["completed", "failed", "stopped"].includes(patch.status);
    db.run(
      `UPDATE runs SET status = ?, summary = ?, error_message = ?, ended_at = ? WHERE id = ?`,
      patch.status ?? cur.status,
      patch.summary ?? cur.summary,
      patch.errorMessage !== undefined ? patch.errorMessage : cur.errorMessage,
      patch.endedAt !== undefined ? patch.endedAt : terminal ? nowIso() : cur.endedAt,
      id,
    );
    return getRun(id);
  }

  function listRuns({ jobId, limit = 100 } = {}) {
    const sql = jobId
      ? "SELECT * FROM runs WHERE job_id = ? ORDER BY started_at DESC LIMIT ?"
      : "SELECT * FROM runs ORDER BY started_at DESC LIMIT ?";
    const rows = jobId ? db.all(sql, jobId, limit) : db.all(sql, limit);
    return rows.map(mapRun);
  }

  function addRunStep(runId, step = {}) {
    const id = uid("step");
    const ts = nowIso();
    db.run(
      `INSERT INTO run_steps (id, run_id, step_index, observe_summary, think_reason, action_json, expected_postcondition, verify_status, verify_detail, screenshot_path, memory_snapshot_json, duration_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      runId,
      Number(step.stepIndex) || 0,
      String(step.observeSummary || ""),
      String(step.thinkReason || ""),
      JSON.stringify(step.action || {}),
      String(step.expectedPostcondition || ""),
      step.verifyStatus || "verified",
      String(step.verifyDetail || ""),
      step.screenshotPath || null,
      JSON.stringify(step.memorySnapshot || {}),
      Number(step.durationMs) || 0,
      ts,
    );
    return mapStep(db.get("SELECT * FROM run_steps WHERE id = ?", id));
  }

  function listRunSteps(runId) {
    return db
      .all("SELECT * FROM run_steps WHERE run_id = ? ORDER BY step_index ASC, created_at ASC", runId)
      .map(mapStep);
  }

  function createIncident({ runId, jobId, stepIndex = 0, title, context = {}, screenshotPath = null }) {
    const id = uid("inc");
    const ts = nowIso();
    db.run(
      `INSERT INTO incidents (id, run_id, job_id, step_index, title, context_json, screenshot_path, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      id,
      runId,
      jobId,
      Number(stepIndex) || 0,
      String(title || "Blocked step"),
      JSON.stringify(context || {}),
      screenshotPath,
      ts,
    );
    return getIncident(id);
  }

  function getIncident(id) {
    return mapIncident(db.get("SELECT * FROM incidents WHERE id = ?", id));
  }

  function listIncidents({ jobId, runId, status } = {}) {
    const clauses = [];
    const params = [];
    if (jobId) {
      clauses.push("job_id = ?");
      params.push(jobId);
    }
    if (runId) {
      clauses.push("run_id = ?");
      params.push(runId);
    }
    if (status) {
      clauses.push("status = ?");
      params.push(status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return db
      .all(`SELECT * FROM incidents ${where} ORDER BY created_at DESC`, ...params)
      .map(mapIncident);
  }

  function resolveIncident(id, { status = "coached", resolvedRuleId = null } = {}) {
    const ts = nowIso();
    db.run(
      `UPDATE incidents SET status = ?, resolved_rule_id = ?, resolved_at = ? WHERE id = ?`,
      status,
      resolvedRuleId,
      ts,
      id,
    );
    return getIncident(id);
  }

  // -------- Schedules & Queue --------
  function createSchedule(input = {}) {
    const id = input.id || uid("sch");
    const ts = nowIso();
    db.run(
      `INSERT INTO schedules (id, job_id, type, config_json, priority, max_runtime_ms, retry_policy_json, enabled, next_run_at, last_run_at, last_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.jobId,
      input.type,
      JSON.stringify(input.config || {}),
      ["critical", "normal", "background"].includes(input.priority) ? input.priority : "normal",
      Math.max(5000, Number(input.maxRuntimeMs) || 600_000),
      JSON.stringify(input.retryPolicy || { maxRetries: 1, backoffMs: 5000 }),
      input.enabled === false ? 0 : 1,
      input.nextRunAt || null,
      null,
      null,
      ts,
      ts,
    );
    return getSchedule(id);
  }

  function getSchedule(id) {
    return mapSchedule(db.get("SELECT * FROM schedules WHERE id = ?", id));
  }

  function listSchedules({ jobId, enabledOnly = false } = {}) {
    const clauses = [];
    const params = [];
    if (jobId) {
      clauses.push("job_id = ?");
      params.push(jobId);
    }
    if (enabledOnly) clauses.push("enabled = 1");
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return db
      .all(`SELECT * FROM schedules ${where} ORDER BY COALESCE(next_run_at, '9999') ASC, created_at ASC`, ...params)
      .map(mapSchedule);
  }

  function updateSchedule(id, patch = {}) {
    const cur = getSchedule(id);
    if (!cur) return null;
    const ts = nowIso();
    db.run(
      `UPDATE schedules SET type = ?, config_json = ?, priority = ?, max_runtime_ms = ?, retry_policy_json = ?,
       enabled = ?, next_run_at = ?, last_run_at = ?, last_status = ?, updated_at = ? WHERE id = ?`,
      patch.type ?? cur.type,
      JSON.stringify(patch.config !== undefined ? patch.config : cur.config),
      patch.priority ?? cur.priority,
      patch.maxRuntimeMs ?? cur.maxRuntimeMs,
      JSON.stringify(patch.retryPolicy !== undefined ? patch.retryPolicy : cur.retryPolicy),
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled ? 1 : 0,
      patch.nextRunAt !== undefined ? patch.nextRunAt : cur.nextRunAt,
      patch.lastRunAt !== undefined ? patch.lastRunAt : cur.lastRunAt,
      patch.lastStatus !== undefined ? patch.lastStatus : cur.lastStatus,
      ts,
      id,
    );
    return getSchedule(id);
  }

  function deleteSchedule(id) {
    return (db.run("DELETE FROM schedules WHERE id = ?", id)?.changes || 0) > 0;
  }

  // -------- Recordings --------
  function createRecording(jobId) {
    const id = uid("rec");
    const ts = nowIso();
    db.run(
      `INSERT INTO recordings (id, job_id, status, started_at) VALUES (?, ?, 'recording', ?)`,
      id,
      jobId,
      ts,
    );
    return { id, jobId, status: "recording", startedAt: ts, endedAt: null, timeline: [], compiledStages: [] };
  }

  function updateRecording(id, patch = {}) {
    const row = db.get("SELECT * FROM recordings WHERE id = ?", id);
    if (!row) return null;
    const endedAt = patch.endedAt !== undefined ? patch.endedAt : patch.status === "completed" ? nowIso() : row.ended_at;
    db.run(
      `UPDATE recordings SET status = ?, ended_at = ?, timeline_json = ?, compiled_stages_json = ? WHERE id = ?`,
      patch.status ?? row.status,
      endedAt,
      JSON.stringify(patch.timeline !== undefined ? patch.timeline : safeParse(row.timeline_json, [])),
      JSON.stringify(
        patch.compiledStages !== undefined ? patch.compiledStages : safeParse(row.compiled_stages_json, []),
      ),
      id,
    );
    const next = db.get("SELECT * FROM recordings WHERE id = ?", id);
    return {
      id: next.id,
      jobId: next.job_id,
      status: next.status,
      startedAt: next.started_at,
      endedAt: next.ended_at,
      timeline: safeParse(next.timeline_json, []),
      compiledStages: safeParse(next.compiled_stages_json, []),
    };
  }

  // -------- Settings --------
  function getSetting(key, fallback = null) {
    const row = db.get("SELECT value_json FROM settings WHERE key = ?", key);
    return row ? safeParse(row.value_json, fallback) : fallback;
  }

  function setSetting(key, value) {
    const ts = nowIso();
    db.run(
      `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value ?? null),
      ts,
    );
    return value;
  }

  function listAllSettings() {
    const out = {};
    for (const r of db.all("SELECT key, value_json FROM settings")) {
      out[r.key] = safeParse(r.value_json, null);
    }
    return out;
  }

  // -------- Knowledge Base (Built-in OS Literacy + Learned Web Research) --------
  function mapKnowledge(row) {
    if (!row) return null;
    return {
      id: row.id,
      topic: row.topic,
      category: row.category,
      keywords: row.keywords,
      content: row.content,
      source: row.source,
      sourceUrl: row.source_url || null,
      useCount: row.use_count || 0,
      lastUsedAt: row.last_used_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function upsertKnowledge({
    id,
    topic,
    category = "general",
    keywords = "",
    content,
    source = "user",
    sourceUrl = null,
    preserveUserEdits = false,
  }) {
    const cleanTopic = String(topic || "").trim().slice(0, 160);
    const cleanContent = String(content || "").trim().slice(0, 4000);
    if (!cleanTopic || !cleanContent) throw Error("Knowledge entry requires topic and content.");
    const existing = db.get(
      "SELECT * FROM knowledge_entries WHERE lower(topic) = lower(?) LIMIT 1",
      cleanTopic,
    );
    const ts = nowIso();
    if (existing) {
      if (preserveUserEdits && existing.source === "user") return mapKnowledge(existing);
      db.run(
        `UPDATE knowledge_entries
         SET category = ?, keywords = ?, content = ?, source = ?, source_url = ?, updated_at = ?
         WHERE id = ?`,
        String(category || existing.category).trim(),
        String(keywords || existing.keywords).trim().toLowerCase(),
        cleanContent,
        String(source || existing.source).trim(),
        sourceUrl ?? existing.source_url,
        ts,
        existing.id,
      );
      return mapKnowledge(db.get("SELECT * FROM knowledge_entries WHERE id = ?", existing.id));
    }
    const newId = id || uid("knw");
    db.run(
      `INSERT INTO knowledge_entries (id, topic, category, keywords, content, source, source_url, use_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      newId,
      cleanTopic,
      String(category || "general").trim(),
      String(keywords || cleanTopic).trim().toLowerCase(),
      cleanContent,
      String(source || "user").trim(),
      sourceUrl || null,
      ts,
      ts,
    );
    return mapKnowledge(db.get("SELECT * FROM knowledge_entries WHERE id = ?", newId));
  }

  function listKnowledge({ category, search } = {}) {
    const clauses = [];
    const params = [];
    if (category) {
      clauses.push("category = ?");
      params.push(category);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = db
      .all(`SELECT * FROM knowledge_entries ${where} ORDER BY use_count DESC, updated_at DESC`, ...params)
      .map(mapKnowledge);
    const q = String(search || "").trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.topic.toLowerCase().includes(q) ||
        r.keywords.toLowerCase().includes(q) ||
        r.content.toLowerCase().includes(q),
    );
  }

  function markKnowledgeUsed(id) {
    db.run(
      "UPDATE knowledge_entries SET use_count = use_count + 1, last_used_at = ? WHERE id = ?",
      nowIso(),
      id,
    );
  }

  function deleteKnowledge(id) {
    return (db.run("DELETE FROM knowledge_entries WHERE id = ?", id)?.changes || 0) > 0;
  }

  // -------- Verified Fast-Path Procedure Memory (Repeated Job Acceleration) --------
  function mapProcedure(row) {
    if (!row) return null;
    return {
      id: row.id,
      jobId: row.job_id,
      stageId: row.stage_id,
      windowHint: row.window_hint || "",
      actions: safeParse(row.actions_json, []),
      successCount: row.success_count || 0,
      failCount: row.fail_count || 0,
      lastUsedAt: row.last_used_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function saveProcedure({ jobId, stageId, windowHint = "", actions = [] }) {
    if (!jobId || !stageId || !Array.isArray(actions) || !actions.length) return null;
    const ts = nowIso();
    const existing = db.get(
      "SELECT * FROM learned_procedures WHERE job_id = ? AND stage_id = ?",
      jobId,
      stageId,
    );
    const cleanHint = String(windowHint || "").trim().toLowerCase().slice(0, 80);
    if (existing) {
      db.run(
        `UPDATE learned_procedures
         SET window_hint = ?, actions_json = ?, success_count = success_count + 1, fail_count = 0, last_used_at = ?, updated_at = ?
         WHERE id = ?`,
        cleanHint,
        JSON.stringify(actions),
        ts,
        ts,
        existing.id,
      );
      return mapProcedure(db.get("SELECT * FROM learned_procedures WHERE id = ?", existing.id));
    }
    const id = uid("proc");
    db.run(
      `INSERT INTO learned_procedures (id, job_id, stage_id, window_hint, actions_json, success_count, fail_count, last_used_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
      id,
      jobId,
      stageId,
      cleanHint,
      JSON.stringify(actions),
      ts,
      ts,
      ts,
    );
    return mapProcedure(db.get("SELECT * FROM learned_procedures WHERE id = ?", id));
  }

  function getProcedure(jobId, stageId) {
    return mapProcedure(
      db.get("SELECT * FROM learned_procedures WHERE job_id = ? AND stage_id = ?", jobId, stageId),
    );
  }

  function listProcedures(jobId) {
    return db
      .all("SELECT * FROM learned_procedures WHERE job_id = ? ORDER BY updated_at DESC", jobId)
      .map(mapProcedure);
  }

  function recordProcedureOutcome(jobId, stageId, ok) {
    const ts = nowIso();
    if (ok) {
      db.run(
        `UPDATE learned_procedures
         SET success_count = success_count + 1, fail_count = 0, last_used_at = ?, updated_at = ?
         WHERE job_id = ? AND stage_id = ?`,
        ts,
        ts,
        jobId,
        stageId,
      );
    } else {
      db.run(
        `UPDATE learned_procedures
         SET fail_count = fail_count + 1, updated_at = ?
         WHERE job_id = ? AND stage_id = ?`,
        ts,
        jobId,
        stageId,
      );
    }
    return getProcedure(jobId, stageId);
  }

  function clearProcedures(jobId) {
    return (db.run("DELETE FROM learned_procedures WHERE job_id = ?", jobId)?.changes || 0) > 0;
  }

  // -------- Autonomous Self-Built Skills (Dynamic Toolsmith Registry) --------
  function mapCustomSkill(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      description: row.description || "",
      runtime: row.runtime || "python",
      entryFile: row.entry_file,
      argsHint: row.args_hint || "",
      tags: row.tags || "",
      packages: safeParse(row.packages_json, []),
      createdByJobId: row.created_by_job_id || null,
      useCount: row.use_count || 0,
      failCount: row.fail_count || 0,
      lastVerifiedAt: row.last_verified_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function saveCustomSkill(input = {}) {
    const cleanName = String(input.name || "").trim().toLowerCase();
    if (!cleanName) throw Error("Custom skill name is required.");
    const ts = nowIso();
    const existing = db.get("SELECT * FROM custom_skills WHERE name = ?", cleanName);
    const packages = Array.isArray(input.packages) ? [...new Set(input.packages.map((p) => String(p).trim()).filter(Boolean))] : [];
    if (existing) {
      db.run(
        `UPDATE custom_skills
         SET description = ?, runtime = ?, entry_file = ?, args_hint = ?, tags = ?, packages_json = ?,
             last_verified_at = COALESCE(?, last_verified_at), updated_at = ?
         WHERE id = ?`,
        input.description !== undefined ? String(input.description).trim().slice(0, 400) : existing.description,
        input.runtime || existing.runtime,
        input.entryFile || existing.entry_file,
        input.argsHint !== undefined ? String(input.argsHint).trim().slice(0, 240) : existing.args_hint,
        input.tags !== undefined ? String(input.tags).trim().slice(0, 200) : existing.tags,
        JSON.stringify(packages.length ? packages : safeParse(existing.packages_json, [])),
        input.verified ? ts : null,
        ts,
        existing.id,
      );
      return mapCustomSkill(db.get("SELECT * FROM custom_skills WHERE id = ?", existing.id));
    }
    const id = input.id || uid("skl");
    db.run(
      `INSERT INTO custom_skills
       (id, name, description, runtime, entry_file, args_hint, tags, packages_json, created_by_job_id, use_count, fail_count, last_verified_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
      id,
      cleanName,
      String(input.description || "").trim().slice(0, 400),
      String(input.runtime || "python").trim(),
      String(input.entryFile || "").trim(),
      String(input.argsHint || "").trim().slice(0, 240),
      String(input.tags || "").trim().slice(0, 200),
      JSON.stringify(packages),
      input.createdByJobId || null,
      input.verified ? ts : null,
      ts,
      ts,
    );
    return mapCustomSkill(db.get("SELECT * FROM custom_skills WHERE id = ?", id));
  }

  function getCustomSkill(idOrName) {
    const q = String(idOrName || "").trim();
    if (!q) return null;
    return mapCustomSkill(
      db.get("SELECT * FROM custom_skills WHERE id = ? OR name = ?", q, q.toLowerCase()),
    );
  }

  function listCustomSkills({ search, runtime } = {}) {
    const clauses = [];
    const params = [];
    if (runtime) {
      clauses.push("runtime = ?");
      params.push(String(runtime).trim());
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = db
      .all(`SELECT * FROM custom_skills ${where} ORDER BY use_count DESC, updated_at DESC`, ...params)
      .map(mapCustomSkill);
    const q = String(search || "").trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.tags.toLowerCase().includes(q),
    );
  }

  function recordCustomSkillOutcome(idOrName, ok) {
    const skill = getCustomSkill(idOrName);
    if (!skill) return null;
    const ts = nowIso();
    if (ok) {
      db.run(
        "UPDATE custom_skills SET use_count = use_count + 1, fail_count = 0, last_verified_at = ?, updated_at = ? WHERE id = ?",
        ts,
        ts,
        skill.id,
      );
    } else {
      db.run(
        "UPDATE custom_skills SET fail_count = fail_count + 1, updated_at = ? WHERE id = ?",
        ts,
        skill.id,
      );
    }
    return getCustomSkill(skill.id);
  }

  function deleteCustomSkill(idOrName) {
    const skill = getCustomSkill(idOrName);
    if (!skill) return false;
    return (db.run("DELETE FROM custom_skills WHERE id = ?", skill.id)?.changes || 0) > 0;
  }

  return {
    emptyPlaybook,
    createJob,
    getJob,
    listJobs,
    updateJob,
    duplicateJob,
    deleteJob,
    addMessage,
    listMessages,
    memorySet,
    memoryGet,
    memoryAppend,
    memoryDelete,
    memorySnapshot,
    getLatestWorkingMemory,
    addRule,
    listRules,
    updateRule,
    deleteRule,
    createRun,
    getRun,
    updateRun,
    listRuns,
    addRunStep,
    listRunSteps,
    createIncident,
    getIncident,
    listIncidents,
    resolveIncident,
    createSchedule,
    getSchedule,
    listSchedules,
    updateSchedule,
    deleteSchedule,
    createRecording,
    updateRecording,
    getSetting,
    setSetting,
    listAllSettings,
    upsertKnowledge,
    listKnowledge,
    markKnowledgeUsed,
    deleteKnowledge,
    saveProcedure,
    getProcedure,
    listProcedures,
    recordProcedureOutcome,
    clearProcedures,
    saveCustomSkill,
    getCustomSkill,
    listCustomSkills,
    recordCustomSkillOutcome,
    deleteCustomSkill,
  };
}

module.exports = { createMemoryStore, emptyPlaybook };
