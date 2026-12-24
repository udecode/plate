import { valueGet } from '../core';
import { isSafeObjectKey } from '../core/clone';
import type { Editor } from '../core/editor-types';
import { registerStaticStoreOwner } from '../core/plugin-stores';
import { createEditorState, type ReadState } from '../core/reader';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  type NodeKey,
  type Path,
} from '../core/types';
import { EMPTY_STATIC_KIT, type StaticKit } from './kit';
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
  _fallbackEditor?: Editor
): Editor | undefined {
  if (!baseEditor) return baseEditor;
  const normalizedTarget =
    targetRoot && targetRoot.length > 0 ? targetRoot : 'main';
  const currentRoot = baseEditor?.state?.root ?? 'main';
  if (normalizedTarget === currentRoot) return baseEditor;
  return attachScopedReaderState(
    { ...baseEditor },
    baseEditor,
    normalizedTarget === 'main' ? undefined : normalizedTarget
  );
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
  const keys = ['state', '~state'] as const;
  const saved: Array<readonly [string, PropertyDescriptor]> = [];
  for (const k of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(source, k);
    if (!descriptor) {
      if (k === 'state') {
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
  kit?: StaticKit
): Editor {
  const first = doc.children[0];
  if (!owner || !first || kit?.plugins !== owner.state.plugins) {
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
  kit?: StaticKit,
  rootName = 'main',
  owner?: Editor
): Editor {
  const effectiveKit = kit ?? EMPTY_STATIC_KIT;
  const recordsMap = doc.records ?? {};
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
  const nodeKey = createStaticNodeKeyResolver();
  const resolveStaticKey = (target: unknown, root?: string) =>
    nodeKey(Array.isArray(target) ? readNodeAt(target as Path, root) : target);
  const getField: NonNullable<ReadState['getField']> = (field) => {
    const f = field as {
      key?: string;
      initial: () => unknown;
      persist?: { decode?: (raw: unknown) => unknown };
    };
    if (f.key) {
      for (const name of ['shared-state', 'v4.registers']) {
        const bucket = recordsMap[name];
        if (!bucket || !Object.hasOwn(bucket, f.key)) continue;
        const record = bucket[f.key];
        if (!record || typeof record !== 'object' || !('value' in record)) {
          continue;
        }
        const { value } = record;
        const raw =
          value && typeof value === 'object' && 'value' in value
            ? value.value
            : value;
        return (f.persist?.decode ? f.persist.decode(raw) : raw) as ReturnType<
          typeof field.initial
        >;
      }
    }
    return f.initial() as ReturnType<typeof field.initial>;
  };
  const readEditorObj: Record<string, unknown> = {
    destroy: () => {},
    getPort: (token: any) => owner?.getPort?.(token),
    getSession: () => ({
      selection: null,
      storedMarks: null,
      valueRef: doc,
    }),
    key: (target: unknown) => resolveStaticKey(target),
    subscribe: () => () => {},
    subscribeCommit: () => () => {},
  };
  const staticReadState: ReadState = {
    destroyed: false,
    doc,
    docVersion: 0,
    getFacet: effectiveKit.plugins.getFacet,
    getField,
    getNodeKey: nodeKey,
    isProjected: false,
    plugins: effectiveKit.plugins,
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
  if (owner) registerStaticStoreOwner(readEditorObj, owner);
  return readEditorObj as unknown as Editor;
}
