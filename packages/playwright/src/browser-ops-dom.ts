import type { BrowserHandleLike } from './browser-ops-types';
import type {
  DOMSelectionSnapshot,
  FocusOwnerSnapshot,
  SelectionPoint,
  SelectionSnapshot,
} from './types';

// Self-contained factory embedded into serialized browser-op evaluators; keep
// all helpers inside so Playwright serializes it with zero external closures.
export function createEditorBrowserDom(element: HTMLElement, key: string) {
  const handle = (
    element as unknown as Record<string, BrowserHandleLike | undefined>
  )[key];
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

  return {
    dispatchSelectionChange,
    findTextElement,
    getActiveElement,
    getSelection,
    handle,
    hasNativeSelectionInRoot,
    normalizeText,
    pointsEqual,
    readDOMSelection,
    readFocusOwner,
    readNativeSelection,
    resolveOffsetInTextElement,
    resolveOwnerPath,
    selectionsEqual,
    supportsRootScoped,
    toViewPoint,
  };
}

export type EditorBrowserDom = ReturnType<typeof createEditorBrowserDom>;
