import {
  blockCount,
  type Descendant,
  type Editor,
  isElementNode,
  nodeGet,
  type NodeKey,
  nodeKey,
  nodesPath,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  transferCheck,
  transferNodes,
} from '../../../core';
import { getRawSession } from '../../../core/commit-pipeline';
import {
  clearDropIndicators,
  type DOMDragPortApi,
  DRAG_INDEX_MIME,
  type DragRuntimeHandle,
  type DropIndicator,
  type MountedViewEntry,
  publishDropIndicator,
  readDropIndicator,
  type ResolvedBlockDropTarget,
  subscribeDropIndicator,
} from '../../../dom/drag-registry';
import {
  attachFragmentMetadataToHtml,
  serializeClipboardSliceHtml,
} from '../../../dom/html-clipboard';
import type { DOMSyncTrack } from '../../../dom/types';
import {
  type BandHit,
  blockNodeSel,
  type Candidate,
  cloneNodeClean,
  closestHost,
  collectPlainText,
  consumeDrag,
  elAt,
  ELEMENT_HOST_SELECTOR,
  encodeDragFragment,
  eventTargetElement,
  findNodeEntryByKey,
  FRAGMENT_MIME,
  getDragListDepth,
  getDragListKind,
  holdsBlockChildren,
  inRect,
  isClosedDetails,
  isHardReject,
  isNodeObj,
  isSameDoc,
  isSameOrInside,
  isSessionSwapped,
  openClosedDetails,
  type ResolvedNodeEntry,
  resolveEntriesByKeys,
  REST_TO_OPEN_MS,
  SHARED_EDGE_PX,
  siblingsAt,
} from './drag-drop-adapters';
import { executeBlockDrop } from './drag-execute';
import {
  type ActiveDragSession,
  beginDragSession,
  type DragSlicePayload,
  endActiveDragSession,
  getGlobalDragStore,
  isCopyModifierActive,
  readActiveDragSession,
  readMatchingDragSession,
  recordDragOverCoordinates,
  resolveDropCoordinates,
  stopDragAutoscroll,
} from './drag-session';
import {
  cancelDragRest,
  clearDragScrollRepaint,
  handleBlockDragOver,
  markDragging,
  rectOf,
  retainCopyModifierTracker,
  scheduleDragRest,
  setDragScrollRepaint,
  stepDragAutoscroll,
} from './drag-session-runtime';
import {
  allowsPayloadInParent,
  anchorAt,
  axisOf,
  bandsAt,
  blocksAt,
  canDropOnSide,
  edgeOf,
  elementUnder,
  findClosedDetailsUnder,
  findTargetViewForPoint,
  inEndStrip,
  isNativeTextSelectionDrag,
  levelAt,
  makeResolvedTarget,
  paddingSide,
  previewOf,
  resolveBlockEntryFromHost,
  resolveHostForNode,
  resolveTopLevelBlock,
} from './drag-targeting';

export type { DragRuntimeHandle, MountedViewEntry };

