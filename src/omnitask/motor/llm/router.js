const { setTimeout: delay } = require("node:timers/promises");
const {
  getProtocol,
  listProtocols,
  validateBaseUrl,
  isLocalModelName,
} = require("./protocols");
const { createLiveStreamSession, isQuotaErrorMessage } = require("./live-stream");

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

function isQuotaError(err) {
  return Boolean(err?.isQuotaError) || isQuotaErrorMessage(err?.message || err);
}

function redactError(message, apiKey) {
  let out = String(message || "Request failed.");
  if (apiKey && typeof apiKey === "string" && apiKey.length >= 6) {
    out = out.split(apiKey).join("[REDACTED]");
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]").slice(0, 400);
}

function parseDataUrl(url) {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(
    String(url || ""),
  );
  if (!match) return null;
  return { mediaType: match[1], data: match[2] };
}

function safeJsonParse(value, fallback = {}) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function combineSignal(externalSignal, timeoutMs = 90000) {
  const signals = [AbortSignal.timeout(timeoutMs)];
  if (externalSignal) signals.push(externalSignal);
  return AbortSignal.any(signals);
}

async function readApiErrorDetail(res, apiKey) {
  try {
    const raw = await res.text();
    if (!raw) return "";
    try {
      const parsed = JSON.parse(raw);
      const msg =
        parsed?.error?.message ||
        parsed?.message ||
        (Array.isArray(parsed?.error) ? parsed.error[0]?.message : "") ||
        parsed?.detail ||
        "";
      if (msg) return redactError(msg, apiKey).slice(0, 220);
    } catch {
      // Plain text error body
    }
    return redactError(raw.replace(/\s+/g, " ").trim(), apiKey).slice(0, 220);
  } catch {
    return "";
  }
}

function getRetryDelayMs(res, attempt) {
  const after = res?.headers?.get?.("retry-after");
  if (after) {
    const secs = Number(after);
    if (Number.isFinite(secs) && secs > 0) return Math.min(15_000, secs * 1000);
    const parsed = Date.parse(after);
    if (!Number.isNaN(parsed) && parsed > Date.now()) {
      return Math.min(15_000, parsed - Date.now());
    }
  }
  return Math.min(8000, 1200 * Math.pow(2, attempt));
}

async function fetchWithRetry(request, url, init, { maxRetries = 2, signal, onRetry, wait = delay } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await request(url, init);
      if (res.ok || !RETRYABLE_STATUS.has(res.status) || attempt >= maxRetries) {
        return res;
      }
      const waitMs = getRetryDelayMs(res, attempt);
      const detail = await readApiErrorDetail(res);
      onRetry?.({
        attempt: attempt + 1,
        maxRetries,
        status: res.status,
        waitMs,
        detail,
      });
      await wait(waitMs, undefined, { signal });
    } catch (error) {
      if (
        signal?.aborted ||
        error?.name === "AbortError" ||
        error?.name === "TimeoutError" ||
        attempt >= maxRetries
      ) {
        throw error;
      }
      const waitMs = Math.min(6000, 1000 * Math.pow(2, attempt));
      onRetry?.({
        attempt: attempt + 1,
        maxRetries,
        status: 0,
        waitMs,
        detail: error.message || "Transient network error",
      });
      await wait(waitMs, undefined, { signal });
    }
  }
}

// Convert unified LLMRequest messages into standard Messages Protocol format.
function toMessagesProtocolPayload(req) {
  const systemParts = [];
  const messages = [];

  for (const msg of req.messages || []) {
    if (msg.role === "system") {
      systemParts.push(
        typeof msg.content === "string"
          ? msg.content
          : JSON.stringify(msg.content),
      );
      continue;
    }
    if (msg.role === "tool") {
      messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: msg.tool_call_id || "tool_0",
            content:
              typeof msg.content === "string"
                ? msg.content
                : JSON.stringify(msg.content),
          },
        ],
      });
      continue;
    }
    if (Array.isArray(msg.content)) {
      const blocks = [];
      for (const part of msg.content) {
        if (part.type === "text") {
          blocks.push({ type: "text", text: String(part.text || "") });
        } else if (part.type === "image_url" && part.image_url?.url) {
          const img = parseDataUrl(part.image_url.url);
          if (img) {
            blocks.push({
              type: "image",
              source: {
                type: "base64",
                media_type: img.mediaType,
                data: img.data,
              },
            });
          }
        }
      }
      if (blocks.length) {
        messages.push({ role: msg.role === "assistant" ? "assistant" : "user", content: blocks });
      }
    } else {
      messages.push({
        role: msg.role === "assistant" ? "assistant" : "user",
        content: String(msg.content || ""),
      });
    }
  }

  const payload = {
    model: req.model,
    max_tokens: req.maxTokens || 2048,
    messages,
  };
  if (systemParts.length) payload.system = systemParts.join("\n\n");
  if (typeof req.temperature === "number") payload.temperature = req.temperature;
  if (Array.isArray(req.tools) && req.tools.length) {
    payload.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters || { type: "object", properties: {} },
    }));
  }
  return payload;
}

