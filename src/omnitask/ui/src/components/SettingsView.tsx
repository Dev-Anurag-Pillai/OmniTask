import { useState } from "react";
import { CheckCircle2, Moon, RefreshCw, Sun } from "lucide-react";
import type { AudioStatus, LLMConfigView, ProtocolDescriptor } from "../types";
import { call } from "../api";

interface SettingsViewProps {
  version: string;
  protocols: ProtocolDescriptor[];
  llmConfig: LLMConfigView;
  audioStatus: AudioStatus;
  theme: "dark" | "light";
  startAtLogin: boolean;
  hotkey: string;
  onSaveLlmConfig: (cfg: LLMConfigView) => void;
  onChangeTheme: (theme: "dark" | "light") => Promise<void>;
  onSaveSetting: (key: string, value: unknown) => Promise<void>;
}

export function SettingsView({
  version,
  protocols,
  llmConfig,
  audioStatus,
  theme,
  startAtLogin,
  hotkey,
  onSaveLlmConfig,
  onChangeTheme,
  onSaveSetting,
}: SettingsViewProps) {
  const [protocol, setProtocol] = useState(llmConfig.protocol || "ollama");
  const [baseUrl, setBaseUrl] = useState(llmConfig.baseUrl || "http://127.0.0.1:11434");
  const [model, setModel] = useState(llmConfig.model || "");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState<string>("");
  const [hotkeyDraft, setHotkeyDraft] = useState(hotkey);

  const selectedProto = protocols.find((p) => p.id === protocol) || protocols[0];

  function switchProtocol(nextId: string) {
    setProtocol(nextId);
    const desc = protocols.find((p) => p.id === nextId);
    if (desc) setBaseUrl(desc.defaultBaseUrl);
    setStatusMsg("");
  }

  async function testAndList() {
    setStatusMsg("Testing endpoint…");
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
    setStatusMsg("Model configuration saved (credentials encrypted at rest).");
  }

  return (
    <div className="workspace">
      <div className="page-scroll">
        <div className="page-header">
          <div>
            <h1 className="page-title">Settings</h1>
            <p className="page-sub">
              Configure local offline inference, cloud protocol gateways, voice dictation, and safety defaults.
            </p>
          </div>
          <span className="badge mono">v{version}</span>
        </div>

        <div className="card">
          <div className="card-title">Model Endpoint & Protocol</div>
          <div className="grid-2">
            <div className="field">
              <label>Protocol</label>
              <select value={protocol} onChange={(e) => switchProtocol(e.target.value)}>
                {protocols.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Model Identifier</label>
              <input
                type="text"
                list="omnitask-models"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Enter or discover a vision-capable model ID"
              />
              <datalist id="omnitask-models">
                {models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="field">
            <label>Endpoint Base URL</label>
            <input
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
                API Key {llmConfig.hasApiKey && llmConfig.protocol === protocol ? "(saved encrypted)" : ""}
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Enter API key (stored encrypted in OS keychain)"
              />
            </div>
          )}

          <div className="row">
            <button className="btn" onClick={testAndList}>
              <RefreshCw size={13} /> Test & Discover Models
            </button>
            <button className="btn btn-primary" onClick={saveProvider}>
              <CheckCircle2 size={13} /> Save Endpoint
            </button>
            {statusMsg && <span className="small muted">{statusMsg}</span>}
          </div>
        </div>

        <div className="grid-2">
          <div className="card">
            <div className="card-title">Voice & Dictation</div>
            <div className="small">
              Active mode:{" "}
              <span className="badge accent">
                {audioStatus.mode === "local-whisper"
                  ? "Local Loopback Speech Server"
                  : "Built-in Microphone Dictation"}
              </span>
            </div>
            <div className="small muted">{audioStatus.message}</div>
          </div>

          <div className="card">
            <div className="card-title">Appearance & Desktop Presence</div>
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
            <label className="switch-row small muted">
              <span>Launch OmniTask quietly in system tray at login</span>
              <input
                type="checkbox"
                checked={startAtLogin}
                onChange={(e) => onSaveSetting("startAtLogin", e.target.checked)}
              />
            </label>
            <div className="field">
              <label>Compact OmniBar Shortcut</label>
              <div className="row">
                <input
                  type="text"
                  style={{ flex: 1 }}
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
  );
}
