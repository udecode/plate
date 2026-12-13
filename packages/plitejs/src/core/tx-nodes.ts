import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorReplaceChildrenOptions,
  EditorTransactionBlocksApi,
  EditorTransactionNodesApi,
  NamedRootKey,
  NodeKey,
  NodeTarget,
  Selection,
  Value,
} from '../interfaces/editor';
import {
  type Element,
  ElementApi,
  type ElementIn,
  type ElementOrTextIn,
} from '../interfaces/element';
import { type Location, LocationApi } from '../interfaces/location';
import {
  type Descendant,
  NodeApi,
  type NodeEntry,
  type NodeIn,
  type NodeMatch,
  type NodeProps,
  type NodeTypeSelector,
  type Node as PliteNode,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import type { SchemaPropertyHandle } from '../interfaces/schema';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import type {
  BlockDuplicateOptions,
  NodeDuplicateOptions,
  NodeInsertNodesOptions,
  NodeMoveNodesOptions,
  NodeUnsetNodesOptions,
} from '../interfaces/transforms/node';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import { insertNodes } from '../transforms-node/insert-nodes';
import { liftNodes } from '../transforms-node/lift-nodes';
import { mergeNodes } from '../transforms-node/merge-nodes';
import { moveNodes } from '../transforms-node/move-nodes';
import { removeNodes } from '../transforms-node/remove-nodes';
import {
  replaceChildSplices,
  replaceChildren,
} from '../transforms-node/replace-children';
import {
  NON_SETTABLE_NODE_PROPERTIES,
  setNodes,
} from '../transforms-node/set-nodes';
import { splitNodes } from '../transforms-node/split-nodes';
import { unsetNodes } from '../transforms-node/unset-nodes';
import { unwrapNodes } from '../transforms-node/unwrap-nodes';
import { wrapNodes } from '../transforms-node/wrap-nodes';
import type { MaximizeMode } from '../types/types';
import { ContentSlice } from './content-slice';
import { namesContentRoot } from './content-slice-roots';
import { getCurrentSelection } from './draft-selection';
import {
  editorCommands,
  type RemoveNodesCommand,
  type SetNodesCommand,
} from './editor-commands';
import { projectEditorExportSlice } from './editor-read-execution';
import { getEditorSchema, runRuntimeCreateEditorView } from './editor-runtime';
import {
  getInsertRemainingLength,
  limitNodeInsert,
  limitSliceToLength,
} from './insert-limit';
import { renewCopy, restoreDroppedNames } from './landed-names';
import { readLanding } from './landing';
import { normalizeNodeUnsetInput } from './node-property-mutation';
import { hasReadOnlyAncestorOrOwner } from './non-writable';
import {
  getActiveDocumentChangeBuilder,
  getActiveUpdateRoot,
  getNodeSelectionRoot,
  getTransactionSpecContext,
  lowerEditorElementType,
} from './owner-store';
import { MAIN_ROOT_KEY, toInternalRoot } from './public-root';
import { defineSemanticUpdateMethod } from './semantic-update-method';
import {
  createCheckedSliceSpec,
  discardReplacedNodeKeys,
  materializeContentSliceRoots,
} from './slice-fit';
import { renewContentSlice } from './slice-identities';
import { readSliceLanding } from './slice-landing';
import { getChildren } from './state-live-queries';
import { getNodeKey } from './state-snapshots';
import {
  hasLocationPath,
  inCallerScope,
  normalizeCallerMatch,
  runInTargetRoot,
  runWithMutationRoot,
} from './state-target-routing';
import { getStateView } from './state-view';
import { applyTransactionSpec } from './transaction-spec';
import type { TxExecContext } from './tx-context';
import { getViewPresentation } from './view-presentation';
import { hasViewSelection } from './view-scope';

export const createTxNodesAndBlocksApi = <V extends Value>(
  ctx: TxExecContext<V>
): Readonly<{
  blocks: EditorTransactionBlocksApi<V>;
  nodes: EditorTransactionNodesApi<V>;
}> => {
  const {
    assertActive,
    lens,
    owner: editor,
    ownerState: state,
    runActive,
    runNodeTargetMutation,
    runRootScoped,
    runTargetMutation,
    state: viewState,
  } = ctx;

  if (lens) {
    return {
      blocks: lens.blocks,
      nodes: Object.freeze({
        ...viewState.nodes,
        byId: (id: string) => runActive(() => viewState.nodes.byId(id)),
        revision: (id: string) => runActive(() => viewState.nodes.revision(id)),
        ...lens.nodes,
      }),
    };
  }

  const writeBlockProps = (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    unset: readonly string[],
    voids?: boolean
  ) => {
    if (unset.length > 0) unsetNodes(editor, unset, { at: path, voids });
    setNodes(editor, props as Partial<NodeProps<NodeIn<V>>>, {
      at: path,
      voids,
    });
  };
  const canApplyBlockProps = (
    path: Path,
    root: string,
    props: Readonly<Record<string, unknown>>,
    unset: readonly string[] = []
  ) => {
    const entry = state.nodes.get(path);

    if (!entry || !ElementApi.isElement(entry[0])) return false;

    const candidate: Record<string, unknown> = { ...entry[0] };

    for (const key of unset) {
      if (!NON_SETTABLE_NODE_PROPERTIES.has(key)) delete candidate[key];
    }
    for (const [key, value] of Object.entries(props)) {
      if (NON_SETTABLE_NODE_PROPERTIES.has(key)) continue;
      if (value == null) delete candidate[key];
      else candidate[key] = value;
    }

    const parent = state.nodes.parent(path)?.[0];

    return getEditorSchema(editor).canContainAt(
      ElementApi.isElement(parent) ? parent : null,
      candidate as Element,
      path.at(-1) ?? 0,
      root
    );
  };
  const applyBlockPatches = (
    patches: ReadonlyArray<{
      path: Path;
      props: Readonly<Record<string, unknown>>;
      unset: readonly string[];
    }>,
    root: string,
    voids?: boolean
  ) => {
    if (
      !patches.every(({ path, props, unset }) =>
        canApplyBlockProps(path, root, props, unset)
      )
    ) {
      return false;
    }
    for (const { path, props, unset } of patches) {
      writeBlockProps(path, props, unset, voids);
    }
    return true;
  };
  /**
   * Each block's patch that converts it to its slot's default, or `null` when
   * any block has no default it can become. `keys` other than `type` and
   * `children` are dropped before the type change keeps properties, so the
   * default supplies them, and unset when the default does not.
   */
  const prepareBlockResets = (
    paths: readonly Path[],
    root: string,
    keys: readonly string[]
  ) => {
    const schema = getEditorSchema(editor);
    const patches = paths.map((path) => {
      const entry = state.nodes.get(path);

      if (!entry || !ElementApi.isElement(entry[0])) return null;
      const element = {
        ...Object.fromEntries(
          Object.entries(entry[0]).filter(([key]) => !keys.includes(key))
        ),
        children: entry[0].children,
        type: entry[0].type,
      };
      const props = schema.elementPropertiesForResetAt(element, path, root);

      return (
        props && {
          path,
          props,
          unset: keys.filter(
            (key) => key !== 'type' && !Object.hasOwn(props, key)
          ),
        }
      );
    });

    return patches.every(
      (patch): patch is NonNullable<typeof patch> => patch !== null
    )
      ? patches
      : null;
  };
  const resetBlocks: EditorTransactionBlocksApi<V>['reset'] = (options) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;
      const keys =
        options?.unset === undefined
          ? []
          : [
              normalizeNodeUnsetInput(
                options.unset,
                (property) => state.schema.property(property)?.key
              ),
            ].flat();
      const blockPaths = state.nodes
        .blocks(resolvedOptions)
        .map(([, path]) => path);

      if (
        blockPaths.length === 0 ||
        blockPaths.some((path) =>
          hasReadOnlyAncestorOrOwner(editor, path, root)
        )
      ) {
        return false;
      }

      const patches = prepareBlockResets(blockPaths, root, keys);

      return !!patches && applyBlockPatches(patches, root);
    }) ?? false;
  const toggleBlock = defineSemanticUpdateMethod<
    EditorTransactionBlocksApi<V>['toggle']
  >(
    (props, { at: explicitAt, voids, wrap } = {}) => {
      assertActive();
      const rawAt = explicitAt ?? getCurrentSelection(editor) ?? undefined;
      if (!rawAt) return false;
      const at = SelectionApi.isRecord(rawAt)
        ? undefined
        : SelectionApi.isMultiRange(rawAt)
          ? rawAt.ranges[rawAt.primaryIndex]
          : SelectionApi.isGrid(rawAt)
            ? (() => {
                const grid = state.selection.grid(rawAt);

                return grid
                  ? SelectionApi.nodes(grid.cellPaths, {
                      anchorPath: grid.anchorCellPath,
                      focusPath: grid.focusCellPath,
                      mode: 'block',
                      ...(grid.root === undefined ? {} : { root: grid.root }),
                    })
                  : undefined;
              })()
            : rawAt;
      if (!at) return false;
      return runInTargetRoot(
        editor,
        at,
        (selection) =>
          getNodeSelectionRoot(
            editor,
            selection,
            explicitAt === undefined ? 'stored' : 'target'
          ),
        (routedTarget, targetRoot) => {
          const root = targetRoot ?? MAIN_ROOT_KEY;
          const selectedBlockPaths = state.nodes
            .blocks({ at: routedTarget, voids })
            .map(([, path]) => path);

          if (
            selectedBlockPaths.length === 0 ||
            selectedBlockPaths.some((path) =>
              hasReadOnlyAncestorOrOwner(editor, path, root)
            )
          ) {
            return false;
          }

          const propsMatch = (node: PliteNode) =>
            NodeApi.isElement(node) && ElementApi.matches(node, props);
          const isActive = wrap
            ? selectedBlockPaths.some((path) =>
                state.nodes.some({ at: path, match: propsMatch, voids })
              )
            : selectedBlockPaths.some((path) => {
                const entry = state.nodes.get(path);

                return !!entry && propsMatch(entry[0]);
              });

          if (!wrap) {
            const before =
              getActiveDocumentChangeBuilder(editor).changeRevision;
            const patches = isActive
              ? prepareBlockResets(selectedBlockPaths, root, Object.keys(props))
              : selectedBlockPaths.map((path) => ({
                  path,
                  props,
                  unset: [],
                }));
            const applied =
              !!patches && applyBlockPatches(patches, root, voids);

            return (
              applied &&
              getActiveDocumentChangeBuilder(editor).changeRevision !== before
            );
          }

          const before = getActiveDocumentChangeBuilder(editor).changeRevision;

          if (isActive) {
            for (const path of selectedBlockPaths.toReversed()) {
              if (state.nodes.some({ at: path, match: propsMatch, voids })) {
                unwrapNodes(editor, { at: path, match: propsMatch, voids });
              }
            }

            return (
              getActiveDocumentChangeBuilder(editor).changeRevision !== before
            );
          }

          const runs: Array<[Path, ...Path[]]> = [];

          for (const path of selectedBlockPaths.toSorted(PathApi.compare)) {
            const run = runs.at(-1);
            const last = run?.at(-1);

            if (run && last && PathApi.equals(PathApi.next(last), path)) {
              run.push(path);
            } else {
              runs.push([path]);
            }
          }

          const schema = getEditorSchema(editor);
          const allowed = runs.every((run) => {
            const children = run.map((path) => state.nodes.get(path)?.[0]);

            if (!children.every((node) => ElementApi.isElement(node))) {
              return false;
            }

            const [first] = run;
            const parent = state.nodes.parent(first)?.[0];

            return schema.canWrapChildren(
              ElementApi.isElement(parent) ? parent : null,
              { ...props, children },
              first.at(-1) ?? 0,
              root
            );
          });

          if (!allowed) return false;

          for (const run of runs.toReversed()) {
            wrapNodes(editor, { ...props, children: [] } as ElementIn<V>, {
              at: PathApi.parent(run[0]),
              match: (_node, path) =>
                run.some((member) => PathApi.equals(member, path)),
              voids,
            });
          }

          return (
            getActiveDocumentChangeBuilder(editor).changeRevision !== before
          );
        },
        false
      );
    },
    (command, [props, options]) =>
      command(editorCommands.toggleBlock, { options, props })
  );
  const duplicateNodes = (
    entries: ReadonlyArray<NodeEntry<ElementOrTextIn<V>>>,
    options: NodeDuplicateOptions = {},
    redirectLanding = false
  ) => {
    if (entries.length === 0) return;

    const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;
    const lastEntry = getDefined(entries.at(-1));
    let insertPath = PathApi.next(lastEntry[1]);
    const lastKey =
      redirectLanding && NodeApi.isElement(lastEntry[0])
        ? state.key(lastEntry[1])
        : null;

    if (lastKey) {
      const defaultEdge = { edge: 'after' as const, key: lastKey };
      const placement = getTransactionSpecContext(editor)?.placement;
      const landingRoot = root === MAIN_ROOT_KEY ? undefined : root;
      const editorPresentation = getViewPresentation(ctx.editor);
      const activePresentation =
        placement && placement !== 'base' ? placement : editorPresentation;
      const resolvedEdge = readLanding(
        editor,
        {
          edge: 'after',
          from: ctx.editor,
          intent: 'copy',
          payload: {
            kind: 'nodes',
            nodes: entries.map(([node]) => node),
            parentKeys: entries.map(([, path]) =>
              path.length > 1 ? state.key(PathApi.parent(path)) : null
            ),
          },
          relation: 'document',
          target: lastEntry as NodeEntry<Element>,
        },
        defaultEdge,
        landingRoot === ctx.editor.read.view.root() &&
          activePresentation === editorPresentation
          ? ctx.editor
          : () =>
              runRuntimeCreateEditorView(
                ctx.editor,
                landingRoot === undefined ? {} : { root: landingRoot },
                activePresentation
              )
      );
      const landedTarget =
        resolvedEdge.key !== lastKey || resolvedEdge.edge !== 'after'
          ? state.nodes.get(resolvedEdge.key)
          : undefined;

      if (landedTarget) {
        insertPath =
          resolvedEdge.edge === 'before'
            ? landedTarget[1]
            : PathApi.next(landedTarget[1]);
      }
    }
    if (hasReadOnlyAncestorOrOwner(editor, PathApi.parent(insertPath), root)) {
      return;
    }

    const roots: Record<string, readonly Descendant[]> = {};
    const visited = new Set<string>();
    const document = getActiveDocumentChangeBuilder(editor)
      .value as EditorDocumentValue;
    const collect = (nodes: readonly Descendant[]) => {
      for (const node of nodes) {
        if (!NodeApi.isElement(node)) continue;

        for (const { root: ownedRoot } of getEditorSchema(
          editor
        ).getElementOwnedRoots(node)) {
          if (visited.has(ownedRoot)) continue;
          const children = readNamedRootChildren(document.roots, ownedRoot);

          if (!children) continue;
          visited.add(ownedRoot);
          roots[ownedRoot] = children;
          collect(children);
        }
        collect(node.children);
      }
    };
    const schema = getEditorSchema(editor);
    const source = entries.map(([node, path]) =>
      schema.carryNodeAt(node, path, root)
    );

    collect(source);
    for (const [name, children] of Object.entries(roots)) {
      roots[name] = schema.carryChildren(children, name);
    }
    const scope = root === MAIN_ROOT_KEY ? {} : { root };
    const exported = projectEditorExportSlice(
      editor,
      ContentSlice.fromJSON({
        content: source,
        openEnd: 0,
        openStart: 0,
        ...(Object.keys(roots).length > 0 ? { roots } : {}),
      }),
      {
        at: SelectionApi.nodes(
          entries.map(([, path]) => path) as [Path, ...Path[]],
          { mode: 'block', ...scope }
        ),
      }
    );
    const renewed = renewCopy(editor, exported);
    const copy = renewed?.slice ?? exported;
    const limited = limitSliceToLength(
      copy,
      getInsertRemainingLength(getStateView(editor), { at: insertPath })
    );

    if (limited.content.length === 0) return;
    const landed = readSliceLanding(editor, {
      intent: 'copy',
      slice: limited,
      source: copy,
      target: { kind: 'beside', ...scope },
    });
    const { slice } = renewContentSlice(
      editor,
      ContentSlice.fromJSON<V>(landed.slice),
      root
    );

    const parentPath = PathApi.parent(insertPath);
    const insertIndex = getDefined(insertPath.at(-1));
    const content = slice.content.map((node, offset) => {
      const at = parentPath.concat(insertIndex + offset);

      return NodeApi.isElement(node)
        ? schema.placeElementAt(node, { at, root })
        : node;
    });

    if (!content.every((node) => node !== null)) return;

    const insertOptions = { ...options, at: insertPath };

    if (!renewed && !slice.roots && !namesContentRoot(editor, slice.content)) {
      ctx
        .getTxRecord()
        .nodes.insert(content as Array<ElementOrTextIn<V>>, insertOptions);
      return;
    }
    const spec = createCheckedSliceSpec(
      editor,
      (transaction) => {
        transaction.nodes.insert(
          content as Array<ElementOrTextIn<V>>,
          insertOptions
        );
        materializeContentSliceRoots(editor, slice);

        return true;
      },
      () => {
        if (renewed) restoreDroppedNames(editor, renewed);
      }
    );

    if (spec) applyTransactionSpec(editor, spec);
  };
  const duplicateBlocks = ((
    inputOptions: BlockDuplicateOptions & {
      at?: NodeSelection | NodeTarget;
    } = {}
  ) => {
    const {
      at: explicitAt,
      hanging,
      match,
      mode,
      select: innerSelect,
      type,
      voids,
    } = inputOptions;
    assertActive();
    if (
      explicitAt === undefined &&
      ctx.scope &&
      !hasViewSelection(editor, ctx.scope)
    ) {
      return;
    }
    const rawAt = explicitAt ?? getCurrentSelection(editor) ?? undefined;

    if (!rawAt) return;
    const at = SelectionApi.isRecord(rawAt)
      ? undefined
      : SelectionApi.isMultiRange(rawAt)
        ? rawAt.ranges[rawAt.primaryIndex]
        : SelectionApi.isGrid(rawAt)
          ? (() => {
              const grid = state.selection.grid(rawAt);

              return grid
                ? SelectionApi.nodes(grid.cellPaths, {
                    anchorPath: grid.anchorCellPath,
                    focusPath: grid.focusCellPath,
                    mode: 'block',
                    ...(grid.root === undefined ? {} : { root: grid.root }),
                  })
                : undefined;
            })()
          : rawAt;

    if (!at) return;
    runRootScoped(() =>
      runInTargetRoot(
        editor,
        at,
        (selection) =>
          getNodeSelectionRoot(
            editor,
            selection,
            explicitAt === undefined ? 'stored' : 'target'
          ),
        (routedTarget) => {
          const nodeSelection = SelectionApi.isNode(routedTarget)
            ? routedTarget
            : null;
          const targetAt = nodeSelection ? null : (routedTarget as Location);
          const blockMatch = normalizeCallerMatch(editor, type, match);

          const matchesBlock = (node: PliteNode, path: Path) =>
            NodeApi.isElement(node) &&
            state.schema.isBlock(node) &&
            (!blockMatch || blockMatch(node, path));
          const entries = nodeSelection
            ? nodeSelection.paths.reduce<Array<NodeEntry<Element>>>(
                (all, path) => {
                  const exact = state.nodes.get(path);
                  const block =
                    exact &&
                    NodeApi.isElement(exact[0]) &&
                    state.schema.isBlock(exact[0])
                      ? (exact as NodeEntry<Element>)
                      : state.nodes.block({ at: path });

                  if (
                    block &&
                    matchesBlock(block[0], block[1]) &&
                    !all.some(([, candidate]) =>
                      PathApi.equals(candidate, block[1])
                    )
                  ) {
                    all.push(block);
                  }

                  return all;
                },
                []
              )
            : targetAt
              ? LocationApi.isRange(targetAt)
                ? state.nodes.blocks({ at: targetAt, match, mode, type, voids })
                : (() => {
                    const entry = state.nodes.block({ at: targetAt });

                    return entry && matchesBlock(entry[0], entry[1])
                      ? [entry]
                      : [];
                  })()
              : [];

          duplicateNodes(
            entries as ReadonlyArray<NodeEntry<ElementOrTextIn<V>>>,
            {
              hanging,
              select: innerSelect,
              voids,
            },
            explicitAt === undefined
          );
        },
        undefined
      )
    );
  }) as EditorTransactionBlocksApi<V>['duplicate'];
  const insertBlocks: EditorTransactionBlocksApi<V>['insert'] = (
    nodes,
    { after, at, before, replaceEmpty, ...options } = {}
  ) => {
    if (
      [after, at, before].filter((target) => target !== undefined).length > 1
    ) {
      throw new TypeError(
        'tx.blocks.insert takes one of after, before and at.'
      );
    }
    if (
      replaceEmpty !== undefined &&
      (at !== undefined || before !== undefined)
    ) {
      throw new TypeError(
        'tx.blocks.insert: replaceEmpty applies only to an after landing.'
      );
    }
    if (Array.isArray(nodes) && nodes.length === 0) return undefined;

    const landAt = (slot: Path, replacedEmpty?: NodeEntry<Element>) => {
      const index = slot.at(-1);
      const parentPath = PathApi.parent(slot);
      const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;

      if (hasReadOnlyAncestorOrOwner(editor, parentPath, root)) {
        return undefined;
      }
      const childCount = () => {
        if (parentPath.length === 0) return getChildren(editor).length;
        const parent = state.nodes.get(parentPath)?.[0];
        return NodeApi.isElement(parent) ? parent.children.length : -1;
      };
      const count = childCount();

      if (index === undefined || index > count) {
        throw new Error(
          `Cannot insert blocks at [${slot.join(
            ', '
          )}]: its parent has no such slot.`
        );
      }

      const limited = limitNodeInsert(getStateView(editor), nodes, {
        at: slot,
      });
      const fit = Array.isArray(limited) ? limited : limited ? [limited] : [];

      if (
        fit.length === 0 ||
        !getEditorSchema(editor).canPlaceAtPath(slot, fit, {
          removing: replacedEmpty ? [getDefined(replacedEmpty[1].at(-1))] : [],
          root: getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY,
        })
      ) {
        return undefined;
      }
      ctx.getTxRecord().nodes.insert(fit, { ...options, at: slot });

      const landed = childCount() - count;

      if (landed <= 0) return undefined;

      const keys = Array.from({ length: landed }, (_, offset) =>
        getDefined(getNodeKey(editor, [...parentPath, index + offset]))
      ) as [NodeKey, ...NodeKey[]];

      if (replacedEmpty) removeNodes(editor, { at: replacedEmpty[1] });

      return keys;
    };
    const blockAt = (target: Location, edge: 'end' | 'start') =>
      hasLocationPath(editor, target)
        ? state.nodes.block({
            at: LocationApi.isRange(target)
              ? state.points[edge](target)
              : target,
          })
        : undefined;
    const landAfter = (block: NodeEntry<Element>) =>
      landAt(
        PathApi.next(block[1]),
        replaceEmpty &&
          NodeApi.isText(block[0].children[0]) &&
          !state.schema.isReadOnly(block[0]) &&
          state.nodes.isEmpty(block[0])
          ? block
          : undefined
      );

    if (at !== undefined) {
      if (!LocationApi.isPath(at)) {
        throw new TypeError('tx.blocks.insert takes a path for at.');
      }

      return runTargetMutation({ at }, (resolvedOptions) =>
        resolvedOptions?.at && LocationApi.isPath(resolvedOptions.at)
          ? landAt(resolvedOptions.at)
          : undefined
      );
    }

    if (before !== undefined) {
      return runTargetMutation({ at: before }, (resolvedOptions) => {
        const targetAt = resolvedOptions?.at;
        const block = targetAt && blockAt(targetAt, 'start');

        return block ? landAt(block[1]) : undefined;
      });
    }

    if (
      after === undefined &&
      ctx.scope &&
      !hasViewSelection(editor, ctx.scope)
    ) {
      return undefined;
    }

    const target = after ?? getCurrentSelection(editor) ?? undefined;

    if (!target) {
      return runRootScoped(() => landAt([getChildren(editor).length]));
    }

    if (SelectionApi.isNode(target)) {
      const last = target.paths.at(-1);

      if (!last) return undefined;
      return runRootScoped(() =>
        runWithMutationRoot(
          editor,
          getNodeSelectionRoot(
            editor,
            target,
            after === undefined ? 'stored' : 'target'
          ),
          () => {
            const block = blockAt(last, 'end');

            return block ? landAfter(block) : undefined;
          }
        )
      );
    }

    if (SelectionApi.isRecord(target)) return undefined;

    const resolvedTarget = SelectionApi.isMultiRange(target)
      ? target.ranges[target.primaryIndex]
      : SelectionApi.isGrid(target)
        ? target.focusCellPath
        : target;

    return runTargetMutation({ at: resolvedTarget }, (resolvedOptions) => {
      const targetAt = resolvedOptions?.at;
      const block = targetAt && blockAt(targetAt, 'end');

      return block ? landAfter(block) : undefined;
    });
  };
  const applyTransactionNodeSet = (
    props: Partial<NodeProps<NodeIn<V>>>,
    options?: { at?: NodeSelection | NodeTarget }
  ) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      setNodes(editor, props, resolvedOptions);
    });
  const lowerCommandNodeOptions = <
    TOptions extends
      | {
          split?: boolean | { type?: NodeTypeSelector };
          type?: NodeTypeSelector;
        }
      | undefined,
  >(
    options: TOptions
  ): TOptions => {
    if (!options) return options;

    const { split, type } = options;
    const loweredType =
      type === undefined || typeof type === 'string'
        ? type
        : (lowerEditorElementType(editor, type) as NodeTypeSelector);
    const splitObject =
      typeof split === 'object' && split !== null ? split : undefined;
    const splitType = splitObject?.type;
    const loweredSplitType =
      splitType === undefined || typeof splitType === 'string'
        ? splitType
        : (lowerEditorElementType(editor, splitType) as NodeTypeSelector);

    if (loweredType === type && loweredSplitType === splitType) {
      return options;
    }

    return {
      ...options,
      ...(loweredType !== type && { type: loweredType }),
      ...(loweredSplitType !== splitType &&
        splitObject && { split: { ...splitObject, type: loweredSplitType } }),
    };
  };
  const setTransactionNodes = defineSemanticUpdateMethod<
    EditorTransactionNodesApi<V>['set']
  >(applyTransactionNodeSet, (command, [props, options]) =>
    command(editorCommands.setNodes, {
      options: lowerCommandNodeOptions(options) as SetNodesCommand['options'],
      props,
    })
  );
  const setTransactionBlocks = ((
    inputProps:
      | Partial<Element>
      | ((node: Readonly<Element>) => Partial<Element>),
    options?: {
      at?: NodeSelection | NodeTarget;
      match?: NodeMatch<Element>;
      mode?: MaximizeMode;
      type?: NodeTypeSelector;
      voids?: boolean;
    }
  ) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      const readProps =
        typeof inputProps === 'function'
          ? inCallerScope(editor, inputProps)
          : () => inputProps;
      const entries = state.nodes
        .blocks(resolvedOptions)
        .map(([node, path]) => ({ node, path, props: readProps(node) }));
      const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;

      if (
        entries.length === 0 ||
        entries.some(({ path }) =>
          hasReadOnlyAncestorOrOwner(editor, path, root)
        ) ||
        !entries.every(({ path, props }) =>
          canApplyBlockProps(path, root, props)
        )
      ) {
        return false;
      }

      if (entries.every(({ node, props }) => ElementApi.matches(node, props))) {
        return false;
      }

      const before = getActiveDocumentChangeBuilder(editor).changeRevision;

      for (const { path, props } of entries) {
        setNodes(editor, props as Partial<NodeProps<NodeIn<V>>>, {
          ...resolvedOptions,
          at: path,
        });
      }
      return getActiveDocumentChangeBuilder(editor).changeRevision !== before;
    }) ?? false) as EditorTransactionBlocksApi<V>['set'];
  const unsetTransactionNodes = ((
    props: string | readonly string[] | SchemaPropertyHandle,
    options?: NodeUnsetNodesOptions<NodeIn<V>>
  ) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      unsetNodes(
        editor,
        normalizeNodeUnsetInput(
          props,
          (property) => state.schema.property(property)?.key
        ),
        resolvedOptions
      );
    })) as EditorTransactionNodesApi<V>['unset'];
  const replaceNode: EditorTransactionNodesApi<V>['replace'] = (
    nodes,
    options
  ) =>
    runTargetMutation(options, (resolved) => {
      const at = resolved?.at;

      if (!at || !LocationApi.isPath(at)) return false;

      if (at.length === 0) {
        throw new Error('Cannot replace the editor root.');
      }

      const replacedNode = NodeApi.get(editor, at);
      const replacements = Array.isArray(nodes) ? nodes : [nodes];
      const parentPath = PathApi.parent(at);
      const index = getDefined(at.at(-1));
      const parent = state.nodes.get(parentPath)?.[0];

      if (
        replacements.length === 1 &&
        !getEditorSchema(editor).canContainAt(
          ElementApi.isElement(parent) ? parent : null,
          replacements[0],
          index,
          getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY
        )
      ) {
        return false;
      }

      discardReplacedNodeKeys(editor, [[replacedNode, at]]);

      const newSelection =
        options.select && replacements.length > 0
          ? (() => {
              const lastNode = getDefined(replacements.at(-1));
              const [lastText, relativePath] = NodeApi.last(lastNode, []);

              if (!NodeApi.isText(lastText)) {
                throw new Error('Cannot select a replacement with no text.');
              }

              const point = {
                offset: lastText.text.length,
                path: [
                  ...parentPath,
                  index + replacements.length - 1,
                  ...relativePath,
                ],
              };

              return SelectionApi.text({ anchor: point, focus: point });
            })()
          : undefined;

      const before = getActiveDocumentChangeBuilder(editor).changeRevision;

      replaceChildren(editor, replacements, {
        at: parentPath,
        count: 1,
        index,
        newSelection,
      });

      return getActiveDocumentChangeBuilder(editor).changeRevision !== before;
    }) ?? false;
  const replaceChildrenNodes = ((
    arg: readonly unknown[],
    options?: Record<string, unknown>
  ) => {
    if (!options || !('at' in options)) {
      const batch = options as
        | { newSelection?: Selection | null; root?: NamedRootKey }
        | undefined;
      const splices = arg as ReadonlyArray<
        Readonly<{
          at: Path;
          children: ReadonlyArray<ElementOrTextIn<V>>;
          count?: number;
          index?: number;
        }>
      >;
      const run = () =>
        replaceChildSplices(editor, splices, {
          newSelection: batch?.newSelection,
        });

      if (batch?.root !== undefined) {
        assertActive();
        runRootScoped(() =>
          runWithMutationRoot(editor, toInternalRoot(batch.root), run)
        );
      } else {
        ctx.runImplicitSelectionMutation({ at: splices[0]?.at }, run);
      }
      return;
    }

    const single = options as EditorReplaceChildrenOptions;
    const children = arg as ReadonlyArray<ElementOrTextIn<V>>;

    if (single.root !== undefined) {
      const { root, ...pathOptions } = single;

      assertActive();
      runRootScoped(() =>
        runWithMutationRoot(editor, toInternalRoot(root), () => {
          replaceChildren(editor, children, pathOptions);
        })
      );
      return;
    }

    runTargetMutation(single, (resolvedOptions) => {
      const at = resolvedOptions?.at;

      if (!at || !LocationApi.isPath(at)) return;
      replaceChildren(editor, children, { ...single, at });
    });
  }) as EditorTransactionNodesApi<V>['replaceChildren'];

  const blocks = Object.freeze({
    duplicate: duplicateBlocks,
    insert: insertBlocks,
    reset: resetBlocks,
    set: setTransactionBlocks,
    toggle: toggleBlock,
  });

  const nodes = Object.freeze({
    ...viewState.nodes,
    byId: (id: string) => runActive(() => viewState.nodes.byId(id)),
    revision: (id: string) => runActive(() => viewState.nodes.revision(id)),
    insert: defineSemanticUpdateMethod<EditorTransactionNodesApi<V>['insert']>(
      (nextNodes, options) =>
        runTargetMutation(options, (resolvedOptions) => {
          const runtimeOptions = resolvedOptions as
            | NodeInsertNodesOptions<PliteNode, NodeTypeSelector | undefined>
            | undefined;
          const limited = limitNodeInsert(
            getStateView(editor),
            nextNodes,
            runtimeOptions
          );

          if (!limited || (Array.isArray(limited) && limited.length === 0)) {
            return;
          }

          (
            insertNodes as (
              editor: Editor,
              nodes: Descendant | readonly Descendant[],
              options?: NodeInsertNodesOptions<
                PliteNode,
                NodeTypeSelector | undefined
              >
            ) => void
          )(editor, limited, runtimeOptions);
        }),
      (command, [nextNodes, options]) => {
        command(editorCommands.insertNodes, {
          nodes: nextNodes,
          options: lowerCommandNodeOptions(options) as
            | NodeInsertNodesOptions<PliteNode, NodeTypeSelector | undefined>
            | undefined,
        });
      }
    ),
    lift: (options?: { at?: NodeSelection | NodeTarget }) =>
      runNodeTargetMutation(options, (resolvedOptions) => {
        liftNodes(editor, resolvedOptions);
      }),
    merge: (options?: { at?: NodeSelection | NodeTarget }) =>
      runNodeTargetMutation(options, (resolvedOptions) => {
        mergeNodes(editor, resolvedOptions);
      }),
    move: (options: { at?: NodeSelection | NodeTarget; to: Path }) =>
      runNodeTargetMutation(options, (resolvedOptions) => {
        moveNodes(editor, resolvedOptions as NodeMoveNodesOptions);
      }),
    remove: defineSemanticUpdateMethod<EditorTransactionNodesApi<V>['remove']>(
      (options: { at?: NodeSelection | NodeTarget } | undefined) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          removeNodes(editor, resolvedOptions);
        }),
      (command, [options]) => {
        command(editorCommands.removeNodes, {
          options: lowerCommandNodeOptions(
            options
          ) as RemoveNodesCommand['options'],
        });
      }
    ),
    replace: replaceNode,
    replaceChildren: replaceChildrenNodes,
    set: setTransactionNodes,
    split: (options?: { at?: NodeTarget }) =>
      runTargetMutation(options, (resolvedOptions) => {
        splitNodes(editor, resolvedOptions);
      }),
    unset: unsetTransactionNodes,
    unwrap: (options?: { at?: NodeSelection | NodeTarget }) =>
      runNodeTargetMutation(options, (resolvedOptions) => {
        const before = getActiveDocumentChangeBuilder(editor).changeRevision;

        unwrapNodes(editor, resolvedOptions);

        return getActiveDocumentChangeBuilder(editor).changeRevision !== before;
      }) ?? false,
    wrap: (
      element: ElementIn<V>,
      options?: { at?: NodeSelection | NodeTarget }
    ) =>
      runNodeTargetMutation(options, (resolvedOptions) => {
        const at = resolvedOptions?.at;

        if (at && PathApi.isPath(at) && resolvedOptions?.match == null) {
          const entry = state.nodes.get(at);

          if (!entry || !ElementApi.isElement(entry[0])) return false;

          const parent = state.nodes.parent(at)?.[0];
          const wrapper = { ...element, children: [entry[0]] };
          const schema = getEditorSchema(editor);

          if (
            !schema.canWrapChildren(
              ElementApi.isElement(parent) ? parent : null,
              wrapper,
              at.at(-1) ?? 0,
              getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY
            )
          ) {
            return false;
          }
        }

        const before = getActiveDocumentChangeBuilder(editor).changeRevision;

        wrapNodes(editor, element, resolvedOptions);

        return getActiveDocumentChangeBuilder(editor).changeRevision !== before;
      }) ?? false,
  });

  return { blocks, nodes };
};
