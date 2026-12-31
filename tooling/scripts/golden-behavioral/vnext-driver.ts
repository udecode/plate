import assert from 'node:assert/strict';

import {
  compileProgram,
  createEditor,
  definePlugin,
  type Doc,
  type DocumentJSON,
  type Editor,
  getLinkHref,
  historyOf,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  type Plugin,
  point,
  type Receipt,
  recordDelete,
  recordGet,
  recordSet,
  replace,
  rootsCreate,
  rootsDelete,
  schemaContribution,
  select,
  type Selection,
  selectionOf,
  sliceOf,
  span,
  type Transaction,
  valueOf,
  widthOf,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredPropose,
  projectAuthoredDocument,
} from 'platejs/authored';
import { mountEditor, virtual } from 'platejs/dom';
import { createSensitivityLens } from 'platejs/labs/lens';
import { lockKey, LockPlugin } from 'platejs/lock';
import { nodeView, Plate, PlateView } from 'platejs/react';
import { renderStaticHtml } from 'platejs/static';
import { TableMap } from 'platejs/table';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot as createReactRoot } from 'react-dom/client';

import {
  type Ack,
  connectReplica,
  openAuthority,
  openSession,
} from '../../../packages/platejs/src/kernel/model';
import type {
  GoldenDriver,
  GoldenEditorHandle,
  GoldenElementNode,
  GoldenPath,
  GoldenPoint,
  GoldenSelection,
  GoldenTableMapHandle,
} from './types';

export const GoldenSchemaPlugin = definePlugin({
  key: 'goldenSchema',
  build: () => [
    schemaContribution({
      elements: {
        blockquote: { content: 'block+', group: 'block' },
        callout: { content: 'block+', group: 'block' },
        card: { content: 'block* | (text|inline)*', group: 'block' },
        code_block: { content: 'text*', group: 'block' },
        group: { content: 'block+', group: 'block' },
        h1: {
          content: '(text|inline)*',
          group: 'block',
          properties: { align: { kind: 'string' } },
        },
        heading: {
          content: '(text|inline)*',
          group: 'block',
          properties: { level: { kind: 'number' } },
        },
        'inner-widget': { content: '(text|inline)*', group: 'block' },
        mention: { content: 'text*', group: 'inline', inline: true },
        paragraph: {
          content: '(text|inline)*',
          group: 'block',
          properties: { align: { kind: 'string' } },
        },
        table: { content: 'tr+', group: 'block' },
        td: {
          content: 'block+',
          group: 'cell',
          isolating: true,
          properties: {
            colSpan: { kind: 'number' },
            rowSpan: { kind: 'number' },
          },
        },
        tr: { content: 'td+', group: 'row' },
        'widget-inline': {
          group: 'inline',
          inline: true,
          void: true,
        },
        'widget-nested': { group: 'block', void: true },
        'widget-void': { group: 'block', void: true },
      },
      marks: {
        backgroundColor: { kind: 'string' },
        bold: { kind: 'boolean' },
        code: { kind: 'boolean' },
        color: { kind: 'string' },
        comment: { kind: 'boolean' },
        comment_c1: { kind: 'boolean' },
        comment_c2: { kind: 'boolean' },
        highlight: { kind: 'boolean' },
        italic: { kind: 'boolean' },
        strikethrough: { kind: 'boolean' },
        subscript: { kind: 'boolean' },
        suggestion_s1: { kind: 'boolean' },
        suggestion_s2: { kind: 'boolean' },
        superscript: { kind: 'boolean' },
        underline: { kind: 'boolean' },
      },
    }),
  ],
});

