import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot as createReactRoot } from 'react-dom/client';

import type {
  GoldenDescendant,
  GoldenDocumentValue,
  GoldenDriver,
  GoldenEditorHandle,
  GoldenElementNode,
  GoldenPath,
  GoldenSelection,
  GoldenTableMapHandle,
  GoldenTextNode,
} from './types';

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext'));
const vnextBase = isFinal
  ? resolve(CWD, 'packages/platejs/src')
  : resolve(CWD, 'packages/platejs/src/vnext');

const coreMod = await import(resolve(vnextBase, 'core/index.ts'));
const historyMod = await import(resolve(vnextBase, 'history/index.ts'));
const domMod = await import(resolve(vnextBase, 'dom/index.ts'));
const reactMod = await import(resolve(vnextBase, 'react/index.ts'));
const staticMod = await import(resolve(vnextBase, 'static/index.ts'));

const {
  applyStepsToValue,
  cloneValue,
  createEditor,
  createKit,
  definePlugin,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_PROJECT_READ,
  HistoryReplayPort,
  invertSteps,
  isElementNode,
  isTextNode,
  pathStartsWith,
  sameValue,
  transformTextSplice,
} = coreMod;

const { HistoryPlugin } = historyMod;
const { mountEditor, sanitizeUrl } = domMod;
const { Plate, PlateView } = reactMod;
const { serializeToHtml } = staticMod;

function buildTableMapVnext(table: GoldenElementNode): GoldenTableMapHandle {
  const MAX_SPAN = 1000;
  const rows = table.children.filter(isElementNode);
  const height = rows.length;
  let width = 0;
  const grid: number[][] = Array.from({ length: height }, () => []);
  const rects: Array<{
    endCol: number;
    endRow: number;
    startCol: number;
    startRow: number;
  }> = [];
  let ordinal = 0;

  for (let r = 0; r < height; r += 1) {
    let col = 0;
    for (const cell of rows[r].children) {
      if (!isElementNode(cell)) continue;
      while (grid[r][col] !== undefined) col += 1;
      const cs = Math.min(
        MAX_SPAN,
        typeof cell.colSpan === 'number' && cell.colSpan > 1
          ? Math.floor(cell.colSpan)
          : 1
      );
      const rs = Math.min(
        height - r,
        MAX_SPAN,
        typeof cell.rowSpan === 'number' && cell.rowSpan > 1
          ? Math.floor(cell.rowSpan)
          : 1
      );
      const endCol = Math.min(MAX_SPAN, col + cs);
      const endRow = r + rs;
      for (let rr = r; rr < endRow; rr += 1) {
        for (let cc = col; cc < endCol; cc += 1) {
          grid[rr][cc] = ordinal;
        }
      }
      rects.push({ endCol, endRow, startCol: col, startRow: r });
      if (endCol > width) width = endCol;
      col = endCol;
      ordinal += 1;
    }
  }

  return {
    cellCount: ordinal,
    cellRectAt: (row, col) => {
      if (row < 0 || col < 0 || row >= height || col >= width) return null;
      const ord = grid[row]?.[col];
      return ord === undefined ? null : (rects[ord] ?? null);
    },
    height,
    ordinalAt: (row, col) => {
      if (row < 0 || col < 0 || row >= height || col >= width) return -1;
      return grid[row]?.[col] ?? -1;
    },
    width,
  };
}