function createDOMDragApi(view: MountedViewEntry): DOMDragPortApi {
  const { editable, editor, root } = view;
  const doc = editable.ownerDocument;

  const publishIndicator = (
    targetEditable: HTMLElement,
    targetEditor: Editor,
    indicator: DropIndicator | null
  ) => {
    publishDropIndicator(targetEditable, indicator);
    publishDropIndicator(targetEditor, indicator);
    try {
      targetEditable.dispatchEvent(
        // oxlint-disable-next-line plate/no-branded-value -- legacy drop-indicator event name compatibility; expires 2027-03-15; approved zbeyens
        new CustomEvent('plate:drop-indicator', {
          bubbles: false,
          detail: { editable: targetEditable, editor: targetEditor, indicator },
        })
      );
    } catch {
      // Ignore synthetic event errors in restricted DOM environments.
    }
  };

  const indicate: DOMDragPortApi['indicate'] = (target) => {
    if (!target) {
      publishIndicator(editable, editor, null);
      return;
    }
    const targetView =
      'targetView' in target && target.targetView ? target.targetView : view;
    const indicator: DropIndicator = Object.freeze({
      axis: target.axis,
      edge: target.edge,
      key: target.key,
      line: Object.freeze({ ...target.line }),
    });
    clearDropIndicators(
      new Set<object>([targetView.editable, targetView.editor])
    );
    publishIndicator(targetView.editable, targetView.editor, indicator);
  };

  const resolveTargetInternal = (
    rawInput: Parameters<DOMDragPortApi['resolveTarget']>[0],
    opts: Parameters<DOMDragPortApi['resolveTarget']>[1],
    allowPaddingClamp: boolean
  ): ResolvedBlockDropTarget | null => {
    const coords = resolveDropCoordinates(doc, editable, rawInput);
    const activeSession = readActiveDragSession(doc);
    const sourceEditor = opts?.from ?? activeSession?.sourceEditor ?? editor;
    const sourceRoot =
      activeSession &&
      getRawSession(activeSession.sourceEditor) === getRawSession(sourceEditor)
        ? activeSession.sourceRoot
        : root;

    const rawExternal = opts?.insert ?? opts?.files;
    const externalPayload: Descendant[] = rawExternal
      ? Array.isArray(rawExternal)
        ? rawExternal
        : [rawExternal as Descendant]
      : [];
    const isExternalInsert = externalPayload.length > 0;
    const draggedKeys =
      opts?.nodes ??
      (activeSession?.kind === 'block' ? activeSession.nodeKeys : []);
    const draggedEntries = isExternalInsert
      ? []
      : resolveEntriesByKeys(sourceEditor, draggedKeys, sourceRoot);
    if (!draggedEntries) return null;

    const targetView = findTargetViewForPoint(
      view,
      coords.clientX,
      coords.clientY,
      coords.target,
      opts?.nodes ? editor : undefined
    );
    if (
      !targetView ||
      targetView.isReadOnly() ||
      blockCount(targetView.editor, targetView.root) === 0
    ) {
      return null;
    }

    const { editor: targetEditor, root: targetRoot } = targetView;
    const sameDoc = isSameDoc(
      sourceEditor,
      targetEditor,
      sourceRoot,
      targetRoot
    );
    const isCopy = Boolean(
      isExternalInsert ||
      (opts?.copy ??
        (activeSession?.copyOnly ||
          isCopyModifierActive(doc, rawInput) ||
          (activeSession &&
            getRawSession(activeSession.sourceEditor) !==
              getRawSession(targetEditor))))
    );
    const payloadNodes: readonly Descendant[] = isExternalInsert
      ? externalPayload
      : draggedEntries.map((e) => e.node);

    const admit = (
      candidate: Candidate,
      edge: 'after' | 'before' | 'inside'
    ): { readonly admitted: boolean; readonly reason?: string } => {
      if (
        edge === 'inside' &&
        !holdsBlockChildren(targetEditor, candidate.node)
      ) {
        return { admitted: false, reason: 'schema' };
      }
      const destParentPath =
        edge === 'inside' ? candidate.path : candidate.path.slice(0, -1);
      const destParentNode = destParentPath.length
        ? elAt(targetEditor, destParentPath, targetRoot)
        : null;
      const insertIdx =
        edge === 'inside'
          ? candidate.node.children.length
          : (candidate.path.at(-1) ?? 0) + (edge === 'after' ? 1 : 0);

      if (sameDoc && !isCopy && draggedEntries.length) {
        if (isSameOrInside(candidate.path, draggedEntries)) {
          return { admitted: false, reason: 'inside-source' };
        }
        if (draggedEntries.length === 1) {
          const from = draggedEntries[0].path;
          const fromIdx = from.at(-1);
          if (
            fromIdx !== undefined &&
            from.length === destParentPath.length + 1 &&
            pathEquals(from.slice(0, -1), destParentPath) &&
            insertIdx - Number(fromIdx < insertIdx) === fromIdx
          ) {
            return { admitted: false, reason: 'no-op' };
          }
        }
      }
      if (destParentNode?.type === 'details') {
        const dk = nodeKey(targetEditor, destParentNode, targetRoot);
        if (
          insertIdx === 0 ||
          isClosedDetails(
            targetEditor,
            destParentNode,
            dk,
            resolveHostForNode(targetView, destParentPath, dk)
          )
        ) {
          return { admitted: false, reason: 'policy' };
        }
      }
      if (!allowsPayloadInParent(targetEditor, destParentNode, payloadNodes)) {
        return { admitted: false, reason: 'schema' };
      }
      if (sameDoc && draggedEntries.length) {
        const check = transferCheck(
          targetEditor,
          {
            nodes: draggedEntries.map((e) => e.key),
            ...(targetRoot !== undefined && { root: targetRoot }),
            to: { edge, key: candidate.key, path: candidate.path },
          },
          { intent: isCopy ? 'copy' : 'move' }
        );
        if (
          check &&
          !check.admitted &&
          (!isCopy || !isHardReject(check.reason))
        ) {
          return {
            admitted: false,
            reason: typeof check.reason === 'string' ? check.reason : 'policy',
          };
        }
      }
      return { admitted: true };
    };

    // Synthetic zero-coordinate / zero-rect DOM environments (e.g., jsdom tests).
    const directEl =
      isNodeObj(coords.target) && targetView.editable.contains(coords.target)
        ? eventTargetElement(coords.target)
        : null;
    const directHost =
      closestHost(directEl) ??
      (directEl
        ? resolveTopLevelBlock(targetView.editable, directEl)?.el
        : null);
    const directEntry = directHost
      ? resolveBlockEntryFromHost(targetView, directHost)
      : null;
    const directRect = directEntry?.host?.getBoundingClientRect?.() ?? null;
    if (
      directEntry &&
      ((!coords.clientX && !coords.clientY) ||
        (directRect !== null && !directRect.width && !directRect.height))
    ) {
      const edge: 'after' | 'before' =
        directRect && coords.clientY > directRect.top + directRect.height / 2
          ? 'after'
          : 'before';
      return admit(directEntry, edge).admitted
        ? makeResolvedTarget(
            targetView,
            directEntry,
            axisOf(targetView, directEntry),
            edge
          )
        : null;
    }

    const start = elementUnder(targetView.editable, coords);
    if (!start) return null;
    const found = levelAt(targetView, start, coords);
    const { level } = found;
    const anchor = found.anchor ?? anchorAt(targetView, level, coords);
    const containers = blocksAt(targetView, level.path);

    // 1. Container edge bands (with shared-edge splitting for nested containers).
    const bands = bandsAt(containers, coords);
    const grouped = new Set<BandHit>();
    for (const band of bands) {
      if (grouped.has(band)) continue;
      const shared = bands.filter(
        (o) =>
          o.edge === band.edge && Math.abs(o.line - band.line) <= SHARED_EDGE_PX
      );
      for (const o of shared) grouped.add(o);
      const checked = shared.map((o) => ({
        check: admit(o.candidate, o.edge),
        o,
      }));
      const admitted = checked.filter(({ check }) => check.admitted);
      if (!admitted.length) {
        if (checked.some(({ check }) => isHardReject(check.reason))) {
          return null;
        }
        continue;
      }
      const width = Math.min(...shared.map((o) => o.width));
      const slice = Math.min(
        admitted.length - 1,
        Math.floor((band.distance / Math.max(width, 1)) * admitted.length)
      );
      const { o } = admitted[admitted.length - 1 - slice];
      return makeResolvedTarget(
        targetView,
        o.candidate,
        axisOf(targetView, o.candidate),
        o.edge
      );
    }

    // A move whose pointer is over its own dragged block(s) stays put.
    if (!isCopy && !isExternalInsert && draggedEntries.length && sameDoc) {
      const draggedSet = new Set(draggedEntries.map((e) => String(e.key)));
      const isDragged = (c: Candidate | null) =>
        Boolean(c && draggedSet.has(String(c.key)));
      const ar = anchor ? rectOf(anchor.host) : null;
      const alongside = Boolean(
        anchor &&
        ar &&
        (axisOf(targetView, anchor) === 'y'
          ? coords.clientY >= ar.top && coords.clientY <= ar.bottom
          : coords.clientX >= ar.left && coords.clientX <= ar.right)
      );
      if (
        [found.anchor, ...containers].some(isDragged) ||
        (anchor && isDragged(anchor) && alongside)
      ) {
        return null;
      }
    }

    // 2. Side drops (right strip inside block, or root padding with SIDE_CLEARANCE).
    if (anchor && !isCopy && !isExternalInsert && draggedEntries.length) {
      const side =
        (!level.path.length &&
          paddingSide(targetView.editable, anchor.host, coords)) ||
        (inEndStrip(anchor.host, coords) ? ('end' as const) : null);
      if (
        side &&
        canDropOnSide(
          anchor,
          draggedEntries,
          sourceEditor,
          sourceRoot,
          targetView
        )
      ) {
        return makeResolvedTarget(targetView, anchor, 'x', 'after', side);
      }
    }

    // 3. Ordered candidate edges (innermost anchor first, unless in container chrome).
    const anchorRect = anchor ? rectOf(anchor.host) : null;
    const inChrome =
      !found.anchor &&
      containers.length > 0 &&
      anchorRect !== null &&
      (coords.clientX < anchorRect.left || coords.clientX > anchorRect.right);
    const ordered = inChrome
      ? [containers[0], ...(anchor ? [anchor] : []), ...containers.slice(1)]
      : [...(anchor ? [anchor] : []), ...containers];

    for (const candidate of ordered) {
      const axis = axisOf(targetView, candidate);
      const edge = edgeOf(candidate, axis, coords);
      const check = admit(candidate, edge);
      if (check.admitted) {
        return makeResolvedTarget(targetView, candidate, axis, edge);
      }
      if (isHardReject(check.reason)) return null;
    }

    // 4. Empty container fallback (e.g., dropping inside an empty tableCell/blockquote).
    if (
      !anchor &&
      containers.length &&
      admit(containers[0], 'inside').admitted
    ) {
      return makeResolvedTarget(targetView, containers[0], 'y', 'inside');
    }

    // 5. Padding-clamped re-resolution (e.g., dragging a column past the last column).
    if (allowPaddingClamp && !level.path.length) {
      const box = rectOf(anchor?.host ?? null);
      const contentX =
        box && box.width > 2
          ? Math.min(Math.max(coords.clientX, box.left + 1), box.right - 1)
          : coords.clientX;
      if (contentX !== coords.clientX) {
        return resolveTargetInternal(
          {
            altKey: rawInput.altKey,
            clientX: contentX,
            clientY: coords.clientY,
            ctrlKey: rawInput.ctrlKey,
            dataTransfer: rawInput.dataTransfer,
          },
          { ...opts, copy: isCopy },
          false
        );
      }
    }
    return null;
  };

  const resolveTarget: DOMDragPortApi['resolveTarget'] = (rawInput, opts) =>
    resolveTargetInternal(rawInput, opts, true);

  const start: DOMDragPortApi['start'] = (event, opts) => {
    const dt = event.dataTransfer;
    if (!dt) return null;
    const resolvedNodes: Array<{
      el: HTMLElement | null;
      key: NodeKey;
      node: Descendant;
      path: Path;
    }> = [];
    const seenKeys = new Set<string>();

    const addItem = (item: Descendant | NodeKey | Path) => {
      let path: Path | null = null;
      let node: Descendant | null = null;
      if (Array.isArray(item)) {
        path = item as Path;
        node = nodeGet(editor, path, root);
      } else if (typeof item === 'string' || typeof item === 'number') {
        const entry = findNodeEntryByKey(editor, item, root);
        if (entry) ({ node, path } = entry);
      } else if (item && typeof item === 'object') {
        node = item as Descendant;
        path = nodesPath(editor, node, root);
        if (!path) {
          const k = nodeKey(editor, node, root);
          const entry = k !== null ? findNodeEntryByKey(editor, k, root) : null;
          if (entry) ({ node, path } = entry);
        }
      }
      const key = path && node ? nodeKey(editor, node, root) : null;
      if (!path || !node || key === null || seenKeys.has(String(key))) return;
      seenKeys.add(String(key));
      resolvedNodes.push({
        el: resolveHostForNode(view, path, key),
        key,
        node,
        path,
      });
    };

    if (opts?.nodes?.length) {
      for (const n of opts.nodes) addItem(n);
    } else if (opts?.node) {
      const transferKeys = transferNodes(editor, {
        node: opts.node,
        ...(root !== undefined && { root }),
      });
      if (Array.isArray(transferKeys) && transferKeys.length) {
        for (const k of transferKeys) addItem(k);
      }
      if (!resolvedNodes.length) addItem(opts.node);
    } else {
      const hostEl = closestHost(eventTargetElement(event.target));
      const entry =
        hostEl && editable.contains(hostEl)
          ? resolveBlockEntryFromHost(view, hostEl)
          : null;
      if (entry) addItem(entry.path);
      else {
        const top = resolveTopLevelBlock(editable, event.target);
        if (top) addItem([top.idx]);
      }
    }

    if (resolvedNodes.length === 1) {
      const base = resolvedNodes[0];
      if (isElementNode(base.node) && getDragListKind(base.node) !== null) {
        const baseDepth = getDragListDepth(base.node);
        const parentPath = base.path.slice(0, -1);
        const siblings = siblingsAt(editor, parentPath, root);
        for (let i = (base.path.at(-1) ?? 0) + 1; i < siblings.length; i += 1) {
          const sib = siblings[i];
          if (
            !sib ||
            !isElementNode(sib) ||
            (typeof sib.indent === 'number' && sib.indent >= 1
              ? Math.floor(sib.indent)
              : 0) <= baseDepth
          ) {
            break;
          }
          addItem([...parentPath, i]);
        }
      }
    }
    if (!resolvedNodes.length) return null;

    resolvedNodes.sort((a, b) => pathCompare(a.path, b.path));
    const content = resolvedNodes.map((r) => cloneNodeClean(r.node));
    const slicePayload: DragSlicePayload = {
      content,
      openEnd: 0,
      openStart: 0,
    };
    const encoded = encodeDragFragment({ slice: slicePayload, version: 1 });
    const wrappedHtml = attachFragmentMetadataToHtml(
      serializeClipboardSliceHtml(editor, content),
      encoded,
      'x-editor-fragment',
      false
    );
    const plainText = collectPlainText(content);
    const singleTopIdx =
      resolvedNodes.length === 1 && resolvedNodes[0].path.length === 1
        ? resolvedNodes[0].path[0]
        : undefined;

    try {
      dt.effectAllowed = 'copyMove';
      dt.setData(FRAGMENT_MIME, encoded);
      dt.setData('text/html', wrappedHtml);
      dt.setData('text/plain', plainText);
      if (singleTopIdx !== undefined) {
        dt.setData(DRAG_INDEX_MIME, String(singleTopIdx));
      }
    } catch {
      // Ignore environments restricting DataTransfer writes.
    }

    const draggedElements = resolvedNodes
      .map((r) => r.el)
      .filter((el): el is HTMLElement => el !== null);
    const paths = resolvedNodes.map((r) => r.path);
    const session = beginDragSession({
      dataTransfer: dt,
      document: doc,
      draggedElements,
      fragment: encoded,
      html: wrappedHtml,
      kind: 'block',
      markDragging,
      nodeKeys: resolvedNodes.map((r) => r.key),
      onBlockDragOver: handleBlockDragOver,
      originX: event.clientX,
      plainText,
      slicePayload,
      sourceBlockIndex: singleTopIdx,
      sourceEditable: editable,
      sourceEditor: editor,
      sourceRoot: root,
    });
    if (!session) return null;

    if (!isSessionSwapped(session)) {
      editor.tx((tx) => tx.setSelection(blockNodeSel(paths, root)), {
        merge: false,
        origin: 'dom:drag-start',
        save: false,
      });
    }

    const firstRect = draggedElements[0]?.getBoundingClientRect?.();
    const origin = Object.freeze({
      x: firstRect ? event.clientX - firstRect.left : 0,
      y: firstRect ? event.clientY - firstRect.top : 0,
    });
    const previews = draggedElements.map(previewOf);
    if (previews[0]) {
      Object.assign(previews[0].style, {
        marginLeft: '0',
        marginRight: '0',
        marginTop: '0',
      });
    }
    const lastPreview = previews.at(-1);
    if (lastPreview) lastPreview.style.marginBottom = '0';

    return Object.freeze({ origin, previews });
  };

  return {
    indicate,
    readDropIndicator: () =>
      readDropIndicator(editable) ?? readDropIndicator(editor),
    resolveTarget,
    start,
    subscribeDropIndicator: (listener) => {
      const u1 = subscribeDropIndicator(editable, listener);
      const u2 = subscribeDropIndicator(editor, listener);
      return () => {
        u1();
        u2();
      };
    },
  };
}

