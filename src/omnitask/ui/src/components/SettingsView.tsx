import { useEffect, useState } from "react";
import { BookOpen, Moon, PanelLeftOpen, Plus, Search, Sun, Trash2 } from "lucide-react";
import type {
  AudioStatus,
  ExecutionMode,
  InteractionPrefs,
  KnowledgeEntry,
  LLMConfigView,
  ProtocolDescriptor,
} from "../types";
import { call } from "../api";

const PRESETS: Record<"instant" | "natural" | "demo", InteractionPrefs> = {
  instant: {
    showVirtualCursor: false,
    moveRealCursor: false,
    cursorSpeed: 3.0,
    humanCursorPath: false,
    showClickRipple: false,
    keepCursorVisible: false,
    humanTyping: false,
    typingWpm: 220,
    typingJitter: 0,
  },
  natural: {
    showVirtualCursor: true,
    moveRealCursor: true,
    cursorSpeed: 1.0,
    humanCursorPath: true,
    showClickRipple: true,
    keepCursorVisible: true,
    humanTyping: true,
    typingWpm: 75,
    typingJitter: 0.3,
  },
  demo: {
    showVirtualCursor: true,
    moveRealCursor: true,
    cursorSpeed: 0.55,
    humanCursorPath: true,
    showClickRipple: true,
    keepCursorVisible: true,
    humanTyping: true,
    typingWpm: 45,
    typingJitter: 0.35,
  },
};

interface SettingsViewProps {
  version: string;
  protocols: ProtocolDescriptor[];
  llmConfig: LLMConfigView;
  audioStatus: AudioStatus;
  theme: "dark" | "light";
  startAtLogin: boolean;
  hideWindowDuringRuns: boolean;
  allowWebResearch: boolean;
  enableFastPath: boolean;
  allowAutoFallback: boolean;
  defaultExecutionMode: ExecutionMode;
  hotkey: string;
  interactionPrefs: InteractionPrefs;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onSaveLlmConfig: (cfg: LLMConfigView) => void;
  onSaveInteractionPrefs: (prefs: InteractionPrefs) => Promise<void>;
  onChangeTheme: (theme: "dark" | "light") => Promise<void>;
  onSaveSetting: (key: string, value: unknown) => Promise<void>;
  onShowGuide: () => void;
}