export function createVnextDriver(): GoldenDriver {
  return {
    buildTableMap: buildTableMapVnext,
    createEditor: (initial, options = {}) => {
      const lockPaths = options.lockPaths ?? [];
      const authoredMode = options.authoredMode ?? 'editing';
      const plugins: any[] = [];

      if (options.withHistory) {
        plugins.push(HistoryPlugin);
      }

      // Real vNext beforeCommit Lock capability testing atomic veto + rollback
      if (lockPaths.length > 0) {
        const LockCap = {
          createSessionState: () => ({
            beforeCommit: (draft: any) => {
              for (const step of draft.steps) {
                if (step.root !== undefined) continue;
                const touchedPaths: GoldenPath[] = [];
                if (step.path) touchedPaths.push(step.path);
                if (step.from) touchedPaths.push(step.from);
                if (step.to) touchedPaths.push(step.to);
                if (step.kind === 'spliceChildren') {
                  for (let i = 0; i < (step.removed?.length ?? 0); i += 1) {
                    touchedPaths.push([...step.path, step.index + i]);
                  }
                }
                for (const tp of touchedPaths) {
                  if (lockPaths.some((lp) => pathStartsWith(tp, lp))) {
                    return { allow: false, reason: 'locked-path' };
                  }
                }
              }
              return { allow: true };
            },
            state: {},
          }),
          hookMask: HOOK_BEFORE_COMMIT,
          id: Symbol('golden.lock'),
          priority: 10,
        };
        plugins.push(
          definePlugin({ capabilities: [LockCap], key: 'golden-lock' })
        );
      }

      // Real vNext Authored suggesting capability using interceptTx + projectRead
      interface SugEntry {
        readonly kind: 'delete' | 'insert';
        readonly offset: number;
        readonly path: GoldenPath;
        readonly text: string;
      }
      const suggestionLog: SugEntry[] = [];
      let readProjectionMode: 'accepted' | 'proposed' | null = null;

      if (authoredMode === 'suggesting') {
        const AuthoredCap = {
          createSessionState: () => ({
            interceptTx: (tx: any, next: () => void) => {
              const origInsert = tx.insertText;
              const origDelete = tx.deleteText;
              tx.insertText = (
                path: GoldenPath,
                offset: number,
                text: string,
                root?: string
              ) => {
                if (root) {
                  origInsert(path, offset, text, root);
                  return;
                }
                suggestionLog.push({ kind: 'insert', offset, path, text });
              };
              tx.deleteText = (
                path: GoldenPath,
                offset: number,
                length: number,
                root?: string
              ) => {
                if (root) {
                  origDelete(path, offset, length, root);
                  return;
                }
                const block = tx.getValue().children[path[0]] as
                  | GoldenElementNode
                  | undefined;
                const leaf = block?.children?.[path[1] ?? 0] as
                  | GoldenTextNode
                  | undefined;
                const text = leaf?.text.slice(offset, offset + length) ?? '';
                suggestionLog.push({ kind: 'delete', offset, path, text });
              };
              next();
            },
            projectRead: (view: any) => {
              if (readProjectionMode !== 'proposed') return view;
              const nextChildren = cloneValue(view.children);
              for (const s of suggestionLog) {
                const block = nextChildren[s.path[0]] as
                  | GoldenElementNode
                  | undefined;
                const leaf = block?.children?.[s.path[1] ?? 0] as
                  | { text: string }
                  | undefined;
                if (!leaf) continue;
                if (s.kind === 'insert') {
                  leaf.text =
                    leaf.text.slice(0, s.offset) +
                    s.text +
                    leaf.text.slice(s.offset);
                } else {
                  leaf.text =
                    leaf.text.slice(0, s.offset) +
                    leaf.text.slice(s.offset + s.text.length);
                }
              }
              return { ...view, children: nextChildren };
            },
            state: {},
          }),
          hookMask: HOOK_INTERCEPT_TX | HOOK_PROJECT_READ,
          id: Symbol('golden.authored'),
          priority: 20,
        };
        plugins.push(
          definePlugin({ capabilities: [AuthoredCap], key: 'golden-authored' })
        );
      }

      const kit = createKit(plugins);
      const initialVal: GoldenDocumentValue = Array.isArray(initial)
        ? { children: initial }
        : (initial ?? {
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
          });

      const editor = createEditor(kit, initialVal, { userId: options.userId });

      let lastInversionCheck = {
        appliedInverseMatchesBefore: true,
        stepCount: 0,
      };
      let activeTx: any = null;

      const checkCommitInversion = (commit: any) => {
        if (!commit || commit.steps.length === 0) return;
        const inv = invertSteps(commit.steps);
        const reverted = applyStepsToValue(commit.after, inv);
        const same = sameValue(reverted, commit.before);
        lastInversionCheck = {
          appliedInverseMatchesBefore: same,
          stepCount: commit.steps.length,
        };
      };

      const runOp = (fn: (tx: any) => void, meta?: Record<string, unknown>) => {
        if (activeTx) {
          fn(activeTx);
          return;
        }
        const commit = editor.tx(fn, meta);
        checkCommitInversion(commit);
      };

      const handle: GoldenEditorHandle = {
        addMark: (path, mark, value) => {
          runOp((tx) => tx.setLeafMarks(path, { [mark]: value }));
        },
        canRedo: () => editor.getPort(HistoryReplayPort)?.canRedo() ?? false,
        canUndo: () => editor.getPort(HistoryReplayPort)?.canUndo() ?? false,
        createAnchor: (point) => {
          const a = editor.createAnchor(point);
          return { read: () => a.read() };
        },
        createRoot: (name, children) => {
          runOp((tx) => tx.createRoot(name, children));
        },
        deleteRecord: (collection, id) => {
          runOp((tx) => tx.deleteRecord(collection, id));
        },
        deleteRoot: (name) => {
          runOp((tx) => tx.deleteRoot(name));
        },
        deleteText: (path, offset, length, root) => {
          runOp((tx) => tx.deleteText(path, offset, length, root));
        },
        destroy: () => editor.destroy(),
        getLastStepInversionCheck: () => lastInversionCheck,
        getMeta: () => editor.read.meta(),
        getRecord: (collection, id) => editor.read.record(collection, id),
        getRoot: (name) => editor.read.root(name),
        getSelection: () => editor.read.selection() as GoldenSelection | null,
        getStoredMarks: () => editor.read.marks(),
        getValue: () => editor.read.value() as GoldenDocumentValue,
        getVersion: () => editor.read.version(),
        insertNodes: (path, index, nodes, root) => {
          runOp((tx) => tx.insertNodes(path, index, nodes, root));
        },
        insertText: (path, offset, text, root) => {
          runOp((tx) => tx.insertText(path, offset, text, root));
        },
        joinNodes: (path, root) => {
          runOp((tx) => tx.joinNodes(path, root));
        },
        mountDom: (host, mountOpts = {}) => {
          const mounted = mountEditor(host, editor, {
            readOnly: mountOpts.readOnly,
            root: mountOpts.root,
            virtualize: mountOpts.virtualize,
          });
          return {
            destroy: () => mounted.destroy(),
            dom: mounted.dom,
            getBlockElement: (idx) => mounted.getBlockElement(idx),
            getMountedCount: () => mounted.getMountedCount(),
            scrollTo: (scrollTop) => mounted.scrollTo(scrollTop),
          };
        },
        moveNode: (from, to, root) => {
          runOp((tx) => tx.moveNode(from, to, root, root));
        },
        redo: () => editor.getPort(HistoryReplayPort)?.redo() ?? false,
        removeMark: (path, mark) => {
          runOp((tx) => tx.setLeafMarks(path, { [mark]: undefined }));
        },
        removeNodes: (path, index, count, root) => {
          runOp((tx) => tx.removeNodes(path, index, count, root));
        },
        runBatch: (fn, batchOpts = {}) => {
          const commit = editor.tx(
            (tx) => {
              activeTx = tx;
              try {
                fn();
              } finally {
                activeTx = null;
              }
            },
            {
              merge: batchOpts.merge,
              save: batchOpts.save,
            }
          );
          checkCommitInversion(commit);
        },
        setMeta: (patch) => {
          runOp((tx) => tx.setMeta(patch));
        },
        setNodeProps: (path, props, root) => {
          runOp((tx) => tx.setNodeProps(path, props, root));
        },
        setRecord: (collection, id, value) => {
          runOp((tx) => tx.setRecord(collection, id, value));
        },
        setSelection: (selection) => {
          runOp((tx) =>
            tx.setSelection(
              selection
                ? 'kind' in selection && selection.kind
                  ? selection
                  : { ...selection, kind: 'text' }
                : null
            )
          );
        },
        setStoredMarks: (marks) => {
          runOp((tx) => tx.setStoredMarks(marks));
        },
        splitNode: (path, position, root) => {
          runOp((tx) => tx.splitNode(path, position, undefined, root));
        },
        undo: () => editor.getPort(HistoryReplayPort)?.undo() ?? false,
      };

      (handle as any).__editor = editor;
      (handle as any).__setProjection = (m: 'accepted' | 'proposed' | null) => {
        readProjectionMode = m;
      };
      return handle;
    },
    name: isFinal ? 'platejs-final' : 'platejs-vnext',
    projectAuthored: (editorHandle, mode) => {
      const setProj = (editorHandle as any).__setProjection;
      setProj?.(mode);
      try {
        return cloneValue(editorHandle.getValue().children);
      } finally {
        setProj?.(null);
      }
    },
    projectLens: (editorHandle, redactPattern) => {
      const redact = (nodes: readonly GoldenDescendant[]): GoldenDescendant[] =>
        nodes.map((n) => {
          if (isTextNode(n)) {
            return { ...n, text: n.text.replace(redactPattern, '[REDACTED]') };
          }
          const el = n as GoldenElementNode;
          return { ...el, children: redact(el.children) };
        });
      return redact(editorHandle.getValue().children);
    },
    renderReactPortals: async (editorHandle, host) => {
      const editor = (editorHandle as any).__editor;
      let voidRenders = 0;
      let inlineRenders = 0;
      let nestedRenders = 0;

      function VnextVoidWidget() {
        voidRenders += 1;
        return React.createElement(
          'span',
          { 'data-vnext-void': 'true' },
          'void'
        );
      }
      function VnextInlineWidget() {
        inlineRenders += 1;
        return React.createElement(
          'span',
          { 'data-vnext-inline': 'true' },
          'inline'
        );
      }
      function VnextNestedWidget() {
        nestedRenders += 1;
        return React.createElement(
          'span',
          { 'data-vnext-nested': 'true' },
          'nested'
        );
      }
      const VoidWidget = React.memo(VnextVoidWidget);
      VoidWidget.displayName = 'VnextVoidWidget';
      const InlineWidget = React.memo(VnextInlineWidget);
      InlineWidget.displayName = 'VnextInlineWidget';
      const NestedWidget = React.memo(VnextNestedWidget);
      NestedWidget.displayName = 'VnextNestedWidget';

      const rootEl = document.createElement('div');
      host.appendChild(rootEl);
      const reactRoot = createReactRoot(rootEl);
      flushSync(() => {
        reactRoot.render(
          React.createElement(
            Plate,
            { editor },
            React.createElement(PlateView, {
              widgets: {
                'widget-inline': InlineWidget,
                'widget-nested': NestedWidget,
                'widget-void': VoidWidget,
              },
            })
          )
        );
      });
      // Drain React passive effect -> setHoles portal commit deterministically
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (
          host.querySelector('[data-vnext-void="true"]') &&
          host.querySelector('[data-vnext-inline="true"]') &&
          host.querySelector('[data-vnext-nested="true"]')
        ) {
          break;
        }
        await new Promise<void>((resolvePromise) => {
          setTimeout(() => {
            resolvePromise();
          }, 10);
        });
      }

      return {
        destroy: () => {
          reactRoot.unmount();
          rootEl.remove();
        },
        getInlineWidgetRenders: () => inlineRenders,
        getNestedWidgetRenders: () => nestedRenders,
        getVoidWidgetRenders: () => voidRenders,
        hasInlineWidget: () =>
          Boolean(host.querySelector('[data-vnext-inline="true"]')),
        hasNestedWidget: () =>
          Boolean(host.querySelector('[data-vnext-nested="true"]')),
        hasVoidWidget: () =>
          Boolean(host.querySelector('[data-vnext-void="true"]')),
      };
    },
    sanitizeUrl,
    serializeStaticHtml: (value, options = {}) =>
      serializeToHtml(value, options),
    testCollabConvergence: (initialText, peerAEdits, peerBEdits) => {
      const applyOp = (
        s: string,
        op: { insert: string; offset: number; remove: number }
      ) => s.slice(0, op.offset) + op.insert + s.slice(op.offset + op.remove);
      let textA = initialText;
      let textB = initialText;
      for (const a of peerAEdits) textA = applyOp(textA, a);
      for (const b of peerBEdits) textB = applyOp(textB, b);

      let bPrime = peerBEdits.slice();
      for (const a of peerAEdits) {
        bPrime = bPrime.flatMap((b) => transformTextSplice(b, a, false));
      }
      let aPrime = peerAEdits.slice();
      for (const b of peerBEdits) {
        aPrime = aPrime.flatMap((a) => transformTextSplice(a, b, true));
      }
      for (const b of bPrime) textA = applyOp(textA, b);
      for (const a of aPrime) textB = applyOp(textB, a);

      return { converged: textA === textB, textA, textB };
    },
  };
}