/** Block drag-and-drop runtime supporting same-editor, multi-view, and cross-editor drags. */
export function attachDragRuntime(
  editable: HTMLElement,
  editor: Editor,
  options: {
    readonly getBlockElement?: (index: number) => HTMLElement | null;
    readonly isReadOnly: () => boolean;
    readonly root?: string;
    readonly scrollContainer?: HTMLElement | null;
    readonly syncSelectionToDOM: (
      track?: DOMSyncTrack,
      forceResetRanges?: boolean
    ) => void;
    readonly view?: MountedViewEntry;
  }
): DragRuntimeHandle {
  const doc = editable.ownerDocument;
  const view: MountedViewEntry = options.view ?? {
    editable,
    editor,
    getBlockElement:
      options.getBlockElement ??
      ((idx) => (editable.children[idx] as HTMLElement | undefined) ?? null),
    host: editable.parentElement ?? editable,
    isReadOnly: options.isReadOnly,
    root: options.root,
    scrollContainer: options.scrollContainer,
    syncSelectionToDOM: options.syncSelectionToDOM,
  };
  const dragApi = createDOMDragApi(view);

  const clearRestAndRepaint = () => {
    cancelDragRest(doc, editable);
    clearDragScrollRepaint(doc, editable);
  };
  const resetDrag = () => {
    clearRestAndRepaint();
    endActiveDragSession(doc);
    dragApi.indicate(null);
    stopDragAutoscroll(doc);
  };
  const setDropEffect = (
    dt: DataTransfer | null,
    effect: DataTransfer['dropEffect']
  ) => {
    try {
      if (dt) dt.dropEffect = effect;
    } catch {
      // Ignore environments disallowing dropEffect writes.
    }
  };
  const readActiveBlockSession = (event: DragEvent) => {
    const session = readMatchingDragSession(doc, event.dataTransfer);
    if (!session || session.kind !== 'block') return null;
    if (isSessionSwapped(session)) {
      endActiveDragSession(doc);
      return null;
    }
    return session;
  };
  const isCopyDrag = (session: ActiveDragSession, event: DragEvent) =>
    session.copyOnly ||
    getRawSession(session.sourceEditor) !== getRawSession(editor) ||
    isCopyModifierActive(doc, event);

  const handleDragStart = (event: DragEvent) => {
    if (options.isReadOnly() || readActiveDragSession(doc)) return;
    const targetEl = eventTargetElement(event.target);
    const inlineVoid = targetEl?.closest<HTMLElement>(
      '[data-editor-inline="true"][data-editor-void="true"]'
    );
    if (inlineVoid && editable.contains(inlineVoid)) return;
    const nestedHost = targetEl?.closest<HTMLElement>(
      `${ELEMENT_HOST_SELECTOR}[draggable="true"], ${ELEMENT_HOST_SELECTOR}[data-editor-void="true"]`
    );
    if (nestedHost && editable.contains(nestedHost)) {
      const nestedEntry = resolveBlockEntryFromHost(view, nestedHost);
      if (nestedEntry) {
        dragApi.start(event, { nodes: [nestedEntry.path] });
        return;
      }
    }
    const resolved = resolveTopLevelBlock(editable, event.target);
    if (
      !resolved ||
      isNativeTextSelectionDrag(editable, event.target, resolved.el)
    ) {
      return;
    }
    dragApi.start(event, { nodes: [[resolved.idx]] });
  };

  const onDragEnter = (raw: Event) => {
    const event = raw as DragEvent;
    const session = options.isReadOnly() ? null : readActiveBlockSession(event);
    if (!session) return;
    consumeDrag(event);
    setDropEffect(
      event.dataTransfer,
      isCopyDrag(session, event) ? 'copy' : 'move'
    );
  };

  const onDragOver = (raw: Event) => {
    const event = raw as DragEvent;
    const session = options.isReadOnly() ? null : readActiveBlockSession(event);
    if (!session) return;
    const bounds = rectOf(editable);
    if (
      (event.clientX || event.clientY) &&
      bounds &&
      !inRect(bounds, event.clientX, event.clientY)
    ) {
      clearRestAndRepaint();
      stopDragAutoscroll(doc);
      dragApi.indicate(null);
      return;
    }
    consumeDrag(event);
    recordDragOverCoordinates(doc, event);
    stepDragAutoscroll(doc, event.clientY, options.scrollContainer);
    const isCopy = isCopyDrag(session, event);
    const { id: sessionId, nodeKeys, sourceEditor } = session;
    const targetOpts = { copy: isCopy, from: sourceEditor, nodes: nodeKeys };
    const target = dragApi.resolveTarget(event, targetOpts);
    const closedDetails = findClosedDetailsUnder(view, event, nodeKeys);
    scheduleDragRest(
      doc,
      editable,
      closedDetails ? String(closedDetails.key) : null,
      REST_TO_OPEN_MS,
      () => {
        if (!closedDetails) return;
        openClosedDetails(editor, closedDetails.key, closedDetails.host);
        const curState = getGlobalDragStore().byDoc.get(doc);
        if (curState?.repaint) {
          doc.defaultView?.requestAnimationFrame?.(() =>
            curState.repaint?.repaint()
          );
        }
      }
    );
    setDragScrollRepaint(doc, editable, () => {
      const cur = readActiveDragSession(doc);
      const last = getGlobalDragStore().byDoc.get(doc)?.lastDragOver;
      if (!cur || cur.id !== sessionId || !last) return;
      const b = rectOf(editable);
      dragApi.indicate(
        !b || !inRect(b, last.clientX, last.clientY)
          ? null
          : dragApi.resolveTarget(
              { clientX: last.clientX, clientY: last.clientY },
              targetOpts
            )
      );
    });
    setDropEffect(
      event.dataTransfer,
      target ? (isCopy ? 'copy' : 'move') : 'none'
    );
    dragApi.indicate(target);
  };

  const onDragLeave = (raw: Event) => {
    const event = raw as DragEvent;
    const related = event.relatedTarget;
    if (related instanceof Node && editable.contains(related)) return;
    if (!related && (event.clientX || event.clientY)) {
      const r = rectOf(editable);
      if (r && inRect(r, event.clientX, event.clientY)) return;
    }
    clearRestAndRepaint();
    dragApi.indicate(null);
  };

  const onDrop = (raw: Event) => {
    const event = raw as DragEvent;
    const session = readMatchingDragSession(doc, event.dataTransfer);
    if (!session || session.kind !== 'block') {
      let rawIdx = '';
      try {
        rawIdx = event.dataTransfer?.getData(DRAG_INDEX_MIME) ?? '';
      } catch {
        // ignore restricted DataTransfer
      }
      if (/^\d+$/.test(rawIdx)) consumeDrag(event, 'immediate');
      return;
    }
    if (isSessionSwapped(session)) {
      endActiveDragSession(doc);
      consumeDrag(event, 'immediate');
      return;
    }
    if (options.isReadOnly()) {
      endActiveDragSession(doc);
      return;
    }
    if (session.consumed) {
      consumeDrag(event, 'prop');
      return;
    }
    consumeDrag(event, 'prop');

    const isCopy = isCopyDrag(session, event);
    const { sourceEditor, sourceRoot } = session;
    const target = dragApi.resolveTarget(event, {
      copy: isCopy,
      from: sourceEditor,
      nodes: session.nodeKeys,
    });
    const rawEntries = resolveEntriesByKeys(
      sourceEditor,
      session.nodeKeys,
      sourceRoot
    );
    if (!rawEntries) {
      endActiveDragSession(doc);
      return;
    }
    rawEntries.sort((a, b) => pathCompare(a.path, b.path));
    const topSources: ResolvedNodeEntry[] = [];
    for (const entry of rawEntries) {
      const prev = topSources.at(-1);
      if (
        !prev ||
        (!pathEquals(entry.path, prev.path) &&
          !pathIsAncestor(prev.path, entry.path))
      ) {
        topSources.push(entry);
      }
    }
    session.consumed = true;
    cancelDragRest(doc);
    endActiveDragSession(doc);
    if (!target || !topSources.length) return;

    executeBlockDrop({
      isCopy,
      sourceEditor,
      sourceRoot,
      target,
      topSources,
    });
  };

  const onDragEnd = () => {
    clearRestAndRepaint();
    endActiveDragSession(doc);
  };

  const ac = new AbortController();
  const sig = { signal: ac.signal };
  const releaseCopyModifierTracker = retainCopyModifierTracker(doc);
  for (const [type, fn] of [
    ['dragenter', onDragEnter],
    ['dragover', onDragOver],
    ['dragleave', onDragLeave],
    ['drop', onDrop],
    ['dragend', onDragEnd],
  ] as const) {
    editable.addEventListener(type, fn, sig);
  }

  return {
    destroy: () => {
      clearRestAndRepaint();
      if (readActiveDragSession(doc)?.sourceEditable === editable) {
        endActiveDragSession(doc);
        stopDragAutoscroll(doc);
      }
      if (readDropIndicator(editable) !== null) {
        dragApi.indicate(null);
      }
      releaseCopyModifierTracker();
      ac.abort();
    },
    dragApi,
    handleDragStart,
    resetDrag,
  };
}
