import type { Page } from '@playwright/test';

import { BROWSER_HANDLE_KEY } from './constants';
import type {
  BrowserDisplayedSelectionSnapshot,
  BrowserKernelTraceEntry,
  BrowserTextPathRangeClickOptions,
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshot,
  EditorRoot,
  EditorSnapshot,
  FocusOwnerSnapshot,
  PlaceholderShape,
  RenderedBlockDOMShapeSnapshot,
  SelectionPoint,
  SelectionSnapshot,
} from './types';

export type RootInteractionState = {
  hasDOMSelection: boolean;
  hasSelectionHandle: boolean;
  hasUsableKeyboardFocus: boolean;
};

export type SelectionSyncState = {
  expectedSelection: SelectionSnapshot | undefined;
  handleSelection: SelectionSnapshot | null;
  hasProjectedSelectionMarkers: boolean;
  modelBackedSelection: boolean;
  nativeSelection: SelectionSnapshot | null;
  nativeSelectionInRoot: boolean;
  projectedSelection: SelectionSnapshot | null;
  synced: boolean;
};

type FastFocusResult = {
  dispatched?: boolean;
  done: boolean;
  focused: boolean;
  interactionState: RootInteractionState | null;
  selectionBeforeFocus: SelectionSnapshot | null;
};

type FastSelectResult = {
  done: boolean;
  selected: boolean;
  supportsRootScoped: boolean;
};

type FastSelectAllResult = {
  done: boolean;
  expectedSelection: SelectionSnapshot | null;
  selected: boolean;
};

type BrowserOpPayload =
  | { op: 'blockTexts' }
  | { op: 'clickSyncState' }
  | { offset: number; op: 'clickTextOffsetPoint'; path: number[] }
  | {
      endOffset: number;
      op: 'clickTextPathRangePoint';
      path: number[];
      startOffset: number;
      xAffinity: NonNullable<BrowserTextPathRangeClickOptions['xAffinity']>;
    }
  | { op: 'collapsedModelDOMSelection' }
  | { op: 'dispatchSelectionChange' }
  | { op: 'displayedSelection' }
  | { op: 'domSelection' }
  | { op: 'domSelectionLocation' }
  | {
      eventInit?: {
        altKey: boolean;
        code?: string;
        ctrlKey: boolean;
        key: string;
        metaKey: boolean;
        shiftKey: boolean;
        which?: number;
      };
      op: 'ensureInteractionState';
    }
  | { op: 'focus' }
  | { op: 'focusOwner' }
  | { op: 'handleSelectionMatches'; selection: SelectionSnapshot }
  | { op: 'hasDOMSelection' }
  | { op: 'importAndMatchSelection'; selection: SelectionSnapshot }
  | { op: 'interactionState' }
  | { op: 'modelSelection' }
  | { op: 'placeholderShape'; selector?: string }
  | { blockIndex?: number; op: 'renderedBlocks' }
  | {
      align?: 'center' | 'end' | 'nearest' | 'start';
      op: 'scrollAndCheckMaterialized';
      path: number[];
    }
  | { op: 'select'; selection: SelectionSnapshot }
  | { op: 'selectAll' }
  | { op: 'selectDOM'; selection: SelectionSnapshot }
  | { op: 'selectedText' }
  | {
      allowMissingNativeSelection?: boolean;
      expectedSelection?: SelectionSnapshot;
      op: 'selectionSync';
    }
  | { op: 'setDOMSelection'; selection: SelectionSnapshot }
  | { includeRenderedBlocks?: boolean; op: 'snapshot' }
  | { op: 'supportsRootScoped' };

type BrowserOpResultMap = {
  blockTexts: string[];
  clickSyncState: RootInteractionState & { synced: boolean };
  clickTextOffsetPoint: { isTopFrame: boolean; x: number; y: number };
  clickTextPathRangePoint: { isTopFrame: boolean; x: number; y: number };
  collapsedModelDOMSelection: {
    dom: DOMSelectionSnapshot | null;
    domLocation: DOMSelectionLocationSnapshot | null;
    domResolved: SelectionSnapshot | null;
    model: SelectionSnapshot | null;
  };
  dispatchSelectionChange: void;
  displayedSelection: BrowserDisplayedSelectionSnapshot;
  domSelection: DOMSelectionSnapshot | null;
  domSelectionLocation: DOMSelectionLocationSnapshot | null;
  ensureInteractionState: FastFocusResult;
  focus: FastFocusResult;
  focusOwner: FocusOwnerSnapshot;
  handleSelectionMatches: boolean;
  hasDOMSelection: boolean;
  importAndMatchSelection: boolean;
  interactionState: RootInteractionState;
  modelSelection: SelectionSnapshot | null;
  placeholderShape: PlaceholderShape | null;
  renderedBlocks: RenderedBlockDOMShapeSnapshot[];
  scrollAndCheckMaterialized: boolean;
  select: FastSelectResult;
  selectAll: FastSelectAllResult;
  selectDOM: 'failed' | 'matched' | 'pending';
  selectedText: string;
  selectionSync: SelectionSyncState;
  setDOMSelection: boolean;
  snapshot: EditorSnapshot & { history: unknown };
  supportsRootScoped: boolean;
};

type BrowserOpArg = BrowserOpPayload & { key: string };

