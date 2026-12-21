import { expect, type Locator, type Page } from '@playwright/test';

import { BROWSER_HANDLE_KEY, FAST_POLL_OPTIONS } from './constants';
import type {
  EditorRoot,
  CollapsedModelDOMSelectionExpectation,
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshot,
  DOMSelectionSnapshotExpectation,
  OffsetExpectation,
  SelectionPoint,
  SelectionSnapshot,
  SelectionSnapshotExpectation,
} from './types';

const matchesOffsetExpectation = (
  expected: OffsetExpectation,
  actual: number
): boolean => {
  if (Array.isArray(expected)) {
    return actual >= expected[0] && actual <= expected[1];
  }

  return actual === expected;
};

const matchesSelectionExpectation = (
  actual: SelectionSnapshot | null,
  expected: SelectionSnapshotExpectation
): boolean => {
  if (!actual) {
    return false;
  }

  const pathsEqual =
    actual.anchor.path.length === expected.anchor.path.length &&
    actual.focus.path.length === expected.focus.path.length &&
    actual.anchor.path.every(
      (segment, index) => segment === expected.anchor.path[index]
    ) &&
    actual.focus.path.every(
      (segment, index) => segment === expected.focus.path[index]
    );

  return (
    pathsEqual &&
    matchesOffsetExpectation(expected.anchor.offset, actual.anchor.offset) &&
    matchesOffsetExpectation(expected.focus.offset, actual.focus.offset)
  );
};

const pathsEqual = (left: readonly number[], right: readonly number[]) =>
  left.length === right.length &&
  left.every((segment, index) => segment === right[index]);

const normalizeDOMSelectionText = (value: string | null | undefined) =>
  value?.replace(/\uFEFF/g, '') ?? null;

const matchesDOMSelectionExpectation = (
  actual: DOMSelectionSnapshot | null,
  expected: DOMSelectionSnapshotExpectation
): boolean => {
  if (!actual) {
    return false;
  }

  return (
    actual.anchorNodeText === expected.anchorNodeText &&
    actual.focusNodeText === expected.focusNodeText &&
    matchesOffsetExpectation(expected.anchorOffset, actual.anchorOffset) &&
    matchesOffsetExpectation(expected.focusOffset, actual.focusOffset)
  );
};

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
        const [model, dom, domLocation, domResolved] = await Promise.all([
          takeSelectionSnapshotForRoot(root),
          takeDOMSelectionSnapshotForRoot(root),
          takeDOMSelectionLocationSnapshotForRoot(root),
          takeResolvedDOMSelectionSnapshotForRoot(root),
        ]);

        latest.actual = {
          dom,
          domLocation,
          domResolved,
          model,
        };

        if (!model || !dom) {
          return false;
        }

        const modelCollapsed =
          pathsEqual(model.anchor.path, model.focus.path) &&
          model.anchor.offset === model.focus.offset;
        const domCollapsed = domLocation?.isCollapsed === true;
        const modelAtPath =
          pathsEqual(model.anchor.path, expected.path) &&
          pathsEqual(model.focus.path, expected.path);
        const domText =
          normalizeDOMSelectionText(dom.anchorNodeText) === expected.text &&
          normalizeDOMSelectionText(dom.focusNodeText) === expected.text;
        const rawSameOffset =
          model.anchor.offset === dom.anchorOffset &&
          model.focus.offset === dom.focusOffset;
        const resolvedDOMCollapsed =
          !!domResolved &&
          pathsEqual(domResolved.anchor.path, domResolved.focus.path) &&
          domResolved.anchor.offset === domResolved.focus.offset;
        const resolvedDOMAtPath =
          !!domResolved &&
          pathsEqual(domResolved.anchor.path, expected.path) &&
          pathsEqual(domResolved.focus.path, expected.path);
        const resolvedSameOffset =
          !!domResolved &&
          model.anchor.offset === domResolved.anchor.offset &&
          model.focus.offset === domResolved.focus.offset;
        const sameOffset = domResolved
          ? resolvedDOMCollapsed && resolvedDOMAtPath && resolvedSameOffset
          : domLocation?.isCollapsed === true &&
            domLocation.anchorPath != null &&
            pathsEqual(domLocation.anchorPath, expected.path) &&
            rawSameOffset;

        return (
          modelCollapsed &&
          domCollapsed &&
          modelAtPath &&
          domText &&
          sameOffset &&
          matchesOffsetExpectation(expected.offset, model.anchor.offset)
        );
      }, FAST_POLL_OPTIONS)
      .toBe(true);
  } catch {
    const [inputState, kernelTrace] = await Promise.all([
      root
        .evaluate(
          (element: HTMLElement, { key }: { key: string }) =>
            (element as Record<string, any>)[key]?.getInputState?.() ?? null,
          { key: BROWSER_HANDLE_KEY }
        )
        .catch(() => null),
      root
        .evaluate(
          (element: HTMLElement, { key }: { key: string }) =>
            (element as Record<string, any>)[key]
              ?.getKernelTrace?.()
              ?.slice(-8) ?? [],
          { key: BROWSER_HANDLE_KEY }
        )
        .catch(() => []),
    ]);

    throw new Error(
      `Expected collapsed editor/DOM selection ${JSON.stringify(
        expected
      )} but received ${JSON.stringify(
        latest.actual
          ? { ...latest.actual, inputState, kernelTrace }
          : { inputState, kernelTrace }
      )}`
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
        return matchesSelectionExpectation(actual, expected);
      }, FAST_POLL_OPTIONS)
      .toBe(true);
  } catch {
    throw new Error(
      `Expected EditorRoot selection ${JSON.stringify(
        expected
      )} but received ${JSON.stringify(actual)}`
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
        return matchesDOMSelectionExpectation(actual, expected);
      }, FAST_POLL_OPTIONS)
      .toBe(true);
  } catch {
    const [model, resolvedDOM, inputState, kernelTrace] = await Promise.all([
      takeSelectionSnapshotForRoot(root),
      takeResolvedDOMSelectionSnapshotForRoot(root),
      root.evaluate(
        (element: HTMLElement, { key }: { key: string }) =>
          (element as Record<string, any>)[key]?.getInputState?.() ?? null,
        { key: BROWSER_HANDLE_KEY }
      ),
      root.evaluate(
        (element: HTMLElement, { key }: { key: string }) =>
          (element as Record<string, any>)[key]
            ?.getKernelTrace?.()
            ?.slice(-8) ?? [],
        { key: BROWSER_HANDLE_KEY }
      ),
    ]);

    throw new Error(
      `Expected DOM selection ${JSON.stringify(
        expected
      )} but received ${JSON.stringify({
        actual,
        inputState,
        kernelTrace,
        model,
        resolvedDOM,
      })}`
    );
  }
};

