import { useState } from "react";
import { BookOpen, Moon, PanelLeftOpen, Sun } from "lucide-react";
import type { AudioStatus, LLMConfigView, ProtocolDescriptor } from "../types";
import { call } from "../api";

interface SettingsViewProps {
  version: string;
  protocols: ProtocolDescriptor[];
  llmConfig: LLMConfigView;
  audioStatus: AudioStatus;
  theme: "dark" | "light";
  startAtLogin: boolean;
  hideWindowDuringRuns: boolean;
  hotkey: string;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onSaveLlmConfig: (cfg: LLMConfigView) => void;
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
  hotkey,
  sidebarOpen,
  onOpenSidebar,
  onSaveLlmConfig,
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
                <span>Hide window during runs</span>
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
