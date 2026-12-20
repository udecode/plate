import {
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type Transaction,
} from '../../core';
import { resolveSelectionRoot } from '../../core/selection-root';
import type { MountedViewEntry } from '../drag-registry';
import { revealInMount } from '../mount-scroll';
import { clearDOMSelection, readDOMSelectionRange } from '../selection-writes';
import type { InputHandlers } from './handler-types';

const findEventRange: InputHandlers['findEventRange'] = (ctx, event) => {
  const {
    blockAt,
    doc,
    editable,
    editor,
    fromDOMPoint,
    resolveDomPoint,
    resolvePoint,
    root,
    slotView,
    toEventTextRange,
  } = ctx;
  const findFirstLeafPointInNode = (node: Descendant, path: Path): Point =>
    isTextNode(node)
      ? { offset: 0, path }
      : isElementNode(node) && node.children.length > 0
        ? findFirstLeafPointInNode(node.children[0], [...path, 0])
        : { offset: 0, path };
  const findLastLeafPointInNode = (node: Descendant, path: Path): Point => {
    if (isTextNode(node)) return { offset: node.text.length, path };
    if (isElementNode(node) && node.children.length > 0) {
      const lastIdx = node.children.length - 1;
      return findLastLeafPointInNode(node.children[lastIdx], [
        ...path,
        lastIdx,
      ]);
    }
    return { offset: 0, path };
  };
  const ev = event as {
    readonly clientX?: unknown;
    readonly clientY?: unknown;
    readonly target?: unknown;
  } | null;
  const hasCoords =
    typeof ev?.clientX === 'number' &&
    typeof ev?.clientY === 'number' &&
    Number.isFinite(ev.clientX) &&
    Number.isFinite(ev.clientY);

  if (hasCoords) {
    const x = ev.clientX;
    const y = ev.clientY;
    const blockCount = editor.read.blockCount(root);
    let blockAtYIdx = -1;
    let blockAtYEl: HTMLElement | null = null;
    let firstMountedIdx = -1;
    let firstMountedEl: HTMLElement | null = null;
    let firstMountedTop = Number.POSITIVE_INFINITY;
    let lastMountedIdx = -1;
    let lastMountedEl: HTMLElement | null = null;
    let lastMountedBottom = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < blockCount; i += 1) {
      const bEl = slotView.getBlockElement(i);
      if (!bEl || !bEl.isConnected) continue;
      const bRect = bEl.getBoundingClientRect();
      if (bRect.height <= 0 && bRect.width <= 0) continue;
      if (firstMountedIdx === -1) {
        firstMountedIdx = i;
        firstMountedEl = bEl;
        firstMountedTop = bRect.top;
      }
      lastMountedIdx = i;
      lastMountedEl = bEl;
      lastMountedBottom = bRect.bottom;
      if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
        blockAtYIdx = i;
        blockAtYEl = bEl;
        break;
      }
    }
    if (blockAtYIdx === -1) {
      if (firstMountedEl && y < firstMountedTop) {
        blockAtYIdx = firstMountedIdx;
        blockAtYEl = firstMountedEl;
      } else if (lastMountedEl && y > lastMountedBottom) {
        blockAtYIdx = lastMountedIdx;
        blockAtYEl = lastMountedEl;
      }
    }

    let probeX = x;
    let lineMinLeft: number | null = null;
    const blockNode = blockAtYIdx >= 0 ? blockAt(blockAtYIdx) : null;
    const isNonVoidBlock = Boolean(
      blockNode &&
      isElementNode(blockNode) &&
      !editor.kit.schema.isVoid(blockNode.type)
    );
    if (blockAtYEl && blockNode && isNonVoidBlock) {
      const lastPt = findLastLeafPointInNode(blockNode, [blockAtYIdx]);
      let lineMaxRight: number | null = null;
      let hasLineBelow = false;
      const considerRect = (r: DOMRect | null | undefined) => {
        if (!r || (r.width <= 0 && r.height <= 0)) return;
        if (y >= r.top - 4 && y <= r.bottom + 4) {
          if (lineMaxRight === null || r.right > lineMaxRight) {
            lineMaxRight = r.right;
          }
          if (lineMinLeft === null || r.left < lineMinLeft) {
            lineMinLeft = r.left;
          }
        } else if (r.top > y + 4) {
          hasLineBelow = true;
        }
      };
      const lastDom = resolveDomPoint(lastPt);
      if (lastDom) {
        try {
          const endRange = doc.createRange();
          endRange.setStart(lastDom[0], lastDom[1]);
          endRange.collapse(true);
          considerRect(
            endRange.getClientRects()[0] ?? endRange.getBoundingClientRect()
          );
        } catch {
          // ignore transient range measurement errors
        }
      }
      try {
        const contentRange = doc.createRange();
        contentRange.selectNodeContents(blockAtYEl);
        for (const r of Array.from(contentRange.getClientRects())) {
          considerRect(r);
        }
      } catch {
        // ignore range measurement errors
      }
      for (const inlineEl of blockAtYEl.querySelectorAll<HTMLElement>(
        '[data-editor-inline="true"], [data-editor-void="true"]'
      )) {
        considerRect(inlineEl.getBoundingClientRect());
      }
      if (lineMaxRight !== null && x >= lineMaxRight - 1) {
        if (!hasLineBelow) {
          return toEventTextRange(lastPt);
        }
        const bRect = blockAtYEl.getBoundingClientRect();
        probeX = Math.max(bRect.left + 1, lineMaxRight - 1);
      }
    }

    const docAny = doc as unknown as {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
      caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
    };
    let domNode: Node | null = null;
    let domOff = 0;
    if (typeof docAny.caretPositionFromPoint === 'function') {
      const pos = docAny.caretPositionFromPoint(probeX, y);
      if (pos?.offsetNode && editable.contains(pos.offsetNode)) {
        domNode = pos.offsetNode;
        domOff = pos.offset;
      }
    }
    if (!domNode && typeof docAny.caretRangeFromPoint === 'function') {
      const r = docAny.caretRangeFromPoint(probeX, y);
      if (r?.startContainer && editable.contains(r.startContainer)) {
        domNode = r.startContainer;
        domOff = r.startOffset;
      }
    }
    if (domNode) {
      const domEl =
        domNode instanceof Element ? domNode : domNode.parentElement;
      const inlineVoidEl = domEl?.closest<HTMLElement>(
        '[data-editor-inline="true"][data-editor-void="true"]'
      );
      if (
        inlineVoidEl &&
        blockAtYEl &&
        blockNode &&
        isNonVoidBlock &&
        blockAtYEl.contains(inlineVoidEl)
      ) {
        const vRect = inlineVoidEl.getBoundingClientRect();
        if (x >= vRect.left + vRect.width / 2) {
          const nextSib = inlineVoidEl.nextSibling;
          const nextPt = nextSib
            ? fromDOMPoint(
                editable,
                blockAt,
                nextSib,
                0,
                blockAtYIdx >= 0 ? blockAtYIdx : undefined
              )
            : null;
          return toEventTextRange(
            nextPt ?? findLastLeafPointInNode(blockNode, [blockAtYIdx])
          );
        }
      }
      const resolved = fromDOMPoint(
        editable,
        blockAt,
        domNode,
        domOff,
        blockAtYIdx >= 0 ? blockAtYIdx : undefined
      );
      if (resolved) return toEventTextRange(resolved);
    }

    if (blockNode && blockAtYIdx >= 0) {
      return toEventTextRange(
        lineMinLeft !== null && x <= lineMinLeft
          ? findFirstLeafPointInNode(blockNode, [blockAtYIdx])
          : findLastLeafPointInNode(blockNode, [blockAtYIdx])
      );
    }
  }

  const pt = resolvePoint(ev?.target, 0) as Point | null;
  return pt ? toEventTextRange(pt) : null;
};