export const assertDOMCaretExpectation = async (
  root: EditorRoot,
  expected: { offset: number; text: string }
) => {
  await expect
    .poll(() =>
      root.evaluate((element: HTMLElement) => {
        const rootNode = element.getRootNode() as Document | ShadowRoot;
        const selection =
          'getSelection' in rootNode
            ? rootNode.getSelection()
            : element.ownerDocument.getSelection();

        return {
          anchorOffset: selection?.anchorOffset ?? null,
          anchorText: selection?.anchorNode?.textContent ?? null,
          insideRoot: Boolean(
            selection?.anchorNode &&
            selection.focusNode &&
            element.contains(selection.anchorNode) &&
            element.contains(selection.focusNode)
          ),
          isCollapsed: selection?.isCollapsed ?? null,
          isTextNode: selection?.anchorNode?.nodeType === Node.TEXT_NODE,
        };
      })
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
export const takeDOMSelectionSnapshot = async (
  page: Page
): Promise<DOMSelectionSnapshot | null> =>
  page.evaluate(() => {
    const selection = window.getSelection();

    if (!selection || selection.rangeCount === 0) {
      return null;
    }

    return {
      anchorNodeText: selection.anchorNode?.textContent ?? null,
      anchorOffset: selection.anchorOffset,
      focusNodeText: selection.focusNode?.textContent ?? null,
      focusOffset: selection.focusOffset,
    };
  });

export const takeDOMSelectionSnapshotForRoot = async (
  root: EditorRoot
): Promise<DOMSelectionSnapshot | null> =>
  root.evaluate((element: HTMLElement) => {
    const rootNode = element.getRootNode() as Document | ShadowRoot;
    const selection =
      'getSelection' in rootNode
        ? rootNode.getSelection()
        : element.ownerDocument.getSelection();

    if (!selection || selection.rangeCount === 0) {
      return null;
    }

    if (
      !element.contains(selection.anchorNode) ||
      !element.contains(selection.focusNode)
    ) {
      return null;
    }

    return {
      anchorNodeText: selection.anchorNode?.textContent ?? null,
      anchorOffset: selection.anchorOffset,
      focusNodeText: selection.focusNode?.textContent ?? null,
      focusOffset: selection.focusOffset,
    };
  });

const takeResolvedDOMSelectionSnapshotForRoot = async (
  root: EditorRoot
): Promise<SelectionSnapshot | null> =>
  root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      const handle = (element as Record<string, any>)[key];
      const selection = handle?.getDOMSelection?.();

      if (!selection) {
        return null;
      }

      return {
        anchor: {
          offset: selection.anchor.offset,
          path: [...selection.anchor.path],
        },
        focus: {
          offset: selection.focus.offset,
          path: [...selection.focus.path],
        },
      };
    },
    { key: BROWSER_HANDLE_KEY }
  );

