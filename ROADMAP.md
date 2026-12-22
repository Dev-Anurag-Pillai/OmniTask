# OmniTask Roadmap

OmniTask is building an open-source, community-driven **autonomous AI workforce platform** — moving far beyond short single-action desktop assistants toward full digital employees that learn, adapt, build their own tools, remember experience, and collaborate safely.

---

## Shipped (`v1.0.0`)

- Domain-agnostic **Conversational Skill Compiler** + **Living Skill Playbooks**
- Multimodal **Watch & Learn** recorder & semantic intent compiler (password-safe, voice narration)
- **4-tier persistent SQLite memory** (Working Memory, Playbooks, Permanent `WHEN → DO` Rules, Episodic Runs & Incidents)
- **DXGI Live Screen Capture** + **1 FPS Change-Gated WebSocket Live Stream Engine** with 16 kHz PCM live voice coaching
- **Autonomous Self-Built Skills Engine** (Python / Node.js / PowerShell in `%APPDATA%\OmniTask\skills\` with isolated `.venv`, `shell: false`, code-preview approval, and automatic reuse)
- **Per-Task Model Profiles & Role Routing** (`Standard`, `Live`, `Reasoning & Skill Authoring`, `Backup / Quota Failover`)
- **Cache-First Online Research** (local memory first, keyless HTTPS JSON APIs, permanent caching)
- **Verified Fast-Path Procedure Replay** (0 LLM calls on proven repeated stages)
- **Workday Scheduler & Resource Arbiter** (`once`, `cron`, `interval`, `chain`, `folder`, `window`, `webhook`)
- **4 Autonomy Levels** (`Dry-Run`, `Guide`, `Supervised`, `Autonomous`) + global `Esc` kill switch

---

## Near-Term (`v1.1` – `v1.2`)

- **Code-signed Windows releases & auto-updater** (eliminates SmartScreen warnings on first launch)
- **In-app visual Skill Editor & Test Runner** (inspect, edit, dry-test, and export self-built Python/Node/PowerShell scripts directly inside Studio)
- **Expanded Model Routing presets** (one-click starter templates for popular local & cloud endpoints, plus per-job role overrides)
- **Richer verification hooks** (structured file-existence, row-count, checksum, and OCR diff assertions per playbook stage)
- **Live voice-to-skill coaching** (pause mid-run, speak a correction, compile into a permanent rule, and resume seamlessly)

---

## Mid-Term (`v2.0` — Human-Level AI Employee)

- **Long-horizon task orchestration:** Coordinate multi-hour shifts spanning dozens of apps, browser tabs, remote desktop sessions, and background scripts with automatic checkpoint/resume across restarts.
- **Role-level memory & self-evaluation:** Track per-job success rates, latency, failure patterns, and cost/token budgets — automatically proposing playbook improvements after repeated incidents.
- **Unified Workspace Awareness:** Cross-application context graph connecting emails, documents, spreadsheets, folders, and browser tabs cleanly without leaking sensitive credentials.
- **Cross-Platform Desktop Drivers:** Full native capture, UI accessibility inspection, virtual cursor, and input drivers for **macOS** and **Linux (X11 / Wayland)**.

---

## Long-Term Vision (Sky Is the Limit)

- **Agent-to-Agent Communication Protocol (LAN & Public Internet):**
  - Opt-in, end-to-end encrypted **Agent-to-Agent (A2A) federation** allowing OmniTask instances on the **same local network** (e.g., an office team of AI employees) or across the **public internet** to:
    - Discover specialized peer agents and their verified capabilities
    - Exchange concise solutions, troubleshooting tips, and researched knowledge
    - Delegate sub-tasks across specialized agents (e.g., Research Agent → Data Processing Agent → Reporting Agent)
    - Learn collectively from solved incidents without exposing private files, credentials, or raw screens
- **Community Skill & Playbook Exchange:** Signed, sandbox-tested open-source catalog of portable `.omnitask.json` workflows and verified self-built skills (`allowOsUtilities` always reset on import).
- **Zero-Touch Team Operations:** Run fleets of specialized AI employees with centralized audit logs, policy approvals, spend caps, and human-in-the-loop escalation queues.

Want to help shape any of these milestones? Open a discussion or pull request — see [CONTRIBUTING.md](CONTRIBUTING.md).
