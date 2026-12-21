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
  const focusAndReadState = async (): Promise<RootInteractionState | null> => {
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
              done: false,
              focused: false,
              interactionState: null,
              selectionBeforeFocus,
            };
          }

          handle.focus();

          const rootNode = element.getRootNode() as Document | ShadowRoot;
          const activeElement =
            'activeElement' in rootNode
              ? rootNode.activeElement
              : element.ownerDocument.activeElement;
          const hasFocus =
            activeElement === element ||
            (!!activeElement && element.contains(activeElement));
          const handleSelection = handle.getSelection?.() ?? null;
          const isEmptyRoot = handle.getBlockTexts?.().length === 0;

          if (!hasFocus || (!handleSelection && !isEmptyRoot)) {
            return {
              done: false,
              focused: true,
              interactionState: null,
              selectionBeforeFocus,
            };
          }

          const domSelection =
            'getSelection' in rootNode
              ? rootNode.getSelection()
              : element.ownerDocument.getSelection();
          const hasDOMSelection = Boolean(
            domSelection?.rangeCount &&
            domSelection.anchorNode &&
            domSelection.focusNode &&
            element.contains(domSelection.anchorNode) &&
            element.contains(domSelection.focusNode)
          );
          const hasUsableKeyboardFocus =
            activeElement === element ||
            (Boolean(activeElement) &&
              element.contains(activeElement) &&
              activeElement instanceof HTMLElement &&
              activeElement.isContentEditable);
          const interactionState = {
            hasDOMSelection,
            hasSelectionHandle: true,
            hasUsableKeyboardFocus,
          };

          if (!hasDOMSelection) {
            return {
              done: true,
              focused: true,
              interactionState,
              selectionBeforeFocus,
            };
          }

          const pointsEqual = (
            left: SelectionPoint | null | undefined,
            right: SelectionPoint | null | undefined
          ) =>
            !!left &&
            !!right &&
            left.offset === right.offset &&
            left.path.length === right.path.length &&
            left.path.every((part, index) => part === right.path[index]);
          const selectionsEqual = (
            left: SelectionSnapshot | null | undefined,
            right: SelectionSnapshot | null | undefined
          ) =>
            !!left &&
            !!right &&
            pointsEqual(left.anchor, right.anchor) &&
            pointsEqual(left.focus, right.focus);
          const hasProjectedSelectionMarkers = !!element.querySelector(
            '[data-editor-view-selection="true"]'
          );
          const modelBackedSelection =
            element.getAttribute('data-editor-viewport-selection') ===
              'viewport-backed' ||
            hasProjectedSelectionMarkers ||
            handle.getInputState?.()?.modelOwnedDOMCoverageSelection === true;
          const viewSelection = handle.getViewSelection?.();
          const toViewPoint = (pointLike: any) => {
            const point = pointLike?.point ?? pointLike;

            return Array.isArray(point?.path) && Number.isInteger(point?.offset)
              ? { offset: point.offset, path: [...point.path] }
              : null;
          };
          const viewAnchor = toViewPoint(viewSelection?.anchor);
          const viewFocus = toViewPoint(viewSelection?.focus);
          const projectedSelection =
            viewAnchor && viewFocus
              ? { anchor: viewAnchor, focus: viewFocus }
              : null;
          const nativeSelection =
            typeof handle.getDOMSelection === 'function'
              ? handle.getDOMSelection()
              : null;
          const projectedMatches =
            !hasProjectedSelectionMarkers ||
            selectionsEqual(projectedSelection, handleSelection);
          const synced = modelBackedSelection
            ? !!handleSelection && projectedMatches
            : nativeSelection
              ? selectionsEqual(handleSelection, nativeSelection)
              : false;

          return {
            done: synced,
            focused: true,
            interactionState: synced ? interactionState : null,
            selectionBeforeFocus,
          };
        },
        { key: BROWSER_HANDLE_KEY }
      )
      .catch(() => null);

    if (fastFocus && typeof fastFocus === 'object' && fastFocus.done) {
      return fastFocus.interactionState;
    }

    const selectionBeforeFocus =
      fastFocus && typeof fastFocus === 'object'
        ? fastFocus.selectionBeforeFocus
        : await readHandleSelection();
    const focusedWithHandle =
      fastFocus && typeof fastFocus === 'object' && fastFocus.focused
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
        const fastSelect = await root
          .evaluate(
            (
              element: HTMLElement,
              {
                key,
                nextSelection,
              }: { key: string; nextSelection: SelectionSnapshot }
            ) => {
              const pointsEqual = (
                left: SelectionPoint | null | undefined,
                right: SelectionPoint | null | undefined
              ) =>
                !!left &&
                !!right &&
                left.offset === right.offset &&
                left.path.length === right.path.length &&
                left.path.every((part, index) => part === right.path[index]);
              const selectionsEqual = (
                left: SelectionSnapshot | null | undefined,
                right: SelectionSnapshot | null | undefined
              ) =>
                !!left &&
                !!right &&
                pointsEqual(left.anchor, right.anchor) &&
                pointsEqual(left.focus, right.focus);
              const handle = (element as Record<string, any>)[key];
              const rootNode = element.getRootNode() as Document | ShadowRoot;
              const supportsRootScoped =
                !(rootNode instanceof ShadowRoot) ||
                typeof (rootNode as { getSelection?: unknown }).getSelection ===
                  'function';

              if (!handle?.selectRange) {
                return { done: false, selected: false, supportsRootScoped };
              }

              handle.selectRange(nextSelection);
              const initialSelection = handle.getSelection?.() ?? null;

              if (!selectionsEqual(initialSelection, nextSelection)) {
                return { done: false, selected: true, supportsRootScoped };
              }

              if (!supportsRootScoped) {
                return { done: true, selected: true, supportsRootScoped };
              }

              let domSet = false;
              try {
                domSet = Boolean(handle.setNativeDOMSelection?.(nextSelection));
              } catch {
                domSet = false;
              }

              if (!domSet) {
                return { done: false, selected: true, supportsRootScoped };
              }

              element.ownerDocument.dispatchEvent(
                new Event('selectionchange', { bubbles: true })
              );
              if (rootNode instanceof ShadowRoot) {
                rootNode.dispatchEvent(
                  new Event('selectionchange', { bubbles: true })
                );
              }

              const afterSelection = handle.getSelection?.() ?? null;
              if (!selectionsEqual(afterSelection, nextSelection)) {
                return { done: false, selected: true, supportsRootScoped };
              }

              const domSelection =
                'getSelection' in rootNode
                  ? rootNode.getSelection()
                  : element.ownerDocument.getSelection();
              const hasNativeInRoot = Boolean(
                domSelection?.rangeCount &&
                domSelection.anchorNode &&
                domSelection.focusNode &&
                element.contains(domSelection.anchorNode) &&
                element.contains(domSelection.focusNode)
              );

              if (!hasNativeInRoot) {
                return { done: true, selected: true, supportsRootScoped };
              }

              const hasProjectedSelectionMarkers = !!element.querySelector(
                '[data-editor-view-selection="true"]'
              );
              const modelBackedSelection =
                element.getAttribute('data-editor-viewport-selection') ===
                  'viewport-backed' ||
                hasProjectedSelectionMarkers ||
                handle.getInputState?.()?.modelOwnedDOMCoverageSelection ===
                  true;
              const viewSelection = handle.getViewSelection?.();
              const toViewPoint = (pointLike: any) => {
                const point = pointLike?.point ?? pointLike;

                return Array.isArray(point?.path) &&
                  Number.isInteger(point?.offset)
                  ? { offset: point.offset, path: [...point.path] }
                  : null;
              };
              const viewAnchor = toViewPoint(viewSelection?.anchor);
              const viewFocus = toViewPoint(viewSelection?.focus);
              const projectedSelection =
                viewAnchor && viewFocus
                  ? { anchor: viewAnchor, focus: viewFocus }
                  : null;
              const projectedMatches =
                !hasProjectedSelectionMarkers ||
                selectionsEqual(projectedSelection, afterSelection);
              const nativeSelection =
                typeof handle.getDOMSelection === 'function'
                  ? handle.getDOMSelection()
                  : null;
              const synced = modelBackedSelection
                ? projectedMatches
                : nativeSelection
                  ? selectionsEqual(afterSelection, nativeSelection)
                  : false;

              return { done: synced, selected: true, supportsRootScoped };
            },
            { key: BROWSER_HANDLE_KEY, nextSelection: selection }
          )
          .catch(() => null);

        if (fastSelect && typeof fastSelect === 'object' && fastSelect.done) {
          return;
        }

        const selectedWithHandle =
          fastSelect && typeof fastSelect === 'object' && fastSelect.selected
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
        const fastSelectDOM = await root
          .evaluate(
            (
              element: HTMLElement,
              {
                key,
                nextSelection,
              }: { key: string; nextSelection: SelectionSnapshot }
            ) => {
              if (element.closest('[data-editor-content-root-slot]')) {
                return false;
              }

              const handle = (element as Record<string, any>)[key];

              if (
                !handle?.setNativeDOMSelection ||
                !handle?.importDOMSelection ||
                !handle?.getSelection
              ) {
                return false;
              }

              let domSet = false;
              try {
                domSet = Boolean(handle.setNativeDOMSelection(nextSelection));
              } catch {
                return false;
              }

              if (!domSet) {
                return false;
              }

              const rootNode = element.getRootNode() as Document | ShadowRoot;

              element.ownerDocument.dispatchEvent(
                new Event('selectionchange', { bubbles: true })
              );

              if (rootNode instanceof ShadowRoot) {
                rootNode.dispatchEvent(
                  new Event('selectionchange', { bubbles: true })
                );
              }

              const domSelection =
                'getSelection' in rootNode
                  ? rootNode.getSelection()
                  : element.ownerDocument.getSelection();

              if (!domSelection?.rangeCount) {
                return false;
              }

              handle.importDOMSelection();

              const current = handle.getSelection();
              const pointsEqual = (
                left: SelectionPoint | null | undefined,
                right: SelectionPoint | null | undefined
              ) =>
                !!left &&
                !!right &&
                left.offset === right.offset &&
                left.path.length === right.path.length &&
                left.path.every((part, index) => part === right.path[index]);

              return (
                !!current &&
                pointsEqual(current.anchor, nextSelection.anchor) &&
                pointsEqual(current.focus, nextSelection.focus)
              );
            },
            { key: BROWSER_HANDLE_KEY, nextSelection: selection }
          )
          .catch(() => false);

        if (fastSelectDOM) {
          return;
        }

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
        const fastSelectAll = await root
          .evaluate(
            (element: HTMLElement, { key }: { key: string }) => {
              const handle = (element as Record<string, any>)[key];

              if (!handle?.selectRange || !handle?.selectAll) {
                return {
                  done: false,
                  expectedSelection: null,
                  selected: false,
                };
              }

              handle.selectAll();
              const expectedSelection = handle.getSelection?.() ?? null;

              if (!expectedSelection) {
                return { done: false, expectedSelection: null, selected: true };
              }

              const pointsEqual = (
                left: SelectionPoint | null | undefined,
                right: SelectionPoint | null | undefined
              ) =>
                !!left &&
                !!right &&
                left.offset === right.offset &&
                left.path.length === right.path.length &&
                left.path.every((part, index) => part === right.path[index]);
              const selectionsEqual = (
                left: SelectionSnapshot | null | undefined,
                right: SelectionSnapshot | null | undefined
              ) =>
                !!left &&
                !!right &&
                pointsEqual(left.anchor, right.anchor) &&
                pointsEqual(left.focus, right.focus);
              const hasProjectedSelectionMarkers = !!element.querySelector(
                '[data-editor-view-selection="true"]'
              );
              const modelBackedSelection =
                element.getAttribute('data-editor-viewport-selection') ===
                  'viewport-backed' ||
                hasProjectedSelectionMarkers ||
                handle.getInputState?.()?.modelOwnedDOMCoverageSelection ===
                  true;
              const viewSelection = handle.getViewSelection?.();
              const toViewPoint = (pointLike: any) => {
                const point = pointLike?.point ?? pointLike;

                return Array.isArray(point?.path) &&
                  Number.isInteger(point?.offset)
                  ? { offset: point.offset, path: [...point.path] }
                  : null;
              };
              const viewAnchor = toViewPoint(viewSelection?.anchor);
              const viewFocus = toViewPoint(viewSelection?.focus);
              const projectedSelection =
                viewAnchor && viewFocus
                  ? { anchor: viewAnchor, focus: viewFocus }
                  : null;
              const projectedMatches =
                !hasProjectedSelectionMarkers ||
                selectionsEqual(projectedSelection, expectedSelection);
              const nativeSelection =
                typeof handle.getDOMSelection === 'function'
                  ? handle.getDOMSelection()
                  : null;
              const synced =
                (modelBackedSelection ||
                  selectionsEqual(nativeSelection, expectedSelection)) &&
                (!modelBackedSelection || projectedMatches);

              return { done: synced, expectedSelection, selected: true };
            },
            { key: BROWSER_HANDLE_KEY }
          )
          .catch(() => null);

        if (
          fastSelectAll &&
          typeof fastSelectAll === 'object' &&
          fastSelectAll.done
        ) {
          return;
        }

        const selectedWithHandle =
          fastSelectAll &&
          typeof fastSelectAll === 'object' &&
          fastSelectAll.selected
            ? true
            : (await waitForSelectionHandle(root)) &&
              (await selectAllWithHandle(root));
        const expectedSelection =
          fastSelectAll &&
          typeof fastSelectAll === 'object' &&
          fastSelectAll.selected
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
        state =
          (await focusAndReadState()) ?? (await readRootInteractionState(root));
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
