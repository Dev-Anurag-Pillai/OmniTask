import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Mic,
  MicOff,
  PanelLeftOpen,
  PanelRight,
  Play,
  Square,
} from "lucide-react";
import { call, subscribe } from "../api";
import { startDictation } from "../voice";
import { startLivePcmMic } from "../live-audio";
import type {
  AudioStatus,
  AutonomyMode,
  ExecutionMode,
  JobDetailPayload,
  RunStepRecord,
  TraceEntry,
} from "../types";

interface JobWorkspaceProps {
  detail: JobDetailPayload;
  liveSteps: RunStepRecord[];
  liveTrace: TraceEntry[];
  liveStatus: string;
  isRunning: boolean;
  isTeaching: boolean;
  runElapsedSec: number;
  isRecording: boolean;
  interruptBanner: string | null;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  audioStatus: AudioStatus;
  onOpenSidebar: () => void;
  onToggleInspector: () => void;
  onRename: (name: string) => Promise<void>;
  onChangeMode: (mode: AutonomyMode) => Promise<void>;
  onChangeExecutionMode: (mode: ExecutionMode) => Promise<void>;
  onTeach: (instruction: string) => Promise<void>;
  onToggleRun: () => Promise<void>;
  onToggleRecord: () => Promise<void>;
  onCoachInterrupt: (situation: string, behavior: string) => Promise<void>;
  onOpenIncidents: () => void;
  onDismissInterrupt: () => void;
}

