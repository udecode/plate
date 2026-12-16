import { pathCompare } from './clone';
import { type EditorSurfaceRuntime, EMPTY_CHILDREN } from './commit-pipeline';
import { getOrderedSelectionEndpointsFromView } from './editor-read';
import type {
  EditorApi,
  EditorRead,
  EditorUpdateHelper,
  EditorUpdateResult,
  RootScope,
  RootTransaction,
} from './editor-types';
import { DOMHostPort, HtmlCodecPort } from './ports';
import type { Transaction } from './transaction';
import { isPointLike, isRangeLike } from './tx-delete';
import type {
  Commit,
  CommitMeta,
  Descendant,
  DocumentValue,
  HistoryEffectRegistration,
  Path,
  Selection,
} from './types';
import { isElementNode } from './types';

const escapeBasicHtml = (raw: string): string =>
  raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function resolvePathTarget(
  read: EditorRead,
  at: Path | Descendant | undefined,
  targetRoot?: string,
  fallback: Path | null = null
): Path | null {
  if (!at) return fallback;
  return Array.isArray(at)
    ? (at as Path)
    : (read.nodes.path(at, targetRoot) ?? fallback);
}

function resolveLocationTarget(
  read: EditorRead,
  at: unknown,
  targetRoot?: string
): unknown {
  if (at === undefined || at === null) return null;
  if (Array.isArray(at) || isRangeLike(at) || isPointLike(at)) return at;
  return typeof at === 'object'
    ? read.nodes.path(at as Descendant, targetRoot)
    : null;
}

const BLOCKED_AT = Symbol('blocked');

function resolveAtOpts(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  opts: unknown,
  targetRoot?: string
): unknown {
  if (
    opts &&
    typeof opts === 'object' &&
    'at' in opts &&
    (opts as { at?: unknown }).at !== undefined
  ) {
    const rec = opts as Record<string, unknown>;
    const eff = resolveLocationTarget(read, rec.at, targetRoot);
    return eff ? { ...rec, at: eff } : BLOCKED_AT;
  }
  return rt.isProjected() && !read.selection() ? BLOCKED_AT : opts;
}

function runTextDelete(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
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
      if (Array.isArray(resolvedInput)) {
        t.text.delete(resolvedInput as Path, offset, length, targetRoot);
        return;
      }
      const nextOpts = resolveAtOpts(rt, read, resolvedInput, targetRoot);
      if (nextOpts !== BLOCKED_AT) {
        t.text.delete(nextOpts, offset, length, targetRoot);
      }
    })
  );
}

function runTextInsert(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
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
        if (!isStringForm) {
          t.text.insert(
            pathOrText,
            offsetOrOpts,
            typeof resolvedInput === 'string' ? resolvedInput : text,
            targetRoot
          );
          return;
        }
        const nextOpts = resolveAtOpts(rt, read, offsetOrOpts, targetRoot);
        if (nextOpts !== BLOCKED_AT) {
          t.text.insert(
            typeof resolvedInput === 'string' ? resolvedInput : pathOrText,
            nextOpts,
            text,
            targetRoot
          );
        }
      })
  );
}

