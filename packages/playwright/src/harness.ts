import { expect, type Locator, type Page } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import { withExclusiveClipboardAccess } from './clipboard';
import { BROWSER_HANDLE_KEY } from './constants';
import {
  getBrowserEditable,
  locateBrowserBlock,
  locateBrowserText,
} from './dom-locators';
import {
  clickLocatorFast,
  clickTextOffset,
  clickTextPathRange,
  collapseDOMAtTextPath,
  waitForPendingNativeTextInputRepair,
} from './dom-text-actions';
import { createEditorGet, snapshotEditor } from './editor-reads';
import { evaluateHarnessHandle } from './handle';
import { createEditorAssertions } from './harness-assertions';
import {
  createEditorHarnessClipboard,
  createEditorHarnessIme,
  readProjectClipboardTransport,
} from './harness-input';
import { createEditorHarnessSelection } from './harness-selection';
import {
  dispatchSyntheticKey,
  isClipboardShortcut,
  parsePlainSyntheticKey,
  parseSyntheticShortcut,
} from './keyboard';
import { waitForTextPathMaterialized } from './materialization';
import { waitForReady } from './ready';
import {
  hasDOMSelectionInRoot,
  readRootInteractionState,
  type RootInteractionState,
} from './root-focus';
import {
  focusWithHandle,
  waitForHandleFocus,
  waitForSelectionHandle,
  waitForSelectionRange,
} from './selection-handle';
import { waitForSelectionSync } from './selection-snapshots';
import type { SurfaceTarget } from './surface';
import type {
  BrowserEditorHarness,
  EditorSurfaceOptions,
  ReadyOptions,
} from './types';

