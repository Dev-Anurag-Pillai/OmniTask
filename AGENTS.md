# OmniTask Agent Guide

OmniTask is an autonomous, trainable desktop AI workforce platform built on Electron, Node.js, and React/TypeScript.

## Architecture
- `src/omnitask/motor/` — `OmniMotor` hardware-abstraction layer wrapping desktop capture, UI automation metadata, virtual cursor & drag, keyboard chords, Win32 window enumeration/launch, local speech recognition, protocol-agnostic LLM routing, and the always-armed `Esc` kill switch.
- `src/omnitask/brain/` — SQLite persistence, 4-tier employee memory (Working Memory, Living Playbooks, Permanent `WHEN -> DO` Rules, Episodic Run/Incident Log), conversational Skill Compiler, Coaching engine, and `.omnitask.json`/Markdown portability.
- `src/omnitask/recorder/` — Multimodal "Watch & Learn" event capture hook (password-aware) and Semantic Intent Compiler.
- `src/omnitask/scheduler/` — Persistent triggers (`once`, `cron`, `interval`, `chain`, `folder`, `window`, loopback `webhook`), priority-aware single-seat Resource Arbiter, and retry/watchdog coordinator.
- `src/omnitask/runtime/` — Self-healing `Observe -> Think -> Act -> Verify` execution loop with 4 autonomy levels (`guide`, `dry_run`, `supervised`, `autonomous`) and optional per-job OS utilities (`allow_os_utilities`, default `false`).
- `src/omnitask/main/` — Electron main process lifecycle, system tray, narrow validated `omnitask:*` IPC surface, and sandboxed preload bridges.
- `src/omnitask/ui/` — React + TypeScript + Vite Studio & compact OmniBar UI, compiled to `app/studio/`.
- `app/` — Low-level MIT desktop control runtime primitives wrapped strictly behind `src/omnitask/motor/`.

## Hard Guardrails
- **Brand hygiene:** Use exclusively **OmniTask** and protocol-neutral provider labels everywhere in code, UI, installer, and docs. Keep upstream MIT attribution strictly inside `THIRD_PARTY_NOTICES.md`.
- **Generalization:** Zero hardcoded task types or domain-specific schemas.
- **Safety:** Always keep `sandbox: true`, `contextIsolation: true`, strict CSP, and the global `Esc` kill switch armed during active runs, recordings, and scheduled shifts. Never pass screen or model text to a shell. `allow_os_utilities` defaults to `false` per job and `execFile` always uses `shell: false`.
- **No silent failures:** Every failure triggers bounded self-recovery, the job's user-taught error policy, or a structured Incident for human coaching.
- **Offline first:** Keep local loopback inference (Ollama, LM Studio, local GGUF servers) and local speech/dictation fallback working without paid cloud APIs.

## Verification Commands
- Unit & integration tests: `npm test`
- UI typecheck & build: `npm run build:ui`
- Brand hygiene check: `npm run check:brand`
- Unpacked/installer build (Windows): `npm run dist:win`
- Smoke check packaged app: `node scripts/smoke-omnitask.js`
