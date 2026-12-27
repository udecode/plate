import {
  type Descendant,
  type ElementNode,
  isElementNode,
  type Path,
  pathCompare,
  type Point,
  type Range,
  type Selection,
  type Step,
  blockCount,
  childrenGet,
  Delete,
  InsertBreak,
  insertClipboardData,
  InsertText,
  nodesInsert,
  nodesRemove,
  nodesReplaceChildren,
  redo,
  rootsReplace,
  selectionGet,
  textDelete,
  textInsertAt,
  undo,
  valueGet,
  valueReplace,
} from '../../core';
import { comparePoints } from '../../core/clone';
import { toDOMPoint } from '../../dom/reconciler';
import {
  clearDOMSelection,
  getSelectionForEditable,
  writeEditableDOMSelection,
} from '../../dom/selection-writes';
import type { MountedBlockSlotView } from '../../dom/types';
import {
  clonePoint,
  cloneRange,
  cloneSelectionForTrace,
  createFakeDataTransfer,
  findExternalTextSurface,
  findFirstLeafPoint,
  findLastLeafPoint,
  focusExternalTextSurface,
  isRangeSelection,
  normalizeViewSelectionInput,
  resolveElementByPath,
  writeSharedViewSelection,
} from './helpers';
import type { BrowserHandleContext } from './types';

const normalizeTags = (
  tags: string | readonly string[] | undefined
): string[] | undefined =>
  tags === undefined
    ? undefined
    : typeof tags === 'string'
      ? [tags]
      : [...tags];