const focusDomHostRich: InputHandlers['focusDomHostRich'] = (
  ctx,
  focusOpts
) => {
  const {
    editor,
    getLastFocusedViewForEditor,
    getMountedViewsForEditor,
    isFocused,
    isSubView,
    isViewContainedIn,
    isViewFocused,
    mountedViewEntry,
    normalizeTargetRoot,
    resolveDomPoint,
    root,
  } = ctx;
  const preFocusSel = editor.read.selection();
  const requestedRoot =
    focusOpts && typeof focusOpts.root === 'string'
      ? focusOpts.root === 'main'
        ? undefined
        : focusOpts.root
      : undefined;
  let targetView: any = null;
  if (focusOpts && typeof focusOpts.root === 'string') {
    targetView =
      getMountedViewsForEditor(editor).find(
        (v: any) => v.root === requestedRoot
      ) ?? mountedViewEntry;
  } else {
    if (preFocusSel) {
      const rawSelRoot = resolveSelectionRoot(preFocusSel);
      const selRoot = normalizeTargetRoot(rawSelRoot);
      if (selRoot !== root) {
        targetView =
          getMountedViewsForEditor(editor).find(
            (v: any) =>
              v.root === selRoot &&
              (isSubView
                ? isViewContainedIn(v, mountedViewEntry)
                : v.editable.isConnected)
          ) ?? null;
      }
    }
    if (!targetView) {
      targetView = isSubView
        ? mountedViewEntry
        : mountedViewEntry.editable.isConnected
          ? mountedViewEntry
          : (getLastFocusedViewForEditor(editor) ?? mountedViewEntry);
    }
  }
  const stopTransientSelectionChange = (ev: Event) => {
    ev.stopImmediatePropagation();
  };
  const targetDoc = targetView.editable.ownerDocument;
  const targetRootNode = targetView.editable.getRootNode();
  targetDoc.addEventListener(
    'selectionchange',
    stopTransientSelectionChange,
    true
  );
  if (targetRootNode.nodeType === 11) {
    targetRootNode.addEventListener(
      'selectionchange',
      stopTransientSelectionChange,
      true
    );
  }
  let focused = false;
  try {
    const effectiveFocusOpts =
      focusOpts === undefined &&
      targetView.editable.getAttribute('data-editor-virtualized') === 'true'
        ? { preventScroll: true }
        : focusOpts;
    targetView.editable.focus(effectiveFocusOpts);
    focused = isViewFocused(targetView) || isFocused();
    if (focused) {
      const isPreFocusTextInTarget = Boolean(
        preFocusSel &&
        preFocusSel.kind === 'text' &&
        (preFocusSel.root === 'main' ? undefined : preFocusSel.root) ===
          targetView.root
      );
      if (isPreFocusTextInTarget && preFocusSel?.kind === 'text') {
        const curSel = editor.read.selection();
        if (
          !curSel ||
          curSel.kind !== 'text' ||
          !pathEquals(curSel.anchor.path, preFocusSel.anchor.path) ||
          curSel.anchor.offset !== preFocusSel.anchor.offset ||
          !pathEquals(curSel.focus.path, preFocusSel.focus.path) ||
          curSel.focus.offset !== preFocusSel.focus.offset
        ) {
          editor.tx((t: Transaction) => t.selection.set(preFocusSel), {
            origin: 'focus:restore',
          });
        }
      }
      targetView.syncSelectionToDOM(undefined, true);
      if (
        isPreFocusTextInTarget &&
        preFocusSel?.kind === 'text' &&
        targetView === mountedViewEntry &&
        !resolveDomPoint(preFocusSel.anchor)
      ) {
        const domSel =
          targetDoc.defaultView?.getSelection?.() ??
          targetDoc.getSelection?.() ??
          null;
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.anchorNode &&
          targetView.editable.contains(domSel.anchorNode)
        ) {
          try {
            clearDOMSelection(domSel);
          } catch {
            // ignore
          }
        }
      }
    }
  } finally {
    targetDoc.removeEventListener(
      'selectionchange',
      stopTransientSelectionChange,
      true
    );
    if (targetRootNode.nodeType === 11) {
      targetRootNode.removeEventListener(
        'selectionchange',
        stopTransientSelectionChange,
        true
      );
    }
  }
  return focused;
};

