import type { Locator } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import { BROWSER_HANDLE_KEY } from './constants';
import {
  scrollTextPathIntoViewAndCheckMaterialized,
  waitForTextPathMaterialized,
} from './materialization';
import { setDOMSelection, setSelection } from './selection-actions';
import { waitForHandleSelection } from './selection-anchors';
import {
  setSelectionWithHandle,
  waitForSelectionRange,
} from './selection-handle';
import { waitForSelectionSync } from './selection-snapshots';
import type {
  BrowserDOMPathOptions,
  BrowserTextPathRangeClickOptions,
  SelectionPoint,
} from './types';

export {
  mutateTextDOM,
  waitForPendingNativeTextInputRepair,
} from './dom-text-mutation';

const toPagePoint = async (
  root: Locator,
  point: { isTopFrame?: boolean; x: number; y: number }
) => {
  if (point.isTopFrame) return point;
  const frameRect = await root.evaluate((element: HTMLElement) => {
    const view = element.ownerDocument.defaultView;
    if (!view || view === view.top) return null;
    const rect = element.getBoundingClientRect();
    return {
      height: rect.height,
      width: rect.width,
      x: rect.left,
      y: rect.top,
    };
  });
  if (!frameRect) return point;
  const box = await root.boundingBox();
  if (!box) throw new Error('Missing editor box');
  return {
    x: box.x + ((point.x - frameRect.x) * box.width) / frameRect.width,
    y: box.y + ((point.y - frameRect.y) * box.height) / frameRect.height,
  };
};

export const clickLocatorFast = async (locator: Locator): Promise<void> => {
  const point = await locator
    .evaluate((element: Element) => {
      if (!(element instanceof HTMLElement)) return null;
      if ((element as HTMLButtonElement).disabled) return null;
      if (element.getAttribute('aria-disabled') === 'true') return null;
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const doc = element.ownerDocument;
      const view = doc.defaultView;
      if (!view || view !== view.top) return null;
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (x <= 0 || y <= 0 || x >= view.innerWidth || y >= view.innerHeight) {
        return null;
      }
      const hit = doc.elementFromPoint(x, y);
      if (!hit || (hit !== element && !element.contains(hit))) return null;
      return { x, y };
    })
    .catch(() => null);

  if (point) {
    await locator.page().mouse.click(point.x, point.y);
    return;
  }

  await locator.click();
};

