# Contributing to OmniTask

Thank you for helping build OmniTask — an open-source, domain-agnostic autonomous desktop AI workforce platform.

## Architecture Principles

1. **Zero hardcoded domains.** Keep all compilers, memory schemas, schedulers, and execution loops completely generalized across arbitrary desktop software and workflows.
2. **Respect the Motor boundary.** Modules under `src/omnitask/{brain,recorder,scheduler,runtime}/` must communicate with OS input, screen capture, audio, safety, and model endpoints exclusively through `src/omnitask/motor/index.js`.
3. **Brand hygiene.** Keep UI strings, docs, and installer metadata exclusively under the **OmniTask** brand with protocol-neutral model provider labels. Run `npm run check:brand` before submitting changes.
4. **Safety first.** Preserve `sandbox: true`, `contextIsolation: true`, strict CSP, encrypted credential storage, the always-armed `Esc` kill switch, and `shell: false` for any optional OS utility execution.

## Local Workflow

```bash
npm ci --ignore-scripts
npm test
npm run typecheck:ui
npm run build:ui
npm run check:brand
```

## Pull Request Checklist

- Include focused `node:test` coverage for new behavior or bug fixes using mocked drivers/LLMs.
- Never commit API keys, personal screenshots, SQLite databases, or recordings.
- Confirm `npm run check:brand`, `npm test`, `npm run typecheck:ui`, and `npm run build:ui` all pass locally.
- Run `npm run dist:win` and `npm run smoke` for Electron main-process, preload, or packaging changes.

## License

By contributing, you agree that your contributions are licensed under the MIT License in [LICENSE](LICENSE).
