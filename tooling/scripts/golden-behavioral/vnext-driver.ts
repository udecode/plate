import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  marksGet,
  metaGet,
  recordGet,
  rootGet,
  selectionGet,
  textDeleteAt,
  textInsertAt,
  valueGet,
  nodesInsert,
  nodesMove,
  nodesReplaceChildren,
  nodesSet,
  nodesSplit,
} from 'platejs';
import { virtualized } from 'platejs/virtualized';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot as createReactRoot } from 'react-dom/client';

import type {
  GoldenDescendant,
  GoldenDocumentValue,
  GoldenDriver,
  GoldenEditorHandle,
  GoldenElementNode,
  GoldenSelection,
  GoldenTableMapHandle,
} from './types';

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const vnextBase = isFinal
  ? resolve(CWD, 'packages/platejs/src')
  : resolve(CWD, 'packages/platejs/src/vnext');

const coreMod = await import(resolve(vnextBase, 'core/index.ts'));
const renderSpecMod = await import(resolve(vnextBase, 'core/render-spec.ts'));
const historyMod = await import(resolve(vnextBase, 'history/index.ts'));
const domMod = await import(resolve(vnextBase, 'dom/index.ts'));
const reactMod = await import(resolve(vnextBase, 'react/index.ts'));
const staticMod = await import(resolve(vnextBase, 'static/index.ts'));
const tableMod = await import(resolve(vnextBase, 'features/table/index.ts'));
const lockMod = await import(resolve(vnextBase, 'features/lock/index.ts'));
const authoredMod = await import(resolve(vnextBase, 'authored/index.ts'));
const lensMod = await import(resolve(vnextBase, 'lens/index.ts'));

const {
  applyStepsToValue,
  cloneValue,
  createEditor,
  HistoryReplayPort,
  invertSteps,
  sameValue,
  transformTextSplice,
} = coreMod;

const { HistoryPlugin } = historyMod;
const { mountEditor } = domMod;
const { sanitizeUrl } = renderSpecMod;
const { Plate, PlateView } = reactMod;
const { renderStaticHtml } = staticMod;
const { TableMap } = tableMod;
const { LockPlugin } = lockMod;
const { AuthoredPlugin } = authoredMod;
const { createSensitivityLens } = lensMod;

function buildTableMapReal(table: GoldenElementNode): GoldenTableMapHandle {
  const map = TableMap.get(table);
  return {
    cellCount: map.cellCount,
    cellRectAt: (row, col) => map.cellRectAt(row, col),
    height: map.height,
    ordinalAt: (row, col) => map.ordinalAt(row, col),
    width: map.width,
  };
}

export function createVnextDriver(): GoldenDriver {
  return {
    buildTableMap: buildTableMapReal,
    createEditor: (initial, options = {}) => {
      const lockPaths = options.lockPaths ?? [];
      const authoredMode = options.authoredMode ?? 'editing';
      const plugins: any[] = [];

      if (options.withHistory) {
        plugins.push(HistoryPlugin);
      }

      // Real vNext LockPlugin (no driver-side fake capability)
      if (lockPaths.length > 0) {
        plugins.push(LockPlugin.configure({ initialLockedPaths: lockPaths }));
      }

      // Real vNext AuthoredPlugin (no driver-side fake capability)
      if (authoredMode === 'suggesting') {
        plugins.push(AuthoredPlugin.configure({ intent: 'propose' }));
      }

      const initialVal: GoldenDocumentValue = Array.isArray(initial)
        ? { children: initial }
        : (initial ?? {
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
          });

      const editor = createEditor({
        initialValue: initialVal,
        plugins,
        userId: options.userId,
      });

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
          runOp((tx) => textDeleteAt(tx, { offset, path }, length, root));
        },
        destroy: () => editor.destroy(),
        getLastStepInversionCheck: () => lastInversionCheck,
        getMeta: () => metaGet(editor),
        getRecord: (collection, id) => recordGet(editor, collection, id),
        getRoot: (name) => rootGet(editor, name),
        getSelection: () => selectionGet(editor) as GoldenSelection | null,
        getStoredMarks: () => marksGet(editor),
        getValue: () => valueGet(editor),
        getVersion: () => editor.state.version,
        insertNodes: (path, index, nodes, root) => {
          runOp((tx) => nodesInsert(tx, nodes, { at: [...path, index], root }));
        },
        insertText: (path, offset, text, root) => {
          runOp((tx) => textInsertAt(tx, { offset, path }, text, root));
        },
        joinNodes: (path, root) => {
          runOp((tx) => tx.joinNodes(path, root));
        },
        mountDom: (host, mountOpts = {}) => {
          const mounted = mountEditor(host, editor, {
            readOnly: mountOpts.readOnly,
            root: mountOpts.root,
            ...(mountOpts.virtualize && virtualized().mountOptions),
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
          runOp((tx) => nodesMove(tx, { at: from, to, root }));
        },
        redo: () => editor.getPort(HistoryReplayPort)?.redo() ?? false,
        removeMark: (path, mark) => {
          runOp((tx) => tx.setLeafMarks(path, { [mark]: undefined }));
        },
        removeNodes: (path, index, count, root) => {
          runOp((tx) =>
            nodesReplaceChildren(tx, [], { at: path, count, index, root })
          );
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
          runOp((tx) => nodesSet(tx, props, { at: path, root }));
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
          runOp((tx) => nodesSplit(tx, { at: path, position, root }));
        },
        undo: () => editor.getPort(HistoryReplayPort)?.undo() ?? false,
      };

      (handle as any).__editor = editor;
      return handle;
    },
    name: isFinal ? 'platejs-final' : 'platejs-vnext',
    projectAuthored: (editorHandle, mode) => {
      const ed = (editorHandle as any).__editor;
      const projected = authoredMod.authoredProject(ed, mode);
      return cloneValue(projected.children) as GoldenDescendant[];
    },
    projectLens: (editorHandle, redactPattern) => {
      const lens = createSensitivityLens({ pattern: redactPattern });
      return lens.project(
        editorHandle.getValue().children
      ) as GoldenDescendant[];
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
    serializeStaticHtml: async (value, options = {}) => {
      const res = await renderStaticHtml(value, options);
      return res.data;
    },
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
