# OmniTask

**Autonomous Trainable AI Workforce Platform** — a Windows-first, cross-platform-capable open-source desktop application that learns *any* computer task from natural conversation or live screen demonstration, schedules autonomous shifts without collisions, retains persistent 4-tier employee memory, executes multi-app workflows end to end, verifies every result visually, and continuously improves through coaching.

---

## Core Architecture

OmniTask separates cognitive autonomy from low-level OS control across two clean layers:

1. **OmniTask Executive Brain (`src/omnitask/brain/`, `src/omnitask/recorder/`, `src/omnitask/scheduler/`, `src/omnitask/runtime/`)**
   - **Conversational Skill Compiler:** Turns natural language teaching (voice or text) into a completely domain-agnostic **Living Skill Playbook** with semantic stages, verification conditions, and error policies.
   - **Multimodal "Watch & Learn" Recorder:** Synchronizes clicks, typing bursts (password-safe), window switches, UI metadata, screen captures, and voice narration to synthesize **semantic intent** — never brittle raw coordinate macros.
   - **4-Tier Persistent Memory (`SQLite`):**
     1. *Working Memory* scratchpad (`memory_set`, `memory_get`, `memory_append`, `memory_delete`) across steps, tabs, and apps.
     2. *Procedural Memory* (Living Playbooks).
     3. *Permanent Rules* (`WHEN <situation> -> DO <behavior>`) learned via live interrupts and post-run coaching.
     4. *Episodic Run History & Incident Log* with screenshots and step timelines.
   - **Workday Scheduler & Resource Arbiter:** Priority-aware single-seat execution queue supporting `once`, `cron`, `interval`, `chain`, `folder`, `window`, and loopback `webhook` triggers with max-runtime watchdogs, retries, and a master pause toggle.
   - **Self-Healing Runtime:** `Observe -> Think -> Act -> Verify` loop with bounded visual recovery and four per-job autonomy modes: **Guide**, **Dry-Run**, **Supervised**, and **Full Autonomous**.

2. **OmniTask Motor Core (`src/omnitask/motor/`)**
   - Clean `OmniMotor` hardware-abstraction interface covering screen capture, UI element inspection, virtual cursor/drag/scroll, keyboard chords, Win32 window enumeration and safe launching, local speech recognition with built-in microphone dictation fallback, protocol-agnostic model routing, and an always-armed global `Esc` kill switch.

---

## Model-Agnostic & Offline-First

Configure any local or cloud inference endpoint inside **Settings**:

- **Local Loopback (Ollama)** (`http://127.0.0.1:11434`) — cloud proxy models blocked
- **Local Loopback (LM Studio)** (`http://127.0.0.1:1234/v1`)
- **Local Vision Server (GGUF)** (`http://127.0.0.1:8080/v1`)
- **Cloud API — Chat Completions Protocol** (HTTPS + Bearer key)
- **Cloud API — Messages Protocol** (HTTPS + API key header)
- **Cloud API — Generative Vision Protocol** (HTTPS + API key header)
- **Custom REST Gateway**

Credentials are encrypted at rest via the OS credential store and never leave the main process.

---

## Safety Guardrails

- **Always-armed `Esc` emergency kill switch** across runs, recordings, and scheduled shifts.
- **Process isolation:** `sandbox: true`, `contextIsolation: true`, strict Content Security Policy, and narrow validated `omnitask:*` IPC channels.
- **Fast-path OS utilities** (`clipboard`, `fs`, `execFile` with `shell: false`) are **disabled by default per job** (`allowOsUtilities: false`) and require explicit approval in Supervised mode. No screen or model text is ever passed to a shell.
- **No silent failures:** Every obstacle triggers bounded self-recovery, the job's taught error policy, or a structured Incident logged for coaching.

---

## Development & Build

Requires Node.js `>=22.13.0` (Node 24 recommended).

```bash
npm ci --ignore-scripts
npm test                # Run core unit & integration suites
npm run typecheck:ui    # Strict TypeScript check for Studio UI & OmniBar
npm run build:ui        # Bundle Studio UI to app/studio/
npm run check:brand     # Automated brand-hygiene audit
npm run dist:win        # Build release/OmniTask-Setup-1.0.0.exe + SHA256SUMS.txt
npm run smoke           # Smoke-test packaged OmniTask executable
```

---

## Exporting & Sharing Jobs

Any trained job can be exported and imported as a portable `.omnitask.json` bundle (or readable Markdown playbook). Imported jobs default `allowOsUtilities` to `false` and imported schedules start disabled until explicitly activated.

## License

Released under the [MIT License](LICENSE). Third-party open-source attributions are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
