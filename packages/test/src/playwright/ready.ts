import { expect } from '@playwright/test';

import {
  BROWSER_HANDLE_KEY,
  FAST_POLL_INTERVALS,
  READY_TIMEOUT_MS,
} from './constants';
import { waitForSelectionIfPresent } from './selection-handle';
import type { SurfaceTarget } from './surface';
import type { BrowserEditorHarness, EditorRoot, ReadyOptions } from './types';

type ReadyState = 'missing-handle' | 'pending-portals' | 'ready';

const readEditorReadyState = async (root: EditorRoot): Promise<ReadyState> =>
  root
    .evaluate(
      (element: HTMLElement, { key }: { key: string }): ReadyState => {
        if (!(element as Record<string, any>)[key]?.selectRange) {
          return 'missing-handle';
        }
        if (element.getAttribute('data-editor-portals-pending') === 'true') {
          return 'pending-portals';
        }
        const isPlateView =
          element.hasAttribute('data-editor-portals-ready') ||
          element.hasAttribute('data-editor-portals-pending');
        if (!isPlateView) {
          return 'ready';
        }
        const pendingTables = element.querySelectorAll(
          '[data-widget-key][data-node-type="table"] > table[style*="display:contents"], [data-widget-key][data-node-type="table"] > table[style*="display: contents"]'
        );
        for (const table of pendingTables) {
          const portal = table.parentElement?.querySelector(
            ':scope > [data-widget-portal="true"]'
          );
          if (!portal || portal.childElementCount === 0) {
            return 'pending-portals';
          }
        }
        return 'ready';
      },
      { key: BROWSER_HANDLE_KEY }
    )
    .catch((): ReadyState => 'missing-handle');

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
    let lastState: ReadyState = await readEditorReadyState(editor.root);
    if (lastState !== 'ready') {
      await expect
        .poll(
          async () => {
            lastState = await readEditorReadyState(editor.root);
            return lastState;
          },
          {
            intervals: FAST_POLL_INTERVALS,
            message:
              'editor did not finish installing browserHandle or committing eager widget portals',
            timeout: timeoutMs,
          }
        )
        .toBe('ready');
    }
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
