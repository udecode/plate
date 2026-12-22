import {
  type Command,
  type Editor as CoreEditor,
  type Path,
  isTextNode,
  AuthoredPolicyPort,
  type DocumentValue,
  type Selection,
  type Point,
} from '../../../core';
import { comparePoints, pathEquals, pathIsAncestor } from '../../../core/clone';
import { runCommandWithBase } from '../../../core/command';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { BUILTIN_CMD } from '../../../core/extension-core';
import {
  createCoreEditorView,
  getEditorViewAuthored,
  aliasEditorViewAuthored,
} from '../../../core/scope';
import { attachTxScope, getTxScope } from '../../../core/scope-coords';
import { trySelectionRoot } from '../../../core/selection-root';
import { withViewCaretActor, aliasViewCaret } from '../../../core/view-carets';
import { installAnchorCommitTracking } from '../../anchors/react/tracking';
import type { Editor, EditorViewOptions } from '../../react/types';

let proposeOnlySugSeq = 1;

function nextProposeSuggestionId(editor: CoreEditor, authorId: string): string {
  const existing = editor.read.value().records?.suggestions;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = `sug_${authorId}_${proposeOnlySugSeq}`;
    proposeOnlySugSeq += 1;
    if (!existing || !Object.hasOwn(existing, candidate)) {
      return candidate;
    }
  }
  const fallbackSeq = proposeOnlySugSeq;
  proposeOnlySugSeq += 1;
  return `sug_${authorId}_${Date.now().toString(36)}_${fallbackSeq}`;
}

function resolveProposeTextPoint(
  editor: CoreEditor,
  explicitPath?: Path,
  explicitOffset?: number,
  root?: string
): { readonly offset: number; readonly path: Path } | null {
  if (Array.isArray(explicitPath)) {
    const node = editor.read.node(explicitPath, root);
    if (node && isTextNode(node)) {
      const clamped = Math.max(
        0,
        Math.min(explicitOffset ?? node.text.length, node.text.length)
      );
      return { offset: clamped, path: explicitPath };
    }
  }
  const sel = editor.read.selection();
  if (sel?.kind === 'text') {
    const node = editor.read.node(sel.focus.path, root ?? sel.root);
    if (node && isTextNode(node)) {
      const clamped = Math.max(0, Math.min(sel.focus.offset, node.text.length));
      return { offset: clamped, path: sel.focus.path };
    }
  }
  const fallbackPath: Path = [0, 0];
  const fallbackNode = editor.read.node(fallbackPath, root);
  if (fallbackNode && isTextNode(fallbackNode)) {
    return {
      offset: explicitOffset ?? fallbackNode.text.length,
      path: fallbackPath,
    };
  }
  return null;
}

