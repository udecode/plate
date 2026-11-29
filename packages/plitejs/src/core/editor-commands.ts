import { refusesReadOnlyNodeSelection } from '../editor/element-read-only';
import type {
  ContentSlice,
  EditorCommand,
  EditorCommandPlace,
  EditorStateView,
  EditorToggleBlockOptions,
  EditorToggleMarkOptions,
  EditorTransactionSpecBuilder,
  NodeTarget,
  TextTarget,
  Value,
} from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import {
  type Descendant,
  type Node,
  NodeApi,
  type NodeProps,
  type NodeTypeSelector,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import {
  type EditorSelection,
  type NodeSelection,
  SelectionApi,
} from '../interfaces/selection';
import type {
  NodeInsertNodesOptions,
  NodeRemoveNodesOptions,
  NodeSetNodesOptions,
} from '../interfaces/transforms/node';
import type {
  SelectionCollapseOptions,
  SelectionMoveOptions,
} from '../interfaces/transforms/selection';
import type {
  TextInsertFragmentOptions,
  TextInsertTextOptions,
} from '../interfaces/transforms/text';
import { getDefined } from '../internal/get-defined';
import {
  copyExplicitReplacementMarks,
  getExplicitReplacementMarks,
  setNextKeyMarks,
  typesAtSelection,
} from '../transforms-text/insert-text';
import type { TextUnit } from '../types/types';
import {
  defineCommand,
  registerImplicitTargetCommand,
} from './command-definition';
import { refusesTextStartInStruck, removesAtPlace } from './command-frame';
import { getActiveCommandEditor } from './command-registry';
import {
  recordLocatedDestination,
  resolveComposedTextInsertAt,
  writeComposedText,
} from './composition-stamp';
import { ContentSlice as ContentSliceValue } from './content-slice';
import { limitTextInsert } from './insert-limit';
import {
  asBlockEntries,
  getCurrentNodeSelection,
  getNodeSelectionReplacement,
  replaceSelectedBlocks,
} from './node-selection';
import {
  getCurrentSelection,
  getEditorUpdateRoot,
  getSetSite,
  peekImplicitTarget,
  withHistoryTextInsertIntent,
} from './public-state';
import { refuseCrossing } from './set-root';
import { notePasteLoss, planPaste, writePaste } from './slice-landing';
import { readLastCommitAnnotation } from './transaction-values';
import { preservesSelectionForExplicitTarget } from './update-root-selection';
import {
  blockReplacing,
  canApplyCommandWholeBlockLanding,
  getConsistentBlockTextMarks,
  getFullBlockTextReplacement,
  getFullySelectedSiblingBlocks,
  LINE_BREAK_PATTERN,
  readLandingRange,
  readRangeLanding,
  readWholeBlockLanding,
  tripleClickedBlock,
  typesInPlace,
  writeWholeBlockLanding,
} from './whole-block-landing';

export {
  getFullySelectedSiblingBlocks,
  readWholeBlockLanding,
  tripleClickedBlock,
};

type CommandStateView = EditorStateView<Value, any>;

type CommandTargetOptions<
  TOptions extends { at?: Location | NodeSelection },
  TTarget = NodeTarget,
> = Omit<TOptions, 'at'> & {
  at?: Extract<TOptions['at'], NodeSelection> | TTarget;
};

const rootOrUpdateRoot = (root: string | undefined) =>
  root ?? getEditorUpdateRoot(getActiveCommandEditor());

const readCommandTarget = <TTarget extends NodeTarget>(
  state: CommandStateView,
  at: TTarget | undefined
): TTarget | EditorSelection | null => {
  if (at !== undefined) return at;
  if (state.selection() === null) return null;

  const editor = getActiveCommandEditor();

  return peekImplicitTarget(editor) ?? getCurrentSelection(editor);
};

const equalsInRoot = (point: Point | undefined, target: Point) => {
  if (!point) return false;

  return PointApi.equals(
    point.root === undefined && target.root !== undefined
      ? { ...point, root: target.root }
      : point,
    target
  );
};

const selectMovedTarget = (
  tx: EditorTransactionSpecBuilder,
  state: CommandStateView,
  at: NodeTarget | undefined,
  target: NodeTarget | EditorSelection | null
) => {
  const stored = state.selection();

  if (
    at === undefined &&
    RangeApi.isRange(target) &&
    !(
      stored &&
      equalsInRoot(stored.anchor, target.anchor) &&
      equalsInRoot(stored.focus, target.focus)
    )
  ) {
    tx.selection.set(target);

    return true;
  }

  return false;
};

const withPointRoot = (
  point: Point | undefined,
  root: Point['root']
): Point | undefined =>
  point && root !== undefined ? { ...point, root } : point;

const getBlockVoidBoundaryDeleteSpec = (state: CommandStateView) => {
  const selection = state.selection();

  if (!selection || !RangeApi.isCollapsed(selection)) {
    return null;
  }

  const block = state.nodes.block({
    at: selection.anchor,
    mode: 'highest',
    voids: true,
  });

  if (
    !block ||
    !PathApi.hasPrevious(block[1]) ||
    !equalsInRoot(state.points.start(block[1]), selection.anchor) ||
    NodeApi.string(block[0]) !== ''
  ) {
    return null;
  }

  const previousPath = PathApi.previous(block[1]);
  const previous = state.nodes.get(previousPath)?.[0];
  const point = withPointRoot(
    state.points.start(previousPath),
    selection.anchor.root
  );

  if (
    !point ||
    !previous ||
    !NodeApi.isElement(previous) ||
    !state.schema.isBlock(previous) ||
    !state.schema.isVoid(previous) ||
    !state.nodes.isSelectable(previous)
  ) {
    return null;
  }

  return state.transaction((tx) => {
    tx.nodes.remove({ at: block[1] });
    tx.selection.set(point);
  });
};

const getLeadingInlineVoidBoundaryDeleteSpec = (state: CommandStateView) => {
  const selection = state.selection();

  if (
    !selection ||
    !RangeApi.isCollapsed(selection) ||
    selection.anchor.offset !== 0
  ) {
    return null;
  }

  const point = selection.anchor;
  const isInlineVoidAt = (at: Path | Point) => {
    const node = PathApi.isPath(at)
      ? state.nodes.get(at)?.[0]
      : state.nodes.above({
          at,
          match: (candidate) =>
            NodeApi.isElement(candidate) &&
            state.schema.isInline(candidate) &&
            state.schema.isVoid(candidate),
          mode: 'lowest',
          voids: true,
        })?.[0];

    return (
      !!node &&
      NodeApi.isElement(node) &&
      state.schema.isInline(node) &&
      state.schema.isVoid(node)
    );
  };
  const block = state.nodes.block({
    at: point,
    mode: 'lowest',
    voids: true,
  });

  if (
    !block ||
    block[1].length !== 1 ||
    !PathApi.hasPrevious(block[1]) ||
    !equalsInRoot(state.points.start(block[1]), point)
  ) {
    return null;
  }

  const previousPath = PathApi.previous(block[1]);
  const previous = state.nodes.get(previousPath)?.[0];
  const nextSiblingPath = PathApi.next(point.path);

  if (
    !previous ||
    !NodeApi.isElement(previous) ||
    !state.schema.isBlock(previous) ||
    (!isInlineVoidAt(point) && !isInlineVoidAt(nextSiblingPath))
  ) {
    return null;
  }

  const firstChild = block[0].children[0];
  const sourceChildIndex =
    point.path.length === block[1].length + 1 &&
    point.path.at(-1) === 0 &&
    NodeApi.isText(firstChild) &&
    firstChild.text === ''
      ? 1
      : 0;
  const moveCount = block[0].children.length - sourceChildIndex;
  const previousEnd = withPointRoot(state.points.end(previousPath), point.root);

  if (!previousEnd) return null;

  return state.transaction((tx) => {
    const insertIndex = previous.children.length;
    const sourcePath = [...block[1], sourceChildIndex];

    for (let index = 0; index < moveCount; index++) {
      tx.nodes.move({
        at: sourcePath,
        to: [...previousPath, insertIndex + index],
        voids: true,
      });
    }
    tx.nodes.remove({ at: block[1], voids: true });
    tx.selection.set(previousEnd);
  });
};

const breakAfterLanding = (
  state: CommandStateView,
  write: (tx: EditorTransactionSpecBuilder) => void
) => {
  const target = readCommandTarget(state, undefined);
  const range = readLandingRange(state, target);
  const root = rootOrUpdateRoot(range?.anchor.root ?? range?.focus.root);
  const over = range && readRangeLanding(state, range, root);
  const canLand =
    !!range &&
    !!over &&
    canApplyCommandWholeBlockLanding(
      getActiveCommandEditor(),
      range,
      over.landing.blocks,
      over.root
    );

  if (range && over && canLand) {
    refuseCrossing(getSetSite(getActiveCommandEditor()), range, over.root);
  }

  return state.transaction((tx) => {
    selectMovedTarget(tx, state, undefined, target);
    if (range && over && canLand) {
      writeWholeBlockLanding(tx, over.landing, {
        at: range,
        direction: 'backward',
      });
    }
    write(tx);
  });
};

const locateOptionsAt = <
  TInput extends { options?: { at?: NodeSelection | NodeTarget } },
>(
  input: TInput,
  place: EditorCommandPlace
): TInput | null => {
  const at = input.options?.at;

  if (at === undefined) return input;

  const placed = place.location(at);

  if (placed === null) return null;

  const nextOptions = { ...input.options, at: placed };
  copyExplicitReplacementMarks(input.options, nextOptions);

  return { ...input, options: nextOptions };
};

const locateTextOptionsAt = <
  TInput extends { options?: { at?: NodeSelection | TextTarget } },
>(
  input: TInput,
  place: EditorCommandPlace
): TInput | null => {
  const at = input.options?.at;

  if (at !== undefined && refusesTextStartInStruck(place, at)) return null;

  return locateOptionsAt(input, place);
};

export type AddMarkCommand = {
  key: string;
  value: unknown;
};

export type CollapseSelectionCommand = {
  options?: SelectionCollapseOptions;
};

export type DeleteCommand = {
  direction: 'backward' | 'forward';
  unit: TextUnit;
};

/** Input for the `slice.delete` command. */
export type DeleteSliceCommand = {
  at?: TextTarget;
  direction: 'backward' | 'forward';
};

export type InsertBreakCommand = void;

export type InsertNodesCommand = {
  nodes: Descendant | readonly Descendant[];
  options?: CommandTargetOptions<
    NodeInsertNodesOptions<Node, NodeTypeSelector | undefined>
  >;
};

export type InsertSoftBreakCommand = void;

export type InsertTextCommand = {
  options?: CommandTargetOptions<TextInsertTextOptions, TextTarget>;
  text: string;
};

export type MoveSelectionCommand = {
  options?: SelectionMoveOptions;
};

export type RemoveMarkCommand = {
  key: string;
};

export type RemoveNodesCommand = {
  options?: CommandTargetOptions<NodeRemoveNodesOptions>;
};

export type SelectCommand = {
  target: EditorSelection | Location;
};

export type SetNodesCommand = {
  options?: CommandTargetOptions<NodeSetNodesOptions>;
  props: Partial<NodeProps>;
};

export type SetSelectionCommand = {
  props: Partial<Range>;
};

export type ReplaceSliceCommand = {
  options?: CommandTargetOptions<TextInsertFragmentOptions, TextTarget>;
  slice: ContentSlice;
};

export type ToggleMarkCommand = {
  key: string;
  options?: EditorToggleMarkOptions;
  value: unknown;
};

export type ToggleBlockCommand = {
  options?: EditorToggleBlockOptions;
  props: Partial<NodeProps<Element>> & { type: string };
};

export type EditorCommands = Readonly<{
  addMark: EditorCommand<AddMarkCommand>;
  collapse: EditorCommand<CollapseSelectionCommand>;
  delete: EditorCommand<DeleteCommand>;
  deleteSlice: EditorCommand<DeleteSliceCommand>;
  insertBreak: EditorCommand;
  insertNodes: EditorCommand<InsertNodesCommand>;
  insertSoftBreak: EditorCommand;
  insertText: EditorCommand<InsertTextCommand>;
  move: EditorCommand<MoveSelectionCommand>;
  removeMark: EditorCommand<RemoveMarkCommand>;
  removeNodes: EditorCommand<RemoveNodesCommand>;
  replaceSlice: EditorCommand<ReplaceSliceCommand>;
  select: EditorCommand<SelectCommand>;
  setNodes: EditorCommand<SetNodesCommand>;
  setSelection: EditorCommand<SetSelectionCommand>;
  toggleBlock: EditorCommand<ToggleBlockCommand>;
  toggleMark: EditorCommand<ToggleMarkCommand>;
  transposeCharacter: EditorCommand;
}>;

/** Typed semantic command tokens exposed to plugin command handlers. */
export const editorCommands: EditorCommands = Object.freeze({
  addMark: defineCommand<AddMarkCommand>('mark.add', {
    locate: false,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        tx.marks.add(input.key, input.value);
      }),
  }),
  collapse: defineCommand<CollapseSelectionCommand>('selection.collapse', {
    selection: true,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        tx.selection.collapse(input.options);
      }),
  }),
  delete: defineCommand<DeleteCommand>('content.delete', {
    locate: false,
    build: ({ input, state }) => {
      const boundarySpec =
        !getCurrentNodeSelection(state) &&
        input.direction === 'backward' &&
        input.unit === 'character'
          ? (getLeadingInlineVoidBoundaryDeleteSpec(state) ??
            getBlockVoidBoundaryDeleteSpec(state))
          : null;

      return (
        boundarySpec ??
        state.transaction((tx) => {
          const options = { unit: input.unit };

          if (input.direction === 'backward') {
            tx.text.deleteBackward(options);
          } else {
            tx.text.deleteForward(options);
          }
        })
      );
    },
  }),
  deleteSlice: defineCommand<DeleteSliceCommand>('slice.delete', {
    locate: (input, place) => {
      removesAtPlace(place, input.at);
      if (input.at === undefined) return input;

      const at = place.location(input.at);

      return at === null ? null : { ...input, at };
    },
    build: ({ input, state }) => {
      const target = readCommandTarget(state, input.at) ?? undefined;
      const at = SelectionApi.isNode(target) ? undefined : target;
      const range = readLandingRange(state, target);
      const root = rootOrUpdateRoot(range?.anchor.root ?? range?.focus.root);

      if (range) {
        refuseCrossing(getSetSite(getActiveCommandEditor()), range, root);
      }
      const landing =
        at !== undefined && range
          ? readWholeBlockLanding(state, at, {
              root,
              tripleClicked: RangeApi.isRange(at)
                ? readLastCommitAnnotation(state, tripleClickedBlock, range)
                : null,
            })
          : null;

      if (
        range &&
        landing &&
        (input.at !== undefined ||
          landing.keeps !== 'default' ||
          !landing.whole) &&
        canApplyCommandWholeBlockLanding(
          getActiveCommandEditor(),
          range,
          landing.blocks,
          root
        )
      ) {
        return state.transaction((tx) => {
          const activeEditor = getActiveCommandEditor();

          writeWholeBlockLanding(tx, landing, {
            at: range,
            direction: input.direction,
            preservesSelection: preservesSelectionForExplicitTarget(
              activeEditor,
              input.at !== undefined,
              { targetRoot: root }
            ),
          });
        });
      }

      return state.transaction((tx) => {
        if (
          SelectionApi.isNode(target) &&
          !preservesSelectionForExplicitTarget(
            getActiveCommandEditor(),
            input.at !== undefined,
            {
              targetRoot:
                target.root ?? getEditorUpdateRoot(getActiveCommandEditor()),
            }
          )
        ) {
          tx.selection.set(target);
        }
        tx.slice.delete({
          direction: input.direction,
          ...(at === undefined ? {} : { at }),
        });
      });
    },
  }),
  insertBreak: defineCommand('break.insert', {
    build: ({ state }) =>
      breakAfterLanding(state, (tx) => {
        tx.break.insert();
      }),
  }),
  insertNodes: defineCommand<InsertNodesCommand>('node.insert', {
    locate: locateOptionsAt,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        (
          tx.nodes.insert as (
            nodes: Descendant | readonly Descendant[],
            options?: CommandTargetOptions<
              NodeInsertNodesOptions<Node, NodeTypeSelector | undefined>
            >
          ) => void
        )(input.nodes, input.options);
      }),
  }),
  insertSoftBreak: defineCommand('break.insertSoft', {
    build: ({ state }) =>
      breakAfterLanding(state, (tx) => {
        tx.break.insertSoft();
      }),
  }),
  insertText: defineCommand<InsertTextCommand>('text.insert', {
    locate: (input, place) => {
      const resolvedAt = resolveComposedTextInsertAt(place, input.options?.at);
      const effectiveInput = (() => {
        if (resolvedAt === input.options?.at) return input;
        const nextOptions = { ...input.options, at: resolvedAt };
        copyExplicitReplacementMarks(input.options, nextOptions);
        return { ...input, options: nextOptions };
      })();
      const located = locateTextOptionsAt(effectiveInput, place);

      if (located) {
        recordLocatedDestination(
          place,
          located.options?.at,
          effectiveInput.options?.at
        );
      }

      return located;
    },
    build: ({ input, state }) => {
      const nodeSelection = getCurrentNodeSelection(state);

      if (input.options?.at === undefined && nodeSelection) {
        if (
          refusesReadOnlyNodeSelection(getActiveCommandEditor(), nodeSelection)
        ) {
          return false;
        }
        const nodeReplacementText = limitTextInsert(state, input.text, {
          at: nodeSelection,
        });
        const nodeBlocks = asBlockEntries(state, state.selection.nodes());

        if (!nodeBlocks || LINE_BREAK_PATTERN.test(nodeReplacementText)) {
          return false;
        }
        const root = rootOrUpdateRoot(SelectionApi.root(state.selection()));
        const typing = typesAtSelection(getActiveCommandEditor(), {
          marks: input.options?.marks,
        });
        const firstBlock = getDefined(nodeBlocks[0])[0];
        const rawReplacement = blockReplacing(
          state,
          getDefined(nodeBlocks[0])[1],
          root,
          nodeReplacementText,
          (typing ? state.marks() : null) ??
            getConsistentBlockTextMarks(
              state,
              nodeBlocks.map(([block]) => state.key(block))
            )
        );
        const replacement =
          rawReplacement &&
          NodeApi.isElement(rawReplacement) &&
          rawReplacement.type === firstBlock.type &&
          typeof firstBlock.id === 'string'
            ? { ...rawReplacement, id: firstBlock.id }
            : rawReplacement;
        const nodeReplacement =
          replacement &&
          getNodeSelectionReplacement(state, nodeBlocks, root, [replacement]);

        if (!nodeReplacement) return false;

        return state.transaction((tx) => {
          const activeEditor = getActiveCommandEditor();
          const apply = () => {
            replaceSelectedBlocks(tx, nodeReplacement);
          };

          if (nodeReplacementText.length > 0) {
            withHistoryTextInsertIntent(activeEditor, apply);
          } else {
            apply();
          }
          if (typing) setNextKeyMarks(activeEditor);
        });
      }

      const explicitReplacementMarks = getExplicitReplacementMarks(
        input.options
      );
      const target = readCommandTarget(state, input.options?.at);
      const range = readLandingRange(state, target);
      const typing = typesAtSelection(getActiveCommandEditor(), {
        at: range ?? undefined,
        marks: input.options?.marks,
      });

      const rangeRoot = rootOrUpdateRoot(
        range?.anchor.root ?? range?.focus.root
      );

      if (range) {
        refuseCrossing(getSetSite(getActiveCommandEditor()), range, rangeRoot);
      }
      const replacementText = range
        ? limitTextInsert(state, input.text, { at: range })
        : input.text;
      const over =
        range && !LINE_BREAK_PATTERN.test(replacementText)
          ? readRangeLanding(state, range, rangeRoot)
          : null;

      if (
        range &&
        over?.landing.keeps === 'first' &&
        !typesInPlace(state, over.landing.blocks, replacementText) &&
        canApplyCommandWholeBlockLanding(
          getActiveCommandEditor(),
          range,
          over.landing.blocks,
          over.root
        )
      ) {
        const { landing } = over;

        return state.transaction((tx) => {
          const activeEditor = getActiveCommandEditor();
          const preservesSelection = preservesSelectionForExplicitTarget(
            activeEditor,
            input.options?.at !== undefined,
            { preserveNull: true, targetRoot: over.root }
          );
          const apply = () => {
            selectMovedTarget(tx, state, input.options?.at, target);
            writeWholeBlockLanding(tx, landing, {
              at: range,
              direction: 'backward',
              preservesSelection,
              selectsText: true,
            });
            if (explicitReplacementMarks) {
              tx.marks.set(explicitReplacementMarks);
            }
            tx.text.insert(
              replacementText,
              explicitReplacementMarks
                ? undefined
                : input.options?.at === undefined
                  ? input.options
                  : { ...input.options, at: landing.text }
            );
          };

          if (replacementText.length > 0) {
            withHistoryTextInsertIntent(activeEditor, apply);
          } else {
            apply();
          }
          if (typing) setNextKeyMarks(activeEditor);
        });
      }

      const replacement = range
        ? getFullBlockTextReplacement(
            state,
            range,
            replacementText,
            typing,
            rangeRoot,
            replacementText !== input.text,
            explicitReplacementMarks
          )
        : null;

      if (
        range &&
        replacement &&
        canApplyCommandWholeBlockLanding(
          getActiveCommandEditor(),
          range,
          replacement.blocks,
          rangeRoot
        )
      ) {
        return state.transaction((tx) => {
          const activeEditor = getActiveCommandEditor();
          const preservesSelection = preservesSelectionForExplicitTarget(
            activeEditor,
            input.options?.at !== undefined,
            {
              preserveNull: true,
              targetRoot: replacement.root ?? getEditorUpdateRoot(activeEditor),
            }
          );

          selectMovedTarget(tx, state, input.options?.at, target);
          const replace = () => {
            tx.nodes.replaceChildren([replacement.replacement], {
              at: replacement.parentPath,
              count: replacement.count,
              index: replacement.index,
              ...(replacement.root ? { root: replacement.root } : {}),
              ...(preservesSelection
                ? getCurrentSelection(activeEditor) === null
                  ? { newSelection: null }
                  : {}
                : { newSelection: replacement.selection }),
            });
          };

          if (replacementText.length > 0) {
            withHistoryTextInsertIntent(activeEditor, replace);
          } else {
            replace();
          }
          if (typing) setNextKeyMarks(activeEditor);
        });
      }

      return state.transaction((tx) => {
        selectMovedTarget(tx, state, input.options?.at, target);
        writeComposedText(
          getActiveCommandEditor(),
          input.options?.at,
          input.text,
          () => tx.text.insert(input.text, input.options)
        );
      });
    },
  }),
  move: defineCommand<MoveSelectionCommand>('selection.move', {
    selection: true,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        tx.selection.move(input.options);
      }),
  }),
  removeMark: defineCommand<RemoveMarkCommand>('mark.remove', {
    locate: false,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        tx.marks.remove(input.key);
      }),
  }),
  removeNodes: defineCommand<RemoveNodesCommand>('node.remove', {
    locate: locateOptionsAt,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        tx.nodes.remove(input.options);
      }),
  }),
  select: defineCommand<SelectCommand>('selection.select', {
    selection: true,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        tx.selection.set(input.target);
      }),
  }),
  setNodes: defineCommand<SetNodesCommand>('node.set', {
    locate: locateOptionsAt,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        tx.nodes.set(input.props, input.options as NodeSetNodesOptions);
      }),
  }),
  setSelection: defineCommand<SetSelectionCommand>('selection.update', {
    selection: true,
    build: ({ input, state }) =>
      state.transaction((tx) => {
        const selection = tx.selection();

        if (selection) tx.selection.set({ ...selection, ...input.props });
      }),
  }),
  replaceSlice: defineCommand<ReplaceSliceCommand>('slice.replace', {
    locate: locateTextOptionsAt,
    build: ({ input, state }) => {
      const editor = getActiveCommandEditor();
      const plan = planPaste(editor, state, input, 'copy');
      const written = plan && writePaste(editor, plan);

      notePasteLoss(editor, plan && written ? plan.inputCut : false);

      return written ? written.spec : false;
    },
    prepare: (input) =>
      Object.freeze({
        ...input,
        slice: ContentSliceValue.fromJSON(input.slice),
      }),
  }),
  transposeCharacter: defineCommand('text.transpose', {
    build: ({ state }) => {
      const selection = state.selection();

      if (!selection || !RangeApi.isCollapsed(selection)) return false;

      const cursor = selection.anchor;
      const before = state.points.before(cursor, { unit: 'character' });

      if (!before) return false;

      const after = state.points.after(cursor, { unit: 'character' });
      const secondBefore = after
        ? undefined
        : state.points.before(before, { unit: 'character' });

      if (!after && !secondBefore) return false;

      const [start, middle, end] = after
        ? [before, cursor, after]
        : [getDefined(secondBefore), before, cursor];

      if (
        !PathApi.equals(start.path, middle.path) ||
        !PathApi.equals(middle.path, end.path)
      ) {
        return false;
      }

      const left = state.text.string({ anchor: start, focus: middle });
      const right = state.text.string({ anchor: middle, focus: end });

      if (!left || !right) return false;

      const swapped = `${right}${left}`;
      const caret = {
        ...start,
        offset: start.offset + swapped.length,
        path: [...start.path],
      };

      return state.transaction((tx) => {
        tx.text.insert(swapped, { at: { anchor: start, focus: end } });
        tx.selection.set({ anchor: caret, focus: caret });
      });
    },
  }),
  toggleMark: defineCommand<ToggleMarkCommand>('mark.toggle', {
    locate: false,
    build: ({ input, state }) => {
      const { collapse } = input.options ?? {};

      return state.transaction((tx) => {
        tx.marks.toggle(input.key, input.value);

        if (collapse) {
          tx.selection.collapse(collapse === true ? undefined : collapse);
        }
      });
    },
  }),
  toggleBlock: defineCommand<ToggleBlockCommand>('block.toggle', {
    locate: locateOptionsAt,
    build: ({ input, state }) => {
      const { collapse, ...options } = input.options ?? {};

      let applied = false;
      const spec = state.transaction((tx) => {
        applied = tx.blocks.toggle(input.props, options);

        if (applied && collapse) {
          tx.selection.collapse(collapse === true ? undefined : collapse);
        }
      });

      return applied ? spec : false;
    },
  }),
});

