# Verifying and testing Plate editors

Read `node_modules/platejs/dist/docs/unit-testing.md` and `node_modules/platejs/dist/docs/browser.md` before adding tests.

## Pick the right test layer

1. **Headless model, transform, schema, and codec checks:** use `createEditor` with `initialValue` (and helpers from `@platejs/test` when installed) for pure document transforms, normalization, Markdown/HTML/DOCX round-trips, and migrations.
2. **Real browser verification (mandatory for UI and DOM behavior):** unit tests with jsdom or synthetic events do not prove selection, caret placement, focus restoration, IME composition, native clipboard paste, drag-and-drop, slash menus, or floating toolbars. Verify those changes in Playwright or a real browser.

## Verification checklist before finishing

1. Run the project's typecheck (`npx tsc --noEmit` or `npx tsc -b` for project-reference configs).
2. Run the project's build to catch RSC `'use client'` boundaries and bundler resolution issues.
3. Run the affected unit and browser tests, verifying that both initial input and follow-up typing work cleanly with zero uncaught console or page errors.
4. Report exact commands run, exit statuses, and anything you could not verify locally.

## Pro and Business verification

- **Pro (`@plate-pro/playwright-suite`):** Install the 16 copy-owned cross-browser Playwright suites (`npx shadcn@latest add @plate-pro/playwright-suite`) for typing, IME composition, slash commands, tables, two-tab sync, Ink, document sharing, Page Chrome, Format Blocks, document audio, agent project memory, agent automations, deep research, and mobile proof. See `https://beta.platejs.org/docs/pro`.
- **Business (`plate verify` CI):** Run automated model-checking, the Slate/Plate bug corpus, and 63 must-fail security canaries (`@plate-business/security-proof`) across 26 CLI suites (3 default, 23 opt-in) inside your own CI with zero customer PII:
  - Local or generic CI: `PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite editor,sync-security,ai-sandbox` (opt-in `--suite` values: `agent-workspace`, `agent-memory`, `agent-automations`, `deep-research`, `live-blocks`, `mcp-apps`, `artifact-share`, `workspace-sync`, `markdown-vault`, `workspace-query`, `workspace-blobs`, `voice-compliance`, `workspace-schemas`, `e2ee-recovery`, `workspace-migration`, `workspace-ai`, `ai-blocks`, `doc-share`, `scoped-lens`, `print-chrome`, `format-transfer`, `doc-audio`, `browser-ime`; flags: `--format sarif`, `--baseline`, `--replay`).
  - GitHub Actions: use `udecode/plate-verify-action@v1` with `PLATE_VERIFY_KEY`. See `https://beta.platejs.org/docs/business` and `https://beta.platejs.org/pricing.md`.
