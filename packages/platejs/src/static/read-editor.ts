import { valueGet } from '../core';
import { isSafeObjectKey } from '../core/clone';
import type { Editor } from '../core/editor-types';
import type { CompiledKit } from '../core/plugins';
import { createEditorState, type ReadState } from '../core/reader';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  type NodeKey,
  type Path,
} from '../core/types';
import { EMPTY_STATIC_KIT } from './kit';
import type { StaticReactNode } from './types';

function attachScopedReaderState(
  target: Record<string, unknown>,
  source: Editor,
  normalizedRoot: string | undefined
): Editor {
  const build = (): ReadState => {
    const base = source['~state'];
    return normalizedRoot !== undefined
      ? { ...base, root: normalizedRoot }
      : base;
  };
  Object.defineProperties(target, {
    state: {
      configurable: true,
      enumerable: false,
      get: () => createEditorState(build()),
    },
    '~state': {
      configurable: true,
      enumerable: false,
      get: build,
    },
  });
  return target as unknown as Editor;
}

export function scopeStaticEditorToRoot(
  baseEditor: Editor | undefined,
  targetRoot: string | undefined,
  fallbackEditor?: Editor
): Editor | undefined {
  if (!baseEditor) return baseEditor;
  const normalizedTarget =
    targetRoot && targetRoot.length > 0 ? targetRoot : 'main';
  const currentRoot = baseEditor?.state?.root ?? 'main';
  let scoped: Editor = baseEditor;
  if (normalizedTarget !== currentRoot) {
    const baseRead = baseEditor.read as unknown as Record<string, unknown>;
    const baseView =
      baseRead?.view && typeof baseRead.view === 'object'
        ? (baseRead.view as Record<string, unknown>)
        : {};
    const baseChildren =
      typeof baseRead?.children === 'function'
        ? (baseRead.children as (root?: string) => readonly Descendant[])
        : undefined;
    const baseNode =
      typeof baseRead?.node === 'function'
        ? (baseRead.node as (at: Path, root?: string) => Descendant | null)
        : undefined;
    const baseKey =
      typeof baseRead?.key === 'function'
        ? (baseRead.key as (target: unknown, root?: string) => NodeKey | null)
        : undefined;
    const baseNodes =
      baseRead?.nodes && typeof baseRead.nodes === 'object'
        ? (baseRead.nodes as Record<string, unknown>)
        : undefined;
    const scopedNodes = baseNodes
      ? {
          ...baseNodes,
          ...(typeof baseNodes.get === 'function'
            ? {
                get: (at: unknown, opts?: Record<string, unknown>) =>
                  (
                    baseNodes.get as (
                      a: unknown,
                      o?: Record<string, unknown>
                    ) => unknown
                  )(
                    at,
                    opts?.root !== undefined
                      ? opts
                      : { ...opts, root: normalizedTarget }
                  ),
              }
            : {}),
        }
      : undefined;
    scoped = attachScopedReaderState(
      {
        ...baseEditor,
        read: {
          ...baseRead,
          ...(baseChildren
            ? {
                children: (r?: string) =>
                  baseChildren.call(baseRead, r ?? normalizedTarget),
              }
            : {}),
          ...(baseNode
            ? {
                node: (at: Path, r?: string) =>
                  baseNode.call(baseRead, at, r ?? normalizedTarget),
              }
            : {}),
          ...(baseKey
            ? {
                key: (target: unknown, r?: string) =>
                  baseKey.call(baseRead, target, r ?? normalizedTarget),
              }
            : {}),
          ...(scopedNodes ? { nodes: scopedNodes } : {}),
          view: {
            ...baseView,
            root: () => normalizedTarget,
          },
        },
      },
      baseEditor,
      normalizedTarget === 'main' ? undefined : normalizedTarget
    );
  }
  if (
    fallbackEditor &&
    fallbackEditor !== baseEditor &&
    typeof fallbackEditor.plugin === 'function' &&
    typeof scoped.plugin === 'function'
  ) {
    const scopedForPlugin = scoped;
    return attachScopedReaderState(
      {
        ...scopedForPlugin,
        plugin: (handle: any) => {
          const live = fallbackEditor.plugin(handle);
          return live?.installed ? live : scopedForPlugin.plugin(handle);
        },
      },
      scopedForPlugin,
      undefined
    );
  }
  return scoped;
}

type StaticRenderMemo = { deps: readonly unknown[]; result: StaticReactNode };
const staticRenderMemos = new WeakMap<
  Editor,
  WeakMap<Descendant, StaticRenderMemo>
