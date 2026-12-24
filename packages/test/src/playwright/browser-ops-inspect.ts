import type {
  BrowserHandleLike,
  CachedBrowserOpResult,
  InspectBrowserOpArg,
} from './browser-ops-types';
import type {
  BrowserDisplayedSelectionSnapshot,
  DOMSelectionSnapshot,
  EditorSnapshot,
  FocusOwnerSnapshot,
  PlaceholderShape,
  RenderedBlockDOMShapeSnapshot,
  SelectionPoint,
  SelectionSnapshot,
} from './types';

// Self-contained Playwright evaluate entrypoint for DOM inspection, geometry,
// and snapshot ops; keep all helpers nested inside so Playwright serializes
// the callback with zero external closures.
export function runEditorInspectOp(
  first: HTMLElement | InspectBrowserOpArg,
  second?: InspectBrowserOpArg
): unknown {
  const isElement =
    first !== null && typeof first === 'object' && 'nodeType' in first;
  const host = (
    isElement ? (first.ownerDocument.defaultView ?? globalThis) : globalThis
  ) as Record<string, unknown>;
  host.__EDITOR_BROWSER_INSPECT_OP__ = runEditorInspectOp;
  const arg = (isElement ? second : first) as InspectBrowserOpArg;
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
        selection: handle?.getSelection
          ? handle.getSelection()
          : readNativeSelection(selection, true),
        text: element.textContent ?? '',
      } satisfies EditorSnapshot & { history: unknown };
    }
    default: {
      return null;
    }
  }
}

export const invokeCachedRootInspectOp = (
  element: HTMLElement,
  arg: InspectBrowserOpArg
): CachedBrowserOpResult => {
  const host = (element.ownerDocument.defaultView ?? globalThis) as Record<
    string,
    unknown
  >;
  const fn = host.__EDITOR_BROWSER_INSPECT_OP__;
  if (typeof fn === 'function') {
    return { hit: true, value: fn(element, arg) };
  }
  return { hit: false };
};

export const invokeCachedPageInspectOp = (
  arg: InspectBrowserOpArg
): CachedBrowserOpResult => {
  const fn = (globalThis as Record<string, unknown>)
    .__EDITOR_BROWSER_INSPECT_OP__;
  if (typeof fn === 'function') {
    return { hit: true, value: fn(arg) };
  }
  return { hit: false };
};