export function SettingsView({
  version,
  protocols,
  llmConfig,
  audioStatus,
  theme,
  startAtLogin,
  hideWindowDuringRuns,
  allowWebResearch,
  enableFastPath,
  allowAutoFallback,
  defaultExecutionMode,
  hotkey,
  interactionPrefs,
  sidebarOpen,
  onOpenSidebar,
  onSaveLlmConfig,
  onSaveInteractionPrefs,
  onChangeTheme,
  onSaveSetting,
  onShowGuide,
}: SettingsViewProps) {
  const [protocol, setProtocol] = useState(llmConfig.protocol || "ollama");
  const [baseUrl, setBaseUrl] = useState(llmConfig.baseUrl || "http://127.0.0.1:11434");
  const [model, setModel] = useState(llmConfig.model || "");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState("");
  const [hotkeyDraft, setHotkeyDraft] = useState(hotkey);
  const [knowledge, setKnowledge] = useState<KnowledgeEntry[]>([]);
  const [knwQuery, setKnwQuery] = useState("");
  const [knwStatus, setKnwStatus] = useState("");
  const [knwBusy, setKnwBusy] = useState(false);
  const [showAddKnw, setShowAddKnw] = useState(false);
  const [knwTopic, setKnwTopic] = useState("");
  const [knwKeywords, setKnwKeywords] = useState("");
  const [knwContent, setKnwContent] = useState("");

  async function refreshKnowledge(search?: string) {
    try {
      const list = await call<KnowledgeEntry[]>("omnitask:knowledge:list", {
        search: search !== undefined ? search : knwQuery || undefined,
      });
      setKnowledge(list || []);
    } catch {
      // Ignore transient load errors.
    }
  }

  useEffect(() => {
    refreshKnowledge("");
  }, []);

  async function runOnlineResearch() {
    const q = knwQuery.trim();
    if (!q) {
      setKnwStatus("Enter a task or shortcut topic first.");
      return;
    }
    setKnwBusy(true);
    setKnwStatus("Checking local memory first…");
    try {
      const res = await call<{ ok: boolean; cached?: boolean; source?: string; error?: string }>(
        "omnitask:knowledge:research",
        { query: q },
      );
      if (res.ok) {
        setKnwStatus(res.cached ? "Loaded from local memory (no web call)." : "Learned online and saved permanently.");
        await refreshKnowledge("");
      } else {
        setKnwStatus(res.error || "No results found.");
      }
    } catch (err) {
      setKnwStatus((err as Error).message);
    } finally {
      setKnwBusy(false);
    }
  }

  async function saveManualKnowledge() {
    if (!knwTopic.trim() || !knwContent.trim()) {
      setKnwStatus("Enter both a topic and note content.");
      return;
    }
    await call("omnitask:knowledge:add", {
      topic: knwTopic.trim(),
      keywords: knwKeywords.trim() || knwTopic.trim(),
      content: knwContent.trim(),
    });
    setKnwTopic("");
    setKnwKeywords("");
    setKnwContent("");
    setShowAddKnw(false);
    setKnwStatus("Saved to local knowledge.");
    await refreshKnowledge("");
  }

  const selectedProto = protocols.find((p) => p.id === protocol) || protocols[0];

  function switchProtocol(nextId: string) {
    setProtocol(nextId);
    const desc = protocols.find((p) => p.id === nextId);
    if (desc) setBaseUrl(desc.defaultBaseUrl);
    setStatusMsg("");
  }

  async function testAndList() {
    setStatusMsg("Checking connection…");
    try {
      const res = await call<{ ok: boolean; message: string; models: string[] }>(
        "omnitask:llm:test",
        { protocol, baseUrl, model, apiKey: apiKey || undefined },
      );
      setModels(res.models || []);
      setStatusMsg(res.message);
      if (!model && res.models?.[0]) setModel(res.models[0]);
    } catch (err) {
      setStatusMsg((err as Error).message);
    }
  }

  async function saveProvider() {
    const saved = await call<LLMConfigView>("omnitask:llm:save", {
      protocol,
      baseUrl,
      model,
      apiKey: apiKey || undefined,
    });
    setApiKey("");
    onSaveLlmConfig(saved);
    setStatusMsg("Saved.");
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
              <h1 className="page-title">Settings</h1>
              <p className="page-sub">Model connection, appearance, voice, and startup preferences.</p>
            </div>
            <div className="row">
              <button className="btn btn-sm" onClick={onShowGuide}>
                <BookOpen size={14} /> Setup guide
              </button>
              <span className="pill mono">v{version}</span>
            </div>
          </div>

          <div className="section">
            <div className="section-title">Model endpoint</div>
            <div className="grid-2">
              <div className="field">
                <label>Protocol</label>
                <select className="input" value={protocol} onChange={(e) => switchProtocol(e.target.value)}>
                  {protocols.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Model ID</label>
                <input
                  className="input"
                  type="text"
                  list="omnitask-models"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="Vision-capable model ID"
                />
                <datalist id="omnitask-models">
                  {models.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="field">
              <label>Base URL</label>
              <input
                className="input"
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={selectedProto?.defaultBaseUrl || "https://api.your-endpoint.example/v1"}
              />
              <span className="small dim">{selectedProto?.endpointHint}</span>
            </div>

            {selectedProto?.category !== "local" && (
              <div className="field">
                <label>
                  API key {llmConfig.hasApiKey && llmConfig.protocol === protocol ? "(saved encrypted)" : ""}
                </label>
                <div className="row">
                  <input
                    className="input"
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="Stored encrypted in OS keychain"
                  />
                  {llmConfig.hasApiKey && llmConfig.protocol === protocol && (
                    <button
                      className="btn btn-sm"
                      onClick={async () => {
                        const saved = await call<LLMConfigView>("omnitask:llm:save", {
                          protocol,
                          baseUrl,
                          model,
                          clearApiKey: true,
                        });
                        onSaveLlmConfig(saved);
                        setStatusMsg("Saved API key removed.");
                      }}
                    >
                      Clear key
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="row">
              <button className="btn btn-sm" onClick={testAndList}>Test connection</button>
              <button className="btn btn-primary btn-sm" onClick={saveProvider}>Save</button>
              {statusMsg && <span className="small dim">{statusMsg}</span>}
            </div>

            {models.length > 0 && (
              <div className="field">
                <label>Available models (click to select)</label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, maxHeight: 120, overflowY: "auto" }}>
                  {models.slice(0, 24).map((m) => (
                    <button
                      key={m}
                      className={`btn btn-sm ${model === m ? "btn-primary" : ""}`}
                      onClick={() => setModel(m)}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="row-between" style={{ paddingTop: 6 }}>
              <div>
                <div className="small" style={{ fontWeight: 600 }}>Default execution mode</div>
                <div className="small dim">
                  Standard uses turn-by-turn HTTP steps; Live Stream streams change-gated 1 FPS frames and optional voice coaching over WebSocket.
                </div>
              </div>
              <div className="row">
                <button
                  className={`btn btn-sm ${defaultExecutionMode === "standard" ? "btn-primary" : ""}`}
                  onClick={() => onSaveSetting("defaultExecutionMode", "standard")}
                >
                  Standard
                </button>
                <button
                  className={`btn btn-sm ${defaultExecutionMode === "live" ? "btn-primary" : ""}`}
                  onClick={() => onSaveSetting("defaultExecutionMode", "live")}
                >
                  Live Stream
                </button>
              </div>
            </div>
          </div>

          <div className="section">
            <div className="row-between">
              <div className="section-title" style={{ margin: 0 }}>Cursor &amp; typing</div>
              <div className="row">
                <button
                  className={`btn btn-sm ${!interactionPrefs.humanTyping && !interactionPrefs.moveRealCursor && !interactionPrefs.showVirtualCursor ? "btn-primary" : ""}`}
                  onClick={() => onSaveInteractionPrefs(PRESETS.instant)}
                >
                  Instant
                </button>
                <button
                  className={`btn btn-sm ${interactionPrefs.humanTyping && interactionPrefs.moveRealCursor && interactionPrefs.cursorSpeed === 1 && interactionPrefs.typingWpm === 75 ? "btn-primary" : ""}`}
                  onClick={() => onSaveInteractionPrefs(PRESETS.natural)}
                >
                  Natural
                </button>
                <button
                  className={`btn btn-sm ${interactionPrefs.humanTyping && interactionPrefs.cursorSpeed === 0.55 && interactionPrefs.typingWpm === 45 ? "btn-primary" : ""}`}
                  onClick={() => onSaveInteractionPrefs(PRESETS.demo)}
                >
                  Slow demo
                </button>
              </div>
            </div>
            <div className="grid-2">
              <div className="field" style={{ gap: 10 }}>
                <label className="switch-row muted">
                  <span>Show virtual cursor</span>
                  <input
                    type="checkbox"
                    checked={interactionPrefs.showVirtualCursor}
                    onChange={(e) =>
                      onSaveInteractionPrefs({ ...interactionPrefs, showVirtualCursor: e.target.checked })
                    }
                  />
                </label>
                <label className="switch-row muted">
                  <span>Move real mouse smoothly</span>
                  <input
                    type="checkbox"
                    checked={interactionPrefs.moveRealCursor}
                    onChange={(e) =>
                      onSaveInteractionPrefs({ ...interactionPrefs, moveRealCursor: e.target.checked })
                    }
                  />
                </label>
                <label className="switch-row muted">
                  <span>Curved human mouse path</span>
                  <input
                    type="checkbox"
                    checked={interactionPrefs.humanCursorPath}
                    onChange={(e) =>
                      onSaveInteractionPrefs({ ...interactionPrefs, humanCursorPath: e.target.checked })
                    }
                  />
                </label>
                <label className="switch-row muted">
                  <span>Show click ripple</span>
                  <input
                    type="checkbox"
                    checked={interactionPrefs.showClickRipple}
                    disabled={!interactionPrefs.showVirtualCursor}
                    onChange={(e) =>
                      onSaveInteractionPrefs({ ...interactionPrefs, showClickRipple: e.target.checked })
                    }
                  />
                </label>
                <label className="switch-row muted">
                  <span>Keep cursor visible after click</span>
                  <input
                    type="checkbox"
                    checked={interactionPrefs.keepCursorVisible}
                    disabled={!interactionPrefs.showVirtualCursor}
                    onChange={(e) =>
                      onSaveInteractionPrefs({ ...interactionPrefs, keepCursorVisible: e.target.checked })
                    }
                  />
                </label>
                <div className="slider-row">
                  <div className="row-between small muted">
                    <span>Cursor speed</span>
                    <span className="mono">{interactionPrefs.cursorSpeed.toFixed(2)}×</span>
                  </div>
                  <input
                    className="range-input"
                    type="range"
                    min={0.3}
                    max={3.0}
                    step={0.05}
                    value={interactionPrefs.cursorSpeed}
                    disabled={!interactionPrefs.showVirtualCursor && !interactionPrefs.moveRealCursor}
                    onChange={(e) =>
                      onSaveInteractionPrefs({
                        ...interactionPrefs,
                        cursorSpeed: Number(e.target.value),
                      })
                    }
                  />
                </div>
              </div>

              <div className="field" style={{ gap: 10 }}>
                <label className="switch-row muted">
                  <span>Type like a human (visible keystrokes)</span>
                  <input
                    type="checkbox"
                    checked={interactionPrefs.humanTyping}
                    onChange={(e) =>
                      onSaveInteractionPrefs({ ...interactionPrefs, humanTyping: e.target.checked })
                    }
                  />
                </label>
                <div className="slider-row">
                  <div className="row-between small muted">
                    <span>Typing speed</span>
                    <span className="mono">
                      {interactionPrefs.typingWpm} WPM (~{Math.round(60000 / (interactionPrefs.typingWpm * 5))} ms/key)
                    </span>
                  </div>
                  <input
                    className="range-input"
                    type="range"
                    min={20}
                    max={220}
                    step={5}
                    value={interactionPrefs.typingWpm}
                    disabled={!interactionPrefs.humanTyping}
                    onChange={(e) =>
                      onSaveInteractionPrefs({
                        ...interactionPrefs,
                        typingWpm: Number(e.target.value),
                      })
                    }
                  />
                </div>
                <div className="slider-row">
                  <div className="row-between small muted">
                    <span>Typing rhythm variation</span>
                    <span className="mono">{Math.round(interactionPrefs.typingJitter * 100)}%</span>
                  </div>
                  <input
                    className="range-input"
                    type="range"
                    min={0}
                    max={0.7}
                    step={0.05}
                    value={interactionPrefs.typingJitter}
                    disabled={!interactionPrefs.humanTyping}
                    onChange={(e) =>
                      onSaveInteractionPrefs({
                        ...interactionPrefs,
                        typingJitter: Number(e.target.value),
                      })
                    }
                  />
                </div>
                <span className="small dim">
                  Changes apply immediately to active and future runs. Press Esc anytime to stop mid-glide or mid-word.
                </span>
              </div>
            </div>
          </div>

          <div className="section">
            <div className="row-between">
              <div className="section-title" style={{ margin: 0 }}>Intelligence &amp; research</div>
              <button className="btn btn-sm" onClick={() => setShowAddKnw((v) => !v)}>
                <Plus size={13} /> Add note
              </button>
            </div>
            <div className="grid-2">
              <label className="switch-row muted">
                <span>Allow online research when unsure</span>
                <input
                  type="checkbox"
                  checked={allowWebResearch}
                  onChange={(e) => onSaveSetting("allowWebResearch", e.target.checked)}
                />
              </label>
              <label className="switch-row muted">
                <span>Replay verified shortcuts on repeated runs</span>
                <input
                  type="checkbox"
                  checked={enableFastPath}
                  onChange={(e) => onSaveSetting("enableFastPath", e.target.checked)}
                />
              </label>
              <label className="switch-row muted">
                <span>Auto-switch to local backup on quota limit</span>
                <input
                  type="checkbox"
                  checked={allowAutoFallback}
                  onChange={(e) => onSaveSetting("allowAutoFallback", e.target.checked)}
                />
              </label>
            </div>
            <span className="small dim">
              Built-in OS, browser, file, and Office knowledge is stored locally. Online findings are cached in SQLite so repeated tasks skip searching.
            </span>

            {showAddKnw && (
              <div className="list-item" style={{ gap: 8 }}>
                <div className="grid-2">
                  <div className="field">
                    <label>Topic</label>
                    <input
                      className="input"
                      type="text"
                      value={knwTopic}
                      onChange={(e) => setKnwTopic(e.target.value)}
                      placeholder="e.g. Pivot table shortcut"
                    />
                  </div>
                  <div className="field">
                    <label>Keywords</label>
                    <input
                      className="input"
                      type="text"
                      value={knwKeywords}
                      onChange={(e) => setKnwKeywords(e.target.value)}
                      placeholder="excel pivot table summary"
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Instructions / shortcuts</label>
                  <textarea
                    className="input"
                    rows={2}
                    value={knwContent}
                    onChange={(e) => setKnwContent(e.target.value)}
                    placeholder="Concise steps OmniTask can reuse automatically…"
                  />
                </div>
                <div className="row">
                  <button className="btn btn-primary btn-sm" onClick={saveManualKnowledge}>Save note</button>
                  <button className="btn btn-sm" onClick={() => setShowAddKnw(false)}>Cancel</button>
                </div>
              </div>
            )}

            <div className="row">
              <input
                className="input"
                style={{ flex: 1 }}
                type="text"
                value={knwQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setKnwQuery(val);
                  refreshKnowledge(val);
                }}
                placeholder="Search local knowledge or look up a task online…"
              />
              <button className="btn btn-sm" disabled={knwBusy} onClick={runOnlineResearch}>
                <Search size={13} /> {knwBusy ? "Searching…" : "Research online"}
              </button>
            </div>
            {knwStatus && <span className="small dim">{knwStatus}</span>}

            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 240, overflowY: "auto" }}>
              {knowledge.length === 0 ? (
                <div className="small dim">No matching knowledge entries.</div>
              ) : (
                knowledge.map((entry) => (
                  <div key={entry.id} className="list-item" style={{ gap: 4 }}>
                    <div className="row-between">
                      <span className="small" style={{ fontWeight: 600 }}>{entry.topic}</span>
                      <div className="row" style={{ gap: 6 }}>
                        <span className="pill">{entry.source}</span>
                        <span className="small dim mono">{entry.useCount}×</span>
                        {entry.source !== "builtin" && (
                          <button
                            className="icon-btn icon-btn-sm"
                            title="Delete entry"
                            onClick={async () => {
                              await call("omnitask:knowledge:delete", { id: entry.id });
                              await refreshKnowledge();
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="small dim" style={{ lineHeight: 1.4 }}>{entry.content}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="grid-2">
            <div className="section">
              <div className="section-title">Appearance</div>
              <div className="row">
                <button
                  className={`btn btn-sm ${theme === "dark" ? "btn-primary" : ""}`}
                  onClick={() => onChangeTheme("dark")}
                >
                  <Moon size={13} /> Dark
                </button>
                <button
                  className={`btn btn-sm ${theme === "light" ? "btn-primary" : ""}`}
                  onClick={() => onChangeTheme("light")}
                >
                  <Sun size={13} /> Light
                </button>
              </div>
              <label className="switch-row muted">
                <span>Launch in tray at login</span>
                <input
                  type="checkbox"
                  checked={startAtLogin}
                  onChange={(e) => onSaveSetting("startAtLogin", e.target.checked)}
                />
              </label>
              <label className="switch-row muted">
                <span>Minimize to taskbar during runs</span>
                <input
                  type="checkbox"
                  checked={hideWindowDuringRuns}
                  onChange={(e) => onSaveSetting("hideWindowDuringRuns", e.target.checked)}
                />
              </label>
            </div>

            <div className="section">
              <div className="section-title">Voice & shortcut</div>
              <div className="small muted">
                {audioStatus.mode === "local-whisper"
                  ? "Local loopback speech server active."
                  : audioStatus.mode === "windows-offline-speech"
                    ? "Offline Windows voice dictation ready."
                    : "Using built-in microphone dictation."}
              </div>
              <div className="field">
                <label>OmniBar shortcut</label>
                <div className="row">
                  <input
                    className="input"
                    type="text"
                    value={hotkeyDraft}
                    onChange={(e) => setHotkeyDraft(e.target.value)}
                  />
                  <button
                    className="btn btn-sm"
                    onClick={() => onSaveSetting("hotkey", hotkeyDraft)}
                  >
                    Save
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