export function createBrowserHandleCommands(ctx: BrowserHandleContext) {
  const {
    crashCapsule,
    doc,
    getBlock,
    kernelTrace,
    options,
    resolveDOMSelectionRange,
    state,
    syncTextHostsAndRepair,
    takeMutationRecords,
  } = ctx;
  const {
    editable,
    editor,
    flush,
    foreignSurfaces,
    root,
    slotView,
    syncSelectionToDOM,
  } = options;

  const findExt = (pt: Point) =>
    findExternalTextSurface(editable, editor, slotView, pt, root);
  const focusExternalSurface = (targetExt: HTMLElement) =>
    focusExternalTextSurface(editable, foreignSurfaces, targetExt);

  return {
    applyChange: (
      change: unknown,
      policy?: {
        readonly skipSelectionSync?: boolean;
        readonly tags?: string | readonly string[];
      }
    ) => {
      state.skipSelectionSync = policy?.skipSelectionSync === true;
      if (state.skipSelectionSync) takeMutationRecords();
      const tags = normalizeTags(policy?.tags);
      try {
        const rawSteps =
          change &&
          typeof change === 'object' &&
          Array.isArray((change as { readonly steps?: unknown }).steps)
            ? (change as { readonly steps: readonly Step[] }).steps
            : Array.isArray(change)
              ? (change as readonly Step[])
              : null;
        if (rawSteps && rawSteps.length > 0) {
          const origin = tags?.includes('remote') ? 'remote' : 'applyChange';
          editor.applySteps(rawSteps, {
            origin,
            ...(tags ? { tags } : {}),
          });
          if (!state.isComposing && !state.skipSelectionSync) {
            syncSelectionToDOM();
          }
          return;
        }
        editor.tx(
          (tx) => {
            const changesApi = (
              tx as unknown as {
                readonly changes?: {
                  readonly apply?: (c: unknown) => void;
                };
              }
            ).changes;
            if (changesApi?.apply) {
              changesApi.apply(change);
            }
          },
          tags ? { tags } : undefined
        );
        if (!state.isComposing && !state.skipSelectionSync) {
          syncSelectionToDOM();
        }
      } finally {
        state.skipSelectionSync = false;
      }
    },
    applyValueChange: (
      value: {
        readonly children?: readonly Descendant[];
        readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
      },
      policy?: { readonly tags?: string | readonly string[] }
    ) => {
      const tags = normalizeTags(policy?.tags);
      editor.tx(
        (tx) => {
          if (Array.isArray(value.children)) {
            if (root) {
              rootsReplace(tx, root, value.children as readonly ElementNode[]);
            } else {
              valueReplace(tx, value.children as readonly ElementNode[]);
            }
          }
          if (value.roots) {
            for (const [rootName, nodes] of Object.entries(value.roots)) {
              rootsReplace(tx, rootName, nodes);
            }
          }
        },
        { origin: 'value:replace', ...(tags ? { tags } : {}) }
      );
      syncSelectionToDOM();
    },
    clearCrashCapsule: () => {
      crashCapsule.clear(valueGet(editor));
    },
    clearKernelTrace: () => {
      kernelTrace.clear();
    },
    clearPhysicsViolations: () => {
      state.physicsMonitor?.clearViolations();
    },
    clearSettledPendingNativeTextInputRepair: () => true,
    createRangeAnchor: (selection: Range) => {
      const id = String(state.nextAnchorId);
      state.nextAnchorId += 1;
      const anchorHandle = editor.createRangeAnchor(
        selection.anchor,
        selection.focus,
        root
      );
      state.rangeAnchors.set(id, anchorHandle);
      return id;
    },
    deleteBackward: () => {
      const sel = selectionGet(editor);
      if (!isRangeSelection(sel)) return;
      const selBefore = cloneSelectionForTrace(sel);
      editor.update((tx) => {
        tx.run(Delete, {
          ...(root !== undefined ? { root } : {}),
          direction: 'backward',
        });
      });
      kernelTrace.push('repair', {
        command: { direction: 'backward', kind: 'delete' },
        intent: 'delete',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    deleteForward: () => {
      const sel = selectionGet(editor);
      if (!isRangeSelection(sel)) return;
      const selBefore = cloneSelectionForTrace(sel);
      editor.update((tx) => {
        tx.run(Delete, {
          ...(root !== undefined ? { root } : {}),
          direction: 'forward',
        });
      });
      kernelTrace.push('repair', {
        command: { direction: 'forward', kind: 'delete' },
        intent: 'delete',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    deleteSlice: () => {
      const sel = selectionGet(editor);
      if (!sel) return;
      const selBefore = cloneSelectionForTrace(sel);
      if (sel.kind === 'node' && sel.paths.length > 0) {
        const sortedPaths = [...sel.paths].sort((a, b) => pathCompare(b, a));
        editor.tx((tx) => {
          for (const p of sortedPaths) {
            if (p.length === 0) continue;
            nodesRemove(tx, { at: p, ...(root !== undefined ? { root } : {}) });
          }
          const curVal = tx.getValue();
          const rootChildren = root
            ? curVal.roots && Object.hasOwn(curVal.roots, root)
              ? curVal.roots[root]
              : []
            : curVal.children;
          if (rootChildren.length === 0) {
            nodesInsert(tx, [{ children: [{ text: '' }], type: 'paragraph' }], {
              at: [0],
              ...(root !== undefined ? { root } : {}),
            });
          }
          const updatedVal = tx.getValue();
          const nextChildren = root
            ? updatedVal.roots && Object.hasOwn(updatedVal.roots, root)
              ? updatedVal.roots[root]
              : []
            : updatedVal.children;
          const firstPt = findFirstLeafPoint(nextChildren);
          if (firstPt) {
            tx.setSelection({
              anchor: firstPt,
              focus: firstPt,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            });
          }
        });
      } else if (isRangeSelection(sel)) {
        const children = childrenGet(editor, root);
        const docStart = findFirstLeafPoint(children);
        const docEnd = findLastLeafPoint(children);
        const [selStart, selEnd] =
          comparePoints(sel.anchor, sel.focus) <= 0
            ? [sel.anchor, sel.focus]
            : [sel.focus, sel.anchor];
        const spansWholeDoc = Boolean(
          docStart &&
          docEnd &&
          comparePoints(selStart, docStart) === 0 &&
          comparePoints(selEnd, docEnd) === 0
        );
        const hasTableOrContainer = children.some(
          (child) =>
            isElementNode(child) &&
            (child.type === 'table' ||
              child.children.some((grand) => isElementNode(grand)))
        );
        if (spansWholeDoc && hasTableOrContainer) {
          editor.tx((tx) => {
            nodesReplaceChildren(
              tx,
              [{ children: [{ text: '' }], type: 'paragraph' }],
              {
                at: [],
                count: children.length,
                index: 0,
                ...(root !== undefined ? { root } : {}),
              }
            );
            const pt: Point = {
              offset: 0,
              path: [0, 0],
              ...(root !== undefined ? { root } : {}),
            };
            tx.setSelection({
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            });
          });
        } else {
          editor.update((tx) => {
            tx.run(Delete, root !== undefined ? { root } : undefined);
          });
        }
      } else {
        return;
      }
      kernelTrace.push('repair', {
        command: { kind: 'delete-slice' },
        intent: 'delete',
        nativeAllowed: false,
        ownership: 'model-owned',
        repairPolicy: { kind: 'repair-caret', reason: 'repair-caret' },
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    deleteTextAt: (
      range: Range,
      policy?: { readonly tags?: string | readonly string[] }
    ) => {
      const tags = normalizeTags(policy?.tags);
      editor.tx(
        (tx) => {
          textDelete(tx, {
            at: { anchor: range.anchor, focus: range.focus },
            root,
          });
        },
        tags ? { tags } : undefined
      );
      syncSelectionToDOM();
    },
    flush,
    focus: () => {
      if (!selectionGet(editor)) {
        const first = findFirstLeafPoint(childrenGet(editor, root));
        if (first) {
          editor.tx((tx) => {
            tx.setSelection({
              anchor: first,
              focus: first,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          });
        }
      }
      const curSel = selectionGet(editor);
      if (isRangeSelection(curSel)) {
        const anchorExt = findExt(curSel.anchor);
        const focusExt = findExt(curSel.focus);
        if (anchorExt && focusExt && anchorExt === focusExt) {
          focusExternalSurface(anchorExt);
          return;
        }
      }
      editable.focus({ preventScroll: true });
      if (
        selectionGet(editor) === null &&
        childrenGet(editor, root).length === 0
      ) {
        const domSel = getSelectionForEditable(editable);
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          (!domSel.anchorNode || editable.contains(domSel.anchorNode))
        ) {
          clearDOMSelection(domSel);
        }
      }
      syncSelectionToDOM();
    },
    importDOMSelection: (): Range | null => {
      const selBefore = cloneSelectionForTrace(selectionGet(editor));
      const resolved = resolveDOMSelectionRange();
      if (resolved) {
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: resolved.anchor,
              focus: resolved.focus,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          },
          { origin: 'dom:selection' }
        );
      }
      kernelTrace.push('selectionchange', {
        command: null,
        intent: null,
        nativeAllowed: true,
        ownership: 'native-allowed',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'import-dom', reason: 'unknown-selection' },
        selectionSource: 'dom-current',
        stateAfter: 'dom-selection',
        stateBefore: 'idle',
      });
      return resolved;
    },
    insertBreak: () => {
      const sel = selectionGet(editor);
      if (!isRangeSelection(sel)) return;
      const selBefore = cloneSelectionForTrace(sel);
      editor.update((tx) => {
        tx.run(InsertBreak, root !== undefined ? { root } : undefined);
      });
      kernelTrace.push('repair', {
        command: { kind: 'insert-break', variant: 'paragraph' },
        intent: 'insert-break',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    insertData: (payload: {
      readonly fragment?: string | null;
      readonly html?: string | null;
      readonly text?: string | null;
    }) => {
      const dt = createFakeDataTransfer(payload);
      if (!insertClipboardData(editor, dt) && payload.text) {
        const sel = selectionGet(editor);
        if (isRangeSelection(sel)) {
          editor.tx(
            (tx) => {
              if (comparePoints(sel.anchor, sel.focus) !== 0) {
                textDelete(tx, {
                  at: { anchor: sel.anchor, focus: sel.focus },
                  root,
                });
              }
              const cur = selectionGet(editor);
              const pt = isRangeSelection(cur) ? cur.anchor : sel.anchor;
              textInsertAt(
                tx,
                { offset: pt.offset, path: pt.path },
                payload.text ?? '',
                root
              );
            },
            { origin: 'paste', tags: ['paste'] }
          );
        }
      }
      syncSelectionToDOM();
    },
    insertText: (text: string) => {
      const sel = selectionGet(editor);
      if (!isRangeSelection(sel)) return;
      const selBefore = cloneSelectionForTrace(sel);
      editor.update((tx) => {
        tx.run(InsertText, {
          ...(root !== undefined ? { root } : {}),
          text,
        });
      });
      kernelTrace.push('repair', {
        command: { kind: 'insert-text', text },
        intent: 'text-insert',
        nativeAllowed: false,
        ownership: 'model-owned',
        repairPolicy: {
          kind: 'repair-caret',
          reason: 'repair-caret-after-text-insert',
        },
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'browser-handle',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
      syncSelectionToDOM();
    },
    insertTextAt: (
      text: string,
      at: Point,
      policy?: { readonly tags?: string | readonly string[] }
    ) => {
      const tags = normalizeTags(policy?.tags);
      editor.tx(
        (tx) => {
          textInsertAt(tx, { offset: at.offset, path: at.path }, text, root);
        },
        tags ? { tags } : undefined
      );
      syncSelectionToDOM();
    },
    redo: () => {
      redo(editor);
      syncSelectionToDOM();
    },
    releaseRangeAnchor: (id: string): Range | null => {
      const anchorHandle = state.rangeAnchors.get(id);
      if (!anchorHandle) return null;
      state.rangeAnchors.delete(id);
      const resolved = cloneRange(anchorHandle.read());
      anchorHandle.destroy();
      return resolved;
    },
    scrollPathIntoView: (
      path: Path,
      align: 'center' | 'end' | 'nearest' | 'start' = 'center'
    ): boolean => {
      state.physicsMonitor?.noteExplicitScroll();
      const el = resolveElementByPath(editable, editor, slotView, path, root);
      if (el) {
        el.scrollIntoView?.({ block: align });
        return true;
      }
      if (slotView.isVirtualized && path.length > 0 && slotView.scrollTo) {
        const blockIndex = path[0];
        if (blockIndex < 0 || blockIndex >= blockCount(editor, root)) {
          return false;
        }
        const vSlot = slotView as MountedBlockSlotView & {
          readonly getBlockOffset?: (index: number) => {
            readonly height: number;
            readonly offset: number;
          };
          readonly getViewportMetrics?: () => {
            readonly scrollTop: number;
            readonly viewportHeight: number;
          };
        };
        const metrics = vSlot.getBlockOffset?.(blockIndex);
        if (!metrics) return false;
        const vp = vSlot.getViewportMetrics?.() ?? {
          scrollTop: editable.scrollTop,
          viewportHeight:
            editable.clientHeight > 0
              ? editable.clientHeight
              : (doc.defaultView?.innerHeight ?? 600),
        };
        let targetTop: number;
        if (align === 'start') {
          targetTop = metrics.offset;
        } else if (align === 'end') {
          targetTop = metrics.offset + metrics.height - vp.viewportHeight;
        } else if (align === 'nearest') {
          if (metrics.offset < vp.scrollTop) {
            targetTop = metrics.offset;
          } else if (
            metrics.offset + metrics.height >
            vp.scrollTop + vp.viewportHeight
          ) {
            targetTop = metrics.offset + metrics.height - vp.viewportHeight;
          } else {
            targetTop = vp.scrollTop;
          }
        } else {
          targetTop =
            metrics.offset -
            Math.max(0, (vp.viewportHeight - metrics.height) / 2);
        }
        slotView.scrollTo(Math.max(0, Math.round(targetTop)));
        syncTextHostsAndRepair(false);
        const mountedEl = resolveElementByPath(
          editable,
          editor,
          slotView,
          path,
          root
        );
        if (mountedEl) {
          mountedEl.scrollIntoView?.({ block: align });
          return true;
        }
        return Boolean(slotView.getBlockElement(blockIndex));
      }
      return false;
    },
    selectAll: () => {
      const children = childrenGet(editor, root);
      const start = findFirstLeafPoint(children);
      const end = findLastLeafPoint(children);
      if (!start || !end) return;
      editable.focus({ preventScroll: true });
      editor.tx((tx) => {
        tx.setSelection({
          anchor: start,
          focus: end,
          kind: 'text',
          ...(root ? { root } : {}),
        });
      });
      syncSelectionToDOM();
    },
    selectRange: (selection: Range) => {
      const anchorExt = findExt(selection.anchor);
      const focusExt = findExt(selection.focus);
      if (!anchorExt && !focusExt) {
        editable.focus({ preventScroll: true });
      }
      editor.tx((tx) => {
        tx.setSelection({
          anchor: clonePoint(selection.anchor),
          focus: clonePoint(selection.focus),
          kind: 'text',
          ...(root ? { root } : {}),
        });
      });
      if (anchorExt || focusExt) {
        const targetExt =
          anchorExt && focusExt && anchorExt === focusExt ? anchorExt : null;
        if (targetExt) {
          focusExternalSurface(targetExt);
        }
        return;
      }
      syncSelectionToDOM();
    },
    setModelSelection: (
      selection: Selection | null,
      policy?: {
        readonly skipSelectionSync?: boolean;
        readonly tags?: string | readonly string[];
      }
    ) => {
      state.skipSelectionSync = policy?.skipSelectionSync === true;
      if (state.skipSelectionSync) takeMutationRecords();
      const tags = normalizeTags(policy?.tags);
      try {
        editor.tx(
          (tx) => {
            tx.setSelection(
              selection === null
                ? null
                : selection.kind === 'text'
                  ? {
                      anchor: clonePoint(selection.anchor),
                      focus: clonePoint(selection.focus),
                      kind: 'text',
                      ...(selection.root
                        ? { root: selection.root }
                        : root
                          ? { root }
                          : {}),
                    }
                  : selection
            );
          },
          tags ? { tags } : undefined
        );
        if (!state.isComposing && !state.skipSelectionSync) {
          syncSelectionToDOM();
        }
      } finally {
        state.skipSelectionSync = false;
      }
    },
    setNativeDOMSelection: (selection: Range): boolean => {
      if (findExt(selection.anchor) || findExt(selection.focus)) {
        return false;
      }
      let start = toDOMPoint(slotView, selection.anchor, null, getBlock);
      let end = toDOMPoint(slotView, selection.focus, null, getBlock);
      if (!start || !end) return false;
      if (
        foreignSurfaces.contains(start[0])?.kind === 'external-text' ||
        foreignSurfaces.contains(end[0])?.kind === 'external-text'
      ) {
        return false;
      }
      editable.focus({ preventScroll: true });
      options.clearNonTextFocusGuard();
      const cmp = comparePoints(selection.anchor, selection.focus);
      const backward = cmp > 0;
      if (cmp !== 0) {
        const rangeStart = backward ? end : start;
        if (
          rangeStart[0].nodeType === 3 &&
          rangeStart[1] > 0 &&
          rangeStart[0].parentElement?.hasAttribute('data-editor-zero-width')
        ) {
          const adjusted: readonly [Node, number] = [rangeStart[0], 0];
          if (backward) end = adjusted;
          else start = adjusted;
        }
      }
      const written = writeEditableDOMSelection(
        editable,
        start[0],
        start[1],
        end[0],
        end[1],
        { backward, foreignSurfaces }
      );
      if (written) {
        editable.ownerDocument.dispatchEvent(
          new Event('selectionchange', { bubbles: true })
        );
        return true;
      }
      const domSel = getSelectionForEditable(editable);
      return Boolean(
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode === start[0] &&
        domSel.anchorOffset === start[1] &&
        domSel.focusNode === end[0] &&
        domSel.focusOffset === end[1]
      );
    },
    setViewSelection: (next: unknown) => {
      const normalized = normalizeViewSelectionInput(next);
      writeSharedViewSelection(editor, normalized);
      if (normalized !== null) {
        const domSel = getSelectionForEditable(editable);
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          ((domSel.anchorNode && editable.contains(domSel.anchorNode)) ||
            (domSel.focusNode && editable.contains(domSel.focusNode)))
        ) {
          clearDOMSelection(domSel);
        }
      }
    },
    undo: () => {
      undo(editor);
      syncSelectionToDOM();
    },
    waitForIdle: (): Promise<void> => {
      if (state.destroyed) return Promise.resolve();
      const win = doc.defaultView;
      if (win && typeof win.requestAnimationFrame === 'function') {
        return new Promise<void>((resolveWaiter) => {
          win.requestAnimationFrame(() => resolveWaiter());
        });
      }
      return Promise.resolve();
    },
  };
}
