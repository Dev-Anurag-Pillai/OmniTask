const WebSocket = require("ws");
const { validateBaseUrl } = require("./protocols");

function redactStreamError(message, apiKey) {
  let out = String(message || "Live stream error.");
  if (apiKey && typeof apiKey === "string" && apiKey.length >= 6) {
    out = out.split(apiKey).join("[REDACTED]");
  }
  return out
    .replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .slice(0, 600);
}

function parseDataUrl(url) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
    String(url || ""),
  );
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function normalizeModelName(model) {
  const raw = String(model || "").trim();
  if (!raw) return "";
  return raw.startsWith("models/") ? raw : `models/${raw}`;
}

function isQuotaErrorMessage(text) {
  return /exceeded your current quota|resource_exhausted|quota\s*exceeded|rate[\s_-]*limit|billing\s+details|\bcode\s+1011\b|\bhttp\s+429\b/i.test(
    String(text || ""),
  );
}

function makeStreamError(message, { code, isQuota = false } = {}) {
  const err = Error(message);
  if (code !== undefined) err.code = code;
  if (isQuota || isQuotaErrorMessage(message)) err.isQuotaError = true;
  return err;
}

// Persistent bidirectional WebSocket session streaming change-gated JPEG screen
// frames + optional 16 kHz PCM voice coaching audio and receiving incremental
// text + asynchronous tool calls with zero HTTP round-trip cold start.
function createLiveStreamSession({
  wsUrl,
  apiKey,
  model,
  systemInstruction = "",
  tools = [],
  temperature,
  responseModalities,
  authMode = "api_key_header",
  onSetup = () => {},
  onText = () => {},
  onTurnComplete = () => {},
  onToolCall = () => {},
  onToolCallCancel = () => {},
  onError = () => {},
  onClose = () => {},
  signal,
  WebSocketImpl = WebSocket,
} = {}) {
  const safeUrl = validateBaseUrl("live_websocket", wsUrl);
  const safeModel = normalizeModelName(model);
  if (!safeModel) throw Error("Select or enter a live streaming model ID.");
  const key = String(apiKey || "").trim();
  const isLoopback = /^ws:\/\/(?:127\.0\.0\.1|localhost|\[?::1\]?)(?::\d+)?\//i.test(`${safeUrl}/`);
  if (!key && !isLoopback) {
    throw Error("Enter an API key for Cloud API — Real-Time Live Stream (WebSocket).");
  }

  let ws = null;
  let setupReady = false;
  let closed = false;
  let abortedHandler = null;
  let sentFrames = 0;
  let sentAudioChunks = 0;
  let sentContextUpdates = 0;
  let toolCallsReceived = 0;
  let toolResponsesSent = 0;

  function sendJson(payload) {
    if (closed || !ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }

  function close(reason = "closed", { immediate = false } = {}) {
    if (closed) return;
    closed = true;
    setupReady = false;
    if (signal && abortedHandler) {
      signal.removeEventListener("abort", abortedHandler);
      abortedHandler = null;
    }
    if (ws) {
      const sock = ws;
      ws = null;
      try {
        if (immediate && typeof sock.terminate === "function") {
          sock.terminate();
        } else if (sock.readyState === 0 || sock.readyState === 1) {
          sock.close(1000, reason.slice(0, 60));
        }
      } catch {
        // Socket already torn down.
      }
    }
  }

  function connectOnce({ timeoutMs = 12000, modalities = ["TEXT"], allowAudioFallback = false } = {}) {
    if (closed) return Promise.reject(Error("Live stream session already closed."));
    return new Promise((resolve, reject) => {
      let settled = false;
      let retryingAudio = false;
      const startedAt = Date.now();
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        close("setup timeout");
        reject(Error(`Live WebSocket handshake timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      timer.unref?.();

      const finishReject = (err, extra = {}) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const msg = redactStreamError(err?.message || err, key);
        close("error");
        reject(makeStreamError(msg, { code: extra.code ?? err?.code, isQuota: extra.isQuota || err?.isQuotaError }));
      };

      const retryWithAudio = () => {
        if (settled) return;
        retryingAudio = true;
        settled = true;
        clearTimeout(timer);
        if (signal && abortedHandler) {
          signal.removeEventListener("abort", abortedHandler);
          abortedHandler = null;
        }
        try {
          ws?.close?.(1000, "retry audio");
        } catch {
          // Ignore.
        }
        ws = null;
        closed = false;
        setupReady = false;
        connectOnce({ timeoutMs, modalities: ["AUDIO"], allowAudioFallback: false }).then(resolve, reject);
      };

      try {
        const headers = {};
        if (key) {
          if (authMode === "bearer") headers.Authorization = `Bearer ${key}`;
          else headers["x-goog-api-key"] = key;
        }
        ws = new WebSocketImpl(safeUrl, { headers });
      } catch (err) {
        finishReject(err);
        return;
      }

      if (signal) {
        abortedHandler = () => {
          close("aborted", { immediate: true });
          finishReject(Error("Live stream aborted."));
        };
        if (signal.aborted) {
          abortedHandler();
          return;
        }
        signal.addEventListener("abort", abortedHandler, { once: true });
      }

      ws.on("open", () => {
        const setupPayload = {
          setup: {
            model: safeModel,
            generationConfig: {
              responseModalities: modalities,
              ...(typeof temperature === "number" ? { temperature } : {}),
            },
            ...(systemInstruction
              ? { systemInstruction: { parts: [{ text: String(systemInstruction) }] } }
              : {}),
            ...(Array.isArray(tools) && tools.length
              ? {
                  tools: [
                    {
                      functionDeclarations: tools.map((t) => ({
                        name: t.name,
                        description: t.description,
                        parameters: t.parameters || { type: "object", properties: {} },
                      })),
                    },
                  ],
                }
              : {}),
          },
        };
        sendJson(setupPayload);
      });

      ws.on("message", (rawData) => {
        let msg = null;
        try {
          msg = JSON.parse(typeof rawData === "string" ? rawData : rawData.toString("utf8"));
        } catch {
          return;
        }

        if (msg?.error) {
          const detail = redactStreamError(msg.error.message || JSON.stringify(msg.error), key);
          if (allowAudioFallback && /response\s*modalit/i.test(detail)) {
            retryWithAudio();
            return;
          }
          if (!settled) {
            finishReject(makeStreamError(`Live stream rejected setup: ${detail}`));
          } else {
            onError(makeStreamError(detail));
          }
          return;
        }

        if (msg?.setupComplete !== undefined) {
          setupReady = true;
          onSetup({ connectMs: Date.now() - startedAt, modalities });
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ connectMs: Date.now() - startedAt, model: safeModel, modalities });
          }
          return;
        }

        const serverContent = msg?.serverContent;
        if (serverContent) {
          const parts = serverContent.modelTurn?.parts || [];
          for (const part of parts) {
            if (typeof part?.text === "string" && part.text.length > 0) {
              onText(part.text);
            }
          }
          if (typeof serverContent.outputTranscription?.text === "string" && serverContent.outputTranscription.text) {
            onText(serverContent.outputTranscription.text);
          }
          if (serverContent.turnComplete) {
            onTurnComplete();
          }
        }

        if (Array.isArray(msg?.toolCall?.functionCalls) && msg.toolCall.functionCalls.length) {
          toolCallsReceived += msg.toolCall.functionCalls.length;
          onToolCall(
            msg.toolCall.functionCalls.map((fc, i) => ({
              id: fc.id || `live_call_${i}`,
              name: fc.name || "",
              arguments: fc.args && typeof fc.args === "object" ? fc.args : {},
            })),
          );
        }

        if (Array.isArray(msg?.toolCallCancellation?.ids)) {
          onToolCallCancel(msg.toolCallCancellation.ids);
        }

        if (msg?.goAway) {
          onError(Error("Live stream endpoint requested disconnect (goAway)."));
        }
      });

      ws.on("error", (err) => {
        if (retryingAudio) return;
        const safeErr = Error(redactStreamError(err?.message || "WebSocket error", key));
        if (!settled) finishReject(safeErr);
        else onError(safeErr);
      });

      ws.on("close", (code, reasonBuf) => {
        if (retryingAudio) return;
        const reason = reasonBuf ? String(reasonBuf.toString("utf8") || "") : "";
        if (
          !settled &&
          allowAudioFallback &&
          (code === 1007 || /response\s*modalit/i.test(reason))
        ) {
          retryWithAudio();
          return;
        }
        const wasOpen = setupReady;
        setupReady = false;
        closed = true;
        if (!settled) {
          const cleanReason = redactStreamError(reason, key);
          const quotaHit = code === 1011 || isQuotaErrorMessage(cleanReason);
          const msg = quotaHit
            ? `API quota or rate limit exceeded (code ${code}${cleanReason ? `: ${cleanReason}` : ""}). Switch to a backup model or local loopback model in Settings.`
            : `Live WebSocket closed before setup completed (code ${code}${cleanReason ? `: ${cleanReason}` : ""}).`;
          finishReject(makeStreamError(msg, { code, isQuota: quotaHit }), { code, isQuota: quotaHit });
        }
        onClose({ code, reason: redactStreamError(reason, key), wasOpen });
      });
    });
  }

  function connect({ timeoutMs = 12000 } = {}) {
    const initialModalities =
      Array.isArray(responseModalities) && responseModalities.length > 0
        ? responseModalities
        : ["TEXT"];
    return connectOnce({
      timeoutMs,
      modalities: initialModalities,
      allowAudioFallback: initialModalities.length === 1 && initialModalities[0] === "TEXT",
    });
  }

  function sendFrame(dataUrl) {
    const img = parseDataUrl(dataUrl);
    if (!img) return false;
    const ok = sendJson({
      realtimeInput: {
        mediaChunks: [
          {
            mimeType: img.mimeType,
            data: img.data,
          },
        ],
      },
    });
    if (ok) sentFrames++;
    return ok;
  }

  function sendAudioPcm(chunk, { sampleRate = 16000 } = {}) {
    if (!chunk) return false;
    let base64 = "";
    if (Buffer.isBuffer(chunk)) base64 = chunk.toString("base64");
    else if (chunk instanceof Uint8Array) base64 = Buffer.from(chunk).toString("base64");
    else if (typeof chunk === "string") {
      base64 = chunk.replace(/^data:audio\/[^;]+;base64,/i, "").trim();
    }
    if (!base64) return false;
    const ok = sendJson({
      realtimeInput: {
        mediaChunks: [
          {
            mimeType: `audio/pcm;rate=${Math.round(sampleRate) || 16000}`,
            data: base64,
          },
        ],
      },
    });
    if (ok) sentAudioChunks++;
    return ok;
  }

  function sendContextUpdate(text, { turnComplete = false } = {}) {
    const clean = String(text || "").trim();
    if (!clean) return false;
    const ok = sendJson({
      clientContent: {
        turns: [{ role: "user", parts: [{ text: clean }] }],
        turnComplete: !!turnComplete,
      },
    });
    if (ok) sentContextUpdates++;
    return ok;
  }

  function sendText(text, { turnComplete = true, imageDataUrl } = {}) {
    const parts = [{ text: String(text || "") }];
    if (imageDataUrl) {
      const img = parseDataUrl(imageDataUrl);
      if (img) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
      }
    }
    return sendJson({
      clientContent: {
        turns: [{ role: "user", parts }],
        turnComplete: !!turnComplete,
      },
    });
  }

  function sendToolResponses(responses) {
    if (!Array.isArray(responses) || !responses.length) return false;
    const ok = sendJson({
      toolResponse: {
        functionResponses: responses.map((r) => ({
          id: r.id,
          name: r.name,
          response: r.response && typeof r.response === "object" ? r.response : { result: r.response },
        })),
      },
    });
    if (ok) toolResponsesSent += responses.length;
    return ok;
  }

  return {
    connect,
    sendFrame,
    sendAudioPcm,
    sendContextUpdate,
    sendText,
    sendToolResponses,
    close,
    stats: () => ({
      sentFrames,
      sentAudioChunks,
      sentContextUpdates,
      toolCallsReceived,
      toolResponsesSent,
      setupReady,
      closed,
    }),
    isOpen: () => Boolean(!closed && setupReady && ws && ws.readyState === 1),
  };
}

module.exports = { createLiveStreamSession, redactStreamError, normalizeModelName, isQuotaErrorMessage };
