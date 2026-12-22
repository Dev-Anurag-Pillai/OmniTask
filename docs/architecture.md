# OmniTask Architecture

OmniTask separates cognitive autonomy from low-level OS control across two decoupled pillars.

---

## 1. OmniTask Motor Core (`src/omnitask/motor/`)

The `OmniMotor` hardware-abstraction layer isolates every OS sensory, actuator, speech, safety, and model transport primitive:

- **`live-screen.js`** — Persistent DXGI `getDisplayMedia()` capture surface running inside a hidden sandboxed window (`sandbox: true`, `contextIsolation: true`, strict CSP). Falls back gracefully to `desktopCapturer.getSources()`. Draws a `0–1000` coordinate ruler grid onto a separate copy canvas sent only to vision models while keeping raw pixel-diff checks clean.
- **`screen.js`** — Parallel frame grab + active window + optional open-windows enumeration + bounded Windows UI Automation control discovery (`dipToScreenRect` handles HiDPI scaling cleanly).
- **`interaction.js` / `pointer.js` / `keyboard.js`** — Human-like quadratic Bezier cursor gliding, click ripples, drag/scroll, Unicode-safe WPM typing with rhythm jitter, and `Esc` abort checks on every step.
- **`apps.js`** — Win32 window enumeration/focus (`uintptr_t` bindings), dynamic user folder resolution (supporting OneDrive redirection), allowlisted safe URIs, and Start Menu shortcut discovery (`shell: false`).
- **`audio.js`** — Local Whisper loopback support + offline Windows `System.Speech.Recognition` fallback.
- **`safety.js`** — Always-armed global `Esc` emergency kill switch, `AbortController`, takeover counters, and fail-closed confirmation hooks.
- **`llm/protocols.js`, `router.js`, `live-stream.js`** — Protocol-neutral HTTP/REST router with retry backoff, API key redaction, quota error detection, and persistent bidirectional WebSocket client (`BidiGenerateContent`).

---

## 2. OmniTask Executive Brain (`src/omnitask/{brain,recorder,scheduler,runtime}/`)

- **Memory (`brain/db.js`, `brain/memory.js`)** — Electron's built-in `node:sqlite` (`DatabaseSync`) storing:
  1. `working_memory` (run-scoped scratchpad across apps and loops)
  2. `jobs` (`playbook_json`, `autonomy_mode`, `execution_mode`, `allow_os_utilities`, `max_steps`)
  3. `learned_rules` (permanent `WHEN → DO` behaviors learned from coaching)
  4. `runs`, `run_steps`, `incidents` (episodic audit history + screenshots)
  5. `knowledge_entries` (8 built-in OS/browser/file/Office literacy packs + cached web research)
  6. `learned_procedures` (verified fast-path action replay per stage)
  7. `custom_skills` (self-built Python/Node/PowerShell skill registry)
- **Skill Compiler & Researcher (`brain/skill-compiler.js`, `brain/researcher.js`)** — Conversational compilation preserving existing stages/rules, draft-stage replacement, bare run-intent detection, and cache-first keyless HTTPS web research (DuckDuckGo Instant Answer + Wikipedia MediaWiki JSON API).
- **Watch & Learn (`recorder/`)** — Instant-stop Win32 input/window/narration capture compiled asynchronously into semantic stages (password-safe, never raw coordinate macros).
- **Workday Scheduler & Arbiter (`scheduler/`)** — Persistent `once`, `cron`, `interval`, `chain`, `folder`, `window`, and loopback `webhook` triggers sharing a priority-aware single-seat Resource Arbiter.
- **Self-Healing Runtime (`runtime/`)**:
  - `loop.js` — Standard `Observe → Think → Act → Verify` loop with multi-action batching, anti-duplicate launch guard, loop-alert guard, stage completion gating, self-window click guard, and verified fast-path replay.
  - `live-loop.js` — Dedicated real-time streaming engine sending change-gated `<=1 FPS` JPEG frames + UIA labels once-per-change and handling async tool calls while the stream remains live.
  - `skill-forge.js` — Writes, executes (`shell: false`, sanitized env, `Esc` tree kill), debugs, and persists reusable scripts inside `%APPDATA%\OmniTask\skills\` with isolated Python `.venv` package management.
- **Main Process & UI (`main/`, `ui/`)** — Per-task profile/role manager (`main/llm-profiles.js`), encrypted `safeStorage` secret store (`main/secrets.js`), validated `omnitask:*` IPC (`main/ipc.js`), and React 19 + TypeScript + Vite 8 Studio UI + floating **OmniBar**.

---

## Security Invariants

- All Electron renderer windows enforce `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, strict CSP, and blocked navigation/popups.
- API keys are encrypted per profile via OS `safeStorage` and never exposed to renderer code, logs, or child script environments.
- Zero shell string interpolation (`shell: false` on every `execFile` / `spawn`).
- `allowOsUtilities` defaults to `false` per job; `Supervised` mode pauses with explicit confirmation (including code preview) before high-risk actions, file writes, package installs, or running self-built scripts.
