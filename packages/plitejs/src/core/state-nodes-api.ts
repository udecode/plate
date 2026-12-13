import { nodes as getNodes } from '../editor/nodes';
import type {
  AnyEditor as Editor,
  EditorLeafOptions,
  EditorNodeGetOptions,
  EditorNodesReadOptions,
  EditorParentOptions,
  EditorPathOptions,
  EditorStateNodesApi,
  NodeTarget,
  TextTarget,
  Value,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import { LocationApi } from '../interfaces/location';
import {
  type Ancestor,
  NodeApi,
  type NodeEntry,
  type NodeMatch,
  type NodeTypeSelector,
  type Node as PliteNode,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import type { MaximizeMode } from '../types/types';
import { isEditorContent } from './content';
import {
  getEditorDocumentValue,
  readStoredElementRevision,
} from './document-revisions';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  withEditorRootChildren,
} from './draft-selection';
import { isEditorNodeSelectable } from './editor-read-execution';
import { getEditorRuntime, getEditorSchema } from './editor-runtime';
import { getCurrentChildrenRoot, getNodeSelectionRoot } from './owner-store';
import { MAIN_ROOT_KEY, usesImplicitSelectionLocation } from './public-root';
import { getChildren } from './state-live-queries';
import {
  createNodesToArray,
  getSelectionGrid,
  type StateReadApiContext,
} from './state-selection-queries';
import {
  elementIdOf,
  hasLocationPath,
  hasReadableNodeCollection,
  narrowCoveredBlocks,
  normalizeCallerMatch,
  rangeCoversBlock,
  readAtNodeTarget,
  readAtOptionsTarget,
  readAtOptionsTargetGenerator,
  readElementEntry,
  readNodeChildren,
  readNodeEntry,
  readNodeFirst,
  readNodeLeaf,
  readNodeParent,
  readNodePath,
  readRange,
  resolveNodeTargetLocation,
  resolveNodeTargetOptions,
  resolveNodeTargetOrSpanOptions,
  withLocationRootRead,
  withOptionsRootGenerator,
  withOptionsRootRead,
} from './state-target-routing';
import { lookupElementId } from './unique-directory';
import { readLensSnapForScope } from './view-scope';

export const createStateNodesApi = <V extends Value>(
  ctx: StateReadApiContext<V>
): EditorStateNodesApi<V> => {
  const { owner, readScope, scope, wrapGen, wrapRead } = ctx;
  const lensSession = scope?.lensSession;
  const viewDocument = scope?.document;

  const confinedRoot = (): PliteNode =>
    Object.freeze({ children: getChildren(owner) }) as unknown as PliteNode;

  const confineDefinedEntry = <T extends NodeEntry<any>>(entry: T): T =>
    lensSession && ((entry[0] as unknown) === owner || entry[1].length === 0)
      ? ([confinedRoot(), entry[1]] as unknown as T)
      : entry;

  const confineEntry = <T extends NodeEntry<any>>(
    entry: T | undefined
  ): T | undefined => (entry ? confineDefinedEntry(entry) : undefined);

  const confineMatch = <
    TOptions extends { match?: NodeMatch<any> } | undefined,
  >(
    options: TOptions
  ): TOptions => {
    const match = options?.match;

    return lensSession && match
      ? {
          ...options,
          match: (node: PliteNode, path: Path) =>
            match(
              (node as unknown) === owner || path.length === 0
                ? confinedRoot()
                : node,
              path
            ),
        }
      : options;
  };

  const confineIterable = function* <T extends PliteNode>(
    iter: Iterable<[T, Path]>
  ): Generator<[T, Path], void, undefined> {
    for (const entry of iter) {
      yield confineDefinedEntry(entry);
    }
  };

  const findNode = wrapRead(
    (options: EditorNodesReadOptions<PliteNode> = {}): NodeEntry | undefined =>
      readAtOptionsTarget(owner, options, undefined, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOrSpanOptions(
          owner,
          routedOptions
        );

        if (resolvedOptions === null) return undefined;
        const safeOptions = confineMatch(resolvedOptions);

        return withOptionsRootRead(
          owner,
          safeOptions,
          () => {
            if (!hasReadableNodeCollection(owner, safeOptions)) {
              return undefined;
            }
            const [entry] = getNodes(owner as unknown as Editor, safeOptions);

            return confineEntry(entry);
          },
          {
            selectionFallback: usesImplicitSelectionLocation(safeOptions),
          }
        );
      })
  );

  const readBlockRaw = (
    options: {
      at?: NodeTarget;
      match?: NodeMatch<Element>;
      mode?: MaximizeMode;
      type?: NodeTypeSelector;
      voids?: boolean;
    } = {}
  ) =>
    readAtOptionsTarget(owner, options, undefined, (routedOptions) => {
      const resolvedOptions = resolveNodeTargetOptions(owner, routedOptions);

      if (resolvedOptions === null) return undefined;
      const nextOptions = resolvedOptions ?? {};
      const { at, match } = nextOptions;

      if (
        at &&
        !withLocationRootRead(owner, at, () => hasLocationPath(owner, at))
      ) {
        return undefined;
      }
      const exact = PathApi.isPath(at)
        ? readNodeEntry<PliteNode>(owner, at)
        : undefined;

      if (
        exact &&
        NodeApi.isElement(exact[0]) &&
        getEditorSchema(owner).isBlock(exact[0]) &&
        (match?.(exact[0], exact[1]) ?? true)
      ) {
        return exact as NodeEntry<any>;
      }
      const entry = getEditorRuntime(owner).above({
        ...nextOptions,
        match: (node, path) =>
          NodeApi.isElement(node) &&
          getEditorSchema(owner).isBlock(node) &&
          (match?.(node, path) ?? true),
      });

      return entry && NodeApi.isElement(entry[0])
        ? (entry as NodeEntry<any>)
        : undefined;
    });

  const readBlock = wrapRead(readBlockRaw) as EditorStateNodesApi<V>['block'];

  const readBlocksRaw = (
    inputOptions: Parameters<EditorStateNodesApi<V>['blocks']>[0] = {}
  ): ReturnType<EditorStateNodesApi<V>['blocks']> => {
    const target = inputOptions.at ?? getCurrentSelection(owner) ?? undefined;

    if (!target) return [];

    const match = normalizeCallerMatch(
      owner,
      inputOptions.type,
      inputOptions.match
    );
    const matchesBlock = (node: PliteNode, path: Path) =>
      NodeApi.isElement(node) &&
      getEditorSchema(owner).isBlock(node) &&
      (match?.(node, path) ?? true);

    if (SelectionApi.isNode(target) || SelectionApi.isGrid(target)) {
      const targetPaths = SelectionApi.isNode(target)
        ? target.paths
        : (getSelectionGrid(
            owner,
            target,
            getEditorDocumentValue(owner),
            target.root ?? getCurrentSelectionRoot(owner)
          )?.cellPaths ?? []);
      const targetRoot = SelectionApi.isNode(target)
        ? getNodeSelectionRoot(
            owner,
            target,
            inputOptions.at === undefined ? 'stored' : 'target'
          )
        : (target.root ?? getCurrentSelectionRoot(owner));

      return withEditorRootChildren(owner, targetRoot, () => {
        const entries: Array<NodeEntry<Element>> = [];
        const seen = new Set<string>();
        const {
          at: _at,
          coverage,
          match: _match,
          reverse: _reverse,
          type: _type,
          ...queryOptions
        } = inputOptions;
        const full = coverage === 'full';

        for (const path of targetPaths) {
          if (!NodeApi.has(owner, path)) continue;

          const selectedBlocks = (
            Array.from(
              getNodes(owner as unknown as Editor, {
                ...queryOptions,
                at: path,
                match: matchesBlock,
                mode: full ? 'all' : (queryOptions.mode ?? 'lowest'),
              })
            ) as Array<NodeEntry<Element>>
          ).filter(
            ([, blockPath]) =>
              !full ||
              PathApi.equals(path, blockPath) ||
              PathApi.isAncestor(path, blockPath)
          );
          const fallbackBlock =
            selectedBlocks.length === 0 && !full
              ? readBlockRaw({ at: path, match: matchesBlock })
              : undefined;
          const blocks =
            selectedBlocks.length > 0
              ? selectedBlocks
              : fallbackBlock
                ? [fallbackBlock as NodeEntry<Element>]
                : [];

          for (const block of blocks) {
            const key = block[1].join(',');

            if (!seen.has(key)) {
              seen.add(key);
              entries.push(block);
            }
          }
        }

        const read = full
          ? narrowCoveredBlocks(
              entries.toSorted(([, a], [, b]) => PathApi.compare(a, b)),
              queryOptions.mode
            )
          : entries;

        return Object.freeze(
          inputOptions.reverse ? read.toReversed() : read
        ) as ReturnType<EditorStateNodesApi<V>['blocks']>;
      });
    }

    if (SelectionApi.isRecord(target)) {
      return Object.freeze([]);
    }

    if (SelectionApi.isMultiRange(target)) {
      const seen = new Set<string>();
      const entries: Array<NodeEntry<Element>> = [];

      for (const range of target.ranges) {
        for (const entry of readBlocksRaw({ ...inputOptions, at: range })) {
          const key = entry[1].join(',');

          if (!seen.has(key)) {
            seen.add(key);
            entries.push(entry);
          }
        }
      }

      return Object.freeze(entries) as ReturnType<
        EditorStateNodesApi<V>['blocks']
      >;
    }

    const { coverage, ...targetOptions } = inputOptions;

    return readAtOptionsTarget(
      owner,
      { ...targetOptions, at: target },
      Object.freeze([]) as ReadonlyArray<NodeEntry<Element>>,
      (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOrSpanOptions(
          owner,
          routedOptions
        );

        if (resolvedOptions === null) return [];
        const queryOptions = resolvedOptions ?? {};
        const full = coverage === 'full';
        const { at } = queryOptions;
        const coveredPath = full && PathApi.isPath(at) ? at : null;

        return withOptionsRootRead(owner, queryOptions, () => {
          if (!hasReadableNodeCollection(owner, queryOptions)) return [];

          const coveredRange =
            !full || !at || coveredPath || SelectionApi.isNode(at)
              ? null
              : LocationApi.isSpan(at)
                ? readRange(owner, at[0], at[1])
                : readRange(owner, at);

          if (coveredRange === undefined) return [];
          if (coveredRange && RangeApi.isCollapsed(coveredRange)) return [];

          const entries = Array.from(
            getNodes(owner as unknown as Editor, {
              ...queryOptions,
              match: matchesBlock,
              mode: full ? 'all' : (queryOptions.mode ?? 'lowest'),
              reverse: !full && queryOptions.reverse,
            })
          ) as Array<NodeEntry<Element>>;

          if (!full) return Object.freeze(entries);

          const schema = getEditorSchema(owner);
          const [rangeStart, rangeEnd] = coveredRange
            ? RangeApi.edges(coveredRange)
            : [];
          const covered = entries.filter(([block, path]) =>
            coveredPath
              ? PathApi.equals(coveredPath, path) ||
                PathApi.isAncestor(coveredPath, path)
              : !rangeStart ||
                !rangeEnd ||
                rangeCoversBlock(schema, block, path, rangeStart, rangeEnd)
          );

          const read = narrowCoveredBlocks(covered, queryOptions.mode);

          return Object.freeze(queryOptions.reverse ? read.toReversed() : read);
        });
      }
    ) as ReturnType<EditorStateNodesApi<V>['blocks']>;
  };

  const readBlocks = wrapRead(readBlocksRaw);
  const readNodesToArray = createNodesToArray(owner);

  return Object.freeze<EditorStateNodesApi<V>>({
    above: wrapRead(((options = {}) =>
      readAtOptionsTarget(owner, options, undefined, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOptions(owner, routedOptions);

        if (resolvedOptions === null) return undefined;

        return confineEntry(
          getEditorRuntime(owner).above(confineMatch(resolvedOptions)) as
            | [Ancestor, Path]
            | undefined
        );
      })) as EditorStateNodesApi<V>['above']),
    block: readBlock,
    blocks: readBlocks,
    byId: (scope
      ? wrapRead((id: string) => {
          const holder = lookupElementId(owner, id);
          const entry = holder && readElementEntry(owner, holder);

          if (!entry) return null;
          if (
            lensSession &&
            !lensSession.isRootAllowedInSnapshot(
              entry.root ?? MAIN_ROOT_KEY,
              readLensSnapForScope(owner, scope)
            )
          ) {
            return null;
          }

          return scope.root === MAIN_ROOT_KEY || entry.root === scope.root
            ? entry
            : null;
        })
      : (id: string) => {
          const holder = lookupElementId(owner, id);

          return holder && readElementEntry(owner, holder);
        }) as EditorStateNodesApi<V>['byId'],
    children: wrapRead(
      (
        target: NodeTarget = []
      ): ReturnType<EditorStateNodesApi<V>['children']> =>
        readAtNodeTarget(
          owner,
          target,
          [] as ReturnType<EditorStateNodesApi<V>['children']>,
          (at) =>
            withLocationRootRead(owner, at, () =>
              readNodeChildren(owner, at)
            ) as ReturnType<EditorStateNodesApi<V>['children']>
        )
    ),
    elementReadOnly: wrapRead((options = {}) =>
      readAtOptionsTarget(owner, options, undefined, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOptions(owner, routedOptions);

        if (resolvedOptions === null) return undefined;

        return getEditorRuntime(owner).elementReadOnly(
          resolvedOptions
        ) as ReturnType<EditorStateNodesApi<V>['elementReadOnly']>;
      })
    ),
    entries: wrapGen(<T extends PliteNode>(options = {}) =>
      readAtOptionsTargetGenerator(owner, options, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOrSpanOptions(
          owner,
          routedOptions
        );

        if (resolvedOptions === null) return [];
        const safeOptions = confineMatch(resolvedOptions);

        return withOptionsRootGenerator(
          owner,
          safeOptions,
          () => {
            if (!hasReadableNodeCollection(owner, safeOptions)) return [];
            const iter = getNodes(
              owner as unknown as Editor,
              safeOptions
            ) as Iterable<[T, Path]>;

            return lensSession ? confineIterable(iter) : iter;
          },
          {
            selectionFallback: usesImplicitSelectionLocation(safeOptions),
          }
        );
      })
    ),
    find: findNode as EditorStateNodesApi<V>['find'],
    first: wrapRead(
      (target: NodeTarget) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          withLocationRootRead(owner, at, () =>
            confineEntry(readNodeFirst(owner, at))
          )
        ) as ReturnType<EditorStateNodesApi<V>['first']>
    ),
    get: wrapRead(((
      target: NodeTarget,
      options: EditorNodeGetOptions<PliteNode> = {}
    ) =>
      readAtNodeTarget(owner, target, undefined, (at) =>
        withLocationRootRead(owner, at, () => {
          const entry = confineEntry(readNodeEntry<PliteNode>(owner, at));
          const match = normalizeCallerMatch(
            owner,
            options.type,
            options.match
          );

          if (!entry) return undefined;

          return !match || match(entry[0], entry[1]) ? entry : undefined;
        })
      )) as EditorStateNodesApi<V>['get']),
    isContent: (node: import('../interfaces/node').Node) =>
      isEditorContent(owner, node),
    isEmpty: (element: import('../interfaces/element').Element) =>
      getEditorRuntime(owner).isEmpty(element),
    isSelectable: (element: import('../interfaces/node').Node) =>
      isEditorNodeSelectable(owner, element),
    last: wrapRead(
      (target: NodeTarget, options = {}) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          confineEntry(getEditorRuntime(owner).last(at, options))
        ) as ReturnType<EditorStateNodesApi<V>['last']>
    ),
    leaf: wrapRead(
      (target: NodeTarget, options: EditorLeafOptions = {}) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          withLocationRootRead(owner, at, () =>
            readNodeLeaf(owner, at, options)
          )
        ) as ReturnType<EditorStateNodesApi<V>['leaf']>
    ),
    levels: wrapGen(<T extends PliteNode>(options = {}) =>
      readAtOptionsTargetGenerator(owner, options, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOptions(owner, routedOptions);

        if (resolvedOptions === null) return [];
        const safeOptions = confineMatch(resolvedOptions);

        if (!hasReadableNodeCollection(owner, safeOptions)) return [];
        const iter = getEditorRuntime(owner).levels(safeOptions) as Iterable<
          [T, Path]
        >;

        return lensSession ? confineIterable(iter) : iter;
      })
    ),
    next: wrapRead(((options = {}) =>
      readAtOptionsTarget(owner, options, undefined, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOptions(owner, routedOptions);

        if (resolvedOptions === null) return undefined;
        const safeOptions = confineMatch(resolvedOptions);

        return confineEntry(
          (hasReadableNodeCollection(owner, safeOptions)
            ? getEditorRuntime(owner).next(safeOptions)
            : undefined) as [PliteNode, Path] | undefined
        );
      })) as EditorStateNodesApi<V>['next']),
    parent: wrapRead(((target: NodeTarget, options: EditorParentOptions = {}) =>
      readAtNodeTarget(owner, target, undefined, (at) =>
        withLocationRootRead(owner, at, () => {
          const entry = confineEntry(readNodeParent(owner, at, options));
          const match = normalizeCallerMatch(
            owner,
            options.type,
            options.match
          );

          if (!entry) return undefined;

          return !match || match(entry[0], entry[1]) ? entry : undefined;
        })
      )) as EditorStateNodesApi<V>['parent']),
    path: wrapRead((target: NodeTarget, options: EditorPathOptions = {}) => {
      const id = elementIdOf(target);
      const holder = id === undefined ? null : lookupElementId(owner, id);
      const at =
        id === undefined
          ? resolveNodeTargetLocation(owner, target as TextTarget)
          : holder?.root === getCurrentChildrenRoot(owner)
            ? holder.path
            : undefined;

      if (!at) return undefined;

      return withLocationRootRead(owner, at, () =>
        readNodePath(owner, at, options)
      );
    }),
    previous: wrapRead(((options = {}) =>
      readAtOptionsTarget(owner, options, undefined, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOptions(owner, routedOptions);

        if (resolvedOptions === null) return undefined;
        const safeOptions = confineMatch(resolvedOptions);

        return confineEntry(
          (hasReadableNodeCollection(owner, safeOptions)
            ? getEditorRuntime(owner).previous(safeOptions)
            : undefined) as [PliteNode, Path] | undefined
        );
      })) as EditorStateNodesApi<V>['previous']),
    revision: scope
      ? (id: string) => {
          if (lensSession) {
            const snap = readLensSnapForScope(owner, scope);

            return readStoredElementRevision(
              owner,
              id,
              scope.root,
              snap.document
            );
          }

          return readScope
            ? readStoredElementRevision(owner, id, scope.root, viewDocument)
            : withEditorRootChildren(owner, scope.root, () =>
                readStoredElementRevision(
                  owner,
                  id,
                  getCurrentChildrenRoot(owner)
                )
              );
        }
      : (id: string) =>
          readStoredElementRevision(owner, id, getCurrentChildrenRoot(owner)),
    some: (options = {}) => findNode(options) !== undefined,
    toArray: wrapRead(((options = {}) => {
      const entries = readNodesToArray(confineMatch(options));

      return lensSession
        ? entries.map((entry) => confineDefinedEntry(entry))
        : entries;
    }) as EditorStateNodesApi<V>['toArray']),
    void: wrapRead((options = {}) =>
      readAtOptionsTarget(owner, options, undefined, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOptions(owner, routedOptions);

        if (resolvedOptions === null) return undefined;

        return getEditorRuntime(owner).void(resolvedOptions) as ReturnType<
          EditorStateNodesApi<V>['void']
        >;
      })
    ),
  });
};
