import { expect, type Locator, type Page } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import { withExclusiveClipboardAccess } from './clipboard';
import { BROWSER_HANDLE_KEY } from './constants';
import { takeDisplayedSelectionSnapshotForRoot } from './displayed-selection';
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
import { createEditorHarnessScenario } from './harness-scenario';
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
  supportsRootScopedSelection,
} from './root-focus';
import {
  doubleClickDragTextRange,
  dragTextRange,
  setDOMSelection,
  setSelection,
} from './selection-actions';
import {
  captureSelectionAnchorHandle,
  handleSelectionMatches,
  releaseSelectionAnchorHandle,
  resolveSelectionAnchorHandle,
  restoreSelectionAnchorHandle,
  waitForHandleSelection,
} from './selection-anchors';
import { getSelectionRect } from './selection-geometry';
import {
  focusWithHandle,
  selectAllWithHandle,
  setSelectionWithHandle,
  waitForHandleFocus,
  waitForSelectionHandle,
  waitForSelectionIfPresent,
  waitForSelectionRange,
} from './selection-handle';
import {
  takeDOMSelectionLocationSnapshotForRoot,
  takeDOMSelectionSnapshotForRoot,
  takeSelectionSnapshotForRoot,
  waitForSelectionSync,
} from './selection-snapshots';
import type { SurfaceTarget } from './surface';
import type {
  BrowserDoubleClickDragTextRangeOptions,
  BrowserDragTextRangeOptions,
  BrowserEditorHarness,
  EditorSurfaceOptions,
  ReadyOptions,
  SelectionAnchorHandle,
  SelectionCaptureOptions,
  SelectionPoint,
  SelectionSnapshot,
} from './types';

const dispatchSelectionChange = (root: Locator) =>
  evaluateBrowserOp(root, { op: 'dispatchSelectionChange' });

