import { pathCompare } from './clone';
import { EMPTY_CHILDREN } from './commit-pipeline';
import { getOrderedSelectionEndpointsFromView } from './editor-read';
import type {
  EditorApi,
  EditorRead,
  EditorUpdateHelper,
  EditorUpdateResult,
  RootScope,
  RootTransaction,
} from './editor-types';
import type { DOMHostPortApi, HistoryReplayPortApi } from './ports';
import type { Transaction } from './transaction';
import type {
  Commit,
  CommitMeta,
  Descendant,
  DocumentValue,
  HistoryEffectRegistration,
  HistoryReplayExtensions,
  Path,
  ReadView,
  Selection,
} from './types';
import { isElementNode } from './types';

interface ApiRuntime {
  readonly getDomPort: () => DOMHostPortApi | undefined;
  readonly getHistoryPort: () =>
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined;
  readonly getHtmlCodec: () =>
    | {
        readonly parse: (html: string) => readonly Descendant[];
        readonly serialize: (nodes: readonly Descendant[]) => string;
      }
    | undefined;
  readonly getProjectedRead: () => ReadView;
  readonly historyMetaStack: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }>;
  readonly isDestroyed: () => boolean;
  readonly isFocused: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly isWriteBlocked: () => boolean;
  readonly read: EditorRead;
  readonly resolveInstalledPluginApi: (
    keys: readonly string[]
  ) => Record<string, unknown> | undefined;
  readonly resolveTargetPath?: (
    at: Path | Descendant,
    root?: string
  ) => Path | null;
  readonly runWithCommandMiddleware: <T>(
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T
  ) => T;
  readonly scopedRoot?: string;
  readonly setFocused: (focused: boolean) => void;
  readonly tx: (
    fn: (t: Transaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly withoutMerging?: (fn: () => void) => void;
  readonly withoutSaving?: (fn: () => void) => void;
}

const escapeBasicHtml = (raw: string): string =>
  raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function resolveTarget(
  rt: ApiRuntime,
  at: Path | Descendant | undefined,
  targetRoot?: string,
  fallback: Path | null = null
): Path | null {
  if (!at) return fallback;
  if (rt.resolveTargetPath) return rt.resolveTargetPath(at, targetRoot);
  return Array.isArray(at)
    ? (at as Path)
    : (rt.read.nodes.path(at, targetRoot) ?? fallback);
}

function runTextDelete(
  rt: ApiRuntime,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  pathOrOpts?: Path | Record<string, unknown>,
  offset?: number,
  length?: number,
  root?: string
): Commit | null {
  if (rt.isWriteBlocked()) return null;
  const targetRoot = root ?? rt.scopedRoot;
  return rt.runWithCommandMiddleware('delete', pathOrOpts, (resolvedInput) =>
    exec((t) => {
      const eff = Array.isArray(resolvedInput)
        ? (resolveTarget(rt, resolvedInput as Path, targetRoot) ??
          (resolvedInput as Path))
        : (resolvedInput as Path | Record<string, unknown>);
      t.text.delete(eff, offset, length, targetRoot);
    })
  );
}

function runTextInsert(
  rt: ApiRuntime,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  pathOrText: Path | string,
  offsetOrOpts?: number | Record<string, unknown>,
  text?: string,
  root?: string
): Commit | null {
  if (rt.isWriteBlocked()) return null;
  const targetRoot = root ?? rt.scopedRoot;
  const isStringForm = typeof pathOrText === 'string';
  return rt.runWithCommandMiddleware(
    'insertText',
    isStringForm ? pathOrText : text,
    (resolvedInput) =>
      exec((t) => {
        if (isStringForm) {
          t.text.insert(
            typeof resolvedInput === 'string' ? resolvedInput : pathOrText,
            offsetOrOpts,
            text,
            targetRoot
          );
        } else {
          const eff = resolveTarget(rt, pathOrText, targetRoot) ?? pathOrText;
          t.text.insert(
            eff,
            offsetOrOpts,
            typeof resolvedInput === 'string' ? resolvedInput : text,
            targetRoot
          );
        }
      })
  );
}

export function createEditorUpdate(
  rt: ApiRuntime,
  boundMeta?: CommitMeta
): EditorUpdateHelper {
  const { scopedRoot } = rt;
  const mergeMeta = (extra?: CommitMeta): CommitMeta | undefined =>
    boundMeta || extra ? { ...boundMeta, ...extra } : undefined;
  const runScoped = (
    fn: (t: Transaction) => void,
    extra?: CommitMeta
  ): Commit | null =>
    rt.isWriteBlocked() ? null : rt.tx(fn, mergeMeta(extra));
  const withHistoryScope = (
    flag: { readonly merge?: boolean; readonly save?: boolean },
    fn: () => void
  ) => {
    rt.historyMetaStack.push(flag);
    try {
      fn();
    } finally {
      rt.historyMetaStack.pop();
    }
  };

  return Object.assign(
    ((
      fnOrOptions: ((tx: Transaction) => void) | CommitMeta,
      maybeFn?: (tx: Transaction) => void
    ): Commit | EditorUpdateHelper | null => {
      if (typeof fnOrOptions === 'function') return runScoped(fnOrOptions);
      if (typeof maybeFn === 'function') return runScoped(maybeFn, fnOrOptions);
      return createEditorUpdate(rt, mergeMeta(fnOrOptions));
    }) as EditorUpdateHelper,
    {
      break: {},
      command: {},
      history: {
        withoutMerging: (fn: () => void) => {
          if (rt.isWriteBlocked()) return;
          if (rt.withoutMerging) rt.withoutMerging(fn);
          else withHistoryScope({ merge: false }, fn);
        },
        withoutSaving: (fn: () => void) => {
          if (rt.isWriteBlocked()) return;
          if (rt.withoutSaving) rt.withoutSaving(fn);
          else withHistoryScope({ save: false }, fn);
        },
      },
      marks: {
        set: (
          path: Path,
          marks: Readonly<Record<string, unknown>>,
          root?: string
        ) =>
          runScoped((t) => {
            const targetRoot = root ?? scopedRoot;
            const resolved = resolveTarget(rt, path, targetRoot);
            if (resolved) t.setLeafMarks(resolved, marks, targetRoot);
          }),
      },
      nodes: {
        insert: (
          nodes: Descendant | readonly Descendant[],
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          runScoped((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolved = resolveTarget(rt, opts?.at, targetRoot, [0]) ?? [
              0,
            ];
            t.insertNodes(
              resolved.slice(0, -1),
              resolved.at(-1) ?? 0,
              Array.isArray(nodes) ? nodes : [nodes],
              targetRoot
            );
          }),
        remove: (opts?: {
          readonly at?: Path | Descendant;
          readonly root?: string;
        }) =>
          runScoped((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolved = resolveTarget(rt, opts?.at, targetRoot);
            if (resolved && resolved.length > 0) {
              t.removeNodes(
                resolved.slice(0, -1),
                resolved.at(-1) ?? 0,
                1,
                targetRoot
              );
            }
          }),
        set: (
          props: Readonly<Record<string, unknown>>,
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          runScoped((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolved = resolveTarget(rt, opts?.at, targetRoot);
            if (resolved) t.setNodeProps(resolved, props, targetRoot);
          }),
        unset: (
          keys: string | readonly string[],
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          runScoped((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolved = resolveTarget(rt, opts?.at, targetRoot);
            if (resolved) {
              t.nodes.unset(keys, { at: resolved, root: targetRoot });
            }
          }),
      },
      result: <T>(
        fnOrOptions: ((tx: Transaction) => T) | CommitMeta,
        maybeFn?: (tx: Transaction) => T
      ): EditorUpdateResult<T> => {
        if (rt.isWriteBlocked()) {
          return {
            commit: null,
            reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
            status: 'refused',
          };
        }
        let out!: T;
        const commit =
          typeof fnOrOptions === 'function'
            ? runScoped((t) => {
                out = fnOrOptions(t);
              })
            : typeof maybeFn === 'function'
              ? runScoped((t) => {
                  out = maybeFn(t);
                }, fnOrOptions)
              : null;
        return commit
          ? { commit, status: 'committed', value: out }
          : { commit: null, status: 'refused', value: out };
      },
      selection: {
        set: (selection: Selection | null) =>
          runScoped((t) => {
            t.setSelection(selection);
          }),
      },
      slice: {},
      text: {
        delete: (
          pathOrOpts?: Path | Record<string, unknown>,
          offset?: number,
          length?: number,
          root?: string
        ) => runTextDelete(rt, runScoped, pathOrOpts, offset, length, root),
        insert: (
          pathOrText: Path | string,
          offsetOrOpts?: number | Record<string, unknown>,
          text?: string,
          root?: string
        ) => runTextInsert(rt, runScoped, pathOrText, offsetOrOpts, text, root),
      },
      value: {
        replace: (next: DocumentValue | readonly Descendant[]) =>
          runScoped((t) => {
            t.value.replace(next);
          }),
      },
    }
  );
}

export function createEditorApi(rt: ApiRuntime): EditorApi {
  const { read, scopedRoot } = rt;
  const serializeNodesToHtml = (nodes: readonly Descendant[]): string => {
    const codec = rt.getHtmlCodec();
    if (codec) return codec.serialize(nodes);
    const collect = (n: Descendant): string =>
      isElementNode(n)
        ? n.children.map(collect).join('')
        : escapeBasicHtml(n.text);
    return nodes.map((n) => `<p>${collect(n)}</p>`).join('');
  };
  const parseHtmlFallback = (html: string): readonly Descendant[] => {
    const codec = rt.getHtmlCodec();
    if (codec) return codec.parse(html);
    const stripped = html
      .replace(/<[^>]+>/gu, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&');
    return [{ children: [{ text: stripped }], type: 'paragraph' }];
  };

  let localSyncApiOverride: Record<string, unknown> | undefined;
  let markdownApiOverride: Record<string, unknown> | undefined;
  let syncApiOverride: Record<string, unknown> | undefined;
  const resolvePath = (at: Path, targetRoot?: string): Path =>
    rt.resolveTargetPath ? (rt.resolveTargetPath(at, targetRoot) ?? at) : at;

  const editorApi: EditorApi = {
    deleteText: (
      pathOrOpts?: Path | Record<string, unknown>,
      offset?: number,
      length?: number,
      root?: string
    ) => runTextDelete(rt, rt.tx, pathOrOpts, offset, length, root),
    dom: {
      blur: () => {
        rt.getDomPort()?.blur();
        rt.setFocused(false);
      },
      clipboard: {},
      drag: {},
      editable: () => (rt.getDomPort()?.editable() ?? null) as any,
      findEventRange: (event: unknown) =>
        (rt.getDomPort()?.findEventRange(event) ?? null) as any,
      focus: (opts?: Record<string, unknown>) => {
        const host = rt.getDomPort();
        if (host) {
          const ok = host.focus(opts);
          if (ok) rt.setFocused(true);
          return ok;
        }
        rt.setFocused(true);
        return true;
      },
      isComposing: () => rt.getDomPort()?.isComposing() ?? false,
      isFocused: () => rt.isFocused(),
      isReadOnly: () => rt.isReadOnly(),
      resolveDOMNode: <T = any>(node: any): T =>
        (rt.getDomPort()?.resolveDOMNode(node) ?? null) as T,
      resolveDOMPoint: (point: unknown) =>
        (rt.getDomPort()?.resolveDOMPoint(point) ?? null) as any,
      resolveDOMRange: (range: unknown) =>
        (rt.getDomPort()?.resolveDOMRange(range) ?? null) as any,
      resolveEventRange: (event: unknown) =>
        (rt.getDomPort()?.resolveEventRange(event) ?? null) as any,
      resolveNode: (domNode: unknown) =>
        (rt.getDomPort()?.resolveNode(domNode) ?? null) as any,
      resolvePoint: (domNode: unknown, offset = 0) =>
        (rt.getDomPort()?.resolvePoint(domNode, offset) ?? null) as any,
      resolveRange: (domRange: unknown) =>
        (rt.getDomPort()?.resolveRange(domRange) ?? null) as any,
      resolveRangeRect: (range: unknown) =>
        (rt.getDomPort()?.resolveRangeRect(range) ?? null) as any,
      resolveWindow: () => (rt.getDomPort()?.resolveWindow() ?? null) as any,
      reveal: (target?: unknown) => rt.getDomPort()?.reveal(target) ?? false,
      root: () => (rt.getDomPort()?.root() ?? null) as any,
      scroll: () => (rt.getDomPort()?.scroll() ?? null) as any,
      scrollIntoView: (target?: unknown) =>
        rt.getDomPort()?.scrollIntoView(target) ?? (() => {}),
      select: (target: unknown) => {
        if (rt.isWriteBlocked()) return;
        const host = rt.getDomPort();
        if (host) host.select(target);
        else if (
          target === null ||
          (typeof target === 'object' && target !== null && 'kind' in target)
        ) {
          rt.tx((t) => {
            t.setSelection(target as Selection | null);
          });
        }
      },
      toDOMNode: (node: unknown) =>
        (rt.getDomPort()?.toDOMNode(node) ?? null) as any,
      toDOMRange: (range: unknown) =>
        (rt.getDomPort()?.toDOMRange(range) ?? null) as any,
      toEditorRange: (domRange: unknown) =>
        (rt.getDomPort()?.toEditorRange(domRange) ?? null) as any,
      toNode: (domNode: unknown) =>
        (rt.getDomPort()?.toNode(domNode) ?? null) as any,
      toPath: (domNode: unknown) => rt.getDomPort()?.toPath(domNode) ?? null,
    },
    history: {
      canRedo: () =>
        rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.canRedo() ?? false),
      canUndo: () =>
        rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.canUndo() ?? false),
      pending: () => rt.getHistoryPort()?.pending?.() ?? null,
      record: (
        effect: unknown,
        value: unknown,
        opts?: Readonly<Record<string, unknown>>
      ) => {
        if (!rt.isWriteBlocked()) {
          rt.getHistoryPort()?.record?.(effect, value, opts);
        }
      },
      redo: () =>
        rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.redo() ?? false),
      register: <T = any>(
        effect: unknown,
        opts: HistoryEffectRegistration<T>
      ) =>
        rt.isWriteBlocked()
          ? () => {}
          : (rt.getHistoryPort()?.register?.(effect, opts) ?? (() => {})),
      undo: () =>
        rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.undo() ?? false),
    },
    html: {
      parseDocument: (html = '') => {
        const doc = {
          children: parseHtmlFallback(typeof html === 'string' ? html : ''),
        };
        return { data: doc, diagnostics: [], document: doc, ok: true as const };
      },
      parseSlice: (html = '') => {
        const slice = {
          content: parseHtmlFallback(typeof html === 'string' ? html : ''),
          openEnd: 0,
          openStart: 0,
        };
        return { data: slice, diagnostics: [], ok: true as const, slice };
      },
      serialize: (
        input?: DocumentValue | readonly Descendant[] | Record<string, unknown>
      ) => {
        let nodes: readonly Descendant[];
        if (Array.isArray(input)) nodes = input as readonly Descendant[];
        else if (input && typeof input === 'object') {
          const rec = input as Record<string, unknown>;
          nodes = Array.isArray(rec.children)
            ? (rec.children as readonly Descendant[])
            : Array.isArray(rec.nodes)
              ? (rec.nodes as readonly Descendant[])
              : read.children();
        } else {
          nodes = read.children();
        }
        return { data: serializeNodesToHtml(nodes), diagnostics: [], ok: true };
      },
    },
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root?: string
    ) => {
      if (rt.isWriteBlocked()) return null;
      const targetRoot = root ?? scopedRoot;
      return rt.tx((t) => {
        t.insertNodes(resolvePath(path, targetRoot), index, nodes, targetRoot);
      });
    },
    insertText: (
      pathOrText: Path | string,
      offsetOrOpts?: number | Record<string, unknown>,
      text?: string,
      root?: string
    ) => runTextInsert(rt, rt.tx, pathOrText, offsetOrOpts, text, root),
    get localSync(): EditorApi['localSync'] {
      return (localSyncApiOverride ??
        rt.resolveInstalledPluginApi([
          'localSync',
          'local-sync',
        ])) as EditorApi['localSync'];
    },
    set localSync(value: EditorApi['localSync']) {
      if (!rt.isWriteBlocked()) localSyncApiOverride = value;
    },
    get markdown(): EditorApi['markdown'] {
      return (markdownApiOverride ??
        rt.resolveInstalledPluginApi(['markdown'])) as EditorApi['markdown'];
    },
    set markdown(value: EditorApi['markdown']) {
      if (!rt.isWriteBlocked()) markdownApiOverride = value;
    },
    react: {},
    removeNodes: (path: Path, index: number, count: number, root?: string) => {
      if (rt.isWriteBlocked()) return null;
      const targetRoot = root ?? scopedRoot;
      return rt.tx((t) => {
        t.removeNodes(resolvePath(path, targetRoot), index, count, targetRoot);
      });
    },
    setNodes: (
      path: Path,
      props: Readonly<Record<string, unknown>>,
      root?: string
    ) => {
      if (rt.isWriteBlocked()) return null;
      const targetRoot = root ?? scopedRoot;
      return rt.tx((t) => {
        t.setNodeProps(resolvePath(path, targetRoot), props, targetRoot);
      });
    },
    setSelection: (selection: Selection | null) =>
      rt.isWriteBlocked()
        ? null
        : rt.tx((t) => {
            t.setSelection(selection);
          }),
    get sync(): EditorApi['sync'] {
      return (syncApiOverride ??
        rt.resolveInstalledPluginApi([
          'sync',
          'sync-react',
        ])) as EditorApi['sync'];
    },
    set sync(value: EditorApi['sync']) {
      if (!rt.isWriteBlocked()) syncApiOverride = value;
    },
    transfer: {
      check: () => ({ admitted: !rt.isWriteBlocked() }),
      copy: (dataTransfer?: {
        setData?: (type: string, value: string) => void;
      }) => {
        dataTransfer?.setData?.('text/plain', read.text.string());
        dataTransfer?.setData?.(
          'text/html',
          serializeNodesToHtml(read.children())
        );
      },
      cut: (dataTransfer?: {
        setData?: (type: string, value: string) => void;
      }) => {
        editorApi.transfer.copy(dataTransfer);
        if (rt.isWriteBlocked()) return;
        const sel = read.selection();
        if (sel?.kind === 'text' && !read.selection.isCollapsed()) {
          const ep = getOrderedSelectionEndpointsFromView(
            rt.getProjectedRead()
          );
          if (ep && pathCompare(ep.start.path, ep.end.path) === 0) {
            rt.tx((t) => {
              t.deleteText(
                ep.start.path,
                ep.start.offset,
                ep.end.offset - ep.start.offset,
                ep.root
              );
              t.setSelection({
                anchor: ep.start,
                focus: ep.start,
                kind: 'text',
                ...(ep.root !== undefined ? { root: ep.root } : {}),
              });
            });
          }
        }
      },
      insertData: (dataTransfer?: { getData?: (type: string) => string }) => {
        if (rt.isWriteBlocked() || !dataTransfer?.getData) return;
        const html = dataTransfer.getData('text/html');
        const text = dataTransfer.getData('text/plain');
        const sel = read.selection();
        if (html) {
          const nodes = parseHtmlFallback(html);
          if (nodes.length > 0) {
            rt.tx((t) => {
              const idx =
                sel?.kind === 'text'
                  ? (sel.anchor.path[0] ?? 0) + 1
                  : read.blockCount();
              t.insertNodes([], idx, nodes);
            });
            return;
          }
        }
        if (text) {
          rt.tx((t) => {
            if (sel?.kind === 'text') {
              t.insertText(sel.anchor.path, sel.anchor.offset, text, sel.root);
            } else {
              t.insertNodes([], read.blockCount(), [
                { children: [{ text }], type: 'paragraph' },
              ]);
            }
          });
        }
      },
      paste: (dataTransfer?: { getData?: (type: string) => string }) => {
        editorApi.transfer.insertData(dataTransfer);
      },
    },
  };

  return editorApi;
}

