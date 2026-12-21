import { PauseCircle, PlayCircle, Trash2 } from "lucide-react";
import type { JobRecord, SchedulerStatus, ScheduleRecord } from "../types";

interface ScheduleViewProps {
  jobs: JobRecord[];
  schedules: ScheduleRecord[];
  status: SchedulerStatus;
  onTogglePauseAll: () => Promise<void>;
  onToggleSchedule: (scheduleId: string, enabled: boolean) => Promise<void>;
  onDeleteSchedule: (scheduleId: string) => Promise<void>;
  onCancelQueued: (itemId: string) => Promise<void>;
  onOpenJob: (jobId: string) => void;
}

export function ScheduleView({
  jobs,
  schedules,
  status,
  onTogglePauseAll,
  onToggleSchedule,
  onDeleteSchedule,
  onCancelQueued,
  onOpenJob,
}: ScheduleViewProps) {
  const jobName = (id: string) => jobs.find((j) => j.id === id)?.name || id;

  return (
    <div className="workspace">
      <div className="page-scroll">
        <div className="page-header">
          <div>
            <h1 className="page-title">Workday Schedule</h1>
            <p className="page-sub">
              Priority-aware autonomous shift queue and conflict-free desktop Resource Arbiter.
            </p>
          </div>
          <button
            className={`btn ${status.paused ? "btn-success" : "btn-warn"}`}
            onClick={onTogglePauseAll}
          >
            {status.paused ? <PlayCircle size={15} /> : <PauseCircle size={15} />}
            {status.paused ? "Resume All Scheduled Jobs" : "Pause All Scheduled Jobs"}
          </button>
        </div>

        <div className="grid-2">
          <div className="card">
            <div className="card-title">
              <span>Active Seat (Resource Arbiter)</span>
              <span className={`badge ${status.queue.active ? "accent" : "ok"}`}>
                {status.queue.active ? "Locked" : "Available"}
              </span>
            </div>
            {status.queue.active ? (
              <div>
                <div style={{ fontWeight: 600 }}>{jobName(status.queue.active.jobId)}</div>
                <div className="small muted">
                  Priority: {status.queue.active.priority} · Trigger: {status.queue.active.triggerReason}
                </div>
              </div>
            ) : (
              <div className="small muted">No job is currently holding desktop control.</div>
            )}
          </div>

          <div className="card">
            <div className="card-title">
              <span>Pending Queue</span>
              <span className="badge">{status.queue.queued.length}</span>
            </div>
            {status.queue.queued.length === 0 ? (
              <div className="small muted">Queue is empty.</div>
            ) : (
              status.queue.queued.map((item) => (
                <div key={item.id} className="row-between">
                  <div>
                    <div className="small" style={{ fontWeight: 600 }}>{jobName(item.jobId)}</div>
                    <div className="small dim">
                      {item.priority} · {item.triggerReason}
                    </div>
                  </div>
                  <button className="btn btn-sm btn-ghost" onClick={() => onCancelQueued(item.id)}>
                    Cancel
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <span>Configured Autonomous Shifts & Triggers</span>
            <span className="badge">{schedules.length}</span>
          </div>
          {schedules.length === 0 ? (
            <div className="small muted">
              Select a trained job in Jobs Studio and add triggers from the Brain View inspector.
            </div>
          ) : (
            schedules.map((s) => (
              <div
                key={s.id}
                className="row-between"
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--border)",
                  background: "var(--bg-panel)",
                }}
              >
                <div style={{ cursor: "pointer" }} onClick={() => onOpenJob(s.jobId)}>
                  <div className="row">
                    <strong>{jobName(s.jobId)}</strong>
                    <span className="badge accent">{s.type}</span>
                    <span className="badge">{s.priority}</span>
                  </div>
                  <div className="small dim mono" style={{ marginTop: 3 }}>
                    {JSON.stringify(s.config)}
                  </div>
                  <div className="small muted" style={{ marginTop: 2 }}>
                    {s.nextRunAt
                      ? `Next run: ${new Date(s.nextRunAt).toLocaleString()}`
                      : s.lastRunAt
                        ? `Last run: ${new Date(s.lastRunAt).toLocaleString()} (${s.lastStatus || "done"})`
                        : "Event-triggered"}
                  </div>
                </div>
                <div className="row">
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onChange={(e) => onToggleSchedule(s.id, e.target.checked)}
                  />
                  <button className="icon-btn" onClick={() => onDeleteSchedule(s.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
