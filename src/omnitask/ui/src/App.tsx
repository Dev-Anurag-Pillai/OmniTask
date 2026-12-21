import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { call, subscribe } from "./api";
import type {
  AutonomyMode,
  BootstrapPayload,
  IncidentRecord,
  JobDetailPayload,
  JobRecord,
  LLMConfigView,
  NavTab,
  PriorityLevel,
  RunRecord,
  RunStepRecord,
  SchedulerStatus,
  ScheduleRecord,
  ScheduleType,
} from "./types";
import { Sidebar } from "./components/Sidebar";
import { JobWorkspace } from "./components/JobWorkspace";
import { Inspector } from "./components/Inspector";
import { ScheduleView } from "./components/ScheduleView";
import { LogsView } from "./components/LogsView";
import { SettingsView } from "./components/SettingsView";
import { OmniBar } from "./components/OmniBar";

export function App() {
  if (window.location.hash === "#/omnibar") {
    return <OmniBar />;
  }
  return <StudioApp />;
}

function StudioApp() {

  const [boot, setBoot] = useState<BootstrapPayload | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [schedulerStatus, setSchedulerStatus] = useState<SchedulerStatus>({
    paused: false,
    queue: { paused: false, active: null, queued: [] },
    nextScheduled: null,
    webhookUrl: null,
  });
  const [activeTab, setActiveTab] = useState<NavTab>("jobs");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [jobDetail, setJobDetail] = useState<JobDetailPayload | null>(null);
  const [liveSteps, setLiveSteps] = useState<RunStepRecord[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [interruptBanner, setInterruptBanner] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    const data = await call<BootstrapPayload>("omnitask:bootstrap");
    setBoot(data);
    setJobs(data.jobs);
    setSchedules(data.schedules);
    setRuns(data.runs);
    setIncidents(data.incidents);
    setSchedulerStatus(data.schedulerStatus);
    setIsRecording(data.recording);
    setTheme(data.settings.theme || "dark");
    document.documentElement.setAttribute("data-theme", data.settings.theme || "dark");
    if (!selectedJobId && data.jobs[0]) setSelectedJobId(data.jobs[0].id);
  }, [selectedJobId]);

  const loadJobDetail = useCallback(async (jobId: string) => {
    const detail = await call<JobDetailPayload>("omnitask:jobs:get", { jobId });
    setJobDetail(detail);
  }, []);

  useEffect(() => {
    refreshAll().catch((e) => setErrorMsg((e as Error).message));
  }, [refreshAll]);

  useEffect(() => {
    if (selectedJobId) {
      loadJobDetail(selectedJobId).catch(() => {});
    } else {
      setJobDetail(null);
    }
  }, [selectedJobId, loadJobDetail]);

  useEffect(() => {
    const unsubEvent = subscribe("omnitask:event", (evt) => {
      const ev = evt as {
        type: string;
        step?: RunStepRecord;
        run?: RunRecord;
        reason?: string;
      };
      if (ev.type === "run_started") {
        setIsRunning(true);
        setLiveSteps([]);
        setInterruptBanner(null);
      } else if (ev.type === "step_completed" && ev.step) {
        setLiveSteps((prev) => [...prev, ev.step!]);
      } else if (ev.type === "run_finished") {
        setIsRunning(false);
        refreshAll().catch(() => {});
        if (selectedJobId) loadJobDetail(selectedJobId).catch(() => {});
      } else if (ev.type === "interrupt") {
        setIsRunning(false);
        setInterruptBanner(ev.reason || "Stopped by user (Esc).");
      }
    });
    const unsubSch = subscribe("omnitask:scheduler", (st) => {
      setSchedulerStatus(st as SchedulerStatus);
    });
    const unsubRec = subscribe("omnitask:recorder", (st) => {
      setIsRecording(!!(st as { recording?: boolean }).recording);
    });
    const unsubInt = subscribe("omnitask:interrupt", (st) => {
      setIsRunning(false);
      setInterruptBanner((st as { reason?: string }).reason || "Emergency stop triggered.");
    });
    return () => {
      unsubEvent();
      unsubSch();
      unsubRec();
      unsubInt();
    };
  }, [refreshAll, loadJobDetail, selectedJobId]);

  async function createNewJob() {
    const created = await call<JobRecord>("omnitask:jobs:create", {
      name: "Untitled Job",
      autoNamed: true,
      autonomyMode: boot?.settings.defaultAutonomyMode || "supervised",
    });
    await refreshAll();
    setSelectedJobId(created.id);
    setActiveTab("jobs");
  }

  async function handleSaveJobPatch(jobId: string, patch: Partial<JobRecord>) {
    await call("omnitask:jobs:update", { jobId, patch });
    await refreshAll();
    if (selectedJobId === jobId) await loadJobDetail(jobId);
  }

  if (!boot) {
    return (
      <div className="empty-state">
        <div className="brand-mark" style={{ width: 42, height: 42 }}>OT</div>
        <div>{errorMsg || "Loading OmniTask Studio…"}</div>
      </div>
    );
  }

  const openIncidentCount = incidents.filter((i) => i.status === "open").length;

  return (
    <div className="app-shell">
      <Sidebar
        jobs={jobs}
        schedules={schedules}
        selectedJobId={selectedJobId}
        activeTab={activeTab}
        schedulerStatus={schedulerStatus}
        openIncidentCount={openIncidentCount}
        onSelectTab={setActiveTab}
        onSelectJob={(id) => {
          setSelectedJobId(id);
          setLiveSteps([]);
        }}
        onNewJob={createNewJob}
        onImportJob={async () => {
          const imported = await call<JobRecord | null>("omnitask:jobs:import-json");
          if (imported) {
            await refreshAll();
            setSelectedJobId(imported.id);
          }
        }}
        onTogglePin={(job) => handleSaveJobPatch(job.id, { pinned: !job.pinned })}
        onDuplicateJob={async (id) => {
          const copy = await call<JobRecord>("omnitask:jobs:duplicate", { jobId: id });
          await refreshAll();
          setSelectedJobId(copy.id);
        }}
        onExportJob={async (id) => {
          await call("omnitask:jobs:export-json", { jobId: id });
        }}
        onDeleteJob={async (id) => {
          await call("omnitask:jobs:delete", { jobId: id });
          if (selectedJobId === id) setSelectedJobId(null);
          await refreshAll();
        }}
        onTogglePauseAll={async () => {
          const st = await call<SchedulerStatus>("omnitask:scheduler:pause-all", {
            paused: !schedulerStatus.paused,
          });
          setSchedulerStatus(st);
        }}
      />

      {activeTab === "jobs" &&
        (jobDetail ? (
          <JobWorkspace
            detail={jobDetail}
            liveSteps={liveSteps}
            isRunning={isRunning}
            isRecording={isRecording}
            interruptBanner={interruptBanner}
            inspectorOpen={inspectorOpen}
            audioStatus={boot.audioStatus}
            onToggleInspector={() => setInspectorOpen((o) => !o)}
            onRename={(name) => handleSaveJobPatch(jobDetail.job.id, { name, autoNamed: false })}
            onChangeMode={(autonomyMode: AutonomyMode) =>
              handleSaveJobPatch(jobDetail.job.id, { autonomyMode })
            }
            onTeach={async (instruction) => {
              await call("omnitask:teach:send", { jobId: jobDetail.job.id, instruction });
              await refreshAll();
              await loadJobDetail(jobDetail.job.id);
            }}
            onRun={async (modeOverride) => {
              setLiveSteps([]);
              setIsRunning(true);
              try {
                await call("omnitask:runtime:run", {
                  jobId: jobDetail.job.id,
                  autonomyModeOverride: modeOverride,
                });
              } catch (err) {
                setInterruptBanner((err as Error).message);
              } finally {
                setIsRunning(false);
                await refreshAll();
                await loadJobDetail(jobDetail.job.id);
              }
            }}
            onStop={async () => {
              await call("omnitask:runtime:stop");
            }}
            onToggleRecord={async () => {
              if (isRecording) {
                await call("omnitask:recorder:stop");
                await loadJobDetail(jobDetail.job.id);
              } else {
                await call("omnitask:recorder:start", { jobId: jobDetail.job.id });
              }
            }}
            onCoachInterrupt={async (situation, behavior) => {
              await call("omnitask:coach:interrupt", {
                jobId: jobDetail.job.id,
                situation,
                behavior,
              });
              await loadJobDetail(jobDetail.job.id);
            }}
            onOpenIncidents={() => setActiveTab("logs")}
            onDismissInterrupt={() => setInterruptBanner(null)}
          />
        ) : (
          <div className="empty-state">
            <div style={{ fontSize: 18, fontWeight: 700, color: "var(--text)" }}>
              Welcome to OmniTask
            </div>
            <div className="muted" style={{ maxWidth: 460 }}>
              Train your autonomous AI workforce to handle any desktop, browser, or multi-app workflow through natural conversation or live demonstration.
            </div>
            <button className="btn btn-primary" onClick={createNewJob}>
              <Plus size={14} /> Create First Trained Job
            </button>
          </div>
        ))}

      {activeTab === "schedule" && (
        <ScheduleView
          jobs={jobs}
          schedules={schedules}
          status={schedulerStatus}
          onTogglePauseAll={async () => {
            const st = await call<SchedulerStatus>("omnitask:scheduler:pause-all", {
              paused: !schedulerStatus.paused,
            });
            setSchedulerStatus(st);
          }}
          onToggleSchedule={async (scheduleId, enabled) => {
            await call("omnitask:scheduler:toggle", { scheduleId, enabled });
            await refreshAll();
          }}
          onDeleteSchedule={async (scheduleId) => {
            await call("omnitask:scheduler:remove", { scheduleId });
            await refreshAll();
          }}
          onCancelQueued={async (itemId) => {
            await call("omnitask:scheduler:cancel-queued", { itemId });
          }}
          onOpenJob={(id) => {
            setSelectedJobId(id);
            setActiveTab("jobs");
          }}
        />
      )}

      {activeTab === "logs" && (
        <LogsView
          jobs={jobs}
          runs={runs}
          incidents={incidents}
          onCoachIncident={async (incidentId, situation, behavior) => {
            await call("omnitask:coach:incident", { incidentId, situation, behavior });
            await refreshAll();
            if (selectedJobId) await loadJobDetail(selectedJobId);
          }}
          onDismissIncident={async (incidentId) => {
            await call("omnitask:incidents:dismiss", { incidentId });
            await refreshAll();
          }}
          onRerunJob={async (jobId) => {
            setSelectedJobId(jobId);
            setActiveTab("jobs");
            await call("omnitask:runtime:run", { jobId });
            await refreshAll();
          }}
        />
      )}

      {activeTab === "settings" && (
        <SettingsView
          version={boot.version}
          protocols={boot.protocols}
          llmConfig={boot.llmConfig}
          audioStatus={boot.audioStatus}
          theme={theme}
          startAtLogin={boot.settings.startAtLogin}
          hotkey={boot.settings.hotkey}
          onSaveLlmConfig={(cfg: LLMConfigView) =>
            setBoot((prev) => (prev ? { ...prev, llmConfig: cfg } : prev))
          }
          onChangeTheme={async (nextTheme) => {
            setTheme(nextTheme);
            document.documentElement.setAttribute("data-theme", nextTheme);
            await call("omnitask:settings:save", { key: "theme", value: nextTheme });
          }}
          onSaveSetting={async (key, value) => {
            await call("omnitask:settings:save", { key, value });
            await refreshAll();
          }}
        />
      )}

      {activeTab === "jobs" && jobDetail && inspectorOpen ? (
        <Inspector
          detail={jobDetail}
          allJobs={jobs}
          onSavePlaybook={(patch) => handleSaveJobPatch(jobDetail.job.id, patch)}
          onAddRule={async (situation, behavior) => {
            await call("omnitask:rules:add", {
              jobId: jobDetail.job.id,
              situation,
              behavior,
              source: "manual",
            });
            await loadJobDetail(jobDetail.job.id);
          }}
          onToggleRule={async (ruleId, active) => {
            await call("omnitask:rules:update", { ruleId, patch: { active } });
            await loadJobDetail(jobDetail.job.id);
          }}
          onDeleteRule={async (ruleId) => {
            await call("omnitask:rules:delete", { ruleId });
            await loadJobDetail(jobDetail.job.id);
          }}
          onAddSchedule={async (payload: {
            jobId: string;
            type: ScheduleType;
            config: Record<string, unknown>;
            priority: PriorityLevel;
            maxRuntimeMs: number;
          }) => {
            await call("omnitask:scheduler:add", payload);
            await refreshAll();
            await loadJobDetail(jobDetail.job.id);
          }}
          onToggleSchedule={async (scheduleId, enabled) => {
            await call("omnitask:scheduler:toggle", { scheduleId, enabled });
            await refreshAll();
            await loadJobDetail(jobDetail.job.id);
          }}
          onDeleteSchedule={async (scheduleId) => {
            await call("omnitask:scheduler:remove", { scheduleId });
            await refreshAll();
            await loadJobDetail(jobDetail.job.id);
          }}
        />
      ) : (
        <div />
      )}
    </div>
  );
}
