import { useState } from "react";
import { PanelLeftOpen } from "lucide-react";
import type { IncidentRecord, JobRecord, RunRecord, RunStepRecord } from "../types";
import { call } from "../api";

interface LogsViewProps {
  jobs: JobRecord[];
  runs: RunRecord[];
  incidents: IncidentRecord[];
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onCoachIncident: (incidentId: string, situation: string, behavior: string) => Promise<void>;
  onDismissIncident: (incidentId: string) => Promise<void>;
  onRerunJob: (jobId: string) => Promise<void>;
}

export function LogsView({
  jobs,
  runs,
  incidents,
  sidebarOpen,
  onOpenSidebar,
  onCoachIncident,
  onDismissIncident,
  onRerunJob,
}: LogsViewProps) {
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [steps, setSteps] = useState<RunStepRecord[]>([]);
  const [situationDraft, setSituationDraft] = useState<Record<string, string>>({});
  const [behaviorDraft, setBehaviorDraft] = useState<Record<string, string>>({});

  const jobName = (id: string) => jobs.find((j) => j.id === id)?.name || id;
  const openIncidents = incidents.filter((i) => i.status === "open");

  async function inspectRun(runId: string) {
    setSelectedRunId(runId);
    const list = await call<RunStepRecord[]>("omnitask:runs:steps", { runId });
    setSteps(list || []);
  }

  return (
    <div className="workspace">
      {!sidebarOpen && (
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-btn" title="Show sidebar" onClick={onOpenSidebar}>
              <PanelLeftOpen size={17} />
            </button>
          </div>
        </header>
      )}
      <div className="page-scroll">
        <div className="page-inner">
          <div className="page-header">
            <div>
              <h1 className="page-title">History</h1>
              <p className="page-sub">
                Past job runs and obstacles waiting for a permanent rule.
              </p>
            </div>
          </div>

          {openIncidents.length > 0 && (
            <div className="section">
              <div className="section-title">
                <span>Needs coaching</span>
                <span className="pill danger">{openIncidents.length}</span>
              </div>
              {openIncidents.map((inc) => (
                <div key={inc.id} className="list-item" style={{ gap: 8 }}>
                  <div className="row-between">
                    <div>
                      <strong className="small">{inc.title}</strong>
                      <div className="small dim">
                        {jobName(inc.jobId)} · Step {inc.stepIndex + 1}
                      </div>
                    </div>
                    <div className="row">
                      <button className="btn btn-sm" onClick={() => onRerunJob(inc.jobId)}>
                        Re-run
                      </button>
                      <button className="btn btn-sm btn-ghost" onClick={() => onDismissIncident(inc.id)}>
                        Dismiss
                      </button>
                    </div>
                  </div>
                  <div className="row">
                    <input
                      type="text"
                      className="input"
                      placeholder="When this happens…"
                      value={situationDraft[inc.id] ?? inc.title}
                      onChange={(e) =>
                        setSituationDraft((prev) => ({ ...prev, [inc.id]: e.target.value }))
                      }
                    />
                    <input
                      type="text"
                      className="input"
                      placeholder="Always do this…"
                      value={behaviorDraft[inc.id] || ""}
                      onChange={(e) =>
                        setBehaviorDraft((prev) => ({ ...prev, [inc.id]: e.target.value }))
                      }
                    />
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={async () => {
                        const beh = (behaviorDraft[inc.id] || "").trim();
                        if (!beh) return;
                        await onCoachIncident(inc.id, situationDraft[inc.id] ?? inc.title, beh);
                        setBehaviorDraft((prev) => ({ ...prev, [inc.id]: "" }));
                      }}
                    >
                      Save rule
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="grid-2">
            <div className="section">
              <div className="section-title">
                <span>Runs</span>
                <span className="pill">{runs.length}</span>
              </div>
              {runs.length === 0 ? (
                <div className="small dim">No runs recorded yet.</div>
              ) : (
                runs.map((run) => (
                  <button
                    key={run.id}
                    className="list-item"
                    style={{
                      width: "100%",
                      textAlign: "left",
                      cursor: "pointer",
                      borderColor: selectedRunId === run.id ? "var(--text-muted)" : "var(--border)",
                    }}
                    onClick={() => inspectRun(run.id)}
                  >
                    <div className="row-between">
                      <span className="small" style={{ fontWeight: 550, color: "var(--text)" }}>
                        {jobName(run.jobId)}
                      </span>
                      <span
                        className={`pill ${
                          run.status === "completed"
                            ? "ok"
                            : run.status === "failed"
                              ? "danger"
                              : ""
                        }`}
                      >
                        {run.status}
                      </span>
                    </div>
                    <div className="small dim">
                      {new Date(run.startedAt).toLocaleString()}
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="section">
              <div className="section-title">Steps</div>
              {!selectedRunId ? (
                <div className="small dim">Select a run to view its steps.</div>
              ) : steps.length === 0 ? (
                <div className="small dim">No steps logged.</div>
              ) : (
                steps.map((s) => (
                  <div key={s.id} className="list-item">
                    <div className="row-between">
                      <strong className="small">
                        {s.stepIndex + 1}. {String(s.action?.type || "step")}
                      </strong>
                      <span className="pill">{s.verifyStatus}</span>
                    </div>
                    <div className="small dim">{s.verifyDetail}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