const redrawBlocksRich: InputHandlers['redrawBlocksRich'] = (
  ctx,
  keys,
  injectRefresh
) => {
  const {
    editor,
    patchMountedBlocks,
    repairTextHosts,
    root,
    slotView,
    syncAfterDom,
    syncWidgets,
  } = ctx;
  const subtreeMatchesAnyKey = (
    node: Descendant,
    keySet: ReadonlySet<string>
  ): boolean => {
    const k = editor.read.key(node, root);
    if (k !== null && keySet.has(String(k))) return true;
    return (
      isElementNode(node) &&
      node.children.some((ch) => subtreeMatchesAnyKey(ch, keySet))
    );
  };
  const subtreeHasAuthored = (node: Descendant): boolean =>
    (node as { readonly authored?: unknown }).authored !== undefined ||
    (isElementNode(node) && node.children.some(subtreeHasAuthored));
  const domHasAuthoredAttrs = (domEl: HTMLElement | null): boolean =>
    Boolean(
      domEl &&
      (domEl.hasAttribute('data-editor-authored-kind') ||
        domEl.hasAttribute('data-editor-authored-change') ||
        domEl.querySelector(
          '[data-editor-authored-kind], [data-editor-authored-change]'
        ) !== null)
    );
  const children = editor.read.children(root);
  if (injectRefresh) {
    const { patched: injectPatched } = patchMountedBlocks(
      children,
      (i: number, block: Descendant) => {
        const domEl = slotView.getBlockElement(i);
        if (!domEl) return false;
        if (subtreeHasAuthored(block) || domHasAuthoredAttrs(domEl)) {
          return true;
        }
        if (domEl.hasAttribute('data-widget-key')) return false;
        if (domEl.hasAttribute('placeholder')) return true;
        return (
          isElementNode(block) &&
          block.children.length === 1 &&
          isTextNode(block.children[0]) &&
          block.children[0].text.length === 0
        );
      }
    );
    if (injectPatched) {
      repairTextHosts?.();
      ctx.mountedViewEntry.syncSelectionToDOM(undefined, true);
    }
    return;
  }
  const keySet =
    Array.isArray(keys) && keys.length > 0 ? new Set(keys.map(String)) : null;
  const { patched } = patchMountedBlocks(
    children,
    (i: number, block: Descendant) =>
      keySet
        ? subtreeMatchesAnyKey(block, keySet)
        : subtreeHasAuthored(block) ||
          domHasAuthoredAttrs(slotView.getBlockElement(i))
  );
  if (patched) {
    syncWidgets();
    syncAfterDom();
    repairTextHosts?.();
    ctx.mountedViewEntry.syncSelectionToDOM(undefined, true);
  }
};

