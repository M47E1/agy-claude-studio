# AGENTS.md — Claude Studio (`agy-claude-studio`)

Run `npm run lint && npm test` before opening or updating a PR (and `npm run build:installer` on Windows when touching `.cs` files). Mechanical invariants (Node `>=22`, zero npm deps, CSS `:has()`/scrollbar hygiene, C# 5 syntax, config/example/all-off parity, credential isolation, `i18n-compat.json`, upstream `CHANGELOG.md` freeze, Windows temp-dir `realpathSync.native`, and `pr-guard.yml` branch/title checks) are enforced automatically.

## Judgment Calls (Not Caught by Automated Checks)

- **License provenance**: Never copy closed-source, unlicensed, or GPL/AGPL code; when reusing permissive (MIT/BSD/ISC) code, retain original copyright/license notices and attribute the source.
- **Live E2E & teardown**: Mocked-DOM tests alone are insufficient for runtime JS, CSS, CDP, or Sidecar changes—verify in a live Antigravity window, including toggling off and disabling/removing the plugin to confirm clean restoration.
- **`:has()` benchmark hygiene**: Cold-restart Antigravity before benchmarking `:has()` CSS A/B performance in a window that loaded broad `:has()` rules (Blink's `AncestorsOrSiblingsAffectedByHas` DOM flags stay sticky until restart).
- **Host React DOM ownership**: Never move or reparent Antigravity's React-managed DOM nodes; extend host surfaces via `data-ag-cs-*` attributes and `--ag-cs-*` CSS variables.
- **Studio UI craft & copy**: Keep the narrow (`~220px`) Studio sidecar flat in Claude aesthetics (`1px` hairline dividers, generous whitespace, theme-adaptive glass pill toasts; avoid nested bordered cards, heavy dark full-width toasts, or metadata-truncating native `<select>` dropdowns). Keep UI copy, READMEs, and release notes calm and factual without hype or emoji-cluttered headings.