export const takeDOMSelectionLocationSnapshotForRoot = async (
  root: EditorRoot
): Promise<DOMSelectionLocationSnapshot | null> =>
  root.evaluate((element: HTMLElement) => {
    const rootNode = element.getRootNode() as Document | ShadowRoot;
    const selection =
      'getSelection' in rootNode
        ? rootNode.getSelection()
        : element.ownerDocument.getSelection();

    if (!selection?.anchorNode || !element.contains(selection.anchorNode)) {
      return null;
    }

    const { anchorNode } = selection;
    const anchorElement =
      anchorNode.nodeType === Node.TEXT_NODE
        ? anchorNode.parentElement
        : anchorNode instanceof HTMLElement
          ? anchorNode
          : null;
    const textElement = anchorElement?.closest('[data-editor-node="text"]');
    const directAnchorPath = textElement?.getAttribute('data-editor-path');
    const anchorPath = directAnchorPath
      ? directAnchorPath.split(',').filter(Boolean).map(Number)
      : (() => {
          const nodeKey = textElement?.getAttribute('data-editor-node-key');
          const handle = (element as Record<string, any>)
            .__EDITOR_BROWSER_HANDLE__;
          const resolved = nodeKey ? handle?.getPathByNodeKey?.(nodeKey) : null;

          return Array.isArray(resolved) ? resolved : undefined;
        })();

    return {
      anchorOffset: selection.anchorOffset ?? null,
      anchorPath: anchorPath ?? null,
      anchorText: anchorNode.textContent ?? null,
      isCollapsed: selection.isCollapsed ?? null,
    };
  });

/** Capture the current editor model selection from a Playwright page. */
export const takeSelectionSnapshot = async (
  page: Page
): Promise<SelectionSnapshot | null> =>
  page.evaluate(
    ({ key }) => {
      const root = document.querySelector('[data-editor="true"]');

      if (!root) {
        return null;
      }

      const handle = (root as Record<string, any>)[key];

      if (handle?.getSelection) {
        return handle.getSelection();
      }
      const selection = window.getSelection();

      if (!selection || selection.rangeCount === 0) {
        return null;
      }

      const getTextSegments = (owner: Element) =>
        Array.from(
          owner.querySelectorAll(
            '[data-editor-string], [data-editor-zero-width]'
          )
        ).map((segment) => {
          const leafNode = segment.firstChild;
          const domLength = leafNode?.textContent?.length ?? 0;
          const attr = segment.getAttribute('data-editor-length');
          const trueLength =
            attr == null ? domLength : Number.parseInt(attr, 10);

          return {
            domLength,
            segment,
            trueLength,
          };
        });
      const findZeroWidthMarker = (node: Node | null) => {
        const element =
          node?.nodeType === 1 ? (node as Element) : node?.parentElement;

        return element?.closest('[data-editor-zero-width]') ?? null;
      };
      const toEditorOffset = (node: Node | null, offset: number) => {
        const owner =
          node?.nodeType === 1
            ? (node as Element).closest('[data-editor-node="text"]')
            : node?.parentElement?.closest('[data-editor-node="text"]');
        const segment =
          node?.nodeType === 1
            ? (node as Element).closest(
                '[data-editor-string], [data-editor-zero-width]'
              )
            : node?.parentElement?.closest(
                '[data-editor-string], [data-editor-zero-width]'
              );

        const isZeroWidth = Boolean(findZeroWidthMarker(node));
        const localOffset = isZeroWidth ? 0 : offset;

        if (!owner) {
          return localOffset;
        }
        if (!isZeroWidth && node?.nodeType === Node.ELEMENT_NODE) {
          const range = owner.ownerDocument.createRange();

          range.setStart(owner, 0);
          range.setEnd(
            node,
            Math.max(0, Math.min(offset, node.childNodes.length))
          );

          return range.toString().replaceAll('\uFEFF', '').length;
        }
        if (!segment) return localOffset;

        const segments = getTextSegments(owner);
        const segmentIndex = segments.findIndex(
          (entry) => entry.segment === segment
        );

        if (segmentIndex <= 0) {
          return localOffset;
        }

        return (
          segments
            .slice(0, segmentIndex)
            .reduce((total, entry) => total + entry.trueLength, 0) + localOffset
        );
      };
      const getPath = (node: Node | null) => {
        const owner =
          node?.nodeType === 1
            ? (node as Element).closest('[data-editor-node="text"]')
            : node?.parentElement?.closest('[data-editor-node="text"]');

        if (!owner) {
          throw new Error('Cannot resolve selection to a editor text node');
        }

        if (!root.contains(owner)) {
          throw new Error('Selection text node is outside the editor root');
        }

        const pathAttribute = owner.getAttribute('data-editor-path');

        if (pathAttribute) {
          const path = pathAttribute
            .split(',')
            .map((part) => Number.parseInt(part, 10));

          if (path.some((part) => !Number.isInteger(part))) {
            throw new Error('Invalid editor DOM path');
          }

          return path;
        }

        const nodeKey = owner.getAttribute('data-editor-node-key');
        const resolved = nodeKey ? handle?.getPathByNodeKey?.(nodeKey) : null;

        if (!Array.isArray(resolved) || !resolved.every(Number.isInteger)) {
          throw new Error('Cannot resolve selection to a editor DOM path');
        }

        return resolved;
      };

      return {
        anchor: {
          path: getPath(selection.anchorNode),
          offset: toEditorOffset(selection.anchorNode, selection.anchorOffset),
        },
        focus: {
          path: getPath(selection.focusNode),
          offset: toEditorOffset(selection.focusNode, selection.focusOffset),
        },
      };
    },
    { key: BROWSER_HANDLE_KEY }
  );