export const createEditorHarness = (
  page: Page,
  name: string,
  surface: SurfaceTarget,
  surfaceOptions: EditorSurfaceOptions = {},
  explicitRoot?: Locator
): BrowserEditorHarness => {
  const root = explicitRoot ?? getBrowserEditable(surface, surfaceOptions);
  const activateNestedContentRootForDOMSelection = async () => {
    const isNestedContentRoot = await root
      .evaluate((element: HTMLElement) =>
        Boolean(element.closest('[data-editor-content-root-slot]'))
      )
      .catch(() => false);

    if (!isNestedContentRoot) {
      return;
    }

    const box = await root.boundingBox();

    if (!box || box.width <= 0 || box.height <= 0) {
      return;
    }

    await root
      .click({
        position: {
          x: Math.min(8, Math.max(1, box.width - 1)),
          y: Math.min(8, Math.max(1, box.height - 1)),
        },
      })
      .catch(() =>
        root.evaluate((element: HTMLElement) => {
          element.focus({ preventScroll: true });
        })
      );
    await page.waitForTimeout(0);
  };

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
    selection: {
      select: async (selection: SelectionSnapshot) => {
        const fastSelect = await evaluateBrowserOp(root, {
          op: 'select',
          selection,
        }).catch(() => null);

        if (fastSelect?.done) {
          return;
        }

        const selectedWithHandle =
          fastSelect?.selected ||
          ((await waitForSelectionHandle(root)) &&
            (await setSelectionWithHandle(root, selection)));

        if (!selectedWithHandle) {
          await setSelection(root, selection);
          await dispatchSelectionChange(root);
          await waitForSelectionRange(root);
          await harness.assert.selection(selection);
          return;
        }

        await waitForHandleSelection(root, selection);

        const supportsRootScoped =
          fastSelect?.supportsRootScoped ??
          (await supportsRootScopedSelection(root));

        if (supportsRootScoped) {
          try {
            await setDOMSelection(root, selection);
            await dispatchSelectionChange(root);
          } catch {
            // Some semantic selections intentionally do not resolve to a DOM
            // range, for example shell-backed rendering-strategy rows.
          }

          await waitForSelectionSync(root, selection, {
            allowMissingNativeSelection: true,
          });
        }

        await harness.assert.selection(selection);
      },
      selectDOM: async (selection: SelectionSnapshot) => {
        const fastDOMSet = await evaluateBrowserOp(root, {
          op: 'selectDOM',
          selection,
        }).catch(() => 'failed' as const);

        if (fastDOMSet === 'matched') {
          return;
        }

        if (fastDOMSet === 'pending') {
          // Yield on Node's clock (not in-page setTimeout) so paused page.clock
          // or sandboxed iframes without allow-scripts never stall.
          await page.waitForTimeout(0);
          const fastMatched = await evaluateBrowserOp(root, {
            op: 'importAndMatchSelection',
            selection,
          }).catch(() => false);
          if (fastMatched) {
            return;
          }
        }

        await page.waitForTimeout(0);
        await activateNestedContentRootForDOMSelection();

        const applyDOMSelection = async () => {
          if (!(await setDOMSelection(root, selection))) {
            throw new Error(
              `Missing DOM text node for ${selection.anchor.path.join('.')} or ${selection.focus.path.join('.')}`
            );
          }
        };
        const importDOMSelection = () =>
          root.evaluate(
            (element: HTMLElement, { key }: { key: string }) => {
              (element as Record<string, any>)[key]?.importDOMSelection?.();
            },
            { key: BROWSER_HANDLE_KEY }
          );

        await applyDOMSelection();
        await dispatchSelectionChange(root);
        await waitForSelectionRange(root);

        if (await waitForSelectionHandle(root)) {
          await importDOMSelection();
          await page.waitForTimeout(0);
          await importDOMSelection();

          if (!(await handleSelectionMatches(root, selection))) {
            await setSelectionWithHandle(root, selection);
            await page.waitForTimeout(0);
            await applyDOMSelection();
            await importDOMSelection();
          }

          await waitForHandleSelection(root, selection);
        }
      },
      dragTextRange: async (options: BrowserDragTextRangeOptions) => {
        await dragTextRange(root, options);
      },
      doubleClickDragTextRange: async (
        options: BrowserDoubleClickDragTextRangeOptions
      ) => {
        await doubleClickDragTextRange(root, options);
      },
      collapse: async (point: SelectionPoint) => {
        await harness.selection.select({
          anchor: point,
          focus: point,
        });
      },
      anchor: async (options?: SelectionCaptureOptions) =>
        captureSelectionAnchorHandle(root, options),
      resolve: async (handle: SelectionAnchorHandle) =>
        resolveSelectionAnchorHandle(root, handle),
      restore: async (handle: SelectionAnchorHandle) => {
        await restoreSelectionAnchorHandle(root, handle);
        await waitForSelectionIfPresent(root);
      },
      release: async (handle: SelectionAnchorHandle) =>
        releaseSelectionAnchorHandle(root, handle),
      selectAll: async () => {
        const fastSelectAll = await evaluateBrowserOp(root, {
          op: 'selectAll',
        }).catch(() => null);

        if (fastSelectAll?.done) {
          return;
        }

        const selectedWithHandle =
          fastSelectAll?.selected ||
          ((await waitForSelectionHandle(root)) &&
            (await selectAllWithHandle(root)));
        const expectedSelection = fastSelectAll?.selected
          ? fastSelectAll.expectedSelection
          : selectedWithHandle
            ? await takeSelectionSnapshotForRoot(root)
            : null;

        if (!selectedWithHandle) {
          await harness.focus();
          await page.keyboard.press('ControlOrMeta+A');
        }

        await waitForSelectionSync(root, expectedSelection ?? undefined);
      },
      get: async () => takeSelectionSnapshotForRoot(root),
      displayed: async () => takeDisplayedSelectionSnapshotForRoot(root),
      dom: async () => takeDOMSelectionSnapshotForRoot(root),
      location: async () => takeDOMSelectionLocationSnapshotForRoot(root),
      importDOM: async () =>
        evaluateHarnessHandle(
          root,
          'importDOMSelection',
          [],
          'This editor surface does not expose importDOMSelection'
        ),
      rect: async () => getSelectionRect(root),
    },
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
    scenario: createEditorHarnessScenario({
      getHarness: () => harness,
      page,
      root,
      surface,
    }),
  };

  return harness;
};
