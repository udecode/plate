import { BROWSER_HANDLE_KEY } from './constants';
import { takeDisplayedSelectionSnapshotForRoot } from './displayed-selection';
import { getRenderedBlockDOMShapes } from './dom-shape';
import { getBlockTexts, getSelectedText } from './dom-text';
import { evaluateHarnessHandle } from './handle';
import { getFocusOwnerSnapshot } from './selection-geometry';
import {
  takeDOMSelectionSnapshotForRoot,
  takeSelectionSnapshotForRoot,
} from './selection-snapshots';
import type {
  BrowserEditorHarness,
  BrowserKernelTraceEntry,
  EditorRoot,
  EditorSnapshot,
} from './types';

export const createEditorGet = (
  root: EditorRoot
): BrowserEditorHarness['get'] => ({
  modelText: async () => evaluateHarnessHandle(root, 'getText'),
  modelBlockText: async (index) =>
    evaluateHarnessHandle(
      root,
      'getBlockText',
      [index],
      'This editor surface does not expose getBlockText'
    ),
  modelBlockTexts: async () =>
    evaluateHarnessHandle(
      root,
      'getBlockTexts',
      [],
      'This editor surface does not expose getBlockTexts'
    ),
  modelValue: async () =>
    evaluateHarnessHandle(
      root,
      'getValue',
      [],
      'This editor surface does not expose getValue'
    ),
  text: async () => root.evaluate((element) => element.textContent ?? ''),
  blockTexts: async () => getBlockTexts(root),
  renderedDOMShape: async () => getRenderedBlockDOMShapes(root),
  selectedText: async () => getSelectedText(root),
  displayedSelection: async () => takeDisplayedSelectionSnapshotForRoot(root),
  html: async () => root.evaluate((element) => element.innerHTML),
  selection: async () => takeSelectionSnapshotForRoot(root),
  domSelection: async () => takeDOMSelectionSnapshotForRoot(root),
  focusOwner: async () => getFocusOwnerSnapshot(root),
  kernelTrace: async () =>
    root.evaluate(
      (element, { key }: { key: string }) => {
        const handle = (element as Record<string, any>)[key];

        return handle?.getKernelTrace ? handle.getKernelTrace() : [];
      },
      { key: BROWSER_HANDLE_KEY }
    ) as Promise<BrowserKernelTraceEntry[]>,
  history: async () =>
    root.evaluate(
      (element, { key }: { key: string }) => {
        const handle = (element as Record<string, any>)[key];

        return handle?.getHistory ? handle.getHistory() : null;
      },
      { key: BROWSER_HANDLE_KEY }
    ),
  lastCommit: async () =>
    root.evaluate(
      (element, { key }: { key: string }) => {
        const handle = (element as Record<string, any>)[key];

        return handle?.getLastCommit ? handle.getLastCommit() : null;
      },
      { key: BROWSER_HANDLE_KEY }
    ),
  lastPasteVersion: async () =>
    root.evaluate(
      (element, { key }: { key: string }) =>
        (element as Record<string, any>)[key]?.getLastPasteVersion?.(),
      { key: BROWSER_HANDLE_KEY }
    ),
  placeholderShape: async (selector = '[data-editor-zero-width]') =>
    root.evaluate((element, target: string) => {
      const zeroWidth = element.querySelector(target);

      return zeroWidth
        ? {
            hasBr: !!zeroWidth.querySelector('br'),
            hasFEFF: zeroWidth.textContent?.includes('﻿') ?? false,
            kind: zeroWidth.getAttribute('data-editor-zero-width'),
          }
        : null;
    }, selector),
});

