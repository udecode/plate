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
} from '../core';
import { comparePoints } from '../core/clone';
import { runCommandWithBase } from '../core/command';
import { BUILTIN_CMD } from '../core/plugin-core';
import { isObj, isString } from '../core/plugin-utils';
import { words } from '../core/render-values';
import { trySelectionRoot } from '../core/selection-root';
import { isPointLike, isRangeLike } from '../core/tx-delete';
import { anchorTrackingHooks, unwrapModelEditor } from './dom-state';
import type { EditorViewOptions } from './types';

const attachAnchorTracking = <T extends EditorView>(
  editor: Editor,
  view: T
): T => {
  anchorTrackingHooks.get(unwrapModelEditor(editor))?.(view);
  return view;
};

let sugSeq = 1;
const clampOff = (offset: number, len: number) =>
  Math.max(0, Math.min(offset, len));
const orderPts = (a: Point, b: Point): readonly [Point, Point] =>
  comparePoints(a, b) <= 0 ? [a, b] : [b, a];
const BLOCKED_PROPOSE_CMDS =
  /*#__PURE__*/
  words('addMark deleteSlice insertBreak removeMark replaceSlice toggleMark');
const PROPOSE_UNITS =
  /*#__PURE__*/
  words('block character line word');

function nextSugId(editor: Editor, authorId: string): string {
  const existing = valueGet(editor).records?.suggestions;
  for (let i = 0; i < 32; i += 1) {
    const id = `sug_${authorId}_${(sugSeq += 1)}`;
    if (!existing || !Object.hasOwn(existing, id)) return id;
  }
  return `sug_${authorId}_${Date.now().toString(36)}_${(sugSeq += 1)}`;
}

function resolveProposePoint(editor: Editor, root?: string) {
  const sel = selectionGet(editor);
  if (sel?.kind === 'text') {
    const n = nodeGet(editor, sel.focus.path, root ?? sel.root);
    if (n && isTextNode(n)) {
      return {
        offset: clampOff(sel.focus.offset, n.text.length),
        path: sel.focus.path,
      };
    }
  }
  const fb = nodeGet(editor, [0, 0], root);
  return fb && isTextNode(fb) ? { offset: fb.text.length, path: [0, 0] } : null;
}

