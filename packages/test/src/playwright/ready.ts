import { expect } from '@playwright/test';

import { READY_TIMEOUT_MS } from './constants';
import {
  hasSelectionHandle,
  waitForSelectionIfPresent,
} from './selection-handle';
import type { SurfaceTarget } from './surface';
import type { BrowserEditorHarness, EditorRoot, ReadyOptions } from './types';

const hasPendingPortals = async (root: EditorRoot) =>
  root
    .evaluate((element: HTMLElement) => {
      if (element.getAttribute('data-editor-portals-pending') === 'true') {
        return true;
      }
      const isPlateView =
        element.hasAttribute('data-editor-portals-ready') ||
        element.hasAttribute('data-editor-portals-pending');
      if (!isPlateView) {
        return false;
      }
      const pendingTables = element.querySelectorAll(
        '[data-widget-key][data-node-type="table"] > table[style*="display:contents"], [data-widget-key][data-node-type="table"] > table[style*="display: contents"]'
      );
      for (const table of pendingTables) {
        const portal = table.parentElement?.querySelector(
          ':scope > [data-widget-portal="true"]'
        );
        if (!portal || portal.childElementCount === 0) {
          return true;
        }
      }
      return false;
    })
    .catch(() => false);

export const waitForReady = async (
  editor: BrowserEditorHarness,
  surface: SurfaceTarget,
  {
    editor: editorState,
    placeholder,
    selector,
    text,
    selection,
    timeoutMs = READY_TIMEOUT_MS,
  }: ReadyOptions
) => {
  if (editorState === 'visible') {
    await expect(editor.root).toBeVisible({ timeout: timeoutMs });
    await expect
      .poll(() => hasSelectionHandle(editor.root), {
        message:
          'browser handle not installed: import browserHandle from platejs/testing and pass inspect={browserHandle} to EditorContent',
        timeout: timeoutMs,
      })
      .toBe(true);
    await expect
      .poll(() => hasPendingPortals(editor.root), {
        message: 'editor eager widget portals did not finish committing',
        timeout: timeoutMs,
      })
      .toBe(false);
  }

  if (placeholder) {
    await editor.assert.placeholderVisible(placeholder === 'visible');
  }

  if (selector) {
    await surface.locator(selector).first().waitFor({
      state: 'visible',
      timeout: timeoutMs,
    });
  }

  if (text) {
    if (text instanceof RegExp) {
      await expect(editor.root).toContainText(text, {
        timeout: timeoutMs,
      });
    } else {
      await editor.assert.text(text);
    }
  }

  if (selection === 'settled') {
    await waitForSelectionIfPresent(editor.root);
  } else if (selection) {
    await editor.assert.selection(selection);
  }
};