const snapshotEditorFromRoot = (
  root: EditorRoot
): Promise<EditorSnapshot & { history: unknown }> =>
  root.evaluate(
    (
      element: HTMLElement,
      { key }: { key: string }
    ): EditorSnapshot & { history: unknown } => {
      const handle = (element as Record<string, any>)[key];
      const rootNode = element.getRootNode() as Document | ShadowRoot;
      const rootSelection =
        'getSelection' in rootNode
          ? rootNode.getSelection()
          : element.ownerDocument.getSelection();
      const normalizeText = (value: string) => value.replace(/\uFEFF/g, '');
      const text = element.textContent ?? '';

      const allElements = Array.from(
        element.querySelectorAll('[data-editor-node="element"]')
      );
      const isTopLevelBlock = (block: Element) => {
        for (
          let node = block.parentElement;
          node && node !== element;
          node = node.parentElement
        ) {
          if (node.matches('[data-editor-node="element"]')) return false;
        }
        return true;
      };
      const blockTexts = allElements.filter(isTopLevelBlock).map((block) => {
        const logicalBlock = block.cloneNode(true) as Element;

        logicalBlock
          .querySelectorAll('[data-editor-string][data-editor-length]')
          .forEach((string) => {
            const length = Number.parseInt(
              string.getAttribute('data-editor-length') ?? '',
              10
            );

            if (Number.isFinite(length)) {
              string.textContent = (string.textContent ?? '').slice(0, length);
            }
          });

        return normalizeText(logicalBlock.textContent ?? '');
      });

      const countLineBoxes = (block: Element) => {
        const range = block.ownerDocument.createRange();

        range.selectNodeContents(block);

        const tops = new Set<number>();

        for (const rect of Array.from(range.getClientRects())) {
          if (rect.width === 0 && rect.height === 0) {
            continue;
          }

          tops.add(Math.round(rect.top));
        }

        return tops.size;
      };
      const renderedBlocks = allElements
        .filter((block) => {
          if (block.closest('[data-editor-node="value"]') !== element) {
            return false;
          }
          const parentElement = block.parentElement?.closest(
            '[data-editor-node="element"]'
          );

          return (
            !parentElement ||
            parentElement.closest('[data-editor-node="value"]') !== element
          );
        })
        .map((block, index) => {
          const textContent = normalizeText(block.textContent ?? '');
          const innerText = normalizeText(
            block instanceof HTMLElement
              ? (block.innerText ?? block.textContent ?? '')
              : (block.textContent ?? '')
          );
          const zeroWidthNodes = Array.from(
            block.querySelectorAll('[data-editor-zero-width]')
          ).map((zeroWidth, zeroWidthIndex) => ({
            hasBr: !!zeroWidth.querySelector('br'),
            hasFEFF: zeroWidth.textContent?.includes('\uFEFF') ?? false,
            html: zeroWidth.innerHTML,
            index: zeroWidthIndex,
            kind: zeroWidth.getAttribute('data-editor-zero-width'),
            length: zeroWidth.getAttribute('data-editor-length'),
            textContent: zeroWidth.textContent ?? '',
          }));

          return {
            index,
            innerText,
            lineBoxCount: countLineBoxes(block),
            textContent,
            unexpectedZeroWidthBreaks: zeroWidthNodes.filter(
              (zeroWidth) => textContent !== '' && zeroWidth.hasBr
            ),
            zeroWidthNodes,
          };
        });

      const selectedText = normalizeText(rootSelection?.toString() ?? '');
      const selectionInRoot = Boolean(
        rootSelection &&
        rootSelection.rangeCount > 0 &&
        element.contains(rootSelection.anchorNode) &&
        element.contains(rootSelection.focusNode)
      );
      const domSelection =
        selectionInRoot && rootSelection
          ? {
              anchorNodeText: rootSelection.anchorNode?.textContent ?? null,
              anchorOffset: rootSelection.anchorOffset,
              focusNodeText: rootSelection.focusNode?.textContent ?? null,
              focusOffset: rootSelection.focusOffset,
            }
          : null;

      const selection = (() => {
        if (handle?.getSelection) {
          return handle.getSelection();
        }
        if (!selectionInRoot || !rootSelection) {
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
              .reduce((total, entry) => total + entry.trueLength, 0) +
            localOffset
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
            offset: toEditorOffset(
              rootSelection.anchorNode,
              rootSelection.anchorOffset
            ),
            path: getPath(rootSelection.anchorNode),
          },
          focus: {
            offset: toEditorOffset(
              rootSelection.focusNode,
              rootSelection.focusOffset
            ),
            path: getPath(rootSelection.focusNode),
          },
        };
      })();

      const activeElement =
        'activeElement' in rootNode
          ? rootNode.activeElement
          : element.ownerDocument.activeElement;
      const focusOwner = (() => {
        if (!activeElement) {
          return {
            isContentEditable: false,
            kind: 'none' as const,
            role: null,
            tagName: null,
            testId: null,
          };
        }

        const htmlActive =
          activeElement instanceof HTMLElement ? activeElement : null;
        const isContentEditable = htmlActive?.isContentEditable ?? false;
        const base = {
          isContentEditable,
          role: htmlActive?.getAttribute('role') ?? null,
          tagName: activeElement.tagName?.toLowerCase() ?? null,
          testId: htmlActive?.getAttribute('data-testid') ?? null,
        };

        if (activeElement === element) {
          return { ...base, kind: 'editor' as const };
        }
        if (!element.contains(activeElement)) {
          return { ...base, kind: 'outside' as const };
        }

        return {
          ...base,
          kind: isContentEditable
            ? ('contenteditable' as const)
            : ('internal-control' as const),
        };
      })();

      const kernelTrace: BrowserKernelTraceEntry[] = handle?.getKernelTrace
        ? handle.getKernelTrace()
        : [];
      const history = handle?.getHistory ? handle.getHistory() : null;
      const lastCommit = handle?.getLastCommit ? handle.getLastCommit() : null;
      const zeroWidth = element.querySelector('[data-editor-zero-width]');
      const placeholderShape = zeroWidth
        ? {
            hasBr: !!zeroWidth.querySelector('br'),
            hasFEFF: zeroWidth.textContent?.includes('\uFEFF') ?? false,
            kind: zeroWidth.getAttribute('data-editor-zero-width'),
          }
        : null;

      return {
        blockTexts,
        domSelection,
        focusOwner,
        history,
        kernelTrace,
        lastCommit,
        placeholderShape,
        renderedBlocks,
        selectedText,
        selection,
        text,
      };
    },
    { key: BROWSER_HANDLE_KEY }
  );

export const snapshotEditor = async (
  target: EditorRoot | BrowserEditorHarness['get']
) => {
  if ('evaluate' in target) {
    return snapshotEditorFromRoot(target);
  }

  const [
    text,
    blockTexts,
    renderedBlocks,
    selectedText,
    selection,
    domSelection,
    focusOwner,
    kernelTrace,
    history,
    lastCommit,
    placeholderShape,
  ] = await Promise.all([
    target.text(),
    target.blockTexts(),
    target.renderedDOMShape(),
    target.selectedText(),
    target.selection(),
    target.domSelection(),
    target.focusOwner(),
    target.kernelTrace(),
    target.history(),
    target.lastCommit(),
    target.placeholderShape(),
  ]);

  return {
    blockTexts,
    domSelection,
    focusOwner,
    history,
    kernelTrace,
    lastCommit,
    placeholderShape,
    renderedBlocks,
    selectedText,
    selection,
    text,
  };
};
