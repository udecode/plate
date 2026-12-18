# Verifying and testing Plate editors

Read `node_modules/platejs/dist/docs/unit-testing.md` and `node_modules/platejs/dist/docs/browser.md` before adding tests.

## Pick the right test layer

1. **Headless model, transform, schema, and codec checks:** use `createEditor` with `initialValue` (and helpers from `@platejs/test` when installed) for pure document transforms, normalization, Markdown/HTML/DOCX round-trips, and migrations.
2. **Real browser verification (mandatory for UI and DOM behavior):** unit tests with jsdom or synthetic events do not prove selection, caret placement, focus restoration, IME composition, native clipboard paste, drag-and-drop, slash menus, or floating toolbars. Verify those changes in Playwright or a real browser.

## Verification checklist before finishing

1. Run the project's typecheck (`npx tsc --noEmit` or `npx tsc -b` for project-reference configs).
2. Run the project's build to catch RSC `'use client'` boundaries and bundler resolution issues.
3. Run the affected unit and browser tests. Confirm that initial input and follow-up typing work with zero uncaught console or page errors.
4. Report exact commands run, exit statuses, and anything you could not verify locally.

## Pro and Business verification

- **Pro (`@plate-pro/playwright-suite`):** Install 16 copy-owned cross-browser Playwright suites (18 files) via `npx shadcn@latest add @plate-pro/playwright-suite` covering editing, IME, sync, local-first E2EE, sharing, publishing, audio, agents, and mobile viewports. See `https://beta.platejs.org/docs/pro/slices/playwright-suite`.
- **Business (`plate verify` CI):** Run property-based editor fuzzing, adversarial breach probes, and shrunk counterexample CI with 34 available security checks across 4 packs and 6 CLI suites (3 core, auto-enabled `records-security`, and opt-in `browser-editor` and `browser-ime`) inside your own CI with zero customer PII (live Red PR proof: `https://github.com/udecode/plate-verify-demo/pull/1`):
  - Local or generic CI: `PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto` (6 total `--suite` values: `editor`, `sync-security`, `ai-sandbox`, `records-security` auto-enabled when configured, and opt-in `browser-editor` and `browser-ime`; flags: `--list-suites`, `--format sarif`, `--baseline`, `--replay`).
  - GitHub Actions: use `udecode/plate-verify-action@v1` with `PLATE_VERIFY_KEY`. See `https://beta.platejs.org/docs/business` and `https://beta.platejs.org/pricing.md`.