// Convert unified LLMRequest messages into standard Generative Vision Protocol format.
function toGenerativeVisionPayload(req) {
  const systemParts = [];
  const contents = [];

  for (const msg of req.messages || []) {
    if (msg.role === "system") {
      systemParts.push({
        text: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content),
      });
      continue;
    }
    const role = msg.role === "assistant" ? "model" : "user";
    const parts = [];
    if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type === "text" && part.text) {
          parts.push({ text: String(part.text) });
        } else if (part.type === "image_url" && part.image_url?.url) {
          const img = parseDataUrl(part.image_url.url);
          if (img) {
            parts.push({
              inlineData: { mimeType: img.mediaType, data: img.data },
            });
          }
        }
      }
    } else if (msg.content != null && String(msg.content).length > 0) {
      parts.push({ text: String(msg.content) });
    }
    if (parts.length) contents.push({ role, parts });
  }

  const payload = { contents };
  if (systemParts.length) payload.systemInstruction = { parts: systemParts };
  if (typeof req.temperature === "number" || req.maxTokens || req.jsonMode) {
    payload.generationConfig = {
      ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
      ...(req.maxTokens ? { maxOutputTokens: req.maxTokens } : {}),
      ...(req.jsonMode ? { responseMimeType: "application/json" } : {}),
    };
  }
  if (Array.isArray(req.tools) && req.tools.length) {
    payload.tools = [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters || { type: "object", properties: {} },
        })),
      },
    ];
  }
  return payload;
}

function toOllamaPayload(req) {
  const messages = (req.messages || []).map((msg) => {
    if (!Array.isArray(msg.content)) {
      return { role: msg.role, content: String(msg.content || "") };
    }
    const texts = [];
    const images = [];
    for (const part of msg.content) {
      if (part.type === "text") texts.push(String(part.text || ""));
      else if (part.type === "image_url" && part.image_url?.url) {
        const img = parseDataUrl(part.image_url.url);
        if (img) images.push(img.data);
      }
    }
    return {
      role: msg.role,
      content: texts.join("\n"),
      ...(images.length ? { images } : {}),
    };
  });

  const payload = {
    model: req.model,
    stream: false,
    keep_alive: req.keepAlive || "10m",
    messages,
    ...(req.jsonMode ? { format: "json" } : {}),
    // Disable verbose chain-of-thought reasoning on local thinking models by default
    // so vision/JSON steps finish in seconds instead of timing out in message.thinking.
    ...(req.think !== undefined ? { think: !!req.think } : { think: false }),
  };
  if (Array.isArray(req.tools) && req.tools.length) {
    payload.tools = req.tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters || { type: "object", properties: {} },
      },
    }));
  }
  const options = {
    // Cap default context to 8192 so large local vision models don't allocate
    // 65k+ KV caches that exhaust RAM/VRAM on 16 GB machines.
    num_ctx:
      Number.isFinite(req.numCtx) && req.numCtx > 0
        ? Math.round(req.numCtx)
        : 8192,
  };
  if (typeof req.temperature === "number") options.temperature = req.temperature;
  if (Number.isFinite(req.maxTokens) && req.maxTokens > 0) options.num_predict = Math.round(req.maxTokens);
  payload.options = options;
  return payload;
}

