import type {
  AnyEditor,
  EditorRootEntry,
  NodeKey,
  RootKey,
} from '../interfaces/editor';
import { ElementApi, type Element } from '../interfaces/element';
import type { Location } from '../interfaces/location';
import { type Descendant, NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { PointApi } from '../interfaces/point';
import { RangeApi } from '../interfaces/range';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import { rootNodesOf } from './change/document-index';
import { getEditorDocumentValue } from './document-revisions';
import { withEditorRootChildren } from './draft-selection';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
  getRuntimeActiveTransaction as getActiveEditorTransaction,
} from './editor-runtime';
import { resolveGridSelectionInValue } from './grid-selection';
import { getEditorReadDepth, getReadProjection } from './owner-store';
import { definePluginPoint } from './plugin-point';
import {
  getCompiledEditorSchema,
  getPluginContributions,
} from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import { publishEditorRefusal } from './refusal';
import { readRootEntries } from './root-entries';
import {
  getEditorDocumentRoots,
  withEditorViewRead,
} from './state-live-queries';
import { resolveLocationRoot } from './state-target-routing';
import { getEditorStateView } from './state-view';

export type NonWritableContentPredicate = (
  element: Element,
  editor: AnyEditor
) => boolean;

export type NonWritableRootPredicate = (
  root: RootKey,
  editor: AnyEditor
) => boolean;

/**
 * Contribute a per-element predicate marking content non-writable for native
 * input, IME, Android, CodeMirror, combobox, and upload admission without
 * turning the element into a void-like `schema.isReadOnly` atom.
 *
 * @internal
 */
export const nonWritableContent =
  definePluginPoint<NonWritableContentPredicate>('content.non-writable');

/**
 * Optional O(1) predicate indicating whether an entire named root is currently
 * non-writable (for example via an incrementally maintained owner-lock index).
 *
 * @internal
 */
export const nonWritableRoot =
  definePluginPoint<NonWritableRootPredicate>('root.non-writable');

const SCHEMA_HAS_READ_ONLY_ELEMENT = new WeakMap<object, boolean>();
const ROOT_ENTRIES_BY_ROOT = new WeakMap<
  readonly EditorRootEntry[],
  ReadonlyMap<RootKey, EditorRootEntry>
>();

/** @internal */
export const schemaHasReadOnlyElement = (editor: AnyEditor): boolean => {
  const schema = getCompiledEditorSchema(getEditorRuntimeOwner(editor));

  if (!schema) return false;

  const cached = SCHEMA_HAS_READ_ONLY_ELEMENT.get(schema);

  if (cached !== undefined) return cached;

  let found = false;

  for (const element of schema.elements.byType.values()) {
    if (element.behavior.readOnly) {
      found = true;
      break;
    }
  }

  SCHEMA_HAS_READ_ONLY_ELEMENT.set(schema, found);

  return found;
};

const getRootEntriesByRoot = (
  entries: readonly EditorRootEntry[]
): ReadonlyMap<RootKey, EditorRootEntry> => {
  const cached = ROOT_ENTRIES_BY_ROOT.get(entries);

  if (cached) return cached;

  const byRoot = new Map(entries.map((entry) => [entry.root, entry]));

  ROOT_ENTRIES_BY_ROOT.set(entries, byRoot);

  return byRoot;
};

/** @internal */
export const hasNonWritableContributors = (editor: AnyEditor): boolean =>
  getPluginContributions(editor, nonWritableContent).length > 0 ||
  getPluginContributions(editor, nonWritableRoot).length > 0;

/** @internal */
export const isElementNonWritable = (
  editor: AnyEditor,
  element: Element,
  {
    includeContributors = true,
    includeReadOnly = true,
  }: Readonly<{
    includeContributors?: boolean;
    includeReadOnly?: boolean;
  }> = {}
): boolean => {
  if (includeReadOnly && getEditorSchema(editor).isReadOnly(element)) {
    return true;
  }

  if (!includeContributors) return false;

  const predicates = getPluginContributions(editor, nonWritableContent);

  if (predicates.length === 0) return false;

  return predicates.some((predicate) => predicate(element, editor));
};

