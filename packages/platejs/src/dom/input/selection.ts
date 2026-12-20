import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Point,
} from '../../core';
import { readActiveDragSession } from '../drag-session';
import {
  comparePoints,
  findFirstLeafPath,
  findEnclosingBlockEl,
  isInlineTypeName,
  isInsideNestedEditorRoot,
} from '../input-helpers';
import { clearDOMSelection } from '../selection-writes';
import type { InputHandlers } from './handler-types';

export const isPathInsideHiddenSkipBoundary: InputHandlers['isPathInsideHiddenSkipBoundary'] =
  (slotView, path) => {
    if (path.length === 0) return false;
    const blockEl = slotView.getBlockElement(path[0]);
    if (!blockEl) return false;
    const boundaryEls: HTMLElement[] = [];
    if (blockEl.hasAttribute('data-editor-dom-coverage-boundary')) {
      boundaryEls.push(blockEl);
    }
    for (const el of blockEl.querySelectorAll<HTMLElement>(
      '[data-editor-dom-coverage-boundary]'
    )) {
      boundaryEls.push(el);
    }
    for (const el of boundaryEls) {
      const selPolicy = el.getAttribute(
        'data-editor-dom-coverage-selection-policy'
      );
      if (selPolicy === 'materialize' || selPolicy === 'model') continue;
      const rawId = el.getAttribute('data-editor-dom-coverage-boundary') ?? '';
      const rangeMatch = /^boundary:([\d.]*):(\d+)-(\d+)$/.exec(rawId);
      if (rangeMatch) {
        const ownerPath =
          rangeMatch[1].length > 0 ? rangeMatch[1].split('.').map(Number) : [];
        const fromIdx = Number(rangeMatch[2]);
        const toIdx = Number(rangeMatch[3]);
        if (
          path.length > ownerPath.length &&
          ownerPath.every((seg, i) => path[i] === seg) &&
          path[ownerPath.length] >= fromIdx &&
          path[ownerPath.length] <= toIdx
        ) {
          return true;
        }
        continue;
      }
      const selfMatch = /^boundary:([\d.]+):self$/.exec(rawId);
      if (selfMatch) {
        const ownerPath = selfMatch[1].split('.').map(Number);
        if (
          path.length >= ownerPath.length &&
          ownerPath.every((seg, i) => path[i] === seg)
        ) {
          return true;
        }
      }
    }
    return false;
  };

export const isSetRootOwner: InputHandlers['isSetRootOwner'] = (
  editor,
  targetRoot
) => {
  const scanNodes = (
    nodes: readonly Descendant[]
  ): { readonly ownerType: string; readonly slot: string } | null => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      const cr = (n as { readonly childRoots?: unknown }).childRoots;
      if (cr && typeof cr === 'object' && !Array.isArray(cr)) {
        for (const [slot, rootName] of Object.entries(
          cr as Record<string, unknown>
        )) {
          if (rootName === targetRoot) {
            return { ownerType: n.type, slot };
          }
        }
      }
      if (n.children.length > 0) {
        const nested = scanNodes(n.children);
        if (nested) return nested;
      }
    }
    return null;
  };
  const docVal = editor.read.value();
  let owner = scanNodes(docVal.children);
  if (!owner && docVal.roots) {
    for (const rootList of Object.values(docVal.roots)) {
      if (!Array.isArray(rootList)) continue;
      owner = scanNodes(rootList);
      if (owner) break;
    }
  }
  if (!owner) return false;
  const isSlotSet = (cr: unknown): boolean => {
    if (!cr || typeof cr !== 'object' || Array.isArray(cr)) return false;
    const slotSpec = (cr as Record<string, unknown>)[owner.slot];
    if (!slotSpec || typeof slotSpec !== 'object') return false;
    const { structure } = slotSpec as { readonly structure?: unknown };
    return Boolean(
      structure &&
      typeof structure === 'object' &&
      (structure as { readonly kind?: unknown }).kind === 'set'
    );
  };
  const elDef = editor.kit.schema.element(owner.ownerType);
  if (isSlotSet(elDef?.contentRoots)) return true;
  if (isSlotSet(editor.kit.schema.getElementContentRoots?.(owner.ownerType))) {
    return true;
  }
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | {
          readonly elements?: Record<
            string,
            { readonly contentRoots?: unknown }
          >;
        }
      | undefined;
    if (
      rawSchema?.elements &&
      Object.hasOwn(rawSchema.elements, owner.ownerType) &&
      isSlotSet(rawSchema.elements[owner.ownerType]?.contentRoots)
    ) {
      return true;
    }
  }
  return false;
};

