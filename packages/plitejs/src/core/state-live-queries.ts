import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  RootKey,
  Selection,
  Value,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import type { Descendant, Node as PliteNode } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { Text } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import { getEditorKernel } from '../kernel/editor-kernel';
import { getActiveScopeFrame } from './active-scope';
import {
  documentChangeWritesOnlyElementProperties,
  getInternalDocumentChangeEntries,
  valueRootIndex,
} from './change/document-change';
import {
  childAtPathIndex,
  DocumentIndex,
  type NodeList,
} from './change/document-index';
import { lazyRootOf } from './change/lazy-root';
import { PROPERTY_SECTION_LENGTH } from './change/tokens';
import type { PropertyModification } from './change/transform';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH,
} from './draft-selection';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
  hasEditorRuntime,
  type InternalEditorRuntime,
} from './editor-runtime';
import { getViewLensSession, toLensViewSelection } from './lens-host';
import {
  childrenOf,
  type ChildrenSource,
  EMPTY_CHILDREN,
  getCurrentChildrenRoot,
  getReadProjection,
  getTransactionSnapshot,
  getTransactionSpecContext,
  peekOwnerStore,
  rootsOfValue,
  rootSourceOf,
  savesStateKey,
  withRoot,
} from './owner-store';
import { getPluginRegistry } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';

/** One element a commit writes stored properties on, as it stood before. */
export type ElementPropertyWrite = Readonly<{
  element: Element;
  modifications: readonly PropertyModification[];
  path: Path;
  root: RootKey;
}>;

/** @internal */
export const readElementPropertyWrites = (
  editor: Editor,
  {
    before,
    commit,
  }: Readonly<{ before: EditorDocumentValue; commit: EditorCommit }>
): readonly ElementPropertyWrite[] | null => {
  const fields = getPluginRegistry(editor).stateFieldIdentities;

  if (
    commit.changed.hasAny('configuration') ||
    commit.dirtyStateKeys.some((key) => savesStateKey(fields, key)) ||
    !documentChangeWritesOnlyElementProperties(commit.changes, before)
  ) {
    return null;
  }

  const writes: ElementPropertyWrite[] = [];

  for (const [root, rootChange] of getInternalDocumentChangeEntries(
    commit.changes
  )) {
    let document: DocumentIndex | undefined;
    let position = 0;

    for (let at = 0; at < rootChange.sections.length; at += 2) {
      if (rootChange.sections[at + 1] === PROPERTY_SECTION_LENGTH) {
        document ??= valueRootIndex(before, root);

        const { path } = getDefined(document.nodeStartingAt(position));

        writes.push(
          Object.freeze({
            element: document.node(path) as Element,
            modifications: rootChange.data[
              at / 2
            ] as readonly PropertyModification[],
            path: Object.freeze([...path]),
            root,
          })
        );
      }
      position += getDefined(rootChange.sections[at]);
    }
  }

  return Object.freeze(writes);
};

export const getChildrenSource = (editor: Editor): ChildrenSource => {
  const projection = getReadProjection(editor);
  if (projection) {
    const root = getCurrentChildrenRoot(editor);
    return root === MAIN_ROOT_KEY
      ? (lazyRootOf(projection, 'children') ?? projection.children)
      : (lazyRootOf(projection.roots, root) ??
          readNamedRootChildren(projection.roots, root) ??
          EMPTY_CHILDREN);
  }
  const context = getTransactionSpecContext(editor);

  if (context) {
    const { value } = context.snapshot.builder;

    return context.currentChildrenRoot === MAIN_ROOT_KEY
      ? (lazyRootOf(value, 'children') ??
          (value.children as readonly Descendant[]))
      : (lazyRootOf(value.roots, context.currentChildrenRoot) ??
          (readNamedRootChildren(value.roots, context.currentChildrenRoot) as
            | readonly Descendant[]
            | undefined) ??
          EMPTY_CHILDREN);
  }

  return getStoredChildrenSource(editor);
};

export const getChildren = <V extends Value>(editor: Editor<V>): V =>
  childrenOf(getChildrenSource(editor)) as V;

/** @internal */
export const getChildList = (editor: Editor): NodeList<Descendant> => {
  const source = getChildrenSource(editor);

  return source instanceof DocumentIndex
    ? (source.nodes as NodeList<Descendant>)
    : source;
};

export const VIEW_CHILDREN_SOURCES = new WeakMap<
  InternalEditorRuntime,
  () => ChildrenSource
>();

const VIEW_READ_SCOPES = new WeakMap<
  InternalEditorRuntime,
  <T>(fn: () => T) => T
>();

/** @internal */
export const setViewChildrenSource = (
  view: Editor,
  owner: Editor,
  read: <T>(fn: () => T) => T
) => {
  const runtime = getEditorRuntime(view);

  VIEW_READ_SCOPES.set(runtime, read);
  VIEW_CHILDREN_SOURCES.set(runtime, () =>
    read(() => getChildrenSource(owner))
  );
};

