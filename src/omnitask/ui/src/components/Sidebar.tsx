import { useEffect, useState } from "react";
import {
  CalendarClock,
  Copy,
  Download,
  History,
  MoreHorizontal,
  PanelLeftClose,
  Pin,
  Search,
  Settings,
  SquarePen,
  Trash2,
  Upload,
} from "lucide-react";
import type { JobRecord, NavTab } from "../types";

interface SidebarProps {
  jobs: JobRecord[];
  selectedJobId: string | null;
  activeTab: NavTab;
  openIncidentCount: number;
  onSelectTab: (tab: NavTab) => void;
  onSelectJob: (jobId: string) => void;
  onNewJob: () => void;
  onImportJob: () => void;
  onTogglePin: (job: JobRecord) => void;
  onDuplicateJob: (jobId: string) => void;
  onExportJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
  onCollapse: () => void;
}

export function Sidebar({
  jobs,
  selectedJobId,
  activeTab,
  openIncidentCount,
  onSelectTab,
  onSelectJob,
  onNewJob,
  onImportJob,
  onTogglePin,
  onDuplicateJob,
  onExportJob,
  onDeleteJob,
  onCollapse,
}: SidebarProps) {
  const [search, setSearch] = useState("");
  const [menuJobId, setMenuJobId] = useState<string | null>(null);

  useEffect(() => {
    const close = () => setMenuJobId(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  const query = search.trim().toLowerCase();
  const filtered = query
    ? jobs.filter(
        (j) =>
          j.name.toLowerCase().includes(query) ||
          j.summary.toLowerCase().includes(query),
      )
    : jobs;

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="brand">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2.2" strokeDasharray="38 16" transform="rotate(-35 12 12)" />
            <circle cx="12" cy="12" r="2.8" fill="currentColor" />
          </svg>
          <span>OmniTask</span>
        </div>
        <button className="icon-btn icon-btn-sm" title="Hide sidebar" onClick={onCollapse}>
          <PanelLeftClose size={16} />
        </button>
      </div>

      <button className="sidebar-new-btn" onClick={onNewJob}>
        <SquarePen size={16} />
        <span>New job</span>
      </button>

      {jobs.length > 3 && (
        <div className="sidebar-search">
          <Search size={13} />
          <input
            placeholder="Search jobs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      )}

      <div className="sidebar-section-label">Jobs</div>

      <div className="jobs-list">
        {filtered.length === 0 ? (
          <div className="small dim" style={{ padding: "8px 10px" }}>
            {query ? "No matching jobs." : "No saved jobs yet."}
          </div>
        ) : (
          filtered.map((job) => {
            const isActive = selectedJobId === job.id && activeTab === "jobs";
            const menuOpen = menuJobId === job.id;
            return (
              <div
                key={job.id}
                className={`job-row ${isActive ? "active" : ""} ${menuOpen ? "menu-open" : ""}`}
                onClick={() => {
                  onSelectJob(job.id);
                  onSelectTab("jobs");
                }}
              >
                <span className="job-row-title">
                  {job.pinned ? "• " : ""}
                  {job.name}
                </span>
                <button
                  className="icon-btn icon-btn-sm job-row-more"
                  aria-label="Job options"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuJobId(menuOpen ? null : job.id);
                  }}
                >
                  <MoreHorizontal size={15} />
                </button>
                {menuOpen && (
                  <div className="row-menu" onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => {
                        onTogglePin(job);
                        setMenuJobId(null);
                      }}
                    >
                      <Pin size={13} /> {job.pinned ? "Unpin" : "Pin"}
                    </button>
                    <button
                      onClick={() => {
                        onDuplicateJob(job.id);
                        setMenuJobId(null);
                      }}
                    >
                      <Copy size={13} /> Duplicate
                    </button>
                    <button
                      onClick={() => {
                        onExportJob(job.id);
                        setMenuJobId(null);
                      }}
                    >
                      <Download size={13} /> Export JSON
                    </button>
                    <button
                      className="danger"
                      onClick={() => {
                        onDeleteJob(job.id);
                        setMenuJobId(null);
                      }}
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="sidebar-footer">
        <button className="nav-item" onClick={onImportJob}>
          <Upload size={15} />
          <span>Import job</span>
        </button>
        <button
          className={`nav-item ${activeTab === "schedule" ? "active" : ""}`}
          onClick={() => onSelectTab("schedule")}
        >
          <CalendarClock size={15} />
          <span>Schedule</span>
        </button>
        <button
          className={`nav-item ${activeTab === "logs" ? "active" : ""}`}
          onClick={() => onSelectTab("logs")}
        >
          <History size={15} />
          <span>History</span>
          {openIncidentCount > 0 && <span className="count-dot">{openIncidentCount}</span>}
        </button>
        <button
          className={`nav-item ${activeTab === "settings" ? "active" : ""}`}
          onClick={() => onSelectTab("settings")}
        >
          <Settings size={15} />
          <span>Settings</span>
        </button>
      </div>
    </aside>
  );
}