export const handleRichSelectionChangeClamps: InputHandlers['handleRichSelectionChangeClamps'] =
  (ctx, params) => {
    const {
      applyClampedSelection,
      editable,
      editor,
      getBlock,
      getMemberEdgePoint,
      isSchemaInline,
      isSetRoot,
      isVoidBlock,
      ps,
      readNode,
      root,
      withRoot,
    } = ctx;
    const { anchor, domSel, focus, hintIdx } = params;

    const nestedFocusRoot = isInsideNestedEditorRoot(
      editable,
      domSel.focusNode
    );
    if (nestedFocusRoot) {
      const nestedBlockEl = findEnclosingBlockEl(
        editable,
        nestedFocusRoot,
        hintIdx
      );
      if (nestedBlockEl && typeof nestedBlockEl.__edBlockIdx === 'number') {
        const nestedIdx = nestedBlockEl.__edBlockIdx;
        const nestedBlock = getBlock(nestedIdx);
        let clampedFocus: Point | null = null;
        if (
          nestedBlock &&
          isElementNode(nestedBlock) &&
          isVoidBlock(nestedBlock) &&
          !isInlineTypeName(nestedBlock.type, isSchemaInline)
        ) {
          clampedFocus = {
            offset: 0,
            path: findFirstLeafPath(nestedBlock.children, [nestedIdx]),
          };
        } else {
          const totalBlocks = editor.read.blockCount(root);
          if (anchor.path[0] < nestedIdx) {
            clampedFocus =
              nestedIdx + 1 < totalBlocks
                ? getMemberEdgePoint(nestedIdx + 1, false)
                : getMemberEdgePoint(anchor.path[0], true);
          } else if (anchor.path[0] > nestedIdx) {
            clampedFocus =
              nestedIdx - 1 >= 0
                ? getMemberEdgePoint(nestedIdx - 1, true)
                : getMemberEdgePoint(anchor.path[0], false);
          }
        }
        if (clampedFocus) {
          applyClampedSelection(anchor, clampedFocus);
        }
      }
      return { handled: true, resolvedFocus: null };
    }

    if (isSetRoot()) {
      if (ps.pendingKeyNavClamp !== null && !ps.pointerDownInDoc) {
        const clamp = ps.pendingKeyNavClamp;
        ps.pendingKeyNavClamp = null;
        if (
          !focus ||
          anchor.path[0] !== clamp.memberIdx ||
          focus.path[0] !== clamp.memberIdx
        ) {
          const movedBefore = focus
            ? focus.path[0] < clamp.memberIdx
            : anchor.path[0] !== clamp.memberIdx
              ? anchor.path[0] < clamp.memberIdx
              : Boolean(
                  domSel.anchorNode &&
                  domSel.focusNode &&
                  domSel.anchorNode.compareDocumentPosition(domSel.focusNode) &
                    2
                );
          const edgePt = getMemberEdgePoint(clamp.memberIdx, !movedBefore);
          if (edgePt) {
            applyClampedSelection(
              clamp.shiftKey ? clamp.anchor : edgePt,
              edgePt
            );
            return { handled: true, resolvedFocus: null };
          }
        }
      }
      const memberIdx =
        ps.pointerDownInEditable && ps.pointerAnchorMemberIdx !== null
          ? ps.pointerAnchorMemberIdx
          : anchor.path[0];
      if (!focus) {
        const draggedBefore = Boolean(
          domSel.anchorNode &&
          domSel.focusNode &&
          domSel.anchorNode.compareDocumentPosition(domSel.focusNode) & 2
        );
        const edgePt = getMemberEdgePoint(memberIdx, !draggedBefore);
        if (edgePt) applyClampedSelection(anchor, edgePt);
        return { handled: true, resolvedFocus: null };
      }
      if (anchor.path[0] !== memberIdx || focus.path[0] !== memberIdx) {
        if (anchor.path[0] === memberIdx) {
          const edgePt = getMemberEdgePoint(
            memberIdx,
            !(focus.path[0] < memberIdx)
          );
          if (edgePt) applyClampedSelection(anchor, edgePt);
          return { handled: true, resolvedFocus: null };
        }
        if (focus.path[0] === memberIdx) {
          const edgePt = getMemberEdgePoint(
            memberIdx,
            !(anchor.path[0] < memberIdx)
          );
          if (edgePt) applyClampedSelection(edgePt, focus);
          return { handled: true, resolvedFocus: null };
        }
      }
    }

    if (!focus) return { handled: true, resolvedFocus: null };

    let resolvedFocus = focus;
    if (
      !domSel.isCollapsed &&
      comparePoints(anchor, resolvedFocus) < 0 &&
      resolvedFocus.path.length >= 3 &&
      (ps.pointerDownInEditable || ps.pointerUpSelectionSync) &&
      ps.hasDragClientPos
    ) {
      const inlinePath = resolvedFocus.path.slice(0, -1);
      const inlineNode = readNode(inlinePath);
      const leafIdx = resolvedFocus.path.at(-1) ?? 0;
      const focusLeaf = readNode(resolvedFocus.path);
      if (
        inlineNode &&
        isElementNode(inlineNode) &&
        isInlineTypeName(inlineNode.type, isSchemaInline) &&
        leafIdx === inlineNode.children.length - 1 &&
        focusLeaf &&
        isTextNode(focusLeaf) &&
        resolvedFocus.offset >= focusLeaf.text.length
      ) {
        const blockPath = inlinePath.slice(0, -1);
        const inlineIdx = inlinePath.at(-1) ?? 0;
        const trailingSibPath = [...blockPath, inlineIdx + 1];
        const trailingSib = readNode(trailingSibPath);
        if (trailingSib && isTextNode(trailingSib)) {
          const focusEl =
            domSel.focusNode && domSel.focusNode.nodeType === 1
              ? (domSel.focusNode as HTMLElement)
              : (domSel.focusNode?.parentElement ?? null);
          const inlineDomEl =
            focusEl?.closest<HTMLElement>(
              '[data-editor-node="element"], [data-editor-widget="element"], a'
            ) ?? null;
          const rects = inlineDomEl?.getClientRects?.();
          const lastRect =
            rects && rects.length > 0
              ? rects.item(rects.length - 1)
              : inlineDomEl?.getBoundingClientRect?.();
          if (
            lastRect &&
            lastRect.width > 0 &&
            (ps.lastDragClientY > lastRect.bottom ||
              (ps.lastDragClientY >= lastRect.top - 4 &&
                ps.lastDragClientY <= lastRect.bottom + 4 &&
                ps.lastDragClientX >= lastRect.right))
          ) {
            resolvedFocus = withRoot({ offset: 0, path: trailingSibPath });
          }
        }
      }
    }
    return { handled: false, resolvedFocus };
  };

