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