type DocumentRoots = Readonly<Record<string, readonly Descendant[]>>;

const hasNonWritableElementInAncestors = (
  editor: AnyEditor,
  roots: DocumentRoots,
  path: Path,
  root: RootKey,
  includeReadOnly: boolean,
  includeContributors = true,
  state?: Pick<AnyEditor['read'], 'key'>,
  out?: Set<NodeKey>
): boolean => {
  if (path.length === 0) return false;

  let node: unknown = rootNodesOf(roots, root).at(path[0]);

  for (let index = 0; index < path.length; index += 1) {
    if (!ElementApi.isElement(node)) return false;

    if (
      isElementNonWritable(editor, node, {
        includeContributors,
        includeReadOnly,
      })
    ) {
      if (out && state) {
        const key = state.key(node);

        if (key) out.add(key);
      }

      return true;
    }

    if (index + 1 < path.length) {
      node = node.children[path[index + 1]];
    }
  }

  return false;
};

const hasNonWritableOwnerRoot = (
  editor: AnyEditor,
  roots: DocumentRoots,
  root: RootKey,
  includeReadOnly: boolean,
  includeContributors = true
): boolean => {
  if (root === MAIN_ROOT_KEY) return false;

  const rootPredicates = includeContributors
    ? getPluginContributions(editor, nonWritableRoot)
    : [];
  const contentPredicates = includeContributors
    ? getPluginContributions(editor, nonWritableContent)
    : [];
  const inTransactionOrProjection =
    getActiveEditorTransaction(editor) != null ||
    getReadProjection(editor) != null;

  if (
    rootPredicates.length > 0 &&
    !inTransactionOrProjection &&
    rootPredicates.some((predicate) => predicate(root, editor))
  ) {
    return true;
  }

  const checkReadOnlyInWalk =
    includeReadOnly && schemaHasReadOnlyElement(editor);
  const checkContributorsInWalk =
    includeContributors &&
    contentPredicates.length > 0 &&
    (inTransactionOrProjection ||
      rootPredicates.length === 0 ||
      contentPredicates.length > rootPredicates.length);

  if (!checkReadOnlyInWalk && !checkContributorsInWalk) {
    return false;
  }

  const byRoot = getRootEntriesByRoot(readRootEntries(editor));
  const visited = new Set<RootKey>();
  const stack: RootKey[] = [root];

  while (stack.length > 0) {
    const current = stack.pop();

    if (current === undefined || visited.has(current)) continue;
    visited.add(current);

    const entry = byRoot.get(current);

    if (!entry) continue;

    for (const owner of entry.owners) {
      const ownerRoot = owner.root ?? MAIN_ROOT_KEY;

      if (
        hasNonWritableElementInAncestors(
          editor,
          roots,
          owner.path,
          ownerRoot,
          checkReadOnlyInWalk,
          checkContributorsInWalk
        )
      ) {
        return true;
      }
      if (ownerRoot !== MAIN_ROOT_KEY && !visited.has(ownerRoot)) {
        stack.push(ownerRoot);
      }
    }
  }

  return false;
};

/** @internal */
export const hasReadOnlyOwnerRoot = (
  editor: AnyEditor,
  root: RootKey
): boolean => {
  if (root === MAIN_ROOT_KEY || !schemaHasReadOnlyElement(editor)) {
    return false;
  }

  return hasNonWritableOwnerRoot(
    editor,
    getEditorDocumentRoots(editor),
    root,
    true,
    false
  );
};

/** @internal */
export const hasReadOnlyAncestorOrOwner = (
  editor: AnyEditor,
  path: Path,
  root: RootKey
): boolean => {
  if (!schemaHasReadOnlyElement(editor)) {
    return false;
  }

  const roots = getEditorDocumentRoots(editor);

  return (
    hasNonWritableOwnerRoot(editor, roots, root, true, false) ||
    hasNonWritableElementInAncestors(editor, roots, path, root, true, false)
  );
};

