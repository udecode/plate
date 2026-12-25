import type { Locator, Page } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import { BROWSER_HANDLE_KEY } from './constants';
import { takeDisplayedSelectionSnapshotForRoot } from './displayed-selection';
import { evaluateHarnessHandle } from './handle';
import { supportsRootScopedSelection } from './root-focus';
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
  selectAllWithHandle,
  setSelectionWithHandle,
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
import type {
  BrowserDoubleClickDragTextRangeOptions,
  BrowserDragTextRangeOptions,
  BrowserEditorHarness,
  SelectionAnchorHandle,
  SelectionCaptureOptions,
  SelectionPoint,
  SelectionSnapshot,
} from './types';

const dispatchSelectionChange = (root: Locator) =>
  evaluateBrowserOp(root, { op: 'dispatchSelectionChange' });

const activateNestedContentRootForDOMSelection = async (
  page: Page,
  root: Locator
) => {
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

export const createEditorHarnessSelection = ({
  getHarness,
  page,
  root,
}: {
  getHarness: () => BrowserEditorHarness;
  page: Page;
  root: Locator;
}): BrowserEditorHarness['selection'] => ({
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
      await getHarness().assert.selection(selection);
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

    await getHarness().assert.selection(selection);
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
    await activateNestedContentRootForDOMSelection(page, root);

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
    await getHarness().selection.select({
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
      await getHarness().focus();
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
});
