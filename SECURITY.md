# Security Policy

OmniTask controls real desktop input, captures screen state, and stores credentials locally. Security invariants are enforced at every layer:

- **Renderer Isolation:** All Electron windows enforce `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict Content Security Policy, blocked navigation, and denied popups.
- **Credential Protection:** API keys are encrypted via OS `safeStorage` inside the main process and are never returned in plaintext to the renderer or logged.
- **No Shell Interpolation:** Screen text, UI labels, and model outputs are never passed into a shell. Optional per-job fast-path OS utilities default to `false` (`allowOsUtilities: false`) and invoke `execFile` strictly with `shell: false`.
- **Kill Switch & Confirmation:** The global `Esc` emergency stop stays armed during active runs, recordings, and scheduled shifts. Supervised mode pauses for explicit user approval on high-risk actions.
- **Local-First Boundaries:** Local loopback inference endpoints reject non-loopback hosts and block cloud proxy model names.

## Reporting a Vulnerability

Please open a private security advisory in your fork or repository rather than posting sensitive exploit details, API keys, or personal screenshots publicly.
