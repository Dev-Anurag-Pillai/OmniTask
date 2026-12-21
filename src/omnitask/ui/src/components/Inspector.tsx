import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type {
  JobDetailPayload,
  JobRecord,
  PriorityLevel,
  ScheduleType,
} from "../types";

type InspectorTab = "playbook" | "memory" | "rules" | "schedule";

interface InspectorProps {
  detail: JobDetailPayload;
  allJobs: JobRecord[];
  onSavePlaybook: (patch: Partial<JobRecord>) => Promise<void>;
  onAddRule: (situation: string, behavior: string) => Promise<void>;
  onToggleRule: (ruleId: string, active: boolean) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
  onAddSchedule: (payload: {
    jobId: string;
    type: ScheduleType;
    config: Record<string, unknown>;
    priority: PriorityLevel;
    maxRuntimeMs: number;
  }) => Promise<void>;
  onToggleSchedule: (scheduleId: string, enabled: boolean) => Promise<void>;
  onDeleteSchedule: (scheduleId: string) => Promise<void>;
}

export function Inspector({
  detail,
  allJobs,
  onSavePlaybook,
  onAddRule,
  onToggleRule,
  onDeleteRule,
  onAddSchedule,
  onToggleSchedule,
  onDeleteSchedule,
}: InspectorProps) {
  const [tab, setTab] = useState<InspectorTab>("playbook");
  const [goal, setGoal] = useState(detail.job.playbook.goal);
  const [errorPolicy, setErrorPolicy] = useState(detail.job.playbook.errorPolicy);
  const [newSituation, setNewSituation] = useState("");
  const [newBehavior, setNewBehavior] = useState("");
  const [schType, setSchType] = useState<ScheduleType>("cron");
  const [schPriority, setSchPriority] = useState<PriorityLevel>("normal");
  const [schValue, setSchValue] = useState("0 9 * * 1-5");
  const [schAfterJobId, setSchAfterJobId] = useState(allJobs.find((j) => j.id !== detail.job.id)?.id || "");

  useEffect(() => {
    setGoal(detail.job.playbook.goal);
    setErrorPolicy(detail.job.playbook.errorPolicy);
  }, [detail.job.id, detail.job.playbook.goal, detail.job.playbook.errorPolicy]);

  const memoryEntries = Object.entries(detail.workingMemory?.entries || {});

  async function submitSchedule() {
    let config: Record<string, unknown> = {};
    if (schType === "cron") config = { expression: schValue.trim() || "0 9 * * 1-5" };
    else if (schType === "interval") config = { intervalMs: Math.max(10_000, Number(schValue) * 60_000 || 300_000) };
    else if (schType === "once") config = { runAt: schValue };
    else if (schType === "folder") config = { directory: schValue.trim() };
    else if (schType === "window") config = { titlePattern: schValue.trim() };
    else if (schType === "chain") config = { afterJobId: schAfterJobId, onStatus: "completed" };
    else if (schType === "webhook") config = { label: schValue.trim() || "local-webhook" };

    await onAddSchedule({
      jobId: detail.job.id,
      type: schType,
      config,
      priority: schPriority,
      maxRuntimeMs: 600_000,
    });
  }

  return (
    <aside className="inspector">
      <div className="inspector-tabs">
        {(
          [
            ["playbook", "Playbook"],
            ["memory", "Memory"],
            ["rules", "Rules"],
            ["schedule", "Triggers"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            className={`inspector-tab ${tab === id ? "active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="inspector-body">
        {tab === "playbook" && (
          <>
            <div className="card">
              <div className="card-title">Living Skill Goal</div>
              <textarea
                rows={3}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Describe the end goal of this job…"
              />
              <div className="field">
                <label>Error Policy</label>
                <textarea
                  rows={2}
                  value={errorPolicy}
                  onChange={(e) => setErrorPolicy(e.target.value)}
                />
              </div>
              <label className="switch-row small muted">
                <span>Allow fast-path OS utilities (clipboard/fs/exec)</span>
                <input
                  type="checkbox"
                  checked={detail.job.allowOsUtilities}
                  onChange={(e) => onSavePlaybook({ allowOsUtilities: e.target.checked })}
                />
              </label>
              <button
                className="btn btn-primary btn-sm"
                onClick={() =>
                  onSavePlaybook({
                    playbook: { ...detail.job.playbook, goal, errorPolicy },
                  })
                }
              >
                Save Playbook
              </button>
            </div>

            <div className="card">
              <div className="card-title">
                <span>Semantic Stages</span>
                <span className="badge">{detail.job.playbook.stages.length}</span>
              </div>
              {detail.job.playbook.stages.length === 0 ? (
                <div className="small dim">Teach via chat or Watch & Learn to populate stages.</div>
              ) : (
                detail.job.playbook.stages.map((s, i) => (
                  <div
                    key={s.id}
                    style={{
                      padding: 9,
                      borderRadius: 8,
                      border: "1px solid var(--border)",
                      background: "var(--bg-panel)",
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 12 }}>
                      {i + 1}. {s.title}
                    </div>
                    <div className="small muted" style={{ marginTop: 3 }}>
                      <strong>Intent:</strong> {s.intent}
                    </div>
                    <div className="small dim" style={{ marginTop: 2 }}>
                      <strong>Verify:</strong> {s.verifyCondition}
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === "memory" && (
          <div className="card">
            <div className="card-title">
              <span>Working Memory Scratchpad</span>
              <span className="badge">{memoryEntries.length}</span>
            </div>
            {detail.workingMemory?.runId && (
              <div className="small dim mono">run: {detail.workingMemory.runId.slice(0, 18)}…</div>
            )}
            {memoryEntries.length === 0 ? (
              <div className="small dim">
                Key-value state stored by OmniTask during runs appears here live.
              </div>
            ) : (
              memoryEntries.map(([k, v]) => (
                <div
                  key={k}
                  style={{
                    padding: 8,
                    borderRadius: 8,
                    border: "1px solid var(--border)",
                    background: "var(--bg-panel)",
                  }}
                >
                  <div className="mono small" style={{ color: "var(--accent-hover)" }}>
                    {k}
                  </div>
                  <pre className="mono small" style={{ margin: "3px 0 0", whiteSpace: "pre-wrap" }}>
                    {JSON.stringify(v, null, 2)}
                  </pre>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "rules" && (
          <>
            <div className="card">
              <div className="card-title">Add Permanent Rule</div>
              <div className="field">
                <label>WHEN (situation)</label>
                <input
                  type="text"
                  value={newSituation}
                  onChange={(e) => setNewSituation(e.target.value)}
                  placeholder="A timeout modal appears…"
                />
              </div>
              <div className="field">
                <label>DO (behavior)</label>
                <input
                  type="text"
                  value={newBehavior}
                  onChange={(e) => setNewBehavior(e.target.value)}
                  placeholder="Click Retry and wait 2 seconds…"
                />
              </div>
              <button
                className="btn btn-primary btn-sm"
                onClick={async () => {
                  if (!newSituation.trim() || !newBehavior.trim()) return;
                  await onAddRule(newSituation, newBehavior);
                  setNewSituation("");
                  setNewBehavior("");
                }}
              >
                <Plus size={13} /> Save Rule
              </button>
            </div>

            <div className="card">
              <div className="card-title">
                <span>Learned Rules</span>
                <span className="badge">{detail.rules.length}</span>
              </div>
              {detail.rules.length === 0 ? (
                <div className="small dim">
                  No rules learned yet. Use live interrupt or incident coaching to add permanent behavior.
                </div>
              ) : (
                detail.rules.map((r) => (
                  <div
                    key={r.id}
                    style={{
                      padding: 9,
                      borderRadius: 8,
                      border: "1px solid var(--border)",
                      background: "var(--bg-panel)",
                      opacity: r.active ? 1 : 0.55,
                    }}
                  >
                    <div className="small">
                      <strong>WHEN</strong> {r.situation}
                    </div>
                    <div className="small" style={{ marginTop: 3 }}>
                      <strong>DO</strong> {r.behavior}
                    </div>
                    <div className="row-between" style={{ marginTop: 6 }}>
                      <span className="badge">{r.source}</span>
                      <div className="row" style={{ gap: 4 }}>
                        <input
                          type="checkbox"
                          checked={r.active}
                          onChange={(e) => onToggleRule(r.id, e.target.checked)}
                        />
                        <button className="icon-btn" onClick={() => onDeleteRule(r.id)}>
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === "schedule" && (
          <>
            <div className="card">
              <div className="card-title">Add Autonomous Trigger</div>
              <div className="field">
                <label>Trigger Type</label>
                <select value={schType} onChange={(e) => setSchType(e.target.value as ScheduleType)}>
                  <option value="cron">Cron Schedule</option>
                  <option value="interval">Interval (minutes)</option>
                  <option value="once">Run Once (Date/Time)</option>
                  <option value="chain">Chained After Job</option>
                  <option value="folder">Folder Watcher</option>
                  <option value="window">Window / Alert Watcher</option>
                  <option value="webhook">Local Webhook Trigger</option>
                </select>
              </div>
              {schType === "chain" ? (
                <div className="field">
                  <label>Run After Job</label>
                  <select value={schAfterJobId} onChange={(e) => setSchAfterJobId(e.target.value)}>
                    {allJobs
                      .filter((j) => j.id !== detail.job.id)
                      .map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.name}
                        </option>
                      ))}
                  </select>
                </div>
              ) : (
                <div className="field">
                  <label>
                    {schType === "cron"
                      ? "Cron Expression (5-field)"
                      : schType === "interval"
                        ? "Repeat Every (minutes)"
                        : schType === "once"
                          ? "Date & Time"
                          : schType === "folder"
                            ? "Directory Path"
                            : schType === "window"
                              ? "Window Title Regex"
                              : "Trigger Label"}
                  </label>
                  <input
                    type={schType === "once" ? "datetime-local" : "text"}
                    value={schValue}
                    onChange={(e) => setSchValue(e.target.value)}
                  />
                </div>
              )}
              <div className="field">
                <label>Priority</label>
                <select
                  value={schPriority}
                  onChange={(e) => setSchPriority(e.target.value as PriorityLevel)}
                >
                  <option value="critical">Critical</option>
                  <option value="normal">Normal</option>
                  <option value="background">Background</option>
                </select>
              </div>
              <button className="btn btn-primary btn-sm" onClick={submitSchedule}>
                <Plus size={13} /> Save Trigger
              </button>
            </div>

            <div className="card">
              <div className="card-title">Configured Triggers ({detail.schedules.length})</div>
              {detail.schedules.length === 0 ? (
                <div className="small dim">No triggers configured for this job.</div>
              ) : (
                detail.schedules.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      padding: 9,
                      borderRadius: 8,
                      border: "1px solid var(--border)",
                      background: "var(--bg-panel)",
                    }}
                  >
                    <div className="row-between">
                      <span className="badge accent">{s.type}</span>
                      <div className="row" style={{ gap: 4 }}>
                        <input
                          type="checkbox"
                          checked={s.enabled}
                          onChange={(e) => onToggleSchedule(s.id, e.target.checked)}
                        />
                        <button className="icon-btn" onClick={() => onDeleteSchedule(s.id)}>
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                    <div className="small dim mono" style={{ marginTop: 4 }}>
                      {JSON.stringify(s.config)}
                    </div>
                    {s.nextRunAt && (
                      <div className="small muted" style={{ marginTop: 3 }}>
                        Next: {new Date(s.nextRunAt).toLocaleString()}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