const getDeepestActiveElement = (startDoc: Document): Element | null => {
  let active: Element | null = startDoc.activeElement;
  const seen = new Set<Element>();
  while (active && !seen.has(active)) {
    seen.add(active);
    if (active.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
      continue;
    }
    if (active.tagName === 'IFRAME') {
      try {
        const frameActive = (active as HTMLIFrameElement).contentDocument
          ?.activeElement;
        if (frameActive) {
          active = frameActive;
          continue;
        }
      } catch {
        // Ignore cross-origin iframes.
      }
    }
    break;
  }
  return active;
};

const findDOMNodeForTargetRich: InputHandlers['findDOMNodeForTargetRich'] = (
  ctx,
  target
) => {
  const {
    doc,
    editable,
    editor,
    findDOMNodeInView,
    getLastFocusedViewForEditor,
    getMountedViewsForEditor,
    isSameRootEditor,
    isSubView,
    isViewContainedIn,
    isViewFocused,
    mountedViewEntry,
  } = ctx;
  if (target instanceof HTMLElement) return target;
  if (target === editor || isSameRootEditor(target, editor)) {
    const views = getMountedViewsForEditor(editor);
    const deepestActive = getDeepestActiveElement(doc);
    const focusedViews: any[] = [];
    for (const v of views) {
      if (
        (deepestActive &&
          (v.editable === deepestActive ||
            v.editable.contains(deepestActive))) ||
        isViewFocused(v)
      ) {
        focusedViews.push(v);
      }
    }
    if (focusedViews.length > 0) {
      let deepest = focusedViews[0];
      for (let i = 1; i < focusedViews.length; i += 1) {
        const cand = focusedViews[i];
        if (isViewContainedIn(cand, deepest)) {
          deepest = cand;
        } else if (
          deepestActive &&
          (cand.editable === deepestActive ||
            cand.editable.contains(deepestActive)) &&
          !(
            deepest.editable === deepestActive ||
            deepest.editable.contains(deepestActive)
          )
        ) {
          deepest = cand;
        }
      }
      return deepest.editable;
    }
    if (isSubView) return editable;
    return getLastFocusedViewForEditor(editor)?.editable ?? editable;
  }
  const localHit = findDOMNodeInView(mountedViewEntry, target);
  if (localHit) return localHit;
  for (const v of getMountedViewsForEditor(editor)) {
    if (v === mountedViewEntry) continue;
    const hit = findDOMNodeInView(v, target);
    if (hit) return hit;
  }
  return null;
};