>();

export function memoFor(editor: Editor) {
  let memo = staticRenderMemos.get(editor);
  if (!memo) staticRenderMemos.set(editor, (memo = new WeakMap()));
  return memo;
}

const prefixKeys = new WeakMap<
  Descendant,
  { previous: object | undefined; token: object }
>();

export function prefixKey(node: Descendant, previous: object | undefined) {
  const prior = prefixKeys.get(node);
  if (prior && prior.previous === previous) return prior.token;
  const token = {};
  prefixKeys.set(node, { previous, token });
  return token;
}

export function withDocumentRead<T>(source: Editor | undefined, read: () => T) {
  if (!source) return read();
  const keys = ['read', 'state', '~state'] as const;
  const saved: Array<readonly [string, PropertyDescriptor]> = [];
  for (const k of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(source, k);
    if (!descriptor) {
      if (k === 'read') {
        throw new Error(
          'Cannot guard source reads while a document view was reading'
        );
      }
      continue;
    }
    if (!descriptor.configurable) {
      throw new Error(
        'Cannot guard source reads while a document view was reading'
      );
    }
    saved.push([k, descriptor]);
  }
  const trap = () => {
    throw new Error('Source editor accessed while a document view was reading');
  };
  for (const [k] of saved) {
    Object.defineProperty(source, k, { configurable: true, get: trap });
  }
  try {
    return read();
  } finally {
    for (const [k, descriptor] of saved) {
      Object.defineProperty(source, k, descriptor);
    }
  }
}

export const staticSources = new WeakMap<Editor, Editor>();
const staticViews = new WeakMap<Editor, WeakMap<Descendant, Editor>>();

export function staticView(
  owner: Editor | undefined,
  doc: DocumentValue,
  kit?: CompiledKit
): Editor {
  const first = doc.children[0];
  if (!owner || !first || kit !== owner.kit) {
    return createStaticReadEditor(doc, kit);
  }
  let views = staticViews.get(owner);
  if (!views) staticViews.set(owner, (views = new WeakMap()));
  const previous = views.get(first);
  if (previous) {
    const value = valueGet(previous);
    if (
      value.records === doc.records &&
      value.meta === doc.meta &&
      value.roots === doc.roots &&
      value.children.length === doc.children.length &&
      value.children.every((node, i) => node === doc.children[i])
    ) {
      return previous;
    }
  }
  const view = createStaticReadEditor(doc, kit, 'main', owner);
  views.set(first, view);
  return view;
}

export function createStaticNodeKeyResolver() {
  const keys = new WeakMap<object, NodeKey>();
  let next = 0;
  const allocate = () => {
    next += 1;
    return `static_${next}`;
  };
  return (node: unknown): NodeKey => {
    if (!node || typeof node !== 'object') return allocate();
    const cached = keys.get(node);
    if (cached) return cached;
    const key =
      'id' in node && typeof node.id === 'string' && node.id
        ? node.id
        : allocate();
    keys.set(node, key);
    return key;
  };
}