const hasNonWritableChildRoots = (
  editor: AnyEditor,
  node: Element,
  includeReadOnly: boolean,
  roots: DocumentRoots,
  visited: Set<RootKey>
): boolean => {
  const { childRoots } = node as Element & {
    childRoots?: Readonly<Record<string, RootKey>>;
  };

  if (!childRoots) return false;

  const rootPredicates = getPluginContributions(editor, nonWritableRoot);
  const inTransactionOrProjection =
    getActiveEditorTransaction(editor) != null ||
    getReadProjection(editor) != null;
  const checkRootPredicates =
    rootPredicates.length > 0 &&
    (!inTransactionOrProjection ||
      getPluginContributions(editor, nonWritableContent).length === 0);

  for (const childRoot of Object.values(childRoots)) {
    if (visited.has(childRoot)) continue;
    visited.add(childRoot);

    if (
      checkRootPredicates &&
      rootPredicates.some((predicate) => predicate(childRoot, editor))
    ) {
      return true;
    }

    const nodes = rootNodesOf(roots, childRoot);

    for (let index = 0; index < nodes.length; index += 1) {
      const child = nodes.at(index);

      if (
        ElementApi.isElement(child) &&
        hasNonWritableDescendant(editor, child, includeReadOnly, roots, visited)
      ) {
        return true;
      }
    }
  }

  return false;
};

/** @internal */
export const hasNonWritableDescendant = (
  editor: AnyEditor,
  node: Element,
  includeReadOnly: boolean,
  roots: DocumentRoots = getEditorDocumentRoots(editor),
  visited = new Set<RootKey>()
): boolean => {
  if (isElementNonWritable(editor, node, { includeReadOnly })) return true;

  for (const child of node.children) {
    if (
      ElementApi.isElement(child) &&
      hasNonWritableDescendant(editor, child, includeReadOnly, roots, visited)
    ) {
      return true;
    }
  }

  return hasNonWritableChildRoots(
    editor,
    node,
    includeReadOnly,
    roots,
    visited
  );
};

const getNodeInRoot = (
  roots: DocumentRoots,
  root: RootKey,
  path: Path
): Element | undefined => {
  if (path.length === 0) return undefined;

  let current: unknown = rootNodesOf(roots, root).at(path[0]);

  if (!ElementApi.isElement(current)) return undefined;

  for (let index = 1; index < path.length; index += 1) {
    current = current.children[path[index]];
    if (!ElementApi.isElement(current)) return undefined;
  }

  return current;
};

const collectNonWritableDescendants = (
  editor: AnyEditor,
  node: Element,
  includeReadOnly: boolean,
  roots: DocumentRoots,
  state: Pick<AnyEditor['read'], 'key'>,
  out: Set<NodeKey>,
  visited = new Set<RootKey>()
): void => {
  if (
    isElementNonWritable(editor, node, { includeReadOnly }) ||
    hasNonWritableChildRoots(editor, node, includeReadOnly, roots, visited)
  ) {
    const key = state.key(node);

    if (key) out.add(key);
    return;
  }

  for (const child of node.children) {
    if (ElementApi.isElement(child)) {
      collectNonWritableDescendants(
        editor,
        child,
        includeReadOnly,
        roots,
        state,
        out,
        visited
      );
    }
  }
};

