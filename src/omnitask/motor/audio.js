const path = require("node:path");
const { WhisperServer } = require("../../../app/whisper");

const DEFAULT_WHISPER_PORT = 8178;

function getWhisperBaseUrl(env = process.env, customPort) {
  const port = String(customPort || env.OMNITASK_WHISPER_PORT || DEFAULT_WHISPER_PORT);
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) {
    throw Error("Invalid local speech server port.");
  }
  return `http://127.0.0.1:${port}`;
}

function createAudioAdapter({
  vendorDir,
  customPort,
  request = fetch,
  env = process.env,
} = {}) {
  let server = null;
  let activeUrl = null;

  function initPackaged() {
    if (!vendorDir || server) return;
    const candidate = new WhisperServer(vendorDir);
    if (candidate.available()) server = candidate;
  }

  async function probeExternal(baseUrl, signal) {
    try {
      const res = await request(`${baseUrl}/health`, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.any([AbortSignal.timeout(2000), ...(signal ? [signal] : [])]),
      });
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      return data?.status === "ok";
    } catch {
      return false;
    }
  }

  async function status() {
    initPackaged();
    if (server) {
      return {
        available: true,
        mode: "local-whisper",
        endpoint: activeUrl || "managed-local",
        message: "Bundled local speech server ready.",
      };
    }
    const baseUrl = getWhisperBaseUrl(env, customPort);
    const reachable = await probeExternal(baseUrl);
    if (reachable) {
      return {
        available: true,
        mode: "local-whisper",
        endpoint: baseUrl,
        message: "Connected to local loopback speech server.",
      };
    }
    return {
      available: false,
      mode: "web-speech-fallback",
      endpoint: baseUrl,
      message: "Local speech server offline. Using built-in microphone dictation fallback.",
    };
  }

  async function startServer() {
    initPackaged();
    if (!server) {
      const baseUrl = getWhisperBaseUrl(env, customPort);
      const reachable = await probeExternal(baseUrl);
      activeUrl = reachable ? baseUrl : null;
      return activeUrl;
    }
    activeUrl = await server.start();
    return activeUrl;
  }

  async function transcribeWav(wavDataUrl, options = {}) {
    const endpoint = (await startServer()) || getWhisperBaseUrl(env, customPort);
    const parts = String(wavDataUrl || "").split(",");
    if (parts.length < 2) throw Error("Invalid WAV audio data URL.");
    const wavBuffer = Buffer.from(parts[1], "base64");
    const form = new FormData();
    form.append("file", new Blob([wavBuffer], { type: "audio/wav" }), "speech.wav");
    form.append("response_format", "json");
    form.append("temperature", "0");
    if (options.language && options.language !== "auto") {
      form.append("language", options.language);
    }

    const signal = AbortSignal.any([
      AbortSignal.timeout(30000),
      ...(options.signal ? [options.signal] : []),
    ]);

    const res = await request(`${endpoint}/inference`, {
      method: "POST",
      body: form,
      redirect: "error",
      signal,
    });
    if (!res.ok) {
      throw Error(`Local speech server returned HTTP ${res.status}.`);
    }
    const data = await res.json();
    return typeof data?.text === "string" ? data.text.trim() : "";
  }

  function stopServer() {
    server?.close();
    server = null;
    activeUrl = null;
  }

  return { status, startServer, transcribeWav, stopServer };
}

module.exports = { createAudioAdapter, getWhisperBaseUrl, DEFAULT_WHISPER_PORT };
