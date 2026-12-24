import type {
  BrowserHandleLike,
  CachedBrowserOpResult,
  CoreBrowserOpArg,
  FastFocusResult,
  RootInteractionState,
  SelectionSyncState,
} from './browser-ops-types';
import type {
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshot,
  FocusOwnerSnapshot,
  SelectionPoint,
  SelectionSnapshot,
} from './types';

// Self-contained Playwright evaluate entrypoint for hot focus, selection, and
// interaction ops; keep all helpers nested inside so Playwright serializes the
// callback with zero external closures.
export function runEditorBrowserOp(
  first: HTMLElement | CoreBrowserOpArg,
  second?: CoreBrowserOpArg
): unknown {
  const isElement =
    first !== null && typeof first === 'object' && 'nodeType' in first;
  const host = (
    isElement ? (first.ownerDocument.defaultView ?? globalThis) : globalThis
  ) as Record<string, unknown>;
  host.__EDITOR_BROWSER_OP__ = runEditorBrowserOp;
  const arg = (isElement ? second : first) as CoreBrowserOpArg;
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
    { ownRootOnly = true } = {}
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
      null
    );
  };
  const resolveOffsetInTextElement = (
    textElement: Element,
    offset: number
  ): { node: Node; offset: number } => {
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
    return { node: textElement, offset: textElement.childNodes.length };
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
  const readDOMSelectionLocation = (
    selection: Selection | null
  ): DOMSelectionLocationSnapshot | null => {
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
  };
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
  const applyDOMSelection = (selection: SelectionSnapshot): boolean => {
    if (handle?.setNativeDOMSelection?.(selection)) {
      dispatchSelectionChange();
      return true;
    }
    const anchorEl = findTextElement(selection.anchor.path);
    const focusEl = findTextElement(selection.focus.path);
    if (!anchorEl || !focusEl) return false;
    const anchor = resolveOffsetInTextElement(
      anchorEl,
      selection.anchor.offset
    );
    const focus = resolveOffsetInTextElement(focusEl, selection.focus.offset);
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
  };
  const focusEditor = (
    fallbackState: RootInteractionState | null
  ): FastFocusResult => {
    const selectionBeforeFocus = handle?.getSelection?.() ?? null;
    if (!handle?.selectRange || !handle.focus) {
      return {
        done: false,
        focused: false,
        interactionState: fallbackState,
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
  };

  switch (arg.op) {
    case 'clickSyncState': {
      const state = readInteractionState(getSelection());
      return {
        ...state,
        synced: state.hasDOMSelection
          ? readSelectionSyncState(false, undefined).synced
          : true,
      };
    }
    case 'collapseDOMAtTextPath': {
      handle?.scrollPathIntoView?.(arg.point.path, arg.align ?? 'center');
      const materialized = Boolean(
        findTextElement(arg.point.path, { ownRootOnly: false })
      );
      if (!materialized) {
        return { done: false, materialized: false };
      }
      const selection = { anchor: arg.point, focus: arg.point };
      if (!handle?.selectRange) {
        return { done: false, materialized: true };
      }
      handle.selectRange(selection);
      element.focus({ preventScroll: true });
      if (!applyDOMSelection(selection)) {
        return { done: false, materialized: true };
      }
      handle.importDOMSelection?.();
      const matched = selectionsEqual(handle.getSelection?.(), selection);
      const hasRange = hasNativeSelectionInRoot(getSelection());
      return { done: matched && hasRange, materialized: true };
    }
    case 'collapsedModelDOMSelection': {
      const selection = getSelection();
      const sel = handle?.getDOMSelection?.();
      return {
        dom: readDOMSelection(selection),
        domLocation: readDOMSelectionLocation(selection),
        domResolved: sel
          ? {
              anchor: { offset: sel.anchor.offset, path: [...sel.anchor.path] },
              focus: { offset: sel.focus.offset, path: [...sel.focus.path] },
            }
          : null,
        model: readModelSelection(selection),
      };
    }
    case 'dispatchSelectionChange': {
      dispatchSelectionChange();
      return undefined;
    }
    case 'domSelection': {
      return readDOMSelection(getSelection());
    }
    case 'domSelectionLocation': {
      return readDOMSelectionLocation(getSelection());
    }
    case 'ensureInteractionState': {
      const dispatchShortcut = () => {
        const { eventInit } = arg;
        if (!eventInit) return false;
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
          dispatched: dispatchShortcut(),
          done: true,
          focused: true,
          interactionState: currentState,
          selectionBeforeFocus: null,
        };
      }
      const result = focusEditor(currentState);
      return result.done
        ? { ...result, dispatched: dispatchShortcut() }
        : { ...result, dispatched: false };
    }
    case 'focus': {
      return focusEditor(null);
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
      return applyDOMSelection(arg.selection);
    }
    case 'supportsRootScoped': {
      return supportsRootScoped();
    }
    default: {
      return null;
    }
  }
}

export const invokeCachedRootBrowserOp = (
  element: HTMLElement,
  arg: CoreBrowserOpArg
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

export const invokeCachedPageBrowserOp = (
  arg: CoreBrowserOpArg
): CachedBrowserOpResult => {
  const fn = (globalThis as Record<string, unknown>).__EDITOR_BROWSER_OP__;
  if (typeof fn === 'function') {
    return { hit: true, value: fn(arg) };
  }
  return { hit: false };
};
