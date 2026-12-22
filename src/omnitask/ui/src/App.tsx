import { useCallback, useEffect, useState } from "react";
import { PanelLeftOpen } from "lucide-react";
import { call, subscribe } from "./api";
import type {
  AutonomyMode,
  BootstrapPayload,
  ExecutionMode,
  IncidentRecord,
  InteractionPrefs,
  JobDetailPayload,
  JobRecord,
  LLMConfigView,
  LLMProfile,
  LLMRoles,
  NavTab,
  PriorityLevel,
  RunRecord,
  RunStepRecord,
  SchedulerStatus,
  ScheduleRecord,
  ScheduleType,
  TraceEntry,
} from "./types";
import { Sidebar } from "./components/Sidebar";
import { JobWorkspace } from "./components/JobWorkspace";
import { Inspector } from "./components/Inspector";
import { ScheduleView } from "./components/ScheduleView";
import { LogsView } from "./components/LogsView";
import { SettingsView } from "./components/SettingsView";
import { OmniBar } from "./components/OmniBar";
import { OnboardingModal } from "./components/OnboardingModal";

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
  const [liveTrace, setLiveTrace] = useState<TraceEntry[]>([]);
  const [liveStatus, setLiveStatus] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [isTeaching, setIsTeaching] = useState(false);
  const [runElapsedSec, setRunElapsedSec] = useState(0);
  const [isRecording, setIsRecording] = useState(false);
  const [interruptBanner, setInterruptBanner] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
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
    if (!data.settings.hasCompletedOnboarding) {
      setShowGuide(true);
    }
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
    if (!isRunning) {
      setRunElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setRunElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [isRunning]);

  useEffect(() => {
    const unsubEvent = subscribe("omnitask:event", (evt) => {
      const ev = evt as {
        type: string;
        step?: RunStepRecord;
        reason?: string;
        message?: string;
        entry?: TraceEntry;
      };
      if (ev.type === "run_started") {
        setIsRunning(true);
        setLiveSteps([]);
        setLiveTrace([]);
        setLiveStatus("Starting…");
        setInterruptBanner(null);
      } else if (ev.type === "status") {
        if (ev.message) setLiveStatus(ev.message);
        if (ev.entry) setLiveTrace((prev) => [...prev, ev.entry!]);
      } else if (ev.type === "step_completed" && ev.step) {
        setLiveSteps((prev) => [...prev, ev.step!]);
      } else if (ev.type === "run_finished") {
        setIsRunning(false);
        setLiveStatus("");
        setLiveTrace([]);
        refreshAll().catch(() => {});
        if (selectedJobId) loadJobDetail(selectedJobId).catch(() => {});
      } else if (ev.type === "interrupt") {
        setIsRunning(false);
        setLiveStatus("");
        setInterruptBanner(ev.reason || "Stopped by user (Esc).");
      }
    });
    const unsubSch = subscribe("omnitask:scheduler", (st) => {
      setSchedulerStatus(st as SchedulerStatus);
    });
    const unsubRec = subscribe("omnitask:recorder", (st) => {
      const state = st as { recording?: boolean; compiling?: boolean };
      setIsRecording(!!state.recording);
      if (state.compiling) {
        setIsTeaching(true);
      } else if (state.compiling === false) {
        setIsTeaching(false);
        if (selectedJobId) loadJobDetail(selectedJobId).catch(() => {});
      }
    });
    const unsubInt = subscribe("omnitask:interrupt", (st) => {
      setIsRunning(false);
      setInterruptBanner((st as { reason?: string }).reason || "Stopped.");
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
      executionMode: boot?.settings.defaultExecutionMode || "standard",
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

  async function finishGuide(options?: { openSettings?: boolean; createJob?: boolean }) {
    setShowGuide(false);
    await call("omnitask:settings:save", { key: "hasCompletedOnboarding", value: true });
    if (options?.openSettings) {
      setActiveTab("settings");
    } else if (options?.createJob && jobs.length === 0) {
      await createNewJob();
    }
  }

  if (!boot) {
    return <div className="loading-screen">{errorMsg || "Loading OmniTask…"}</div>;
  }

  const openIncidentCount = incidents.filter((i) => i.status === "open").length;

  return (
    <div className="app-shell">
      {sidebarOpen && (
        <Sidebar
          jobs={jobs}
          selectedJobId={selectedJobId}
          activeTab={activeTab}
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
          onCollapse={() => setSidebarOpen(false)}
        />
      )}

      {activeTab === "jobs" &&
        (jobDetail ? (
          <JobWorkspace
            detail={jobDetail}
            liveSteps={liveSteps}
            liveTrace={liveTrace}
            liveStatus={liveStatus}
            isRunning={isRunning}
            isTeaching={isTeaching}
            runElapsedSec={runElapsedSec}
            isRecording={isRecording}
            interruptBanner={interruptBanner}
            sidebarOpen={sidebarOpen}
            inspectorOpen={inspectorOpen}
            audioStatus={boot.audioStatus}
            onOpenSidebar={() => setSidebarOpen(true)}
            onToggleInspector={() => setInspectorOpen((o) => !o)}
            onRename={(name) => handleSaveJobPatch(jobDetail.job.id, { name, autoNamed: false })}
            onChangeMode={(autonomyMode: AutonomyMode) =>
              handleSaveJobPatch(jobDetail.job.id, { autonomyMode })
            }
            onChangeExecutionMode={(executionMode: ExecutionMode) =>
              handleSaveJobPatch(jobDetail.job.id, { executionMode })
            }
            onTeach={async (instruction) => {
              setIsTeaching(true);
              let runRequested = false;
              try {
                const res = await call<{ action?: string }>("omnitask:teach:send", {
                  jobId: jobDetail.job.id,
                  instruction,
                });
                runRequested = res?.action === "run_requested";
                await refreshAll();
                await loadJobDetail(jobDetail.job.id);
              } finally {
                setIsTeaching(false);
              }
              if (runRequested && !isRunning) {
                setLiveSteps([]);
                setIsRunning(true);
                try {
                  await call("omnitask:runtime:run", { jobId: jobDetail.job.id });
                } catch (err) {
                  setInterruptBanner((err as Error).message);
                } finally {
                  setIsRunning(false);
                  await refreshAll();
                  await loadJobDetail(jobDetail.job.id);
                }
              }
            }}
            onToggleRun={async () => {
              if (isRunning) {
                await call("omnitask:runtime:stop");
                setIsRunning(false);
                return;
              }
              setLiveSteps([]);
              setIsRunning(true);
              try {
                await call("omnitask:runtime:run", { jobId: jobDetail.job.id });
              } catch (err) {
                setInterruptBanner((err as Error).message);
              } finally {
                setIsRunning(false);
                await refreshAll();
                await loadJobDetail(jobDetail.job.id);
              }
            }}
            onToggleRecord={async () => {
              if (isRecording) {
                setIsRecording(false);
                setIsTeaching(true);
                try {
                  await call("omnitask:recorder:stop");
                } catch (err) {
                  setInterruptBanner((err as Error).message);
                } finally {
                  setIsRecording(false);
                  setIsTeaching(false);
                  await refreshAll();
                  await loadJobDetail(jobDetail.job.id);
                }
              } else {
                try {
                  await call("omnitask:recorder:start", { jobId: jobDetail.job.id });
                  setIsRecording(true);
                } catch (err) {
                  setInterruptBanner((err as Error).message);
                  setIsRecording(false);
                }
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
          <div className="workspace">
            {!sidebarOpen && (
              <header className="topbar">
                <button className="icon-btn" title="Show sidebar" onClick={() => setSidebarOpen(true)}>
                  <PanelLeftOpen size={17} />
                </button>
              </header>
            )}
            <div className="thread-scroll">
              <div className="empty-hero">
                <h1>What should OmniTask learn?</h1>
                <p>
                  Create a job to teach any desktop workflow by conversation, voice, or screen demonstration.
                </p>
                <button className="btn btn-primary" onClick={createNewJob}>
                  New job
                </button>
              </div>
            </div>
          </div>
        ))}

      {activeTab === "schedule" && (
        <ScheduleView
          jobs={jobs}
          schedules={schedules}
          status={schedulerStatus}
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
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
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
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
            setLiveSteps([]);
            setIsRunning(true);
            try {
              await call("omnitask:runtime:run", { jobId });
            } catch (err) {
              setInterruptBanner((err as Error).message);
            } finally {
              setIsRunning(false);
              await refreshAll();
              await loadJobDetail(jobId);
            }
          }}
        />
      )}

      {activeTab === "settings" && (
        <SettingsView
          version={boot.version}
          protocols={boot.protocols}
          llmConfig={boot.llmConfig}
          llmProfiles={boot.llmProfiles || []}
          llmRoles={boot.llmRoles || { standard: "", live: "", reasoning: "", fallback: "" }}
          roleMeta={boot.roleMeta || []}
          skillsDir={boot.skillsDir || ""}
          audioStatus={boot.audioStatus}
          theme={theme}
          startAtLogin={boot.settings.startAtLogin}
          hideWindowDuringRuns={boot.settings.hideWindowDuringRuns}
          allowWebResearch={boot.settings.allowWebResearch ?? true}
          enableFastPath={boot.settings.enableFastPath ?? true}
          allowAutoFallback={boot.settings.allowAutoFallback ?? true}
          allowSelfBuiltSkills={boot.settings.allowSelfBuiltSkills ?? true}
          defaultExecutionMode={boot.settings.defaultExecutionMode || "standard"}
          hotkey={boot.settings.hotkey}
          interactionPrefs={boot.settings.interactionPrefs}
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          onSaveLlmConfig={(cfg: LLMConfigView) =>
            setBoot((prev) => (prev ? { ...prev, llmConfig: cfg } : prev))
          }
          onUpdateRouting={(profiles: LLMProfile[], roles: LLMRoles) =>
            setBoot((prev) =>
              prev ? { ...prev, llmProfiles: profiles, llmRoles: roles } : prev,
            )
          }
          onSaveInteractionPrefs={async (next: InteractionPrefs) => {
            setBoot((prev) =>
              prev ? { ...prev, settings: { ...prev.settings, interactionPrefs: next } } : prev,
            );
            await call("omnitask:settings:save", { key: "interactionPrefs", value: next });
          }}
          onChangeTheme={async (nextTheme) => {
            setTheme(nextTheme);
            document.documentElement.setAttribute("data-theme", nextTheme);
            await call("omnitask:settings:save", { key: "theme", value: nextTheme });
          }}
          onSaveSetting={async (key, value) => {
            await call("omnitask:settings:save", { key, value });
            await refreshAll();
          }}
          onShowGuide={() => setShowGuide(true)}
        />
      )}

      {activeTab === "jobs" && jobDetail && inspectorOpen && (
        <Inspector
          detail={jobDetail}
          allJobs={jobs}
          onClose={() => setInspectorOpen(false)}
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
      )}

      {showGuide && (
        <OnboardingModal
          protocols={boot.protocols}
          onFinish={finishGuide}
        />
      )}
    </div>
  );
}