const revealMountRich: InputHandlers['revealMountRich'] = (
  ctx,
  target,
  scrollOpts
) => {
  const {
    doc,
    editable,
    editor,
    findDOMNodeForTarget,
    foreignSurfaces,
    getMountedViewsForEditor,
    hasKeys,
    isDestroyed,
    isSubView,
    isViewContainedIn,
    liveViewport,
    mountedViewEntry,
    resolvePointToDOM,
    resolvePrimaryScrollContainer,
    resolveRangeToDOM,
    revealVirtualBlockIfOffscreen,
    root,
    slotView,
  } = ctx;
  const getMountedViewsForReveal = (): readonly MountedViewEntry[] => {
    const views = getMountedViewsForEditor(editor);
    const contained: MountedViewEntry[] = [];
    const rest: MountedViewEntry[] = [];
    for (const v of views) {
      if (isViewContainedIn(v, mountedViewEntry)) contained.push(v);
      else rest.push(v);
    }
    if (isSubView) {
      const ownParent = (editor as { readonly editor?: Editor }).editor;
      const related = rest.filter((v) => {
        if (!v.editable.isConnected) return false;
        const vParent = (v.editor as { readonly editor?: Editor }).editor;
        return (
          v.editor === editor ||
          vParent === editor ||
          (ownParent !== undefined && vParent === ownParent)
        );
      });
      return [...contained, ...related];
    }
    return [...contained, ...rest];
  };
  const findMountedNestedView = (
    targetRoot: string
  ): MountedViewEntry | undefined =>
    getMountedViewsForReveal().find((v) => v.root === targetRoot);
  const targetObj = target as Record<string, any> | null | undefined;
  const rawTargetRoot =
    targetObj && typeof targetObj === 'object'
      ? (targetObj.root ??
        (hasKeys(targetObj, 'anchor', 'focus') &&
        targetObj.anchor &&
        typeof targetObj.anchor === 'object'
          ? (targetObj.anchor as { readonly root?: unknown }).root
          : undefined))
      : undefined;
  const normTargetRoot =
    typeof rawTargetRoot === 'string' &&
    rawTargetRoot.length > 0 &&
    rawTargetRoot !== 'main'
      ? rawTargetRoot
      : undefined;

  if (normTargetRoot !== undefined && normTargetRoot !== root) {
    const mountedNested = findMountedNestedView(normTargetRoot);
    if (mountedNested && mountedNested !== mountedViewEntry) {
      return Boolean(mountedNested.reveal?.(target, scrollOpts));
    }
  }

  const args = {
    doc,
    editable,
    findDOMNodeForTarget,
    foreignSurfaces,
    getBlockElement: slotView.getBlockElement,
    getMountedViews: getMountedViewsForReveal,
    getRootChildren: () => editor.read.children(root),
    isDestroyed,
    isVirtualized: Boolean(slotView?.isVirtualized),
    liveViewport,
    mountedViewEntry,
    resolvePointToDOM,
    resolvePrimaryScrollContainer,
    resolveRangeToDOM,
    revealVirtualBlockIfOffscreen,
    root,
    scrollOpts,
    target,
  };

  const isSameRoot = normTargetRoot === undefined || normTargetRoot === root;
  const targetPath: Path | null = Array.isArray(target)
    ? (target as Path)
    : hasKeys(targetObj, 'anchor', 'focus') &&
        hasKeys(targetObj?.anchor, 'path', 'offset') &&
        Array.isArray(targetObj?.anchor.path)
      ? (targetObj.anchor.path as Path)
      : hasKeys(targetObj, 'path', 'offset') && Array.isArray(targetObj?.path)
        ? (targetObj.path as Path)
        : null;
  const revealLocalPath = (): boolean => {
    let revealed = false;
    if (
      targetPath &&
      targetPath.length > 0 &&
      typeof liveViewport?.reveal === 'function' &&
      liveViewport.reveal(targetPath, 'auto') === true
    ) {
      revealed = true;
    }
    if (
      slotView?.isVirtualized &&
      targetPath &&
      typeof targetPath[0] === 'number' &&
      revealVirtualBlockIfOffscreen(targetPath[0])
    ) {
      revealed = true;
    }
    return revealed;
  };

  if (isSameRoot && scrollOpts === undefined) {
    const didReveal = revealLocalPath();
    const domEl: HTMLElement | null =
      findDOMNodeForTarget(targetPath ?? target) ??
      (targetPath && typeof targetPath[0] === 'number'
        ? slotView.getBlockElement(targetPath[0])
        : null);
    const foreignEl = domEl
      ? domEl.getAttribute('data-foreign-surface') === 'external-text'
        ? domEl
        : (domEl.querySelector<HTMLElement>(
            '[data-foreign-surface="external-text"]'
          ) ??
          domEl.closest<HTMLElement>('[data-foreign-surface]') ??
          null)
      : null;
    if (!foreignEl) return didReveal;
  }

  return revealInMount(args);
};

