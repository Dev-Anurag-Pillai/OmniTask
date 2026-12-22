# Step-by-Step Installation & Best Settings Guide

This guide walks you from download to running complex, reliable autonomous shifts in OmniTask.

---

## 1. Install OmniTask on Windows

1. Download **`OmniTask-Setup-1.0.0.exe`** from the [v1.0.0 Release](https://github.com/Dev-Anurag-Pillai/OmniTask/releases/tag/v1.0.0).
2. *(Recommended)* Verify its SHA-256 checksum in PowerShell:
   ```powershell
   Get-FileHash .\OmniTask-Setup-1.0.0.exe -Algorithm SHA256
   ```
   Expected: `f905b399575bd15d2051acf814751d4e3ddca889aba09c61eb8b46fa815da5a5`
3. Run the installer (per-user installation — no admin rights needed).
   - Because `v1.0.0` is an unsigned local build, Windows SmartScreen may show a warning. Click **More info → Run anyway** after verifying the hash.
4. Launch **OmniTask** from the Start Menu. On first launch, follow the brief Setup Guide modal.

---

## 2. Configure Per-Task Model Profiles

Open **Settings → Model profiles & task routing**. You can store multiple endpoints with separate encrypted API keys (stored in Windows `safeStorage`).

### Suggested Multi-Model Setup
1. Click **Add profile** and create profiles for the roles you want:
   - **Profile A — Live Streaming (`live_websocket`):** Choose `Cloud API — Real-Time Live Stream (WebSocket)`, enter your WSS endpoint, live model ID, and API key. Click **Test connection**, then **Save new profile**.
   - **Profile B — Reasoning & Coding (`chat_completions`, `messages`, or `ollama`):** Point to your strongest reasoning/coding model (cloud API, self-hosted Qwen server, or local Ollama/LM Studio). Click **Test connection**, then **Save new profile**.
   - **Profile C — Backup / Failover (`ollama`):** Point to `http://127.0.0.1:11434` with a local vision model (e.g., `qwen2.5vl:7b` or `qwen3-vl`). Works completely offline with zero API quota limits!
2. Under **Assign models by task**, map each role:
   - **Standard screen actions** → Fast vision model (or Profile C locally)
   - **Live screen streaming** → Profile A (`live_websocket`)
   - **Reasoning & skill authoring** → Profile B (used by Skill Compiler, Watch & Learn, research distillation, and `consult_reasoner`)
   - **Backup / quota failover** → Profile C (or leave on *Auto-detect local Ollama*)

---

## 3. Recommended Settings Checklist

| Section | Setting | Best Value | Notes |
| --- | --- | --- | --- |
| **Model profiles & task routing** | **Default execution mode** | `Standard` (or `Live Stream` if using WebSocket) | You can also toggle `Standard / Live Stream` per job in the top header. |
| **Cursor & typing** | **Preset** | `Natural` (learning/demos) · `Instant` (fastest unattended runs) | Adjust speed sliders anytime — changes apply live. |
| **Intelligence & research** | **Allow online research when unsure** | `ON` | Searches only when local SQLite memory lacks an answer; caches permanently. |
| **Intelligence & research** | **Replay verified shortcuts on repeated runs** | `ON` | Replays proven deterministic stages with **0 LLM calls**. |
| **Intelligence & research** | **Auto-switch to local backup on quota limit** | `ON` | Fails over automatically on quota exhaustion, HTTP `429`, or timeout. |
| **Self-built skills** | **Allow dynamic skill authoring** | `ON` | Lets OmniTask write, test, fix, and reuse Python/Node/PowerShell scripts inside `%APPDATA%\OmniTask\skills\`. |
| **Appearance** | **Launch in tray at login** | `ON` (for scheduled daily employees) | Starts quietly in the system tray so cron/folder/window triggers run automatically. |
| **Appearance** | **Minimize to taskbar during runs** | `ON` | Clears the screen for target apps and opens the compact floating **OmniBar**. |
| **Job details → Playbook** | **Allow OS file, clipboard & script tools** | `ON` for file/PDF/CSV/batch workflows (`OFF` by default) | Required for unattended **Autonomous** file utilities and self-built script execution. |
| **Job details → Playbook** | **Max steps per run** | `25` (simple) · `60–100` (complex multi-app shifts) | Prevents long workflows from halting early. |

---

## 4. Understanding All 4 Autonomy Modes

| Mode | Moves Mouse / Types? | Runs Self-Built Scripts? | Best For |
| --- | --- | --- | --- |
| **Dry-Run** | No | No | Reviewing and verifying playbook stage order safely before first execution. |
| **Guide** | No (draws highlights) | No | Interactive training — OmniTask highlights each target and waits for you to act. |
| **Supervised** | Yes | Yes — **asks approval with code preview first** | Testing new workflows, approving newly written Python/Node scripts, and sensitive tasks. |
| **Autonomous** | Yes | Only if **Allow OS file, clipboard & script tools** is `ON` for that job | Unattended scheduled daily shifts. Always press <kbd>Esc</kbd> to stop immediately. |

---

## 5. Free vs. Paid API Guide by Role

> Provider free tiers, model availability, and pricing change frequently — always check the provider's official page before high-volume usage.

| Role | Best Free / Local Option | Best Paid Option | Notes |
| --- | --- | --- | --- |
| **Live screen streaming** | Google AI Studio free-tier live WebSocket endpoint (tight RPM/RPD caps) | Paid live bidirectional WebSocket vision/audio endpoint | Lowest latency + real-time 16 kHz PCM voice coaching. |
| **Reasoning & skill authoring** | Local **Ollama** (`qwen3-vl`, `gemma4:12b`), **LM Studio**, self-hosted **Qwen**, or free-tier **OpenRouter** / **Groq** models | Frontier **Messages Protocol**, **DeepSeek**, or **OpenRouter** reasoning/coding models | Bigger models write cleaner Python/Node/PowerShell scripts and fewer buggy stages. |
| **Standard screen actions** | Local **Ollama** (`qwen2.5vl:7b` / `qwen3-vl`) or free-tier **Google AI Studio** vision | Fast paid vision-capable **Generative Vision** or **Chat Completions** model | Always pick a vision-language model (not code-only or tiny `<=4B` general models). |
| **Backup / failover** | Local **Ollama** (`127.0.0.1:11434`) | Cheap pay-as-you-go vision endpoint via **OpenRouter** | Guarantees zero quota stalls during critical shifts. |

---

## 6. How to Train Complex Workflows Well

1. **Describe outcomes in plain words:** You don't need to teach *"click Start button"* or hardcode `C:\Users\You\Desktop`. OmniTask already knows Windows, File Explorer, browsers, Office apps, and your real user folders (including OneDrive redirection).
2. **Chain smaller jobs (3–6 stages each):** Break huge daily processes into clear jobs connected via **Job details → Triggers → After another job**.
3. **Coach every obstacle once:** Press <kbd>Esc</kbd> mid-run (or click **History → Coach** on any logged Incident) to teach a permanent **`WHEN → DO`** rule that applies to every future run.
4. **Let OmniTask write scripts for binary/bulk jobs:** For tasks like splitting/merging PDFs, reconciling spreadsheets, or bulk renaming, turn on **Allow OS file, clipboard & script tools**, run in **Supervised** mode once to approve its generated script, and let future runs reuse it automatically.

---

## 7. Troubleshooting

- **Updating from an older installer:** Quit OmniTask from the Windows system tray first before running the new `.exe`.
- **Slow local model or crashes on 16 GB RAM:** Choose a `7B–12B` quantized vision model (`qwen2.5vl:7b`). OmniTask caps Ollama `num_ctx` at `8192` automatically to prevent runaway KV cache memory usage.
- **Check runtime logs:** Diagnostics and crash logs are written to `%APPDATA%\OmniTask\omnitask.log` (never contains decrypted API keys).
- **Live database location:** `%APPDATA%\OmniTask\omnitask.db`. Self-built scripts live in `%APPDATA%\OmniTask\skills\`.
