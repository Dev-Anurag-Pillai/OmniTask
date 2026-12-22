## Summary

Describe the change and why it improves OmniTask.

## Checklist

- [ ] No hardcoded domain-specific task logic or schemas
- [ ] Respects `src/omnitask/motor/` hardware-abstraction boundary
- [ ] Preserves `sandbox: true`, `contextIsolation: true`, strict CSP, `shell: false`, and `Esc` kill switch
- [ ] `npm test` passes
- [ ] `npm run typecheck:ui && npm run build:ui` passes
- [ ] `npm run check:brand` passes (0 violations)
- [ ] No API keys, local databases, or personal screenshots committed