export const handleRichSelectionChangePre: InputHandlers['handleRichSelectionChangePre'] =
  (ctx, rawEvent, domSel) => {
    const {
      applyClampedSelection,
      editable,
      editor,
      getMemberEdgePoint,
      inEditable,
      isSetRoot,
      ps,
      root,
      setCachedDomSel,
    } = ctx;
    if (
      ps.pendingKeyNavClamp !== null &&
      !ps.pointerDownInDoc &&
      isSetRoot() &&
      domSel?.anchorNode &&
      domSel.focusNode &&
      (!inEditable(domSel.anchorNode) || !inEditable(domSel.focusNode))
    ) {
      const clamp = ps.pendingKeyNavClamp;
      ps.pendingKeyNavClamp = null;
      const targetNode = inEditable(domSel.focusNode)
        ? domSel.anchorNode
        : domSel.focusNode;
      const movedBefore = Boolean(
        editable.compareDocumentPosition(targetNode) & 2
      );
      const edgePt = getMemberEdgePoint(clamp.memberIdx, !movedBefore);
      if (edgePt) {
        applyClampedSelection(clamp.shiftKey ? clamp.anchor : edgePt, edgePt);
      }
      return true;
    }
    if (editable.hasAttribute('data-editor-marquee-active')) {
      ps.sawMarqueeDuringPointer = true;
      const rawMarqueeSel = editor.read.selection();
      if (rawMarqueeSel && rawMarqueeSel.kind !== 'text') {
        const rawSelRoot = (rawMarqueeSel as { readonly root?: string }).root;
        if (
          (rawSelRoot === 'main' ? undefined : rawSelRoot) === root &&
          domSel &&
          (inEditable(domSel.anchorNode) || inEditable(domSel.focusNode))
        ) {
          ps.suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            ps.suppressSelectionSync = false;
          }
        }
      }
      return true;
    }
    const rawSelNow = editor.read.selection();
    if (
      rawSelNow &&
      rawSelNow.kind !== 'text' &&
      rawEvent?.isTrusted !== false &&
      ((!ps.pointerDownInEditable &&
        !ps.touchPointerDownInEditable &&
        !ps.pointerUpSelectionSync) ||
        ps.pointerDownSelectedObject) &&
      (domSel?.isCollapsed ||
        ps.pointerDownSelectedObject ||
        (rawSelNow.kind === 'grid' && !ps.pointerDownInDoc))
    ) {
      const rawSelRoot = (rawSelNow as { readonly root?: string }).root;
      if (
        (rawSelRoot === 'main' ? undefined : rawSelRoot) === root &&
        domSel &&
        (inEditable(domSel.anchorNode) || inEditable(domSel.focusNode))
      ) {
        ps.suppressSelectionSync = true;
        try {
          clearDOMSelection(domSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          ps.suppressSelectionSync = false;
        }
        return true;
      }
    }
    return false;
  };