export const clickTextOffset = async (
  root: Locator,
  path: number[],
  offset: number,
  options: { clickCount?: number; waitForSelectionSync?: boolean } = {}
) => {
  const point = await evaluateBrowserOp(root, {
    offset,
    op: 'clickTextOffsetPoint',
    path,
  });
  const readClickPointState = () =>
    root.evaluate(
      (
        element: HTMLElement,
        {
          innerPoint,
          key,
        }: { innerPoint: { x: number; y: number }; key: string }
      ) => {
        const handle = (element as Record<string, any>)[key];
        const readNodePath = (node: Element | null | undefined) => {
          if (!node) return null;
          const direct = node.getAttribute('data-editor-path');
          if (direct) return direct;
          const nodeKey = node.getAttribute('data-editor-node-key');
          const resolved = nodeKey ? handle?.getPathByNodeKey?.(nodeKey) : null;
          return Array.isArray(resolved) ? resolved.join(',') : null;
        };
        const describeElement = (node: Element | null) =>
          node
            ? {
                ariaLabel: node.getAttribute('aria-label'),
                editorNode: node.getAttribute('data-editor-node'),
                path: readNodePath(node),
                role: node.getAttribute('role'),
                tagName: node.tagName,
                text: node.textContent?.slice(0, 80) ?? '',
              }
            : null;
        const documentWithCaret = element.ownerDocument as Document & {
          caretPositionFromPoint?: (
            x: number,
            y: number
          ) => { offset: number; offsetNode: Node } | null;
          caretRangeFromPoint?: (x: number, y: number) => Range | null;
        };
        const caretPosition = documentWithCaret.caretPositionFromPoint?.(
          innerPoint.x,
          innerPoint.y
        );
        const caretRange =
          caretPosition == null
            ? documentWithCaret.caretRangeFromPoint?.(
                innerPoint.x,
                innerPoint.y
              )
            : null;
        const caretNode =
          caretPosition?.offsetNode ?? caretRange?.startContainer ?? null;
        const caretOffset =
          caretPosition?.offset ?? caretRange?.startOffset ?? null;
        const owner =
          caretNode?.nodeType === 1
            ? (caretNode as Element).closest('[data-editor-node="text"]')
            : caretNode?.parentElement?.closest('[data-editor-node="text"]');
        const parsedPath = readNodePath(owner)
          ?.split(',')
          .map((part) => Number.parseInt(part, 10));

        return {
          caret:
            caretNode && caretOffset != null
              ? {
                  offset: caretOffset,
                  ownerText: owner?.textContent?.slice(0, 80) ?? null,
                  path: parsedPath?.every(Number.isInteger) ? parsedPath : null,
                }
              : null,
          hit: describeElement(
            element.ownerDocument.elementFromPoint(innerPoint.x, innerPoint.y)
          ),
          point: innerPoint,
        };
      },
      { innerPoint: point, key: BROWSER_HANDLE_KEY }
    );

  const pagePoint = await toPagePoint(root, point);
  const { clickCount } = options;

  if (clickCount === 2) {
    await root.page().mouse.dblclick(pagePoint.x, pagePoint.y);
  } else {
    await root.page().mouse.click(pagePoint.x, pagePoint.y, { clickCount });
  }
  if (options.waitForSelectionSync ?? true) {
    const isSingleClick = (clickCount ?? 1) === 1;
    await waitForSelectionSync(
      root,
      isSingleClick
        ? { anchor: { offset, path }, focus: { offset, path } }
        : undefined
    ).catch(async (error: unknown) => {
      const clickPointState = await readClickPointState().catch(
        (stateError: unknown) => ({
          error:
            stateError instanceof Error
              ? stateError.message
              : String(stateError),
        })
      );
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nClick point state:\n${JSON.stringify(clickPointState, null, 2)}`
      );
    });
  }
};

export const collapseDOMAtTextPath = async (
  root: Locator,
  point: SelectionPoint,
  options: BrowserDOMPathOptions = {}
) => {
  const fast = await evaluateBrowserOp(root, {
    align: options.align,
    op: 'collapseDOMAtTextPath',
    point,
  }).catch(() => null);

  if (fast?.done) {
    return;
  }

  const selection = { anchor: point, focus: point };

  if (
    !fast?.materialized &&
    !(await scrollTextPathIntoViewAndCheckMaterialized(
      root,
      point.path,
      options
    )) &&
    !(await setSelectionWithHandle(root, selection))
  ) {
    await setSelection(root, selection);
  }

  if (!fast?.materialized) {
    await waitForTextPathMaterialized(root, point.path, options);
  }

  if (!(await setSelectionWithHandle(root, selection))) {
    await setSelection(root, selection);
  }

  await root.evaluate((element: HTMLElement) => {
    element.focus({ preventScroll: true });
  });

  if (!(await setDOMSelection(root, selection))) {
    throw new Error(`Missing DOM text node for ${point.path.join('.')}`);
  }

  await root.evaluate(
    (element: HTMLElement, { key }: { key: string }) => {
      (element as Record<string, any>)[key]?.importDOMSelection?.();
    },
    { key: BROWSER_HANDLE_KEY }
  );
  await waitForHandleSelection(root, selection);
  await waitForSelectionRange(root);
};

export const clickTextPathRange = async (
  root: Locator,
  {
    align,
    endOffset,
    path,
    startOffset,
    timeoutMs,
    xAffinity = 'start',
  }: BrowserTextPathRangeClickOptions
) => {
  if (startOffset >= endOffset) {
    throw new Error('clickTextPathRange expects startOffset < endOffset');
  }

  await waitForTextPathMaterialized(root, path, { align, timeoutMs });

  const point = await evaluateBrowserOp(root, {
    endOffset,
    op: 'clickTextPathRangePoint',
    path,
    startOffset,
    xAffinity,
  });
  const pagePoint = await toPagePoint(root, point);
  await root.page().mouse.click(pagePoint.x, pagePoint.y);
};
