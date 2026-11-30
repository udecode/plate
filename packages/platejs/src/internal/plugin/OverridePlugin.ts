import {
  createEditorView,
  editorCommands,
  editorReads,
  ElementApi,
  getEditorUpdateRoot,
  joinKeepsPrefixOccupant,
  MAIN_ROOT_KEY,
  NodeApi,
  PathApi,
  RangeApi,
  SelectionApi,
  withEditorUpdateRootScope,
  type Descendant,
  type Path,
  type Element,
} from '../../facade';
import type { AnyBasePlugin } from '../../lib/plugin/BasePlugin';
import { createPluginContext } from '../../lib/plugin/createPluginContext.internal';
import { definePlugin } from '../../lib/plugin/definePlugin';
import type { StructuralRuleState } from '../../lib/plugin/PluginDefinition';
import { failInvariant } from '../failInvariant';
import {
  getCompiledPlatePlugin,
  getCompiledPlatePluginByType,
  getPlateRuntime,
} from './compilePlateModel';
import type { StructuralRuleKey } from './plateRuntime';

type StructuralRuleValue = {
  'break.default': 'default' | 'deleteExit' | 'exit' | 'lineBreak' | 'none';
  'break.empty': 'default' | 'deleteExit' | 'exit' | 'lift' | 'none' | 'reset';
  'break.emptyLineEnd': 'default' | 'deleteExit' | 'exit';
  'break.splitReset': boolean;
  'delete.empty': 'default' | 'reset';
  'delete.start': 'default' | 'lift' | 'reset';
  'merge.removeEmpty': boolean;
  'normalize.removeEmpty': boolean;
};