export const handleNonTextSyncSelectionRich: InputHandlers['handleNonTextSyncSelectionRich'] =
  (ctx, rawSel) => {
    const {
      FORM_TAGS,
      doc,
      editable,
      getDomSel,
      getEditableActiveElement,
      getNodeSelectionFocus,
      inEditable,
      ps,
      resolveNodeSelectionFocusTarget,
      root,
      setCachedDomSel,
      setLastInteractedEditable,
    } = ctx;
    const clearDomSelInThisRoot = (s: globalThis.Selection | null) => {
      if (
        s &&
        s.rangeCount > 0 &&
        ((s.anchorNode &&
          inEditable(s.anchorNode) &&
          !isInsideNestedEditorRoot(editable, s.anchorNode)) ||
          (s.focusNode &&
            inEditable(s.focusNode) &&
            !isInsideNestedEditorRoot(editable, s.focusNode)))
      ) {
        ps.suppressSelectionSync = true;
        try {
          clearDOMSelection(s);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          ps.suppressSelectionSync = false;
        }
      }
    };
    const rawSelRoot = (rawSel as { readonly root?: string }).root;
    const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
    if (normRawSelRoot === root) {
      ps.focusNonTextGuardUntil = Math.max(
        ps.focusNonTextGuardUntil,
        performance.now() + 150
      );
    }
    clearDomSelInThisRoot(getDomSel());
    if (rawSel.kind === 'node' || rawSel.kind === 'grid') {
      if (ps.pointerUpSelectionSyncTimer !== null) {
        clearTimeout(ps.pointerUpSelectionSyncTimer);
        ps.pointerUpSelectionSyncTimer = null;
      }
      ps.pointerUpSelectionSync = false;
      ps.allowVirtualizedPointerUp = false;
      if (normRawSelRoot === root) {
        const focusTarget =
          rawSel.kind === 'node'
            ? resolveNodeSelectionFocusTarget(getNodeSelectionFocus())
            : editable;
        const activeEl = getEditableActiveElement();
        const hasExternalFocus = Boolean(
          doc.hasFocus?.() &&
          activeEl &&
          activeEl !== doc.body &&
          activeEl !== doc.documentElement &&
          !editable.contains(activeEl) &&
          activeEl !== focusTarget
        );
        const gridFocusBlocked =
          rawSel.kind === 'grid' &&
          Boolean(
            activeEl &&
            (editable.contains(activeEl) ||
              FORM_TAGS.has(activeEl.tagName) ||
              activeEl.getAttribute('contenteditable') === 'true')
          );
        if (
          focusTarget &&
          focusTarget.isConnected &&
          activeEl !== focusTarget &&
          !hasExternalFocus &&
          !readActiveDragSession(doc) &&
          !gridFocusBlocked
        ) {
          setLastInteractedEditable(editable);
          focusTarget.focus({ preventScroll: true });
        }
        clearDomSelInThisRoot(getDomSel());
      }
    }
  };