export const takeSelectionSnapshotForRoot = async (
  root: EditorRoot
): Promise<SelectionSnapshot | null> =>
  root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      const handle = (element as Record<string, any>)[key];

      if (handle?.getSelection) {
        return handle.getSelection();
      }

      const rootNode = element.getRootNode() as Document | ShadowRoot;
      const selection =
        'getSelection' in rootNode
          ? rootNode.getSelection()
          : element.ownerDocument.getSelection();

      if (!selection || selection.rangeCount === 0) {
        return null;
      }

      if (
        !element.contains(selection.anchorNode) ||
        !element.contains(selection.focusNode)
      ) {
        return null;
      }

      const getTextSegments = (owner: Element) =>
        Array.from(
          owner.querySelectorAll(
            '[data-editor-string], [data-editor-zero-width]'
          )
        ).map((segment) => {
          const leafNode = segment.firstChild;
          const domLength = leafNode?.textContent?.length ?? 0;
          const attr = segment.getAttribute('data-editor-length');
          const trueLength =
            attr == null ? domLength : Number.parseInt(attr, 10);

          return {
            domLength,
            segment,
            trueLength,
          };
        });

      const findZeroWidthMarker = (node: Node | null) => {
        const markerElement =
          node?.nodeType === 1 ? (node as Element) : node?.parentElement;

        return markerElement?.closest('[data-editor-zero-width]') ?? null;
      };

      const toEditorOffset = (node: Node | null, offset: number) => {
        const owner =
          node?.nodeType === 1
            ? (node as Element).closest('[data-editor-node="text"]')
            : node?.parentElement?.closest('[data-editor-node="text"]');
        const segment =
          node?.nodeType === 1
            ? (node as Element).closest(
                '[data-editor-string], [data-editor-zero-width]'
              )
            : node?.parentElement?.closest(
                '[data-editor-string], [data-editor-zero-width]'
              );

        const isZeroWidth = Boolean(findZeroWidthMarker(node));
        const localOffset = isZeroWidth ? 0 : offset;

        if (!owner) {
          return localOffset;
        }
        if (!isZeroWidth && node?.nodeType === Node.ELEMENT_NODE) {
          const range = owner.ownerDocument.createRange();

          range.setStart(owner, 0);
          range.setEnd(
            node,
            Math.max(0, Math.min(offset, node.childNodes.length))
          );

          return range.toString().replaceAll('\uFEFF', '').length;
        }
        if (!segment) return localOffset;

        const segments = getTextSegments(owner);
        const segmentIndex = segments.findIndex(
          (entry) => entry.segment === segment
        );

        if (segmentIndex <= 0) {
          return localOffset;
        }

        return (
          segments
            .slice(0, segmentIndex)
            .reduce((total, entry) => total + entry.trueLength, 0) + localOffset
        );
      };

      const getPath = (node: Node | null) => {
        const owner =
          node?.nodeType === 1
            ? (node as Element).closest('[data-editor-node="text"]')
            : node?.parentElement?.closest('[data-editor-node="text"]');

        if (!owner) {
          throw new Error('Cannot resolve selection to a editor text node');
        }

        if (!element.contains(owner)) {
          throw new Error('Selection text node is outside the editor root');
        }

        const pathAttribute = owner.getAttribute('data-editor-path');

        if (pathAttribute) {
          const path = pathAttribute
            .split(',')
            .map((part) => Number.parseInt(part, 10));

          if (path.some((part) => !Number.isInteger(part))) {
            throw new Error('Invalid editor DOM path');
          }

          return path;
        }

        const nodeKey = owner.getAttribute('data-editor-node-key');
        const resolved = nodeKey ? handle?.getPathByNodeKey?.(nodeKey) : null;

        if (!Array.isArray(resolved) || !resolved.every(Number.isInteger)) {
          throw new Error('Cannot resolve selection to a editor DOM path');
        }

        return resolved;
      };

      return {
        anchor: {
          path: getPath(selection.anchorNode),
          offset: toEditorOffset(selection.anchorNode, selection.anchorOffset),
        },
        focus: {
          path: getPath(selection.focusNode),
          offset: toEditorOffset(selection.focusNode, selection.focusOffset),
        },
      };
    },
    { key: BROWSER_HANDLE_KEY }
  );