const resolveRangeToDOMRich: InputHandlers['resolveRangeToDOMRich'] = (
  ctx,
  range
) => {
  const {
    doc,
    findViewForRoot,
    hasKeys,
    mountedViewEntry,
    normalizeTargetRoot,
    resolvePointToDOM,
    root,
  } = ctx;
  const rangeObj = range as Record<string, any> | null | undefined;
  if (!rangeObj || !hasKeys(rangeObj, 'anchor', 'focus')) return null;
  if (
    !hasKeys(rangeObj.anchor, 'path', 'offset') ||
    !hasKeys(rangeObj.focus, 'path', 'offset')
  ) {
    return null;
  }
  const aPt = rangeObj.anchor as unknown as Point;
  const fPt = rangeObj.focus as unknown as Point;
  const targetRoot = normalizeTargetRoot(
    (range as { readonly root?: unknown }).root ?? aPt.root ?? fPt.root
  );
  if (targetRoot !== root) {
    const targetView = findViewForRoot(targetRoot);
    if (targetView && targetView !== mountedViewEntry) {
      return targetView.resolveDOMRange?.(range) ?? null;
    }
    return null;
  }
  const len = Math.min(aPt.path.length, fPt.path.length);
  let cmp = 0;
  for (let i = 0; i < len; i += 1) {
    if (aPt.path[i] !== fPt.path[i]) {
      cmp = aPt.path[i] - fPt.path[i];
      break;
    }
  }
  if (cmp === 0) {
    cmp = aPt.path.length - fPt.path.length || aPt.offset - fPt.offset;
  }
  const collapsed = cmp === 0;
  const [startPt, endPt] = cmp <= 0 ? [aPt, fPt] : [fPt, aPt];
  const start = resolvePointToDOM(
    targetRoot !== undefined && startPt.root === undefined
      ? { ...startPt, root: targetRoot }
      : startPt,
    !collapsed
  );
  const end = resolvePointToDOM(
    targetRoot !== undefined && endPt.root === undefined
      ? { ...endPt, root: targetRoot }
      : endPt,
    false
  );
  if (!start || !end) return null;
  try {
    const domRange = doc.createRange();
    domRange.setStart(start.node, start.offset);
    domRange.setEnd(end.node, end.offset);
    return domRange;
  } catch {
    return null;
  }
};

