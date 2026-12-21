import { useState } from "react";
import {
  Briefcase,
  CalendarClock,
  Copy,
  Download,
  FileText,
  PauseCircle,
  Pin,
  PlayCircle,
  Plus,
  Search,
  Settings,
  Trash2,
  Upload,
} from "lucide-react";
import type { JobRecord, NavTab, SchedulerStatus, ScheduleRecord } from "../types";

interface SidebarProps {
  jobs: JobRecord[];
  schedules: ScheduleRecord[];
  selectedJobId: string | null;
  activeTab: NavTab;
  schedulerStatus: SchedulerStatus;
  openIncidentCount: number;
  onSelectTab: (tab: NavTab) => void;
  onSelectJob: (jobId: string) => void;
  onNewJob: () => void;
  onImportJob: () => void;
  onTogglePin: (job: JobRecord) => void;
  onDuplicateJob: (jobId: string) => void;
  onExportJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
  onTogglePauseAll: () => void;
}

function formatCountdown(iso: string | null | undefined): string {
  if (!iso) return "No upcoming shifts";
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return "Due now";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `Next in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `Next in ${hrs}h ${mins % 60}m`;
}

export function Sidebar({
  jobs,
  schedules,
  selectedJobId,
  activeTab,
  schedulerStatus,
  openIncidentCount,
  onSelectTab,
  onSelectJob,
  onNewJob,
  onImportJob,
  onTogglePin,
  onDuplicateJob,
  onExportJob,
  onDeleteJob,
  onTogglePauseAll,
}: SidebarProps) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const filtered = query
    ? jobs.filter(
        (j) =>
          j.name.toLowerCase().includes(query) ||
          j.summary.toLowerCase().includes(query),
      )
    : jobs;

  const scheduleCountFor = (jobId: string) =>
    schedules.filter((s) => s.jobId === jobId && s.enabled).length;

  const statusText = schedulerStatus.paused
    ? "Scheduled shifts paused"
    : schedulerStatus.queue.active
      ? "Active shift running"
      : schedulerStatus.nextScheduled
        ? `${formatCountdown(schedulerStatus.nextScheduled.nextRunAt)} · ${schedulerStatus.nextScheduled.jobName}`
        : "Idle · Ready for shifts";

  const dotClass = schedulerStatus.paused
    ? "dot paused"
    : schedulerStatus.queue.active
      ? "dot busy"
      : "dot";

  return (
    <aside className="sidebar">
      <div className="brand-row">
        <div className="brand">
          <div className="brand-mark">OT</div>
          <div>
            <div className="brand-title">OmniTask</div>
            <div className="small dim">AI Workforce Studio</div>
          </div>
        </div>
      </div>

      <div className="status-pill" title={statusText}>
        <span className={dotClass} />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {statusText}
        </span>
      </div>

      <div className="sidebar-actions">
        <div className="row" style={{ gap: 6 }}>
          <button className="btn btn-primary" style={{ flex: 1 }} onClick={onNewJob}>
            <Plus size={14} /> New Trained Job
          </button>
          <button className="btn" title="Import .omnitask.json" onClick={onImportJob}>
            <Upload size={14} />
          </button>
        </div>
        <div className="search-box">
          <Search size={13} />
          <input
            placeholder="Search trained jobs…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <nav className="nav-tabs">
        <button
          className={`nav-tab ${activeTab === "jobs" ? "active" : ""}`}
          onClick={() => onSelectTab("jobs")}
        >
          <Briefcase size={14} /> Jobs Studio
        </button>
        <button
          className={`nav-tab ${activeTab === "schedule" ? "active" : ""}`}
          onClick={() => onSelectTab("schedule")}
        >
          <CalendarClock size={14} /> Workday Schedule
        </button>
        <button
          className={`nav-tab ${activeTab === "logs" ? "active" : ""}`}
          onClick={() => onSelectTab("logs")}
        >
          <FileText size={14} />
          <span style={{ flex: 1 }}>Run Logs & Incidents</span>
          {openIncidentCount > 0 && <span className="badge danger">{openIncidentCount}</span>}
        </button>
        <button
          className={`nav-tab ${activeTab === "settings" ? "active" : ""}`}
          onClick={() => onSelectTab("settings")}
        >
          <Settings size={14} /> Settings
        </button>
      </nav>

      <div className="jobs-header">
        <span>Trained Jobs ({filtered.length})</span>
      </div>

      <div className="jobs-list">
        {filtered.length === 0 ? (
          <div className="small dim" style={{ padding: "8px 6px" }}>
            No trained jobs yet. Create one to start teaching OmniTask.
          </div>
        ) : (
          filtered.map((job) => {
            const schCount = scheduleCountFor(job.id);
            return (
              <div
                key={job.id}
                className={`job-item ${selectedJobId === job.id && activeTab === "jobs" ? "active" : ""}`}
                onClick={() => {
                  onSelectJob(job.id);
                  onSelectTab("jobs");
                }}
              >
                <div className="job-item-main">
                  <div className="job-item-title">
                    {job.pinned ? "★ " : ""}
                    {job.name}
                  </div>
                  <div className="job-item-meta">
                    <span>{job.autonomyMode.replace("_", " ")}</span>
                    {schCount > 0 && <span className="badge accent">{schCount} sched</span>}
                  </div>
                </div>
                <div className="job-item-actions" onClick={(e) => e.stopPropagation()}>
                  <button className="icon-btn" title={job.pinned ? "Unpin" : "Pin"} onClick={() => onTogglePin(job)}>
                    <Pin size={12} />
                  </button>
                  <button className="icon-btn" title="Duplicate" onClick={() => onDuplicateJob(job.id)}>
                    <Copy size={12} />
                  </button>
                  <button className="icon-btn" title="Export .omnitask.json" onClick={() => onExportJob(job.id)}>
                    <Download size={12} />
                  </button>
                  <button className="icon-btn" title="Delete" onClick={() => onDeleteJob(job.id)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="sidebar-footer">
        <button
          className={`btn btn-sm ${schedulerStatus.paused ? "btn-success" : "btn-warn"}`}
          style={{ width: "100%" }}
          onClick={onTogglePauseAll}
        >
          {schedulerStatus.paused ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
          {schedulerStatus.paused ? "Resume All Shifts" : "Pause All Shifts"}
        </button>
      </div>
    </aside>
  );
}