export function createEditorUpdate(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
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
  const runAtPath = (
    at: Path | Descendant | undefined,
    root: string | undefined,
    fn: (t: Transaction, path: Path, targetRoot: string | undefined) => void,
    fallback: Path | null = null
  ) =>
    runScoped((t) => {
      const targetRoot = root ?? scopedRoot;
      const resolved = resolvePathTarget(read, at, targetRoot, fallback);
      if (resolved) fn(t, resolved, targetRoot);
    });
  const runHistoryScope = (
    override: ((fn: () => void) => void) | undefined,
    flag: { readonly merge?: boolean; readonly save?: boolean },
    fn: () => void
  ) => {
    if (rt.isWriteBlocked()) return;
    if (override) {
      override(fn);
      return;
    }
    rt.historyMetaStack?.push(flag);
    try {
      fn();
    } finally {
      rt.historyMetaStack?.pop();
    }
  };

  return Object.assign(
    ((
      fnOrOptions: ((tx: Transaction) => void) | CommitMeta,
      maybeFn?: (tx: Transaction) => void
    ): Commit | EditorUpdateHelper | null => {
      if (typeof fnOrOptions === 'function') return runScoped(fnOrOptions);
      if (typeof maybeFn === 'function') return runScoped(maybeFn, fnOrOptions);
      return createEditorUpdate(rt, read, mergeMeta(fnOrOptions));
    }) as EditorUpdateHelper,
    {
      break: {},
      command: {},
      history: {
        withoutMerging: (fn: () => void) =>
          runHistoryScope(rt.withoutMerging, { merge: false }, fn),
        withoutSaving: (fn: () => void) =>
          runHistoryScope(rt.withoutSaving, { save: false }, fn),
      },
      marks: {
        set: (
          path: Path,
          marks: Readonly<Record<string, unknown>>,
          root?: string
        ) =>
          runAtPath(path, root, (t, resolved, targetRoot) =>
            t.setLeafMarks(resolved, marks, targetRoot)
          ),
      },
      nodes: {
        insert: (
          nodes: Descendant | readonly Descendant[],
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          runAtPath(
            opts?.at,
            opts?.root,
            (t, resolved, targetRoot) =>
              t.insertNodes(
                resolved.slice(0, -1),
                resolved.at(-1) ?? 0,
                Array.isArray(nodes) ? nodes : [nodes],
                targetRoot
              ),
            opts?.at !== undefined ? null : [0]
          ),
        remove: (opts?: {
          readonly at?: Path | Descendant;
          readonly root?: string;
        }) =>
          runAtPath(opts?.at, opts?.root, (t, resolved, targetRoot) => {
            if (resolved.length > 0) {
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
          runAtPath(opts?.at, opts?.root, (t, resolved, targetRoot) =>
            t.setNodeProps(resolved, props, targetRoot)
          ),
        unset: (
          keys: string | readonly string[],
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          runAtPath(opts?.at, opts?.root, (t, resolved, targetRoot) =>
            t.nodes.unset(keys, { at: resolved, root: targetRoot })
          ),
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
        const fn = typeof fnOrOptions === 'function' ? fnOrOptions : maybeFn;
        const extra =
          typeof fnOrOptions === 'function' ? undefined : fnOrOptions;
        const commit =
          typeof fn === 'function'
            ? runScoped((t) => {
                out = fn(t);
              }, extra)
            : null;
        return commit
          ? { commit, status: 'committed', value: out }
          : { commit: null, status: 'refused', value: out };
      },
      selection: {
        set: (selection: Selection | null) =>
          runScoped((t) => t.setSelection(selection)),
      },
      slice: {},
      text: {
        delete: (...args: [any?, any?, any?, any?]) =>
          runTextDelete(rt, read, runScoped, ...args),
        insert: (...args: [any, any?, any?, any?]) =>
          runTextInsert(rt, read, runScoped, ...args),
      },
      value: {
        replace: (next: DocumentValue | readonly Descendant[]) =>
          runScoped((t) => t.value.replace(next)),
      },
    }
  );
}

const DOM_NULL_METHODS =
  'editable findEventRange resolveDOMNode resolveDOMPoint resolveDOMRange resolveEventRange resolveNode resolveRange resolveRangeRect resolveWindow root scroll toDOMNode toDOMRange toEditorRange toNode toPath'.split(
    ' '
  );

const ROOT_TX_METHODS =
  'deleteText insertNodes insertText joinNodes removeNodes setLeafMarks setNodeProps'.split(
    ' '
  );

export function createEditorApi(
  rt: EditorSurfaceRuntime,
  read: EditorRead
): EditorApi {
  const { scopedRoot } = rt;
  const getPort = <T>(token: any): T | undefined =>
    rt.isDestroyed() ? undefined : rt.getSession().getPort(token);
  const getDomPort = () => getPort<any>(DOMHostPort);
  const runTx = (fn: (t: Transaction) => void): Commit | null =>
    rt.isWriteBlocked() ? null : rt.tx(fn);
  const serializeNodesToHtml = (nodes: readonly Descendant[]): string => {
    const codec = getPort<any>(HtmlCodecPort);
    if (codec) return codec.serialize(nodes);
    const collect = (n: Descendant): string =>
      isElementNode(n)
        ? n.children.map(collect).join('')
        : escapeBasicHtml(n.text);
    return nodes.map((n) => `<p>${collect(n)}</p>`).join('');
  };
  const parseHtmlFallback = (html: string): readonly Descendant[] => {
    const codec = getPort<any>(HtmlCodecPort);
    if (codec) return codec.parse(html);
    const stripped = html
      .replace(/<[^>]+>/gu, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&');
    return [{ children: [{ text: stripped }], type: 'paragraph' }];
  };

  const domCall =
    <T = any>(
      method: string,
      fallback: T = null as T
    ): ((...args: any[]) => T) =>
    (...args: any[]) =>
      (getDomPort()?.[method]?.(...args) ?? fallback) as T;
  const histBool = (method: 'canRedo' | 'canUndo' | 'redo' | 'undo') => () =>
    rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.[method]() ?? false);

  const domObj: Record<string, unknown> = {
    blur: () => {
      getDomPort()?.blur();
      rt.setFocused(false);
    },
    clipboard: {},
    drag: {},
    focus: (opts?: Record<string, unknown>) => {
      const host = getDomPort();
      if (host) {
        const ok = host.focus(opts);
        if (ok) rt.setFocused(true);
        return ok;
      }
      rt.setFocused(true);
      return true;
    },
    isFocused: rt.isFocused,
    isReadOnly: rt.isReadOnly,
    resolvePoint: (domNode: unknown, offset = 0) =>
      getDomPort()?.resolvePoint(domNode, offset) ?? null,
    scrollIntoView: (target?: unknown) =>
      getDomPort()?.scrollIntoView(target) ?? (() => {}),
    select: (target: unknown) => {
      if (rt.isWriteBlocked()) return;
      const host = getDomPort();
      if (host) host.select(target);
      else if (
        target === null ||
        (typeof target === 'object' && target !== null && 'kind' in target)
      ) {
        rt.tx((t) => t.setSelection(target as Selection | null));
      }
    },
  };
  for (const m of DOM_NULL_METHODS) domObj[m] = domCall(m);
  for (const m of ['isComposing', 'reveal']) domObj[m] = domCall(m, false);

  const parseHtml = (html: unknown) =>
    parseHtmlFallback(typeof html === 'string' ? html : '');
  const htmlOk = <T, E extends Record<string, unknown> = Record<string, never>>(
    data: T,
    extra?: E
  ) => ({ data, diagnostics: [], ok: true as const, ...extra });
  const transferCopy = (dataTransfer?: {
    setData?: (type: string, value: string) => void;
  }) => {
    dataTransfer?.setData?.('text/plain', read.text.string());
    dataTransfer?.setData?.('text/html', serializeNodesToHtml(read.children()));
  };
  const transferInsertData = (dataTransfer?: {
    getData?: (type: string) => string;
  }) => {
    if (rt.isWriteBlocked() || !dataTransfer?.getData) return;
    const html = dataTransfer.getData('text/html');
    const text = dataTransfer.getData('text/plain');
    const sel = read.selection();
    const isTextSel = sel?.kind === 'text';
    const targetRoot = isTextSel ? (sel.root ?? scopedRoot) : scopedRoot;
    if (html) {
      const nodes = parseHtmlFallback(html);
      if (nodes.length > 0) {
        const idx = isTextSel
          ? (sel.anchor.path[0] ?? 0) + 1
          : read.blockCount(targetRoot);
        rt.tx((t) => t.insertNodes([], idx, nodes, targetRoot));
        return;
      }
    }
    if (text) {
      rt.tx((t) =>
        isTextSel
          ? t.insertText(sel.anchor.path, sel.anchor.offset, text, targetRoot)
          : t.insertNodes(
              [],
              read.blockCount(scopedRoot),
              [{ children: [{ text }], type: 'paragraph' }],
              scopedRoot
            )
      );
    }
  };

  const editorApi = {
    deleteText: (...args: [any?, any?, any?, any?]) =>
      runTextDelete(rt, read, rt.tx, ...args),
    dom: domObj as unknown as EditorApi['dom'],
    history: {
      canRedo: histBool('canRedo'),
      canUndo: histBool('canUndo'),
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
      redo: histBool('redo'),
      register: <T = any>(
        effect: unknown,
        opts: HistoryEffectRegistration<T>
      ) =>
        rt.isWriteBlocked()
          ? () => {}
          : (rt.getHistoryPort()?.register?.(effect, opts) ?? (() => {})),
      undo: histBool('undo'),
    },
    html: {
      parseDocument: (html = '') => {
        const document = { children: parseHtml(html) };
        return htmlOk(document, { document });
      },
      parseSlice: (html = '') => {
        const slice = { content: parseHtml(html), openEnd: 0, openStart: 0 };
        return htmlOk(slice, { slice });
      },
      serialize: (
        input?: DocumentValue | readonly Descendant[] | Record<string, unknown>
      ) => {
        const rec =
          input && typeof input === 'object' && !Array.isArray(input)
            ? (input as Record<string, unknown>)
            : null;
        const nodes: readonly Descendant[] = Array.isArray(input)
          ? input
          : Array.isArray(rec?.children)
            ? rec.children
            : Array.isArray(rec?.nodes)
              ? rec.nodes
              : read.children();
        return htmlOk(serializeNodesToHtml(nodes));
      },
    },
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root?: string
    ) => runTx((t) => t.insertNodes(path, index, nodes, root ?? scopedRoot)),
    insertText: (...args: [any, any?, any?, any?]) =>
      runTextInsert(rt, read, rt.tx, ...args),
    react: {},
    removeNodes: (path: Path, index: number, count: number, root?: string) =>
      count <= 0
        ? null
        : runTx((t) => t.removeNodes(path, index, count, root ?? scopedRoot)),
    setNodes: (
      path: Path,
      props: Readonly<Record<string, unknown>>,
      root?: string
    ) => runTx((t) => t.setNodeProps(path, props, root ?? scopedRoot)),
    setSelection: (selection: Selection | null) =>
      runTx((t) => t.setSelection(selection)),
    transfer: {
      check: () => ({ admitted: !rt.isWriteBlocked() }),
      copy: transferCopy,
      cut: (dataTransfer?: {
        setData?: (type: string, value: string) => void;
      }) => {
        transferCopy(dataTransfer);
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
      insertData: transferInsertData,
      paste: transferInsertData,
    },
  } as unknown as EditorApi;

  for (const [prop, keys] of [
    ['localSync', ['localSync', 'local-sync']],
    ['markdown', ['markdown']],
    ['sync', ['sync', 'sync-react']],
  ] as const) {
    let override: Record<string, unknown> | undefined;
    Object.defineProperty(editorApi, prop, {
      configurable: true,
      enumerable: true,
      get: () => override ?? rt.resolveInstalledPluginApi(keys),
      set: (value: Record<string, unknown> | undefined) => {
        if (!rt.isWriteBlocked()) override = value;
      },
    });
  }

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
        const scoped: Record<string, unknown> = {
          moveNode: (from: Path, to: Path) =>
            t.moveNode(from, to, effectiveRoot, effectiveRoot),
          splitNode: (
            p: Path,
            pos: number,
            props?: Readonly<Record<string, unknown>>
          ) => t.splitNode(p, pos, props, effectiveRoot),
        };
        for (const m of ROOT_TX_METHODS) {
          scoped[m] = (...args: unknown[]) =>
            (t as unknown as Record<string, (...a: unknown[]) => unknown>)[m](
              ...args,
              effectiveRoot
            );
        }
        fn(scoped as unknown as RootTransaction);
      }, meta),
  };
}
