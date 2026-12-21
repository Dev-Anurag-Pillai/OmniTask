import { useState } from "react";
import { CheckCircle2, ShieldAlert } from "lucide-react";
import type { IncidentRecord, JobRecord, RunRecord, RunStepRecord } from "../types";
import { call } from "../api";

interface LogsViewProps {
  jobs: JobRecord[];
  runs: RunRecord[];
  incidents: IncidentRecord[];
  onCoachIncident: (incidentId: string, situation: string, behavior: string) => Promise<void>;
  onDismissIncident: (incidentId: string) => Promise<void>;
  onRerunJob: (jobId: string) => Promise<void>;
}

export function LogsView({
  jobs,
  runs,
  incidents,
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
      <div className="page-scroll">
        <div className="page-header">
          <div>
            <h1 className="page-title">Run Logs & Incident Coaching</h1>
            <p className="page-sub">
              Review autonomous run timelines and teach permanent recovery rules for unresolved obstacles.
            </p>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <span className="row">
              <ShieldAlert size={15} /> Open Incidents
            </span>
            <span className={`badge ${openIncidents.length ? "danger" : "ok"}`}>
              {openIncidents.length}
            </span>
          </div>
          {openIncidents.length === 0 ? (
            <div className="small muted row">
              <CheckCircle2 size={14} /> No open incidents requiring coaching.
            </div>
          ) : (
            openIncidents.map((inc) => (
              <div
                key={inc.id}
                style={{
                  padding: 12,
                  borderRadius: 9,
                  border: "1px solid var(--border)",
                  background: "var(--bg-panel)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div className="row-between">
                  <div>
                    <strong>{inc.title}</strong>
                    <div className="small dim">
                      {jobName(inc.jobId)} · Step {inc.stepIndex + 1} ·{" "}
                      {new Date(inc.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <div className="row">
                    <button className="btn btn-sm" onClick={() => onRerunJob(inc.jobId)}>
                      Re-run Job
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => onDismissIncident(inc.id)}>
                      Dismiss
                    </button>
                  </div>
                </div>
                <div className="row">
                  <input
                    type="text"
                    style={{ flex: 1 }}
                    placeholder="WHEN situation…"
                    value={situationDraft[inc.id] ?? inc.title}
                    onChange={(e) =>
                      setSituationDraft((prev) => ({ ...prev, [inc.id]: e.target.value }))
                    }
                  />
                  <input
                    type="text"
                    style={{ flex: 1 }}
                    placeholder="DO permanent resolution…"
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
                    Teach Rule
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="grid-2">
          <div className="card">
            <div className="card-title">Recent Runs ({runs.length})</div>
            {runs.length === 0 ? (
              <div className="small muted">No executions recorded yet.</div>
            ) : (
              runs.map((run) => (
                <button
                  key={run.id}
                  className="exec-card-header"
                  style={{
                    borderRadius: 8,
                    border:
                      selectedRunId === run.id
                        ? "1px solid var(--accent)"
                        : "1px solid var(--border)",
                    background: "var(--bg-panel)",
                  }}
                  onClick={() => inspectRun(run.id)}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{jobName(run.jobId)}</div>
                    <div className="small dim">
                      {run.triggerSource} · {new Date(run.startedAt).toLocaleString()}
                    </div>
                  </div>
                  <span
                    className={`badge ${
                      run.status === "completed"
                        ? "ok"
                        : run.status === "failed"
                          ? "danger"
                          : "accent"
                    }`}
                  >
                    {run.status}
                  </span>
                </button>
              ))
            )}
          </div>

          <div className="card">
            <div className="card-title">Run Step Timeline</div>
            {!selectedRunId ? (
              <div className="small muted">Select a run on the left to inspect its steps.</div>
            ) : steps.length === 0 ? (
              <div className="small muted">No step records stored for this run.</div>
            ) : (
              steps.map((s) => (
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
                    <strong className="small">
                      Step {s.stepIndex + 1}: {String(s.action?.type || "step")}
                    </strong>
                    <span className="badge">{s.verifyStatus}</span>
                  </div>
                  <div className="small muted" style={{ marginTop: 3 }}>{s.thinkReason}</div>
                  <div className="small dim" style={{ marginTop: 2 }}>{s.verifyDetail}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