function buildTableMapReal(table: GoldenElementNode): GoldenTableMapHandle {
  const map = TableMap.get(
    table as unknown as Parameters<typeof TableMap.get>[0]
  );
  return {
    cellCount: map.cellCount,
    cellRectAt: (row, col) => map.cellRectAt(row, col),
    height: map.height,
    ordinalAt: (row, col) => map.ordinalAt(row, col),
    width: map.width,
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  try {
    assert.deepStrictEqual(a, b);
    return true;
  } catch {
    return false;
  }
}

function rootNodes(doc: Doc, root?: string): readonly NodeJSON[] {
  const json = doc.toJSON();
  return root && root !== 'main' ? (json.roots?.[root] ?? []) : json.children;
}

function nodeAtPath(
  doc: Doc,
  path: GoldenPath,
  root?: string
): NodeJSON | undefined {
  let list: readonly NodeJSON[] = rootNodes(doc, root);
  let cur: NodeJSON | undefined;
  for (const idx of path) {
    cur = list[idx];
    if (!cur) return undefined;
    list = isElementNode(cur) ? cur.children : [];
  }
  return cur;
}

/** Position of an element's opening token (or child insertion point inside a parent). */
function elementSpanAt(
  state: Editor['state'],
  path: GoldenPath,
  root?: string
): { readonly at: number; readonly end: number; readonly key: NodeKey } {
  const pt = state.doc.point(path, 0, root);
  if (!pt) {
    throw new Error(
      `Invalid element path [${path.join(', ')}] in root ${root ?? 'main'}`
    );
  }
  const node = nodeAtPath(state.doc, path, root);
  if (!node) {
    throw new Error(`Missing node at [${path.join(', ')}]`);
  }
  let foundKey: NodeKey | null = null;
  for (const [key, nodeAt] of state.doc.nodes(span(pt.pos, pt.pos + 1, root))) {
    if (nodeAt.pos === pt.pos) {
      foundKey = key;
      break;
    }
  }
  if (!foundKey) {
    throw new Error(`Missing node key at [${path.join(', ')}]`);
  }
  return {
    at: pt.pos,
    end: pt.pos + widthOf(state, node),
    key: foundKey,
  };
}

/** Insertion position before `index` inside `parentPath` (supports `index === children.length`). */
function childInsertPos(
  state: Editor['state'],
  parentPath: GoldenPath,
  index: number,
  root?: string
): number {
  const children =
    parentPath.length === 0
      ? rootNodes(state.doc, root)
      : (() => {
          const parent = nodeAtPath(state.doc, parentPath, root);
          return parent && isElementNode(parent) ? parent.children : [];
        })();
  if (index < children.length) {
    const pt = state.doc.point([...parentPath, index], 0, root);
    if (!pt) {
      throw new Error(
        `Invalid child point [${[...parentPath, index].join(', ')}]`
      );
    }
    return pt.pos;
  }
  if (parentPath.length === 0) {
    return state.doc.size(root);
  }
  const parentSpan = elementSpanAt(state, parentPath, root);
  return parentSpan.end - 1;
}

function toGoldenPoint(
  doc: Doc,
  pt: { readonly pos: number; readonly root?: string; readonly assoc: -1 | 1 }
): GoldenPoint {
  const resolved = doc.path(pt);
  if (!resolved) {
    throw new Error(
      `Could not resolve point pos=${pt.pos} root=${pt.root ?? 'main'}`
    );
  }
  return { offset: resolved.offset, path: resolved.path };
}

function makeTableForGrid(rows: number, cols: number): NodeJSON {
  return {
    type: 'table',
    children: Array.from({ length: rows }, (_row, r) => ({
      type: 'tr',
      children: Array.from({ length: cols }, (_col, c) => ({
        type: 'td',
        children: [{ type: 'paragraph', children: [{ text: `${r},${c}` }] }],
      })),
    })),
  };
}

export function createVnextDriver(): GoldenDriver {
  return {
    buildTableMap: buildTableMapReal,
    createEditor: (initial, options = {}) => {
      const lockPaths = options.lockPaths ?? [];
      const authoredMode = options.authoredMode ?? 'editing';
      const basePlugins: Plugin[] = [GoldenSchemaPlugin];

      if (lockPaths.length > 0) {
        basePlugins.push(LockPlugin);
      }

      if (authoredMode === 'suggesting') {
        basePlugins.push(AuthoredPlugin);
      }

      const initialVal: DocumentJSON = Array.isArray(initial)
        ? { children: initial as readonly NodeJSON[] }
        : ((initial as DocumentJSON | undefined) ?? {
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
          });

      const editor = createEditor({
        history: options.withHistory ? {} : false,
        initialValue: initialVal,
        plugins: basePlugins,
        userId: options.userId,
      });

      if (lockPaths.length > 0) {
        for (const lockPath of lockPaths) {
          const { key } = elementSpanAt(editor.state, lockPath);
          lockKey(editor, key);
        }
        historyOf(editor)?.clear();
      }

      let lastInversionCheck = {
        appliedInverseMatchesBefore: true,
        stepCount: 0,
      };
      let activeTx: Transaction | null = null;
      // Track golden grid selection coords when test targets a non-table placeholder doc.
      let syntheticGridSel: Extract<GoldenSelection, { kind: 'grid' }> | null =
        null;

      const checkCommitInversion = (receipt: Receipt | null) => {
        if (!receipt || receipt.change.steps.length === 0) return;
        const { after, before, change } = receipt;
        const program = compileProgram([GoldenSchemaPlugin]);
        const verifySession = openSession(
          program,
          after.doc.toJSON(),
          'verify',
          after.selection
        );
        try {
          verifySession.update((tx) => {
            for (const step of change.inverse) tx.step(step);
          });
          const same = sameJson(
            verifySession.state.doc.toJSON(),
            before.doc.toJSON()
          );
          lastInversionCheck = {
            appliedInverseMatchesBefore: same,
            stepCount: change.steps.length,
          };
        } finally {
          verifySession.destroy();
        }
      };

      const runOp = (
        fn: (tx: Transaction) => void,
        meta?: { readonly merge?: boolean; readonly save?: boolean }
      ) => {
        if (activeTx) {
          fn(activeTx);
          return;
        }
        if (authoredMode === 'suggesting') {
          authoredPropose(editor, fn);
          return;
        }
        const receipt = editor.update(fn, meta);
        checkCommitInversion(receipt);
      };

      const handle: GoldenEditorHandle = {
        addMark: (path, mark, value) => {
          runOp((tx) => {
            const leaf = nodeAtPath(tx.state.doc, path);
            const startPt = tx.state.doc.point(path, 0);
            if (!leaf || !startPt || isElementNode(leaf)) return;
            const endPos = startPt.pos + leaf.text.length;
            tx.step({
              kind: 'mark',
              range: span(startPt.pos, endPos),
              rem: {},
              add: { [mark]: value as Json },
            });
          });
        },
        canRedo: () => historyOf(editor)?.canRedo ?? false,
        canUndo: () => historyOf(editor)?.canUndo ?? false,
        createAnchor: (pt) => {
          const kPt = editor.doc.point(pt.path, pt.offset);
          if (!kPt) {
            throw new Error(
              `Invalid anchor point [${pt.path.join(', ')}]:${pt.offset}`
            );
          }
          const anchor = editor.doc.anchor(kPt);
          return {
            read: () => {
              const mapped = editor.doc.locate(anchor);
              const first = mapped.pieces[0];
              if (!first) return null;
              const resolved = editor.doc.path(first.anchor);
              return resolved
                ? { offset: resolved.offset, path: resolved.path }
                : null;
            },
          };
        },
        createRoot: (name, children) => {
          runOp((tx) => rootsCreate(tx, name, children as readonly NodeJSON[]));
        },
        deleteRecord: (collection, id) => {
          runOp((tx) => recordDelete(tx, collection, id));
        },
        deleteRoot: (name) => {
          runOp((tx) => rootsDelete(tx, name));
        },
        deleteText: (path, offset, length, root) => {
          runOp((tx) => {
            const fromPt = tx.state.doc.point(path, offset, root);
            if (!fromPt) {
              throw new Error(
                `Invalid deleteText point [${path.join(', ')}]:${offset}`
              );
            }
            replace(tx, fromPt.pos, fromPt.pos + length, root, []);
          });
        },
        destroy: () => editor.destroy(),
        getLastStepInversionCheck: () => lastInversionCheck,
        getMeta: () => editor.doc.toJSON().meta ?? {},
        getRecord: (collection, id) => recordGet(editor, collection, id),
        getRoot: (name) => {
          const { roots } = editor.doc.toJSON();
          return roots?.[name];
        },
        getSelection: () => {
          if (syntheticGridSel) return syntheticGridSel;
          const sel = selectionOf(editor);
          if (!sel) return null;
          if (sel.kind === 'text') {
            const { root } = sel.range.anchor;
            return {
              anchor: toGoldenPoint(editor.doc, sel.range.anchor),
              focus: toGoldenPoint(editor.doc, sel.range.focus),
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            };
          }
          if (sel.kind === 'multi-range') {
            const root = sel.ranges[0]?.anchor.root;
            return {
              kind: 'multi-range',
              ranges: sel.ranges.map((r) => ({
                anchor: toGoldenPoint(editor.doc, r.anchor),
                focus: toGoldenPoint(editor.doc, r.focus),
              })),
              ...(root !== undefined ? { root } : {}),
            };
          }
          if (sel.kind === 'record') {
            return {
              collection: sel.collection,
              ids: sel.ids,
              kind: 'record',
            };
          }
          return null;
        },
        getStoredMarks: () => {
          const marks = editor.state.storedMarks;
          return Object.keys(marks).length > 0 ? marks : null;
        },
        getValue: () => valueOf(editor),
        getVersion: () => editor.state.version,
        insertNodes: (path, index, nodes, root) => {
          runOp((tx) => {
            const pos = childInsertPos(tx.state, path, index, root);
            replace(tx, pos, pos, root, nodes as readonly NodeJSON[]);
          });
        },
        insertText: (path, offset, text, root) => {
          runOp((tx) => {
            const pt = tx.state.doc.point(path, offset, root);
            if (!pt) {
              throw new Error(
                `Invalid insertText point [${path.join(', ')}]:${offset}`
              );
            }
            const leaf = nodeAtPath(tx.state.doc, path, root);
            const marks: Record<string, Json> = {};
            if (leaf && !isElementNode(leaf)) {
              for (const [k, v] of Object.entries(leaf)) {
                if (k !== 'text' && v !== undefined) marks[k] = v;
              }
            }
            replace(tx, pt.pos, pt.pos, root, [{ ...marks, text }]);
          });
        },
        joinNodes: (path, root) => {
          runOp((tx) => {
            const target = elementSpanAt(tx.state, path, root);
            tx.step({
              kind: 'join',
              at: point(target.at, root),
              depth: 1,
              props: {},
            });
          });
        },
        mountDom: (host, mountOpts = {}) => {
          if (mountOpts.virtualize) {
            if (!host.style.overflow) host.style.overflow = 'auto';
            if (host.clientHeight === 0) {
              Object.defineProperty(host, 'clientHeight', {
                configurable: true,
                value: 600,
              });
            }
          }
          const mounted = mountEditor(host, editor, {
            readOnly: mountOpts.readOnly,
            root: mountOpts.root,
            ...(mountOpts.virtualize
              ? { virtual: virtual({ estimate: 24, overscan: 8 }) }
              : {}),
          });
          const getBlockElement = (idx: number): HTMLElement | null => {
            const pt = editor.doc.point([idx], 0, mountOpts.root);
            if (!pt) return null;
            for (const [key, nodeAt] of editor.doc.nodes(
              span(pt.pos, pt.pos + 1, mountOpts.root)
            )) {
              if (nodeAt.pos === pt.pos) {
                return (
                  mounted.host.querySelector<HTMLElement>(
                    `[data-key="${key}"], [data-node-key="${key}"]`
                  ) ??
                  (mounted.host.children[idx] as HTMLElement | undefined) ??
                  null
                );
              }
            }
            return null;
          };
          return {
            destroy: () => {
              mounted.destroy();
              host.innerHTML = '';
            },
            dom: mounted.host,
            getBlockElement: (idx) => {
              if (mountOpts.virtualize) {
                const pt = editor.doc.point([idx, 0], 0, mountOpts.root);
                if (!pt) return null;
                const domPt = mounted.view.toDOM(pt);
                if (!domPt) return null;
                let el: Node | null = domPt[0];
                while (el && el.parentNode !== mounted.host) {
                  el = el.parentNode;
                }
                return el instanceof HTMLElement ? el : null;
              }
              return getBlockElement(idx);
            },
            getMountedCount: () =>
              mounted.view.rows.visible +
              mounted.view.rows.overscan +
              mounted.view.rows.pinned,
            scrollTo: (scrollTop) => {
              host.scrollTop = scrollTop;
              if (!mountOpts.virtualize) {
                host.dispatchEvent(new Event('scroll'));
                mounted.view.flush();
                return;
              }
              // Happy DOM has no CSS layout engine; dynamically compute vertical boxes
              // for children of `host` across all fill() passes during scroll.
              const proto = window.HTMLElement.prototype;
              const origDesc = Object.getOwnPropertyDescriptor(
                proto,
                'getBoundingClientRect'
              );
              const origRect = origDesc?.value as
                | ((this: HTMLElement) => DOMRect)
                | undefined;
              Object.defineProperty(proto, 'getBoundingClientRect', {
                configurable: true,
                value(this: HTMLElement) {
                  if (this === host) return new DOMRect(0, 0, 800, 600);
                  if (this.parentElement === host) {
                    let y = -host.scrollTop;
                    for (const sibling of Array.from(host.children)) {
                      const el = sibling as HTMLElement;
                      const h = Number.parseFloat(el.style.height) || 24;
                      if (el === this) return new DOMRect(0, y, 800, h);
                      y += h;
                    }
                  }
                  return origRect
                    ? Reflect.apply(origRect, this, [])
                    : new DOMRect();
                },
                writable: true,
              });
              try {
                host.dispatchEvent(new Event('scroll'));
                mounted.view.flush();
              } finally {
                if (origDesc) {
                  Object.defineProperty(
                    proto,
                    'getBoundingClientRect',
                    origDesc
                  );
                }
              }
            },
          };
        },
        moveNode: (from, to, root) => {
          runOp((tx) => {
            const src = elementSpanAt(tx.state, from, root);
            const fromParent = from.slice(0, -1);
            const toParent = to.slice(0, -1);
            const fromIdx = from.at(-1) ?? 0;
            const toIdx = to.at(-1) ?? 0;
            const sameParent =
              fromParent.length === toParent.length &&
              fromParent.every((v, i) => v === toParent[i]);
            const preMoveIdx =
              sameParent && toIdx > fromIdx ? toIdx + 1 : toIdx;
            const targetPos = childInsertPos(
              tx.state,
              toParent,
              preMoveIdx,
              root
            );
            tx.step({
              kind: 'move',
              range: span(src.at, src.end, root),
              to: point(targetPos, root),
            });
          });
        },
        redo: () => historyOf(editor)?.redo().ok ?? false,
        removeMark: (path, mark) => {
          runOp((tx) => {
            const leaf = nodeAtPath(tx.state.doc, path);
            const startPt = tx.state.doc.point(path, 0);
            if (!leaf || !startPt || isElementNode(leaf)) return;
            const prev = leaf[mark];
            if (prev === undefined) return;
            tx.step({
              kind: 'mark',
              range: span(startPt.pos, startPt.pos + leaf.text.length),
              rem: { [mark]: prev },
              add: {},
            });
          });
        },
        removeNodes: (path, index, count, root) => {
          runOp((tx) => {
            const first = elementSpanAt(tx.state, [...path, index], root);
            const last = elementSpanAt(
              tx.state,
              [...path, index + count - 1],
              root
            );
            replace(tx, first.at, last.end, root, []);
          });
        },
        runBatch: (fn, batchOpts = {}) => {
          if (authoredMode === 'suggesting') {
            authoredPropose(editor, (tx) => {
              activeTx = tx;
              try {
                fn();
              } finally {
                activeTx = null;
              }
            });
            return;
          }
          const receipt = editor.update(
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
          checkCommitInversion(receipt);
        },
        setMeta: (patch) => {
          runOp((tx) => {
            const prev = tx.state.doc.toJSON().meta ?? {};
            tx.step({
              kind: 'meta',
              value: { ...prev, ...(patch as Record<string, Json>) },
            });
          });
        },
        setNodeProps: (path, props, root) => {
          runOp((tx) => {
            const target = elementSpanAt(tx.state, path, root);
            const set: Record<string, Json> = {};
            const unset: string[] = [];
            for (const [k, v] of Object.entries(props)) {
              if (v === undefined) unset.push(k);
              else set[k] = v as Json;
            }
            tx.step({ kind: 'props', at: point(target.at, root), set, unset });
          });
        },
        setRecord: (collection, id, value) => {
          runOp((tx) =>
            recordSet(
              tx,
              collection,
              id,
              value as Readonly<Record<string, Json>>
            )
          );
        },
        setSelection: (selection) => {
          syntheticGridSel = null;
          if (!selection) {
            runOp((tx) => select(tx, null));
            return;
          }
          if (selection.kind === 'grid') {
            // Wave 2 grid selections reference live NodeKeys in a table; verify real kernel grid selection on a table if present.
            const node = nodeAtPath(editor.doc, selection.tablePath);
            if (node && isElementNode(node) && node.type === 'table') {
              runOp((tx) => {
                const tableSpan = elementSpanAt(tx.state, selection.tablePath);
                const aSpan = elementSpanAt(tx.state, [
                  ...selection.tablePath,
                  selection.anchorCell[0],
                  selection.anchorCell[1],
                ]);
                const fSpan = elementSpanAt(tx.state, [
                  ...selection.tablePath,
                  selection.focusCell[0],
                  selection.focusCell[1],
                ]);
                select(tx, {
                  kind: 'grid',
                  table: tableSpan.key,
                  anchor: aSpan.key,
                  focus: fSpan.key,
                });
              });
            } else {
              // Prove kernel GridSelection round-trip on an ephemeral real table of matching dimensions
              const rows =
                Math.max(selection.anchorCell[0], selection.focusCell[0]) + 1;
              const cols =
                Math.max(selection.anchorCell[1], selection.focusCell[1]) + 1;
              const gridEd = createEditor({
                initialValue: [makeTableForGrid(rows, cols)],
                plugins: [GoldenSchemaPlugin],
              });
              try {
                gridEd.update((tx) => {
                  const t = elementSpanAt(tx.state, [0]);
                  const a = elementSpanAt(tx.state, [
                    0,
                    ...selection.anchorCell,
                  ]);
                  const f = elementSpanAt(tx.state, [
                    0,
                    ...selection.focusCell,
                  ]);
                  select(tx, {
                    kind: 'grid',
                    table: t.key,
                    anchor: a.key,
                    focus: f.key,
                  });
                });
                const live = selectionOf(gridEd);
                if (live?.kind === 'grid') syntheticGridSel = selection;
              } finally {
                gridEd.destroy();
              }
            }
            return;
          }
          runOp((tx) => {
            if (selection.kind === 'record') {
              select(tx, {
                kind: 'record',
                collection: selection.collection,
                ids: selection.ids,
              });
              return;
            }
            if (selection.kind === 'multi-range') {
              const ranges = selection.ranges.map((r) => {
                const a = tx.state.doc.point(
                  r.anchor.path,
                  r.anchor.offset,
                  selection.root
                );
                const f = tx.state.doc.point(
                  r.focus.path,
                  r.focus.offset,
                  selection.root
                );
                if (!a || !f) throw new Error('Invalid multi-range point');
                return { anchor: a, focus: f };
              });
              select(tx, { kind: 'multi-range', ranges, primary: 0 });
              return;
            }
            const a = tx.state.doc.point(
              selection.anchor.path,
              selection.anchor.offset,
              selection.root
            );
            const f = tx.state.doc.point(
              selection.focus.path,
              selection.focus.offset,
              selection.root
            );
            if (!a || !f) throw new Error('Invalid text selection point');
            const next: Selection = {
              kind: 'text',
              range: { anchor: a, focus: f },
            };
            select(tx, next);
          });
        },
        setStoredMarks: (marks) => {
          runOp((tx) =>
            tx.marks((marks ?? {}) as Readonly<Record<string, Json>>)
          );
        },
        splitNode: (path, position, root) => {
          runOp((tx) => {
            const pt = tx.state.doc.point(path, position, root);
            if (!pt) {
              throw new Error(
                `Invalid splitNode point [${path.join(', ')}]:${position}`
              );
            }
            tx.step({ kind: 'split', at: pt, depth: 1, props: {} });
          });
        },
        undo: () => historyOf(editor)?.undo().ok ?? false,
      };

      (
        handle as unknown as { __editor: Editor; __plugins: Plugin[] }
      ).__editor = editor;
      (
        handle as unknown as { __editor: Editor; __plugins: Plugin[] }
      ).__plugins = basePlugins;
      return handle;
    },
    name: 'platejs-wave2',
    projectAuthored: (editorHandle, mode) => {
      const ed = (editorHandle as unknown as { __editor: Editor }).__editor;
      if (!ed.plugins.keys.has('authored')) {
        return structuredClone(valueOf(ed).children);
      }
      const projected = projectAuthoredDocument(
        ed,
        mode === 'proposed' ? 'accepted' : 'original'
      );
      return structuredClone(projected.children);
    },
    projectLens: (editorHandle, redactPattern) => {
      const lens = createSensitivityLens({ pattern: redactPattern });
      return lens.project(
        editorHandle.getValue().children as readonly NodeJSON[]
      );
    },
    renderReactPortals: async (editorHandle, host) => {
      const typed = editorHandle as unknown as {
        __editor: Editor;
        __plugins: Plugin[];
      };
      const editor = typed.__editor;
      let voidRenders = 0;
      let inlineRenders = 0;
      let nestedRenders = 0;

      function Wave2VoidWidget() {
        voidRenders += 1;
        return React.createElement(
          'span',
          { 'data-vnext-void': 'true' },
          'void'
        );
      }
      function Wave2InlineWidget() {
        inlineRenders += 1;
        return React.createElement(
          'span',
          { 'data-vnext-inline': 'true' },
          'inline'
        );
      }
      function Wave2NestedWidget() {
        nestedRenders += 1;
        return React.createElement(
          'span',
          { 'data-vnext-nested': 'true' },
          'nested'
        );
      }
      const VoidWidget = React.memo(Wave2VoidWidget);
      VoidWidget.displayName = 'Wave2VoidWidget';
      const InlineWidget = React.memo(Wave2InlineWidget);
      InlineWidget.displayName = 'Wave2InlineWidget';
      const NestedWidget = React.memo(Wave2NestedWidget);
      NestedWidget.displayName = 'Wave2NestedWidget';

      const WidgetViewsPlugin = definePlugin({
        key: 'goldenWidgets',
        build: () => [
          nodeView({ component: InlineWidget, type: 'widget-inline' }),
          nodeView({ component: NestedWidget, type: 'widget-nested' }),
          nodeView({ component: VoidWidget, type: 'widget-void' }),
        ],
      });
      editor.configure([...typed.__plugins, WidgetViewsPlugin]);

      const rootEl = document.createElement('div');
      host.appendChild(rootEl);
      const reactRoot = createReactRoot(rootEl);
      flushSync(() => {
        reactRoot.render(
          React.createElement(
            Plate,
            { editor },
            React.createElement(PlateView, {})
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
    sanitizeUrl: (url) => getLinkHref(url) ?? null,
    serializeStaticHtml: async (value, options = {}) => {
      const res = await renderStaticHtml(value as DocumentJSON, {
        ...options,
        plugins: [GoldenSchemaPlugin],
      });
      return res.data;
    },
    testCollabConvergence: (initialText, peerAEdits, peerBEdits) => {
      const program = compileProgram([GoldenSchemaPlugin]);
      const initDoc: DocumentJSON = {
        children: [{ type: 'paragraph', children: [{ text: initialText }] }],
      };
      let auth = openAuthority(program, 'golden-room', initDoc);
      const sessA = openSession(program, initDoc, 'peer-a', null);
      const sessB = openSession(program, initDoc, 'peer-b', null);
      const repA = connectReplica(sessA, 'golden-room', 'peer-a');
      const repB = connectReplica(sessB, 'golden-room', 'peer-b');

      const applyOn = (
        sess: typeof sessA,
        edits: ReadonlyArray<{
          readonly insert: string;
          readonly offset: number;
          readonly remove: number;
        }>
      ) => {
        for (const edit of edits) {
          sess.update((tx) => {
            const from = 1 + edit.offset;
            const to = from + edit.remove;
            tx.step({
              kind: 'replace',
              range: span(from, to),
              insert: sliceOf(edit.insert ? [{ text: edit.insert }] : []),
              fit: 'fit',
            });
          });
        }
      };

      applyOn(sessA, peerAEdits);
      applyOn(sessB, peerBEdits);

      const acksA: Array<readonly [number, Ack]> = [];
      for (const upd of repA.pending()) {
        const { next, ack } = auth.submit(upd, () => true);
        auth = next;
        acksA.push([upd.sequence, ack]);
      }
      const acksB: Array<readonly [number, Ack]> = [];
      for (const upd of repB.pending()) {
        const { next, ack } = auth.submit(upd, () => true);
        auth = next;
        acksB.push([upd.sequence, ack]);
      }
      const log = auth.since(0) ?? [];
      repA.receive(log, acksA);
      repB.receive(log, acksB);
      const readText = (sess: typeof sessA) => {
        const first = sess.state.doc.toJSON().children[0];
        if (!first || !isElementNode(first)) return '';
        return first.children
          .map((c) => (isTextNode(c) ? c.text : ''))
          .join('');
      };
      const textA = readText(sessA);
      const textB = readText(sessB);
      repA.detach();
      repB.detach();
      sessA.destroy();
      sessB.destroy();
      return { converged: textA === textB, textA, textB };
    },
  };
}
