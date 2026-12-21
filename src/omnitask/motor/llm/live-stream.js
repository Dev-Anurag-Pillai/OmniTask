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
    .slice(0, 400);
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

// Persistent bidirectional WebSocket session streaming live JPEG screen frames
// and receiving incremental text + tool calls with zero HTTP round-trip cold start.
function createLiveStreamSession({
  wsUrl,
  apiKey,
  model,
  systemInstruction = "",
  tools = [],
  temperature,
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
  if (!key) throw Error("Enter an API key for Cloud API — Live Stream Protocol (WebSocket).");

  let ws = null;
  let setupReady = false;
  let closed = false;
  let abortedHandler = null;

  function sendJson(payload) {
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }

  function close(reason = "closed") {
    if (closed) return;
    closed = true;
    setupReady = false;
    if (signal && abortedHandler) {
      signal.removeEventListener("abort", abortedHandler);
      abortedHandler = null;
    }
    if (ws) {
      try {
        if (ws.readyState === 0 || ws.readyState === 1) ws.close(1000, reason.slice(0, 60));
      } catch {
        // Socket already torn down.
      }
      ws = null;
    }
  }

  function connect({ timeoutMs = 12000 } = {}) {
    if (closed) return Promise.reject(Error("Live stream session already closed."));
    return new Promise((resolve, reject) => {
      let settled = false;
      const startedAt = Date.now();
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        close("setup timeout");
        reject(Error(`Live WebSocket handshake timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      timer.unref?.();

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const msg = redactStreamError(err?.message || err, key);
        close("error");
        reject(Error(msg));
      };

      try {
        ws = new WebSocketImpl(safeUrl, {
          headers: { "x-goog-api-key": key },
        });
      } catch (err) {
        finishReject(err);
        return;
      }

      if (signal) {
        abortedHandler = () => {
          finishReject(Error("Live stream aborted."));
          close("aborted");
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
              responseModalities: ["TEXT"],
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
          if (!settled) {
            finishReject(Error(`Live stream rejected setup: ${detail}`));
          } else {
            onError(Error(detail));
          }
          return;
        }

        if (msg?.setupComplete !== undefined) {
          setupReady = true;
          onSetup({ connectMs: Date.now() - startedAt });
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ connectMs: Date.now() - startedAt, model: safeModel });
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
          if (serverContent.turnComplete) {
            onTurnComplete();
          }
        }

        if (Array.isArray(msg?.toolCall?.functionCalls) && msg.toolCall.functionCalls.length) {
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
        const safeErr = Error(redactStreamError(err?.message || "WebSocket error", key));
        if (!settled) finishReject(safeErr);
        else onError(safeErr);
      });

      ws.on("close", (code, reasonBuf) => {
        const reason = reasonBuf ? String(reasonBuf.toString("utf8") || "") : "";
        const wasOpen = setupReady;
        setupReady = false;
        closed = true;
        if (!settled) {
          finishReject(
            Error(
              `Live WebSocket closed before setup completed (code ${code}${reason ? `: ${redactStreamError(reason, key)}` : ""}).`,
            ),
          );
        }
        onClose({ code, reason: redactStreamError(reason, key), wasOpen });
      });
    });
  }

  function sendFrame(dataUrl) {
    const img = parseDataUrl(dataUrl);
    if (!img) return false;
    return sendJson({
      realtimeInput: {
        mediaChunks: [
          {
            mimeType: img.mimeType,
            data: img.data,
          },
        ],
      },
    });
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
    return sendJson({
      toolResponse: {
        functionResponses: responses.map((r) => ({
          id: r.id,
          name: r.name,
          response: r.response && typeof r.response === "object" ? r.response : { result: r.response },
        })),
      },
    });
  }

  return {
    connect,
    sendFrame,
    sendText,
    sendToolResponses,
    close,
    isOpen: () => Boolean(!closed && setupReady && ws && ws.readyState === 1),
  };
}

module.exports = { createLiveStreamSession, redactStreamError, normalizeModelName };
