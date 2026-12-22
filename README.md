<p align="center">
  <a href="https://dev-anurag-pillai.github.io/OmniTask/">
    <img src="docs/social.png" width="760" alt="OmniTask — Autonomous AI Employee for Windows. Learns any workflow, builds its own Python/Node/PowerShell skills, runs locally or in the cloud." />
  </a>
</p>

<h1 align="center">OmniTask</h1>

<p align="center">
  <strong>Your Autonomous, Trainable AI Employee for Windows.</strong><br />
  Beyond single-action desktop agents — OmniTask learns complete multi-app workflows from voice, text, or live screen demos, writes and runs its own Python/Node/PowerShell skills, remembers everything in SQLite, searches the web when unsure, and runs scheduled shifts end to end.
</p>

<p align="center">
  <a href="https://github.com/Dev-Anurag-Pillai/OmniTask/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Dev-Anurag-Pillai/OmniTask/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://github.com/Dev-Anurag-Pillai/OmniTask/releases/tag/v1.0.0"><img alt="Release" src="https://img.shields.io/badge/release-v1.0.0-111111" /></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-2f2f2f" /></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20x64-2f2f2f" />
  <img alt="Local-First" src="https://img.shields.io/badge/models-Local%20%26%20Cloud-2f2f2f" />
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="#beyond-single-action-desktop-agents">Why OmniTask</a> ·
  <a href="#step-by-step-installation--quick-start">Install Guide</a> ·
  <a href="#best-settings-for-maximum-accuracy--speed">Best Settings</a> ·
  <a href="#recommended-free--paid-apis-by-role">Free &amp; Paid APIs</a> ·
  <a href="#future-vision--roadmap">Roadmap</a> ·
  <a href="#faq">FAQ</a>
</p>

---

## What Is OmniTask?

Most desktop AI assistants stop at small one-off commands like *"click that button"* or *"open my browser."* **OmniTask is built to work like a real digital employee** that takes over repeatable daily computer work across **any** Windows app, browser, spreadsheet, document, email client, terminal, or file folder — with zero hardcoded domain templates.

- **Train it like a human coworker:** Explain a workflow in plain English (text or voice) or click **Watch & Learn** to demonstrate it once. OmniTask compiles your intent into a **Living Skill Playbook** — never fragile raw coordinate macros.
- **Builds its own skills dynamically:** When OmniTask encounters an unfamiliar file or data job (like splitting, pairing, renaming, and merging PDFs, parsing spreadsheets, or transforming images), it writes its own **Python, Node.js, or PowerShell script**, installs missing Python packages into an isolated `.venv`, executes it safely (`shell: false`), verifies the result, and saves it to reuse automatically next time.
- **Remembers & gets faster every shift:** 4-tier persistent SQLite memory (**Working Memory**, **Living Playbooks**, **Permanent `WHEN → DO` Rules**, and **Episodic Run History + Verified Fast-Path Replay**) lets repeated jobs run faster with fewer LLM calls.
- **Researches the internet like a person:** When unsure about a shortcut or task, OmniTask checks local SQLite memory first, then queries keyless HTTPS APIs (DuckDuckGo Instant Answer + Wikipedia JSON API), summarizes what it learns, and caches it permanently so it never searches the same thing twice.
- **Per-task model routing:** Use a **real-time WebSocket vision model** for Live Streaming, a **strong reasoning/coding model** for planning and writing scripts, a **fast vision model** for Standard screen actions, and a **local backup model** for automatic quota/rate-limit failover.
- **Runs shifts automatically:** Built-in Workday Scheduler supports `once`, `cron`, `interval`, `chain`, `folder`, `window`, and local `webhook` triggers behind a priority-aware single-seat **Resource Arbiter** so jobs never fight over your mouse and keyboard.

> [!IMPORTANT]
> **Safety first:** An always-armed global <kbd>Esc</kbd> emergency kill switch immediately stops active runs, recordings, and running scripts. All Electron windows enforce `sandbox: true`, `contextIsolation: true`, and strict CSP. API keys are encrypted in your OS keychain (`safeStorage`). Screen text is never passed to a shell.

