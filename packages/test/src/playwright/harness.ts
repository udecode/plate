import { expect, type Locator, type Page } from '@playwright/test';

import { withExclusiveClipboardAccess } from './clipboard';
import { BROWSER_HANDLE_KEY } from './constants';
import { takeDisplayedSelectionSnapshotForRoot } from './displayed-selection';
import {
  getBrowserEditable,
  locateBrowserBlock,
  locateBrowserText,
} from './dom-locators';
import {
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
  resolveSelectionAnchorHandle,
  restoreSelectionAnchorHandle,
  releaseSelectionAnchorHandle,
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
  EditorSurfaceOptions,
  ReadyOptions,
  SelectionAnchorHandle,
  SelectionCaptureOptions,
  SelectionPoint,
  SelectionSnapshot,
  BrowserDoubleClickDragTextRangeOptions,
  BrowserDragTextRangeOptions,
  BrowserEditorHarness,
} from './types';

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
        const fastSelect = await root
          .evaluate(
            (
              element: HTMLElement,
              {
                key,
                nextSelection,
              }: { key: string; nextSelection: SelectionSnapshot }
            ) => {
              const handle = (element as Record<string, any>)[key];
              const rootNode = element.getRootNode() as Document | ShadowRoot;
              const supportsRootScoped =
                !(rootNode instanceof ShadowRoot) ||
                typeof (rootNode as { getSelection?: unknown }).getSelection ===
                  'function';

              if (!handle?.selectRange) {
                return { selected: false, supportsRootScoped };
              }

              handle.selectRange(nextSelection);
              return { selected: true, supportsRootScoped };
            },
            { key: BROWSER_HANDLE_KEY, nextSelection: selection }
          )
          .catch(() => null);

        const selectedWithHandle = fastSelect?.selected
          ? true
          : (await waitForSelectionHandle(root)) &&
            (await setSelectionWithHandle(root, selection));

        if (!selectedWithHandle) {
          await setSelection(root, selection);
          await root.evaluate((element: HTMLElement) => {
            const rootNode = element.getRootNode() as Document | ShadowRoot;

            element.ownerDocument.dispatchEvent(
              new Event('selectionchange', { bubbles: true })
            );

            if (rootNode instanceof ShadowRoot) {
              rootNode.dispatchEvent(
                new Event('selectionchange', { bubbles: true })
              );
            }
          });
        }

        if (selectedWithHandle) {
          await waitForHandleSelection(root, selection);

          const supportsRootScoped =
            fastSelect?.supportsRootScoped ??
            (await supportsRootScopedSelection(root));

          if (supportsRootScoped) {
            try {
              await setDOMSelection(root, selection);
              await root.evaluate((element: HTMLElement) => {
                const rootNode = element.getRootNode() as Document | ShadowRoot;

                element.ownerDocument.dispatchEvent(
                  new Event('selectionchange', { bubbles: true })
                );

                if (rootNode instanceof ShadowRoot) {
                  rootNode.dispatchEvent(
                    new Event('selectionchange', { bubbles: true })
                  );
                }
              });
            } catch {
              // Some semantic selections intentionally do not resolve to a DOM
              // range, for example shell-backed rendering-strategy rows.
            }

            await waitForSelectionIfPresent(root);
          }
        } else {
          await waitForSelectionRange(root);
        }
        await harness.assert.selection(selection);
      },
      selectDOM: async (selection: SelectionSnapshot) => {
        await page.waitForTimeout(0);
        await activateNestedContentRootForDOMSelection();
        if (!(await setDOMSelection(root, selection))) {
          throw new Error(
            `Missing DOM text node for ${selection.anchor.path.join('.')} or ${selection.focus.path.join('.')}`
          );
        }
        await root.evaluate((element: HTMLElement) => {
          const rootNode = element.getRootNode() as Document | ShadowRoot;

          element.ownerDocument.dispatchEvent(
            new Event('selectionchange', { bubbles: true })
          );

          if (rootNode instanceof ShadowRoot) {
            rootNode.dispatchEvent(
              new Event('selectionchange', { bubbles: true })
            );
          }
        });
        await waitForSelectionRange(root);
        if (await waitForSelectionHandle(root)) {
          await root.evaluate(
            (element: HTMLElement, { key }: { key: string }) => {
              const handle = (element as Record<string, any>)[key];

              if (!handle?.importDOMSelection) {
                return;
              }

              handle.importDOMSelection();
            },
            { key: BROWSER_HANDLE_KEY }
          );
          await page.waitForTimeout(0);
          await root.evaluate(
            (element: HTMLElement, { key }: { key: string }) => {
              const handle = (element as Record<string, any>)[key];

              if (!handle?.importDOMSelection) {
                return;
              }

              handle.importDOMSelection();
            },
            { key: BROWSER_HANDLE_KEY }
          );
          if (!(await handleSelectionMatches(root, selection))) {
            await setSelectionWithHandle(root, selection);
            await page.waitForTimeout(0);
            if (!(await setDOMSelection(root, selection))) {
              throw new Error(
                `Missing DOM text node for ${selection.anchor.path.join('.')} or ${selection.focus.path.join('.')}`
              );
            }
            await root.evaluate(
              (element: HTMLElement, { key }: { key: string }) => {
                const handle = (element as Record<string, any>)[key];

                if (!handle?.importDOMSelection) {
                  return;
                }

                handle.importDOMSelection();
              },
              { key: BROWSER_HANDLE_KEY }
            );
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
        const selectedWithHandle =
          (await waitForSelectionHandle(root)) &&
          (await selectAllWithHandle(root));
        const expectedSelection = selectedWithHandle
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
      const readHandleSelection = () =>
        root.evaluate(
          (element: HTMLElement, { key }: { key: string }) => {
            const handle = (element as Record<string, any>)[key];
            return handle?.getSelection ? handle.getSelection() : null;
          },
          { key: BROWSER_HANDLE_KEY }
        );

      const fastFocus = await root
        .evaluate(
          (element: HTMLElement, { key }: { key: string }) => {
            const handle = (element as Record<string, any>)[key];
            const selectionBeforeFocus = handle?.getSelection
              ? handle.getSelection()
              : null;

            if (!handle?.selectRange || !handle?.focus) {
              return {
                focused: false,
                selectionBeforeFocus,
              };
            }

            handle.focus();
            return {
              focused: true,
              selectionBeforeFocus,
            };
          },
          { key: BROWSER_HANDLE_KEY }
        )
        .catch(() => null);

      const selectionBeforeFocus =
        fastFocus !== null
          ? fastFocus.selectionBeforeFocus
          : await readHandleSelection();
      const focusedWithHandle = fastFocus?.focused
        ? true
        : (await waitForSelectionHandle(root)) && (await focusWithHandle(root));

      if (focusedWithHandle) {
        const handleFocusSucceeded = await waitForHandleFocus(root).then(
          () => true,
          () => false
        );

        if (handleFocusSucceeded) {
          if (await hasDOMSelectionInRoot(root)) {
            await waitForSelectionSync(root);
          }

          return;
        }
      }

      await root.evaluate((element: HTMLElement) => {
        element.focus({ preventScroll: true });
      });
      await root.page().waitForTimeout(50);
      const selection = (await readHandleSelection()) ?? selectionBeforeFocus;

      if (selection) {
        await harness.selection.select(selection);
        return;
      }

      await waitForSelectionRange(root);
    },
    click: async () => {
      await root.click();

      const state = await readRootInteractionState(root);

      if (!state.hasUsableKeyboardFocus) {
        await harness.focus();
        return;
      }

      if (state.hasDOMSelection) {
        await waitForSelectionSync(root).catch(async () => {
          await harness.focus();
        });
      }
    },
    type: async (text: string) => {
      const state = await readRootInteractionState(root);

      if (!state.hasDOMSelection || !state.hasUsableKeyboardFocus) {
        await harness.focus();
      }
      await page.keyboard.type(text);
    },
    press: async (key: string) => {
      let state = await readRootInteractionState(root);

      if (!state.hasDOMSelection || !state.hasUsableKeyboardFocus) {
        await harness.focus();
        state = await readRootInteractionState(root);
      }

      const syntheticShortcut = parseSyntheticShortcut(key, process.platform);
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
