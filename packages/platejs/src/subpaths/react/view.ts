import {
  AuthoredPolicyPort,
  type Command,
  createView as createCoreView,
  type Editor,
  type EditorView,
  isTextNode,
  nodeGet,
  nodesBlock,
  nodesEntries,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Point,
  pointsAfter,
  pointsBefore,
  pointsEnd,
  pointsStart,
  selectionGet,
  type Transaction,
  valueGet,
} from '../../core';
import { comparePoints } from '../../core/clone';
import { runCommandWithBase } from '../../core/command';
import { BUILTIN_CMD } from '../../core/plugin-core';
import { isObj, isString } from '../../core/plugin-utils';
import { words } from '../../core/render-values';
import { trySelectionRoot } from '../../core/selection-root';
import { isPointLike, isRangeLike } from '../../core/tx-delete';
import type { EditorViewOptions } from './types';

let proposeOnlySugSeq = 1;

function nextProposeSuggestionId(editor: Editor, authorId: string): string {
  const existing = valueGet(editor).records?.suggestions;
  const nextSeq = () => {
    const seq = proposeOnlySugSeq;
    proposeOnlySugSeq += 1;
    return seq;
  };
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = `sug_${authorId}_${nextSeq()}`;
    if (!existing || !Object.hasOwn(existing, candidate)) return candidate;
  }
  return `sug_${authorId}_${Date.now().toString(36)}_${nextSeq()}`;
}

const clampOff = (offset: number, len: number) =>
  Math.max(0, Math.min(offset, len));

function resolveProposeTextPoint(
  editor: Editor,
  root?: string
): { readonly offset: number; readonly path: Path } | null {
  const sel = selectionGet(editor);
  if (sel?.kind === 'text') {
    const node = nodeGet(editor, sel.focus.path, root ?? sel.root);
    if (node && isTextNode(node)) {
      return {
        offset: clampOff(sel.focus.offset, node.text.length),
        path: sel.focus.path,
      };
    }
  }
  const fallbackNode = nodeGet(editor, [0, 0], root);
  return fallbackNode && isTextNode(fallbackNode)
    ? { offset: fallbackNode.text.length, path: [0, 0] }
    : null;
}

const BLOCKED_PROPOSE_CMDS =
  /*#__PURE__*/
  words('addMark deleteSlice insertBreak removeMark replaceSlice toggleMark');

const isNonTextSel = (v: unknown): boolean =>
  isObj(v) && 'kind' in v && v.kind !== 'text';
const orderPts = (a: Point, b: Point): readonly [Point, Point] =>
  comparePoints(a, b) <= 0 ? [a, b] : [b, a];
const PROPOSE_UNITS =
  /*#__PURE__*/
  words('block character line word');

