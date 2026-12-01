---
'platejs': patch
---

- Simplify `MarkdownStream`: remove `MarkdownStreamDelta`, `revision`, `baseRevision`, `stableCount`, `done`, optional `slice?`, and `stream.snapshot`; narrow `MarkdownStreamSnapshot` to a discriminated union (`ok: true` with frozen `nodes` and warning diagnostics, `ok: false` with error-first diagnostics and no `nodes`); return `MarkdownSliceParseResult` directly from `stream.finish()`.
  - Migration: check `snapshot.ok` before reading `snapshot.nodes`, read `final.slice.content` from `stream.finish()` when `final.ok`, and reconcile live previews from frozen `===` object identity on committed blocks and table rows instead of `snapshot.delta` or `snapshot.revision`.
- Fix `MarkdownStream` inline-mode BOM/whitespace handling and surface `stream.finish()` parse errors in `createAIDraftSession`.
