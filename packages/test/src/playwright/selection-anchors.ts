import { expect, type Locator } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import { BROWSER_HANDLE_KEY, FAST_POLL_OPTIONS } from './constants';
import { evaluateHarnessHandle } from './handle';
import type {
  RangeAnchorAssociation,
  SelectionAnchorHandle,
  SelectionCaptureOptions,
  SelectionSnapshot,
} from './types';

const MISSING_HANDLE_MESSAGE =
  'This editor surface does not expose a editor browser handle';

export const captureSelectionAnchorHandle = (
  root: Locator,
  options: SelectionCaptureOptions = {}
): Promise<SelectionAnchorHandle> =>
  root.evaluate(
    (
      element: HTMLElement,
      {
        association,
        key,
      }: { association: RangeAnchorAssociation | undefined; key: string }
    ) => {
      const handle = (element as Record<string, any>)[key];
      if (!handle) {
        throw new Error(
          'This editor surface does not expose a editor browser handle'
        );
      }
      const selection = handle.getSelection();
      if (!selection) {
        throw new Error('Cannot capture a anchor without an editor selection');
      }
      return {
        id: handle.createRangeAnchor(selection, association ?? 'inward'),
      };
    },
    { association: options.association, key: BROWSER_HANDLE_KEY }
  );

export const resolveSelectionAnchorHandle = (
  root: Locator,
  anchor: SelectionAnchorHandle
): Promise<SelectionSnapshot | null> =>
  evaluateHarnessHandle(
    root,
    'resolveRangeAnchor',
    [anchor.id],
    MISSING_HANDLE_MESSAGE
  );

export const restoreSelectionAnchorHandle = async (
  root: Locator,
  anchor: SelectionAnchorHandle
) => {
  await root.evaluate(
    (element: HTMLElement, { id, key }: { id: string; key: string }) => {
      const handle = (element as Record<string, any>)[key];
      if (!handle) {
        throw new Error(
          'This editor surface does not expose a editor browser handle'
        );
      }
      const range = handle.resolveRangeAnchor(id);
      if (!range) {
        throw new Error('Cannot restore a cleared anchor');
      }
      handle.selectRange(range);
    },
    { id: anchor.id, key: BROWSER_HANDLE_KEY }
  );
};

export const releaseSelectionAnchorHandle = (
  root: Locator,
  anchor: SelectionAnchorHandle
): Promise<SelectionSnapshot | null> =>
  evaluateHarnessHandle(
    root,
    'releaseRangeAnchor',
    [anchor.id],
    MISSING_HANDLE_MESSAGE
  );

export const handleSelectionMatches = (
  root: Locator,
  expected: SelectionSnapshot
): Promise<boolean> =>
  evaluateBrowserOp(root, {
    op: 'handleSelectionMatches',
    selection: expected,
  });

export const waitForHandleSelection = async (
  root: Locator,
  expected: SelectionSnapshot
) => {
  await expect
    .poll(() => handleSelectionMatches(root, expected), FAST_POLL_OPTIONS)
    .toBe(true);
};