const resolveRangeRich: InputHandlers['resolveRangeRich'] = (
  ctx,
  domRange,
  opts
) => {
  const { resolveDomEndpoint, root } = ctx;
  if (!domRange || typeof domRange !== 'object') return null;
  const exactMatch = opts?.exactMatch;
  const buildRange = (a: Point | null, f: Point | null) =>
    a && f
      ? {
          anchor: a,
          focus: f,
          kind: 'text' as const,
          ...(root !== undefined ? { root } : {}),
        }
      : null;
  if ('anchorNode' in domRange && 'focusNode' in domRange) {
    const sel = domRange as globalThis.Selection;
    if (sel.anchorNode && sel.focusNode) {
      const resolved = buildRange(
        resolveDomEndpoint(sel.anchorNode, sel.anchorOffset, exactMatch),
        resolveDomEndpoint(sel.focusNode, sel.focusOffset, exactMatch)
      );
      if (resolved) return resolved;
    }
    if (sel.rangeCount > 0) {
      try {
        const r = readDOMSelectionRange(sel);
        if (!r) return null;
        return buildRange(
          resolveDomEndpoint(r.startContainer, r.startOffset, exactMatch),
          resolveDomEndpoint(r.endContainer, r.endOffset, exactMatch)
        );
      } catch {
        return null;
      }
    }
    return null;
  }
  const r = domRange as Range;
  return buildRange(
    resolveDomEndpoint(r.startContainer, r.startOffset, exactMatch),
    resolveDomEndpoint(r.endContainer, r.endOffset, exactMatch)
  );
};

const resolveRangeRectRich: InputHandlers['resolveRangeRectRich'] = (
  ctx,
  range
) => {
  const domRange =
    range && typeof (range as Range).getBoundingClientRect === 'function'
      ? (range as Range)
      : ctx.resolveRangeToDOM(range);
  if (!domRange) return null;
  const isUsable = (rect: DOMRect | null | undefined): rect is DOMRect =>
    Boolean(
      rect &&
      Number.isFinite(rect.left) &&
      Number.isFinite(rect.top) &&
      Number.isFinite(rect.right) &&
      Number.isFinite(rect.bottom) &&
      (rect.width > 0 || rect.height > 0)
    );
  if (typeof domRange.getClientRects === 'function') {
    for (const rect of Array.from(domRange.getClientRects()) as DOMRect[]) {
      if (isUsable(rect)) return rect;
    }
  }
  const boundingRect = domRange.getBoundingClientRect?.();
  return isUsable(boundingRect) ? boundingRect : null;
};

const resolveActiveViewForSameRootRich: InputHandlers['resolveActiveViewForSameRootRich'] =
  (ctx) => {
    const {
      doc,
      editor,
      getLastFocusedViewForEditor,
      getMountedViewsForEditor,
      mountedViewEntry,
      root,
    } = ctx;
    const sameRootViews = getMountedViewsForEditor(editor).filter(
      (v: any) =>
        v.editor === editor && v.root === root && v.editable.isConnected
    );
    if (sameRootViews.length <= 1) return mountedViewEntry;
    const active = getDeepestActiveElement(doc);
    if (active) {
      const directHit = sameRootViews.find(
        (v: any) => v.editable === active || v.editable.contains(active)
      );
      if (directHit) return directHit;
      let cur: Element | null = active;
      while (cur) {
        let match: any = null;
        let count = 0;
        for (const v of sameRootViews) {
          if (cur.contains(v.editable)) {
            match = v;
            count += 1;
            if (count > 1) break;
          }
        }
        if (count === 1 && match) return match;
        if (count > 1) break;
        cur = cur.parentElement;
      }
    }
    const lastFocused = getLastFocusedViewForEditor(editor);
    return lastFocused && sameRootViews.includes(lastFocused)
      ? lastFocused
      : mountedViewEntry;
  };

