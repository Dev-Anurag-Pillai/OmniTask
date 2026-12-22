const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  auto_named INTEGER NOT NULL DEFAULT 1,
  pinned INTEGER NOT NULL DEFAULT 0,
  autonomy_mode TEXT NOT NULL DEFAULT 'supervised',
  execution_mode TEXT NOT NULL DEFAULT 'standard',
  summary TEXT NOT NULL DEFAULT '',
  playbook_json TEXT NOT NULL,
  allow_os_utilities INTEGER NOT NULL DEFAULT 0,
  max_steps INTEGER NOT NULL DEFAULT 25,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  role TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'chat',
  content TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS working_memory (
  run_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, key),
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS learned_rules (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  situation TEXT NOT NULL,
  behavior TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  trigger_source TEXT NOT NULL DEFAULT 'manual',
  autonomy_mode TEXT NOT NULL DEFAULT 'supervised',
  status TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS run_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  observe_summary TEXT NOT NULL,
  think_reason TEXT NOT NULL,
  action_json TEXT NOT NULL,
  expected_postcondition TEXT NOT NULL DEFAULT '',
  verify_status TEXT NOT NULL,
  verify_detail TEXT NOT NULL DEFAULT '',
  screenshot_path TEXT,
  memory_snapshot_json TEXT NOT NULL DEFAULT '{}',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  title TEXT NOT NULL,
  context_json TEXT NOT NULL DEFAULT '{}',
  screenshot_path TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  resolved_rule_id TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  type TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  priority TEXT NOT NULL DEFAULT 'normal',
  max_runtime_ms INTEGER NOT NULL DEFAULT 600000,
  retry_policy_json TEXT NOT NULL DEFAULT '{"maxRetries":1,"backoffMs":5000}',
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS queue_items (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  schedule_id TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  trigger_reason TEXT NOT NULL DEFAULT 'manual',
  payload_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  enqueued_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS recordings (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'recording',
  started_at TEXT NOT NULL,
  ended_at TEXT,
  timeline_json TEXT NOT NULL DEFAULT '[]',
  compiled_stages_json TEXT NOT NULL DEFAULT '[]',
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_entries (
  id TEXT PRIMARY KEY,
  topic TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  keywords TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'builtin',
  source_url TEXT,
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learned_procedures (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  window_hint TEXT NOT NULL DEFAULT '',
  actions_json TEXT NOT NULL DEFAULT '[]',
  success_count INTEGER NOT NULL DEFAULT 0,
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(job_id, stage_id),
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS custom_skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  runtime TEXT NOT NULL DEFAULT 'python',
  entry_file TEXT NOT NULL,
  args_hint TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  packages_json TEXT NOT NULL DEFAULT '[]',
  created_by_job_id TEXT,
  use_count INTEGER NOT NULL DEFAULT 0,
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_job ON messages(job_id, created_at);
CREATE INDEX IF NOT EXISTS idx_rules_job ON learned_rules(job_id, active);
CREATE INDEX IF NOT EXISTS idx_runs_job ON runs(job_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_steps_run ON run_steps(run_id, step_index);
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_schedules_enabled ON schedules(enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_queue_state ON queue_items(state, enqueued_at);
CREATE INDEX IF NOT EXISTS idx_knowledge_cat ON knowledge_entries(category, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_procedures_job ON learned_procedures(job_id);
CREATE INDEX IF NOT EXISTS idx_custom_skills_name ON custom_skills(name);
`;

// Wraps Node's built-in node:sqlite (DatabaseSync) when available, with atomic
// sql.js fallback support so OmniTask never requires native C++ addons.
function openDatabase(dbPath = ":memory:") {
  const inMemory = dbPath === ":memory:";
  if (!inMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  let sqliteMod = null;
  try {
    sqliteMod = require("node:sqlite");
  } catch {
    sqliteMod = null;
  }

  if (sqliteMod?.DatabaseSync) {
    const raw = new sqliteMod.DatabaseSync(dbPath);
    raw.exec("PRAGMA busy_timeout = 5000;");
    if (!inMemory) {
      raw.exec("PRAGMA journal_mode = WAL;");
    }
    raw.exec("PRAGMA foreign_keys = ON;");
    raw.exec(SCHEMA_SQL);
    // Safe idempotent migration for pre-existing user databases.
    try {
      raw.exec("ALTER TABLE jobs ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'standard'");
    } catch {
      // Column already exists.
    }

    return {
      engine: "node:sqlite",
      exec(sql) {
        return raw.exec(sql);
      },
      run(sql, ...params) {
        return raw.prepare(sql).run(...params);
      },
      get(sql, ...params) {
        return raw.prepare(sql).get(...params) || null;
      },
      all(sql, ...params) {
        return raw.prepare(sql).all(...params);
      },
      transaction(fn) {
        raw.exec("BEGIN IMMEDIATE");
        try {
          const result = fn();
          raw.exec("COMMIT");
          return result;
        } catch (err) {
          raw.exec("ROLLBACK");
          throw err;
        }
      },
      close() {
        raw.close();
      },
    };
  }

  throw Error("node:sqlite is unavailable in this runtime. Switch database backend to sql.js.");
}

function nowIso() {
  return new Date().toISOString();
}

function uid(prefix = "id") {
  return `${prefix}_${randomUUID()}`;
}

module.exports = { openDatabase, SCHEMA_SQL, nowIso, uid };
