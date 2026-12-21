# OmniTask Agent Guide

OmniTask is an autonomous, trainable, Windows-first desktop AI workforce platform built on Electron 45.7.0, Node.js (`v24.18.0` host / `v24.23.0` inside Electron), CommonJS backend modules (`src/omnitask/`), and a React 19 + TypeScript + Vite 8 UI (`src/omnitask/ui/`, compiled to `app/studio/`).

## Current Verified Baseline
- **Branch / Latest Code Commit:** `main` (no remotes), code baseline `8f3d06d` (see `git log -n 12 --oneline` for full milestone history).
- **Tests:** `30/30` passing (`npm test`).
- **UI Build:** `npm run typecheck:ui && npm run build:ui` (0 errors, 0 warnings).
- **Brand Hygiene:** `npm run check:brand` passing across `112` files (0 violations).
- **Latest Windows Installer:** `release/OmniTask-Setup-1.0.0.exe` (`126,740,140` bytes / `120.87 MB`, unsigned local build).
- **Checksum File:** `release/SHA256SUMS.txt` (`3e0dda612b3766b7f251c45b60bf08bff5dd2de31a2883160b45cb20fa8a443f`).
- **Packaged Smoke Check:** `node scripts/smoke-omnitask.js` passing (`ok: true`, `title: "OmniTask"`, `dom.ready: true`, `ipcCheck: { ok: true, crudVerified: true }`, `consoleErrors: []`, `sqliteEngine: "node:sqlite"`, `nodeVersion: "v24.23.0"`, `isPackaged: true`).

## Architecture & Key Modules
- `src/omnitask/motor/` — `OmniMotor` hardware-abstraction layer isolating all desktop sensory, actuator, speech, safety, and LLM transport primitives:
  - `index.js`, `index.d.ts` — Unified factory and TypeScript contract.
  - `live-screen.js` (+ `app/capture.html`, `app/capture.js`, `src/omnitask/main/preload-capture.js`) — Persistent DXGI `getDisplayMedia()` capture surface running inside a hidden sandboxed window (`sandbox: true`, `contextIsolation: true`, strict CSP). Only `capture.html` is permitted by `setDisplayMediaRequestHandler`. Falls back to `desktopCapturer.getSources()` when the stream ends, the capture renderer crashes, or in headless mocks. Draws the 4K surface once per grab and downsamples a `64x36` diff signature from `frameCanvas` (`~18 ms` avg / `10–13 ms` steady-state vs `906 ms` cold capture). Supports optional `annotateGrid: true` to draw a `0–1000` coordinate ruler grid onto a **separate copy canvas** sent only to vision models (keeping raw `image` diffs clean).
  - `screen.js` — Runs live frame grab, `apps.getActiveWindow()`, optional `apps.listWindows()` (`includeOpenWindows`), and bounded UIA control enumeration (`controlsTimeoutMs` default `900 ms`) in parallel. Uses `dipToScreenRect(null, display.bounds)` for physical-pixel alignment on HiDPI displays. Full-screen bitmap diff tolerance is `0.012` (cropped `area` checks remain `0.005`).
  - `interaction.js` — Shared human-like cursor motion and visible typing engine (`DEFAULT_INTERACTION_PREFS`, `INTERACTION_PRESETS`: `instant` / `natural` / `demo`, `normalizeInteractionPrefs`, quadratic Bezier `computeMoveSteps` with cubic ease-in-out, standard 5-chars/word `computeCharDelayMs` with punctuation pauses and rhythm jitter).
  - `pointer.js` — Smooth real OS cursor gliding and/or virtual overlay reticle, click ripple (`button`, `count`), interpolated drag-and-drop, smooth stepped scroll, takeover protection (`pressing()`), and `Esc` abort checks on every movement step. Leaves real cursor at clicked target when `moveRealCursor: true`; borrows and restores it when `false`.
  - `keyboard.js` — Unicode code-point-safe character-by-character typing when `humanTyping: true` (bulk call when `false`), checking `Esc` abort before and after every character; normalized shortcut chords via `app/commands.js`.
  - `apps.js` — Win32 `EnumWindows` enumeration (Koffi 3.x requires `ffi.pointer(EnumWindowsProc)`), `focusWindow`, allowlisted safe OS URI schemes (`ms-settings:`, `mailto:`, etc.), System32 binary resolution, and standard Windows app launching (`shell: false`).
  - `audio.js` — Local Whisper loopback server support with built-in offline Windows `System.Speech.Recognition` dictation fallback (plus renderer Web Speech fallback).
  - `safety.js` — Always-armed global `Esc` kill switch, `AbortController`, `snapshotHands()` / `checkTakeover()` counters, and fail-closed confirmation hook (`confirmHandler`).
  - `llm/protocols.js` — Strict protocol-neutral catalog: `ollama`, `lmstudio`, `local_gguf`, `chat_completions`, `messages`, `generative_vision`, `live_websocket` (`wss://` TLS enforced), and `custom_rest`. Local protocols allow loopback addresses only (`127.0.0.1`, `localhost`, `::1`) and block `:cloud` tags. Cloud protocols require HTTPS/WSS.
  - `llm/router.js` — Unified HTTP/REST dispatcher with `fetchWithRetry` (HTTP 429/500/502/503/504 backoff; never retries `AbortError` or `TimeoutError`), API key redaction, `generateContent` model list filtering, and Settings ping checks. Ollama payloads default to `think: false` (with automatic 1-shot HTTP 400 retry without `think` for older builds/models), `keep_alive: "10m"`, `options.num_predict`, and fallback to `message.thinking` if `message.content` is empty. Local timeouts default to `90s` (runs), `60s` (compiling), and `30s` (Settings ping); cloud timeouts stay `35s` (runs), `20s` (compiling), and `12s` (Settings ping).
  - `llm/live-stream.js` — Bidirectional WebSocket session (`ws`, injectable `WebSocketImpl` for tests) sending API key via HTTP upgrade header (redacted from errors), streaming changed JPEG frames (`realtimeInput.mediaChunks`), handling `serverContent` and `toolCall.functionCalls`, and returning `toolResponse.functionResponses`.
