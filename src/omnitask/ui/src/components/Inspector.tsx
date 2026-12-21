import { useEffect, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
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
  onClose: () => void;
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
  onClose,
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
  const [schAfterJobId, setSchAfterJobId] = useState(
    allJobs.find((j) => j.id !== detail.job.id)?.id || "",
  );

  useEffect(() => {
    setGoal(detail.job.playbook.goal);
    setErrorPolicy(detail.job.playbook.errorPolicy);
  }, [detail.job.id, detail.job.playbook.goal, detail.job.playbook.errorPolicy]);

  const memoryEntries = Object.entries(detail.workingMemory?.entries || {});

  async function submitSchedule() {
    let config: Record<string, unknown> = {};
    if (schType === "cron") config = { expression: schValue.trim() || "0 9 * * 1-5" };
    else if (schType === "interval") {
      config = { intervalMs: Math.max(10_000, Number(schValue) * 60_000 || 300_000) };
    } else if (schType === "once") config = { runAt: schValue };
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
      <div className="inspector-header">
        <span style={{ fontSize: 13.5, fontWeight: 600 }}>Job details</span>
        <button className="icon-btn icon-btn-sm" aria-label="Close details" onClick={onClose}>
          <X size={15} />
        </button>
      </div>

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
            <div className="field">
              <label>Goal</label>
              <textarea
                className="input"
                rows={3}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Describe the end goal…"
              />
            </div>

            <div className="field">
              <label>When blocked</label>
              <textarea
                className="input"
                rows={2}
                value={errorPolicy}
                onChange={(e) => setErrorPolicy(e.target.value)}
              />
            </div>

            <label className="switch-row small muted">
              <span>Allow OS utilities (clipboard / files)</span>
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
              Save playbook
            </button>

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
              <span className="small muted" style={{ fontWeight: 600 }}>
                Stages ({detail.job.playbook.stages.length})
              </span>
              {detail.job.playbook.stages.length === 0 ? (
                <div className="small dim">No stages yet. Teach via chat or Watch & Learn.</div>
              ) : (
                detail.job.playbook.stages.map((s, i) => (
                  <div key={s.id} className="list-item">
                    <div style={{ fontWeight: 550, fontSize: 12.5 }}>
                      {i + 1}. {s.title}
                    </div>
                    <div className="small dim">{s.intent}</div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === "memory" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span className="small muted" style={{ fontWeight: 600 }}>
              Working memory ({memoryEntries.length})
            </span>
            {memoryEntries.length === 0 ? (
              <div className="small dim">Dynamic key-value state appears here during runs.</div>
            ) : (
              memoryEntries.map(([k, v]) => (
                <div key={k} className="list-item">
                  <div className="mono small" style={{ fontWeight: 600 }}>{k}</div>
                  <pre className="mono small dim" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                    {JSON.stringify(v, null, 2)}
                  </pre>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "rules" && (
          <>
            <div className="field">
              <label>When</label>
              <input
                type="text"
                className="input"
                value={newSituation}
                onChange={(e) => setNewSituation(e.target.value)}
                placeholder="A popup or timeout appears…"
              />
            </div>
            <div className="field">
              <label>Do</label>
              <input
                type="text"
                className="input"
                value={newBehavior}
                onChange={(e) => setNewBehavior(e.target.value)}
                placeholder="Dismiss it and retry…"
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
              <Plus size={13} /> Add rule
            </button>

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
              {detail.rules.length === 0 ? (
                <div className="small dim">No permanent rules saved yet.</div>
              ) : (
                detail.rules.map((r) => (
                  <div key={r.id} className="list-item" style={{ opacity: r.active ? 1 : 0.5 }}>
                    <div className="small"><strong>When</strong> {r.situation}</div>
                    <div className="small muted"><strong>Do</strong> {r.behavior}</div>
                    <div className="row-between" style={{ marginTop: 4 }}>
                      <input
                        type="checkbox"
                        checked={r.active}
                        onChange={(e) => onToggleRule(r.id, e.target.checked)}
                      />
                      <button className="icon-btn icon-btn-sm" onClick={() => onDeleteRule(r.id)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === "schedule" && (
          <>
            <div className="field">
              <label>Trigger</label>
              <select
                className="input"
                value={schType}
                onChange={(e) => setSchType(e.target.value as ScheduleType)}
              >
                <option value="cron">Cron schedule</option>
                <option value="interval">Interval (minutes)</option>
                <option value="once">Run once</option>
                <option value="chain">After another job</option>
                <option value="folder">Folder change</option>
                <option value="window">Window title match</option>
                <option value="webhook">Local webhook</option>
              </select>
            </div>
            {schType === "chain" ? (
              <div className="field">
                <label>Run after</label>
                <select
                  className="input"
                  value={schAfterJobId}
                  onChange={(e) => setSchAfterJobId(e.target.value)}
                >
                  {allJobs
                    .filter((j) => j.id !== detail.job.id)
                    .map((j) => (
                      <option key={j.id} value={j.id}>{j.name}</option>
                    ))}
                </select>
              </div>
            ) : (
              <div className="field">
                <label>Value</label>
                <input
                  className="input"
                  type={schType === "once" ? "datetime-local" : "text"}
                  value={schValue}
                  onChange={(e) => setSchValue(e.target.value)}
                />
              </div>
            )}
            <div className="field">
              <label>Priority</label>
              <select
                className="input"
                value={schPriority}
                onChange={(e) => setSchPriority(e.target.value as PriorityLevel)}
              >
                <option value="critical">Critical</option>
                <option value="normal">Normal</option>
                <option value="background">Background</option>
              </select>
            </div>
            <button className="btn btn-primary btn-sm" onClick={submitSchedule}>
              <Plus size={13} /> Save trigger
            </button>

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
              {detail.schedules.map((s) => (
                <div key={s.id} className="list-item">
                  <div className="row-between">
                    <span className="pill">{s.type}</span>
                    <div className="row" style={{ gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onChange={(e) => onToggleSchedule(s.id, e.target.checked)}
                      />
                      <button className="icon-btn icon-btn-sm" onClick={() => onDeleteSchedule(s.id)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  <div className="small dim mono">{JSON.stringify(s.config)}</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
