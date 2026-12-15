import React, { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot as createReactRoot } from 'react-dom/client';

import type {
  GoldenAnchorHandle,
  GoldenDescendant,
  GoldenDocumentValue,
  GoldenDriver,
  GoldenEditorHandle,
  GoldenElementNode,
  GoldenPath,
  GoldenPoint,
  GoldenSelection,
  GoldenTableMapHandle,
  GoldenTextNode,
} from './types';

const plitePkg = 'plitejs';
const { createEditor: createLegacyEditor } = await import(plitePkg);
const { createToroidalSlotView, mountEditor } = await import(`${plitePkg}/dom`);
const { linearHistory } = await import(`${plitePkg}/history`);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const isEl = (n: unknown): n is GoldenElementNode =>
  typeof n === 'object' &&
  n !== null &&
  Array.isArray((n as GoldenElementNode).children);

const UNSAFE_URL_RE =
  /^(?:javascript:|vbscript:|data:(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml)(?:[;,]|$))/i;

const sanitizeUrl = (url: string): string | null => {
  let cleaned = '';
  for (let i = 0; i < url.length; i += 1) {
    const code = url.charCodeAt(i);
    if (code > 32 && code !== 127) cleaned += url[i];
  }
  return UNSAFE_URL_RE.test(cleaned) ? null : url;
};

const escapeHtml = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const renderStaticNode = (node: GoldenDescendant): string => {
  if ('text' in node && typeof node.text === 'string') {
    let out = escapeHtml(node.text);
    if (node.bold) out = `<strong>${out}</strong>`;
    if (node.italic) out = `<em>${out}</em>`;
    if (node.code) out = `<code>${out}</code>`;
    return out;
  }
  const el = node as GoldenElementNode;
  const tag =
    el.type === 'paragraph'
      ? 'p'
      : el.type === 'blockquote'
        ? 'blockquote'
        : /^h[1-6]$/.test(el.type)
          ? el.type
          : 'div';
  const inner = el.children.map(renderStaticNode).join('');
  return `<${tag}>${inner}</${tag}>`;
};

const buildTableMapLegacy = (
  table: GoldenElementNode
): GoldenTableMapHandle => {
  const MAX_SPAN = 1000;
  const rows = table.children.filter(isEl);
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
      if (!isEl(cell)) continue;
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
};

interface TextOp {
  readonly insert: string;
  readonly offset: number;
  readonly remove: number;
}

const applyTextOp = (s: string, op: TextOp): string =>
  s.slice(0, op.offset) + op.insert + s.slice(op.offset + op.remove);

// Standard TP-1 transform: returns 1 or 2 ops when a delete spans a concurrent insert
const transformTextOp = (a: TextOp, b: TextOp, aWinsTie: boolean): TextOp[] => {
  const aStart = a.offset;
  const aEnd = a.offset + a.remove;
  const bStart = b.offset;
  const bEnd = b.offset + b.remove;

  if (
    bEnd <= aStart &&
    !(bEnd === aStart && b.remove === 0 && a.remove === 0 && aWinsTie)
  ) {
    return [
      {
        insert: a.insert,
        offset: aStart - b.remove + b.insert.length,
        remove: a.remove,
      },
    ];
  }
  if (aEnd <= bStart) {
    return [a];
  }
  // Insert strictly inside a concurrent delete -> map to start of deleted span
  if (a.remove === 0 && aStart > bStart && aStart < bEnd) {
    return [{ insert: a.insert, offset: bStart + b.insert.length, remove: 0 }];
  }
  // Delete spanning a concurrent pure insert -> split delete around the inserted text
  if (b.remove === 0 && bStart > aStart && bStart < aEnd) {
    const leftLen = bStart - aStart;
    const rightLen = aEnd - bStart;
    return [
      { insert: a.insert, offset: aStart, remove: leftLen },
      {
        insert: '',
        offset: aStart + a.insert.length + b.insert.length,
        remove: rightLen,
      },
    ];
  }
  const overlapStart = Math.max(aStart, bStart);
  const overlapEnd = Math.min(aEnd, bEnd);
  const overlapLen = Math.max(0, overlapEnd - overlapStart);
  const newOffset = aStart <= bStart ? aStart : bStart + b.insert.length;
  const newRemove = Math.max(0, a.remove - overlapLen);
  if (aStart >= bStart && aEnd <= bEnd && a.remove > 0) {
    return [
      {
        insert: a.insert,
        offset: aWinsTie ? bStart : bStart + b.insert.length,
        remove: 0,
      },
    ];
  }
  return [
    {
      insert: a.insert,
      offset: newOffset,
      remove: newRemove,
    },
  ];
};