const scanNonWritableAt = (
  editor: AnyEditor,
  at: EditorSelection | Location | NodeKey | null | undefined,
  includeReadOnly: boolean,
  root: RootKey | undefined,
  out?: Set<NodeKey>
): boolean => {
  if (at == null) return false;
  if (!includeReadOnly && !hasNonWritableContributors(editor)) return false;

  const evaluate = (
    target: EditorSelection | Location | NodeKey,
    targetRoot: RootKey | undefined,
    state: Pick<AnyEditor['read'], 'key' | 'nodes'>
  ): boolean => {
    if (SelectionApi.isMultiRange(target)) {
      const multiRoot = targetRoot ?? SelectionApi.root(target);
      let found = false;

      for (const range of target.ranges) {
        if (evaluate(range, multiRoot, state)) {
          if (!out) return true;
          found = true;
        }
      }

      return found;
    }

    const roots = getEditorDocumentRoots(editor);
    const defaultRoot = targetRoot ?? resolveLocationRoot(editor, target);
    const scanAncestor = (path: Path, r: RootKey) =>
      hasNonWritableElementInAncestors(
        editor,
        roots,
        path,
        r,
        includeReadOnly,
        true,
        state,
        out
      );
    const checkPathWithDescendants = (
      paths: readonly Path[],
      checkContributors: boolean
    ): boolean => {
      let found = false;

      for (const path of paths) {
        if (scanAncestor(path, defaultRoot)) {
          if (!out) return true;
          found = true;
          continue;
        }

        if (checkContributors) {
          const node = getNodeInRoot(roots, defaultRoot, path);

          if (node) {
            if (out) {
              const beforeSize = out.size;

              collectNonWritableDescendants(
                editor,
                node,
                false,
                roots,
                state,
                out
              );
              if (out.size > beforeSize) found = true;
            } else if (hasNonWritableDescendant(editor, node, false, roots)) {
              return true;
            }
          }
        }
      }

      return found;
    };

    if (RangeApi.isRange(target)) {
      const anchorRoot = target.anchor.root ?? defaultRoot;
      const focusRoot = target.focus.root ?? defaultRoot;
      let found = false;

      if (
        !out &&
        (hasNonWritableOwnerRoot(editor, roots, anchorRoot, includeReadOnly) ||
          (focusRoot !== anchorRoot &&
            hasNonWritableOwnerRoot(editor, roots, focusRoot, includeReadOnly)))
      ) {
        return true;
      }

      if (scanAncestor(target.anchor.path, anchorRoot)) {
        if (!out) return true;
        found = true;
      }

      if (scanAncestor(target.focus.path, focusRoot)) {
        if (!out) return true;
        found = true;
      }

      if (anchorRoot === focusRoot && hasNonWritableContributors(editor)) {
        const visited = new Set<RootKey>();
        const [start] = RangeApi.edges(target);
        const schema = getEditorSchema(editor);

        if (RangeApi.isCollapsed(target)) {
          for (let depth = start.path.length; depth >= 1; depth -= 1) {
            const candidate = getNodeInRoot(
              roots,
              anchorRoot,
              start.path.slice(0, depth)
            );

            if (
              candidate &&
              schema.isVoid(candidate) &&
              hasNonWritableChildRoots(editor, candidate, false, roots, visited)
            ) {
              if (out) {
                const key = state.key(candidate);

                if (key) out.add(key);
              }

              return true;
            }
          }

          return found;
        }

        const scan = () => {
          let hit = false;

          for (const [node, path] of state.nodes.entries({
            at: target,
            voids: true,
          })) {
            if (!NodeApi.isElement(node)) continue;

            if (
              isElementNonWritable(editor, node, { includeReadOnly: false })
            ) {
              if (!out) return true;
              const key = state.key(node);

              if (key) out.add(key);
              hit = true;
              continue;
            }

            if (!schema.isVoid(node) && PathApi.isAncestor(path, start.path)) {
              continue;
            }

            if (hasNonWritableChildRoots(editor, node, false, roots, visited)) {
              if (!out) return true;
              const key = state.key(node);

              if (key) out.add(key);
              hit = true;
            }
          }

          return hit;
        };

        if (withEditorRootChildren(editor, anchorRoot, scan)) {
          return true;
        }
      }

      return found;
    }

    if (
      !out &&
      hasNonWritableOwnerRoot(editor, roots, defaultRoot, includeReadOnly)
    ) {
      return true;
    }

    if (typeof target === 'string') {
      const entry = state.nodes.get(target);

      if (!entry) return false;

      if (scanAncestor(entry[1], defaultRoot)) {
        return true;
      }

      if (out && ElementApi.isElement(entry[0])) {
        const beforeSize = out.size;

        collectNonWritableDescendants(
          editor,
          entry[0],
          includeReadOnly,
          roots,
          state,
          out
        );

        return out.size > beforeSize;
      }

      return false;
    }

    if (SelectionApi.isGrid(target)) {
      const schema = getCompiledEditorSchema(getEditorRuntimeOwner(editor));
      const resolved = schema
        ? resolveGridSelectionInValue(
            schema,
            target,
            getEditorDocumentValue(editor),
            defaultRoot
          )
        : null;

      return checkPathWithDescendants(
        resolved
          ? resolved.cellPaths
          : [target.anchorCellPath, target.focusCellPath],
        hasNonWritableContributors(editor)
      );
    }

    if (SelectionApi.isNode(target)) {
      return checkPathWithDescendants(
        target.paths,
        hasNonWritableContributors(editor)
      );
    }

    if (PathApi.isPath(target)) return scanAncestor(target, defaultRoot);
    if (PointApi.isPoint(target)) return scanAncestor(target.path, defaultRoot);

    return false;
  };

  const activeTransaction = getActiveEditorTransaction(editor);

  if (activeTransaction) {
    return evaluate(at, root, activeTransaction);
  }

  const owner = getEditorRuntimeOwner(editor);

  if (getReadProjection(owner) || getEditorReadDepth(owner) > 0) {
    return withEditorViewRead(editor, () =>
      evaluate(at, root, getEditorStateView(editor))
    );
  }

  return editor.read((state) =>
    withEditorViewRead(editor, () => evaluate(at, root, state))
  );
};