/** Creates a zero-Proxy React-aware scoped, lensed, or propose-only view over `editor`. */
export function createView(
  editor: Editor,
  options?: EditorViewOptions
): EditorView {
  const opts = options ?? {};
  const baseView = createCoreView(editor, opts as any);
  const authoredOpts = opts.authored as
    | {
        readonly authorId?: string;
        readonly mode?: string;
        readonly proposeOnly?: boolean;
      }
    | undefined;
  const isProposeOnly = Boolean(
    opts.proposeOnly ||
    authoredOpts?.proposeOnly ||
    authoredOpts?.mode === 'propose-only'
  );
  if (!isProposeOnly) return baseView;

  const hasAuthoredPort = (): boolean =>
    typeof (
      editor.getPort(AuthoredPolicyPort) as
        | { readonly setMode?: unknown }
        | undefined
    )?.setMode === 'function';

  const scopedUserId = [
    opts.authorId,
    authoredOpts?.authorId,
    isObj(opts.author) ? opts.author.id : undefined,
    opts.author,
  ].find((v): v is string => isString(v));
  const scopedRoot =
    isString(opts.root) && opts.root.length > 0 && opts.root !== 'main'
      ? opts.root
      : undefined;
  const authorId = scopedUserId || editor.userId || 'anon';

  const wrapProposeTx = (rawTx: Transaction): Transaction => {
    const emitSuggestion = (
      kind: 'delete' | 'insert',
      path: Path,
      offset: number,
      text: string,
      targetRoot?: string
    ) => {
      const id = nextProposeSuggestionId(editor, authorId);
      rawTx.setRecord('suggestions', id, {
        authorId,
        createdAt: Date.now(),
        id,
        kind,
        offset,
        path: path.slice(),
        ...(targetRoot !== undefined && { root: targetRoot }),
        text,
      });
    };
    const readValidTextLeaf = (path: Path, root?: string) => {
      const node = nodeGet(editor, path, root);
      if (!node || !isTextNode(node)) return null;
      for (let len = 1; len < path.length; len += 1) {
        const anc = nodeGet(editor, path.slice(0, len), root);
        if (anc && !isTextNode(anc) && editor.state.schema.isVoid(anc.type)) {
          return null;
        }
      }
      return node;
    };

    const proposeInsert = (
      path: Path,
      offset: number,
      text: string,
      root?: string
    ): boolean => {
      if (!text) return false;
      const targetRoot = root ?? scopedRoot;
      const node = readValidTextLeaf(path, targetRoot);
      if (!node) return false;
      emitSuggestion(
        'insert',
        path,
        clampOff(offset, node.text.length),
        text,
        targetRoot
      );
      return true;
    };
    const proposeDelete = (
      path: Path,
      offset: number,
      length: number,
      root?: string
    ): boolean => {
      if (length <= 0) return false;
      const targetRoot = root ?? scopedRoot;
      const node = readValidTextLeaf(path, targetRoot);
      if (!node) return false;
      const start = clampOff(offset, node.text.length);
      const deleted = node.text.slice(start, start + length);
      if (!deleted) return false;
      emitSuggestion('delete', path, start, deleted, targetRoot);
      return true;
    };
    const proposeDeleteRange = (
      start: Point,
      end: Point,
      root?: string
    ): boolean => {
      if (pathEquals(start.path, end.path)) {
        return proposeDelete(
          start.path,
          start.offset,
          end.offset - start.offset,
          root
        );
      }
      const targetRoot = root ?? scopedRoot;
      let emitted = false;
      for (const [node, path] of nodesEntries(editor, {
        at: { anchor: start, focus: end },
        match: isTextNode,
        ...(targetRoot !== undefined && { root: targetRoot }),
      })) {
        if (!isTextNode(node)) continue;
        const from = pathEquals(path, start.path) ? start.offset : 0;
        const to = pathEquals(path, end.path) ? end.offset : node.text.length;
        if (to > from && proposeDelete(path, from, to - from, targetRoot)) {
          emitted = true;
        }
      }
      return emitted;
    };

    const resolveTarget = (
      atOpt: unknown,
      baseRoot: string | undefined,
      pathAtStart: boolean,
      allowFallbackPoint: boolean
    ): {
      readonly end?: Point;
      readonly point: { readonly offset: number; readonly path: Path };
      readonly root: string | undefined;
    } | null => {
      if (isNonTextSel(atOpt)) return null;
      const explicitRoot =
        isObj(atOpt) && isString(atOpt.root) ? atOpt.root : undefined;
      if (isRangeLike(atOpt)) {
        const effRoot =
          explicitRoot ?? trySelectionRoot(atOpt) ?? baseRoot ?? scopedRoot;
        const [start, end] = orderPts(atOpt.anchor, atOpt.focus);
        return {
          ...(comparePoints(start, end) !== 0 && { end }),
          point: start,
          root: effRoot,
        };
      }
      const effRoot = explicitRoot ?? baseRoot;
      const targetRoot = effRoot ?? scopedRoot;
      if (Array.isArray(atOpt)) {
        const pt = (pathAtStart ? pointsStart : pointsEnd)(
          editor,
          atOpt as Path,
          targetRoot
        );
        return pt ? { point: pt, root: effRoot } : null;
      }
      if (isPointLike(atOpt)) {
        return {
          point: { offset: atOpt.offset, path: atOpt.path },
          root: effRoot,
        };
      }
      if (atOpt !== undefined) return null;
      const sel = selectionGet(editor);
      if (sel && sel.kind !== 'text') return null;
      if (sel?.kind === 'text') {
        const r =
          explicitRoot ??
          (allowFallbackPoint ? baseRoot : undefined) ??
          sel.root ??
          targetRoot;
        if (comparePoints(sel.anchor, sel.focus) !== 0) {
          const [start, end] = orderPts(sel.anchor, sel.focus);
          return { end, point: start, root: r };
        }
        return {
          point: allowFallbackPoint
            ? (resolveProposeTextPoint(editor, targetRoot) ?? sel.focus)
            : sel.focus,
          root: allowFallbackPoint ? effRoot : (sel.root ?? targetRoot),
        };
      }
      if (!allowFallbackPoint) return null;
      const pt = resolveProposeTextPoint(editor, targetRoot);
      return pt ? { point: pt, root: effRoot } : null;
    };

    const proposeDirectionalDelete = (
      delOpts?: Record<string, unknown>,
      forward = false
    ): boolean => {
      const targetRoot =
        (isString(delOpts?.root) ? delOpts.root : undefined) ?? scopedRoot;
      const resolved = resolveTarget(delOpts?.at, targetRoot, forward, false);
      if (!resolved) return false;
      const { end, point: pt, root: effRoot } = resolved;
      if (end) return proposeDeleteRange(pt, end, effRoot);
      if (!readValidTextLeaf(pt.path, effRoot)) return false;
      const unit = (
        isString(delOpts?.unit) && PROPOSE_UNITS.has(delOpts.unit)
          ? delOpts.unit
          : 'character'
      ) as 'block' | 'character' | 'line' | 'word';
      const rawNum =
        typeof delOpts?.distance === 'number'
          ? delOpts.distance
          : typeof delOpts?.length === 'number'
            ? delOpts.length
            : 1;
      const distance =
        Number.isFinite(rawNum) && rawNum >= 1 ? Math.floor(rawNum) : 1;
      const rootOpt = effRoot !== undefined ? { root: effRoot } : undefined;
      const blockPath =
        nodesBlock(editor, { at: pt.path, ...rootOpt })?.[1] ??
        pt.path.slice(0, 1);
      const rawStepped = (forward ? pointsAfter : pointsBefore)(editor, pt, {
        distance,
        ...rootOpt,
        unit,
      });
      const stepped =
        rawStepped && pathIsAncestor(blockPath, rawStepped.path)
          ? rawStepped
          : (forward ? pointsEnd : pointsStart)(editor, blockPath, effRoot);
      if (!stepped || comparePoints(pt, stepped) === 0) return false;
      return proposeDeleteRange(...orderPts(pt, stepped), effRoot);
    };

    const proposeInsertText = (
      text: string,
      atOpt?: unknown,
      root?: string
    ): boolean => {
      const resolved = resolveTarget(atOpt, root, false, true);
      if (!resolved) return false;
      const { end, point, root: r } = resolved;
      if (end) {
        if (
          !readValidTextLeaf(point.path, r) ||
          !readValidTextLeaf(end.path, r)
        ) {
          return false;
        }
        proposeDeleteRange(point, end, r);
      }
      return proposeInsert(point.path, point.offset, text, r);
    };

    const proposeHandlers: Readonly<Record<string, (v: any) => boolean>> = {
      delete: (r) =>
        r &&
        Array.isArray(r.at) &&
        (r.offset !== undefined || r.length !== undefined)
          ? proposeDelete(r.at as Path, r.offset ?? 0, r.length ?? 1, r.root)
          : proposeDirectionalDelete(
              r,
              r?.direction === 'forward' || r?.reverse === false
            ),
      insertData: (r) => {
        const txt = r?.getData?.('text/plain') ?? r?.text ?? '';
        return (
          isString(txt) &&
          txt.length > 0 &&
          proposeInsertText(txt, undefined, r?.root)
        );
      },
      insertText: (r) =>
        Boolean(
          r && isString(r.text) && proposeInsertText(r.text, r.at, r.root)
        ),
    };

    const wrappedTx: Transaction = Object.create(rawTx);
    Object.defineProperty(wrappedTx, 'run', {
      configurable: true,
      value: <In, Out>(cmd: Command<In, Out>, input?: In): Out => {
        const builtinName = (
          cmd as unknown as Record<symbol, string | undefined>
        )[BUILTIN_CMD];
        if (builtinName && BLOCKED_PROPOSE_CMDS.has(builtinName)) {
          return false as Out;
        }
        if (builtinName && Object.hasOwn(proposeHandlers, builtinName)) {
          return runCommandWithBase(
            wrappedTx,
            cmd,
            input as In,
            editor.state.plugins.commandOverrides,
            (_t, resolved) => proposeHandlers[builtinName](resolved) as Out
          );
        }
        return (rawTx.run as (c: Command<In, Out>, i?: In) => Out)(cmd, input);
      },
    });
    return wrappedTx;
  };

  const wrappedView: EditorView = Object.create(baseView);
  Object.defineProperties(wrappedView, {
    tx: {
      configurable: true,
      value: ((fn, meta) =>
        hasAuthoredPort()
          ? baseView.tx(fn, meta)
          : baseView.tx(
              (rawTx) => fn(wrapProposeTx(rawTx)),
              meta
            )) as Editor['tx'],
    },
    update: {
      configurable: true,
      value: ((fnOrMeta: any, maybeFnOrMeta?: any) => {
        if (hasAuthoredPort()) return baseView.update(fnOrMeta, maybeFnOrMeta);
        const wrap =
          (fn: (tx: Transaction, ctx: any) => any) =>
          (t: Transaction, c: any) =>
            fn(wrapProposeTx(t), c);
        if (typeof fnOrMeta === 'function') {
          return baseView.update(wrap(fnOrMeta), maybeFnOrMeta);
        }
        if (typeof maybeFnOrMeta === 'function') {
          return baseView.update(fnOrMeta, wrap(maybeFnOrMeta));
        }
        return baseView.update(fnOrMeta, maybeFnOrMeta);
      }) as Editor['update'],
    },
  });
  return wrappedView;
}