type BrowserHandleLike = {
  focus?: () => void;
  getBlockTexts?: () => string[];
  getDOMSelection?: () => SelectionSnapshot | null;
  getElementByPath?: (path: number[]) => HTMLElement | null;
  getHistory?: () => unknown;
  getInputState?: () => { modelOwnedDOMCoverageSelection?: boolean } | null;
  getKernelTrace?: () => BrowserKernelTraceEntry[];
  getLastCommit?: () => unknown;
  getNodeKey?: (path: number[]) => string | null;
  getPathByNodeKey?: (nodeKey: string) => number[] | null;
  getSelection?: () => SelectionSnapshot | null;
  getViewSelection?: () => { anchor?: unknown; focus?: unknown } | null;
  importDOMSelection?: () => void;
  resolveDOMPoint?: (point: SelectionPoint) => readonly [Node, number] | null;
  scrollPathIntoView?: (path: number[], align?: string) => void;
  selectAll?: () => void;
  selectRange?: (selection: SelectionSnapshot) => void;
  setNativeDOMSelection?: (selection: SelectionSnapshot) => boolean;
};

// Self-contained Playwright evaluate entrypoint: keep all helpers nested inside
// so Playwright serializes the callback with zero external closures.
export function runEditorBrowserOp(
  first: HTMLElement | BrowserOpArg,
  second?: BrowserOpArg
): unknown {
  const isElement =
    first !== null && typeof first === 'object' && 'nodeType' in first;
  const host = (
    isElement ? (first.ownerDocument.defaultView ?? globalThis) : globalThis
  ) as Record<string, unknown>;
  host.__EDITOR_BROWSER_OP__ = runEditorBrowserOp;
  const arg = (isElement ? second : first) as BrowserOpArg;
  const element = isElement
    ? first
    : (document.querySelector('[data-editor="true"]') as HTMLElement | null);
  if (!element) return null;

  const handle = (
    element as unknown as Record<string, BrowserHandleLike | undefined>
  )[arg.key];
  const rootNode = element.getRootNode() as Document | ShadowRoot;
  const getSelection = (): Selection | null =>
    'getSelection' in rootNode && typeof rootNode.getSelection === 'function'
      ? rootNode.getSelection()
      : element.ownerDocument.getSelection();
  const getActiveElement = (): Element | null =>
    'activeElement' in rootNode
      ? rootNode.activeElement
      : element.ownerDocument.activeElement;
  const normalizeText = (value: string) => value.replace(/\uFEFF/g, '');
  const supportsRootScoped = () =>
    !(rootNode instanceof ShadowRoot) ||
    typeof (rootNode as { getSelection?: unknown }).getSelection === 'function';
  const isNodeSelectionImeAnchor = (selection: Selection | null) => {
    if (!selection?.isCollapsed || !selection.anchorNode) return false;
    const anchorEl =
      selection.anchorNode.nodeType === 1
        ? (selection.anchorNode as Element)
        : selection.anchorNode.parentElement;
    const imeAnchor = anchorEl?.closest(
      '[data-editor-node-selection-ime="true"]'
    );
    return Boolean(imeAnchor && imeAnchor.textContent === '');
  };
  const hasNativeSelectionInRoot = (selection: Selection | null) =>
    Boolean(
      selection?.rangeCount &&
      selection.anchorNode &&
      selection.focusNode &&
      element.contains(selection.anchorNode) &&
      element.contains(selection.focusNode) &&
      !isNodeSelectionImeAnchor(selection)
    );
  const dispatchSelectionChange = () => {
    element.ownerDocument.dispatchEvent(
      new Event('selectionchange', { bubbles: true })
    );
    if (rootNode instanceof ShadowRoot) {
      rootNode.dispatchEvent(new Event('selectionchange', { bubbles: true }));
    }
  };
  const pointsEqual = (
    left: SelectionPoint | null | undefined,
    right: SelectionPoint | null | undefined
  ) =>
    Boolean(
      left &&
      right &&
      left.offset === right.offset &&
      left.path.length === right.path.length &&
      left.path.every((part, index) => part === right.path[index])
    );
  const selectionsEqual = (
    left: SelectionSnapshot | null | undefined,
    right: SelectionSnapshot | null | undefined
  ) =>
    Boolean(
      left &&
      right &&
      pointsEqual(left.anchor, right.anchor) &&
      pointsEqual(left.focus, right.focus)
    );
  const toViewPoint = (pointLike: unknown): SelectionPoint | null => {
    const wrapped = pointLike as
      | {
          offset?: unknown;
          path?: unknown;
          point?: { offset?: unknown; path?: unknown };
        }
      | null
      | undefined;
    const point = wrapped?.point ?? wrapped;
    return Array.isArray(point?.path) && Number.isInteger(point.offset)
      ? { offset: point.offset as number, path: [...(point.path as number[])] }
      : null;
  };
  const resolveOwnerPath = (
    owner: Element,
    strict: boolean
  ): number[] | null => {
    const direct = owner.getAttribute('data-editor-path');
    if (direct) {
      const path = direct.split(',').map((part) => Number.parseInt(part, 10));
      if (path.every(Number.isInteger)) return path;
      if (strict) throw new Error('Invalid editor DOM path');
      return null;
    }
    const nodeKey = owner.getAttribute('data-editor-node-key');
    const resolved = nodeKey ? handle?.getPathByNodeKey?.(nodeKey) : null;
    if (Array.isArray(resolved) && resolved.every(Number.isInteger)) {
      return resolved;
    }
    if (strict) {
      throw new Error('Cannot resolve selection to a editor DOM path');
    }
    return null;
  };
  const toEditorOffset = (node: Node | null, offset: number): number => {
    const nearest =
      node?.nodeType === 1 ? (node as Element) : node?.parentElement;
    const owner = nearest?.closest('[data-editor-node="text"]') ?? null;
    const segment =
      nearest?.closest('[data-editor-string], [data-editor-zero-width]') ??
      null;
    const isZeroWidth = Boolean(nearest?.closest('[data-editor-zero-width]'));
    const localOffset = isZeroWidth ? 0 : offset;
    if (!owner) return localOffset;
    if (!isZeroWidth && node?.nodeType === Node.ELEMENT_NODE) {
      const range = owner.ownerDocument.createRange();
      range.setStart(owner, 0);
      range.setEnd(node, Math.max(0, Math.min(offset, node.childNodes.length)));
      return range.toString().replaceAll('\uFEFF', '').length;
    }
    if (!segment) return localOffset;
    const segments = Array.from(
      owner.querySelectorAll('[data-editor-string], [data-editor-zero-width]')
    );
    const segmentIndex = segments.indexOf(segment);
    if (segmentIndex <= 0) return localOffset;
    let total = localOffset;
    for (let index = 0; index < segmentIndex; index += 1) {
      const entry = segments[index];
      const attr = entry.getAttribute('data-editor-length');
      total +=
        attr == null
          ? (entry.firstChild?.textContent?.length ?? 0)
          : Number.parseInt(attr, 10);
    }
    return total;
  };
  const readNativeSelection = (
    selection: Selection | null,
    strict: boolean
  ): SelectionSnapshot | null => {
    if (!hasNativeSelectionInRoot(selection) || !selection) return null;
    const resolveNode = (node: Node | null) => {
      const owner =
        node?.nodeType === 1
          ? (node as Element).closest('[data-editor-node="text"]')
          : node?.parentElement?.closest('[data-editor-node="text"]');
      if (!owner) {
        if (strict) {
          throw new Error('Cannot resolve selection to a editor text node');
        }
        return null;
      }
      if (!element.contains(owner)) {
        if (strict) {
          throw new Error('Selection text node is outside the editor root');
        }
        return null;
      }
      return resolveOwnerPath(owner, strict);
    };
    const anchorPath = resolveNode(selection.anchorNode);
    const focusPath = resolveNode(selection.focusNode);
    if (!anchorPath || !focusPath) return null;
    return {
      anchor: {
        offset: toEditorOffset(selection.anchorNode, selection.anchorOffset),
        path: anchorPath,
      },
      focus: {
        offset: toEditorOffset(selection.focusNode, selection.focusOffset),
        path: focusPath,
      },
    };
  };
  const findTextElement = (
    path: number[],
    { fallbackByIndex = false, ownRootOnly = true } = {}
  ): Element | null => {
    const direct = handle?.getElementByPath?.(path);
    if (
      direct &&
      direct.getAttribute('data-editor-node') === 'text' &&
      element.contains(direct) &&
      (!ownRootOnly || direct.closest('[data-editor="true"]') === element)
    ) {
      return direct;
    }
    const nodeKey = handle?.getNodeKey?.(path);
    if (nodeKey) {
      const selector = `[data-editor-node="text"][data-editor-node-key="${CSS.escape(nodeKey)}"]`;
      const byKey = element.querySelector(selector);
      if (
        byKey &&
        (!ownRootOnly || byKey.closest('[data-editor="true"]') === element)
      ) {
        return byKey;
      }
    }
    const all = Array.from(
      element.querySelectorAll('[data-editor-node="text"]')
    );
    const candidates = ownRootOnly
      ? all.filter((node) => node.closest('[data-editor="true"]') === element)
      : all;
    return (
      (nodeKey
        ? candidates.find(
            (node) => node.getAttribute('data-editor-node-key') === nodeKey
          )
        : undefined) ??
      candidates.find(
        (node) => node.getAttribute('data-editor-path') === path.join(',')
      ) ??
      (fallbackByIndex ? (candidates[path.at(-1) ?? 0] ?? null) : null)
    );
  };
  const resolveOffsetInTextElement = (
    textElement: Element,
    offset: number,
    { fallbackToContainer = true } = {}
  ): { node: Node; offset: number } | null => {
    const segments = Array.from(
      textElement.querySelectorAll(
        '[data-editor-string], [data-editor-zero-width]'
      )
    );
    let start = 0;
    let lastNode: Node | null = null;
    let lastLength = 0;
    for (const seg of segments) {
      const textNode =
        Array.from(seg.childNodes).find(
          (node) => node.nodeType === Node.TEXT_NODE
        ) ?? null;
      const isZeroWidth = seg.hasAttribute('data-editor-zero-width');
      if (!textNode && !isZeroWidth) continue;
      const length =
        textNode?.textContent?.length ?? seg.textContent?.length ?? 0;
      const attr = seg.getAttribute('data-editor-length');
      const parsed = attr == null ? length : Number.parseInt(attr, 10);
      const trueLength = Number.isFinite(parsed) ? parsed : 0;
      const end = start + trueLength;
      lastNode = textNode ?? seg;
      lastLength = textNode ? length : seg.childNodes.length;
      if (isZeroWidth && offset === start && length <= 1) {
        return { node: textNode ?? seg, offset: textNode ? length : 1 };
      }
      if (offset <= end) {
        return {
          node: textNode ?? seg,
          offset: isZeroWidth
            ? textNode
              ? length
              : 1
            : Math.min(length, Math.max(0, offset - start)),
        };
      }
      start = end;
    }
    if (lastNode) return { node: lastNode, offset: lastLength };
    return fallbackToContainer
      ? { node: textElement, offset: textElement.childNodes.length }
      : null;
  };
  const readModelSelection = (selection: Selection | null) =>
    handle?.getSelection
      ? handle.getSelection()
      : readNativeSelection(selection, true);
  const readDOMSelection = (
    selection: Selection | null
  ): DOMSelectionSnapshot | null =>
    hasNativeSelectionInRoot(selection) && selection
      ? {
          anchorNodeText: selection.anchorNode?.textContent ?? null,
          anchorOffset: selection.anchorOffset,
          focusNodeText: selection.focusNode?.textContent ?? null,
          focusOffset: selection.focusOffset,
        }
      : null;
  const readInteractionState = (
    selection: Selection | null
  ): RootInteractionState => {
    const activeElement = getActiveElement();
    return {
      hasDOMSelection: hasNativeSelectionInRoot(selection),
      hasSelectionHandle: Boolean(handle?.selectRange),
      hasUsableKeyboardFocus:
        activeElement === element ||
        (Boolean(activeElement) &&
          element.contains(activeElement) &&
          activeElement instanceof HTMLElement &&
          activeElement.isContentEditable),
    };
  };
  const readSelectionSyncState = (
    allowMissingNativeSelection: boolean,
    expectedSelection?: SelectionSnapshot
  ): SelectionSyncState => {
    const selection = getSelection();
    const nativeSelectionInRoot = hasNativeSelectionInRoot(selection);
    const handleSelection =
      typeof handle?.getSelection === 'function' ? handle.getSelection() : null;
    const viewSelection = handle?.getViewSelection?.();
    const viewAnchor = toViewPoint(viewSelection?.anchor);
    const viewFocus = toViewPoint(viewSelection?.focus);
    const projectedSelection =
      viewAnchor && viewFocus ? { anchor: viewAnchor, focus: viewFocus } : null;
    const nativeSelection =
      typeof handle?.getDOMSelection === 'function'
        ? handle.getDOMSelection()
        : readNativeSelection(selection, false);
    const hasProjectedSelectionMarkers = Boolean(
      element.querySelector('[data-editor-view-selection="true"]')
    );
    const modelBackedSelection =
      element.getAttribute('data-editor-viewport-selection') ===
        'viewport-backed' ||
      hasProjectedSelectionMarkers ||
      handle?.getInputState?.()?.modelOwnedDOMCoverageSelection === true;
    const projectedMatches = (candidate: SelectionSnapshot) =>
      !hasProjectedSelectionMarkers ||
      selectionsEqual(projectedSelection, candidate);
    const missingNativeAccepted =
      allowMissingNativeSelection &&
      !nativeSelectionInRoot &&
      (!expectedSelection ||
        (Boolean(handle?.getSelection) &&
          selectionsEqual(handleSelection, expectedSelection) &&
          (!modelBackedSelection || projectedMatches(expectedSelection))));
    const synced = missingNativeAccepted
      ? true
      : expectedSelection
        ? handle?.getSelection
          ? selectionsEqual(handleSelection, expectedSelection) &&
            (modelBackedSelection ||
              selectionsEqual(nativeSelection, expectedSelection)) &&
            (!modelBackedSelection || projectedMatches(expectedSelection))
          : selectionsEqual(nativeSelection, expectedSelection)
        : handle?.getSelection
          ? modelBackedSelection
            ? Boolean(handleSelection) && projectedMatches(handleSelection!)
            : nativeSelection
              ? selectionsEqual(handleSelection, nativeSelection)
              : handleSelection === null && !nativeSelectionInRoot
          : nativeSelection !== null;
    return {
      expectedSelection,
      handleSelection,
      hasProjectedSelectionMarkers,
      modelBackedSelection,
      nativeSelection,
      nativeSelectionInRoot,
      projectedSelection,
      synced,
    };
  };
  const readBlockTexts = (): string[] =>
    Array.from(element.querySelectorAll('[data-editor-node="element"]'))
      .filter((block) => {
        for (
          let node = block.parentElement;
          node && node !== element;
          node = node.parentElement
        ) {
          if (node.matches('[data-editor-node="element"]')) return false;
        }
        return true;
      })
      .map((block) => {
        const lengthStrings = block.querySelectorAll(
          '[data-editor-string][data-editor-length]'
        );
        let needsTruncate = false;
        for (const str of lengthStrings) {
          const len = Number.parseInt(
            str.getAttribute('data-editor-length') ?? '',
            10
          );
          if (Number.isFinite(len) && (str.textContent ?? '').length > len) {
            needsTruncate = true;
            break;
          }
        }
        if (!needsTruncate) {
          return normalizeText(block.textContent ?? '');
        }
        const clone = block.cloneNode(true) as Element;
        clone
          .querySelectorAll('[data-editor-string][data-editor-length]')
          .forEach((str) => {
            const len = Number.parseInt(
              str.getAttribute('data-editor-length') ?? '',
              10
            );
            if (Number.isFinite(len)) {
              str.textContent = (str.textContent ?? '').slice(0, len);
            }
          });
        return normalizeText(clone.textContent ?? '');
      });
  const readRenderedBlocks = (
    targetIndex?: number
  ): RenderedBlockDOMShapeSnapshot[] => {
    const blocks = Array.from(
      element.querySelectorAll('[data-editor-node="element"]')
    ).filter((block) => {
      if (block.closest('[data-editor-node="value"]') !== element) {
        return false;
      }
      const parent = block.parentElement?.closest(
        '[data-editor-node="element"]'
      );
      return (
        !parent || parent.closest('[data-editor-node="value"]') !== element
      );
    });
    const mapBlock = (
      block: Element,
      index: number
    ): RenderedBlockDOMShapeSnapshot => {
      const range = block.ownerDocument.createRange();
      range.selectNodeContents(block);
      const tops = new Set<number>();
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width !== 0 || rect.height !== 0) {
          tops.add(Math.round(rect.top));
        }
      }
      const textContent = normalizeText(block.textContent ?? '');
      const innerText = normalizeText(
        block instanceof HTMLElement
          ? (block.innerText ?? block.textContent ?? '')
          : (block.textContent ?? '')
      );
      const zeroWidthNodes = Array.from(
        block.querySelectorAll('[data-editor-zero-width]')
      ).map((zw, zwIndex) => ({
        hasBr: Boolean(zw.querySelector('br')),
        hasFEFF: zw.textContent?.includes('\uFEFF') ?? false,
        html: zw.innerHTML,
        index: zwIndex,
        kind: zw.getAttribute('data-editor-zero-width'),
        length: zw.getAttribute('data-editor-length'),
        textContent: zw.textContent ?? '',
      }));
      return {
        index,
        innerText,
        lineBoxCount: tops.size,
        textContent,
        unexpectedZeroWidthBreaks: zeroWidthNodes.filter(
          (zw) => textContent !== '' && zw.hasBr
        ),
        zeroWidthNodes,
      };
    };

    if (typeof targetIndex === 'number') {
      const block = blocks[targetIndex];
      return block ? [mapBlock(block, targetIndex)] : [];
    }

    return blocks.map(mapBlock);
  };
  const readFocusOwner = (): FocusOwnerSnapshot => {
    const active = getActiveElement();
    if (!active) {
      return {
        isContentEditable: false,
        kind: 'none',
        role: null,
        tagName: null,
        testId: null,
      };
    }
    const htmlActive = active instanceof HTMLElement ? active : null;
    const isContentEditable = htmlActive?.isContentEditable ?? false;
    const base = {
      isContentEditable,
      role: htmlActive?.getAttribute('role') ?? null,
      tagName: active.tagName?.toLowerCase() ?? null,
      testId: htmlActive?.getAttribute('data-testid') ?? null,
    };
    if (active === element) return { ...base, kind: 'editor' };
    if (!element.contains(active)) return { ...base, kind: 'outside' };
    return {
      ...base,
      kind: isContentEditable ? 'contenteditable' : 'internal-control',
    };
  };
  const readPlaceholderShape = (
    selector = '[data-editor-zero-width]'
  ): PlaceholderShape | null => {
    const zw = element.querySelector(selector);
    return zw
      ? {
          hasBr: Boolean(zw.querySelector('br')),
          hasFEFF: zw.textContent?.includes('\uFEFF') ?? false,
          kind: zw.getAttribute('data-editor-zero-width'),
        }
      : null;
  };

  switch (arg.op) {
    case 'blockTexts': {
      return readBlockTexts();
    }
    case 'clickSyncState': {
      const state = readInteractionState(getSelection());
      return {
        ...state,
        synced: state.hasDOMSelection
          ? readSelectionSyncState(false, undefined).synced
          : true,
      };
    }
    case 'clickTextOffsetPoint': {
      const resolvedPoint = handle?.resolveDOMPoint?.({
        offset: arg.offset,
        path: arg.path,
      });
      const textElement = findTextElement(arg.path, {
        fallbackByIndex: true,
        ownRootOnly: false,
      });
      const stringElement = textElement?.querySelector(
        '[data-editor-string], [data-editor-zero-width]'
      );
      const resolvedElement =
        resolvedPoint?.[0].nodeType === Node.ELEMENT_NODE
          ? (resolvedPoint[0] as Element)
          : resolvedPoint?.[0].parentElement;
      (resolvedElement ?? stringElement ?? textElement)?.scrollIntoView({
        block: 'center',
        inline: 'nearest',
      });
      let targetNode: Node | null = resolvedPoint?.[0] ?? null;
      let targetOffset = resolvedPoint?.[1] ?? 0;
      if (!targetNode && textElement) {
        const resolved = resolveOffsetInTextElement(textElement, arg.offset, {
          fallbackToContainer: false,
        });
        if (resolved) {
          targetNode = resolved.node;
          targetOffset = resolved.offset;
        }
      }
      if (!targetNode) {
        throw new Error(`Missing DOM target for ${arg.path.join('.')}`);
      }
      const range = element.ownerDocument.createRange();
      range.setStart(targetNode, targetOffset);
      range.collapse(true);
      const caretRect = range.getBoundingClientRect();
      const caretClientRect = Array.from(range.getClientRects())[0];
      let probeRect: DOMRect | null = null;
      if (targetNode.nodeType === Node.TEXT_NODE) {
        const textLength = targetNode.textContent?.length ?? 0;
        const probeRange = element.ownerDocument.createRange();
        const probeStart =
          targetOffset >= textLength
            ? Math.max(0, textLength - 1)
            : Math.max(0, targetOffset);
        const probeEnd = Math.min(textLength, probeStart + 1);
        if (probeEnd > probeStart) {
          probeRange.setStart(targetNode, probeStart);
          probeRange.setEnd(targetNode, probeEnd);
          probeRect = probeRange.getBoundingClientRect();
        }
      }
      const rect =
        caretClientRect ??
        (caretRect.height > 0 || caretRect.width > 0 ? caretRect : null) ??
        probeRect ??
        (stringElement ?? textElement)?.getBoundingClientRect();
      if (!rect) {
        throw new Error(`Cannot resolve click rect for ${arg.path.join('.')}`);
      }
      const x =
        probeRect && targetNode.nodeType === Node.TEXT_NODE
          ? targetOffset >= (targetNode.textContent?.length ?? 0)
            ? probeRect.right -
              Math.min(Math.max(probeRect.width * 0.25, 1), probeRect.width / 2)
            : probeRect.left
          : rect.left + Math.min(Math.max(rect.width / 2, 1), 4);
      const view = element.ownerDocument.defaultView;
      const isTopFrame = !view || view === view.top;
      return { isTopFrame, x, y: rect.top + rect.height / 2 };
    }
    case 'clickTextPathRangePoint': {
      const textElement = findTextElement(arg.path);
      if (!textElement) {
        throw new Error(`Missing DOM text node for ${arg.path.join('.')}`);
      }
      const range = element.ownerDocument.createRange();
      const start = resolveOffsetInTextElement(textElement, arg.startOffset)!;
      const end = resolveOffsetInTextElement(textElement, arg.endOffset)!;
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        throw new Error(
          `Text range has no selectable rect: ${arg.path.join('.')} ${arg.startOffset}-${arg.endOffset}`
        );
      }
      const view = element.ownerDocument.defaultView;
      const isTopFrame = !view || view === view.top;
      return {
        isTopFrame,
        x:
          arg.xAffinity === 'center'
            ? rect.left + rect.width / 2
            : arg.xAffinity === 'end'
              ? Math.max(rect.left + 1, rect.right - 1)
              : rect.left,
        y: rect.top + rect.height / 2,
      };
    }
    case 'collapsedModelDOMSelection': {
      const selection = getSelection();
      const model = readModelSelection(selection);
      const dom = readDOMSelection(selection);
      let domLocation: DOMSelectionLocationSnapshot | null = null;
      if (selection?.anchorNode && element.contains(selection.anchorNode)) {
        const { anchorNode } = selection;
        const anchorEl =
          anchorNode.nodeType === Node.TEXT_NODE
            ? anchorNode.parentElement
            : anchorNode instanceof HTMLElement
              ? anchorNode
              : null;
        const textEl = anchorEl?.closest('[data-editor-node="text"]');
        domLocation = {
          anchorOffset: selection.anchorOffset ?? null,
          anchorPath: textEl ? resolveOwnerPath(textEl, false) : null,
          anchorText: anchorNode.textContent ?? null,
          isCollapsed: selection.isCollapsed ?? null,
        };
      }
      const sel = handle?.getDOMSelection?.();
      const domResolved = sel
        ? {
            anchor: { offset: sel.anchor.offset, path: [...sel.anchor.path] },
            focus: { offset: sel.focus.offset, path: [...sel.focus.path] },
          }
        : null;
      return { dom, domLocation, domResolved, model };
    }
    case 'dispatchSelectionChange': {
      dispatchSelectionChange();
      return undefined;
    }
    case 'displayedSelection': {
      const selection = getSelection();
      const nativeText = normalizeText(selection?.toString() ?? '');
      const viewSelection = handle?.getViewSelection?.() ?? null;
      const markers = Array.from(
        element.querySelectorAll('[data-editor-view-selection="true"]')
      );
      const nativeSelection = readNativeSelection(selection, false);
      const viewAnchor = toViewPoint(viewSelection?.anchor);
      const viewFocus = toViewPoint(viewSelection?.focus);
      const hasNativeEditorSelection =
        Boolean(nativeSelection) && nativeText.length > 0;
      const normalizedView =
        viewAnchor && viewFocus
          ? { anchor: viewAnchor, focus: viewFocus }
          : null;
      const isExpanded =
        Boolean(nativeSelection) &&
        !pointsEqual(nativeSelection?.anchor, nativeSelection?.focus);
      const source =
        isExpanded || (nativeSelection && !normalizedView)
          ? 'native'
          : normalizedView
            ? 'view'
            : nativeSelection
              ? 'native'
              : 'none';
      return {
        displayed:
          source === 'native'
            ? nativeSelection
            : source === 'view'
              ? normalizedView
              : null,
        doubleHighlighted: hasNativeEditorSelection && markers.length > 0,
        hasVisibleEditorSelection:
          hasNativeEditorSelection || markers.length > 0,
        hasVisibleSelection: nativeText.length > 0 || markers.length > 0,
        model: handle?.getSelection?.() ?? null,
        native: {
          collapsed: selection?.isCollapsed ?? null,
          rangeCount: selection?.rangeCount ?? 0,
          selection: nativeSelection,
          textLength: nativeText.length,
        },
        source,
        view: {
          active: Boolean(normalizedView),
          anchor: viewAnchor,
          focus: viewFocus,
          markerCount: markers.length,
          markerPaths: markers.map((marker) => {
            const owner = marker.closest('[data-editor-node="text"]');
            const path = owner ? resolveOwnerPath(owner, false) : null;
            return path ? path.join(',') : null;
          }),
          markerRects: markers.map((marker) => {
            const r = marker.getBoundingClientRect();
            return { height: r.height, width: r.width, x: r.x, y: r.y };
          }),
          selection: normalizedView,
          textLength: markers.reduce(
            (sum, m) => sum + normalizeText(m.textContent ?? '').length,
            0
          ),
        },
      } satisfies BrowserDisplayedSelectionSnapshot;
    }
    case 'domSelection': {
      return readDOMSelection(getSelection());
    }
    case 'domSelectionLocation': {
      const selection = getSelection();
      if (!selection?.anchorNode || !element.contains(selection.anchorNode)) {
        return null;
      }
      const { anchorNode } = selection;
      const anchorEl =
        anchorNode.nodeType === Node.TEXT_NODE
          ? anchorNode.parentElement
          : anchorNode instanceof HTMLElement
            ? anchorNode
            : null;
      const textEl = anchorEl?.closest('[data-editor-node="text"]');
      return {
        anchorOffset: selection.anchorOffset ?? null,
        anchorPath: textEl ? resolveOwnerPath(textEl, false) : null,
        anchorText: anchorNode.textContent ?? null,
        isCollapsed: selection.isCollapsed ?? null,
      };
    }
    case 'ensureInteractionState': {
      const maybeDispatch = (
        state: RootInteractionState,
        done: boolean
      ): boolean => {
        const { eventInit } = arg;
        if (!done || !eventInit) return false;
        const createKeyEvent = (type: 'keydown' | 'keyup') =>
          new KeyboardEvent(type, {
            altKey: eventInit.altKey,
            bubbles: true,
            cancelable: true,
            code: eventInit.code,
            ctrlKey: eventInit.ctrlKey,
            key: eventInit.key,
            metaKey: eventInit.metaKey,
            shiftKey: eventInit.shiftKey,
          });
        const defineKeyCode = (event: KeyboardEvent) => {
          if (eventInit.which == null) return event;
          Object.defineProperty(event, 'keyCode', { value: eventInit.which });
          Object.defineProperty(event, 'which', { value: eventInit.which });
          return event;
        };
        element.dispatchEvent(defineKeyCode(createKeyEvent('keydown')));
        element.dispatchEvent(defineKeyCode(createKeyEvent('keyup')));
        return true;
      };
      const currentState = readInteractionState(getSelection());
      if (currentState.hasDOMSelection && currentState.hasUsableKeyboardFocus) {
        return {
          dispatched: maybeDispatch(currentState, true),
          done: true,
          focused: true,
          interactionState: currentState,
          selectionBeforeFocus: null,
        };
      }
      const selectionBeforeFocus = handle?.getSelection?.() ?? null;
      if (!handle?.selectRange || !handle.focus) {
        return {
          done: false,
          focused: false,
          interactionState: currentState,
          selectionBeforeFocus,
        };
      }
      handle.focus();
      const active = getActiveElement();
      const hasFocus =
        active === element || (Boolean(active) && element.contains(active));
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
      const interactionState = readInteractionState(getSelection());
      if (!interactionState.hasDOMSelection) {
        return {
          dispatched: maybeDispatch(interactionState, true),
          done: true,
          focused: true,
          interactionState,
          selectionBeforeFocus,
        };
      }
      const { synced } = readSelectionSyncState(false, undefined);
      return {
        dispatched: synced ? maybeDispatch(interactionState, true) : false,
        done: synced,
        focused: true,
        interactionState: synced ? interactionState : null,
        selectionBeforeFocus,
      };
    }
    case 'focus': {
      const selectionBeforeFocus = handle?.getSelection?.() ?? null;
      if (!handle?.selectRange || !handle.focus) {
        return {
          done: false,
          focused: false,
          interactionState: null,
          selectionBeforeFocus,
        };
      }
      handle.focus();
      const active = getActiveElement();
      const hasFocus =
        active === element || (Boolean(active) && element.contains(active));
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
      const interactionState = readInteractionState(getSelection());
      if (!interactionState.hasDOMSelection) {
        return {
          done: true,
          focused: true,
          interactionState,
          selectionBeforeFocus,
        };
      }
      const { synced } = readSelectionSyncState(false, undefined);
      return {
        done: synced,
        focused: true,
        interactionState: synced ? interactionState : null,
        selectionBeforeFocus,
      };
    }
    case 'focusOwner': {
      return readFocusOwner();
    }
    case 'handleSelectionMatches': {
      return selectionsEqual(handle?.getSelection?.(), arg.selection);
    }
    case 'hasDOMSelection': {
      return hasNativeSelectionInRoot(getSelection());
    }
    case 'importAndMatchSelection': {
      handle?.importDOMSelection?.();
      return selectionsEqual(handle?.getSelection?.(), arg.selection);
    }
    case 'interactionState': {
      return readInteractionState(getSelection());
    }
    case 'modelSelection': {
      return readModelSelection(getSelection());
    }
    case 'placeholderShape': {
      return readPlaceholderShape(arg.selector);
    }
    case 'renderedBlocks': {
      return readRenderedBlocks(arg.blockIndex);
    }
    case 'scrollAndCheckMaterialized': {
      handle?.scrollPathIntoView?.(arg.path, arg.align ?? 'center');
      return Boolean(findTextElement(arg.path, { ownRootOnly: false }));
    }
    case 'select': {
      const rootScoped = supportsRootScoped();
      if (!handle?.selectRange) {
        return { done: false, selected: false, supportsRootScoped: rootScoped };
      }
      handle.selectRange(arg.selection);
      if (!selectionsEqual(handle.getSelection?.(), arg.selection)) {
        return { done: false, selected: true, supportsRootScoped: rootScoped };
      }
      if (!rootScoped) {
        return { done: true, selected: true, supportsRootScoped: false };
      }
      let domSet = false;
      try {
        domSet = Boolean(handle.setNativeDOMSelection?.(arg.selection));
      } catch {
        domSet = false;
      }
      if (!domSet) {
        return { done: false, selected: true, supportsRootScoped: true };
      }
      dispatchSelectionChange();
      return {
        done: readSelectionSyncState(true, arg.selection).synced,
        selected: true,
        supportsRootScoped: true,
      };
    }
    case 'selectAll': {
      if (!handle?.selectRange || !handle.selectAll) {
        return { done: false, expectedSelection: null, selected: false };
      }
      handle.selectAll();
      const expectedSelection = handle.getSelection?.() ?? null;
      if (!expectedSelection) {
        return { done: false, expectedSelection: null, selected: true };
      }
      return {
        done: readSelectionSyncState(false, expectedSelection).synced,
        expectedSelection,
        selected: true,
      };
    }
    case 'selectDOM': {
      if (
        element.closest('[data-editor-content-root-slot]') ||
        !handle?.setNativeDOMSelection ||
        !handle.importDOMSelection ||
        !handle.getSelection
      ) {
        return 'failed';
      }
      let domSet = false;
      try {
        domSet = Boolean(handle.setNativeDOMSelection(arg.selection));
      } catch {
        return 'failed';
      }
      if (!domSet) return 'failed';
      dispatchSelectionChange();
      if (!getSelection()?.rangeCount) return 'failed';
      handle.importDOMSelection();
      return selectionsEqual(handle.getSelection(), arg.selection)
        ? 'matched'
        : 'pending';
    }
    case 'selectedText': {
      return normalizeText(getSelection()?.toString() ?? '');
    }
    case 'selectionSync': {
      return readSelectionSyncState(
        arg.allowMissingNativeSelection ?? false,
        arg.expectedSelection
      );
    }
    case 'setDOMSelection': {
      if (handle?.setNativeDOMSelection?.(arg.selection)) {
        dispatchSelectionChange();
        return true;
      }
      const anchorEl = findTextElement(arg.selection.anchor.path);
      const focusEl = findTextElement(arg.selection.focus.path);
      if (!anchorEl || !focusEl) return false;
      const anchor = resolveOffsetInTextElement(
        anchorEl,
        arg.selection.anchor.offset
      )!;
      const focus = resolveOffsetInTextElement(
        focusEl,
        arg.selection.focus.offset
      )!;
      const domSelection = getSelection();
      if (!domSelection) return false;
      const range = element.ownerDocument.createRange();
      range.setStart(anchor.node, anchor.offset);
      range.setEnd(focus.node, focus.offset);
      element.focus();
      domSelection.removeAllRanges();
      domSelection.addRange(range);
      dispatchSelectionChange();
      return domSelection.rangeCount > 0;
    }
    case 'snapshot': {
      const selection = getSelection();
      return {
        blockTexts: readBlockTexts(),
        domSelection: readDOMSelection(selection),
        focusOwner: readFocusOwner(),
        history: handle?.getHistory ? handle.getHistory() : null,
        kernelTrace: handle?.getKernelTrace ? handle.getKernelTrace() : [],
        lastCommit: handle?.getLastCommit ? handle.getLastCommit() : null,
        placeholderShape: readPlaceholderShape(),
        renderedBlocks:
          arg.includeRenderedBlocks === false ? [] : readRenderedBlocks(),
        selectedText: normalizeText(selection?.toString() ?? ''),
        selection: readModelSelection(selection),
        text: element.textContent ?? '',
      } satisfies EditorSnapshot & { history: unknown };
    }
    case 'supportsRootScoped': {
      return supportsRootScoped();
    }
    default: {
      return null;
    }
  }
}