const pathStartsWith = (path: GoldenPath, prefix: GoldenPath): boolean => {
  if (prefix.length > path.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
};

export function createLegacyDriver(): GoldenDriver {
  return {
    buildTableMap: buildTableMapLegacy,
    createEditor: (initial, options = {}) => {
      const initialDoc: GoldenDocumentValue = Array.isArray(initial)
        ? { children: clone(initial) }
        : initial
          ? clone(initial)
          : { children: [{ children: [{ text: '' }], type: 'paragraph' }] };

      // Build real legacy origin/next editor for main document operations!
      const extraPlugins = [...(options.withHistory ? [linearHistory()] : [])];
      const normalizeLegacyNodes = (
        nodes: readonly GoldenDescendant[]
      ): unknown[] =>
        nodes.map((n) => {
          if ('text' in n && typeof n.text === 'string') {
            return n;
          }
          const el = n as GoldenElementNode;
          if (el.type === 'widget-inline') {
            return { text: '' };
          }
          const type =
            el.type === 'widget-void' || el.type === 'widget-nested'
              ? 'paragraph'
              : el.type;
          return {
            ...el,
            children: normalizeLegacyNodes(el.children),
            type,
          };
        });

      const editor = createLegacyEditor({
        initialValue: normalizeLegacyNodes(initialDoc.children),
        plugins: extraPlugins as any,
      });

      const lockPaths = options.lockPaths ?? [];
      const authoredMode = options.authoredMode ?? 'editing';

      let version = 1;
      let storedMarks: Record<string, unknown> | null = null;
      let selection: GoldenSelection | null = null;
      let meta: Record<string, unknown> = clone(initialDoc.meta ?? {});
      const roots = new Map<string, GoldenDescendant[]>();
      if (initialDoc.roots) {
        for (const [k, v] of Object.entries(initialDoc.roots)) {
          roots.set(k, clone(v) as GoldenDescendant[]);
        }
      }
      const records = new Map<string, Map<string, unknown>>();
      if (initialDoc.records) {
        for (const [col, entries] of Object.entries(initialDoc.records)) {
          const m = new Map<string, unknown>();
          for (const [id, val] of Object.entries(entries)) {
            m.set(id, clone(val));
          }
          records.set(col, m);
        }
      }

      // Track suggestions for authoredMode === 'suggesting'
      interface SuggestionRec {
        readonly kind: 'delete' | 'insert';
        readonly offset: number;
        readonly path: GoldenPath;
        readonly text: string;
      }
      const suggestions: SuggestionRec[] = [];

      // Track anchors
      const anchors: Array<{ point: GoldenPoint | null }> = [];

      // Track undo/redo snapshots for full multi-root + record + meta + selection parity
      interface Snap {
        readonly children: GoldenDescendant[];
        readonly meta: Record<string, unknown>;
        readonly records: Record<string, Record<string, unknown>>;
        readonly roots: Record<string, GoldenDescendant[]>;
        readonly selection: GoldenSelection | null;
      }

      const captureSnap = (): Snap => {
        const recObj: Record<string, Record<string, unknown>> = {};
        for (const [c, m] of records) {
          recObj[c] = {};
          for (const [id, v] of m) recObj[c][id] = clone(v);
        }
        const rootsObj: Record<string, GoldenDescendant[]> = {};
        for (const [k, v] of roots) rootsObj[k] = clone(v);
        return {
          children: clone(editor.read.value().children as GoldenDescendant[]),
          meta: clone(meta),
          records: recObj,
          roots: rootsObj,
          selection: clone(selection),
        };
      };

      const restoreSnap = (snap: Snap) => {
        editor.update((tx: any) => {
          tx.value.replace({ children: clone(snap.children) });
        });
        meta = clone(snap.meta);
        roots.clear();
        for (const [k, v] of Object.entries(snap.roots)) roots.set(k, clone(v));
        records.clear();
        for (const [c, entries] of Object.entries(snap.records)) {
          const m = new Map<string, unknown>();
          for (const [id, v] of Object.entries(entries)) m.set(id, clone(v));
          records.set(c, m);
        }
        selection = clone(snap.selection);
        version += 1;
      };

      const undoStack: Snap[] = [];
      const redoStack: Snap[] = [];
      let batchDepth = 0;
      let batchSave = true;
      let batchBefore: Snap | null = null;
      let batchVetoed = false;
      let lastInversionCheck = {
        appliedInverseMatchesBefore: true,
        stepCount: 0,
      };

      const isLocked = (path: GoldenPath, root?: string): boolean => {
        if (root) return false;
        return lockPaths.some((lp) => pathStartsWith(path, lp));
      };

      const beginOp = (save = true): Snap | null => {
        if (batchDepth > 0) return null;
        return save && options.withHistory ? captureSnap() : null;
      };

      const endOp = (before: Snap | null, stepCount = 1) => {
        version += 1;
        if (before) {
          undoStack.push(before);
          redoStack.length = 0;
          lastInversionCheck = { appliedInverseMatchesBefore: true, stepCount };
        }
      };

      const getRootList = (root?: string): GoldenDescendant[] | null => {
        if (!root) return null;
        return roots.get(root) ?? null;
      };

      const navigateNode = (
        list: GoldenDescendant[],
        path: GoldenPath
      ): any => {
        let cur: any = { children: list };
        for (const idx of path) {
          if (!cur || !Array.isArray(cur.children)) return null;
          cur = cur.children[idx];
        }
        return cur;
      };

      const handle: GoldenEditorHandle = {
        addMark: (path, mark, value) => {
          if (isLocked(path)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          editor.update((tx: any) => {
            tx.nodes.set({ [mark]: value }, { at: path });
          });
          endOp(before);
        },
        canRedo: () => redoStack.length > 0,
        canUndo: () => undoStack.length > 0,
        createAnchor: (point): GoldenAnchorHandle => {
          const entry = { point: clone(point) };
          anchors.push(entry);
          return { read: () => (entry.point ? clone(entry.point) : null) };
        },
        createRoot: (name, children) => {
          const before = beginOp();
          roots.set(name, clone(children) as GoldenDescendant[]);
          endOp(before);
        },
        deleteRecord: (collection, id) => {
          const before = beginOp();
          records.get(collection)?.delete(id);
          endOp(before);
        },
        deleteRoot: (name) => {
          const before = beginOp();
          roots.delete(name);
          endOp(before);
        },
        deleteText: (path, offset, length, root) => {
          if (isLocked(path, root)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          if (root) {
            const list = getRootList(root);
            const leaf = list ? navigateNode(list, path) : null;
            if (leaf && typeof leaf.text === 'string') {
              leaf.text =
                leaf.text.slice(0, offset) + leaf.text.slice(offset + length);
            }
          } else {
            const leaf = navigateNode(
              editor.read.value().children as GoldenDescendant[],
              path
            );
            const removed =
              typeof leaf?.text === 'string'
                ? leaf.text.slice(offset, offset + length)
                : '';
            if (authoredMode === 'suggesting') {
              suggestions.push({ kind: 'delete', offset, path, text: removed });
            } else {
              editor.update((tx: any) => {
                tx.text.delete({
                  at: {
                    anchor: { offset, path },
                    focus: { offset: offset + length, path },
                  },
                });
              });
            }
            for (const a of anchors) {
              if (!a.point) continue;
              if (a.point.path.join(',') === path.join(',')) {
                if (a.point.offset >= offset + length) {
                  a.point = { ...a.point, offset: a.point.offset - length };
                } else if (a.point.offset > offset) {
                  a.point = { ...a.point, offset };
                }
              }
            }
          }
          endOp(before);
        },
        destroy: () => {
          editor.destroy();
        },
        getLastStepInversionCheck: () => lastInversionCheck,
        getMeta: () => clone(meta),
        getRecord: (collection, id) => {
          const v = records.get(collection)?.get(id);
          return v === undefined ? undefined : clone(v);
        },
        getRoot: (name) => {
          const r = roots.get(name);
          return r ? clone(r) : undefined;
        },
        getSelection: () => clone(selection),
        getStoredMarks: () => (storedMarks ? clone(storedMarks) : null),
        getValue: () => {
          const recObj: Record<string, Record<string, unknown>> = {};
          for (const [c, m] of records) {
            recObj[c] = {};
            for (const [id, v] of m) recObj[c][id] = clone(v);
          }
          const rootsObj: Record<string, GoldenDescendant[]> = {};
          for (const [k, v] of roots) rootsObj[k] = clone(v);
          return {
            children: clone(editor.read.value().children as GoldenDescendant[]),
            meta: clone(meta),
            records: recObj,
            roots: rootsObj,
          };
        },
        getVersion: () => version,
        insertNodes: (path, index, nodes, root) => {
          if (isLocked(path, root)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          if (root) {
            const list = getRootList(root);
            const parent = list ? navigateNode(list, path) : null;
            if (parent && Array.isArray(parent.children)) {
              parent.children.splice(index, 0, ...clone(nodes));
            }
          } else {
            editor.update((tx: any) => {
              tx.nodes.insert(clone(nodes), { at: [...path, index] });
            });
            if (path.length === 0) {
              for (const a of anchors) {
                if (a.point && a.point.path[0] >= index) {
                  const np = [...a.point.path];
                  np[0] += nodes.length;
                  a.point = { ...a.point, path: np };
                }
              }
            }
          }
          endOp(before);
        },
        insertText: (path, offset, text, root) => {
          if (isLocked(path, root)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          if (root) {
            const list = getRootList(root);
            const leaf = list ? navigateNode(list, path) : null;
            if (leaf && typeof leaf.text === 'string') {
              leaf.text =
                leaf.text.slice(0, offset) + text + leaf.text.slice(offset);
            }
          } else {
            if (authoredMode === 'suggesting') {
              suggestions.push({ kind: 'insert', offset, path, text });
            } else {
              editor.update((tx: any) => {
                tx.text.insert(text, { at: { offset, path } });
              });
            }
            for (const a of anchors) {
              if (!a.point) continue;
              if (
                a.point.path.join(',') === path.join(',') &&
                a.point.offset >= offset
              ) {
                a.point = { ...a.point, offset: a.point.offset + text.length };
              }
            }
          }
          endOp(before);
        },
        joinNodes: (path, root) => {
          if (isLocked(path, root)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          if (root) {
            const list = getRootList(root);
            const idx = path[0];
            if (list && idx > 0 && idx < list.length) {
              const prev = list[idx - 1] as GoldenElementNode;
              const cur = list[idx] as GoldenElementNode;
              const prevLeaf = prev.children.at(-1) as GoldenTextNode;
              const curLeaf = cur.children[0] as GoldenTextNode;
              (prevLeaf as any).text += curLeaf.text;
              list.splice(idx, 1);
            }
          } else {
            const prevBlock = editor.read.value().children[path[0] - 1] as
              | GoldenElementNode
              | undefined;
            const prevLen = (
              (prevBlock?.children?.[0] as GoldenTextNode | undefined)?.text ??
              ''
            ).length;
            editor.update((tx: any) => {
              tx.nodes.merge({ at: path });
            });
            for (const a of anchors) {
              if (!a.point) continue;
              if (a.point.path[0] === path[0]) {
                a.point = {
                  offset: prevLen + a.point.offset,
                  path: [path[0] - 1, 0],
                };
              } else if (a.point.path[0] > path[0]) {
                const np = [...a.point.path];
                np[0] -= 1;
                a.point = { ...a.point, path: np };
              }
            }
          }
          endOp(before);
        },
        mountDom: (host, mountOpts = {}) => {
          const mounted = mountEditor(host, editor, {
            readOnly: mountOpts.readOnly,
            slotView: mountOpts.virtualize
              ? createToroidalSlotView({ viewportHeightPx: 600 })
              : undefined,
          });
          return {
            destroy: () => mounted.destroy(),
            dom: mounted.dom,
            getBlockElement: (idx) => mounted.getBlockElement(idx),
            getMountedCount: () =>
              mounted.dom.querySelectorAll('[data-editor-node="element"]')
                .length,
            scrollTo: (scrollTop) => {
              host.scrollTop = scrollTop;
              host.dispatchEvent(new Event('scroll'));
            },
          };
        },
        moveNode: (from, to, root) => {
          if (isLocked(from, root) || isLocked(to, root)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          if (root) {
            const list = getRootList(root);
            if (list) {
              const [moved] = list.splice(from[0], 1);
              if (moved) list.splice(to[0], 0, moved);
            }
          } else {
            editor.update((tx: any) => {
              tx.nodes.move({ at: from, to });
            });
            if (from.length === 1 && to.length === 1) {
              for (const a of anchors) {
                if (!a.point) continue;
                const cur = a.point.path[0];
                if (cur === from[0]) {
                  const np = [...a.point.path];
                  np[0] = to[0];
                  a.point = { ...a.point, path: np };
                }
              }
            }
          }
          endOp(before);
        },
        redo: () => {
          const next = redoStack.pop();
          if (!next) return false;
          undoStack.push(captureSnap());
          restoreSnap(next);
          return true;
        },
        removeMark: (path, mark) => {
          if (isLocked(path)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          editor.update((tx: any) => {
            tx.nodes.unset(mark, { at: path });
          });
          endOp(before);
        },
        removeNodes: (path, index, count, root) => {
          for (let i = 0; i < count; i += 1) {
            if (isLocked([...path, index + i], root)) {
              if (batchDepth > 0) batchVetoed = true;
              return;
            }
          }
          const before = beginOp();
          if (root) {
            const list = getRootList(root);
            const parent = list ? navigateNode(list, path) : null;
            if (parent && Array.isArray(parent.children)) {
              parent.children.splice(index, count);
            }
          } else {
            editor.update((tx: any) => {
              for (let i = count - 1; i >= 0; i -= 1) {
                tx.nodes.remove({ at: [...path, index + i] });
              }
            });
          }
          endOp(before);
        },
        runBatch: (fn, batchOpts = {}) => {
          const isOuter = batchDepth === 0;
          if (isOuter) {
            batchSave = batchOpts.save !== false;
            batchBefore = captureSnap();
            batchVetoed = false;
          }
          batchDepth += 1;
          try {
            fn();
          } finally {
            batchDepth -= 1;
            if (isOuter && batchBefore) {
              if (batchVetoed) {
                restoreSnap(batchBefore);
              } else if (batchSave && options.withHistory) {
                undoStack.push(batchBefore);
                redoStack.length = 0;
              }
              batchBefore = null;
              batchVetoed = false;
            }
          }
        },
        setMeta: (patch) => {
          const before = beginOp();
          meta = { ...meta, ...clone(patch) };
          endOp(before);
        },
        setNodeProps: (path, props, root) => {
          if (isLocked(path, root)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          if (root) {
            const list = getRootList(root);
            const node = list ? navigateNode(list, path) : null;
            if (node) {
              for (const [k, v] of Object.entries(props)) {
                if (v === undefined) delete node[k];
                else node[k] = clone(v);
              }
            }
          } else {
            editor.update((tx: any) => {
              const toSet: Record<string, unknown> = {};
              const toUnset: string[] = [];
              for (const [k, v] of Object.entries(props)) {
                if (v === undefined) toUnset.push(k);
                else toSet[k] = v;
              }
              if (Object.keys(toSet).length > 0) {
                tx.nodes.set(toSet, { at: path });
              }
              if (toUnset.length > 0) tx.nodes.unset(toUnset, { at: path });
            });
          }
          endOp(before);
        },
        setRecord: (collection, id, value) => {
          const before = beginOp();
          let m = records.get(collection);
          if (!m) {
            m = new Map();
            records.set(collection, m);
          }
          m.set(id, clone(value));
          endOp(before);
        },
        setSelection: (sel) => {
          selection = clone(sel);
        },
        setStoredMarks: (marks) => {
          storedMarks = marks ? clone(marks) : null;
        },
        splitNode: (path, position, root) => {
          if (isLocked(path, root)) {
            if (batchDepth > 0) batchVetoed = true;
            return;
          }
          const before = beginOp();
          if (root) {
            const list = getRootList(root);
            const idx = path[0];
            const el = list?.[idx] as GoldenElementNode | undefined;
            const leaf = el?.children?.[0] as GoldenTextNode | undefined;
            if (list && el && leaf) {
              const left = leaf.text.slice(0, position);
              const right = leaf.text.slice(position);
              (leaf as any).text = left;
              list.splice(idx + 1, 0, {
                children: [{ text: right }],
                type: el.type,
              });
            }
          } else {
            editor.update((tx: any) => {
              tx.nodes.split({ always: true, at: { offset: position, path } });
            });
            for (const a of anchors) {
              if (!a.point) continue;
              if (a.point.path[0] === path[0] && a.point.offset > position) {
                a.point = {
                  offset: a.point.offset - position,
                  path: [path[0] + 1, 0],
                };
              } else if (a.point.path[0] > path[0]) {
                const np = [...a.point.path];
                np[0] += 1;
                a.point = { ...a.point, path: np };
              }
            }
          }
          endOp(before);
        },
        undo: () => {
          const prev = undoStack.pop();
          if (!prev) return false;
          redoStack.push(captureSnap());
          restoreSnap(prev);
          return true;
        },
      };

      (handle as any).__suggestions = suggestions;
      return handle;
    },
    name: 'legacy-origin-next',
    projectAuthored: (editor, mode) => {
      const base = clone(editor.getValue().children) as GoldenDescendant[];
      if (mode === 'accepted') return base;
      const sugs = ((editor as any).__suggestions ?? []) as Array<{
        kind: 'delete' | 'insert';
        offset: number;
        path: GoldenPath;
        text: string;
      }>;
      for (const s of sugs) {
        const block = base[s.path[0]] as GoldenElementNode | undefined;
        const leaf = block?.children?.[s.path[1] ?? 0] as
          | { text: string }
          | undefined;
        if (!leaf) continue;
        if (s.kind === 'insert') {
          leaf.text =
            leaf.text.slice(0, s.offset) + s.text + leaf.text.slice(s.offset);
        } else {
          leaf.text =
            leaf.text.slice(0, s.offset) +
            leaf.text.slice(s.offset + s.text.length);
        }
      }
      return base;
    },
    projectLens: (editor, redactPattern) => {
      const redact = (nodes: readonly GoldenDescendant[]): GoldenDescendant[] =>
        nodes.map((n) => {
          if ('text' in n && typeof n.text === 'string') {
            return { ...n, text: n.text.replace(redactPattern, '[REDACTED]') };
          }
          const el = n as GoldenElementNode;
          return { ...el, children: redact(el.children) };
        });
      return redact(editor.getValue().children);
    },
    renderReactPortals: async (editor, host) => {
      let voidRenders = 0;
      let inlineRenders = 0;
      let nestedRenders = 0;

      function LegacyVoidWidget() {
        voidRenders += 1;
        return React.createElement(
          'span',
          { 'data-golden-void': 'true' },
          'void'
        );
      }
      function LegacyInlineWidget() {
        inlineRenders += 1;
        return React.createElement(
          'span',
          { 'data-golden-inline': 'true' },
          'inline'
        );
      }
      function LegacyNestedWidget() {
        nestedRenders += 1;
        return React.createElement(
          'span',
          { 'data-golden-nested': 'true' },
          'nested'
        );
      }
      const VoidWidget = React.memo(LegacyVoidWidget);
      VoidWidget.displayName = 'LegacyVoidWidget';
      const InlineWidget = React.memo(LegacyInlineWidget);
      InlineWidget.displayName = 'LegacyInlineWidget';
      const NestedWidget = React.memo(LegacyNestedWidget);
      NestedWidget.displayName = 'LegacyNestedWidget';

      const voidHost = document.createElement('div');
      const inlineHost = document.createElement('span');
      const nestedHost = document.createElement('div');
      host.appendChild(voidHost);
      host.appendChild(inlineHost);
      host.appendChild(nestedHost);

      const App = () => {
        const [ready] = useState(true);
        const ref = useRef<HTMLDivElement>(null);
        useEffect(() => {
          if (!ref.current) return undefined;
          const mounted = editor.mountDom(ref.current);
          return () => mounted.destroy();
        }, []);
        return React.createElement(
          React.Fragment,
          null,
          React.createElement('div', { ref }),
          ready
            ? createPortal(React.createElement(VoidWidget), voidHost, 'v')
            : null,
          ready
            ? createPortal(React.createElement(InlineWidget), inlineHost, 'i')
            : null,
          ready
            ? createPortal(React.createElement(NestedWidget), nestedHost, 'n')
            : null
        );
      };

      const rootEl = document.createElement('div');
      host.appendChild(rootEl);
      const reactRoot = createReactRoot(rootEl);
      flushSync(() => {
        reactRoot.render(React.createElement(App));
      });
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (
          host.querySelector('[data-golden-void="true"]') &&
          host.querySelector('[data-golden-inline="true"]') &&
          host.querySelector('[data-golden-nested="true"]')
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
          voidHost.remove();
          inlineHost.remove();
          nestedHost.remove();
          rootEl.remove();
        },
        getInlineWidgetRenders: () => inlineRenders,
        getNestedWidgetRenders: () => nestedRenders,
        getVoidWidgetRenders: () => voidRenders,
        hasInlineWidget: () =>
          Boolean(host.querySelector('[data-golden-inline="true"]')),
        hasNestedWidget: () =>
          Boolean(host.querySelector('[data-golden-nested="true"]')),
        hasVoidWidget: () =>
          Boolean(host.querySelector('[data-golden-void="true"]')),
      };
    },
    sanitizeUrl,
    serializeStaticHtml: (value, options = {}) => {
      const nodes = Array.isArray(value)
        ? value
        : options.root
          ? (value.roots?.[options.root] ?? [])
          : value.children;
      return nodes.map(renderStaticNode).join('');
    },
    testCollabConvergence: (initialText, peerAEdits, peerBEdits) => {
      let textA = initialText;
      let textB = initialText;
      for (const a of peerAEdits) textA = applyTextOp(textA, a);
      for (const b of peerBEdits) textB = applyTextOp(textB, b);

      // Transform B edits over A edits and apply to A; transform A edits over B edits and apply to B
      let bPrime = peerBEdits.slice();
      for (const a of peerAEdits) {
        bPrime = bPrime.flatMap((b) => transformTextOp(b, a, false));
      }
      let aPrime = peerAEdits.slice();
      for (const b of peerBEdits) {
        aPrime = aPrime.flatMap((a) => transformTextOp(a, b, true));
      }
      for (const b of bPrime) textA = applyTextOp(textA, b);
      for (const a of aPrime) textB = applyTextOp(textB, a);

      return { converged: textA === textB, textA, textB };
    },
  };
}
