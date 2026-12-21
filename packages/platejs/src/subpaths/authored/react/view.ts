import {
  type Editor as CoreEditor,
  type Path,
  isTextNode,
  AuthoredPolicyPort,
  type DocumentValue,
  type Selection,
  type Point,
} from '../../../core';
import {
  createCoreEditorView,
  getEditorViewAuthored,
  aliasEditorViewAuthored,
} from '../../../core/scope';
import { registerViewFactory } from '../../../core/service-registry';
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
  registerViewFactory(createEditorView as any, 3);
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
        const probeTx = {
          break: { insert: markWrite },
          children: (r?: string) => baseView.read.children(r),
          createRoot: markWrite,
          deleteRecord: markWrite,
          deleteRoot: markWrite,
          deleteText: markWrite,
          getValue: () => baseView.read.value(),
          insertNodes: markWrite,
          insertText: markWrite,
          joinNodes: markWrite,
          marks: {
            add: markWrite,
            remove: markWrite,
            set: markWrite,
            setStored: markWrite,
          },
          moveNode: markWrite,
          nodes: {
            insert: markWrite,
            move: markWrite,
            remove: markWrite,
            replace: markWrite,
            replaceChildren: markWrite,
            set: markWrite,
            split: markWrite,
            unset: markWrite,
            unwrap: markWrite,
            wrap: markWrite,
          },
          pushStep: (step: {
            readonly kind?: string;
            readonly next?: Selection | null;
          }) => {
            if (step?.kind === 'setSelection') {
              recordSel(step.next ?? null);
            } else {
              attemptedWrite = true;
            }
          },
          removeNodes: markWrite,
          selection: Object.assign(
            () => (hasSelection ? nextSel : baseView.read.selection()),
            {
              clear: () => recordSel(null),
              collapse: (at: Point, root?: string) =>
                recordSel({
                  anchor: at,
                  focus: at,
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                }),
              select: (sel: Selection | null) => recordSel(sel),
              set: (sel: Selection | null) => recordSel(sel),
            }
          ),
          setLeafMarks: markWrite,
          setMeta: markWrite,
          setNodeProps: markWrite,
          setRecord: markWrite,
          setSelection: recordSel,
          setStoredMarks: markWrite,
          slice: { delete: markWrite, replace: markWrite },
          splitLeaf: markWrite,
          splitNode: markWrite,
          steps: [],
          text: {
            delete: markWrite,
            deleteBackward: markWrite,
            deleteForward: markWrite,
            insert: markWrite,
          },
        };
        try {
          fn(probeTx as unknown as Parameters<Parameters<Editor['tx']>[0]>[0]);
        } catch {
          return null;
        }
        if (attemptedWrite || !hasSelection) {
          return null;
        }
        return commitSelectionOnly(nextSel, meta);
      };

      const wrappedRead =
        projectionMode !== undefined
          ? new Proxy(baseView.read, {
              get(target, prop, receiver) {
                if (
                  prop === 'selection' &&
                  getActiveProjectionMode() !== undefined
                ) {
                  return () => projectedViewSelection ?? target.selection();
                }
                const val = Reflect.get(target, prop, receiver);
                return typeof val === 'function' &&
                  Object.keys(val).length === 0
                  ? val.bind(target)
                  : val;
              },
            })
          : baseView.read;

      const wrappedUpdate = new Proxy(baseView.update, {
        get(target, prop, receiver) {
          if (prop === 'selection') {
            const origSel = target.selection;
            return new Proxy(origSel, {
              get(sTarget, sProp, sReceiver) {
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
                const val = Reflect.get(sTarget, sProp, sReceiver);
                return typeof val === 'function' ? val.bind(sTarget) : val;
              },
            });
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' && Object.keys(val).length === 0
            ? val.bind(target)
            : val;
        },
      });

      const origDestroy = baseView.destroy;
      const proxy = new Proxy(baseView, {
        get(target, prop, receiver) {
          if (prop === 'tx') return runSelectionOnlyTx;
          if (prop === 'read') return wrappedRead;
          if (prop === 'update') return wrappedUpdate;
          if (prop === 'destroy') {
            return () => {
              unsubProjectedReset?.();
              origDestroy();
            };
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' &&
            Object.keys(val).length === 0 &&
            prop !== 'read' &&
            prop !== 'update' &&
            prop !== 'can'
            ? val.bind(target)
            : val;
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
    const proposeInsert = (
      path: Path,
      offset: number,
      text: string,
      root?: string
    ) => {
      if (!text) return;
      const targetRoot = root ?? scopedRoot;
      const node = editor.read.node(path, targetRoot);
      const baseLen = node && isTextNode(node) ? node.text.length : 0;
      const clampedOffset = Math.max(0, Math.min(offset, baseLen));
      const id = nextProposeSuggestionId(editor, authorId);
      rawTx.setRecord('suggestions', id, {
        authorId,
        createdAt: Date.now(),
        id,
        kind: 'insert',
        offset: clampedOffset,
        path: path.slice(),
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        text,
      });
    };

    const proposeDelete = (
      path: Path,
      offset: number,
      length: number,
      root?: string
    ) => {
      if (length <= 0) return;
      const targetRoot = root ?? scopedRoot;
      const node = editor.read.node(path, targetRoot);
      if (!node || !isTextNode(node)) return;
      const start = Math.max(0, Math.min(offset, node.text.length));
      const deleted = node.text.slice(start, start + length);
      if (!deleted) return;
      const id = nextProposeSuggestionId(editor, authorId);
      rawTx.setRecord('suggestions', id, {
        authorId,
        createdAt: Date.now(),
        id,
        kind: 'delete',
        offset: start,
        path: path.slice(),
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        text: deleted,
      });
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
        const pt = resolveProposeTextPoint(
          editor,
          undefined,
          undefined,
          root ?? scopedRoot
        );
        if (pt) {
          const delLen =
            typeof (pathOrOpts as { readonly length?: number } | undefined)
              ?.length === 'number'
              ? (pathOrOpts as { readonly length: number }).length
              : 1;
          proposeDelete(pt.path, Math.max(0, pt.offset - delLen), delLen, root);
        }
      },
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?: number | Record<string, unknown>,
        text?: string,
        root?: string
      ) => {
        if (Array.isArray(pathOrText)) {
          proposeInsert(
            pathOrText,
            typeof offsetOrOpts === 'number' ? offsetOrOpts : 0,
            text ?? '',
            root
          );
          return;
        }
        const atOpt =
          offsetOrOpts &&
          typeof offsetOrOpts === 'object' &&
          'at' in offsetOrOpts
            ? (offsetOrOpts as { readonly at?: unknown }).at
            : undefined;
        const pt =
          atOpt &&
          typeof atOpt === 'object' &&
          'path' in atOpt &&
          'offset' in atOpt
            ? {
                offset: (atOpt as Point).offset,
                path: (atOpt as Point).path,
              }
            : resolveProposeTextPoint(
                editor,
                undefined,
                undefined,
                root ?? scopedRoot
              );
        if (pt && typeof pathOrText === 'string') {
          proposeInsert(pt.path, pt.offset, pathOrText, root);
        }
      },
    };

    return Object.create(rawTx, {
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
      text: { configurable: true, enumerable: true, value: wrappedText },
    }) as import('../../../core').Transaction;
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

  const proposeInsertText = (...args: unknown[]) => {
    if (hasAuthoredPort()) {
      return runWithAuthoredSuggestMode(() =>
        (baseView.api.insertText as (...a: unknown[]) => unknown)(...args)
      );
    }
    return proposeTx((t) => {
      const [first, second, third, fourth] = args;
      if (Array.isArray(first)) {
        t.insertText(
          first as Path,
          typeof second === 'number' ? second : 0,
          typeof third === 'string' ? third : '',
          typeof fourth === 'string' ? fourth : scopedRoot
        );
      } else if (typeof first === 'string') {
        t.text.insert(first, second, undefined, scopedRoot);
      }
    });
  };

  const proposeDeleteText = (...args: unknown[]) => {
    if (hasAuthoredPort()) {
      return runWithAuthoredSuggestMode(() =>
        (baseView.api.deleteText as (...a: unknown[]) => unknown)(...args)
      );
    }
    return proposeTx((t) => {
      const [first, second, third, fourth] = args;
      if (Array.isArray(first)) {
        t.deleteText(
          first as Path,
          typeof second === 'number' ? second : 0,
          typeof third === 'number' ? third : 1,
          typeof fourth === 'string' ? fourth : scopedRoot
        );
      } else {
        t.text.delete(first, undefined, undefined, scopedRoot);
      }
    });
  };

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
