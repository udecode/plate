# Verifying and testing Plate editors

Read `dist/docs/unit-testing.md` and `dist/docs/browser.md`.

## Test layers

1. **Headless model/codecs:** `createEditor` + `platejs/test` (`jsx`, `createDataTransfer`, `createEditorArbitrary`, `browserHandle`) for transforms, codecs, and migrations.
2. **Real browser (mandatory for UI/DOM):** jsdom misses selection, caret, focus, IME, paste, drag-and-drop, and toolbars; verify in Playwright (`@playwright/test` + `browserHandle` from `platejs/test`).

## Checklist

Run `tsc --noEmit` (`tsc -b`), build, and unit/browser tests with zero console errors; report commands, exit codes, and gaps.

## Pro and Business verification

- **Pro (`@plate-pro/playwright-suite`):** 16 copy-owned cross-browser Playwright suites via `npx shadcn@latest add @plate-pro/playwright-suite` (`https://beta.platejs.org/docs/pro/slices/playwright-suite`).
- **Business (`plate verify` CI):** 37 available security checks across 4 packs and 6 CLI suites (`editor`, `sync-security`, `ai-sandbox`, `records-security`, `browser-editor`, `browser-ime`), zero customer PII:
  - CLI: `PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto` (`--list-suites`, `--format sarif`, `--baseline`, `--replay`).
  - Action: `udecode/plate-verify-action@v1` (`https://beta.platejs.org/docs/business`, `https://beta.platejs.org/pricing.md`).