export function createStaticReadEditor(
  doc: DocumentValue,
  kit?: CompiledKit,
  rootName = 'main',
  owner?: Editor
): Editor {
  const effectiveKit = kit ?? EMPTY_STATIC_KIT;
  const recordsMap = doc.records ?? {};
  const resolveRecordSetName = (setOrName: unknown): string => {
    if (typeof setOrName === 'string') return setOrName;
    if (
      setOrName &&
      typeof setOrName === 'object' &&
      typeof (setOrName as { readonly name?: unknown }).name === 'string'
    ) {
      return (setOrName as { readonly name: string }).name;
    }
    return '';
  };
  const readChildrenForRoot = (root?: string): readonly Descendant[] =>
    root !== undefined && root !== 'main'
      ? root.length > 0 &&
        isSafeObjectKey(root) &&
        doc.roots &&
        Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : []
      : doc.children;
  const readNodeAt = (at: Path, root?: string): Descendant | undefined => {
    let list = readChildrenForRoot(root);
    let cur: Descendant | undefined;
    for (let i = 0; i < at.length; i += 1) {
      cur = list[at[i]];
      if (!cur) return undefined;
      if (i < at.length - 1) {
        if (!isElementNode(cur)) return undefined;
        list = cur.children;
      }
    }
    return cur;
  };
  const pluginCache = new Map<string, Record<string, unknown>>();
  const nodeKey = createStaticNodeKeyResolver();
  const resolveStaticKey = (target: unknown, root?: string) =>
    nodeKey(Array.isArray(target) ? readNodeAt(target as Path, root) : target);
  const collectEntries = (
    nodes: readonly Descendant[],
    prefix: Path,
    out: Array<readonly [Descendant, Path]>
  ): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];
      const path = [...prefix, i];
      out.push([child, path] as const);
      if (isElementNode(child) && child.children.length > 0) {
        collectEntries(child.children, path, out);
      }
    }
  };
  const readEditorObj: Record<string, unknown> = {
    destroy: () => {},
    getPort: () => undefined,
    getSession: () => ({
      selection: null,
      storedMarks: null,
      valueRef: doc,
    }),
    key: (target: unknown) => resolveStaticKey(target),
    kit: effectiveKit,
    subscribe: () => () => {},
    subscribeCommit: () => () => {},
    plugin: (handle: any) => {
      const key =
        typeof handle === 'string'
          ? handle
          : typeof handle?.key === 'string'
            ? handle.key
            : '';
      if (key && pluginCache.has(key)) return pluginCache.get(key);
      const entry = key ? effectiveKit.pluginsByKey.get(key) : undefined;
      const rawInit = entry?.handle.spec.initialState;
      const initStateObj: Record<string, unknown> = {
        ...(typeof rawInit === 'function'
          ? rawInit()
          : rawInit && typeof rawInit === 'object'
            ? rawInit
            : {}),
        ...(entry?.options &&
        typeof (entry.options as { readonly initialState?: unknown })
          .initialState === 'object' &&
        (entry.options as { readonly initialState?: unknown }).initialState !==
          null
          ? (
              entry.options as {
                readonly initialState: Record<string, unknown>;
              }
            ).initialState
          : {}),
      };
      if (owner && entry) {
        Object.assign(initStateObj, owner.plugin(entry.handle).store.get());
      }
      const stateObj = {
        get: (field?: string) =>
          field === undefined ? initStateObj : initStateObj[field],
        set: (patch: Record<string, unknown>) =>
          Object.assign(initStateObj, patch),
        snapshot: () => initStateObj,
        subscribe: () => () => {},
      };
      const inst: Record<string, unknown> = {
        api: {},
        installed: Boolean(entry),
        options: entry?.options ?? {},
        read: {},
        schema: {
          type:
            entry?.handle.spec.node?.type ?? handle?.spec?.node?.type ?? key,
        },
        state: stateObj,
        store: stateObj,
      };
      if (entry) {
        const ctx = {
          editor: readEditorObj as unknown as Editor,
          options: entry.options,
          state: inst.state,
        };
        let apiObj: Record<string, unknown> = {};
        let readObj: Record<string, unknown> = {};
        if (typeof entry.handle.spec.api === 'function') {
          try {
            apiObj =
              (entry.handle.spec.api(ctx as any) as Record<string, unknown>) ??
              {};
          } catch {
            // Ignore api helpers that require live runtime capabilities
          }
        }
        if (typeof entry.handle.spec.read === 'function') {
          try {
            readObj = entry.handle.spec.read(ctx) ?? {};
          } catch {
            // Ignore read helpers that require live runtime capabilities
          }
        }
        inst.api = apiObj;
        inst.read = { ...apiObj, ...readObj };
      }
      if (key) pluginCache.set(key, inst);
      return inst;
    },
    read: {
      children: readChildrenForRoot,
      revision: () => 0,
      schema: effectiveKit.schema,
      view: { root: () => rootName },
      getField: (field: {
        key: string;
        initial: () => unknown;
        persist?: { decode?: (raw: unknown) => unknown };
      }) => {
        for (const name of ['shared-state', 'v4.registers']) {
          const bucket = recordsMap[name];
          if (!bucket || !Object.hasOwn(bucket, field.key)) continue;
          const record = bucket[field.key];
          if (!record || typeof record !== 'object' || !('value' in record)) {
            continue;
          }
          const { value } = record;
          const raw =
            value && typeof value === 'object' && 'value' in value
              ? value.value
              : value;
          return field.persist?.decode ? field.persist.decode(raw) : raw;
        }
        return field.initial();
      },
      key: (at: unknown, root?: string) => resolveStaticKey(at, root),
      meta: () => doc.meta ?? {},
      node: (at: Path, root?: string) => readNodeAt(at, root) ?? null,
      nodes: {
        above: (opts?: {
          readonly at?: unknown;
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly root?: string;
          readonly type?: unknown;
        }) => {
          const at = Array.isArray(opts?.at) ? (opts.at as Path) : null;
          if (!at || at.length === 0) return undefined;
          const want =
            typeof opts?.type === 'string'
              ? opts.type
              : opts?.type && typeof opts.type === 'object'
                ? ((
                    opts.type as {
                      readonly key?: string;
                      readonly spec?: {
                        readonly node?: { readonly type?: string };
                      };
                    }
                  ).spec?.node?.type ??
                  (opts.type as { readonly key?: string }).key)
                : undefined;
          for (let len = at.length; len >= 1; len -= 1) {
            const candPath = at.slice(0, len);
            const cand = readNodeAt(candPath, opts?.root);
            if (!cand || !isElementNode(cand)) continue;
            if (want && cand.type !== want) continue;
            if (opts?.match && !opts.match(cand, candPath)) continue;
            return [cand, candPath] as const;
          }
          return undefined;
        },
        blocks: (opts?: { readonly root?: string }) => {
          const all: Array<readonly [Descendant, Path]> = [];
          collectEntries(readChildrenForRoot(opts?.root), [], all);
          return all.filter(([n]) => isElementNode(n));
        },
        entries: (opts?: { readonly root?: string }) => {
          const all: Array<readonly [Descendant, Path]> = [];
          collectEntries(readChildrenForRoot(opts?.root), [], all);
          return all;
        },
        get: (at: any, opts?: any) => {
          if (!Array.isArray(at)) return undefined;
          const cur = readNodeAt(at, opts?.root);
          if (!cur) return undefined;
          if (opts?.type && isElementNode(cur)) {
            const want =
              typeof opts.type === 'string'
                ? opts.type
                : (opts.type?.spec?.node?.type ?? opts.type?.key);
            if (want && cur.type !== want) return undefined;
          }
          return [cur, at] as const;
        },
      },
      readOnly: () => true,
      records: {
        all: (setOrName: unknown) => {
          const name = resolveRecordSetName(setOrName);
          if (!isSafeObjectKey(name) || !Object.hasOwn(recordsMap, name)) {
            return {};
          }
          return (recordsMap[name] ?? {}) as Record<string, unknown>;
        },
        get: (setOrName: unknown, id: string) => {
          const name = resolveRecordSetName(setOrName);
          if (
            !isSafeObjectKey(name) ||
            !isSafeObjectKey(id) ||
            !Object.hasOwn(recordsMap, name)
          ) {
            return undefined;
          }
          const bucket = recordsMap[name] as
            | Record<string, unknown>
            | undefined;
          return bucket && Object.hasOwn(bucket, id) ? bucket[id] : undefined;
        },
        has: (setOrName: unknown, id: string) => {
          const name = resolveRecordSetName(setOrName);
          if (
            !isSafeObjectKey(name) ||
            !isSafeObjectKey(id) ||
            !Object.hasOwn(recordsMap, name)
          ) {
            return false;
          }
          const bucket = recordsMap[name] as
            | Record<string, unknown>
            | undefined;
          return Boolean(bucket && Object.hasOwn(bucket, id));
        },
        list: (setOrName: unknown) => {
          const name = resolveRecordSetName(setOrName);
          if (!isSafeObjectKey(name) || !Object.hasOwn(recordsMap, name)) {
            return [];
          }
          const bucket = recordsMap[name] as
            | Record<string, unknown>
            | undefined;
          return bucket
            ? Object.entries(bucket).map(([id, value]) => ({ id, value }))
            : [];
        },
      },
      root: (root: string) =>
        root.length > 0 &&
        isSafeObjectKey(root) &&
        doc.roots &&
        Object.hasOwn(doc.roots, root)
          ? doc.roots[root]
          : [],
      selection: () => null,
      value: () => doc,
    },
    use: (handle: any) => (readEditorObj.plugin as (h: any) => any)(handle),
  };
  const staticReadState: ReadState = {
    destroyed: false,
    doc,
    docVersion: 0,
    getField: (readEditorObj.read as { getField: ReadState['getField'] })
      .getField,
    getNodeKey: nodeKey,
    isProjected: false,
    readOnly: true,
    root: rootName === 'main' ? undefined : rootName,
    schema: effectiveKit.schema,
    selection: null,
    selectionVersion: 0,
    storedMarks: null,
    version: 0,
  };
  const staticEditorState = createEditorState(staticReadState);
  Object.defineProperties(readEditorObj, {
    state: {
      configurable: true,
      enumerable: false,
      value: staticEditorState,
    },
    '~state': {
      configurable: true,
      enumerable: false,
      value: staticReadState,
    },
  });
  return readEditorObj as unknown as Editor;
}
