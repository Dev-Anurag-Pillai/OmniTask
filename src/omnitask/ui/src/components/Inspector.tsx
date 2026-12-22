import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2, X } from "lucide-react";
import { call } from "../api";
import type {
  JobDetailPayload,
  JobRecord,
  PriorityLevel,
  ProcedureRecord,
  ScheduleType,
  SkillStage,
} from "../types";

const DEFAULT_SCH_VALUES: Record<ScheduleType, string> = {
  cron: "0 9 * * 1-5",
  interval: "15",
  once: "",
  folder: "",
  window: "",
  chain: "",
  webhook: "local-webhook",
};

const SCH_PLACEHOLDERS: Record<ScheduleType, string> = {
  cron: "0 9 * * 1-5",
  interval: "Minutes (e.g. 15)",
  once: "",
  folder: "C:\\Path\\To\\Watch",
  window: "Window title substring",
  chain: "",
  webhook: "local-webhook",
};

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
  const [context, setContext] = useState(detail.job.playbook.context);
  const [errorPolicy, setErrorPolicy] = useState(detail.job.playbook.errorPolicy);
  const [stages, setStages] = useState<SkillStage[]>(detail.job.playbook.stages || []);
  const [maxSteps, setMaxSteps] = useState<number>(detail.job.maxSteps || 25);
  const [editingStageId, setEditingStageId] = useState<string | null>(null);
  const [saveNote, setSaveNote] = useState("");
  const [procedures, setProcedures] = useState<ProcedureRecord[]>([]);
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
    setContext(detail.job.playbook.context || "");
    setErrorPolicy(detail.job.playbook.errorPolicy);
    setStages(detail.job.playbook.stages || []);
    setMaxSteps(detail.job.maxSteps || 25);
    setSaveNote("");
    call<ProcedureRecord[]>("omnitask:procedures:list", { jobId: detail.job.id })
      .then((list) => setProcedures(list || []))
      .catch(() => setProcedures([]));
  }, [detail.job.id, detail.job.updatedAt]);

  const memoryEntries = Object.entries(detail.workingMemory?.entries || {});

  function updateStage(id: string, patch: Partial<SkillStage>) {
    setStages((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  function moveStage(index: number, dir: -1 | 1) {
    const nextIdx = index + dir;
    if (nextIdx < 0 || nextIdx >= stages.length) return;
    setStages((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  }

  function addStage() {
    const id = `stg_${Date.now()}`;
    setStages((prev) => [
      ...prev,
      {
        id,
        title: `Stage ${prev.length + 1}`,
        intent: "",
        guidance: "",
        verifyCondition: "Confirm expected visual or file state before moving on.",
        parameters: [],
      },
    ]);
    setEditingStageId(id);
  }

  function removeStage(id: string) {
    setStages((prev) => prev.filter((s) => s.id !== id));
    if (editingStageId === id) setEditingStageId(null);
  }

  async function savePlaybookChanges() {
    await onSavePlaybook({
      maxSteps: Math.max(1, Math.min(200, Number(maxSteps) || 25)),
      playbook: {
        ...detail.job.playbook,
        goal,
        context,
        errorPolicy,
        stages,
      },
    });
    setSaveNote("Saved.");
    setTimeout(() => setSaveNote(""), 2000);
  }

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
                rows={2}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Describe the end goal…"
              />
            </div>

            <div className="field">
              <label>Context / Apps</label>
              <input
                className="input"
                type="text"
                value={context}
                onChange={(e) => setContext(e.target.value)}
                placeholder="Folders, browser tabs, apps…"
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

            <div className="row-between">
              <label className="switch-row small muted" style={{ flex: 1 }}>
                <span>Allow OS file, clipboard &amp; script tools</span>
                <input
                  type="checkbox"
                  checked={detail.job.allowOsUtilities}
                  onChange={(e) => onSavePlaybook({ allowOsUtilities: e.target.checked })}
                />
              </label>
            </div>

            <div className="field">
              <label>Max steps per run (1–200)</label>
              <input
                className="input"
                type="number"
                min={1}
                max={200}
                value={maxSteps}
                onChange={(e) => setMaxSteps(Number(e.target.value))}
              />
            </div>

            {stages.length > 0 && (
              <div className="row-between list-item" style={{ flexDirection: "row", alignItems: "center", padding: "8px 10px" }}>
                <span className="small muted">
                  Cached fast-path stages:{" "}
                  <strong className="mono">
                    {procedures.filter((p) => p.successCount >= 1 && p.failCount < 2).length}/{stages.length}
                  </strong>
                </span>
                {procedures.length > 0 && (
                  <button
                    className="btn btn-sm btn-ghost"
                    onClick={async () => {
                      await call("omnitask:procedures:clear", { jobId: detail.job.id });
                      setProcedures([]);
                    }}
                  >
                    Reset cache
                  </button>
                )}
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
              <div className="row-between">
                <span className="small muted" style={{ fontWeight: 600 }}>
                  Stages ({stages.length})
                </span>
                <button className="btn btn-sm btn-ghost" onClick={addStage}>
                  <Plus size={13} /> Add stage
                </button>
              </div>
              {stages.length === 0 ? (
                <div className="small dim">No stages yet. Teach via chat, Watch & Learn, or add manually.</div>
              ) : (
                stages.map((s, i) => {
                  const open = editingStageId === s.id;
                  return (
                    <div key={s.id} className="list-item" style={{ gap: 8 }}>
                      <div className="row-between">
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ padding: 0, height: "auto", flex: 1, justifyContent: "flex-start" }}
                          onClick={() => setEditingStageId(open ? null : s.id)}
                        >
                          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                            {i + 1}. {s.title}
                          </span>
                        </button>
                        <div className="row" style={{ gap: 2 }}>
                          <button
                            className="icon-btn icon-btn-sm"
                            title="Move up"
                            disabled={i === 0}
                            onClick={() => moveStage(i, -1)}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            className="icon-btn icon-btn-sm"
                            title="Move down"
                            disabled={i === stages.length - 1}
                            onClick={() => moveStage(i, 1)}
                          >
                            <ArrowDown size={12} />
                          </button>
                          <button
                            className="icon-btn icon-btn-sm"
                            title="Delete stage"
                            onClick={() => removeStage(s.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      {!open && s.intent && <div className="small dim">{s.intent}</div>}

                      {open && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <div className="field">
                            <label>Title</label>
                            <input
                              className="input"
                              type="text"
                              value={s.title}
                              onChange={(e) => updateStage(s.id, { title: e.target.value })}
                            />
                          </div>
                          <div className="field">
                            <label>Intent (why)</label>
                            <textarea
                              className="input"
                              rows={2}
                              value={s.intent}
                              onChange={(e) => updateStage(s.id, { intent: e.target.value })}
                            />
                          </div>
                          <div className="field">
                            <label>Guidance (how)</label>
                            <textarea
                              className="input"
                              rows={2}
                              value={s.guidance}
                              onChange={(e) => updateStage(s.id, { guidance: e.target.value })}
                            />
                          </div>
                          <div className="field">
                            <label>Verify condition</label>
                            <input
                              className="input"
                              type="text"
                              value={s.verifyCondition}
                              onChange={(e) => updateStage(s.id, { verifyCondition: e.target.value })}
                            />
                          </div>
                          <div className="field">
                            <label>Parameters (comma-separated)</label>
                            <input
                              className="input"
                              type="text"
                              value={(s.parameters || []).join(", ")}
                              onChange={(e) =>
                                updateStage(s.id, {
                                  parameters: e.target.value
                                    .split(",")
                                    .map((p) => p.trim())
                                    .filter(Boolean),
                                })
                              }
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="row" style={{ marginTop: 4 }}>
              <button className="btn btn-primary btn-sm" onClick={savePlaybookChanges}>
                Save playbook
              </button>
              {saveNote && <span className="small dim">{saveNote}</span>}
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
                placeholder="A popup or missing field appears…"
              />
            </div>
            <div className="field">
              <label>Do</label>
              <input
                type="text"
                className="input"
                value={newBehavior}
                onChange={(e) => setNewBehavior(e.target.value)}
                placeholder="Move file to trouble_facing and log reason…"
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
                onChange={(e) => {
                  const next = e.target.value as ScheduleType;
                  setSchType(next);
                  setSchValue(DEFAULT_SCH_VALUES[next]);
                }}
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
                  placeholder={SCH_PLACEHOLDERS[schType]}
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