export const waitForSelectionSync = async (
  root: Locator,
  expectedSelection?: SelectionSnapshot,
  options: Readonly<{ allowMissingNativeSelection?: boolean }> = {}
) => {
  const readSyncState = () =>
    root.evaluate(
      (
        element: HTMLElement,
        {
          allowMissingNativeSelection,
          expectedSelection: innerExpectedSelection,
          key,
        }: {
          allowMissingNativeSelection: boolean;
          expectedSelection?: SelectionSnapshot;
          key: string;
        }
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
        const rootNode = element.getRootNode() as Document | ShadowRoot;
        const selection =
          'getSelection' in rootNode
            ? rootNode.getSelection()
            : element.ownerDocument.getSelection();
        const nativeSelectionInRoot = Boolean(
          selection?.rangeCount &&
          selection.anchorNode &&
          selection.focusNode &&
          element.contains(selection.anchorNode) &&
          element.contains(selection.focusNode)
        );
        const getNativeSelectionSnapshot = () => {
          if (
            !selection?.rangeCount ||
            !selection.anchorNode ||
            !selection.focusNode ||
            !element.contains(selection.anchorNode) ||
            !element.contains(selection.focusNode)
          ) {
            return null;
          }

          const getTextSegments = (owner: Element) =>
            Array.from(
              owner.querySelectorAll(
                '[data-editor-string], [data-editor-zero-width]'
              )
            ).map((segment) => {
              const leafNode = segment.firstChild;
              const domLength = leafNode?.textContent?.length ?? 0;
              const attr = segment.getAttribute('data-editor-length');
              const trueLength =
                attr == null ? domLength : Number.parseInt(attr, 10);

              return {
                segment,
                trueLength,
              };
            });

          const findZeroWidthMarker = (node: Node | null) => {
            const markerElement =
              node?.nodeType === 1 ? (node as Element) : node?.parentElement;

            return markerElement?.closest('[data-editor-zero-width]') ?? null;
          };

          const toEditorOffset = (node: Node | null, offset: number) => {
            const owner =
              node?.nodeType === 1
                ? (node as Element).closest('[data-editor-node="text"]')
                : node?.parentElement?.closest('[data-editor-node="text"]');
            const segment =
              node?.nodeType === 1
                ? (node as Element).closest(
                    '[data-editor-string], [data-editor-zero-width]'
                  )
                : node?.parentElement?.closest(
                    '[data-editor-string], [data-editor-zero-width]'
                  );

            const isZeroWidth = Boolean(findZeroWidthMarker(node));
            const localOffset = isZeroWidth ? 0 : offset;

            if (!owner) {
              return localOffset;
            }
            if (!isZeroWidth && node?.nodeType === Node.ELEMENT_NODE) {
              const range = owner.ownerDocument.createRange();

              range.setStart(owner, 0);
              range.setEnd(
                node,
                Math.max(0, Math.min(offset, node.childNodes.length))
              );

              return range.toString().replaceAll('\uFEFF', '').length;
            }
            if (!segment) return localOffset;

            const segments = getTextSegments(owner);
            const segmentIndex = segments.findIndex(
              (entry) => entry.segment === segment
            );

            if (segmentIndex <= 0) {
              return localOffset;
            }

            return (
              segments
                .slice(0, segmentIndex)
                .reduce((total, entry) => total + entry.trueLength, 0) +
              localOffset
            );
          };

          const getPath = (node: Node | null) => {
            const owner =
              node?.nodeType === 1
                ? (node as Element).closest('[data-editor-node="text"]')
                : node?.parentElement?.closest('[data-editor-node="text"]');

            if (!owner || !element.contains(owner)) {
              return null;
            }

            const direct = owner.getAttribute('data-editor-path');
            const path = direct
              ? direct.split(',').map((part) => Number.parseInt(part, 10))
              : (() => {
                  const nodeKey = owner.getAttribute('data-editor-node-key');
                  const resolved = nodeKey
                    ? handle?.getPathByNodeKey?.(nodeKey)
                    : null;

                  return Array.isArray(resolved) ? resolved : undefined;
                })();

            return path?.every(Number.isInteger) ? path : null;
          };

          const anchorPath = getPath(selection.anchorNode);
          const focusPath = getPath(selection.focusNode);

          if (!anchorPath || !focusPath) {
            return null;
          }

          return {
            anchor: {
              offset: toEditorOffset(
                selection.anchorNode,
                selection.anchorOffset
              ),
              path: anchorPath,
            },
            focus: {
              offset: toEditorOffset(
                selection.focusNode,
                selection.focusOffset
              ),
              path: focusPath,
            },
          };
        };

        const handle = (element as Record<string, any>)[key];
        const handleSelection =
          typeof handle?.getSelection === 'function'
            ? handle.getSelection()
            : null;
        const viewSelection = handle?.getViewSelection?.();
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
          typeof handle?.getDOMSelection === 'function'
            ? handle.getDOMSelection()
            : getNativeSelectionSnapshot();
        const hasProjectedSelectionMarkers = !!element.querySelector(
          '[data-editor-view-selection="true"]'
        );
        const modelBackedSelection =
          element.getAttribute('data-editor-viewport-selection') ===
            'viewport-backed' ||
          hasProjectedSelectionMarkers ||
          handle?.getInputState?.()?.modelOwnedDOMCoverageSelection === true;
        const projectedSelectionMatches = (
          candidateSelection: SelectionSnapshot
        ) =>
          !hasProjectedSelectionMarkers ||
          selectionsEqual(projectedSelection, candidateSelection);
        const missingNativeSelectionAccepted =
          allowMissingNativeSelection &&
          !nativeSelectionInRoot &&
          (!innerExpectedSelection ||
            (!!handle?.getSelection &&
              selectionsEqual(handleSelection, innerExpectedSelection) &&
              (!modelBackedSelection ||
                projectedSelectionMatches(innerExpectedSelection))));
        const synced = missingNativeSelectionAccepted
          ? true
          : innerExpectedSelection
            ? handle?.getSelection
              ? selectionsEqual(handleSelection, innerExpectedSelection) &&
                (modelBackedSelection ||
                  selectionsEqual(nativeSelection, innerExpectedSelection)) &&
                (!modelBackedSelection ||
                  projectedSelectionMatches(innerExpectedSelection))
              : selectionsEqual(nativeSelection, innerExpectedSelection)
            : handle?.getSelection
              ? modelBackedSelection
                ? !!handleSelection &&
                  projectedSelectionMatches(handleSelection)
                : nativeSelection
                  ? selectionsEqual(handleSelection, nativeSelection)
                  : handleSelection === null && !nativeSelectionInRoot
              : nativeSelection !== null;

        return {
          expectedSelection: innerExpectedSelection,
          handleSelection,
          hasProjectedSelectionMarkers,
          modelBackedSelection,
          nativeSelection,
          nativeSelectionInRoot,
          projectedSelection,
          synced,
        };
      },
      {
        allowMissingNativeSelection:
          options.allowMissingNativeSelection ?? false,
        expectedSelection,
        key: BROWSER_HANDLE_KEY,
      }
    );

  const initialState = await readSyncState().catch(() => null);

  if (initialState?.synced) {
    return;
  }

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
  // Sandboxed iframes without allow-scripts block rAF callbacks inside root.evaluate.
  await root.page().evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      })
  );
};
