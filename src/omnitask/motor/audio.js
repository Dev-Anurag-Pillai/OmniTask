const { spawn } = require("node:child_process");
const { WhisperServer } = require("../../../app/whisper");

const DEFAULT_WHISPER_PORT = 8178;

function getWhisperBaseUrl(env = process.env, customPort) {
  const port = String(customPort || env.OMNITASK_WHISPER_PORT || DEFAULT_WHISPER_PORT);
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) {
    throw Error("Invalid local speech server port.");
  }
  return `http://127.0.0.1:${port}`;
}

const WIN_DICTATION_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
Add-Type -AssemblyName System.Speech
$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
$grammar = New-Object System.Speech.Recognition.DictationGrammar
$engine.LoadGrammar($grammar)
$engine.SetInputToDefaultAudioDevice()
$engine.add_SpeechRecognized({
  param($s, $e)
  if ($e.Result -and $e.Result.Text) {
    $safe = $e.Result.Text.Replace('\', '\\').Replace('"', '\"')
    $writer.WriteLine('{"type":"final","text":"' + $safe + '"}')
  }
})
$engine.add_SpeechHypothesized({
  param($s, $e)
  if ($e.Result -and $e.Result.Text) {
    $safe = $e.Result.Text.Replace('\', '\\').Replace('"', '\"')
    $writer.WriteLine('{"type":"partial","text":"' + $safe + '"}')
  }
})
$engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
$writer.WriteLine('{"type":"ready"}')
try {
  while ($true) {
    $line = [Console]::ReadLine()
    if ($null -eq $line -or $line.Trim() -eq 'stop') { break }
  }
} finally {
  $engine.RecognizeAsyncCancel()
  $engine.Dispose()
}
`;

function createAudioAdapter({
  vendorDir,
  customPort,
  request = fetch,
  env = process.env,
} = {}) {
  let server = null;
  let activeUrl = null;
  let dictationProc = null;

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
    if (process.platform === "win32") {
      return {
        available: true,
        mode: "windows-offline-speech",
        endpoint: "local-os-speech",
        message: "Offline Windows voice dictation ready.",
      };
    }
    return {
      available: false,
      mode: "web-speech-fallback",
      endpoint: baseUrl,
      message: "Using microphone dictation fallback.",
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

  function startDictation({ onTranscript = () => {}, onError = () => {}, onEnd = () => {} } = {}) {
    stopDictation();
    if (process.platform !== "win32") {
      onError("Native offline dictation is only available on Windows.");
      onEnd();
      return false;
    }
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WIN_DICTATION_SCRIPT],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    dictationProc = child;
    let buf = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.type === "final" && msg.text) onTranscript(msg.text, true);
          else if (msg.type === "partial" && msg.text) onTranscript(msg.text, false);
        } catch {
          // Ignore non-JSON lines.
        }
      }
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.once("exit", (code) => {
      if (dictationProc === child) dictationProc = null;
      if (code && stderr.trim()) {
        onError(stderr.trim().slice(0, 200));
      }
      onEnd();
    });
    return true;
  }

  function stopDictation() {
    if (!dictationProc) return false;
    const child = dictationProc;
    dictationProc = null;
    try {
      child.stdin?.write("stop\n");
      child.stdin?.end();
    } catch {
      // Ignore if already exited.
    }
    setTimeout(() => {
      if (!child.killed) child.kill();
    }, 400).unref?.();
    return true;
  }

  function stopServer() {
    stopDictation();
    server?.close();
    server = null;
    activeUrl = null;
  }

  return {
    status,
    startServer,
    transcribeWav,
    startDictation,
    stopDictation,
    stopServer,
  };
}

module.exports = { createAudioAdapter, getWhisperBaseUrl, DEFAULT_WHISPER_PORT };
