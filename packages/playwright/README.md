# @platejs/playwright

Playwright browser test harness, selection and clipboard assertions, native event traces, and automatic failure-state capture for Plate editors.

For headless unit fixtures, hyperscript JSX, property generators (`createEditorArbitrary`), and the browser inspector (`browserHandle`), import directly from `platejs/test` (shipped inside `platejs`).

## Install

```bash
npm install -D @platejs/playwright@beta @playwright/test
```

## Quick start

Attach `browserHandle` from `platejs/test` in your test mount, then drive the editor in Playwright:

```ts
import {
  createBrowserEditorHarness,
  expect,
  getBrowserEditable,
  test,
} from '@platejs/playwright';

test('types and formats text', async ({ page }) => {
  await page.goto('/editor');
  const root = getBrowserEditable(page);
  const editor = createBrowserEditorHarness(page, 'editor', root);

  await editor.ready({ editor: 'visible' });
  await editor.focus();
  await editor.type('Hello Plate');
  await editor.assert.text('Hello Plate');
});
```
