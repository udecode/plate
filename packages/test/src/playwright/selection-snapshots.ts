import { expect, type Locator, type Page } from '@playwright/test';

import { evaluateBrowserOp, evaluatePageBrowserOp } from './browser-ops';
import { BROWSER_HANDLE_KEY, FAST_POLL_OPTIONS } from './constants';
import type {
  CollapsedModelDOMSelectionExpectation,
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshot,
  DOMSelectionSnapshotExpectation,
  EditorRoot,
  OffsetExpectation,
  SelectionSnapshot,
  SelectionSnapshotExpectation,
} from './types';

const matchesOffset = (expected: OffsetExpectation, actual: number) =>
  Array.isArray(expected)
    ? actual >= expected[0] && actual <= expected[1]
    : actual === expected;

const pathsEqual = (left: readonly number[], right: readonly number[]) =>
  left.length === right.length &&
  left.every((segment, index) => segment === right[index]);

const normalizeText = (value: string | null | undefined) =>
  value?.replace(/\uFEFF/g, '') ?? null;

const readFailureDiagnostics = (root: EditorRoot) =>
  root
    .evaluate(
      (element: HTMLElement, { key }: { key: string }) => {
        const handle = (element as Record<string, any>)[key];
        return {
          inputState: handle?.getInputState?.() ?? null,
          kernelTrace: handle?.getKernelTrace?.()?.slice(-8) ?? [],
        };
      },
      { key: BROWSER_HANDLE_KEY }
    )
    .catch(() => ({ inputState: null, kernelTrace: [] }));

const takeResolvedDOMSelection = (
  root: EditorRoot
): Promise<SelectionSnapshot | null> =>
  root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      const sel = (element as Record<string, any>)[key]?.getDOMSelection?.();
      return sel
        ? {
            anchor: { offset: sel.anchor.offset, path: [...sel.anchor.path] },
            focus: { offset: sel.focus.offset, path: [...sel.focus.path] },
          }
        : null;
    },
    { key: BROWSER_HANDLE_KEY }
  );

export const assertCollapsedModelDOMSelectionExpectation = async (
  root: EditorRoot,
  expected: CollapsedModelDOMSelectionExpectation
) => {
  const latest: {
    actual: {
      dom: DOMSelectionSnapshot | null;
      domLocation: DOMSelectionLocationSnapshot | null;
      domResolved: SelectionSnapshot | null;
      model: SelectionSnapshot | null;
    } | null;
  } = { actual: null };

  try {
    await expect
      .poll(async () => {
        const snapshot = await evaluateBrowserOp(root, {
          op: 'collapsedModelDOMSelection',
        });
        const { dom, domLocation, domResolved, model } = snapshot;
        latest.actual = snapshot;
        if (!model || !dom) return false;

        const collapsed =
          pathsEqual(model.anchor.path, model.focus.path) &&
          model.anchor.offset === model.focus.offset &&
          domLocation?.isCollapsed === true;
        const atPath =
          pathsEqual(model.anchor.path, expected.path) &&
          pathsEqual(model.focus.path, expected.path);
        const textMatches =
          normalizeText(dom.anchorNodeText) === expected.text &&
          normalizeText(dom.focusNodeText) === expected.text;
        const sameOffset = domResolved
          ? pathsEqual(domResolved.anchor.path, domResolved.focus.path) &&
            domResolved.anchor.offset === domResolved.focus.offset &&
            pathsEqual(domResolved.anchor.path, expected.path) &&
            model.anchor.offset === domResolved.anchor.offset
          : domLocation?.anchorPath != null &&
            pathsEqual(domLocation.anchorPath, expected.path) &&
            model.anchor.offset === dom.anchorOffset &&
            model.focus.offset === dom.focusOffset;

        return (
          collapsed &&
          atPath &&
          textMatches &&
          sameOffset &&
          matchesOffset(expected.offset, model.anchor.offset)
        );
      }, FAST_POLL_OPTIONS)
      .toBe(true);
  } catch {
    const diag = await readFailureDiagnostics(root);
    throw new Error(
      `Expected collapsed editor/DOM selection ${JSON.stringify(expected)} but received ${JSON.stringify(latest.actual ? { ...latest.actual, ...diag } : diag)}`
    );
  }
};

export const assertSelectionExpectation = async (
  root: EditorRoot,
  expected: SelectionSnapshotExpectation
) => {
  let actual: SelectionSnapshot | null = null;
  try {
    await expect
      .poll(async () => {
        actual = await takeSelectionSnapshotForRoot(root);
        return Boolean(
          actual &&
          pathsEqual(actual.anchor.path, expected.anchor.path) &&
          pathsEqual(actual.focus.path, expected.focus.path) &&
          matchesOffset(expected.anchor.offset, actual.anchor.offset) &&
          matchesOffset(expected.focus.offset, actual.focus.offset)
        );
      }, FAST_POLL_OPTIONS)
      .toBe(true);
  } catch {
    throw new Error(
      `Expected EditorRoot selection ${JSON.stringify(expected)} but received ${JSON.stringify(actual)}`
    );
  }
};