const findDOMNodeInViewRich: InputHandlers['findDOMNodeInViewRich'] = (
  editor,
  view,
  target
) => {
  const viewRoot = view.root;
  const keyStr =
    typeof target === 'string' || typeof target === 'number'
      ? String(target)
      : null;
  if (keyStr !== null) {
    const directEl =
      view.editable.querySelector(
        `[data-editor-node-key="${keyStr}"],[data-node-key="${keyStr}"]`
      ) ?? view.editable.querySelector(`[data-widget-key="${keyStr}"]`);
    if (directEl) return directEl as HTMLElement;
  }
  const resolvedEntry =
    keyStr !== null
      ? editor.read.nodes.get(
          target as any,
          viewRoot !== undefined ? { root: viewRoot } : undefined
        )
      : null;
  const p = Array.isArray(target)
    ? (target as Path)
    : resolvedEntry
      ? resolvedEntry[1]
      : target && typeof target === 'object'
        ? editor.read.nodes.path(target as Descendant, viewRoot)
        : null;
  if (!p?.length) return null;
  const node = editor.read.node(p, viewRoot);
  if (!node) return null;
  if (resolvedEntry && node !== resolvedEntry[0]) return null;
  if (
    target &&
    typeof target === 'object' &&
    !Array.isArray(target) &&
    node !== target
  ) {
    return null;
  }
  const blockEl = view.getBlockElement(p[0]);
  if (!blockEl) return null;
  const esc = (s: string) =>
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(s)
      : s.replace(/["\\]/g, '\\$&');
  if (p.length === 1) {
    const wKey = blockEl.getAttribute('data-widget-key');
    if (wKey && !blockEl.hasAttribute('data-editor-node-key')) {
      const safeKey = esc(wKey);
      const inner = blockEl.querySelector(
        `[data-editor-node="element"][data-editor-node-key="${safeKey}"],[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
      );
      if (inner) return inner as HTMLElement;
    }
    return blockEl;
  }
  const key = editor.read.key(node, viewRoot);
  if (key !== null) {
    const safeKey = esc(String(key));
    const direct = blockEl.querySelector(
      `[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
    );
    if (direct) return direct as HTMLElement;
    const widgetEl = blockEl.querySelector(`[data-widget-key="${safeKey}"]`);
    if (widgetEl) {
      return (
        (widgetEl.querySelector(
          '[data-editor-node="element"]'
        ) as HTMLElement | null) ?? (widgetEl as HTMLElement)
      );
    }
  }
  return blockEl;
};

const resolvePrimaryScrollContainerRich: InputHandlers['resolvePrimaryScrollContainerRich'] =
  (ctx) => {
    const { adopt, doc, editable, host, options, scrollTarget } = ctx;
    if (options.scrollContainer) return options.scrollContainer;
    const win = doc.defaultView;
    if (win && typeof win.getComputedStyle === 'function') {
      let cur: HTMLElement | null = adopt ? editable : host;
      while (cur && cur !== doc.body && cur !== doc.documentElement) {
        const ov = win.getComputedStyle(cur).overflowY;
        if (
          (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
          cur.scrollHeight > cur.clientHeight
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
    return scrollTarget ?? null;
  };

const revealVirtualBlockIfOffscreenRich: InputHandlers['revealVirtualBlockIfOffscreenRich'] =
  (ctx, blockIdx) => {
    const { editor, repairTextHosts, root, slotView } = ctx;
    if (!slotView.isVirtualized || !slotView.scrollTo) return false;
    if (blockIdx < 0 || blockIdx >= editor.read.blockCount(root)) return false;
    const metrics = slotView.getBlockOffset?.(blockIdx);
    const vp = slotView.getViewportMetrics?.();
    if (!metrics || !vp) return false;
    const mountedEl = slotView.getBlockElement(blockIdx);
    const offscreen =
      !mountedEl ||
      metrics.offset < vp.scrollTop ||
      metrics.offset + metrics.height > vp.scrollTop + vp.viewportHeight;
    if (!offscreen) return false;
    const targetTop = Math.max(
      0,
      Math.round(
        metrics.offset - Math.max(0, (vp.viewportHeight - metrics.height) / 3)
      )
    );
    slotView.scrollTo(targetTop);
    repairTextHosts?.();
    return true;
  };

export const domHost = {
  findEventRange,
  focusDomHostRich,
  redrawBlocksRich,
  findDOMNodeForTargetRich,
  revealMountRich,
  resolveRangeToDOMRich,
  resolveRangeRich,
  resolveRangeRectRich,
  resolveActiveViewForSameRootRich,
  findDOMNodeInViewRich,
  resolvePrimaryScrollContainerRich,
  revealVirtualBlockIfOffscreenRich,
};