function toChatCompletionsPayload(req) {
  const payload = {
    model: req.model,
    messages: req.messages || [],
    stream: false,
  };
  if (typeof req.temperature === "number") payload.temperature = req.temperature;
  if (req.maxTokens) payload.max_tokens = req.maxTokens;
  if (req.jsonMode) payload.response_format = { type: "json_object" };
  if (Array.isArray(req.tools) && req.tools.length) {
    payload.tools = req.tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters || { type: "object", properties: {} },
      },
    }));
  }
  return payload;
}

function createLLMRouter({ request = fetch, defaultConfig = () => ({}), wait = delay, WebSocketImpl } = {}) {
  function openLiveStream(options = {}) {
    const merged = { ...defaultConfig(), ...options };
    return createLiveStreamSession({
      wsUrl: options.wsUrl || merged.baseUrl,
      apiKey: merged.apiKey,
      model: merged.model,
      systemInstruction: options.systemInstruction,
      tools: options.tools,
      temperature: options.temperature,
      onSetup: options.onSetup,
      onText: options.onText,
      onTurnComplete: options.onTurnComplete,
      onToolCall: options.onToolCall,
      onToolCallCancel: options.onToolCallCancel,
      onError: options.onError,
      onClose: options.onClose,
      signal: options.signal,
      WebSocketImpl,
    });
  }

  async function listModels(config = {}) {
    const merged = { ...defaultConfig(), ...config };
    const proto = getProtocol(merged.protocol);
    if (!proto) throw Error(`Unsupported protocol: ${merged.protocol}`);
    if (proto.id === "live_websocket") {
      validateBaseUrl(proto.id, merged.baseUrl);
      return [];
    }
    const baseUrl = validateBaseUrl(proto.id, merged.baseUrl);
    const signal = combineSignal(merged.signal, 10000);

    try {
      if (proto.id === "ollama") {
        const res = await request(`${baseUrl}/api/tags`, {
          method: "GET",
          redirect: "error",
          signal,
        });
        if (!res.ok) {
          const detail = await readApiErrorDetail(res);
          throw Error(`Ollama endpoint returned HTTP ${res.status}${detail ? `: ${detail}` : "."}`);
        }
        const data = await res.json();
        const models = Array.isArray(data?.models) ? data.models : [];
        return models
          .filter(
            (m) =>
              m &&
              typeof m.name === "string" &&
              isLocalModelName(m.name) &&
              !m.remote_host &&
              !m.remote_model,
          )
          .map((m) => m.name);
      }

      if (proto.id === "generative_vision") {
        const key = String(merged.apiKey || "").trim();
        const res = await request(`${baseUrl}/models`, {
          method: "GET",
          redirect: "error",
          signal,
          headers: key ? { "x-goog-api-key": key } : {},
        });
        if (!res.ok) {
          const detail = await readApiErrorDetail(res, key);
          throw Error(`Generative Vision endpoint returned HTTP ${res.status}${detail ? `: ${detail}` : "."}`);
        }
        const data = await res.json();
        return (Array.isArray(data?.models) ? data.models : [])
          .filter((m) => {
            const methods = m?.supportedGenerationMethods;
            return !Array.isArray(methods) || methods.includes("generateContent");
          })
          .map((m) => String(m?.name || "").replace(/^models\//, ""))
          .filter((id) => id && !/embedding|imagen|veo|tts|aqa/i.test(id));
      }

      if (proto.id === "messages") {
        const key = String(merged.apiKey || "").trim();
        const res = await request(`${baseUrl}/models`, {
          method: "GET",
          redirect: "error",
          signal,
          headers: {
            ...(key ? { "x-api-key": key } : {}),
            "anthropic-version": "2023-06-01",
          },
        });
        if (!res.ok) {
          const detail = await readApiErrorDetail(res, key);
          throw Error(`Messages endpoint returned HTTP ${res.status}${detail ? `: ${detail}` : "."}`);
        }
        const data = await res.json();
        return (Array.isArray(data?.data) ? data.data : [])
          .map((m) => m?.id)
          .filter((id) => typeof id === "string" && id.length > 0);
      }

      const key = String(merged.apiKey || "").trim();
      const res = await request(`${baseUrl}/models`, {
        method: "GET",
        redirect: "error",
        signal,
        headers: key ? { Authorization: `Bearer ${key}` } : {},
      });
      if (!res.ok) {
        const detail = await readApiErrorDetail(res, key);
        throw Error(`${proto.label} returned HTTP ${res.status}${detail ? `: ${detail}` : "."}`);
      }
      const data = await res.json();
      return (Array.isArray(data?.data) ? data.data : [])
        .map((m) => m?.id)
        .filter((id) => typeof id === "string" && id.length > 0);
    } catch (error) {
      throw Error(redactError(error.message, merged.apiKey));
    }
  }

  async function complete(req = {}) {
    const merged = { ...defaultConfig(), ...req };
    const proto = getProtocol(merged.protocol);
    if (!proto) throw Error(`Unsupported protocol: ${merged.protocol}`);
    const baseUrl = validateBaseUrl(proto.id, merged.baseUrl);
    const model = String(merged.model || "").trim();
    if (!model) throw Error(`Select or enter a model ID for ${proto.label}.`);
    if (proto.requiresApiKey && !String(merged.apiKey || "").trim()) {
      throw Error(`Enter an API key for ${proto.label}.`);
    }
    if (proto.id === "ollama" && !isLocalModelName(model)) {
      throw Error("Cloud proxy models are disabled in local loopback mode.");
    }

    const defaultTimeoutMs = proto.category === "local" ? 90_000 : 35_000;
    const effectiveTimeoutMs = merged.timeoutMs || defaultTimeoutMs;
    const signal = combineSignal(merged.signal, effectiveTimeoutMs);
    const apiKey = String(merged.apiKey || "").trim();
    const retryOpts = {
      maxRetries: merged.maxRetries ?? (proto.category === "local" ? 1 : 2),
      signal,
      onRetry: merged.onRetry,
      wait,
    };

    try {
      if (proto.id === "live_websocket") {
        const systemParts = [];
        let userText = "";
        let imageDataUrl = "";
        for (const msg of merged.messages || []) {
          if (msg.role === "system") {
            systemParts.push(typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content));
          } else if (Array.isArray(msg.content)) {
            for (const part of msg.content) {
              if (part.type === "text" && part.text) userText += (userText ? "\n" : "") + part.text;
              else if (part.type === "image_url" && part.image_url?.url) imageDataUrl = part.image_url.url;
            }
          } else if (msg.content != null) {
            userText += (userText ? "\n" : "") + String(msg.content);
          }
        }
        let collected = "";
        const timeoutMs = merged.timeoutMs || 30000;
        let session = null;
        return await new Promise((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            session?.close("timeout");
            reject(Error(`Live WebSocket response timed out after ${Math.round(timeoutMs / 1000)}s.`));
          }, timeoutMs);
          timer.unref?.();
          const doneOk = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            session?.close("complete");
            resolve({ text: collected, toolCalls: [], raw: null, usage: {} });
          };
          const doneErr = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            session?.close("error");
            reject(err);
          };
          try {
            session = openLiveStream({
              ...merged,
              wsUrl: baseUrl,
              systemInstruction: systemParts.join("\n\n"),
              onText: (chunk) => {
                collected += chunk;
              },
              onTurnComplete: doneOk,
              onError: doneErr,
              onClose: () => {
                if (collected) doneOk();
              },
            });
            session
              .connect({ timeoutMs: Math.min(12000, timeoutMs) })
              .then(() => {
                session.sendText(userText || "Ready.", { turnComplete: true, imageDataUrl });
              })
              .catch(doneErr);
          } catch (err) {
            doneErr(err);
          }
        });
      }

      if (proto.id === "ollama") {
        let ollamaBody = toOllamaPayload({ ...merged, model });
        let res = await fetchWithRetry(
          request,
          `${baseUrl}/api/chat`,
          {
            method: "POST",
            redirect: "error",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(ollamaBody),
          },
          retryOpts,
        );
        // Backwards compatibility: older Ollama builds or non-thinking models may reject `think`.
        if (!res.ok && res.status === 400 && "think" in ollamaBody) {
          const detail = await readApiErrorDetail(res);
          if (/think/i.test(detail)) {
            delete ollamaBody.think;
            res = await fetchWithRetry(
              request,
              `${baseUrl}/api/chat`,
              {
                method: "POST",
                redirect: "error",
                signal,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(ollamaBody),
              },
              retryOpts,
            );
          } else {
            throw Error(`Ollama returned HTTP 400${detail ? `: ${detail}` : "."}`);
          }
        }
        if (!res.ok) {
          const detail = await readApiErrorDetail(res);
          throw Error(`Ollama returned HTTP ${res.status}${detail ? `: ${detail}` : "."}`);
        }
        const data = await res.json();
        const message = data?.message || {};
        const toolCalls = Array.isArray(message.tool_calls)
          ? message.tool_calls.map((tc, i) => ({
              id: tc.id || `call_${i}`,
              name: tc.function?.name || tc.name || "",
              arguments: safeJsonParse(tc.function?.arguments ?? tc.arguments, {}),
            }))
          : [];
        const text =
          typeof message.content === "string" && message.content.length > 0
            ? message.content
            : typeof message.thinking === "string"
              ? message.thinking
              : "";
        return {
          text,
          toolCalls,
          raw: data,
          usage: {
            inputTokens: data?.prompt_eval_count,
            outputTokens: data?.eval_count,
          },
        };
      }

      if (proto.id === "messages") {
        const res = await fetchWithRetry(
          request,
          `${baseUrl}/messages`,
          {
            method: "POST",
            redirect: "error",
            signal,
            headers: {
              "Content-Type": "application/json",
              "x-api-key": apiKey,
              "anthropic-version": "2023-06-01",
            },
            body: JSON.stringify(toMessagesProtocolPayload({ ...merged, model })),
          },
          retryOpts,
        );
        if (!res.ok) {
          const detail = await readApiErrorDetail(res, apiKey);
          throw Error(`Messages protocol returned HTTP ${res.status}${detail ? `: ${detail}` : "."}`);
        }
        const data = await res.json();
        const blocks = Array.isArray(data?.content) ? data.content : [];
        const text = blocks
          .filter((b) => b?.type === "text")
          .map((b) => b.text)
          .join("");
        const toolCalls = blocks
          .filter((b) => b?.type === "tool_use")
          .map((b) => ({
            id: b.id || "tool_use",
            name: b.name || "",
            arguments: safeJsonParse(b.input, {}),
          }));
        return {
          text,
          toolCalls,
          raw: data,
          usage: {
            inputTokens: data?.usage?.input_tokens,
            outputTokens: data?.usage?.output_tokens,
          },
        };
      }

      if (proto.id === "generative_vision") {
        const target = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
        const res = await fetchWithRetry(
          request,
          target,
          {
            method: "POST",
            redirect: "error",
            signal,
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            body: JSON.stringify(toGenerativeVisionPayload({ ...merged, model })),
          },
          retryOpts,
        );
        if (!res.ok) {
          const detail = await readApiErrorDetail(res, apiKey);
          const hint =
            res.status === 503
              ? " The selected model may be overloaded — try again or choose another model in Settings."
              : "";
          throw Error(
            `Generative Vision protocol returned HTTP ${res.status}${detail ? `: ${detail}` : "."}${hint}`,
          );
        }
        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts
          .filter((p) => typeof p?.text === "string")
          .map((p) => p.text)
          .join("");
        const toolCalls = parts
          .filter((p) => p?.functionCall)
          .map((p, i) => ({
            id: `call_${i}`,
            name: p.functionCall.name || "",
            arguments: safeJsonParse(p.functionCall.args, {}),
          }));
        return {
          text,
          toolCalls,
          raw: data,
          usage: {
            inputTokens: data?.usageMetadata?.promptTokenCount,
            outputTokens: data?.usageMetadata?.candidatesTokenCount,
          },
        };
      }

      const endpoint = baseUrl.endsWith("/chat/completions")
        ? baseUrl
        : `${baseUrl}/chat/completions`;
      const res = await fetchWithRetry(
        request,
        endpoint,
        {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            "Content-Type": "application/json",
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            "X-Title": "OmniTask",
          },
          body: JSON.stringify(toChatCompletionsPayload({ ...merged, model })),
        },
        retryOpts,
      );
        if (!res.ok) {
          const detail = await readApiErrorDetail(res, apiKey);
          if (res.status === 401) throw Error(`Unauthorized API key for ${proto.label}${detail ? `: ${detail}` : "."}`);
          if (res.status === 429) {
            const qe = Error(`Rate limit or quota reached for ${proto.label}${detail ? `: ${detail}` : "."}`);
            qe.isQuotaError = true;
            throw qe;
          }
          throw Error(`${proto.label} returned HTTP ${res.status}${detail ? `: ${detail}` : "."}`);
        }
      const data = await res.json();
      const message = data?.choices?.[0]?.message || {};
      const toolCalls = Array.isArray(message.tool_calls)
        ? message.tool_calls.map((tc, i) => ({
            id: tc.id || `call_${i}`,
            name: tc.function?.name || "",
            arguments: safeJsonParse(tc.function?.arguments, {}),
          }))
        : [];
      return {
        text: typeof message.content === "string" ? message.content : "",
        toolCalls,
        raw: data,
        usage: {
          inputTokens: data?.usage?.prompt_tokens,
          outputTokens: data?.usage?.completion_tokens,
        },
      };
    } catch (error) {
      if (error?.name === "TimeoutError") {
        throw Error(
          `Request timed out after ${Math.round(effectiveTimeoutMs / 1000)}s waiting for model "${model}". The model may be overloaded — try again or pick another model in Settings.`,
        );
      }
      const wrapped = Error(redactError(error.message, apiKey));
      if (error?.isQuotaError || isQuotaErrorMessage(wrapped.message)) {
        wrapped.isQuotaError = true;
      }
      if (error?.code !== undefined) wrapped.code = error.code;
      throw wrapped;
    }
  }

  async function testConnection(config = {}) {
    try {
      const merged = { ...defaultConfig(), ...config };
      if (merged.protocol === "live_websocket") {
        validateBaseUrl("live_websocket", merged.baseUrl);
        if (!String(merged.model || "").trim()) {
          return {
            ok: false,
            message: "Enter a live-streaming model ID before testing the WebSocket endpoint.",
            models: [],
          };
        }
        if (!String(merged.apiKey || "").trim()) {
          return {
            ok: false,
            message: "Enter an API key for Cloud API — Real-Time Live Stream (WebSocket).",
            models: [],
          };
        }
        const session = openLiveStream({ ...merged, wsUrl: merged.baseUrl });
        try {
          const info = await session.connect({ timeoutMs: 10000 });
          return {
            ok: true,
            message: `Live WebSocket connected in ${info.connectMs}ms (${info.model}).`,
            models: [],
          };
        } finally {
          session.close("test complete");
        }
      }

      const models = await listModels(config);
      const selectedModel = String(config.model || "").trim();
      if (selectedModel && models.length && !models.includes(selectedModel)) {
        return {
          ok: true,
          message: `Connected (${models.length} models found). "${selectedModel}" was not listed — click a model below.`,
          models,
        };
      }
      if (selectedModel) {
        const start = Date.now();
        try {
          const isLocal = ["ollama", "lmstudio", "local_gguf"].includes(config.protocol);
          await complete({
            ...config,
            model: selectedModel,
            maxRetries: 0,
            timeoutMs: isLocal ? 30_000 : 12_000,
            maxTokens: 16,
            messages: [{ role: "user", content: "Reply OK" }],
          });
          return {
            ok: true,
            message: `Connected. Model "${selectedModel}" responded in ${Date.now() - start}ms.`,
            models,
          };
        } catch (pingErr) {
          return {
            ok: false,
            message: `Endpoint reachable (${models.length} models found), but "${selectedModel}" failed: ${redactError(pingErr.message, config.apiKey)}`,
            models,
          };
        }
      }
      return {
        ok: true,
        message: models.length
          ? `Connected. Found ${models.length} model(s). Click one below to select it.`
          : "Connected, no models reported yet.",
        models,
      };
    } catch (error) {
      return {
        ok: false,
        message: redactError(error.message, config.apiKey),
        models: [],
      };
    }
  }

  return { listProtocols, listModels, testConnection, complete, openLiveStream };
}

module.exports = {
  createLLMRouter,
  isQuotaError,
  redactError,
  fetchWithRetry,
  toMessagesProtocolPayload,
  toGenerativeVisionPayload,
  toOllamaPayload,
  toChatCompletionsPayload,
};