registerImplicitTargetCommand(editorCommands.addMark);
registerImplicitTargetCommand(editorCommands.delete, undefined, {
  crossingPolicy: 'refuse',
});
registerImplicitTargetCommand(editorCommands.insertBreak, undefined, {
  crossingPolicy: 'refuse',
});
registerImplicitTargetCommand(editorCommands.insertSoftBreak, undefined, {
  crossingPolicy: 'refuse',
});
registerImplicitTargetCommand(editorCommands.removeMark);
registerImplicitTargetCommand(editorCommands.toggleMark);
registerImplicitTargetCommand(editorCommands.transposeCharacter);
registerImplicitTargetCommand(
  editorCommands.deleteSlice,
  (input) => input.at === undefined,
  { crossingPolicy: 'refuse' }
);
registerImplicitTargetCommand(
  editorCommands.insertNodes,
  (input) => input.options?.at === undefined
);
registerImplicitTargetCommand(
  editorCommands.insertText,
  (input) => input.options?.at === undefined,
  { crossingPolicy: 'refuse' }
);
registerImplicitTargetCommand(
  editorCommands.removeNodes,
  (input) => input.options?.at === undefined
);
registerImplicitTargetCommand(
  editorCommands.replaceSlice,
  (input) => input.options?.at === undefined,
  { crossingPolicy: 'cancel' }
);
registerImplicitTargetCommand(
  editorCommands.setNodes,
  (input) => input.options?.at === undefined
);
registerImplicitTargetCommand(
  editorCommands.toggleBlock,
  (input) => input.options?.at === undefined
);