/** Creates a React-aware scoped or lensed view wrapper over an existing editor. */
export function createEditorView(
  editor: Editor,
  options?: EditorViewOptions
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: EditorViewOptions;
} {
  const opts: EditorViewOptions = options ?? {};
  const authoredOpts = opts.authored as
    | {
        readonly authorId?: string;
        readonly mode?: string;
        readonly preview?: string;
        readonly proposeOnly?: boolean;
      }
    | undefined;
  const rawProjection =
    (typeof opts.projection === 'string' ? opts.projection : undefined) ??
    (typeof authoredOpts?.preview === 'string'
      ? authoredOpts.preview
      : undefined);
  const projectionMode =
    rawProjection === 'accepted' || rawProjection === 'proposed'
      ? rawProjection
      : undefined;
  const scopedUserId =
    typeof opts.authorId === 'string'
      ? opts.authorId
      : typeof authoredOpts?.authorId === 'string'
        ? authoredOpts.authorId
        : opts.author &&
            typeof opts.author === 'object' &&
            typeof (opts.author as { readonly id?: unknown }).id === 'string'
          ? (opts.author as { readonly id: string }).id
          : typeof opts.author === 'string'
            ? opts.author
            : undefined;
  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | {
        readonly getMode: () => 'editing' | 'suggesting';
        readonly project?: (
          value: DocumentValue,
          mode: 'accepted' | 'proposed'
        ) => DocumentValue;
        readonly setMode?: (mode: 'editing' | 'suggesting') => void;
      }
    | undefined;
  const rawLens = opts.lens;
  const scopedLens =
    rawLens &&
    rawLens !== 'allow-all' &&
    typeof rawLens === 'object' &&
    typeof (rawLens as { readonly projectValue?: unknown }).projectValue ===
      'function'
      ? (rawLens as any)
      : undefined;

  const baseView = installAnchorCommitTracking(
    createCoreEditorView(editor, {
      ...(scopedLens ? { lens: scopedLens } : {}),
      ...(projectionMode
        ? {
            ...(authoredPort?.project
              ? { projectAuthored: authoredPort.project }
              : {}),
            projectionMode,
          }
        : {}),
      rawOptions: opts,
      ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
      ...(typeof opts.root === 'string' ? { root: opts.root } : {}),
      ...(scopedUserId !== undefined ? { userId: scopedUserId } : {}),
    }) as Editor & {
      readonly destroy: () => void;
      readonly editor: Editor;
      readonly options: EditorViewOptions;
    },
    editor
  );

  const isProposeOnly = Boolean(
    opts.proposeOnly ||
    authoredOpts?.proposeOnly ||
    authoredOpts?.mode === 'propose-only'
  );
  if (!isProposeOnly) {
    if (opts.readOnly === true || projectionMode !== undefined) {
      let projectedViewSelection: Selection | null = null;
      let settingProjectedSelection = false;
      const unsubProjectedReset =
        projectionMode !== undefined
          ? editor.subscribeCommit((commit) => {
              if (
                !settingProjectedSelection &&
                (commit.docChanged ||
                  commit.selectionChanged ||
                  commit.sessionSwapped)
              ) {
                projectedViewSelection = null;
              }
            })
          : null;

      const getActiveProjectionMode = ():
        | 'accepted'
        | 'proposed'
        | undefined => {
        const active = getEditorViewAuthored(baseView);
        if (active !== undefined) return active.preview;
        return projectionMode;
      };

      const commitSelectionOnly = (
        nextSel: Selection | null,
        meta?: Parameters<Editor['tx']>[1]
      ) => {
        if (getActiveProjectionMode() !== undefined) {
          projectedViewSelection = nextSel;
        }
        settingProjectedSelection = true;
        try {
          return withViewCaretActor(baseView, () =>
            editor.tx(
              (tx) => {
                tx.setSelection(nextSel);
              },
              { ...meta, save: false }
            )
          );
        } finally {
          settingProjectedSelection = false;
        }
      };

      const runSelectionOnlyTx: Editor['tx'] = (fn, meta) => {
        if (
          !baseView.read.readOnly() &&
          getActiveProjectionMode() === undefined
        ) {
          return baseView.tx(fn, meta);
        }
        let attemptedWrite = false;
        let hasSelection = false;
        let nextSel: Selection | null = null;
        const markWrite = () => {
          attemptedWrite = true;
        };
        const recordSel = (sel: Selection | null) => {
          hasSelection = true;
          nextSel = sel;
        };
        const writeBag = new Proxy({}, { get: () => markWrite });
        const collapseSel = (at: Point, root?: string) =>
          recordSel({
            anchor: at,
            focus: at,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          });
        const selBag = Object.assign(
          () => (hasSelection ? nextSel : baseView.read.selection()),
          {
            clear: () => recordSel(null),
            collapse: collapseSel,
            select: recordSel,
            set: recordSel,
          }
        );
        const probeTarget: Record<PropertyKey, unknown> = {
          children: (r?: string) => baseView.read.children(r),
          getValue: () => baseView.read.value(),
          pushStep: (step: {
            readonly kind?: string;
            readonly next?: Selection | null;
          }) => {
            if (step?.kind === 'setSelection') recordSel(step.next ?? null);
            else attemptedWrite = true;
          },
          selection: selBag,
          setSelection: recordSel,
          steps: [],
        };
        const probeTx = new Proxy(probeTarget, {
          get: (t, p) =>
            p in t
              ? t[p]
              : p === 'break' ||
                  p === 'marks' ||
                  p === 'nodes' ||
                  p === 'slice' ||
                  p === 'text'
                ? writeBag
                : markWrite,
        });
        try {
          fn(probeTx as unknown as Parameters<Parameters<Editor['tx']>[0]>[0]);
        } catch {
          return null;
        }
        return !attemptedWrite && hasSelection
          ? commitSelectionOnly(nextSel, meta)
          : null;
      };

      const bindPlain = (target: object, prop: PropertyKey) => {
        const val = Reflect.get(target, prop, target);
        return typeof val === 'function' && Object.keys(val).length === 0
          ? val.bind(target)
          : val;
      };

      const wrappedRead =
        projectionMode !== undefined
          ? new Proxy(baseView.read, {
              get: (target, prop) =>
                prop === 'selection' && getActiveProjectionMode() !== undefined
                  ? () => projectedViewSelection ?? target.selection()
                  : bindPlain(target, prop),
            })
          : baseView.read;

      const wrappedUpdate = new Proxy(baseView.update, {
        get: (target, prop) =>
          prop === 'selection'
            ? new Proxy(target.selection, {
                get: (sTarget, sProp) => {
                  if (sProp === 'set' || sProp === 'select') {
                    return (sel: Selection | null) =>
                      commitSelectionOnly(sel, { origin: 'api:selection' }) !==
                      null;
                  }
                  if (sProp === 'clear') {
                    return () =>
                      commitSelectionOnly(null, { origin: 'api:selection' }) !==
                      null;
                  }
                  if (sProp === 'collapse') {
                    return (at: Point, root?: string) =>
                      commitSelectionOnly(
                        {
                          anchor: at,
                          focus: at,
                          kind: 'text',
                          ...(root !== undefined ? { root } : {}),
                        },
                        { origin: 'api:selection' }
                      ) !== null;
                  }
                  const val = Reflect.get(sTarget, sProp, sTarget);
                  return typeof val === 'function' ? val.bind(sTarget) : val;
                },
              })
            : bindPlain(target, prop),
      });

      const origDestroy = baseView.destroy;
      const proxy = new Proxy(baseView, {
        get: (target, prop) => {
          if (prop === 'tx') return runSelectionOnlyTx;
          if (prop === 'read') return wrappedRead;
          if (prop === 'update') return wrappedUpdate;
          if (prop === 'destroy') {
            return () => {
              unsubProjectedReset?.();
              origDestroy();
            };
          }
          return prop === 'can'
            ? Reflect.get(target, prop, target)
            : bindPlain(target, prop);
        },
      }) as Editor & {
        readonly destroy: () => void;
        readonly editor: Editor;
        readonly options: EditorViewOptions;
      };
      aliasEditorViewAuthored(proxy, baseView);
      aliasViewCaret(proxy, baseView);
      return proxy;
    }
    return baseView;
  }

  const scopedRoot =
    typeof opts.root === 'string' &&
    opts.root.length > 0 &&
    opts.root !== 'main'
      ? opts.root
      : undefined;
  const authorId = scopedUserId || editor.userId || 'anon';

  const runWithAuthoredSuggestMode = <T>(fn: () => T): T => {
    const port = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode: () => 'editing' | 'suggesting';
          readonly setMode?: (mode: 'editing' | 'suggesting') => void;
        }
      | undefined;
    if (port && typeof port.setMode === 'function') {
      const prevMode = port.getMode();
      if (prevMode !== 'suggesting') port.setMode('suggesting');
      try {
        return fn();
      } finally {
        if (prevMode !== 'suggesting') port.setMode(prevMode);
      }
    }
    return fn();
  };

  const hasAuthoredPort = (): boolean => {
    const port = editor.getPort(AuthoredPolicyPort) as
      | { readonly setMode?: unknown }
      | undefined;
    return Boolean(port && typeof port.setMode === 'function');
  };

  const wrapProposeTx = (
    rawTx: import('../../../core').Transaction
  ): import('../../../core').Transaction => {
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
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        text,
      });
    };
    const isValidProposeTextTarget = (path: Path, root?: string): boolean => {
      const node = editor.read.node(path, root);
      if (!node || !isTextNode(node)) return false;
      for (let len = 1; len < path.length; len += 1) {
        const anc = editor.read.node(path.slice(0, len), root);
        if (anc && !isTextNode(anc) && editor.read.schema.isVoid(anc.type)) {
          return false;
        }
      }
      return true;
    };
    const isNonTextSelectionObj = (v: unknown): boolean =>
      Boolean(
        v &&
        typeof v === 'object' &&
        'kind' in v &&
        (v as { readonly kind?: unknown }).kind !== 'text'
      );
    const proposeInsert = (
      path: Path,
      offset: number,
      text: string,
      root?: string
    ): boolean => {
      if (!text) return false;
      const targetRoot = root ?? scopedRoot;
      if (!isValidProposeTextTarget(path, targetRoot)) return false;
      const node = editor.read.node(path, targetRoot) as {
        readonly text: string;
      };
      emitSuggestion(
        'insert',
        path,
        Math.max(0, Math.min(offset, node.text.length)),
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
      if (!isValidProposeTextTarget(path, targetRoot)) return false;
      const node = editor.read.node(path, targetRoot) as {
        readonly text: string;
      };
      const start = Math.max(0, Math.min(offset, node.text.length));
      const deleted = node.text.slice(start, start + length);
      if (!deleted) return false;
      emitSuggestion('delete', path, start, deleted, targetRoot);
      return true;
    };

    const isRangeObj = (
      v: unknown
    ): v is {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    } =>
      Boolean(
        v &&
        typeof v === 'object' &&
        'anchor' in v &&
        'focus' in v &&
        (v as { readonly anchor?: unknown }).anchor &&
        (v as { readonly focus?: unknown }).focus
      );

    const isPointObj = (v: unknown): v is Point =>
      Boolean(
        v &&
        typeof v === 'object' &&
        Array.isArray((v as { readonly path?: unknown }).path) &&
        typeof (v as { readonly offset?: unknown }).offset === 'number'
      );

    const orderPts = (a: Point, b: Point): readonly [Point, Point] =>
      comparePoints(a, b) <= 0 ? [a, b] : [b, a];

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
      for (const [node, path] of editor.read.nodes({
        at: { anchor: start, focus: end },
        match: isTextNode,
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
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

    const proposeDirectionalDelete = (
      delOpts?: Record<string, unknown>,
      forward = false
    ): boolean => {
      const targetRoot =
        (typeof delOpts?.root === 'string' ? delOpts.root : undefined) ??
        scopedRoot;
      const atOpt = delOpts?.at;
      if (isNonTextSelectionObj(atOpt)) return false;
      let effRoot = targetRoot;
      let pt: { readonly offset: number; readonly path: Path } | null = null;
      if (isRangeObj(atOpt)) {
        effRoot =
          (typeof atOpt.root === 'string' ? atOpt.root : undefined) ??
          trySelectionRoot(atOpt) ??
          targetRoot;
        const [start, end] = orderPts(atOpt.anchor, atOpt.focus);
        if (comparePoints(start, end) !== 0) {
          return proposeDeleteRange(start, end, effRoot);
        }
        pt = start;
      } else if (Array.isArray(atOpt)) {
        pt = (forward ? editor.read.points.start : editor.read.points.end)(
          atOpt as Path,
          targetRoot
        );
      } else if (isPointObj(atOpt)) {
        effRoot = atOpt.root ?? targetRoot;
        pt = { offset: atOpt.offset, path: atOpt.path };
      } else if (atOpt === undefined) {
        const sel = editor.read.selection();
        if (sel?.kind !== 'text') return false;
        effRoot = sel.root ?? targetRoot;
        if (comparePoints(sel.anchor, sel.focus) !== 0) {
          const [start, end] = orderPts(sel.anchor, sel.focus);
          return proposeDeleteRange(start, end, effRoot);
        }
        pt = sel.focus;
      } else {
        return false;
      }
      if (!pt || !isValidProposeTextTarget(pt.path, effRoot)) return false;
      const rawUnit = delOpts?.unit;
      const unit: 'block' | 'character' | 'line' | 'word' =
        rawUnit === 'word' ||
        rawUnit === 'line' ||
        rawUnit === 'block' ||
        rawUnit === 'character'
          ? rawUnit
          : 'character';
      const rawDist = delOpts?.distance;
      const distance =
        typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist >= 1
          ? Math.floor(rawDist)
          : typeof delOpts?.length === 'number' &&
              Number.isFinite(delOpts.length) &&
              delOpts.length >= 1
            ? Math.floor(delOpts.length)
            : 1;
      const curBlock = editor.read.nodes.block({
        at: pt.path,
        ...(effRoot !== undefined ? { root: effRoot } : {}),
      });
      const blockPath = curBlock ? curBlock[1] : pt.path.slice(0, 1);
      const rawStepped = (
        forward ? editor.read.points.after : editor.read.points.before
      )(pt, {
        distance,
        ...(effRoot !== undefined ? { root: effRoot } : {}),
        unit,
      });
      const stepped =
        rawStepped && pathIsAncestor(blockPath, rawStepped.path)
          ? rawStepped
          : (forward ? editor.read.points.end : editor.read.points.start)(
              blockPath,
              effRoot
            );
      if (!stepped || comparePoints(pt, stepped) === 0) return false;
      const [start, end] = orderPts(pt, stepped);
      return proposeDeleteRange(start, end, effRoot);
    };

    const proposeInsertText = (
      pathOrText: Path | string,
      offsetOrOpts?: number | Record<string, unknown>,
      text?: string,
      root?: string
    ): boolean => {
      if (Array.isArray(pathOrText)) {
        return proposeInsert(
          pathOrText,
          typeof offsetOrOpts === 'number' ? offsetOrOpts : 0,
          text ?? '',
          root
        );
      }
      if (typeof pathOrText !== 'string') return false;
      const atOpt =
        offsetOrOpts && typeof offsetOrOpts === 'object' && 'at' in offsetOrOpts
          ? (offsetOrOpts as { readonly at?: unknown }).at
          : undefined;
      if (isNonTextSelectionObj(atOpt)) return false;
      const optRoot =
        offsetOrOpts &&
        typeof offsetOrOpts === 'object' &&
        typeof (offsetOrOpts as { readonly root?: unknown }).root === 'string'
          ? (offsetOrOpts as { readonly root: string }).root
          : undefined;
      const effectiveRoot =
        atOpt &&
        typeof atOpt === 'object' &&
        typeof (atOpt as { readonly root?: unknown }).root === 'string'
          ? (atOpt as { readonly root: string }).root
          : (optRoot ?? root);
      if (isRangeObj(atOpt)) {
        const r = effectiveRoot ?? trySelectionRoot(atOpt) ?? scopedRoot;
        const [start, end] = orderPts(atOpt.anchor, atOpt.focus);
        if (
          !isValidProposeTextTarget(start.path, r) ||
          !isValidProposeTextTarget(end.path, r)
        ) {
          return false;
        }
        if (comparePoints(start, end) !== 0) {
          proposeDeleteRange(start, end, r);
        }
        return proposeInsert(start.path, start.offset, pathOrText, r);
      }
      let pt: { readonly offset: number; readonly path: Path } | null = null;
      if (Array.isArray(atOpt)) {
        pt = editor.read.points.end(atOpt as Path, effectiveRoot ?? scopedRoot);
      } else if (isPointObj(atOpt)) {
        pt = { offset: atOpt.offset, path: atOpt.path };
      } else if (atOpt === undefined) {
        const sel = editor.read.selection();
        if (sel && sel.kind !== 'text') return false;
        if (
          sel?.kind === 'text' &&
          comparePoints(sel.anchor, sel.focus) !== 0
        ) {
          const r = effectiveRoot ?? sel.root ?? scopedRoot;
          const [start, end] = orderPts(sel.anchor, sel.focus);
          if (
            !isValidProposeTextTarget(start.path, r) ||
            !isValidProposeTextTarget(end.path, r)
          ) {
            return false;
          }
          proposeDeleteRange(start, end, r);
          return proposeInsert(start.path, start.offset, pathOrText, r);
        }
        pt = resolveProposeTextPoint(
          editor,
          undefined,
          undefined,
          effectiveRoot ?? scopedRoot
        );
      } else {
        return false;
      }
      return pt
        ? proposeInsert(pt.path, pt.offset, pathOrText, effectiveRoot)
        : false;
    };

    const wrappedText = {
      ...rawTx.text,
      delete: (
        pathOrOpts?: Path | Record<string, unknown>,
        offset?: number,
        length?: number,
        root?: string
      ) => {
        if (Array.isArray(pathOrOpts)) {
          proposeDelete(pathOrOpts, offset ?? 0, length ?? 1, root);
          return;
        }
        const delOpts =
          pathOrOpts && typeof pathOrOpts === 'object'
            ? (pathOrOpts as Record<string, unknown>)
            : undefined;
        proposeDirectionalDelete(
          root !== undefined ? { ...delOpts, root } : delOpts,
          delOpts?.direction === 'forward' || delOpts?.reverse === false
        );
      },
      deleteBackward: (delOpts?: Record<string, unknown>) =>
        proposeDirectionalDelete(delOpts, false),
      deleteForward: (delOpts?: Record<string, unknown>) =>
        proposeDirectionalDelete(delOpts, true),
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?: number | Record<string, unknown>,
        text?: string,
        root?: string
      ) => {
        proposeInsertText(pathOrText, offsetOrOpts, text, root);
      },
    };

    const BLOCKED_PROPOSE = new Set([
      'addMark',
      'deleteSlice',
      'insertBreak',
      'removeMark',
      'replaceSlice',
      'toggleMark',
    ]);
    const proposeHandlers: Readonly<Record<string, (v: any) => boolean>> = {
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
        return proposeDirectionalDelete(
          r,
          r?.direction === 'forward' || r?.reverse === false
        );
      },
      insertData: (r) => {
        const txt = r?.getData?.('text/plain') ?? r?.text ?? '';
        if (!txt) return false;
        return proposeInsertText(txt, undefined, undefined, r?.root);
      },
      insertText: (r) =>
        Boolean(
          r &&
          typeof r.text === 'string' &&
          proposeInsertText(
            r.text,
            r.at !== undefined ? { at: r.at } : undefined,
            undefined,
            r.root
          )
        ),
    };
    const getExts = () =>
      EDITOR_INTERNALS.get(editor)?.getExtensions?.() ?? editor.kit.extensions;

    const runPropose = <In, Out>(
      cmd: Command<In, Out>,
      ...inputArgs: unknown[]
    ): Out => {
      const input = inputArgs[0] as In;
      const builtin = (cmd as unknown as Record<symbol, string | undefined>)[
        BUILTIN_CMD
      ];
      if (builtin && BLOCKED_PROPOSE.has(builtin)) return false as Out;
      const handler = builtin ? proposeHandlers[builtin] : undefined;
      return runCommandWithBase(
        wrapped,
        cmd,
        input,
        getExts().commandOverrides,
        handler ? (_t, v) => handler(v) as Out : (t, v) => cmd.run(t, v)
      );
    };

    const commandPropose = (cmd: unknown, rawInput?: unknown): boolean => {
      const rawName =
        typeof cmd === 'string'
          ? cmd
          : cmd && typeof cmd === 'object'
            ? ((cmd as { readonly key?: unknown; readonly name?: unknown })
                .key ?? (cmd as { readonly name?: unknown }).name)
            : undefined;
      const name = typeof rawName === 'string' ? rawName : undefined;
      if (name && BLOCKED_PROPOSE.has(name)) return false;
      const handler = name ? proposeHandlers[name] : undefined;
      if (handler && name) {
        const rec =
          typeof rawInput === 'string'
            ? { text: rawInput }
            : rawInput && typeof rawInput === 'object'
              ? (rawInput as Record<string, any>)
              : undefined;
        const norm =
          name === 'insertText'
            ? {
                ...rec?.options,
                ...(rec?.at !== undefined ? { at: rec.at } : {}),
                ...(rec?.root !== undefined ? { root: rec.root } : {}),
                text: typeof rec?.text === 'string' ? rec.text : '',
              }
            : name === 'insertData'
              ? (rec ?? {})
              : rec;
        const builtinCmd = getExts().builtinCommands?.get(name);
        return builtinCmd
          ? Boolean(runPropose(builtinCmd, norm))
          : handler(norm);
      }
      return Boolean(rawTx.command(cmd, rawInput));
    };

    const wrapped = Object.create(rawTx, {
      command: {
        configurable: true,
        enumerable: true,
        value: commandPropose,
      },
      deleteText: {
        configurable: true,
        enumerable: true,
        value: proposeDelete,
      },
      insertText: {
        configurable: true,
        enumerable: true,
        value: proposeInsert,
      },
      run: {
        configurable: true,
        enumerable: true,
        value: runPropose,
      },
      text: { configurable: true, enumerable: true, value: wrappedText },
    }) as import('../../../core').Transaction;
    const inheritedScope = getTxScope(rawTx);
    if (inheritedScope) attachTxScope(wrapped, inheritedScope);
    return wrapped;
  };

  const proposeTx: Editor['tx'] = (fn, meta) => {
    if (hasAuthoredPort()) {
      const authoredMeta =
        scopedUserId && !meta?.userId
          ? { ...meta, userId: scopedUserId }
          : meta;
      return runWithAuthoredSuggestMode(() => baseView.tx(fn, authoredMeta));
    }
    const mergedMeta = {
      ...meta,
      ...(meta?.userId ? {} : { userId: authorId }),
    };
    return baseView.tx((rawTx) => fn(wrapProposeTx(rawTx)), mergedMeta);
  };

  const proposeTextOp =
    (kind: 'deleteText' | 'insertText') =>
    (...args: unknown[]) => {
      if (hasAuthoredPort()) {
        return runWithAuthoredSuggestMode(() =>
          (baseView.api[kind] as (...a: unknown[]) => unknown)(...args)
        );
      }
      return proposeTx((t) => {
        const [a, b, c, d] = args;
        if (Array.isArray(a)) {
          if (kind === 'insertText') {
            t.insertText(
              a as Path,
              typeof b === 'number' ? b : 0,
              typeof c === 'string' ? c : '',
              typeof d === 'string' ? d : scopedRoot
            );
          } else {
            t.deleteText(
              a as Path,
              typeof b === 'number' ? b : 0,
              typeof c === 'number' ? c : 1,
              typeof d === 'string' ? d : scopedRoot
            );
          }
        } else if (kind === 'insertText' && typeof a === 'string') {
          t.text.insert(a, b, undefined, scopedRoot);
        } else if (kind === 'deleteText') {
          t.text.delete(a, undefined, undefined, scopedRoot);
        }
      });
    };
  const proposeInsertText = proposeTextOp('insertText');
  const proposeDeleteText = proposeTextOp('deleteText');

  const proposeUpdate = Object.assign(
    ((fnOrOptions: any, maybeFn?: any) => {
      if (typeof fnOrOptions === 'function') {
        return proposeTx(fnOrOptions);
      }
      if (typeof maybeFn === 'function') {
        return proposeTx(maybeFn, fnOrOptions);
      }
      return proposeUpdate;
    }) as Editor['update'],
    baseView.update,
    {
      command: (cmd: unknown, input?: unknown) => {
        if (hasAuthoredPort()) {
          return runWithAuthoredSuggestMode(() =>
            baseView.update.command(cmd, input)
          );
        }
        let out = false;
        proposeTx((t) => {
          out = Boolean(t.command(cmd, input));
        });
        return out;
      },
      text: Object.assign({}, baseView.update.text, {
        delete: (...args: unknown[]) => proposeDeleteText(...args),
        insert: (...args: unknown[]) => proposeInsertText(...args),
      }),
    }
  );

  const proposeApi = Object.create(baseView.api, {
    deleteText: {
      configurable: true,
      enumerable: true,
      value: proposeDeleteText,
    },
    insertText: {
      configurable: true,
      enumerable: true,
      value: proposeInsertText,
    },
  }) as Editor['api'];

  const proposeView = Object.create(baseView, {
    api: { configurable: true, enumerable: true, value: proposeApi },
    tx: { configurable: true, enumerable: true, value: proposeTx },
    update: { configurable: true, enumerable: true, value: proposeUpdate },
  }) as Editor & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly options: EditorViewOptions;
  };
  aliasEditorViewAuthored(proposeView, baseView);
  aliasViewCaret(proposeView, baseView);
  return proposeView;
}
