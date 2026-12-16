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

function resolveTarget(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  at: Path | Descendant | undefined,
  targetRoot?: string,
  fallback: Path | null = null
): Path | null {
  if (!at) return fallback;
  if (rt.resolveTargetPath) return rt.resolveTargetPath(at, targetRoot);
  return Array.isArray(at)
    ? (at as Path)
    : (read.nodes.path(at, targetRoot) ?? fallback);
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
        const eff = resolveTarget(rt, read, resolvedInput as Path, targetRoot);
        if (!eff) return;
        t.text.delete(eff, offset, length, targetRoot);
      } else if (
        resolvedInput &&
        typeof resolvedInput === 'object' &&
        'at' in resolvedInput &&
        (resolvedInput as { at?: unknown }).at !== undefined
      ) {
        const optsObj = resolvedInput as Record<string, unknown>;
        const eff = resolveTarget(
          rt,
          read,
          optsObj.at as Path | Descendant,
          targetRoot
        );
        if (!eff) return;
        t.text.delete({ ...optsObj, at: eff }, offset, length, targetRoot);
      } else {
        if (rt.resolveTargetPath && !read.selection()) return;
        t.text.delete(resolvedInput, offset, length, targetRoot);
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
        if (isStringForm) {
          let nextOpts = offsetOrOpts;
          if (
            offsetOrOpts &&
            typeof offsetOrOpts === 'object' &&
            'at' in offsetOrOpts &&
            offsetOrOpts.at !== undefined
          ) {
            const eff = resolveTarget(
              rt,
              read,
              offsetOrOpts.at as Path | Descendant,
              targetRoot
            );
            if (!eff) return;
            nextOpts = { ...offsetOrOpts, at: eff };
          } else if (rt.resolveTargetPath && !read.selection()) {
            return;
          }
          t.text.insert(
            typeof resolvedInput === 'string' ? resolvedInput : pathOrText,
            nextOpts,
            text,
            targetRoot
          );
        } else {
          const eff = resolveTarget(rt, read, pathOrText, targetRoot);
          if (!eff) return;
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
  const withHistoryScope = (
    flag: { readonly merge?: boolean; readonly save?: boolean },
    fn: () => void
  ) => {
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
            const resolved = resolveTarget(rt, read, path, targetRoot);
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
            const resolved =
              opts?.at !== undefined
                ? resolveTarget(rt, read, opts.at, targetRoot)
                : (resolveTarget(rt, read, [0], targetRoot, [0]) ?? [0]);
            if (!resolved) return;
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
            const resolved = resolveTarget(rt, read, opts?.at, targetRoot);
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
            const resolved = resolveTarget(rt, read, opts?.at, targetRoot);
            if (resolved) t.setNodeProps(resolved, props, targetRoot);
          }),
        unset: (
          keys: string | readonly string[],
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          runScoped((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolved = resolveTarget(rt, read, opts?.at, targetRoot);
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
        ) =>
          runTextDelete(rt, read, runScoped, pathOrOpts, offset, length, root),
        insert: (
          pathOrText: Path | string,
          offsetOrOpts?: number | Record<string, unknown>,
          text?: string,
          root?: string
        ) =>
          runTextInsert(
            rt,
            read,
            runScoped,
            pathOrText,
            offsetOrOpts,
            text,
            root
          ),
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

export function createEditorApi(
  rt: EditorSurfaceRuntime,
  read: EditorRead
): EditorApi {
  const { scopedRoot } = rt;
  const getDomPort = () =>
    rt.isDestroyed() ? undefined : rt.getSession().getPort(DOMHostPort);
  const getHtmlCodec = () =>
    rt.isDestroyed() ? undefined : rt.getSession().getPort(HtmlCodecPort);
  const serializeNodesToHtml = (nodes: readonly Descendant[]): string => {
    const codec = getHtmlCodec();
    if (codec) return codec.serialize(nodes);
    const collect = (n: Descendant): string =>
      isElementNode(n)
        ? n.children.map(collect).join('')
        : escapeBasicHtml(n.text);
    return nodes.map((n) => `<p>${collect(n)}</p>`).join('');
  };
  const parseHtmlFallback = (html: string): readonly Descendant[] => {
    const codec = getHtmlCodec();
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
  const resolvePath = (at: Path, targetRoot?: string): Path | null =>
    rt.resolveTargetPath ? rt.resolveTargetPath(at, targetRoot) : at;

  const editorApi: EditorApi = {
    deleteText: (
      pathOrOpts?: Path | Record<string, unknown>,
      offset?: number,
      length?: number,
      root?: string
    ) => runTextDelete(rt, read, rt.tx, pathOrOpts, offset, length, root),
    dom: {
      blur: () => {
        getDomPort()?.blur();
        rt.setFocused(false);
      },
      clipboard: {},
      drag: {},
      editable: () => (getDomPort()?.editable() ?? null) as any,
      findEventRange: (event: unknown) =>
        (getDomPort()?.findEventRange(event) ?? null) as any,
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
      isComposing: () => getDomPort()?.isComposing() ?? false,
      isFocused: () => rt.isFocused(),
      isReadOnly: () => rt.isReadOnly(),
      resolveDOMNode: <T = any>(node: any): T =>
        (getDomPort()?.resolveDOMNode(node) ?? null) as T,
      resolveDOMPoint: (point: unknown) =>
        (getDomPort()?.resolveDOMPoint(point) ?? null) as any,
      resolveDOMRange: (range: unknown) =>
        (getDomPort()?.resolveDOMRange(range) ?? null) as any,
      resolveEventRange: (event: unknown) =>
        (getDomPort()?.resolveEventRange(event) ?? null) as any,
      resolveNode: (domNode: unknown) =>
        (getDomPort()?.resolveNode(domNode) ?? null) as any,
      resolvePoint: (domNode: unknown, offset = 0) =>
        (getDomPort()?.resolvePoint(domNode, offset) ?? null) as any,
      resolveRange: (domRange: unknown) =>
        (getDomPort()?.resolveRange(domRange) ?? null) as any,
      resolveRangeRect: (range: unknown) =>
        (getDomPort()?.resolveRangeRect(range) ?? null) as any,
      resolveWindow: () => (getDomPort()?.resolveWindow() ?? null) as any,
      reveal: (target?: unknown) => getDomPort()?.reveal(target) ?? false,
      root: () => (getDomPort()?.root() ?? null) as any,
      scroll: () => (getDomPort()?.scroll() ?? null) as any,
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
          rt.tx((t) => {
            t.setSelection(target as Selection | null);
          });
        }
      },
      toDOMNode: (node: unknown) =>
        (getDomPort()?.toDOMNode(node) ?? null) as any,
      toDOMRange: (range: unknown) =>
        (getDomPort()?.toDOMRange(range) ?? null) as any,
      toEditorRange: (domRange: unknown) =>
        (getDomPort()?.toEditorRange(domRange) ?? null) as any,
      toNode: (domNode: unknown) =>
        (getDomPort()?.toNode(domNode) ?? null) as any,
      toPath: (domNode: unknown) => getDomPort()?.toPath(domNode) ?? null,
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
      if (rt.resolveTargetPath) {
        if (path.length === 0) {
          const atTarget = resolvePath([index], targetRoot);
          if (atTarget) {
            return rt.tx((t) => {
              t.insertNodes([], atTarget[0] ?? index, nodes, targetRoot);
            });
          }
          if (index > 0) {
            const prevTarget = resolvePath([index - 1], targetRoot);
            if (!prevTarget) return null;
            return rt.tx((t) => {
              t.insertNodes([], (prevTarget[0] ?? 0) + 1, nodes, targetRoot);
            });
          }
          return rt.tx((t) => {
            t.insertNodes([], index, nodes, targetRoot);
          });
        }
        const resolved = resolvePath(path, targetRoot);
        if (!resolved) return null;
        return rt.tx((t) => {
          t.insertNodes(resolved, index, nodes, targetRoot);
        });
      }
      return rt.tx((t) => {
        t.insertNodes(path, index, nodes, targetRoot);
      });
    },
    insertText: (
      pathOrText: Path | string,
      offsetOrOpts?: number | Record<string, unknown>,
      text?: string,
      root?: string
    ) => runTextInsert(rt, read, rt.tx, pathOrText, offsetOrOpts, text, root),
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
      if (rt.isWriteBlocked() || count <= 0) return null;
      const targetRoot = root ?? scopedRoot;
      if (rt.resolveTargetPath) {
        const mapped: Path[] = [];
        for (let k = 0; k < count; k += 1) {
          const resolved = resolvePath([...path, index + k], targetRoot);
          if (resolved && resolved.length > 0) mapped.push(resolved);
        }
        if (mapped.length === 0) return null;
        return rt.tx((t) => {
          for (let i = mapped.length - 1; i >= 0; i -= 1) {
            const item = mapped[i];
            t.removeNodes(item.slice(0, -1), item.at(-1) ?? 0, 1, targetRoot);
          }
        });
      }
      return rt.tx((t) => {
        t.removeNodes(path, index, count, targetRoot);
      });
    },
    setNodes: (
      path: Path,
      props: Readonly<Record<string, unknown>>,
      root?: string
    ) => {
      if (rt.isWriteBlocked()) return null;
      const targetRoot = root ?? scopedRoot;
      const resolved = resolvePath(path, targetRoot);
      if (!resolved) return null;
      return rt.tx((t) => {
        t.setNodeProps(resolved, props, targetRoot);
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
            const targetRoot = ep.root ?? scopedRoot;
            const rawPath = resolvePath(ep.start.path, targetRoot);
            if (!rawPath) return;
            rt.tx((t) => {
              t.deleteText(
                rawPath,
                ep.start.offset,
                ep.end.offset - ep.start.offset,
                ep.root
              );
              t.setSelection({
                anchor: { ...ep.start, path: rawPath },
                focus: { ...ep.start, path: rawPath },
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
        const resolveInsertEndIdx = (targetRoot?: string): number => {
          const count = read.blockCount(targetRoot);
          if (rt.resolveTargetPath && count > 0) {
            const lastRaw = resolvePath([count - 1], targetRoot);
            if (lastRaw && lastRaw.length > 0) return lastRaw[0] + 1;
          }
          return count;
        };
        if (html) {
          const nodes = parseHtmlFallback(html);
          if (nodes.length > 0) {
            const targetRoot =
              sel?.kind === 'text' ? (sel.root ?? scopedRoot) : scopedRoot;
            let idx: number;
            if (sel?.kind === 'text') {
              const rawPath = resolvePath(sel.anchor.path, targetRoot);
              if (!rawPath) return;
              idx = (rawPath[0] ?? 0) + 1;
            } else {
              idx = resolveInsertEndIdx(targetRoot);
            }
            rt.tx((t) => {
              t.insertNodes([], idx, nodes, targetRoot);
            });
            return;
          }
        }
        if (text) {
          if (sel?.kind === 'text') {
            const targetRoot = sel.root ?? scopedRoot;
            const rawPath = resolvePath(sel.anchor.path, targetRoot);
            if (!rawPath) return;
            rt.tx((t) => {
              t.insertText(rawPath, sel.anchor.offset, text, targetRoot);
            });
          } else {
            const idx = resolveInsertEndIdx(scopedRoot);
            rt.tx((t) => {
              t.insertNodes(
                [],
                idx,
                [{ children: [{ text }], type: 'paragraph' }],
                scopedRoot
              );
            });
          }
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