/** Override the editor based on resolved Plate plugin node behavior. */
export const OverridePlugin = definePlugin('override', {}).extend(
  ({ editor }) => {
    const getRuleDecision = (plugin: AnyBasePlugin, key: StructuralRuleKey) => {
      const [family, action] = key.split('.') as [
        keyof typeof plugin.rules,
        string,
      ];
      const familyRules = plugin.rules[family] as
        | Record<string, unknown>
        | undefined;

      return familyRules?.[action];
    };
    const ruleRootViews = new Map<string, typeof editor>();
    const getRuleEditor = (root?: string) => {
      const effectiveRoot = root ?? getEditorUpdateRoot(editor);

      if (!effectiveRoot || effectiveRoot === MAIN_ROOT_KEY) return editor;

      let view = ruleRootViews.get(effectiveRoot);

      if (!view) {
        view = createEditorView(editor, { root: effectiveRoot });
        ruleRootViews.set(effectiveRoot, view);
      }

      return view;
    };

    const resolveStructuralRule = <TKey extends StructuralRuleKey>(
      key: TKey,
      node: Element,
      path: Path,
      state: StructuralRuleState,
      root?: string
    ): StructuralRuleValue[TKey] | undefined => {
      const ruleEditor = getRuleEditor(root);
      const evaluate = (): StructuralRuleValue[TKey] | undefined => {
        const typePlugin = getCompiledPlatePluginByType(editor, node.type);

        for (const name of getPlateRuntime(editor).pluginCache.rules[key]) {
          const plugin =
            getCompiledPlatePlugin(editor, name) ??
            failInvariant('Expected value to be defined');

          if (plugin.name === typePlugin?.name) continue;

          const decision = getRuleDecision(plugin, key);

          if (typeof decision !== 'function') continue;

          const value = Reflect.apply(decision, undefined, [
            {
              ...createPluginContext(ruleEditor, plugin),
              node,
              path,
              state,
            },
          ]) as StructuralRuleValue[TKey] | undefined;

          if (value !== undefined) return value;
        }

        if (!typePlugin) return undefined;

        const fallback = getRuleDecision(typePlugin, key);

        if (typeof fallback !== 'function') {
          return fallback as StructuralRuleValue[TKey] | undefined;
        }

        return Reflect.apply(fallback, undefined, [
          {
            ...createPluginContext(ruleEditor, typePlugin),
            node,
            path,
            state,
          },
        ]) as StructuralRuleValue[TKey] | undefined;
      };

      return root
        ? withEditorUpdateRootScope(editor, root, evaluate)
        : evaluate();
    };
    const shouldRemoveEmptyMergeTarget = (
      node: Element,
      path: Path,
      state: StructuralRuleState,
      root?: string
    ) =>
      resolveStructuralRule('merge.removeEmpty', node, path, state, root) ===
      true;

    return {
      commands: ({ around, handle }) => [
        around(editorCommands.insertBreak, ({ next, state }) => {
          const selection = state.selection();
          const block = selection
            ? state.nodes.block({ at: selection.focus })
            : undefined;

          if (!selection || !block) return next();

          const [blockNode, blockPath] = block;
          const selectionRoot = SelectionApi.root(selection);
          const blockTarget = selectionRoot ? state.key(blockNode) : blockPath;
          const runAction = (action: string | undefined) => {
            if (
              !action ||
              ![
                'none',
                'reset',
                'lineBreak',
                'lift',
                'exit',
                'deleteExit',
              ].includes(action) ||
              (action === 'lift' && blockPath.length === 0)
            ) {
              return null;
            }
            if (
              (action === 'exit' || action === 'deleteExit') &&
              !state.selection.isCollapsed()
            ) {
              return null;
            }

            let exitRefused = false;
            let liftRefused = false;
            let resetRefused = false;
            const transaction = state.transaction((tx) => {
              if (action === 'none') return;
              if (action === 'reset') {
                resetRefused = !tx.blocks.reset({ at: blockTarget });
                return;
              }
              if (action === 'lineBreak') {
                tx.break.insertSoft();
                return;
              }
              if (action === 'lift') {
                const beforeChildren =
                  selectionRoot && selectionRoot !== MAIN_ROOT_KEY
                    ? tx.root(selectionRoot)
                    : tx.children();
                tx.nodes.lift({ at: blockTarget });
                const afterChildren =
                  selectionRoot && selectionRoot !== MAIN_ROOT_KEY
                    ? tx.root(selectionRoot)
                    : tx.children();
                liftRefused = afterChildren === beforeChildren;
                return;
              }
              if (action === 'deleteExit') {
                tx.text.deleteBackward({ unit: 'character' });
              }

              exitRefused = !tx.break.exit();
            });

            if (resetRefused || liftRefused) return null;

            return exitRefused ? false : transaction;
          };

          if (state.selection.isCollapsed() && state.nodes.isEmpty(blockNode)) {
            const action = runAction(
              resolveStructuralRule(
                'break.empty',
                blockNode,
                blockPath,
                state,
                selectionRoot
              )
            );

            if (action !== null) return action;
          }

          if (
            state.selection.isCollapsed() &&
            !state.nodes.isEmpty(blockNode) &&
            state.points.isEnd(selection.anchor, blockTarget) &&
            (() => {
              const before = state.points.before(selection, {
                unit: 'character',
              });
              const range = before
                ? state.ranges.get(before, selection)
                : undefined;

              return range ? state.text.string(range) : '';
            })() === '\n'
          ) {
            const action = runAction(
              resolveStructuralRule(
                'break.emptyLineEnd',
                blockNode,
                blockPath,
                state,
                selectionRoot
              )
            );

            if (action !== null) return action;
          }

          const defaultAction = runAction(
            resolveStructuralRule(
              'break.default',
              blockNode,
              blockPath,
              state,
              selectionRoot
            )
          );

          if (defaultAction !== null) return defaultAction;

          const isAcrossBlocks = state.selection.isAcrossBlocks();
          const startBlock = isAcrossBlocks
            ? state.nodes.block({ at: RangeApi.start(selection) })
            : block;

          if (
            startBlock &&
            resolveStructuralRule(
              'break.splitReset',
              startBlock[0],
              startBlock[1],
              state,
              selectionRoot
            ) === true
          ) {
            const [, startBlockPath] = startBlock;
            const isAtStart =
              !isAcrossBlocks && state.selection.isAtBlockStart();
            const root = selectionRoot ?? state.view.root();
            const preIndex =
              root === state.view.root()
                ? state.runtime.snapshot().index
                : null;
            const preExistingKeys = (() => {
              if (preIndex !== null || !root) return null;

              const keys = new Set<string>();
              const collect = (nodes: readonly Descendant[]) => {
                for (const node of nodes) {
                  if (!ElementApi.isElement(node)) continue;
                  keys.add(state.key(node));
                  collect(node.children);
                }
              };

              collect(state.root(root));

              return keys;
            })();
            const readKeyAt = (view: Pick<typeof state, 'key'>, path: Path) =>
              view.key(
                root && root !== state.view.root()
                  ? { offset: 0, path, root }
                  : path
              );
            const startKeyBefore = state.key(startBlock[0]);
            const nextPath = PathApi.next(startBlockPath);
            const nextKeyBefore = readKeyAt(state, nextPath);
            const endBlock = isAcrossBlocks
              ? state.nodes.block({ at: RangeApi.end(selection) })
              : undefined;
            const endKeyBefore = endBlock ? state.key(endBlock[0]) : null;
            const nextAfterEndKeyBefore = endBlock
              ? readKeyAt(state, PathApi.next(endBlock[1]))
              : null;
            const result = next();

            if (result === false) return false;

            return state.transaction.extend(result, (tx) => {
              if (isAtStart) {
                const startKeyAfter = readKeyAt(tx, startBlockPath);
                const nextKeyAfter = readKeyAt(tx, nextPath);
                const createdAtStart =
                  startKeyAfter !== null && startKeyAfter !== startKeyBefore;
                const createdAtNext =
                  nextKeyAfter !== null && nextKeyAfter !== nextKeyBefore;

                if ((!createdAtStart && !createdAtNext) || !startKeyAfter) {
                  return;
                }

                tx.blocks.reset({ at: startKeyAfter });

                return;
              }

              const afterSelection = tx.selection();
              const afterAnchor =
                afterSelection &&
                selectionRoot &&
                afterSelection.anchor.root === undefined
                  ? { ...afterSelection.anchor, root: selectionRoot }
                  : afterSelection?.anchor;
              const afterBlock = afterAnchor
                ? tx.nodes.block({ at: afterAnchor })
                : undefined;

              if (!afterBlock) return;
              if (selectionRoot && afterAnchor?.root !== selectionRoot) return;

              const afterKey = tx.key(afterBlock[0]);

              if (
                afterKey === startKeyBefore ||
                afterKey === nextKeyBefore ||
                afterKey === endKeyBefore ||
                afterKey === nextAfterEndKeyBefore ||
                (preIndex !== null && preIndex.pathOf(afterKey) !== null) ||
                (preExistingKeys !== null && preExistingKeys.has(afterKey))
              ) {
                return;
              }

              tx.blocks.reset({ at: afterKey });
            });
          }

          return next();
        }),
        handle(editorCommands.delete, ({ input, state }) => {
          const selection = state.selection();

          if (!selection || !state.selection.isCollapsed()) {
            return false;
          }

          const selectionRoot = SelectionApi.root(selection);
          const getElementAtPath = (
            path: Path
          ): readonly [Element, Path] | undefined => {
            const entry = state.nodes.get(
              selectionRoot ? { offset: 0, path, root: selectionRoot } : path
            );

            return entry && ElementApi.isElement(entry[0])
              ? [entry[0], entry[1]]
              : undefined;
          };
          const hasReadOnlyOwnerRoot = (root: string | undefined) => {
            if (!root || root === MAIN_ROOT_KEY) return false;

            const entries = new Map(
              state.roots().map((entry) => [entry.root, entry])
            );
            const visited = new Set<string>();
            const stack = [root];

            while (stack.length > 0) {
              const currentRoot = stack.pop();

              if (!currentRoot || visited.has(currentRoot)) continue;
              visited.add(currentRoot);

              const entry = entries.get(currentRoot);

              if (!entry) continue;

              for (const owner of entry.owners) {
                for (let depth = owner.path.length; depth >= 1; depth--) {
                  const ancestor = state.nodes.get(
                    owner.root && owner.root !== MAIN_ROOT_KEY
                      ? {
                          offset: 0,
                          path: owner.path.slice(0, depth),
                          root: owner.root,
                        }
                      : owner.path.slice(0, depth)
                  )?.[0];

                  if (
                    ancestor &&
                    ElementApi.isElement(ancestor) &&
                    state.schema.isReadOnly(ancestor)
                  ) {
                    return true;
                  }
                }

                if (owner.root && owner.root !== MAIN_ROOT_KEY) {
                  stack.push(owner.root);
                }
              }
            }

            return false;
          };
          const hasReadOnlyAncestor = (path: Path) => {
            if (hasReadOnlyOwnerRoot(selectionRoot)) return true;

            for (let depth = path.length; depth >= 1; depth--) {
              const entry = getElementAtPath(path.slice(0, depth));

              if (entry && state.schema.isReadOnly(entry[0])) return true;
            }

            return false;
          };
          const selectAdjacentBlockVoid = (
            adjacent: readonly [unknown, Path] | undefined,
            current: readonly [Element, Path]
          ) => {
            if (
              !adjacent ||
              !ElementApi.isElement(adjacent[0]) ||
              !state.schema.isBlock(adjacent[0]) ||
              !state.schema.isVoid(adjacent[0]) ||
              !state.nodes.isSelectable(adjacent[0]) ||
              hasReadOnlyAncestor(current[1])
            ) {
              return null;
            }
            const start = state.points.start(
              selectionRoot ? state.key(adjacent[0]) : adjacent[1]
            );

            if (!start) return null;

            const currentTarget = selectionRoot
              ? state.key(current[0])
              : current[1];

            return state.transaction((tx) => {
              tx.selection.set(start);

              if (tx.nodes.isEmpty(current[0])) {
                tx.nodes.remove({ at: currentTarget });
              }
            });
          };
          const getStructuralSibling = (
            path: Path,
            direction: 'backward' | 'forward'
          ): readonly [Element, Path] | undefined => {
            if (path.length === 0) return undefined;

            const siblingPath =
              direction === 'forward'
                ? PathApi.next(path)
                : PathApi.hasPrevious(path)
                  ? PathApi.previous(path)
                  : undefined;

            if (!siblingPath) return undefined;

            return getElementAtPath(siblingPath);
          };
          const getFacingEdgeBlockVoid = (
            candidate: readonly [Element, Path],
            direction: 'backward' | 'forward'
          ): readonly [Element, Path] | undefined => {
            let entry = candidate;

            while (true) {
              const [node, path] = entry;

              if (state.schema.isVoid(node)) {
                return state.schema.isBlock(node) ? entry : undefined;
              }
              if (
                state.schema.isIsolating(node) ||
                state.schema.isReadOnly(node) ||
                node.children.length === 0
              ) {
                return undefined;
              }

              const childIndex =
                direction === 'forward' ? 0 : node.children.length - 1;
              const child = node.children[childIndex];

              if (!ElementApi.isElement(child)) {
                return undefined;
              }

              entry = [child, [...path, childIndex]];
            }
          };
          const runDeleteAction = (
            action: string | undefined,
            blockNode: Element,
            blockPath: Path
          ) => {
            if (
              action !== 'reset' &&
              !(action === 'lift' && blockPath.length > 0)
            ) {
              return null;
            }

            const target = selectionRoot ? state.key(blockNode) : blockPath;
            let applied = true;
            const transaction = state.transaction((tx) => {
              if (action === 'reset') {
                applied = tx.blocks.reset({ at: target });
              } else {
                const beforeChildren =
                  selectionRoot && selectionRoot !== MAIN_ROOT_KEY
                    ? tx.root(selectionRoot)
                    : tx.children();
                tx.nodes.lift({ at: target });
                const afterChildren =
                  selectionRoot && selectionRoot !== MAIN_ROOT_KEY
                    ? tx.root(selectionRoot)
                    : tx.children();
                applied = afterChildren !== beforeChildren;
              }
            });

            return applied ? transaction : null;
          };

          const block = state.nodes.block({ at: selection.focus });

          const findAdjacentBlockVoid = (
            startBlock: readonly [Element, Path],
            direction: 'backward' | 'forward',
            includeDirect: boolean
          ) => {
            let current = startBlock;
            let checkedDirect = false;

            while (true) {
              if (state.schema.isIsolating(current[0])) return null;

              const currentTarget = selectionRoot
                ? state.key(current[0])
                : current[1];
              const atEdge =
                direction === 'forward'
                  ? state.points.isEnd(selection.anchor, currentTarget)
                  : state.points.isStart(selection.anchor, currentTarget);

              if (!atEdge) return null;

              if (includeDirect || checkedDirect) {
                const sibling = getStructuralSibling(current[1], direction);

                if (sibling) {
                  const target = getFacingEdgeBlockVoid(sibling, direction);

                  return selectAdjacentBlockVoid(target, current);
                }
              }

              checkedDirect = true;

              if (current[1].length <= 1) return null;

              const parent = getElementAtPath(PathApi.parent(current[1]));

              if (!parent || state.schema.isIsolating(parent[0])) {
                return null;
              }

              current = parent;
            }
          };

          if (input.direction === 'forward') {
            if (block) {
              const transaction = findAdjacentBlockVoid(block, 'forward', true);

              if (transaction) return transaction;
            }

            return false;
          }

          if (block) {
            const [blockNode, blockPath] = block;
            const blockTarget = selectionRoot
              ? state.key(blockNode)
              : blockPath;

            if (state.points.isStart(selection.anchor, blockTarget)) {
              const directSibling = state.schema.isIsolating(blockNode)
                ? undefined
                : getStructuralSibling(blockPath, 'backward');
              const directVoid = directSibling
                ? getFacingEdgeBlockVoid(directSibling, 'backward')
                : undefined;
              const selectAdjacent = selectAdjacentBlockVoid(directVoid, [
                blockNode,
                blockPath,
              ]);

              if (selectAdjacent) return selectAdjacent;

              if (
                directSibling &&
                !state.schema.isIsolating(directSibling[0]) &&
                joinKeepsPrefixOccupant(editor, directSibling, block, state)
              ) {
                return false;
              }

              const ruleTransaction = runDeleteAction(
                resolveStructuralRule(
                  'delete.start',
                  blockNode,
                  blockPath,
                  state,
                  selectionRoot
                ),
                blockNode,
                blockPath
              );

              if (ruleTransaction) return ruleTransaction;

              const ancestorVoid = findAdjacentBlockVoid(
                block,
                'backward',
                false
              );

              if (ancestorVoid) return ancestorVoid;
            }

            if (
              ElementApi.isElement(blockNode) &&
              state.nodes.isEmpty(blockNode)
            ) {
              const ruleTransaction = runDeleteAction(
                resolveStructuralRule(
                  'delete.empty',
                  blockNode,
                  blockPath,
                  state,
                  selectionRoot
                ),
                blockNode,
                blockPath
              );

              if (ruleTransaction) return ruleTransaction;
            }
          }

          return false;
        }),
      ],
      readMiddleware: ({ around }) => [
        around(
          editorReads.nodes.shouldMergeNodesRemovePrevNode,
          ({ input: { current, previous }, next, state }) => {
            const [previousNode, previousPath] = previous;
            const [, currentPath] = current;

            if (
              NodeApi.isText(previousNode) &&
              previousNode.text === '' &&
              previousPath.at(-1) !== 0
            ) {
              return true;
            }

            if (
              ElementApi.isElement(previousNode) &&
              NodeApi.string(previousNode).length === 0 &&
              !Array.from(NodeApi.elements(previousNode)).some(
                ([element]) =>
                  state.schema.isInline(element) && state.schema.isVoid(element)
              ) &&
              PathApi.isSibling(previousPath, currentPath)
            ) {
              return shouldRemoveEmptyMergeTarget(
                previousNode,
                previousPath,
                state,
                state.view.root()
              );
            }

            return next();
          }
        ),
      ],
      corrections: [
        {
          event: 'content',
          correct({ entry, tx }) {
            const [node, path] = entry;

            if (!ElementApi.isElement(node) || typeof node.type !== 'string') {
              return;
            }

            const text = NodeApi.string(node);

            if (
              resolveStructuralRule('normalize.removeEmpty', node, path, tx) ===
                true &&
              text.length === 0
            ) {
              tx.nodes.remove({ at: path });
            }
          },
        },
      ],
    };
  }
);
