import { expect, type Locator } from '@playwright/test';

import { BROWSER_HANDLE_KEY, FAST_POLL_INTERVALS } from './constants';
import { waitForSelectionSync } from './selection-snapshots';
import type { EditorRoot, SelectionSnapshot } from './types';

export const hasSelectionHandle = async (root: EditorRoot) =>
  root
    .evaluate(
      (element: HTMLElement, { key }: { key: string }) =>
        !!(element as Record<string, any>)[key]?.selectRange,
      { key: BROWSER_HANDLE_KEY }
    )
    .catch(() => false);

export const waitForSelectionHandle = async (root: Locator, timeout = 2000) => {
  try {
    await root.waitFor();
    if (await hasSelectionHandle(root)) return true;
    await expect
      .poll(() => hasSelectionHandle(root), {
        intervals: FAST_POLL_INTERVALS,
        timeout,
      })
      .toBe(true);
    return true;
  } catch {
    return false;
  }
};

export const waitForHandleFocus = async (root: Locator, timeout = 2000) => {
  await expect
    .poll(
      () =>
        root.evaluate(
          (element: HTMLElement, { key }: { key: string }) => {
            const handle = (element as Record<string, any>)[key];
            const rootNode = element.getRootNode() as Document | ShadowRoot;
            const activeElement =
              'activeElement' in rootNode
                ? rootNode.activeElement
                : element.ownerDocument.activeElement;

            const hasFocus =
              activeElement === element ||
              (!!activeElement && element.contains(activeElement));
            const isEmptyRoot = handle?.getBlockTexts?.().length === 0;

            return hasFocus && (!!handle?.getSelection?.() || isEmptyRoot);
          },
          { key: BROWSER_HANDLE_KEY }
        ),
      { intervals: FAST_POLL_INTERVALS, timeout }
    )
    .toBe(true);
};

export const waitForSelectionRange = async (root: Locator) => {
  await expect
    .poll(
      () =>
        root.evaluate((element: HTMLElement) => {
          const rootNode = element.getRootNode() as Document | ShadowRoot;
          const rootSelection =
            'getSelection' in rootNode
              ? rootNode.getSelection()
              : element.ownerDocument.getSelection();
          const documentSelection = element.ownerDocument.getSelection();
          const isInsideRoot = (selection: Selection | null) =>
            !!selection?.rangeCount &&
            !!selection.anchorNode &&
            !!selection.focusNode &&
            element.contains(selection.anchorNode) &&
            element.contains(selection.focusNode);

          return isInsideRoot(rootSelection) || isInsideRoot(documentSelection);
        }),
      { intervals: FAST_POLL_INTERVALS }
    )
    .toBe(true);
  // Sandboxed iframes without allow-scripts block rAF callbacks inside root.evaluate.
  await root.page().evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      })
  );
};

export const waitForSelectionIfPresent = async (root: Locator) => {
  const hasSelection = await root.evaluate((element: HTMLElement) => {
    const rootNode = element.getRootNode() as Document | ShadowRoot;
    const selection =
      'getSelection' in rootNode
        ? rootNode.getSelection()
        : element.ownerDocument.getSelection();

    if (
      !selection ||
      selection.rangeCount === 0 ||
      !selection.anchorNode ||
      !selection.focusNode
    ) {
      return false;
    }

    return (
      element.contains(selection.anchorNode) &&
      element.contains(selection.focusNode)
    );
  });

  if (!hasSelection) {
    return;
  }

  await waitForSelectionSync(root, undefined, {
    allowMissingNativeSelection: true,
  });
};

export const setSelectionWithHandle = async (
  root: Locator,
  selection: SelectionSnapshot
) =>
  root.evaluate(
    (
      element: HTMLElement,
      { key, nextSelection }: { key: string; nextSelection: SelectionSnapshot }
    ) => {
      const handle = (element as Record<string, any>)[key];

      if (!handle?.selectRange) {
        return false;
      }

      handle.selectRange(nextSelection);
      return true;
    },
    {
      key: BROWSER_HANDLE_KEY,
      nextSelection: selection,
    }
  );

export const selectAllWithHandle = async (root: Locator) =>
  root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      const handle = (element as Record<string, any>)[key];

      if (!handle?.selectAll) {
        return false;
      }

      handle.selectAll();
      return true;
    },
    { key: BROWSER_HANDLE_KEY }
  );

export const focusWithHandle = async (root: Locator) =>
  root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      const handle = (element as Record<string, any>)[key];

      if (!handle?.focus) {
        return false;
      }

      handle.focus();
      return true;
    },
    { key: BROWSER_HANDLE_KEY }
  );

export const hasExpandedSelection = (selection: SelectionSnapshot | null) =>
  !!selection &&
  (selection.anchor.offset !== selection.focus.offset ||
    selection.anchor.path.join(',') !== selection.focus.path.join(','));