/** @internal */
export const withEditorViewRead = <T>(editor: Editor, fn: () => T): T => {
  const read = hasEditorRuntime(editor)
    ? VIEW_READ_SCOPES.get(getEditorRuntime(editor))
    : undefined;

  return read ? read(fn) : fn();
};

const readViewChildrenSource = (editor: Editor) =>
  hasEditorRuntime(editor)
    ? VIEW_CHILDREN_SOURCES.get(getEditorRuntime(editor))?.()
    : undefined;

export const getStoredChildrenSource = (editor: Editor): ChildrenSource => {
  const owner = getEditorRuntimeOwner(editor);

  if (
    editor !== owner &&
    (VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.get(editor) ?? 0) === 0
  ) {
    const viewChildren = readViewChildrenSource(editor);

    if (viewChildren !== undefined) return viewChildren;
  }

  const kernel = getEditorKernel(owner);

  if (kernel && !kernel.coreHydrated) {
    return kernel.children;
  }

  return (
    peekOwnerStore(owner)?.children ??
    ((editor.read?.children?.() ?? []) as readonly Descendant[])
  );
};

export const getEditorDocumentRoots = (
  editor: Editor
): Readonly<Record<string, readonly Descendant[]>> => {
  const projection = getReadProjection(editor);
  if (projection) {
    return rootsOfValue(projection);
  }
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (context) return rootsOfValue(context.snapshot.builder.value);

  const children = getStoredChildrenSource(owner);
  const storedRoots = peekOwnerStore(owner)?.roots;

  if (!storedRoots) return withRoot({}, MAIN_ROOT_KEY, children);

  const currentRoot = getCurrentChildrenRoot(owner);

  if (!Object.hasOwn(storedRoots, currentRoot)) {
    return storedRoots;
  }

  return rootSourceOf(storedRoots, currentRoot) === children
    ? storedRoots
    : withRoot(storedRoots, currentRoot, children);
};

export const getEditorRootChildren = (
  editor: Editor,
  root: string
): readonly unknown[] | undefined => {
  const value =
    getReadProjection(editor) ??
    getTransactionSpecContext(editor)?.snapshot.builder.value;

  if (value) {
    return root === MAIN_ROOT_KEY
      ? value.children
      : readNamedRootChildren(value.roots, root);
  }
  const owner = getEditorRuntimeOwner(editor);
  const storedRoots = peekOwnerStore(owner)?.roots;

  if (!storedRoots) {
    return root === MAIN_ROOT_KEY
      ? childrenOf(getStoredChildrenSource(owner))
      : undefined;
  }
  if (!Object.hasOwn(storedRoots, root)) return undefined;

  return childrenOf(
    root === getCurrentChildrenRoot(owner)
      ? getStoredChildrenSource(owner)
      : rootSourceOf(storedRoots, root)
  );
};

export const getLiveNode = (
  editor: Editor,
  path: Path
): PliteNode | undefined => {
  if (path.length === 0) {
    return editor;
  }

  let node: PliteNode | undefined;
  let children: NodeList<Descendant> = getChildList(editor);

  for (let index = 0; index < path.length; index += 1) {
    node = childAtPathIndex(children, path[index]);

    if (!node) {
      return undefined;
    }

    if (index === path.length - 1) {
      return node;
    }

    if (!('children' in node) || !Array.isArray(node.children)) {
      return undefined;
    }

    ({ children } = node);
  }

  return node;
};

export const getLiveText = (editor: Editor, path: Path): Text | null => {
  const node = getLiveNode(editor, path);

  return node && 'text' in node && typeof node.text === 'string'
    ? (node as Text)
    : null;
};

// Typed by the runtime carrier alone: relating a schema-typed editor to
// `AnyEditor` depends on TypeScript's variance measurement order.
export const getLiveSelection = (editor: EditorRuntimeCarrier): Selection => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = getCurrentSelection(owner);
  const lensSession = getViewLensSession(editor);

  if (
    !lensSession ||
    !selection ||
    getActiveScopeFrame(owner).lensProjection?.session === lensSession
  ) {
    return selection;
  }

  return toLensViewSelection(
    editor as Editor,
    selection,
    getCurrentSelectionRoot(owner)
  );
};

export const getLastCommit = (editor: Editor): EditorCommit | null => {
  const commit = peekOwnerStore(editor)?.lastCommit ?? null;
  const mapSelection = getTransactionSnapshot(editor)?.frameSelection;

  if (!commit || !mapSelection || !commit.selectionAfter) return commit;

  return {
    ...commit,
    selectionAfter: mapSelection(commit.selectionAfter),
  };
};