- `src/omnitask/brain/` — Persistent 4-tier employee memory and skill compilation:
  - `db.js` — Uses Electron 45's built-in `node:sqlite` (`DatabaseSync`). Live user DB is `%APPDATA%\OmniTask\omnitask.db`.
  - `memory.js` — CRUD for Jobs, Messages, Working Memory (`memorySet`/`Get`/`Append`/`Delete`/`Snapshot`), Learned Rules (auto-strips redundant leading `WHEN`/`DO` or embedded `-> DO`, deduplicates identical active rules case-insensitively), Runs, Run Steps, Incidents, Schedules, Recordings, and Settings.
  - `skill-compiler.js` — Domain-agnostic conversational Skill Compiler (`mergePlaybooks` preserves the broader end-to-end `playbook.goal` when adding later stages; surfaces LLM failures visibly instead of swallowing them; falls back to basic draft stages when offline).
  - `coaching.js` — Live-interrupt and post-run incident coaching into permanent `WHEN -> DO` rules.
  - `portability.js` — `.omnitask.json` (`omnitask.job.v1`) and Markdown export/import (`allowOsUtilities` always resets to `false` on import).
- `src/omnitask/recorder/` — Multimodal "Watch & Learn" event capture and semantic compilation:
  - `hook-win32.js` — Low-level Win32 input hook including Escape (`vk=27`) detection.
  - `recorder.js` — Instant stop (`~1 ms`) decoupled from non-blocking async intent compilation.
  - `intent-compiler.js` — Compiles synchronized clicks/keys/windows/narration/keyframes into semantic stages (not brittle raw coordinates); uses `60s` / `maxTokens: 2048` on local endpoints.
- `src/omnitask/scheduler/` — Persistent workday triggers and resource coordination:
  - `cron.js`, `arbiter.js`, `watchers.js`, `scheduler.js` — Supports `once`, `cron`, `interval`, `chain`, `folder` (uses `fs.realpathSync.native(dir)` to prevent Windows 8.3 short-path libuv crashes + `watcher.on("error")`), `window`, and loopback `webhook`. Priority-aware single-seat Resource Arbiter prevents overlapping desktop control.
