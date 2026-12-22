import { expect, type Locator } from '@playwright/test';

import { BROWSER_HANDLE_KEY, getFastPollIntervals } from './constants';
import { hasDOMSelectionInRoot } from './root-focus';
import { waitForSelectionSync } from './selection-snapshots';
import type { EditorRoot, SelectionSnapshot } from './types';

const callOptionalHandleMethod = (
  root: Locator,
  method: string,
  args: unknown[] = []
) =>
  root.evaluate(
    (
      element: HTMLElement,
      payload: { args: unknown[]; key: string; method: string }
    ) => {
      const handle = (element as Record<string, any>)[payload.key];
      const fn = handle?.[payload.method];
      if (typeof fn !== 'function') return false;
      fn.apply(handle, payload.args);
      return true;
    },
    { args, key: BROWSER_HANDLE_KEY, method }
  );

export const hasSelectionHandle = async (root: EditorRoot) =>
  root
    .evaluate(
      (element: HTMLElement, { key }: { key: string }) =>
        Boolean((element as Record<string, any>)[key]?.selectRange),
      { key: BROWSER_HANDLE_KEY }
    )
    .catch(() => false);

export const waitForSelectionHandle = async (root: Locator, timeout = 2000) => {
  try {
    await root.waitFor();
    if (await hasSelectionHandle(root)) return true;
    await expect
      .poll(() => hasSelectionHandle(root), {
        intervals: getFastPollIntervals(),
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
            const active =
              'activeElement' in rootNode
                ? rootNode.activeElement
                : element.ownerDocument.activeElement;
            const hasFocus =
              active === element ||
              (Boolean(active) && element.contains(active));
            const isEmptyRoot = handle?.getBlockTexts?.().length === 0;
            return (
              hasFocus && (Boolean(handle?.getSelection?.()) || isEmptyRoot)
            );
          },
          { key: BROWSER_HANDLE_KEY }
        ),
      { intervals: getFastPollIntervals(), timeout }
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
          const inside = (sel: Selection | null) =>
            Boolean(
              sel?.rangeCount &&
              sel.anchorNode &&
              sel.focusNode &&
              element.contains(sel.anchorNode) &&
              element.contains(sel.focusNode)
            );
          return inside(rootSelection) || inside(documentSelection);
        }),
      { intervals: getFastPollIntervals() }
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
  if (!(await hasDOMSelectionInRoot(root))) return;
  await waitForSelectionSync(root, undefined, {
    allowMissingNativeSelection: true,
  });
};

export const setSelectionWithHandle = (
  root: Locator,
  selection: SelectionSnapshot
) => callOptionalHandleMethod(root, 'selectRange', [selection]);

export const selectAllWithHandle = (root: Locator) =>
  callOptionalHandleMethod(root, 'selectAll');

export const focusWithHandle = (root: Locator) =>
  callOptionalHandleMethod(root, 'focus');

export const hasExpandedSelection = (selection: SelectionSnapshot | null) =>
  Boolean(
    selection &&
    (selection.anchor.offset !== selection.focus.offset ||
      selection.anchor.path.join(',') !== selection.focus.path.join(','))
  );
