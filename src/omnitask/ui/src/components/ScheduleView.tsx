import { PanelLeftOpen, Pause, Play, Trash2 } from "lucide-react";
import type { JobRecord, SchedulerStatus, ScheduleRecord } from "../types";

interface ScheduleViewProps {
  jobs: JobRecord[];
  schedules: ScheduleRecord[];
  status: SchedulerStatus;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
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
  sidebarOpen,
  onOpenSidebar,
  onTogglePauseAll,
  onToggleSchedule,
  onDeleteSchedule,
  onCancelQueued,
  onOpenJob,
}: ScheduleViewProps) {
  const jobName = (id: string) => jobs.find((j) => j.id === id)?.name || id;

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
              <h1 className="page-title">Schedule</h1>
              <p className="page-sub">
                Upcoming autonomous shifts and conflict-free desktop execution queue.
              </p>
            </div>
            <button
              className={`btn btn-sm ${status.paused ? "btn-primary" : ""}`}
              onClick={onTogglePauseAll}
            >
              {status.paused ? <Play size={13} fill="currentColor" /> : <Pause size={13} fill="currentColor" />}
              {status.paused ? "Resume schedule" : "Pause schedule"}
            </button>
          </div>

          <div className="grid-2">
            <div className="section">
              <div className="section-title">
                <span>Active job</span>
                <span className={`pill ${status.queue.active ? "warn" : "ok"}`}>
                  {status.queue.active ? "Running" : "Idle"}
                </span>
              </div>
              {status.queue.active ? (
                <div className="small">
                  <strong>{jobName(status.queue.active.jobId)}</strong>
                  <div className="dim">{status.queue.active.priority} · {status.queue.active.triggerReason}</div>
                </div>
              ) : (
                <div className="small dim">Desktop control is free.</div>
              )}
            </div>

            <div className="section">
              <div className="section-title">
                <span>Queued</span>
                <span className="pill">{status.queue.queued.length}</span>
              </div>
              {status.queue.queued.length === 0 ? (
                <div className="small dim">Nothing waiting in queue.</div>
              ) : (
                status.queue.queued.map((item) => (
                  <div key={item.id} className="row-between small">
                    <span>{jobName(item.jobId)} · {item.priority}</span>
                    <button className="btn btn-sm btn-ghost" onClick={() => onCancelQueued(item.id)}>
                      Remove
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="section">
            <div className="section-title">
              <span>Triggers</span>
              <span className="pill">{schedules.length}</span>
            </div>
            {schedules.length === 0 ? (
              <div className="small dim">
                Open a job, click the right panel button, and add a trigger under Triggers.
              </div>
            ) : (
              schedules.map((s) => (
                <div key={s.id} className="list-item">
                  <div className="row-between">
                    <div style={{ cursor: "pointer" }} onClick={() => onOpenJob(s.jobId)}>
                      <div className="row">
                        <strong className="small">{jobName(s.jobId)}</strong>
                        <span className="pill">{s.type}</span>
                        <span className="pill">{s.priority}</span>
                      </div>
                      <div className="small dim mono" style={{ marginTop: 3 }}>
                        {JSON.stringify(s.config)}
                      </div>
                    </div>
                    <div className="row">
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onChange={(e) => onToggleSchedule(s.id, e.target.checked)}
                      />
                      <button className="icon-btn icon-btn-sm" onClick={() => onDeleteSchedule(s.id)}>
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
