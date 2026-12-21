import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  Mic,
  MicOff,
  PanelRight,
  Play,
  Send,
  ShieldAlert,
  Square,
  TestTube2,
} from "lucide-react";
import { startDictation } from "../voice";
import type {
  AudioStatus,
  AutonomyMode,
  JobDetailPayload,
  RunStepRecord,
} from "../types";

interface JobWorkspaceProps {
  detail: JobDetailPayload;
  liveSteps: RunStepRecord[];
  isRunning: boolean;
  isRecording: boolean;
  interruptBanner: string | null;
  inspectorOpen: boolean;
  audioStatus: AudioStatus;
  onToggleInspector: () => void;
  onRename: (name: string) => Promise<void>;
  onChangeMode: (mode: AutonomyMode) => Promise<void>;
  onTeach: (instruction: string) => Promise<void>;
  onRun: (modeOverride?: AutonomyMode) => Promise<void>;
  onStop: () => Promise<void>;
  onToggleRecord: () => Promise<void>;
  onCoachInterrupt: (situation: string, behavior: string) => Promise<void>;
  onOpenIncidents: () => void;
  onDismissInterrupt: () => void;
}

export function JobWorkspace({
  detail,
  liveSteps,
  isRunning,
  isRecording,
  interruptBanner,
  inspectorOpen,
  audioStatus,
  onToggleInspector,
  onRename,
  onChangeMode,
  onTeach,
  onRun,
  onStop,
  onToggleRecord,
  onCoachInterrupt,
  onOpenIncidents,
  onDismissInterrupt,
}: JobWorkspaceProps) {
  const [title, setTitle] = useState(detail.job.name);
  const [draft, setDraft] = useState("");
  const [dictating, setDictating] = useState(false);
  const [expandedStep, setExpandedStep] = useState<string | null>(null);
  const [coachSit, setCoachSit] = useState("Encountering this obstacle again");
  const [coachBeh, setCoachBeh] = useState("");
  const stopDictationRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setTitle(detail.job.name);
  }, [detail.job.id, detail.job.name]);

  const openIncidents = detail.incidents.filter((i) => i.status === "open").length;

  function toggleVoice() {
    if (dictating) {
      stopDictationRef.current?.();
      stopDictationRef.current = null;
      setDictating(false);
      return;
    }
    const stop = startDictation({
      onTranscript: (text, isFinal) => {
        if (isFinal) setDraft((prev) => (prev ? `${prev} ${text}` : text));
      },
      onError: () => setDictating(false),
      onEnd: () => setDictating(false),
    });
    if (stop) {
      stopDictationRef.current = stop;
      setDictating(true);
    }
  }

  async function submitDraft() {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    await onTeach(text);
  }

  return (
    <div className="workspace">
      <div className="topbar">
        <div className="topbar-left">
          <input
            className="job-title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => {
              if (title.trim() && title.trim() !== detail.job.name) onRename(title.trim());
            }}
          />
          <select
            value={detail.job.autonomyMode}
            onChange={(e) => onChangeMode(e.target.value as AutonomyMode)}
            title="Autonomy Mode"
          >
            <option value="guide">Guide</option>
            <option value="dry_run">Dry-Run</option>
            <option value="supervised">Supervised</option>
            <option value="autonomous">Full Autonomous</option>
          </select>
          {detail.schedules.some((s) => s.enabled) && (
            <span className="badge accent">Scheduled</span>
          )}
        </div>

        <div className="topbar-actions">
          <button
            className={`btn btn-sm ${isRecording ? "btn-danger" : ""}`}
            onClick={onToggleRecord}
          >
            <Eye size={13} /> {isRecording ? "Stop & Learn" : "Watch & Learn"}
          </button>
          <button className="btn btn-sm" onClick={() => onRun("dry_run")} disabled={isRunning}>
            <TestTube2 size={13} /> Dry Run
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => onRun()} disabled={isRunning}>
            <Play size={13} /> Run Now
          </button>
          {openIncidents > 0 && (
            <button className="btn btn-warn btn-sm" onClick={onOpenIncidents}>
              <ShieldAlert size={13} /> Coach Incidents ({openIncidents})
            </button>
          )}
          <button className="btn btn-danger btn-sm" onClick={onStop}>
            <Square size={12} /> Stop (Esc)
          </button>
          <button className="btn btn-ghost" title="Toggle Brain View" onClick={onToggleInspector}>
            <PanelRight size={15} />
          </button>
        </div>
      </div>

      {isRecording && (
        <div className="banner danger">
          <span>
            <strong>Watch & Learn active.</strong> Perform the workflow naturally on screen; press Esc or click Stop & Learn to compile semantic intent.
          </span>
        </div>
      )}

      {interruptBanner && (
        <div className="banner warn" style={{ flexDirection: "column", alignItems: "stretch" }}>
          <div className="row-between">
            <span>
              <strong>Paused & Ready for Coaching:</strong> {interruptBanner}
            </span>
            <button className="btn btn-ghost btn-sm" onClick={onDismissInterrupt}>
              Dismiss
            </button>
          </div>
          <div className="row">
            <input
              type="text"
              style={{ flex: 1 }}
              value={coachSit}
              onChange={(e) => setCoachSit(e.target.value)}
              placeholder="WHEN situation…"
            />
            <input
              type="text"
              style={{ flex: 1 }}
              value={coachBeh}
              onChange={(e) => setCoachBeh(e.target.value)}
              placeholder="DO permanent behavior…"
            />
            <button
              className="btn btn-primary btn-sm"
              onClick={async () => {
                if (!coachBeh.trim()) return;
                await onCoachInterrupt(coachSit, coachBeh);
                setCoachBeh("");
                onDismissInterrupt();
              }}
            >
              Save Rule
            </button>
          </div>
        </div>
      )}

      <div className="thread-scroll">
        {detail.messages.length === 0 && liveSteps.length === 0 && (
          <div className="empty-state">
            <div style={{ fontSize: 16, fontWeight: 650, color: "var(--text)" }}>
              Teach OmniTask this job
            </div>
            <div className="muted" style={{ maxWidth: 460 }}>
              Describe the workflow in natural language below, use voice dictation, or click{" "}
              <strong>Watch & Learn</strong> to demonstrate it once on screen.
            </div>
          </div>
        )}

        {detail.messages.map((msg) => (
          <div key={msg.id} className={`msg-card ${msg.role}`}>
            <div className="msg-meta">
              <span>{msg.role === "user" ? "You" : "OmniTask"}</span>
              <span className="badge">{msg.kind.replace("_", " ")}</span>
              <span>{new Date(msg.createdAt).toLocaleTimeString()}</span>
            </div>
            <div>{msg.content}</div>
          </div>
        ))}

        {liveSteps.map((step) => {
          const open = expandedStep === step.id;
          const statusClass =
            step.verifyStatus === "verified" || step.verifyStatus === "recovered"
              ? "ok"
              : step.verifyStatus === "failed"
                ? "danger"
                : "accent";
          return (
            <div key={step.id} className="exec-card">
              <button
                className="exec-card-header"
                onClick={() => setExpandedStep(open ? null : step.id)}
              >
                <span className="row">
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <strong>Step {step.stepIndex + 1}</strong>
                  <span className="muted">{String(step.action?.type || "step")}</span>
                </span>
                <span className="row">
                  <span className={`badge ${statusClass}`}>{step.verifyStatus}</span>
                  <span className="small dim mono">{step.durationMs}ms</span>
                </span>
              </button>
              {open && (
                <div className="exec-card-body">
                  <span className="exec-label">Sees</span>
                  <span>{step.observeSummary}</span>
                  <span className="exec-label">Why</span>
                  <span>{step.thinkReason}</span>
                  <span className="exec-label">Action</span>
                  <span className="mono small">{JSON.stringify(step.action)}</span>
                  <span className="exec-label">Verification</span>
                  <span>{step.verifyDetail}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="composer">
        <div className="composer-box">
          <button
            className={`btn btn-sm ${dictating ? "btn-danger" : ""}`}
            title={audioStatus.message}
            onClick={toggleVoice}
          >
            {dictating ? <MicOff size={14} /> : <Mic size={14} />}
          </button>
          <textarea
            placeholder="Teach a task, refine instructions, or add an exception rule… (Enter to send)"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submitDraft();
              }
            }}
          />
          <button className="btn btn-primary btn-sm" onClick={submitDraft} disabled={!draft.trim()}>
            <Send size={13} /> Send
          </button>
        </div>
        <div className="composer-hint">
          <span>
            Voice:{" "}
            {audioStatus.mode === "local-whisper"
              ? "Local loopback speech server"
              : "Built-in microphone dictation fallback"}
          </span>
          <span>Emergency Stop: Esc</span>
        </div>
      </div>
    </div>
  );
}