/**
 * Return `true` when `at` (a `Location`, `NodeSelection`, or `NodeKey`) lies
 * inside or spans any non-writable element or non-writable owned root.
 *
 * @internal
 */
export const hasNonWritableAt = (
  editor: AnyEditor,
  at: EditorSelection | Location | NodeKey | null | undefined,
  {
    includeReadOnly = true,
    root,
  }: Readonly<{ includeReadOnly?: boolean; root?: RootKey }> = {}
): boolean => scanNonWritableAt(editor, at, includeReadOnly, root);

/**
 * Collect the node keys of non-writable elements blocking writes at `at`.
 *
 * @internal
 */
export const findNonWritableBlockingKeys = (
  editor: AnyEditor,
  at: EditorSelection | Location | NodeKey | null | undefined,
  {
    includeReadOnly = true,
    root,
  }: Readonly<{ includeReadOnly?: boolean; root?: RootKey }> = {}
): readonly NodeKey[] => {
  const keys = new Set<NodeKey>();

  scanNonWritableAt(editor, at, includeReadOnly, root, keys);

  return [...keys];
};

/** @internal */
export const createNonWritableRefusal = (
  editor: AnyEditor,
  at: EditorSelection | Location | NodeKey | null | undefined,
  options?: Readonly<{ includeReadOnly?: boolean; root?: RootKey }>
) => {
  const resolvedRoot =
    options?.root ??
    (at && RangeApi.isRange(at)
      ? at.anchor.root
      : at && PointApi.isPoint(at)
        ? at.root
        : at && SelectionApi.isMultiRange(at)
          ? at.ranges[0]?.anchor.root
          : undefined) ??
    editor.read.view.root() ??
    MAIN_ROOT_KEY;

  return {
    blockingKeys: findNonWritableBlockingKeys(editor, at, options),
    reason: 'non-writable' as const,
    ...(resolvedRoot !== MAIN_ROOT_KEY ? { root: resolvedRoot } : {}),
  };
};

/**
 * Publish a neutral `non-writable` refusal payload with any blocking keys
 * found at `at`.
 *
 * @internal
 */
export const publishNonWritableRefusal = (
  editor: AnyEditor,
  at: EditorSelection | Location | NodeKey | null | undefined,
  options?: Readonly<{ includeReadOnly?: boolean; root?: RootKey }>
): void => {
  publishEditorRefusal(editor, createNonWritableRefusal(editor, at, options));
};