---

## Download

| Platform | Package | Size | Checksum |
| --- | --- | --- | --- |
| **Windows 10/11 (x64)** | [**OmniTask-Setup-1.0.0.exe**](https://github.com/Dev-Anurag-Pillai/OmniTask/releases/download/v1.0.0/OmniTask-Setup-1.0.0.exe) | `120.90 MB` | [`SHA256SUMS.txt`](https://github.com/Dev-Anurag-Pillai/OmniTask/releases/download/v1.0.0/SHA256SUMS.txt) |

**SHA-256 (`OmniTask-Setup-1.0.0.exe`):**

```text
f905b399575bd15d2051acf814751d4e3ddca889aba09c61eb8b46fa815da5a5
```

Verify in PowerShell before installing:

```powershell
Get-FileHash .\OmniTask-Setup-1.0.0.exe -Algorithm SHA256
```

> **Note on unsigned local build:** `v1.0.0` is an unsigned community release. If Windows SmartScreen displays *"Windows protected your PC"*, click **More info → Run anyway** after verifying the SHA-256 hash above. See [Build from source](#build-from-source) if you prefer compiling locally.

---

## Beyond Single-Action Desktop Agents

| Capability | Typical Single-Action Desktop Agent | OmniTask (AI Workforce Platform) |
| --- | --- | --- |
| **Scope of work** | Short single commands ("click Search", "scroll down") | Complete multi-stage, multi-app repeatable workflows |
| **How you teach it** | Re-prompt every time | Conversational Playbooks + voice + **Watch & Learn** demo compiler |
| **Unknown complex tasks** | Clicks slowly through UIs or gives up | **Dynamic Self-Built Skills** (writes & runs Python/Node/PowerShell in isolated venv) |
| **Memory across shifts** | Ephemeral chat window | **4-tier SQLite memory** + verified fast-path replay (0 LLM calls on proven stages) |
| **Error handling** | Stops on unexpected popup or failure | Self-recovery retries → Incident log → human coaching into permanent `WHEN → DO` rules |
| **Internet learning** | Manual prompt copy-paste | Cache-first web research stored permanently in local SQLite |
| **Model routing** | One model does everything | **4-role routing** (`Live`, `Reasoning/Coding`, `Standard`, `Backup/Failover`) |
| **Execution modes** | One-shot execute | **Dry-Run → Guide → Supervised → Full Autonomous** + **Standard** or **Live Stream (1 FPS WebSocket)** |
| **Scheduling** | Manual trigger only | Persistent Workday Scheduler (`cron`, `interval`, `chain`, `folder`, `window`, `webhook`) |
| **Human-like control** | Teleports cursor / pastes blobs | Configurable smooth Bezier cursor, click ripples, WPM typing rhythm, or Instant mode |

---

## Step-by-Step Installation & Quick Start

For the complete walkthrough with screenshots, troubleshooting, and edge cases, see **[docs/install-and-settings.md](docs/install-and-settings.md)**.

### 1. Install OmniTask
1. Download `OmniTask-Setup-1.0.0.exe` from the [v1.0.0 Release](https://github.com/Dev-Anurag-Pillai/OmniTask/releases/tag/v1.0.0).
2. Run the installer (per-user install — no administrator rights required).
3. Launch **OmniTask** from the Start Menu or Desktop shortcut.

### 2. Connect Your Models (Settings → Model profiles & task routing)
OmniTask never locks you into one vendor. Add one or more profiles (local or cloud), click **Test connection**, and assign each role under **Assign models by task**:
- **Standard screen actions** — default vision model for turn-by-turn desktop steps.
- **Live screen streaming** — optional bidirectional WebSocket endpoint for real-time 1 FPS streaming and live voice coaching.
- **Reasoning & skill authoring** — stronger reasoning/coding model used for compiling Playbooks, synthesizing recordings, distilling web research, and drafting scripts (`consult_reasoner`).
- **Backup / quota failover** — automatically takes over on quota exhaustion, HTTP `429`, or timeouts.

### 3. Train Your First Job
1. Click **New job**.
2. Describe the task naturally (e.g., *"Open the temp folder on Desktop, split invoices.pdf into individual invoices and summary reports, pair each invoice with its report, and save them in a new 'Splitted Invoices' folder"*). You never have to type raw `C:\Users\...` paths for Desktop, Downloads, Documents, Pictures, or Videos.
3. Review or edit stages anytime in **Job details (right panel) → Playbook**.
4. Optionally click the **eye icon (Watch & Learn)** to demonstrate steps while narrating.

### 4. Roll Out Safely (Recommended Progression)
Always graduate a new workflow through the four autonomy modes:
1. **Dry-Run** — Simulates every stage without touching your mouse or keyboard.
2. **Guide** — Highlights where to click/type on screen and waits for you to act step by step.
3. **Supervised** — Runs autonomously, pausing with an explicit **Allow / Deny** dialog (including code previews) before destructive actions, file writes, package installs, or running newly built scripts.
4. **Autonomous** — Runs scheduled or manual shifts completely hands-free. Press <kbd>Esc</kbd> anytime to stop immediately.

---

## Best Settings for Maximum Accuracy & Speed

| Setting | Where | Recommended Value | Why |
| --- | --- | --- | --- |
| **Allow OS file, clipboard & script tools** | Job details → Playbook | **ON** for file/PDF/CSV/Excel/batch jobs (**OFF** by default) | Lets OmniTask read/write/move files directly and run self-built scripts in unattended **Autonomous** mode instead of dragging icons manually. |
| **Allow dynamic skill authoring** | Settings → Self-built skills | **ON** | Lets OmniTask write, test, fix, and permanently save reusable Python/Node/PowerShell scripts inside `%APPDATA%\OmniTask\skills\`. |
| **Max steps per run** | Job details → Playbook | **25** (simple), **50–100** (multi-app / batch file workflows) | Prevents complex multi-stage jobs from stopping early at the step budget. |
| **Execution mode** | Job header / Settings | **Standard** for precision + local models; **Live Stream** for low-latency cloud WebSocket + voice coaching | Live Stream streams change-gated 1 FPS frames + UI labels continuously and executes tools asynchronously. |
| **Auto-switch to local backup on quota limit** | Settings → Intelligence & research | **ON** | Seamlessly switches to your Backup profile (or local loopback Ollama) if a cloud endpoint hits rate/quota limits. |
| **Allow online research when unsure** | Settings → Intelligence & research | **ON** | Checks local SQLite memory first, then researches unfamiliar shortcuts/tasks online and caches them permanently. |
| **Replay verified shortcuts on repeated runs** | Settings → Intelligence & research | **ON** | Replays proven deterministic stages with **0 LLM calls**, falling back to live AI vision automatically if the UI shifts. |
| **Cursor & typing preset** | Settings → Cursor & typing | **Natural** (or **Instant** for fastest unattended runs) | Choose smooth human-like Bezier mouse gliding + click ripples + WPM typing, or disable animations for raw speed. |
| **Minimize to taskbar during runs** | Settings → Appearance | **ON** | Keeps OmniTask out of the way of target windows while showing a compact floating **OmniBar** to monitor or stop runs. |

> **Pro tip for large daily workflows:** Split huge end-to-end shifts into **chained jobs of 3–6 semantic stages each** using **Triggers → After another job**. Smaller jobs are easier to verify, recover faster, and cache cleanly.

---

## Recommended Free & Paid APIs by Role

OmniTask uses strictly protocol-neutral adapters (`Ollama`, `LM Studio`, `Local GGUF`, `Chat Completions`, `Messages`, `Generative Vision`, `Real-Time Live Stream (WebSocket)`, and `Custom REST Gateway`). Check each provider's current pricing and free-tier terms before heavy production use.

| Task Role | Best **Free / Local** Options | Best **Paid** Options (Highest Accuracy & Speed) | Protocol in OmniTask |
| --- | --- | --- | --- |
| **Live screen streaming** (1 FPS + voice coaching) | **Google AI Studio** free-tier bidirectional live WebSocket endpoint (subject to daily quota) | Paid-tier bidirectional live WebSocket vision/audio endpoint for low latency & high rate limits | `Cloud API — Real-Time Live Stream (WebSocket)` |
| **Reasoning, planning & skill authoring** (Playbooks, Watch & Learn, Python/Node scripts) | **Ollama** (`qwen3-vl`, `qwen2.5vl:7b`, or `gemma4:12b` on 16–32 GB RAM) · **LM Studio** · self-hosted **Qwen** server · free-tier **OpenRouter** / **Groq** models | Frontier **Messages Protocol** or **Chat Completions** reasoning/coding models (via direct API or **OpenRouter** / **DeepSeek**) | `Local Loopback (Ollama / LM Studio)` or `Chat Completions` / `Messages` |
| **Standard screen actions** (fast vision loop) | **Ollama** (`qwen2.5vl:7b` / `qwen3-vl`) · **Google AI Studio** free-tier vision model | Fast paid vision-capable **Generative Vision** or **Chat Completions** models (avoid tiny `<=4B` general models or code-only models for GUI clicking) | `Generative Vision`, `Chat Completions`, or `Ollama` |
| **Backup / quota failover** | **Local Loopback (Ollama)** running offline on `127.0.0.1:11434` (zero API limits!) | Low-cost pay-as-you-go vision endpoint via **OpenRouter** | `Local Loopback (Ollama)` or `Chat Completions` |

Need 100% offline, zero-cloud privacy? Follow **[docs/local.md](docs/local.md)**.

---

## Architecture

```mermaid
flowchart TD
  User["Human (Voice / Text / Watch & Learn)"] --> Studio["OmniTask Studio UI & Floating OmniBar"]
  Studio --> Brain["Executive Brain (Skill Compiler · Intent Compiler · Coaching · Researcher)"]
  Brain --> DB[("SQLite 4-Tier Memory\nPlaybooks · Rules · Runs · Knowledge · Custom Skills")]
  Scheduler["Workday Scheduler & Resource Arbiter\n(cron · interval · chain · folder · window · webhook)"] --> Runtime["Self-Healing Runtime\n(Standard Loop & 1 FPS Live Stream Loop)"]
  Brain --> Runtime
  Runtime --> Forge["Self-Built Skills Engine\n(%APPDATA%/OmniTask/skills · isolated .venv · shell: false)"]
  Runtime --> Router["Per-Task Model Router\n(Standard · Live · Reasoning · Backup Failover)"]
  Runtime --> Motor["OmniMotor HAL\n(DXGI Live Screen · UIA Controls · Pointer · Keyboard · Audio · Esc Kill Switch)"]
  Motor --> OS["Any Windows App, Browser, Office Suite, Terminal, or Folder"]
```

Read the full breakdown in **[docs/architecture.md](docs/architecture.md)**.

---

## Self-Built Skills: How Dynamic Execution Works

When OmniTask hits a task that would be slow or error-prone with mouse clicks alone — bulk PDF splitting and pairing, Excel/CSV reconciliation, image resizing, text extraction, log parsing — it follows a simple autonomous loop:

1. **Checks `skill_list`** to see if it already built a working script for this job.
2. **Consults your Reasoning model (`consult_reasoner`)** if a separate reasoning/coding profile is configured.
3. **Authors a script** (`python`, `node`, or `powershell`) via `skill_create_and_run` inside `%APPDATA%\OmniTask\skills\`.
4. **Installs missing Python packages** (e.g., `pypdf`, `openpyxl`, `pillow`) into its isolated `%APPDATA%\OmniTask\skills\.venv` via `skill_install_pkg` (strict package-name validation; never touches system Python).
5. **Executes safely** (`shell: false`, API keys stripped from env, bounded timeout, <kbd>Esc</kbd> kills the process tree).
6. **Self-heals on errors** using `stdout`/`stderr`, verifies outputs, and **saves verified scripts permanently** to SQLite + disk so future runs execute in milliseconds.

---

## Future Vision & Roadmap

The long-term goal of OmniTask is simple: **build an open-source digital workforce capable of handling any computer task a human can do — safely, privately, and collaboratively.** Highlights from **[ROADMAP.md](ROADMAP.md)**:

- **Human-level AI employees:** End-to-end role execution across full daily schedules with rich visual verification, multi-display mastery, and long-horizon planning.
- **Agent-to-Agent Network & Internet Collaboration:** Standardized encrypted protocol so multiple OmniTask agents on a **local office network (LAN)** or across the **public internet** can discover capabilities, ask peer agents for help, delegate subtasks, and share verified skills/knowledge (opt-in, signed, zero secret leakage).
- **Community Skill Exchange:** Import/export verified self-built skills alongside portable `.omnitask.json` job bundles.
- **Cross-platform parity:** Full native desktop drivers for **macOS** and **Linux (X11 / Wayland)**.
- **Self-evaluating reliability:** Automated regression benchmarks measuring task success rate, latency, and token/cost efficiency across models.

---

## FAQ

**Does OmniTask send my screen or API keys anywhere?**
API keys are encrypted via Windows `safeStorage` inside the main process and never sent to the renderer or child scripts. When running local models (`Ollama`, `LM Studio`, `Local GGUF`), zero screenshots or prompts leave your PC. In cloud Live Stream mode, frames (and optional mic audio) stream only to the endpoint you explicitly configured.

**How is OmniTask different from traditional RPA macros?**
Traditional macros replay brittle `x, y` pixel coordinates and break the moment a window moves, resizes, or shows a popup. OmniTask understands *semantic intent*, verifies visual transitions after every step, uses Windows UI Automation labels, recovers from popups, caches fast-path procedures safely, and writes real code when GUI clicking isn't the right tool.

**Will self-built scripts break my system Python or run dangerously without asking?**
No. Missing Python libraries install strictly inside `%APPDATA%\OmniTask\skills\.venv`. Every execution runs with `shell: false` and strips secret environment variables. In **Supervised** mode, OmniTask displays a confirmation dialog with a code preview before running any script or installing a package. In unattended **Autonomous** mode, script execution stays blocked unless you explicitly enable **Allow OS file, clipboard & script tools** on that job.

**Why does my cloud model say quota exceeded?**
Free-tier cloud APIs enforce tight daily/minute limits. Assign a local **Ollama** profile (or a secondary pay-as-you-go endpoint) to **Backup / quota failover** in Settings and turn on **Auto-switch to local backup on quota limit** so shifts finish without interruption.

---

## Build from Source

Requires Node.js `>=22.13.0` (Node 24 recommended) on Windows x64.

```powershell
git clone https://github.com/Dev-Anurag-Pillai/OmniTask.git
cd OmniTask
npm ci --ignore-scripts
npm test                # Unit & integration tests (48/48)
npm run typecheck:ui    # Strict TypeScript check
npm run build:ui        # Bundle React Studio UI to app/studio/
npm run check:brand     # Whole-repo brand hygiene check
npm run dist:win        # Build release/OmniTask-Setup-1.0.0.exe + SHA256SUMS.txt
npm run smoke           # Deep startup smoke test against packaged OmniTask.exe
```

## Contributing & Community

Contributions, bug reports, local model benchmarks, and documentation improvements are welcome! See **[CONTRIBUTING.md](CONTRIBUTING.md)** and **[SECURITY.md](SECURITY.md)**.

## License

Released under the **[MIT License](LICENSE)** — Copyright (c) 2026 OmniTask Contributors. Third-party open-source attributions are documented in **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)**.