export const assertDOMSelectionExpectation = async (
  root: EditorRoot,
  expected: DOMSelectionSnapshotExpectation
) => {
  let actual: DOMSelectionSnapshot | null = null;
  try {
    await expect
      .poll(async () => {
        actual = await takeDOMSelectionSnapshotForRoot(root);
        return Boolean(
          actual &&
          actual.anchorNodeText === expected.anchorNodeText &&
          actual.focusNodeText === expected.focusNodeText &&
          matchesOffset(expected.anchorOffset, actual.anchorOffset) &&
          matchesOffset(expected.focusOffset, actual.focusOffset)
        );
      }, FAST_POLL_OPTIONS)
      .toBe(true);
  } catch {
    const [model, resolvedDOM, diag] = await Promise.all([
      takeSelectionSnapshotForRoot(root),
      takeResolvedDOMSelection(root),
      readFailureDiagnostics(root),
    ]);
    throw new Error(
      `Expected DOM selection ${JSON.stringify(expected)} but received ${JSON.stringify({ actual, ...diag, model, resolvedDOM })}`
    );
  }
};

export const assertDOMCaretExpectation = async (
  root: EditorRoot,
  expected: { offset: number; text: string }
) => {
  await expect
    .poll(
      () =>
        root.evaluate((element: HTMLElement) => {
          const rootNode = element.getRootNode() as Document | ShadowRoot;
          const sel =
            'getSelection' in rootNode
              ? rootNode.getSelection()
              : element.ownerDocument.getSelection();
          return {
            anchorOffset: sel?.anchorOffset ?? null,
            anchorText: sel?.anchorNode?.textContent ?? null,
            insideRoot: Boolean(
              sel?.anchorNode &&
              sel.focusNode &&
              element.contains(sel.anchorNode) &&
              element.contains(sel.focusNode)
            ),
            isCollapsed: sel?.isCollapsed ?? null,
            isTextNode: sel?.anchorNode?.nodeType === Node.TEXT_NODE,
          };
        }),
      FAST_POLL_OPTIONS
    )
    .toEqual({
      anchorOffset: expected.offset,
      anchorText: expected.text,
      insideRoot: true,
      isCollapsed: true,
      isTextNode: true,
    });
};

/** Capture the current DOM selection from a Playwright page. */
export const takeDOMSelectionSnapshot = (
  page: Page
): Promise<DOMSelectionSnapshot | null> =>
  page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const anchorEl =
      sel.anchorNode?.nodeType === 1
        ? (sel.anchorNode as Element)
        : sel.anchorNode?.parentElement;
    const imeAnchor = anchorEl?.closest(
      '[data-editor-node-selection-ime="true"]'
    );
    if (sel.isCollapsed && imeAnchor?.textContent === '') return null;
    return {
      anchorNodeText: sel.anchorNode?.textContent ?? null,
      anchorOffset: sel.anchorOffset,
      focusNodeText: sel.focusNode?.textContent ?? null,
      focusOffset: sel.focusOffset,
    };
  });

export const takeDOMSelectionSnapshotForRoot = (
  root: EditorRoot
): Promise<DOMSelectionSnapshot | null> =>
  evaluateBrowserOp(root, { op: 'domSelection' });

export const takeDOMSelectionLocationSnapshotForRoot = (
  root: EditorRoot
): Promise<DOMSelectionLocationSnapshot | null> =>
  evaluateBrowserOp(root, { op: 'domSelectionLocation' });

/** Capture the current editor model selection from a Playwright page. */
export const takeSelectionSnapshot = (
  page: Page
): Promise<SelectionSnapshot | null> =>
  evaluatePageBrowserOp(page, { op: 'modelSelection' });

export const takeSelectionSnapshotForRoot = (
  root: EditorRoot
): Promise<SelectionSnapshot | null> =>
  evaluateBrowserOp(root, { op: 'modelSelection' });

export const waitForSelectionSync = async (
  root: Locator,
  expectedSelection?: SelectionSnapshot,
  options: Readonly<{ allowMissingNativeSelection?: boolean }> = {}
) => {
  const readSyncState = () =>
    evaluateBrowserOp(root, {
      allowMissingNativeSelection: options.allowMissingNativeSelection ?? false,
      expectedSelection,
      op: 'selectionSync',
    });

  const initialState = await readSyncState().catch(() => null);
  if (initialState?.synced) return;

  await expect
    .poll(() => readSyncState(), FAST_POLL_OPTIONS)
    .toMatchObject({ synced: true })
    .catch(async (error: unknown) => {
      const state = await readSyncState().catch((stateError: unknown) => ({
        error:
          stateError instanceof Error ? stateError.message : String(stateError),
      }));
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nSelection sync state:\n${JSON.stringify(state, null, 2)}`
      );
    });
};
