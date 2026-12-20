# Verifying and testing Plate editors

Read `node_modules/platejs/dist/docs/unit-testing.md` and `node_modules/platejs/dist/docs/browser.md` first.

## Test layers

1. **Headless model, transform, schema, and codec checks:** use `createEditor` with `initialValue` (and `@platejs/test` helpers) for transforms, normalization, Markdown/HTML/DOCX round-trips, and migrations.
2. **Real browser verification (mandatory for UI and DOM):** jsdom misses selection, caret, focus, IME, native paste, drag-and-drop, slash menus, and toolbars. Verify those in Playwright or a real browser.

## Checklist

1. Run typecheck (`npx tsc --noEmit` or `npx tsc -b`) and production build.
2. Run affected unit and browser tests; confirm typing works with zero console or page errors.
3. Report exact commands, exit statuses, and anything unverified locally.

## Pro and Business verification

- **Pro (`@plate-pro/playwright-suite`):** 16 copy-owned cross-browser Playwright suites via `npx shadcn@latest add @plate-pro/playwright-suite` (`https://beta.platejs.org/docs/pro/slices/playwright-suite`).
- **Business (`plate verify` CI):** fuzzing and security probes (34 available security checks across 4 packs; 6 `--suite` values: `editor`, `sync-security`, `ai-sandbox`, `records-security`, `browser-editor`, `browser-ime`) with zero customer PII:
  - CLI: `PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto` (`--list-suites`, `--format sarif`, `--baseline`, `--replay`).
  - GitHub Actions: `udecode/plate-verify-action@v1` with `PLATE_VERIFY_KEY` (`https://beta.platejs.org/docs/business`, `https://beta.platejs.org/pricing.md`).