type CachedBrowserOpResult = { hit: false } | { hit: true; value: unknown };

const invokeCachedRootBrowserOp = (
  element: HTMLElement,
  arg: BrowserOpArg
): CachedBrowserOpResult => {
  const host = (element.ownerDocument.defaultView ?? globalThis) as Record<
    string,
    unknown
  >;
  const fn = host.__EDITOR_BROWSER_OP__;
  if (typeof fn === 'function') {
    return { hit: true, value: fn(element, arg) };
  }
  return { hit: false };
};

const invokeCachedPageBrowserOp = (
  arg: BrowserOpArg
): CachedBrowserOpResult => {
  const fn = (globalThis as Record<string, unknown>).__EDITOR_BROWSER_OP__;
  if (typeof fn === 'function') {
    return { hit: true, value: fn(arg) };
  }
  return { hit: false };
};

export const evaluateBrowserOp = async <Op extends BrowserOpPayload>(
  root: EditorRoot,
  payload: Op
): Promise<BrowserOpResultMap[Op['op']]> => {
  const arg = {
    ...payload,
    key: BROWSER_HANDLE_KEY,
  };
  const cached = await root.evaluate(invokeCachedRootBrowserOp, arg);
  if (cached.hit) {
    return cached.value as BrowserOpResultMap[Op['op']];
  }
  return root.evaluate(runEditorBrowserOp, arg) as Promise<
    BrowserOpResultMap[Op['op']]
  >;
};

export const evaluatePageBrowserOp = async <Op extends BrowserOpPayload>(
  page: Page,
  payload: Op
): Promise<BrowserOpResultMap[Op['op']] | null> => {
  const arg = {
    ...payload,
    key: BROWSER_HANDLE_KEY,
  };
  const cached = await page.evaluate(invokeCachedPageBrowserOp, arg);
  if (cached.hit) {
    return cached.value as BrowserOpResultMap[Op['op']] | null;
  }
  return page.evaluate(runEditorBrowserOp, arg) as Promise<
    BrowserOpResultMap[Op['op']] | null
  >;
};