- `src/omnitask/runtime/` — Self-healing autonomous execution loop:
  - `stage-tracker.js` — Domain-agnostic stage progress checklist (`[x]`, `[->]`, `[ ]`), `_stage_progress` working memory snapshot, and completion gate preventing premature `done`/`finish_job` when multi-stage playbooks have pending stages.
  - `loop.js` — Compact AI-first `Observe -> Think -> Act -> Verify` loop across all 4 autonomy levels (`guide`, `dry_run`, `supervised`, `autonomous`) plus `live_websocket` (`runLiveStreamJob`). Features:
    - Multi-action batching (`actions: [...]`, up to 6 deterministic steps per turn) with intra-batch settle pauses (`350 ms` after `meta`, `140 ms` before `type`, `80 ms` otherwise) and early exit on `launch_app`, `focus_window`, or unexpected window switch.
    - Event-driven `waitForFrameChange()` replacing blind long sleeps (only invoked when `liveScreen` captured `beforeFrame` or is active, preserving compatibility with mocked `captureScreen` tests).
    - Local endpoints receive `960x540` (`quality: 0.65`) annotated frames + `maxTokens: 384`; cloud endpoints receive `1280x720` (`quality: 0.72`).
    - `normalizeAction()` / `normalizeDecisionActions()` map common field aliases (`chord`/`key`/`keys`/`hotkey`/`shortcut`/`url`/`value`/`content`/`app`/`target`/`window`/`title`/`coords`/`point`/`thought`/`doneStages`/`mem`) plus 1-shot JSON repair retry before logging an invalid-payload incident.
    - Interactive multi-stage **Guide** mode: clears previous highlight, centers box around `(x, y)` clamped inside `[0..1000]` labeled `Stage X/N`, waits for real human click/keystroke/window switch (`250 ms` initial grace window so clicking **Run** doesn't trigger Step 1), and advances through all stages until done or `Esc`.
    - **Dry-Run** simulates all stages cleanly without OS input.
    - **Supervised** pauses for explicit human confirmation on high-risk actions (`delete`/`send`/`pay`/`utility_exec`/`fs_move`/`fs_write_text`/`fs_append_text`).
    - **Self-window guard**: blocks `click`/`double_click`/`right_click`/`type` inside OmniTask's own window bounds for unrelated jobs (clicks outside OmniTask, such as the taskbar, remain allowed).
    - Non-fatal `executeAction()` error recovery (rethrows emergency-stop aborts, otherwise feeds error text into `recoveryHint`).
    - Protects internal `_`-prefixed working memory keys from model writes.
    - Stubborn repeated premature `done` (3x on the same pending stage) logs an Incident instead of silently completing.
  - `verifier.js` — Post-action visual/window transition verification.
  - `autonomy.js` — Action risk classification and confirmation gating.
  - `utilities.js` — Opt-in (`allowOsUtilities`, default `false` per job) typed utilities: `clipboard_read`, `clipboard_write`, `fs_list`, `fs_read_text`, `fs_mkdir`, `fs_write_text`, `fs_append_text`, `fs_move`, and `utility_exec` (`shell: false`).
  - `incident-log.js` — Structured Incident creation and screenshot persistence.
- `src/omnitask/main/` — Electron main process and preload bridges:
  - `bootstrap.js` — App lifecycle, single-instance lock, tray menu, persistent rotating crash/runtime log at `%APPDATA%\OmniTask\omnitask.log` (`uncaughtException`, `unhandledRejection`, `render-process-gone`), startup cleanup of zombie `running` rows to `stopped`, safe guarded `sendOverlay()`/`broadcast()`, local `before-input-event` `Escape` handler, and optional **Minimize to taskbar during runs** (`studioWin.minimize()` + floating OmniBar restore on finish; never silently hides).
  - `ipc.js` — Validated `omnitask:*` IPC handlers; normalizes `interactionPrefs` live on save.
  - `windows.js` — Hardened `BrowserWindow` builders (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, navigation/popup blocking). Enables `setContentProtection(true)` on `overlayWin` on Windows 11+ (build >= 22000) so humans see the virtual cursor & click ripple while DXGI captures see clean underlying apps.
  - `secrets.js` — OS keychain encryption via Electron `safeStorage` (never log, print, or return decrypted secrets to renderer).
  - `preload-studio.js`, `preload-capture.js` — Minimal `contextBridge` APIs.
- `src/omnitask/ui/` — Calm monochrome minimalist Studio & OmniBar UI (`#212121`/`#171717`/`#2f2f2f` dark, `#ffffff`/`#f9f9f9`/`#f4f4f4` light, zero neon gradients, single `Run`/`Stop` & `Watch & Learn` toggles, collapsible live `Thinking...` / `Thought for Xs` trace, manual Playbook Stage Editor in `Inspector.tsx`, live `Cursor & typing` presets/toggles/sliders in `SettingsView.tsx`, live step status in `OmniBar.tsx`). Config file uses `.mts` (`vite.config.mts`) for clean Vite 8 ESM loading.
- `app/` — Pruned minimal MIT desktop runtime primitives wrapped strictly behind `src/omnitask/motor/`, plus `capture.html`, `capture.js`, monochrome `overlay.js` / `label.css` (tip at `(0, 0)` + expanding click ripples), and built `app/studio/`. `app/controls/map.js` exposes `button`, `link`, `tab`, `radio`, `checkbox`, `menuitem`, `switch`, `edit`, `combobox`, `listitem`, and `treeitem` with secret/email/token filtering in `cleanName`.
- `scripts/` — `build-win.js`, `check-brand-hygiene.js`, `generate-checksums.js`, `generate-icons.js`, `smoke-omnitask.js`, `start.js`, `verify-package.js`, `verify-programs.js`, `verify-sources.js`.
- `test/` — `motor.test.js`, `brain.test.js`, `runtime.test.js`, `scheduler.test.js`, `recorder.test.js` (`node --test`).

## Environment & Packaging Invariants
- **Display / DPI:** Primary dev machine display is `2560x1440` logical at `scaleFactor: 1.5` = `3840x2160` physical pixels. Windows UIA (`PER_MONITOR_AWARE_V2`) and `app/native.js` operate in physical pixels; always use `dipToScreenRect`.
- **Native build tools:** `cmake`, `cl`, and `msbuild` are not installed on this machine. Bundled C++ `whisper-server.exe` / `llama-server.exe` binaries are optional (`verifyPrograms(..., { required: false })`); offline voice dictation falls back to Windows `System.Speech.Recognition`.
- **Windows Shell & Spaces in Path:** Shell is Windows PowerShell 5.1 (use `;`, not `&&`/`||`). Repo path contains spaces (`d:\Study\Projects\8. OmniTask`). `scripts/build-win.js` spawns `electron-builder/out/cli/cli.js` directly with `process.execPath` and `shell: false`.
- **Unsigned Local Packaging:** `electron-builder.win.json` uses `signExecutable: false` and `CSC_IDENTITY_AUTO_DISCOVERY=false` so icon/metadata remain embedded without a code-signing certificate.
- **ASAR Exactness:** `scripts/verify-sources.js` compares `app/`, `assets/`, and `src/omnitask/` (excluding `src/omnitask/ui/` and `*.d.ts`) byte-for-byte against `release/win-unpacked/resources/app.asar`. Always add new runtime modules to `scripts/verify-package.js` and rebuild `npm run dist:win` after editing packaged code.
- **Benign Smoke Stderr:** `Unable to move the cache: Access is denied. (0x5)` during `npm run smoke` occurs only when another running OmniTask instance holds the default Chromium cache directory; exit code `0` and `consoleErrors: []` indicate success.

## Hard Guardrails
- **Brand hygiene:** Use exclusively **OmniTask** and protocol-neutral provider labels everywhere in code, UI, installer, tests, and docs. Keep upstream MIT attribution strictly inside `THIRD_PARTY_NOTICES.md`. Note that `scripts/check-brand-hygiene.js` scans **all** files inside the repository (including untracked Markdown files, excluding only `THIRD_PARTY_NOTICES.md`, `package-lock.json`, `scripts/check-brand-hygiene.js`, `release/`, `node_modules/`, `.git/`, and binary assets).
- **Generalization:** Zero hardcoded task types or domain-specific schemas.
- **Safety:** Always keep `sandbox: true`, `contextIsolation: true`, strict CSP, encrypted `safeStorage` secrets (never print or expose `%APPDATA%\OmniTask\omnitask.db` `encryptedSecrets`), and the global `Esc` kill switch armed during active runs, recordings, and scheduled shifts. Never pass screen or model text to a shell. `allowOsUtilities` defaults to `false` per job and `execFile` always uses `shell: false`.
- **No silent failures:** Every failure triggers bounded self-recovery, the job's user-taught error policy, or a structured Incident for human coaching.
- **Offline first:** Keep local loopback inference (Ollama, LM Studio, local GGUF servers) and local speech/dictation fallback working without paid cloud APIs.

## Known Operational Notes
- Dedicated vision-language models (e.g., `qwen2.5vl:7b` / `qwen3-vl` locally, or fast frontier vision APIs / `live_websocket` in cloud) provide markedly stronger GUI grounding and speed than `<=4B` general models or `-coding` models.
- Recommend users split large daily workflows into small chained jobs (3–6 semantic stages each) rather than single oversized click-by-click jobs, and roll out via **Dry-Run -> Guide -> Supervised -> Autonomous**.
- Never silently edit the user's personal `%APPDATA%\OmniTask\omnitask.db`. Only inspect read-only without selecting `encryptedSecrets` when diagnosing issues.

## Verification Commands
Run all relevant gates before finishing changes (PowerShell 5.1):
1. Unit & integration tests: `npm test`
2. UI typecheck & build: `npm run typecheck:ui; npm run build:ui`
3. Whole-repo brand hygiene check: `npm run check:brand`
4. Windows installer & unpacked build: `npm run dist:win`
5. Packaged archive check: `node scripts/verify-package.js release/win-unpacked/resources v1.0.0`
6. Deep packaged startup smoke test: `npm run smoke`