const STARTERS = [
  "Gather notes from an app and summarize them into a file",
  "Organize incoming files and verify every folder matches",
  "Check an alert window and take the right recovery action",
];

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function ThinkingBlock({
  label,
  active,
  trace,
  defaultOpen = false,
}: {
  label: string;
  active: boolean;
  trace: TraceEntry[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="thinking-block">
      <button className="thinking-toggle" onClick={() => setOpen((v) => !v)}>
        <span className={active ? "thinking-shimmer" : ""}>{label}</span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && (
        <div className="thinking-timeline">
          {trace.length === 0 ? (
            <div className="thinking-detail" style={{ paddingLeft: 0 }}>
              Preparing…
            </div>
          ) : (
            trace.map((entry, idx) => (
              <div key={`${entry.atMs}-${idx}`} className="thinking-entry">
                <div className="thinking-entry-head">
                  <span className="thinking-time">{formatElapsed(entry.atMs)}</span>
                  <span>{entry.label}</span>
                </div>
                {entry.detail && <div className="thinking-detail">{entry.detail}</div>}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function JobWorkspace({
  detail,
  liveSteps,
  liveTrace,
  liveStatus,
  isRunning,
  isTeaching,
  runElapsedSec,
  isRecording,
  interruptBanner,
  sidebarOpen,
  inspectorOpen,
  audioStatus,
  onOpenSidebar,
  onToggleInspector,
  onRename,
  onChangeMode,
  onChangeExecutionMode,
  onTeach,
  onToggleRun,
  onToggleRecord,
  onCoachInterrupt,
  onOpenIncidents,
  onDismissInterrupt,
}: JobWorkspaceProps) {
  const [title, setTitle] = useState(detail.job.name);
  const [draft, setDraft] = useState("");
  const [dictating, setDictating] = useState(false);
  const [expandedStep, setExpandedStep] = useState<string | null>(null);
  const [coachSit, setCoachSit] = useState("When this obstacle happens again");
  const [coachBeh, setCoachBeh] = useState("");
  const [liveVoiceOn, setLiveVoiceOn] = useState(false);
  const stopLiveMicRef = useRef<(() => void) | null>(null);
  const stopDictationRef = useRef<(() => void) | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isRunning && liveVoiceOn) {
      stopLiveMicRef.current?.();
      stopLiveMicRef.current = null;
      setLiveVoiceOn(false);
    }
  }, [isRunning, liveVoiceOn]);

  useEffect(() => {
    return () => {
      stopLiveMicRef.current?.();
      stopLiveMicRef.current = null;
    };
  }, []);

  async function toggleLiveVoiceCoaching() {
    if (liveVoiceOn) {
      stopLiveMicRef.current?.();
      stopLiveMicRef.current = null;
      setLiveVoiceOn(false);
      return;
    }
    try {
      const stop = await startLivePcmMic({
        onChunk: (pcmBase64, sampleRate) => {
          call("omnitask:runtime:live-audio", { pcmBase64, sampleRate }).catch(() => {});
        },
        onError: () => setLiveVoiceOn(false),
      });
      stopLiveMicRef.current = stop;
      setLiveVoiceOn(true);
    } catch {
      setLiveVoiceOn(false);
    }
  }

  useEffect(() => {
    setTitle(detail.job.name);
  }, [detail.job.id, detail.job.name]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [detail.messages.length, liveSteps.length, liveTrace.length, isRunning, isTeaching]);

  const openIncidents = detail.incidents.filter((i) => i.status === "open").length;

  useEffect(() => {
    const unsub = subscribe("omnitask:dictation", (payload) => {
      const ev = payload as { type?: string; text?: string; isFinal?: boolean };
      if (ev.type === "transcript" && ev.isFinal && ev.text) {
        setDraft((prev) => (prev ? `${prev} ${ev.text}` : ev.text!));
      } else if (ev.type === "end" || ev.type === "error") {
        setDictating(false);
      }
    });
    return unsub;
  }, []);

  function toggleVoice() {
    if (dictating) {
      if (audioStatus.mode === "windows-offline-speech") {
        call("omnitask:audio:dictate-stop").catch(() => {});
      } else {
        stopDictationRef.current?.();
        stopDictationRef.current = null;
      }
      setDictating(false);
      return;
    }
    if (audioStatus.mode === "windows-offline-speech") {
      setDictating(true);
      call("omnitask:audio:dictate-start").catch(() => setDictating(false));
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

  const isEmpty = detail.messages.length === 0 && liveSteps.length === 0 && !isRunning && !isTeaching;

  return (
    <div className="workspace">
      <header className="topbar">
        <div className="topbar-left">
          {!sidebarOpen && (
            <button className="icon-btn" title="Show sidebar" onClick={onOpenSidebar}>
              <PanelLeftOpen size={17} />
            </button>
          )}
          <input
            className="title-input"
            value={title}
            aria-label="Job name"
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => {
              if (title.trim() && title.trim() !== detail.job.name) onRename(title.trim());
            }}
          />
          <select
            className="mode-select"
            aria-label="Autonomy mode"
            value={detail.job.autonomyMode}
            onChange={(e) => onChangeMode(e.target.value as AutonomyMode)}
          >
            <option value="guide">Guide</option>
            <option value="dry_run">Dry-Run</option>
            <option value="supervised">Supervised</option>
            <option value="autonomous">Autonomous</option>
          </select>
          <select
            className="mode-select"
            aria-label="Execution mode"
            title="Standard runs turn-by-turn HTTP steps; Live Stream streams change-gated 1 FPS frames over WebSocket."
            value={detail.job.executionMode || "standard"}
            onChange={(e) => onChangeExecutionMode(e.target.value as ExecutionMode)}
          >
            <option value="standard">Standard</option>
            <option value="live">Live Stream</option>
          </select>
        </div>

        <div className="topbar-right">
          {isRunning && detail.job.executionMode === "live" && (
            <button
              className={`btn btn-sm ${liveVoiceOn ? "btn-primary" : ""}`}
              title="Stream live 16 kHz microphone audio for mid-action voice coaching"
              onClick={toggleLiveVoiceCoaching}
            >
              {liveVoiceOn ? <Mic size={13} /> : <MicOff size={13} />}
              {liveVoiceOn ? "Live voice on" : "Voice coach"}
            </button>
          )}
          {openIncidents > 0 && (
            <button className="btn btn-sm" onClick={onOpenIncidents}>
              {openIncidents} incident{openIncidents > 1 ? "s" : ""}
            </button>
          )}
          <button
            className={`btn btn-sm ${isRunning ? "btn-stop" : "btn-primary"}`}
            onClick={onToggleRun}
            title={isRunning ? "Stop execution (Esc)" : "Run job with selected autonomy mode"}
          >
            {isRunning ? (
              <>
                <Square size={12} fill="currentColor" /> Stop
              </>
            ) : (
              <>
                <Play size={12} fill="currentColor" /> Run
              </>
            )}
          </button>
          <button
            className="icon-btn"
            title={inspectorOpen ? "Hide job details" : "Playbook, memory & schedule"}
            onClick={onToggleInspector}
          >
            <PanelRight size={17} />
          </button>
        </div>
      </header>

      <div className="thread-scroll">
        <div className="thread-inner">
          {isEmpty ? (
            <div className="empty-hero">
              <h1>What should OmniTask learn?</h1>
              <p>
                Describe a workflow below, use voice, or click the eye icon in the bar to demonstrate it once on screen.
              </p>
              <div className="starter-chips">
                {STARTERS.map((text) => (
                  <button key={text} className="starter-chip" onClick={() => setDraft(text)}>
                    {text}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {detail.messages.map((msg) => {
                const trace = Array.isArray(msg.metadata?.trace)
                  ? (msg.metadata.trace as TraceEntry[])
                  : null;
                const durMs = typeof msg.metadata?.durationMs === "number" ? msg.metadata.durationMs : 0;
                const durLabel = durMs >= 1000 ? `${Math.round(durMs / 1000)}s` : `${durMs}ms`;
                return (
                  <div
                    key={msg.id}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: msg.role === "user" ? "flex-end" : "flex-start",
                      gap: 6,
                    }}
                  >
                    {msg.role === "assistant" && trace && trace.length > 0 && (
                      <ThinkingBlock
                        label={`Thought for ${durLabel}`}
                        active={false}
                        trace={trace}
                        defaultOpen={false}
                      />
                    )}
                    <div className={msg.role === "user" ? "msg-user" : "msg-assistant"}>
                      {msg.content}
                    </div>
                  </div>
                );
              })}

              {isTeaching && (
                <ThinkingBlock
                  label="Thinking…"
                  active={true}
                  trace={[{ atMs: 0, label: "Compiling instructions into Living Skill Playbook…" }]}
                  defaultOpen={false}
                />
              )}

              {isRunning && (
                <ThinkingBlock
                  label={`Thinking… ${runElapsedSec}s${liveStatus ? ` · ${liveStatus}` : ""}`}
                  active={true}
                  trace={liveTrace}
                  defaultOpen={true}
                />
              )}

              {liveSteps.map((step) => {
                const open = expandedStep === step.id;
                return (
                  <div key={step.id} className="step-row">
                    <button
                      className="step-header"
                      onClick={() => setExpandedStep(open ? null : step.id)}
                    >
                      <span className="row" style={{ gap: 6 }}>
                        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        <span>
                          Step {step.stepIndex + 1} · {String(step.action?.type || "action")}
                        </span>
                      </span>
                      <span className="row" style={{ gap: 8 }}>
                        <span
                          className={`pill ${
                            step.verifyStatus === "verified" || step.verifyStatus === "recovered"
                              ? "ok"
                              : step.verifyStatus === "failed"
                                ? "danger"
                                : ""
                          }`}
                        >
                          {step.verifyStatus}
                        </span>
                      </span>
                    </button>
                    {open && (
                      <div className="step-body">
                        <span className="step-key">Observed</span>
                        <span>{step.observeSummary}</span>
                        <span className="step-key">Reasoning</span>
                        <span>{step.thinkReason}</span>
                        <span className="step-key">Action</span>
                        <span className="mono">{JSON.stringify(step.action)}</span>
                        <span className="step-key">Check</span>
                        <span>{step.verifyDetail}</span>
                      </div>
                    )}
                  </div>
                );
              })}
              <div ref={endRef} />
            </>
          )}
        </div>
      </div>

      {isRecording && (
        <div className="composer-area" style={{ paddingBottom: 0 }}>
          <div className="inline-banner recording">
            <div className="row-between">
              <span className="row">
                <span className="rec-dot" />
                <span>Watching screen actions. Press Esc or click the eye icon again to finish and compile intent.</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {interruptBanner && (
        <div className="composer-area" style={{ paddingBottom: 0 }}>
          <div className="inline-banner">
            <div className="row-between">
              <span>{interruptBanner}</span>
              <button className="btn btn-ghost btn-sm" onClick={onDismissInterrupt}>
                Dismiss
              </button>
            </div>
            <div className="row">
              <input
                type="text"
                className="input"
                value={coachSit}
                onChange={(e) => setCoachSit(e.target.value)}
                placeholder="When this happens…"
              />
              <input
                type="text"
                className="input"
                value={coachBeh}
                onChange={(e) => setCoachBeh(e.target.value)}
                placeholder="Always do this…"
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
                Save rule
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="composer-area">
        <div className="composer-pill">
          <button
            className={`icon-btn circle ${isRecording ? "recording" : ""}`}
            title={isRecording ? "Stop recording and learn" : "Watch & Learn (demonstrate on screen)"}
            aria-label={isRecording ? "Stop recording" : "Watch and learn"}
            onClick={onToggleRecord}
          >
            {isRecording ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>

          <textarea
            rows={1}
            placeholder="Describe a task or update this job…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submitDraft();
              }
            }}
          />

          <button
            className={`icon-btn circle ${dictating ? "recording" : ""}`}
            title={dictating ? "Stop dictation" : audioStatus.message}
            aria-label={dictating ? "Stop dictation" : "Voice dictation"}
            onClick={toggleVoice}
          >
            {dictating ? <MicOff size={18} /> : <Mic size={18} />}
          </button>

          {isRunning && !draft.trim() ? (
            <button
              className="icon-btn stop-circle"
              title="Stop (Esc)"
              aria-label="Stop"
              onClick={onToggleRun}
            >
              <Square size={12} fill="currentColor" />
            </button>
          ) : (
            <button
              className="icon-btn send"
              title="Send"
              aria-label="Send"
              disabled={!draft.trim() || isTeaching}
              onClick={submitDraft}
            >
              <ArrowUp size={17} />
            </button>
          )}
        </div>
        <div className="composer-footnote">
          Press Esc anytime to stop active runs or recordings.
        </div>
      </div>
    </div>
  );
}