export function createRootScope(
  rt: {
    readonly api: EditorApi;
    readonly read: EditorRead;
    readonly scopedRoot?: string;
    readonly tx: (
      fn: (t: Transaction) => void,
      meta?: CommitMeta
    ) => Commit | null;
  },
  name?: string
): RootScope {
  const targetRoot = name ?? rt.scopedRoot ?? 'main';
  const effectiveRoot = targetRoot === 'main' ? undefined : targetRoot;
  return {
    api: rt.api,
    children: () =>
      effectiveRoot === undefined
        ? rt.read.children()
        : (rt.read.root(effectiveRoot) ?? EMPTY_CHILDREN),
    name: targetRoot,
    node: (path) => rt.read.node(path, effectiveRoot),
    read: rt.read,
    tx: (fn, meta) =>
      rt.tx((t) => {
        const scoped: RootTransaction = {
          deleteText: (p, off, len) => t.deleteText(p, off, len, effectiveRoot),
          insertNodes: (p, idx, nodes) =>
            t.insertNodes(p, idx, nodes, effectiveRoot),
          insertText: (p, off, text) =>
            t.insertText(p, off, text, effectiveRoot),
          joinNodes: (p) => t.joinNodes(p, effectiveRoot),
          moveNode: (from, to) =>
            t.moveNode(from, to, effectiveRoot, effectiveRoot),
          removeNodes: (p, idx, count) =>
            t.removeNodes(p, idx, count, effectiveRoot),
          setLeafMarks: (p, marks) => t.setLeafMarks(p, marks, effectiveRoot),
          setNodeProps: (p, props) => t.setNodeProps(p, props, effectiveRoot),
          splitNode: (p, pos, props) =>
            t.splitNode(p, pos, props, effectiveRoot),
        };
        fn(scoped);
      }, meta),
  };
}