/** Creates a scoped editor view with optional propose-only interception. */
export function createView(
  editor: Editor,
  options?: EditorViewOptions
): EditorView {
  const opts = options ?? {};
  const baseView = createCoreView(editor, opts as any);
  const authored = opts.authored as
    | {
        readonly authorId?: string;
        readonly mode?: string;
        readonly proposeOnly?: boolean;
      }
    | undefined;
  if (
    !(
      opts.proposeOnly ||
      authored?.proposeOnly ||
      authored?.mode === 'propose-only'
    )
  ) {
    return attachAnchorTracking(editor, baseView);
  }

  const hasAuthoredPort = () =>
    typeof (
      editor.getPort(AuthoredPolicyPort) as { setMode?: unknown } | undefined
    )?.setMode === 'function';
  const authorId =
    [
      opts.authorId,
      authored?.authorId,
      isObj(opts.author) ? opts.author.id : undefined,
      opts.author,
    ].find((v): v is string => isString(v)) ||
    editor.userId ||
    'anon';
  const scopedRoot =
    isString(opts.root) && opts.root && opts.root !== 'main'
      ? opts.root
      : undefined;

  const wrapTx = (rawTx: Transaction): Transaction => {
    const readLeaf = (path: Path, root?: string) => {
      const n = nodeGet(editor, path, root);
      if (!n || !isTextNode(n)) return null;
      for (let len = 1; len < path.length; len += 1) {
        const a = nodeGet(editor, path.slice(0, len), root);
        if (a && !isTextNode(a) && editor.state.schema.isVoid(a.type)) {
          return null;
        }
      }
      return n;
    };
    const emit = (
      kind: 'delete' | 'insert',
      path: Path,
      offset: number,
      text: string,
      root?: string
    ) => {
      const id = nextSugId(editor, authorId);
      rawTx.setRecord('suggestions', id, {
        authorId,
        createdAt: Date.now(),
        id,
        kind,
        offset,
        path: path.slice(),
        ...(root !== undefined && { root }),
        text,
      });
    };
    const proposeInsert = (
      path: Path,
      offset: number,
      text: string,
      root?: string
    ) => {
      const r = root ?? scopedRoot;
      const n = text ? readLeaf(path, r) : null;
      if (!n) return false;
      emit('insert', path, clampOff(offset, n.text.length), text, r);
      return true;
    };
    const proposeDelete = (
      path: Path,
      offset: number,
      length: number,
      root?: string
    ) => {
      const r = root ?? scopedRoot;
      const n = length > 0 ? readLeaf(path, r) : null;
      if (!n) return false;
      const start = clampOff(offset, n.text.length);
      const del = n.text.slice(start, start + length);
      if (!del) return false;
      emit('delete', path, start, del, r);
      return true;
    };
    const proposeDeleteRange = (start: Point, end: Point, root?: string) => {
      if (pathEquals(start.path, end.path)) {
        return proposeDelete(
          start.path,
          start.offset,
          end.offset - start.offset,
          root
        );
      }
      const r = root ?? scopedRoot;
      let ok = false;
      for (const [n, p] of nodesEntries(editor, {
        at: { anchor: start, focus: end },
        match: isTextNode,
        ...(r !== undefined && { root: r }),
      })) {
        if (!isTextNode(n)) continue;
        const from = pathEquals(p, start.path) ? start.offset : 0;
        const to = pathEquals(p, end.path) ? end.offset : n.text.length;
        if (to > from && proposeDelete(p, from, to - from, r)) ok = true;
      }
      return ok;
    };
    const resolveTarget = (
      atOpt: unknown,
      baseRoot: string | undefined,
      atStart: boolean,
      allowFb: boolean
    ): {
      readonly end?: Point;
      readonly point: Point;
      readonly root: string | undefined;
    } | null => {
      if (isObj(atOpt) && 'kind' in atOpt && atOpt.kind !== 'text') return null;
      const exRoot =
        isObj(atOpt) && isString(atOpt.root) ? atOpt.root : undefined;
      if (isRangeLike(atOpt)) {
        const [start, end] = orderPts(atOpt.anchor, atOpt.focus);
        return {
          ...(comparePoints(start, end) !== 0 && { end }),
          point: start,
          root: exRoot ?? trySelectionRoot(atOpt) ?? baseRoot ?? scopedRoot,
        };
      }
      const effRoot = exRoot ?? baseRoot;
      const r = effRoot ?? scopedRoot;
      if (Array.isArray(atOpt)) {
        const pt = (atStart ? pointsStart : pointsEnd)(
          editor,
          atOpt as Path,
          r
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
        const sr = exRoot ?? (allowFb ? baseRoot : undefined) ?? sel.root ?? r;
        if (comparePoints(sel.anchor, sel.focus) !== 0) {
          const [start, end] = orderPts(sel.anchor, sel.focus);
          return { end, point: start, root: sr };
        }
        return {
          point: allowFb
            ? (resolveProposePoint(editor, r) ?? sel.focus)
            : sel.focus,
          root: allowFb ? effRoot : (sel.root ?? r),
        };
      }
      const pt = allowFb ? resolveProposePoint(editor, r) : null;
      return pt ? { point: pt, root: effRoot } : null;
    };

    const proposeInsertText = (
      text: string,
      atOpt?: unknown,
      root?: string
    ) => {
      const res = resolveTarget(atOpt, root, false, true);
      if (!res) return false;
      if (res.end) {
        if (
          !readLeaf(res.point.path, res.root) ||
          !readLeaf(res.end.path, res.root)
        ) {
          return false;
        }
        proposeDeleteRange(res.point, res.end, res.root);
      }
      return proposeInsert(res.point.path, res.point.offset, text, res.root);
    };

    const handlers: Readonly<Record<string, (v: any) => boolean>> = {
      delete: (r) => {
        if (
          r &&
          Array.isArray(r.at) &&
          (r.offset !== undefined || r.length !== undefined)
        ) {
          return proposeDelete(
            r.at as Path,
            r.offset ?? 0,
            r.length ?? 1,
            r.root
          );
        }
        const fwd = r?.direction === 'forward' || r?.reverse === false;
        const targetRoot =
          (isString(r?.root) ? r.root : undefined) ?? scopedRoot;
        const res = resolveTarget(r?.at, targetRoot, fwd, false);
        if (!res) return false;
        if (res.end) return proposeDeleteRange(res.point, res.end, res.root);
        if (!readLeaf(res.point.path, res.root)) return false;
        const unit = (
          isString(r?.unit) && PROPOSE_UNITS.has(r.unit) ? r.unit : 'character'
        ) as 'block' | 'character' | 'line' | 'word';
        const rawN =
          typeof r?.distance === 'number'
            ? r.distance
            : typeof r?.length === 'number'
              ? r.length
              : 1;
        const distance =
          Number.isFinite(rawN) && rawN >= 1 ? Math.floor(rawN) : 1;
        const ro = res.root !== undefined ? { root: res.root } : undefined;
        const bp =
          nodesBlock(editor, { at: res.point.path, ...ro })?.[1] ??
          res.point.path.slice(0, 1);
        const step = (fwd ? pointsAfter : pointsBefore)(editor, res.point, {
          distance,
          ...ro,
          unit,
        });
        const end =
          step && pathIsAncestor(bp, step.path)
            ? step
            : (fwd ? pointsEnd : pointsStart)(editor, bp, res.root);
        return Boolean(
          end &&
          comparePoints(res.point, end) !== 0 &&
          proposeDeleteRange(...orderPts(res.point, end), res.root)
        );
      },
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
        const name = (cmd as unknown as Record<symbol, string | undefined>)[
          BUILTIN_CMD
        ];
        if (name && BLOCKED_PROPOSE_CMDS.has(name)) return false as Out;
        if (name && Object.hasOwn(handlers, name)) {
          return runCommandWithBase(
            wrappedTx,
            cmd,
            input as In,
            editor.state.plugins.commandOverrides,
            (_t, resolved) => handlers[name](resolved) as Out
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
          : baseView.tx((rawTx) => fn(wrapTx(rawTx)), meta)) as Editor['tx'],
    },
    update: {
      configurable: true,
      value: ((a: any, b?: any) => {
        if (hasAuthoredPort()) return baseView.update(a, b);
        const wrap =
          (fn: (tx: Transaction, ctx: any) => any) =>
          (t: Transaction, c: any) =>
            fn(wrapTx(t), c);
        if (typeof a === 'function') return baseView.update(wrap(a), b);
        if (typeof b === 'function') return baseView.update(a, wrap(b));
        return baseView.update(a, b);
      }) as Editor['update'],
    },
  });
  return attachAnchorTracking(editor, wrappedView);
}
