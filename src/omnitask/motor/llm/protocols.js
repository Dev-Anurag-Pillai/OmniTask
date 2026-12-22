// Strict protocol-neutral catalog for OmniTask.
// Zero third-party consumer assistant or upstream product names belong here.

const PROTOCOLS = Object.freeze([
  {
    id: "ollama",
    label: "Local Loopback (Ollama)",
    category: "local",
    defaultBaseUrl: "http://127.0.0.1:11434",
    requiresApiKey: false,
    supportsVision: true,
    supportsTools: true,
    endpointHint: "Loopback Ollama daemon port (default 11434). Cloud proxy models are blocked.",
  },
  {
    id: "lmstudio",
    label: "Local Loopback (LM Studio)",
    category: "local",
    defaultBaseUrl: "http://127.0.0.1:1234/v1",
    requiresApiKey: false,
    supportsVision: true,
    supportsTools: true,
    endpointHint: "Local loopback server started from LM Studio (default port 1234).",
  },
  {
    id: "local_gguf",
    label: "Local Vision Server (GGUF)",
    category: "local",
    defaultBaseUrl: "http://127.0.0.1:8080/v1",
    requiresApiKey: false,
    supportsVision: true,
    supportsTools: true,
    endpointHint: "Local loopback vision server endpoint (default port 8080).",
  },
  {
    id: "chat_completions",
    label: "Cloud API — Chat Completions Protocol",
    category: "cloud",
    defaultBaseUrl: "",
    requiresApiKey: true,
    supportsVision: true,
    supportsTools: true,
    endpointHint: "HTTPS base URL accepting POST /chat/completions with Bearer auth.",
  },
  {
    id: "messages",
    label: "Cloud API — Messages Protocol",
    category: "cloud",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    requiresApiKey: true,
    supportsVision: true,
    supportsTools: true,
    endpointHint: "HTTPS base URL accepting POST /messages with x-api-key auth.",
  },
  {
    id: "generative_vision",
    label: "Cloud API — Generative Vision Protocol",
    category: "cloud",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresApiKey: true,
    supportsVision: true,
    supportsTools: true,
    endpointHint: "HTTPS base URL accepting :generateContent with API key auth.",
  },
  {
    id: "live_websocket",
    label: "Cloud API — Real-Time Live Stream (WebSocket)",
    category: "cloud",
    transport: "websocket",
    defaultBaseUrl:
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    requiresApiKey: true,
    supportsVision: true,
    supportsTools: true,
    endpointHint:
      "WSS bidirectional live streaming endpoint (BidiGenerateContent) for continuous 1 FPS frames, live voice coaching, and async tool calls.",
  },
  {
    id: "custom_rest",
    label: "Custom REST Gateway",
    category: "custom",
    defaultBaseUrl: "",
    requiresApiKey: false,
    supportsVision: true,
    supportsTools: true,
    endpointHint: "Any self-hosted or enterprise REST gateway using the Chat Completions schema.",
  },
]);

const PROTOCOL_MAP = new Map(PROTOCOLS.map((p) => [p.id, p]));

function getProtocol(id) {
  return PROTOCOL_MAP.get(id) || null;
}

function listProtocols() {
  return PROTOCOLS.map((p) => ({ ...p }));
}

function isLoopbackUrl(raw) {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "http:" &&
      ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function validateBaseUrl(protocolId, rawUrl) {
  const proto = getProtocol(protocolId);
  if (!proto) throw Error(`Unsupported protocol: ${protocolId}`);
  const candidate = String(rawUrl || proto.defaultBaseUrl || "").trim();
  if (!candidate) {
    throw Error(`Enter an endpoint URL for ${proto.label}.`);
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw Error("Endpoint URL must be a valid http(s) address.");
  }
  if (parsed.username || parsed.password) {
    throw Error("Do not embed credentials inside the endpoint URL.");
  }
  if (proto.transport === "websocket") {
    const isLoopbackWs =
      parsed.protocol === "ws:" &&
      ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
    if (proto.category === "cloud" && parsed.protocol !== "wss:" && !isLoopbackWs) {
      throw Error("Cloud live stream endpoints must use WSS (TLS).");
    }
    if (parsed.protocol !== "wss:" && parsed.protocol !== "ws:") {
      throw Error("Live stream endpoints must use ws:// or wss://.");
    }
    return parsed.href.replace(/\/+$/, "");
  }
  if (proto.category === "local" && !isLoopbackUrl(parsed.href)) {
    throw Error(`${proto.label} allows loopback addresses only (127.0.0.1 / localhost).`);
  }
  if (proto.category === "cloud" && parsed.protocol !== "https:") {
    throw Error("Cloud API endpoints must use HTTPS.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw Error("Only http:// and https:// endpoints are supported.");
  }
  return parsed.href.replace(/\/+$/, "");
}

function isLocalModelName(name) {
  return (
    typeof name === "string" &&
    name.trim().length > 0 &&
    name.length <= 200 &&
    !/(?:^|[-:/.])cloud(?:$|[:/.-])/i.test(name)
  );
}

module.exports = {
  PROTOCOLS,
  getProtocol,
  listProtocols,
  isLoopbackUrl,
  validateBaseUrl,
  isLocalModelName,
};