export const createEditorHarness = (
  page: Page,
  name: string,
  surface: SurfaceTarget,
  surfaceOptions: EditorSurfaceOptions = {},
  explicitRoot?: Locator
): BrowserEditorHarness => {
  const root = explicitRoot ?? getBrowserEditable(surface, surfaceOptions);
  const clipboardTransport = readProjectClipboardTransport();
  const get = createEditorGet(root);
  const readHandleSelection = () =>
    root.evaluate(
      (element: HTMLElement, { key }: { key: string }) => {
        const handle = (element as Record<string, any>)[key];
        return handle?.getSelection ? handle.getSelection() : null;
      },
      { key: BROWSER_HANDLE_KEY }
    );
  const focusAndReadState = async (): Promise<RootInteractionState | null> => {
    const fastFocus = await evaluateBrowserOp(root, { op: 'focus' }).catch(
      () => null
    );

    if (fastFocus?.done) {
      return fastFocus.interactionState;
    }

    const selectionBeforeFocus = fastFocus
      ? fastFocus.selectionBeforeFocus
      : await readHandleSelection();
    const focusedWithHandle =
      fastFocus?.focused ||
      ((await waitForSelectionHandle(root)) && (await focusWithHandle(root)));

    if (focusedWithHandle) {
      const handleFocusSucceeded = await waitForHandleFocus(root).then(
        () => true,
        () => false
      );

      if (handleFocusSucceeded) {
        if (await hasDOMSelectionInRoot(root)) {
          await waitForSelectionSync(root);
        }

        return null;
      }
    }

    await root.evaluate((element: HTMLElement) => {
      element.focus({ preventScroll: true });
    });
    await root.page().waitForTimeout(50);
    const selection = (await readHandleSelection()) ?? selectionBeforeFocus;

    if (selection) {
      await harness.selection.select(selection);
      return null;
    }

    await waitForSelectionRange(root);
    return null;
  };
  const harness: BrowserEditorHarness = {
    name,
    page,
    root,
    rootAt: (selector: string) =>
      createEditorHarness(
        page,
        name,
        surface,
        surfaceOptions,
        surface.locator(selector).first()
      ),
    get,
    selection: createEditorHarnessSelection({
      getHarness: () => harness,
      page,
      root,
    }),
    dom: {
      clickTextOffset: async ({
        clickCount,
        offset,
        path,
        waitForSelectionSync: innerWaitForSelectionSync,
      }) => {
        await clickTextOffset(root, path, offset, {
          clickCount,
          waitForSelectionSync: innerWaitForSelectionSync,
        });
      },
      clickTextRange: async (options) => {
        await clickTextPathRange(root, options);
      },
      collapseAtTextPath: async (point, options) => {
        await collapseDOMAtTextPath(root, point, options);
      },
      waitForPendingNativeTextInputRepair: async (options) => {
        await waitForPendingNativeTextInputRepair(root, options);
      },
      waitForTextPath: async (path, options) => {
        await waitForTextPathMaterialized(root, path, options);
      },
    },
    locator: {
      block: (path: number[]) => locateBrowserBlock(root, path),
      text: (path: number[]) => locateBrowserText(root, path),
    },
    ready: async (options: ReadyOptions) => {
      await waitForReady(harness, surface, options);
    },
    snapshot: async () => snapshotEditor(root),
    focus: async () => {
      await focusAndReadState();
    },
    click: async () => {
      await clickLocatorFast(root);

      const state = await evaluateBrowserOp(root, {
        op: 'clickSyncState',
      }).catch(() => null);

      if (!state) {
        await harness.focus();
        return;
      }

      if (!state.hasUsableKeyboardFocus) {
        await harness.focus();
        return;
      }

      if (state.hasDOMSelection && !state.synced) {
        await waitForSelectionSync(root).catch(async () => {
          await harness.focus();
        });
      }
    },
    type: async (text: string) => {
      const ensured = await evaluateBrowserOp(root, {
        op: 'ensureInteractionState',
      }).catch(() => null);
      const ready = ensured?.done
        ? true
        : ensured && 'hasDOMSelection' in (ensured as Record<string, unknown>)
          ? Boolean(
              (ensured as unknown as RootInteractionState).hasDOMSelection &&
              (ensured as unknown as RootInteractionState)
                .hasUsableKeyboardFocus
            )
          : false;

      if (!ready) {
        await harness.focus();
      }
      await page.keyboard.type(text);
    },
    press: async (key: string) => {
      const syntheticShortcut = parseSyntheticShortcut(key, process.platform);
      const ensured = await evaluateBrowserOp(root, {
        ...(syntheticShortcut ? { eventInit: syntheticShortcut } : {}),
        op: 'ensureInteractionState',
      }).catch(() => null);
      if (ensured?.dispatched) {
        return;
      }
      let state: RootInteractionState;

      if (ensured?.done && ensured.interactionState) {
        state = ensured.interactionState;
      } else if (
        ensured &&
        'hasDOMSelection' in (ensured as Record<string, unknown>)
      ) {
        state = ensured as unknown as RootInteractionState;
        if (!state.hasDOMSelection || !state.hasUsableKeyboardFocus) {
          state =
            (await focusAndReadState()) ??
            (await readRootInteractionState(root));
        }
      } else {
        state =
          (await focusAndReadState()) ?? (await readRootInteractionState(root));
      }

      const shouldUseSemanticKeyTransport =
        !syntheticShortcut &&
        !state.hasDOMSelection &&
        (state.hasSelectionHandle || (await waitForSelectionHandle(root)));
      const semanticKey = shouldUseSemanticKeyTransport
        ? parsePlainSyntheticKey(key)
        : null;

      if (syntheticShortcut) {
        await dispatchSyntheticKey(root, syntheticShortcut);
        return;
      }

      if (semanticKey) {
        await dispatchSyntheticKey(root, semanticKey);
        return;
      }

      if (isClipboardShortcut(key)) {
        await withExclusiveClipboardAccess(async () => {
          await page.keyboard.press(key);
        });
        return;
      }

      await page.keyboard.press(key);
    },
    insertText: async (text: string) => {
      await evaluateHarnessHandle(root, 'insertText', [text]);
    },
    insertBreak: async () => {
      await evaluateHarnessHandle(root, 'insertBreak');
    },
    deleteSlice: async () => {
      await evaluateHarnessHandle(root, 'deleteSlice');
    },
    deleteBackward: async () => {
      await evaluateHarnessHandle(root, 'deleteBackward');
    },
    deleteForward: async () => {
      await evaluateHarnessHandle(root, 'deleteForward');
    },
    undo: async () => {
      await evaluateHarnessHandle(root, 'undo');
    },
    redo: async () => {
      await evaluateHarnessHandle(root, 'redo');
    },
    selectAll: async () => {
      await harness.selection.selectAll();
    },
    assert: {
      ...createEditorAssertions(root, get),
      text: async (text: RegExp | string) => {
        await expect(root).toContainText(text);
      },
      placeholderVisible: async (visible = true) => {
        const placeholder = root.locator('[data-editor-placeholder="true"]');

        if (visible) {
          await expect(placeholder).toBeVisible();
          return;
        }

        await expect(placeholder).not.toBeVisible();
      },
    },
    clipboard: createEditorHarnessClipboard({
      clipboardTransport,
      getHarness: () => harness,
      page,
      root,
      surface,
    }),
    ime: createEditorHarnessIme({
      page,
      surface,
    }),
    trace: {
      snapshot: async (label, stepIndex = null) => ({
        label,
        snapshot: await harness.snapshot(),
        stepIndex,
      }),
    },
  };

  return harness;
};

/** Create a Playwright harness for inspecting and driving a mounted Plate editor. */
export const createBrowserEditorHarness = (
  page: Page,
  name: string,
  root: Locator,
  surface: SurfaceTarget = page
): BrowserEditorHarness => createEditorHarness(page, name, surface, {}, root);
